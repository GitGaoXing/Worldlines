// M4 实现包 K：月面物料上轨道装配（设计 6.2、6.3 的轨道一侧）——计算套件的规格、造套件还是整星、到轨装配成 moon 批次、物料仓与上限、
// 两条质量链（I-3）逐天闭合、移除按地球 / 月面两部分记账、批次合并守恒、月面投射按套件配比、阶段三中途存档往返；
// 顺带 chips.satChipW 按规格档的平台占比。
// C 包（Optimus）的代码不在本工作树里：月面 Optimus 直接给 optimus.stock.lunar 赋值，同时加 optimus.cumBuilt（合并 C 后 Optimus 账要平）。

import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_YEAR, LUNAR_DEPOT_BUFFER_DAYS, LUNAR_KIT_CORE_BUS_SHARE, LUNAR_PANEL_W_PER_KG, LUNAR_RADIATOR_KG_PER_M2, LUNAR_STRUCTURE_MASS_FACTOR,
  MAX_COHORTS, SAT_BUS_MASS_SHARE, SAT_BUS_MASS_SHARE_BY_CLASS, SAT_HEAVY_BUS_MASS_SHARE, SAT_HEAVY_MASS_KG, SHELL_DEFS, type ProjectTemplateId,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { TECH_NODES } from '../src/data/tech';
import { applyAction } from '../src/sim/actions';
import { stepChips } from '../src/sim/chips';
import type { Decision } from '../src/sim/events';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { moonMassShare, stepLunar } from '../src/sim/lunar';
import {
  addCohort, currentSatTech, depotKitCount, depotMaterialKg, initDepot, initGrowth, kitMaterialNeed, kitStructureKg, makeSolarStormDecision,
  moonCohortTotals, moonKitSpec, resolveOrbitalDecision, satSpec, specEffectiveW, stepOrbital, summarizeOrbital, type SatDesign, type SatSpec,
} from '../src/sim/orbital';
import { radiatorCapacityW } from '../src/sim/physics';
import { defaultPolicy } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { recomputeTechEffects } from '../src/sim/tech';
import { advance } from '../src/sim/tick';
import { deserializeState, serializeState } from '../src/save/codec';
import { kitPolicy } from './helpers/kitPolicy';

const json = (x: unknown): string => JSON.stringify(x);
const near = (a: number, b: number, rel = 1e-9): boolean => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

/** 一颗套件装配要的月面物料合计，kg。 */
const moonKgOf = (k: SatSpec): number => k.panelKg + k.radiatorKg + kitStructureKg(k);
/** 装配后的卫星规格（与 orbital 内部的 assembledSpec 同式）。 */
const assembled = (k: SatSpec): SatSpec => ({ ...k, kit: false, massKg: k.panelKg + k.radiatorKg + k.computeKg + k.busKg });

/** 立项并让它在下一次 stepProjects 完工（走真的项目路径）。 */
function startAndFinish(s: GameState, template: ProjectTemplateId, size: number): void {
  expect(applyAction(s, { type: 'startProject', template, size, powerSource: null }), template).toEqual({ ok: true });
  const p = s.projects.list[s.projects.list.length - 1];
  p.workDays = p.trueDays;
}

/**
 * 默认策略玩到阶段二（不变量全开），阶段二的科技树记成已完成，再直接摆到阶段三：ROB 公开、月面 Optimus 10 万台、地球物资 1 万吨；
 * 立项并当天完工月面基地、3 亿 W 电源、三条月壤产线（按套件配比，合计 = 卫星产线满产一年要的月面物料）、一台投射器、掩体。
 * 之后由默认策略接着玩。
 */
