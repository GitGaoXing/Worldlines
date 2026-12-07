// actions.ts — 玩家（和默认策略、测试）影响模拟的唯一入口：可序列化的 Action，加上校验与分派。
//
// 规则：
// - UI、默认策略（自动玩家、离线推进、推演）和测试产生同一种 Action。Action 是纯 JSON。
// - applyAction(state, action) 原地改状态，返回 ActionResult。失败时状态不变，message 是给玩家看的中文。
// - 把成功应用的 Action 连同当时的 state.day 记下来（ActionLogEntry），从同一个初始状态重放就能逐位复现（tick.replay）。
// - 校验分两层：这里做形状校验（类型、有限数、范围、份额之和）；各模块的 handleX 做业务校验（钱够不够、id 存不存在）。
// - 决策回答（answerDecision）在这里校验“是不是当前待决的那个、选项存不存在”，再按 kind 分派给所属模块处理，
//   处理成功后关闭决策（events.closePending）。
//
// 新增行动：在对应模块的联合类型里加一个成员，在 validateShape 里加形状校验，在所属模块的 handleX 里实现。
// 调度员（dispatcher.ts，每日步进的第 0 步）也调 applyAction，但它发出的行动不进回放日志：重放时第 0 步会再算出同样的行动。

import type { CapitalAllocation } from './economy';
import { CAPEX_LINES, handleEconomyAction, resolveEconomyDecision } from './economy';
import { handleCompanyAction, resolveCompanyDecision } from './companies';
import { handleProjectAction, resolveProjectDecision } from './projects';
import { handleLaunchAction, resolveLaunchDecision } from './launch';
import { handleChipsAction, resolveChipsDecision } from './chips';
import { SAT_SIZE_CLASSES, SHELL_IDS, handleOrbitalAction, resolveOrbitalDecision, type SatSizeClass, type ShellId } from './orbital';
import { handleComputeAction, resolveComputeDecision } from './compute';
import { handleResearchAction, resolveResearchDecision } from './research';
import { handleTechAction } from './tech';
import { DELEGATION_DOMAINS, MAX_AUTONOMY, handleOversightAction, resolveOversightDecision, type Autonomy, type DelegationDomain } from './oversight';
import { handleOptimusAction, resolveOptimusDecision, setOptimusTarget } from './optimus';
import { resolveForecastAnswer, resolveSignalsDecision } from './signals';
import { resolveEventDecision } from './events';
import { closePending, type Decision, type DecisionKind } from './events';
import { BELT_ROUTES, handleBeltAction, resolveBeltDecision, type BeltRoute } from './belt';
import { handleSwarmAction, resolveSwarmDecision, type StormPolicy, type SwarmSeedFrom } from './swarm';
import { handleBrainAction, resolveBrainDecision } from './brain';
import { handleMetaAction, resolveMetaDecision, spectatorBlocks } from './meta';
import { FLEET_IDS, MAX_VERIFY, type FleetId, type VerifyLevel } from './replication';
import { resolveAlignmentBrinkDecision } from './oversight';
import { ENTITY_IDS, type EntityId, type PublicEntityId } from './ids';
import { BRAIN_LAYERS_MAX, PROJECT_TEMPLATES, TECH_QUEUE_MAX, type FundingLevel, type ProjectTemplateId } from '../data/balance';
import type { GameState } from './state';

// ============================================================================
// Action 联合类型（按所属模块分组）
// ============================================================================

export type DecisionAction = { type: 'answerDecision'; decisionId: string; optionId: string };

export type EconomyAction =
  | { type: 'setCapitalAllocation'; allocation: CapitalAllocation }
  | { type: 'raiseEquity'; entity: EntityId; usd: number }
  | { type: 'issueDebt'; entity: PublicEntityId; usd: number }
  | { type: 'repayDebt'; entity: EntityId; usd: number }
  | { type: 'relatedPartyTransfer'; from: EntityId; to: EntityId; usd: number; kind: 'loan' | 'supply' | 'transfer' };

