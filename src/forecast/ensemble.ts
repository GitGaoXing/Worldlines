// ensemble.ts — 世界线集合：抽参数、逐条推进并记录轨迹，产出可在 Web Worker 之间传递的纯数据。
// 纯 TypeScript：没有 DOM、没有 Node API、没有 Date.now()/Math.random()。同一输入逐位相同的输出。
//
// 一个 Ensemble 只含普通对象和类型化数组，可以 structuredClone，也可以把 ensembleTransferables() 列出的
// ArrayBuffer 转移给主线程。Worker 池的用法：主线程 sampleEnsemble 一次，把参数表切片发给各 Worker，
// 各自 simulateEnsemble，回到主线程 mergeEnsembles（按切片顺序）。
//
// 时间网格（GRID_*）：按整数周数驱动。世界状态自带整数周数 s.k（v1 的整数时钟，t = T0 + k/52 精确），直接用它对网格。
//   第 k 周 = 第 k 次调用 stepWorldInPlace（k 从 0 起），时刻 T0 + k/52；记录的是该步的推导量
//   （与原型在时刻 t 判定里程碑时看到的值相同）。
//   2027–2045 年每季度一个点（13 周），2045–2100 年每年一个点，2100 年之后每 5 年一个点；只取严格早于 tEnd 的点。
//   tEnd = 2200 时共 147 个点，tEnd = 2060 时 87 个点。
// 提前结束（到 K2）的世界线：剩下的网格点填最后一步的推导量（“冻结在终点状态”）。
// 开关的生效时刻（2026-12，SWITCH_KEYS）：寒冬、监管减速实际起作用的那一步，推演模式的事件似然（forecast/events.ts）用。
//   只记录，不改推进：step 的结果逐位不变（check:forecast 不变）。

import {
  CATS, LN10, N_CATS, P0_GW, paradigmFor, PRIORS, sampleParams, STEPS_PER_YEAR, T0, T_END, type PriorModel, type PriorSpec, type ScalarParamKey, type WorldParams,
} from '../data/priors';
import { createRng } from '../sim/rng';
import { initWorld, researchSpeedup, stepWorldInPlace, type MilestoneKey, type SnapshotKey, type StepOptions, type WorldDerived } from '../sim/world';

// ============================================================================
// 键表
// ============================================================================

/** 全部里程碑键（日期类）。 */
export const MILESTONE_KEYS = [
  'AR', 'AGI', 'ROB', 'ASI', 'ROUTINE50', 'COG50', 'COG90', 'PHYS50', 'GWP10', 'GWP30',
  'ROBOT1B', 'P1TW', 'PEARTH', 'K1', 'K2', 'C0', 'C1', 'C2', 'C3', 'C4', 'C5',
] as const satisfies readonly MilestoneKey[];
/** 原型的快照读数（某年年初的读数、capShare、mAR；v1.5 加 A2027：第一步的认知类在用份额）。 */
export const SNAPSHOT_KEYS = [
  'A2027', 'G2028', 'S2028', 'P2028', 'A2028', 'G2029', 'S2029', 'P2030', 'A2030', 'P2035', 'A2035', 'capShare', 'mAR',
] as const satisfies readonly SnapshotKey[];
// 编译期检查：键表覆盖 world.ts 的全部键。
type _MsComplete = Exclude<MilestoneKey, (typeof MILESTONE_KEYS)[number]> extends never ? true : never;
type _SnComplete = Exclude<SnapshotKey, (typeof SNAPSHOT_KEYS)[number]> extends never ? true : never;
const _checks: [_MsComplete, _SnComplete] = [true, true];
void _checks;

/**
 * 开关的生效时刻（小数年，step 的时刻 d.t；NaN = 到终点没有发生）。口径与游戏的公开事件相同（sim/events.ts、forecast/signalPanel.ts 的
 * PUBLIC_EVENT_KINDS）：
 * - winterOn：第一次 inWinter 为真的那一步（寒冬只在 AR 之前生效：开始时刻晚于 AR 的寒冬不算发生）；
 * - winterOff：winterOn 之后第一次 inWinter 为假的那一步（到期，或到了 AR：AR 那一步本身仍在寒冬里，下一步结束）；
 * - govOn：govUntil 第一次被设上的那一步（这一步起研究、算力和能效的增速减半）。监管减速的结束不记（游戏的信号面板也不用）。
 * 游戏的公开事件按周序号记（signalPanel.publicEventsOfWorld）：寒冬两项的第 w 周就是第 w 步（时刻 T0 + w/52），监管减速和里程碑在
 * 第 w 周公开的是前 w 步的结果，时刻是 T0 + (w − 1)/52（publicMilestoneDate）。
 */
