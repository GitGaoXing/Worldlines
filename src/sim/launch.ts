// launch.ts — SpaceX 发射：Starship 机队与复用、发射台周转、发射计划、入轨成本、入轨质量。
//
// 【所有权】切片 state.launch。
// 发件箱：launch.today（当天的飞行次数、按载荷类别送入轨道 / 损失的质量），每天开头由 stepLaunch 清零；
// orbital.ts 排在后面读 today.deliveredKg.orbitalCompute 和 today.lostKg.orbitalCompute，把卫星记进在轨批次。
// 读：orbital.manifest（待发射的卫星，昨天收盘时的清单），projects.completedToday（复飞、加注、发射台完工）。
//
// 【M2 应有的行为】（实现者：launch 包）
// - 节奏：每个发射台的最短周转在复飞解锁前由 START 的年飞行次数推出（364 / (starshipFlightsPerYear / 发射台数)），
//   解锁后为 PAD_TURNAROUND_DAYS_REUSE；实际节奏 = min(计划 targetFlightsPerYear, 发射台能力, 可用飞船/助推器)。
// - 每次飞行：从 'launch' 随机流按可靠度判定成败（STARSHIP_FAILURE_P0 随累计飞行下降）。失败：损失载荷、
//   损失飞船，停飞 STARSHIP_STAND_DOWN_DAYS，开 'launchAnomaly' 决策（events.openDecision）。成功：载荷入轨。
// - 复用：复飞解锁（项目 starshipReflight 完工）之前每次飞行消耗一艘飞船；之后飞船回收再飞，flights 加一，
//   maxShipReflights = 机队中 max(flights − 1)。这是阶段一门槛之一。
// - 在轨加注：项目 orbitalRefueling 完工后，一次加注任务占用 REFUEL_MISSION_FLIGHTS 次不带载荷的飞行（目标船 + 油船），
//   都成功则 refuelsDone 加一（阶段一门槛之一）。
// - 载荷：按 manifest 份额在“算力卫星 / Starlink”之间分配每次的 payloadKg；算力卫星只能装 orbital.manifest
//   里已经造好的；装不满的余量给 Starlink。companies 排在 launch 前面（顺序 2），它应读 cum.deliveredKg.starlink 的增量
//   （自己记上次读到多少），不要读 today（那时还是前一天的值）。
// - 成本：每次飞行花 launchCostPerKg × payloadKg（physics.launchCostPerKg，复用次数取实际），trySpend(spacex, 'launchOps')。
//   成本构成（全部从 START 读，不另设常数）：整箭造价 V = starshipVehicleCost；每次翻修 = launchRefurbishFraction × V；
//   每次推进剂 = launchCostPropellantFloor × starshipPayloadTarget（论文按 200 吨算每 kg 8 美元）；发射场的固定成本
//   按每个发射台每年 F 计，F 由起点反推：(starshipCostPerFlight − V − 翻修 − 推进剂) × starshipFlightsPerYear，
//   这样起点（不复用、1 个台、一年 6 飞、运力 100 吨）正好是 START 的每次约 1 亿美元、约 1,000 美元/kg。
//   每次成本 = V / N + 翻修 + 推进剂 + F × 发射台数 / 年飞行次数；每 kg 成本 = 每次成本 / payloadKg。
//   运力取论文的 200 吨、频次很高时，N = 1、10、100 给出约 462、58、17 美元/kg，对上论文的 460、≤60、<15（最后一个略高）。
// - 压力 pressure：demand = 待发射质量折年 + 计划的 Starlink 质量，supply = 年发射能力 × payloadKg（kg/年）。
// - setLaunchPlan 行动：校验 targetFlightsPerYear ≥ 0、manifest 份额之和为 1。

