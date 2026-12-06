// signalPanel.ts — 游戏的信号面板：由季度读数推断隐藏的世界线参数（PLAN「信号与推断」）。M3 实现包 B。
//
// 【它是什么】一个纯函数：(主种子, 季度读数列表) → 每个隐藏参数的可信区间。不进状态、不进存档（读档后重算即可）。
// 和推演报告的“观测更新”是同一段代码：候选世界线 = ensemble.runEnsemble 抽的一组世界线；似然、权重、有效样本量全部走
// calibrate.ts（predict / observationLogLik / calibrate），这里只做两件 calibrate.ts 不做的事：
//   1. 把 signals.SignalReading 换成 calibrate.Observation（readingsToObservations）：每组读数的每种信号一条，role = 'reading'，
//      distribution = 'lognormal'，logSd 取读数里记的那一组（同一种信号的读数随 Neuralink 等级、科技变准）；翻倍天数带 tStart
//      （上一季度的时刻）；aiServiceRevenue → 'labRevenueUSDPerYear'（同一代理）；robotShipmentsPerYear 带 tStart（季度平均）。
//      computeRentUsdPerWYear 是游戏层的量，世界线集合里没有对应的序列：不进似然，只显示（或由本包给 calibrate.ts 加一个可观测量，
//      要先和调度方商量，因为 calibrate.ts 的读数表对照原型）。
//   2. 按权重算每个参数的分位数（stats.weightedQuantiles，区间 SIGNAL_PANEL_INTERVAL = 80%）。
// 候选世界线的种子由主种子派生（random.deriveStreamSeed(seed, 'signalPanel')），不用、也不改状态里的随机流；
// 条数 SIGNAL_PANEL_CANDIDATES。结果对同一 (seed, readings) 逐位相同。
//
// 【M3 验收】在 50 条抽样世界线上，80% 区间包住真值的比例在 70–90% 之间（coverageCheck；tools 里另写一个脚本或测试调用它）。
// 跑法建议：对每条“真”世界线，用游戏的 signals 噪声模型生成若干年的季度读数（与 sim/signals.ts 同一个生成函数，抽 'signals' 流），
// 再用一组独立的候选世界线算区间，统计各参数的覆盖率。
//
// 【Web Worker】候选世界线一次要跑几百条（推演报告的 2,000 条 5 秒内），界面上应在 Worker 里算（workerCore.ts 加一种请求）。
// 【桩】地基只定签名；函数体抛“未实现”。不许改 calibrate.ts 的似然公式（推演报告也在用）。

import type { Ensemble } from './ensemble';
import type { Observation } from './calibrate';
import type { ParamKey } from '../data/priors';
import type { SignalReading } from '../sim/signals';

/** 面板显示的隐藏参数（实现包 B 定具体列表：例如 H0、gS0、H_AR、aR0、tauDep、gRob、winter、gov）。 */
export type PanelParam = ParamKey;

export interface ParamInterval {
  key: PanelParam;
  /** 中文名（界面）。 */
  label: string;
  /** 加权分位数：下沿、中位、上沿（SIGNAL_PANEL_INTERVAL）。布尔参数给概率（lo = hi = mid）。 */
  lo: number;
  mid: number;
  hi: number;
}

export interface SignalPanelResult {
  intervals: ParamInterval[];
  /** 有效样本量与是否过小（calibrate.ts 的口径）。 */
  ess: number;
  lowEss: boolean;
  /** 用到的观测 id，和没用的及原因（例如算力租金）。 */
  used: string[];
  skipped: { id: string; reason: string }[];
}

export interface SignalPanelOptions {
  /** 候选世界线条数（默认 balance.SIGNAL_PANEL_CANDIDATES）。 */
  candidates?: number;
  /** 已经算好的候选世界线（Worker 缓存；同一局里候选不变，只有读数在增加）。 */
  ensemble?: Ensemble;
}

/** 候选世界线（同一局固定）：种子由主种子派生。【桩】 */
export function candidateEnsemble(_seed: number, _n?: number): Ensemble {
  throw new Error('signalPanel.candidateEnsemble：M3 实现包 B 实现');
}

/** 季度读数 → calibrate 的观测（见文件头第 1 条）。【桩】 */
export function readingsToObservations(_readings: readonly SignalReading[]): Observation[] {
  throw new Error('signalPanel.readingsToObservations：M3 实现包 B 实现');
}

/** 信号面板：隐藏参数的可信区间。纯函数。【桩】 */
export function signalPosterior(_seed: number, _readings: readonly SignalReading[], _opts: SignalPanelOptions = {}): SignalPanelResult {
  throw new Error('signalPanel.signalPosterior：M3 实现包 B 实现');
}

export interface CoverageResult {
  /** 抽了几条“真”世界线。 */
  worlds: number;
  /** 各参数的覆盖率（真值落在 80% 区间里的比例），以及全部参数合起来的覆盖率。 */
  byParam: Partial<Record<PanelParam, number>>;
  overall: number;
}

/** M3 验收：在 worlds 条抽样世界线上统计覆盖率（见文件头）。【桩】 */
export function coverageCheck(_worlds: number, _seed: number, _years: number): CoverageResult {
  throw new Error('signalPanel.coverageCheck：M3 实现包 B 实现');
}
