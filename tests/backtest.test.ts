import { describe, expect, it } from 'vitest';
import { createRng } from '../src/sim/rng';
import { CATS, LH_GROWTH0, P0_GW, PRIORS, PSI0, sampleParams, T0 } from '../src/data/priors';
import {
  DEFAULT_WORLD_START, initWorld, makeWorldStart, observeWorld, researchSpeedup, runWorldLine, stepWorld, stepWorldInPlace, worldLineEnded,
} from '../src/sim/world';
import {
  ACTUAL_2026, FALCON_2019, FALCON_2026, PRIOR_2019_KEPT, PRIOR_2019_REPLACED, PRIORS_2019, SENSITIVITY_2019, STANDALONE_SEED_SALT,
  STARLINK_BACKTEST, STARLINK_CAPACITY_BACKTEST, STARLINK_LAUNCHED_BY_GEN, STARLINK_OPERATING_SATS, STARLINK_SUBSCRIBERS_TABLE, START_2019,
  worldStart2019Spec,
} from '../src/data/backtest2019';
import {
  anyObservedMiss, drawRange, evaluateIndicators, falconCostInputs, falconMidDraw, fitStarlinkByCount, INDICATOR_CLASSES, INDICATORS,
  launchCostSample, projectStarlinkByCount, rangeMid, starlinkByCountPointForecast, starlinkByCountSample, summarizeClass, judge, quantileOf, rankOf, runBacktest,
  sensitivitySetup, START_2019_WORLD, fitStarlinkCapacity, linearAt, projectStarlinkCapacity, starlinkCapacityIndexAt,
  starlinkCapacityPointForecast, starlinkCapacitySample, starlinkCapacitySetups,
  type IndicatorResult,
} from '../src/forecast/backtest';
import { starshipCostPerKgFrom } from '../src/sim/launch';
import { fitLogisticFromSeries, fitLogisticWithCapacity, seriesValueAt } from '../src/sim/companies';
import { START } from '../src/data/start2027';

const ASOF_RE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

describe('WorldStart: the default start is bit-identical', () => {
  // 显式构造一个与默认值相同的起点（新对象，不是同一个引用）
  const explicit = makeWorldStart({
    label: 'explicit 2027', t0: T0, p0GW: P0_GW, can0: CATS.map((c) => c.can0), done0: CATS.map((c) => c.done0), lhGrowth0: LH_GROWTH0, psi0: PSI0, paradigmInit: true,
  });

  it.each([1, 42, 20270101])('runWorldLine with/without an explicit default start (seed %i, 3 lines)', (seed) => {
    const rng = createRng(seed);
    for (let i = 0; i < 3; i++) {
      const p = sampleParams(rng);
      const a = runWorldLine(p, { record: true });
      const b = runWorldLine(p, { record: true, start: DEFAULT_WORLD_START });
      const c = runWorldLine(p, { record: true, start: explicit });
      expect(b).toEqual(a);
      expect(c).toEqual(a);
      for (const k of Object.keys(a.ms)) expect((c.ms as Record<string, number>)[k]).toBe((a.ms as Record<string, number>)[k]);
    }
  });

  it('step-by-step states and observations are identical', () => {
    const p = sampleParams(createRng(7));
    const s1 = initWorld(p), s2 = initWorld(p, explicit);
    expect(s2).toEqual(s1);
    let s3 = initWorld(p, explicit);
    while (!worldLineEnded(s1, 2060)) {
      expect(observeWorld(s2, p, undefined, { start: explicit })).toEqual(observeWorld(s1, p));
      stepWorldInPlace(s1, p);
      stepWorldInPlace(s2, p, undefined, { start: explicit });
      s3 = stepWorld(s3, p, undefined, { start: explicit });
    }
    expect(s2).toEqual(s1);
    expect(s3).toEqual(s1);
  });

  it('a different start actually changes the trajectory', () => {
    const p = sampleParams(createRng(7));
    const s = initWorld(p, START_2019_WORLD);
    expect(s.t).toBe(2019);
    expect(s.aHat).toEqual(START_2019_WORLD.done0);
    expect(START_2019_WORLD.lnPEarth).toBeCloseTo(Math.log(1e6 / START_2019.aiPowerGW.value), 12);
    expect(() => makeWorldStart({ ...worldStart2019Spec(), can0: [0.1] })).toThrow();
  });
});

