// lunar.ts — （M4）月面工业：基地与供电、Boring 掩体与屏蔽、月壤产线（太阳翼 / 散热板 / 结构件）与自复制、质量投射器、
// 遥操作与 ROB、14 天月夜，以及阶段三门槛读的两个量（364 天质量窗口、太空功率）。M4 设计第 3.3、6、12 节；调度方 R-1、R-3、R-13。
//
// 【所有权】切片 state.lunar。只有本文件改写它（companies 读 base.built 和 lunarAutonomy 维护 boring.lunarTunnelMPerWeek）。
// 读：projects.completedToday 与 projects.list（月面项目完工）；launch.today.deliveredKg.lunarCargo（今天送到月面的地球物资，kg，
//     E 包已除以地月架次倍数）；orbital.massDay（M4-L：orbital 收盘记下的那一天地球送上轨道的质量与装配进卫星的月面质量，进窗口）；
//     optimus.stock.lunar（只读镜像到 optimusOnMoon）；companies.boring.lunarTunnelMPerWeek；orbital.design（公开的质量配比）、
//     orbital.depot.perKitKg（M4-K）与 orbital.depot.wantKg（M4-L）；events.announced（公开过的 ROB 里程碑；
//     不读 world.state.ms，见设计第 9 节）；科技效果 teleopProductivity（地月中继）、lunarProductivity（月面 Optimus 产出）。
// 写：只写 state.lunar。发件箱 today.toOrbitKg（今天投射上轨道的月面物料，kg），orbital 排在后面读（二波 K 包装配成 moon 来源批次）。
// 随机流：'lunar' 不用（本模块全是确定的）。
//
// 【行为】阶段一、二（< LUNAR_PHASE）什么都不做，切片停在初值。阶段三起每天（tick 顺序 6b）：
//  1. 清发件箱；镜像月面 Optimus；自主度 = ROB 已公开 ? 1 : min(1, 遥操作自主度 × techEffect('teleopProductivity'))，
//     遥操作自主度 = LUNAR_TELEOP_PRODUCTIVITY / (1 + LUNAR_LATENCY_PENALTY_PER_SECOND × LUNAR_ROUND_TRIP_S) ≈ 0.08。
//  2. 月面项目完工：基地（built、种子电源）、掩体（体积）、三条产线（kg/年）、电源（W）、储能（Wh）、投射器（一个项目一条记录）。
//     基地没建成时别的项目照样完工入账，但不运转。
//  3. 极地份额 polarShare = min(1, LUNAR_POLAR_POWER_CAP_W / 基地发电)：R-13 极地起步，超过面积上限的扩张落在非极地。
//  4. 地球物资进月面库存 cargo。
//  5. 基地建成后才运转：
//     a. 掘进：已掘出 shieldedM3 += 掘进机台数 × 月面掘进速度（m/周）/ 7 × 截面积，不超过订下的体积 volumeM3；
//        掘进机台数 = volumeM3 / LUNAR_TUNNEL_M3_PER_TBM。覆盖率 = min(1, shieldedM3 / (基地发电 × LUNAR_SHELTER_M3_PER_W))。
//     b. 可用率 = 自主度 × 月夜因子 × 剂量因子（设计 6.2）；剂量因子 = 1 − LUNAR_DOSE_LOSS × (1 − SHIELD_MAX × 覆盖率)。
//        月夜只看 s.day（朔望月的后一半）：月夜因子 = 极地份额 + 非极地份额 × [FLOOR + (1 − FLOOR) × min(1, 储能 / 需要的储能)]
//        × [覆盖率 + (1 − 覆盖率) × NO_SHELTER]，需要的储能 = 非极地份额 × 基地发电 × 月夜小时数；白天、或极地份额为 1 时恒为 1。
//     c. 电：投射器先用，投射器电力系数 = min(1, 基地发电 / 投射器总耗电)；产线用剩下的，产线电力系数 = min(1, 剩电 / 产线满负荷耗电)。
//     d. 生产：每类当天产出 = 产能（kg/年）× 可用率 × 产线电力系数 / 364，进月面库存 stockKg，记 cum.builtKg。
//     e. 自复制（R-3）：三条产线按同一倍数长，倍数 = min(2^(可用率 × 产线电力系数 / LUNAR_DOUBLING_DAYS), 封顶 / 产能)，只长不缩；
//        封顶 = min(月面 Optimus × LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS × lunarProductivity, 剩电 / 每 kg/年 的耗电,
//        产能 + 物资库存 / LUNAR_VITAMIN_KG_PER_KG_YEAR)；多出来的产能按 LUNAR_VITAMIN_KG_PER_KG_YEAR 扣物资。
//        满可用率时 420 天翻一倍，任何情况下都不会更快（物理下界 364 天，见 balance）。M4 修复 G8：倍增天数 = lunarDoublingDays(s)
//        = LUNAR_DOUBLING_DAYS × 月面倍增迭代的倍数，向 364 天收敛、不越过；单日增长上限跟着用 lunarPlantDailyGrowthMax(s)。
//     f. 投射：当天能投 = Σ 额定吞吐 / 364 × 投射器电力系数 × 月夜因子（设计 6.3）；按轨道物料仓的读数 orbital.depot.wantKg
//        （M4-L：当天要的三类物料 = 卫星产线一天的计算套件 + SPS 年建造量一天的 SPS 套件，阶段三 orbital 每天收盘写）的比例分；
//        它为 0 时按 orbital.depot.perKitKg（M4-K：一颗计算套件要的三类物料）；还没有这个读数时按在轨卫星设计的质量配比（orbital.design：
//        太阳翼 (1 − 平台) × panelShare、散热板 (1 − 平台) × radiatorShare、结构件 = 平台份额）。都在三类库存之间注水分配；
//        LUNAR_DRIVER_LOSS_SHARE 进 cum.lostKg，其余进发件箱 today.toOrbitKg、记 cum.launchedKg。
//     g. 压力（kg/年）：demand = 当天产出折年，supply = 投射器的实际吞吐折年。
//  6. 质量窗口（设计 6.6；M4-L 按调度方 R-17 改口径）：364 格定长环形缓冲，第 d % 364 格写第 d 天的两侧质量（取整 kg，所以增量维护的
//     两个和逐位精确）：地球一侧 = 那天从地球送上轨道的质量（整星、计算套件、SPS 套件），月球一侧 = 那天装配进卫星（计算卫星与 SPS）的
//     月面质量——只投射上轨道、没装配进卫星的物料不算。两侧同一天口径：装配在 orbital（tick 第 7 步），窗口在这里（第 6b 步），所以
//     今天写的是 orbital 昨天收盘记下的 orbital.massDay（d = 昨天）；进阶段三第一天还没有记录，跳过。每绕一圈按格子重算一次两个和。
//     窗口在第一次进入阶段三那天建好，之前的地球质量不计入。
//
// 【不变量】checkLunarInvariants：各量有限、非负；月球质量链 cum.builtKg = launchedKg + 月面库存 + lostKg；物资账
// cargo.cumInKg = stockKg + cumUsedKg；窗口定长（0 或 364 格）、格子里的日子对得上（M4-L：晚一天写，所以最旧的一格可以早到今天 − 365）、
// 两个和等于逐格相加；产线单日增长
// ≤ (昨天 + 今天完工的) × 2^(1 / LUNAR_DOUBLING_DAYS) 且不缩；阶段三之前切片停在初值。
//
// 热路径不分配内存（完工日志除外，每个项目一次）；窗口是定长数组，投射器记录随项目数增长（每个 massDriver 项目一条）。

