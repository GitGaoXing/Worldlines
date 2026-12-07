// tech.ts — 科技树：研发人力、研究速度、节点进度、效果键与解锁标志（PLAN「科技树与研究」）。M3 实现包 C。
//
// 【所有权】切片 state.tech。只有本文件改写它。节点定义在 data/tech.ts（TECH_NODES）。
// 读：grok.researchFundedPerYear（研究线实际花到的钱）、grok.trainFlopsSmooth / Cp0Flops（实验算力）、
//     research.effectiveResearchMultiplier（玩家研究实际用到的放大倍数：Grok 的能力，加上“自动研究”的委托与限速，见 research.ts 文件头）、
//     research.publicResearchParams()（α_L、α_X 的公开值，修复包 G5 / R-33：不读 world.params）、projects.list（由项目承载的节点）、
//     events.regulatorySlowdownFactor（监管减速）。
// 写：只写 state.tech。花钱不在这里：研究线的钱由 research.stepResearch 统一花（trySpend(spacex, …, 'research')），
//     本模块只把花到的钱折算成研发人力，所以 Grok 的软件研究和科技树用的是同一批人（不拆分，设计决定，见报告）。
// 随机流：'tech'（地基新增，暂未使用；例如研究突破的抖动）。
//
// 【别的模块怎么读科技】只通过三个纯查询，不直接读 state.tech：
//   techEffect(s, key)   效果键的当前倍数（默认 1）。键的含义与读取点见 data/tech.ts 的 TECH_EFFECT_KEYS 注释（地基已接好）。
//   techBonus(s, key)    加成键的当前加量（默认 0），例如 oversightSlots。
//   techUnlocked(s, flag) 解锁标志（默认 false），例如 dispatcher、autoResearch、neuralinkL2。
// 三者读的是切片里的缓存（effects / bonuses / flags），只在节点完成时由 recomputeTechEffects 重算，热路径只是一次属性读取。
// 缓存的初值必须是“没有任何节点完成”时的值（全 1 / 全 0 / 全 false），这样 M2 的行为逐位不变（x × 1 与 x + 0 精确）。
//
// 【要实现的】（tick 顺序 9b：research 之后、oversight 之前）
// - 研发人力 laborPersonYearsPerYear = grok.researchFundedPerYear / TECH_USD_PER_RESEARCHER_YEAR（人年/年）。
// - 研究速度 speedPerYear（有效人年/年）= 研发人力^α_L × 实验算力项^α_X × Grok 的放大倍数（PLAN；α_L、α_X 原来取这条世界线的参数，
//   修复包 G5 起取公开参数 research.publicResearchParams()——先验中位，界面上的研究速度与预览倒不出世界线；
//   放大倍数用 research.effectiveResearchMultiplier(s)，与 Grok 自己的研究同一个数）。实验算力项和归一化（让起点的
//   速度 ≈ 起点研发人力）由实现包 C 定，常数放 balance.ts 的「M3-C」小节。监管减速期间乘 events.regulatorySlowdownFactor(s)。
//   越过研发自动化以后超出的那部分提速要委托“自动研究”才拿得到，限速按数量级收回（都在 effectiveResearchMultiplier 里）；
//   研发自动化之前委托与否、限速多少，研究速度都一样。
// - 每天按队列 queue 把研究速度 × dt 分给第一个“可研究”的节点（前置都已完成、没锁定、carrier 是 research、所属阶段 ≤ 当前阶段）；
//   做完的节点写 done / doneDay，调 recomputeTechEffects，记日志（logEvent(s, 'tech', …)）。队列空时研究速度不落到任何节点上。
// - 由项目承载的节点：对应模板的项目完工时（projects.list 里 status = 'done'）视为完成，同样重算效果。开局之前已经完成的项目
//   （如果有）在第一次步进时静默登记。
// - 委托了“自动研究”业务域时，队列由调度员（dispatcher.ts → policy 的 autoResearch 域函数）用 setResearchQueue 代管。
//
// 【行动】setResearchQueue（actions.ts 形状校验；本文件 handleTechAction 做业务校验：节点存在、没锁定、没完成、不重复、不超过 TECH_QUEUE_MAX）。
// 【不许碰】别的切片；花钱（研究支出归 research.ts）；data/tech.ts 的类型（可以加节点，改类型要先和调度方商量）。
//
// 【M4 实现包 G】（调度方 R-8 的 C + D；设计 8.4）
// - 预研：stepTech 和研究行动改用 techPreResearchable——可以研究下一个阶段的节点（前置可以是已完成或已预研的）。预研做完的节点进
//   preResearched（不进 done），效果、标志、unlocksProject 都不生效；进入新阶段时 activatePreResearch（phases.stepPhases 调，
//   stepTech 开头再兜一次）把所属阶段已到的节点按完成顺序并进 done，重算一次缓存。techResearchable（当前阶段的规则）行为不变，
//   默认策略仍只排当前阶段的节点（策略采用预研归二波 I），所以默认策略下 preResearched 永远是空的，阶段一逐位不变。
// - 可重复节点（repeatable）：第一级做完进 done，levels 记做完几级，效果每级乘一次；没到 maxLevel 时留在队列里接着做下一级，
//   第 k 级的工作量 = workPersonYears × TECH_REPEAT_WORK_GROWTH^(k−1)（techNodeWork）。预研只能做第一级。
// - unlocksProject：techProjectLock 给出立项前要先完成（并已生效）的节点，projects.handleProjectAction 的 startProject 校验它。
// - 研究人力单价读 techEffect('researcherCost')（researchLaborFromSpend 的第二个参数；起点归一用的 L0 不变）。
//
// 【M4 修复 G8：研究空转（S14；设计 M5_DESIGN_B 第 4 节，调度方 QB-6、QB-7）】
// - 普通研究节点的工作量乘 TECH_PHASE_WORK_MULT[所属阶段]（techNodeWork；节点表的 workPersonYears 仍是档位值）。
// - 带 approach 的可重复节点（data/tech.ts 表末五个）：没有等级上限；第 k 级工作量 = workPersonYears × TECH_REPEAT_BASE_MULT_BY_PHASE[解锁阶段]
//   × TECH_REPEAT_WORK_GROWTH^(k−1)；效果不是“每级乘一次”，而是每级把效果键离物理极限的剩余差距缩小 f（repeatEffectMul，纯函数）。
//   极限是静态倍数的（太阳翼、散热板、月面倍增）在 techCacheFor 里算进缓存（“其余”= 这个键上别的已生效节点的连乘）；极限随状态变的
//   （芯片能效、Optimus 单位成本）不进缓存，读点每天乘 chipEfficiencyRepeatMul / optimusCostRepeatMul。发射降本迭代保持 M4 语义。
// - techEffect 缺键时按 1：旧的第 6 版存档里没有 G8 新加的两个效果键（optimusUnitCost、lunarDoubling），读进来不升版本，下一次重算缓存时补上。

