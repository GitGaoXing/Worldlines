// sync.ts — 每周现实同步的计算（npm run sync:report 的核心；规格见 PLAN.md「现实同步」）。
// 纯函数：不读写文件，没有 DOM、Date.now()、Math.random()；同一输入逐位相同的输出。读写状态文件、报告的文字排版在 tools/sync-report.ts。
//
// 四个后验。前三个在当前模型的同一组世界线上重算：
//   先验：等权；上次读数和事件（old）：calibrate(上次存的读数, 上次存的事件与截止日的事件似然)；
//   本周（now）：calibrate(READINGS, REAL_EVENTS 截至 REALITY_SYNCED_THROUGH 的事件似然)。
//   第四个“上次”（last）重算不了：上次状态文件里存的本周后验汇总，即旧模型 + 旧读数 + 旧事件。
// 事件似然（2026-12，forecast/events.ts）当 calibrate 的 base 传进去。ctx.events 给出时打开，截止日是 ctx.syncedThrough；不给（测试、
//   schema 1 的旧状态文件）就没有事件项，与接上事件之前逐位相同。截止日早于推演起点时也没有任何一项（见 events.ts）。
// 移动拆分（PLAN.md「修订的规矩」）：读数和事件带来 = now − old，修订带来 = old − last，合计 = 两者之和（按定义就是 now − last；
//   直接取和，保证表里两项加起来正好等于合计）。条数、种子或终点与上次不同时，old − last 里混着抽样差别，不算修订带来的移动。
//   “读数和事件带来”里也含截止日往后挪带来的移动（又一周没发生，也是信息）。
//
// 自检：上次与本次的 MODEL_VERSION、条数、种子、终点都相同时，old 必须复现 last（同一份代码、同一组读数，结果逐位相同，
//   差别只来自状态文件里的舍入）。年份存 6 位小数（舍入误差 ≤ 5e-7 年），容差 1e-6 年；份额存 4 位小数，容差 1e-4。
//   对不上就是方程或先验改了却没升版本：硬错误。另存一个世界线的逐位摘要（ensembleDigest），分位数对得上而摘要不同时只提醒
//   （也可能是运行环境的数学库不同）。
//
// 读数的预测分位（PIT）：读数按 t 稳定排序，每条用 t 严格更早的读数加权（calibrate），事件打开时 base 是 t 之前知道的事件信息
//   （eventLikelihoodBefore：日期严格早于 t 的事件算发生了，其余种类算“截至 min(t, 截止日) 未发生”），再算
//   PIT = Σ wᵢ·F(读数 | 世界线 i) / Σ wᵢ，F 是似然那个两段式误差分布的分布函数（twoPieceCdf）。
//   误差链（calibrate.ts 文件头“多条读数”）上第 2 条起，F 换成以链上更早各条为条件的分布函数（twoPieceCondCdf：
//   z ~ N(μᵢ, S)，μᵢ、S 由似然用的同一个卡尔曼滤波（chainPredictions）从更早各条在世界线 i 上的标准化残差算出）；链首与原来逐位相同。
//   同一信息被跳过的读数分位为 null。区间对称时这是精确的一步预测分布；不对称时是近似（似然用的联合分布不是逐步归一的，
//   差一个只依赖更早各条残差的归一化因子）。
//   每条读数第一次出现时的分位记进状态文件（recordedPits），以后不改；同一观测量按 t 相邻的两条记录分位都落在 80% 区间之外，
//   触发一次世界模型审核（PLAN.md「读数的规矩」）。
//   发布滞后（v1.5.1，calibrate.ts 文件头）：公开能力读数（及与它们同链的读数）的分位对 (世界线, β 节点) 一起加权：
//   PIT = Σₖ Σᵢ Wₖᵢ·F(读数 | 世界线 i, β = βₖ) / Σ Wₖᵢ，Wₖᵢ 是更早读数给的联合权重（nodeWeightsOf）；只有一个节点时与原来逐位相同。
//   报告另给 β 的后验（读数推断的发布滞后）。滞后处处为 0 时（ctx.releaseLag = NO_RELEASE_LAG）与 v1.5 逐位相同。
// 现实事件只追加、不改：上次存的事件这次没了或变了，提醒（不是硬错误）。事件校验没过是硬错误，同读数。

import { RELEASE_LAG, validateReading, validateRealEvent, type RealEvent, type ReleaseLagSpec } from '../data/observations';
import type { MilestoneKey } from '../sim/world';
import {
  calibrate, DISTRIBUTION_BY_QUANTITY, ESS_WARN_FRACTION, ensembleHorizonTrack, frontierReader, isPublicFrontierReading, kernelZ, labRevenueDriftKernel,
  nodeWeightsOf, OBSERVATION_QUANTITIES, observationKernel, observationSds, chainPredictions, planObservations, predict, QUANTITY_LABELS, releaseLagIsZero,
  Z975, type CalibrationResult, type ErrorChain, type Observation, type ObservationKernel, type ObservationQuantity,
} from './calibrate';
import { MILESTONE_KEYS, PARAM_COLUMNS, SERIES_KEYS, type Ensemble } from './ensemble';
import { eventLikelihood, eventLikelihoodBefore, type EventLikelihood } from './events';
import { normCdf } from './normal';
import { weightedQuantiles, weightedShare } from './stats';
import { milestoneQuantiles } from './summary';

// ============================================================================
// 常数
// ============================================================================

/** 状态文件格式的版本：字段有变就加一。2（2026-12）：加 eventLikelihood（事件似然用的事件与截止日）。 */
export const SYNC_STATE_SCHEMA = 2;
/** 还认的旧版本：1 没有事件似然，按“没有事件项”读（它就是这样算出来的）。 */
export const SYNC_STATE_SCHEMA_LEGACY: readonly number[] = [1];

/** 报告的里程碑：推演报告页顶部的四个（src/ui/forecast/labels.ts 的 HEADLINE_KEYS：AR、AGI、ROB、ASI），再加认知工作过半 COG50。 */
export const SYNC_MILESTONES = ['AR', 'AGI', 'ROB', 'ASI', 'COG50'] as const satisfies readonly MilestoneKey[];
export type SyncMilestone = (typeof SYNC_MILESTONES)[number];

/** 汇总的分位点 p10、p50、p90（报告页“八成”区间的口径）。 */
const QS = [0.1, 0.5, 0.9] as const;

/** 读数落在模型 80% 预测区间之外：分位低于 PIT_REVIEW_LO 或高于 PIT_REVIEW_HI（PLAN.md「读数的规矩」）。 */
export const PIT_REVIEW_LO = 0.1;
export const PIT_REVIEW_HI = 0.9;

/** 有效样本量占世界线的比例低于它时，推演模式要改用回火加 MCMC（PLAN.md「读数的规矩」的 5%，与 calibrate.ts 提醒的比例相同）。 */
export const ESS_MCMC_FRACTION = ESS_WARN_FRACTION;

/** 状态文件里存几位小数：年份 6 位（够做 1e-6 年的自检），份额与分位 4 位，有效样本量 1 位。读数原样存（下次要逐位重算）。 */
export const STATE_YEAR_DECIMALS = 6;
export const STATE_SHARE_DECIMALS = 4;
export const STATE_ESS_DECIMALS = 1;

/** 自检容差：年份 1e-6 年（存 6 位小数，舍入误差 ≤ 5e-7）；份额 1e-4（存 4 位小数，舍入误差 ≤ 5e-5）。 */
export const SELF_CHECK_TOL_YEARS = 1e-6;
export const SELF_CHECK_TOL_SHARE = 1e-4;

