// observations.ts — 现实读数（以及明确标注的假设读数），给 calibrate.ts 用。
// 只放数据和输入校验，不放推断逻辑。数字取自 START_2027.md、WORLD_MODEL.md 和 PROGRESS.md「数据上的发现」，每项带日期与来源。
//
// 三类：
// - ANCHORS：2027-01-01 之前的读数。模型的起点（H0、P0、prod0 …）已经用过它们，所以只列出、永远不进入似然。
// - READINGS：起点之后的现实读数，按季度追加（目前还没有）。
// - HYPOTHETICAL_READINGS：报告里“如果…”按钮用的假设读数，不是现实。
// 另有 SIGNAL_NOISE（M3）：游戏信号面板各读数的噪声大小。它是现实参数（按现实读数的置信区间），所以放这里、不放 balance.ts。
// READING_ERROR_CORRELATION（2026-12）：同一观测量的读数之间误差怎么相关（共用部分的时间常数、各条独立的那一份），推演的似然与同步报告的分位用。
// REAL_EVENTS（2026-12）：起点之后现实里发生的事件（寒冬开始与结束、监管减速开始、AR、AGI、认知工作过半），连同事件似然的
// 观测模型参数（EVENT_EPS、EVENT_TIMING）。推断逻辑在 forecast/events.ts。
//
// v1.1（2026-12）：前沿不只看一家。起点锚里补了 OpenAI、Anthropic、Google 三家的读数（METR 时间跨度、Epoch 能力指数 ECI），
// 研发提速改用 METR 评估的原数，并加了一个可观测量 eciFrontier（用 ECI 读数校准，覆盖 Google 和 xAI，更新也比 METR 勤）。
// OpenAI（2026-11-22）和 Anthropic（2026-12-04）公布的预训练损失曲线没有进似然：两家用的留出集不同、不可比，
// 损失到能力没有公认的换算（METR 自己的换算也说很粗），所以只在 WORLD_MODEL.md 的路标里当领先指标记录。
//
// v1.4（2026-12）：加可观测量 anthropicAL4Share（Anthropic AI 研发自动化指数的 AL4+ 份额）。锚点 2026-08 的 26% 只定偏移、不进似然
// （AL4_ANCHOR，也列在 ANCHORS 里）；锚点之后还没有读数，所以 READINGS 里没有登记。误差在 logit 空间（logitnormal）。
//
// v1.5.1（2026-12-14，用户定）：公开能力读数的发布滞后（RELEASE_LAG）。世界线的 G 是内部前沿，能力读数测的是已公开发布的模型，
// 读数对到 t − D(t) 时的状态，β 在似然里积掉（calibrate.ts「发布滞后」）。读数多一个字段 frontier（public | internal）；
// 加可观测量 anthropicAECI（Anthropic 内部能力指数），只建格式、不录，锚点 ANTHROPIC_AECI_ANCHOR 还没登记。

// 只从 calibrate.ts 引类型（编译后抹去），避免运行时的循环依赖；calibrate.ts 从这里引值。
import type { Observation, ObservationQuantity } from '../forecast/calibrate';
import type { PublicEventKind } from '../forecast/signalPanel';
import type { SignalKind } from '../sim/signals';
import { T0, T_END } from './priors';

/** 可观测量的列表（类型定义和说明见 calibrate.ts 的 ObservationQuantity）。 */
export const OBSERVATION_QUANTITIES: readonly ObservationQuantity[] = [
  'horizonHours', 'horizonDoublingDays', 'eciFrontier', 'aiPowerGW', 'cogShareInUse', 'researchSpeedup', 'robotShipmentsPerYear', 'labRevenueUSDPerYear',
  'anthropicAL4Share', 'anthropicAECI',
];

/**
 * v1.5.1：前沿能力读数（时间跨度、翻倍时间、ECI）。只有它们分公开前沿与内部前沿（Observation.frontier）：公开的按发布滞后对到世界线
 * （RELEASE_LAG），内部的对到读数时刻。anthropicAECI 本身就是内部前沿（内部发布日期），不写 frontier。
 */
export const FRONTIER_QUANTITIES: readonly ObservationQuantity[] = ['horizonHours', 'horizonDoublingDays', 'eciFrontier'];

/**
 * 各量的误差分布：正的读数用 lognormal，份额和能力指数（分数，线性刻度）用 normal；
 * v1.4 的 AL4+ 份额用 logitnormal（会贴近 0 和 1 的份额，误差在 logit 空间才对称）。
 */
export const DISTRIBUTION_BY_QUANTITY: Readonly<Record<ObservationQuantity, 'lognormal' | 'normal' | 'logitnormal'>> = {
  horizonHours: 'lognormal', horizonDoublingDays: 'lognormal', eciFrontier: 'normal', aiPowerGW: 'lognormal', cogShareInUse: 'normal',
  researchSpeedup: 'lognormal', robotShipmentsPerYear: 'lognormal', labRevenueUSDPerYear: 'lognormal', anthropicAL4Share: 'logitnormal',
  anthropicAECI: 'normal',
};

/** 月份天数（平年）。只用于把日期换成小数年。 */
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** 'YYYY-MM-DD' / 'YYYY-MM' / 'YYYY' → 小数年（当天 0 点；只给月份时取当月 1 日，只给年份时取 1 月 1 日）。 */
export function decimalYear(iso: string): number {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(iso);
  if (!m) throw new Error(`日期格式不对：${iso}`);
  const y = Number(m[1]), mo = m[2] ? Number(m[2]) : 1, d = m[3] ? Number(m[3]) : 1;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  let doy = d - 1;
  for (let i = 0; i < mo - 1; i++) doy += MONTH_DAYS[i] + (i === 1 && leap ? 1 : 0);
  return y + doy / (leap ? 366 : 365);
}

// ============================================================================
// 来源
// ============================================================================

const METR_Q4_2026 = 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/';
const METR_TIME_HORIZONS = 'https://metr.org/time-horizons/';
const METR_RD_ASSESSMENT = 'https://metr.org/blog/2026-11-05-anthropic-ai-rd-acceleration-assessment';
const EPOCH_DC = 'https://epoch.ai/data/data-centers';
const EPOCH_ECI = 'https://epoch.ai/eci';
const ANTHROPIC_RR_SRC = 'https://247wallst.com/investing/2026/11/11/anthropic-says-its-revenue-run-rate-jumped-to-an-81-billion-run-rate/';
const OPENAI_RR_SRC = 'https://www.thestar.com.my/tech/tech-news/2026/09/29/openai039s-annual-recurring-revenue-nears-70-billion-axios-reports';
const OPENAI_RR_OWN_BASIS_SRC = 'https://www.zawya.com/en/special-coverage/openais-september-annualized-revenue-nears-50bln-less-than-previously-indicated-source-says-1586243';
/** OpenAI 三季度投资人会（2026-09-30 年化约 500 亿，对投资者口径）；WSJ 经 TechCrunch（2026-11 底仍约 500 亿，“与两个月前基本持平”）。 */
const OPENAI_RR_Q3_CALL_SRC = 'https://gulfnews.com/business/openai-revenue-hits-10b-but-operating-loss-widens-1.500743326';
const OPENAI_RR_NOV_SRC = 'https://techcrunch.com/2026/12/04/openais-annualized-revenue-reportedly-hovers-at-50b/';
/** Anthropic 在 SEC 上的 IPO 网站演示稿（FWP，2026-11-10）：810 亿 = 过去 28 天按量收费 ×13 + 月订阅 ×12（2026-10-31）。一手来源。 */
const ANTHROPIC_FWP_SRC = 'https://www.sec.gov/Archives/edgar/data/2130357/000162828026072949/anthropicpbc-fwpipowebsi.htm';
const COUNTERPOINT_HUMANOID = 'https://counterpointresearch.com/en/insights/global-humanoid-robot-shipments-soar-nearly-300-percent-yoy-in-h1-2026';
const ANTHROPIC_AL_INDEX = 'https://www.anthropic.com/institute/measuring-pace-of-ai-development';
// v1.5.1 发布滞后的证据（修订草案 sync/drafts/internal-lead.md 第 2 节；2026-12-14 读过原文的标“打开过”，见 RELEASE_LAG 的 note）。
const ANTHROPIC_AIRD_RISK_2026_12 = 'https://www.anthropic.com/dec-2026-aird-risk-update';
const ANTHROPIC_ALIGNMENT_RISK_2026_12 = 'https://www.anthropic.com/dec-2026-alignment-risk-update';
const AMODEI_PACE_PART2 = 'https://darioamodei.com/post/we-must-pace-the-frontier-part-2';
const ANTHROPIC_GLASSWING = 'https://www.anthropic.com/glasswing';
const OPENAI_GPT4_REPORT = 'https://cdn.openai.com/papers/gpt-4.pdf';
const OPENAI_PACING_2026_08 = 'https://openai.com/index/pacing-model-development-cyber-capabilities/';
const OPENAI_CONTROL_2026_11 = 'https://openai.com/index/people-must-remain-in-control-of-the-future/';
const OPENAI_GPT63_ASTRA_CARD = 'https://deploymentsafety.openai.com/gpt-6-3-astra';
const GOOGLE_GEMINI_4_ARGON = 'https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-4-argon/';
const EPOCH_ECI_CSV = 'https://epoch.ai/data/eci_scores.csv';

// ============================================================================
// 起点锚（2027 年之前，不进入似然）
// ============================================================================

