import { describe, expect, it } from 'vitest';
import { START } from '../src/data/start2027';
import { DAYS_PER_YEAR } from '../src/data/balance';
import { createInitialState, cloneState, type GameState } from '../src/sim/state';
import { advance, replay, step, stepDayInPlace, TimeBlockedError } from '../src/sim/tick';
import { applyAction, type Action, type ActionLogEntry } from '../src/sim/actions';
import { defaultPolicy, idlePolicy, type Policy } from '../src/sim/policy';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { dayToYear, isoToDay, yearToDate } from '../src/sim/calendar';
import { initWorld, stepWorldInPlace } from '../src/sim/world';
import { starshipPayloadKg } from '../src/sim/launch';
import { activeLeasedW } from '../src/sim/compute';
import { gapOOM } from '../src/sim/research';
import { totalCash } from '../src/sim/derived';
import { analyzeBottleneck } from '../src/sim/bottleneck';
import { selectBuildTab, selectCompanyTab, selectLaunchTab, selectStatusBar } from '../src/sim/selectors';
import { createStreams, uniform } from '../src/sim/random';

const SEED = 20270101;
const json = (s: GameState): string => JSON.stringify(s);

/** 带几个脚本化操作的策略：默认策略 + 在固定日子改分配、配比、发射计划。 */
const scripted: Policy = (s) => {
  const out: Action[] = defaultPolicy(s);
  if (s.day === 28) out.push({ type: 'setComputeAllocation', lease: 0.3, serve: 0.2, train: 0.5 });
  if (s.day === 56) out.push({ type: 'setSatelliteDesign', panelShare: 0.5, radiatorShare: 0.3, computeShare: 0.2 });
  if (s.day === 91) out.push({ type: 'setLaunchPlan', starshipFlightsPerYear: 12, manifest: { orbitalCompute: 0.25, starlink: 0.75 } });
  return out;
};

function run(seed: number, days: number, policy: Policy = scripted, log?: ActionLogEntry[]): GameState {
  const s = createInitialState(seed, { worldLine: 'sampled' });
  advance(s, days, { policy, log, ctx: { checkInvariants: true } });
  return s;
}

describe('日历', () => {
  it('7 个游戏日是一周，364 天是一年', () => {
    expect(dayToYear(0)).toBe(2027);
    expect(dayToYear(DAYS_PER_YEAR)).toBe(2028);
    expect(yearToDate(2027)).toEqual({ year: 2027, month: 1, day: 1 });
    expect(isoToDay('2028-01-01')).toBe(DAYS_PER_YEAR);
  });
});

describe('随机数流', () => {
  it('各流独立：在一条流上多抽不影响另一条', () => {
    const a = createStreams(7), b = createStreams(7);
    for (let i = 0; i < 10; i++) uniform(a, 'launch');
    expect(uniform(a, 'projects')).toBe(uniform(b, 'projects'));
    expect(new Set(Object.values(createStreams(7))).size).toBe(Object.keys(a).length);
  });
});

describe('初始状态与 START 数据一致', () => {
  const s = createInitialState(SEED);
  it('现金、算力、发射、租约、Grok', () => {
    expect(s.finance.pools.tesla).toBe(START.tesla.cash.value);
    expect(s.ground.metrics.effectiveW).toBe(START.spacex.computePower.value);
    expect(s.launch.starship.payloadKg).toBe(START.spacex.starshipCostPerFlight.value / START.spacex.starshipCostPerKg.value);
    expect(starshipPayloadKg() * s.launch.costPerKg).toBeCloseTo(START.spacex.starshipCostPerFlight.value, 6);
    expect(s.launch.starship.targetFlightsPerYear).toBe(START.spacex.starshipFlightsPerYear.value);
    expect(s.launch.starship.maxShipReflights).toBe(START.spacex.starshipShipReflights.value);
    expect(activeLeasedW(s.compute)).toBeCloseTo(START.spacex.leasedComputeShare.value * START.spacex.computePower.value, 0);
    expect(s.compute.leases[0].endDay).toBe(isoToDay(START.spacex.leaseAnthropicEnd.value));
    expect(gapOOM(s)).toBeCloseTo(-START.spacex.grokGapToFrontier.value, 12);
    expect(s.companies.starlink.subscribers).toBe(START.spacex.starlinkSubscribers.value);
    expect(s.orbital.metrics.effectiveW).toBe(START.spacex.orbitalComputeInitial.value);
    expect(s.chips.quotaWPerYear).toBe(START.spacex.computePower.value - START.spacex.computePowerYearAgo.value);
    expect(s.projects.credibility).toBeGreaterThan(0);
  });
  it('开局待决的是合并决策；状态是纯 JSON', () => {
    expect(s.events.pending?.kind).toBe('merger');
    expect(findJsonHazard(s)).toBeNull();
    expect(JSON.parse(json(s))).toEqual(s);
    checkInvariants(s);
  });
  it('参考世界线与抽样世界线不同，但同一种子相同', () => {
    expect(json(createInitialState(SEED))).toBe(json(s));
    expect(createInitialState(SEED, { worldLine: 'reference' }).world.params.H_AR).toBe(20000);
    expect(createInitialState(SEED + 1).world.params.H_AR).not.toBe(s.world.params.H_AR);
    // v1.4：AR 门槛由研究自动化斜率 v 定；参考世界线取先验中位（v1.5 起 1.2，v1.4 是 0.95），抽样世界线各自不同
    expect(createInitialState(SEED, { worldLine: 'reference' }).world.params.v).toBe(1.2);
    expect(createInitialState(SEED + 1).world.params.v).not.toBe(s.world.params.v);
    // v1.5：认知类部署的 θ 也一样：参考线取先验中位 0.07，抽样世界线各自不同
    expect(createInitialState(SEED, { worldLine: 'reference' }).world.params.depTheta).toBe(0.07);
    expect(createInitialState(SEED + 1).world.params.depTheta).not.toBe(s.world.params.depTheta);
  });
});

