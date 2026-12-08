// research.ts — 玩家 Grok 相对前沿的位置（M2）。科技树在 tech.ts（M3），研究线的钱仍由本模块统一花。
//
// 【所有权】切片 state.grok。读：compute.metrics.trainFlops、world.reading.softwareOOM（扩散的目标）、markets.snapshot（前沿读数；
// m_full 的上限也按快照里的前沿 G 算；研发自动化公开那天的快照 G 记成锚点 grok.arAnchorG）、events.announced（研发自动化公开了没有）、
// world.steps（日历上的周数）、
// oversight（只读：“自动研究”的自主程度与限速，见下面的 m_eff）、events.regulatorySlowdownFactor（监管减速）。
// 不读 world.params：玩家研究用的参数是公开参数 publicResearchParams()（见下面的【信息边界】）。随机流：'grokBonus'（再训一轮的额外收获）。
//
// 【公式】（PLAN「玩家的 Grok 与前沿」，与世界模型同一条能力公式，算力和软件效率换成玩家自己的）
//   G_p = G_p0 + log10(C̄_p / C_p0) + ln S_p / ln10
//   d ln S_p / dt = r · sat · d ln Q_p / dt + λ · max(0, ln S − ln S_p^abs)
// - G 与世界层同一量纲：相对 2027 年初前沿的有效算力量级。起点 G_p0 = 起点前沿 G − START.spacex.grokGapToFrontier。
// - 开局差距的拆分：GROK_GAP_SOFTWARE_SHARE 那部分（gS0 个量级）算在软件效率上，其余（gC0 个量级）算在训练算力的规模上。
// - 训练算力项：C̄_p 是训练算力（compute.metrics.trainFlops）按 GROK_TRAIN_SMOOTH_DAYS 平滑后的值（能力反映一轮训练累积的
//   算力），C_p0 = 开局训练算力（calibrateGrokBaseline 写入）。G_p 里这一项是玩家自己相对开局的增长；前沿同期的算力增长是
//   world.reading.hardwareOOM（= lnC / ln10，同样相对 2027 年初），所以差距里的算力部分是
//     computeGap = log10(C̄_p / C_p0) − hardwareOOM − gC0
//   玩家训练算力与前沿同比例增长时它不变；多投训练算力时差距缩小；训练算力翻十倍，G_p 正好多 1 个量级。
// - 软件效率项：ln S_p 相对玩家自己的起点（0）；换成与前沿同一基准的绝对值 ln S_p^abs = ln S_p − gS0 · ln10，前沿是
//   ln S = world.reading.softwareOOM · ln10。差距里的软件部分 softwareGap = ln S_p^abs / ln10 − softwareOOM。
//   · 扩散：λ = DIFFUSION_LAMBDA，只在落后时起作用（领先时别人不会把你拉回去）。
//   · 自己的研究，形式与世界层相同：世界层是 lnR = ln ρ_hist + α_L · lnL + α_X · lnC (+ ln 0.5，监管减速期)，d lnQ = R / Q · dt，
//     ln S = S_max ln10 · (1 − e^(−r lnQ / (S_max ln10)))，即 d lnS / d lnQ = r · (1 − lnS / (S_max ln10))。玩家：
//       lnL_p = ln(实际研究支出 / 起点研究支出) + ln m_eff            （研究人力 ∝ 研究支出；m_eff 是 AI 对研究的助力，见下）
//       lnX_p = ln(C̄_p / C_p0)                                   （实验算力 = 训练算力，相对开局）
//       lnR_p = ln ρ_hist + α_L · lnL_p + α_X · lnX_p + ln f_reg,   d lnQ_p = R_p / Q_p · dt
//     （v1.3：前三项换成世界层同一个函数 world.researchRateLn——在 2027 年初归一的 CES，替代弹性取公开参数的 σ_R；σ_R = 1 时就是上式。）
//       d lnS_p = r · max(0, 1 − ln S_p^abs / (S_max ln10)) · d lnQ_p
//     （玩家这一侧的 ρ_hist、α_L、α_X、r、S_max 都取公开参数 publicResearchParams()，不是这条世界线的；见【信息边界】。）
//     f_reg = events.regulatorySlowdownFactor(s)：监管减速期内 < 1（PLAN「事件与风险」：研发速度减半，对应世界层给前沿的减速），
//     其余时间 1，这时加 0（与 world.ts 的 LN_GOV_SLOW 同样的写法，不在减速期时逐位不变）。
//     积分用精确解，不用显式欧拉（快速起飞的世界线上 R/Q 一天能到 10⁵，欧拉会把 lnS 冲过上限十几万个量级）：
//       lnQ_p ← lnQ_p + ln(1 + R_p/Q_p · dt)                         （Q ← Q + R·dt）
//       余量 h = S_max ln10 − ln S_p^abs；ln S_p ← ln S_p + h · (1 − e^(−r · ΔlnQ_p / (S_max ln10)))   （世界层闭式的增量形式）
//     所以 ln S_p^abs 不会超过 S_max ln10；扩散同样用精确的松弛 lag · (1 − e^(−λ dt))。
//     m_full = playerResearchMultiplier(s, G_p)：世界层同一条式子 world.researchLaborMultiplier(公开参数, G', lnL_h 的公开代理)
//     （研究自动化之前是 1 / (1 − a_R)，之后受 Amdahl 上限和 AI 研究员供给限制），按玩家自己的 G_p 取值：研发自动化在日志里公开之前
//     G' = min(G_p, 公开的 G_AR)（不越过研发自动化那一点，m_full ≤ AMDAHL_AT_AR），公开之后 G' = G_p、G_AR 换成锚点 grok.arAnchorG
//     （公开那天季度快照的前沿 G），并且不低于公开之前那套的值（见【信息边界】）。不在前沿时（isFrontier 为假）
//     再不超过同一条式子在季度快照的前沿能力 markets.snapshot.G 上的值（同样的公开参数、代理与夹取）——即 AI 给玩家的助力不超过
//     前沿当前的（公开估计）；不在前沿时 G_p ≤ 快照里前沿自己的 G ≤ 快照 G，所以它只兜住换季、发布当天的几天错位（抽样线 20 个
//     种子 12 万多天里咬住 2 天），在前沿时前沿就是自己，不封顶。这是 Grok 能给的全部助力（监督面板叫它“研发放大倍数”）。
//     m_eff = effectiveResearchMultiplier(s)：玩家研究实际用到的那部分（PLAN「监督容量」「科技树」：越过研发自动化以后的提速
//     是“自动研究”的效果，限速收回它）。设 m_AR = priors.AMDAHL_AT_AR ≈ 333（研发自动化那一点的倍数）：
//       m_assist = min(m_full, m_AR)                    研发自动化之前 AI 给研究员打下手，不用委托就有
//       没委托“自动研究”：m_eff = m_assist
//       委托了，自主程度 a、限速 t：m_eff = m_assist × (m_full / m_assist)^(AUTORESEARCH_SHARE_BY_AUTONOMY[a] × t)
//     即按量级插值：越过研发自动化以后超出的那部分提速，委托才拿得到，自主程度越高拿得越多，限速按比例收回。
//     m_full ≤ m_AR（研发自动化之前）时原样返回 m_full，不做任何浮点运算：委托与否、限速多少，研究都与 M3 之前逐位相同。
//     tech.techResearchSpeed（科技树）用同一个 m_eff；监督占用（oversight.autoResearchLoadFactor）用限速之前的同一条式子。
//     研究支出：每天 trySpend(spacex, researchUsdPerYear / 364, 'research')，钱不够就按实际花到的算。起点研究支出
//     GROK_RESEARCH_USD_PER_YEAR_START（设定值）；玩家用 setResearchSpend 改（M3）。研究支出为 0 时没有自己的研究，只剩扩散。
//     M3：tech.ts 把同一笔 researchFundedPerYear 折算成科技树的研发人力（同一批人，不拆分）。
//     扩散速度乘 techEffect(s, 'grokDiffusion')（科技，默认 1）。扩散不受监管减速和限速影响（公开论文和人才流动照常）。
// - 已发布与训练中：G 是训练中的能力（每天更新，tick 每周把它传给世界层）；Grel 是已发布版本的能力，服务定价（compute）读它。
//   模型发布决策（events 按 MODEL_RELEASE_INTERVAL_DAYS 排程）：现在发布 → Grel = G；再训一轮 → GROK_EXTRA_TRAIN_DAYS 天后
//   自动发布，额外多走一步软件效率（GROK_EXTRA_TRAIN_BONUS_OOM 区间里均匀抽，'grokBonus' 流），期间服务按旧版本定价。
// - 反超：G 超过前沿（世界层自己的 hardwareOOM + softwareOOM，不含玩家的贡献；M4-M 起读季度市场快照，与界面上的差距同一个数）
//   时 isFrontier = true，第一次记 overtakeDay，每次进出前沿都记日志。
// - 【信息边界】（M4-M，调度方 R-21）面向玩家的前沿读数——差距 gapOOM、拆分 computeGapOOM / softwareGapOOM、折合月数 gapMonths、
//   前沿自己的能力 frontierOwnG（服务价格系数、发布决策与日志、反超）——读季度市场快照 state.markets.snapshot（markets.ts 文件头
//   【季度市场快照】：季度最后一天按 world.reading 取、带持续性冲击、整季度不变）。扩散追的仍是世界层的 softwareOOM（玩家自己研究的
//   动力学；J 复核 2.3 的逐日通道，留给 M5）。
//   （修复包 G5，调度方 R-33）玩家自己的研究只用公开量：研究速度（tech.techResearchSpeed）、m_full、m_eff、自动研究的负荷与占格、
//   默认策略读到的放大倍数，以及 Grok 自己的软件研究，都由 publicResearchParams()（先验中位那条线：α_L、α_X、a_R0、ν、G_AR、ρ_hist、
//   r、S_max）、lnL_h 的公开代理 publicLnLh（参考线、没有寒冬时的闭式，只随日历走）、季度市场快照和研发自动化的锚点算，不读
//   world.params、world.state、world.reading.researchSpeedup。所以研发自动化公开之前，玩家自家研发的 AI 助力与世界线无关（开局完全
//   相同），研究速度、支出预览、节点完成日期和 Grok 的研究进度倒不出这条世界线的参数。
//   G_AR 的口径（修复包 G5b，调度方批准）：研发自动化在日志里公开之前取先验中位（并且夹在那一点，见上面 m_full）；公开那天
//   （events.checkWorldMilestones 第一次登记 'ms:AR'，tick 第 1 步）由 recordResearchAutomationAnchor 把当时的季度快照前沿 G
//   （markets.snapshot.G，玩家看得到的公开读数；不低于世界层门槛的下限 G_THRESHOLD_FLOOR）记进 grok.arAnchorG，以后不再改，
//   公开之后玩家这一侧的 G_AR 就用它：前沿到了哪儿才公开，是公开信息，用它做锚点不泄露，也免得高 G_AR 的世界线一公开，越过中位的
//   玩家就按“早过了研发自动化”拿到上万倍的助力。旧存档（字段加上之前存的）研发自动化已经公开、没有这个字段时，G_AR 仍取先验中位
//   （补记不了：公开那天的快照已经换掉）；公开之前存的旧档照常在公开那天记。可选字段，存档版本不变。上限用同一套 G_AR。
//   公开之后的下限（调度方定）：m_L 不低于公开之前那套（公开参数、G 夹在中位 G_AR）的值，每次现算、不存档，加在
//   publicResearchLaborMultiplier 里，研究速度、m_full、快照上限、默认策略读的放大倍数都走它。否则锚点高于中位的世界线上，公开前
//   越过中位、夹在 m_AR 的玩家一公开就掉速（抽样线种子 3：333 → 102），玩家只会当成 bug；两套都只用公开量，取大者不泄露。
//   锚点 ≥ 中位时 G 到了锚点两套相等，再往上锚点那套接手；参考线锚点都低于中位，下限不咬住。
//   上限不用信号面板的“实验室研发提速”读数：读数带噪声（对数标准差约 0.16，换成 m_L 还要乘 1/α_L），本身又随世界线走，抽样线上
//   35% 的日子会咬住，玩家的研究反而跟着读数和世界线变。（v1.3.1 起读数是 CES 口径 world.researchSpeedup，读数^(1/α_L) 已不是 m_L。）

