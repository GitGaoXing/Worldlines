// belt.ts — 阶段四：小行星带（M5 设计第 6 节；拍板 Q-2、W-1、W-3、W-5、W-6）。M5 地基包 F5 写类型、初值与桩；一波包 A5 实现。
//
// 【所有权】切片 state.belt。只有本文件改写它；舰队 belt.fleet 的质量、缺陷、轮次只经 replication.ts 的改写接口变（I-9，见那边文件头）；
//   fleet.share / fleet.verify 是玩家设置，本文件直接写（setFleetPlan；“隔离复检”开轮时临时换成全检，开完换回）。
//
// 【每日】（tick 槽 6c，lunar 之后、orbital 之前；阶段 < 4 时第一行就返回：什么都不做、不抽随机数，阶段一至三的基线逐字不变）
//   1. 拖船运力 tugKgPerYear = 已完工的 beltTug 项目规模之和（W-3；阶段三完工的也算上）。
//   2. 到达：种子（BELT_SEED_FILM_SHARE 是薄膜，就地铺开；其余是工厂，replication.addPendingSeeds）、配套（进库存）、运往内侧的薄膜（进 filmInnerKg）。
//      阶段三发出、阶段三就到了的种子在途待命，进入阶段四的第一天到达（设计 6.1：种子到达后只待命）。
//   3. 送电少卖的 SPS 电（读数）：进行中这一轮锁定的送电 beamLockedW 让 SPS 少卖的电 × 售电价，记进 cum.beamUsd（不扣钱：sps.ts 已经少卖，见「送电」）。
//   4. 一轮到期（replication.cycleDueToday）→ finishCycle（缺陷过 DEFECT_RUNAWAY 时传有效产出折扣）→ 产品按 split 分去向（见「产品」）→
//      缺陷警报（'defectRunaway'）、条约（'spaceTreaty'，舰队第一轮结束时开一次）。
//   5. metrics：发电（就地 + 内侧薄膜）、用电（K × BELT_POWER_W_PER_KG）、下一轮的送电系数 e（预览，按现在的 beamW 设置）。
//   6. 没在跑且有工厂（K + pendingKg > 0）→ 试开一轮：可用电为 0 → 停在“断电”；配套不够 → 停在“等配套”（设计 5.2：不中途停）；
//      否则一次扣掉这一轮的配套（进 13 周窗口）、锁定送电、按“隔离复检”换验证档、replication.startCycle（自主档读
//      oversight.delegations.deepSpace.autonomy，引擎锁进这一轮）。停摆天数记进 stallDays，状态变化记日志。
//   7. 不靠补给的天数（13 周窗口）、'vitaminOrder' 提醒（按公开后验；决策一次最多订到拖船排期与现金的 BELT_VITAMIN_ORDER_CASH_SHARE 为止）。
//
// 【配套】（设计 6.1；W-6）每 kg 新工厂要 vitaminShare(s) kg 地球配套：起步 START.engineering.replicationVitaminShare（0.05）× 科技倍数
//   techEffect('replicationDefect')（月壤屏蔽 ×0.5：屏蔽与耐辐射件改用月壤），不低于成熟闭合度 BELT_VITAMIN_SHARE_MATURE（设计稿 1e-3 是科技目标）；
//   再乘 (1 − 芯片厂进度)，芯片厂建成后为 0。一轮开始时按这一轮要造的新工厂一次扣（K(1 − d) × 有效产出折扣 × s × REPL_YIELD，开始时就定了，
//   不含 T）。种子套件里另有 START.engineering.replicationSeedVitaminShare 的配套（阶段四发的种子进窗口）。
//   窗口 vitamins.usedWeekKg：13 格整数 kg，格号 = floor(day / 7) mod 13；每天步进末尾把“明天所在周”的格在周首清零（行动在当天步进之前执行，
//   这样周首那天行动记的量不会被当天的步进清掉）。importFreeDays：还没有舰队为 0；窗口全 0 为 91；否则从最近一个动用过的周的周末算起。
//
// 【拖船】一批 kg 占用拖船 kg × 航线倍数 ÷ tugKgPerYear 年；排在 tugFreeDay 之后，装完那天出发（departDay），航程后到达。
//   排期最多到 BELT_TUG_BACKLOG_MAX_DAYS 天以后。种子、配套共用。运回内侧的薄膜自己当光帆飞，不占拖船（自行决定）。
//
// 【送电】（设计 6.3）发电 = 就地薄膜 × W/kg(2.7 AU) + 内侧薄膜 × W/kg(1 AU)，W/kg = solarFluxWm2 × filmEfficiency ÷ filmArealDensity ×
//   techEffect('filmWPerKg')。用电 = (K + pendingKg) × BELT_POWER_W_PER_KG（W-6：replicationEnergyPerKg ÷ 参考一轮 0.5 年 ≈ 32 W/kg，不随 T 变）。
//   可用电 = 就地薄膜发电 + min(beamW, SPS 发电) × powerBeamEfficiencyAu（要 powerBeaming 标志）。e = clamp(可用 / 用电, BELT_POWER_FACTOR_MIN, 1)。
//   一轮开始时锁定 e（引擎）和送电 beamLockedW（这里），中途改 beamW 下一轮才生效（坑 3）。可用电为 0 时不开轮（“断电”）；电少只让一轮变慢。
//   送电的代价（M5 I5a，W-14）：sps.ts 先从 SPS 发电里扣掉锁定的送电再朝地球送、再卖，少卖的钱就是代价（不再另扣 'opex'）；
//   这里只按 sps.spsSoldWFor 算少卖了多少（SPS 售电被需求上限弃掉的那部分电拿去送，不少卖），记进 cum.beamUsd 给界面看。
//
// 【产品】（设计 6.4、6.5）一轮结束：产品投入 productInputKg 按 split 分——fab / local / inner 按薄膜算（× FILM_YIELD）：芯片厂进度、就地薄膜、
//   运往内侧（霍曼航程后进 filmInnerKg）；chips × CHIP_YIELD → chipsW（每 kg 按 START.engineering.computePayloadSpecificPower ×
//   techEffect('satComputeWPerKg')）；mercurySeeds × REPL_YIELD → swarm.receiveBeltSeeds（B5）。芯片厂建成后 fab 那份按就地薄膜算，
//   超出 BELT_FAB_KG 的部分也是。芯片厂要 microFab 标志。
//
// 【缺陷】（设计 6.2；W-13：坏工厂也复制，d 能一路涨过警戒线）d ≥ DEFECT_ALARM 时（一轮结束时查）开 'defectRunaway'：清除（clearDefects，
//   拆掉坏工厂，丢质量 K·d）/ 隔离复检（默认：接下来 DEFECT_QUARANTINE_CYCLES 轮强制全检，且这几轮每轮结束时 scaleDefects 把 d 乘
//   DEFECT_QUARANTINE_MULT，不丢质量）/ 不管（不再提醒，直到 d 回到警戒线以下）。d ≥ DEFECT_RUNAWAY 时坏工厂抢原料，有效产出乘 1 − DEFECT_RUNAWAY_SLOPE × (d − DEFECT_RUNAWAY)。
//
// 【信息边界】（设计第 17 节）本文件不读世界线参数，也不读 cycle.endDay（只用 replication.cycleDueToday）；一轮之内所有公开量
//   （视图、日志、决策文案）都不随 T 变；tools/check-leak.ts 的 T 一节与 tests/m5-belt 换 T 逐字比较。
// 读：replication（引擎与后验）、oversight（deepSpace 的自主档）、tech（beltSeeds、powerBeaming、microFab、mercuryMining、replicationDefect、
//   filmWPerKg、satComputeWPerKg）、lunar（月面产线、太空功率）、orbital.sps 的发电与售电、projects 的 beltTug。
// 写别的切片只经接口：economy.trySpend / trySpendExact（花钱）、projects.adjustCredibility（条约）、events.openDecision / logEvent、
//   swarm.receiveBeltSeeds（交接）。
// 随机流：不自己抽（一轮用时的随机数在 replication.startCycle 里，流 'replication'）。

