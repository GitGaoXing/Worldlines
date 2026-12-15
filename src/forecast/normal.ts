// normal.ts — 标准正态分布函数 Φ（推演模式共用：forecast/sync.ts 的读数分位、forecast/events.ts 的“截至某日未发生”）。
// 纯函数，没有 DOM、Date.now()、Math.random()。2026-12 从 sync.ts 挪到这里（事件似然也要用，免得 sync.ts 与 events.ts 互相引用）；
// sync.ts 照旧导出 normCdf。

/** |z| 超过它时 Φ(z) 在双精度下已是 0 或 1。 */
const Z_LIMIT = 37;

/**
 * 标准正态分布函数 Φ（West 2005,《Better approximations to cumulative normal functions》里 Hart 1968 的双精度算法，相对误差约 1e-15）。
 * 与 forecast/signalPanel.ts 的私有实现、sim/replication.ts 的 normCdf 是同一算法：那两份一份不导出、一份属于游戏层，这里另抄一份。
 * 下面的系数是这个算法本身的常数。
 */
export function normCdf(x: number): number {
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
