// orbital.ts — 在轨算力：卫星设计（质量配比）、产线、待发射清单、在轨批次；M4 起加壳层、辐射老化、碰撞级联与太阳风暴。
//
// 【所有权】切片 state.orbital。
// 读：launch.today（当天送入轨道 / 损失的算力卫星质量），chips（调 takeChips('orbital', …) 造星；领之前读 chips.grade.space），
// projects.completedToday（satelliteLine 完工 → 产能增加），tech（效果键、加成键），phase.current（阶段二起的机制）。
//
// 【质量守恒】（invariants.ts 检查；M4-K 起按来源拆成两条链，设计第 12 节 I-3）
//   地球链：cumBuiltKg（整星 + 计算套件）= 待发射质量（manifest + held，manifestKg）+ launch.cum.deliveredKg.orbitalCompute + launch.cum.lostKg.orbitalCompute
//           launch.cum.deliveredKg.orbitalCompute = Σ 在轨批次的地球部分（地球整星的 massKg、月面装配卫星的 earthKg）+ 物料仓里的套件 + cumRemovedKg
//   月球链：lunar.cum.launchedKg = Σ 月面装配卫星的月面部分（massKg − earthKg）+ 物料仓里的月面物料 + cumRemovedMoonKg + depot.scrappedKg
//   移除（退化、离轨、级联、风暴）时，月球来源批次的质量按 earthKg 拆成两份分别记进 cumRemovedKg、cumRemovedMoonKg。
//
// 【M2 的行为】
// - 产线：产能 lineCapacityPerYear = 已完工的卫星产线项目的规模之和（开局 0，0 时不造星）。第一条产线完工时，
//   如果年产目标没有被玩家调低过（≥ 原产能），目标跟到新的产能上限。每天 buildProgress += min(目标, 产能) / 364，
//   攒满 1 颗就试着造：先凑齐 chipW 的芯片（chips.takeChips('orbital', …)，不够的部分留在“已备料” stagedChipW 里，
//   下次接着凑，芯片不会丢），再付平台成本 trySpendExact(spacex, 平台成本, 'orbitalCapex')；缺一样当天就不造。
//   产线停工时 buildProgress 最多攒一颗，不会在恢复后集中补造。造好的按当时的设计进 manifest（同结构的合并，
//   芯片能效按颗数加权平均，用造星时的库存平均能效 chips.inventoryFlopsPerJ）。
// - 平台成本（2.5）：Wright 定律 c(n) = c1 × n^log2(1 − SAT_BUS_LEARNING_RATE)，按质量计；第一颗的每瓦平台成本由
//   “起点时在轨每瓦造价是地面的 spaceComputeCostRatio 倍”反推（satBusFirstCostPerW），n 是累计造星数。
// - 入轨：读 launch.today.deliveredKg.orbitalCompute，从 manifest 头部按质量取出卫星，并入在轨批次（见下面的“批次合并”）；
//   lostKg 对应的卫星从 manifest 移除（记在 launch.cum.lostKg，不进 cumRemovedKg）。
// - 退化：每天按 SAT_DEGRADATION_PER_YEAR 减少各批次的 count（实数），减少的质量记进移除量（M4 起再乘辐射老化的倍数、加级联损失）。
// - metrics：Σ count × spec 的发电、散热、芯片功率和有效功率 min(…)，以及 FLOP/s。不变量：有效功率 ≤ min(三者)。
// - 世界层：tick 把 metrics.flops 换算成世界 2027 年初算力 C0 的倍数传给世界层（WorldExo.extraComputeRel）。
// - FCC 期限（START fcc*）：首星、10%、50%、全部四个期限，提前 FCC_WARN_LEAD_DAYS 天和到期当天，没达标就记日志
//   （M2 只记日志，不收回许可）。
// - 有卫星在等发射而发射计划里算力卫星的份额是 0：记一条提醒日志（直到份额改成正数或清单发空之前不重复）。
// - 压力 pressure（卫星产线的芯片，W/年）：demand = min(目标, 产能) × 单星芯片功率，supply = 平滑后的实际造星速度 × 单星芯片功率。
// - setSatelliteDesign：三个份额 ≥ SAT_MIN_SHARE、之和为 1；只影响之后造的卫星。
//
// 【M4 实现包 A：质量配比扩展（设计 5.1）】阶段一的默认情形逐位不变（sso、AI1、地球来源、阶段一的科技、没有空间级芯片）。
// - 壳层 design.shell（'sso' | 'dawnDusk'）：satSpec 的发电乘 SHELL_DEFS[shell].sunGain（sso = 1）。造星时壳层冻结进 spec.shell，
//   批次的 shell 取 spec.shell。dawnDusk 要到阶段二（setSatelliteShell）。
// - 芯片耐温：spec.radiatorTempK = START 的 AI1 板温 + techBonus('satRadiatorTempGainK')。加 25 K 与把散热板面密度乘
//   (330/355)⁴ 给出同样的单星散热能力（F = 2εσT⁴），但温度成了一等量，阶段三节点可以继续叠。
// - 辐射老化：spec.radiationRadPerYear = START 太阳同步轨道年剂量 × SHELL_DEFS[shell].doseMul / techEffect('satRadHardening')；
//   spec.spaceGradeShare = 该星芯片里空间级的份额。等效年剂量 = 年剂量 × (1 − 空间级份额 × (1 − CHIP_SPACE_GRADE_DOSE_FACTOR))。
//   批次的 cumDoseRad 记“累计超额等效剂量” = ∫(等效年剂量 − START 太阳同步年剂量) dt：相对基线的差额（基础年退化 3% 已经含基线下的
//   老化），可为负（加固、空间级芯片让它往下走）。日退化率 = 基础 × clamp(1 + SAT_DOSE_SENSITIVITY × cumDoseRad / 剂量预算, MIN, MAX)，
//   剂量预算 = START trilliumTidTolerance。默认情形超额恰好为 0：cumDoseRad 恒为 0，退化走原来的式子（不引入任何改变浮点的运算）。
// - 规格档 design.sizeClass：ai1（整星质量 = AI1、平台占比 SAT_BUS_MASS_SHARE）、heavy（SAT_HEAVY_MASS_KG、SAT_HEAVY_BUS_MASS_SHARE）。
//   setSatelliteSizeClass 只影响之后造的卫星；阶段一只能是 ai1。
// - metrics.specificPowerWPerKg = 在轨有效功率（不乘太阳风暴的出力系数）/ 在轨质量。
//
// 【M4 实现包 A：在轨容量与碰撞风险（设计 5.2），太阳风暴】
// - shells[id].sats：各壳层的在轨颗数（summarizeOrbital 每天按批次重算，所有阶段都维护；阶段一全在 sso）。
//   shellCapacity = SHELL_DEFS[id].capacitySats × techEffect('shellCapacity')；利用率 = sats / 容量。
// - 碰撞级联（调度方 R-14：只影响一个壳层，不做全局不可逆）：阶段 ≥ 2 每周（isWorldStepDay）对利用率超过 KESSLER_WARN_UTILIZATION 的
//   壳层按年风险 kesslerHazardPerYear 抽一次 'orbit' 流（周概率 1 − e^(−年风险 × 7/364)），中了就开始级联、开 'kesslerCascade' 决策；
//   同一时间最多一个壳层在级联。级联 KESSLER_CASCADE_DAYS 天：该壳层的批次叠加年损失率 kessler.lossRatePerYear
//   = KESSLER_CASCADE_LOSS_PER_YEAR × 当时的利用率（每天重算），发往该壳层的待发射卫星扣在 held 里不发射；碎片指数
//   + KESSLER_CASCADE_DEBRIS（上限 KESSLER_DEBRIS_MAX），之后按壳层的半衰期衰减。到期自动结束，扣下的放回 manifest。
//   决策：'ride'（默认，等它过去）、'deorbit'（该壳层最旧的 KESSLER_DEORBIT_RESPONSE_SHARE 卫星主动离轨）、'redirect'（设计改投
//   另一个壳层，等发射的该壳层卫星一起改投，规格按新壳层的 sunGain、doseMul 换算）。
// - 硬上限（不变量 I-8）：阶段 ≥ 2 每天收盘时，发往壳层 id 的待发射卫星最多留 floor(容量 × KESSLER_HARD_CAP_SLACK − 在轨颗数) 颗在
//   manifest，多的移到 held（launch 只看 manifest）；有空位时按先后放回。所以在轨颗数永远不超过容量 × 余量。
// - 太阳风暴：阶段 ≥ 2、有卫星在轨、不在安全模式时，每周按 SOLAR_STORM_P_PER_YEAR 抽一次 'orbit' 流，中了弹（stormHit）。抽数与 RNG 消耗
//   不随阶段变。阶段 < LATE_DECISION_PHASE 每次都开 'solarStorm' 决策；阶段 ≥ LATE_DECISION_PHASE 起（M5 二波 DEN 续，调度方）与水星耀斑
//   （swarm.stepFlares）共用一个限频：距上一次弹出风暴决策（events.lastStormDecisionDay）不到 FLARE_MIN_GAP_MINUTES 个基础分钟
//   （× paceScale 折天），或已有一个风暴决策在等，就不弹，按默认选项“收拢”自动处理、只记日志。
//   'safe'（默认“收拢”）：之后 SOLAR_STORM_SAFE_DAYS 天出力系数 metrics.availability = 1 − SOLAR_STORM_SAFE_OUTPUT_LOSS（有效功率和
//   算力乘它；发电、散热、芯片、比功率不乘），不损失卫星。'ride'：每个批次损失 SOLAR_STORM_RIDE_LOSS_SHARE。
// - 批次合并（调度方 R-15）：入轨时并入同来源、同壳层的最后一个批次（同结构才并；阶段一就是最后一个批次，与原来相同）。批次数超过
//   MAX_COHORTS 时，把最旧的批次和它之后第一个同来源、同壳层的批次合并：颗数、质量、发电的合计守恒；有效功率合计守恒（两批约束不同时，
//   平均后的 min 会偏大，把散热、芯片里较小的一项压到平均有效功率）；能效按有效功率加权（FLOP/s 合计守恒）；累计剂量按颗数加权；
//   空间级份额按剂量加权（等效剂量合计守恒）。
// - 行动（阶段 ≥ 2，阶段一返回 blocked）：setSatelliteShell、setSatelliteSizeClass（只影响之后造的卫星）、deorbitCohort（整批离轨，
//   质量记进移除量，质量守恒照样闭合）。
// 【与芯片包（B）的接口】takeChips(s, 'orbital', w) 先扣 chips.grade.space（B 实现）。这里每次领芯片前记下 chips.grade.space，领到 got
//   瓦后空间级部分 = min(领之前的空间级库存, got)，累计在 stagedSpaceChipW；造星时 spec.spaceGradeShare = stagedSpaceChipW / stagedChipW，
//   备料按比例扣。本包的工作树里 grade.space 恒为 0。
// 【不归 A】回传带宽（F 包，见下）；月面物料装配（K 包，用 addCohort(…, 'moon')）。
//
// 【M4 实现包 K：月面物料上轨道装配（设计 6.2、6.3 的轨道一侧）】阶段 < 3 什么都不做（逐位不变）。阶段三起：
// - 物料仓 depot：每天把 lunar.today.toOrbitKg（kg，三类，已扣投射损失）收进 panelKg / radiatorKg / structureKg。
// - 计算套件（地球只送芯片）：规格见 moonKitSpec——同一设计按“功能等效”换成月面物料：太阳翼按当前地球比功率要的发电换成
//   LUNAR_PANEL_W_PER_KG 的月壤太阳翼，散热板按同样面积换成 LUNAR_RADIATOR_KG_PER_M2，平台里 LUNAR_KIT_CORE_BUS_SHARE 的电子与机电件
//   从地球带、其余结构月面造（× LUNAR_STRUCTURE_MASS_FACTOR）。所以发电、散热、芯片三约束（以及壳层、剂量、板温）与同设计的地球整星相同，
//   整星更重、发射质量只有套件。spec.kit = true 时 massKg = earthKg = 计算载荷 + 地球平台件（launch 按它装船），panelKg、radiatorKg
//   和 busKg 里的月面结构是装配时要从物料仓领的。芯片照旧只从地球库存领（takeChips('orbital')）；平台钱按套件质量付（Wright 律同一条曲线，
//   计入累计造星数），月面物料不另收钱（钱花在月面项目上了）。
// - 造套件还是整星：每造一颗时看物料仓里“还没被在途、在仓的套件预订”的物料够不够装一颗（三类都够）——够就造套件，不够就造整星。
//   不设开关：套件的单星性能与整星相同、发射质量约 1/5、平台钱只付套件那部分，没有不用的理由。
// - 装配：套件到轨进 depot.kits；物料够就当天装成 source = 'moon' 的批次（addCohort(…, 'moon')，整星质量 = 各部件之和，earthKg = 套件质量），
//   不够的等物料（预订规则保证在途套件到轨时物料一定在仓里，正常 depot.kits 当天清空）。
// - 上限：每类物料最多留“在途与在仓套件要的 + 产线 LUNAR_DEPOT_BUFFER_DAYS 天要的”，多的当天丢弃（离轨处理，记 depot.scrappedKg，
//   进月球质量链）。投射多了又没有套件（没有产线、缺芯片）时物料就这样丢掉，读数 scrappedKg 会涨。
// - 配比：depot.perKitKg = 当天一颗套件要的三类物料；月面投射器第二天按它的比例分三类（lunar.ts 的最小改动，原来按地球整星的质量
//   配比投，散热板只够约六成，其余四成到轨就得丢）。
// - I-6 的参照 growth：阶段 ≥ 2 每天在 stepOrbital 末尾 prev ← cur、cur ← 当天的在轨发电、月壤三条产线、Optimus 年产；addCohort 记下
//   入轨的发电（交付与装配，I-6 的白名单）。阶段一停在初值（第 4 版存档迁移后与没存过档的一局逐键相同）。
//
// 【M4 实现包 F：回传带宽（设计 5.3）】按 Starlink 网络算，不按单星链路：阶段 ≥ 2 每天 metrics.backhaulBps = backhaulCapacityBps(s)
//   = BACKHAUL_NETWORK_SHARE × companies.starlinkCapacityBps × techEffect('starlinkCapacity')，summarizeOrbital 跟着算
//   metrics.sellableFlops = min(flops, backhaulBps / BACKHAUL_BITS_PER_FLOP)。阶段一两者都是 0（阶段一不限制销售，compute.ts 不读）。
//   spec.linkBps 只是读数位，恒为 0（不随科技变，所以阶段一的批次合并照旧）。出租与服务怎样受它封顶见 compute.ts。
//
// 【M4 实现包 L：太阳能发电卫星（SPS，调度方 R-17）】规则在 sps.ts（orbital.sps 是本切片的子对象，只由这里调进去）。这里接管线：
// - 套件先上火箭：计算套件和 SPS 套件进 manifest 时插在整星前面（insertKit；套件之间按造好的先后），launch 从头装、takeFromManifest
//   从头取，所以套件先飞（K 报告的“进阶段三时清单里压着约一年整星，第一批月面卫星晚 9 个月”）。整星照旧排到末尾（阶段一、二没有套件，逐位不变）。
// - SPS 套件是 spec.sps = true 的套件：和计算套件一样在 manifest / held / depot.kits 里走、按 kitMaterialNeed 预订物料、由 assembleKits
//   装配，装好的进 orbital.sps.batches（不进 cohorts）。壳层的扣放与改投跳过 SPS（GEO 不在 SHELL_IDS 里）。
// - 物料先给 SPS：stepOrbital 先造 SPS 套件再造卫星（理由见 sps.ts）；物料仓上限另给 SPS 留 LUNAR_DEPOT_BUFFER_DAYS 天的量；
//   depot.wantKg = 当天要的物料（计算套件 + SPS 套件，kg/天），月面投射器第二天按它的比例分三类（lunar.ts 步骤 f）。
// - massDay：每天收盘记下同一天的一对质量——地球送上轨道的（launch.today.deliveredKg.orbitalCompute：整星、计算套件、SPS 套件）与
//   装配进卫星的月面物料（计算卫星与 SPS）。月面第二天在 6b 把它写进 moonMassShare 的窗口（两边同一天，窗口整体晚一天）。阶段三起才记。
// - I-6：growth 的发电读数加上 SPS 发电（阶段二时为 0，逐位不变）；SPS 装配记进 pendingAddedW（addSpsBatch）。

