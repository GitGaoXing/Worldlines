// 收入读数的“每份额收入漂移”似然（calibrate.logLikelihoods 的收入核）：中心与方差、只用最新一条、没有收入读数时不变、
// observationKernel（信号面板走的那条）对收入的结果不变。
import { describe, expect, it } from 'vitest';
import {
  labRevenueFromCogShare, logLikelihoods, NO_RELEASE_LAG, observationKernel, observationLogLik, kernelLogLik, predict, observationSds,
  type Observation,
} from '../src/forecast/calibrate';
import { sampleEnsemble, simulateEnsemble } from '../src/forecast/ensemble';
import { LAB_REVENUE_DRIFT, LAB_REVENUE_LIKELIHOOD_ANCHOR, LAB_REVENUE_START_USD, ANCHORS } from '../src/data/observations';
import { HISTORY } from '../src/data/history';
import { T0 } from '../src/data/priors';

const params = sampleEnsemble(60, 31);
const ens = simulateEnsemble(params, { tEnd: 2032 });
const A = LAB_REVENUE_LIKELIHOOD_ANCHOR.value, TA = LAB_REVENUE_LIKELIHOOD_ANCHOR.t;
const { muBar, sigMu } = LAB_REVENUE_DRIFT;

const mk = (o: Partial<Observation> & Pick<Observation, 'id' | 't' | 'value'>): Observation => ({
  quantity: 'labRevenueUSDPerYear', distribution: 'lognormal', role: 'reading', label: '', source: '', asOf: '', ci95: [o.value * 0.75, o.value * 1.35], ...o,
});
const cogAt = (t: number) => predict(ens, { id: 'c', quantity: 'cogShareInUse', t, value: 0.1, distribution: 'normal', role: 'reading', label: '', source: '', asOf: '' });

