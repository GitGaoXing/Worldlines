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
//   立项的计划花费不能低于 PROJECT_MIN_COST_USD（开局项目不受影响）。
// - 承诺（commitProject）：dueDay 至少在 COMMIT_MIN_LEAD_DAYS 之后，且不晚于公开区间上沿 ceil(hi)；激进系数 =
//   clamp((公开区间中点 − 承诺日) / ((公开区间中点 − 今天) × COMMIT_AGGRESSIVE_SPAN), 0, 1)。
//   没有风险的承诺没有好处：余量 slack = clamp((hi − 承诺日) / max(1, hi − 中点), 0, 1)（承诺在上沿处为 0，在中点或更早为 1），
//   重要性 m = min(1, 计划花费 / COMMIT_MATERIAL_COST_USD)。两者在承诺时算好存进 commitment（之后区间变了不重算；
//   “推迟承诺”按新日期重算 slack）。
//   每个项目只能承诺一次。承诺立刻抬高估值（valuationBoost）和招聘（hiringBoost），权重 = m × slack × (基础 + (1 − 基础) × 激进)，
//   到期或兑现为止。按期完工：adjustCredibility(+CREDIBILITY_ON_TIME_GAIN × (0.5 + aggressiveness) × m × slack)；
//   过了承诺日还没完工：状态变成 'missed'，当天扣一个月的份，此后每满一个月再扣 CREDIBILITY_LATE_LOSS_PER_MONTH × m，
//   累计不超过 CREDIBILITY_LATE_LOSS_MAX × m，完工时停止扣分。砍掉有承诺的项目按“永远逾期”处理：一次扣到上限。
// - 公开工期区间（projectEtaInterval）：在“总工作日”空间里分级嵌套，只用公开量决定何时收窄（见 etaWindowAtStage）。
//   UI 只能看这个和 publicProgress，不能看 slip / trueDays / etaSeed；日志和决策文字也只用这两个。
// - 砍掉（cancelProject）：收回游戏内实付金额 paidUsd 的 CANCEL_RECOVERY，按各家实付比例退（Terafab 两家分）。
//   这是资产处置（economy.addAssetSale），不是营收。开局前花掉的部分（spentUsd − paidUsd）不退。
// - 项目节点决策（'projectMilestone'）：公开进度第一次到 PROJECT_MILESTONE_PROGRESS 时，只在两种有取舍的情况下弹：
//   (a) 有未到期的承诺而公开区间的上沿已经晚于承诺日：维持 / 加急抢工期 / 推迟承诺（确定地扣一点信誉）；
//   (b) 一次性的关键项目（不可重复的模板）还没有承诺：不承诺 / 按公开区间中点承诺 / 加急。
//   其他项目不弹。
// - （M4-C）人手：进度再乘 optimus.labourFactor(s)（阶段一恒为 1；阶段二起 = clamp(人手供给 / 需求, LABOUR_MIN_FACTOR, 1)，
//   读昨天 stepOptimus 算好的人手压力）。岗位交给 Grok：新立的常规类项目抽到的 slip 再乘 oversight.jobsToGrokSlipFactor(s)
//   （份额 0 时为 1，不乘）。Optimus 产线（模板 optimusLine）：计划费用 = 规模 × OPTIMUS_CAPEX_PER_UNIT_YEAR，
//   立项另查 optimus.optimusLineBlockedReason（单线规模、产线条数上限）；完工效果（新产线）在 optimus.ts。
// - （M4-L）整流天线（模板 rectenna，阶段三起）：size = 直流输出 W，计划费用 = 规模 × RECTENNA_COST_PER_W；完工效果
//   （orbital.sps.rectennaW 加 size）在 sps.ts，由 stepOrbital 读 completedToday 兑现。
// - （M4 修复 G2，调度方 R-35）月壤产线的进口价：三条月壤产线的立项费用按“已立项、没砍掉的累计规模”递增计价（projectCostUsd、
//   regolithPlantPricedSize；常数在 balance「M4-D」末尾），立项、校验、预览同一个价。阶段二起立项另查人手上限（projectLabourBlockedReason：
//   立完之后在建项目要的人手超过现有人手的 PROJECT_LABOUR_BLOCK_MULTIPLE 倍不让立）。
// - （R-38）自己出钱、不受资本计划管的项目（projectSelfFunded：Boring 的掩体，未合并时 Tesla 的项目）当天一分钱都没花到就是“缺钱停工”：
//   停工、复工各记一条日志；标记 'stall:<项目 id>' 记在 events.announced（经 events.setAnnouncedFlag），完工、砍掉时清掉；项目卡读 projectStalled。

