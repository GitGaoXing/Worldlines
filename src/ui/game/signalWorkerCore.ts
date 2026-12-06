// signalWorkerCore.ts — 信号面板 Web Worker 的核心：消息协议、读数指纹、分段计算。与运行环境无关（Node 里可测）。
//
// 后验 forecast/signalPanel.signalPosterior(种子, 读数) 很慢（每季度 1–20 秒，从头算 20–40 秒），所以放进 Worker：
// - Worker 入口（signalWorker.ts）把真的 signalPosterior 注入进来；主线程只通过 signalClient.ts 和它说话，主包里不含推断代码。
// - 一条请求 = (种子, 全部读数)。signalPanel 模块里有增量缓存：旧读数是新读数的前缀时只处理新增的几组。这里记下本 Worker
//   上一次算到哪儿；要补的读数多（读档后从头算）时分段算，每段之后发一份部分结果（这一段前缀上的精确后验）和进度，
//   段长按实测耗时自适应（目标 SIGNAL_CHUNK_TARGET_MS）。分段的结果与一次算完逐位相同（signalPanel 的增量缓存保证）。
// - Worker 里的计算是同步的，算的时候收不到新消息：取消由主线程负责（terminate 再新开一个），见 signalClient.ts。
// - 出错时回一条 error，并清掉“算到哪儿”的记录（下次从头算）。

import type { SignalPanelResult } from '../../forecast/signalPanel';
import { SIGNAL_KINDS, type SignalReading } from '../../sim/signals';

/** 主线程 → Worker：算这一组读数的后验。 */
export interface SignalPosteriorRequest {
  type: 'posterior';
  id: number;
  seed: number;
  readings: SignalReading[];
}
export type SignalToWorker = SignalPosteriorRequest;

/** Worker → 主线程。count 是结果覆盖的读数组数（读数的前缀长度）。 */
export type SignalFromWorker =
  | { type: 'partial'; id: number; count: number; total: number; result: SignalPanelResult }
  | { type: 'result'; id: number; count: number; result: SignalPanelResult }
  | { type: 'error'; id: number; message: string };

export type PosteriorFn = (seed: number, readings: readonly SignalReading[]) => SignalPanelResult;

/** 分段计算：还不知道每组读数要算多久时，第一段的组数（尽快给出第一份结果）。界面节奏，不是游戏性常数。 */
export const SIGNAL_FIRST_CHUNK = 2;
/** 每段的目标耗时，毫秒（每段之后发一次部分结果和进度）。 */
export const SIGNAL_CHUNK_TARGET_MS = 4000;
/** 每段最多几组读数。 */
export const SIGNAL_CHUNK_MAX = 16;

/** b 是否以 a 为前缀（逐位比较，与 signalPanel 的增量缓存同一口径）。 */
export function isReadingPrefix(a: readonly SignalReading[], b: readonly SignalReading[]): boolean {
  if (a.length > b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    if (x.day !== y.day || !Object.is(x.t, y.t)) return false;
    for (const k of SIGNAL_KINDS) if (!Object.is(x.values[k], y.values[k]) || !Object.is(x.logSd[k], y.logSd[k])) return false;
  }
  return true;
}

// ---- 读数指纹：两路 32 位 FNV-1a，逐个吃 float64 的两半（缓存键用；种子和组数也写进键里）
const FNV_OFFSET_A = 0x811c9dc5;
const FNV_OFFSET_B = 0x01000193 ^ 0x5bd1e995;
const FNV_PRIME = 0x01000193;

/**
 * 每个前缀的缓存键：keys[c] 对应前 c 组读数（c = 0 … n）。指纹是累积的，所以“c 组以内相同”⇔ keys[c] 相同（碰撞概率可忽略）。
 * 键形如 `种子:组数:指纹`。
 */
export function readingPrefixKeys(seed: number, readings: readonly SignalReading[]): string[] {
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
  const keys = [key(0)];
  for (let i = 0; i < readings.length; i++) {
    const r = readings[i];
    mix(r.day); mix(r.t);
    for (const k of SIGNAL_KINDS) { mix(r.values[k]); mix(r.logSd[k]); }
    keys.push(key(i + 1));
  }
  return keys;
}

/** 全部读数的缓存键（= readingPrefixKeys 的最后一个）。 */
export function readingsKey(seed: number, readings: readonly SignalReading[]): string {
  const keys = readingPrefixKeys(seed, readings);
  return keys[keys.length - 1];
}

function errorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return typeof e === 'string' && e ? e : '未知错误';
}

/**
 * Worker 的消息处理函数。post 发回主线程；compute 是后验函数（Worker 里是 signalPosterior）；now 是毫秒时钟（只用来定段长）。
 */
export function createSignalWorkerCore(post: (msg: SignalFromWorker) => void, compute: PosteriorFn, now: () => number): (msg: SignalToWorker) => void {
  // 本 Worker 里 signalPanel 的增量缓存现在停在哪组读数上（种子 + 读数）；出错或换种子时作废
  let doneSeed: number | null = null;
  let done: readonly SignalReading[] = [];
  // 每组读数的耗时估计，毫秒（上一次实测）
  let msPerReading: number | null = null;

  return (msg) => {
    if (!msg || msg.type !== 'posterior') return;
    const { id, seed, readings } = msg;
    try {
      const total = readings.length;
      let k = doneSeed === seed && isReadingPrefix(done, readings) ? done.length : 0;
      for (;;) {
        const remaining = total - k;
        let step = remaining;
        if (remaining > 0) {
          const chunk = msPerReading === null ? SIGNAL_FIRST_CHUNK
            : Math.max(1, Math.min(SIGNAL_CHUNK_MAX, Math.floor(SIGNAL_CHUNK_TARGET_MS / Math.max(msPerReading, 1))));
          step = Math.min(remaining, chunk);
        }
        const next = k + step;
        const part = next === total ? readings : readings.slice(0, next);
        const t0 = now();
        const result = compute(seed, part);
        const dt = now() - t0;
        doneSeed = seed; done = part;
        if (step > 0 && dt >= 0) msPerReading = dt / step;
        if (next >= total) {
          post({ type: 'result', id, count: total, result });
          return;
        }
        post({ type: 'partial', id, count: next, total, result });
        k = next;
      }
    } catch (e) {
      doneSeed = null; done = [];
      post({ type: 'error', id, message: errorText(e) });
    }
  };
}
