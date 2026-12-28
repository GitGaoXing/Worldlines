// M4 包 S：信号面板用上日志里公开的世界线事件、回火增量权重的修正、不用推进世界层的精确移动、Worker 的时间线。
// M3 包 B 的基本测试在 tests/signals.test.ts。

import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/sim/state';
import { stepDayInPlace } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import { signalPanelInput } from '../src/sim/selectors';
import { initWorld, stepWorldInPlace } from '../src/sim/world';
import { sampleEnsemble } from '../src/forecast/ensemble';
import { deriveStreamSeed } from '../src/sim/random';
import { STEPS_PER_YEAR, T0, type WorldParams } from '../src/data/priors';
import {
  freeSweepSelfCheck, publicEventsOfWorld, publicMilestoneDate, signalPosterior, signalPosteriorSamples, syntheticReadings,
  type PublicEventKind, type PublicWorldEvent, type SignalPanelResult,
} from '../src/forecast/signalPanel';
import { createSignalWorkerCore, isInputPrefix, readingPrefixKeys, timelineOf, type SignalFromWorker } from '../src/ui/game/signalWorkerCore';
import { earlyArOverride } from './helpers/earlyAr';

/**
 * 两年里六种公开事件都发生的世界线：种子 7，寒冬、监管减速打开，AR 门槛压低，不撞墙。
 * 事件：监管减速开始第 28 周、寒冬开始第 29 周、AR 与寒冬结束第 75 周、认知工作过半第 76 周、AGI 第 94 周。
 * v1.4：H_AR 不再定门槛；earlyArOverride 给出与 v1.3.1 下 H_AR = 600 h 那条世界线逐位相同的 v 与 G_AR。v1.3.1 下取值都在先验的范围里，
 * v1.4 下这条线的 v 远在先验上尾（约 3.7，先验 95 分位 1.47）：两年内到 AR 在 v1.4 里是很少见的世界线。
 */
const OVERRIDE: Partial<WorldParams> = earlyArOverride(7, { winter: true, winterStart: 2027.55, winterLen: 2.5, gov: true, govLen: 1.5, stall: 1 });
const P = createInitialState(7, { paramsOverride: OVERRIDE }).world.params;
const QUARTERS = 8;
const LAST_WEEK = QUARTERS * 13;
const { readings: READINGS } = syntheticReadings(P, 4242, QUARTERS);
const EVENTS = publicEventsOfWorld(P, LAST_WEEK);
const weekOfReading = (t: number): number => Math.round((t - T0) * STEPS_PER_YEAR);
const evUpTo = (w: number): PublicWorldEvent[] => EVENTS.filter((e) => e.week <= w);
const weekOf = (kind: PublicEventKind, evs: readonly PublicWorldEvent[] = EVENTS): number | undefined => evs.find((e) => e.kind === kind)?.week;

/** 日志的 announced 键 → 公开事件的种类。 */
const ANNOUNCED_KIND: Readonly<Record<string, PublicEventKind>> = {
  winter: 'winterStart', winterEnd: 'winterEnd', gov: 'govStart', 'ms:AR': 'AR', 'ms:AGI': 'AGI', 'ms:COG50': 'COG50',
};

