// rng.ts — 带种子的伪随机数发生器与抽样工具。
// 算术与 prototype/world_v1.mjs（与 v0 相同）的 mulberry32 / gauss / logn / norm / clamp 逐位相同：
// 同一个种子给出同一串数。生成器的内部状态是一个 32 位整数，可以随时读出、写回（存档用）。

/** 标准正态的 95% 分位数：先验一律写成 90% 区间（5%–95%），半宽 = 1.645 σ。 */
export const Z95 = 1.645;

/** 可存档的随机数发生器：`state` 是 mulberry32 的 32 位内部状态，`next()` 返回 [0, 1) 的均匀数。 */
export interface Rng {
  /** mulberry32 内部状态（有符号 32 位整数）。写回同一个值即可从同一位置继续。 */
  state: number;
  next(): number;
}

/** mulberry32 的一步：输入当前状态，返回新状态（有符号 32 位）。与原型 `a |= 0; a = (a + 0x6d2b79f5) | 0` 相同。 */
function advance(a: number): number {
  return ((a | 0) + 0x6d2b79f5) | 0;
}

/** 由新状态算出输出，与原型完全相同。 */
function output(a: number): number {
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** 新建发生器。`seed` 与原型 `mulberry32(seed)` 的参数相同。 */
export function createRng(seed: number): Rng {
  const rng: Rng = {
    state: seed | 0,
    next(): number {
      const a = advance(rng.state);
      rng.state = a;
      return output(a);
    },
  };
  return rng;
}

/** 从存档的状态恢复发生器（等价于 createRng 后把 state 写回）。 */
export function restoreRng(state: number): Rng {
  return createRng(state);
}

/** 与原型同名函数等价的闭包形式：返回 () => [0, 1)。 */
export function mulberry32(seed: number): () => number {
  const r = createRng(seed);
  return () => r.next();
}

/** Box–Muller 标准正态，与原型相同（u、v 为 0 时重抽）。 */
export function gauss(rng: Rng): number {
  let u = 0, v = 0;
  while (u === 0) u = rng.next();
  while (v === 0) v = rng.next();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 对数正态：中位数 med，90% 区间 [lo, hi]。与原型 `logn` 相同。 */
export function logn(rng: Rng, med: number, lo: number, hi: number): number {
  return med * Math.exp((Math.log(hi / lo) / (2 * Z95)) * gauss(rng));
}

/** 正态：均值 mean，90% 区间 [lo, hi]。与原型 `norm` 相同。 */
export function norm(rng: Rng, mean: number, lo: number, hi: number): number {
  return mean + ((hi - lo) / (2 * Z95)) * gauss(rng);
}

export function clamp(x: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, x));
}
