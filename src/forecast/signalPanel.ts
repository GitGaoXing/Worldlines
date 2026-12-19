// signalPanel.ts — 游戏的信号面板：由季度读数和日志里公开的世界线事件推断隐藏的世界线参数（PLAN「信号与推断」）。M3 实现包 B；M4 包 S 修正与加强。
//
// 【它是什么】一个纯函数：(主种子, 季度读数列表, 公开事件) → 每个隐藏参数和几个关键里程碑的可信区间。不进状态、不进存档（读档后重算即可）。
//
// 【为什么不是“固定的几百条候选世界线 + 加权”】地基的设想是 calibrate() 给一组固定候选加权。实测（400 条候选，季度读数）：
//   一年的读数之后有效样本量只剩 1–2 条，80% 区间的覆盖率 1 年 28%、4 年 4%，远低于验收的 70–90%——季度读数信息量太大，
//   固定候选里几乎没有一条恰好对得上。所以这里用序贯蒙特卡洛（SMC，重采样 + 移动）：
//   - 候选世界线（粒子）的先验与推演完全相同：同一个 sampleParams、同一张 PRIORS、同一个 stepWorldInPlace（不写第二套方程）。
//     为了能在参数空间里移动粒子，每条世界线用一个潜变量 z（LATENT_DIM 维标准正态）表示：paramsFromLatent 把 z 换成
//     sampleParams 要消耗的那串均匀数（正态类先验精确还原成 z 本身，均匀类用 Φ(z)），再调 sampleParams。z ~ N(0, I) 时参数的
//     分布就是先验。
//   - 似然与推演报告的观测更新共用 calibrate.ts：每个读数 → calibrate.Observation（readingsToObservations）→
//     observationKernel / kernelLogLik（observationLogLik 也是它）；可观测量的换算（翻倍天数、季度平均出货量、收入代理）用
//     calibrate.ts 与 sim/signals.ts 的同一组函数，翻倍天数按 SIGNAL_DOUBLING_DAYS_CAP 封顶（与读数相同）。
//     权重、有效样本量、系统重采样也是 calibrate.ts / stats.ts 的函数。
//   - 每来一组观测：所有粒子推进到这一周、算这组观测的似然；若这组观测让有效样本量跌破 SIGNAL_PANEL_ESS_FRACTION × 粒子数，
//     就分几步把它加进来（自适应回火，β 从 0 到 1）。每一步的增量权重都按“当前”粒子的似然算（重采样、移动之后粒子换了，
//     M4 包 S 修正：此前只在回火开始前取一次，后面各步用的是旧下标那条粒子的似然）。每步之后系统重采样，再做几轮移动：
//     · 不用推进世界层的精确移动（freeSweep）：撞墙开关与研究自动化斜率 v 沿“G_AR 不变”的脊移动（世界线逐位不变，接受率只含先验；
//       v1.4 起这条脊上的雅可比是 1，见 freeSweep）；
//       寒冬、监管减速在这条粒子上还没起作用时，它们的开关与子参数按“与已走过的轨迹相容”的条件先验重抽（似然不变，Gibbs）。
//     · MH 移动：提议 = 以粒子云的均值、协方差为中心的正态，坐标是潜变量 z 把 v 那一维换成 AR 门槛（yOf：撞墙与 v、a_R0
//       的弯脊在这里是一根坐标轴；v1.3.1 是 H_AR、H0、κ、撞墙）；ρ = 0 独立提议，ρ > 0 自回归提议，按 SIGNAL_PANEL_RHOS 轮流；
//       目标 = 先验 × 已有各组观测的似然 × 这组的似然^β。对数似然每项 ≤ 0，所以提议的世界线一边推进、一边累加似然，
//       一旦低于接受门槛就可以提前拒绝（精确，不改变结果，只省时间）。
//   - 公开事件（M4 包 S）：日志里写明的寒冬开始与结束、监管减速开始、研发自动化 / AGI / 认知工作过半，在每组季度读数的那一周
//     各是一个二元观测（这一周是否已经公开），粒子算出的状态与之相符记 ln(1 − ε)，不符记 ln ε（ε = SIGNAL_PANEL_EVENT_EPS）。
//     只在读数的那几周观测、不在事件公开的那一周另加一组（理由见 buildPlan）。状态的口径与游戏完全相同（events.ts：第 k 周
//     公开的是前 k 步世界层的结果；季度读数那天先宣布事件、后出读数），ε 原本为容下游戏里玩家的外部输入（在轨算力、Grok 反超）
//     让事件早晚一点，不让粒子整团清零（M5 P5 起粒子按外部输入时间线推进，只剩旧存档读档之前那段要它）。已公开的里程碑直接显示日期，已公开的寒冬、监管减速显示概率 1（与日志一致）。
//   - 区间：粒子的加权分位数（SIGNAL_PANEL_INTERVAL = 80%）；里程碑把每个粒子推算到 SIGNAL_PANEL_HORIZON_T，到那时还没发生的
//     记 +∞（界面显示“之后”）。情景开关给“起作用”的概率（M4 包 P；此前是旗标的后验）：撞墙看旗标；寒冬看
//     旗标 ∧（这条粒子上已经开始 ∨ 开始时刻 ≤ 它推算的研发自动化那一步），因为世界层的寒冬只在研发自动化之前生效；
//     监管减速看推算到终点之前是否触发过。研发自动化已公开、寒冬或监管减速还没公开的，按日志定为 0（不会再来）。
//   - 外部输入时间线（M5 P5，复核 J 的 S16）：游戏的世界层每一步带着玩家的外部输入（在轨算力 extraComputeRel、Grok 反超的
//     frontierG）推进，读数里记着这一季每一步用的值（sim/signals.ts 的 exo）。粒子按同一时间线喂 WorldExo（buildExoTable、exoAt；
//     不分配内存），所以真参数的粒子逐位复现游戏的读数真值与公开事件。读数没有时间线的周（P5 之前出的旧存档读档之前那段）按纯世界线推，
//     结果里的 exoMissingWeeks 写明有几周；最后一组读数之后（只在推算里程碑时用到）沿用最后一周的值。
//     记录周的值取“这一周的状态 + 上一周的外部输入”（与游戏的 observeWorld 同口径）：这次还要接着记后面的组、且下一周的外部输入
//     相同时，仍取推进那一步的推导量；否则（这次推进的最后一组，或输入不同）不多推一步，单独算一次推导（recordNow，计在
//     stats.recordDerives）。这样缓存的 SMC 状态从不用到还不知道的外部输入，增量与从头算逐位相同。
//   - 每瓦算力（M5 P5）：季度读数多一种“世界前沿的每瓦算力”（H100 × 10^eff，不含玩家的科技倍数），进似然；粒子记录 eff。
//     旧读数没有它时静默跳过。
//   - 季度市场快照（M5 LKF；check:leak“推进速度”：拿快照表格对时间跨度做回归的玩家比面板尖 8.9 倍）：读数里的 snaps 是上一组读数以来
//     公开的快照（sim/markets.MarketSnapObs：前沿的算力进步 hw、软件效率进步 sw、推进速度 dG/dt、全球 AI 用电 P，连同仪器倍数 f 与
//     取快照时冲击的方差 v）。冲击照 markets.ts：hw、sw 是加性 AR(1)，y = 真值 + σf·z − σ²f²v·ln10/2（σ = MARKET_SHOCK_FRONTIER_SD_OOM）；
//     dG/dt 与 P 是对数正态因子，y = 真值 · exp(σf·z − σ²f²v/2)。z 是标准化的 AR(1)：z ← ρz + √(1−ρ²)w，ρ = MARKET_SHOCK_RHO。
//     给定粒子，z 由快照值精确反解（f、v 都是公开量），似然是精确的高斯 AR(1)：同一种冲击按数据日期排成一条链，链首 z ~ N(0, v)，
//     之后 z − ρ^m·z_前 ~ N(0, 1 − ρ^{2m})（m = 两份快照之间取快照的次数）；开局方差从 0 长起的那几季由记下的 v 自动给出，v = 0 的
//     （开局的 hw、sw、P，真值对所有世界线都一样）不进似然，下一份当链首。两份之间 v 对不上 AR(1) 的递推（存档迁移把冲击清零过）就断链。
//     常数项都略去（与 kernelLogLik 一样每项 ≤ 0，提前拒绝仍是精确的）；变量替换的雅可比只含快照值与公开常数，与粒子无关。
//     时点：快照在第 91q − 1 天、世界层那天走步之前取（第 13q − 1 周的读数：observeWorld(第 13q − 1 周的状态, 第 13q − 2 步的外部输入)），
//     dG/dt = (G_{13q−1} − G_{13q−2})·52（相邻两周读数之差），所以粒子在这两周也记一行（markets.snapshotWorldWeek）；开局快照是第 0 周，
//     dG/dt 取纯世界线向前一步（state.startReading 的同一算法，REC_G1）。这几项算在带着它们的那组读数里。
// 计算机随机数只来自主种子派生的 deriveStreamSeed(seed, 'signalPanel')，不用、也不改状态里的随机流。结果对同一 (seed, readings, events) 逐位相同。
// 算力租金（computeRentUsdPerWYear）是游戏层的量，世界线里没有对应的序列：不进似然，只显示（skipped 里写明原因）。
//
// 【增量】游戏里每季度多一组读数（偶尔多一个公开事件）。模块内缓存最近一次的 SMC 状态（种子、粒子数、算法参数相同，且旧的观测计划
//   是新计划的前缀时命中），只处理新增的几组；算法是逐组顺序进行的，所以结果与从头算逐位相同（tests/signals.test.ts 验证）。
//   opts.noCache 关掉缓存。
// 【Web Worker】界面在 Worker 里算（ui/game/signalWorker.ts）：每个 Worker 有自己的模块实例和缓存。
// 【验收】coverageCheck：在若干条按先验抽的“真”世界线上，用 sim/signals.ts 的同一个读数生成函数（抽 'signals' 流）造季度读数、
//   用同一套状态口径造公开事件，再用独立种子的面板算区间，逐条记下覆盖、PIT、真参数似然的秩、开关的后验概率
//   （tools/check-signals.ts 合并判定）。

import {
  MARKET_SHOCK_FRONTIER_RATE_SD, MARKET_SHOCK_FRONTIER_SD_OOM, MARKET_SHOCK_POWER_SD, MARKET_SHOCK_RHO, MARKET_SNAPSHOT_INTERVAL_DAYS,
  SIGNAL_INTERVAL_DAYS, SIGNAL_PANEL_CANDIDATES, SIGNAL_PANEL_ESS_FRACTION, SIGNAL_PANEL_EVENT_EPS, SIGNAL_PANEL_FREE_SWEEPS,
  SIGNAL_PANEL_HORIZON_T, SIGNAL_PANEL_INTERVAL, SIGNAL_PANEL_MAX_TEMPER_STEPS, SIGNAL_PANEL_MOVED_TARGET, SIGNAL_PANEL_MOVES_MAX,
  SIGNAL_PANEL_MOVES_MIN, SIGNAL_PANEL_PROPOSAL_SCALE, SIGNAL_PANEL_RHOS, SIGNAL_PANEL_STALL_STEP, SIGNAL_PANEL_TEMPER_MOVES_MAX,
  SIGNAL_PANEL_WIDE_PROB, SIGNAL_PANEL_WIDE_SCALE, SIGNAL_PANEL_TARGET_ACCEPT, SIGNAL_PANEL_ADAPT_GAIN, SIGNAL_PANEL_STEP_MUL_MIN,
  SIGNAL_PANEL_STEP_MUL_MAX, SIGNAL_PANEL_STEP_SPREAD,
} from '../data/balance';
import {
  arThresholdRaw, G_THRESHOLD_FLOOR, GOV_TRIGGER_OOM, LN10, LOGIT_AR_SHARE, PRIORS, sampleParams, STEPS_PER_YEAR, T0, type ParamKey, type PriorSpec,
  type WorldParams,
} from '../data/priors';
import { isoGameDate } from '../sim/calendar';
import {
  advanceMarketShock, initialMarketShock, shockedSnapshot, snapshotObsOf, snapshotWorldWeek, type MarketSnapObs,
} from '../sim/markets';
import { createRng, gauss, Z95, type Rng } from '../sim/rng';
import { createStreams, deriveStreamSeed } from '../sim/random';
import { startReading, toReading } from '../sim/state';
import {
  ALL_SIGNAL_KINDS, cappedDoublingDays, decodeExoInto, exoWeeks, EXTRA_SIGNAL_LABELS, makeSignalReading, SIGNAL_INTERVAL_YEARS, SIGNAL_KINDS,
  SIGNAL_LABELS, trueSignalValues, type AnySignalKind, type SignalPrevTrue, type SignalReading,
} from '../sim/signals';
import {
  cloneWorldState, createDerived, DEFAULT_WORLD_START, deriveWorld, horizonHours, initWorld, observeWorld, researchSpeedup, stepWorldInPlace, type MilestoneKey,
  type StepOptions, type WorldDerived, type WorldExo, type WorldState,
} from '../sim/world';
import {
  ESS_WARN_FRACTION, ESS_WARN_MIN, frontierFlopsPerWattFromEff, kernelLogLik, labRevenueFromCogShare, observationKernel, systematicResample,
  weightsFromLogLik, windowMeanRate, type ObservationKernel, type ObservationQuantity, type PanelObservation, type PanelOnlyQuantity,
} from './calibrate';
import { sampleEnsemble, simulateEnsemble, type Ensemble } from './ensemble';
import { effectiveSampleSize, weightedQuantiles } from './stats';

// ============================================================================
// 面板显示什么
// ============================================================================

/**
 * 面板显示的隐藏参数（连续）。v1.4：H_AR 不再进任何计算，换成研究自动化斜率 v（AR 门槛 G_AR 由 v、a_R0、撞墙定）。
 * v1.5：加认知四类部署的 Bass 参数 θ（depTheta）。面板的读数里，AI 服务收入（calibrate.labRevenueFromCogShare(aCog)）、每瓦算力
 * （eff 的增速 ∝ 1 + aCog）、市场快照（各类的在用份额）和公开事件“认知工作过半”（COG50）都依赖认知类在用份额，θ 决定它的走法，
 * 所以 θ 和别的先验一样占一维潜变量（LATENT_DIM 按先验表自动加一维），进显示与 check:signals 的覆盖率清单（COVERAGE_KEYS）。
 */
export const PANEL_PARAMS: readonly ParamKey[] = [
  'H0', 'kappa', 'v', 'gS0', 'aR0', 'aL', 'nu', 'dAGI', 'gK0', 'psiMax', 'b0', 'gB', 'tauDep', 'depTheta', 'gRob', 'prod0',
];
/**
 * 情景开关（显示起作用的概率）：stall 是撞墙倍数（不等于 1 即撞墙），winter、gov 是伯努利开关；寒冬只在研发自动化之前生效、
 * 监管减速在临近研发自动化时触发，所以这两个按“推算到终点前真的发生过”算（见 summarize）。
 */
export const PANEL_SWITCHES: readonly ParamKey[] = ['stall', 'winter', 'gov'];
/** 面板显示的里程碑（日期）。 */
export const PANEL_MILESTONES: readonly MilestoneKey[] = ['AR', 'AGI', 'COG50'];
export const PANEL_MILESTONE_NAMES: Readonly<Partial<Record<MilestoneKey, string>>> = {
  AR: '研发自动化（AI 主导 AI 研究）', AGI: '通用人工智能（AGI）', COG50: '认知工作过半由 AI 完成',
};

export type PanelParam = ParamKey;
export type PanelMilestone = MilestoneKey;

export interface ParamInterval {
  key: PanelParam | PanelMilestone;
  /** 中文名（界面）。 */
  label: string;
  unit: string;
  /** 'param' 连续参数；'switch' 情景开关（lo = mid = hi = 起作用的概率，见 PANEL_SWITCHES）；'milestone' 里程碑日期（小数年，推算到 SIGNAL_PANEL_HORIZON_T 还没发生的记 +∞）。 */
  kind: 'param' | 'switch' | 'milestone';
  /**
   * 加权分位数：下沿、中位、上沿（SIGNAL_PANEL_INTERVAL）。已公开的里程碑三者都是公开的日期；已公开的开关是 1；
   * 研发自动化已公开、寒冬或监管减速还没公开的是 0（它们只在研发自动化之前发生，不会再来）。
   */
  lo: number;
  mid: number;
  hi: number;
  /** 由日志里公开的事件直接定下（不是推断）：里程碑的日期、开关的 1 或 0。 */
  known?: boolean;
}