/** METR 2026-11-20：实测到的最好模型（9 月发布的 GPT-6 Astra、Opus 5.5）50% 时间跨度 40 小时，95% 区间 13–2,645 小时。H0 的先验中位（60 h）由它推到 2027 年初，见 priors.ts。 */
export const METR_HORIZON_H = 40;
export const METR_HORIZON_CI95: readonly [number, number] = [13, 2645];
/** METR 2026-11-20：TH1.1 + TH2 合并任务集拟合的翻倍时间 110 天（63–150 天）。 */
export const METR_DOUBLING_POOLED_DAYS = 110;
export const METR_DOUBLING_POOLED_CI95: readonly [number, number] = [63, 150];
/** 同一页：TH2 可验证子集 1.65 个月 ≈ 50 天（24–121 天）。 */
export const METR_DOUBLING_TH2_DAYS = 50;
export const METR_DOUBLING_TH2_CI95: readonly [number, number] = [24, 121];
/** 同一页：此前 TH1.1 任务集的趋势 105 天；OpenAI 自己公布的内部研究任务数据推出的翻倍时间 3.8 个月。 */
export const METR_DOUBLING_TH11_DAYS = 105;
export const OPENAI_INTERNAL_DOUBLING_MONTHS = 3.8;
/** 一个月的平均天数（把“3.8 个月”换成天）。 */
const DAYS_PER_MONTH = 365.25 / 12;
/** METR TH1.1 数据表里 Google 的两个读数（小时，95% 区间）：Gemini 3 Pro（2025-11-18，发布时最高）、Gemini 3.1 Pro（2026-02-19）。Gemini 4 没有 METR 读数。 */
export const METR_GEMINI_3_PRO_H = 3.74;
export const METR_GEMINI_3_PRO_CI95: readonly [number, number] = [2.33, 6.32];
export const METR_GEMINI_31_PRO_H = 6.40;
export const METR_GEMINI_31_PRO_CI95: readonly [number, number] = [3.89, 11.58];

/**
 * Epoch 能力指数（ECI，https://epoch.ai/eci ；刻度：Claude 3.5 Sonnet = 130，GPT-5 = 150；数据表截至 2026-11-20）。
 * 2026 年底各家最好的模型：Anthropic Claude Fable 5.2 172.9（2026-11-09，区间 169.5–176.5）、Google Gemini 4 Neon 171.6（2026-11-18，168.3–175.3）、
 * OpenAI GPT-6.2 Astra 171.4（2026-11-17）；xAI 最新的 Grok 4.7 是 156.2（2026-09-21）。METR 测过时间跨度的两款 9 月模型是 168.9 和 168.3。
 * 区间是 Epoch 数据表里的 eci_ci_low / eci_ci_high（表里没写置信水平）；这里当成 95% 区间用。
 */
export const ECI_FRONTIER_START = 172.9;
export const ECI_FRONTIER_START_CI: readonly [number, number] = [169.5, 176.5];
export const ECI_GEMINI_4_NEON = 171.6;
export const ECI_GEMINI_4_NEON_CI: readonly [number, number] = [168.3, 175.3];
export const ECI_GPT_62_ASTRA = 171.4;
export const ECI_GROK_47 = 156.2;
/** ECI 前沿一年前的纪录：GPT-5.2 Pro 157.3（2025-12-11）。到 Fable 5.2 是 333 天涨 15.6 分。 */
export const ECI_FRONTIER_2025_12 = 157.3;
/**
 * ECI 与时间跨度的换算：Epoch 说 ECI 发布时大约每 5 分对应 METR 时间跨度翻一倍（https://epoch.ai/eci ）。
 * 用同时有两种读数的模型核对：GPT-5（150 分，3.38 h）到 GPT-6 Astra（168.9 分，40 h）是 18.9 分 3.56 次翻倍，约 5.3 分一次。取 5。
 * 这是经验换算，不是定义；用 ECI 读数校准时误差要留够（建议标准差不小于 3 分）。
 */
export const ECI_POINTS_PER_DOUBLING = 5;
/** 由 ECI 推出的 2026 年前沿翻倍时间，天：333 天里 15.6 分 = 3.12 次翻倍 → 约 107 天（推算值）。 */
export const ECI_IMPLIED_DOUBLING_DAYS_2026 = 333 / ((ECI_FRONTIER_START - ECI_FRONTIER_2025_12) / ECI_POINTS_PER_DOUBLING);

/**
 * 全球 AI 数据中心 IT 功率约 35 GW（推算值）：Epoch 跟踪的 101 个站点合计 16.3 GW，估计覆盖全球的 46%（90% 区间 30–79%）。
 * 覆盖率的区间换成功率是 21–54 GW（90%），按对数正态放宽到 95% 约 19–59 GW。
 */
export const AI_POWER_GW_2026 = 35;
export const AI_POWER_GW_2026_CI95: readonly [number, number] = [19, 59];
/**
 * 头部实验室年化收入：Anthropic 约 810 亿美元（2026-10-31），OpenAI 接近 700 亿（2026-09）。
 * 口径：700 亿是把 OpenAI 按 Anthropic 的算法（云伙伴卖出去的也算进来）折算后的数；OpenAI 自己对投资者说的是“接近 500 亿”（2026-09，OPENAI_RR_OWN_BASIS_SRC）。
 * 两家合计用同一口径（810 + 700）。
 */
export const ANTHROPIC_RUN_RATE_USD = 81e9;
export const OPENAI_RUN_RATE_USD = 70e9;
/** OpenAI 按自己的口径对投资者说的年化收入（2026-09，“接近 500 亿”，OPENAI_RR_OWN_BASIS_SRC）。 */
export const OPENAI_RUN_RATE_OWN_BASIS_USD = 50e9;
/** 收入代理的起点：两家合计。WORLD_MODEL.md 写“约 1,500 亿美元”对应起点的认知工作已替代份额（priors.ts startCogShare()；v0 权重下 2.9%，v1 约 2.45%）。游戏显示和信号面板用它（K₀）；推演似然另用下面同口径的锚点。 */
export const LAB_REVENUE_START_USD = ANTHROPIC_RUN_RATE_USD + OPENAI_RUN_RATE_USD;

/**
 * 推演似然用的收入锚点（同口径、以后能续登）：OpenAI 对投资者口径（不计云伙伴代售）约 500 亿 + Anthropic run-rate 810 亿
 * （过去 28 天按量收费 ×13 + 月订阅 ×12）= 1,310 亿美元/年。
 * 为什么不用 LAB_REVENUE_START_USD（1,510 亿）：那里 OpenAI 一项是一次性的“对标 Anthropic 口径”的 700 亿；此后 OpenAI 报出的都是对投资者的口径
 * （9 月底约 500 亿，11 月底仍约 500 亿），以后的读数续不上 700 亿那个口径。
 * t = 2026.80：两家日期（OpenAI 2026-09-30，Anthropic 2026-10-31）按收入加权。每份额收入的漂移从这个日期起算。
 * 读数必须是同一口径（OpenAI 对投资者口径 + Anthropic run-rate）；OpenAI 若再换口径，要重新登记锚点（做法同 AL4+ 的指数版本）。
 */
export const LAB_REVENUE_LIKELIHOOD_ANCHOR = {
  value: OPENAI_RUN_RATE_OWN_BASIS_USD + ANTHROPIC_RUN_RATE_USD,
  t: 2026.80,
  asOf: '2026-09-30（OpenAI）/ 2026-10-31（Anthropic）',
  basis: 'OpenAI 对投资者口径（不计云伙伴代售）约 500 亿 + Anthropic run-rate 810 亿（28 天按量 ×13 + 订阅 ×12）',
  source: `${ANTHROPIC_FWP_SRC} ; ${OPENAI_RR_OWN_BASIS_SRC} ; ${OPENAI_RR_Q3_CALL_SRC} ; ${OPENAI_RR_NOV_SRC}`,
} as const;

/**
 * 收入读数的“每份额收入漂移”（现实读数的误差设定，放这里、不放 balance.ts）：
 * 收入代理假设 收入 = K·在用份额，而现实里 K（每单位在用份额的收入）随时间涨：K(t) = K₀·e^{μ(t − t_a)}，μ ~ N(muBar, sigMu²)，单位 1/年（自然对数）。
 * calibrate.ts 的 logLikelihoods 对 μ 解析积分：读数的中心平移 muBar·Δt，对数方差各加 sigMu²·Δt²（Δt = 读数日期 − 锚点日期）。
 * 只用于推演的似然。游戏世界里的收入本来就按 K₀·在用份额生成，信号面板走 observationKernel，都不读这个设定。
 */
export const LAB_REVENUE_DRIFT = {
  /** μ 的中心，1/年（对数）：最近的每份额增速，低于两年均值 1.4。 */
  muBar: 1.0,
  /** μ 的标准差，1/年（对数）：半年窗口之间每份额增速变化的均方根 0.57，取 0.6。 */
  sigMu: 0.6,
  source: `${ANTHROPIC_FWP_SRC} ; https://fred.stlouisfed.org/series/RPSGENAITSALL`,
  note: '依据（REVENUE.md 第 2.4 节）：2024-11 → 2026-08，两家合计年化收入对数增速 1.62/年，RPS 省时份额（FRED RPSGENAITSALL）0.22/年，每份额收入 1.40/年（×4.1）；'
    + '四个半年窗口 0.79、1.37、2.00、1.51，相邻两段之差的均方根 0.57；最近一个季度（2026-07-31 → 10-31）收入每年 0.95，RPS 基本持平，已在减速。'
    + '所以 μ̄ 取 1.0（最近的每份额增速，在 2025 年各在用代理 0.9–1.15 的范围内），σ_μ 取 0.6（95% 区间 −0.2 到 2.2，盖住观测到的全部半年值，也盖住“每份额收入不再涨”）。'
    + '只适合锚点后一两年内的读数：常数漂移越往后越不现实（收入不可能无限超过被替代的工资），方差同步变大所以不会误推权重。依据薄（约两年、8 个季度），世界模型升版本时要用新数据重估。',
} as const;

