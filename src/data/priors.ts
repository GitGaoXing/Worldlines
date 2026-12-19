// priors.ts — 世界线参数的先验、起点观测常数、六类工作和模型结构常数。
// 数值逐个照搬 prototype/world_v1.mjs；证据等级取自 WORLD_MODEL.md「参数与先验」。
// 先验区间一律是 90% 区间（5%–95%）。sampleParams 消耗随机数的顺序与原型完全相同。

import { clamp, createRng, gauss, logn, norm, type Rng } from '../sim/rng';
import { deriveStreamSeed } from '../sim/random';
import { START } from './start2027';

// ============================================================================
// 模型版本
// ============================================================================

/**
 * 世界模型的版本。方程或先验表有改动时提升；界面和报告用它标明结果来自哪一版。
 * v1.3：研究投入里人力与实验算力的替代弹性由固定 1 改成先验 σ_R（sigR），研究投入写成在 2027 年初归一的 CES（world.researchRateLn）。
 * v1.3.1：观测量“研究提速倍数”改成 CES 口径（world.researchSpeedup）；工业复制按能源封顶（上限 (P_EARTH_W + 太空功率) / E_WORLD0_W，
 * world.deriveWorld，StepOptions.noEnergyCap 关掉）；敏感度的参数清单加 σ_R（forecast/montecarlo.ts 的 SENSITIVITY_SETS）。
 * v1.4：AR 门槛不再由时间跨度 H_AR 定，改成研究自动化份额的斜率 v（份额的 logit 每个量级有效算力涨多少）：
 * G_AR = max(G_THRESHOLD_FLOOR, (logit 0.997 − logit a_R0)/v)·stall（arThresholdRaw）；v 与 Anthropic AL4+ 份额的口径映射 λ_AL
 * 从派生子流 'priorAR' 抽（stream: 'ar'）。H_AR 照旧在主发生器里抽，只为随机流对齐。arMode = 'horizon' 退回 v1.3.1 的式子。
 * v1.5（改模型提案“能力偏慢、部署偏快”，用户 2026-12-08 同意；快尾权重 W 用户 2026-12-08 定为 0，即不加快尾）：
 * v 的先验中位 0.95 → 1.2、90% 区间 0.58–1.47 → 0.7–2.0（抽法不变）；认知四类的部署改成 Bass 形（CATS 的 bass，world.deriveWorld），
 * 参数 θ（depTheta）从第三条派生子流 'priorDep' 抽（stream: 'dep'）。θ = 1 时部署与 v1.4 逐位相同；旧式开关 PRIORS_V14（v1.4 的 v 先验、
 * θ 固定 1）推演输出与 v1.4 逐位相同（PriorModel、priorsFor）。
 * 版本进了推演报告的缓存键（ui/forecast/config.modelFingerprint）、信号面板侧缓存的版本（ui/meta/panelCache）和揭晓记录（ui/meta/runMeta），
 * 改版本即作废前两者；存档不带它（v1.4 给旧存档补 v、λ_AL 的办法见 patchWorldParamsV14，v1.5 补 θ = 1 见 patchWorldParamsV15）。
 * v1.5.1（用户 2026-12-14 定）：只改观测模型——公开能力读数的发布滞后（observations.ts 的 RELEASE_LAG，calibrate.ts「发布滞后」）。
 * 方程、先验（PRIORS）、随机数流都不变，没有读数时推演逐位不变；先例是 v1.3.1 的小版本号。
 * v1.6（修订草案 sync/drafts/pre-ar-acceleration.md，用户 2026-12-18 采纳方案一）：AR 之前加第三个进步来源——范式跃迁 Π(t)
 * （泊松到达，每次在 [tᵢ, tᵢ+Tᵢ] 上线性加 Aᵢ 个 OOM），同时修正 κ 的标定口径：G ← c·(G_CS + Π)（world.deriveWorld）。
 * κ、v、各门槛、各间距的数值都不动。到达调度与起点进行中的追赶从第四条派生子流 'priorPar' 抽（sampleParams 的 par），
 * 只在推演、回测、演练里开（PriorModel 'v1.6'）；游戏、信号面板不传 par，世界线参数不带这些键，逐位保持 v1.5.1。
 * 先验表 PRIORS 与 v1.5 相同；'v1.5' 留作旧式开关（不开范式轴），推演输出与 v1.5.1 逐位相同。
 */
export const MODEL_VERSION = 'v1.6';
/** 这一版方程的参照原型（TypeScript 移植版与它逐位一致）。 */
export const MODEL_PROTOTYPE = 'prototype/world_v1.mjs';

// ============================================================================
// 时间轴
// ============================================================================

/** 起点：2027-01-01，小数年。 */
export const T0 = 2027.0;
/** 原型的推演终点，小数年。 */
export const T_END = 2200.0;
/** 每年的步数（周）。世界层的时钟是整数步数 k：t = t0 + k / STEPS_PER_YEAR（v1，年初精确）。 */
export const STEPS_PER_YEAR = 52;
/** 周步长，年。与原型 `1 / 52` 逐位相同。 */
export const DT = 1 / STEPS_PER_YEAR;

// ============================================================================
// 起点观测值（2026 年底）
// ============================================================================

/**
 * 2027 年初前沿模型 50% 时间跨度的中位估计，小时（v1.1；v1 是 40）。
 * METR 2026-11-20 实测的是 9 月发布的两款（GPT-6 Astra 40 h、Opus 5.5 39 h，见 observations.ts 的起点锚）。到年底前沿已是 11 月发布的
 * Fable 5.2、GPT-6.2 Astra、Gemini 4 Neon：Epoch ECI 比 9 月那批高 2.5–4 分，按约每 5 分一次时间跨度翻倍折 56–70 h；
 * METR 自己的趋势线（110 天翻倍、2027 年 7 月到 200 h）在 2027 年初约 53–63 h。取 60。METR 下一次更新会直接测这批模型，届时改用实测值。
 */
export const H0_MEDIAN = 60;
/** 全球 AI 数据中心 IT 功率，GW（由 Epoch 2026-12 数据推算）。 */
export const P0_GW = 35;
/** 地面废热上限，W（约全球平均 2 W/m²）。AI 用电的上限，也是 v1.3.1 工业复制上限的地面部分。 */
export const P_EARTH_W = 1e15;
/**
 * 起点的全球一次能源使用（平均功率），W（v1.3.1）：工业复制的上限 lnRepMax = ln((P_EARTH_W + 太空功率) / E_WORLD0_W)。
 * 起点数据，值在 start2027.ts（Energy Institute《Statistical Review of World Energy 2026》2025 年总能源供应 600.31 EJ，不含传统生物质，
 * 按 1 EJ/年 = 3.169×10¹⁰ W 换算）；原型 E_WORLD0_W 同值。
 */
export const E_WORLD0_W = START.world.primaryEnergyUseW.value;
/** 1 GW = 1e9 W。 */
export const W_PER_GW = 1e9;
/** 地面 AI 用电上限，相对 P0 的自然对数。与原型 `Math.log(1e6 / P0_GW)` 逐位相同（1e15/1e9 = 1e6 精确）。 */
export const LN_P_EARTH = Math.log(P_EARTH_W / W_PER_GW / P0_GW);
/** 世界年产出（名义），美元/年（IMF《世界经济展望》2026 年 10 月；与 start2027.ts 的 START.world.worldOutput 相同）。 */
export const Y0_USD = 128.0e12;
/**
 * AI 数据中心每瓦 IT 功率的全部造价（含芯片、服务器、网络、建筑与电力设施），美元/W
 * （https://epoch.ai/data-insights/ai-datacenter-cost-breakdown，2026；与 START.world.dataCenterCostPerWatt 相同）。
 * 现有估计从每 GW 约 350–400 亿美元（一家卖方机构，即 35–40 美元/W）到 500–600 亿美元（其他来源；按设施功率还是 IT 功率计不清楚），取 38。
 * 用来把 AI 用电换算成装机的重置价值 c_W·P。
 */
export const AI_CAPEX_USD_PER_W = 38;
/** 起点 AI 装机重置价值占世界年产出的比例 ψ0 = P0·c_W / Y0 ≈ 0.0104。运算顺序与原型 `P0_GW * 1e9 * AI_CAPEX_USD_PER_W / Y0_USD` 相同。 */
export const PSI0 = P0_GW * W_PER_GW * AI_CAPEX_USD_PER_W / Y0_USD;
/** 前沿实验室研究人力的历史增速，nat/年。 */
export const G_L_HIST = 0.35;
/** 实验算力的历史增速，nat/年（约 3 倍/年）。 */
export const G_X_HIST = Math.log(3.0);

// ============================================================================
// 世界线参数的先验
// ============================================================================

/** 证据等级：A 实测，B 趋势外推，C 模型判断，D 推测。 */
export type EvidenceTier = 'A' | 'B' | 'C' | 'D';

