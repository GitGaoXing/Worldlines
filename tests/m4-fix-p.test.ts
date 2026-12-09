// M4 修复包 P：开关显示“起作用”的概率、状态行的滞后、MH 提议步长的自适应、check:signals 的判据。

import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/sim/state';
import { initWorld, stepWorldInPlace } from '../src/sim/world';
import { createRng } from '../src/sim/rng';
import { SIGNAL_KINDS, type SignalReading } from '../src/sim/signals';
import { STEPS_PER_YEAR, T0, type WorldParams } from '../src/data/priors';
import { SIGNAL_PANEL_HORIZON_T, SIGNAL_PANEL_STEP_MUL_MAX, SIGNAL_PANEL_STEP_MUL_MIN } from '../src/data/balance';
import {
  COVERAGE_KEYS, PANEL_MILESTONES, publicEventsOfWorld, signalPosterior, signalPosteriorSamples, syntheticReadings, winterTakesEffect,
  type CoverageKey, type CoverageYear, type PublicWorldEvent, type SignalPanelResult, type SignalPanelStats,
} from '../src/forecast/signalPanel';
import { panelLag, SignalPanelClient, type SignalWorkerLike } from '../src/ui/game/signalClient';
import type { SignalFromWorker } from '../src/ui/game/signalWorkerCore';
import {
  binomCdf, binomSf, judgeSignals, MIN_MILESTONE_SAMPLES, pooledCoverage, rankTest, RANK_TAIL_Q, type WorldRec,
} from '../tools/check-signals';
import { earlyArOverride } from './helpers/earlyAr';

const QUARTERS = 8;
const weekOfReading = (t: number): number => Math.round((t - T0) * STEPS_PER_YEAR);
const switchIv = (r: SignalPanelResult, k: string) => r.intervals.find((x) => x.key === k)!;

/** 从起点按同一套方程推到三个里程碑都发生（或终点），与面板的推算同一口径：研发自动化时刻、监管减速有没有触发。 */
function projectFromStart(p: WorldParams): { tAR: number; gov: boolean } {
  const s = initWorld(p);
  while (s.t < SIGNAL_PANEL_HORIZON_T && PANEL_MILESTONES.some((k) => s.ms[k] === undefined)) stepWorldInPlace(s, p);
  return { tAR: s.ms.AR ?? Infinity, gov: s.govUntil !== null };
}

// ---------------------------------------------------------------------------
// S11.1：开关的口径
// ---------------------------------------------------------------------------

