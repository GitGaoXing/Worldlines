// oversight.ts — 监督容量、对齐风险、调度员的委托状态（PLAN「人机融合与世界线 · 监督容量」）。M3 实现包 D。
//
// 【所有权】切片 state.oversight。只有本文件改写它（调度员的“代做”在 dispatcher.ts，它只读 delegations、写 lastRunDay 之外
// 不碰本切片——lastRunDay 由 dispatcher 调本文件的 markDelegationRun 写）。
// 读：tech（techBonus(s, 'oversightSlots')、techEffect(s, 'alignmentRiskRate' | 'safetyResearch')、techUnlocked(s, 'dispatcher' |
//     'autoResearch' | 'neuralinkL2…4')）、companies.neuralink.level、world.reading.researchSpeedup 与 world.state.ms.AR（越过研发自动化
//     之后自动研究的占用量跟着研发放大倍数上涨）。
// 写：state.oversight；花钱只通过 economy.trySpend（治理团队、安全研究都记 'opex'，SpaceX 付；合并后自动走集团池）；
//     开决策只通过 events.openDecision（'alignmentIncident'）；日志只通过 events.logEvent（kind 'oversight'）。
// 随机流：'oversight'（地基新增；对齐事故的类型与后果抽样）。
//
// 【监督容量（格）】capacity = (创始人 OVERSIGHT_FOUNDER_SLOTS + 治理团队 + techBonus('oversightSlots')
//                              + NEURALINK_OVERSIGHT_SLOTS_ADD[等级]) × NEURALINK_OVERSIGHT_MULT[等级]
//   治理团队的格数由 governanceFundedPerYear 折算（GOVERNANCE_SLOTS_PER_BUSD_YEAR，初值）。Neuralink 等级见 neuralinkLevel。
// 【占用】每个已委托的业务域占 DELEGATION_SLOTS_BY_AUTONOMY[自主程度] 格；“自动研究”域越过研发自动化（world.state.ms.AR 存在）以后
//   再乘研发放大倍数的某个函数（实现包 D 定，常数放 balance「M3-D」）；researchThrottle < 1 时按比例少占。
// 【对齐风险】每周（tick 的世界层周步那天，或每 7 天）：
//   risk += max(0, 占用 − 容量) × ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK × techEffect('alignmentRiskRate')
//   risk −= safetyFundedPerYear / 1e9 × ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK × techEffect('safetyResearch')
//   夹在 [0, 1]。peakRisk、maxUnsupervisedShare（无人看管的占用 / 总占用的历史最大值，人机共生结局要求全程 ≤ 0.2，M5 读）随之更新。
//   risk ≥ ALIGNMENT_INCIDENT_RISK 时开 'alignmentIncident' 决策（makeAlignmentIncidentDecision；incidentArmed 防止每周重复开：
//   开一次后要等风险回落到阈值以下才重新武装）；risk ≥ ALIGNMENT_LOSS_RISK 时置 lostControl = true、lostControlDay，记日志。
//   失控结局是 M5 的事，M3 只置标志并记日志。
// 【决策】'alignmentIncident' → resolveOversightDecision（选项例如：收回委托 / 加钱扩充监督 / 给自动研究限速 / 照旧）。
// 【行动】setDelegation（委托或收回一个业务域，设自主程度；没解锁 dispatcher 时拒绝；autoResearch 域另需 autoResearch 标志）、
//   setOversightBudget（治理团队与安全研究的年预算）、setResearchThrottle（自动研究限速，0–1）。融资和决策事件永远归玩家，不是业务域。
//
// 【调度员的业务域】DELEGATION_DOMAINS（下面）。每个域的“代做”是 policy.ts 里按域拆出的纯函数（DOMAIN_POLICIES），
// 只允许发出 DOMAIN_ACTION_TYPES 里列的行动类型（dispatcher.ts 强制）。
//
// 【桩】地基只定类型、初值、纯查询的默认值、行动的存取；stepOversight 与决策处理是空操作，所以 M2 的行为逐位不变。
// 【不许碰】别的切片；policy.ts 的默认策略（域函数由负责拆分 policy 的包写）；DELEGATION_DOMAINS 的成员（改要先和调度方商量）。

