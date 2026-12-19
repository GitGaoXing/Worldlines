// montecarlo.ts — 推演模式：对世界线参数做蒙特卡洛，汇总成报告。
// 统计口径、分组、舍入与 prototype/world_v1.mjs 的命令行部分逐项相同；报告的前九个键与原型写出的 JSON 一致。
// 纯函数：没有 I/O，没有 console，没有 Node API。

import {
  paradigmFor, priorsFor, sampleParams, T_END, type ArThresholdMode, type PriorModel, type ScalarParamKey, type WorldParams,
} from '../data/priors';
import { createRng, type Rng } from '../sim/rng';
import { horizonHours, researchSpeedup, runWorldLine, type MilestoneKey, type MilestoneRecord } from '../sim/world';

// ============================================================================
// 统计工具（原型 pct / spearman 的逐字移植）
// ============================================================================

/** 线性插值分位数，等于原型的 pct。空数组返回 NaN。 */
export function quantile(arr: ArrayLike<number>, q: number): number {
  const a = Array.prototype.slice.call(arr).sort((x: number, y: number) => x - y) as number[];
  if (!a.length) return NaN;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}

/** Spearman 秩相关，等于原型的 spearman（并列按原顺序排名，不取平均秩）。 */
export function spearman(x: readonly number[], y: readonly number[]): number {
  const rank = (v: readonly number[]): number[] => {
    const idx = v.map((_, i) => i).sort((a, b) => v[a] - v[b]);
    const r = new Array<number>(v.length);
    idx.forEach((k, i) => (r[k] = i));
    return r;
  };
  const rx = rank(x), ry = rank(y), n = x.length, m = (n - 1) / 2;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (rx[i] - m) * (ry[i] - m); sxx += (rx[i] - m) ** 2; syy += (ry[i] - m) ** 2; }
  return sxy / Math.sqrt(sxx * syy);
}

// ============================================================================
// 报告定义
// ============================================================================

/** 报告里的里程碑，顺序同原型。 */
export const FORECAST_MILESTONES = [
  'AR', 'AGI', 'ROUTINE50', 'COG50', 'COG90', 'ROB', 'ASI', 'GWP10', 'GWP30', 'ROBOT1B', 'PHYS50', 'P1TW', 'K1', 'K2',
  'C0', 'C1', 'C2', 'C3', 'C4', 'C5',
] as const satisfies readonly MilestoneKey[];
export type ForecastMilestone = (typeof FORECAST_MILESTONES)[number];

/** 按年概率表的里程碑与年份。 */
export const BY_YEAR_MILESTONES = ['AR', 'AGI', 'ROUTINE50', 'COG50', 'COG90', 'ASI', 'GWP10', 'GWP30', 'PHYS50', 'P1TW'] as const satisfies readonly MilestoneKey[];
export type ByYearMilestone = (typeof BY_YEAR_MILESTONES)[number];
export const BY_YEAR_YEARS = [2027, 2028, 2029, 2030, 2032, 2035, 2040, 2050] as const;

/** 里程碑表的分位点。 */
export const MS_QS = [0.1, 0.25, 0.5, 0.75, 0.9] as const;
/** 未到达的里程碑在统计里记作 T_END + 1（原型 date()）。 */
export const UNREACHED = T_END + 1;
/** 时间跨度翻倍天数的换算：一年 365 天（原型口径）。 */
export const DAYS_PER_YEAR = 365;
/** 电力约束推迟的统计只重跑前这么多条。 */
const POWER_DELAY_MAX_RUNS = 2000;
/** 条件推演每个情景的条数。 */
const CONDITIONAL_RUNS = 1500;

/**
 * 路标分组：按 AR 年份 [arFrom, arTo)。未到达的 AR 记作无穷大（落在最后一组）。
 * 推演报告（runForecast）和加权汇总（ensemble.summarize）共用这张表。
 */
