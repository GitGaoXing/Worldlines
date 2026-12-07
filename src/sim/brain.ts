// brain.ts — 阶段六：套娃脑（M5 设计第 8 节）。C5 实现；M5 I5a 改共用供电池、第 1 层目标面积、深空算力的出租份额（见下）。
//
// 【所有权】切片 state.brain。只有本文件改写它。
//
// 【C5 的实现】
//   - 层温/半径/面积（8.1）：半径只由设计温度定（physics.shellRadiusAu，与份额无关）；面积 = 已建质量 / computeLayerArealDensity
//     （实际已建的面积，可能小于“承载当前供电所需”的目标面积——物质不够时落后，这就是“物质取代能量成为瓶颈”）。
//   - 建造（8.2）：receiveLayerProductKg 只记账（进 queuedKg），真正按 plan 分去哪一层在 stepBrain 里按「目标质量」逐层顺序分配
//     （第 1 层先吃满，溢出才给第 2 层……目标质量随 swarm 的截获功率上涨而上涨，所以material 永远有地方可以继续投）。
//     'layerPlan' 决策（阶段六入口开一次）给快/均衡/冷三个选项，也可以用行动 setLayerPlan 自定（第 1 层不能超过 chipMaxTempK）。
//     recycleFleet 调 swarm.recycleToLayers(s, kg)（B5 实现；地基桩恒返回 0，这里只管调用与接收返回值，不直接改 s.swarm.*）。
//   - 物质（8.3）：matterCycleMult 读 swarm.minedKg 与 mercuryMinableKg() 算水星枯竭倍数；'matterSource' 决策开火星/金星后，
//     M_matter 换成固定的物流倍数（卡住枯竭倍数不再往上爬，代价是固定变慢）。
//   - 吞吐与比特率（8.4）：computeW = min(第 1 层辐射能力，送电效率 × swarm 截获功率 + 第 1 层直接吸收的阳光)；
//     harnessedW 不计送电损耗；bitsPerS 按 Carnot 把 computeW 沿各层的温度比分摊、换算成兰道尔比特；opsW = computeW × BRAIN_OPS_SHARE。
//   - 不变量：物质守恒（收到 = 已建 + 在建 + 损失）、第 1 层温度 ≤ chipMaxTempK、规划层数与已建层数一致、computeW ≤ harnessedW、opsW ≤ computeW
//     （后两条地基已写，这里补第一、三条）。
//
// 【自行决定，写进报告】
//   - BRAIN_BEAM_EFF（送电效率）与 BRAIN_EMISSIVITY 作为 balance.ts 的占位设定值（设计标注“待核”，R5 没有单独给这两个数）。
//   - 层的“目标质量”：第 1 层取“送电 + 直接吸收的阳光正好填满辐射能力”的面积（M5 I5a 改，见下），i>1 的 W_i = 第 1 层目标功率 ×
//     (1 − T_i / T_{i−1})；物质优先顺序按层号从内到外。
//
// 【M5 I5a 的改动】（调度方定的“共用供电池”；设计 15.2 的出口量级）
//   - 戴森群的计算环与第 1 层共用一个供电池 BRAIN_BEAM_EFF × 截获功率：计算环先取（swarm.updateMetrics），这里只用余下的
//     （brainBeamSupplyW）。不变量：计算环 + 第 1 层实际用的送电 ≤ 供电池。
//   - 第 1 层的目标面积 A₁ = 送电 W₁ ÷ (εσT⁴ − ε × 当地光强)：层自己吸收的阳光（ε × 光强，层在 shellRadiusAu 上时是辐射能力的 ε 倍）
//     加上送电正好填满辐射能力 εσT⁴ × A₁，与 recomputeMetrics 的吞吐式 min(辐射能力, 送电 + 直接吸收) 一致。C5 原来按 A₁ = W₁ ÷ εσT⁴
//     取目标（不计直接吸收），层只长到能力 = 送电那么大，computeW 封在 0.5 × 截获，终局门槛要截获到 2×10²⁶ W（太阳光度的一半）；
//     设计 15.2 的出口是截获约 3.8×10²⁵ W、第 1 层 7.7×10²² m²、1.5×10²³ kg、计算 1×10²⁶ W，只有计入直接吸收才对得上。
//     目标不依赖已建面积（每 m² 的辐射与吸收都只由温度定），没有循环。
//   - deepSpaceLeasedFlops：深空算力 × 当代芯片能效 × (合同 + 现货) ÷ 总有效功率（compute.ts 的分配按比例算到深空那份，Q-4）。
//   - 'layerPlan'、'matterSource' 的开决策时机、文案、默认选项是 C5 自定（设计没有写具体文案）；matterSource 的触发线
//     MATTER_SOURCE_ALERT_MULT = 1.5（规划里有 ≤ 300 K 的层、且水星枯竭倍数已经到它才开）。
//   - 第二物质来源（second.minedKg）本包不建独立的开采管线（没有新的 Fleet），只用 matterCycleMult 的固定倍数代表物流代价；
//     second.minedKg 恒 0，留给以后要建火星/金星开采时再接——写进报告给调度方。
//
// 随机流：不抽。阶段 < 4 时 stepBrain 什么都不做、不抽随机数（地基约定）。