import {
  BACKHAUL_BITS_PER_FLOP, BACKHAUL_NETWORK_SHARE,
  CHIP_SPACE_GRADE_DOSE_FACTOR, DAYS_PER_WEEK, DAYS_PER_YEAR, FCC_WARN_LEAD_DAYS, KESSLER_CASCADE_DAYS, KESSLER_CASCADE_DEBRIS,
  KESSLER_CASCADE_LOSS_PER_YEAR, KESSLER_DEBRIS_MAX, KESSLER_DEORBIT_RESPONSE_SHARE, KESSLER_HARD_CAP_SLACK, KESSLER_RATE_PER_YEAR,
  KESSLER_WARN_UTILIZATION, LUNAR_DEPOT_BUFFER_DAYS, LUNAR_KIT_CORE_BUS_SHARE, LUNAR_PANEL_W_PER_KG, LUNAR_PHASE, LUNAR_RADIATOR_KG_PER_M2,
  LUNAR_STRUCTURE_MASS_FACTOR, MAX_COHORTS, ORBITAL_BUILD_SMOOTH_DAYS, SAT_BUS_LEARNING_RATE, SAT_BUS_MASS_SHARE, SAT_BUS_MASS_SHARE_BY_CLASS,
  SAT_DEGRADATION_PER_YEAR, SAT_DOSE_FACTOR_MAX, SAT_DOSE_FACTOR_MIN, SAT_DOSE_SENSITIVITY, SAT_HEAVY_MASS_KG, SAT_MIN_SHARE, SHELL_DEFS,
  FLARE_MIN_GAP_MINUTES, LATE_DECISION_PHASE, SOLAR_STORM_P_PER_YEAR, SOLAR_STORM_RIDE_LOSS_SHARE, SOLAR_STORM_SAFE_DAYS, SOLAR_STORM_SAFE_OUTPUT_LOSS,
} from '../data/balance';
import { START } from '../data/start2027';
import {
  bindingConstraint, orbitalComputeCostPerW, radiatorCapacityW, solarFluxWm2, SOLAR_CONSTANT_W_M2, type Constraint,
} from './physics';
import { makePressure, type Pressure } from './ids';
import { chipPriceStartUsdPerW, takeChips } from './chips';
import { starlinkCapacityBps } from './companies';
import { trySpendExact } from './economy';
import { techBonus, techEffect } from './tech';
import { decisionOfKindWaiting, lastStormDecisionDay, logEvent, markStormDecisionDay, openDecision } from './events';
import { chance } from './random';
import { daysForMinutes } from './pacing';
import { formatGameDate, isoToDay, isWorldStepDay } from './calendar';
import { resolveSwarmFlare, SWARM_FLARE_REF } from './swarm';
import {
  addSpsBatch, ageSps, applySpsCompletions, buildSpsKits, initSps, setSpsBuildRate, SPS_MODULE_W, SPS_NEED_PER_W, stepSpsPower, type SpsState,
} from './sps';
import type { ActionResult, OrbitalAction } from './actions';
import type { Decision, DecisionDraft } from './events';
import type { GameState, InitContext } from './state';

/** 轨道壳层（M4）：太阳同步轨道、晨昏轨道。 */
export const SHELL_IDS = ['sso', 'dawnDusk'] as const;
export type ShellId = (typeof SHELL_IDS)[number];
/** 卫星规格档（M4）：AI1、重型。 */
export const SAT_SIZE_CLASSES = ['ai1', 'heavy'] as const;
export type SatSizeClass = (typeof SAT_SIZE_CLASSES)[number];
/** 在轨质量的来源（M4）：地球发射、月面投射。 */
export type MassSource = 'earth' | 'moon';

/** 壳层的中文名（日志、决策；界面也可以用）。 */
export const SHELL_LABELS: Readonly<Record<ShellId, string>> = { sso: '太阳同步轨道', dawnDusk: '晨昏轨道' };
/** 规格档的中文名。 */
export const SIZE_CLASS_LABELS: Readonly<Record<SatSizeClass, string>> = { ai1: 'AI1', heavy: '重型卫星' };

/** 卫星设计：质量配比（三者之和为 1，平台质量另按规格档的平台占比）和整星质量。 */
export interface SatDesign {
  panelShare: number;
  radiatorShare: number;
  computeShare: number;
  /** 整星质量，kg（由 sizeClass 决定：sizeClassMassKg）。 */
  massKg: number;
  /** 日距，AU（近地轨道 = 1）。 */
  distanceAU: number;
  /** （M4）轨道壳层；默认 sso，阶段二起可换。 */
  shell: ShellId;
  /** （M4）规格档；默认 ai1，阶段二起可换。 */
  sizeClass: SatSizeClass;
}

/** 由设计和当前技术算出的单星规格（纯数据，存进批次，之后不随技术变）。 */
export interface SatSpec {
  massKg: number;
  panelKg: number;
  radiatorKg: number;
  computeKg: number;
  busKg: number;
  /** 太阳翼能供给计算载荷的功率，W（标称发电 × 可用系数 × 壳层日照倍数）。 */
  powerW: number;
  /** 散热能力，W。 */
  heatW: number;
  /** 芯片额定功率，W。 */
  chipW: number;
  /** 芯片能效，FLOP/J。 */
  flopsPerJ: number;
  /** （M4）散热板温度，K（START 的 AI1 板温 + 芯片耐温加成）。 */
  radiatorTempK: number;
  /** （M4）单星激光链路容量，bit/s：只是读数位，恒为 0（M4-F 的回传带宽按 Starlink 网络算，见 backhaulCapacityBps）。 */
  linkBps: number;
  /** （M4）年辐射剂量（物理剂量，含抗辐射加固），rad(Si)/年。 */
  radiationRadPerYear: number;
  /** （M4-A）所在壳层（造星时的设计壳层；改投另一个壳层时连同发电、剂量一起换算）。 */
  shell: ShellId;
  /** （M4-A）芯片里空间级（耐辐射）的份额，0–1（造星时冻结）。 */
  spaceGradeShare: number;
  /**
   * （M4-K）massKg 里从地球发射的部分，kg：地球整星 = massKg；计算套件 = massKg（套件本身）；月面装配的卫星 = 套件质量
   * （其余 massKg − earthKg 是月面物料）。
   */
  earthKg: number;
  /**
   * （M4-K）是还没装配的计算套件（在 manifest / held 里等发射，或在物料仓 depot.kits 里等物料）。为真时 massKg = earthKg =
   * 计算载荷 + 地球平台件（发射质量），panelKg、radiatorKg 与 busKg 里的月面结构是装配时要领的月面物料，powerW / heatW / chipW 是装配后的值。
   */
  kit: boolean;
  /**
   * （M4-L）太阳能发电卫星（SPS）的发射机套件（kit 为真）或装配好的 SPS（规则与规格见 sps.ts）。可选：只有 SPS 的规格写 true，地球整星
   * 与计算套件不带这个键（存档形状不变）。为真时 powerW = 太阳阵直流发电、heatW = 发射机废热、chipW = computeKg = 0；不进 cohorts
   * （在轨的在 orbital.sps.batches），shell 没有意义（壳层的扣放与改投跳过它）。
   */
  sps?: boolean;
}

/** 在轨批次。 */
export interface Cohort {
  id: string;
  /** 存活卫星数（实数，退化连续减少）。 */
  count: number;
  spec: SatSpec;
  launchedDay: number;
  /** （M4）质量来源。 */
  source: MassSource;
  /** （M4）所在壳层（= spec.shell）。 */
  shell: ShellId;
  /** （M4）累计超额等效剂量，rad(Si)：∫(等效年剂量 − 基线年剂量) dt，基线（sso、标准芯片、没有加固）下恒为 0，可为负。 */
  cumDoseRad: number;
}

/** 待发射的一组卫星（同一设计）。 */
export interface ManifestItem {
  count: number;
  spec: SatSpec;
}

/** （M4-K）三类月面物料，kg。 */
export interface MoonKg {
  panel: number;
  radiator: number;
  structure: number;
}

/** （M4-K）在轨物料仓。 */
export interface OrbitalDepot {
  /** 月面投射来、还没装上卫星的三类物料，kg。 */
  panelKg: number;
  radiatorKg: number;
  structureKg: number;
  /** 到轨等装配的计算套件（同结构合并；物料够就当天装完，正常为空）。 */
  kits: ManifestItem[];
  /** 超过上限当天丢弃（离轨处理）的月面物料累计，kg（月球质量链的一项）。 */
  scrappedKg: number;
  /**
   * 当前设计的一颗计算套件装配要的三类月面物料，kg（阶段三每天收盘按当前设计与技术更新，之前为 0）。月面投射器第二天按它的比例
   * 分配三类物料（lunar.ts 读；为 0 时按在轨设计的质量配比），策略与界面也可以拿它配三条产线的比例。
   */
  perKitKg: MoonKg;
  /**
   * （M4-L）当天要的三类月面物料，kg/天 = 卫星产线一天的计算套件 + SPS 年建造量一天的 SPS 套件（阶段三每天收盘更新，之前为 0）。
   * 月面投射器第二天按它的比例分三类（为 0 时退回 perKitKg，再退回设计配比）。
   */
  wantKg: MoonKg;
}

