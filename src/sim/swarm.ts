// swarm.ts — 阶段五：水星与戴森群（M5 设计第 7 节；拍板 Q-2、W-4、W-6；R5 的 R-7、R-8、R-12）。地基 F5 写类型、初值与桩；B5 实现。
//
// 【所有权】切片 state.swarm。只有本文件改写它；舰队 swarm.fleet 的质量、缺陷、轮次只经 replication.ts 的改写接口变（I-9）。
//   share / verify 是玩家设置，本文件直接写（setFleetPlan）。阶段六的计算层也由这支舰队造：split.layers 的产品交给
//   brain.receiveLayerProductKg；C5 的回收 recycleFleet 调 recycleToLayers（经 replication.removeFleetKg）。
//   小行星带交来的水星种子走 receiveBeltSeeds（A5 在小行星带一轮结束时调）。
//
// 【每日】（tick 槽 6d，belt 之后。阶段 < 4 第一行就返回：什么都不做、不抽随机数；阶段四只处理在途种子的到达，阶段五才开第一轮）
//   1. 在途种子到达：ledger.seedKg += kg，replication.addPendingSeeds（下一轮开始时并入舰队）。
//   2. 阶段 ≥ 5：协调档 → 碰撞损失（按当天开始时的面积）→ 耀斑（期望值时钟）→ 一轮到期就结束（交付产品）→ 没在跑就开下一轮 →
//      metrics 重算 → 碰撞提醒（'swarmCollision'）→ 水星抗议（'mercuryOutcry'）。
//
// 【采集面与截获】（设计 7.2；R-12 改过遮挡）
//   每 kg 薄膜的面积 = techEffect('filmWPerKg') / filmArealDensity（m²/kg）。采集薄膜节点“每 kg 发电更多”按“同样的面积更轻”实现
//   （**自行决定**：这样它推截获功率，也就推门槛；电功率 = 截获 × filmEfficiency，只进公开视图与 metrics.generationW）。
//   τ = areaM2 / (4π r²)：采集面总面积对水星轨道球面的比（设计稿的覆盖率 f；光学厚度，可以 > 1），r = 0.387 AU，4π r² ≈ 4.21×10²² m²。
//   截获份额 c(τ, coord) = coord · min(τ, 1) + (1 − coord) · (1 − e^(−τ))：协调为 1 时元件排成不重叠的壳（铺满为止），为 0 时随机摆放、
//   互相遮挡按泊松重叠 1 − e^(−τ)（Wright 2023 的形式，R5 没有核实原文）。设计稿的 shade = K·f·(1 − coord) 在 f → 1 时会超过 1，按 R-12 换成它。
//   capturedW = L☉ × c（收拢期间再乘 1 − SWARM_STORM_SAFE_OUTPUT_LOSS），≤ L☉（I-11）。metrics.coverage = c（被截住的阳光份额，0–1），
//   metrics.opticalDepth = τ，metrics.shadeLoss = 1 − c / τ（互相遮挡掉的那部分面积）。门槛与 K 都用截获（入射）功率（Q-2）。
//   计算环：computeW = min(computeKg × 芯片比功率 × techEffect('satComputeWPerKg'), BRAIN_BEAM_EFF × capturedW)（设计 7.2：采集在内、计算在外，
//   采集面按送电效率供电）。
// 【碰撞】（R-12：Lacki 2025，ApJ 985:191，arXiv 2504.21151，R5 已核实）随机轨道群每个元件的碰撞率 ≈ 2πτ / t_orb（t_orb = r^1.5 年，
//   水星约 26·τ 次/年）。每次碰撞毁掉的面积份额由 SWARM_COLLISION_REF_* 反推（约 3.8%，**自行决定**，见 balance M5-B）；协调只降撞速，损伤 ∝ (1 − coord)²。
//   年损失率 = 碰撞率 × 每次份额 × (1 − coord)²（可以 > 1/年），每天扣 min(1, 它 / 364)；“重排轨道”期间为 0。
//   毁掉的薄膜：collectorKg 与 areaM2 同比例扣，质量从产品账挪进损失账（productKg −= m，lostKg += m；minedKg 不变）。
// 【协调】coord = COORD_BY_AUTONOMY[深空作业的有效自主档] × techEffect('swarmCoordination')，夹到 [0, 1]（设计 7.3）。有效自主档 =
//   oversight.effectiveAutonomy（委托档与进行中各轮锁定档取大）；深空作业因对齐事故停工期间协调为 0（**自行决定**：Grok 停手，群就没人排）。
// 【耀斑】（设计 7.5；R-8）**期望值模型，不抽随机数**（拍板第 7 条二选一，理由见报告）：有采集面时 flareClock 每天加
//   SOLAR_STORM_P_PER_YEAR × (1 AU / r)^flareDistanceExponent / 364，到 1 来一次（减 1）。口径：flareDistanceExponent 是粒子事件**总通量**
//   （fluence）的指数（START 取 2，R5 区间 1.4–2.7）；事件本身是同一批日冕物质抛射，次数不随 r 变，变的是每次的剂量——这里把“每次剂量 × 倍数”
//   折成“等剂量的事件 × 倍数”，因为收拢 / 硬扛的代价都按次结算；峰值通量的指数 2–3.7（R5）只在要算单次最坏剂量时才需要，不用。
//   r = 0.387 AU 时约 3.3 次/年。来了：（M5 二波 DEN 续，调度方）距上一次弹出风暴决策（events.lastStormDecisionDay，与地球轨道太阳风暴
//   共用同一个限频：两种风暴合起来算）不足 FLARE_MIN_GAP_MINUTES 个基础分钟（按当时阶段的流速 × paceScale 折成天）、或者已经有一个风暴决策
//   （任一种）在等，就按常设应对 stormPolicy 自动处理、只记日志；否则开 'solarStorm'（ref = SWARM_FLARE_REF，与 M4 的地球轨道
//   太阳风暴同一个种类，orbital.resolveOrbitalDecision 按 ref 转给 resolveSwarmFlare）。'safe' 收拢 SWARM_STORM_SAFE_DAYS 天（截获打折）；
//   'ride' 采集面损失 SWARM_STORM_RIDE_LOSS（记进损失账）。默认策略选 'safe'（policy.ts 已有）。
// 【一轮】（replication 引擎；设计 7.1）开轮：阶段 ≥ 5、不在重排、水星还有可采的、有工厂。CycleInputs = { autonomy: 深空委托档,
//   powerFactor: 1（不需要送电）, heatMult: max(1, MERCURY_HEAT_MULT × techEffect('mercuryHeat')), matterMult: brain.matterCycleMult(s), vitaminsKg: 0 }。
//   结束：finishCycle（不传产出折扣；水星舰队没有缺陷泛滥的处理，见报告）。产品投入 × split：薄膜 × FILM_YIELD 进采集面，芯片 × CHIP_YIELD 进计算环，
//   计算层 × LAYER_YIELD 交给 brain.receiveLayerProductKg。账：新工厂 + 产品 都是水星的物质（minedKg 加上），产品进 productKg。
//   上限：这一轮新采的超过“可采上限 − 已采”时，新工厂与产品同比例缩到正好填满（多长出来的工厂用 removeFleetKg 拿掉，不算采过），之后不再开轮。
//   舰队质量的增量按 finishCycle 前后的 fleetKg 差算；若比 newKg 少（DFX 若改成坏工厂报废），差额记进损失账（scrapLostKg），账总能对上。
// 【可采口径】（R-7，W-6；B5 定）**拆整颗水星，含铁核**：沿用 START 的 mercuryMinableShare = 0.8（最后 20% 的深核视为游戏时限外）。
//   难度随深度上升由 C5 的 matterCycleMult（枯竭倍数 1 / (1 − (已采/上限)²)）给；已采越过幔加壳（水星质量 × (1 − mercuryCoreMassShare) ≈ 0.26）
//   时记一条“开始拆铁核”的日志，公开视图给出这条线。理由见报告（只采硅酸盐的 8.6×10²² kg 不够造一层 398 K 的计算层）。
// 【种子】内侧（1 AU → 0.387 AU 霍曼约 105 天，MERCURY_SEED_USD_PER_KG 美元/kg，记 SpaceX 'opex'）；小行星带（2.7 → 0.387 AU 约 349 天，
//   来源是小行星带舰队的 split.mercurySeeds，A5 调 receiveBeltSeeds；行动 launchMercurySeeds 的 from = 'belt' 拒绝并指向小行星带的配比）。
//   要 mercuryMining 标志或预研完 planetaryMining。最多 DEEPSPACE_SHIPMENTS_MAX 批，满了并进最后一批（到达日取晚的）。
// 【信息边界】一轮的结束日（隐藏的 T）不进公开视图、日志、决策文案：开轮日志只写公开后验的 80% 区间，结束日志写实际用时（结束时公开）。
// 随机流：不自己抽（一轮用时在 'replication'，startCycle 里抽）。

