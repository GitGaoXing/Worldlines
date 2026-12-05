// projects.ts — 长周期项目、拖期系数、公开承诺与信誉。
//
// 【所有权】切片 state.projects（含 credibility）。改写接口：adjustCredibility（别的模块加减信誉只能调它）。
// 发件箱：projects.completedToday —— 当天完工的项目 id，每天开头由 stepProjects 清空；ground、launch、chips、orbital
// 排在后面，读它来兑现完工效果（建成机房、解锁复飞、Terafab 投产、产线扩产）。完工效果写在各自模块里，不写在这里。
//
// 【M2 应有的行为】（实现者：projects 包）
// - 立项（startProject）：按模板（balance.PROJECT_TEMPLATES）定计划工期 plannedDays 和正常档总费用 costUsd，
//   从 'projects' 随机流抽隐藏的拖期系数 slip（slipRange(class) 是 90% 区间，lognormal，下限 SLIP_FLOOR），
//   真实工期 trueDays = plannedDays × slip。repeatable = false 的模板不能重复立项（已完工或在建都不行）。
// - 每日推进：日费用 = costUsd / plannedDays × FUNDING_COST[档位]，调 economy.trySpend(实体, 日费用, 'projects')；
//   进度 workDays += FUNDING_SPEED[档位] × (实际花到 / 日费用)。workDays ≥ trueDays 即完工：status = 'done'，
//   doneDay，id 进 completedToday，logEvent。注意：拖期同时意味着超支（总花费 ≈ costUsd × slip），这是有意的。
// - 承诺（commitProject）：dueDay 至少在 COMMIT_MIN_LEAD_DAYS 之后；激进系数 aggressiveness 由承诺日期相对
//   公开区间中点算（COMMIT_AGGRESSIVE_SPAN）。承诺立刻抬高估值（valuationBoost）和招聘（hiringBoost）。
//   按期完工：adjustCredibility(+CREDIBILITY_ON_TIME_GAIN × (0.5 + aggressiveness))；到期未完工：每逾期一个月
//   扣 CREDIBILITY_LATE_LOSS_PER_MONTH，累计不超过 CREDIBILITY_LATE_LOSS_MAX，完工或砍掉时结清。
// - 公开工期区间（projectEtaInterval）：进度过半之前是 计划 × slipRange，过半之后线性收窄到真实值。UI 只能看这个，
//   不能看 slip / trueDays。
// - 砍掉（cancelProject）：收回已花费的 CANCEL_RECOVERY；有承诺的按逾期处理。
// - 'projectMilestone' 决策（例如进度过半时“追加投入还是维持”）在 resolveProjectDecision 里处理。

