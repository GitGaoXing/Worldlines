import { describe, expect, it } from 'vitest';
import {
  calibrate, conditionWeights, ESS_WARN_MIN, indicesToWeights, LAB_REVENUE_PER_COG_SHARE, logLikelihoods, NO_RELEASE_LAG, observationSds,
  predict, startCogShare, systematicResample, weightsFromLogLik, Z975, type Observation,
} from '../src/forecast/calibrate';
import { runEnsemble, simulateEnsemble, sampleEnsemble } from '../src/forecast/ensemble';
import { effectiveSampleSize, weightedQuantile } from '../src/forecast/stats';
import {
  ANCHORS, decimalYear, ECI_FRONTIER_START, ECI_IMPLIED_DOUBLING_DAYS_2026, ECI_POINTS_PER_DOUBLING, HYPOTHETICAL_READINGS, LAB_REVENUE_START_USD,
  READINGS, validateReading,
} from '../src/data/observations';
import { initWorld, horizonHours, researchSpeedup, stepWorldInPlace } from '../src/sim/world';
import { P0_GW } from '../src/data/priors';

const obs = (o: Partial<Observation> & Pick<Observation, 'quantity' | 't' | 'value'>): Observation => ({
  id: 'test', distribution: o.quantity === 'cogShareInUse' ? 'normal' : 'lognormal', role: 'reading', label: '', source: '', asOf: '', ...o,
});