describe('决策阻塞时间', () => {
  it('有待决决策时 stepDayInPlace 抛错，advance 停在原地', () => {
    const s = createInitialState(SEED);
    expect(() => stepDayInPlace(s)).toThrow(TimeBlockedError);
    expect(advance(s, 30)).toEqual({ daysStepped: 0, stoppedBy: 'decision' });
    expect(advance(s, 30, { policy: idlePolicy })).toEqual({ daysStepped: 0, stoppedBy: 'decision' });
    expect(s.day).toBe(0);
    const d = s.events.pending!;
    expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: 'nope' }).ok).toBe(false);
    expect(applyAction(s, { type: 'answerDecision', decisionId: 'd999', optionId: 'merge' }).ok).toBe(false);
    expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: 'merge' })).toEqual({ ok: true });
    expect(s.events.pending).toBeNull();
    expect(s.companies.governance.merger.status).toBe('review');
    expect(advance(s, 30)).toEqual({ daysStepped: 30, stoppedBy: 'days' });
  });
});

describe('行动校验', () => {
  it('形状不对的行动被拒绝，状态不变，消息是中文', () => {
    const s = createInitialState(SEED);
    const before = json(s);
    const bad: unknown[] = [
      { type: 'setComputeAllocation', lease: 0.5, serve: 0.5, train: 0.5 },
      { type: 'setSatelliteDesign', panelShare: 0.9, radiatorShare: 0.08, computeShare: 0.02 },
      { type: 'setLaunchPlan', starshipFlightsPerYear: -1, manifest: { orbitalCompute: 0, starlink: 1 } },
      { type: 'startProject', template: 'warpDrive', size: 1, powerSource: null },
      { type: 'setChipOrders', wattsPerYear: Number.NaN, split: { ground: 1, orbital: 0 } },
      { type: 'nonsense' },
      null,
    ];
    for (const a of bad) {
      const r = applyAction(s, a as Action);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/[一-鿿]/);
    }
    expect(json(s)).toBe(before);
  });
});

describe('世界层与游戏日历对齐', () => {
  it('364 天后世界层恰好走了 52 步，时钟等于游戏时钟；无外部输入时与单独跑的世界层逐位相同', () => {
    const s = createInitialState(SEED);
    applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'decline' });
    const w = initWorld(s.world.params);
    // 途中会有决策（项目节点、季度董事会）；用默认策略回答默认选项。第一年没有在轨算力、Grok 也没到前沿，世界层不受玩家影响。
    expect(advance(s, DAYS_PER_YEAR, { policy: defaultPolicy }).daysStepped).toBe(DAYS_PER_YEAR);
    expect(s.world.steps).toBe(52);
    expect(s.world.state.t).toBeCloseTo(dayToYear(s.day), 9);
    expect(s.world.reading.t).toBeCloseTo(2028, 9);
    for (let i = 0; i < 52; i++) stepWorldInPlace(w, s.world.params);
    expect(JSON.stringify(s.world.state)).toBe(JSON.stringify(w));
  });
});