export const SIGNPOST_AR_GROUPS: readonly { name: string; arFrom: number; arTo: number }[] = [
  { name: '全部', arFrom: -Infinity, arTo: Infinity },
  { name: 'AR ≤ 2029', arFrom: -Infinity, arTo: 2030 },
  { name: 'AR 2030–2032', arFrom: 2030, arTo: 2033 },
  { name: 'AR ≥ 2033', arFrom: 2033, arTo: Infinity },
];
/** 第一组“全部”不看 AR（包括未到达的）。 */
function inArGroup(g: { arFrom: number; arTo: number }, ar: number): boolean {
  if (g.arFrom === -Infinity && g.arTo === Infinity) return true;
  return ar >= g.arFrom && (ar < g.arTo || g.arTo === Infinity);
}
export { inArGroup as inSignpostGroup };
const SIGNPOST_GROUPS: readonly [string, (r: RunRecord) => boolean][] = SIGNPOST_AR_GROUPS.map(
  (g): [string, (r: RunRecord) => boolean] => [g.name, (r) => inArGroup(g, date(r.ms, 'AR'))],
);

/**
 * 条件推演：固定一个假设，其余照常抽样（种子 = seed + 1）。v1.4：门槛三行换成研究自动化斜率 v（v 高 → AR 早）。
 * v1.5：v 三行换成新先验的 0.8 / 1.2 / 2.0（约 p10、中位、p95），加一行 θ = 1（认知四类部署照 v1.4 的一阶追赶，看部署改动单独的作用）。
 * 与原型命令行同一张清单、同一个顺序。
 */
export const CONDITIONAL_CASES: readonly [string, Partial<WorldParams>][] = [
  ['v = 0.8', { v: 0.8 }],
  ['v = 1.2', { v: 1.2 }],
  ['v = 2.0', { v: 2.0 }],
  ['θ = 1（部署照 v1.4）', { depTheta: 1 }],
  ['不设撞墙情景', { stall: 1 }],
  ['不设寒冬与监管', { winter: false, gov: false }],
];
/** v1.4 的条件推演（model = 'v1.4' 的旧式对照用，输出与 v1.4 逐位相同）：v 三行是 v1.4 先验的 0.6 / 0.95 / 1.5。 */
export const V14_CONDITIONAL_CASES: readonly [string, Partial<WorldParams>][] = [
  ['v = 0.6', { v: 0.6 }],
  ['v = 0.95', { v: 0.95 }],
  ['v = 1.5', { v: 1.5 }],
  ['不设撞墙情景', { stall: 1 }],
  ['不设寒冬与监管', { winter: false, gov: false }],
];
/** v1.3.1 的条件推演（arThreshold = 'horizon' 的旧式对照用，输出与 v1.3.1 逐位相同）。 */
export const LEGACY_CONDITIONAL_CASES: readonly [string, Partial<WorldParams>][] = [
  ['H_AR = 2,000 h', { H_AR: 2000 }],
  ['H_AR = 20,000 h', { H_AR: 20000 }],
  ['H_AR = 200,000 h', { H_AR: 200000 }],
  ['不设撞墙情景', { stall: 1 }],
  ['不设寒冬与监管', { winter: false, gov: false }],
];

/**
 * 敏感度：目标里程碑与参与排序的参数（与原型同一张清单；v1.3.1 起 AR、COG50、ASI 三组加 σ_R）。
 * v1.4：H_AR 不再进任何计算，换成 v；a_R0 现在直接进 G_AR = max(下限, (logit 0.997 − logit a_R0)/v)·stall，四个里程碑都经 G_AR
 * （COG50 经 G_AGI = G_AR + Δ_AGI 和研究提速，ASI 经 G_AR 之后的阶梯，PHYS50 经 G_ROB = G_AR + Δ_ROB），所以 a_R0 加进 COG50、ASI、
 * PHYS50 三组（AR 组本来就有）。κ、H0 不再影响门槛，只经时间跨度读数进来，仍留在清单里便于和 v1.3.1 对照。
 * v1.5：加 ROUTINE50、COG90 两组（清单同 COG50），认知四类部署的 θ（depTheta）进 ROUTINE50、COG50、COG90 三组。θ 只经部署进来，
 * 对 AR、ASI 只有经认知在用份额抬算力需求的间接作用，对 PHYS50 没有直接作用（体力两类不用 Bass 形），这三组不加。
 */
