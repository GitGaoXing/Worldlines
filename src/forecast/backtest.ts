// backtest.ts — 回测：把世界层的起点换成 2019-01-01，用同一套方程推到 2026 年底，和实际值比。
// 纯 TypeScript：没有 I/O，没有 Node API；随机数只走 sim/rng.ts。
// 数据（起点、2019 先验、实际值、敏感度选项）全部在 src/data/backtest2019.ts。
// 指标分四类（INDICATOR_CLASSES）：observed（2026 年的真实观测，只有它决定退出码）、consistency（与 2027 起点设定的自洽性，
// 照样判定并单独汇总，失败必须显示）、reference（口径不同，只作参考）、pending（模型还没有对应的量，待 M2）。
// M2 第二波补了两项不依赖世界线的指标（入轨成本、Starlink 订户）：它们用游戏层的纯函数（launch.ts、companies.ts），
// 模型值的分布来自各自的参数不确定性抽样（Indicator.sample），见文件末尾「游戏层的两项」。

import {
  ACTUAL_2026, BACKTEST_END, BACKTEST_LAST_YEAR, priors2019For, worldStart2019Spec, type BacktestDatum,
  type Sensitivity2019,
} from '../data/backtest2019';
import {
  FALCON_2019, FALCON_2026, STANDALONE_SEED_SALT, STARLINK_BACKTEST, STARLINK_CAPACITY_BACKTEST, STARLINK_LAUNCHED_BY_GEN, STARLINK_OPERATING_SATS,
  STARLINK_SUBSCRIBERS_TABLE,
  type SourcedPoint, type SourcedRange,
} from '../data/backtest2019';
import { paradigmFor, sampleParams, W_PER_GW, type ArThresholdMode, type PriorModel, type PriorSpec, type WorldParams } from '../data/priors';
import { createRng, gauss, type Rng } from '../sim/rng';
import { starshipCostPerKgFrom, type StarshipCostInputs } from '../sim/launch';
import { fitLogisticFromSeries, fitLogisticWithCapacity, seriesValueAt, starlinkSubscriberStep } from '../sim/companies';
import { HISTORY } from '../data/history';
import { START } from '../data/start2027';
import {
  initWorld, makeWorldStart, observeWorld, stepWorldInPlace, type StepOptions, type WorldObservation, type WorldStart,
} from '../sim/world';

// ============================================================================
// 运行
// ============================================================================

/** 一条回测世界线：参数和两个时点的读数。 */
export interface BacktestLine {
  p: WorldParams;
  /** 2026-01-01 的读数。 */
  atLastYear: WorldObservation;
  /** 2027-01-01（2026 年底）的读数。 */
  atEnd: WorldObservation;
  /** v1.4：跑到 BACKTEST_END 时是否已经到了 AR（世界层的里程碑记录里有 AR）。 */
  arReached: boolean;
}

export interface BacktestOptions {
  n: number;
  seed: number;
  /** 先验表，默认 priors2019For(先验版本)：v1.5 是 PRIORS_2019，v1.4（及 'horizon'）是 PRIORS_2019_V14。 */
  priors?: readonly PriorSpec[];
  /** 起点，默认 2019（backtest2019.ts）。 */
  start?: WorldStart;
  /** AR 门槛的算法（v1.4）：默认 'share'；'horizon' = v1.3.1 的旧式（只作对照，见 priors.ts 的 ArThresholdMode）。 */
  arThreshold?: ArThresholdMode;
  /**
   * 先验的版本（v1.5）：'v1.4' = 旧式对照（v1.4 的 v 先验、θ = 1）。arThreshold = 'horizon' 时一律取 'v1.4'。
   * v1.6：默认 'v1.6'（2019 先验表同 'v1.5'，另开范式轴；2019 起点没有进行中的追赶，见 START_2019_WORLD.paradigmInit）；'v1.5' = 旧式对照，不开范式轴。
   */
  model?: PriorModel;
}

/** 回测实际用的先验版本：'horizon' 时是 'v1.4'（v1.3.1 没有 θ），否则 opts.model，缺省 'v1.6'。 */
export function backtestModel(opts: Pick<BacktestOptions, 'arThreshold' | 'model'>): PriorModel {
  return opts.arThreshold === 'horizon' ? 'v1.4' : (opts.model ?? 'v1.6');
}

/** 回测一侧 sampleParams 的 par 参数（v1.6）：模型开范式轴时 'derive'，否则不抽。 */
export function backtestParadigm(model: PriorModel): 'derive' | undefined {
  return paradigmFor(model) ? 'derive' : undefined;
}

export interface BacktestRun {
  n: number;
  seed: number;
  start: WorldStart;
  lines: BacktestLine[];
}

export const START_2019_WORLD: WorldStart = makeWorldStart(worldStart2019Spec());