describe('2019 backtest run', () => {
  it('is deterministic for a seed', () => {
    const a = runBacktest({ n: 30, seed: 20190101 });
    const b = runBacktest({ n: 30, seed: 20190101 });
    expect(b.lines).toEqual(a.lines);
    const c = runBacktest({ n: 30, seed: 5 });
    expect(c.lines[0].atEnd.G).not.toBe(a.lines[0].atEnd.G);
  });

  it('ends at 2027.0 and reads 2026.0 a year earlier', () => {
    const { lines } = runBacktest({ n: 5, seed: 1 });
    for (const l of lines) {
      expect(l.atEnd.t).toBeCloseTo(2027, 6);
      expect(l.atLastYear.t).toBeCloseTo(2026, 6);
      expect(l.atEnd.aiPowerGW).toBeGreaterThanOrEqual(l.atLastYear.aiPowerGW);
    }
  });

  it('the indicator registry returns finite values on a 200-line run', () => {
    const results = evaluateIndicators(runBacktest({ n: 200, seed: 20190101 }));
    expect(new Set(INDICATORS.map((i) => i.id)).size).toBe(INDICATORS.length);
    for (const r of results) {
      if (r.indicator.kind === 'pending') {
        expect(r.values).toBeNull();
        expect(r.verdict).toBeNull();
        expect(Number.isFinite(r.indicator.actual.value)).toBe(true);
        continue;
      }
      expect(r.values).toHaveLength(200);
      for (const v of r.values!) expect(Number.isFinite(v), r.indicator.id).toBe(true);
      const v = r.verdict!;
      for (const x of [v.p10, v.p50, v.p90, v.rank, v.gap, v.ratio]) expect(Number.isFinite(x)).toBe(true);
      expect(v.p10).toBeLessThanOrEqual(v.p50);
      expect(v.p50).toBeLessThanOrEqual(v.p90);
    }
    // M2 第二波：入轨成本和 Starlink 不再是 pending
    expect(results.filter((r) => r.indicator.kind === 'pending')).toEqual([]);
  });

  it('indicators carry the agreed classes', () => {
    const byClass = (c: string): string[] => INDICATORS.filter((i) => i.kind === c).map((i) => i.id);
    // Starlink 订户的实际值是观测 → observed；入轨成本的实际值是第三方估计 → reference
    // v1.4 加“2027 年前没到 AR”（世界线占比 ≥ 10% 即通过）
    expect(byClass('observed')).toEqual(['horizon', 'computeStock', 'capex', 'aiPower2027', 'notAR2027', 'starlink']);
    expect(byClass('consistency')).toEqual(['aR2027', 'aCog2027', 'speedup2027']);
    expect(byClass('reference')).toEqual(['trainingRun', 'launchCost', 'starlinkByCount']);
    expect(byClass('pending')).toEqual([]);
    expect(INDICATOR_CLASSES.map((c) => c.cls)).toEqual(['observed', 'consistency', 'reference', 'pending']);
    for (const c of INDICATOR_CLASSES) expect(c.explain.length).toBeGreaterThan(10);
  });

  it('every sensitivity option builds a valid prior table and start', () => {
    for (const alt of SENSITIVITY_2019) {
      const { priors, start } = sensitivitySetup(alt);
      expect(priors.map((s) => s.key)).toEqual(PRIORS.map((s) => s.key));
      expect(priors.map((s) => s.kind)).toEqual(PRIORS.map((s) => s.kind));
      expect(start.t0).toBe(2019);
      expect(alt.why.length).toBeGreaterThan(10);
    }
  });
});