import {
  BRAIN_BEAM_EFF, BRAIN_EMISSIVITY, BRAIN_LAYERS_MAX, BRAIN_OPS_SHARE, MARS_MATTER_MULT, MATTER_MULT_CAP, MATTER_SOURCE_ALERT_MULT,
  MINING_DEPLETION_EXP, VENUS_MATTER_MULT,
} from '../data/balance';
import { START } from '../data/start2027';
import { openDecision, type Decision, type DecisionDraft } from './events';
import { landauerJPerBit, MARS_MASS_KG, radiatingAreaM2, shellRadiusAu, solarFluxWm2, STEFAN_BOLTZMANN, VENUS_MASS_KG } from './physics';
import { mercuryMinableKg, recycleToLayers } from './swarm';
import { techBonus, techEffect } from './tech';
import type { ActionResult, BrainAction } from './actions';
import type { GameState, InitContext } from './state';

/** 一层已建的计算层。 */
export interface BrainLayer {
  /** 设计温度，K（第 1 层最热）。 */
  tempK: number;
  /** 半径，AU（由温度定，physics.shellRadiusAu；与已建的面积、份额无关）。 */
  radiusAu: number;
  /** 已建的辐射面积，m² = massKg / computeLayerArealDensity。 */
  areaM2: number;
  /** 已建的质量，kg。 */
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
  /** 分给经营的计算功率，W（= computeW × BRAIN_OPS_SHARE；进 compute 总量，见文件末尾）。 */
  opsW: number;
}

/** 物质账（I-11/18 的物质守恒）：收到的 = 各层已建 + 在建（queuedKg，等下一次目标涨起来才用得上）+ 损失。 */
export interface BrainLedger {
  receivedKg: number;
  lostKg: number;
}

export interface BrainState {
  /** 各层的设计温度（第 1 层最热）；没规划为 null。最多 BRAIN_LAYERS_MAX 层。 */
  plan: { tempK: number }[] | null;
  /** 已建的层，最多 BRAIN_LAYERS_MAX 层；与 plan 同步（层数、各层温度一致）。 */
  layers: BrainLayer[];
  /** 收到但还分不进任何层的质量，kg（下一天目标质量涨起来会继续分；没有 plan 时全部堆在这里）。 */
  queuedKg: number;
  ledger: BrainLedger;
  /** 第二物质来源：哪颗行星、已采质量（本包没有独立开采管线，恒 0）、开采开始日（没开为 -1）。 */
  second: { source: MatterSource | null; minedKg: number; openDay: number };
  metrics: BrainMetrics;
  /** 'layerPlan' 决策是否已经开过一次（地基不给默认标志，一局只开一次）。 */
  layerPlanAsked: boolean;
  /** 'matterSource' 决策是否已经开过一次。 */
  matterSourceAsked: boolean;
}