import {
  AUTORESEARCH_SHARE_BY_AUTONOMY, DAYS_PER_YEAR, DIFFUSION_LAMBDA, GROK_EXTRA_TRAIN_BONUS_OOM, GROK_EXTRA_TRAIN_DAYS, GROK_GAP_SOFTWARE_SHARE,
  GROK_RESEARCH_USD_PER_YEAR_START, GROK_TRAIN_SMOOTH_DAYS, PRICE_FACTOR_PER_OOM_BEHIND,
} from '../data/balance';
import {
  AMDAHL_AT_AR, DT as WORLD_DT, G_THRESHOLD_FLOOR, LH_GROWTH0, LH_GROWTH_HALFLIFE, LN10, MEDIAN, sampleParams, type WorldParams,
} from '../data/priors';
import { START } from '../data/start2027';
import { formatGameDate } from './calendar';
import { trySpend } from './economy';
import { logEvent, regulatorySlowdownFactor } from './events';
import { uniform } from './random';
import { createRng } from './rng';
import { researchLaborMultiplier, researchRateLn } from './world';
import { techEffect } from './tech';
import type { Decision, DecisionDraft } from './events';
import type { ActionResult, ResearchAction } from './actions';
import type { GameState, InitContext } from './state';

export interface GrokState {
  /** 训练中的能力等级，OOM（与世界层 G 同一量纲）。 */
  G: number;
  /** 已发布版本的能力等级，OOM（服务定价读它）。 */
  Grel: number;
  /** 起点能力等级 G_p0。 */
  G0: number;
  /** 软件效率，自然对数，相对玩家自己的起点（起点 0）。 */
  lnSp: number;
  /** 累计研究投入，自然对数（起点 0）。 */
  lnQp: number;
  /** 起点训练算力 C_p0，FLOP/s。 */
  Cp0Flops: number;
  /** 平滑后的训练算力 C̄_p，FLOP/s。 */
  trainFlopsSmooth: number;
  /** 研究支出目标，美元/年。 */
  researchUsdPerYear: number;
  /** 昨天实际花到的研究支出（年化），美元/年。 */
  researchFundedPerYear: number;
  isFrontier: boolean;
  overtakeDay: number | null;
  /** 上次发布的日子（开局为 0）。 */
  lastReleaseDay: number;
  /** 再训一轮：到这天自动发布；没有为 null。 */
  releaseDueDay: number | null;
  /** 【隐藏到发布】再训一轮的额外软件效率，OOM。 */
  releaseBonusOOM: number;
  /**
   * （修复包 G5b）研发自动化在日志里公开那天的季度快照前沿 G（OOM，不低于 G_THRESHOLD_FLOOR）：公开之后玩家这一侧的 G_AR。
   * 公开之前没有这个字段；旧存档（G5b 之前存的）研发自动化已经公开时也没有，那时 G_AR 按先验中位。见文件头【信息边界】。
   */
  arAnchorG?: number;
}

