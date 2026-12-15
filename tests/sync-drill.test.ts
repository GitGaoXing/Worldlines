// 回测演练（forecast/drill.ts，数据 data/drill2019.ts；PLAN.md「现实同步」→「上线前的验收」→ 回测演练）。
// 不跑 5,000 条：判定用的小函数、ECI 的换算锚、90% → 95% 区间、同一天合并、锚不算读数、与同步共用的似然和分位逐位相同，
// 以及 2019 年起跑的世界线与回测同一组参数、同一套方程。
import { describe, expect, it } from 'vitest';
import {
  calibrate, DISTRIBUTION_BY_QUANTITY, logLikelihoods, logLikelihoodsFromPlan, NO_RELEASE_LAG, planObservations, predict, weightsFromLogLik, Z975,
  type Observation,
} from '../src/forecast/calibrate';
import {
  binomialQuantile, drillPit, drillPredictor, eciFromLog10H, judgeDrill, ksBound, ksDistanceUniform, log10HorizonAt, outside80,
  prepareDrillSeries, runDrillSeries, simulateDrillLines, type DrillLines,
} from '../src/forecast/drill';
import { runBacktest } from '../src/forecast/backtest';
import { runEnsemble } from '../src/forecast/ensemble';
import { predictiveQuantile } from '../src/forecast/sync';
import {
  ci90ToCi95, DRILL_CRITERIA, DRILL_SEED, DRILL_SERIES, ECI_RECORDS, ECI_VERSION, METR_SUITE, METR_TH11_RECORDS, MINUTES_PER_HOUR, Z95,
} from '../src/data/drill2019';
import { decimalYear, ECI_POINTS_PER_DOUBLING } from '../src/data/observations';
import { STEPS_PER_YEAR } from '../src/data/priors';
import { BACKTEST_LAST_YEAR } from '../src/data/backtest2019';

const reading = (o: Partial<Observation> & Pick<Observation, 'id' | 'quantity' | 't' | 'value'>): Observation => ({
  distribution: DISTRIBUTION_BY_QUANTITY[o.quantity], role: 'reading', label: '测试读数', source: '测试', asOf: '测试', ...o,
});
const sameBits = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};

/** 二项分布 q 分位的笨办法：逐个 k 直接算 C(n, k)·p^k·(1 − p)^(n − k) 累加（与 binomialQuantile 的递推独立）。 */
function bruteBinomialQuantile(n: number, p: number, q: number): number {
  let cdf = 0;
  for (let k = 0; k <= n; k++) {
    let c = 1;
    for (let j = 1; j <= k; j++) c = (c * (n - k + j)) / j;
    cdf += c * Math.pow(p, k) * Math.pow(1 - p, n - k);
    if (cdf >= q - 1e-12) return k;
  }
  return n;
}

describe('判定用的小函数', () => {
  it('KS 距离：手算的例子', () => {
    expect(ksDistanceUniform([0.5])).toBeCloseTo(0.5, 15);
    expect(ksDistanceUniform([0.7, 0.1, 0.4])).toBeCloseTo(0.3, 15);   // 排序后 0.1、0.4、0.7：1 − 0.7 = 0.3 最大
    const n = 20, mid = Array.from({ length: n }, (_, i) => (i + 0.5) / n);
    expect(ksDistanceUniform(mid)).toBeCloseTo(0.5 / n, 15);           // 最均匀的一组：D = 1/(2n)
    expect(ksDistanceUniform(Array(10).fill(0.999))).toBeCloseTo(0.999, 12);
    expect(Number.isNaN(ksDistanceUniform([]))).toBe(true);
  });

  it('KS 的界是 1.36/√n', () => {
    expect(DRILL_CRITERIA.ksCoef).toBe(1.36);
    expect(ksBound(17)).toBeCloseTo(1.36 / Math.sqrt(17), 15);
    expect(ksBound(22)).toBeCloseTo(0.28995, 4);
  });

  it('二项分布的 95% 上分位：已知值，并与逐项直接算的一致', () => {
    expect(binomialQuantile(10, 0.2, 0.95)).toBe(4);     // P(X ≤ 3) = 0.879，P(X ≤ 4) = 0.967
    expect(binomialQuantile(17, 0.2, 0.95)).toBe(6);     // P(X ≤ 5) = 0.894，P(X ≤ 6) = 0.962
    expect(binomialQuantile(20, 0.2, 0.95)).toBe(7);     // P(X ≤ 6) = 0.913，P(X ≤ 7) = 0.968
    for (let n = 1; n <= 40; n++) for (const q of [0.5, 0.9, 0.95, 0.99]) expect(binomialQuantile(n, 0.2, q)).toBe(bruteBinomialQuantile(n, 0.2, q));
    expect(binomialQuantile(5, 0, 0.95)).toBe(0);
    expect(binomialQuantile(5, 1, 0.95)).toBe(5);
  });

  it('80% 区间之外：严格低于 0.1 或高于 0.9', () => {
    expect(outside80(0.0999)).toBe(true);
    expect(outside80(0.1)).toBe(false);
    expect(outside80(0.9)).toBe(false);
    expect(outside80(0.9001)).toBe(true);
  });

  it('judgeDrill：两项都满足才通过', () => {
    const uniform = Array.from({ length: 17 }, (_, i) => (i + 0.5) / 17);
    const u = judgeDrill(uniform);
    expect(u.n).toBe(17);
    expect(u.ks.pass && u.outside.pass && u.pass).toBe(true);
    // 都偏高：KS 不过，80% 外也超过 6 条
    const high = judgeDrill(Array(17).fill(0.95));
    expect(high.ks.pass).toBe(false);
    expect(high.outside.count).toBe(17);
    expect(high.outside.pass).toBe(false);
    expect(high.pass).toBe(false);
    // 7 条在两端、其余正中：80% 外 7 > 6 不过
    const tails = judgeDrill([0.01, 0.02, 0.03, 0.97, 0.98, 0.99, 0.95, ...Array(10).fill(0.5)]);
    expect(tails.outside.count).toBe(7);
    expect(tails.outside.bound).toBe(6);
    expect(tails.outside.pass).toBe(false);
    expect(judgeDrill([]).pass).toBe(false);
  });
});