/**
 * v1.5.1：公开能力读数的发布滞后的设定（calibrate.ts「发布滞后」用）。
 * 世界线的 G 是内部前沿：实验室手里最强的模型，含没发布的（a_R0、研究提速的先验本来就按实验室内部的研发速度定）。能力读数（时间跨度、翻倍时间、
 * ECI）测的是已公开发布的模型，日期取发布日。公开读数在时刻 t 对应世界线在 s(t) = t − D(t) 的状态：
 *   D(t) = D₀ + ΔL(t)，ΔL(t) = clamp(β·(t − T₀), −B, L_cap)，ΔL(T₀) = 0。
 * 起点锚（H₀、ECI_FRONTIER_START）的含义不变，是“T₀ 时的公开前沿”，只取增量：log10 H_公开(t) = log10 H(T₀) + [log10 H(s(t)) − log10 H(T₀ − D₀)]；
 * 早于 T₀ 的 H 用第一个季度的增速往回推（与 AL4+ 的 al4ShareFromG 同一窗口）。β ≤ 1，所以 s(t) 不倒退。
 * β 不进世界线抽样（方程、先验、随机数流都不动），在似然里对 betas 各节点按 weights 求和：β 是一条世界线上所有公开能力读数共用的潜变量。
 * 内部读数（Observation.frontier = 'internal'，以及 anthropicAECI）对应 s(t) = t，仍相对 T₀ − D₀：log10 H_内部(t) = log10 H(T₀) + log10 H(t) − log10 H(T₀ − D₀)。
 * 只用于推演的似然、同步报告和回测演练；游戏和信号面板不读它（游戏里的读数由同一套方程生成，没有发布滞后）。
 * 都是判断值（用户 2026-12-14 定，照修订草案 sync/drafts/internal-lead.md 的建议）。以后只按实验室的发布行为调，不按读数调。
 */
export interface ReleaseLagSpec {
  /** D₀：起点（推演 T₀；回测演练是 2019.0）时的发布滞后，年。 */
  d0Years: number;
  /** β 的节点：发布滞后每年多出几年（负的是追回）。 */
  betas: readonly number[];
  /** 各节点的先验权重，和为 1。 */
  weights: readonly number[];
  /** B：最多追回几年（ΔL ≥ −B）。 */
  maxCatchUpYears: number;
  /** L_cap：最多多落后几年（ΔL ≤ L_cap）。 */
  maxExtraYears: number;
}

export const RELEASE_LAG: ReleaseLagSpec & {
  cases: readonly string[]; d0Note: string; betaNote: string; capNote: string; evidence: string; source: string;
} = {
  d0Years: 0.2,
  betas: [-0.2, 0, 0.15, 0.35, 0.7],
  weights: [0.10, 0.25, 0.30, 0.25, 0.10],
  maxCatchUpYears: 0.1,
  maxExtraYears: 1,
  /** 各节点对应的情形（同步报告的 β 后验表用）。 */
  cases: [
    '补发：扣着的模型陆续发布，公开前沿追近内部',
    '照常：别家照常发布，公开前沿跟得上',
    '一家扣着：领先的一家不发，别家略落后',
    '两家扣着，或普遍放慢发布',
    '普遍扣着：三家都基本停发前沿模型',
  ],
  d0Note: 'D₀ = 0.2 年（约 2.4 个月），固定，等级 C：内部部署或训完到公开有同等能力的模型，近来约 1–3 个月（Anthropic Model 3 到 Mythos 5.2；'
    + 'Model 4 训完后 1–2 个月，11-17 发布的 GPT-6.2 Astra 与它相当）；GPT-4 那时是 7 个月（2022-08 训完，2023-03 发布）。只通过“内部的加速晚 D₀ 才看得到”起作用，量级小',
  betaNote: 'β 五个节点 −0.2 / 0 / 0.15 / 0.35 / 0.7，先验权重 10 / 25 / 30 / 25 / 10%，中位 0.15，等级 D。往上的证据：Anthropic 暂停新前沿模型的通用发布，'
    + 'Model 7 不打算部署；METR 说 Anthropic 发布前扣得更久了。一家实验室自己的滞后每年增长约 0.1–0.13 年（Anthropic 只用已发布模型、按公开日期 1.9 倍，'
    + '按内部日期 2.17 倍；METR 只看已发布 1.7 倍、加内部模型 1.9 倍，断点后斜率之比约 0.88–0.89）。往下的证据：OpenAI、Google 照常发布'
    + '（GPT-6.3 Astra 2026-12-11 发布，距 6.2 只 24 天；Gemini 4 Argon 两周内全面开放）；Anthropic 的暂停挂在滥用分类器上，是有条件的；'
    + 'METR 2026-11 没看到公开前沿的斜率变化。公开前沿是三家里最高的那个，领先的一家扣着、别家照常发布时，公开前沿的滞后涨得比这一家慢，'
    + '所以中位 0.15 可能偏快；中位取 0 的敏感度见 WORLD_MODEL.md「校准与回测」',
  capNote: 'B = 0.1 年，等级 D：发布前的评估至少要几周（Gemini 4 Argon 分阶段约两周，GPT-4 六个月），总滞后不低于约 1 个月。'
    + 'L_cap = 1 年，等级 C：三家都不发时，公开前沿落到还在发布的下一家；Grok 4.7（156.46）比前沿 Fable 5.2（172.35）低约 16 分，约合 2026 年公开前沿一年的进展（每年 16.45 分）',
  evidence: '原文（2026-12-14 打开过）：Anthropic AI R&D Risk Update（2026-12-10，Model 7“we have not publicly deployed this model and do not plan to”，'
    + 'Model 5、6、7 都没公开发布）；Anthropic Alignment Risk Update（同日）；Amodei《We Must Pace the Frontier, Part 2》（“paused the general release of new frontier models”，'
    + '页面只写 2026-11，具体日期没核实）；Project Glasswing（2026-04-07，Mythos Preview 不普遍开放；它 2026-02-24 开始内部使用只见于转述，没核实）；'
    + 'METR 2026-11-05（“holding onto more recent models for slightly longer”）与 2026-11-20；GPT-4 技术报告（“finished training in August of 2022”）；'
    + 'OpenAI 2026-08-18 与 2026-11-30（9 月暂停的是训练和评估，不是发布；时长没核实）；GPT-6.3 Astra 系统卡（2026-12-11，更强的内部模型“has not yet been publicly released”）；'
    + 'Gemini 4 Argon 发布文（2026-09-30 先给受信任的防御方，10-13 起 API 全球可用）。'
    + '没打开：Claude Fable 5.2 & Mythos 5.2 系统卡（PDF 超过 10 MB）。Epoch ECI 表（12-13 / 12-14 版）这次没重开，用的是 12-12 调研和 W51 同步读过的数。'
    + '没用：网上流传的“Model 8”、二手报道里的 OpenAI 内部模型与 Amodei 帖子转述',
  source: `${ANTHROPIC_AIRD_RISK_2026_12} ; ${ANTHROPIC_ALIGNMENT_RISK_2026_12} ; ${AMODEI_PACE_PART2} ; ${ANTHROPIC_GLASSWING} ; ${METR_RD_ASSESSMENT} ; ${METR_Q4_2026} ; `
    + `${OPENAI_GPT4_REPORT} ; ${OPENAI_PACING_2026_08} ; ${OPENAI_CONTROL_2026_11} ; ${OPENAI_GPT63_ASTRA_CARD} ; ${GOOGLE_GEMINI_4_ARGON} ; ${EPOCH_ECI_CSV}`,
};
/** Counterpoint：2026 年人形机器人全年出货预计超过 5 万台（上半年超过 2.2 万台）。 */
export const HUMANOID_SHIPMENTS_2026 = 50e3;
/**
 * METR 2026-11-05 对 Anthropic 的评估（有内部权限，用了未公开的模型）：能力进展的速度是 2025-10 之前的 1.9 倍，95% 区间 1.5–2.8；
 * 员工的主观估计约 2 倍（1.3–3 都不意外）；METR 估计眼下的加速约八成归因于 AI。v1 这里写的是员工的主观估计（2 倍，1.3–3）。
 */
export const RD_SPEEDUP_2026 = 1.9;
export const RD_SPEEDUP_CI95: readonly [number, number] = [1.5, 2.8];
/** 同一时期只看公开模型的能力指数斜率变化（METR 2026-11-20，2025-10 为断点）：全部开发者 1.10 倍（0.59–1.91），只看 Anthropic 1.26 倍（0.66–2.16），只看 OpenAI 0.94 倍。 */
export const PUBLIC_SLOPE_CHANGE_ALL = 1.10;
export const PUBLIC_SLOPE_CHANGE_ALL_CI95: readonly [number, number] = [0.59, 1.91];

/**
 * v1.4：Anthropic AI 研发自动化指数（AL0–AL5，按人时加权的研发任务分级；约 1.5 万项任务，Claude 评审，与人工评审完全一致 59%，
 * 人与人之间 35%；任务篮冻结，会重做版本）。数据截至 2026-08：AL4（AI 主导）26%（2026-02 不到 1%），AL5 为 0，所以 AL4+ = 26%；AL3+ 超过 90%。
 * 发布日期约 2026-09-17（据报道）。来源与核实情况照抄世界模型审核 AR.md 的证据表（读原文；发布日期来自报道），没有另行上网核实。
 * 锚点只定 logit 偏移（calibrate.ts 的 al4ShareFromG），不进似然。version 是本项目的记法（AR.md 里没有官方版本号）：
 * 指数重做版本后，新版本的读数要先登记新版本的锚点才能用。
 */
