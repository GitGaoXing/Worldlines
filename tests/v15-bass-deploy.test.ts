// 世界模型 v1.5：v 的先验上调（中位 1.2，90% 区间 0.7–2.0）；认知四类的部署改成 Bass 形
// dâ/dt = [θ + (1 − θ)·min(1, â/c)]·(c − â)/τ，θ 从派生子流 'priorDep' 抽（体力两类 θ 恒为 1）。快尾没有做（用户 2026-12-08 定 W = 0）。
// 覆盖：先验表与版本、三个派生子流的抽法与消耗、θ = 1 逐位等于 v1.4、src 与原型逐位相同、2019 与 2027 同一个 v 和 θ、
// 信号面板的 θ 潜变量与封顶的先验密度、存档兼容。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as proto from '../prototype/world_v1.mjs';
import {
  AR_PRIOR_STREAM_ID, AUX_PRIOR_STREAM_ID, CATS, DEP_PRIOR_STREAM_ID, DEP_THETA_LEGACY, MEDIAN, MEDIAN_V14, medianFor, MODEL_VERSION,
  patchWorldParamsV15, PRIORS, PRIORS_V14, priorsFor, sampleParams, type PriorModel, type WorldParams,
} from '../src/data/priors';
import { priors2019For } from '../src/data/backtest2019';
import { createRng, logn, restoreRng, Z95 } from '../src/sim/rng';
import { deriveStreamSeed } from '../src/sim/random';
import { runWorldLine } from '../src/sim/world';
import { runForecast } from '../src/forecast/montecarlo';
import { runBacktest } from '../src/forecast/backtest';
import { COVERAGE_KEYS, LATENT_DIM, PANEL_PARAMS, paramLogPrior, paramsFromLatent } from '../src/forecast/signalPanel';
import { createInitialState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { deserializeState, serializeState } from '../src/save/codec';

type ProtoParams = Record<string, number | boolean>;
const P = proto as unknown as {
  mulberry32: (seed: number) => () => number;
  sampleParams: (rng: () => number, over?: object, arMode?: 'share' | 'horizon', model?: PriorModel) => ProtoParams;
  run: (p: ProtoParams) => { ms: Record<string, number> };
};

const SEEDS = [1, 42, 20270101];
/** v1.5 只改 v、θ 及其派生量（门槛）：其余键 v1.5 与 v1.4 旧式开关逐位相同。 */
const CHANGED_KEYS = new Set(['v', 'depTheta', 'G_AR', 'G_AGI', 'G_ROB', 'G_ASI']);
type MsRecord = Record<string, number>;
/** v1.4 的对照数：v1.5 之前的原型（prototype/world_v1.mjs，v1.4）上参考线与种子 20270101 前 4 条抽样线的 v、G_AR 与里程碑。 */
const V14_LINES = JSON.parse(readFileSync(new URL('./fixtures/v14-lines.json', import.meta.url), 'utf8')) as {
  reference: { v: number; G_AR: number; ms: MsRecord };
  sampled: { v: number; G_AR: number; ms: MsRecord }[];
};
/** v1.4 之前的里程碑里没有 A2027（v1.5 在第一步记的快照）。 */
const withoutA2027 = (ms: Record<string, number | undefined>): Record<string, number | undefined> => {
  const o = { ...ms };
  delete o.A2027;
  return o;
};

describe('v1.5 先验表与版本', () => {
  it('版本号；v（1.2 / 0.7 / 2.0，C 级）走 priorAR 子流；θ（0.07 / 0.02 / 0.25，封顶 1，D 级）走 priorDep 子流、在表尾', () => {
    // v1.5.1 只改观测模型（公开能力读数的发布滞后），先验表不变（tests/release-lag.test.ts）；v1.6 加范式轴，先验表也不变（tests/v16-paradigm.test.ts）
    expect(MODEL_VERSION).toBe('v1.6');
    const v = PRIORS.find((s) => s.key === 'v')!, th = PRIORS.find((s) => s.key === 'depTheta')!;
    expect(v).toMatchObject({ kind: 'lognormal', median: 1.2, p5: 0.7, p95: 2.0, tier: 'C', stream: 'ar' });
    expect(th).toMatchObject({ kind: 'lognormal', median: 0.07, p5: 0.02, p95: 0.25, max: 1, tier: 'D', stream: 'dep' });
    expect(PRIORS[PRIORS.length - 1].key).toBe('depTheta');
    expect(PRIORS.findIndex((s) => s.key === 'v')).toBe(PRIORS.findIndex((s) => s.key === 'H_AR') + 1);
  });

  it('旧式表 PRIORS_V14：键与顺序同 PRIORS；v 换回 0.95 / 0.58 / 1.47，θ 固定 1，其余各项就是 PRIORS 的那一项', () => {
    expect(PRIORS_V14.map((s) => s.key)).toEqual(PRIORS.map((s) => s.key));
    PRIORS_V14.forEach((s, i) => {
      if (s.key === 'v') expect(s).toMatchObject({ kind: 'lognormal', median: 0.95, p5: 0.58, p95: 1.47, stream: 'ar' });
      else if (s.key === 'depTheta') expect(s).toMatchObject({ kind: 'fixed', value: DEP_THETA_LEGACY });
      else expect(s).toBe(PRIORS[i]);
    });
    expect(DEP_THETA_LEGACY).toBe(1);
    expect(priorsFor('v1.5')).toBe(PRIORS);
    expect(priorsFor('v1.4')).toBe(PRIORS_V14);
  });

  it('参考世界线：v1.5 取 v = 1.2、θ = 0.07；v1.4 旧式取 0.95、1', () => {
    expect([MEDIAN.v, MEDIAN.depTheta]).toEqual([1.2, 0.07]);
    expect([MEDIAN_V14.v, MEDIAN_V14.depTheta]).toEqual([0.95, 1]);
    expect(medianFor('v1.5')).toBe(MEDIAN);
    expect(medianFor('v1.4')).toBe(MEDIAN_V14);
    for (const k of Object.keys(MEDIAN) as (keyof typeof MEDIAN)[]) if (k !== 'v' && k !== 'depTheta') expect(MEDIAN_V14[k], k).toBe(MEDIAN[k]);
  });

  it('只有认知四类走 Bass 形（bass = !phys）', () => {
    expect(CATS.map((c) => c.bass)).toEqual([true, true, true, true, false, false]);
    for (const c of CATS) expect(c.bass).toBe(!c.phys);
  });

  it('2019 起点的先验表：v 与 θ 与 2027 起点同一个先验（两个版本各自对应）', () => {
    for (const model of ['v1.5', 'v1.4'] as const) {
      for (const key of ['v', 'depTheta', 'lamAL']) {
        expect(priors2019For(model).find((s) => s.key === key), `${model} ${key}`).toBe(priorsFor(model).find((s) => s.key === key));
      }
    }
  });
});

describe('三个派生子流（σ_R：priorAux；v、λ_AL：priorAR；θ：priorDep）', () => {
  it.each(SEEDS)('子流种子取自抽这条世界线之前主发生器的状态；主发生器的消耗与 v1.4 旧式相同（种子 %i）', (seed) => {
    const rng = createRng(seed);
    for (let i = 0; i < 20; i++) {
      const aux = createRng(deriveStreamSeed(rng.state, AUX_PRIOR_STREAM_ID));
      const ar = createRng(deriveStreamSeed(rng.state, AR_PRIOR_STREAM_ID));
      const dep = createRng(deriveStreamSeed(rng.state, DEP_PRIOR_STREAM_ID));
      const sigR = logn(aux, 0.8, 0.35, 1.8);
      const v = logn(ar, 1.2, 0.7, 2.0), lam = logn(ar, 1.5, 0.75, 3.0);
      const theta = Math.min(1, logn(dep, 0.07, 0.02, 0.25));
      const before = rng.state;
      const p = sampleParams(rng);
      expect([p.sigR, p.v, p.lamAL, p.depTheta]).toEqual([sigR, v, lam, theta]);
      // 同一状态用 v1.4 旧式表再抽一次：主发生器推进得一样多；除 v、θ 与门槛外各键逐位相同
      const r2 = restoreRng(before);
      const q = sampleParams(r2, {}, PRIORS_V14);
      expect(r2.state).toBe(rng.state);
      expect(q.depTheta).toBe(1);
      for (const k of Object.keys(p) as (keyof WorldParams)[]) if (!CHANGED_KEYS.has(k)) expect(q[k], k).toBe(p[k]);
    }
  });

  it('θ 在 (0, 1] 里（对数正态封顶 1）；2,000 条的中位接近 0.07', () => {
    const rng = createRng(7);
    const th: number[] = [];
    for (let i = 0; i < 2000; i++) th.push(sampleParams(rng).depTheta);
    for (const x of th) expect(x > 0 && x <= 1).toBe(true);
    th.sort((a, b) => a - b);
    expect(th[1000]).toBeGreaterThan(0.06);
    expect(th[1000]).toBeLessThan(0.08);
  });
});

describe('θ = 1 逐位等于 v1.4', () => {
  it('v1.4 旧式开关（PRIORS_V14、MEDIAN_V14）：参考线与种子 20270101 前 4 条抽样线的 v、G_AR、里程碑与 v1.4 原型逐位相同', () => {
    const ref = sampleParams(createRng(1), MEDIAN_V14, PRIORS_V14);
    expect([ref.v, ref.G_AR]).toEqual([V14_LINES.reference.v, V14_LINES.reference.G_AR]);
    expect(withoutA2027(runWorldLine(ref).ms)).toEqual(V14_LINES.reference.ms);
    const rng = createRng(20270101);
    for (const want of V14_LINES.sampled) {
      const p = sampleParams(rng, {}, PRIORS_V14);
      expect([p.v, p.G_AR]).toEqual([want.v, want.G_AR]);
      expect(withoutA2027(runWorldLine(p).ms)).toEqual(want.ms);
    }
  });

  it('v1.5 的表上把 θ 覆盖成 1、v 覆盖成 v1.4 那条线的值：世界线与 v1.4 逐位相同（Bass 形在 θ = 1 时走原来的一阶追赶）', () => {
    const rng = createRng(20270101);
    for (const want of V14_LINES.sampled) {
      const p = sampleParams(rng, { depTheta: 1, v: want.v });
      expect(p.G_AR).toBe(want.G_AR);
      expect(withoutA2027(runWorldLine(p).ms)).toEqual(want.ms);
    }
  });

  it('θ < 1 时认知类在用份额比 θ = 1 涨得慢（参考线 2028 年初的认知在用份额）', () => {
    const a = runWorldLine(sampleParams(createRng(1), MEDIAN)).ms, b = runWorldLine(sampleParams(createRng(1), { ...MEDIAN, depTheta: 1 })).ms;
    expect(a.A2028!).toBeLessThan(b.A2028!);
    expect(a.COG50!).toBeGreaterThan(b.COG50!);
  });
});

describe('src 与原型逐位相同（v1.5 与 v1.4 旧式开关）', () => {
  it.each(['v1.5', 'v1.4'] as const)('参数逐位相同（30 组），世界线里程碑逐位相同（前 10 组，含 A2027）：%s', (model) => {
    const ra = P.mulberry32(11), rb = createRng(11);
    for (let i = 0; i < 30; i++) {
      const a = P.sampleParams(ra, {}, 'share', model), b = sampleParams(rb, {}, priorsFor(model)) as unknown as ProtoParams;
      expect(Object.keys(b)).toEqual(Object.keys(a));
      for (const k of Object.keys(a)) expect(b[k], `${model} ${i} ${k}`).toBe(a[k]);
      if (i < 10) expect(runWorldLine(b as unknown as WorldParams).ms, `${model} ${i}`).toEqual(P.run(a).ms);
    }
  });

  it('runForecast 的里程碑与原型逐条相同（60 条，AR、ROUTINE50、COG50、COG90）', { timeout: 60_000 }, () => {
    const N = 60, SEED = 9;
    const rep = runForecast({ n: N, seed: SEED, powerDelayRuns: 0, conditionalRuns: 0 });
    const r = P.mulberry32(SEED);
    for (let i = 0; i < N; i++) {
      const ms = P.run(P.sampleParams(r)).ms;
      for (const k of ['AR', 'ROUTINE50', 'COG50', 'COG90'] as const) {
        const a = ms[k], b = rep.runs.dates[k][i];
        if (a === undefined) expect(b, `${k} ${i}`).toBeNaN(); else expect(b, `${k} ${i}`).toBe(a);
      }
    }
  });
});

describe('2019 回测与 2027 起点同一个 v 和 θ', () => {
  it.each([20190101, 3])('同一种子同一条线：v、θ 相同（种子 %i）', (seed) => {
    const bt = runBacktest({ n: 25, seed });
    const rng = createRng(seed);
    for (let i = 0; i < 25; i++) {
      const p = sampleParams(rng);
      expect([bt.lines[i].p.v, bt.lines[i].p.depTheta], `line ${i}`).toEqual([p.v, p.depTheta]);
    }
  });

  it('v1.4 旧式开关：θ = 1，v 取 v1.4 的先验', () => {
    const bt = runBacktest({ n: 10, seed: 20190101, model: 'v1.4' });
    const rng = createRng(20190101);
    for (let i = 0; i < 10; i++) {
      const p = sampleParams(rng, {}, PRIORS_V14);
      expect([bt.lines[i].p.v, bt.lines[i].p.depTheta]).toEqual([p.v, 1]);
    }
  });
});

describe('信号面板：θ 是潜变量', () => {
  const thetaSpec = PRIORS.find((s) => s.key === 'depTheta')!;
  if (thetaSpec.kind !== 'lognormal') throw new Error('θ 应是对数正态');
  const sdl = Math.log(thetaSpec.p95 / thetaSpec.p5) / (2 * Z95);

  it('θ 进面板参数与覆盖率清单；潜变量比 v1.4 多一维（表尾）', () => {
    expect(PANEL_PARAMS).toContain('depTheta');
    expect(COVERAGE_KEYS).toContain('depTheta');
    const dimOf = (t: typeof PRIORS): number => t.reduce((n, s) => n + (s.kind === 'fixed' ? 0 : s.kind === 'switchUniform' ? 2 : 1), 0);
    expect(LATENT_DIM).toBe(dimOf(PRIORS));
    expect(LATENT_DIM).toBe(dimOf(PRIORS_V14) + 1);
  });

  it('paramsFromLatent：最后一维只改 θ = min(1, 0.07·e^(σ·z))，别的参数逐位不变', () => {
    const z0 = new Float64Array(LATENT_DIM), z1 = new Float64Array(LATENT_DIM), z5 = new Float64Array(LATENT_DIM);
    z1[LATENT_DIM - 1] = 1; z5[LATENT_DIM - 1] = 5;
    const p0 = paramsFromLatent(z0), p1 = paramsFromLatent(z1), p5 = paramsFromLatent(z5);
    expect(p0.depTheta).toBe(0.07);
    expect(p1.depTheta).toBeCloseTo(0.07 * Math.exp(sdl), 12);
    expect(p5.depTheta).toBe(1);   // 0.07·e^(5σ) ≈ 3.2，封顶
    for (const k of Object.keys(p0) as (keyof WorldParams)[]) {
      if (k === 'depTheta') continue;
      expect(p1[k], k).toBe(p0[k]);
      expect(p5[k], k).toBe(p0[k]);
    }
  });

  it('paramLogPrior：θ 落在上限 1 上时按上限处的概率质量 P(对数正态 ≥ 1) 记', () => {
    const p0 = paramsFromLatent(new Float64Array(LATENT_DIM));
    const capped = { ...p0, depTheta: 1 };
    // 对数正态在中位处的密度（对 θ）：1 / (σ·0.07·√(2π))；上限处的质量：1 − Φ(ln(1/0.07)/σ)，数值积分算
    const zc = Math.log(1 / 0.07) / sdl;
    let tail = 0;
    const H = 1e-4;
    for (let x = zc; x < zc + 12; x += H) {
      const f = (u: number): number => Math.exp(-0.5 * u * u) / Math.sqrt(2 * Math.PI);
      tail += (H / 6) * (f(x) + 4 * f(x + H / 2) + f(x + H));
    }
    const atMedian = -Math.log(sdl * 0.07 * Math.sqrt(2 * Math.PI));
    expect(paramLogPrior(capped) - paramLogPrior(p0)).toBeCloseTo(Math.log(tail) - atMedian, 6);
  });
});

describe('存档兼容：v1.5 之前抽的世界线', () => {
  it('patchWorldParamsV15：没有 θ（或不是有限数）时补 θ = 1，返回新对象；已有的原样返回同一个对象', () => {
    const p = sampleParams(createRng(5)) as unknown as Record<string, unknown>;
    expect(patchWorldParamsV15(p)).toBe(p);
    const old = { ...p };
    delete old.depTheta;
    const q = patchWorldParamsV15(old);
    expect(q).not.toBe(old);
    expect(q.depTheta).toBe(1);
    for (const k of Object.keys(old)) expect(q[k], k).toBe(old[k]);
    expect(patchWorldParamsV15({ ...p, depTheta: Number.NaN }).depTheta).toBe(1);
  });

  it('第 6 版存档迁移后 θ = 1（v 由 v1.4 的补丁反推，不换成新先验）', () => {
    const text = readFileSync(new URL('./fixtures/save-v6-phase4.json', import.meta.url), 'utf8');
    const old = (JSON.parse(text) as { state: { world: { params: Record<string, number> } } }).state.world.params;
    expect(old.depTheta).toBeUndefined();
    const r = deserializeState(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.world.params.depTheta).toBe(1);
    expect(r.state.world.params.G_AR).toBe(old.G_AR);
  });

  it('v1.5 之前出的第 7 版存档：读档补 θ = 1、v 照旧，之后推进与 θ = 1 的同一局逐位相同', () => {
    const s = createInitialState(3);
    advance(s, 60, { policy: defaultPolicy });
    const env = JSON.parse(serializeState(s)) as { schema: number; state: { world: { params: Record<string, unknown> } } };
    expect(env.schema).toBe(7);
    delete env.state.world.params.depTheta;
    const r = deserializeState(JSON.stringify(env));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.world.params.depTheta).toBe(1);
    expect(r.state.world.params.v).toBe(s.world.params.v);
    expect(r.state.world.params.G_AR).toBe(s.world.params.G_AR);
    s.world.params.depTheta = 1;
    advance(r.state, 60, { policy: defaultPolicy });
    advance(s, 60, { policy: defaultPolicy });
    expect(JSON.parse(serializeState(r.state))).toEqual(JSON.parse(serializeState(s)));
  });
});