import {
  BRAIN_BEAM_EFF, BRAIN_RECYCLE_YIELD, CHIP_YIELD, COORD_BY_AUTONOMY, DAYS_PER_YEAR, DEEPSPACE_SHIPMENTS_MAX, FILM_YIELD,
  FLARE_MIN_GAP_MINUTES, LAYER_YIELD, MERCURY_HEAT_MULT, MERCURY_OUTCRY_CONCEDE_CREDIBILITY, MERCURY_OUTCRY_MIN_VERIFY,
  MERCURY_OUTCRY_MINED_SHARE, MERCURY_OUTCRY_PUSH_CREDIBILITY, MERCURY_SEED_USD_PER_KG, PHASE5_CAPTURED_W, SOLAR_STORM_P_PER_YEAR,
  SWARM_COLLISION_ALERT, SWARM_COLLISION_REALERT_MULT, SWARM_COLLISION_REF_COVERAGE, SWARM_COLLISION_REF_LOSS_PER_YEAR,
  SWARM_REORDER_DAYS, SWARM_STORM_RIDE_LOSS, SWARM_STORM_SAFE_DAYS, SWARM_STORM_SAFE_OUTPUT_LOSS,
} from '../data/balance';
import { START } from '../data/start2027';
import { matterCycleMult, receiveLayerProductKg } from './brain';
import { formatUsdZh, trySpendExact } from './economy';
import {
  decisionOfKindWaiting, lastStormDecisionDay, logEvent, markStormDecisionDay, openDecision,
  type Decision, type DecisionDraft, type DecisionOption,
} from './events';
import { domainStalled, domainUnavailableReason, effectiveAutonomy, handleOversightAction, type Autonomy } from './oversight';
import { daysForMinutes } from './pacing';
import {
  ASTEROID_BELT_CENTER_AU, hohmannHalfPeriodDays, MERCURY_MASS_KG, MERCURY_SEMI_MAJOR_AXIS_AU, shellAreaM2, SOLAR_LUMINOSITY_W,
} from './physics';
import { adjustCredibility } from './projects';
import {
  addPendingSeeds, currentPosterior, cycleDueToday, cyclePredictiveInterval, finishCycle, fleetPublicView, initFleet, knownMultOf,
  knownMultParts, removeFleetKg, startCycle, type CycleInputs, type Fleet, type FleetPublicView, type KnownMultPart,
} from './replication';
import { techEffect, techUnlocked } from './tech';
import type { ActionResult, SwarmAction } from './actions';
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

/** 水星舰队停下的原因（'none' = 在跑或没有工厂）：还没到阶段五、重排轨道、水星可采的采完了。 */
export type SwarmWait = 'none' | 'phase' | 'reorder' | 'matter';
/** 碰撞提醒：没有 / 开着 / 回答过（损失再翻 SWARM_COLLISION_REALERT_MULT 倍才再问；降回警戒线以下重新武装）。 */
export type SwarmCollisionAlarm = 'none' | 'open' | 'quiet';
/** 拆水星的舆论：还没开 / 开着 / 让步了 / 硬推了。 */
export type MercuryOutcryState = 'unasked' | 'open' | 'conceded' | 'pushed';

export interface SwarmMetrics {
  /** 被采集面截住的阳光份额，0–1（扣掉互相遮挡；设计稿“覆盖率”的物理口径）。 */
  coverage: number;
  /** 截获的太阳功率，W（入射到采集面上、扣掉遮挡；阶段五门槛读它，≤ SOLAR_LUMINOSITY_W）。 */
  capturedW: number;
  /** 遮挡损失的份额，0–1（1 − coverage / τ）。 */
  shadeLoss: number;
  /** 碰撞造成的年损失率，1/年。 */
  collisionLossPerYear: number;
  /** 协调档，0–1。 */
  coordination: number;
  /** 光学厚度 τ = 采集面总面积 ÷ 水星轨道球面（设计稿的 f；可以 > 1）。 */
  opticalDepth: number;
  /** 采集面的电功率，W = 截获 × filmEfficiency（展示）。 */
  generationW: number;
}

/** 累计量（报告与公开视图用）。 */
export interface SwarmCum {
  /** 损失账的分项，kg：碰撞、耀斑、回收的损耗（1 − BRAIN_RECYCLE_YIELD）、坏工厂报废（见文件头「一轮」）。之和 = ledger.lostKg。 */
  collisionLostKg: number;
  flareLostKg: number;
  recycleLostKg: number;
  scrapLostKg: number;
  /** 耀斑次数、其中开了决策的次数。 */
  flares: number;
  flareAsks: number;
  /** 发出的种子，kg：内侧（与花的钱）、小行星带。 */
  innerSeedsKg: number;
  innerSeedsUsd: number;
  beltSeedsKg: number;
  /** 铺开过的薄膜，kg（含后来损失的）。 */
  filmKg: number;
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
  /** 质量账：到达的种子、交付的全部产品（扣掉后来损失的）、损失，kg（I-12 用）。 */
  ledger: { seedKg: number; productKg: number; lostKg: number };
  /** 设置：耀斑来时的处理。 */
  stormPolicy: StormPolicy;
  metrics: SwarmMetrics;
  /** 采集面薄膜的质量，kg（碰撞、耀斑与 areaM2 同比例扣）。 */
  collectorKg: number;
  /** 外侧计算环的质量，kg。 */
  computeKg: number;
  /** 交给计算层的产品累计（含回收），kg。 */
  layersKg: number;
  /** 舰队停下的原因（只用来在变化时记日志）。 */
  wait: SwarmWait;
  /** 收拢姿态到哪天为止（不含这天）；没有为 0。 */
  stowUntilDay: number;
  /** 重排轨道到哪天为止（不含这天）；没有为 0。 */
  reorderUntilDay: number;
  /** 耀斑的期望值时钟，[0, 1)。 */
  flareClock: number;
  /** 上一个耀斑决策开的日子；没有为 -1。 */
  lastFlareAskDay: number;
  collisionAlarm: SwarmCollisionAlarm;
  /** 上次回答碰撞提醒时的年损失率（不低于 SWARM_COLLISION_ALERT）。 */
  collisionQuietRate: number;
  outcry: MercuryOutcryState;
  cum: SwarmCum;
}