import {
  CREDIBILITY_MAX, CREDIBILITY_MIN, CREDIBILITY_START, DAYS_PER_YEAR, ETA_NARROW_AFTER_PROGRESS, PROJECT_TEMPLATES,
  PROVISIONAL_ENGINEERING, SLIP_ROUTINE_RANGE, SLIP_SCALE, DC_NON_CHIP_COST_SHARE,
  type FundingLevel, type ProjectTemplateId, type SlipClass,
} from '../data/balance';
import { START } from '../data/start2027';
import { UNIT_ENTITY, type UnitId } from './ids';
import { logEvent } from './events';
import type { ActionResult, ProjectAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

export type ProjectStatus = 'active' | 'done' | 'cancelled';

export interface Commitment {
  madeDay: number;
  dueDay: number;
  /** 0–1，日期越激进越大。 */
  aggressiveness: number;
  status: 'pending' | 'met' | 'missed';
  /** 这条承诺累计带来的信誉变化。 */
  credibilityDelta: number;
}

export interface Project {
  /** 'p1'、'p2'…… */
  id: string;
  template: ProjectTemplateId;
  label: string;
  unit: UnitId;
  /** 规模，单位由模板决定（机房、自建电源：W；卫星产线：颗/年；一次性项目：1）。 */
  size: number;
  /** 地面机房的供电方式（只对 groundDataCenter 有意义）。 */
  powerSource: 'grid' | 'self' | null;
  status: ProjectStatus;
  startDay: number;
  /** 计划工期，天（公开）。 */
  plannedDays: number;
  /** 【隐藏】拖期系数与真实工期，天。UI 和选择器不得读取。 */
  slip: number;
  trueDays: number;
  /** 已完成的工作量，按真实工期计的天数（进度 = workDays / trueDays；公开显示用 projectEtaInterval）。 */
  workDays: number;
  funding: FundingLevel;
  /** 正常档的计划总费用，美元。 */
  costUsd: number;
  spentUsd: number;
  doneDay: number | null;
  commitment: Commitment | null;
}

export interface ProjectsState {
  list: Project[];
  nextId: number;
  /** 发件箱：当天完工的项目 id。 */
  completedToday: string[];
  /** 信誉，0–100。 */
  credibility: number;
}

export function initProjects(_ctx: InitContext): ProjectsState {
  return { list: [], nextId: 1, completedToday: [], credibility: CREDIBILITY_START };
}

// ============================================================================
// 改写接口
// ============================================================================

/** 加减信誉（夹在 0–100），记一条日志。所有信誉变化都走这里。 */
export function adjustCredibility(s: GameState, delta: number, reason: string): void {
  if (!Number.isFinite(delta) || delta === 0) return;
  const p = s.projects;
  const before = p.credibility;
  p.credibility = Math.min(CREDIBILITY_MAX, Math.max(CREDIBILITY_MIN, before + delta));
  const d = p.credibility - before;
  if (d !== 0) logEvent(s, 'credibility', `${reason}：信誉 ${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}`, d > 0 ? 'good' : 'bad');
}

// ============================================================================
// 纯查询
// ============================================================================

/** 拖期系数的 90% 区间（mature、novel 读 START「Elon 时间」，routine 是游戏性设定），已乘 SLIP_SCALE 并保证 ≥ 1。 */
export function slipRange(cls: SlipClass): [number, number] {
  const raw: readonly [number, number] =
    cls === 'mature' ? (START.engineering.elonTimeHardware.range as [number, number])
    : cls === 'novel' ? (START.engineering.elonTimeStarshipOrbit.range as [number, number])
    : SLIP_ROUTINE_RANGE;
  const k = SLIP_SCALE[cls];
  // 缩放的是“超出计划的部分”：1 + (raw − 1) × k。
  return [1 + (raw[0] - 1) * k, 1 + (raw[1] - 1) * k];
}

/** 模板的计划工期，天。Terafab 读 START（建设期区间中点，月 → 天）。 */
export function templatePlannedDays(t: ProjectTemplateId): number {
  const pd = PROJECT_TEMPLATES[t].plannedDays;
  if (pd !== null) return pd;
  return Math.round((START.tesla.terafabBuildMonths.value * DAYS_PER_YEAR) / 12);
}

/** 模板在给定规模下的正常档总费用，美元。 */
export function templateCostUsd(t: ProjectTemplateId, size: number): number {
  const tb = PROJECT_TEMPLATES[t];
  if (tb.costUsd !== null) return tb.costUsd;
  if (tb.costPerSize !== null) return tb.costPerSize * size;
  switch (t) {
    // 机房总造价按 START 的每瓦造价；芯片另买，所以只算非芯片部分。
    case 'groundDataCenter': return START.world.dataCenterCostPerWatt.value * DC_NON_CHIP_COST_SHARE * size;
    case 'selfPower': return PROVISIONAL_ENGINEERING.selfPowerCostUsdPerW * size;
    case 'terafab': return START.tesla.terafabPhaseOneInvestment.value;
    default: throw new Error(`projects: 模板 ${t} 没有费用定义`);
  }
}

/** 项目的经营单元所属实体（记账用）。 */
export function projectEntity(p: Project) {
  return UNIT_ENTITY[p.unit];
}

/** 公开进度（0–1）。按“计划日数中已完成的比例”显示：真实工期隐藏，所以玩家看到的是 workDays / plannedDays 夹到 1 以下。 */
export function publicProgress(p: Project): number {
  return Math.min(0.99, p.workDays / p.plannedDays);
}

/**
 * 公开的完工日期区间（游戏日）。进度过半之前：开工日 + 计划 × slipRange；过半之后线性收窄到真实完工日。
 * 完工或砍掉的项目返回 doneDay 三个相同值。
 */
export function projectEtaInterval(s: GameState, p: Project): { lo: number; mid: number; hi: number } {
  if (p.status !== 'active') { const d = p.doneDay ?? s.day; return { lo: d, mid: d, hi: d }; }
  const [a, b] = slipRange(PROJECT_TEMPLATES[p.template].slip);
  const remainingTrue = Math.max(0, p.trueDays - p.workDays);
  const trueEnd = s.day + remainingTrue;
  const loEnd = p.startDay + p.plannedDays * a, hiEnd = p.startDay + p.plannedDays * b;
  const prog = p.workDays / p.trueDays;
  const w = prog <= ETA_NARROW_AFTER_PROGRESS ? 0 : (prog - ETA_NARROW_AFTER_PROGRESS) / (1 - ETA_NARROW_AFTER_PROGRESS);
  const lo = Math.max(s.day, loEnd + (trueEnd - loEnd) * w);
  const hi = Math.max(lo, hiEnd + (trueEnd - hiEnd) * w);
  return { lo, mid: (lo + hi) / 2, hi };
}

/** 某模板是否已经完工过。 */
export function hasCompleted(s: GameState, t: ProjectTemplateId): boolean {
  return s.projects.list.some((p) => p.template === t && p.status === 'done');
}

/** 【STUB】未兑现承诺带来的估值倍数提升（0–COMMIT_VALUATION_BOOST_MAX）。economy 计算市值时读。 */
export function valuationBoost(_s: GameState): number {
  return 0;
}

/** 【STUB】承诺带来的招聘提速（0–COMMIT_HIRING_BOOST_MAX）。 */
export function hiringBoost(_s: GameState): number {
  return 0;
}

/** 最近到期的未兑现承诺（状态栏显示）。 */
export function nearestCommitment(s: GameState): { project: Project; commitment: Commitment } | null {
  let best: { project: Project; commitment: Commitment } | null = null;
  for (const p of s.projects.list) {
    const c = p.commitment;
    if (c && c.status === 'pending' && (best === null || c.dueDay < best.commitment.dueDay)) best = { project: p, commitment: c };
  }
  return best;
}

// ============================================================================
// 每日步进
// ============================================================================

/** 【STUB】每日项目推进（tick 顺序 3）。现在只清空发件箱。M2 应做的见文件头。 */
export function stepProjects(s: GameState): void {
  if (s.projects.completedToday.length > 0) s.projects.completedToday.length = 0;
}

// ============================================================================
// 行动与决策
// ============================================================================

/** 【STUB】立项、调档、砍掉、承诺。实现者按文件头实现，校验失败返回中文 message。 */
export function handleProjectAction(_s: GameState, _a: ProjectAction): ActionResult {
  return { ok: false, code: 'unsupported', message: '项目操作还没有实现（M2 projects 包）' };
}

/** 【STUB】'projectMilestone' 决策的处理。 */
export function resolveProjectDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}