/** 把敏感度选项换算成先验表和起点。model（v1.5）：底表的先验版本，默认 'v1.6'（表同 'v1.5'）。起点照 worldStart2019Spec，没有进行中的范式追赶。 */
export function sensitivitySetup(alt: Sensitivity2019, model: PriorModel = 'v1.6'): { priors: readonly PriorSpec[]; start: WorldStart } {
  const repl = new Map((alt.priors ?? []).map((s) => [s.key, s] as const));
  const priors = priors2019For(model).map((s) => repl.get(s.key) ?? s);
  const start = alt.start ? makeWorldStart(worldStart2019Spec(alt.start)) : START_2019_WORLD;
  return { priors, start };
}

/** 跑一条世界线到 BACKTEST_END，取两个时点的读数。 */
export function runBacktestLine(p: WorldParams, start: WorldStart): BacktestLine {
  const opts: StepOptions = { start };
  const s = initWorld(p, start);
  let atLastYear: WorldObservation | null = null;
  // v1 的整数时钟让年初时刻精确（t = t0 + k/52），可以直接比较。
  while (s.t < BACKTEST_END) {
    if (s.t === BACKTEST_LAST_YEAR) atLastYear = observeWorld(s, p, undefined, opts);
    stepWorldInPlace(s, p, undefined, opts);
  }
  const atEnd = observeWorld(s, p, undefined, opts);
  return { p, atLastYear: atLastYear ?? atEnd, atEnd, arReached: s.ms.AR !== undefined };
}

export function runBacktest(opts: BacktestOptions): BacktestRun {
  const priors = opts.priors ?? priors2019For(backtestModel(opts));
  const start = opts.start ?? START_2019_WORLD;
  const rng = createRng(opts.seed);
  const lines: BacktestLine[] = [];
  const mode = opts.arThreshold ?? 'share';
  const par = backtestParadigm(backtestModel(opts));   // v1.6：范式轴（旧式开关不带）
  for (let i = 0; i < opts.n; i++) lines.push(runBacktestLine(sampleParams(rng, {}, priors, undefined, undefined, mode, undefined, par), start));
  return { n: opts.n, seed: opts.seed, start, lines };
}

// ============================================================================
// 统计与判定
// ============================================================================

/** 线性插值分位数（与 montecarlo.ts 的 quantile 同一算法）。 */
export function quantileOf(values: ArrayLike<number>, q: number): number {
  const a = Array.from(values).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}

/** 实际值在模型分布里的分位（≤ 它的比例，并列算一半）。 */
export function rankOf(values: ArrayLike<number>, x: number): number {
  let below = 0, equal = 0;
  for (let i = 0; i < values.length; i++) {
    if (values[i] < x) below++;
    else if (values[i] === x) equal++;
  }
  return values.length ? (below + equal / 2) / values.length : NaN;
}

export interface Verdict {
  p10: number;
  p50: number;
  p90: number;
  /** 实际值是否在 [p10, p90] 内。 */
  inside: boolean;
  /** 'below' | 'inside' | 'above' */
  side: 'below' | 'inside' | 'above';
  /** 区间外时，离最近端点的距离（自然单位，带符号：高于 p90 为正）。区间内为 0。 */
  gap: number;
  /** 区间外时，实际值 ÷ 最近端点（对数比较时有意义）。区间内为 1。 */
  ratio: number;
  /** 实际值在模型分布里的分位。 */
  rank: number;
  /** 实际值自己的区间是否与模型 80% 区间重叠。 */
  rangeOverlaps: boolean | null;
  /** 份额检验（judgeShare，v1.4）：与实际情况一致的世界线占比。80% 区间检验没有这一项。 */
  share?: number;
}

/** 判定：实际值是否落在模型的 80% 区间里。 */
export function judge(values: ArrayLike<number>, actual: number, actualRange?: readonly [number, number]): Verdict {
  const p10 = quantileOf(values, 0.1), p50 = quantileOf(values, 0.5), p90 = quantileOf(values, 0.9);
  const side = actual < p10 ? 'below' : actual > p90 ? 'above' : 'inside';
  const gap = side === 'below' ? actual - p10 : side === 'above' ? actual - p90 : 0;
  const ratio = side === 'below' ? actual / p10 : side === 'above' ? actual / p90 : 1;
  const rangeOverlaps = actualRange ? actualRange[1] >= p10 && actualRange[0] <= p90 : null;
  return { p10, p50, p90, inside: side === 'inside', side, gap, ratio, rank: rankOf(values, actual), rangeOverlaps };
}

/**
 * 份额检验的通过线（v1.4，“2027 年前没到 AR”）：与实际情况一致的世界线至少占这么多。取 10%，
 * 与 80% 区间检验（judge 的 p10）同样的单侧 10% 尾部。第一次运行之前写死，不为了通过而改。
 */