/** SMC 的计数（诊断、报告耗时用）。 */
export interface SignalPanelStats {
  particles: number;
  /** 进了似然的观测组数（每组季度读数一组，公开事件的状态并在里面）。 */
  groups: number;
  /** 回火步数、重采样次数、MH 轮数。 */
  temperSteps: number;
  resamples: number;
  moveRounds: number;
  /** MH 提议数、接受数、提议在推进前或推进途中被提前拒绝的个数。 */
  proposals: number;
  accepted: number;
  earlyRejected: number;
  /** 不用推进世界层的精确移动：撞墙脊上的提议数与接受数（寒冬、监管的条件重抽总被接受，记在 freeRefreshes）。 */
  freeProposals: number;
  freeAccepted: number;
  freeRefreshes: number;
  /** 一共推进了多少周世界层（粒子 + 提议），衡量计算量。 */
  simulatedWeeks: number;
  /**
   * （M5 P5）记录周不推进、单独算一次推导量的次数（每次约半步的计算量；M5 P5 之前记录取自推进那一步，粒子会多走一步）。
   * 计算量的口径：simulatedWeeks + 它 × 约 0.5。
   */
  recordDerives: number;
  /** 自回归提议（ρ > 0 的各轮）的提议数与接受数（已含在 proposals、accepted 里）。 */
  localProposals: number;
  localAccepted: number;
  /** 被接受的自回归提议带来的去相关量之和（每个记 1 − ρ²）。 */
  localDecorrelation: number;
  /** 移动的次数、其中跑满轮数上限的次数、各次移动结束时“动过”的粒子比例之和。 */
  moveCalls: number;
  movesCapped: number;
  movedFracSum: number;
  /** 自回归步长的倍数 λ 现在的值（见 SignalPanelTuning.stepSpread；不自适应时是 1）。 */
  stepMul: number;
}

export interface SignalPanelResult {
  intervals: ParamInterval[];
  /** 有效样本量与是否过小（calibrate.ts 的口径：低于 max(ESS_WARN_MIN, ESS_WARN_FRACTION × 粒子数)）。 */
  ess: number;
  lowEss: boolean;
  /** 用到的观测 id，和没用的及原因（例如算力租金）。公开事件的状态每组一个 id：public-<周序号>。 */
  used: string[];
  skipped: { id: string; reason: string }[];
  stats: SignalPanelStats;
  /**
   * （M5 P5）第 0 周到最后一组读数那一周之间，没有外部输入记录、按纯世界线推的周数（旧存档读档之前的那几周；新开的局是 0）。
   * signalPosterior 总会给出；类型上可选只为兼容旧的测试替身。
   */
  exoMissingWeeks?: number;
}

/** 推断算法的参数（默认值在 balance.ts「M3-B」；只给检验工具做对照试验）。 */
export interface SignalPanelTuning {
  /** 回火的目标：每一步把 β 加到有效样本量恰好降到 essFraction × 粒子数，然后重采样并移动。 */
  essFraction: number;
  movesMin: number;
  /** β = 1 那一步的 MH 轮数上限（只在回火步数到 maxTemperSteps、被迫一步加完而有效样本量不够时才用到）。 */
  movesMax: number;
  /** 回火中间步（β < 1）每步最多几轮 MH（不超过 movesMax）。 */
  movesTemperMax: number;
  movedTarget: number;
  scale: number;
  wideScale: number;
  wideProb: number;
  maxTemperSteps: number;
  /**
   * 各轮 MH 的自相关 ρ（第 m 轮用 rhos[m % 长度]）：ρ = 0 是独立提议；0 < ρ < 1 是围着粒子云高斯的自回归提议
   * z' = μ + ρ(z − μ) + √(1−ρ²)·c·Lξ（对那支高斯可逆，接受率更高、步子更小）。
   */
  rhos: readonly number[];
  /** 公开事件的二元观测的误差概率 ε。 */
  eventEps: number;
  /** 每轮 MH 之前做几遍不用推进世界层的精确移动（0 = 不做）。 */
  freeSweeps: number;
  /** 撞墙倍数沿脊随机游走的步长（潜变量的标准差）。 */
  stallStep: number;
  /**
   * 自回归提议步长的自适应（M4 包 P）。第 m 轮的步长 s = min(1, μ·√(1 − ρ²))，有效 ρ = √(1 − s²)；s 到 1 就是独立提议。
   * stepSpread = δ > 0（默认）：每个自回归提议随机取一档 μ ∈ {λe^{−δ}, λ, λe^{δ}}；移动结束后看哪一档“每个提议平均带来的
   * 去相关量”（接受时记 1 − ρ²，即按 Σ 归一的平方跳跃距离）最大，ln λ 往那一档挪 δ/2。
   * stepSpread = 0 且 targetAccept > 0（对照用，实测更差）：μ = λ，ln λ += adaptGain × (自回归接受率 − targetAccept)。
   * 两样都关：λ 恒为 1，与 M4 包 S 的采样器逐位相同。λ 夹在 [stepMulMin, stepMulMax]，同一次移动里不变，只由更早的粒子群定。
   */
  stepSpread: number;
  targetAccept: number;
  adaptGain: number;
  stepMulMin: number;
  stepMulMax: number;
}

export interface SignalPanelOptions {
  /** 粒子（候选世界线）条数，默认 balance.SIGNAL_PANEL_CANDIDATES。 */
  candidates?: number;
  /** 不用模块内的增量缓存（测试“增量与从头算逐位相同”用）。 */
  noCache?: boolean;
  tuning?: Partial<SignalPanelTuning>;
}

const DEFAULT_TUNING: SignalPanelTuning = {
  essFraction: SIGNAL_PANEL_ESS_FRACTION, movesMin: SIGNAL_PANEL_MOVES_MIN, movesMax: SIGNAL_PANEL_MOVES_MAX, movesTemperMax: SIGNAL_PANEL_TEMPER_MOVES_MAX,
  movedTarget: SIGNAL_PANEL_MOVED_TARGET, scale: SIGNAL_PANEL_PROPOSAL_SCALE, wideScale: SIGNAL_PANEL_WIDE_SCALE,
  wideProb: SIGNAL_PANEL_WIDE_PROB, maxTemperSteps: SIGNAL_PANEL_MAX_TEMPER_STEPS, rhos: SIGNAL_PANEL_RHOS,
  eventEps: SIGNAL_PANEL_EVENT_EPS, freeSweeps: SIGNAL_PANEL_FREE_SWEEPS, stallStep: SIGNAL_PANEL_STALL_STEP,
  targetAccept: SIGNAL_PANEL_TARGET_ACCEPT, adaptGain: SIGNAL_PANEL_ADAPT_GAIN, stepSpread: SIGNAL_PANEL_STEP_SPREAD,
  stepMulMin: SIGNAL_PANEL_STEP_MUL_MIN, stepMulMax: SIGNAL_PANEL_STEP_MUL_MAX,
};

// ============================================================================
// 公开事件
// ============================================================================

/**
 * 日志里公开的世界线事件（信号面板当二元观测用）。顺序即状态位的顺序。口径与 sim/events.ts 相同：
 * 寒冬开始 / 结束 = isWinter 的跳变；监管减速开始 = 世界层的 govUntil 被设上；里程碑 = world.state.ms 里出现这个键。
 * 监管减速的结束不用：游戏层的结束日掺了玩家合规换来的提前量（regShiftYears），不是世界层的量。
 */
export const PUBLIC_EVENT_KINDS = ['winterStart', 'winterEnd', 'govStart', 'AR', 'AGI', 'COG50'] as const;
export type PublicEventKind = (typeof PUBLIC_EVENT_KINDS)[number];
/** 一个公开事件：种类，和它第一次公开时世界层已经推进的周数 week（≥ 0；第 week 周的季度读数与它同一天公开，事件在前）。 */
export interface PublicWorldEvent {
  kind: PublicEventKind;
  week: number;
}
export const PUBLIC_EVENT_LABELS: Readonly<Record<PublicEventKind, string>> = {
  winterStart: '投资寒冬开始', winterEnd: '投资寒冬结束', govStart: '监管减速开始', AR: '研发自动化', AGI: '通用人工智能', COG50: '认知工作过半由 AI 完成',
};

const EV_WINTER_START = 1, EV_WINTER_END = 2, EV_GOV = 4, EV_AR = 8, EV_AGI = 16, EV_COG50 = 32;
const EV_ALL = 63;
const EV_BIT: Readonly<Record<PublicEventKind, number>> = {
  winterStart: EV_WINTER_START, winterEnd: EV_WINTER_END, govStart: EV_GOV, AR: EV_AR, AGI: EV_AGI, COG50: EV_COG50,
};

function popcount(x: number): number {
  let c = 0;
  for (let v = x; v !== 0; v &= v - 1) c++;
  return c;
}

/** 已公开的里程碑的日期（与世界层 ms 的口径相同：第 week 周公开的里程碑记在第 week − 1 步的起点时刻）。 */
export function publicMilestoneDate(week: number): number {
  return T0 + (week - 1) / STEPS_PER_YEAR;
}

// ============================================================================
// 潜变量 ↔ 参数
// ============================================================================

/** 潜变量的维数：每个非固定的先验 1 维，开关型均匀（stall）2 维（开关、取值）。 */
export const LATENT_DIM: number = PRIORS.reduce((n, s) => n + (s.kind === 'fixed' ? 0 : s.kind === 'switchUniform' ? 2 : 1), 0);

/** 每个先验在潜变量里的起始下标（固定值为 −1；开关型均匀占两维：开关、取值）。 */
const LATENT_AT: ReadonlyMap<ParamKey, number> = (() => {
  const m = new Map<ParamKey, number>();
  let j = 0;
  for (const s of PRIORS) {
    m.set(s.key, s.kind === 'fixed' ? -1 : j);
    j += s.kind === 'fixed' ? 0 : s.kind === 'switchUniform' ? 2 : 1;
  }
  return m;
})();

function latentAt(key: ParamKey): number {
  const j = LATENT_AT.get(key);
  if (j === undefined || j < 0) throw new Error(`信号面板：参数 ${key} 没有潜变量`);
  return j;
}

function priorOf<K extends PriorSpec['kind']>(key: ParamKey, kind: K): Extract<PriorSpec, { kind: K }> {
  const s = PRIORS.find((x) => x.key === key);
  if (!s || s.kind !== kind) throw new Error(`信号面板：先验 ${key} 不是 ${kind}（精确移动依赖它的形状）`);
  return s as Extract<PriorSpec, { kind: K }>;
}

/** |z| 超过它时 Φ(z) 在双精度下已是 0 或 1，e^(−z²/2) 也快要下溢：截断在这里。 */
const Z_LIMIT = 37;
/** 还原正态抽样时 Box–Muller 的第二个均匀数：极小的正数让 cos(2πv) = 1（gauss 会重抽 0，所以不能取 0）。 */
const V_TINY = 1e-300;
/** 还原负的正态值时用 v = 1/2（cos π = −1）。 */
const V_HALF = 0.5;

/**
 * 标准正态分布函数 Φ（West 2005,《Better approximations to cumulative normal functions》里 Hart 1968 的双精度算法，
 * 相对误差约 1e-15）。下面的系数是这个算法本身的常数。
 */
function normCdf(x: number): number {
  const a = Math.abs(x);
  let c: number;
  if (a > Z_LIMIT) c = 0;
  else {
    const e = Math.exp(-0.5 * a * a);
    if (a < 7.07106781186547) {
      let n = 3.52624965998911e-2 * a + 0.700383064443688;
      n = n * a + 6.37396220353165; n = n * a + 33.912866078383; n = n * a + 112.079291497871;
      n = n * a + 221.213596169931; n = n * a + 220.206867912376;
      let d = 8.83883476483184e-2 * a + 1.75566716318264;
      d = d * a + 16.064177579207; d = d * a + 86.7807322029461; d = d * a + 296.564248779674;
      d = d * a + 637.333633378831; d = d * a + 793.826512519948; d = d * a + 440.413735824752;
      c = (e * n) / d;
    } else {
      let b = a + 0.65; b = a + 4 / b; b = a + 3 / b; b = a + 2 / b; b = a + 1 / b;
      c = e / b / 2.506628274631;
    }
  }
  return x > 0 ? 1 - c : c;
}

/** Acklam 有理逼近的尾部分界。 */
const QUANTILE_P_LOW = 0.02425;

/** Acklam 逼近的尾部：q = √(−2 ln p)。 */
function quantileTail(q: number): number {
  const n = ((((-7.784894002430293e-3 * q - 3.223964580411365e-1) * q - 2.400758277161838) * q - 2.549732539343734) * q + 4.374664141464968) * q + 2.938163982698783;
  const d = (((7.784695709041462e-3 * q + 3.224671290700398e-1) * q + 2.445134137142996) * q + 3.754408661907416) * q + 1;
  return n / d;
}

/**
 * 标准正态的分位数函数 Φ⁻¹（Acklam 2003 的有理逼近，相对误差约 1e-9，再用 normCdf 做一步 Halley 修正到约 1e-15）。
 * 下面的系数是这个算法本身的常数。p ≤ 0 或 ≥ 1 时截断在 ±Z_LIMIT。
 */
function normQuantile(p: number): number {
  if (!(p > 0)) return -Z_LIMIT;
  if (!(p < 1)) return Z_LIMIT;
  let x: number;
  if (p < QUANTILE_P_LOW) x = quantileTail(Math.sqrt(-2 * Math.log(p)));
  else if (p <= 1 - QUANTILE_P_LOW) {
    const q = p - 0.5, r = q * q;
    x = (((((-3.969683028665376e1 * r + 2.209460984245205e2) * r - 2.759285104469687e2) * r + 1.38357751867269e2) * r - 3.066479806614716e1) * r + 2.506628277459239) * q
      / (((((-5.447609879822406e1 * r + 1.615858368580409e2) * r - 1.556989798598866e2) * r + 6.680131188771972e1) * r - 1.328068155288572e1) * r + 1);
  } else x = -quantileTail(Math.sqrt(-2 * Math.log(1 - p)));
  const e = normCdf(x) - p;
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp(0.5 * x * x);
  return x - u / (1 + 0.5 * x * u);
}

/** 喂给 sampleParams 的假随机数发生器：依次吐出预先算好的均匀数。 */
const U_BUF = new Float64Array(2 * PRIORS.length);
let uLen = 0, uPos = 0;
const REPLAY_RNG: Rng = { state: 0, next: () => (uPos < uLen ? U_BUF[uPos++] : NaN) };

/**
 * 潜变量 z（从 off 起的 LATENT_DIM 个数，标准正态）→ 世界线参数。把 z 换成 sampleParams 要消耗的那串均匀数：
 * 正态、对数正态、H0 的不对称对数正态各消耗一次 gauss = √(−2 ln u)·cos(2πv)，取 u = e^(−z²/2)、v = V_TINY（z ≥ 0）或 1/2（z < 0）
 * 即还原出 z；均匀与伯努利取 Φ(z)；开关型均匀（stall）两维：Φ(z₁) 决定开关，打开时再用 Φ(z₂)。然后调 sampleParams 本身。
 */
export function paramsFromLatent(z: ArrayLike<number>, off = 0): WorldParams {
  let n = 0, j = off;
  for (const s of PRIORS) {
    switch (s.kind) {
      case 'asymLog10': case 'normal': case 'lognormal': {
        const x = Math.max(-Z_LIMIT, Math.min(Z_LIMIT, z[j++]));
        U_BUF[n++] = Math.exp(-0.5 * x * x);
        U_BUF[n++] = x >= 0 ? V_TINY : V_HALF;
        break;
      }
      case 'uniform': case 'bernoulli': U_BUF[n++] = normCdf(z[j++]); break;
      case 'switchUniform': {
        const on = normCdf(z[j++]), v = normCdf(z[j++]);
        U_BUF[n++] = on;
        if (on < s.prob) U_BUF[n++] = v;
        break;
      }
      case 'fixed': break;
    }
  }
  uLen = n; uPos = 0;
  // v1.3：从派生子流抽的先验（σ_R）也从重放发生器取，表里全部先验按表的顺序消耗 U_BUF（σ_R 和别的对数正态一样占一维潜变量）。
  // v1.4：'priorAR' 子流的 v、λ_AL 同样从重放发生器取（各占一维潜变量；λ_AL 只用于观测，面板的似然不读它）。
  // v1.5：'priorDep' 子流的 θ 同样从重放发生器取（占表尾一维潜变量；θ 封顶 1，z 大到封顶时参数不再随 z 变，z 的先验照旧是标准正态）。
  const p = sampleParams(REPLAY_RNG, {}, PRIORS, REPLAY_RNG, REPLAY_RNG, 'share', REPLAY_RNG);
  if (uPos !== uLen) throw new Error('paramsFromLatent：随机数的消耗与先验表不一致');
  return p;
}

