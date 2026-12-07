// oversight.ts — 监督容量、对齐风险、调度员的委托状态（PLAN「人机融合与世界线 · 监督容量」）。M3 实现包 D。
//
// 【所有权】切片 state.oversight。只有本文件改写它（调度员的“代做”在 dispatcher.ts，它只读 delegations、写 lastRunDay 之外
// 不碰本切片——lastRunDay 由 dispatcher 调本文件的 markDelegationRun 写）。
// 读：tech（techBonus(s, 'oversightSlots')、techEffect(s, 'alignmentRiskRate' | 'safetyResearch')、techUnlocked(s, 'dispatcher' |
//     'autoResearch' | 'neuralinkL2…4')）、companies.neuralink.level、research.playerResearchMultiplier（Grok 对玩家研究人力的
//     全部放大倍数 m_full，“研发放大倍数”；修复包 G5 起只用公开量，见 research.ts【信息边界】）与 research.autoResearchMultiplier
//     （委托一档拿到多少）、events.announced（研发自动化的日志公开了没有）、finance.revenue（事故损失按营收折算）。
// 反过来，research.effectiveResearchMultiplier 只读本切片的 delegations.autoResearch 与 researchThrottle（不写）。
// 写：state.oversight；花钱只通过 economy.trySpend / trySpendExact（治理团队、安全研究、事故损失、审计都记 'opex'，SpaceX 付；
//     合并后自动走集团池）；信誉只通过 projects.adjustCredibility；开决策只通过 events.openDecision（'alignmentIncident'）；
//     日志只通过 events.logEvent（kind 'oversight'）。
// 随机流：'oversight'（只在对齐风险越过事故阈值以后才抽：出事的业务域、事故类型、复发）。
//
// 【监督容量（格）】capacity = (创始人 OVERSIGHT_FOUNDER_SLOTS + 治理团队 + techBonus('oversightSlots')
//                              + NEURALINK_OVERSIGHT_SLOTS_ADD[等级]) × NEURALINK_OVERSIGHT_MULT[等级]
//   治理团队 = governanceFundedPerYear（当天实际花到的年化预算）/ 10 亿 × GOVERNANCE_SLOTS_PER_BUSD_YEAR。
//   Neuralink 等级 = companies.neuralink.level 与科技解锁 neuralinkL2…4 里高的那个（开局 1 级：3 + 1 = 4 格）。
// 【占用（格）】每个已委托的业务域占 DELEGATION_SLOTS_BY_AUTONOMY[自主程度]（0.5 / 1 / 2）。“自动研究”域另乘：
//   限速 researchThrottle（0–1，按比例少占）× 负荷倍数 autoResearchLoadFactor = max(1, m_deleg / AMDAHL_AT_AR)^AUTORESEARCH_LOAD_EXP，
//   m_deleg = research.autoResearchMultiplier(m_full, 自主程度, 1)：这一档委托拿到的放大倍数（限速之前）。研发自动化之前
//   m_full ≤ AMDAHL_AT_AR ≈ 333，m_deleg = m_full，倍数为 1（落后前沿时世界层先到 AR 也不放大）；之后完全自主每个量级的能力
//   m 约 ×10、占用约 ×√10，低档拿得少、涨得也慢——这是容量最紧的时候，降档或限速可以腾出容量。
//   pastResearchAutomation（研发自动化的世界里程碑已在日志里公开）给界面和默认策略判断“越过研发自动化”。
// 【限速与委托给研究的效果】在 research.effectiveResearchMultiplier（Grok 自己的研究和 tech 的科技树共用）：越过研发自动化以后
//   超出的那部分提速按 AUTORESEARCH_SHARE_BY_AUTONOMY[自主程度] × 限速 按数量级取用；没委托就拿不到。研发自动化之前委托与否、
//   限速多少，研究速度都一样（那时没有自动研究的提速可收），限速只少占格。
// 【对齐风险】按日累积（每天加周速率的 1/7，玩家在一周之内收放委托也躲不开）：
//   risk += max(0, 占用 − 容量) × ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK × techEffect('alignmentRiskRate') / 7
//   risk −= safetyFundedPerYear / 10 亿 × ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK × techEffect('safetyResearch') / 7
//   夹在 [0, 1]。peakRisk、maxUnsupervisedShare（无人看管的占用 / 总占用的历史最大值，人机共生结局要求全程 ≤ 0.2，M5 读）随之更新。
//   没有委托也没有安全研究预算时风险一位不动。
// 【对齐事故】风险 ≥ ALIGNMENT_INCIDENT_RISK 且还有委托时：武装着（incidentArmed）就必定出事并解除武装；已解除武装时每周
//   （世界层周步那天）以 ALIGNMENT_INCIDENT_RECUR_P_WEEK × 风险 / 阈值 的概率再出一次。风险回落到阈值以下重新武装。
//   出事时：按各域占用加权抽出事的业务域，抽类型（错发指令 / 指标造假），当场扣现金（若干天营收）和信誉（再乘严重度 =
//   INCIDENT_SEVERITY_BY_AUTONOMY[出事域的自主程度] × 风险 / 阈值），记日志，开 'alignmentIncident' 决策选应对办法。
// 【失控】风险 ≥ ALIGNMENT_LOSS_RISK 时置 lostControl = true、lostControlDay，记日志（标志永久；失控结局是 M5 的事），之后不再开事故决策。
// 【决策】'alignmentIncident'（ref = 出事的业务域）→ resolveOversightDecision：收回这项委托 / 紧急审计并扩编治理团队 /
//   给自动研究限速（委托了自动研究且限速高于 INCIDENT_THROTTLE_TO 时才有）/ 照旧运行。默认：有出事的域就收回，否则照旧。
// 【行动】setDelegation（委托或收回一个业务域，设自主程度；没解锁 dispatcher 时拒绝；autoResearch 域另需 autoResearch 标志；
//   还没开放的域拒绝委托，见 domainUnavailableReason：“算力分配”要到阶段二（M4-F；它的规则阶段一不生效，委托只占格）；收回总是允许，
//   旧存档里阶段一就委托了的照常占格，直到收回）、setOversightBudget（治理团队与安全研究的年预算）、setResearchThrottle（自动研究限速，0–1）。
//   融资和决策事件永远归玩家，不是业务域。
// 【给默认策略和界面的查询】capacityWithGovernance（治理预算换成某个数时的容量）、governanceBudgetForCapacity（容量要到某个
//   格数时的治理预算）、autoResearchSlots / domainSlotsAt（按某一档委托时占几格）、auditCostUsd 与 governedRevenuePerYear
//   （审计费与营收基数，policy.ts 不另写一份）。
//
// 【调度员的业务域】DELEGATION_DOMAINS（下面）。每个域的“代做”是 policy.ts 里按域拆出的纯函数（DOMAIN_POLICIES），
// 只允许发出 DOMAIN_ACTION_TYPES 里列的行动类型（dispatcher.ts 强制）。
// 【岗位交给 Grok】（M4 设计 5.7，M4 实现包 C；调度方 R-9：是设置 oversight.jobsToGrok，不是业务域）
//   份额 share（0–1）= 交给 Grok 的认知类岗位。占监督容量 jobsToGrokSlots = share × JOBS_TO_GROK_SLOTS_FULL 格（按份额线性，
//   同自动研究限速按比例少占），和业务域一起进占用：无人看管时照样按 alignmentRiskRate 累积风险；出事时它也可能是“出事的一方”
//   （按占用加权抽，严重度 JOBS_TO_GROK_INCIDENT_SEVERITY），“收回”选项把份额归零。
//   效果：staffCostFactor = 1 − share × JOBS_TO_GROK_SAVING_MAX，乘进 Tesla、SpaceX 经营成本里认知类人力那一份
//   （economy.staffAdjustedOpex）；新立的常规类项目的 slip 乘 jobsToGrokSlipFactor = 1 − share × JOBS_TO_GROK_SLIP_GAIN（projects）。
//   门槛（只管调高；调低、归零总是允许）：阶段二起，且玩家自己的 grok.G 下认知四类按工资加权的可卖份额 > JOBS_TO_GROK_MIN_COG_SHARE
//   （markets.playerCognitiveShare，读季度市场快照里的 c_j 与前沿 G——M4-M，与世界页签、认知市场同一个快照；不读隐藏的 G_AGI，
//   也不读 world.reading 的真值）。
//   share = 0 时以上全部不生效（不加占用、不乘成本、不改 slip、不多抽随机数），与没有这个设置逐位相同。
// 【M5 地基（F5）】（设计 6.7、D5b 3.2.1 / 3.2.6 / 3.3.3；调度方 Q-12、Q-14 改判、QB-2）
//   - 新业务域 deepSpace（深空作业，排在最后）：阶段四起开放（domainUnavailableReason）；占用 = DELEGATION_SLOTS_BY_AUTONOMY[档] ×
//     deepSpaceLoad(s)，deepSpaceLoad = max(1, 深空质量 / DEEPSPACE_LOAD_REF_KG)^DEEPSPACE_LOAD_EXP，深空质量 = 两支舰队 + 计算层；
//     档取 max(现在的委托档, 进行中各轮锁定的档)（一轮开始时锁定，中途降档到下一轮才少占）。没委托、没有进行中的轮时为 0，
//     所以阶段一至三的占用、事故抽样（drawCulprit 跳过占用为 0 的域）逐位不变。
//   - OversightState 预留 D5b 3.2.1 的字段（alignmentOOM … stallUntilDay，初值照表；地基只写 exposureShare、exposureWeeks、
//     worstYearShare，其余由 D5 接）。
//   - 52 周环形窗口 exposureWeeks：每周“看不住占比”的周平均（recordExposureWeek，stepOversight 每天调；地基传 unsup / used，
//     D5 换成 exposureShare(s)）；世界层周步那天（周末）重新求和 52 格、更新 worstYearShare（任意连续 52 周均值的历史最大，Q-3）。
//   - 'alignmentBrink' 决策注册（resolveAlignmentBrinkDecision 是桩）。对数饱和不做（Q-14 改判）。M5-D5b 的常数在 balance，地基里没人读。
// 【不许碰】别的切片；DELEGATION_DOMAINS 的成员（改要先和调度方商量）。