export const NOT_AR_MIN_SHARE = 0.1;

/**
 * 份额检验（v1.4）：values 是每条世界线的 0/1（1 = 这条线与实际情况一致），通过 = 一致的比例 ≥ minShare。
 * 用于实际情况是“某件事没有发生”这类二元观测，80% 区间对 0/1 的值没有意义。p10 / p50 / p90 照常给出（0/1 的分位，只供 JSON），
 * rank 填一致的比例，share 同值；区间外时 gap = 比例 − 通过线，ratio = 比例 ÷ 通过线。
 */
export function judgeShare(values: ArrayLike<number>, minShare: number): Verdict {
  let ok = 0;
  for (let i = 0; i < values.length; i++) if (values[i] === 1) ok++;
  const share = values.length ? ok / values.length : NaN;
  const inside = share >= minShare;
  return {
    p10: quantileOf(values, 0.1), p50: quantileOf(values, 0.5), p90: quantileOf(values, 0.9),
    inside, side: inside ? 'inside' : 'below', gap: inside ? 0 : share - minShare, ratio: inside ? 1 : share / minShare,
    rank: share, rangeOverlaps: null, share,
  };
}

// ============================================================================
// 指标
// ============================================================================

/**
 * 指标的类别：
 * - observed：实际值是 2026 年的真实观测。实际值落在模型 80% 区间外就判不通过，只有这一类决定退出码（PLAN.md 的验收标准）。
 * - consistency：“实际值”不是观测，而是 2027 起点的设定（先验或设定值）。检验从 2019 起跑能不能到达 2027 起点的假设，
 *   照样给出 ✓/✗ 并单独汇总；不通过不改退出码，但必须在输出和 JSON 里显示。
 * - reference：有模型值和判定，但口径上不该期望模型对上，只作参考。
 * - pending：模型还没有对应的量（游戏层经济模块，M2），只列实际值。
 */
export type IndicatorClass = 'observed' | 'consistency' | 'reference' | 'pending';

/** 各类别的打印顺序、标题和一句话说明。 */
export const INDICATOR_CLASSES: readonly { cls: IndicatorClass; title: string; explain: string }[] = [
  { cls: 'observed', title: '观测检验', explain: '实际值是 2026 年的真实观测；落在模型 80% 区间外即不通过，只有这一类决定退出码。' },
  { cls: 'consistency', title: '自洽性检验', explain: '“实际值”是 2027 起点的设定（先验或设定值），不是观测；检验从 2019 起跑能否到达 2027 起点的假设，单独汇总，不改退出码。' },
  { cls: 'reference', title: '参考', explain: '口径与模型量不同，不该期望对上；只列出对照，不计入任何汇总。' },
  { cls: 'pending', title: '待 M2', explain: '模型还没有对应的量（游戏层经济模块），只列实际值。' },
];

export interface Indicator {
  id: string;
  label: string;
  unit: string;
  actual: BacktestDatum;
  /** 在对数空间比较（打印时也按倍数说差距）。 */
  logSpace: boolean;
  kind: IndicatorClass;
  /** 由模型量换算出来的派生量（打印时注明）。 */
  derived?: string;
  /** 一条跑完的回测世界线 → 模型值（单位同 unit）。pending 没有。 */
  model?: (line: BacktestLine) => number;
  /**
   * 不依赖世界线的指标：直接给出 n 个模型值（参数不确定性抽样；同一 n、seed 逐位相同）。有它时不用 model。
   * evaluateIndicators 传回测的条数和种子；指标自己把种子和各自的盐异或，随机流与世界线分开。
   */
  sample?: (n: number, seed: number) => Float64Array;
  /**
   * 份额检验（v1.4）：有它时 model 给每条线 0/1（1 = 与实际情况一致），判定用 judgeShare（一致的比例 ≥ minShare），不用 80% 区间。
   */
  shareTest?: { minShare: number };
  /** 一句话说明比较口径。 */
  note: string;
}

const A = ACTUAL_2026;