// ============================================================================
// 读数 → 观测 → 观测计划
// ============================================================================

/** 信号 → calibrate 的可观测量（算力租金没有；每瓦算力是只进面板的可观测量，M5 P5）。 */
const QUANTITY_BY_SIGNAL: Readonly<Record<AnySignalKind, ObservationQuantity | PanelOnlyQuantity | null>> = {
  horizonHours: 'horizonHours', horizonDoublingDays: 'horizonDoublingDays', researchSpeedup: 'researchSpeedup',
  aiServiceRevenue: 'labRevenueUSDPerYear', aiPowerGW: 'aiPowerGW', computeRentUsdPerWYear: null, robotShipmentsPerYear: 'robotShipmentsPerYear',
  frontierFlopsPerWatt: 'frontierFlopsPerWatt',
};
/** 带窗口（tStart = t − 一个季度）的信号。 */
const WINDOWED: ReadonlySet<AnySignalKind> = new Set<AnySignalKind>(['horizonDoublingDays', 'robotShipmentsPerYear']);
const COMPUTE_RENT_REASON = '算力租金是游戏层的量，世界线里没有对应的序列：只显示，不进似然';
/** SIGNAL_KINDS 以外的信号（每瓦算力）：旧存档的读数里没有这一项，跳过且不记 skipped。 */
const OPTIONAL_KINDS: ReadonlySet<AnySignalKind> = new Set<AnySignalKind>(ALL_SIGNAL_KINDS.filter((k) => !(SIGNAL_KINDS as readonly string[]).includes(k)));

function signalLabel(k: AnySignalKind): string {
  return k in SIGNAL_LABELS ? SIGNAL_LABELS[k as keyof typeof SIGNAL_LABELS].label : EXTRA_SIGNAL_LABELS[k as keyof typeof EXTRA_SIGNAL_LABELS].label;
}

function signalObsId(r: SignalReading, k: AnySignalKind): string {
  return `signal-${r.day}-${k}`;
}

interface Converted {
  obs: PanelObservation[];
  skipped: { id: string; reason: string }[];
}

function convertReadings(readings: readonly SignalReading[]): Converted {
  const obs: PanelObservation[] = [], skipped: { id: string; reason: string }[] = [];
  for (const r of readings) {
    for (const k of ALL_SIGNAL_KINDS) {
      const id = signalObsId(r, k), q = QUANTITY_BY_SIGNAL[k];
      if (q === null) { skipped.push({ id, reason: COMPUTE_RENT_REASON }); continue; }
      const v = r.values[k], sd = r.logSd[k];
      if (v === undefined && OPTIONAL_KINDS.has(k)) continue;
      if (!(v !== undefined && Number.isFinite(v) && v > 0)) { skipped.push({ id, reason: '读数不是有限的正数' }); continue; }
      if (!(sd !== undefined && Number.isFinite(sd) && sd > 0)) { skipped.push({ id, reason: '读数没有噪声（对数标准差不是正数），无法算似然' }); continue; }
      const o: PanelObservation = {
        id, quantity: q, t: r.t, value: v, logSd: sd, distribution: 'lognormal', role: 'reading',
        label: `${signalLabel(k)}（季度读数）`, source: '游戏内的季度信号（带噪声）', asOf: isoGameDate(r.day),
      };
      if (WINDOWED.has(k)) o.tStart = r.t - SIGNAL_INTERVAL_YEARS;
      obs.push(o);
    }
  }
  return { obs, skipped };
}

/**
 * 季度读数 → 面板的观测：每组读数的每种信号一条（算力租金除外；每瓦算力有就有），role = 'reading'，lognormal，logSd 取读数里记的那一组。
 * 每瓦算力的可观测量只在面板里有（calibrate.PanelOnlyQuantity），推演报告页的观测更新不认它。
 */
export function readingsToObservations(readings: readonly SignalReading[]): PanelObservation[] {
  return convertReadings(readings).obs;
}

/**
 * 粒子记录的量（每个记录周一行）：时间跨度、AI 用电、认知份额、研发提速、机器人年产、公开事件的状态位，（M5 P5）每瓦算力的
 * 累计进步 eff（这一周的状态值，OOM），和（M5 LKF）季度市场快照要的前沿算力进步 lnC/ln10、软件效率进步 lnS/ln10、这一周读数的 G，
 * 以及只在第 0 周有的“纯世界线向前一步的 G”（开局快照的推进速度；用不到或不是第 0 周时为 NaN）。
 */
const REC_H = 0, REC_P = 1, REC_COG = 2, REC_SPEED = 3, REC_PROD = 4, REC_EV = 5, REC_EFF = 6, REC_HW = 7, REC_SW = 8, REC_G = 9, REC_G1 = 10, REC_W = 11;
/** 预测器：观测量 → 用哪几列、怎么算。 */
const PRED_HORIZON = 0, PRED_DOUBLING = 1, PRED_SPEEDUP = 2, PRED_REVENUE = 3, PRED_POWER = 4, PRED_ROBOTS = 5, PRED_ROBOTS_POINT = 6, PRED_FPW = 7;

interface PlannedObs {
  pred: number;
  kernel: ObservationKernel;
  /** 记录行号：窗口终点、起点（没有窗口为 −1）。 */
  iT: number;
  iS: number;
  /** 窗口长度，年。 */
  years: number;
}
/** （M5 LKF）快照进似然的四项：前沿算力进步、软件效率进步（加性，OOM）、推进速度、全球 AI 用电（对数正态因子）。 */
const SNAP_HW = 0, SNAP_SW = 1, SNAP_RATE = 2, SNAP_POW = 3;
const SNAP_FIELDS = ['hardwareOOM', 'softwareOOM', 'dGdtPerYear', 'aiPowerGW'] as const;
const SNAP_VAR_FIELDS = ['varHw', 'varSw', 'varRate', 'varPower'] as const;
/** 各项冲击的标准差（markets.ts 写快照的同一组常数）。 */
const SNAP_SD = [MARKET_SHOCK_FRONTIER_SD_OOM, MARKET_SHOCK_FRONTIER_SD_OOM, MARKET_SHOCK_FRONTIER_RATE_SD, MARKET_SHOCK_POWER_SD];
const SNAP_RHO2 = MARKET_SHOCK_RHO * MARKET_SHOCK_RHO;
/** 相邻两份快照的方差与 AR(1) 递推对得上的相对容差（逐季递推与闭式 ρ^{2m} 只差舍入）。 */
const SNAP_VAR_TOL = 1e-9;

/**
 * （M5 LKF）一份季度市场快照里的一项（见文件头）：给定粒子，z = (y − 真值 + mu)/sdF（加性）或 (ln(y/真值) + mu)/sdF（对数正态）；
 * 对数似然 = −(z − rhoM·z_前)² · halfInvVar（链首没有 prev，rhoM 为 0）。
 */
interface PlannedSnap {
  /** SNAP_HW / SNAP_SW / SNAP_RATE / SNAP_POW。 */
  kind: number;
  /** 快照值。 */
  y: number;
  /** 冲击的标准差（乘过仪器倍数）σf。 */
  sdF: number;
  /** 期望修正：加性 σ²f²v·ln10/2，对数正态 σ²f²v/2。 */
  mu: number;
  /** 快照那一周的记录行；推进速度另要上一周的记录行 row1（快照在第 0 周时为 −1，改用这一行的 REC_G1）。 */
  row: number;
  row1: number;
  /** 链上的前一项（同一种冲击、更早的快照）；链首为 null。 */
  prev: PlannedSnap | null;
  rhoM: number;
  /** 1 / (2·条件方差)：链首是 1/(2v)，否则 1/(2(1 − ρ^{2m}))。 */
  halfInvVar: number;
}

interface PlannedGroup {
  /** 这组观测的周序号（第几次 step）与记录行号。 */
  week: number;
  row: number;
  obs: PlannedObs[];
  /** （M5 LKF）带在这组读数里的季度市场快照各项。 */
  snaps: PlannedSnap[];
  ids: string[];
  /** 这一周公开事件的状态位（PUBLIC_EVENT_KINDS）与观测了哪几位（不用公开事件时为 0）。 */
  evBits: number;
  evMask: number;
  /** 状态相符、不符时每位的对数似然 ln(1 − ε)、ln ε。 */
  evLnHit: number;
  evLnMiss: number;
}
interface Plan {
  /** 需要记录的周序号（升序）。 */
  weeks: number[];
  groups: PlannedGroup[];
  used: string[];
  skipped: { id: string; reason: string }[];
  /** 公开事件第一次公开的周序号（不用公开事件时为 null）。 */
  evWeek: Partial<Record<PublicEventKind, number>> | null;
  /** （M5 P5）读数里的外部输入时间线（没有任何读数带 exo 时为 null：纯世界线）。 */
  exo: ExoTable | null;
  /** 第 0 周到最后一组读数那一周之间没有外部输入记录、按纯世界线推的周数。 */
  exoMissing: number;
  /** （M5 LKF）开局快照的推进速度进了似然：第 0 周的记录要算 REC_G1。 */
  needG1: boolean;
}

/**
 * （M5 P5）外部输入时间线：第 k 周（k < n）世界步喂的 WorldExo 在 extra[k]、g[k]（frontierG，null 记 NaN），has[k] = 1 表示有记录；
 * 没有记录的周按纯世界线（不传 exo）。k ≥ n（最后一组读数之后，推算到终点时）沿用第 n − 1 周的值。
 */
interface ExoTable {
  n: number;
  extra: Float64Array;
  g: Float64Array;
  has: Uint8Array;
}

/**
 * 由读数里的 exo 段建表：一段是读数那一周 w 之前的 m 周 [w − m, w)。段落重叠时先到的（读数时刻在前的）为准，所以表的前缀只由
 * 前面的读数决定（增量缓存要它）。长度不合法、字符损坏、比 w 还长的段跳过（那几周当作没有记录）。
 */
function buildExoTable(sorted: readonly SignalReading[]): ExoTable | null {
  let n = 0;
  for (const r of sorted) {
    if (r.exo === undefined) continue;
    const w = weekOf(r.t), m = exoWeeks(r.exo);
    if (w >= 0 && m > 0 && m <= w && w > n) n = w;
  }
  if (n === 0) return null;
  const tab: ExoTable = { n, extra: new Float64Array(n), g: new Float64Array(n), has: new Uint8Array(n) };
  const te = new Float64Array(n), tg = new Float64Array(n);
  for (const r of sorted) {
    if (r.exo === undefined) continue;
    const w = weekOf(r.t), m = exoWeeks(r.exo);
    if (!(w >= 0 && m > 0 && m <= w)) continue;
    if (decodeExoInto(r.exo, te, tg, 0) !== m) continue;
    for (let i = 0; i < m; i++) {
      const k = w - m + i;
      if (tab.has[k] === 1) continue;
      tab.extra[k] = te[i]; tab.g[k] = tg[i]; tab.has[k] = 1;
    }
  }
  return tab;
}

/** 第 0 周到第 last 周之间（不含 last）没有外部输入记录的周数。 */
function exoMissingWeeks(tab: ExoTable | null, last: number): number {
  if (last <= 0) return 0;
  if (tab === null) return last;
  let c = 0;
  for (let k = 0; k < last; k++) if (k >= tab.n || tab.has[k] === 0) c++;
  return c;
}

/** 世界步 k 的外部输入写进 out 并返回它；没有记录（k < 0、没有表、这一周没记）时返回 undefined（纯世界线）。不分配内存。 */
function exoAt(tab: ExoTable | null, k: number, out: WorldExo): WorldExo | undefined {
  if (tab === null || k < 0) return undefined;
  const i = k < tab.n ? k : tab.n - 1;
  if (tab.has[i] === 0) return undefined;
  out.extraComputeRel = tab.extra[i];
  const g = tab.g[i];
  out.frontierG = Number.isNaN(g) ? null : g;
  return out;
}

/** 第 a 周与第 b 周的外部输入是否逐位相同（都没有记录也算相同）。 */
function sameExoAt(tab: ExoTable | null, a: number, b: number): boolean {
  const x = exoAt(tab, a, CMP_EXO_A), y = exoAt(tab, b, CMP_EXO_B);
  if (x === undefined || y === undefined) return x === y;
  return Object.is(x.extraComputeRel, y.extraComputeRel) && Object.is(x.frontierG, y.frontierG);
}

/** 两张表在第 0 … last − 1 周是否逐位相同（增量缓存：旧计划的粒子只用到这几周）。 */
function sameExoPrefix(a: ExoTable | null, b: ExoTable | null, last: number): boolean {
  for (let k = 0; k < last; k++) {
    const x = exoAt(a, k, CMP_EXO_A), y = exoAt(b, k, CMP_EXO_B);
    if (x === undefined || y === undefined) { if (x !== y) return false; continue; }
    if (!Object.is(x.extraComputeRel, y.extraComputeRel) || !Object.is(x.frontierG, y.frontierG)) return false;
  }
  return true;
}

/** 推进与记录用的共用对象（单线程；不分配）。 */
const STEP_EXO: WorldExo = { extraComputeRel: 0, frontierG: null };
const REC_EXO: WorldExo = { extraComputeRel: 0, frontierG: null };
const CMP_EXO_A: WorldExo = { extraComputeRel: 0, frontierG: null };
const CMP_EXO_B: WorldExo = { extraComputeRel: 0, frontierG: null };
const REC_D: WorldDerived = createDerived();
const G1_D: WorldDerived = createDerived();
const NO_STEP_OPTS: StepOptions = {};

/** 小数年 → 周序号；不在周边界上返回 −1。 */
function weekOf(t: number): number {
  const x = (t - T0) * STEPS_PER_YEAR, k = Math.round(x);
  return k >= 0 && Math.abs(x - k) < 1e-6 ? k : -1;
}

function predOf(o: PanelObservation): number {
  switch (o.quantity) {
    case 'horizonHours': return PRED_HORIZON;
    case 'horizonDoublingDays': return PRED_DOUBLING;
    case 'researchSpeedup': return PRED_SPEEDUP;
    case 'labRevenueUSDPerYear': return PRED_REVENUE;
    case 'aiPowerGW': return PRED_POWER;
    case 'robotShipmentsPerYear': return o.tStart === undefined ? PRED_ROBOTS_POINT : PRED_ROBOTS;
    case 'frontierFlopsPerWatt': return PRED_FPW;
    default: throw new Error(`信号面板不认识观测量 ${o.quantity}`);
  }
}

function sortReadings(readings: readonly SignalReading[]): SignalReading[] {
  return readings.slice().sort((a, b) => a.t - b.t || a.day - b.day);
}

/**
 * 观测计划：季度读数按周分组；用公开事件时（events 不为 null），每组再加上这一周各种公开事件的状态（全部种类都观测：
 * 没有公开 = 还没发生）。eps 是二元观测的误差概率。
 * 公开事件只在读数的那几周观测，不在事件公开的那一周另加一组：观测的时刻若由事件本身决定（“第 w 周公开”就在第 w 周加一组），
 * 却不同时用上“第 w − 1 周还没公开”，真世界线的事件总落在后验窗口的最晚一端，后验系统地偏（实测：事件多的世界线真参数的
 * 似然秩堆到 0.9 以上）；两头都用又把窗口收成一周，采样器跟不上。读数的时刻与事件无关，在这些时刻观测是一个干净的似然。
 * 两次读数之间公开的事件先只在界面上按日志显示（known），下一次读数起进似然。
 */