const COG_SENSITIVITY: ScalarParamKey[] = ['v', 'aR0', 'kappa', 'dAGI', 'tauDep', 'depTheta', 'gS0', 'gK0', 'aL', 'sigR', 'stall'];
export const SENSITIVITY_SETS: readonly [MilestoneKey, ScalarParamKey[]][] = [
  ['AR', ['v', 'kappa', 'H0', 'stall', 'gS0', 'gK0', 'gKinf', 'psiMax', 'aL', 'aX', 'sigR', 'aR0', 'nu', 'winter', 'gov', 'b0', 'gB']],
  ['ROUTINE50', COG_SENSITIVITY],
  ['COG50', COG_SENSITIVITY],
  ['COG90', COG_SENSITIVITY],
  ['ASI', ['v', 'aR0', 'kappa', 'gS0', 'aL', 'aX', 'sigR', 'Smax', 'b0', 'gB', 'gEff0', 'effMax', 'stall']],
  ['PHYS50', ['v', 'aR0', 'dROB', 'tauDep', 'gRob', 'prod0', 'Tind', 'kappa']],
];
/** v1.4 的敏感度清单（model = 'v1.4' 的旧式对照用）。 */
export const V14_SENSITIVITY_SETS: readonly [MilestoneKey, ScalarParamKey[]][] = [
  ['AR', ['v', 'kappa', 'H0', 'stall', 'gS0', 'gK0', 'gKinf', 'psiMax', 'aL', 'aX', 'sigR', 'aR0', 'nu', 'winter', 'gov', 'b0', 'gB']],
  ['COG50', ['v', 'aR0', 'kappa', 'dAGI', 'tauDep', 'gS0', 'gK0', 'aL', 'sigR', 'stall']],
  ['ASI', ['v', 'aR0', 'kappa', 'gS0', 'aL', 'aX', 'sigR', 'Smax', 'b0', 'gB', 'gEff0', 'effMax', 'stall']],
  ['PHYS50', ['v', 'aR0', 'dROB', 'tauDep', 'gRob', 'prod0', 'Tind', 'kappa']],
];
/** v1.3.1 的敏感度清单（arThreshold = 'horizon' 的旧式对照用）。 */
export const LEGACY_SENSITIVITY_SETS: readonly [MilestoneKey, ScalarParamKey[]][] = [
  ['AR', ['H_AR', 'kappa', 'H0', 'stall', 'gS0', 'gK0', 'gKinf', 'psiMax', 'aL', 'aX', 'sigR', 'aR0', 'nu', 'winter', 'gov', 'b0', 'gB']],
  ['COG50', ['H_AR', 'kappa', 'dAGI', 'tauDep', 'gS0', 'gK0', 'aL', 'sigR', 'stall']],
  ['ASI', ['H_AR', 'kappa', 'gS0', 'aL', 'aX', 'sigR', 'Smax', 'b0', 'gB', 'gEff0', 'effMax', 'stall']],
  ['PHYS50', ['H_AR', 'dROB', 'tauDep', 'gRob', 'prod0', 'Tind', 'kappa']],
];

export interface MilestoneQuantiles { p10: number; p25: number; p50: number; p75: number; p90: number; reached: number }
export type Tri = [number, number, number];
export interface SignpostRow {
  share: number;
  dblDays2027: Tri; h2027: Tri; h2028: Tri; softOOM2027: Tri; power2028: Tri; power2030: Tri; cog2028: Tri; cog2030: Tri;
}
export interface ConditionalRow { AR: number; AGI: number; COG50: number; ASI: number }
/** 路标分组表的一行（v1，原型同名键）：中位数未到达（+∞）记作 null。 */
export interface SignpostTableRow { share: number; pARbefore2030: number; arMedian: number | null; cog50Median: number | null }

