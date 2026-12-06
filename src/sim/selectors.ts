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
import { gapMonths, gapOOM } from './research';
import { LAST_JUDGED_PHASE, MAX_PHASE, PHASE_LABELS, phaseThresholds, type ThresholdItem } from './phases';
import { currentSatTech, manifestKg, satSpec, specBinding, specEffectiveW } from './orbital';
import { techEffect } from './tech';
import { starlinkCapacityBps, starlinkGrowthParams, starlinkRevenuePerYear, starlinkSatelliteMassKg, isMergerReview } from './companies';
import {
  padFaaCap, padTurnaroundDays, starshipCostPerKgFrom, starshipFailureP, starshipFleetFlightsPerYear, starshipFlightRate, starshipFlightsPerYearCap,
  starshipStartCostInputs, verifiedReuses,
} from './launch';
import { availableChipsW, purchaseCapacityWPerYear, terafabOutputWPerYear } from './chips';
import { selfPowerCapWPerYear } from './ground';
import { spotUsdPerWYear } from './compute';
import { isWinter } from './events';
import { HISTORY_COLUMNS, type HistoryColumn } from './history';
import type { Decision, LogEntry } from './events';
import type { GameState } from './state';
import {
  CHIP_OVER_QUOTA_MAX_SHARE, CHIP_OVER_QUOTA_PREMIUM, COMMIT_BOOST_BASE_WEIGHT, COMMIT_MIN_LEAD_DAYS, COMMIT_VALUATION_BOOST_MAX,
  CREDIBILITY_LATE_LOSS_MAX, CREDIBILITY_LATE_LOSS_PER_MONTH, CREDIBILITY_ON_TIME_GAIN, DAYS_PER_YEAR, DEBT_MAX_LEVERAGE, DEBT_MAX_SHARE_OF_MARKET_CAP,
  EQUITY_MAX_PER_QUARTER_SHARE, EQUITY_OVERHANG_DAYS, EQUITY_OVERHANG_FLOOR, EQUITY_PRICE_IMPACT, FUNDING_COST, FUNDING_SPEED, PRIVATE_ROUND_MAX_SHARE, PROJECT_TEMPLATES,
  RELATED_PARTY_CREDIBILITY_HIT, RELATED_PARTY_FINE_SHARE, RELATED_PARTY_LIMIT_USD_PER_YEAR, SAT_MIN_SHARE, STANCE_LABELS,
  STANCE_RESERVE_DRAW_PER_YEAR, WINTER_DEBT_SPREAD, CANCEL_RECOVERY,
  type CapitalStance, type FundingLevel, type ProjectTemplateId,
} from '../data/balance';
import { START } from '../data/start2027';
import type { Constraint } from './physics';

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
    bottleneck: { key: b.binding, label: b.label, isBinding: b.isBinding, waitingLabel: b.waiting ? b.waiting.label : null },
    blockedByDecision: s.events.pending !== null,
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
  /** 花的钱记在哪条投资线上（资本计划的份额管它）。 */
  capexLine: CapexLine | null;
  capexLineLabel: string;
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
}

