/**
 * 回测：2019-01-01 起点与 2019 先验，以及 2026 年底的实际值。
 *
 * 这个文件只放数据，不放逻辑。每个数带 value、asOf、source 和 note（怎么推出来的）。
 * 定稿规则（WORLD_MODEL.md「校准与回测」）：每个起点相关的数按 2019 年初能拿到的证据定，
 * 写下理由，先定表、后运行；运行后如果觉得某个选择错了，保留第一次的结果，替代选择放到敏感度里对照，
 * 不在这里悄悄改。定表日期：2026-12-05（第一次运行之前）。
 *
 * 结构性先验（κ、H_AR、撞墙、Δ_AGI、Δ_ROB、g_S0、α_L、α_X、ν、S_max、g_η、η_max、γ_b、τ、T_ind、T_floor、
 * γ_rob、σ_Y、T_sp）一律照搬 2027 年的 PRIORS，不在这里出现：回测检验的是同一套结构信念能不能同时解释两段时期。
 * g_K∞ 和 ψ_max（算力需求增速的饱和上限，v1 取代 τ_K）也照搬，理由见 PRIOR_2019_KEPT。
 *
 * 单位约定同 priors.ts：时间跨度小时，功率 GW，增速 OOM/年，金额美元。
 */

import { AI_CAPEX_USD_PER_W, PRIORS, startCogShare, W_PER_GW, type ParamKey, type PriorSpec } from './priors';

/** 带出处的回测数据项。 */
export interface BacktestDatum {
  value: number;
  unit: string;
  label: string;
  /** 'YYYY' | 'YYYY-MM' | 'YYYY-MM-DD' */
  asOf: string;
  source: string;
  /** 不确定性区间（大致 90%，口径见 note）。 */
  range?: [number, number];
  /** 怎么推出来的。 */
  note: string;
}

// ============================================================================
// 2019-01-01 起点状态
// ============================================================================

const METR_PAPER = 'https://arxiv.org/html/2503.14499v3';
const EPOCH_NVIDIA = 'https://epoch.ai/data-insights/nvidia-chip-production';
const EPOCH_FP16 = 'https://epoch.ai/data-insights/fp16-performance-trend';

