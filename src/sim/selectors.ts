// selectors.ts — 界面读状态的唯一途径：GameState → 状态栏和各页签需要的视图数据。纯函数，不改状态。
//
// 规则：UI 代码不直接读 GameState 的原始字段，只读这里返回的视图。视图里是原始数值（W、美元、FLOP/s、游戏日），
// 格式化交给 src/ui/format.ts。隐藏量（世界线参数、项目真实工期、并网真实接通日、审查期结束日、模型发布的隐藏加成）
// 不出现在任何视图里。选择器可以分配内存（每帧调用一次，不在模拟热路径上）。
//
// 两类函数：
// - select*(s)：单参数、给 useGame 用的视图（session.ts 的 checkLoadable 读档前会把它们都跑一遍）。
// - preview*(s, …)：操作之前的「代价与后果」预览（滑杆拖动、输入金额时由界面直接调用）。只读，按模拟层同一套公式算，
//   这样界面上显示的数和点下去之后模拟层实际用的数一致。

import { formatGameDate, dayToYear } from './calendar';
import { analyzeBottleneck, type BottleneckAnalysis } from './bottleneck';
import { playerComputeFlops, playerComputeW, playerKardashev, playerPowerW } from './derived';
import {
  CAPEX_LINES, CAPEX_LINE_LABELS, CAPEX_LINE_OF, cashOf, debtCapacity, debtRate, entityDebtRate, equityDiscount, equityRoom,
  isPublic, leverageSpread, lenderAddBack, ocfPerYear, operatingNet, totalCash, COST_LINES, REVENUE_LINES,
  type CapexLine, type CapitalAllocation, type FlowBook, type FlowLine,
} from './economy';
import { ENTITY_IDS, ENTITY_LABELS, UNIT_ENTITY, UNIT_IDS, UNIT_LABELS, type EntityId, type PublicEntityId, type UnitId } from './ids';
import {
  commitAggressiveness, nearestCommitment, projectDailyCostUsd, projectEtaInterval, publicProgress, slipRange as etaSpreadOf,
  templateCostUsd, templatePlannedDays, valuationBoost, type ProjectStatus,
} from './projects';
import { autoResearchMultiplier, gapMonths, gapOOM } from './research';
import { LAST_JUDGED_PHASE, MAX_PHASE, PHASE_LABELS, phaseThresholds, type ThresholdItem } from './phases';
import {
  SAT_SIZE_CLASSES, SHELL_IDS, SHELL_LABELS, SIZE_CLASS_LABELS, busShareOf, currentSatTech, depotKitCount, depotKitsKg, depotMaterialKg, heldCount,
  kesslerHazardPerYear, kitMaterialNeed, manifestKg, moonCohortTotals, satSpec, shellCapacity, shellDoseRadPerYear, shellUtilization,
  sizeClassMassKg, specBinding, specEffectiveW, type SatSizeClass, type ShellId,
} from './orbital';
import { techEffect, techProjectLock } from './tech';
import { daysPerMinute } from './pacing';
import { starlinkCapacityBps, starlinkGrowthParams, starlinkRevenuePerYear, starlinkSatelliteMassKg, starlinkSubscriberCeiling, isMergerReview } from './companies';
import {
  padCapAt, padFaaCap, padTurnaroundDays, starshipCostPerKgFrom, starshipFailureP, starshipFleetFlightsPerYear, starshipFlightRate, starshipFlightsPerYearCap,
  starshipStartCostInputs, verifiedReuses,
} from './launch';
import { availableChipsW, chipPurchasePaused, isPhaseOneModuleId, purchaseCapacityWPerYear, terafabOutputWPerYear, terafabRunWPerYear } from './chips';
import { selfPowerCapWPerYear } from './ground';
import { activeLeasedW, newComputeSplit, sellableW, splitCompute, spotUsdPerWYear } from './compute';
import { isWinter } from './events';
import { HISTORY_COLUMNS, type HistoryColumn } from './history';
import type { Decision, LogEntry } from './events';
import type { GameState } from './state';
import {
  CHIP_OVER_QUOTA_MAX_SHARE, CHIP_OVER_QUOTA_PREMIUM, TERAFAB_MAX_MODULES, KESSLER_HARD_CAP_SLACK, KESSLER_WARN_UTILIZATION, SHELL_DEFS, COMMIT_BOOST_BASE_WEIGHT, COMMIT_MIN_LEAD_DAYS, COMMIT_VALUATION_BOOST_MAX,
  CREDIBILITY_LATE_LOSS_MAX, CREDIBILITY_LATE_LOSS_PER_MONTH, CREDIBILITY_ON_TIME_GAIN, DAYS_PER_YEAR, DEBT_MAX_LEVERAGE, DEBT_MAX_SHARE_OF_MARKET_CAP,
  EQUITY_MAX_PER_QUARTER_SHARE, EQUITY_OVERHANG_DAYS, EQUITY_OVERHANG_FLOOR, EQUITY_PRICE_IMPACT, FUNDING_COST, FUNDING_SPEED, PRIVATE_ROUND_MAX_SHARE, PROJECT_TEMPLATES,
  RELATED_PARTY_CREDIBILITY_HIT, RELATED_PARTY_FINE_SHARE, RELATED_PARTY_LIMIT_USD_PER_YEAR, SAT_MIN_SHARE, STANCE_LABELS,
  STANCE_RESERVE_DRAW_PER_YEAR, WINTER_DEBT_SPREAD, CANCEL_RECOVERY,
  type CapitalStance, type FundingLevel, type ProjectTemplateId,
} from '../data/balance';
import { START } from '../data/start2027';
import type { Constraint } from './physics';
import { GROUP_CONSTRAINTS, GROUP_CONSTRAINT_LABELS, type GroupConstraint } from './ids';
import {
  DELEGATION_DOMAINS, DELEGATION_DOMAIN_LABELS, MAX_AUTONOMY, domainSlots, domainSlotsAt, domainUnavailableReason, governanceSlots,
  neuralinkLevel, oversightCapacity, oversightUsage, pastResearchAutomation, researchAmplification, type Autonomy, type DelegationDomain,
} from './oversight';
import { techUnlocked } from './tech';
import {
  JOBS_TO_GROK_SAVING_MAX, JOBS_TO_GROK_SLIP_GAIN, JOBS_TO_GROK_SLOTS_FULL, JOBS_TO_GROK_STAFF_OPEX_SHARE, LUNAR_PHASE, PHASE3_MOON_MASS_SHARE,
  PHASE3_SPACE_POWER_W,
} from '../data/balance';
import {
  inLunarNight, lunarDoseFactor, lunarDriverPowerFactor, lunarDriverPowerW, lunarDriverRatedKgPerYear,
  lunarDriverThroughputKgPerYear, lunarNightFactor, lunarNightNeedWh, lunarPlantCapKgPerYear, lunarPlantPowerFactor, lunarPlantsKgPerYear,
  lunarShelterCoverage, lunarShelterNeedM3, lunarStockKg, lunarTunnelMachines, moonMassShare, playerSpacePowerW, robMilestonePublic,
} from './lunar';
import { jobsToGrokBlockedReason, jobsToGrokSlipFactor, jobsToGrokSlots, staffCostFactor } from './oversight';
import {
  ALIGNMENT_INCIDENT_RISK, ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK, AUTORESEARCH_SHARE_BY_AUTONOMY, GOVERNANCE_SLOTS_PER_BUSD_YEAR,
  NEURALINK_OVERSIGHT_MULT, OVERSIGHT_BUDGET_STEP_USD, OVERSIGHT_FOUNDER_SLOTS,
} from '../data/balance';

// M3 第二波：研究页签、世界页签（只在这里追加；已在上面引入的名字不再重复引入）
import {
  repeatEffectMul, repeatGapClosedShare, researchLaborFromSpend, techEffectOthers, techLevel, techNodeBaseWork, techNodeWork, techPreResearchable,
  techResearchable, techResearchSpeed,
} from './tech';
import { TECH_BRANCHES, TECH_BRANCH_LABELS, TECH_NODES, type TechBranch, type TechFlag, type TechNodeDef } from '../data/tech';
// M4 修复 G8：研究页的“向物理极限”一节（芯片能效的上限按当天世界的能效读数、Optimus 的下限按当天的 Wright 成本折成倍数）
import { worldChipFlopsPerJ } from './chips';
import { optimusUnitCostUsd } from './optimus';
import { effectiveResearchMultiplier } from './research';
import { CATS, STEPS_PER_YEAR, T0, type EvidenceTier } from '../data/priors';
import type { PublicWorldEvent } from '../forecast/signalPanel';
import { computeGapOOM, releasedBehindOOM, softwareGapOOM } from './research';
import { servePriceFactor } from './compute';
import { regulatorySlowdownFactor } from './events';
import { phaseName } from './phases';
import { SIGNAL_KINDS, SIGNAL_LABELS, signalNoiseMultiplier, type SignalKind, type SignalReading } from './signals';
import {
  ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK, GROK_RESEARCH_USD_PER_YEAR_START, MARKET_PHYS_CHANNELS, TECH_QUEUE_MAX, TECH_REPEAT_WORK_GROWTH,
} from '../data/balance';

// M4-C：Optimus 搬进 optimus 切片后的读取路径（只换路径、不改行为）
import { cybercabCapacityPerYear } from './companies';
import {
  capabilityFactor, labourFactor, lunarShippingCostPerUnitUsd, optimusCapacityPerYear, optimusChipNeedWPerYear, optimusExtraCostPerYear, optimusShortfallReason,
  optimusLineBlockedReason, optimusLineCapPerYear, optimusStockTotal, recallMarketCapFactor, type RecallMode,
} from './optimus';
import {
  LUNAR_POLAR_POWER_CAP_W, OPTIMUS_CAPACITY_PER_YEAR, OPTIMUS_CHIP_W_PER_UNIT, OPTIMUS_LINE_START_SHARE, OPTIMUS_MAX_LINES, OPTIMUS_RECALL_SHIP_CAP_FACTOR,
} from '../data/balance';

// M4 二波 H2：SPS 的读数（只读，不改 sim 行为）
import {
  SPS_ETA_GROUND, SPS_GEO_CAPACITY_W, SPS_GEO_SLOTS, SPS_KIT_KG_PER_W, SPS_MODULE_NEED, SPS_MODULE_W, SPS_NEED_PER_W, rectennaAreaM2, spsCommittedW,
} from './sps';
import { SPS_TX_USD_PER_W } from '../data/balance';
import { lunarAutonomy, lunarAvailabilityAt } from './lunar';

// M4 修复 G2：月壤产线的进口价与立项人手上限（R-35）、项目的钱从哪来与缺钱停工、Boring 的掩体钱（R-38）
import {
  importedRegolithPlantKgPerYear, isRegolithPlantTemplate, projectCostUsd, projectLabourBlockedReason, projectLabourLoad, projectSelfFunded,
  projectStalled, regolithPlantPriceMul,
} from './projects';
import {
  BORING_CASH_TOPUP_DAYS, BORING_CASH_WARN_DAYS, LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR, PROJECT_LABOUR_BLOCK_MULTIPLE,
} from '../data/balance';
// M5-A：小行星带（belt 段在文件末尾，selectAllViews 之前）
import { BELT_FAST_COST_MULT, BELT_FAST_TRANSIT_DAYS } from '../data/balance';
import { BELT_HOHMANN_DAYS, beltPublicView, quoteShipment, type BeltPublicView, type BeltRoute, type BeltShipmentQuote } from './belt';

// ============================================================================
// 状态栏
// ============================================================================

export interface StatusBarView {
  day: number;
  /** 小数年。 */
  year: number;
  dateText: string;
  phase: number;
  phaseLabel: string;
  /** 全集团现金，美元。 */
  cashUsd: number;
  credibility: number;
  /** 玩家总算力，FLOP/s；总有效功率，W。 */
  computeFlops: number;
  computeW: number;
  /** 监督占用（M3 接入；M2 为 null）。 */
  oversight: null;
  /** Grok 相对前沿，OOM（负数 = 落后）与折算月数（前沿不动时为 null）。 */
  grokGapOOM: number;
  grokGapMonths: number | null;
  kardashev: number;
  /** 最近到期的承诺。 */
  nearestCommitment: { projectId: string; label: string; dueDay: number; daysLeft: number } | null;
  /** waitingLabel：没有资源在卡时，阶段门槛实际在等什么（bottleneck.phaseWait）；在卡或没有门槛时为 null。 */
  bottleneck: { key: string; label: string; isBinding: boolean; waitingLabel: string | null };
  /** 有待决事件（时间停住）。 */
  blockedByDecision: boolean;
  /** （M4-H）当前阶段、倍速 ×1 的流速，游戏日 / 现实分钟（pacing.daysPerMinute）；界面再乘玩家选的倍速。 */
  baseDaysPerMinute: number;
}

export function selectStatusBar(s: GameState): StatusBarView {
  const nc = nearestCommitment(s);
  const b = analyzeBottleneck(s).group;
  return {
    day: s.day,
    year: dayToYear(s.day),
    dateText: formatGameDate(s.day),
    phase: s.phase.current,
    phaseLabel: PHASE_LABELS[s.phase.current],
    cashUsd: totalCash(s),
    credibility: s.projects.credibility,
    computeFlops: playerComputeFlops(s),
    computeW: playerComputeW(s),
    oversight: null,
    grokGapOOM: gapOOM(s),
    grokGapMonths: gapMonths(s),
    kardashev: playerKardashev(s),
    nearestCommitment: nc ? { projectId: nc.project.id, label: nc.project.label, dueDay: nc.commitment.dueDay, daysLeft: nc.commitment.dueDay - s.day } : null,
    // G2（R-37）：资源卡着时 waiting 也可能是“停了”的项，状态栏那时照旧显示在卡的一环（停了的说明在瓶颈卡片上）
    bottleneck: { key: b.binding, label: b.label, isBinding: b.isBinding, waitingLabel: !b.isBinding && b.waiting ? b.waiting.label : null },
    blockedByDecision: s.events.pending !== null,
    baseDaysPerMinute: daysPerMinute(s.phase.current, 1, s.replication.paceScale),   // 阶段四起含 paceScale（与游戏循环一致）
  };
}

// ============================================================================
// 公司页签
// ============================================================================

export interface MetricView {
  label: string;
  value: number;
  unit: string;
}

/** 经营单元可以设的扩张目标（setUnitTarget）。 */
export interface UnitTargetView {
  target: 'starlink' | 'cybercab' | 'optimus';
  label: string;
  unit: string;
  /** 现在的值（用户数或年产）。 */
  current: number;
  /** 已设的目标；null = 维持（Starlink 不设目标 = 不封顶）。 */
  value: number | null;
  /** 产能上限（Starlink 为 null：只受网络容量限制）。 */
  capacity: number | null;
  /** 设目标的后果（一句话）。 */
  effect: string;
}

export interface UnitView {
  id: UnitId;
  label: string;
  entity: EntityId;
  entityLabel: string;
  metrics: MetricView[];
  target: UnitTargetView | null;
}

export interface FlowRowView {
  line: FlowLine;
  label: string;
  kind: 'revenue' | 'cost';
  /** 上个月、本年至今，美元。 */
  prevMonth: number;
  yearToDate: number;
}

export interface FundingOptionView {
  level: FundingLevel;
  label: string;
  /** 这一档每天花的钱，美元/日。 */
  dailyUsd: number;
  /** 这一档的进度速度（计划工期日/日）。 */
  speed: number;
}

export interface ProjectView {
  id: string;
  template: ProjectTemplateId;
  label: string;
  unitLabel: string;
  status: ProjectStatus;
  funding: FundingLevel;
  /** 公开进度 0–1（计划工作量的完成比例，最多显示到 99%）。 */
  progress: number;
  /** 公开的完工区间（游戏日）。 */
  eta: { lo: number; mid: number; hi: number };
  spentUsd: number;
  costUsd: number;
  /** 开工日与计划工期（公开的乐观工期），游戏日。 */
  startDay: number;
  plannedDays: number;
  /** 按计划工期该完工的日子 = 开工日 + 计划工期。 */
  plannedEndDay: number;
  /** 已经超过计划工期多少天（没超为 0；完工、砍掉的项目为 0）。 */
  overdueDays: number;
  /** 当前档位的日费用，美元/日。 */
  dailyCostUsd: number;
  /** 花的钱记在哪条投资线上（资本计划的份额管它）；自己出钱、不受资本计划管的项目（G2 / R-38：Boring 的掩体等）为 null。 */
  capexLine: CapexLine | null;
  capexLineLabel: string;
  /** （R-38）钱从哪来的一句话（谁出钱、记在哪条线上或不受资本计划管），与 projects.payProject 的实际路径一致。 */
  moneySource: string;
  /** （R-38）由某家公司自己的现金付、不受资本计划管（projects.projectSelfFunded）。 */
  selfFunded: boolean;
  /** （R-38）自己出钱的项目今天缺钱停工（projects.projectStalled）时的说明；没停工为 null。 */
  stallText: string | null;
  fundingOptions: FundingOptionView[];
  /** 砍掉时收回的钱，美元。 */
  cancelRecoveryUsd: number;
  commitment: { dueDay: number; status: 'pending' | 'met' | 'missed'; aggressiveness: number; credibilityDelta: number } | null;
  /** 现在能不能公开承诺（在建、还没承诺过）。 */
  canCommit: boolean;
}

export interface EntityFinanceView {
  entity: EntityId;
  label: string;
  cashUsd: number;
  marketCapUsd: number;
  debtUsd: number;
  /** 这个实体现在发债的年利率（信誉、杠杆和寒冬利差都算进去）。 */
  debtRate: number;
  /** 上市公司（能发债、叫增发）还是私营公司（叫私募）。 */
  isPublic: boolean;
  /** 年化经营现金流，美元/年。 */
  ocfPerYear: number;
  /** 本季度还能增发/私募多少（按卖出的市值计），美元；季度上限占市值的比例。 */
  equityRoomUsd: number;
  equityQuarterCapShare: number;
  /** 现在增发的折价（相对市值）。 */
  equityDiscount: number;
  /** 不能增发的原因（合并审查期、没有估值）；能增发为 null。 */
  equityBlocked: string | null;
  /** 还能借多少，美元（私营公司为 0）。 */
  debtCapacityUsd: number;
  /** 2027 年以来增发累计稀释的比例；增发压力系数（1 = 没有压力）。 */
  dilution: number;
  overhang: number;
}

export interface CapitalPlanView {
  id: string;
  label: string;
  stance: CapitalStance;
  stanceLabel: string;
  /** 这一档每年动用多少比例的现金储备。 */
  reserveDrawPerYear: number;
  /** 受管资金池是谁（未合并是 SpaceX，合并后是集团）。 */
  poolLabel: string;
  poolCashUsd: number;
  /** 最近一次的日预算 B，美元/日；钱是否不够分（份额正在起作用）。 */
  dailyBudgetUsd: number;
  constrained: boolean;
  lines: { line: CapexLine; label: string; share: number; grantDailyUsd: number; demandDailyUsd: number }[];
}

export interface RelatedPartyView {
  yearUsd: number;
  limitUsd: number;
  leftUsd: number;
  lawsuits: number;
  fineShare: number;
  credibilityHit: number;
  /** 合并后 Tesla ↔ SpaceX 不再需要划转。 */
  merged: boolean;
}

export interface CompanyTabView {
  units: UnitView[];
  flows: FlowRowView[];
  /** 上个月净现金流（收入减全部支出线，含投资），美元。 */
  operatingNetPrevMonth: number;
  /** 本年至今的同一口径，美元。 */
  operatingNetYtd: number;
  entities: EntityFinanceView[];
  merged: boolean;
  mergerStatus: string;
  /** 合并状态的说明（审查期长短是隐藏的，只说在审查）。 */
  mergerNote: string;
  /** 合并审查期内 Tesla、SpaceX 不能增发。 */
  mergerReview: boolean;
  allocation: CapitalAllocation;
  plan: CapitalPlanView;
  relatedParty: RelatedPartyView;
  /** 投资寒冬中（公开事件）。 */
  inWinter: boolean;
  /** 融资规则里界面要写出来的数（发债额度的两个上限、增发压力的恢复时间）。 */
  rules: { debtMaxLeverage: number; debtMaxShareOfMarketCap: number; equityOverhangDays: number };
  projects: ProjectView[];
  credibility: number;
  /** （M4-H2）SPS 售电的年化收入，美元/年：已计入「其他收入」那一行（没有独立收入线）；阶段三之前为 0。 */
  spsRevenuePerYear: number;
}

const FLOW_LABELS: Readonly<Record<FlowLine, string>> = {
  starlink: 'Starlink 订阅', auto: '汽车', storage: '储能', robotaxi: 'Robotaxi', fsd: 'FSD 订阅', lease: '算力租金',
  grokServe: 'Grok 服务', launchServices: '发射服务', otherRevenue: '其他收入',
  opex: '经营成本', chips: '芯片', groundCapex: '地面机房', orbitalCapex: '在轨卫星（含 SPS 套件）', launchOps: '发射', projects: '在建项目',
  research: '研究', interest: '利息', fines: '罚款',
  equity: '增发', debt: '借款', repayment: '还款', relatedIn: '关联交易转入', relatedOut: '关联交易转出',
  assetSale: '资产处置（砍项目收回）',
};

const MERGER_LABELS = { undecided: '未决定', declined: '不合并', review: '审查中', merged: '已合并' } as const;
const MERGER_NOTES = {
  undecided: '开局的合并决策还没回答。',
  declined: 'Tesla 与 SpaceX 各自独立：资金池分开，相互划转算关联交易。',
  review: '监管审查中，结束日期不公开。审查期内 Tesla、SpaceX 都不能增发；审查通过后资金池打通。',
  merged: '资金池已打通，资本计划管整个集团；Tesla ↔ SpaceX 不再有关联交易限制。',
} as const;

export const FUNDING_LABELS: Readonly<Record<FundingLevel, string>> = { 0: '暂停', 1: '半速', 2: '正常', 3: '加急' };
const FUNDING_LEVELS: readonly FundingLevel[] = [0, 1, 2, 3];

function unitMetrics(s: GameState, u: UnitId): MetricView[] {
  const c = s.companies;
  switch (u) {
    case 'launch': return [
      { label: 'Starship 计划年飞行', value: s.launch.starship.targetFlightsPerYear, unit: '次/年' },
      { label: '入轨成本', value: s.launch.costPerKg, unit: '美元/kg' },
      { label: 'Falcon 年发射', value: s.launch.falcon.flightsPerYear, unit: '次/年' },
    ];
    case 'starlink': return [
      { label: '用户', value: c.starlink.subscribers, unit: '户' },
      { label: '每户月均收入', value: c.starlink.arpuUsdPerMonth, unit: '美元/月' },
      { label: 'V3 卫星', value: c.starlink.v3Satellites, unit: '颗' },
      { label: '年化订阅收入', value: starlinkRevenuePerYear(s), unit: '美元/年' },
      { label: '在轨卫星', value: c.starlink.satellites, unit: '颗' },
    ];
    case 'grok': return [
      { label: '相对前沿', value: gapOOM(s), unit: '量级' },
      { label: '训练算力', value: s.compute.metrics.trainFlops, unit: 'FLOP/s' },
      { label: '服务收入', value: s.compute.serve.revenuePerYear, unit: '美元/年' },
    ];
    case 'auto': return [
      { label: '年交付', value: c.auto.deliveriesPerYear, unit: '辆/年' },
      { label: '储能年部署', value: c.auto.storageWhPerYear, unit: 'Wh/年' },
      { label: 'Robotaxi 车队', value: c.auto.robotaxiFleet, unit: '辆' },
      { label: 'Cybercab 年产', value: c.auto.cybercabPerYear, unit: '辆/年' },
    ];
    case 'optimus': return [{ label: '年产', value: s.optimus.perYear, unit: '台/年' }, { label: '存量', value: optimusStockTotal(s.optimus), unit: '台' }];
    case 'terafab': return [
      { label: '产能', value: s.chips.terafab.capacityWPerYear, unit: 'W/年' },
      { label: '良率', value: s.chips.terafab.yieldFactor, unit: '' },
    ];
    case 'neuralink': return [{ label: '植入人数', value: c.neuralink.implants, unit: '人' }, { label: '带宽', value: c.neuralink.bandwidthBitS, unit: 'bit/s' }];
    case 'boring': return [{ label: '掘进速度', value: c.boring.tunnelingMPerWeek, unit: 'm/周' }, { label: '隧道', value: c.boring.tunnelM, unit: 'm' }];
  }
}

