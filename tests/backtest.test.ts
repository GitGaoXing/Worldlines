import { describe, expect, it } from 'vitest';
import { createRng } from '../src/sim/rng';
import { CATS, LH_GROWTH0, P0_GW, PRIORS, PSI0, sampleParams, T0 } from '../src/data/priors';
import {
  DEFAULT_WORLD_START, initWorld, makeWorldStart, observeWorld, runWorldLine, stepWorld, stepWorldInPlace, worldLineEnded,
} from '../src/sim/world';
import {
  ACTUAL_2026, PRIOR_2019_KEPT, PRIOR_2019_REPLACED, PRIORS_2019, SENSITIVITY_2019, START_2019, worldStart2019Spec,
} from '../src/data/backtest2019';
import {
  anyObservedMiss, evaluateIndicators, INDICATOR_CLASSES, INDICATORS, summarizeClass, judge, quantileOf, rankOf, runBacktest, sensitivitySetup, START_2019_WORLD,
  type IndicatorResult,
} from '../src/forecast/backtest';

const ASOF_RE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

describe('WorldStart: the default start is bit-identical', () => {
  // 显式构造一个与默认值相同的起点（新对象，不是同一个引用）
  const explicit = makeWorldStart({
    label: 'explicit 2027', t0: T0, p0GW: P0_GW, can0: CATS.map((c) => c.can0), done0: CATS.map((c) => c.done0), lhGrowth0: LH_GROWTH0, psi0: PSI0,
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
    expect(results.filter((r) => r.indicator.kind === 'pending').map((r) => r.indicator.id).sort()).toEqual(['launchCost', 'starlink']);
  });

  it('indicators carry the agreed classes', () => {
    const byClass = (c: string): string[] => INDICATORS.filter((i) => i.kind === c).map((i) => i.id);
    expect(byClass('observed')).toEqual(['horizon', 'computeStock', 'capex', 'aiPower2027']);
    expect(byClass('consistency')).toEqual(['aR2027', 'aCog2027', 'speedup2027']);
    expect(byClass('reference')).toEqual(['trainingRun']);
    expect(byClass('pending')).toEqual(['launchCost', 'starlink']);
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
});