/** 抽样得到的参数（未含派生量）。 */
export interface SampledParams {
  /** v1.4 起 H_AR 不进任何计算（只为随机流对齐照旧抽）；arMode = 'horizon'（v1.3.1 的旧式）时才用。 */
  H0: number; kappa: number; H_AR: number; v: number; stall: number; dAGI: number; dROB: number; dASI: number;
  gS0: number; aL: number; aX: number; sigR: number; aR0: number; nu: number; Smax: number;
  gK0: number; gKinf: number; psiMax: number; gEff0: number; effMax: number; b0: number; gB: number;
  tauDep: number; Tind: number; Tfloor: number; gRob: number; prod0: number; sigma: number;
  Tsp: number;
  winter: boolean; winterStart: number; winterLen: number;
  gov: boolean; govLen: number;
  /** v1.4：Anthropic AL4+ 份额读数的口径映射（两个 logit 斜率之比）。只用于观测加权，不进推演。 */
  lamAL: number;
  /**
   * v1.5：认知四类部署的 Bass 参数 θ = p/(p+q)（无量纲，0 < θ ≤ 1）：dâ/dt = [θ + (1 − θ)·min(1, â/c)]·(c − â)/τ。
   * θ = 1 就是 v1.4 的一阶追赶。体力两类不用它（CATS 的 bass 为假）。
   */
  depTheta: number;
}

/** 由抽样参数算出的派生量。 */
export interface DerivedParams {
  /** AR 门槛，OOM（相对 2026 年底前沿的有效算力量级）。 */
  G_AR: number;
  G_AGI: number;
  G_ROB: number;
  G_ASI: number;
  /** 研究投入的历史增速，nat/年。 */
  rhoHist: number;
  /** 研究回报，由历史校准得出。 */
  r: number;
  /** r·aL；大于 1 时研究自动化后只靠软件就能自我加速。 */
  explosive: number;
}

/**
 * v1.6 范式轴的参数（sampleParams 传 par 时写入；全部缺省 = 没有范式轴 = v1.5.1 的行为，旧存档、游戏、信号面板都不带）。
 * world.deriveWorld：G ← parC·(G_CS + Π)，Π = 起点追赶 + 调度里各次到达的线性兑现。
 */
export interface ParadigmParams {
  /** κ 的口径修正 c（= PARADIGM_C，无量纲）。 */
  parC?: number;
  /** 起点进行中的追赶还剩的总增益，OOM（= R·T_init）。只在起点的 paradigmInit 为真时用。 */
  parInitA?: number;
  /** 起点进行中的追赶还剩的时长，年（= T_init）。 */
  parInitT?: number;
  /**
   * 泊松到达的调度，平铺三元组 [相对起点 t0 的偏移（年）, Aᵢ（OOM）, Tᵢ（年）, …]，偏移升序。只含泊松到达，不含起点追赶。
   */
  parSched?: number[];
}

/** 一条世界线的全部参数。 */
export type WorldParams = SampledParams & DerivedParams & ParadigmParams;

export type ParamKey = keyof SampledParams;
/** 取值是标量（数或布尔）的参数键：抽样参数加派生量，不含范式轴（v1.6；parSched 是数组，范式轴的键也可缺）。 */
export type ScalarParamKey = keyof SampledParams | keyof DerivedParams;

interface PriorBase {
  key: ParamKey;
  /** 单位。 */
  unit: string;
  /** 简短中文名。 */
  label: string;
  /** 证据等级；null 表示是定义而不是先验。 */
  tier: EvidenceTier | null;
  /**
   * 从哪条随机流抽（v1.3）。缺省：主发生器，按表的顺序消耗。'aux'：从派生子流抽（auxPriorRng：由抽这条世界线之前主发生器的状态派生，
   * 不推进主发生器），所以加这样的先验不挪动其他参数的随机数流，其余参数与上一版逐条相同。v1.3 的 σ_R 用 'aux'。
   * 'ar'（v1.4）：另一条派生子流 arPriorRng（名字 'priorAR'，同样取自抽这条世界线之前主发生器的状态），AR 门槛的斜率 v 第一个抽、
   * AL4+ 口径映射 λ_AL 第二个抽（按表的顺序）。单开一条流，是为了让 v 与分析试算（AR.md 的 drawNew）逐位相同，且 'priorAux' 上的 σ_R 不动。
   * 'dep'（v1.5）：第三条派生子流 depPriorRng（名字 'priorDep'，同样取自抽这条世界线之前主发生器的状态），认知四类部署的 Bass 参数 θ 从它抽，
   * 与实验副本（experiment_code/world_v1.mjs 的 variant.theta）逐位相同，其余参数与 v1.4 逐条相同。
   */
  stream?: 'aux' | 'ar' | 'dep';
}

/** H0 专用：中位 × 10^(s·z)，z<0 时 s = scaleLo，否则 scaleHi（测量误差上宽下窄）。消耗 1 个 gauss。 */
export interface PriorAsymLog10 extends PriorBase { kind: 'asymLog10'; median: number; scaleLo: number; scaleHi: number }
/** clamp(norm(mean, p5, p95), clampLo, clampHi)。消耗 1 个 gauss。 */
export interface PriorNormal extends PriorBase { kind: 'normal'; mean: number; p5: number; p95: number; clampLo: number; clampHi: number }
/**
 * logn(median, p5, p95)。消耗 1 个 gauss。max（v1.5，可缺）：封顶，取 min(max, 抽样值)（θ 用；封顶处是一个点质量，
 * 信号面板的先验密度按它处理，见 signalPanel.paramLogPrior）。
 */
export interface PriorLogNormal extends PriorBase { kind: 'lognormal'; median: number; p5: number; p95: number; max?: number }
/** min + (max − min)·u。消耗 1 个均匀数。 */
export interface PriorUniform extends PriorBase { kind: 'uniform'; min: number; max: number }
/** 以概率 prob 取 min + (max − min)·u，否则取 off。消耗 1 个均匀数，命中时再消耗 1 个。 */
export interface PriorSwitchUniform extends PriorBase { kind: 'switchUniform'; prob: number; min: number; max: number; off: number }
/** u < prob。消耗 1 个均匀数。 */
export interface PriorBernoulli extends PriorBase { kind: 'bernoulli'; prob: number }
/** 固定值，不消耗随机数。 */
export interface PriorFixed extends PriorBase { kind: 'fixed'; value: number }

export type PriorSpec =
  | PriorAsymLog10 | PriorNormal | PriorLogNormal | PriorUniform | PriorSwitchUniform | PriorBernoulli | PriorFixed;

/** κ 先验的中位。单独提出来，因为 v1.6 口径修正的 PARADIGM_BASE_G 要用同一个数（κ 的标定窗）。 */
export const KAPPA_PRIOR_MEAN = 0.75;

