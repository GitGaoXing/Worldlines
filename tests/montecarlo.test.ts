import { describe, expect, it } from 'vitest';
import * as proto from '../prototype/world_v1.mjs';
import { BY_YEAR_MILESTONES, BY_YEAR_YEARS, FORECAST_MILESTONES, quantile, runForecast, spearman, toPrototypeJson } from '../src/forecast/montecarlo';
import { T_END } from '../src/data/priors';

type ProtoParams = Record<string, number | boolean>;
const P = proto as unknown as {
  mulberry32: (seed: number) => () => number;
  sampleParams: (rng: () => number, over?: object) => ProtoParams;
  run: (p: ProtoParams) => { ms: Record<string, number> };
  pct: (arr: number[], q: number) => number;
};

describe('stat helpers', () => {
  it('quantile equals the prototype pct', () => {
    const r = P.mulberry32(3);
    const v = Array.from({ length: 101 }, () => r() * 100);
    for (const q of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) expect(quantile(v, q)).toBe(P.pct(v, q));
    expect(quantile(new Float64Array(v), 0.37)).toBe(P.pct(v, 0.37));
    expect(quantile([], 0.5)).toBeNaN();
  });

  it('spearman is ±1 for monotone data', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBe(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBe(-1);
  });
});

describe('runForecast', () => {
  const N = 300, SEED = 7;
  const rep = runForecast({ n: N, seed: SEED, powerDelayRuns: 0, conditionalRuns: 0 });
  const r = P.mulberry32(SEED);
  const protoRuns = Array.from({ length: N }, () => { const p = P.sampleParams(r); return { p, ms: P.run(p).ms }; });
  const date = (ms: Record<string, number>, k: string): number => (ms[k] === undefined ? T_END + 1 : ms[k]);

  it('milestone quantiles equal those from 300 prototype runs', () => {
    for (const k of FORECAST_MILESTONES) {
      const v = protoRuns.map((x) => date(x.ms, k));
      const qs = [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => P.pct(v, q));
      expect(rep.details.milestonesRaw[k].q, k).toEqual(qs);
      expect(rep.milestones[k].p50, k).toBe(+qs[2].toFixed(1));
      expect(rep.details.milestonesRaw[k].reached).toBe(v.filter((x) => x <= T_END).length / N);
    }
  });

  it('byYear and per-run data are consistent with the prototype runs', () => {
    for (const k of BY_YEAR_MILESTONES) {
      const v = protoRuns.map((x) => date(x.ms, k));
      expect(rep.details.byYearRaw[k]).toEqual(BY_YEAR_YEARS.map((y) => v.filter((x) => x < y + 1).length / N));
    }
    expect(rep.runs.params).toHaveLength(N);
    for (let i = 0; i < N; i++) {
      const a = protoRuns[i].ms.AR;
      const b = rep.runs.dates.AR[i];
      if (a === undefined) expect(b).toBeNaN(); else expect(b).toBe(a);
    }
  });

  it('prototype-shaped JSON has the prototype key order', () => {
    expect(Object.keys(toPrototypeJson(rep))).toEqual(['N', 'seed', 'milestones', 'byYear', 'signposts', 'signpostTable', 'power', 'conditional', 'sensitivity']);
    expect(Object.keys(rep.signposts)).toEqual(['全部', 'AR ≤ 2029', 'AR 2030–2032', 'AR ≥ 2033']);
  });

  it('reports progress up to the total', () => {
    let last = [0, 0];
    runForecast({ n: 20, seed: 1, powerDelayRuns: 5, conditionalRuns: 2, onProgress: (d, t) => { last = [d, t]; } });
    // 20 条主推演 + 5 条电力推迟 + 条件推演 2 条 × 6 组（v1.5 加了“θ = 1（部署照 v1.4）”一组，原来 5 组）
    expect(last).toEqual([37, 37]);
  });
});