export type ProjectAction =
  | { type: 'startProject'; template: ProjectTemplateId; size: number; powerSource: 'grid' | 'self' | null }
  | { type: 'setProjectFunding'; projectId: string; level: FundingLevel }
  | { type: 'cancelProject'; projectId: string }
  | { type: 'commitProject'; projectId: string; dueDay: number };

export type LaunchAction = { type: 'setLaunchPlan'; starshipFlightsPerYear: number; manifest: { orbitalCompute: number; starlink: number; /** M4-E：地月货运份额；不传 = 保持原值 */ lunarCargo?: number } };

export type OrbitalAction =
  | { type: 'setSatelliteDesign'; panelShare: number; radiatorShare: number; computeShare: number }
  | { type: 'setSatelliteProduction'; perYear: number }
  // M4-A：之后造的卫星用哪个壳层、哪个规格档（阶段二起）；主动离轨一个在轨批次。
  | { type: 'setSatelliteShell'; shell: ShellId }
  | { type: 'setSatelliteSizeClass'; sizeClass: SatSizeClass }
  | { type: 'deorbitCohort'; cohortId: string }
  // M4-L：太阳能发电卫星（SPS）的年建造量，W（发电）/ 年；默认 0 = 不造；阶段三起才能设（sps.setSpsBuildRate）。
  | { type: 'setSpsBuildRate'; wPerYear: number };

export type ChipsAction = { type: 'setChipOrders'; wattsPerYear: number; split: { ground: number; orbital: number } };

export type ComputeAction = { type: 'setComputeAllocation'; lease: number; serve: number; train: number };

export type CompanyAction = { type: 'setUnitTarget'; target: 'starlink' | 'cybercab' | 'optimus'; value: number };

// ---- M3 新增 ----

/** 年终预测题的回答：填一个 0–1 的概率（关闭当前待决的 'forecastQuestion' 决策；不作答走 answerDecision 的 'skip' 选项）。归 signals.ts。 */
export type ForecastAction = { type: 'answerForecast'; decisionId: string; probability: number };

/** 研究线的年支出目标（美元/年；Grok 的软件研究和科技树共用这笔钱折算的研发人力）。归 research.ts。 */
export type ResearchAction = { type: 'setResearchSpend'; usdPerYear: number };

/** 研究队列（节点 id，先做前面的；最多 TECH_QUEUE_MAX 个）。归 tech.ts。 */
export type TechAction = { type: 'setResearchQueue'; queue: string[] };

/** 监督与调度员。归 oversight.ts。 */
export type OversightAction =
  | { type: 'setDelegation'; domain: DelegationDomain; autonomy: Autonomy }
  | { type: 'setOversightBudget'; governanceUsdPerYear: number; safetyUsdPerYear: number }
  | { type: 'setResearchThrottle'; throttle: number }
  // M4 地基新增，M4 实现包 C 实现：“岗位交给 Grok”的份额 0–1（调度方 R-9：是设置，不是业务域）。
  | { type: 'setJobsToGrok'; share: number };

// ---- M4 新增 ----

/**
 * Optimus 的部署：存量按份额分到自家工厂、对外（体力市场）、月面、闲置，四项之和为 1。归 optimus.ts（M4 实现包 C）。
 * 月面要 lunar.base.built；运上去的不运回。
 */
export type OptimusAction = { type: 'setOptimusDeployment'; factory: number; external: number; lunar: number; idle: number };

// ---- M5 新增（地基只注册与形状校验；处理函数是桩：返回 unsupported、不改状态，由一波各包实现）----

/**
 * 自复制舰队的设置：share 是复制份额 s，verify 是验证档（0 不验证 / 1 抽检 / 2 全检），都在下一轮开始时锁定。
 * fleet = 'belt' 归 belt.ts（A5），'mercury' 归 swarm.ts（B5）。
 */
export type FleetPlanAction = { type: 'setFleetPlan'; fleet: FleetId; share: number; verify: VerifyLevel };