import {
  DAYS_PER_WEEK, DAYS_PER_YEAR, LUNAR_BASE_SEED_POWER_W, LUNAR_DOSE_LOSS, LUNAR_DOUBLING_DAYS, LUNAR_DRIVER_LOSS_SHARE,
  LUNAR_LATENCY_PENALTY_PER_SECOND, LUNAR_NIGHT_FLOOR, LUNAR_NIGHT_NO_SHELTER_FACTOR, LUNAR_PHASE, LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS,
  LUNAR_PLANT_W_PER_KG_PER_YEAR, LUNAR_POLAR_POWER_CAP_W, LUNAR_SHELTER_M3_PER_W, LUNAR_SHELTER_SHIELD_MAX, LUNAR_TELEOP_PRODUCTIVITY,
  LUNAR_TUNNEL_CROSS_SECTION_M2, LUNAR_TUNNEL_M3_PER_TBM, LUNAR_VITAMIN_KG_PER_KG_YEAR, LUNAR_WINDOW_DAYS, SAT_BUS_MASS_SHARE,
} from '../data/balance';
import { START } from '../data/start2027';
import { LUNAR_ROUND_TRIP_S, LUNAR_SYNODIC_PERIOD_DAYS } from './physics';
import { makePressure, type Pressure } from './ids';
import { logEvent } from './events';
import { techEffect } from './tech';
import type { Project } from './projects';
import type { GameState, InitContext } from './state';

/** 一条质量投射器记录：一个 massDriver 项目一条，规模 = 台数。 */
export interface MassDriver {
  /** 建它的项目 id。 */
  id: string;
  /** 额定吞吐，kg/年（START.engineering.massDriverThroughput × 台数）。 */
  throughputKgPerYear: number;
  /** 额定用电，W（START.engineering.massDriverPower × 台数）。 */
  powerW: number;
  onlineDay: number;
}

/** 月面物料的三类（产线、库存、发件箱都按这三类、都按 kg 计；比功率等换算归轨道侧）。 */
export interface LunarKg {
  panel: number;
  radiator: number;
  structure: number;
}

export interface LunarState {
  /** 基地：是否建成、上线日（未建为 -1）、发电功率 W、储能 Wh（过月夜用）、极地站址的份额（0–1，R-13）。 */
  base: { built: boolean; onlineDay: number; powerW: number; storageWh: number; polarShare: number };
  /** Boring 掩体，m³：volumeM3 = 完工的掩体项目订下的体积，shieldedM3 = 已经掘出来、能用的部分（≤ volumeM3）。 */
  shelter: { volumeM3: number; shieldedM3: number };
  /** 月壤产线的年产能，kg/年（太阳翼、散热板、结构件）。会自复制。 */
  plants: { panelKgPerYear: number; radiatorKgPerYear: number; structureKgPerYear: number };
  /** 月面库存：造好、还没投射的物料，kg。 */
  stockKg: LunarKg;
  drivers: MassDriver[];
  /** 地球送来的物资（芯片、电子件），kg：库存、累计到货、累计被自复制用掉。cumInKg = stockKg + cumUsedKg。 */
  cargo: { stockKg: number; cumInKg: number; cumUsedKg: number };
  /** 月面上的 Optimus，台（optimus.stock.lunar 的只读镜像）。 */
  optimusOnMoon: number;
  /** 自主度，0–1（遥操作起步约 0.08，ROB 公开后为 1）。 */
  autonomy: number;
  /**
   * 当天：发件箱 toOrbitKg（今天投射上轨道的月面物料，kg）；producedKg（今天造出的物料，kg）；
   * plantsStartKgPerYear / plantsAddedKgPerYear（今天开始时的产线产能、今天完工加进来的产能，kg/年；不变量查单日增长用）。
   */
  today: { toOrbitKg: LunarKg; producedKg: number; plantsStartKgPerYear: number; plantsAddedKgPerYear: number };
  /** 累计：月面造出、投射上轨道（进发件箱的部分）、投射损失的质量，kg（质量守恒用）。 */
  cum: { builtKg: number; launchedKg: number; lostKg: number };
  /**
   * 364 天滚动窗口（定长环形缓冲，阶段三第一天建好，之前为空）：第 i 格是最近一个 day % 364 = i 的日子（day 为 -1 = 还没写过）
   * 当天新增的在轨质量，按来源记，整数 kg（M4-L：地球一侧 = 从地球送上轨道的，月球一侧 = 装配进卫星的月面物料；晚一天写，见文件头第 6 条）。
   * earthSumKg / moonSumKg 是窗口内的和，随窗口增减维护。
   */
  window: { day: number[]; earthKg: number[]; moonKg: number[]; earthSumKg: number; moonSumKg: number };
  /** 物料压力（kg/年）：demand = 月面当天的产出折年；supply = 投射器的实际吞吐（电力与月夜之后）折年。 */
  pressure: Pressure;
}

