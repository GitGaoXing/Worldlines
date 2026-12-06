// projects.ts — 长周期项目、拖期系数、公开承诺与信誉。
//
// 【所有权】切片 state.projects（含 credibility）。改写接口：adjustCredibility（别的模块加减信誉只能调它）。
// 发件箱：projects.completedToday —— 当天完工的项目 id，每天开头由 stepProjects 清空；ground、launch、chips、orbital
// 排在后面，读它来兑现完工效果（建成机房、解锁复飞、Terafab 投产、产线扩产）。完工效果写在各自模块里，不写在这里。
//
// 【M2 的行为】
// - 立项（startProject）：按模板（balance.PROJECT_TEMPLATES）定计划工期 plannedDays 和正常档总费用 costUsd
//   （templateCostUsd；供电方式为 'self' 的地面机房含自建电源）。从 'projects' 随机流抽隐藏的拖期系数 slip
//   （slipRange 是 90% 区间，lognormal，下限 SLIP_FLOOR），真实工期 trueDays = plannedDays × slip。
//   拖期类别：可重复的模板在还没有完工过同类项目时按模板自己的类别，之后一律按 routine。
//   repeatable = false 的模板不能重复立项（已完工或在建都不行；砍掉的可以重新立）。
// - 开局在建（PROJECTS_AT_START）：progress 是已完成的计划工作量比例，折成 workDays = progress × plannedDays，
//   开工日往前推同样的天数；已花的钱按比例记进 spentUsd（2026 年花掉的，不从现金池扣）。
// - 每日推进：日费用 = costUsd / plannedDays × FUNDING_COST[档位]，调 economy.trySpend(实体, 日费用, 模板的 costLine)；
//   进度 workDays += FUNDING_SPEED[档位] × (实际花到 / 日费用)。workDays ≥ trueDays 即完工：status = 'done'，
//   doneDay，id 进 completedToday，logEvent。拖期同时意味着超支（总花费 ≈ costUsd × slip），这是有意的。
//   Terafab 的钱按 TERAFAB_TESLA_SHARE 由 Tesla 和 SpaceX 分摊；自建电源里的储能部分记成 Tesla 的关联供货收入。
// - 承诺（commitProject）：dueDay 至少在 COMMIT_MIN_LEAD_DAYS 之后；激进系数 =
//   clamp((公开区间中点 − 承诺日) / ((公开区间中点 − 今天) × COMMIT_AGGRESSIVE_SPAN), 0, 1)。
//   每个项目只能承诺一次。承诺立刻抬高估值（valuationBoost）和招聘（hiringBoost），到期或兑现为止。
//   按期完工：adjustCredibility(+CREDIBILITY_ON_TIME_GAIN × (0.5 + aggressiveness))；过了承诺日还没完工：状态变成
//   'missed'，当天扣一个月的份，此后每满一个月再扣 CREDIBILITY_LATE_LOSS_PER_MONTH，累计不超过 CREDIBILITY_LATE_LOSS_MAX，
//   完工时停止扣分。砍掉有承诺的项目按“永远逾期”处理：一次扣到上限。
// - 公开工期区间（projectEtaInterval）：进度过半之前是 计划 × slipRange，过半之后线性收窄到真实值。UI 只能看这个和
//   publicProgress，不能看 slip / trueDays；日志和决策文字也只用这两个。
// - 砍掉（cancelProject）：收回已花费的 CANCEL_RECOVERY（记 otherRevenue）。
// - 项目节点决策（'projectMilestone'）：公开进度第一次到 PROJECT_MILESTONE_PROGRESS 时，只在两种有取舍的情况下弹：
//   (a) 有未到期的承诺而公开区间的上沿已经晚于承诺日：维持 / 加急抢工期 / 推迟承诺（确定地扣一点信誉）；
//   (b) 一次性的关键项目（不可重复的模板）还没有承诺：不承诺 / 按公开区间中点承诺 / 加急。
//   其他项目不弹。

