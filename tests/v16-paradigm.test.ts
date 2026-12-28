// 世界模型 v1.6：范式轴（修订草案 sync/drafts/pre-ar-acceleration.md，用户 2026-12-18 采纳方案一）。
// G ← c·(G_CS + Π)：泊松到达的范式跃迁按调度线性兑现，c 是 κ 的标定口径修正；2027 起点带一个进行中的追赶，2019 起点没有。
// 覆盖：E[A] 的字面量、关闭路径逐位不变、Π 的形状、起点追赶、确定性与调度升序、参考线约定、src 与原型逐位相同、推演与回测的接线。
import { describe, expect, it } from 'vitest';
import * as proto from '../prototype/world_v1.mjs';
import {
  drawParadigm, MEDIAN, MEDIAN_V16, medianFor, PAR_PRIOR_STREAM_ID, PAR_SPAN, PARADIGM_A_PRIOR, PARADIGM_BASE_G, PARADIGM_C, PARADIGM_E_A,
  PARADIGM_LAMBDA, PARADIGM_R_PRIOR, PARADIGM_T_PRIOR, PARADIGM_TINIT_PRIOR, PARADIGM_Z95, paradigmFor, parPriorRng, PRIORS, sampleParams,
  type WorldParams,
} from '../src/data/priors';
import { createRng, restoreRng } from '../src/sim/rng';
import { deriveStreamSeed } from '../src/sim/random';
import { DEFAULT_WORLD_START, initWorld, makeWorldStart, observeWorld, runWorldLine, stepWorldInPlace } from '../src/sim/world';
import { runForecast } from '../src/forecast/montecarlo';
import { runBacktest, START_2019_WORLD } from '../src/forecast/backtest';
import { simulateDrillLines } from '../src/forecast/drill';
import { sampleEnsemble } from '../src/forecast/ensemble';

type ProtoParams = Record<string, number | boolean | number[]>;
const P = proto as unknown as {
  mulberry32: (seed: number) => () => number;
  sampleParams: (rng: () => number, over?: object, arMode?: 'share' | 'horizon', model?: string) => ProtoParams;
  run: (p: ProtoParams) => { ms: Record<string, number> };
  MEDIAN_V16: ProtoParams;
};

const PAR_KEYS = ['parC', 'parInitA', 'parInitT', 'parSched'] as const;

/** erf 的泰勒级数（|x| < 1 时收敛很快；这里 x ≤ 0.52），精度远好于 1e-15。 */
function erf(x: number): number {
  let term = x, sum = x;
  for (let n = 1; n < 60; n++) {
    term *= (-x * x) / n;
    sum += term / (2 * n + 1);
  }
  return (2 / Math.sqrt(Math.PI)) * sum;
}
const Phi = (x: number): number => 0.5 * (1 + erf(x / Math.SQRT2));

describe('v1.6 常数', () => {
  it('E[A] 的字面量等于两段对数正态均值的解析式（差 < 1e-12）', () => {
    const { median: m, p5, p95 } = PARADIGM_A_PRIOR;
    const sLo = Math.log(m / p5) / PARADIGM_Z95, sHi = Math.log(p95 / m) / PARADIGM_Z95;
    const ea = m * (Math.exp((sLo * sLo) / 2) * Phi(-sLo) + Math.exp((sHi * sHi) / 2) * Phi(sHi));
    expect(Math.abs(ea - PARADIGM_E_A)).toBeLessThan(1e-12);
  });

  it('E[A] 与 20 万次抽样（drawParadigm）的均值差 < 1%；两段的 p5、p95 就是写下的 90% 区间', () => {
    const rng = createRng(20261218), N = 200_000, xs = new Float64Array(N);
    let s = 0;
    for (let i = 0; i < N; i++) { xs[i] = drawParadigm(rng, PARADIGM_A_PRIOR); s += xs[i]; }
    expect(Math.abs(s / N / PARADIGM_E_A - 1)).toBeLessThan(0.01);
    const sorted = Array.from(xs).sort((a, b) => a - b);
    expect(sorted[Math.floor(0.05 * N)]).toBeCloseTo(PARADIGM_A_PRIOR.p5, 1);
    expect(sorted[Math.floor(0.5 * N)]).toBeCloseTo(PARADIGM_A_PRIOR.median, 1);
    expect(sorted[Math.floor(0.95 * N)]).toBeCloseTo(PARADIGM_A_PRIOR.p95, 1);
  });

  it('λ、base、c 与先验', () => {
    expect(PARADIGM_LAMBDA).toBe(0.3);
    expect(PARADIGM_BASE_G).toBe((365.25 / 196) * Math.log10(2) / 0.75);
    expect(PARADIGM_BASE_G).toBeCloseTo(0.748, 3);
    expect(PARADIGM_C).toBe(PARADIGM_BASE_G / (PARADIGM_BASE_G + PARADIGM_LAMBDA * PARADIGM_E_A));
    expect(PARADIGM_C).toBeCloseTo(0.708, 3);
    expect(PAR_SPAN).toBe(200);
    expect(PARADIGM_A_PRIOR).toMatchObject({ median: 1.0, p5: 0.3, p95: 2.0, tier: 'C' });
    expect(PARADIGM_T_PRIOR).toMatchObject({ median: 1.5, p5: 0.7, p95: 3.0, tier: 'C' });
    expect(PARADIGM_R_PRIOR).toMatchObject({ median: 0.7, p5: 0.25, p95: 1.6 });
    expect(PARADIGM_TINIT_PRIOR).toMatchObject({ median: 1.0, p5: 0.4, p95: 2.5, tier: 'D' });
    expect([paradigmFor('v1.6'), paradigmFor('v1.5'), paradigmFor('v1.4')]).toEqual([true, false, false]);
  });
});