describe('verdict logic on hand-made distributions', () => {
  const v100 = Array.from({ length: 100 }, (_, i) => i + 1);   // 1..100

  it('quantiles and rank', () => {
    expect(quantileOf(v100, 0.1)).toBeCloseTo(10.9, 12);
    expect(quantileOf(v100, 0.5)).toBeCloseTo(50.5, 12);
    expect(quantileOf(v100, 0.9)).toBeCloseTo(90.1, 12);
    expect(rankOf(v100, 50)).toBeCloseTo(0.495, 12);   // 49 个更小，1 个相等算一半
    expect(rankOf(v100, 0)).toBe(0);
    expect(rankOf(v100, 1000)).toBe(1);
  });

  it('inside, above and below', () => {
    const inside = judge(v100, 50, [40, 60]);
    expect(inside).toMatchObject({ inside: true, side: 'inside', gap: 0, ratio: 1, rangeOverlaps: true });
    const above = judge(v100, 95, [92, 99]);
    expect(above.inside).toBe(false);
    expect(above.side).toBe('above');
    expect(above.gap).toBeCloseTo(95 - 90.1, 12);
    expect(above.ratio).toBeCloseTo(95 / 90.1, 12);
    expect(above.rangeOverlaps).toBe(false);
    const below = judge(v100, 5, [3, 20]);
    expect(below.side).toBe('below');
    expect(below.gap).toBeCloseTo(5 - 10.9, 12);
    expect(below.rangeOverlaps).toBe(true);
    expect(judge(v100, 5).rangeOverlaps).toBeNull();
    // 端点算在区间内
    expect(judge([1, 1, 1, 1, 1], 1).inside).toBe(true);
  });

  it('exit code: only observed indicators count; consistency misses are summarized, not hidden', () => {
    const mk = (kind: 'observed' | 'consistency' | 'reference' | 'pending', inside: boolean | null, id: string = kind): IndicatorResult => ({
      indicator: { ...INDICATORS[0], id, kind },
      values: null,
      verdict: inside === null ? null : judge(v100, inside ? 50 : 500),
    });
    expect(anyObservedMiss([mk('observed', true), mk('consistency', false), mk('reference', false), mk('pending', null)])).toBe(false);
    expect(anyObservedMiss([mk('observed', true), mk('observed', false)])).toBe(true);
    const rs = [mk('observed', true), mk('consistency', true, 'c1'), mk('consistency', false, 'c2'), mk('consistency', true, 'c3'), mk('pending', null)];
    const con = summarizeClass(rs, 'consistency');
    expect([con.passed, con.judged]).toEqual([2, 3]);
    expect(con.failed.map((r) => r.indicator.id)).toEqual(['c2']);
    expect(summarizeClass(rs, 'pending').judged).toBe(0);
  });
});