export function initSwarm(_ctx?: InitContext): SwarmState {
  return {
    fleet: initFleet(),
    seeds: [],
    split: { collectors: 1, compute: 0, layers: 0 },
    areaM2: 0, computeW: 0, minedKg: 0,
    ledger: { seedKg: 0, productKg: 0, lostKg: 0 },
    stormPolicy: 'stow',
    metrics: { coverage: 0, capturedW: 0, shadeLoss: 0, collisionLossPerYear: 0, coordination: 0, opticalDepth: 0, generationW: 0 },
    collectorKg: 0, computeKg: 0, layersKg: 0,
    wait: 'none', stowUntilDay: 0, reorderUntilDay: 0, flareClock: 0, lastFlareAskDay: -1,
    collisionAlarm: 'none', collisionQuietRate: 0, outcry: 'unasked',
    cum: {
      collisionLostKg: 0, flareLostKg: 0, recycleLostKg: 0, scrapLostKg: 0, flares: 0, flareAsks: 0,
      innerSeedsKg: 0, innerSeedsUsd: 0, beltSeedsKg: 0, filmKg: 0,
    },
  };
}

// ============================================================================
// 常数与纯函数（公开换算；不读世界线参数）
// ============================================================================

const E = START.engineering;
/** 地球轨道半径，AU（定义）。 */
const EARTH_ORBIT_AU = 1;
/** 水星舰队不需要送电：送电系数恒为 1（设计 7.1）。 */
const MERCURY_POWER_FACTOR = 1;
/** 采集面所在的轨道半径，AU（M5 固定在水星轨道）。 */
export const SWARM_ORBIT_AU = MERCURY_SEMI_MAJOR_AXIS_AU;
/** 水星轨道球面的面积，m²（4π r² ≈ 4.21×10²² m²）。 */
export const SWARM_SHELL_M2 = shellAreaM2(SWARM_ORBIT_AU);
/** 水星轨道周期，年（开普勒第三定律：T² = a³，年与 AU；≈ 0.241 年）。 */
export const SWARM_ORBIT_YEARS = SWARM_ORBIT_AU ** 1.5;
/** 种子的霍曼航程，天：内侧 1 → 0.387 AU（约 105）、小行星带 2.7 → 0.387 AU（约 349）。 */
export const INNER_TO_MERCURY_DAYS = Math.round(hohmannHalfPeriodDays(EARTH_ORBIT_AU, SWARM_ORBIT_AU, DAYS_PER_YEAR));
export const BELT_TO_MERCURY_DAYS = Math.round(hohmannHalfPeriodDays(ASTEROID_BELT_CENTER_AU, SWARM_ORBIT_AU, DAYS_PER_YEAR));
/** 阶段五的耀斑决策的 ref（与 M4 地球轨道的太阳风暴区分；orbital.resolveOrbitalDecision 按它转给 resolveSwarmFlare）。 */
export const SWARM_FLARE_REF = 'mercury';

/** Lacki 2025：随机轨道群里每个元件每年的碰撞次数 ≈ 2πτ / t_orb（τ = 光学厚度；水星约 26·τ）。 */
export function collisionRatePerElementPerYear(tau: number): number {
  return tau > 0 ? (2 * Math.PI * tau) / SWARM_ORBIT_YEARS : 0;
}

/** 每次碰撞平均毁掉的元件面积份额（由 SWARM_COLLISION_REF_* 反推，约 3.8%；自行决定）。 */
export const SWARM_DAMAGE_PER_COLLISION = SWARM_COLLISION_REF_LOSS_PER_YEAR / collisionRatePerElementPerYear(SWARM_COLLISION_REF_COVERAGE);

/** 面积的年损失率，1/年 = 碰撞率 × 每次份额 × (1 − coord)²（协调只降撞速；R-12）。 */
export function collisionLossPerYear(tau: number, coord: number): number {
  const u = 1 - (coord > 0 ? (coord < 1 ? coord : 1) : 0);
  return collisionRatePerElementPerYear(tau) * SWARM_DAMAGE_PER_COLLISION * u * u;
}

/** 截获份额 c(τ, coord) = coord·min(τ, 1) + (1 − coord)·(1 − e^(−τ))，∈ [0, 1]，≤ τ（见文件头）。 */
export function captureFraction(tau: number, coord: number): number {
  if (!(tau > 0)) return 0;
  const k = coord > 0 ? (coord < 1 ? coord : 1) : 0;
  const tiled = tau < 1 ? tau : 1;
  const random = -Math.expm1(-tau);
  const c = k * tiled + (1 - k) * random;
  return c < 1 ? c : 1;
}

/** 距太阳 r AU 处的耀斑（等剂量事件）次数，次/年 = SOLAR_STORM_P_PER_YEAR × (1 AU / r)^flareDistanceExponent（总通量口径）。 */
export function flareRatePerYear(rAu: number): number {
  return SOLAR_STORM_P_PER_YEAR * (EARTH_ORBIT_AU / rAu) ** E.flareDistanceExponent.value;
}

/** 水星轨道上的耀斑时钟每天的增量。 */
const FLARE_CLOCK_PER_DAY = flareRatePerYear(SWARM_ORBIT_AU) / DAYS_PER_YEAR;

/** 可采的水星质量上限，kg = MERCURY_MASS_KG × START 的可采份额（口径：拆整颗水星含铁核，见文件头）。 */
export function mercuryMinableKg(): number {
  return MERCURY_MASS_KG * START.engineering.mercuryMinableShare.value;
}

/** 水星的幔加壳，kg = 水星质量 × (1 − 铁核份额)（≈ 0.26 × 水星质量）；已采越过它就是在拆铁核。 */
export function mercuryMantleKg(): number {
  return MERCURY_MASS_KG * (1 - E.mercuryCoreMassShare.value);
}

/** 每 kg 薄膜的面积，m²/kg（见文件头「采集面与截获」）。 */
export function filmAreaPerKg(s: Readonly<GameState>): number {
  return techEffect(s as GameState, 'filmWPerKg') / E.filmArealDensity.value;
}

/** 每 kg 计算环芯片的计算功率，W/kg（与小行星带芯片同一个比功率）。 */
function ringWPerKg(s: Readonly<GameState>): number {
  return E.computePayloadSpecificPower.value * techEffect(s as GameState, 'satComputeWPerKg');
}

/** 深空作业的委托档 0–3（一轮开始时锁进 CycleInputs.autonomy；同小行星带）。 */
function delegatedAutonomy(s: Readonly<GameState>): number {
  const a = Math.round(s.oversight.delegations.deepSpace.autonomy);
  return a < 0 ? 0 : a > 3 ? 3 : a;
}

/** 某个自主档下的协调程度（夹到 [0, 1]）。 */
export function coordinationAt(s: Readonly<GameState>, autonomy: number): number {
  const a = Math.round(autonomy);
  const c = COORD_BY_AUTONOMY[a < 0 ? 0 : a > 3 ? 3 : a] * techEffect(s as GameState, 'swarmCoordination');
  return c > 0 ? (c < 1 ? c : 1) : 0;
}