const FLOW_LABELS: Readonly<Record<FlowLine, string>> = {
  starlink: 'Starlink 订阅', auto: '汽车', storage: '储能', robotaxi: 'Robotaxi', fsd: 'FSD 订阅', lease: '算力租金',
  grokServe: 'Grok 服务', launchServices: '发射服务', otherRevenue: '其他收入',
  opex: '经营成本', chips: '芯片', groundCapex: '地面机房', orbitalCapex: '算力卫星', launchOps: '发射', projects: '在建项目',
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
    case 'optimus': return [{ label: '年产', value: c.optimus.perYear, unit: '台/年' }, { label: '存量', value: c.optimus.stock, unit: '台' }];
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
      capacity: START.tesla.cybercabDesignCapacity.value,
      effect: '每年最多扩到原来的几倍；扩产的资本开支由 Tesla 付（按新增的每辆/年计）。',
    };
    case 'optimus': return {
      target: 'optimus', label: '年产目标', unit: '台/年', current: c.optimus.perYear, value: t.optimusPerYear, capacity: null,
      effect: '朝目标爬坡，扩产的资本开支由 Tesla 付（按新增的每台/年计）。',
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

export function selectProjects(s: GameState): ProjectView[] {
  return s.projects.list.map((p) => {
    const tb = PROJECT_TEMPLATES[p.template];
    const capexLine = CAPEX_LINE_OF[tb.costLine];
    const plannedEndDay = p.startDay + p.plannedDays;
    const perDay = p.costUsd / p.plannedDays;
    return {
      id: p.id, template: p.template, label: p.label, unitLabel: UNIT_LABELS[p.unit], status: p.status, funding: p.funding,
      progress: p.status === 'done' ? 1 : publicProgress(p), eta: projectEtaInterval(s, p), spentUsd: p.spentUsd, costUsd: p.costUsd,
      startDay: p.startDay, plannedDays: p.plannedDays, plannedEndDay,
      overdueDays: p.status === 'active' ? Math.max(0, s.day - plannedEndDay) : 0,
      dailyCostUsd: p.status === 'active' ? projectDailyCostUsd(p) : 0,
      capexLine, capexLineLabel: capexLine ? CAPEX_LINE_LABELS[capexLine] : '不受资本计划限制',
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
  /** 'W' | '颗/年' | null（一次性项目，规模固定为 1）。 */
  sizeUnit: 'W' | '颗/年' | null;
  sizeDefault: number;
  sizeMin: number;
  sizeMax: number;
  sizeStep: number;
  needsPowerSource: boolean;
  repeatable: boolean;
  /** 不能立项的原因（一次性项目已在建或已完成）；能立为 null。 */
  blocked: string | null;
  note: string;
}

const TEMPLATE_NOTES: Readonly<Record<ProjectTemplateId, string>> = {
  groundDataCenter: '建成后装芯片才有算力。并网要排队（排多久不公开，中位数约几年）；自建电源更贵，但建成后不排队，受每年的燃气轮机额度限制。',
  selfPower: '储能配燃气电厂，建成后分给最缺电的机房。储能部分由 Tesla 供货。',
  starshipReflight: '解锁飞船回收复飞：之后每次飞行不再消耗一艘船，入轨成本随复用次数下降。阶段一门槛要单船复飞 10 次。',
  orbitalRefueling: '解锁在轨加注演示（两次不带载荷的飞行）。阶段一门槛要 1 次。',
  launchPad: '多一座 Starship 发射台：年发射能力增加（每座台另有 FAA 年度上限）。',
  satelliteLine: '算力卫星产线：规模是每年能造多少颗。造星还要芯片（建造页签里给在轨分芯片）。',
  terafab: '自建晶圆厂：完工后每年自产芯片，成本约为外购价的一半，不占外购配额。Tesla 与 SpaceX 各出一半。',
};

export function selectProjectTemplates(s: GameState): ProjectTemplateView[] {
  const ids = Object.keys(PROJECT_TEMPLATES) as ProjectTemplateId[];
  return ids.map((id) => {
    const tb = PROJECT_TEMPLATES[id];
    let blocked: string | null = null;
    if (!tb.repeatable) {
      const p = s.projects.list.find((x) => x.template === id && x.status !== 'cancelled');
      if (p) blocked = p.status === 'done' ? '已经完成' : '已经在建';
    }
    const sizeUnit = id === 'groundDataCenter' || id === 'selfPower' ? 'W' : id === 'satelliteLine' ? '颗/年' : null;
    const W = sizeUnit === 'W';
    return {
      id, label: tb.label, sizeUnit,
      sizeDefault: W ? 1e9 : sizeUnit ? 400 : 1, sizeMin: W ? 1e8 : sizeUnit ? 50 : 1, sizeMax: W ? 1e10 : sizeUnit ? 5000 : 1,
      sizeStep: W ? 1e8 : sizeUnit ? 50 : 1,
      needsPowerSource: id === 'groundDataCenter', repeatable: tb.repeatable, blocked, note: TEMPLATE_NOTES[id],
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
  blocked: string | null;
}

export function previewStartProject(s: GameState, t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null): StartProjectPreview {
  const tb = PROJECT_TEMPLATES[t];
  const ps = t === 'groundDataCenter' ? (powerSource ?? 'grid') : null;
  const cost = templateCostUsd(t, size, ps);
  const days = templatePlannedDays(t);
  // 拖期类别：可重复的模板完工过同类项目之后按 routine（与 projects.slipClassFor 一致）。
  const cls = tb.repeatable && s.projects.list.some((p) => p.template === t && p.status === 'done') ? 'routine' : tb.slip;
  const [a, b] = etaSpreadOf(cls);
  const line = CAPEX_LINE_OF[tb.costLine];
  const tv = selectProjectTemplates(s).find((x) => x.id === t);
  return {
    template: t, costUsd: cost, plannedDays: days, dailyUsd: cost / days,
    etaLoDay: s.day + days * a, etaHiDay: s.day + days * b, etaFactorLo: a, etaFactorHi: b, typicalTotalUsd: cost * Math.sqrt(a * b),
    capexLineLabel: line ? CAPEX_LINE_LABELS[line] : '不受资本计划限制', blocked: tv?.blocked ?? null,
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
  /** 这座台的年能力 = min(364 / 周转, FAA 上限)。 */
  flightsPerYearCap: number;
  faaCap: number;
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
  manifest: { orbitalCompute: number; starlink: number };
  /** 待发射的算力卫星：质量 kg 与颗数。 */
  waitingKg: number;
  waitingCount: number;
  cumDeliveredKg: { orbitalCompute: number; starlink: number };
  falcon: { flightsPerYear: number; costPerKg: number };
  /** Starlink 的运力份额换来什么：一次满载装多少颗 V3、给用户上限加多少户、按现在的 ARPU 折多少年收入。 */
  starlink: { subscribers: number; arpuUsdPerMonth: number; v3Satellites: number; satsPerFlight: number; subsCapPerFlight: number; revenuePerFlightYear: number };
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
    padList.push({ index: i, label: i === 0 ? 'Starbase' : `发射台 ${i + 1}`, faaCap: faa, flightsPerYearCap: Math.min(DAYS_PER_YEAR / turn, faa) });
  }
  const rate = starshipFlightRate(s);
  const flightCost = s.launch.costPerKg * st.payloadKg;
  const satKg = starlinkSatelliteMassKg();
  const satsPerFlight = satKg > 0 ? st.payloadKg / satKg : 0;
  const sl = s.companies.starlink;
  const capEff = techEffect(s, 'starlinkCapacity');   // 科技（激光链路等）对网络容量的倍数，与 companies.stepCompanies 一致
  const capNow = starlinkCapacityBps(sl) * capEff;
  const capAfter = starlinkCapacityBps({ v3Satellites: sl.v3Satellites + satsPerFlight }) * capEff;
  const subsCapPerFlight = (capAfter - capNow) * starlinkGrowthParams().k;
  const waitingCount = s.orbital.manifest.reduce((a, m) => a + m.count, 0);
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
    manifest: { ...s.launch.manifest },
    waitingKg: manifestKg(s.orbital),
    waitingCount,
    cumDeliveredKg: { ...s.launch.cum.deliveredKg },
    falcon: { ...s.launch.falcon },
    starlink: {
      subscribers: sl.subscribers, arpuUsdPerMonth: sl.arpuUsdPerMonth, v3Satellites: sl.v3Satellites, satsPerFlight, subsCapPerFlight,
      revenuePerFlightYear: subsCapPerFlight * sl.arpuUsdPerMonth * 12,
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
}

/** 改年飞行次数与运力份额之前的预览：入轨成本（固定成本按节奏摊）与一年的发射支出。 */
export function previewLaunchPlan(s: GameState, flightsPerYear: number, computeShare: number): LaunchPlanPreview {
  const st = s.launch.starship;
  const cap = starshipFlightsPerYearCap(s);
  const eff = Math.min(Math.max(0, flightsPerYear), cap);
  const costPerKg = starshipCostPerKgFrom({
    ...starshipStartCostInputs(), reuses: verifiedReuses(s), pads: st.pads, flightsPerYear: eff > 0 ? eff : Math.max(1, cap), payloadKg: st.payloadKg,
  });
  const kg = eff * st.payloadKg;
  return {
    flightsPerYear, effectiveFlightsPerYear: eff, costPerKg, spendPerYear: costPerKg * kg,
    computeKgPerYear: kg * computeShare, starlinkKgPerYear: kg * (1 - computeShare),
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
  /** 提示：有卫星产线但在轨拿不到芯片。 */
  orbitalStarved: boolean;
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
}

export interface BuildTabView {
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
  };
}

function selectChips(s: GameState): ChipsView {
  const c = s.chips;
  return {
    inventoryW: c.inventoryW, quotaWPerYear: c.quotaWPerYear, orderWPerYear: c.orderWPerYear, purchaseCapWPerYear: purchaseCapacityWPerYear(c),
    overQuotaPremium: CHIP_OVER_QUOTA_PREMIUM, overQuotaMaxShare: CHIP_OVER_QUOTA_MAX_SHARE, priceUsdPerW: c.priceUsdPerW,
    split: { ...c.split }, availableW: { ground: availableChipsW(c, 'ground'), orbital: availableChipsW(c, 'orbital') },
    flopsPerJ: c.flopsPerJ, terafabBuilt: c.terafab.built, terafabOutputWPerYear: terafabOutputWPerYear(c),
    orbitalStarved: s.orbital.lineCapacityPerYear > 0 && c.split.orbital <= 0,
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
  };
}

export function selectBuildTab(s: GameState): BuildTabView {
  const o = s.orbital, g = s.ground;
  return {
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
}

/** 算力三分的预览（与 compute.summarizeCompute 同一套分法）。 */
export function previewComputeAlloc(s: GameState, a: { lease: number; serve: number; train: number }): ComputeAllocPreview {
  const c = s.compute, m = c.metrics;
  const rest = Math.max(0, m.totalW - m.leasedW);
  const want = rest * a.lease;
  const cap = c.rent.spotCapW;
  const spotW = Math.min(want, cap);
  const overflow = want - spotW;
  const st = a.serve + a.train;
  const serveW = rest * a.serve + (st > 0 ? (overflow * a.serve) / st : 0);
  const trainW = Math.max(0, rest - spotW - serveW);
  const perW = m.serveW > 0 ? c.serve.capacityPerYear / m.serveW : 0;
  return {
    spotW, serveW, trainW, spotRevenuePerYear: spotW * spotUsdPerWYear(s),
    serveRevenuePerYear: Math.min(serveW * perW, c.serve.marketCapPerYear), spotOverflowW: overflow,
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
    groundSites: s.ground.sites.map((x) => ({ id: x.id, effectiveW: Math.min(x.gridW + x.selfPowerW, x.chipW), online: x.status === 'online' })),
    flightsGame: s.launch.starship.flightsGame,
    standDown: s.launch.starship.standDownUntil > s.day,
  };
}

/** 读档检查与测试用：全部单参数视图（新加的 select* 要加进来）。 */
export function selectAllViews(s: GameState): unknown[] {
  return [
    selectStatusBar(s), selectCompanyTab(s), selectProjectTemplates(s), selectLaunchTab(s), selectLaunchCostHistory(s), selectBuildTab(s),
    selectPhase(s), selectScene(s), selectMeta(s), selectPendingDecision(s), selectEventLog(s), selectHistory(s),
  ];
}
