// launch.ts — SpaceX 发射：Starship 机队与复用、发射台周转、发射计划、入轨成本、入轨质量。
//
// 【所有权】切片 state.launch。
// 发件箱：launch.today（当天的飞行次数、按载荷类别送入轨道 / 损失的质量），每天开头由 stepLaunch 清零；
// orbital.ts 排在后面读 today.deliveredKg.orbitalCompute 和 today.lostKg.orbitalCompute，把卫星记进在轨批次。
// 读：orbital.manifest（待发射的卫星，昨天收盘时的清单），projects.completedToday（复飞、加注、发射台完工）。
//
// 【M2 的行为】
// - 发射台：第 1 个是 Starbase（FAA 上限 starshipFaaCapStarbase），以后新增的按 LC-39A（starshipFaaCapLc39a）。
//   每个台的最短周转在复飞解锁前由 START 推出（364 / (starshipFlightsPerYear / starshipPads)），解锁后为
//   PAD_TURNAROUND_DAYS_REUSE；每个台的年能力 = min(364 / 周转, FAA 上限)，合计是 starshipFlightsPerYearCap。
//   实际节奏 = min(计划 targetFlightsPerYear, 发射台能力)，再受可用飞船 / 助推器、停飞和钱的限制（缺一样当天不飞，明天再试）。
// - 机队：助推器从开局就回收复用（每次检修 STARSHIP_VEHICLE_TURNAROUND_DAYS）；飞船在复飞解锁（项目 starshipReflight
//   完工）之前每次飞行消耗一艘，解锁后回收再飞。发射时优先用飞得最多的那艘（冲单船复飞纪录）。机队不够时自动开造
//   （STARSHIP_BUILD_DAYS，同时最多 STARSHIP_BUILD_SLOTS 艘）；造船不单独花钱，成本摊在每次飞行的价格里。
//   飞到 STARSHIP_MAX_FLIGHTS 次退役。消耗、损失、退役的箭体从机队列表里移除。
//   maxShipReflights = 机队里飞船出现过的最大 (flights − 1)，只增不减（阶段一门槛）。
// - 每次飞行：从 'launch' 随机流判定成败，失败概率 = STARSHIP_FAILURE_P0 / (1 + 经验 / STARSHIP_FAILURE_HALF_FLIGHTS)，
//   经验 = 2027 年以来的飞行数 + “彻底整改”换来的等效飞行数（reliabilityFlights，永久）；发射异常决策选过“加快复飞”
//   之后的几次飞行再乘一个倍数。失败：损失飞船和载荷，停飞 STARSHIP_STAND_DOWN_DAYS，开 'launchAnomaly' 决策。成功：载荷入轨。
// - 在轨加注：项目 orbitalRefueling 完工后做一次演示任务，占 REFUEL_MISSION_FLIGHTS 次不带载荷的飞行（目标船 + 油船），
//   连续都成功则 refuelsDone 加一；中途失败从头再来。
// - 载荷：每次飞行的运力按 manifest 份额分；算力卫星只装 orbital.manifest 里已经造好的（按整颗、按清单顺序），
//   装不满的余量给 Starlink。companies 排在 launch 前面（顺序 2），读 cum.deliveredKg.starlink 的增量。
// - 成本（2.4，全部由 START 推出）：starshipCostPerKgFrom 是对一组输入通用的纯函数；每天按当前的复用次数
//   （解锁前 1，解锁后 maxShipReflights + 1）、发射台数和节奏更新 costPerKg。每次飞行用
//   trySpendExact(spacex, costPerKg × payloadKg, 'launchOps') 付钱，付不出就不飞。
// - 压力 pressure（kg/年）：demand = 待发射的算力卫星质量按 LAUNCH_BACKLOG_CLEAR_DAYS 折年 + 卫星产线的年产质量；
//   supply = 年发射能力 × 单次运力。Starlink 只吃剩余运力，不计入需求。
//
// 【M4 新增的字段】（M4-E 接上；阶段一保持初值，逐位不变）
// - PayloadKg.lunarCargo（地月货运，today / cum 里恒为 0）；payloadClassKg（各类别的单次运力）；cislunarMultiplier（地月一次几架次）。
// - starship.padAnnualCap：每个台的年上限（初值 FAA 上限，新台启用时追加）。
//
// 【M4-E 发射扩张】
// - 年发射能力读 padAnnualCap（padCapAt）：环评扩容项目（launchSiteExpansion）完工时把“当前年上限最低的台”（并列取序号小的）乘
//   LAUNCH_SITE_EXPANSION_MUL；做过扩容的台（padAnnualCap[i] > FAA 上限）在 multiDailyLaunch 节点解锁（techUnlocked 'padCapMultiDaily'）
//   之后，有效上限升到 PAD_ANNUAL_CAP_MULTIDAILY（R-2 双解锁；有效上限每天现算，不写回 padAnnualCap，不另存标志）。
// - 项目 starshipV3 完工：starship.payloadKg = START.spacex.starshipPayloadTarget（200 吨）。阶段 ≥ 2 起每天把 payloadClassKg 的两类
//   都同步成当前 payloadKg（地月货运用同一型号的飞船，单次运力 = payloadKg；阶段一保持地基初值，逐位不变）。
// - 地月货运：发射计划 manifest.lunarCargo 是每次飞行运力里分给月面的份额。每次飞行分到的运力 = payloadKg × 份额，除以
//   cislunarMultiplier（= LUNAR_CARGO_FLIGHTS_PER_DELIVERY × techEffect('cislunarMultiplier')，一次送到月面要几架次）后记进
//   today / cum.deliveredKg.lunarCargo（送到月面的 kg）；失败的同口径记 lostKg.lunarCargo。lunarCargo 不进 orbitalCompute 的质量账。