// ============================================================================
// 标准正态分布函数
// ============================================================================

/** 标准正态分布函数 Φ（2026-12 起定义在 normal.ts，事件似然也用它）；这里照旧导出。 */
export { normCdf };

// ============================================================================
// 读数的预测分位
// ============================================================================

const logit = (x: number): number => Math.log(x / (1 - x));
const logistic = (z: number): number => 1 / (1 + Math.exp(-z));

/** 标准化残差 z（2026-12 起定义在 calibrate.ts，误差链的似然也用它）；这里照旧导出。 */
export { kernelZ };

/**
 * 两段式误差分布的分布函数：给定一条世界线的模型读数 x，读数落在 y 及以下的概率。
 * z 是似然用的标准化残差 (g(x) − g(y))/sd_侧；modelBelow = x < y（这时用读数下侧的 sdLo，否则上侧的 sdHi，与似然同一规则）。
 * 分布：误差空间里众数是 g(x)，y 低于众数那一侧的尺度是 sdHi、高于众数那一侧是 sdLo，归一化常数 2/(√(2π)(sdLo + sdHi)) 对所有世界线相同，
 * 正是 kernelLogLik 省略的那个常数，所以这就是似然背后的分布。
 *   x < y：F = 1 − 2·sdLo/(sdLo + sdHi)·Φ(z)（z ≤ 0）；x ≥ y：F = 2·sdHi/(sdLo + sdHi)·Φ(−z)（z ≥ 0）。
 * 两侧相同时两式都是 Φ(−z)。区间不对称时不能只用 Φ(−z)：模型正好等于读数时 F 应是 sdHi/(sdLo + sdHi)（METR 13–2,645 小时那种区间约 0.79），
 * 不是 0.5。
 */
export function twoPieceCdf(z: number, modelBelow: boolean, sdLo: number, sdHi: number): number {
  const s = sdLo + sdHi;
  return modelBelow ? 1 - ((2 * sdLo) / s) * normCdf(z) : ((2 * sdHi) / s) * normCdf(-z);
}

/**
 * 误差链上第 k ≥ 2 条读数的条件分布函数（calibrate.ts 文件头“多条读数”的多元两段式正态）：给定链上更早各条在这条世界线上的标准化
 * 残差，这一条的 z 服从 N(μ, s²)，μ、s² 是 chainPredictions 的条件均值与方差；换回误差空间时每一侧仍用自己的尺度，
 * 归一化 D = sdHi·Φ(μ/s) + sdLo·Φ(−μ/s)。z、modelBelow 的含义同 twoPieceCdf。
 *   x < y：F = 1 − sdLo·Φ((z − μ)/s)/D（z ≤ 0）；x ≥ y：F = sdHi·Φ((μ − z)/s)/D（z ≥ 0）。
 * μ = 0、s = 1 时等于 twoPieceCdf；两侧相同时是 Φ((μ − z)/s)，即高斯链的条件分位。
 */
export function twoPieceCondCdf(z: number, modelBelow: boolean, sdLo: number, sdHi: number, mu: number, s: number): number {
  const d = sdHi * normCdf(mu / s) + sdLo * normCdf(-mu / s);
  return modelBelow ? 1 - (sdLo * normCdf((z - mu) / s)) / d : (sdHi * normCdf((mu - z) / s)) / d;
}

/**
 * 一条世界线上读数的分布函数值（似然的同一个核）。模型读数在误差空间里是 ±∞ 时取极限：x = +∞（或对数下 0、logit 下 0 和 1 的对侧）
 * 读数以下的概率是 0 或 1——这些世界线的似然本来就是 0，但它们在预测分布里是实打实的尾部，不该剔除。
 * 真正不合法的（NaN、对数下 < 0、logit 下不在 [0, 1] 里）返回 NaN，由调用方剔除。
 * cond 给出时是误差链上的条件分布函数（twoPieceCondCdf，μ、s 见那里）；两端的极限相同。
 */
function kernelCdf(k: ObservationKernel, x: number, cond: { mu: number; s: number } | null = null): number {
  if (x !== x) return NaN;
  if (k.logit) {
    if (x < 0 || x > 1) return NaN;
    if (x === 0) return 1;
    if (x === 1) return 0;
  } else if (k.log) {
    if (x < 0) return NaN;
    if (x === 0) return 1;
  }
  if (x === Infinity) return 0;
  if (x === -Infinity) return 1;
  if (cond) return twoPieceCondCdf(kernelZ(k, x), x < k.value, k.sdLo, k.sdHi, cond.mu, cond.s);
  return twoPieceCdf(kernelZ(k, x), x < k.value, k.sdLo, k.sdHi);
}

export interface PredictiveQuantile {
  /** 读数在模型预测分布里的分位（0–1）；算不了时为 null，原因见 note。 */
  pit: number | null;
  /** 模型读数不合法、被剔除的世界线所占的权重比例（剔除后其余重新归一）。 */
  droppedWeight: number;
  /** 模型读数本身（不加读数误差）的加权 p10 / p50 / p90，自然单位。收入是带漂移的核的中心（含 μ̄，不含它的不确定度）。 */
  predicted: [number, number, number] | null;
  note?: string;
}

/** 误差链上的条件：给定链上更早各条时这一条 z 的条件均值（每条世界线一个）与标准差。 */
export interface ChainCondition { mu: Float64Array; s: number }

/**
 * 误差链上第 k ≥ 1 条读数的条件（chainPredictions，与似然同一个卡尔曼滤波），更早各条的模型读数由 predictOf 给；链首或不进链为 null。
 */
export function chainCondition(
  n: number, chain: { chain: ErrorChain; k: number } | null, predictOf: (o: Observation) => ArrayLike<number>,
): ChainCondition | null {
  if (!chain || chain.k === 0) return null;
  const z = chain.chain.members.slice(0, chain.k).map((o) => {
    const ko = observationKernel(o), xo = predictOf(o), out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = kernelZ(ko, xo[i]);
    return out;
  });
  const { mu, s2 } = chainPredictions(chain.chain, z, chain.k, n);
  return { mu: mu[chain.k], s: Math.sqrt(s2[chain.k]) };
}

/** 分位的一个混合成分（v1.5.1）：一组模型读数、它们的权重（null = 等权）、误差链上的条件（链首或不进链为 null）。 */
export interface PitComponent {
  pred: ArrayLike<number>;
  weights: ArrayLike<number> | null;
  cond: ChainCondition | null;
}

/**
 * 两段式核（收入以外）的读数分位：Σ_c Σᵢ w_cᵢ·F(读数 | 成分 c, 世界线 i) / Σ w，模型读数不合法的剔除（剔除后其余重新归一）；
 * 加权 p10 / p50 / p90 取全部成分的模型读数。成分是 β 的节点（发布滞后，v1.5.1）；只有一个成分时与 v1.5 的 predictiveQuantile 逐位相同。
 * 误差链上第 k ≥ 1 条（cond 给出）F 以链上更早各条为条件（twoPieceCondCdf），更早某条在世界线 i 上的残差不合法（mu 为 NaN）的剔除。
 */