describe('backtest2019.ts data', () => {
  const entries: [string, { asOf: string; source: string; note: string }][] = [
    ...Object.entries(START_2019),
    ...Object.entries(ACTUAL_2026),
    ...Object.entries(PRIOR_2019_REPLACED).map(([k, v]) => [`prior ${k}`, v!] as [string, { asOf: string; source: string; note: string }]),
    ...Object.entries(PRIOR_2019_KEPT).map(([k, v]) => [`kept ${k}`, v!] as [string, { asOf: string; source: string; note: string }]),
  ];

  it.each(entries)('%s has asOf, source and a note', (_name, d) => {
    expect(d.asOf).toMatch(ASOF_RE);
    expect(d.source.length).toBeGreaterThan(5);
    expect(d.note.length).toBeGreaterThan(5);
  });

  it('PRIORS_2019 keeps keys, order and kinds; structural priors are untouched', () => {
    expect(PRIORS_2019.map((s) => s.key)).toEqual(PRIORS.map((s) => s.key));
    expect(PRIORS_2019.map((s) => s.kind)).toEqual(PRIORS.map((s) => s.kind));
    const replaced = new Set(Object.keys(PRIOR_2019_REPLACED));
    expect([...replaced].sort()).toEqual(['H0', 'aR0', 'b0', 'gK0', 'prod0', 'winterStart']);
    for (let i = 0; i < PRIORS.length; i++) {
      if (!replaced.has(PRIORS[i].key)) expect(PRIORS_2019[i]).toBe(PRIORS[i]);
    }
  });

  it('ranges bracket their values', () => {
    for (const d of [...Object.values(START_2019), ...Object.values(ACTUAL_2026)] as { value: number; range?: [number, number] }[]) {
      if (d.range) {
        expect(d.range[0]).toBeLessThanOrEqual(d.value);
        expect(d.range[1]).toBeGreaterThanOrEqual(d.value);
      }
    }
  });

  it('the 2027 start speed-up datum matches what the 2027 priors imply (sampled, CES reading since v1.3.1)', () => {
    // 与原型打印的“起点软件研究提速倍数”同一个量（v1.3.1 起 CES 口径 researchSpeedup，起点 lnL_h = lnC = 0、m_L = 1/(1 − a_R0)）；
    // 先验改了而这个数据项没跟着改，这里会失败。
    const rng = createRng(20270101);
    const xs: number[] = [];
    for (let i = 0; i < 5000; i++) { const p = sampleParams(rng); xs.push(researchSpeedup(p, 0, 1 / (1 - p.aR0), 0)); }
    xs.sort((a, b) => a - b);
    const q = (f: number): number => xs[Math.round(f * (xs.length - 1))];
    const d = ACTUAL_2026.researchSpeedup2027;
    expect(Math.abs(q(0.5) - d.value)).toBeLessThan(0.03);
    expect(Math.abs(q(0.1) - d.range![0])).toBeLessThan(0.05);
    expect(Math.abs(q(0.9) - d.range![1])).toBeLessThan(0.08);
  });

  it('the 2027 research-automation datum is read from the 2027 prior', () => {
    const spec = PRIORS.find((x) => x.key === 'aR0');
    expect(spec?.kind).toBe('uniform');
    if (spec?.kind === 'uniform') expect(ACTUAL_2026.researchAutomation2027.range).toEqual([spec.min, spec.max]);
  });
});