/** 新开局的初值：全零（极地起步：polarShare = 1；不读世界线参数，不抽随机数）。 */
export function initLunar(_ctx: InitContext): LunarState {
  return {
    base: { built: false, onlineDay: -1, powerW: 0, storageWh: 0, polarShare: 1 },
    shelter: { volumeM3: 0, shieldedM3: 0 },
    plants: { panelKgPerYear: 0, radiatorKgPerYear: 0, structureKgPerYear: 0 },
    stockKg: { panel: 0, radiator: 0, structure: 0 },
    drivers: [],
    cargo: { stockKg: 0, cumInKg: 0, cumUsedKg: 0 },
    optimusOnMoon: 0,
    autonomy: 0,
    today: { toOrbitKg: { panel: 0, radiator: 0, structure: 0 }, producedKg: 0, plantsStartKgPerYear: 0, plantsAddedKgPerYear: 0 },
    cum: { builtKg: 0, launchedKg: 0, lostKg: 0 },
    window: { day: [], earthKg: [], moonKg: [], earthSumKg: 0, moonSumKg: 0 },
    pressure: makePressure(),
  };
}

// ============================================================================
// 常量（由 balance 与 physics 推出）
// ============================================================================

/** 公开过的 ROB 里程碑在 events.announced 里的键（events.checkWorldMilestones 写）。 */
const ROB_KEY = 'ms:ROB';
/** 一天的小时数（单位换算：储能 Wh = 功率 W × 小时）。 */
const HOURS_PER_DAY = 24;
/** 朔望月里月夜开始的位置：昼夜各半（赤道一带的站址）。 */
const NIGHT_START_PHASE = 0.5;
/** 一个月夜的小时数（约 354 h）。 */
const NIGHT_HOURS = LUNAR_SYNODIC_PERIOD_DAYS * (1 - NIGHT_START_PHASE) * HOURS_PER_DAY;
/** 遥操作自主度（ROB 公开之前、科技倍数为 1 时）≈ 0.08。 */
export const LUNAR_TELEOP_AUTONOMY = LUNAR_TELEOP_PRODUCTIVITY / (1 + LUNAR_LATENCY_PENALTY_PER_SECOND * LUNAR_ROUND_TRIP_S);
/** 产线单日增长的上限倍数 = 满可用率时自复制的日倍数 2^(1 / LUNAR_DOUBLING_DAYS)（没有月面倍增迭代时；有了用 lunarPlantDailyGrowthMax）。 */
export const LUNAR_PLANT_DAILY_GROWTH_MAX = 2 ** (1 / LUNAR_DOUBLING_DAYS);

/**
 * 满可用率时自复制的倍增天数（M4 修复 G8）：LUNAR_DOUBLING_DAYS × 月面倍增迭代给的倍数（techEffect 'lunarDoubling'，向一年的物理下限收敛，
 * 永远不低于它；没研究时为 1，逐位等于 LUNAR_DOUBLING_DAYS）。
 */
export function lunarDoublingDays(s: GameState): number {
  return LUNAR_DOUBLING_DAYS * techEffect(s, 'lunarDoubling');
}

/** 今天产线单日增长的上限倍数 2^(1 / lunarDoublingDays)（月面的不变量检查与 invariants 的 I-6 用；月面倍增迭代只会让它变大）。 */
export function lunarPlantDailyGrowthMax(s: GameState): number {
  const d = lunarDoublingDays(s);
  return d === LUNAR_DOUBLING_DAYS ? LUNAR_PLANT_DAILY_GROWTH_MAX : 2 ** (1 / d);
}
/** 不变量的相对容差（与 invariants.ts 相同）。 */
const REL_TOL = 1e-9;

// ============================================================================
// 纯查询（selectors、companies、测试共用；不分配内存）
// ============================================================================

/** 世界的 ROB 里程碑公开了没有：只看 events.announced（设计第 9 节的信息边界：不读 world.state.ms）。 */
export function robMilestonePublic(s: GameState): boolean {
  return s.events.announced.includes(ROB_KEY);
}

/** 月面自主度（设计 6.4）：ROB 公开、机器人落地之后为 1；之前是遥操作，乘地月中继的科技倍数 teleopProductivity，不超过 1。
 *  M4-I（设计 10.1 末行，ROB「提前布局」）：events 开 ROB 决策时记 'robPending'，之后要等 'robEarly'（花钱提前布局，当时就到）
 *  或 'robAdopted'（公开满 ROB_EARLY_LEAD_DAYS 天）。只有 'ms:ROB' 没有 'robPending'（开局前就已公开，或这条规则之前的存档）
 *  按已经落地算。都只读 events.announced。 */
export function lunarAutonomy(s: GameState): number {
  const a = s.events.announced;
  if (robMilestonePublic(s) && (!a.includes('robPending') || a.includes('robEarly') || a.includes('robAdopted'))) return 1;
  return Math.min(1, LUNAR_TELEOP_AUTONOMY * techEffect(s, 'teleopProductivity'));
}