export function pitOfComponents(n: number, obs: Observation, comps: readonly PitComponent[]): PredictiveQuantile {
  const K = comps.length;
  const x = new Float64Array(K * n).fill(NaN);   // 模型读数（自然单位），剔除的为 NaN
  const wKept = new Float64Array(K * n);
  let wAll = 0, wSum = 0, fSum = 0;
  const k = observationKernel(obs);
  for (let c = 0; c < K; c++) {
    const { pred, weights, cond } = comps[c], off = c * n;
    for (let i = 0; i < n; i++) {
      const wi = weights ? weights[i] : 1;
      if (!(wi > 0)) continue;
      wAll += wi;
      // 更早某条的残差不合法（mu 为 NaN）时整条剔除：这样的世界线在那一条的似然里已经是 0
      const f = cond ? (Number.isFinite(cond.mu[i]) ? kernelCdf(k, pred[i], { mu: cond.mu[i], s: cond.s }) : NaN) : kernelCdf(k, pred[i]);
      if (f !== f) continue;
      wKept[off + i] = wi; wSum += wi; fSum += wi * f; x[off + i] = pred[i];
    }
  }
  if (!(wAll > 0)) return { pit: null, droppedWeight: 0, predicted: null, note: '所有世界线的权重都是 0' };
  const droppedWeight = (wAll - wSum) / wAll;
  if (!(wSum > 0)) return { pit: null, droppedWeight, predicted: null, note: '所有世界线的模型读数都不合法' };
  const q = weightedQuantiles(x, wKept, QS);
  return { pit: fSum / wSum, droppedWeight, predicted: [q[0], q[1], q[2]] };
}

/** 这条读数的分位要不要对 β 的节点混合：公开能力读数，或与公开能力读数在同一条误差链上（发布滞后，v1.5.1）。 */
export function releaseLagAffects(obs: Observation, chain: { chain: ErrorChain; k: number } | null): boolean {
  return isPublicFrontierReading(obs) || (chain !== null && chain.chain.members.some(isPublicFrontierReading));
}

/**
 * 读数在模型预测分布里的分位：Σ wᵢ·F(读数 | 世界线 i) / Σ wᵢ（权重省略 = 等权）。
 * 一般的量走 observationKernel + predict；收入走 labRevenueDriftKernel（与 logLikelihoods 的收入核同一组中心和方差）。
 * chain 是这条读数所在的误差链与它在链上的位置（planObservations 给出；不进链为 null）：位置 k ≥ 1 时 F 是以链上更早各条为条件的
 * 分布函数（twoPieceCondCdf，μ、s 来自 chainPredictions），更早某条在世界线 i 上的残差不合法的剔除；链首与不给 chain 逐位相同。
 * 收入不进链，chain 不起作用。
 * v1.5.1：lag 是发布滞后（默认 RELEASE_LAG）。公开能力读数（及与它们同链的读数）对 β 的节点混合（pitOfComponents），
 * nodeWeights[k] 是更早读数给的联合权重（calibrate.ts 的 nodeWeightsOf）；不给就用 weights × β 的先验权重。其余读数只有一个成分。
 * 滞后处处为 0 时与 v1.5 逐位相同。
 * 不判断读数会不会被 logLikelihoods 跳过（那是 runSync 的事）。
 */
export function predictiveQuantile(
  e: Ensemble, obs: Observation, weights?: ArrayLike<number> | null, chain: { chain: ErrorChain; k: number } | null = null,
  lag: ReleaseLagSpec = RELEASE_LAG, nodeWeights: readonly ArrayLike<number>[] | null = null,
): PredictiveQuantile {
  const n = e.n;
  if (obs.quantity === 'labRevenueUSDPerYear') {
    const x = new Float64Array(n).fill(NaN);   // 模型读数（自然单位），剔除的为 NaN
    const wKept = new Float64Array(n);
    let wAll = 0, wSum = 0, fSum = 0;
    const k = labRevenueDriftKernel(e, obs);
    const sLo = Math.sqrt(k.vLo), sHi = Math.sqrt(k.vHi), lnR = Math.log(obs.value);
    for (let i = 0; i < n; i++) {
      const wi = weights ? weights[i] : 1;
      if (!(wi > 0)) continue;
      wAll += wi;
      if (!k.ok[i]) continue;                     // aCog 比值不合法：剔除
      const r = k.r[i], below = r > 0;            // r > 0：模型低于读数，用 vLo（与 labRevenueDriftLogLik 同一规则）
      const f = twoPieceCdf(-r / (below ? sLo : sHi), below, sLo, sHi);
      if (f !== f) continue;
      wKept[i] = wi; wSum += wi; fSum += wi * f; x[i] = Math.exp(lnR - r);
    }
    if (!(wAll > 0)) return { pit: null, droppedWeight: 0, predicted: null, note: '所有世界线的权重都是 0' };
    const droppedWeight = (wAll - wSum) / wAll;
    if (!(wSum > 0)) return { pit: null, droppedWeight, predicted: null, note: '所有世界线的模型读数都不合法' };
    const q = weightedQuantiles(x, wKept, QS);
    return { pit: fSum / wSum, droppedWeight, predicted: [q[0], q[1], q[2]] };
  }
  const reader = frontierReader(ensembleHorizonTrack(e), lag);
  const predictAt = (beta: number): ((o: Observation) => Float64Array) => {
    const cache = new Map<Observation, Float64Array>();
    return (o) => {
      let v = cache.get(o);
      if (!v) { v = predict(e, o, { reader, beta }); cache.set(o, v); }
      return v;
    };
  };
  if (releaseLagIsZero(lag) || !releaseLagAffects(obs, chain)) {
    const p = predictAt(lag.betas[0]);
    return pitOfComponents(n, obs, [{ pred: p(obs), weights: weights ?? null, cond: chainCondition(n, chain, p) }]);
  }
  const comps = lag.betas.map((beta, k): PitComponent => {
    const p = predictAt(beta);
    let w: ArrayLike<number>;
    if (nodeWeights) w = nodeWeights[k];
    else {
      const wk = lag.weights[k], out = new Float64Array(n);
      for (let i = 0; i < n; i++) out[i] = (weights ? weights[i] : 1) * wk;
      w = out;
    }
    return { pred: p(obs), weights: w, cond: chainCondition(n, chain, p) };
  });
  return pitOfComponents(n, obs, comps);
}

/** 读数的 95% 区间：给了 ci95 就用它，否则由 logSd / sd / logitSd 换算。没有不确定度时为 null。 */
export function readingCi95(obs: Observation): [number, number] | null {
  if (obs.ci95) return [obs.ci95[0], obs.ci95[1]];
  const sds = observationSds(obs);
  if (!sds) return null;
  const [lo, hi] = sds, v = obs.value;
  if (obs.distribution === 'lognormal') return [v * Math.exp(-Z975 * lo), v * Math.exp(Z975 * hi)];
  if (obs.distribution === 'logitnormal') return [logistic(logit(v) - Z975 * lo), logistic(logit(v) + Z975 * hi)];
  return [v - Z975 * lo, v + Z975 * hi];
}

// ============================================================================
// 读数校验
// ============================================================================

const isQuantity = (q: string): q is ObservationQuantity => (OBSERVATION_QUANTITIES as readonly string[]).includes(q);
const nonEmpty = (s: unknown): boolean => typeof s === 'string' && s.trim().length > 0;

/**
 * 同步用的读数校验：observations.ts 的 validateReading（数值、时刻、窗口、不确定度），外加 READINGS 自己的要求：
 * role 是 reading，误差分布与观测量相符，写了 id、说明、来源和数据日期，AL4+ 份额写了指数版本，AECI 写了方法版本。返回错误列表（空 = 通过）。
 */