/** 现在的协调程度：按深空作业的有效自主档；停工期间为 0。 */
export function swarmCoordinationLevel(s: Readonly<GameState>): number {
  if (domainStalled(s, 'deepSpace')) return 0;
  return coordinationAt(s, effectiveAutonomy(s as GameState, 'deepSpace'));
}

/** 水星舰队一轮的散热倍数 M_heat = max(1, MERCURY_HEAT_MULT × techEffect('mercuryHeat'))（I-10）。 */
export function mercuryHeatMult(s: Readonly<GameState>): number {
  const m = MERCURY_HEAT_MULT * techEffect(s as GameState, 'mercuryHeat');
  return m > 1 ? m : 1;
}

/** 物质枯竭倍数（C5 的 matterCycleMult，≥ 1）。 */
function mercuryMatterMult(s: Readonly<GameState>): number {
  const m = matterCycleMult(s);
  return m > 1 ? m : 1;
}

/** 能不能向水星发种子：mercuryMining 标志或预研完 planetaryMining（设计 7.1）。 */
export function mercurySeedsAvailable(s: Readonly<GameState>): boolean {
  return techUnlocked(s as GameState, 'mercuryMining') || s.tech.preResearched.includes('planetaryMining');
}

/** 水星的操作开放了没有：阶段五起，或已经能发种子（阶段四预研）。 */
export function swarmOpen(s: Readonly<GameState>): boolean {
  return s.phase.current >= 5 || mercurySeedsAvailable(s);
}

/** 下一轮开轮用的输入（按现在的设置）。 */
function nextCycleInputs(s: Readonly<GameState>): CycleInputs {
  return {
    autonomy: delegatedAutonomy(s), powerFactor: MERCURY_POWER_FACTOR, heatMult: mercuryHeatMult(s), matterMult: mercuryMatterMult(s), vitaminsKg: 0,
  };
}

function sci(x: number, unit: string): string {
  if (!(x > 0)) return `0 ${unit}`;
  const e = Math.floor(Math.log10(x));
  return `${(x / 10 ** e).toFixed(2)}×10^${e} ${unit}`;
}

function fmtKg(kg: number): string {
  const t = kg / 1e3;
  if (t >= 1e12) return sci(kg, 'kg');
  if (t >= 1e8) return `${(t / 1e8).toFixed(2)} 亿吨`;
  if (t >= 1e4) return `${(t / 1e4).toFixed(t >= 1e6 ? 0 : 1)} 万吨`;
  return `${Math.round(t)} 吨`;
}

function fmtW(w: number): string {
  if (w >= 1e18) return sci(w, 'W');
  if (w >= 1e15) return `${(w / 1e15).toFixed(2)} PW`;
  if (w >= 1e12) return `${(w / 1e12).toFixed(2)} TW`;
  if (w >= 1e9) return `${(w / 1e9).toFixed(1)} GW`;
  return `${(w / 1e6).toFixed(0)} MW`;
}

function pct(x: number, digits = 1): string {
  return `${(x * 100).toFixed(digits)}%`;
}

const fail = (code: 'invalid' | 'blocked' | 'insufficientFunds', message: string): ActionResult => ({ ok: false, code, message });

// ============================================================================
// 种子
// ============================================================================

function shipSeeds(s: GameState, kg: number, from: SwarmSeedFrom): number {
  const arrive = s.day + (from === 'belt' ? BELT_TO_MERCURY_DAYS : INNER_TO_MERCURY_DAYS);
  const list = s.swarm.seeds;
  if (list.length < DEEPSPACE_SHIPMENTS_MAX) list.push({ kg, departDay: s.day, arriveDay: arrive, from });
  else { // 并进最后一批（到达日取晚的，不会提前到）
    const last = list[list.length - 1];
    last.kg += kg;
    if (arrive > last.arriveDay) last.arriveDay = arrive;
  }
  return arrive;
}

/**
 * 包与包之间的交接：小行星带交来的水星种子，kg（A5 在小行星带一轮结束、产品按 belt.split.mercurySeeds 分出去时调）。
 * 按 2.7 AU → 0.387 AU 的霍曼航程排进 seeds（from = 'belt'）；种子账 ledger.seedKg 在到达时加。kg ≤ 0 什么都不做。
 */
export function receiveBeltSeeds(s: GameState, kg: number): void {
  if (!(kg > 0)) return;
  const arrive = shipSeeds(s, kg, 'belt');
  s.swarm.cum.beltSeedsKg += kg;
  logEvent(s, 'swarm', `小行星带发出水星种子 ${fmtKg(kg)}，预计 ${arrive - s.day} 天后到达水星`, 'info');
}

/** 到达的种子（原地压缩清单，不分配内存）。 */
function arrivals(s: GameState): void {
  const w = s.swarm, day = s.day, list = w.seeds;
  let j = 0;
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (x.arriveDay <= day) {
      w.ledger.seedKg += x.kg;
      addPendingSeeds(w.fleet, x.kg);
      logEvent(s, 'swarm', `水星种子 ${fmtKg(x.kg)} 到达（${x.from === 'belt' ? '来自小行星带' : '来自内侧'}），等下一轮开始时并入舰队`, 'good');
    } else list[j++] = x;
  }
  list.length = j;
}

/**
 * 包与包之间的交接（W-4）：把水星舰队里 kg 的工厂回收进计算层（C5 的行动 recycleFleet 调）。replication.removeFleetKg 拿走 x，
 * 其中 x × BRAIN_RECYCLE_YIELD 成为计算层材料（productKg、layersKg 加上），其余记进损失账（I-12 不变）；返回计算层材料的 kg，
 * C5 拿到后自己调 brain.receiveLayerProductKg。kg ≤ 0 或舰队空时返回 0、不改状态。
 */
export function recycleToLayers(s: GameState, kg: number): number {
  const w = s.swarm;
  const x = removeFleetKg(s, w.fleet, kg);
  if (!(x > 0)) return 0;
  const got = x * BRAIN_RECYCLE_YIELD;
  const lost = x - got;
  w.ledger.productKg += got;
  w.ledger.lostKg += lost;
  w.layersKg += got;
  w.cum.recycleLostKg += lost;
  logEvent(s, 'swarm', `水星舰队拆掉 ${fmtKg(x)} 的工厂回收进计算层：得到材料 ${fmtKg(got)}`, 'info');
  return got;
}

// ============================================================================
// 采集面：损失、耀斑、metrics
// ============================================================================

/** 采集面按份额 x 损失（碰撞或耀斑）：面积与薄膜质量同比例扣，质量从产品账挪进损失账。返回损失的 kg。 */
function loseCollectors(s: GameState, x: number, cause: 'collision' | 'flare'): number {
  const w = s.swarm;
  const m = w.collectorKg * x;
  if (!(m > 0)) return 0;
  w.collectorKg -= m;
  w.areaM2 -= w.areaM2 * x;
  if (x >= 1) { w.collectorKg = 0; w.areaM2 = 0; }
  w.ledger.productKg = w.ledger.productKg > m ? w.ledger.productKg - m : 0;
  w.ledger.lostKg += m;
  if (cause === 'collision') w.cum.collisionLostKg += m;
  else w.cum.flareLostKg += m;
  return m;
}

