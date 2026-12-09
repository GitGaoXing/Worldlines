// earlyAr.ts — 测试用：把游戏的世界线钉回 v1.3.1 下的同一条（AR 门槛按旧式 log10(H_AR/H0)/κ）。
// v1.4 起 AR 门槛由研究自动化斜率 v 定，H_AR 不进任何计算：
// - 以前用 H_AR = 600 h（配合 stall = 1）造“研发自动化很早”的情景，照旧覆盖 H_AR 已经没有效果；
// - 以前按种子挑的情景（“抽样线种子 2 的 ROB 很晚”“种子 1 的研发自动化 2027 年就公开”）在 v1.4 下换了门槛，情景就没了。
// 这里按 v1.3.1 的式子算出同一条世界线原来的 G_AR，再给出与之一致的 v（(logit 0.997 − logit a_R0)/v = 原来未乘撞墙的门槛），
// 并把 G_AR 一起覆盖，所以世界线与 v1.3.1 下的那条逐位相同，测试原意不变。v1.5 起认知四类的部署走 Bass 形，θ 从新子流抽；
// v1.3.1、v1.4 都是 θ = 1（一阶追赶），这里一并覆盖 θ = 1（base 给了 depTheta 就用 base 的），世界线仍逐位相同。注意：
// - 这样的 v 可能远在 v1.4 先验之外（中位 0.95，95 分位 1.47；种子 7 配 H_AR = 600 h 时 v 约 3.7）；
// - 游戏里玩家一侧用的“公开的先验中位门槛”（research.publicResearchParams）是 v1.4 的（参考线 G_AR ≈ 5.22，v1.3.1 是 3.36），
//   钉不回去，所以游戏本身不与 v1.3.1 逐位相同，只有世界线相同（v1.5 起这个中位门槛是 v = 1.2 的，约 4.13）。

import { arThresholdRaw, DEP_THETA_LEGACY, G_THRESHOLD_FLOOR, LOGIT_AR_SHARE, type WorldParams } from '../../src/data/priors';
import { createInitialState, type WorldLineMode } from '../../src/sim/state';

/** v1.4 之前的测试用来压低 AR 门槛的时间跨度，小时。 */
export const LEGACY_EARLY_H_AR = 600;

/**
 * 在 base 之上加 v、G_AR 两项，使种子 seed 的 line 世界线与 v1.3.1 下 { ...base } 的那条逐位相同（门槛用这条线自己的 H_AR、H0、κ、
 * 撞墙；base 里给了 H_AR 就用 base 的）。base 里其余的键照原样覆盖（寒冬、监管、撞墙……）。θ 取 1（v1.5 之前的部署式子），base 给了就用 base 的。
 */
export function legacyLineOverride(seed: number, base: Partial<WorldParams> = {}, line: WorldLineMode = 'sampled'): Partial<WorldParams> {
  const q = createInitialState(seed, { worldLine: line, paramsOverride: base }).world.params;
  const raw = Math.max(G_THRESHOLD_FLOOR, arThresholdRaw(q, 'horizon'));
  const v = (LOGIT_AR_SHARE - Math.log(q.aR0 / (1 - q.aR0))) / raw;
  return { depTheta: DEP_THETA_LEGACY, ...base, v, G_AR: raw * q.stall };
}

/** 抽样线种子 seed、v1.3.1 下 { ...base, H_AR: hAR } 的那条世界线（以前用 H_AR = 600 h 造“研发自动化很早”）。 */
export function earlyArOverride(seed: number, base: Partial<WorldParams>, hAR: number = LEGACY_EARLY_H_AR): Partial<WorldParams> {
  return legacyLineOverride(seed, { ...base, H_AR: hAR });
}