export function validateSyncReading(obs: Observation, tEnd: number): string[] {
  const errors: string[] = [];
  if (!nonEmpty(obs.id)) errors.push('缺 id');
  if (!isQuantity(obs.quantity)) return [...errors, `不认识的观测量“${String(obs.quantity)}”`];
  const r = validateReading({
    quantity: obs.quantity, value: obs.value, t: obs.t, tStart: obs.tStart, ci95: obs.ci95,
    logSd: obs.logSd, sd: obs.sd, logitSd: obs.logitSd, version: obs.version, frontier: obs.frontier,
  }, tEnd);
  if (!r.ok) errors.push(...r.errors);
  if (obs.role !== 'reading') errors.push(`role 应是 reading（现在是 ${String(obs.role)}）：起点锚放 ANCHORS，假设读数放 HYPOTHETICAL_READINGS`);
  if (obs.distribution !== DISTRIBUTION_BY_QUANTITY[obs.quantity]) {
    errors.push(`误差分布应是 ${DISTRIBUTION_BY_QUANTITY[obs.quantity]}（现在是 ${String(obs.distribution)}）`);
  }
  if (obs.quantity === 'anthropicAL4Share' && !nonEmpty(obs.version)) errors.push('AL4+ 读数要写指数版本（version）');
  if (obs.quantity === 'anthropicAECI' && !nonEmpty(obs.version)) errors.push('AECI 读数要写方法版本（version）');
  if (!nonEmpty(obs.label)) errors.push('缺说明（label）');
  if (!nonEmpty(obs.source)) errors.push('缺来源（source）');
  if (!nonEmpty(obs.asOf)) errors.push('缺数据日期（asOf）');
  return errors;
}

// ============================================================================
// 里程碑汇总
// ============================================================================

/** 一个里程碑的加权 p10 / p50 / p90（小数年；NaN = 落在“到终点未发生”里，即“之后”）与到终点已发生的比例。 */
export interface MilestoneStats { p10: number; p50: number; p90: number; reached: number }
export type MilestoneTable = Record<SyncMilestone, MilestoneStats>;

/** 与 summarize() 的里程碑同一算法（milestoneQuantiles + 已发生比例），所以数字和报告页一致。 */
function milestoneStats(e: Ensemble, key: MilestoneKey, w: ArrayLike<number> | null): MilestoneStats {
  const q = milestoneQuantiles(e, key, w, QS);
  const ms = e.milestones[key];
  return { p10: q[0], p50: q[1], p90: q[2], reached: weightedShare(e.n, w, (i) => ms[i] === ms[i]) };
}

function milestoneTable(e: Ensemble, w: ArrayLike<number> | null): MilestoneTable {
  const out = {} as MilestoneTable;
  for (const k of SYNC_MILESTONES) out[k] = milestoneStats(e, k, w);
  return out;
}

export interface PosteriorView {
  milestones: MilestoneTable;
  ess: number;
  essFraction: number;
  lowEss: boolean;
  degenerate: boolean;
}

function viewOf(e: Ensemble, c: CalibrationResult): PosteriorView {
  return { milestones: milestoneTable(e, c.weights), ess: c.ess, essFraction: c.essFraction, lowEss: c.lowEss, degenerate: c.degenerate };
}

/** 三个分位的移动（年）；NaN = 有一边落在“之后”，不可比。 */
export interface Shift { p10: number; p50: number; p90: number }
export interface MilestoneShift {
  /** 读数和事件带来：now − old（2026-12 起含事件；字段名照旧）。 */
  readings: Shift;
  /** 修订带来：old − last；条数、种子或终点与上次不同时为 null（不可比）。 */
  revision: Shift | null;
  /** 合计：readings + revision（按定义 = now − last）；revision 为 null 时也为 null。 */
  total: Shift | null;
}

const diff = (a: MilestoneStats, b: MilestoneStats): Shift => ({ p10: a.p10 - b.p10, p50: a.p50 - b.p50, p90: a.p90 - b.p90 });
const sum = (a: Shift, b: Shift): Shift => ({ p10: a.p10 + b.p10, p50: a.p50 + b.p50, p90: a.p90 + b.p90 });

/** 移动拆分：合计直接取两项之和，保证两项加起来正好等于合计。 */
export function splitShift(now: MilestoneStats, old: MilestoneStats, last: MilestoneStats | null): MilestoneShift {
  const readings = diff(now, old);
  if (!last) return { readings, revision: null, total: null };
  const revision = diff(old, last);
  return { readings, revision, total: sum(readings, revision) };
}

// ============================================================================
// 状态文件
// ============================================================================

export interface StoredMilestone { p10: number | null; p50: number | null; p90: number | null; reached: number }

/** 一条读数第一次出现时的分位，以及当时的模型版本和“现实同步到”的日期。以后不改。 */
export interface RecordedPit { id: string; pit: number | null; modelVersion: string; syncedThrough: string }

export interface SyncState {
  schemaVersion: number;
  modelVersion: string;
  /** config.ts 的 modelFingerprint()：版本加先验表与六类工作设定的指纹。 */
  modelFingerprint: string;
  /** observations.ts 的 REALITY_SYNCED_THROUGH。 */
  syncedThrough: string;
  n: number;
  seed: number;
  tEnd: number;
  /** 世界线的逐位摘要（ensembleDigest）：同一份代码、同一组条数和种子、同一个运行环境，摘要相同。 */
  ensembleDigest: string;
  /**
   * 算这份状态的运行环境（例如 'node v22.23.5'）。逐位摘要只在同一运行环境里可比：Node 版本不同，数学函数的末几位可能不同。
   * 2026-12-14 加，之前的文件没有这一项（读作“不知道”）。
   */
  runtime?: string;
  /** 本次的读数，原样、原顺序（下次的“上次读数”后验要逐位重算出本次的“本周”）。 */
  readings: Observation[];
  /** 按 t 排序。 */
  recordedPits: RecordedPit[];
  /** 本周后验的里程碑汇总（下次的“上次”）。 */
  milestones: Partial<Record<MilestoneKey, StoredMilestone>>;
  ess: { ess: number; essFraction: number };
  /**
   * 本次事件似然用的现实事件（原样、原顺序）与截止日（下次的“上次读数和事件”后验要逐位重算出本次的“本周”）。
   * 没打开事件似然时没有这一项（schema 1 的旧文件也没有），读作“没有事件项”。
   */
  eventLikelihood?: StoredEvents;
}

/** 状态文件里的事件似然：截止日（'YYYY-MM-DD'）与现实事件。 */
export interface StoredEvents { asOf: string; events: RealEvent[] }

const roundTo = (x: number, d: number): number => Number(x.toFixed(d));
const roundOrNull = (x: number, d: number): number | null => (Number.isFinite(x) ? roundTo(x, d) : null);
const nullToNaN = (x: number | null | undefined): number => (typeof x === 'number' ? x : NaN);

function storeMilestone(m: MilestoneStats): StoredMilestone {
  return {
    p10: roundOrNull(m.p10, STATE_YEAR_DECIMALS), p50: roundOrNull(m.p50, STATE_YEAR_DECIMALS), p90: roundOrNull(m.p90, STATE_YEAR_DECIMALS),
    reached: roundTo(m.reached, STATE_SHARE_DECIMALS),
  };
}

/** 读数对象的固定键序（状态文件的 diff 好读）。不在表里的键按字母序排在后面。 */
const OBS_KEY_ORDER = [
  'id', 'quantity', 't', 'tStart', 'value', 'ci95', 'logSd', 'sd', 'logitSd', 'distribution', 'version', 'frontier', 'role', 'label', 'source', 'asOf', 'note',
] as const;

