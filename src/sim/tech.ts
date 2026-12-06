// tech.ts — 科技树：研发人力、研究速度、节点进度、效果键与解锁标志（PLAN「科技树与研究」）。M3 实现包 C。
//
// 【所有权】切片 state.tech。只有本文件改写它。节点定义在 data/tech.ts（TECH_NODES）。
// 读：grok.researchFundedPerYear（研究线实际花到的钱）、grok.G 与 grok.trainFlopsSmooth / Cp0Flops（实验算力）、
//     research.playerResearchMultiplier（Grok 对研究人力的放大倍数）、world.params（α_L、α_X）、projects.list（由项目承载的节点）、
//     oversight（自动研究的限速与委托，见下）、events.regulatorySlowdownFactor（监管减速）。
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
// - 研究速度 speedPerYear（有效人年/年）= 研发人力^α_L × 实验算力项^α_X × Grok 的放大倍数（PLAN；α_L、α_X 取这条世界线的参数，
//   放大倍数用 research.playerResearchMultiplier(s, grok.G)，与 Grok 自己的研究同一条式子）。实验算力项和归一化（让起点的
//   速度 ≈ 起点研发人力）由实现包 C 定，常数放 balance.ts 的「M3-C」小节。监管减速期间乘 events.regulatorySlowdownFactor(s)；
//   给自动研究限速时（oversight.researchThrottle(s) < 1）放大倍数按限速封顶。
// - 每天按队列 queue 把研究速度 × dt 分给第一个“可研究”的节点（前置都已完成、没锁定、carrier 是 research、所属阶段 ≤ 当前阶段）；
//   做完的节点写 done / doneDay，调 recomputeTechEffects，记日志（logEvent(s, 'tech', …)）。队列空时研究速度不落到任何节点上。
// - 由项目承载的节点：对应模板的项目完工时（projects.list 里 status = 'done'）视为完成，同样重算效果。开局之前已经完成的项目
//   （如果有）在第一次步进时静默登记。
// - 委托了“自动研究”业务域时，队列由调度员（dispatcher.ts → policy 的 autoResearch 域函数）用 setResearchQueue 代管。
//
// 【行动】setResearchQueue（actions.ts 形状校验；本文件 handleTechAction 做业务校验：节点存在、没锁定、没完成、不重复、不超过 TECH_QUEUE_MAX）。
// 【不许碰】别的切片；花钱（研究支出归 research.ts）；data/tech.ts 的类型（可以加节点，改类型要先和调度方商量）。

import { DAYS_PER_YEAR, GROK_RESEARCH_USD_PER_YEAR_START, TECH_QUEUE_MAX } from '../data/balance';
import { START } from '../data/start2027';
import {
  TECH_BONUS_KEYS, TECH_BRANCH_LABELS, TECH_EFFECT_KEYS, TECH_FLAGS, TECH_NODES,
  type TechBonusKey, type TechEffectKey, type TechFlag, type TechNodeDef,
} from '../data/tech';
import type { ActionResult, TechAction } from './actions';
import { logEvent, regulatorySlowdownFactor } from './events';
import { researchThrottle } from './oversight';
import { hasCompleted } from './projects';
import { playerResearchMultiplier } from './research';
import type { GameState, InitContext } from './state';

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
  };
}

// ============================================================================
// 纯查询（别的模块只用这三个读科技）
// ============================================================================

/** 效果键的当前倍数（默认 1）。 */
export function techEffect(s: GameState, key: TechEffectKey): number {
  return s.tech.effects[key];
}

/** 加成键的当前加量（默认 0）。 */
export function techBonus(s: GameState, key: TechBonusKey): number {
  return s.tech.bonuses[key];
}

/** 解锁标志（默认 false）。 */
export function techUnlocked(s: GameState, flag: TechFlag): boolean {
  return s.tech.flags[flag];
}

/** 节点定义（不存在返回 undefined）。 */
export function techNode(id: string): TechNodeDef | undefined {
  return TECH_NODES.find((n) => n.id === id);
}

/** 研发人力（人年/年）由研究支出（美元/年）折算。 */
export function researchLaborFromSpend(usdPerYear: number): number {
  return usdPerYear / START.engineering.researcherCostPerYear.value;
}

// ============================================================================
// 改写（只在本文件里用）
// ============================================================================