function unitTarget(s: GameState, u: UnitId): UnitTargetView | null {
  const c = s.companies, t = c.targets;
  switch (u) {
    case 'starlink': return {
      target: 'starlink', label: '用户上限', unit: '户', current: c.starlink.subscribers, value: t.starlinkSubscribers, capacity: null,
      effect: '只封顶、不加速：用户长到目标就停。要长得更快，得把 Starship 运力分给 Starlink（发射页签）。',
    };
    case 'auto': return {
      target: 'cybercab', label: 'Cybercab 年产目标', unit: '辆/年', current: c.auto.cybercabPerYear, value: t.cybercabPerYear,
      capacity: cybercabCapacityPerYear(s),
      effect: '每年最多扩到原来的几倍；扩产的资本开支由 Tesla 付（按新增的每辆/年计）。',
    };
    case 'optimus': return {
      target: 'optimus', label: '年产目标', unit: '台/年', current: s.optimus.perYear, value: s.optimus.targetPerYear, capacity: optimusCapacityPerYear(s),
      effect: s.phase.current >= 2
        ? `朝目标爬坡；超出开局产量的每一台都要付单位成本（现在约 ${Math.round(s.optimus.unitCostUsd / 1000)} 千美元/台）和机载芯片（每台约 ${OPTIMUS_CHIP_W_PER_UNIT} W），扩产的资本开支由 Tesla 付。`
        : '朝目标爬坡，扩产的资本开支由 Tesla 付（按新增的每台/年计）。',
    };
    default: return null;
  }
}

function flowRows(prev: FlowBook, ytd: FlowBook): FlowRowView[] {
  const rows: FlowRowView[] = [];
  for (const l of REVENUE_LINES) rows.push({ line: l, label: FLOW_LABELS[l], kind: 'revenue', prevMonth: prev[l], yearToDate: ytd[l] });
  for (const l of COST_LINES) rows.push({ line: l, label: FLOW_LABELS[l], kind: 'cost', prevMonth: prev[l], yearToDate: ytd[l] });
  return rows;
}

/**
 * （M4 修复 G2，R-38）项目的钱从哪来：与 projects.payProject → economy.trySpend 的实际路径一致——受管资金池（未合并时 SpaceX，合并后集团）
 * 的项目记在资本计划的投资线上；别的公司（Boring；未合并时 Tesla）的项目由它自己的现金付、不受资本计划管；Terafab 两家各出一半。
 */
function projectMoneySource(s: GameState, t: ProjectTemplateId, unit: UnitId): { selfFunded: boolean; payer: string; text: string } {
  const line = CAPEX_LINE_OF[PROJECT_TEMPLATES[t].costLine];
  const where = line ? `记在资本计划的「${CAPEX_LINE_LABELS[line]}」线上` : '不受资本计划限制';
  const governed = s.finance.merged ? '集团' : 'SpaceX';
  if (t === 'terafab' || t === 'terafabModule') {
    return { selfFunded: false, payer: governed, text: s.finance.merged ? `集团出钱，${where}` : `Tesla 与 SpaceX 各出一半：SpaceX 那份${where}，Tesla 那份从 Tesla 的现金出` };
  }
  if (projectSelfFunded(s, { template: t, unit })) {
    const who = ENTITY_LABELS[UNIT_ENTITY[unit]];
    return { selfFunded: true, payer: who, text: `${who} 自己的现金出钱，不受资本计划管` };
  }
  return { selfFunded: false, payer: governed, text: s.finance.merged ? `集团出钱，${where}` : `SpaceX 出钱，${where}` };
}

export function selectProjects(s: GameState): ProjectView[] {
  return s.projects.list.map((p) => {
    const tb = PROJECT_TEMPLATES[p.template];
    const src = projectMoneySource(s, p.template, p.unit);
    const capexLine = src.selfFunded ? null : CAPEX_LINE_OF[tb.costLine];
    const plannedEndDay = p.startDay + p.plannedDays;
    const perDay = p.costUsd / p.plannedDays;
    const stalled = p.status === 'active' && projectStalled(s, p);
    return {
      id: p.id, template: p.template, label: p.label, unitLabel: UNIT_LABELS[p.unit], status: p.status, funding: p.funding,
      progress: p.status === 'done' ? 1 : publicProgress(p), eta: projectEtaInterval(s, p), spentUsd: p.spentUsd, costUsd: p.costUsd,
      startDay: p.startDay, plannedDays: p.plannedDays, plannedEndDay,
      overdueDays: p.status === 'active' ? Math.max(0, s.day - plannedEndDay) : 0,
      dailyCostUsd: p.status === 'active' ? projectDailyCostUsd(p) : 0,
      capexLine, capexLineLabel: capexLine ? CAPEX_LINE_LABELS[capexLine] : '不受资本计划限制',
      moneySource: src.text, selfFunded: src.selfFunded,
      stallText: stalled ? `${src.payer} 的现金用完了，今天一分钱没拨到，进度停着。给 ${src.payer} 注资才能复工${p.unit === 'boring' ? '（月面页签的掩体卡上有入口）' : '（公司页签的融资）'}。` : null,
      fundingOptions: FUNDING_LEVELS.map((l) => ({ level: l, label: FUNDING_LABELS[l], dailyUsd: perDay * FUNDING_COST[l], speed: FUNDING_SPEED[l] })),
      cancelRecoveryUsd: p.spentUsd * CANCEL_RECOVERY,
      commitment: p.commitment
        ? { dueDay: p.commitment.dueDay, status: p.commitment.status, aggressiveness: p.commitment.aggressiveness, credibilityDelta: p.commitment.credibilityDelta }
        : null,
      canCommit: p.status === 'active' && p.commitment === null,
    };
  });
}

function equityBlockedReason(s: GameState, e: EntityId): string | null {
  if (isPublic(e) && isMergerReview(s)) return '合并审查期内 Tesla 和 SpaceX 都不能增发';
  if (!(s.finance.entities[e].marketCapUsd > 0)) return `${ENTITY_LABELS[e]} 现在没有估值，无法融资`;
  return null;
}

function selectEntities(s: GameState): EntityFinanceView[] {
  const f = s.finance;
  return ENTITY_IDS.map((e) => {
    const ef = f.entities[e];
    const pub = isPublic(e);
    return {
      entity: e, label: ENTITY_LABELS[e], cashUsd: cashOf(s, e), marketCapUsd: ef.marketCapUsd, debtUsd: ef.debtUsd,
      debtRate: entityDebtRate(s, e), isPublic: pub, ocfPerYear: ocfPerYear(s, e),
      equityRoomUsd: equityRoom(s, e), equityQuarterCapShare: pub ? EQUITY_MAX_PER_QUARTER_SHARE : PRIVATE_ROUND_MAX_SHARE,
      equityDiscount: equityDiscount(s), equityBlocked: equityBlockedReason(s, e),
      debtCapacityUsd: pub ? debtCapacity(s, e as PublicEntityId) : 0,
      dilution: ef.dilution, overhang: ef.overhang,
    };
  });
}

function selectCapitalPlan(s: GameState): CapitalPlanView {
  const f = s.finance, bg = f.budget;
  const pool = f.merged ? 'group' : 'spacex';
  return {
    id: f.plan.id, label: f.plan.label, stance: f.plan.stance, stanceLabel: STANCE_LABELS[f.plan.stance],
    reserveDrawPerYear: STANCE_RESERVE_DRAW_PER_YEAR[f.plan.stance],
    poolLabel: f.merged ? '集团（合并后）' : 'SpaceX', poolCashUsd: f.pools[pool],
    dailyBudgetUsd: bg.dailyUsd, constrained: bg.constrained,
    lines: CAPEX_LINES.map((l) => ({ line: l, label: CAPEX_LINE_LABELS[l], share: f.allocation[l], grantDailyUsd: bg.grantDaily[l], demandDailyUsd: bg.demandSmooth[l] })),
  };
}

export function selectCompanyTab(s: GameState): CompanyTabView {
  const f = s.finance;
  const m = s.companies.governance.merger.status;
  return {
    units: UNIT_IDS.map((u) => ({
      id: u, label: UNIT_LABELS[u], entity: UNIT_ENTITY[u], entityLabel: ENTITY_LABELS[UNIT_ENTITY[u]], metrics: unitMetrics(s, u), target: unitTarget(s, u),
    })),
    flows: flowRows(f.books.prevMonth, f.books.year),
    operatingNetPrevMonth: operatingNet(f.books.prevMonth),
    operatingNetYtd: operatingNet(f.books.year),
    entities: selectEntities(s),
    merged: f.merged,
    mergerStatus: MERGER_LABELS[m],
    mergerNote: MERGER_NOTES[m],
    mergerReview: isMergerReview(s),
    allocation: { ...f.allocation },
    plan: selectCapitalPlan(s),
    relatedParty: {
      yearUsd: f.relatedParty.yearUsd, limitUsd: RELATED_PARTY_LIMIT_USD_PER_YEAR,
      leftUsd: RELATED_PARTY_LIMIT_USD_PER_YEAR - f.relatedParty.yearUsd, lawsuits: f.relatedParty.lawsuits,
      fineShare: RELATED_PARTY_FINE_SHARE, credibilityHit: RELATED_PARTY_CREDIBILITY_HIT, merged: f.merged,
    },
    inWinter: isWinter(s),
    rules: { debtMaxLeverage: DEBT_MAX_LEVERAGE, debtMaxShareOfMarketCap: DEBT_MAX_SHARE_OF_MARKET_CAP, equityOverhangDays: EQUITY_OVERHANG_DAYS },
    projects: selectProjects(s),
    credibility: s.projects.credibility,
    spsRevenuePerYear: s.orbital.sps.metrics.revenueUsdPerYear,
  };
}

// ---- 公司页签的预览 ----

export interface EquityPreview {
  entity: EntityId;
  usd: number;
  roomUsd: number;
  discount: number;
  /** 实际到账，美元。 */
  netUsd: number;
  /** 这次增发稀释老股东的比例。 */
  dilutionShare: number;
  /** 估值承压的比例（增发压力系数下降多少）。 */
  valuationHit: number;
  /** 不能做的原因（含超出额度）；能做为 null。 */
  blocked: string | null;
}

export function previewEquity(s: GameState, e: EntityId, usd: number): EquityPreview {
  const ef = s.finance.entities[e];
  const room = equityRoom(s, e);
  const disc = equityDiscount(s);
  const cap = ef.marketCapUsd;
  const after = Math.max(EQUITY_OVERHANG_FLOOR, ef.overhang * (1 - (cap > 0 ? EQUITY_PRICE_IMPACT * usd / cap : 0)));
  let blocked = equityBlockedReason(s, e);
  if (blocked === null && usd > room) blocked = `本季度最多还能${isPublic(e) ? '增发' : '私募'}这么多`;
  if (blocked === null && !(usd > 0)) blocked = '金额必须是正数';
  return {
    entity: e, usd, roomUsd: room, discount: disc, netUsd: usd * (1 - disc), dilutionShare: cap > 0 ? usd / (cap + usd) : 0,
    valuationHit: ef.overhang > 0 ? 1 - after / ef.overhang : 0, blocked,
  };
}

export interface DebtPreview {
  entity: PublicEntityId;
  usd: number;
  capacityUsd: number;
  rateNow: number;
  /** 借完之后全部债务的年利率（浮动，作用于全部债务）。 */
  rateAfter: number;
  /** 借完之后每年的利息，美元/年。 */
  interestAfterPerYear: number;
  blocked: string | null;
}

export function previewDebt(s: GameState, e: PublicEntityId, usd: number): DebtPreview {
  const ef = s.finance.entities[e];
  const cap = debtCapacity(s, e);
  const ocf = ocfPerYear(s, e) + lenderAddBack(e);
  const debtAfter = ef.debtUsd + Math.max(0, usd);
  const rateAfter = debtRate(s.projects.credibility) + leverageSpread(debtAfter, ocf) + (isWinter(s) ? WINTER_DEBT_SPREAD : 0);
  const blocked = !(usd > 0) ? '金额必须是正数' : usd > cap ? (cap > 0 ? '超出还能借的额度' : '杠杆已到上限或经营现金流为负，借不到新债') : null;
  return { entity: e, usd, capacityUsd: cap, rateNow: entityDebtRate(s, e), rateAfter, interestAfterPerYear: debtAfter * rateAfter, blocked };
}

export interface RelatedPartyPreview {
  usd: number;
  /** 本年累计（含这一笔）与额度。 */
  yearAfterUsd: number;
  limitUsd: number;
  /** 这一笔里超出额度、会被罚款的部分，美元；罚款金额。 */
  excessUsd: number;
  fineUsd: number;
  /** 是否会是今年第一次越线（记一次诉讼、扣信誉）。 */
  firstCrossing: boolean;
  credibilityHit: number;
  blocked: string | null;
}

export function previewRelatedParty(s: GameState, from: EntityId, to: EntityId, usd: number): RelatedPartyPreview {
  const rp = s.finance.relatedParty;
  const after = rp.yearUsd + Math.max(0, usd);
  const excess = Math.max(0, after - Math.max(RELATED_PARTY_LIMIT_USD_PER_YEAR, rp.yearUsd));
  let blocked: string | null = null;
  if (from === to) blocked = '转出和转入必须是两家不同的公司';
  else if (s.finance.merged && (from === 'tesla' || from === 'spacex') && (to === 'tesla' || to === 'spacex')) blocked = '合并后 Tesla 和 SpaceX 共用一个资金池，不需要划转';
  else if (!(usd > 0)) blocked = '金额必须是正数';
  else if (cashOf(s, from) < usd) blocked = `${ENTITY_LABELS[from]} 现金不够`;
  return {
    usd, yearAfterUsd: after, limitUsd: RELATED_PARTY_LIMIT_USD_PER_YEAR, excessUsd: excess, fineUsd: excess * RELATED_PARTY_FINE_SHARE,
    firstCrossing: excess > 0 && !rp.crossedThisYear, credibilityHit: RELATED_PARTY_CREDIBILITY_HIT, blocked,
  };
}

/** 立项可选的模板（规模的单位、默认值、范围）。 */
export interface ProjectTemplateView {
  id: ProjectTemplateId;
  label: string;
  /** 规模的单位；null = 一次性项目，规模固定为 1（M4-H：补上片/月、m³、kg/年、Wh、台、台/年）。 */
  sizeUnit: ProjectSizeUnit | null;
  sizeDefault: number;
  sizeMin: number;
  sizeMax: number;
  sizeStep: number;
  needsPowerSource: boolean;
  repeatable: boolean;
  /**
   * 不能立项的原因，接在「模板名」后面读（「已经在建」「要到阶段三才能立项」「要先研究「某节点」」…）；能立为 null。
   * 依次查：已在建 / 已完成（一次性）→ 阶段不够（minPhase）→ 科技节点没研究（techProjectLock）→ 模板自己的前提（Terafab 模块要一期完工、产线数上限）。
   */
  blocked: string | null;
  /** 最低阶段（阶段一起能立项为 null）；被科技节点锁着时要先研究的节点名。 */
  minPhase: number | null;
  techLock: string | null;
  note: string;
}

export type ProjectSizeUnit = 'W' | '颗/年' | '片/月' | 'm³' | 'kg/年' | 'Wh' | '台' | '台/年';

interface SizeSpec { unit: ProjectSizeUnit; def: number; min: number; max: number; step: number }

/**
 * 各模板的规模单位、默认值与滑杆范围（界面呈现，不是游戏性常数；单价在 balance 的模板表里，下面的默认规模按它们挑成“一个像样的第一笔”）：
 * 月壤产线默认 10 万吨/年（约 20 亿美元）；掩体默认一台掘进机的量（5 万 m³，约 2.5 亿美元）；月面电源默认等于极地上限 1 GW；
 * 月面储能默认 100 GWh；质量投射器默认 1 台；Terafab 模块默认 1 万片/月（约 770 亿美元，3.6 GW/年的满良率产能）。
 */
const SIZE_SPECS: Partial<Record<ProjectTemplateId, SizeSpec>> = {
  groundDataCenter: { unit: 'W', def: 1e9, min: 1e8, max: 1e10, step: 1e8 },
  selfPower: { unit: 'W', def: 1e9, min: 1e8, max: 1e10, step: 1e8 },
  satelliteLine: { unit: '颗/年', def: 400, min: 50, max: 5000, step: 50 },
  terafabModule: { unit: '片/月', def: 1e4, min: 1e3, max: 1e5, step: 1e3 },
  lunarShelterTunnel: { unit: 'm³', def: 5e4, min: 5e3, max: 1e6, step: 5e3 },
  regolithSolarPlant: { unit: 'kg/年', def: 1e8, min: 1e7, max: 1e10, step: 1e7 },
  regolithRadiatorPlant: { unit: 'kg/年', def: 1e8, min: 1e7, max: 1e10, step: 1e7 },
  regolithStructurePlant: { unit: 'kg/年', def: 1e8, min: 1e7, max: 1e10, step: 1e7 },
  lunarSolarField: { unit: 'W', def: LUNAR_POLAR_POWER_CAP_W, min: 1e8, max: 1e11, step: 1e8 },   // 默认 = 极地上限（G7：原来写死 1e9）
  lunarStorage: { unit: 'Wh', def: 1e11, min: 1e10, max: 1e13, step: 1e10 },
  massDriver: { unit: '台', def: 1, min: 1, max: 40, step: 1 },
  optimusLine: { unit: '台/年', def: 1e5, min: 1e4, max: OPTIMUS_CAPACITY_PER_YEAR, step: 1e4 },
  // M4-L 合并时补（调度方）：整流天线按直流输出 W；默认 5 GW，约 1978 年参考系统一座整流天线（单星并网 5 GW）
  rectenna: { unit: 'W', def: START.engineering.spsGridPowerPerSatellite.value, min: 1e9, max: 1e12, step: 1e9 },   // 默认读 START（G7：原来写死 5e9）
  // M5-A：小行星带拖船按运力 kg/年；默认 100 万吨/年（1e9 kg/年，约 200 亿美元）
  beltTug: { unit: 'kg/年', def: 1e9, min: 1e8, max: 1e11, step: 1e8 },
};

/** 立项的阻碍（不含“规模”相关的）：见 ProjectTemplateView.blocked。 */
function templateBlocked(s: GameState, id: ProjectTemplateId): { blocked: string | null; techLock: string | null } {
  const tb = PROJECT_TEMPLATES[id];
  if (!tb.repeatable) {
    const p = s.projects.list.find((x) => x.template === id && x.status !== 'cancelled');
    if (p) return { blocked: p.status === 'done' ? '已经完成' : '已经在建', techLock: null };
  }
  if (tb.minPhase !== undefined && s.phase.current < tb.minPhase) return { blocked: `要到${phaseName(tb.minPhase)}才能立项`, techLock: null };
  const lock = techProjectLock(s, id);
  if (lock !== null) return { blocked: `要先研究「${lock.label}」`, techLock: lock.label };
  if (id === 'terafabModule') {
    let done1 = false, mods = 0;
    for (const p of s.projects.list) {
      if (p.template === 'terafab' && p.status === 'done') done1 = true;
      if (p.template === 'terafabModule' && p.status !== 'cancelled') mods++;
    }
    if (!done1) return { blocked: '要等 Terafab 一期完工，才能追加模块', techLock: null };
    if (mods >= TERAFAB_MAX_MODULES) return { blocked: `已达模块数上限 ${TERAFAB_MAX_MODULES} 个`, techLock: null };
  }
  return { blocked: null, techLock: null };
}

const TEMPLATE_NOTES: Readonly<Record<ProjectTemplateId, string>> = {
  groundDataCenter: '建成后装芯片才有算力。并网要排队（排多久不公开，中位数约几年）；自建电源更贵，但建成后不排队，受每年的燃气轮机额度限制。',
  selfPower: '储能配燃气电厂，建成后分给最缺电的机房。储能部分由 Tesla 供货。',
  starshipReflight: '解锁飞船回收复飞：之后每次飞行不再消耗一艘船，入轨成本随复用次数下降。阶段一门槛要单船复飞 10 次。',
  orbitalRefueling: '解锁在轨加注演示（两次不带载荷的飞行）。阶段一门槛要 1 次。',
  launchPad: '多一座 Starship 发射台：年发射能力增加（每座台另有 FAA 年度上限）。',
  satelliteLine: '算力卫星产线：规模是每年能造多少颗。造星还要芯片（建造页签里给在轨分芯片）。',
  starshipV3: '把 Starship 单次运力升到 200 吨（Google Suncatcher 论文采用的目标，设定值）。阶段二起可立项。',
  launchSiteExpansion: '发射场环评扩容：把年上限最低的一座台的年上限乘 1.5；做过扩容的台在“一天多次发射”节点解锁后可升到每年 200 次。阶段二起可立项，可重复。',
  terafab: '自建晶圆厂：完工后每年自产芯片，成本约为外购价的一半，不占外购配额。Tesla 与 SpaceX 各出一半。',
  terafabModule: '追加 Terafab 模块（规模是片/月）：一期完工后、阶段二起才能立项，可重复。每个模块独立爬良率，爬到一半会问你要不要加钱提速。Tesla 与 SpaceX 各出一半。', // M4-B
  // M4-D：月面项目（阶段三起；规模单位与默认规模等界面接线归 H 包）
  lunarBase: '月面基地：建成后月面才运转，Optimus 才能上月面；自带一小块电源。',
  lunarShelterTunnel: 'Boring 在月面挖掩体（规模是体积）：挡辐射、护设备过月夜。挖得多快看自主度。Boring 出钱。',
  regolithSolarPlant: '用月壤造太阳翼（规模是每年多少吨）。有月面 Optimus、电和地球送来的电子件时会自己复制，一年多翻一倍。',
  regolithRadiatorPlant: '用月壤造散热板（规模是每年多少吨）。和太阳翼产线一样会自己复制。',
  regolithStructurePlant: '用月壤造结构件（规模是每年多少吨）。和太阳翼产线一样会自己复制。',
  lunarSolarField: '月面电源（规模是功率）。极地站址常年日照但面积有限，超出的部分在非极地，要过 14 天月夜。',
  lunarStorage: '月面储能（规模是电量）：让非极地的设备在 14 天月夜里不停工。',
  massDriver: '质量投射器（规模是台数）：把月面物料投上轨道，一台每年百万吨级；很耗电，要先有足够的月面电源。',
  // M4-C（规模单位、阶段锁定的显示归界面包）
  optimusLine: `Optimus 产线：规模是满产时每年造多少台（立项规模单条最多 ${OPTIMUS_CAPACITY_PER_YEAR / 1e4} 万台/年；研究「百万台产线」后满产再乘科技倍数），阶段二起才能立项。`
    + `投产后从满产的 ${Math.round(OPTIMUS_LINE_START_SHARE * 100)}% 起步，朝年产目标爬坡；多造的每台还要单位成本和机载芯片。`,
  // M4-L（Record 穷举，加模板必须加这一行；规模单位等界面接线归界面包）
  rectenna: '整流天线（规模是直流输出功率）：接收地球同步轨道上太阳能发电卫星（SPS）送下来的微波，先抵自家地面机房新增的电费，多的卖给世界的 AI 机房。阶段三起才能立项。',
  // M5-A
  beltTug: `小行星带拖船（规模是每年能运多少吨）：把种子和地球配套从地月空间送到 2.7 AU 的小行星带。霍曼航线约 ${BELT_HOHMANN_DAYS} 天，`
    + `快速航线 ${BELT_FAST_TRANSIT_DAYS} 天但每吨占 ${BELT_FAST_COST_MULT} 倍运力。阶段三起可立项，可重复。`,
};

export function selectProjectTemplates(s: GameState): ProjectTemplateView[] {
  const ids = Object.keys(PROJECT_TEMPLATES) as ProjectTemplateId[];
  return ids.map((id) => {
    const tb = PROJECT_TEMPLATES[id];
    const { blocked, techLock } = templateBlocked(s, id);
    const sp = SIZE_SPECS[id];
    return {
      id, label: tb.label, sizeUnit: sp ? sp.unit : null,
      sizeDefault: sp ? sp.def : 1, sizeMin: sp ? sp.min : 1, sizeMax: sp ? sp.max : 1, sizeStep: sp ? sp.step : 1,
      needsPowerSource: id === 'groundDataCenter', repeatable: tb.repeatable, blocked, minPhase: tb.minPhase ?? null, techLock, note: TEMPLATE_NOTES[id],
    };
  });
}

