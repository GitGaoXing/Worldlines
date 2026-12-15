// 现实同步报告（src/forecast/sync.ts，npm run sync:report）：读数的预测分位是否校准、移动拆分、自检、审核触发、跳过的读数。
import { describe, expect, it } from 'vitest';
import {
  calibrate, DISTRIBUTION_BY_QUANTITY, kernelLogLik, labRevenueDriftKernel, observationKernel, predict, Z975, type Observation,
} from '../src/forecast/calibrate';
import { runEnsemble } from '../src/forecast/ensemble';
import {
  digestAlert, kernelZ, normCdf, parseSyncState, predictiveQuantile, reviewTriggers, runSync, serializeSyncState, SYNC_MILESTONES, twoPieceCdf,
  type SyncState,
} from '../src/forecast/sync';
import { AL4_ANCHOR } from '../src/data/observations';
import { T_END } from '../src/data/priors';
import { createRng, gauss } from '../src/sim/rng';
import { HEADLINE_KEYS } from '../src/ui/forecast/labels';

const N = 400, SEED = 20270101;
const ens = runEnsemble(N, SEED, { tEnd: T_END });
const CTX = { modelVersion: 'v-test', modelFingerprint: 'v-test-00000000', syncedThrough: '2027-01-05', seed: SEED };

const reading = (o: Partial<Observation> & Pick<Observation, 'id' | 'quantity' | 't' | 'value'>): Observation => ({
  distribution: DISTRIBUTION_BY_QUANTITY[o.quantity], role: 'reading', label: '测试读数', source: '测试', asOf: '2027-03', ...o,
});
const roundTrip = (s: SyncState): SyncState => parseSyncState(JSON.parse(serializeSyncState(s)));
const logit = (x: number): number => Math.log(x / (1 - x));
const logistic = (z: number): number => 1 / (1 + Math.exp(-z));

/** 十分位直方图的 χ²（9 个自由度）；落在 [0, 1] 外的值记进两端的格子。 */
function decileChi2(pits: readonly number[]): { chi2: number; counts: number[] } {
  const counts = new Array<number>(10).fill(0);
  for (const p of pits) counts[Math.min(9, Math.max(0, Math.floor(p * 10)))]++;
  const ex = pits.length / 10;
  return { chi2: counts.reduce((s, c) => s + (c - ex) ** 2 / ex, 0), counts };
}
/** 宽松的界：9 个自由度的 χ² 超过 30 的概率约 0.0004；每格期望 30，少于 10 也几乎不可能。 */
const CHI2_MAX = 30, BIN_MIN = 10;

describe('标准正态分布函数与似然的残差', () => {
  it('Φ 与已知值一致（误差远小于 1e-7）', () => {
    const known: [number, number][] = [
      [0, 0.5], [1, 0.8413447460685429], [Z975, 0.975], [-2, 0.022750131948179195], [3, 0.9986501019683699], [-5, 2.866515718791939e-7],
    ];
    for (const [x, p] of known) expect(Math.abs(normCdf(x) - p)).toBeLessThan(1e-12 + 1e-9 * p);
    expect(normCdf(-40)).toBe(0);
    expect(normCdf(40)).toBe(1);
  });

  it('kernelZ 与 kernelLogLik 逐位一致：−z²/2 = 对数似然，不合法的读数两边都排除', () => {
    const kernels = [
      observationKernel(reading({ id: 'a', quantity: 'horizonHours', t: 2028, value: 40, ci95: [13, 2645] })),
      observationKernel(reading({ id: 'b', quantity: 'eciFrontier', t: 2028, value: 180, ci95: [176, 185] })),
      observationKernel(reading({ id: 'c', quantity: 'anthropicAL4Share', t: 2028, value: 0.4, ci95: [0.2, 0.7], version: AL4_ANCHOR.version })),
    ];
    const rng = createRng(5);
    const xs = [0, -1, 1, 0.4, 40, 180, NaN, Infinity, -Infinity];
    for (let i = 0; i < 200; i++) xs.push(Math.exp(6 * (rng.next() - 0.3)), 150 + 60 * rng.next(), rng.next());
    for (const k of kernels) {
      for (const x of xs) {
        const z = kernelZ(k, x), ll = kernelLogLik(k, x);
        if (Number.isNaN(z)) expect(ll).toBe(-Infinity);
        else expect(Object.is(-0.5 * z * z, ll)).toBe(true);
      }
    }
  });
});

