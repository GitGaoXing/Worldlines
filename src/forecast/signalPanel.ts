// signalPanel.ts — 游戏的信号面板：由季度读数推断隐藏的世界线参数（PLAN「信号与推断」）。M3 实现包 B。
//
// 【它是什么】一个纯函数：(主种子, 季度读数列表) → 每个隐藏参数和几个关键里程碑的可信区间。不进状态、不进存档（读档后重算即可）。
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
//   - 每来一组读数：所有粒子推进到这一季度、算这组读数的似然；若这组读数让有效样本量跌破 SIGNAL_PANEL_ESS_FRACTION × 粒子数，
//     就分几步把它加进来（自适应回火，β 从 0 到 1），每步之后系统重采样，再做几轮 MH 移动：
//     提议 = 以粒子云在潜变量空间的均值、协方差为中心的正态混合（独立提议），目标 = 先验 × 已有各组读数的似然 × 这组的似然^β。
//     对数似然每项 ≤ 0，所以提议的世界线一边推进、一边累加似然，一旦低于接受门槛就可以提前拒绝（精确，不改变结果，只省时间）。
//   - 区间：粒子的加权分位数（SIGNAL_PANEL_INTERVAL = 80%）；情景开关给打开的概率；里程碑把每个粒子推算到
//     SIGNAL_PANEL_HORIZON_T，到那时还没发生的记 +∞（界面显示“之后”）。
// 计算机随机数只来自主种子派生的 deriveStreamSeed(seed, 'signalPanel')，不用、也不改状态里的随机流。结果对同一 (seed, readings) 逐位相同。
// 算力租金（computeRentUsdPerWYear）是游戏层的量，世界线里没有对应的序列：不进似然，只显示（skipped 里写明原因）。
//
// 【增量】游戏里每季度多一组读数。模块内缓存最近一次的 SMC 状态（种子、粒子数、算法参数相同，且旧读数是新读数的前缀时命中），
//   只处理新增的读数；算法是逐组顺序进行的，所以结果与从头算逐位相同（tests/signals.test.ts 验证）。opts.noCache 关掉缓存。
// 【Web Worker】界面上应在 Worker 里算（workerCore.ts 加一种请求，第二波）：每个 Worker 有自己的模块实例和缓存。
// 【M3 验收】coverageCheck：在若干条按先验抽的“真”世界线上，用 sim/signals.ts 的同一个读数生成函数（抽 'signals' 流）造季度读数，
//   再用独立种子的面板算区间，统计真值落在 80% 区间里的比例（tools/check-signals.ts；要求 70–90%）。

import {
  SIGNAL_INTERVAL_DAYS, SIGNAL_PANEL_CANDIDATES, SIGNAL_PANEL_ESS_FRACTION, SIGNAL_PANEL_HORIZON_T, SIGNAL_PANEL_INTERVAL,
  SIGNAL_PANEL_MAX_TEMPER_STEPS, SIGNAL_PANEL_MOVED_TARGET, SIGNAL_PANEL_MOVES_MAX, SIGNAL_PANEL_MOVES_MIN, SIGNAL_PANEL_PROPOSAL_SCALE,
  SIGNAL_PANEL_RHOS, SIGNAL_PANEL_TEMPER_MOVES_MAX, SIGNAL_PANEL_WIDE_PROB, SIGNAL_PANEL_WIDE_SCALE,
} from '../data/balance';
import { PRIORS, sampleParams, STEPS_PER_YEAR, T0, type ParamKey, type WorldParams } from '../data/priors';
import { isoGameDate } from '../sim/calendar';
import { createRng, gauss, type Rng } from '../sim/rng';
import { createStreams, deriveStreamSeed } from '../sim/random';
import {
  cappedDoublingDays, makeSignalReading, SIGNAL_INTERVAL_YEARS, SIGNAL_KINDS, SIGNAL_LABELS, trueSignalValues,
  type SignalKind, type SignalPrevTrue, type SignalReading,
} from '../sim/signals';
import {
  cloneWorldState, DEFAULT_WORLD_START, horizonHours, initWorld, observeWorld, stepWorldInPlace, type MilestoneKey, type WorldState,
} from '../sim/world';
import {
  ESS_WARN_FRACTION, ESS_WARN_MIN, kernelLogLik, labRevenueFromCogShare, observationKernel, systematicResample, weightsFromLogLik,
  windowMeanRate, type Observation, type ObservationKernel, type ObservationQuantity,
} from './calibrate';
import { sampleEnsemble, simulateEnsemble, type Ensemble } from './ensemble';
import { effectiveSampleSize, weightedQuantiles } from './stats';