export const START_2019 = {
  frontierHorizon: {
    value: 2 / 3600, unit: 'h', label: '前沿时间跨度（GPT-2）', asOf: '2019-02', source: METR_PAPER,
    range: [2 / 3600 / 10 ** (1.645 * 0.4), 2 / 3600 * 10 ** (1.645 * 0.3)],
    note: 'METR 论文 v3 正文：“GPT-2 has a 50% time horizon of only 2 seconds”（一手来源，替代 history.ts 里的二手转述）。'
      + '页面没有给 GPT-2 的置信区间；GPT-2 落在 SWAA 任务（2–15 秒）的下沿，向下几乎测不出来，所以不确定性取得很宽且下侧更宽：'
      + 'log10 标准差下侧 0.4、上侧 0.3（90% 区间约 0.45–6.2 秒）。METR TH1.1 没有重估 GPT-2，仍用 TH1.0 的值拼接长期趋势。'
      + 'GPT-2 发布于 2019-02，比起点晚约 0.1 年，按 196 天翻倍约差 0.07 个量级，忽略。',
  },
  aiPowerGW: {
    value: 0.22, unit: 'GW', label: 'AI 数据中心 IT 功率', asOf: '2019-01', source: EPOCH_NVIDIA,
    range: [0.15, 0.35],
    note: '推算值，没有找到直接统计。Epoch 的 NVIDIA 数据中心芯片累计算力表：2019Q1 Volta 2.4e19 + Pascal 2.2e18 ≈ 2.6e19 FLOP/s。'
      + '能效：history.ts 的 H100 峰值 1.4e12 FLOP/s/W（Epoch），领先芯片约每 2 年翻倍（' + EPOCH_FP16 + '），'
      + '倒推 2017 年的 Volta 约 2.5e11 FLOP/s/W → 芯片功率约 0.10 GW；IT 功率另含主机 CPU、内存、网络，取芯片 TDP 的 1.5 倍 → 0.16 GW；'
      + 'Epoch 表里没有 Google TPU 等非 NVIDIA 加速器，加 0–100% → 0.16–0.32 GW，取 0.22。'
      + '反向核对：35 GW（2027）÷ 10^(存量增长 3.1 − 能效增长约 1.0 OOM) ≈ 0.3 GW，同一量级。',
  },
  powerBuildLimit: {
    value: 2, unit: 'GW/yr', label: '每年可新增 AI 功率的上限 b0', asOf: '2019',
    source: 'https://irei.com/news/north-american-data-center-inventory-increased-2019/',
    range: [1, 4.5],
    note: '判断（C）。CBRE：2019 年北美主要市场批发型数据中心存量创纪录增加 488.7 MW；这不含云厂商自建和其他地区，'
      + '全球数据中心年新建量估计是它的 3–5 倍，约 1.5–2.5 GW/年。2019 年 AI 只占新建量的一小部分，需要时可以占用大部分，'
      + '所以 AI 的建设上限取全球新建量本身，中位 2 GW/年（1–4.5）。是起点功率的约 10 倍，2019 年不封顶，与当时的情况相符。',
  },
  robotProduction: {
    value: 3000, unit: 'count/yr', label: '通用（人形）机器人年产量', asOf: '2019',
    source: 'https://counterpointresearch.com/en/insights/Global-Humanoid-Robot-Installations-Reach-16,000-Units-in-2025-as-Mass-Production-Picks-Pace',
    range: [1000, 10000],
    note: '推测（D），没有找到 2019 年的统计。由 history.ts 的 2025 年安装量 1.6 万台倒推：模型在闭环前、能力不足时机器人产量'
      + '实际增速约 γ_rob^0.25 ≈ 1.2 倍/年，6 年倒推约 5,000 台；实际增长多半更快，所以中位取 3,000。不进入任何已实现的指标'
      + '（体力类覆盖率有 0.02 的下限），只影响机器人存量。',
  },
  researchAutomation: {
    value: 0.015, unit: '份额', label: '已自动化的研究任务 a_R0', asOf: '2019', source: METR_PAPER,
    range: [0.005, 0.03],
    note: '判断（C）。2019 年前沿模型（GPT-2）的时间跨度只有约 2 秒，还不能独立完成研究工作中的任何成段任务；'
      + '自动化只有超参数搜索、架构搜索这一类工具。取 0.5%–3% 均匀（起点研究提速 ≤ 1.01 倍）。'
      + '方程里用的是 logit，所以“接近 0”到底多接近会影响 2027 年的 a_R，敏感度里换成 0.1%–0.5% 和 3%–10% 对照。',
  },
  humanResearchGrowth: {
    value: 0.35, unit: 'nat/yr', label: '起点人类研究人力增速', asOf: '2019',
    source: 'WORLD_MODEL.md「方程」第 3 节：g_L ≈ 0.35/年（AI 助力出现之前研究人力的增长率，也是 r 的校准用值）',
    note: '模型对 AI 之前研究人力增速的取值；之后照原结构每 5 年减半。2027 起点用的是 0.2，'
      + '把 2027 的日程 0.2·2^(−(t−2027)/5) 按日历倒推到 2019 会得到 0.6/年，明显过高，所以不按日历倒推。敏感度里换成 0.2 对照。',
  },
  cognitiveShares: {
    value: 0.1, unit: '× 2027 值', label: '六类工作起点份额（能做 / 在用）', asOf: '2019',
    source: 'WORLD_MODEL.md「六类工作的替代」：2027 年认知类在用份额（v0 权重下 2.9%，v1 约 2.45%）对应 OpenAI 与 Anthropic 年化收入约 1,500 亿美元',
    range: [1 / 30, 1 / 3],
    note: '判断（C）。2027 年的份额按头部实验室收入锚定；2019 年还没有通用大模型产品（GPT-2 是 2019-02 发布的研究模型），'
      + '同一个锚给出的在用份额接近 0。取 2027 年各类“能做 / 在用”的十分之一，代表 2019 年之前的机器学习（翻译、语音、OCR、推荐）'
      + '已经在用的部分。认知类在用合计约为 2027 年值的十分之一（v1 权重下约 0.25%）。敏感度里换成三分之一和三十分之一。',
  },
  worldOutput: {
    value: 88.80e12, unit: 'USD/yr', label: '世界产出（名义）2019', asOf: '2019',
    source: 'https://fred.stlouisfed.org/data/NYGDPMKTPCDWLD.txt',
    note: '世界银行 NY.GDP.MKTP.CD（现价美元）经 FRED 序列 NYGDPMKTPCDWLD 转载，2019 年 88,796,498,078,977.6 美元（页面 2026-10-13 更新；'
      + '世界银行 API 2026-11-11 版同值）。这是事后修订值，2019 年初能看到的是 2018 年的估计（约 85–87 万亿），差几个百分点，'
      + '对 ψ0 的影响远小于 ψ_max 先验的宽度。只用来算 ψ0 = P0·c_W / Y（v1 的算力需求饱和）。',
  },
} satisfies Record<string, BacktestDatum>;