export interface StartProjectPreview {
  template: ProjectTemplateId;
  costUsd: number;
  plannedDays: number;
  /** 正常档的日费用，美元/日。 */
  dailyUsd: number;
  /** 公开的完工区间（游戏日）：计划工期 × 这类项目的拖期区间（90%）。 */
  etaLoDay: number;
  etaHiDay: number;
  /** 拖期区间的两端（倍数）。 */
  etaFactorLo: number;
  etaFactorHi: number;
  /** 典型总花费（按区间的中位数拖期；拖期时按同样的日费用继续花）。 */
  typicalTotalUsd: number;
  capexLineLabel: string;
  /** （R-38）钱从哪来的一句话（同 ProjectView.moneySource）。 */
  moneySource: string;
  blocked: string | null;
  /** （M4-H2）整流天线的占地，km²（按直流输出折算，sps.rectennaAreaM2）；其他模板为 null。 */
  rectennaAreaKm2: number | null;
  /**
   * （G2 / R-35）人手占用：立项前、立项后在建项目要的人手是现有人手的几倍，这个项目自己占几倍，上限（超过不让立）。
   * 超过 1 倍时所有在建项目按 1 / 倍数 的速度推进（最低 LABOUR_MIN_FACTOR）。阶段一人手不算，为 null。
   */
  labour: { before: number; after: number; own: number; limit: number } | null;
  /** （R-35）月壤产线的进口价：已立项的累计规模（kg/年）、免费额度、这一笔起点与终点的边际单价倍数；其他模板为 null。 */
  importPrice: { importedKgPerYear: number; freeKgPerYear: number; mulStart: number; mulEnd: number } | null;
  /** （R-35）出钱的那家公司：名称、现金与年化经营现金流，美元；计划预算是“现金 + 一年经营现金流”的几倍（界面超过 1 倍时提醒）。 */
  payer: { label: string; cashUsd: number; ocfPerYear: number; costRatio: number };
}

export function previewStartProject(s: GameState, t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null): StartProjectPreview {
  const tb = PROJECT_TEMPLATES[t];
  const ps = t === 'groundDataCenter' ? (powerSource ?? 'grid') : null;
  // G2（R-35）：与立项、立项校验同一个价（月壤产线按已立项的累计规模递增计价；固定费用的一次性模板忽略规模）
  const cost = projectCostUsd(s.projects.list, t, tb.costUsd !== null ? 1 : size, ps);
  const days = templatePlannedDays(t);
  // 拖期类别：可重复的模板完工过同类项目之后按 routine（与 projects.slipClassFor 一致）。
  const cls = tb.repeatable && s.projects.list.some((p) => p.template === t && p.status === 'done') ? 'routine' : tb.slip;
  const [a, b] = etaSpreadOf(cls);
  const unit = tb.unit;
  const src = projectMoneySource(s, t, unit);
  const line = src.selfFunded ? null : CAPEX_LINE_OF[tb.costLine];
  const tv = selectProjectTemplates(s).find((x) => x.id === t);
  const load = projectLabourLoad(s, t, cost);
  const imported = isRegolithPlantTemplate(t) ? importedRegolithPlantKgPerYear(s.projects.list) : 0;
  const payerEntity = UNIT_ENTITY[unit];
  const pooled = s.finance.merged && (payerEntity === 'tesla' || payerEntity === 'spacex');
  const payerCash = cashOf(s, payerEntity);
  const payerOcf = pooled ? ocfPerYear(s, 'tesla') + ocfPerYear(s, 'spacex') : ocfPerYear(s, payerEntity);
  return {
    template: t, costUsd: cost, plannedDays: days, dailyUsd: cost / days,
    etaLoDay: s.day + days * a, etaHiDay: s.day + days * b, etaFactorLo: a, etaFactorHi: b, typicalTotalUsd: cost * Math.sqrt(a * b),
    capexLineLabel: line ? CAPEX_LINE_LABELS[line] : '不受资本计划限制',
    moneySource: src.text,
    blocked: tv?.blocked ?? (t === 'optimusLine' ? optimusLineBlockedReason(s, size) : null) ?? projectLabourBlockedReason(s, t, cost),
    rectennaAreaKm2: t === 'rectenna' ? rectennaAreaM2(size) / 1e6 : null,
    labour: load ? { ...load, limit: PROJECT_LABOUR_BLOCK_MULTIPLE } : null,
    importPrice: isRegolithPlantTemplate(t)
      ? { importedKgPerYear: imported, freeKgPerYear: LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR, mulStart: regolithPlantPriceMul(imported), mulEnd: regolithPlantPriceMul(imported + size) }
      : null,
    payer: { label: pooled ? '集团' : ENTITY_LABELS[payerEntity], cashUsd: payerCash, ocfPerYear: payerOcf, costRatio: cost / Math.max(1, payerCash + Math.max(0, payerOcf)) },
  };
}

export interface CommitPreview {
  projectId: string;
  dueDay: number;
  /** 最早能承诺的日子。 */
  minDueDay: number;
  /** 公开的完工区间。 */
  eta: { lo: number; mid: number; hi: number };
  /** 激进系数 0–1（按公开区间中点算）。 */
  aggressiveness: number;
  /** 'early' = 早于区间下沿，'inside' = 区间内，'late' = 晚于上沿。 */
  position: 'early' | 'inside' | 'late';
  /** 按期兑现加多少信誉。 */
  gainOnTime: number;
  /** 逾期每个月扣多少、最多扣多少。 */
  lossPerMonth: number;
  lossMax: number;
  /** 承诺期间估值倍数多出的比例（相对现在）。 */
  valuationBoostAdd: number;
  blocked: string | null;
}

export function previewCommitment(s: GameState, projectId: string, dueDay: number): CommitPreview | null {
  const p = s.projects.list.find((x) => x.id === projectId);
  if (!p) return null;
  const eta = projectEtaInterval(s, p);
  const agg = commitAggressiveness(s, p, dueDay);
  const w = COMMIT_BOOST_BASE_WEIGHT + (1 - COMMIT_BOOST_BASE_WEIGHT) * agg;
  const cur = valuationBoost(s) / COMMIT_VALUATION_BOOST_MAX;
  const minDue = s.day + COMMIT_MIN_LEAD_DAYS;
  let blocked: string | null = null;
  if (p.status !== 'active') blocked = '项目已经结束';
  else if (p.commitment !== null) blocked = '这个项目已经公开承诺过日期';
  else if (dueDay < minDue) blocked = `承诺日期至少要在 ${COMMIT_MIN_LEAD_DAYS} 天之后`;
  return {
    projectId, dueDay, minDueDay: minDue, eta, aggressiveness: agg,
    position: dueDay < eta.lo ? 'early' : dueDay > eta.hi ? 'late' : 'inside',
    gainOnTime: CREDIBILITY_ON_TIME_GAIN * (0.5 + agg), lossPerMonth: CREDIBILITY_LATE_LOSS_PER_MONTH, lossMax: CREDIBILITY_LATE_LOSS_MAX,
    valuationBoostAdd: COMMIT_VALUATION_BOOST_MAX * (1 - (1 - cur) * (1 - w)) - COMMIT_VALUATION_BOOST_MAX * cur,
    blocked,
  };
}

// ============================================================================
// 发射页签
// ============================================================================

export interface VehicleView {
  id: string;
  kind: 'ship' | 'booster';
  flights: number;
  status: string;
  statusLabel: string;
  /** 在造或检修时的完工/可用日；可用时为 null。 */
  readyDay: number | null;
}

export interface PadView {
  index: number;
  label: string;
  /** 这座台的年能力 = min(364 / 周转, 有效年上限)。 */
  flightsPerYearCap: number;
  /** 这座台原本的 FAA 年度上限（环评扩容、“一天多次”节点之前的数）。 */
  faaCap: number;
  /** 这座台现在的有效年上限，次/年（launch.padCapAt：做过环评扩容、解锁“一天多次”之后比 FAA 上限高）。 */
  annualCap: number;
}

export interface LaunchTabView {
  pads: number;
  padList: PadView[];
  /** 单台最短周转，天。 */
  padTurnaroundDays: number;
  targetFlightsPerYear: number;
  /** 发射台的年能力上限与实际计划节奏（= min(计划, 能力)），次/年。 */
  flightsPerYearCap: number;
  flightRate: number;
  /** 机队现在撑得起的年飞行次数（造好的飞船、助推器里少的那一种 × 每艘一年能飞的次数），以及在造的数量。 */
  fleetFlightsPerYear: number;
  shipsBuilding: number;
  boostersBuilding: number;
  flightsTotal: number;
  flightsGame: number;
  failures: number;
  /** 下一次飞行的失败概率。 */
  failureP: number;
  payloadKg: number;
  costPerKg: number;
  /** 当前计划节奏下每次飞行与一年的发射支出，美元。 */
  flightCostUsd: number;
  launchSpendPerYear: number;
  /** 已验证的复用次数（入轨成本按它算）。 */
  verifiedReuses: number;
  reflightUnlocked: boolean;
  refuelUnlocked: boolean;
  refuelsDone: number;
  refuelDemoPending: boolean;
  maxShipReflights: number;
  standDownUntil: number | null;
  vehicles: VehicleView[];
  manifest: { orbitalCompute: number; starlink: number; lunarCargo: number };
  /** （M4-H）地月货运：阶段三起才能分运力；一次送到月面要几架次、每架次装多少 kg、已送到月面的累计 kg。 */
  lunar: { open: boolean; cislunarMultiplier: number; payloadClassKg: number; deliveredKg: number; lostKg: number };
  /** 待发射的算力卫星：质量 kg 与颗数。 */
  waitingKg: number;
  waitingCount: number;
  /** （M4-H2）待发射清单拆开：算力卫星（含计算套件）与 SPS 发射机套件各多少件、多少 kg（两项之和 = waitingCount 的 manifest 部分）。 */
  waiting: { satCount: number; satKg: number; spsCount: number; spsKg: number };
  /** （M4-H2）按现在的 SPS 年建造量，每年要从地球送上轨道的套件质量，kg/年（与算力卫星同一份运力）。 */
  spsKitKgPerYear: number;
  cumDeliveredKg: { orbitalCompute: number; starlink: number };
  falcon: { flightsPerYear: number; costPerKg: number };
  /**
   * Starlink 的运力份额换来什么：一次满载装多少颗 V3、给用户上限加多少户、按现在的 ARPU 折多少年收入。
   * （M4 修复 G1）demandCap：需求上限，户；atDemandCap：按现在的容量，用户上限已经到需求上限（再发 V3 不加用户和收入，只加网络容量）；
   * addsBackhaul：网络容量现在算不算在轨算力的回传带宽（阶段二起）。
   */
  starlink: {
    subscribers: number; arpuUsdPerMonth: number; v3Satellites: number; satsPerFlight: number; subsCapPerFlight: number; revenuePerFlightYear: number;
    demandCap: number; atDemandCap: boolean; addsBackhaul: boolean;
  };
  /** 提示：有卫星在等发射但算力卫星的运力份额为 0。 */
  idleSatellitesWarning: boolean;
  phase1: ThresholdItem[];
}

const VEHICLE_STATUS_LABELS = { building: '在造', ready: '可用', lost: '损失', retired: '退役' } as const;

export function selectLaunchTab(s: GameState): LaunchTabView {
  const st = s.launch.starship;
  const turn = padTurnaroundDays(s);
  const padList: PadView[] = [];
  for (let i = 0; i < st.pads; i++) {
    const faa = padFaaCap(i);
    const cap = padCapAt(s, i);
    padList.push({ index: i, label: i === 0 ? 'Starbase' : `发射台 ${i + 1}`, faaCap: faa, annualCap: cap, flightsPerYearCap: Math.min(DAYS_PER_YEAR / turn, cap) });
  }
  const rate = starshipFlightRate(s);
  const flightCost = s.launch.costPerKg * st.payloadKg;
  const satKg = starlinkSatelliteMassKg();
  const satsPerFlight = satKg > 0 ? st.payloadKg / satKg : 0;
  const sl = s.companies.starlink;
  const capEff = techEffect(s, 'starlinkCapacity');   // 科技（激光链路等）对网络容量的倍数，与 companies.stepCompanies 一致
  const capNow = starlinkCapacityBps(sl) * capEff;
  const capAfter = starlinkCapacityBps({ v3Satellites: sl.v3Satellites + satsPerFlight }) * capEff;
  const slp = starlinkGrowthParams(); // M4 修复 G1：上限 = min(容量 × k, 需求上限)，到了需求上限再发 V3 不加用户上限
  const subsCapPerFlight = starlinkSubscriberCeiling(capAfter, slp) - starlinkSubscriberCeiling(capNow, slp);
  const waitingCount = s.orbital.manifest.reduce((a, m) => a + m.count, 0);
  const waiting = { satCount: 0, satKg: 0, spsCount: 0, spsKg: 0 };
  for (const list of [s.orbital.manifest, s.orbital.held]) {
    for (const m of list) {
      if (m.spec.sps === true) { if (list === s.orbital.manifest) waiting.spsCount += m.count; waiting.spsKg += m.count * m.spec.massKg; }
      else { if (list === s.orbital.manifest) waiting.satCount += m.count; waiting.satKg += m.count * m.spec.massKg; }
    }
  }
  return {
    pads: st.pads, padList, padTurnaroundDays: turn, targetFlightsPerYear: st.targetFlightsPerYear,
    flightsPerYearCap: starshipFlightsPerYearCap(s), flightRate: rate,
    fleetFlightsPerYear: starshipFleetFlightsPerYear(s),
    shipsBuilding: st.vehicles.filter((x) => x.kind === 'ship' && x.status === 'building').length,
    boostersBuilding: st.vehicles.filter((x) => x.kind === 'booster' && x.status === 'building').length,
    flightsTotal: st.flightsTotal, flightsGame: st.flightsGame, failures: st.failures, failureP: starshipFailureP(s),
    payloadKg: st.payloadKg, costPerKg: s.launch.costPerKg, flightCostUsd: flightCost, launchSpendPerYear: flightCost * rate,
    verifiedReuses: verifiedReuses(s),
    reflightUnlocked: st.reflightUnlocked, refuelUnlocked: st.refuelUnlocked,
    refuelsDone: st.refuelsDone, refuelDemoPending: st.refuelDemoPending, maxShipReflights: st.maxShipReflights,
    standDownUntil: st.standDownUntil > s.day ? st.standDownUntil : null,
    vehicles: st.vehicles.map((v) => ({
      id: v.id, kind: v.kind, flights: v.flights, status: v.status, statusLabel: v.status === 'ready' && v.readyDay > s.day ? '检修' : VEHICLE_STATUS_LABELS[v.status],
      readyDay: v.readyDay > s.day ? v.readyDay : null,
    })),
    manifest: { orbitalCompute: s.launch.manifest.orbitalCompute, starlink: s.launch.manifest.starlink, lunarCargo: s.launch.manifest.lunarCargo ?? 0 },
    lunar: {
      open: s.phase.current >= 3, cislunarMultiplier: s.launch.cislunarMultiplier, payloadClassKg: s.launch.payloadClassKg.lunarCargo,
      deliveredKg: s.launch.cum.deliveredKg.lunarCargo, lostKg: s.launch.cum.lostKg.lunarCargo,
    },
    waitingKg: manifestKg(s.orbital),
    waitingCount,
    waiting,
    spsKitKgPerYear: s.phase.current >= LUNAR_PHASE ? s.orbital.sps.buildRateWPerYear * SPS_KIT_KG_PER_W : 0,
    cumDeliveredKg: { ...s.launch.cum.deliveredKg },
    falcon: { ...s.launch.falcon },
    starlink: {
      subscribers: sl.subscribers, arpuUsdPerMonth: sl.arpuUsdPerMonth, v3Satellites: sl.v3Satellites, satsPerFlight, subsCapPerFlight,
      revenuePerFlightYear: subsCapPerFlight * sl.arpuUsdPerMonth * 12,
      demandCap: slp.demandCap, atDemandCap: starlinkSubscriberCeiling(capNow, slp) >= slp.demandCap, addsBackhaul: s.phase.current >= 2,
    },
    idleSatellitesWarning: waitingCount > 0 && s.launch.manifest.orbitalCompute <= 0,
    phase1: s.phase.current === 1 ? phaseThresholds(s) : [],
  };
}

/** 入轨成本的走势：历史缓冲里的 (小数年, 美元/kg)。 */
export function selectLaunchCostHistory(s: GameState): { year: number[]; usdPerKg: number[] } {
  return { year: s.history.cols.day.map(dayToYear), usdPerKg: s.history.cols.launchUsdPerKg.slice() };
}

export interface LaunchPlanPreview {
  flightsPerYear: number;
  /** 实际节奏 = min(计划, 发射台能力)。 */
  effectiveFlightsPerYear: number;
  costPerKg: number;
  spendPerYear: number;
  /** 一年送入轨道的质量：算力卫星与 Starlink 两头（按份额；算力卫星不超过实际造好的），kg/年。 */
  computeKgPerYear: number;
  starlinkKgPerYear: number;
  /** （M4-H）一年送到月面的质量：分到地月货运的运力 ÷ 地月架次倍数，kg/年（份额 0 或还没到阶段三为 0）。 */
  lunarKgPerYear: number;
  /** （M4-H）为了送这些货，地月货运份额一年占用的运力，kg/年（送到月面的 kg × 架次倍数）。 */
  lunarCapacityKgPerYear: number;
}

/** 改年飞行次数与运力份额之前的预览：入轨成本（固定成本按节奏摊）与一年的发射支出。 */
export function previewLaunchPlan(s: GameState, flightsPerYear: number, computeShare: number, lunarShare = 0): LaunchPlanPreview {
  const st = s.launch.starship;
  const cap = starshipFlightsPerYearCap(s);
  const eff = Math.min(Math.max(0, flightsPerYear), cap);
  const costPerKg = starshipCostPerKgFrom({
    ...starshipStartCostInputs(), reuses: verifiedReuses(s), pads: st.pads, flightsPerYear: eff > 0 ? eff : Math.max(1, cap), payloadKg: st.payloadKg,
  });
  const kg = eff * st.payloadKg;
  return {
    flightsPerYear, effectiveFlightsPerYear: eff, costPerKg, spendPerYear: costPerKg * kg,
    computeKgPerYear: kg * computeShare, starlinkKgPerYear: kg * (1 - computeShare - lunarShare),
    lunarKgPerYear: lunarShare > 0 ? (kg * lunarShare) / s.launch.cislunarMultiplier : 0, lunarCapacityKgPerYear: kg * lunarShare,
  };
}

// ============================================================================
// 建造页签
// ============================================================================

export interface SatDesignView {
  panelShare: number;
  radiatorShare: number;
  computeShare: number;
  massKg: number;
  powerW: number;
  heatW: number;
  chipW: number;
  effectiveW: number;
  flopsPerJ: number;
  binding: Constraint;
  /** （M4-H）这个设计的壳层、规格档；单星比功率 = 有效功率 / 整星质量，W/kg。 */
  shell: ShellId;
  sizeClass: SatSizeClass;
  specificPowerWPerKg: number;
}

export interface GroundSiteView {
  id: string;
  label: string;
  status: 'queued' | 'online';
  capacityW: number;
  chipW: number;
  powerW: number;
  gridW: number;
  selfPowerW: number;
  /** 已建成、等燃气轮机额度接通的自建电源，W。 */
  pendingSelfPowerW: number;
  effectiveW: number;
  queuedGridW: number;
}

export interface ChipsView {
  inventoryW: number;
  quotaWPerYear: number;
  orderWPerYear: number;
  /** 外购最多能到多少（配额 + 超配额上限），W/年；超配额部分的加价倍数。 */
  purchaseCapWPerYear: number;
  overQuotaPremium: number;
  overQuotaMaxShare: number;
  priceUsdPerW: number;
  split: { ground: number; orbital: number };
  /** 两个目的地现在能领到的芯片，W。 */
  availableW: { ground: number; orbital: number };
  flopsPerJ: number;
  terafabBuilt: boolean;
  terafabOutputWPerYear: number;
  /**
   * （M4 修复 G1）库存满：外购暂停（库存够 CHIP_INVENTORY_MAX_DAYS 天的外购到货量）；Terafab 按需减产，只产到“够这么多天的全部到货量”
   * 那条线为止，terafabRunWPerYear 是按现在的库存每天实际产出折成的 W/年（≤ terafabOutputWPerYear；见 chips.stepChips）。
   */
  purchasePaused: boolean;
  terafabRunWPerYear: number;
  /** 提示：有卫星产线但在轨拿不到芯片。 */
  orbitalStarved: boolean;
  /** （M4-H）Terafab 模块（含一期的镜像）；在建的模块数；库存里空间级（耐辐射）芯片的份额（0–1），空间级节点是否已研究。 */
  modules: TerafabModuleView[];
  modulesBuilding: number;
  spaceGradeShare: number;
  spaceGradeUnlocked: boolean;
}

export interface TerafabModuleView {
  id: string;
  /** 一期的镜像为 true（片/月为 0，不显示规模）。 */
  phaseOne: boolean;
  /** 晶圆产能，片/月；满良率产能与现在的产出，W/年。 */
  wafersPerMonth: number;
  capacityWPerYear: number;
  outputWPerYear: number;
  yieldFactor: number;
  /** 爬坡进度 0–1（良率从起点爬到 1）；是否已花钱提速；投产日。 */
  rampProgress: number;
  boosted: boolean;
  onlineDay: number;
}

export interface ComputeView {
  alloc: { lease: number; serve: number; train: number };
  totalW: number;
  leasedW: number;
  spotW: number;
  serveW: number;
  trainW: number;
  trainFlops: number;
  /** 合同租约之外可分配的功率，W。 */
  freeW: number;
  spotUsdPerWYear: number;
  spotCapW: number;
  leasePerYear: number;
  spotPerYear: number;
  serveRevenuePerYear: number;
  serveMarketCapPerYear: number;
  serveCapacityPerYear: number;
  leases: { id: string; tenant: string; powerW: number; usdPerYear: number; endDay: number }[];
  leaseShortfall: boolean;
  grokGapOOM: number;
  /** （M4-H）阶段二起：回传带宽是否封顶了租约 / 现货 / 服务；已卖与可卖的在轨算力（FLOP/s）；回传带宽（bit/s）；可卖功率（W，阶段一为 null = 不封顶）。 */
  backhaulLimited: boolean;
  soldFlops: number;
  sellableFlops: number;
  backhaulBps: number;
  sellableW: number | null;
}

export interface BuildTabView {
  phase: number;
  design: SatDesignView;
  minShare: number;
  productionPerYear: number;
  lineCapacityPerYear: number;
  manifestCount: number;
  fleet: GameState['orbital']['metrics'];
  ground: GroundSiteView[];
  groundTotals: GameState['ground']['metrics'];
  /** 自建电源：今年还能接通多少，W；年额度，W/年。 */
  selfPowerBudgetW: number;
  selfPowerCapWPerYear: number;
  chips: ChipsView;
  compute: ComputeView;
  bottleneck: BottleneckAnalysis;
  /** 提示：算力卫星的运力份额为 0，造好的星发不出去。 */
  launchShareZero: boolean;
  /** （M4-H）轨道壳层、规格档、碰撞风险、回传带宽、离轨、月面物料仓。 */
  orbit: OrbitView;
  /** （M4-H2）待发射清单里的 SPS 套件件数（manifestCount 是整张清单，含它）。 */
  manifestSpsCount: number;
  /** （M4-H2）太阳能发电卫星（SPS）。 */
  sps: SpsView;
}

/** 壳层拥挤档位：利用率不超过警戒线 = 宽松；超过警戒线 = 拥挤（有碰撞级联风险）；到硬上限 = 满了（新卫星要等）。界面只给档位，不给精确概率。 */
export type HazardTier = 'low' | 'warn' | 'cap';

export interface ShellView {
  id: ShellId;
  label: string;
  sats: number;
  capacity: number;
  utilization: number;
  tier: HazardTier;
  /** 这个壳层正在碰撞级联。 */
  cascading: boolean;
  /** 当前设计选的是这个壳层。 */
  selected: boolean;
  /** 日照倍数（相对太阳同步轨道）与不加固时的年剂量，rad(Si)/年。 */
  sunGain: number;
  doseRadPerYear: number;
}

export interface SizeClassView {
  id: SatSizeClass;
  label: string;
  massKg: number;
  /** 平台占整星质量的比例。 */
  busShare: number;
  selected: boolean;
}

export interface CohortView {
  id: string;
  shell: ShellId;
  shellLabel: string;
  count: number;
  source: 'earth' | 'moon';
  launchedDay: number;
  powerW: number;
}

/** （M4-H）月面物料上轨道装配（K 包）的读数：物料仓、待装套件、月面装配的在轨卫星。 */
export interface MoonAssemblyView {
  depotKg: { panel: number; radiator: number; structure: number; total: number };
  /** 物料仓里等物料装配的套件（颗、质量 kg）。 */
  kitsWaiting: number;
  kitsKg: number;
  scrappedKg: number;
  /** 当前设计装一颗卫星要的三类月面物料，kg（阶段三起才有数）。 */
  perKitKg: { panel: number; radiator: number; structure: number };
  /** 待发清单（含扣下的）里已经排着的计算套件预订的物料，kg。 */
  reservedKg: { panel: number; radiator: number; structure: number };
  /** 待发清单里整星与计算套件的颗数（M4-H2：SPS 套件另列在 manifestSpsKits，不再混进 manifestKits）。 */
  manifestWhole: number;
  manifestKits: number;
  manifestSpsKits: number;
  /** 物料仓里等装配的套件中，SPS 套件的件数（kitsWaiting 是计算套件与 SPS 套件之和）。 */
  depotSpsKits: number;
  /** 月面装配的在轨卫星合计：颗数、有效功率；按整星质量、按地球发射质量算的比功率，W/kg。 */
  moon: { satellites: number; effectiveW: number; massKg: number; moonKg: number; specificPowerWPerKg: number; earthSpecificPowerWPerKg: number };
}