import {
  BELT_FAB_KG, BELT_FAST_COST_MULT, BELT_FAST_TRANSIT_DAYS, BELT_IMPORT_WINDOW_WEEKS, BELT_POWER_FACTOR_MIN, BELT_REF_CYCLE_YEARS,
  BELT_SEED_FILM_SHARE, BELT_SEED_USD_PER_KG, BELT_TREATY_MIN_VERIFY, BELT_TREATY_REFUSE_CREDIBILITY, BELT_TREATY_SIGN_CREDIBILITY,
  BELT_TUG_BACKLOG_MAX_DAYS, BELT_VITAMIN_ASK_GAP_DAYS, BELT_VITAMIN_ORDER_CASH_SHARE, BELT_VITAMIN_SHARE_MATURE, BELT_VITAMIN_USD_PER_KG, CHIP_YIELD, DAYS_PER_WEEK,
  DAYS_PER_YEAR, DEEPSPACE_CYCLE_MULT_BY_AUTONOMY, DEEPSPACE_SHIPMENTS_MAX, DEFECT_ALARM, DEFECT_QUARANTINE_CYCLES, DEFECT_QUARANTINE_MULT, DEFECT_RUNAWAY,
  DEFECT_RUNAWAY_SLOPE, FILM_YIELD, PHASE4_IMPORT_FREE_DAYS, PHASE4_SPACE_POWER_W, REPL_FIRST_CYCLE_MULT, REPL_YIELD, VERIFY_CYCLE_MULT,
} from '../data/balance';
import { START } from '../data/start2027';
import { formatUsdZh, spendable, trySpendExact } from './economy';
import { logEvent, openDecision, type Decision, type DecisionDraft } from './events';
import { lunarPlantsKgPerYear, playerSpacePowerW } from './lunar';
import { ASTEROID_BELT_CENTER_AU, hohmannHalfPeriodDays, solarFluxWm2 } from './physics';
import { adjustCredibility } from './projects';
import {
  MAX_VERIFY, addPendingSeeds, clearDefects, scaleDefects, currentPosterior, cycleDueToday, cyclePredictiveInterval, finishCycle, fleetPublicView, initFleet,
  powerCycleMult, startCycle, type Fleet, type FleetPublicView, type VerifyLevel,
} from './replication';
import { SPS_PRICE_USD_PER_W_YEAR, spsSoldWFor } from './sps';
import { receiveBeltSeeds } from './swarm';
import { techEffect, techUnlocked } from './tech';
import type { ActionResult, BeltAction } from './actions';
import type { GameState, InitContext } from './state';

/** 种子与配套的航线：霍曼转移（physics.hohmannHalfPeriodDays(1, ASTEROID_BELT_CENTER_AU, …)）或快速（贵、快）。 */
export const BELT_ROUTES = ['hohmann', 'fast'] as const;
export type BeltRoute = (typeof BELT_ROUTES)[number];

/** 舰队为什么停着：'none' 没停（在跑，或还没有工厂）；'vitamins' 等地球配套；'power' 断电（可用电为 0）。 */
export const BELT_WAITS = ['none', 'vitamins', 'power'] as const;
export type BeltWait = (typeof BELT_WAITS)[number];

/** 缺陷警报：'none' 没响；'open' 'defectRunaway' 待决；'ignored' 玩家选了“不管”（d 回到警戒线以下才重新武装）。 */
export type BeltDefectAlarm = 'none' | 'open' | 'ignored';
/** 小行星采矿条约：还没问 / 待决 / 签了 / 拒签。 */
export type BeltTreaty = 'unasked' | 'open' | 'signed' | 'refused';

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
  /** 舰队用电，W（= (K + pendingKg) × BELT_POWER_W_PER_KG）。 */
  needW: number;
  /** 送电系数 e ∈ (0, 1]（可用电 / 用电，夹住）：按现在的设置算的“下一轮”的值；一轮开始时锁定进 cycle.powerFactor。 */
  powerFactor: number;
  /** 不再需要地球配套（芯片厂建成）。 */
  selfSufficient: boolean;
  /** 连续没有动用地球配套的天数（13 周窗口全为 0 = PHASE4_IMPORT_FREE_DAYS）；还没有舰队为 0。 */
  importFreeDays: number;
}

/** 累计账（公开；不变量对账用）。 */
export interface BeltLedger {
  /** 发出的种子，kg（含薄膜与配套）；花的钱（工厂本体 + 种子里的配套），美元。 */
  seedsKg: number;
  seedsUsd: number;
  /** 订的配套，kg；花的钱，美元。 */
  vitaminsOrderedKg: number;
  vitaminsUsd: number;
  /** 到库的配套、各轮开始时从库存扣掉的配套，kg（库存 = 到库 − 扣掉）。 */
  vitaminsArrivedKg: number;
  vitaminsUsedKg: number;
  /** 记进 13 周窗口的整数 kg 合计（各轮的配套 + 阶段四发出的种子里的配套）。 */
  importLoggedKg: number;
  /** 造出（或随种子到达）的薄膜，kg（= 就地 + 内侧 + 运往内侧途中 + 芯片厂进度）。 */
  filmKg: number;
  /** 送电少卖的 SPS 电，美元。 */
  beamUsd: number;
}

export interface BeltState {
  fleet: Fleet;
  /** 在途种子（到达后进 fleet.pendingKg）；最多 DEEPSPACE_SHIPMENTS_MAX 批。 */
  seeds: BeltSeedShipment[];
  /** 拖船运力，kg/年（= 已完工的 beltTug 项目规模之和；限制每年能发多少种子与配套）。 */
  tugKgPerYear: number;
  /** 拖船排期：下一批最早从哪天开始装（游戏日）。 */
  tugFreeDay: number;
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
  /** 进行中这一轮锁定的送电，W（发送端，开始时按 SPS 发电封顶；没有一轮在跑为 0）。 */
  beamLockedW: number;
  /** 舰队为什么停着（公开）。 */
  wait: BeltWait;
  /** 累计停摆天数（等配套 + 断电）。 */
  stallDays: number;
  /** “隔离复检”还剩几轮强制全检。 */
  quarantineLeft: number;
  /** 进行中这一轮是隔离复检的一轮（开轮时置位；结束时据此 scaleDefects 并清掉）。 */
  quarantineCycle: boolean;
  defectAlarm: BeltDefectAlarm;
  /** 下一次可以提醒 'vitaminOrder' 的最早日子（一轮结束时提前到当天）。 */
  vitaminAskDay: number;
  treaty: BeltTreaty;
  cum: BeltLedger;
  metrics: BeltMetrics;
}

export function initBelt(_ctx?: InitContext): BeltState {
  const usedWeekKg: number[] = [];
  for (let i = 0; i < BELT_IMPORT_WINDOW_WEEKS; i++) usedWeekKg.push(0);
  return {
    fleet: initFleet(),
    seeds: [],
    tugKgPerYear: 0,
    tugFreeDay: 0,
    vitamins: { stockKg: 0, inTransit: [], usedWeekKg },
    fab: { progressKg: 0, done: false, doneDay: -1 },
    split: { fab: 0, local: 1, inner: 0, chips: 0, mercurySeeds: 0 },
    filmLocalKg: 0, filmInnerKg: 0, filmInTransit: [],
    chipsW: 0, beamW: 0, beamLockedW: 0,
    wait: 'none', stallDays: 0, quarantineLeft: 0, quarantineCycle: false, defectAlarm: 'none', vitaminAskDay: 0, treaty: 'unasked',
    cum: {
      seedsKg: 0, seedsUsd: 0, vitaminsOrderedKg: 0, vitaminsUsd: 0, vitaminsArrivedKg: 0, vitaminsUsedKg: 0, importLoggedKg: 0, filmKg: 0, beamUsd: 0,
    },
    metrics: { generationW: 0, needW: 0, powerFactor: 1, selfSufficient: false, importFreeDays: 0 },
  };
}

// ============================================================================
// 由现实数与设定值推出的常数（模块加载时算一次）
// ============================================================================

const E = START.engineering;
/** 单位换算：一天的秒数（不是参数）。 */
const SECONDS_PER_DAY = 24 * 3600;
/** 舰队用电，W/kg（W-6：replicationEnergyPerKg ÷ 参考一轮；0.5e9 J/kg ÷ (0.5 × 364 × 86400 s) ≈ 31.8 W/kg）。不随 T 变。 */
export const BELT_POWER_W_PER_KG = E.replicationEnergyPerKg.value / (BELT_REF_CYCLE_YEARS * DAYS_PER_YEAR * SECONDS_PER_DAY);
/** 霍曼转移 1 → 2.7 AU 的航程，天（约 458）。 */
export const BELT_HOHMANN_DAYS = Math.round(hohmannHalfPeriodDays(1, ASTEROID_BELT_CENTER_AU, DAYS_PER_YEAR));
/** 薄膜每 kg 的发电（科技倍数之前），W/kg：1 AU 与 2.7 AU。 */
const FILM_W_PER_KG_1AU = (solarFluxWm2(1) * E.filmEfficiency.value) / E.filmArealDensity.value;
const FILM_W_PER_KG_BELT = (solarFluxWm2(ASTEROID_BELT_CENTER_AU) * E.filmEfficiency.value) / E.filmArealDensity.value;
const ROUTE_LABEL: Readonly<Record<BeltRoute, string>> = { hohmann: '霍曼航线', fast: '快速航线' };
const WAIT_LABEL: Readonly<Record<BeltWait, string | null>> = { none: null, vitamins: '等地球配套', power: '断电' };

/** 航线的航程，天。 */
export function routeTransitDays(route: BeltRoute): number {
  return route === 'fast' ? BELT_FAST_TRANSIT_DAYS : BELT_HOHMANN_DAYS;
}

/** 航线每 kg 占用的拖船运力倍数。 */
export function routeTugMult(route: BeltRoute): number {
  return route === 'fast' ? BELT_FAST_COST_MULT : 1;
}

/** 薄膜每 kg 的发电，W/kg（就地 2.7 AU、运回 1 AU），乘科技倍数 filmWPerKg。 */
export function filmWPerKgBelt(s: Readonly<GameState>): number {
  return FILM_W_PER_KG_BELT * techEffect(s as GameState, 'filmWPerKg');
}
export function filmWPerKgInner(s: Readonly<GameState>): number {
  return FILM_W_PER_KG_1AU * techEffect(s as GameState, 'filmWPerKg');
}