/** 2027 年的六类工作份额（与 priors.ts CATS 相同，顺序相同）乘以 cognitiveShares 得到 2019 年值。 */
const CAN0_2027 = [0.20, 0.06, 0.03, 0.04, 0.04, 0.01] as const;
const DONE0_2027 = [0.06, 0.02, 0.01, 0.01, 0.02, 0.005] as const;

/** 生成 WorldStart 的数据（sim/world.ts 的 makeWorldStart 接受它）。share = 六类份额相对 2027 的倍数。 */
export function worldStart2019Spec(over: { p0GW?: number; share?: number; lhGrowth0?: number } = {}): {
  label: string; t0: number; p0GW: number; can0: number[]; done0: number[]; lhGrowth0: number; psi0: number;
} {
  const share = over.share ?? START_2019.cognitiveShares.value;
  const p0GW = over.p0GW ?? START_2019.aiPowerGW.value;
  return {
    label: '2019-01-01',
    t0: 2019.0,
    p0GW,
    can0: CAN0_2027.map((c) => c * share),
    done0: DONE0_2027.map((c) => c * share),
    lhGrowth0: over.lhGrowth0 ?? START_2019.humanResearchGrowth.value,
    // ψ0 = P0·c_W / Y2019 = 0.22e9 × 38 / 88.8e12 ≈ 9.4e-5。每瓦造价用 2026 年的 38 美元是有意的简化：2019 年的 AI 装机每瓦更便宜还是更贵都说得通，
    // 而 ψ0 无论取哪个都只有 ψ_max 中位（0.08）的约 0.1%（造价差一倍也不到 1%），饱和项在起跑时几乎不起作用。起点功率换了（敏感度），ψ0 跟着换。
    psi0: p0GW * W_PER_GW * AI_CAPEX_USD_PER_W / START_2019.worldOutput.value,
  };
}

// ============================================================================
// 2019 先验：只换起点相关的项
// ============================================================================

export interface Prior2019Entry {
  spec: PriorSpec;
  asOf: string;
  source: string;
  note: string;
}

