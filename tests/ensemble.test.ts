import { describe, expect, it } from 'vitest';
import {
  buildGrid, crossingTime, CROSS_LEVELS, ensembleBytes, ensembleTransferables, MILESTONE_KEYS, mergeEnsembles, paramsAt,
  sampleEnsemble, SERIES_KEYS, seriesValue, simulateEnsemble, SNAPSHOT_KEYS, SWITCH_KEYS,
} from '../src/forecast/ensemble';
import { BY_YEAR_MILESTONES, BY_YEAR_YEARS, FORECAST_MILESTONES, runForecast, SENSITIVITY_SETS, spearman } from '../src/forecast/montecarlo';
import { effectiveSampleSize, weightedQuantile, weightedQuantiles, weightedSpearman } from '../src/forecast/stats';
import { summarize } from '../src/forecast/summary';
import { quantile } from '../src/forecast/montecarlo';
import { runWorldLine } from '../src/sim/world';
import { T_END } from '../src/data/priors';

describe('weighted statistics', () => {
  it('equal weights reproduce the type-7 quantile', () => {
    const v = [5, 1, 4, 2, 3, 9, 7];
    for (const q of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      expect(weightedQuantile(v, null, q)).toBeCloseTo(quantile(v, q), 12);
      expect(weightedQuantile(v, v.map(() => 2.5), q)).toBeCloseTo(quantile(v, q), 12);
    }
  });

  it('integer weights behave like repeated points at the ends, zero weights drop out', () => {
    // 权重 [1, 0, 3]：点 2 不参与；p 位置为 0 和 1/(4−3)=1 → 中位在 1 和 3 之间按 p 插值
    expect(weightedQuantile([1, 2, 3], [1, 0, 3], 0)).toBe(1);
    expect(weightedQuantile([1, 2, 3], [1, 0, 3], 1)).toBe(3);
    // 三点 [10, 20, 30]，权重 [1, 2, 1]：p = 0, 1/(4−2)=0.5, 3/(4−1)=1 → q=0.5 落在 20
    expect(weightedQuantile([10, 20, 30], [1, 2, 1], 0.5)).toBe(20);
    expect(weightedQuantile([10, 20, 30], [1, 2, 1], 0.25)).toBe(15);
    expect(weightedQuantile([], null, 0.5)).toBeNaN();
    expect(weightedQuantile([7], [3], 0.3)).toBe(7);
  });

  it('+Infinity marks the unreached mass', () => {
    const v = [1, 2, Infinity, Infinity];
    expect(weightedQuantile(v, null, 1 / 3)).toBe(2);
    expect(weightedQuantile(v, null, 0.5)).toBe(Infinity);
    expect(weightedQuantile(v, null, 0.2)).toBeCloseTo(1.6, 12);
  });

  it('effective sample size', () => {
    expect(effectiveSampleSize([1, 1, 1, 1])).toBe(4);
    expect(effectiveSampleSize([1, 0, 0, 0])).toBe(1);
    expect(effectiveSampleSize([0.5, 0.5, 0, 0])).toBe(2);
    expect(effectiveSampleSize([0, 0])).toBe(0);
  });

  it('weighted Spearman equals the prototype spearman under equal weights (ties included)', () => {
    const x = [3, 1, 1, 5, 2, 2, 9, 0], y = [2, 2, 7, 1, Infinity, Infinity, 3, 4];
    const yp = y.map((v) => (v === Infinity ? 2201 : v));
    expect(weightedSpearman(x, y, null)).toBe(spearman(x, yp));
  });
});

