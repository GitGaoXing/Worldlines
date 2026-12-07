// belt.ts — 阶段四：小行星带（M5 设计第 6 节）。M5 地基包 F5 写类型、初值与桩；一波包 A5 实现。
//
// 【所有权】切片 state.belt。只有本文件改写它；舰队 belt.fleet 的质量、缺陷、轮次只经 replication.ts 的改写接口变（I-9，见那边文件头）。
// 【A5 要实现的】（设计 6.1–6.7、第 22 节 A5 一行）
//   - stepBelt（tick 槽 6c，lunar 之后、orbital 之前）：种子与配套在途、到达（seeds → fleet.pendingKg 用 replication.addPendingSeeds；
//     vitamins.inTransit → stockKg）；一轮结束（replication.cycleDueToday → finishCycle，产品按 split 分去向）与开始（配套够才开：先扣配套再
//     replication.startCycle，自主档读 oversight.delegations.deepSpace.autonomy 并锁进这一轮；split.mercurySeeds 那份交给 swarm.receiveBeltSeeds）；缺陷与 'defectRunaway'；送电系数
//     （beamW、powerBeaming 标志）；薄膜发电与运往内侧；微型 Terafab（fab，要 microFab 标志）与 chipsW；metrics 每日重算；
//     vitamins.usedWeekKg（13 周环形窗口，整数 kg）→ metrics.importFreeDays。
//   - 行动 handleBeltAction（launchBeltSeeds、orderVitamins、setFleetPlan（fleet = 'belt'）、setBeltSplit、setBeamPower）；
//     决策 resolveBeltDecision（'vitaminOrder'、'defectRunaway'、'spaceTreaty'）。
//   - 门槛的三项读数：beltSpacePowerW、beltFabDone、beltImportFreeDays（phases.ts 已经接好，现在返回“未达到”）。
//   - beltPublicView（界面、默认策略读；不含 endDay，基于 replication.fleetPublicView）。
//   - checkBeltInvariants 里补 A5 自己的条件（一轮的账、窗口、上限）。
// 【地基的约定】阶段 < 4 时 stepBelt 什么都不做、不抽随机数（阶段一至三的基线逐字不变）。所有列表有上限（DEEPSPACE_SHIPMENTS_MAX）。
//   initBelt 不读 ctx.params（开局状态不得随隐藏参数变）。
// 读：replication（引擎与后验）、oversight（deepSpace 的自主档）、tech（beltSeeds、powerBeaming、microFab）、lunar.playerSpacePowerW。
// 随机流：不自己抽（一轮用时的随机数在 replication.startCycle 里，流 'replication'）。A5 要新的随机事件时先和调度方商量加流。