import {
  CANCEL_RECOVERY, COMMIT_AGGRESSIVE_SPAN, COMMIT_BOOST_BASE_WEIGHT, COMMIT_HIRING_BOOST_MAX, COMMIT_MATERIAL_COST_USD, COMMIT_MIN_LEAD_DAYS,
  COMMIT_VALUATION_BOOST_MAX, CREDIBILITY_LATE_LOSS_MAX, CREDIBILITY_LATE_LOSS_PER_MONTH, CREDIBILITY_MAX, CREDIBILITY_MIN,
  CREDIBILITY_ON_TIME_GAIN, CREDIBILITY_START, DAYS_PER_YEAR, ETA_MIN_WIDTH_DAYS, ETA_STAGE_FIRST, ETA_STAGE_SHRINK, ETA_STAGE_STEP,
  FUNDING_COST, FUNDING_SPEED, LUNAR_STORAGE_COST_FACTOR,
  MILESTONE_DELAY_CREDIBILITY_COST, PROJECTS_AT_START, PROJECT_MILESTONE_PROGRESS, PROJECT_MIN_COST_USD, PROJECT_TEMPLATES, RECTENNA_COST_PER_W,
  SELF_POWER_STORAGE_HOURS, SLIP_FLOOR, SLIP_ROUTINE_RANGE, TERAFAB_MAX_MODULES, TERAFAB_TESLA_SHARE, OPTIMUS_CAPEX_PER_UNIT_YEAR,
  LUNAR_PLANT_IMPORT_EXP, LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR, LUNAR_PLANT_IMPORT_REF_KG_PER_YEAR, PROJECT_LABOUR_BLOCK_MULTIPLE,
  type FundingLevel, type ProjectTemplateId, type SlipClass,
} from '../data/balance';
import { START } from '../data/start2027';
import { ENTITY_LABELS, UNIT_ENTITY, type EntityId, type UnitId } from './ids';
import { announcedFlag, logEvent, openDecision, regulatorySlowdownFactor, setAnnouncedFlag } from './events';
import { phaseName } from './phases';
import { techProjectLock } from './tech';
import { addAssetSale, creditRelatedSupply, governedPool, poolOf, trySpend } from './economy';
import { teslaCostRate } from './companies';
import { labourDemandPersonYears, labourFactor, labourOfDailyUsd, labourSupplyPersonYears, optimusLineBlockedReason } from './optimus';
import { jobsToGrokSlipFactor } from './oversight';
import { drawSeed, hashUnit, lognormalRange } from './random';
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
  /** 0–1，承诺日离公开区间上沿的余量（上沿处 0，中点或更早 1）；承诺时算定。 */
  slack: number;
  /** 0–1，项目的重要性 min(1, 计划花费 / COMMIT_MATERIAL_COST_USD)；承诺时算定。 */
  materiality: number;
  status: 'pending' | 'met' | 'missed';
  /** 这条承诺累计带来的信誉变化。 */
  credibilityDelta: number;
  /** 其中因逾期扣掉的部分（名义值，正数；不超过 CREDIBILITY_LATE_LOSS_MAX；实际扣分 = 名义值 × materiality）。 */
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
  /** 立项时用的拖期类别（公开：由模板和“同类是否完工过”决定）；公开区间的先验按它取。 */
  slipClass: SlipClass;
  /** 【隐藏】拖期系数与真实工期，天。UI 和选择器不得读取。 */
  slip: number;
  trueDays: number;
  /** 已完成的工作量，按真实工期计的天数（进度 = workDays / trueDays；公开显示用 projectEtaInterval）。 */
  workDays: number;
  funding: FundingLevel;
  /** 正常档的计划总费用，美元。 */
  costUsd: number;
  /** 累计花费，美元（含开局前已花的部分；显示和完工日志用）。 */
  spentUsd: number;
  /** 游戏内实付的累计金额，美元（不含开局前的花费；砍掉时按它退款）。 */
  paidUsd: number;
  /** 其中 Tesla 实付的部分，美元（只有 Terafab 由 Tesla 出资，其他项目为 0）。 */
  paidTeslaUsd: number;
  /** 【隐藏】公开工期区间各级位置的种子（立项时从 'eta' 流抽）。UI 和选择器不得读取。 */
  etaSeed: number;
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
    // M4-D：月面储能（size = Wh）锚 START 的 Megapack 每 Wh 价格，乘月面就地造的倍数。
    case 'lunarStorage': return START.world.megapackPricePerWh.value * LUNAR_STORAGE_COST_FACTOR * size;
    // M4-C：Optimus 产线按满产年产能付（balance 里 OPTIMUS_CAPEX_PER_UNIT_YEAR 声明在模板表之后，所以在这里算）。
    case 'optimusLine': return OPTIMUS_CAPEX_PER_UNIT_YEAR * size;
    // M4-L：整流天线按直流输出付（RECTENNA_COST_PER_W 在 balance 的「M4-L」一节，模板表之后声明，所以在这里算）。
    case 'rectenna': return RECTENNA_COST_PER_W * size;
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