export const SWITCH_KEYS = ['winterOn', 'winterOff', 'govOn'] as const;
export type SwitchKey = (typeof SWITCH_KEYS)[number];

/** 六类工作的里程碑键 C0–C5（第 j 类已实现份额首次 ≥ 50% 的时刻）。 */
export const CAT_MILESTONES = ['C0', 'C1', 'C2', 'C3', 'C4', 'C5'] as const satisfies readonly MilestoneKey[];

type CatIndex = 0 | 1 | 2 | 3 | 4 | 5;
/**
 * 轨迹序列的键。存储空间：
 * - aHat0–5、target0–5、aCog、aPhys：份额（0–1），线性。
 * - G：OOM，线性。gwpGrowth：一年平滑的 GWP 增速，nat/年，线性。
 * - log10HorizonH：log10(时间跨度/小时)。log10AiPowerGW：log10(AI 用电/GW)。
 *   log10ResearchSpeedup：log10(研究提速倍数)（v1.3.1 起 CES 口径，world.researchSpeedup；σ_R = 1 时是 mL^aL）。log10RobotStock：log10(机器人存量/台)。log10RobotProdPerYr：log10(机器人年产量/台每年)。
 *   这五个跨很多量级（时间跨度到后期会超出 Float32 的范围），所以存 log10。
 */
export type SeriesKey =
  | `aHat${CatIndex}` | `target${CatIndex}` | 'aCog' | 'aPhys' | 'G'
  | 'log10HorizonH' | 'log10AiPowerGW' | 'log10ResearchSpeedup' | 'log10RobotStock' | 'log10RobotProdPerYr' | 'gwpGrowth';

export interface SeriesSpec {
  key: SeriesKey;
  /** 中文名（界面用）。 */
  label: string;
  /** 换算回自然单位后的单位。 */
  unit: string;
  /** 'log10'：存的是 log10(值)，seriesValue / 汇总带会换回自然单位。 */
  store: 'linear' | 'log10';
}

const catIdx = [0, 1, 2, 3, 4, 5] as const satisfies readonly CatIndex[];
/** 序列表；顺序就是记录时的列顺序。 */
export const SERIES: readonly SeriesSpec[] = [
  ...catIdx.map((j): SeriesSpec => ({ key: `aHat${j}`, label: `${CATS[j].label}：已替代份额`, unit: '份额', store: 'linear' })),
  ...catIdx.map((j): SeriesSpec => ({ key: `target${j}`, label: `${CATS[j].label}：AI 能做的份额`, unit: '份额', store: 'linear' })),
  { key: 'aCog', label: '认知工作已替代份额', unit: '份额', store: 'linear' },
  { key: 'aPhys', label: '体力工作已替代份额', unit: '份额', store: 'linear' },
  { key: 'G', label: '能力等级 G', unit: 'OOM', store: 'linear' },
  { key: 'log10HorizonH', label: '时间跨度', unit: '小时', store: 'log10' },
  { key: 'log10AiPowerGW', label: 'AI 用电', unit: 'GW', store: 'log10' },
  { key: 'log10ResearchSpeedup', label: '研究提速倍数', unit: '倍', store: 'log10' },
  { key: 'log10RobotStock', label: '通用机器人存量', unit: '台', store: 'log10' },
  { key: 'log10RobotProdPerYr', label: '通用机器人年产量', unit: '台/年', store: 'log10' },
  { key: 'gwpGrowth', label: '世界产出增速（一年平滑）', unit: 'nat/年', store: 'linear' },
];
export const SERIES_KEYS: readonly SeriesKey[] = SERIES.map((s) => s.key);
const N_SERIES = SERIES.length;
// 列号（与 SERIES 顺序一致）
const COL_AHAT = 0, COL_TARGET = 6, COL_ACOG = 12, COL_APHYS = 13, COL_G = 14, COL_H = 15, COL_P = 16, COL_SPEED = 17,
  COL_NROB = 18, COL_PROD = 19, COL_GWP = 20;

