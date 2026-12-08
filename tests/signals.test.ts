// M3 实现包 B：季度信号读数、信号面板（SMC 后验）、年终预测题。

import { describe, expect, it } from 'vitest';
import { createInitialState, cloneState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import type { Policy } from '../src/sim/policy';
import {
  cappedDoublingDays, FORECAST_TEMPLATES, makeSignalReading, SIGNAL_INTERVAL_YEARS, SIGNAL_KINDS, signalNoiseMultiplier, stepSignals,
  trueSignalValues, type ForecastQuestion, type SignalKind,
} from '../src/sim/signals';
import { createStreams, STREAM_IDS } from '../src/sim/random';
import { SIGNAL_NOISE } from '../src/data/observations';
import {
  FORECAST_HORIZON_YEARS, NEURALINK_SIGNAL_NOISE_FACTOR, SIGNAL_DOUBLING_DAYS_CAP, SIGNAL_INTERVAL_DAYS,
} from '../src/data/balance';
import { PRIORS, T0 } from '../src/data/priors';
import {
  candidateEnsemble, LATENT_DIM, paramsFromLatent, readingsToObservations, signalPosterior, syntheticReadings, type ParamInterval,
} from '../src/forecast/signalPanel';
import { doublingDaysFromLog10, labRevenueFromCogShare, windowMeanRate } from '../src/forecast/calibrate';

/** 开局并按默认选项答掉合并决策。 */
function started(seed = 3): GameState {
  const s = createInitialState(seed);
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 回答默认选项，但把年终预测题留给测试。 */
const allButForecast: Policy = (s) => {
  const d = s.events.pending;
  return d !== null && d.kind !== 'forecastQuestion' ? [{ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId }] : [];
};

const TRUTH: Record<SignalKind, number> = {
  horizonHours: 80, horizonDoublingDays: 110, researchSpeedup: 2, aiServiceRevenue: 1e11, aiPowerGW: 40, computeRentUsdPerWYear: 5, robotShipmentsPerYear: 1e5,
};

describe('季度读数', () => {
  it('每个季度边界生成一组：第 91q 天，t = 2027 + q/4；时间推进逐位确定', () => {
    const a = started(5), b = started(5);
    advance(a, 4 * SIGNAL_INTERVAL_DAYS + 1, { policy: allButForecast });
    // 第 363 天（年末）开了预测题，时间停在第 364 天开始前；答掉再走一天，拿到第 364 天的读数
    expect(a.events.pending?.kind).toBe('forecastQuestion');
    applyAction(a, { type: 'answerDecision', decisionId: a.events.pending!.id, optionId: 'skip' });
    advance(a, 2, { policy: allButForecast });
    expect(a.signals.readings.map((r) => r.day)).toEqual([91, 182, 273, 364]);
    expect(a.signals.readings.map((r) => r.t)).toEqual([2027.25, 2027.5, 2027.75, 2028]);
    for (const r of a.signals.readings) {
      for (const k of SIGNAL_KINDS) {
        expect(Number.isFinite(r.values[k]) && r.values[k] > 0, k).toBe(true);
        expect(r.logSd[k]).toBeCloseTo(SIGNAL_NOISE[k].logSd, 12);
      }
    }
    expect(a.events.log.some((e) => e.kind === 'signals')).toBe(false); // 读数不记日志
    // 同一局再跑一遍逐位相同
    advance(b, 4 * SIGNAL_INTERVAL_DAYS + 1, { policy: allButForecast });
    applyAction(b, { type: 'answerDecision', decisionId: b.events.pending!.id, optionId: 'skip' });
    advance(b, 2, { policy: allButForecast });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('读数的真值：与世界层读数、calibrate 的换算一致（第一个季度，玩家还影响不到世界层）', () => {
    const s = started(8);
    const start = cloneState(s).world.reading;
    advance(s, SIGNAL_INTERVAL_DAYS + 1, { policy: allButForecast });
    const r = s.signals.readings[0];
    const now = s.world.reading;
    const truth = {
      horizonHours: now.horizonHours,
      horizonDoublingDays: doublingDaysFromLog10(Math.log10(start.horizonHours), Math.log10(now.horizonHours), 0.25),
      researchSpeedup: now.researchSpeedup,
      aiServiceRevenue: labRevenueFromCogShare(now.aCog),
      aiPowerGW: now.aiPowerGW,
      robotShipmentsPerYear: windowMeanRate(start.robotProductionPerYear, now.robotProductionPerYear),
    };
    // 第 91 天之后世界层又走了 0 周（第 91 天不是步进日），所以 world.reading 仍是读数那一刻的真值；噪声在 ±5σ 之内
    for (const [k, v] of Object.entries(truth)) {
      const zz = Math.log(r.values[k as SignalKind] / v) / r.logSd[k as SignalKind];
      expect(Math.abs(zz), k).toBeLessThan(5);
    }
    expect(s.signals.prevTrue).toEqual({ t: 2027.25, horizonHours: now.horizonHours, robotProductionPerYear: now.robotProductionPerYear });
  });

  it('生成函数：只抽 signals 流、每种信号一个标准正态；同一流状态给出同一组读数', () => {
    const st = createStreams(42), st2 = { ...st };
    const r1 = makeSignalReading(st, 91, 2027.25, TRUTH, 1);
    const r2 = makeSignalReading(st2, 91, 2027.25, TRUTH, 1);
    expect(r2).toEqual(r1);
    const fresh = createStreams(42);
    for (const id of STREAM_IDS) if (id !== 'signals') expect(st[id]).toBe(fresh[id]);
    expect(st.signals).not.toBe(fresh.signals);
  });

  it('噪声：log(读数/真值)/sd 是标准正态（4,000 组）；噪声倍数照记进读数', () => {
    const st = createStreams(7);
    const zs: Record<string, number[]> = {};
    for (let i = 0; i < 4000; i++) {
      const r = makeSignalReading(st, 0, 2027, TRUTH, 0.5);
      for (const k of SIGNAL_KINDS) {
        expect(r.logSd[k]).toBe(SIGNAL_NOISE[k].logSd * 0.5);
        (zs[k] ??= []).push(Math.log(r.values[k] / TRUTH[k]) / r.logSd[k]);
      }
    }
    for (const k of SIGNAL_KINDS) {
      const v = zs[k], n = v.length;
      const mean = v.reduce((a, b) => a + b, 0) / n;
      const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
      expect(Math.abs(mean), k).toBeLessThan(0.06);
      expect(Math.abs(sd - 1), k).toBeLessThan(0.05);
      expect(v.filter((x) => Math.abs(x) < 1.2816).length / n, k).toBeCloseTo(0.8, 1);
    }
  });

  it('Neuralink 2 级起噪声减半；翻倍天数没涨时记上限，不出现 Infinity', () => {
    const s = createInitialState(1);
    expect(signalNoiseMultiplier(s)).toBe(NEURALINK_SIGNAL_NOISE_FACTOR[s.companies.neuralink.level]);
    s.companies.neuralink.level = 2;
    expect(signalNoiseMultiplier(s)).toBe(0.5);
    expect(cappedDoublingDays(50, 50, 0.25)).toBe(SIGNAL_DOUBLING_DAYS_CAP);
    expect(cappedDoublingDays(50, 40, 0.25)).toBe(SIGNAL_DOUBLING_DAYS_CAP);
    const v = trueSignalValues({ t: 2027.5, horizonHours: 50, researchSpeedup: 2, aiPowerGW: 40, aCog: 0.03, robotProductionPerYear: 9e4, computeRentUsdPerWYear: 5 },
      { t: 2027.25, horizonHours: 50, robotProductionPerYear: 8e4 });
    expect(v.horizonDoublingDays).toBe(SIGNAL_DOUBLING_DAYS_CAP);
    expect(v.robotShipmentsPerYear).toBeGreaterThan(8e4);
    expect(v.robotShipmentsPerYear).toBeLessThan(9e4);
  });

  it('旧存档迁移进来（prevTrue 为 null）：第一个季度边界只记真值，下一个季度才出读数', () => {
    const s = started(9);
    advance(s, 100, { policy: allButForecast });
    s.signals.readings = [];
    s.signals.prevTrue = null;
    advance(s, 2 * SIGNAL_INTERVAL_DAYS, { policy: allButForecast });
    expect(s.signals.readings.map((r) => r.day)).toEqual([273]);
  });
});

describe('信号面板', () => {
  const p = paramsFromLatent(Float64Array.from({ length: LATENT_DIM }, (_, j) => ((j * 7) % 5) / 2 - 1));
  const { readings } = syntheticReadings(p, 123, 16);

  it('潜变量映射：z = 0 给先验中位；正态类先验精确还原 z', () => {
    const p0 = paramsFromLatent(new Float64Array(LATENT_DIM));
    for (const s of PRIORS) {
      if (s.kind === 'lognormal' || s.kind === 'asymLog10') expect(p0[s.key], s.key).toBeCloseTo(s.median, 9);
      if (s.kind === 'normal') expect(p0[s.key], s.key).toBeCloseTo(Math.min(s.clampHi, Math.max(s.clampLo, s.mean)), 12);
      if (s.kind === 'uniform') expect(p0[s.key], s.key).toBeCloseTo((s.min + s.max) / 2, 12);
    }
    expect(p0.winter).toBe(false); // Φ(0) = 0.5 ≥ 0.25
  });

  it('潜变量映射：z 标准正态时参数服从先验（均匀参数的分位数、开关的概率）', () => {
    const z = new Float64Array(LATENT_DIM);
    let seed = 1;
    const unif = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return ((seed >>> 0) + 0.5) / 4294967296; };
    const nrm = (): number => Math.sqrt(-2 * Math.log(unif())) * Math.cos(2 * Math.PI * unif());
    const aR0: number[] = [];
    let winter = 0;
    const n = 4000;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < LATENT_DIM; j++) z[j] = nrm();
      const q = paramsFromLatent(z);
      aR0.push(q.aR0);
      if (q.winter) winter++;
    }
    aR0.sort((a, b) => a - b);
    expect(aR0[Math.floor(0.25 * n)]).toBeCloseTo(0.6, 1);
    expect(aR0[Math.floor(0.75 * n)]).toBeCloseTo(0.8, 1);
    expect(winter / n).toBeCloseTo(0.25, 1);
  });

  it('读数 → 观测：每组 7 条（算力租金不进；M5 P5 起多一条每瓦算力），窗口类带 tStart = t − 1/4，logSd 取读数里记的', () => {
    const obs = readingsToObservations(readings.slice(0, 2));
    expect(obs.length).toBe(14);
    const d = obs.find((o) => o.quantity === 'horizonDoublingDays')!;
    expect(d.tStart).toBe(readings[0].t - SIGNAL_INTERVAL_YEARS);
    expect(obs.find((o) => o.quantity === 'labRevenueUSDPerYear')!.value).toBe(readings[0].values.aiServiceRevenue);
    expect(obs.every((o) => o.role === 'reading' && o.distribution === 'lognormal' && o.logSd! > 0)).toBe(true);
    expect(obs.filter((o) => o.tStart !== undefined).map((o) => o.quantity)).toEqual(['horizonDoublingDays', 'robotShipmentsPerYear', 'horizonDoublingDays', 'robotShipmentsPerYear']);
  });

  it('候选世界线：同一种子逐位相同', () => {
    const a = candidateEnsemble(5, 20), b = candidateEnsemble(5, 20);
    expect(a.n).toBe(20);
    expect(Array.from(a.params.H0)).toEqual(Array.from(b.params.H0));
    expect(Array.from(a.series.log10HorizonH)).toEqual(Array.from(b.series.log10HorizonH));
  });

  it('后验：读数越多区间越窄，并向真值收拢；算力租金记在 skipped', { timeout: 120_000 }, () => {
    // 只用季度读数（events = null），公开事件另见 tests/m4-signals.test.ts
    const opts = { candidates: 200, noCache: true };
    const prior = signalPosterior(11, [], null, opts);
    const post1 = signalPosterior(11, readings.slice(0, 4), null, opts);
    const post4 = signalPosterior(11, readings, null, opts);
    const get = (r: { intervals: ParamInterval[] }, k: string): ParamInterval => r.intervals.find((x) => x.key === k)!;
    expect(post4.used.filter((id) => id.startsWith('signal-')).length).toBe(16 * 7); // M5 P5：每组多一条每瓦算力
    // M5 LKF：每组读数带一份季度市场快照（四项），开局那份只有推进速度进似然（其余三项方差为 0）
    expect(post4.used.filter((id) => id.startsWith('snap-')).length).toBe(1 + 16 * 4);
    expect(post4.used.length).toBe(16 * 7 + 1 + 16 * 4);
    expect(post4.skipped.filter((x) => x.id.endsWith('computeRentUsdPerWYear')).length).toBe(16);
    expect(post4.ess).toBeGreaterThan(50);
    // 四年的季度读数能明显定住的几个参数（实测 w4/w0 约 0.2–0.4）；gRob、aR0、psiMax 这类只收窄到七八成，不在这里要求
    for (const k of ['H0', 'aL', 'tauDep', 'prod0']) {
      const w0 = Math.log(get(prior, k).hi / get(prior, k).lo), w1 = Math.log(get(post1, k).hi / get(post1, k).lo), w4 = Math.log(get(post4, k).hi / get(post4, k).lo);
      expect(w4, k).toBeLessThan(w1);
      expect(w4, k).toBeLessThan(0.6 * w0);
      const truth = p[k as keyof typeof p] as number, iv = get(post4, k);
      const err = (x: number): number => Math.abs(Math.log(x / truth));
      expect(err(iv.mid), k).toBeLessThan(err(get(prior, k).mid) + 0.5 * w4);
      expect(truth, k).toBeGreaterThan(iv.lo / Math.exp(w4));
      expect(truth, k).toBeLessThan(iv.hi * Math.exp(w4));
    }
    // 里程碑与开关：区间有序，开关是概率
    for (const iv of post4.intervals) {
      if (iv.kind === 'switch') expect(iv.lo >= 0 && iv.lo <= 1 && iv.lo === iv.hi).toBe(true);
      else expect(iv.lo <= iv.mid && iv.mid <= iv.hi, iv.key).toBe(true);
    }
  });

  it('增量缓存：逐季度追加读数，与从头算逐位相同', { timeout: 120_000 }, () => {
    const opts = { candidates: 60 };
    signalPosterior(3, readings.slice(0, 3), null, opts);
    const inc = signalPosterior(3, readings.slice(0, 5), null, opts);
    const fresh = signalPosterior(3, readings.slice(0, 5), null, { ...opts, noCache: true });
    expect(inc).toEqual(fresh);
    // 读数被改过（不是前缀）就从头算
    const changed = readings.slice(0, 5).map((r, i) => (i === 1 ? { ...r, values: { ...r.values, horizonHours: r.values.horizonHours * 2 } } : r));
    expect(signalPosterior(3, changed, null, opts)).toEqual(signalPosterior(3, changed, null, { ...opts, noCache: true }));
  });
});

describe('年终预测题', () => {
  it('年末开题：按模板表出“3 年后年底前”的题；answerForecast 记概率', () => {
    const s = started(4);
    const r = advance(s, 400, { policy: allButForecast });
    expect(r.stoppedBy).toBe('decision');
    expect(s.day).toBe(364);
    const d = s.events.pending!;
    expect(d.kind).toBe('forecastQuestion');
    const q = s.signals.questions[0];
    const year = 2027 + FORECAST_HORIZON_YEARS;
    expect(q).toMatchObject({ id: 'q1', key: FORECAST_TEMPLATES[0].key, askedDay: 363, deadlineT: year + 1, decisionId: d.id, p: null, resolved: false });
    expect(q.text).toContain(`${year} 年底前`);
    expect(d.body).toContain(q.text);
    expect(applyAction(s, { type: 'answerForecast', decisionId: d.id, probability: 0.35 }).ok).toBe(true);
    expect(s.signals.questions[0].p).toBe(0.35);
    // 下一年末换下一个模板（AR 那道还没揭晓）
    advance(s, 400, { policy: allButForecast });
    expect(s.day).toBe(728);
    expect(s.signals.questions[1].key).not.toBe(q.key);
    expect(s.signals.questions[1].deadlineT).toBe(year + 2);
  });

  it('结算：里程碑在截止前发生 → 当天揭晓为发生；到截止没发生 → 没发生；Brier 只给作答的题', () => {
    const s = started(6);
    const t = s.world.reading.t;
    const mk = (id: string, key: string, deadlineT: number, p: number | null): ForecastQuestion => ({
      id, key, text: `${key} 题`, askedDay: s.day, deadlineT, decisionId: null, p, resolved: false, outcome: null, resolvedDay: null,
    });
    s.signals.questions.push(mk('q1', 'AR', t + 5, 0.7), mk('q2', 'AGI', t, 0.2), mk('q3', 'COG50', t, null), mk('q4', 'ASI', t + 5, 0.5));
    s.world.state.ms.AR = t;
    stepSignals(s);
    const [q1, q2, q3, q4] = s.signals.questions;
    expect(q1).toMatchObject({ resolved: true, outcome: true, resolvedDay: s.day });
    expect(q1.brier).toBeCloseTo(0.09, 12);
    expect(q2).toMatchObject({ resolved: true, outcome: false });
    expect(q2.brier).toBeCloseTo(0.04, 12);
    expect(q3).toMatchObject({ resolved: true, outcome: false });
    expect('brier' in q3).toBe(false);
    expect(q4.resolved).toBe(false);
    expect(s.events.log.filter((e) => e.kind === 'signals' && e.text.startsWith('预测题揭晓')).length).toBe(3);
  });

  it('模板：只挑还没发生、没在问的里程碑', () => {
    const s = started(2);
    s.world.state.ms.AR = 2027.1;
    s.day = 363;
    stepSignals(s);
    expect(s.signals.questions[0].key).toBe(FORECAST_TEMPLATES[1].key);
    expect(s.events.pending?.kind).toBe('forecastQuestion');
    const keys = new Set(FORECAST_TEMPLATES.map((x) => x.key));
    expect(keys.size).toBe(FORECAST_TEMPLATES.length);
    // T0 年份换算：题目里的年份 = 出题年 + FORECAST_HORIZON_YEARS
    expect(s.signals.questions[0].deadlineT).toBe(T0 + FORECAST_HORIZON_YEARS + 1);
  });
});