import {
  ANOMALY_EXPEDITE_COST_FLIGHTS, ANOMALY_EXPEDITE_RISK_MULT, ANOMALY_EXPEDITE_STANDDOWN_FACTOR,
  ANOMALY_OVERHAUL_LEARNING_FLIGHTS, ANOMALY_OVERHAUL_STANDDOWN_FACTOR, ANOMALY_RISK_FLIGHTS, DAYS_PER_YEAR,
  LAUNCH_BACKLOG_CLEAR_DAYS, LAUNCH_MANIFEST_START, LAUNCH_SITE_EXPANSION_MUL, LUNAR_CARGO_FLIGHTS_PER_DELIVERY, PAD_ANNUAL_CAP_MULTIDAILY,
  PAD_TURNAROUND_DAYS_REUSE, PHASE1_SHIP_REFLIGHTS,
  REFUEL_MISSION_FLIGHTS, STARSHIP_BUILD_DAYS, STARSHIP_BUILD_SLOTS, STARSHIP_FAILURE_HALF_FLIGHTS, STARSHIP_FAILURE_P0,
  STARSHIP_MAX_FLIGHTS, STARSHIP_SPARE_VEHICLES, STARSHIP_STAND_DOWN_DAYS, STARSHIP_START_BOOSTERS, STARSHIP_START_SHIPS,
  STARSHIP_VEHICLE_TURNAROUND_DAYS,
} from '../data/balance';
import { START } from '../data/start2027';
import { launchCostPerKg, type LaunchCostParams } from './physics';
import { makePressure, type Pressure } from './ids';
import { chance } from './random';
import { formatUsdZh, trySpendExact } from './economy';
import { logEvent, openDecision } from './events';
import { formatGameDate } from './calendar';
import { manifestKg } from './orbital';
import { techEffect, techUnlocked } from './tech';
import type { ActionResult, LaunchAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** 载荷类别。质量守恒只追踪 orbitalCompute。lunarCargo（M4-E）是地月货运，不进 orbitalCompute 的质量账；阶段一恒为 0。 */
export interface PayloadKg {
  orbitalCompute: number;
  starlink: number;
  lunarCargo: number;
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
    /** 下一次可以发射的日子（发射台周转；可以是小数，用来累积节奏）。 */
    nextFlightDay: number;
    /** 还有一次在轨加注演示任务要飞。 */
    refuelDemoPending: boolean;
    /** 当前加注任务里已经成功的飞行次数。 */
    refuelMissionFlights: number;
    /** 发射异常决策选“加快复飞”之后的失败概率倍数，以及还剩几次飞行有效。 */
    riskMult: number;
    riskFlightsLeft: number;
    /** “彻底整改”换来的等效飞行经验（次）：加在失败概率的学习曲线上，只增不减。 */
    reliabilityFlights: number;
    /**
     * （M4）每个发射台的年飞行上限，次/年，下标同发射台顺序（长度 = pads）。初值是 FAA 上限 padFaaCap(i)，新台启用时追加；
     * 环评扩容项目和 multiDailyLaunch 节点会提高它（见文件头）；没提高的台等于 padFaaCap。
     */
    padAnnualCap: number[];
  };
  falcon: {
    flightsPerYear: number;
    /** 内部成本，美元/kg（START）。 */
    costPerKg: number;
  };
  /** 发射计划：Starship 运力在三类载荷之间的份额，之和为 1（lunarCargo 是 M4-E 加的地月货运份额，阶段 ≥ 3 才能设成正数；类型上可选只是为了不逼旧测试改，缺省按 0 读，initLaunch 和迁移都写 0）。 */
  manifest: { orbitalCompute: number; starlink: number; lunarCargo?: number };
  /** 发件箱：当天。 */
  today: { flights: number; deliveredKg: PayloadKg; lostKg: PayloadKg };
  /** 2027 年以来的累计。 */
  cum: { deliveredKg: PayloadKg; lostKg: PayloadKg };
  /** 当前 Starship 入轨成本，美元/kg（每天按已验证的复用次数、发射台数和节奏更新）。 */
  costPerKg: number;
  /** （M4）各载荷类别的单次运力，kg：算力卫星 = starship.payloadKg（迁移时取存档里的值），地月货运阶段二起同步成 payloadKg（阶段一为 0）。M4-E 维护。 */
  payloadClassKg: { orbitalCompute: number; lunarCargo: number };
  /** （M4）地月货运：一次送到月面要几次 Starship 飞行（含加注），初值 LUNAR_CARGO_FLIGHTS_PER_DELIVERY。M4-E 维护。 */
  cislunarMultiplier: number;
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
  const zero = (): PayloadKg => ({ orbitalCompute: 0, starlink: 0, lunarCargo: 0 });
  const padAnnualCap: number[] = [];
  for (let i = 0; i < X.starshipPads.value; i++) padAnnualCap.push(padFaaCap(i));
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
      refuelDemoPending: false,
      refuelMissionFlights: 0,
      riskMult: 1,
      riskFlightsLeft: 0,
      reliabilityFlights: 0,
      padAnnualCap,
    },
    falcon: { flightsPerYear: X.falconLaunchesPerYear.value, costPerKg: X.falconInternalCostPerKg.value },
    manifest: { ...LAUNCH_MANIFEST_START },
    today: { flights: 0, deliveredKg: zero(), lostKg: zero() },
    cum: { deliveredKg: zero(), lostKg: zero() },
    costPerKg: X.starshipCostPerKg.value,
    payloadClassKg: { orbitalCompute: starshipPayloadKg(), lunarCargo: 0 },
    cislunarMultiplier: LUNAR_CARGO_FLIGHTS_PER_DELIVERY,
    pressure: makePressure(),
  };
}

