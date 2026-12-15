// 公开能力读数的发布滞后（v1.5.1；calibrate.ts 文件头“发布滞后”，observations.ts 的 RELEASE_LAG，WORLD_MODEL.md「前沿实验室的读数」）。
// 验收：
// 1. 滞后处处为 0（D₀ = 0、β 只有节点 0，即 NO_RELEASE_LAG）时，calibrate 的对数似然与权重、sync 的读数分位、drill 的读数分位与 v1.5 逐位相同。
//    对照用的 v1.5 代码（能力量的模型读数、分位的核心、演练的模型读数）在下面冻结一份，照 v1.5（提交 d1b5ee1）抄，以后改 src 不跟着改。
//    v1.5.1 没动的函数（logLikelihoodsFromPlan、planObservations、weightsFromLogLik、chainPredictions、核与两段式分布函数、
//    其余观测量的 predict）直接调用。
// 2. 没有读数时权重正好等权，与 v1.5 相同；推演本身不读 RELEASE_LAG（世界线、ensembleDigest 不变，另由 check:forecast 和 sync:report 的自检核对）。
// 3. 方向：内部读数不随 β 变（D₀ 只加一个不随时间变的偏移，内部翻倍时间不受影响）；慢的公开读数加滞后后 AR 推后得少；快的基本不变；
//    β 的后验方向对（慢读数偏向大 β）。
import { describe, expect, it } from 'vitest';
import {
  calibrate, chainPredictions, DISTRIBUTION_BY_QUANTITY, doublingDaysFromLog10, ensembleHorizonTrack, extraReleaseLag, frontierReader, kernelZ,
  labRevenueDriftKernel, labRevenueDriftLogLik, logLikelihoods, logLikelihoodsFromPlan, NO_RELEASE_LAG, nodeWeightsOf, observationKernel,
  planObservations, predict, releaseLagD0Only, releaseLagIsZero, releaseStateTime, weightsFromLogLik, type ErrorChain, type Observation,
  type ObservationKernel,
} from '../src/forecast/calibrate';
import {
  drillLinesEnd, eciFromLog10H, log10HorizonAt, prepareDrillSeries, runDrillSeries, simulateDrillLines, type DrillLines,
} from '../src/forecast/drill';
import { runEnsemble, type Ensemble } from '../src/forecast/ensemble';
import { weightedQuantiles } from '../src/forecast/stats';
import { predictiveQuantile, runSync, twoPieceCdf, twoPieceCondCdf } from '../src/forecast/sync';
import { DRILL_SEED, DRILL_SERIES } from '../src/data/drill2019';
import {
  ECI_FRONTIER_START, ECI_POINTS_PER_DOUBLING, HYPOTHETICAL_READINGS, LAB_REVENUE_START_USD, RELEASE_LAG, validateReading,
} from '../src/data/observations';
import { T0, T_END } from '../src/data/priors';

const N = 500, SEED = 20270101;
const ens = runEnsemble(N, SEED, { tEnd: T_END });
const GRID_END = ens.grid.t[ens.grid.t.length - 1];

const reading = (o: Partial<Observation> & Pick<Observation, 'id' | 'quantity' | 't' | 'value'>): Observation => ({
  distribution: DISTRIBUTION_BY_QUANTITY[o.quantity], role: 'reading', label: '测试读数', source: '测试', asOf: '2027-03', ...o,
});
const sameBits = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};

// ============================================================================
// v1.5 的代码（冻结）
// ============================================================================