/** 指标注册表。后续里程碑用 registerIndicator 往里加。 */
export const INDICATORS: Indicator[] = [
  {
    id: 'horizon', label: '时间跨度（2026 年底）', unit: 'h', actual: A.horizon, logSpace: true, kind: 'observed',
    model: (l) => l.atEnd.horizonHours,
    note: 'H = H0 · 10^(κG)，G 是 2019→2026 年底的有效算力量级。',
  },
  {
    id: 'computeStock', label: '算力存量增长 2019→2026', unit: 'OOM', actual: A.computeStockGrowthOOM, logSpace: false, kind: 'observed',
    model: (l) => l.atEnd.hardwareOOM,
    note: '模型的 C 是全世界 AI 算力存量（电力 × 每瓦算力），与 Epoch 的芯片存量同一口径。',
  },
  {
    id: 'trainingRun', label: '最大训练算力增长 2019→2026（参考）', unit: 'OOM', actual: A.trainingComputeGrowthOOM, logSpace: false, kind: 'reference',
    model: (l) => l.atEnd.hardwareOOM,
    note: '同一个模型量（存量增长）对比单次训练算力：单次训练占存量的比例在上升，模型有意不跟踪它，不计入退出码。',
  },
  {
    id: 'capex', label: '全球 AI 资本开支 2026', unit: 'USD/yr', actual: A.aiCapex2026, logSpace: true, kind: 'observed',
    derived: '派生量：2026 年新增 AI 功率 × 每瓦 IT 功率造价 38 美元',
    model: (l) => (l.atEnd.aiPowerGW - l.atLastYear.aiPowerGW) * W_PER_GW * A.costPerWatt2026.value,
    note: '模型没有美元变量。开支 = (P(2027.0) − P(2026.0)) × 38 USD/W：只算新增容量，不算旧芯片更换和非 AI 开支；'
      + '每瓦造价用 2026 年的值，已含芯片，所以算力增长通过电力增长进入。',
  },
  {
    id: 'aiPower2027', label: '2027 年初 AI 用电', unit: 'GW', actual: A.aiPower2027, logSpace: true, kind: 'observed',
    model: (l) => l.atEnd.aiPowerGW,
    note: '与 2027 起点 P0 = 35 GW 比；模型值 = 2019 起点功率 × 模型的电力增长。',
  },
  {
    // v1.4：样本外——v 的先验从 ChatGPT 之后起算，不借用回测。判定第一次运行之前写死（NOT_AR_MIN_SHARE）。
    id: 'notAR2027', label: '2027 年前没到 AR', unit: '是否', actual: A.notArBefore2027, logSpace: false, kind: 'observed',
    shareTest: { minShare: NOT_AR_MIN_SHARE },
    model: (l) => (l.arReached ? 0 : 1),
    note: '从 2019 起跑、到 2027.0 时世界层还没记下 AR（G < G_AR，G_AR,2019 = max(下限, (logit 0.997 − logit a_R0,2019)/v)·stall）的世界线占比，'
      + '≥ 10% 即通过。约束的是研究自动化斜率 v 与 2019 年的 a_R0：v 太大，多数世界线 2027 年前就到 AR，与现实不符。',
  },
  {
    id: 'aR2027', label: '2027 年初已自动化的研究任务', unit: '份额', actual: A.researchAutomation2027, logSpace: false, kind: 'consistency',
    model: (l) => l.atEnd.aR,
    note: '与 2027 先验 a_R0（v1.2：0.5–0.9；v1.1 是 0.6–0.9；v1 是 0.4–0.8）比；“实际值”本身是先验，不是观测。',
  },
  {
    id: 'aCog2027', label: '2027 年初认知类已在用份额', unit: '份额', actual: A.cognitiveInUse2027, logSpace: true, kind: 'consistency',
    model: (l) => l.atEnd.aCog,
    note: '与 2027 起点的认知类在用份额比（priors.ts startCogShare()，v1 约 2.45%）；这是设定值。',
  },
  {
    id: 'speedup2027', label: '2027 年初研究提速倍数', unit: '×', actual: A.researchSpeedup2027, logSpace: false, kind: 'consistency',
    model: (l) => l.atEnd.researchSpeedup,
    note: '模型的研究提速读数（v1.3.1 起 CES 口径：同样的人和实验算力，有 AI 助力的研究速度 ÷ 没有的，world.researchSpeedup；v1.3 及以前只算人力项 m_L^α_L），'
      + '与 2027 先验隐含的起点提速倍数比（数据项见 backtest2019.ts 的 researchSpeedup2027；v1.2 时中位 1.59，八成区间 1.23–2.44；v1.1 是 1.72，1.29–2.60；v1 是 1.4，1.2–1.9）。',
  },
  {
    // 实际值是第三方估计而不是观测 → reference，不计入退出码（M2 第二波说明 B.1）。
    id: 'launchCost', label: 'Falcon 9 内部入轨成本 2026（参考）', unit: 'USD/kg', actual: A.launchCostPerKg, logSpace: true, kind: 'reference',
    derived: '游戏层 launch.ts starshipCostPerKgFrom，代入 2019 年初的成本构成和 2026 年实际的复用次数与频次',
    sample: (n, seed) => launchCostSample(n, seed ^ STANDALONE_SEED_SALT.launchCost),
    note: '每 kg = (可复用部分造价 / N + 翻修 + 二级与推进剂 + 发射台固定成本 × 台数 / 年次数) / 运力；二级不回收，记在每次的一次性成本里。'
      + '实际值是第三方估计（两篇，1,100 万–1,374 万美元/次），不是观测，只作参考。挂牌价（2026 年约 4,250 美元/kg）在涨，是定价不是成本，不比。',
  },
  {
    // 实际值 1,360 万是 SpaceX 财报口径的观测 → observed（INDICATOR_CLASSES 的定义：2026 年的真实观测）。
    // M2 B 第二轮：上限按网络容量（分代加权的在运行卫星数）。方法见 backtest2019.ts STARLINK_CAPACITY_BACKTEST。
    id: 'starlink', label: 'Starlink 订户 2026-09-30（上限按容量）', unit: 'count', actual: A.starlinkSubscribers, logSpace: true, kind: 'observed',
    derived: '游戏层 companies.ts fitLogisticWithCapacity + starlinkSubscriberStep，参数只用 2023.0 之前的点',
    sample: (n, seed) => starlinkCapacitySample(n, seed ^ STANDALONE_SEED_SALT.starlink),
    note: '样本外：dS/dt = r·S·(1 − S/(k·C(t)))，r、k 只用 2023.0 之前的 7 个订户点拟合（服务 2020-10 才开始，起点晚于 2019 年初）；'
      + 'C(t) 是分代加权的在运行卫星数（V1.x = 1、V2 mini = 4、D2C = 0、V3 = 40），截止日之后用实际值外推到 2026-09-30。区间来自给拟合点加 ±10% 噪声重拟合。',
  },
  {
    // 上一轮的主方法，已被上面按容量的版本取代；保留失败记录，不删（参考类，不计入任何汇总）。
    id: 'starlinkByCount', label: 'Starlink 订户 2026-09-30（按颗数，已被取代）', unit: 'count', actual: A.starlinkSubscribers, logSpace: true, kind: 'reference',
    derived: '上一轮：fitLogisticFromSeries（常数上限）+ 每颗在运行卫星的用户上限不变',
    sample: (n, seed) => starlinkByCountSample(n, seed ^ STANDALONE_SEED_SALT.starlink),
    note: 'M2 第二波的主结果（不通过）。被取代的原因：每颗卫星的容量在涨（V2 mini 约为早期型号的 4 倍），上限应跟网络容量走而不是颗数；'
      + '2022 年底每颗在运行卫星约 330 个订户，2026 年约 1,400 个。只作对照。',
  },
];