function buildPlan(readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null, eps: number): Plan {
  const sorted = sortReadings(readings);
  const { obs, skipped } = convertReadings(sorted);
  const weekSet = new Set<number>();
  const keep: { o: PanelObservation; w: number; ws: number }[] = [];
  for (const o of obs) {
    const w = weekOf(o.t), ws = o.tStart === undefined ? -1 : weekOf(o.tStart);
    if (w < 0 || (o.tStart !== undefined && (ws < 0 || ws >= w))) { skipped.push({ id: o.id, reason: '读数时刻不在世界层的周边界上（或窗口不合法）' }); continue; }
    weekSet.add(w);
    if (ws >= 0) weekSet.add(ws);
    keep.push({ o, w, ws });
  }
  // 公开事件：每种取最早的一周
  let evWeek: Partial<Record<PublicEventKind, number>> | null = null;
  if (events) {
    evWeek = {};
    for (const e of events) {
      const id = `public-${String(e.kind)}`;
      if (!(e.kind in EV_BIT)) { skipped.push({ id, reason: '不认识的公开事件' }); continue; }
      if (!(Number.isInteger(e.week) && e.week >= 0)) { skipped.push({ id, reason: '公开事件的周序号不合法' }); continue; }
      const w0 = evWeek[e.kind];
      if (w0 === undefined || e.week < w0) evWeek[e.kind] = e.week;
    }
  }
  const snapKeep = collectSnapshots(sorted, skipped);
  for (const { w, wr } of snapKeep) {
    weekSet.add(wr);
    weekSet.add(w);
    if (w >= 1) weekSet.add(w - 1);
  }
  const weeks = [...weekSet].sort((a, b) => a - b);
  const rowOf = new Map<number, number>();
  weeks.forEach((w, i) => rowOf.set(w, i));
  const evLnHit = Math.log(1 - eps), evLnMiss = Math.log(eps);
  const byWeek = new Map<number, PlannedGroup>();
  const group = (w: number): PlannedGroup => {
    let g = byWeek.get(w);
    if (!g) {
      let bits = 0;
      if (evWeek) for (const k of PUBLIC_EVENT_KINDS) { const ew = evWeek[k]; if (ew !== undefined && ew <= w) bits |= EV_BIT[k]; }
      g = { week: w, row: rowOf.get(w) as number, obs: [], snaps: [], ids: [], evBits: bits, evMask: evWeek ? EV_ALL : 0, evLnHit, evLnMiss };
      byWeek.set(w, g);
    }
    return g;
  };
  for (const { o, w, ws } of keep) {
    const g = group(w);
    g.obs.push({ pred: predOf(o), kernel: observationKernel(o), iT: rowOf.get(w) as number, iS: ws >= 0 ? (rowOf.get(ws) as number) : -1, years: o.t - (o.tStart ?? o.t) });
    g.ids.push(o.id);
  }
  const needG1 = planSnapshots(snapKeep, rowOf, group, skipped);
  const groups = [...byWeek.values()].sort((a, b) => a.week - b.week);
  const used: string[] = [];
  for (const g of groups) {
    if (g.evMask !== 0) g.ids.push(`public-${g.week}`);
    used.push(...g.ids);
  }
  const exo = buildExoTable(sorted);
  return { weeks, groups, used, skipped, evWeek, exo, exoMissing: exoMissingWeeks(exo, weeks.length > 0 ? weeks[weeks.length - 1] : 0), needG1 };
}

/** （M5 LKF）收下的一份快照：数据日期对应的世界层周 w，和带着它的那组读数的周 wr（w ≤ wr）。 */
interface SnapKeep {
  o: MarketSnapObs;
  w: number;
  wr: number;
}

function snapId(day: number, c: number): string {
  return `snap-${day}-${SNAP_FIELDS[c]}`;
}

/**
 * （M5 LKF）按读数的先后收快照：数据日期必须是非负整数、严格递增（重复或倒退的跳过），仪器倍数为正、方差非负有限，
 * 且取快照那一周不晚于带着它的读数那一周。只看前面的读数就能定下前面的部分，所以计划的前缀只由前缀的读数决定（增量缓存要它）。
 */
function collectSnapshots(sorted: readonly SignalReading[], skipped: { id: string; reason: string }[]): SnapKeep[] {
  const out: SnapKeep[] = [];
  let lastDay = -Infinity;
  for (const r of sorted) {
    if (r.snaps === undefined) continue;
    const wr = weekOf(r.t);
    for (const o of r.snaps) {
      const id = `snap-${String(o.day)}`;
      const varsOk = SNAP_VAR_FIELDS.every((k) => Number.isFinite(o[k]) && o[k] >= 0);
      if (!(Number.isInteger(o.day) && o.day >= 0 && Number.isFinite(o.shockMult) && o.shockMult > 0 && varsOk)) {
        skipped.push({ id, reason: '快照记录不合法（日期、仪器倍数或冲击方差）' });
        continue;
      }
      const w = snapshotWorldWeek(o.day);
      if (wr < 0 || w > wr) { skipped.push({ id, reason: '快照的日期晚于带着它的读数，或读数时刻不在周边界上' }); continue; }
      if (!(o.day > lastDay)) { skipped.push({ id, reason: '快照的数据日期重复或倒退' }); continue; }
      lastDay = o.day;
      out.push({ o, w, wr });
    }
  }
  return out;
}

/**
 * （M5 LKF）把收下的快照排成似然项，挂进带着它们的那组读数（group(wr)）；返回开局快照的推进速度是否进了似然（needG1）。
 * 每一项单独成链（同一种冲击、按数据日期）：方差为 0 的（真值对所有世界线都一样，冲击恰为 0）不进似然、断链；值不合法的跳过、
 * 不断链（下一份按隔了几次取快照接上）；与前一份隔的天数不是取快照间隔的正整数倍、或方差对不上 AR(1) 递推的断链，从这一份重新起头。
 */
function planSnapshots(
  keep: readonly SnapKeep[], rowOf: ReadonlyMap<number, number>, group: (w: number) => PlannedGroup, skipped: { id: string; reason: string }[],
): boolean {
  const last: (PlannedSnap | null)[] = [null, null, null, null];
  const lastDay = [0, 0, 0, 0], lastVar = [0, 0, 0, 0];
  let needG1 = false;
  for (const { o, w, wr } of keep) {
    const f = o.shockMult;
    for (let c = 0; c < SNAP_FIELDS.length; c++) {
      const y = o[SNAP_FIELDS[c]], v = o[SNAP_VAR_FIELDS[c]];
      if (!(v > 0)) { last[c] = null; continue; }
      const okY = Number.isFinite(y) && (c === SNAP_RATE ? y !== 0 : c === SNAP_POW ? y > 0 : true);
      if (!okY) { skipped.push({ id: snapId(o.day, c), reason: '快照值不是有限数（推进速度不能为 0，用电须为正）' }); continue; }
      let prev = last[c], rhoM = 0, condVar = v;
      if (prev !== null) {
        const m = (o.day - lastDay[c]) / MARKET_SNAPSHOT_INTERVAL_DAYS;
        const r2m = Number.isInteger(m) && m >= 1 ? Math.pow(SNAP_RHO2, m) : NaN;
        if (Math.abs(v - (r2m * lastVar[c] + 1 - r2m)) <= SNAP_VAR_TOL * Math.max(1, v)) { rhoM = Math.pow(MARKET_SHOCK_RHO, m); condVar = 1 - r2m; }
        else prev = null;
      }
      const sdF = SNAP_SD[c] * f;
      const mu = c === SNAP_HW || c === SNAP_SW ? (sdF * sdF * v * LN10) / 2 : (sdF * sdF * v) / 2;
      const row1 = c === SNAP_RATE && w >= 1 ? (rowOf.get(w - 1) as number) : -1;
      if (c === SNAP_RATE && w === 0) needG1 = true;
      const sp: PlannedSnap = { kind: c, y, sdF, mu, row: rowOf.get(w) as number, row1, prev, rhoM, halfInvVar: 1 / (2 * condVar) };
      const g = group(wr);   // 只在真有一项进似然时才建组（不凭空多出一组）
      g.snaps.push(sp);
      g.ids.push(snapId(o.day, c));
      last[c] = sp; lastDay[c] = o.day; lastVar[c] = v;
    }
  }
  return needG1;
}

/** 一条世界线（粒子）对一个观测的模型读数。 */
function predictRec(rec: ArrayLike<number>, o: PlannedObs): number {
  const t = o.iT * REC_W, s = o.iS * REC_W;
  switch (o.pred) {
    case PRED_HORIZON: return rec[t + REC_H];
    case PRED_DOUBLING: return cappedDoublingDays(rec[s + REC_H], rec[t + REC_H], o.years);
    case PRED_SPEEDUP: return rec[t + REC_SPEED];
    case PRED_REVENUE: return labRevenueFromCogShare(rec[t + REC_COG]);
    case PRED_POWER: return rec[t + REC_P];
    case PRED_ROBOTS: return windowMeanRate(rec[s + REC_PROD], rec[t + REC_PROD]);
    case PRED_FPW: return frontierFlopsPerWattFromEff(rec[t + REC_EFF]);
    default: return rec[t + REC_PROD];
  }
}

/**
 * （M5 LKF）一条世界线在快照那一周的真值（与游戏的 world.reading 同口径）：算力、软件进步取那一周记录的 lnC/ln10、lnS/ln10，
 * 用电取 REC_P；推进速度 = (这一周的 G − 上一周的 G) × 52，开局那份 = (纯世界线向前一步的 G − 第 0 周的 G) × 52。
 */
function snapPred(rec: ArrayLike<number>, sp: PlannedSnap): number {
  const t = sp.row * REC_W;
  switch (sp.kind) {
    case SNAP_HW: return rec[t + REC_HW];
    case SNAP_SW: return rec[t + REC_SW];
    case SNAP_POW: return rec[t + REC_P];
    default: return sp.row1 >= 0 ? (rec[t + REC_G] - rec[sp.row1 * REC_W + REC_G]) * STEPS_PER_YEAR : (rec[t + REC_G1] - rec[t + REC_G]) * STEPS_PER_YEAR;
  }
}

/** （M5 LKF）由快照值与粒子的真值反解出的标准化冲击 z（真值与快照异号、为 0 时是 NaN 或 ±∞）。 */
function snapZ(rec: ArrayLike<number>, sp: PlannedSnap): number {
  const pred = snapPred(rec, sp);
  return sp.kind === SNAP_HW || sp.kind === SNAP_SW ? (sp.y - pred + sp.mu) / sp.sdF : (Math.log(sp.y / pred) + sp.mu) / sp.sdF;
}

/** （M5 LKF）一项快照的对数似然（省略常数，≤ 0）：−(z − ρ^m·z_前)²/(2·条件方差)；反解不出（NaN）记 −∞。 */
function snapLogLik(rec: ArrayLike<number>, sp: PlannedSnap): number {
  const z = snapZ(rec, sp);
  const e = sp.prev === null ? z : z - sp.rhoM * snapZ(rec, sp.prev);
  const l = -e * e * sp.halfInvVar;
  return Number.isNaN(l) ? -Infinity : l;
}

function groupLogLik(rec: ArrayLike<number>, g: PlannedGroup): number {
  let s = 0;
  for (const o of g.obs) s += kernelLogLik(o.kernel, predictRec(rec, o));
  for (const sp of g.snaps) s += snapLogLik(rec, sp);
  if (g.evMask !== 0) {
    const miss = popcount((rec[g.row * REC_W + REC_EV] ^ g.evBits) & g.evMask);
    s += miss * g.evLnMiss + (popcount(g.evMask) - miss) * g.evLnHit;
  }
  return s;
}

// ============================================================================
// 粒子
// ============================================================================

interface Particle {
  /** 潜变量（不改写，可在重复的粒子之间共用）。 */
  z: Float64Array;
  p: WorldParams;
  /** 世界层状态：已推进 s.k 周。 */
  s: WorldState;
  /** 记录：第 r 个记录周的各量在 [r·REC_W, (r+1)·REC_W)。 */
  rec: number[];
  /** 各组观测的对数似然。 */
  ll: number[];
  /** −|z|²/2（先验的对数密度，省略常数）。 */
  lp0: number;
  /** 寒冬的公开状态（EV_WINTER_START、EV_WINTER_END 位）：每步按世界层的 inWinter 更新（与 events.ts 的 isWinter 同一口径）。 */
  ev: number;
  /**
   * 已经看过的有效算力 G 的最大值，OOM（推进与记录里算出的 G）：监管减速是否“本该已经触发”看它。纯世界线里 G 不减，它就是最近
   * 一次的 G（M5 P5 之前的 lastG）；带外部输入时 G 可以回落（玩家的在轨算力减少），所以取最大值。没看过为 −∞。
   */
  maxG: number;
  /** 寒冬状态已经看到第几周（推进过的最后一步、或记录过的那一周；没有为 −1）。精确移动里寒冬“已走过的部分”到这一周的时刻为止。 */
  kSeen: number;
}

function newParticle(z: Float64Array): Particle {
  let q = 0;
  for (let j = 0; j < z.length; j++) q += z[j] * z[j];
  const p = paramsFromLatent(z);
  return { z, p, s: initWorld(p), rec: [], ll: [], lp0: -0.5 * q, ev: 0, maxG: -Infinity, kSeen: -1 };
}

/** 已知参数的世界线（检验里的“真”世界线），不带潜变量。 */
function particleFromParams(p: WorldParams): Particle {
  return { z: new Float64Array(0), p, s: initWorld(p), rec: [], ll: [], lp0: 0, ev: 0, maxG: -Infinity, kSeen: -1 };
}

function copyParticle(a: Particle): Particle {
  return { z: a.z, p: a.p, s: cloneWorldState(a.s), rec: a.rec.slice(), ll: a.ll.slice(), lp0: a.lp0, ev: a.ev, maxG: a.maxG, kSeen: a.kSeen };
}

const P0_GW_START = DEFAULT_WORLD_START.p0GW;

/** stepParticle 算出的公开状态位：推进前（第 k 周）已经公开的事件。模块内共用，不分配。 */
let STEP_BITS = 0;

/** 第 k 周（已走 k 步的状态）已经公开的监管减速与里程碑位（events.ts 在世界层步进后的第二天检查，第 k 周公开的是前 k 步的结果）。 */
function preBits(s: WorldState): number {
  const ms = s.ms;
  return (s.govUntil !== null ? EV_GOV : 0) | (ms.AR !== undefined ? EV_AR : 0) | (ms.AGI !== undefined ? EV_AGI : 0) | (ms.COG50 !== undefined ? EV_COG50 : 0);
}

/** 按第 k 周的 inWinter 更新寒冬的公开状态（同一周看两次结果相同）。 */
function seeWinter(pt: Particle, inWinter: boolean, k: number, G: number): void {
  if (inWinter) pt.ev |= EV_WINTER_START;
  else if ((pt.ev & EV_WINTER_START) !== 0) pt.ev |= EV_WINTER_END;
  if (G > pt.maxG) pt.maxG = G;
  pt.kSeen = k;
}

/**
 * 推进粒子一周（第 k 步喂外部输入时间线的第 k 周，M5 P5），并算出第 k 周（推进前已走 k 步）公开的事件状态，写进 STEP_BITS：
 * 监管减速与里程碑看推进前的状态；寒冬看这一步的 inWinter（它就是 events.isWinter 在第 k 周的值：t_k 落在寒冬里且前 k 步还没到研发自动化）。
 */
function stepParticle(pt: Particle, tab: ExoTable | null): WorldDerived {
  const s = pt.s, k = s.k;
  const pre = preBits(s);
  const d = stepWorldInPlace(s, pt.p, exoAt(tab, k, STEP_EXO));
  seeWinter(pt, d.inWinter, k, d.G);
  STEP_BITS = pre | pt.ev;
  return d;
}

/**
 * 记一行：d 是第 k 周状态的推导量，bits 是第 k 周的公开状态位，eff 是第 k 周状态的 eff，g1 是纯世界线向前一步的 G
 * （只在第 0 周、且开局快照的推进速度进了似然时有值，否则 NaN）。
 */
function pushRec(pt: Particle, d: WorldDerived, bits: number, eff: number, g1: number): void {
  // 研究提速：v1.3.1 起 CES 口径，与世界层读数 observeWorld().researchSpeedup 同一个函数（d.lnLh、d.lnC 是第 k 周积分前的值）
  pt.rec.push(horizonHours(pt.p, d.G), P0_GW_START * Math.exp(d.lnP), d.aCog, researchSpeedup(pt.p, d.lnLh, d.mL, d.lnC), d.prod, bits, eff, d.lnC / LN10, d.lnS / LN10, d.G, g1);
}

/**
 * 不推进，记下粒子现在这一周（第 k 周）的读数：游戏里第 k 周的读数是 observeWorld(第 k 周的状态, 第 k − 1 步喂的外部输入)
 * （tick.stepWorldWeek 推进之后用同一个 EXO 读），所以这里用时间线的第 k − 1 周（第 0 周没有）。
 */
function recordNow(pt: Particle, tab: ExoTable | null, stats: SignalPanelStats | null, g1: number): void {
  const s = pt.s, k = s.k;
  const d = deriveWorld(s, pt.p, exoAt(tab, k - 1, REC_EXO), NO_STEP_OPTS, REC_D);
  seeWinter(pt, d.inWinter, k, d.G);
  pushRec(pt, d, preBits(s) | pt.ev, s.eff, g1);
  if (stats) stats.recordDerives++;
}