export interface OrbitView {
  /** 阶段二起壳层、规格档、离轨才开放。 */
  open: boolean;
  shells: ShellView[];
  sizeClasses: SizeClassView[];
  /** 全机队的整星比功率（有效功率 / 在轨质量，W/kg）；出力系数（平时 1，太阳风暴安全模式下降）；安全模式持续到哪天（没有为 null）。 */
  specificPowerWPerKg: number;
  availability: number;
  stormSafeUntilDay: number | null;
  cascade: { shellLabel: string; untilDay: number } | null;
  /** 因壳层暂停交付或到硬上限而扣下、暂不发射的卫星，颗。 */
  heldCount: number;
  /** 回传带宽，bit/s；回传带宽允许卖的在轨算力与在轨总算力，FLOP/s。 */
  backhaulBps: number;
  sellableFlops: number;
  orbitalFlops: number;
  /** 在轨批次，新的在前（最多 CohortViewCap 个）；总批次数。 */
  cohorts: CohortView[];
  cohortCount: number;
  moonAssembly: MoonAssemblyView;
}

/** 离轨列表最多列这么多个批次（新的在前）；界面呈现，不是游戏性常数。 */
const COHORT_VIEW_CAP = 24;

function hazardTier(u: number): HazardTier {
  return u >= KESSLER_HARD_CAP_SLACK ? 'cap' : u > KESSLER_WARN_UTILIZATION ? 'warn' : 'low';
}

function moonAssemblyView(s: GameState): MoonAssemblyView {
  const o = s.orbital, d = o.depot;
  const need = kitMaterialNeed(o);
  const mc = moonCohortTotals(o);
  let earthKg = 0;
  for (const k of o.cohorts) if (k.source === 'moon') earthKg += k.count * k.spec.earthKg;
  let whole = 0, kits = 0, spsKits = 0, depotSps = 0;
  for (const list of [o.manifest, o.held]) for (const m of list) { if (m.spec.sps === true) spsKits += m.count; else if (m.spec.kit) kits += m.count; else whole += m.count; }
  for (const m of d.kits) if (m.spec.sps === true) depotSps += m.count;
  return {
    depotKg: { panel: d.panelKg, radiator: d.radiatorKg, structure: d.structureKg, total: depotMaterialKg(o) },
    kitsWaiting: depotKitCount(o), kitsKg: depotKitsKg(o), scrappedKg: d.scrappedKg,
    perKitKg: { ...d.perKitKg }, reservedKg: need, manifestWhole: whole, manifestKits: kits, manifestSpsKits: spsKits, depotSpsKits: depotSps,
    moon: {
      satellites: mc.satellites, effectiveW: mc.effectiveW, massKg: mc.massKg, moonKg: mc.moonKg,
      specificPowerWPerKg: mc.massKg > 0 ? mc.effectiveW / mc.massKg : 0, earthSpecificPowerWPerKg: earthKg > 0 ? mc.effectiveW / earthKg : 0,
    },
  };
}

export function selectOrbit(s: GameState): OrbitView {
  const o = s.orbital, d = o.design;
  const cascade = o.kessler.cascadeActive && o.kessler.shell !== null ? { shellLabel: SHELL_LABELS[o.kessler.shell], untilDay: o.kessler.untilDay } : null;
  const cs = o.cohorts;
  const cohorts: CohortView[] = [];
  for (let i = cs.length - 1; i >= 0 && cohorts.length < COHORT_VIEW_CAP; i--) {
    const k = cs[i];
    cohorts.push({ id: k.id, shell: k.shell, shellLabel: SHELL_LABELS[k.shell], count: k.count, source: k.source, launchedDay: k.launchedDay, powerW: k.count * k.spec.powerW });
  }
  return {
    open: s.phase.current >= 2,
    shells: SHELL_IDS.map((id) => {
      const u = shellUtilization(s, id);
      return {
        id, label: SHELL_LABELS[id], sats: o.shells[id].sats, capacity: shellCapacity(s, id), utilization: u, tier: hazardTier(u),
        cascading: o.kessler.cascadeActive && o.kessler.shell === id, selected: d.shell === id,
        sunGain: SHELL_DEFS[id].sunGain, doseRadPerYear: shellDoseRadPerYear(id),
      };
    }),
    sizeClasses: SAT_SIZE_CLASSES.map((id) => ({ id, label: SIZE_CLASS_LABELS[id], massKg: sizeClassMassKg(id), busShare: busShareOf(id), selected: d.sizeClass === id })),
    specificPowerWPerKg: o.metrics.specificPowerWPerKg, availability: o.metrics.availability,
    stormSafeUntilDay: o.stormSafeUntilDay > s.day ? o.stormSafeUntilDay : null,
    cascade, heldCount: heldCount(o),
    backhaulBps: o.metrics.backhaulBps, sellableFlops: o.metrics.sellableFlops, orbitalFlops: o.metrics.flops,
    cohorts, cohortCount: cs.length, moonAssembly: moonAssemblyView(s),
  };
}

export function selectSatDesign(s: GameState): SatDesignView {
  const d = s.orbital.design;
  return previewSatDesign(s, { panelShare: d.panelShare, radiatorShare: d.radiatorShare, computeShare: d.computeShare });
}

/** 配比滑杆拖动时的预览：给定三项份额（和为 1）算单星的发电、散热、芯片与有效功率。 */
export function previewSatDesign(s: GameState, sh: { panelShare: number; radiatorShare: number; computeShare: number }): SatDesignView {
  const d = { ...s.orbital.design, ...sh };
  const x = satSpec(d, currentSatTech(s));
  return {
    panelShare: d.panelShare, radiatorShare: d.radiatorShare, computeShare: d.computeShare, massKg: x.massKg,
    powerW: x.powerW, heatW: x.heatW, chipW: x.chipW, effectiveW: specEffectiveW(x), flopsPerJ: x.flopsPerJ, binding: specBinding(x),
    shell: d.shell, sizeClass: d.sizeClass, specificPowerWPerKg: x.massKg > 0 ? specEffectiveW(x) / x.massKg : 0,
  };
}

function selectChips(s: GameState): ChipsView {
  const c = s.chips;
  return {
    inventoryW: c.inventoryW, quotaWPerYear: c.quotaWPerYear, orderWPerYear: c.orderWPerYear, purchaseCapWPerYear: purchaseCapacityWPerYear(c),
    overQuotaPremium: CHIP_OVER_QUOTA_PREMIUM, overQuotaMaxShare: CHIP_OVER_QUOTA_MAX_SHARE, priceUsdPerW: c.priceUsdPerW,
    split: { ...c.split }, availableW: { ground: availableChipsW(c, 'ground'), orbital: availableChipsW(c, 'orbital') },
    flopsPerJ: c.flopsPerJ, terafabBuilt: c.terafab.built, terafabOutputWPerYear: terafabOutputWPerYear(c),
    purchasePaused: chipPurchasePaused(c), terafabRunWPerYear: terafabRunWPerYear(c),
    orbitalStarved: s.orbital.lineCapacityPerYear > 0 && c.split.orbital <= 0,
    modules: c.modules.map((m) => ({
      id: m.id, phaseOne: isPhaseOneModuleId(m.id), wafersPerMonth: m.wafersPerMonth,
      capacityWPerYear: isPhaseOneModuleId(m.id) ? c.terafab.capacityWPerYear : m.capacityWPerYear,
      outputWPerYear: (isPhaseOneModuleId(m.id) ? c.terafab.capacityWPerYear : m.capacityWPerYear) * m.yieldFactor,
      yieldFactor: m.yieldFactor, rampProgress: m.rampProgress, boosted: m.boosted, onlineDay: m.onlineDay,
    })),
    modulesBuilding: s.projects.list.filter((p) => p.template === 'terafabModule' && p.status === 'active').length,
    spaceGradeShare: c.grade.space + c.grade.standard > 0 ? c.grade.space / (c.grade.space + c.grade.standard) : 0,
    spaceGradeUnlocked: techUnlocked(s, 'spaceGradeChips'),
  };
}

function selectCompute(s: GameState): ComputeView {
  const c = s.compute, m = c.metrics;
  return {
    alloc: { ...c.alloc }, totalW: m.totalW, leasedW: m.leasedW, spotW: m.spotW, serveW: m.serveW, trainW: m.trainW, trainFlops: m.trainFlops,
    freeW: Math.max(0, m.totalW - m.leasedW), spotUsdPerWYear: spotUsdPerWYear(s), spotCapW: c.rent.spotCapW,
    leasePerYear: c.rent.leasePerYear, spotPerYear: c.rent.spotPerYear,
    serveRevenuePerYear: c.serve.revenuePerYear, serveMarketCapPerYear: c.serve.marketCapPerYear, serveCapacityPerYear: c.serve.capacityPerYear,
    leases: c.leases.filter((l) => l.status === 'active').map((l) => ({ id: l.id, tenant: l.tenant, powerW: l.powerW, usdPerYear: l.usdPerMonth * 12, endDay: l.endDay })),
    leaseShortfall: c.leaseShortfall, grokGapOOM: gapOOM(s),
    backhaulLimited: c.backhaulLimited, soldFlops: c.soldFlops, sellableFlops: s.orbital.metrics.sellableFlops, backhaulBps: s.orbital.metrics.backhaulBps,
    sellableW: Number.isFinite(sellableW(s)) ? sellableW(s) : null,
  };
}

export function selectBuildTab(s: GameState): BuildTabView {
  const o = s.orbital, g = s.ground;
  return {
    phase: s.phase.current,
    design: selectSatDesign(s),
    minShare: SAT_MIN_SHARE,
    productionPerYear: o.productionPerYear,
    lineCapacityPerYear: o.lineCapacityPerYear,
    manifestCount: o.manifest.reduce((a, m) => a + m.count, 0),
    fleet: { ...o.metrics },
    ground: g.sites.map((x) => ({
      id: x.id, label: x.label, status: x.status, capacityW: x.capacityW, chipW: x.chipW, powerW: x.gridW + x.selfPowerW,
      gridW: x.gridW, selfPowerW: x.selfPowerW, pendingSelfPowerW: x.pendingSelfPowerW,
      effectiveW: Math.min(x.gridW + x.selfPowerW, x.chipW), queuedGridW: x.queuedGridW,
    })),
    groundTotals: { ...g.metrics },
    selfPowerBudgetW: g.selfPowerBudgetW,
    selfPowerCapWPerYear: selfPowerCapWPerYear(s.day),
    chips: selectChips(s),
    compute: selectCompute(s),
    bottleneck: analyzeBottleneck(s),
    launchShareZero: s.launch.manifest.orbitalCompute <= 0,
    orbit: selectOrbit(s),
    manifestSpsCount: o.manifest.reduce((a, m) => a + (m.spec.sps === true ? m.count : 0), 0),
    sps: selectSps(s),
  };
}

// ============================================================================
// 太阳能发电卫星（SPS，M4 二波 H2）：建造页的 SPS 卡读这里
// ============================================================================

/** SPS 套件造不出来的原因（年建造量大于 0、进度已攒满一件却还没造时才有）。 */
export type SpsStall = 'geo' | 'materials' | 'cash';

export interface SpsView {
  /** 阶段三起才能设年建造量、才有 SPS。 */
  open: boolean;
  lockedReason: string | null;
  /** 年建造量，W（发电）/ 年；一件套件对应的发电 W、地球送的质量 kg、三类月面物料 kg；每瓦发电的地球件 kg、月面物料 kg、电子件美元。 */
  buildRateWPerYear: number;
  moduleW: number;
  moduleEarthKg: number;
  moduleMoonKg: { panel: number; radiator: number; structure: number; total: number };
  perW: { earthKg: number; moonKg: number; txUsd: number };
  /** 下一件套件的建造进度 0–1；造不了时的原因（没有为 null）。 */
  buildProgress: number;
  stalledBy: SpsStall | null;
  /** GEO：槽位数、容量、已占用（在轨 + 在途 + 在仓）、占用比例、满了没有。 */
  geo: { slots: number; capacityW: number; committedW: number; usedShare: number; full: boolean };
  /** 在轨：发电、折合参考系统颗数、总质量与其中月面物料、累计装配发电、在途与在仓的套件。 */
  orbit: {
    generationW: number; satellites: number; massKg: number; moonKg: number; cumAssembledW: number;
    inTransit: { w: number; kg: number }; inDepot: { w: number; kg: number };
  };
  /** 送电：波束、整流天线（容量、折合直流、卡住了没有、没接住的直流、占地 km²、在建几个项目）、送到地面、自用、售出、弃电、需求上限、电价、年收入。 */
  power: {
    beamW: number; rectennaCapW: number; rectennaRawDcW: number; rectennaDcW: number; rectennaLimited: boolean; rectennaMissW: number;
    rectennaAreaKm2: number; rectennaBuilding: number;
    deliveredW: number; selfUseW: number; soldW: number; curtailedW: number; demandCapW: number; priceUsdPerWYear: number; revenueUsdPerYear: number;
  };
}

function spsStall(s: GameState, free: { panel: number; radiator: number; structure: number }, roomW: number): SpsStall | null {
  const sp = s.orbital.sps;
  if (!(sp.buildRateWPerYear > 0) || sp.buildProgressW < SPS_MODULE_W * (1 - 1e-9)) return null;
  if (roomW < SPS_MODULE_W) return 'geo';
  const n = SPS_MODULE_NEED;
  if (free.panel < n.panel || free.radiator < n.radiator || free.structure < n.structure) return 'materials';
  if (cashOf(s, 'spacex') < SPS_MODULE_W * SPS_TX_USD_PER_W) return 'cash';
  return null;
}

export function selectSps(s: GameState): SpsView {
  const o = s.orbital, sp = o.sps, m = sp.metrics;
  const open = s.phase.current >= LUNAR_PHASE;
  const committed = spsCommittedW(o), room = Math.max(0, SPS_GEO_CAPACITY_W - committed);
  const need = kitMaterialNeed(o), d = o.depot;
  const free = { panel: d.panelKg - need.panel, radiator: d.radiatorKg - need.radiator, structure: d.structureKg - need.structure };
  const raw = m.beamW * SPS_ETA_GROUND;
  const limited = raw > sp.rectennaW * (1 + 1e-9) + 1;
  return {
    open, lockedReason: open ? null : `要到${phaseName(LUNAR_PHASE)}才能造太阳能发电卫星（它的太阳阵、散热板和结构都用月面物料）`,
    buildRateWPerYear: sp.buildRateWPerYear,
    moduleW: SPS_MODULE_W, moduleEarthKg: SPS_MODULE_W * SPS_KIT_KG_PER_W,
    moduleMoonKg: { ...SPS_MODULE_NEED, total: SPS_MODULE_NEED.panel + SPS_MODULE_NEED.radiator + SPS_MODULE_NEED.structure },
    perW: { earthKg: SPS_KIT_KG_PER_W, moonKg: SPS_NEED_PER_W.panel + SPS_NEED_PER_W.radiator + SPS_NEED_PER_W.structure, txUsd: SPS_TX_USD_PER_W },
    buildProgress: Math.min(1, sp.buildProgressW / SPS_MODULE_W), stalledBy: open ? spsStall(s, free, room) : null,
    geo: { slots: SPS_GEO_SLOTS, capacityW: SPS_GEO_CAPACITY_W, committedW: committed, usedShare: committed / SPS_GEO_CAPACITY_W, full: room < SPS_MODULE_W },
    orbit: {
      generationW: m.generationW, satellites: m.satellites, massKg: m.massKg, moonKg: m.moonKg, cumAssembledW: sp.cumAssembledW,
      inTransit: { w: m.kitsInTransitW, kg: m.kitsInTransitKg }, inDepot: { w: m.kitsInDepotW, kg: m.kitsInDepotKg },
    },
    power: {
      beamW: m.beamW, rectennaCapW: sp.rectennaW, rectennaRawDcW: raw, rectennaDcW: m.rectennaDcW, rectennaLimited: limited,
      rectennaMissW: limited ? raw - sp.rectennaW : 0, rectennaAreaKm2: rectennaAreaM2(sp.rectennaW) / 1e6,
      rectennaBuilding: s.projects.list.filter((p) => p.template === 'rectenna' && p.status === 'active').length,
      deliveredW: m.deliveredW, selfUseW: m.selfUseW, soldW: m.soldW, curtailedW: m.curtailedW, demandCapW: m.demandCapW,
      priceUsdPerWYear: m.priceUsdPerWYear, revenueUsdPerYear: m.revenueUsdPerYear,
    },
  };
}

export interface SpsBuildPreview {
  wPerYear: number;
  /** 一年造几件套件。 */
  kitsPerYear: number;
  /** 一年要从地球送上轨道的套件质量，kg/年；一年要的三类月面物料，kg/年；一年的电子件花费，美元。 */
  earthKgPerYear: number;
  moonKgPerYear: { panel: number; radiator: number; structure: number; total: number };
  txUsdPerYear: number;
  /** 按现在的发射计划，算力卫星的运力份额每年能送上轨道的质量，kg/年；套件占它的比例（份额为 0 时为 null）。 */
  launchKgPerYear: number;
  launchUse: number | null;
  /** GEO 还剩的发电容量，W；这一年的量放不放得下。 */
  geoRoomW: number;
  fitsGeo: boolean;
  /** 月面投射器现在每年能抛上轨道的质量，kg/年；这一年要的月面物料占它的比例（吞吐为 0 时为 null）。 */
  driverKgPerYear: number;
  driverUse: number | null;
}

/** 年建造量滑杆拖动时的预览（与 sps.buildSpsKits 同一套每瓦系数；只读）。 */
export function previewSpsBuild(s: GameState, wPerYear: number): SpsBuildPreview {
  const w = wPerYear > 0 ? wPerYear : 0;
  const earth = w * SPS_KIT_KG_PER_W;
  const moon = { panel: w * SPS_NEED_PER_W.panel, radiator: w * SPS_NEED_PER_W.radiator, structure: w * SPS_NEED_PER_W.structure, total: 0 };
  moon.total = moon.panel + moon.radiator + moon.structure;
  const st = s.launch.starship;
  const lp = previewLaunchPlan(s, st.targetFlightsPerYear, s.launch.manifest.orbitalCompute, s.launch.manifest.lunarCargo ?? 0);
  const room = Math.max(0, SPS_GEO_CAPACITY_W - spsCommittedW(s.orbital));
  const drv = lunarDriverThroughputKgPerYear(s);
  return {
    wPerYear: w, kitsPerYear: w / SPS_MODULE_W, earthKgPerYear: earth, moonKgPerYear: moon, txUsdPerYear: w * SPS_TX_USD_PER_W,
    launchKgPerYear: lp.computeKgPerYear, launchUse: lp.computeKgPerYear > 0 ? earth / lp.computeKgPerYear : null,
    geoRoomW: room, fitsGeo: w <= room, driverKgPerYear: drv, driverUse: drv > 0 ? moon.total / drv : null,
  };
}

export interface ChipOrderPreview {
  wattsPerYear: number;
  /** 实际能到的年量（不超过配额 × (1 + 超配额上限)），W/年。 */
  deliverableWPerYear: number;
  /** 其中超出配额、按加价买的部分，W/年。 */
  overQuotaWPerYear: number;
  /** 一年的芯片支出，美元/年。 */
  costPerYear: number;
}

export function previewChipOrder(s: GameState, wattsPerYear: number): ChipOrderPreview {
  const c = s.chips;
  const w = Math.max(0, Math.min(wattsPerYear, purchaseCapacityWPerYear(c)));
  const within = Math.min(w, c.quotaWPerYear);
  const over = w - within;
  return { wattsPerYear, deliverableWPerYear: w, overQuotaWPerYear: over, costPerYear: within * c.priceUsdPerW + over * c.priceUsdPerW * CHIP_OVER_QUOTA_PREMIUM };
}

export interface ComputeAllocPreview {
  spotW: number;
  serveW: number;
  trainW: number;
  /** 现货出租的年收入（按现在的现货价），美元/年。 */
  spotRevenuePerYear: number;
  /** 服务收入的粗估（按现在每瓦能挣的钱，不超过市场上限），美元/年。 */
  serveRevenuePerYear: number;
  /** 现货出租超出市场容量、回流给服务与训练的功率，W。 */
  spotOverflowW: number;
  /** （M4-H）阶段二起：回传带宽封顶砍下、转去训练的功率，W（已经从上面的现货 / 服务里扣掉；先砍服务、再砍现货、最后砍租约），以及是否封顶。 */
  backhaulCutW: number;
  backhaulLimited: boolean;
}

/** 算力三分的预览（分法由 compute.splitCompute 与 summarizeCompute 共用；合同租约按现有租约算，回传封顶砍到租约时 rest 不偏大）。 */
export function previewComputeAlloc(s: GameState, a: { lease: number; serve: number; train: number }): ComputeAllocPreview {
  const c = s.compute, m = c.metrics;
  const sp = splitCompute(s, m.totalW, activeLeasedW(c), a, c.rent.spotCapW, newComputeSplit());
  const perW = m.serveW > 0 ? c.serve.capacityPerYear / m.serveW : 0;
  return {
    spotW: sp.spotW, serveW: sp.serveW, trainW: sp.trainW, spotRevenuePerYear: sp.spotW * spotUsdPerWYear(s),
    serveRevenuePerYear: Math.min(sp.serveW * perW, c.serve.marketCapPerYear), spotOverflowW: sp.overflowW,
    backhaulCutW: sp.cutW, backhaulLimited: sp.limited,
  };
}

// ============================================================================
// 决策、日志、历史、阶段
// ============================================================================

/** 这一局的固定信息（菜单用）：种子（同一个种子重开得到同一条世界线）与世界线模式。隐藏的世界线参数不在这里。 */
export interface GameMetaView { seed: number; worldLine: GameState['options']['worldLine'] }

export function selectMeta(s: GameState): GameMetaView {
  return { seed: s.seed, worldLine: s.options.worldLine };
}

/** 待决决策（决策弹层）。 */
export function selectPendingDecision(s: GameState): Decision | null {
  return s.events.pending;
}

/** 最近的日志，最新的在前。 */
export function selectEventLog(s: GameState, limit = 50): (LogEntry & { dateText: string })[] {
  const log = s.events.log;
  const out: (LogEntry & { dateText: string })[] = [];
  for (let i = log.length - 1; i >= 0 && out.length < limit; i--) out.push({ ...log[i], dateText: formatGameDate(log[i].day) });
  return out;
}

/** 历史曲线（图表）：列名 → 数组拷贝。year 列由 day 换算。 */
export function selectHistory(s: GameState, cols: readonly HistoryColumn[] = HISTORY_COLUMNS): { year: number[] } & Partial<Record<HistoryColumn, number[]>> {
  const out: { year: number[] } & Partial<Record<HistoryColumn, number[]>> = { year: s.history.cols.day.map(dayToYear) };
  for (const c of cols) out[c] = s.history.cols[c].slice();
  return out;
}

export interface PhaseView {
  current: number;
  label: string;
  maxPhase: number;
  thresholds: ThresholdItem[];
  enteredDay: number[];
  /** 这一阶段的门槛是否已经接入判定；false 时进度照常显示，但达成了也不会进入下一阶段。 */
  judged: boolean;
}

export function selectPhase(s: GameState): PhaseView {
  return { current: s.phase.current, label: PHASE_LABELS[s.phase.current], maxPhase: MAX_PHASE, thresholds: phaseThresholds(s), enteredDay: s.phase.enteredDay.slice(), judged: s.phase.current <= LAST_JUDGED_PHASE };
}

/** 场景视图需要的少量数（Canvas 2D）。 */
export interface SceneView {
  day: number;
  phase: number;
  groundW: number;
  orbitalSatellites: number;
  orbitalW: number;
  starlinkSatellites: number;
  playerPowerW: number;
  /** （M4-H2 合并时补）SPS 的太阳阵发电，W；阶段三之前为 0。场景条在它大于 0 时单列一项（在轨的“颗 · W”只数算力卫星）。 */
  spsW: number;
  /** 各地面机房的有效功率，W（亮点的大小）；在线与否。 */
  groundSites: { id: string; effectiveW: number; online: boolean }[];
  /** 2027 年以来的 Starship 飞行次数（场景按增量画发射轨迹）。 */
  flightsGame: number;
  standDown: boolean;
}