/** 一次耀斑的处理（'safe' 收拢 / 'ride' 硬扛）。auto = 按常设应对自动处理。 */
function applyFlare(s: GameState, option: 'safe' | 'ride', auto: boolean): void {
  const w = s.swarm;
  const how = auto ? '按常设应对' : '';
  if (option === 'safe') {
    const until = s.day + SWARM_STORM_SAFE_DAYS;
    if (until > w.stowUntilDay) w.stowUntilDay = until;
    logEvent(s, 'swarm', `水星轨道耀斑：${how}收拢采集面 ${SWARM_STORM_SAFE_DAYS} 天，这几天截获${SWARM_STORM_SAFE_OUTPUT_LOSS >= 1 ? '停掉' : `只剩约 ${pct(1 - SWARM_STORM_SAFE_OUTPUT_LOSS, 0)}`}`, 'info');
  } else {
    const m = loseCollectors(s, SWARM_STORM_RIDE_LOSS, 'flare');
    logEvent(s, 'swarm', `水星轨道耀斑：${how}硬扛，打坏了 ${fmtKg(m)} 的采集面（${pct(SWARM_STORM_RIDE_LOSS)}）`, 'bad');
  }
}

function flareDraft(s: Readonly<GameState>): DecisionDraft {
  const w = s.swarm, other = w.stormPolicy === 'stow' ? '收拢' : '硬扛';
  return {
    kind: 'solarStorm',
    title: '水星轨道的耀斑',
    body: `太阳爆发了一次强耀斑。水星轨道离太阳近，粒子的总剂量约是地球轨道的 ${(flareRatePerYear(SWARM_ORBIT_AU) / SOLAR_STORM_P_PER_YEAR).toFixed(1)} 倍。`
      + `采集面现在截获 ${fmtW(w.metrics.capturedW)}、面积 ${sci(w.areaM2, 'm²')}。来不及问的耀斑按常设应对处理（现在是“${other}”）。`,
    options: [
      {
        id: 'safe', label: '收拢姿态',
        detail: `采集面侧对太阳 ${SWARM_STORM_SAFE_DAYS} 天：这几天截获${SWARM_STORM_SAFE_OUTPUT_LOSS >= 1 ? '停掉' : `只剩约 ${pct(1 - SWARM_STORM_SAFE_OUTPUT_LOSS, 0)}`}，不损失元件。`,
      },
      {
        id: 'ride', label: '硬扛',
        detail: `照常截获，但约 ${pct(SWARM_STORM_RIDE_LOSS)} 的采集面（约 ${fmtKg(w.collectorKg * SWARM_STORM_RIDE_LOSS)}）会被打坏。`,
      },
    ],
    defaultOptionId: 'safe',
    ref: SWARM_FLARE_REF,
  };
}

/**
 * 耀斑的期望值时钟（见文件头）；有采集面时才走。
 * （M5 二波 DEN 续，调度方）限频与地球轨道太阳风暴（orbital.weeklyOrbitRisks）共用：两种风暴合起来，距上一次弹出风暴决策
 * 不到 FLARE_MIN_GAP_MINUTES 个基础分钟（× paceScale 折天），或已有一个风暴决策（任一种）在等，就不弹，按常设应对自动处理、只记日志。
 */
function stepFlares(s: GameState): void {
  const w = s.swarm;
  if (!(w.areaM2 > 0)) return;
  w.flareClock += FLARE_CLOCK_PER_DAY;
  if (w.flareClock < 1) return;
  w.flareClock -= 1;
  w.cum.flares++;
  const gap = daysForMinutes(FLARE_MIN_GAP_MINUTES, s.phase.current, s.replication.paceScale);
  const last = lastStormDecisionDay(s.events);
  if ((last === null || s.day - last >= gap) && !decisionOfKindWaiting(s, 'solarStorm')) {
    w.lastFlareAskDay = s.day;
    w.cum.flareAsks++;
    markStormDecisionDay(s.events, s.day);
    openDecision(s, flareDraft(s));
  } else applyFlare(s, w.stormPolicy === 'stow' ? 'safe' : 'ride', true);
}

/**
 * 阶段五的耀斑决策（'solarStorm'，ref = SWARM_FLARE_REF）。orbital.resolveOrbitalDecision 按 ref 转过来；认不出的选项什么也不做、返回成功。
 */
export function resolveSwarmFlare(s: GameState, optionId: string): ActionResult {
  if (optionId === 'safe' || optionId === 'ride') applyFlare(s, optionId, false);
  return { ok: true };
}

/** 每日重算 metrics 与计算环（不分配内存）。 */
function updateMetrics(s: GameState, coord: number): void {
  const w = s.swarm, m = w.metrics;
  const tau = w.areaM2 / SWARM_SHELL_M2;
  const c = captureFraction(tau, coord);
  m.coordination = coord;
  m.opticalDepth = tau;
  m.coverage = c;
  const shade = tau > 0 ? 1 - c / tau : 0;
  m.shadeLoss = shade > 0 ? (shade < 1 ? shade : 1) : 0;
  m.capturedW = SOLAR_LUMINOSITY_W * c * (s.day < w.stowUntilDay ? 1 - SWARM_STORM_SAFE_OUTPUT_LOSS : 1);
  m.generationW = m.capturedW * E.filmEfficiency.value;
  m.collisionLossPerYear = s.day < w.reorderUntilDay ? 0 : collisionLossPerYear(tau, coord);
  // 计算环与套娃脑第 1 层共用一个供电池 BRAIN_BEAM_EFF × 截获（M5 I5a）：计算环先取，套娃脑用余下的（brain.brainBeamSupplyW）
  const ring = w.computeKg * ringWPerKg(s), supply = BRAIN_BEAM_EFF * m.capturedW;
  w.computeW = ring < supply ? ring : supply;
}

// ============================================================================
// 一轮的结束与开始
// ============================================================================

/** 一轮结束：交付新工厂与产品、记账（含可采上限）、日志。 */
function finishMercuryCycle(s: GameState): void {
  const w = s.swarm, f = w.fleet, l = w.ledger;
  const before = f.fleetKg;
  const r = finishCycle(s, f, 'mercury');
  if (r === null) return;
  const minedBefore = w.minedKg;
  const grown0 = f.fleetKg - before;
  let scrap = r.newKg > grown0 ? r.newKg - grown0 : 0;
  const inKg = r.productInputKg, sp = w.split;
  let film = inKg * sp.collectors * FILM_YIELD;
  let chips = inKg * sp.compute * CHIP_YIELD;
  let layers = inKg * sp.layers * LAYER_YIELD;
  const room = mercuryMinableKg() - minedBefore;
  const total = (grown0 > 0 ? grown0 : 0) + scrap + film + chips + layers;
  let capped = false;
  if (total > room) { // 可采的不够：新工厂与产品同比例缩到正好填满
    const q = room > 0 ? room / total : 0;
    if (grown0 > 0) removeFleetKg(s, f, grown0 * (1 - q));
    scrap *= q; film *= q; chips *= q; layers *= q;
    capped = true;
  }
  const grown = f.fleetKg - before;
  if (film > 0) {
    w.collectorKg += film;
    w.areaM2 += film * filmAreaPerKg(s);
    w.cum.filmKg += film;
  }
  if (chips > 0) w.computeKg += chips;
  if (layers > 0) {
    w.layersKg += layers;
    receiveLayerProductKg(s, layers);
  }
  const prod = film + chips + layers;
  l.productKg += prod;
  if (scrap > 0) {
    l.lostKg += scrap;
    w.cum.scrapLostKg += scrap;
  }
  w.minedKg = minedBefore + grown + prod + scrap;
  const c = r.obs;
  logEvent(s, 'swarm', `水星第 ${c.n} 轮复制完成：用了 ${c.days} 天（已知修正 ×${c.knownMult.toFixed(2)}）；新工厂 ${fmtKg(grown > 0 ? grown : 0)}，`
    + `舰队 ${fmtKg(f.fleetKg)}；产品：采集面 ${fmtKg(film)}、计算环 ${fmtKg(chips)}${layers > 0 ? `、计算层 ${fmtKg(layers)}` : ''}；`
    + `水星已采 ${pct(w.minedKg / MERCURY_MASS_KG, 3)}`, 'info');
  const mantle = mercuryMantleKg();
  if (minedBefore < mantle && w.minedKg >= mantle) {
    logEvent(s, 'swarm', `水星的幔与壳（约 ${pct(1 - E.mercuryCoreMassShare.value, 0)} 的质量）采完了，开始拆铁核：越往深处越慢`, 'info');
  }
  if (capped) logEvent(s, 'swarm', `水星可采的物质（水星质量的 ${pct(E.mercuryMinableShare.value, 0)}）采完了：水星舰队不再开新一轮`, 'bad');
}

