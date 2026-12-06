// selectors.ts — 界面读状态的唯一途径：GameState → 状态栏和各页签需要的视图数据。纯函数，不改状态。
//
// 规则：UI 代码不直接读 GameState 的原始字段，只读这里返回的视图。视图里是原始数值（W、美元、FLOP/s、游戏日），
// 格式化交给 src/ui/format.ts。隐藏量（世界线参数、项目真实工期、并网真实接通日、审查期结束日）不出现在任何视图里。
// 选择器可以分配内存（每帧调用一次，不在模拟热路径上）。

import { formatGameDate, dayToYear } from './calendar';
import { analyzeBottleneck, type BottleneckAnalysis } from './bottleneck';
import { playerComputeFlops, playerComputeW, playerKardashev, playerPowerW } from './derived';
import { cashOf, entityDebtRate, operatingNet, totalCash, COST_LINES, REVENUE_LINES, type CapitalAllocation, type FlowBook, type FlowLine } from './economy';
import { ENTITY_IDS, ENTITY_LABELS, UNIT_ENTITY, UNIT_IDS, UNIT_LABELS, type EntityId, type UnitId } from './ids';
import { nearestCommitment, projectEtaInterval, publicProgress, type ProjectStatus } from './projects';
import { gapMonths, gapOOM } from './research';
import { MAX_PHASE, PHASE_LABELS, phaseThresholds, type ThresholdItem } from './phases';
import { currentSatTech, manifestKg, satSpec, specBinding, specEffectiveW } from './orbital';
import { starlinkRevenuePerYear } from './companies';
import { HISTORY_COLUMNS, type HistoryColumn } from './history';
import type { Decision, LogEntry } from './events';
import type { GameState } from './state';
import type { FundingLevel, ProjectTemplateId } from '../data/balance';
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
  bottleneck: { key: string; label: string; isBinding: boolean };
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
    bottleneck: { key: b.binding, label: b.label, isBinding: b.isBinding },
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

export interface UnitView {
  id: UnitId;
  label: string;
  entity: EntityId;
  entityLabel: string;
  metrics: MetricView[];
}

export interface FlowRowView {
  line: FlowLine;
  label: string;
  kind: 'revenue' | 'cost';
  /** 上个月、本年至今，美元。 */
  prevMonth: number;
  yearToDate: number;
}

export interface ProjectView {
  id: string;
  template: ProjectTemplateId;
  label: string;
  unitLabel: string;
  status: ProjectStatus;
  funding: FundingLevel;
  /** 公开进度 0–1。 */
  progress: number;
  /** 公开的完工区间（游戏日）。 */
  eta: { lo: number; mid: number; hi: number };
  spentUsd: number;
  costUsd: number;
  commitment: { dueDay: number; status: 'pending' | 'met' | 'missed' } | null;
}

export interface EntityFinanceView {
  entity: EntityId;
  label: string;
  cashUsd: number;
  marketCapUsd: number;
  debtUsd: number;
  /** 这个实体现在发债的年利率（信誉、杠杆和寒冬利差都算进去）。 */
  debtRate: number;
}

export interface CompanyTabView {
  units: UnitView[];
  flows: FlowRowView[];
  /** 上个月经营现金流净额，美元。 */
  operatingNetPrevMonth: number;
  entities: EntityFinanceView[];
  merged: boolean;
  mergerStatus: string;
  allocation: CapitalAllocation;
  projects: ProjectView[];
  credibility: number;
}

const FLOW_LABELS: Readonly<Record<FlowLine, string>> = {
  starlink: 'Starlink 订阅', auto: '汽车', storage: '储能', robotaxi: 'Robotaxi', fsd: 'FSD 订阅', lease: '算力租金',
  grokServe: 'Grok 服务', launchServices: '发射服务', otherRevenue: '其他收入',
  opex: '经营成本', chips: '芯片', groundCapex: '地面机房', orbitalCapex: '算力卫星', launchOps: '发射', projects: '在建项目',
  research: '研究', interest: '利息', fines: '罚款',
  equity: '增发', debt: '借款', repayment: '还款', relatedIn: '关联交易转入', relatedOut: '关联交易转出',
};

const MERGER_LABELS = { undecided: '未决定', declined: '不合并', review: '审查中', merged: '已合并' } as const;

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

function flowRows(prev: FlowBook, ytd: FlowBook): FlowRowView[] {
  const rows: FlowRowView[] = [];
  for (const l of REVENUE_LINES) rows.push({ line: l, label: FLOW_LABELS[l], kind: 'revenue', prevMonth: prev[l], yearToDate: ytd[l] });
  for (const l of COST_LINES) rows.push({ line: l, label: FLOW_LABELS[l], kind: 'cost', prevMonth: prev[l], yearToDate: ytd[l] });
  return rows;
}

export function selectProjects(s: GameState): ProjectView[] {
  return s.projects.list.map((p) => ({
    id: p.id, template: p.template, label: p.label, unitLabel: UNIT_LABELS[p.unit], status: p.status, funding: p.funding,
    progress: p.status === 'done' ? 1 : publicProgress(p), eta: projectEtaInterval(s, p), spentUsd: p.spentUsd, costUsd: p.costUsd,
    commitment: p.commitment ? { dueDay: p.commitment.dueDay, status: p.commitment.status } : null,
  }));
}