/** 开局差距里软件部分、算力部分，OOM（正数）。 */
export function startGapParts(): { software: number; compute: number } {
  const gap = START.spacex.grokGapToFrontier.value;
  return { software: gap * GROK_GAP_SOFTWARE_SHARE, compute: gap * (1 - GROK_GAP_SOFTWARE_SHARE) };
}

export function initGrok(ctx: InitContext): GrokState {
  const G0 = ctx.reading.G - START.spacex.grokGapToFrontier.value;
  return {
    G: G0, Grel: G0, G0, lnSp: 0, lnQp: 0, Cp0Flops: 0, trainFlopsSmooth: 0,
    researchUsdPerYear: GROK_RESEARCH_USD_PER_YEAR_START, researchFundedPerYear: 0,
    isFrontier: false, overtakeDay: null, lastReleaseDay: 0, releaseDueDay: null, releaseBonusOOM: 0,
  };
}

/** 开局时调用一次（在 compute.metrics 算好之后）：把当前训练算力定为 C_p0。 */
export function calibrateGrokBaseline(s: GameState): void {
  s.grok.Cp0Flops = s.compute.metrics.trainFlops;
  s.grok.trainFlopsSmooth = s.compute.metrics.trainFlops;
}

// ============================================================================
// 纯查询
// ============================================================================