// ---- 公开工期区间：分级嵌套 ----
//
// 区间定义在“总工作日”空间（和 workDays、trueDays 同一个量；T = trueDays 隐藏）。记 P = plannedDays，[a, b] = slipRange。
//   第 0 级（先验）：[L0, H0] = [P·a, P·b]，宽 W0 = H0 − L0。这是 90% 区间，T 有一成的可能落在外面。
//   第 k 级（k ≥ 1）：公开进度 q = workDays / P 越过第 k 个门槛 ETA_STAGE_FIRST + (k − 1)·ETA_STAGE_STEP 时进入。
//     宽度 W_k = min(W_{k−1}, max(ETA_MIN_WIDTH_DAYS, W_{k−1}·ETA_STAGE_SHRINK)) —— 只依赖公开量；
//     位置 lo_k = clamp(T − u_k·W_k, lo_{k−1}, hi_{k−1} − W_k)，hi_k = lo_k + W_k，u_k = hashUnit(etaSeed, k) ∈ [0, 1)。
//   由归纳：T ∈ [lo_{k−1}, hi_{k−1}] 且 W_k ≤ 上一级宽度 ⇒ T ∈ [lo_k, hi_k] ⊆ [lo_{k−1}, hi_{k−1}]。
//   第 1 级的“上一级”用 E0：T 在 [L0, H0] 里时 E0 = [L0, H0]；T 在外面时把 E0 向 T 那一侧扩到 T ± u_0·W0
//   （扩出的距离是隐藏的均匀数，所以第 1 级的位置也不直接暴露 T）。这时第 1 级会跑出公开的第 0 级 —— 先验本来就是 90% 区间。
//   给定公开区间，T 在区间里近似均匀（u_k 均匀、位置被夹住时整段都可能），解不出 T；进级的时刻只看公开的 q，也不泄露 T。
//   换算成日期：lo = 今天 + max(0, loW − workDays)，hi = max(lo, 今天 + hiW − workDays)。

/** 公开进度 q 下的区间级数（0 = 先验）。 */
export function etaStage(p: Pick<Project, 'workDays' | 'plannedDays'>): number {
  const q = p.workDays / p.plannedDays;
  if (!(q >= ETA_STAGE_FIRST)) return 0;
  return 1 + Math.floor((q - ETA_STAGE_FIRST) / ETA_STAGE_STEP);
}

/** 区间计算的输出（模块级，不分配）。 */
const ETA_OUT = { lo: 0, hi: 0 };

/** 第 stage 级的区间（总工作日空间），写进 ETA_OUT。 */
function etaWindowInto(p: Pick<Project, 'template' | 'plannedDays' | 'trueDays' | 'etaSeed'>, cls: SlipClass, stage: number): void {
  const [a, b] = slipRange(cls);
  const L0 = p.plannedDays * a, H0 = p.plannedDays * b, W0 = H0 - L0, T = p.trueDays;
  if (stage <= 0) { ETA_OUT.lo = L0; ETA_OUT.hi = H0; return; }
  let lo = L0, hi = H0;
  if (T < L0) lo = T - hashUnit(p.etaSeed, 0) * W0;
  else if (T > H0) hi = T + hashUnit(p.etaSeed, 0) * W0;
  let w = W0;
  for (let k = 1; k <= stage; k++) {
    const shrunk = w * ETA_STAGE_SHRINK;
    const wk = Math.min(w, Math.max(ETA_MIN_WIDTH_DAYS, shrunk));
    const x = T - hashUnit(p.etaSeed, k) * wk;
    const maxLo = hi - wk;
    const lk = x < lo ? lo : x > maxLo ? maxLo : x;
    const same = wk === w && lk === lo;
    lo = lk; hi = lk + wk; w = wk;
    if (same) break; // 宽度到底且位置被夹死，之后各级都一样
  }
  ETA_OUT.lo = lo; ETA_OUT.hi = hi;
}

/** 第 stage 级的公开区间（总工作日空间）。测试与调试用；会分配一个小对象。 */
export function etaWindowAtStage(p: Project, stage: number): { lo: number; hi: number } {
  etaWindowInto(p, p.slipClass, stage);
  return { lo: ETA_OUT.lo, hi: ETA_OUT.hi };
}

/**
 * 公开的完工日期区间（游戏日），见上面的分级嵌套。完工或砍掉的项目返回 doneDay 三个相同值。
 */