export function initBrain(_ctx?: InitContext): BrainState {
  return {
    plan: null,
    layers: [],
    queuedKg: 0,
    ledger: { receivedKg: 0, lostKg: 0 },
    second: { source: null, minedKg: 0, openDay: -1 },
    metrics: { computeW: 0, harnessedW: 0, bitsPerS: 0, landauerEff: 0, kCompute: 0, opsW: 0 },
    layerPlanAsked: false,
    matterSourceAsked: false,
  };
}

// ============================================================================
// 内部：层温/半径/面积、建造、吞吐
// ============================================================================

const arealDensity = (): number => START.engineering.computeLayerArealDensity.value;

/** plan 变了之后同步 layers：层数、各层温度跟 plan 一致；plan 变短时多出来的质量退回 queuedKg。 */
function syncLayersToPlan(s: GameState): void {
  const b = s.brain;
  if (b.plan === null) return;
  while (b.layers.length > b.plan.length) {
    const removed = b.layers.pop()!;
    b.queuedKg += removed.massKg;
  }
  for (let i = 0; i < b.plan.length; i++) {
    const tempK = b.plan[i].tempK;
    const radiusAu = shellRadiusAu(tempK, BRAIN_EMISSIVITY);
    if (i < b.layers.length) {
      b.layers[i].tempK = tempK;
      b.layers[i].radiusAu = radiusAu;
    } else {
      b.layers.push({ tempK, radiusAu, areaM2: 0, massKg: 0 });
    }
  }
}

/** 一层要承载功率 powerW、设计温度 tempK 时需要的质量，kg（设计 8.1：A = P / (ε σ T⁴)）。 */
function requiredMassKgForPower(powerW: number, tempK: number): number {
  if (!(powerW > 0)) return 0;
  return radiatingAreaM2(powerW, tempK, BRAIN_EMISSIVITY) * arealDensity();
}

/**
 * 各层的目标质量（设计 8.4）：第 1 层取“送电 brainBeamSupplyW + 自己直接吸收的阳光正好填满辐射能力”的面积（M5 I5a，见文件头；
 * 目标只由温度定，不依赖已建面积）；第 i（> 1）层 W_i = 第 1 层目标功率 × (1 − T_i / T_{i−1})（按 Carnot 从上一层取功）。
 */
function layerTargetMassesKg(s: Readonly<GameState>): number[] {
  const b = s.brain;
  if (b.plan === null || b.plan.length === 0) return [];
  const w1 = brainBeamSupplyW(s);
  const temps = b.plan.map((p) => p.tempK);
  const p1 = layerOnePowerForSupplyW(w1, temps[0]);
  return temps.map((t, i) => requiredMassKgForPower(i === 0 ? p1 : p1 * (1 - t / temps[i - 1]), t));
}

/**
 * 第 1 层在温度 tempK、送电 supplyW 时“送电 + 直接吸收正好填满辐射能力”的功率，W = εσT⁴ × A₁，A₁ = supplyW ÷ (εσT⁴ − ε × 光强(r))
 * （r = shellRadiusAu(T)；M5 I5a，见文件头）。分母不为正时（不会发生：ε < 1）退回 supplyW。
 */
function layerOnePowerForSupplyW(supplyW: number, tempK: number): number {
  if (!(supplyW > 0)) return 0;
  const cap = BRAIN_EMISSIVITY * STEFAN_BOLTZMANN * tempK ** 4;
  const gap = cap - solarFluxWm2(shellRadiusAu(tempK, BRAIN_EMISSIVITY)) * BRAIN_EMISSIVITY;
  return gap > 0 ? (supplyW / gap) * cap : supplyW;
}

/**
 * 第 1 层在温度 tempK 时要过 computeW 这么多功率需要的质量，kg（= computeW ÷ εσT⁴ × 面密度）。默认策略估“还要多少计算层材料”用（公开：
 * 只由温度、面密度定）。
 */
export function layerMassForComputeW(computeW: number, tempK: number): number {
  return requiredMassKgForPower(computeW, tempK);
}

/** 套娃脑能用的送电，W = 供电池 BRAIN_BEAM_EFF × 截获 − 戴森群计算环先取的（M5 I5a：两者共用一个供电池，计算环先取）。 */
export function brainBeamSupplyW(s: Readonly<GameState>): number {
  const rest = BRAIN_BEAM_EFF * s.swarm.metrics.capturedW - s.swarm.computeW;
  return rest > 0 ? rest : 0;
}