import {
  DAYS_PER_YEAR, GROK_RESEARCH_USD_PER_YEAR_START, TECH_PHASE_WORK_MULT, TECH_QUEUE_MAX, TECH_REPEAT_BASE_MULT_BY_PHASE, TECH_REPEAT_WORK_GROWTH,
  type ProjectTemplateId,
} from '../data/balance';
import { START } from '../data/start2027';
import {
  CMOS_FLOPS_PER_J_MAX, TECH_BONUS_KEYS, TECH_BRANCH_LABELS, TECH_EFFECT_KEYS, TECH_FLAGS, TECH_NODES,
  type TechBonusKey, type TechEffectKey, type TechFlag, type TechNodeDef,
} from '../data/tech';
import type { ActionResult, TechAction } from './actions';
import { logEvent, regulatorySlowdownFactor } from './events';
import { phaseName } from './phases';
import { hasCompleted } from './projects';
import { effectiveResearchMultiplier, publicResearchParams } from './research';
import type { GameState, InitContext } from './state';
import { researchCesIndexLn, researchCesRho } from './world';

export interface TechState {
  /** 研究队列（节点 id，先做前面的）。 */
  queue: string[];
  /** 各节点已完成的工作量，人年（只记开始过的节点）。 */
  progress: Record<string, number>;
  /** 已完成的节点 id，按完成顺序。 */
  done: string[];
  /** 节点 id → 完成的游戏日。 */
  doneDay: Record<string, number>;
  /** 研发人力，人年/年（研究线实际花到的钱折算）。 */
  laborPersonYearsPerYear: number;
  /** 研究速度，有效人年/年（含实验算力和 Grok 的放大倍数）。 */
  speedPerYear: number;
  /** 【缓存】效果键的当前倍数（recomputeTechEffects 写）。 */
  effects: Record<TechEffectKey, number>;
  /** 【缓存】加成键的当前加量。 */
  bonuses: Record<TechBonusKey, number>;
  /** 【缓存】解锁标志。 */
  flags: Record<TechFlag, boolean>;
  /** （M4）预研做完、所属阶段还没到的节点 id，按完成顺序；效果还没生效。完成日照样记在 doneDay。 */
  preResearched: string[];
  /** （M4）可重复节点 id → 做完的级数（≥ 1）；只记可重复节点。 */
  levels: Record<string, number>;
}