export function projectEtaInterval(s: GameState, p: Project): { lo: number; mid: number; hi: number } {
  if (p.status !== 'active') { const d = p.doneDay ?? s.day; return { lo: d, mid: d, hi: d }; }
  etaWindowInto(p, p.slipClass, etaStage(p));
  const lo = s.day + Math.max(0, ETA_OUT.lo - p.workDays);
  const hi = Math.max(lo, s.day + ETA_OUT.hi - p.workDays);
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

/** 承诺日期的余量（0–1）：clamp((hi − 承诺日) / max(1, hi − 中点), 0, 1)；承诺在公开区间上沿处为 0，在中点或更早为 1。 */
export function commitSlack(s: GameState, p: Project, dueDay: number): number {
  const e = projectEtaInterval(s, p);
  const x = (e.hi - dueDay) / Math.max(1, e.hi - e.mid);
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** 项目的重要性（0–1）：min(1, 计划花费 / COMMIT_MATERIAL_COST_USD)。 */
export function commitMateriality(p: Pick<Project, 'costUsd'>): number {
  const m = p.costUsd / COMMIT_MATERIAL_COST_USD;
  return m < 1 ? (m > 0 ? m : 0) : 1;
}

/** 一条承诺的估值/招聘权重：m × slack × (基础权重 + (1 − 基础权重) × 激进系数)。 */
export function commitmentBoostWeight(c: Pick<Commitment, 'materiality' | 'slack' | 'aggressiveness'>): number {
  return c.materiality * c.slack * (COMMIT_BOOST_BASE_WEIGHT + (1 - COMMIT_BOOST_BASE_WEIGHT) * c.aggressiveness);
}

/** 未到期承诺的合成权重 1 − Π(1 − w)，w 见 commitmentBoostWeight（不分配内存）。 */
function commitmentWeight(s: GameState): number {
  let keep = 1;
  const list = s.projects.list;
  for (let i = 0; i < list.length; i++) {
    const c = list[i].commitment;
    if (c === null || c.status !== 'pending' || list[i].status !== 'active') continue;
    keep *= 1 - commitmentBoostWeight(c);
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
// M4 修复 G2（调度方 R-35）：月壤产线的进口价、立项的人手上限；（R-38）自己出钱的项目缺钱停工
// ============================================================================

/** 三条月壤产线的模板（从地球买的部分按累计立项规模递增计价）。 */
const REGOLITH_PLANT_TEMPLATES: readonly ProjectTemplateId[] = ['regolithSolarPlant', 'regolithRadiatorPlant', 'regolithStructurePlant'];

export function isRegolithPlantTemplate(t: ProjectTemplateId): boolean {
  return REGOLITH_PLANT_TEMPLATES.includes(t);
}

/** 进口价的 P：已立项、没砍掉的月壤产线规模合计，kg/年（三条合计，在建 + 完工；自复制长出来的不算）。 */
export function importedRegolithPlantKgPerYear(list: readonly Project[]): number {
  let kg = 0;
  for (const p of list) if (p.status !== 'cancelled' && isRegolithPlantTemplate(p.template)) kg += p.size;
  return kg;
}

/** 边际单价倍数 m(P) = (1 + max(0, P − FREE) / REF)^EXP 从 0 积到 P（P 不超过额度时就是 P）。 */
function importPriceIntegral(P: number): number {
  const F = LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR, R = LUNAR_PLANT_IMPORT_REF_KG_PER_YEAR, k = LUNAR_PLANT_IMPORT_EXP;
  return P <= F ? P : F + (R / (k + 1)) * ((1 + (P - F) / R) ** (k + 1) - 1);
}

/** 已立项 P kg/年 时，下一点月壤产线的边际单价是模板表单价的几倍（界面显示用）。 */
export function regolithPlantPriceMul(P: number): number {
  const x = P - LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR;
  return x > 0 ? (1 + x / LUNAR_PLANT_IMPORT_REF_KG_PER_YEAR) ** LUNAR_PLANT_IMPORT_EXP : 1;
}

/**
 * 已立项 before kg/年 时再买 size kg/年 的“计价规模”（乘模板表单价就是费用）= 边际单价倍数从 before 积到 before + size。
 * 全在额度以内时就是 size（与线性价逐位相同；默认玩家的种子 2.2 Mt/年 落在这里）。积分对路径可加：拆成几个小项目买、建完再买，合起来一样贵；
 * 砍掉的项目不算（钱只退 CANCEL_RECOVERY，砍了重立不会更便宜）。
 */
export function regolithPlantPricedSize(before: number, size: number): number {
  if (before + size <= LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR) return size;
  return importPriceIntegral(before + size) - importPriceIntegral(before);
}

/**
 * 立项的正常档计划费用，美元：月壤产线按已立项的累计规模递增计价（R-35），其余模板同 templateCostUsd。
 * 立项（makeProject）、立项校验（handleProjectAction）、立项预览（selectors.previewStartProject）都用它。固定费用的一次性模板忽略 size。
 */
export function projectCostUsd(list: readonly Project[], t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null): number {
  const tb = PROJECT_TEMPLATES[t];
  if (tb.costUsd !== null) return tb.costUsd;
  if (tb.costPerSize !== null && isRegolithPlantTemplate(t)) return tb.costPerSize * regolithPlantPricedSize(importedRegolithPlantKgPerYear(list), size);
  return templateCostUsd(t, size, t === 'groundDataCenter' ? powerSource : null);
}

/**
 * 立一个计划费用 costUsd 的项目前后的人手占用 = 在建项目要的人手 ÷ 现有人手（新项目按立项时的正常档 FUNDING_COST[2] 算）；
 * own 是这个项目自己占的倍数。需求与供给用 optimus.ts 人手压力的同一套式子（labourDemandPersonYears、labourSupplyPersonYears、
 * labourOfDailyUsd），只是读今天的项目清单与存量（人手压力是昨天 stepOptimus 算的）。阶段一人手不算（optimus.labourFactor 恒为 1），返回 null。
 */
export function projectLabourLoad(s: GameState, t: ProjectTemplateId, costUsd: number): { before: number; after: number; own: number } | null {
  if (s.phase.current < 2) return null;
  const sup = labourSupplyPersonYears(s);
  if (!(sup > 0)) return null;
  const dem = labourDemandPersonYears(s.projects.list);
  const own = labourOfDailyUsd((costUsd / templatePlannedDays(t)) * FUNDING_COST[2]);
  return { before: dem / sup, after: (dem + own) / sup, own: own / sup };
}

/** 倍数 → 「2.4」「876」「4.2 万」。 */
function fmtMultiple(x: number): string {
  if (x >= 1e4) return `${+(x / 1e4).toFixed(1)} 万`;
  if (x >= 100) return `${Math.round(x)}`;
  return `${+x.toFixed(1)}`;
}

/** 立项的人手上限（R-35）：立完之后人手占用超过 PROJECT_LABOUR_BLOCK_MULTIPLE 倍时的原因；可以立为 null。预览与立项校验共用。 */
export function projectLabourBlockedReason(s: GameState, t: ProjectTemplateId, costUsd: number): string | null {
  const load = projectLabourLoad(s, t, costUsd);
  if (load === null || !(load.after > PROJECT_LABOUR_BLOCK_MULTIPLE)) return null;
  return `人手不够：立了它，在建项目要的人手是现有人手（人类员工加工厂里的 Optimus）的 ${fmtMultiple(load.after)} 倍，`
    + `上限 ${fmtMultiple(PROJECT_LABOUR_BLOCK_MULTIPLE)} 倍（超过以后所有项目都按最低速度拖着）。先等在建项目完工，或者把规模调小`;
}

/** “缺钱停工”的日志标记前缀（events.announced 里的 'stall:<项目 id>'）。 */
const STALL_FLAG = 'stall:';

/** 项目是不是由某家公司自己的现金付、不受资本计划管（Boring 的掩体；未合并时 Tesla 的项目）。Terafab 两家分摊，不算。 */
export function projectSelfFunded(s: GameState, p: Pick<Project, 'template' | 'unit'>): boolean {
  if (p.template === 'terafab' || p.template === 'terafabModule') return false;
  return poolOf(s, UNIT_ENTITY[p.unit]) !== governedPool(s);
}

/** 自己出钱的项目当天因缺钱停工了没有（停工那天记日志，复工时清除；见 stepProjects）。 */
export function projectStalled(s: GameState, p: Pick<Project, 'id'>): boolean {
  return announcedFlag(s, STALL_FLAG, p.id);
}

/** R-38：自己出钱的项目一分钱都没花到就是停工，停工、复工各记一条日志（只在状态变化时）。 */
function noteStall(s: GameState, p: Project, paid: boolean): void {
  const was = announcedFlag(s, STALL_FLAG, p.id);
  if (paid === was) {
    const who = ENTITY_LABELS[projectEntity(p)];
    setAnnouncedFlag(s, STALL_FLAG, p.id, !paid);
    if (paid) logEvent(s, 'project', `「${p.label}」复工：${who} 又有钱了`, 'good');
    else logEvent(s, 'project', `「${p.label}」缺钱停工：${who} 的现金用完了。这个项目由 ${who} 自己出钱、不受资本计划管，给 ${who} 注资才能复工`, 'bad');
  }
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

/** M4-D：质量流 kg/年 → 「120 万吨/年」「500 吨/年」。 */
function fmtKgPerYear(kgPerYear: number): string {
  const t = kgPerYear / 1e3;
  return t >= 1e4 ? `${+(t / 1e4).toFixed(1)} 万吨/年` : `${Math.round(t)} 吨/年`;
}

/** M4-D：体积 m³ → 「12 万 m³」「5000 m³」。 */
function fmtM3(m3: number): string {
  return m3 >= 1e4 ? `${+(m3 / 1e4).toFixed(1)} 万 m³` : `${Math.round(m3)} m³`;
}

/** M4-D：能量 Wh → 「1.2 GWh」。 */
function fmtWh(wh: number): string {
  if (wh >= 1e12) return `${+(wh / 1e12).toFixed(2)} TWh`;
  if (wh >= 1e9) return `${+(wh / 1e9).toFixed(2)} GWh`;
  return `${+(wh / 1e6).toFixed(1)} MWh`;
}

function projectLabel(t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null): string {
  const base = PROJECT_TEMPLATES[t].label;
  switch (t) {
    case 'groundDataCenter': return `${base} ${fmtW(size)}（${powerSource === 'self' ? '自建电源' : '并网'}）`;
    case 'selfPower': return `${base} ${fmtW(size)}`;
    case 'satelliteLine': return `${base} ${Math.round(size)} 颗/年`;
    case 'terafabModule': return `${base} ${Math.round(size / 1000)} 千片/月`; // M4-B
    // M4-D：月面项目（完工效果在 lunar.ts）
    case 'lunarShelterTunnel': return `${base} ${fmtM3(size)}`;
    case 'regolithSolarPlant': case 'regolithRadiatorPlant': case 'regolithStructurePlant': return `${base} ${fmtKgPerYear(size)}`;
    case 'lunarSolarField': return `${base} ${fmtW(size)}`;
    case 'lunarStorage': return `${base} ${fmtWh(size)}`;
    case 'massDriver': return `${base} ${+size.toFixed(1)} 台`;
    case 'optimusLine': return `${base} ${size >= 1e4 ? `${+(size / 1e4).toFixed(1)} 万` : Math.round(size)} 台/年`; // M4-C
    case 'rectenna': return `${base} ${fmtW(size)}（直流输出）`; // M4-L
    case 'beltTug': return `${base} ${fmtKgPerYear(size)}`; // M5-A：运力（完工效果在 belt.ts）
    default: return base;
  }
}

/** slipMul：抽到的拖期系数再乘的倍数（M4-C：岗位交给 Grok 让常规类项目快一点；默认 1，乘 1 不改变数值）。 */
function makeProject(
  st: ProjectsState, rng: RngStreams, t: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null,
  day: number, cls: SlipClass, slipMul = 1,
): Project {
  const tb = PROJECT_TEMPLATES[t];
  const sz = tb.costUsd !== null ? 1 : size;
  const ps = t === 'groundDataCenter' ? (powerSource ?? 'grid') : null;
  const [lo, hi] = slipRange(cls);
  const slip = Math.max(SLIP_FLOOR, lognormalRange(rng, 'projects', lo, hi) * slipMul);
  const etaSeed = drawSeed(rng, 'eta');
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
    slipClass: cls,
    slip,
    trueDays: plannedDays * slip,
    workDays: 0,
    funding: 2,
    costUsd: projectCostUsd(st.list, t, sz, ps), // R-35：月壤产线按已立项的累计规模计价（立项前的 P0，不含自己）
    spentUsd: 0,
    paidUsd: 0,
    paidTeslaUsd: 0,
    etaSeed,
    doneDay: null,
    commitment: null,
    milestoneAsked: false,
  };
}

// ============================================================================
// 每日步进
// ============================================================================

/** 付项目的日费用，返回实际花到的钱，并记进 paidUsd（Terafab 另记 Tesla 付的部分）。Terafab 按出资比例由两家分摊。 */
function payProject(s: GameState, p: Project, usd: number): number {
  const line = PROJECT_TEMPLATES[p.template].costLine;
  let got: number;
  if (p.template === 'terafab' || p.template === 'terafabModule') {
    const t = usd * TERAFAB_TESLA_SHARE;
    const paidT = trySpend(s, 'tesla', t, line);
    got = paidT + trySpend(s, 'spacex', usd - t, line);
    p.paidTeslaUsd += paidT;
  } else got = trySpend(s, projectEntity(p), usd, line);
  p.paidUsd += got;
  return got;
}

/** 逾期承诺：把累计扣分补到“逾期月数 × 每月扣分”（名义值，不超过上限）；实际扣分再乘承诺的重要性 m。 */
function chargeLate(s: GameState, p: Project, c: Commitment, targetLoss: number): void {
  const t = Math.min(CREDIBILITY_LATE_LOSS_MAX, targetLoss);
  if (t > c.lateLoss + 1e-12) {
    const before = s.projects.credibility;
    adjustCredibility(s, -(t - c.lateLoss) * c.materiality, `「${p.label}」逾期`);
    c.credibilityDelta += s.projects.credibility - before;
    // 按名义扣分记账（信誉到了下限时实际扣不动，也不再重试）。
    c.lateLoss = t;
  }
}

function completeProject(s: GameState, p: Project): void {
  p.status = 'done';
  p.doneDay = s.day;
  setAnnouncedFlag(s, STALL_FLAG, p.id, false); // R-38：停工标记（合并前停工、合并后才完工的 Tesla 项目）随项目结束清掉
  s.projects.completedToday.push(p.id);
  const days = s.day - p.startDay;
  logEvent(s, 'project', `「${p.label}」完工：用时 ${days} 天（计划 ${p.plannedDays} 天），花费 ${fmtUsd(p.spentUsd)}`, 'good');
  const c = p.commitment;
  if (c !== null) {
    if (c.status === 'pending') {
      c.status = 'met';
      const before = s.projects.credibility;
      adjustCredibility(s, CREDIBILITY_ON_TIME_GAIN * (0.5 + c.aggressiveness) * c.materiality * c.slack, `「${p.label}」按承诺日期完工`);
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
  // 已经在加急档（最高档）时不再给“加急”选项：选了也没有变化，文案还会写成“从 X 升到 X”。
  const canRush = p.funding < 3;
  if (c !== null && c.status === 'pending' && eta.hi > c.dueDay) {
    const draft: DecisionDraft = {
      kind: 'projectMilestone',
      title: `「${p.label}」可能赶不上承诺日期`,
      body: `按计划的工作量已完成 ${pct}%。公开估计的完工区间是 ${range}，而承诺的日期是 ${formatGameDate(c.dueDay)}。`
        + `逾期每个月扣 ${+(CREDIBILITY_LATE_LOSS_PER_MONTH * c.materiality).toFixed(1)} 信誉，这条承诺最多扣 ${+(CREDIBILITY_LATE_LOSS_MAX * c.materiality).toFixed(1)}。`,
      options: [
        { id: 'keep', label: '维持现状', detail: `档位和承诺都不变（每天约 ${fmtUsd(daily)}）。能不能按期看运气，赶不上就按月扣信誉。` },
        ...(canRush ? [{ id: 'rush', label: '加急抢工期', detail: `切到加急档：进度快 ${Math.round((FUNDING_SPEED[3] - 1) * 100)}%，每天花费升到约 ${fmtUsd(rushDaily)}，总花费随之上升。` }] : []),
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
        { id: 'commit', label: `承诺 ${formatGameDate(due)}`, detail: `按公开区间的中点承诺：估值倍数马上提高，按期完工信誉加 ${(CREDIBILITY_ON_TIME_GAIN * 0.5 * commitMateriality(p)).toFixed(0)} 左右；大约一半的可能会逾期。` },
        ...(canRush ? [{ id: 'rush', label: '加急，不承诺', detail: `切到加急档：进度快 ${Math.round((FUNDING_SPEED[3] - 1) * 100)}%，每天花费从约 ${fmtUsd(daily)} 升到约 ${fmtUsd(rushDaily)}。` }] : []),
      ],
      defaultOptionId: 'skip',
      ref: p.id,
    };
    openDecision(s, draft);
  }
}

/** 资金档的中文名（改档日志用；下标同 FundingLevel）。 */
const FUNDING_NAMES: readonly string[] = ['暂停', '半速', '正常', '加急'];

/** 每日项目推进（tick 顺序 3）：拨款、推进、完工、承诺到期、项目节点。 */
export function stepProjects(s: GameState): void {
  const st = s.projects;
  if (st.completedToday.length > 0) st.completedToday.length = 0;
  const list = st.list;
  const reg = regulatorySlowdownFactor(s); // 监管减速：项目推进速度的倍数（钱照花，进度变慢）
  const lab = labourFactor(s);             // M4-C 人手系数（阶段一恒为 1；乘 1 不改变数值）
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.status !== 'active') continue;
    // 1. 拨款与推进
    if (p.funding > 0) {
      const want = projectDailyCostUsd(p);
      const got = want > 0 ? payProject(s, p, want) : 0;
      if (got > 0) {
        p.spentUsd += got;
        p.workDays += FUNDING_SPEED[p.funding] * (got / want) * reg * lab;
        const sh = storageShareOfCost(p);
        if (sh > 0) creditRelatedSupply(s, 'tesla', got * sh, 'storage', teslaCostRate());
      }
      // R-38：自己出钱的项目（Boring 的掩体等）钱用完就停工，停工、复工各记一次日志（项目卡读同一个标记）
      if (want > 0 && projectSelfFunded(s, p)) noteStall(s, p, got > 0);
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
  const p = makeProject(s.projects, s.rng, t, size, powerSource, s.day, cls, cls === 'routine' ? jobsToGrokSlipFactor(s) : 1);
  s.projects.list.push(p);
  logEvent(s, 'project', `立项「${p.label}」：计划 ${p.plannedDays} 天，正常档预算 ${fmtUsd(p.costUsd)}`, 'info');
  return p;
}

function makeCommitment(s: GameState, p: Project, dueDay: number): void {
  p.commitment = {
    madeDay: s.day, dueDay, aggressiveness: commitAggressiveness(s, p, dueDay),
    slack: commitSlack(s, p, dueDay), materiality: commitMateriality(p),
    status: 'pending', credibilityDelta: 0, lateLoss: 0,
  };
  logEvent(s, 'project', `公开承诺「${p.label}」在 ${formatGameDate(dueDay)} 前完工`, 'info');
}

/** 立项、调档、砍掉、承诺。校验失败返回中文 message，状态不变。 */
export function handleProjectAction(s: GameState, a: ProjectAction): ActionResult {
  switch (a.type) {
    case 'startProject': {
      const tb = PROJECT_TEMPLATES[a.template];
      if (tb.minPhase !== undefined && s.phase.current < tb.minPhase) return fail('blocked', `「${tb.label}」要到${phaseName(tb.minPhase)}才能立项`);
      // M4-G：被科技节点的 unlocksProject 列出的模板，要那个节点已完成（并已生效）才能立项
      const techLock = techProjectLock(s, a.template);
      if (techLock !== null) return fail('blocked', `要先研究「${techLock.label}」`);
      if (!tb.repeatable) {
        for (const p of s.projects.list) {
          if (p.template === a.template && p.status !== 'cancelled') {
            return fail('blocked', p.status === 'done' ? `「${tb.label}」已经完成，不能重复立项` : `「${tb.label}」已经在建`);
          }
        }
      }
      if (a.template === 'terafabModule') { // M4-B：一期完工后才能立模块；模块数有上限
        let done1 = false, mods = 0;
        for (const p of s.projects.list) {
          if (p.template === 'terafab' && p.status === 'done') done1 = true;
          if (p.template === 'terafabModule' && p.status !== 'cancelled') mods++;
        }
        if (!done1) return fail('blocked', '要等 Terafab 一期完工，才能追加模块');
        if (mods >= TERAFAB_MAX_MODULES) return fail('blocked', `Terafab 模块已达上限 ${TERAFAB_MAX_MODULES} 个`);
      }
      if (a.template === 'optimusLine') { // M4-C：单线规模、产线条数上限
        const why = optimusLineBlockedReason(s, a.size);
        if (why !== null) return fail('blocked', why);
      }
      if (a.template === 'groundDataCenter' && a.powerSource === null) return fail('invalid', '地面数据中心要选择供电方式：并网或自建电源');
      const cost = projectCostUsd(s.projects.list, a.template, tb.costUsd !== null ? 1 : a.size, a.template === 'groundDataCenter' ? a.powerSource : null);
      if (!(cost >= PROJECT_MIN_COST_USD)) return fail('invalid', `项目规模太小：计划花费 ${fmtUsd(cost)}，至少要 ${fmtUsd(PROJECT_MIN_COST_USD)}`);
      const labour = projectLabourBlockedReason(s, a.template, cost); // R-35：人手上限（阶段二起）
      if (labour !== null) return fail('blocked', labour);
      startProject(s, a.template, a.size, a.powerSource);
      return { ok: true };
    }
    case 'setProjectFunding': {
      const p = findProject(s, a.projectId);
      if (p === null) return fail('notFound', '没有这个项目');
      if (p.status !== 'active') return fail('blocked', '项目已经结束，不能调整资金');
      if (p.funding !== a.level) {
        logEvent(s, 'project', `「${p.label}」资金档：${FUNDING_NAMES[p.funding]} → ${FUNDING_NAMES[a.level]}`, 'info');
        p.funding = a.level;
      }
      return { ok: true };
    }
    case 'cancelProject': {
      const p = findProject(s, a.projectId);
      if (p === null) return fail('notFound', '没有这个项目');
      if (p.status !== 'active') return fail('blocked', '项目已经结束');
      p.status = 'cancelled';
      p.doneDay = s.day;
      setAnnouncedFlag(s, STALL_FLAG, p.id, false); // R-38：停工标记随项目结束清掉
      // 只退游戏内实付的钱（开局前花掉的不退），按各家实付比例；是资产处置，不是营收。
      const back = p.paidUsd * CANCEL_RECOVERY;
      if (p.template === 'terafab' || p.template === 'terafabModule') {
        const backT = p.paidTeslaUsd * CANCEL_RECOVERY;
        addAssetSale(s, 'tesla', backT);
        addAssetSale(s, 'spacex', back - backT);
      } else addAssetSale(s, projectEntity(p), back);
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
      if (a.dueDay > Math.ceil(projectEtaInterval(s, p).hi)) return fail('invalid', '承诺日期不能晚于公开的最晚完工日');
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
      c.slack = commitSlack(s, p, due);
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