function phase3Game(seed: number): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  const r = advance(s, 12 * DAYS_PER_YEAR, { policy: defaultPolicy, stopAtPhase: 2, ctx: { checkInvariants: true } });
  expect(r.stoppedBy).toBe('phase');
  // 世界模型 v1.4（2026-12-08）：夹具要的是“阶段二的科技树已做完”的阶段三开局，与 v1.3.1 时一致——那时阶段二的普通节点在进阶段二
  // 以前就预研完了（进阶段二当天全部生效）。v1.4 下研发自动化晚三年、阶段一的研究量变少，参考线种子 1 进阶段二（2031.28）时阶段二的
  // 21 个节点只做完 2 个，默认策略要到 2033.1 才做完；照原样摆到阶段三，之后 450 天里研究完成（「轻量薄膜阵列」）改了卫星质量配比，
  // 按旧配比配的月壤产线多出的物料到轨就丢，报废占 26.0%，超过下面的 25% 上限。
  // 这里把阶段二的普通研究节点（默认策略会排的那些：研究承载、没锁定、不含向极限收敛的可重复节点）直接记成已完成，发射降本迭代记第 1 级
  // （预研只做第一级，v1.3.1 进阶段二时也是 1 级）；做法同下面的质量投射器、月面掩体。不用“默认策略接着玩到这些节点做完”：那要在阶段二
  // 多玩约 1.8 年，开局的日子、卫星规格（换成重型）、产线规模都与 v1.3.1 的夹具不同，偏离原意更远。记成已完成后报废占 24.4%
  // （v1.3.1 为 24.5%）。前置都是阶段一的节点，进阶段二时已经做完（下面的断言兜住，不会顺带记上别的节点）。
  for (const n of TECH_NODES) {
    if (n.phase !== 2 || n.carrier.kind !== 'research' || n.locked || n.approach !== undefined || s.tech.done.includes(n.id)) continue;
    expect(n.prereqs.every((p) => s.tech.done.includes(p)), n.id).toBe(true);
    s.tech.done.push(n.id);
    if (n.repeatable) s.tech.levels[n.id] = 1;
    delete s.tech.progress[n.id];
  }
  recomputeTechEffects(s);
  s.phase.current = 3;
  s.phase.enteredDay[3] = s.day;
  s.events.announced.push('ms:ROB');
  s.optimus.stock.lunar += 1e5;
  s.optimus.cumBuilt += 1e5;
  s.lunar.cargo.stockKg += 1e7;
  s.lunar.cargo.cumInKg += 1e7;
  // 合并 G 后：质量投射器、月面掩体要先研究对应节点才能立项（unlocksProject）；这里只测装配机制，直接记成已完成（同 m4-lunar.test.ts）
  for (const id of ['lunarMassDriver', 'lunarShelter']) if (!s.tech.done.includes(id)) s.tech.done.push(id);
  // M4-I：① ROB「观望」要等 ROB_EARLY_LEAD_DAYS 天月面机器人才完全自主（默认策略在阶段三以前选观望，参考线 ROB 在阶段二开头公开，
  // 摆到这里时还在等）；这条测试的“ROB 公开”指机器人已经落地，直接记 'robAdopted'。② 默认策略采用预研以后，阶段三开头几周里研究
  // 完成会把卫星质量配比调一次（散热板占比变了），套件要的三类物料跟着变；先让默认策略接着玩 60 天，等配比定下来再按它配月面产线
  // （按旧配比配的产线与新套件的配比、总量都对不上，参考线种子 1 多出约两成，到轨就丢，丢弃量超过下面的 25% 上限）。
  s.events.announced.push('robAdopted');
  expect(advance(s, 60, { policy: kitPolicy, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
  const k = moonKitSpec(s.orbital.design, currentSatTech(s));
  const perYear = s.orbital.lineCapacityPerYear * moonKgOf(k);
  expect(perYear).toBeGreaterThan(0);
  for (const [t, size] of [
    ['lunarBase', 1], ['lunarSolarField', 3e8], ['regolithSolarPlant', (perYear * k.panelKg) / moonKgOf(k)],
    ['regolithRadiatorPlant', (perYear * k.radiatorKg) / moonKgOf(k)], ['regolithStructurePlant', (perYear * kitStructureKg(k)) / moonKgOf(k)],
    ['massDriver', 1], ['lunarShelterTunnel', 2e4],
  ] as [ProjectTemplateId, number][]) startAndFinish(s, t, size);
  return s;
}

let cached: GameState | null = null;
/** phase3Game(1) 的拷贝（只算一次）。 */
function game(): GameState {
  if (cached === null) cached = phase3Game(1);
  return cloneState(cached);
}

/** 默认策略（去掉 I-b 的月面行动，见 kitPolicy）接着玩 days 天，不变量全开。 */
function run(s: GameState, days: number): void {
  expect(advance(s, days, { policy: kitPolicy, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
}

/** 阶段三的开局（只推进在轨模块用）：卫星产线每天 10 颗，芯片和钱都充足；地球入轨与月面投射由测试直接给。 */
function rig(): GameState {
  const s = createInitialState(1, { worldLine: 'reference' });
  s.phase.current = 3;
  s.phase.enteredDay[2] = 0;
  s.phase.enteredDay[3] = 0;
  s.orbital.lineCapacityPerYear = 10 * DAYS_PER_YEAR;
  s.orbital.productionPerYear = 10 * DAYS_PER_YEAR;
  s.chips.inventoryW = 1e12;
  s.chips.grade = { standard: 1e12, space: 0 };
  s.chips.reserved = { ground: 0, orbital: 0 };
  s.chips.split = { ground: 0.5, orbital: 0.5 };
  s.finance.pools.spacex = 1e15;
  s.finance.budget.shared = 1e15;
  return s;
}

/** 今天月面投射上轨道 n 颗套件要的物料（按套件配比；lunar 的发件箱与两个累计一起记，月球质量链照样闭合）。 */
function throwKits(s: GameState, k: SatSpec, n: number): void {
  const to = { panel: n * k.panelKg, radiator: n * k.radiatorKg, structure: n * kitStructureKg(k) };
  s.lunar.today.toOrbitKg = to;
  const kg = to.panel + to.radiator + to.structure;
  s.lunar.cum.launchedKg += kg;
  s.lunar.cum.builtKg += kg;
}

/** 今天把待发射清单整个送上轨道（launch 的当天量与累计一起记）。 */
function deliverAll(s: GameState): void {
  let kg = 0;
  for (const m of s.orbital.manifest) kg += m.count * m.spec.massKg;
  s.launch.today.deliveredKg.orbitalCompute = kg;
  s.launch.cum.deliveredKg.orbitalCompute += kg;
}

/** 只推进在轨模块一天（清当天的发件箱），然后检查全部不变量。 */
function orbitalDay(s: GameState): void {
  stepOrbital(s);
  s.lunar.today.toOrbitKg = { panel: 0, radiator: 0, structure: 0 };
  s.launch.today.deliveredKg.orbitalCompute = 0;
  s.day++;
  checkInvariants(s);
}

const kitCount = (s: GameState): number => s.orbital.manifest.reduce((a, m) => a + (m.spec.kit ? m.count : 0), 0);
const wholeCount = (s: GameState): number => s.orbital.manifest.reduce((a, m) => a + (m.spec.kit ? 0 : m.count), 0);

describe('计算套件的规格（moonKitSpec）', () => {
  it('发电、散热、芯片三约束（以及板温、剂量、壳层、能效）与同设计的地球整星相同；发射质量 = 计算载荷 + 地球平台件；月面部件按等效参数换算', () => {
    const s = createInitialState(1);
    const t = currentSatTech(s);
    const designs: SatDesign[] = [
      s.orbital.design,
      { ...s.orbital.design, shell: 'dawnDusk' },
      { ...s.orbital.design, sizeClass: 'heavy', massKg: SAT_HEAVY_MASS_KG },
    ];
    for (const d of designs) {
      const e = satSpec(d, t), k = moonKitSpec(d, t);
      expect([e.kit, k.kit]).toEqual([false, true]);
      expect(e.earthKg).toBe(e.massKg);
      expect(k.earthKg).toBe(k.massKg);
      expect(near(k.massKg, e.computeKg + e.busKg * LUNAR_KIT_CORE_BUS_SHARE, 1e-12)).toBe(true);
      for (const f of ['powerW', 'heatW', 'chipW', 'flopsPerJ', 'radiatorTempK', 'radiationRadPerYear', 'linkBps', 'spaceGradeShare', 'computeKg'] as const) {
        expect(k[f], `${d.sizeClass}/${d.shell} ${f}`).toBe(e[f]);
      }
      expect(k.shell).toBe(e.shell);
      expect(specEffectiveW(k)).toBe(specEffectiveW(e));
      // 功能等效：月壤太阳翼按 LUNAR_PANEL_W_PER_KG 给出同样的发电，月壤散热板按同样的面积给出同样的散热
      expect(near(k.panelKg * LUNAR_PANEL_W_PER_KG * t.powerAvailability * SHELL_DEFS[d.shell].sunGain, e.powerW, 1e-12)).toBe(true);
      expect(near(radiatorCapacityW(k.radiatorKg / LUNAR_RADIATOR_KG_PER_M2, t.emissivity, t.radiatorTempK), e.heatW, 1e-12)).toBe(true);
      expect(near(kitStructureKg(k), e.busKg * (1 - LUNAR_KIT_CORE_BUS_SHARE) * LUNAR_STRUCTURE_MASS_FACTOR, 1e-12)).toBe(true);
      // 装配后比地球整星重（月面工艺差），但地球只送套件
      expect(assembled(k).massKg).toBeGreaterThan(e.massKg);
      expect(k.massKg).toBeLessThan(0.3 * e.massKg);
    }
  });

  it('阶段一、二：在轨模块不碰物料仓（lunar 发件箱里有东西也不收），perKitKg 为 0；I-6 的参照阶段一停在初值、阶段二起每天记', () => {
    for (const phase of [1, 2]) {
      const s = createInitialState(1);
      s.phase.current = phase;
      s.lunar.today.toOrbitKg = { panel: 1e6, radiator: 1e6, structure: 1e6 };
      stepOrbital(s);
      expect(s.orbital.depot, `阶段 ${phase}`).toEqual(initDepot());
      if (phase === 1) expect(s.orbital.growth).toEqual(initGrowth());
      else expect(s.orbital.growth.cur.day).toBe(s.day);
    }
  });
});

describe('造套件还是整星、到轨装配、物料仓上限（直接推进在轨模块，每天查全部不变量）', () => {
  it('物料够一颗才造套件（并预订物料），不够造整星；预订的物料不丢；套件到轨当天装成 moon 批次；没有产线时多的物料丢弃', () => {
    const s = rig();
    const k = moonKitSpec(s.orbital.design, currentSatTech(s)), a = assembled(k);
    // 第 0 天：没有月面物料 → 10 颗整星
    orbitalDay(s);
    expect([kitCount(s), wholeCount(s)]).toEqual([0, 10]);
    // 第 1 天：投射上来 3.5 颗的物料 → 3 颗套件 + 7 颗整星；物料都留着（预订 3 颗）
    throwKits(s, k, 3.5);
    orbitalDay(s);
    expect([kitCount(s), wholeCount(s)]).toEqual([3, 17]);
    expect(near(depotMaterialKg(s.orbital), 3.5 * moonKgOf(k))).toBe(true);
    expect(s.orbital.depot.perKitKg).toEqual({ panel: k.panelKg, radiator: k.radiatorKg, structure: kitStructureKg(k) });
    // 第 2 天：产线停了 → 物料仓只留套件预订的 3 颗，多的半颗丢弃
    s.orbital.productionPerYear = 0;
    orbitalDay(s);
    expect(near(depotMaterialKg(s.orbital), 3 * moonKgOf(k))).toBe(true);
    expect(near(s.orbital.depot.scrappedKg, 0.5 * moonKgOf(k))).toBe(true);
    const need = kitMaterialNeed(s.orbital);
    expect(near(s.orbital.depot.panelKg, need.panel) && near(s.orbital.depot.radiatorKg, need.radiator) && near(s.orbital.depot.structureKg, need.structure)).toBe(true);
    // 第 3 天：清单整个入轨 → 17 颗地球整星，3 颗套件进物料仓当天装成 moon 批次
    deliverAll(s);
    orbitalDay(s);
    expect(s.orbital.manifest).toEqual([]);
    expect(depotKitCount(s.orbital)).toBe(0);
    const moon = s.orbital.cohorts.filter((c) => c.source === 'moon');
    expect(moon).toHaveLength(1);
    expect(moon[0].spec.kit).toBe(false);
    expect(moon[0].spec.earthKg).toBe(k.massKg);
    expect(near(moon[0].spec.massKg, a.massKg, 1e-12)).toBe(true);
    expect(near(moon[0].count, 3 * (1 - 0.03 / DAYS_PER_YEAR), 1e-6)).toBe(true); // 入轨当天就退化一天
    expect(depotMaterialKg(s.orbital)).toBeLessThan(1e-6);
    const tot = moonCohortTotals(s.orbital);
    expect(near(tot.moonKg, moon[0].count * moonKgOf(k), 1e-12)).toBe(true);
    expect(s.events.log.some((e) => e.text.includes('第一批月面物料装配'))).toBe(true);
    // 第 4 天：产线恢复，没有新物料 → 整星
    s.orbital.productionPerYear = 10 * DAYS_PER_YEAR;
    orbitalDay(s);
    expect([kitCount(s), wholeCount(s)]).toEqual([0, 10]);
  });

  it('物料仓上限：有产线时每类最多留“预订的 + 产线 LUNAR_DEPOT_BUFFER_DAYS 天要的”，多的丢弃（记进月球质量链）', () => {
    const s = rig();
    s.chips.inventoryW = 0; // 没有芯片：一颗也造不了，物料只能等或丢
    s.chips.grade = { standard: 0, space: 0 };
    const k = moonKitSpec(s.orbital.design, currentSatTech(s));
    throwKits(s, k, 1000);
    orbitalDay(s);
    const keep = 10 * LUNAR_DEPOT_BUFFER_DAYS; // 每天 10 颗 × 30 天
    expect(near(s.orbital.depot.panelKg, keep * k.panelKg)).toBe(true);
    expect(near(s.orbital.depot.radiatorKg, keep * k.radiatorKg)).toBe(true);
    expect(near(s.orbital.depot.structureKg, keep * kitStructureKg(k))).toBe(true);
    expect(near(s.orbital.depot.scrappedKg, (1000 - keep) * moonKgOf(k))).toBe(true);
    expect(near(s.lunar.cum.launchedKg, depotMaterialKg(s.orbital) + s.orbital.depot.scrappedKg)).toBe(true);
  });
});

describe('移除与合并：月球来源批次按地球、月面两部分记账', () => {
  /** rig 上摆 n 颗月面装配的卫星（地球链、月球链一起记）。 */
  function withMoonCohort(n: number): { s: GameState; a: SatSpec } {
    const s = rig();
    s.orbital.productionPerYear = 0;
    const a = assembled(moonKitSpec(s.orbital.design, currentSatTech(s)));
    s.orbital.cumBuiltKg += n * a.earthKg;
    s.launch.cum.deliveredKg.orbitalCompute += n * a.earthKg;
    s.lunar.cum.launchedKg += n * (a.massKg - a.earthKg);
    s.lunar.cum.builtKg += n * (a.massKg - a.earthKg);
    addCohort(s, n, a, 'moon');
    summarizeOrbital(s.orbital);
    s.day = 1; // 不变量的“metrics 与批次一致”从第 1 天起查
    checkInvariants(s);
    return { s, a };
  }

  it('退化、太阳风暴“照常运行”、整批离轨：地球部分进 cumRemovedKg，月面部分进 cumRemovedMoonKg；两条链照样闭合', () => {
    const { s, a } = withMoonCohort(100);
    const o = s.orbital, moonPart = a.massKg - a.earthKg;
    const check = (dc: number, r0: number, m0: number): void => {
      expect(dc).toBeGreaterThan(0);
      expect(near(o.cumRemovedKg - r0, dc * a.earthKg, 1e-9)).toBe(true);
      expect(near(o.cumRemovedMoonKg - m0, dc * moonPart, 1e-9)).toBe(true);
    };
    // 退化一天
    let r0 = o.cumRemovedKg, m0 = o.cumRemovedMoonKg, c0 = o.cohorts[0].count;
    orbitalDay(s);
    check(c0 - o.cohorts[0].count, r0, m0);
    // 太阳风暴“照常运行”
    r0 = o.cumRemovedKg; m0 = o.cumRemovedMoonKg; c0 = o.cohorts[0].count;
    const storm = { ...makeSolarStormDecision(), id: 'storm-test' } as unknown as Decision;
    expect(resolveOrbitalDecision(s, storm, 'ride')).toEqual({ ok: true });
    check(c0 - o.cohorts[0].count, r0, m0);
    checkInvariants(s);
    // 整批离轨
    r0 = o.cumRemovedKg; m0 = o.cumRemovedMoonKg; c0 = o.cohorts[0].count;
    expect(applyAction(s, { type: 'deorbitCohort', cohortId: o.cohorts[0].id })).toEqual({ ok: true });
    expect(o.cohorts).toHaveLength(0);
    check(c0, r0, m0);
    checkInvariants(s);
    expect(near(s.lunar.cum.launchedKg, o.cumRemovedMoonKg)).toBe(true);
  });

  it(`批次数超过 MAX_COHORTS（${MAX_COHORTS}）时合并最旧的：Σ 颗数 × 地球部分、Σ 颗数 × 月面部分、颗数都守恒；地球来源批次的地球部分仍 = 整星质量`, () => {
    const s = rig();
    const k = moonKitSpec(s.orbital.design, currentSatTech(s)), a = assembled(k), e = satSpec(s.orbital.design, currentSatTech(s));
    let n = 0, earth = 0, moon = 0;
    for (let i = 0; i < MAX_COHORTS + 40; i++) {
      const c = 1 + (i % 7);
      if (i % 5 === 4) { addCohort(s, c, { ...e, massKg: e.massKg * (1 + i / 900), earthKg: e.massKg * (1 + i / 900) }); continue; }
      // 规格各不相同：不会并进上一批
      const x = { ...a, earthKg: a.earthKg * (1 + i / 1000), massKg: a.massKg * (1 + i / 500), powerW: a.powerW * (1 + i / 700) };
      addCohort(s, c, x, 'moon');
      n += c; earth += c * x.earthKg; moon += c * (x.massKg - x.earthKg);
    }
    const ks = s.orbital.cohorts;
    expect(ks.length).toBe(MAX_COHORTS);
    let n2 = 0, earth2 = 0, moon2 = 0;
    for (const c of ks) {
      if (c.source === 'earth') { expect(c.spec.earthKg).toBe(c.spec.massKg); continue; }
      n2 += c.count; earth2 += c.count * c.spec.earthKg; moon2 += c.count * (c.spec.massKg - c.spec.earthKg);
      expect(c.spec.earthKg).toBeLessThan(c.spec.massKg);
    }
    expect(near(n2, n, 1e-12)).toBe(true);
    expect(near(earth2, earth, 1e-12)).toBe(true);
    expect(near(moon2, moon, 1e-12)).toBe(true);
  });
});

describe('月面投射按套件配比（lunar 读 orbital.depot.perKitKg）', () => {
  it('阶段三收盘写下每颗套件要的三类物料；第二天投射器按它的比例分三类（库存都够时）', () => {
    const s = rig();
    s.orbital.productionPerYear = 0;
    stepOrbital(s);
    const kk = s.orbital.depot.perKitKg;
    const k = moonKitSpec(s.orbital.design, currentSatTech(s));
    expect(kk).toEqual({ panel: k.panelKg, radiator: k.radiatorKg, structure: kitStructureKg(k) });
    // 月面：建好的基地（极地、电够一台投射器），三类库存都很多
    const E = START.engineering;
    s.lunar.base.built = true;
    s.lunar.base.onlineDay = s.day;
    s.lunar.base.powerW = 1e9;
    s.lunar.drivers.push({ id: 'md-test', throughputKgPerYear: E.massDriverThroughput.value, powerW: E.massDriverPower.value, onlineDay: s.day });
    s.lunar.stockKg = { panel: 1e9, radiator: 1e9, structure: 1e9 };
    s.lunar.cum.builtKg += 3e9;
    s.day++;
    stepLunar(s);
    const to = s.lunar.today.toOrbitKg;
    expect(to.panel + to.radiator + to.structure).toBeGreaterThan(0);
    expect(to.panel / to.radiator).toBeCloseTo(kk.panel / kk.radiator, 12);
    expect(to.structure / to.radiator).toBeCloseTo(kk.structure / kk.radiator, 12);
  });
});

describe('阶段三整条 tick（默认策略接着玩，不变量全开）', () => {
  it('造出计算套件、到轨装配成 moon 批次；物料仓每天不超过上限、不积压套件；moon 批次的地球部分比功率远高于地球整星；moonMassShare 上升', () => {
    const s = game();
    let sawKit = false;
    for (let d = 0; d < 450; d++) {
      run(s, 1);
      const o = s.orbital, dp = o.depot;
      const need = kitMaterialNeed(o);
      const perYear = Math.min(o.productionPerYear, o.lineCapacityPerYear);
      const buf = (perYear / DAYS_PER_YEAR) * LUNAR_DEPOT_BUFFER_DAYS;
      const kk = dp.perKitKg;
      expect(dp.panelKg).toBeLessThanOrEqual((need.panel + buf * kk.panel) * (1 + 1e-9) + 1e-6);
      expect(dp.radiatorKg).toBeLessThanOrEqual((need.radiator + buf * kk.radiator) * (1 + 1e-9) + 1e-6);
      expect(dp.structureKg).toBeLessThanOrEqual((need.structure + buf * kk.structure) * (1 + 1e-9) + 1e-6);
      expect(depotKitCount(o)).toBe(0);
      if (!sawKit && (o.manifest.some((m) => m.spec.kit) || o.held.some((m) => m.spec.kit))) sawKit = true;
    }
    expect(sawKit).toBe(true);
    const o = s.orbital;
    const m = moonCohortTotals(o);
    expect(m.satellites).toBeGreaterThan(100);
    let eMass = 0, eEff = 0;
    for (const c of o.cohorts) if (c.source === 'earth') { eMass += c.count * c.spec.massKg; eEff += c.count * specEffectiveW(c.spec); }
    const moonSp = m.effectiveW / m.massKg, earthSp = eEff / eMass, moonEarthPartSp = m.effectiveW / (m.massKg - m.moonKg);
    expect(moonSp).toBeLessThan(earthSp); // 月面工艺更重
    expect(moonEarthPartSp).toBeGreaterThan(3 * earthSp); // 但地球只送套件
    expect(moonMassShare(s)).toBeGreaterThan(0.5);
    expect(s.orbital.depot.scrappedKg).toBeLessThan(0.25 * s.lunar.cum.launchedKg); // 按套件配比投，丢弃的只是总量的富余
    expect(findJsonHazard(s)).toBeNull();
  });

  it('阶段三中途存档再读：接着跑 60 天逐位相同（含物料仓、在途套件、I-6 的参照）', () => {
    const s = game();
    run(s, 320);
    expect(moonCohortTotals(s.orbital).satellites).toBeGreaterThan(0);
    const r = deserializeState(serializeState(s));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.state;
    expect(json(t)).toBe(json(s));
    run(s, 60);
    run(t, 60);
    expect(json(t)).toBe(json(s));
  });
});

describe('chips.satChipW 按规格档的平台占比', () => {
  it('heavy 按重型的平台占比估单星芯片功率（芯片压力 = 年产 × 单星芯片功率，与 satSpec 一致）；ai1 的占比就是原来的常数', () => {
    expect(SAT_BUS_MASS_SHARE_BY_CLASS.ai1).toBe(SAT_BUS_MASS_SHARE); // ai1 的式子与原来逐位相同
    expect(SAT_BUS_MASS_SHARE_BY_CLASS.heavy).toBe(SAT_HEAVY_BUS_MASS_SHARE);
    expect(SAT_HEAVY_BUS_MASS_SHARE).not.toBe(SAT_BUS_MASS_SHARE);
    const base = createInitialState(1, { worldLine: 'reference' });
    base.phase.current = 2;
    for (const cls of ['ai1', 'heavy'] as const) {
      const a = cloneState(base);
      expect(applyAction(a, { type: 'setSatelliteSizeClass', sizeClass: cls })).toEqual({ ok: true });
      a.orbital.lineCapacityPerYear = 0;
      a.orbital.productionPerYear = 0;
      const b = cloneState(a);
      b.orbital.lineCapacityPerYear = 500;
      b.orbital.productionPerYear = 500;
      stepChips(a);
      stepChips(b);
      const perSat = (b.chips.pressure.demand - a.chips.pressure.demand) / 500;
      const want = satSpec(a.orbital.design, currentSatTech(a)).chipW;
      expect(near(perSat, want, 1e-9), `${cls}: ${perSat} vs ${want}`).toBe(true);
      const d = a.orbital.design;
      const oldConst = d.massKg * (1 - SAT_BUS_MASS_SHARE) * d.computeShare * START.engineering.computePayloadSpecificPower.value;
      expect(near(perSat, oldConst, 1e-9)).toBe(cls === 'ai1');
    }
  });
});