import {
  CANCEL_RECOVERY, COMMIT_AGGRESSIVE_SPAN, COMMIT_BOOST_BASE_WEIGHT, COMMIT_HIRING_BOOST_MAX, COMMIT_MIN_LEAD_DAYS,
  COMMIT_VALUATION_BOOST_MAX, CREDIBILITY_LATE_LOSS_MAX, CREDIBILITY_LATE_LOSS_PER_MONTH, CREDIBILITY_MAX, CREDIBILITY_MIN,
  CREDIBILITY_ON_TIME_GAIN, CREDIBILITY_START, DAYS_PER_YEAR, ETA_NARROW_AFTER_PROGRESS, FUNDING_COST, FUNDING_SPEED,
  MILESTONE_DELAY_CREDIBILITY_COST, PROJECTS_AT_START, PROJECT_MILESTONE_PROGRESS, PROJECT_TEMPLATES,
  SELF_POWER_STORAGE_HOURS, SLIP_FLOOR, SLIP_ROUTINE_RANGE, TERAFAB_TESLA_SHARE,
  type FundingLevel, type ProjectTemplateId, type SlipClass,
} from '../data/balance';
import { START } from '../data/start2027';
import { UNIT_ENTITY, type EntityId, type UnitId } from './ids';
import { logEvent, openDecision } from './events';
import { creditRelatedSupply, earn, trySpend } from './economy';
import { lognormalRange } from './random';
import { formatGameDate } from './calendar';
import type { ActionResult, ProjectAction } from './actions';
import type { Decision, DecisionDraft } from './events';
import type { RngStreams } from './random';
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
  /** 其中因逾期扣掉的部分（名义值，正数；不超过 CREDIBILITY_LATE_LOSS_MAX）。 */
  lateLoss: number;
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
  /** 项目节点决策是否已经检查过（每个项目最多一次）。 */
  milestoneAsked: boolean;
}

export interface ProjectsState {
  list: Project[];
  nextId: number;
  /** 发件箱：当天完工的项目 id。 */
  completedToday: string[];
  /** 信誉，0–100。 */
  credibility: number;
}

/** 一个游戏月的天数（逾期按月扣信誉）。 */
const DAYS_PER_MONTH = DAYS_PER_YEAR / 12;