describe('读数的预测分位（PIT）校准', () => {
  /**
   * 合成读数：按先验等权随机挑一条世界线，在它的模型读数周围按似然的两段式分布抽读数
   * （误差空间里众数是模型读数，读数低于众数一侧的尺度是 sdHi、高于众数一侧是 sdLo，两侧各占 sdHi/(sdLo+sdHi)、sdLo/(sdLo+sdHi)），
   * 再把 95% 区间写成正好还原 sdLo、sdHi 的样子。这样抽出来的读数在先验预测分布下的 PIT 应当均匀。
   * sdLo ≠ sdHi，所以符号反了、两侧用反了、或者只用 Φ(−z) 都会让直方图明显不均匀（下面同时核对这几种错法确实不过）。
   */
  const M = 300;
  const drawTwoPiece = (rng: ReturnType<typeof createRng>, mode: number, lower: number, upper: number): number => {
    const a = Math.abs(gauss(rng));
    return rng.next() < lower / (lower + upper) ? mode - lower * a : mode + upper * a;
  };

  it('时间跨度（对数正态，区间不对称）：直方图近似均匀；错的公式不过', () => {
    const t = 2028.5, sLo = 0.3, sHi = 0.9;
    const pred = predict(ens, reading({ id: 'p', quantity: 'horizonHours', t, value: 1, logSd: 1 }));
    const rng = createRng(20261214);
    const pits: number[] = [], naive: number[] = [], flipped: number[] = [], swapped: number[] = [];
    for (let m = 0; m < M; m++) {
      const i = Math.floor(rng.next() * N);
      const y = Math.exp(drawTwoPiece(rng, Math.log(pred[i]), sHi, sLo));
      const obs = reading({ id: `h${m}`, quantity: 'horizonHours', t, value: y, ci95: [y * Math.exp(-Z975 * sLo), y * Math.exp(Z975 * sHi)] });
      const q = predictiveQuantile(ens, obs, null);
      expect(q.droppedWeight).toBe(0);
      pits.push(q.pit as number);
      // 对照：三种错法
      const k = observationKernel(obs);
      let fn = 0, ff = 0, fs = 0;
      for (let j = 0; j < N; j++) {
        const z = kernelZ(k, pred[j]), below = pred[j] < k.value;
        fn += normCdf(-z);
        ff += twoPieceCdf(-z, below, k.sdLo, k.sdHi);
        fs += twoPieceCdf(z, below, k.sdHi, k.sdLo);
      }
      naive.push(fn / N); flipped.push(ff / N); swapped.push(fs / N);
    }
    const ok = decileChi2(pits);
    expect(ok.chi2).toBeLessThan(CHI2_MAX);
    expect(Math.min(...ok.counts)).toBeGreaterThanOrEqual(BIN_MIN);
    expect(decileChi2(naive).chi2).toBeGreaterThan(CHI2_MAX);
    expect(decileChi2(flipped).chi2).toBeGreaterThan(CHI2_MAX);
    expect(decileChi2(swapped).chi2).toBeGreaterThan(CHI2_MAX);
  });

  it('收入（带每份额收入漂移的核）：直方图近似均匀', () => {
    const t = 2028.0, sLo = 0.15, sHi = 0.4;
    const ref = 300e9;
    const kRef = labRevenueDriftKernel(ens, reading({ id: 'ref', quantity: 'labRevenueUSDPerYear', t, value: ref, ci95: [ref * Math.exp(-Z975 * sLo), ref * Math.exp(Z975 * sHi)] }));
    const lower = Math.sqrt(kRef.vHi), upper = Math.sqrt(kRef.vLo);   // 读数低于中心一侧用 vHi，高于用 vLo
    const rng = createRng(20270102);
    const pits: number[] = [];
    for (let m = 0; m < M; m++) {
      const i = Math.floor(rng.next() * N);
      const center = Math.log(ref) - kRef.r[i];
      const y = Math.exp(drawTwoPiece(rng, center, lower, upper));
      const obs = reading({ id: `r${m}`, quantity: 'labRevenueUSDPerYear', t, value: y, ci95: [y * Math.exp(-Z975 * sLo), y * Math.exp(Z975 * sHi)] });
      pits.push(predictiveQuantile(ens, obs, null).pit as number);
    }
    const ok = decileChi2(pits);
    expect(ok.chi2).toBeLessThan(CHI2_MAX);
    expect(Math.min(...ok.counts)).toBeGreaterThanOrEqual(BIN_MIN);
  });

  it('AL4+ 份额（logit 正态，区间不对称）：直方图近似均匀', () => {
    const t = 2027.75, sLo = 0.8, sHi = 0.3;
    const pred = predict(ens, reading({ id: 'p', quantity: 'anthropicAL4Share', t, value: 0.5, logitSd: 1, version: AL4_ANCHOR.version }));
    const rng = createRng(20270103);
    const pits: number[] = [];
    for (let m = 0; m < M; m++) {
      const i = Math.floor(rng.next() * N);
      const y = logistic(drawTwoPiece(rng, logit(pred[i]), sHi, sLo));
      const obs = reading({
        id: `a${m}`, quantity: 'anthropicAL4Share', t, value: y, version: AL4_ANCHOR.version,
        ci95: [logistic(logit(y) - Z975 * sLo), logistic(logit(y) + Z975 * sHi)],
      });
      pits.push(predictiveQuantile(ens, obs, null).pit as number);
    }
    const ok = decileChi2(pits);
    expect(ok.chi2).toBeLessThan(CHI2_MAX);
    expect(Math.min(...ok.counts)).toBeGreaterThanOrEqual(BIN_MIN);
  });

  it('方向：远高于全部世界线的读数分位接近 1，远低的接近 0', () => {
    const t = 2028.5;
    const pred = predict(ens, reading({ id: 'p', quantity: 'horizonHours', t, value: 1, logSd: 1 }));
    const top = Math.max(...pred), bottom = Math.min(...pred);
    const hi = predictiveQuantile(ens, reading({ id: 'hi', quantity: 'horizonHours', t, value: top * 100, logSd: 0.3 }), null);
    const lo = predictiveQuantile(ens, reading({ id: 'lo', quantity: 'horizonHours', t, value: bottom / 100, logSd: 0.3 }), null);
    expect(hi.pit).toBeGreaterThan(0.999);
    expect(lo.pit).toBeLessThan(0.001);
    const p = hi.predicted as [number, number, number];
    expect(p[0]).toBeLessThan(p[1]);
    expect(p[1]).toBeLessThan(p[2]);
  });
});

