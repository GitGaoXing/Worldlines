/**
 * 回测：2019-01-01 起点与 2019 先验，以及 2026 年底的实际值。
 *
 * 这个文件只放数据，不放逻辑。每个数带 value、asOf、source 和 note（怎么推出来的）。
 * 定稿规则（WORLD_MODEL.md「校准与回测」）：每个起点相关的数按 2019 年初能拿到的证据定，
 * 写下理由，先定表、后运行；运行后如果觉得某个选择错了，保留第一次的结果，替代选择放到敏感度里对照，
 * 不在这里悄悄改。定表日期：2026-12-05（第一次运行之前）。
 *
 * 结构性先验（κ、v、撞墙、Δ_AGI、Δ_ROB、g_S0、α_L、α_X、ν、S_max、g_η、η_max、γ_b、τ、T_ind、T_floor、
 * γ_rob、σ_Y、T_sp）一律照搬 2027 年的 PRIORS，不在这里出现：回测检验的是同一套结构信念能不能同时解释两段时期。
 * v1.4：AR 门槛的斜率 v 取代 H_AR（H_AR 照旧抽，不再进计算）。v 与 2027 起点同一个先验、同一个抽法：从派生子流 'priorAR' 抽，
 * 子流种子取 2019 抽样之前主发生器的状态（priors.ts 的 sampleParams 默认就这样做）。G_AR,2019 = max(下限, (logit 0.997 − logit a_R0,2019)/v)·stall，
 * a_R0,2019 照下表（0.5%–3%）。v 的先验从 ChatGPT 之后起算、不借用本回测，所以“2027 年前没到 AR”（ACTUAL_2026.notArBefore2027）是样本外检验。
 * g_K∞ 和 ψ_max（算力需求增速的饱和上限，v1 取代 τ_K）也照搬，理由见 PRIOR_2019_KEPT。
 * v1.5：v 的新先验（中位 1.2，0.7–2.0）与认知四类部署的 Bass 参数 θ 也照搬，同一个抽法：θ 从派生子流 'priorDep' 抽，子流种子同样取
 * 2019 抽样之前主发生器的状态（与实验副本 experiment_code/run_variants.mjs 的回测 (b) 口径一致）。v1.4 的旧式对照用 PRIORS_2019_V14。
 *
 * 单位约定同 priors.ts：时间跨度小时，功率 GW，增速 OOM/年，金额美元。
 */

import { HISTORY } from './history';
import { AI_CAPEX_USD_PER_W, PRIORS, PRIORS_V14, startCogShare, W_PER_GW, type ParamKey, type PriorModel, type PriorSpec } from './priors';