function neutralEffects(): Record<TechEffectKey, number> {
  const r = {} as Record<TechEffectKey, number>;
  for (const k of TECH_EFFECT_KEYS) r[k] = 1;
  return r;
}

function neutralBonuses(): Record<TechBonusKey, number> {
  const r = {} as Record<TechBonusKey, number>;
  for (const k of TECH_BONUS_KEYS) r[k] = 0;
  return r;
}

function neutralFlags(): Record<TechFlag, boolean> {
  const r = {} as Record<TechFlag, boolean>;
  for (const k of TECH_FLAGS) r[k] = false;
  return r;
}

export function initTech(_ctx: InitContext): TechState {
  return {
    queue: [], progress: {}, done: [], doneDay: {},
    laborPersonYearsPerYear: 0, speedPerYear: 0,
    effects: neutralEffects(), bonuses: neutralBonuses(), flags: neutralFlags(),
    preResearched: [], levels: {},
  };
}

// ============================================================================
// 纯查询（别的模块只用这三个读科技）
// ============================================================================

/** 效果键的当前倍数（默认 1；旧的第 6 版存档缺 G8 新加的键时也按 1，见文件头）。 */
export function techEffect(s: GameState, key: TechEffectKey): number {
  return s.tech.effects[key] ?? 1;
}

/** 加成键的当前加量（默认 0）。 */
export function techBonus(s: GameState, key: TechBonusKey): number {
  return s.tech.bonuses[key];
}

/** 解锁标志（默认 false）。 */
export function techUnlocked(s: GameState, flag: TechFlag): boolean {
  return s.tech.flags[flag];
}

/** id → 节点定义（首次用到时建，TECH_NODES 是常量表；重复 id 取第一个，与 find 相同）。每天查很多次，不再线性扫表（G7）。 */
let nodeIndex: Map<string, TechNodeDef> | null = null;

/** 节点定义（不存在返回 undefined）。 */
export function techNode(id: string): TechNodeDef | undefined {
  if (nodeIndex === null) {
    nodeIndex = new Map();
    for (const n of TECH_NODES) if (!nodeIndex.has(n.id)) nodeIndex.set(n.id, n);
  }
  return nodeIndex.get(id);
}

/**
 * 研发人力（人年/年）由研究支出（美元/年）折算：钱 ÷ (START 人均成本 × 科技的单价倍数 researcherCost)。给了状态才乘单价倍数
 * （研究员智能体群节点让它变小）；不给时按 START 的人均成本（起点归一、只看钱的估算）。倍数为 1 时与 M3 逐位相同。
 */