/** 小行星带（归 belt.ts，A5）：发种子、订地球配套（航线同种子）、舰队设置、产品去向、送电。 */
export type BeltAction =
  | { type: 'launchBeltSeeds'; kg: number; route: BeltRoute }
  | { type: 'orderVitamins'; kg: number; route: BeltRoute }
  | FleetPlanAction
  | { type: 'setBeltSplit'; fab: number; local: number; inner: number; chips: number; mercurySeeds: number }
  | { type: 'setBeamPower'; w: number };

/** 水星与戴森群（归 swarm.ts，B5）：发水星种子、舰队设置、产品去向（layers 阶段六才开）、耀斑来时的处理。 */
export type SwarmAction =
  | { type: 'launchMercurySeeds'; kg: number; from: SwarmSeedFrom }
  | FleetPlanAction
  | { type: 'setSwarmSplit'; collectors: number; compute: number; layers: number }
  | { type: 'setStormPolicy'; policy: StormPolicy };

/** 套娃脑（归 brain.ts，C5）：各层设计温度（第 1 层最热，最多 BRAIN_LAYERS_MAX 层）、把水星舰队回收进计算层，kg。 */
export type BrainAction =
  | { type: 'setLayerPlan'; tempsK: number[] }
  | { type: 'recycleFleet'; kg: number };

/** 这一局（归 meta.ts，D5）：揭晓（结局已定之后随时可以；旁观模式下也允许）。 */
export type MetaAction = { type: 'endRun' };

export type Action =
  | DecisionAction | EconomyAction | ProjectAction | LaunchAction | OrbitalAction | ChipsAction | ComputeAction | CompanyAction
  | ForecastAction | ResearchAction | TechAction | OversightAction | OptimusAction
  | BeltAction | SwarmAction | BrainAction | MetaAction;

export type ActionType = Action['type'];

/** 回放日志的一条：在第 day 天开始、推进这一天之前应用。 */
export interface ActionLogEntry {
  day: number;
  action: Action;
}

export type ActionErrorCode =
  | 'invalid'            // 形状或数值不合法
  | 'notFound'           // id 不存在
  | 'insufficientFunds'  // 钱不够
  | 'blocked'            // 规则不允许（审查期、额度、前置条件）
  | 'noDecision'         // 没有待决决策或 id 不符
  | 'unsupported';       // 还没有实现

export type ActionResult = { ok: true } | { ok: false; code: ActionErrorCode; message: string };

const fail = (code: ActionErrorCode, message: string): ActionResult => ({ ok: false, code, message });

// ============================================================================
// 形状校验
// ============================================================================

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isNonNeg = (x: unknown): x is number => isNum(x) && x >= 0;
const isShare = (x: unknown): x is number => isNum(x) && x >= 0 && x <= 1;
const isId = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length < 64;
const isEntity = (x: unknown): x is EntityId => typeof x === 'string' && (ENTITY_IDS as readonly string[]).includes(x);
const sumsToOne = (...xs: number[]): boolean => Math.abs(xs.reduce((a, b) => a + b, 0) - 1) <= 1e-6;