/** 前沿自己的能力（世界层的硬件 + 软件，不含玩家的反超与在轨算力；读季度市场快照），OOM。 */
export function frontierOwnG(s: GameState): number {
  const snap = s.markets.snapshot;
  return snap.hardwareOOM + snap.softwareOOM;
}

/** 玩家 Grok 相对前沿的差距，OOM（负数 = 落后；前沿读季度市场快照）。 */
export function gapOOM(s: GameState): number {
  return s.grok.G - s.markets.snapshot.G;
}

/** 差距里的训练算力部分，OOM（负数 = 落后）= log10(C̄_p / C_p0) − 前沿硬件进步 − 开局的算力差距。 */
export function computeGapOOM(s: GameState): number {
  const g = s.grok;
  const c = g.Cp0Flops > 0 && g.trainFlopsSmooth > 0 ? Math.log10(g.trainFlopsSmooth / g.Cp0Flops) : 0;
  return c - s.markets.snapshot.hardwareOOM - startGapParts().compute;
}

/** 玩家软件效率的绝对值（与前沿同一基准），自然对数。 */
export function lnSpAbs(g: GrokState): number {
  return g.lnSp - startGapParts().software * LN10;
}

/** 差距里的软件效率部分，OOM（负数 = 落后）。 */
export function softwareGapOOM(s: GameState): number {
  return lnSpAbs(s.grok) / LN10 - s.markets.snapshot.softwareOOM;
}