describe('predict', () => {
  const params = sampleEnsemble(40, 11);
  const ens = simulateEnsemble(params, { tEnd: 2032 });

  // 直接从一条世界线逐周读数（第 k 周 = 第 k 次 step）
  const RUN = 5;
  const p = params[RUN];
  const s = initWorld(p);
  const rows: { G: number; lnP: number; aCog: number; prod: number; mL: number; lnLh: number; lnC: number }[] = [];
  for (let k = 0; k <= 160; k++) {
    const d = stepWorldInPlace(s, p);
    rows.push({ G: d.G, lnP: d.lnP, aCog: d.aCog, prod: d.prod, mL: d.mL, lnLh: d.lnLh, lnC: d.lnC });
  }
  const rel = (a: number, b: number): number => Math.abs(a / b - 1);

  it('point readings at grid times equal the world-line values (Float32 precision)', () => {
    const k = 104, t = 2029;                                   // 网格点：第 104 周
    const r = rows[k];
    expect(rel(predict(ens, obs({ quantity: 'horizonHours', t, value: 1 }))[RUN], horizonHours(p, r.G))).toBeLessThan(1e-5);
    expect(rel(predict(ens, obs({ quantity: 'aiPowerGW', t, value: 1 }))[RUN], P0_GW * Math.exp(r.lnP))).toBeLessThan(1e-5);
    expect(predict(ens, obs({ quantity: 'cogShareInUse', t, value: 0.1 }))[RUN]).toBeCloseTo(r.aCog, 6);
    // v1.3.1：研究提速是 CES 口径（world.researchSpeedup），v1.3 是 mL^aL
    expect(rel(predict(ens, obs({ quantity: 'researchSpeedup', t, value: 1 }))[RUN], researchSpeedup(p, r.lnLh, r.mL, r.lnC))).toBeLessThan(1e-5);
    expect(rel(predict(ens, obs({ quantity: 'robotShipmentsPerYear', t, value: 1 }))[RUN], r.prod)).toBeLessThan(1e-5);
    expect(rel(predict(ens, obs({ quantity: 'labRevenueUSDPerYear', t, value: 1 }))[RUN], r.aCog * LAB_REVENUE_PER_COG_SHARE)).toBeLessThan(1e-6);
  });

  it('between grid points the horizon is interpolated in log space', () => {
    const h0 = horizonHours(p, rows[52].G), h1 = horizonHours(p, rows[65].G);   // 2028.0 和 2028.25
    const mid = predict(ens, obs({ quantity: 'horizonHours', t: 2028.125, value: 1 }))[RUN];
    expect(rel(mid, Math.sqrt(h0 * h1))).toBeLessThan(1e-5);
  });

  it('doubling time comes from the horizon at the two ends of the window', () => {
    const dbl = predict(ens, obs({ quantity: 'horizonDoublingDays', tStart: 2027, t: 2028, value: 100 }))[RUN];
    const expected = (365 * Math.log10(2)) / Math.log10(horizonHours(p, rows[52].G) / horizonHours(p, rows[0].G));
    expect(rel(dbl, expected)).toBeLessThan(1e-4);
    expect(() => predict(ens, obs({ quantity: 'horizonDoublingDays', t: 2028, value: 100 }))).toThrow();
    expect(() => predict(ens, obs({ quantity: 'horizonHours', t: 2040, value: 1 }))).toThrow();
  });

  it('ECI proxy: the start record at T0, plus points-per-doubling × horizon doublings since the start', () => {
    const at = (t: number): number => predict(ens, obs({ quantity: 'eciFrontier', t, value: 180, distribution: 'normal' }))[RUN];
    expect(at(2027)).toBeCloseTo(ECI_FRONTIER_START, 6);
    const doublings = Math.log2(horizonHours(p, rows[52].G) / horizonHours(p, rows[0].G));
    expect(at(2028)).toBeCloseTo(ECI_FRONTIER_START + ECI_POINTS_PER_DOUBLING * doublings, 3);
    // 起点值不随 H0 变：每条世界线在 T0 都是同一个数
    const all = predict(ens, obs({ quantity: 'eciFrontier', t: 2027, value: 180, distribution: 'normal' }));
    for (let i = 0; i < all.length; i++) expect(all[i]).toBeCloseTo(ECI_FRONTIER_START, 6);
    // 由 ECI 推算的 2026 年翻倍时间约 107 天
    expect(ECI_IMPLIED_DOUBLING_DAYS_2026).toBeGreaterThan(104);
    expect(ECI_IMPLIED_DOUBLING_DAYS_2026).toBeLessThan(110);
    // 用户输入：能力指数用标准差（线性刻度），不能用对数标准差
    expect(validateReading({ quantity: 'eciFrontier', value: 185, t: 2027.5, sd: 3 }).ok).toBe(true);
    expect(validateReading({ quantity: 'eciFrontier', value: 185, t: 2027.5, logSd: 0.1 }).ok).toBe(false);
  });

  it('revenue proxy: start share (about 2.45% with v1 weights) ↔ the two labs’ run-rate', () => {
    expect(startCogShare()).toBeCloseTo(0.0245, 4);
    expect(LAB_REVENUE_PER_COG_SHARE * startCogShare()).toBeCloseTo(LAB_REVENUE_START_USD, 0);
  });
});