function v15GridPos(e: Ensemble, t: number): { g: number; frac: number } {
  const gt = e.grid.t, nG = gt.length;
  if (!(nG > 0) || !(t >= gt[0] - 1e-9) || !(t <= gt[nG - 1] + 1e-9)) throw new Error(`观测时刻 ${t} 超出范围`);
  if (t >= gt[nG - 1]) return { g: nG - 1, frac: 0 };
  let lo = 0, hi = nG - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (gt[mid] <= t) lo = mid; else hi = mid; }
  return { g: lo, frac: Math.max(0, (t - gt[lo]) / (gt[lo + 1] - gt[lo])) };
}
function v15Log10H(e: Ensemble, t: number): Float64Array {
  const { g, frac } = v15GridPos(e, t);
  const nG = e.grid.t.length, data = e.series.log10HorizonH, out = new Float64Array(e.n);
  for (let i = 0; i < e.n; i++) {
    const a = data[i * nG + g];
    out[i] = frac === 0 ? a : a + (data[i * nG + g + 1] - a) * frac;
  }
  return out;
}
/** v1.5 的 predict：能力量照 v1.5 抄（读数时刻的世界线状态，没有 frontier）；其余观测量 v1.5.1 没动，直接调用。 */
function v15Predict(e: Ensemble, obs: Observation): Float64Array {
  switch (obs.quantity) {
    case 'horizonHours': return v15Log10H(e, obs.t).map((x) => Math.pow(10, x));
    case 'horizonDoublingDays': {
      const t0 = obs.tStart as number;
      const a = v15Log10H(e, t0), b = v15Log10H(e, obs.t), out = new Float64Array(e.n);
      for (let i = 0; i < e.n; i++) out[i] = doublingDaysFromLog10(a[i], b[i], obs.t - t0);
      return out;
    }
    case 'eciFrontier': {
      const a = v15Log10H(e, T0), b = v15Log10H(e, obs.t);
      const perLog10 = ECI_POINTS_PER_DOUBLING / Math.log10(2);
      return b.map((x, i) => ECI_FRONTIER_START + perLog10 * (x - a[i]));
    }
    default: return predict(e, obs);
  }
}
function v15KernelCdf(k: ObservationKernel, x: number, cond: { mu: number; s: number } | null = null): number {
  if (x !== x) return NaN;
  if (k.logit) {
    if (x < 0 || x > 1) return NaN;
    if (x === 0) return 1;
    if (x === 1) return 0;
  } else if (k.log) {
    if (x < 0) return NaN;
    if (x === 0) return 1;
  }
  if (x === Infinity) return 0;
  if (x === -Infinity) return 1;
  if (cond) return twoPieceCondCdf(kernelZ(k, x), x < k.value, k.sdLo, k.sdHi, cond.mu, cond.s);
  return twoPieceCdf(kernelZ(k, x), x < k.value, k.sdLo, k.sdHi);
}
interface V15Pit { pit: number | null; droppedWeight: number; predicted: [number, number, number] | null }
/** v1.5 的 predictiveQuantile 的非收入分支（= v1.5 的 drillPit），模型读数由 predictOf 给。 */
function v15Pit(
  n: number, obs: Observation, predictOf: (o: Observation) => ArrayLike<number>, weights: ArrayLike<number> | null,
  chain: { chain: ErrorChain; k: number } | null,
): V15Pit {
  const x = new Float64Array(n).fill(NaN), wKept = new Float64Array(n);
  let wAll = 0, wSum = 0, fSum = 0;
  const add = (i: number, wi: number, f: number, xi: number): void => {
    if (f !== f) return;
    wKept[i] = wi; wSum += wi; fSum += wi * f; x[i] = xi;
  };
  const k = observationKernel(obs), pred = predictOf(obs);
  if (chain && chain.k > 0) {
    const z = chain.chain.members.slice(0, chain.k).map((o) => {
      const ko = observationKernel(o), xo = predictOf(o), out = new Float64Array(n);
      for (let i = 0; i < n; i++) out[i] = kernelZ(ko, xo[i]);
      return out;
    });
    const { mu: muAll, s2 } = chainPredictions(chain.chain, z, chain.k, n);
    const mu = muAll[chain.k], s = Math.sqrt(s2[chain.k]);
    for (let i = 0; i < n; i++) {
      const wi = weights ? weights[i] : 1;
      if (!(wi > 0)) continue;
      wAll += wi;
      add(i, wi, Number.isFinite(mu[i]) ? v15KernelCdf(k, pred[i], { mu: mu[i], s }) : NaN, pred[i]);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const wi = weights ? weights[i] : 1;
      if (!(wi > 0)) continue;
      wAll += wi;
      add(i, wi, v15KernelCdf(k, pred[i]), pred[i]);
    }
  }
  if (!(wAll > 0)) return { pit: null, droppedWeight: 0, predicted: null };
  const droppedWeight = (wAll - wSum) / wAll;
  if (!(wSum > 0)) return { pit: null, droppedWeight, predicted: null };
  const q = weightedQuantiles(x, wKept, [0.1, 0.5, 0.9]);
  return { pit: fSum / wSum, droppedWeight, predicted: [q[0], q[1], q[2]] };
}
/** v1.5 的收入读数分位（predictiveQuantile 的收入分支）。 */
function v15RevenuePit(e: Ensemble, obs: Observation, weights: ArrayLike<number> | null): V15Pit {
  const n = e.n, x = new Float64Array(n).fill(NaN), wKept = new Float64Array(n);
  let wAll = 0, wSum = 0, fSum = 0;
  const k = labRevenueDriftKernel(e, obs);
  const sLo = Math.sqrt(k.vLo), sHi = Math.sqrt(k.vHi), lnR = Math.log(obs.value);
  for (let i = 0; i < n; i++) {
    const wi = weights ? weights[i] : 1;
    if (!(wi > 0)) continue;
    wAll += wi;
    if (!k.ok[i]) continue;
    const r = k.r[i], below = r > 0;
    const f = twoPieceCdf(-r / (below ? sLo : sHi), below, sLo, sHi);
    if (f !== f) continue;
    wKept[i] = wi; wSum += wi; fSum += wi * f; x[i] = Math.exp(lnR - r);
  }
  if (!(wAll > 0)) return { pit: null, droppedWeight: 0, predicted: null };
  const droppedWeight = (wAll - wSum) / wAll;
  if (!(wSum > 0)) return { pit: null, droppedWeight, predicted: null };
  const q = weightedQuantiles(x, wKept, [0.1, 0.5, 0.9]);
  return { pit: fSum / wSum, droppedWeight, predicted: [q[0], q[1], q[2]] };
}
/** v1.5 的似然：logLikelihoodsFromPlan + v1.5 的模型读数。 */
const v15LogLik = (e: Ensemble, list: readonly Observation[]): Float64Array =>
  logLikelihoodsFromPlan(e.n, planObservations(list, e.grid.t[e.grid.t.length - 1]), (o) => v15Predict(e, o), (o) => labRevenueDriftLogLik(e, o)).logLik;
/** v1.5 的演练模型读数（drillPredictor）。 */
function v15DrillPredictor(lines: DrillLines, mapping: 'horizon' | 'eciAnchored', anchor: Observation | null): (o: Observation) => Float64Array {
  const cache = new Map<Observation, Float64Array>();
  const anchorH = mapping === 'eciAnchored' ? log10HorizonAt(lines, (anchor as Observation).t) : null;
  return (obs) => {
    let x = cache.get(obs);
    if (!x) {
      const h = log10HorizonAt(lines, obs.t);
      x = mapping === 'horizon' ? h.map((v) => Math.pow(10, v)) : h.map((v, i) => eciFromLog10H((anchor as Observation).value, (anchorH as Float64Array)[i], v));
      cache.set(obs, x);
    }
    return x;
  };
}

