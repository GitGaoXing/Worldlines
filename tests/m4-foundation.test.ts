// M4 地基的骨架测试：新切片与新字段的初值（阶段一行为不变）、桩是空操作、新切片的 initX 不读世界线参数、每日顺序的两个新槽、
// 新随机流、流速接口、存档 4 → 5 迁移（第 3、4 版的 fixture）与冻结的 3 → 4、新行动与新决策种类的桩、satComputeWPerKg 漏读的修正、
// runPhases 骨架。阶段二、三门槛的判定在 tests/phases.test.ts。各实现包在自己的测试文件里补具体行为。
//
// fixture（tests/fixtures/）由地基包生成，之后不要重新生成（它们记的是旧版本代码的结果）：
// - save-v4.json：M3 收尾时的代码（第 4 版），种子 42、默认的抽样世界线、默认策略玩 800 天后存档。
// - save-v4.cont364.json：同一存档在 M3 代码里按默认策略再推进 364 天后的关键量。
// - save-v3.json：M2 收尾时的代码（第 3 版，提交 3c0986d），同样的玩法，800 天后存档。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BASE_DAYS_PER_MINUTE, DAYS_PER_YEAR, LUNAR_CARGO_FLIGHTS_PER_DELIVERY, OPTIMUS_CAPACITY_PER_YEAR, OPTIMUS_FIRST_UNIT_COST_USD, PHASE_SPEED_FACTOR,
  SPEED_MULTIPLIERS,
} from '../src/data/balance';
import type { WorldParams } from '../src/data/priors';
import { START } from '../src/data/start2027';
import { TECH_BONUS_KEYS, TECH_EFFECT_KEYS, TECH_FLAGS } from '../src/data/tech';
import { applyAction, DECISION_HANDLERS, validateShape, type Action } from '../src/sim/actions';
import { stepChips } from '../src/sim/chips';
import type { Decision, DecisionKind } from '../src/sim/events';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { padFaaCap } from '../src/sim/launch';
import { reconstructPublicWeeks } from '../src/sim/selectors';
import { frontierFlopsPerWattFromEff } from '../src/forecast/calibrate';
import { initLunar, moonMassShare, playerSpacePowerW, stepLunar } from '../src/sim/lunar';
import { snapshotFromReading } from '../src/sim/markets';
import { initOptimus, stepOptimus } from '../src/sim/optimus';
import { currentSatTech, satSpec, stepOrbital, summarizeOrbital } from '../src/sim/orbital';
import { daysForMinutes, daysPerMinute, minutesForDays, phaseSpeedFactor } from '../src/sim/pacing';
import { defaultPolicy } from '../src/sim/policy';
import { createStreams, deriveStreamSeed, STREAM_IDS } from '../src/sim/random';
import { cloneState, createInitialState, SCHEMA_VERSION, type GameState, type InitContext } from '../src/sim/state';
import { techBonus, techEffect, techUnlocked } from '../src/sim/tech';
import { advance } from '../src/sim/tick';
import { deserializeState, MIGRATIONS } from '../src/save/codec';
import { runPhase1, runPhases } from '../tools/simulate';

type J = Record<string, any>;

const json = (x: unknown): string => JSON.stringify(x);
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

/**
 * 4 → 5 迁移按存档时的现值补、没存过档的一局停在初值的桩字段：optimus（照 companies.optimus）、chips.grade（照库存）、
 * orbital.shells（照在轨颗数）。地基里没有 step 维护也没有 step 读它们，所以其余字段照样逐位相同。
 */
function withoutDerivedStubs(s: GameState): J {
  const o = JSON.parse(json(s)) as J;
  delete o.optimus; delete o.chips.grade; delete o.orbital.shells;
  return o;
}

/** 动态键的表（键是科技节点 id，随进度变）：只比“是对象”，不比键。 */
const DYNAMIC_KEY_PATHS = new Set(['tech.progress', 'tech.doneDay', 'events.publicWeeks']);   // M5 P5：publicWeeks 的键是已公开的事件

/**
 * 两个状态的形状差异：只比对象的键与值的类别（对象 / 数组 / 标量的 typeof）；任一边是 null 的不比（可空字段）；
 * 数组两边都非空时比第一个元素。返回差异的说明，形状相同返回空数组。
 */
/** 世界模型 v1.5：世界层第一步（k = 0）记的快照 ms.A2027 只在没存过档的一局里有（旧存档读档后不补，见 world.ts）。 */
const V15_A2027_ONLY_FRESH = 'world.state.ms.A2027：只在后者';