/** 已发布版本落后前沿的量级（≥ 0；领先时为 0）。compute 的服务定价用。 */
export function releasedBehindOOM(s: GameState): number {
  const b = frontierOwnG(s) - s.grok.Grel;
  return b > 0 ? b : 0;
}

/** 由训练算力和软件效率算 G_p（不写状态）。训练算力为 0 时算力项取 0（避免 log(0)）。 */
export function grokGFromInputs(g: GrokState, trainFlops: number): number {
  const cTerm = g.Cp0Flops > 0 && trainFlops > 0 ? Math.log10(trainFlops / g.Cp0Flops) : 0;
  return g.G0 + cTerm + g.lnSp / LN10;
}

/** 差距折算成“领先 / 落后 N 个月”：差距 ÷ 前沿每月的进步（读季度市场快照）。前沿不动时返回 null。 */
export function gapMonths(s: GameState): number | null {
  const rate = s.markets.snapshot.dGdtPerYear;
  if (!(rate > 1e-9)) return null;
  return (gapOOM(s) / rate) * 12;
}

let PUBLIC_PARAMS: WorldParams | null = null;

/**
 * 玩家这一侧研究用的公开参数（R-33）：先验中位那条世界线（与 createInitialState 的 'reference'、markets 的校准、policy 的参考轨迹
 * 同一组中位参数；G_AR、ρ_hist、r 由中位推出）。研究只用其中的 aR0、G_AR、nu、aL、aX、sigR（v1.3）、rhoHist、r、Smax，都是公开常数。
 * 其中 G_AR 只管研发自动化公开之前；公开之后换成锚点 grok.arAnchorG（researchAutomationParams，见文件头【信息边界】）。
 */
export function publicResearchParams(): Readonly<WorldParams> {
  if (PUBLIC_PARAMS === null) PUBLIC_PARAMS = sampleParams(createRng(1), MEDIAN as Partial<WorldParams>);
  return PUBLIC_PARAMS;
}

/** 世界层 lnL_h 每周的增速衰减比（world.ts：增速 LH_GROWTH0 · 0.5^(年数 / LH_GROWTH_HALFLIFE)，每周加增速 × DT）。 */
const LH_WEEKLY_DECAY = Math.pow(0.5, WORLD_DT / LH_GROWTH_HALFLIFE);

/**
 * 人类研究人力 lnL_h 的公开代理：没有寒冬时世界层推进 k 周之后的值（等比数列求和的闭式，k = world.steps，只随日历走），
 * = LH_GROWTH0 · DT · (1 − q^k) / (1 − q)。世界层的真值只在寒冬里停涨，所以寒冬线上它偏大（AI 研究员的供给相对偏紧）。
 * 只经 AI 研究员供给进 m_full：研发自动化以后，或 ν 小、研发自动化很晚的时候才起作用。
 */
export function publicLnLh(s: GameState): number {
  return (LH_GROWTH0 * WORLD_DT * (1 - Math.pow(LH_WEEKLY_DECAY, s.world.steps))) / (1 - LH_WEEKLY_DECAY);
}

let ANCHORED_PARAMS: WorldParams | null = null;

/**
 * 研发自动化公开以后玩家这一侧用的参数：公开参数，G_AR 换成锚点 grok.arAnchorG；没有锚点（旧存档）时就是公开参数（G_AR 取中位）。
 * 换了锚点才重建一次（热路径不分配）。
 */
function researchAutomationParams(s: GameState): Readonly<WorldParams> {
  const p = publicResearchParams(), a = s.grok.arAnchorG;
  if (a === undefined) return p;
  if (ANCHORED_PARAMS === null || ANCHORED_PARAMS.G_AR !== a) ANCHORED_PARAMS = { ...p, G_AR: a };
  return ANCHORED_PARAMS;
}

/**
 * 研发自动化在日志里公开那天记锚点（events.checkWorldMilestones 第一次登记 'ms:AR' 时调用，tick 第 1 步；只写 grok.arAnchorG）：
 * 当时的季度快照前沿 G，不低于 G_THRESHOLD_FLOOR（世界层门槛的同一个下限，G_AR 要做除数）。已经记过就不改。
 */