import {
  LAUNCH_MANIFEST_START, STARSHIP_START_BOOSTERS, STARSHIP_START_SHIPS,
} from '../data/balance';
import { START } from '../data/start2027';
import { launchCostPerKg } from './physics';
import { makePressure, type Pressure } from './ids';
import type { ActionResult, LaunchAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** 载荷类别。质量守恒只追踪 orbitalCompute。 */
export interface PayloadKg {
  orbitalCompute: number;
  starlink: number;
}

export interface Vehicle {
  /** 's1'、'b1'…… */
  id: string;
  kind: 'ship' | 'booster';
  /** 已飞次数（第一次飞行记 1；复飞次数 = flights − 1）。 */
  flights: number;
  status: 'building' | 'ready' | 'lost' | 'retired';
  /** 'building' 时的完工日，其余为可用日（周转结束）。 */
  readyDay: number;
}

export interface LaunchState {
  starship: {
    pads: number;
    vehicles: Vehicle[];
    nextVehicleId: number;
    /** 单次运力，kg（由 START 每次成本 / 每 kg 成本推出）。 */
    payloadKg: number;
    /** 计划年飞行次数（setLaunchPlan）。 */
    targetFlightsPerYear: number;
    /** 累计综合飞行（含 2027 年以前的 START 值）。 */
    flightsTotal: number;
    /** 2027 年以来的飞行与失败。 */
    flightsGame: number;
    failures: number;
    reflightUnlocked: boolean;
    refuelUnlocked: boolean;
    /** 完成的在轨加注次数。 */
    refuelsDone: number;
    /** 机队里单艘飞船的最大复飞次数（只增不减，阶段门槛用）。 */
    maxShipReflights: number;
    /** 停飞到这一天（不含）；不停飞为 -1。 */
    standDownUntil: number;
    /** 下一次可以发射的日子（发射台周转）。 */
    nextFlightDay: number;
  };
  falcon: {
    flightsPerYear: number;
    /** 内部成本，美元/kg（START）。 */
    costPerKg: number;
  };
  /** 发射计划：Starship 运力在两类载荷之间的份额，之和为 1。 */
  manifest: { orbitalCompute: number; starlink: number };
  /** 发件箱：当天。 */
  today: { flights: number; deliveredKg: PayloadKg; lostKg: PayloadKg };
  /** 2027 年以来的累计。 */
  cum: { deliveredKg: PayloadKg; lostKg: PayloadKg };
  /** 当前 Starship 入轨成本，美元/kg（每天按机队平均复用次数更新）。 */
  costPerKg: number;
  /** 发射压力（kg/年）。 */
  pressure: Pressure;
}

/** Starship 单次运力，kg：START 每次成本 / 每 kg 成本。 */
export function starshipPayloadKg(): number {
  return START.spacex.starshipCostPerFlight.value / START.spacex.starshipCostPerKg.value;
}

export function initLaunch(_ctx: InitContext): LaunchState {
  const X = START.spacex;
  const vehicles: Vehicle[] = [];
  let n = 1;
  for (let i = 0; i < STARSHIP_START_SHIPS; i++) vehicles.push({ id: `s${n++}`, kind: 'ship', flights: 0, status: 'ready', readyDay: 0 });
  for (let i = 0; i < STARSHIP_START_BOOSTERS; i++) vehicles.push({ id: `b${n++}`, kind: 'booster', flights: 0, status: 'ready', readyDay: 0 });
  const zero = (): PayloadKg => ({ orbitalCompute: 0, starlink: 0 });
  return {
    starship: {
      pads: X.starshipPads.value,
      vehicles,
      nextVehicleId: n,
      payloadKg: starshipPayloadKg(),
      targetFlightsPerYear: X.starshipFlightsPerYear.value,
      flightsTotal: X.starshipFlightsTotal.value,
      flightsGame: 0,
      failures: 0,
      reflightUnlocked: X.starshipShipReflights.value > 0,
      refuelUnlocked: X.starshipOrbitalRefuelings.value > 0,
      refuelsDone: X.starshipOrbitalRefuelings.value,
      maxShipReflights: X.starshipShipReflights.value,
      standDownUntil: -1,
      nextFlightDay: 0,
    },
    falcon: { flightsPerYear: X.falconLaunchesPerYear.value, costPerKg: X.falconInternalCostPerKg.value },
    manifest: { ...LAUNCH_MANIFEST_START },
    today: { flights: 0, deliveredKg: zero(), lostKg: zero() },
    cum: { deliveredKg: zero(), lostKg: zero() },
    costPerKg: X.starshipCostPerKg.value,
    pressure: makePressure(),
  };
}

// ============================================================================
// 纯查询
// ============================================================================

/** 复用 N 次时的 Starship 入轨成本，美元/kg（走 physics.launchCostPerKg）。【STUB 参数】实现者按文件头标定。 */
export function starshipCostPerKgAt(reuses: number): number {
  const m = starshipPayloadKg();
  const perFlight = START.spacex.starshipCostPerFlight.value;
  // 占位：把现在每次的全部成本当作箭体成本，没有复用时与 START 的 1,000 美元/kg 相同。
  return launchCostPerKg({ vehicleCost: perFlight, reuses: Math.max(1, reuses), refurbCost: 0, propellantCost: 0, opsCost: 0, payloadKg: m });
}

/** 年发射能力上限（次/年），由发射台数与周转决定。【STUB】现在返回计划值。 */
export function starshipFlightsPerYearCap(s: GameState): number {
  return s.launch.starship.targetFlightsPerYear;
}

// ============================================================================
// 每日步进与行动
// ============================================================================

function clearPayload(p: PayloadKg): void { p.orbitalCompute = 0; p.starlink = 0; }

/** 【STUB】每日发射（tick 顺序 6）。现在只清发件箱。M2 应做的见文件头。 */
export function stepLaunch(s: GameState): void {
  const t = s.launch.today;
  t.flights = 0;
  clearPayload(t.deliveredKg);
  clearPayload(t.lostKg);
}

/** 发射计划：写入计划年飞行次数和载荷份额（数值已由 actions.ts 做过形状校验）。 */
export function handleLaunchAction(s: GameState, a: LaunchAction): ActionResult {
  const sum = a.manifest.orbitalCompute + a.manifest.starlink;
  if (Math.abs(sum - 1) > 1e-6) return { ok: false, code: 'invalid', message: '载荷份额之和必须是 100%' };
  s.launch.starship.targetFlightsPerYear = a.starshipFlightsPerYear;
  s.launch.manifest = { orbitalCompute: a.manifest.orbitalCompute, starlink: a.manifest.starlink };
  return { ok: true };
}

/** 【STUB】'launchAnomaly' 决策的处理（例如“立即复飞 / 停飞调查”）。 */
export function resolveLaunchDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}
