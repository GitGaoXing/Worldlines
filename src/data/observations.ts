// observations.ts — 现实读数（以及明确标注的假设读数），给 calibrate.ts 用。
// 只放数据和输入校验，不放推断逻辑。数字取自 START_2027.md、WORLD_MODEL.md 和 PROGRESS.md「数据上的发现」，每项带日期与来源。
//
// 三类：
// - ANCHORS：2027-01-01 之前的读数。模型的起点（H0、P0、prod0 …）已经用过它们，所以只列出、永远不进入似然。
// - READINGS：起点之后的现实读数，按季度追加（目前还没有）。
// - HYPOTHETICAL_READINGS：报告里“如果…”按钮用的假设读数，不是现实。
// 另有 SIGNAL_NOISE（M3）：游戏信号面板各读数的噪声大小。它是现实参数（按现实读数的置信区间），所以放这里、不放 balance.ts。
//
// v1.1（2026-12）：前沿不只看一家。起点锚里补了 OpenAI、Anthropic、Google 三家的读数（METR 时间跨度、Epoch 能力指数 ECI），
// 研发提速改用 METR 评估的原数，并加了一个可观测量 eciFrontier（用 ECI 读数校准，覆盖 Google 和 xAI，更新也比 METR 勤）。
// OpenAI（2026-11-22）和 Anthropic（2026-12-04）公布的预训练损失曲线没有进似然：两家用的留出集不同、不可比，
// 损失到能力没有公认的换算（METR 自己的换算也说很粗），所以只在 WORLD_MODEL.md 的路标里当领先指标记录。
//
// v1.4（2026-12）：加可观测量 anthropicAL4Share（Anthropic AI 研发自动化指数的 AL4+ 份额）。锚点 2026-08 的 26% 只定偏移、不进似然
// （AL4_ANCHOR，也列在 ANCHORS 里）；锚点之后还没有读数，所以 READINGS 里没有登记。误差在 logit 空间（logitnormal）。

// 只从 calibrate.ts 引类型（编译后抹去），避免运行时的循环依赖；calibrate.ts 从这里引值。
import type { Observation, ObservationQuantity } from '../forecast/calibrate';
import type { SignalKind } from '../sim/signals';
import { T0, T_END } from './priors';

/** 可观测量的列表（类型定义和说明见 calibrate.ts 的 ObservationQuantity）。 */
export const OBSERVATION_QUANTITIES: readonly ObservationQuantity[] = [
  'horizonHours', 'horizonDoublingDays', 'eciFrontier', 'aiPowerGW', 'cogShareInUse', 'researchSpeedup', 'robotShipmentsPerYear', 'labRevenueUSDPerYear',
  'anthropicAL4Share',
];

/**
 * 各量的误差分布：正的读数用 lognormal，份额和能力指数（分数，线性刻度）用 normal；
 * v1.4 的 AL4+ 份额用 logitnormal（会贴近 0 和 1 的份额，误差在 logit 空间才对称）。
 */
export const DISTRIBUTION_BY_QUANTITY: Readonly<Record<ObservationQuantity, 'lognormal' | 'normal' | 'logitnormal'>> = {
  horizonHours: 'lognormal', horizonDoublingDays: 'lognormal', eciFrontier: 'normal', aiPowerGW: 'lognormal', cogShareInUse: 'normal',
  researchSpeedup: 'lognormal', robotShipmentsPerYear: 'lognormal', labRevenueUSDPerYear: 'lognormal', anthropicAL4Share: 'logitnormal',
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

export const ANCHORS: readonly Observation[] = [
  {
    id: 'metr-horizon-2026-11', quantity: 'horizonHours', t: decimalYear('2026-11-20'),
    value: METR_HORIZON_H, ci95: METR_HORIZON_CI95, distribution: 'lognormal', role: 'anchor',
    label: '前沿模型 50% 时间跨度（OpenAI GPT-6 Astra 40 h，Anthropic Opus 5.5 39 h；都是 9 月发布的）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: 'METR 说 16 小时以上的读数不可靠。H0 的先验中位是 60 h：到年底前沿已是 11 月发布的三款模型，ECI 比这两款高 2.5–4 分（约 0.5–0.8 次翻倍）；METR 的趋势线在 2027 年初约 53–63 h',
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
    note: 'eciFrontier 这个观测量的起点就是它。区间是 Epoch 给的',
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
 *     distribution: 'logitnormal', role: 'reading', version: AL4_ANCHOR.version, label: '…', source: '…', asOf: '2027-08' }
 * 不确定度给 logitSd（logit 空间的标准差）或 ci95（份额的 95% 区间）。
 */
export const READINGS: readonly Observation[] = [];

/**
 * 现实同步到哪天（YYYY-MM-DD）：这天之前公开的现实读数已经查过，并按 PLAN.md「现实同步」的规矩录入或判定不录。
 * 每周现实同步都改这一项，没有新读数也改。推演报告顶部显示它。
 * 2026-12-12：按 Anthropic、OpenAI 近期动作复核了一遍，方程和先验都没改（见 PROGRESS.md）。
 */
export const REALITY_SYNCED_THROUGH = '2026-12-12';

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
    label: '假设：2027 年全年的翻倍时间是 110 天（保持 2026 年的速度：METR 合并任务集 110 天，OpenAI 内部任务约 116 天，ECI 推算约 107 天）', source: '假设读数，区间沿用 METR 2026-11-20', asOf: '假设',
  },
  {
    id: 'hyp-doubling-2027-50', quantity: 'horizonDoublingDays', tStart: Y2027[0], t: Y2027[1],
    value: METR_DOUBLING_TH2_DAYS, ci95: METR_DOUBLING_TH2_CI95, distribution: 'lognormal', role: 'hypothetical',
    label: '假设：2027 年全年的翻倍时间是 50 天（预训练损失的加速在半年内传到能力上；也是 TH2 子集的速度）', source: '假设读数，区间沿用 METR 2026-11-20', asOf: '假设',
  },
  {
    id: 'hyp-doubling-2027-200', quantity: 'horizonDoublingDays', tStart: Y2027[0], t: Y2027[1],
    value: HYP_SLOW_DAYS, ci95: [HYP_SLOW_DAYS * pooledRel[0], HYP_SLOW_DAYS * pooledRel[1]], distribution: 'lognormal', role: 'hypothetical',
    label: '假设：2027 年全年的翻倍时间是 200 天（2026 年的加速是一次性的，回到 2019 年以来的长期平均附近）', source: '假设读数，区间按 110 天读数的相对宽度', asOf: '假设',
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
  /** 读数口径的版本（v1.4）。AL4+ 份额不填时默认是锚点的版本（AL4_ANCHOR.version）。 */
  version?: string;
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
  else if (input.version !== undefined) obs.version = input.version;
  return { ok: true, observation: obs };
}