export function researchLaborFromSpend(usdPerYear: number, s?: GameState): number {
  const cost = START.engineering.researcherCostPerYear.value * (s === undefined ? 1 : techEffect(s, 'researcherCost'));
  return usdPerYear / cost;
}

/** 节点做完的级数：可重复节点读 levels；其余节点做完（含已预研）为 1，没做完为 0。 */
export function techLevel(s: GameState, n: TechNodeDef): number {
  const t = s.tech;
  const lv = n.repeatable ? t.levels[n.id] : undefined;
  if (lv !== undefined) return lv;
  return t.done.includes(n.id) || t.preResearched.includes(n.id) ? 1 : 0;
}

/**
 * 第一级（不可重复的节点就是它本身）的工作量，人年（G8）：普通节点 = workPersonYears × TECH_PHASE_WORK_MULT[所属阶段]；
 * 带 approach 的可重复节点 = workPersonYears × TECH_REPEAT_BASE_MULT_BY_PHASE[解锁阶段]；发射降本迭代（M4）= workPersonYears。
 */
export function techNodeBaseWork(n: TechNodeDef): number {
  if (!n.repeatable) return n.workPersonYears * (TECH_PHASE_WORK_MULT[n.phase] ?? 1);
  return n.approach === undefined ? n.workPersonYears : n.workPersonYears * (TECH_REPEAT_BASE_MULT_BY_PHASE[n.phase] ?? 1);
}

/** 下一级（不可重复的节点就是它本身）的工作量，人年：第一级见 techNodeBaseWork，可重复节点每做完一级乘 TECH_REPEAT_WORK_GROWTH。 */
export function techNodeWork(s: GameState, n: TechNodeDef): number {
  let w = techNodeBaseWork(n);
  if (!n.repeatable) return w;
  for (let k = techLevel(s, n); k > 0; k--) w *= TECH_REPEAT_WORK_GROWTH;
  return w;
}

/**
 * （G8）可重复节点做完 level 级时，它自己给效果键乘的那一项（纯函数；设计 4.2 的两种写法）。others = 这个键上其他已生效节点的连乘，
 * limitMul = 物理极限折成的总倍数。剩余差距的比例 keep = (1 − f)^level：
 *   'linear'：总倍数 = 极限 + (其余 − 极限) × keep；'log'：总倍数 = 其余 × (极限 / 其余)^(1 − keep)。返回 总倍数 / 其余。
 * level = 0、没有 approach、其余已经到了或越过极限（越大越好的键 limitMul ≤ others，越小越好的 ≥ others）时返回 1——这一项永远不比 1 差，
 * 新的普通节点让“其余”越过极限时总倍数也不会倒退。随 level 单调地向极限逼近，level → ∞ 时总倍数 → 极限，不越过。
 */
export function repeatEffectMul(n: TechNodeDef, level: number, others: number, limitMul: number): number {
  const a = n.approach;
  if (a === undefined || !(level > 0) || !(others > 0) || !(limitMul > 0)) return 1;
  if (a.better === 'lower' ? !(limitMul < others) : !(limitMul > others)) return 1;
  const keep = Math.pow(1 - a.gapClose, level);
  const total = a.mode === 'linear' ? limitMul + (others - limitMul) * keep : others * Math.pow(limitMul / others, 1 - keep);
  return total / others;
}

/** （G8）可重复节点做完 level 级时，离极限的差距已经走完的比例 1 − (1 − f)^level（按节点自己的写法：线性或量级）。没有 approach 为 0。 */
export function repeatGapClosedShare(n: TechNodeDef, level: number): number {
  if (n.approach === undefined || !(level > 0)) return 0;
  return 1 - Math.pow(1 - n.approach.gapClose, level);
}

/**
 * （G8）极限随状态变的可重复节点那一项：limitMul 由读点给（当天的极限 ÷ 当天不含这一项的基准）。节点没生效（不在 done）或 0 级时为 1。
 * 只读 s.tech（等级、done、缓存里这个键的“其余”）；不分配。
 */