/** 读数换成固定键序的普通对象（去掉值为 undefined 的键）。值原样保留。 */
export function canonicalObservation(o: Observation): Observation {
  const src = o as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const known = new Set<string>(OBS_KEY_ORDER);
  for (const k of OBS_KEY_ORDER) {
    const v = src[k];
    if (v === undefined) continue;
    out[k] = Array.isArray(v) ? [...(v as unknown[])] : v;
  }
  for (const k of Object.keys(src).filter((x) => !known.has(x)).sort()) if (src[k] !== undefined) out[k] = src[k];
  return out as unknown as Observation;
}

/** 事件对象的固定键序。不在表里的键按字母序排在后面。 */
const EVENT_KEY_ORDER = ['kind', 'date', 'label', 'source', 'note'] as const;

/** 事件换成固定键序的普通对象（去掉值为 undefined 的键）。值原样保留。 */
export function canonicalEvent(ev: RealEvent): RealEvent {
  const src = ev as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const known = new Set<string>(EVENT_KEY_ORDER);
  for (const k of EVENT_KEY_ORDER) if (src[k] !== undefined) out[k] = src[k];
  for (const k of Object.keys(src).filter((x) => !known.has(x)).sort()) if (src[k] !== undefined) out[k] = src[k];
  return out as unknown as RealEvent;
}

/** 状态文件的文本：2 空格缩进、键序固定、末尾换行。 */
export function serializeSyncState(s: SyncState): string {
  return `${JSON.stringify(s, null, 2)}\n`;
}

/** 解析状态文件（JSON.parse 之后的值）。格式不对时抛错。 */
export function parseSyncState(raw: unknown): SyncState {
  const fail = (why: string): never => { throw new Error(`状态文件格式不对：${why}`); };
  if (!raw || typeof raw !== 'object') fail('不是对象');
  const o = raw as Record<string, unknown>;
  const legacy = SYNC_STATE_SCHEMA_LEGACY.includes(o.schemaVersion as number);
  if (o.schemaVersion !== SYNC_STATE_SCHEMA && !legacy) {
    fail(`schemaVersion 是 ${String(o.schemaVersion)}，这版工具只认 ${[SYNC_STATE_SCHEMA, ...SYNC_STATE_SCHEMA_LEGACY].join('、')}`);
  }
  for (const k of ['modelVersion', 'modelFingerprint', 'syncedThrough', 'ensembleDigest'] as const) if (typeof o[k] !== 'string') fail(`${k} 不是字符串`);
  for (const k of ['n', 'seed', 'tEnd'] as const) if (typeof o[k] !== 'number') fail(`${k} 不是数`);
  if (!Array.isArray(o.readings)) fail('readings 不是数组');
  if (!Array.isArray(o.recordedPits)) fail('recordedPits 不是数组');
  for (const r of o.recordedPits as unknown[]) {
    const p = r as Record<string, unknown>;
    if (!p || typeof p.id !== 'string' || !(p.pit === null || typeof p.pit === 'number') || typeof p.modelVersion !== 'string' || typeof p.syncedThrough !== 'string') {
      fail('recordedPits 里有一项不对');
    }
  }
  if (o.runtime !== undefined && typeof o.runtime !== 'string') fail('runtime 不是字符串');
  if (!o.milestones || typeof o.milestones !== 'object') fail('milestones 不是对象');
  const ess = o.ess as Record<string, unknown> | undefined;
  if (!ess || typeof ess.ess !== 'number' || typeof ess.essFraction !== 'number') fail('ess 不对');
  if (o.eventLikelihood !== undefined) {
    if (legacy) fail(`schemaVersion ${String(o.schemaVersion)} 不该有 eventLikelihood`);
    const ev = o.eventLikelihood as Record<string, unknown> | null;
    if (!ev || typeof ev !== 'object' || typeof ev.asOf !== 'string' || !Array.isArray(ev.events)) fail('eventLikelihood 不对');
    for (const x of (ev as { events: unknown[] }).events) {
      const r = x as Record<string, unknown>;
      if (!r || typeof r !== 'object' || typeof r.kind !== 'string' || typeof r.date !== 'string') fail('eventLikelihood.events 里有一项不对');
    }
  }
  return o as unknown as SyncState;
}

/**
 * 世界线的逐位摘要：里程碑、参数、轨迹、终点时刻的全部字节，32 位一字做 FNV-1a。只用来发现“结果变了”，不是密码学摘要。
 * 开关的生效时刻（Ensemble.switches，2026-12 加）不在内：它们与里程碑是同一次推进记下的，加进来只会让旧状态文件的摘要无故对不上。
 */
export function ensembleDigest(e: Ensemble): string {
  let h = 0x811c9dc5;
  const eat = (a: Float64Array | Float32Array): void => {
    const u = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >>> 2);
    for (let i = 0; i < u.length; i++) { h ^= u[i]; h = Math.imul(h, 0x01000193); }
  };
  for (const k of MILESTONE_KEYS) eat(e.milestones[k]);
  for (const k of PARAM_COLUMNS) eat(e.params[k]);
  for (const k of SERIES_KEYS) eat(e.series[k]);
  eat(e.endT);
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ============================================================================
// 审核触发
// ============================================================================

export interface ReviewTrigger {
  quantity: ObservationQuantity;
  ids: [string, string];
  pits: [number, number];
  /** 两条里有本次新加的读数（否则之前的同步已经报过）。 */
  involvesNew: boolean;
}

const outside80 = (p: number): boolean => p < PIT_REVIEW_LO || p > PIT_REVIEW_HI;

/**
 * 同一观测量、按 t 相邻的两条读数，记录的分位都落在 80% 区间之外（任一侧）→ 触发世界模型审核。
 * “相邻”只数有记录分位的读数（分位为 null 的读数不是证据，不打断也不参与）。rows 须已按 t 排好。
 */
export function reviewTriggers(rows: readonly { obs: Observation; recordedPit: number | null; isNew: boolean }[]): ReviewTrigger[] {
  const out: ReviewTrigger[] = [];
  const lastByQ = new Map<ObservationQuantity, { id: string; pit: number; isNew: boolean }>();
  for (const r of rows) {
    if (r.recordedPit === null) continue;
    const q = r.obs.quantity, prev = lastByQ.get(q);
    if (prev && outside80(prev.pit) && outside80(r.recordedPit)) {
      out.push({ quantity: q, ids: [prev.id, r.obs.id], pits: [prev.pit, r.recordedPit], involvesNew: prev.isNew || r.isNew });
    }
    lastByQ.set(q, { id: r.obs.id, pit: r.recordedPit, isNew: r.isNew });
  }
  return out;
}

// ============================================================================
// 一次同步
// ============================================================================

/**
 * 里程碑分位对得上、逐位摘要却变了时的提醒。按上次与本次的运行环境分三种：
 * 环境不同：多半是 Node 版本带来的末几位差别，不是模型改动；环境相同：多半是方程有没升版本的小改动，要查清楚；
 * 有一边不知道：两种都可能。
 */
export function digestAlert(prevDigest: string, digest: string, prevRuntime: string | null, runtime: string | null): string {
  const head = `自检的里程碑分位都对得上，但世界线的逐位摘要变了（${prevDigest} → ${digest}）：`;
  if (prevRuntime && runtime && prevRuntime !== runtime) {
    return `${head}运行环境也变了（${prevRuntime} → ${runtime}），多半是数学函数末几位的差别，不是模型改动`;
  }
  if (prevRuntime && runtime) {
    return `${head}运行环境没变（${runtime}），多半是方程有没升版本的小改动，要查清楚再开 PR`;
  }
  return `${head}方程可能有没升版本的小改动，也可能是运行环境（Node 版本、数学库）不同（上次的状态文件没记运行环境）`;
}