/**
 * （M5 LKF）开局快照的推进速度要的 G：起点状态按纯世界线（不带外部输入）走一步之后的 G，与 state.startReading 同一算法
 * （stepWorld 再 observeWorld）。用自己的推导缓冲；它会覆盖世界层共用的那份，所以要在 stepParticle 之前调。
 */
function pureG1(s: WorldState, p: WorldParams): number {
  const s1 = cloneWorldState(s);
  stepWorldInPlace(s1, p);
  return deriveWorld(s1, p, undefined, NO_STEP_OPTS, G1_D).G;
}

/**
 * 把粒子推进到记录了第 row 个记录周为止（返回推进的周数）。记录的量与游戏在同一时刻的读数相同（observeWorld 同一个 deriveWorld）。
 * M5 P5：记录的那一周不往后推（那一步要用的外部输入可能还在下一组读数里）；粒子停在最后一个记录周。还要接着往后走、且下一步的
 * 外部输入与记录用的相同（纯世界线总是如此）时，记录直接取这一步的推导量（与单独推导逐位相同，省一次推导）。
 */
function advanceTo(pt: Particle, plan: Plan, row: number, stats: SignalPanelStats | null = null): number {
  const weeks = plan.weeks, tab = plan.exo;
  let n = 0;
  while (pt.rec.length <= row * REC_W) {
    const r = pt.rec.length / REC_W, want = weeks[r];
    while (pt.s.k < want) { stepParticle(pt, tab); n++; }
    if (pt.s.k !== want) throw new Error('信号面板：粒子已经推进过了要记录的周');
    // （M5 LKF）开局快照的推进速度：第 0 周另算纯世界线向前一步的 G（计入推进的周数）
    let g1 = NaN;
    if (want === 0 && plan.needG1) { g1 = pureG1(pt.s, pt.p); n++; }
    if (r < row && sameExoAt(tab, want - 1, want)) {
      const eff = pt.s.eff;
      const d = stepParticle(pt, tab);
      n++;
      pushRec(pt, d, STEP_BITS, eff, g1);
    } else recordNow(pt, tab, stats, g1);
  }
  return n;
}

/**
 * 一条世界线的公开事件（检验里造“真”世界线的日志用）：推进到第 lastWeek 周，记下每种事件第一次公开的周序号。
 * 与粒子用同一个 stepParticle，所以口径一致；游戏里由 sim/selectors.signalPanelInput 读 events.publicWeeks（宣布时登记）。
 * readings 给出时按其中的外部输入时间线推进（M5 P5；测试与诊断用：真参数加游戏的时间线应逐周复现游戏的公开事件）。
 */
export function publicEventsOfWorld(p: WorldParams, lastWeek: number, readings: readonly SignalReading[] | null = null): PublicWorldEvent[] {
  const pt = particleFromParams(p);
  const tab = readings ? buildExoTable(sortReadings(readings)) : null;
  const out: PublicWorldEvent[] = [];
  let seen = 0;
  for (let k = 0; k <= lastWeek && seen !== EV_ALL; k++) {
    stepParticle(pt, tab);
    const fresh = STEP_BITS & ~seen;
    if (fresh === 0) continue;
    for (const kind of PUBLIC_EVENT_KINDS) if ((fresh & EV_BIT[kind]) !== 0) out.push({ kind, week: k });
    seen |= fresh;
  }
  return out;
}

// ============================================================================
// SMC
// ============================================================================

interface SmcState {
  seed: number;
  n: number;
  tuning: SignalPanelTuning;
  tuningKey: string;
  rng: Rng;
  pop: Particle[];
  logw: Float64Array;
  /** 已处理的读数（前缀判断用）与它们的观测计划。 */
  readings: SignalReading[];
  plan: Plan;
  groupsDone: number;
  /** 整组都不可用（所有粒子似然为 0）的观测组：不进目标分布。 */
  dropped: Set<number>;
  /** 自回归步长倍数的对数 ln λ（见 SignalPanelTuning.stepSpread）：只在每次移动结束后改，随缓存一起保留，所以增量与从头算逐位相同。 */
  lnStepMul: number;
  stats: SignalPanelStats;
}

function emptyPlan(): Plan {
  return { weeks: [], groups: [], used: [], skipped: [], evWeek: null, exo: null, exoMissing: 0, needG1: false };
}

function emptyStats(particles: number): SignalPanelStats {
  return {
    particles, groups: 0, temperSteps: 0, resamples: 0, moveRounds: 0, proposals: 0, accepted: 0, earlyRejected: 0,
    freeProposals: 0, freeAccepted: 0, freeRefreshes: 0, simulatedWeeks: 0, recordDerives: 0,
    localProposals: 0, localAccepted: 0, localDecorrelation: 0, moveCalls: 0, movesCapped: 0, movedFracSum: 0, stepMul: 1,
  };
}

function initSmc(seed: number, n: number, tuning: SignalPanelTuning): SmcState {
  const rng = createRng(deriveStreamSeed(seed, 'signalPanel'));
  const pop: Particle[] = [];
  for (let i = 0; i < n; i++) {
    const z = new Float64Array(LATENT_DIM);
    for (let j = 0; j < LATENT_DIM; j++) z[j] = gauss(rng);
    pop.push(newParticle(z));
  }
  return {
    seed, n, tuning, tuningKey: JSON.stringify(tuning), rng, pop, logw: new Float64Array(n), readings: [], plan: emptyPlan(), groupsDone: 0,
    dropped: new Set(), lnStepMul: 0, stats: emptyStats(n),
  };
}

function essOf(logw: ArrayLike<number>): number {
  return effectiveSampleSize(weightsFromLogLik(logw));
}

/** 目标的对数密度（省略常数）：先验 + 已完成各组 + β × 当前组。 */
function logTarget(st: SmcState, pt: Particle, g: number, beta: number): number {
  let s = pt.lp0;
  for (let h = 0; h < g; h++) if (!st.dropped.has(h)) s += pt.ll[h];
  return s + beta * pt.ll[g];
}

/** Cholesky 分解（下三角，行主序），对角加 jitter；遇到非正主元按极小正数处理。 */
function cholesky(a: Float64Array, d: number): Float64Array {
  const l = new Float64Array(d * d);
  for (let i = 0; i < d; i++) {
    for (let j = 0; j <= i; j++) {
      let s = a[i * d + j];
      for (let k = 0; k < j; k++) s -= l[i * d + k] * l[j * d + k];
      if (i === j) l[i * d + i] = Math.sqrt(s > CHOL_MIN_PIVOT ? s : CHOL_MIN_PIVOT);
      else l[i * d + j] = s / l[j * d + j];
    }
  }
  return l;
}
/** 协方差对角线加的小量（潜变量空间，先验方差是 1）与 Cholesky 的最小主元：防止粒子云在某一维塌成一点时分解失败。 */
const COV_JITTER = 1e-6;
const CHOL_MIN_PIVOT = 1e-12;

// ---- 不用推进世界层的精确移动（freeSweep）

const STALL = priorOf('stall', 'switchUniform');
const V_PRIOR = priorOf('v', 'lognormal');
const WINTER = priorOf('winter', 'bernoulli');
const WINTER_START = priorOf('winterStart', 'uniform');
const GOV = priorOf('gov', 'bernoulli');
const J_STALL = latentAt('stall'), J_V = latentAt('v');
const J_WINTER = latentAt('winter'), J_WINTER_START = latentAt('winterStart'), J_WINTER_LEN = latentAt('winterLen');
const J_GOV = latentAt('gov'), J_GOV_LEN = latentAt('govLen');
/** v 对数正态的对数标准差（与 rng.logn 同一口径）：z_v = (ln v − ln 中位)/σ_v。 */
const SD_LN_V = Math.log(V_PRIOR.p95 / V_PRIOR.p5) / (2 * Z95);
const LN_MEDIAN_V = Math.log(V_PRIOR.median);
/** 撞墙脊移动里“翻转开关”与“沿脊走撞墙倍数”各占一半。 */
const STALL_FLIP_PROB = 0.5;

/**
 * 对每个粒子做一遍不用推进世界层的精确移动（世界线到当前这一周逐位不变，所以各组似然不变）：
 * 1. 撞墙（v1.4 重推）：G_AR = max(下限, ℓ) × stall，ℓ = (L − logit a_R0)/v，L = logit 0.997。撞墙与 v 在世界层里只经 G_AR 出去
 *    （a_R(G) 也只经 G_AR）。翻转开关（新开关值按先验在另一侧重抽，倍数那一维不动），或沿脊随机游走倍数 s → s'；同时确定性地改 v，
 *    让 ℓ·s 不变：ℓ' = ℓ·s/s'，v' = (L − logit a_R0)/ℓ' = v·s'/s，即 z_v' = z_v + (ln s' − ln s)/σ_v（a_R0 不动）。
 *    这一步在 z_v 上是平移，而平移量只依赖撞墙那两维，所以整个映射（撞墙两维 + z_v）的雅可比行列式是 1（下三角、对角线全 1）；
 *    接受率 = 潜变量的先验之比（翻转时再乘另一侧的先验概率之比），似然之比恰为 1。v1.3.1 用 H_AR 时 ℓ 与 ln H_AR 成线性关系，
 *    雅可比是 s/s'；换成 v 后这一项没有了。ℓ ≤ 下限（封底）或 ℓ' ≤ 下限时这条脊不存在，不动。没撞墙时倍数那一维不起作用，按先验重抽。
 * 2. 寒冬：这条粒子的寒冬还没开始过时，(开关, 开始, 时长) 只要满足“已走过的每一步都不在寒冬里”（关着，或开始时刻晚于
 *    t_lim = min(最后一步的起点, 研发自动化)）就给出同一条轨迹，按这个条件下的先验重抽（Gibbs，总被接受）。
 * 3. 监管减速：还没触发时，(开关, 时长) 只要开关关着、或 G 还没到 G_AR − GOV_TRIGGER_OOM 就给出同一条轨迹，同样重抽。
 * 改过的粒子换一份新的潜变量（旧的可能与别的粒子共用）；参数重算，撞墙脊上动过时 G_AR 等派生门槛照抄旧值（逐位不变）。
 */
function freeSweep(st: SmcState): void {
  const { pop, rng, tuning: tu, stats } = st;
  for (let i = 0; i < pop.length; i++) {
    const pt = pop[i], p = pt.p;
    const z = Float64Array.from(pt.z);
    let changed = false, stallMoved = false;
    // 1. 撞墙脊（v1.4：ℓ = (L − logit a_R0)/v）
    const ell = arThresholdRaw(p);
    const uType = rng.next(), uA = rng.next(), xi = gauss(rng), logU = Math.log(rng.next());
    const onOld = p.stall !== STALL.off;
    if (!onOld && uType >= STALL_FLIP_PROB) {
      z[J_STALL + 1] = xi;              // 没撞墙：倍数那一维不起作用
      changed = true;
      stats.freeRefreshes++;
    } else if (ell > G_THRESHOLD_FLOOR) {
      stats.freeProposals++;
      const sOld = p.stall;
      let z1 = z[J_STALL], z2 = z[J_STALL + 1], sNew: number, logA = 0, ok = true;
      if (uType < STALL_FLIP_PROB) {
        if (onOld) {
          z1 = normQuantile(STALL.prob + (1 - STALL.prob) * uA);
          ok = normCdf(z1) >= STALL.prob;
          sNew = STALL.off;
          logA = Math.log((1 - STALL.prob) / STALL.prob);
        } else {
          z1 = normQuantile(STALL.prob * uA);
          ok = normCdf(z1) < STALL.prob;
          sNew = STALL.min + (STALL.max - STALL.min) * normCdf(z2);
          logA = Math.log(STALL.prob / (1 - STALL.prob));
        }
      } else {
        z2 = z[J_STALL + 1] + tu.stallStep * xi;
        sNew = STALL.min + (STALL.max - STALL.min) * normCdf(z2);
        logA = -0.5 * (z2 * z2 - z[J_STALL + 1] * z[J_STALL + 1]);
      }
      const ellNew = (ell * sOld) / sNew;
      if (ok && ellNew > G_THRESHOLD_FLOOR) {
        const zV = z[J_V] + (Math.log(sNew) - Math.log(sOld)) / SD_LN_V;   // v' = v·s'/s；雅可比 1，不加对数项
        logA += -0.5 * (zV * zV - z[J_V] * z[J_V]);
        if (Math.abs(zV) < Z_LIMIT && logU < logA) {
          z[J_STALL] = z1; z[J_STALL + 1] = z2; z[J_V] = zV;
          changed = true; stallMoved = true;
          stats.freeAccepted++;
        }
      }
    }
    // 2. 寒冬（这条粒子上还没开始过）：已经看过的最后一周 kSeen 的时刻为止都不在寒冬里（M5 P5 之前粒子在记录周之后还多走一步，
    //    那时用的是 k − 1；现在粒子停在记录周、记录时已看过这一周的 inWinter，两者是同一个时刻）
    let wantWinter: boolean | null = null, tLim = -Infinity;
    if ((pt.ev & EV_WINTER_START) === 0) {
      if (pt.kSeen >= 0) tLim = T0 + pt.kSeen / STEPS_PER_YEAR;
      const tAR = pt.s.ms.AR;
      if (tAR !== undefined && tAR < tLim) tLim = tAR;
      const fLim = Math.min(1, Math.max(0, (tLim - WINTER_START.min) / (WINTER_START.max - WINTER_START.min)));
      const pOn = WINTER.prob * (1 - fLim), pOff = 1 - WINTER.prob;
      const u0 = rng.next(), u1 = rng.next(), u2 = rng.next(), g1 = gauss(rng), g2 = gauss(rng);
      if (u0 * (pOn + pOff) < pOn) {
        z[J_WINTER] = normQuantile(WINTER.prob * u1);
        z[J_WINTER_START] = normQuantile(fLim + (1 - fLim) * u2);
        z[J_WINTER_LEN] = g1;
        wantWinter = true;
      } else {
        z[J_WINTER] = normQuantile(WINTER.prob + (1 - WINTER.prob) * u1);
        z[J_WINTER_START] = g1;
        z[J_WINTER_LEN] = g2;
        wantWinter = false;
      }
      changed = true;
    }
    // 3. 监管减速（这条粒子上还没触发）。M5 P5：粒子停在记录周、还没走这一步；开关打开且看过的 G 已到触发线时，这一步就会触发
    //    （M5 P5 之前粒子已走过这一步、govUntil 已设上），照旧不动。纯世界线里与之前逐位相同。
    let govMustBeOff = false, govRefreshed = false;
    const govThr = p.G_AR - GOV_TRIGGER_OOM;
    if (pt.s.govUntil === null && !(p.gov && pt.maxG >= govThr)) {
      govMustBeOff = pt.kSeen >= 0 && pt.maxG >= govThr;
      const u = rng.next(), g1 = gauss(rng), g2 = gauss(rng);
      z[J_GOV] = govMustBeOff ? normQuantile(GOV.prob + (1 - GOV.prob) * u) : g1;
      z[J_GOV_LEN] = g2;
      changed = true; govRefreshed = true;
    }
    if (!changed) continue;
    const q = paramsFromLatent(z);
    if (wantWinter !== null && (q.winter !== wantWinter || (wantWinter && !(q.winterStart > tLim)))) continue;   // 边界上的舍入：这次不动
    if (govMustBeOff && q.gov) continue;
    if (stallMoved) { q.G_AR = p.G_AR; q.G_AGI = p.G_AGI; q.G_ROB = p.G_ROB; q.G_ASI = p.G_ASI; }
    else if (q.G_AR !== p.G_AR) continue;                                // 不应发生：没走撞墙脊时 G_AR 逐位不变
    if (wantWinter !== null) stats.freeRefreshes++;
    if (govRefreshed) stats.freeRefreshes++;
    let qq = 0;
    for (let j = 0; j < z.length; j++) qq += z[j] * z[j];
    pop[i] = { z, p: q, s: pt.s, rec: pt.rec, ll: pt.ll, lp0: -0.5 * qq, ev: pt.ev, maxG: pt.maxG, kSeen: pt.kSeen };
  }
}