// ============================================================================
// 成本（纯函数）
// ============================================================================

/** 入轨成本公式的一组输入（2.4）。第三波用 Falcon 9 的数据回测时换一组输入即可。 */
export interface StarshipCostInputs {
  /** 整箭造价 V，美元。 */
  vehicleCostUsd: number;
  /** 复用次数 N（每套箭体飞几次；≥ 1）。 */
  reuses: number;
  /** 每次翻修成本占整箭造价的比例。 */
  refurbFraction: number;
  /** 每次飞行的推进剂成本，美元。 */
  propellantUsdPerFlight: number;
  /** 每个发射台每年的固定成本 F，美元/年。 */
  padFixedUsdPerYear: number;
  /** 发射台数。 */
  pads: number;
  /** 年飞行次数（全部发射台合计）。 */
  flightsPerYear: number;
  /** 单次运力，kg。 */
  payloadKg: number;
}

/** 每 kg 入轨成本 = (V / N + 翻修 + 推进剂 + F × 发射台数 / 年飞行次数) / 运力（走 physics.launchCostPerKg）。 */
export function starshipCostPerKgFrom(i: StarshipCostInputs): number {
  return launchCostPerKg({
    vehicleCost: i.vehicleCostUsd,
    reuses: Math.max(1, i.reuses),
    refurbCost: i.refurbFraction * i.vehicleCostUsd,
    propellantCost: i.propellantUsdPerFlight,
    opsCost: (i.padFixedUsdPerYear * i.pads) / i.flightsPerYear,
    payloadKg: i.payloadKg,
  });
}

/** 每次飞行的成本，美元。 */
export function starshipFlightCostFrom(i: StarshipCostInputs): number {
  return starshipCostPerKgFrom(i) * i.payloadKg;
}

/** 每次飞行的推进剂成本，美元 = 论文的推进剂地板（美元/kg）× 论文的运力（200 吨）。 */
export function starshipPropellantUsdPerFlight(): number {
  return START.engineering.launchCostPropellantFloor.value * START.spacex.starshipPayloadTarget.value;
}

/**
 * 每个发射台每年的固定成本 F，由起点反推：(每次成本 − V − 翻修 − 推进剂) × 起点年飞行次数 / 起点发射台数，
 * 使起点（不复用、1 个台、一年 6 飞）的每次成本正好等于 START 的约 1 亿美元。
 */
export function starshipPadFixedUsdPerYear(): number {
  const X = START.spacex;
  const V = X.starshipVehicleCost.value;
  const perFlightVariable = V + START.engineering.launchRefurbishFraction.value * V + starshipPropellantUsdPerFlight();
  return ((X.starshipCostPerFlight.value - perFlightVariable) * X.starshipFlightsPerYear.value) / X.starshipPads.value;
}

/** 起点节奏下 Starship 每年的飞行支出，美元/年（现实里已经含在 SpaceX 起点的经营成本里；companies 据此扣掉，避免重复计）。 */
export function starshipStartFlightSpendPerYear(): number {
  return START.spacex.starshipFlightsPerYear.value * START.spacex.starshipCostPerFlight.value;
}

/** 起点的成本输入（N = 1、START 的发射台数、年飞行次数和运力）。 */
export function starshipStartCostInputs(): StarshipCostInputs {
  const X = START.spacex;
  return {
    vehicleCostUsd: X.starshipVehicleCost.value,
    reuses: 1,
    refurbFraction: START.engineering.launchRefurbishFraction.value,
    propellantUsdPerFlight: starshipPropellantUsdPerFlight(),
    padFixedUsdPerYear: starshipPadFixedUsdPerYear(),
    pads: X.starshipPads.value,
    flightsPerYear: X.starshipFlightsPerYear.value,
    payloadKg: starshipPayloadKg(),
  };
}