describe('收入读数：每份额收入漂移的似然', () => {
  it('常数：锚点 1,310 亿、t = 2026.80；漂移 μ̄ 1.0、σ_μ 0.6；K₀ 的 1,510 亿不动', () => {
    expect(LAB_REVENUE_LIKELIHOOD_ANCHOR.value).toBe(131e9);
    expect(LAB_REVENUE_LIKELIHOOD_ANCHOR.t).toBe(2026.80);
    expect(muBar).toBe(1.0);
    expect(sigMu).toBe(0.6);
    expect(LAB_REVENUE_START_USD).toBe(151e9);
    expect(LAB_REVENUE_DRIFT.source.length).toBeGreaterThan(0);
    expect(LAB_REVENUE_DRIFT.note.length).toBeGreaterThan(0);
  });

  it('没有收入读数时，权重（对数似然）与逐条独立计算逐位相同', () => {
    const others: Observation[] = [
      { id: 'h', quantity: 'horizonHours', t: 2028, value: 200, distribution: 'lognormal', role: 'reading', label: '', source: '', asOf: '', logSd: 0.4 },
      { id: 's', quantity: 'cogShareInUse', t: 2028.5, value: 0.04, distribution: 'normal', role: 'hypothetical', label: '', source: '', asOf: '', ci95: [0.03, 0.06] },
    ];
    const r = logLikelihoods(ens, [...ANCHORS, ...others], NO_RELEASE_LAG);   // 对照用世界线状态（时间跨度不加发布滞后）
    const want = new Float64Array(ens.n);
    for (const o of others) { const ll = observationLogLik(predict(ens, o), o); for (let i = 0; i < ens.n; i++) want[i] += ll[i]; }
    for (let i = 0; i < ens.n; i++) expect(r.logLik[i]).toBe(want[i]);
    expect(r.used).toEqual(['h', 's']);
  });

  it('核的中心与方差（手算对照）：中心 = ln 锚点 + ln(aCog(t)/aCog(T0)) + μ̄·Δt，两侧方差各加 σ_μ²·Δt²', () => {
    const t = 2027.83, dt = t - TA;
    const aT = cogAt(t), a0 = cogAt(T0);
    let below = 0, above = 0;
    for (const k of [2, 12]) {                                   // × 2 在先验预测的下方（走上侧 sd），× 12 在上方（走下侧 sd）
      const o = mk({ id: 'r', t, value: k * A });
      const [sLo, sHi] = observationSds(o)!;
      const vLo = sLo * sLo + sigMu * sigMu * dt * dt, vHi = sHi * sHi + sigMu * sigMu * dt * dt;
      const ll = logLikelihoods(ens, [o]).logLik;
      for (let i = 0; i < ens.n; i++) {
        const center = Math.log(A) + Math.log(aT[i] / a0[i]) + muBar * dt;
        const r = Math.log(o.value) - center;
        expect(ll[i]).toBeCloseTo(-0.5 * r * r / (r > 0 ? vLo : vHi), 9);
        if (r > 0) below++; else above++;
      }
    }
    expect(below).toBeGreaterThan(0);
    expect(above).toBeGreaterThan(0);
    // 读数恰在某条世界线的中心上：该线的对数似然为 0
    const i0 = 7, c0 = Math.exp(Math.log(A) + Math.log(aT[i0] / a0[i0]) + muBar * dt);
    expect(logLikelihoods(ens, [mk({ id: 'c', t, value: c0 })]).logLik[i0]).toBeCloseTo(0, 9);
    // 偏离中心 ln 0.5：下侧（读数高于中心）与上侧（低于中心）各用自己的方差
    const hi = mk({ id: 'hi', t, value: c0 * Math.exp(0.5) }), lo = mk({ id: 'lo', t, value: c0 * Math.exp(-0.5) });
    const [hLo] = observationSds(hi)!, [, lHi] = observationSds(lo)!;
    expect(logLikelihoods(ens, [hi]).logLik[i0]).toBeCloseTo(-0.5 * 0.25 / (hLo * hLo + sigMu * sigMu * dt * dt), 9);
    expect(logLikelihoods(ens, [lo]).logLik[i0]).toBeCloseTo(-0.5 * 0.25 / (lHi * lHi + sigMu * sigMu * dt * dt), 9);
  });

  it('多条收入读数只用 t 最新的一条，其余进 skipped 且原因对', () => {
    const r1 = mk({ id: 'r1', t: 2027.5, value: 2 * A }), r2 = mk({ id: 'r2', t: 2028.2, value: 4 * A }), r3 = mk({ id: 'r3', t: 2027.9, value: 3 * A });
    const late = mk({ id: 'late', t: 2040, value: 9 * A });                // 晚于世界线终点：不能占掉“最新”的位置
    const res = logLikelihoods(ens, [r1, r2, r3, late]);
    expect(res.used).toEqual(['r2']);
    expect(res.skipped.map((s) => s.id).sort()).toEqual(['late', 'r1', 'r3']);
    const why = (id: string) => res.skipped.find((s) => s.id === id)!.reason;
    expect(why('r1')).toBe('收入读数只用最新一条（每份额收入的漂移在各条之间共用，旧读数不再独立计入）');
    expect(why('r3')).toBe(why('r1'));
    expect(why('late')).toBe('晚于世界线记录的终点');
    const alone = logLikelihoods(ens, [r2]);
    for (let i = 0; i < ens.n; i++) expect(res.logLik[i]).toBe(alone.logLik[i]);
    // 锚点和早于起点的收入读数照旧跳过；给的顺序不影响选谁
    const anchorRev = ANCHORS.find((a) => a.quantity === 'labRevenueUSDPerYear')!;
    const res2 = logLikelihoods(ens, [anchorRev, r2, r1]);
    expect(res2.used).toEqual(['r2']);
    expect(res2.skipped.find((s) => s.id === anchorRev.id)!.reason).toContain('起点锚');
    expect(logLikelihoods(ens, [mk({ id: 'old', t: 2026.9, value: A })]).skipped[0].reason).toBe('早于推演起点 2027-01-01');
  });

  it('observationKernel / kernelLogLik / predict 对收入的结果不变（信号面板与游戏走这条）', () => {
    const t = 2027.83, o = mk({ id: 'r', t, value: 2 * A });
    const k = observationKernel(o);
    const [sLo, sHi] = observationSds(o)!;
    expect(k).toEqual({ log: true, center: Math.log(o.value), value: o.value, sdLo: sLo, sdHi: sHi });
    const pred = predict(ens, o), aT = cogAt(t);
    for (let i = 0; i < ens.n; i++) {
      expect(pred[i]).toBe(labRevenueFromCogShare(aT[i]));
      const x = pred[i], z = (Math.log(x) - Math.log(o.value)) / (x < o.value ? sLo : sHi);
      expect(kernelLogLik(k, x)).toBeCloseTo(-0.5 * z * z, 12);
    }
    // 水平似然与漂移似然是两条不同的式子
    const lvl = observationLogLik(pred, o), drift = logLikelihoods(ens, [o]).logLik;
    expect(lvl.some((x, i) => Math.abs(x - drift[i]) > 1e-3)).toBe(true);
  });

  it('漂移让“收入涨得比在用份额快”不再被当成部署快：同一条 × 2 读数，漂移似然的权重比水平似然平坦得多', () => {
    const o = mk({ id: 'r', t: 2027.83, value: 2 * A });
    const spread = (ll: ArrayLike<number>) => { let lo = Infinity, hi = -Infinity; for (let i = 0; i < ens.n; i++) { lo = Math.min(lo, ll[i]); hi = Math.max(hi, ll[i]); } return hi - lo; };
    expect(spread(logLikelihoods(ens, [o]).logLik)).toBeLessThan(spread(observationLogLik(predict(ens, o), o)) / 5);
  });
});

describe('history：Anthropic 2025 年初约 10 亿用 Series F 公告（一手）', () => {
  it('点的来源、日期与公告说法一致', () => {
    const p = HISTORY.labRevenue.points.find((x) => x.label === 'Anthropic' && x.value === 1e9)!;
    expect(p.source).toBe('https://www.anthropic.com/news/anthropic-raises-series-f-at-usd183b-post-money-valuation');
    expect(p.asOf).toBe('2025-01');
    expect(p.t).toBe(2025.0);
    expect(p.quality).toBe('primary');
  });
});