export function registerIndicator(ind: Indicator): void {
  if (INDICATORS.some((x) => x.id === ind.id)) throw new Error(`指标 id 重复：${ind.id}`);
  INDICATORS.push(ind);
}

export interface IndicatorResult {
  indicator: Indicator;
  /** 每条世界线的模型值；pending 为 null。 */
  values: Float64Array | null;
  verdict: Verdict | null;
}

export function evaluateIndicators(run: BacktestRun, indicators: readonly Indicator[] = INDICATORS): IndicatorResult[] {
  return indicators.map((ind) => {
    if ((!ind.model && !ind.sample) || ind.kind === 'pending') return { indicator: ind, values: null, verdict: null };
    const values = ind.sample ? ind.sample(run.n, run.seed) : Float64Array.from(run.lines, ind.model!);
    const verdict = ind.shareTest ? judgeShare(values, ind.shareTest.minShare) : judge(values, ind.actual.value, ind.actual.range);
    return { indicator: ind, values, verdict };
  });
}

/** 退出码规则：只有 observed 类指标落在 80% 区间外才算不通过。 */
export function anyObservedMiss(results: readonly IndicatorResult[]): boolean {
  return results.some((r) => r.indicator.kind === 'observed' && r.verdict !== null && !r.verdict.inside);
}

/** 某一类指标的汇总：有判定的条数、在区间内的条数、不通过的指标（顺序同注册表）。 */
export interface ClassSummary { cls: IndicatorClass; judged: number; passed: number; failed: IndicatorResult[] }

export function summarizeClass(results: readonly IndicatorResult[], cls: IndicatorClass): ClassSummary {
  const rs = results.filter((r) => r.indicator.kind === cls && r.verdict !== null);
  return { cls, judged: rs.length, passed: rs.filter((r) => r.verdict!.inside).length, failed: rs.filter((r) => !r.verdict!.inside) };
}

// ============================================================================
// 游戏层的两项：入轨成本（参考）、Starlink 订户（观测）
// ============================================================================
// 方法在第一次运行之前定好（数据与理由在 src/data/backtest2019.ts 的 FALCON_2019 / FALCON_2026 / STARLINK_BACKTEST）：
// - 都直接调游戏层的纯函数，不另写方程。
// - 模型值的区间来自参数不确定性的抽样：n 次（= 回测条数），种子 = 回测种子 XOR 各自的盐；判定用同一个 judge（实际值是否在 p10–p90 内）。
// - 结果是什么就报告什么；截止日、区间、判定规则都不随结果改。

