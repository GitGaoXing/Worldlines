// backtest.ts — 回测：把世界层的起点换成 2019-01-01，用同一套方程推到 2026 年底，和实际值比。
// 纯 TypeScript：没有 I/O，没有 Node API；随机数只走 sim/rng.ts。
// 数据（起点、2019 先验、实际值、敏感度选项）全部在 src/data/backtest2019.ts。
// 指标分四类（INDICATOR_CLASSES）：observed（2026 年的真实观测，只有它决定退出码）、consistency（与 2027 起点设定的自洽性，
// 照样判定并单独汇总，失败必须显示）、reference（口径不同，只作参考）、pending（模型还没有对应的量，待 M2）。

import {
  ACTUAL_2026, BACKTEST_END, BACKTEST_LAST_YEAR, PRIORS_2019, worldStart2019Spec, type BacktestDatum,
  type Sensitivity2019,
} from '../data/backtest2019';
import { sampleParams, W_PER_GW, type PriorSpec, type WorldParams } from '../data/priors';
import { createRng } from '../sim/rng';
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
}

export interface BacktestOptions {
  n: number;
  seed: number;
  /** 先验表，默认 PRIORS_2019。 */
  priors?: readonly PriorSpec[];
  /** 起点，默认 2019（backtest2019.ts）。 */
  start?: WorldStart;
}

export interface BacktestRun {
  n: number;
  seed: number;
  start: WorldStart;
  lines: BacktestLine[];
}

export const START_2019_WORLD: WorldStart = makeWorldStart(worldStart2019Spec());

/** 把敏感度选项换算成先验表和起点。 */
export function sensitivitySetup(alt: Sensitivity2019): { priors: readonly PriorSpec[]; start: WorldStart } {
  const repl = new Map((alt.priors ?? []).map((s) => [s.key, s] as const));
  const priors = PRIORS_2019.map((s) => repl.get(s.key) ?? s);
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
  return { p, atLastYear: atLastYear ?? atEnd, atEnd };
}

export function runBacktest(opts: BacktestOptions): BacktestRun {
  const priors = opts.priors ?? PRIORS_2019;
  const start = opts.start ?? START_2019_WORLD;
  const rng = createRng(opts.seed);
  const lines: BacktestLine[] = [];
  for (let i = 0; i < opts.n; i++) lines.push(runBacktestLine(sampleParams(rng, {}, priors), start));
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
    id: 'aR2027', label: '2027 年初已自动化的研究任务', unit: '份额', actual: A.researchAutomation2027, logSpace: false, kind: 'consistency',
    model: (l) => l.atEnd.aR,
    note: '与 2027 先验 a_R0（0.4–0.8）比；“实际值”本身是先验，不是观测。',
  },
  {
    id: 'aCog2027', label: '2027 年初认知类已在用份额', unit: '份额', actual: A.cognitiveInUse2027, logSpace: true, kind: 'consistency',
    model: (l) => l.atEnd.aCog,
    note: '与 2027 起点的认知类在用份额比（priors.ts startCogShare()，v1 约 2.45%）；这是设定值。',
  },
  {
    id: 'speedup2027', label: '2027 年初研究提速倍数', unit: '×', actual: A.researchSpeedup2027, logSpace: false, kind: 'consistency',
    model: (l) => l.atEnd.researchSpeedup,
    note: '模型的 m_L^α_L，与 2027 先验隐含的 1.4 倍（1.2–1.9）比。',
  },
  {
    id: 'launchCost', label: '入轨成本（Falcon 9 挂牌价）', unit: 'USD/kg', actual: A.launchCostPerKg, logSpace: true, kind: 'pending',
    note: '待 M2：发射学习曲线属于游戏层经济模块，还没有实现。',
  },
  {
    id: 'starlink', label: 'Starlink 订户', unit: 'count', actual: A.starlinkSubscribers, logSpace: true, kind: 'pending',
    note: '待 M2：Starlink 需求模型属于游戏层经济模块，还没有实现。',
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
    if (!ind.model || ind.kind === 'pending') return { indicator: ind, values: null, verdict: null };
    const values = Float64Array.from(run.lines, ind.model);
    return { indicator: ind, values, verdict: judge(values, ind.actual.value, ind.actual.range) };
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
