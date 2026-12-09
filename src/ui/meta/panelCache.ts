// panelCache.ts — 信号面板的侧缓存 ems.panel.<局>（M5 设计 11.2 方案 c，拍板 Q-6）。
//
// 【为什么在侧缓存】面板在界面层的 Worker 里算，不在 step 里；把它写进 GameState 会让在线局与离线、重放的 JSON 不再相等。
//   侧缓存只是缓存：面板对同一组输入是确定的，丢了可以按同一个面板版本补算；揭晓页缺的点只补“答题那几个时点”。
// 【内容】每收到一个季度的面板结果写一条紧凑摘要：结果截至哪天（最后一组读数的游戏日）、输入时间线的指纹（signalWorkerCore 的
//   前缀键：读档回到更早的检查点、走出另一条时间线时，揭晓页只认与最终时间线指纹相同的条目）、三个里程碑的 80% 区间；
//   最近 PANEL_CACHE_PARAM_ROWS 条另带全部隐藏参数的区间（揭晓页参数表用最后一条）。年终题开题时面板答题者的概率与数据截止日
//   记在 answers[题 id]；揭晓页算出的先验答题者概率记在 prior[题 id]（下次打开揭晓页不用再推演）。
// 【版本】键里带 MODEL_VERSION、面板算法版本与先验表、面板常数的指纹（panelCacheVersion）；不匹配就整份作废。
// 【保留】最近 PANEL_CACHE_KEEP_RUNS 局（索引键 ems.panel.index，按最近写入排序）。
// 不碰 GameState；墙钟不用（写入顺序靠索引）。localStorage 写不进去（满了、隐私模式）时静默放弃：缓存丢了只是揭晓时要补算。

import type { ParamInterval, SignalPanelResult } from '../../forecast/signalPanel';
import * as balance from '../../data/balance';
import { MODEL_VERSION, PRIORS } from '../../data/priors';
import type { PanelMilestoneBand, PanelParamInterval } from '../../sim/meta';
import type { KeyValueStorage } from '../../save/storage';
import { PANEL_TRACKED_MILESTONES } from './panelFreeze';

export const PANEL_CACHE_PREFIX = 'ems.panel.';
export const PANEL_CACHE_INDEX_KEY = 'ems.panel.index';
/** 保留最近几局的侧缓存（设计 11.2）。 */
export const PANEL_CACHE_KEEP_RUNS = 3;
/**
 * 面板算法版本：forecast/signalPanel.ts 的推断改了（不只是常数）就升这个字符串，旧缓存作废。
 * v1.5：θ（认知四类部署的 Bass 参数）进潜变量与面板显示，封顶对数正态的先验密度（paramLogPrior）。
 */
export const PANEL_ALGO_VERSION = 'M5-LKF-v1.5';
/** 每局最多记几条季度摘要（读档回滚会留下废弃时间线上的条目；超了丢最早的）。界面缓存的护栏，不是游戏性常数。 */
export const PANEL_CACHE_QUARTERS_MAX = 2 * balance.SIGNAL_LOG_CAP;
/** 最近几条摘要带全部隐藏参数的区间（揭晓页只用最后一条；多留几条给读档回滚之后的时间线）。 */
export const PANEL_CACHE_PARAM_ROWS = 8;
/** 存储时里程碑年份保留的小数位（0.001 年约 0.4 天）、参数保留的有效数字（只是显示用的摘要）。 */
const YEAR_DECIMALS = 3;
const PARAM_SIG = 5;

/** 区间 [下沿, 中位, 上沿]；推算到面板终点还没发生的里程碑记 null（JSON 存不了 ∞）。 */
export type Triple = [number | null, number | null, number | null];

export interface PanelQuarterEntry {
  /** 结果截至哪天（最后一组读数的游戏日；一组读数都没用时为 −1）。 */
  d: number;
  /** 用了几组读数。 */
  n: number;
  /** 输入时间线的前缀键（signalWorkerCore.readingPrefixKeys）。 */
  k: string;
  /** PANEL_TRACKED_MILESTONES 的区间（小数年）。 */
  ms: Record<string, Triple>;
  /** 隐藏参数的区间（只在最近几条里有）。 */
  params?: Record<string, Triple>;
  /** 情景开关起作用的概率（只在最近几条里有）。 */
  sw?: Record<string, number | null>;
}

export interface PanelAnswerEntry {
  p: number | null;
  /** 面板数据截止日（最后一组读数的游戏日；先验为 −1）。 */
  asOfDay: number;
  /** 输入时间线的前缀键。 */
  k: string;
  /** 题目的几项，揭晓时核对（读档回滚之后同一个 id 可能是另一道题）。 */
  key: string;
  askedDay: number;
  deadlineT: number;
  /** 揭晓时补算的（不是开题当时算的）。 */
  late?: boolean;
}

export interface PriorAnswerEntry { p: number | null; key: string; askedDay: number; deadlineT: number; tag: string }