/** 在一个区间输入上抽一个数。 */
export function drawRange(r: Pick<SourcedRange, 'lo' | 'hi' | 'dist'>, rng: Rng): number {
  const u = rng.next();
  return r.dist === 'logUniform' ? r.lo * Math.pow(r.hi / r.lo, u) : r.lo + (r.hi - r.lo) * u;
}

/** 区间的中点（对数均匀取几何中点），用来给出点估计。 */
export function rangeMid(r: Pick<SourcedRange, 'lo' | 'hi' | 'dist'>): number {
  return r.dist === 'logUniform' ? Math.sqrt(r.lo * r.hi) : (r.lo + r.hi) / 2;
}

/** 入轨成本的一组抽样值（毛利率、翻修比例、推进剂、复用次数 N、2026 年发射次数）。 */
export interface FalconDraw { grossMargin: number; refurbFraction: number; propellantUsd: number; reuses: number; flightsPerYear: number }

/**
 * 把 2019 年初的成本构成和 2026 年实际的复用与频次拼成游戏公式的一组输入（launch.ts StarshipCostInputs）：
 * - 总成本 T = 挂牌价 × (1 − 毛利率)。
 * - 可复用部分 V = (一级 + 整流罩) × T，复用 N 次；翻修 = 翻修比例 × V。
 * - 二级不回收：二级造价 + 推进剂记在每次的一次性成本里（公式里不被 N 摊薄的那一项 propellantUsdPerFlight）。
 * - 发射台固定成本：F × 台数 = 0.1 T × 2018 年发射次数（“发射本身约 10%”按 2018 年的节奏折成年固定成本）；2026 年按实际次数分摊。
 * - 运力 17,400 kg。
 */
export function falconCostInputs(d: FalconDraw): StarshipCostInputs {
  const F = FALCON_2019;
  const T = F.listPrice.value * (1 - d.grossMargin);
  const padFixedTotalPerYear = F.shares.launch * T * F.launches2018.value;
  return {
    vehicleCostUsd: (F.shares.stage1 + F.shares.fairing) * T,
    reuses: d.reuses,
    refurbFraction: d.refurbFraction,
    propellantUsdPerFlight: F.shares.stage2 * T + d.propellantUsd,
    padFixedUsdPerYear: padFixedTotalPerYear / F.pads.value,
    pads: F.pads.value,
    flightsPerYear: d.flightsPerYear,
    payloadKg: F.payloadKg.value,
  };
}

/** 所有区间取中点时的抽样值（点估计）。 */
export function falconMidDraw(): FalconDraw {
  return {
    grossMargin: rangeMid(FALCON_2019.grossMargin), refurbFraction: rangeMid(FALCON_2019.refurbFraction),
    propellantUsd: rangeMid(FALCON_2019.propellant), reuses: rangeMid(FALCON_2026.reuses), flightsPerYear: rangeMid(FALCON_2026.flightsPerYear),
  };
}

/** 2026 年 Falcon 9 内部入轨成本的 n 个模型值，美元/kg。各输入独立、按各自的区间抽样（顺序固定）。 */
export function launchCostSample(n: number, seed: number): Float64Array {
  const rng = createRng(seed);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const d: FalconDraw = {
      grossMargin: drawRange(FALCON_2019.grossMargin, rng),
      refurbFraction: drawRange(FALCON_2019.refurbFraction, rng),
      propellantUsd: drawRange(FALCON_2019.propellant, rng),
      reuses: drawRange(FALCON_2026.reuses, rng),
      flightsPerYear: drawRange(FALCON_2026.flightsPerYear, rng),
    };
    out[i] = starshipCostPerKgFrom(falconCostInputs(d));
  }
  return out;
}

// ---- Starlink（M2 B 第二轮）：上限按网络容量 ----
// 方法（第一次运行之前定，见 backtest2019.ts STARLINK_CAPACITY_BACKTEST）：
// C(t) = O(t) × Σ w_g·L_g(t) / Σ L_g(t)（分代加权的在运行卫星数）；dS/dt = r·S·(1 − S/(k·C(t)))；
// (r, k) 用截止日之前的订户点按 fitLogisticWithCapacity 拟合；截止日之后 C(t) 用实际值外推。

type TV = Pick<SourcedPoint, 't' | 'value'>;

/** 累计量的线性插值（两端取端点值）。 */
export function linearAt(points: readonly TV[], t: number): number {
  if (t <= points[0].t) return points[0].value;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    if (t <= b.t) return a.value + (b.value - a.value) * (t - a.t) / (b.t - a.t);
  }
  return points[points.length - 1].value;
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** 容量指数的选项：V2 mini 的权重（主方法 4）、是否扣 V1 的离轨（敏感性 c）。 */
export interface CapacityIndexOptions { v2miniWeight?: number; v1Loss?: boolean }