// 各种读数都有：时间跨度的链（公开两条 + 内部一条，同一条链）、ECI 的链、翻倍时间、算力、认知份额、收入
const MIXED: Observation[] = [
  reading({ id: 'h1', quantity: 'horizonHours', t: 2027.1, value: 90, ci95: [30, 3000] }),
  reading({ id: 'e1', quantity: 'eciFrontier', t: 2027.4, value: 178, sd: 3 }),
  reading({ id: 'r1', quantity: 'labRevenueUSDPerYear', t: 2027.5, value: LAB_REVENUE_START_USD * 1.5, ci95: [LAB_REVENUE_START_USD * 1.1, LAB_REVENUE_START_USD * 2] }),
  reading({ id: 'h2', quantity: 'horizonHours', t: 2027.6, value: 150, ci95: [50, 4000] }),
  reading({ id: 'd1', quantity: 'horizonDoublingDays', tStart: 2027.0, t: 2027.8, value: 120, ci95: [60, 240] }),
  reading({ id: 'e2', quantity: 'eciFrontier', t: 2027.9, value: 184, ci95: [180, 189] }),
  reading({ id: 'p1', quantity: 'aiPowerGW', t: 2028, value: 55, ci95: [30, 90] }),
  reading({ id: 'hi', quantity: 'horizonHours', t: 2028.1, value: 600, ci95: [200, 2000], frontier: 'internal' }),
  reading({ id: 'c1', quantity: 'cogShareInUse', t: 2028.5, value: 0.04, ci95: [0.03, 0.06] }),
];

describe('设定', () => {
  it('RELEASE_LAG：D₀ = 0.2，β 五个节点（中位 0.15），权重和为 1，B = 0.1，L_cap = 1；说明与来源都写了', () => {
    expect(RELEASE_LAG.d0Years).toBe(0.2);
    expect(RELEASE_LAG.betas).toEqual([-0.2, 0, 0.15, 0.35, 0.7]);
    expect(RELEASE_LAG.weights).toEqual([0.10, 0.25, 0.30, 0.25, 0.10]);
    expect(RELEASE_LAG.weights.reduce((s, w) => s + w, 0)).toBeCloseTo(1, 12);
    expect(RELEASE_LAG.maxCatchUpYears).toBe(0.1);
    expect(RELEASE_LAG.maxExtraYears).toBe(1);
    expect(RELEASE_LAG.cases.length).toBe(RELEASE_LAG.betas.length);
    for (const k of ['d0Note', 'betaNote', 'capNote', 'evidence', 'source'] as const) expect(RELEASE_LAG[k].length).toBeGreaterThan(0);
    // β ≤ 1：s(t) 不倒退
    expect(Math.max(...RELEASE_LAG.betas)).toBeLessThanOrEqual(1);
  });

  it('ΔL = clamp(β·(t − T₀), −B, L_cap)，s = t − D₀ − ΔL；零滞后的判定', () => {
    expect(extraReleaseLag(RELEASE_LAG, 0.7, T0 + 10, T0)).toBe(1);
    expect(extraReleaseLag(RELEASE_LAG, -0.2, T0 + 10, T0)).toBe(-0.1);
    expect(extraReleaseLag(RELEASE_LAG, 0.15, T0 + 2, T0)).toBeCloseTo(0.3, 12);
    expect(releaseStateTime(RELEASE_LAG, 0.15, T0 + 2, T0)).toBeCloseTo(T0 + 2 - 0.2 - 0.3, 12);
    expect(releaseLagIsZero(NO_RELEASE_LAG)).toBe(true);
    expect(releaseLagIsZero(RELEASE_LAG)).toBe(false);
    expect(releaseLagIsZero(releaseLagD0Only(RELEASE_LAG))).toBe(false);
    expect(releaseLagIsZero({ ...RELEASE_LAG, d0Years: 0, maxCatchUpYears: 0, maxExtraYears: 0 })).toBe(true);
  });

  it('frontier 只给能力量，取 public / internal；AECI 没有锚时不收读数', () => {
    const base = { label: '读数', source: '测试', asOf: '2027-03', ci95: [100, 300] as const };
    const ok = validateReading({ ...base, quantity: 'horizonHours', t: 2027.5, value: 200, frontier: 'internal' });
    expect(ok.ok && ok.observation.frontier).toBe('internal');
    expect(validateReading({ ...base, quantity: 'aiPowerGW', t: 2027.5, value: 200, frontier: 'internal' }).ok).toBe(false);
    expect(validateReading({ ...base, quantity: 'horizonHours', t: 2027.5, value: 200, frontier: 'secret' }).ok).toBe(false);
    expect(validateReading({ ...base, quantity: 'anthropicAECI', t: 2027.5, value: 200, version: 'v1' }).ok).toBe(false);
  });
});