/** 复用 N 次时的 Starship 入轨成本，美元/kg；其余输入默认取起点值，可以部分覆盖。 */
export function starshipCostPerKgAt(reuses: number, over: Partial<StarshipCostInputs> = {}): number {
  return starshipCostPerKgFrom({ ...starshipStartCostInputs(), ...over, reuses });
}

// 每日更新成本用的常量与共用参数对象（热路径不分配）。
const V_COST = START.spacex.starshipVehicleCost.value;
const REFURB_COST = START.engineering.launchRefurbishFraction.value * V_COST;
const PROP_COST = starshipPropellantUsdPerFlight();
const PAD_FIXED = starshipPadFixedUsdPerYear();
const COST_P: LaunchCostParams = { vehicleCost: V_COST, reuses: 1, refurbCost: REFURB_COST, propellantCost: PROP_COST, opsCost: 0, payloadKg: 1 };

/** 当前已经验证过的复用次数 N：复飞解锁前 1，解锁后 maxShipReflights + 1（不超过设计上限）。 */
export function verifiedReuses(s: GameState): number {
  const st = s.launch.starship;
  return st.reflightUnlocked ? Math.min(STARSHIP_MAX_FLIGHTS, st.maxShipReflights + 1) : 1;
}

/** 当前每 kg 入轨成本（不分配内存）。flightsPerYear ≤ 0 时按发射台能力摊固定成本。 */
function currentCostPerKg(s: GameState, flightsPerYear: number): number {
  const st = s.launch.starship;
  const f = flightsPerYear > 0 ? flightsPerYear : Math.max(1, starshipFlightsPerYearCap(s));
  COST_P.reuses = verifiedReuses(s);
  COST_P.opsCost = (PAD_FIXED * st.pads) / f;
  COST_P.payloadKg = st.payloadKg;
  return launchCostPerKg(COST_P) * techEffect(s, 'flightCost');
}

// ============================================================================
// 纯查询
// ============================================================================

/** 单个发射台的最短周转，天：复飞解锁前由 START 的年飞行次数和发射台数推出，解锁后为 PAD_TURNAROUND_DAYS_REUSE。 */
export function padTurnaroundDays(s: GameState): number {
  const X = START.spacex;
  const base = s.launch.starship.reflightUnlocked
    ? PAD_TURNAROUND_DAYS_REUSE
    : DAYS_PER_YEAR / (X.starshipFlightsPerYear.value / X.starshipPads.value);
  return base * techEffect(s, 'padTurnaround');
}

/** 第 i 个发射台（从 0 起）的 FAA 年上限：第 1 个是 Starbase，之后按 LC-39A。 */
export function padFaaCap(i: number): number {
  return i === 0 ? START.spacex.starshipFaaCapStarbase.value : START.spacex.starshipFaaCapLc39a.value;
}

/**
 * 第 i 个发射台现在的有效年上限（次/年）：读 padAnnualCap；做过环评扩容（padAnnualCap > FAA 上限）的台在
 * multiDailyLaunch 节点解锁后升到 PAD_ANNUAL_CAP_MULTIDAILY（R-2 双解锁）。
 */
export function padCapAt(s: GameState, i: number): number {
  const faa = padFaaCap(i);
  const base = s.launch.starship.padAnnualCap[i] ?? faa;   // 台数被直接改过而没追加时，按 FAA 上限算
  if (base > faa && base < PAD_ANNUAL_CAP_MULTIDAILY && techUnlocked(s, 'padCapMultiDaily')) return PAD_ANNUAL_CAP_MULTIDAILY;
  return base;
}

/** 年发射能力上限（次/年）= Σ 每个台 min(364 / 周转, 该台的有效年上限)。不含机队和停飞的限制。 */
export function starshipFlightsPerYearCap(s: GameState): number {
  const perPad = DAYS_PER_YEAR / padTurnaroundDays(s);
  let cap = 0;
  for (let i = 0; i < s.launch.starship.pads; i++) { const f = padCapAt(s, i); cap += perPad < f ? perPad : f; }
  return cap;
}

/** 实际的计划节奏（次/年）= min(计划, 发射台能力)。 */
export function starshipFlightRate(s: GameState): number {
  const t = s.launch.starship.targetFlightsPerYear, c = starshipFlightsPerYearCap(s);
  return t < c ? t : c;
}

/**
 * 机队现在撑得起的年飞行次数（界面用，不分配内存）：已经造好的飞船和助推器（含检修中的）里少的那一种 ×
 * 每艘一年能飞的次数（364 / 检修周转）；在造的不算。复飞解锁前飞船每飞一次消耗一艘，飞船那一头按造船的速度算
 *（同时在造的上限 / 工期）。计划节奏高于这个数时，实际飞行要等在造的箭体到位。
 */