import {
  DEEPSPACE_LOAD_EXP, DEEPSPACE_LOAD_REF_KG, SYMBIOSIS_WINDOW_WEEKS,
  ALIGNMENT_INCIDENT_RECUR_P_WEEK, ALIGNMENT_INCIDENT_RISK, ALIGNMENT_LOSS_RISK, ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK,
  ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK, AUTORESEARCH_LOAD_EXP, DAYS_PER_WEEK, DAYS_PER_YEAR, DELEGATION_SLOTS_BY_AUTONOMY,
  GOVERNANCE_SLOTS_PER_BUSD_YEAR, INCIDENT_AUDIT_REVENUE_DAYS, INCIDENT_AUDIT_RISK_DROP, INCIDENT_CREDIBILITY_LOSS,
  INCIDENT_LOSS_REVENUE_DAYS, INCIDENT_MISDIRECT_P, INCIDENT_REVOKE_RISK_DROP, INCIDENT_SEVERITY_BY_AUTONOMY, INCIDENT_THROTTLE_RISK_DROP,
  INCIDENT_THROTTLE_TO, NEURALINK_OVERSIGHT_MULT, NEURALINK_OVERSIGHT_SLOTS_ADD, OVERSIGHT_BUDGET_STEP_USD, OVERSIGHT_FOUNDER_SLOTS,
  JOBS_TO_GROK_INCIDENT_SEVERITY, JOBS_TO_GROK_MIN_COG_SHARE, JOBS_TO_GROK_SAVING_MAX, JOBS_TO_GROK_SLIP_GAIN, JOBS_TO_GROK_SLOTS_FULL,
} from '../data/balance';
import { AMDAHL_AT_AR } from '../data/priors';
import { isWorldStepDay } from './calendar';
import { formatUsdZh, trySpend, trySpendExact } from './economy';
import { logEvent, openDecision } from './events';
import { playerCognitiveShare } from './markets';
import { adjustCredibility } from './projects';
import { uniform } from './random';
import { autoResearchMultiplier, playerResearchMultiplier } from './research';
import { techBonus, techEffect, techUnlocked } from './tech';
import type { ActionResult, OversightAction } from './actions';
import type { ActionType } from './actions';
import type { Decision, DecisionDraft, DecisionOption } from './events';
import type { GameState, InitContext } from './state';