describe('M2 backtest: Falcon 9 launch cost (reference)', () => {
  it('builds the game formula inputs from the 2019 cost structure and matches the hand formula', () => {
    const d = falconMidDraw();
    const ci = falconCostInputs(d);
    const T = FALCON_2019.listPrice.value * (1 - d.grossMargin);
    const V = (FALCON_2019.shares.stage1 + FALCON_2019.shares.fairing) * T;
    const hand = (V / d.reuses + d.refurbFraction * V + FALCON_2019.shares.stage2 * T + d.propellantUsd
      + (FALCON_2019.shares.launch * T * FALCON_2019.launches2018.value) / d.flightsPerYear) / FALCON_2019.payloadKg.value;
    expect(starshipCostPerKgFrom(ci)).toBeCloseTo(hand, 9);
    // 发射台数在公式里约掉
    expect(starshipCostPerKgFrom({ ...ci, pads: 7, padFixedUsdPerYear: (ci.padFixedUsdPerYear * ci.pads) / 7 })).toBeCloseTo(hand, 9);
    // 成本构成的份额和为 1
    const s = FALCON_2019.shares;
    expect(s.stage1 + s.stage2 + s.fairing + s.launch).toBeCloseTo(1, 12);
  });

  it('samples are deterministic, finite and inside the bounds implied by the input ranges', () => {
    const a = launchCostSample(500, 123), b = launchCostSample(500, 123);
    expect(Array.from(b)).toEqual(Array.from(a));
    expect(Array.from(launchCostSample(5, 124))).not.toEqual(Array.from(a.slice(0, 5)));
    const corner = (hiCost: boolean): number => starshipCostPerKgFrom(falconCostInputs({
      grossMargin: hiCost ? FALCON_2019.grossMargin.lo : FALCON_2019.grossMargin.hi,
      refurbFraction: hiCost ? FALCON_2019.refurbFraction.hi : FALCON_2019.refurbFraction.lo,
      propellantUsd: hiCost ? FALCON_2019.propellant.hi : FALCON_2019.propellant.lo,
      reuses: hiCost ? FALCON_2026.reuses.lo : FALCON_2026.reuses.hi,
      flightsPerYear: hiCost ? FALCON_2026.flightsPerYear.lo : FALCON_2026.flightsPerYear.hi,
    }));
    const lo = corner(false), hi = corner(true);
    for (const v of a) { expect(v).toBeGreaterThanOrEqual(lo); expect(v).toBeLessThanOrEqual(hi); }
  });

  it('range draws respect their distribution bounds; midpoints are arithmetic or geometric', () => {
    const rng = createRng(9);
    for (let i = 0; i < 200; i++) {
      const u = drawRange(FALCON_2019.grossMargin, rng), l = drawRange(FALCON_2019.refurbFraction, rng);
      expect(u).toBeGreaterThanOrEqual(0.2); expect(u).toBeLessThan(0.4);
      expect(l).toBeGreaterThanOrEqual(0.01); expect(l).toBeLessThan(0.1);
    }
    expect(rangeMid(FALCON_2019.grossMargin)).toBeCloseTo(0.3, 12);
    expect(rangeMid(FALCON_2026.reuses)).toBeCloseTo(Math.sqrt(25 * 37), 12);
  });

  it('is a reference indicator compared with a third-party estimate, not the list price', () => {
    const ind = INDICATORS.find((i) => i.id === 'launchCost')!;
    expect(ind.kind).toBe('reference');
    expect(ind.actual).toBe(ACTUAL_2026.launchCostPerKg);
    expect(ACTUAL_2026.launchCostPerKg.value).toBeLessThan(ACTUAL_2026.falconListPricePerKg2026.value / 3);
  });
});