/** 每 kg 小行星带芯片的计算功率，W/kg。 */
function chipWPerKg(s: GameState): number {
  return E.computePayloadSpecificPower.value * techEffect(s, 'satComputeWPerKg');
}

// ============================================================================
// 条件与小工具（纯查询）
// ============================================================================

/** 能不能发种子（W-1：techUnlocked('beltSeeds') 或阶段三预研完 selfReplication）。 */
export function beltSeedsAvailable(s: Readonly<GameState>): boolean {
  return techUnlocked(s as GameState, 'beltSeeds') || s.tech.preResearched.includes('selfReplication');
}

/** 小行星带的操作开放了没有：阶段四起，或阶段三就能发种子时（预发种子、预订配套、预设配比）。 */
export function beltOpen(s: Readonly<GameState>): boolean {
  return s.phase.current >= 4 || beltSeedsAvailable(s);
}

/** 产品能不能分给水星种子（阶段五预研之前必须是 0：mercuryMining 标志或预研完 planetaryMining）。 */
export function beltMercurySeedsAvailable(s: Readonly<GameState>): boolean {
  return techUnlocked(s as GameState, 'mercuryMining') || s.tech.preResearched.includes('planetaryMining');
}

/** 已完工的 beltTug 项目规模之和，kg/年（不分配内存）。 */
function tugFromProjects(s: Readonly<GameState>): number {
  const list = s.projects.list;
  let sum = 0;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.template === 'beltTug' && p.status === 'done') sum += p.size;
  }
  return sum;
}

function refreshTug(s: GameState): void {
  const t = tugFromProjects(s);
  if (t !== s.belt.tugKgPerYear) s.belt.tugKgPerYear = t;
}

/** 芯片厂进度为 progressKg 时每 kg 新工厂要的地球配套，kg/kg（见文件头「配套」；建成即 progressKg ≥ BELT_FAB_KG 时为 0）。 */
function vitaminShareAt(s: Readonly<GameState>, progressKg: number): number {
  const prog = progressKg / BELT_FAB_KG;
  if (prog >= 1) return 0;
  const tech = E.replicationVitaminShare.value * techEffect(s as GameState, 'replicationDefect');
  const base = tech > BELT_VITAMIN_SHARE_MATURE ? tech : BELT_VITAMIN_SHARE_MATURE;
  return base * (1 - (prog > 0 ? prog : 0));
}

/** 每 kg 新工厂要的地球配套，kg/kg。 */
export function vitaminShare(s: Readonly<GameState>): number {
  return s.belt.fab.done ? 0 : vitaminShareAt(s, s.belt.fab.progressKg);
}

/** 缺陷份额 d → 一轮的有效产出折扣（d ≥ DEFECT_RUNAWAY 时坏工厂抢原料）。 */
export function defectOutputMult(d: number): number {
  if (!(d >= DEFECT_RUNAWAY)) return 1;
  const m = 1 - DEFECT_RUNAWAY_SLOPE * (d - DEFECT_RUNAWAY);
  return m > 0 ? (m < 1 ? m : 1) : 0;
}

/** 下一轮实际用的验证档（隔离复检期间强制全检）。 */
function effectiveVerify(b: Readonly<BeltState>): VerifyLevel {
  return b.quarantineLeft > 0 ? MAX_VERIFY : b.fleet.verify;
}

/** 下一轮（按现在的设置）的开始时的 K、d，与这一轮要扣的配套 kg（不分配内存；不含 T）。 */
function nextCycleVitaminsKg(s: Readonly<GameState>): number {
  const f = s.belt.fleet;
  const k = f.fleetKg + f.pendingKg;
  if (!(k > 0)) return 0;
  const d = (f.defectShare * f.fleetKg) / k;
  const newKg = k * defectOutputMult(d) * f.share * REPL_YIELD; // 坏工厂也复制：全部后代
  return newKg * vitaminShare(s);
}

/** 自主档 0–3（深空业务域的委托档）。 */
function deepSpaceAutonomy(s: Readonly<GameState>): number {
  const a = Math.round(s.oversight.delegations.deepSpace.autonomy);
  return a < 0 ? 0 : a > 3 ? 3 : a;
}

/** 下一轮的已知修正之积（与 replication.knownMultParts 同一套式子，不分配内存；用现在的设置与 metrics.powerFactor）。 */
export function nextKnownMult(s: Readonly<GameState>): number {
  const b = s.belt;
  return DEEPSPACE_CYCLE_MULT_BY_AUTONOMY[deepSpaceAutonomy(s)] * VERIFY_CYCLE_MULT[effectiveVerify(b)] * powerCycleMult(b.metrics.powerFactor)
    * (b.fleet.siteFresh ? REPL_FIRST_CYCLE_MULT : 1);
}

/** 送电能送到的（发送端，W）：要 powerBeaming 标志，按 SPS 发电封顶。 */
function beamSendableW(s: Readonly<GameState>, w: number): number {
  if (!(w > 0) || !techUnlocked(s as GameState, 'powerBeaming')) return 0;
  const g = s.orbital.sps.metrics.generationW;
  return w < g ? w : g;
}

/** 就地薄膜的发电 + 按现在的送电设置送到的电，W（下一轮的可用电）。 */
function availableW(s: Readonly<GameState>): number {
  const b = s.belt;
  return b.filmLocalKg * filmWPerKgBelt(s) + beamSendableW(s, b.beamW) * E.powerBeamEfficiencyAu.value;
}

/** 窗口里今天所在的格。 */
function windowSlot(day: number): number {
  return Math.floor(day / DAYS_PER_WEEK) % BELT_IMPORT_WINDOW_WEEKS;
}

/** 记一笔动用的地球配套进 13 周窗口（整数 kg，向上取整）。只在阶段 ≥ 4 记（阶段三的窗口不清零，记了会留到阶段四）。 */
function recordImport(s: GameState, kg: number): void {
  if (!(kg > 0) || s.phase.current < 4) return;
  const n = Math.ceil(kg);
  const b = s.belt;
  b.vitamins.usedWeekKg[windowSlot(s.day)] += n;
  b.cum.importLoggedKg += n;
}

function fmtKg(kg: number): string {
  const t = kg / 1e3;
  if (t >= 1e8) return `${(t / 1e8).toFixed(2)} 亿吨`;
  if (t >= 1e4) return `${(t / 1e4).toFixed(t >= 1e6 ? 0 : 1)} 万吨`;
  return `${Math.round(t)} 吨`;
}

function fmtW(w: number): string {
  if (w >= 1e15) return `${(w / 1e15).toFixed(2)} PW`;
  if (w >= 1e12) return `${(w / 1e12).toFixed(2)} TW`;
  if (w >= 1e9) return `${(w / 1e9).toFixed(1)} GW`;
  return `${(w / 1e6).toFixed(0)} MW`;
}

const fail = (code: 'invalid' | 'blocked' | 'insufficientFunds', message: string): ActionResult => ({ ok: false, code, message });

// ============================================================================
// 拖船与在途
// ============================================================================

/** 一批货的排期与价格（纯查询；界面的预览与行动共用）。blocked 是不能发的原因（不含钱够不够）。 */
export interface BeltShipmentQuote {
  kind: 'seeds' | 'vitamins';
  kg: number;
  route: BeltRoute;
  costUsd: number;
  /** 装完出发的日子、到达的日子（游戏日）。 */
  departDay: number;
  arriveDay: number;
  /** 占用拖船的天数。 */
  tugDays: number;
  /** 这条航线上现在最多还能排多少 kg（排期上限之内）。 */
  maxKg: number;
  blocked: string | null;
}

export function quoteShipment(s: Readonly<GameState>, kind: 'seeds' | 'vitamins', kg: number, route: BeltRoute): BeltShipmentQuote {
  const b = s.belt;
  const tug = tugFromProjects(s);
  const mult = routeTugMult(route);
  const start = b.tugFreeDay > s.day ? b.tugFreeDay : s.day;
  const tugDays = tug > 0 ? Math.ceil((kg * mult * DAYS_PER_YEAR) / tug) : 0;
  const departDay = start + tugDays;
  const room = BELT_TUG_BACKLOG_MAX_DAYS - (start - s.day);
  const maxKg = tug > 0 && room > 0 ? Math.floor((room * tug) / (mult * DAYS_PER_YEAR)) : 0;
  const unit = kind === 'seeds' ? BELT_SEED_USD_PER_KG + E.replicationSeedVitaminShare.value * BELT_VITAMIN_USD_PER_KG : BELT_VITAMIN_USD_PER_KG;
  let blocked: string | null = null;
  if (kind === 'seeds' && !beltSeedsAvailable(s)) blocked = '要先研究「自复制」（阶段三可以预研）才能发种子';
  else if (!beltOpen(s)) blocked = '要到阶段四（或在阶段三预研「自复制」之后）才能往小行星带发货';
  else if (kind === 'seeds' && !(lunarPlantsKgPerYear(s as GameState) > 0)) blocked = '种子是月面产线的拷贝：要先有月面产线';
  else if (!(tug > 0)) blocked = '没有拖船运力：先立项「小行星带拖船」';
  else if (departDay - s.day > BELT_TUG_BACKLOG_MAX_DAYS) {
    blocked = `拖船排期最多排到 ${BELT_TUG_BACKLOG_MAX_DAYS} 天以后：这条航线现在最多还能发 ${fmtKg(maxKg)}`;
  }
  return { kind, kg, route, costUsd: kg * unit, departDay, arriveDay: departDay + routeTransitDays(route), tugDays, maxKg, blocked };
}