/** 月相 0–1：这一天在朔望月里走到哪儿（0–0.5 赤道白天，0.5–1 月夜）。只看游戏日，确定性。 */
export function lunarDayPhase(day: number): number {
  return (day % LUNAR_SYNODIC_PERIOD_DAYS) / LUNAR_SYNODIC_PERIOD_DAYS;
}

/** 这一天赤道一带是不是月夜（约 14.77 天一段）。 */
export function inLunarNight(day: number): boolean {
  return lunarDayPhase(day) >= NIGHT_START_PHASE;
}

function plantsTotalOf(L: LunarState): number {
  const p = L.plants;
  return p.panelKgPerYear + p.radiatorKgPerYear + p.structureKgPerYear;
}

function driverPowerOf(L: LunarState): number {
  const d = L.drivers;
  let w = 0;
  for (let i = 0; i < d.length; i++) w += d[i].powerW;
  return w;
}

function driverRatedOf(L: LunarState): number {
  const d = L.drivers;
  let kg = 0;
  for (let i = 0; i < d.length; i++) kg += d[i].throughputKgPerYear;
  return kg;
}

function coverageOf(L: LunarState): number {
  const need = L.base.powerW * LUNAR_SHELTER_M3_PER_W;
  return need > 0 ? Math.min(1, L.shelter.shieldedM3 / need) : 0;
}

function doseFactorOf(coverage: number): number {
  return 1 - LUNAR_DOSE_LOSS * (1 - LUNAR_SHELTER_SHIELD_MAX * coverage);
}

function nightNeedWhOf(L: LunarState): number {
  const b = L.base;
  return (1 - b.polarShare) * b.powerW * NIGHT_HOURS;
}

function nightFactorOf(day: number, L: LunarState, coverage: number): number {
  const b = L.base;
  if (b.polarShare >= 1 || !inLunarNight(day)) return 1;
  const need = nightNeedWhOf(L);
  const stored = need > 0 ? Math.min(1, b.storageWh / need) : 1;
  const nonPolar = (LUNAR_NIGHT_FLOOR + (1 - LUNAR_NIGHT_FLOOR) * stored) * (coverage + (1 - coverage) * LUNAR_NIGHT_NO_SHELTER_FACTOR);
  return b.polarShare + (1 - b.polarShare) * nonPolar;
}

function powerFactor(availW: number, needW: number): number {
  return needW > 0 ? Math.min(1, availW / needW) : 1;
}

function plantCapOf(s: GameState, plantAvailW: number): number {
  const L = s.lunar;
  const byOptimus = L.optimusOnMoon * LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS * techEffect(s, 'lunarProductivity');
  const byPower = plantAvailW / LUNAR_PLANT_W_PER_KG_PER_YEAR;
  const byCargo = plantsTotalOf(L) + L.cargo.stockKg / LUNAR_VITAMIN_KG_PER_KG_YEAR;
  return Math.min(byOptimus, byPower, byCargo);
}

/** 三条产线的产能合计，kg/年。 */
export function lunarPlantsKgPerYear(s: GameState): number {
  return plantsTotalOf(s.lunar);
}

/** 月面库存合计，kg。 */
export function lunarStockKg(s: GameState): number {
  const st = s.lunar.stockKg;
  return st.panel + st.radiator + st.structure;
}

/** 投射器的额定总耗电，W。 */
export function lunarDriverPowerW(s: GameState): number {
  return driverPowerOf(s.lunar);
}

/** 投射器的额定总吞吐，kg/年。 */
export function lunarDriverRatedKgPerYear(s: GameState): number {
  return driverRatedOf(s.lunar);
}

/** 掘进机台数（可以是小数）= 订下的掩体体积 / LUNAR_TUNNEL_M3_PER_TBM。 */
export function lunarTunnelMachines(s: GameState): number {
  return s.lunar.shelter.volumeM3 / LUNAR_TUNNEL_M3_PER_TBM;
}

/** 掩体需要的体积，m³ = 基地发电 × LUNAR_SHELTER_M3_PER_W。 */
export function lunarShelterNeedM3(s: GameState): number {
  return s.lunar.base.powerW * LUNAR_SHELTER_M3_PER_W;
}

/** 掩体覆盖率 0–1 = min(1, 已掘出 / 需要)；基地没有发电时为 0。 */
export function lunarShelterCoverage(s: GameState): number {
  return coverageOf(s.lunar);
}

/** 剂量因子（可用率的乘数）= 1 − LUNAR_DOSE_LOSS × (1 − SHIELD_MAX × 覆盖率)：无掩体 0.7，全覆盖 0.97。 */
export function lunarDoseFactor(s: GameState): number {
  return doseFactorOf(coverageOf(s.lunar));
}

/** 过一个月夜需要的储能，Wh = 非极地份额 × 基地发电 × 月夜小时数（极地份额为 1 时为 0）。 */
export function lunarNightNeedWh(s: GameState): number {
  return nightNeedWhOf(s.lunar);
}

/** 月夜因子 0–1（乘进可用率与投射器吞吐）：白天、或极地份额为 1 时为 1。只看 s.day 与切片，确定性。 */
export function lunarNightFactor(s: GameState): number {
  return nightFactorOf(s.day, s.lunar, coverageOf(s.lunar));
}

/** 月面可用率 = 自主度 × 月夜因子 × 剂量因子（设计 6.2）。基地没建成时为 0。 */
export function lunarAvailability(s: GameState): number {
  return lunarAvailabilityAt(s, s.lunar.autonomy);
}

/** 同一条式子，自主度由调用方给（只读）：界面用实时的 lunarAutonomy(s)，与切片里每天开头才更新的 autonomy 可能差一天（M4-H2 合并时抽出，调度方）。 */
export function lunarAvailabilityAt(s: GameState, autonomy: number): number {
  const L = s.lunar;
  if (!L.base.built) return 0;
  const cov = coverageOf(L);
  return autonomy * nightFactorOf(s.day, L, cov) * doseFactorOf(cov);
}