/** 两条普通读数（时间跨度、能力指数）和一条收入读数。 */
const H1 = reading({ id: 'h-2027-06', quantity: 'horizonHours', t: 2027.5, value: 150, ci95: [60, 600] });
const H2 = reading({ id: 'h-2027-12', quantity: 'horizonHours', t: 2027.95, value: 400, ci95: [150, 1500] });
const E1 = reading({ id: 'eci-2027-09', quantity: 'eciFrontier', t: 2027.7, value: 182, sd: 2 });
const REV = reading({ id: 'rev-2027-09', quantity: 'labRevenueUSDPerYear', t: 2027.7, value: 260e9, ci95: [230e9, 300e9] });

describe('报告的里程碑', () => {
  it('包含报告页顶部的四个和 COG50', () => {
    for (const k of HEADLINE_KEYS) expect(SYNC_MILESTONES).toContain(k);
    expect(SYNC_MILESTONES).toContain('COG50');
  });
});

describe('移动拆分', () => {
  it('读数带来 + 修订带来 正好等于合计；读数带来 = 本周 − 上次读数，合计 = 本周 − 上次', () => {
    const first = runSync(ens, [H1, E1], null, { ...CTX, modelVersion: 'v-old', syncedThrough: '2027-01-05' });
    expect(first.hardError).toBe(false);
    expect(first.shifts).toBeNull();
    // 假装上次是旧模型：存的里程碑整体挪一点
    const prev = roundTrip(first.nextState);
    for (const m of Object.values(prev.milestones)) {
      if (!m) continue;
      for (const q of ['p10', 'p50', 'p90'] as const) if (m[q] !== null) m[q] = (m[q] as number) + 0.3;
    }
    const r = runSync(ens, [H1, E1, H2, REV], prev, { ...CTX, syncedThrough: '2027-01-12' });
    expect(r.hardError).toBe(false);
    expect(r.sameModel).toBe(false);
    expect(r.selfCheck.ran).toBe(false);
    expect(r.comparison).toBe('comparable');
    const shifts = r.shifts!;
    let finite = 0;
    for (const k of SYNC_MILESTONES) {
      const s = shifts[k], now = r.now.milestones[k], old = r.old!.milestones[k], last = r.last![k];
      for (const q of ['p10', 'p50', 'p90'] as const) {
        expect(Object.is(s.total![q], s.readings[q] + s.revision![q])).toBe(true);
        expect(Object.is(s.readings[q], now[q] - old[q])).toBe(true);
        if (Number.isFinite(s.total![q])) {
          finite++;
          expect(Math.abs(s.total![q] - (now[q] - last[q]))).toBeLessThan(1e-9);
          expect(Math.abs(s.revision![q] - (old[q] - last[q]))).toBeLessThan(1e-12);
        }
      }
    }
    expect(finite).toBeGreaterThan(10);
    // 新读数确实挪了分布，修订那一项约 −0.3 年
    expect(Math.abs(shifts.AR.readings.p50)).toBeGreaterThan(0);
    expect(shifts.AR.revision!.p50).toBeCloseTo(-0.3, 5);
  });
});

