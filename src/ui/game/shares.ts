// shares.ts — 「几项份额之和为 100%」的滑杆联动：拖动一项时，其余各项按原来的比例分剩下的份额，且都不低于下限。
// 纯函数（界面的本地预览用；真正生效的数以 dispatch 后模拟层的校验为准）。

/**
 * 把第 idx 项改成 v，其余按原比例分 1 − v；每项不低于 min。返回新数组（和为 1）。
 * v 先夹到 [min, 1 − min × (n − 1)]。
 */
export function rebalanceShares(values: readonly number[], idx: number, v: number, min = 0): number[] {
  const n = values.length;
  if (n === 0) return [];
  if (n === 1) return [1];
  const lo = min, hi = 1 - min * (n - 1);
  const x = Math.min(hi, Math.max(lo, v));
  const out = values.slice();
  out[idx] = x;
  let rest = 1 - x;
  // 其余各项：先按原比例分，低于下限的钉在下限，剩下的再按比例分给没钉住的，最多 n 轮。
  const free = new Set<number>();
  for (let j = 0; j < n; j++) if (j !== idx) free.add(j);
  for (let round = 0; round < n && free.size > 0; round++) {
    let sum = 0;
    for (const j of free) sum += Math.max(0, values[j]);
    let pinned = false;
    for (const j of free) {
      const share = sum > 0 ? Math.max(0, values[j]) / sum : 1 / free.size;
      out[j] = rest * share;
    }
    for (const j of [...free]) {
      if (out[j] < min) { out[j] = min; rest -= min; free.delete(j); pinned = true; }
    }
    if (!pinned) break;
  }
  // 消掉浮点误差：差额并进最大的一项（不是 idx）。
  const total = out.reduce((a, b) => a + b, 0);
  let big = idx === 0 ? 1 : 0;
  for (let j = 0; j < n; j++) if (j !== idx && out[j] > out[big]) big = j;
  out[big] += 1 - total;
  return out;
}