describe('公开事件的口径', () => {
  it('纯世界线：每种事件记第一次公开的周（= 前 k 步世界层的结果），与逐周推进的状态一致', () => {
    expect(EVENTS.map((e) => e.kind).sort()).toEqual(['AGI', 'AR', 'COG50', 'govStart', 'winterEnd', 'winterStart']);
    const s = initWorld(P);
    const firstMs: Record<string, number> = {};
    let govWeek: number | undefined;
    for (let k = 1; k <= LAST_WEEK; k++) {
      stepWorldInPlace(s, P);
      for (const m of ['AR', 'AGI', 'COG50'] as const) if (s.ms[m] !== undefined && firstMs[m] === undefined) firstMs[m] = k;
      if (s.govUntil !== null && govWeek === undefined) govWeek = k;
    }
    for (const m of ['AR', 'AGI', 'COG50'] as const) {
      expect(weekOf(m), m).toBe(firstMs[m]);
      expect(publicMilestoneDate(firstMs[m]), m).toBeCloseTo(s.ms[m]!, 12);   // 跨过门槛那一步的起点
    }
    expect(weekOf('govStart')).toBe(govWeek);
    // 寒冬开始：第一个不早于开始时刻的周（还没到研发自动化）
    expect(weekOf('winterStart')).toBe(Math.ceil((P.winterStart - T0) * STEPS_PER_YEAR - 1e-9));
    expect(weekOf('winterEnd')!).toBeGreaterThan(weekOf('winterStart')!);
  });

  it('signalPanelInput 的事件与游戏日志对得上：周 = 宣布那天世界层已推进的周数（= 日志的日子 ÷ 7），只给已经宣布的', () => {
    const s = createInitialState(7, { paramsOverride: OVERRIDE });
    const announcedAt = new Map<PublicEventKind, number>();
    let mid: { day: number; steps: number; events: PublicWorldEvent[] } | null = null;
    while (s.day < 2 * 364 + 28 && announcedAt.size < 6) {
      while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
      const before = new Set(s.events.announced), steps = s.world.steps, day = s.day;
      stepDayInPlace(s);
      for (const key of s.events.announced) {
        const kind = ANNOUNCED_KIND[key];
        if (before.has(key) || kind === undefined) continue;
        announcedAt.set(kind, steps);
        expect(day, key).toBe(7 * steps);
      }
      if (s.day === 300) mid = { day: s.day, steps: s.world.steps, events: signalPanelInput(s).events };
    }
    expect(announcedAt.size).toBe(6);
    const input = signalPanelInput(s);
    expect(input.events.length).toBe(6);
    for (const e of input.events) expect(e.week, e.kind).toBe(announcedAt.get(e.kind));
    // 阶段一的头两年，玩家的外部输入还影响不到这些事件：与同参数的纯世界线相同
    expect([...input.events].sort((a, b) => a.week - b.week || (a.kind < b.kind ? -1 : 1)))
      .toEqual([...publicEventsOfWorld(s.world.params, s.world.steps)].sort((a, b) => a.week - b.week || (a.kind < b.kind ? -1 : 1)));
    // 中途：只有那时已经宣布的
    expect(mid).not.toBeNull();
    const shouldBe = [...announcedAt.entries()].filter(([, w]) => w <= mid!.steps).map(([k]) => k).sort();
    expect(mid!.events.map((e) => e.kind).sort()).toEqual(shouldBe);
    expect(shouldBe.length).toBeGreaterThan(0);
    expect(shouldBe.length).toBeLessThan(6);
  });
});