/** 2027 先验里的 a_R0（自洽性检验的“实际值”从它读，不写字面量；先验改了这里跟着变）。 */
const AR0_PRIOR_2027 = ((): { min: number; max: number } => {
  const spec = PRIORS.find((x) => x.key === 'aR0');
  if (spec === undefined || spec.kind !== 'uniform') throw new Error('backtest2019: 2027 先验里的 a_R0 不是均匀分布');
  return { min: spec.min, max: spec.max };
})();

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
  label: string; t0: number; p0GW: number; can0: number[]; done0: number[]; lhGrowth0: number; psi0: number; paradigmInit: boolean;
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
    // v1.6 范式轴（草案 sync/drafts/pre-ar-acceleration.md 第 3 节）：2019.0 没有进行中的追赶（预训练扩展就是基线），到达从 2019.0 起算。
    // 世界线照样抽起点追赶的 R、T_init（保持子流对齐），只是这个起点不用。
    paradigmInit: false,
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
/** v1.4 的 2019 先验表（旧式开关，v1.5 的对照）：同样的替换，底表换成 PRIORS_V14（v 用 v1.4 的先验、θ 固定 1）。 */
export const PRIORS_2019_V14: readonly PriorSpec[] = PRIORS_V14.map((s) => PRIOR_2019_REPLACED[s.key]?.spec ?? s);
/** 某个先验版本的 2019 先验表。 */
export function priors2019For(model: PriorModel): readonly PriorSpec[] {
  return model === 'v1.4' ? PRIORS_2019_V14 : PRIORS_2019;
}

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
    range: [21, 54],
    note: 'start2027.ts aiDataCenterPower：Epoch 跟踪站点 16.3 GW ÷ 覆盖率 46% 推算；覆盖率的 90% 区间 30–79% 对应 21–54 GW。',
  },
  notArBefore2027: {
    value: 1, unit: '是否', label: '2027 年初还没到 AR', asOf: '2026-11',
    source: 'https://metr.org/blog/2026-11-05-anthropic-ai-rd-acceleration-assessment',
    note: '观测（v1.4 加入）：2019–2026 年没有越过 AR（研究自动化份额 0.997，即 AI 接手 99.7% 的研究工作、研究提速约 333 倍）。'
      + '2026 年的读数远在门槛之下：METR 2026-11-05 评估 Anthropic 的 AI 研发提速约 1.9 倍（95% 区间 1.5–2.8）；'
      + 'Anthropic AI 研发自动化指数（https://www.anthropic.com/institute/measuring-pace-of-ai-development，数据截至 2026-08）AL4（AI 主导）26%、AL5 为 0。'
      + '判定在第一次运行之前写死（2026-12-07）：从 2019 起跑、到 2027.0 时还没到 AR 的世界线占比 ≥ 10% 就通过，'
      + '与 80% 区间检验同样的单侧 10% 尾部（forecast/backtest.ts 的 NOT_AR_MIN_SHARE）。',
  },
  researchAutomation2027: {
    value: (AR0_PRIOR_2027.min + AR0_PRIOR_2027.max) / 2, unit: '份额', label: '2027 年初已自动化的研究任务', asOf: '2026-11',
    source: 'https://metr.org/blog/2026-11-05-anthropic-ai-rd-acceleration-assessment', range: [AR0_PRIOR_2027.min, AR0_PRIOR_2027.max],
    note: '不是观测值：是 2027 先验 a_R0（均匀分布，从 priors.ts 的 PRIORS 读）的中点；v1.2 起是 0.5–0.9（v1.1 是 0.6–0.9，v1 是 0.4–0.8），'
      + '依据是 METR 对 Anthropic 的评估和前沿实验室自己披露的研发自动化数据（WORLD_MODEL.md）。',
  },
  cognitiveInUse2027: {
    value: startCogShare(), unit: '份额', label: '2027 年初认知类已在用份额', asOf: '2026',
    source: 'WORLD_MODEL.md「六类工作的替代」',
    note: '设定值，不是统计：由 priors.ts 的 startCogShare() 推出（认知类 done0 按工资份额加权；v1 权重下约 2.45%，v0 权重下 2.9%）。'
      + '原始依据：OpenAI 与 Anthropic 年化收入约 1,500 亿美元 ÷ 认知类工资约 39 万亿 ≈ 0.4%，再假设 AI 售价约为所替代工资的七分之一。没有区间。',
  },
  researchSpeedup2027: {
    value: 1.66, unit: '×', label: '2027 年初研究提速倍数', asOf: '2026-11',
    source: 'https://metr.org/blog/2026-11-05-anthropic-ai-rd-acceleration-assessment', range: [1.25, 2.76],
    note: '不是观测值：是 2027 先验隐含的起点研究提速倍数。v1.3.1 起是 CES 口径（world.researchSpeedup：同样的人和实验算力，有 AI 助力的研究速度 ÷ 没有的；'
      + '起点 m_L = m_0 = 1/(1 − a_R0)，σ_R = 1 时就是 m_0^α_L）。原型 v1.3.1（5,000 条，种子 20270101）打印的 p10 / p50 / p90 是 1.25 / 1.66 / 2.76'
      + '（v1.2、v1.3 按 m_0^α_L 是 1.23 / 1.59 / 2.44；v1.1 是 1.29 / 1.72 / 2.60；v1 是 1.2 / 1.4 / 1.9）。a_R0、α_L、α_X 或 σ_R 的先验改了要跟着改，'
      + 'tests/backtest.test.ts 用抽样核对这三个数。'
      + '对照：METR 2026-11 对 Anthropic 的评估是能力进展约为此前的 1.9 倍（95% 区间 1.5–2.8）——口径不完全相同，见 priors.ts 的 a_R0 注释（R-22）。',
  },
  launchCostPerKg: {
    // M2 第二波：原来这一项是挂牌价（待 M2 时只列实际值）。现在换成第三方对 2026 年内部成本的估计，挂牌价另列在 falconListPricePerKg2026。
    value: Math.sqrt(11.0075e6 * 13.738e6) / 17400, unit: 'USD/kg', label: 'Falcon 9 内部成本（第三方估计）', asOf: '2026-08',
    source: 'https://satnews.com/2026/08/27/financial-modeling-validates-spacex-falcon-9-booster-economics-and-margins/',
    range: [11.0075e6 / 17400, 13.738e6 / 17400],
    note: '估计，不是观测（等级 estimate，两篇都打开过原文）。两个第三方估计：nextbigfuture 2026-02 的 629 美元/kg × 17,500 kg ≈ 1,100 万美元/次'
      + '（https://www.nextbigfuture.com/2026/02/spacex-falcon-9-true-cost-to-launch-is-about-300-per-pound-which-is-25-of-selling-price-to-customers.html，'
      + '假设复用一级和整流罩）；Brian Basson 2026-08-27 的商业任务边际成本 1,373.8 万美元/次（二级 800 万、推进剂 25 万、整流罩摊销约 100 万、'
      + '靶场 / 回收 / 地面约 300 万、一级摊销约 149 万）。两者都按同一运力 17,400 kg（history.ts 的口径，与模型相同，所以运力在比较里约掉）折成每 kg，'
      + '区间取两者，点值取几何平均。两者都是“边际 / 直接”成本：不含研发、公司管理费和融资成本。Musk 2020-05 说的约 1,500 万美元/次是 2020 年的、'
      + '经转述（elonx.net），只作旁证。',
  },
  falconListPricePerKg2026: {
    value: 74e6 / 17400, unit: 'USD/kg', label: 'Falcon 9 挂牌单价（对照，不参与判定）', asOf: '2026', source: 'https://en.wikipedia.org/wiki/Falcon_9',
    note: 'history.ts falconPricePerKg：7,400 万美元 ÷ 17,400 kg ≈ 4,250 美元/kg（2019 年是 6,200 万 ÷ 17,400 ≈ 3,560）。挂牌价 2022 年以来在涨'
      + '（6,200 万 → 6,700 万 → 6,975 万 → 7,400 万），与内部成本走向相反，是定价问题，不是成本；回测比的是内部成本。2025/2026 年的报价有 7,000 万 / 7,400 万 / 6,975 万几种说法（调研文件 conflicts）。',
  },
  starlinkSubscribers: {
    value: 13.6e6, unit: 'count', label: 'Starlink 订户', asOf: '2026-09-30',
    source: 'https://broadbandbreakfast.com/starlink-reaches-13-6-million-subscribers-globally-as-spacex-revenue-jumps-161/',
    note: 'history.ts / start2027.ts：SpaceX 2026 Q3，1,360 万（订户 = 一条在用的服务线路）。Wikipedia「Starlink」首段同一数字（调研文件 verified，打开过原文）。',
  },
} satisfies Record<string, BacktestDatum>;