/** 时刻 t 的容量指数（V1 等效在运行卫星）。 */
export function starlinkCapacityIndexAt(t: number, o: CapacityIndexOptions = {}): number {
  const M = STARLINK_CAPACITY_BACKTEST, G = STARLINK_LAUNCHED_BY_GEN;
  const w = { ...M.weights, v2mini: o.v2miniWeight ?? M.weights.v2mini };
  const loss = o.v1Loss ? M.v1Loss.total * clamp01((t - M.v1Loss.start) / (M.v1Loss.end - M.v1Loss.start)) : 0;
  const v1 = Math.max(0, linearAt(G.v1, t) - loss);
  const dtc = G.snapshot.dtcInOrbit * clamp01((t - M.dtcRamp.start) / (M.dtcRamp.end - M.dtcRamp.start));
  const v2 = Math.max(0, linearAt(G.v2mini, t) - dtc);
  // V3 到 2026-12-05 在运行 0 颗（snapshot.v3Operational），所以 V3 项为 0。
  const total = v1 + v2 + dtc;
  const meanWeight = total > 0 ? (w.v1 * v1 + w.v2mini * v2 + w.dtc * dtc) / total : w.v1;
  return seriesValueAt(STARLINK_OPERATING_SATS, t) * meanWeight;
}

/** 容量指数的点列（每周一点，indexStart–indexEnd），给拟合与外推做插值用。 */
export function starlinkCapacityIndexSeries(o: CapacityIndexOptions = {}): TV[] {
  const M = STARLINK_CAPACITY_BACKTEST;
  const out: TV[] = [];
  const n = Math.round((M.indexEnd - M.indexStart) / M.indexStepYears);
  for (let i = 0; i <= n; i++) {
    const t = i === n ? M.indexEnd : M.indexStart + i * M.indexStepYears;
    out.push({ t, value: starlinkCapacityIndexAt(t, o) });
  }
  return out;
}

/** 按容量的拟合结果。 */
export interface StarlinkCapacityFit {
  cutoff: number;
  /** 用到的订户点对数（两端都在容量序列范围内）。 */
  pairs: number;
  r: number;
  /** 每单位容量的用户上限；看不出容量约束时为 null（按纯指数外推）。 */
  k: number | null;
  /** 外推起点：截止日之前最后一个订户点。 */
  tLast: number;
  nLast: number;
}

export function fitStarlinkCapacity(points: readonly TV[], cutoff: number, capacity: readonly TV[]): StarlinkCapacityFit {
  const used = points.filter((p) => p.t < cutoff);
  const fit = fitLogisticWithCapacity(used, capacity);
  const last = used[used.length - 1];
  return { cutoff, pairs: fit.pairs, r: fit.r, k: fit.k, tLast: last.t, nLast: last.value };
}

/**
 * 从拟合的起点按容量序列外推到 target（每步 stepYears，容量取步长中点的值；序列之外取端点值）。
 * 需求上限与游戏同一个（START.spacex.starlinkDemandCap，M4 修复 G1）；2019–2026 年的订户远在它之下。
 */
export function projectStarlinkCapacity(fit: StarlinkCapacityFit, capacity: readonly TV[], target: number = STARLINK_BACKTEST.target,
  stepYears: number = STARLINK_BACKTEST.stepYears): number {
  let n = fit.nLast, t = fit.tLast;
  const demandCap = START.spacex.starlinkDemandCap.value;
  while (t < target) {
    const dt = Math.min(stepYears, target - t);
    n = fit.k === null ? n * Math.exp(fit.r * dt) : starlinkSubscriberStep(n, seriesValueAt(capacity, t + dt / 2), { r: fit.r, k: fit.k, demandCap }, dt);
    t += dt;
  }
  return n;
}

/** 一种按容量的设定：截止日 + 容量序列。 */
export interface StarlinkCapacitySetup { id: string; label: string; cutoff: number; capacity: readonly TV[]; inSample: boolean }

/** 主方法与预先定好的敏感性设定（顺序固定；第一个是主判定）。 */
export function starlinkCapacitySetups(): StarlinkCapacitySetup[] {
  const M = STARLINK_CAPACITY_BACKTEST, cutoff = STARLINK_BACKTEST.cutoff;
  return [
    { id: 'main', label: `主方法：V2 mini 权重 ${M.weights.v2mini}`, cutoff, capacity: starlinkCapacityIndexSeries(), inSample: false },
    ...M.sensitivityV2miniWeights.map((w) => ({
      id: `v2w${w}`, label: `(a) V2 mini 权重 ${w}`, cutoff, capacity: starlinkCapacityIndexSeries({ v2miniWeight: w }), inSample: false,
    })),
    {
      id: 'tbps', label: '(b) SpaceX 全网 Tbps 直接做 C(t)，拟合 2025.0–2026.5（样本内一致性检查）',
      cutoff: STARLINK_BACKTEST.target, capacity: HISTORY.starlinkCapacity.points, inSample: true,
    },
    { id: 'v1loss', label: '(c) V1 扣离轨', cutoff, capacity: starlinkCapacityIndexSeries({ v1Loss: true }), inSample: false },
  ];
}