/** 先验表。顺序就是抽样顺序，与原型 sampleParams 的对象字面量顺序相同，不要调换。 */
export const PRIORS: readonly PriorSpec[] = [
  // ---- 能力与研发反馈
  // v1.1：上侧的对数标准差从 0.5 收到 0.4，90% 区间 23–273 h；上沿与 v1 的 265 h 基本不变（那是按趋势定的），中位和下沿随日期上移。
  { key: 'H0', kind: 'asymLog10', median: H0_MEDIAN, scaleLo: 0.25, scaleHi: 0.4, unit: 'h', label: '起点时间跨度', tier: 'B' },
  { key: 'kappa', kind: 'normal', mean: KAPPA_PRIOR_MEAN, p5: 0.55, p95: 0.95, clampLo: 0.4, clampHi: 1.2, unit: 'OOM/OOM', label: '每量级有效算力带来的时间跨度量级', tier: 'B' },
  // v1.4 起不用，只为随机流对齐：照旧在主发生器里抽（位置、种类不变），不再参与任何计算（arMode = 'horizon' 的 v1.3.1 旧式除外）。
  // 时间跨度只当速度计用（H = H0·10^(κG)，κ、H0 照旧）。
  { key: 'H_AR', kind: 'lognormal', median: 20000, p5: 800, p95: 500000, unit: 'h', label: 'AI 研究自动化所需时间跨度（v1.4 起不用）', tier: 'C' },
  // v1.4：AR 门槛改成研究自动化份额的斜率 v（份额的 logit 每个量级有效算力涨多少，logit/OOM）。AR 仍定义为份额 a_R 到 0.997：
  // G_AR = max(G_THRESHOLD_FLOOR, (logit 0.997 − logit a_R0)/v)·stall（arThresholdRaw）；a_R(G) 的式子不变，所以未封底时 a_R 的 logit 斜率就是 v/stall。
  // 先验（用户 2026-12-07 定，从 ChatGPT 之后起算）：对数正态，中位 0.95，90% 区间 0.58–1.47，证据等级 C。推导（prototype/ar_slope_prior.mjs 复现）：
  // 从仓库历史里 ChatGPT 之后第一个时间跨度点 GPT-4（2023-03，3.5 分钟，history.ts）到 2027 年初（H0 先验），走过 ΔG = log10(H0/H_2023)/κ 个量级
  // （中位约 4.1）；v = (logit a_R0 − logit a_R,2023)/ΔG，a_R0 照现行先验 U(0.5, 0.9)，a_R,2023 按对数均匀取 2%–10%（判断：2023 年 AI 能接手的
  // 研究工作份额，没有测量）。敏感度：a_R,2023 取 1–3% 时 v 中位 1.2（0.79–1.74），取 10–20% 时 0.64（0.38–1.05）。不借用 2019 回测，
  // 所以回测的“2027 年前没到 AR”是样本外检验。从派生子流 'priorAR' 第一个抽（stream: 'ar'），与分析试算逐位相同，其余参数与 v1.3.1 逐条配对。
  // v1.5（用户 2026-12-08 同意改模型提案“能力偏慢、部署偏快”）：中位 0.95 → 1.2，90% 区间 0.58–1.47 → 0.7–2.0，证据等级仍是 C。抽法不变
  // （'priorAR' 子流第一个抽，同一个高斯数做分位映射；λ_AL 第二个抽，不动），v1.4 的先验留在 PRIORS_V14 作旧式开关。
  // 依据（照抄经世界模型原理 session 的研究笔记 explainer/research_notes/AR 前沿实验室与 AI Futures/ 的 frontier_labs.md 第 6 节、ai_futures.md
  // 第 0、8 节；没有再上网核实。2026-12-12 复核了 OpenAI 那一项，见下，执行类下端 1.4 → 1.1，中位 1.2 不改）：
  // - 实验室在固定任务集上跨代重测（能力受控的序列），执行类任务每个量级有效算力涨约 1.1–2.1 个 logit：
  //   · Anthropic CoBench v2（5 个模型，对 AECI 做最小二乘）≈ 1.9 logit/OOM（按 85% 上限归一 2.1）——Risk Report（2026-08）
  //     图 3.4.3.A，第 100 页，https://assets.claude.com/f61d49fa5596956a5dec75fea0e973bf6a6a8378.pdf
  //   · OpenAI Internal Research Debugging（评分均值，不是解决份额，噪声大）——GPT-6.2 Astra & Sol 系统卡表 5（2026-11-17），
  //     https://deploymentsafety.openai.com/gpt-6-2-astra-sol 。原记 ≈ 1.75/OOM 是用 OpenAI 自家指数的分差算的；2026-12-12 改用
  //     Epoch ECI（12-13 版）复算：GPT-6 Astra → GPT-6.2 Astra 两点 ≈ 1.3，有 ECI 的 5 个模型最小二乘 ≈ 1.1，同表 KernelGen ≈ 1.2。
  //     GPT-6.3 Astra（系统卡 https://deploymentsafety.openai.com/gpt-6-3-astra ，2026-12-11）这一项只从 81.85% 到 82.58%（logit +0.05），
  //     还不在 Epoch 表里，这一代的斜率待定。
  //   · 由 METR 时间跨度推出的固定任务 ≈ 1.4/OOM（此前的研究笔记）。
  // - 判断类任务（唯一测“判断力”的实验室序列）：Anthropic next-step judgment（冻结的 129 个会话、5 个前沿模型，对 AECI 最小二乘）
  //   ≈ 0.47–0.56/OOM，比执行类平 3–4 倍——https://www.anthropic.com/institute/recursive-self-improvement
  //   （图 https://assets.claude.com/0ed72fd112ff124fb78bc5db700a36e4fcae7835.png）。5 个点、一家实验室、LLM 评判，置信低。
  //   AR 要最慢的那一类也到约 99%，判断力会拖住后期，所以不取更高；“判断力斜率 0.5 管住 AR”只当敏感度（条件推演 v = 0.5 的原型对照），不进先验。
  // - 每量级的换算：12.5 个 ECI 类点 ≈ 1 个量级有效算力（Epoch“约 5 分 ≈ 时间跨度翻倍一次” × 仓库 κ = 0.75）。这是假设，不确定约 ±50%。
  // - AI Futures Project 用研发提速（uplift）锚定：提速超额部分的翻倍时间 D 换算成 v_equiv = ln2 / (D 年 × 1.14)——Eli 6.5 个月 → 1.12、
  //   Brendan 5.5 个月 → 1.33、Daniel 5 个月 → 1.46（Q2.5 更新 https://blog.aifutures.org/p/q25-2026-timelines-update-uplift ；
  //   Q3.5 更新 https://blog.aifutures.org/p/q35-timelines-update-looks-like-the ；METR 2026-11-05 对 Anthropic 研发提速的评估
  //   https://metr.org/blog/2026-11-05-anthropic-ai-rd-acceleration-assessment/ ）。v1.4 的 90% 区间上沿 1.47 只到 Daniel 的中位。
  // 中位 1.2 取执行类经任务异质性压平后的 1.0–1.5 与 AI Futures 1.1–1.5 的中间；下沿 0.7 给判断力拖后期留余地，上沿 2.0 是执行类的上端
  // （实验室数据不支持 v ≥ 2）。
  { key: 'v', kind: 'lognormal', median: 1.2, p5: 0.7, p95: 2.0, unit: 'logit/OOM', label: '研究自动化斜率 v', tier: 'C', stream: 'ar' },
  { key: 'stall', kind: 'switchUniform', prob: 0.12, min: 1.5, max: 3, off: 1, unit: '×', label: '撞墙情景：AR 门槛倍数', tier: 'C' },
  { key: 'dAGI', kind: 'lognormal', median: 0.5, p5: 0.1, p95: 2, unit: 'OOM', label: 'AR 到 AGI 的差距', tier: 'C' },
  { key: 'dROB', kind: 'lognormal', median: 1.0, p5: 0.2, p95: 3, unit: 'OOM', label: 'AGI 到通用机器人的差距', tier: 'C' },
  { key: 'dASI', kind: 'fixed', value: 3.0, unit: 'OOM', label: 'ASI 定义：AGI 之上的量级', tier: null },
  { key: 'gS0', kind: 'lognormal', median: 0.5, p5: 0.3, p95: 0.8, unit: 'OOM/年', label: '无 AI 助力时的软件效率进步', tier: 'B' },
  { key: 'aL', kind: 'normal', mean: 0.4, p5: 0.15, p95: 0.65, clampLo: 0.05, clampHi: 0.9, unit: '—', label: '研究投入的人力指数 α_L', tier: 'C' },
  { key: 'aX', kind: 'normal', mean: 0.35, p5: 0.1, p95: 0.6, clampLo: 0.05, clampHi: 0.9, unit: '—', label: '研究投入的实验算力指数 α_X', tier: 'C' },
  // v1.3：研究投入里人力与实验算力的替代弹性 σ_R（v1.2 及以前固定为 1，即柯布-道格拉斯；不要和 sigma = σ_Y 混淆）。研究投入按 σ_R 写成
  // 在 2027 年初归一的 CES（world.researchRateLn），起点的研究速度与 v1.2 相同；σ_R < 1 时 AI 研究员远多于实验算力之后研究被算力卡住。
  // 依据（调度方已核实）：
  // - Whitfill & Wu，arXiv 2507.23181v2（2025-08）：4 家实验室 27 个公司-年，用工资与算力价格比识别。算力口径 σ = 2.58（SE 0.34），
  //   前沿实验口径 σ ≈ −0.10（≈ 0，近乎完全互补）；稳健性检验 −0.77 到 2.77，作者说对口径很敏感。
  // - Davidson，Forethought（2025-04，05-18 更新）「Will compute bottlenecks prevent a software intelligence explosion?」：
  //   最佳猜测 −0.2 < ρ < 0，即 σ 0.83–1。
  // - Erdil & Barnett，Epoch（2025-03）：借用 Oberfield & Raval 的 0.7；σ = 0.7 时软件独自的爆炸在 1 个量级内熄火；不排除 ≥ 1。
  // - Gechert 等，CEPR DP15687（2021）元分析：资本与劳动的替代弹性校正发表偏差后约 0.3（未核实，只看到摘要）。
  // 中位取 0.8（Forethought 与 Epoch 之间），90% 区间 0.35–1.8（下沿覆盖校正后的经济学估计，上沿给 Whitfill & Wu 的算力口径留余地）；
  // σ_R < 1 的世界线约占 67%。不截断。从派生子流抽（stream: 'aux'），其余参数与 v1.2 逐条相同。
  { key: 'sigR', kind: 'lognormal', median: 0.8, p5: 0.35, p95: 1.8, unit: '—', label: '研究投入里人力与实验算力的替代弹性 σ_R', tier: 'C', stream: 'aux' },
  // v1.1：0.4–0.8 → 0.6–0.9（人力放大 1/(1−a_R0) = 2.5–10 倍，中位 4 倍）。依据是前沿实验室自己的数：METR 2026-11 对 Anthropic 的评估
  // （能力进展速度是 2025-10 之前的 1.9 倍，95% 区间 1.5–2.8，其中约八成归因于 AI）、Anthropic 披露合并的代码八成以上由 Claude 写、
  // 人均合并代码量约为 2024 年的 8 倍、员工自评中位约 4 倍；Google 披露约 75% 的新代码由 AI 生成；OpenAI 每个人类工作日对应 3.1 个 agent 工作日。
  // v1.2（R-22）：这批证据口径不齐，等级从 B 降到 C，下沿放宽到 0.5。METR 的 1.9 倍量的是能力指数的斜率，不是模型的研究提速读数本身
  // （v1.3.1 起读数是 CES 口径：同样的人、同样的实验算力，有 AI 助力的研究速度 ÷ 没有 AI 助力的，world.researchSpeedup；v1.2 时是 m_L0^α_L）；
  // 代码份额（八成以上由 Claude 写）不等于研究任务份额；员工自评中位约 4 倍本身就是主观估计。两头都取极端——METR 口径的下端
  // （1.9 倍的 95% 区间下沿 1.5）配 α_L 先验的上端（0.65）——按当时的柯布-道格拉斯口径反推 m_L0 = 1.5^(1/0.65) ≈ 1.87，
  // a_R0 ≈ 1 − 1/1.87 ≈ 0.46；下沿取 0.5。CES 口径下同一反推还取决于 σ_R（σ_R < 1 时同样的 m_L0 读数更大），下沿没有为 v1.3.1 重算。
  // 上沿仍是 0.9（前沿实验室自己披露的数仍支持高位）。
  // 中位 0.70 时起点的软件进步是历史速度的 3.33^0.4 ≈ 1.62 倍（起点的研究速度与柯布-道格拉斯相同，这个比值不随 σ_R 变）；
  // v1.3.1 口径的起点研究提速读数在先验中位那条线上（σ_R 0.8）是 1.67 倍。参考线起点的时间跨度翻倍约 121 天（v1.1 的中位 0.75 约 117 天，
  // v1 约 133 天；2026 年的四个读数是 105、107、110、116 天）。
  { key: 'aR0', kind: 'uniform', min: 0.5, max: 0.9, unit: '份额', label: '起点已自动化的研究任务', tier: 'C' },
  { key: 'nu', kind: 'lognormal', median: 1000, p5: 30, p95: 30000, unit: '× 人类研究队伍', label: '到 AR 时 AI 研究员数量', tier: 'C' },
  { key: 'Smax', kind: 'normal', mean: 10, p5: 6, p95: 14, clampLo: 3, clampHi: 16, unit: 'OOM', label: '软件效率剩余空间', tier: 'C' },
  // ---- 算力、能效与电力
  { key: 'gK0', kind: 'lognormal', median: 0.40, p5: 0.28, p95: 0.55, unit: 'OOM/年', label: '起点算力需求增速', tier: 'A' },
  { key: 'gKinf', kind: 'lognormal', median: 0.15, p5: 0.08, p95: 0.25, unit: 'OOM/年', label: '长期算力需求增速', tier: 'C' },
  // v1：取代 tauK（同一位置、同为对数正态，随机数流不变）。基线算力需求增速随 ψ = c_W·P/Y 接近 ψmax 从 g_K0 降到 g_K∞。
  // 依据（二手来源，未逐一核实）：持续多年的投资热潮约占本国 GDP 的 1–3%（美国铁路每十年约 2.5–3%，美国电信 2000 年高峰约 1.2%），
  // 全球能源投资约占世界产出的 2.8%；芯片和服务器寿命 5–6 年，装机存量约为年投资流量的 6 倍 → 约占世界年产出的 4–15%。
  { key: 'psiMax', kind: 'lognormal', median: 0.08, p5: 0.035, p95: 0.18, unit: '占世界年产出的比例', label: '基线下 AI 装机重置价值占世界产出的上限', tier: 'C' },
  { key: 'gEff0', kind: 'lognormal', median: 0.13, p5: 0.08, p95: 0.2, unit: 'OOM/年', label: '每瓦算力进步', tier: 'A' },
  { key: 'effMax', kind: 'normal', mean: 2.5, p5: 1.5, p95: 4, clampLo: 1, clampHi: 6, unit: 'OOM', label: '每瓦算力剩余空间', tier: 'B' },
  { key: 'b0', kind: 'lognormal', median: 25, p5: 15, p95: 45, unit: 'GW/年', label: '起点每年可新增 AI 功率', tier: 'C' },
  { key: 'gB', kind: 'lognormal', median: 1.4, p5: 1.2, p95: 1.7, unit: '×/年', label: '电力建设速度的年增长倍数', tier: 'C' },
  // ---- 部署、机器人与经济
  { key: 'tauDep', kind: 'lognormal', median: 5, p5: 2, p95: 12, unit: '年', label: '部署时滞', tier: 'C' },
  { key: 'Tind', kind: 'lognormal', median: 1.0, p5: 0.25, p95: 3, unit: '年', label: '闭环后工业翻倍时间', tier: 'D' },
  { key: 'Tfloor', kind: 'lognormal', median: 0.15, p5: 0.03, p95: 0.5, unit: '年', label: '工业翻倍时间下限', tier: 'D' },
  { key: 'gRob', kind: 'lognormal', median: 2.2, p5: 1.5, p95: 3.5, unit: '×/年', label: '闭环前机器人产量年增长倍数', tier: 'B' },
  { key: 'prod0', kind: 'lognormal', median: 8e4, p5: 4e4, p95: 2e5, unit: '台/年', label: '起点通用机器人年产量', tier: 'B' },
  { key: 'sigma', kind: 'uniform', min: 0.3, max: 1.0, unit: '—', label: '认知与体力产出的替代弹性', tier: 'C' },
  // ---- 太空
  { key: 'Tsp', kind: 'lognormal', median: 0.5, p5: 0.1, p95: 2, unit: '年', label: '太空工业翻倍时间', tier: 'D' },
  // ---- 情景开关（子参数无论开关是否打开都会抽）
  { key: 'winter', kind: 'bernoulli', prob: 0.25, unit: '开关', label: '投资寒冬（只在 AR 之前生效）', tier: 'C' },
  { key: 'winterStart', kind: 'uniform', min: 2027.5, max: 2031, unit: '年', label: '寒冬开始', tier: 'C' },
  { key: 'winterLen', kind: 'uniform', min: 2, max: 3, unit: '年', label: '寒冬时长', tier: 'C' },
  { key: 'gov', kind: 'bernoulli', prob: 0.15, unit: '开关', label: '临近 AR 时的监管减速', tier: 'C' },
  { key: 'govLen', kind: 'uniform', min: 1, max: 3, unit: '年', label: '监管减速时长', tier: 'C' },
  // ---- 观测口径（v1.4；只用于观测加权，不进推演）
  // Anthropic AL4+ 份额读数的口径映射 λ_AL：logit AL4(t) = logit 0.26 + λ_AL·s_A·(G(t) − G(2026.58))，s_A 是这条线 a_R 的 logit 斜率
  // （forecast/calibrate.ts 的 al4ShareFromG）。λ_AL 是两个 logit 斜率之比：AL4 是按门槛计数的份额（AI 主导的任务占多少人时），斜率应不小于
  // 劳动份额 a_R 的斜率，没有更多证据。对数正态，中位 1.5，90% 区间 0.75–3.0，证据等级 D。从 'priorAR' 子流在 v 之后抽（按表的顺序）。
  { key: 'lamAL', kind: 'lognormal', median: 1.5, p5: 0.75, p95: 3.0, unit: '—', label: 'AL4+ 份额的口径映射 λ_AL（只用于观测）', tier: 'D', stream: 'ar' },
  // ---- 部署（v1.5；放在表尾，已有各项的位置不动，信号面板的潜变量下标不挪）
  // 部署候选 A（审核报告 DEPLOY.md 第 3–5 节，用户 2026-12-08 同意）：认知四类的部署改成 Bass 形
  // dâ/dt = [θ + (1 − θ)·min(1, â/c)]·(c − â)/τ（world.deriveWorld；CATS 的 bass）。θ = p/(p+q)，归一化取 p + q = 1/τ，τ 的含义不变
  // （接近饱和时差距的 e 折时间）；â/c 是潜在采用者里已经采用的比例：能力上升扩大潜在市场 c，但不会让已在用的人自动用上新能力。
  // 依据（照抄经世界模型原理 session 的研究笔记与审核报告 DEPLOY.md；没有再上网核实）：Bass 参数的经验值平均 p ≈ 0.03（0.01–0.03）、
  // q ≈ 0.38（0.3–0.5），样本多为消费耐用品——维基百科 Bass 条目 https://en.wikipedia.org/wiki/Bass_diffusion_model ，引 Mahajan、Muller、
  // Bass 1995（原文没有读，Sultan、Farley、Lehmann 1990 打不开）；中位 0.03/0.41 ≈ 0.07。上沿放宽到 0.25，留给“厂商推着部署、自发采用
  // 比消费品强”的可能。旁证：起点 â/c = done0/can0 ≈ 0.3，与 RPS 上周在工作中用过的 35%–39% 同一量级；使用者比例的 logit 斜率每年 0.3–0.45
  // （RPS 劳动者、BTOS 企业），与 q 同一量级。对数正态，中位 0.07，90% 区间 0.02–0.25，封顶 1（max；θ > 1 没有意义），证据等级 D
  // （Bass 经验参数只读过二手；DEPLOY.md 写 C，任务书定 D）。从第三条派生子流 'priorDep' 抽（stream: 'dep'），其余参数与 v1.4 逐条相同。
  // 体力两类不用它（约束主要是机器人数量，没有证据，先不改）。AGI 之后的部署没有数据：仍按 q·speed 扩散（speed 最多 3 倍），见 LIMITS。
  { key: 'depTheta', kind: 'lognormal', median: 0.07, p5: 0.02, p95: 0.25, max: 1, unit: '—', label: '认知类部署的自发采用占比 θ', tier: 'D', stream: 'dep' },
];