describe('90% → 95% 区间', () => {
  it('两侧半宽各乘 1.96/1.645，标准差不变', () => {
    const [lo, hi] = ci90ToCi95(130, [127, 134]);
    expect(130 - lo).toBeCloseTo(3 * Z975 / Z95, 12);
    expect(hi - 130).toBeCloseTo(4 * Z975 / Z95, 12);
    expect((130 - lo) / Z975).toBeCloseTo(3 / Z95, 12);
    expect(Z95).toBeCloseTo(1.6448536269514722, 15);
  });

  it('数据表里的 ECI 读数都按这个换算；两个刻度锚借相邻纪录的平均半宽', () => {
    for (const o of ECI_RECORDS) {
      const ci = o.ci95 as readonly [number, number];
      if (o.ciSource) {
        expect(o.ciSource.level).toBe(0.9);
        expect((o.value - ci[0]) / Z975).toBeCloseTo((o.value - o.ciSource.lo) / Z95, 12);
        expect((ci[1] - o.value) / Z975).toBeCloseTo((o.ciSource.hi - o.value) / Z95, 12);
      }
    }
    const byModel = (m: string) => ECI_RECORDS.find((o) => o.model === m)!;
    const halfLo90 = (m: string) => byModel(m).value - byModel(m).ciSource!.lo;
    const halfHi90 = (m: string) => byModel(m).ciSource!.hi - byModel(m).value;
    for (const [m, prev, next] of [['Claude 3.5 Sonnet', 'GPT-4o (May 2024)', 'o1-mini'], ['GPT-5', 'o3-pro', 'GPT-5 Pro']] as const) {
      const o = byModel(m), ci = o.ci95 as readonly [number, number];
      expect(o.ciSource).toBeNull();
      expect(o.value - ci[0]).toBeCloseTo(((halfLo90(prev) + halfLo90(next)) / 2) * Z975 / Z95, 12);
      expect(ci[1] - o.value).toBeCloseTo(((halfHi90(prev) + halfHi90(next)) / 2) * Z975 / Z95, 12);
    }
  });

  it('METR 的区间原样是 95%，分钟换成小时', () => {
    for (const o of METR_TH11_RECORDS) {
      expect(o.ciSource?.level).toBe(0.95);
      expect(o.ci95).toEqual([o.ciSource!.lo, o.ciSource!.hi]);
    }
    const mythos = METR_TH11_RECORDS.find((o) => o.model.startsWith('Claude Mythos'))!;
    expect(mythos.value).toBeCloseTo(1044.780145 / MINUTES_PER_HOUR, 12);
  });
});