export function initProjects(ctx: InitContext): ProjectsState {
  const st: ProjectsState = { list: [], nextId: 1, completedToday: [], credibility: CREDIBILITY_START };
  for (const a of PROJECTS_AT_START) {
    const cls = slipClassFor(st.list, a.template);
    const p = makeProject(st, ctx.rng, a.template, a.size, a.powerSource, 0, cls);
    const done = a.progress * p.plannedDays;
    p.workDays = done;
    p.startDay = 0 - Math.round(done); // 写成 0 − x，避免 -0（JSON 往返会变成 0）
    p.spentUsd = a.progress * p.costUsd;
    st.list.push(p);
  }
  return st;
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

/** 拖期系数的 90% 区间：mature、novel 照搬 START「Elon 时间」（实际用时 / 公开承诺），routine 是游戏性设定。 */
export function slipRange(cls: SlipClass): [number, number] {
  const raw: readonly [number, number] =
    cls === 'mature' ? (START.engineering.elonTimeHardware.range as [number, number])
    : cls === 'novel' ? (START.engineering.elonTimeStarshipOrbit.range as [number, number])
    : SLIP_ROUTINE_RANGE;
  return [raw[0], raw[1]];
}

/** 模板的计划工期，天。Terafab 读 START（建设期区间中点，月 → 天）。 */
export function templatePlannedDays(t: ProjectTemplateId): number {
  const pd = PROJECT_TEMPLATES[t].plannedDays;
  if (pd !== null) return pd;
  return Math.round((START.tesla.terafabBuildMonths.value * DAYS_PER_YEAR) / 12);
}

/** 自建电源里储能部分的每瓦造价，美元/W（SELF_POWER_STORAGE_HOURS × Megapack 每 Wh 价格）。 */
export function selfPowerStorageCostPerW(): number {
  return SELF_POWER_STORAGE_HOURS * START.world.megapackPricePerWh.value;
}

/** 自建电源（燃气电厂 + 配套储能）的每瓦造价，美元/W。 */
export function selfPowerCostPerW(): number {
  return START.world.gasPlantCostPerWatt.value + selfPowerStorageCostPerW();
}

/** routine 类拖期系数的中位数（对数正态的 90% 区间 [lo, hi] 的中位数 = √(lo·hi)）。 */
export function routineSlipMedian(): number {
  return Math.sqrt(SLIP_ROUTINE_RANGE[0] * SLIP_ROUTINE_RANGE[1]);
}

/** 机房不含芯片（服务器）的每瓦造价，美元/W：START 的每瓦总造价 × (1 − 服务器占比)。 */
export function dataCenterShellCostPerW(): number {
  return START.world.dataCenterCostPerWatt.value * (1 - START.world.dataCenterServerCostShare.value);
}

/**
 * 模板在给定规模下的正常档计划费用，美元（= 日费用 × 计划工期；拖期时按同样的日费用继续花，总花费 ≈ 计划费用 × 拖期系数）。
 * 地面机房的芯片（服务器）另买，只算其余部分；供电方式为 'self' 时再加同样功率的自建电源（含储能）。
 * 机房与自建电源：START 的每瓦造价是现实里已经含了常规超支的实际造价，所以计划费用 = 现实造价 / routine 拖期的中位数，
 * 这样典型的总花费正好对上 START。
 */
export function templateCostUsd(t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null = null): number {
  const tb = PROJECT_TEMPLATES[t];
  if (tb.costUsd !== null) return tb.costUsd;
  if (tb.costPerSize !== null) return tb.costPerSize * size;
  switch (t) {
    case 'groundDataCenter':
      return ((dataCenterShellCostPerW() + (powerSource === 'self' ? selfPowerCostPerW() : 0)) * size) / routineSlipMedian();
    case 'selfPower': return (selfPowerCostPerW() * size) / routineSlipMedian();
    case 'terafab': return START.tesla.terafabPhaseOneInvestment.value;
    default: throw new Error(`projects: 模板 ${t} 没有费用定义`);
  }
}

/** 项目花费里属于储能（由 Tesla 供货）的比例：按每瓦造价的构成算，与规模和拖期无关。 */
export function storageShareOfCost(p: Pick<Project, 'template' | 'size' | 'powerSource' | 'costUsd'>): number {
  if (p.template === 'selfPower') return selfPowerStorageCostPerW() / selfPowerCostPerW();
  if (p.template === 'groundDataCenter' && p.powerSource === 'self') return selfPowerStorageCostPerW() / (dataCenterShellCostPerW() + selfPowerCostPerW());
  return 0;
}

/**
 * 开局就在建的研发类（费用化）项目的年烧钱率，美元/年（实体 e 付的那部分）。现实里这笔钱已经含在 START 推出的起点经营成本里，
 * companies 从起点成本中扣掉它，起点的现金流才对得上 START。
 */
export function startExpensedBurnPerYear(e: EntityId): number {
  let usd = 0;
  for (const a of PROJECTS_AT_START) {
    const tb = PROJECT_TEMPLATES[a.template];
    if (!tb.expensed || UNIT_ENTITY[tb.unit] !== e) continue;
    usd += (templateCostUsd(a.template, a.size, a.powerSource) / templatePlannedDays(a.template)) * DAYS_PER_YEAR;
  }
  return usd;
}

/** 项目的经营单元所属实体（记账用）。 */
export function projectEntity(p: Project): EntityId {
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

/** 承诺日期的激进系数（0–1），按公开区间中点算。 */
export function commitAggressiveness(s: GameState, p: Project, dueDay: number): number {
  const mid = projectEtaInterval(s, p).mid;
  const span = Math.max(1, mid - s.day) * COMMIT_AGGRESSIVE_SPAN;
  const x = (mid - dueDay) / span;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** 未到期承诺的合成权重 1 − Π(1 − w)，w = 基础权重 + (1 − 基础权重) × 激进系数（不分配内存）。 */
function commitmentWeight(s: GameState): number {
  let keep = 1;
  const list = s.projects.list;
  for (let i = 0; i < list.length; i++) {
    const c = list[i].commitment;
    if (c === null || c.status !== 'pending' || list[i].status !== 'active') continue;
    const w = COMMIT_BOOST_BASE_WEIGHT + (1 - COMMIT_BOOST_BASE_WEIGHT) * c.aggressiveness;
    keep *= 1 - w;
  }
  return 1 - keep;
}

/** 未兑现承诺带来的估值倍数提升（0–COMMIT_VALUATION_BOOST_MAX）。economy 计算市值时读。 */
export function valuationBoost(s: GameState): number {
  return COMMIT_VALUATION_BOOST_MAX * commitmentWeight(s);
}

/** 承诺带来的招聘提速（0–COMMIT_HIRING_BOOST_MAX）。 */
export function hiringBoost(s: GameState): number {
  return COMMIT_HIRING_BOOST_MAX * commitmentWeight(s);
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

/** 正常档的日费用 × 档位倍数，美元/日。 */
export function projectDailyCostUsd(p: Project): number {
  return (p.costUsd / p.plannedDays) * FUNDING_COST[p.funding];
}

// ============================================================================
// 立项（内部）
// ============================================================================

/** 这次立项该用的拖期类别：可重复模板还没有完工过同类项目时按自己的类别，否则 routine。 */
function slipClassFor(list: readonly Project[], t: ProjectTemplateId): SlipClass {
  const tb = PROJECT_TEMPLATES[t];
  if (!tb.repeatable) return tb.slip;
  for (const p of list) if (p.template === t && p.status === 'done') return 'routine';
  return tb.slip;
}

function fmtW(w: number): string {
  if (w >= 1e9) return `${+(w / 1e9).toFixed(2)} GW`;
  if (w >= 1e6) return `${+(w / 1e6).toFixed(1)} MW`;
  return `${Math.round(w / 1e3)} kW`;
}

/** 金额 → 「12.3 亿美元」。 */
export function fmtUsd(usd: number): string {
  if (Math.abs(usd) >= 1e8) return `${+(usd / 1e8).toFixed(1)} 亿美元`;
  return `${+(usd / 1e4).toFixed(0)} 万美元`;
}

function projectLabel(t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null): string {
  const base = PROJECT_TEMPLATES[t].label;
  switch (t) {
    case 'groundDataCenter': return `${base} ${fmtW(size)}（${powerSource === 'self' ? '自建电源' : '并网'}）`;
    case 'selfPower': return `${base} ${fmtW(size)}`;
    case 'satelliteLine': return `${base} ${Math.round(size)} 颗/年`;
    default: return base;
  }
}

function makeProject(
  st: ProjectsState, rng: RngStreams, t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null,
  day: number, cls: SlipClass,
): Project {
  const tb = PROJECT_TEMPLATES[t];
  const sz = tb.costUsd !== null ? 1 : size;
  const ps = t === 'groundDataCenter' ? (powerSource ?? 'grid') : null;
  const [lo, hi] = slipRange(cls);
  const slip = Math.max(SLIP_FLOOR, lognormalRange(rng, 'projects', lo, hi));
  const plannedDays = templatePlannedDays(t);
  return {
    id: `p${st.nextId++}`,
    template: t,
    label: projectLabel(t, sz, ps),
    unit: tb.unit,
    size: sz,
    powerSource: ps,
    status: 'active',
    startDay: day,
    plannedDays,
    slip,
    trueDays: plannedDays * slip,
    workDays: 0,
    funding: 2,
    costUsd: templateCostUsd(t, sz, ps),
    spentUsd: 0,
    doneDay: null,
    commitment: null,
    milestoneAsked: false,
  };
}

// ============================================================================
// 每日步进
// ============================================================================

/** 付项目的日费用，返回实际花到的钱。Terafab 按出资比例由两家分摊。 */
function payProject(s: GameState, p: Project, usd: number): number {
  const line = PROJECT_TEMPLATES[p.template].costLine;
  if (p.template === 'terafab') {
    const t = usd * TERAFAB_TESLA_SHARE;
    return trySpend(s, 'tesla', t, line) + trySpend(s, 'spacex', usd - t, line);
  }
  return trySpend(s, projectEntity(p), usd, line);
}

/** 逾期承诺：把累计扣分补到“逾期月数 × 每月扣分”（不超过上限）。 */
function chargeLate(s: GameState, p: Project, c: Commitment, targetLoss: number): void {
  const t = Math.min(CREDIBILITY_LATE_LOSS_MAX, targetLoss);
  if (t > c.lateLoss + 1e-12) {
    const before = s.projects.credibility;
    adjustCredibility(s, -(t - c.lateLoss), `「${p.label}」逾期`);
    c.credibilityDelta += s.projects.credibility - before;
    // 按名义扣分记账（信誉到了下限时实际扣不动，也不再重试）。
    c.lateLoss = t;
  }
}

function completeProject(s: GameState, p: Project): void {
  p.status = 'done';
  p.doneDay = s.day;
  s.projects.completedToday.push(p.id);
  const days = s.day - p.startDay;
  logEvent(s, 'project', `「${p.label}」完工：用时 ${days} 天（计划 ${p.plannedDays} 天），花费 ${fmtUsd(p.spentUsd)}`, 'good');
  const c = p.commitment;
  if (c !== null) {
    if (c.status === 'pending') {
      c.status = 'met';
      const before = s.projects.credibility;
      adjustCredibility(s, CREDIBILITY_ON_TIME_GAIN * (0.5 + c.aggressiveness), `「${p.label}」按承诺日期完工`);
      c.credibilityDelta += s.projects.credibility - before;
    } else if (c.status === 'missed') {
      logEvent(s, 'project', `「${p.label}」比承诺晚了 ${s.day - c.dueDay} 天，逾期扣分到此为止`, 'info');
    }
  }
}

function openMilestoneDecision(s: GameState, p: Project): void {
  const c = p.commitment;
  const eta = projectEtaInterval(s, p);
  const daily = projectDailyCostUsd(p);
  const rushDaily = (p.costUsd / p.plannedDays) * FUNDING_COST[3];
  const pct = Math.round(publicProgress(p) * 100);
  const range = `${formatGameDate(Math.round(eta.lo))} 到 ${formatGameDate(Math.round(eta.hi))}`;
  if (c !== null && c.status === 'pending' && eta.hi > c.dueDay) {
    const draft: DecisionDraft = {
      kind: 'projectMilestone',
      title: `「${p.label}」可能赶不上承诺日期`,
      body: `按计划的工作量已完成 ${pct}%。公开估计的完工区间是 ${range}，而承诺的日期是 ${formatGameDate(c.dueDay)}。`
        + `逾期每个月扣 ${CREDIBILITY_LATE_LOSS_PER_MONTH} 信誉，一条承诺最多扣 ${CREDIBILITY_LATE_LOSS_MAX}。`,
      options: [
        { id: 'keep', label: '维持现状', detail: `档位和承诺都不变（每天约 ${fmtUsd(daily)}）。能不能按期看运气，赶不上就按月扣信誉。` },
        { id: 'rush', label: '加急抢工期', detail: `切到加急档：进度快 ${Math.round((FUNDING_SPEED[3] - 1) * 100)}%，每天花费升到约 ${fmtUsd(rushDaily)}，总花费随之上升。` },
        { id: 'delay', label: '推迟承诺', detail: `承诺日期改到公开区间的上沿 ${formatGameDate(Math.ceil(eta.hi))}：立刻扣 ${MILESTONE_DELAY_CREDIBILITY_COST} 信誉，承诺带来的估值提升按新日期重算（变小）。` },
      ],
      defaultOptionId: 'keep',
      ref: p.id,
    };
    openDecision(s, draft);
    return;
  }
  if (c === null && !PROJECT_TEMPLATES[p.template].repeatable) {
    const due = Math.max(s.day + COMMIT_MIN_LEAD_DAYS, Math.round(eta.mid));
    const draft: DecisionDraft = {
      kind: 'projectMilestone',
      title: `「${p.label}」过半：要不要公开承诺日期`,
      body: `按计划的工作量已完成 ${pct}%，已花 ${fmtUsd(p.spentUsd)}。公开估计的完工区间是 ${range}。`
        + '公开承诺会立刻抬高估值和招聘速度，按期兑现加信誉，逾期按月扣信誉。',
      options: [
        { id: 'skip', label: '不承诺', detail: '保持沉默：没有估值提升，也没有逾期风险。' },
        { id: 'commit', label: `承诺 ${formatGameDate(due)}`, detail: `按公开区间的中点承诺：估值倍数马上提高，按期完工信誉加 ${(CREDIBILITY_ON_TIME_GAIN * 0.5).toFixed(0)} 左右；大约一半的可能会逾期。` },
        { id: 'rush', label: '加急，不承诺', detail: `切到加急档：进度快 ${Math.round((FUNDING_SPEED[3] - 1) * 100)}%，每天花费从约 ${fmtUsd(daily)} 升到约 ${fmtUsd(rushDaily)}。` },
      ],
      defaultOptionId: 'skip',
      ref: p.id,
    };
    openDecision(s, draft);
  }
}

/** 每日项目推进（tick 顺序 3）：拨款、推进、完工、承诺到期、项目节点。 */
export function stepProjects(s: GameState): void {
  const st = s.projects;
  if (st.completedToday.length > 0) st.completedToday.length = 0;
  const list = st.list;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.status !== 'active') continue;
    // 1. 拨款与推进
    if (p.funding > 0) {
      const want = projectDailyCostUsd(p);
      const got = want > 0 ? payProject(s, p, want) : 0;
      if (got > 0) {
        p.spentUsd += got;
        p.workDays += FUNDING_SPEED[p.funding] * (got / want);
        const sh = storageShareOfCost(p);
        if (sh > 0) creditRelatedSupply(s, 'tesla', got * sh, 'storage');
      }
    }
    // 2. 完工
    if (p.workDays >= p.trueDays) { completeProject(s, p); continue; }
    // 3. 承诺到期
    const c = p.commitment;
    if (c !== null && s.day > c.dueDay && (c.status === 'pending' || c.status === 'missed')) {
      if (c.status === 'pending') {
        c.status = 'missed';
        logEvent(s, 'project', `「${p.label}」没能在承诺的 ${formatGameDate(c.dueDay)} 前完工`, 'bad');
      }
      const months = Math.ceil((s.day - c.dueDay) / DAYS_PER_MONTH);
      if (c.lateLoss < CREDIBILITY_LATE_LOSS_MAX) chargeLate(s, p, c, months * CREDIBILITY_LATE_LOSS_PER_MONTH);
    }
    // 4. 项目节点
    if (!p.milestoneAsked && publicProgress(p) >= PROJECT_MILESTONE_PROGRESS) {
      p.milestoneAsked = true;
      openMilestoneDecision(s, p);
    }
  }
}

// ============================================================================
// 行动与决策
// ============================================================================

const fail = (code: 'invalid' | 'notFound' | 'blocked', message: string): ActionResult => ({ ok: false, code, message });

function findProject(s: GameState, id: string): Project | null {
  for (const p of s.projects.list) if (p.id === id) return p;
  return null;
}

/** 立一个新项目（校验已由调用方做完）。返回项目。 */
export function startProject(s: GameState, t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null): Project {
  const cls = slipClassFor(s.projects.list, t);
  const p = makeProject(s.projects, s.rng, t, size, powerSource, s.day, cls);
  s.projects.list.push(p);
  logEvent(s, 'project', `立项「${p.label}」：计划 ${p.plannedDays} 天，正常档预算 ${fmtUsd(p.costUsd)}`, 'info');
  return p;
}

function makeCommitment(s: GameState, p: Project, dueDay: number): void {
  p.commitment = { madeDay: s.day, dueDay, aggressiveness: commitAggressiveness(s, p, dueDay), status: 'pending', credibilityDelta: 0, lateLoss: 0 };
  logEvent(s, 'project', `公开承诺「${p.label}」在 ${formatGameDate(dueDay)} 前完工`, 'info');
}

/** 立项、调档、砍掉、承诺。校验失败返回中文 message，状态不变。 */
export function handleProjectAction(s: GameState, a: ProjectAction): ActionResult {
  switch (a.type) {
    case 'startProject': {
      const tb = PROJECT_TEMPLATES[a.template];
      if (!tb.repeatable) {
        for (const p of s.projects.list) {
          if (p.template === a.template && p.status !== 'cancelled') {
            return fail('blocked', p.status === 'done' ? `「${tb.label}」已经完成，不能重复立项` : `「${tb.label}」已经在建`);
          }
        }
      }
      if (a.template === 'groundDataCenter' && a.powerSource === null) return fail('invalid', '地面数据中心要选择供电方式：并网或自建电源');
      startProject(s, a.template, a.size, a.powerSource);
      return { ok: true };
    }
    case 'setProjectFunding': {
      const p = findProject(s, a.projectId);
      if (p === null) return fail('notFound', '没有这个项目');
      if (p.status !== 'active') return fail('blocked', '项目已经结束，不能调整资金');
      p.funding = a.level;
      return { ok: true };
    }
    case 'cancelProject': {
      const p = findProject(s, a.projectId);
      if (p === null) return fail('notFound', '没有这个项目');
      if (p.status !== 'active') return fail('blocked', '项目已经结束');
      p.status = 'cancelled';
      p.doneDay = s.day;
      const back = p.spentUsd * CANCEL_RECOVERY;
      if (p.template === 'terafab') {
        earn(s, 'tesla', back * TERAFAB_TESLA_SHARE, 'otherRevenue');
        earn(s, 'spacex', back * (1 - TERAFAB_TESLA_SHARE), 'otherRevenue');
      } else earn(s, projectEntity(p), back, 'otherRevenue');
      logEvent(s, 'project', `砍掉「${p.label}」：已花 ${fmtUsd(p.spentUsd)}，收回 ${fmtUsd(back)}`, 'bad');
      const c = p.commitment;
      if (c !== null && (c.status === 'pending' || c.status === 'missed')) {
        c.status = 'missed';
        chargeLate(s, p, c, CREDIBILITY_LATE_LOSS_MAX);
      }
      return { ok: true };
    }
    case 'commitProject': {
      const p = findProject(s, a.projectId);
      if (p === null) return fail('notFound', '没有这个项目');
      if (p.status !== 'active') return fail('blocked', '项目已经结束，不能再承诺');
      if (p.commitment !== null) return fail('blocked', '这个项目已经公开承诺过日期');
      if (a.dueDay < s.day + COMMIT_MIN_LEAD_DAYS) return fail('invalid', `承诺日期至少要在 ${COMMIT_MIN_LEAD_DAYS} 天之后`);
      makeCommitment(s, p, a.dueDay);
      return { ok: true };
    }
  }
}

/** 'projectMilestone' 决策的处理。 */
export function resolveProjectDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  const p = d.ref === null ? null : findProject(s, d.ref);
  if (p === null || p.status !== 'active') return { ok: true };
  switch (optionId) {
    case 'rush':
      p.funding = 3;
      return { ok: true };
    case 'delay': {
      const c = p.commitment;
      if (c === null || c.status !== 'pending') return { ok: true };
      const due = Math.max(s.day + COMMIT_MIN_LEAD_DAYS, Math.ceil(projectEtaInterval(s, p).hi));
      const before = s.projects.credibility;
      adjustCredibility(s, -MILESTONE_DELAY_CREDIBILITY_COST, `推迟「${p.label}」的承诺`);
      c.credibilityDelta += s.projects.credibility - before;
      c.dueDay = due;
      c.aggressiveness = commitAggressiveness(s, p, due);
      logEvent(s, 'project', `「${p.label}」的承诺日期改到 ${formatGameDate(due)}`, 'info');
      return { ok: true };
    }
    case 'commit': {
      if (p.commitment !== null) return { ok: true };
      makeCommitment(s, p, Math.max(s.day + COMMIT_MIN_LEAD_DAYS, Math.round(projectEtaInterval(s, p).mid)));
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}