/**
 * 先验的版本（v1.5）。'v1.5'：PRIORS。'v1.4'：PRIORS_V14（v 用 v1.4 的先验，θ 固定 1），推演输出与 v1.4 逐位相同（旧式开关）；
 * AR 门槛的 'horizon'（v1.3.1 旧式）也用这张表，输出与 v1.3.1 逐位相同。原型 sampleParams 的第四个参数、命令行 --model v1.4 同义。
 * v1.6（默认）：先验表同 'v1.5'（PRIORS），另开范式轴（paradigmFor；sampleParams 的 par 传 'derive'）。'v1.5' 退成旧式开关：
 * 不开范式轴，推演输出与 v1.5.1 逐位相同。
 */
export type PriorModel = 'v1.6' | 'v1.5' | 'v1.4';
export const PRIOR_MODELS: readonly PriorModel[] = ['v1.6', 'v1.5', 'v1.4'];

/** 这个先验版本开不开范式轴（v1.6）：只有 'v1.6' 开。 */
export function paradigmFor(model: PriorModel): boolean {
  return model === 'v1.6';
}

/** 旧存档与旧式开关的 θ：1，即 v1.4 的一阶追赶（定义值，不是先验）。 */
export const DEP_THETA_LEGACY = 1;

/** v1.4 的先验表（旧式开关）：v 换回中位 0.95、90% 区间 0.58–1.47；θ 固定 1（不抽，Bass 形退回一阶追赶）。其余各项与 PRIORS 相同。 */
export const PRIORS_V14: readonly PriorSpec[] = PRIORS.map((s): PriorSpec => {
  if (s.key === 'v' && s.kind === 'lognormal') return { ...s, median: 0.95, p5: 0.58, p95: 1.47 };
  if (s.key === 'depTheta') return { key: 'depTheta', kind: 'fixed', value: DEP_THETA_LEGACY, unit: s.unit, label: s.label, tier: s.tier, stream: s.stream };
  return s;
});