// ============================================================================
// M2 第二波：入轨成本与 Starlink 订户两项回测的输入
// ============================================================================
// 定表日期：2026-12-05，第一次运行这两项之前。方法（截止日、参数区间、判定）写在这里和 src/forecast/backtest.ts 的注释里，
// 先定表、后运行；运行后不为了通过改任何数。区间的取法写在每一项的 note 里。

/** 回测用的带出处的点或输入。quality：primary = 测量机构或 filing 本身；secondary = 媒体 / 聚合器（含 Wikipedia）转述；estimate = 分析师或第三方估计、或本项目的判断。 */
export interface SourcedInput {
  unit: string;
  label: string;
  asOf: string;
  source: string;
  quality: 'primary' | 'secondary' | 'estimate';
  /** 是否打开过原文（调研文件或本次 WebFetch）；false 表示只读到搜索摘要或转述。 */
  opened: boolean;
  note: string;
}
/** 点值输入。 */
export interface SourcedValue extends SourcedInput { value: number }
/** 区间输入：在 [lo, hi] 上按 dist 抽样（uniform 均匀；logUniform 对数均匀）。 */
export interface SourcedRange extends SourcedInput { lo: number; hi: number; dist: 'uniform' | 'logUniform' }
/** 时间序列的一个点（t 用小数年）。 */
export interface SourcedPoint {
  t: number;
  value: number;
  asOf: string;
  source: string;
  quality: 'primary' | 'secondary' | 'estimate';
  opened: boolean;
  note?: string;
}