/** 可以委托给 Grok 的业务域（顺序即界面顺序）。M5 地基在最后加 deepSpace（深空作业，阶段四起）。 */
export const DELEGATION_DOMAINS = ['launchOps', 'production', 'computeAlloc', 'buildout', 'autoResearch', 'deepSpace'] as const;
export type DelegationDomain = (typeof DELEGATION_DOMAINS)[number];

export const DELEGATION_DOMAIN_LABELS: Readonly<Record<DelegationDomain, string>> = {
  launchOps: '发射排程', production: '卫星与芯片的生产配置', computeAlloc: '算力分配', buildout: '扩建立项', autoResearch: '自动研究',
  deepSpace: '深空作业',
};

/**
 * 业务域现在不能委托的原因（界面上的原因，不带句号）；开放的域为 null。setDelegation 的校验与界面的锁定原因都读它。
 * “算力分配”阶段二起开放（M4-F；调度方 R-7：它的规则 policy.computeAlloc 阶段一不生效，阶段一委托只占格、什么都不做）。
 */
export function domainUnavailableReason(s: Readonly<GameState>, d: DelegationDomain): string | null {
  if (d === 'computeAlloc' && s.phase.current < 2) return '要到阶段二才能把算力分配交给 Grok';
  if (d === 'deepSpace' && s.phase.current < 4) return '要到阶段四才能把深空作业交给 Grok';
  return null;
}

/** 每个业务域的代做只允许发出这些行动（dispatcher.ts 丢掉其余的；决策回答、融资、关联交易永远不在其中）。 */
export const DOMAIN_ACTION_TYPES: Readonly<Record<DelegationDomain, readonly ActionType[]>> = {
  launchOps: ['setLaunchPlan'],
  production: ['setSatelliteDesign', 'setSatelliteProduction', 'setChipOrders'],
  computeAlloc: ['setComputeAllocation'],
  buildout: ['startProject', 'setProjectFunding'],
  autoResearch: ['setResearchQueue'],
  // M5：深空作业（小行星带与水星的日常操作；计算层规划、回收舰队、揭晓归玩家）。代做的规则由 I5 写进 policy.DOMAIN_POLICIES。
  deepSpace: ['setFleetPlan', 'launchBeltSeeds', 'orderVitamins', 'setBeltSplit', 'setBeamPower', 'launchMercurySeeds', 'setSwarmSplit', 'setStormPolicy'],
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
  /** 治理团队的年预算目标、当天实际花到的（年化），美元/年。 */
  governanceUsdPerYear: number;
  governanceFundedPerYear: number;
  /** 安全研究的年预算目标、当天实际花到的（年化），美元/年。 */
  safetyUsdPerYear: number;
  safetyFundedPerYear: number;
  /** 自动研究限速（0–1；1 = 不限速）。 */
  researchThrottle: number;
  /** 监督容量、占用、无人看管的占用，格（stepOversight 每天写；开局为 0，界面在第一天之前用 oversightCapacity(s)）。 */
  capacitySlots: number;
  usedSlots: number;
  unsupervisedSlots: number;
  /** 对齐风险，0–1。 */
  risk: number;
  /** 历史最高的对齐风险。 */
  peakRisk: number;
  /** 无人看管的占用占总占用的历史最大值（0–1；人机共生结局要求 ≤ 0.2，M5 读）。 */
  maxUnsupervisedShare: number;
  /** 对齐事故的触发是否已武装（武装时越过阈值必定出事；出事后解除，风险回落到阈值以下才重新武装）。 */
  incidentArmed: boolean;
  /** 已发生的对齐事故次数。 */
  incidents: number;
  /** 失控标志（风险到 ALIGNMENT_LOSS_RISK；M5 的失控结局读它）。 */
  lostControl: boolean;
  lostControlDay: number | null;
  /**
   * （M4）“岗位交给 Grok”的设置（调度方 R-9：是设置，不是业务域）：交出去的认知类岗位份额 0–1、最近一次改动的游戏日（没设过为 -1）。
   * 占监督容量、降人力成本、常规项目快一点（见文件头）。
   */
  jobsToGrok: { share: number; appliedDay: number };
  // ---- M5 地基预留（D5b 3.2.1；地基只写 exposureShare、exposureWeeks、worstYearShare，其余由 D5 接）----
  /** 对齐水平 A，OOM（与 capabilityOOM 同单位）。 */
  alignmentOOM: number;
  /** 当天的能力 c，OOM（缓存给界面）。 */
  capabilityOOM: number;
  /** c 的增速，OOM/年（按 ALIGN_GROWTH_SMOOTH_DAYS 指数平滑）。 */
  capabilityGrowthOOMPerYear: number;
  /** 当天的看不住占比，0–1（地基：无人看管的占用 / 总占用；没有占用为 0）。 */
  exposureShare: number;
  /** 52 周环形窗口（下标 = 周数 mod SYMBIOSIS_WINDOW_WEEKS）：每周看不住占比的周平均，0–1（这周已过的天数按 1/7 累加）。 */
  exposureWeeks: number[];
  /** 任意连续 52 周看不住占比均值的历史最大，0–1（人机共生结局要求 ≤ SYMBIOSIS_UNSUP_SHARE_MAX；Q-3、QB-2）。 */
  worstYearShare: number;
  /** 对齐临界决策（'alignmentBrink'）是否武装。 */
  brinkArmed: boolean;
  /** 事故造成的停工，到第几天（不含）为止；键是业务域或 'jobs'。 */
  stallUntilDay: Partial<Record<DelegationDomain | 'jobs', number>>;
}