import { NEURALINK_OVERSIGHT_MULT, NEURALINK_OVERSIGHT_SLOTS_ADD, OVERSIGHT_FOUNDER_SLOTS } from '../data/balance';
import { techBonus, techUnlocked } from './tech';
import type { ActionResult, OversightAction } from './actions';
import type { ActionType } from './actions';
import type { Decision, DecisionDraft } from './events';
import type { GameState, InitContext } from './state';

/** 可以委托给 Grok 的业务域（顺序即界面顺序）。 */
export const DELEGATION_DOMAINS = ['launchOps', 'production', 'computeAlloc', 'buildout', 'autoResearch'] as const;
export type DelegationDomain = (typeof DELEGATION_DOMAINS)[number];

export const DELEGATION_DOMAIN_LABELS: Readonly<Record<DelegationDomain, string>> = {
  launchOps: '发射排程', production: '卫星与芯片的生产配置', computeAlloc: '算力分配', buildout: '扩建立项', autoResearch: '自动研究',
};

/** 每个业务域的代做只允许发出这些行动（dispatcher.ts 丢掉其余的；决策回答、融资、关联交易永远不在其中）。 */
export const DOMAIN_ACTION_TYPES: Readonly<Record<DelegationDomain, readonly ActionType[]>> = {
  launchOps: ['setLaunchPlan'],
  production: ['setSatelliteDesign', 'setSatelliteProduction', 'setChipOrders'],
  computeAlloc: ['setComputeAllocation'],
  buildout: ['startProject', 'setProjectFunding'],
  autoResearch: ['setResearchQueue'],
};

/** 自主程度：0 = 不委托，1 = 建议后执行，2 = 常规自主，3 = 完全自主（占用格数见 balance.DELEGATION_SLOTS_BY_AUTONOMY）。 */
export type Autonomy = 0 | 1 | 2 | 3;
export const MAX_AUTONOMY = 3;

export interface Delegation {
  autonomy: Autonomy;
  /** 最近一次委托（或改自主程度）的游戏日；没委托过为 null。 */
  sinceDay: number | null;
  /** 调度员最近一次替这个域做操作的游戏日；没做过为 null。 */
  lastRunDay: number | null;
}

export interface OversightState {
  delegations: Record<DelegationDomain, Delegation>;
  /** 治理团队的年预算目标、昨天实际花到的（年化），美元/年。 */
  governanceUsdPerYear: number;
  governanceFundedPerYear: number;
  /** 安全研究的年预算目标、昨天实际花到的（年化），美元/年。 */
  safetyUsdPerYear: number;
  safetyFundedPerYear: number;
  /** 自动研究限速（0–1；1 = 不限速）。 */
  researchThrottle: number;
  /** 监督容量、占用、无人看管的占用，格（stepOversight 每天写；桩里保持 0，界面先用 oversightCapacity(s)）。 */
  capacitySlots: number;
  usedSlots: number;
  unsupervisedSlots: number;
  /** 对齐风险，0–1。 */
  risk: number;
  /** 历史最高的对齐风险。 */
  peakRisk: number;
  /** 无人看管的占用占总占用的历史最大值（0–1；人机共生结局要求 ≤ 0.2，M5 读）。 */
  maxUnsupervisedShare: number;
  /** 对齐事故的触发是否已武装（开过一次事故后，风险回落到阈值以下才重新武装）。 */
  incidentArmed: boolean;
  /** 已发生的对齐事故次数。 */
  incidents: number;
  /** 失控标志（风险到 ALIGNMENT_LOSS_RISK；M5 的失控结局读它）。 */
  lostControl: boolean;
  lostControlDay: number | null;
}

export function initOversight(_ctx: InitContext): OversightState {
  const delegations = {} as Record<DelegationDomain, Delegation>;
  for (const d of DELEGATION_DOMAINS) delegations[d] = { autonomy: 0, sinceDay: null, lastRunDay: null };
  return {
    delegations,
    governanceUsdPerYear: 0, governanceFundedPerYear: 0, safetyUsdPerYear: 0, safetyFundedPerYear: 0,
    researchThrottle: 1,
    capacitySlots: 0, usedSlots: 0, unsupervisedSlots: 0,
    risk: 0, peakRisk: 0, maxUnsupervisedShare: 0, incidentArmed: true, incidents: 0,
    lostControl: false, lostControlDay: null,
  };
}