describe('ensemble', () => {
  const N = 300, SEED = 7;
  const params = sampleEnsemble(N, SEED);
  const ens = simulateEnsemble(params);
  const rf = runForecast({ n: N, seed: SEED, powerDelayRuns: 0, conditionalRuns: 0 });

  it('samples the same parameters as runForecast', () => {
    expect(params).toEqual(rf.runs.params);
    // v1.6：范式轴的参数（parC、parInitA、parInitT、parSched）不进参数列，paramsAt 只还原标量参数
    const scalar = (p: object): object => Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith('par')));
    for (const i of [0, 17, 299]) expect(paramsAt(ens, i)).toEqual(scalar(params[i]));
    expect(params[0].parSched).toBeDefined();
  });

  it('milestones and snapshots equal runWorldLine', () => {
    for (let i = 0; i < N; i += 7) {
      const ms = runWorldLine(params[i]).ms;
      const check = (v: number | undefined, got: number, label: string): void => {
        if (v === undefined) expect(got, label).toBeNaN(); else expect(got, label).toBe(v);
      };
      for (const k of MILESTONE_KEYS) check(ms[k], ens.milestones[k][i], `${i} ${k}`);
      for (const k of SNAPSHOT_KEYS) check(ms[k], ens.snapshots[k][i], `${i} ${k}`);
    }
  });

  it('grid: quarterly to 2045, yearly to 2100, five-yearly after, strictly before tEnd', () => {
    const g = buildGrid(2200);
    expect(g.weeks.length).toBe(147);
    expect(Array.from(g.t.slice(0, 3))).toEqual([2027, 2027.25, 2027.5]);
    expect(g.t[72]).toBe(2045);
    expect(g.t[73]).toBe(2046);
    expect(g.t[127]).toBe(2100);
    expect(g.t[128]).toBe(2105);
    expect(g.t[146]).toBe(2195);
    expect(buildGrid(2060).weeks.length).toBe(87);
    expect(ens.grid.weeks.length).toBe(147);
  });

  it('per-category crossings: level 0.5 equals the C milestones exactly', () => {
    const l50 = CROSS_LEVELS.indexOf(0.5);
    for (let i = 0; i < N; i++) for (let j = 0; j < 6; j++) {
      const c = ens.milestones[`C${j}` as 'C0'][i];
      const x = crossingTime(ens, i, j, l50);
      if (Number.isNaN(c)) expect(x).toBeNaN(); else expect(x).toBe(c);
    }
  });

  it('lines that end early are frozen at their last step', () => {
    const nG = ens.grid.t.length;
    let checked = 0;
    for (let i = 0; i < N; i++) {
      if (!(ens.endT[i] < T_END - 1)) continue;
      const gLast = ens.grid.t.findIndex((t) => t > ens.endT[i]);
      if (gLast < 0 || gLast >= nG - 1) continue;
      for (const k of SERIES_KEYS) expect(ens.series[k][i * nG + nG - 1]).toBe(ens.series[k][i * nG + gLast]);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('merge of two halves equals the whole; survives structuredClone', () => {
    const small = sampleEnsemble(20, 3);
    const whole = simulateEnsemble(small, { tEnd: 2050 });
    const merged = mergeEnsembles([simulateEnsemble(small.slice(0, 9), { tEnd: 2050 }), simulateEnsemble(small.slice(9), { tEnd: 2050 })]);
    expect(merged).toEqual(whole);
    const cloned = structuredClone(whole);
    expect(cloned).toEqual(whole);
    expect(cloned.series.G).toBeInstanceOf(Float32Array);
    const bufs = ensembleTransferables(whole);
    expect(bufs.length).toBe(4 + MILESTONE_KEYS.length + SWITCH_KEYS.length + SNAPSHOT_KEYS.length + SERIES_KEYS.length + Object.keys(whole.params).length);
    expect(ensembleBytes(whole)).toBe(bufs.reduce((s, b) => s + b.byteLength, 0));
    expect(() => mergeEnsembles([whole, simulateEnsemble(small.slice(0, 2), { tEnd: 2040 })])).toThrow();
  });

  it('series values in natural units', () => {
    const p = params[0];
    const v = seriesValue(ens, 'log10HorizonH', 0, 0);
    expect(v / p.H0).toBeCloseTo(1, 6);                // G = 0 在第 0 周；Float32 存储，比相对误差
    expect(seriesValue(ens, 'log10AiPowerGW', 0, 0) / 35).toBeCloseTo(1, 6);
  });

  describe('summarize reproduces runForecast (uniform weights, n=300, seed 7, tEnd 2200)', () => {
    const sm = summarize(ens);

    it('milestones', () => {
      for (const k of FORECAST_MILESTONES) {
        const a = rf.milestones[k], raw = rf.details.milestonesRaw[k], b = sm.milestones[k];
        expect(b.reached.toFixed(3), k).toBe(a.reached.toFixed(3));
        expect(+b.reached.toFixed(3)).toBe(a.reached);
        const maxReached = Math.max(...Array.from(ens.milestones[k]).filter((x) => !Number.isNaN(x)));
        (['p10', 'p25', 'p50', 'p75', 'p90'] as const).forEach((q, qi) => {
          if (Number.isNaN(b[q])) expect(raw.q[qi], `${k} ${q}`).toBeGreaterThan(maxReached);   // 原型在向 2201 插值
          else expect(+b[q].toFixed(1), `${k} ${q}`).toBe(a[q]);
        });
      }
    });

    it('by-year table', () => {
      const yi = BY_YEAR_YEARS.map((y) => sm.byYear.years.indexOf(y));
      for (const k of BY_YEAR_MILESTONES) expect(yi.map((i) => sm.byYear.rows[k][i])).toEqual(rf.details.byYearRaw[k]);
    });

    it('signposts', () => {
      for (const [name, row] of Object.entries(rf.signposts)) {
        const s = sm.signposts[name];
        expect(+s.share.toFixed(3), name).toBe(row.share);
        const dec: Record<string, number> = { dblDays2027: 0, h2027: 0, h2028: 0, softOOM2027: 2, power2028: 0, power2030: 0, cog2028: 3, cog2030: 2 };
        for (const [key, d] of Object.entries(dec)) {
          const mine = (s[key as keyof typeof s] as number[]).map((x) => +x.toFixed(d));
          expect(mine, `${name} ${key}`).toEqual(row[key as keyof typeof row]);
        }
      }
    });

    it('sensitivity', () => {
      for (const [target] of SENSITIVITY_SETS) {
        expect(sm.sensitivity[target], target).toEqual(rf.details.sensitivityRaw[target]);
      }
    });

    it('take-off gaps', () => {
      expect(sm.takeoff.explosiveShare).toBe(rf.details.explosiveShare);
      for (const k of ['arToAsi', 'arToAsiExplosive', 'arToAsiNonExplosive', 'agiToCog50'] as const) {
        sm.takeoff[k].forEach((x, i) => expect(x).toBeCloseTo(rf.details[k][i], 9));
      }
    });

    it('bands and parameter intervals are ordered', () => {
      const b = sm.bands!.series.aCog;
      for (let g = 0; g < b.p50.length; g++) {
        expect(b.p10[g]).toBeLessThanOrEqual(b.p50[g]);
        expect(b.p50[g]).toBeLessThanOrEqual(b.p90[g]);
      }
      // 分位数在 log10 空间里取（序列按 log10 存），所以期望值也在 log10 空间里插值再还原；直接对 H0 取分位数会差一个几何/算术插值的小量。
      expect(sm.bands!.series.log10HorizonH.p50[0]).toBeCloseTo(Math.pow(10, quantile(params.map((p) => Math.log10(p.H0)), 0.5)), 3);
      expect(sm.params.H_AR.p50).toBeCloseTo(quantile(params.map((p) => p.H_AR), 0.5), 6);
      expect(sm.params.winter.mean).toBeCloseTo(params.filter((p) => p.winter).length / N, 12);
      expect(sm.ess).toBe(N);
    });

    it('weights matter: a 0/1 weight equals summarizing the subset', () => {
      const w = new Float64Array(N);
      for (let i = 0; i < N; i++) w[i] = ens.params.explosive[i] > 1 ? 1 : 0;
      const sw = summarize(ens, w, { bands: false, sensitivity: false });
      const sub = Array.from(ens.milestones.AR).filter((_, i) => w[i] === 1).map((x) => (Number.isNaN(x) ? Infinity : x));
      expect(sw.milestones.AR.p50).toBeCloseTo(weightedQuantiles(sub, null, [0.5])[0], 12);
      expect(sw.takeoff.explosiveShare).toBe(1);
    });
  });
});