/** 某个先验版本的先验表。 */
export function priorsFor(model: PriorModel): readonly PriorSpec[] {
  return model === 'v1.4' ? PRIORS_V14 : PRIORS;
}

/** 按先验抽一个值。 */
function drawPrior(rng: Rng, s: PriorSpec): number | boolean {
  switch (s.kind) {
    case 'asymLog10': {
      const z = gauss(rng);
      return s.median * Math.pow(10, (z < 0 ? s.scaleLo : s.scaleHi) * z);
    }
    case 'normal': return clamp(norm(rng, s.mean, s.p5, s.p95), s.clampLo, s.clampHi);
    case 'lognormal': {
      const x = logn(rng, s.median, s.p5, s.p95);
      return s.max === undefined ? x : Math.min(s.max, x);   // v1.5：θ 封顶（原型 Math.min(1, logn(…))，逐位相同）
    }
    case 'uniform': return s.min + (s.max - s.min) * rng.next();
    case 'switchUniform': return rng.next() < s.prob ? s.min + (s.max - s.min) * rng.next() : s.off;
    case 'bernoulli': return rng.next() < s.prob;
    case 'fixed': return s.value;
  }
}

/**
 * AR 门槛的两种算法（v1.4）：
 * - 'share'（默认，v1.4）：门槛写在研究自动化份额上，(logit 0.997 − logit a_R0)/v。
 * - 'horizon'（v1.3.1 的旧式，只作对照）：log10(H_AR/H0)/κ。打开时推演输出与 v1.3.1 逐位相同。
 */
export type ArThresholdMode = 'share' | 'horizon';

/**
 * AR 门槛，未乘撞墙倍数、未封底（OOM）。'share'：(logit 0.997 − logit a_R0)/v（与分析试算 AR.md 的 gShare 同一写法）；
 * 'horizon'：log10(H_AR/H0)/κ（v1.3.1）。G_AR = max(G_THRESHOLD_FLOOR, 它)·stall。
 */
export function arThresholdRaw(p: Pick<SampledParams, 'aR0' | 'v' | 'H_AR' | 'H0' | 'kappa'>, mode: ArThresholdMode = 'share'): number {
  return mode === 'horizon' ? Math.log10(p.H_AR / p.H0) / p.kappa : (LOGIT_AR_SHARE - Math.log(p.aR0 / (1 - p.aR0))) / p.v;
}

/** 在参数上计算派生量（原地写入）。G_AR 只在 over 没给时重算，与原型相同。 */
function deriveParams(p: WorldParams, over: Partial<WorldParams>, mode: ArThresholdMode): void {
  if (over.G_AR === undefined) p.G_AR = Math.max(G_THRESHOLD_FLOOR, arThresholdRaw(p, mode)) * p.stall;
  p.G_AGI = p.G_AR + p.dAGI;
  p.G_ROB = p.G_AGI + p.dROB;
  p.G_ASI = p.G_AGI + p.dASI;
  p.rhoHist = p.aL * G_L_HIST + p.aX * G_X_HIST;
  p.r = (p.gS0 * LN10) / p.rhoHist;
  p.explosive = p.r * p.aL;
}

/** v1.3：stream 为 'aux' 的先验所用子流的名字（deriveStreamSeed 的第二个参数；与原型 AUX_PRIOR_STREAM_ID 相同）。 */
export const AUX_PRIOR_STREAM_ID = 'priorAux';
/** v1.4：stream 为 'ar' 的先验（v、λ_AL）所用子流的名字（与原型 AR_PRIOR_STREAM_ID、分析试算 lib_ar.mjs 的 drawNew 相同）。 */
export const AR_PRIOR_STREAM_ID = 'priorAR';

/**
 * stream 为 'aux' 的先验所用的子流（v1.3）：种子 = deriveStreamSeed(rng 现在的状态, AUX_PRIOR_STREAM_ID)。只读 rng.state，不推进 rng，
 * 所以主发生器的随机数流与没有这些先验时相同。与原型 auxRng 同一办法（原型读 mulberry32 闭包的 state()）。
 */
export function auxPriorRng(rng: Rng): Rng {
  return createRng(deriveStreamSeed(rng.state, AUX_PRIOR_STREAM_ID));
}

/** stream 为 'ar' 的先验所用的子流（v1.4）：种子 = deriveStreamSeed(rng 现在的状态, AR_PRIOR_STREAM_ID)。同 auxPriorRng，只读不推进。 */
export function arPriorRng(rng: Rng): Rng {
  return createRng(deriveStreamSeed(rng.state, AR_PRIOR_STREAM_ID));
}

/** v1.5：stream 为 'dep' 的先验（θ）所用子流的名字（与原型 DEP_PRIOR_STREAM_ID、实验副本的 variant.theta 相同）。 */
export const DEP_PRIOR_STREAM_ID = 'priorDep';

/** stream 为 'dep' 的先验所用的子流（v1.5）：种子 = deriveStreamSeed(rng 现在的状态, DEP_PRIOR_STREAM_ID)。同 auxPriorRng，只读不推进。 */
export function depPriorRng(rng: Rng): Rng {
  return createRng(deriveStreamSeed(rng.state, DEP_PRIOR_STREAM_ID));
}

// ============================================================================
// v1.6 范式轴（sync/drafts/pre-ar-acceleration.md，用户 2026-12-18 采纳方案一）
// ============================================================================