/** 投射器电力系数 = min(1, 基地发电 / 投射器总耗电)。 */
export function lunarDriverPowerFactor(s: GameState): number {
  return powerFactor(s.lunar.base.powerW, driverPowerOf(s.lunar));
}

/** 产线电力系数 = min(1, 投射器用剩的电 / 产线满负荷耗电)。 */
export function lunarPlantPowerFactor(s: GameState): number {
  const L = s.lunar;
  return powerFactor(Math.max(0, L.base.powerW - driverPowerOf(L)), plantsTotalOf(L) * LUNAR_PLANT_W_PER_KG_PER_YEAR);
}

/** 投射器的实际吞吐，kg/年 = Σ 额定 × 投射器电力系数 × 月夜因子（设计 6.3）。基地没建成时为 0。 */
export function lunarDriverThroughputKgPerYear(s: GameState): number {
  const L = s.lunar;
  if (!L.base.built) return 0;
  return driverRatedOf(L) * powerFactor(L.base.powerW, driverPowerOf(L)) * nightFactorOf(s.day, L, coverageOf(L));
}

/** 自复制的封顶，kg/年 = min(Optimus 撑得起的, 剩电撑得起的, 现有产能 + 物资库存撑得起的)。 */
export function lunarPlantCapKgPerYear(s: GameState): number {
  const L = s.lunar;
  return plantCapOf(s, Math.max(0, L.base.powerW - driverPowerOf(L)));
}

// ============================================================================
// 每日步进（tick 顺序 6b）
// ============================================================================

/** 每日月面。阶段三之前什么都不做（切片停在初值）。 */
export function stepLunar(s: GameState): void {
  if (s.phase.current < LUNAR_PHASE) return;
  const L = s.lunar;
  ensureWindow(L);
  const t = L.today, to = t.toOrbitKg;
  to.panel = 0; to.radiator = 0; to.structure = 0;
  t.producedKg = 0;
  t.plantsStartKgPerYear = plantsTotalOf(L);
  t.plantsAddedKgPerYear = 0;
  L.optimusOnMoon = s.optimus.stock.lunar;
  L.autonomy = lunarAutonomy(s);
  applyCompletions(s);
  const b = L.base;
  b.polarShare = b.powerW > LUNAR_POLAR_POWER_CAP_W ? LUNAR_POLAR_POWER_CAP_W / b.powerW : 1;
  const cargoIn = s.launch.today.deliveredKg.lunarCargo;
  if (cargoIn > 0) { L.cargo.stockKg += cargoIn; L.cargo.cumInKg += cargoIn; }
  if (b.built) operate(s);
  else { L.pressure.demand = 0; L.pressure.supply = 0; }
  updateWindow(s);
}

function projectById(s: GameState, id: string): Project | null {
  const list = s.projects.list;
  for (let i = list.length - 1; i >= 0; i--) if (list[i].id === id) return list[i];
  return null;
}

/** 读当天完工的月面项目（projects.completedToday），兑现效果。 */
function applyCompletions(s: GameState): void {
  const ids = s.projects.completedToday;
  if (ids.length === 0) return;
  const L = s.lunar, b = L.base, p = L.plants;
  for (let k = 0; k < ids.length; k++) {
    const pj = projectById(s, ids[k]);
    if (pj === null) continue;
    const size = pj.size;
    const idle = b.built ? '' : '（月面基地建成后才运转）';
    switch (pj.template) {
      case 'lunarBase':
        if (b.built) break;
        b.built = true;
        b.onlineDay = s.day;
        b.powerW += LUNAR_BASE_SEED_POWER_W;
        logEvent(s, 'lunar', `月面基地建成：自带电源 ${fmtPowerW(LUNAR_BASE_SEED_POWER_W)}，Optimus 可以开始上月面`, 'good');
        break;
      case 'lunarShelterTunnel':
        L.shelter.volumeM3 += size;
        logEvent(s, 'lunar', `月面掩体开挖：新增 ${fmtM3(size)}，掩体合计 ${fmtM3(L.shelter.volumeM3)}，已掘出 ${fmtM3(L.shelter.shieldedM3)}${idle}`, 'good');
        break;
      case 'regolithSolarPlant':
      case 'regolithRadiatorPlant':
      case 'regolithStructurePlant':
        if (pj.template === 'regolithSolarPlant') p.panelKgPerYear += size;
        else if (pj.template === 'regolithRadiatorPlant') p.radiatorKgPerYear += size;
        else p.structureKgPerYear += size;
        L.today.plantsAddedKgPerYear += size;
        logEvent(s, 'lunar', `「${pj.label}」投产，月壤产线合计 ${fmtKgPerYear(plantsTotalOf(L))}${idle}`, 'good');
        break;
      case 'lunarSolarField':
        b.powerW += size;
        logEvent(s, 'lunar', `月面电源并网：新增 ${fmtPowerW(size)}，合计 ${fmtPowerW(b.powerW)}${idle}`, 'good');
        break;
      case 'lunarStorage':
        b.storageWh += size;
        logEvent(s, 'lunar', `月面储能投用：新增 ${fmtWh(size)}，合计 ${fmtWh(b.storageWh)}${idle}`, 'good');
        break;
      case 'massDriver': {
        const E = START.engineering;
        L.drivers.push({ id: pj.id, throughputKgPerYear: size * E.massDriverThroughput.value, powerW: size * E.massDriverPower.value, onlineDay: s.day });
        logEvent(s, 'lunar', `质量投射器上线 ${+size.toFixed(1)} 台：额定 ${fmtKgPerYear(size * E.massDriverThroughput.value)}，耗电 ${fmtPowerW(size * E.massDriverPower.value)}${idle}`, 'good');
        break;
      }
      default: break;
    }
  }
}

/** 注水分配的结果（模块级对象，热路径不分配）。 */
const FILL: LunarKg = { panel: 0, radiator: 0, structure: 0 };