/** 试开一轮（舰队没在跑、有工厂、阶段 ≥ 5 时调）。返回停下的原因（开成了为 'none'）。 */
function tryStartMercuryCycle(s: GameState): SwarmWait {
  const w = s.swarm, f = w.fleet;
  if (s.day < w.reorderUntilDay) return 'reorder';
  if (!(mercuryMinableKg() - w.minedKg > 0)) return 'matter';
  const c = startCycle(s, f, 'mercury', nextCycleInputs(s));
  if (c === null) return 'none';
  const iv = cyclePredictiveInterval(currentPosterior(s), c.knownMult);
  logEvent(s, 'swarm', `水星第 ${c.n} 轮复制开始：舰队 ${fmtKg(c.inputKg)}，复制份额 ${Math.round(c.share * 100)}%，已知修正 ×${c.knownMult.toFixed(2)}`
    + `（散热 ×${c.parts.heat.toFixed(2)}、物质 ×${c.parts.matter.toFixed(2)}）；按公开后验，80% 在 ${Math.round(iv.lo80Days)}–${Math.round(iv.hi80Days)} 天内完成`, 'info');
  return 'none';
}

const WAIT_LABEL: Readonly<Record<SwarmWait, string>> = {
  none: '', phase: '要到阶段五才开第一轮', reorder: '在重排轨道', matter: '水星可采的物质采完了',
};

function setWait(s: GameState, next: SwarmWait): void {
  const w = s.swarm;
  if (next === w.wait) return;
  if (next !== 'none') logEvent(s, 'swarm', `水星舰队停下：${WAIT_LABEL[next]}`, next === 'phase' ? 'info' : 'bad');
  else if (w.wait !== 'none') logEvent(s, 'swarm', '水星舰队恢复复制', 'good');
  w.wait = next;
}

// ============================================================================
// 决策：碰撞提醒、水星抗议
// ============================================================================

/** 能不能把深空作业的自主档提高一档（'raise' 选项）。 */
function canRaiseAutonomy(s: Readonly<GameState>): boolean {
  return s.oversight.delegations.deepSpace.autonomy < 3 && domainUnavailableReason(s, 'deepSpace') === null && techUnlocked(s as GameState, 'dispatcher');
}

function collisionDraft(s: Readonly<GameState>): DecisionDraft {
  const w = s.swarm, m = w.metrics, a = s.oversight.delegations.deepSpace.autonomy;
  const options: DecisionOption[] = [
    {
      id: 'pause', label: '暂停投放、重排轨道',
      detail: `水星舰队 ${SWARM_REORDER_DAYS} 天不开新一轮（进行中的一轮照常完成），这段时间没有碰撞损失；之后群照旧是乱的。`,
    },
  ];
  if (canRaiseAutonomy(s)) {
    const next = coordinationAt(s, a + 1);
    options.push({
      id: 'raise', label: '提高 Grok 协调档',
      detail: `深空作业的自主档从 ${a} 调到 ${a + 1}：协调到 ${pct(next, 0)}，年碰撞损失降到约 ${pct(collisionLossPerYear(m.opticalDepth, next))}；多占监督格，看不住的风险也更大。`,
    });
  }
  options.push({ id: 'accept', label: '接受损失', detail: `照常投放；年损失再涨到 ${SWARM_COLLISION_REALERT_MULT} 倍才再提醒。` });
  return {
    kind: 'swarmCollision',
    title: '戴森群的碰撞损失',
    body: `采集面 ${sci(w.areaM2, 'm²')}，光学厚度 ${m.opticalDepth.toFixed(3)}：随机轨道上每个元件一年约撞 ${collisionRatePerElementPerYear(m.opticalDepth).toFixed(1)} 次。`
      + `Grok 的协调现在是 ${pct(m.coordination, 0)}，按这个速度一年要撞坏 ${pct(m.collisionLossPerYear)} 的采集面。`,
    options,
    defaultOptionId: 'accept',
    ref: null,
  };
}

function outcryDraft(s: Readonly<GameState>): DecisionDraft {
  const w = s.swarm;
  return {
    kind: 'mercuryOutcry',
    title: '拆水星的舆论',
    body: `水星已经被采掉 ${fmtKg(w.minedKg)}（约占它质量的 ${pct(w.minedKg / MERCURY_MASS_KG, 2)}），地面望远镜看得出它的表面在变。`
      + '天文学界和一批国家要求暂停，至少接受国际观察员。',
    options: [
      {
        id: 'concede', label: '让步：接受观察员',
        detail: `信誉 +${MERCURY_OUTCRY_CONCEDE_CREDIBILITY}；水星舰队以后至少抽检（验证档 ≥ ${MERCURY_OUTCRY_MIN_VERIFY}：一轮慢一些、缺陷少一些）。`,
      },
      { id: 'push', label: '硬推', detail: `不理会，照常拆；信誉 ${MERCURY_OUTCRY_PUSH_CREDIBILITY}。` },
    ],
    defaultOptionId: 'concede',
    ref: null,
  };
}

/** 碰撞提醒（每天，metrics 重算之后）。 */
function checkCollisionAlarm(s: GameState): void {
  const w = s.swarm, loss = w.metrics.collisionLossPerYear;
  if (w.collisionAlarm === 'quiet') {
    if (loss < SWARM_COLLISION_ALERT && s.day >= w.reorderUntilDay) w.collisionAlarm = 'none';
    else if (loss >= w.collisionQuietRate * SWARM_COLLISION_REALERT_MULT) {
      w.collisionAlarm = 'open';
      openDecision(s, collisionDraft(s));
    }
    return;
  }
  if (w.collisionAlarm === 'none' && loss >= SWARM_COLLISION_ALERT) {
    w.collisionAlarm = 'open';
    openDecision(s, collisionDraft(s));
  }
}

