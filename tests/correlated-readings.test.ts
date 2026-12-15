// 读数的相关误差（calibrate.ts 文件头“多条读数”；PLAN.md「上线前的验收」第 1 项：同一信息重复录入，后验不比只录一条更窄）。
// 误差链：同一观测量、同一口径版本的现实读数，标准化残差 z = √(1 − f)·a + √f·b，a 按 t 是 AR(1)（r = exp(−Δt/τ)），b 各条独立
// （observations.ts 的 READING_ERROR_CORRELATION）。
// 这里查的是误差链本身：模型读数取世界线状态（predict 不加发布滞后），似然、权重和分位都显式用 NO_RELEASE_LAG（v1.5 的观测模型）。
// 发布滞后与误差链合在一起的情形见 tests/release-lag.test.ts。
import { describe, expect, it } from 'vitest';
import {
  calibrate, chainLogLik, chainPredictions, DISTRIBUTION_BY_QUANTITY, kernelZ, labRevenueDriftLogLik, logLikelihoods, NO_RELEASE_LAG,
  observationKernel, observationLogLik, planObservations, predict, weightsFromLogLik, Z975, type ErrorChain, type Observation,
} from '../src/forecast/calibrate';
import { runEnsemble } from '../src/forecast/ensemble';
import { effectiveSampleSize, weightedQuantiles } from '../src/forecast/stats';
import { milestoneQuantiles } from '../src/forecast/summary';
import { normCdf, predictiveQuantile, runSync, twoPieceCdf, twoPieceCondCdf } from '../src/forecast/sync';
import { AL4_ANCHOR, ANCHORS, HYPOTHETICAL_READINGS, OBSERVATION_QUANTITIES, READING_ERROR_CORRELATION } from '../src/data/observations';
import { T_END } from '../src/data/priors';
import { createRng, gauss } from '../src/sim/rng';

const N = 500, SEED = 20270101;
const ens = runEnsemble(N, SEED, { tEnd: T_END });
const GRID_END = ens.grid.t[ens.grid.t.length - 1];
const DAY = 1 / 365;
const SPEC_H = READING_ERROR_CORRELATION.horizonHours as { tauYears: number; f: number };
const TAU_H = SPEC_H.tauYears, F_H = SPEC_H.f;

const reading = (o: Partial<Observation> & Pick<Observation, 'id' | 'quantity' | 't' | 'value'>): Observation => ({
  distribution: DISTRIBUTION_BY_QUANTITY[o.quantity], role: 'reading', label: '测试读数', source: '测试', asOf: '2027-03', ...o,
});

/** 各条独立相加（原来的 logLikelihoods）：数组顺序，收入走带漂移的核，其余走两段式核。 */
function independentSum(list: readonly Observation[]): Float64Array {
  const out = new Float64Array(ens.n);
  for (const o of list) {
    const ll = o.quantity === 'labRevenueUSDPerYear' ? labRevenueDriftLogLik(ens, o) : observationLogLik(predict(ens, o), o);
    for (let i = 0; i < ens.n; i++) out[i] += ll[i];
  }
  return out;
}
const sameBits = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};
const probe = (quantity: Observation['quantity'], t: number): Observation => reading({ id: 'probe', quantity, t, value: 1, logSd: 1, sd: 1 });
/** 先验下这个量在 t 的模型读数中位（等权）。 */
const priorMedian = (quantity: Observation['quantity'], t: number): number => weightedQuantiles(predict(ens, probe(quantity, t)), null, [0.5])[0];

/** 一组权重的有效样本量，与这个量在 t 的模型读数的 p10–p90 宽度（误差空间：对数正态取 log10，正态取原值）。 */
function spread(w: ArrayLike<number>, quantity: Observation['quantity'], t: number): { ess: number; width: number } {
  const x = predict(ens, probe(quantity, t));
  const g = DISTRIBUTION_BY_QUANTITY[quantity] === 'lognormal' ? x.map(Math.log10) : x;
  const q = weightedQuantiles(g, w, [0.1, 0.9]);
  return { ess: effectiveSampleSize(w), width: q[1] - q[0] };
}
const totalVariation = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / 2;
};