/** 把 queuedKg 按层号从内到外分给还没达到目标质量的层；分不完的留在 queuedKg（目标涨起来再继续分）。 */
function allocateQueuedKg(s: GameState): void {
  const b = s.brain;
  if (b.plan === null || !(b.queuedKg > 0)) return;
  const targets = layerTargetMassesKg(s);
  let remaining = b.queuedKg;
  for (let i = 0; i < b.layers.length && remaining > 1e-9; i++) {
    const need = Math.max(0, (targets[i] ?? 0) - b.layers[i].massKg);
    const add = Math.min(remaining, need);
    if (add > 0) {
      b.layers[i].massKg += add;
      b.layers[i].areaM2 = b.layers[i].massKg / arealDensity();
      remaining -= add;
    }
  }
  b.queuedKg = remaining;
}

/** 每日重算 metrics（设计 8.4）。 */
function recomputeMetrics(s: GameState): void {
  const b = s.brain, m = b.metrics;
  if (b.layers.length === 0) {
    m.computeW = 0; m.harnessedW = 0; m.bitsPerS = 0; m.opsW = 0; m.kCompute = 0; m.landauerEff = 0;
    return;
  }
  m.landauerEff = START.engineering.landauerEfficiency.value * techEffect(s, 'landauerEfficiency');
  const l0 = b.layers[0];
  const capacity0 = l0.areaM2 * BRAIN_EMISSIVITY * STEFAN_BOLTZMANN * l0.tempK ** 4;
  const direct0 = l0.areaM2 * solarFluxWm2(l0.radiusAu) * BRAIN_EMISSIVITY;
  const supplyW = brainBeamSupplyW(s);   // M5 I5a：计算环先取，这里用余下的
  m.computeW = Math.min(capacity0, supplyW + direct0);
  m.harnessedW = s.swarm.metrics.capturedW + direct0;
  let bits = 0;
  for (let i = 0; i < b.layers.length; i++) {
    const t = b.layers[i].tempK;
    const wi = i === 0 ? m.computeW : m.computeW * (1 - t / b.layers[i - 1].tempK);
    if (wi > 0) bits += wi / landauerJPerBit(t);
  }
  m.bitsPerS = m.landauerEff * bits;
  m.opsW = m.computeW * BRAIN_OPS_SHARE;
  m.kCompute = m.computeW > 0 ? (Math.log10(m.computeW) - 6) / 10 : 0;
}

/** 水星枯竭倍数（设计 8.3）：M = 1 / (1 − (mined/cap)^MINING_DEPLETION_EXP)，封顶 MATTER_MULT_CAP。 */
function mercuryDepletionMult(s: Readonly<GameState>): number {
  const cap = mercuryMinableKg();
  if (!(cap > 0)) return 1;
  const r = Math.min(0.999999, Math.max(0, s.swarm.minedKg / cap));
  return Math.min(MATTER_MULT_CAP, 1 / (1 - r ** MINING_DEPLETION_EXP));
}

function openLayerPlanDecision(s: GameState): void {
  const limit = chipMaxTempK(s);
  const draft: DecisionDraft = {
    kind: 'layerPlan',
    title: '计算层规划',
    body: `“套娃脑”要几层、各层多热：层温越低，理论比特率越高，但要的物质也越多（冷方案很可能要开第二物质来源）。第 1 层不能超过芯片最高温度 ${Math.round(limit)} K。`,
    options: [
      { id: 'fast', label: `快（1 层，${Math.round(limit)} K）`, detail: '物质需求最小，最快碰到终局；理论比特率最低。' },
      { id: 'balanced', label: '均衡（1 层上限温度 + 第 2 层 350 K）', detail: '多一层，比特率更高，要的物质更多。' },
      { id: 'cold', label: '冷（2 层，第 2 层 300 K）', detail: '比特率最高，物质需求最大，很可能要开火星或金星。' },
    ],
    defaultOptionId: 'balanced',
    ref: null,
  };
  openDecision(s, draft);
  s.brain.layerPlanAsked = true;
}