/**
 * 把总量 total 按权重 w 分到三类，每类不超过库存 a（加权注水：找水位 λ 使 Σ min(a_k, λ·w_k) = min(total, Σ a_k)）。
 * 权重为 0 的类不分。结果写进 FILL。每一轮至少有一类到顶，最多三轮到顶加一轮收尾。
 */
function waterFill(total: number, aP: number, aR: number, aS: number, wP: number, wR: number, wS: number): void {
  let xP = 0, xR = 0, xS = 0;
  let oP = wP > 0 && aP > 0, oR = wR > 0 && aR > 0, oS = wS > 0 && aS > 0;
  let rem = Math.min(total, (oP ? aP : 0) + (oR ? aR : 0) + (oS ? aS : 0));
  for (let it = 0; it < 4 && rem > 0; it++) {
    const wSum = (oP ? wP : 0) + (oR ? wR : 0) + (oS ? wS : 0);
    if (wSum <= 0) break;
    const lam = rem / wSum;
    let capped = false;
    if (oP && aP <= lam * wP) { xP = aP; rem -= aP; oP = false; capped = true; }
    if (oR && aR <= lam * wR) { xR = aR; rem -= aR; oR = false; capped = true; }
    if (oS && aS <= lam * wS) { xS = aS; rem -= aS; oS = false; capped = true; }
    if (!capped) {
      if (oP) xP = lam * wP;
      if (oR) xR = lam * wR;
      if (oS) xS = lam * wS;
      rem = 0;
    }
  }
  FILL.panel = xP; FILL.radiator = xR; FILL.structure = xS;
}

/** 基地建成后的一天：掘进、生产、自复制、投射、压力。 */
function operate(s: GameState): void {
  const L = s.lunar, b = L.base, sh = L.shelter, p = L.plants, st = L.stockKg;
  // a. 掘进（掘进机台数 = 体积 / LUNAR_TUNNEL_M3_PER_TBM；速度由 companies 按自主度维护）
  if (sh.shieldedM3 < sh.volumeM3) {
    const dig = (sh.volumeM3 / LUNAR_TUNNEL_M3_PER_TBM) * (s.companies.boring.lunarTunnelMPerWeek / DAYS_PER_WEEK) * LUNAR_TUNNEL_CROSS_SECTION_M2;
    sh.shieldedM3 = Math.min(sh.volumeM3, sh.shieldedM3 + dig);
  }
  // b. 可用率
  const cov = coverageOf(L);
  const night = nightFactorOf(s.day, L, cov);
  const avail = L.autonomy * night * doseFactorOf(cov);
  // c. 电：投射器先用，产线用剩下的
  const driverW = driverPowerOf(L);
  const driverPF = powerFactor(b.powerW, driverW);
  const plantAvailW = Math.max(0, b.powerW - driverW);
  const total = plantsTotalOf(L);
  const rate = avail * powerFactor(plantAvailW, total * LUNAR_PLANT_W_PER_KG_PER_YEAR); // 实际产出 / 额定产能
  if (total > 0 && rate > 0) {
    // d. 生产
    const k = rate / DAYS_PER_YEAR;
    const mp = p.panelKgPerYear * k, mr = p.radiatorKgPerYear * k, ms = p.structureKgPerYear * k;
    st.panel += mp; st.radiator += mr; st.structure += ms;
    const made = mp + mr + ms;
    L.today.producedKg = made;
    L.cum.builtKg += made;
    // e. 自复制：倍增不快于 LUNAR_DOUBLING_DAYS，受 Optimus、电、物资封顶
    const cap = plantCapOf(s, plantAvailW);
    if (cap > total) {
      const grown = Math.min(total * Math.pow(2, rate / lunarDoublingDays(s)), cap);
      const f = grown / total;
      p.panelKgPerYear *= f; p.radiatorKgPerYear *= f; p.structureKgPerYear *= f;
      const used = Math.min(L.cargo.stockKg, (grown - total) * LUNAR_VITAMIN_KG_PER_KG_YEAR);
      L.cargo.stockKg -= used;
      L.cargo.cumUsedKg += used;
    }
  }
  // f. 投射：按轨道物料仓给的“当天要的物料”（M4-L：orbital.depot.wantKg，计算套件 + SPS 套件）注水分配；它为 0 时按“每颗计算套件要的
  //    物料”（M4-K：orbital.depot.perKitKg）；还没有这个读数时按在轨卫星设计的质量配比
  const throwKgPerYear = driverRatedOf(L) * driverPF * night;
  if (throwKgPerYear > 0 && st.panel + st.radiator + st.structure > 0) {
    const wk = s.orbital.depot.wantKg, kk = s.orbital.depot.perKitKg;
    if (wk.panel + wk.radiator + wk.structure > 0) waterFill(throwKgPerYear / DAYS_PER_YEAR, st.panel, st.radiator, st.structure, wk.panel, wk.radiator, wk.structure);
    else if (kk.panel + kk.radiator + kk.structure > 0) waterFill(throwKgPerYear / DAYS_PER_YEAR, st.panel, st.radiator, st.structure, kk.panel, kk.radiator, kk.structure);
    else {
      const d = s.orbital.design, bus = SAT_BUS_MASS_SHARE;
      waterFill(throwKgPerYear / DAYS_PER_YEAR, st.panel, st.radiator, st.structure, (1 - bus) * d.panelShare, (1 - bus) * d.radiatorShare, bus);
    }
    const xp = FILL.panel, xr = FILL.radiator, xs = FILL.structure;
    st.panel -= xp; st.radiator -= xr; st.structure -= xs;
    const keep = 1 - LUNAR_DRIVER_LOSS_SHARE;
    const to = L.today.toOrbitKg;
    to.panel = xp * keep; to.radiator = xr * keep; to.structure = xs * keep;
    const orbit = to.panel + to.radiator + to.structure;
    L.cum.launchedKg += orbit;
    L.cum.lostKg += xp + xr + xs - orbit;
  }
  // g. 压力（kg/年）
  L.pressure.demand = total * rate;
  L.pressure.supply = throwKgPerYear;
}

