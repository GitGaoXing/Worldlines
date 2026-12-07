// panelAnswer.ts — 面板答题者（M5 设计第 12 节、11.2）：年终里程碑题开题时，信号面板的后验给“里程碑会不会在截止前发生”的概率。
//
// 只在信号面板的 Web Worker 里用（signalWorker.ts 注入 signalWorkerCore；主包不含推断代码），Node 里可测。纯函数：没有 DOM、墙钟、Math.random。
//
// 算法：取面板对这组输入的后验粒子与权重（forecast/signalPanel.signalPosteriorSamples：与 signalPosterior 共用模块缓存，
// 面板刚算完同一组输入时直接命中，不重跑推断），每个粒子从 2027 年起按读数里的外部输入时间线（玩家的在轨算力、Grok 反超，
// sim/signals 的 exo）推进世界层到截止时刻，与信号面板推算里程碑的口径相同：有记录的周用记录，没有记录的周按纯世界线，
// 最后一组读数之后沿用最后一周的值。
//   P = Σ w · [里程碑 ≤ 截止] / Σ w · [出题那天还没发生]
// 条件“出题那天还没发生”与年终题的出题规则一致（只问还没发生的里程碑）：研发自动化、AGI、认知工作过半已由公开事件约束，
// 其余里程碑面板没有约束，粒子上已经提前发生的不计入分母。分母为 0（所有粒子都认为早就发生了）时给 null（不评这道题的面板分）。
//
// 这是界面层的参照答题者，不进 GameState、不进存档；结果写进侧缓存 ems.panel.<runId>.answers（panelCache.ts）。

import { signalPosteriorSamples, type PublicWorldEvent } from '../../forecast/signalPanel';
import type { WorldParams } from '../../data/priors';
import { STEPS_PER_YEAR, T0 } from '../../data/priors';
import { decodeExoInto, exoWeeks, type SignalReading } from '../../sim/signals';
import { initWorld, stepWorldInPlace, type MilestoneKey, type WorldExo } from '../../sim/world';
import { askedWorldT } from './panelFreeze';

/** 一道年终里程碑题（只要面板答题者需要的几项）。 */
export interface MilestoneQuestionRef {
  key: string;
  askedDay: number;
  /** 截止时刻，小数年（signals.ts 的 deadlineT）。 */
  deadlineT: number;
}

/** 比较里程碑日期与截止时刻的容差（与 signals.ts 结算年终题的 T_EPS 同一量级：世界时间是 T0 + k/52，截止是整年）。 */
const T_EPS = 1e-9;

/** 外部输入表：第 k 周的 extraComputeRel、frontierG（NaN = null），has[k] = 1 表示有记录。 */
interface ExoTable { n: number; extra: Float64Array; g: Float64Array; has: Uint8Array }

/** 读数时刻 → 世界层的周数（不在整周上为 −1；与 signalPanel 的 weekOf 同一算式）。 */
function weekOf(t: number): number {
  const x = (t - T0) * STEPS_PER_YEAR, k = Math.round(x);
  return k >= 0 && Math.abs(x - k) < 1e-6 ? k : -1;
}

/**
 * 由读数里的 exo 段建表（与 forecast/signalPanel.ts 的 buildExoTable 同一规则：一段是读数那一周 w 之前的 m 周 [w − m, w)，
 * 重叠时时刻在前的读数为准，损坏或比 w 还长的段跳过）。没有任何记录返回 null。
 */
export function buildExoTable(readings: readonly SignalReading[]): ExoTable | null {
  const sorted = readings.slice().sort((a, b) => a.t - b.t || a.day - b.day);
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

/** 第 k 周的外部输入（最后一组读数之后沿用最后一周；没有记录返回 undefined = 纯世界线）。 */
function exoAt(tab: ExoTable | null, k: number, out: WorldExo): WorldExo | undefined {
  if (tab === null || k < 0) return undefined;
  const i = k < tab.n ? k : tab.n - 1;
  if (tab.has[i] === 0) return undefined;
  out.extraComputeRel = tab.extra[i];
  const g = tab.g[i];
  out.frontierG = Number.isNaN(g) ? null : g;
  return out;
}

/**
 * 一组参数（粒子）的世界线上，某个里程碑第一次发生的时刻：推进到截止时刻为止（含截止那一步），没发生返回 null。
 * 按外部输入表喂 WorldExo（与游戏的世界层同一时间线）。
 */
export function milestoneTimeOnLine(p: WorldParams, key: string, deadlineT: number, tab: ExoTable | null): number | null {
  const s = initWorld(p);
  const exo: WorldExo = {};
  const ms = s.ms as Partial<Record<string, number>>;
  while (ms[key] === undefined && s.t <= deadlineT + T_EPS) stepWorldInPlace(s, p, exoAt(tab, s.k, exo));
  const at = ms[key as MilestoneKey];
  return at === undefined ? null : at;
}

export interface PanelAnswer {
  /** 面板答题者的概率；分母为 0 时为 null。 */
  p: number | null;
  /** 分母里的有效权重占全部粒子权重的比例（诊断用：出题时还没发生的粒子占多少）。 */
  coverage: number;
}

/**
 * 面板答题者对一道年终里程碑题的概率（见文件头）。readings、events 是出题那天的面板输入（已按停更规则截断）。
 * posterior 可注入（测试用；默认 signalPosteriorSamples）。
 */
export function panelMilestoneAnswer(
  seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null, q: MilestoneQuestionRef,
  posterior: (seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null) => { params: WorldParams[]; weights: ArrayLike<number> }
    = signalPosteriorSamples,
): PanelAnswer {
  const { params, weights } = posterior(seed, readings, events);
  const tab = buildExoTable(readings);
  const tAsk = askedWorldT(q.askedDay);
  let num = 0, den = 0, all = 0;
  for (let i = 0; i < params.length; i++) {
    const w = weights[i];
    if (!(w > 0)) continue;
    all += w;
    const at = milestoneTimeOnLine(params[i], q.key, q.deadlineT, tab);
    if (at !== null && at < tAsk - T_EPS) continue;   // 这条粒子上出题时已经发生：与“只问还没发生的”矛盾，不计
    den += w;
    if (at !== null && at <= q.deadlineT + T_EPS) num += w;
  }
  return { p: den > 0 ? num / den : null, coverage: all > 0 ? den / all : 0 };
}