export const PRIOR_2019_REPLACED: Partial<Record<ParamKey, Prior2019Entry>> = {
  H0: {
    spec: { key: 'H0', kind: 'asymLog10', median: START_2019.frontierHorizon.value, scaleLo: 0.4, scaleHi: 0.3, unit: 'h', label: '起点时间跨度', tier: 'B' },
    asOf: START_2019.frontierHorizon.asOf, source: START_2019.frontierHorizon.source,
    note: 'GPT-2 约 2 秒；下侧 log10 标准差 0.4、上侧 0.3（见 START_2019.frontierHorizon）。证据等级从 A 降到 B：实测，但在任务集下沿。',
  },
  aR0: {
    spec: { key: 'aR0', kind: 'uniform', min: 0.005, max: 0.03, unit: '份额', label: '起点已自动化的研究任务', tier: 'C' },
    asOf: '2019', source: START_2019.researchAutomation.source, note: START_2019.researchAutomation.note,
  },
  gK0: {
    spec: { key: 'gK0', kind: 'lognormal', median: 0.40, p5: 0.28, p95: 0.55, unit: 'OOM/年', label: '起点算力需求增速', tier: 'A' },
    asOf: '2019', source: EPOCH_NVIDIA,
    note: 'Epoch 的 NVIDIA 数据中心累计算力：2019Q1 约 2.6e19、2019Q4 约 5.4e19 FLOP/s，0.75 年里每年 0.42 个量级（2.65 倍）；'
      + '2019Q1→2020Q4 每年 0.41 个量级。只用 2019–2020 年初的增长，不用之后的数。与 2027 的先验（每年 2.5 倍）几乎相同，'
      + '所以中位和区间照搬 0.40（0.28–0.55）。',
  },
  b0: {
    spec: { key: 'b0', kind: 'lognormal', median: START_2019.powerBuildLimit.value, p5: 1, p95: 4.5, unit: 'GW/年', label: '起点每年可新增 AI 功率', tier: 'C' },
    asOf: START_2019.powerBuildLimit.asOf, source: START_2019.powerBuildLimit.source, note: START_2019.powerBuildLimit.note,
  },
  prod0: {
    spec: { key: 'prod0', kind: 'lognormal', median: START_2019.robotProduction.value, p5: 1000, p95: 10000, unit: '台/年', label: '起点通用机器人年产量', tier: 'D' },
    asOf: START_2019.robotProduction.asOf, source: START_2019.robotProduction.source, note: START_2019.robotProduction.note,
  },
  winterStart: {
    spec: { key: 'winterStart', kind: 'uniform', min: 2019.5, max: 2023, unit: '年', label: '寒冬开始', tier: 'C' },
    asOf: '2019', source: 'priors.ts PRIORS（2027 先验：2027.5–2031）',
    note: '寒冬的概率（25%）和时长（2–3 年）照搬；开始时间窗口整体平移到起点之后同样的位置（起点后 0.5–4 年）。'
      + '理由：寒冬开关表达的是“起点之后几年里投资可能断档”这一结构信念，不是日历上的事件；2019 年初对 AI 投资断档的担心不比 2027 年少。'
      + '不照搬 2027.5–2031 的原窗口，否则回测期内寒冬永远不会发生，等于事后知道没有寒冬。敏感度里给出“关掉寒冬”对照。',
  },
};

/** 照搬 2027 而有意不换的起点相关项。 */
export const PRIOR_2019_KEPT: Partial<Record<ParamKey, { asOf: string; source: string; note: string }>> = {
  gKinf: {
    asOf: '2026', source: 'priors.ts PRIORS', note: '长期算力需求增速是判断（C），没有 2019 年特有的证据，照搬 0.15（0.08–0.25）。',
  },
  psiMax: {
    asOf: '2026', source: 'priors.ts PRIORS',
    note: 'v1：ψ_max 是 AI 装机重置价值占世界年产出的上限，是世界的属性而不是起点的属性，回测用同一个绝对先验（0.08，0.035–0.18）。'
      + '2019 年的起点比例 ψ0 由起点数据算（worldStart2019Spec），所以“2019 年离上限更远”由起点状态表达，不需要换先验。'
      + '敏感度里给出 ψ_max 取先验 p5 和 p95 的对照。',
  },
  gov: {
    asOf: '2026', source: 'priors.ts PRIORS', note: '监管减速只在 G 接近 AR 门槛时触发，与起点日期无关，照搬。',
  },
};