/** 路标分组表的门槛：2027 年时间跨度翻倍天数 120 / 160 天，年底时间跨度 1,200 / 225 小时（起点中位 60 h 的 20 倍和 3.75 倍；v1 是 800 / 150）；“AR 在 2030 年前”。 */
export const SIGNPOST_TABLE_DBL_FAST = 120;
export const SIGNPOST_TABLE_DBL_SLOW = 160;
export const SIGNPOST_TABLE_H_HIGH = 1200;
export const SIGNPOST_TABLE_H_LOW = 225;
export const SIGNPOST_TABLE_AR_BY = 2030;
/** 路标分组表的分组名（顺序同原型）。 */
export const SIGNPOST_TABLE_GROUPS = [
  '先验，不看读数', '翻倍时间短于 120 天', '翻倍时间 120–160 天', '翻倍时间长于 160 天', '年底时间跨度超过 1,200 h', '年底时间跨度不到 225 h',
] as const;

/** 中位数，未到达记作 +∞（原型 medianInf）：线性插值，上端是 +∞ 时结果是 +∞。 */
export function medianInf(arr: readonly number[]): number {
  const a = arr.slice().sort((x, y) => x - y);
  if (!a.length) return NaN;
  const i = (a.length - 1) * 0.5, lo = Math.floor(i), hi = Math.ceil(i);
  if (lo === hi || a[lo] === a[hi]) return a[lo];
  if (a[hi] === Infinity) return Infinity;
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}

/** 与 prototype/forecast_v1.json 同构、同舍入的部分。 */
export interface ForecastJson {
  N: number;
  seed: number;
  milestones: Record<ForecastMilestone, MilestoneQuantiles>;
  byYear: Record<ByYearMilestone, Record<string, number>>;
  signposts: Record<string, SignpostRow>;
  /** v1：按 2027 年的读数分组的表（WORLD_MODEL.md「路标」第二张表的口径），check:calibrate 的参照。 */
  signpostTable: Record<string, SignpostTableRow>;
  power: { capShareMedian: number; delayASI: [number, number] };
  conditional: Record<string, ConditionalRow>;
  sensitivity: Record<string, Record<string, number>>;
}

/** 命令行打印、JSON 里没有的量。全部未舍入。Tri = [p10, p50, p90]，除非另注。 */
export interface ForecastDetails {
  /** 里程碑分位数（未舍入）：[p10, p25, p50, p75, p90]，以及到达比例。 */
  milestonesRaw: Record<ForecastMilestone, { q: number[]; reached: number }>;
  /** 到该年年底已发生的比例（未舍入），与 BY_YEAR_YEARS 对齐。 */
  byYearRaw: Record<ByYearMilestone, number[]>;
  /** AR → ASI 间隔（年）。 */
  arToAsi: Tri;
  arToAsiExplosive: Tri;
  arToAsiNonExplosive: Tri;
  /** AGI → COG50 间隔（年）。 */
  agiToCog50: Tri;
  /** r·aL > 1 的世界线占比。 */
  explosiveShare: number;
  r: Tri;
  G_AR: Tri;
  /** AR 时研究提速倍数（v1.3.1 起 CES 口径，world.researchSpeedup；σ_R = 1 时是 mL^aL）。 */
  mAR: Tri;
  /** 起点软件研究提速倍数：researchSpeedup(p, 0, 1/(1−aR0), 0)（v1.3.1 起 CES 口径；σ_R = 1 时是 (1/(1−aR0))^aL）。 */
  startSpeedup: Tri;
  /** v1.5：2027 年内认知类在用份额的增量，百分点：100·(A2028 − A2027)（部署增速检验；原型命令行同一行）。 */
  cogInc2027pp: Tri;
  /** v1.5：认知四类部署的 Bass 参数 θ 的实现分位。 */
  depTheta: Tri;
  /** ASI 之前电力封顶的时间占比 [p25, p50, p75]。 */
  capShare: Tri;
  /** 封顶占比超过一半的世界线占全部 N 的比例。 */
  capShareOverHalf: number;
  /** 电力约束推迟统计用的条数。 */
  powerDelayRuns: number;
  /** 电力约束造成的推迟（年）[p50, p90]。 */
  delayAR: [number, number];
  delayASI: [number, number];
  /** AI 用电（GW）。 */
  aiPower2030: Tri;
  aiPower2035: Tri;
  /** 路标分组表（未舍入）：[占世界线, AR 在 2030 年前的概率, AR 中位, COG50 中位]，未到达为 +∞。 */
  signpostTableRaw: Record<string, [number, number, number, number]>;
  /** 敏感度（未舍入），按 |ρ| 降序。 */
  sensitivityRaw: Record<string, [string, number][]>;
}