/** 第一次进入阶段三时建好 364 格的窗口（只分配这一次）。 */
function ensureWindow(L: LunarState): void {
  const w = L.window;
  if (w.day.length === LUNAR_WINDOW_DAYS) return;
  w.day = new Array<number>(LUNAR_WINDOW_DAYS).fill(-1);
  w.earthKg = new Array<number>(LUNAR_WINDOW_DAYS).fill(0);
  w.moonKg = new Array<number>(LUNAR_WINDOW_DAYS).fill(0);
  w.earthSumKg = 0;
  w.moonSumKg = 0;
}

/**
 * orbital 昨天收盘记下的那一天（orbital.massDay，第 d 天）的两侧质量写进第 d % 364 格（取整 kg），两个和增量维护；每绕一圈按格子
 * 重算一次。M4-L（R-17）：地球一侧 = 第 d 天从地球送上轨道的质量，月球一侧 = 第 d 天装配进卫星的月面质量（两侧同一天，晚一天写进窗口）。
 * 还没有记录（进阶段三第一天、或第 4 版存档刚迁移过来）时跳过。同一个 d 写两次结果不变。
 */
function updateWindow(s: GameState): void {
  const md = s.orbital.massDay;
  if (md.day < 0) return;
  const w = s.lunar.window;
  const i = md.day % LUNAR_WINDOW_DAYS;
  const e = Math.round(md.earthKg);
  const m = Math.round(md.moonKg);
  w.earthSumKg += e - w.earthKg[i];
  w.moonSumKg += m - w.moonKg[i];
  w.earthKg[i] = e;
  w.moonKg[i] = m;
  w.day[i] = md.day;
  if (i === LUNAR_WINDOW_DAYS - 1) {
    let se = 0, sm = 0;
    for (let j = 0; j < LUNAR_WINDOW_DAYS; j++) { se += w.earthKg[j]; sm += w.moonKg[j]; }
    w.earthSumKg = se;
    w.moonSumKg = sm;
  }
}

// ============================================================================
// 阶段三门槛的两个读数（phases.ts 读）
// ============================================================================

/**
 * 阶段三门槛：近 364 天新增的在轨质量里来自月球的比例（窗口为空时为 0）。M4-L（R-17）：月球一侧只算装配进卫星（计算卫星与 SPS）的
 * 月面物料，地球一侧是从地球送上轨道的全部（整星、计算套件、SPS 套件）。不分配内存。
 */
export function moonMassShare(s: GameState): number {
  const w = s.lunar.window;
  const tot = w.earthSumKg + w.moonSumKg;
  return tot > 0 ? w.moonSumKg / tot : 0;
}

/**
 * 阶段三门槛：玩家的太空功率，W = 在轨计算卫星的发电 + SPS 的太阳阵发电（M4-L）+ 月面电源（R-1：按装机发电，不按算力）。不分配内存。
 */
export function playerSpacePowerW(s: GameState): number {
  return s.orbital.metrics.powerW + s.orbital.sps.metrics.generationW + s.lunar.base.powerW;
}

// ============================================================================
// 不变量
// ============================================================================

function nonNeg(x: number): boolean {
  return Number.isFinite(x) && x >= 0;
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= REL_TOL * Math.max(1, Math.abs(a), Math.abs(b));
}

/**
 * 不变量钩子（invariants.checkInvariants 每天调用）：返回第一处问题的说明，没有问题返回 null。不分配内存（出问题时才拼字符串）。
 * 月球链在轨道一侧的那一半（launchedKg = Σ 月球来源批次 + 移除）归二波 K 包；optimusOnMoon = optimus.stock.lunar 归 C 包（I-5）。
 */
