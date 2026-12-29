// signalWorkerCore.ts — 信号面板 Web Worker 的核心：消息协议、输入指纹、分段计算。与运行环境无关（Node 里可测）。
//
// 后验 forecast/signalPanel.signalPosterior(种子, 读数, 公开事件) 很慢（每季度几秒，从头算几十秒），所以放进 Worker：
// - Worker 入口（signalWorker.ts）把真的 signalPosterior 注入进来；主线程只通过 signalClient.ts 和它说话，主包里不含推断代码。
// - 一条请求 = (种子, 全部读数, 日志里公开的世界线事件)。读数和事件按世界层的周排成一条时间线（timelineOf：同一周的事件排在读数
//   前面——它们同一天公开，事件在前；读数之后公开的事件排在最后）。signalPanel 模块里有增量缓存：旧输入的时间线是新输入的前缀时
//   只处理新增的几组。这里记下本 Worker 上一次算到哪儿；要补的读数多（读档后从头算）时按读数分段算，每段（到某组读数为止的时间线
//   前缀）之后发一份部分结果和进度，段长按实测耗时自适应（目标 SIGNAL_CHUNK_TARGET_MS）。分段的结果与一次算完逐位相同。
// - Worker 里的计算是同步的，算的时候收不到新消息：取消由主线程负责（terminate 再新开一个），见 signalClient.ts。
// - 出错时回一条 error，并清掉“算到哪儿”的记录（下次从头算）。

import type { PublicWorldEvent, SignalPanelResult } from '../../forecast/signalPanel';
import { STEPS_PER_YEAR, T0 } from '../../data/priors';
import { ALL_SIGNAL_KINDS, EXTRA_SIGNAL_KINDS, SIGNAL_KINDS, type SignalReading } from '../../sim/signals';
import { t as tr } from '../i18n/lang';

/** 主线程 → Worker：算这一组输入的后验。events 不给（或 null）= 只用季度读数。 */
export interface SignalPosteriorRequest {
  type: 'posterior';
  id: number;
  seed: number;
  readings: SignalReading[];
  events?: PublicWorldEvent[] | null;
}
/**
 * （M5 H5b）主线程 → Worker：面板答题者——这一组输入（出题那天的面板输入，已按停更规则截断）下，年终里程碑题
 * “key 在 deadlineT 之前发生”的概率（ui/meta/panelAnswer.ts）。只在界面层用，不进 GameState。
 */
export interface SignalAnswerRequest {
  type: 'answer';
  id: number;
  seed: number;
  readings: SignalReading[];
  events?: PublicWorldEvent[] | null;
  key: string;
  askedDay: number;
  deadlineT: number;
}
export type SignalToWorker = SignalPosteriorRequest | SignalAnswerRequest;

/**
 * Worker → 主线程（后验请求的回答）。count 是结果覆盖的读数组数；items 是它覆盖的时间线长度（读数 + 事件，缓存键用；旧消息没有时等于 count）。
 */
export type SignalFromWorker =
  | { type: 'partial'; id: number; count: number; total: number; items?: number; result: SignalPanelResult }
  | { type: 'result'; id: number; count: number; items?: number; result: SignalPanelResult }
  | { type: 'error'; id: number; message: string };
/** （M5 H5b）面板答题者的回答（p 为 null = 所有粒子都认为出题时已经发生，不评）；出错时回 SignalFromWorker 的 error。 */
export interface SignalAnswerFromWorker { type: 'answer'; id: number; p: number | null; coverage: number }
/** Worker 发回主线程的全部消息。 */
export type SignalWorkerReply = SignalFromWorker | SignalAnswerFromWorker;

export type PosteriorFn = (seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null) => SignalPanelResult;
/** 面板答题者（Worker 里是 ui/meta/panelAnswer.panelMilestoneAnswer）。 */
export type AnswerFn = (
  seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null,
  q: { key: string; askedDay: number; deadlineT: number },
) => { p: number | null; coverage: number };