export function starshipFleetFlightsPerYear(s: GameState): number {
  const st = s.launch.starship;
  let ships = 0, boosters = 0;
  for (let i = 0; i < st.vehicles.length; i++) {
    const v = st.vehicles[i];
    if (v.status !== 'ready') continue;
    if (v.kind === 'ship') ships++; else boosters++;
  }
  const perVehicle = DAYS_PER_YEAR / STARSHIP_VEHICLE_TURNAROUND_DAYS;
  const shipRate = st.reflightUnlocked ? ships * perVehicle : (STARSHIP_BUILD_SLOTS * DAYS_PER_YEAR) / STARSHIP_BUILD_DAYS;
  const boosterRate = boosters * perVehicle;
  return shipRate < boosterRate ? shipRate : boosterRate;
}

/** 学习曲线上的失败概率（不含“加快复飞”的临时倍数）：extraFlights 是在现有经验之外再加的等效飞行数。 */
export function starshipBaseFailureP(s: GameState, extraFlights = 0): number {
  const st = s.launch.starship;
  return (STARSHIP_FAILURE_P0 / (1 + (st.flightsGame + st.reliabilityFlights + extraFlights) / STARSHIP_FAILURE_HALF_FLIGHTS)) * techEffect(s, 'launchFailure');
}

/** 下一次飞行的失败概率。 */
export function starshipFailureP(s: GameState): number {
  const st = s.launch.starship;
  const p = starshipBaseFailureP(s) * (st.riskFlightsLeft > 0 ? st.riskMult : 1);
  return p > 1 ? 1 : p;
}

/**
 * 这次飞行最多能装多少 kg 算力卫星：按清单顺序、整颗装，跳过今天已经装走的（今天已入轨 + 已损失的质量），
 * 不超过 capKg。不分配内存。
 */
export function loadableComputeKg(s: GameState, capKg: number): number {
  if (!(capKg > 0)) return 0;
  const items = s.orbital.manifest;
  let skip = s.launch.today.deliveredKg.orbitalCompute + s.launch.today.lostKg.orbitalCompute;
  let cap = capKg, loaded = 0;
  for (let i = 0; i < items.length; i++) {
    const m = items[i].spec.massKg;
    const itemKg = items[i].count * m;
    if (skip >= itemKg * (1 - 1e-12)) { skip -= itemKg; if (skip < 0) skip = 0; continue; }
    const avail = itemKg - skip;
    skip = 0;
    const room = Math.floor(cap / m + 1e-9);
    if (room <= 0) break;
    const have = Math.floor(avail / m + 1e-9);
    const n = have < room ? have : room;
    if (n > 0) { loaded += n * m; cap -= n * m; }
  }
  return loaded;
}

// ============================================================================
// 每日步进
// ============================================================================

function clearPayload(p: PayloadKg): void { p.orbitalCompute = 0; p.starlink = 0; p.lunarCargo = 0; }

function removeVehicle(st: LaunchState['starship'], v: Vehicle): void {
  const i = st.vehicles.indexOf(v);
  if (i >= 0) st.vehicles.splice(i, 1);
}

/** 可用的箭体里飞得最多的一艘（冲复飞纪录）；没有返回 null。 */
function pickVehicle(st: LaunchState['starship'], kind: 'ship' | 'booster', day: number): Vehicle | null {
  let best: Vehicle | null = null;
  for (let i = 0; i < st.vehicles.length; i++) {
    const v = st.vehicles[i];
    if (v.kind !== kind || v.status !== 'ready' || v.readyDay > day) continue;
    if (best === null || v.flights > best.flights) best = v;
  }
  return best;
}

/** 完工效果：复飞、加注、发射台。 */
function applyCompletions(s: GameState): void {
  const ids = s.projects.completedToday;
  if (ids.length === 0) return;
  const st = s.launch.starship;
  for (let k = 0; k < ids.length; k++) {
    const p = s.projects.list.find((x) => x.id === ids[k]);
    if (!p) continue;
    switch (p.template) {
      case 'starshipReflight':
        if (!st.reflightUnlocked) {
          st.reflightUnlocked = true;
          logEvent(s, 'launch', `飞船复飞解锁：以后的飞船回收再飞，发射台周转缩到 ${PAD_TURNAROUND_DAYS_REUSE} 天，入轨成本随复飞次数下降`, 'good');
        }
        break;
      case 'orbitalRefueling':
        if (!st.refuelUnlocked) {
          st.refuelUnlocked = true;
          st.refuelDemoPending = true;
          st.refuelMissionFlights = 0;
          logEvent(s, 'launch', `在轨加注具备条件：接下来 ${REFUEL_MISSION_FLIGHTS} 次飞行做船对船加注演示，不带载荷`, 'good');
        }
        break;
      case 'launchPad':
        st.pads++;
        st.padAnnualCap.push(padFaaCap(st.pads - 1));
        logEvent(s, 'launch', `第 ${st.pads} 个 Starship 发射台启用（FAA 年上限 ${padFaaCap(st.pads - 1)} 次）`, 'good');
        break;
      case 'starshipV3': {
        const target = START.spacex.starshipPayloadTarget.value;
        if (target > st.payloadKg) {
          st.payloadKg = target;
          syncPayloadClasses(s);
          logEvent(s, 'launch', `Starship V3 投入使用：单次运力升到 ${fmtTon(target)}`, 'good');
        }
        break;
      }
      case 'launchSiteExpansion': {
        // 作用在当前年上限最低的台（并列取序号小的）：各台轮流扩容，不会把一个台堆到顶。
        let best = 0;
        for (let i = 1; i < st.padAnnualCap.length; i++) if (st.padAnnualCap[i] < st.padAnnualCap[best]) best = i;
        if (st.padAnnualCap.length > 0) {
          st.padAnnualCap[best] *= LAUNCH_SITE_EXPANSION_MUL;
          logEvent(s, 'launch', `第 ${best + 1} 个发射台环评扩容：年上限升到 ${+st.padAnnualCap[best].toFixed(1)} 次`, 'good');
        }
        break;
      }
      default: break;
    }
  }
}