/** 2019 先验表：键和顺序与 PRIORS 相同（随机数消耗顺序因此相同），只替换 PRIOR_2019_REPLACED 里的项。 */
export const PRIORS_2019: readonly PriorSpec[] = PRIORS.map((s) => PRIOR_2019_REPLACED[s.key]?.spec ?? s);

// ============================================================================
// 回测时间窗
// ============================================================================

/** 回测终点：2027-01-01（= 2026 年底）。 */
export const BACKTEST_END = 2027.0;
/** 2026 年的开始，用来算 2026 年内的新增功率。 */
export const BACKTEST_LAST_YEAR = 2026.0;

// ============================================================================
// 敏感度：其他合理的起点选择（第一次运行之前定好）
// ============================================================================

export interface Sensitivity2019 {
  id: string;
  label: string;
  /** 为什么这个替代选择也说得通。 */
  why: string;
  /** 替换 PRIORS_2019 里的项。 */
  priors?: PriorSpec[];
  /** 替换起点数据。 */
  start?: { p0GW?: number; share?: number; lhGrowth0?: number };
}

export const SENSITIVITY_2019: readonly Sensitivity2019[] = [
  {
    id: 'p0Low', label: '起点功率低：0.15 GW', start: { p0GW: 0.15 },
    why: 'START_2019.aiPowerGW 区间下沿：只算 NVIDIA，IT 功率按芯片 TDP 的 1.5 倍。',
  },
  {
    id: 'p0High', label: '起点功率高：0.35 GW', start: { p0GW: 0.35 },
    why: 'START_2019.aiPowerGW 区间上沿：非 NVIDIA 加速器与 NVIDIA 一样多，或 IT 开销更大。',
  },
  {
    id: 'psiMaxLow', label: '饱和上限低：ψ_max 固定 0.035（先验 p5）',
    priors: [{ key: 'psiMax', kind: 'lognormal', median: 0.035, p5: 0.035, p95: 0.035, unit: '占世界年产出的比例', label: '基线下 AI 装机重置价值占世界产出的上限', tier: 'C' }],
    why: '先验区间下沿：AI 装机像电信泡沫那样只占经济的一小部分就停下来（每年投资约 0.6% 的世界产出）。',
  },
  {
    id: 'psiMaxHigh', label: '饱和上限高：ψ_max 固定 0.18（先验 p95）',
    priors: [{ key: 'psiMax', kind: 'lognormal', median: 0.18, p5: 0.18, p95: 0.18, unit: '占世界年产出的比例', label: '基线下 AI 装机重置价值占世界产出的上限', tier: 'C' }],
    why: '先验区间上沿：AI 装机像铁路时代那样持续占用经济的大块投资（每年约 3% 的世界产出）。',
  },
  {
    id: 'aR0Low', label: 'a_R0 更低：0.1%–0.5%',
    priors: [{ key: 'aR0', kind: 'uniform', min: 0.001, max: 0.005, unit: '份额', label: '起点已自动化的研究任务', tier: 'C' }],
    why: '“几乎为零”的另一种读法：2019 年没有能写代码的模型，研究任务的自动化可以认为低于千分之五。',
  },
  {
    id: 'aR0High', label: 'a_R0 更高：3%–10%',
    priors: [{ key: 'aR0', kind: 'uniform', min: 0.03, max: 0.1, unit: '份额', label: '起点已自动化的研究任务', tier: 'C' }],
    why: '把 AutoML、超参数搜索、大规模实验调度都算作已自动化的研究任务。',
  },
  {
    id: 'shareHigh', label: '六类工作起点份额 = 2027 的 1/3', start: { share: 1 / 3 },
    why: '2019 年之前的机器学习（搜索、推荐、翻译、语音）已经大规模在用，按“能做的任务份额”算可能不小。',
  },
  {
    id: 'shareLow', label: '六类工作起点份额 = 2027 的 1/30', start: { share: 1 / 30 },
    why: '按 2027 年的收入锚：2019 年没有可比的 AI 服务收入，份额应接近 0。',
  },
  {
    id: 'lh02', label: '人类研究人力增速 0.2/年（2027 的起点值）', start: { lhGrowth0: 0.2 },
    why: '2027 起点用 0.2；如果认为这是研究人力增速的常态而不是 2027 年特有，2019 年也该用 0.2。',
  },
  {
    id: 'h0Trend', label: '起点时间跨度 = 长期趋势线上的值（约 5.5 秒）',
    priors: [{ key: 'H0', kind: 'asymLog10', median: 40 / 2 ** ((8 * 365) / 196.5), scaleLo: 0.4, scaleHi: 0.3, unit: 'h', label: '起点时间跨度', tier: 'B' }],
    why: 'GPT-2 的单点在任务集下沿，噪声大；用 METR 长期翻倍时间 196.5 天（https://metr.org/blog/2026-1-29-time-horizon-1-1）从 40 小时倒推 8 年。'
      + '注意这用到了终点，是样本内的对照，只用来看单点误差的影响。',
  },
  {
    id: 'noWinter', label: '关掉投资寒冬',
    priors: [{ key: 'winter', kind: 'bernoulli', prob: 0, unit: '开关', label: '投资寒冬（只在 AR 之前生效）', tier: 'C' }],
    why: '事后已知 2019–2026 没有 AI 投资寒冬；看这个开关对结论的影响有多大。是事后信息，只作对照。',
  },
];

