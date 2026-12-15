// calibrate.ts — 用观测给世界线加权（粒子滤波的一步，不改方程）。推演报告的“观测更新”和游戏的信号面板共用这一段代码。
// 只读 Ensemble 的数据（网格轨迹、参数列），不关心它是怎么产生的（一次跑完、Worker 分片合并、游戏里的候选世界线）。
// 纯函数；唯一的随机数是 systematicResample 的种子，走 src/sim/rng.ts。
//
// 似然：每个观测给一个“两段式”误差分布——lognormal 在对数空间、normal 在线性空间，中心是读数，
//   读数以下和以上各用自己的标准差：sd_下 = (中心 − 95% 下限)/1.96，sd_上 = (95% 上限 − 中心)/1.96。
//   来源给的 95% 区间常常不对称（例如 110 天，63–150 天），两段式能原样保留它；给 logSd / sd 时两边相同。
//   两段式的归一化常数对所有世界线相同，所以 logLikelihood 省略它。
//   v1.4 多一种 logitnormal（误差在 logit 空间，给 Anthropic AL4+ 份额这类 0–1 之间、会贴近两端的份额读数）。
//   模型读数不合法（≤ 0 却要取对数、logit 却不在 (0, 1) 里、NaN、+∞）时似然为 0（对数似然 −∞）。
//
// 多条读数（2026-12）：同一观测量、同一口径版本（Observation.version）的现实读数是一条误差链，误差按时间相关，不当成互相独立
//   （PLAN.md「读数的规矩」）。每条读数在每条世界线上的标准化残差 z（kernelZ；−z²/2 正是 kernelLogLik）当成标准正态，链上各条的
//   z = √(1 − f)·a + √f·b：a 是共用的部分，按 t 是 AR(1)（相隔 Δt 相关 r = exp(−Δt/τ)），b 是每条自己的、互相独立的部分；
//   τ、f 按观测量取（observations.ts 的 READING_ERROR_CORRELATION，那里写了为什么要有 b）。两条不同读数的相关系数是 (1 − f)·r。
//   似然按到达顺序分解：链首（和只有一条的链）的项就是原来的 −z²/2；第 k ≥ 2 条换成 −(z_k − μ_k)²/(2·S_k)，μ_k、S_k 是给定链上更早
//   各条时 z_k 的条件均值与方差，由潜变量 a 上的卡尔曼滤波精确算出（chainPredictions；S_k 对所有世界线相同，省掉的 ½·ln S_k 是常数）。
//   所以单条读数、不同链的读数，对数似然与各条独立相加逐位相同。联合分布是多元两段式正态（误差空间的密度 ∝ z 的多元正态密度），
//   归一化常数只依赖 τ、f 和各条两侧的标准差，对所有世界线相同，省略常数仍是精确的似然。
//   为什么不用高斯 copula（把 z 换成 Φ⁻¹(两段式分布函数)）：区间对称时两者完全相同；区间不对称时（METR 13–2,645 小时那种），
//   copula 让链上每多一条读数都把权重往两段式窄的那一侧推，几天内近乎重复的读数推到 sdHi/sdLo 倍（METR 那种区间约 3.7 倍），
//   一串落在先验中位上的季度读数也会把后验推到中位以下。用 z 没有这个偏差。代价：区间不对称时，链上第 2 条起各条的边际分布不再正好是
//   两段式（链首仍是），同步报告的条件分位（forecast/sync.ts）是近似的。
//   同一链上同一时刻的读数是同一信息：只用数组里靠前的一条，其余跳过。收入读数（只用最新一条）、起点锚、假设读数不进链。

import { LOGIT_AR_SHARE, startCogShare, T0 } from '../data/priors';
import { START } from '../data/start2027';
import {
  AL4_ANCHOR, DISTRIBUTION_BY_QUANTITY, ECI_FRONTIER_START, ECI_POINTS_PER_DOUBLING, LAB_REVENUE_DRIFT, LAB_REVENUE_LIKELIHOOD_ANCHOR, LAB_REVENUE_START_USD,
  OBSERVATION_QUANTITIES, READING_ERROR_CORRELATION,
} from '../data/observations';
import { createRng } from '../sim/rng';
import type { Ensemble, SeriesKey } from './ensemble';
import { DAYS_PER_YEAR } from './montecarlo';
import { effectiveSampleSize } from './stats';

// ============================================================================
// 观测
// ============================================================================

/** 可观测量。 */
export type ObservationQuantity =
  /** 前沿模型 50% 时间跨度，小时（时刻 t）。 */
  | 'horizonHours'
  /** 时间跨度在窗口 [tStart, t] 上的翻倍时间，天。 */
  | 'horizonDoublingDays'
  /**
   * Epoch 能力指数（ECI）的前沿纪录，分（时刻 t）。代理：起点的前沿 ECI + 每次时间跨度翻倍对应的分数 × 时间跨度相对起点的翻倍次数
   * （observations.ts 的 ECI_FRONTIER_START、ECI_POINTS_PER_DOUBLING）。只取时间跨度的增量，所以与 H0 的取值无关。
   */
  | 'eciFrontier'
  /** 全球 AI 数据中心 IT 功率，GW。 */
  | 'aiPowerGW'
  /** 认知工作已替代份额（0–1）。 */
  | 'cogShareInUse'
  /** 研究提速倍数：同样的人和实验算力，有 AI 助力的研究速度 ÷ 没有的（v1.3.1 起 CES 口径，world.researchSpeedup；σ_R = 1 时是 mL^aL）。 */
  | 'researchSpeedup'
  /** 通用机器人年出货量，台/年；给了 tStart 时是窗口内的平均年产量。 */
  | 'robotShipmentsPerYear'
  /** OpenAI 与 Anthropic 年化收入合计，美元/年。代理：与认知工作已替代份额成正比（WORLD_MODEL.md「路标」）。 */
  | 'labRevenueUSDPerYear'
  /**
   * v1.4：Anthropic AI 研发自动化指数里 AL4+（AI 主导或全自主）的研发任务占人时的份额（0–1，时刻 t）。模型侧见 al4ShareFromG：
   * logit AL4(t) = logit 0.26 + λ_AL·s_A·(G(t) − G(2026-08))，锚点 2026-08 的 26%（observations.ts 的 AL4_ANCHOR）只定偏移。
   * 读数要带指数版本（Observation.version）：任务篮会重做版本，只有与锚点同一版本的读数才进似然。
   */
  | 'anthropicAL4Share';