describe('验收 1：滞后处处为 0 时与 v1.5 逐位相同', () => {
  it('calibrate：对数似然与权重（含误差链、内部读数、收入），β 的后验为 null', () => {
    for (let m = 1; m <= MIXED.length; m++) {
      const list = MIXED.slice(0, m);
      const c = calibrate(ens, list, null, NO_RELEASE_LAG);
      const ll = v15LogLik(ens, list);
      expect(sameBits(c.logLik, ll)).toBe(true);
      expect(sameBits(c.weights, weightsFromLogLik(ll))).toBe(true);
      expect(c.releaseLag).toBeNull();
    }
    // 有已有权重（硬分组、事件）时同样
    const base = new Float64Array(ens.n).map((_, i) => (i % 3 === 0 ? 0 : 1 + (i % 7)));
    expect(sameBits(calibrate(ens, MIXED, base, NO_RELEASE_LAG).weights, weightsFromLogLik(v15LogLik(ens, MIXED), base))).toBe(true);
  });

  it('sync：每条读数的分位、剔除比例、模型读数的分位数（链首、链上第二条起、收入）', () => {
    const ctx = { modelVersion: 'v-test', modelFingerprint: 'v-test-00000000', syncedThrough: '2029-01-05', seed: SEED, releaseLag: NO_RELEASE_LAG };
    const r = runSync(ens, MIXED, null, ctx);
    expect(r.hardError).toBe(false);
    expect(r.releaseLag.informative).toBe(false);
    const chains = new Map(planObservations(MIXED, GRID_END).flatMap((p) => (p.chain ? [[p.obs, p.chain] as const] : [])));
    let chained = 0;
    for (const obs of MIXED) {
      const row = r.rows.find((x) => x.obs.id === obs.id)!;
      const earlier = MIXED.filter((o) => o.t < obs.t);
      const w = weightsFromLogLik(v15LogLik(ens, earlier));
      const pos = chains.get(obs) ?? null;
      if (pos && pos.k > 0) chained++;
      const want = obs.quantity === 'labRevenueUSDPerYear' ? v15RevenuePit(ens, obs, w) : v15Pit(ens.n, obs, (o) => v15Predict(ens, o), w, pos);
      expect(Object.is(row.pit, want.pit)).toBe(true);
      // 直接调 predictiveQuantile 也一样
      const q = predictiveQuantile(ens, obs, w, pos, NO_RELEASE_LAG);
      expect(Object.is(q.pit, want.pit)).toBe(true);
      expect(Object.is(q.droppedWeight, want.droppedWeight)).toBe(true);
      expect(q.predicted).toEqual(want.predicted);
    }
    expect(chained).toBeGreaterThanOrEqual(3);   // h2、hi 在时间跨度的链上，e2 在 ECI 的链上
  });

  it('drill：两条序列每条读数的分位、有效样本、最终权重', () => {
    const lines = simulateDrillLines(40, DRILL_SEED);
    const gridEnd = drillLinesEnd(lines);
    for (const spec of DRILL_SERIES) {
      const r = runDrillSeries(lines, spec, NO_RELEASE_LAG);
      expect(r.betaPosterior).toBeNull();
      const prepared = prepareDrillSeries(spec.records, lines.t0);
      const anchor = spec.mapping === 'eciAnchored' ? prepared.anchors[0] : null;
      const predictOf = v15DrillPredictor(lines, spec.mapping, anchor);
      const readings = prepared.readings;
      const chains = new Map(planObservations(readings, gridEnd, lines.t0).flatMap((p) => (p.chain ? [[p.obs, p.chain] as const] : [])));
      const weightsFrom = (obs: readonly Observation[]): Float64Array =>
        weightsFromLogLik(logLikelihoodsFromPlan(lines.n, planObservations(obs, gridEnd, lines.t0), predictOf).logLik);
      readings.forEach((obs, j) => {
        const earlier = readings.filter((o) => o.t < obs.t);
        const w = earlier.length ? weightsFrom(earlier) : null;
        const want = v15Pit(lines.n, obs, predictOf, w, chains.get(obs) ?? null);
        expect(Object.is(r.rows[j].pit, want.pit)).toBe(true);
        expect(Object.is(r.rows[j].droppedWeight, want.droppedWeight)).toBe(true);
        expect(r.rows[j].predicted).toEqual(want.predicted);
      });
      const finalW = weightsFrom(readings);
      let s = 0, s2 = 0;
      for (const x of finalW) { s += x; s2 += x * x; }
      expect(r.finalEss).toBeCloseTo((s * s) / s2, 9);
    }
  });
});

describe('验收 2：没有读数时', () => {
  it('权重正好等权，与 v1.5 相同；β 的后验就是先验', () => {
    const c = calibrate(ens, []);
    expect(Array.from(c.weights).every((x) => x === 1 / ens.n)).toBe(true);
    expect(sameBits(c.weights, calibrate(ens, [], null, NO_RELEASE_LAG).weights)).toBe(true);
    expect(c.releaseLag).toBeNull();
    const ctx = { modelVersion: 'v-test', modelFingerprint: 'v-test-00000000', syncedThrough: '2027-01-05', seed: SEED };
    const a = runSync(ens, [], null, ctx), b = runSync(ens, [], null, { ...ctx, releaseLag: NO_RELEASE_LAG });
    expect(a.ensembleDigest).toBe(b.ensembleDigest);
    expect(a.nextState).toEqual(b.nextState);
    expect(a.releaseLag.now).toEqual(RELEASE_LAG.weights);
    expect(a.releaseLag.informative).toBe(false);
  });

  it('只有不随 β 变的读数（算力、认知份额、收入）：与 v1.5 逐位相同', () => {
    const list = MIXED.filter((o) => ['aiPowerGW', 'cogShareInUse', 'labRevenueUSDPerYear'].includes(o.quantity));
    const c = calibrate(ens, list);
    expect(sameBits(c.logLik, v15LogLik(ens, list))).toBe(true);
    expect(c.releaseLag).toBeNull();
  });
});