function dynamicRepeatMul(s: GameState, id: string, limitMul: number): number {
  const lv = s.tech.levels[id];
  if (lv === undefined || !(lv > 0) || !s.tech.done.includes(id)) return 1;
  const n = techNode(id);
  if (n === undefined || n.approach === undefined) return 1;
  return repeatEffectMul(n, lv, techEffect(s, n.approach.key), limitMul);
}

/**
 * （G8）芯片能效迭代给每瓦算力乘的那一项（chips.stepChips 每天乘）：上限 = START 的 CMOS 上限 CMOS_FLOPS_PER_J_MAX，折成倍数要除以
 * 当天公开的世界能效读数 worldFlopsPerJ（= chips.worldChipFlopsPerJ = signals.fpwPublic，季度读数的累计最大值；建造页的每瓦算力
 * 就是它乘科技倍数）。M5 P5 W-22 之前是逐日的 H100 × 10^eff。不读世界线的 effMax 先验：
 * 世界的能效越过 CMOS 上限以后这一项为 1。
 */
export function chipEfficiencyRepeatMul(s: GameState, worldFlopsPerJ: number): number {
  return worldFlopsPerJ > 0 ? dynamicRepeatMul(s, 'chipEfficiencyIteration', CMOS_FLOPS_PER_J_MAX / worldFlopsPerJ) : 1;
}

/** （G8）Optimus 降本迭代给单位成本乘的那一项（optimus.stepOptimus 每天乘）：下限 = START 的材料与制造下限 ÷ 当天的 Wright 成本 wrightUsd。 */
export function optimusCostRepeatMul(s: GameState, wrightUsd: number): number {
  return wrightUsd > 0 ? dynamicRepeatMul(s, 'optimusCostIteration', START.engineering.optimusMaterialFloorUsd.value / wrightUsd) : 1;
}

/**
 * （G8）效果键 key 上“其余”的连乘：已生效（done）的节点里除带 approach 的可重复节点以外的效果，与 techCacheFor 第一遍同序连乘
 * （所以与缓存第一遍的这个键逐位相同）。研究页拿它算可重复节点的现值和下一级；不在热路径上。
 */
export function techEffectOthers(s: GameState, key: TechEffectKey): number {
  let m = 1;
  for (const id of s.tech.done) {
    const n = techNode(id);
    if (n === undefined || n.approach !== undefined) continue;
    const times = n.repeatable ? (s.tech.levels[id] ?? 1) : 1;
    for (const e of n.effects) if (e.key === key && e.mul !== undefined) for (let k = 0; k < times; k++) m *= e.mul;
  }
  return m;
}

/** 可重复节点还能不能再做一级（没有上限或没到上限）。 */
function belowMaxLevel(s: GameState, n: TechNodeDef): boolean {
  return n.maxLevel === undefined || techLevel(s, n) < n.maxLevel;
}

/**
 * 立项前要先完成的节点：模板被某个节点的 unlocksProject 列出、那个节点还没生效（不在 done；预研完成而所属阶段没到的不算）。
 * 不需要节点时为 null。projects.handleProjectAction 的 startProject 校验它；界面可以拿它写锁定原因。
 */
export function techProjectLock(s: GameState, template: ProjectTemplateId): TechNodeDef | null {
  for (const n of TECH_NODES) if (n.unlocksProject?.includes(template) && !s.tech.done.includes(n.id)) return n;
  return null;
}

// ============================================================================
// 改写（只在本文件里用）
// ============================================================================

/**
 * 由已完成（已生效）的节点算出效果、加成、标志的缓存（纯函数；recomputeTechEffects 和存档迁移共用一份）。done 里按顺序连乘 / 累加；
 * 可重复节点的效果按做完的级数（levels，缺省 1）乘几次。G8：带 approach、极限是静态倍数的可重复节点在第二遍乘上 repeatEffectMul
 * （“其余”= 第一遍算完的这个键）；极限随状态变的不进缓存（读点每天乘）。没有这样的节点完成时缓存与 G8 之前逐位相同。
 */