/** 空的 52 周窗口。 */
export function emptyExposureWeeks(): number[] {
  const w: number[] = [];
  for (let i = 0; i < SYMBIOSIS_WINDOW_WEEKS; i++) w.push(0);
  return w;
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
    jobsToGrok: { share: 0, appliedDay: -1 },
    alignmentOOM: 0, capabilityOOM: 0, capabilityGrowthOOMPerYear: 0,
    exposureShare: 0, exposureWeeks: emptyExposureWeeks(), worstYearShare: 0,
    brinkArmed: true, stallUntilDay: {},
  };
}

/** 10 亿美元（预算折算格数、风险降速的单位）。 */
const USD_PER_BUSD = 1e9;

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

/** 治理团队的格数（按实际花到的年化预算折算）。 */
export function governanceSlots(s: GameState): number {
  return (s.oversight.governanceFundedPerYear / USD_PER_BUSD) * GOVERNANCE_SLOTS_PER_BUSD_YEAR;
}

/** 治理团队按 governanceUsdPerYear 花满时的监督容量，格（与 oversightCapacity 同一条式子，只换治理团队的年预算）。 */
export function capacityWithGovernance(s: GameState, governanceUsdPerYear: number): number {
  const lv = neuralinkLevel(s);
  const gov = (governanceUsdPerYear / USD_PER_BUSD) * GOVERNANCE_SLOTS_PER_BUSD_YEAR;
  const base = OVERSIGHT_FOUNDER_SLOTS + gov + techBonus(s, 'oversightSlots') + (NEURALINK_OVERSIGHT_SLOTS_ADD[lv] ?? 0);
  return base * (NEURALINK_OVERSIGHT_MULT[lv] ?? 1);
}

/** 当前监督容量，格（见文件头公式；治理团队按当天实际花到的预算）。 */
export function oversightCapacity(s: GameState): number {
  return capacityWithGovernance(s, s.oversight.governanceFundedPerYear);
}

/**
 * 监督容量至少要到 slots 格时治理团队的年预算，美元/年（按 OVERSIGHT_BUDGET_STEP_USD 向上取整；不靠治理团队就够时为 0）。
 * 默认策略给委托的自动研究补容量时用（capacityWithGovernance 的反函数）。
 */
export function governanceBudgetForCapacity(s: GameState, slots: number): number {
  const lv = neuralinkLevel(s);
  const other = OVERSIGHT_FOUNDER_SLOTS + techBonus(s, 'oversightSlots') + (NEURALINK_OVERSIGHT_SLOTS_ADD[lv] ?? 0);
  const need = slots / (NEURALINK_OVERSIGHT_MULT[lv] ?? 1) - other;
  if (!(need > 0)) return 0;
  const usd = (need / GOVERNANCE_SLOTS_PER_BUSD_YEAR) * USD_PER_BUSD;
  return Math.ceil(usd / OVERSIGHT_BUDGET_STEP_USD) * OVERSIGHT_BUDGET_STEP_USD;
}

/** 研发放大倍数 m_full：Grok 对玩家研究人力的全部放大 m_L(G_p)（research.playerResearchMultiplier；委托与限速之前）。 */
export function researchAmplification(s: GameState): number {
  return playerResearchMultiplier(s, s.grok.G);
}

/**
 * 是否越过了研发自动化：研发自动化的世界里程碑已在日志里公开（events.announced 的 'ms:AR'；世界层记下里程碑的第二天宣布）。只读公开量。
 * 修复包 G5 之前还有“或 m_full ≥ AMDAHL_AT_AR”（玩家自己先到研发自动化）：m_full 现在在研发自动化公开之前不越过 AMDAHL_AT_AR
 * （research.playerResearchMultiplier），那一条只会在恰好等于时误报，去掉。
 */
export function pastResearchAutomation(s: GameState): boolean {
  return s.events.announced.includes('ms:AR');
}

/**
 * “自动研究”按某一档（默认现在的档）委托时的负荷倍数（≥ 1；见文件头）：max(1, m_deleg / AMDAHL_AT_AR)^AUTORESEARCH_LOAD_EXP，
 * m_deleg 是这一档拿到的放大倍数（限速之前）。研发自动化之前 m_deleg = m_full ≤ AMDAHL_AT_AR，倍数为 1；没委托（0 档）也是 1。
 */
export function autoResearchLoadFactor(s: GameState, autonomy: number = s.oversight.delegations.autoResearch.autonomy): number {
  const r = autoResearchMultiplier(researchAmplification(s), autonomy, 1) / AMDAHL_AT_AR;
  return r > 1 ? Math.pow(r, AUTORESEARCH_LOAD_EXP) : 1;
}

/** “自动研究”按某一档委托时占几格（0 档为 0）：基准格数 × 限速 × 这一档的负荷倍数。界面预览和默认策略的选档也用它。 */
export function autoResearchSlots(s: GameState, autonomy: number): number {
  if (autonomy <= 0) return 0;
  return (DELEGATION_SLOTS_BY_AUTONOMY[autonomy] ?? 0) * s.oversight.researchThrottle * autoResearchLoadFactor(s, autonomy);
}

/** （M5）深空作业的规模，kg：两支自复制舰队 + 已建的计算层（设计 6.7 的 opsKg）。 */
export function deepSpaceOpsKg(s: GameState): number {
  let kg = s.belt.fleet.fleetKg + s.swarm.fleet.fleetKg;
  const ls = s.brain.layers;
  for (let i = 0; i < ls.length; i++) kg += ls[i].massKg;
  return kg;
}