// AR 之前的第三个进步来源：范式跃迁 Π(t)。泊松到达（速率 λ/年），每次到达 i 在 [tᵢ, tᵢ+Tᵢ] 上线性加 Aᵢ 个 OOM（恒速，结束即停）。
// 同时修正 κ 的标定口径：G ← c·(G_CS + Π)，G_CS = (lnC + lnS)/ln10（world.deriveWorld）。κ、v、各门槛、各间距的数值都不动。
// 2027 起点带一个进行中的追赶（剩余速率 R、剩余时长 T_init；起点数据）；2019 回测起点没有（WorldStart.paradigmInit）。
// AR 之后到达照旧（日历 λ，用户定），不截断。Π 是独立的轴，不占 Smax 的额度。
export const PARADIGM_LAMBDA = 0.3;             // 到达率 /年，等级 D（2019–26 的 8 年里 2–3 次轴级跃迁）
// A：每次总增益，对数正态 中位 1.0 OOM，90% 0.3–2.0，等级 C（推理范式等效算力增益约 10 倍，范围 1–100 倍）
// T：追赶时长，对数正态 中位 1.5 年，90% 0.7–3.0，等级 C（RL 算力约 1.5–2 年与前沿汇合）
// R：起点进行中追赶的剩余速率，对数正态 中位 0.7 OOM/年，90% 0.25–1.6（起点数据：2026 年底读数 105–116 天对无跃迁中位的差额）
// T_init：剩余时长，对数正态 中位 1.0 年，90% 0.4–2.5，等级 D
// E[A]：两段对数正态的均值 = med·(e^{σlo²/2}Φ(−σlo) + e^{σhi²/2}Φ(σhi))，σlo = ln(med/p5)/z95，σhi = ln(p95/med)/z95，
// z95 = 1.6448536269514722。写成字面量保证 src 与原型逐位相同；单测对照解析式。
export const PARADIGM_E_A = 1.0282499751308722;
// base：κ 标定所隐含的 G_CS 年增速 = （METR 2019 年以来翻倍 196 天折成的视界增速）÷ κ 先验中位 0.75。
// 196 天是起点数据（start2027.ts 的 metrDoublingSince2019），κ 中位与先验表同一个数。
export const PARADIGM_BASE_G = (365.25 / START.world.metrDoublingSince2019.value) * Math.log10(2) / KAPPA_PRIOR_MEAN;  // ≈ 0.748 OOM/年
// 口径修正：κ 的先验按"视界增速 ÷ (算力+渐进算法)增速"标定，分母漏了范式项，不乘 c 会重复计数。
export const PARADIGM_C = PARADIGM_BASE_G / (PARADIGM_BASE_G + PARADIGM_LAMBDA * PARADIGM_E_A);  // ≈ 0.708
export const PAR_SPAN = 200;                    // 抽到达的时间跨度（年），盖过 2019/2027 起点到 T_END
/**
 * 范式轴四个对数正态先验的分位映射用的 z95（标准正态 95% 分位的精确值）。与 PARADIGM_E_A 的解析式同一个数，
 * 所以抽样分布的均值就是 PARADIGM_E_A（表里其他先验沿用 rng.ts 的 Z95 = 1.645，不动）。
 */
export const PARADIGM_Z95 = 1.6448536269514722;

/**
 * 范式轴的对数正态先验：与 PriorLogNormal 同形（中位、p5、p95），但按两段对数正态抽（drawParadigm）：下半段 σ = ln(中位/p5)/z95，
 * 上半段 σ = ln(p95/中位)/z95，所以 p5、p95 恰好是写下的 90% 区间，均值就是 PARADIGM_E_A 那个解析式。
 * 表里的 PriorLogNormal（drawPrior 的 logn）按 p95/p5 之比取一个 σ、两边对称，A 的 0.3–2.0 那样抽出来是 0.39–2.58、均值约 1.18，
 * 与 E[A] 的解析式对不上，所以范式轴单用两段式。
 */
export interface ParadigmPrior {
  key: 'parA' | 'parT' | 'parR' | 'parTinit';
  kind: 'lognormal';
  median: number; p5: number; p95: number;
  unit: string; label: string; tier: EvidenceTier;
}
export const PARADIGM_A_PRIOR: ParadigmPrior = { key: 'parA', kind: 'lognormal', median: 1.0, p5: 0.3, p95: 2.0, unit: 'OOM', label: '每次范式跃迁的总增益 A', tier: 'C' };
export const PARADIGM_T_PRIOR: ParadigmPrior = { key: 'parT', kind: 'lognormal', median: 1.5, p5: 0.7, p95: 3.0, unit: '年', label: '范式跃迁的追赶时长 T', tier: 'C' };
// R、T_init 是起点数据（硬规则 1），数值与来源在 start2027.ts 的 paradigmCatchupRate / paradigmCatchupYears，这里只引用。
export const PARADIGM_R_PRIOR: ParadigmPrior = {
  key: 'parR', kind: 'lognormal', median: START.world.paradigmCatchupRate.value,
  p5: START.world.paradigmCatchupRate.range[0], p95: START.world.paradigmCatchupRate.range[1],
  unit: 'OOM/年', label: '起点进行中追赶的剩余速率 R', tier: 'B',
};
export const PARADIGM_TINIT_PRIOR: ParadigmPrior = {
  key: 'parTinit', kind: 'lognormal', median: START.world.paradigmCatchupYears.value,
  p5: START.world.paradigmCatchupYears.range[0], p95: START.world.paradigmCatchupYears.range[1],
  unit: '年', label: '起点进行中追赶的剩余时长 T_init', tier: 'D',
};

/** 按两段对数正态抽一个范式轴参数（见 ParadigmPrior）。消耗 1 个 gauss（2 个均匀数），与原型 logn2 逐位相同。 */
export function drawParadigm(rng: Rng, s: ParadigmPrior): number {
  const z = gauss(rng);
  return s.median * Math.exp(((z < 0 ? Math.log(s.median / s.p5) : Math.log(s.p95 / s.median)) / PARADIGM_Z95) * z);
}

/** v1.6：范式轴所用子流的名字（与原型 PAR_PRIOR_STREAM_ID 相同）。 */
export const PAR_PRIOR_STREAM_ID = 'priorPar';

/** 范式轴所用的子流（v1.6）：种子 = deriveStreamSeed(rng 现在的状态, PAR_PRIOR_STREAM_ID)。同 auxPriorRng，只读不推进。 */
export function parPriorRng(rng: Rng): Rng {
  return createRng(deriveStreamSeed(rng.state, PAR_PRIOR_STREAM_ID));
}

/**
 * 从范式子流抽这条世界线的范式轴（v1.6），写进 p；over 里已给的键不覆盖（抽样照常发生，随机数流不变）。顺序与原型相同：
 * R、T_init，然后到达循环（间隔 −ln u/λ，到 PAR_SPAN 为止；每次到达再抽 A、T）。
 */
function sampleParadigm(p: WorldParams, over: Partial<WorldParams>, par: Rng): void {
  const R = drawParadigm(par, PARADIGM_R_PRIOR);
  const Tinit = drawParadigm(par, PARADIGM_TINIT_PRIOR);
  const sched: number[] = [];
  let t = 0;
  for (;;) {
    const u = par.next();
    t += -Math.log(Math.max(u, 1e-12)) / PARADIGM_LAMBDA;
    if (t >= PAR_SPAN) break;
    const A = drawParadigm(par, PARADIGM_A_PRIOR);
    const T = drawParadigm(par, PARADIGM_T_PRIOR);
    sched.push(t, A, T);
  }
  if (over.parC === undefined) p.parC = PARADIGM_C;
  if (over.parInitA === undefined) p.parInitA = R * Tinit;
  if (over.parInitT === undefined) p.parInitT = Tinit;
  if (over.parSched === undefined) p.parSched = sched;
}

/**
 * 抽一组世界线参数。随机数消耗顺序与原型完全相同；`over` 覆盖抽样值（抽样照常发生，保证随机数流不变），
 * 再计算派生量。`priors` 换一张先验表（“我的信念”、回测的 2019 先验）；表里各项的顺序和种类决定随机数的消耗，
 * 所以改动的表要保持与 PRIORS 相同的键和顺序。默认值下与原型逐位相同。
 * stream 为 'aux' 的先验（v1.3 的 σ_R）从 `aux` 抽、为 'ar' 的（v1.4 的 v、λ_AL）从 `ar` 抽：默认都是进来时由 rng 的状态派生的子流
 * （auxPriorRng、arPriorRng），不推进 rng，其余参数与上一版逐条相同。2019 回测换先验表时也一样：子流种子取 2019 抽样之前的状态，
 * 所以 v 与 2027 起点同一个先验、同一个抽法。信号面板按潜变量重放随机数时把同一个重放发生器同时传给 rng、aux、ar 和 dep，
 * 表里的全部先验就按表的顺序消耗它。
 * arMode（v1.4）：'horizon' 时 G_AR 用 v1.3.1 的旧式（只作对照），见 ArThresholdMode。
 * dep（v1.5）：stream 为 'dep' 的先验（θ）从它抽，默认 depPriorRng(rng)，同上只读不推进 rng。放在 arMode 之后，已有的调用不用改。
 * 旧式开关：priors 传 PRIORS_V14（priorsFor('v1.4')）时输出与 v1.4 逐位相同。
 * par（v1.6）：范式轴。缺省（undefined / null）= 不抽范式轴，参数里不出现 parC 等键（v1.5.1 的行为；游戏、信号面板、所有旧调用都这样）。
 * 'derive'：在入口（表抽样之前）取 parPriorRng(rng)，同上只读不推进 rng；传一个 Rng 则用它（重放用）。范式轴在表循环和派生量之后抽
 * （sampleParadigm），其余参数与不开时逐条相同。
 */