/** （M4-L）一天的入轨质量（moonMassShare 的窗口用；stepOrbital 阶段三每天收盘记，月面第二天写进窗口）。 */
export interface MassDay {
  /** 记录那天的 s.day（没有记录为 -1）。 */
  day: number;
  /** 当天地球送上轨道的质量（整星、计算套件、SPS 套件），kg。 */
  earthKg: number;
  /** 当天装配进卫星（计算卫星与 SPS）的月面物料，kg。 */
  moonKg: number;
}

/** （M4-K）不变量 I-6 的一组读数（stepOrbital 末尾记）。 */
export interface GrowthSample {
  /** 记录那天的 s.day（没有记录为 -1）。 */
  day: number;
  /** orbital.metrics.powerW，W。 */
  powerW: number;
  /** lunar.plants 三条产线，kg/年。 */
  panelKgPerYear: number;
  radiatorKgPerYear: number;
  structureKgPerYear: number;
  /** optimus.perYear，台/年。 */
  optimusPerYear: number;
}

/** （M4-K）不变量 I-6 的参照。 */
export interface GrowthRef {
  /** 检查时的“昨天”（再上一次记录）与“今天”（上一次记录）。 */
  prev: GrowthSample;
  cur: GrowthSample;
  /** prev 到 cur 之间经 addCohort 入轨的发电，W（交付与装配，I-6 的白名单）。 */
  addedW: number;
  /** cur 之后（还没记下一次）经 addCohort 入轨的发电，W。 */
  pendingAddedW: number;
}

export interface OrbitalState {
  design: SatDesign;
  /** 年产目标，颗/年（setSatelliteProduction）。 */
  productionPerYear: number;
  /** 产线能力，颗/年（项目完工增加）。 */
  lineCapacityPerYear: number;
  /** 小数累进的造星进度，颗。 */
  buildProgress: number;
  manifest: ManifestItem[];
  cohorts: Cohort[];
  nextCohortId: number;
  /** 2027 年以来造好的卫星质量，kg。 */
  cumBuiltKg: number;
  /** 退化、离轨、级联、风暴移除的地球来源在轨质量，kg。 */
  cumRemovedKg: number;
  /** 2027 年以来造好的卫星颗数（Wright 定律的累计产量 n）。 */
  satsBuilt: number;
  /** 已领到、还没装上卫星的芯片（凑不齐一颗或平台钱不够时留在这里），W。 */
  stagedChipW: number;
  /** 平滑后的实际造星速度，颗/年（压力读数用）。 */
  buildRateSmooth: number;
  /** “有卫星在等发射但运力份额为 0”的提醒是否已经记过。 */
  idleReminderSent: boolean;
  metrics: {
    satellites: number;
    massKg: number;
    powerW: number;
    heatW: number;
    chipW: number;
    /** Σ count × min(发电, 散热, 芯片) × 出力系数，W。 */
    effectiveW: number;
    flops: number;
    /** （M4-F）回传带宽，bit/s（backhaulCapacityBps，阶段 ≥ 2 每天写；阶段一为 0）。 */
    backhaulBps: number;
    /** （M4-F）回传带宽允许卖出的在轨算力 = min(flops, backhaulBps / BACKHAUL_BITS_PER_FLOP)，FLOP/s（阶段一为 0）。 */
    sellableFlops: number;
    /** （M4）整星比功率 = 有效功率（不乘出力系数）/ 在轨质量，W/kg。 */
    specificPowerWPerKg: number;
    /** （M4-A）出力系数：平时 1，太阳风暴安全模式时 1 − SOLAR_STORM_SAFE_OUTPUT_LOSS。 */
    availability: number;
  };
  /** （M4）各壳层的颗数（每天按批次重算）与碎片指数（级联加、按半衰期衰减）。 */
  shells: Record<ShellId, { sats: number; debrisIndex: number }>;
  /** （M4）碰撞级联：是否进行中、到哪天（不在进行为 -1）、叠加的年损失率、哪个壳层（不在进行为 null）。 */
  kessler: { cascadeActive: boolean; untilDay: number; lossRatePerYear: number; shell: ShellId | null };
  /** （M4-A）月球来源批次的移除质量，kg（月球质量链用；没有月面装配的局里恒为 0）。 */
  cumRemovedMoonKg: number;
  /** （M4-A）因壳层暂停交付（碰撞级联）或到了硬上限而扣下、暂不发射的卫星（launch 看不到；有空位或级联结束后放回 manifest）。 */
  held: ManifestItem[];
  /** （M4-A）stagedChipW 里空间级芯片的部分，W。 */
  stagedSpaceChipW: number;
  /** （M4-A）太阳风暴安全模式持续到哪天（不含这一天；没有为 -1）。 */
  stormSafeUntilDay: number;
  pressure: Pressure;
  /** （M4-K）在轨物料仓（阶段三起才有东西）。 */
  depot: OrbitalDepot;
  /** （M4-K）不变量 I-6 的参照（阶段 ≥ 2 由 stepOrbital 维护；阶段一停在初值）。 */
  growth: GrowthRef;
  /** （M4-L）太阳能发电卫星与整流天线（sps.ts；阶段三之前停在初值）。 */
  sps: SpsState;
  /** （M4-L）上一次收盘时的一天入轨质量（moonMassShare 的窗口用；阶段三起才记）。 */
  massDay: MassDay;
}

/** 当前技术（M2 读 START；M3 起研究会改写这些量）。 */
export interface SatTech {
  /** 太阳翼比功率（标称发电），W/kg。 */
  panelWPerKg: number;
  /** 标称发电里能供给计算载荷的比例（变换损耗、进出地影、退化裕量）。 */
  powerAvailability: number;
  /** 散热板面密度，kg/m²。 */
  radiatorKgPerM2: number;
  emissivity: number;
  radiatorTempK: number;
  /** 计算载荷比功率，W/kg。 */
  computeWPerKg: number;
  flopsPerJ: number;
  /** （M4-A）抗辐射加固：年剂量的除数（techEffect('satRadHardening')，越大越好）。 */
  radHardening: number;
}

/**
 * AI1 的质量拆分，全部由 START 的数字推出（自上而下）：
 *   整星质量 = 平均算力功率 / 整星比功率初值（175 kW / 60 W/kg ≈ 2.9 吨）
 *   平台     = 整星 × SAT_BUS_MASS_SHARE（设定）
 *   散热板   = 160 m² × 热管式面密度 5 kg/m² = 0.8 吨
 *   计算载荷 = 175 kW / 计算载荷比功率（设定 400 W/kg）≈ 0.44 吨
 *   太阳翼   = 剩下的 ≈ 1.24 吨，对应 210 kW，即约 170 W/kg —— 高于 ROSA 实测的 71–124 W/kg，
 *              这是“整星 60 W/kg”这个初值隐含的要求（START 里 AI1 设计值折算的区间是 55–90 W/kg）。
 * 可用系数 = 平均算力功率 / 太阳翼功率（175 / 210 ≈ 0.83）。按这组数，AI1 的发电和芯片正好配平，散热板在 330 K 下留约一成余量。
 */
export interface Ai1Breakdown {
  massKg: number;
  busKg: number;
  panelKg: number;
  radiatorKg: number;
  computeKg: number;
  /** 三项占“整星质量 − 平台”的份额，之和为 1。 */
  panelShare: number;
  radiatorShare: number;
  computeShare: number;
  /** 由 AI1 反推的太阳翼比功率，W/kg。 */
  panelWPerKg: number;
  powerAvailability: number;
}

export function ai1Breakdown(): Ai1Breakdown {
  const X = START.spacex, E = START.engineering;
  const massKg = X.ai1AvgComputePower.value / E.satelliteSpecificPowerStart.value;
  const busKg = massKg * SAT_BUS_MASS_SHARE;
  const radiatorKg = X.ai1RadiatorArea.value * E.radiatorArealDensityHeatPipe.value;
  const computeKg = X.ai1AvgComputePower.value / E.computePayloadSpecificPower.value;
  const rest = massKg - busKg;
  const panelKg = rest - radiatorKg - computeKg;
  if (!(panelKg > 0)) throw new Error('orbital: AI1 的质量拆分不成立（太阳翼质量不是正数），检查 START 的整星比功率和部件数字');
  return {
    massKg, busKg, panelKg, radiatorKg, computeKg,
    panelShare: panelKg / rest, radiatorShare: radiatorKg / rest, computeShare: computeKg / rest,
    panelWPerKg: X.ai1SolarArrayPower.value / panelKg,
    powerAvailability: X.ai1AvgComputePower.value / X.ai1SolarArrayPower.value,
  };
}

const AI1 = ai1Breakdown();

/** 基线年剂量（START 太阳同步轨道，约 10 mm 铝屏蔽），rad(Si)/年：基础退化率 SAT_DEGRADATION_PER_YEAR 已含这个剂量下的老化。 */
const REF_DOSE_RAD_PER_YEAR = START.engineering.leoDosePerYearSso.value;
/** 剂量预算（START Trillium TPU 质子束试验无硬失效的总剂量），rad(Si)。 */
const DOSE_BUDGET_RAD = START.engineering.trilliumTidTolerance.value;

/** 规格档的整星质量，kg。 */
export function sizeClassMassKg(c: SatSizeClass): number {
  return c === 'heavy' ? SAT_HEAVY_MASS_KG : AI1.massKg;
}

/** 规格档的平台质量占比（芯片包、策略包估算单星芯片功率时也该用它；表在 balance 的 SAT_BUS_MASS_SHARE_BY_CLASS，chips 直接读表）。 */
export function busShareOf(c: SatSizeClass): number {
  return SAT_BUS_MASS_SHARE_BY_CLASS[c];
}

/** 壳层的年剂量（没有加固），rad(Si)/年。 */
export function shellDoseRadPerYear(id: ShellId): number {
  return REF_DOSE_RAD_PER_YEAR * SHELL_DEFS[id].doseMul;
}

export function currentSatTech(s: GameState): SatTech {
  return {
    panelWPerKg: AI1.panelWPerKg * techEffect(s, 'satPanelWPerKg'),
    powerAvailability: AI1.powerAvailability,
    radiatorKgPerM2: START.engineering.radiatorArealDensityHeatPipe.value * techEffect(s, 'satRadiatorKgPerM2'),
    emissivity: START.engineering.radiatorEmissivity.value,
    radiatorTempK: START.engineering.radiatorTempAi1.value + techBonus(s, 'satRadiatorTempGainK'),
    computeWPerKg: START.engineering.computePayloadSpecificPower.value * techEffect(s, 'satComputeWPerKg'),
    flopsPerJ: s.chips.flopsPerJ,
    radHardening: techEffect(s, 'satRadHardening'),
  };
}

/** 设计 + 技术 → 单星规格（physics.ts 的散热公式；发电按比功率并乘日距修正和壳层日照倍数）。 */
export function satSpec(d: SatDesign, tech: SatTech): SatSpec {
  const busKg = d.massKg * busShareOf(d.sizeClass);
  const rest = d.massKg - busKg;
  const panelKg = rest * d.panelShare, radiatorKg = rest * d.radiatorShare, computeKg = rest * d.computeShare;
  const fluxRatio = solarFluxWm2(d.distanceAU) / SOLAR_CONSTANT_W_M2;
  return {
    massKg: d.massKg, panelKg, radiatorKg, computeKg, busKg,
    powerW: panelKg * tech.panelWPerKg * fluxRatio * tech.powerAvailability * SHELL_DEFS[d.shell].sunGain,
    heatW: radiatorCapacityW(radiatorKg / tech.radiatorKgPerM2, tech.emissivity, tech.radiatorTempK),
    chipW: computeKg * tech.computeWPerKg,
    flopsPerJ: tech.flopsPerJ,
    radiatorTempK: tech.radiatorTempK,
    linkBps: 0,
    radiationRadPerYear: shellDoseRadPerYear(d.shell) / tech.radHardening,
    shell: d.shell,
    spaceGradeShare: 0,
    earthKg: d.massKg,
    kit: false,
  };
}

/**
 * （M4-K）当前设计的计算套件（设计 6.2：地球只送芯片）。月面装配按“功能等效”换算：先照 satSpec 算同设计的地球整星，再把三样
 * 月面造的部件换成月面物料的质量——
 *   太阳翼 = 地球太阳翼 × 当前地球比功率 / LUNAR_PANEL_W_PER_KG（同样的标称发电）；
 *   散热板 = 同样的面积 × LUNAR_RADIATOR_KG_PER_M2（同样的散热能力）；
 *   平台   = 地球平台件（平台 × LUNAR_KIT_CORE_BUS_SHARE，在套件里）+ 月面结构（其余 × LUNAR_STRUCTURE_MASS_FACTOR）。
 * 发电、散热、芯片、板温、剂量、壳层都与地球整星相同（发电 = 月壤太阳翼质量 × LUNAR_PANEL_W_PER_KG × 日距修正 × 可用系数 × 日照倍数，
 * 只差舍入），所以策略按地球技术配平的设计对月面装配同样配平。kit = true，massKg = earthKg = 计算载荷 + 地球平台件（发射质量）。
 * 由 satSpec 改出来：F 包往 satSpec 里加的字段（linkBps 等）自动带上。
 */
