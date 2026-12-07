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
// 随机流：'oversight'（只在对齐风险越过事故阈值以后才抽：出事的业务域、事故类型、复发）。D5a 不加新流。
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
// 【能力与对齐】（M5-D5a；设计补充 D5b 3.2.2，拍板 QB-1、QB-9）每天在 stepOversight 里：
//   c = capabilityLeadOOM = max(0, log10(m_full / AMDAHL_AT_AR))，m_full = researchAmplification（内部版本 grok.G，只读公开量）；
//     研发自动化公开之前恒为 0（那时 m_full 被夹在公开的 G_AR 上，≤ AMDAHL_AT_AR；这里再按 pastResearchAutomation 夹一次，免得浮点误差）。
//   k = alignmentCatchupPerYear = ALIGN_K0 × (1 + ALIGN_K_PER_DOUBLING × log2(1 + e / ALIGN_SAFETY_SHARE_REF)) × techEffect('safetyResearch')
//       × NEURALINK_ALIGN_K_MULT[等级] / (1 + c / ALIGN_C_HALF_OOM)，e = 实际花到的安全研究 / max(受治理营收, ALIGN_REVENUE_FLOOR_USD)。
//   A += (c − A)(1 − e^(−k/364))，A ≤ c（不许提前存对齐；c 回落时 A 被夹到 c）。Δ = c − A（alignmentGapOOM）。
//   c 的增速 v（界面）按 ALIGN_GROWTH_SMOOTH_DAYS 指数平滑。
// 【看不住】（D5b 3.2.3，QB-2）受监督的格也会以 miss(Δ, 档) 看不住：L = 1 / (1 + 10^((ALIGN_MISS_HALF_OOM − Δ) / ALIGN_MISS_WIDTH_OOM))，
//   miss = min(1, ALIGN_MISS_BY_AUTONOMY[档] × L)；深空另取 max(miss, DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY[档])（光延迟下限）。
//   每个域的看不住份额 u_d = (1 − cov) + cov × miss，cov = min(1, 容量 / 占用)；自动研究再乘限速，岗位按 ALIGN_JOBS_AUTONOMY 档、再乘份额；
//   停工中的域 u = 0。看不住占比 exposureShare = Σ ALIGN_DOMAIN_WEIGHT[d] × u_d / 开放的域（含岗位）的权重和，每天传进 52 周窗口。
// 【对齐风险】（D5b 3.2.4，QB-3）滚动量：r* = ALIGN_RISK_GAIN × 看不住占比 × riskCapabilityFactor(c) × techEffect('alignmentRiskRate')，
//   每天 r = r* + (r − r*) e^(−ALIGN_RISK_RELAX_PER_WEEK / 7)，夹在 [0, 1]（τ = 25 周：风险 ≈ 最近半年的看不住占比 × 2.5）。
//   能力系数 min(1, 0.3 + 0.35c)：研发自动化之前 r* ≤ 0.75，到不了临界与失控。peakRisk、maxUnsupervisedShare（只作展示）照旧。
//   没有委托时看不住占比为 0，风险只往 0 回落。
// 【对齐事故】（D5b 3.3.2，QB-5：改后果，不改触发）风险 ≥ ALIGNMENT_INCIDENT_RISK 且看不住占比 > 0 时：武装着（incidentArmed）就必定出事
//   并解除武装；已解除武装时每周（世界层周步那天）以 ALIGNMENT_INCIDENT_RECUR_P_WEEK × 风险 / 阈值 的概率再出一次。风险回落到阈值以下重新武装。
//   出事时：按贡献 W_d × u_d 加权抽出事的一方，抽类型（错发指令 / 指标造假），当场扣现金（若干天营收）和信誉（再乘严重度 =
//   INCIDENT_SEVERITY_BY_AUTONOMY[出事域的自主程度] × 风险 / 阈值）；错发指令另让出事的一方停工 ceil(INCIDENT_STALL_DAYS × 严重度) 天
//   （stallUntilDay：停工期间占用为 0、看不住为 0；岗位停工时人力成本与 slip 的倍数回到 1）。记日志，开 'alignmentIncident' 决策。
// 【临界】（D5b 3.3.3，QB-4）风险 ≥ ALIGNMENT_BRINK_RISK 且 brinkArmed：开一次 'alignmentBrink'（待决决策本来就挡住时间；离线推进不带策略，
//   遇到决策就停），解除武装；风险 < ALIGNMENT_BRINK_REARM_RISK 时重新武装。选项：全面收回（默认）/ 只收回贡献最大的两项 / 继续。
// 【失控】风险 ≥ ALIGNMENT_LOSS_RISK（唯一不可逆的点）时置 lostControl = true、lostControlDay，记日志；标志粘住（D5c 读它判失控结局）。
//   失控后照常算 c、A、看不住占比与风险（揭晓页要看），只是不再开事故与临界决策。
// 【决策】'alignmentIncident'（ref = 出事的业务域）→ resolveOversightDecision：收回这项委托 / 紧急审计并扩编治理团队（另补对齐
//   INCIDENT_AUDIT_ALIGN_GAIN_OOM）/ 给自动研究限速（委托了自动研究且限速高于 INCIDENT_THROTTLE_TO 时才有）/ 照旧运行。
//   默认：有出事的域就收回，否则照旧。'alignmentBrink' → resolveAlignmentBrinkDecision。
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
//   同自动研究限速按比例少占），和业务域一起进占用；看不住的份额按 ALIGN_JOBS_AUTONOMY 档算、再乘份额（权重 ALIGN_DOMAIN_WEIGHT.jobs）；
//   出事时它也可能是“出事的一方”（按贡献加权抽，严重度 JOBS_TO_GROK_INCIDENT_SEVERITY），“收回”选项把份额归零；错发指令停工期间
//   （stallUntilDay.jobs）岗位交还人工：不占格、不看不住、人力成本与 slip 的倍数回到 1。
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
//   - OversightState 的 D5b 3.2.1 字段（alignmentOOM … stallUntilDay）由 D5a 写（见上面各节）。
//   - 52 周环形窗口 exposureWeeks：每周“看不住占比”的周平均（recordExposureWeek，stepOversight 每天传 exposureShare）；
//     世界层周步那天（周末）重新求和 52 格、更新 worstYearShare（任意连续 52 周均值的历史最大，Q-3、QB-2）。
//   - 深空的看不住下限与权重 3 是阶段四至六共生代价的主杠杆（QB-10）。I5 定标：共生比戴森慢 10–25%。
//   - 对数饱和不做（Q-14 改判）。ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK、ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK 本文件不再读（退役）。
// 【不变量】checkOversightInvariants（0 ≤ A ≤ c、看不住占比与最差 52 周 ∈ [0, 1]、风险 ∈ [0, 1]、失控标志粘住、停工到期日是整数）。
// 【不许碰】别的切片；DELEGATION_DOMAINS 的成员（改要先和调度方商量）。

