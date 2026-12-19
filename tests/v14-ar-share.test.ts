// 世界模型 v1.4：AR 门槛 = 研究自动化份额 + 斜率 v（候选 B）。
// 覆盖：旧式开关逐位还原 v1.3.1、v 的抽法（'priorAR' 子流第一个数）、2019 与 2027 起点同一个 v、AL4+ 读数的模型侧、
// 回测新检验、存档兼容。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as proto from '../prototype/world_v1.mjs';
import {
  AR_PRIOR_STREAM_ID, arThresholdRaw, G_THRESHOLD_FLOOR, LOGIT_AR_SHARE, MEDIAN, MEDIAN_V14, MODEL_VERSION, patchWorldParamsV14, PRIORS, PRIORS_V14,
  sampleParams, T0, T_END, vFromStoredThreshold, type WorldParams,
} from '../src/data/priors';
import { createRng, logn, restoreRng } from '../src/sim/rng';
import { deriveStreamSeed } from '../src/sim/random';
import { runForecast } from '../src/forecast/montecarlo';
import { priors2019For } from '../src/data/backtest2019';
import { evaluateIndicators, judgeShare, NOT_AR_MIN_SHARE, runBacktest } from '../src/forecast/backtest';
import { runEnsemble } from '../src/forecast/ensemble';
import { AL4_G_RATE_WINDOW, al4ShareFromG, calibrate, logLikelihoods, predict, type Observation } from '../src/forecast/calibrate';
import { weightedQuantile } from '../src/forecast/stats';
import { AL4_ANCHOR, ANCHORS, decimalYear, validateReading } from '../src/data/observations';
import { createInitialState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { deserializeState, serializeState } from '../src/save/codec';

type ProtoParams = Record<string, number | boolean>;
const P = proto as unknown as {
  mulberry32: (seed: number) => () => number;
  sampleParams: (rng: () => number, over?: object, arMode?: 'share' | 'horizon', model?: string) => ProtoParams;
  run: (p: ProtoParams) => { ms: Record<string, number> };
};

const SEEDS = [1, 42, 20270101];
const logit = (x: number): number => Math.log(x / (1 - x));
/** 只有 v1.4 才有、或 v1.4 改了算法的键：其余键旧式与新式逐位相同。 */
const THRESHOLD_KEYS = new Set(['G_AR', 'G_AGI', 'G_ROB', 'G_ASI']);

describe('v1.4 先验与门槛', () => {
  // v1.5：MODEL_VERSION 升到 'v1.5'（tests/v15-*.test.ts 断言）；v1.4 的 v 先验留在旧式表 PRIORS_V14，这里改查它。
  // 表尾在 v1.5 加了 θ（depTheta，'priorDep' 子流），λ_AL 变成倒数第二项。
  it('版本号与先验表：v（0.95 / 0.58 / 1.47）、λ_AL（1.5 / 0.75 / 3.0）走 priorAR 子流，H_AR 还在表里', () => {
    expect(MODEL_VERSION).not.toBe('v1.4');
    const v = PRIORS_V14.find((s) => s.key === 'v')!, lam = PRIORS_V14.find((s) => s.key === 'lamAL')!;
    expect(v).toMatchObject({ kind: 'lognormal', median: 0.95, p5: 0.58, p95: 1.47, stream: 'ar' });
    expect(lam).toMatchObject({ kind: 'lognormal', median: 1.5, p5: 0.75, p95: 3.0, stream: 'ar' });
    expect(PRIORS.find((s) => s.key === 'lamAL')).toEqual(lam);
    expect(PRIORS_V14.findIndex((s) => s.key === 'v')).toBe(PRIORS_V14.findIndex((s) => s.key === 'H_AR') + 1);
    expect(PRIORS[PRIORS.length - 2].key).toBe('lamAL');
    expect(priors2019For('v1.4').find((s) => s.key === 'v')).toEqual(v);
    expect(LOGIT_AR_SHARE).toBe(Math.log(0.997 / (1 - 0.997)));
  });

  // v1.5：这里查 v1.4 的旧式表（PRIORS_V14：v 0.95 / 0.58 / 1.47，θ 固定 1）；v1.5 的同一断言在 tests/v15-*.test.ts。
  it.each(SEEDS)('v 是 priorAR 子流的第一个数、λ_AL 是第二个；主发生器的消耗与旧式相同（种子 %i）', (seed) => {
    const rng = createRng(seed);
    for (let i = 0; i < 20; i++) {
      const sub = createRng(deriveStreamSeed(rng.state, AR_PRIOR_STREAM_ID));
      const v = logn(sub, 0.95, 0.58, 1.47), lam = logn(sub, 1.5, 0.75, 3.0);
      const before = rng.state;
      const p = sampleParams(rng, {}, PRIORS_V14);
      expect(p.v).toBe(v);
      expect(p.lamAL).toBe(lam);
      // 同一状态下用旧式再抽一次：主发生器推进得一样多；除门槛及其派生量外，各键逐位相同
      const r2 = restoreRng(before);
      const q = sampleParams(r2, {}, PRIORS_V14, undefined, undefined, 'horizon');
      expect(r2.state).toBe(rng.state);
      for (const k of Object.keys(p) as (keyof WorldParams)[]) if (!THRESHOLD_KEYS.has(k)) expect(q[k], k).toBe(p[k]);
      expect(p.G_AR).toBe(Math.max(G_THRESHOLD_FLOOR, (LOGIT_AR_SHARE - logit(p.aR0)) / p.v) * p.stall);
      expect(q.G_AR).toBe(Math.max(G_THRESHOLD_FLOOR, Math.log10(q.H_AR / q.H0) / q.kappa) * q.stall);
    }
  });

  // v1.5：先验表不显式给 PRIORS，按 arMode 取默认（'share' → PRIORS，'horizon' → PRIORS_V14），与原型 sampleParams 的默认 model 相同。
  // v1.6：原型 sampleParams 的默认 model 改成 'v1.6'（开范式轴），src 不传 par 时不开，所以原型这边显式传 'v1.5'（旧式 'v1.4'）。
  it('src 与原型抽到的参数逐位相同（新式与旧式各 30 组）', () => {
    for (const mode of ['share', 'horizon'] as const) {
      const ra = P.mulberry32(5), rb = createRng(5);
      for (let i = 0; i < 30; i++) {
        const a = P.sampleParams(ra, {}, mode, mode === 'horizon' ? 'v1.4' : 'v1.5'), b = sampleParams(rb, {}, undefined, undefined, undefined, mode) as unknown as ProtoParams;
        expect(Object.keys(b)).toEqual(Object.keys(a));
        for (const k of Object.keys(a)) expect(b[k], `${mode} ${i} ${k}`).toBe(a[k]);
      }
    }
  });

  it('覆盖 v 改门槛；覆盖 H_AR 在新式下不改门槛', () => {
    const base = sampleParams(createRng(9), { stall: 1 });
    expect(sampleParams(createRng(9), { stall: 1, H_AR: 600 }).G_AR).toBe(base.G_AR);
    const hi = sampleParams(createRng(9), { stall: 1, v: 1.5 }), lo = sampleParams(createRng(9), { stall: 1, v: 0.6 });
    expect(hi.G_AR).toBeLessThan(base.G_AR);
    expect(lo.G_AR).toBeGreaterThan(base.G_AR);
    expect(arThresholdRaw({ ...base, v: 1 })).toBeCloseTo(LOGIT_AR_SHARE - logit(base.aR0), 12);
    // v1.5：参考线的 v 是新先验的中位 1.2；v1.4 的参考线（旧式开关）仍是 0.95
    expect(MEDIAN.v).toBe(1.2);
    expect(MEDIAN_V14.v).toBe(0.95);
  });
});

describe('旧式开关（--ar-threshold horizon）逐位还原 v1.3.1', () => {
  it('runForecast 的里程碑与原型旧式逐条相同（120 条）', () => {
    const N = 120, SEED = 7;
    const rep = runForecast({ n: N, seed: SEED, powerDelayRuns: 0, conditionalRuns: 0, arThreshold: 'horizon' });
    const r = P.mulberry32(SEED);
    for (let i = 0; i < N; i++) {
      const ms = P.run(P.sampleParams(r, {}, 'horizon')).ms;
      for (const k of ['AR', 'AGI', 'ASI'] as const) {
        const a = ms[k], b = rep.runs.dates[k][i];
        if (a === undefined) expect(b, `${k} ${i}`).toBeNaN(); else expect(b, `${k} ${i}`).toBe(a);
      }
    }
  }, 60_000);
});

describe('2019 回测与 2027 起点同一个 v', () => {
  it.each([20190101, 3])('同一种子同一条线：v、λ_AL 相同（种子 %i）', (seed) => {
    const bt = runBacktest({ n: 25, seed });
    const rng = createRng(seed);
    for (let i = 0; i < 25; i++) {
      const p = sampleParams(rng);
      expect(bt.lines[i].p.v, `line ${i}`).toBe(p.v);
      expect(bt.lines[i].p.lamAL).toBe(p.lamAL);
      // 门槛用 2019 年自己的 a_R0
      expect(bt.lines[i].p.G_AR).toBe(Math.max(G_THRESHOLD_FLOOR, (LOGIT_AR_SHARE - logit(bt.lines[i].p.aR0)) / p.v) * bt.lines[i].p.stall);
    }
  });
});

describe('回测新检验：2027 年前没到 AR', () => {
  it('judgeShare：占比 ≥ 门槛即通过', () => {
    const ten = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    expect(NOT_AR_MIN_SHARE).toBe(0.1);
    expect(judgeShare(ten, 0.1)).toMatchObject({ inside: true, share: 0.1 });
    const none = judgeShare(new Array(10).fill(0), 0.1);
    expect(none.inside).toBe(false);
    expect(none.side).toBe('below');
    expect(none.gap).toBeCloseTo(-0.1, 12);
  });

  it('指标的模型值 = 1 − 是否已到 AR；跑 150 条，读数与线上的 arReached 一致', () => {
    const run = runBacktest({ n: 150, seed: 20190101 });
    const r = evaluateIndicators(run).find((x) => x.indicator.id === 'notAR2027')!;
    expect(r.indicator.kind).toBe('observed');
    const share = run.lines.filter((l) => !l.arReached).length / run.lines.length;
    expect(r.verdict!.share).toBe(share);
    expect(r.verdict!.inside).toBe(share >= NOT_AR_MIN_SHARE);
    // 旧式开关下同一检验照样能算（v1.3.1 下这项不进汇总，只作对照）
    const legacy = evaluateIndicators(runBacktest({ n: 30, seed: 20190101, arThreshold: 'horizon' })).find((x) => x.indicator.id === 'notAR2027')!;
    expect(Number.isFinite(legacy.verdict!.share!)).toBe(true);
  });
});

describe('AL4+ 读数的模型侧', () => {
  const e = runEnsemble(400, 20270101, { tEnd: 2080 });
  const nG = e.grid.t.length;
  const obsAt = (t: number, value: number, extra: Partial<Observation> = {}): Observation => ({
    id: `al4-${t}-${value}`, quantity: 'anthropicAL4Share', t, value, logitSd: 0.5, distribution: 'logitnormal', version: AL4_ANCHOR.version,
    role: 'hypothetical', label: '假设的 AL4+ 读数', source: '测试', asOf: '假设', ...extra,
  });

  it('锚点只定偏移：倒推到 2026-08 时正好 26%', () => {
    const gRate = 1.7;
    expect(al4ShareFromG(0.7, 5, 1.5, -(T0 - AL4_ANCHOR.t) * gRate, gRate)).toBeCloseTo(0.26, 12);
    expect(AL4_ANCHOR.t).toBe(decimalYear('2026-08'));
    expect(ANCHORS.some((a) => a.id === 'anthropic-al4-2026-08' && a.role === 'anchor')).toBe(true);
    // λ_AL 越大、G 涨得越多，份额越高
    expect(al4ShareFromG(0.7, 5, 3, 1, 1)).toBeGreaterThan(al4ShareFromG(0.7, 5, 1.5, 1, 1));
    expect(al4ShareFromG(0.7, 5, 1.5, 2, 1)).toBeGreaterThan(al4ShareFromG(0.7, 5, 1.5, 1, 1));
  });

  it('predict 与逐条手算相同（读数在网格点上）', () => {
    expect(e.grid.t[1]).toBeCloseTo(T0 + AL4_G_RATE_WINDOW, 9);
    const g = 2;
    const pred = predict(e, obsAt(e.grid.t[g], 0.5));
    for (let i = 0; i < e.n; i++) {
      const G = (k: number): number => e.series.G[i * nG + k];
      const want = al4ShareFromG(e.params.aR0[i], e.params.G_AR[i], e.params.lamAL[i], G(g) - G(0), (G(1) - G(0)) / AL4_G_RATE_WINDOW);
      expect(pred[i]).toBe(want);
      expect(pred[i] > 0 && pred[i] < 1).toBe(true);
    }
  });

  it('假设的 2027-08 读数：60% 把 AR 推晚、v 压低；85% 把 AR 提前、v 抬高', () => {
    const t = decimalYear('2027-08');
    const ar = Array.from(e.milestones.AR, (x) => (Number.isNaN(x) ? T_END + 1 : x));
    const v = e.params.v;
    const arMed = weightedQuantile(ar, null, 0.5), vMed = weightedQuantile(v, null, 0.5);
    const low = calibrate(e, [obsAt(t, 0.6)]), high = calibrate(e, [obsAt(t, 0.85)]);
    expect(low.used).toHaveLength(1);
    expect(weightedQuantile(ar, low.weights, 0.5)).toBeGreaterThan(arMed);
    expect(weightedQuantile(v, low.weights, 0.5)).toBeLessThan(vMed);
    expect(weightedQuantile(ar, high.weights, 0.5)).toBeLessThan(arMed);
    expect(weightedQuantile(v, high.weights, 0.5)).toBeGreaterThan(vMed);
  });

  it('指数改了版本的读数不进似然；锚点永远不进', () => {
    const r = logLikelihoods(e, [obsAt(2027.6, 0.6, { version: '第二版' }), ANCHORS.find((a) => a.id === 'anthropic-al4-2026-08')!]);
    expect(r.used).toEqual([]);
    expect(r.skipped.map((s) => s.id)).toEqual(['al4-2027.6-0.6', 'anthropic-al4-2026-08']);
    expect(r.skipped[0].reason).toMatch(/版本/);
  });

  it('读数校验：份额在 0–1 之间，logit 标准差或 95% 区间，版本缺省为锚点版本', () => {
    const ok = validateReading({ quantity: 'anthropicAL4Share', value: 0.6, t: 2027.6, logitSd: 0.5 });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.observation).toMatchObject({ distribution: 'logitnormal', version: AL4_ANCHOR.version, logitSd: 0.5 });
    expect(validateReading({ quantity: 'anthropicAL4Share', value: 1.2, t: 2027.6, logitSd: 0.5 }).ok).toBe(false);
    expect(validateReading({ quantity: 'anthropicAL4Share', value: 0.6, t: 2027.6, ci95: [0.5, 0.7] }).ok).toBe(true);
    expect(validateReading({ quantity: 'anthropicAL4Share', value: 0.6, t: 2027.6 }).ok).toBe(false);
  });
});