describe('信号面板用上公开事件', () => {
  it('已公开的里程碑与开关按日志显示；事件只在读数的那几周观测；后验里与日志不符的粒子几乎没有分量', { timeout: 120_000 }, () => {
    const opts = { candidates: 200 };
    const r = signalPosterior(5, READINGS, EVENTS, opts);
    expect(r.used.filter((id) => id.startsWith('public-'))).toEqual(READINGS.map((x) => `public-${weekOfReading(x.t)}`));
    for (const k of ['AR', 'AGI', 'COG50'] as const) {
      const iv = r.intervals.find((x) => x.key === k)!, d = publicMilestoneDate(weekOf(k)!);
      expect(iv.known, k).toBe(true);
      expect([iv.lo, iv.mid, iv.hi], k).toEqual([d, d, d]);
    }
    for (const k of ['winter', 'gov']) {
      const iv = r.intervals.find((x) => x.key === k)!;
      expect(iv.known, k).toBe(true);
      expect(iv.mid, k).toBe(1);
    }
    expect(r.intervals.find((x) => x.key === 'stall')!.known).toBeUndefined();
    // 后验粒子在每个读数周的公开状态与日志不符的分量（同一组参数、同一套口径重新推进）：量级是 ε × 事件数 × 2 ≈ 1%，
    // 加上 200 个粒子的抽样误差（实测 2.9%）；只用读数时一大半不符
    const readWeeks = READINGS.map((x) => weekOfReading(x.t));
    const stateAt = (evs: readonly PublicWorldEvent[], w: number): string => evs.filter((e) => e.week <= w).map((e) => e.kind).sort().join(',');
    const contradicting = (post: { params: WorldParams[]; weights: Float64Array }): number => {
      let bad = 0;
      post.params.forEach((q, i) => {
        const ev = publicEventsOfWorld(q, LAST_WEEK);
        if (readWeeks.some((w) => stateAt(ev, w) !== stateAt(EVENTS, w))) bad += post.weights[i];
      });
      return bad;
    };
    expect(contradicting(signalPosteriorSamples(5, READINGS, EVENTS, opts))).toBeLessThan(0.05);   // 命中缓存，不重算
    const r0 = signalPosterior(5, READINGS, null, opts);
    expect(contradicting(signalPosteriorSamples(5, READINGS, null, opts))).toBeGreaterThan(0.3);
    // 不给事件（null）时只用读数：没有 public-* 观测，也没有 known
    expect(r0.used.some((id) => id.startsWith('public-'))).toBe(false);
    expect(r0.intervals.some((x) => x.known)).toBe(false);
  });

  it('最近一次读数之后才公开的事件：先按日志显示，不进似然（下一次读数起才进）', { timeout: 120_000 }, () => {
    const opts = { candidates: 80, noCache: true };
    const ar = weekOf('AR')!;
    const lastReading = READINGS.filter((x) => weekOfReading(x.t) < ar);
    expect(lastReading.length).toBeGreaterThan(0);
    const withAr = signalPosterior(5, lastReading, evUpTo(ar), opts);
    const without = signalPosterior(5, lastReading, evUpTo(ar - 1), opts);
    const iv = withAr.intervals.find((x) => x.key === 'AR')!;
    expect(iv.known).toBe(true);
    expect(iv.mid).toBe(publicMilestoneDate(ar));
    // 似然没变：参数的区间逐位相同
    const params = (x: SignalPanelResult) => x.intervals.filter((v) => v.kind === 'param');
    expect(params(withAr)).toEqual(params(without));
    expect(withAr.used).toEqual(without.used);
  });

  it('增量缓存（带公开事件）：逐季度追加读数与事件，与从头算逐位相同；旧事件改了就从头算', { timeout: 120_000 }, () => {
    const opts = { candidates: 60 };
    const w = (q: number): number => weekOfReading(READINGS[q - 1].t);
    signalPosterior(3, READINGS.slice(0, 2), evUpTo(w(2)), opts);
    signalPosterior(3, READINGS.slice(0, 2), evUpTo(w(2) + 6), opts);          // 两次读数之间多了一个事件
    const inc = signalPosterior(3, READINGS.slice(0, 4), evUpTo(w(4)), opts);
    const fresh = signalPosterior(3, READINGS.slice(0, 4), evUpTo(w(4)), { ...opts, noCache: true });
    expect(inc).toEqual(fresh);
    // 寒冬开始挪晚一个季度（跨过第一组读数之后的读数周）：不是前缀，从头算
    const moved = evUpTo(w(4)).map((e) => (e.kind === 'winterStart' ? { ...e, week: e.week + 13 } : e));
    expect(signalPosterior(3, READINGS.slice(0, 4), moved, opts)).toEqual(signalPosterior(3, READINGS.slice(0, 4), moved, { ...opts, noCache: true }));
  });
});

describe('回火的增量权重（M4 包 S 修正）', () => {
  it('不做移动时，回火 + 重采样只给同一团初始粒子上的重要性抽样后验加噪声：重要性权重近于 0 的粒子拿不到分量', () => {
    // 旧代码只在回火开始前取一次增量权重，重采样之后各步用的是旧下标那条粒子的似然：实测这 6 条里 5 条超过门槛（0.07–0.48），
    // 修正后最多 0.006。
    const NO_MOVES = { movesMin: 0, movesMax: 0, movesTemperMax: 0, freeSweeps: 0 };
    const N = 400, W = 6;
    // 真值照面板粒子的抽法钉 v1.5（不开范式轴），两边同一族参数；注释里的实测数字也是这套
    const truths = sampleEnsemble(W, deriveStreamSeed(77, 'temperTest'), { model: 'v1.5' });
    for (let w = 0; w < W; w++) {
      const { readings } = syntheticReadings(truths[w], deriveStreamSeed(77, `temperTest:noise:${w}`), 4);
      const seed = 1000 + w;
      // essFraction = 0：一步加到 β = 1、不重采样 = 精确的重要性权重
      const ref = signalPosteriorSamples(seed, readings, null, { candidates: N, noCache: true, tuning: { ...NO_MOVES, essFraction: 0 } });
      // 回火的门槛写死成 0.5（与默认值无关；上面“旧代码”的实测也是 0.5）
      const smc = signalPosteriorSamples(seed, readings, null, { candidates: N, noCache: true, tuning: { ...NO_MOVES, essFraction: 0.5 } });
      expect(smc.stats.resamples, `w${w}`).toBeGreaterThan(0);
      const wIS = new Map<number, number>();
      ref.params.forEach((p, i) => wIS.set(p.H0, (wIS.get(p.H0) ?? 0) + ref.weights[i]));
      let bad = 0;
      smc.params.forEach((p, i) => {
        const x = wIS.get(p.H0);
        expect(x, `w${w}：重采样只会复制初始粒子`).toBeDefined();
        if (x! < 1e-3) bad += smc.weights[i];
      });
      expect(bad, `w${w}`).toBeLessThan(0.02);
    }
  });
});

