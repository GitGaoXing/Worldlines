import { describe, expect, it } from 'vitest';
import { PRIORS } from '../src/data/priors';
import { runEnsemble, sampleEnsemble } from '../src/forecast/ensemble';
import { milestoneQuantiles, summarize } from '../src/forecast/summary';
import { applyBeliefs, chooseBeliefs, cleanBeliefs } from '../src/ui/forecast/beliefs';
import { exactCdf, milestoneRows, sensitivityRanking, yearDomain } from '../src/ui/forecast/liveAdapter';
import { defaultSettings, sanitizeSettings } from '../src/ui/forecast/storage';
import { toPercents } from '../src/ui/forecast/PersonalPanel';

describe('belief sliders', () => {
  const specs = chooseBeliefs(PRIORS);

  it('picks continuous priors plus the bernoulli switches, all present in PRIORS', () => {
    const keys = new Set(PRIORS.map((p) => p.key as string));
    expect(specs.filter((s) => s.kind !== 'probability').length).toBe(5);
    for (const s of specs) expect(keys.has(s.key)).toBe(true);
    expect(specs.filter((s) => s.kind === 'probability').map((s) => s.key)).toEqual(PRIORS.filter((p) => p.kind === 'bernoulli').map((p) => p.key));
  });

  it('a renamed key drops out instead of breaking, and the ranking fills the gap', () => {
    // v1.4：排第一的候选是研究自动化斜率 v（v1.3.1 是 H_AR）
    const renamed = PRIORS.map((p) => (p.key === 'v' ? { ...p, key: 'v_renamed' as typeof p.key } : p));
    const s = chooseBeliefs(renamed, ['aX']);
    expect(s.some((x) => x.key === 'v')).toBe(false);
    expect(s.filter((x) => x.kind !== 'probability').length).toBe(5);
  });

  it('keeps keys, order and kinds, so the random stream is unchanged', () => {
    const cont = specs.find((s) => s.kind === 'logCenter')!;
    const prob = specs.find((s) => s.kind === 'probability')!;
    const beliefs = { [cont.key]: cont.min, [prob.key]: 0.9 };
    const mod = applyBeliefs(PRIORS, beliefs);
    expect(mod.map((p) => [p.key, p.kind])).toEqual(PRIORS.map((p) => [p.key, p.kind]));
    const a = sampleEnsemble(200, 11), b = sampleEnsemble(200, 11, { priors: mod });
    const untouched = PRIORS.filter((p) => p.key !== cont.key && p.key !== prob.key && p.kind !== 'fixed').map((p) => p.key);
    for (let i = 0; i < a.length; i++) {
      for (const k of untouched) expect(b[i][k], `${k} line ${i}`).toBe(a[i][k]);
      // 对数正态改中位：同一个随机数，按同一倍数缩放
      const ratio = (b[i][cont.key as 'v'] as number) / (a[i][cont.key as 'v'] as number);
      expect(ratio).toBeCloseTo(cont.min / cont.defaultValue, 9);
    }
  });

  it('cleanBeliefs drops defaults and unknown keys, clamps to the range', () => {
    const s = specs[0];
    expect(cleanBeliefs({ [s.key]: s.defaultValue, nope: 3 }, specs)).toEqual({});
    expect(cleanBeliefs({ [s.key]: s.max * 10 }, specs)).toEqual({ [s.key]: s.max });
  });
});

describe('live adapter', () => {
  const e = runEnsemble(120, 3, { tEnd: 2060 });
  const s = summarize(e, null, { bands: false });

  it('exact CDF matches the weighted quantiles and ends at the reached share', () => {
    const w = new Float64Array(e.n).map((_, i) => 1 + (i % 4));
    const pts = exactCdf(e.milestones.AR, w, 2027, 2060, 10_000);
    const q = milestoneQuantiles(e, 'AR', w, [0.5])[0];
    // 中位数处 CDF 跨过 0.5
    const below = pts.filter((p) => p.t < q - 1e-6).pop()!;
    const above = pts.find((p) => p.t > q + 1e-6)!;
    expect(below.p).toBeLessThanOrEqual(0.5 + 1e-9);
    expect(above.p).toBeGreaterThanOrEqual(0.5 - 1e-9);
    for (let i = 1; i < pts.length; i++) { expect(pts[i].t).toBeGreaterThanOrEqual(pts[i - 1].t); expect(pts[i].p).toBeGreaterThanOrEqual(pts[i - 1].p); }
    const W = w.reduce((a, b) => a + b, 0);
    let reached = 0;
    for (let i = 0; i < e.n; i++) if (!Number.isNaN(e.milestones.AR[i])) reached += w[i];
    expect(pts[pts.length - 1]).toEqual({ t: 2060, p: reached / W });
  });

  it('maps unreached quantiles to +Infinity and keeps the axis finite', () => {
    const rows = milestoneRows(s, ['K2', 'AR']);
    expect(rows.every((r) => !Number.isNaN(r.p50))).toBe(true);
    const d = yearDomain(rows, 2027, 2060);
    expect(Number.isFinite(d[1])).toBe(true);
    expect(d[1]).toBeLessThanOrEqual(2060);
    expect(sensitivityRanking(s)[0]).toBeTypeOf('string');
  });
});

describe('settings storage', () => {
  it('rejects garbage and keeps valid entries', () => {
    expect(sanitizeSettings(null)).toEqual(defaultSettings());
    expect(sanitizeSettings({ schema: 99, horizon: 2060 })).toEqual(defaultSettings());
    const s = sanitizeSettings({
      schema: 1, horizon: 2060, beliefs: { H_AR: 5000, bad: 'x' }, hypotheticals: ['a', 3],
      readings: [{ uid: 'u', date: '2027-05-01', input: { quantity: 'horizonHours', value: 100, t: 2027.3, ci95: [50, 200] } }, { junk: 1 }],
      mix: { remoteRoutine: 2, physStructured: -1 },
    });
    expect(s.horizon).toBe(2060);
    expect(s.beliefs).toEqual({ H_AR: 5000 });
    expect(s.hypotheticals).toEqual(['a']);
    expect(s.readings).toHaveLength(1);
    expect(s.mix.remoteRoutine).toBe(2);
    expect(s.mix.physStructured).toBe(0);
  });

  it('falls back to defaults for older or malformed settings', () => {
    const d = defaultSettings();
    expect(sanitizeSettings({ horizon: 2060, mix: [1, 2, 3] })).toEqual(d);              // 没有 schema（旧版本）
    const s = sanitizeSettings({ schema: 1, horizon: 1999, mix: [1, 2, 3, 4, 5, 6, 7], beliefs: [1], readings: 'x', hypotheticals: {} });
    expect(s).toEqual(d);
    const z = sanitizeSettings({ schema: 1, mix: { remoteRoutine: 0, unknownCat: 5 } });   // 全 0 或只有未知类别
    expect(z.mix).toEqual(d.mix);
  });

  it('presets normalise to integer percentages summing to 100', () => {
    const p = toPercents({ remoteRoutine: 1, remoteLongHorizon: 1, inPersonRelational: 1 });
    expect(Object.values(p).reduce((a, b) => a + b, 0)).toBe(100);
  });
});