/** 阶段 ≥ 2：各载荷类别的单次运力跟着 payloadKg（地月货运用同一型号飞船）。阶段一不动（保持地基初值）。 */
function syncPayloadClasses(s: GameState): void {
  if (s.phase.current < 2) return;
  const L = s.launch;
  L.payloadClassKg.orbitalCompute = L.starship.payloadKg;
  L.payloadClassKg.lunarCargo = L.starship.payloadKg;
}

/** 机队维护：建成的转为可用；不够就开造（不分配内存，开造时除外）。 */
function maintainFleet(s: GameState, rate: number): void {
  const st = s.launch.starship;
  let ships = 0, boosters = 0, shipsBuilding = 0, boostersBuilding = 0;
  for (let i = 0; i < st.vehicles.length; i++) {
    const v = st.vehicles[i];
    if (v.status === 'building' && v.readyDay <= s.day) v.status = 'ready';
    if (v.status !== 'building' && v.status !== 'ready') continue;
    if (v.kind === 'ship') { ships++; if (v.status === 'building') shipsBuilding++; }
    else { boosters++; if (v.status === 'building') boostersBuilding++; }
  }
  if (rate <= 0) return;
  const shipCycle = st.reflightUnlocked ? STARSHIP_VEHICLE_TURNAROUND_DAYS : STARSHIP_BUILD_DAYS;
  const wantShips = Math.ceil((rate * shipCycle) / DAYS_PER_YEAR) + STARSHIP_SPARE_VEHICLES;
  const wantBoosters = Math.ceil((rate * STARSHIP_VEHICLE_TURNAROUND_DAYS) / DAYS_PER_YEAR) + STARSHIP_SPARE_VEHICLES;
  while (ships < wantShips && shipsBuilding < STARSHIP_BUILD_SLOTS) {
    st.vehicles.push({ id: `s${st.nextVehicleId++}`, kind: 'ship', flights: 0, status: 'building', readyDay: s.day + STARSHIP_BUILD_DAYS });
    ships++; shipsBuilding++;
  }
  while (boosters < wantBoosters && boostersBuilding < STARSHIP_BUILD_SLOTS) {
    st.vehicles.push({ id: `b${st.nextVehicleId++}`, kind: 'booster', flights: 0, status: 'building', readyDay: s.day + STARSHIP_BUILD_DAYS });
    boosters++; boostersBuilding++;
  }
}

function fmtTon(kg: number): string {
  return `${+(kg / 1000).toFixed(1)} 吨`;
}

function openAnomalyDecision(s: GameState, ship: Vehicle, refuel: boolean, lostCompute: number, lostStarlink: number): void {
  const st = s.launch.starship;
  const expediteCost = ANOMALY_EXPEDITE_COST_FLIGHTS * s.launch.costPerKg * st.payloadKg;
  const pNext = starshipBaseFailureP(s);
  const pOverhaul = starshipBaseFailureP(s, ANOMALY_OVERHAUL_LEARNING_FLIGHTS);
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  const lost = refuel
    ? '这是一次加注演示飞行，演示要从头再来。'
    : `损失载荷：在轨载荷 ${fmtTon(lostCompute)}（算力卫星、计算套件、SPS 套件）、Starlink ${fmtTon(lostStarlink)}。`;
  openDecision(s, {
    kind: 'launchAnomaly',
    title: `Starship 飞行失败（飞船 ${ship.id}）`,
    body: `2027 年以来第 ${st.flightsGame} 次飞行失败，累计失败 ${st.failures} 次。${lost}`
      + `按常规停飞调查 ${STARSHIP_STAND_DOWN_DAYS} 天。正常情况下下一次飞行的失败概率约 ${pct(pNext)}。`,
    options: [
      { id: 'investigate', label: '按常规调查', detail: `停飞 ${STARSHIP_STAND_DOWN_DAYS} 天，之后照常飞。` },
      {
        id: 'expedite', label: '加钱加快复飞',
        detail: `多花约 ${formatUsdZh(expediteCost)}，停飞缩到 ${Math.round(STARSHIP_STAND_DOWN_DAYS * ANOMALY_EXPEDITE_STANDDOWN_FACTOR)} 天；`
          + `但之后 ${ANOMALY_RISK_FLIGHTS} 次飞行的失败概率翻到 ${ANOMALY_EXPEDITE_RISK_MULT} 倍（约 ${pct(Math.min(1, pNext * ANOMALY_EXPEDITE_RISK_MULT))}）。`,
      },
      {
        id: 'overhaul', label: '彻底整改',
        detail: `停飞延长到 ${Math.round(STARSHIP_STAND_DOWN_DAYS * ANOMALY_OVERHAUL_STANDDOWN_FACTOR)} 天；`
          + `可靠性相当于多攒 ${ANOMALY_OVERHAUL_LEARNING_FLIGHTS} 次飞行的经验：失败概率从 ${pct(pNext)} 降到约 ${pct(pOverhaul)}，以后一直按更低的曲线走。`,
      },
    ],
    defaultOptionId: 'investigate',
    ref: ship.id,
  });
}