function shapeDiff(a: unknown, b: unknown, path = '', out: string[] = []): string[] {
  if (a === null || b === null) return out;
  const kind = (x: unknown): string => (Array.isArray(x) ? 'array' : typeof x === 'object' ? 'object' : typeof x);
  const ka = kind(a), kb = kind(b);
  if (ka !== kb) { out.push(`${path}：${ka} ≠ ${kb}`); return out; }
  if (ka === 'array') {
    const xa = a as unknown[], xb = b as unknown[];
    if (xa.length > 0 && xb.length > 0) shapeDiff(xa[0], xb[0], `${path}[0]`, out);
    return out;
  }
  if (ka !== 'object' || DYNAMIC_KEY_PATHS.has(path)) return out;
  const ak = Object.keys(a as J), bk = Object.keys(b as J);
  for (const k of ak) if (!bk.includes(k)) out.push(`${path ? `${path}.` : ''}${k}：只在前者`);
  for (const k of bk) if (!ak.includes(k)) out.push(`${path ? `${path}.` : ''}${k}：只在后者`);
  for (const k of ak) if (bk.includes(k)) shapeDiff((a as J)[k], (b as J)[k], path ? `${path}.${k}` : k, out);
  return out;
}

const isPlainObject = (x: unknown): x is J => x !== null && typeof x === 'object' && !Array.isArray(x);

/**
 * 旧状态的每个叶子在新状态里是否原样不变：对象逐键、等长数组逐个元素比；元素是对象时只比旧键（迁移给每颗卫星的规格补了新键）。
 * 返回变了（或没了）的路径。M4-I 起和 addedDiff 一起替代“与当前代码同一局整状态逐键相同”（见用处）。
 */
function carriedOverDiff(old: unknown, now: unknown, path = '', out: string[] = []): string[] {
  if (isPlainObject(old) && isPlainObject(now)) {
    for (const k of Object.keys(old)) carriedOverDiff(old[k], now[k], path ? `${path}.${k}` : k, out);
  } else if (Array.isArray(old) && Array.isArray(now) && old.length === now.length) {
    old.forEach((x, i) => carriedOverDiff(x, now[i], `${path}[${i}]`, out));
  } else if (json(old) !== json(now)) out.push(path);
  return out;
}

/** 新状态里旧状态没有的键（含数组元素里新加的键）：值与参照状态同一处不同的，返回路径。 */
function addedDiff(old: unknown, now: unknown, ref: unknown, path = '', out: string[] = []): string[] {
  if (isPlainObject(now)) {
    for (const k of Object.keys(now)) {
      const p = path ? `${path}.${k}` : k;
      const r = isPlainObject(ref) ? ref[k] : undefined;
      if (isPlainObject(old) && k in old) addedDiff(old[k], now[k], r, p, out);
      else if (json(now[k]) !== json(r)) out.push(p);
    }
  } else if (Array.isArray(now) && Array.isArray(old)) {
    now.forEach((x, i) => addedDiff(old[i], x, Array.isArray(ref) ? ref[i] : undefined, `${path}[${i}]`, out));
  }
  return out;
}

let fresh800: GameState | null = null;
/** 当前代码里从头玩 fixture 那一局（种子 42、抽样世界线、默认策略）到第 800 天。 */
function freshAt800(): GameState {
  if (fresh800 === null) {
    fresh800 = createInitialState(42);
    advance(fresh800, 800, { policy: defaultPolicy });
  }
  return cloneState(fresh800);
}