// ---- 入轨成本：2019 年初能知道的 Falcon 9 成本构成 ----

const SPACE_COM_2016 = 'https://www.space.com/32688-spacex-reusable-rockets-real-cost-savings.html';

/**
 * 2019 年初能知道的成本构成。模型（launch.ts starshipCostPerKgFrom）的一组输入由它们拼出来，拼法见 forecast/backtest.ts falconCostInputs。
 * 总成本 T = 一枚新的、一次性使用的 Falcon 9 一次发射的直接成本 = 挂牌价 × (1 − 毛利率)。
 */
export const FALCON_2019 = {
  listPrice: {
    value: 61.2e6, unit: 'USD', label: 'Falcon 9 挂牌价（2016–2018）', asOf: '2016-04', source: SPACE_COM_2016,
    quality: 'secondary', opened: true,
    note: 'SpaceNews / Space.com 2016-04-28 转述 Jefferies 报告：挂牌价 6,120 万美元。history.ts 记 6,200 万（2016 年提价后），两者差 1%，取文中的 6,120 万，与毛利率出自同一篇。',
  },
  grossMargin: {
    lo: 0.2, hi: 0.4, dist: 'uniform', unit: '份额', label: '毛利率（挂牌价减直接成本）', asOf: '2016-04', source: SPACE_COM_2016,
    quality: 'estimate', opened: true,
    note: '上沿 40%：Jefferies 2016 年的假设，对应直接成本 3,670 万美元/次（文中数字）。下沿 20%：判断——SpaceX 不公布财务，'
      + '2016 年有客户（SES）要求复用箭降到 3,000 万左右，说明直接成本远低于挂牌价；取 20%–40% 均匀，对应 T = 3,670–4,900 万美元。',
  },
  shares: {
    stage1: 0.6, stage2: 0.2, fairing: 0.1, launch: 0.1,
    unit: '占 T 的份额', label: '成本构成：一级 / 二级 / 整流罩 / 发射', asOf: '2018-05',
    source: 'https://www.nasaspaceflight.com/2018/05/block-5-spacex-increase-launch-cadence-lower-prices/',
    quality: 'secondary', opened: false,
    note: 'Musk 在 Block 5 发布电话会上的说法（一级约 60%、二级约 20%、整流罩约 10%、发射本身约 10%），经转述；原文 403 打不开（调研文件 notFound）。'
      + '旁证（2019 年以前）：Musk 2016 年说一级约占箭体成本 75%（' + SPACE_COM_2016 + '，打开过）；2017 年说助推器加整流罩约占 80%（Wikipedia「SpaceX reusable launch system development program」，打开过）。'
      + '份额固定不抽样：这是 2019 年以前最晚、最完整的说法。',
  },
  propellant: {
    lo: 200e3, hi: 300e3, dist: 'uniform', unit: 'USD/次', label: '每次推进剂成本', asOf: '2016-04', source: SPACE_COM_2016,
    quality: 'secondary', opened: true,
    note: 'Musk：燃料每次 20–30 万美元（Space.com 2016 转述）。取区间均匀。它和“发射 10%”可能有少量重叠（≤ 30 万美元/次），不扣除。',
  },
  refurbFraction: {
    lo: 0.01, hi: 0.1, dist: 'logUniform', unit: '每次占可复用部分造价', label: '每次翻修成本占可复用部分（一级 + 整流罩）造价',
    asOf: '2018', source: 'https://en.wikipedia.org/wiki/SpaceX_reusable_launch_system_development_program',
    quality: 'estimate', opened: true,
    note: '判断。上沿约 10%：Shotwell 2016-03 说第一批复用的翻修约 300 万美元（Wikipedia 转述，打开过），约为一级加整流罩造价（0.7 × 3,670–4,900 万）的 9–12%；'
      + 'Shotwell 2017 说首次复飞的翻修“远低于新箭一半”，而且以后会更少。下沿 1%：Block 5（2018-05）的设计目标是两次飞行之间基本不翻修，'
      + '也与游戏的论文基线（start2027.ts launchRefurbishFraction = 1%）相同。取 1%–10% 对数均匀。之后的 25 万美元/次（Musk 2020，经转述）是 2020 年的信息，不用。',
  },
  launches2018: {
    value: 21, unit: 'count/yr', label: '2018 年 Falcon 发射次数（含 1 次 Falcon Heavy）', asOf: '2018-12-31',
    source: 'https://www.inverse.com/article/52244-every-spacex-launch-2018-video', quality: 'secondary', opened: false,
    note: '用来把“发射 10%”换成发射台每年的固定成本：F × 台数 = 0.1 T × 21 次/年。另有“20 次成功发射”的说法（调研文件 conflicts）。',
  },
  pads: {
    value: 3, unit: 'count', label: 'Falcon 发射台数（2018 与 2026 相同）', asOf: '2026',
    source: 'https://en.wikipedia.org/wiki/Falcon_9', quality: 'secondary', opened: false,
    note: 'SLC-40、LC-39A、SLC-4E。没有核对 2026 年是否有第四个台投入使用；台数两年相同时在公式里约掉（每次发射分摊 = 0.1 T × 21 / 2026 年次数），所以不影响结果。',
  },
  payloadKg: {
    value: 17400, unit: 'kg', label: 'Falcon 9 可复用构型 LEO 运力', asOf: '2026', source: 'https://en.wikipedia.org/wiki/Falcon_9',
    quality: 'secondary', opened: false,
    note: '与 history.ts falconPricePerKg 同一口径。实际值也按 17,400 kg 折算，所以比较时运力约掉；一次性构型 22,800 kg 不用。',
  },
} satisfies Record<string, SourcedValue | SourcedRange | (SourcedInput & Record<'stage1' | 'stage2' | 'fairing' | 'launch', number>)>;