describe('验收 3：方向', () => {
  const reader = frontierReader(ensembleHorizonTrack(ens), RELEASE_LAG);

  it('内部读数不随 β 变；D₀ 只加一个不随时间变的偏移，内部翻倍时间不受 D₀ 影响', () => {
    const ih = reading({ id: 'ih', quantity: 'horizonHours', t: 2028.4, value: 500, ci95: [100, 2000], frontier: 'internal' });
    const id = reading({ id: 'id', quantity: 'horizonDoublingDays', tStart: 2027.6, t: 2028.4, value: 100, ci95: [50, 200], frontier: 'internal' });
    const ie = reading({ id: 'ie', quantity: 'eciFrontier', t: 2028.4, value: 190, ci95: [186, 194], frontier: 'internal' });
    for (const o of [ih, id, ie]) {
      const x0 = predict(ens, o, { reader, beta: RELEASE_LAG.betas[0] });
      for (const beta of RELEASE_LAG.betas) expect(sameBits(predict(ens, o, { reader, beta }), x0)).toBe(true);
    }
    // 偏移 = L(T₀) − L(T₀ − D₀)，不随 t 变
    const st = predict(ens, ih), lagged = predict(ens, ih, { reader, beta: 0.35 });
    const ih2 = { ...ih, t: 2030 };
    const st2 = predict(ens, ih2), lagged2 = predict(ens, ih2, { reader, beta: 0.35 });
    const l0 = reader.stateAt(T0), lRef = reader.stateAt(T0 - RELEASE_LAG.d0Years);
    for (let i = 0; i < ens.n; i++) {
      const off = l0[i] - lRef[i];
      expect(off).toBeGreaterThanOrEqual(0);
      expect(Math.log10(lagged[i]) - Math.log10(st[i])).toBeCloseTo(off, 9);
      expect(Math.log10(lagged2[i]) - Math.log10(st2[i])).toBeCloseTo(off, 9);
    }
    const dStateless = predict(ens, id), dLag = predict(ens, id, { reader, beta: 0.7 });
    for (let i = 0; i < ens.n; i++) {
      if (Number.isFinite(dStateless[i])) expect(dLag[i] / dStateless[i]).toBeCloseTo(1, 9);
    }
    // 只有内部读数时没有随 β 变的项：β 的后验就是先验
    expect(calibrate(ens, [ih, id]).releaseLag).toBeNull();
    // 内部读数和公开读数在同一条链上：整条链随 β 变
    const pub = reading({ id: 'pub', quantity: 'horizonHours', t: 2027.8, value: 150, ci95: [50, 600] });
    expect(calibrate(ens, [pub, ih]).releaseLag).not.toBeNull();
  });

  it('公开读数：滞后为正时读到更早的状态；β 越大，公开前沿越落后', () => {
    const t = 2029;
    let prev: Float64Array | null = null;
    for (const beta of RELEASE_LAG.betas) {
      const x = reader.publicAt(t, beta);
      if (prev) for (let i = 0; i < ens.n; i++) expect(x[i]).toBeLessThanOrEqual(prev[i] + 1e-12);
      prev = x;
    }
    // 起点处公开前沿就是 H₀（增量式的锚），与滞后无关
    const l0 = reader.stateAt(T0);
    for (const beta of RELEASE_LAG.betas) expect(sameBits(reader.publicAt(T0, beta).map((x, i) => x - l0[i]), new Float64Array(ens.n))).toBe(true);
  });

  /** 加权后 AR 在 2030 年之前的概率，与加权的 AR 中位。 */
  const arStats = (w: ArrayLike<number>): { p2030: number; median: number } => {
    const ar = ens.milestones.AR.map((x) => (Number.isNaN(x) ? Infinity : x));
    let s = 0, p = 0;
    for (let i = 0; i < ens.n; i++) { s += w[i]; if (ar[i] < 2030) p += w[i]; }
    return { p2030: p / s, median: weightedQuantiles(ar, w, [0.5])[0] };
  };
  const hyp = (id: string): Observation => HYPOTHETICAL_READINGS.find((o) => o.id === id)!;
  const prior = arStats(new Float64Array(ens.n).fill(1));
  const meanBeta = (w: readonly number[]): number => w.reduce((s, x, k) => s + x * RELEASE_LAG.betas[k], 0);

  it('慢的公开读数：加滞后后 AR 推后得少', () => {
    const slow = hyp('hyp-doubling-2027-200');
    const off = arStats(calibrate(ens, [slow], null, NO_RELEASE_LAG).weights);
    const c = calibrate(ens, [slow]);
    const on = arStats(c.weights);
    expect(off.p2030).toBeLessThan(prior.p2030);          // 慢读数本身把 AR 往后推
    expect(on.p2030).toBeGreaterThan(off.p2030);          // 加滞后：推得少
    expect(on.median).toBeLessThanOrEqual(off.median);
    expect(c.releaseLag).not.toBeNull();
    expect(c.releaseLag!.posterior.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
  });

  /** β 后验的分布函数（各节点处，最后一个节点恒为 1，不比）。 */
  const betaCdf = (w: readonly number[]): number[] => w.slice(0, -1).map((_, k) => w.slice(0, k + 1).reduce((s, x) => s + x, 0));

  it('β 的后验方向：慢读数的后验随机地大于快读数的；明显放慢的一组读数把后验均值推过先验', () => {
    // 单条读数：200 天的后验在每个节点处的分布函数都不高于 50 天的（一阶随机占优）
    const slow = calibrate(ens, [hyp('hyp-doubling-2027-200')]).releaseLag!.posterior;
    const fast = calibrate(ens, [hyp('hyp-doubling-2027-50')]).releaseLag!.posterior;
    betaCdf(slow).forEach((x, k) => expect(x).toBeLessThanOrEqual(betaCdf(fast)[k]));
    expect(meanBeta(slow)).toBeGreaterThan(meanBeta(fast));
    // 一组明显放慢的公开读数（修订草案第 4 节 (b)“放慢一半”：4-15 的时间跨度、8-01 与 12-01 的 ECI，约为 2026 年公开速度的一半）
    const halfPace: Observation[] = [
      reading({ id: 'hp-h', quantity: 'horizonHours', t: 2027 + 104 / 365, value: 83.3, ci95: [46.8, 192.7] }),
      reading({ id: 'hp-e1', quantity: 'eciFrontier', t: 2027 + 212 / 365, value: 177.7, ci95: [174.3, 181.1] }),
      reading({ id: 'hp-e2', quantity: 'eciFrontier', t: 2027 + 334 / 365, value: 180.4, ci95: [177.0, 183.8] }),
    ];
    const post = calibrate(ens, halfPace).releaseLag!.posterior;
    expect(meanBeta(post)).toBeGreaterThan(meanBeta(RELEASE_LAG.weights));
    expect(post[3] + post[4]).toBeGreaterThan(RELEASE_LAG.weights[3] + RELEASE_LAG.weights[4]);
  });

  it('快的公开读数：加不加滞后基本不变（AR 在 2030 年前的概率相差不到 3 个百分点）', () => {
    const fast = hyp('hyp-doubling-2027-50');
    const off = arStats(calibrate(ens, [fast], null, NO_RELEASE_LAG).weights);
    const on = arStats(calibrate(ens, [fast]).weights);
    expect(off.p2030).toBeGreaterThan(prior.p2030);
    expect(Math.abs(on.p2030 - off.p2030)).toBeLessThan(0.03);
  });

  it('联合权重：对 β 求和得到世界线的权重，对世界线求和得到 β 的后验', () => {
    const list = MIXED.slice(0, 6);
    const c = calibrate(ens, list);
    const nw = nodeWeightsOf(c, RELEASE_LAG);
    let total = 0;
    for (let i = 0; i < ens.n; i++) {
      let s = 0;
      for (let k = 0; k < nw.length; k++) s += nw[k][i];
      expect(s).toBeCloseTo(c.weights[i], 12);
      total += s;
    }
    expect(total).toBeCloseTo(1, 12);
    nw.forEach((w, k) => expect(w.reduce((s, x) => s + x, 0)).toBeCloseTo(c.releaseLag!.posterior[k], 12));
  });

  it('同步的分位对 (世界线, β 节点) 一起加权；只有一个节点时就是单一成分', () => {
    const ctx = { modelVersion: 'v-test', modelFingerprint: 'v-test-00000000', syncedThrough: '2029-01-05', seed: SEED };
    const r = runSync(ens, MIXED, null, ctx);
    expect(r.releaseLag.informative).toBe(true);
    expect(r.releaseLag.now.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
    const chains = new Map(planObservations(MIXED, GRID_END).flatMap((p) => (p.chain ? [[p.obs, p.chain] as const] : [])));
    for (const obs of MIXED) {
      const c = calibrate(ens, MIXED.filter((o) => o.t < obs.t));
      const q = predictiveQuantile(ens, obs, c.weights, chains.get(obs) ?? null, RELEASE_LAG, nodeWeightsOf(c, RELEASE_LAG));
      expect(r.rows.find((x) => x.obs.id === obs.id)!.pit).toBe(q.pit);
    }
    // D₀ 而已（β 只有节点 0）：分位就是 β = 0 处的单一成分
    const d0 = releaseLagD0Only(RELEASE_LAG);
    const h = MIXED[0];
    const one = predictiveQuantile(ens, h, null, null, d0);
    const node = predict(ens, h, { reader: frontierReader(ensembleHorizonTrack(ens), d0), beta: 0 });
    const k = observationKernel(h);
    let f = 0, n = 0;
    for (let i = 0; i < ens.n; i++) { const z = kernelZ(k, node[i]); f += twoPieceCdf(z, node[i] < k.value, k.sdLo, k.sdHi); n++; }
    expect(one.pit).toBeCloseTo(f / n, 12);
  });

  it('回测演练：带滞后时给 β 的后验，只用 D₀ 的对照没有', () => {
    const lines = simulateDrillLines(40, DRILL_SEED);
    for (const spec of DRILL_SERIES) {
      const r = runDrillSeries(lines, spec);
      expect(r.betaPosterior).not.toBeNull();
      expect(r.betaPosterior!.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
      const d0 = runDrillSeries(lines, spec, releaseLagD0Only(RELEASE_LAG));
      expect(d0.betaPosterior!.length).toBe(1);
      expect(d0.betaPosterior![0]).toBeCloseTo(1, 12);
      for (const x of [...r.pits, ...d0.pits]) expect(x >= 0 && x <= 1).toBe(true);
    }
  });
});

// ============================================================================
// 验收 4：独立的暴力核对（D₀ > 0、β 混合）
// ============================================================================
// 照独立审查（2026-12-14）的暴力实现移进来：插值、t − D(t)、公开与内部读数、对 β 节点的 log-sum-exp、读数分位的混合都在这里另写一遍，
// 不调 ensembleHorizonTrack、frontierReader、logLikelihoodsLagged、releaseLagPosterior、pitOfComponents。每个 β 节点对整份计划的似然用
// v1.5 没动的 logLikelihoodsFromPlan（误差链、核、收入）。读数 13 条：公开与内部混在一起，有内部读数开头的链（时间跨度）、单独一条内部链
// （翻倍时间，另一个版本）、收入、非前沿的量。审查时实测的差：对数似然 ≤ 7e-12，分位 ≤ 8e-14；容差取 1e-9 和 1e-12。
describe('验收 4：独立的暴力核对', () => {
  const LL_TOL = 1e-9, PIT_TOL = 1e-12;
  const n = ens.n, gt = ens.grid.t, nG = gt.length;
  // 逐点线性插值（顺序找格点，不用二分）
  const interp = (t: number): Float64Array => {
    let g = 0;
    while (g < nG - 1 && gt[g + 1] <= t) g++;
    const frac = g === nG - 1 ? 0 : (t - gt[g]) / (gt[g + 1] - gt[g]);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = ens.series.log10HorizonH[i * nG + g];
      out[i] = frac === 0 ? a : a + (ens.series.log10HorizonH[i * nG + g + 1] - a) * frac;
    }
    return out;
  };
  const W = 13 / 52; // 早于 T₀ 按第一个季度的增速往回推
  const L0 = interp(T0), L1 = interp(T0 + W);
  const L = (x: number): Float64Array => {
    if (x >= T0) return interp(x);
    const o = new Float64Array(n);
    for (let i = 0; i < n; i++) o[i] = L0[i] + ((x - T0) * (L1[i] - L0[i])) / W;
    return o;
  };
  const D0 = RELEASE_LAG.d0Years;
  const D = (t: number, b: number): number => D0 + Math.min(RELEASE_LAG.maxExtraYears, Math.max(-RELEASE_LAG.maxCatchUpYears, b * (t - T0)));
  const Lref = L(T0 - D0);
  const pubH = (t: number, b: number): Float64Array => L(t - D(t, b)).map((x, i) => L0[i] + x - Lref[i]);
  const intH = (t: number): Float64Array => L(t).map((x, i) => L0[i] + x - Lref[i]);
  const myPredict = (o: Observation, b: number): Float64Array => {
    if (!['horizonHours', 'horizonDoublingDays', 'eciFrontier'].includes(o.quantity)) return predict(ens, o);
    const h = (t: number): Float64Array => (o.frontier === 'internal' ? intH(t) : pubH(t, b));
    if (o.quantity === 'horizonHours') return h(o.t).map((x) => 10 ** x);
    if (o.quantity === 'horizonDoublingDays') {
      const a = h(o.tStart!), c = h(o.t);
      return a.map((x, i) => doublingDaysFromLog10(x, c[i], o.t - o.tStart!));
    }
    return h(o.t).map((x, i) => ECI_FRONTIER_START + (ECI_POINTS_PER_DOUBLING / Math.log10(2)) * (x - L0[i]));
  };
  const R: Observation[] = [
    reading({ id: 'hi0', quantity: 'horizonHours', t: 2027.05, value: 80, ci95: [30, 2000], frontier: 'internal' }),
    reading({ id: 'h1', quantity: 'horizonHours', t: 2027.1, value: 90, ci95: [30, 3000] }),
    reading({ id: 'e1', quantity: 'eciFrontier', t: 2027.4, value: 178, sd: 3 }),
    reading({ id: 'r1', quantity: 'labRevenueUSDPerYear', t: 2027.5, value: LAB_REVENUE_START_USD * 1.5, ci95: [LAB_REVENUE_START_USD * 1.1, LAB_REVENUE_START_USD * 2] }),
    reading({ id: 'h2', quantity: 'horizonHours', t: 2027.6, value: 150, ci95: [50, 4000] }),
    reading({ id: 'd1', quantity: 'horizonDoublingDays', tStart: 2027.0, t: 2027.8, value: 120, ci95: [60, 240] }),
    reading({ id: 'di1', quantity: 'horizonDoublingDays', tStart: 2027.2, t: 2027.85, value: 90, ci95: [50, 200], frontier: 'internal', version: 'int' }),
    reading({ id: 'e2', quantity: 'eciFrontier', t: 2027.9, value: 184, ci95: [180, 189] }),
    reading({ id: 'p1', quantity: 'aiPowerGW', t: 2028, value: 55, ci95: [30, 90] }),
    reading({ id: 'di2', quantity: 'horizonDoublingDays', tStart: 2027.5, t: 2028.05, value: 95, ci95: [50, 200], frontier: 'internal', version: 'int' }),
    reading({ id: 'hi', quantity: 'horizonHours', t: 2028.1, value: 600, ci95: [200, 2000], frontier: 'internal' }),
    reading({ id: 'c1', quantity: 'cogShareInUse', t: 2028.5, value: 0.04, ci95: [0.03, 0.06] }),
    reading({ id: 'h3', quantity: 'horizonHours', t: 2029.5, value: 900, ci95: [300, 5000] }),
  ];
  /** 每个 β 节点对整份计划的对数似然（每条世界线一个）。 */
  const bruteLL = (list: Observation[]): Float64Array[] => {
    const plan = planObservations(list, GRID_END);
    return RELEASE_LAG.betas.map((b) => {
      const cache = new Map<Observation, Float64Array>();
      const pred = (o: Observation): Float64Array => { let v = cache.get(o); if (!v) { v = myPredict(o, b); cache.set(o, v); } return v; };
      return logLikelihoodsFromPlan(n, plan, pred, (o) => labRevenueDriftLogLik(ens, o)).logLik;
    });
  };
  /** log Σ_k w_k exp(L_k)，逐条世界线。 */
  const lse = (Lk: Float64Array[]): Float64Array => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let m = -Infinity;
      for (const l of Lk) m = Math.max(m, l[i]);
      if (m === -Infinity) { out[i] = -Infinity; continue; }
      let s = 0;
      Lk.forEach((l, k) => { s += RELEASE_LAG.weights[k] * Math.exp(l[i] - m); });
      out[i] = m + Math.log(s);
    }
    return out;
  };

  it('设定确实有滞后，读数确实混了公开与内部、有误差链', () => {
    expect(releaseLagIsZero(RELEASE_LAG)).toBe(false);
    expect(D0).toBeGreaterThan(0);
    const plan = planObservations(R, GRID_END);
    expect(plan.every((p) => p.use !== 'skip')).toBe(true);
    const chains = new Set(plan.flatMap((p) => (p.chain ? [p.chain.chain] : [])));
    expect(chains.size).toBeGreaterThanOrEqual(3);
    const hChain = plan.find((p) => p.obs.id === 'h1')!.chain!.chain;
    expect(hChain.members[0].id).toBe('hi0'); // 内部读数开头的链
    const dChain = plan.find((p) => p.obs.id === 'di1')!.chain!.chain;
    expect(dChain.members.every((o) => o.frontier === 'internal')).toBe(true); // 单独的内部链
  });

  it('对数似然：每一段前缀都与暴力实现相同（容差 1e-9）', () => {
    let maxd = 0;
    for (let m = 1; m <= R.length; m++) {
      const list = R.slice(0, m);
      const c = calibrate(ens, list);
      const ref = lse(bruteLL(list));
      for (let i = 0; i < n; i++) {
        if (ref[i] === -Infinity || c.logLik[i] === -Infinity) { expect(c.logLik[i]).toBe(ref[i]); continue; }
        maxd = Math.max(maxd, Math.abs(ref[i] - c.logLik[i]));
      }
    }
    expect(maxd).toBeLessThan(LL_TOL);
  });

  it('β 的后验与暴力实现相同（容差 1e-12）', () => {
    const Lk = bruteLL(R);
    let m = -Infinity;
    for (const l of Lk) for (const x of l) m = Math.max(m, x);
    const mass = Lk.map((l, k) => RELEASE_LAG.weights[k] * l.reduce((s, x) => s + Math.exp(x - m), 0));
    const total = mass.reduce((s, x) => s + x, 0);
    const c = calibrate(ens, R);
    expect(c.releaseLag).not.toBeNull();
    mass.forEach((x, k) => expect(Math.abs(c.releaseLag!.posterior[k] - x / total)).toBeLessThan(PIT_TOL));
  });

  it('同步的读数分位：联合权重加每个节点自己的链上条件，与暴力实现相同（容差 1e-12）', () => {
    const ctx = { modelVersion: 'v-test', modelFingerprint: 'v-test-00000000', syncedThrough: '2030-01-05', seed: SEED };
    const r = runSync(ens, R, null, ctx);
    const chainOf = new Map(planObservations(R, GRID_END).flatMap((p) => (p.chain ? [[p.obs, p.chain] as const] : [])));
    let maxPit = 0, checked = 0;
    for (const obs of R) {
      if (obs.quantity === 'labRevenueUSDPerYear') continue;
      const earlier = R.filter((o) => o.t < obs.t);
      const Lk = earlier.length ? bruteLL(earlier) : RELEASE_LAG.betas.map(() => new Float64Array(n));
      let m = -Infinity;
      for (const l of Lk) for (const x of l) m = Math.max(m, x);
      const k0 = observationKernel(obs);
      const pos = chainOf.get(obs) ?? null;
      let fs = 0, ws = 0;
      RELEASE_LAG.betas.forEach((b, k) => {
        const pred = myPredict(obs, b);
        let mu: Float64Array | null = null, s = 0;
        if (pos && pos.k > 0) {
          const z = pos.chain.members.slice(0, pos.k).map((o) => { const ko = observationKernel(o); return myPredict(o, b).map((x) => kernelZ(ko, x)); });
          const cp = chainPredictions(pos.chain, z, pos.k, n);
          mu = cp.mu[pos.k]; s = Math.sqrt(cp.s2[pos.k]);
        }
        for (let i = 0; i < n; i++) {
          const w = RELEASE_LAG.weights[k] * Math.exp(Lk[k][i] - m);
          if (!(w > 0)) continue;
          const x = pred[i];
          if (!Number.isFinite(x) || (k0.log && !(x > 0))) continue;
          const z = kernelZ(k0, x);
          const F = mu
            ? (Number.isFinite(mu[i]) ? twoPieceCondCdf(z, x < k0.value, k0.sdLo, k0.sdHi, mu[i], s) : NaN)
            : twoPieceCdf(z, x < k0.value, k0.sdLo, k0.sdHi);
          if (F !== F) continue;
          fs += w * F; ws += w;
        }
      });
      const row = r.rows.find((x) => x.obs.id === obs.id)!;
      expect(row.pit).not.toBeNull();
      maxPit = Math.max(maxPit, Math.abs((row.pit as number) - fs / ws));
      checked++;
    }
    expect(checked).toBe(R.length - 1);
    expect(maxPit).toBeLessThan(PIT_TOL);
  });
});