export function moonKitSpec(d: SatDesign, tech: SatTech): SatSpec {
  const x = satSpec(d, tech);
  const areaM2 = x.radiatorKg / tech.radiatorKgPerM2;
  const coreKg = x.busKg * LUNAR_KIT_CORE_BUS_SHARE;
  x.panelKg = (x.panelKg * tech.panelWPerKg) / LUNAR_PANEL_W_PER_KG;
  x.radiatorKg = areaM2 * LUNAR_RADIATOR_KG_PER_M2;
  x.busKg = coreKg + (x.busKg - coreKg) * LUNAR_STRUCTURE_MASS_FACTOR;
  x.massKg = x.computeKg + coreKg;
  x.earthKg = x.massKg;
  x.kit = true;
  return x;
}

/** （M4-K）计算套件装配时要的月面结构件，kg/颗（平台里不在套件中的部分）。月面装配的卫星同式给出它的月面结构。 */
export function kitStructureKg(x: SatSpec): number {
  return x.busKg + x.computeKg - x.earthKg;
}

/** （M4-K）计算套件装配成卫星的规格：整星质量 = 各部件之和，earthKg 仍是套件质量。 */
function assembledSpec(k: SatSpec): SatSpec {
  return { ...k, kit: false, massKg: k.panelKg + k.radiatorKg + k.computeKg + k.busKg };
}

/** 单星有效功率 min(发电, 散热, 芯片)，W。 */
export function specEffectiveW(x: SatSpec): number {
  return Math.min(x.powerW, x.heatW, x.chipW);
}

/** 单星的约束：发电、散热还是芯片（physics.bindingConstraint）。 */
export function specBinding(x: SatSpec): Constraint {
  return bindingConstraint(x.powerW, x.heatW, x.chipW);
}

/** 等效年剂量（空间级芯片按份额降低剂量敏感度），rad(Si)/年。 */
export function equivalentDoseRadPerYear(x: SatSpec): number {
  return x.radiationRadPerYear * (1 - x.spaceGradeShare * (1 - CHIP_SPACE_GRADE_DOSE_FACTOR));
}

/** 累计超额等效剂量对退化率的倍数，夹在 [SAT_DOSE_FACTOR_MIN, SAT_DOSE_FACTOR_MAX]（剂量为 0 时恰好是 1）。 */
export function doseDecayFactor(cumDoseRad: number): number {
  const f = 1 + (SAT_DOSE_SENSITIVITY * cumDoseRad) / DOSE_BUDGET_RAD;
  return f < SAT_DOSE_FACTOR_MIN ? SAT_DOSE_FACTOR_MIN : f > SAT_DOSE_FACTOR_MAX ? SAT_DOSE_FACTOR_MAX : f;
}

/** 壳层容量，颗（SHELL_DEFS 的容量 × techEffect('shellCapacity')）。 */
export function shellCapacity(s: GameState, id: ShellId): number {
  return SHELL_DEFS[id].capacitySats * techEffect(s, 'shellCapacity');
}

/** 壳层利用率 = 在轨颗数 / 容量。 */
export function shellUtilization(s: GameState, id: ShellId): number {
  const cap = shellCapacity(s, id);
  return cap > 0 ? s.orbital.shells[id].sats / cap : 0;
}

/**
 * 壳层的碰撞级联年风险（1/年）= KESSLER_RATE_PER_YEAR × 利用率² × (1 + 碎片指数) × techEffect('kesslerRisk')；
 * 利用率不超过警戒线 KESSLER_WARN_UTILIZATION 时为 0（不判级联）。界面按它给文字档位，不显示精确概率。
 */
export function kesslerHazardPerYear(s: GameState, id: ShellId): number {
  const u = shellUtilization(s, id);
  if (!(u > KESSLER_WARN_UTILIZATION)) return 0;
  return KESSLER_RATE_PER_YEAR * u * u * (1 + s.orbital.shells[id].debrisIndex) * techEffect(s, 'kesslerRisk');
}

export function initOrbital(_ctx: InitContext): OrbitalState {
  // 默认设计：AI1（质量拆分见 ai1Breakdown）。
  const design: SatDesign = {
    panelShare: AI1.panelShare, radiatorShare: AI1.radiatorShare, computeShare: AI1.computeShare,
    massKg: AI1.massKg,
    distanceAU: 1,
    shell: 'sso',
    sizeClass: 'ai1',
  };
  return {
    design,
    productionPerYear: 0,
    lineCapacityPerYear: 0,
    buildProgress: 0,
    manifest: [],
    cohorts: [],
    nextCohortId: 1,
    // START 的在轨算力是 0 W（还没有算力卫星），所以开局没有造好的、待发射的或在轨的卫星质量。
    cumBuiltKg: 0,
    cumRemovedKg: 0,
    satsBuilt: 0,
    stagedChipW: 0,
    buildRateSmooth: 0,
    idleReminderSent: false,
    metrics: {
      satellites: 0, massKg: 0, powerW: 0, heatW: 0, chipW: 0, effectiveW: 0, flops: 0, backhaulBps: 0, sellableFlops: 0, specificPowerWPerKg: 0,
      availability: 1,
    },
    shells: { sso: { sats: 0, debrisIndex: 0 }, dawnDusk: { sats: 0, debrisIndex: 0 } },
    kessler: { cascadeActive: false, untilDay: -1, lossRatePerYear: 0, shell: null },
    cumRemovedMoonKg: 0,
    held: [],
    stagedSpaceChipW: 0,
    stormSafeUntilDay: -1,
    pressure: makePressure(),
    depot: initDepot(),
    growth: initGrowth(),
    sps: initSps(),
    massDay: initMassDay(),
  };
}

/** （M4-K）空的物料仓（开局与第 4 版存档迁移共用）。 */
export function initDepot(): OrbitalDepot {
  return {
    panelKg: 0, radiatorKg: 0, structureKg: 0, kits: [], scrappedKg: 0, perKitKg: { panel: 0, radiator: 0, structure: 0 },
    wantKg: { panel: 0, radiator: 0, structure: 0 },
  };
}

/** （M4-L）massDay 的初值：没有记录（开局与第 4 版存档迁移共用；阶段一、二一直停在这里）。 */
export function initMassDay(): MassDay {
  return { day: -1, earthKg: 0, moonKg: 0 };
}

function emptyGrowthSample(): GrowthSample {
  return { day: -1, powerW: 0, panelKgPerYear: 0, radiatorKgPerYear: 0, structureKgPerYear: 0, optimusPerYear: 0 };
}

/** （M4-K）I-6 参照的初值：没有记录（开局与第 4 版存档迁移共用；阶段一一直停在这里）。 */
export function initGrowth(): GrowthRef {
  return { prev: emptyGrowthSample(), cur: emptyGrowthSample(), addedW: 0, pendingAddedW: 0 };
}

/** 重算 metrics 和各壳层颗数（不分配内存）。有效功率和算力乘出力系数 metrics.availability。 */
export function summarizeOrbital(o: OrbitalState): void {
  let n = 0, m = 0, p = 0, h = 0, c = 0, e = 0, f = 0;
  const sh = o.shells;
  sh.sso.sats = 0; sh.dawnDusk.sats = 0;
  for (let i = 0; i < o.cohorts.length; i++) {
    const k = o.cohorts[i], x = k.spec, cnt = k.count;
    const ew = specEffectiveW(x);
    n += cnt; m += cnt * x.massKg; p += cnt * x.powerW; h += cnt * x.heatW; c += cnt * x.chipW;
    e += cnt * ew; f += cnt * ew * x.flopsPerJ;
    sh[k.shell].sats += cnt;
  }
  const mt = o.metrics, av = mt.availability;
  mt.satellites = n; mt.massKg = m; mt.powerW = p; mt.heatW = h; mt.chipW = c; mt.effectiveW = e * av; mt.flops = f * av;
  mt.specificPowerWPerKg = m > 0 ? e / m : 0;
  // M4-F：回传带宽允许卖出的算力（backhaulBps 由 stepOrbital 每天写；阶段一为 0，这里得 0）。
  const sell = mt.backhaulBps / BACKHAUL_BITS_PER_FLOP;
  mt.sellableFlops = sell < mt.flops ? sell : mt.flops;
}

/**
 * （M4-F）回传带宽，bit/s：阶段 ≥ 2 = BACKHAUL_NETWORK_SHARE × Starlink 全网下行容量（companies.starlinkCapacityBps，发 V3 加容量）
 * × techEffect('starlinkCapacity')（v3Laser、meshRouting、phasedArrayV4、orbitalBackhaul 等节点）；阶段一为 0（不限制销售）。
 */
export function backhaulCapacityBps(s: GameState): number {
  if (s.phase.current < 2) return 0;
  return BACKHAUL_NETWORK_SHARE * starlinkCapacityBps(s.companies.starlink) * techEffect(s, 'starlinkCapacity');
}

/** 造好还没入轨的卫星质量合计（manifest + held），kg。 */
export function manifestKg(o: OrbitalState): number {
  let m = 0;
  for (let i = 0; i < o.manifest.length; i++) m += o.manifest[i].count * o.manifest[i].spec.massKg;
  for (let i = 0; i < o.held.length; i++) m += o.held[i].count * o.held[i].spec.massKg;
  return m;
}

/** 扣下（暂停交付或到了硬上限）的卫星颗数。 */
export function heldCount(o: OrbitalState): number {
  let n = 0;
  for (let i = 0; i < o.held.length; i++) n += o.held[i].count;
  return n;
}

/** （M4-K）物料仓里等装配的计算套件：颗数。 */
export function depotKitCount(o: OrbitalState): number {
  let n = 0;
  for (let i = 0; i < o.depot.kits.length; i++) n += o.depot.kits[i].count;
  return n;
}

/** （M4-K）物料仓里等装配的计算套件：质量（地球发射的），kg。 */
export function depotKitsKg(o: OrbitalState): number {
  let m = 0;
  for (let i = 0; i < o.depot.kits.length; i++) m += o.depot.kits[i].count * o.depot.kits[i].spec.massKg;
  return m;
}

/** （M4-K）物料仓里的月面物料合计，kg。 */
export function depotMaterialKg(o: OrbitalState): number {
  const d = o.depot;
  return d.panelKg + d.radiatorKg + d.structureKg;
}

/** （M4-K）月面装配的在轨卫星（source = 'moon'）的合计：颗数、整星质量、其中的月面物料、发电、有效功率（不乘出力系数）。分配内存，界面与报告用。 */
export function moonCohortTotals(o: OrbitalState): { satellites: number; massKg: number; moonKg: number; powerW: number; effectiveW: number } {
  let n = 0, m = 0, mm = 0, p = 0, e = 0;
  for (let i = 0; i < o.cohorts.length; i++) {
    const k = o.cohorts[i];
    if (k.source !== 'moon') continue;
    const x = k.spec;
    n += k.count; m += k.count * x.massKg; mm += k.count * (x.massKg - x.earthKg); p += k.count * x.powerW; e += k.count * specEffectiveW(x);
  }
  return { satellites: n, massKg: m, moonKg: mm, powerW: p, effectiveW: e };
}

/** （M4-K）在途（manifest、held）与在仓（depot.kits）的计算套件装配时要的月面物料，kg（累加到 out 上）。 */
function addKitNeed(list: ManifestItem[], out: MoonKg): void {
  for (let i = 0; i < list.length; i++) {
    const m = list[i], x = m.spec;
    if (!x.kit) continue;
    out.panel += m.count * x.panelKg;
    out.radiator += m.count * x.radiatorKg;
    out.structure += m.count * kitStructureKg(x);
  }
}

/** （M4-K）在途与在仓的计算套件预订的月面物料，kg（分配一个小对象）。 */
export function kitMaterialNeed(o: OrbitalState): MoonKg {
  const need: MoonKg = { panel: 0, radiator: 0, structure: 0 };
  addKitNeed(o.manifest, need);
  addKitNeed(o.held, need);
  addKitNeed(o.depot.kits, need);
  return need;
}

// ============================================================================
// 每日步进与行动
// ============================================================================

// ---------------------------------------------------------------- 平台成本（纯函数）

/**
 * 第一颗卫星的每瓦平台成本，美元/W（2.5）：起点时在轨每瓦造价 = 地面每瓦造价 × spaceComputeCostRatio，
 * 减去芯片每瓦价和起点入轨成本摊到每瓦的部分（入轨每 kg 成本 / 整星比功率）。约 114 美元/W。
 */
export function satBusFirstCostPerW(): number {
  const W = START.world;
  return W.spaceComputeCostRatio.value * W.dataCenterCostPerWatt.value
    - chipPriceStartUsdPerW()
    - START.spacex.starshipCostPerKg.value / START.engineering.satelliteSpecificPowerStart.value;
}