// ---- MH 的坐标 y（v1.4 重推）：与潜变量 z 相同，只是 v 那一维换成不封底的 AR 门槛 y_A = (L − logit a_R0)/v × stall
//      （L = logit 0.997；门槛下限之上就是 G_AR）。读数（研发提速）和公开事件（研发自动化）约束的是 G_AR，在 z 里它是 v、a_R0、
//      撞墙几维上的一条弯脊，在 y 里是一个坐标轴，按粒子云拟合的高斯提议走得开。y ↔ z 一一对应（d = L − logit a_R0 > 0、stall > 0、
//      y_A > 0）：v = d·stall/y_A，z_v = (ln v − ln 中位)/σ_v = (ln(d·stall) − ln y_A − ln 中位)/σ_v。z_v 只依赖 y_A 和别的维（a_R0、撞墙
//      在 y 里与 z 相同），所以雅可比行列式是 |∂z_v/∂y_A| = 1/(σ_v·y_A)，y 下的目标密度要乘它（对数省略常数 −ln σ_v：−ln y_A）。
//      y_A ≤ 0 的提议不可用。

/** 粒子在 y 坐标里的位置。 */
function yOf(pt: Particle): Float64Array {
  const y = Float64Array.from(pt.z);
  y[J_V] = arThresholdRaw(pt.p) * pt.p.stall;
  return y;
}

/** 雅可比的对数（省略常数 −ln σ_v）：−ln y_A，y_A = (L − logit a_R0)/v × stall。 */
function logJacY(p: WorldParams): number {
  return -Math.log(arThresholdRaw(p) * p.stall);
}

/** y → z（就地改 y 的 v 那一维），返回雅可比的对数；y_A ≤ 0 或 z_v 超出 ±Z_LIMIT 时返回 NaN（不可用的提议）。 */
function zFromY(y: Float64Array): number {
  const yA = y[J_V];
  if (!(yA > 0)) return NaN;
  y[J_V] = 0;
  const q = paramsFromLatent(y);                 // a_R0、stall 与 z_v 无关
  const d = LOGIT_AR_SHARE - Math.log(q.aR0 / (1 - q.aR0));
  const zV = (Math.log((d * q.stall) / yA) - LN_MEDIAN_V) / SD_LN_V;
  if (!(Math.abs(zV) < Z_LIMIT)) return NaN;
  y[J_V] = zV;
  return -Math.log(yA);
}

/**
 * 重采样之后的移动：先做 tu.freeSweeps 遍精确移动，再做若干轮 MH。提议在 y 坐标里，以粒子云的均值 μ、协方差 Σ 为准，
 * ρ 按 tu.rhos 轮流：ρ = 0 是独立提议 (1−p)·N(μ, c²Σ) + p·N(μ, c_w²Σ)；ρ > 0 是自回归提议 y' = μ + ρ(y − μ) + √(1−ρ²)·c·Lξ
 * （对 N(μ, c²Σ) 可逆）。目标 = 先验 × 已有观测 × 当前组^β（y 坐标下再乘雅可比）。每轮 MH 之前再做一遍精确移动。
 * 一个粒子累计的去相关量（独立提议被接受记 1，自回归提议被接受记 1 − ρ²）到 1 算“动过”；动过的比例到 movedTarget 就停。
 * M4 包 P：自回归提议的步长 √(1 − ρ²) 乘 λ = e^{st.lnStepMul}（按 tu.stepSpread 再随机取三档之一；不超过 1），有效
 * ρ = √(1 − s²)。λ 在这次移动里不变，移动结束后按各档的平均去相关量调（见 SignalPanelTuning.stepSpread）。SMC 里用上一代
 * 粒子群定提议，不破坏各次移动的不变分布；μ、Σ 本来就取自当前粒子群。
 */
function moveParticles(st: SmcState, g: number, beta: number): void {
  const { n, rng, tuning: tu, plan } = st;
  const pop = st.pop;
  const D = LATENT_DIM;
  const stepMul = Math.exp(st.lnStepMul), spread = tu.stepSpread;
  let localProp = 0, localAcc = 0;
  /** 按平方跳跃距离自适应时三档步长（λe^{−δ}、λ、λe^{δ}）各自的提议数与去相关量之和。 */
  const armProp = [0, 0, 0], armDecor = [0, 0, 0];
  for (let k = 0; k < tu.freeSweeps; k++) freeSweep(st);
  // 粒子云在 y 坐标里的均值与协方差（重采样之后等权）
  let Y = pop.map(yOf);
  const mu = new Float64Array(D);
  for (const y of Y) for (let j = 0; j < D; j++) mu[j] += y[j];
  for (let j = 0; j < D; j++) mu[j] /= n;
  const cov = new Float64Array(D * D);
  for (const y of Y) {
    for (let a = 0; a < D; a++) {
      const da = y[a] - mu[a];
      for (let b = 0; b <= a; b++) cov[a * D + b] += da * (y[b] - mu[b]);
    }
  }
  const denom = Math.max(1, n - 1);
  for (let a = 0; a < D; a++) {
    for (let b = 0; b <= a; b++) { cov[a * D + b] /= denom; cov[b * D + a] = cov[a * D + b]; }
    cov[a * D + a] += COV_JITTER;
  }
  const L = cholesky(cov, D);
  const tmp = new Float64Array(D);
  const lnS = Math.log(tu.scale), lnW = Math.log(tu.wideScale);
  const lnPn = Math.log(1 - tu.wideProb), lnPw = tu.wideProb > 0 ? Math.log(tu.wideProb) : -Infinity;
  /** 马氏距离的平方 (y − μ)ᵀ Σ⁻¹ (y − μ)。 */
  const maha2 = (y: Float64Array): number => {
    for (let a = 0; a < D; a++) {
      let s = y[a] - mu[a];
      for (let b = 0; b < a; b++) s -= L[a * D + b] * tmp[b];
      tmp[a] = s / L[a * D + a];
    }
    let m2 = 0;
    for (let a = 0; a < D; a++) m2 += tmp[a] * tmp[a];
    return m2;
  };
  /** 独立提议在马氏距离平方 m2 处的对数密度（省略各点共同的常数）。 */
  const logqInd = (m2: number): number => {
    const l1 = lnPn - D * lnS - (0.5 * m2) / (tu.scale * tu.scale);
    if (!(tu.wideProb > 0)) return l1;
    const l2 = lnPw - D * lnW - (0.5 * m2) / (tu.wideScale * tu.wideScale);
    const mx = l1 > l2 ? l1 : l2;
    return mx + Math.log(Math.exp(l1 - mx) + Math.exp(l2 - mx));
  };
  const cur = new Float64Array(n), curM = new Float64Array(n);
  const refresh = (): void => {
    for (let i = 0; i < n; i++) {
      cur[i] = logTarget(st, pop[i], g, beta) + logJacY(pop[i].p);
      curM[i] = maha2(Y[i]);
    }
  };
  refresh();
  const mixed = new Float64Array(n);
  let movedCount = 0;
  const xi = new Float64Array(D);
  const rounds = beta < 1 ? Math.min(tu.movesMax, tu.movesTemperMax) : tu.movesMax;
  let ran = 0;
  for (let m = 0; m < rounds; m++) {
    if (m >= tu.movesMin && movedCount >= tu.movedTarget * n) break;
    if (m > 0 && tu.freeSweeps > 0) {
      for (let k = 0; k < tu.freeSweeps; k++) freeSweep(st);
      Y = pop.map(yOf);
      refresh();
    }
    st.stats.moveRounds++;
    ran++;
    const rho0 = tu.rhos.length > 0 ? tu.rhos[m % tu.rhos.length] : 0;
    const local = rho0 > 0;
    const keep0 = Math.sqrt(1 - rho0 * rho0);
    for (let i = 0; i < n; i++) {
      // 随机数先全部抽完（与是否提前拒绝无关）。
      for (let j = 0; j < D; j++) xi[j] = gauss(rng);
      const wide = rng.next() < tu.wideProb;
      const logU = Math.log(rng.next());
      const c = wide ? tu.wideScale : tu.scale;
      // 自回归提议的步长：乘 λ（λ = 1 且不分档时与包 S 逐位相同）；按平方跳跃距离自适应时再随机取一档 e^{(arm−1)·δ}
      // （档与粒子状态无关，各档都是合法的 MH 核，混合起来仍然合法）。步长到 1 即独立提议 N(μ, c²Σ)，下面的密度比照样成立。
      let rho = rho0, keep = keep0, arm = 1;
      if (local) {
        if (spread > 0) arm = Math.min(2, Math.floor(3 * rng.next()));
        const mul = arm === 1 ? stepMul : stepMul * Math.exp((arm - 1) * spread);
        if (mul !== 1) { keep = Math.min(1, mul * keep0); rho = Math.sqrt(1 - keep * keep); }
      }
      const yi = Y[i];
      const y = new Float64Array(D);
      for (let a = 0; a < D; a++) {
        let s = 0;
        for (let b = 0; b <= a; b++) s += L[a * D + b] * xi[b];
        y[a] = mu[a] + rho * (yi[a] - mu[a]) + keep * c * s;
      }
      st.stats.proposals++;
      if (local) { localProp++; armProp[arm]++; }
      const mNew = maha2(y);
      // 提议密度之比：ρ = 0 用独立提议的混合密度；ρ > 0 用这一支高斯 N(μ, c²Σ)（自回归提议对它可逆）。
      const lqRatio = rho === 0 ? logqInd(mNew) - logqInd(curM[i]) : (0.5 * (curM[i] - mNew)) / (c * c);
      // 接受 ⇔ logπ_y(y') > 门槛；logπ_y(y') = −|z'|²/2 + 雅可比 + Σ 各组对数似然（每项 ≤ 0），只会越加越小。
      const thr = logU + cur[i] + lqRatio;
      const yNew = Float64Array.from(y);
      const z = y;
      const jac = zFromY(z);
      if (Number.isNaN(jac)) { st.stats.earlyRejected++; continue; }
      let q2 = 0;
      for (let a = 0; a < D; a++) q2 += z[a] * z[a];
      let acc = -0.5 * q2 + jac;
      if (!(acc > thr)) { st.stats.earlyRejected++; continue; }
      const prop = newParticle(z);
      let ok = true;
      for (let h = 0; h <= g; h++) {
        st.stats.simulatedWeeks += advanceTo(prop, plan, plan.groups[h].row, st.stats);
        const l = groupLogLik(prop.rec, plan.groups[h]);
        prop.ll.push(l);
        if (st.dropped.has(h)) continue;
        acc += h < g ? l : beta * l;
        if (!(acc > thr)) { ok = false; break; }
      }
      if (!ok) { st.stats.earlyRejected++; continue; }
      pop[i] = prop;
      Y[i] = yNew;
      cur[i] = acc;
      curM[i] = mNew;
      st.stats.accepted++;
      const decor = 1 - rho * rho;
      if (local) { localAcc++; armDecor[arm] += decor; st.stats.localDecorrelation += decor; }
      if (mixed[i] < 1) { mixed[i] += decor; if (mixed[i] >= 1) movedCount++; }
    }
  }
  const stats = st.stats;
  stats.moveCalls++;
  if (ran >= rounds) stats.movesCapped++;
  stats.movedFracSum += movedCount / n;
  stats.localProposals += localProp;
  stats.localAccepted += localAcc;
  // 下一次移动的步长倍数：只由这次（上一代）粒子群的表现定
  const lo = Math.log(tu.stepMulMin), hi = Math.log(tu.stepMulMax);
  if (spread > 0 && armProp[0] > 0 && armProp[1] > 0 && armProp[2] > 0) {
    // 每个提议平均带来的去相关量（被接受时记 1 − ρ²，即平方跳跃距离按 Σ 归一）最大的那一档，λ 往它挪半档
    let best = 1, bestE = armDecor[1] / armProp[1];
    for (const a of [0, 2]) { const e = armDecor[a] / armProp[a]; if (e > bestE) { best = a; bestE = e; } }
    st.lnStepMul = Math.min(hi, Math.max(lo, st.lnStepMul + 0.5 * (best - 1) * spread));
  } else if (tu.targetAccept > 0 && localProp > 0) {
    st.lnStepMul = Math.min(hi, Math.max(lo, st.lnStepMul + tu.adaptGain * (localAcc / localProp - tu.targetAccept)));
  }
  stats.stepMul = Math.exp(st.lnStepMul);
}

/** 把第 g 组观测加进来：推进、算似然、自适应回火（必要时分步）、重采样、移动。 */
function addGroup(st: SmcState, g: number): void {
  const { n, plan, tuning: tu } = st;
  const grp = plan.groups[g];
  for (const pt of st.pop) {
    st.stats.simulatedWeeks += advanceTo(pt, plan, grp.row, st.stats);
    pt.ll[g] = groupLogLik(pt.rec, grp);
  }
  let maxInc = -Infinity;
  for (const pt of st.pop) if (pt.ll[g] > maxInc) maxInc = pt.ll[g];
  if (maxInc === -Infinity || Number.isNaN(maxInc)) { st.dropped.add(g); return; }
  st.stats.groups++;
  const target = tu.essFraction * n;
  const inc = new Float64Array(n);
  const trial = new Float64Array(n);
  let beta = 0, steps = 0;
  while (beta < 1) {
    // 增量权重按当前粒子取：重采样、移动之后 st.pop[i] 已是另一条粒子。
    for (let i = 0; i < n; i++) inc[i] = st.pop[i].ll[g];
    const essAt = (b: number): number => {
      for (let i = 0; i < n; i++) trial[i] = st.logw[i] + (b - beta) * inc[i];
      return essOf(trial);
    };
    let next = 1;
    if (steps < tu.maxTemperSteps && essAt(1) < target) {
      let lo = beta, hi = 1;
      for (let it = 0; it < BISECTION_STEPS; it++) {
        const mid = 0.5 * (lo + hi);
        if (essAt(mid) < target) hi = mid; else lo = mid;
      }
      next = Math.max(lo, beta + MIN_BETA_STEP);
      if (next > 1) next = 1;
    }
    steps++;
    st.stats.temperSteps++;
    for (let i = 0; i < n; i++) st.logw[i] += (next - beta) * inc[i];
    beta = next;
    const w = weightsFromLogLik(st.logw);
    if (effectiveSampleSize(w) < target || beta < 1) {
      st.stats.resamples++;
      const idx = systematicResample(w, n, (st.rng.next() * 4294967296) | 0);
      const old = st.pop;
      st.pop = Array.from(idx, (k) => copyParticle(old[k]));
      st.logw = new Float64Array(n);
      moveParticles(st, g, beta);
    }
  }
}
/** 回火步长的二分次数与最小步长。 */
const BISECTION_STEPS = 50;
const MIN_BETA_STEP = 1e-6;

/** 新读数是否以已处理的读数为前缀（逐位比较；M5 P5 起含每瓦算力与外部输入时间线，M5 LKF 起含季度市场快照）。 */
function sameReading(a: SignalReading, b: SignalReading): boolean {
  if (a.day !== b.day || !Object.is(a.t, b.t) || a.exo !== b.exo) return false;
  for (const k of ALL_SIGNAL_KINDS) if (!Object.is(a.values[k], b.values[k]) || !Object.is(a.logSd[k], b.logSd[k])) return false;
  return sameSnaps(a.snaps, b.snaps);
}

/** 快照记录的每个字段（MarketSnapObs）。 */
const SNAP_OBS_KEYS: readonly (keyof MarketSnapObs)[] = [
  'day', 'hardwareOOM', 'softwareOOM', 'dGdtPerYear', 'aiPowerGW', 'shockMult', 'varHw', 'varSw', 'varRate', 'varPower',
];

function sameSnaps(a: readonly MarketSnapObs[] | undefined, b: readonly MarketSnapObs[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) for (const k of SNAP_OBS_KEYS) if (!Object.is(a[i][k], b[i][k])) return false;
  return true;
}

/**
 * 旧计划是否是新计划的前缀：记录周、各组（周、读数条数、快照项数、公开事件的状态位）逐个相同；（M5 P5）旧计划的粒子用到的外部输入
 * （第 0 周到最后一个记录周之前）逐位相同；（M5 LKF）已有记录时，第 0 周记不记纯世界线向前一步的 G 也要相同。
 */
function isPrefixPlan(a: Plan, b: Plan): boolean {
  if (a.weeks.length > b.weeks.length || a.groups.length > b.groups.length) return false;
  if (a.weeks.length > 0 && a.needG1 !== b.needG1) return false;
  for (let i = 0; i < a.weeks.length; i++) if (a.weeks[i] !== b.weeks[i]) return false;
  for (let i = 0; i < a.groups.length; i++) {
    const x = a.groups[i], y = b.groups[i];
    if (x.week !== y.week || x.obs.length !== y.obs.length || x.snaps.length !== y.snaps.length || x.evBits !== y.evBits || x.evMask !== y.evMask) return false;
  }
  return sameExoPrefix(a.exo, b.exo, a.weeks.length > 0 ? a.weeks[a.weeks.length - 1] : 0);
}