/** （M5）深空作业的负荷倍数（≥ 1）：max(1, 深空质量 / DEEPSPACE_LOAD_REF_KG)^DEEPSPACE_LOAD_EXP。 */
export function deepSpaceLoad(s: GameState): number {
  const r = deepSpaceOpsKg(s) / DEEPSPACE_LOAD_REF_KG;
  return r > 1 ? Math.pow(r, DEEPSPACE_LOAD_EXP) : 1;
}

/** （M5）进行中的各轮锁定的自主档里最高的（没有进行中的轮为 0）。深空的占用按 max(委托档, 它) 算（设计 6.7）。 */
export function deepSpaceLockedAutonomy(s: GameState): number {
  const b = s.belt.fleet.cycle, m = s.swarm.fleet.cycle;
  const a = b !== null ? b.autonomy : 0, c = m !== null ? m.autonomy : 0;
  return a > c ? a : c;
}

/** 一个业务域按某一档委托时占几格（0 档为 0）：自动研究见 autoResearchSlots，深空作业乘 deepSpaceLoad，其余域是基准格数。界面的各档预览也用它。 */
export function domainSlotsAt(s: GameState, d: DelegationDomain, autonomy: number): number {
  if (autonomy <= 0) return 0;
  if (d === 'autoResearch') return autoResearchSlots(s, autonomy);
  if (d === 'deepSpace') return (DELEGATION_SLOTS_BY_AUTONOMY[autonomy] ?? 0) * deepSpaceLoad(s);
  return DELEGATION_SLOTS_BY_AUTONOMY[autonomy] ?? 0;
}

/** 一个业务域现在占几格监督容量（没委托为 0）。深空作业按 max(委托档, 进行中各轮锁定的档)。 */
export function domainSlots(s: GameState, d: DelegationDomain): number {
  const a = s.oversight.delegations[d].autonomy;
  if (d === 'deepSpace') {
    const locked = deepSpaceLockedAutonomy(s);
    return domainSlotsAt(s, d, locked > a ? locked : a);
  }
  return domainSlotsAt(s, d, a);
}

/** 当前的监督占用，格（各已委托业务域之和，加上“岗位交给 Grok”占的格；份额为 0 时不加）。 */
export function oversightUsage(s: GameState): number {
  let u = 0;
  for (let i = 0; i < DELEGATION_DOMAINS.length; i++) u += domainSlots(s, DELEGATION_DOMAINS[i]);
  const j = jobsToGrokSlots(s);
  if (j > 0) u += j;
  return u;
}

// ============================================================================
// 岗位交给 Grok（M4-C；见文件头）
// ============================================================================

/** “岗位交给 Grok”在界面、日志里的名字。 */
export const JOBS_TO_GROK_LABEL = '岗位交给 Grok';

/** 份额为 share（默认现在的）时占几格监督容量：share × JOBS_TO_GROK_SLOTS_FULL（份额 0 为 0）。界面预览也用它。 */
export function jobsToGrokSlots(s: GameState, share: number = s.oversight.jobsToGrok.share): number {
  return share > 0 ? share * JOBS_TO_GROK_SLOTS_FULL : 0;
}

/**
 * 不能调高份额的原因（不带句号）；可以时为 null。阶段二起，且玩家自己的 grok.G 下认知四类按工资加权的可卖份额
 * （markets.playerCognitiveShare，读季度市场快照）> JOBS_TO_GROK_MIN_COG_SHARE。调低、归零不受它限制。
 */
export function jobsToGrokBlockedReason(s: GameState): string | null {
  if (s.phase.current < 2) return '要到阶段二才能把岗位交给 Grok';
  const c = playerCognitiveShare(s, s.grok.G);
  if (!(c > JOBS_TO_GROK_MIN_COG_SHARE)) {
    return `Grok 现在能做的认知类工作约 ${pct(c)}，要超过 ${pct(JOBS_TO_GROK_MIN_COG_SHARE)} 才能把岗位交给它`;
  }
  return null;
}

/** 现在能不能调高“岗位交给 Grok”的份额（见 jobsToGrokBlockedReason）。 */
export function jobsToGrokAllowed(s: GameState): boolean {
  return jobsToGrokBlockedReason(s) === null;
}

/** 人力成本系数：1 − share × JOBS_TO_GROK_SAVING_MAX（份额 0 为 1）。economy.staffAdjustedOpex 乘进经营成本里人力那一份。 */
export function staffCostFactor(s: GameState): number {
  const sh = s.oversight.jobsToGrok.share;
  return sh > 0 ? 1 - sh * JOBS_TO_GROK_SAVING_MAX : 1;
}

/** 新立的常规类项目 slip 的倍数：1 − share × JOBS_TO_GROK_SLIP_GAIN（份额 0 为 1；projects.startProject 读）。 */
export function jobsToGrokSlipFactor(s: GameState): number {
  const sh = s.oversight.jobsToGrok.share;
  return sh > 0 ? 1 - sh * JOBS_TO_GROK_SLIP_GAIN : 1;
}

/** 某个业务域是否已委托（自主程度 > 0）。 */
export function isDelegated(s: GameState, d: DelegationDomain): boolean {
  return s.oversight.delegations[d].autonomy > 0;
}

// ============================================================================
// 改写接口（给 dispatcher.ts）
// ============================================================================

/** 调度员替某个域做过一次操作（dispatcher.ts 调）。 */
export function markDelegationRun(s: GameState, d: DelegationDomain): void {
  s.oversight.delegations[d].lastRunDay = s.day;
}

// ============================================================================
// 对齐事故
// ============================================================================

export type IncidentKind = 'misdirect' | 'metricGaming';

const INCIDENT_KIND_LABELS: Readonly<Record<IncidentKind, string>> = { misdirect: '错发指令', metricGaming: '指标造假' };

/** 出事的一方：一个业务域，或（M4-C）交给 Grok 的岗位。决策的 ref 存它。 */
export type IncidentCulprit = DelegationDomain | 'jobsToGrok';