/** 参数列：先验表的全部键 + 派生量。布尔参数（伯努利开关）存为 0/1。 */
const DERIVED_KEYS = ['G_AR', 'G_AGI', 'G_ROB', 'G_ASI', 'rhoHist', 'r', 'explosive'] as const satisfies readonly (keyof WorldParams)[];
/** 参数列的键：标量参数（v1.6 的范式轴不进列；parSched 是数组）。 */
export type ParamColumn = ScalarParamKey;
export const PARAM_COLUMNS: readonly ParamColumn[] = [...PRIORS.map((s) => s.key), ...DERIVED_KEYS];
/** 存为 0/1 的布尔参数。 */
export const BOOL_PARAMS: readonly ParamColumn[] = PRIORS.filter((s) => s.kind === 'bernoulli').map((s) => s.key);

// ============================================================================
// 时间网格
// ============================================================================

/** 每季度 13 周、每年 52 周（= priors.ts 的 STEPS_PER_YEAR）。 */
export const WEEKS_PER_QUARTER = 13;
export const WEEKS_PER_YEAR = STEPS_PER_YEAR;
/** 2027 到这一年（含）每季度一个网格点：起飞多半发生在这段，变化快。 */
export const GRID_QUARTERLY_UNTIL = 2045;
/** 之后到这一年（含）每年一个点。 */
export const GRID_YEARLY_UNTIL = 2100;
/** 再往后每这么多周一个点（5 年）。 */
export const GRID_LATE_STEP_WEEKS = 5 * WEEKS_PER_YEAR;

export interface TimeGrid {
  /** 第几周（第几次 step，从 0 起）。 */
  weeks: Int32Array;
  /** 名义时刻 T0 + 周数/52，小数年。 */
  t: Float64Array;
}

/** 构造网格：只取名义时刻严格早于 tEnd − DT/2 的点（保证该周一定被推进过）。 */
export function buildGrid(tEnd: number = T_END): TimeGrid {
  const weeks: number[] = [];
  const kQ = (GRID_QUARTERLY_UNTIL - T0) * WEEKS_PER_YEAR;
  const kY = (GRID_YEARLY_UNTIL - T0) * WEEKS_PER_YEAR;
  const kMax = (tEnd - T0) * WEEKS_PER_YEAR - 0.5;   // 周数 < kMax
  let k = 0;
  while (k < kMax) {
    weeks.push(k);
    k += k < kQ ? WEEKS_PER_QUARTER : k < kY ? WEEKS_PER_YEAR : GRID_LATE_STEP_WEEKS;
  }
  const w = Int32Array.from(weeks);
  const t = new Float64Array(w.length);
  for (let i = 0; i < w.length; i++) t[i] = T0 + w[i] / WEEKS_PER_YEAR;
  return { weeks: w, t };
}

// ============================================================================
// 份额穿越时刻：六类工作的已实现份额首次达到 5%、10% … 95% 的时刻（逐周精确）
// ============================================================================

/** 穿越档位：k/20，k = 1…19。0.5 是第 10 档，和 C0–C5 里程碑（MS_HALF）完全一致。 */
export const CROSS_LEVELS: readonly number[] = Array.from({ length: 19 }, (_, i) => (i + 1) / 20);
const N_LEVELS = CROSS_LEVELS.length;

// ============================================================================
// Ensemble
// ============================================================================

export interface Ensemble {
  /** 世界线条数。 */
  n: number;
  /** 终点，小数年。 */
  tEnd: number;
  noPowerCap: boolean;
  grid: TimeGrid;
  /** 里程碑日期（小数年），每键一列；NaN = 到 tEnd 未发生。 */
  milestones: Record<MilestoneKey, Float64Array>;
  /** 寒冬、监管减速的生效时刻（小数年，见 SWITCH_KEYS），每键一列；NaN = 没有发生。 */
  switches: Record<SwitchKey, Float64Array>;
  /** 原型的快照读数；NaN = 没有记录（例如 mAR 在没到 AR 的世界线上）。 */
  snapshots: Record<SnapshotKey, Float64Array>;
  /** 轨迹，Float32Array，按 [run × grid] 排：第 i 条第 g 点在下标 i·nGrid + g。存储空间见 SERIES。 */
  series: Record<SeriesKey, Float32Array>;
  /**
   * 六类工作已实现份额首次 ≥ CROSS_LEVELS[l] 的时刻（逐周精确，小数年；NaN = 未达到）。
   * 按 [run × 6 × 19] 排：下标 (i·6 + j)·19 + l。
   */
  crossings: Float64Array;
  /** 参数列，每键一列；布尔参数为 0/1。 */
  params: Record<ParamColumn, Float64Array>;
  /** 世界线最后一步的时刻（到 tEnd 前一周，或到 K2 的那一周）。 */
  endT: Float64Array;
}