describe('数据表', () => {
  it('每条都是合法的 Observation：区间包住读数、t 是发布日期、版本与序列一致、id 不重复', () => {
    const ids = new Set<string>();
    for (const spec of DRILL_SERIES) {
      for (const o of spec.records) {
        expect(ids.has(o.id)).toBe(false);
        ids.add(o.id);
        expect(o.quantity).toBe(spec.quantity);
        expect(o.version).toBe(spec.version);
        expect(o.distribution).toBe(DISTRIBUTION_BY_QUANTITY[o.quantity]);
        expect(o.t).toBe(decimalYear(o.releaseDate));
        expect(o.asOf).toBe(o.releaseDate);
        expect(o.opened).toBe(true);
        expect(o.source.startsWith('https://')).toBe(true);
        const [lo, hi] = o.ci95 as readonly [number, number];
        expect(lo < o.value && o.value < hi).toBe(true);
        if (o.distribution === 'lognormal') expect(lo).toBeGreaterThan(0);
      }
    }
    expect(DRILL_SERIES.map((s) => s.version)).toEqual([METR_SUITE, ECI_VERSION]);
  });
});

describe('同一天合并、锚、起点之前', () => {
  it('同一天的只留最高的一条（同分留靠前的），按 t 排好', () => {
    const a = reading({ id: 'a', quantity: 'eciFrontier', t: 2024.5, value: 130, sd: 2 });
    const b = reading({ id: 'b', quantity: 'eciFrontier', t: 2024.5, value: 135, sd: 2 });
    const c = reading({ id: 'c', quantity: 'eciFrontier', t: 2024.2, value: 128, sd: 2 });
    const d = reading({ id: 'd', quantity: 'eciFrontier', t: 2024.2, value: 128, sd: 2 });
    const p = prepareDrillSeries([a, b, c, d], 2019);
    expect(p.readings.map((o) => o.id)).toEqual(['c', 'b']);
    expect(p.collapsed.map((x) => [x.kept.id, x.dropped.map((o) => o.id)])).toEqual([['c', ['d']], ['b', ['a']]]);
  });

  it('锚不算读数；不晚于起点的不进演练', () => {
    const anchor = reading({ id: 'anc', quantity: 'horizonHours', t: 2019.1, value: 1e-3, ci95: [1e-4, 1e-2], role: 'anchor' });
    const sameDayAsAnchor = reading({ id: 'low', quantity: 'horizonHours', t: 2019.1, value: 5e-4, ci95: [1e-4, 1e-2] });
    const early = reading({ id: 'early', quantity: 'horizonHours', t: 2019.0, value: 1e-3, ci95: [1e-4, 1e-2] });
    const late = reading({ id: 'late', quantity: 'horizonHours', t: 2021, value: 1e-2, ci95: [1e-3, 1e-1] });
    const p = prepareDrillSeries([late, sameDayAsAnchor, anchor, early], 2019.0);
    expect(p.anchors.map((o) => o.id)).toEqual(['anc']);
    expect(p.beforeStart.map((o) => o.id)).toEqual(['early']);
    expect(p.readings.map((o) => o.id)).toEqual(['late']);
  });

  it('真实数据：METR 的 GPT-2 和 ECI 的 LLaMA-65B 是锚；ECI 有五组同一天的', () => {
    const metr = prepareDrillSeries(METR_TH11_RECORDS, 2019.0);
    expect(metr.anchors.map((o) => o.model)).toEqual(['GPT-2']);
    expect(metr.collapsed).toEqual([]);
    expect(metr.readings.length).toBe(17);
    expect(metr.readings.some((o) => o.model === 'GPT-2')).toBe(false);
    const eci = prepareDrillSeries(ECI_RECORDS, 2019.0);
    expect(eci.anchors.map((o) => o.model)).toEqual(['LLaMA-65B']);
    expect(eci.collapsed.map((c) => c.kept.model)).toEqual(['LLaMA-65B', 'o1-mini', 'o3', 'GPT-5.2 Pro', 'GPT-5.4 Pro']);
    expect(eci.readings.length).toBe(22);
    expect(eci.readings.some((o) => o.model.startsWith('LLaMA'))).toBe(false);
    for (const p of [metr, eci]) for (let j = 1; j < p.readings.length; j++) expect(p.readings[j].t).toBeGreaterThan(p.readings[j - 1].t);
    // 合并之后每条仍是纪录：严格高于更早的每一条
    for (const p of [metr, eci]) for (let j = 1; j < p.readings.length; j++) expect(p.readings[j].value).toBeGreaterThan(p.readings[j - 1].value);
  });
});

/** 一组人造的世界线：第 i 条从 log10 H = −3 起，每年涨 slope[i] 个量级。 */
function fakeLines(slopes: readonly number[], t0 = 2019.0, years = 8): DrillLines {
  const nG = years * STEPS_PER_YEAR + 1, n = slopes.length, log10H = new Float64Array(n * nG);
  for (let i = 0; i < n; i++) for (let k = 0; k < nG; k++) log10H[i * nG + k] = -3 + slopes[i] * (k / STEPS_PER_YEAR);
  return { n, seed: 0, t0, nG, log10H };
}