describe('M2 backtest: Starlink subscribers by satellite count (superseded, kept as reference)', () => {
  it('series are sorted, positive and carry sources; the cutoff follows the declared rule', () => {
    for (const series of [STARLINK_SUBSCRIBERS_TABLE, STARLINK_OPERATING_SATS]) {
      for (let i = 0; i < series.length; i++) {
        const p = series[i];
        expect(p.value).toBeGreaterThan(0);
        expect(p.asOf).toMatch(ASOF_RE);
        expect(p.source).toMatch(/^https:\/\//);
        expect(['primary', 'secondary', 'estimate']).toContain(p.quality);
        expect(typeof p.opened).toBe('boolean');
        if (i > 0) expect(p.t).toBeGreaterThan(series[i - 1].t);
      }
    }
    expect(STARLINK_SUBSCRIBERS_TABLE).toHaveLength(22);
    expect(STARLINK_SUBSCRIBERS_TABLE[STARLINK_SUBSCRIBERS_TABLE.length - 1].value).toBe(ACTUAL_2026.starlinkSubscribers.value);
    // 规则：离目标至少 3.75 年（1,365 游戏日）的最后一个年末
    const { cutoff, target } = STARLINK_BACKTEST;
    expect(Number.isInteger(cutoff)).toBe(true);
    expect(target - cutoff).toBeGreaterThanOrEqual(3.75);
    expect(target - (cutoff + 1)).toBeLessThan(3.75);
    // 卫星数与游戏同一口径：2026-07-01 的 O 列 ≈ start2027 的在运行卫星数
    expect(seriesValueAt(STARLINK_OPERATING_SATS, 2026.496) / START.spacex.starlinkOperating.value).toBeCloseTo(1, 2);
  });

  it('the fit uses only points before the cutoff', () => {
    const base = fitStarlinkByCount(STARLINK_SUBSCRIBERS_TABLE, STARLINK_BACKTEST.cutoff);
    const tampered = STARLINK_SUBSCRIBERS_TABLE.map((p) => (p.t < STARLINK_BACKTEST.cutoff ? p : { ...p, value: p.value * 7 }));
    expect(fitStarlinkByCount(tampered, STARLINK_BACKTEST.cutoff)).toEqual(base);
    const used = STARLINK_SUBSCRIBERS_TABLE.filter((p) => p.t < STARLINK_BACKTEST.cutoff);
    expect(base.points).toBe(used.length);
    const raw = fitLogisticFromSeries(used);
    expect(base.r).toBe(raw.r);
    expect(base.tLast).toBe(used[used.length - 1].t);
    if (raw.K !== null && raw.K > 0) expect(base.subsPerSatellite! * seriesValueAt(STARLINK_OPERATING_SATS, base.tLast)).toBeCloseTo(raw.K, 3);
  });

  it('projection with constant capacity equals the closed-form logistic; no cap means pure exponential', () => {
    const flat = [{ t: 2000, value: 1000 }, { t: 2100, value: 1000 }];
    const fit = { cutoff: 2023, points: 7, r: 1.2, K: 5e6, subsPerSatellite: 5000, tLast: 2022.9, nLast: 1e6 };
    const dt = 2026.75 - 2022.9;
    const closed = 5e6 / (1 + (5e6 / 1e6 - 1) * Math.exp(-1.2 * dt));
    expect(projectStarlinkByCount(fit, 2026.75, flat)).toBeCloseTo(closed, 0);
    expect(projectStarlinkByCount({ ...fit, K: null, subsPerSatellite: null }, 2026.75, flat)).toBeCloseTo(1e6 * Math.exp(1.2 * dt), -2);
  });

  it('samples are deterministic and the point forecast sits inside the sampled range', () => {
    const a = starlinkByCountSample(300, 77), b = starlinkByCountSample(300, 77);
    expect(Array.from(b)).toEqual(Array.from(a));
    for (const v of a) expect(Number.isFinite(v) && v > 0).toBe(true);
    const p = starlinkByCountPointForecast().value;
    expect(p).toBeGreaterThan(quantileOf(a, 0.05));
    expect(p).toBeLessThan(quantileOf(a, 0.95));
    const ind = INDICATORS.find((i) => i.id === 'starlinkByCount')!;
    expect(ind.kind).toBe('reference');
    expect(Array.from(ind.sample!(50, 5))).toEqual(Array.from(starlinkByCountSample(50, 5 ^ STANDALONE_SEED_SALT.starlink)));
  });

  it('every sensitivity cutoff with at least three points can be fitted', () => {
    for (const c of STARLINK_BACKTEST.sensitivityCutoffs) {
      if (STARLINK_SUBSCRIBERS_TABLE.filter((p) => p.t < c).length < 3) continue;
      expect(Number.isFinite(starlinkByCountPointForecast(c).value)).toBe(true);
    }
  });
});

describe('M2 B round 2: Starlink cap by network capacity (observed, out of sample)', () => {
  it('launched-by-generation series are sorted, sourced and cumulative (non-decreasing)', () => {
    for (const series of [STARLINK_LAUNCHED_BY_GEN.v1, STARLINK_LAUNCHED_BY_GEN.v2mini]) {
      for (let i = 0; i < series.length; i++) {
        expect(series[i].asOf).toMatch(ASOF_RE);
        expect(series[i].source.startsWith('https://')).toBe(true);
        expect(series[i].quality).toBe('estimate');
        if (i > 0) { expect(series[i].t).toBeGreaterThan(series[i - 1].t); expect(series[i].value).toBeGreaterThanOrEqual(series[i - 1].value); }
      }
    }
    expect(linearAt(STARLINK_LAUNCHED_BY_GEN.v2mini, 2024.5)).toBeCloseTo((936 + 2918) / 2, 9);
  });

  it('the capacity index equals the operational count before V2 mini, and follows the declared weighting after', () => {
    for (const t of [2020.5, 2021.5, 2022.5, 2022.958]) {
      expect(starlinkCapacityIndexAt(t)).toBeCloseTo(seriesValueAt(STARLINK_OPERATING_SATS, t), 9);
    }
    const t = 2026.75, O = seriesValueAt(STARLINK_OPERATING_SATS, t);
    const v1 = linearAt(STARLINK_LAUNCHED_BY_GEN.v1, t), dtc = STARLINK_LAUNCHED_BY_GEN.snapshot.dtcInOrbit;
    const v2 = linearAt(STARLINK_LAUNCHED_BY_GEN.v2mini, t) - dtc;
    const w = STARLINK_CAPACITY_BACKTEST.weights;
    expect(starlinkCapacityIndexAt(t)).toBeCloseTo(O * (w.v1 * v1 + w.v2mini * v2 + w.dtc * dtc) / (v1 + v2 + dtc), 6);
    // 权重越大、扣掉 V1 离轨，指数越大
    expect(starlinkCapacityIndexAt(t, { v2miniWeight: 5 })).toBeGreaterThan(starlinkCapacityIndexAt(t));
    expect(starlinkCapacityIndexAt(t, { v1Loss: true })).toBeGreaterThan(starlinkCapacityIndexAt(t));
    expect(starlinkCapacityIndexAt(2022.5, { v1Loss: true })).toBe(starlinkCapacityIndexAt(2022.5));
  });

  it('the main fit uses only pre-cutoff subscriber points and the same game function', () => {
    const [main] = starlinkCapacitySetups();
    const base = fitStarlinkCapacity(STARLINK_SUBSCRIBERS_TABLE, main.cutoff, main.capacity);
    const tampered = STARLINK_SUBSCRIBERS_TABLE.map((p) => (p.t < main.cutoff ? p : { ...p, value: p.value * 7 }));
    expect(fitStarlinkCapacity(tampered, main.cutoff, main.capacity)).toEqual(base);
    const raw = fitLogisticWithCapacity(STARLINK_SUBSCRIBERS_TABLE.filter((p) => p.t < main.cutoff), main.capacity);
    expect(base.r).toBe(raw.r);
    expect(base.k).toBe(raw.k);
    expect(base.pairs).toBe(6);
  });

  it('setups: main is out of sample at 2023.0; only the Tbps check is marked in-sample', () => {
    const setups = starlinkCapacitySetups();
    expect(setups.map((x) => x.id)).toEqual(['main', 'v2w3', 'v2w5', 'tbps', 'v1loss']);
    expect(setups.filter((x) => x.inSample).map((x) => x.id)).toEqual(['tbps']);
    for (const x of setups) if (!x.inSample) expect(x.cutoff).toBe(STARLINK_BACKTEST.cutoff);
  });

  it('samples are deterministic; the indicator wires to the main setup', () => {
    const a = starlinkCapacitySample(200, 11), b = starlinkCapacitySample(200, 11);
    expect(Array.from(b)).toEqual(Array.from(a));
    for (const v of a) expect(Number.isFinite(v) && v > 0).toBe(true);
    const p = starlinkCapacityPointForecast().value;
    expect(p).toBeGreaterThan(quantileOf(a, 0.02));
    expect(p).toBeLessThan(quantileOf(a, 0.98));
    const ind = INDICATORS.find((i) => i.id === 'starlink')!;
    expect(ind.kind).toBe('observed');
    expect(Array.from(ind.sample!(40, 3))).toEqual(Array.from(starlinkCapacitySample(40, 3 ^ STANDALONE_SEED_SALT.starlink)));
  });

  it('projection with constant capacity equals the closed-form logistic', () => {
    const flat = [{ t: 2000, value: 1000 }, { t: 2100, value: 1000 }];
    const fit = { cutoff: 2023, pairs: 6, r: 1.2, k: 5000, tLast: 2022.9, nLast: 1e6 };
    const dt = 2026.75 - 2022.9, K = 5e6;
    expect(projectStarlinkCapacity(fit, flat)).toBeCloseTo(K / (1 + (K / 1e6 - 1) * Math.exp(-1.2 * dt)), 0);
  });
});