describe('M4 地基：新切片与新字段的初值（阶段一行为不变）', () => {
  it('开局：第 5 版；optimus 按 START、lunar 全零；既有切片的新字段是中性值；新科技键中性；状态是纯 JSON', () => {
    const s = createInitialState(1);
    expect(SCHEMA_VERSION).toBe(7); // M4-M 升到 6（季度市场快照；5 → 6 的迁移见 tests/m4-m.test.ts）；M5 地基升到 7（tests/m5-foundation.test.ts）
    expect(s.schema).toBe(7);
    // optimus：年产 = START，存量 0。M4-C：Optimus 从 companies 搬进了 optimus 切片（companies 里没有了）；开局产线 ol0 的满产
    // = M3 的产能上限 OPTIMUS_CAPACITY_PER_YEAR，当前年产单独记（逐位照 M3 扩产），产能没付过钱；召回多一个处理方式 mode。
    expect(s.optimus.perYear).toBe(START.tesla.optimusProduction.value);
    expect('optimus' in s.companies).toBe(false);
    expect(s.optimus.lines).toEqual([{ id: 'ol0', capacityPerYear: OPTIMUS_CAPACITY_PER_YEAR, onlineDay: 0, perYear: s.optimus.perYear, prepaid: false }]);
    expect(s.optimus.stock).toEqual({ factory: 0, external: 0, lunar: 0, idle: 0 });
    expect(s.optimus.targetPerYear).toBeNull();
    expect(s.optimus.unitCostUsd).toBe(OPTIMUS_FIRST_UNIT_COST_USD);
    expect(s.optimus.recall).toEqual({ active: false, untilDay: -1, severity: 0, mode: 'none' });
    // lunar：全零（极地起步：polarShare = 1），阶段三的两个读数
    expect(s.lunar.base).toEqual({ built: false, onlineDay: -1, powerW: 0, storageWh: 0, polarShare: 1 });
    expect(s.lunar.drivers).toEqual([]);
    expect(s.lunar.window).toEqual({ day: [], earthKg: [], moonKg: [], earthSumKg: 0, moonSumKg: 0 });
    expect(moonMassShare(s)).toBe(0);
    expect(playerSpacePowerW(s)).toBe(s.orbital.metrics.powerW);
    // 在轨
    expect([s.orbital.design.shell, s.orbital.design.sizeClass]).toEqual(['sso', 'ai1']);
    expect(s.orbital.shells).toEqual({ sso: { sats: 0, debrisIndex: 0 }, dawnDusk: { sats: 0, debrisIndex: 0 } });
    expect(s.orbital.kessler).toEqual({ cascadeActive: false, untilDay: -1, lossRatePerYear: 0, shell: null }); // M4-A：加了 shell
    expect([s.orbital.metrics.backhaulBps, s.orbital.metrics.sellableFlops, s.orbital.metrics.specificPowerWPerKg]).toEqual([0, 0, 0]);
    const spec = satSpec(s.orbital.design, currentSatTech(s));
    // M4-A：年剂量 = sso 的年剂量（START），不再是 0
    expect([spec.radiatorTempK, spec.linkBps, spec.radiationRadPerYear]).toEqual([START.engineering.radiatorTempAi1.value, 0, START.engineering.leoDosePerYearSso.value]);
    // 芯片、算力、发射、公司、监督、市场
    expect(s.chips.modules).toEqual([]);
    expect(s.chips.grade).toEqual({ standard: 0, space: 0 });
    expect([s.compute.backhaulLimited, s.compute.soldFlops]).toEqual([false, 0]);
    expect(s.launch.payloadClassKg).toEqual({ orbitalCompute: s.launch.starship.payloadKg, lunarCargo: 0 });
    expect(s.launch.cislunarMultiplier).toBe(LUNAR_CARGO_FLIGHTS_PER_DELIVERY);
    expect(s.launch.starship.padAnnualCap).toEqual(Array.from({ length: s.launch.starship.pads }, (_, i) => padFaaCap(i)));
    expect([s.launch.today.deliveredKg.lunarCargo, s.launch.cum.deliveredKg.lunarCargo, s.launch.cum.lostKg.lunarCargo]).toEqual([0, 0, 0]);
    expect(s.companies.boring.lunarTunnelMPerWeek).toBe(0);
    expect(s.oversight.jobsToGrok).toEqual({ share: 0, appliedDay: -1 });
    const zero = { capUsdPerYear: 0, salesUsdPerYear: 0, revenueUsdPerYear: 0 };
    expect(s.markets.phys).toEqual({ physStructured: zero, physUnstructured: zero });
    for (const k of TECH_EFFECT_KEYS) expect(techEffect(s, k), k).toBe(1);
    for (const k of TECH_BONUS_KEYS) expect(techBonus(s, k), k).toBe(0);
    for (const f of TECH_FLAGS) expect(techUnlocked(s, f), f).toBe(false);
    expect(findJsonHazard(s)).toBeNull();
  });

  it('新切片的 initX 不读 ctx.params、不抽随机数；换种子、换世界线，初值都一样', () => {
    const s = createInitialState(7, { worldLine: 'sampled' });
    const trap = new Proxy({} as WorldParams, {
      get: (_t, k) => { throw new Error(`initX 读了 ctx.params.${String(k)}`); },
      has: (_t, k) => { throw new Error(`initX 查了 ctx.params 里有没有 ${String(k)}`); },
      ownKeys: () => { throw new Error('initX 枚举了 ctx.params'); },
    });
    const rng = { ...s.rng };
    const ctx: InitContext = { rng, params: trap, reading: s.world.reading };
    expect(initOptimus(ctx)).toEqual(s.optimus);
    expect(initLunar(ctx)).toEqual(s.lunar);
    expect(rng).toEqual(s.rng);
    const r = createInitialState(8, { worldLine: 'reference' });
    expect(r.optimus).toEqual(s.optimus);
    expect(r.lunar).toEqual(s.lunar);
  });

  it('每日顺序：optimus 在 chips 之后、ground 之前（4b），lunar 在 launch 之后、orbital 之前（6b），其余顺序不动', () => {
    const src = readFileSync(new URL('../src/sim/tick.ts', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('export function stepDayInPlace'));
    const order = ['stepCompanies(s)', 'stepProjects(s)', 'stepChips(s)', 'stepOptimus(s)', 'stepGround(s)', 'stepLaunch(s)', 'stepLunar(s)', 'stepOrbital(s)', 'stepCompute(s)'];
    const at = order.map((c) => body.indexOf(c));
    for (let i = 0; i < order.length; i++) expect(at[i], order[i]).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < order.length; i++) expect(at[i] > at[i - 1], `${order[i - 1]} → ${order[i]}`).toBe(true);
  });

  it('桩是空操作：默认策略玩 900 天，新切片停在初值、桩字段不动、批次记 earth / sso，不变量全程成立', () => {
    const s = createInitialState(3);
    advance(s, 900, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    const before = json(s);
    stepLunar(s);
    expect(json(s)).toBe(before);
    const ctx: InitContext = { rng: s.rng, params: s.world.params, reading: s.world.reading };
    // M4-C：Optimus 不再是桩（产量从 companies 搬了过来，阶段一照 M3 的式子推进）：年产停在开局值，累计每天加 年产 / 364，全在工厂。
    expect(s.phase.current).toBe(1);
    expect(s.optimus.perYear).toBe(START.tesla.optimusProduction.value);
    expect(s.optimus.cumBuilt).toBeCloseTo((900 * START.tesla.optimusProduction.value) / DAYS_PER_YEAR, 6);
    expect(s.optimus.stock).toEqual({ factory: s.optimus.cumBuilt, external: 0, lunar: 0, idle: 0 });
    expect(s.optimus.cumRetired).toBe(0);
    expect(s.lunar).toEqual(initLunar(ctx));
    expect(s.orbital.cohorts.length).toBeGreaterThan(0);
    for (const c of s.orbital.cohorts) {
      expect([c.source, c.shell, c.cumDoseRad]).toEqual(['earth', 'sso', 0]);
      expect([c.spec.radiatorTempK, c.spec.linkBps, c.spec.radiationRadPerYear]).toEqual([START.engineering.radiatorTempAi1.value, 0, START.engineering.leoDosePerYearSso.value]);
    }
    // M4-A：壳层颗数每天按批次重算（阶段一全在 sso），碎片指数不动
    expect(s.orbital.shells).toEqual({ sso: { sats: s.orbital.metrics.satellites, debrisIndex: 0 }, dawnDusk: { sats: 0, debrisIndex: 0 } });
    expect(s.chips.grade.standard + s.chips.grade.space).toBeCloseTo(s.chips.inventoryW, 3); // M4-B 起 grade 由 chips 维护（原为停在 {0,0} 的桩）
    expect(s.launch.starship.padAnnualCap).toEqual(Array.from({ length: s.launch.starship.pads }, (_, i) => padFaaCap(i)));
    expect(s.launch.cum.deliveredKg.lunarCargo).toBe(0);
    expect(s.oversight.jobsToGrok).toEqual({ share: 0, appliedDay: -1 });
    expect(s.markets.phys.physStructured.revenueUsdPerYear + s.markets.phys.physUnstructured.revenueUsdPerYear).toBe(0);
    // M4-C：stepOptimus 推进一天 = M3 的 companies 那一行（stock += perYear / 364）
    const cum0 = s.optimus.cumBuilt;
    stepOptimus(s);
    expect(s.optimus.cumBuilt).toBe(cum0 + START.tesla.optimusProduction.value / DAYS_PER_YEAR);
  });
});

describe('M4 地基：随机流与流速', () => {
  it('新随机流只往后加（M4 地基：orbit、optimus、lunar；M4-M：marketShock），第 4 版的 14 条流顺序与种子不变', () => {
    const v4 = ['world', 'projects', 'launch', 'grid', 'signals', 'events', 'market', 'merger', 'release', 'lease', 'grokBonus', 'eta', 'tech', 'oversight'];
    expect(STREAM_IDS.slice(0, v4.length)).toEqual(v4);
    expect(STREAM_IDS.slice(v4.length)).toEqual(['orbit', 'optimus', 'lunar', 'marketShock', 'replication', 'signalsFpw']); // M5 地基：replication；M5 P5：signalsFpw
    const r = createStreams(99);
    for (const id of STREAM_IDS) expect(r[id], id).toBe(deriveStreamSeed(99, id));
  });

  it('流速接口：阶段一、倍速 1 逐位等于 BASE_DAYS_PER_MINUTE；各阶段、各倍速与界面 store 现在的算法逐位相同', () => {
    expect(daysPerMinute(1)).toBe(BASE_DAYS_PER_MINUTE);
    expect(phaseSpeedFactor(1)).toBe(1);
    for (const speed of SPEED_MULTIPLIERS) {
      for (let p = 1; p <= 7; p++) {
        const pf = PHASE_SPEED_FACTOR[p - 1] ?? PHASE_SPEED_FACTOR[PHASE_SPEED_FACTOR.length - 1];
        expect(daysPerMinute(p, speed), `阶段 ${p}、×${speed}`).toBe(BASE_DAYS_PER_MINUTE * speed * pf);
      }
    }
    for (const d of [1, 364, 1386, 1624.5]) {
      expect(minutesForDays(d, 1)).toBe(d / BASE_DAYS_PER_MINUTE);
      expect(daysForMinutes(minutesForDays(d, 3), 3)).toBeCloseTo(d, 9);
    }
  });
});

describe('M4 地基：存档 4 → 5（fixture）', () => {
  const v4Text = fixture('save-v4.json');
  const v4 = JSON.parse(v4Text) as { schema: number; state: J };
  const cont = JSON.parse(fixture('save-v4.cont364.json')) as J;

  it('第 4 版存档读成第 5 版：存档里的字段原样不变，新字段与当前代码同一局的值相同（桩字段除外），桩字段按存档时的现值补', () => {
    expect(v4.schema).toBe(4);
    const r = deserializeState(v4Text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.migratedFrom).toBe(4);
    const m = r.state;
    expect(m.schema).toBe(7); // 4 → 5 → 6（M4-M）→ 7（M5 地基）
    expect(findJsonHazard(m)).toBeNull();
    checkInvariants(m);
    // M4-I 改了默认策略在阶段一的行为（采用预研：阶段一的树做完不再把研究支出降到维持水平，下一阶段的节点接着排；阶段一给
    // Terafab 一期开加急档；balance 多备飞船），当前代码从头玩到第 800 天已经不是存档里那一局（M3 代码按 M3 的默认策略玩的：
    // 钱、科技、世界读数都差开了），原来的“与没存过档的同一局整状态逐键相同”不再成立。拆成两半比：
    // ① 存档里有的字段迁移后原样不变——变了的只有版本号和搬进 optimus 切片的两处（下面另比）；
    // ② 第 5 版新加的字段（含每颗卫星规格里新加的键）与当前代码同一局第 800 天的值相同（桩字段另比；在轨比功率是按机队算的读数，
    //    两条历史累加的顺序不同，末位会差，比到 1e-9）。形状与当前代码相同。
    const fresh = freshAt800();
    // M5 P5：读数的 exo 与每瓦算力是可选项，P5 之前出的读数没有（面板跳过、按纯世界线推那几周），只在当前代码这一局里有；
    // M5 LKF：读数的 snaps（季度市场快照的面板记录）同样是可选项
    const p5Optional = /^signals\.readings\[0\]\.(exo|snaps|values\.frontierFlopsPerWatt|logSd\.frontierFlopsPerWatt)：只在后者$/;
    expect(shapeDiff(m, fresh).filter((d) => !p5Optional.test(d) && d !== V15_A2027_ONLY_FRESH)).toEqual([]);
    // M5 D5a：安全节点的效果从 alignmentRiskRate 挪到 safetyResearch，6 → 7 按当前节点表重算科技缓存，这两个键跟着变
    expect(carriedOverDiff(v4.state, JSON.parse(json(m))).sort()).toEqual([
      'companies.optimus', 'companies.targets.optimusPerYear', 'schema', 'tech.effects.alignmentRiskRate', 'tech.effects.safetyResearch',
    ]);
    const sp = 'orbital.metrics.specificPowerWPerKg';
    // M4-M 的 5 → 6 按设计给季度市场快照取存档时的真值、冲击与其方差全为 0、marketShock 流取派生种子（没存过档的一局是抽出来的），另比
    const snap = ['markets.snapshot', 'markets.shock', 'markets.shockVar', 'rng.marketShock'];
    // 先验 v1.3：6 → 7 给旧世界线补 σ_R = 1（存档那一局是在 v1.2 下抽的，研究投入是柯布-道格拉斯），没存过档的一局是新抽的，另比
    const sigR = 'world.params.sigR';
    // 世界模型 v1.4：6 → 7 再补 AR 门槛的斜率 v（由存档的 G_AR 反推）与 λ_AL（先验中位），没存过档的一局是新抽的，另比
    // 世界模型 v1.5：同样补认知类部署的 θ = 1（旧世界线照 v1.4 的式子走），没存过档的一局是新抽的，另比
    const v14 = ['world.params.v', 'world.params.lamAL', 'world.params.depTheta'];
    // M5 P5：6 → 7 补每瓦算力的流（派生种子；没存过档的一局抽过）、公开事件的登记周数（由存档的世界层状态还原）、外部输入时间线（从空串记起）、
    // 公开每瓦算力（W-22：置为存档当时的真值，没存过档的一局是读数的累计最大值），另比
    const p5 = ['rng.signalsFpw', 'events.publicWeeks', 'signals.exoPending', 'signals.fpwPublic'];
    expect(addedDiff(v4.state, withoutDerivedStubs(m), withoutDerivedStubs(fresh)).filter((p) => p !== sp && p !== sigR && !v14.includes(p) && p !== 'run' && !snap.includes(p) && !p5.includes(p))   // run：D5c 的 sidekick.lastSnapDay 随游戏天数维护，新开局的值不同
    ).toEqual([]);
    expect(m.world.params.sigR).toBe(1);
    expect(m.world.params.G_AR).toBe((v4.state as { world: { params: { G_AR: number } } }).world.params.G_AR);
    expect(m.world.params.lamAL).toBe(1.5);
    expect(m.world.params.depTheta).toBe(1);
    expect(Number.isFinite(m.world.params.v)).toBe(true);
    expect(m.rng.signalsFpw).toBe(deriveStreamSeed(42, 'signalsFpw'));
    expect(m.events.publicWeeks).toEqual(reconstructPublicWeeks(m));
    expect(m.signals.exoPending).toBe('');
    expect(m.signals.fpwPublic).toBe(frontierFlopsPerWattFromEff(m.world.state.eff));
    expect(m.markets.snapshot).toEqual(snapshotFromReading(m.world.reading, m.day));
    expect(m.markets.shock.every((z) => z === 0)).toBe(true);
    expect(m.markets.shockVar.every((v) => v === 0)).toBe(true);
    expect(m.rng.marketShock).toBe(deriveStreamSeed(42, 'marketShock'));
    // M4 修复 G8：阶段一的研究节点工作量 ×2，当前代码同一局的太阳翼节点晚做完，第 800 天的机队规格与存档里那一局不同（在轨比功率差约 1%）；
    // 改成与迁移后机队按 summarizeOrbital 重算的值比（迁移注释写的“与 summarizeOrbital 同式”）
    const re = cloneState(m);
    summarizeOrbital(re.orbital);
    expect(m.orbital.metrics.specificPowerWPerKg).toBeCloseTo(re.orbital.metrics.specificPowerWPerKg, 9);
    const old = v4.state;
    expect(m.optimus.perYear).toBe(old.companies.optimus.perYear);
    // M4-C：ol0 的形状同新开局（满产 = M3 的产能上限，当前年产单独记）；搬完删掉 companies.optimus 与 targets.optimusPerYear，
    // 迁移来的 Optimus 与当前代码从头玩到同一天的逐位相同（年龄环按匀速摊，是近似，不比）。
    expect(m.optimus.lines).toEqual([{ id: 'ol0', capacityPerYear: OPTIMUS_CAPACITY_PER_YEAR, onlineDay: 0, perYear: old.companies.optimus.perYear, prepaid: false }]);
    expect(m.optimus.stock).toEqual({ factory: old.companies.optimus.stock, external: 0, lunar: 0, idle: 0 });
    expect([m.optimus.cumBuilt, m.optimus.cumRetired]).toEqual([old.companies.optimus.stock, 0]);
    expect(m.optimus.targetPerYear).toBe(old.companies.targets.optimusPerYear);
    expect('optimus' in m.companies).toBe(false);
    expect('optimusPerYear' in m.companies.targets).toBe(false);
    const f = freshAt800().optimus;
    expect([m.optimus.perYear, m.optimus.cumBuilt, m.optimus.stock, m.optimus.lines, m.optimus.unitCostUsd]).toEqual([f.perYear, f.cumBuilt, f.stock, f.lines, f.unitCostUsd]);
    expect(m.chips.grade).toEqual({ standard: old.chips.inventoryW, space: 0 });
    expect(m.orbital.shells).toEqual({ sso: { sats: old.orbital.metrics.satellites, debrisIndex: 0 }, dawnDusk: { sats: 0, debrisIndex: 0 } });
    expect(m.lunar).toEqual(createInitialState(1).lunar);
  });

  it('迁移后接着跑 364 天：旧字段与同一存档在 M3 代码里接着跑的结果逐位相同（钱、Grok 与行动数除外），不变量全程成立', () => {
    const r = deserializeState(v4Text);
    if (!r.ok) throw new Error(r.error);
    const s = r.state;
    const res = advance(s, cont.contDays as number, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    expect(res.stoppedBy).toBe(cont.stoppedBy);
    expect(s.day).toBe(cont.day);
    expect(s.phase.current).toBe(cont.phase);
    expect(s.phase.enteredDay).toEqual(cont.enteredDay);
    // M4-I：这一年里（第 913 天）阶段一的科技树做完了，M3 的默认策略随即把研究支出降到维持水平；现在接着预研阶段二的节点、支出
    // 不降，还给 Terafab 一期开了加急档：花钱的节奏与 M3 不同，现金池、Grok 能力（研究支出喂它）、行动数和 M3 差开（种子 42：
    // G 2.026 vs 1.961，研究支出 50 亿 vs 15 亿/年，行动 133 vs 114，一期加急档 3 vs 2；现金还受 M 的季度市场快照与备用飞船 1 → 6 影响），
    // 不再比；债务两边相同（Tesla 95 亿、SpaceX 388 亿，J 核实），加回断言。预研的节点到阶段二才生效，下面的实物量、科技、信誉、随机流
    // 仍与 M3 逐位相同。
    expect(Object.fromEntries(Object.entries(s.finance.entities).map(([k, v]) => [k, v.debtUsd]))).toEqual(cont.debtUsd);
    expect(s.orbital.metrics.effectiveW).toBe(cont.orbitalEffectiveW);
    expect(s.orbital.metrics.massKg).toBe(cont.orbitalMassKg);
    expect(s.orbital.metrics.satellites).toBe(cont.orbitalSatellites);
    expect(s.ground.metrics.effectiveW).toBe(cont.groundEffectiveW);
    expect(s.chips.inventoryW).toBe(cont.chipsInventoryW);
    expect(s.launch.starship.flightsGame).toBe(cont.flightsGame);
    expect(s.projects.credibility).toBe(cont.credibility);
    // M4-C：Optimus 搬进了 optimus 切片：年产读 optimus.perYear；M3 的存量（累计造出）= optimus.cumBuilt，阶段一没有退役，也 = 工厂存量
    expect(s.optimus.perYear).toBe(cont.optimusPerYear);
    expect(s.optimus.cumBuilt).toBe(cont.optimusStock);
    expect(s.optimus.stock.factory).toBe(cont.optimusStock);
    expect(s.tech.done).toEqual(cont.techDone);
    expect([s.stats.daysStepped, s.stats.decisionsAnswered]).toEqual([cont.stats.daysStepped, cont.stats.decisionsAnswered]);
    const oldRng = cont.rng as Record<string, number>;
    expect(Object.keys(oldRng).length).toBe(14);
    for (const id of Object.keys(oldRng)) expect(s.rng[id as keyof typeof s.rng], id).toBe(oldRng[id]);
  });
});

describe('M4 地基：存档 3 → 4 → 5（fixture）与冻结的 3 → 4', () => {
  const v3Text = fixture('save-v3.json');
  const v3 = JSON.parse(v3Text) as { schema: number; state: J };
  const v4 = JSON.parse(fixture('save-v4.json')) as { schema: number; state: J };

  it('冻结的 3 → 4 只产出第 4 版的形状：与 M3 代码存的第 4 版存档形状相同，没有第 5 版的字段', () => {
    expect(v3.schema).toBe(3);
    const s4 = MIGRATIONS[3](JSON.parse(json(v3.state)) as J) as J;
    expect(shapeDiff(s4, v4.state)).toEqual([]);
    expect('optimus' in s4 || 'lunar' in s4).toBe(false);
    expect(Object.keys(s4.rng).sort()).toEqual(Object.keys(v4.state.rng).sort());
    expect(Object.keys(s4.tech.effects).sort()).toEqual(Object.keys(v4.state.tech.effects).sort());
    expect(Object.keys(s4.tech.bonuses).sort()).toEqual(Object.keys(v4.state.tech.bonuses).sort());
    expect(Object.keys(s4.tech.flags).sort()).toEqual(Object.keys(v4.state.tech.flags).sort());
  });

  it('第 3 版存档读成第 5 版：形状与当前代码的同一局相同，接着跑 364 天不变量全程成立', () => {
    const r = deserializeState(v3Text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.migratedFrom).toBe(3);
    const s = r.state;
    expect(s.schema).toBe(7); // 3 → 4 → 5 → 6（M4-M）→ 7（M5 地基）
    expect(findJsonHazard(s)).toBeNull();
    // 世界模型 v1.5：世界层在第一步（k = 0）记快照 ms.A2027，旧存档里没有、读档后也不补（不是起点那一步），只在当前代码这一局里有
    expect(shapeDiff(s, freshAt800()).filter((d) => d !== V15_A2027_ONLY_FRESH)).toEqual([]);
    expect(Object.keys(s.rng).sort()).toEqual([...STREAM_IDS].sort());
    checkInvariants(s);
    const day0 = s.day;
    const res = advance(s, 364, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    expect(res.stoppedBy).toBe('days');
    expect(s.day).toBe(day0 + 364);
    expect(findJsonHazard(s)).toBeNull();
  });
});

describe('M4 地基：新行动与新决策种类', () => {
  const stubs: Action[] = [
    { type: 'setSatelliteShell', shell: 'dawnDusk' },
    { type: 'setSatelliteSizeClass', sizeClass: 'heavy' },
    { type: 'deorbitCohort', cohortId: 'c1' },
    { type: 'setJobsToGrok', share: 0.3 },
    { type: 'setOptimusDeployment', factory: 0.5, external: 0.3, lunar: 0, idle: 0.2 },
  ];

  it('形状校验', () => {
    for (const a of stubs) expect(validateShape(a), a.type).toBeNull();
    const bad: unknown[] = [
      { type: 'setSatelliteShell', shell: 'geo' },
      { type: 'setSatelliteSizeClass', sizeClass: 'tiny' },
      { type: 'deorbitCohort', cohortId: '' },
      { type: 'setJobsToGrok', share: 1.5 },
      { type: 'setOptimusDeployment', factory: 0.5, external: 0.3, lunar: 0, idle: 0.1 },
      { type: 'setOptimusDeployment', factory: -0.1, external: 0.6, lunar: 0.3, idle: 0.2 },
    ];
    for (const a of bad) expect(validateShape(a)?.ok, json(a)).toBe(false);
  });

  it('还没开放的新行动返回 unsupported，状态和行动计数都不变（M4-C 开放了 setJobsToGrok、setOptimusDeployment，见 tests/m4-optimus.test.ts）', () => {
    const s = createInitialState(2);
    const before = json(s);
    // M4-A：三个在轨行动已实现，阶段一返回 blocked（要到阶段二）
    const phase2Only = new Set(['setSatelliteShell', 'setSatelliteSizeClass', 'deorbitCohort']);
    for (const a of stubs.filter((x) => x.type !== 'setJobsToGrok' && x.type !== 'setOptimusDeployment')) {
      const r = applyAction(s, a);
      expect(r.ok ? 'ok' : r.code, a.type).toBe(phase2Only.has(a.type) ? 'blocked' : 'unsupported');
    }
    expect(json(s)).toBe(before);
  });

  it('新决策已注册到所属模块的处理函数；处理函数都已接上所属模块（orbital、chips、optimus；各自的行为见 tests/m4-orbital、m4-chips、m4-optimus）', () => {
    expect(DECISION_HANDLERS.optimusRecall).toBeTypeOf('function');
    const kinds: DecisionKind[] = ['kesslerCascade', 'solarStorm', 'terafabYield'];
    const s = createInitialState(2);
    const before = json(s);
    for (const kind of kinds) {
      const d: Decision = { ...s.events.pending!, kind };
      expect(DECISION_HANDLERS[kind](s, d, d.defaultOptionId), kind).toEqual({ ok: true });
    }
    expect(json(s)).toBe(before);
  });
});

describe('M4 地基：satComputeWPerKg 的漏读已修正', () => {
  it('造星的芯片需求（在轨压力、芯片压力）跟着计算载荷比功率的科技效果走，与 satSpec 的单星芯片功率一致', () => {
    const base = createInitialState(4);
    base.orbital.lineCapacityPerYear = 100;
    base.orbital.productionPerYear = 100;
    const run = (mul: number): GameState => {
      const s = cloneState(base);
      s.tech.effects.satComputeWPerKg = mul;
      stepChips(s);
      stepOrbital(s);
      return s;
    };
    const a = run(1), b = run(2);
    const chipA = satSpec(a.orbital.design, currentSatTech(a)).chipW, chipB = satSpec(b.orbital.design, currentSatTech(b)).chipW;
    expect(chipB / chipA).toBeCloseTo(2, 12);
    expect(a.orbital.pressure.demand).toBe(100 * chipA);
    expect(b.orbital.pressure.demand).toBe(100 * chipB);
    // 芯片压力 = 地面缺口 + 卫星产线 × 单星芯片功率；地面部分两边相同
    expect((b.chips.pressure.demand - a.chips.pressure.demand) / (100 * (chipB - chipA))).toBeCloseTo(1, 9);
  });
});

describe('M4 地基：runPhases 骨架', () => {
  // 合并 I-a 时改标题（调度方）：Optimus 早已不是桩，runPhase1 也改成调 runPhases。下面跑到阶段三、上限 8 年，停在阶段二是因为
  // 年限不够（参考线种子 1：阶段一约 4.3 年，阶段二约 5.6 年），测的是“没走完的阶段”怎么记。
  it('阶段一的读数与 runPhase1 逐位相同；跑到阶段三、上限 8 年时停在阶段二，阶段二记成没走完', () => {
    const p1 = runPhase1(1, { line: 'reference', maxYears: 10, lean: true });
    expect(p1.reached).toBe(true);
    const r2 = runPhases(1, { line: 'reference', maxYears: 10 });
    expect([r2.reachedPhase, r2.stoppedBy, r2.daysStepped]).toEqual([2, 'phase', p1.daysStepped]);
    expect(r2.phases.length).toBe(1);
    const ph1 = r2.phases[0];
    expect(ph1.enteredDay).toBe(0);
    expect(ph1.days).toBe(p1.phaseDays);
    expect(ph1.minutes).toBe(p1.minutes);
    expect(ph1.decisions).toBe(p1.decisions);
    expect(ph1.minutesPerDecision).toBe(p1.minutesPerDecision);
    expect(ph1.bottleneckDays).toEqual(p1.bottleneckDays);

    const r3 = runPhases(1, { line: 'reference', toPhase: 3, maxYears: 8 });
    expect([r3.reachedPhase, r3.stoppedBy]).toEqual([2, 'days']);
    expect(r3.phases.map((p) => p.phase)).toEqual([1, 2]);
    expect(r3.phases[0]).toEqual(ph1);
    const ph2 = r3.phases[1];
    expect(ph2.enteredDay).toBe(r3.final.phase.enteredDay[2]);
    expect([ph2.days, ph2.minutes]).toEqual([null, null]);
    expect(ph2.decisions).toBe(r3.final.stats.decisionsAnswered - ph1.decisions);
    // 瓶颈按推进后所在的阶段记：跨进阶段二的那一天记在阶段二
    expect(Object.values(ph2.bottleneckDays).reduce((x, y) => x + y, 0)).toBe(r3.daysStepped - ph2.enteredDay + 1);
  });
});