/** 逐条世界线的数据，给界面画分布。 */
export interface ForecastRuns {
  params: WorldParams[];
  ms: MilestoneRecord[];
  /** 各里程碑的日期（小数年）；未到达为 NaN。 */
  dates: Record<ForecastMilestone, Float64Array>;
}

export interface ForecastReport extends ForecastJson {
  details: ForecastDetails;
  runs: ForecastRuns;
}

export interface ForecastOptions {
  n: number;
  seed: number;
  /** 对每条世界线固定的参数（条件推演的各情景在其上再覆盖）。 */
  overrides?: Partial<WorldParams>;
  /** 电力约束推迟统计重跑的条数；默认 min(n, 2000)（原型）。0 = 跳过（delay 各项为 NaN）。 */
  powerDelayRuns?: number;
  /** 条件推演每个情景的条数；默认 1500（原型）。0 = 跳过（conditional 各项为 NaN）。 */
  conditionalRuns?: number;
  /** 进度回调：已完成的世界线条数 / 总条数（主抽样 + 电力重跑 + 条件推演）。 */
  onProgress?: (done: number, total: number) => void;
  /** 所有世界线都关掉工业复制的能源封顶（v1.3.1 的对照，原型命令行 --no-energy-cap）：结果与 v1.3 相同。 */
  noEnergyCap?: boolean;
  /**
   * AR 门槛的算法（v1.4）：默认 'share'（研究自动化份额 + 斜率 v）；'horizon' = v1.3.1 的旧式 log10(H_AR/H0)/κ，
   * 条件推演与敏感度清单也换回 v1.3.1 的，输出与 v1.3.1 逐位相同（原型命令行 --ar-threshold horizon）。
   */
  arThreshold?: ArThresholdMode;
  /**
   * 先验的版本（v1.5）：默认 'v1.5'；'v1.4' = 旧式开关（v1.4 的 v 先验、θ = 1，条件推演与敏感度清单也换回 v1.4 的），输出与 v1.4 逐位相同
   * （原型命令行 --model v1.4）。arThreshold = 'horizon' 时忽略它，一律取 'v1.4' 的先验（v1.3.1 没有 θ）。
   * v1.6：默认改成 'v1.6'（先验表同 'v1.5'，另开范式轴）；'v1.5' = 旧式开关，不开范式轴，输出与 v1.5.1 逐位相同（条件推演与敏感度清单同 v1.5）。
   */
  model?: PriorModel;
}

interface RunRecord { p: WorldParams; ms: MilestoneRecord }

function date(ms: MilestoneRecord, k: MilestoneKey): number {
  const v = ms[k];
  return v === undefined ? UNREACHED : v;
}

/** 只取原型 JSON 的九个键，键序与原型相同（JSON.stringify 后逐字节可比）。 */
export function toPrototypeJson(r: ForecastJson): ForecastJson {
  return {
    N: r.N, seed: r.seed, milestones: r.milestones, byYear: r.byYear, signposts: r.signposts, signpostTable: r.signpostTable,
    power: r.power, conditional: r.conditional, sensitivity: r.sensitivity,
  };
}

// ============================================================================
// 主函数
// ============================================================================