function openMatterSourceDecision(s: GameState): void {
  const draft: DecisionDraft = {
    kind: 'matterSource',
    title: '第二物质来源',
    body: '水星快要采完了：冷方案需要更多物质。开火星（航程约 0.7 年，之后舰队慢一截）还是开金星（质量更大，逃逸速度高、大气与高温，慢更多）？',
    options: [
      { id: 'mars', label: '开火星', detail: `总质量约 ${MARS_MASS_KG.toExponential(2)} kg；开采期的舰队再慢 ${MARS_MATTER_MULT} 倍。` },
      { id: 'venus', label: '开金星', detail: `总质量约 ${VENUS_MASS_KG.toExponential(2)} kg；开采期的舰队再慢 ${VENUS_MATTER_MULT} 倍。` },
      { id: 'none', label: '这次不开', detail: '继续只靠水星，枯竭倍数会继续涨（封顶 ' + MATTER_MULT_CAP + ' 倍）。' },
    ],
    defaultOptionId: 'none',
    ref: null,
  };
  openDecision(s, draft);
  s.brain.matterSourceAsked = true;
}

/** 每日（tick 槽 6e）。阶段 < 4 时什么都不做、不抽随机数（地基约定）。 */
export function stepBrain(s: GameState): void {
  if (s.phase.current < 4) return;
  const b = s.brain;
  if (!b.layerPlanAsked && b.plan === null && s.phase.current >= 6 && s.events.pending === null) {
    openLayerPlanDecision(s);
  }
  if (b.plan !== null) {
    allocateQueuedKg(s);
  }
  recomputeMetrics(s);
  if (!b.matterSourceAsked && b.second.source === null && s.events.pending === null) {
    const coldPlanned = b.plan !== null && b.plan.some((l) => l.tempK <= 300);
    if (coldPlanned && mercuryDepletionMult(s) >= MATTER_SOURCE_ALERT_MULT) openMatterSourceDecision(s);
  }
}

// ============================================================================
// 门槛读数（phases.ts 读）
// ============================================================================

/** 阶段六终局门槛：经过计算层的功率，W（Q-2）。 */
export function brainComputeW(s: Readonly<GameState>): number {
  return s.brain.metrics.computeW;
}

/** 芯片最高工作温度，K = START.engineering.chipMaxTempK（R5）+ techBonus('chipTempGainK')（hotChips）。 */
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
 * 包与包之间的交接：水星舰队交来的计算层材料，kg（产品产率已乘）。B5 在水星一轮结束、产品按 swarm.split.layers 分出去时调；
 * 只记账（进 queuedKg），真正分进哪一层在 stepBrain 的 allocateQueuedKg 里做。
 */
export function receiveLayerProductKg(s: GameState, kg: number): void {
  if (!(kg > 0)) return;
  s.brain.queuedKg += kg;
  s.brain.ledger.receivedKg += kg;
}

/**
 * 包与包之间的交接：物质来源给水星舰队一轮的倍数 M_matter（≥ 1，越大越慢）。B5 在一轮开始时读它，传进 CycleInputs.matterMult。
 * 没开第二物质来源时 = 水星枯竭倍数；开了之后换成固定的物流倍数（卡住枯竭倍数不再往上爬）。
 */
export function matterCycleMult(s: Readonly<GameState>): number {
  const source = s.brain.second.source;
  const base = source === null ? mercuryDepletionMult(s) : source === 'mars' ? MARS_MATTER_MULT : VENUS_MATTER_MULT;
  return Math.max(1, Math.min(MATTER_MULT_CAP, base));
}

// ============================================================================
// 公开视图（给 H5）
// ============================================================================

export interface BrainLayerPublicView {
  tempK: number;
  radiusAu: number;
  /** 建成进度，0–1（目标质量为 0 时记 1：没什么可建的，也就没有落后）。 */
  progress: number;
  massKg: number;
}

export interface BrainPublicView {
  layers: BrainLayerPublicView[];
  metrics: BrainMetrics;
  second: { source: MatterSource | null; openDay: number };
}