// ============================================================================
// 面板显示什么
// ============================================================================

/** 面板显示的隐藏参数（连续）。 */
export const PANEL_PARAMS: readonly ParamKey[] = [
  'H0', 'kappa', 'H_AR', 'gS0', 'aR0', 'aL', 'nu', 'dAGI', 'gK0', 'psiMax', 'b0', 'gB', 'tauDep', 'gRob', 'prod0',
];
/** 情景开关（显示打开的概率）：stall 是撞墙倍数（不等于 1 即撞墙），winter、gov 是伯努利开关。 */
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
  /** 'param' 连续参数；'switch' 情景开关（lo = mid = hi = 打开的概率）；'milestone' 里程碑日期（小数年，推算到 SIGNAL_PANEL_HORIZON_T 还没发生的记 +∞）。 */
  kind: 'param' | 'switch' | 'milestone';
  /** 加权分位数：下沿、中位、上沿（SIGNAL_PANEL_INTERVAL）。 */
  lo: number;
  mid: number;
  hi: number;
}

/** SMC 的计数（诊断、报告耗时用）。 */
export interface SignalPanelStats {
  particles: number;
  /** 进了似然的读数组数。 */
  groups: number;
  /** 回火步数、重采样次数、MH 轮数。 */
  temperSteps: number;
  resamples: number;
  moveRounds: number;
  /** MH 提议数、接受数、提议在推进前或推进途中被提前拒绝的个数。 */
  proposals: number;
  accepted: number;
  earlyRejected: number;
  /** 一共推进了多少周世界层（粒子 + 提议），衡量计算量。 */
  simulatedWeeks: number;
}

export interface SignalPanelResult {
  intervals: ParamInterval[];
  /** 有效样本量与是否过小（calibrate.ts 的口径：低于 max(ESS_WARN_MIN, ESS_WARN_FRACTION × 粒子数)）。 */
  ess: number;
  lowEss: boolean;
  /** 用到的观测 id，和没用的及原因（例如算力租金）。 */
  used: string[];
  skipped: { id: string; reason: string }[];
  stats: SignalPanelStats;
}

/** 推断算法的参数（默认值在 balance.ts「实现包 B」；只给检验工具做对照试验）。 */
export interface SignalPanelTuning {
  essFraction: number;
  movesMin: number;
  movesMax: number;
  /** 回火中间步（β < 1）每步最多几轮 MH；最后一步（β = 1）用 movesMax。 */
  movesTemperMax: number;
  movedTarget: number;
  scale: number;
  wideScale: number;
  wideProb: number;
  maxTemperSteps: number;
  /**
   * 各轮 MH 的自相关 ρ（第 m 轮用 rhos[m % 长度]）：ρ = 0 是独立提议；ρ > 0 是围着粒子云高斯的自回归提议
   * z' = μ + ρ(z − μ) + √(1−ρ²)·c·Lξ（对那支高斯可逆，接受率更高、步子更小）。
   */
  rhos: readonly number[];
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
};

// ============================================================================
// 潜变量 ↔ 参数
// ============================================================================

/** 潜变量的维数：每个非固定的先验 1 维，开关型均匀（stall）2 维（开关、取值）。 */
export const LATENT_DIM: number = PRIORS.reduce((n, s) => n + (s.kind === 'fixed' ? 0 : s.kind === 'switchUniform' ? 2 : 1), 0);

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
  const p = sampleParams(REPLAY_RNG);
  if (uPos !== uLen) throw new Error('paramsFromLatent：随机数的消耗与先验表不一致');
  return p;
}

// ============================================================================
// 读数 → 观测 → 观测计划
// ============================================================================

/** 信号 → calibrate 的可观测量（算力租金没有）。 */
const QUANTITY_BY_SIGNAL: Readonly<Record<SignalKind, ObservationQuantity | null>> = {
  horizonHours: 'horizonHours', horizonDoublingDays: 'horizonDoublingDays', researchSpeedup: 'researchSpeedup',
  aiServiceRevenue: 'labRevenueUSDPerYear', aiPowerGW: 'aiPowerGW', computeRentUsdPerWYear: null, robotShipmentsPerYear: 'robotShipmentsPerYear',
};
/** 带窗口（tStart = t − 一个季度）的信号。 */
const WINDOWED: ReadonlySet<SignalKind> = new Set<SignalKind>(['horizonDoublingDays', 'robotShipmentsPerYear']);
const COMPUTE_RENT_REASON = '算力租金是游戏层的量，世界线里没有对应的序列：只显示，不进似然';