/** 分段计算：还不知道每组读数要算多久时，第一段的组数（尽快给出第一份结果）。界面节奏，不是游戏性常数。 */
export const SIGNAL_FIRST_CHUNK = 2;
/** 每段的目标耗时，毫秒（每段之后发一次部分结果和进度）。 */
export const SIGNAL_CHUNK_TARGET_MS = 4000;
/** 每段最多几组读数。 */
export const SIGNAL_CHUNK_MAX = 16;

/** （M5 LKF）快照记录里逐条比较、混进指纹的字段（顺序固定）。 */
const SNAP_FIELDS = ['day', 'hardwareOOM', 'softwareOOM', 'dGdtPerYear', 'aiPowerGW', 'shockMult', 'varHw', 'varSw', 'varRate', 'varPower'] as const;

function sameSnaps(a: SignalReading['snaps'], b: SignalReading['snaps']): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) for (const f of SNAP_FIELDS) if (!Object.is(a[i][f], b[i][f])) return false;
  return true;
}

function sameReading(x: SignalReading, y: SignalReading): boolean {
  if (x === y) return true;
  if (x.day !== y.day || !Object.is(x.t, y.t) || x.exo !== y.exo) return false;   // M5 P5：外部输入时间线也比
  for (const k of ALL_SIGNAL_KINDS) if (!Object.is(x.values[k], y.values[k]) || !Object.is(x.logSd[k], y.logSd[k])) return false;
  return sameSnaps(x.snaps, y.snaps);   // M5 LKF：季度市场快照的面板记录也比
}

/** b 是否以 a 为前缀（逐位比较，与 signalPanel 的增量缓存同一口径）。 */
export function isReadingPrefix(a: readonly SignalReading[], b: readonly SignalReading[]): boolean {
  if (a.length > b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameReading(a[i], b[i])) return false;
  return true;
}

// ---- 时间线

/** 读数所在的周（世界层已推进的周数；读数的时刻在整数时钟上）。 */
function readingWeek(r: SignalReading): number {
  return Math.round((r.t - T0) * STEPS_PER_YEAR);
}

/** 时间线上的一项：第 i 组读数，或一个公开事件。 */
export type TimelineItem = { reading: number } | { event: PublicWorldEvent };

/**
 * 读数与公开事件排成的时间线：读数保持原顺序；每组读数前面先放周序号不晚于它的、还没放过的事件（同一周的事件与读数同一天公开，
 * 事件在前）；最后放其余的事件。事件之间按（周、种类名）排，与输入顺序无关。events 为 null 时只有读数。
 */