export const AL4_ANCHOR = {
  t: decimalYear('2026-08'),
  value: 0.26,
  asOf: '2026-08',
  source: ANTHROPIC_AL_INDEX,
  version: '首发版（数据截至 2026-08，2026-09 发布）',
} as const;

/**
 * v1.5.1：anthropicAECI（Anthropic 内部能力指数，按内部发布日期）的锚点。锚点只定偏移、不进似然，做法同 AL4_ANCHOR。
 * 模型侧（calibrate.ts 的 predict）：AECI(t) = 锚点值 + AECI_POINTS_PER_DOUBLING/log10 2 × (log10 H(t) − log10 H(t_锚))，H 是世界线状态，
 * 只用它的增量（内部前沿的增长，不加发布滞后；水平由锚点定）；早于推演起点的 H 用第一个季度的增速往回推。
 */
export interface AeciAnchor {
  /** 锚点模型的内部发布日期（小数年）。 */
  t: number;
  /** 那款模型的 AECI，分。 */
  value: number;
  asOf: string;
  source: string;
  /** 指数的方法版本：只有与锚点同一版本的读数才进似然。 */
  version: string;
  /** 怎么与 Epoch ECI 对齐：在哪款公开模型上、两边各是多少。 */
  alignment: string;
}

/**
 * 还没登记（null）：先只建格式、不录（用户 2026-12-14 定）。三条都满足才登记锚点、开始录读数：
 * 1. 数字写在正文或表里（2026-12 只有风险更新的图和工作论文里的约 186）；
 * 2. 写明方法版本；
 * 3. 能在至少一款公开模型上与 Epoch ECI 对齐定锚。
 * 没登记时 AECI 读数校验不过（validateReading），也不进似然（planObservations 跳过）。
 * 不重复计数：同一批 AECI 数据，录了水平读数就不再录由它算出的研究提速倍数（researchSpeedup），反过来也一样。
 */
export const ANTHROPIC_AECI_ANCHOR: AeciAnchor | null = null;

/**
 * AECI 与时间跨度的换算，分/翻倍：先按 Epoch ECI 的每 5 分一次翻倍（ECI_POINTS_PER_DOUBLING）。两个指数的刻度不一定相同，录读数时误差放宽：
 * 风险更新说 Model 7 那一档的分辨力只有约四分之一（ANTHROPIC_AIRD_RISK_2026_12）。等级 D，登记锚点时一并复核。
 */
export const AECI_POINTS_PER_DOUBLING = ECI_POINTS_PER_DOUBLING;

export const ANCHORS: readonly Observation[] = [
  {
    id: 'metr-horizon-2026-11', quantity: 'horizonHours', t: decimalYear('2026-11-20'),
    value: METR_HORIZON_H, ci95: METR_HORIZON_CI95, distribution: 'lognormal', role: 'anchor',
    label: '前沿模型 50% 时间跨度（OpenAI GPT-6 Astra 40 h，Anthropic Opus 5.5 39 h；都是 9 月发布的）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: 'METR 说 16 小时以上的读数不可靠。H0 的先验中位是 60 h：到年底前沿已是 11 月发布的三款模型，ECI 比这两款高 2.5–4 分（约 0.5–0.8 次翻倍）；METR 的趋势线在 2027 年初约 53–63 h。'
      + 'H0 是 2027-01-01 的公开前沿（已发布的模型）；v1.5.1 起公开能力读数按发布滞后对到世界线（RELEASE_LAG），只取相对起点的增量',
  },
  {
    id: 'metr-horizon-gemini-3-pro', quantity: 'horizonHours', t: decimalYear('2025-11-18'),
    value: METR_GEMINI_3_PRO_H, ci95: METR_GEMINI_3_PRO_CI95, distribution: 'lognormal', role: 'anchor',
    label: 'Google Gemini 3 Pro 的 50% 时间跨度（发布时是最高纪录）', source: METR_TIME_HORIZONS, asOf: '2025-11-18',
    note: 'METR TH1.1 数据表。同月的 Opus 4.5 是 4.88 h',
  },
  {
    id: 'metr-horizon-gemini-31-pro', quantity: 'horizonHours', t: decimalYear('2026-02-19'),
    value: METR_GEMINI_31_PRO_H, ci95: METR_GEMINI_31_PRO_CI95, distribution: 'lognormal', role: 'anchor',
    label: 'Google Gemini 3.1 Pro 的 50% 时间跨度（Google 最近一次被 METR 测到）', source: METR_TIME_HORIZONS, asOf: '2026-02-19',
    note: 'METR TH1.1 数据表。同月的 Opus 4.6 是 11.98 h（5.28–60.56）。Gemini 4 系列没有 METR 读数，只能看 ECI',
  },
  {
    id: 'eci-frontier-anthropic-2026-11', quantity: 'eciFrontier', t: decimalYear('2026-11-09'),
    value: ECI_FRONTIER_START, ci95: ECI_FRONTIER_START_CI, distribution: 'normal', role: 'anchor',
    label: 'Epoch 能力指数：Anthropic Claude Fable 5.2（2026 年底的最高纪录）', source: EPOCH_ECI, asOf: '2026-11-09',
    note: 'eciFrontier 这个观测量的起点就是它，是公开前沿（v1.5.1 起公开读数按发布滞后对到世界线，RELEASE_LAG）。区间是 Epoch 给的',
  },
  {
    id: 'eci-frontier-google-2026-11', quantity: 'eciFrontier', t: decimalYear('2026-11-18'),
    value: ECI_GEMINI_4_NEON, ci95: ECI_GEMINI_4_NEON_CI, distribution: 'normal', role: 'anchor',
    label: 'Epoch 能力指数：Google Gemini 4 Neon', source: EPOCH_ECI, asOf: '2026-11-18',
    note: '与最高纪录差 1.3 分，在各自的区间之内：按 ECI，Google 在 2026 年底与 Anthropic、OpenAI 并列前沿',
  },
  {
    id: 'eci-frontier-openai-2026-11', quantity: 'eciFrontier', t: decimalYear('2026-11-17'),
    value: ECI_GPT_62_ASTRA, distribution: 'normal', role: 'anchor',
    label: 'Epoch 能力指数：OpenAI GPT-6.2 Astra', source: EPOCH_ECI, asOf: '2026-11-17',
    note: '与最高纪录差 1.5 分',
  },
  {
    id: 'eci-xai-2026-09', quantity: 'eciFrontier', t: decimalYear('2026-09-21'),
    value: ECI_GROK_47, distribution: 'normal', role: 'anchor',
    label: 'Epoch 能力指数：xAI Grok 4.7（不是前沿，列出来对照差距）', source: EPOCH_ECI, asOf: '2026-09-21',
    note: '比 2026 年底的最高纪录低 16.7 分，约 3.3 次时间跨度翻倍；Grok 4（2025-07，146.9）发布时基本在前沿。游戏的开局差距（START.spacex.grokGapToFrontier）由它推算',
  },
  {
    id: 'metr-doubling-pooled-2026-11', quantity: 'horizonDoublingDays', t: decimalYear('2026-11-20'),
    value: METR_DOUBLING_POOLED_DAYS, ci95: METR_DOUBLING_POOLED_CI95, distribution: 'lognormal', role: 'anchor',
    label: '时间跨度翻倍时间（TH1.1 + TH2 合并任务集）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: '页面没有写拟合的起止年份，所以没有 tStart',
  },
  {
    id: 'metr-doubling-th11-2026-11', quantity: 'horizonDoublingDays', t: decimalYear('2026-11-20'),
    value: METR_DOUBLING_TH11_DAYS, distribution: 'lognormal', role: 'anchor',
    label: '时间跨度翻倍时间（此前 TH1.1 任务集的趋势）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: '同一页的对照数，没有给区间。TH1.1 数据表里 2023 年以来的拟合是 129 天（104–158）',
  },
  {
    id: 'openai-internal-doubling-2026-11', quantity: 'horizonDoublingDays', t: decimalYear('2026-11-20'),
    value: OPENAI_INTERNAL_DOUBLING_MONTHS * DAYS_PER_MONTH, distribution: 'lognormal', role: 'anchor',
    label: '时间跨度翻倍时间（OpenAI 内部研究任务，3.8 个月）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: 'METR 转述：OpenAI 公布的数据推出 3.8 个月，用的是它自己的模型做它内部的研究任务；没有区间',
  },
  {
    id: 'eci-implied-doubling-2026', quantity: 'horizonDoublingDays', t: decimalYear('2026-11-09'),
    value: ECI_IMPLIED_DOUBLING_DAYS_2026, distribution: 'lognormal', role: 'anchor',
    label: '时间跨度翻倍时间（由 Epoch 能力指数推算，2025-12 至 2026-11）', source: EPOCH_ECI, asOf: '2026-11-09',
    note: '推算值：前沿纪录从 157.3（GPT-5.2 Pro，2025-12-11）到 172.9（Fable 5.2，2026-11-09），按每 5 分一次翻倍。三家都在这条前沿上',
  },
  {
    id: 'metr-doubling-th2-2026-11', quantity: 'horizonDoublingDays', t: decimalYear('2026-11-20'),
    value: METR_DOUBLING_TH2_DAYS, ci95: METR_DOUBLING_TH2_CI95, distribution: 'lognormal', role: 'anchor',
    label: '时间跨度翻倍时间（TH2 可验证子集，1.65 个月）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: 'METR 说可能与近期加速一致，也可能有别的解释；数据表没收这个读数',
  },
  {
    id: 'ai-power-2026-12', quantity: 'aiPowerGW', t: decimalYear('2026-12'),
    value: AI_POWER_GW_2026, ci95: AI_POWER_GW_2026_CI95, distribution: 'lognormal', role: 'anchor',
    label: '全球 AI 数据中心 IT 功率', source: EPOCH_DC, asOf: '2026-12',
    note: '推算值：Epoch 跟踪的 101 个站点合计 16.3 GW，按其 46% 覆盖率推算；覆盖率的 90% 区间是 30–79%，对应 21–54 GW。模型的起点功率 P0 是定值，没有带这个不确定度',
  },
  {
    id: 'lab-revenue-2026', quantity: 'labRevenueUSDPerYear', t: decimalYear('2026-10-31'),
    value: LAB_REVENUE_START_USD, distribution: 'lognormal', role: 'anchor',
    label: 'OpenAI 与 Anthropic 年化收入合计（同一口径）', source: `${ANTHROPIC_FWP_SRC} ; ${ANTHROPIC_RR_SRC} ; ${OPENAI_RR_SRC} ; ${OPENAI_RR_OWN_BASIS_SRC}`, asOf: '2026-10-31',
    note: 'Anthropic 810 亿（2026-10-31；一手来源是 SEC 上的 IPO 网站演示稿 FWP，定义是“过去 28 天按量收费 ×13 + 月订阅 ×12”）+ OpenAI 约 700 亿（2026-09），两家日期不同。700 亿是按 Anthropic 的算法折算的一次性数；OpenAI 对投资者的口径（不计云伙伴代售）接近 500 亿，此后一直是这个口径。Google 不单列 AI 收入（Google Cloud 2026 Q3 307 亿美元，同比 +103%），没有计入。也是收入代理的标定点（游戏显示和信号面板用）：起点的认知工作已替代份额（startCogShare()）对应这个数。推演的似然另用同口径、以后能续登的锚点 LAB_REVENUE_LIKELIHOOD_ANCHOR（1,310 亿，t = 2026.80）和每份额收入漂移 LAB_REVENUE_DRIFT',
  },
  {
    id: 'humanoid-shipments-2026', quantity: 'robotShipmentsPerYear', t: decimalYear('2026-07'),
    value: HUMANOID_SHIPMENTS_2026, distribution: 'lognormal', role: 'anchor',
    label: '人形机器人 2026 年全年出货（预计，下限）', source: COUNTERPOINT_HUMANOID, asOf: '2026',
    note: '“全年预计超过 5 万台”，上半年超过 2.2 万台。人形机器人口径，比模型的“通用机器人年产量”窄（先验中位 8 万台/年）；t 取年中',
  },
  {
    id: 'rd-speedup-2026-11', quantity: 'researchSpeedup', t: decimalYear('2026-11'),
    value: RD_SPEEDUP_2026, ci95: RD_SPEEDUP_CI95, distribution: 'lognormal', role: 'anchor',
    label: '实验室内部能力进展提速倍数（METR 对 Anthropic 的评估）', source: METR_RD_ASSESSMENT, asOf: '2026-11',
    note: '评估的是能力进展的速度相对 2025-10 之前的倍数（用了未公开的模型），约八成归因于 AI；员工主观估计约 2 倍（1.3–3）。模型的研究提速倍数（v1.3.1 起 CES 口径：同样的人和实验算力，有 AI 助力的研究速度 ÷ 没有的；v1.3 及以前是只算人力一项的 mL^aL）口径不完全相同：先验中位那条线（a_R0 0.70、α_L 0.40、α_X 0.35、σ_R 0.8）起点是 1.67（按 mL^aL 是 1.62；v1.1 中位 a_R0 0.75 时是 1.74），全部先验的 p10 / p50 / p90 是 1.25 / 1.66 / 2.76。只看公开模型，同一断点前后的斜率变化是 1.10 倍（0.59–1.91），Anthropic 1.26、OpenAI 0.94；Google 没有这类评估',
  },
  {
    id: 'anthropic-al4-2026-08', quantity: 'anthropicAL4Share', t: AL4_ANCHOR.t,
    value: AL4_ANCHOR.value, distribution: 'logitnormal', role: 'anchor', version: AL4_ANCHOR.version,
    label: 'Anthropic AI 研发自动化指数：AL4+（AI 主导）占研发人时 26%', source: AL4_ANCHOR.source, asOf: AL4_ANCHOR.asOf,
    note: 'v1.4 的 AL4+ 可观测量只用它定偏移（每条世界线的 logit AL4 在 2026-08 都钉在 26%），不进似然。2026-02 不到 1%，半年涨到 26%，含采纳因素，不当斜率用。指数没有固定发布周期，会重做版本',
  },
];