export { OBSERVATION_QUANTITIES, DISTRIBUTION_BY_QUANTITY };

/** 各量的中文名与单位（界面用）。 */
export const QUANTITY_LABELS: Readonly<Record<ObservationQuantity, { label: string; unit: string }>> = {
  horizonHours: { label: '时间跨度', unit: '小时' },
  horizonDoublingDays: { label: '时间跨度翻倍时间', unit: '天' },
  eciFrontier: { label: '前沿能力指数（Epoch ECI）', unit: '分' },
  aiPowerGW: { label: 'AI 用电', unit: 'GW' },
  cogShareInUse: { label: '认知工作已替代份额', unit: '份额' },
  researchSpeedup: { label: '研究提速倍数', unit: '倍' },
  robotShipmentsPerYear: { label: '通用机器人年出货量', unit: '台/年' },
  labRevenueUSDPerYear: { label: '头部实验室年化收入（OpenAI + Anthropic）', unit: '美元/年' },
  anthropicAL4Share: { label: 'Anthropic 研发自动化指数 AL4+ 份额', unit: '份额' },
};

/**
 * 观测的角色：
 * - anchor：起点之前（2027-01-01 之前）的读数，模型的起点已经用过它们。只列出，永远不进入似然。
 * - reading：起点之后的现实读数，按季度追加到 data/observations.ts。
 * - hypothetical：报告里“如果…”按钮用的假设读数，明确标注不是现实。
 */
export type ObservationRole = 'anchor' | 'reading' | 'hypothetical';

export interface Observation {
  id: string;
  quantity: ObservationQuantity;
  /** 读数所指的时刻（小数年）；窗口类读数是窗口终点。 */
  t: number;
  /** 窗口起点（翻倍时间必填；年出货量可选）。 */
  tStart?: number;
  value: number;
  /** 95% 区间 [下限, 上限]。与 logSd / sd 三选一；anchor 可以都不给（来源没给区间）。 */
  ci95?: readonly [number, number];
  /** 对数空间（自然对数）的标准差，只用于 lognormal。 */
  logSd?: number;
  /** 线性空间的标准差，只用于 normal。 */
  sd?: number;
  /** logit 空间的标准差，只用于 logitnormal（v1.4）。 */
  logitSd?: number;
  distribution: 'lognormal' | 'normal' | 'logitnormal';
  /**
   * 读数所用口径的版本（v1.4）。会重做版本的指数（Anthropic AL4+）必填：只有与锚点同一版本的读数才进似然（logLikelihoods 跳过别的版本）。
   */
  version?: string;
  role: ObservationRole;
  /** 中文说明。 */
  label: string;
  source: string;
  /** 现实数字的日期 'YYYY-MM-DD' | 'YYYY-MM' | 'YYYY'；假设读数写 '假设'。 */
  asOf: string;
  note?: string;
}

/**
 * （M5 P5）只进游戏信号面板似然的可观测量。推演报告页的观测更新暂不接：predict 不认它（世界线网格里没有 eff 的序列），
 * data/observations.ts 的可观测量表里也没有它，所以不并进 ObservationQuantity（那张表与报告页的输入框按它穷举）。
 */
export type PanelOnlyQuantity =
  /** 世界前沿芯片的每瓦算力，FLOP/s/W（= FLOP/J）：H100 的能效 × 10^eff（世界层 eff 的定义），不含玩家自己的科技倍数。 */
  | 'frontierFlopsPerWatt';

export const PANEL_ONLY_QUANTITY_LABELS: Readonly<Record<PanelOnlyQuantity, { label: string; unit: string }>> = {
  frontierFlopsPerWatt: { label: '前沿芯片每瓦算力', unit: 'FLOP/s/W' },
};

/** 信号面板的观测：同 Observation，可观测量多一种 PanelOnlyQuantity。似然走同一个 observationKernel / kernelLogLik。 */
export type PanelObservation = Omit<Observation, 'quantity'> & { quantity: ObservationQuantity | PanelOnlyQuantity };

/** 标准正态的 97.5% 分位数：95% 区间的半宽 = 1.96 σ。 */
export const Z975 = 1.959963984540054;

// ============================================================================
// 模型读数
// ============================================================================

/** 起点的认知工作已替代份额（由六类工作的起点份额 done0 按工资份额加权，定义在 priors.ts）：v1 约 2.45%。 */
export { startCogShare };
/** 收入代理：每单位认知工作已替代份额对应的头部实验室年化收入，美元/年。 */
export const LAB_REVENUE_PER_COG_SHARE = LAB_REVENUE_START_USD / startCogShare();