export interface PanelCacheData {
  v: string;
  runKey: string;
  seed: number;
  quarters: PanelQuarterEntry[];
  answers: Record<string, PanelAnswerEntry>;
  prior: Record<string, PriorAnswerEntry>;
}

function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

let versionMemo: string | null = null;
/**
 * 侧缓存的版本：MODEL_VERSION、面板算法版本、先验表与面板常数（balance 里 SIGNAL_PANEL_* 的全部；M5 LKF 起加上进了似然的
 * 季度市场快照冲击 MARKET_SHOCK_* 与取快照的间隔）的指纹。
 */
export function panelCacheVersion(): string {
  if (versionMemo !== null) return versionMemo;
  const consts = Object.entries(balance)
    .filter(([k]) => k.startsWith('SIGNAL_PANEL_') || k.startsWith('MARKET_SHOCK_') || k === 'MARKET_SNAPSHOT_INTERVAL_DAYS')
    .sort(([a], [b]) => (a < b ? -1 : 1));
  versionMemo = `${MODEL_VERSION}|${PANEL_ALGO_VERSION}|${fnv(JSON.stringify([PRIORS, consts]))}`;
  return versionMemo;
}

function roundYear(x: number): number | null {
  if (!Number.isFinite(x)) return null;
  const f = 10 ** YEAR_DECIMALS;
  return Math.round(x * f) / f;
}

function roundSig(x: number): number | null {
  if (!Number.isFinite(x)) return null;
  return Number(x.toPrecision(PARAM_SIG));
}

/** 面板结果 → 紧凑摘要的里程碑与参数两部分。 */
export function summarizePanelResult(r: SignalPanelResult): { ms: Record<string, Triple>; params: Record<string, Triple>; sw: Record<string, number | null> } {
  const ms: Record<string, Triple> = {}, params: Record<string, Triple> = {}, sw: Record<string, number | null> = {};
  for (const iv of r.intervals as readonly ParamInterval[]) {
    if (iv.kind === 'milestone') {
      if ((PANEL_TRACKED_MILESTONES as readonly string[]).includes(iv.key)) ms[iv.key] = [roundYear(iv.lo), roundYear(iv.mid), roundYear(iv.hi)];
    } else if (iv.kind === 'switch') {
      sw[iv.key] = roundSig(iv.mid);
    } else {
      params[iv.key] = [roundSig(iv.lo), roundSig(iv.mid), roundSig(iv.hi)];
    }
  }
  return { ms, params, sw };
}

const nullToInf = (x: number | null): number => (x === null ? Infinity : x);

function isData(x: unknown, runKey: string): x is PanelCacheData {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Partial<PanelCacheData>;
  return o.v === panelCacheVersion() && o.runKey === runKey && typeof o.seed === 'number' && Array.isArray(o.quarters)
    && typeof o.answers === 'object' && o.answers !== null && typeof o.prior === 'object' && o.prior !== null;
}

export interface PanelCache {
  /** 读一局的侧缓存；没有、坏了或版本不对返回 null。 */
  read(runKey: string): PanelCacheData | null;
  /** 写一份面板结果（每个季度、每份部分结果都写；同一天的替换）。 */
  writeResult(runKey: string, seed: number, entry: { asOfDay: number | null; count: number; key: string; result: SignalPanelResult }): void;
  /** 写面板答题者的概率（同一题已有“开题当时算的”就不再覆盖）。 */
  writeAnswer(runKey: string, seed: number, qid: string, entry: PanelAnswerEntry): void;
  writePrior(runKey: string, seed: number, entries: Record<string, PriorAnswerEntry>): void;
  /** 删掉一局的侧缓存。 */
  clear(runKey: string): void;
  /** 现在留着侧缓存的局（最近写入的在后）。 */
  runs(): string[];
}