export function recordResearchAutomationAnchor(s: GameState): void {
  if (s.grok.arAnchorG !== undefined) return;
  const G = s.markets.snapshot.G;
  s.grok.arAnchorG = G > G_THRESHOLD_FLOOR ? G : G_THRESHOLD_FLOOR;
}

/**
 * 公开模型里能力 G 对应的 m_L，world.researchLaborMultiplier(参数, G', publicLnLh(s))：
 * - 研发自动化在日志里公开之前：m_pre = 公开参数、G' = min(G, 公开的 G_AR)（m_L ≤ AMDAHL_AT_AR）。
 * - 公开之后：max(m_anchor, m_pre)，m_anchor = G' = G、G_AR 用锚点（researchAutomationParams）。下限 m_pre 免得公开当天掉速
 *   （文件头【信息边界】）。连续、单调：m_anchor 与 m_pre 都是世界层同一条式子，对 G 单调不减、连续（式子本身在 G_AR 处有
 *   1/(1 − 0.997) ≈ 333.3 → AMDAHL_AT_AR = 333 的 0.1% 台阶，两边一样），取大者也是。两条式子在各自的门槛上都等于
 *   min(AMDAHL_AT_AR, max(1 + ν/e^lnL_h, m_L0))（AI 研究员供给不紧时就是 AMDAHL_AT_AR）：锚点 ≥ 中位时，G = 锚点处两者相等，
 *   G 再往上 m_anchor 接手；G 低于锚点（且 ≥ 0）时玩家拿的就是公开前的值，介于中位与锚点之间就是夹在中位处的那一点。
 *   锚点 < 中位时，G ≥ 0 处 m_anchor 不小于 m_pre（a_R 随 G / G_AR 走），下限只在 G < 0 的极早公开线上咬住（抽样线种子 1）。
 *   旧存档没有锚点：G_AR 取中位、G' = G，本来就不低于 m_pre。
 * 只读 events.announced、grok.arAnchorG 与 world.steps；不分配。
 */
export function publicResearchLaborMultiplier(s: GameState, G: number): number {
  const p = publicResearchParams(), lnLh = publicLnLh(s);
  if (!s.events.announced.includes('ms:AR')) return researchLaborMultiplier(p, G < p.G_AR ? G : p.G_AR, lnLh);
  if (s.grok.arAnchorG === undefined) return researchLaborMultiplier(p, G, lnLh);
  const post = researchLaborMultiplier(researchAutomationParams(s), G, lnLh);
  const pre = researchLaborMultiplier(p, G < p.G_AR ? G : p.G_AR, lnLh);
  return post > pre ? post : pre;
}

/**
 * AI 对玩家研究的全部助力 m_full（文件头公式）= publicResearchLaborMultiplier(s, G)；不在前沿时不超过同一条式子在季度快照的
 * 前沿能力上的值。只读公开量。玩家研究实际用到多少还要看“自动研究”的委托与限速，见 effectiveResearchMultiplier。
 */
export function playerResearchMultiplier(s: GameState, G: number): number {
  const m = publicResearchLaborMultiplier(s, G);
  if (s.grok.isFrontier) return m;
  const cap = publicResearchLaborMultiplier(s, s.markets.snapshot.G);
  return m < cap ? m : cap;
}

/**
 * 按“自动研究”的自主程度和限速取用 m_full 的哪一部分（纯函数；文件头的 m_eff 公式）：
 *   m_assist = min(m_full, AMDAHL_AT_AR)；m = m_assist × (m_full / m_assist)^(AUTORESEARCH_SHARE_BY_AUTONOMY[autonomy] × throttle)。
 * m_full ≤ AMDAHL_AT_AR（研发自动化之前）时原样返回 m_full；份额 × 限速 = 1（完全自主、不限速）时原样返回 m_full，
 * = 0（没委托或限速到 0）时返回 AMDAHL_AT_AR——这三种情形都不做浮点运算。
 * effectiveResearchMultiplier 按现在的委托与限速调它；监督占用按“限速之前”调它（throttle = 1，见 oversight.autoResearchLoadFactor）。
 */
export function autoResearchMultiplier(mFull: number, autonomy: number, throttle: number): number {
  if (!(mFull > AMDAHL_AT_AR)) return mFull;
  const e = (AUTORESEARCH_SHARE_BY_AUTONOMY[autonomy] ?? 0) * throttle;
  if (e >= 1) return mFull;
  if (!(e > 0)) return AMDAHL_AT_AR;
  return AMDAHL_AT_AR * Math.pow(mFull / AMDAHL_AT_AR, e);
}

