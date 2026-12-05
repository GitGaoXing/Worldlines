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

import type { CapitalAllocation } from './economy';
import { CAPEX_LINES, handleEconomyAction, resolveEconomyDecision } from './economy';
import { handleCompanyAction, resolveCompanyDecision } from './companies';
import { handleProjectAction, resolveProjectDecision } from './projects';
import { handleLaunchAction, resolveLaunchDecision } from './launch';
import { handleChipsAction } from './chips';
import { handleOrbitalAction } from './orbital';
import { handleComputeAction, resolveComputeDecision } from './compute';
import { resolveResearchDecision } from './research';
import { closePending, type Decision, type DecisionKind } from './events';
import { ENTITY_IDS, type EntityId, type PublicEntityId } from './ids';
import { PROJECT_TEMPLATES, type FundingLevel, type ProjectTemplateId } from '../data/balance';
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

export type LaunchAction = { type: 'setLaunchPlan'; starshipFlightsPerYear: number; manifest: { orbitalCompute: number; starlink: number } };

export type OrbitalAction =
  | { type: 'setSatelliteDesign'; panelShare: number; radiatorShare: number; computeShare: number }
  | { type: 'setSatelliteProduction'; perYear: number };

export type ChipsAction = { type: 'setChipOrders'; wattsPerYear: number; split: { ground: number; orbital: number } };

export type ComputeAction = { type: 'setComputeAllocation'; lease: number; serve: number; train: number };

export type CompanyAction = { type: 'setUnitTarget'; target: 'starlink' | 'cybercab' | 'optimus'; value: number };

export type Action =
  | DecisionAction | EconomyAction | ProjectAction | LaunchAction | OrbitalAction | ChipsAction | ComputeAction | CompanyAction;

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
      if (!m || !isShare(m.orbitalCompute) || !isShare(m.starlink)) return fail('invalid', '载荷份额必须在 0–100% 之间');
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
  let r: ActionResult;
  switch (a.type) {
    case 'answerDecision': r = answerDecision(s, a); break;
    case 'setCapitalAllocation': case 'raiseEquity': case 'issueDebt': case 'repayDebt': case 'relatedPartyTransfer':
      r = handleEconomyAction(s, a); break;
    case 'startProject': case 'setProjectFunding': case 'cancelProject': case 'commitProject':
      r = handleProjectAction(s, a); break;
    case 'setLaunchPlan': r = handleLaunchAction(s, a); break;
    case 'setSatelliteDesign': case 'setSatelliteProduction': r = handleOrbitalAction(s, a); break;
    case 'setChipOrders': r = handleChipsAction(s, a); break;
    case 'setComputeAllocation': r = handleComputeAction(s, a); break;
    case 'setUnitTarget': r = handleCompanyAction(s, a); break;
  }
  if (r.ok) s.stats.actionsApplied++;
  return r;
}