/** 发一批货（种子或配套）：校验、付钱、排拖船、进在途清单（超过上限并进最后一批）。 */
function ship(s: GameState, kind: 'seeds' | 'vitamins', kg: number, route: BeltRoute): ActionResult {
  refreshTug(s);
  const q = quoteShipment(s, kind, kg, route);
  if (q.blocked !== null) return fail('blocked', q.blocked);
  if (!trySpendExact(s, 'spacex', q.costUsd, 'opex')) return fail('insufficientFunds', `钱不够：这批要 ${formatUsdZh(q.costUsd)}`);
  const b = s.belt;
  b.tugFreeDay = q.departDay;
  if (kind === 'seeds') {
    const list = b.seeds;
    if (list.length < DEEPSPACE_SHIPMENTS_MAX) list.push({ kg, departDay: q.departDay, arriveDay: q.arriveDay, route });
    else {
      const last = list[list.length - 1];
      last.kg += kg;
      if (q.arriveDay > last.arriveDay) last.arriveDay = q.arriveDay;
    }
    b.cum.seedsKg += kg;
    b.cum.seedsUsd += q.costUsd;
    recordImport(s, kg * E.replicationSeedVitaminShare.value);
    logEvent(s, 'belt', `向小行星带发出种子 ${fmtKg(kg)}（${ROUTE_LABEL[route]}，花 ${formatUsdZh(q.costUsd)}），预计 ${q.arriveDay - s.day} 天后到达`, 'info');
  } else {
    const list = b.vitamins.inTransit;
    if (list.length < DEEPSPACE_SHIPMENTS_MAX) list.push({ kg, arriveDay: q.arriveDay });
    else {
      const last = list[list.length - 1];
      last.kg += kg;
      if (q.arriveDay > last.arriveDay) last.arriveDay = q.arriveDay;
    }
    b.cum.vitaminsOrderedKg += kg;
    b.cum.vitaminsUsd += q.costUsd;
    logEvent(s, 'belt', `订了地球配套 ${fmtKg(kg)}（${ROUTE_LABEL[route]}，花 ${formatUsdZh(q.costUsd)}），预计 ${q.arriveDay - s.day} 天后到库`, 'info');
  }
  return { ok: true };
}

/** 到达的种子、配套、薄膜（原地压缩清单，不分配内存）。 */
function arrivals(s: GameState): void {
  const b = s.belt, day = s.day;
  let j = 0;
  const seeds = b.seeds;
  for (let i = 0; i < seeds.length; i++) {
    const x = seeds[i];
    if (x.arriveDay <= day) {
      const film = x.kg * BELT_SEED_FILM_SHARE;
      b.filmLocalKg += film;
      b.cum.filmKg += film;
      addPendingSeeds(b.fleet, x.kg - film);
      logEvent(s, 'belt', `种子 ${fmtKg(x.kg)} 到达小行星带（其中薄膜 ${fmtKg(film)} 就地铺开发电），等下一轮开始时并入舰队`, 'good');
    } else seeds[j++] = x;
  }
  seeds.length = j;
  j = 0;
  const vit = b.vitamins.inTransit;
  for (let i = 0; i < vit.length; i++) {
    const x = vit[i];
    if (x.arriveDay <= day) {
      b.vitamins.stockKg += x.kg;
      b.cum.vitaminsArrivedKg += x.kg;
      logEvent(s, 'belt', `地球配套 ${fmtKg(x.kg)} 到库（库存 ${fmtKg(b.vitamins.stockKg)}）`, 'info');
    } else vit[j++] = x;
  }
  vit.length = j;
  j = 0;
  const film = b.filmInTransit;
  for (let i = 0; i < film.length; i++) {
    const x = film[i];
    if (x.arriveDay <= day) b.filmInnerKg += x.kg;
    else film[j++] = x;
  }
  film.length = j;
}

// ============================================================================
// 一轮的结束与开始
// ============================================================================

/** 一轮结束：交付、分产品、缺陷警报、条约。 */
function finishBeltCycle(s: GameState): void {
  const b = s.belt, f = b.fleet;
  const r = finishCycle(s, f, 'belt', defectOutputMult(f.defectShare));
  if (r === null) return;
  b.beamLockedW = 0;
  if (b.quarantineCycle) { // 隔离复检的一轮：同一天、finishCycle 之后修好七成坏工厂（不丢质量）
    b.quarantineCycle = false;
    scaleDefects(s, f, DEFECT_QUARANTINE_MULT);
  }
  const sp = b.split;
  const inKg = r.productInputKg;
  // 薄膜（芯片厂构件、就地、运往内侧）
  let toFab = 0;
  let local = inKg * sp.local * FILM_YIELD;
  const inner = inKg * sp.inner * FILM_YIELD;
  const fabFilm = inKg * sp.fab * FILM_YIELD;
  if (fabFilm > 0) {
    const room = b.fab.done ? 0 : BELT_FAB_KG - b.fab.progressKg;
    toFab = fabFilm < room ? fabFilm : room > 0 ? room : 0;
    local += fabFilm - toFab;
  }
  b.filmLocalKg += local;
  b.cum.filmKg += local + inner + toFab;
  if (toFab > 0) {
    b.fab.progressKg += toFab;
    if (b.fab.progressKg >= BELT_FAB_KG) {
      b.fab.progressKg = BELT_FAB_KG;
      b.fab.done = true;
      b.fab.doneDay = s.day;
      logEvent(s, 'belt', '微型 Terafab 网络建成：小行星带不再需要地球配套，产品里可以分一份造芯片', 'good');
    }
  }
  if (inner > 0) {
    const list = b.filmInTransit, arrive = s.day + BELT_HOHMANN_DAYS;
    if (list.length < DEEPSPACE_SHIPMENTS_MAX) list.push({ kg: inner, arriveDay: arrive });
    else { // 并进最后一批（到达日取晚的，不会提前到）
      const last = list[list.length - 1];
      last.kg += inner;
      if (arrive > last.arriveDay) last.arriveDay = arrive;
    }
  }
  // 芯片（要芯片厂建成；setBeltSplit 已校验）、水星种子（交给 B5）
  const chipKg = inKg * sp.chips * CHIP_YIELD;
  if (chipKg > 0) b.chipsW += chipKg * chipWPerKg(s);
  const mercKg = inKg * sp.mercurySeeds * REPL_YIELD;
  if (mercKg > 0) receiveBeltSeeds(s, mercKg);
  const c = r.obs;
  logEvent(s, 'belt', `小行星带第 ${c.n} 轮复制完成：用了 ${c.days} 天（已知修正 ×${c.knownMult.toFixed(2)}）；新工厂 ${fmtKg(r.newKg)}，`
    + `舰队 ${fmtKg(f.fleetKg)}，产品投入 ${fmtKg(inKg)}；缺陷份额 ${(f.defectShare * 100).toFixed(1)}%`, 'info');
  // 缺陷警报
  const d = f.defectShare;
  if (b.defectAlarm === 'ignored' && d < DEFECT_ALARM) b.defectAlarm = 'none';
  if (b.defectAlarm === 'none' && b.quarantineLeft === 0 && d >= DEFECT_ALARM) {
    b.defectAlarm = 'open';
    openDecision(s, defectDraft(s));
  }
  // 条约：舰队第一轮结束时问一次
  if (b.treaty === 'unasked') {
    b.treaty = 'open';
    openDecision(s, treatyDraft());
  }
  // 后验更新了：配套提醒可以马上重新看一次
  if (b.vitaminAskDay > s.day) b.vitaminAskDay = s.day;
}

/** 试开一轮（舰队没在跑、有工厂时调）。返回停摆原因（开成了为 'none'）。 */
function tryStartBeltCycle(s: GameState): BeltWait {
  const b = s.belt, f = b.fleet;
  if (b.metrics.needW > 0 && !(availableW(s) > 0)) return 'power';
  const vit = nextCycleVitaminsKg(s);
  if (vit > b.vitamins.stockKg) return 'vitamins';
  const beam = beamSendableW(s, b.beamW);
  const saved = f.verify;
  if (b.quarantineLeft > 0) f.verify = MAX_VERIFY;
  const c = startCycle(s, f, 'belt', {
    autonomy: deepSpaceAutonomy(s), powerFactor: b.metrics.powerFactor, heatMult: 1, matterMult: 1, vitaminsKg: vit,
  });
  f.verify = saved;
  if (c === null) return 'none';
  if (b.quarantineLeft > 0) { b.quarantineLeft--; b.quarantineCycle = true; }
  if (vit > 0) {
    const left = b.vitamins.stockKg - vit;
    b.vitamins.stockKg = left > 0 ? left : 0;
    b.cum.vitaminsUsedKg += vit;
    recordImport(s, vit);
  }
  b.beamLockedW = beam;
  const iv = cyclePredictiveInterval(currentPosterior(s), c.knownMult);
  logEvent(s, 'belt', `小行星带第 ${c.n} 轮复制开始：舰队 ${fmtKg(c.inputKg)}，复制份额 ${Math.round(c.share * 100)}%，已知修正 ×${c.knownMult.toFixed(2)}`
    + `（送电系数 ${c.powerFactor.toFixed(2)}${vit > 0 ? `，扣配套 ${fmtKg(vit)}` : ''}）；按公开后验，80% 在 ${Math.round(iv.lo80Days)}–${Math.round(iv.hi80Days)} 天内完成`, 'info');
  return 'none';
}