/** 2019–2026 年实际发生的复用与频次（代入同一个公式算 2026 年的成本）。 */
export const FALCON_2026 = {
  reuses: {
    lo: 25, hi: 37, dist: 'logUniform', unit: '次飞行/箭体', label: '每套可复用部分（一级 + 整流罩）飞几次 N',
    asOf: '2026-08', source: 'https://en.wikipedia.org/wiki/List_of_Falcon_9_first-stage_boosters',
    quality: 'secondary', opened: true,
    note: '上沿 37：单枚助推器的最高飞行次数（B1067，2026-08，Wikipedia 打开过；AIAA 2026-08-25 同）。游戏里 N 取“单艘飞船出现过的最大飞行次数”（verifiedReuses），'
      + '这里照同一规则。下沿 25：SpaceX 招股书里会计上估计的助推器寿命（招股书经 Space.com 转述，没打开原文，等级本是 primary）。'
      + '整流罩用同一个 N：整流罩单片的纪录约 40 次（teslanorth 2026-09-20，没打开），不低于助推器。'
      + '注意：实际机队的平均寿命更短——到 2026-08-01 共投入 58 枚 Block 5 一级，34 枚已损毁或一次性用掉（Wikipedia），所以按实际摊销的 V/N 会更大，模型值偏低。'
      + '没有找到能算出机队平均飞行次数的逐年统计（调研文件 notFound），所以不估一个数。',
  },
  flightsPerYear: {
    lo: 129, hi: 165, dist: 'uniform', unit: 'count/yr', label: '2026 年 Falcon 发射次数', asOf: '2026-12-04',
    source: 'https://en.wikipedia.org/wiki/Falcon_9', quality: 'secondary', opened: false,
    note: '下沿 129：start2027.ts falconLaunches2026Ytd（到 2026-12-04 的累计，未满全年）。上沿 165：2025 年全年（Wikipedia 打开过）。'
      + '注意 AIAA 说 2026-08-25 是当年第 100 次，与 12 月初 129 次的节奏不太一致，没有核实。只影响发射台固定成本的分摊，量很小。',
  },
} satisfies Record<string, SourcedRange>;