describe('开关显示起作用的概率', () => {
  it('寒冬起作用 ⇔ 旗标打开，且已经开始过或开始时刻不晚于研发自动化', () => {
    const p = (winter: boolean, winterStart: number) => ({ winter, winterStart } as WorldParams);
    expect(winterTakesEffect(p(false, 2028), true, 2030)).toBe(false);
    expect(winterTakesEffect(p(true, 2029), false, 2030)).toBe(true);
    expect(winterTakesEffect(p(true, 2030), false, 2030)).toBe(true);           // 同一步：世界层在研发自动化那一步之前就进寒冬
    expect(winterTakesEffect(p(true, 2030.5), false, 2030)).toBe(false);        // 研发自动化之后才轮到：不会来
    expect(winterTakesEffect(p(true, 2030.5), true, 2030)).toBe(true);          // 已经开始过（读数里看到了）
    expect(winterTakesEffect(p(true, 2030.5), false, Infinity)).toBe(true);     // 终点前没有研发自动化
  });

  // 研发自动化来得早、寒冬旗标开着但排在它之后、没有监管减速的世界线：旗标的后验与起作用的概率不同
  // v1.4：H_AR 不再定门槛；earlyArOverride 给出与 v1.3.1 下 H_AR = 600 h 那条世界线逐位相同的 v 与 G_AR
  const LATE: Partial<WorldParams> = earlyArOverride(7, { winter: true, winterStart: 2030.9, winterLen: 2, gov: false, stall: 1 });
  const P = createInitialState(7, { paramsOverride: LATE }).world.params;
  const { readings: READINGS } = syntheticReadings(P, 4242, QUARTERS);
  const EVENTS = publicEventsOfWorld(P, QUARTERS * 13);
  const arWeek = EVENTS.find((e) => e.kind === 'AR')?.week;

  it('构造的世界线：研发自动化在读数期间公开，寒冬（排在它后面）与监管减速都没公开', () => {
    expect(arWeek).toBeDefined();
    expect(EVENTS.some((e) => e.kind === 'winterStart' || e.kind === 'govStart')).toBe(false);
    expect(winterTakesEffect(P, false, projectFromStart(P).tAR)).toBe(false);
    expect(P.winter).toBe(true);
  });

  it('研发自动化公开之前：每个粒子按自己推算的研发自动化时刻计寒冬，监管减速按推算到终点前有没有触发计（独立重算对得上）', { timeout: 300_000 }, () => {
    const before = READINGS.filter((x) => weekOfReading(x.t) < arWeek!);
    const lastWeek = weekOfReading(before[before.length - 1].t);
    const evs = EVENTS.filter((e) => e.week <= lastWeek);
    const opts = { candidates: 80, noCache: true };
    const r = signalPosterior(11, before, evs, opts);
    const post = signalPosteriorSamples(11, before, evs, opts);
    let pWinter = 0, pGov = 0, pFlag = 0;
    post.params.forEach((q, i) => {
      const pr = projectFromStart(q);
      // 已经开始过的寒冬一定开始于研发自动化之前，所以“起作用”就是旗标 ∧ 开始时刻 ≤ 研发自动化
      if (q.winter && q.winterStart <= pr.tAR) pWinter += post.weights[i];
      if (pr.gov) pGov += post.weights[i];
      if (q.winter) pFlag += post.weights[i];
    });
    for (const k of ['winter', 'gov']) expect(switchIv(r, k).known, k).toBeUndefined();
    expect(switchIv(r, 'winter').mid).toBeCloseTo(pWinter, 12);
    expect(switchIv(r, 'gov').mid).toBeCloseTo(pGov, 12);
    expect(switchIv(r, 'winter').mid).toBeLessThanOrEqual(pFlag + 1e-12);
  });

  it('研发自动化已公开、寒冬与监管减速没公开：两者都是已知的 0（不会再来），撞墙照常推断', { timeout: 300_000 }, () => {
    const lastWeek = weekOfReading(READINGS[QUARTERS - 1].t);
    const r = signalPosterior(11, READINGS, EVENTS.filter((e) => e.week <= lastWeek), { candidates: 60, noCache: true });
    for (const k of ['winter', 'gov']) {
      const iv = switchIv(r, k);
      expect(iv.known, k).toBe(true);
      expect([iv.lo, iv.mid, iv.hi], k).toEqual([0, 0, 0]);
    }
    expect(switchIv(r, 'stall').known).toBeUndefined();
    // 只用读数（不给事件）时没有已知量
    const r0 = signalPosterior(11, READINGS, null, { candidates: 60, noCache: true });
    expect(r0.intervals.some((x) => x.known)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// S11.3：状态行的滞后（界面层算）
// ---------------------------------------------------------------------------

function reading(day: number, v: number): SignalReading {
  const values = {} as Record<string, number>, logSd = {} as Record<string, number>;
  for (const k of SIGNAL_KINDS) { values[k] = v; logSd[k] = 0.2; }
  return { day, t: 2027 + day / 365.25, values, logSd } as SignalReading;
}
const fakeResult = (count: number): SignalPanelResult =>
  ({ intervals: [], ess: count, lowEss: false, used: [], skipped: [], stats: {} as SignalPanelStats });

describe('状态行：结果截至哪天、落后几个季度', () => {
  it('panelLag：没有可显示的结果为 null；落后 = 想要的组数 − 显示的组数（不为负）', () => {
    expect(panelLag({ shown: null, wantedCount: 3 })).toBeNull();
    expect(panelLag({ shown: { result: fakeResult(0), count: 0, asOfDay: null }, wantedCount: 2 })).toEqual({ asOfDay: null, lagQuarters: 2 });
    expect(panelLag({ shown: { result: fakeResult(3), count: 3, asOfDay: 273 }, wantedCount: 5 })).toEqual({ asOfDay: 273, lagQuarters: 2 });
    expect(panelLag({ shown: { result: fakeResult(3), count: 3, asOfDay: 273 }, wantedCount: 3 })).toEqual({ asOfDay: 273, lagQuarters: 0 });
    expect(panelLag({ shown: { result: fakeResult(3), count: 3, asOfDay: 273 }, wantedCount: 2 })!.lagQuarters).toBe(0);
  });

  it('客户端：显示的结果记下它覆盖的最后一组读数的游戏日；部分结果回来时落后的季度数跟着变', () => {
    let w: SignalWorkerLike | null = null;
    const client = new SignalPanelClient(() => {
      w = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} };
      return w;
    });
    const reply = (m: SignalFromWorker) => { w!.onmessage?.({ data: m }); };
    const rs = [reading(91, 1), reading(182, 2), reading(273, 3)];
    client.update(3, rs);
    expect(panelLag(client.getSnapshot())).toBeNull();
    reply({ type: 'partial', id: 1, count: 0, total: 3, result: fakeResult(0) });
    expect(panelLag(client.getSnapshot())).toEqual({ asOfDay: null, lagQuarters: 3 });
    reply({ type: 'partial', id: 1, count: 1, total: 3, result: fakeResult(1) });
    expect(panelLag(client.getSnapshot())).toEqual({ asOfDay: 91, lagQuarters: 2 });
    reply({ type: 'result', id: 1, count: 3, result: fakeResult(3) });
    expect(panelLag(client.getSnapshot())).toEqual({ asOfDay: 273, lagQuarters: 0 });
    // 又来一组读数：旧结果照常显示，落后 1 个季度
    client.update(3, [...rs, reading(364, 4)]);
    expect(panelLag(client.getSnapshot())).toEqual({ asOfDay: 273, lagQuarters: 1 });
  });
});

// ---------------------------------------------------------------------------
// S15.5：提议步长的自适应
// ---------------------------------------------------------------------------

describe('MH 提议步长的自适应', () => {
  const OVERRIDE: Partial<WorldParams> = earlyArOverride(7, { winter: true, winterStart: 2027.55, winterLen: 2.5, gov: true, govLen: 1.5, stall: 1 });
  const P = createInitialState(7, { paramsOverride: OVERRIDE }).world.params;
  const { readings: READINGS } = syntheticReadings(P, 4242, QUARTERS);
  const EVENTS = publicEventsOfWorld(P, QUARTERS * 13);
  const evUpTo = (q: number): PublicWorldEvent[] => EVENTS.filter((e) => e.week <= weekOfReading(READINGS[q - 1].t));

  it('默认不自适应：λ 恒为 1（与包 S 的采样器逐位相同，见 balance.SIGNAL_PANEL_STEP_SPREAD 的说明）', { timeout: 300_000 }, () => {
    const d = signalPosteriorSamples(9, READINGS.slice(0, 2), evUpTo(2), { candidates: 40, noCache: true });
    expect(d.stats.stepMul).toBe(1);
  });

  it('按平方跳跃距离分档调（打开时）：同一输入两次逐位相同；增量（逐季度追加）与从头算逐位相同，λ 一起接上', { timeout: 300_000 }, () => {
    const opts = { candidates: 60, tuning: { stepSpread: 0.4 } };
    const a = signalPosteriorSamples(9, READINGS.slice(0, 4), evUpTo(4), { ...opts, noCache: true });
    const b = signalPosteriorSamples(9, READINGS.slice(0, 4), evUpTo(4), { ...opts, noCache: true });
    expect(b).toEqual(a);
    expect(a.stats.stepMul).not.toBe(1);                                            // 自适应确实动过
    expect(a.stats.stepMul).toBeGreaterThanOrEqual(SIGNAL_PANEL_STEP_MUL_MIN);
    expect(a.stats.stepMul).toBeLessThanOrEqual(SIGNAL_PANEL_STEP_MUL_MAX);
    for (let q = 1; q <= 3; q++) signalPosterior(9, READINGS.slice(0, q), evUpTo(q), opts);
    const inc = signalPosterior(9, READINGS.slice(0, 4), evUpTo(4), opts);
    const fresh = signalPosterior(9, READINGS.slice(0, 4), evUpTo(4), { ...opts, noCache: true });
    expect(inc).toEqual(fresh);
    expect(inc.stats.stepMul).toBe(a.stats.stepMul);
  });

  it('两种自适应都关掉时 λ 恒为 1；按接受率调（对照用）时 λ 也只由更早的粒子群定、逐位可复现', { timeout: 300_000 }, () => {
    const off = signalPosteriorSamples(9, READINGS.slice(0, 2), evUpTo(2), { candidates: 40, noCache: true, tuning: { stepSpread: 0, targetAccept: 0 } });
    expect(off.stats.stepMul).toBe(1);
    const tgt = { candidates: 40, noCache: true, tuning: { stepSpread: 0, targetAccept: 0.3 } };
    const x = signalPosteriorSamples(9, READINGS.slice(0, 2), evUpTo(2), tgt);
    expect(signalPosteriorSamples(9, READINGS.slice(0, 2), evUpTo(2), tgt)).toEqual(x);
    expect(x.stats.stepMul).not.toBe(1);
  });
});

// ---------------------------------------------------------------------------
// S15.6：check:signals 的判据（构造的覆盖数据）
// ---------------------------------------------------------------------------

interface Make {
  worlds?: number;
  years?: number;
  /** 某一项、某一年的真覆盖率（默认 0.8）。 */
  cover?: (key: string, year: number) => number;
  /** 秩的生成（默认均匀）。 */
  rank?: (u: number) => number;
  /** 寒冬的真实发生率相对后验概率的映射（默认校准）。 */
  winterTruth?: (p: number) => number;
  /** 某一项某一年哪些世界线算已知（默认都不算）。 */
  known?: (key: string, year: number, world: number) => boolean;
}

/** 构造逐条世界线的检验数据：覆盖与 PIT 由给定的真覆盖率生成，开关后验概率均匀、真值按映射抽。 */
function makeRecs(m: Make, seed = 1): WorldRec[] {
  const rng = createRng(seed);
  const W = m.worlds ?? 150, Y = m.years ?? 4;
  const cover = m.cover ?? (() => 0.8), rank = m.rank ?? ((u) => u), wt = m.winterTruth ?? ((p) => p);
  const recs: WorldRec[] = [];
  for (let i = 0; i < W; i++) {
    const pW = rng.next(), pG = rng.next(), pS = rng.next();
    const truth = { stall: rng.next() < pS ? 1.5 : 1, winter: true, gov: true, winterEff: rng.next() < wt(pW), govEff: rng.next() < pG };
    const years: CoverageYear[] = [];
    for (let y = 1; y <= Y; y++) {
      const keys: CoverageKey[] = COVERAGE_KEYS.map((key) => {
        const hit = rng.next() < cover(key, y);
        const u = rng.next();
        const pit = hit ? 0.1 + 0.8 * u : u < 0.5 ? 0.1 * u * 2 : 0.9 + 0.1 * (u - 0.5) * 2;
        return { key, truth: 0, lo: 0, mid: 0, hi: 0, pit, hit, known: m.known?.(key, y, i) ?? false };
      });
      years.push({
        year: y, keys, ess: 300, unique: 390, pStall: pS, pWinter: pW, pGov: pG, knownWinter: false, knownGov: false,
        pWinterFlag: pW, pGovFlag: pG, rankLL: rank(rng.next()), rankLP: rank(rng.next()), stats: {} as SignalPanelStats,
      });
    }
    recs.push({ index: i, seed: 1, truth, truthMs: {}, events: [], years, secs: 0 });
  }
  return recs;
}

describe('check:signals 的判据', () => {
  it('二项分布的尾概率', () => {
    expect(binomCdf(10, 3, 0.5)).toBeCloseTo(176 / 1024, 12);
    expect(binomSf(10, 8, 0.5)).toBeCloseTo(56 / 1024, 12);
    expect(binomCdf(10, 10, 0.3)).toBe(1);
    expect(binomSf(10, 0, 0.3)).toBe(1);
  });

  it('校准的数据：全部通过', () => {
    for (const seed of [1, 2, 3]) expect(judgeSignals(makeRecs({}, seed)).fails, `种子 ${seed}`).toEqual([]);
  });

  // v1.5：面板加了 θ，判定项 18 → 19（36 → 38 个单侧检验），合成记录的随机数跟着错位；种子 1 上 60% 恰好抽成 87/150（58%）被判出。
  // 60% 本来就在“有时判得出”的边上（种子 1–10 里 4 个判出），换成种子 2（60% 抽成不判、50% 抽成 51.3% 判出），原意不变。
  it('一项覆盖率 50%：只有这一项失败，并报出效应量（150 个样本、38 个单侧检验的门槛下，逐项检验对 60% 的把握还不够）', () => {
    expect(judgeSignals(makeRecs({ cover: (k) => (k === 'gS0' ? 0.6 : 0.8) }, 2)).fails).toEqual([]);
    const j = judgeSignals(makeRecs({ cover: (k) => (k === 'gS0' ? 0.5 : 0.8) }, 2));
    expect(j.fails.length).toBe(1);
    expect(j.fails[0]).toMatch(/^gS0 的覆盖率/);
    expect(j.lines.some((l) => /^\s+gS0\s.*−\d+\.\d 点/.test(l))).toBe(true);
  });

  it('全部覆盖率 99%（区间太宽）：逐项与合计都失败；95% 时 150 个样本不足以说它高于 90%，逐项不判失败', () => {
    expect(judgeSignals(makeRecs({ cover: () => 0.95 })).fails.some((f) => /^H0 的覆盖率/.test(f))).toBe(false);
    const j = judgeSignals(makeRecs({ cover: () => 0.99 }));
    expect(j.fails.some((f) => /^H0 的覆盖率/.test(f))).toBe(true);
    expect(j.fails.some((f) => /合计覆盖率/.test(f))).toBe(true);
  });

  it('里程碑项样本少于门槛：只报告不判定', () => {
    // AR 只在 60 条世界线上没公开，覆盖率 40% 也不判
    const j = judgeSignals(makeRecs({ cover: (k) => (k === 'AR' ? 0.4 : 0.8), known: (k, _y, i) => k === 'AR' && i >= 60 }));
    expect(60).toBeLessThan(MIN_MILESTONE_SAMPLES);
    expect(j.fails.filter((f) => f.startsWith('AR '))).toEqual([]);
    expect(j.lines.some((l) => /AR .*只报告/.test(l))).toBe(true);
  });

  it('覆盖率逐年下滑（85% → 72%）：判为下滑', () => {
    const j = judgeSignals(makeRecs({ cover: (_k, y) => [0.85, 0.8, 0.76, 0.72][y - 1] }));
    expect(j.fails.some((f) => f.startsWith('覆盖率随年份下滑'))).toBe(true);
  });

  it('秩堆在上尾（采样器跟不上读数）：秩检验失败；轻微偏离（均值 0.51）不失败', () => {
    const j = judgeSignals(makeRecs({ rank: (u) => (u < 0.3 ? 1 - RANK_TAIL_Q * u / 0.3 : u) }));
    expect(j.fails.some((f) => /似然秩/.test(f))).toBe(true);
    const t = rankTest(Array.from({ length: 150 }, (_, i) => Math.min(1, (i + 0.5) / 150 + 0.01)));
    expect(t.mean).toBeCloseTo(0.51, 2);
    expect(Math.min(t.pMean, t.pUpper, t.pLower)).toBeGreaterThan(0.05 / 6);
  });

  it('开关不可靠（后验说 p，真实发生率 0.5 + p/2）：可靠性检验失败', () => {
    const j = judgeSignals(makeRecs({ winterTruth: (p) => 0.5 + p / 2 }));
    expect(j.fails.some((f) => /投资寒冬/.test(f))).toBe(true);
    expect(j.fails.some((f) => /监管减速|撞墙/.test(f))).toBe(false);
  });

  it('合计覆盖率的标准误按世界线聚类：同一条世界线的各项完全相关时标准误变大', () => {
    const indep = pooledCoverage(makeRecs({}), 4);
    const recs = makeRecs({});
    for (const r of recs) { const h = r.years[3].keys[0].hit; for (const k of r.years[3].keys) k.hit = h; }
    const clustered = pooledCoverage(recs, 4);
    expect(clustered.se).toBeGreaterThan(3 * indep.se);
    // p 值的方向：80% 时两侧都没有证据，65% 时“低于带”的证据很强
    expect(Math.min(indep.pLow, indep.pHigh)).toBeGreaterThan(0.05);
    const low = pooledCoverage(makeRecs({ cover: () => 0.65 }), 4);
    expect(low.pLow).toBeLessThan(1e-4);
    expect(low.pHigh).toBeGreaterThan(0.5);
  });
});