// 下面三个换算是“可观测量的定义”，predict、游戏的信号读数（sim/signals.ts 生成真值）和信号面板（forecast/signalPanel.ts 算候选
// 世界线的读数）共用，保证三处对同一个量用的是同一个式子。

/** 时间跨度在窗口上的翻倍时间，天：窗口两端的 log10(时间跨度/小时) 与窗口长度（年）。没涨（或倒退）时为 +∞。 */
export function doublingDaysFromLog10(log10Start: number, log10End: number, years: number): number {
  const dl = log10End - log10Start;
  return dl > 0 ? (DAYS_PER_YEAR * Math.log10(2) * years) / dl : Infinity;
}

/** 窗口内的平均年产量：两端年产量的对数平均（指数增长时精确）。 */
export function windowMeanRate(start: number, end: number): number {
  return start === end ? start : (end - start) / Math.log(end / start);
}

/** 收入代理：认知工作已替代份额 → 头部实验室年化收入，美元/年。 */
export function labRevenueFromCogShare(aCog: number): number {
  return aCog * LAB_REVENUE_PER_COG_SHARE;
}

/**
 * （M5 P5）世界前沿芯片的每瓦算力，FLOP/s/W：世界层的 eff（每瓦算力累计进步，OOM）→ H100 × 10^eff。游戏季度读数的真值
 * （sim/signals.ts）和信号面板的候选世界线共用这个式子。游戏里的芯片能效不读它（W-22）：sim/chips.worldChipFlopsPerJ 读的是读数的累计最大值。
 */
export function frontierFlopsPerWattFromEff(eff: number): number {
  return START.engineering.chipEfficiencyH100.value * Math.pow(10, eff);
}

/**
 * AL4+ 模型侧用的“2027 年初 G 的增速”Ġ0 的窗口，年：Ġ0 = (G(T0 + 窗口) − G(T0)) / 窗口。取一个季度（13 周），正好是世界线网格的
 * 第二个点，与分析试算（AR.md 的 lib_ar.mjs modelAL：dG0 = G 第 13 周 / 0.25）同一口径。是可观测量定义的一部分，不是模型参数。
 */
export const AL4_G_RATE_WINDOW = 13 / 52;

const logitOf = (x: number): number => Math.log(x / (1 - x));

/**
 * v1.4：Anthropic AL4+ 份额的模型读数（纯函数；predict 与测试共用）。
 *   logit AL4(t) = logit 0.26 + λ_AL·s_A·(G(t) − G(t_锚))，
 *   s_A = (logit 0.997 − logit a_R0)/G_AR：这条线 a_R 的 logit 每量级斜率（a_R(G) 的式子在封底时也是这个斜率）；
 *   G(t_锚) ≈ G(T0) − (T0 − t_锚)·Ġ0（锚点 2026-08 在起点之前，用 2027 年初的 G 增速往回推，约 −0.42·Ġ0）。
 * 参数：gSinceT0 = G(t) − G(T0)，gRate0 = Ġ0（OOM/年）。锚点的 26% 只定偏移、不进似然；λ_AL 是两个 logit 斜率之比（priors.ts）。
 */
export function al4ShareFromG(aR0: number, gAR: number, lamAL: number, gSinceT0: number, gRate0: number): number {
  const sA = (LOGIT_AR_SHARE - logitOf(aR0)) / gAR;
  const z = logitOf(AL4_ANCHOR.value) + lamAL * sA * (gSinceT0 + (T0 - AL4_ANCHOR.t) * gRate0);
  return 1 / (1 + Math.exp(-z));
}

/** 网格插值位置：t 落在 [t_g, t_{g+1}]，权重 frac。超出网格抛错。 */
function gridPos(e: Ensemble, t: number): { g: number; frac: number } {
  const gt = e.grid.t, nG = gt.length;
  if (!(nG > 0) || !(t >= gt[0] - 1e-9) || !(t <= gt[nG - 1] + 1e-9)) {
    throw new Error(`观测时刻 ${t} 超出世界线记录的范围 [${gt[0]}, ${gt[nG - 1]}]`);
  }
  if (t >= gt[nG - 1]) return { g: nG - 1, frac: 0 };
  let lo = 0, hi = nG - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (gt[mid] <= t) lo = mid; else hi = mid; }
  return { g: lo, frac: Math.max(0, (t - gt[lo]) / (gt[lo + 1] - gt[lo])) };
}

/** 对所有世界线读出存储空间里的插值（log10 序列即在 log10 空间线性插值）。 */
function interpStored(e: Ensemble, key: SeriesKey, t: number): Float64Array {
  const { g, frac } = gridPos(e, t);
  const nG = e.grid.t.length, data = e.series[key], out = new Float64Array(e.n);
  for (let i = 0; i < e.n; i++) {
    const a = data[i * nG + g];
    out[i] = frac === 0 ? a : a + (data[i * nG + g + 1] - a) * frac;
  }
  return out;
}
const pow10 = (a: Float64Array): Float64Array => a.map((x) => Math.pow(10, x));