describe('没有变化', () => {
  for (const readings of [[], [H1, E1, REV]] as Observation[][]) {
    it(`同一模型、没有新读数（${readings.length} 条旧读数）：两项移动都约为 0，自检通过`, () => {
      const first = runSync(ens, readings, null, CTX);
      expect(first.hardError).toBe(false);
      const prev = roundTrip(first.nextState);
      expect(serializeSyncState(prev)).toBe(serializeSyncState(first.nextState));
      const r = runSync(ens, readings, prev, { ...CTX, syncedThrough: '2027-01-12' });
      expect(r.hardError).toBe(false);
      expect(r.selfCheck.ran).toBe(true);
      expect(r.selfCheck.mismatches).toEqual([]);
      expect(r.alerts.filter((a) => a.kind === 'digest' || a.kind === 'readingChanged' || a.kind === 'syncDate')).toEqual([]);
      for (const k of SYNC_MILESTONES) {
        const s = r.shifts![k];
        for (const q of ['p10', 'p50', 'p90'] as const) {
          if (!Number.isFinite(s.readings[q])) continue;
          expect(s.readings[q]).toBe(0);
          expect(Math.abs(s.revision![q])).toBeLessThanOrEqual(5e-7 + 1e-12);   // 存 6 位小数的舍入
        }
      }
      // 记录的分位沿用上次的
      for (const row of r.rows) {
        expect(row.isNew).toBe(false);
        expect(row.recorded).toEqual(prev.recordedPits.find((p) => p.id === row.obs.id));
      }
    });
  }

  it('日期没往后挪时提醒（不是硬错误）', () => {
    const prev = roundTrip(runSync(ens, [], null, CTX).nextState);
    const r = runSync(ens, [], prev, CTX);
    expect(r.alerts.some((a) => a.kind === 'syncDate' && !a.hard)).toBe(true);
    expect(r.hardError).toBe(false);
  });
});