function signalObsId(r: SignalReading, k: SignalKind): string {
  return `signal-${r.day}-${k}`;
}

interface Converted {
  obs: Observation[];
  skipped: { id: string; reason: string }[];
}

function convertReadings(readings: readonly SignalReading[]): Converted {
  const obs: Observation[] = [], skipped: { id: string; reason: string }[] = [];
  for (const r of readings) {
    for (const k of SIGNAL_KINDS) {
      const id = signalObsId(r, k), q = QUANTITY_BY_SIGNAL[k];
      if (q === null) { skipped.push({ id, reason: COMPUTE_RENT_REASON }); continue; }
      const v = r.values[k], sd = r.logSd[k];
      if (!(Number.isFinite(v) && v > 0)) { skipped.push({ id, reason: '读数不是有限的正数' }); continue; }
      if (!(Number.isFinite(sd) && sd > 0)) { skipped.push({ id, reason: '读数没有噪声（对数标准差不是正数），无法算似然' }); continue; }
      const o: Observation = {
        id, quantity: q, t: r.t, value: v, logSd: sd, distribution: 'lognormal', role: 'reading',
        label: `${SIGNAL_LABELS[k].label}（季度读数）`, source: '游戏内的季度信号（带噪声）', asOf: isoGameDate(r.day),
      };
      if (WINDOWED.has(k)) o.tStart = r.t - SIGNAL_INTERVAL_YEARS;
      obs.push(o);
    }
  }
  return { obs, skipped };
}

/** 季度读数 → calibrate 的观测：每组读数的每种信号一条（算力租金除外），role = 'reading'，lognormal，logSd 取读数里记的那一组。 */
export function readingsToObservations(readings: readonly SignalReading[]): Observation[] {
  return convertReadings(readings).obs;
}

/** 粒子记录的五个量（每个记录周一行）。 */
const REC_H = 0, REC_P = 1, REC_COG = 2, REC_SPEED = 3, REC_PROD = 4, REC_W = 5;
/** 预测器：观测量 → 用哪几列、怎么算。 */
const PRED_HORIZON = 0, PRED_DOUBLING = 1, PRED_SPEEDUP = 2, PRED_REVENUE = 3, PRED_POWER = 4, PRED_ROBOTS = 5, PRED_ROBOTS_POINT = 6;

interface PlannedObs {
  pred: number;
  kernel: ObservationKernel;
  /** 记录行号：窗口终点、起点（没有窗口为 −1）。 */
  iT: number;
  iS: number;
  /** 窗口长度，年。 */
  years: number;
}
interface PlannedGroup {
  /** 这组读数的周序号（第几次 step）与记录行号。 */
  week: number;
  row: number;
  obs: PlannedObs[];
  ids: string[];
}
interface Plan {
  /** 需要记录的周序号（升序）。 */
  weeks: number[];
  groups: PlannedGroup[];
  used: string[];
  skipped: { id: string; reason: string }[];
}

/** 小数年 → 周序号；不在周边界上返回 −1。 */
function weekOf(t: number): number {
  const x = (t - T0) * STEPS_PER_YEAR, k = Math.round(x);
  return k >= 0 && Math.abs(x - k) < 1e-6 ? k : -1;
}

function predOf(o: Observation): number {
  switch (o.quantity) {
    case 'horizonHours': return PRED_HORIZON;
    case 'horizonDoublingDays': return PRED_DOUBLING;
    case 'researchSpeedup': return PRED_SPEEDUP;
    case 'labRevenueUSDPerYear': return PRED_REVENUE;
    case 'aiPowerGW': return PRED_POWER;
    case 'robotShipmentsPerYear': return o.tStart === undefined ? PRED_ROBOTS_POINT : PRED_ROBOTS;
    default: throw new Error(`信号面板不认识观测量 ${o.quantity}`);
  }
}