/** 第一颗卫星的平台成本，美元/kg（整星质量）= 每瓦平台成本 × 起点整星比功率。 */
export function satBusFirstCostPerKg(): number {
  return satBusFirstCostPerW() * START.engineering.satelliteSpecificPowerStart.value;
}

/** Wright 定律的指数 log2(1 − 学习率)（负数）。 */
export function wrightExponent(learningRate: number): number {
  return Math.log2(1 - learningRate);
}

/** 第 n 颗（从 1 起）卫星的平台成本，美元：c1（每 kg）× 整星质量 × n^log2(1 − 学习率)。 */
export function satBusCostUsd(
  massKg: number, n: number, firstCostPerKg: number = satBusFirstCostPerKg(), learningRate: number = SAT_BUS_LEARNING_RATE,
): number {
  return firstCostPerKg * massKg * Math.pow(Math.max(1, n), wrightExponent(learningRate));
}

/**
 * 在轨每瓦造价（芯片 + 平台 + 入轨摊销，physics.orbitalComputeCostPerW）降到地面每瓦造价所需的累计造星数。
 * 入轨成本太高、永远到不了时返回 Infinity（只用于自检和界面提示，不进状态）。
 */
export function satsToGroundParity(launchUsdPerKg: number, learningRate: number = SAT_BUS_LEARNING_RATE): number {
  const sigma = START.engineering.satelliteSpecificPowerStart.value;
  const ground = START.world.dataCenterCostPerWatt.value;
  const busNeeded = ground - orbitalComputeCostPerW({ chipCostPerW: chipPriceStartUsdPerW(), busCostPerW: 0, launchCostPerKg: launchUsdPerKg, specificPowerWPerKg: sigma });
  if (!(busNeeded > 0)) return Number.POSITIVE_INFINITY;
  return Math.pow(busNeeded / satBusFirstCostPerW(), 1 / wrightExponent(learningRate));
}

// ---------------------------------------------------------------- 内部

/**
 * 当前设计的单星芯片功率，W（与 satSpec 的算法逐位相同，但不分配内存）：计算载荷质量 × 计算载荷比功率，
 * 比功率含科技效果 satComputeWPerKg（与 currentSatTech 同一个乘法顺序）；平台占比按规格档。
 */
function designChipW(s: GameState): number {
  const d = s.orbital.design;
  const busKg = d.massKg * busShareOf(d.sizeClass);
  const rest = d.massKg - busKg;
  return rest * d.computeShare * (START.engineering.computePayloadSpecificPower.value * techEffect(s, 'satComputeWPerKg'));
}

/**
 * 同结构（能效 flopsPerJ 和空间级份额不算结构：合并时加权）。壳层算结构。M4-K：地球部分 earthKg 与“是不是计算套件”也算结构
 * （地球整星的 earthKg 恒等于 massKg、kit 恒为 false，所以阶段一的合并不变）。M4-L：“是不是 SPS”也算（地球整星与计算套件都不带
 * 这个键，undefined === undefined，合并不变）。
 */
function sameStructure(a: SatSpec, b: SatSpec): boolean {
  return a.massKg === b.massKg && a.panelKg === b.panelKg && a.radiatorKg === b.radiatorKg && a.computeKg === b.computeKg
    && a.busKg === b.busKg && a.powerW === b.powerW && a.heatW === b.heatW && a.chipW === b.chipW
    && a.radiatorTempK === b.radiatorTempK && a.linkBps === b.linkBps && a.radiationRadPerYear === b.radiationRadPerYear
    && a.shell === b.shell && a.earthKg === b.earthKg && a.kit === b.kit && a.sps === b.sps;
}

/** 把 count 颗 spec 并进同结构的 into（能效、空间级份额按颗数加权；默认情形份额都是 0，不做运算）。 */
function mergeItem(into: ManifestItem, count: number, spec: SatSpec): void {
  const n = into.count + count;
  into.spec.flopsPerJ = (into.spec.flopsPerJ * into.count + spec.flopsPerJ * count) / n;
  if (into.spec.spaceGradeShare !== spec.spaceGradeShare) {
    into.spec.spaceGradeShare = (into.spec.spaceGradeShare * into.count + spec.spaceGradeShare * count) / n;
  }
  into.count = n;
}

/**
 * （M4-L）把一组套件（计算套件或 SPS 套件）排进 manifest：插在第一颗整星前面（套件前缀的末尾），与前一项同结构就合并。所以套件之间
 * 按造好的先后，整体排在整星前面先上火箭。item 的 spec 归清单所有。
 */
function insertKit(o: OrbitalState, item: ManifestItem): void {
  const m = o.manifest;
  let i = 0;
  while (i < m.length && m[i].spec.kit) i++;
  const prev = i > 0 ? m[i - 1] : null;
  if (prev !== null && sameStructure(prev.spec, item.spec)) mergeItem(prev, item.count, item.spec);
  else m.splice(i, 0, item);
}

/** 造好一颗进 manifest（与最后一项同结构就合并，能效按颗数加权）。M4-L：计算套件改走 insertKit（排在整星前面）。 */
function pushManifest(o: OrbitalState, spec: SatSpec): void {
  if (spec.kit) { insertKit(o, { count: 1, spec }); return; }
  const last = o.manifest.length > 0 ? o.manifest[o.manifest.length - 1] : null;
  if (last !== null && sameStructure(last.spec, spec)) {
    last.spec.flopsPerJ = (last.spec.flopsPerJ * last.count + spec.flopsPerJ) / (last.count + 1);
    if (last.spec.spaceGradeShare !== spec.spaceGradeShare) {
      last.spec.spaceGradeShare = (last.spec.spaceGradeShare * last.count + spec.spaceGradeShare) / (last.count + 1);
    }
    last.count += 1;
  } else {
    o.manifest.push({ count: 1, spec });
  }
}

/** 往清单（manifest 或 held）末尾追加一组；与最后一项同结构就合并。item 的 spec 归清单所有。 */
function appendItem(list: ManifestItem[], item: ManifestItem): void {
  const last = list.length > 0 ? list[list.length - 1] : null;
  if (last !== null && sameStructure(last.spec, item.spec)) mergeItem(last, item.count, item.spec);
  else list.push(item);
}

/**
 * 移除质量记账（批次 k 移除 count 颗）：地球来源全记进 cumRemovedKg；月球来源（月面装配）按 earthKg 拆成两份——套件那部分记进
 * cumRemovedKg（地球链），其余月面物料记进 cumRemovedMoonKg（月球链）。M4-K 改正：原来把月球来源的整星质量全记到月球侧。
 */
function addRemoved(o: OrbitalState, k: Cohort, count: number): void {
  const x = k.spec;
  if (k.source === 'earth') o.cumRemovedKg += count * x.massKg;
  else {
    o.cumRemovedKg += count * x.earthKg;
    o.cumRemovedMoonKg += count * (x.massKg - x.earthKg);
  }
}

/**
 * 并入在轨批次：并进同来源、同壳层的最后一个批次（同结构才并；能效、空间级份额、累计剂量按颗数加权），否则新开一个批次
 * （累计剂量从 0 起）。批次数超过 MAX_COHORTS 时合并最旧的（mergeOldestCohorts）。地球发射的卫星由入轨记账调用；
 * 月面装配的批次（实现包 K）传 source = 'moon'，质量链各自记账。
 * M4-K：阶段 ≥ 2 时把入轨的发电记进 growth.pendingAddedW（I-6 的白名单：交付与装配是一次性跃升）。
 */
export function addCohort(s: GameState, count: number, spec: SatSpec, source: MassSource = 'earth'): void {
  const o = s.orbital;
  if (o.cohorts.length === 0) {
    logEvent(s, 'orbital', `第一批算力卫星入轨：${+count.toFixed(1)} 颗，每颗有效功率 ${Math.round(specEffectiveW(spec) / 1e3)} kW`, 'good');
  }
  if (s.phase.current >= 2) o.growth.pendingAddedW += count * spec.powerW;
  const shell = spec.shell;
  let last: Cohort | null = null;
  for (let i = o.cohorts.length - 1; i >= 0; i--) {
    const k = o.cohorts[i];
    if (k.source === source && k.shell === shell) { last = k; break; }
  }
  if (last !== null && sameStructure(last.spec, spec)) {
    const n = last.count + count;
    last.spec.flopsPerJ = (last.spec.flopsPerJ * last.count + spec.flopsPerJ * count) / n;
    if (last.spec.spaceGradeShare !== spec.spaceGradeShare) {
      last.spec.spaceGradeShare = (last.spec.spaceGradeShare * last.count + spec.spaceGradeShare * count) / n;
    }
    if (last.cumDoseRad !== 0) last.cumDoseRad = (last.cumDoseRad * last.count) / n;
    last.count = n;
  } else {
    o.cohorts.push({ id: `c${o.nextCohortId++}`, count, spec: { ...spec }, launchedDay: s.day, source, shell, cumDoseRad: 0 });
    if (o.cohorts.length > MAX_COHORTS) mergeOldestCohorts(o);
  }
}

/**
 * 批次数超过 MAX_COHORTS：把最旧的批次和它之后第一个同来源、同壳层的批次合并（守恒规则见文件头），直到不超过上限。
 * 来源 × 壳层最多 4 种组合，超过 4 个批次就一定有可并的一对。不分配内存。
 */
function mergeOldestCohorts(o: OrbitalState): void {
  const ks = o.cohorts;
  while (ks.length > MAX_COHORTS) {
    let done = false;
    for (let i = 0; i < ks.length - 1 && !done; i++) {
      const a = ks[i];
      for (let j = i + 1; j < ks.length; j++) {
        const b = ks[j];
        if (b.source !== a.source || b.shell !== a.shell) continue;
        mergeCohortInto(a, b);
        for (let t = j; t < ks.length - 1; t++) ks[t] = ks[t + 1];
        ks.length -= 1;
        done = true;
        break;
      }
    }
    if (!done) return;
  }
}

/** 把批次 b 并进更旧的批次 a（同来源、同壳层；规格可以不同）。a 保留 id 和入轨日。 */
function mergeCohortInto(a: Cohort, b: Cohort): void {
  const x = a.spec, y = b.spec;
  const na = a.count, nb = b.count, n = na + nb;
  if (!(n > 0)) return; // 两批都已退化到 0：留 a 原样（b 被丢掉，质量也是 0）
  const ea = specEffectiveW(x), eb = specEffectiveW(y);
  const eSum = na * ea + nb * eb;
  const fSum = na * ea * x.flopsPerJ + nb * eb * y.flopsPerJ;
  const rSum = na * x.radiationRadPerYear + nb * y.radiationRadPerYear;
  const rsSum = na * x.radiationRadPerYear * x.spaceGradeShare + nb * y.radiationRadPerYear * y.spaceGradeShare;
  const shareCount = (na * x.spaceGradeShare + nb * y.spaceGradeShare) / n;
  const fpjCount = (na * x.flopsPerJ + nb * y.flopsPerJ) / n;
  x.massKg = (na * x.massKg + nb * y.massKg) / n;
  // M4-K：地球部分按颗数平均（Σ 颗数 × earthKg 守恒，月面部分 massKg − earthKg 也就守恒；地球来源两批 earthKg = massKg，结果也相等）
  x.earthKg = (na * x.earthKg + nb * y.earthKg) / n;
  x.panelKg = (na * x.panelKg + nb * y.panelKg) / n;
  x.radiatorKg = (na * x.radiatorKg + nb * y.radiatorKg) / n;
  x.computeKg = (na * x.computeKg + nb * y.computeKg) / n;
  x.busKg = (na * x.busKg + nb * y.busKg) / n;
  x.powerW = (na * x.powerW + nb * y.powerW) / n;
  x.heatW = (na * x.heatW + nb * y.heatW) / n;
  x.chipW = (na * x.chipW + nb * y.chipW) / n;
  x.radiatorTempK = (na * x.radiatorTempK + nb * y.radiatorTempK) / n;
  x.linkBps = (na * x.linkBps + nb * y.linkBps) / n;
  x.radiationRadPerYear = rSum / n;
  x.spaceGradeShare = rSum > 0 ? rsSum / rSum : shareCount;
  x.flopsPerJ = eSum > 0 ? fSum / eSum : fpjCount;
  // 两批约束不同时 min(平均) > 平均(min)：把散热、芯片里较小的一项压到平均有效功率，发电合计不动（阶段三门槛按发电算）。
  const e = eSum / n;
  if (Math.min(x.powerW, x.heatW, x.chipW) > e) {
    if (x.heatW <= x.chipW) x.heatW = e; else x.chipW = e;
  }
  a.cumDoseRad = (na * a.cumDoseRad + nb * b.cumDoseRad) / n;
  a.count = n;
}

