// M4 实现包 K：跨包不变量——I-3 两条质量链（地球链 / 月球链）、物料仓与计算套件的账、I-5（optimus.stock.lunar = lunar.optimusOnMoon）、
// I-6（单日增长上限与一次性跃升的白名单）。目标：阶段一、二、三的整局不误报，构造的错误抓得住；findJsonHazard 覆盖 optimus、lunar
// 两个新切片和 M4-K 的新字段。
// C 包（Optimus）的代码不在本工作树里：月面 Optimus 直接给 optimus.stock.lunar 赋值（同时加 cumBuilt），新产线照现有产线改出来。

import { describe, expect, it } from 'vitest';
import { DAYS_PER_YEAR, MAX_DAILY_GROWTH, type ProjectTemplateId } from '../src/data/balance';
import { applyAction } from '../src/sim/actions';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { checkLunarInvariants } from '../src/sim/lunar';
import { currentSatTech, initGrowth, kitStructureKg, moonKitSpec } from '../src/sim/orbital';
import { defaultPolicy, type Policy } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { techEffect } from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';

/**
 * 驱动策略：阶段三回到 M4-I-b 以前的默认策略（阶段一、二与默认策略逐位相同；与 m4-moon-assembly.test.ts 同一个）——
 *   去掉 I-b 的月面行动（月面与整流天线立项、SPS 年建造量、月面 Optimus 部署）：I-b 的默认策略把月面物料先给 SPS、自己立基地与产线，
 *   计算套件就不造了；
 *   卫星年产跟到产线能力（I-b 以前的规则；I-b 改成跟着发射走，进阶段三时整星积压大就停产）。
 * 这里测的是 K 的计算套件装配与两条质量链，月面设施由测试自己摆，物料全给计算套件。
 */
const LUNAR_TEMPLATES: ReadonlySet<string> = new Set<ProjectTemplateId>([
  'lunarBase', 'lunarSolarField', 'regolithSolarPlant', 'regolithRadiatorPlant', 'regolithStructurePlant', 'massDriver', 'lunarShelterTunnel',
  'lunarStorage', 'rectenna',
]);
const kitPolicy: Policy = (s) => {
  const out = defaultPolicy(s);
  if (s.phase.current < 3) return out;
  const keep = out.filter((a) => a.type !== 'setSpsBuildRate' && a.type !== 'setOptimusDeployment' && a.type !== 'setSatelliteProduction'
    && !(a.type === 'startProject' && LUNAR_TEMPLATES.has(a.template)));
  const o = s.orbital;
  if (o.lineCapacityPerYear > 0 && o.productionPerYear < o.lineCapacityPerYear) keep.push({ type: 'setSatelliteProduction', perYear: o.lineCapacityPerYear });
  return keep;
};

/** 待决的决策按默认选项回答（stepDayInPlace 不许有待决决策）。 */
function answerPending(s: GameState): void {
  for (let k = 0; k < 16 && s.events.pending !== null; k++) {
    const d = s.events.pending;
    expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId })).toEqual({ ok: true });
  }
}