/** 不加噪声的点估计。 */
export function starlinkCapacityPointForecast(setup: StarlinkCapacitySetup = starlinkCapacitySetups()[0]): { fit: StarlinkCapacityFit; value: number } {
  const fit = fitStarlinkCapacity(STARLINK_SUBSCRIBERS_TABLE, setup.cutoff, setup.capacity);
  return { fit, value: projectStarlinkCapacity(fit, setup.capacity) };
}

/** 截止日之前的每个点乘 exp(σ·z) 再拟合、外推，n 次（σ = STARLINK_BACKTEST.noiseSigmaLn）。截止日之后的订户点不进入计算。 */
export function starlinkCapacitySample(n: number, seed: number, setup: StarlinkCapacitySetup = starlinkCapacitySetups()[0]): Float64Array {
  const rng = createRng(seed);
  const used = STARLINK_SUBSCRIBERS_TABLE.filter((p) => p.t < setup.cutoff);
  const sigma = STARLINK_BACKTEST.noiseSigmaLn;
  const noisy = used.map((p) => ({ t: p.t, value: p.value }));
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < used.length; j++) noisy[j].value = used[j].value * Math.exp(sigma * gauss(rng));
    out[i] = projectStarlinkCapacity(fitStarlinkCapacity(noisy, setup.cutoff, setup.capacity), setup.capacity);
  }
  return out;
}

// ---- Starlink（M2 第二波，已被取代）：常数上限拟合 + 每颗在运行卫星的用户上限不变 ----
// 保留作对照（INDICATORS 里的 starlinkByCount，参考类）。

/** 按颗数的样本外拟合：只用 t < cutoff 的点。 */
export interface StarlinkFit {
  cutoff: number;
  /** 用到的点数。 */
  points: number;
  r: number;
  /** 拟合期末的用户上限；序列看不出减速时为 null（此时按纯指数外推）。 */
  K: number | null;
  /** 每颗在运行卫星的用户上限 = K / 最后一个点时刻的在运行卫星数；K 为 null 时为 null。 */
  subsPerSatellite: number | null;
  tLast: number;
  nLast: number;
}

export function fitStarlinkByCount(points: readonly TV[], cutoff: number, sats: readonly TV[] = STARLINK_OPERATING_SATS): StarlinkFit {
  const used = points.filter((p) => p.t < cutoff);
  const fit = fitLogisticFromSeries(used);
  const last = used[used.length - 1];
  const K = fit.K !== null && fit.K > 0 ? fit.K : null;
  return {
    cutoff, points: used.length, r: fit.r, K,
    subsPerSatellite: K === null ? null : K / seriesValueAt(sats, last.t),
    tLast: last.t, nLast: last.value,
  };
}

export function projectStarlinkByCount(fit: StarlinkFit, target: number = STARLINK_BACKTEST.target,
  sats: readonly TV[] = STARLINK_OPERATING_SATS, stepYears: number = STARLINK_BACKTEST.stepYears): number {
  let n = fit.nLast, t = fit.tLast;
  const demandCap = START.spacex.starlinkDemandCap.value; // 与游戏同一个需求上限（M4 修复 G1）
  while (t < target) {
    const dt = Math.min(stepYears, target - t);
    if (fit.subsPerSatellite === null) n *= Math.exp(fit.r * dt);
    else n = starlinkSubscriberStep(n, seriesValueAt(sats, t + dt / 2), { r: fit.r, k: fit.subsPerSatellite, demandCap }, dt);
    t += dt;
  }
  return n;
}

export function starlinkByCountPointForecast(cutoff: number = STARLINK_BACKTEST.cutoff): { fit: StarlinkFit; value: number } {
  const fit = fitStarlinkByCount(STARLINK_SUBSCRIBERS_TABLE, cutoff);
  return { fit, value: projectStarlinkByCount(fit) };
}

export function starlinkByCountSample(n: number, seed: number, cutoff: number = STARLINK_BACKTEST.cutoff): Float64Array {
  const rng = createRng(seed);
  const used = STARLINK_SUBSCRIBERS_TABLE.filter((p) => p.t < cutoff);
  const sigma = STARLINK_BACKTEST.noiseSigmaLn;
  const out = new Float64Array(n);
  const noisy = used.map((p) => ({ t: p.t, value: p.value }));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < used.length; j++) noisy[j].value = used[j].value * Math.exp(sigma * gauss(rng));
    out[i] = projectStarlinkByCount(fitStarlinkByCount(noisy, cutoff));
  }
  return out;
}