export function checkLunarInvariants(s: GameState): string | null {
  const L = s.lunar, b = L.base, sh = L.shelter, p = L.plants, st = L.stockKg, c = L.cum, cg = L.cargo, t = L.today, w = L.window;
  // 阶段三之前：切片停在初值（便宜的抽查）
  if (s.phase.current < LUNAR_PHASE && (b.built || w.day.length !== 0 || c.builtKg !== 0 || L.drivers.length !== 0)) {
    return '阶段三之前月面切片应停在初值';
  }
  // 有限、非负、范围
  if (!nonNeg(b.powerW) || !nonNeg(b.storageWh)) return `基地发电 ${b.powerW} W、储能 ${b.storageWh} Wh 应为非负有限数`;
  if (!(b.polarShare > 0 && b.polarShare <= 1)) return `极地份额 = ${b.polarShare}`;
  if (!nonNeg(sh.volumeM3) || !nonNeg(sh.shieldedM3)) return `掩体 ${sh.volumeM3} / ${sh.shieldedM3} m³ 应为非负有限数`;
  if (sh.shieldedM3 > sh.volumeM3 * (1 + REL_TOL)) return `已掘出的掩体 ${sh.shieldedM3} m³ 超过订下的 ${sh.volumeM3} m³`;
  if (!nonNeg(p.panelKgPerYear) || !nonNeg(p.radiatorKgPerYear) || !nonNeg(p.structureKgPerYear)) return '月壤产线产能应为非负有限数';
  if (!nonNeg(st.panel) || !nonNeg(st.radiator) || !nonNeg(st.structure)) return `月面库存 ${st.panel} / ${st.radiator} / ${st.structure} kg 应为非负有限数`;
  const to = t.toOrbitKg;
  if (!nonNeg(to.panel) || !nonNeg(to.radiator) || !nonNeg(to.structure) || !nonNeg(t.producedKg)) return '今天的投射量与产出应为非负有限数';
  if (!nonNeg(c.builtKg) || !nonNeg(c.launchedKg) || !nonNeg(c.lostKg)) return `累计质量 ${c.builtKg} / ${c.launchedKg} / ${c.lostKg} kg 应为非负有限数`;
  if (!nonNeg(cg.stockKg) || !nonNeg(cg.cumInKg) || !nonNeg(cg.cumUsedKg)) return '地球物资账应为非负有限数';
  if (!nonNeg(L.optimusOnMoon)) return `月面 Optimus = ${L.optimusOnMoon}`;
  if (!(L.autonomy >= 0 && L.autonomy <= 1)) return `自主度 = ${L.autonomy}`;
  if (!nonNeg(L.pressure.demand) || !nonNeg(L.pressure.supply)) return '物料压力应为非负有限数';
  for (let i = 0; i < L.drivers.length; i++) {
    const d = L.drivers[i];
    if (!nonNeg(d.throughputKgPerYear) || !nonNeg(d.powerW)) return `投射器 ${d.id} 的吞吐或耗电不对`;
  }
  // 月球质量链：造出 = 投射上轨道 + 月面库存 + 投射损失
  const stock = st.panel + st.radiator + st.structure;
  if (!near(c.builtKg, c.launchedKg + stock + c.lostKg)) {
    return `月球质量链不平：造出 ${c.builtKg} kg ≠ 上轨道 ${c.launchedKg} + 库存 ${stock} + 损失 ${c.lostKg}`;
  }
  // 地球物资账：到货 = 库存 + 用掉
  if (!near(cg.cumInKg, cg.stockKg + cg.cumUsedKg)) return `地球物资账不平：到货 ${cg.cumInKg} kg ≠ 库存 ${cg.stockKg} + 用掉 ${cg.cumUsedKg}`;
  // 窗口：定长、格子的日子对得上、两个和等于逐格相加
  const n = w.day.length;
  if (w.earthKg.length !== n || w.moonKg.length !== n) return `窗口三个数组的长度不一致：${n} / ${w.earthKg.length} / ${w.moonKg.length}`;
  if (n !== 0 && n !== LUNAR_WINDOW_DAYS) return `窗口长度 ${n}，应为 0 或 ${LUNAR_WINDOW_DAYS}`;
  let se = 0, sm = 0;
  for (let i = 0; i < n; i++) {
    const d = w.day[i], e = w.earthKg[i], m = w.moonKg[i];
    if (!nonNeg(e) || !nonNeg(m)) return `窗口第 ${i} 格 = ${e} / ${m} kg`;
    if (d === -1) {
      if (e !== 0 || m !== 0) return `窗口第 ${i} 格没写过却有质量`;
      continue;
    }
    // M4-L：窗口晚一天写（写的是 orbital 昨天记下的日子），tick 收盘后（s.day 已加 1）最旧的一格是今天 − 365
    if (!Number.isInteger(d) || d % n !== i || d > s.day || d < s.day - n - 1) return `窗口第 ${i} 格记的日子 ${d} 不对（今天 ${s.day}）`;
    se += e;
    sm += m;
  }
  if (!near(se, w.earthSumKg) || !near(sm, w.moonSumKg)) {
    return `窗口的和 ${w.earthSumKg} / ${w.moonSumKg} kg 不等于逐格相加 ${se} / ${sm}`;
  }
  // 产线单日增长上限（自复制不快于 LUNAR_DOUBLING_DAYS；完工的项目另算），且只长不缩
  const total = p.panelKgPerYear + p.radiatorKgPerYear + p.structureKgPerYear;
  const from = t.plantsStartKgPerYear + t.plantsAddedKgPerYear;
  const upMax = lunarPlantDailyGrowthMax(s);
  if (total > from * upMax * (1 + REL_TOL)) {
    return `月壤产线一天从 ${from} 长到 ${total} kg/年，超过自复制的单日上限 ×${upMax}`;
  }
  if (total < from * (1 - REL_TOL)) return `月壤产线产能变少了：${from} → ${total} kg/年`;
  return null;
}

// ============================================================================
// 日志里的数字格式
// ============================================================================

function fmtPowerW(w: number): string {
  if (w >= 1e12) return `${+(w / 1e12).toFixed(2)} TW`;
  if (w >= 1e9) return `${+(w / 1e9).toFixed(2)} GW`;
  if (w >= 1e6) return `${+(w / 1e6).toFixed(1)} MW`;
  return `${Math.round(w / 1e3)} kW`;
}

function fmtKgPerYear(kgPerYear: number): string {
  const t = kgPerYear / 1e3;
  return t >= 1e4 ? `${+(t / 1e4).toFixed(1)} 万吨/年` : `${Math.round(t)} 吨/年`;
}

function fmtM3(m3: number): string {
  return m3 >= 1e4 ? `${+(m3 / 1e4).toFixed(1)} 万 m³` : `${Math.round(m3)} m³`;
}

function fmtWh(wh: number): string {
  if (wh >= 1e12) return `${+(wh / 1e12).toFixed(2)} TWh`;
  if (wh >= 1e9) return `${+(wh / 1e9).toFixed(2)} GWh`;
  return `${+(wh / 1e6).toFixed(1)} MWh`;
}

// ============================================================================
// M4-I-b：给默认策略的只读查询（追加在文件末尾，不改上面的任何函数）
// ============================================================================

/**
 * 基地发电为 powerW 时过一个月夜要的储能，Wh（与 lunarNightNeedWh 同一条式子，只是按给定的发电算：极地份额 = min(1, 极地上限 / 发电)）。
 * 默认策略按“已有 + 在建”的发电规划储能用（policy.ts 阶段三）。不分配内存。
 */
export function lunarNightNeedWhAt(powerW: number): number {
  if (!(powerW > LUNAR_POLAR_POWER_CAP_W)) return 0;
  return (powerW - LUNAR_POLAR_POWER_CAP_W) * NIGHT_HOURS;
}