export function sampleParams(
  rng: Rng, over: Partial<WorldParams> = {}, priors?: readonly PriorSpec[], aux: Rng = auxPriorRng(rng), ar: Rng = arPriorRng(rng),
  arMode: ArThresholdMode = 'share', dep: Rng = depPriorRng(rng), par?: Rng | 'derive' | null,
): WorldParams {
  const parRng = par === 'derive' ? parPriorRng(rng) : (par ?? null);
  // priors 不给时按 arMode 取：'share' 用 PRIORS；'horizon'（v1.3.1 旧式）用 PRIORS_V14（θ = 1），与原型 sampleParams 的默认 model 相同。
  const table = priors ?? (arMode === 'horizon' ? PRIORS_V14 : PRIORS);
  const raw: Record<string, number | boolean> = {};
  for (let i = 0; i < table.length; i++) {
    const s = table[i];
    raw[s.key] = drawPrior(s.stream === 'aux' ? aux : s.stream === 'ar' ? ar : s.stream === 'dep' ? dep : rng, s);
  }
  Object.assign(raw, over);
  const p = raw as unknown as WorldParams;
  deriveParams(p, over, arMode);
  if (parRng !== null) sampleParadigm(p, over, parRng);
  return p;
}

/**
 * 先验中位数组成的参考世界线（原型 MEDIAN），--trace 用。寒冬/监管的子参数仍按抽样。v1.4 加 v、λ_AL 的中位。
 * v1.5：v 1.2（新先验的中位）、θ 0.07。
 */
export const MEDIAN: Readonly<Partial<SampledParams>> = {
  H0: 60, kappa: 0.75, H_AR: 20000, v: 1.2, stall: 1, dAGI: 0.5, dROB: 1.0, gS0: 0.5, aL: 0.4, aX: 0.35, sigR: 0.8, aR0: 0.70, nu: 1000, Smax: 10,
  gK0: 0.40, gKinf: 0.15, psiMax: 0.08, gEff0: 0.13, effMax: 2.5, b0: 25, gB: 1.4,
  tauDep: 5, Tind: 1.0, Tfloor: 0.15, gRob: 2.2, prod0: 8e4, sigma: 0.65, Tsp: 0.5, winter: false, gov: false, lamAL: 1.5, depTheta: 0.07,
};
/** 旧式开关 'v1.4'（及 AR 门槛 'horizon'）的参考世界线：v1.4 的中位（v 0.95、θ = 1；原型 MEDIAN_V14）。 */
export const MEDIAN_V14: Readonly<Partial<SampledParams>> = { ...MEDIAN, v: 0.95, depTheta: DEP_THETA_LEGACY };
/**
 * v1.6 的参考世界线：MEDIAN 加范式轴（约定：没有泊松到达，起点追赶取中位 R = 0.7 OOM/年、T_init = 1.0 年）。
 * MEDIAN 本身不动（游戏侧 policy、markets、research 用它，不开范式轴）。
 */
export const MEDIAN_V16: Readonly<Partial<WorldParams>> = {
  ...MEDIAN, parC: PARADIGM_C, parInitA: PARADIGM_R_PRIOR.median * PARADIGM_TINIT_PRIOR.median, parInitT: PARADIGM_TINIT_PRIOR.median, parSched: [],
};
/** 某个先验版本的参考世界线。'v1.6' 带范式轴（MEDIAN_V16）；旧式开关 'v1.5'、'v1.4'（及 'horizon'）不带。 */
export function medianFor(model: PriorModel): Readonly<Partial<WorldParams>> {
  return model === 'v1.4' ? MEDIAN_V14 : model === 'v1.6' ? MEDIAN_V16 : MEDIAN;
}

/**
 * 存档兼容（v1.4）：v1.4 之前抽的世界线参数里没有 v、λ_AL。给它们补上，不动别的键（尤其不动存档里已有的 G_AR 等派生门槛，世界线不跳变）：
 * - v：由存档里的 G_AR 反推，使 max(G_THRESHOLD_FLOOR, (logit 0.997 − logit a_R0)/v)·stall 重新等于 G_AR：
 *   v = (logit 0.997 − logit a_R0)/(G_AR/stall)；G_AR/stall 落在下限上（封底）时取恰好封底的 v = (logit 0.997 − logit a_R0)/G_THRESHOLD_FLOOR
 *   （任何更大的 v 也封底；取边界值让 v 尽量接近原来那条线的隐含斜率）。G_AR、a_R0 或 stall 不可用时退回先验中位。
 * - λ_AL：先验中位（游戏不读它，只为不出 NaN）。
 * 已有 v、λ_AL 的原样返回同一个对象；补了的返回新对象。
 */
export function patchWorldParamsV14<T extends Record<string, unknown>>(params: T): T {
  const hasV = typeof params.v === 'number' && Number.isFinite(params.v);
  const hasLam = typeof params.lamAL === 'number' && Number.isFinite(params.lamAL);
  if (hasV && hasLam) return params;
  const out: Record<string, unknown> = { ...params };
  if (!hasV) out.v = vFromStoredThreshold(params.G_AR, params.aR0, params.stall);
  if (!hasLam) out.lamAL = priorMedianOf('lamAL');
  return out as T;
}

/** patchWorldParamsV14 的 v：由存档的 G_AR、a_R0、stall 反推（见上）。 */
export function vFromStoredThreshold(gAR: unknown, aR0: unknown, stall: unknown): number {
  const g = Number(gAR), a = Number(aR0), s = Number(stall);
  if (!(Number.isFinite(g) && g > 0 && a > 0 && a < 1 && Number.isFinite(s) && s > 0)) return priorMedianOf('v');
  const d = LOGIT_AR_SHARE - Math.log(a / (1 - a));
  const raw = g / s;
  // 封底时分母取略小于下限的值（相对 1e-12），保证重算的门槛严格低于下限、max 之后恰好是下限（d / (d / F) 不一定逐位等于 F）。
  return d / (raw > G_THRESHOLD_FLOOR ? raw : G_THRESHOLD_FLOOR * (1 - FLOOR_PATCH_NUDGE));
}

/**
 * 存档兼容（v1.5）：v1.5 之前抽的世界线参数里没有 θ（depTheta）。补 θ = 1（Bass 形退回 v1.4 的一阶追赶），这局的世界线不跳变；
 * v 照旧（已经抽过，不换成新先验）。不动别的键。已有有限 θ 的原样返回同一个对象；补了的返回新对象。
 */
export function patchWorldParamsV15<T extends Record<string, unknown>>(params: T): T {
  if (typeof params.depTheta === 'number' && Number.isFinite(params.depTheta)) return params;
  return { ...params, depTheta: DEP_THETA_LEGACY } as T;
}

/** vFromStoredThreshold 封底时的相对缩量（数值技巧，不是模型参数）。 */
const FLOOR_PATCH_NUDGE = 1e-12;

/**
 * 对数正态先验的中位（只给 v1.4 的存档补丁 patchWorldParamsV14 用）。查 PRIORS_V14：v1.4 补丁照 v1.4 的口径，
 * v1.5 把 v 的中位从 0.95 改成 1.2 之后，旧存档补出来的 v（G_AR 不可用时的退路）仍是 0.95，与 v1.4 的代码读同一个存档逐位相同。
 */
function priorMedianOf(key: 'v' | 'lamAL'): number {
  const s = PRIORS_V14.find((x) => x.key === key);
  if (!s || s.kind !== 'lognormal') throw new Error(`priors: ${key} 不是对数正态先验`);
  return s.median;
}

// ============================================================================
// 六类工作（v1：工资份额按劳动统计重新校准，其余为 v0 设定值）
// ============================================================================

export interface TaskCategory {
  key: string;
  /** 简短中文名。 */
  label: string;
  /** 工资份额。 */
  w: number;
  /** 能力门槛偏移，OOM：认知类相对 G_AGI，体力类相对 G_ROB。 */
  off: number;
  /** 部署时滞倍数（乘 tauDep）。 */
  lag: number;
  /** 是否体力类（受机器人覆盖率约束）。 */
  phys: boolean;
  /** v1.5：部署走 Bass 形（θ 取这条世界线的 depTheta）；否则 θ 恒为 1（v1.4 的一阶追赶）。认知四类为真，体力两类为假。 */
  bass: boolean;
  /** 起点 AI 已经能做的任务份额。 */
  can0: number;
  /** 起点已经在用的份额。 */
  done0: number;
}