describe('同一信息按前沿分开（v1.5.1）', () => {
  it('同一观测量、同一版本、同一天的一条内部和一条公开读数都进似然；同一前沿的第二条才算同一信息', () => {
    const pub = reading({ id: 'pub', quantity: 'horizonHours', t: 2027.5, value: 120, ci95: [40, 3000] });
    const int = reading({ id: 'int', quantity: 'horizonHours', t: 2027.5, value: 200, ci95: [60, 4000], frontier: 'internal' });
    const pub2 = reading({ id: 'pub2', quantity: 'horizonHours', t: 2027.5, value: 130, ci95: [40, 3000], frontier: 'public' });
    const int2 = reading({ id: 'int2', quantity: 'horizonHours', t: 2027.5, value: 210, ci95: [60, 4000], frontier: 'internal' });
    const plan = planObservations([pub, int, pub2, int2], GRID_END);
    const by = (id: string) => plan.find((p) => p.obs.id === id)!;
    expect(by('pub').use).toBe('kernel');
    expect(by('int').use).toBe('kernel');
    // 不写 frontier 就是公开：与写了 public 的同一天读数是同一信息
    expect(by('pub2').use).toBe('skip');
    expect(by('pub2').reason).toContain('与 pub 是同一信息');
    expect(by('int2').use).toBe('skip');
    expect(by('int2').reason).toContain('与 int 是同一信息');
    // 留下的两条在同一条链上，相隔 0
    const chain = by('pub').chain!.chain;
    expect(by('int').chain!.chain).toBe(chain);
    expect(chain.members.map((o) => o.id)).toEqual(['pub', 'int']);
    expect(chain.r[1]).toBe(1);
    // 似然里两条都算：比只有公开那条的多一项
    const both = calibrate(ens, [pub, int]), only = calibrate(ens, [pub]);
    expect(both.used).toEqual(['pub', 'int']);
    expect(sameBits(both.logLik, only.logLik)).toBe(false);
  });

  it('没写 frontier 的读数（现有读数都是）判同与 v1.5 一样', () => {
    const a = reading({ id: 'a', quantity: 'horizonHours', t: 2027.5, value: 120, ci95: [40, 3000] });
    const b = reading({ id: 'b', quantity: 'horizonHours', t: 2027.5, value: 130, ci95: [40, 3000] });
    const c = reading({ id: 'c', quantity: 'horizonHours', t: 2027.8, value: 150, ci95: [40, 3000] });
    const plan = planObservations([b, a, c], GRID_END);
    expect(plan.map((p) => p.use)).toEqual(['kernel', 'skip', 'kernel']);
    expect(plan[0].chain!.chain.members.map((o) => o.id)).toEqual(['b', 'c']);
  });
});
