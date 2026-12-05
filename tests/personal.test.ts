import { describe, expect, it } from 'vitest';
import { runEnsemble } from '../src/forecast/ensemble';
import { normalizeMix, personalCrossingDates, personalView, signpostsFor } from '../src/forecast/personal';
import { milestoneQuantiles, summarize } from '../src/forecast/summary';

describe('personal view', () => {
  const ens = runEnsemble(80, 5, { tEnd: 2100 });
  const sm = summarize(ens, null, { sensitivity: false });

  it('a single-category mix equals that category’s own curves and C milestone', () => {
    for (let j = 0; j < 6; j++) {
      const mix = [0, 0, 0, 0, 0, 0];
      mix[j] = 3;                                                  // 归一化后为 1
      const v = personalView(ens, mix);
      const aHat = sm.bands!.series[`aHat${j}` as 'aHat0'], target = sm.bands!.series[`target${j}` as 'target0'];
      expect(v.displaced.p50).toEqual(aHat.p50);
      expect(v.displaced.p10).toEqual(aHat.p10);
      expect(v.capable.p90).toEqual(target.p90);
      // 50% 日期逐条等于 C_j
      const d = personalCrossingDates(ens, mix, 0.5);
      const c = ens.milestones[`C${j}` as 'C0'];
      for (let i = 0; i < ens.n; i++) expect(d[i], `cat ${j} run ${i}`).toBe(Number.isNaN(c[i]) ? Infinity : c[i]);
      const half = v.thresholds.find((x) => x.level === 0.5)!;
      const q = milestoneQuantiles(ens, `C${j}` as 'C0', null, [0.1, 0.25, 0.5, 0.75, 0.9]);
      expect([half.dates.p10, half.dates.p25, half.dates.p50, half.dates.p75, half.dates.p90]).toEqual(q);
      expect(half.notReached).toBeCloseTo(1 - sm.milestones[`C${j}` as 'C0'].reached, 12);
      expect(v.categories[j].half.p50).toEqual(sm.milestones[`C${j}` as 'C0'].p50);
    }
  });

  it('a 50/50 mix crosses 50% between the two categories’ dates; levels are ordered', () => {
    const d = personalCrossingDates(ens, [1, 0, 0, 0, 1, 0], 0.5);
    const a = ens.milestones.C0, b = ens.milestones.C4;
    for (let i = 0; i < ens.n; i++) {
      const x = Number.isNaN(a[i]) ? Infinity : a[i], y = Number.isNaN(b[i]) ? Infinity : b[i];
      expect(d[i]).toBeGreaterThanOrEqual(Math.min(x, y) - 1e-9);
      expect(d[i]).toBeLessThanOrEqual(Math.max(x, y) + 1e-9);
    }
    const d25 = personalCrossingDates(ens, [1, 2, 1, 0, 1, 1], 0.25), d75 = personalCrossingDates(ens, [1, 2, 1, 0, 1, 1], 0.75);
    for (let i = 0; i < ens.n; i++) expect(d25[i]).toBeLessThanOrEqual(d75[i]);
  });

  it('weights are respected', () => {
    const w = new Float64Array(ens.n);
    w[3] = 1;
    const v = personalView(ens, [0, 1, 0, 0, 0, 0], w);
    expect(v.thresholds[1].dates.p10).toBe(v.thresholds[1].dates.p90);
  });

  it('normalises and rejects bad mixes', () => {
    expect(normalizeMix([1, 1, 0, 0, 0, 2])).toEqual([0.25, 0.25, 0, 0, 0, 0.5]);
    expect(() => normalizeMix([1, -1, 0, 0, 0, 1])).toThrow();
    expect(() => normalizeMix([0, 0, 0, 0, 0, 0])).toThrow();
    expect(() => normalizeMix([1, 2])).toThrow();
    expect(() => normalizeMix([1, NaN, 0, 0, 0, 0])).toThrow();
  });

  it('signposts follow the mix', () => {
    expect(signpostsFor([1, 1, 0, 0, 0, 0])[0].id).toBe('horizon');
    expect(signpostsFor([0, 0, 0, 0, 1, 1])[0].id).toBe('robots');
    const lic = signpostsFor([0, 0, 1, 1, 0, 0]);
    expect(lic.map((s) => s.id)).toContain('deployment');
    expect(lic.find((s) => s.id === 'deployment')!.why).toContain('倍');
    for (const s of signpostsFor([1, 1, 1, 1, 1, 1])) {
      expect(s.why).not.toMatch(/投资|买入|卖出|建议你/);
    }
  });
});