/**
 * 玩家研究实际用到的放大倍数 m_eff（Grok 自己的研究和科技树共用）：m_full 按“自动研究”的委托与限速取用（只读 s.oversight）。
 * 研发自动化之前逐位等于 playerResearchMultiplier(s, s.grok.G)。
 */
export function effectiveResearchMultiplier(s: GameState): number {
  const o = s.oversight;
  return autoResearchMultiplier(playerResearchMultiplier(s, s.grok.G), o.delegations.autoResearch.autonomy, o.researchThrottle);
}

/** 软件效率绝对值的上限，自然对数（S_max 个量级；S_max 取公开参数）。 */
function lnSCap(): number {
  return publicResearchParams().Smax * LN10;
}

// ============================================================================
// 每日步进与决策
// ============================================================================

function release(s: GameState, bonusOOM: number, why: string): void {
  const g = s.grok;
  if (bonusOOM > 0) {
    g.lnSp += bonusOOM * LN10;
    const over = lnSpAbs(g) - lnSCap();
    if (over > 0) g.lnSp -= over;                       // 额外收获也不越过软件效率的上限
  }
  g.G = grokGFromInputs(g, g.trainFlopsSmooth);
  const before = g.Grel;
  g.Grel = g.G;
  g.lastReleaseDay = s.day;
  g.releaseDueDay = null;
  g.releaseBonusOOM = 0;
  const behind = releasedBehindOOM(s);
  const lead = frontierOwnG(s) - g.Grel;
  logEvent(s, 'grok', `${why}：能力比上一版${g.Grel >= before ? '高' : '低'} ${Math.abs(g.Grel - before).toFixed(2)} 个量级，`
    + (lead > 0 ? `落后前沿 ${behind.toFixed(2)} 个量级，服务价格是前沿的 ${Math.round(Math.pow(PRICE_FACTOR_PER_OOM_BEHIND, behind) * 100)}%` : `领先前沿 ${(-lead).toFixed(2)} 个量级`)
    + (bonusOOM > 0 ? `（多训的一轮额外带来 ${bonusOOM.toFixed(2)} 个量级）` : ''), g.Grel >= before ? 'good' : 'bad');
}

/** 每日 Grok 更新（tick 顺序 9）。 */
export function stepResearch(s: GameState): void {
  const g = s.grok, p = publicResearchParams(), rd = s.world.reading;
  const dt = 1 / DAYS_PER_YEAR;

  // ---- 训练算力（平滑）
  g.trainFlopsSmooth += (s.compute.metrics.trainFlops - g.trainFlopsSmooth) / GROK_TRAIN_SMOOTH_DAYS;

  // ---- 研究支出
  const paid = g.researchUsdPerYear > 0 ? trySpend(s, 'spacex', g.researchUsdPerYear * dt, 'research') : 0;
  g.researchFundedPerYear = paid * DAYS_PER_YEAR;

  // ---- 自己的研究（与世界层同式；精确积分，见文件头）
  const SmaxLn = lnSCap();
  if (paid > 0 && g.Cp0Flops > 0 && g.trainFlopsSmooth > 0) {
    const lnL = Math.log(g.researchFundedPerYear / GROK_RESEARCH_USD_PER_YEAR_START) + Math.log(effectiveResearchMultiplier(s));
    const lnX = Math.log(g.trainFlopsSmooth / g.Cp0Flops);
    const reg = regulatorySlowdownFactor(s);
    // v1.3：与世界层同一个函数（CES，公开参数的 σ_R；σ_R = 1 时逐位等于 ln ρ_hist + α_L·lnL + α_X·lnX）。不在减速期加 0，逐位不变
    const lnR = researchRateLn(p, lnL, lnX) + (reg === 1 ? 0 : Math.log(reg));
    const dlnQ = Math.log1p(Math.exp(lnR - g.lnQp) * dt);
    g.lnQp += dlnQ;
    const head = SmaxLn - lnSpAbs(g);
    if (head > 0) g.lnSp += head * (1 - Math.exp(-(p.r * dlnQ) / SmaxLn));
  }

  // ---- 扩散（只在落后时；精确松弛，不会越过前沿）
  const lag = rd.softwareOOM * LN10 - lnSpAbs(g);
  if (lag > 0) g.lnSp += lag * (1 - Math.exp(-DIFFUSION_LAMBDA * techEffect(s, 'grokDiffusion') * dt));

  // ---- 能力
  g.G = grokGFromInputs(g, g.trainFlopsSmooth);

  // ---- 再训一轮到期 → 发布
  if (g.releaseDueDay !== null && s.day >= g.releaseDueDay) release(s, g.releaseBonusOOM, '多训一轮的 Grok 新版本发布');

  // ---- 反超
  const front = g.G > frontierOwnG(s);
  if (front !== g.isFrontier) {
    g.isFrontier = front;
    if (front) {
      const first = g.overtakeDay === null;
      if (first) g.overtakeDay = s.day;
      logEvent(s, 'grok', first ? 'Grok 训练中的版本第一次超过前沿：从现在起，世界的能力时间表跟着你走' : 'Grok 重新回到前沿', 'good');
    } else {
      logEvent(s, 'grok', 'Grok 被前沿反超，落回追赶位置', 'bad');
    }
  }
}

