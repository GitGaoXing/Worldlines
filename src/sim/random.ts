// random.ts — 存在 GameState 里的命名随机数流。
//
// 每条流是一个 mulberry32 的 32 位状态（rng.ts），存成普通数，随存档走。不同用途用不同的流，
// 这样以后加一个功能、多抽几个数，不会让别的系统的随机数序列错位。
// 每条流的种子 = hash(主种子, 流名)，所以新增一条流不影响已有流的种子。
// 热循环里不分配内存：所有抽样共用一个模块级发生器，抽之前把流的状态写进去，抽完写回。

import { createRng, gauss, logn } from './rng';

/**
 * 随机数流的名字。新增流只能往后加（顺序无关，种子由名字决定）。
 * 玩家的选择会触发的抽样各用一条流（merger 审查期、release 模型发布抖动、lease 租约涨价判定、grokBonus 加训奖励、
 * eta 项目工期区间的隐藏种子），这样一个选择不会让别的系统的随机序列错位。
 * M3：signals（季度读数的噪声；M2 起就有、从未被抽过）、events（M3 的经营与世界线事件；同上）、tech（科技树，地基新增）、
 * oversight（对齐事故，地基新增）。'market' 从未被抽过（加训奖励用的是 grokBonus）；存档里有这个键，所以先留着。
 * M4 新增：orbit（壳层碰撞级联、太阳风暴）、optimus（Optimus 召回）都在用（阶段二起）；lunar（月面事件）至今没人抽（预留）。
 * M4-M（第 6 版存档）：marketShock（季度市场快照的持续性冲击，markets.ts；每季度抽固定个数，与玩家的选择无关）。
 * M5 地基（第 7 版存档）：replication（深空自复制每轮用时的随机波动，replication.ts；每开一轮恰好抽一个高斯，阶段四以前没人抽）。
 * M5 P5（第 7 版存档，同一版迁移补）：signalsFpw（季度读数“前沿芯片每瓦算力”的噪声，signals.ts；每组读数恰好抽一个高斯。
 *   与 'signals' 分开，所以已有各信号的读数逐位不变）。
 */
export const STREAM_IDS = [
  'world', 'projects', 'launch', 'grid', 'signals', 'events', 'market', 'merger', 'release', 'lease', 'grokBonus', 'eta', 'tech', 'oversight',
  'orbit', 'optimus', 'lunar', 'marketShock', 'replication', 'signalsFpw',
] as const;
export type StreamId = (typeof STREAM_IDS)[number];
/** 各流的当前状态（有符号 32 位整数）。 */
export type RngStreams = Record<StreamId, number>;

/** FNV-1a 加 murmur3 终结混合：由主种子和流名得到 32 位种子。 */
export function deriveStreamSeed(seed: number, id: string): number {
  let h = (0x811c9dc5 ^ (seed | 0)) | 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h | 0;
}

/**
 * 由一个 32 位种子和整数 k 确定性地得到 [0, 1) 的均匀数（无状态哈希，不分配内存）。
 * 用于“一个隐藏种子派生出一串互相独立的数”，例如项目工期区间第 k 级的位置 u_k。
 */
export function hashUnit(seed: number, k: number): number {
  let h = (seed ^ Math.imul((k | 0) + 1, 0x9e3779b9)) | 0;
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h ^ (seed >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12; h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** 从某条流抽一个 32 位整数种子（例如项目的隐藏 etaSeed）。 */
export function drawSeed(streams: RngStreams, id: StreamId): number {
  return (uniform(streams, id) * 4294967296) | 0;
}

export function createStreams(seed: number): RngStreams {
  const out = {} as RngStreams;
  for (const id of STREAM_IDS) out[id] = deriveStreamSeed(seed, id);
  return out;
}

/** 共用发生器（单线程；每次用之前写入流状态）。 */
const R = createRng(0);

/** [0, 1) 均匀数。 */
export function uniform(streams: RngStreams, id: StreamId): number {
  R.state = streams[id];
  const u = R.next();
  streams[id] = R.state;
  return u;
}

/** 以概率 p 返回 true（总是消耗一个数）。 */
export function chance(streams: RngStreams, id: StreamId, p: number): boolean {
  return uniform(streams, id) < p;
}

/** 标准正态。 */
export function gaussian(streams: RngStreams, id: StreamId): number {
  R.state = streams[id];
  const z = gauss(R);
  streams[id] = R.state;
  return z;
}

/** 对数正态：中位 med，90% 区间 [lo, hi]（与 priors 的约定相同）。 */
export function lognormal90(streams: RngStreams, id: StreamId, med: number, lo: number, hi: number): number {
  R.state = streams[id];
  const x = logn(R, med, lo, hi);
  streams[id] = R.state;
  return x;
}

/** 对数正态：只给 90% 区间，中位取几何中点。 */
export function lognormalRange(streams: RngStreams, id: StreamId, lo: number, hi: number): number {
  return lognormal90(streams, id, Math.sqrt(lo * hi), lo, hi);
}

/** 用某条流建一个临时发生器（初始化时给 sampleParams 用），用完调用 commit 写回。 */
export function borrowRng(streams: RngStreams, id: StreamId): { rng: ReturnType<typeof createRng>; commit: () => void } {
  const rng = createRng(streams[id]);
  return { rng, commit: () => { streams[id] = rng.state; } };
}