/** 套娃脑的公开视图：每层的温度、半径、建成进度、总的功率与比特率（界面、默认策略只经它读）。 */
export function brainPublicView(s: Readonly<GameState>): BrainPublicView {
  const b = s.brain;
  const targets = layerTargetMassesKg(s);
  const layers = b.layers.map((l, i) => {
    const target = targets[i] ?? 0;
    return { tempK: l.tempK, radiusAu: l.radiusAu, massKg: l.massKg, progress: target > 0 ? Math.min(1, l.massKg / target) : 1 };
  });
  return { layers, metrics: { ...b.metrics }, second: { source: b.second.source, openDay: b.second.openDay } };
}

// ============================================================================
// 行动、决策、不变量
// ============================================================================

/** 套娃脑的行动：setLayerPlan（自定各层温度）、recycleFleet（把水星舰队拆进计算层）。 */
export function handleBrainAction(s: GameState, a: BrainAction): ActionResult {
  switch (a.type) {
    case 'setLayerPlan': {
      const limit = chipMaxTempK(s);
      if (a.tempsK[0] > limit) {
        return { ok: false, code: 'blocked', message: `第 1 层设计温度 ${a.tempsK[0]} K 超过芯片最高温度 ${limit.toFixed(0)} K` };
      }
      s.brain.plan = a.tempsK.map((tempK) => ({ tempK }));
      syncLayersToPlan(s);
      return { ok: true };
    }
    case 'recycleFleet': {
      const got = recycleToLayers(s, a.kg);
      if (got > 0) receiveLayerProductKg(s, got);
      return { ok: true };
    }
  }
}