describe('存档兼容：v1.4 之前抽的世界线', () => {
  it('补 v 与 λ_AL：门槛 G_AR 原样保留，用补上的 v 重算的门槛等于它', () => {
    for (const seed of SEEDS) {
      const p = sampleParams(createRng(seed), {}, PRIORS, undefined, undefined, 'horizon') as unknown as Record<string, unknown>;
      delete p.v; delete p.lamAL;
      const q = patchWorldParamsV14(p) as unknown as WorldParams;
      expect(q).not.toBe(p);
      expect(q.G_AR).toBe(p.G_AR);
      expect(q.lamAL).toBe(1.5);
      expect(Math.max(G_THRESHOLD_FLOOR, arThresholdRaw(q)) * q.stall).toBeCloseTo(q.G_AR, 12);
    }
    // 已经有的原样返回同一个对象
    const cur = sampleParams(createRng(1));
    expect(patchWorldParamsV14(cur as unknown as Record<string, unknown>)).toBe(cur);
  });

  it('封底的门槛：补的 v 重算后恰好封底；坏数据退回先验中位', () => {
    const v = vFromStoredThreshold(G_THRESHOLD_FLOOR * 2, 0.7, 2);
    expect(Math.max(G_THRESHOLD_FLOOR, arThresholdRaw({ aR0: 0.7, v, H_AR: 1, H0: 1, kappa: 1 })) * 2).toBe(G_THRESHOLD_FLOOR * 2);
    expect(vFromStoredThreshold(undefined, 0.7, 1)).toBe(0.95);
    expect(vFromStoredThreshold(3, 1.2, 1)).toBe(0.95);
  });

  it('第 6 版存档迁移后有 v、λ_AL，G_AR 不变，能接着推进', () => {
    const text = readFileSync(new URL('./fixtures/save-v6-phase4.json', import.meta.url), 'utf8');
    const old = (JSON.parse(text) as { state: { world: { params: Record<string, number> } } }).state.world.params;
    expect(old.v).toBeUndefined();
    const r = deserializeState(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = r.state.world.params;
    expect(p.G_AR).toBe(old.G_AR);
    expect(Number.isFinite(p.v) && Number.isFinite(p.lamAL)).toBe(true);
    expect(Math.max(G_THRESHOLD_FLOOR, arThresholdRaw(p)) * p.stall).toBeCloseTo(p.G_AR, 12);
  });

  it('v1.4 之前出的第 7 版存档：读档补 v、λ_AL，之后推进与补好的同一局逐位相同', () => {
    const s = createInitialState(3);
    const env = JSON.parse(serializeState(s)) as { schema: number; state: { world: { params: Record<string, unknown> } } };
    expect(env.schema).toBe(7);
    delete env.state.world.params.v; delete env.state.world.params.lamAL;
    const r = deserializeState(JSON.stringify(env));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = r.state.world.params;
    expect(p.G_AR).toBe(s.world.params.G_AR);
    expect(p.lamAL).toBe(1.5);
    expect(p.v).toBeCloseTo(s.world.params.v, 9);
    // 游戏不读 v（门槛已存在 G_AR 里）：把 s 的 v 换成补上的值后，两局推进逐位相同
    s.world.params.v = p.v; s.world.params.lamAL = p.lamAL;
    advance(r.state, 30, { policy: defaultPolicy });
    advance(s, 30, { policy: defaultPolicy });
    expect(JSON.parse(serializeState(r.state))).toEqual(JSON.parse(serializeState(s)));
  });
});