describe('没升版本的改动', () => {
  const base = roundTrip(runSync(ens, [H1, E1], null, CTX).nextState);
  const ctx2 = { ...CTX, syncedThrough: '2027-01-12' };
  const tamper = (dp50: number, patch: Partial<SyncState> = {}): SyncState => {
    const s = roundTrip(base);
    s.milestones.AR = { ...s.milestones.AR!, p50: (s.milestones.AR!.p50 as number) + dp50 };
    return { ...s, ...patch };
  };

  it('同一版本、存的中位被改过：自检没过，硬错误', () => {
    const r = runSync(ens, [H1, E1], tamper(0.01), ctx2);
    expect(r.selfCheck.ran).toBe(true);
    expect(r.selfCheck.mismatches.length).toBe(1);
    expect(r.hardError).toBe(true);
    expect(r.alerts.some((a) => a.kind === 'selfCheck' && a.hard)).toBe(true);
  });

  it('容差：舍入以内（+4e-7 年）通过，+2e-6 年不过', () => {
    expect(runSync(ens, [H1, E1], tamper(4e-7), ctx2).hardError).toBe(false);
    expect(runSync(ens, [H1, E1], tamper(2e-6), ctx2).hardError).toBe(true);
  });

  it('升了版本就不自检；条数或种子不同时修订带来的移动不可比，不报错', () => {
    const bumped = runSync(ens, [H1, E1], tamper(0.01, { modelVersion: 'v-older' }), ctx2);
    expect(bumped.selfCheck.ran).toBe(false);
    expect(bumped.hardError).toBe(false);
    expect(bumped.shifts!.AR.revision!.p50).toBeCloseTo(-0.01, 5);
    const otherSeed = runSync(ens, [H1, E1], tamper(0.01, { seed: 1 }), ctx2);
    expect(otherSeed.comparison).toBe('incomparable');
    expect(otherSeed.selfCheck.ran).toBe(false);
    expect(otherSeed.hardError).toBe(false);
    expect(otherSeed.shifts!.AR.revision).toBeNull();
    expect(otherSeed.shifts!.AR.total).toBeNull();
    expect(otherSeed.shifts!.AR.readings.p50).toBe(0);
  });
});

describe('审核触发', () => {
  const row = (id: string, quantity: Observation['quantity'], recordedPit: number | null, isNew = true) =>
    ({ obs: reading({ id, quantity, t: 2028, value: 1, logSd: 1 }), recordedPit, isNew });

  it('同一观测量相邻两条都在 80% 区间之外才触发', () => {
    expect(reviewTriggers([row('a', 'horizonHours', 0.95), row('b', 'horizonHours', 0.97)])).toHaveLength(1);
    expect(reviewTriggers([row('a', 'horizonHours', 0.05), row('b', 'horizonHours', 0.95)])).toHaveLength(1);
    expect(reviewTriggers([row('a', 'horizonHours', 0.95)])).toHaveLength(0);
    expect(reviewTriggers([row('a', 'horizonHours', 0.95), row('b', 'horizonHours', 0.5), row('c', 'horizonHours', 0.97)])).toHaveLength(0);
    expect(reviewTriggers([row('a', 'horizonHours', 0.95), row('b', 'eciFrontier', 0.97)])).toHaveLength(0);
    expect(reviewTriggers([row('a', 'horizonHours', 0.9), row('b', 'horizonHours', 0.1)])).toHaveLength(0);   // 正好在边上不算
    // 没有分位的读数不算证据，不打断相邻关系
    expect(reviewTriggers([row('a', 'horizonHours', 0.95), row('b', 'horizonHours', null), row('c', 'horizonHours', 0.97)])).toHaveLength(1);
    const [tr] = reviewTriggers([row('a', 'horizonHours', 0.95, false), row('b', 'horizonHours', 0.97, false)]);
    expect(tr.involvesNew).toBe(false);
  });

  it('接进 runSync：用的是第一次出现时记录的分位', () => {
    const A = reading({ id: 'h-far-1', quantity: 'horizonHours', t: 2027.5, value: 1e9, logSd: 0.2 });
    const B = reading({ id: 'h-far-2', quantity: 'horizonHours', t: 2027.8, value: 3e9, logSd: 0.2 });
    const first = runSync(ens, [A], null, CTX);
    expect(first.rows[0].pit).toBeGreaterThan(0.99);
    expect(first.triggers).toHaveLength(0);
    const prev = roundTrip(first.nextState);
    const r = runSync(ens, [A, B], prev, { ...CTX, syncedThrough: '2027-01-12' });
    expect(r.rows[1].pit).toBeGreaterThan(0.9);
    expect(r.triggers).toHaveLength(1);
    expect(r.triggers[0].involvesNew).toBe(true);
    expect(r.alerts.some((a) => a.kind === 'review' && !a.hard)).toBe(true);
    expect(r.hardError).toBe(false);
    // 上次记下的 A 的分位是 0.5：即使现在重算仍是 1，也不触发
    const prevMid = roundTrip(first.nextState);
    prevMid.recordedPits[0].pit = 0.5;
    const r2 = runSync(ens, [A, B], prevMid, { ...CTX, syncedThrough: '2027-01-12' });
    expect(r2.rows[0].pit).toBeGreaterThan(0.99);
    expect(r2.rows[0].recorded.pit).toBe(0.5);
    expect(r2.triggers).toHaveLength(0);
  });
});