describe('确定性与重放', () => {
  const N = 2 * DAYS_PER_YEAR + 17;
  it('同一种子、同一策略：逐字节相同的状态', () => {
    expect(json(run(SEED, N))).toBe(json(run(SEED, N)));
    expect(json(run(SEED, N))).not.toBe(json(run(SEED + 1, N)));
  });
  it('初始状态 + 记录的行动 = 第 N 天的状态', () => {
    const log: ActionLogEntry[] = [];
    const s = run(SEED, N, scripted, log);
    expect(log.length).toBeGreaterThanOrEqual(4);
    const re = replay(createInitialState(SEED, { worldLine: 'sampled' }), log, N, { checkInvariants: true });
    expect(json(re)).toBe(json(s));
  });
  it('纯函数 step 不改原状态', () => {
    const s = createInitialState(SEED);
    applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'decline' });
    const before = json(s);
    const next = step(s);
    expect(json(s)).toBe(before);
    expect(next.day).toBe(1);
  });
  it('存档中途读回后继续推进，与不中断的结果相同', () => {
    const a = run(SEED, 100);
    const b = cloneState(a);
    advance(a, 300, { policy: scripted });
    advance(b, 300, { policy: scripted });
    expect(json(b)).toBe(json(a));
  });
});

describe('长程不变量', () => {
  // 测的是不变量，不是速度：两个种子纯计算约 4.3 秒（合并 I-b 时调度方实测，I-a 与 I-b 相同），默认的 5 秒上限在机器忙时会超时，
  // 所以和别的长程用例一样单给上限。
  it('抽样世界线上跑 30 年，每天检查不变量；状态始终是纯 JSON', { timeout: 120_000 }, () => {
    for (const seed of [1, 2]) {
      const s = run(seed, 30 * DAYS_PER_YEAR, defaultPolicy);
      expect(s.day).toBe(30 * DAYS_PER_YEAR);
      expect(findJsonHazard(s)).toBeNull();
      expect(s.history.cols.day.length).toBeGreaterThan(100);
      expect(totalCash(s)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('选择器与瓶颈分析', () => {
  it('状态栏和三个页签的视图可以生成，且不暴露隐藏量', () => {
    const s = run(SEED, 60);
    const bar = selectStatusBar(s);
    expect(bar.dateText).toMatch(/^2027 年/);
    expect(bar.computeW).toBe(START.spacex.computePower.value);
    expect(selectCompanyTab(s).units).toHaveLength(8);
    expect(selectLaunchTab(s).phase1).toHaveLength(3);
    const build = selectBuildTab(s);
    expect(['power', 'heat', 'chips']).toContain(build.design.binding);
    expect(build.design.effectiveW).toBe(Math.min(build.design.powerW, build.design.heatW, build.design.chipW));
    const text = JSON.stringify([bar, selectCompanyTab(s), selectLaunchTab(s), build]);
    // v1.4 加 v 与 λ_AL：v 是单字母，查 JSON 里的键 "v":；v1.5 加 θ（depTheta）
    for (const hidden of ['slip', 'trueDays', 'gridReadyDay', 'reviewEndDay', 'H_AR', 'G_AR', '"v":', 'lamAL', 'depTheta']) expect(text).not.toContain(hidden);
  });
  it('集团瓶颈取利用率最高的一环', () => {
    const s = createInitialState(SEED);
    s.launch.pressure.demand = 3; s.launch.pressure.supply = 1;
    s.chips.pressure.demand = 1; s.chips.pressure.supply = 1;
    const a = analyzeBottleneck(s);
    expect(a.group.binding).toBe('launch');
    expect(a.group.isBinding).toBe(true);
    s.ground.pressure.demand = 1; s.ground.pressure.supply = 0;
    expect(analyzeBottleneck(s).group.binding).toBe('power');
  });
  it('卫星层瓶颈随配比切换：散热板太少就是散热，太阳翼太少就是发电', () => {
    const s = createInitialState(SEED);
    applyAction(s, { type: 'setSatelliteDesign', panelShare: 0.6, radiatorShare: 0.05, computeShare: 0.35 });
    expect(analyzeBottleneck(s).satellite.binding).toBe('heat');
    applyAction(s, { type: 'setSatelliteDesign', panelShare: 0.05, radiatorShare: 0.5, computeShare: 0.45 });
    expect(analyzeBottleneck(s).satellite.binding).toBe('power');
    applyAction(s, { type: 'setSatelliteDesign', panelShare: 0.6, radiatorShare: 0.35, computeShare: 0.05 });
    expect(analyzeBottleneck(s).satellite.binding).toBe('chips');
  });
});

describe('性能', () => {
  it('每个游戏日的耗时（打印，不断言）', () => {
    const s = createInitialState(SEED, { worldLine: 'reference' });
    advance(s, 1, { policy: defaultPolicy });
    const days = 60 * DAYS_PER_YEAR;
    const t0 = performance.now();
    advance(s, days, { policy: defaultPolicy });
    const us = ((performance.now() - t0) * 1000) / days;
    console.log(`每个游戏日 ${us.toFixed(2)} 微秒（${days} 天，模块大多是桩）`);
    // M5 I5a 以后默认策略能走到结局（参考线约 2075–2079 年），走到结局就停在那天
    expect(s.day > days || s.run.ending !== null).toBe(true);
  });
});