/** 从 manifest 头部按质量取出 kg；deliver 为真时并入在轨批次（M4-K：计算套件进物料仓 depot.kits 等装配）。 */
function takeFromManifest(s: GameState, kg: number, deliver: boolean): void {
  const o = s.orbital;
  while (kg > MASS_EPS_KG && o.manifest.length > 0) {
    const item = o.manifest[0];
    const m = item.spec.massKg;
    const itemKg = item.count * m;
    let take: number;
    if (kg >= itemKg * (1 - 1e-12)) { take = item.count; kg -= itemKg; o.manifest.shift(); }
    else { take = kg / m; item.count -= take; kg = 0; }
    if (deliver && take > 0) {
      if (item.spec.kit) appendItem(o.depot.kits, { count: take, spec: { ...item.spec } });
      else addCohort(s, take, item.spec);
    }
  }
}

/** 质量比较的绝对容差，kg（浮点累加误差；远小于一颗卫星）。 */
const MASS_EPS_KG = 1e-6;

/**
 * 试着造一颗：凑芯片（记下其中空间级的部分）、付平台成本。成功返回 true。
 * M4-K：free 是物料仓里还没被预订的月面物料，moonKit 是当天的套件规格（都是阶段三才给，否则 null）。free 够装一颗（三类都够）
 * 就造计算套件——平台钱按套件质量付，并从 free 里预订这颗要的物料；不够就造整星。芯片两种都一样（同一设计的计算载荷）。
 */
function tryBuildOne(s: GameState, free: MoonKg | null, moonKit: SatSpec | null): boolean {
  const o = s.orbital;
  const need = designChipW(s);
  if (o.stagedChipW < need) {
    const spaceBefore = s.chips.grade.space;
    const got = takeChips(s, 'orbital', need - o.stagedChipW);
    o.stagedChipW += got;
    // 与芯片包的约定：takeChips('orbital') 先扣空间级，所以这次领到的里空间级是 min(领之前的空间级库存, got)。
    if (got > 0 && spaceBefore > 0) o.stagedSpaceChipW += spaceBefore < got ? spaceBefore : got;
  }
  if (o.stagedChipW < need * (1 - 1e-12)) return false;
  let kit: SatSpec | null = null;
  if (free !== null && moonKit !== null) {
    const k = moonKit, st = kitStructureKg(k);
    if (free.panel >= k.panelKg && free.radiator >= k.radiatorKg && free.structure >= st) kit = { ...k };
  }
  const bus = satBusCostUsd(kit !== null ? kit.massKg : o.design.massKg, o.satsBuilt + 1) * techEffect(s, 'satBusCost');
  if (!trySpendExact(s, 'spacex', bus, 'orbitalCapex')) return false;
  const spec = kit !== null ? kit : satSpec(o.design, currentSatTech(s));
  if (kit !== null && free !== null) {
    free.panel -= kit.panelKg; free.radiator -= kit.radiatorKg; free.structure -= kitStructureKg(kit);
  }
  spec.flopsPerJ = s.chips.inventoryFlopsPerJ;
  if (o.stagedSpaceChipW > 0) {
    const share = o.stagedSpaceChipW >= o.stagedChipW ? 1 : o.stagedSpaceChipW / o.stagedChipW;
    spec.spaceGradeShare = share;
    o.stagedSpaceChipW = Math.max(0, o.stagedSpaceChipW - need * share);
  }
  o.stagedChipW = Math.max(0, o.stagedChipW - need);
  if (o.stagedSpaceChipW > o.stagedChipW) o.stagedSpaceChipW = o.stagedChipW;
  o.satsBuilt++;
  o.cumBuiltKg += spec.massKg;
  pushManifest(o, spec);
  return true;
}

/** 产线完工：加产能；年产目标没被调低过时跟到新上限。 */
function applyCompletions(s: GameState): void {
  const ids = s.projects.completedToday;
  if (ids.length === 0) return;
  const o = s.orbital;
  for (let k = 0; k < ids.length; k++) {
    const p = s.projects.list.find((x) => x.id === ids[k]);
    if (!p || p.template !== 'satelliteLine') continue;
    const following = o.productionPerYear >= o.lineCapacityPerYear;
    o.lineCapacityPerYear += p.size;
    if (following && o.productionPerYear < o.lineCapacityPerYear) o.productionPerYear = o.lineCapacityPerYear;
    logEvent(s, 'orbital', `卫星产线扩产 ${Math.round(p.size)} 颗/年，产能合计 ${Math.round(o.lineCapacityPerYear)} 颗/年；年产目标 ${Math.round(o.productionPerYear)} 颗`, 'good');
  }
}

/** FCC 部署期限（游戏日）与要求的在轨颗数比例。 */
const FCC = START.spacex;
const FCC_DEADLINES: readonly { day: number; fraction: number; label: string }[] = [
  { day: isoToDay(FCC.fccFirstSatelliteDeadline.value), fraction: 0, label: '首星入轨' },
  { day: isoToDay(FCC.fccDeploy10pctDeadline.value), fraction: FCC.fccDeploy10pctFraction.value, label: `部署 ${Math.round(FCC.fccDeploy10pctFraction.value * 100)}%` },
  { day: isoToDay(FCC.fccDeploy50pctDeadline.value), fraction: FCC.fccDeploy50pctFraction.value, label: `部署 ${Math.round(FCC.fccDeploy50pctFraction.value * 100)}%` },
  { day: isoToDay(FCC.fccDeployAllDeadline.value), fraction: 1, label: '全部部署' },
];

function checkFcc(s: GameState): void {
  for (let i = 0; i < FCC_DEADLINES.length; i++) {
    const d = FCC_DEADLINES[i];
    const warn = s.day === d.day - FCC_WARN_LEAD_DAYS;
    if (!warn && s.day !== d.day) continue;
    // 首星：至少 1 颗在轨；其余：在轨颗数 ≥ 批准数 × 比例。
    const need = d.fraction > 0 ? d.fraction * FCC.fccAuthorizedSatellites.value : 1;
    const have = s.orbital.metrics.satellites;
    if (have >= need) continue;
    const text = warn
      ? `FCC 期限提醒：${formatGameDate(d.day)} 前要${d.label}（${Math.round(need)} 颗），现在在轨 ${Math.floor(have)} 颗`
      : `FCC 期限已过：没有在 ${formatGameDate(d.day)} 前${d.label}（要 ${Math.round(need)} 颗，在轨 ${Math.floor(have)} 颗），未用的轨道许可面临收回`;
    logEvent(s, 'orbital', text, 'bad');
  }
}

// ---------------------------------------------------------------- 阶段二：壳层、级联、风暴（内部）

/** 另一个壳层。 */
function otherShell(id: ShellId): ShellId {
  return id === 'sso' ? 'dawnDusk' : 'sso';
}

/** 碎片指数每天的衰减倍数（按壳层的半衰期）。 */
const DEBRIS_DAILY_FACTOR: Readonly<Record<ShellId, number>> = {
  sso: Math.pow(0.5, 1 / (SHELL_DEFS.sso.debrisHalfLifeYears * DAYS_PER_YEAR)),
  dawnDusk: Math.pow(0.5, 1 / (SHELL_DEFS.dawnDusk.debrisHalfLifeYears * DAYS_PER_YEAR)),
};

/** 年风险 → 一周内发生的概率。 */
function weekChanceP(perYear: number): number {
  return 1 - Math.exp(-perYear * (DAYS_PER_WEEK / DAYS_PER_YEAR));
}

/** 级联到期就结束；否则按当时的利用率重算损失率（退化之前调用）。 */
function updateCascade(s: GameState): void {
  const kz = s.orbital.kessler;
  if (!kz.cascadeActive || kz.shell === null) return;
  if (s.day >= kz.untilDay) {
    logEvent(s, 'orbital', `${SHELL_LABELS[kz.shell]}的碰撞级联平息了，暂停的交付恢复`, 'info');
    kz.cascadeActive = false; kz.untilDay = -1; kz.lossRatePerYear = 0; kz.shell = null;
    return;
  }
  kz.lossRatePerYear = KESSLER_CASCADE_LOSS_PER_YEAR * shellUtilization(s, kz.shell);
}

/** 碎片指数按壳层半衰期衰减（为 0 时不动）。 */
function decayDebris(o: OrbitalState): void {
  for (let i = 0; i < SHELL_IDS.length; i++) {
    const id = SHELL_IDS[i], sh = o.shells[id];
    if (sh.debrisIndex > 0) {
      sh.debrisIndex *= DEBRIS_DAILY_FACTOR[id];
      if (sh.debrisIndex < 1e-9) sh.debrisIndex = 0;
    }
  }
}

function makeKesslerDecision(s: GameState, id: ShellId): DecisionDraft {
  const other = otherShell(id);
  const months = Math.round(KESSLER_CASCADE_DAYS / (DAYS_PER_YEAR / 12));
  const pct = Math.round(s.orbital.kessler.lossRatePerYear * 100);
  return {
    kind: 'kesslerCascade',
    title: `碰撞级联：${SHELL_LABELS[id]}`,
    body: `${SHELL_LABELS[id]}的卫星太密，一次碰撞引出了连锁碎片。接下来约 ${months} 个月，这个壳层的卫星每年额外损失约 ${pct}%`
      + `（随密度变化），发往这里的卫星暂停交付；${SHELL_LABELS[other]}不受影响。`,
    options: [
      { id: 'ride', label: '等它过去', detail: '暂停这个壳层的交付，级联平息后自动恢复。' },
      {
        id: 'deorbit', label: '清出最旧的卫星',
        detail: `让这个壳层最旧的约 ${Math.round(KESSLER_DEORBIT_RESPONSE_SHARE * 100)}% 卫星主动离轨：在轨算力少一些，但密度降下来，级联损失和以后的风险都变小。`,
      },
      {
        id: 'redirect', label: `改投${SHELL_LABELS[other]}`,
        detail: `之后造的卫星和正在等发射的卫星都改投${SHELL_LABELS[other]}，不用等级联平息（规格按新轨道的日照和剂量换算）。`,
      },
    ],
    defaultOptionId: 'ride',
    ref: id,
  };
}

/** 太阳风暴的决策草稿（默认“收拢”）。 */
export function makeSolarStormDecision(): DecisionDraft {
  return {
    kind: 'solarStorm',
    title: '太阳风暴',
    body: '太阳爆发了强烈的日冕物质抛射，一两天后抵达地球：高能粒子会让在轨芯片出现单粒子锁定，强地磁扰动也会加大低轨的大气阻力。',
    options: [
      {
        id: 'safe', label: '收拢',
        detail: `卫星进安全模式 ${SOLAR_STORM_SAFE_DAYS} 天：这几天在轨算力只剩约 ${Math.round((1 - SOLAR_STORM_SAFE_OUTPUT_LOSS) * 100)}%，但不损失卫星。`,
      },
      {
        id: 'ride', label: '照常运行',
        detail: `算力不停，但约 ${Math.round(SOLAR_STORM_RIDE_LOSS_SHARE * 100)}% 的在轨卫星会因单粒子锁定和表面充放电永久损坏。`,
      },
    ],
    defaultOptionId: 'safe',
    ref: null,
  };
}

/** 开始一次级联（只在一个壳层）。 */
function startCascade(s: GameState, id: ShellId): void {
  const o = s.orbital, kz = o.kessler, sh = o.shells[id];
  kz.cascadeActive = true; kz.shell = id; kz.untilDay = s.day + KESSLER_CASCADE_DAYS;
  kz.lossRatePerYear = KESSLER_CASCADE_LOSS_PER_YEAR * shellUtilization(s, id);
  const d = sh.debrisIndex + KESSLER_CASCADE_DEBRIS;
  sh.debrisIndex = d > KESSLER_DEBRIS_MAX ? KESSLER_DEBRIS_MAX : d;
  logEvent(s, 'orbital', `${SHELL_LABELS[id]}发生碰撞级联：这个壳层的卫星加速损失，发往这里的卫星暂停交付`, 'bad');
  openDecision(s, makeKesslerDecision(s, id));
}

/** 每周的在轨风险：碰撞级联（利用率过警戒线的壳层）与太阳风暴。都抽 'orbit' 流。 */
function weeklyOrbitRisks(s: GameState): void {
  const o = s.orbital;
  if (!o.kessler.cascadeActive) {
    for (let i = 0; i < SHELL_IDS.length; i++) {
      const id = SHELL_IDS[i];
      const h = kesslerHazardPerYear(s, id);
      if (h > 0 && chance(s.rng, 'orbit', weekChanceP(h))) { startCascade(s, id); break; }
    }
  }
  if (o.metrics.satellites > 0 && s.day >= o.stormSafeUntilDay && chance(s.rng, 'orbit', weekChanceP(SOLAR_STORM_P_PER_YEAR))) {
    stormHit(s);
  }
}

/**
 * 地球轨道太阳风暴抽中之后（M5 二波 DEN 续，调度方）：阶段 < LATE_DECISION_PHASE 照旧每次都开决策（与 M4 逐位相同）。
 * 阶段 >= LATE_DECISION_PHASE 起与水星耀斑共用同一个限频（events.lastStormDecisionDay、FLARE_MIN_GAP_MINUTES）：距上一次弹出
 * 风暴决策（任一种）不到这个窗口、或已有一个风暴决策在等，就不弹，直接按默认选项“收拢”自动处理、只记日志。
 */