let CACHE: SmcState | null = null;

function fullTuning(opts: SignalPanelOptions): SignalPanelTuning {
  return { ...DEFAULT_TUNING, ...(opts.tuning ?? {}) };
}

/** 处理到观测的末尾（能用缓存就接着算），返回 SMC 状态。 */
function runSmc(seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null, opts: SignalPanelOptions): SmcState {
  const n = opts.candidates ?? SIGNAL_PANEL_CANDIDATES;
  const tuning = fullTuning(opts);
  const sorted = sortReadings(readings);
  const plan = buildPlan(sorted, events, tuning.eventEps);
  let st: SmcState | null = null;
  const c = opts.noCache ? null : CACHE;
  if (c && c.seed === seed && c.n === n && c.tuningKey === JSON.stringify(tuning) && c.readings.length <= sorted.length
    && c.readings.every((r, i) => sameReading(r, sorted[i])) && isPrefixPlan(c.plan, plan)) st = c;
  if (!st) st = initSmc(seed, n, tuning);
  st.plan = plan;
  st.readings = sorted;
  for (let g = st.groupsDone; g < plan.groups.length; g++) addGroup(st, g);
  st.groupsDone = plan.groups.length;
  if (!opts.noCache) CACHE = st;
  return st;
}

// ============================================================================
// 区间
// ============================================================================

const PRIOR_BY_KEY = new Map(PRIORS.map((s) => [s.key, s]));

function paramValue(p: WorldParams, k: ParamKey): number {
  const v = p[k];
  return typeof v === 'boolean' ? (v ? 1 : 0) : v;
}

/** 每个粒子推算到终点的结果：里程碑日期，和寒冬、监管减速是否真的起作用（1 / 0）。 */
interface Projection {
  ms: Record<string, Float64Array>;
  winterEff: Uint8Array;
  govEff: Uint8Array;
}

/**
 * 寒冬在一条世界线上是否起作用：旗标打开，且已经开始过，或开始时刻不晚于研发自动化那一步（世界层的 inWinter 要求
 * 研发自动化还没发生；研发自动化那一步的起点 tAR 在整数时钟上，所以“第一个不早于开始时刻的步 ≤ tAR”⇔ 开始时刻 ≤ tAR）。
 * tAR 是推算到终点的研发自动化时刻（终点前没发生为 +∞：寒冬开始时刻的先验上限远早于终点）。
 */
export function winterTakesEffect(p: WorldParams, started: boolean, tAR: number): boolean {
  return p.winter && (started || p.winterStart <= tAR);
}

/**
 * 每个粒子的里程碑日期与开关是否起作用（推算到 horizonT；已经发生的直接读）。不改粒子。共用潜变量的粒子（重采样出的副本）
 * 轨迹相同，只算一次。推算在三个里程碑都发生后停下：监管减速在 G 到 G_AR − GOV_TRIGGER_OOM 时触发，不晚于研发自动化，
 * 所以停下时它触发与否已经定了。
 */
function projectParticles(pop: readonly Particle[], horizonT: number, tab: ExoTable | null): Projection {
  const ms: Record<string, Float64Array> = {};
  for (const k of PANEL_MILESTONES) ms[k] = new Float64Array(pop.length);
  const winterEff = new Uint8Array(pop.length), govEff = new Uint8Array(pop.length);
  const first = new Map<Float64Array, number>();
  pop.forEach((pt, i) => {
    const j = first.get(pt.z);
    if (j !== undefined) {
      for (const k of PANEL_MILESTONES) ms[k][i] = ms[k][j];
      winterEff[i] = winterEff[j]; govEff[i] = govEff[j];
      return;
    }
    first.set(pt.z, i);
    let s = pt.s;
    const done = (): boolean => PANEL_MILESTONES.every((k) => s.ms[k] !== undefined);
    if (!done() && s.t < horizonT) {
      s = cloneWorldState(pt.s);
      // M5 P5：外部输入按时间线；最后一组读数之后沿用最后一周的值（exoAt）
      while (s.t < horizonT && !done()) stepWorldInPlace(s, pt.p, exoAt(tab, s.k, STEP_EXO));
    }
    for (const k of PANEL_MILESTONES) ms[k][i] = s.ms[k] ?? Infinity;
    winterEff[i] = winterTakesEffect(pt.p, (pt.ev & EV_WINTER_START) !== 0, s.ms.AR ?? Infinity) ? 1 : 0;
    govEff[i] = s.govUntil !== null ? 1 : 0;
  });
  return { ms, winterEff, govEff };
}

/** 只在研发自动化之前发生的开关：研发自动化公开时还没公开的，以后也不会公开（世界层的寒冬要求还没到研发自动化，监管减速的触发点在它之前）。 */
const BEFORE_AR_SWITCHES: ReadonlySet<string> = new Set(['winter', 'gov']);

/**
 * 已公开的里程碑与开关（公开事件定下的，不靠推断）：on = 已经发生的开关；off = 研发自动化已公开、自己还没公开的寒冬与监管减速
 * （不会再来，起作用的概率是 0）。
 */
function knownFromEvents(evWeek: Partial<Record<PublicEventKind, number>> | null): { ms: Partial<Record<string, number>>; on: Set<string>; off: Set<string> } {
  const ms: Partial<Record<string, number>> = {}, on = new Set<string>(), off = new Set<string>();
  if (!evWeek) return { ms, on, off };
  for (const k of PANEL_MILESTONES) {
    const w = evWeek[k as PublicEventKind];
    if (w !== undefined) ms[k] = publicMilestoneDate(w);
  }
  if (evWeek.winterStart !== undefined || evWeek.winterEnd !== undefined) on.add('winter');
  if (evWeek.govStart !== undefined) on.add('gov');
  if (evWeek.AR !== undefined) for (const k of BEFORE_AR_SWITCHES) if (!on.has(k)) off.add(k);
  return { ms, on, off };
}

interface Summary {
  intervals: ParamInterval[];
  ess: number;
  weights: Float64Array;
  /** 每个粒子的里程碑日期（PIT 用）。 */
  ms: Record<string, Float64Array>;
  /** 寒冬、监管减速旗标打开的后验概率（M4 包 P 之前面板显示的口径，已公开的记 1；检验里对照用）。 */
  pWinterFlag: number;
  pGovFlag: number;
}

/**
 * 区间。knownUpTo：第几周为止公开的事件按日志直接显示（游戏里是输入的全部事件，包括最近一次读数之后才公开、还没进似然的；
 * 检验逐年汇总时是那一年的年末）。
 */
function summarize(st: SmcState, horizonT: number, knownUpTo: number): Summary {
  const w = weightsFromLogLik(st.logw);
  const [qLo, qHi] = SIGNAL_PANEL_INTERVAL;
  const qs = [qLo, 0.5, qHi];
  const intervals: ParamInterval[] = [];
  for (const k of PANEL_PARAMS) {
    const spec = PRIOR_BY_KEY.get(k);
    const [lo, mid, hi] = weightedQuantiles(st.pop.map((pt) => paramValue(pt.p, k)), w, qs);
    intervals.push({ key: k, label: spec?.label ?? k, unit: spec?.unit ?? '', kind: 'param', lo, mid, hi });
  }
  let evDone: Partial<Record<PublicEventKind, number>> | null = null;
  if (st.plan.evWeek) {
    evDone = {};
    for (const k of PUBLIC_EVENT_KINDS) { const ew = st.plan.evWeek[k]; if (ew !== undefined && ew <= knownUpTo) evDone[k] = ew; }
  }
  const known = knownFromEvents(evDone);
  const proj = projectParticles(st.pop, horizonT, st.plan.exo);
  const ms = proj.ms;
  let pWinterFlag = 0, pGovFlag = 0;
  for (const k of PANEL_SWITCHES) {
    const spec = PRIOR_BY_KEY.get(k);
    const off = spec && spec.kind === 'switchUniform' ? spec.off : 0;
    const eff = k === 'winter' ? proj.winterEff : k === 'gov' ? proj.govEff : null;
    let pOn = 0, pFlag = 0;
    if (known.on.has(k)) { pOn = 1; pFlag = 1; }
    else {
      st.pop.forEach((pt, i) => {
        if (paramValue(pt.p, k) !== off) pFlag += w[i];
        if (eff !== null && eff[i] === 1) pOn += w[i];
      });
      if (eff === null) pOn = pFlag;
      if (known.off.has(k)) pOn = 0;
    }
    if (k === 'winter') pWinterFlag = pFlag; else if (k === 'gov') pGovFlag = pFlag;
    const iv: ParamInterval = { key: k, label: spec?.label ?? k, unit: '概率', kind: 'switch', lo: pOn, mid: pOn, hi: pOn };
    if (known.on.has(k) || known.off.has(k)) iv.known = true;
    intervals.push(iv);
  }
  for (const k of PANEL_MILESTONES) {
    const label = PANEL_MILESTONE_NAMES[k] ?? k;
    const kt = known.ms[k];
    if (kt !== undefined) {
      intervals.push({ key: k, label, unit: '年', kind: 'milestone', lo: kt, mid: kt, hi: kt, known: true });
      continue;
    }
    const [lo, mid, hi] = weightedQuantiles(ms[k], w, qs);
    intervals.push({ key: k, label, unit: '年', kind: 'milestone', lo, mid, hi });
  }
  return { intervals, ess: effectiveSampleSize(w), weights: w, ms, pWinterFlag, pGovFlag };
}

// ============================================================================
// 对外接口
// ============================================================================

/**
 * 候选世界线（同一局固定）：SMC 的初始粒子，也就是由主种子派生的 n 组先验抽样，推进到 SIGNAL_PANEL_HORIZON_T。
 * 界面可以拿它画“还没有读数时”的先验扇形；后验不需要它（粒子会在推断中移动）。
 */
export function candidateEnsemble(seed: number, n: number = SIGNAL_PANEL_CANDIDATES): Ensemble {
  const rng = createRng(deriveStreamSeed(seed, 'signalPanel'));
  const params: WorldParams[] = [];
  const z = new Float64Array(LATENT_DIM);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < LATENT_DIM; j++) z[j] = gauss(rng);
    params.push(paramsFromLatent(z));
  }
  return simulateEnsemble(params, { tEnd: SIGNAL_PANEL_HORIZON_T });
}

/**
 * 信号面板：隐藏参数与关键里程碑的可信区间。纯函数（模块内的缓存只省时间，不改结果）。
 * events：日志里公开的世界线事件（sim/selectors.signalPanelInput 给出；全部种类都当作已观测，没有列出 = 还没公开）；
 * null 表示只用季度读数（对照用）。
 */
export function signalPosterior(
  seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null = null, opts: SignalPanelOptions = {},
): SignalPanelResult {
  const st = runSmc(seed, readings, events, opts);
  const { intervals, ess } = summarize(st, SIGNAL_PANEL_HORIZON_T, Infinity);
  const skipped = st.plan.skipped.slice();
  for (const g of st.dropped) for (const id of st.plan.groups[g].ids) skipped.push({ id, reason: '所有候选世界线都与这组观测不相容，整组没有用上' });
  const used = st.plan.groups.flatMap((g, i) => (st.dropped.has(i) ? [] : g.ids));
  return {
    intervals, ess, lowEss: ess < Math.max(ESS_WARN_MIN, ESS_WARN_FRACTION * st.n), used, skipped, stats: { ...st.stats },
    exoMissingWeeks: st.plan.exoMissing,
  };
}

/** 后验粒子的参数与权重（不推算里程碑；测试与诊断用）。与 signalPosterior 共用缓存与算法。 */
export function signalPosteriorSamples(
  seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null = null, opts: SignalPanelOptions = {},
): { params: WorldParams[]; weights: Float64Array; stats: SignalPanelStats } {
  const st = runSmc(seed, readings, events, opts);
  return { params: st.pop.map((pt) => pt.p), weights: weightsFromLogLik(st.logw), stats: { ...st.stats } };
}

/**
 * 测试与诊断（M5 P5）：参数 p 的世界线在各组读数那一周的模型真值（面板似然里用的同一个预测，与 sim/signals.trueSignalValues 同口径；
 * 算力租金没有）。useExo = true 时按读数里的外部输入时间线推进（真参数应逐位复现游戏的真值），false 时按纯世界线。
 * 按读数的游戏日给出。
 */
export function modelSignalValues(
  p: WorldParams, readings: readonly SignalReading[], useExo = true,
): { day: number; values: Partial<Record<AnySignalKind, number>> }[] {
  const plan = buildPlan(readings, null, SIGNAL_PANEL_EVENT_EPS);
  if (!useExo) plan.exo = null;
  const pt = particleFromParams(p);
  const byDay = new Map<number, Partial<Record<AnySignalKind, number>>>();
  for (const g of plan.groups) {
    advanceTo(pt, plan, g.row);
    g.obs.forEach((o, j) => {
      const m = /^signal-(-?\d+)-(\w+)$/.exec(g.ids[j]);
      if (!m) return;
      const day = Number(m[1]);
      let v = byDay.get(day);
      if (!v) { v = {}; byDay.set(day, v); }
      v[m[2] as AnySignalKind] = predictRec(pt.rec, o);
    });
  }
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([day, values]) => ({ day, values }));
}

/** modelSnapshotValues 的一项。 */
export interface ModelSnapshotValue {
  /** 快照的数据日期与哪一项（MarketSnapObs 的字段名）。 */
  day: number;
  field: (typeof SNAP_FIELDS)[number];
  /** 参数 p 的世界线在快照那一周的真值（似然里用的同一个预测）。 */
  truth: number;
  /** 由快照值反解出的标准化冲击 z（未乘仪器倍数；真参数下应等于游戏的 markets.shock 那一项）。 */
  z: number;
  /** 这一项的对数似然（省略常数）。 */
  logLik: number;
}

/**
 * 测试与诊断（M5 LKF）：进了似然的每一项快照，在参数 p 的世界线下的真值、反解出的 z 与对数似然。useExo 同 modelSignalValues。
 */
export function modelSnapshotValues(p: WorldParams, readings: readonly SignalReading[], useExo = true): ModelSnapshotValue[] {
  const plan = buildPlan(readings, null, SIGNAL_PANEL_EVENT_EPS);
  if (!useExo) plan.exo = null;
  const pt = particleFromParams(p);
  const out: ModelSnapshotValue[] = [];
  for (const g of plan.groups) {
    if (g.snaps.length === 0) continue;
    advanceTo(pt, plan, g.row);
    g.snaps.forEach((sp, j) => {
      const m = /^snap-(\d+)-/.exec(g.ids[g.obs.length + j]);
      out.push({ day: m ? Number(m[1]) : NaN, field: SNAP_FIELDS[sp.kind], truth: snapPred(pt.rec, sp), z: snapZ(pt.rec, sp), logLik: snapLogLik(pt.rec, sp) });
    });
  }
  return out;
}

/** freeSweepSelfCheck 的计数。 */
export interface FreeSweepCheck {
  particles: number;
  /** 参数被改过的粒子数、其中撞墙倍数变了的个数。 */
  changed: number;
  stallMoved: number;
  /** 改过的粒子里，从头重新推进后记录或各组对数似然与移动前不逐位相同的个数（应为 0）。 */
  mismatched: number;
  /** 改过的粒子里，潜变量还原出的参数与粒子的参数不一致的个数（派生门槛允许 1e-9 的相对舍入差；应为 0）。 */
  latentMismatched: number;
}

/**
 * 测试用：精确移动（freeSweep）的自检。把 SMC 跑到观测的末尾，对全部粒子做一遍 freeSweep，再把每个参数被改过的粒子
 * 用新参数从头推进到最后一个记录周，逐位比较记录（各组读数的模型值、公开事件的状态位）与各组对数似然。
 */