describe('不用推进世界层的精确移动', () => {
  it('撞墙脊、寒冬与监管减速的条件重抽：改过参数的粒子从头推进，记录与各组似然逐位不变', { timeout: 120_000 }, () => {
    const withEvents = freeSweepSelfCheck(9, READINGS.slice(0, 4), evUpTo(52), { candidates: 120 });
    // 只要求自检不是空的：被改过的粒子占相当一部分（具体个数随粒子群变，与算法参数的默认值有关）
    expect(withEvents.changed).toBeGreaterThan(withEvents.particles / 4);
    expect(withEvents.mismatched).toBe(0);
    expect(withEvents.latentMismatched).toBe(0);
    // 撞墙的世界线：撞墙脊上真的有移动
    const stalled = createInitialState(7, { paramsOverride: { stall: 2.5, winter: false, gov: false } }).world.params;
    const { readings } = syntheticReadings(stalled, 99, 6);
    const c = freeSweepSelfCheck(9, readings, null, { candidates: 120 });
    expect(c.stallMoved).toBeGreaterThan(0);
    expect(c.mismatched).toBe(0);
    expect(c.latentMismatched).toBe(0);
  });
});

describe('Worker 的时间线（公开事件）', () => {
  const rs = READINGS.slice(0, 3);   // 第 13、26、39 周
  const ev = (kind: PublicEventKind, week: number): PublicWorldEvent => ({ kind, week });

  it('同一周的事件排在读数前面（同一天先宣布事件、后出读数）；事件只增不改时是前缀；指纹把事件算进去', () => {
    const evs = [ev('govStart', 31), ev('winterStart', 16), ev('winterEnd', 39)];
    expect(timelineOf(rs, evs)).toEqual([
      { reading: 0 }, { event: ev('winterStart', 16) }, { reading: 1 }, { event: ev('govStart', 31) }, { event: ev('winterEnd', 39) }, { reading: 2 },
    ]);
    expect(isInputPrefix(rs.slice(0, 2), [ev('winterStart', 16)], rs.slice(0, 2), [ev('winterStart', 16), ev('govStart', 31)])).toBe(true);
    expect(isInputPrefix(rs.slice(0, 2), [ev('winterStart', 16), ev('govStart', 31)], rs, evs)).toBe(true);
    expect(isInputPrefix(rs, evs, rs, evs.map((e) => (e.kind === 'govStart' ? ev('govStart', 30) : e)))).toBe(false);
    expect(isInputPrefix(rs, null, rs, evs)).toBe(false);
    const k0 = readingPrefixKeys(7, rs, null), k1 = readingPrefixKeys(7, rs, evs);
    expect(k1.length).toBe(rs.length + evs.length + 1);
    expect(k1[k1.length - 1]).not.toBe(k0[k0.length - 1]);
    expect(readingPrefixKeys(7, rs, evs)).toEqual(k1);
  });

  it('Worker 核心：只多了一个事件时接着算（不从头），事件原样交给后验函数', () => {
    const calls: { n: number; ev: number | null }[] = [];
    const dummy = { intervals: [], ess: 0, lowEss: false, used: [], skipped: [], stats: {} } as unknown as SignalPanelResult;
    const sent: SignalFromWorker[] = [];
    const core = createSignalWorkerCore((m) => sent.push(m), (_s, r, e) => { calls.push({ n: r.length, ev: e ? e.length : null }); return dummy; }, () => 0);
    core({ type: 'posterior', id: 1, seed: 7, readings: rs.slice(0, 2), events: [ev('winterStart', 16)] });
    calls.length = 0;
    core({ type: 'posterior', id: 2, seed: 7, readings: rs.slice(0, 2), events: [ev('winterStart', 16), ev('govStart', 31)] });
    expect(calls).toEqual([{ n: 2, ev: 2 }]);
    calls.length = 0;
    core({ type: 'posterior', id: 3, seed: 7, readings: rs, events: [ev('winterStart', 16), ev('govStart', 31), ev('winterEnd', 39)] });
    expect(calls).toEqual([{ n: 3, ev: 3 }]);
    expect(sent[sent.length - 1]).toMatchObject({ type: 'result', id: 3, count: 3, items: 6 });
  });
});