// ---- Starlink 订户：样本外拟合的输入 ----

/**
 * Starlink 订户的 22 点表（Wikipedia「Starlink」条目的订户表，调研文件 verified，打开过原文）。订户 = 一条在用的服务线路。
 * M2 B 第二轮：数据移到 history.ts 的 HISTORY.starlinkSubscribersTable（游戏按容量拟合也用它），这里只是换成 SourcedPoint。
 * 调研文件把这张表标成 primary；按本项目的约定 Wikipedia 是聚合器，记 secondary。表的脚注指向的原始报道没有逐条核对。
 * 多数点是“突破 X 万”式的里程碑公告（取整）。截止日之前的点全部使用、不剔除（含 2021-02 的公测点）。末点 2026-09-30 是回测目标，不参与拟合。
 */
export const STARLINK_SUBSCRIBERS_TABLE: readonly SourcedPoint[] = HISTORY.starlinkSubscribersTable.points.map((p) => ({
  t: p.t, value: p.value, asOf: p.asOf, source: p.source, quality: p.quality, opened: p.opened ?? false, ...(p.note ? { note: p.note } : {}),
}));

const MCDOWELL_LOG = 'https://planet4589.org/space/con/star/log.dat';
const satPt = (t: number, value: number, asOf: string): SourcedPoint => ({ t, value, asOf, source: MCDOWELL_LOG, quality: 'primary', opened: true });

/**
 * 在运行（operational shell）的 Starlink 卫星数：McDowell 的逐日统计文件 log.dat 的 O 列（Op Shell）。
 * 同一口径的末值 2026-12-05 是 9,284，与 start2027.ts starlinkOperating（9,278）一致，所以和游戏的“每颗卫星的用户上限”同一个分母。
 * 2026-12-05 用 WebFetch 分段读取（文件约 68 万字符）；数值由 WebFetch 的摘要模型从原文行里抽出，2025–2026 年的几行看到了整行原文，其余只看到抽出的数。
 * 点之间按对数线性插值（companies.ts seriesValueAt）。
 */
export const STARLINK_OPERATING_SATS: readonly SourcedPoint[] = [
  satPt(2020.0, 16, '2020-01-01'),
  satPt(2020.496, 270, '2020-07-01'),
  satPt(2021.0, 536, '2021-01-01'),
  satPt(2021.496, 1128, '2021-07-01'),
  satPt(2021.904, 1459, '2021-11-27'),
  satPt(2022.0, 1472, '2022-01-01'),
  satPt(2022.247, 1618, '2022-04-01'),
  satPt(2022.496, 1999, '2022-07-01'),
  satPt(2022.748, 2546, '2022-10-01'),
  satPt(2023.0, 3040, '2023-01-01'),
  satPt(2023.247, 3243, '2023-04-01'),
  satPt(2023.496, 3619, '2023-07-01'),
  satPt(2023.748, 4158, '2023-10-01'),
  satPt(2024.0, 4538, '2024-01-01'),
  satPt(2024.247, 4743, '2024-04-01'),
  satPt(2024.496, 4755, '2024-07-01'),
  satPt(2025.0, 5138, '2025-01-01'),
  satPt(2025.496, 6814, '2025-07-01'),
  satPt(2025.816, 7502, '2025-10-26'),
  satPt(2026.0, 8075, '2026-01-01'),
  satPt(2026.496, 9278, '2026-07-01'),
  satPt(2026.745, 9945, '2026-09-30'),
];