/** 送电、发电、用电与下一轮的送电系数（每天重算；没有舰队、没有薄膜时保持初值）。 */
function updatePowerMetrics(s: GameState): void {
  const b = s.belt, m = b.metrics, f = b.fleet;
  m.generationW = b.filmLocalKg * filmWPerKgBelt(s) + b.filmInnerKg * filmWPerKgInner(s);
  m.needW = (f.fleetKg + f.pendingKg) * BELT_POWER_W_PER_KG;
  if (m.needW > 0) {
    const e = availableW(s) / m.needW;
    m.powerFactor = e > BELT_POWER_FACTOR_MIN ? (e < 1 ? e : 1) : BELT_POWER_FACTOR_MIN;
  } else m.powerFactor = 1;
  m.selfSufficient = b.fab.done;
}

/** 连续没有动用地球配套的天数（见文件头「配套」）。 */
function importFreeDaysNow(s: Readonly<GameState>): number {
  const b = s.belt, f = b.fleet;
  if (!(f.fleetKg + f.pendingKg > 0)) return 0;
  const w = Math.floor(s.day / DAYS_PER_WEEK), n = BELT_IMPORT_WINDOW_WEEKS, used = b.vitamins.usedWeekKg;
  for (let k = 0; k < n; k++) {
    if (used[(((w - k) % n) + n) % n] > 0) {
      if (k === 0) return 0;
      const days = (s.day % DAYS_PER_WEEK) + 1 + (k - 1) * DAYS_PER_WEEK;
      return days < PHASE4_IMPORT_FREE_DAYS ? days : PHASE4_IMPORT_FREE_DAYS;
    }
  }
  return PHASE4_IMPORT_FREE_DAYS;
}

/** 每日（tick 槽 6c）。见文件头。 */
export function stepBelt(s: GameState): void {
  if (s.phase.current < 4) return;
  const b = s.belt, f = b.fleet;
  refreshTug(s);
  if (b.seeds.length > 0 || b.vitamins.inTransit.length > 0 || b.filmInTransit.length > 0) arrivals(s);
  // 送电少卖的 SPS 电（读数，不扣钱；W-14：sps.ts 从发电里扣掉锁定的送电）
  if (b.beamLockedW > 0) {
    const g = s.orbital.sps.metrics.generationW;
    if (g > 0) {
      const lost = spsSoldWFor(s, g) - spsSoldWFor(s, g > b.beamLockedW ? g - b.beamLockedW : 0);
      if (lost > 0) b.cum.beamUsd += (lost * SPS_PRICE_USD_PER_W_YEAR) / DAYS_PER_YEAR;
    }
  }
  if (cycleDueToday(s, f)) finishBeltCycle(s);
  updatePowerMetrics(s);
  if (f.cycle === null && f.fleetKg + f.pendingKg > 0) {
    const w = tryStartBeltCycle(s);
    if (w !== b.wait) {
      if (w !== 'none') logEvent(s, 'belt', `小行星带舰队停下：${WAIT_LABEL[w]}（${waitDetail(s, w)}）`, 'bad');
      else if (b.wait !== 'none') logEvent(s, 'belt', '小行星带舰队恢复复制', 'good');
      b.wait = w;
    }
    if (w !== 'none') b.stallDays++;
  } else if (b.wait !== 'none') b.wait = 'none';
  b.metrics.importFreeDays = importFreeDaysNow(s);
  maybeAskVitamins(s);
  // 明天是周首：把明天那一格清零（行动在步进之前执行，见文件头）
  const next = s.day + 1;
  if (next % DAYS_PER_WEEK === 0) b.vitamins.usedWeekKg[windowSlot(next)] = 0;
}

function waitDetail(s: Readonly<GameState>, w: BeltWait): string {
  const b = s.belt;
  if (w === 'vitamins') return `这一轮要 ${fmtKg(nextCycleVitaminsKg(s))}，库存 ${fmtKg(b.vitamins.stockKg)}；可以订配套，或把复制份额调低`;
  return '没有就地薄膜，也没有送电；可以从内侧送电';
}

// ============================================================================
// 地球配套的提醒（按公开后验）
// ============================================================================

/** 配套的下单建议：库存 + 在途，与未来（霍曼航程 + 一轮）要用的量（80% 上沿 / 中位）。只用公开量。 */
export interface VitaminPlan {
  haveKg: number;
  horizonDays: number;
  /** 未来 horizonDays 天要用的配套，kg：按一轮用时的 80% 下沿（用量的 80% 上沿）与中位。 */
  needHiKg: number;
  needMedianKg: number;
  /** 建议订多少（不够的部分，≥ 0），kg。 */
  orderHiKg: number;
  orderMedianKg: number;
}

/**
 * 按一轮的基准用时 baseDays 推算 horizon 天内开的各轮要用的配套（逐轮推：K 按复制份额长；产品按现在的 split 投进芯片厂，配套占比
 * 跟着芯片厂进度降，建成后为 0）。不分配内存；只用公开量。
 */
function vitaminNeedKg(s: Readonly<GameState>, baseDays: number, horizon: number): number {
  const b = s.belt, f = b.fleet;
  if (b.fab.done || !(f.share > 0)) return 0;
  let seedKg = 0;
  for (let i = 0; i < b.seeds.length; i++) seedKg += b.seeds[i].kg * (1 - BELT_SEED_FILM_SHARE);
  const k0 = f.fleetKg + f.pendingKg + seedKg;
  if (!(k0 > 0)) return 0;
  const d = (f.defectShare * f.fleetKg) / k0;
  const mult = nextKnownMult(s);
  const siteMul = f.siteFresh ? REPL_FIRST_CYCLE_MULT : 1;
  const grow = defectOutputMult(d) * f.share * REPL_YIELD; // 坏工厂也复制；产品只来自好工厂 (1 − d)
  // 芯片厂：有 microFab 标志、split 里有它的份额时，每轮的产品按份额投进去
  const fabShare = techUnlocked(s as GameState, 'microFab') ? b.split.fab : 0;
  let prog = b.fab.progressKg;
  // 下一次开轮在 t0：进行中的一轮按它锁定的已知修正估计还要多久（已走的天数是公开的），K 与芯片厂进度按它交付后的算
  let t0 = 0, k = k0;
  const c = f.cycle;
  if (c !== null) {
    const rest = baseDays * c.knownMult - (s.day - c.startDay);
    t0 = rest > 0 ? rest : 0;
    k = k0 + f.fleetKg * c.share * REPL_YIELD;
    prog += f.fleetKg * (1 - d) * (1 - c.share) * FILM_YIELD * fabShare;
  }
  // horizon 天内开的各轮：第一轮按下一轮的已知修正（新场址 ×REPL_FIRST_CYCLE_MULT），之后不再有场址倍数
  let need = 0, n = 0, t = t0, len = baseDays * mult;
  while (t < horizon && n < DEEPSPACE_SHIPMENTS_MAX) {
    const v = vitaminShareAt(s, prog);
    if (!(v > 0)) break;
    need += v * k * grow;
    prog += k * (1 - d) * (1 - f.share) * FILM_YIELD * fabShare;
    k *= 1 + grow;
    n++;
    t += len;
    len = (baseDays * mult) / siteMul;
  }
  return need;
}

export function vitaminPlan(s: Readonly<GameState>): VitaminPlan {
  const b = s.belt;
  let have = b.vitamins.stockKg;
  for (let i = 0; i < b.vitamins.inTransit.length; i++) have += b.vitamins.inTransit[i].kg;
  const post = currentPosterior(s);
  const horizon = BELT_HOHMANN_DAYS + post.medianDays * nextKnownMult(s);
  const hi = vitaminNeedKg(s, post.lo80Days, horizon), med = vitaminNeedKg(s, post.medianDays, horizon);
  return {
    haveKg: have, horizonDays: horizon, needHiKg: hi, needMedianKg: med,
    orderHiKg: hi > have ? Math.ceil(hi - have) : 0, orderMedianKg: med > have ? Math.ceil(med - have) : 0,
  };
}

function vitaminOrderPending(s: Readonly<GameState>): boolean {
  const ev = s.events;
  if (ev.pending !== null && ev.pending.kind === 'vitaminOrder') return true;
  for (let i = 0; i < ev.queue.length; i++) if (ev.queue[i].kind === 'vitaminOrder') return true;
  return false;
}