/** 'swarmCollision'、'mercuryOutcry' 的处理。认不出的选项什么也不做、返回成功（地基的桩决策用 'ok'）。 */
export function resolveSwarmDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  const w = s.swarm;
  if (d.kind === 'swarmCollision') {
    if (optionId !== 'pause' && optionId !== 'raise' && optionId !== 'accept') return { ok: true };
    const now = w.metrics.collisionLossPerYear;
    w.collisionAlarm = 'quiet';
    w.collisionQuietRate = now > SWARM_COLLISION_ALERT ? now : SWARM_COLLISION_ALERT;
    if (optionId === 'pause') {
      w.reorderUntilDay = s.day + SWARM_REORDER_DAYS;
      logEvent(s, 'swarm', `戴森群暂停投放、重排轨道 ${SWARM_REORDER_DAYS} 天`, 'info');
    } else if (optionId === 'raise') {
      const a = s.oversight.delegations.deepSpace.autonomy;
      const r = a < 3 ? handleOversightAction(s, { type: 'setDelegation', domain: 'deepSpace', autonomy: (a + 1) as Autonomy }) : null;
      if (r !== null && r.ok) logEvent(s, 'swarm', `深空作业的自主档提到 ${a + 1}：Grok 接手戴森群的协调`, 'info');
      else logEvent(s, 'swarm', `没能提高深空作业的自主档（${r !== null && !r.ok ? r.message : '已经是最高档'}），只好接受碰撞损失`, 'bad');
    } else logEvent(s, 'swarm', `接受戴森群的碰撞损失（年约 ${pct(now)}）`, 'info');
    return { ok: true };
  }
  if (d.kind === 'mercuryOutcry') {
    if (optionId === 'concede') {
      w.outcry = 'conceded';
      if (w.fleet.verify < MERCURY_OUTCRY_MIN_VERIFY) w.fleet.verify = MERCURY_OUTCRY_MIN_VERIFY;
      adjustCredibility(s, MERCURY_OUTCRY_CONCEDE_CREDIBILITY, '拆水星：接受国际观察员');
    } else if (optionId === 'push') {
      w.outcry = 'pushed';
      adjustCredibility(s, MERCURY_OUTCRY_PUSH_CREDIBILITY, '拆水星：不理会舆论');
    }
    return { ok: true };
  }
  return { ok: true };
}

// ============================================================================
// 每日
// ============================================================================

/** 每日（tick 槽 6d）。见文件头。 */
export function stepSwarm(s: GameState): void {
  if (s.phase.current < 4) return;
  const w = s.swarm, f = w.fleet;
  if (w.seeds.length > 0) arrivals(s);
  if (s.phase.current < 5) {
    setWait(s, f.fleetKg + f.pendingKg > 0 ? 'phase' : 'none');
    return;
  }
  const coord = swarmCoordinationLevel(s);
  // 碰撞（按当天开始时的面积与今天的协调）
  if (w.areaM2 > 0 && s.day >= w.reorderUntilDay) {
    const loss = collisionLossPerYear(w.areaM2 / SWARM_SHELL_M2, coord) / DAYS_PER_YEAR;
    if (loss > 0) loseCollectors(s, loss < 1 ? loss : 1, 'collision');
  }
  stepFlares(s);
  if (cycleDueToday(s, f)) finishMercuryCycle(s);
  if (f.cycle === null && f.fleetKg + f.pendingKg > 0) setWait(s, tryStartMercuryCycle(s));
  else setWait(s, 'none');
  updateMetrics(s, coord);
  checkCollisionAlarm(s);
  if (w.outcry === 'unasked' && w.minedKg >= MERCURY_OUTCRY_MINED_SHARE * MERCURY_MASS_KG) {
    w.outcry = 'open';
    openDecision(s, outcryDraft(s));
  }
}

/** 阶段五门槛：截获的太阳功率，W（Q-2）。 */
export function swarmCapturedW(s: Readonly<GameState>): number {
  return s.swarm.metrics.capturedW;
}

// ============================================================================
// 行动
// ============================================================================

const CLOSED = '要到阶段五（或在阶段四预研「行星级采掘」之后）才能操作水星';

/** 水星与戴森群的行动：launchMercurySeeds、setFleetPlan（fleet = 'mercury'）、setSwarmSplit、setStormPolicy。被拒不改状态。 */
export function handleSwarmAction(s: GameState, a: SwarmAction): ActionResult {
  const w = s.swarm;
  switch (a.type) {
    case 'launchMercurySeeds': {
      if (a.from === 'belt') return fail('blocked', '小行星带的水星种子从小行星带的产品里分：在小行星带的产品去向里给「水星种子」一份');
      if (!mercurySeedsAvailable(s)) return fail('blocked', '要先研究「行星级采掘」（或在阶段四预研完）才能向水星发种子');
      const usd = a.kg * MERCURY_SEED_USD_PER_KG;
      if (!trySpendExact(s, 'spacex', usd, 'opex')) return fail('insufficientFunds', `钱不够：这批要 ${formatUsdZh(usd)}`);
      const arrive = shipSeeds(s, a.kg, 'inner');
      w.cum.innerSeedsKg += a.kg;
      w.cum.innerSeedsUsd += usd;
      logEvent(s, 'swarm', `从内侧向水星发出种子 ${fmtKg(a.kg)}（花 ${formatUsdZh(usd)}），预计 ${arrive - s.day} 天后到达`, 'info');
      return { ok: true };
    }
    case 'setFleetPlan': {
      if (a.fleet !== 'mercury') return fail('invalid', '这里只管水星舰队');
      if (!swarmOpen(s)) return fail('blocked', CLOSED);
      if (w.outcry === 'conceded' && a.verify < MERCURY_OUTCRY_MIN_VERIFY) return fail('blocked', '接受了国际观察员：水星舰队至少要抽检');
      w.fleet.share = a.share;
      w.fleet.verify = a.verify;
      return { ok: true };
    }
    case 'setSwarmSplit': {
      if (!swarmOpen(s)) return fail('blocked', CLOSED);
      if (a.layers > 0 && s.phase.current < 6) return fail('blocked', '计算层要到阶段六才能造');
      w.split.collectors = a.collectors;
      w.split.compute = a.compute;
      w.split.layers = a.layers;
      return { ok: true };
    }
    case 'setStormPolicy':
      w.stormPolicy = a.policy;
      return { ok: true };
  }
}

// ============================================================================
// 公开视图（界面、默认策略只经它读；不含 endDay）
// ============================================================================

export interface SwarmSeedView {
  kg: number;
  from: SwarmSeedFrom;
  departDay: number;
  arriveDay: number;
  daysLeft: number;
}

/** 一轮的后验预测（天；按公开后验与已知修正，不含隐藏的 T）。 */
export interface SwarmCycleForecast {
  knownMult: number;
  lo80Days: number;
  medianDays: number;
  hi80Days: number;
}

