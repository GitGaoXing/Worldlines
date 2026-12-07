// brain.ts — 阶段六：套娃脑（M5 设计第 8 节）。M5 地基包 F5 写类型、初值与桩；一波包 C5 实现（文件末尾「深空算力的聚合」一段归地基，见那里）。
//
// 【所有权】切片 state.brain。只有本文件改写它。
// 【C5 要实现的】（设计 8.1–8.4、第 22 节 C5 一行）
//   - receiveLayerProductKg（B5 调）与 stepBrain（tick 槽 6e，swarm 之后）：计算层建造（水星舰队的 split.layers 产品）、层温 / 半径 / 面积
//     （physics.shellRadiusAu、radiatingAreaM2）、吞吐与比特率、第二物质来源（'matterSource'）、metrics 每日重算
//     （metrics.opsW = computeW × BRAIN_OPS_SHARE：分给经营的那份，进 compute 总量）。
//   - 行动 handleBrainAction（setLayerPlan、recycleFleet）；决策 resolveBrainDecision（'layerPlan'、'matterSource'）。
//   - 阶段六门槛读数 brainComputeW、brainChipsWithinLimit（phases.ts 已接好，现在返回“未达到”）。
//   - checkBrainInvariants 里补 C5 自己的条件（物质守恒、芯片温度上限）。
// 【地基的约定】阶段 < 4 时 stepBrain 什么都不做、不抽随机数。plan、layers 最多 BRAIN_LAYERS_MAX 层。initBrain 不读 ctx.params。
// 随机流：不抽。

import { BRAIN_LAYERS_MAX } from '../data/balance';
import { START } from '../data/start2027';
import { techBonus } from './tech';
import type { ActionResult, BrainAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** 一层已建的计算层。 */
export interface BrainLayer {
  /** 设计温度，K（第 1 层最热）。 */
  tempK: number;
  /** 半径，AU（由温度定，physics.shellRadiusAu）。 */
  radiusAu: number;
  areaM2: number;
  massKg: number;
}

/** 第二物质来源。 */
export type MatterSource = 'mars' | 'venus';

export interface BrainMetrics {
  /** 经过计算层的功率，W（阶段六终局门槛读它，≥ FINAL_COMPUTE_W）。 */
  computeW: number;
  /** 利用的功率，W（采集面截获 + 计算层直接吸收的；K 显示用）。 */
  harnessedW: number;
  /** 比特率，bit/s（只进文明报告）。 */
  bitsPerS: number;
  /** 离兰道尔极限的倍数（START × techEffect('landauerEfficiency')）。 */
  landauerEff: number;
  /** 按计算功率算的卡尔达舍夫指数 (log10(computeW) − 6) / 10；computeW 为 0 时记 0。 */
  kCompute: number;
  /** 分给经营的计算功率，W（= computeW × BRAIN_OPS_SHARE，进 compute 总量；见文件末尾）。 */
  opsW: number;
}

export interface BrainState {
  /** 各层的设计温度（第 1 层最热）；没规划为 null。最多 BRAIN_LAYERS_MAX 层。 */
  plan: { tempK: number }[] | null;
  /** 已建的层，最多 BRAIN_LAYERS_MAX 层。 */
  layers: BrainLayer[];
  /** 第二物质来源：哪颗行星、已采质量、开采开始日（没开为 -1）。 */
  second: { source: MatterSource | null; minedKg: number; openDay: number };
  metrics: BrainMetrics;
}

export function initBrain(_ctx?: InitContext): BrainState {
  return {
    plan: null,
    layers: [],
    second: { source: null, minedKg: 0, openDay: -1 },
    metrics: { computeW: 0, harnessedW: 0, bitsPerS: 0, landauerEff: 0, kCompute: 0, opsW: 0 },
  };
}

/** 每日（tick 槽 6e）。地基：桩（阶段 < 4 时什么都不做、不抽随机数；C5 实现见文件头）。 */
export function stepBrain(s: GameState): void {
  if (s.phase.current < 4) return;
  // C5：计算层建造、层温、吞吐、比特率、第二物质来源、metrics。
}

// ============================================================================
// 门槛读数（phases.ts 读）
// ============================================================================

/** 阶段六终局门槛：经过计算层的功率，W（Q-2）。 */
export function brainComputeW(s: Readonly<GameState>): number {
  return s.brain.metrics.computeW;
}

/** 芯片最高工作温度，K = START.engineering.chipMaxTempK（待 R5）+ techBonus('chipTempGainK')（hotChips）。 */
export function chipMaxTempK(s: Readonly<GameState>): number {
  return START.engineering.chipMaxTempK.value + techBonus(s as GameState, 'chipTempGainK');
}

/** 阶段六终局门槛的第二项：已建的计算层里最热的一层（第 1 层）不超过芯片最高温度（没有层时为 false）。 */
export function brainChipsWithinLimit(s: Readonly<GameState>): boolean {
  const ls = s.brain.layers;
  if (ls.length === 0) return false;
  return ls[0].tempK <= chipMaxTempK(s);
}

/**
 * 包与包之间的交接（地基定名，C5 实现）：水星舰队交来的计算层材料，kg（产品产率已乘）。B5 在水星一轮结束、产品按 swarm.split.layers
 * 分出去时调（swarm.ledger.productKg 照样加，I-12 不变）；C5 实现成按 plan 进建造。地基：桩，什么都不做。
 */
export function receiveLayerProductKg(_s: GameState, _kg: number): void {
  // C5
}

/**
 * 包与包之间的交接（调度方定名，C5 实现）：物质来源给水星舰队一轮的倍数 M_matter（≥ 1，越大越慢）。B5 在一轮开始时读它，
 * 传进 CycleInputs.matterMult。地基：桩，恒为 1。
 */
export function matterCycleMult(_s: Readonly<GameState>): number {
  return 1; // C5
}

// ============================================================================
// 行动、决策、不变量
// ============================================================================

/** 套娃脑的行动（地基：桩，一律拒绝、不改状态）。 */
export function handleBrainAction(_s: GameState, a: BrainAction): ActionResult {
  return { ok: false, code: 'unsupported', message: `套娃脑的操作（${a.type}）还没有实现` };
}

/** 'layerPlan'、'matterSource' 的处理（地基：桩，接受任何已有选项、不改状态）。 */
export function resolveBrainDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}