// ============================================================================
// 纯查询
// ============================================================================

/** Neuralink 的有效等级：companies.neuralink.level 与科技解锁标志里高的那个（0–4）。 */
export function neuralinkLevel(s: GameState): number {
  let lv = s.companies.neuralink.level;
  if (techUnlocked(s, 'neuralinkL2') && lv < 2) lv = 2;
  if (techUnlocked(s, 'neuralinkL3') && lv < 3) lv = 3;
  if (techUnlocked(s, 'neuralinkL4') && lv < 4) lv = 4;
  return lv;
}

/**
 * 当前监督容量，格（见文件头公式）。【桩】治理团队的格数还没有接入（实现包 D）。
 */
export function oversightCapacity(s: GameState): number {
  const lv = neuralinkLevel(s);
  const base = OVERSIGHT_FOUNDER_SLOTS + techBonus(s, 'oversightSlots') + (NEURALINK_OVERSIGHT_SLOTS_ADD[lv] ?? 0);
  return base * (NEURALINK_OVERSIGHT_MULT[lv] ?? 1);
}

/** 某个业务域是否已委托（自主程度 > 0）。 */
export function isDelegated(s: GameState, d: DelegationDomain): boolean {
  return s.oversight.delegations[d].autonomy > 0;
}

/** 自动研究限速（0–1；1 = 不限速）。tech.ts / research.ts 读（实现包 C、D 接入）。 */
export function researchThrottle(s: GameState): number {
  return s.oversight.researchThrottle;
}

// ============================================================================
// 改写接口（给 dispatcher.ts）
// ============================================================================

/** 调度员替某个域做过一次操作（dispatcher.ts 调）。 */
export function markDelegationRun(s: GameState, d: DelegationDomain): void {
  s.oversight.delegations[d].lastRunDay = s.day;
}

// ============================================================================
// 每日步进、决策与行动
// ============================================================================

/** 每日监督与对齐风险（tick 顺序 9c：tech 之后、economy 之前）。【桩】M3 实现包 D 实现；现在什么都不做。 */
export function stepOversight(_s: GameState): void {
  // 桩：见文件头。花钱用 trySpend(s, 'spacex', usdPerYear / DAYS_PER_YEAR, 'opex')。
}

/** 对齐事故的决策草稿。【桩】实现包 D 写选项；地基只给一个默认选项，让类型和 openDecision 的校验成立。 */
export function makeAlignmentIncidentDecision(_s: GameState): DecisionDraft {
  return {
    kind: 'alignmentIncident',
    title: '对齐事故',
    body: '无人看管的自动化出了问题。（M3 实现包 D 补全说明和选项）',
    options: [{ id: 'acknowledge', label: '知道了', detail: '照旧运行。' }],
    defaultOptionId: 'acknowledge',
    ref: null,
  };
}

/** 'alignmentIncident' 决策的处理。【桩】接受任何已存在的选项，不产生效果。 */
export function resolveOversightDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}

/** setDelegation / setOversightBudget / setResearchThrottle 的业务校验与存取。 */
export function handleOversightAction(s: GameState, a: OversightAction): ActionResult {
  const o = s.oversight;
  switch (a.type) {
    case 'setDelegation': {
      if (a.autonomy > 0 && !techUnlocked(s, 'dispatcher')) return { ok: false, code: 'blocked', message: '还没有研究“调度员”，不能把业务交给 Grok' };
      if (a.autonomy > 0 && a.domain === 'autoResearch' && !techUnlocked(s, 'autoResearch')) return { ok: false, code: 'blocked', message: '还没有研究“自动研究”' };
      const dl = o.delegations[a.domain];
      dl.autonomy = a.autonomy;
      dl.sinceDay = a.autonomy > 0 ? s.day : null;
      return { ok: true };
    }
    case 'setOversightBudget':
      o.governanceUsdPerYear = a.governanceUsdPerYear;
      o.safetyUsdPerYear = a.safetyUsdPerYear;
      return { ok: true };
    case 'setResearchThrottle':
      o.researchThrottle = a.throttle;
      return { ok: true };
  }
}