export function timelineOf(readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null | undefined): TimelineItem[] {
  const evs = (events ?? []).slice().sort((a, b) => a.week - b.week || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  const out: TimelineItem[] = [];
  let j = 0;
  for (let i = 0; i < readings.length; i++) {
    const w = readingWeek(readings[i]);
    while (j < evs.length && evs[j].week <= w) out.push({ event: evs[j++] });
    out.push({ reading: i });
  }
  while (j < evs.length) out.push({ event: evs[j++] });
  return out;
}

/** 时间线前 L 项里有几组读数（L = 0 … 长度）。 */
export function readingCountsOf(items: readonly TimelineItem[]): number[] {
  const out = [0];
  let c = 0;
  for (const it of items) { if ('reading' in it) c++; out.push(c); }
  return out;
}

/** 前 c 组读数（c ≥ 1）为止的时间线长度：到第 c 组读数那一项为止（不含它后面的事件）。c = 0 时是 0。 */
function itemsThroughReading(items: readonly TimelineItem[], c: number): number {
  if (c <= 0) return 0;
  let seen = 0;
  for (let L = 0; L < items.length; L++) if ('reading' in items[L] && ++seen === c) return L + 1;
  return items.length;
}

/** 时间线前 L 项里的公开事件。 */
function eventsOf(items: readonly TimelineItem[], L: number): PublicWorldEvent[] {
  const out: PublicWorldEvent[] = [];
  for (let i = 0; i < L; i++) { const it = items[i]; if ('event' in it) out.push(it.event); }
  return out;
}

/**
 * 输入 b 的时间线是否以 a 的为前缀（同种子；events 是否给出也要一致）。是的话 signalPanel 的增量缓存接得上：
 * 公开事件只会越来越多、按时间先后公开，旧时间线上各周的事件状态在新时间线里不变。
 */
export function isInputPrefix(
  aReadings: readonly SignalReading[], aEvents: readonly PublicWorldEvent[] | null | undefined,
  bReadings: readonly SignalReading[], bEvents: readonly PublicWorldEvent[] | null | undefined,
): boolean {
  if ((aEvents == null) !== (bEvents == null)) return false;
  if (!isReadingPrefix(aReadings, bReadings)) return false;
  if (aEvents == null) return true;
  const ta = timelineOf(aReadings, aEvents), tb = timelineOf(bReadings, bEvents);
  if (ta.length > tb.length) return false;
  for (let i = 0; i < ta.length; i++) {
    const x = ta[i], y = tb[i];
    if ('reading' in x) { if (!('reading' in y) || x.reading !== y.reading) return false; }
    else if (!('event' in y) || x.event.kind !== y.event.kind || x.event.week !== y.event.week) return false;
  }
  return true;
}

// ---- 输入指纹：两路 32 位 FNV-1a，逐个吃 float64 的两半（缓存键用；种子和项数也写进键里）
const FNV_OFFSET_A = 0x811c9dc5;
const FNV_OFFSET_B = 0x01000193 ^ 0x5bd1e995;
const FNV_PRIME = 0x01000193;
/** 指纹里“用公开事件”和“一个事件”的标记（与读数的数值不会混淆：读数的每一项前面都有游戏日和时刻）。 */
const MARK_EVENTS = -1, MARK_EVENT = -2;
/** （M5 P5）读数里的额外信号、外部输入时间线的标记；（M5 LKF）季度市场快照记录的标记。 */
const MARK_EXTRA = -3, MARK_EXO = -4, MARK_SNAPS = -5;

/**
 * 每个时间线前缀的缓存键：keys[L] 对应时间线（timelineOf）的前 L 项（L = 0 … 长度；没有事件时就是前 L 组读数）。
 * 指纹是累积的，所以“前 L 项相同”⇔ keys[L] 相同（碰撞概率可忽略）。键形如 `种子:项数:指纹`。
 */
export function readingPrefixKeys(seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null = null): string[] {
  const f = new Float64Array(1);
  const u = new Uint32Array(f.buffer);
  let a = FNV_OFFSET_A, b = FNV_OFFSET_B;
  const mix = (x: number): void => {
    f[0] = x;
    a = Math.imul(a ^ u[0], FNV_PRIME) >>> 0; a = Math.imul(a ^ u[1], FNV_PRIME) >>> 0;
    b = Math.imul(b ^ u[1], FNV_PRIME) >>> 0; b = Math.imul(b ^ u[0], FNV_PRIME) >>> 0;
  };
  const key = (c: number): string => `${seed}:${c}:${a.toString(36)}.${b.toString(36)}`;
  mix(seed);
  if (events !== null) mix(MARK_EVENTS);
  const keys = [key(0)];
  const items = timelineOf(readings, events);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if ('reading' in it) {
      const r = readings[it.reading];
      mix(r.day); mix(r.t);
      for (const k of SIGNAL_KINDS) { mix(r.values[k]); mix(r.logSd[k]); }
      // M5 P5：每瓦算力（有才混）与外部输入时间线（逐字符）。没有这两样的旧读数，指纹与 P5 之前相同。
      for (const k of EXTRA_SIGNAL_KINDS) {
        const v = r.values[k], sd = r.logSd[k];
        if (v !== undefined || sd !== undefined) { mix(MARK_EXTRA); mix(v ?? NaN); mix(sd ?? NaN); }
      }
      if (r.exo !== undefined) {
        mix(MARK_EXO); mix(r.exo.length);
        for (let c = 0; c < r.exo.length; c++) mix(r.exo.charCodeAt(c));
      }
      // M5 LKF：季度市场快照的面板记录（有才混；没有它的旧读数，指纹与之前相同）
      if (r.snaps !== undefined) {
        mix(MARK_SNAPS); mix(r.snaps.length);
        for (const x of r.snaps) for (const f of SNAP_FIELDS) mix(x[f]);
      }
    } else {
      mix(MARK_EVENT); mix(it.event.week);
      for (let c = 0; c < it.event.kind.length; c++) mix(it.event.kind.charCodeAt(c));
    }
    keys.push(key(i + 1));
  }
  return keys;
}