function buildPlan(readings: readonly SignalReading[]): Plan {
  const sorted = readings.slice().sort((a, b) => a.t - b.t || a.day - b.day);
  const { obs, skipped } = convertReadings(sorted);
  const weekSet = new Set<number>();
  const keep: { o: Observation; w: number; ws: number }[] = [];
  for (const o of obs) {
    const w = weekOf(o.t), ws = o.tStart === undefined ? -1 : weekOf(o.tStart);
    if (w < 0 || (o.tStart !== undefined && (ws < 0 || ws >= w))) { skipped.push({ id: o.id, reason: '读数时刻不在世界层的周边界上（或窗口不合法）' }); continue; }
    weekSet.add(w);
    if (ws >= 0) weekSet.add(ws);
    keep.push({ o, w, ws });
  }
  const weeks = [...weekSet].sort((a, b) => a - b);
  const rowOf = new Map<number, number>();
  weeks.forEach((w, i) => rowOf.set(w, i));
  const byWeek = new Map<number, PlannedGroup>();
  const used: string[] = [];
  for (const { o, w, ws } of keep) {
    let g = byWeek.get(w);
    if (!g) { g = { week: w, row: rowOf.get(w) as number, obs: [], ids: [] }; byWeek.set(w, g); }
    g.obs.push({ pred: predOf(o), kernel: observationKernel(o), iT: rowOf.get(w) as number, iS: ws >= 0 ? (rowOf.get(ws) as number) : -1, years: o.t - (o.tStart ?? o.t) });
    g.ids.push(o.id);
    used.push(o.id);
  }
  const groups = [...byWeek.values()].sort((a, b) => a.week - b.week);
  return { weeks, groups, used, skipped };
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
    default: return rec[t + REC_PROD];
  }
}

function groupLogLik(rec: ArrayLike<number>, g: PlannedGroup): number {
  let s = 0;
  for (const o of g.obs) s += kernelLogLik(o.kernel, predictRec(rec, o));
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
  /** 记录：第 r 个记录周的五个量在 [r·REC_W, (r+1)·REC_W)。 */
  rec: number[];
  /** 各组读数的对数似然。 */
  ll: number[];
  /** −|z|²/2（先验的对数密度，省略常数）。 */
  lp0: number;
}

function newParticle(z: Float64Array): Particle {
  let q = 0;
  for (let j = 0; j < z.length; j++) q += z[j] * z[j];
  const p = paramsFromLatent(z);
  return { z, p, s: initWorld(p), rec: [], ll: [], lp0: -0.5 * q };
}

function copyParticle(a: Particle): Particle {
  return { z: a.z, p: a.p, s: cloneWorldState(a.s), rec: a.rec.slice(), ll: a.ll.slice(), lp0: a.lp0 };
}

const P0_GW_START = DEFAULT_WORLD_START.p0GW;

/** 把粒子推进到记录了第 row 个记录周为止（返回推进的周数）。记录的量与 observeWorld 在同一时刻的读数相同。 */
function advanceTo(pt: Particle, weeks: readonly number[], row: number): number {
  let n = 0;
  while (pt.rec.length <= row * REC_W) {
    const want = weeks[pt.rec.length / REC_W];
    const k = pt.s.k;
    if (k > want) throw new Error('信号面板：粒子已经推进过了要记录的周');
    const d = stepWorldInPlace(pt.s, pt.p);
    n++;
    if (k === want) pt.rec.push(horizonHours(pt.p, d.G), P0_GW_START * Math.exp(d.lnP), d.aCog, Math.pow(d.mL, pt.p.aL), d.prod);
  }
  return n;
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
  /** 整组都不可用（所有粒子似然为 0）的读数组：不进目标分布。 */
  dropped: Set<number>;
  stats: SignalPanelStats;
}

