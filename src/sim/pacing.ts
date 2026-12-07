// pacing.ts — 阶段流速：游戏日 / 现实分钟（PLAN「时间与决策」；M4 设计第 7.2 节）。纯函数，没有 DOM、没有时钟。
//
// 流速 = 基础流速 BASE_DAYS_PER_MINUTE（1 个月/分钟）× 玩家倍速 × 阶段倍数 PHASE_SPEED_FACTOR[阶段 − 1]，常数都在 balance.ts。
// 乘法顺序与界面 store 现在的写法相同（基础 × 倍速 × 阶段倍数），换成这里的函数结果逐位不变；阶段一、倍速 1 时恰好等于
// BASE_DAYS_PER_MINUTE（x × 1 精确）。
//
// 【调用点】界面的游戏循环（src/ui/game/store.ts）、离线推进（src/save/offline.ts，调度方 R-12：按离线开始时所在阶段的流速换算）
// 和 tools/simulate.ts 的 runPhases（用这里的函数折算各阶段的分钟数）。
// 【M5 地基：第三个参数 paceScale】（调度方 Q-1、设计 15.4）阶段四至六再乘按公开后验换算的流速倍数（state.replication.paceScale，
// 1–4，只在一轮复制结束时变）；阶段一至三不乘（恒为 1）。默认 1：不传时与 M4 逐位相同（x × 1 精确）。
// 离线推进（save/offline.ts）、界面 store（daysPerMs）、tools/simulate 都已传。

import { BASE_DAYS_PER_MINUTE, PHASE_SPEED_FACTOR } from '../data/balance';

/** 阶段的流速倍数（阶段一、二为 1）。超出表的阶段取表里最后一个（与界面 store 的取法相同）。 */
export function phaseSpeedFactor(phase: number): number {
  return PHASE_SPEED_FACTOR[phase - 1] ?? PHASE_SPEED_FACTOR[PHASE_SPEED_FACTOR.length - 1];
}

/** 阶段四以后才乘的流速倍数（阶段一至三恒为 1）。 */
function paceFor(phase: number, paceScale: number): number {
  return phase >= 4 ? paceScale : 1;
}

/** 某阶段的流速，游戏日 / 现实分钟；speed 是玩家选的倍速（默认 ×1），paceScale 是阶段四以后的流速倍数（默认 1）。 */
export function daysPerMinute(phase: number, speed = 1, paceScale = 1): number {
  return BASE_DAYS_PER_MINUTE * speed * phaseSpeedFactor(phase) * paceFor(phase, paceScale);
}

/** 某阶段里走 days 个游戏日要多少现实分钟（倍速 ×1）。 */
export function minutesForDays(days: number, phase: number, paceScale = 1): number {
  return days / daysPerMinute(phase, 1, paceScale);
}

/** 某阶段里 minutes 现实分钟走多少游戏日（倍速 ×1）。 */
export function daysForMinutes(minutes: number, phase: number, paceScale = 1): number {
  return minutes * daysPerMinute(phase, 1, paceScale);
}