export function techCacheFor(
  done: readonly string[], levels: Readonly<Record<string, number>>,
): { effects: Record<TechEffectKey, number>; bonuses: Record<TechBonusKey, number>; flags: Record<TechFlag, boolean> } {
  const eff = neutralEffects(), bon = neutralBonuses(), fl = neutralFlags();
  for (const id of done) {
    const n = techNode(id);
    if (!n) continue;
    const times = n.repeatable ? (levels[id] ?? 1) : 1;
    for (const e of n.effects) {
      for (let k = 0; k < times; k++) {
        if (e.mul !== undefined && (TECH_EFFECT_KEYS as readonly string[]).includes(e.key)) eff[e.key as TechEffectKey] *= e.mul;
        if (e.add !== undefined && (TECH_BONUS_KEYS as readonly string[]).includes(e.key)) bon[e.key as TechBonusKey] += e.add;
      }
    }
    for (const f of n.unlocks) fl[f] = true;
  }
  for (const id of done) {
    const n = techNode(id);
    const a = n?.approach;
    if (n === undefined || a === undefined || a.limitMul === null) continue;
    eff[a.key] *= repeatEffectMul(n, levels[id] ?? 1, eff[a.key], a.limitMul);
  }
  return { effects: eff, bonuses: bon, flags: fl };
}

/** 按已完成的节点重算效果、加成、标志的缓存。节点完成、预研生效时调用。只算 done 里的节点（已预研的不算）。 */
export function recomputeTechEffects(s: GameState): void {
  const t = s.tech;
  const c = techCacheFor(t.done, t.levels);
  t.effects = c.effects; t.bonuses = c.bonuses; t.flags = c.flags;
}

/**
 * 进入新阶段时：所属阶段已到的预研节点按完成顺序并进 done，重算一次缓存，记一条日志。没有这样的节点时什么都不做。
 * phases.stepPhases 在阶段切换的那一刻调用；stepTech 开头再兜一次（测试直接改阶段时也成立）。
 */