describe('ECI 的换算锚', () => {
  it('每次翻倍加 ECI_POINTS_PER_DOUBLING 分，锚点时刻正好是锚的值', () => {
    expect(eciFromLog10H(102.01, -1.2, -1.2)).toBe(102.01);
    expect(eciFromLog10H(100, 0, Math.log10(2))).toBeCloseTo(100 + ECI_POINTS_PER_DOUBLING, 12);
    expect(eciFromLog10H(100, 0.5, 0.5 + 3 * Math.log10(2))).toBeCloseTo(100 + 3 * ECI_POINTS_PER_DOUBLING, 12);
  });

  it('drillPredictor：锚在序列第一条上，与 H 的绝对值无关，只看锚点以来的增长', () => {
    const lines = fakeLines([0.3, 0.6, 0.9]);
    const anchor = reading({ id: 'anc', quantity: 'eciFrontier', t: 2023.15, value: 102.01, sd: 3, role: 'anchor' });
    const pred = drillPredictor(lines, 'eciAnchored', anchor);
    const atAnchor = pred(reading({ id: 'x0', quantity: 'eciFrontier', t: 2023.15, value: 110, sd: 3 }));
    for (const v of atAnchor) expect(v).toBeCloseTo(102.01, 10);
    const later = pred(reading({ id: 'x1', quantity: 'eciFrontier', t: 2025.15, value: 130, sd: 3 }));
    // 两年涨 2·slope 个量级 = 2·slope/log10(2) 次翻倍
    [0.3, 0.6, 0.9].forEach((s, i) => expect(later[i]).toBeCloseTo(102.01 + ECI_POINTS_PER_DOUBLING * (2 * s) / Math.log10(2), 9));
    // 时间跨度序列：10^log10H
    const h = drillPredictor(lines, 'horizon', null)(reading({ id: 'h', quantity: 'horizonHours', t: 2021, value: 1, ci95: [0.5, 2] }));
    [0.3, 0.6, 0.9].forEach((s, i) => expect(Math.log10(h[i])).toBeCloseTo(-3 + 2 * s, 9));
    expect(() => drillPredictor(lines, 'eciAnchored', null)).toThrow();
  });

  it('插值：两周之间在 log10 空间线性，超出范围抛错', () => {
    const lines = fakeLines([1]);
    expect(log10HorizonAt(lines, 2019.0)[0]).toBe(-3);
    expect(log10HorizonAt(lines, 2027.0)[0]).toBeCloseTo(5, 12);
    expect(log10HorizonAt(lines, 2019 + 1.5 / 52)[0]).toBeCloseTo(-3 + 1.5 / 52, 12);
    expect(() => log10HorizonAt(lines, 2018.9)).toThrow();
    expect(() => log10HorizonAt(lines, 2027.1)).toThrow();
  });
});