/** 模型对这个观测的读数，每条世界线一个值。 */
export function predict(e: Ensemble, obs: Observation): Float64Array {
  const needWindow = obs.quantity === 'horizonDoublingDays';
  if (needWindow && obs.tStart === undefined) throw new Error(`观测 ${obs.id}：翻倍时间需要窗口起点 tStart`);
  switch (obs.quantity) {
    case 'horizonHours': return pow10(interpStored(e, 'log10HorizonH', obs.t));
    case 'horizonDoublingDays': {
      const t0 = obs.tStart as number;
      const a = interpStored(e, 'log10HorizonH', t0), b = interpStored(e, 'log10HorizonH', obs.t);
      const out = new Float64Array(e.n);
      for (let i = 0; i < e.n; i++) out[i] = doublingDaysFromLog10(a[i], b[i], obs.t - t0);
      return out;
    }
    case 'eciFrontier': {
      // ECI(t) = 起点 ECI + 每次翻倍的分数 × log2(H(t)/H(T0))。
      const a = interpStored(e, 'log10HorizonH', T0), b = interpStored(e, 'log10HorizonH', obs.t);
      const perLog10 = ECI_POINTS_PER_DOUBLING / Math.log10(2);
      return b.map((x, i) => ECI_FRONTIER_START + perLog10 * (x - a[i]));
    }
    case 'aiPowerGW': return pow10(interpStored(e, 'log10AiPowerGW', obs.t));
    case 'cogShareInUse': return interpStored(e, 'aCog', obs.t);
    case 'researchSpeedup': return pow10(interpStored(e, 'log10ResearchSpeedup', obs.t));
    case 'robotShipmentsPerYear': {
      const b = pow10(interpStored(e, 'log10RobotProdPerYr', obs.t));
      if (obs.tStart === undefined) return b;
      const a = pow10(interpStored(e, 'log10RobotProdPerYr', obs.tStart));
      // 窗口内平均年产量：对数平均（指数增长时精确）。
      return b.map((pb, i) => windowMeanRate(a[i], pb));
    }
    case 'labRevenueUSDPerYear': return interpStored(e, 'aCog', obs.t).map(labRevenueFromCogShare);
    case 'anthropicAL4Share': {
      const g0 = interpStored(e, 'G', T0), g1 = interpStored(e, 'G', T0 + AL4_G_RATE_WINDOW), gt = interpStored(e, 'G', obs.t);
      const P = e.params, out = new Float64Array(e.n);
      for (let i = 0; i < e.n; i++) out[i] = al4ShareFromG(P.aR0[i], P.G_AR[i], P.lamAL[i], gt[i] - g0[i], (g1[i] - g0[i]) / AL4_G_RATE_WINDOW);
      return out;
    }
  }
}

// ============================================================================
// 似然与权重
// ============================================================================

/** 误差分布的空间：lognormal → 自然对数，logitnormal → logit（v1.4），normal → 原值。 */
function errorSpace(dist: Observation['distribution']): (x: number) => number {
  return dist === 'lognormal' ? Math.log : dist === 'logitnormal' ? logitOf : (x: number) => x;
}

/** 两段式标准差 [下侧, 上侧]，在误差分布的空间里（lognormal 为自然对数空间，logitnormal 为 logit 空间）。没有不确定度时返回 null。 */
export function observationSds(obs: Observation | PanelObservation): [number, number] | null {
  const dist = obs.distribution;
  if (obs.ci95) {
    const [lo, hi] = obs.ci95;
    const f = errorSpace(dist);
    const c = f(obs.value), l = f(lo), h = f(hi);
    return [(c - l) / Z975, (h - c) / Z975];
  }
  if (dist === 'lognormal' && obs.logSd !== undefined) return [obs.logSd, obs.logSd];
  if (dist === 'normal' && obs.sd !== undefined) return [obs.sd, obs.sd];
  if (dist === 'logitnormal' && obs.logitSd !== undefined) return [obs.logitSd, obs.logitSd];
  return null;
}

/**
 * 一个观测的误差分布，预先算好（共用似然的核心：observationLogLik 和信号面板 forecast/signalPanel.ts 都走 kernelLogLik，
 * 保证两处对同一个读数用的是同一条似然式子）。
 */
export interface ObservationKernel {
  /** 是否对数正态（误差在自然对数空间）。 */
  log: boolean;
  /** v1.4：是否 logit 正态（误差在 logit 空间，读数是 0–1 之间的份额）。只有 logitnormal 的观测才带这个键。 */
  logit?: true;
  /** 中心：lognormal 为 ln(读数)，logitnormal 为 logit(读数)，normal 为读数。 */
  center: number;
  /** 读数本身（模型读数低于它用下侧标准差，否则用上侧）。 */
  value: number;
  sdLo: number;
  sdHi: number;
}

/** 观测 → 误差分布。没有可用的不确定度时抛错。 */
export function observationKernel(obs: Observation | PanelObservation): ObservationKernel {
  const sds = observationSds(obs);
  if (!sds || !(sds[0] > 0) || !(sds[1] > 0)) throw new Error(`观测 ${obs.id} 没有可用的不确定度`);
  const log = obs.distribution === 'lognormal';
  if (obs.distribution === 'logitnormal') return { log, logit: true, center: logitOf(obs.value), value: obs.value, sdLo: sds[0], sdHi: sds[1] };
  return { log, center: log ? Math.log(obs.value) : obs.value, value: obs.value, sdLo: sds[0], sdHi: sds[1] };
}

/** 一个模型读数 x 在这个误差分布下的对数似然（省略常数）；x 不合法（NaN、±∞、对数却 ≤ 0、logit 却不在 (0, 1) 里）时为 −∞。 */
export function kernelLogLik(k: ObservationKernel, x: number): number {
  if (!Number.isFinite(x) || (k.log && !(x > 0))) return -Infinity;
  if (k.logit) {
    if (!(x > 0 && x < 1)) return -Infinity;
    const zl = (logitOf(x) - k.center) / (x < k.value ? k.sdLo : k.sdHi);
    return -0.5 * zl * zl;
  }
  const z = ((k.log ? Math.log(x) : x) - k.center) / (x < k.value ? k.sdLo : k.sdHi);
  return -0.5 * z * z;
}