import { BELT_IMPORT_WINDOW_WEEKS, DEEPSPACE_SHIPMENTS_MAX } from '../data/balance';
import { playerSpacePowerW } from './lunar';
import { fleetPublicView, initFleet, type Fleet, type FleetPublicView } from './replication';
import type { ActionResult, BeltAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** 种子与配套的航线：霍曼转移（physics.hohmannHalfPeriodDays(1, ASTEROID_BELT_CENTER_AU, …)）或快速（贵、快）。 */
export const BELT_ROUTES = ['hohmann', 'fast'] as const;
export type BeltRoute = (typeof BELT_ROUTES)[number];

/** 一批在途的种子。 */
export interface BeltSeedShipment {
  kg: number;
  departDay: number;
  arriveDay: number;
  route: BeltRoute;
}

/** 一批在途的东西（配套、运往内侧的薄膜）。 */
export interface BeltCargo {
  kg: number;
  arriveDay: number;
}

/** 产品去向的份额（设置，和为 1）。chips 要芯片厂建成，mercurySeeds 要阶段五预研。 */
export interface BeltSplit {
  fab: number;
  local: number;
  inner: number;
  chips: number;
  mercurySeeds: number;
}

export interface BeltMetrics {
  /** 小行星带薄膜的发电（就地 + 运到内侧的），W。阶段四门槛的太空功率加上它（beltSpacePowerW）。 */
  generationW: number;
  /** 舰队用电，W（= K × BELT_POWER_W_PER_KG，A5）。 */
  needW: number;
  /** 送电系数 e ∈ (0, 1]（发电 / 需求，夹住）；一轮开始时锁定进 cycle.powerFactor。 */
  powerFactor: number;
  /** 不再需要地球配套（芯片厂建成）。 */
  selfSufficient: boolean;
  /** 连续没有动用地球配套的天数（13 周窗口全为 0 = PHASE4_IMPORT_FREE_DAYS）。 */
  importFreeDays: number;
}

export interface BeltState {
  fleet: Fleet;
  /** 在途种子（到达后进 fleet.pendingKg）；最多 DEEPSPACE_SHIPMENTS_MAX 批。 */
  seeds: BeltSeedShipment[];
  /** 拖船运力，kg/年（限制每年能发多少种子与配套）。 */
  tugKgPerYear: number;
  vitamins: {
    /** 库存，kg。 */
    stockKg: number;
    /** 在途，最多 DEEPSPACE_SHIPMENTS_MAX 批。 */
    inTransit: BeltCargo[];
    /** 最近 BELT_IMPORT_WINDOW_WEEKS 周每周动用的配套，整数 kg（环形窗口，下标 = 周数 mod 13）。 */
    usedWeekKg: number[];
  };
  /** 微型 Terafab 网络：已投入的产品质量，kg；建成与建成日（没建成为 -1）。 */
  fab: { progressKg: number; done: boolean; doneDay: number };
  split: BeltSplit;
  /** 2.7 AU 就地的薄膜、运到 1 AU 的薄膜，kg。 */
  filmLocalKg: number;
  filmInnerKg: number;
  /** 运往内侧途中的薄膜，最多 DEEPSPACE_SHIPMENTS_MAX 批。 */
  filmInTransit: BeltCargo[];
  /** 小行星带造的芯片带来的计算功率，W（进 compute 总量；接入见 brain.ts 末尾「深空算力的聚合」）。 */
  chipsW: number;
  /** 设置：从内侧（SPS）送往小行星带的电功率，W（发送端）。 */
  beamW: number;
  metrics: BeltMetrics;
}

export function initBelt(_ctx?: InitContext): BeltState {
  const usedWeekKg: number[] = [];
  for (let i = 0; i < BELT_IMPORT_WINDOW_WEEKS; i++) usedWeekKg.push(0);
  return {
    fleet: initFleet(),
    seeds: [],
    tugKgPerYear: 0,
    vitamins: { stockKg: 0, inTransit: [], usedWeekKg },
    fab: { progressKg: 0, done: false, doneDay: -1 },
    split: { fab: 0, local: 1, inner: 0, chips: 0, mercurySeeds: 0 },
    filmLocalKg: 0, filmInnerKg: 0, filmInTransit: [],
    chipsW: 0, beamW: 0,
    metrics: { generationW: 0, needW: 0, powerFactor: 1, selfSufficient: false, importFreeDays: 0 },
  };
}

/** 每日（tick 槽 6c）。地基：桩（阶段 < 4 时什么都不做、不抽随机数；A5 实现见文件头）。 */
export function stepBelt(s: GameState): void {
  if (s.phase.current < 4) return;
  // A5：在途到达、一轮结束 / 开始、缺陷、送电、薄膜、芯片厂、metrics。
}

// ============================================================================
// 门槛读数（phases.ts 读；地基返回“未达到”的现值）
// ============================================================================

/** 阶段四门槛的太空功率，W = 在轨 + SPS + 月面（lunar.playerSpacePowerW）+ 小行星带薄膜的发电（Q-2：装机发电口径）。 */
export function beltSpacePowerW(s: Readonly<GameState>): number {
  return playerSpacePowerW(s as GameState) + s.belt.metrics.generationW;
}

/** 就地造芯片（微型 Terafab 网络）建成了没有。 */
export function beltFabDone(s: Readonly<GameState>): boolean {
  return s.belt.fab.done;
}

/** 连续没有动用地球配套的天数。 */
export function beltImportFreeDays(s: Readonly<GameState>): number {
  return s.belt.metrics.importFreeDays;
}

// ============================================================================
// 公开视图、行动、决策、不变量
// ============================================================================

/** 小行星带的公开视图（界面、默认策略只经它读；不含 endDay）。A5 在这里加配套、送电、芯片厂、后验预测区间等。 */
export interface BeltPublicView {
  fleet: FleetPublicView;
}

export function beltPublicView(s: Readonly<GameState>): BeltPublicView {
  return { fleet: fleetPublicView(s, s.belt.fleet) };
}

/** 小行星带的行动（地基：桩，一律拒绝、不改状态）。 */
export function handleBeltAction(_s: GameState, a: BeltAction): ActionResult {
  return { ok: false, code: 'unsupported', message: `小行星带的操作（${a.type}）还没有实现` };
}

/** 'vitaminOrder'、'defectRunaway'、'spaceTreaty' 的处理（地基：桩，接受任何已有选项、不改状态，免得决策卡住时间）。 */
export function resolveBeltDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}