/** 库存 + 在途 < 未来（霍曼航程 + 一轮）的用量（80% 上沿）时开 'vitaminOrder'；最多每 BELT_VITAMIN_ASK_GAP_DAYS 天一次（一轮结束时可以提前）。 */
function maybeAskVitamins(s: GameState): void {
  const b = s.belt;
  if (b.fab.done || !(b.tugKgPerYear > 0) || s.day < b.vitaminAskDay || vitaminOrderPending(s)) return;
  const f = b.fleet;
  if (!(f.fleetKg + f.pendingKg > 0) && b.seeds.length === 0) return;
  const plan = vitaminPlan(s);
  if (plan.orderHiKg > 0) {
    openDecision(s, vitaminDraft(s, plan));
    b.vitaminAskDay = s.day + BELT_VITAMIN_ASK_GAP_DAYS;
  } else b.vitaminAskDay = s.day + DAYS_PER_WEEK;
}

// ============================================================================
// 决策草稿
// ============================================================================

function vitaminDraft(s: Readonly<GameState>, p: VitaminPlan): DecisionDraft {
  const f = s.belt.fleet;
  const cap = vitaminOrderCapKg(s);
  const hi = p.orderHiKg < cap ? p.orderHiKg : cap, med = p.orderMedianKg < cap ? p.orderMedianKg : cap;
  const capNote = (want: number): string => (want > cap ? `（建议 ${fmtKg(want)}，按拖船排期与现金的 ${Math.round(BELT_VITAMIN_ORDER_CASH_SHARE * 100)}% 封顶）` : '');
  const cost = (kg: number): string => formatUsdZh(kg * BELT_VITAMIN_USD_PER_KG);
  return {
    kind: 'vitaminOrder',
    title: '小行星带：地球配套要下单了',
    body: `配套（芯片、轴承、传感器这类小行星带造不了的东西）库存加在途共 ${fmtKg(p.haveKg)}。按现在的舰队（工厂 ${fmtKg(f.fleetKg + f.pendingKg)}、`
      + `复制份额 ${Math.round(f.share * 100)}%）和倍增时间的公开后验，未来 ${Math.round(p.horizonDays)} 天（霍曼航程 ${BELT_HOHMANN_DAYS} 天 + 一轮）`
      + `要用 ${fmtKg(p.needMedianKg)}（中位）到 ${fmtKg(p.needHiKg)}（80% 上沿）。配套 ${BELT_VITAMIN_USD_PER_KG} 美元/kg，`
      + '下少了舰队会停在“等配套”，再订要等一整段航程；下多了浪费钱和拖船运力。微型 Terafab 建成后就不再需要配套。',
    options: [
      { id: 'hi80', label: '按 80% 上沿下单（推荐）', detail: `订 ${fmtKg(hi)}${capNote(p.orderHiKg)}，约 ${cost(hi)}，走霍曼航线` },
      { id: 'median', label: '按中位下单', detail: p.orderMedianKg > 0 ? `订 ${fmtKg(med)}${capNote(p.orderMedianKg)}，约 ${cost(med)}，走霍曼航线` : '中位估计下库存够用，不订' },
      { id: 'skip', label: '这次不下', detail: '之后还会提醒；库存不够时舰队停下等配套' },
    ],
    defaultOptionId: 'hi80',
    ref: null,
  };
}

function defectDraft(s: Readonly<GameState>): DecisionDraft {
  const f = s.belt.fleet, d = f.defectShare;
  return {
    kind: 'defectRunaway',
    title: '小行星带：缺陷在扩散',
    body: `舰队里带缺陷的工厂已占 ${(d * 100).toFixed(1)}%（警戒线 ${Math.round(DEFECT_ALARM * 100)}%）。坏工厂照样复制，造出来的更坏；`
      + `超过 ${Math.round(DEFECT_RUNAWAY * 100)}% 后它们会开始抢原料，整支舰队的产出跟着掉。`,
    options: [
      { id: 'clear', label: '清除', detail: `拆掉带缺陷的工厂（约 ${fmtKg(f.fleetKg * d)}），缺陷归零；丢掉的质量要靠后面的轮次长回来` },
      { id: 'quarantine', label: '隔离复检', detail: `接下来 ${DEFECT_QUARANTINE_CYCLES} 轮强制全检（每轮慢 ${Math.round((VERIFY_CYCLE_MULT[MAX_VERIFY] - 1) * 100)}%），新工厂几乎不带缺陷，每轮结束还能修好约 ${Math.round((1 - DEFECT_QUARANTINE_MULT) * 100)}% 的坏工厂；不丢质量` },
      { id: 'ignore', label: '不管', detail: '照常复制；缺陷回到警戒线以下之前不再提醒' },
    ],
    defaultOptionId: 'quarantine',
    ref: null,
  };
}

function treatyDraft(): DecisionDraft {
  return {
    kind: 'spaceTreaty',
    title: '小行星采矿条约',
    body: '小行星带的第一轮复制完成后，各国提出一份小行星采矿条约：登记开采的天体、公开复制舰队的检验记录。签了，监管和公众更信任你；'
      + '不签，没有人能管你的舰队怎么造。',
    options: [
      { id: 'sign', label: '签约', detail: `信誉 +${BELT_TREATY_SIGN_CREDIBILITY}；此后小行星带舰队至少抽检（每轮慢 ${Math.round((VERIFY_CYCLE_MULT[BELT_TREATY_MIN_VERIFY] - 1) * 100)}%，缺陷少很多）` },
      { id: 'refuse', label: '拒签', detail: `信誉 ${BELT_TREATY_REFUSE_CREDIBILITY}；验证档自己定` },
    ],
    defaultOptionId: 'sign',
    ref: null,
  };
}

// ============================================================================
// 门槛读数（phases.ts 读）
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
// 公开视图（界面、默认策略只经它读；不含 endDay，不含世界线参数）
// ============================================================================

/** 一轮用时的后验预测（天）：中位与 80% 区间。 */
export interface BeltCycleForecast {
  knownMult: number;
  lo80Days: number;
  medianDays: number;
  hi80Days: number;
}

export interface BeltPublicView {
  /** 小行星带的操作开放了没有（阶段四起，或阶段三预研「自复制」后）；没开放时的原因。 */
  open: boolean;
  lockedReason: string | null;
  canLaunchSeeds: boolean;
  fleet: FleetPublicView;
  /** 舰队为什么停着、累计停摆天数。 */
  wait: BeltWait;
  waitText: string | null;
  stallDays: number;
  /** 一轮的基准用时（已知修正 = 1）的公开后验，天；观测轮数。 */
  posterior: { n: number; medianDays: number; lo80Days: number; hi80Days: number };
  /** 进行中这一轮的后验预测（按它锁定的已知修正）；没有为 null。 */
  current: BeltCycleForecast | null;
  /** 下一轮（按现在的设置）的已知修正、后验预测、要扣的配套、自主档、验证档（隔离复检期间是全检）。 */
  next: BeltCycleForecast & { vitaminsKg: number; autonomy: number; verify: VerifyLevel; powerFactor: number };
  seeds: { inTransitKg: number; batches: number; nextArriveDay: number | null; arrivedWaitingKg: number };
  tug: { kgPerYear: number; freeDay: number; backlogDays: number; backlogMaxDays: number };
  routes: Array<{ route: BeltRoute; label: string; transitDays: number; tugMult: number }>;
  prices: { seedUsdPerKg: number; vitaminUsdPerKg: number };
  vitamins: {
    stockKg: number; inTransitKg: number; nextArriveDay: number | null; batches: number;
    /** 每 kg 新工厂要的配套，kg/kg（起步值、成熟闭合度供对照）。 */
    share: number; shareStart: number; shareMature: number;
    /** 13 周窗口里动用的配套合计，kg。 */
    windowKg: number;
    plan: VitaminPlan;
  };
  power: {
    generationW: number; localW: number; innerW: number; needW: number; powerFactor: number; wPerKg: number;
    beamW: number; beamSendableW: number; beamLockedW: number; beamEfficiency: number; beamUnlocked: boolean; spsGenerationW: number;
    filmWPerKgBelt: number; filmWPerKgInner: number;
  };
  film: { localKg: number; innerKg: number; inTransitKg: number };
  fab: { unlocked: boolean; progressKg: number; targetKg: number; done: boolean; doneDay: number | null };
  chipsW: number;
  /** 每 kg 芯片（芯片厂建成后的产品）的计算功率，W/kg（M5 I5a：默认策略按它控制芯片的增速）。 */
  chipWPerKg: number;
  split: BeltSplit;
  mercurySeedsUnlocked: boolean;
  defect: { share: number; alarm: number; runaway: number; outputMult: number; alarmState: BeltDefectAlarm; quarantineLeft: number };
  treaty: BeltTreaty;
  threshold: { spacePowerW: number; spacePowerTargetW: number; fabDone: boolean; importFreeDays: number; importFreeTargetDays: number };
  cum: BeltLedger;
}