export function createPanelCache(storage: KeyValueStorage | null): PanelCache {
  const keyOf = (runKey: string): string => PANEL_CACHE_PREFIX + runKey;

  const readIndex = (): string[] => {
    if (!storage) return [];
    try {
      const x = JSON.parse(storage.getItem(PANEL_CACHE_INDEX_KEY) ?? '[]') as unknown;
      return Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [];
    } catch { return []; }
  };

  const read = (runKey: string): PanelCacheData | null => {
    if (!storage) return null;
    try {
      const text = storage.getItem(keyOf(runKey));
      if (text === null) return null;
      const x = JSON.parse(text) as unknown;
      return isData(x, runKey) ? x : null;
    } catch { return null; }
  };

  /** 读出（没有就新建）、改、写回，并把这一局挪到索引末尾；超出保留局数的删掉。 */
  const mutate = (runKey: string, seed: number, fn: (d: PanelCacheData) => void): void => {
    if (!storage) return;
    const cur = read(runKey);
    const d: PanelCacheData = cur !== null && cur.seed === seed ? cur : { v: panelCacheVersion(), runKey, seed, quarters: [], answers: {}, prior: {} };
    fn(d);
    try {
      storage.setItem(keyOf(runKey), JSON.stringify(d));
      const idx = readIndex().filter((r) => r !== runKey);
      idx.push(runKey);
      while (idx.length > PANEL_CACHE_KEEP_RUNS) {
        const old = idx.shift();
        if (old !== undefined) storage.removeItem(keyOf(old));
      }
      storage.setItem(PANEL_CACHE_INDEX_KEY, JSON.stringify(idx));
    } catch {
      // 写不进去（空间满了、隐私模式）：放弃这一次，揭晓时补算
    }
  };

  return {
    read,
    writeResult(runKey, seed, { asOfDay, count, key, result }) {
      const sum = summarizePanelResult(result);
      const d = asOfDay ?? -1;
      mutate(runKey, seed, (data) => {
        const qs = data.quarters.filter((q) => !(q.k === key));
        qs.push({ d, n: count, k: key, ms: sum.ms, params: sum.params, sw: sum.sw });
        qs.sort((a, b) => a.d - b.d || a.n - b.n);
        while (qs.length > PANEL_CACHE_QUARTERS_MAX) qs.shift();
        // 只有最近几条留参数区间（按截至日排序后的最后几条）
        for (let i = 0; i < qs.length - PANEL_CACHE_PARAM_ROWS; i++) { delete qs[i].params; delete qs[i].sw; }
        data.quarters = qs;
      });
    },
    writeAnswer(runKey, seed, qid, entry) {
      mutate(runKey, seed, (data) => {
        const old = data.answers[qid];
        if (old !== undefined && !old.late && old.key === entry.key && old.askedDay === entry.askedDay && entry.late) return;
        data.answers[qid] = entry;
      });
    },
    writePrior(runKey, seed, entries) {
      mutate(runKey, seed, (data) => { Object.assign(data.prior, entries); });
    },
    clear(runKey) {
      if (!storage) return;
      try {
        storage.removeItem(keyOf(runKey));
        storage.setItem(PANEL_CACHE_INDEX_KEY, JSON.stringify(readIndex().filter((r) => r !== runKey)));
      } catch { /* 同上 */ }
    },
    runs: readIndex,
  };
}

// ---------------------------------------------------------------------------
// 揭晓页读侧缓存（只认与最终时间线指纹相同的条目）
// ---------------------------------------------------------------------------

/** 最终时间线上有效的季度摘要（指纹在 validKeys 里），按截至日排序。没有缓存返回 []。 */
export function validQuarters(data: PanelCacheData | null, validKeys: ReadonlySet<string>): PanelQuarterEntry[] {
  if (data === null) return [];
  return data.quarters.filter((q) => validKeys.has(q.k)).sort((a, b) => a.d - b.d || a.n - b.n);
}

/** 参数表的面板一栏：最后一条带参数区间的有效摘要（中位与 80% 区间；情景开关是起作用的概率）。 */
export function panelParamsForReveal(quarters: readonly PanelQuarterEntry[]): {
  asOfDay: number; params: Record<string, PanelParamInterval>; switches: Record<string, number>;
} | null {
  for (let i = quarters.length - 1; i >= 0; i--) {
    const p = quarters[i].params;
    if (p === undefined) continue;
    const out: Record<string, PanelParamInterval> = {};
    for (const [k, [lo, mid, hi]] of Object.entries(p)) {
      if (lo === null || mid === null || hi === null) continue;
      out[k] = { median: mid, lo80: lo, hi80: hi };
    }
    const switches: Record<string, number> = {};
    for (const [k, v] of Object.entries(quarters[i].sw ?? {})) if (v !== null) switches[k] = v;
    return { asOfDay: quarters[i].d, params: out, switches };
  }
  return null;
}

/** 时间线的面板带：每条有效摘要、每个里程碑一个点（t = 截至日的小数年；还没发生到面板终点的记 +∞）。 */
export function panelBandsForReveal(quarters: readonly PanelQuarterEntry[], dayToYear: (day: number) => number): PanelMilestoneBand[] {
  const out: PanelMilestoneBand[] = [];
  for (const q of quarters) {
    if (q.d < 0) continue;   // 先验（一组读数都没用）不画
    const t = dayToYear(q.d);
    for (const [key, [lo, mid, hi]] of Object.entries(q.ms)) {
      out.push({ key, t, lo80: nullToInf(lo), median: nullToInf(mid), hi80: nullToInf(hi) });
    }
  }
  return out;
}

/** 浏览器里的侧缓存（localStorage 不可用时返回一个什么都不存的）。 */
let shared: PanelCache | null = null;
export function browserPanelCache(): PanelCache {
  if (shared === null) {
    let st: KeyValueStorage | null = null;
    try { st = typeof localStorage !== 'undefined' ? localStorage : null; } catch { st = null; }
    shared = createPanelCache(st);
  }
  return shared;
}