/** 套娃脑的不变量（地基：上限与非负；C5 补物质守恒与温度上限）。成立返回 null。 */
export function checkBrainInvariants(s: Readonly<GameState>): string | null {
  const b = s.brain, m = b.metrics;
  if (b.plan !== null && b.plan.length > BRAIN_LAYERS_MAX) return `计算层规划 ${b.plan.length} 层，超过上限 ${BRAIN_LAYERS_MAX}`;
  if (b.layers.length > BRAIN_LAYERS_MAX) return `计算层 ${b.layers.length} 层，超过上限 ${BRAIN_LAYERS_MAX}`;
  for (const l of b.layers) {
    if (!(l.tempK > 0 && l.radiusAu > 0 && l.areaM2 >= 0 && l.massKg >= 0)) return `计算层 ${l.tempK} K / ${l.radiusAu} AU / ${l.areaM2} m² / ${l.massKg} kg`;
  }
  const nn: Array<[string, number]> = [
    ['计算层功率', m.computeW], ['利用的功率', m.harnessedW], ['比特率', m.bitsPerS], ['兰道尔倍数', m.landauerEff], ['经营算力', m.opsW],
    ['第二物质来源已采', b.second.minedKg],
  ];
  for (const [k, v] of nn) if (!(Number.isFinite(v) && v >= 0)) return `${k} = ${v}`;
  if (!Number.isFinite(m.kCompute)) return `计算的卡尔达舍夫指数 = ${m.kCompute}`;
  // I-11 的另一半：经过计算层的 ≤ 利用的
  if (m.computeW > m.harnessedW * (1 + 1e-9) + 1e-6) return `I-11：计算层功率 ${m.computeW} W 超过利用的功率 ${m.harnessedW} W`;
  if (m.opsW > m.computeW * (1 + 1e-9) + 1e-6) return `经营算力 ${m.opsW} W 超过计算层功率 ${m.computeW} W`;
  return null;
}

// ============================================================================
// 深空算力的聚合（地基写定；不归 C5。接进 compute.ts 的包由调度方指定——compute.ts 不在一波任何包的文件表里）
// ============================================================================

/** 深空的计算功率合计，W = 小行星带芯片 + 外侧计算环 + 计算层分给经营的那份（设计第 4 节槽 8；地基里都是 0）。 */
export function deepSpaceComputeW(s: Readonly<GameState>): number {
  return s.belt.chipsW + s.swarm.computeW + s.brain.metrics.opsW;
}

/**
 * 深空算力里出租给世界的那部分，FLOP/s（Q-4：只有这部分进世界层的 EXO.extraComputeRel；tick.ts 读）。地基里深空算力为 0，
 * 出租份额也还没有定义，恒为 0。接入 compute.ts 时改这里（出租份额 × 深空算力 × 每瓦算力）。
 */
export function deepSpaceLeasedFlops(_s: Readonly<GameState>): number {
  return 0;
}