// ============================================================================
// 起点之后的现实读数（按季度追加；目前没有）
// ============================================================================

/**
 * 现实同步往这里追加。AL4+ 份额（v1.4）的一条读数长这样（version 必填，且要与 AL4_ANCHOR.version 相同才进似然）：
 *   { id: 'anthropic-al4-2027-08', quantity: 'anthropicAL4Share', t: decimalYear('2027-08'), value: 0.6, logitSd: 0.5,
 *     distribution: 'logitnormal', role: 'reading', version: AL4_ANCHOR.version, label: '…', labelEn: '…', source: '…', asOf: '2027-08' }
 * 不确定度给 logitSd（logit 空间的标准差）或 ci95（份额的 95% 区间）。
 * 能力读数（v1.5.1）：已公开发布的模型不写 frontier（= 公开，t 取发布日，按发布滞后对到世界线）；来源给了未发布模型的读数和内部日期时
 * （例如 METR 用内部权限测的时间跨度）写 frontier: 'internal'，t 取内部日期。它和公开读数同一个量、同一版本，走同一条误差链。
 * 同一款模型只算一次：内部读数录过的，发布后不再录它的公开读数（别家的公开纪录照录）。
 */
export const READINGS: readonly Observation[] = [];

/**
 * 现实同步到哪天（YYYY-MM-DD）：这天之前公开的现实读数已经查过，并按 PLAN.md「现实同步」的规矩录入或判定不录。
 * 每日现实同步都改这一项，没有新读数也改。推演报告顶部显示它。
 * 2026-12-12：按 Anthropic、OpenAI 近期动作复核了一遍，方程和先验都没改（见 PROGRESS.md）。
 * 2026-12-14：每周同步 2026-W51（窗口 12-13 → 12-14），没有新读数，见 sync/2026-W51.md。
 * 2026-12-19：v1.6 修订（范式轴，sync/drafts/pre-ar-acceleration.md）：查到这天的公开读数与披露，用于机制与先验，没有录新读数进似然。
 * 2026-12-21：每周同步 2026-W52（窗口 12-20 → 12-21），没有新读数（新数据都早于 2027-01-01），见 sync/2026-W52.md。
 * 2026-12-28：每周同步 2026-W53（窗口 12-20 → 12-28；W52 的 PR 当时还没合并，所以从 12-20 算起），没有录读数（新数据的测量时刻都早于 2027-01-01），见 sync/2026-W53.md。
 * 2026-12-29：每日同步（窗口 12-28 → 12-29），没有录读数，见 sync/2026-12-29.md。
 * 2026-12-30：每日同步（窗口 12-29 → 12-30），没有录读数，见 sync/2026-12-30.md。
 * 2026-12-31：每日同步（窗口 12-30 → 12-31），没有录读数，见 sync/2026-12-31.md。
 * 2027-01-01：每日同步（窗口 12-31 → 2027-01-01），没有录读数，见 sync/2027-01-01.md。从这天起，“截至同步日未发生”的事件进似然。
 */
export const REALITY_SYNCED_THROUGH = '2027-01-01';

// ============================================================================
// 现实事件（事件似然；推断逻辑在 forecast/events.ts）
// ============================================================================

/**
 * 事件的种类：与游戏信号面板的公开事件完全相同（forecast/signalPanel.ts 的 PUBLIC_EVENT_KINDS，顺序也相同；下面的类型检查和
 * tests/forecast-events.test.ts 核对）。监管减速的结束不用，理由同信号面板。
 */
export const REAL_EVENT_KINDS = ['winterStart', 'winterEnd', 'govStart', 'AR', 'AGI', 'COG50'] as const;
export type RealEventKind = (typeof REAL_EVENT_KINDS)[number];
// 编译期检查：种类与信号面板的公开事件一一对应。
type _EventKindsSame = [Exclude<RealEventKind, PublicEventKind>, Exclude<PublicEventKind, RealEventKind>] extends [never, never] ? true : never;
const _eventKindsSame: _EventKindsSame = true;
void _eventKindsSame;

/** 一件现实事件。date 是现实判定定下的日期（判定见 SYNC.md 第 4 节；各种事件的日期取法见 EVENT_TIMING）。 */
export interface RealEvent {
  kind: RealEventKind;
  /** 'YYYY-MM-DD'。不早于推演起点 2027-01-01，不晚于 REALITY_SYNCED_THROUGH。 */
  date: string;
  /** 中文说明。 */
  label: string;
  /** 英文说明，给英文版报告页。必写（tests/i18n.test.ts 核对）。 */
  labelEn?: string;
  /** 原文链接。 */
  source: string;
  /** 判定依据与口径，写明“已读原文（YYYY-MM-DD）”。 */
  note: string;
}