describe('likelihood weights', () => {
  const ens = runEnsemble(400, 21, { tEnd: 2031 });
  const TRUE = 123;

  it('concentrate on lines consistent with a synthetic observation from one known line', () => {
    const base = { distribution: 'lognormal' as const, role: 'hypothetical' as const, label: '', source: '', asOf: '' };
    const probe = (o: Omit<Observation, 'value' | 'id' | keyof typeof base> ): number =>
      predict(ens, { ...base, ...o, id: 'p', value: 1 } as Observation)[TRUE];
    const o1: Observation = { ...base, id: 'h29', quantity: 'horizonHours', t: 2029, value: probe({ quantity: 'horizonHours', t: 2029 }), logSd: 0.1 };
    const o2: Observation = { ...base, id: 'p29', quantity: 'aiPowerGW', t: 2029, value: probe({ quantity: 'aiPowerGW', t: 2029 }), logSd: 0.1 };
    // 合成读数取世界线状态（predict 不加发布滞后），所以用 v1.5 的观测模型对照
    const res = calibrate(ens, [o1, o2], null, NO_RELEASE_LAG);
    expect(res.used).toEqual(['h29', 'p29']);
    let sum = 0;
    for (const x of res.weights) sum += x;
    expect(sum).toBeCloseTo(1, 12);
    expect(res.ess).toBeLessThan(ens.n / 4);
    // 真线的权重在前 5%
    const rank = Array.from(res.weights).filter((x) => x > res.weights[TRUE]).length;
    expect(rank).toBeLessThan(ens.n * 0.05);
    // 加权后的预测带收窄到读数附近
    const pred = predict(ens, o1);
    const priorWidth = Math.log(weightedQuantile(pred, null, 0.9) / weightedQuantile(pred, null, 0.1));
    const postWidth = Math.log(weightedQuantile(pred, res.weights, 0.9) / weightedQuantile(pred, res.weights, 0.1));
    expect(postWidth).toBeLessThan(priorWidth / 3);
    expect(Math.abs(Math.log(weightedQuantile(pred, res.weights, 0.5) / o1.value))).toBeLessThan(0.1);
  });

  it('anchors never enter the likelihood; out-of-range readings are skipped', () => {
    const r = logLikelihoods(ens, [...ANCHORS, obs({ id: 'late', quantity: 'horizonHours', t: 2035, value: 100, logSd: 0.3 })]);
    expect(r.used).toEqual([]);
    expect(r.skipped.map((s) => s.id)).toEqual([...ANCHORS.map((a) => a.id), 'late']);
    expect(Array.from(r.logLik).every((x) => x === 0)).toBe(true);
    expect(ANCHORS.every((a) => a.role === 'anchor' && a.t < 2027)).toBe(true);
    expect(READINGS.every((a) => a.role === 'reading' && a.t >= 2027)).toBe(true);
  });

  it('hypothetical readings move the AR distribution in the expected direction', () => {
    const fast = calibrate(ens, [HYPOTHETICAL_READINGS.find((o) => o.id === 'hyp-doubling-2027-50')!]);
    const slow = calibrate(ens, [HYPOTHETICAL_READINGS.find((o) => o.id === 'hyp-doubling-2027-200')!]);
    const ar = ens.milestones.AR.map((x) => (Number.isNaN(x) ? Infinity : x));
    expect(weightedQuantile(ar, fast.weights, 0.25)).toBeLessThan(weightedQuantile(ar, slow.weights, 0.25));
  });

  it('weights from log-likelihoods are numerically stable', () => {
    const w = weightsFromLogLik([-1e6, -1e6 - Math.log(3), -Infinity]);
    expect(w[0]).toBeCloseTo(0.75, 9);
    expect(w[1]).toBeCloseTo(0.25, 9);
    expect(w[2]).toBe(0);
    expect(Array.from(weightsFromLogLik([-Infinity, -Infinity]))).toEqual([0, 0]);
    expect(Array.from(weightsFromLogLik([0, 0], [1, 0]))).toEqual([1, 0]);
    const deg = calibrate(ens, [obs({ quantity: 'horizonDoublingDays', tStart: 2027, t: 2028, value: 1e-9, ci95: [0.5e-9, 2e-9] })]);
    expect(deg.lowEss).toBe(true);
    expect(deg.ess).toBeLessThan(ESS_WARN_MIN);
  });

  it('two-piece sds from an asymmetric 95% interval', () => {
    const [lo, hi] = observationSds(obs({ quantity: 'horizonDoublingDays', t: 2028, tStart: 2027, value: 110, ci95: [63, 150] }))!;
    expect(lo).toBeCloseTo(Math.log(110 / 63) / Z975, 12);
    expect(hi).toBeCloseTo(Math.log(150 / 110) / Z975, 12);
    expect(observationSds(obs({ quantity: 'cogShareInUse', t: 2028, value: 0.1, sd: 0.02 }))).toEqual([0.02, 0.02]);
  });

  it('hard bins', () => {
    const w = conditionWeights(ens, (i, e) => e.params.winter[i] === 1);
    expect(effectiveSampleSize(w)).toBe(Array.from(ens.params.winter).filter((x) => x === 1).length);
  });
});