describe('关闭路径逐位不变', () => {
  it.each([1, 42, 20270101])('不传 par 时参数里没有范式轴的键；传 \'derive\' 时其余各键与主发生器的推进都相同（种子 %i）', (seed) => {
    const ra = createRng(seed), rb = createRng(seed);
    for (let i = 0; i < 50; i++) {
      const a = sampleParams(ra), b = sampleParams(rb, {}, undefined, undefined, undefined, 'share', undefined, 'derive');
      for (const k of PAR_KEYS) expect(k in a, k).toBe(false);
      for (const k of PAR_KEYS) expect(b[k], k).toBeDefined();
      expect(rb.state).toBe(ra.state);
      for (const k of Object.keys(a) as (keyof WorldParams)[]) expect(b[k], `${i} ${k}`).toBe(a[k]);
    }
  });

  it('游戏侧的参考线 MEDIAN 不带范式轴；推演的 sampleEnsemble 可用 model 关掉', () => {
    for (const k of PAR_KEYS) expect(k in MEDIAN, k).toBe(false);
    const on = sampleEnsemble(5, 3), off = sampleEnsemble(5, 3, { model: 'v1.5' });
    for (let i = 0; i < 5; i++) {
      expect(on[i].parSched).toBeDefined();
      for (const k of PAR_KEYS) expect(k in off[i], k).toBe(false);
    }
  });

  it('parC 缺省时 G 就是 G_CS（runWorldLine 与 v1.5.1 的路径相同）', () => {
    const p = sampleParams(createRng(5));
    const q = sampleParams(createRng(5), {}, undefined, undefined, undefined, 'share', undefined, 'derive');
    const strip = { ...q } as Partial<WorldParams>;
    for (const k of PAR_KEYS) delete strip[k];
    expect(runWorldLine(strip as WorldParams, { record: true })).toEqual(runWorldLine(p, { record: true }));
  });
});