/**
 * 与 kernelLogLik 同一式子的标准化残差 z = (g(x) − 中心)/sd_侧（g 是 ln、logit 或原值；模型读数 x 低于读数用 sd_下，否则用 sd_上），
 * 满足 −z²/2 = kernelLogLik(k, x)（tests/sync-report.test.ts 逐位核对）。x 不合法（NaN、±∞、取对数却 ≤ 0、logit 却不在 (0, 1) 里）
 * 时返回 NaN。误差链的似然（chainPredictions、chainLogLik）和同步报告的分位（forecast/sync.ts）都用它。
 */
export function kernelZ(k: ObservationKernel, x: number): number {
  if (!Number.isFinite(x) || (k.log && !(x > 0))) return NaN;
  if (k.logit) {
    if (!(x > 0 && x < 1)) return NaN;
    return (logitOf(x) - k.center) / (x < k.value ? k.sdLo : k.sdHi);
  }
  return ((k.log ? Math.log(x) : x) - k.center) / (x < k.value ? k.sdLo : k.sdHi);
}

/**
 * 误差链上第 k ≥ 2 条读数在一条世界线上的对数似然项（省略常数）：−(z − μ)²/(2·S)，z 是这一条的标准化残差（kernelZ），μ、S 是给定链上
 * 更早各条时它的条件均值与方差（chainPredictions）。z 或 μ 不是有限数（这一条或更早一条的模型读数不合法）时为 −∞，与 kernelLogLik 一致。
 */
export function chainLogLik(z: number, mu: number, s2: number): number {
  if (!Number.isFinite(z) || !Number.isFinite(mu)) return -Infinity;
  const d = z - mu;
  return (-0.5 * d * d) / s2;
}

/** 单个观测在每条世界线上的对数似然（省略常数）。 */
export function observationLogLik(pred: ArrayLike<number>, obs: Observation): Float64Array {
  const k = observationKernel(obs);
  const out = new Float64Array(pred.length);
  for (let i = 0; i < pred.length; i++) out[i] = kernelLogLik(k, pred[i]);
  return out;
}

export interface LogLikResult {
  /** 每条世界线的对数似然之和。 */
  logLik: Float64Array;
  /** 用到的观测 id。 */
  used: string[];
  /** 没用的观测及原因（anchor、超出记录范围等）。 */
  skipped: { id: string; reason: string }[];
}

/**
 * 收入读数的似然（推演专用；信号面板与游戏不走这里）。收入代理“收入 = K·在用份额”里的 K 在现实里随时间涨：
 * K(t) = K₀·e^{μ(t − t_a)}，μ ~ N(μ̄, σ_μ²)（LAB_REVENUE_DRIFT），t_a 是同口径锚点的日期（LAB_REVENUE_LIKELIHOOD_ANCHOR）。
 * 对 μ 解析积分：ln 读数 的中心 = ln(锚点) + ln(aCog(t)/aCog(T0)) + μ̄·(t − t_a)，两侧方差各加 σ_μ²·(t − t_a)²。
 * 误差沿用现行两段式（读数高于中心用下侧 sd，否则上侧；与 kernelLogLik 同一约定）。aCog 的参照取 T0 的值（锚点在 T0 前约 2.4 个月，近似）。
 * 两段式加漂移是近似（对 μ 数值积分核对：权重总变差 ≤ 0.0005）。
 */
export function labRevenueDriftLogLik(e: Ensemble, obs: Observation): Float64Array {
  const { r, ok, vLo, vHi } = labRevenueDriftKernel(e, obs);
  const out = new Float64Array(e.n);
  for (let i = 0; i < e.n; i++) {
    if (!ok[i]) { out[i] = -Infinity; continue; }
    const ri = r[i];
    out[i] = -0.5 * ri * ri / (ri > 0 ? vLo : vHi);
  }
  return out;
}

/** 收入核的中间量（labRevenueDriftLogLik 与同步报告的读数分位 forecast/sync.ts 共用，保证两处是同一条式子）。 */
export interface RevenueDriftKernel {
  /** 每条世界线的残差 r = ln 读数 − 中心，中心 = ln(锚点) + ln(aCog(t)/aCog(T0)) + μ̄·(t − t_a)。ok 为 0 的世界线为 NaN。 */
  r: Float64Array;
  /** 1 = 这条世界线的读数合法（aCog 比值是有限的正数）；0 = 不合法，似然为 0。 */
  ok: Uint8Array;
  /** 两侧的对数方差：r > 0（模型低于读数）用 vLo，否则 vHi；都已加上漂移的方差 σ_μ²·(t − t_a)²。 */
  vLo: number;
  vHi: number;
}