export function selectScene(s: GameState): SceneView {
  return {
    day: s.day,
    phase: s.phase.current, groundW: s.ground.metrics.effectiveW, orbitalSatellites: s.orbital.metrics.satellites,
    orbitalW: s.orbital.metrics.effectiveW, starlinkSatellites: s.companies.starlink.satellites, playerPowerW: playerPowerW(s),
    spsW: s.orbital.sps.metrics.generationW,
    groundSites: s.ground.sites.map((x) => ({ id: x.id, effectiveW: Math.min(x.gridW + x.selfPowerW, x.chipW), online: x.status === 'online' })),
    flightsGame: s.launch.starship.flightsGame,
    standDown: s.launch.starship.standDownUntil > s.day,
  };
}

// ============================================================================
// M3 第二波：数据页签、预测题记录、监督与委托
// ============================================================================

export interface BottleneckShareView {
  key: GroupConstraint;
  label: string;
  /** 在历史记录点上，这一环是“最紧的一环”的比例（0–1）。 */
  share: number;
  modeled: boolean;
}

/** 一道预测题的记录行。结果在揭晓前为 null（隐藏）；Brier 只有作答并揭晓后才有。 */
export interface ForecastRecordView {
  id: string;
  text: string;
  askedDateText: string;
  /** 揭晓时刻，小数年。 */
  deadlineYear: number;
  /** open = 还没揭晓；resolved = 已揭晓。 */
  status: 'awaiting' | 'open' | 'resolved';
  /** 你填的概率（0–1）；没作答为 null。 */
  p: number | null;
  outcome: boolean | null;
  brier: number | null;
  resolvedDateText: string | null;
}

export interface ForecastRecordsView {
  /** 最新的在前。 */
  rows: ForecastRecordView[];
  answered: number;
  resolvedAnswered: number;
  /** 已揭晓且作答的题的平均 Brier；没有为 null。 */
  meanBrier: number | null;
}

export function selectForecastRecords(s: GameState): ForecastRecordsView {
  const pend = s.events.pending;
  const rows: ForecastRecordView[] = [];
  let answered = 0, resolvedAnswered = 0, sum = 0;
  const qs = s.signals.questions;
  for (let i = qs.length - 1; i >= 0; i--) {
    const q = qs[i];
    const awaiting = !q.resolved && q.p === null && (q.decisionId === null || (pend !== null && pend.id === q.decisionId));
    if (q.p !== null) answered++;
    const brier = q.resolved && q.p !== null && q.brier !== undefined ? q.brier : null;
    if (brier !== null) { resolvedAnswered++; sum += brier; }
    rows.push({
      id: q.id, text: q.text, askedDateText: formatGameDate(q.askedDay), deadlineYear: q.deadlineT,
      status: q.resolved ? 'resolved' : awaiting ? 'awaiting' : 'open',
      p: q.p, outcome: q.resolved ? q.outcome : null, brier,
      resolvedDateText: q.resolved && q.resolvedDay !== null ? formatGameDate(q.resolvedDay) : null,
    });
  }
  return { rows, answered, resolvedAnswered, meanBrier: resolvedAnswered > 0 ? sum / resolvedAnswered : null };
}

/** 当前待决的预测题（预测题弹层）；待决决策不是预测题时为 null。 */
export interface PendingForecastView {
  decisionId: string;
  text: string;
  deadlineYear: number;
  /** 离揭晓还有几年（以游戏日历算）。 */
  yearsLeft: number;
  /** 之前已揭晓并作答的题数与平均 Brier。 */
  resolvedAnswered: number;
  meanBrier: number | null;
}

export function selectPendingForecast(s: GameState): PendingForecastView | null {
  const d = s.events.pending;
  if (d === null || d.kind !== 'forecastQuestion') return null;
  const q = s.signals.questions.find((x) => x.id === d.ref);
  if (!q) return null;
  const rec = selectForecastRecords(s);
  return {
    decisionId: d.id, text: q.text, deadlineYear: q.deadlineT, yearsLeft: Math.max(0, q.deadlineT - dayToYear(s.day)),
    resolvedAnswered: rec.resolvedAnswered, meanBrier: rec.meanBrier,
  };
}

export interface DataTabView {
  /** 集团瓶颈的当前读数。 */
  bottleneck: BottleneckAnalysis;
  /** 历史上各环节做“最紧一环”的占比；historyPoints 是记录点数。 */
  bottleneckShares: BottleneckShareView[];
  historyPoints: number;
  /** 历史曲线（列式；year 是小数年）。 */
  series: {
    year: number[]; cashUsd: number[]; computeFlops: number[]; groundW: number[]; orbitalW: number[];
    grokGapOOM: number[]; kardashev: number[]; launchUsdPerKg: number[]; credibility: number[];
  };
  forecasts: ForecastRecordsView;
}

export function selectDataTab(s: GameState): DataTabView {
  const c = s.history.cols;
  const n = c.bottleneck.length;
  const counts = new Array<number>(GROUP_CONSTRAINTS.length).fill(0);
  for (let i = 0; i < n; i++) { const k = c.bottleneck[i]; if (k >= 0 && k < counts.length) counts[k]++; }
  const analysis = analyzeBottleneck(s);
  const modeled = new Map(analysis.group.readings.map((r) => [r.key, r.modeled] as const));
  return {
    bottleneck: analysis,
    bottleneckShares: GROUP_CONSTRAINTS.map((k, i) => ({
      key: k, label: GROUP_CONSTRAINT_LABELS[k], share: n > 0 ? counts[i] / n : 0, modeled: modeled.get(k) ?? true,
    })),
    historyPoints: n,
    series: {
      year: c.day.map(dayToYear), cashUsd: c.cashUsd.slice(), computeFlops: c.computeFlops.slice(), groundW: c.groundW.slice(),
      orbitalW: c.orbitalW.slice(), grokGapOOM: c.grokGapOOM.slice(), kardashev: c.kardashev.slice(),
      launchUsdPerKg: c.launchUsdPerKg.slice(), credibility: c.credibility.slice(),
    },
    forecasts: selectForecastRecords(s),
  };
}

export interface DelegationDomainView {
  domain: DelegationDomain;
  label: string;
  autonomy: Autonomy;
  /** 现在占几格监督容量（自动研究在研发自动化之后会被放大）。 */
  slots: number;
  /** 各自主程度（下标 0–3）现在委托会占几格：自动研究带上限速和这一档的负荷倍数（oversight.domainSlotsAt），其余域是基准格数。 */
  slotsByAutonomy: readonly number[];
  /** 调度员最近一次替这个域做操作的游戏日；没做过为 null。 */
  lastRunDay: number | null;
  /** 不能委托的原因（这一块还没开放、还没研究出调度员等）；可以委托时为 null。 */
  lockedReason: string | null;
  /** 只有“自动研究”域有（其余为 null）：委托对研究速度的效果。 */
  research: AutoResearchEffectView | null;
}

/** 委托“自动研究”对研究速度的效果（与 research.effectiveResearchMultiplier 同一条式子）。 */
export interface AutoResearchEffectView {
  /** 是否已越过研发自动化：之前委托与否、限速多少，研究速度都一样。 */
  pastResearchAutomation: boolean;
  /** 各自主程度（下标 0–3）拿到越过研发自动化以后那部分提速的比例（按数量级算，限速之前）。 */
  shareByAutonomy: readonly number[];
  /** 各自主程度按现在的限速让研究快几倍（相对不委托；越过研发自动化之前都是 1）。 */
  boostByAutonomy: readonly number[];
}

/** 0 到 MAX_AUTONOMY 各档。 */
const AUTONOMY_LEVELS: readonly number[] = Array.from({ length: MAX_AUTONOMY + 1 }, (_, a) => a);

function autoResearchEffect(s: GameState): AutoResearchEffectView {
  const m = researchAmplification(s), th = s.oversight.researchThrottle;
  const none = autoResearchMultiplier(m, 0, th);
  return {
    pastResearchAutomation: pastResearchAutomation(s),
    shareByAutonomy: AUTONOMY_LEVELS.map((a) => AUTORESEARCH_SHARE_BY_AUTONOMY[a] ?? 0),
    boostByAutonomy: AUTONOMY_LEVELS.map((a) => autoResearchMultiplier(m, a, th) / none),
  };
}

/** 业务域不能委托的原因：这一块还没开放 → 没研究出调度员 → 自动研究域没研究出“自动研究”。 */
function delegationLockedReason(s: GameState, d: DelegationDomain, dispatcherUnlocked: boolean): string | null {
  const closed = domainUnavailableReason(s, d);
  if (closed !== null) return closed;
  if (!dispatcherUnlocked) return '先在研究页签研究“调度员”';
  if (d === 'autoResearch' && !techUnlocked(s, 'autoResearch')) return '先在研究页签研究“自动研究”';
  return null;
}

export interface OversightView {
  dispatcherUnlocked: boolean;
  domains: DelegationDomainView[];
  /** 监督容量与占用，格。 */
  capacity: number;
  used: number;
  unsupervised: number;
  founderSlots: number;
  governanceSlots: number;
  /** Neuralink 加的格数与科技加成（倍数之前），格。 */
  otherSlots: number;
  neuralinkLevel: number;
  neuralinkMult: number;
  /** 对齐风险（0–1）、历史峰值、事故阈值、已发生的事故次数。 */
  risk: number;
  peakRisk: number;
  incidentRisk: number;
  incidents: number;
  lostControl: boolean;
  /** 预算：目标与实际花到的（年化），美元/年。 */
  governanceUsdPerYear: number;
  governanceFundedPerYear: number;
  safetyUsdPerYear: number;
  safetyFundedPerYear: number;
  budgetStepUsd: number;
  researchThrottle: number;
  autoResearchDelegated: boolean;
  level: 'ok' | 'warn' | 'danger';
}

function oversightLevel(s: GameState, used: number, capacity: number): 'ok' | 'warn' | 'danger' {
  const o = s.oversight;
  if (o.lostControl || o.risk >= ALIGNMENT_INCIDENT_RISK) return 'danger';
  if (used > capacity || o.unsupervisedSlots > 0 || o.risk > 0) return 'warn';
  return 'ok';
}

export function selectOversight(s: GameState): OversightView {
  const o = s.oversight;
  const dispatcherUnlocked = techUnlocked(s, 'dispatcher');
  const capacity = oversightCapacity(s), used = oversightUsage(s);
  const lv = neuralinkLevel(s);
  return {
    dispatcherUnlocked,
    domains: DELEGATION_DOMAINS.map((d) => ({
      domain: d, label: DELEGATION_DOMAIN_LABELS[d], autonomy: o.delegations[d].autonomy, slots: domainSlots(s, d),
      slotsByAutonomy: AUTONOMY_LEVELS.map((a) => domainSlotsAt(s, d, a)), lastRunDay: o.delegations[d].lastRunDay,
      lockedReason: delegationLockedReason(s, d, dispatcherUnlocked),
      research: d === 'autoResearch' ? autoResearchEffect(s) : null,
    })),
    capacity, used, unsupervised: Math.max(0, o.unsupervisedSlots),
    founderSlots: OVERSIGHT_FOUNDER_SLOTS, governanceSlots: governanceSlots(s), otherSlots: capacity / (NEURALINK_OVERSIGHT_MULT[lv] ?? 1) - OVERSIGHT_FOUNDER_SLOTS - governanceSlots(s), neuralinkLevel: lv, neuralinkMult: NEURALINK_OVERSIGHT_MULT[lv] ?? 1,
    risk: o.risk, peakRisk: o.peakRisk, incidentRisk: ALIGNMENT_INCIDENT_RISK, incidents: o.incidents, lostControl: o.lostControl,
    governanceUsdPerYear: o.governanceUsdPerYear, governanceFundedPerYear: o.governanceFundedPerYear,
    safetyUsdPerYear: o.safetyUsdPerYear, safetyFundedPerYear: o.safetyFundedPerYear,
    budgetStepUsd: OVERSIGHT_BUDGET_STEP_USD, researchThrottle: o.researchThrottle,
    autoResearchDelegated: o.delegations.autoResearch.autonomy > 0,
    level: oversightLevel(s, used, capacity),
  };
}

/** 状态栏的“监督占用 x / y 格”；没有委托、没有风险、也还不能委托时为 null（不占状态栏）。 */
export interface OversightBadgeView {
  used: number;
  capacity: number;
  risk: number;
  level: 'ok' | 'warn' | 'danger';
}

export function selectOversightBadge(s: GameState): OversightBadgeView | null {
  const used = oversightUsage(s), capacity = oversightCapacity(s);
  if (used <= 0 && s.oversight.risk <= 0 && !techUnlocked(s, 'dispatcher')) return null;
  return { used, capacity, risk: s.oversight.risk, level: oversightLevel(s, used, capacity) };
}

export interface DelegationPreview {
  /** 改完之后的占用与容量，格。 */
  usedAfter: number;
  capacity: number;
  overCapacity: boolean;
  /** 这个域改完之后占几格。 */
  domainSlotsAfter: number;
}

/**
 * 把某业务域改成某自主程度之后的占用（只读）。这个域改完占几格用模拟层同一个函数（oversight.domainSlotsAt）：自动研究带
 * 限速和那一档自己的负荷倍数（越过研发自动化以后，档位越高拿到的提速越多，负荷倍数也越大）。
 */
export function previewDelegation(s: GameState, domain: DelegationDomain, autonomy: Autonomy): DelegationPreview {
  const now = domainSlots(s, domain);
  const after = domainSlotsAt(s, domain, autonomy);
  const usedAfter = Math.max(0, oversightUsage(s) - now + after);
  const capacity = oversightCapacity(s);
  return { usedAfter, capacity, overCapacity: usedAfter > capacity, domainSlotsAfter: after };
}

/** 10 亿美元：安全研究预算折算降风险速度的单位（与 oversight.ts 的 USD_PER_BUSD 同一个数）。 */
const PREVIEW_USD_PER_BUSD = 1e9;

interface AlignmentRiskRate {
  /** 无人看管的占用带来的每周上升（0–1 尺度）。 */
  upPerWeek: number;
  /** 安全研究带来的每周下降。 */
  downPerWeek: number;
  /** 净变化（风险已经是 0 时模拟层不会再往下，这里不夹）。 */
  netPerWeek: number;
}

/**
 * 对齐风险每周的变化：与 oversight.stepOversight 里算 up / down 的两行（「对齐风险」那一段）同式，
 * 两个预览（监督预算、自动研究限速）都用这里，免得两边算式走偏。
 * unsupervisedSlots、safetyUsdPerYear 由调用方给：预算预览给滑杆上的目标值，限速预览给实际花到的钱。
 */
function alignmentRiskRate(s: GameState, unsupervisedSlots: number, safetyUsdPerYear: number): AlignmentRiskRate {
  const up = unsupervisedSlots > 0 ? unsupervisedSlots * ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK * techEffect(s, 'alignmentRiskRate') : 0;
  const down = safetyUsdPerYear > 0
    ? (safetyUsdPerYear / PREVIEW_USD_PER_BUSD) * ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK * techEffect(s, 'safetyResearch') : 0;
  return { upPerWeek: up, downPerWeek: down, netPerWeek: up - down };
}

export interface OversightBudgetPreview {
  governanceSlotsAfter: number;
  capacityAfter: number;
  /** 安全研究每周降低的对齐风险（绝对值，0–1 尺度）。 */
  riskDecayPerWeek: number;
}

/** 治理与安全研究预算改到某目标之后的容量与降风险速度（只读；实际花到多少看当天的现金）。 */
export function previewOversightBudget(s: GameState, governanceUsdPerYear: number, safetyUsdPerYear: number): OversightBudgetPreview {
  const add = (governanceUsdPerYear / PREVIEW_USD_PER_BUSD) * GOVERNANCE_SLOTS_PER_BUSD_YEAR;
  const mult = NEURALINK_OVERSIGHT_MULT[neuralinkLevel(s)] ?? 1;
  return {
    governanceSlotsAfter: add,
    capacityAfter: oversightCapacity(s) + (add - governanceSlots(s)) * mult,
    riskDecayPerWeek: alignmentRiskRate(s, 0, safetyUsdPerYear).downPerWeek,
  };
}

// ============================================================================
// M3 第二波：研究页签与世界页签（科技树、研究队列、研究投入、自动研究限速、前沿对手、六个市场、信号面板的读数）
// ============================================================================

/** 节点 id → 定义（与 tech.techNode 同一张表，这里建成表免得每次线性查找）。 */
const TECH_BY_ID: ReadonlyMap<string, TechNodeDef> = new Map(TECH_NODES.map((n) => [n.id, n] as const));
/** 研究支出“没拿满”：实际花到的不到目标的这个比例（界面提示用；容下按天花钱的舍入）。 */
const RESEARCH_UNDERFUNDED_RATIO = 0.995;
/** 世界页签列出的季度读数组数（最新的在前；界面呈现，不是游戏性常数）。后验用全部读数，见 signalPanelInput。 */
const WORLD_TAB_READINGS = 12;

/** 节点在科技树上的状态。project = 由项目承载、还没完成（项目完工即完成，不进研究队列）。 */
export type TechNodeStatus = 'done' | 'researchable' | 'blocked' | 'locked' | 'project';

export interface TechPrereqView {
  id: string;
  label: string;
  done: boolean;
}

export interface TechNodeView {
  id: string;
  branch: TechBranch;
  label: string;
  detail: string;
  evidence: EvidenceTier;
  /** 最早可研究的阶段（1–6）。 */
  phase: number;
  status: TechNodeStatus;
  /** blocked / locked / project 时为什么做不了（一句中文）；done、researchable 为 null。 */
  reason: string | null;
  /** 工作量与已完成的部分，人年（由项目承载的节点为 0）。G8 起是乘过阶段倍数的第一级工作量（tech.techNodeBaseWork），不是节点表的档位值。 */
  workPersonYears: number;
  progressPersonYears: number;
  prereqs: TechPrereqView[];
  /** 完成后置为 true 的解锁标志（界面给中文说明）。 */
  unlocks: readonly TechFlag[];
  /** 在研究队列里的位置（0 起）；不在队列为 null。 */
  queueIndex: number | null;
  /** 点“加入队列”时追加到队尾的节点：缺的研究承载前置按依赖顺序在前，节点自己在最后。不能加时为空，原因在 queueBlocked。 */
  queueAdds: string[];
  queueBlocked: string | null;
  /** 完成的游戏日；没完成为 null。 */
  doneDay: number | null;
  /** （M4-G）下一阶段的节点、现在就能投研究量（预研：做完到所属阶段才生效）。status 仍按当前阶段的规则给。 */
  preResearchable: boolean;
  /** （M4-G）预研做完、所属阶段还没到（效果还没生效）。 */
  preResearched: boolean;
  /** （M4-G）做完的级数（不可重复的节点 0 或 1）；可重复节点的等级上限与下一级工作量（人年），不可重复或做满了为 null。 */
  level: number;
  maxLevel: number | null;
  nextLevelWorkPersonYears: number | null;
  /** （G8）可重复节点（含没有等级上限、向物理极限收敛的那几个）。 */
  repeatable: boolean;
}

export interface TechBranchView {
  branch: TechBranch;
  label: string;
  nodes: TechNodeView[];
  done: number;
  total: number;
  /** 现在可研究、又不在队列里的节点数。 */
  researchable: number;
}

export interface ResearchQueueItemView {
  id: string;
  label: string;
  branchLabel: string;
  workPersonYears: number;
  progressPersonYears: number;
  remainingPersonYears: number;
  /**
   * 开工前还要先做完多少工作量，人年：模拟 tech.stepTech 的分配（每天只给队列里第一个可研究的节点，做完再给下一个，
   * 前置在队列里做完后它才可研究）。排不上（阶段不够、前置不在队列里、等项目完工）为 null。用时 = 工作量 ÷ 研究速度。
   */
  workAheadPersonYears: number | null;
  /** 正在吃研究量的那一个（队列里第一个可研究的节点）。 */
  active: boolean;
  /** 排不上的原因；排得上为 null。 */
  blockedReason: string | null;
  /** （M4-G）下一阶段的节点（预研：做完到所属阶段才生效）。 */
  preResearch: boolean;
}

/** 玩家 Grok 相对前沿的位置（研究页签和世界页签共用）。 */
export interface GrokPositionView {
  /** 训练中的版本相对前沿，OOM（负数 = 落后）；折合月数（前沿不动时为 null）。 */
  gapOOM: number;
  gapMonths: number | null;
  /** 差距拆成训练算力与软件效率两部分，OOM（负数 = 落后）。 */
  computeGapOOM: number;
  softwareGapOOM: number;
  isFrontier: boolean;
  overtakeDay: number | null;
  /** 已发布版本落后前沿的量级（≥ 0），和由它决定的服务价格系数（相对前沿价）。 */
  releasedBehindOOM: number;
  servePriceFactor: number;
  lastReleaseDay: number;
  /** 再训一轮的自动发布日（玩家选的，公开）；没有为 null。 */
  releaseDueDay: number | null;
  /** 平滑后的训练算力是开局的几倍。 */
  trainComputeMultiple: number;
}

/**
 * （G8）向物理极限收敛的可重复节点，研究页一行一个（data/tech.ts 表末带 approach 的五个；发射降本迭代照 M4 留在科技树里）。
 * 现值、下一级与极限都按读点的式子现算（芯片能效 = 当天世界的能效读数 × 科技倍数，Optimus = 当天的 Wright 成本 × 科技倍数，
 * 其余 = 起点值 × 科技倍数），只用玩家自己的量、公开读数和 START 常数。
 */
export interface RepeatableRowView {
  id: string;
  label: string;
  branchLabel: string;
  /** 量的名字与单位（'FLOP/J'、'W/kg'、'美元/台'、'kg/m²'、'天'）；越小越好还是越大越好。 */
  quantity: string;
  unit: string;
  better: 'lower' | 'higher';
  /** 现值（现在的等级）、再做一级之后的值（其他条件不变）、物理极限，同一单位；极限的出处（一句中文）。 */
  current: number;
  next: number;
  limit: number;
  limitSource: string;
  /** 做完的级数（没开始为 0）；离极限的差距这个节点已经走完的比例（0–1，= 1 − (1 − f)^级数）；每级缩小剩余差距的比例 f。 */
  level: number;
  gapClosedShare: number;
  gapClose: number;
  /** 别的进步（世界的芯片、其他节点）已经到了或越过极限：这个节点现在不起作用。 */
  atLimit: boolean;
  /** 下一级还剩的工作量，人年；按现在的研究速度单独做约几天（速度为 0 时为 null）。 */
  remainingPersonYears: number;
  days: number | null;
  /** 在研究队列里的位置（0 起）；不在队列为 null。 */
  queueIndex: number | null;
  /** 现在还不能投研究量的原因（阶段不够、前置没完成）；能投为 null。 */
  reason: string | null;
}

/** （G8）自动研究的一个档位：研究速度相对不委托的倍数，按这个速度做下一级最便宜的可重复节点约几天（没有能做的为 null）。 */
export interface AutoResearchTierView {
  autonomy: number;
  /** 相对不委托（0 档）的研究速度倍数（与监督面板的“研究 ×”同一个数）。 */
  boost: number;
  speedPerYear: number;
  daysPerLevel: number | null;
  /** 现在委托的就是这一档。 */
  current: boolean;
}

export interface ResearchTabView {
  day: number;
  phase: number;
  branches: TechBranchView[];
  queue: ResearchQueueItemView[];
  queueIds: string[];
  queueMax: number;
  /** 队列里没有现在能做的节点：研究量落不到任何节点上。 */
  queueIdle: boolean;
  /** 当前阶段能研究的节点（没锁定、研究承载、所属阶段不高于当前阶段）都做完了：下一批要到下一个阶段才开放。 */
  phaseTreeDone: boolean;
  /** 研究支出：目标、实际花到的（年化）、开局水平，美元/年。underfunded = 资本计划的研究线额度或现金不够，没拿满目标。 */
  spendTargetUsdPerYear: number;
  spendFundedUsdPerYear: number;
  spendStartUsdPerYear: number;
  underfunded: boolean;
  /** 研发人力，人年/年；研究速度，有效人年/年：现在的，和研究线拿满目标支出时的。 */
  laborPersonYearsPerYear: number;
  speedPerYear: number;
  speedAtTargetPerYear: number;
  /** 监管减速给研究速度的倍数（1 = 没有减速）。 */
  regulatoryFactor: number;
  autoResearchUnlocked: boolean;
  autoResearchDelegated: boolean;
  /** 是否已越过研发自动化（oversight.pastResearchAutomation）：之后限速才影响委托出去的自动研究拿到的提速。 */
  pastResearchAutomation: boolean;
  /** 自动研究限速（0–1；1 = 不限速）。只作用于委托出去的自动研究，见 ResearchThrottleView。 */
  throttle: number;
  grok: GrokPositionView;
  /** （G8）向物理极限收敛的可重复节点，一行一个。 */
  repeatables: RepeatableRowView[];
  /** （G8）顶部的时间：现在能做的可重复节点里下一级还剩的工作量最少的那个，和按现在的研究速度约几天（速度为 0 时 days 为 null）；没有能做的为 null。 */
  nextLevel: { id: string; label: string; days: number | null } | null;
  /** （G8）当前阶段的树上还剩几个节点（研究承载、没锁定、没做完，不含可重复节点）、还剩的工作量（人年）、按现在的研究速度约几天。 */
  treeLeftNodes: number;
  treeLeftPersonYears: number;
  treeLeftDays: number | null;
  /** （G8）自动研究各档（0 到最高档）；没研究出“自动研究”时为空。 */
  autoResearchTiers: AutoResearchTierView[];
  /** （G8，“详细”里）每名研发人员折合几名人类研究员：研究速度 ÷ 研发人力（研发人力为 0 时为 null）。界面上已有的两个数之比，不加新信息。 */
  perResearcherMultiple: number | null;
}