/** 形状校验：返回 null 表示通过，否则返回错误结果。不读状态。 */
export function validateShape(a: unknown): ActionResult | null {
  if (typeof a !== 'object' || a === null || typeof (a as { type?: unknown }).type !== 'string') return fail('invalid', '无法识别的操作');
  const x = a as Record<string, unknown> & { type: string };
  switch (x.type) {
    case 'answerDecision':
      return isId(x.decisionId) && isId(x.optionId) ? null : fail('invalid', '决策回答缺少 id');
    case 'setCapitalAllocation': {
      const al = x.allocation as Record<string, unknown> | undefined;
      if (!al || typeof al !== 'object') return fail('invalid', '缺少资本分配');
      const vals: number[] = [];
      for (const k of CAPEX_LINES) { if (!isShare(al[k])) return fail('invalid', '每条投资线的份额必须在 0–100% 之间'); vals.push(al[k] as number); }
      if (Object.keys(al).length !== CAPEX_LINES.length) return fail('invalid', '资本分配的投资线不对');
      return sumsToOne(...vals) ? null : fail('invalid', '各投资线的份额之和必须是 100%');
    }
    case 'raiseEquity': case 'repayDebt':
      return isEntity(x.entity) && isNonNeg(x.usd) && (x.usd as number) > 0 ? null : fail('invalid', '金额必须是正数');
    case 'issueDebt':
      return (x.entity === 'tesla' || x.entity === 'spacex') && isNonNeg(x.usd) && (x.usd as number) > 0 ? null : fail('invalid', '只有上市公司能发债，金额必须是正数');
    case 'relatedPartyTransfer':
      if (!isEntity(x.from) || !isEntity(x.to) || x.from === x.to) return fail('invalid', '转出和转入必须是两家不同的公司');
      if (!(x.kind === 'loan' || x.kind === 'supply' || x.kind === 'transfer')) return fail('invalid', '关联交易类型不对');
      return isNonNeg(x.usd) && (x.usd as number) > 0 ? null : fail('invalid', '金额必须是正数');
    case 'startProject':
      if (typeof x.template !== 'string' || !(x.template in PROJECT_TEMPLATES)) return fail('invalid', '没有这种项目');
      if (!isNonNeg(x.size) || (x.size as number) <= 0) return fail('invalid', '项目规模必须是正数');
      return x.powerSource === 'grid' || x.powerSource === 'self' || x.powerSource === null ? null : fail('invalid', '供电方式不对');
    case 'setProjectFunding':
      return isId(x.projectId) && (x.level === 0 || x.level === 1 || x.level === 2 || x.level === 3) ? null : fail('invalid', '资金档位不对');
    case 'cancelProject':
      return isId(x.projectId) ? null : fail('invalid', '缺少项目 id');
    case 'commitProject':
      return isId(x.projectId) && isNonNeg(x.dueDay) && Number.isInteger(x.dueDay) ? null : fail('invalid', '承诺日期不对');
    case 'setLaunchPlan': {
      const m = x.manifest as Record<string, unknown> | undefined;
      if (!isNonNeg(x.starshipFlightsPerYear)) return fail('invalid', '年发射次数不能为负');
      if (!m || !isShare(m.orbitalCompute) || !isShare(m.starlink) || (m.lunarCargo !== undefined && !isShare(m.lunarCargo))) {
        return fail('invalid', '载荷份额必须在 0–100% 之间');
      }
      return null;
    }
    case 'setSatelliteDesign':
      return isShare(x.panelShare) && isShare(x.radiatorShare) && isShare(x.computeShare) ? null : fail('invalid', '份额必须在 0–100% 之间');
    case 'setSatelliteProduction':
      return isNonNeg(x.perYear) ? null : fail('invalid', '年产量不能为负');
    case 'setChipOrders': {
      const sp = x.split as Record<string, unknown> | undefined;
      if (!isNonNeg(x.wattsPerYear)) return fail('invalid', '订单量不能为负');
      return sp && isShare(sp.ground) && isShare(sp.orbital) ? null : fail('invalid', '分配份额必须在 0–100% 之间');
    }
    case 'setComputeAllocation':
      return isShare(x.lease) && isShare(x.serve) && isShare(x.train) ? null : fail('invalid', '份额必须在 0–100% 之间');
    case 'setUnitTarget':
      return (x.target === 'starlink' || x.target === 'cybercab' || x.target === 'optimus') && isNonNeg(x.value) ? null : fail('invalid', '目标不对');
    case 'answerForecast':
      return isId(x.decisionId) && isShare(x.probability) ? null : fail('invalid', '概率必须在 0–100% 之间');
    case 'setResearchSpend':
      return isNonNeg(x.usdPerYear) ? null : fail('invalid', '研究支出不能为负');
    case 'setResearchQueue':
      if (!Array.isArray(x.queue) || !x.queue.every(isId)) return fail('invalid', '研究队列的格式不对');
      return x.queue.length <= TECH_QUEUE_MAX ? null : fail('invalid', `研究队列最多 ${TECH_QUEUE_MAX} 项`);
    case 'setDelegation':
      if (typeof x.domain !== 'string' || !(DELEGATION_DOMAINS as readonly string[]).includes(x.domain)) return fail('invalid', '没有这个业务域');
      return Number.isInteger(x.autonomy) && (x.autonomy as number) >= 0 && (x.autonomy as number) <= MAX_AUTONOMY ? null : fail('invalid', '自主程度不对');
    case 'setOversightBudget':
      return isNonNeg(x.governanceUsdPerYear) && isNonNeg(x.safetyUsdPerYear) ? null : fail('invalid', '预算不能为负');
    case 'setResearchThrottle':
      return isShare(x.throttle) ? null : fail('invalid', '限速必须在 0–100% 之间');
    // ---- M4 ----
    case 'setSatelliteShell':
      return typeof x.shell === 'string' && (SHELL_IDS as readonly string[]).includes(x.shell) ? null : fail('invalid', '没有这个轨道壳层');
    case 'setSatelliteSizeClass':
      return typeof x.sizeClass === 'string' && (SAT_SIZE_CLASSES as readonly string[]).includes(x.sizeClass) ? null : fail('invalid', '没有这种卫星规格');
    case 'deorbitCohort':
      return isId(x.cohortId) ? null : fail('invalid', '缺少批次 id');
    case 'setSpsBuildRate':
      return isNonNeg(x.wPerYear) ? null : fail('invalid', 'SPS 年建造量不能为负');
    case 'setJobsToGrok':
      return isShare(x.share) ? null : fail('invalid', '份额必须在 0–100% 之间');
    case 'setOptimusDeployment':
      if (!isShare(x.factory) || !isShare(x.external) || !isShare(x.lunar) || !isShare(x.idle)) return fail('invalid', '份额必须在 0–100% 之间');
      return sumsToOne(x.factory as number, x.external as number, x.lunar as number, x.idle as number) ? null : fail('invalid', '各处的份额之和必须是 100%');
    // ---- M5 ----
    case 'launchBeltSeeds': case 'orderVitamins':
      if (!(typeof x.route === 'string' && (BELT_ROUTES as readonly string[]).includes(x.route))) return fail('invalid', '没有这条航线');
      return isNonNeg(x.kg) && (x.kg as number) > 0 ? null : fail('invalid', '质量必须是正数');
    case 'setFleetPlan':
      if (!(typeof x.fleet === 'string' && (FLEET_IDS as readonly string[]).includes(x.fleet))) return fail('invalid', '没有这支舰队');
      if (!isShare(x.share)) return fail('invalid', '复制份额必须在 0–100% 之间');
      return Number.isInteger(x.verify) && (x.verify as number) >= 0 && (x.verify as number) <= MAX_VERIFY ? null : fail('invalid', '验证档不对');
    case 'setBeltSplit':
      if (!isShare(x.fab) || !isShare(x.local) || !isShare(x.inner) || !isShare(x.chips) || !isShare(x.mercurySeeds)) return fail('invalid', '份额必须在 0–100% 之间');
      return sumsToOne(x.fab as number, x.local as number, x.inner as number, x.chips as number, x.mercurySeeds as number) ? null : fail('invalid', '各去向的份额之和必须是 100%');
    case 'setBeamPower':
      return isNonNeg(x.w) ? null : fail('invalid', '送电功率不能为负');
    case 'launchMercurySeeds':
      if (!(x.from === 'inner' || x.from === 'belt')) return fail('invalid', '种子只能从内侧或小行星带出发');
      return isNonNeg(x.kg) && (x.kg as number) > 0 ? null : fail('invalid', '质量必须是正数');
    case 'setSwarmSplit':
      if (!isShare(x.collectors) || !isShare(x.compute) || !isShare(x.layers)) return fail('invalid', '份额必须在 0–100% 之间');
      return sumsToOne(x.collectors as number, x.compute as number, x.layers as number) ? null : fail('invalid', '各去向的份额之和必须是 100%');
    case 'setStormPolicy':
      return x.policy === 'stow' || x.policy === 'ride' ? null : fail('invalid', '耀斑的处理方式不对');
    case 'setLayerPlan': {
      const t = x.tempsK;
      if (!Array.isArray(t) || t.length === 0 || t.length > BRAIN_LAYERS_MAX) return fail('invalid', `计算层要 1–${BRAIN_LAYERS_MAX} 层`);
      if (!t.every((k) => isNum(k) && k > 0)) return fail('invalid', '层温必须是正数');
      for (let i = 1; i < t.length; i++) if (!((t[i] as number) < (t[i - 1] as number))) return fail('invalid', '层温要从内到外逐层降低');
      return null;
    }
    case 'recycleFleet':
      return isNonNeg(x.kg) && (x.kg as number) > 0 ? null : fail('invalid', '质量必须是正数');
    case 'endRun':
      return null;
    default:
      return fail('invalid', `未知的操作类型：${x.type}`);
  }
}