/** 收入核：残差与两侧方差，式子见 labRevenueDriftLogLik。没有可用的不确定度时抛错。 */
export function labRevenueDriftKernel(e: Ensemble, obs: Observation): RevenueDriftKernel {
  const sds = observationSds(obs);
  if (!sds || !(sds[0] > 0) || !(sds[1] > 0)) throw new Error(`观测 ${obs.id} 没有可用的不确定度`);
  const [sLo, sHi] = sds;
  const dt = obs.t - LAB_REVENUE_LIKELIHOOD_ANCHOR.t, shift = LAB_REVENUE_DRIFT.muBar * dt;
  const driftVar = LAB_REVENUE_DRIFT.sigMu * LAB_REVENUE_DRIFT.sigMu * dt * dt;
  const vLo = sLo * sLo + driftVar, vHi = sHi * sHi + driftVar;
  const lnAnchor = Math.log(LAB_REVENUE_LIKELIHOOD_ANCHOR.value), lnR = Math.log(obs.value);
  const aT = interpStored(e, 'aCog', obs.t), a0 = interpStored(e, 'aCog', T0);
  const r = new Float64Array(e.n), ok = new Uint8Array(e.n);
  for (let i = 0; i < e.n; i++) {
    const ratio = aT[i] / a0[i];
    if (!(ratio > 0) || !Number.isFinite(ratio)) { r[i] = NaN; continue; }
    r[i] = lnR - (lnAnchor + Math.log(ratio) + shift);
    ok[i] = 1;
  }
  return { r, ok, vLo, vHi };
}

/** 收入读数没被选中时的跳过原因。 */
const REVENUE_ONLY_LATEST_REASON = '收入读数只用最新一条（每份额收入的漂移在各条之间共用，旧读数不再独立计入）';

/** 同一误差链、同一时刻的第二条读数的跳过原因。 */
const sameInfoReason = (kept: Observation): string =>
  `与 ${kept.id} 是同一信息（同一观测量、同一口径版本、同一时刻）：只用数组里靠前的那一条`;

/** 一条误差链：同一观测量、同一口径版本、进似然的现实读数，按 t 排好（同一信息已剔除）。 */
export interface ErrorChain {
  members: Observation[];
  /** 第 k 条与第 k − 1 条共用部分的相关系数 r_k = exp(−Δt/τ)，与 1 − r_k²（用 −expm1(−2Δt/τ) 算，Δt 很小时也准）。下标 0 不用（为 0 和 1）。 */
  r: number[];
  oneMinusR2: number[];
  /** 独立的那一份的方差比例（READING_ERROR_CORRELATION）。 */
  f: number;
}

/** 一条观测怎么进似然（logLikelihoods 与同步报告的分位共用，保证两处对“跳过谁、链上有谁”的判断相同）。 */
export interface PlannedObservation {
  obs: Observation;
  /** skip：不进似然，原因见 reason；revenue：带漂移的收入核；kernel：两段式核。 */
  use: 'skip' | 'revenue' | 'kernel';
  reason?: string;
  /** kernel 读数所在的误差链与它在链上的位置（0 = 链首）；只有一条的链和不进链的读数（假设读数等）为 null。 */
  chain: { chain: ErrorChain; k: number } | null;
}

/** 误差链的键：观测量 + 口径版本（不写版本 = 这个量的默认链）。 */
const chainKey = (o: Observation): string => (o.version === undefined ? o.quantity : `${o.quantity}\u0000${o.version}`);

/**
 * 逐条决定观测怎么进似然（顺序同输入）。anchor 永远跳过；超出记录范围的跳过并说明原因；收入读数（非 anchor）只取 t 最新的一条
 * （同一时刻有多条时取数组里靠后的一条），其余跳过；AL4+ 版本与锚点不同的跳过。
 * 余下的现实读数（role = reading，READING_ERROR_CORRELATION 不为 null）按“观测量 + 版本”分链，链内按 t 稳定排序：同一时刻的第二条起
 * 是同一信息，跳过（只留数组里靠前的一条）；链上剩两条以上的，每条记下所在的链和位置（文件头“多条读数”）。
 * tMin：世界线记录的起点，早于它的读数跳过。默认是推演起点 T0（2027-01-01）；回测演练（forecast/drill.ts）的世界线从 2019 年起跑，传 2019.0。
 */
export function planObservations(observations: readonly Observation[], gridEnd: number, tMin: number = T0): PlannedObservation[] {
  // 能进似然的收入读数里最新的一条（先过和别的读数一样的范围检查，这样被范围检查跳过的不会占掉“最新”的位置）。
  let latestRevenue: Observation | null = null;
  for (const obs of observations) {
    if (obs.quantity !== 'labRevenueUSDPerYear' || obs.role === 'anchor') continue;
    if ((obs.tStart ?? obs.t) < tMin || obs.t > gridEnd) continue;
    if (latestRevenue === null || obs.t >= latestRevenue.t) latestRevenue = obs;
  }
  const plan = observations.map((obs): PlannedObservation => {
    const skip = (reason: string): PlannedObservation => ({ obs, use: 'skip', reason, chain: null });
    if (obs.role === 'anchor') return skip('起点锚：模型起点已经用过，不进入似然');
    if ((obs.tStart ?? obs.t) < tMin) return skip(tMin === T0 ? '早于推演起点 2027-01-01' : `早于世界线记录的起点 ${tMin}`);
    if (obs.t > gridEnd) return skip('晚于世界线记录的终点');
    if (obs.quantity === 'labRevenueUSDPerYear') return obs === latestRevenue ? { obs, use: 'revenue', chain: null } : skip(REVENUE_ONLY_LATEST_REASON);
    if (obs.quantity === 'anthropicAL4Share' && obs.version !== AL4_ANCHOR.version) {
      return skip(`AL4+ 读数的指数版本（${obs.version ?? '未写'}）与锚点（${AL4_ANCHOR.version}）不同：要先登记新版本的锚点`);
    }
    return { obs, use: 'kernel', chain: null };
  });
  const groups = new Map<string, number[]>();
  plan.forEach((p, j) => {
    if (p.use !== 'kernel' || p.obs.role !== 'reading' || READING_ERROR_CORRELATION[p.obs.quantity] === null) return;
    const key = chainKey(p.obs), members = groups.get(key);
    if (members) members.push(j); else groups.set(key, [j]);
  });
  for (const idx of groups.values()) {
    if (idx.length < 2) continue;
    const spec = READING_ERROR_CORRELATION[plan[idx[0]].obs.quantity] as { tauYears: number; f: number };
    idx.sort((a, b) => plan[a].obs.t - plan[b].obs.t || a - b);
    const kept: number[] = [];
    for (const j of idx) {
      const prev = kept.length ? plan[kept[kept.length - 1]].obs : null;
      if (prev !== null && plan[j].obs.t === prev.t) { plan[j] = { obs: plan[j].obs, use: 'skip', reason: sameInfoReason(prev), chain: null }; continue; }
      kept.push(j);
    }
    if (kept.length < 2) continue;
    const chain: ErrorChain = { members: kept.map((j) => plan[j].obs), r: [0], oneMinusR2: [1], f: spec.f };
    for (let k = 1; k < kept.length; k++) {
      const dt = chain.members[k].t - chain.members[k - 1].t;
      chain.r.push(Math.exp(-dt / spec.tauYears));
      chain.oneMinusR2.push(-Math.expm1((-2 * dt) / spec.tauYears));
    }
    kept.forEach((j, k) => { plan[j].chain = { chain, k }; });
  }
  return plan;
}