/** 当前这一级还剩的工作量，人年（可重复节点按下一级的工作量 tech.techNodeWork）。 */
function remainingWork(s: GameState, n: TechNodeDef): number {
  const left = techNodeWork(s, n) - (s.tech.progress[n.id] ?? 0);
  return left > 0 ? left : 0;
}

/** 可重复节点留在队列里接着做到上限：当前这一级之后各级的工作量之和，人年（没有上限的只算当前这一级）。 */
function laterLevelsWork(s: GameState, n: TechNodeDef): number {
  if (!n.repeatable || n.maxLevel === undefined) return 0;
  let w = techNodeWork(s, n), sum = 0;
  for (let lv = techLevel(s, n) + 1; lv < n.maxLevel; lv++) { w *= TECH_REPEAT_WORK_GROWTH; sum += w; }
  return sum;
}

function techLabel(id: string): string {
  return TECH_BY_ID.get(id)?.label ?? id;
}

/**
 * 与 tech.techPreResearchable 同一条规则（M4-G：含预研下一阶段、可重复节点的下一级），只是“已完成”换成给定的集合
 * （已完成 + 已预研 + 排队模拟里排过的），scheduled 是模拟里排过的节点（不再排第二次）。
 */
function researchableGiven(s: GameState, n: TechNodeDef, finished: ReadonlySet<string>, scheduled: ReadonlySet<string>): boolean {
  if (scheduled.has(n.id)) return false;
  if (s.tech.done.includes(n.id) || s.tech.preResearched.includes(n.id)) return techPreResearchable(s, n);
  if (n.locked || n.carrier.kind !== 'research' || n.phase > s.phase.current + 1) return false;
  return n.prereqs.every((p) => finished.has(p));
}

/** 现在的研发人力，人年/年：按研究线实际花到的钱折算（与 tech.stepTech 同式）；开局第一天之前还没花过钱，按目标支出折算。 */
function researchLaborNow(s: GameState): number {
  return researchLaborFromSpend(s.day > 0 ? s.grok.researchFundedPerYear : s.grok.researchUsdPerYear, s);
}

/**
 * 排队模拟：各队列节点开工前要先做完的工作量（人年），和第一个开工的节点。可重复节点排到时按做到上限算（它留在队列里）。
 * G8：没有等级上限的可重复节点排到以后会一直做下去，排在它后面的节点都排不上（endlessId 记下它；默认策略每天重排，手动排的要自己挪）。
 */
function queueSchedule(s: GameState): { ahead: Map<string, number | null>; firstId: string | null; endlessId: string | null } {
  const t = s.tech;
  const ahead = new Map<string, number | null>();
  for (const id of t.queue) ahead.set(id, null);
  const finished = new Set([...t.done, ...t.preResearched]);
  const scheduled = new Set<string>();
  const left = t.queue.slice();
  let work = 0;
  let firstId: string | null = null;
  let endlessId: string | null = null;
  for (let guard = 0; guard < t.queue.length && endlessId === null; guard++) {
    const i = left.findIndex((id) => {
      const n = TECH_BY_ID.get(id);
      return n !== undefined && researchableGiven(s, n, finished, scheduled);
    });
    if (i < 0) break;
    const n = TECH_BY_ID.get(left[i])!;
    if (firstId === null) firstId = n.id;
    ahead.set(n.id, work);
    work += remainingWork(s, n) + laterLevelsWork(s, n);
    finished.add(n.id);
    scheduled.add(n.id);
    left.splice(i, 1);
    if (n.repeatable && n.maxLevel === undefined) endlessId = n.id;
  }
  return { ahead, firstId, endlessId };
}

/**
 * 队列里排不上的节点为什么排不上。ahead 是排队模拟的结果（queueSchedule）：在队列里、而且排得上的前置不算原因
 * （它会先做完）；在队列里却也排不上的前置才写“前置还排不上”。下一阶段的节点可以预研，阶段不算原因（M4-G）。
 */
function queueWaitReason(s: GameState, n: TechNodeDef, ahead: ReadonlyMap<string, number | null>, endlessId: string | null): string {
  const t = s.tech;
  const parts: string[] = [];
  if (endlessId !== null && n.prereqs.every((p) => t.done.includes(p) || t.preResearched.includes(p) || t.queue.includes(p))
    && n.phase <= s.phase.current + 1) {
    const e = techLabel(endlessId);
    return t.queue.indexOf(n.id) > t.queue.indexOf(endlessId)
      ? `排在没有等级上限的「${e}」后面：它会一直一级一级做下去，要先做这一项就把它上移`
      : `前置排在没有等级上限的「${e}」后面：把前置挪到它前面`;
  }
  if (n.phase > s.phase.current + 1) parts.push(`要到${phaseName(n.phase)}`);
  const missing = n.prereqs.filter((p) => !t.done.includes(p) && !t.preResearched.includes(p));
  const notQueued = missing.filter((p) => !t.queue.includes(p));
  const proj = notQueued.filter((p) => TECH_BY_ID.get(p)?.carrier.kind === 'project');
  const res = notQueued.filter((p) => !proj.includes(p));
  const queuedStuck = missing.filter((p) => t.queue.includes(p) && (ahead.get(p) ?? null) === null);
  if (proj.length > 0) parts.push(`等项目完工：${proj.map(techLabel).join('、')}`);
  if (res.length > 0) parts.push(`前置不在队列里：${res.map(techLabel).join('、')}`);
  if (queuedStuck.length > 0) parts.push(`前置还排不上：${queuedStuck.map(techLabel).join('、')}`);
  return parts.length > 0 ? parts.join('；') : '现在研究不了';
}

/** 由项目承载的节点：对应项目的状态（取最好的那个：完工 > 在建 > 没立项）。 */
function carrierProjectStatus(s: GameState, template: ProjectTemplateId): 'none' | 'active' | 'done' {
  let st: 'none' | 'active' | 'done' = 'none';
  for (const p of s.projects.list) {
    if (p.template !== template) continue;
    if (p.status === 'done') return 'done';
    if (p.status === 'active') st = 'active';
  }
  return st;
}

/** 没完成、也不可研究的节点：状态与原因。 */
function techWait(s: GameState, n: TechNodeDef): { status: TechNodeStatus; reason: string } {
  // 「这部分玩法还没做完」是状态栏已有的说法：界面文字里不写版本号（M4 之类只写在注释里）
  if (n.locked) return { status: 'locked', reason: `锁定：${phaseName(n.phase)}的节点，这部分玩法还没做完` };
  const t = s.tech;
  // M4-G：预研做完的节点等所属阶段；下一阶段的节点可以预研；再往后的要等
  if (t.preResearched.includes(n.id)) return { status: 'blocked', reason: `预研完成，到${phaseName(n.phase)}生效` };
  const missing = n.prereqs.filter((p) => !t.done.includes(p) && !t.preResearched.includes(p)).map(techLabel);
  if (n.carrier.kind === 'project') {
    const tpl = PROJECT_TEMPLATES[n.carrier.template].label;
    const ps = carrierProjectStatus(s, n.carrier.template);
    const why = ps === 'done' ? `项目已完工，等前置完成：${missing.join('、')}` : ps === 'active' ? '项目在建，完工即完成' : '还没立项（到公司页签立项）';
    return { status: 'project', reason: `由项目「${tpl}」承载：${why}` };
  }
  if (n.phase > s.phase.current + 1) return { status: 'blocked', reason: `要到${phaseName(n.phase)}才能研究（${phaseName(n.phase - 1)}起可以预研）` };
  const parts: string[] = [];
  if (n.phase > s.phase.current) parts.push(`${phaseName(n.phase)}的节点：现在可以预研，做完到${phaseName(n.phase)}生效`);
  if (missing.length > 0) parts.push(`前置没完成：${missing.join('、')}`);
  return { status: 'blocked', reason: `${parts.join('；')}（可以先排进队列等着）` };
}

/** 点“加入队列”时要追加的节点：缺的研究承载前置（按依赖顺序）在前，节点自己在最后；前置锁着时给原因。 */
function queueChain(s: GameState, n: TechNodeDef): { adds: string[]; blocked: string | null } {
  const t = s.tech;
  const adds: string[] = [];
  const seen = new Set<string>();
  let blocked: string | null = null;
  const visit = (m: TechNodeDef): void => {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    if (t.done.includes(m.id) || t.preResearched.includes(m.id) || t.queue.includes(m.id)) return;
    if (m.locked) { if (blocked === null) blocked = `前置“${m.label}”还锁着`; return; }
    // M4-G：最多预研下一个阶段（研究行动同样校验）
    if (m.phase > s.phase.current + 1) { if (blocked === null) blocked = `“${m.label}”要到${phaseName(m.phase - 1)}才能预研`; return; }
    if (m.carrier.kind !== 'research') return;          // 由项目承载：等项目完工，不进队列
    for (const p of m.prereqs) { const pn = TECH_BY_ID.get(p); if (pn) visit(pn); }
    adds.push(m.id);
  };
  visit(n);
  return { adds, blocked };
}

function techNodeView(s: GameState, n: TechNodeDef): TechNodeView {
  const t = s.tech;
  const done = t.done.includes(n.id);
  const pre = t.preResearched.includes(n.id);
  const researchable = !done && techResearchable(s, n);
  const wait = done || researchable ? null : techWait(s, n);
  const qi = t.queue.indexOf(n.id);
  const level = techLevel(s, n);
  const more = n.repeatable === true && (n.maxLevel === undefined || level < n.maxLevel);   // 可重复节点还能再做一级
  let queueAdds: string[] = [];
  let queueBlocked: string | null = null;
  if (qi >= 0) queueBlocked = `已在队列第 ${qi + 1} 位`;   // 做完的节点不在队列里（可重复节点做下一级时除外）
  else if (pre) queueBlocked = `已预研完成，到${phaseName(n.phase)}生效`;
  else if (done && !more) queueBlocked = n.repeatable ? `已做到最高的第 ${level} 级` : '已完成';
  else if (done) {
    if (t.queue.length >= TECH_QUEUE_MAX) queueBlocked = `队列最多 ${TECH_QUEUE_MAX} 项，已经排满`;
    else queueAdds = [n.id];                        // 可重复节点：接着做下一级
  } else if (n.carrier.kind !== 'research') queueBlocked = '由项目承载，不用排队';
  else if (n.locked) queueBlocked = '还锁着';
  else {
    const c = queueChain(s, n);
    const room = TECH_QUEUE_MAX - t.queue.length;
    if (c.blocked !== null) queueBlocked = c.blocked;
    else if (c.adds.length > room) queueBlocked = c.adds.length > 1 ? `队列放不下：连同前置要 ${c.adds.length} 个位置，只剩 ${Math.max(0, room)} 个` : `队列最多 ${TECH_QUEUE_MAX} 项，已经排满`;
    else queueAdds = c.adds;
  }
  return {
    id: n.id, branch: n.branch, label: n.label, detail: n.detail, evidence: n.evidence, phase: n.phase,
    status: wait === null ? (done ? 'done' : 'researchable') : wait.status,
    reason: wait === null ? null : wait.reason,
    workPersonYears: techNodeBaseWork(n),
    progressPersonYears: (done && !more) || pre ? techNodeBaseWork(n) : (t.progress[n.id] ?? 0),
    prereqs: n.prereqs.map((p) => ({ id: p, label: techLabel(p), done: t.done.includes(p) })),
    unlocks: n.unlocks, queueIndex: qi >= 0 ? qi : null, queueAdds, queueBlocked, doneDay: t.doneDay[n.id] ?? null,
    preResearchable: n.phase > s.phase.current && techPreResearchable(s, n), preResearched: pre,
    level, maxLevel: n.repeatable && n.maxLevel !== undefined ? n.maxLevel : null,
    nextLevelWorkPersonYears: more ? techNodeWork(s, n) : null,
    repeatable: n.repeatable === true,
  };
}

function grokPosition(s: GameState): GrokPositionView {
  const g = s.grok;
  return {
    gapOOM: gapOOM(s), gapMonths: gapMonths(s), computeGapOOM: computeGapOOM(s), softwareGapOOM: softwareGapOOM(s),
    isFrontier: g.isFrontier, overtakeDay: g.overtakeDay, releasedBehindOOM: releasedBehindOOM(s), servePriceFactor: servePriceFactor(s),
    lastReleaseDay: g.lastReleaseDay, releaseDueDay: g.releaseDueDay,
    trainComputeMultiple: g.Cp0Flops > 0 && g.trainFlopsSmooth > 0 ? g.trainFlopsSmooth / g.Cp0Flops : 1,
  };
}

/** 工作量按某个研究速度要几天（速度不是正数时为 null）。 */
function workDays(work: number, speedPerYear: number): number | null {
  return speedPerYear > 0 ? (work / speedPerYear) * DAYS_PER_YEAR : null;
}

/**
 * 带 approach 的可重复节点：效果倍数为 1 时的基准值（单位见 approach.unit）、“其余”（这个键上别的已生效节点的连乘）、极限折成的倍数。
 * 静态极限的取节点表的 baseValue / limitMul 与 tech.techEffectOthers；随状态变的与读点同式：芯片能效 = 当天公开的世界能效读数（chips.worldChipFlopsPerJ = signals.fpwPublic），
 * Optimus = 当天的 Wright 成本（optimus.optimusUnitCostUsd），“其余”就是缓存里的这个键（这两项不进缓存）。
 */
function approachBasis(s: GameState, n: TechNodeDef): { base: number; others: number; limitMul: number } {
  const a = n.approach!;
  if (a.limitMul !== null && a.baseValue !== null) return { base: a.baseValue, others: techEffectOthers(s, a.key), limitMul: a.limitMul };
  const base = a.key === 'chipEfficiency' ? worldChipFlopsPerJ(s) : optimusUnitCostUsd(s.optimus.cumBuilt);
  return { base, others: techEffect(s, a.key), limitMul: base > 0 ? a.limitValue / base : 1 };
}

/** 可重复节点现在不能投研究量的原因；能投为 null（与 tech.techPreResearchable 同一条规则）。 */
function repeatableWaitReason(s: GameState, n: TechNodeDef): string | null {
  if (techPreResearchable(s, n)) return null;
  if (n.phase > s.phase.current + 1) return `要到${phaseName(n.phase)}才能研究（${phaseName(n.phase - 1)}起可以预研第一级）`;
  if (s.tech.preResearched.includes(n.id)) return `第一级已预研，到${phaseName(n.phase)}生效后才能做下一级`;
  const missing = n.prereqs.filter((p) => !s.tech.done.includes(p) && !s.tech.preResearched.includes(p)).map(techLabel);
  return missing.length > 0 ? `前置没完成：${missing.join('、')}` : '现在研究不了';
}

function repeatableRow(s: GameState, n: TechNodeDef, speedPerYear: number): RepeatableRowView {
  const a = n.approach!;
  const level = s.tech.done.includes(n.id) ? techLevel(s, n) : 0;   // 预研完成、还没生效的第一级不算
  const { base, others, limitMul } = approachBasis(s, n);
  const now = base * others * repeatEffectMul(n, level, others, limitMul);
  const next = base * others * repeatEffectMul(n, level + 1, others, limitMul);
  const left = remainingWork(s, n);
  const qi = s.tech.queue.indexOf(n.id);
  return {
    id: n.id, label: n.label, branchLabel: TECH_BRANCH_LABELS[n.branch], quantity: a.quantity, unit: a.unit, better: a.better,
    current: now, next, limit: a.limitValue, limitSource: a.limitSource,
    level, gapClosedShare: repeatGapClosedShare(n, level), gapClose: a.gapClose,
    atLimit: a.better === 'lower' ? !(limitMul < others) : !(limitMul > others),
    remainingPersonYears: left, days: workDays(left, speedPerYear), queueIndex: qi >= 0 ? qi : null, reason: repeatableWaitReason(s, n),
  };
}

/** 自动研究各档：研究速度 = 现在的速度 × 这一档的放大倍数 ÷ 现在用的放大倍数（research.autoResearchMultiplier，与 techResearchSpeed 同式）。 */
function autoResearchTiers(s: GameState, speedPerYear: number, nextLevelWork: number | null): AutoResearchTierView[] {
  if (!techUnlocked(s, 'autoResearch')) return [];
  const m = researchAmplification(s), th = s.oversight.researchThrottle, cur = s.oversight.delegations.autoResearch.autonomy;
  const now = effectiveResearchMultiplier(s), none = autoResearchMultiplier(m, 0, th);
  return AUTONOMY_LEVELS.map((a) => {
    const ma = autoResearchMultiplier(m, a, th);
    const v = now > 0 ? speedPerYear * (ma / now) : 0;
    return { autonomy: a, boost: none > 0 ? ma / none : 1, speedPerYear: v, daysPerLevel: nextLevelWork === null ? null : workDays(nextLevelWork, v), current: a === cur };
  });
}

export function selectResearchTab(s: GameState): ResearchTabView {
  const t = s.tech, g = s.grok;
  const { ahead, firstId, endlessId } = queueSchedule(s);
  const queue: ResearchQueueItemView[] = [];
  for (const id of t.queue) {
    const n = TECH_BY_ID.get(id);
    if (!n) continue;
    const w = ahead.get(id) ?? null;
    queue.push({
      id, label: n.label, branchLabel: TECH_BRANCH_LABELS[n.branch], workPersonYears: techNodeWork(s, n),
      progressPersonYears: t.progress[id] ?? 0, remainingPersonYears: remainingWork(s, n), workAheadPersonYears: w,
      active: id === firstId, blockedReason: w === null ? queueWaitReason(s, n, ahead, endlessId) : null,
      preResearch: n.phase > s.phase.current,
    });
  }
  const branches: TechBranchView[] = TECH_BRANCHES.map((b) => {
    const nodes = TECH_NODES.filter((n) => n.branch === b).map((n) => techNodeView(s, n));
    return {
      branch: b, label: TECH_BRANCH_LABELS[b], nodes, total: nodes.length,
      done: nodes.filter((x) => x.status === 'done').length,
      researchable: nodes.filter((x) => x.status === 'researchable' && x.queueIndex === null).length,
    };
  });
  const funded = s.day > 0 ? g.researchFundedPerYear : 0;
  const doneSet = new Set(t.done);
  const phaseTreeDone = TECH_NODES.every((n) => n.locked || n.carrier.kind !== 'research' || n.phase > s.phase.current || doneSet.has(n.id));
  const labor = researchLaborNow(s), speed = techResearchSpeed(s, labor);
  // G8：向物理极限收敛的可重复节点；顶部的“下一级约几天”取现在能做的里还剩工作量最少的那个
  const repeatables = TECH_NODES.filter((n) => n.approach !== undefined).map((n) => repeatableRow(s, n, speed));
  let cheapest: RepeatableRowView | null = null;
  for (const r of repeatables) if (r.reason === null && (cheapest === null || r.remainingPersonYears < cheapest.remainingPersonYears)) cheapest = r;
  let treeLeftNodes = 0, treeLeftPersonYears = 0;
  for (const n of TECH_NODES) {
    if (n.locked || n.repeatable || n.carrier.kind !== 'research' || n.phase > s.phase.current || doneSet.has(n.id)) continue;
    treeLeftNodes++;
    treeLeftPersonYears += remainingWork(s, n);
  }
  return {
    day: s.day, phase: s.phase.current, branches, queue, queueIds: t.queue.slice(), queueMax: TECH_QUEUE_MAX, queueIdle: firstId === null,
    phaseTreeDone,
    spendTargetUsdPerYear: g.researchUsdPerYear, spendFundedUsdPerYear: funded, spendStartUsdPerYear: GROK_RESEARCH_USD_PER_YEAR_START,
    underfunded: s.day > 0 && g.researchUsdPerYear > 0 && funded < g.researchUsdPerYear * RESEARCH_UNDERFUNDED_RATIO,
    laborPersonYearsPerYear: labor, speedPerYear: speed,
    speedAtTargetPerYear: techResearchSpeed(s, researchLaborFromSpend(g.researchUsdPerYear, s)),
    regulatoryFactor: regulatorySlowdownFactor(s),
    autoResearchUnlocked: techUnlocked(s, 'autoResearch'), autoResearchDelegated: s.oversight.delegations.autoResearch.autonomy > 0,
    pastResearchAutomation: pastResearchAutomation(s),
    throttle: s.oversight.researchThrottle, grok: grokPosition(s),
    repeatables,
    nextLevel: cheapest === null ? null : { id: cheapest.id, label: cheapest.label, days: cheapest.days },
    treeLeftNodes, treeLeftPersonYears, treeLeftDays: workDays(treeLeftPersonYears, speed),
    autoResearchTiers: autoResearchTiers(s, speed, cheapest === null ? null : cheapest.remainingPersonYears),
    perResearcherMultiple: labor > 0 ? speed / labor : null,
  };
}

export interface ResearchSpendPreview {
  /** 研发人力，人年/年；研究速度，有效人年/年（按现在的 Grok 能力、训练算力与限速，研究线拿满这个支出时）。 */
  laborPersonYearsPerYear: number;
  speedPerYear: number;
  /** 相对现在研究速度的倍数（现在为 0 时为 null）。 */
  speedRatio: number | null;
}

/** 研究支出改到某目标之后的研发人力与研究速度（与 tech.techResearchSpeed 同一条式子；实际花到多少还看资本计划的研究线与现金）。 */
export function previewResearchSpend(s: GameState, usdPerYear: number): ResearchSpendPreview {
  const labor = researchLaborFromSpend(usdPerYear > 0 ? usdPerYear : 0, s);
  const speed = techResearchSpeed(s, labor);
  const now = techResearchSpeed(s, researchLaborNow(s));
  return { laborPersonYearsPerYear: labor, speedPerYear: speed, speedRatio: now > 0 ? speed / now : null };
}

export interface ResearchThrottlePreview {
  /**
   * 这个限速下的研究速度，有效人年/年（研发人力按现在的）。限速只收回委托的自动研究在越过研发自动化以后拿到的那部分提速：
   * 没委托或还没越过时，各个限速下都一样。
   */
  speedPerYear: number;
  /** “自动研究”域占几格（没委托为 0），总占用、容量、超出容量无人看管的部分，格。 */
  autoResearchSlots: number;
  usedSlots: number;
  capacitySlots: number;
  unsupervisedSlots: number;
  /** 对齐风险每周上升多少（无人看管那部分带来的），和扣掉安全研究之后的净变化（0–1 尺度；风险为 0 时不会再往下）。 */
  riskUpPerWeek: number;
  riskNetPerWeek: number;
}

/** 自动研究限速改到 throttle（0–1）之后的研究速度与监督占用（只读：在一份只换了限速的浅拷贝上调模拟层同一组函数）。 */
export function previewResearchThrottle(s: GameState, throttle: number): ResearchThrottlePreview {
  const th = throttle > 0 ? (throttle < 1 ? throttle : 1) : 0;
  const o = s.oversight;
  const alt: GameState = { ...s, oversight: { ...o, researchThrottle: th } };
  const used = oversightUsage(alt), cap = oversightCapacity(s);
  const unsup = used > cap ? used - cap : 0;
  const risk = alignmentRiskRate(s, unsup, o.safetyFundedPerYear);
  return {
    speedPerYear: techResearchSpeed(alt, researchLaborNow(s)), autoResearchSlots: domainSlots(alt, 'autoResearch'),
    usedSlots: used, capacitySlots: cap, unsupervisedSlots: unsup, riskUpPerWeek: risk.upPerWeek, riskNetPerWeek: risk.netPerWeek,
  };
}

/** 自动研究限速这一个设置（滑杆在公司页签的「调度员与监督」卡里；研究页签只读地显示它）。 */
export interface ResearchThrottleView {
  /**
   * 0–1；1 = 不限速。只作用于委托出去的自动研究：占的监督格按比例减少；越过研发自动化以后，委托拿到的那部分提速也按比例
   * 收回（按数量级算）。没委托、或还没越过研发自动化时，研究速度不受它影响。
   */
  throttle: number;
  autoResearchUnlocked: boolean;
  autoResearchDelegated: boolean;
  /** 是否已越过研发自动化（oversight.pastResearchAutomation）。 */
  pastResearchAutomation: boolean;
}