/** 默认策略（阶段三去掉 I-b 的月面行动，见 kitPolicy）接着玩 days 天，不变量全开。 */
function run(s: GameState, days: number): void {
  expect(advance(s, days, { policy: kitPolicy, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
}

let p2cache: GameState | null = null;
/** 默认策略玩到阶段二（不变量全开），刚进阶段二那天的拷贝。 */
function phase2Start(): GameState {
  if (p2cache === null) {
    const s = createInitialState(2, { worldLine: 'reference' });
    expect(advance(s, 12 * DAYS_PER_YEAR, { policy: defaultPolicy, stopAtPhase: 2, ctx: { checkInvariants: true } }).stoppedBy).toBe('phase');
    p2cache = s;
  }
  return cloneState(p2cache);
}

let p3cache: GameState | null = null;
/** 阶段二开局直接摆到阶段三（月面设施当天完工、ROB 公开、月面 Optimus），再玩 90 天：有在途的计算套件和预订的物料。 */
function phase3Running(): GameState {
  if (p3cache === null) {
    const s = phase2Start();
    s.phase.current = 3;
    s.phase.enteredDay[3] = s.day;
    s.events.announced.push('ms:ROB');
    s.optimus.stock.lunar += 1e5;
    s.optimus.cumBuilt += 1e5;
    s.lunar.cargo.stockKg += 1e7;
    s.lunar.cargo.cumInKg += 1e7;
    // 合并 G 后：质量投射器、月面掩体要先研究对应节点才能立项（unlocksProject）；这里只测装配机制，直接记成已完成（同 m4-lunar.test.ts）
    for (const id of ['lunarMassDriver', 'lunarShelter']) if (!s.tech.done.includes(id)) s.tech.done.push(id);
    const k = moonKitSpec(s.orbital.design, currentSatTech(s));
    const per = s.orbital.lineCapacityPerYear;
    for (const [t, size] of [
      ['lunarBase', 1], ['lunarSolarField', 3e8], ['regolithSolarPlant', per * k.panelKg], ['regolithRadiatorPlant', per * k.radiatorKg],
      ['regolithStructurePlant', per * kitStructureKg(k)], ['massDriver', 1], ['lunarShelterTunnel', 2e4],
    ] as [ProjectTemplateId, number][]) {
      expect(applyAction(s, { type: 'startProject', template: t, size, powerSource: null }), t).toEqual({ ok: true });
      const p = s.projects.list[s.projects.list.length - 1];
      p.workDays = p.trueDays;
    }
    run(s, 90);
    p3cache = s;
  }
  return cloneState(p3cache);
}

describe('不误报：阶段一、二、三的整局', () => {
  it('阶段一 growth 停在初值；阶段二起每天收盘记一次（相邻两天），默认策略玩 300 天不误报', () => {
    const s = phase2Start();
    expect(s.orbital.growth).toEqual(initGrowth()); // 跨进阶段二的那天，在轨模块还按阶段一跑
    run(s, 300);
    const g = s.orbital.growth;
    expect([g.prev.day, g.cur.day]).toEqual([s.day - 2, s.day - 1]);
    expect(g.cur.powerW).toBe(s.orbital.metrics.powerW);
    expect(g.cur.optimusPerYear).toBe(s.optimus.perYear);
  });

  it('阶段三（月面物料装配、物料仓、Optimus 上月面）：两条质量链、预订、I-5、I-6 全程成立', () => {
    const s = phase3Running();
    run(s, 300);
    expect(s.lunar.cum.launchedKg).toBeGreaterThan(0);
    expect(s.orbital.cohorts.some((c) => c.source === 'moon')).toBe(true);
    expect(s.optimus.stock.lunar).toBe(s.lunar.optimusOnMoon);
  });
});

describe('I-6 单日增长上限', () => {
  it(`在轨发电：批次规格被改大（不经 addCohort 的发电），第二天收盘抓住；当天入轨的发电在白名单里（MAX_DAILY_GROWTH = ${MAX_DAILY_GROWTH}）`, () => {
    const s = phase2Start();
    run(s, 30);
    expect(s.orbital.metrics.powerW).toBeGreaterThan(0);
    const bad = cloneState(s);
    for (const c of bad.orbital.cohorts) c.spec.powerW *= 1.5;
    answerPending(bad);
    expect(() => stepDayInPlace(bad, { checkInvariants: true })).toThrow(/I-6：在轨发电/);
    // 直接构造参照：一天涨到 3 倍，其中 2 倍是当天入轨的 → 不报；没有入轨记录 → 报
    const ok = cloneState(s), g = ok.orbital.growth;
    g.cur.powerW = g.prev.powerW * 3;
    g.addedW = g.prev.powerW * 2;
    expect(() => checkInvariants(ok)).not.toThrow();
    g.addedW = 0;
    expect(() => checkInvariants(ok)).toThrow(/I-6：在轨发电/);
    // 没有“昨天”（阶段二第一天、读档后第一天）或两次记录不相邻：不比
    g.prev.day = -1;
    expect(() => checkInvariants(ok)).not.toThrow();
    g.prev.day = g.cur.day - 2;
    expect(() => checkInvariants(ok)).not.toThrow();
  });

  it('月壤产线：两次 tick 之间被翻倍——月面自己的当天检查看不到（它从当天开头比），I-6 用前一天的记录抓住；当天完工的产线在白名单里', () => {
    const s = phase3Running();
    const bad = cloneState(s);
    bad.lunar.plants.radiatorKgPerYear *= 2;
    answerPending(bad);
    expect(() => stepDayInPlace(bad, { checkInvariants: true })).toThrow(/I-6：月壤产线/);
    expect(checkLunarInvariants(bad)).toBeNull();
    // 当天完工的产线：一天涨 50% 也不报（月面自己的当天检查按“当天开头 + 当天完工”比，把它的两个读数摆成自洽的）
    const ok = cloneState(s), g = ok.orbital.growth, t = ok.lunar.today, p = ok.lunar.plants;
    const total = p.panelKgPerYear + p.radiatorKgPerYear + p.structureKgPerYear;
    const add = g.prev.radiatorKgPerYear * 0.5;
    g.cur.radiatorKgPerYear = g.prev.radiatorKgPerYear + add;
    t.plantsAddedKgPerYear = add;
    t.plantsStartKgPerYear = total - add;
    expect(() => checkInvariants(ok)).not.toThrow();
    t.plantsAddedKgPerYear = 0;
    t.plantsStartKgPerYear = total;
    expect(() => checkInvariants(ok)).toThrow(/I-6：月壤产线/);
  });

  it('Optimus 年产：新产线起步、召回停产结束、钱或芯片恢复都是一次性跃升——跳到铭牌产能（Σ 产线产能 × optimusLineCap）以内不报，超过就报', () => {
    const s = phase2Start();
    run(s, 5);
    const g = s.orbital.growth;
    const plate = (x: GameState): number => x.optimus.lines.reduce((a, l) => a + l.capacityPerYear, 0) * techEffect(x, 'optimusLineCap');
    // 新产线（100 万台/年）投产，从满产的 2% 起步：年产一天多了 2 万台（远超 5%）
    const a = cloneState(s);
    a.optimus.lines.push({ ...a.optimus.lines[0], id: 'ol-test', capacityPerYear: 1e6 });
    a.orbital.growth.cur.optimusPerYear = g.prev.optimusPerYear + 0.02 * 1e6;
    expect(a.orbital.growth.cur.optimusPerYear).toBeGreaterThan(g.prev.optimusPerYear * (1 + MAX_DAILY_GROWTH));
    expect(() => checkInvariants(a)).not.toThrow();
    // 召回停产结束：从 0 跳回铭牌产能
    const b = cloneState(s);
    b.orbital.growth.prev.optimusPerYear = 0;
    b.orbital.growth.cur.optimusPerYear = plate(b);
    expect(() => checkInvariants(b)).not.toThrow();
    // 超过铭牌产能（也超过昨天 × 1.05）：报
    const c = cloneState(s);
    c.orbital.growth.cur.optimusPerYear = Math.max(plate(c), g.prev.optimusPerYear * (1 + MAX_DAILY_GROWTH)) * 1.01 + 1;
    expect(() => checkInvariants(c)).toThrow(/I-6：Optimus/);
  });
});

describe('I-5 跨切片：optimus.stock.lunar = lunar.optimusOnMoon', () => {
  it('不一致时抛错（阶段三之前两边都应是 0）；阶段三的 tick 里由 lunar 在 6b 抄过来，收盘时相等', () => {
    const s = phase2Start();
    run(s, 3);
    const bad = cloneState(s);
    bad.optimus.stock.lunar = 7;
    bad.optimus.cumBuilt += 7;
    expect(() => checkInvariants(bad)).toThrow(/I-5/);
    const t = phase3Running();
    t.optimus.stock.lunar += 10;
    t.optimus.cumBuilt += 10;
    expect(() => checkInvariants(t)).toThrow(/I-5/); // 还没抄
    run(t, 1);
    expect(t.lunar.optimusOnMoon).toBe(t.optimus.stock.lunar);
  });
});

describe('I-3 两条质量链与物料仓、套件的账：构造的错误抓得住', () => {
  it('前提：阶段三跑了 90 天，有在途的计算套件、预订的物料、月面装配的卫星或在途套件', () => {
    const s = phase3Running();
    expect(s.orbital.manifest.some((m) => m.spec.kit) || s.orbital.held.some((m) => m.spec.kit)).toBe(true);
    expect(s.orbital.depot.panelKg + s.orbital.depot.radiatorKg + s.orbital.depot.structureKg).toBeGreaterThan(0);
    expect(() => checkInvariants(s)).not.toThrow();
  });

  it('月球链：物料仓里凭空多出物料 → 报；预订：把预订的物料挪去“丢弃”（月球链照样平）→ 报“不够在途与在仓的套件装配”', () => {
    const a = phase3Running();
    a.orbital.depot.radiatorKg += 1e6;
    expect(() => checkInvariants(a)).toThrow(/月球链不平/);
    const b = phase3Running();
    b.orbital.depot.scrappedKg += b.orbital.depot.panelKg;
    b.orbital.depot.panelKg = 0;
    expect(() => checkInvariants(b)).toThrow(/物料仓不够/);
    const c = phase3Running();
    c.orbital.depot.structureKg = -1;
    c.orbital.depot.scrappedKg += 1; // 别让月球链先报
    expect(() => checkInvariants(c)).toThrow(/月球链|物料仓的结构物料/);
  });

  it('地球链：物料仓里的套件算在“入轨”里——挪过去不记入轨就报，记上就平；在仓的不是套件、在轨批次是套件、待发射的地球部分 ≠ 质量都报', () => {
    const s = phase3Running();
    const i = s.orbital.manifest.findIndex((m) => m.spec.kit);
    expect(i).toBeGreaterThanOrEqual(0);
    const item = s.orbital.manifest[i];
    const a = cloneState(s);
    a.orbital.manifest.splice(i, 1);
    a.orbital.depot.kits.push({ count: item.count, spec: { ...item.spec } });
    expect(() => checkInvariants(a)).toThrow(/造星质量/);
    a.launch.cum.deliveredKg.orbitalCompute += item.count * item.spec.massKg;
    expect(() => checkInvariants(a)).not.toThrow();
    a.orbital.depot.kits[a.orbital.depot.kits.length - 1].spec.kit = false;
    expect(() => checkInvariants(a)).toThrow(/不是计算套件/);
    const b = cloneState(s);
    const moon = b.orbital.cohorts.find((c) => c.source === 'moon') ?? b.orbital.cohorts[0];
    moon.spec.kit = true;
    expect(() => checkInvariants(b)).toThrow(/没装配的计算套件/);
    const c = cloneState(s);
    const whole = c.orbital.manifest.find((m) => !m.spec.kit);
    expect(whole).toBeDefined();
    whole!.spec.earthKg = whole!.spec.massKg * 0.5;
    expect(() => checkInvariants(c)).toThrow(/待发射的地球部分/);
    const d = cloneState(s);
    const ec = d.orbital.cohorts.find((x) => x.source === 'earth')!;
    ec.spec.earthKg = ec.spec.massKg * 0.9;
    expect(() => checkInvariants(d)).toThrow(/地球来源批次/);
  });
});

describe('findJsonHazard 覆盖 optimus、lunar 与 M4-K 的新字段', () => {
  it('阶段三跑过的状态没有问题；往 optimus、lunar、物料仓、I-6 参照里塞 NaN / Infinity / undefined / 类实例都能指出路径', () => {
    const s = phase3Running();
    expect(findJsonHazard(s)).toBeNull();
    const cases: [string, (x: GameState) => void][] = [
      ['state.optimus.perYear', (x) => { x.optimus.perYear = Number.NaN; }],
      ['state.optimus.stock.lunar', (x) => { x.optimus.stock.lunar = Number.POSITIVE_INFINITY; }],
      ['state.lunar.plants.radiatorKgPerYear', (x) => { x.lunar.plants.radiatorKgPerYear = Number.NaN; }],
      ['state.lunar.window.moonKg[3]', (x) => { x.lunar.window.moonKg[3] = Number.NEGATIVE_INFINITY; }],
      ['state.orbital.depot.perKitKg.structure', (x) => { x.orbital.depot.perKitKg.structure = Number.NaN; }],
      ['state.orbital.depot.scrappedKg', (x) => { x.orbital.depot.scrappedKg = Number.POSITIVE_INFINITY; }],
      ['state.orbital.growth.prev.powerW = undefined', (x) => { (x.orbital.growth.prev as unknown as Record<string, unknown>).powerW = undefined; }],
      ['state.orbital.depot.kits[0] 不是普通对象', (x) => { (x.orbital.depot.kits as unknown[]).unshift(new (class Kit { count = 1; })()); }],
      ['state.orbital.manifest[0].spec.earthKg', (x) => { x.orbital.manifest[0].spec.earthKg = Number.NaN; }],
    ];
    for (const [path, poke] of cases) {
      const x = cloneState(s);
      poke(x);
      expect(findJsonHazard(x), path).toContain(path);
    }
  });
});