export function runForecast(opts: ForecastOptions): ForecastReport {
  const N = opts.n, seed = opts.seed;
  const overrides = opts.overrides;
  const onProgress = opts.onProgress;
  const noEnergyCap = !!opts.noEnergyCap;
  const M = Math.min(N, opts.powerDelayRuns ?? POWER_DELAY_MAX_RUNS);
  const nCond = opts.conditionalRuns ?? CONDITIONAL_RUNS;
  const arMode: ArThresholdMode = opts.arThreshold ?? 'share';
  const legacy = arMode === 'horizon';
  const model: PriorModel = legacy ? 'v1.4' : (opts.model ?? 'v1.6');
  const v14 = !legacy && model === 'v1.4';
  const condCases = legacy ? LEGACY_CONDITIONAL_CASES : v14 ? V14_CONDITIONAL_CASES : CONDITIONAL_CASES;
  const sensSets = legacy ? LEGACY_SENSITIVITY_SETS : v14 ? V14_SENSITIVITY_SETS : SENSITIVITY_SETS;
  const priors = priorsFor(model);
  // v1.6：范式轴只在 'v1.6' 开（旧式开关 v1.5、v1.4、horizon 不带）
  const par = paradigmFor(model) ? 'derive' : undefined;
  const sample = (r: Rng, over: Partial<WorldParams> = {}): WorldParams => sampleParams(r, over, priors, undefined, undefined, arMode, undefined, par);
  const total = N + M + condCases.length * nCond;
  let done = 0;
  const tick = (): void => {
    done++;
    if (onProgress && (done % 100 === 0 || done === total)) onProgress(done, total);
  };

  // ---- 主抽样
  const rng = createRng(seed);
  const runs: RunRecord[] = [];
  for (let i = 0; i < N; i++) {
    const p = overrides ? sample(rng, overrides) : sample(rng);
    runs.push({ p, ms: runWorldLine(p, { noEnergyCap }).ms });
    tick();
  }

  // ---- 里程碑分位数
  const milestones = {} as Record<ForecastMilestone, MilestoneQuantiles>;
  const milestonesRaw = {} as ForecastDetails['milestonesRaw'];
  for (const k of FORECAST_MILESTONES) {
    const v = runs.map((r) => date(r.ms, k));
    const qs = MS_QS.map((q) => quantile(v, q));
    const reached = v.filter((x) => x <= T_END).length / N;
    milestones[k] = { p10: +qs[0].toFixed(1), p25: +qs[1].toFixed(1), p50: +qs[2].toFixed(1), p75: +qs[3].toFixed(1), p90: +qs[4].toFixed(1), reached: +reached.toFixed(3) };
    milestonesRaw[k] = { q: qs, reached };
  }

  // ---- 按年概率
  const byYear = {} as ForecastJson['byYear'];
  const byYearRaw = {} as ForecastDetails['byYearRaw'];
  for (const k of BY_YEAR_MILESTONES) {
    const v = runs.map((r) => date(r.ms, k));
    const fr = BY_YEAR_YEARS.map((y) => v.filter((x) => x < y + 1).length / N);
    byYear[k] = Object.fromEntries(BY_YEAR_YEARS.map((y, i) => [y, +fr[i].toFixed(3)]));
    byYearRaw[k] = fr;
  }

  // ---- 起飞速度
  const q3 = (v: number[]): Tri => [quantile(v, 0.1), quantile(v, 0.5), quantile(v, 0.9)];
  const both = runs.filter((r) => r.ms.AR !== undefined && r.ms.ASI !== undefined);
  const gapArAsi = (r: RunRecord): number => r.ms.ASI! - r.ms.AR!;
  const arToAsi = q3(both.map(gapArAsi));
  const arToAsiExplosive = q3(both.filter((r) => r.p.explosive > 1).map(gapArAsi));
  const arToAsiNonExplosive = q3(both.filter((r) => r.p.explosive <= 1).map(gapArAsi));
  const agiToCog50 = q3(runs.filter((r) => r.ms.AGI && r.ms.COG50).map((r) => r.ms.COG50! - r.ms.AGI!));
  const explosiveShare = runs.filter((r) => r.p.explosive > 1).length / N;
  const rQ = q3(runs.map((r) => r.p.r));
  const gArQ = q3(runs.map((r) => r.p.G_AR));
  const mArQ = q3(runs.filter((r) => r.ms.mAR).map((r) => r.ms.mAR!));
  const startSpeedup = q3(runs.map((r) => researchSpeedup(r.p, 0, 1 / (1 - r.p.aR0), 0)));   // v1.3.1：CES 口径，起点 lnL_h = lnC = 0
  // v1.5：部署增速检验（原型命令行同一行）：2027 年内认知类在用份额的增量，百分点；θ 的实现分位
  const cogInc2027pp = q3(runs.map((r) => 100 * ((r.ms.A2028 as number) - (r.ms.A2027 as number))));
  const depThetaQ = q3(runs.map((r) => r.p.depTheta));

  // ---- 路标：按 AR 年份分组，看 2027、2028 年底能观测到什么
  const hz = (r: RunRecord, G: number | undefined): number => horizonHours(r.p, G as number);
  const dbl = (r: RunRecord): number => (DAYS_PER_YEAR * Math.log10(2)) / (r.p.kappa * (r.ms.G2028 as number));   // 2027 年内时间跨度的翻倍天数
  const signposts: Record<string, SignpostRow> = {};
  for (const [name, f] of SIGNPOST_GROUPS) {
    const sub = runs.filter(f);
    const tri = (fn: (r: RunRecord) => number, d = 0): Tri => {
      const v = sub.map(fn);
      return [+quantile(v, 0.25).toFixed(d), +quantile(v, 0.5).toFixed(d), +quantile(v, 0.75).toFixed(d)];
    };
    signposts[name] = {
      share: +(sub.length / N).toFixed(3),
      dblDays2027: tri(dbl),
      h2027: tri((r) => hz(r, r.ms.G2028)),
      h2028: tri((r) => hz(r, r.ms.G2029)),
      softOOM2027: tri((r) => r.ms.S2028 as number, 2),
      power2028: tri((r) => r.ms.P2028 as number),
      power2030: tri((r) => r.ms.P2030 as number),
      cog2028: tri((r) => r.ms.A2028 as number, 3),
      cog2030: tri((r) => r.ms.A2030 as number, 2),
    };
  }

  // ---- 路标分组表（v1）：按 2027 年的读数分组 → 占世界线 / AR 在 2030 年前的概率 / AR 中位 / COG50 中位
  const dateInf = (r: RunRecord, k: MilestoneKey): number => { const v = r.ms[k]; return v === undefined ? Infinity : v; };
  const hz28 = (r: RunRecord): number => hz(r, r.ms.G2028);
  const tablePreds: readonly ((r: RunRecord) => boolean)[] = [
    () => true,
    (r) => dbl(r) < SIGNPOST_TABLE_DBL_FAST,
    (r) => dbl(r) >= SIGNPOST_TABLE_DBL_FAST && dbl(r) <= SIGNPOST_TABLE_DBL_SLOW,
    (r) => dbl(r) > SIGNPOST_TABLE_DBL_SLOW,
    (r) => hz28(r) > SIGNPOST_TABLE_H_HIGH,
    (r) => hz28(r) < SIGNPOST_TABLE_H_LOW,
  ];
  const signpostTable: Record<string, SignpostTableRow> = {};
  const signpostTableRaw: Record<string, [number, number, number, number]> = {};
  SIGNPOST_TABLE_GROUPS.forEach((name, gi) => {
    const sub = runs.filter(tablePreds[gi]);
    const share = sub.length / N, pAR = sub.filter((r) => dateInf(r, 'AR') < SIGNPOST_TABLE_AR_BY).length / sub.length;
    const arMed = medianInf(sub.map((r) => dateInf(r, 'AR'))), cogMed = medianInf(sub.map((r) => dateInf(r, 'COG50')));
    const yr = (x: number): number | null => (x === Infinity ? null : +x.toFixed(3));
    signpostTable[name] = { share: +share.toFixed(4), pARbefore2030: +pAR.toFixed(4), arMedian: yr(arMed), cog50Median: yr(cogMed) };
    signpostTableRaw[name] = [share, pAR, arMed, cogMed];
  });

  // ---- 电力约束
  const capShareV = runs.filter((r) => r.ms.capShare !== undefined).map((r) => r.ms.capShare!);
  const capShare: Tri = [quantile(capShareV, 0.25), quantile(capShareV, 0.5), quantile(capShareV, 0.75)];
  const capShareOverHalf = capShareV.filter((x) => x > 0.5).length / N;
  const dAR: number[] = [], dASI: number[] = [];
  for (let i = 0; i < M; i++) {
    const m2 = runWorldLine(runs[i].p, { noPowerCap: true, noEnergyCap }).ms;
    if (m2.AR && runs[i].ms.AR) dAR.push(runs[i].ms.AR! - m2.AR);
    if (m2.ASI && runs[i].ms.ASI) dASI.push(runs[i].ms.ASI! - m2.ASI);
    tick();
  }
  const delayAR: [number, number] = [quantile(dAR, 0.5), quantile(dAR, 0.9)];
  const delayASI: [number, number] = [quantile(dASI, 0.5), quantile(dASI, 0.9)];
  const aiPower2030 = q3(runs.map((r) => r.ms.P2030 as number));
  const aiPower2035 = q3(runs.map((r) => r.ms.P2035 as number));
  const power = { capShareMedian: +capShare[1].toFixed(2), delayASI: [+delayASI[0].toFixed(2), +delayASI[1].toFixed(2)] as [number, number] };

  // ---- 条件推演：固定一个假设，其余照常抽样
  const conditional: Record<string, ConditionalRow> = {};
  for (const [name, caseOver] of condCases) {
    const over = overrides ? { ...overrides, ...caseOver } : caseOver;
    const r2 = createRng(seed + 1), sub: MilestoneRecord[] = [];
    for (let i = 0; i < nCond; i++) { sub.push(runWorldLine(sample(r2, over), { noEnergyCap }).ms); tick(); }
    const med = (k: MilestoneKey): number => +quantile(sub.map((m) => date(m, k)), 0.5).toFixed(1);
    conditional[name] = { AR: med('AR'), AGI: med('AGI'), COG50: med('COG50'), ASI: med('ASI') };
  }

  // ---- 敏感度
  const rankCorr = (target: MilestoneKey, names: readonly ScalarParamKey[]): [string, number][] => {
    const y = runs.map((r) => date(r.ms, target));
    return names
      .map((k): [string, number] => [k, spearman(runs.map((r) => { const v = r.p[k]; return typeof v === 'boolean' ? +v : v; }), y)])
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  };
  const sensitivity: Record<string, Record<string, number>> = {};
  const sensitivityRaw: Record<string, [string, number][]> = {};
  for (const [target, names] of sensSets) {
    const s = rankCorr(target, names);
    sensitivity[target] = Object.fromEntries(s.map(([k, v]) => [k, +v.toFixed(2)]));
    sensitivityRaw[target] = s;
  }

  // ---- 逐条数据
  const dates = {} as Record<ForecastMilestone, Float64Array>;
  for (const k of FORECAST_MILESTONES) {
    const a = new Float64Array(N);
    for (let i = 0; i < N; i++) { const v = runs[i].ms[k]; a[i] = v === undefined ? NaN : v; }
    dates[k] = a;
  }

  return {
    N, seed, milestones, byYear, signposts, signpostTable, power, conditional, sensitivity,
    details: {
      milestonesRaw, byYearRaw, arToAsi, arToAsiExplosive, arToAsiNonExplosive, agiToCog50, explosiveShare,
      r: rQ, G_AR: gArQ, mAR: mArQ, startSpeedup, cogInc2027pp, depTheta: depThetaQ, capShare, capShareOverHalf, powerDelayRuns: M, delayAR, delayASI,
      aiPower2030, aiPower2035, signpostTableRaw, sensitivityRaw,
    },
    runs: { params: runs.map((r) => r.p), ms: runs.map((r) => r.ms), dates },
  };
}