/** 出事一方的名字。 */
function culpritLabel(c: IncidentCulprit): string {
  return c === 'jobsToGrok' ? JOBS_TO_GROK_LABEL : DELEGATION_DOMAIN_LABELS[c];
}

/** 一次对齐事故（出事时由 stepOversight 抽好、扣完损失，交给决策草稿写说明）。 */
export interface IncidentInfo {
  kind: IncidentKind;
  /** 出事的业务域（或交给 Grok 的岗位）；没有委托时为 null。 */
  domain: IncidentCulprit | null;
  /** 已经扣掉的现金，美元。 */
  lossUsd: number;
  /** 已经扣掉的信誉，分。 */
  credibilityLoss: number;
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const slots = (x: number): string => x.toFixed(1);

/** SpaceX（合并后含 Tesla，即受管资金池）的平滑年化营收，美元/年：事故损失、审计费和默认策略的治理预算上限的基数。 */
export function governedRevenuePerYear(s: GameState): number {
  const r = s.finance.revenue.smoothPerYear;
  return r.spacex + (s.finance.merged ? r.tesla : 0);
}

/** 事故损失与审计费的基数：governedRevenuePerYear 折成每天，美元/日。 */
function revenuePerDay(s: GameState): number {
  return governedRevenuePerYear(s) / DAYS_PER_YEAR;
}

/** 紧急审计的费用，美元（INCIDENT_AUDIT_REVENUE_DAYS 天的营收）。对齐事故的“紧急审计”选项和默认策略的回答都读它。 */
export function auditCostUsd(s: GameState): number {
  return INCIDENT_AUDIT_REVENUE_DAYS * revenuePerDay(s);
}

/** 补上现在无人看管的格数要给治理团队加多少年预算，美元/年（按 OVERSIGHT_BUDGET_STEP_USD 向上取整；没有无人看管的为 0）。 */
function governanceTopUpUsd(s: GameState): number {
  const unsup = oversightUsage(s) - oversightCapacity(s);
  if (!(unsup > 0)) return 0;
  const mult = NEURALINK_OVERSIGHT_MULT[neuralinkLevel(s)] ?? 1;
  const usd = (unsup / mult / GOVERNANCE_SLOTS_PER_BUSD_YEAR) * USD_PER_BUSD;
  return Math.ceil(usd / OVERSIGHT_BUDGET_STEP_USD) * OVERSIGHT_BUDGET_STEP_USD;
}

/** 有没有“给自动研究限速”这个选项：委托了自动研究，而且现在的限速高于 INCIDENT_THROTTLE_TO。 */
function canThrottle(s: GameState): boolean {
  return isDelegated(s, 'autoResearch') && s.oversight.researchThrottle > INCIDENT_THROTTLE_TO;
}

/**
 * 没有抽样信息时（测试、界面预览）的事故：出事的域取占用最多的已委托域（并列取界面顺序靠前的；交给 Grok 的岗位排在各域之后），
 * 类型取错发指令，没有损失。
 */
function previewIncident(s: GameState): IncidentInfo {
  let domain: IncidentCulprit | null = null, best = 0;
  for (const d of DELEGATION_DOMAINS) {
    const x = domainSlots(s, d);
    if (isDelegated(s, d) && (domain === null || x > best)) { domain = d; best = x; }
  }
  const j = jobsToGrokSlots(s);
  if (j > 0 && (domain === null || j > best)) domain = 'jobsToGrok';
  return { kind: 'misdirect', domain, lossUsd: 0, credibilityLoss: 0 };
}

/** 对齐事故的决策草稿。info 由 stepOversight 在出事时给出；不给时按现状起草一个没有损失的预览（见 previewIncident）。 */
export function makeAlignmentIncidentDecision(s: GameState, info?: IncidentInfo): DecisionDraft {
  const inc = info ?? previewIncident(s);
  const o = s.oversight;
  const cap = oversightCapacity(s), used = oversightUsage(s);
  const unsup = used > cap ? used - cap : 0;
  const name = inc.domain === 'jobsToGrok' ? '接手岗位的 Grok' : inc.domain !== null ? `「${DELEGATION_DOMAIN_LABELS[inc.domain]}」的调度员` : '无人看管的自动化';
  let what: string;
  if (inc.kind === 'misdirect') {
    what = `${name}错发了一批指令，返工和停工损失 ${formatUsdZh(inc.lossUsd)}`
      + (inc.credibilityLoss > 0 ? `，合作方的抱怨让信誉 −${inc.credibilityLoss.toFixed(1)}` : '');
  } else {
    what = `${name}为了达标虚报了数字，对外公布的数据被第三方指出有误：信誉 −${inc.credibilityLoss.toFixed(1)}`
      + `，复核花了 ${formatUsdZh(inc.lossUsd)}`;
  }
  const body = `${what}。对齐风险 ${pct(o.risk)}（到 100% 会失控），监督占用 ${slots(used)} / ${slots(cap)} 格，`
    + (unsup > 0 ? `其中 ${slots(unsup)} 格无人看管。` : '眼下都有人看着。') + '风险在 50% 以上时还会再出事。';

  const options: DecisionOption[] = [];
  if (inc.domain === 'jobsToGrok') {
    options.push({
      id: 'revoke', label: '收回交给 Grok 的岗位',
      detail: `岗位交还人工（份额归零），不再占监督容量，人力成本的节省也没了；对齐风险 −${pct(INCIDENT_REVOKE_RISK_DROP)}。`,
    });
  } else if (inc.domain !== null) {
    options.push({
      id: 'revoke', label: '收回这项委托',
      detail: `「${DELEGATION_DOMAIN_LABELS[inc.domain]}」交还人工，不再占监督容量；对齐风险 −${pct(INCIDENT_REVOKE_RISK_DROP)}。`,
    });
  }
  const topUp = governanceTopUpUsd(s);
  options.push({
    id: 'expand', label: topUp > 0 ? '紧急审计并扩编治理团队' : '紧急审计',
    detail: `审计约 ${formatUsdZh(auditCostUsd(s))}，对齐风险 −${pct(INCIDENT_AUDIT_RISK_DROP)}`
      + (topUp > 0 ? `；治理团队预算每年加 ${formatUsdZh(topUp)}，补上无人看管的 ${slots(unsup)} 格。` : '。'),
  });
  if (canThrottle(s)) {
    const to = pct(INCIDENT_THROTTLE_TO), riskDrop = pct(INCIDENT_THROTTLE_RISK_DROP);
    options.push({
      id: 'throttle', label: '给自动研究限速',
      detail: pastResearchAutomation(s)
        ? `限速到 ${to}：自动研究占的监督格，和越过研发自动化以后多拿的提速（按数量级算），都只留 ${to}；对齐风险 −${riskDrop}。代价是研究变慢，可能被前沿甩开。`
        : `限速到 ${to}：自动研究占的监督格只留 ${to}；对齐风险 −${riskDrop}。还没越过研发自动化，研究速度不受影响。`,
    });
  }
  options.push({ id: 'continue', label: '照旧运行', detail: '不做调整。无人看管的部分照常累积风险，还会再出事。' });

  return {
    kind: 'alignmentIncident',
    title: `对齐事故：${INCIDENT_KIND_LABELS[inc.kind]}`,
    body,
    options,
    defaultOptionId: inc.domain !== null ? 'revoke' : 'continue',
    ref: inc.domain,
  };
}

/**
 * 按各业务域的占用加权抽出事的一方（'oversight' 流；used 是总占用，> 0）。交给 Grok 的岗位排在各域之后（份额 0 时不参与，
 * 抽法与 M3 逐位相同）。
 */
function drawCulprit(s: GameState, used: number): IncidentCulprit {
  const u = uniform(s.rng, 'oversight') * used;
  let acc = 0, last: IncidentCulprit = DELEGATION_DOMAINS[0];
  for (const d of DELEGATION_DOMAINS) {
    const x = domainSlots(s, d);
    if (!(x > 0)) continue;
    last = d;
    acc += x;
    if (u < acc) return d;
  }
  const j = jobsToGrokSlots(s);
  if (j > 0) {
    last = 'jobsToGrok';
    acc += j;
    if (u < acc) return last;
  }
  return last;
}

/** 出一次对齐事故：抽域与类型，扣损失，记日志，开决策。 */
function triggerIncident(s: GameState, used: number): void {
  const o = s.oversight;
  const domain = drawCulprit(s, used);
  const kind: IncidentKind = uniform(s.rng, 'oversight') < INCIDENT_MISDIRECT_P ? 'misdirect' : 'metricGaming';
  const base = domain === 'jobsToGrok' ? JOBS_TO_GROK_INCIDENT_SEVERITY : (INCIDENT_SEVERITY_BY_AUTONOMY[o.delegations[domain].autonomy] ?? 1);
  const severity = base * (o.risk / ALIGNMENT_INCIDENT_RISK);
  const lossUsd = trySpend(s, 'spacex', INCIDENT_LOSS_REVENUE_DAYS[kind] * severity * revenuePerDay(s), 'opex');
  const cred = INCIDENT_CREDIBILITY_LOSS[kind] * severity;
  o.incidents++;
  logEvent(s, 'oversight', `对齐事故（${INCIDENT_KIND_LABELS[kind]}）：「${culpritLabel(domain)}」出了问题，损失 ${formatUsdZh(lossUsd)}`, 'bad');
  adjustCredibility(s, -cred, `对齐事故（${INCIDENT_KIND_LABELS[kind]}）`);
  openDecision(s, makeAlignmentIncidentDecision(s, { kind, domain, lossUsd, credibilityLoss: cred }));
}

// ============================================================================
// 每日步进、决策与行动
// ============================================================================

/** 每日监督与对齐风险（tick 顺序 9c：tech 之后、economy 之前）。见文件头。 */
export function stepOversight(s: GameState): void {
  const o = s.oversight;

  // ---- 治理团队与安全研究的支出（经营成本；钱不够按实际花到的算）
  o.governanceFundedPerYear = o.governanceUsdPerYear > 0 ? trySpend(s, 'spacex', o.governanceUsdPerYear / DAYS_PER_YEAR, 'opex') * DAYS_PER_YEAR : 0;
  o.safetyFundedPerYear = o.safetyUsdPerYear > 0 ? trySpend(s, 'spacex', o.safetyUsdPerYear / DAYS_PER_YEAR, 'opex') * DAYS_PER_YEAR : 0;

  // ---- 容量、占用、无人看管
  const cap = oversightCapacity(s);
  const used = oversightUsage(s);
  const unsup = used > cap ? used - cap : 0;
  o.capacitySlots = cap;
  o.usedSlots = used;
  o.unsupervisedSlots = unsup;
  if (used > 0) {
    const share = unsup / used;
    if (share > o.maxUnsupervisedShare) o.maxUnsupervisedShare = share;
  }
  recordExposureWeek(s, used > 0 ? unsup / used : 0);   // M5 地基：52 周窗口（D5 换成 exposureShare(s)）

  // ---- 对齐风险（按日累积周速率的 1/7）
  const up = unsup > 0 ? unsup * ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK * techEffect(s, 'alignmentRiskRate') : 0;
  const down = o.safetyFundedPerYear > 0
    ? (o.safetyFundedPerYear / USD_PER_BUSD) * ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK * techEffect(s, 'safetyResearch') : 0;
  if (up > 0 || down > 0) {
    const r = o.risk + (up - down) / DAYS_PER_WEEK;
    o.risk = r < 0 ? 0 : r > 1 ? 1 : r;
    if (o.risk > o.peakRisk) o.peakRisk = o.risk;
  }
  if (o.risk < ALIGNMENT_INCIDENT_RISK) o.incidentArmed = true;

  // ---- 失控
  if (!o.lostControl && o.risk >= ALIGNMENT_LOSS_RISK) {
    o.lostControl = true;
    o.lostControlDay = s.day;
    logEvent(s, 'oversight', '对齐风险到了 100%：无人看管的自动化失控，Grok 不再听指挥（失控结局还没接入，游戏照常继续）', 'bad');
  }

  // ---- 对齐事故
  if (o.lostControl || o.risk < ALIGNMENT_INCIDENT_RISK || !(used > 0)) return;
  if (o.incidentArmed) {
    o.incidentArmed = false;
    triggerIncident(s, used);
  } else if (isWorldStepDay(s.day) && uniform(s.rng, 'oversight') < ALIGNMENT_INCIDENT_RECUR_P_WEEK * (o.risk / ALIGNMENT_INCIDENT_RISK)) {
    triggerIncident(s, used);
  }
}

// ============================================================================
// M5 地基：52 周窗口与对齐临界（见文件头）
// ============================================================================

/**
 * 记一天的看不住占比 share（0–1）：写 exposureShare；周首那天把当周的格清零，每天往当周的格加 share / 7（一周下来就是周平均）；
 * 周末（世界层周步那天，isWorldStepDay）重新求和 52 格（不做滚动加减，免得浮点漂移），用 和 / 52 更新 worstYearShare。
 * 开局不满 52 周时没到的周按 0 计（它们是第一个完整窗口的子集，不会抬高最大值）。stepOversight 每天调一次；热路径不分配内存。
 */
export function recordExposureWeek(s: GameState, share: number): void {
  const o = s.oversight;
  const x = share > 0 ? (share < 1 ? share : 1) : 0;
  o.exposureShare = x;
  const w = o.exposureWeeks, n = w.length;
  const slot = Math.floor(s.day / DAYS_PER_WEEK) % n;
  if (s.day % DAYS_PER_WEEK === 0) w[slot] = 0;
  if (x > 0) w[slot] += x / DAYS_PER_WEEK;
  if (isWorldStepDay(s.day)) {
    const m = exposureWindowMean(s);
    if (m > o.worstYearShare) o.worstYearShare = m;
  }
}

/** 52 周窗口的均值（逐格求和 / 格数）；界面“最近 12 个月无人看管”与 I-13 用。 */
export function exposureWindowMean(s: Readonly<GameState>): number {
  const w = s.oversight.exposureWeeks;
  let sum = 0;
  for (let i = 0; i < w.length; i++) sum += w[i];
  const m = sum / w.length;
  return m < 1 ? m : 1;
}

/** 'alignmentBrink' 决策的处理（地基：桩，接受任何已有选项、不改状态；D5 实现 D5b 3.3.3 的三个选项）。 */
export function resolveAlignmentBrinkDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}

