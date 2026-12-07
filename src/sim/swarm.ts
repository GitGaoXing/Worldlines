// swarm.ts — 阶段五：水星与戴森群（M5 设计第 7 节）。M5 地基包 F5 写类型、初值与桩；一波包 B5 实现。
//
// 【所有权】切片 state.swarm。只有本文件改写它；舰队 swarm.fleet 的质量、缺陷、轮次只经 replication.ts 的改写接口变（I-9）。
//   阶段六的计算层也由这支舰队造（split.layers 的产品由 B5 交给 brain.receiveLayerProductKg；C5 的回收经 replication.removeFleetKg）。
//   小行星带交来的水星种子走 receiveBeltSeeds（A5 调，B5 实现）。
// 【B5 要实现的】（设计 7.1–7.6、第 22 节 B5 一行）
//   - stepSwarm（tick 槽 6d，belt 之后）：水星种子在途、到达；一轮结束 / 开始（M_heat 经 CycleInputs.heatMult 传给 replication.startCycle，
//     自主档读 oversight.delegations.deepSpace 并锁进这一轮）；采集面面积 areaM2、覆盖率、截获、遮挡与碰撞、协调（'swarmCollision'）；
//     耀斑（与 orbital.ts 的 solarStorm 同一个决策种类，阶段五的处理分支）；'mercuryOutcry'；metrics 每日重算。
//   - 账：minedKg 与 ledger（I-12：minedKg = fleetKg + pendingKg + ledger.productKg + ledger.lostKg − ledger.seedKg；种子到达时
//     ledger.seedKg 加上它、产品交付时 productKg 加、碰撞与耀斑损失 lostKg 加），minedKg ≤ MERCURY_MASS_KG × mercuryMinableShare。
//   - 行动 handleSwarmAction（launchMercurySeeds、setFleetPlan（fleet = 'mercury'）、setSwarmSplit、setStormPolicy）；决策 resolveSwarmDecision。
//   - 门槛读数 swarmCapturedW（phases.ts 已接好，现在返回 0）；swarmPublicView。
//   - checkSwarmInvariants 里补 B5 自己的条件（I-11、I-12 的骨架地基已写）。
// 【地基的约定】阶段 < 4 时 stepSwarm 什么都不做、不抽随机数（地基里阶段四以后也不做事）。initSwarm 不读 ctx.params。
// 随机流：不自己抽（一轮用时在 'replication'；耀斑若要抽，和 M4 的 solarStorm 同用 'orbit' 流前先和调度方商量）。

import { DEEPSPACE_SHIPMENTS_MAX } from '../data/balance';
import { START } from '../data/start2027';
import { MERCURY_MASS_KG, SOLAR_LUMINOSITY_W } from './physics';
import { fleetPublicView, initFleet, type Fleet, type FleetPublicView } from './replication';
import type { ActionResult, SwarmAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** 水星种子从哪里出发：内侧（1 AU）或小行星带（belt.split.mercurySeeds 的产品）。 */
export type SwarmSeedFrom = 'inner' | 'belt';

/** 一批在途的水星种子。 */
export interface SwarmSeedShipment {
  kg: number;
  departDay: number;
  arriveDay: number;
  from: SwarmSeedFrom;
}

/** 耀斑来时的处理：收起（停产几天，不损失）/ 硬扛（照常产出，按比例损失）。 */
export type StormPolicy = 'stow' | 'ride';

export interface SwarmMetrics {
  /** 采集面对水星轨道球面的覆盖率，0–1。 */
  coverage: number;
  /** 截获的太阳功率，W（入射到采集面上、扣掉遮挡；阶段五门槛读它，≤ SOLAR_LUMINOSITY_W）。 */
  capturedW: number;
  /** 遮挡损失的份额，0–1。 */
  shadeLoss: number;
  /** 碰撞造成的年损失率，1/年。 */
  collisionLossPerYear: number;
  /** 协调档，0–1。 */
  coordination: number;
}

export interface SwarmState {
  fleet: Fleet;
  /** 在途种子（到达后进 fleet.pendingKg）；最多 DEEPSPACE_SHIPMENTS_MAX 批。 */
  seeds: SwarmSeedShipment[];
  /** 产品去向的份额（设置，和为 1；layers 阶段六才开）。 */
  split: { collectors: number; compute: number; layers: number };
  /** 采集面面积，m²（水星轨道半径，M5 固定 0.387 AU）。 */
  areaM2: number;
  /** 外侧计算环的计算功率，W（采集面送电；≤ 截获功率）。 */
  computeW: number;
  /** 水星已采质量，kg（I-12）。 */
  minedKg: number;
  /** 质量账：到达的种子、交付的全部产品、碰撞与耀斑的损失，kg（I-12 用）。 */
  ledger: { seedKg: number; productKg: number; lostKg: number };
  /** 设置：耀斑来时的处理。 */
  stormPolicy: StormPolicy;
  metrics: SwarmMetrics;
}

export function initSwarm(_ctx?: InitContext): SwarmState {
  return {
    fleet: initFleet(),
    seeds: [],
    split: { collectors: 1, compute: 0, layers: 0 },
    areaM2: 0, computeW: 0, minedKg: 0,
    ledger: { seedKg: 0, productKg: 0, lostKg: 0 },
    stormPolicy: 'stow',
    metrics: { coverage: 0, capturedW: 0, shadeLoss: 0, collisionLossPerYear: 0, coordination: 0 },
  };
}

/** 每日（tick 槽 6d）。地基：桩（阶段 < 4 时什么都不做、不抽随机数；B5 实现见文件头）。 */
export function stepSwarm(s: GameState): void {
  if (s.phase.current < 4) return;
  // B5：种子、一轮结束 / 开始、面积与截获、遮挡与碰撞、协调、耀斑、metrics。
}

/** 阶段五门槛：截获的太阳功率，W（Q-2）。 */
export function swarmCapturedW(s: Readonly<GameState>): number {
  return s.swarm.metrics.capturedW;
}

/** 水星的公开视图（界面、默认策略只经它读；不含 endDay）。B5 在这里加面积、截获、协调、后验预测区间等。 */
export interface SwarmPublicView {
  fleet: FleetPublicView;
}

export function swarmPublicView(s: Readonly<GameState>): SwarmPublicView {
  return { fleet: fleetPublicView(s, s.swarm.fleet) };
}

/**
 * 包与包之间的交接（地基定名，B5 实现）：小行星带交来的水星种子，kg。A5 在小行星带一轮结束、产品按 belt.split.mercurySeeds 分出去时调；
 * B5 实现成“按 2.7 AU → 0.387 AU 的航程排进 seeds，from = 'belt'”（种子账 ledger.seedKg 在到达时加）。地基：桩，什么都不做。
 */
export function receiveBeltSeeds(_s: GameState, _kg: number): void {
  // B5
}

/**
 * 包与包之间的交接（调度方定名，B5 实现）：把水星舰队里 kg 的工厂回收进计算层（C5 的行动 recycleFleet 调）。B5 实现成
 * replication.removeFleetKg(s, s.swarm.fleet, kg) 拿走、swarm.ledger.productKg 加上实际拿走的量（I-12 不变），返回实际拿走的 kg；
 * C5 拿到返回值后自己调 brain.receiveLayerProductKg。地基：桩，返回 0、不改状态。
 */
export function recycleToLayers(_s: GameState, _kg: number): number {
  return 0; // B5
}

/** 水星与戴森群的行动（地基：桩，一律拒绝、不改状态）。 */
export function handleSwarmAction(_s: GameState, a: SwarmAction): ActionResult {
  return { ok: false, code: 'unsupported', message: `水星与戴森群的操作（${a.type}）还没有实现` };
}

/** 'swarmCollision'、'mercuryOutcry' 的处理（地基：桩，接受任何已有选项、不改状态）。 */
export function resolveSwarmDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}