// ============================================================================
// 决策分派
// ============================================================================

type DecisionHandler = (s: GameState, d: Decision, optionId: string) => ActionResult;

/** 决策 kind → 所属模块的处理函数。 */
export const DECISION_HANDLERS: Readonly<Record<DecisionKind, DecisionHandler>> = {
  merger: resolveCompanyDecision,
  board: resolveEconomyDecision,
  leaseExpiry: resolveComputeDecision,
  launchAnomaly: resolveLaunchDecision,
  projectMilestone: resolveProjectDecision,
  modelRelease: resolveResearchDecision,
  forecastQuestion: resolveSignalsDecision,
  regulatory: resolveEventDecision,
  worldMilestone: resolveEventDecision,
  alignmentIncident: resolveOversightDecision,
  // M4：壳层碰撞级联、太阳风暴（orbital）、Terafab 良率（chips）；阶段二起才会出现。
  kesslerCascade: resolveOrbitalDecision,
  solarStorm: resolveOrbitalDecision,
  terafabYield: resolveChipsDecision,
  // M4-C：Optimus 召回（阶段二起由 optimus.stepOptimus 开）。
  optimusRecall: resolveOptimusDecision,
  // M5 地基注册（处理函数是桩：接受任何已有选项、不改状态；各包实现）：结局与前沿预警（meta，D5）、地球配套 / 缺陷失控 / 太空条约（belt，A5）、
  // 戴森群碰撞 / 水星抗议（swarm，B5）、计算层规划 / 物质来源（brain，C5）、对齐临界（oversight，D5）。
  ending: resolveMetaDecision,
  frontierWarning: resolveMetaDecision,
  vitaminOrder: resolveBeltDecision,
  defectRunaway: resolveBeltDecision,
  spaceTreaty: resolveBeltDecision,
  swarmCollision: resolveSwarmDecision,
  mercuryOutcry: resolveSwarmDecision,
  layerPlan: resolveBrainDecision,
  matterSource: resolveBrainDecision,
  alignmentBrink: resolveAlignmentBrinkDecision,
};