// 工资份额 w（v1 重新校准）：美国各 SOC 大类的工资总额（BLS OEWS 2025 年 5 月，https://www.bls.gov/news.release/ocwage.t01.htm）
// 按判断拆到六类；高收入国家约占世界劳动收入的 67%（ILO 劳动收入份额 × 世界银行 GDP，2024），其余国家按 ILO 2025 分职业、分收入组的就业
// 向体力类加权。需要身体在场的护理、餐饮、照护算体力类（与 WORLD_MODEL.md 把护理列入非结构化体力一致）。拆分比例是判断，各份额的合理范围约 ±0.04。
export const CATS: readonly TaskCategory[] = [
  { key: 'remoteRoutine', label: '远程常规认知', w: 0.14, off: -1.0, lag: 0.7, phys: false, bass: true, can0: 0.20, done0: 0.06 },
  { key: 'remoteLongHorizon', label: '远程长程认知', w: 0.17, off: 0.0, lag: 1.0, phys: false, bass: true, can0: 0.06, done0: 0.02 },
  { key: 'inPersonRelational', label: '现场与关系型', w: 0.20, off: 0.3, lag: 2.0, phys: false, bass: true, can0: 0.03, done0: 0.01 },
  { key: 'licensedAccountable', label: '持证问责型', w: 0.09, off: 0.0, lag: 3.0, phys: false, bass: true, can0: 0.04, done0: 0.01 },
  { key: 'physStructured', label: '结构化体力', w: 0.18, off: -1.0, lag: 1.0, phys: true, bass: false, can0: 0.04, done0: 0.02 },
  { key: 'physUnstructured', label: '非结构化体力', w: 0.22, off: 0.0, lag: 1.5, phys: true, bass: false, can0: 0.01, done0: 0.005 },
];
export const N_CATS = 6;

/**
 * 起点的认知工作已替代份额：认知类 done0 按工资份额 w 加权（v1 约 2.45%，v0 的权重下是 2.9%）。
 * 要用这个数的地方（回测的 2027 年初实际值、收入代理）都从这里推，不写字面量。
 */
export function startCogShare(): number {
  let a = 0, w = 0;
  for (let j = 0; j < N_CATS; j++) if (!CATS[j].phys) { a += CATS[j].w * CATS[j].done0; w += CATS[j].w; }
  return a / w;
}

// ============================================================================
// 模型结构常数 —— 方程本身的系数，不是先验，也不是起点观测。改它们就是改模型。
// ============================================================================

export const LN10 = Math.log(10);
export const LN2 = Math.log(2);

/** 所有能力门槛（G_AR、各类工作的 G_j）的下限，OOM。 */
export const G_THRESHOLD_FLOOR = 0.3;

// ---- 研发自动化
/** 到 AR 时研究任务的自动化份额 a_R(G_AR)。1/(1−0.997) ≈ 333。 */
export const AR_SHARE_AT_AR = 0.997;
/**
 * logit(AR_SHARE_AT_AR) = logit(0.997)（v1.4：AR 门槛 arThresholdRaw 的分子用它）。写法与 world.ts 的 LOGIT_A1 = logit(0.997)
 * （Math.log(p/(1−p))）相同，逐位相等（priors.ts 不能引 world.ts，循环依赖）。
 */
export const LOGIT_AR_SHARE = Math.log(AR_SHARE_AT_AR / (1 - AR_SHARE_AT_AR));
/** 越过 AR 后 Amdahl 放大倍数的起点（≈ 1/(1−0.997)）。 */
export const AMDAHL_AT_AR = 333;
/** 越过 AR 后 Amdahl 放大倍数每 OOM 的量级增长（瓶颈消失）。 */
export const AMDAHL_POST_AR_EXP = 3;
/** 人类研究人力起点增速，nat/年；按半衰期衰减。 */
export const LH_GROWTH0 = 0.2;
/** 人类研究人力增速的半衰期，年。 */
export const LH_GROWTH_HALFLIFE = 5;
/**
 * 研究投入的 CES（v1.3）：|ρ_R| = |(σ_R − 1)/σ_R| 小于它时按柯布-道格拉斯算（v1.2 的原式，逐位不变）。两式之差约 ρ_R × 投入对数的
 * 方差 / 2，CES 式的舍入误差约 1e-16 / ρ_R，两者在 1e-9 附近相当（都约 1e-7）。与原型 RESEARCH_CES_RHO_EPS 相同。
 */
export const RESEARCH_CES_RHO_EPS = 1e-9;

// ---- 监管减速
/** G 距 AR 还差这么多 OOM 时开始监管减速。 */
export const GOV_TRIGGER_OOM = 0.5;
/** 监管期间研发和算力增速的倍数。 */
export const GOV_SLOW = 0.5;

// ---- 六类工作
/** 到门槛 G_j 时 AI 能做的份额 95%：logit(0.95)，按原型写成 log(0.95/0.05)（不等于 logit(0.95) 的末位）。 */
export const LOGIT95 = Math.log(0.95 / 0.05);
/** 已实现份额上限。 */
export const AHAT_MAX = 0.98;
/** 体力类可替代份额的覆盖率下限。 */
export const PHYS_COVER_FLOOR = 0.02;
/** 一台全天候机器人顶几个工人。 */
export const WORKERS_PER_ROBOT = 2.5;
/** 全球体力劳动者人数。 */
export const MANUAL_WORKERS = 2.2e9;
/** AGI 之后部署加速：speed = 1 + EXTRA·σ(SLOPE·(G − G_AGI))，最多 3 倍。 */
export const DEPLOY_SPEEDUP_EXTRA = 2;
export const DEPLOY_SPEEDUP_SLOPE = 2;

// ---- 机器人与工业
/** 机器人能力曲线 σ(SLOPE·(G − G_门槛 + LEAD))。 */
export const ROB_CAP_SLOPE = 2.0;
export const ROB_CAP_LEAD = 1.5;
/** 结构化体力的门槛比 G_ROB 低多少 OOM。 */
export const ROB_STRUCT_OFFSET = 1.0;
/** 非结构化能力超过这个值（且已到 AGI）即工业闭环。 */
export const CLOSURE_CAP = 0.9;
/** 越过 ROB 后每 OOM 把工业翻倍时间压短的系数：T_ind / (1 + 0.5·ΔG)。 */
export const TIND_SPEEDUP_PER_OOM = 0.5;
/** 闭环前机器人需求打折：clamp(4·capStruct, 0.25, 1)。 */
export const ROB_DEMAND_SCALE = 4;
export const ROB_DEMAND_MIN = 0.25;
export const ROB_DEMAND_MAX = 1;
/** 机器人存量饱和点，台。 */
export const ROB_SATURATION = 4e9;
/** 寒冬中机器人产量增速的倍数。 */
export const WINTER_ROBOT_FACTOR = 0.3;
/** 机器人寿命，年（存量每年报废 1/10）。 */
export const ROBOT_LIFETIME = 10;
/** 起点机器人存量 = 1.5 × 起点年产量。 */
export const ROBOT_STOCK0_PER_PROD = 1.5;

// ---- 算力与电力
/** 寒冬中算力需求增速 = gKinf × 0.5。 */
export const WINTER_COMPUTE_FACTOR = 0.5;
/** 认知自动化对算力需求增速的加成，OOM/年（AI 收入与 AI 设计的芯片）。 */
export const COG_COMPUTE_BOOST = 0.3;
/** 晶圆厂扩产的上限，OOM/年。 */
export const FAB_CAP_OOM = 0.6;
/** 工业闭环前机器人建厂对算力和电力建设的贡献系数 φ。 */
export const IND_PRECLOSURE_FACTOR = 0.3;

// ---- 世界产出
/** 没有 AI 时的世界产出增速，nat/年；也是平滑增速的初值。 */
export const GWP_BASE_GROWTH = 0.03;
/** ASI 之后经济调整加速：τ_Y = tauDep / (1 + EXTRA·σ(SLOPE·(G − G_ASI)))。 */
export const ABSORB_SPEEDUP_EXTRA = 2;
export const ABSORB_SPEEDUP_SLOPE = 2;

// ---- 太空
/** ASI 且体力过半之后再过几年太空扩张启动。 */
export const SPACE_DELAY = 3;
/** 太空工业种子功率，W。 */
export const SPACE_SEED_W = 1e9;
/** K = 1、K = 2 的功率，W。 */
export const K1_W = 1e16;
export const K2_W = 1e26;

// ---- 里程碑门槛
/** 份额类里程碑（C0–C5、ROUTINE50、COG50、PHYS50）的门槛。 */
export const MS_HALF = 0.5;
export const MS_COG90 = 0.9;
/** 平滑后世界产出增速门槛，nat/年。 */
export const MS_GWP10 = 0.1;
export const MS_GWP30 = 0.3;
/** 机器人存量门槛，台。 */
export const MS_ROBOT1B = 1e9;
/** AI 用电门槛，GW。 */
export const MS_P1TW_GW = 1000;