export function selectResearchThrottle(s: GameState): ResearchThrottleView {
  return {
    throttle: s.oversight.researchThrottle,
    autoResearchUnlocked: techUnlocked(s, 'autoResearch'),
    autoResearchDelegated: s.oversight.delegations.autoResearch.autonomy > 0,
    pastResearchAutomation: pastResearchAutomation(s),
  };
}

export interface MarketView {
  key: string;
  label: string;
  phys: boolean;
  /** 市场上限，美元/年：这一类已经交给 AI 的工资，按你的价位折成的收入。 */
  capPerYear: number;
  /** 你最多能卖进去的，美元/年（认知类 = 上限 × 触达比例；体力类现在为 0）。 */
  demandPerYear: number;
  revenuePerYear: number;
  /** 可卖份额（认知类，0–1）；体力类为 null。 */
  saleableShare: number | null;
  /** 体力类的销售渠道（后续版本接上产量才能卖）；认知类为 null。 */
  channel: 'optimus' | 'cybercab' | null;
}

export interface SignalValueView {
  kind: SignalKind;
  label: string;
  unit: string;
  value: number;
}

/** 一组季度读数（带噪声的公开观测）。 */
export interface SignalReadingView {
  day: number;
  t: number;
  dateText: string;
  values: SignalValueView[];
}

/**
 * （M4-M）季度市场数据的日期。世界页签的市场（上限、能卖进去的、可卖份额、收入）与前沿差距都来自这份季度快照：每季度更新一次，
 * 围绕世界线的趋势波动，整季度不变（markets.ts 文件头【季度市场快照】）。
 */
export interface MarketDataView {
  /** 数据所属的游戏日（季度更新的 = 新季度的第一天；开局 = 0；旧存档迁移来的 = 迁移那天）与日期。 */
  asOfDay: number;
  asOfDateText: string;
  /** 下次更新：从这一天起看到新一季的数（= 快照更新日的第二天，新季度的第一天）与日期。 */
  nextUpdateDay: number;
  nextUpdateDateText: string;
}

export interface WorldTabView {
  frontier: GrokPositionView;
  /** （M4-M）市场与前沿读数所属的季度快照的日期。 */
  marketData: MarketDataView;
  /** 六个市场，顺序同 priors.CATS（认知四类在前）。 */
  markets: MarketView[];
  /** 六类收入合计；认知四类需求合计；服务算力能挣的钱（不考虑需求），美元/年。 */
  revenuePerYear: number;
  cognitiveDemandPerYear: number;
  serveCapacityPerYear: number;
  /** 认知类收入卡在哪：服务算力不够（compute）还是能卖的需求不够（demand）。 */
  serveLimitedBy: 'compute' | 'demand';
  /** 最近的季度读数，最新的在前（最多 WORLD_TAB_READINGS 组）；readingCount 是一共有几组。 */
  readings: SignalReadingView[];
  readingCount: number;
  /** 读数噪声的倍数（科技与 Neuralink 让读数更准；1 = 现实里的噪声）。 */
  noiseMultiplier: number;
}

export function selectWorldTab(s: GameState): WorldTabView {
  const mk = s.markets;
  const markets: MarketView[] = mk.cats.map((m, j) => {
    const c = CATS[j];
    const phys = c !== undefined && c.phys;
    const ch = phys ? (MARKET_PHYS_CHANNELS as Readonly<Record<string, 'optimus' | 'cybercab'>>)[m.key] : undefined;
    return {
      key: m.key, label: c !== undefined ? c.label : m.key, phys, capPerYear: m.capPerYear, demandPerYear: m.demandPerYear,
      revenuePerYear: m.revenuePerYear, saleableShare: phys ? null : m.playerShare, channel: ch ?? null,
    };
  });
  const rs = s.signals.readings;
  const readings: SignalReadingView[] = [];
  for (let i = rs.length - 1; i >= 0 && readings.length < WORLD_TAB_READINGS; i--) {
    const r = rs[i];
    readings.push({
      day: r.day, t: r.t, dateText: formatGameDate(r.day),
      values: SIGNAL_KINDS.map((k) => ({ kind: k, label: SIGNAL_LABELS[k].label, unit: SIGNAL_LABELS[k].unit, value: r.values[k] })),
    });
  }
  const snap = mk.snapshot, next = snap.nextDay + 1;
  return {
    frontier: grokPosition(s), markets,
    marketData: { asOfDay: snap.asOfDay, asOfDateText: formatGameDate(snap.asOfDay), nextUpdateDay: next, nextUpdateDateText: formatGameDate(next) },
    revenuePerYear: mk.totalRevenuePerYear, cognitiveDemandPerYear: mk.totalDemandPerYear, serveCapacityPerYear: mk.serveCapacityPerYear,
    serveLimitedBy: mk.serveCapacityPerYear < mk.totalDemandPerYear ? 'compute' : 'demand',
    readings, readingCount: rs.length, noiseMultiplier: signalNoiseMultiplier(s),
  };
}

/**
 * 信号面板后验的输入（交给 Web Worker 算，见 ui/game/signalClient.ts）：主种子、全部季度读数（复制；M5 LKF 起读数里带季度市场快照的
 * 面板记录 snaps）和日志里已经公开的世界线事件。
 * 读数里带着生成时各信号的噪声大小（似然要用），所以它不是给界面显示的视图，不放进 selectAllViews；显示用的读数在
 * selectWorldTab 里（读档检查由它覆盖）。
 */
export interface SignalPanelInput {
  seed: number;
  readings: SignalReading[];
  /** 已经公开的世界线事件（publicWorldEvents）。 */
  events: PublicWorldEvent[];
}

export function signalPanelInput(s: GameState): SignalPanelInput {
  return {
    seed: s.seed,
    // （M5 P5）读数连同每瓦算力（values / logSd 里的可选项）与外部输入时间线（exo，字符串，原样共用）；
    // （M5 LKF）与季度市场快照的面板记录（snaps，逐条复制）
    readings: s.signals.readings.map((r) => {
      const c: SignalReading = { day: r.day, t: r.t, values: { ...r.values }, logSd: { ...r.logSd } };
      if (r.exo !== undefined) c.exo = r.exo;
      if (r.snaps !== undefined) c.snaps = r.snaps.map((x) => ({ ...x }));
      return c;
    }),
    events: publicWorldEvents(s),
  };
}

/** 世界时间（整数时钟上的时刻 t0 + k/52）→ 世界层已推进的周数 k。 */
function worldWeekAt(t: number): number {
  return Math.round((t - T0) * STEPS_PER_YEAR);
}

/** 第一个不早于 x 的世界层时刻是第几周（min k ≥ 0：T0 + k/52 ≥ x，与世界层的整数时钟同一算式）。 */
function firstWorldWeekAtOrAfter(x: number): number {
  let k = Math.max(0, Math.ceil((x - T0) * STEPS_PER_YEAR));
  while (k > 0 && T0 + (k - 1) / STEPS_PER_YEAR >= x) k--;
  while (T0 + k / STEPS_PER_YEAR < x) k++;
  return k;
}

/** events.publicWeeks 的键 → 信号面板的公开事件种类（顺序即输出顺序，与还原函数相同）。监管减速的结束不给（见下）。 */
const PUBLIC_WEEK_KINDS: readonly [string, PublicWorldEvent['kind']][] = [
  ['winter', 'winterStart'], ['winterEnd', 'winterEnd'], ['gov', 'govStart'], ['ms:AR', 'AR'], ['ms:AGI', 'AGI'], ['ms:COG50', 'COG50'],
];

/**
 * 日志里已经公开的世界线事件（信号面板当观测用，见 forecast/signalPanel.ts 的 PUBLIC_EVENT_KINDS）：只取 events.announced 里
 * 已经宣布的。（M5 P5）week = events.publicWeeks 里宣布时登记的世界层周数（events.ts）。登记表里缺的键（不应发生：旧存档读档时
 * save/codec.ts 已用 reconstructPublicWeeks 补齐）按还原值给。
 * 监管减速的结束不给：游戏层的结束日掺了玩家合规换来的提前量，不是世界层的量。
 */
function publicWorldEvents(s: GameState): PublicWorldEvent[] {
  const ann = s.events.announced, reg = s.events.publicWeeks;
  let rebuilt: Record<string, number> | null = null;
  const out: PublicWorldEvent[] = [];
  for (const [key, kind] of PUBLIC_WEEK_KINDS) {
    if (!ann.includes(key)) continue;
    let w: number | undefined = reg?.[key];
    if (w === undefined) { rebuilt ??= reconstructPublicWeeks(s); w = rebuilt[key]; }
    if (w !== undefined) out.push({ kind, week: w });
  }
  return out;
}

/**
 * （M5 P5 起只作迁移与测试的对照）从宣布时就已确定的量还原 events.publicWeeks：announced 里每个公开事件（'winter'、'winterEnd'、'gov'、
 * 'ms:<键>'）宣布那天世界层已经推进的周数（events.ts 在世界层步进后的第一天宣布）。与登记值逐条相同（tests/m5-p5.test.ts 对照）：
 *   里程碑：world.state.ms[键] 是跨过门槛那一步的起点时刻，第二天宣布 → 周数 + 1；
 *   监管减速开始：events.govSeenT（宣布时的世界时间；旧存档没有它时由 govUntil − govLen 还原触发那一步）；
 *   寒冬开始：第一个不早于开始时刻的周（宣布了就说明那时还没到研发自动化）；寒冬结束：到期的那一周与研发自动化宣布的那一周取早的。
 * 只读状态里的这几个字段，所以也能用在读档迁移的纯 JSON 状态上。
 */
export function reconstructPublicWeeks(s: Pick<GameState, 'events' | 'world'>): Record<string, number> {
  const ann = s.events.announced, st = s.world.state, p = s.world.params;
  const out: Record<string, number> = {};
  for (const key of ann) {
    if (key === 'winter') out[key] = firstWorldWeekAtOrAfter(p.winterStart);
    else if (key === 'winterEnd') {
      let end = firstWorldWeekAtOrAfter(p.winterStart + p.winterLen);
      if (st.ms.AR !== undefined) end = Math.min(end, worldWeekAt(st.ms.AR) + 1);
      out[key] = end;
    } else if (key === 'gov') {
      const seen = s.events.govSeenT;
      if (seen !== null && seen !== undefined) out[key] = worldWeekAt(seen);
      else if (st.govUntil !== null) out[key] = worldWeekAt(st.govUntil - p.govLen) + 1;
    } else if (key.startsWith('ms:')) {
      const t = st.ms[key.slice(3) as keyof typeof st.ms];
      if (typeof t === 'number') out[key] = worldWeekAt(t) + 1;
    }
  }
  return out;
}

/** （M5 P5 起只作对照）M5 P5 之前的 publicWorldEvents：全部由还原的周数给出（tests/m5-p5.test.ts 与登记的结果逐条比较）。 */
export function reconstructPublicWorldEvents(s: GameState): PublicWorldEvent[] {
  const ann = s.events.announced, st = s.world.state, p = s.world.params;
  const out: PublicWorldEvent[] = [];
  if (ann.includes('winter')) {
    out.push({ kind: 'winterStart', week: firstWorldWeekAtOrAfter(p.winterStart) });
    if (ann.includes('winterEnd')) {
      let end = firstWorldWeekAtOrAfter(p.winterStart + p.winterLen);
      if (st.ms.AR !== undefined) end = Math.min(end, worldWeekAt(st.ms.AR) + 1);
      out.push({ kind: 'winterEnd', week: end });
    }
  }
  if (ann.includes('gov')) {
    const seen = s.events.govSeenT;
    if (seen !== null && seen !== undefined) out.push({ kind: 'govStart', week: worldWeekAt(seen) });
    else if (st.govUntil !== null) out.push({ kind: 'govStart', week: worldWeekAt(st.govUntil - p.govLen) + 1 });
  }
  for (const k of ['AR', 'AGI', 'COG50'] as const) {
    const t = st.ms[k];
    if (t !== undefined && ann.includes('ms:' + k)) out.push({ kind: k, week: worldWeekAt(t) + 1 });
  }
  return out;
}

// ============================================================================
// M4 二波 H：Optimus 页签与月面页签
// ============================================================================

const RECALL_MODE_LABELS: Readonly<Record<RecallMode, string>> = { none: '没有召回', halt: '停产整改', ship: '带病发货' };

export interface OptimusLineView {
  id: string;
  /** 满产产能（含科技倍数），台/年；现在的年产；投产日。 */
  capacityPerYear: number;
  perYear: number;
  onlineDay: number;
}

export interface OptimusJobsView {
  /** 交给 Grok 的认知类岗位份额（0–1）；占几格监督容量；满份额占几格。 */
  share: number;
  slots: number;
  slotsFull: number;
  /** 调高不了的原因（阶段、Grok 的认知类能力不够）；能调高为 null。调低、归零总是允许。 */
  blockedReason: string | null;
  /** 现在省下的人力成本比例（认知类人力那一份）与新立常规类项目拖期的缩减比例；满份额时的数。 */
  savingNow: number;
  savingMax: number;
  delayCutNow: number;
  delayCutMax: number;
  /** 经营成本里认知类人力占的比例（只有这部分按 saving 省）。 */
  staffOpexShare: number;
}

export interface OptimusTabView {
  phase: number;
  /** 阶段二起才能立产线、才收单位成本与芯片。 */
  phase2Open: boolean;
  lines: OptimusLineView[];
  linesBuilding: number;
  maxLines: number;
  /** 当天年产、玩家的年产目标（null = 维持）、各线满产合计、单线上限（立项规模的基础上限，不含科技倍数），台/年；开局年产（超出它的部分才收成本与芯片）。 */
  perYear: number;
  /** 年产低于各线合计的原因（召回停产整改 / 缺芯片 / 缺钱）；没有缺口为 null。 */
  shortfall: 'recall' | 'chips' | 'cash' | null;
  targetPerYear: number | null;
  capacityPerYear: number;
  lineMaxPerYear: number;
  /** （M4-H2）科技对单线满产的倍数（阶段二起乘「百万台产线」等；1 = 没有）与含倍数的单线满产上限，台/年。 */
  lineTechMultiplier: number;
  lineMaxWithTechPerYear: number;
  startPerYear: number;
  /** 四处存量与部署目标份额。 */
  stock: { factory: number; external: number; lunar: number; idle: number; total: number };
  deployment: { factory: number; external: number; lunar: number; idle: number };
  /** 月面基地建成了（没建成不能把份额给月面）。 */
  moonBaseBuilt: boolean;
  /** 单价（Wright 律后的单位成本），美元/台；累计造出台数；每台的机载芯片，W。 */
  unitCostUsd: number;
  cumBuilt: number;
  chipWPerUnit: number;
  /** 按当前年产，超出开局的部分每年要的芯片（W/年）与单位成本支出（美元/年）；运一台上月面的运费，美元。 */
  chipNeedWPerYear: number;
  extraCostPerYear: number;
  lunarShippingPerUnitUsd: number;
  /** 能力系数（0.25–1，Grok 的能力够不够）；人手系数（项目推进速度的倍数）；人手需求与供给，人年/年；工厂里的 Optimus 提供的劳动。 */
  capabilityFactor: number;
  labourFactor: number;
  labour: { demand: number; supply: number };
  labourFromOptimusPersonYears: number;
  /** 召回：进行中、哪种处理、到哪天（不在进行为 null）；带病发货期间非结构化体力市场的上限倍数。 */
  recall: { active: boolean; mode: RecallMode; modeLabel: string; untilDay: number | null; marketCapFactor: number; shipCapFactor: number };
  jobs: OptimusJobsView;
}

export function selectOptimusTab(s: GameState): OptimusTabView {
  const o = s.optimus;
  const rc = o.recall;
  const jg = s.oversight.jobsToGrok.share;
  return {
    phase: s.phase.current, phase2Open: s.phase.current >= 2,
    lines: o.lines.map((l) => ({ id: l.id, capacityPerYear: optimusLineCapPerYear(s, l), perYear: l.perYear, onlineDay: l.onlineDay })),
    linesBuilding: s.projects.list.filter((p) => p.template === 'optimusLine' && p.status === 'active').length,
    maxLines: OPTIMUS_MAX_LINES,
    perYear: o.perYear, shortfall: optimusShortfallReason(s), targetPerYear: o.targetPerYear, capacityPerYear: optimusCapacityPerYear(s), lineMaxPerYear: OPTIMUS_CAPACITY_PER_YEAR,
    lineTechMultiplier: s.phase.current >= 2 ? techEffect(s, 'optimusLineCap') : 1,
    lineMaxWithTechPerYear: OPTIMUS_CAPACITY_PER_YEAR * (s.phase.current >= 2 ? techEffect(s, 'optimusLineCap') : 1),
    startPerYear: START.tesla.optimusProduction.value,
    stock: { ...o.stock, total: optimusStockTotal(o) },
    deployment: { ...o.deployment },
    moonBaseBuilt: s.lunar.base.built,
    unitCostUsd: o.unitCostUsd, cumBuilt: o.cumBuilt, chipWPerUnit: OPTIMUS_CHIP_W_PER_UNIT,
    chipNeedWPerYear: optimusChipNeedWPerYear(s), extraCostPerYear: optimusExtraCostPerYear(s), lunarShippingPerUnitUsd: lunarShippingCostPerUnitUsd(s),
    capabilityFactor: capabilityFactor(s), labourFactor: labourFactor(s), labour: { demand: o.labour.demand, supply: o.labour.supply },
    labourFromOptimusPersonYears: o.labourPersonYearsPerYear,
    recall: {
      active: rc.active, mode: rc.active ? rc.mode : 'none', modeLabel: RECALL_MODE_LABELS[rc.active ? rc.mode : 'none'],
      untilDay: rc.active ? rc.untilDay : null, marketCapFactor: recallMarketCapFactor(s), shipCapFactor: OPTIMUS_RECALL_SHIP_CAP_FACTOR,
    },
    jobs: {
      share: jg, slots: jobsToGrokSlots(s), slotsFull: JOBS_TO_GROK_SLOTS_FULL, blockedReason: jobsToGrokBlockedReason(s),
      savingNow: 1 - staffCostFactor(s), savingMax: JOBS_TO_GROK_SAVING_MAX, delayCutNow: 1 - jobsToGrokSlipFactor(s), delayCutMax: JOBS_TO_GROK_SLIP_GAIN,
      staffOpexShare: JOBS_TO_GROK_STAFF_OPEX_SHARE,
    },
  };
}

export interface JobsToGrokPreview {
  /** 改完占几格、总占用、容量、是否超出容量（超出的部分无人看管，会累积对齐风险）。 */
  slotsAfter: number;
  usedAfter: number;
  capacity: number;
  overCapacity: boolean;
  /** 认知类人力成本省下的比例（只作用于经营成本里认知类人力那一份）、新立常规类项目拖期的缩减比例。 */
  saving: number;
  delayCut: number;
  /** 调高不了的原因；能调为 null。 */
  blocked: string | null;
}

/** “岗位交给 Grok”改到某份额之后的占格与效果（与 oversight 的 jobsToGrokSlots / staffCostFactor / jobsToGrokSlipFactor 同式；只读）。 */
export function previewJobsToGrok(s: GameState, share: number): JobsToGrokPreview {
  const sh = share > 0 ? (share < 1 ? share : 1) : 0;
  const now = jobsToGrokSlots(s), after = jobsToGrokSlots(s, sh);
  const used = Math.max(0, oversightUsage(s) - now + after), cap = oversightCapacity(s);
  return {
    slotsAfter: after, usedAfter: used, capacity: cap, overCapacity: used > cap,
    saving: sh * JOBS_TO_GROK_SAVING_MAX, delayCut: sh * JOBS_TO_GROK_SLIP_GAIN,
    blocked: sh > s.oversight.jobsToGrok.share ? jobsToGrokBlockedReason(s) : null,
  };
}

export interface LunarTabView {
  /** 阶段三起开放；之前只显示这句。 */
  open: boolean;
  lockedReason: string | null;
  /** 基地：建成与否、上线日、发电 W、储能 Wh、极地站址的份额。 */
  base: { built: boolean; onlineDay: number | null; powerW: number; storageWh: number; polarShare: number };
  /** 月面可用率及它的三个因子（自主度、月夜、剂量）；今天是不是月夜；过一个月夜要的储能 Wh；自主度是靠遥操作还是已经自主（ROB 公开）。 */
  availability: number;
  autonomy: number;
  nightFactor: number;
  doseFactor: number;
  inNight: boolean;
  nightNeedWh: number;
  robPublic: boolean;
  /** 掩体：订下的体积、已掘出的体积、需要的体积（m³）、覆盖率（0–1）、掘进机台数。 */
  shelter: { volumeM3: number; shieldedM3: number; needM3: number; coverage: number; machines: number };
  /** 月壤产线（kg/年）与自复制封顶（kg/年）、产线电力系数、月面 Optimus 台数。 */
  plants: { panel: number; radiator: number; structure: number; total: number; capKgPerYear: number; powerFactor: number };
  optimusOnMoon: number;
  /** 质量投射器：台数（项目条数）、额定吞吐与实际吞吐（kg/年）、额定耗电 W、电力系数。 */
  drivers: { count: number; ratedKgPerYear: number; throughputKgPerYear: number; powerW: number; powerFactor: number };
  /** 月面库存（造好还没投射）、地球送来的物资库存（kg）、累计造出 / 投射 / 损失（kg）。 */
  stockKg: { panel: number; radiator: number; structure: number; total: number };
  cargoStockKg: number;
  cum: { builtKg: number; launchedKg: number; lostKg: number };
  /** 地月货运：分给月面的运力份额、一次送到月面要几架次、累计送到月面的 kg。 */
  cargo: { share: number; cislunarMultiplier: number; deliveredKg: number };
  /** 阶段三的两个门槛：新增在轨质量来自月球的比例、太空功率（W）。 */
  moonMassShare: number;
  moonMassShareTarget: number;
  spacePowerW: number;
  spacePowerTargetW: number;
  /** 太空功率里：在轨计算卫星发电 / SPS 发电（M4-H2）/ 月面电源。 */
  spacePowerParts: { orbitalW: number; spsW: number; lunarW: number };
  /** SPS（地球同步轨道太阳能发电卫星）的太阳阵发电，W（M4-H2：= orbital.sps.metrics.generationW）。 */
  spsPowerW: number;
  /** （M4-H2）月球质量份额的近 364 天窗口：装配进卫星的月面质量与从地球送上轨道的质量，kg（份额 = 月面 ÷ (月面 + 地球)）。 */
  moonMassWindow: { moonKg: number; earthKg: number };
  /** （M4 修复 G2，R-38）掩体的钱：Boring 自己的现金付、不受资本计划管。见 selectBoringFunds。 */
  boring: BoringFundsView;
}

/** （R-38）Boring 的掩体钱：现金够在建的 Boring 项目付几天、要不要补、从哪补（入口都是已有的行动：关联交易、Boring 私募）。 */
export interface BoringFundsView {
  cashUsd: number;
  /** 在建、拨着款的 Boring 项目每天要的钱（按各自的资金档），美元/日。 */
  dailyUsd: number;
  /** 现金够付几天；没有在建的 Boring 项目时为 null。少于 warnDays 天时界面用警告色。 */
  runwayDays: number | null;
  warnDays: number;
  /** 有在建的 Boring 项目今天缺钱停工（projects.projectStalled）。 */
  stalled: boolean;
  /** 补到 topUpDays 天还差多少，美元（不差为 0）。 */
  topUpUsd: number;
  topUpDays: number;
  /**
   * 从受管资金池（未合并时 SpaceX，合并后集团）按关联交易补：金额 = 差额、当年额度余量（超额要罚款）、SpaceX 现金三者取小，
   * 行动 relatedPartyTransfer（spacex → boring，'supply'，与默认策略同一种）；补不了（不差、额度用完、没钱）为 null。
   */
  transferUsd: number | null;
  /** 关联交易补完还差的部分由 Boring 私募：金额不超过本季度的私募额度；不差或不能私募为 null。 */
  equityUsd: number | null;
}