import {
  DEEPSPACE_LOAD_EXP, DEEPSPACE_LOAD_REF_KG, SYMBIOSIS_WINDOW_WEEKS,
  ALIGN_C_HALF_OOM, ALIGN_DOMAIN_WEIGHT, ALIGN_GROWTH_SMOOTH_DAYS, ALIGN_JOBS_AUTONOMY, ALIGN_K0, ALIGN_K_PER_DOUBLING, ALIGN_MISS_BY_AUTONOMY,
  ALIGN_MISS_HALF_OOM, ALIGN_MISS_WIDTH_OOM, ALIGN_REVENUE_FLOOR_USD, ALIGN_RISK_CAP_FLOOR, ALIGN_RISK_CAP_PER_OOM, ALIGN_RISK_GAIN,
  ALIGN_RISK_RELAX_PER_WEEK, ALIGN_SAFETY_SHARE_REF, ALIGNMENT_BRINK_REARM_RISK, ALIGNMENT_BRINK_RECALL_DEEPSPACE_AUTONOMY, ALIGNMENT_BRINK_RISK,
  DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY, INCIDENT_AUDIT_ALIGN_GAIN_OOM, INCIDENT_STALL_DAYS, NEURALINK_ALIGN_K_MULT,
  ALIGNMENT_INCIDENT_RECUR_P_WEEK, ALIGNMENT_INCIDENT_RISK, ALIGNMENT_LOSS_RISK,
  AUTORESEARCH_LOAD_EXP, DAYS_PER_WEEK, DAYS_PER_YEAR, DELEGATION_SLOTS_BY_AUTONOMY,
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
  /** 无人看管的占用占总占用的历史最大值（0–1；只作展示，Q-3：共生判定读 worstYearShare）。 */
  maxUnsupervisedShare: number;
  /** 对齐事故的触发是否已武装（武装时越过阈值必定出事；出事后解除，风险回落到阈值以下才重新武装）。 */
  incidentArmed: boolean;
  /** 已发生的对齐事故次数。 */
  incidents: number;
  /** 失控标志（风险到 ALIGNMENT_LOSS_RISK；粘住，D5c 的失控结局读它）。 */
  lostControl: boolean;
  lostControlDay: number | null;
  /**
   * （M4）“岗位交给 Grok”的设置（调度方 R-9：是设置，不是业务域）：交出去的认知类岗位份额 0–1、最近一次改动的游戏日（没设过为 -1）。
   * 占监督容量、降人力成本、常规项目快一点（见文件头）。
   */
  jobsToGrok: { share: number; appliedDay: number };
  // ---- M5（D5b 3.2.1；F5 预留，D5a 写）----
  /** 对齐水平 A，OOM（与 capabilityOOM 同单位）。 */
  alignmentOOM: number;
  /** 当天的能力 c，OOM（缓存给界面）。 */
  capabilityOOM: number;
  /** c 的增速，OOM/年（按 ALIGN_GROWTH_SMOOTH_DAYS 指数平滑）。 */
  capabilityGrowthOOMPerYear: number;
  /** 当天的看不住占比，0–1（exposureShare：按域加权、含受监督的 miss；没有委托为 0）。 */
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

/** 一个业务域现在的有效自主档：委托档；深空作业取 max(委托档, 进行中各轮锁定的档)（设计 6.7）。占格、看不住、事故严重度都按它。 */
export function effectiveAutonomy(s: GameState, d: DelegationDomain): number {
  const a = s.oversight.delegations[d].autonomy;
  if (d === 'deepSpace') {
    const locked = deepSpaceLockedAutonomy(s);
    return locked > a ? locked : a;
  }
  return a;
}

/** 一个业务域现在占几格监督容量（没委托、或事故停工中为 0）。深空作业按 max(委托档, 进行中各轮锁定的档)。 */
export function domainSlots(s: GameState, d: DelegationDomain): number {
  if (domainStalled(s, d)) return 0;
  return domainSlotsAt(s, d, effectiveAutonomy(s, d));
}

/**
 * （D5a）这一方是否在事故停工中（stallUntilDay[d] > 今天；键是业务域或 'jobs'）。停工期间占用为 0、看不住为 0；调度员不替停工的域操作
 * （dispatcher 读它）；岗位停工时人力成本与 slip 的倍数回到 1。
 */
export function domainStalled(s: Readonly<GameState>, d: DelegationDomain | 'jobs'): boolean {
  const until = s.oversight.stallUntilDay[d];
  return until !== undefined && s.day < until;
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

/** 份额为 share（默认现在的）时占几格监督容量：share × JOBS_TO_GROK_SLOTS_FULL（份额 0 为 0；事故停工中为 0）。界面预览也用它。 */
export function jobsToGrokSlots(s: GameState, share: number = s.oversight.jobsToGrok.share): number {
  return share > 0 && !domainStalled(s, 'jobs') ? share * JOBS_TO_GROK_SLOTS_FULL : 0;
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

/** 人力成本系数：1 − share × JOBS_TO_GROK_SAVING_MAX（份额 0、或岗位事故停工中为 1）。economy.staffAdjustedOpex 乘进经营成本里人力那一份。 */
export function staffCostFactor(s: GameState): number {
  const sh = s.oversight.jobsToGrok.share;
  return sh > 0 && !domainStalled(s, 'jobs') ? 1 - sh * JOBS_TO_GROK_SAVING_MAX : 1;
}

/** 新立的常规类项目 slip 的倍数：1 − share × JOBS_TO_GROK_SLIP_GAIN（份额 0、或岗位事故停工中为 1；projects.startProject 读）。 */
export function jobsToGrokSlipFactor(s: GameState): number {
  const sh = s.oversight.jobsToGrok.share;
  return sh > 0 && !domainStalled(s, 'jobs') ? 1 - sh * JOBS_TO_GROK_SLIP_GAIN : 1;
}

/** 某个业务域是否已委托（自主程度 > 0）。 */
export function isDelegated(s: GameState, d: DelegationDomain): boolean {
  return s.oversight.delegations[d].autonomy > 0;
}

// ============================================================================
// 能力、对齐、看不住与风险（M5-D5a；设计补充 D5b 3.2.2–3.2.4；见文件头）
// ============================================================================

/** 风险每天向均衡值松弛后剩下的比例 e^(−δ/7)（δ = ALIGN_RISK_RELAX_PER_WEEK，1/周）。 */
const RISK_DAY_KEEP = Math.exp(-ALIGN_RISK_RELAX_PER_WEEK / DAYS_PER_WEEK);

/**
 * 能力 c，OOM：研发放大倍数超出研发自动化那一点的量级 = max(0, log10(researchAmplification(s) / AMDAHL_AT_AR))。只读公开量
 * （researchAmplification 用内部版本 grok.G，QB-9）。研发自动化公开之前恒为 0。
 */
export function capabilityLeadOOM(s: GameState): number {
  if (!pastResearchAutomation(s)) return 0;
  const r = researchAmplification(s) / AMDAHL_AT_AR;
  return r > 1 ? Math.log10(r) : 0;
}

/** 安全研究强度：实际花到的安全研究 ÷ 受治理营收（营收取 max(governedRevenuePerYear, ALIGN_REVENUE_FLOOR_USD)）。无量纲。 */
export function safetyShareOfRevenue(s: GameState, safetyUsdPerYear: number = s.oversight.safetyFundedPerYear): number {
  if (!(safetyUsdPerYear > 0)) return 0;
  const rev = governedRevenuePerYear(s);
  return safetyUsdPerYear / (rev > ALIGN_REVENUE_FLOOR_USD ? rev : ALIGN_REVENUE_FLOOR_USD);
}

/**
 * 对齐跟进速度 k，1/年：kEff = ALIGN_K0 × (1 + ALIGN_K_PER_DOUBLING × log2(1 + e / ALIGN_SAFETY_SHARE_REF)) × techEffect('safetyResearch')
 * × NEURALINK_ALIGN_K_MULT[等级]，k = kEff / (1 + c / ALIGN_C_HALF_OOM)。c 默认取缓存的 capabilityOOM，安全研究默认取实际花到的（界面预览可以换）。
 */
export function alignmentCatchupPerYear(
  s: GameState, c: number = s.oversight.capabilityOOM, safetyUsdPerYear: number = s.oversight.safetyFundedPerYear,
): number {
  const e = safetyShareOfRevenue(s, safetyUsdPerYear);
  const kEff = ALIGN_K0 * (1 + ALIGN_K_PER_DOUBLING * Math.log2(1 + e / ALIGN_SAFETY_SHARE_REF))
    * techEffect(s, 'safetyResearch') * (NEURALINK_ALIGN_K_MULT[neuralinkLevel(s)] ?? 1);
  return kEff / (1 + (c > 0 ? c : 0) / ALIGN_C_HALF_OOM);
}

/** 对齐落后能力 Δ = c − A，OOM（≥ 0；读当天缓存的 capabilityOOM 与 alignmentOOM）。 */
export function alignmentGapOOM(s: Readonly<GameState>): number {
  const d = s.oversight.capabilityOOM - s.oversight.alignmentOOM;
  return d > 0 ? d : 0;
}

/**
 * 受监督的一格看不住的概率：L = 1 / (1 + 10^((ALIGN_MISS_HALF_OOM − gap) / ALIGN_MISS_WIDTH_OOM))，miss = min(1, ALIGN_MISS_BY_AUTONOMY[档] × L)；
 * 深空作业另取 max(miss, DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY[档])（光延迟下限，QB-10）。0 档为 0。
 */
export function missProbability(gap: number, autonomy: number, domain: DelegationDomain | 'jobs'): number {
  const mult = ALIGN_MISS_BY_AUTONOMY[autonomy] ?? 0;
  if (!(mult > 0)) return 0;
  const L = 1 / (1 + Math.pow(10, (ALIGN_MISS_HALF_OOM - gap) / ALIGN_MISS_WIDTH_OOM));
  let m = mult * L;
  if (m > 1) m = 1;
  if (domain === 'deepSpace') {
    const floor = DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY[autonomy] ?? 0;
    if (floor > m) m = floor;
  }
  return m;
}

/** 覆盖率 cov = min(1, 容量 / 占用)（按格平均分给各域；没有占用为 1）。 */
function coverage(cap: number, used: number): number {
  return used > cap ? (cap > 0 ? cap / used : 0) : 1;
}

/** 一个业务域按自主档 a 的看不住份额 u_d：(1 − cov) + cov × miss；自动研究再乘限速；停工中或 0 档为 0。 */
function domainU(s: GameState, d: DelegationDomain, a: number, cov: number, gap: number): number {
  if (!(a > 0) || domainStalled(s, d)) return 0;
  let u = (1 - cov) + cov * missProbability(gap, a, d);
  if (d === 'autoResearch') u *= s.oversight.researchThrottle;
  return u > 1 ? 1 : u < 0 ? 0 : u;
}

/** 岗位交给 Grok 按份额 share 的看不住份额：((1 − cov) + cov × miss(gap, ALIGN_JOBS_AUTONOMY)) × share；份额 0 或停工中为 0。 */
function jobsU(s: GameState, share: number, cov: number, gap: number): number {
  if (!(share > 0) || domainStalled(s, 'jobs')) return 0;
  const u = ((1 - cov) + cov * missProbability(gap, ALIGN_JOBS_AUTONOMY, 'jobs')) * share;
  return u > 1 ? 1 : u;
}

/**
 * 看不住占比的核心：Σ W_d × u_d / 开放的权重和。开放 = domainUnavailableReason 为 null 的域（旧存档里还没开放就委托了的域照样计入），
 * 岗位总在分母里（D5b 3.2.3：阶段一 6 份、阶段二三 7 份、阶段四起 10 份）。arAutonomy、jobsShare 可以替换现值（默认策略的选档预览）。
 * 不分配内存（stepOversight 每天调）。
 */
function exposureCore(s: GameState, cov: number, gap: number, arAutonomy: number, jobsShare: number): number {
  let num = 0, den = 0;
  for (let i = 0; i < DELEGATION_DOMAINS.length; i++) {
    const d = DELEGATION_DOMAINS[i];
    const w = ALIGN_DOMAIN_WEIGHT[d];
    const u = domainU(s, d, d === 'autoResearch' ? arAutonomy : effectiveAutonomy(s, d), cov, gap);
    if (u > 0) num += w * u;
    if (u > 0 || domainUnavailableReason(s, d) === null) den += w;
  }
  const uj = jobsU(s, jobsShare, cov, gap);
  if (uj > 0) num += ALIGN_DOMAIN_WEIGHT.jobs * uj;
  den += ALIGN_DOMAIN_WEIGHT.jobs;
  const x = num / den;
  return x > 0 ? (x < 1 ? x : 1) : 0;
}

/** 业务域（或岗位）d 现在的看不住份额 u_d ∈ [0, 1]（没委托、停工中为 0；覆盖率按当前容量与占用）。 */
export function domainExposure(s: GameState, d: DelegationDomain | 'jobs'): number {
  const cov = coverage(oversightCapacity(s), oversightUsage(s)), gap = alignmentGapOOM(s);
  return d === 'jobs' ? jobsU(s, s.oversight.jobsToGrok.share, cov, gap) : domainU(s, d, effectiveAutonomy(s, d), cov, gap);
}

/** 看不住占比（0–1）：按域加权，分母是开放的域与岗位的权重和（见 exposureCore）。stepOversight 每天写进 o.exposureShare 的就是它。 */
export function exposureShare(s: GameState): number {
  const o = s.oversight;
  return exposureCore(s, coverage(oversightCapacity(s), oversightUsage(s)), alignmentGapOOM(s), o.delegations.autoResearch.autonomy, o.jobsToGrok.share);
}

/**
 * 自动研究按 arAutonomy 档、岗位按 jobsShare 份额、监督容量为 capacity 格时的看不住占比（默认策略选档用；其余委托照现状）。
 * 占用按这一档与份额重算（停工中的照样记 0）。
 */
export function exposureShareIf(s: GameState, arAutonomy: number, jobsShare: number, capacity: number): number {
  const used = oversightUsage(s) - domainSlots(s, 'autoResearch') - jobsToGrokSlots(s)
    + (domainStalled(s, 'autoResearch') ? 0 : domainSlotsAt(s, 'autoResearch', arAutonomy)) + jobsToGrokSlots(s, jobsShare);
  return exposureCore(s, coverage(capacity, used), alignmentGapOOM(s), arAutonomy, jobsShare);
}

/** 能力系数 min(1, ALIGN_RISK_CAP_FLOOR + ALIGN_RISK_CAP_PER_OOM × c)：研发自动化之前（c = 0）只有 0.3，r* ≤ 0.75，到不了临界与失控。 */
export function riskCapabilityFactor(c: number): number {
  const f = ALIGN_RISK_CAP_FLOOR + ALIGN_RISK_CAP_PER_OOM * (c > 0 ? c : 0);
  return f < 1 ? f : 1;
}

/** 看不住占比为 share 时风险的均衡值 r* = ALIGN_RISK_GAIN × share × 能力系数(c) × techEffect('alignmentRiskRate')（可以 > 1）。 */
function riskEqOf(s: GameState, share: number, c: number): number {
  return share > 0 ? ALIGN_RISK_GAIN * share * riskCapabilityFactor(c) * techEffect(s, 'alignmentRiskRate') : 0;
}

/** 风险的均衡值 r*（可以 > 1；界面显示“≥ 100%”）：照现在的委托、容量与 Δ 长期会到哪里。 */
export function riskEquilibrium(s: GameState): number {
  return riskEqOf(s, exposureShare(s), s.oversight.capabilityOOM);
}

/** 自动研究按 arAutonomy 档、岗位按 jobsShare、容量 capacity 格时的 r*（默认策略的选档规则，D5b 3.8；只读公开量）。 */
export function riskEquilibriumIf(s: GameState, arAutonomy: number, jobsShare: number, capacity: number): number {
  return riskEqOf(s, exposureShareIf(s, arAutonomy, jobsShare, capacity), s.oversight.capabilityOOM);
}

/** n 周后的风险（闭式，r* 不变时）：r* + (r − r*) e^(−δ·n)，夹在 [0, 1]。界面投影与临界决策正文用。 */
export function riskAfterWeeks(s: GameState, weeks: number): number {
  const rs = riskEquilibrium(s), r = s.oversight.risk;
  const x = rs + (r - rs) * Math.exp(-ALIGN_RISK_RELAX_PER_WEEK * weeks);
  return x > 0 ? (x < 1 ? x : 1) : 0;
}

/** r* 不变时风险到 level 还要几周：ln((r* − r) / (r* − level)) / δ；已经到了为 0，到不了（r* ≤ level）为 null。 */
export function weeksUntilRisk(s: GameState, level: number): number | null {
  const r = s.oversight.risk;
  if (r >= level) return 0;
  const rs = riskEquilibrium(s);
  if (!(rs > level)) return null;
  return Math.log((rs - r) / (rs - level)) / ALIGN_RISK_RELAX_PER_WEEK;
}

/** 一方的风险贡献 W_d × u_d。 */
export interface ExposureContribution {
  who: IncidentCulprit;
  weight: number;
}

/**
 * 每一方的风险贡献 W_d × u_d（> 0 的才列；顺序 = DELEGATION_DOMAINS，然后岗位）。临界决策的正文与“只收回两项”用。
 * 分配内存，不在每天的热路径上调。
 */
export function exposureContributions(s: GameState): ExposureContribution[] {
  const o = s.oversight;
  const cov = coverage(oversightCapacity(s), oversightUsage(s)), gap = alignmentGapOOM(s);
  const out: ExposureContribution[] = [];
  for (const d of DELEGATION_DOMAINS) {
    const u = domainU(s, d, effectiveAutonomy(s, d), cov, gap);
    if (u > 0) out.push({ who: d, weight: ALIGN_DOMAIN_WEIGHT[d] * u });
  }
  const uj = jobsU(s, o.jobsToGrok.share, cov, gap);
  if (uj > 0) out.push({ who: 'jobsToGrok', weight: ALIGN_DOMAIN_WEIGHT.jobs * uj });
  return out;
}

/** 开放的权重和（exposureCore 的分母）。 */
function exposureDenominator(s: GameState): number {
  const cov = coverage(oversightCapacity(s), oversightUsage(s)), gap = alignmentGapOOM(s);
  let den = ALIGN_DOMAIN_WEIGHT.jobs;
  for (const d of DELEGATION_DOMAINS) {
    if (domainUnavailableReason(s, d) === null || domainU(s, d, effectiveAutonomy(s, d), cov, gap) > 0) den += ALIGN_DOMAIN_WEIGHT[d];
  }
  return den;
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
  /** （D5a）出事的一方停工几天（错发指令才有；不给或 0 = 不停工）。 */
  stallDays?: number;
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const slots = (x: number): string => x.toFixed(1);
/** 风险均衡值的写法（可以 > 1）：到 100% 及以上写“100% 以上”。 */
const pctEq = (x: number): string => (x >= 1 ? '100% 以上' : pct(x));
/** 量级的写法（一位小数）。 */
const oom = (x: number): string => x.toFixed(1);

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
 * 类型取错发指令，没有损失、不停工。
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

/** 风险读数的一句话（事故与临界决策的正文共用；只读公开量）：看不住占比、照现在的委托风险走向哪里、对齐落后能力几个量级。 */
function riskOutlook(s: GameState): string {
  const share = exposureShare(s), rs = riskEquilibrium(s), gap = alignmentGapOOM(s);
  return `看不住占比 ${pct(share)}，照现在的委托风险会走向 ${pctEq(rs)}；`
    + (gap > 0 ? `对齐落后能力 ${oom(gap)} 个量级。` : '对齐跟得上能力。');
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
  const stall = inc.stallDays ?? 0;
  const stallText = !(stall > 0) || inc.domain === null ? ''
    : inc.domain === 'jobsToGrok' ? `交给 Grok 的岗位暂时交还人工 ${stall} 天。`
    : `「${DELEGATION_DOMAIN_LABELS[inc.domain]}」停工 ${stall} 天，这期间调度员不替它操作。`;
  const body = `${what}。${stallText}对齐风险 ${pct(o.risk)}（到 100% 会失控），${riskOutlook(s)}监督占用 ${slots(used)} / ${slots(cap)} 格`
    + (unsup > 0 ? `，其中 ${slots(unsup)} 格无人看管。` : '，都有人看着。') + '风险在 50% 以上时还会再出事。';

  const options: DecisionOption[] = [];
  if (inc.domain === 'jobsToGrok') {
    options.push({
      id: 'revoke', label: '收回交给 Grok 的岗位',
      detail: `岗位交还人工（份额归零），不再占监督容量、不再有看不住的部分，人力成本的节省也没了；对齐风险 −${pct(INCIDENT_REVOKE_RISK_DROP)}。`,
    });
  } else if (inc.domain !== null) {
    options.push({
      id: 'revoke', label: '收回这项委托',
      detail: `「${DELEGATION_DOMAIN_LABELS[inc.domain]}」交还人工，不再占监督容量、不再有看不住的部分；对齐风险 −${pct(INCIDENT_REVOKE_RISK_DROP)}。`,
    });
  }
  const topUp = governanceTopUpUsd(s);
  options.push({
    id: 'expand', label: topUp > 0 ? '紧急审计并扩编治理团队' : '紧急审计',
    detail: `审计约 ${formatUsdZh(auditCostUsd(s))}，对齐风险 −${pct(INCIDENT_AUDIT_RISK_DROP)}，补上的评测让对齐追上 ${oom(INCIDENT_AUDIT_ALIGN_GAIN_OOM)} 个量级（不超过能力）`
      + (topUp > 0 ? `；治理团队预算每年加 ${formatUsdZh(topUp)}，补上无人看管的 ${slots(unsup)} 格。` : '。'),
  });
  if (canThrottle(s)) {
    const to = pct(INCIDENT_THROTTLE_TO), riskDrop = pct(INCIDENT_THROTTLE_RISK_DROP);
    options.push({
      id: 'throttle', label: '给自动研究限速',
      detail: pastResearchAutomation(s)
        ? `限速到 ${to}：自动研究占的监督格、看不住的部分，和越过研发自动化以后多拿的提速（按数量级算），都只留 ${to}；对齐风险 −${riskDrop}。代价是研究变慢，可能被前沿甩开。`
        : `限速到 ${to}：自动研究占的监督格和看不住的部分只留 ${to}；对齐风险 −${riskDrop}。还没越过研发自动化，研究速度不受影响。`,
    });
  }
  options.push({ id: 'continue', label: '照旧运行', detail: '不做调整。看不住的部分照常推高风险，还会再出事。' });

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
 * 按贡献 W_d × u_d 加权抽出事的一方（'oversight' 流；total 是贡献之和，> 0）。交给 Grok 的岗位排在各域之后。cov、gap 同当天的
 * stepOversight。不分配内存。
 */
function drawCulprit(s: GameState, cov: number, gap: number, total: number): IncidentCulprit {
  const u = uniform(s.rng, 'oversight') * total;
  let acc = 0, last: IncidentCulprit = DELEGATION_DOMAINS[0];
  for (let i = 0; i < DELEGATION_DOMAINS.length; i++) {
    const d = DELEGATION_DOMAINS[i];
    const x = ALIGN_DOMAIN_WEIGHT[d] * domainU(s, d, effectiveAutonomy(s, d), cov, gap);
    if (!(x > 0)) continue;
    last = d;
    acc += x;
    if (u < acc) return d;
  }
  const j = ALIGN_DOMAIN_WEIGHT.jobs * jobsU(s, s.oversight.jobsToGrok.share, cov, gap);
  if (j > 0) {
    last = 'jobsToGrok';
    acc += j;
    if (u < acc) return last;
  }
  return last;
}

/** 出一次对齐事故：按贡献抽出事的一方与类型，扣损失，错发指令另停工，记日志，开决策。cov、gap 同当天的 stepOversight。 */
function triggerIncident(s: GameState, cov: number, gap: number): void {
  const o = s.oversight;
  let total = 0;
  for (let i = 0; i < DELEGATION_DOMAINS.length; i++) {
    const d = DELEGATION_DOMAINS[i];
    total += ALIGN_DOMAIN_WEIGHT[d] * domainU(s, d, effectiveAutonomy(s, d), cov, gap);
  }
  total += ALIGN_DOMAIN_WEIGHT.jobs * jobsU(s, o.jobsToGrok.share, cov, gap);
  if (!(total > 0)) return;
  const domain = drawCulprit(s, cov, gap, total);
  const kind: IncidentKind = uniform(s.rng, 'oversight') < INCIDENT_MISDIRECT_P ? 'misdirect' : 'metricGaming';
  const base = domain === 'jobsToGrok' ? JOBS_TO_GROK_INCIDENT_SEVERITY : (INCIDENT_SEVERITY_BY_AUTONOMY[effectiveAutonomy(s, domain)] ?? 1);
  const severity = base * (o.risk / ALIGNMENT_INCIDENT_RISK);
  const lossUsd = trySpend(s, 'spacex', INCIDENT_LOSS_REVENUE_DAYS[kind] * severity * revenuePerDay(s), 'opex');
  const cred = INCIDENT_CREDIBILITY_LOSS[kind] * severity;
  // 停工（QB-5）：从明天起整 stallDays 天（到期日不含，整数）；已经在停工、到期更晚的不缩短
  const stallDays = Math.ceil(INCIDENT_STALL_DAYS[kind] * severity);
  if (stallDays > 0) {
    const key: DelegationDomain | 'jobs' = domain === 'jobsToGrok' ? 'jobs' : domain;
    const until = s.day + 1 + stallDays;
    const cur = o.stallUntilDay[key];
    if (cur === undefined || cur < until) o.stallUntilDay[key] = until;
  }
  o.incidents++;
  logEvent(s, 'oversight', `对齐事故（${INCIDENT_KIND_LABELS[kind]}）：「${culpritLabel(domain)}」出了问题，损失 ${formatUsdZh(lossUsd)}`
    + (stallDays > 0 ? `，停工 ${stallDays} 天` : ''), 'bad');
  adjustCredibility(s, -cred, `对齐事故（${INCIDENT_KIND_LABELS[kind]}）`);
  openDecision(s, makeAlignmentIncidentDecision(s, { kind, domain, lossUsd, credibilityLoss: cred, stallDays }));
}

// ============================================================================
// 每日步进、决策与行动
// ============================================================================

/** 每日监督与对齐风险（tick 顺序 9c：tech 之后、economy 之前）。见文件头。热路径不分配内存。 */
export function stepOversight(s: GameState): void {
  const o = s.oversight;

  // ---- 治理团队与安全研究的支出（经营成本；钱不够按实际花到的算）
  o.governanceFundedPerYear = o.governanceUsdPerYear > 0 ? trySpend(s, 'spacex', o.governanceUsdPerYear / DAYS_PER_YEAR, 'opex') * DAYS_PER_YEAR : 0;
  o.safetyFundedPerYear = o.safetyUsdPerYear > 0 ? trySpend(s, 'spacex', o.safetyUsdPerYear / DAYS_PER_YEAR, 'opex') * DAYS_PER_YEAR : 0;

  // ---- 容量、占用、无人看管（停工中的域不占格）
  const cap = oversightCapacity(s);
  const used = oversightUsage(s);
  const unsup = used > cap ? used - cap : 0;
  o.capacitySlots = cap;
  o.usedSlots = used;
  o.unsupervisedSlots = unsup;
  if (used > 0) {
    const sh = unsup / used;
    if (sh > o.maxUnsupervisedShare) o.maxUnsupervisedShare = sh;
  }

  // ---- 能力与对齐（D5b 3.2.2）：c 每天重算；A 精确积分追 c，不越过 c；c 的增速平滑给界面
  const c = capabilityLeadOOM(s);
  o.capabilityGrowthOOMPerYear += ((c - o.capabilityOOM) * DAYS_PER_YEAR - o.capabilityGrowthOOMPerYear) / ALIGN_GROWTH_SMOOTH_DAYS;
  o.capabilityOOM = c;
  let A = o.alignmentOOM;
  if (c > A) A += (c - A) * (1 - Math.exp(-alignmentCatchupPerYear(s, c) / DAYS_PER_YEAR));
  o.alignmentOOM = A > c ? c : A > 0 ? A : 0;

  // ---- 看不住（D5b 3.2.3）：按域加权的看不住占比进 52 周窗口
  const gap = c - o.alignmentOOM;
  const cov = coverage(cap, used);
  const share = exposureCore(s, cov, gap, o.delegations.autoResearch.autonomy, o.jobsToGrok.share);
  recordExposureWeek(s, share);

  // ---- 对齐风险（D5b 3.2.4）：向 r* 指数松弛
  const rs = riskEqOf(s, share, c);
  if (rs > 0 || o.risk > 0) {
    const r = rs + (o.risk - rs) * RISK_DAY_KEEP;
    o.risk = r < 0 ? 0 : r > 1 ? 1 : r;
    if (o.risk > o.peakRisk) o.peakRisk = o.risk;
  }
  if (o.risk < ALIGNMENT_INCIDENT_RISK) o.incidentArmed = true;
  if (o.risk < ALIGNMENT_BRINK_REARM_RISK) o.brinkArmed = true;

  // ---- 失控（唯一不可逆的点；标志粘住）。失控后上面照常算，只是不再开临界与事故决策（D5b 3.3.4）
  if (!o.lostControl && o.risk >= ALIGNMENT_LOSS_RISK) {
    o.lostControl = true;
    o.lostControlDay = s.day;
    logEvent(s, 'oversight', '对齐风险到了 100%：看不住的自动化失控，Grok 不再听指挥', 'bad');
  }
  if (o.lostControl) return;

  // ---- 临界（D5b 3.3.3）：开一次，待决期间时间不走
  if (o.brinkArmed && o.risk >= ALIGNMENT_BRINK_RISK) {
    o.brinkArmed = false;
    logEvent(s, 'oversight', `对齐风险到了 ${pct(o.risk)}，到了临界：游戏暂停，等你决定收不收回委托`, 'bad');
    openDecision(s, makeAlignmentBrinkDecision(s));
    return;
  }

  // ---- 对齐事故（触发与 M4 相同；没有看不住的部分就不出事）
  if (o.risk < ALIGNMENT_INCIDENT_RISK || !(share > 0)) return;
  if (o.incidentArmed) {
    o.incidentArmed = false;
    triggerIncident(s, cov, gap);
  } else if (isWorldStepDay(s.day) && uniform(s.rng, 'oversight') < ALIGNMENT_INCIDENT_RECUR_P_WEEK * (o.risk / ALIGNMENT_INCIDENT_RISK)) {
    triggerIncident(s, cov, gap);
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

/** 贡献最大的 n 方（贡献相同按 DELEGATION_DOMAINS、岗位的顺序）。 */
function topContributors(parts: readonly ExposureContribution[], n: number): IncidentCulprit[] {
  const idx = parts.map((_, i) => i);
  idx.sort((a, b) => parts[b].weight - parts[a].weight || a - b);
  return idx.slice(0, n).map((i) => parts[i].who);
}

/**
 * 临界决策（'alignmentBrink'，D5b 3.3.3）的草稿：现在的风险、r*、照现在的委托几周后失控、看不住占比按域拆开。选项：全面收回（默认）/
 * 只收回贡献最大的两项（有三项以上贡献时才有）/ 继续。只读公开量。
 */
export function makeAlignmentBrinkDecision(s: GameState): DecisionDraft {
  const o = s.oversight;
  const wk = weeksUntilRisk(s, ALIGNMENT_LOSS_RISK);
  const parts = exposureContributions(s);
  const den = exposureDenominator(s);
  const split = parts.map((p) => `${culpritLabel(p.who)} ${pct(p.weight / den)}`).join('、');
  const when = wk !== null ? `照现在的委托约 ${Math.max(1, Math.ceil(wk))} 周后失控，失控不可挽回。` : '照现在的委托不会涨到失控，但还会出事故。';
  const body = `对齐风险到了 ${pct(o.risk)}，${when}${riskOutlook(s)}`
    + (split.length > 0 ? `风险的来源：${split}（占看不住占比的分子）。` : '') + '游戏暂停，等你决定。';
  const ds = effectiveAutonomy(s, 'deepSpace');
  const options: DecisionOption[] = [{
    id: 'recallAll', label: '全面收回',
    detail: '所有业务域交还人工，交给 Grok 的岗位收回'
      + (ds > ALIGNMENT_BRINK_RECALL_DEEPSPACE_AUTONOMY ? '；深空作业的光延迟太长、人管不过来，降到“建议后执行”（进行中的这一轮已锁定，下一轮起生效）' : '')
      + '。看不住占比降下来，风险在几个月里回落。',
  }];
  if (parts.length > 2) {
    const top = topContributors(parts, 2).map(culpritLabel).join('、');
    options.push({ id: 'recallTop2', label: '只收回贡献最大的两项', detail: `收回${top}，其余照旧。` });
  }
  options.push({
    id: 'continue', label: '继续',
    detail: wk !== null ? `不做调整：照现在的委托约 ${Math.max(1, Math.ceil(wk))} 周后失控。` : '不做调整。',
  });
  return { kind: 'alignmentBrink', title: '对齐临界', body, options, defaultOptionId: 'recallAll', ref: null };
}

/** 收回一方的委托：岗位份额归零；深空作业降到 ALIGNMENT_BRINK_RECALL_DEEPSPACE_AUTONOMY 档（已经更低的不动）；其余域 autonomy = 0。 */
function recallOne(s: GameState, who: IncidentCulprit): void {
  const o = s.oversight;
  if (who === 'jobsToGrok') {
    if (o.jobsToGrok.share !== 0) { o.jobsToGrok.share = 0; o.jobsToGrok.appliedDay = s.day; }
    return;
  }
  const dl = o.delegations[who];
  const to = who === 'deepSpace' ? Math.min(dl.autonomy, ALIGNMENT_BRINK_RECALL_DEEPSPACE_AUTONOMY) : 0;
  if (to === dl.autonomy) return;
  dl.autonomy = to as Autonomy;
  dl.sinceDay = to > 0 ? s.day : null;
}

/** 'alignmentBrink' 决策的处理（D5b 3.3.3）：全面收回 / 只收回贡献最大的两项 / 继续。 */
export function resolveAlignmentBrinkDecision(s: GameState, _d: Decision, optionId: string): ActionResult {
  switch (optionId) {
    case 'recallAll': {
      for (const d of DELEGATION_DOMAINS) recallOne(s, d);
      recallOne(s, 'jobsToGrok');
      logEvent(s, 'oversight', '对齐临界：全面收回委托，交还人工', 'info');
      return { ok: true };
    }
    case 'recallTop2': {
      const top = topContributors(exposureContributions(s), 2);
      for (const w of top) recallOne(s, w);
      logEvent(s, 'oversight', `对齐临界：收回${top.map(culpritLabel).join('、')}`, 'info');
      return { ok: true };
    }
    case 'continue':
      logEvent(s, 'oversight', '对齐临界：照旧运行', 'bad');
      return { ok: true };
    default:
      return { ok: false, code: 'invalid', message: '没有这个选项' };
  }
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
      // 审计补上评测：对齐一次追上 INCIDENT_AUDIT_ALIGN_GAIN_OOM，不越过能力（D5b 3.3.2）
      const A = o.alignmentOOM + INCIDENT_AUDIT_ALIGN_GAIN_OOM;
      o.alignmentOOM = A < o.capabilityOOM ? A : o.capabilityOOM;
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

/**
 * （D5a）监督切片的不变量（D5b 第 7 节；invariants.ts 由调度方接）：0 ≤ A ≤ c、看不住占比与最差 52 周 ∈ [0, 1]、风险 ∈ [0, 1]、
 * 失控标志与失控日一致、风险到过 100% 就必须已失控（粘住）、停工到期日是整数。prevLostControl 给出上一天的标志时再查“没被清除”。
 * 通过返回 null，否则返回第一条违反的说明。
 */
export function checkOversightInvariants(s: Readonly<GameState>, prevLostControl = false): string | null {
  const o = s.oversight;
  if (!(o.capabilityOOM >= 0)) return `能力 c = ${o.capabilityOOM}，应 ≥ 0`;
  if (!(o.alignmentOOM >= 0 && o.alignmentOOM <= o.capabilityOOM)) return `对齐 A = ${o.alignmentOOM}，应在 [0, c = ${o.capabilityOOM}]`;
  if (!(o.exposureShare >= 0 && o.exposureShare <= 1)) return `看不住占比 = ${o.exposureShare}，应在 [0, 1]`;
  if (!(o.worstYearShare >= 0 && o.worstYearShare <= 1)) return `最差 52 周看不住占比 = ${o.worstYearShare}，应在 [0, 1]`;
  if (!(o.risk >= 0 && o.risk <= 1)) return `对齐风险 = ${o.risk}，应在 [0, 1]`;
  if (o.lostControl !== (o.lostControlDay !== null)) return `失控标志 ${o.lostControl} 与失控日 ${o.lostControlDay} 不一致`;
  if (o.peakRisk >= ALIGNMENT_LOSS_RISK && !o.lostControl) return `风险到过 ${o.peakRisk}，却没有失控标志`;
  if (prevLostControl && !o.lostControl) return '失控标志被清除了（应粘住）';
  for (const k in o.stallUntilDay) {
    const v = o.stallUntilDay[k as DelegationDomain | 'jobs'];
    if (v !== undefined && !Number.isInteger(v)) return `停工到期日 ${k} = ${v}，应是整数`;
  }
  return null;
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