/**
 * 现实同步往这里追加（每种至多一件，按日期排）。目前没有。
 * 不在这里的种类，按“截至 REALITY_SYNCED_THROUGH 未发生”进似然（PLAN.md「开局跟着现实走」）；这一天早于推演起点时不进（对所有
 * 世界线都一样，而且起点之前的现实已经由起点数据用过，与 ANCHORS 不进似然同一个道理）。
 * 寒冬结束只在寒冬开始也在这里时才算（没开始的寒冬谈不上结束）。
 * 一件长这样：
 *   { kind: 'govStart', date: '2028-03-01', label: '…', labelEn: '…', source: 'https://…', note: '…已读原文（2028-03-02）' }
 */
export const REAL_EVENTS: readonly RealEvent[] = [];

/**
 * 事件似然的 ε：现实的判定与模型的开关或里程碑对不上（时间差之外）的概率。判断值，证据等级 C，事先定下、不看结果。
 * 含义：模型里没有这件事的世界线（或者模型里早就发生了、现实却说还没发生的），权重是日期正好对上的世界线的 ε 倍。
 * 游戏的信号面板取 0.001（SIGNAL_PANEL_EVENT_EPS，游戏性常数）：那里的事件就是同一套方程产生的，对不上只来自玩家的外部输入。
 * 现实的判定是事先写死的代理（SYNC.md 第 4 节），有模型之外的原因让两边对不上：云厂商的资本开支转成租用别家的算力、与 AI 无关的
 * 衰退压低资本开支、远离 AR 时出于别的原因立的约束性监管、判定本身判错。每件事这类情况估计在百分之一到几之间，取 0.01（游戏的
 * 10 倍）。取得更小，一件模型表示不了的现实事件会把权重全压到碰巧对上的几条世界线上；那种情况该走模型修订（PLAN.md「现实同步」），
 * 不该靠似然硬拉。
 */
export const EVENT_EPS = 0.01;

/**
 * 一种事件的时间误差：现实记下的日期 = 模型里的日期 + lagYears + 均值 0、标准差 sigmaYears 的正态误差。
 * lag 是判定的公开天然晚于模型开关的那一段（例如要等两个季度的财报），σ 是判定本身定日期的精度（季度统计、渐变与一步到位之差、
 * 定义之争）。都是判断值，证据等级 C，按 SYNC.md 第 4 节判定草案能把日期定得多准来定，不看结果。判定定稿时（等用户）一起复核。
 */
export interface EventTiming {
  lagYears: number;
  sigmaYears: number;
  note: string;
}

export const EVENT_TIMING: Readonly<Record<RealEventKind, EventTiming>> = {
  winterStart: {
    lagYears: 0.5, sigmaYears: 0.3,
    note: '判定草案：四家最大云厂商的 AI 资本开支合计连续两个季度同比下降，或三家前沿实验室里至少两家公开缩减已宣布的算力建设，日期取第一次公开的那天。'
      + '资本开支那条要等两个季度的数据，第二个季度结束后约一个月财报才出来，从模型的开关到第一次公开约 0.4–0.7 年；实验室缩减那条可以早得多。'
      + '模型的开关一步到位，现实的转冷是渐变的，起点本身就差一个季度左右。取滞后 0.5 年、标准差 0.3 年（95% 落在开关之后 −0.1 到 1.1 年）',
  },
  winterEnd: {
    lagYears: 0.5, sigmaYears: 0.3,
    note: '判定草案：合计资本开支恢复同比增长，连续两个季度。与开始一样要等两个季度加一个月的财报，取同样的滞后和标准差。'
      + '模型里寒冬到期或到了 AR 就结束；后一种情况现实的资本开支会很快回升，滞后仍由“两个季度”的规则决定',
  },
  govStart: {
    lagYears: 0, sigmaYears: 0.25,
    note: '判定草案：有约束力的法律、法规、国际协议或法院命令（法院命令：用户 2026-12-29 定，日期取生效那天），使三家前沿实验室里至少两家暂停或明显放慢前沿训练。日期按生效那天，或两家宣布暂停的那天，'
      + '取早的（草案没写日期取法，定稿时补上）。生效日本身很准，但实验室可能在谈判和预期中提前放慢，也可能分阶段执行后才放慢，前后约一个季度；'
      + '模型的触发是 G 的一个门槛，同样是一步到位。不设滞后，标准差 0.25 年',
  },
  AR: {
    lagYears: 0, sigmaYears: 0.5,
    note: '现实判定待定（SYNC.md 第 4 节：主要靠 AL4+ 份额、研发提速这些读数）。模型的 AR 是“AI 研究的全部任务可由 AI 完成”，现实里只能从三家实验室自己的'
      + '披露判断：披露按季度出、口径会有争论。模型里 AR 前后有效算力每年涨约 0.6 个量级（世界线之间 0.3–1.4），对能力水平差 0.3 个量级上下的判断，'
      + '折成时间约半年。判定定稿之前不录 AR 事件，只用“截至该日未发生”。不设滞后，标准差 0.5 年',
  },
  AGI: {
    lagYears: 0, sigmaYears: 1,
    note: '现实判定待定。“可远程完成的认知工作全部可由 AI 完成”是六件事里定义最模糊的：同一时刻有人说已经到了、有人说还远，判断差一年左右。'
      + '不设滞后，标准差 1 年',
  },
  COG50: {
    lagYears: 0, sigmaYears: 1,
    note: '现实判定待定。认知工作已替代份额没有直接统计（SYNC.md：在用份额暂不录），只能由调查换算，份额本身差 5–10 个百分点；'
      + '模型里这个份额在 50% 附近每年涨约 7 个百分点（世界线之间 3–12），折成时间约一年。不设滞后，标准差 1 年',
  },
};

/** 'YYYY-MM-DD' 是不是真实存在的日历日期。 */
export function isIsoDay(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return d <= MONTH_DAYS[mo - 1] + (mo === 2 && leap ? 1 : 0);
}

const nonEmptyText = (s: unknown): boolean => typeof s === 'string' && s.trim().length > 0;

/**
 * 校验一件现实事件（asOf：现实同步到的日期 'YYYY-MM-DD'）。返回错误列表（空 = 通过）。
 * 早于推演起点的事件属于起点数据（改起点或写修订草案），晚于 asOf 的是还没发生的事，都不进似然。
 */
export function validateRealEvent(ev: RealEvent, asOf: string): string[] {
  const errors: string[] = [];
  if (!(REAL_EVENT_KINDS as readonly string[]).includes(ev.kind)) errors.push(`不认识的事件种类“${String(ev.kind)}”；可选：${REAL_EVENT_KINDS.join('、')}`);
  if (!isIsoDay(ev.date)) errors.push(`日期要写成真实的 YYYY-MM-DD（现在是 ${String(ev.date)}）`);
  else {
    if (decimalYear(ev.date) < T0) errors.push('早于推演起点（2027-01-01）：这是起点数据，要改起点或写修订草案，不进事件似然');
    if (ev.date > asOf) errors.push(`晚于现实同步到的日期（${asOf}）`);
  }
  if (!nonEmptyText(ev.label)) errors.push('缺说明（label）');
  if (!nonEmptyText(ev.source)) errors.push('缺来源（source）');
  if (!nonEmptyText(ev.note)) errors.push('缺口径说明（note）');
  return errors;
}

// ============================================================================
// 读数误差的相关（多条读数怎么合起来；calibrate.ts 的 logLikelihoods 与 forecast/sync.ts 的分位读）
// ============================================================================

/** 一个观测量的读数误差链：共用部分的 AR(1) 时间常数 τ（年）、各条独立的那一份的方差比例 f，以及各自的理由。 */
export interface ReadingErrorCorrelation {
  tauYears: number;
  tauNote: string;
  /** 独立的那一份占标准化残差方差的比例（0 ≤ f ≤ 1）。 */
  f: number;
  fNote: string;
}

/**
 * 读数误差的相关（现实参数，放这里、不放 balance.ts）。都是判断值，证据等级 C：按误差的来源推出来，不是拟合的，也没有读数可拟合。
 * 用法见 calibrate.ts 文件头“多条读数”：同一观测量、同一口径版本（Observation.version；不写 = 这个量的默认链）的现实读数是一条误差链，
 * 标准化残差 z = √(1 − f)·a + √f·b：a 是各条共用、按时间 AR(1) 的部分（相隔 Δt 相关 exp(−Δt/τ)），b 是每条自己的、互相独立的部分。
 * 两条不同读数的相关系数是 (1 − f)·exp(−Δt/τ)；版本不同就是另一条链（与前面的读数独立）。
 * 为什么要有独立的那一份（f）：现实的前沿在模型发布时一级一级地跳，每款模型又有自己的特点（引导方式、多次运行之间的随机差、恰好擅长
 * 哪些任务），而世界模型的 H(t) 是一条平滑的趋势线。读数相对趋势的这份“每次发布的偏差”在不同发布之间互相独立。没有它，纯 AR(1) 会把
 * 相隔很近的两条读数之差当成很准的增长测量：同一个值隔几天再录一次，就会压低快速增长的世界线。
 * τ：METR 的两个量是“固定任务集、前沿在往上走”，取 1 年；其余是持续的口径或换算误差，取 3 年。加上 f 以后 τ 只描述共用的那部分，
 * 原来的理由说的正是这部分，所以不变。
 * 收入为 null：只用最新一条，读数之间共用的误差由每份额收入漂移的积分处理（LAB_REVENUE_DRIFT）。
 */