describe('跳过的读数', () => {
  it('AL4+ 版本不同、不是最新的收入读数：分位为 null，原因与 logLikelihoods 相同', () => {
    const al4 = reading({ id: 'al4-v2', quantity: 'anthropicAL4Share', t: 2027.8, value: 0.5, logitSd: 0.5, version: '第二版（测试）' });
    const rev1 = reading({ id: 'rev-1', quantity: 'labRevenueUSDPerYear', t: 2027.5, value: 220e9, ci95: [190e9, 260e9] });
    const rev2 = reading({ id: 'rev-2', quantity: 'labRevenueUSDPerYear', t: 2028.0, value: 320e9, ci95: [280e9, 370e9] });
    const all = [al4, rev1, rev2, H1];
    const r = runSync(ens, all, null, CTX);
    expect(r.hardError).toBe(false);
    const reasons = new Map(calibrate(ens, all).skipped.map((s) => [s.id, s.reason]));
    expect([...reasons.keys()].sort()).toEqual(['al4-v2', 'rev-1']);
    for (const id of ['al4-v2', 'rev-1']) {
      const x = r.rows.find((y) => y.obs.id === id)!;
      expect(x.skipped).toBe(true);
      expect(x.pit).toBeNull();
      expect(x.recorded.pit).toBeNull();
      expect(x.pitNote).toBe(reasons.get(id));
      expect(r.notInLikelihood).toContainEqual({ id, reason: reasons.get(id) });
    }
    const latest = r.rows.find((y) => y.obs.id === 'rev-2')!;
    expect(latest.skipped).toBe(false);
    expect(typeof latest.pit).toBe('number');
    // 按 t 排序：rev-1（2027.5）与 H1（2027.5）同一时刻，保持原顺序
    expect(r.rows.map((y) => y.obs.id)).toEqual(['rev-1', 'h-2027-06', 'al4-v2', 'rev-2']);
    // rev-2 只用更早的三条加权
    expect(latest.conditionedOn).toBe(3);
  });

  it('校验没过的读数：硬错误，不进任何计算', () => {
    const bad = reading({ id: 'bad', quantity: 'horizonHours', t: 2026.5, value: 30, logSd: 0.3 });
    const anchorLike = { ...H2, role: 'anchor' as const };
    const r = runSync(ens, [H1, bad, anchorLike], null, CTX);
    expect(r.hardError).toBe(true);
    expect(r.alerts.filter((a) => a.kind === 'invalidReading' && a.hard)).toHaveLength(2);
    expect(r.rows.map((y) => y.obs.id)).toEqual([H1.id]);
    expect(r.nextState.readings.map((o) => o.id)).toEqual([H1.id]);
  });
});