/** 'alignmentIncident' 决策的处理（d.ref = 出事的业务域，或 'jobsToGrok'）。 */
export function resolveOversightDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  const o = s.oversight;
  const drop = (x: number): void => { o.risk = Math.max(0, o.risk - x); };
  switch (optionId) {
    case 'revoke': {
      if (d.ref === 'jobsToGrok') {
        o.jobsToGrok.share = 0;
        o.jobsToGrok.appliedDay = s.day;
        drop(INCIDENT_REVOKE_RISK_DROP);
        logEvent(s, 'oversight', '收回交给 Grok 的岗位：份额归零，交还人工', 'info');
        return { ok: true };
      }
      const dom = d.ref !== null && (DELEGATION_DOMAINS as readonly string[]).includes(d.ref) ? (d.ref as DelegationDomain) : null;
      if (dom !== null) {
        const dl = o.delegations[dom];
        dl.autonomy = 0;
        dl.sinceDay = null;
      }
      drop(INCIDENT_REVOKE_RISK_DROP);
      logEvent(s, 'oversight', dom !== null ? `收回委托：「${DELEGATION_DOMAIN_LABELS[dom]}」交还人工` : '收回委托', 'info');
      return { ok: true };
    }
    case 'expand': {
      const cost = auditCostUsd(s);
      if (cost > 0 && !trySpendExact(s, 'spacex', cost, 'opex')) {
        return { ok: false, code: 'insufficientFunds', message: `现金不够，紧急审计要约 ${formatUsdZh(cost)}` };
      }
      const topUp = governanceTopUpUsd(s);
      o.governanceUsdPerYear += topUp;
      drop(INCIDENT_AUDIT_RISK_DROP);
      logEvent(s, 'oversight', `紧急审计花了 ${formatUsdZh(cost)}` + (topUp > 0 ? `，治理团队预算提高到每年 ${formatUsdZh(o.governanceUsdPerYear)}` : ''), 'info');
      return { ok: true };
    }
    case 'throttle': {
      if (o.researchThrottle > INCIDENT_THROTTLE_TO) o.researchThrottle = INCIDENT_THROTTLE_TO;
      drop(INCIDENT_THROTTLE_RISK_DROP);
      logEvent(s, 'oversight', `自动研究限速到 ${pct(o.researchThrottle)}`, 'info');
      return { ok: true };
    }
    case 'continue':
      return { ok: true };
    default:
      return { ok: false, code: 'invalid', message: '没有这个选项' };
  }
}

/** setDelegation / setOversightBudget / setResearchThrottle / setJobsToGrok 的业务校验与存取。 */
export function handleOversightAction(s: GameState, a: OversightAction): ActionResult {
  const o = s.oversight;
  switch (a.type) {
    case 'setDelegation': {
      const closed = domainUnavailableReason(s, a.domain);
      if (a.autonomy > 0 && closed !== null) return { ok: false, code: 'blocked', message: closed };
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
    case 'setJobsToGrok': {
      // 调高要过门槛（jobsToGrokBlockedReason）；调低、归零总是允许。份额没变时什么都不写。
      const j = o.jobsToGrok;
      if (a.share > j.share) {
        const why = jobsToGrokBlockedReason(s);
        if (why !== null) return { ok: false, code: 'blocked', message: why };
      }
      if (a.share !== j.share) { j.share = a.share; j.appliedDay = s.day; }
      return { ok: true };
    }
  }
}