/** 水星的公开视图。 */
export interface SwarmPublicView {
  fleet: FleetPublicView;
  /** 操作开放了没有、能不能发种子、计算层开了没有（阶段六）。 */
  open: boolean;
  seedsAvailable: boolean;
  layersOpen: boolean;
  seeds: SwarmSeedView[];
  seedsInTransitKg: number;
  /** 种子的航程（天）与内侧种子的价格（美元/kg）。 */
  innerTransitDays: number;
  beltTransitDays: number;
  innerSeedUsdPerKg: number;
  split: { collectors: number; compute: number; layers: number };
  stormPolicy: StormPolicy;
  wait: SwarmWait;
  waitText: string | null;
  areaM2: number;
  collectorKg: number;
  computeKg: number;
  computeW: number;
  layersKg: number;
  /** 截获份额（0–1）、光学厚度 τ、截获功率、电功率、遮挡、协调、碰撞（年损失率与每个元件的年碰撞次数）。 */
  coverage: number;
  opticalDepth: number;
  capturedW: number;
  generationW: number;
  shadeLoss: number;
  coordination: number;
  collisionLossPerYear: number;
  collisionsPerElementPerYear: number;
  /** 阶段五门槛（W）与进度（截获 ÷ 门槛）。 */
  gateW: number;
  gateProgress: number;
  /** 耀斑：水星轨道的年次数、对地球轨道的倍数；收拢、重排还剩几天。 */
  flaresPerYear: number;
  flareRatioToEarth: number;
  stowedDaysLeft: number;
  reorderDaysLeft: number;
  /** 下一轮的散热倍数与物质倍数（≥ 1）。 */
  heatMult: number;
  matterMult: number;
  /** 水星：已采、可采上限、已采占水星质量、幔加壳的质量（越过它就在拆铁核）。 */
  minedKg: number;
  minableKg: number;
  minedShareOfMercury: number;
  mantleKg: number;
  coreStarted: boolean;
  ledger: { seedKg: number; productKg: number; lostKg: number };
  losses: { collisionKg: number; flareKg: number; recycleKg: number; scrapKg: number };
  flares: number;
  collisionAlarm: SwarmCollisionAlarm;
  outcry: MercuryOutcryState;
  /** 下一轮（按现在的设置）的已知修正与后验预测；没有工厂为 null。 */
  next: (SwarmCycleForecast & { parts: Record<KnownMultPart, number> }) | null;
  /** 进行中这一轮（从开始日算）的后验预测；没有为 null。 */
  current: SwarmCycleForecast | null;
}

export function swarmPublicView(s: Readonly<GameState>): SwarmPublicView {
  const w = s.swarm, f = w.fleet, m = w.metrics, day = s.day;
  const post = currentPosterior(s);
  const fc = (k: number): SwarmCycleForecast => ({ knownMult: k, ...cyclePredictiveInterval(post, k) });
  let next: SwarmPublicView['next'] = null;
  if (f.fleetKg + f.pendingKg > 0) {
    const parts = knownMultParts(f, nextCycleInputs(s));
    next = { ...fc(knownMultOf(parts)), parts };
  }
  let inTransit = 0;
  for (const x of w.seeds) inTransit += x.kg;
  return {
    fleet: fleetPublicView(s, f),
    open: swarmOpen(s), seedsAvailable: mercurySeedsAvailable(s), layersOpen: s.phase.current >= 6,
    seeds: w.seeds.map((x) => ({ kg: x.kg, from: x.from, departDay: x.departDay, arriveDay: x.arriveDay, daysLeft: Math.max(0, x.arriveDay - day) })),
    seedsInTransitKg: inTransit,
    innerTransitDays: INNER_TO_MERCURY_DAYS, beltTransitDays: BELT_TO_MERCURY_DAYS, innerSeedUsdPerKg: MERCURY_SEED_USD_PER_KG,
    split: { ...w.split }, stormPolicy: w.stormPolicy,
    wait: w.wait, waitText: w.wait === 'none' ? null : WAIT_LABEL[w.wait],
    areaM2: w.areaM2, collectorKg: w.collectorKg, computeKg: w.computeKg, computeW: w.computeW, layersKg: w.layersKg,
    coverage: m.coverage, opticalDepth: m.opticalDepth, capturedW: m.capturedW, generationW: m.generationW, shadeLoss: m.shadeLoss,
    coordination: m.coordination, collisionLossPerYear: m.collisionLossPerYear,
    collisionsPerElementPerYear: collisionRatePerElementPerYear(m.opticalDepth),
    gateW: PHASE5_CAPTURED_W, gateProgress: m.capturedW / PHASE5_CAPTURED_W,
    flaresPerYear: flareRatePerYear(SWARM_ORBIT_AU), flareRatioToEarth: flareRatePerYear(SWARM_ORBIT_AU) / SOLAR_STORM_P_PER_YEAR,
    stowedDaysLeft: Math.max(0, w.stowUntilDay - day), reorderDaysLeft: Math.max(0, w.reorderUntilDay - day),
    heatMult: mercuryHeatMult(s), matterMult: mercuryMatterMult(s),
    minedKg: w.minedKg, minableKg: mercuryMinableKg(), minedShareOfMercury: w.minedKg / MERCURY_MASS_KG, mantleKg: mercuryMantleKg(),
    coreStarted: w.minedKg >= mercuryMantleKg(),
    ledger: { ...w.ledger },
    losses: { collisionKg: w.cum.collisionLostKg, flareKg: w.cum.flareLostKg, recycleKg: w.cum.recycleLostKg, scrapKg: w.cum.scrapLostKg },
    flares: w.cum.flares,
    collisionAlarm: w.collisionAlarm, outcry: w.outcry,
    next,
    current: f.cycle === null ? null : fc(f.cycle.knownMult),
  };
}

// ============================================================================
// 不变量
// ============================================================================

/** 水星与戴森群的不变量（I-10、I-11、I-12 与本切片的账）。成立返回 null。 */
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
  // ---- B5 补 ----
  // I-10：水星舰队这一轮的散热、物质倍数 ≥ 1
  const c = f.cycle;
  if (c !== null && !(c.parts.heat >= 1 && c.parts.matter >= 1)) return `I-10：水星这一轮的散热 ×${c.parts.heat}、物质 ×${c.parts.matter} 不能小于 1`;
  const nn2: Array<[string, number]> = [
    ['采集面质量', w.collectorKg], ['计算环质量', w.computeKg], ['计算层材料', w.layersKg], ['光学厚度', m.opticalDepth], ['电功率', m.generationW],
    ['碰撞损失', w.cum.collisionLostKg], ['耀斑损失', w.cum.flareLostKg], ['回收损耗', w.cum.recycleLostKg], ['报废', w.cum.scrapLostKg],
    ['碰撞提醒线', w.collisionQuietRate],
  ];
  for (const [k, v] of nn2) if (!(Number.isFinite(v) && v >= 0)) return `${k} = ${v}`;
  if (!(w.flareClock >= 0 && w.flareClock < 1)) return `耀斑时钟 = ${w.flareClock}`;
  for (const x of w.seeds) {
    if (!(Number.isFinite(x.kg) && x.kg > 0) || !(x.arriveDay >= x.departDay)) return `在途水星种子不对：${x.kg} kg，${x.departDay} → ${x.arriveDay}`;
  }
  // 产品的去处（采集面 + 计算环 + 计算层）不超过产品账；损失账 = 各分项之和
  const parts = w.collectorKg + w.computeKg + w.layersKg;
  if (parts > l.productKg * (1 + 1e-6) + 1e-6) return `产品去处 ${parts} kg 超过产品账 ${l.productKg} kg`;
  const lost = w.cum.collisionLostKg + w.cum.flareLostKg + w.cum.recycleLostKg + w.cum.scrapLostKg;
  if (!(Math.abs(lost - l.lostKg) <= 1e-6 * Math.max(1, l.lostKg))) return `损失账 ${l.lostKg} kg ≠ 各分项之和 ${lost} kg`;
  return null;
}