function answerDecision(s: GameState, a: DecisionAction): ActionResult {
  const d = s.events.pending;
  if (d === null) return fail('noDecision', '现在没有待决的事件');
  if (d.id !== a.decisionId) return fail('noDecision', '这个事件已经处理过了');
  if (!d.options.some((o) => o.id === a.optionId)) return fail('invalid', '没有这个选项');
  const r = DECISION_HANDLERS[d.kind](s, d, a.optionId);
  if (!r.ok) return r;
  closePending(s);
  s.stats.decisionsAnswered++;
  return r;
}

/** answerForecast：校验是当前待决的预测题，交给 signals 记下概率，成功后关闭决策。 */
function answerForecast(s: GameState, a: ForecastAction): ActionResult {
  const d = s.events.pending;
  if (d === null) return fail('noDecision', '现在没有待决的事件');
  if (d.id !== a.decisionId) return fail('noDecision', '这个事件已经处理过了');
  if (d.kind !== 'forecastQuestion') return fail('invalid', '这个事件不是预测题');
  const r = resolveForecastAnswer(s, d, a.probability);
  if (!r.ok) return r;
  closePending(s);
  s.stats.decisionsAnswered++;
  return r;
}

// ============================================================================
// 应用
// ============================================================================

/**
 * 应用一个行动（原地）。先形状校验，再交给所属模块。失败时模块必须保证状态没变（先校验后写）。
 * 有待决决策时其他行动照样可以应用（它们是瞬时的；时间不走就行）。
 */