function forecastOf(s: Readonly<GameState>, knownMult: number): BeltCycleForecast {
  const iv = cyclePredictiveInterval(currentPosterior(s), knownMult);
  return { knownMult, lo80Days: iv.lo80Days, medianDays: iv.medianDays, hi80Days: iv.hi80Days };
}

export function beltPublicView(s: Readonly<GameState>): BeltPublicView {
  const b = s.belt, f = b.fleet, m = b.metrics;
  const open = beltOpen(s);
  const post = currentPosterior(s);
  let seedKg = 0, waitingKg = 0, seedNext: number | null = null;
  for (const x of b.seeds) {
    seedKg += x.kg;
    if (x.arriveDay <= s.day) waitingKg += x.kg;
    if (seedNext === null || x.arriveDay < seedNext) seedNext = x.arriveDay;
  }
  let vitKg = 0, vitNext: number | null = null;
  for (const x of b.vitamins.inTransit) {
    vitKg += x.kg;
    if (vitNext === null || x.arriveDay < vitNext) vitNext = x.arriveDay;
  }
  let filmKg = 0;
  for (const x of b.filmInTransit) filmKg += x.kg;
  let windowKg = 0;
  for (const x of b.vitamins.usedWeekKg) windowKg += x;
  const wB = filmWPerKgBelt(s), wI = filmWPerKgInner(s);
  const tug = tugFromProjects(s);
  return {
    open, lockedReason: open ? null : '要到阶段四（或在阶段三预研「自复制」之后）才能经营小行星带',
    canLaunchSeeds: beltSeedsAvailable(s),
    fleet: fleetPublicView(s, f),
    wait: b.wait, waitText: WAIT_LABEL[b.wait], stallDays: b.stallDays,
    posterior: { n: post.n, medianDays: post.medianDays, lo80Days: post.lo80Days, hi80Days: post.hi80Days },
    current: f.cycle === null ? null : forecastOf(s, f.cycle.knownMult),
    next: {
      ...forecastOf(s, nextKnownMult(s)), vitaminsKg: nextCycleVitaminsKg(s), autonomy: deepSpaceAutonomy(s), verify: effectiveVerify(b),
      powerFactor: m.powerFactor,
    },
    seeds: { inTransitKg: seedKg, batches: b.seeds.length, nextArriveDay: seedNext, arrivedWaitingKg: waitingKg },
    tug: {
      kgPerYear: tug, freeDay: b.tugFreeDay, backlogDays: b.tugFreeDay > s.day ? b.tugFreeDay - s.day : 0, backlogMaxDays: BELT_TUG_BACKLOG_MAX_DAYS,
    },
    routes: BELT_ROUTES.map((r) => ({ route: r, label: ROUTE_LABEL[r], transitDays: routeTransitDays(r), tugMult: routeTugMult(r) })),
    prices: { seedUsdPerKg: BELT_SEED_USD_PER_KG + E.replicationSeedVitaminShare.value * BELT_VITAMIN_USD_PER_KG, vitaminUsdPerKg: BELT_VITAMIN_USD_PER_KG },
    vitamins: {
      stockKg: b.vitamins.stockKg, inTransitKg: vitKg, nextArriveDay: vitNext, batches: b.vitamins.inTransit.length,
      share: vitaminShare(s), shareStart: E.replicationVitaminShare.value, shareMature: BELT_VITAMIN_SHARE_MATURE, windowKg, plan: vitaminPlan(s),
    },
    power: {
      generationW: m.generationW, localW: b.filmLocalKg * wB, innerW: b.filmInnerKg * wI, needW: m.needW, powerFactor: m.powerFactor,
      wPerKg: BELT_POWER_W_PER_KG, beamW: b.beamW, beamSendableW: beamSendableW(s, b.beamW), beamLockedW: b.beamLockedW,
      beamEfficiency: E.powerBeamEfficiencyAu.value, beamUnlocked: techUnlocked(s as GameState, 'powerBeaming'),
      spsGenerationW: s.orbital.sps.metrics.generationW, filmWPerKgBelt: wB, filmWPerKgInner: wI,
    },
    film: { localKg: b.filmLocalKg, innerKg: b.filmInnerKg, inTransitKg: filmKg },
    fab: {
      unlocked: techUnlocked(s as GameState, 'microFab'), progressKg: b.fab.progressKg, targetKg: BELT_FAB_KG, done: b.fab.done,
      doneDay: b.fab.done ? b.fab.doneDay : null,
    },
    chipsW: b.chipsW,
    chipWPerKg: chipWPerKg(s as GameState),
    split: { ...b.split },
    mercurySeedsUnlocked: beltMercurySeedsAvailable(s),
    defect: {
      share: f.defectShare, alarm: DEFECT_ALARM, runaway: DEFECT_RUNAWAY, outputMult: defectOutputMult(f.defectShare), alarmState: b.defectAlarm,
      quarantineLeft: b.quarantineLeft,
    },
    treaty: b.treaty,
    threshold: {
      spacePowerW: beltSpacePowerW(s), spacePowerTargetW: PHASE4_SPACE_POWER_W, fabDone: b.fab.done, importFreeDays: m.importFreeDays,
      importFreeTargetDays: PHASE4_IMPORT_FREE_DAYS,
    },
    cum: { ...b.cum },
  };
}

// ============================================================================
// 行动
// ============================================================================

const CLOSED = '要到阶段四（或在阶段三预研「自复制」之后）才能操作小行星带';

/** 小行星带的行动：launchBeltSeeds、orderVitamins、setFleetPlan（fleet = 'belt'）、setBeltSplit、setBeamPower。被拒不改状态。 */
export function handleBeltAction(s: GameState, a: BeltAction): ActionResult {
  switch (a.type) {
    case 'launchBeltSeeds': return ship(s, 'seeds', a.kg, a.route);
    case 'orderVitamins': return ship(s, 'vitamins', a.kg, a.route);
    case 'setFleetPlan': {
      if (a.fleet !== 'belt') return fail('invalid', '这里只管小行星带舰队');
      if (!beltOpen(s)) return fail('blocked', CLOSED);
      if (s.belt.treaty === 'signed' && a.verify < BELT_TREATY_MIN_VERIFY) return fail('blocked', '签了小行星采矿条约：舰队至少要抽检');
      s.belt.fleet.share = a.share;
      s.belt.fleet.verify = a.verify;
      return { ok: true };
    }
    case 'setBeltSplit': {
      if (!beltOpen(s)) return fail('blocked', CLOSED);
      const b = s.belt;
      if (a.mercurySeeds > 0 && !beltMercurySeedsAvailable(s)) return fail('blocked', '水星种子要等阶段五的「行星级采掘」预研之后才能分');
      if (a.chips > 0 && !b.fab.done) return fail('blocked', '造芯片要等微型 Terafab 网络建成');
      if (a.fab > 0 && !techUnlocked(s, 'microFab')) return fail('blocked', '要先研究「微型 Terafab 网络」才能分产品去建芯片厂');
      if (a.fab > 0 && b.fab.done) return fail('blocked', '微型 Terafab 网络已经建成，不用再分产品给它');
      const sum = a.fab + a.local + a.inner + a.chips + a.mercurySeeds;
      const sp = b.split;
      sp.fab = a.fab / sum; sp.local = a.local / sum; sp.inner = a.inner / sum; sp.chips = a.chips / sum; sp.mercurySeeds = a.mercurySeeds / sum;
      return { ok: true };
    }
    case 'setBeamPower': {
      if (!beltOpen(s)) return fail('blocked', CLOSED);
      if (a.w > 0 && !techUnlocked(s, 'powerBeaming')) return fail('blocked', '要先研究「太阳系骨干网」才能从内侧送电');
      s.belt.beamW = a.w;
      return { ok: true };
    }
  }
}

// ============================================================================
// 决策
// ============================================================================

/** 决策一次能订的配套上限，kg：霍曼航线的拖船排期之内，且不超过现金（'opex' 能花的）的 BELT_VITAMIN_ORDER_CASH_SHARE。 */
function vitaminOrderCapKg(s: Readonly<GameState>): number {
  const q = quoteShipment(s, 'vitamins', 0, 'hohmann');
  const afford = Math.floor((BELT_VITAMIN_ORDER_CASH_SHARE * spendable(s as GameState, 'spacex', 'opex')) / BELT_VITAMIN_USD_PER_KG);
  return q.maxKg < afford ? q.maxKg : afford > 0 ? afford : 0;
}

/** 订配套（决策用）：按建议量，超过上限（vitaminOrderCapKg）按上限订；一点都订不了只记日志。 */
function orderFromDecision(s: GameState, kg: number): void {
  if (!(kg > 0)) return;
  refreshTug(s);
  const cap = vitaminOrderCapKg(s);
  const x = kg < cap ? kg : cap;
  const r = x > 0 ? ship(s, 'vitamins', x, 'hohmann') : null;
  if (r === null || !r.ok) {
    const why = r !== null && !r.ok ? r.message : (quoteShipment(s, 'vitamins', kg, 'hohmann').blocked ?? '钱不够');
    logEvent(s, 'belt', `地球配套没订成：${why}`, 'bad');
  }
}