export interface SampleEnsembleOptions {
  /** 对每条世界线固定的参数（抽样照常发生，随机数流不变）。 */
  overrides?: Partial<WorldParams>;
  /** 换一张先验表（键和顺序须与 PRIORS 相同）。 */
  priors?: readonly PriorSpec[];
  /**
   * 模型版本（v1.6）：默认 'v1.6'，开范式轴（sampleParams 的 par 传 'derive'），与 runForecast 的默认一致；'v1.5' 不开（游戏一侧的世界线，
   * 如信号面板验收的“真”世界线，用它）。先验表仍由 priors 定，这里只管开不开范式轴。
   */
  model?: PriorModel;
}

/** 抽 n 组参数。随机数消耗与 runForecast 的主抽样完全相同：默认参数下两者逐条一致。 */
export function sampleEnsemble(n: number, seed: number, opts: SampleEnsembleOptions = {}): WorldParams[] {
  const rng = createRng(seed);
  const over = opts.overrides ?? {};
  const priors = opts.priors ?? PRIORS;
  const par = paradigmFor(opts.model ?? 'v1.6') ? 'derive' : undefined;
  const out: WorldParams[] = [];
  for (let i = 0; i < n; i++) out.push(sampleParams(rng, over, priors, undefined, undefined, 'share', undefined, par));
  return out;
}

export interface SimulateOptions {
  /** 终点，小数年；默认 2200（原型）。 */
  tEnd?: number;
  /** 关掉地面电力建设速度的封顶。 */
  noPowerCap?: boolean;
}

function allocRecord<K extends string, A>(keys: readonly K[], make: () => A): Record<K, A> {
  const o = {} as Record<K, A>;
  for (const k of keys) o[k] = make();
  return o;
}

/**
 * 逐条推进并记录。终止条件与 runWorldLine 相同：到 tEnd，或到 K2。
 * onProgress(done, total) 每 50 条和最后一条各回调一次。
 */
export function simulateEnsemble(
  params: readonly WorldParams[],
  opts: SimulateOptions = {},
  onProgress?: (done: number, total: number) => void,
): Ensemble {
  const n = params.length;
  const tEnd = opts.tEnd ?? T_END;
  const noPowerCap = !!opts.noPowerCap;
  const stepOpts: StepOptions = { noPowerCap };
  const grid = buildGrid(tEnd);
  const nG = grid.weeks.length;
  const gw = grid.weeks;

  const milestones = allocRecord(MILESTONE_KEYS, () => new Float64Array(n));
  const switches = allocRecord(SWITCH_KEYS, () => new Float64Array(n));
  const snapshots = allocRecord(SNAPSHOT_KEYS, () => new Float64Array(n));
  const series = allocRecord(SERIES_KEYS, () => new Float32Array(n * nG));
  const cols: Float32Array[] = SERIES_KEYS.map((k) => series[k]);
  const crossings = new Float64Array(n * N_CATS * N_LEVELS).fill(NaN);
  const paramCols = allocRecord(PARAM_COLUMNS, () => new Float64Array(n));
  const endT = new Float64Array(n);
  const lvl = new Int32Array(N_CATS);

  for (let i = 0; i < n; i++) {
    const p = params[i];
    for (const k of PARAM_COLUMNS) { const v = p[k]; paramCols[k][i] = typeof v === 'boolean' ? (v ? 1 : 0) : v; }
    const log10H0 = Math.log10(p.H0);
    const s = initWorld(p);
    const rowBase = i * nG;
    const crossBase = i * N_CATS * N_LEVELS;
    lvl.fill(0);
    let gi = 0, nextK = nG > 0 ? gw[0] : -1;
    let d: WorldDerived | null = null;
    let winterOn = NaN, winterOff = NaN, govOn = NaN;
    while (s.t < tEnd) {
      const k = s.k;   // 本步的周数（step 之后 s.k 加一）
      d = stepWorldInPlace(s, p, undefined, stepOpts);
      // 开关的生效时刻（只读本步的推导量，不改状态）
      if (d.inWinter) { if (winterOn !== winterOn) winterOn = d.t; } else if (winterOn === winterOn && winterOff !== winterOff) winterOff = d.t;
      if (govOn !== govOn && d.govUntil !== null) govOn = d.t;
      const ah = d.aHat;
      for (let j = 0; j < N_CATS; j++) {
        let l = lvl[j];
        while (l < N_LEVELS && ah[j] >= CROSS_LEVELS[l]) { crossings[crossBase + j * N_LEVELS + l] = d.t; l++; }
        lvl[j] = l;
      }
      if (k === nextK) {
        writeRow(cols, rowBase + gi, d, p, log10H0);
        gi++;
        nextK = gi < nG ? gw[gi] : -1;
      }
      if (s.ms.K2 !== undefined) break;
    }
    // 提前结束：剩下的网格点冻结在最后一步。
    if (gi < nG) {
      if (d) for (; gi < nG; gi++) writeRow(cols, rowBase + gi, d, p, log10H0);
      else for (; gi < nG; gi++) for (let c = 0; c < N_SERIES; c++) cols[c][rowBase + gi] = NaN;
    }
    endT[i] = d ? d.t : NaN;
    switches.winterOn[i] = winterOn; switches.winterOff[i] = winterOff; switches.govOn[i] = govOn;
    const ms = s.ms;
    for (const key of MILESTONE_KEYS) { const v = ms[key]; milestones[key][i] = v === undefined ? NaN : v; }
    for (const key of SNAPSHOT_KEYS) { const v = ms[key]; snapshots[key][i] = v === undefined ? NaN : v; }
    if (onProgress && ((i + 1) % 50 === 0 || i + 1 === n)) onProgress(i + 1, n);
  }

  return { n, tEnd, noPowerCap, grid, milestones, switches, snapshots, series, crossings, params: paramCols, endT };
}