export function activatePreResearch(s: GameState): void {
  const t = s.tech;
  if (t.preResearched.length === 0) return;
  // 每天都会调：先不分配地查有没有到阶段的节点，没有就直接返回（G7：原来每天新分配两个数组）
  let any = false;
  for (const id of t.preResearched) {
    const n = techNode(id);
    if (n !== undefined && n.phase <= s.phase.current) { any = true; break; }
  }
  if (!any) return;
  const ready: TechNodeDef[] = [];
  const rest: string[] = [];
  for (const id of t.preResearched) {
    const n = techNode(id);
    if (n !== undefined && n.phase <= s.phase.current) ready.push(n); else rest.push(id);
  }
  if (ready.length === 0) return;
  t.preResearched = rest;
  for (const n of ready) t.done.push(n.id);
  recomputeTechEffects(s);
  logEvent(s, 'tech', `${phaseName(s.phase.current)}：预研的节点生效——${ready.map((n) => `「${n.label}」`).join('、')}`, 'good');
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 起点研发人力，人年/年（起点研究支出 ÷ 人均成本）。研究速度按它归一：起点、没有 AI 放大时速度 ≈ 起点研发人力。 */
function startLabor(): number {
  return GROK_RESEARCH_USD_PER_YEAR_START / START.engineering.researcherCostPerYear.value;
}

/**
 * 研究速度，有效人年/年 = L0 × (L/L0)^α_L × X^α_X × m × 监管减速倍数。L 是研发人力，L0 起点研发人力，X = 平滑训练算力 ÷
 * 起点训练算力（实验算力），m = research.effectiveResearchMultiplier(s)（与 Grok 自己的研究同一个数：研发自动化之前就是 Grok
 * 的放大倍数；之后超出的那部分按“自动研究”的委托与限速取用）。
 * v1.3：(L/L0)^α_L × X^α_X 换成世界层同一个 CES 合成 world.researchCesIndexLn（两个投入都以起点为 1，替代弹性取公开参数的 σ_R），
 * 即 L0 × e^{CES(ln(L/L0), ln X)} × m × 监管减速倍数；σ_R = 1 时仍按原式算，与 v1.2 逐位相同。
 */
export function techResearchSpeed(s: GameState, laborPerYear: number): number {
  if (!(laborPerYear > 0)) return 0;
  const g = s.grok, p = publicResearchParams();   // α_L、α_X、σ_R 取公开值（R-33）
  const L0 = startLabor();
  const x = g.Cp0Flops > 0 && g.trainFlopsSmooth > 0 ? g.trainFlopsSmooth / g.Cp0Flops : 1;
  const rho = researchCesRho(p);
  if (rho === 0) return L0 * Math.pow(laborPerYear / L0, p.aL) * Math.pow(x, p.aX) * effectiveResearchMultiplier(s) * regulatorySlowdownFactor(s);   // v1.2 原式
  return L0 * Math.exp(researchCesIndexLn(p, rho, Math.log(laborPerYear / L0), Math.log(x))) * effectiveResearchMultiplier(s) * regulatorySlowdownFactor(s);
}

/**
 * 节点现在能不能研究（前置都完成、没锁定、研究承载、阶段够、没做完）——当前阶段的规则（M3 起的语义，默认策略读它）。
 * 研究量实际落在哪个节点上由 techPreResearchable 定（含预研和可重复节点的下一级）。
 */
export function techResearchable(s: GameState, n: TechNodeDef): boolean {
  if (n.locked || n.carrier.kind !== 'research' || n.phase > s.phase.current) return false;
  if (s.tech.done.includes(n.id)) return false;
  return n.prereqs.every((p) => s.tech.done.includes(p));
}

/**
 * 节点现在能不能投研究量（stepTech 与研究行动用；调度方 R-8 的 C + D）：
 * - 所属阶段不高于“当前阶段 + 1”（下一阶段的节点可以预研），没锁定、研究承载、没做完也没预研完；
 * - 前置都已完成或已预研；
 * - 已完成的可重复节点：所属阶段已到、没到等级上限时可以接着做下一级（预研只做第一级）。
 * 没有预研、没有可重复节点时与 techResearchable 对当前阶段节点的判断相同。
 */
export function techPreResearchable(s: GameState, n: TechNodeDef): boolean {
  if (n.locked || n.carrier.kind !== 'research' || n.phase > s.phase.current + 1) return false;
  const t = s.tech;
  if (t.preResearched.includes(n.id)) return false;
  if (t.done.includes(n.id)) return n.repeatable === true && n.phase <= s.phase.current && belowMaxLevel(s, n);
  return n.prereqs.every((p) => t.done.includes(p) || t.preResearched.includes(p));
}

function completeNode(s: GameState, n: TechNodeDef, silent: boolean): void {
  const t = s.tech;
  const early = n.phase > s.phase.current;            // 预研：到所属阶段才生效
  const first = !t.done.includes(n.id);              // 可重复节点做下一级时已经在 done 里
  if (n.repeatable) t.levels[n.id] = (t.levels[n.id] ?? 0) + 1;
  if (first) {
    if (early) t.preResearched.push(n.id); else t.done.push(n.id);
    t.doneDay[n.id] = s.day;
  }
  delete t.progress[n.id];
  const q = t.queue.indexOf(n.id);
  // 可重复节点没到上限、所属阶段已到时留在队列里接着做下一级
  if (q >= 0 && !(n.repeatable && !early && belowMaxLevel(s, n))) t.queue.splice(q, 1);
  if (!early) recomputeTechEffects(s);
  if (silent) return;
  const name = `${TECH_BRANCH_LABELS[n.branch]}「${n.label}」`;
  if (early) logEvent(s, 'tech', `预研完成：${name}，到${phaseName(n.phase)}生效`, 'good');
  else if (n.repeatable) logEvent(s, 'tech', `科技完成：${name}第 ${techLevel(s, n)} 级`, 'good');
  else logEvent(s, 'tech', `科技完成：${name}`, 'good');
}

/**
 * 没有等级上限的可重复节点（G8）一天之内最多算几级（护栏，不是游戏性常数）：每级工作量翻倍，一天的研究量是第一级的 2^64 倍才会碰到它。
 */
const UNBOUNDED_LEVELS_PER_DAY = 64;
/** 一天之内最多完成几次（节点或可重复节点的一级）：队列长度 + 1，再加可重复节点的级数（防死循环的护栏，不是游戏性常数）。 */
const MAX_COMPLETIONS_PER_DAY = TECH_QUEUE_MAX + 1
  + TECH_NODES.reduce((a, n) => a + (n.repeatable ? n.maxLevel ?? UNBOUNDED_LEVELS_PER_DAY : 0), 0);

/** 每日科技树（tick 顺序 9b）。 */
export function stepTech(s: GameState): void {
  const t = s.tech;
  if (t.preResearched.length > 0) activatePreResearch(s);
  // 由项目承载的节点：项目完工即完成，静默登记（项目完工和解锁效果在项目模块里已经各记了一条日志，这里不再重复）
  for (const n of TECH_NODES) {
    if (n.carrier.kind !== 'project' || t.done.includes(n.id)) continue;
    if (!n.prereqs.every((p) => t.done.includes(p))) continue;
    if (hasCompleted(s, n.carrier.template)) completeNode(s, n, true);
  }

  t.laborPersonYearsPerYear = researchLaborFromSpend(s.grok.researchFundedPerYear, s);
  t.speedPerYear = techResearchSpeed(s, t.laborPersonYearsPerYear);

  // 把今天的研究量分给队列里第一个能投研究量的节点（含预研、可重复节点的下一级）；做完有余量就接着给下一个
  let budget = t.speedPerYear / DAYS_PER_YEAR;
  if (!(budget > 0)) return;
  for (let guard = 0; guard < MAX_COMPLETIONS_PER_DAY && budget > 0; guard++) {
    let target: TechNodeDef | undefined;
    for (const id of t.queue) {
      const n = techNode(id);
      if (n && techPreResearchable(s, n)) { target = n; break; }
    }
    if (!target) return;
    const have = t.progress[target.id] ?? 0;
    const need = techNodeWork(s, target) - have;
    if (budget >= need) { budget -= need; completeNode(s, target, false); }
    else { t.progress[target.id] = have + budget; return; }
  }
}

/**
 * setResearchQueue：业务校验后替换队列。可以排下一阶段的节点（预研）和没到上限的可重复节点；再往后阶段的节点、
 * 已完成或已预研完的节点不能排。前置没完成的节点可以排（排在前置后面，等前置做完）。
 */
export function handleTechAction(s: GameState, a: TechAction): ActionResult {
  const t = s.tech;
  const seen = new Set<string>();
  for (const id of a.queue) {
    const n = techNode(id);
    if (!n) return { ok: false, code: 'notFound', message: `没有这个研究节点：${id}` };
    if (n.locked) return { ok: false, code: 'blocked', message: `“${n.label}”还没有解锁` };
    if (n.carrier.kind !== 'research') return { ok: false, code: 'blocked', message: `“${n.label}”由项目承载，不用排进研究队列` };
    if (n.phase > s.phase.current + 1) return { ok: false, code: 'blocked', message: `“${n.label}”要到${phaseName(n.phase)}才能研究（最多预研下一个阶段）` };
    if (t.preResearched.includes(id)) return { ok: false, code: 'blocked', message: `“${n.label}”已经预研完成，到${phaseName(n.phase)}生效` };
    if (t.done.includes(id)) {
      if (!n.repeatable) return { ok: false, code: 'blocked', message: `“${n.label}”已经完成` };
      if (!belowMaxLevel(s, n)) return { ok: false, code: 'blocked', message: `“${n.label}”已经做到最高的第 ${techLevel(s, n)} 级` };
    }
    if (seen.has(id)) return { ok: false, code: 'invalid', message: `“${n.label}”重复了` };
    seen.add(id);
  }
  t.queue = a.queue.slice();
  return { ok: true };
}