// ============================================================================
// 2026 年底的实际值
// ============================================================================

export const ACTUAL_2026 = {
  horizon: {
    value: 40, unit: 'h', label: '前沿时间跨度（GPT-6 Astra）', asOf: '2026-11-20',
    source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/', range: [13, 2645],
    note: 'METR 2026-11-20 季度更新，95% 置信区间 13–2,645 小时。',
  },
  computeStockGrowthOOM: {
    value: 3.1, unit: 'OOM', label: 'AI 算力存量增长 2019→2026 年底', asOf: '2026-06', source: EPOCH_NVIDIA,
    range: [2.9, 3.4],
    note: '推算值。同一口径（Epoch NVIDIA 数据中心累计算力）：2019Q1 约 2.6e19 → 2024Q4 约 3.9e21 FLOP/s，5.75 年 2.17 个量级；'
      + '2024Q4 之后按 start2027.ts 的存量增速每年 2.6 倍（https://epoch.ai/data-insights/agentic-inference-capacity-growth）再推 2.25 年 → 3.1。'
      + '区间：后段按 2.3 倍/年 → 3.0（取 2.9 留出 2019 年缺 TPU 的余量）；若改用全部厂商的累计售出口径（2026Q2 约 3,200 万 H100e，'
      + '每个 H100e 约 1e15 FLOP/s，推到年底约 5,200 万）→ 3.3–3.4。两种口径没对上（见 PROGRESS.md），所以区间放宽。',
  },
  trainingComputeGrowthOOM: {
    value: 8 * Math.log10(4.5), unit: 'OOM', label: '最大训练算力增长 2019→2026 年底', asOf: '2024',
    source: 'https://epoch.ai/blog/training-compute-of-frontier-ai-models-grows-by-4-5x-per-year',
    range: [8 * Math.log10(4), 8 * Math.log10(6)],
    note: 'Epoch：前沿模型训练算力每年 4.5 倍（4–6 倍），8 年 = 5.2 个量级（4.8–6.2）。history.ts 的点：GPT-3 3.1e23（2020）→ Grok 4 约 5e26（2025）。',
  },
  aiCapex2026: {
    value: 775e9, unit: 'USD/yr', label: '全球 AI 资本开支 2026', asOf: '2026',
    source: 'https://www.thedeepfeed.ai/posts/2026-10-29-hyperscaler-capex-hits-supply/', range: [720e9, 830e9],
    note: 'start2027.ts：四大云厂商约 7,200–7,400 亿美元，含 SpaceX 约 8,000–8,300 亿；取整个区间 7,200–8,300 亿，点值取中间。'
      + '四大云厂商的数是公司全部资本开支，含非 AI 部分；全球口径又多了 Oracle、xAI、中国厂商等，两者方向相反。',
  },
  costPerWatt2026: {
    value: 38, unit: 'USD/W', label: '数据中心造价（每瓦 IT 功率）', asOf: '2026',
    source: 'https://epoch.ai/data-insights/ai-datacenter-cost-breakdown',
    note: 'start2027.ts dataCenterCostPerWatt：每 GW IT 功率约 380 亿美元（含芯片、服务器、网络、建筑与电力设施）。',
  },
  aiPower2027: {
    value: 35, unit: 'GW', label: '2027 年初 AI 数据中心 IT 功率', asOf: '2026-12', source: 'https://epoch.ai/data/data-centers',
    note: 'start2027.ts aiDataCenterPower：Epoch 跟踪站点 16.3 GW ÷ 覆盖率 46% 推算，没有给区间。',
  },
  researchAutomation2027: {
    value: 0.6, unit: '份额', label: '2027 年初已自动化的研究任务', asOf: '2026-11',
    source: 'https://metr.org/anthropic-ai-rd-acceleration-assessment-oct-2026.pdf', range: [0.4, 0.8],
    note: '不是观测值：是 2027 先验 a_R0（0.4–0.8 均匀）的中点，依据是 METR 对 Anthropic 的评估与公开模型指数（WORLD_MODEL.md）。',
  },
  cognitiveInUse2027: {
    value: startCogShare(), unit: '份额', label: '2027 年初认知类已在用份额', asOf: '2026',
    source: 'WORLD_MODEL.md「六类工作的替代」',
    note: '设定值，不是统计：由 priors.ts 的 startCogShare() 推出（认知类 done0 按工资份额加权；v1 权重下约 2.45%，v0 权重下 2.9%）。'
      + '原始依据：OpenAI 与 Anthropic 年化收入约 1,500 亿美元 ÷ 认知类工资约 39 万亿 ≈ 0.4%，再假设 AI 售价约为所替代工资的七分之一。没有区间。',
  },
  researchSpeedup2027: {
    value: 1.4, unit: '×', label: '2027 年初研究提速倍数', asOf: '2026-11',
    source: 'https://metr.org/anthropic-ai-rd-acceleration-assessment-oct-2026.pdf', range: [1.2, 1.9],
    note: 'WORLD_MODEL.md：先验取在 METR 对 Anthropic 的评估（约 2 倍，1.3–3）和公开模型能力指数斜率（1.1 倍）之间，中位 1.4，八成区间 1.2–1.9。',
  },
  launchCostPerKg: {
    value: 74e6 / 17400, unit: 'USD/kg', label: 'Falcon 9 挂牌单价', asOf: '2026', source: 'https://en.wikipedia.org/wiki/Falcon_9',
    note: 'history.ts falconPricePerKg：7,400 万美元 ÷ 17,400 kg ≈ 4,250 美元/kg（2019 年是 6,200 万 ÷ 17,400 ≈ 3,560）。',
  },
  starlinkSubscribers: {
    value: 13.6e6, unit: 'count', label: 'Starlink 订户', asOf: '2026-09-30',
    source: 'https://broadbandbreakfast.com/starlink-reaches-13-6-million-subscribers-globally-as-spacex-revenue-jumps-161/',
    note: 'history.ts / start2027.ts：SpaceX 2026 Q3，1,360 万。',
  },
} satisfies Record<string, BacktestDatum>;