function writeRow(cols: Float32Array[], at: number, d: WorldDerived, p: WorldParams, log10H0: number): void {
  const ah = d.aHat, tg = d.target;
  for (let j = 0; j < N_CATS; j++) { cols[COL_AHAT + j][at] = ah[j]; cols[COL_TARGET + j][at] = tg[j]; }
  cols[COL_ACOG][at] = d.aCog;
  cols[COL_APHYS][at] = d.aPhys;
  cols[COL_G][at] = d.G;
  cols[COL_H][at] = log10H0 + p.kappa * d.G;                     // log10(H0 · 10^(κG))
  cols[COL_P][at] = Math.log10(P0_GW) + d.lnP / LN10;            // log10(P0 · e^lnP)
  cols[COL_SPEED][at] = Math.log10(researchSpeedup(p, d.lnLh, d.mL, d.lnC));   // v1.3.1：CES 口径（v1.3 是 log10(mL^aL)）
  cols[COL_NROB][at] = Math.log10(d.nRob);
  cols[COL_PROD][at] = Math.log10(d.prod);
  cols[COL_GWP][at] = d.gYsm;
}

// ============================================================================
// 合并、读取、传输
// ============================================================================

function concatF64(parts: readonly Float64Array[]): Float64Array {
  let len = 0;
  for (const a of parts) len += a.length;
  const out = new Float64Array(len);
  let o = 0;
  for (const a of parts) { out.set(a, o); o += a.length; }
  return out;
}
function concatF32(parts: readonly Float32Array[]): Float32Array {
  let len = 0;
  for (const a of parts) len += a.length;
  const out = new Float32Array(len);
  let o = 0;
  for (const a of parts) { out.set(a, o); o += a.length; }
  return out;
}