/** 'layerPlan'、'matterSource' 的处理。 */
export function resolveBrainDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  switch (d.kind) {
    case 'layerPlan': {
      const limit = chipMaxTempK(s);
      let temps: number[] | null = null;
      if (optionId === 'fast') temps = [limit];
      else if (optionId === 'balanced') temps = [limit, Math.min(350, limit - 1)];
      else if (optionId === 'cold') temps = [limit, Math.min(300, limit - 1)];
      if (temps !== null) {
        s.brain.plan = temps.map((tempK) => ({ tempK }));
        syncLayersToPlan(s);
      }
      return { ok: true };
    }
    case 'matterSource': {
      if ((optionId === 'mars' || optionId === 'venus') && s.brain.second.source === null) {
        s.brain.second.source = optionId;
        s.brain.second.openDay = s.day;
      }
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}

/** 套娃脑的不变量：上限与非负、物质守恒、层数与温度上限。成立返回 null。 */
export function checkBrainInvariants(s: Readonly<GameState>): string | null {
  const b = s.brain, m = b.metrics, tol = 1e-9;
  if (b.plan !== null && b.plan.length > BRAIN_LAYERS_MAX) return `计算层规划 ${b.plan.length} 层，超过上限 ${BRAIN_LAYERS_MAX}`;
  if (b.layers.length > BRAIN_LAYERS_MAX) return `计算层 ${b.layers.length} 层，超过上限 ${BRAIN_LAYERS_MAX}`;
  if (b.plan !== null && b.plan.length !== b.layers.length) return `计算层规划 ${b.plan.length} 层，与已建层数 ${b.layers.length} 不一致`;
  for (const l of b.layers) {
    if (!(l.tempK > 0 && l.radiusAu > 0 && l.areaM2 >= 0 && l.massKg >= 0)) return `计算层 ${l.tempK} K / ${l.radiusAu} AU / ${l.areaM2} m² / ${l.massKg} kg`;
  }
  const nn: Array<[string, number]> = [
    ['计算层功率', m.computeW], ['利用的功率', m.harnessedW], ['比特率', m.bitsPerS], ['兰道尔倍数', m.landauerEff], ['经营算力', m.opsW],
    ['第二物质来源已采', b.second.minedKg], ['在建物质', b.queuedKg], ['收到的物质', b.ledger.receivedKg], ['损失的物质', b.ledger.lostKg],
  ];
  for (const [k, v] of nn) if (!(Number.isFinite(v) && v >= 0)) return `${k} = ${v}`;
  if (!Number.isFinite(m.kCompute)) return `计算的卡尔达舍夫指数 = ${m.kCompute}`;
  // I-11 的另一半：经过计算层的 ≤ 利用的
  if (m.computeW > m.harnessedW * (1 + 1e-9) + 1e-6) return `I-11：计算层功率 ${m.computeW} W 超过利用的功率 ${m.harnessedW} W`;
  if (m.opsW > m.computeW * (1 + 1e-9) + 1e-6) return `经营算力 ${m.opsW} W 超过计算层功率 ${m.computeW} W`;
  // I-11（M5 I5a）：计算环与第 1 层共用一个供电池，两者实际用的送电合计不超过它
  if (b.layers.length > 0) {
    const l0 = b.layers[0];
    const direct0 = l0.areaM2 * solarFluxWm2(l0.radiusAu) * BRAIN_EMISSIVITY;
    const beamUsed = m.computeW > direct0 ? m.computeW - direct0 : 0;
    const pool = BRAIN_BEAM_EFF * s.swarm.metrics.capturedW;
    if (s.swarm.computeW + beamUsed > pool * (1 + 1e-9) + 1e-6) {
      return `I-11：计算环 ${s.swarm.computeW} W + 计算层用的送电 ${beamUsed} W 超过供电池 ${pool} W`;
    }
  }
  // 物质守恒：收到的 = 各层已建 + 在建 + 损失
  const built = b.layers.reduce((acc, l) => acc + l.massKg, 0);
  const book = built + b.queuedKg + b.ledger.lostKg;
  if (!(Math.abs(book - b.ledger.receivedKg) <= tol * Math.max(1, book, b.ledger.receivedKg))) {
    return `物质守恒：收到 ${b.ledger.receivedKg} kg ≠ 已建 + 在建 + 损失 = ${book} kg`;
  }
  // 第 1 层不能超过芯片最高温度（终局门槛的第二项，但不变量提前抓错误规划）
  if (b.layers.length > 0 && b.layers[0].tempK > chipMaxTempK(s) + 1e-9) {
    return `第 1 层温度 ${b.layers[0].tempK} K 超过芯片最高温度 ${chipMaxTempK(s)} K`;
  }
  return null;
}

// ============================================================================
// 深空算力的聚合（地基写定；不归 C5。接进 compute.ts 的包由调度方指定——compute.ts 不在一波任何包的文件表里）
// ============================================================================

/** 深空的计算功率合计，W = 小行星带芯片 + 外侧计算环 + 计算层分给经营的那份（设计第 4 节槽 8；地基里都是 0）。 */
export function deepSpaceComputeW(s: Readonly<GameState>): number {
  return s.belt.chipsW + s.swarm.computeW + s.brain.metrics.opsW;
}

/** 深空算力 deepW 瓦折成的 FLOP/s：按当代芯片能效 chips.flopsPerJ（就地按当代设计造；M5 I5a 自行决定）。compute.ts 与不变量共用。 */
export function deepSpaceFlops(s: Readonly<GameState>, deepW: number): number {
  return deepW > 0 ? deepW * s.chips.flopsPerJ : 0;
}

/**
 * 深空算力里出租给世界的那部分，FLOP/s（Q-4：只有这部分进世界层的 EXO.extraComputeRel；tick.ts 读）。M5 I5a（W-2）：
 * compute.ts 把深空算力和地面、在轨的一起分配，出租（合同 + 现货）按比例落到深空那份 = 深空 FLOP/s × (合同 + 现货) ÷ 总有效功率。
 * 阶段 < 4 深空算力为 0，返回 0（x + 0 逐位不变）。
 */
export function deepSpaceLeasedFlops(s: Readonly<GameState>): number {
  const deepW = deepSpaceComputeW(s);
  if (!(deepW > 0)) return 0;
  const m = s.compute.metrics, leased = m.leasedW + m.spotW;
  return leased > 0 && m.totalW > 0 ? deepSpaceFlops(s, deepW) * (leased / m.totalW) : 0;
}