/**
 * Starlink 回测的方法参数（第一次运行之前定）：
 * - cutoff：只用 t < cutoff 的订户点定参数。规则：离目标日（2026-09-30）至少 3.75 年的最后一个年末。
 *   3.75 年 = 1,365 游戏日，是阶段一节奏目标的下限（PLAN：45–55 现实分钟 × 364/12 天），也就是游戏在一局阶段一里用这个函数外推的时长。
 *   2023.0 之前有 7 个点（2021-02 到 2022-12）。服务 2020 年 10 月才开始公测，所以这一项的起点晚于 2019 年初。
 * - noiseSigmaLn：参数不确定性的取法。每次抽样给截止日之前的每个订户点乘 exp(σ·z)（z 标准正态，各点独立），用 fitLogisticFromSeries 重新拟合，
 *   再从（同样加了噪声的）最后一个点外推。σ = 0.10：多数点是“突破 X 万”的取整公告，真实值在 X 到约 1.2X 之间，±10% 的一个标准差覆盖这个取整误差。
 *   这只反映数据噪声带来的参数不确定性，不反映模型结构的不确定性。
 * - 卫星数用历史上的实际值（STARLINK_OPERATING_SATS），与入轨成本一项代入实际复用次数同理：检验的是“给定实际的网络容量，需求模型能不能预测订户”。
 * - stepYears：外推步长一周。
 * - sensitivityCutoffs：其他年末截止日，只列结果，不判定、不计入任何汇总（主判定只用 cutoff）。
 */
export const STARLINK_BACKTEST = {
  cutoff: 2023.0,
  target: 2026.75,
  noiseSigmaLn: 0.1,
  stepYears: 1 / 52,
  sensitivityCutoffs: [2022.0, 2024.0, 2025.0, 2026.0] as readonly number[],
} as const;

// ---- M2 B 第二轮：Starlink 上限按网络容量（定表 2026-12-05，第一次运行按容量的版本之前）----

const MCDOWELL_STATS = 'https://planet4589.org/space/con/star/stats.html';
const genPt = (t: number, value: number, asOf: string, note?: string): SourcedPoint => ({
  t, value, asOf, source: MCDOWELL_STATS, quality: 'estimate', opened: true, ...(note ? { note } : {}),
});

/**
 * 分代的累计发射量（不是在轨数），用来把 McDowell 的在运行总数（STARLINK_OPERATING_SATS，O 列）按比例拆成各代。
 * 来源：调研文件 starlink_capacity.json 类别 C（McDowell 逐次发射表由 WebFetch 的摘要模型加总，等级 estimate，打开过页面）。
 * 点之间按线性插值（累计量从 0 起，不能对数插值），两端取端点值。
 */
export const STARLINK_LAUNCHED_BY_GEN = {
  /** V1.0 + V1.5（V1.5 发射在 2024 年初前后结束：Wikipedia 给 V1.5 合计 2,987，McDowell 2,974，差 13 颗，取 McDowell）。 */
  v1: [
    genPt(2020.0, 60, '2019-12-31', 'V1.0 2019-11 的第一批 60 颗（2019-05 的 v0.9 不计）。'),
    genPt(2021.0, 893, '2020-12-31'),
    genPt(2022.0, 1869, '2021-12-31', '1,665 V1.0 + 204 V1.5。'),
    genPt(2023.0, 3591, '2022-12-31'),
    genPt(2024.0, 4639, '2023-12-31', '1,665 + 2,974；之后不再增加。'),
  ] as readonly SourcedPoint[],
  /** V2 mini（含 D2C 直连手机卫星），首发 2023-02。 */
  v2mini: [
    genPt(2023.0, 0, '2022-12-31', '首发是 2023-02 的 Group 6-1。'),
    genPt(2024.0, 936, '2023-12-31'),
    genPt(2025.0, 2918, '2024-12-31'),
    genPt(2025.783, 5890, '2025-10-13', '只读到 2025 年第 286 天的发射；之后到年底没读到。'),
    genPt(2026.926, 8336, '2026-12-05', 'Wikipedia 发射列表的信息框同为 8,336（到 2026-10-31）。'),
  ] as readonly SourcedPoint[],
  /** McDowell 2026-12-05 快照：D2C 在轨 636、在运行 633；V1.5 在运行 1,539（V1.0 在运行 0）；V2 mini（非 D2C）在运行 7,106；V3 在运行 0。 */
  snapshot: {
    dtcInOrbit: 636, v1Operational: 1539, v2miniOperational: 7106, dtcOperational: 633, v3Operational: 0,
    asOf: '2026-12-05', source: MCDOWELL_STATS, quality: 'primary', opened: true,
  },
} as const;