function emptyPlan(): Plan {
  return { weeks: [], groups: [], used: [], skipped: [] };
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
    dropped: new Set(),
    stats: { particles: n, groups: 0, temperSteps: 0, resamples: 0, moveRounds: 0, proposals: 0, accepted: 0, earlyRejected: 0, simulatedWeeks: 0 },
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

/** 重采样之后的 MH 移动：独立提议（粒子云的正态混合），目标 先验 × 已有读数 × 当前组^β。 */
function moveParticles(st: SmcState, g: number, beta: number): void {
  const { pop, n, rng, tuning: tu, plan } = st;
  const D = LATENT_DIM;
  // 粒子云的均值与协方差（重采样之后等权）
  const mu = new Float64Array(D);
  for (const pt of pop) for (let j = 0; j < D; j++) mu[j] += pt.z[j];
  for (let j = 0; j < D; j++) mu[j] /= n;
  const cov = new Float64Array(D * D);
  for (const pt of pop) {
    for (let a = 0; a < D; a++) {
      const da = pt.z[a] - mu[a];
      for (let b = 0; b <= a; b++) cov[a * D + b] += da * (pt.z[b] - mu[b]);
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
  /** 马氏距离的平方 (z − μ)ᵀ Σ⁻¹ (z − μ)。 */
  const maha2 = (z: Float64Array): number => {
    for (let a = 0; a < D; a++) {
      let s = z[a] - mu[a];
      for (let b = 0; b < a; b++) s -= L[a * D + b] * tmp[b];
      tmp[a] = s / L[a * D + a];
    }
    let m2 = 0;
    for (let a = 0; a < D; a++) m2 += tmp[a] * tmp[a];
    return m2;
  };
  /** 独立提议的对数密度（省略各点共同的常数）：混合 (1−p)·N(μ, c²Σ) + p·N(μ, c_w²Σ)。 */
  const logqMix = (m2: number): number => {
    const l1 = lnPn - D * lnS - (0.5 * m2) / (tu.scale * tu.scale);
    if (!(tu.wideProb > 0)) return l1;
    const l2 = lnPw - D * lnW - (0.5 * m2) / (tu.wideScale * tu.wideScale);
    const mx = l1 > l2 ? l1 : l2;
    return mx + Math.log(Math.exp(l1 - mx) + Math.exp(l2 - mx));
  };
  const cur = new Float64Array(n), curM = new Float64Array(n);
  for (let i = 0; i < n; i++) { cur[i] = logTarget(st, pop[i], g, beta); curM[i] = maha2(pop[i].z); }
  const moved = new Uint8Array(n);
  let movedCount = 0;
  const xi = new Float64Array(D);
  const rounds = beta < 1 ? Math.min(tu.movesMax, tu.movesTemperMax) : tu.movesMax;
  for (let m = 0; m < rounds; m++) {
    if (m >= tu.movesMin && movedCount >= tu.movedTarget * n) break;
    st.stats.moveRounds++;
    const rho = tu.rhos.length > 0 ? tu.rhos[m % tu.rhos.length] : 0;
    const keep = Math.sqrt(1 - rho * rho);
    for (let i = 0; i < n; i++) {
      // 随机数先全部抽完（与是否提前拒绝无关），保证结果确定。
      for (let j = 0; j < D; j++) xi[j] = gauss(rng);
      const c = rng.next() < tu.wideProb ? tu.wideScale : tu.scale;
      const logU = Math.log(rng.next());
      const zi = pop[i].z;
      const z = new Float64Array(D);
      let q2 = 0;
      for (let a = 0; a < D; a++) {
        let s = 0;
        for (let b = 0; b <= a; b++) s += L[a * D + b] * xi[b];
        z[a] = mu[a] + rho * (zi[a] - mu[a]) + keep * c * s;
        q2 += z[a] * z[a];
      }
      st.stats.proposals++;
      const mNew = maha2(z);
      // 提议密度之比：ρ = 0 用混合密度（独立提议）；ρ > 0 用这一支高斯 N(μ, c²Σ)（自回归提议对它可逆）。
      const lqRatio = rho === 0 ? logqMix(mNew) - logqMix(curM[i]) : (0.5 * (curM[i] - mNew)) / (c * c);
      // 接受 ⇔ logπ(z') > 门槛；logπ(z') = −|z'|²/2 + Σ 各组对数似然（每项 ≤ 0），只会越加越小。
      const thr = logU + cur[i] + lqRatio;
      let acc = -0.5 * q2;
      if (!(acc > thr)) { st.stats.earlyRejected++; continue; }
      const prop = newParticle(z);
      let ok = true;
      for (let h = 0; h <= g; h++) {
        st.stats.simulatedWeeks += advanceTo(prop, plan.weeks, plan.groups[h].row);
        const l = groupLogLik(prop.rec, plan.groups[h]);
        prop.ll.push(l);
        if (st.dropped.has(h)) continue;
        acc += h < g ? l : beta * l;
        if (!(acc > thr)) { ok = false; break; }
      }
      if (!ok) { st.stats.earlyRejected++; continue; }
      pop[i] = prop;
      cur[i] = acc;
      curM[i] = mNew;
      st.stats.accepted++;
      if (!moved[i]) { moved[i] = 1; movedCount++; }
    }
  }
}

/** 把第 g 组读数加进来：推进、算似然、自适应回火（必要时分步）、重采样、移动。 */
function addGroup(st: SmcState, g: number): void {
  const { n, plan, tuning: tu } = st;
  const grp = plan.groups[g];
  for (const pt of st.pop) {
    st.stats.simulatedWeeks += advanceTo(pt, plan.weeks, grp.row);
    pt.ll[g] = groupLogLik(pt.rec, grp);
  }
  const inc = new Float64Array(n);
  let maxInc = -Infinity;
  for (let i = 0; i < n; i++) { inc[i] = st.pop[i].ll[g]; if (inc[i] > maxInc) maxInc = inc[i]; }
  if (maxInc === -Infinity || Number.isNaN(maxInc)) { st.dropped.add(g); return; }
  st.stats.groups++;
  const target = tu.essFraction * n;
  const trial = new Float64Array(n);
  let beta = 0, steps = 0;
  while (beta < 1) {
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

/** 新读数是否以已处理的读数为前缀（逐位比较）。 */
function sameReading(a: SignalReading, b: SignalReading): boolean {
  if (a.day !== b.day || !Object.is(a.t, b.t)) return false;
  for (const k of SIGNAL_KINDS) if (!Object.is(a.values[k], b.values[k]) || !Object.is(a.logSd[k], b.logSd[k])) return false;
  return true;
}

function isPrefixPlan(a: Plan, b: Plan): boolean {
  if (a.weeks.length > b.weeks.length || a.groups.length > b.groups.length) return false;
  for (let i = 0; i < a.weeks.length; i++) if (a.weeks[i] !== b.weeks[i]) return false;
  for (let i = 0; i < a.groups.length; i++) if (a.groups[i].week !== b.groups[i].week || a.groups[i].obs.length !== b.groups[i].obs.length) return false;
  return true;
}

let CACHE: SmcState | null = null;

/** 处理到 readings 的末尾（能用缓存就接着算），返回 SMC 状态。 */
function runSmc(seed: number, readings: readonly SignalReading[], opts: SignalPanelOptions): SmcState {
  const n = opts.candidates ?? SIGNAL_PANEL_CANDIDATES;
  const tuning: SignalPanelTuning = { ...DEFAULT_TUNING, ...(opts.tuning ?? {}) };
  const sorted = readings.slice().sort((a, b) => a.t - b.t || a.day - b.day);
  const plan = buildPlan(sorted);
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

/** 每个粒子的里程碑日期（推算到 horizonT；已经发生的直接读）。不改粒子。 */
function milestoneDates(pop: readonly Particle[], horizonT: number): Record<string, Float64Array> {
  const out: Record<string, Float64Array> = {};
  for (const k of PANEL_MILESTONES) out[k] = new Float64Array(pop.length);
  pop.forEach((pt, i) => {
    let s = pt.s;
    const done = (): boolean => PANEL_MILESTONES.every((k) => s.ms[k] !== undefined);
    if (!done() && s.t < horizonT) {
      s = cloneWorldState(pt.s);
      while (s.t < horizonT && !done()) stepWorldInPlace(s, pt.p);
    }
    for (const k of PANEL_MILESTONES) out[k][i] = s.ms[k] ?? Infinity;
  });
  return out;
}

function summarize(st: SmcState, horizonT: number): { intervals: ParamInterval[]; ess: number; weights: Float64Array } {
  const w = weightsFromLogLik(st.logw);
  const [qLo, qHi] = SIGNAL_PANEL_INTERVAL;
  const qs = [qLo, 0.5, qHi];
  const intervals: ParamInterval[] = [];
  for (const k of PANEL_PARAMS) {
    const spec = PRIOR_BY_KEY.get(k);
    const [lo, mid, hi] = weightedQuantiles(st.pop.map((pt) => paramValue(pt.p, k)), w, qs);
    intervals.push({ key: k, label: spec?.label ?? k, unit: spec?.unit ?? '', kind: 'param', lo, mid, hi });
  }
  for (const k of PANEL_SWITCHES) {
    const spec = PRIOR_BY_KEY.get(k);
    const off = spec && spec.kind === 'switchUniform' ? spec.off : 0;
    let pOn = 0;
    st.pop.forEach((pt, i) => { if (paramValue(pt.p, k) !== off) pOn += w[i]; });
    intervals.push({ key: k, label: spec?.label ?? k, unit: '概率', kind: 'switch', lo: pOn, mid: pOn, hi: pOn });
  }
  const ms = milestoneDates(st.pop, horizonT);
  for (const k of PANEL_MILESTONES) {
    const [lo, mid, hi] = weightedQuantiles(ms[k], w, qs);
    intervals.push({ key: k, label: PANEL_MILESTONE_NAMES[k] ?? k, unit: '年', kind: 'milestone', lo, mid, hi });
  }
  return { intervals, ess: effectiveSampleSize(w), weights: w };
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

/** 信号面板：隐藏参数与关键里程碑的可信区间。纯函数（模块内的缓存只省时间，不改结果）。 */
export function signalPosterior(seed: number, readings: readonly SignalReading[], opts: SignalPanelOptions = {}): SignalPanelResult {
  const st = runSmc(seed, readings, opts);
  const { intervals, ess } = summarize(st, SIGNAL_PANEL_HORIZON_T);
  const skipped = st.plan.skipped.slice();
  for (const g of st.dropped) for (const id of st.plan.groups[g].ids) skipped.push({ id, reason: '所有候选世界线都与这组读数不相容，整组没有用上' });
  const used = st.plan.groups.flatMap((g, i) => (st.dropped.has(i) ? [] : g.ids));
  return {
    intervals, ess, lowEss: ess < Math.max(ESS_WARN_MIN, ESS_WARN_FRACTION * st.n), used, skipped, stats: { ...st.stats },
  };
}

// ============================================================================
// M3 验收：覆盖率
// ============================================================================

export interface CoverageResult {
  /** 抽了几条“真”世界线。 */
  worlds: number;
  /** 各参数（和里程碑）的覆盖率（真值落在 80% 区间里的比例），以及全部合起来的覆盖率。情景开关不计（见 coverageCheck）。 */
  byParam: Partial<Record<PanelParam | PanelMilestone, number>>;
  overall: number;
  /** 第 1…years 年末（每 4 组读数）的合计覆盖率。 */
  byYear: number[];
  /** 每条世界线最后的有效样本量的平均、SMC 计数之和。 */
  meanEss: number;
  stats: SignalPanelStats;
}

export interface CoverageWorld {
  index: number;
  /** 每年末各项是否包住真值：hits[年 − 1][键]。 */
  hits: Record<string, boolean>[];
  ess: number;
  stats: SignalPanelStats;
}

export interface CoverageOptions extends SignalPanelOptions {
  /** 只算 [from, to) 这几条（并行切片用；每条的种子只由主种子和序号决定，切片方式不影响结果）。 */
  from?: number;
  to?: number;
  onWorld?: (r: CoverageWorld) => void;
}

/** 覆盖率里计入的项：连续参数和里程碑（情景开关是 0/1，80% 区间对它没有意义，不计）。 */
export const COVERAGE_KEYS: readonly (PanelParam | PanelMilestone)[] = [...PANEL_PARAMS, ...PANEL_MILESTONES];

/** 一条“真”世界线的季度读数：与游戏同一套生成函数（sim/signals.ts），噪声抽 'signals' 流；算力租金不进似然，真值给 1 只为同样消耗随机数。 */
export function syntheticReadings(p: WorldParams, noiseSeed: number, quarters: number): { readings: SignalReading[]; state: WorldState } {
  const streams = createStreams(noiseSeed);
  const s = initWorld(p);
  const o0 = observeWorld(s, p);
  let prev: SignalPrevTrue = { t: o0.t, horizonHours: o0.horizonHours, robotProductionPerYear: o0.robotProduction };
  const weeksPerQuarter = Math.round(SIGNAL_INTERVAL_YEARS * STEPS_PER_YEAR);
  const readings: SignalReading[] = [];
  for (let q = 1; q <= quarters; q++) {
    for (let k = 0; k < weeksPerQuarter; k++) stepWorldInPlace(s, p);
    const o = observeWorld(s, p);
    const truth = { t: o.t, horizonHours: o.horizonHours, researchSpeedup: o.researchSpeedup, aiPowerGW: o.aiPowerGW, aCog: o.aCog, robotProductionPerYear: o.robotProduction, computeRentUsdPerWYear: 1 };
    readings.push(makeSignalReading(streams, q * SIGNAL_INTERVAL_DAYS, o.t, trueSignalValues(truth, prev), 1));
    prev = { t: o.t, horizonHours: o.horizonHours, robotProductionPerYear: o.robotProduction };
  }
  return { readings, state: s };
}

/**
 * M3 验收：在 worlds 条按先验抽的“真”世界线上，各模拟 years 年的季度读数，统计信号面板 80% 区间包住真值的比例。
 * 真世界线的参数：sampleEnsemble(worlds, deriveStreamSeed(seed, 'signalCheck'))（推演的同一套抽样）；
 * 第 i 条的读数噪声种子 deriveStreamSeed(seed, 'signalCheck:noise:i')，面板的种子 deriveStreamSeed(seed, 'signalCheck:panel:i')。
 */
export function coverageCheck(worlds: number, seed: number, years: number, opts: CoverageOptions = {}): CoverageResult {
  const all = sampleEnsemble(worlds, deriveStreamSeed(seed, 'signalCheck'));
  const from = opts.from ?? 0, to = Math.min(worlds, opts.to ?? worlds);
  const quartersPerYear = Math.round(1 / SIGNAL_INTERVAL_YEARS);
  const res: CoverageWorld[] = [];
  for (let wi = from; wi < to; wi++) {
    const p = all[wi];
    const { readings, state } = syntheticReadings(p, deriveStreamSeed(seed, `signalCheck:noise:${wi}`), years * quartersPerYear);
    // 真值的里程碑：接着推进到推算终点
    const s = cloneWorldState(state);
    while (s.t < SIGNAL_PANEL_HORIZON_T && PANEL_MILESTONES.some((k) => s.ms[k] === undefined)) stepWorldInPlace(s, p);
    const truthMs: Record<string, number> = {};
    for (const k of PANEL_MILESTONES) truthMs[k] = s.ms[k] ?? Infinity;
    const st = initSmc(deriveStreamSeed(seed, `signalCheck:panel:${wi}`), opts.candidates ?? SIGNAL_PANEL_CANDIDATES, { ...DEFAULT_TUNING, ...(opts.tuning ?? {}) });
    st.plan = buildPlan(readings);
    st.readings = readings;
    const hits: Record<string, boolean>[] = [];
    let ess = 0;
    for (let y = 1; y <= years; y++) {
      for (let g = (y - 1) * quartersPerYear; g < y * quartersPerYear && g < st.plan.groups.length; g++) addGroup(st, g);
      st.groupsDone = Math.min(st.plan.groups.length, y * quartersPerYear);
      const sum = summarize(st, SIGNAL_PANEL_HORIZON_T);
      ess = sum.ess;
      const h: Record<string, boolean> = {};
      for (const iv of sum.intervals) {
        if (iv.kind === 'switch') continue;
        const truth = iv.kind === 'milestone' ? truthMs[iv.key] : paramValue(p, iv.key as ParamKey);
        h[iv.key] = truth >= iv.lo && truth <= iv.hi;
      }
      hits.push(h);
    }
    const r: CoverageWorld = { index: wi, hits, ess, stats: { ...st.stats } };
    res.push(r);
    opts.onWorld?.(r);
  }
  return aggregateCoverage(res, years);
}

/** 把逐条结果合成覆盖率（工具里并行算完的切片也用它合并）。 */
export function aggregateCoverage(res: readonly CoverageWorld[], years: number): CoverageResult {
  const byParam: Partial<Record<PanelParam | PanelMilestone, number>> = {};
  const byYear: number[] = [];
  const stats: SignalPanelStats = { particles: 0, groups: 0, temperSteps: 0, resamples: 0, moveRounds: 0, proposals: 0, accepted: 0, earlyRejected: 0, simulatedWeeks: 0 };
  for (let y = 0; y < years; y++) {
    let h = 0, c = 0;
    for (const r of res) for (const k of COVERAGE_KEYS) { const v = r.hits[y]?.[k]; if (v !== undefined) { c++; if (v) h++; } }
    byYear.push(c > 0 ? h / c : NaN);
  }
  let hAll = 0, cAll = 0;
  for (const k of COVERAGE_KEYS) {
    let h = 0, c = 0;
    for (const r of res) { const v = r.hits[years - 1]?.[k]; if (v !== undefined) { c++; if (v) h++; } }
    byParam[k] = c > 0 ? h / c : NaN;
    hAll += h; cAll += c;
  }
  let essSum = 0;
  for (const r of res) {
    essSum += r.ess;
    for (const k of Object.keys(stats) as (keyof SignalPanelStats)[]) stats[k] += r.stats[k];
  }
  return { worlds: res.length, byParam, overall: cAll > 0 ? hAll / cAll : NaN, byYear, meanEss: res.length > 0 ? essSum / res.length : NaN, stats };
}