export function selectCompanyTab(s: GameState): CompanyTabView {
  const f = s.finance;
  return {
    units: UNIT_IDS.map((u) => ({ id: u, label: UNIT_LABELS[u], entity: UNIT_ENTITY[u], entityLabel: ENTITY_LABELS[UNIT_ENTITY[u]], metrics: unitMetrics(s, u) })),
    flows: flowRows(f.books.prevMonth, f.books.year),
    operatingNetPrevMonth: operatingNet(f.books.prevMonth),
    entities: ENTITY_IDS.map((e) => ({
      entity: e, label: ENTITY_LABELS[e], cashUsd: cashOf(s, e), marketCapUsd: f.entities[e].marketCapUsd, debtUsd: f.entities[e].debtUsd,
      debtRate: entityDebtRate(s, e),
    })),
    merged: f.merged,
    mergerStatus: MERGER_LABELS[s.companies.governance.merger.status],
    allocation: { ...f.allocation },
    projects: selectProjects(s),
    credibility: s.projects.credibility,
  };
}

// ============================================================================
// 发射页签
// ============================================================================

export interface LaunchTabView {
  pads: number;
  targetFlightsPerYear: number;
  flightsTotal: number;
  flightsGame: number;
  failures: number;
  payloadKg: number;
  costPerKg: number;
  reflightUnlocked: boolean;
  refuelUnlocked: boolean;
  refuelsDone: number;
  maxShipReflights: number;
  standDownUntil: number | null;
  vehicles: { id: string; kind: 'ship' | 'booster'; flights: number; status: string }[];
  manifest: { orbitalCompute: number; starlink: number };
  /** 待发射的算力卫星质量，kg。 */
  waitingKg: number;
  cumDeliveredKg: { orbitalCompute: number; starlink: number };
  falcon: { flightsPerYear: number; costPerKg: number };
  phase1: ThresholdItem[];
}

export function selectLaunchTab(s: GameState): LaunchTabView {
  const st = s.launch.starship;
  return {
    pads: st.pads, targetFlightsPerYear: st.targetFlightsPerYear, flightsTotal: st.flightsTotal, flightsGame: st.flightsGame, failures: st.failures,
    payloadKg: st.payloadKg, costPerKg: s.launch.costPerKg, reflightUnlocked: st.reflightUnlocked, refuelUnlocked: st.refuelUnlocked,
    refuelsDone: st.refuelsDone, maxShipReflights: st.maxShipReflights, standDownUntil: st.standDownUntil > s.day ? st.standDownUntil : null,
    vehicles: st.vehicles.map((v) => ({ id: v.id, kind: v.kind, flights: v.flights, status: v.status })),
    manifest: { ...s.launch.manifest },
    waitingKg: manifestKg(s.orbital),
    cumDeliveredKg: { ...s.launch.cum.deliveredKg },
    falcon: { ...s.launch.falcon },
    phase1: s.phase.current === 1 ? phaseThresholds(s) : [],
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
  chipW: number;
  powerW: number;
  effectiveW: number;
  queuedGridW: number;
}

export interface BuildTabView {
  design: SatDesignView;
  productionPerYear: number;
  lineCapacityPerYear: number;
  manifestCount: number;
  fleet: GameState['orbital']['metrics'];
  ground: GroundSiteView[];
  groundTotals: GameState['ground']['metrics'];
  chips: { inventoryW: number; quotaWPerYear: number; orderWPerYear: number; split: { ground: number; orbital: number }; flopsPerJ: number; terafabBuilt: boolean };
  bottleneck: BottleneckAnalysis;
}

export function selectSatDesign(s: GameState): SatDesignView {
  const d = s.orbital.design;
  const x = satSpec(d, currentSatTech(s));
  return {
    panelShare: d.panelShare, radiatorShare: d.radiatorShare, computeShare: d.computeShare, massKg: x.massKg,
    powerW: x.powerW, heatW: x.heatW, chipW: x.chipW, effectiveW: specEffectiveW(x), flopsPerJ: x.flopsPerJ, binding: specBinding(x),
  };
}

export function selectBuildTab(s: GameState): BuildTabView {
  const o = s.orbital, c = s.chips;
  return {
    design: selectSatDesign(s),
    productionPerYear: o.productionPerYear,
    lineCapacityPerYear: o.lineCapacityPerYear,
    manifestCount: o.manifest.reduce((a, m) => a + m.count, 0),
    fleet: { ...o.metrics },
    ground: s.ground.sites.map((x) => ({
      id: x.id, label: x.label, status: x.status, chipW: x.chipW, powerW: x.gridW + x.selfPowerW,
      effectiveW: Math.min(x.gridW + x.selfPowerW, x.chipW), queuedGridW: x.queuedGridW,
    })),
    groundTotals: { ...s.ground.metrics },
    chips: { inventoryW: c.inventoryW, quotaWPerYear: c.quotaWPerYear, orderWPerYear: c.orderWPerYear, split: { ...c.split }, flopsPerJ: c.flopsPerJ, terafabBuilt: c.terafab.built },
    bottleneck: analyzeBottleneck(s),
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
}

export function selectPhase(s: GameState): PhaseView {
  return { current: s.phase.current, label: PHASE_LABELS[s.phase.current], maxPhase: MAX_PHASE, thresholds: phaseThresholds(s), enteredDay: s.phase.enteredDay.slice() };
}

/** 场景视图需要的少量数（Canvas 2D）。 */
export interface SceneView {
  phase: number;
  groundW: number;
  orbitalSatellites: number;
  orbitalW: number;
  starlinkSatellites: number;
  playerPowerW: number;
}

export function selectScene(s: GameState): SceneView {
  return {
    phase: s.phase.current, groundW: s.ground.metrics.effectiveW, orbitalSatellites: s.orbital.metrics.satellites,
    orbitalW: s.orbital.metrics.effectiveW, starlinkSatellites: s.companies.starlink.satellites, playerPowerW: playerPowerW(s),
  };
}