/**
 * 模型发布的决策草稿（events.ts 按 MODEL_RELEASE_INTERVAL_DAYS 调用，再交给 events.openDecision）。
 * 现在发布（默认）还是再训一轮；body 里写训练中版本、已发布版本与前沿的差距。
 */
export function makeModelReleaseDecision(s: GameState): DecisionDraft {
  const g = s.grok;
  const front = frontierOwnG(s);
  const behindNew = Math.max(0, front - g.G), behindOld = releasedBehindOOM(s);
  const pfNew = Math.pow(PRICE_FACTOR_PER_OOM_BEHIND, behindNew), pfOld = Math.pow(PRICE_FACTOR_PER_OOM_BEHIND, behindOld);
  const step = g.G - g.Grel;
  const pct = (x: number): string => `${Math.round(x * 100)}%`;
  const pos = (b: number, lead: number): string => (lead > 0 ? `落后前沿 ${b.toFixed(2)} 个量级` : `领先前沿 ${(-lead).toFixed(2)} 个量级`);
  const [blo, bhi] = GROK_EXTRA_TRAIN_BONUS_OOM;
  const weeks = Math.round(GROK_EXTRA_TRAIN_DAYS / 7);
  return {
    kind: 'modelRelease',
    title: 'Grok 新版本训练完成',
    body: `新版本比现在发布的版本${step >= 0 ? '强' : '弱'} ${Math.abs(step).toFixed(2)} 个量级：新版本${pos(behindNew, front - g.G)}，`
      + `现在的版本${pos(behindOld, front - g.Grel)}。服务价格按已发布版本算，落后每个量级打 ${pct(PRICE_FACTOR_PER_OOM_BEHIND)}。`
      + (g.releaseDueDay !== null ? `上一轮加训原定 ${formatGameDate(g.releaseDueDay)} 发布，选“现在发布”会把加训的收获一并带上。` : ''),
    options: [
      { id: 'release', label: '现在发布', detail: `服务价格系数立刻从 ${pct(pfOld)} 变成 ${pct(pfNew)}。` },
      { id: 'trainMore', label: '再训一轮', detail: `推迟 ${weeks} 周，到时自动发布并额外多走一步（软件效率 +${blo}–${bhi} 个量级，结果不确定）；这 ${weeks} 周服务价格停在 ${pct(pfOld)}。` },
    ],
    defaultOptionId: 'release',
    ref: null,
  };
}

/** 'modelRelease' 决策的处理。 */
export function resolveResearchDecision(s: GameState, _d: Decision, optionId: string): ActionResult {
  const g = s.grok;
  switch (optionId) {
    case 'release':
      release(s, g.releaseDueDay !== null ? g.releaseBonusOOM : 0, 'Grok 新版本发布');
      return { ok: true };
    case 'trainMore': {
      if (g.releaseDueDay === null) {
        const [lo, hi] = GROK_EXTRA_TRAIN_BONUS_OOM;
        g.releaseBonusOOM = lo + (hi - lo) * uniform(s.rng, 'grokBonus');
      }
      g.releaseDueDay = s.day + GROK_EXTRA_TRAIN_DAYS;
      logEvent(s, 'grok', `Grok 新版本再训一轮，预计 ${formatGameDate(g.releaseDueDay)} 发布；在此之前服务按旧版本定价`, 'info');
      return { ok: true };
    }
    default:
      return { ok: false, code: 'invalid', message: '没有这个选项' };
  }
}

/** setResearchSpend：研究线的年支出目标（M3）。实际花到多少还受资本计划的研究线额度和现金限制。 */
export function handleResearchAction(s: GameState, a: ResearchAction): ActionResult {
  s.grok.researchUsdPerYear = a.usdPerYear;
  return { ok: true };
}