/**
 * 按容量的 Starlink 回测：方法参数（第一次运行之前定，之后不因结果改）。
 *
 * 1. 容量指数 C(t)（单位：V1 等效在运行卫星）：
 *    C(t) = O(t) × Σ_g w_g·L_g(t) / Σ_g L_g(t)，O(t) 是 McDowell 的在运行总数（STARLINK_OPERATING_SATS），
 *    L_g(t) 是 g 代的“在册量”：V1.x = 累计发射 L1(t)；D2C = 636 × clamp(t − 2024.0, 0, 1)（D2C 分年发射量没有找到，
 *    假设 2024 年内线性发射完，2024 年以前为 0）；V2 mini（非 D2C）= 累计发射 L2(t) − D2C(t)。
 *    权重 w：V1.x = 1、V2 mini = 4（SpaceX：约为早期型号的 4 倍，没有核实到 Gbps）、D2C = 0（不提供宽带）、V3 = 40（10 × V2 mini）；
 *    到 2026-12-05 V3 在运行 0 颗，所以 V3 项为 0。
 *    已知偏差：按累计发射拆分时没有扣除 V1 的离轨（到 2026-12 V1.x 发射 4,639 颗、在运行只剩 1,539），所以后期 V1 的份额偏高、C 偏低。
 *    截止日（2023.0）之前全是 V1，C = O，权重只影响截止日之后的外推。
 * 2. 模型：dS/dt = r·S·(1 − S/(k·C(t)))。用 2023.0 之前的订户点拟合 (r, k)：相邻两点的年增长率 g = ln(S₂/S₁)/Δt，
 *    对 x = S̄/C̄（S̄、C̄ 取两端的几何平均）做普通最小二乘 g = r − (r/k)·x（companies.ts fitLogisticWithCapacity，游戏用同一个函数）。
 *    截止日之后的 C(t) 用实际值（条件预测）。外推、噪声区间（每点 ±10%，2,000 次）、步长与上一轮相同。
 * 3. 敏感性（不替代主结果，只列不判定）：
 *    (a) V2 mini 权重取 3 和 5；
 *    (b) 直接用 SpaceX 公布的全网 Tbps（HISTORY.starlinkCapacity，2024 年底起才有）做 C(t)：只能用 2025.0–2026.5 之间的订户点拟合，
 *        再外推到 2026-09-30（2026.5 之后 C 取末值 800 Tbps）。目标点前三个月的点都在拟合里，这是样本内的一致性检查，不是样本外检验；
 *        游戏的参数就是这样拟合的。
 *    (c) V1 扣离轨：V1.x 的在册量 = L1(t) − 3,100 × clamp((t − 2023.0)/(2026.926 − 2023.0), 0, 1)
 *        （3,100 = 发射 4,639 − 2026-12-05 在运行 1,539，假设 2023 年起线性离轨），其余同主方法。
 * 4. 上一轮“按颗数”的结果保留一行对照（参考类，标明已被取代），不删。
 */
export const STARLINK_CAPACITY_BACKTEST = {
  weights: { v1: 1, v2mini: 4, dtc: 0, v3: 40 },
  dtcRamp: { start: 2024.0, end: 2025.0 },
  sensitivityV2miniWeights: [3, 5] as readonly number[],
  v1Loss: { total: 4639 - 1539, start: 2023.0, end: 2026.926 },
  /** 容量指数的取样步长（周），用来生成插值用的点列。 */
  indexStepYears: 1 / 52,
  indexStart: 2020.0,
  indexEnd: 2026.926,
} as const;

/** 两项独立抽样（不依赖世界线）的随机流：种子 = 回测种子 XOR 这个数，与世界线的随机流分开。 */
export const STANDALONE_SEED_SALT = { launchCost: 0x4641_4c43, starlink: 0x5354_4c4b } as const;