export function stormHit(s: GameState): void {
  const o = s.orbital;
  if (s.phase.current < LATE_DECISION_PHASE) { openDecision(s, makeSolarStormDecision()); return; }
  const gap = daysForMinutes(FLARE_MIN_GAP_MINUTES, s.phase.current, s.replication.paceScale);
  const last = lastStormDecisionDay(s.events);
  if ((last === null || s.day - last >= gap) && !decisionOfKindWaiting(s, 'solarStorm')) {
    markStormDecisionDay(s.events, s.day);
    openDecision(s, makeSolarStormDecision());
    return;
  }
  o.stormSafeUntilDay = s.day + SOLAR_STORM_SAFE_DAYS;
  logEvent(s, 'orbital', `太阳风暴（来不及问，按常设应对“收拢”自动处理）：卫星进安全模式 ${SOLAR_STORM_SAFE_DAYS} 天`, 'info');
}

/**
 * 按壳层扣下 / 放回待发射卫星（阶段 ≥ 2 每天收盘、以及改投壳层后调用）：暂停交付的壳层一颗不留在 manifest；其余壳层 manifest 里
 * 最多留 floor(容量 × KESSLER_HARD_CAP_SLACK − 在轨颗数 − 物料仓里等装配的套件) 颗，多的从清单尾部移到 held，有空位时从 held 头部按先后放回。
 * （M4-K：在仓的套件已经入轨、装上就是卫星，占位置；正常当天装完，这一项为 0。）
 * M4-L：SPS 套件不在壳层里（GEO），计数与扣放都跳过；放回的计算套件走 insertKit（仍排在整星前面）。阶段一、二没有套件，逐位不变。
 */
export function applyShellHolds(s: GameState): void {
  const o = s.orbital;
  for (let si = 0; si < SHELL_IDS.length; si++) {
    const id = SHELL_IDS[si];
    const paused = o.kessler.cascadeActive && o.kessler.shell === id;
    let waiting = 0;
    for (let i = 0; i < o.depot.kits.length; i++) {
      const k = o.depot.kits[i];
      if (k.spec.shell === id && k.spec.sps !== true) waiting += k.count;
    }
    let room = paused ? 0 : Math.floor(shellCapacity(s, id) * KESSLER_HARD_CAP_SLACK - o.shells[id].sats - waiting);
    if (!(room > 0)) room = 0;
    let queued = 0;
    for (let i = 0; i < o.manifest.length; i++) {
      const m = o.manifest[i];
      if (m.spec.shell === id && m.spec.sps !== true) queued += m.count;
    }
    if (queued > room) {
      let excess = queued - room;
      const moved: ManifestItem[] = [];
      for (let i = o.manifest.length - 1; i >= 0 && excess > 0; i--) {
        const m = o.manifest[i];
        if (m.spec.shell !== id || m.spec.sps === true) continue;
        if (m.count <= excess) { excess -= m.count; o.manifest.splice(i, 1); moved.push(m); }
        else { m.count -= excess; moved.push({ count: excess, spec: { ...m.spec } }); excess = 0; }
      }
      for (let i = moved.length - 1; i >= 0; i--) appendItem(o.held, moved[i]);
    } else if (o.held.length > 0) {
      let free = room - queued;
      for (let i = 0; i < o.held.length && free > 0;) {
        const h = o.held[i];
        if (h.spec.shell !== id || h.spec.sps === true) { i++; continue; }
        if (h.count <= free) { free -= h.count; o.held.splice(i, 1); returnToManifest(o, h); }
        else { h.count -= free; returnToManifest(o, { count: free, spec: { ...h.spec } }); free = 0; }
      }
    }
  }
}

/** 扣下的放回 manifest：整星排到末尾（原来的行为），套件插在整星前面（M4-L）。 */
function returnToManifest(o: OrbitalState, item: ManifestItem): void {
  if (item.spec.kit) insertKit(o, item);
  else appendItem(o.manifest, item);
}

/** 等发射（manifest 与 held）的 from 壳层卫星改投 to：规格按两个壳层的日照倍数、剂量倍数换算，然后重新扣放。 */
function retargetWaiting(s: GameState, from: ShellId, to: ShellId): void {
  const o = s.orbital;
  const conv = (x: SatSpec): void => {
    if (x.shell !== from || x.sps === true) return; // M4-L：SPS 套件在 GEO，不改投
    x.powerW = (x.powerW / SHELL_DEFS[from].sunGain) * SHELL_DEFS[to].sunGain;
    x.radiationRadPerYear = (x.radiationRadPerYear / SHELL_DEFS[from].doseMul) * SHELL_DEFS[to].doseMul;
    x.shell = to;
  };
  for (const m of o.manifest) conv(m.spec);
  for (const h of o.held) conv(h.spec);
  for (const k of o.depot.kits) conv(k.spec); // M4-K：在仓等装配的套件一起改投
  applyShellHolds(s);
}

/** 移走第 i 个批次（整批离轨）：质量记进移除量。 */
function removeCohortAt(o: OrbitalState, i: number): Cohort {
  const k = o.cohorts[i];
  addRemoved(o, k, k.count);
  o.cohorts.splice(i, 1);
  return k;
}

/** 壳层 id 里最旧的 share 比例的卫星主动离轨（从最旧的批次起，最后一批按颗数部分离轨）。返回离轨颗数。 */
function deorbitOldestShare(s: GameState, id: ShellId, share: number): number {
  const o = s.orbital;
  let target = o.shells[id].sats * share, removed = 0;
  for (let i = 0; i < o.cohorts.length && target > 0;) {
    const k = o.cohorts[i];
    if (k.shell !== id) { i++; continue; }
    if (k.count <= target) { target -= k.count; removed += k.count; removeCohortAt(o, i); }
    else { addRemoved(o, k, target); k.count -= target; removed += target; target = 0; }
  }
  summarizeOrbital(o);
  return removed;
}

/** 太阳风暴“照常运行”：每个批次损失 SOLAR_STORM_RIDE_LOSS_SHARE。 */
function stormLosses(s: GameState): number {
  const o = s.orbital;
  let lost = 0;
  for (let i = 0; i < o.cohorts.length; i++) {
    const k = o.cohorts[i];
    const dc = k.count * SOLAR_STORM_RIDE_LOSS_SHARE;
    k.count -= dc;
    addRemoved(o, k, dc);
    lost += dc;
  }
  summarizeOrbital(o);
  return lost;
}

// ---------------------------------------------------------------- 阶段三：物料仓与装配（内部，M4-K）

/** 装配时浮点尾数的容差（相对颗数）：差这么一点点物料也算够，整组装完（多领的部分不超过舍入误差）。 */
const KIT_DUST = 1e-12;

/** 收下今天投射上来的月面物料（lunar 在 6b 写的发件箱，kg），再装配在仓的套件。返回今天装配进卫星的月面物料，kg（M4-L）。 */
function receiveMoonMaterial(s: GameState): number {
  const dp = s.orbital.depot, to = s.lunar.today.toOrbitKg;
  dp.panelKg += to.panel;
  dp.radiatorKg += to.radiator;
  dp.structureKg += to.structure;
  return dp.kits.length > 0 ? assembleKits(s) : 0;
}

/**
 * 在仓的套件按先后装配：每组装得了的颗数 = min(颗数, 各类物料 / 每颗要的)，计算套件装成 source = 'moon' 的批次（同结构合并），
 * SPS 套件（M4-L）装成 orbital.sps 的在轨批次（sps.addSpsBatch）。物料不够的那组留着等（预订规则保证正常不会发生）。
 * 返回装配进卫星的月面物料合计，kg（M4-L：moonMassShare 的月面一侧）。
 */
function assembleKits(s: GameState): number {
  const o = s.orbital, dp = o.depot, ks = dp.kits;
  let moonKg = 0;
  let i = 0;
  while (i < ks.length) {
    const it = ks[i], x = it.spec;
    const p = x.panelKg, r = x.radiatorKg, st = kitStructureKg(x);
    let n = it.count;
    if (p > 0 && dp.panelKg < n * p) n = dp.panelKg / p;
    if (r > 0 && dp.radiatorKg < n * r) n = dp.radiatorKg / r;
    if (st > 0 && dp.structureKg < n * st) n = dp.structureKg / st;
    if (n >= it.count * (1 - KIT_DUST)) n = it.count;
    if (!(n > 0)) { i++; continue; }
    dp.panelKg = Math.max(0, dp.panelKg - n * p);
    dp.radiatorKg = Math.max(0, dp.radiatorKg - n * r);
    dp.structureKg = Math.max(0, dp.structureKg - n * st);
    const sat = assembledSpec(x);
    moonKg += n * (sat.massKg - sat.earthKg);
    if (x.sps === true) addSpsBatch(s, n, sat); // M4-L：SPS 进 orbital.sps，不进 cohorts
    else {
      let first = true;
      for (let j = 0; j < o.cohorts.length; j++) if (o.cohorts[j].source === 'moon') { first = false; break; }
      if (first) {
        logEvent(s, 'orbital', `第一批月面物料装配的算力卫星入轨：${+n.toFixed(1)} 颗，每颗地球只送 ${+(sat.earthKg / 1e3).toFixed(2)} 吨套件，`
          + `其余 ${+((sat.massKg - sat.earthKg) / 1e3).toFixed(2)} 吨是月面造的太阳翼、散热板和结构`, 'good');
      }
      addCohort(s, n, sat, 'moon');
    }
    if (n === it.count) ks.splice(i, 1);
    else { it.count -= n; i++; }
  }
  return moonKg;
}

/** 物料仓里还没被在途、在仓的套件预订的物料，kg（每天造星前算一次；可以是负数）。 */
function depotFree(o: OrbitalState): MoonKg {
  const need = kitMaterialNeed(o), dp = o.depot;
  need.panel = dp.panelKg - need.panel;
  need.radiator = dp.radiatorKg - need.radiator;
  need.structure = dp.structureKg - need.structure;
  return need;
}

/**
 * 物料仓上限（每天收盘）：每类最多留“在途与在仓套件要的 + 产线 LUNAR_DEPOT_BUFFER_DAYS 天要的（当天的套件规格 k）”，多出来的丢弃
 * （离轨处理），记进 depot.scrappedKg。没有产线（年产 0）时只留套件要的。M4-L：另按 SPS 年建造量留同样天数的 SPS 物料（在途、在仓的
 * SPS 套件已经在 kitMaterialNeed 里）。
 */
function capDepot(s: GameState, perYear: number, k: SatSpec): void {
  const o = s.orbital, dp = o.depot;
  if (!(dp.panelKg + dp.radiatorKg + dp.structureKg > 0)) return;
  const keep = kitMaterialNeed(o);
  if (perYear > 0) {
    const n = (perYear / DAYS_PER_YEAR) * LUNAR_DEPOT_BUFFER_DAYS;
    keep.panel += n * k.panelKg;
    keep.radiator += n * k.radiatorKg;
    keep.structure += n * kitStructureKg(k);
  }
  const spsW = o.sps.buildRateWPerYear;
  if (spsW > 0) {
    // 至少留够一件 SPS 套件的物料：年建造量小、LUNAR_DEPOT_BUFFER_DAYS 天攒不够一件时，丢弃不能让 SPS 永远攒不出一件
    const d = (spsW / DAYS_PER_YEAR) * LUNAR_DEPOT_BUFFER_DAYS;
    const w = d > SPS_MODULE_W ? d : SPS_MODULE_W;
    keep.panel += w * SPS_NEED_PER_W.panel;
    keep.radiator += w * SPS_NEED_PER_W.radiator;
    keep.structure += w * SPS_NEED_PER_W.structure;
  }
  let cut = 0;
  if (dp.panelKg > keep.panel) { cut += dp.panelKg - keep.panel; dp.panelKg = keep.panel; }
  if (dp.radiatorKg > keep.radiator) { cut += dp.radiatorKg - keep.radiator; dp.radiatorKg = keep.radiator; }
  if (dp.structureKg > keep.structure) { cut += dp.structureKg - keep.structure; dp.structureKg = keep.structure; }
  if (cut > 0) dp.scrappedKg += cut;
}

/**
 * 记下当天套件规格要的三类月面物料（depot.perKitKg），以及（M4-L）当天要的物料 depot.wantKg = 卫星产线一天的计算套件 + SPS 年建造量
 * 一天的 SPS 套件（kg/天）。月面投射器第二天按 wantKg 的比例分（为 0 时退回 perKitKg）。
 */