/** 按顺序拼接几段 Ensemble（同一个参数表的连续切片）。各段的 tEnd、noPowerCap 必须相同。 */
export function mergeEnsembles(parts: readonly Ensemble[]): Ensemble {
  if (parts.length === 0) throw new Error('mergeEnsembles：没有可合并的部分');
  const a = parts[0];
  for (const b of parts) {
    if (b.tEnd !== a.tEnd || b.noPowerCap !== a.noPowerCap || b.grid.weeks.length !== a.grid.weeks.length) {
      throw new Error('mergeEnsembles：各部分的终点、电力选项或网格不一致');
    }
  }
  const pick = <T>(f: (e: Ensemble) => T): T[] => parts.map(f);
  return {
    n: parts.reduce((s, e) => s + e.n, 0),
    tEnd: a.tEnd,
    noPowerCap: a.noPowerCap,
    grid: { weeks: a.grid.weeks.slice(), t: a.grid.t.slice() },
    milestones: Object.fromEntries(MILESTONE_KEYS.map((k) => [k, concatF64(pick((e) => e.milestones[k]))])) as Record<MilestoneKey, Float64Array>,
    switches: Object.fromEntries(SWITCH_KEYS.map((k) => [k, concatF64(pick((e) => e.switches[k]))])) as Record<SwitchKey, Float64Array>,
    snapshots: Object.fromEntries(SNAPSHOT_KEYS.map((k) => [k, concatF64(pick((e) => e.snapshots[k]))])) as Record<SnapshotKey, Float64Array>,
    series: Object.fromEntries(SERIES_KEYS.map((k) => [k, concatF32(pick((e) => e.series[k]))])) as Record<SeriesKey, Float32Array>,
    crossings: concatF64(pick((e) => e.crossings)),
    params: Object.fromEntries(PARAM_COLUMNS.map((k) => [k, concatF64(pick((e) => e.params[k]))])) as Record<ParamColumn, Float64Array>,
    endT: concatF64(pick((e) => e.endT)),
  };
}

/** 列出 Ensemble 里全部类型化数组的底层 ArrayBuffer（去重），postMessage 时作为 transfer 列表。 */
export function ensembleTransferables(e: Ensemble): ArrayBuffer[] {
  const set = new Set<ArrayBuffer>();
  const add = (a: { buffer: ArrayBufferLike }): void => { set.add(a.buffer as ArrayBuffer); };
  add(e.grid.weeks); add(e.grid.t); add(e.crossings); add(e.endT);
  for (const k of MILESTONE_KEYS) add(e.milestones[k]);
  for (const k of SWITCH_KEYS) add(e.switches[k]);
  for (const k of SNAPSHOT_KEYS) add(e.snapshots[k]);
  for (const k of SERIES_KEYS) add(e.series[k]);
  for (const k of PARAM_COLUMNS) add(e.params[k]);
  return [...set];
}

/** Ensemble 占用的字节数（类型化数组部分）。 */
export function ensembleBytes(e: Ensemble): number {
  let b = 0;
  for (const buf of ensembleTransferables(e)) b += buf.byteLength;
  return b;
}

/** 网格点个数。 */
export function gridSize(e: Ensemble): number {
  return e.grid.weeks.length;
}

/** 第 run 条在第 g 个网格点的读数，换回自然单位（log10 存储的取 10^）。 */
export function seriesValue(e: Ensemble, key: SeriesKey, run: number, g: number): number {
  const v = e.series[key][run * e.grid.weeks.length + g];
  return SERIES_STORE[key] === 'log10' ? Math.pow(10, v) : v;
}

export const SERIES_STORE: Readonly<Record<SeriesKey, 'linear' | 'log10'>> =
  Object.fromEntries(SERIES.map((s) => [s.key, s.store])) as Record<SeriesKey, 'linear' | 'log10'>;

/** 第 run 条第 cat 类工作首次达到 CROSS_LEVELS[level] 的时刻。 */
export function crossingTime(e: Ensemble, run: number, cat: number, level: number): number {
  return e.crossings[(run * N_CATS + cat) * N_LEVELS + level];
}

/**
 * 由参数列还原第 i 条的参数对象（布尔参数还原成 true/false）。
 * 注意（v1.6）：参数列只存标量，范式轴（parC、parInitA/T、parSched 数组）不在其中，还原出的参数不带范式轴，
 * 拿去重新推进会得到没有范式项的轨迹。目前只有测试用它；要还原整套参数得带着原种子重抽。
 */
export function paramsAt(e: Ensemble, i: number): WorldParams {
  const o: Record<string, number | boolean> = {};
  for (const k of PARAM_COLUMNS) o[k] = e.params[k][i];
  for (const k of BOOL_PARAMS) o[k] = e.params[k][i] === 1;
  return o as unknown as WorldParams;
}

/** 便捷：抽样 + 推进。 */
export function runEnsemble(n: number, seed: number, opts: SampleEnsembleOptions & SimulateOptions = {}, onProgress?: (done: number, total: number) => void): Ensemble {
  return simulateEnsemble(sampleEnsemble(n, seed, opts), opts, onProgress);
}
