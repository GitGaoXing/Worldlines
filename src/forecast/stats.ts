// stats.ts — 加权统计：分位数、秩相关、有效样本量。纯函数，没有随机数。
//
// 加权分位数的定义（权重全相等时退化为原型 pct 用的线性插值，即 R 的 type 7）：
//   去掉权重为 0 或值为 NaN 的点，按值升序排（相同值按下标先后），记 C_k 为排在第 k 个之前的权重和，W 为总权重，
//   第 k 个点的位置 p_k = C_k / (W − w_k)。p 从 0 单调升到 1。分位数 q 落在 p_k ≤ q ≤ p_{k+1} 之间时线性插值。
//   等权时 p_k = k/(n−1)，与 type 7 相同。
//   值可以是 +∞（“到终点还没发生”）：插值的上端是 +∞ 时结果是 +∞。
//
// 加权秩相关：秩取“中点质量秩”r_i = C_i + w_i/2（相同值按下标先后排，与原型 spearman 一致），
//   再算加权 Pearson 相关。等权时秩是 k + 1/2，与原型的 k 只差常数，结果逐位相同。

/** 排序用的比较：先比值（+∞ 也能比），相同再比下标，保证稳定。 */
function makeCmp(v: ArrayLike<number>): (a: number, b: number) => number {
  return (a, b) => {
    const x = v[a], y = v[b];
    return x < y ? -1 : x > y ? 1 : a - b;
  };
}

/** 复用的暂存区，避免在热循环里反复分配。单线程使用。 */
let idxScratch = new Uint32Array(0);
function scratchIdx(n: number): Uint32Array {
  if (idxScratch.length < n) idxScratch = new Uint32Array(Math.max(n, idxScratch.length * 2));
  return idxScratch;
}

/**
 * 加权分位数。values 与 weights 等长；weights 省略 = 等权。qs 可以不排序。
 * 没有有效点时各分位数为 NaN。
 */
export function weightedQuantiles(values: ArrayLike<number>, weights: ArrayLike<number> | null | undefined, qs: readonly number[]): number[] {
  const n = values.length;
  const idxAll = scratchIdx(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v !== v) continue;                              // NaN 不参与
    if (weights && !(weights[i] > 0)) continue;
    idxAll[m++] = i;
  }
  const out = new Array<number>(qs.length).fill(NaN);
  if (m === 0) return out;
  const idx = idxAll.subarray(0, m);
  idx.sort(makeCmp(values));
  if (m === 1) return out.fill(values[idx[0]]);
  let W = 0;
  if (weights) for (let k = 0; k < m; k++) W += weights[idx[k]];
  else W = m;
  // 按 q 从小到大处理，一次扫描。
  const order = qs.map((_, i) => i).sort((a, b) => qs[a] - qs[b]);
  let k = 0, C = 0;                                     // C = 第 k 个之前的权重和
  const wAt = (j: number): number => (weights ? weights[idx[j]] : 1);
  let pk = 0;                                           // p_0 = 0
  for (const oi of order) {
    const q = qs[oi];
    if (!(q >= 0 && q <= 1)) { out[oi] = NaN; continue; }
    // 前进到最后一个 p_k ≤ q 的 k
    while (k < m - 1) {
      const Cn = C + wAt(k);
      const pn = Cn / (W - wAt(k + 1));
      if (pn <= q) { C = Cn; k++; pk = pn; } else break;
    }
    const x0 = values[idx[k]];
    if (k === m - 1 || pk === q) { out[oi] = x0; continue; }
    const Cn = C + wAt(k);
    const pn = Cn / (W - wAt(k + 1));
    const x1 = values[idx[k + 1]];
    const frac = (q - pk) / (pn - pk);
    if (x1 === x0) out[oi] = x0;
    else if (x1 === Infinity) out[oi] = Infinity;
    else out[oi] = x0 + (x1 - x0) * frac;
  }
  return out;
}

/** 单个加权分位数。 */
export function weightedQuantile(values: ArrayLike<number>, weights: ArrayLike<number> | null | undefined, q: number): number {
  return weightedQuantiles(values, weights, [q])[0];
}

/** 加权比例：Σ w·[pred] / Σ w（只计权重 > 0 的点）。没有点时为 NaN。 */
export function weightedShare(n: number, weights: ArrayLike<number> | null | undefined, pred: (i: number) => boolean): number {
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const w = weights ? weights[i] : 1;
    if (!(w > 0)) continue;
    den += w;
    if (pred(i)) num += w;
  }
  return den > 0 ? num / den : NaN;
}

/** 加权均值（跳过 NaN）。 */
export function weightedMean(values: ArrayLike<number>, weights: ArrayLike<number> | null | undefined): number {
  let s = 0, W = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const w = weights ? weights[i] : 1;
    if (v !== v || !(w > 0)) continue;
    s += w * v; W += w;
  }
  return W > 0 ? s / W : NaN;
}

/**
 * 加权 Spearman 秩相关（中点质量秩 + 加权 Pearson）。x、y 里的 +∞ 参与排序（排在最后）；NaN 和权重 0 的点不参与。
 * 等权时与 montecarlo.spearman 逐位相同。
 */
export function weightedSpearman(x: ArrayLike<number>, y: ArrayLike<number>, weights: ArrayLike<number> | null | undefined): number {
  const n = x.length;
  const keep: number[] = [];
  for (let i = 0; i < n; i++) {
    if (x[i] !== x[i] || y[i] !== y[i]) continue;
    if (weights && !(weights[i] > 0)) continue;
    keep.push(i);
  }
  const m = keep.length;
  if (m < 2) return NaN;
  const w = new Float64Array(m);
  const xv = new Float64Array(m), yv = new Float64Array(m);
  for (let k = 0; k < m; k++) { const i = keep[k]; w[k] = weights ? weights[i] : 1; xv[k] = x[i]; yv[k] = y[i]; }
  const rx = midMassRanks(xv, w), ry = midMassRanks(yv, w);
  let W = 0, mx = 0, my = 0;
  for (let k = 0; k < m; k++) { W += w[k]; mx += w[k] * rx[k]; my += w[k] * ry[k]; }
  mx /= W; my /= W;
  let sxy = 0, sxx = 0, syy = 0;
  for (let k = 0; k < m; k++) {
    const dx = rx[k] - mx, dy = ry[k] - my;
    sxy += w[k] * dx * dy; sxx += w[k] * dx * dx; syy += w[k] * dy * dy;
  }
  return sxy / Math.sqrt(sxx * syy);
}

function midMassRanks(v: Float64Array, w: Float64Array): Float64Array {
  const m = v.length;
  const idx = new Uint32Array(m);
  for (let i = 0; i < m; i++) idx[i] = i;
  idx.sort(makeCmp(v));
  const r = new Float64Array(m);
  let C = 0;
  for (let k = 0; k < m; k++) { const i = idx[k]; r[i] = C + w[i] / 2; C += w[i]; }
  return r;
}

/** 有效样本量 (Σw)² / Σw²。全 0 时为 0。 */
export function effectiveSampleSize(weights: ArrayLike<number>): number {
  let s = 0, s2 = 0;
  for (let i = 0; i < weights.length; i++) { const w = weights[i]; if (w > 0) { s += w; s2 += w * w; } }
  return s2 > 0 ? (s * s) / s2 : 0;
}