describe('状态文件', () => {
  it('键序固定，往返不变；读数原样保存', () => {
    const s = runSync(ens, [REV, H1, E1], null, CTX).nextState;
    const text = serializeSyncState(s);
    expect(text.endsWith('\n')).toBe(true);
    expect(serializeSyncState(parseSyncState(JSON.parse(text)))).toBe(text);
    expect(Object.keys(JSON.parse(text))).toEqual([
      'schemaVersion', 'modelVersion', 'modelFingerprint', 'syncedThrough', 'n', 'seed', 'tEnd', 'ensembleDigest', 'readings', 'recordedPits', 'milestones', 'ess',
    ]);
    const back = parseSyncState(JSON.parse(text));
    expect(back.readings.map((o) => o.id)).toEqual([REV.id, H1.id, E1.id]);   // 原顺序
    expect(Object.keys(back.readings[0])).toEqual(['id', 'quantity', 't', 'value', 'ci95', 'distribution', 'role', 'label', 'source', 'asOf']);
    // 重算出的对数似然逐位相同
    expect(calibrate(ens, back.readings).logLik).toEqual(calibrate(ens, [REV, H1, E1]).logLik);
    expect(() => parseSyncState({ ...JSON.parse(text), schemaVersion: 99 })).toThrow();
  });

  it('运行环境：给了就存在逐位摘要后面，往返不变；不给就没有这一项；不是字符串时报错', () => {
    const s = runSync(ens, [H1], null, { ...CTX, runtime: 'node v24.0.1' }).nextState;
    const text = serializeSyncState(s);
    const keys = Object.keys(JSON.parse(text));
    expect(keys.slice(keys.indexOf('ensembleDigest'), keys.indexOf('ensembleDigest') + 2)).toEqual(['ensembleDigest', 'runtime']);
    expect(parseSyncState(JSON.parse(text)).runtime).toBe('node v24.0.1');
    expect(serializeSyncState(parseSyncState(JSON.parse(text)))).toBe(text);
    expect('runtime' in runSync(ens, [H1], null, CTX).nextState).toBe(false);
    expect(() => parseSyncState({ ...JSON.parse(text), runtime: 24 })).toThrow();
  });
});

describe('逐位摘要变了的提醒', () => {
  const ctx2 = { ...CTX, syncedThrough: '2027-01-12' };
  const prevWith = (runtime: string | undefined): SyncState => {
    const s = roundTrip(runSync(ens, [H1, E1], null, CTX).nextState);
    s.ensembleDigest = '00000000';
    if (runtime) s.runtime = runtime; else delete s.runtime;
    return s;
  };
  const digestText = (prev: SyncState, runtime?: string): string[] =>
    runSync(ens, [H1, E1], prev, { ...ctx2, runtime }).alerts.filter((a) => a.kind === 'digest').map((a) => { expect(a.hard).toBe(false); return a.text; });

  it('运行环境变了：说是环境的差别；没变：说多半是没升版本的改动；有一边不知道：两种都提', () => {
    const changed = digestText(prevWith('node v22.23.5'), 'node v24.0.1');
    expect(changed.length).toBe(1);
    expect(changed[0]).toContain('node v22.23.5 → node v24.0.1');
    expect(changed[0]).toContain('不是模型改动');
    const same = digestText(prevWith('node v24.0.1'), 'node v24.0.1');
    expect(same[0]).toContain('运行环境没变');
    expect(same[0]).toContain('要查清楚');
    for (const msg of [digestText(prevWith(undefined), 'node v24.0.1'), digestText(prevWith('node v24.0.1'))]) {
      expect(msg[0]).toBe(digestAlert('00000000', runSync(ens, [], null, CTX).ensembleDigest, null, null));
    }
  });

  it('摘要没变就不提醒，不管运行环境变没变', () => {
    const s = roundTrip(runSync(ens, [H1, E1], null, { ...CTX, runtime: 'node v22.23.5' }).nextState);
    expect(digestText(s, 'node v24.0.1')).toEqual([]);
  });
});