/** 按已完成的节点重算效果、加成、标志的缓存。节点完成时调用（地基里没有节点会完成）。 */
export function recomputeTechEffects(s: GameState): void {
  const t = s.tech;
  const eff = neutralEffects(), bon = neutralBonuses(), fl = neutralFlags();
  for (const id of t.done) {
    const n = techNode(id);
    if (!n) continue;
    for (const e of n.effects) {
      if (e.mul !== undefined && (TECH_EFFECT_KEYS as readonly string[]).includes(e.key)) eff[e.key as TechEffectKey] *= e.mul;
      if (e.add !== undefined && (TECH_BONUS_KEYS as readonly string[]).includes(e.key)) bon[e.key as TechBonusKey] += e.add;
    }
    for (const f of n.unlocks) fl[f] = true;
  }
  t.effects = eff; t.bonuses = bon; t.flags = fl;
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 起点研发人力，人年/年（起点研究支出 ÷ 人均成本）。研究速度按它归一：起点、没有 AI 放大时速度 ≈ 起点研发人力。 */
function startLabor(): number {
  return GROK_RESEARCH_USD_PER_YEAR_START / START.engineering.researcherCostPerYear.value;
}

/**
 * 研究速度，有效人年/年 = L0 × (L/L0)^α_L × X^α_X × m。L 是研发人力，L0 起点研发人力，X = 平滑训练算力 ÷ 起点训练算力
 * （实验算力），m 是 Grok 对研究的放大倍数（与 research.ts 同一条式子，按玩家自己的 G 取值）。
 * 自动研究限速（oversight.researchThrottle < 1）时放大部分按比例封顶：m' = 1 + (m − 1) × 限速。
 */
export function techResearchSpeed(s: GameState, laborPerYear: number): number {
  if (!(laborPerYear > 0)) return 0;
  const g = s.grok, p = s.world.params;
  const L0 = startLabor();
  const x = g.Cp0Flops > 0 && g.trainFlopsSmooth > 0 ? g.trainFlopsSmooth / g.Cp0Flops : 1;
  let m = playerResearchMultiplier(s, g.G);
  const th = researchThrottle(s);
  if (th < 1) m = 1 + (m - 1) * th;
  return L0 * Math.pow(laborPerYear / L0, p.aL) * Math.pow(x, p.aX) * m * regulatorySlowdownFactor(s);
}

/** 节点现在能不能研究（前置都完成、没锁定、研究承载、阶段够、没做完）。 */
export function techResearchable(s: GameState, n: TechNodeDef): boolean {
  if (n.locked || n.carrier.kind !== 'research' || n.phase > s.phase.current) return false;
  if (s.tech.done.includes(n.id)) return false;
  return n.prereqs.every((p) => s.tech.done.includes(p));
}

function completeNode(s: GameState, n: TechNodeDef, silent: boolean): void {
  const t = s.tech;
  t.done.push(n.id);
  t.doneDay[n.id] = s.day;
  delete t.progress[n.id];
  const q = t.queue.indexOf(n.id);
  if (q >= 0) t.queue.splice(q, 1);
  recomputeTechEffects(s);
  if (!silent) logEvent(s, 'tech', `科技完成：${TECH_BRANCH_LABELS[n.branch]}“${n.label}”`, 'good');
}

/** 每日科技树（tick 顺序 9b）。 */
export function stepTech(s: GameState): void {
  const t = s.tech;
  // 由项目承载的节点：项目完工即完成（开局第一天已完成的静默登记）
  for (const n of TECH_NODES) {
    if (n.carrier.kind !== 'project' || t.done.includes(n.id)) continue;
    if (!n.prereqs.every((p) => t.done.includes(p))) continue;
    if (hasCompleted(s, n.carrier.template)) completeNode(s, n, s.day <= 0);
  }

  t.laborPersonYearsPerYear = researchLaborFromSpend(s.grok.researchFundedPerYear);
  t.speedPerYear = techResearchSpeed(s, t.laborPersonYearsPerYear);

  // 把今天的研究量分给队列里第一个可研究的节点；做完有余量就接着给下一个
  let budget = t.speedPerYear / DAYS_PER_YEAR;
  if (!(budget > 0)) return;
  for (let guard = 0; guard < TECH_QUEUE_MAX + 1 && budget > 0; guard++) {
    let target: TechNodeDef | undefined;
    for (const id of t.queue) {
      const n = techNode(id);
      if (n && techResearchable(s, n)) { target = n; break; }
    }
    if (!target) return;
    const have = t.progress[target.id] ?? 0;
    const need = target.workPersonYears - have;
    if (budget >= need) { budget -= need; completeNode(s, target, false); }
    else { t.progress[target.id] = have + budget; return; }
  }
}

/** setResearchQueue：业务校验后替换队列。 */
export function handleTechAction(s: GameState, a: TechAction): ActionResult {
  const seen = new Set<string>();
  for (const id of a.queue) {
    const n = techNode(id);
    if (!n) return { ok: false, code: 'notFound', message: `没有这个研究节点：${id}` };
    if (n.locked) return { ok: false, code: 'blocked', message: `“${n.label}”还没有解锁` };
    if (n.carrier.kind !== 'research') return { ok: false, code: 'blocked', message: `“${n.label}”由项目承载，不用排进研究队列` };
    if (s.tech.done.includes(id)) return { ok: false, code: 'blocked', message: `“${n.label}”已经完成` };
    if (seen.has(id)) return { ok: false, code: 'invalid', message: `“${n.label}”重复了` };
    seen.add(id);
  }
  s.tech.queue = a.queue.slice();
  return { ok: true };
}