function selectBoringFunds(s: GameState): BoringFundsView {
  let daily = 0, stalled = false;
  for (const p of s.projects.list) {
    if (p.status !== 'active' || UNIT_ENTITY[p.unit] !== 'boring') continue;
    if (p.funding > 0) daily += projectDailyCostUsd(p);
    if (projectStalled(s, p)) stalled = true;
  }
  const cash = cashOf(s, 'boring');
  const topUp = daily > 0 ? Math.max(0, daily * BORING_CASH_TOPUP_DAYS - cash) : 0;
  const room = Math.max(0, RELATED_PARTY_LIMIT_USD_PER_YEAR - s.finance.relatedParty.yearUsd);
  const tr = Math.min(topUp, room, cashOf(s, 'spacex'));
  const rest = topUp - Math.max(0, tr);
  const eq = rest > 0 && equityBlockedReason(s, 'boring') === null ? Math.min(rest, equityRoom(s, 'boring')) : 0;
  return {
    cashUsd: cash, dailyUsd: daily, runwayDays: daily > 0 ? cash / daily : null, warnDays: BORING_CASH_WARN_DAYS, stalled,
    topUpUsd: topUp, topUpDays: BORING_CASH_TOPUP_DAYS, transferUsd: tr > 0 ? tr : null, equityUsd: eq > 0 ? eq : null,
  };
}

export function selectLunarTab(s: GameState): LunarTabView {
  const L = s.lunar, b = L.base;
  const open = s.phase.current >= LUNAR_PHASE;
  const coverage = lunarShelterCoverage(s);
  const st = L.stockKg;
  // M4-H2：自主度读实时的 lunarAutonomy（切片里的 L.autonomy 每天在 stepLunar 开头才更新，ROB 刚公开或刚进阶段三的当天会落后一天，
  // 界面上会出现“自主度 0% · 机器人已自主”）；可用率用同一个数乘，页面自洽。
  const autonomy = lunarAutonomy(s);
  return {
    open, lockedReason: open ? null : `要到${phaseName(LUNAR_PHASE)}才有月面产业`,
    base: { built: b.built, onlineDay: b.built ? b.onlineDay : null, powerW: b.powerW, storageWh: b.storageWh, polarShare: b.polarShare },
    availability: lunarAvailabilityAt(s, autonomy), autonomy, nightFactor: lunarNightFactor(s), doseFactor: lunarDoseFactor(s),
    inNight: inLunarNight(s.day), nightNeedWh: lunarNightNeedWh(s), robPublic: robMilestonePublic(s),
    shelter: { volumeM3: L.shelter.volumeM3, shieldedM3: L.shelter.shieldedM3, needM3: lunarShelterNeedM3(s), coverage, machines: lunarTunnelMachines(s) },
    plants: {
      panel: L.plants.panelKgPerYear, radiator: L.plants.radiatorKgPerYear, structure: L.plants.structureKgPerYear, total: lunarPlantsKgPerYear(s),
      capKgPerYear: lunarPlantCapKgPerYear(s), powerFactor: lunarPlantPowerFactor(s),
    },
    optimusOnMoon: L.optimusOnMoon,
    drivers: {
      count: L.drivers.length, ratedKgPerYear: lunarDriverRatedKgPerYear(s), throughputKgPerYear: lunarDriverThroughputKgPerYear(s),
      powerW: lunarDriverPowerW(s), powerFactor: lunarDriverPowerFactor(s),
    },
    stockKg: { panel: st.panel, radiator: st.radiator, structure: st.structure, total: lunarStockKg(s) },
    cargoStockKg: L.cargo.stockKg,
    cum: { ...L.cum },
    cargo: { share: s.launch.manifest.lunarCargo ?? 0, cislunarMultiplier: s.launch.cislunarMultiplier, deliveredKg: s.launch.cum.deliveredKg.lunarCargo },
    moonMassShare: moonMassShare(s), moonMassShareTarget: PHASE3_MOON_MASS_SHARE,
    spacePowerW: playerSpacePowerW(s), spacePowerTargetW: PHASE3_SPACE_POWER_W,
    spacePowerParts: { orbitalW: s.orbital.metrics.powerW, spsW: s.orbital.sps.metrics.generationW, lunarW: b.powerW },
    spsPowerW: s.orbital.sps.metrics.generationW,
    moonMassWindow: { moonKg: L.window.moonSumKg, earthKg: L.window.earthSumKg },
    boring: selectBoringFunds(s),
  };
}

// ============================================================================
// M5-A：小行星带（阶段四；界面 H5 用）。只经 belt.beltPublicView 读：没有一轮的结束日，也没有世界线参数。
// ============================================================================

export interface BeltView extends BeltPublicView {
  /** 阶段四门槛三项的进度（0–1，界面进度条用）。 */
  progress: { spacePower: number; fab: number; importFree: number };
}

export function selectBelt(s: GameState): BeltView {
  const v = beltPublicView(s);
  const t = v.threshold;
  const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0);
  return {
    ...v,
    progress: {
      spacePower: clamp01(t.spacePowerW / t.spacePowerTargetW), fab: clamp01(v.fab.progressKg / v.fab.targetKg),
      importFree: clamp01(t.importFreeDays / t.importFreeTargetDays),
    },
  };
}

/** 发种子 / 订配套的预览：价格、出发与到达日、占拖船的天数、这条航线最多还能发多少、不能发的原因（钱够不够另看现金）。 */
export function previewBeltShipment(s: GameState, kind: 'seeds' | 'vitamins', kg: number, route: BeltRoute): BeltShipmentQuote {
  return quoteShipment(s, kind, kg, route);
}

/** 读档检查与测试用：全部单参数视图（新加的 select* 要加进来）。 */
export function selectAllViews(s: GameState): unknown[] {
  return [
    selectStatusBar(s), selectCompanyTab(s), selectProjectTemplates(s), selectLaunchTab(s), selectLaunchCostHistory(s), selectBuildTab(s),
    selectDataTab(s), selectOversight(s), selectOversightBadge(s), selectPendingForecast(s),
    selectResearchTab(s), selectWorldTab(s), selectResearchThrottle(s), selectOptimusTab(s), selectLunarTab(s), selectOrbit(s), selectSps(s),
    selectPhase(s), selectScene(s), selectMeta(s), selectPendingDecision(s), selectEventLog(s), selectHistory(s),
    selectBelt(s),
    selectDeepSpace(s), selectDeepSpaceBadge(s), selectFrontierWarning(s), selectFpwSignal(s), selectOversightDeep(s), selectPendingQuestion(s),
  ];
}

// ============================================================================
// 【M5-H5a】局内界面：深空页签、前沿预警、每瓦算力读数、监督卡的深空与风险区间、复制题与参数题的题型。
// 全部只读公开量：舰队与计算层经 beltPublicView / swarmPublicView / brainPublicView（没有一轮的结束日，没有世界线参数），
// 对齐风险只读玩家自己的委托、容量和公开的能力读数（oversight 的纯查询）；前沿差距读季度市场快照。
// ============================================================================

import { deepSpaceBottleneck, DEEP_SPACE_CONSTRAINT_LABELS, type DeepSpaceConstraint } from './bottleneck';
import { swarmPublicView, type SwarmPublicView } from './swarm';
export type { SwarmPublicView };
import { brainPublicView, chipMaxTempK, type BrainPublicView } from './brain';
import {
  alignmentCatchupPerYear, alignmentGapOOM, capabilityLeadOOM, deepSpaceLoad, deepSpaceLockedAutonomy, deepSpaceOpsKg, domainExposure, domainStalled,
  effectiveAutonomy, exposureContributions, exposureShare, missProbability, riskAfterWeeks, riskEquilibrium, weeksUntilRisk,
} from './oversight';
import {
  ALIGNMENT_BRINK_RISK, ALIGN_DOMAIN_WEIGHT, ALIGN_JOBS_AUTONOMY, BRAIN_LAYERS_MAX, DEEPSPACE_CYCLE_MULT_BY_AUTONOMY, DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY,
  FINAL_COMPUTE_W, REPL_CYCLE_LOG_SD, SIDEKICK_LEAD_OOM, SIDEKICK_QUARTERS, SIGNAL_INTERVAL_DAYS, SYMBIOSIS_UNSUP_SHARE_MAX,
} from '../data/balance';
import { questionKind, EXTRA_SIGNAL_LABELS } from './signals';
import { currentPosterior } from './replication';

/** 深空作业这个业务域的委托读数。 */
export interface DeepSpaceDelegationView {
  /** 委托档、现在有效的档（含进行中各轮锁定的）、进行中各轮锁定的最高档。 */
  autonomy: Autonomy;
  effective: number;
  locked: number;
  /** 现在占几格、深空规模负荷倍数、深空质量（舰队 + 计算层），kg。 */
  slots: number;
  load: number;
  opsKg: number;
  /** 各档（下标 0–3）占几格、一轮的自主修正（≥ 1）、光延迟下限（看不住概率的下限）。 */
  slotsByAutonomy: number[];
  cycleMultByAutonomy: number[];
  missFloorByAutonomy: number[];
  stalled: boolean;
  lockedReason: string | null;
  /** 委托到最高档会让看不住占比多（负为少）多少（0–1 尺度；不能委托时为 null）。 */
  exposureDeltaAtMax: number | null;
}

export interface BrainView extends BrainPublicView {
  open: boolean;
  /** 第 1 层最高温度（芯片最高工作温度），K；层数上限。 */
  chipMaxTempK: number;
  layersMax: number;
  /** 规划里各层的温度（没规划为 null）。 */
  planTempsK: number[] | null;
  /** 终局门槛：经过计算层的功率与目标（W）、进度 0–1、第 1 层有没有超过芯片温度。 */
  gate: { computeW: number; targetW: number; progress: number; chipsWithinLimit: boolean };
  /** 回收水星舰队进计算层时最多回收多少（舰队现有质量），kg。 */
  recyclableKg: number;
  /** 第二物质来源的决策问过没有。 */
  matterSourceAsked: boolean;
}

/** 小行星带、水星、套娃脑三段合在一起的深空视图（阶段四起的页签）。 */
export interface DeepSpaceView {
  day: number;
  phase: number;
  phaseText: string;
  /** 阶段四至六今天的主瓶颈（阶段一至三为 null）。 */
  bottleneck: { key: DeepSpaceConstraint | null; label: string };
  /** 公开后验：一轮基准用时（天）与观测轮数；每轮用时的随机波动（对数标准差）。 */
  posterior: { n: number; medianDays: number; lo80Days: number; hi80Days: number; cycleLogSd: number };
  belt: BeltView;
  mercury: SwarmPublicView;
  brain: BrainView;
  delegation: DeepSpaceDelegationView;
}

function deepSpaceDelegation(s: GameState): DeepSpaceDelegationView {
  const dl = s.oversight.delegations.deepSpace;
  const lockedReason = !techUnlocked(s, 'dispatcher') ? '先在研究页签研究“调度员”' : domainUnavailableReason(s, 'deepSpace');
  return {
    autonomy: dl.autonomy, effective: effectiveAutonomy(s, 'deepSpace'), locked: deepSpaceLockedAutonomy(s), slots: domainSlots(s, 'deepSpace'),
    load: deepSpaceLoad(s), opsKg: deepSpaceOpsKg(s),
    slotsByAutonomy: [0, 1, 2, 3].map((a) => domainSlotsAt(s, 'deepSpace', a)),
    cycleMultByAutonomy: DEEPSPACE_CYCLE_MULT_BY_AUTONOMY.slice(), missFloorByAutonomy: DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY.slice(),
    stalled: domainStalled(s, 'deepSpace'), lockedReason,
    exposureDeltaAtMax: lockedReason === null ? previewExposureIf(s, 'deepSpace', MAX_AUTONOMY) - exposureShare(s) : null,
  };
}

function brainView(s: GameState): BrainView {
  const v = brainPublicView(s);
  const layers = s.brain.layers;
  return {
    ...v, open: s.phase.current >= 6, chipMaxTempK: chipMaxTempK(s), layersMax: BRAIN_LAYERS_MAX,
    planTempsK: s.brain.plan === null ? null : s.brain.plan.map((p) => p.tempK),
    gate: {
      computeW: v.metrics.computeW, targetW: FINAL_COMPUTE_W, progress: Math.min(1, v.metrics.computeW / FINAL_COMPUTE_W),
      chipsWithinLimit: layers.length > 0 && layers[0].tempK <= chipMaxTempK(s),
    },
    recyclableKg: s.swarm.fleet.fleetKg, matterSourceAsked: s.brain.matterSourceAsked,
  };
}

export function selectDeepSpace(s: GameState): DeepSpaceView {
  const key = deepSpaceBottleneck(s);
  const p = currentPosterior(s);
  return {
    day: s.day, phase: s.phase.current, phaseText: `${phaseName(s.phase.current)} · ${PHASE_LABELS[s.phase.current]}`,
    bottleneck: { key, label: key === null ? '' : DEEP_SPACE_CONSTRAINT_LABELS[key] },
    posterior: { n: p.n, medianDays: p.medianDays, lo80Days: p.lo80Days, hi80Days: p.hi80Days, cycleLogSd: REPL_CYCLE_LOG_SD },
    belt: selectBelt(s), mercury: swarmPublicView(s), brain: brainView(s), delegation: deepSpaceDelegation(s),
  };
}

/** 状态栏与页签栏在阶段四至六的“阶段名 + 主瓶颈”；阶段一至三为 null。 */
export interface DeepSpaceBadgeView {
  phase: number;
  phaseName: string;
  phaseLabel: string;
  bottleneckKey: DeepSpaceConstraint | null;
  bottleneckLabel: string;
}

export function selectDeepSpaceBadge(s: GameState): DeepSpaceBadgeView | null {
  if (s.phase.current < 4) return null;
  const key = deepSpaceBottleneck(s);
  return {
    phase: s.phase.current, phaseName: phaseName(s.phase.current), phaseLabel: PHASE_LABELS[s.phase.current],
    bottleneckKey: key, bottleneckLabel: key === null ? '' : DEEP_SPACE_CONSTRAINT_LABELS[key],
  };
}

// ---------------------------------------------------------------------------
// 前沿预警（W-21）：差距拆成算力与软件两部分，连续落后的季度数
// ---------------------------------------------------------------------------

export interface FrontierWarningView {
  /** 差距，OOM（负数 = 落后）；算力部分、软件部分。 */
  gapOOM: number;
  computeGapOOM: number;
  softwareGapOOM: number;
  /** 连续落后“预警量级”以上的季度数；转成承包商要的季度数；还剩几个季度。 */
  streakQ: number;
  quartersToSidekick: number;
  quartersLeft: number;
  /** 预警的量级线（个量级）。 */
  leadOOM: number;
  /** 软件差距已经 ≥ 0：落后全在算力上，“加研究预算”帮不上。 */
  softwareOk: boolean;
  /** 算力分配里出租的份额（“把出租的算力收回来训练”有没有东西可收）。 */
  leaseShare: number;
  researchUsdPerYear: number;
}

export function selectFrontierWarning(s: GameState): FrontierWarningView {
  const g = grokPosition(s);
  const streak = s.run.sidekick.streakQ;
  return {
    gapOOM: g.gapOOM, computeGapOOM: g.computeGapOOM, softwareGapOOM: g.softwareGapOOM, streakQ: streak, quartersToSidekick: SIDEKICK_QUARTERS,
    quartersLeft: Math.max(0, SIDEKICK_QUARTERS - streak), leadOOM: SIDEKICK_LEAD_OOM, softwareOk: g.softwareGapOOM >= 0,
    leaseShare: s.compute.alloc.lease, researchUsdPerYear: s.grok.researchUsdPerYear,
  };
}

// ---------------------------------------------------------------------------
// 前沿芯片每瓦算力（P5、W-22）：季度读数与游戏里用的累计最大值
// ---------------------------------------------------------------------------

export interface FpwReadingView {
  day: number;
  dateText: string;
  /** 这一组读数里的每瓦算力，FLOP/s/W；旧存档的读数没有为 null。 */
  value: number | null;
}

export interface FpwSignalView {
  label: string;
  unit: string;
  /** 游戏里用的公开值（起点 H100 与历次读数的累计最大值），FLOP/s/W。 */
  publicValue: number;
  /** 最近一组读数的日期（还没有读数为 null）与下次读数的大致日期。 */
  latestDay: number | null;
  latestDateText: string | null;
  nextDateText: string;
  /** 最近的读数，最新的在前（与世界页签列出的组数一致）。 */
  readings: FpwReadingView[];
}

export function selectFpwSignal(s: GameState): FpwSignalView {
  const rs = s.signals.readings;
  const readings: FpwReadingView[] = [];
  for (let i = rs.length - 1; i >= 0 && readings.length < WORLD_TAB_READINGS; i--) {
    const v = rs[i].values.frontierFlopsPerWatt;
    readings.push({ day: rs[i].day, dateText: formatGameDate(rs[i].day), value: typeof v === 'number' && v > 0 ? v : null });
  }
  const last = rs.length > 0 ? rs[rs.length - 1].day : null;
  return {
    label: EXTRA_SIGNAL_LABELS.frontierFlopsPerWatt.label, unit: EXTRA_SIGNAL_LABELS.frontierFlopsPerWatt.unit, publicValue: s.signals.fpwPublic,
    latestDay: last, latestDateText: last === null ? null : formatGameDate(last), nextDateText: formatGameDate((last ?? 0) + SIGNAL_INTERVAL_DAYS),
    readings,
  };
}

// ---------------------------------------------------------------------------
// 复制题与参数题的题型（快选用）
// ---------------------------------------------------------------------------

export interface PendingQuestionView {
  decisionId: string;
  kind: 'milestone' | 'cycle' | 'param';
  /** 复制题：哪支舰队、第几轮、门槛天数；参数题：门槛年数。 */
  fleet: 'belt' | 'mercury' | null;
  cycleN: number | null;
  thresholdDays: number | null;
  thresholdYears: number | null;
}

export function selectPendingQuestion(s: GameState): PendingQuestionView | null {
  const d = s.events.pending;
  if (d === null || d.kind !== 'forecastQuestion') return null;
  const q = s.signals.questions.find((x) => x.id === d.ref);
  if (!q) return null;
  const m = q.meta;
  const cyc = m !== undefined && 'thresholdDays' in m ? m : null;
  const par = m !== undefined && 'thresholdYears' in m ? m : null;
  return {
    decisionId: d.id, kind: questionKind(q), fleet: cyc ? cyc.fleet : null, cycleN: cyc ? cyc.n : null,
    thresholdDays: cyc ? cyc.thresholdDays : null, thresholdYears: par ? par.thresholdYears : null,
  };
}

// ---------------------------------------------------------------------------
// 监督卡：能力、对齐落后、看不住占比（含各域贡献）、风险区间与投影、Neuralink 4 级的实时数据流
// ---------------------------------------------------------------------------

/** 风险区间（设计 B 3.3.1）：绿 < 0.3 ≤ 黄 < 事故线 ≤ 橙 < 临界线 ≤ 红。 */
export type RiskBand = 'green' | 'yellow' | 'orange' | 'red';
/** 绿与黄的分界（界面呈现的分区线，不是模拟层的量）。 */
const RISK_BAND_YELLOW = 0.3;
/** 失控的风险线（风险到 100% 即失控，oversight.lostControl）。 */
const RISK_LOST_CONTROL = 1;
/** 半年的周数（风险投影用；界面呈现）。 */
const WEEKS_HALF_YEAR = 26;

export interface ExposureRowView {
  /** 业务域键，或 'jobs'（岗位交给 Grok）。 */
  key: string;
  label: string;
  autonomy: number;
  /** 现在占几格（停工为 0）。 */
  slots: number;
  /** 这一方自己看不住的份额 u_d（0–1）；停工或没委托为 0。 */
  unsupervised: number;
  /** 它占全部看不住占比的几成（0–1，各行相加 = 看不住占比）。 */
  shareOfExposure: number;
  stalled: boolean;
}

export interface OversightDeepView {
  neuralinkLevel: number;
  /** 能力超出研发自动化的量级 c；对齐落后能力的量级 Δ；对齐跟进速度 k（1/年）。 */
  capabilityOOM: number;
  alignmentGapOOM: number;
  catchupPerYear: number;
  /** 看不住占比（0–1）；共生要求的上限；任意 52 周窗口均值的历史最大。 */
  exposure: number;
  symbiosisMax: number;
  worstYearShare: number;
  /** 风险、均衡值（可 > 1）、区间、半年后的投影、到事故线与临界线还要几周（到不了为 null）。 */
  risk: number;
  riskEquilibrium: number;
  band: RiskBand;
  riskInHalfYear: number;
  weeksToIncident: number | null;
  weeksToBrink: number | null;
  /** 到失控（风险 100%）还要几周；到不了为 null。 */
  weeksToLoss: number | null;
  incidentRisk: number;
  brinkRisk: number;
  rows: ExposureRowView[];
  deepSpace: DeepSpaceDelegationView;
}

export function selectOversightDeep(s: GameState): OversightDeepView {
  const o = s.oversight;
  const share = exposureShare(s);
  const contrib = exposureContributions(s);
  let total = 0;
  for (const c of contrib) total += c.weight;
  const weightOf = (who: string): number => contrib.find((c) => c.who === who)?.weight ?? 0;
  const rows: ExposureRowView[] = DELEGATION_DOMAINS.map((d): ExposureRowView => ({
    key: d, label: DELEGATION_DOMAIN_LABELS[d], autonomy: o.delegations[d].autonomy, slots: domainSlots(s, d), unsupervised: domainExposure(s, d),
    shareOfExposure: total > 0 ? (weightOf(d) / total) * share : 0, stalled: domainStalled(s, d),
  }));
  rows.push({
    key: 'jobs', label: '岗位交给 Grok', autonomy: o.jobsToGrok.share > 0 ? ALIGN_JOBS_AUTONOMY : 0, slots: domainStalled(s, 'jobs') ? 0 : jobsToGrokSlots(s),
    unsupervised: domainExposure(s, 'jobs'), shareOfExposure: total > 0 ? (weightOf('jobsToGrok') / total) * share : 0, stalled: domainStalled(s, 'jobs'),
  });
  const risk = o.risk;
  const band: RiskBand = risk >= ALIGNMENT_BRINK_RISK ? 'red' : risk >= ALIGNMENT_INCIDENT_RISK ? 'orange' : risk >= RISK_BAND_YELLOW ? 'yellow' : 'green';
  return {
    neuralinkLevel: neuralinkLevel(s), capabilityOOM: capabilityLeadOOM(s), alignmentGapOOM: alignmentGapOOM(s), catchupPerYear: alignmentCatchupPerYear(s),
    exposure: share, symbiosisMax: SYMBIOSIS_UNSUP_SHARE_MAX, worstYearShare: o.worstYearShare,
    risk, riskEquilibrium: riskEquilibrium(s), band, riskInHalfYear: riskAfterWeeks(s, WEEKS_HALF_YEAR),
    weeksToIncident: weeksUntilRisk(s, ALIGNMENT_INCIDENT_RISK), weeksToBrink: weeksUntilRisk(s, ALIGNMENT_BRINK_RISK),
    weeksToLoss: weeksUntilRisk(s, RISK_LOST_CONTROL),
    incidentRisk: ALIGNMENT_INCIDENT_RISK, brinkRisk: ALIGNMENT_BRINK_RISK, rows, deepSpace: deepSpaceDelegation(s),
  };
}

/**
 * 把业务域 d 改成自主档 a 之后的看不住占比（只读；与 oversight.exposureCore 同一条式子：覆盖率按改完的占用算，其余委托照现状）。
 * 监督卡每个域旁边的“委托到 3 档会让看不住占比 +y%”读它与现在的差。
 */
export function previewExposureIf(s: GameState, d: DelegationDomain, autonomy: number): number {
  const o = s.oversight;
  const cap = oversightCapacity(s), used = oversightUsage(s);
  const newA = d === 'deepSpace' ? Math.max(autonomy, deepSpaceLockedAutonomy(s)) : autonomy;
  const usedAfter = Math.max(0, used - domainSlots(s, d) + (domainStalled(s, d) ? 0 : domainSlotsAt(s, d, newA)));
  const cov = usedAfter > cap ? (cap > 0 ? cap / usedAfter : 0) : 1;
  const gap = alignmentGapOOM(s);
  let num = 0, den = ALIGN_DOMAIN_WEIGHT.jobs;
  for (const x of DELEGATION_DOMAINS) {
    const a = x === d ? newA : effectiveAutonomy(s, x);
    let u = 0;
    if (a > 0 && !domainStalled(s, x)) {
      u = (1 - cov) + cov * missProbability(gap, a, x);
      if (x === 'autoResearch') u *= o.researchThrottle;
      u = u > 1 ? 1 : u < 0 ? 0 : u;
    }
    if (u > 0) num += ALIGN_DOMAIN_WEIGHT[x] * u;
    if (u > 0 || domainUnavailableReason(s, x) === null) den += ALIGN_DOMAIN_WEIGHT[x];
  }
  const sh = o.jobsToGrok.share;
  if (sh > 0 && !domainStalled(s, 'jobs')) {
    const uj = ((1 - cov) + cov * missProbability(gap, ALIGN_JOBS_AUTONOMY, 'jobs')) * sh;
    num += ALIGN_DOMAIN_WEIGHT.jobs * (uj > 1 ? 1 : uj);
  }
  const x = num / den;
  return x > 0 ? (x < 1 ? x : 1) : 0;
}