/**
 * 误差链上的一步预测（潜变量 a 上的卡尔曼滤波，精确）：对 k = 0 … upTo，给定 z_0 … z_{k−1} 时 z_k 的条件均值 mu[k]（每条世界线一个）
 * 与条件方差 s2[k]（对所有世界线相同）。z[j] 是链上第 j 条在每条世界线上的标准化残差（kernelZ），只用到 j < upTo 的。
 * 记共用部分 u = √(1 − f)·a（方差 1 − f），z = u + √f·b：
 *   预测 u_k ~ N(r_k·m_{k−1}, r_k²·P_{k−1} + (1 − f)(1 − r_k²))，S_k = P⁻_k + f；更新 m_k = m⁻_k + (P⁻_k/S_k)(z_k − m⁻_k)，P_k = P⁻_k·f/S_k。
 * 链首 mu = 0、s2 = 1（数学上；这里按同一递推算出，链首的似然项不用它，用原来的 kernelLogLik）。
 * 残差不合法（NaN）的世界线，之后的 mu 都是 NaN（这样的世界线在那一条的似然里已经是 0）。f = 0 时就是纯 AR(1)：mu_k = r_k·z_{k−1}，S_k = 1 − r_k²。
 */
export function chainPredictions(chain: ErrorChain, z: readonly ArrayLike<number>[], upTo: number, n: number): { mu: Float64Array[]; s2: number[] } {
  const f = chain.f, shared = 1 - f;
  const mu: Float64Array[] = [], s2: number[] = [];
  let m = new Float64Array(n);   // m⁻：这一条的预测均值
  let pMinus = shared;
  for (let k = 0; k <= upTo; k++) {
    const S = pMinus + f;
    mu.push(m); s2.push(S);
    if (k === upTo) break;
    const gain = pMinus / S, zk = z[k], r = chain.r[k + 1], next = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const zi = zk[i];
      next[i] = Number.isFinite(zi) ? r * (m[i] + gain * (zi - m[i])) : NaN;
    }
    const p = (pMinus * f) / S;
    pMinus = r * r * p + shared * chain.oneMinusR2[k + 1];
    m = next;
  }
  return { mu, s2 };
}

/**
 * 一组观测的对数似然之和（跳过与分链的规则见 planObservations）。收入读数走带漂移的核（labRevenueDriftLogLik）；
 * 其余读数走两段式核，误差链上第 2 条起换成链上的条件项（chainLogLik，文件头“多条读数”）。没有链的时候与各条独立相加逐位相同。
 */
export function logLikelihoods(e: Ensemble, observations: readonly Observation[]): LogLikResult {
  const plan = planObservations(observations, e.grid.t[e.grid.t.length - 1]);
  return logLikelihoodsFromPlan(e.n, plan, (o) => predict(e, o), (o) => labRevenueDriftLogLik(e, o));
}

/**
 * logLikelihoods 的核心：给定计划（planObservations）和模型读数，算每条世界线的对数似然之和。logLikelihoods 就是
 * logLikelihoodsFromPlan(e.n, planObservations(…), o => predict(e, o), o => labRevenueDriftLogLik(e, o))，运算顺序不变、结果逐位相同。
 * 单独导出给回测演练（forecast/drill.ts）：那里的世界线从 2019 年起跑，模型读数不在 Ensemble 的 2027 网格上，由调用方给。
 * n：世界线条数。predictOf(obs)：每条世界线的模型读数（同一条观测可能要好几次，调用方可以缓存）。
 * revenueLogLik：收入读数的似然；计划里有收入读数却没给时抛错。
 */
