// derived.ts — 跨切片的纯派生量（不写状态、不分配内存）。选择器、历史缓冲、瓶颈分析、策略共用。

import { kardashev } from './physics';
import { totalCash } from './economy';
import type { GameState } from './state';

/**
 * 玩家掌控的总功率，W：地面接通的供电 + 在轨计算卫星的太阳翼发电 + SPS 的太阳阵发电 + 月面电源（M4-L；后两项阶段三之前为 0，
 * 加 0 不改变结果）。卡尔达舍夫指数用它。SPS 送到地面抵电费的部分不改 ground.metrics.powerW（那是接通的供电容量），不重复计。
 */
export function playerPowerW(s: GameState): number {
  return s.ground.metrics.powerW + s.orbital.metrics.powerW + s.orbital.sps.metrics.generationW + s.lunar.base.powerW;
}

/** 玩家的卡尔达舍夫指数（Sagan 公式）。功率为 0 时返回 0。 */
export function playerKardashev(s: GameState): number {
  const p = playerPowerW(s);
  return p > 0 ? kardashev(p) : 0;
}

/** 玩家总算力，FLOP/s（地面 + 在轨）。 */
export function playerComputeFlops(s: GameState): number {
  return s.ground.metrics.flops + s.orbital.metrics.flops;
}

/** 玩家总有效功率，W（地面 + 在轨的 min(供电/发电, 散热, 芯片)）。 */
export function playerComputeW(s: GameState): number {
  return s.ground.metrics.effectiveW + s.orbital.metrics.effectiveW;
}

export { totalCash };