/** 可采的水星质量上限，kg = MERCURY_MASS_KG × START 的可采份额（待 R5；B5 定口径）。 */
export function mercuryMinableKg(): number {
  return MERCURY_MASS_KG * START.engineering.mercuryMinableShare.value;
}

/** 水星与戴森群的不变量（I-11、I-12 的骨架与上限；B5 补）。成立返回 null。 */
export function checkSwarmInvariants(s: Readonly<GameState>): string | null {
  const w = s.swarm, m = w.metrics, tol = 1e-9;
  if (w.seeds.length > DEEPSPACE_SHIPMENTS_MAX) return `在途水星种子 ${w.seeds.length} 批，超过上限 ${DEEPSPACE_SHIPMENTS_MAX}`;
  const nn: Array<[string, number]> = [
    ['采集面面积', w.areaM2], ['计算环功率', w.computeW], ['水星已采质量', w.minedKg], ['种子账', w.ledger.seedKg], ['产品账', w.ledger.productKg],
    ['损失账', w.ledger.lostKg], ['截获功率', m.capturedW], ['碰撞损失率', m.collisionLossPerYear],
  ];
  for (const [k, v] of nn) if (!(Number.isFinite(v) && v >= 0)) return `${k} = ${v}`;
  // I-11：截获 ≤ 太阳光度；覆盖率、遮挡、协调在 0–1；计算环 ≤ 截获
  if (m.capturedW > SOLAR_LUMINOSITY_W * (1 + tol)) return `I-11：截获功率 ${m.capturedW} W 超过太阳光度`;
  if (!(m.coverage >= 0 && m.coverage <= 1)) return `I-11：覆盖率 = ${m.coverage}`;
  if (!(m.shadeLoss >= 0 && m.shadeLoss <= 1)) return `遮挡损失 = ${m.shadeLoss}`;
  if (!(m.coordination >= 0 && m.coordination <= 1)) return `协调档 = ${m.coordination}`;
  if (w.computeW > m.capturedW * (1 + tol) + 1e-6) return `I-11：计算环 ${w.computeW} W 超过截获 ${m.capturedW} W`;
  const sp = w.split, sum = sp.collectors + sp.compute + sp.layers;
  if (!(Math.abs(sum - 1) <= 1e-9) || sp.collectors < 0 || sp.compute < 0 || sp.layers < 0) return `产品去向的份额之和 = ${sum}`;
  // I-12：水星质量守恒与上限
  const f = w.fleet, l = w.ledger;
  const book = f.fleetKg + f.pendingKg + l.productKg + l.lostKg - l.seedKg;
  if (!(Math.abs(book - w.minedKg) <= tol * Math.max(1, w.minedKg, f.fleetKg + f.pendingKg + l.productKg + l.lostKg))) {
    return `I-12：水星已采 ${w.minedKg} kg ≠ 舰队 + 待并入 + 产品 + 损失 − 种子 = ${book} kg`;
  }
  if (w.minedKg > mercuryMinableKg() * (1 + tol)) return `I-12：水星已采 ${w.minedKg} kg 超过可采上限 ${mercuryMinableKg()} kg`;
  return null;
}