export function logLikelihoodsFromPlan(
  n: number, plan: readonly PlannedObservation[], predictOf: (obs: Observation) => ArrayLike<number>,
  revenueLogLik?: (obs: Observation) => Float64Array,
): LogLikResult {
  const logLik = new Float64Array(n);
  const used: string[] = [], skipped: { id: string; reason: string }[] = [];
  // 每条链先整条算好：链上第 k ≥ 1 条的对数似然项
  const chainTerm = new Map<Observation, Float64Array>();
  for (const p of plan) {
    if (!p.chain || p.chain.k !== 0) continue;
    const chain = p.chain.chain, K = chain.members.length;
    const z = chain.members.map((o) => {
      const k = observationKernel(o), x = predictOf(o), out = new Float64Array(n);
      for (let i = 0; i < n; i++) out[i] = kernelZ(k, x[i]);
      return out;
    });
    const { mu, s2 } = chainPredictions(chain, z, K - 1, n);
    for (let k = 1; k < K; k++) {
      const term = new Float64Array(n);
      for (let i = 0; i < n; i++) term[i] = chainLogLik(z[k][i], mu[k][i], s2[k]);
      chainTerm.set(chain.members[k], term);
    }
  }
  for (const p of plan) {
    const obs = p.obs;
    if (p.use === 'skip') { skipped.push({ id: obs.id, reason: p.reason as string }); continue; }
    let ll: ArrayLike<number>;
    if (p.use === 'revenue') {
      if (!revenueLogLik) throw new Error(`观测 ${obs.id}：收入读数要给 revenueLogLik`);
      ll = revenueLogLik(obs);
    } else ll = chainTerm.get(obs) ?? observationLogLik(predictOf(obs), obs);
    for (let i = 0; i < n; i++) logLik[i] += ll[i];
    used.push(obs.id);
  }
  return { logLik, used, skipped };
}

/**
 * 由对数似然算权重（数值稳定：先减去最大值再取指数），乘上先验权重 base（省略 = 等权），归一化到和为 1。
 * 全部为 −∞（或 base 全为 0）时返回全 0。
 */
export function weightsFromLogLik(logLik: ArrayLike<number>, base?: ArrayLike<number> | null): Float64Array {
  const n = logLik.length;
  let max = -Infinity;
  for (let i = 0; i < n; i++) if ((!base || base[i] > 0) && logLik[i] > max) max = logLik[i];
  const w = new Float64Array(n);
  if (max === -Infinity || Number.isNaN(max)) return w;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const b = base ? base[i] : 1;
    const v = b > 0 ? b * Math.exp(logLik[i] - max) : 0;
    w[i] = v > 0 ? v : 0;
    s += w[i];
  }
  if (s > 0) for (let i = 0; i < n; i++) w[i] /= s;
  return w;
}

/** 硬分组：满足条件的世界线权重 1，其余 0。 */
export function conditionWeights(e: Ensemble, predicate: (run: number, e: Ensemble) => boolean): Float64Array {
  const w = new Float64Array(e.n);
  for (let i = 0; i < e.n; i++) w[i] = predicate(i, e) ? 1 : 0;
  return w;
}

/** 有效样本量低于这个比例（相对世界线条数）就提醒“少数几条世界线主导了结果”。 */
export const ESS_WARN_FRACTION = 0.05;
/** 有效样本量的绝对下限：低于它一律提醒（候选世界线很少时，比例口径太松）。 */
export const ESS_WARN_MIN = 30;

export interface CalibrationResult {
  /** 归一化权重（和为 1）；退化时全 0。 */
  weights: Float64Array;
  logLik: Float64Array;
  /** 有效样本量与它占世界线条数的比例。 */
  ess: number;
  essFraction: number;
  /** 有效样本量太小：界面应提示“结果由少数几条世界线决定”。 */
  lowEss: boolean;
  /** 所有世界线的似然都是 0：观测与模型完全不相容。 */
  degenerate: boolean;
  used: string[];
  skipped: { id: string; reason: string }[];
}

/** 观测更新：对数似然 → 权重 → 有效样本量。base 是已有的权重（例如前几个季度的更新结果或硬分组）。 */
export function calibrate(e: Ensemble, observations: readonly Observation[], base?: ArrayLike<number> | null): CalibrationResult {
  const { logLik, used, skipped } = logLikelihoods(e, observations);
  const weights = weightsFromLogLik(logLik, base);
  const ess = effectiveSampleSize(weights);
  const degenerate = ess === 0;
  return {
    weights, logLik, ess, essFraction: e.n > 0 ? ess / e.n : 0,
    lowEss: ess < Math.max(ESS_WARN_MIN, ESS_WARN_FRACTION * e.n), degenerate, used, skipped,
  };
}

// ============================================================================
// 重采样
// ============================================================================

/** 系统重采样：按权重抽 m 个下标（可重复），只用一个均匀数，无偏、方差小。种子相同则结果相同。 */
export function systematicResample(weights: ArrayLike<number>, m: number, seed: number): Int32Array {
  const n = weights.length;
  let W = 0;
  for (let i = 0; i < n; i++) if (weights[i] > 0) W += weights[i];
  if (!(W > 0)) throw new Error('systematicResample：权重全为 0');
  const out = new Int32Array(m);
  const u0 = createRng(seed).next() / m;
  let i = 0, cum = weights[0] > 0 ? weights[0] / W : 0;
  for (let k = 0; k < m; k++) {
    const u = u0 + k / m;
    while (u >= cum && i < n - 1) { i++; if (weights[i] > 0) cum += weights[i] / W; }
    out[k] = i;
  }
  return out;
}

/** 重采样下标 → 每条世界线被抽中的次数（可直接当权重用）。 */
export function indicesToWeights(indices: ArrayLike<number>, n: number): Float64Array {
  const w = new Float64Array(n);
  for (let k = 0; k < indices.length; k++) w[indices[k]] += 1;
  return w;
}