/** 'vitaminOrder'、'defectRunaway'、'spaceTreaty' 的处理。不认识的选项（地基桩的 'ok'）什么都不做。 */
export function resolveBeltDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  const b = s.belt;
  switch (d.kind) {
    case 'vitaminOrder': {
      if (optionId === 'hi80' || optionId === 'median') {
        const p = vitaminPlan(s);
        orderFromDecision(s, optionId === 'hi80' ? p.orderHiKg : p.orderMedianKg);
      }
      return { ok: true };
    }
    case 'defectRunaway': {
      if (optionId === 'clear') {
        const lost = clearDefects(s, b.fleet);
        b.defectAlarm = 'none';
        logEvent(s, 'belt', `清除了带缺陷的工厂 ${fmtKg(lost)}，小行星带舰队的缺陷份额归零`, 'info');
      } else if (optionId === 'quarantine') {
        b.quarantineLeft = DEFECT_QUARANTINE_CYCLES;
        b.defectAlarm = 'none';
        logEvent(s, 'belt', `小行星带舰队隔离复检：接下来 ${DEFECT_QUARANTINE_CYCLES} 轮强制全检，每轮结束修好约 ${Math.round((1 - DEFECT_QUARANTINE_MULT) * 100)}% 的坏工厂`, 'info');
      } else if (optionId === 'ignore') {
        b.defectAlarm = 'ignored';
        logEvent(s, 'belt', '没有处理小行星带舰队的缺陷', 'bad');
      }
      return { ok: true };
    }
    case 'spaceTreaty': {
      if (optionId === 'sign') {
        b.treaty = 'signed';
        adjustCredibility(s, BELT_TREATY_SIGN_CREDIBILITY, '签署小行星采矿条约');
        if (b.fleet.verify < BELT_TREATY_MIN_VERIFY) b.fleet.verify = BELT_TREATY_MIN_VERIFY as VerifyLevel;
        logEvent(s, 'belt', '签署了小行星采矿条约：小行星带舰队此后至少抽检', 'good');
      } else if (optionId === 'refuse') {
        b.treaty = 'refused';
        adjustCredibility(s, BELT_TREATY_REFUSE_CREDIBILITY, '拒签小行星采矿条约');
        logEvent(s, 'belt', '拒签了小行星采矿条约', 'bad');
      }
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}

// ============================================================================
// 不变量
// ============================================================================

/** 小行星带的不变量（上限与非负；一轮的账、窗口、配套与薄膜的账）。成立返回 null。 */
export function checkBeltInvariants(s: Readonly<GameState>): string | null {
  const b = s.belt;
  if (b.seeds.length > DEEPSPACE_SHIPMENTS_MAX) return `在途种子 ${b.seeds.length} 批，超过上限 ${DEEPSPACE_SHIPMENTS_MAX}`;
  if (b.vitamins.inTransit.length > DEEPSPACE_SHIPMENTS_MAX) return `在途配套 ${b.vitamins.inTransit.length} 批，超过上限`;
  if (b.filmInTransit.length > DEEPSPACE_SHIPMENTS_MAX) return `在途薄膜 ${b.filmInTransit.length} 批，超过上限`;
  if (b.vitamins.usedWeekKg.length !== BELT_IMPORT_WINDOW_WEEKS) return `配套动用窗口 ${b.vitamins.usedWeekKg.length} 格`;
  let windowKg = 0;
  for (const x of b.vitamins.usedWeekKg) {
    if (!(Number.isInteger(x) && x >= 0)) return `配套动用窗口里有 ${x}`;
    windowKg += x;
  }
  if (windowKg > b.cum.importLoggedKg) return `配套动用窗口合计 ${windowKg} kg，超过累计记账 ${b.cum.importLoggedKg} kg`;
  for (const x of b.seeds) if (!(x.kg >= 0 && x.arriveDay >= x.departDay)) return `在途种子 ${x.kg} kg，${x.departDay} → ${x.arriveDay}`;
  for (const x of b.vitamins.inTransit) if (!(x.kg >= 0 && Number.isFinite(x.arriveDay))) return `在途配套 ${x.kg} kg，到达日 ${x.arriveDay}`;
  for (const x of b.filmInTransit) if (!(x.kg >= 0 && Number.isFinite(x.arriveDay))) return `在途薄膜 ${x.kg} kg，到达日 ${x.arriveDay}`;
  const c = b.cum;
  const nn: Array<[string, number]> = [
    ['拖船运力', b.tugKgPerYear], ['配套库存', b.vitamins.stockKg], ['芯片厂进度', b.fab.progressKg], ['就地薄膜', b.filmLocalKg],
    ['内侧薄膜', b.filmInnerKg], ['小行星带芯片', b.chipsW], ['送电', b.beamW], ['锁定的送电', b.beamLockedW], ['小行星带发电', b.metrics.generationW],
    ['舰队用电', b.metrics.needW], ['不靠补给的天数', b.metrics.importFreeDays], ['拖船排期', b.tugFreeDay], ['停摆天数', b.stallDays],
    ['隔离复检轮数', b.quarantineLeft], ['配套提醒日', b.vitaminAskDay],
    ['累计种子', c.seedsKg], ['累计种子花费', c.seedsUsd], ['累计订配套', c.vitaminsOrderedKg], ['累计配套花费', c.vitaminsUsd],
    ['累计到库配套', c.vitaminsArrivedKg], ['累计扣掉的配套', c.vitaminsUsedKg], ['累计记进窗口的配套', c.importLoggedKg], ['累计薄膜', c.filmKg],
    ['累计送电费用', c.beamUsd],
  ];
  for (const [k, v] of nn) if (!(Number.isFinite(v) && v >= 0)) return `${k} = ${v}`;
  if (b.metrics.importFreeDays > PHASE4_IMPORT_FREE_DAYS) return `不靠补给的天数 ${b.metrics.importFreeDays} 超过 ${PHASE4_IMPORT_FREE_DAYS}`;
  const sp = b.split;
  const sum = sp.fab + sp.local + sp.inner + sp.chips + sp.mercurySeeds;
  if (!(Math.abs(sum - 1) <= 1e-9) || sp.fab < 0 || sp.local < 0 || sp.inner < 0 || sp.chips < 0 || sp.mercurySeeds < 0) return `产品去向的份额之和 = ${sum}`;
  if (sp.mercurySeeds > 0 && !beltMercurySeedsAvailable(s)) return '阶段五预研之前产品分给了水星种子';
  if (sp.chips > 0 && !b.fab.done) return '芯片厂没建成，产品分给了芯片';
  if (!(b.metrics.powerFactor > 0 && b.metrics.powerFactor <= 1)) return `送电系数 = ${b.metrics.powerFactor}`;
  // 一轮的账：锁定的送电只在一轮进行中存在；停摆时没有一轮在跑；配套在开始时扣（引擎记下的不超过累计扣掉的）
  const cyc = b.fleet.cycle;
  if (cyc === null && b.beamLockedW !== 0) return `没有一轮在跑，锁定的送电却是 ${b.beamLockedW} W`;
  if (b.wait !== 'none' && cyc !== null) return `舰队在跑，却记着停摆（${b.wait}）`;
  if (!(BELT_WAITS as readonly string[]).includes(b.wait)) return `停摆原因 ${b.wait}`;
  if (cyc !== null && cyc.vitaminsKg > c.vitaminsUsedKg * (1 + 1e-12) + 1e-6) return `这一轮扣的配套 ${cyc.vitaminsKg} kg 超过累计扣掉的 ${c.vitaminsUsedKg} kg`;
  // 配套的账：库存 = 到库 − 扣掉（扣到 0 以下时夹住，所以允许库存略大）
  const tol = 1e-9 * (c.vitaminsArrivedKg > 1 ? c.vitaminsArrivedKg : 1);
  if (b.vitamins.stockKg < c.vitaminsArrivedKg - c.vitaminsUsedKg - tol || b.vitamins.stockKg > c.vitaminsArrivedKg - c.vitaminsUsedKg + tol + 1e-6) {
    return `配套的账不平：库存 ${b.vitamins.stockKg}，到库 ${c.vitaminsArrivedKg} − 扣掉 ${c.vitaminsUsedKg}`;
  }
  // 薄膜的账：就地 + 内侧 + 途中 + 芯片厂进度 = 累计
  let inT = 0;
  for (const x of b.filmInTransit) inT += x.kg;
  const film = b.filmLocalKg + b.filmInnerKg + inT + b.fab.progressKg;
  if (Math.abs(film - c.filmKg) > 1e-9 * (c.filmKg > 1 ? c.filmKg : 1)) return `薄膜的账不平：${film} ≠ 累计 ${c.filmKg}`;
  // 芯片厂
  if (b.fab.done !== (b.fab.progressKg >= BELT_FAB_KG)) return `芯片厂进度 ${b.fab.progressKg} kg 与“建成”= ${b.fab.done} 不一致`;
  if (b.fab.done !== (b.fab.doneDay >= 0)) return `芯片厂建成日 ${b.fab.doneDay}`;
  if (b.chipsW > 0 && !b.fab.done) return '芯片厂没建成却有小行星带芯片';
  return null;
}