export function freeSweepSelfCheck(
  seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null = null, opts: SignalPanelOptions = {},
): FreeSweepCheck {
  const st = runSmc(seed, readings, events, { ...opts, noCache: true });
  const before = st.pop.slice();
  freeSweep(st);
  const out: FreeSweepCheck = { particles: st.n, changed: 0, stallMoved: 0, mismatched: 0, latentMismatched: 0 };
  const last = st.plan.groups.length - 1;
  const thresholds = ['G_AR', 'G_AGI', 'G_ROB', 'G_ASI'] as const;
  st.pop.forEach((pt, i) => {
    const old = before[i];
    if (pt.p === old.p) return;
    out.changed++;
    if (pt.p.stall !== old.p.stall) out.stallMoved++;
    const fresh = particleFromParams(pt.p);
    if (last >= 0) advanceTo(fresh, st.plan, st.plan.groups[last].row);
    let same = fresh.rec.length === old.rec.length && fresh.rec.every((v, j) => Object.is(v, old.rec[j]));
    for (let h = 0; h <= last && same; h++) same = Object.is(groupLogLik(fresh.rec, st.plan.groups[h]), old.ll[h]);
    if (!same) out.mismatched++;
    // 抽样参数逐位等于潜变量还原的值；派生门槛（撞墙脊上照抄旧值）只差舍入
    const q = paramsFromLatent(pt.z);
    const sampledSame = PRIORS.every((s) => Object.is(paramValue(pt.p, s.key), paramValue(q, s.key)));
    const thresholdsClose = thresholds.every((k) => Math.abs(pt.p[k] - q[k]) <= 1e-9 * Math.abs(pt.p[k]));
    if (!sampledSame || !thresholdsClose) out.latentMismatched++;
  });
  return out;
}

// ============================================================================
// 验收：覆盖率、PIT、真参数似然的秩、开关的可靠性（逐条世界线的原始数据；合并判定在 tools/check-signals.ts）
// ============================================================================

/** 覆盖率里计入的项：连续参数和里程碑（情景开关是 0/1，80% 区间对它没有意义，另做可靠性表）。 */
export const COVERAGE_KEYS: readonly (PanelParam | PanelMilestone)[] = [...PANEL_PARAMS, ...PANEL_MILESTONES];

export interface CoverageKey {
  key: string;
  truth: number;
  lo: number;
  mid: number;
  hi: number;
  /** 真值在后验粒子里的加权分位（并列的一半计入）。 */
  pit: number;
  hit: boolean;
  /** 由公开事件直接定下的里程碑（已知量，不计入覆盖率）。 */
  known: boolean;
}

export interface CoverageYear {
  year: number;
  keys: CoverageKey[];
  ess: number;
  /** 不同轨迹的粒子数（按各组对数似然之和区分；精确移动只改了参数、没改轨迹的算同一条）。 */
  unique: number;
  /** 三个开关起作用的后验概率（口径见 PANEL_SWITCHES；已公开的记 1，研发自动化已公开而自己没公开的寒冬、监管减速记 0）。 */
  pStall: number;
  pWinter: number;
  pGov: number;
  /** 寒冬、监管减速的概率是不是由公开事件定下的（上面的 1 或 0）。 */
  knownWinter: boolean;
  knownGov: boolean;
  /** 寒冬、监管减速旗标的后验概率（M4 包 P 之前的口径，只用来对照）。 */
  pWinterFlag: number;
  pGovFlag: number;
  /** 真参数的对数似然、参数空间的对数后验密度在后验粒子里的加权秩（并列的一半计入）：后验正确时都在 0–1 上均匀。 */
  rankLL: number;
  rankLP: number;
  /** 到这一年末为止的计数（累计）。 */
  stats: SignalPanelStats;
}

export interface CoverageWorld {
  index: number;
  /** 真参数的开关，与真世界线上寒冬、监管减速是否真的起作用（推算到 SIGNAL_PANEL_HORIZON_T，口径与面板相同）。 */
  truth: { stall: number; winter: boolean; gov: boolean; winterEff: boolean; govEff: boolean };
  /** 真世界线的里程碑日期（推算到 SIGNAL_PANEL_HORIZON_T，没发生记 +∞；JSON 里是 null）。 */
  truthMs: Record<string, number | null>;
  /** 真世界线在检验年限内的公开事件（不用公开事件时为空）。 */
  events: PublicWorldEvent[];
  years: CoverageYear[];
  /** 这条世界线的用时，秒（参考：随机器负载变）。 */
  secs: number;
}

export interface CoverageOptions extends SignalPanelOptions {
  /** 只算 [from, to) 这几条（并行切片用；每条的种子只由主种子和序号决定，切片方式不影响结果）。 */
  from?: number;
  to?: number;
  /** 用不用公开事件（默认用，与游戏一致）。 */
  events?: boolean;
  /** 毫秒时钟（只用来报告用时；不给则 secs 记 0）。 */
  now?: () => number;
  onWorld?: (r: CoverageWorld) => void;
}

/**
 * 一条“真”世界线的季度读数：与游戏同一套生成函数（sim/signals.ts），噪声抽 'signals' 流（每瓦算力抽 'signalsFpw' 流，M5 P5）；
 * 算力租金不进似然，真值给 1 只为同样消耗随机数。纯世界线，读数不带外部输入时间线。
 * （M5 LKF）每组读数带上季度市场快照（snaps，与游戏同口径）：冲击过程是游戏的同一段代码（markets.initialMarketShock、
 * advanceMarketShock、shockedSnapshot，抽 'marketShock' 流，与读数噪声的流分开），不装市场情报仪器（倍数 1）。开局快照取
 * state.startReading（与开局同一算法），第 q 份取第 13q − 1 周的读数（dG/dt 用第 13q − 2 周的 G），数据日期第 91q 天。
 */
export function syntheticReadings(p: WorldParams, noiseSeed: number, quarters: number): { readings: SignalReading[]; state: WorldState } {
  const streams = createStreams(noiseSeed);
  const s = initWorld(p);
  const o0 = observeWorld(s, p);
  let prev: SignalPrevTrue = { t: o0.t, horizonHours: o0.horizonHours, robotProductionPerYear: o0.robotProduction };
  const weeksPerQuarter = Math.round(SIGNAL_INTERVAL_YEARS * STEPS_PER_YEAR);
  const { shock, shockVar } = initialMarketShock(streams);
  let pending: MarketSnapObs[] = [snapshotObsOf(shockedSnapshot(startReading(s, p), shock, shockVar, 0), 1, shockVar)];
  const readings: SignalReading[] = [];
  let gPrev = o0.G;
  for (let q = 1; q <= quarters; q++) {
    for (let k = 0; k < weeksPerQuarter; k++) {
      if (k === weeksPerQuarter - 2) gPrev = observeWorld(s, p).G;
      else if (k === weeksPerQuarter - 1) {
        // 第 13q − 1 周：快照（游戏在第 91q − 1 天、世界层那天走步之前取）
        const rd = toReading(observeWorld(s, p), gPrev);
        advanceMarketShock(shock, shockVar, streams);
        pending.push(snapshotObsOf(shockedSnapshot(rd, shock, shockVar, q * MARKET_SNAPSHOT_INTERVAL_DAYS), 1, shockVar));
      }
      stepWorldInPlace(s, p);
    }
    const o = observeWorld(s, p);
    const truth = {
      t: o.t, horizonHours: o.horizonHours, researchSpeedup: o.researchSpeedup, aiPowerGW: o.aiPowerGW, aCog: o.aCog, robotProductionPerYear: o.robotProduction,
      computeRentUsdPerWYear: 1, frontierFlopsPerWatt: frontierFlopsPerWattFromEff(s.eff),
    };
    const r = makeSignalReading(streams, q * SIGNAL_INTERVAL_DAYS, o.t, trueSignalValues(truth, prev), 1);
    r.snaps = pending;
    pending = [];
    readings.push(r);
    prev = { t: o.t, horizonHours: o.horizonHours, robotProductionPerYear: o.robotProduction };
  }
  return { readings, state: s };
}

const LN_SQRT_2PI = 0.5 * Math.log(2 * Math.PI);

/**
 * 参数空间里的对数先验密度（与 sampleParams 的分布一致；截断到边界的正态按边界处的概率质量记，开关按概率质量记）。
 * 只用来给“真参数的对数后验密度”排秩：常数项对排秩没有影响。
 */
export function paramLogPrior(p: WorldParams): number {
  let s = 0;
  for (const sp of PRIORS) {
    const v = p[sp.key];
    switch (sp.kind) {
      case 'asymLog10': {
        const x = Math.log10((v as number) / sp.median), sc = x < 0 ? sp.scaleLo : sp.scaleHi, z = x / sc;
        s += -0.5 * z * z - LN_SQRT_2PI - Math.log(sc * (v as number) * Math.LN10);
        break;
      }
      case 'normal': {
        const sd = (sp.p95 - sp.p5) / (2 * Z95), x = v as number;
        if (x <= sp.clampLo) s += Math.log(Math.max(Number.MIN_VALUE, normCdf((sp.clampLo - sp.mean) / sd)));
        else if (x >= sp.clampHi) s += Math.log(Math.max(Number.MIN_VALUE, 1 - normCdf((sp.clampHi - sp.mean) / sd)));
        else { const z = (x - sp.mean) / sd; s += -0.5 * z * z - LN_SQRT_2PI - Math.log(sd); }
        break;
      }
      case 'lognormal': {
        const sdl = Math.log(sp.p95 / sp.p5) / (2 * Z95);
        // v1.5：封顶的对数正态（θ）：落在上限上按上限处的概率质量记（同截断正态的写法）
        if (sp.max !== undefined && (v as number) >= sp.max) {
          s += Math.log(Math.max(Number.MIN_VALUE, 1 - normCdf(Math.log(sp.max / sp.median) / sdl)));
          break;
        }
        const z = Math.log((v as number) / sp.median) / sdl;
        s += -0.5 * z * z - LN_SQRT_2PI - Math.log(sdl * (v as number));
        break;
      }
      case 'uniform': s += -Math.log(sp.max - sp.min); break;
      case 'switchUniform': s += (v as number) !== sp.off ? Math.log(sp.prob) - Math.log(sp.max - sp.min) : Math.log(1 - sp.prob); break;
      case 'bernoulli': s += v ? Math.log(sp.prob) : Math.log(1 - sp.prob); break;
      case 'fixed': break;
    }
  }
  return s;
}

/** 加权经验分布在 x 处的值（并列的一半计入），即 PIT。 */
function weightedPit(values: ArrayLike<number>, w: ArrayLike<number>, x: number): number {
  let below = 0, tie = 0, tot = 0;
  for (let i = 0; i < values.length; i++) {
    const wi = w[i];
    if (!(wi > 0)) continue;
    tot += wi;
    const v = values[i];
    if (v < x) below += wi; else if (v === x) tie += wi;
  }
  return tot > 0 ? (below + 0.5 * tie) / tot : NaN;
}

/**
 * 验收的原始数据：在 worlds 条按先验抽的“真”世界线上，各模拟 years 年的季度读数（和公开事件），每年末记下面板的区间、
 * 真值的 PIT、真参数似然与后验密度的秩、开关的后验概率。
 * 真世界线的参数：sampleEnsemble(worlds, deriveStreamSeed(seed, 'signalCheck'), { model: 'v1.5' })
 * （与推演同一套标量先验，但照游戏的抽法不开范式轴，见函数体注释）；
 * 第 i 条的读数噪声种子 deriveStreamSeed(seed, 'signalCheck:noise:i')，面板的种子 deriveStreamSeed(seed, 'signalCheck:panel:i')。
 */
export function coverageCheck(worlds: number, seed: number, years: number, opts: CoverageOptions = {}): CoverageWorld[] {
  // v1.6：“真”世界线照游戏的抽法，不开范式轴（sampleEnsemble 默认开；游戏与信号面板不开，世界线逐位同 v1.5.1）
  const all = sampleEnsemble(worlds, deriveStreamSeed(seed, 'signalCheck'), { model: 'v1.5' });
  const from = opts.from ?? 0, to = Math.min(worlds, opts.to ?? worlds);
  const quartersPerYear = Math.round(1 / SIGNAL_INTERVAL_YEARS);
  const useEvents = opts.events ?? true;
  const tuning = fullTuning(opts);
  const res: CoverageWorld[] = [];
  for (let wi = from; wi < to; wi++) {
    const t0 = opts.now?.() ?? 0;
    const p = all[wi];
    const { readings, state } = syntheticReadings(p, deriveStreamSeed(seed, `signalCheck:noise:${wi}`), years * quartersPerYear);
    const lastWeek = years * STEPS_PER_YEAR;
    const events = useEvents ? publicEventsOfWorld(p, lastWeek) : [];
    // 真值的里程碑：接着推进到推算终点
    const s = cloneWorldState(state);
    while (s.t < SIGNAL_PANEL_HORIZON_T && PANEL_MILESTONES.some((k) => s.ms[k] === undefined)) stepWorldInPlace(s, p);
    const truthMs: Record<string, number> = {};
    for (const k of PANEL_MILESTONES) truthMs[k] = s.ms[k] ?? Infinity;
    // 真世界线上寒冬、监管减速是否起作用：与面板同一口径（projectParticles；推算停下时监管减速触发与否已经定了）
    const truthWinterEff = winterTakesEffect(p, false, truthMs.AR), truthGovEff = s.govUntil !== null;
    const st = initSmc(deriveStreamSeed(seed, `signalCheck:panel:${wi}`), opts.candidates ?? SIGNAL_PANEL_CANDIDATES, tuning);
    st.plan = buildPlan(readings, useEvents ? events : null, tuning.eventEps);
    st.readings = sortReadings(readings);
    const truthPt = particleFromParams(p);
    const truthLP0 = paramLogPrior(p);
    const out: CoverageYear[] = [];
    for (let y = 1; y <= years; y++) {
      const endWeek = y * STEPS_PER_YEAR;
      while (st.groupsDone < st.plan.groups.length && st.plan.groups[st.groupsDone].week <= endWeek) {
        addGroup(st, st.groupsDone);
        st.groupsDone++;
      }
      const sum = summarize(st, SIGNAL_PANEL_HORIZON_T, endWeek);
      const w = sum.weights;
      const keys: CoverageKey[] = [];
      let pStall = 0, pWinter = 0, pGov = 0, knownWinter = false, knownGov = false;
      for (const iv of sum.intervals) {
        if (iv.kind === 'switch') {
          if (iv.key === 'stall') pStall = iv.mid;
          else if (iv.key === 'winter') { pWinter = iv.mid; knownWinter = iv.known === true; }
          else if (iv.key === 'gov') { pGov = iv.mid; knownGov = iv.known === true; }
          continue;
        }
        const isMs = iv.kind === 'milestone';
        const truth = isMs ? truthMs[iv.key] : paramValue(p, iv.key as ParamKey);
        const vals = isMs ? sum.ms[iv.key] : st.pop.map((pt) => paramValue(pt.p, iv.key as ParamKey));
        keys.push({ key: iv.key, truth, lo: iv.lo, mid: iv.mid, hi: iv.hi, pit: weightedPit(vals, w, truth), hit: truth >= iv.lo && truth <= iv.hi, known: iv.known === true });
      }
      // 秩：真参数在同一组观测下的对数似然、参数空间的对数后验（真值本身就是后验的一个抽样，秩应当均匀）
      const nG = st.groupsDone;
      const llSum = (ll: readonly number[]): number => { let a = 0; for (let h = 0; h < nG; h++) if (!st.dropped.has(h)) a += ll[h]; return a; };
      for (let h = truthPt.ll.length; h < nG; h++) {
        advanceTo(truthPt, st.plan, st.plan.groups[h].row);
        truthPt.ll.push(groupLogLik(truthPt.rec, st.plan.groups[h]));
      }
      const tLL = llSum(truthPt.ll), tLP = tLL + truthLP0;
      let rankLL = 0, rankLP = 0;
      st.pop.forEach((pt, i) => {
        const l = llSum(pt.ll), lp = l + paramLogPrior(pt.p);
        if (l < tLL) rankLL += w[i]; else if (l === tLL) rankLL += 0.5 * w[i];
        if (lp < tLP) rankLP += w[i]; else if (lp === tLP) rankLP += 0.5 * w[i];
      });
      out.push({
        year: y, keys, ess: sum.ess, unique: new Set(st.pop.map((pt) => llSum(pt.ll))).size, pStall, pWinter, pGov, knownWinter, knownGov,
        pWinterFlag: sum.pWinterFlag, pGovFlag: sum.pGovFlag, rankLL, rankLP, stats: { ...st.stats },
      });
    }
    const r: CoverageWorld = {
      index: wi, truth: { stall: p.stall, winter: p.winter, gov: p.gov, winterEff: truthWinterEff, govEff: truthGovEff },
      truthMs: Object.fromEntries(PANEL_MILESTONES.map((k) => [k, Number.isFinite(truthMs[k]) ? truthMs[k] : null])),
      events, years: out, secs: ((opts.now?.() ?? 0) - t0) / 1000,
    };
    res.push(r);
    opts.onWorld?.(r);
  }
  return res;
}