function recordPerKit(dp: OrbitalDepot, k: SatSpec, perYear: number, spsWPerYear: number): void {
  dp.perKitKg.panel = k.panelKg;
  dp.perKitKg.radiator = k.radiatorKg;
  dp.perKitKg.structure = kitStructureKg(k);
  const n = perYear / DAYS_PER_YEAR, w = spsWPerYear / DAYS_PER_YEAR;
  dp.wantKg.panel = n * dp.perKitKg.panel + w * SPS_NEED_PER_W.panel;
  dp.wantKg.radiator = n * dp.perKitKg.radiator + w * SPS_NEED_PER_W.radiator;
  dp.wantKg.structure = n * dp.perKitKg.structure + w * SPS_NEED_PER_W.structure;
}

/**
 * I-6 的参照（阶段 ≥ 2，每天收盘）：prev ← cur、cur ← 今天的五个量；addedW ← 这段时间入轨的发电，pendingAddedW 清零。不分配内存。
 * M4-L：发电 = 在轨卫星发电 + SPS 发电（阶段二时 SPS 为 0）。
 */
function recordGrowth(s: GameState): void {
  const g = s.orbital.growth, a = g.prev, b = g.cur, pl = s.lunar.plants;
  a.day = b.day; a.powerW = b.powerW; a.panelKgPerYear = b.panelKgPerYear; a.radiatorKgPerYear = b.radiatorKgPerYear;
  a.structureKgPerYear = b.structureKgPerYear; a.optimusPerYear = b.optimusPerYear;
  b.day = s.day; b.powerW = s.orbital.metrics.powerW + s.orbital.sps.metrics.generationW;
  b.panelKgPerYear = pl.panelKgPerYear; b.radiatorKgPerYear = pl.radiatorKgPerYear;
  b.structureKgPerYear = pl.structureKgPerYear; b.optimusPerYear = s.optimus.perYear;
  g.addedW = g.pendingAddedW;
  g.pendingAddedW = 0;
}

// ---------------------------------------------------------------- 每日步进

/**
 * 每日在轨算力（tick 顺序 7）：完工效果、入轨记账、（阶段三）收月面物料与装配、退化（含辐射老化、级联损失）、造星（阶段三：整星或套件）、
 * 提醒、阶段二的风险与扣放、（阶段三）物料仓上限、metrics、压力、（阶段 ≥ 2）I-6 的参照。
 */
export function stepOrbital(s: GameState): void {
  const o = s.orbital;
  const p2 = s.phase.current >= 2;
  const p3 = s.phase.current >= LUNAR_PHASE;
  applyCompletions(s);
  if (p3) applySpsCompletions(s); // M4-L：整流天线完工
  // 阶段三：当天的计算套件规格（设计与技术在一天之内不变；造星、物料仓上限、perKitKg 共用）
  const moonKit = p3 ? moonKitSpec(o.design, currentSatTech(s)) : null;

  // 入轨与损失（launch 今天装走的，都从 manifest 头部取；计算套件进物料仓）
  const t = s.launch.today;
  if (t.deliveredKg.orbitalCompute > 0) takeFromManifest(s, t.deliveredKg.orbitalCompute, true);
  if (t.lostKg.orbitalCompute > 0) takeFromManifest(s, t.lostKg.orbitalCompute, false);

  // 阶段三：今天投射上来的月面物料进物料仓，物料够的套件装配成 moon 批次（M4-L：SPS 套件装成 SPS；返回装配进卫星的月面物料）
  const assembledMoonKg = p3 ? receiveMoonMaterial(s) : 0;

  // 级联到期 / 损失率（阶段二）
  if (p2) updateCascade(s);

  // 退化：基础 × 辐射老化倍数 + 级联损失。默认情形超额剂量恰好为 0，走原来的式子（rate 不经任何运算）。
  const rate = SAT_DEGRADATION_PER_YEAR / DAYS_PER_YEAR;
  const kz = o.kessler;
  const cascadeShell = kz.cascadeActive ? kz.shell : null;
  const cascadeRate = kz.lossRatePerYear / DAYS_PER_YEAR;
  for (let i = 0; i < o.cohorts.length; i++) {
    const k = o.cohorts[i], x = k.spec;
    const ex = x.radiationRadPerYear * (1 - x.spaceGradeShare * (1 - CHIP_SPACE_GRADE_DOSE_FACTOR)) - REF_DOSE_RAD_PER_YEAR;
    if (ex !== 0) k.cumDoseRad += ex / DAYS_PER_YEAR;
    let r = rate;
    if (k.cumDoseRad !== 0) r = rate * doseDecayFactor(k.cumDoseRad);
    if (k.shell === cascadeShell) r += cascadeRate;
    const dc = k.count * r;
    k.count -= dc;
    // 移除记账（同 addRemoved，内联免函数调用）：月球来源按 earthKg 拆成地球、月面两份
    if (k.source === 'earth') o.cumRemovedKg += dc * x.massKg;
    else { o.cumRemovedKg += dc * x.earthKg; o.cumRemovedMoonKg += dc * (x.massKg - x.earthKg); }
  }
  if (p3) ageSps(s); // M4-L：在轨 SPS 的太阳阵退化与 GEO 碰撞

  // 阶段三：物料仓里没被预订的物料（M4-L：先给 SPS 套件预订，剩下的给计算套件；理由见 sps.ts 文件头）
  let free: MoonKg | null = null;
  if (moonKit !== null) {
    free = depotFree(o);
    buildSpsKits(s, free, insertKit);
  }

  // 造星（阶段三：物料仓里没被预订的物料够一颗就造计算套件，否则造整星）
  const perYear = o.productionPerYear < o.lineCapacityPerYear ? o.productionPerYear : o.lineCapacityPerYear;
  let built = 0;
  if (perYear > 0) {
    const daily = perYear / DAYS_PER_YEAR;
    o.buildProgress += daily;
    const f = moonKit !== null && o.buildProgress >= 1 ? free : null;
    while (o.buildProgress >= 1 && tryBuildOne(s, f, moonKit)) { o.buildProgress -= 1; built++; }
    if (o.buildProgress > 1) o.buildProgress = 1; // 停工时最多攒一颗，恢复后不集中补造
  }
  o.buildRateSmooth += (built * DAYS_PER_YEAR - o.buildRateSmooth) / ORBITAL_BUILD_SMOOTH_DAYS;

  // 等发射却没有运力份额的提醒
  if (o.manifest.length > 0 && s.launch.manifest.orbitalCompute <= 0) {
    if (!o.idleReminderSent) {
      o.idleReminderSent = true;
      // M4-L：SPS 套件也排在这条清单里，分开说（没有 SPS 套件时文字与原来相同）
      let k = 0;
      for (let i = 0; i < o.manifest.length; i++) if (o.manifest[i].spec.sps === true) k += o.manifest[i].count;
      const sats = `${Math.round(manifestCount(o) - k)} 颗算力卫星${k > 0 ? `和 ${Math.round(k)} 件 SPS 发射机套件` : ''}`;
      logEvent(s, 'orbital', `有 ${sats}在等发射，但发射计划里给算力卫星的运力份额是 0`, 'bad');
    }
  } else if (o.idleReminderSent) o.idleReminderSent = false;

  checkFcc(s);

  // 阶段二：碎片衰减、每周的级联与风暴、按壳层扣放待发射卫星
  if (p2) {
    decayDebris(o);
    if (isWorldStepDay(s.day)) weeklyOrbitRisks(s);
    applyShellHolds(s);
  }
  o.metrics.availability = p2 && s.day < o.stormSafeUntilDay ? 1 - SOLAR_STORM_SAFE_OUTPUT_LOSS : 1;
  o.metrics.backhaulBps = backhaulCapacityBps(s); // M4-F（阶段一为 0）

  // 阶段三：物料仓上限（多的丢弃）；记下每颗套件要的物料（月面投射器第二天按它的比例分配）
  if (moonKit !== null) {
    capDepot(s, perYear, moonKit);
    recordPerKit(o.depot, moonKit, perYear, o.sps.buildRateWPerYear);
  }

  summarizeOrbital(o);
  const chipW = designChipW(s);
  o.pressure.demand = perYear * chipW;
  o.pressure.supply = o.buildRateSmooth * chipW;

  // 阶段三：SPS 的读数、送电与售电（M4-L）
  if (p3) stepSpsPower(s);

  // 阶段 ≥ 2：I-6 的参照（不变量检查时的“昨天”）
  if (p2) recordGrowth(s);

  // 阶段三：今天入轨的地球质量与装配进卫星的月面物料（M4-L：lunar 第二天把它记进 moonMassShare 的窗口）
  if (p3) {
    const md = o.massDay;
    md.day = s.day;
    md.earthKg = t.deliveredKg.orbitalCompute;
    md.moonKg = assembledMoonKg;
  }
}

/** 待发射的颗数（manifest；扣下的见 heldCount）。 */
export function manifestCount(o: OrbitalState): number {
  let n = 0;
  for (let i = 0; i < o.manifest.length; i++) n += o.manifest[i].count;
  return n;
}

const PHASE2_BLOCKED = (what: string): ActionResult => ({ ok: false, code: 'blocked', message: `要到阶段二才能${what}` });

export function handleOrbitalAction(s: GameState, a: OrbitalAction): ActionResult {
  switch (a.type) {
    case 'setSatelliteDesign': {
      const { panelShare: p, radiatorShare: r, computeShare: c } = a;
      if (p < SAT_MIN_SHARE || r < SAT_MIN_SHARE || c < SAT_MIN_SHARE) {
        return { ok: false, code: 'invalid', message: `每一项至少占 ${Math.round(SAT_MIN_SHARE * 100)}%` };
      }
      if (Math.abs(p + r + c - 1) > 1e-6) return { ok: false, code: 'invalid', message: '三项份额之和必须是 100%' };
      const d = s.orbital.design;
      d.panelShare = p; d.radiatorShare = r; d.computeShare = c;
      return { ok: true };
    }
    case 'setSatelliteProduction': {
      s.orbital.productionPerYear = a.perYear;
      return { ok: true };
    }
    // ---- M4-A：阶段二起开放 ----
    case 'setSatelliteShell': {
      if (s.phase.current < 2) return PHASE2_BLOCKED('换轨道壳层（阶段一只用太阳同步轨道）');
      s.orbital.design.shell = a.shell;
      return { ok: true };
    }
    case 'setSatelliteSizeClass': {
      if (s.phase.current < 2) return PHASE2_BLOCKED('换卫星规格（阶段一只造 AI1）');
      const d = s.orbital.design;
      d.sizeClass = a.sizeClass;
      d.massKg = sizeClassMassKg(a.sizeClass);
      return { ok: true };
    }
    case 'deorbitCohort': {
      if (s.phase.current < 2) return PHASE2_BLOCKED('主动离轨');
      const o = s.orbital;
      const i = o.cohorts.findIndex((k) => k.id === a.cohortId);
      if (i < 0) return { ok: false, code: 'notFound', message: '没有这个在轨批次' };
      const k = removeCohortAt(o, i);
      summarizeOrbital(o);
      logEvent(s, 'orbital', `批次 ${k.id}（${SHELL_LABELS[k.shell]}）的 ${Math.round(k.count)} 颗卫星主动离轨`, 'info');
      return { ok: true };
    }
    // ---- M4-L：阶段三起开放 ----
    case 'setSpsBuildRate': return setSpsBuildRate(s, a.wPerYear);
  }
}

/**
 * 'kesslerCascade'、'solarStorm' 决策（选项见 makeKesslerDecision、makeSolarStormDecision）。默认选项（'ride'、'safe'）总能成功。
 * 认不出的选项或引用（例如别的种类的决策）什么也不做、返回成功。
 */
export function resolveOrbitalDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  const o = s.orbital;
  if (d.kind === 'kesslerCascade') {
    const id = d.ref;
    if (id !== 'sso' && id !== 'dawnDusk') return { ok: true };
    if (optionId === 'deorbit') {
      const n = deorbitOldestShare(s, id, KESSLER_DEORBIT_RESPONSE_SHARE);
      logEvent(s, 'orbital', `${SHELL_LABELS[id]}最旧的 ${Math.round(n)} 颗卫星主动离轨，降低密度`, 'info');
    } else if (optionId === 'redirect') {
      const to = otherShell(id);
      o.design.shell = to;
      retargetWaiting(s, id, to);
      logEvent(s, 'orbital', `之后的卫星和等发射的卫星改投${SHELL_LABELS[to]}`, 'info');
    }
    return { ok: true };
  }
  if (d.kind === 'solarStorm') {
    // M5 B5：阶段五水星轨道的耀斑（同一个决策种类，ref = SWARM_FLARE_REF），交给 swarm.ts 处理
    if (d.ref === SWARM_FLARE_REF) return resolveSwarmFlare(s, optionId);
    if (optionId === 'safe') {
      o.stormSafeUntilDay = s.day + SOLAR_STORM_SAFE_DAYS;
    } else if (optionId === 'ride') {
      const n = stormLosses(s);
      logEvent(s, 'orbital', `太阳风暴中照常运行：${Math.round(n)} 颗卫星永久损坏`, 'bad');
    }
    return { ok: true };
  }
  return { ok: true };
}
