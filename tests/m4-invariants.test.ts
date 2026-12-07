// M4 实现包 K：跨包不变量——I-3 两条质量链（地球链 / 月球链）、物料仓与计算套件的账、I-5（optimus.stock.lunar = lunar.optimusOnMoon）、
// I-6（单日增长上限与一次性跃升的白名单）。目标：阶段一、二、三的整局不误报，构造的错误抓得住；findJsonHazard 覆盖 optimus、lunar
// 两个新切片和 M4-K 的新字段。
// C 包（Optimus）的代码不在本工作树里：月面 Optimus 直接给 optimus.stock.lunar 赋值（同时加 cumBuilt），新产线照现有产线改出来。

import { describe, expect, it } from 'vitest';
import { DAYS_PER_YEAR, MAX_DAILY_GROWTH, type ProjectTemplateId } from '../src/data/balance';
import { applyAction } from '../src/sim/actions';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { checkLunarInvariants, LUNAR_PLANT_DAILY_GROWTH_MAX } from '../src/sim/lunar';
import { currentSatTech, initGrowth, kitStructureKg, moonKitSpec } from '../src/sim/orbital';
import { defaultPolicy, type Policy } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { techEffect } from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';
import { deserializeState, serializeState } from '../src/save/codec';
import { advanceOffline } from '../src/save/offline';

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
    // 当天完工的产线：一天涨 50% 也不报（月面自己的当天检查按“当天开头 + 当天完工”比，把它的两个读数摆成自洽的；
    // I-6 按类从 projects.completedToday 数完工量，所以记一个真的完工项目）
    const ok = cloneState(s), g = ok.orbital.growth, t = ok.lunar.today, p = ok.lunar.plants;
    const total = p.panelKgPerYear + p.radiatorKgPerYear + p.structureKgPerYear;
    const add = g.prev.radiatorKgPerYear * 0.5;
    g.cur.radiatorKgPerYear = g.prev.radiatorKgPerYear + add;
    t.plantsAddedKgPerYear = add;
    t.plantsStartKgPerYear = total - add;
    const done = { ...ok.projects.list[0], id: 'pj-i6', template: 'regolithRadiatorPlant' as ProjectTemplateId, size: add, status: 'done' as const };
    ok.projects.list.push(done);
    ok.projects.completedToday.push(done.id);
    expect(() => checkInvariants(ok)).not.toThrow();
    // 同一天完工的是结构件产线：散热板涨 50% 照样报（一类的完工不再放宽另外两类）
    done.template = 'regolithStructurePlant';
    expect(() => checkInvariants(ok)).toThrow(/I-6：月壤产线/);
    // 月面记下的完工合计与项目对不上（例如完工兑现了两遍，月面自己的两个读数仍自洽）：报
    done.template = 'regolithRadiatorPlant';
    t.plantsAddedKgPerYear = add * 2;
    t.plantsStartKgPerYear = total - add * 2;
    expect(() => checkInvariants(ok)).toThrow(/I-6：当天完工/);
    // 没有完工
    ok.projects.list.pop();
    ok.projects.completedToday.pop();
    t.plantsAddedKgPerYear = 0;
    t.plantsStartKgPerYear = total;
    expect(() => checkInvariants(ok)).toThrow(/I-6：月壤产线/);
  });

  it('R-25：某类产线从 0 投产的当天自复制在跑，刚投产的产能当天跟着长——(昨天 + 完工) × 倍数以内不报，超过就报', () => {
    const s = phase3Running();
    const g = s.orbital.growth, t = s.lunar.today, p = s.lunar.plants;
    const S = 1e8, f = LUNAR_PLANT_DAILY_GROWTH_MAX;        // 新的散热板产线 S（昨天这一类是 0），完工当天按满可用率的自复制倍数跟着长
    const others = p.panelKgPerYear + p.structureKgPerYear;
    p.radiatorKgPerYear = S * f;
    g.prev.radiatorKgPerYear = 0;
    g.cur.radiatorKgPerYear = S * f;
    t.plantsAddedKgPerYear = S;
    t.plantsStartKgPerYear = others / f;                     // 月面自己的当天检查：合计 = (开头 + 完工) × f
    const done = { ...s.projects.list[0], id: 'pj-r25', template: 'regolithRadiatorPlant' as ProjectTemplateId, size: S, status: 'done' as const };
    s.projects.list.push(done);
    s.projects.completedToday.push(done.id);
    expect(() => checkInvariants(s)).not.toThrow();
    g.cur.radiatorKgPerYear = S * 1.5;                       // 真的 ×1.5：报
    expect(() => checkInvariants(s)).toThrow(/I-6：月壤产线/);
  });

  it('发电的单日上限没有 5% 余量：比 昨天 + 入轨 多一点就报', () => {
    const s = phase2Start();
    run(s, 30);
    const ok = cloneState(s), g = ok.orbital.growth;
    g.cur.powerW = g.prev.powerW + g.addedW;
    expect(() => checkInvariants(ok)).not.toThrow();
    g.cur.powerW = (g.prev.powerW + g.addedW) * 1.01 + 1;
    expect(() => checkInvariants(ok)).toThrow(/I-6：在轨发电/);
  });

  it('活性：阶段二、三整局跑下来，参照记录每天都在记（相邻两天），I-6 没有静默空转', () => {
    const s = phase3Running();
    for (let i = 0; i < 5; i++) {
      run(s, 1);
      const g = s.orbital.growth;
      expect(g.cur.day).toBeGreaterThanOrEqual(s.day - 1);
      expect(g.prev.day).toBe(g.cur.day - 1);
    }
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
    // 召回停产结束：从 0 跳回各线的爬坡值之和（不超过铭牌产能）；跳到铭牌产能（比爬坡值大得多）就报
    const ramp = (x: GameState): number => x.optimus.lines.reduce((a2, l) => a2 + l.perYear, 0);
    const b = cloneState(s);
    b.orbital.growth.prev.optimusPerYear = 0;
    b.orbital.growth.cur.optimusPerYear = ramp(b);
    expect(() => checkInvariants(b)).not.toThrow();
    expect(plate(b)).toBeGreaterThan(ramp(b) * 1.5);
    b.orbital.growth.cur.optimusPerYear = plate(b);
    expect(() => checkInvariants(b)).toThrow(/I-6：Optimus/);
    // 爬坡值之和超过铭牌产能：报
    const d = cloneState(s);
    d.optimus.lines[0].perYear = plate(d) * 2;
    expect(() => checkInvariants(d)).toThrow(/I-6：Optimus 各线爬坡值之和/);
    // 超过 max(昨天 × 1.05, 爬坡值之和)：报
    const c = cloneState(s);
    c.orbital.growth.cur.optimusPerYear = Math.max(ramp(c), g.prev.optimusPerYear * (1 + MAX_DAILY_GROWTH)) * 1.01 + 1;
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

// ---------------------------------------------------------------------------------------------------------------------
// G4（R-41）：第 1 组派生读数的相等检查、I-6 的收紧、R-25 的自然情形、合法跳变不误报
// ---------------------------------------------------------------------------------------------------------------------

/** 阶段二中段（开局 + 30 天）、阶段三中段（phase3Running）的合法状态，各取一份拷贝。 */
function phase2Mid(): GameState {
  const s = phase2Start();
  run(s, 30);
  return s;
}

describe('第 1 组派生读数：与批次、机房逐项相等（J 的 11 例漏报，阶段二、三各一遍）', () => {
  const cases: [string, (x: GameState) => void, RegExp][] = [
    ['地面算力 ×2', (x) => { x.ground.metrics.flops *= 2; }, /地面算力/],
    ['在轨 metrics.powerW ×1.5', (x) => { x.orbital.metrics.powerW *= 1.5; }, /在轨发电读数/],
    ['在轨 metrics.flops ×2', (x) => { x.orbital.metrics.flops *= 2; }, /在轨算力读数/],
    ['批次 flopsPerJ ×2', (x) => { x.orbital.cohorts[0].spec.flopsPerJ *= 2; }, /在轨算力读数/],
    ['compute.totalFlops ×2', (x) => { x.compute.metrics.totalFlops *= 2; }, /算力合计/],
    ['compute.totalW ×2（分配同步加到训练，守恒不破）', (x) => { x.compute.metrics.trainW += x.compute.metrics.totalW; x.compute.metrics.totalW *= 2; }, /算力合计/],
  ];
  for (const [name, mk] of [['阶段二', phase2Mid], ['阶段三', phase3Running]] as [string, () => GameState][]) {
    it(`${name}：合法状态不报；${cases.map((c) => c[0]).join('、')} 都报`, () => {
      const s = mk();
      expect(s.orbital.cohorts.length).toBeGreaterThan(0);
      expect(() => checkInvariants(s)).not.toThrow();
      for (const [label, poke, re] of cases) {
        const x = cloneState(s);
        poke(x);
        expect(() => checkInvariants(x), `${name} ${label}`).toThrow(re);
      }
    });
  }

  it('SPS 的质量读数、送到地面 + 弃掉 = 直流 × 并网效率（阶段三有 SPS 批次时）', () => {
    const s = phase3Running();
    const a = cloneState(s);
    a.orbital.sps.metrics.massKg += 1e6;
    expect(() => checkInvariants(a)).toThrow(/SPS 质量读数/);
    const b = cloneState(s);
    b.orbital.sps.metrics.curtailedW += 1e9;
    expect(() => checkInvariants(b)).toThrow(/SPS 送到地面/);
  });
});

describe('R-25 自然情形与按类检查（真的 ×1.5 照报）', () => {
  /** 把一个月壤产线项目摆成明天完工。 */
  function startDone(s: GameState, template: ProjectTemplateId, size: number): void {
    expect(applyAction(s, { type: 'startProject', template, size, powerSource: null }).ok).toBe(true);
    const p = s.projects.list[s.projects.list.length - 1];
    p.workDays = p.trueDays;
  }

  it('散热板产线从 0 起、同一天 1e8 kg/年的散热板产线完工、自复制在跑：不报，读数确实一天涨了很多', () => {
    const s = phase3Running();
    s.lunar.plants.radiatorKgPerYear = 0;
    s.orbital.growth.cur.radiatorKgPerYear = 0;
    startDone(s, 'regolithRadiatorPlant', 1e8);
    answerPending(s);
    expect(() => stepDayInPlace(s, { checkInvariants: true })).not.toThrow();
    expect(s.orbital.growth.cur.radiatorKgPerYear).toBeGreaterThan(9e7);
  });

  it('同一天完工的是结构件产线（0.6 × 太阳翼产线），太阳翼线在两次 tick 之间被改大 ×1.5：报（原来三类合计放宽，会穿过）', () => {
    const s = phase3Running();
    startDone(s, 'regolithStructurePlant', 0.6 * s.lunar.plants.panelKgPerYear);
    s.lunar.plants.panelKgPerYear *= 1.5;
    answerPending(s);
    expect(() => stepDayInPlace(s, { checkInvariants: true })).toThrow(/I-6：月壤产线/);
  });

  it('在轨发电在两次 tick 之间被改大 4%（没有 5% 余量）：报；Optimus 年产报超过爬坡值之和', () => {
    const s = phase3Running();
    const a = cloneState(s);
    for (const c of a.orbital.cohorts) c.spec.powerW *= 1.04;
    answerPending(a);
    expect(() => stepDayInPlace(a, { checkInvariants: true })).toThrow(/I-6：在轨发电/);
    const b = cloneState(s), g = b.orbital.growth;
    g.cur.optimusPerYear = Math.max(g.prev.optimusPerYear * (1 + MAX_DAILY_GROWTH), b.optimus.lines.reduce((x, l) => x + l.perYear, 0)) * 1.5 + 1;
    expect(() => checkInvariants(b)).toThrow(/I-6：Optimus/);
  });
});

describe('合法跳变不误报（次日完工、存档往返、离线推进、阶段切换）', () => {
  it('三类月壤产线项目、一个地面机房项目各自次日完工，再玩 30 天：不报', () => {
    for (const [t, size] of [['regolithSolarPlant', 1e9], ['regolithRadiatorPlant', 1e9], ['regolithStructurePlant', 1e9]] as [ProjectTemplateId, number][]) {
      const s = phase3Running();
      expect(applyAction(s, { type: 'startProject', template: t, size, powerSource: null }).ok, t).toBe(true);
      const p = s.projects.list[s.projects.list.length - 1];
      p.workDays = p.trueDays;
      answerPending(s);
      expect(() => { stepDayInPlace(s, { checkInvariants: true }); answerPending(s); run(s, 30); }, t).not.toThrow();
    }
  });

  it('存档往返后第一天与随后 30 天：不报（读档后参照记录重新起步，第一天不比）', () => {
    for (const mk of [phase2Mid, phase3Running]) {
      const r = deserializeState(serializeState(mk()));
      expect(r.ok).toBe(true);
      if (r.ok) {
        answerPending(r.state);
        expect(() => run(r.state, 30)).not.toThrow();
      }
    }
  });

  it('离线推进（不变量全开）：阶段二、三各一轮，不报', () => {
    for (const mk of [phase2Mid, phase3Running]) {
      const s = mk();
      answerPending(s);
      expect(() => advanceOffline(s, 30 * 60000, { ctx: { checkInvariants: true } })).not.toThrow();
    }
  });

  it('阶段切换：阶段二开局摆到阶段三的当天与之后（phase3Running 的构造）不报，参照记录是相邻两天', () => {
    const s = phase3Running();
    expect(s.phase.current).toBe(3);
    expect(s.orbital.growth.prev.day).toBe(s.orbital.growth.cur.day - 1);
  });
});