export interface SyncContext {
  modelVersion: string;
  modelFingerprint: string;
  syncedThrough: string;
  /** 抽世界线用的种子（Ensemble 里没有存）。 */
  seed: number;
  /**
   * 现实事件（REAL_EVENTS，原顺序）。给出时打开事件似然，截止日是 syncedThrough（命令行总是给）；不给就没有事件项
   * （与接上事件之前逐位相同，测试用）。
   */
  events?: readonly RealEvent[];
  /** 运行环境（命令行给 'node ' + process.version）。不给就不知道，摘要变了时按“原因不明”提醒。 */
  runtime?: string;
  /** 公开能力读数的发布滞后（v1.5.1；不给 = RELEASE_LAG）。NO_RELEASE_LAG 时与 v1.5 逐位相同（测试用）。 */
  releaseLag?: ReleaseLagSpec;
}

export interface SyncReadingRow {
  obs: Observation;
  /** 本次新加的（上次的状态文件里没有它的记录分位）。 */
  isNew: boolean;
  /** 当前模型下重算的分位；跳过或算不了时为 null，原因见 pitNote。 */
  pit: number | null;
  pitNote?: string;
  /** 被 logLikelihoods 跳过（没进似然）。 */
  skipped: boolean;
  droppedWeight: number;
  predicted: [number, number, number] | null;
  /** 第一次出现时记下的分位（新读数就是本次的 pit）。 */
  recorded: RecordedPit;
  /** 加权用了几条更早的读数。 */
  conditionedOn: number;
  /** 误差链上更早的读数（分位以它们为条件）：几条、最近一条是谁、与最近一条误差的相关系数 (1 − f)·exp(−Δt/τ)；链首或不进链为 null。 */
  chain: { earlier: number; prevId: string; r: number } | null;
}

export type SyncAlertKind =
  | 'invalidReading' | 'degenerate' | 'selfCheck'
  | 'fingerprint' | 'digest' | 'review' | 'essMcmc' | 'essLow' | 'oldDegenerate' | 'oldFailed' | 'prevInvalidReading'
  | 'readingChanged' | 'readingRemoved' | 'syncDate'
  | 'invalidEvent' | 'eventSkipped' | 'prevInvalidEvent' | 'eventChanged' | 'eventRemoved';

export interface SyncAlert { kind: SyncAlertKind; hard: boolean; text: string }

export interface PreviousInfo {
  modelVersion: string; modelFingerprint: string; syncedThrough: string; n: number; seed: number; tEnd: number;
  readingCount: number; ess: number; essFraction: number;
  /** 上次的运行环境；旧文件没有时为 null。 */
  runtime: string | null;
  /** 上次的事件似然：截止日与事件件数；上次没打开（含 schema 1 的旧文件）为 null。 */
  events: { asOf: string; count: number } | null;
}

/** 本次与上次的事件似然（报告的「事件」一节）。 */
/** 发布滞后（v1.5.1）：β 的节点、先验与读数推断的后验。 */
export interface SyncReleaseLag {
  spec: ReleaseLagSpec;
  /** 本周读数的 β 后验；没有随 β 变的读数时等于先验。 */
  now: number[];
  /** 本周读数里随 β 变的读数有没有（没有时后验就是先验）。 */
  informative: boolean;
}

export interface SyncEvents {
  /** 本周用的（ctx.events 没给时为 null）。 */
  now: EventLikelihood | null;
  /** 上次读数和事件后验用的（上次没打开或没有上次时为 null）。 */
  old: EventLikelihood | null;
  /** 本周的现实事件里校验没过的（硬错误，不进任何计算）。 */
  invalid: { kind: string; date: string; reason: string }[];
}

export interface SyncResult {
  n: number; seed: number; tEnd: number;
  modelVersion: string; modelFingerprint: string; syncedThrough: string; ensembleDigest: string;
  previous: PreviousInfo | null;
  /** first：没有上次的状态；comparable：条数、种子、终点与上次相同；incomparable：不同。 */
  comparison: 'first' | 'comparable' | 'incomparable';
  /** 模型版本与上次相同；第一次为 null。 */
  sameModel: boolean | null;
  prior: PosteriorView;
  /** 当前模型 + 上次的读数；第一次或算不了时为 null。 */
  old: PosteriorView | null;
  now: PosteriorView;
  /** 上次存的本周后验（null 换成 NaN）。 */
  last: MilestoneTable | null;
  /** 移动拆分；第一次或 old 算不了时为 null。 */
  shifts: Record<SyncMilestone, MilestoneShift> | null;
  selfCheck: { ran: boolean; mismatches: string[] };
  /** 按 t 稳定排序（只含通过校验的读数）。 */
  rows: SyncReadingRow[];
  /** 没进似然的读数及原因（logLikelihoods 跳过的，加上校验没过的）。 */
  notInLikelihood: { id: string; reason: string }[];
  events: SyncEvents;
  /** 发布滞后的 β 后验（v1.5.1）。 */
  releaseLag: SyncReleaseLag;
  triggers: ReviewTrigger[];
  alerts: SyncAlert[];
  /** 有硬错误（自检没过、本周后验退化、读数校验没过）：命令行非零退出，也不写状态文件。 */
  hardError: boolean;
  /** 写回状态文件的内容（下次的“上次”）。 */
  nextState: SyncState;
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const yr = (x: number | null): string => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(STATE_YEAR_DECIMALS) : '之后');
const qLabel = (q: ObservationQuantity): string => QUANTITY_LABELS[q].label;

/** 自检：用上次的读数在当前模型上重算的里程碑（old）与上次存的（last）逐项比较。返回对不上的项。 */
function selfCheckMismatches(e: Ensemble, oldWeights: ArrayLike<number>, stored: SyncState['milestones']): string[] {
  const out: string[] = [];
  for (const key of Object.keys(stored)) {
    const s = stored[key as MilestoneKey];
    if (!(MILESTONE_KEYS as readonly string[]).includes(key) || !s) { out.push(`状态文件里的里程碑 ${key} 不认识`); continue; }
    const m = milestoneStats(e, key as MilestoneKey, oldWeights);
    for (const q of ['p10', 'p50', 'p90'] as const) {
      const a = m[q], b = s[q];
      const ok = b === null ? !Number.isFinite(a) : Number.isFinite(a) && Math.abs(a - b) <= SELF_CHECK_TOL_YEARS;
      if (!ok) out.push(`${key} ${q}：重算 ${yr(a)}，存的 ${yr(b)}`);
    }
    if (!(Math.abs(m.reached - s.reached) <= SELF_CHECK_TOL_SHARE)) {
      out.push(`${key} 到终点已发生：重算 ${m.reached.toFixed(STATE_SHARE_DECIMALS + 2)}，存的 ${s.reached}`);
    }
  }
  return out;
}

/**
 * 同一个 t 的读数共用一组条件权重：t 严格更早的读数；事件打开（events 不为 null）时 base 再乘 t 之前知道的事件信息
 * （eventLikelihoodBefore：日期严格早于 t 的事件算发生了，其余种类算“截至 min(t, asOf) 未发生”）。按 t 缓存。
 */