export const READING_ERROR_CORRELATION: Readonly<Record<ObservationQuantity, ReadingErrorCorrelation | null>> = {
  horizonHours: {
    tauYears: 1,
    tauNote: 'METR 的区间主要来自固定任务集上的任务抽样（对任务做 bootstrap），加上人类基线用时的估计：同一套任务集上相隔几个月测的几款模型，'
      + '这部分误差大都共用（相隔 3 个月 exp(−Δt/τ) ≈ 0.78）。前沿每年涨约 8 倍，50% 点移到更长的另一批任务上，共用的部分约一年衰减掉。'
      + '任务集换版本（TH1.1 → TH2）时写新的 version，链重新开始',
    f: 0.3,
    fNote: '每款模型自己的引导与脚手架、每项任务只跑几次的随机差、恰好擅长哪些任务，加上发布之间前沿不动而趋势在涨（约 0.1 个自然对数）；'
      + '相对以任务抽样为主的区间（下侧对数标准差约 0.57），约占三成',
  },
  horizonDoublingDays: {
    tauYears: 1,
    tauNote: '同一来源（METR 的趋势拟合），窗口互相重叠，误差与时间跨度同源，取同一个 τ。SYNC.md 规定不录这个量（由时间跨度推出），只会出现在报告页的自定义读数里',
    f: 0.3,
    fNote: '与时间跨度同源：最新几款模型自己的偏差从窗口的末端进入拟合，取与时间跨度相同的 0.3',
  },
  eciFrontier: {
    tauYears: 3,
    tauNote: 'Epoch 的 ECI 用一套共用的基准和 IRT 难度标定，各款模型的分数共用这部分误差；模型一侧的换算（每 5 分一次时间跨度翻倍，ECI_POINTS_PER_DOUBLING）'
      + '是固定的经验换算，误差不随时间消退，直到 Epoch 换基准或换算重估（那时写新的 version）。持续的误差，取 3 年（相隔一年 exp(−Δt/τ) ≈ 0.72）',
    f: 0.5,
    fNote: '一款模型的 ECI 取决于给它跑了哪些基准、怎么引导；Epoch 给单款模型的区间（约 ±3.5 分）多半是这款模型自己的基准抽样，前沿纪录又是一级一级跳的。约一半',
  },
  aiPowerGW: {
    tauYears: 3,
    tauNote: '读数 = Epoch 跟踪的站点合计 ÷ 覆盖率（46%，90% 区间 30–79%）。误差主要来自覆盖率，推算方法不变时各次读数共用，跟踪的站点多了才慢慢变。持续的误差，取 3 年',
    f: 0.1,
    fNote: '建设分散在很多站点上，是连续的；每次读数自己的偏差只有成批新发现的站点和个别站点功率的改估（一个 1–2 GW 的站点约占 35 GW 的几个百分点），远小于共用的覆盖率误差',
  },
  cogShareInUse: {
    tauYears: 3,
    tauNote: '这类读数由同一种调查（例如 RPS 的省时份额）换算成“已替代份额”：换算口径的偏差各期共用、持续存在，抽样误差相对小。取 3 年',
    f: 0.2,
    fNote: '每一期调查有自己的抽样误差（几千名受访者），比共用的换算偏差小',
  },
  researchSpeedup: {
    tauYears: 3,
    tauNote: '实验室内部提速的评估（例如 METR 对 Anthropic 的评估）重做时沿用同一套方法（断点与基期、归因给 AI 的比例），方法带来的偏差各次共用。取 3 年',
    f: 0.5,
    fNote: '每次评估是一项单独的研究：自己的数据窗口、自己评估的模型、自己的估计误差；共用的只有方法。约一半',
  },
  robotShipmentsPerYear: {
    tauYears: 3,
    tauNote: '市场机构的出货统计，口径（人形与通用机器人的范围、计数规则）各期共用，是持续的误差。取 3 年',
    f: 0.3,
    fNote: '每期数字的起伏（几笔大订单、交付时点、按季度报数）各期独立；口径共用',
  },
  anthropicAL4Share: {
    tauYears: 3,
    tauNote: '同一版本的指数用冻结的任务篮和同一个 Claude 评审（与人工评审完全一致 59%）：任务篮的代表性和评审的偏差在版本内各期共用。'
      + '指数换版本时 version 变，链重新开始（现在只有与锚点同一版本的读数才进似然）。取 3 年',
    f: 0.3,
    fNote: '每次发布量的是那一段时间的项目构成，评审在各项任务上的随机差也是那一次自己的；任务篮和评审的系统偏差共用',
  },
  anthropicAECI: {
    tauYears: 3,
    tauNote: 'v1.5.1，只建格式、还没有读数。同一方法版本的 AECI 用同一套基准和拟合，加上固定的“每 5 分一次翻倍”换算，误差各期共用、持续存在（同 eciFrontier）；'
      + '方法换版本时 version 变，链重新开始。取 3 年',
    f: 0.5,
    fNote: '一款内部模型的分数取决于给它跑了哪些评估；前沿是一级一级跳的。同 eciFrontier，约一半',
  },
  labRevenueUSDPerYear: null,
};

// ============================================================================
// 假设读数（“如果…”按钮）
// ============================================================================

/** 2027 年全年的窗口。 */
const Y2027: readonly [number, number] = [2027, 2028];
/** 200 天这个假设没有来源区间：沿用 110 天读数的相对区间（63/110、150/110）。 */
const HYP_SLOW_DAYS = 200;
const pooledRel: readonly [number, number] = [METR_DOUBLING_POOLED_CI95[0] / METR_DOUBLING_POOLED_DAYS, METR_DOUBLING_POOLED_CI95[1] / METR_DOUBLING_POOLED_DAYS];

export const HYPOTHETICAL_READINGS: readonly Observation[] = [
  {
    id: 'hyp-doubling-2027-110', quantity: 'horizonDoublingDays', tStart: Y2027[0], t: Y2027[1],
    value: METR_DOUBLING_POOLED_DAYS, ci95: METR_DOUBLING_POOLED_CI95, distribution: 'lognormal', role: 'hypothetical',
    label: '假设：2027 年全年的翻倍时间是 110 天（保持 2026 年的速度：METR 合并任务集 110 天，OpenAI 内部任务约 116 天，ECI 推算约 107 天）',
    labelEn: 'If the doubling time over 2027 is 110 days (the 2026 pace continues: 110 days on METR’s combined task suite, about 116 on OpenAI’s internal tasks, about 107 implied by ECI)',
    source: '假设读数，区间沿用 METR 2026-11-20', asOf: '假设',
  },
  {
    id: 'hyp-doubling-2027-50', quantity: 'horizonDoublingDays', tStart: Y2027[0], t: Y2027[1],
    value: METR_DOUBLING_TH2_DAYS, ci95: METR_DOUBLING_TH2_CI95, distribution: 'lognormal', role: 'hypothetical',
    label: '假设：2027 年全年的翻倍时间是 50 天（预训练损失的加速在半年内传到能力上；也是 TH2 子集的速度）',
    labelEn: 'If the doubling time over 2027 is 50 days (the speedup in pretraining loss reaches capabilities within half a year; also the pace on the TH2 subset)',
    source: '假设读数，区间沿用 METR 2026-11-20', asOf: '假设',
  },
  {
    id: 'hyp-doubling-2027-200', quantity: 'horizonDoublingDays', tStart: Y2027[0], t: Y2027[1],
    value: HYP_SLOW_DAYS, ci95: [HYP_SLOW_DAYS * pooledRel[0], HYP_SLOW_DAYS * pooledRel[1]], distribution: 'lognormal', role: 'hypothetical',
    label: '假设：2027 年全年的翻倍时间是 200 天（2026 年的加速是一次性的，回到 2019 年以来的长期平均附近）',
    labelEn: 'If the doubling time over 2027 is 200 days (the 2026 speedup was a one-off, back near the long-run average since 2019)',
    source: '假设读数，区间按 110 天读数的相对宽度', asOf: '假设',
  },
];

// ============================================================================
// 游戏信号面板的读数噪声（M3；sim/signals.ts 读）
// ============================================================================

/** 标准正态的 97.5% 分位数（与 calibrate.ts 的 Z975 相同；这里另写一份，避免运行时的循环依赖）。 */
const Z975_OBS = 1.959963984540054;

/**
 * 一种信号读数的噪声：读数 = 真值 × exp(logSd · z)，z 标准正态（对数正态噪声，所有信号都是正数）。
 * 噪声大小是现实参数：按现实里同一种读数的置信区间设定（PLAN「信号与推断」）。区间不对称时取两侧对数半宽的几何平均。
 * verified = false 的是设定值或二手转述，没有可直接对应的区间。
 */
export interface SignalNoiseSpec {
  logSd: number;
  source: string;
  note: string;
  verified: boolean;
}

/** 区间 [lo, hi] 围着 value 的 95% 区间 → 对数标准差（两侧对数半宽的几何平均 ÷ 1.96）。 */
function logSdFromCi95(value: number, ci: readonly [number, number]): number {
  const lo = Math.log(value / ci[0]) / Z975_OBS, hi = Math.log(ci[1] / value) / Z975_OBS;
  return Math.sqrt(lo * hi);
}

/**
 * 各信号的噪声（键与 sim/signals.ts 的 SIGNAL_KINDS 一一对应）。实现包 B 可以按更好的来源改数，但要保留来源说明。
 * 时间跨度不用 METR 的单点区间（13–2,645 小时，上侧受任务集天花板限制，太宽）：取下侧的对数半宽（40/13）。
 */
