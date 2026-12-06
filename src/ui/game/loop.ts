// loop.ts — 墙钟驱动：每个动画帧把流逝的现实毫秒交给仓库的 advanceByRealMs。
// 墙钟（performance.now、requestAnimationFrame）只在这里出现；仓库与模拟层不读墙钟。
//
// 页面在后台时浏览器不调 requestAnimationFrame，时间自然停住；回到前台的第一帧把间隔截到 MAX_FRAME_MS，
// 不会一次补跑几个月（离线推进是 M3 的事，走 tick.advance）。

import type { GameStore } from './store';

/** 一帧最多计入的现实毫秒（切回前台、调试断点之后不会跳一大段）。 */
export const MAX_FRAME_MS = 250;

/** 启动循环；返回停止函数。 */
export function startLoop(store: GameStore): () => void {
  let raf = 0;
  let last = performance.now();
  let running = true;

  const frame = (now: number): void => {
    if (!running) return;
    const dt = Math.min(MAX_FRAME_MS, Math.max(0, now - last));
    last = now;
    if (store.speed !== 0 && !store.isBlocked()) store.advanceByRealMs(dt);
    raf = requestAnimationFrame(frame);
  };

  const onVisibility = (): void => {
    // 回到前台时重新计时，后台那段不算
    if (document.visibilityState === 'visible') last = performance.now();
  };

  document.addEventListener('visibilitychange', onVisibility);
  raf = requestAnimationFrame(frame);
  return () => {
    running = false;
    cancelAnimationFrame(raf);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