describe('与每周同步共用的似然和分位（逐位相同）', () => {
  // 2027 年以后的读数在真的 Ensemble 上：drillPit / logLikelihoodsFromPlan 与 sync.ts / calibrate.ts 的原函数比
  const ens = runEnsemble(80, 20270101, { tEnd: 2031 });
  const gridEnd = ens.grid.t[ens.grid.t.length - 1];
  const list: Observation[] = [
    reading({ id: 'h1', quantity: 'horizonHours', t: 2027.3, value: 90, ci95: [30, 3000] }),
    reading({ id: 'e1', quantity: 'eciFrontier', t: 2027.4, value: 178, sd: 3 }),
    reading({ id: 'h2', quantity: 'horizonHours', t: 2027.6, value: 150, ci95: [50, 4000] }),
    reading({ id: 'e2', quantity: 'eciFrontier', t: 2027.9, value: 184, ci95: [180, 189] }),
    reading({ id: 'h3', quantity: 'horizonHours', t: 2028.2, value: 400, ci95: [120, 9000] }),
    reading({ id: 'p1', quantity: 'aiPowerGW', t: 2028, value: 55, ci95: [30, 90] }),
  ];

  it('logLikelihoodsFromPlan 等于 logLikelihoods；planObservations 不传起点时照旧', () => {
    const a = logLikelihoods(ens, list, NO_RELEASE_LAG);
    const b = logLikelihoodsFromPlan(ens.n, planObservations(list, gridEnd), (o) => predict(ens, o));
    expect(sameBits(a.logLik, b.logLik)).toBe(true);
    expect(b.used).toEqual(a.used);
    const early = reading({ id: 'old', quantity: 'horizonHours', t: 2025, value: 3, ci95: [1, 9] });
    expect(planObservations([early], gridEnd)[0].reason).toBe('早于推演起点 2027-01-01');
    expect(planObservations([early], gridEnd, 2019)[0].use).toBe('kernel');
    expect(() => logLikelihoodsFromPlan(ens.n, planObservations([reading({ id: 'r', quantity: 'labRevenueUSDPerYear', t: 2028, value: 2e11, ci95: [1e11, 3e11] })], gridEnd), (o) => predict(ens, o))).toThrow();
  });

  it('drillPit 等于 sync.ts 的 predictiveQuantile（链首与链上第二条起，有权重与无权重）', () => {
    const chains = new Map(planObservations(list, gridEnd).flatMap((p) => (p.chain ? [[p.obs, p.chain] as const] : [])));
    for (const obs of list) {
      const earlier = list.filter((o) => o.t < obs.t);
      const w = earlier.length ? calibrate(ens, earlier, null, NO_RELEASE_LAG).weights : null;
      const pos = chains.get(obs) ?? null;
      const a = predictiveQuantile(ens, obs, w, pos, NO_RELEASE_LAG);
      const b = drillPit(ens.n, obs, (o) => predict(ens, o), w, pos);
      expect(Object.is(a.pit, b.pit)).toBe(true);
      expect(Object.is(a.droppedWeight, b.droppedWeight)).toBe(true);
      expect(b.predicted).toEqual(a.predicted);
      // 链上的条数与同步一致
      if (obs.id === 'h3') expect(pos?.k).toBe(2);
    }
    // 权重全为 0
    expect(drillPit(ens.n, list[0], (o) => predict(ens, o), new Float64Array(ens.n), null).pit).toBeNull();
  });

  it('权重走同一个 weightsFromLogLik', () => {
    const c = calibrate(ens, list, null, NO_RELEASE_LAG);
    const w = weightsFromLogLik(logLikelihoodsFromPlan(ens.n, planObservations(list, gridEnd), (o) => predict(ens, o)).logLik);
    expect(sameBits(c.weights, w)).toBe(true);
  });
});

describe('2019 年起跑的世界线', () => {
  const N_SMALL = 4;
  const lines = simulateDrillLines(N_SMALL, DRILL_SEED);
  const bt = runBacktest({ n: N_SMALL, seed: DRILL_SEED });

  it('与 runBacktest 同一组参数、同一套方程：2026.0 与 2027.0 的时间跨度对得上', () => {
    expect(lines.t0).toBe(2019.0);
    expect(lines.nG).toBe(8 * STEPS_PER_YEAR + 1);
    const kLast = (BACKTEST_LAST_YEAR - lines.t0) * STEPS_PER_YEAR;
    for (let i = 0; i < N_SMALL; i++) {
      expect(lines.log10H[i * lines.nG + lines.nG - 1]).toBeCloseTo(Math.log10(bt.lines[i].atEnd.horizonHours), 10);
      expect(lines.log10H[i * lines.nG + kLast]).toBeCloseTo(Math.log10(bt.lines[i].atLastYear.horizonHours), 10);
      expect(lines.log10H[i * lines.nG]).toBeCloseTo(Math.log10(bt.lines[i].p.H0), 12);   // 起点 G = 0
    }
  });

  it('同一种子逐位相同', () => {
    expect(sameBits(simulateDrillLines(N_SMALL, DRILL_SEED).log10H, lines.log10H)).toBe(true);
  });

  it('小样本跑一遍：每条读数一行，第一条不加权，分位在 [0, 1]，判定数到的 n 与分位个数相同', () => {
    const small = simulateDrillLines(40, DRILL_SEED);
    for (const spec of DRILL_SERIES) {
      const r = runDrillSeries(small, spec);
      expect(r.rows.length).toBe(r.prepared.readings.length);
      expect(r.rows[0].conditionedOn).toBe(0);
      expect(r.rows[0].ess).toBe(40);
      expect(r.rows[0].chain).toBeNull();
      expect(r.rows[1].chain?.earlier).toBe(1);
      for (const x of r.rows) if (x.pit !== null) expect(x.pit >= 0 && x.pit <= 1).toBe(true);
      expect(r.verdict.n).toBe(r.pits.length);
      expect(r.skipped).toEqual([]);
      if (spec.mapping === 'eciAnchored') expect(r.mappingAnchor?.model).toBe('LLaMA-65B');
    }
  });
});