/** 全部输入的缓存键（= readingPrefixKeys 的最后一个）。 */
export function readingsKey(seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null = null): string {
  const keys = readingPrefixKeys(seed, readings, events);
  return keys[keys.length - 1];
}

function errorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return typeof e === 'string' && e ? e : tr('未知错误', 'Unknown error');
}

/**
 * Worker 的消息处理函数。post 发回主线程；compute 是后验函数（Worker 里是 signalPosterior）；now 是毫秒时钟（只用来定段长）；
 * answer 是面板答题者（可选；不给时 answer 请求回 error），它的回答经 postAnswer 发回（不给时走 post）。answer 与 compute 共用
 * signalPanel 的增量缓存：答完之后缓存停在这道题的输入上，所以这里把“算到哪儿”也记成它。
 */
export function createSignalWorkerCore(
  post: (msg: SignalFromWorker) => void, compute: PosteriorFn, now: () => number, answer?: AnswerFn,
  postAnswer?: (msg: SignalAnswerFromWorker) => void,
): (msg: SignalToWorker) => void {
  const sendAnswer = postAnswer ?? (post as unknown as (msg: SignalAnswerFromWorker) => void);
  // 本 Worker 里 signalPanel 的增量缓存现在停在哪儿（种子 + 读数 + 事件）；出错或换种子时作废
  let doneSeed: number | null = null;
  let done: readonly SignalReading[] = [];
  let doneEvents: readonly PublicWorldEvent[] | null = null;
  // 每组读数的耗时估计，毫秒（上一次实测）
  let msPerReading: number | null = null;

  return (msg) => {
    if (msg && msg.type === 'answer') {
      const { id, seed, readings } = msg;
      const events = msg.events ?? null;
      try {
        if (answer === undefined) throw new Error('这个 Worker 不会答题');
        const r = answer(seed, readings, events, { key: msg.key, askedDay: msg.askedDay, deadlineT: msg.deadlineT });
        doneSeed = seed; done = readings; doneEvents = events;
        sendAnswer({ type: 'answer', id, p: r.p, coverage: r.coverage });
      } catch (e) {
        doneSeed = null; done = []; doneEvents = null;
        post({ type: 'error', id, message: errorText(e) });
      }
      return;
    }
    if (!msg || msg.type !== 'posterior') return;
    const { id, seed, readings } = msg;
    const events = msg.events ?? null;
    try {
      const total = readings.length;
      const items = timelineOf(readings, events);
      let k = doneSeed === seed && isInputPrefix(done, doneEvents, readings, events) ? done.length : 0;
      for (;;) {
        const remaining = total - k;
        let step = remaining;
        if (remaining > 0) {
          const chunk = msPerReading === null ? SIGNAL_FIRST_CHUNK
            : Math.max(1, Math.min(SIGNAL_CHUNK_MAX, Math.floor(SIGNAL_CHUNK_TARGET_MS / Math.max(msPerReading, 1))));
          step = Math.min(remaining, chunk);
        }
        const next = k + step;
        // 分段：到第 next 组读数为止的时间线前缀；最后一段是全部（含最后一组读数之后公开的事件）
        const L = next >= total ? items.length : itemsThroughReading(items, next);
        const part = next >= total ? readings : readings.slice(0, next);
        const partEvents = events === null ? null : L === items.length ? events : eventsOf(items, L);
        const t0 = now();
        const result = compute(seed, part, partEvents);
        const dt = now() - t0;
        doneSeed = seed; done = part; doneEvents = partEvents;
        if (step > 0 && dt >= 0) msPerReading = dt / step;
        if (next >= total) {
          post({ type: 'result', id, count: total, items: items.length, result });
          return;
        }
        post({ type: 'partial', id, count: next, total, items: L, result });
        k = next;
      }
    } catch (e) {
      doneSeed = null; done = []; doneEvents = null;
      post({ type: 'error', id, message: errorText(e) });
    }
  };
}