export const SIGNAL_NOISE: Readonly<Record<SignalKind, SignalNoiseSpec>> = {
  horizonHours: {
    logSd: Math.log(METR_HORIZON_H / METR_HORIZON_CI95[0]) / Z975_OBS, source: METR_Q4_2026,
    note: 'METR 单次测量 40 小时（95% 区间 13–2,645）的下侧对数半宽；上侧受任务集天花板限制，不用', verified: true,
  },
  horizonDoublingDays: {
    logSd: logSdFromCi95(METR_DOUBLING_POOLED_DAYS, METR_DOUBLING_POOLED_CI95), source: METR_Q4_2026,
    note: 'METR 合并任务集的翻倍时间 110 天（63–150 天）；季度窗口比一年的窗口噪声更大，实现包 B 可按窗口长度放大', verified: true,
  },
  researchSpeedup: {
    logSd: logSdFromCi95(RD_SPEEDUP_2026, RD_SPEEDUP_CI95), source: METR_RD_ASSESSMENT,
    note: 'METR 对 Anthropic 的研发加速评估 1.9 倍（1.5–2.8）', verified: true,
  },
  aiServiceRevenue: {
    logSd: Math.log(OPENAI_RUN_RATE_USD / OPENAI_RUN_RATE_OWN_BASIS_USD) / Z975_OBS, source: OPENAI_RR_OWN_BASIS_SRC,
    note: '口径差：OpenAI 按自己的口径约 500 亿、按 Anthropic 的口径约 700 亿（相差 1.4 倍，当成 95% 区间的半宽）', verified: false,
  },
  aiPowerGW: {
    logSd: logSdFromCi95(AI_POWER_GW_2026, AI_POWER_GW_2026_CI95), source: EPOCH_DC,
    note: 'Epoch 跟踪站点推算的全球 AI 用电 35 GW（19–59 GW）', verified: true,
  },
  computeRentUsdPerWYear: {
    logSd: 0.15, source: '设定值',
    note: '算力租金没有公开的统一报价；按 GPU 小时价在不同云之间约 ±30% 的差设定（95% 区间半宽 ≈ 0.3），未核实', verified: false,
  },
  robotShipmentsPerYear: {
    logSd: Math.log(2) / Z975_OBS, source: COUNTERPOINT_HUMANOID,
    note: '人形机器人出货量各家统计口径相差约一倍（Counterpoint 2026 年预计超过 5 万台）；当成 95% 区间的半宽 ×2', verified: false,
  },
};

// ============================================================================
// 用户输入的读数：校验
// ============================================================================

export interface ReadingInput {
  quantity: string;
  value: number;
  /** 读数所指的时刻（小数年）；窗口类是终点。 */
  t: number;
  tStart?: number;
  ci95?: readonly [number, number];
  logSd?: number;
  sd?: number;
  /** logit 空间的标准差（v1.4，只用于 AL4+ 份额这类 logitnormal 的量）。 */
  logitSd?: number;
  /** 读数口径的版本（v1.4）。AL4+ 份额不填时默认是锚点的版本（AL4_ANCHOR.version）；AECI 同理（ANTHROPIC_AECI_ANCHOR）。 */
  version?: string;
  /** v1.5.1：能力读数测的是公开前沿还是内部前沿（只用于 FRONTIER_QUANTITIES；不填 = 公开）。 */
  frontier?: string;
  label?: string;
  source?: string;
  asOf?: string;
}

export type ValidationResult = { ok: true; observation: Observation } | { ok: false; errors: string[] };

const isQuantity = (q: string): q is ObservationQuantity => (OBSERVATION_QUANTITIES as readonly string[]).includes(q);

/**
 * 校验用户输入的一条读数，通过则补全成 Observation（role = 'reading'）。
 * tEnd：世界线记录的终点（读数不能晚于它）；默认 2200。
 */
export function validateReading(input: ReadingInput, tEnd: number = T_END): ValidationResult {
  const errors: string[] = [];
  if (!isQuantity(input.quantity)) {
    return { ok: false, errors: [`不认识的观测量“${input.quantity}”；可选：${OBSERVATION_QUANTITIES.join('、')}`] };
  }
  const q = input.quantity;
  const dist = DISTRIBUTION_BY_QUANTITY[q];
  const v = input.value;
  if (!Number.isFinite(v)) errors.push('读数必须是有限的数');
  else if (dist === 'lognormal' && !(v > 0)) errors.push('这个量的读数必须大于 0');
  else if ((q === 'cogShareInUse' || dist === 'logitnormal') && !(v > 0 && v < 1)) errors.push('份额必须在 0 和 1 之间');
  else if (q === 'eciFrontier' && !(v > 0)) errors.push('能力指数必须大于 0');
  if (!Number.isFinite(input.t)) errors.push('时刻必须是有限的小数年');
  else {
    if (input.t < T0) errors.push('读数早于推演起点（2027-01-01）：这类读数模型起点已经用过，只能作为起点锚，不进入似然');
    if (input.t > tEnd) errors.push(`读数晚于世界线记录的终点 ${tEnd}`);
  }
  if (q === 'horizonDoublingDays' && input.tStart === undefined) errors.push('翻倍时间需要窗口起点（tStart）');
  if (input.tStart !== undefined) {
    if (!Number.isFinite(input.tStart)) errors.push('窗口起点必须是有限的小数年');
    else {
      if (input.tStart < T0) errors.push('窗口起点早于推演起点（2027-01-01）');
      if (Number.isFinite(input.t) && !(input.tStart < input.t)) errors.push('窗口起点必须早于终点');
    }
  }
  const nUnc = (input.ci95 ? 1 : 0) + (input.logSd !== undefined ? 1 : 0) + (input.sd !== undefined ? 1 : 0) + (input.logitSd !== undefined ? 1 : 0);
  if (nUnc !== 1) errors.push('不确定度要给且只给一种：95% 区间、对数标准差（正的读数）、标准差（份额）或 logit 标准差（AL4+ 份额）');
  if (input.ci95) {
    const [lo, hi] = input.ci95;
    if (!(Number.isFinite(lo) && Number.isFinite(hi) && lo < hi)) errors.push('95% 区间的下限必须小于上限');
    else if (Number.isFinite(v) && !(lo <= v && v <= hi)) errors.push('读数必须落在自己的 95% 区间里');
    if (dist === 'lognormal' && !(lo > 0)) errors.push('这个量的 95% 区间下限必须大于 0');
    if (dist === 'logitnormal' && !(lo > 0 && hi < 1)) errors.push('份额的 95% 区间必须在 0 和 1 之间');
    if (Number.isFinite(v) && (lo === v || hi === v)) errors.push('读数不能正好等于区间端点（那一侧的不确定度为 0）');
  }
  if (input.logSd !== undefined && (dist !== 'lognormal' || !(input.logSd > 0))) errors.push('对数标准差只用于正的读数，且必须大于 0');
  if (input.sd !== undefined && (dist !== 'normal' || !(input.sd > 0))) errors.push('标准差只用于按线性刻度计误差的读数（份额、能力指数），且必须大于 0');
  if (input.logitSd !== undefined && (dist !== 'logitnormal' || !(input.logitSd > 0))) errors.push('logit 标准差只用于 AL4+ 份额这类按 logit 计误差的读数，且必须大于 0');
  if (input.frontier !== undefined) {
    if (!(FRONTIER_QUANTITIES as readonly string[]).includes(q)) errors.push(`只有前沿能力读数（${FRONTIER_QUANTITIES.join('、')}）分公开与内部（frontier）`);
    else if (input.frontier !== 'public' && input.frontier !== 'internal') errors.push(`frontier 只能是 public 或 internal（现在是 ${input.frontier}）`);
  }
  if (q === 'anthropicAECI' && ANTHROPIC_AECI_ANCHOR === null) {
    errors.push('Anthropic 内部能力指数（AECI）还没有登记锚点（ANTHROPIC_AECI_ANCHOR）：先只建了格式，满足 observations.ts 里写的三条再录');
  }
  if (errors.length) return { ok: false, errors };
  const obs: Observation = {
    id: `user-${q}-${input.tStart !== undefined ? `${input.tStart}-` : ''}${input.t}`,
    quantity: q, t: input.t, value: v, distribution: dist, role: 'reading',
    label: input.label ?? '用户输入的读数', source: input.source ?? '用户输入', asOf: input.asOf ?? '用户输入',
  };
  if (input.tStart !== undefined) obs.tStart = input.tStart;
  if (input.ci95) obs.ci95 = [input.ci95[0], input.ci95[1]];
  if (input.logSd !== undefined) obs.logSd = input.logSd;
  if (input.sd !== undefined) obs.sd = input.sd;
  if (input.logitSd !== undefined) obs.logitSd = input.logitSd;
  if (q === 'anthropicAL4Share') obs.version = input.version ?? AL4_ANCHOR.version;
  else if (q === 'anthropicAECI' && ANTHROPIC_AECI_ANCHOR !== null) obs.version = input.version ?? ANTHROPIC_AECI_ANCHOR.version;
  else if (input.version !== undefined) obs.version = input.version;
  if (input.frontier === 'internal') obs.frontier = 'internal';
  else if (input.frontier === 'public') obs.frontier = 'public';
  return { ok: true, observation: obs };
}

/** 这个量现在能不能录读数（报告页的输入框只列能录的）：AECI 要先登记锚点。 */
export function quantityAcceptsReadings(q: ObservationQuantity): boolean {
  return q !== 'anthropicAECI' || ANTHROPIC_AECI_ANCHOR !== null;
}