describe('systematic resampling', () => {
  const w = [0.1, 0.2, 0.3, 0.4];

  it('is seeded', () => {
    expect(systematicResample(w, 50, 1)).toEqual(systematicResample(w, 50, 1));
  });

  it('counts are within one of m·w, and unbiased on average over seeds', () => {
    const m = 1000;
    const c = indicesToWeights(systematicResample(w, m, 5), 4);
    w.forEach((x, i) => expect(Math.abs(c[i] - m * x)).toBeLessThanOrEqual(1));
    const mSmall = 3, avg = [0, 0, 0, 0], R = 4000;
    for (let s = 0; s < R; s++) indicesToWeights(systematicResample(w, mSmall, s + 1), 4).forEach((x, i) => (avg[i] += x / R));
    w.forEach((x, i) => expect(avg[i]).toBeCloseTo(mSmall * x, 1));
  });

  it('skips zero weights and rejects all-zero', () => {
    const idx = systematicResample([0, 1, 0, 1, 0], 10, 3);
    expect(Array.from(idx).every((i) => i === 1 || i === 3)).toBe(true);
    expect(() => systematicResample([0, 0], 3, 1)).toThrow();
  });
});

describe('observations data', () => {
  it('decimal years', () => {
    expect(decimalYear('2027')).toBe(2027);
    expect(decimalYear('2026-11-20')).toBeCloseTo(2026 + 323 / 365, 12);
    expect(decimalYear('2028-03-01')).toBeCloseTo(2028 + 60 / 366, 12);
  });

  it('validates user readings', () => {
    const ok = validateReading({ quantity: 'horizonDoublingDays', tStart: 2027, t: 2027.5, value: 100, ci95: [70, 150] });
    expect(ok.ok).toBe(true);
    if (ok.ok) { expect(ok.observation.role).toBe('reading'); expect(ok.observation.distribution).toBe('lognormal'); }
    const bad = (input: Parameters<typeof validateReading>[0]): string[] => { const r = validateReading(input); return r.ok ? [] : r.errors; };
    expect(bad({ quantity: 'foo', t: 2028, value: 1, logSd: 0.1 })).toHaveLength(1);
    expect(bad({ quantity: 'horizonHours', t: 2026.5, value: 40, logSd: 0.3 }).join()).toContain('起点');
    expect(bad({ quantity: 'horizonHours', t: 2028, value: -1, logSd: 0.3 }).length).toBeGreaterThan(0);
    expect(bad({ quantity: 'horizonHours', t: 2028, value: 40 }).length).toBeGreaterThan(0);
    expect(bad({ quantity: 'horizonHours', t: 2028, value: 40, ci95: [50, 60] }).length).toBeGreaterThan(0);
    expect(bad({ quantity: 'horizonDoublingDays', t: 2028, value: 100, logSd: 0.2 }).length).toBeGreaterThan(0);
    expect(bad({ quantity: 'cogShareInUse', t: 2028, value: 1.2, sd: 0.01 }).length).toBeGreaterThan(0);
    expect(bad({ quantity: 'cogShareInUse', t: 2028, value: 0.05, logSd: 0.01 }).length).toBeGreaterThan(0);
    expect(bad({ quantity: 'aiPowerGW', t: 2030, value: 100, logSd: 0.2 }, )).toEqual([]);
    expect(validateReading({ quantity: 'aiPowerGW', t: 2030, value: 100, logSd: 0.2 }, 2029).ok).toBe(false);
  });

  it('hypothetical readings are flagged and valid', () => {
    for (const h of HYPOTHETICAL_READINGS) {
      expect(h.role).toBe('hypothetical');
      expect(h.label.startsWith('假设')).toBe(true);
      expect(validateReading({ ...h, quantity: h.quantity }).ok).toBe(true);
    }
  });
});