/** 飞一次（钱已经付过）。返回 false 表示失败。 */
function fly(s: GameState, ship: Vehicle, booster: Vehicle): boolean {
  const L = s.launch, st = L.starship;
  const refuel = st.refuelDemoPending;
  let computeKg = 0, starlinkKg = 0, lunarKg = 0;
  if (!refuel) {
    computeKg = loadableComputeKg(s, st.payloadKg * L.manifest.orbitalCompute);
    // 地月货运：分到的运力 ÷ 架次倍数 = 送到月面的 kg（lunarCargo 缺省或 0 时不进这一支，阶段一逐位不变）。
    const lc = L.manifest.lunarCargo ?? 0;
    if (lc > 0) lunarKg = (L.payloadClassKg.lunarCargo * lc) / L.cislunarMultiplier;
    starlinkKg = st.payloadKg - computeKg - (lc > 0 ? L.payloadClassKg.lunarCargo * lc : 0);
    if (starlinkKg < 0) starlinkKg = 0;
  }
  const failed = chance(s.rng, 'launch', starshipFailureP(s));
  if (st.riskFlightsLeft > 0) { st.riskFlightsLeft--; if (st.riskFlightsLeft === 0) st.riskMult = 1; }
  st.flightsGame++;
  st.flightsTotal++;
  L.today.flights++;
  booster.flights++;
  if (booster.flights >= STARSHIP_MAX_FLIGHTS) removeVehicle(st, booster);
  else booster.readyDay = s.day + STARSHIP_VEHICLE_TURNAROUND_DAYS;

  if (failed) {
    st.failures++;
    ship.flights++;
    ship.status = 'lost';
    removeVehicle(st, ship);
    if (refuel) st.refuelMissionFlights = 0;
    L.today.lostKg.orbitalCompute += computeKg; L.today.lostKg.starlink += starlinkKg;
    L.cum.lostKg.orbitalCompute += computeKg; L.cum.lostKg.starlink += starlinkKg;
    L.today.lostKg.lunarCargo += lunarKg; L.cum.lostKg.lunarCargo += lunarKg;
    st.standDownUntil = s.day + STARSHIP_STAND_DOWN_DAYS;
    st.nextFlightDay = st.standDownUntil;
    logEvent(s, 'launch', `Starship 飞行失败，飞船 ${ship.id} 损失${refuel ? '（加注演示）' : computeKg > 0 ? `，在轨载荷 ${fmtTon(computeKg)} 随之损失` : ''}；停飞调查`, 'bad');
    openAnomalyDecision(s, ship, refuel, computeKg, starlinkKg);
    return false;
  }

  L.today.deliveredKg.orbitalCompute += computeKg; L.today.deliveredKg.starlink += starlinkKg;
  L.cum.deliveredKg.orbitalCompute += computeKg; L.cum.deliveredKg.starlink += starlinkKg;
  L.today.deliveredKg.lunarCargo += lunarKg; L.cum.deliveredKg.lunarCargo += lunarKg;
  ship.flights++;
  if (st.reflightUnlocked) {
    const r = ship.flights - 1;
    if (r > st.maxShipReflights) {
      st.maxShipReflights = r;
      if (r <= PHASE1_SHIP_REFLIGHTS) logEvent(s, 'launch', `飞船 ${ship.id} 第 ${r} 次复飞成功（单船复飞纪录）`, 'good');
    }
    if (ship.flights >= STARSHIP_MAX_FLIGHTS) { ship.status = 'retired'; removeVehicle(st, ship); }
    else ship.readyDay = s.day + STARSHIP_VEHICLE_TURNAROUND_DAYS;
  } else {
    ship.status = 'retired';
    removeVehicle(st, ship);
  }
  if (refuel) {
    st.refuelMissionFlights++;
    if (st.refuelMissionFlights >= REFUEL_MISSION_FLIGHTS) {
      st.refuelsDone++;
      st.refuelDemoPending = false;
      st.refuelMissionFlights = 0;
      logEvent(s, 'launch', `在轨加注演示成功：两艘飞船在轨完成推进剂转移（第 ${st.refuelsDone} 次）`, 'good');
    }
  }
  return true;
}

/** 单日飞行次数的保险上限（节奏再高也不会在一天里无限循环）。 */
const MAX_FLIGHTS_PER_DAY = 64;