/** 小行星带的不变量（地基：上限与非负；A5 补一轮的账与窗口）。成立返回 null。 */
export function checkBeltInvariants(s: Readonly<GameState>): string | null {
  const b = s.belt;
  if (b.seeds.length > DEEPSPACE_SHIPMENTS_MAX) return `在途种子 ${b.seeds.length} 批，超过上限 ${DEEPSPACE_SHIPMENTS_MAX}`;
  if (b.vitamins.inTransit.length > DEEPSPACE_SHIPMENTS_MAX) return `在途配套 ${b.vitamins.inTransit.length} 批，超过上限`;
  if (b.filmInTransit.length > DEEPSPACE_SHIPMENTS_MAX) return `在途薄膜 ${b.filmInTransit.length} 批，超过上限`;
  if (b.vitamins.usedWeekKg.length !== BELT_IMPORT_WINDOW_WEEKS) return `配套动用窗口 ${b.vitamins.usedWeekKg.length} 格`;
  for (const x of b.vitamins.usedWeekKg) if (!(Number.isInteger(x) && x >= 0)) return `配套动用窗口里有 ${x}`;
  for (const x of b.seeds) if (!(x.kg >= 0 && x.arriveDay >= x.departDay)) return `在途种子 ${x.kg} kg，${x.departDay} → ${x.arriveDay}`;
  const nn: Array<[string, number]> = [
    ['拖船运力', b.tugKgPerYear], ['配套库存', b.vitamins.stockKg], ['芯片厂进度', b.fab.progressKg], ['就地薄膜', b.filmLocalKg],
    ['内侧薄膜', b.filmInnerKg], ['小行星带芯片', b.chipsW], ['送电', b.beamW], ['小行星带发电', b.metrics.generationW], ['舰队用电', b.metrics.needW],
    ['不靠补给的天数', b.metrics.importFreeDays],
  ];
  for (const [k, v] of nn) if (!(Number.isFinite(v) && v >= 0)) return `${k} = ${v}`;
  const sp = b.split;
  const sum = sp.fab + sp.local + sp.inner + sp.chips + sp.mercurySeeds;
  if (!(Math.abs(sum - 1) <= 1e-9) || sp.fab < 0 || sp.local < 0 || sp.inner < 0 || sp.chips < 0 || sp.mercurySeeds < 0) return `产品去向的份额之和 = ${sum}`;
  if (!(b.metrics.powerFactor > 0 && b.metrics.powerFactor <= 1)) return `送电系数 = ${b.metrics.powerFactor}`;
  return null;
}