function conditioner(
  e: Ensemble, readings: readonly Observation[], events: readonly RealEvent[] | null, asOf: string, lag: ReleaseLagSpec,
): (t: number) => { c: CalibrationResult; count: number } {
  const cache = new Map<number, { c: CalibrationResult; count: number }>();
  return (t) => {
    let hit = cache.get(t);
    if (!hit) {
      const earlier = readings.filter((o) => o.t < t);
      const base = events ? eventLikelihoodBefore(e, events, t, asOf).lik : null;
      hit = { c: calibrate(e, earlier, base, lag), count: earlier.length };
      cache.set(t, hit);
    }
    return hit;
  };
}

/**
 * 一次同步：当前模型的世界线 e、本周的读数（READINGS，原顺序）、上次的状态（没有为 null）。
 * 报告要的全部数字、警报和下次的状态都在返回值里；不读写文件。
 */
export function runSync(e: Ensemble, readings: readonly Observation[], previous: SyncState | null, ctx: SyncContext): SyncResult {
  const alerts: SyncAlert[] = [];
  const lag = ctx.releaseLag ?? RELEASE_LAG;
  const hard = (kind: SyncAlertKind, text: string): void => { alerts.push({ kind, hard: true, text }); };
  const soft = (kind: SyncAlertKind, text: string): void => { alerts.push({ kind, hard: false, text }); };
  const notInLikelihood: { id: string; reason: string }[] = [];

  // ---- 校验本周的读数：没过的不进任何计算
  const seen = new Set<string>();
  const valid: Observation[] = [];
  for (const o of readings) {
    const errs = validateSyncReading(o, e.tEnd);
    if (seen.has(o.id)) errs.push('id 与前面的读数重复');
    seen.add(o.id);
    if (errs.length) {
      hard('invalidReading', `读数 ${o.id} 校验没过：${errs.join('；')}`);
      notInLikelihood.push({ id: o.id, reason: `校验没过：${errs.join('；')}` });
      continue;
    }
    valid.push(o);
  }

  // ---- 校验本周的现实事件（事件似然打开时）：没过的不进任何计算，硬错误（同读数）
  const evOn = ctx.events !== undefined;
  const validEvents: RealEvent[] = [];
  const invalidEvents: SyncEvents['invalid'] = [];
  if (ctx.events) {
    const kinds = new Set<string>();
    for (const ev of ctx.events) {
      const errs = validateRealEvent(ev, ctx.syncedThrough);
      if (kinds.has(ev.kind)) errs.push('同一种事件前面已经有一件（一条世界线上每种至多一次）');
      kinds.add(ev.kind);
      if (errs.length) {
        hard('invalidEvent', `现实事件 ${String(ev.kind)}（${String(ev.date)}）校验没过：${errs.join('；')}`);
        invalidEvents.push({ kind: String(ev.kind), date: String(ev.date), reason: errs.join('；') });
        continue;
      }
      validEvents.push(ev);
    }
  }
  const nowEv = evOn ? eventLikelihood(e, validEvents, ctx.syncedThrough) : null;
  for (const sk of nowEv?.skipped ?? []) soft('eventSkipped', `现实事件 ${sk.kind}（${sk.date}）没进似然：${sk.reason}`);

  // ---- 先验与本周
  const prior: PosteriorView = { milestones: milestoneTable(e, null), ess: e.n, essFraction: 1, lowEss: false, degenerate: false };
  const nowCal = calibrate(e, valid, nowEv?.lik ?? null, lag);
  const now = viewOf(e, nowCal);
  if (now.degenerate) hard('degenerate', '本周的读数让所有世界线的权重都是 0：读数与模型完全不相容');
  else if (now.essFraction < ESS_MCMC_FRACTION) {
    soft('essMcmc', `本周后验的有效样本量 ${now.ess.toFixed(0)} 条，只占 ${pct(now.essFraction)}（低于 ${pct(ESS_MCMC_FRACTION)}）：`
      + '按 PLAN.md「读数的规矩」，推演模式要改用信号面板那套回火加 MCMC（先试离线算 5 万条）');
  } else if (now.lowEss) {
    soft('essLow', `本周后验的有效样本量只有 ${now.ess.toFixed(0)} 条（${pct(now.essFraction)}）：结果由少数几条世界线决定`);
  }
  for (const s of nowCal.skipped) notInLikelihood.push(s);

  // ---- 上次
  let comparison: SyncResult['comparison'] = 'first';
  let sameModel: boolean | null = null;
  let old: PosteriorView | null = null, oldWeights: Float64Array | null = null;
  let last: MilestoneTable | null = null;
  const selfCheck = { ran: false, mismatches: [] as string[] };
  const digest = ensembleDigest(e);
  let prevInfo: PreviousInfo | null = null;
  let prevEv: EventLikelihood | null = null;
  const prevPits = new Map<string, RecordedPit>();
  if (previous) {
    const pe = previous.eventLikelihood ?? null;
    prevInfo = {
      modelVersion: previous.modelVersion, modelFingerprint: previous.modelFingerprint, syncedThrough: previous.syncedThrough,
      n: previous.n, seed: previous.seed, tEnd: previous.tEnd, readingCount: previous.readings.length,
      ess: previous.ess.ess, essFraction: previous.ess.essFraction,
      runtime: previous.runtime ?? null,
      events: pe ? { asOf: pe.asOf, count: pe.events.length } : null,
    };
    for (const p of previous.recordedPits) prevPits.set(p.id, p);
    comparison = previous.n === e.n && previous.seed === ctx.seed && previous.tEnd === e.tEnd ? 'comparable' : 'incomparable';
    sameModel = previous.modelVersion === ctx.modelVersion;
    last = {} as MilestoneTable;
    for (const k of SYNC_MILESTONES) {
      const s = previous.milestones[k];
      last[k] = { p10: nullToNaN(s?.p10), p50: nullToNaN(s?.p50), p90: nullToNaN(s?.p90), reached: nullToNaN(s?.reached) };
    }
    // 上次的读数在当前的校验下仍要通过，否则不进“上次读数”后验
    const prevValid = previous.readings.filter((o) => {
      const errs = validateSyncReading(o, e.tEnd);
      if (errs.length) soft('prevInvalidReading', `上次存的读数 ${o.id} 在当前的校验下不通过（没算进“上次读数”后验）：${errs.join('；')}`);
      return errs.length === 0;
    });
    try {
      // 上次的事件似然（上次没打开、或 schema 1 的旧文件：没有事件项，与上次的算法相同）
      if (pe) {
        const prevEvents = pe.events.filter((ev) => {
          const errs = validateRealEvent(ev, pe.asOf);
          if (errs.length) soft('prevInvalidEvent', `上次存的现实事件 ${String(ev.kind)}（${String(ev.date)}）在当前的校验下不通过（没算进“上次读数和事件”后验）：${errs.join('；')}`);
          return errs.length === 0;
        });
        prevEv = eventLikelihood(e, prevEvents, pe.asOf);
      }
      const c = calibrate(e, prevValid, prevEv?.lik ?? null, lag);
      old = viewOf(e, c);
      oldWeights = c.weights;
      if (old.degenerate) soft('oldDegenerate', '上次的读数在当前模型下让所有世界线的权重都是 0：修订让旧读数变得不可能，移动拆分没有意义');
    } catch (err) {
      soft('oldFailed', `上次的读数在当前模型下算不了：${err instanceof Error ? err.message : String(err)}`);
    }
    if (sameModel && previous.modelFingerprint !== ctx.modelFingerprint) {
      soft('fingerprint', `模型版本没变（${ctx.modelVersion}），但先验表或六类工作设定的指纹变了（${previous.modelFingerprint} → ${ctx.modelFingerprint}）：`
        + '只改了说明文字可以不管，改了数就要升 MODEL_VERSION');
    }
    if (sameModel && comparison === 'comparable' && oldWeights) {
      selfCheck.ran = true;
      selfCheck.mismatches = selfCheckMismatches(e, oldWeights, previous.milestones);
      if (selfCheck.mismatches.length) {
        hard('selfCheck', `自检没过：模型版本（${ctx.modelVersion}）、条数、种子、终点都和上次相同，用上次的读数重算的里程碑却和上次存的不一样，`
          + `方程或先验改了却没升 MODEL_VERSION。${selfCheck.mismatches.join('；')}`);
      } else if (previous.ensembleDigest !== digest) {
        soft('digest', digestAlert(previous.ensembleDigest, digest, previous.runtime ?? null, ctx.runtime ?? null));
      }
    }
    // 读数应只追加、不改
    const cur = new Map(valid.map((o) => [o.id, o]));
    for (const p of previous.readings) {
      const c = cur.get(p.id);
      if (!c) { if (!seen.has(p.id)) soft('readingRemoved', `上次的读数 ${p.id} 这次没有了：读数应只追加、不删`); continue; }
      if (JSON.stringify(canonicalObservation(c)) !== JSON.stringify(canonicalObservation(p))) {
        soft('readingChanged', `读数 ${p.id} 和上次存的不一样：读数应只追加、不改（改动带来的移动算在“读数和事件带来”里）`);
      }
    }
    // 现实事件也应只追加、不改（每种至多一件，按种类对）
    if (pe && ctx.events) {
      const cur = new Map(validEvents.map((ev) => [ev.kind as string, ev]));
      for (const p of pe.events) {
        const c = cur.get(p.kind);
        if (!c) {
          if (!ctx.events.some((x) => x.kind === p.kind)) soft('eventRemoved', `上次的现实事件 ${p.kind}（${p.date}）这次没有了：事件应只追加、不删`);
          continue;
        }
        if (JSON.stringify(canonicalEvent(c)) !== JSON.stringify(canonicalEvent(p))) {
          soft('eventChanged', `现实事件 ${p.kind} 和上次存的不一样：事件应只追加、不改（改动带来的移动算在“读数和事件带来”里）`);
        }
      }
    }
    if (!(ctx.syncedThrough > previous.syncedThrough)) {
      soft('syncDate', `“现实同步到”的日期没有往后挪（上次 ${previous.syncedThrough}，本次 ${ctx.syncedThrough}）：每次同步都要改 observations.ts 的 REALITY_SYNCED_THROUGH`);
    }
  }

  let shifts: SyncResult['shifts'] = null;
  if (old && last) {
    shifts = {} as Record<SyncMilestone, MilestoneShift>;
    for (const k of SYNC_MILESTONES) shifts[k] = splitShift(now.milestones[k], old.milestones[k], comparison === 'comparable' ? last[k] : null);
  }

  // ---- 读数的预测分位
  const skipReason = new Map(nowCal.skipped.map((s) => [s.id, s.reason]));
  const order = valid.map((o, i) => ({ o, i })).sort((a, b) => a.o.t - b.o.t || a.i - b.i).map((x) => x.o);
  const cond = conditioner(e, valid, evOn ? validEvents : null, ctx.syncedThrough, lag);
  // 误差链：与 calibrate(valid) 同一个 planObservations，所以跳过谁、链上有谁与似然一致
  const chains = new Map<Observation, { chain: ErrorChain; k: number }>();
  for (const p of planObservations(valid, e.grid.t[e.grid.t.length - 1])) if (p.chain) chains.set(p.obs, p.chain);
  const rows: SyncReadingRow[] = order.map((obs) => {
    let pit: number | null = null, pitNote: string | undefined, droppedWeight = 0;
    let predicted: [number, number, number] | null = null;
    const skipped = skipReason.has(obs.id);
    const { c, count } = cond(obs.t);
    const pos = chains.get(obs) ?? null;
    if (skipped) pitNote = skipReason.get(obs.id);
    else if (c.degenerate) pitNote = '这条之前的读数让所有世界线的权重都是 0';
    else {
      const q = predictiveQuantile(e, obs, c.weights, pos, lag, releaseLagIsZero(lag) ? null : nodeWeightsOf(c, lag));
      pit = q.pit; pitNote = q.note; droppedWeight = q.droppedWeight; predicted = q.predicted;
    }
    const before = prevPits.get(obs.id);
    const recorded: RecordedPit = before ?? {
      id: obs.id, pit: pit === null ? null : roundTo(pit, STATE_SHARE_DECIMALS), modelVersion: ctx.modelVersion, syncedThrough: ctx.syncedThrough,
    };
    return {
      obs, isNew: !before, pit, pitNote, skipped, droppedWeight, predicted, recorded, conditionedOn: count,
      chain: pos && pos.k > 0
        ? { earlier: pos.k, prevId: pos.chain.members[pos.k - 1].id, r: (1 - pos.chain.f) * pos.chain.r[pos.k] }
        : null,
    };
  });

  const triggers = reviewTriggers(rows.map((r) => ({ obs: r.obs, recordedPit: r.recorded.pit, isNew: r.isNew })));
  for (const tr of triggers) {
    soft('review', `触发世界模型审核：${qLabel(tr.quantity)}连续两条读数落在模型 80% 区间之外（${tr.ids[0]} 记录时分位 ${tr.pits[0].toFixed(3)}，`
      + `${tr.ids[1]} ${tr.pits[1].toFixed(3)}）${tr.involvesNew ? '' : '；两条都不是本次新加的，之前的同步已经报过'}`);
  }

  const nextState: SyncState = {
    schemaVersion: SYNC_STATE_SCHEMA,
    modelVersion: ctx.modelVersion,
    modelFingerprint: ctx.modelFingerprint,
    syncedThrough: ctx.syncedThrough,
    n: e.n,
    seed: ctx.seed,
    tEnd: e.tEnd,
    ensembleDigest: digest,
    ...(ctx.runtime ? { runtime: ctx.runtime } : {}),
    readings: valid.map(canonicalObservation),
    recordedPits: rows.map((r) => ({ id: r.recorded.id, pit: r.recorded.pit, modelVersion: r.recorded.modelVersion, syncedThrough: r.recorded.syncedThrough })),
    milestones: Object.fromEntries(SYNC_MILESTONES.map((k) => [k, storeMilestone(now.milestones[k])])),
    ess: { ess: roundTo(now.ess, STATE_ESS_DECIMALS), essFraction: roundTo(now.essFraction, STATE_SHARE_DECIMALS) },
  };
  if (evOn) nextState.eventLikelihood = { asOf: ctx.syncedThrough, events: validEvents.map(canonicalEvent) };

  return {
    n: e.n, seed: ctx.seed, tEnd: e.tEnd,
    modelVersion: ctx.modelVersion, modelFingerprint: ctx.modelFingerprint, syncedThrough: ctx.syncedThrough, ensembleDigest: digest,
    previous: prevInfo, comparison, sameModel, prior, old, now, last, shifts, selfCheck, rows, notInLikelihood,
    events: { now: nowEv, old: prevEv, invalid: invalidEvents },
    releaseLag: { spec: lag, now: nowCal.releaseLag ? nowCal.releaseLag.posterior : [...lag.weights], informative: nowCal.releaseLag !== null },
    triggers, alerts, hardError: alerts.some((a) => a.hard), nextState,
  };
}