/** 每日发射（tick 顺序 6）。 */
export function stepLaunch(s: GameState): void {
  const L = s.launch, st = L.starship, t = L.today;
  t.flights = 0;
  clearPayload(t.deliveredKg);
  clearPayload(t.lostKg);
  applyCompletions(s);
  // 地月一次送到月面要几架次（科技越好越小）；阶段 ≥ 2 起各类别运力跟着 payloadKg。
  L.cislunarMultiplier = LUNAR_CARGO_FLIGHTS_PER_DELIVERY * techEffect(s, 'cislunarMultiplier');
  syncPayloadClasses(s);

  const cap = starshipFlightsPerYearCap(s);
  const rate = st.targetFlightsPerYear < cap ? st.targetFlightsPerYear : cap;
  L.costPerKg = currentCostPerKg(s, rate);
  maintainFleet(s, rate);

  if (rate > 0) {
    const interval = DAYS_PER_YEAR / rate;
    let n = 0;
    while (s.day >= st.nextFlightDay && n < MAX_FLIGHTS_PER_DAY) {
      if (s.day < st.standDownUntil) { st.nextFlightDay = st.standDownUntil; break; }
      const ship = pickVehicle(st, 'ship', s.day), booster = pickVehicle(st, 'booster', s.day);
      if (ship === null || booster === null) { st.nextFlightDay = s.day + 1; break; }
      if (!trySpendExact(s, 'spacex', L.costPerKg * st.payloadKg, 'launchOps')) { st.nextFlightDay = s.day + 1; break; }
      n++;
      const base = st.nextFlightDay < s.day - 1 ? s.day : st.nextFlightDay;
      if (!fly(s, ship, booster)) break;
      st.nextFlightDay = base + interval;
    }
  } else if (st.nextFlightDay < s.day + 1) {
    st.nextFlightDay = s.day + 1;
  }

  // 压力（kg/年）
  const o = s.orbital;
  const prod = o.productionPerYear < o.lineCapacityPerYear ? o.productionPerYear : o.lineCapacityPerYear;
  L.pressure.demand = manifestKg(o) * (DAYS_PER_YEAR / LAUNCH_BACKLOG_CLEAR_DAYS) + prod * o.design.massKg;
  L.pressure.supply = cap * st.payloadKg;
}

// ============================================================================
// 行动与决策
// ============================================================================

/** 发射计划：写入计划年飞行次数和载荷份额（数值已由 actions.ts 做过形状校验）。 */
export function handleLaunchAction(s: GameState, a: LaunchAction): ActionResult {
  // lunarCargo 不传 = 保持原值（现有调用方不用改）。
  const lunar = a.manifest.lunarCargo ?? s.launch.manifest.lunarCargo ?? 0;
  if (lunar > 0 && s.phase.current < 3) return { ok: false, code: 'blocked', message: '地月货运要到阶段三才能分配运力' };
  const sum = a.manifest.orbitalCompute + a.manifest.starlink + lunar;
  if (Math.abs(sum - 1) > 1e-6) return { ok: false, code: 'invalid', message: '载荷份额之和必须是 100%' };
  s.launch.starship.targetFlightsPerYear = a.starshipFlightsPerYear;
  s.launch.manifest = { orbitalCompute: a.manifest.orbitalCompute, starlink: a.manifest.starlink, lunarCargo: lunar };
  return { ok: true };
}

/** 'launchAnomaly' 决策：按常规调查 / 加钱加快复飞 / 彻底整改。 */
export function resolveLaunchDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  const st = s.launch.starship;
  switch (optionId) {
    case 'expedite': {
      const cost = ANOMALY_EXPEDITE_COST_FLIGHTS * s.launch.costPerKg * st.payloadKg;
      if (!trySpendExact(s, 'spacex', cost, 'launchOps')) {
        return { ok: false, code: 'insufficientFunds', message: `现金或发射预算不够，加快复飞要约 ${formatUsdZh(cost)}` };
      }
      st.standDownUntil = d.openedDay + Math.round(STARSHIP_STAND_DOWN_DAYS * ANOMALY_EXPEDITE_STANDDOWN_FACTOR);
      st.nextFlightDay = st.standDownUntil;
      st.riskMult = ANOMALY_EXPEDITE_RISK_MULT;
      st.riskFlightsLeft = ANOMALY_RISK_FLIGHTS;
      logEvent(s, 'launch', `加快复飞：停飞到 ${formatGameDate(st.standDownUntil)}，之后几次飞行风险更高`, 'info');
      return { ok: true };
    }
    case 'overhaul': {
      st.standDownUntil = d.openedDay + Math.round(STARSHIP_STAND_DOWN_DAYS * ANOMALY_OVERHAUL_STANDDOWN_FACTOR);
      st.nextFlightDay = st.standDownUntil;
      st.reliabilityFlights += ANOMALY_OVERHAUL_LEARNING_FLIGHTS;
      logEvent(s, 'launch', `彻底整改：停飞到 ${formatGameDate(st.standDownUntil)}，下一次飞行的失败概率降到约 ${(starshipBaseFailureP(s) * 100).toFixed(1)}%（以后一直按更低的曲线走）`, 'info');
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}