export function applyAction(s: GameState, a: Action): ActionResult {
  const bad = validateShape(a);
  if (bad) return bad;
  const blocked = spectatorBlocks(s, a);   // （M5，D5c）失控之后的旁观模式：玩家的行动被拒（endRun 与默认选项的决策回答除外）
  if (blocked) return blocked;
  return applyActionUngated(s, a);
}

/**
 * （M5，D5c）不过旁观闸门的应用：Grok 自己的行动（旁观模式下调度员代做、自动回答决策）走这里；玩家与默认策略永远走 applyAction。
 * 形状校验照做。
 */
export function applyActionUngated(s: GameState, a: Action): ActionResult {
  const bad = validateShape(a);
  if (bad) return bad;
  let r: ActionResult;
  switch (a.type) {
    case 'answerDecision': r = answerDecision(s, a); break;
    case 'setCapitalAllocation': case 'raiseEquity': case 'issueDebt': case 'repayDebt': case 'relatedPartyTransfer':
      r = handleEconomyAction(s, a); break;
    case 'startProject': case 'setProjectFunding': case 'cancelProject': case 'commitProject':
      r = handleProjectAction(s, a); break;
    case 'setLaunchPlan': r = handleLaunchAction(s, a); break;
    case 'setSatelliteDesign': case 'setSatelliteProduction': case 'setSatelliteShell': case 'setSatelliteSizeClass': case 'deorbitCohort':
    case 'setSpsBuildRate':
      r = handleOrbitalAction(s, a); break;
    case 'setChipOrders': r = handleChipsAction(s, a); break;
    case 'setComputeAllocation': r = handleComputeAction(s, a); break;
    // M4-C：Optimus 的目标归 optimus.ts（产量、存量、目标都在 state.optimus），其余单元归 companies.ts。
    case 'setUnitTarget': r = a.target === 'optimus' ? setOptimusTarget(s, a.value) : handleCompanyAction(s, a); break;
    case 'answerForecast': r = answerForecast(s, a); break;
    case 'setResearchSpend': r = handleResearchAction(s, a); break;
    case 'setResearchQueue': r = handleTechAction(s, a); break;
    case 'setDelegation': case 'setOversightBudget': case 'setResearchThrottle': case 'setJobsToGrok': r = handleOversightAction(s, a); break;
    case 'setOptimusDeployment': r = handleOptimusAction(s, a); break;
    // M5（地基：桩）
    case 'launchBeltSeeds': case 'orderVitamins': case 'setBeltSplit': case 'setBeamPower':
      r = handleBeltAction(s, a); break;
    case 'setFleetPlan': r = a.fleet === 'belt' ? handleBeltAction(s, a) : handleSwarmAction(s, a); break;
    case 'launchMercurySeeds': case 'setSwarmSplit': case 'setStormPolicy': r = handleSwarmAction(s, a); break;
    case 'setLayerPlan': case 'recycleFleet': r = handleBrainAction(s, a); break;
    case 'endRun': r = handleMetaAction(s, a); break;
  }
  if (r.ok) s.stats.actionsApplied++;
  return r;
}