describe('Π 的形状', () => {
  it('parC = 0.5、单条到达 [1, 2, 4]：到达前 G = 0.5·G_CS；之后线性爬升，4 年后恰好多 0.5·2，此后不再变', () => {
    const p0 = sampleParams(createRng(1), MEDIAN);
    const pp: WorldParams = { ...p0, parC: 0.5, parInitA: 0, parInitT: 0, parSched: [1, 2, 4] };
    const s = initWorld(p0);
    let checked = 0;
    while (s.t < 2035) {
      const gCS = observeWorld(s, p0).G, g = observeWorld(s, pp).G, age = s.t - 2027;
      if (age <= 1) expect(g, `${s.t}`).toBe(0.5 * gCS);
      else expect(g, `${s.t}`).toBeCloseTo(0.5 * (gCS + 2 * Math.min(1, (age - 1) / 4)), 12);
      if (age >= 5) { expect(g - 0.5 * gCS).toBeCloseTo(1, 12); checked++; }
      stepWorldInPlace(s, p0);
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('多条到达按偏移升序累加，偏移之后的到达不计', () => {
    const p0 = sampleParams(createRng(2), MEDIAN);
    const pp: WorldParams = { ...p0, parC: 1, parInitA: 0, parInitT: 0, parSched: [0.5, 1, 1, 2, 0.6, 3, 9, 5, 1] };
    const s = initWorld(p0);
    while (s.t < 2040) {
      const age = s.t - 2027;
      const pi = 1 * Math.min(1, Math.max(0, age - 0.5) / 1) + 0.6 * Math.min(1, Math.max(0, age - 2) / 3) + 5 * Math.min(1, Math.max(0, age - 9) / 1);
      expect(observeWorld(s, pp).G - observeWorld(s, p0).G, `${s.t}`).toBeCloseTo(pi, 12);
      stepWorldInPlace(s, p0);
    }
  });
});

describe('起点进行中的追赶', () => {
  it('paradigmInit 真与假两个起点下，同一状态的 G 差 = c·R·T_init·min(1, age/T_init)', () => {
    const p0 = sampleParams(createRng(3), MEDIAN);
    const R = 0.9, Ti = 1.3;
    const pp: WorldParams = { ...p0, parC: PARADIGM_C, parInitA: R * Ti, parInitT: Ti, parSched: [] };
    const noInit = makeWorldStart({ ...DEFAULT_WORLD_START, paradigmInit: false });
    expect(DEFAULT_WORLD_START.paradigmInit).toBe(true);
    expect(START_2019_WORLD.paradigmInit).toBe(false);
    const s = initWorld(p0);
    while (s.t < 2031) {
      const age = s.t - 2027;
      const gOn = observeWorld(s, pp).G, gOff = observeWorld(s, pp, undefined, { start: noInit }).G;
      expect(gOff, `${s.t}`).toBe(PARADIGM_C * observeWorld(s, p0).G);
      expect(gOn - gOff, `${s.t}`).toBeCloseTo(PARADIGM_C * R * Ti * Math.min(1, age / Ti), 12);
      stepWorldInPlace(s, p0);
    }
  });
});

describe('抽样：子流、确定性、调度', () => {
  it('范式轴从 priorPar 子流抽：R、T_init，然后到达循环；over 里给了的键不覆盖，随机数流不变', () => {
    const rng = createRng(77);
    for (let i = 0; i < 10; i++) {
      const before = rng.state;
      const sub = createRng(deriveStreamSeed(before, PAR_PRIOR_STREAM_ID));
      expect(parPriorRng(restoreRng(before)).state).toBe(sub.state);
      const R = drawParadigm(sub, PARADIGM_R_PRIOR), Ti = drawParadigm(sub, PARADIGM_TINIT_PRIOR);
      const sched: number[] = [];
      for (let t = 0; ;) {
        t += -Math.log(Math.max(sub.next(), 1e-12)) / PARADIGM_LAMBDA;
        if (t >= PAR_SPAN) break;
        sched.push(t, drawParadigm(sub, PARADIGM_A_PRIOR), drawParadigm(sub, PARADIGM_T_PRIOR));
      }
      const p = sampleParams(rng, {}, undefined, undefined, undefined, 'share', undefined, 'derive');
      expect([p.parC, p.parInitA, p.parInitT]).toEqual([PARADIGM_C, R * Ti, Ti]);
      expect(p.parSched).toEqual(sched);
      const r2 = restoreRng(before);
      const q = sampleParams(r2, { parSched: [], parInitA: 0.5 }, undefined, undefined, undefined, 'share', undefined, 'derive');
      expect(r2.state).toBe(rng.state);
      expect([q.parSched, q.parInitA, q.parInitT, q.H0]).toEqual([[], 0.5, Ti, p.H0]);
      // 传入的 Rng（重放用）与 'derive' 等价
      const q2 = sampleParams(restoreRng(before), {}, undefined, undefined, undefined, 'share', undefined, parPriorRng(restoreRng(before)));
      expect(q2).toEqual(p);
    }
  });

  it('调度偏移升序、落在 [0, PAR_SPAN)，A、T 为正；到达数约 λ·PAR_SPAN', () => {
    const rng = createRng(9);
    let n = 0, lines = 0;
    for (let i = 0; i < 200; i++) {
      const s = sampleParams(rng, {}, undefined, undefined, undefined, 'share', undefined, 'derive').parSched!;
      expect(s.length % 3).toBe(0);
      for (let j = 0; j < s.length; j += 3) {
        expect(s[j]).toBeGreaterThanOrEqual(0);
        expect(s[j]).toBeLessThan(PAR_SPAN);
        if (j > 0) expect(s[j]).toBeGreaterThan(s[j - 3]);
        expect(s[j + 1]).toBeGreaterThan(0);
        expect(s[j + 2]).toBeGreaterThan(0);
      }
      n += s.length / 3; lines++;
    }
    expect(Math.abs(n / lines / (PARADIGM_LAMBDA * PAR_SPAN) - 1)).toBeLessThan(0.05);
  });

  it('同一种子两次 runForecast、simulateDrillLines 逐位相同', { timeout: 60_000 }, () => {
    const a = runForecast({ n: 40, seed: 11, powerDelayRuns: 0, conditionalRuns: 0 });
    const b = runForecast({ n: 40, seed: 11, powerDelayRuns: 0, conditionalRuns: 0 });
    expect(b.runs.params).toEqual(a.runs.params);
    expect(b.runs.ms).toEqual(a.runs.ms);
    expect(a.runs.params[0].parSched).toBeDefined();
    const d1 = simulateDrillLines(15, 20190101), d2 = simulateDrillLines(15, 20190101);
    expect(Array.from(d2.log10H)).toEqual(Array.from(d1.log10H));
  });
});

describe('参考线约定与接线', () => {
  it('medianFor 当前模型带 parC 与空调度（没有泊松到达，起点追赶取中位）；旧式开关不带', () => {
    const m = medianFor('v1.6');
    expect(m).toBe(MEDIAN_V16);
    expect(m.parC).toBe(PARADIGM_C);
    expect(m.parSched).toEqual([]);
    expect(m.parInitA).toBe(PARADIGM_R_PRIOR.median * PARADIGM_TINIT_PRIOR.median);
    expect(m.parInitT).toBe(PARADIGM_TINIT_PRIOR.median);
    for (const model of ['v1.5', 'v1.4'] as const) for (const k of PAR_KEYS) expect(k in medianFor(model), `${model} ${k}`).toBe(false);
    expect(P.MEDIAN_V16).toEqual(MEDIAN_V16);
  });

  it('runForecast 默认开范式轴；model v1.5 不开、参数与 v1.6 的标量各键相同', () => {
    const a = runForecast({ n: 10, seed: 3, powerDelayRuns: 0, conditionalRuns: 0 });
    const b = runForecast({ n: 10, seed: 3, powerDelayRuns: 0, conditionalRuns: 0, model: 'v1.5' });
    for (let i = 0; i < 10; i++) {
      expect(a.runs.params[i].parSched).toBeDefined();
      for (const k of PAR_KEYS) expect(k in b.runs.params[i], k).toBe(false);
      for (const k of PRIORS.map((s) => s.key)) expect(a.runs.params[i][k], k).toBe(b.runs.params[i][k]);
    }
  });

  it('2019 回测：默认开范式轴（起点没有进行中的追赶），model v1.5 不开；其余参数相同', () => {
    const a = runBacktest({ n: 8, seed: 20190101 }), b = runBacktest({ n: 8, seed: 20190101, model: 'v1.5' });
    expect(a.start.paradigmInit).toBe(false);
    for (let i = 0; i < 8; i++) {
      expect(a.lines[i].p.parSched).toBeDefined();
      for (const k of PAR_KEYS) expect(k in b.lines[i].p, k).toBe(false);
      expect(a.lines[i].p.v).toBe(b.lines[i].p.v);
    }
  });
});

describe('src 与原型逐位相同（开范式轴）', () => {
  it.each([1, 20270101])('参数（200 组，含调度）逐位相同，前 20 组世界线里程碑逐位相同（种子 %i）', (seed) => {
    const ra = P.mulberry32(seed), rb = createRng(seed);
    for (let i = 0; i < 200; i++) {
      const a = P.sampleParams(ra), b = sampleParams(rb, {}, undefined, undefined, undefined, 'share', undefined, 'derive') as unknown as ProtoParams;
      expect(Object.keys(b)).toEqual(Object.keys(a));
      for (const k of Object.keys(a)) {
        if (k === 'parSched') expect(b[k], `${i} ${k}`).toEqual(a[k]);
        else expect(b[k], `${i} ${k}`).toBe(a[k]);
      }
      if (i < 20) expect(runWorldLine(b as unknown as WorldParams).ms, `${i}`).toEqual(P.run(a).ms);
    }
  });

  it('参考线（MEDIAN_V16）逐位相同', () => {
    const a = P.sampleParams(P.mulberry32(1), P.MEDIAN_V16), b = sampleParams(createRng(1), MEDIAN_V16, undefined, undefined, undefined, 'share', undefined, 'derive');
    expect(runWorldLine(b).ms).toEqual(P.run(a).ms);
  });
});