/** 误差链的模型协方差（与 calibrate.ts 的卡尔曼滤波独立写一遍）：C_jk = (1 − f)·exp(−|t_j − t_k|/τ) + f·[j = k]。 */
const chainCov = (ts: readonly number[], tau: number, f: number): number[][] =>
  ts.map((tj, j) => ts.map((tk, k) => (1 - f) * Math.exp(-Math.abs(tj - tk) / tau) + (j === k ? f : 0)));
/** 解 A·x = b（高斯消元，选主元；A 小而正定）。 */
function solve(A: readonly number[][], b: readonly number[]): number[] {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const m = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= m * M[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}
/** 多元正态的条件分布：给定前 k 个分量 z[0..k−1]，第 k 个的均值与方差（直接用协方差矩阵算）。 */
function denseConditional(C: readonly number[][], z: readonly number[], k: number): { mu: number; s2: number } {
  if (k === 0) return { mu: 0, s2: C[0][0] };
  const P = C.slice(0, k).map((row) => row.slice(0, k)), c = C[k].slice(0, k);
  const a = solve(P, c);
  return { mu: a.reduce((s, ai, j) => s + ai * z[j], 0), s2: C[k][k] - a.reduce((s, ai, j) => s + ai * c[j], 0) };
}

/** 每个观测量各一条（不同的链）。 */
const ONE_EACH: Observation[] = [
  reading({ id: 'h', quantity: 'horizonHours', t: 2027.75, value: 200, ci95: [70, 9000] }),
  reading({ id: 'eci', quantity: 'eciFrontier', t: 2027.6, value: 180, sd: 3 }),
  reading({ id: 'pw', quantity: 'aiPowerGW', t: 2028, value: 50, ci95: [28, 85] }),
  reading({ id: 'al4', quantity: 'anthropicAL4Share', t: 2027.8, value: 0.45, logitSd: 0.5, version: AL4_ANCHOR.version }),
  reading({ id: 'cog', quantity: 'cogShareInUse', t: 2028, value: 0.03, sd: 0.005 }),
  reading({ id: 'sp', quantity: 'researchSpeedup', t: 2028, value: 2.5, ci95: [1.8, 4] }),
  reading({ id: 'rob', quantity: 'robotShipmentsPerYear', t: 2028, value: 1.5e5, logSd: 0.5 }),
  reading({ id: 'dbl', quantity: 'horizonDoublingDays', tStart: 2027, t: 2028, value: 110, ci95: [63, 150] }),
  reading({ id: 'rev', quantity: 'labRevenueUSDPerYear', t: 2027.7, value: 260e9, ci95: [230e9, 300e9] }),
];

describe('误差相关的设定', () => {
  it('收入以外每个观测量都有正的 τ、0 到 1 之间的 f 和各自的理由；收入为 null（只用最新一条）', () => {
    for (const q of OBSERVATION_QUANTITIES) {
      const spec = READING_ERROR_CORRELATION[q];
      if (q === 'labRevenueUSDPerYear') { expect(spec).toBeNull(); continue; }
      expect(spec).not.toBeNull();
      expect(spec!.tauYears).toBeGreaterThan(0);
      expect(Number.isFinite(spec!.tauYears)).toBe(true);
      expect(spec!.f).toBeGreaterThan(0);
      expect(spec!.f).toBeLessThan(1);
      expect(spec!.tauNote.length).toBeGreaterThan(10);
      expect(spec!.fNote.length).toBeGreaterThan(10);
    }
  });
});

describe('逐位不变：单条读数、不同链的读数', () => {
  it('每个观测量单独一条：对数似然与原来逐位相同', () => {
    for (const o of ONE_EACH) expect(sameBits(logLikelihoods(ens, [o], NO_RELEASE_LAG).logLik, independentSum([o]))).toBe(true);
  });

  it('各在不同的链上（含换了版本的同一观测量、假设读数、起点锚）：与各条独立相加逐位相同', () => {
    const hOtherVersion = reading({ id: 'h-th2', quantity: 'horizonHours', t: 2027.75 + 3 * DAY, value: 200, ci95: [70, 9000], version: 'TH2（测试）' });
    const hyp = HYPOTHETICAL_READINGS[0];   // 假设读数不进链（与 dbl 同一观测量）
    const anchor = ANCHORS[0];
    const all = [anchor, ...ONE_EACH, hOtherVersion, hyp];
    const r = logLikelihoods(ens, all, NO_RELEASE_LAG);
    const usedList = [...ONE_EACH, hOtherVersion, hyp];
    expect(r.used).toEqual(usedList.map((o) => o.id));
    expect(r.skipped.map((s) => s.id)).toEqual([anchor.id]);
    expect(planObservations(all, GRID_END).every((p) => p.chain === null)).toBe(true);
    expect(sameBits(r.logLik, independentSum(usedList))).toBe(true);
  });

  it('对照：同一条链上的两条确实不等于独立相加', () => {
    const a = ONE_EACH[0], b = reading({ ...a, id: 'h2', t: a.t + 0.25 });
    expect(sameBits(logLikelihoods(ens, [a, b], NO_RELEASE_LAG).logLik, independentSum([a, b]))).toBe(false);
  });
});

describe('同一信息', () => {
  const H = reading({ id: 'h-2028', quantity: 'horizonHours', t: 2028, value: 500, ci95: [160, 33000] });
  const DUP = { ...H, id: 'h-2028-dup' };

  it('同一观测量、时刻、读数、区间重复录入：权重与只录一条逐位相同（PLAN「上线前的验收」第 1 项）', () => {
    const one = calibrate(ens, [H], null, NO_RELEASE_LAG), two = calibrate(ens, [H, DUP], null, NO_RELEASE_LAG);
    expect(sameBits(two.weights, one.weights)).toBe(true);
    expect(sameBits(two.logLik, one.logLik)).toBe(true);
    expect(two.ess).toBe(one.ess);
    expect(two.used).toEqual([H.id]);
    expect(two.skipped).toHaveLength(1);
    expect(two.skipped[0].id).toBe(DUP.id);
    expect(two.skipped[0].reason).toContain(H.id);
    expect(two.skipped[0].reason).toContain('同一信息');
  });

  it('留数组里靠前的一条；同一时刻读数不同也算同一信息', () => {
    expect(calibrate(ens, [DUP, H], null, NO_RELEASE_LAG).used).toEqual([DUP.id]);
    const other = reading({ ...H, id: 'h-2028-other', value: 900, ci95: [300, 60000] });
    const r = calibrate(ens, [H, other], null, NO_RELEASE_LAG);
    expect(r.used).toEqual([H.id]);
    expect(sameBits(r.weights, calibrate(ens, [H], null, NO_RELEASE_LAG).weights)).toBe(true);
  });
});

describe('相隔几天的近乎重复的读数', () => {
  const t1 = 2028, t2 = t1 + 3 * DAY;
  const VH = priorMedian('horizonHours', t1), VE = priorMedian('eciFrontier', t1);
  /** [说明, 观测量, 读数（先验中位）, 区间] */
  const cases: [string, Observation['quantity'], number, Partial<Observation>][] = [
    ['METR 那种不对称区间（40 h 的 13–2,645 h 按比例）', 'horizonHours', VH, { ci95: [VH * 13 / 40, VH * 2645 / 40] }],
    ['对称、较窄（对数标准差 0.3）', 'horizonHours', VH, { logSd: 0.3 }],
    ['ECI 那种区间（Epoch 的 ±3.5 分）', 'eciFrontier', VE, { ci95: [VE - 3.5, VE + 3.5] }],
  ];
  const pairOf = (quantity: Observation['quantity'], v: number, unc: Partial<Observation>): [Observation, Observation] => [
    reading({ id: 'n1', quantity, t: t1, value: v, ...unc }), reading({ id: 'n2', quantity, t: t2, value: v, ...unc }),
  ];

  for (const [label, quantity, v, unc] of cases) {
    it(`后验在“只录一条”与“当成独立的两条”之间（有效样本量、模型读数的 p10–p90 宽度）：${label}`, () => {
      const [o1, o2] = pairOf(quantity, v, unc);
      const pairCal = calibrate(ens, [o1, o2], null, NO_RELEASE_LAG);
      expect(pairCal.used).toEqual(['n1', 'n2']);
      const one = spread(calibrate(ens, [o1], null, NO_RELEASE_LAG).weights, quantity, t1);
      const pair = spread(pairCal.weights, quantity, t1);
      const indep = spread(weightsFromLogLik(independentSum([o1, o2])), quantity, t1);
      expect(pair.ess).toBeLessThanOrEqual(one.ess);
      expect(pair.ess).toBeGreaterThan(indep.ess);
      expect(pair.width).toBeLessThanOrEqual(one.width);
      expect(pair.width).toBeGreaterThan(indep.width);
    });
  }

  /**
   * 假的增长信息：相隔几天、读数相同的两条，它们的差不该被读成“这几天没涨”而压低快速增长的世界线。比较近乎重复的两条与只录一条时
   * AR 里程碑的中位和 kappa（每量级有效算力带来的时间跨度量级）的中位。容差在写这个测试之前定下：AR 中位最多移 0.1 年（约 5 周），
   * kappa 中位最多移 0.02（先验标准差约 0.12 的六分之一）。读数放在先验中位上，第二条带来的正当信息（约 f/(2 − f) 条读数，
   * 落在同一个值上）几乎不移动中位，所以超出容差就是假的增长信息。
   */
  const SLOPE_TOL_AR_YEARS = 0.1, SLOPE_TOL_KAPPA = 0.02;
  const slopeCases = cases.filter(([label]) => !label.startsWith('METR'));
  for (const [label, quantity, v, unc] of slopeCases) {
    it(`没有假的增长信息（AR 中位、kappa 中位）：${label}`, () => {
      const [o1, o2] = pairOf(quantity, v, unc);
      const wOne = calibrate(ens, [o1], null, NO_RELEASE_LAG).weights, wPair = calibrate(ens, [o1, o2], null, NO_RELEASE_LAG).weights;
      const arOne = milestoneQuantiles(ens, 'AR', wOne, [0.5])[0], arPair = milestoneQuantiles(ens, 'AR', wPair, [0.5])[0];
      const kOne = weightedQuantiles(ens.params.kappa, wOne, [0.5])[0], kPair = weightedQuantiles(ens.params.kappa, wPair, [0.5])[0];
      expect(Number.isFinite(arOne) && Number.isFinite(arPair)).toBe(true);
      expect(Math.abs(arPair - arOne)).toBeLessThanOrEqual(SLOPE_TOL_AR_YEARS);
      expect(Math.abs(kPair - kOne)).toBeLessThanOrEqual(SLOPE_TOL_KAPPA);
    });
  }
});

describe('相隔很远', () => {
  it('Δt = 8τ：链上的权重与独立相加几乎相同', () => {
    const t1 = 2027.5, t2 = t1 + 8 * TAU_H;
    const a = reading({ id: 'f1', quantity: 'horizonHours', t: t1, value: priorMedian('horizonHours', t1), logSd: 0.5 });
    const b = reading({ id: 'f2', quantity: 'horizonHours', t: t2, value: priorMedian('horizonHours', t2), logSd: 0.5 });
    const pos = planObservations([a, b], GRID_END)[1].chain!;
    expect(pos.k).toBe(1);
    expect(pos.chain.members).toEqual([a, b]);
    expect(pos.chain.r[1]).toBeCloseTo(Math.exp(-8), 15);
    expect(pos.chain.f).toBe(F_H);   // 两条误差的相关系数 (1 − f)·e^{−8}
    const chained = calibrate(ens, [a, b], null, NO_RELEASE_LAG).weights, indep = weightsFromLogLik(independentSum([a, b]));
    expect(totalVariation(chained, indep)).toBeLessThan(0.005);
    expect(Math.abs(effectiveSampleSize(chained) / effectiveSampleSize(indep) - 1)).toBeLessThan(0.01);
    // 对照：同样两条挪到相隔 3 天，链上与独立差得多
    const b3 = reading({ ...b, t: t1 + 3 * DAY, value: a.value });
    expect(totalVariation(calibrate(ens, [a, b3], null, NO_RELEASE_LAG).weights, weightsFromLogLik(independentSum([a, b3])))).toBeGreaterThan(0.05);
  });
});

describe('口径版本', () => {
  const v1 = reading({ id: 'v1', quantity: 'horizonHours', t: 2028, value: 500, logSd: 0.3, version: 'TH2（测试）' });
  const v2 = reading({ id: 'v2', quantity: 'horizonHours', t: 2028 + 3 * DAY, value: 500, logSd: 0.3, version: 'TH3（测试）' });

  it('版本换了，链重新开始：与独立相加逐位相同', () => {
    expect(sameBits(logLikelihoods(ens, [v1, v2], NO_RELEASE_LAG).logLik, independentSum([v1, v2]))).toBe(true);
    const sameVersion = { ...v2, version: v1.version };
    expect(sameBits(logLikelihoods(ens, [v1, sameVersion], NO_RELEASE_LAG).logLik, independentSum([v1, sameVersion]))).toBe(false);
  });

  it('新版本的下一条接在新版本的链上；不写版本是默认链', () => {
    const v2b = reading({ ...v2, id: 'v2b', t: v2.t + 0.25 });
    const plain = reading({ id: 'plain', quantity: 'horizonHours', t: 2028.5, value: 800, logSd: 0.3 });
    const plan = planObservations([v1, v2, v2b, plain], GRID_END);
    expect(plan.map((p) => (p.chain && p.chain.k > 0 ? p.chain.chain.members[p.chain.k - 1].id : null))).toEqual([null, null, 'v2', null]);
    expect(plan.map((p) => p.chain?.k ?? null)).toEqual([null, 0, 1, null]);
    expect(plan[2].chain!.chain.r[1]).toBeCloseTo(Math.exp(-0.25 / TAU_H), 12);
  });
});

describe('数值', () => {
  it('链上的项：残差不合法时为 −∞，不出 NaN；极窄的读数也不出 NaN', () => {
    expect(chainLogLik(NaN, 1, 0.75)).toBe(-Infinity);
    expect(chainLogLik(1, NaN, 0.75)).toBe(-Infinity);
    expect(chainLogLik(1, 1, 0.75) === 0).toBe(true);
    expect(chainLogLik(2, 1, 0.75)).toBeCloseTo(-0.5 / 0.75, 15);
    const a = reading({ id: 't1', quantity: 'horizonHours', t: 2028, value: 500, logSd: 1e-160 });
    const b = reading({ id: 't2', quantity: 'horizonHours', t: 2028.25, value: 900, logSd: 1e-160 });
    const ll = logLikelihoods(ens, [a, b], NO_RELEASE_LAG).logLik;
    expect(Array.from(ll).some((x) => Number.isNaN(x))).toBe(false);
  });

  it('卡尔曼滤波的一步预测与直接用协方差矩阵算的条件分布相同；f = 0 时就是纯 AR(1)', () => {
    const ts = [2027.6, 2027.62, 2027.9, 2028.6, 2029.1], zs = [0.8, -0.3, 1.7, -1.2, 0.4];
    for (const [tau, f] of [[TAU_H, F_H], [3, 0.5], [1, 0.05], [2, 0.9]]) {
      const chain: ErrorChain = {
        members: [], f,
        r: [0, ...ts.slice(1).map((t, k) => Math.exp(-(t - ts[k]) / tau))],
        oneMinusR2: [1, ...ts.slice(1).map((t, k) => -Math.expm1((-2 * (t - ts[k])) / tau))],
      };
      const { mu, s2 } = chainPredictions(chain, zs.map((z) => [z]), ts.length - 1, 1);
      const C = chainCov(ts, tau, f);
      for (let k = 0; k < ts.length; k++) {
        const d = denseConditional(C, zs, k);
        expect(mu[k][0]).toBeCloseTo(d.mu, 12);
        expect(s2[k]).toBeCloseTo(d.s2, 12);
      }
    }
    const pure: ErrorChain = { members: [], f: 0, r: [0, 0.6, 0.9], oneMinusR2: [1, 0.64, 0.19] };
    const p = chainPredictions(pure, [[1.5], [-0.5]], 2, 1);
    expect(p.mu[1][0]).toBeCloseTo(0.6 * 1.5, 14);
    expect(p.s2[1]).toBeCloseTo(0.64, 14);
    expect(p.mu[2][0]).toBeCloseTo(0.9 * -0.5, 14);
    expect(p.s2[2]).toBeCloseTo(0.19, 14);
  });

  it('链上的对数似然之和 = −½·zᵀC⁻¹z（精确的联合似然，省略的常数对所有世界线相同）', () => {
    const obs = [
      reading({ id: 'e1', quantity: 'horizonHours', t: 2027.6, value: 120, ci95: [40, 2500] }),
      reading({ id: 'e2', quantity: 'horizonHours', t: 2027.65, value: 150, ci95: [50, 3000] }),
      reading({ id: 'e3', quantity: 'horizonHours', t: 2028.1, value: 600, ci95: [200, 9000] }),
    ];
    const ll = logLikelihoods(ens, obs, NO_RELEASE_LAG).logLik;
    const C = chainCov(obs.map((o) => o.t), TAU_H, F_H);
    const z = obs.map((o) => { const k = observationKernel(o), x = predict(ens, o); return Array.from(x, (xi) => kernelZ(k, xi)); });
    let checked = 0;
    for (let i = 0; i < N; i++) {
      const zi = z.map((col) => col[i]);
      if (!zi.every(Number.isFinite)) { expect(ll[i]).toBe(-Infinity); continue; }
      const ci = solve(C, zi), q = zi.reduce((s, zk, k) => s + zk * ci[k], 0);
      expect(ll[i]).toBeCloseTo(-0.5 * q, 9);
      checked++;
    }
    expect(checked).toBeGreaterThan(N / 2);
  });

  it('条件分布函数：μ = 0、s = 1 时就是两段式分布函数；两侧相同时是 Φ((μ − z)/s)', () => {
    for (const z of [-3, -1, -0.2, 0, 0.3, 1.5, 4]) {
      for (const [lo, hi] of [[0.3, 0.9], [0.9, 0.3], [0.5, 0.5]]) {
        const below = z < 0;
        expect(twoPieceCondCdf(z, below, lo, hi, 0, 1)).toBeCloseTo(twoPieceCdf(z, below, lo, hi), 14);
      }
      expect(twoPieceCondCdf(z, z < 0, 0.4, 0.4, 0.7, 0.6)).toBeCloseTo(normCdf((0.7 - z) / 0.6), 14);
    }
  });
});

describe('读数的预测分位（PIT）', () => {
  const H1 = reading({ id: 'p1', quantity: 'horizonHours', t: 2027.5, value: 150, ci95: [60, 600] });
  const H2 = reading({ id: 'p2', quantity: 'horizonHours', t: 2027.95, value: 400, ci95: [150, 1500] });
  const CTX = { modelVersion: 'v-test', modelFingerprint: 'v-test-00000000', syncedThrough: '2027-01-05', seed: SEED, releaseLag: NO_RELEASE_LAG };

  it('链首的分位与原来逐位相同；第二条以链上更早的读数为条件', () => {
    const r = runSync(ens, [H1, H2], null, CTX);
    expect(r.hardError).toBe(false);
    const [row1, row2] = r.rows;
    const plan = planObservations([H1, H2], GRID_END);
    const w0 = calibrate(ens, [], null, NO_RELEASE_LAG).weights;
    expect(row1.chain).toBeNull();
    expect(Object.is(row1.pit, predictiveQuantile(ens, H1, w0, null, NO_RELEASE_LAG).pit)).toBe(true);
    expect(Object.is(predictiveQuantile(ens, H1, w0, plan[0].chain, NO_RELEASE_LAG).pit, predictiveQuantile(ens, H1, w0, null, NO_RELEASE_LAG).pit)).toBe(true);
    const pos = plan[1].chain!;
    expect(row2.chain).toEqual({ earlier: 1, prevId: H1.id, r: (1 - pos.chain.f) * pos.chain.r[1] });
    const w = calibrate(ens, [H1], null, NO_RELEASE_LAG).weights;
    expect(Object.is(row2.pit, predictiveQuantile(ens, H2, w, pos, NO_RELEASE_LAG).pit)).toBe(true);
    expect(row2.pit).not.toBe(predictiveQuantile(ens, H2, w, null, NO_RELEASE_LAG).pit);
  });

  it('同一信息被跳过的读数：分位为 null，写明原因', () => {
    const dup = { ...H1, id: 'p1-dup' };
    const r = runSync(ens, [H1, dup], null, CTX);
    const row = r.rows.find((x) => x.obs.id === dup.id)!;
    expect(row.skipped).toBe(true);
    expect(row.pit).toBeNull();
    expect(row.pitNote).toContain('同一信息');
    expect(r.notInLikelihood.map((s) => s.id)).toEqual([dup.id]);
  });

  /**
   * 合成读数：随机挑一条世界线，在它的模型读数周围按误差链的模型（AR(1) + 独立的一份）抽一串读数，用这条世界线自己的权重算分位。
   * 以链上更早的读数为条件时，分位均匀、相邻两条的分位互相独立；去掉条件（当成独立）时相邻两条明显相关，联合直方图不过。
   * 界在写测试之前定下：十分位直方图 χ²（9 个自由度）< 30（超过的概率约 0.0004）；相邻两条分位的 3×3 联合直方图 χ²
   * （8 个自由度）< 30（约 0.0002）；去掉条件时联合直方图 χ² > 100。
   */
  const TS = [2027.5, 2027.75, 2028, 2028.25], M = 300;
  const probes = TS.map((t) => predict(ens, probe('horizonHours', t)));
  function check(drawPath: (rng: ReturnType<typeof createRng>) => { zeta: number[]; sLo: number; sHi: number }, seed: number): void {
    const rng = createRng(seed);
    const condPits: number[] = [], pairsCond: [number, number][] = [], pairsFree: [number, number][] = [];
    for (let c = 0; c < M; c++) {
      const i = Math.floor(rng.next() * N);
      const w = new Float64Array(N); w[i] = 1;
      const { zeta, sLo, sHi } = drawPath(rng);
      // ζ = (ln 读数 − ln 模型)/σ_侧：ζ > 0（模型低于读数）一侧的尺度是 sdLo，ζ ≤ 0 一侧是 sdHi（与 twoPieceCdf 同一约定）
      const obs = zeta.map((zk, k) => {
        const y = probes[k][i] * Math.exp((zk > 0 ? sLo : sHi) * zk);
        return reading({ id: `c${c}-${k}`, quantity: 'horizonHours', t: TS[k], value: y, ci95: [y * Math.exp(-Z975 * sLo), y * Math.exp(Z975 * sHi)] });
      });
      const plan = planObservations(obs, GRID_END);
      let prevCond = NaN, prevFree = NaN;
      for (let k = 0; k < TS.length; k++) {
        expect(plan[k].chain!.k).toBe(k);
        const pc = predictiveQuantile(ens, obs[k], w, plan[k].chain, NO_RELEASE_LAG).pit as number;
        const pf = predictiveQuantile(ens, obs[k], w, null, NO_RELEASE_LAG).pit as number;
        condPits.push(pc);
        if (k > 0) { pairsCond.push([prevCond, pc]); pairsFree.push([prevFree, pf]); }
        prevCond = pc; prevFree = pf;
      }
    }
    const counts = new Array<number>(10).fill(0);
    for (const p of condPits) counts[Math.min(9, Math.floor(p * 10))]++;
    const ex = condPits.length / 10;
    expect(counts.reduce((s, x) => s + (x - ex) ** 2 / ex, 0)).toBeLessThan(30);
    const joint = (pairs: readonly [number, number][]): number => {
      const g = new Array<number>(9).fill(0);
      for (const [a, b] of pairs) g[Math.min(2, Math.floor(a * 3)) * 3 + Math.min(2, Math.floor(b * 3))]++;
      const e = pairs.length / 9;
      return g.reduce((s, x) => s + (x - e) ** 2 / e, 0);
    };
    expect(joint(pairsCond)).toBeLessThan(30);
    expect(joint(pairsFree)).toBeGreaterThan(100);
  }

  it('区间对称：直接按 z = √(1 − f)·a + √f·b 抽（a 是 AR(1)、b 各条独立）', () => {
    check((rng) => {
      const zeta: number[] = [];
      let a = gauss(rng);
      for (let k = 0; k < TS.length; k++) {
        if (k > 0) { const r = Math.exp(-(TS[k] - TS[k - 1]) / TAU_H); a = r * a + Math.sqrt(1 - r * r) * gauss(rng); }
        zeta.push(Math.sqrt(1 - F_H) * a + Math.sqrt(F_H) * gauss(rng));
      }
      return { zeta, sLo: 0.5, sHi: 0.5 };
    }, 20261215);
  });

  it('区间不对称（sdLo 0.3、sdHi 0.9）：逐条从协方差矩阵给出的条件正态抽 ζ，按 σ(ζ)/max(σ) 接受', () => {
    const sLo = 0.3, sHi = 0.9, C = chainCov(TS, TAU_H, F_H);
    check((rng) => {
      const zeta: number[] = [];
      for (let k = 0; k < TS.length; k++) {
        // ζ = −z：条件均值变号，方差不变
        const d = denseConditional(C, zeta, k), s = Math.sqrt(d.s2);
        for (;;) {
          const x = d.mu + s * gauss(rng);
          if (rng.next() * sHi < (x > 0 ? sLo : sHi)) { zeta.push(x); break; }
        }
      }
      return { zeta, sLo, sHi };
    }, 20261216);
  });
});
