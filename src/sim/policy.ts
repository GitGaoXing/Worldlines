// policy.ts — 默认策略：纯函数 (state) → Action[]。推演模式、离线推进和自动玩家共用（PLAN「技术方案」）。
//
// tick.advance 在每 POLICY_INTERVAL_DAYS 天和每次有待决决策时调用策略，把返回的行动依次 applyAction，
// 成功的记进回放日志。策略只能读状态，不能改（返回行动，由 advance 应用）。
//
// 【它是谁】一个“合理的普通玩家”，不是最优解：只看界面上看得到的数（不读 world.params、项目的 slip / trueDays、
// 并网的 gridReadyDay、合并的 reviewEndDay、Grok 的 releaseBonusOOM），按公开计划推进阶段一，并且优先补当前瓶颈。
// 阈值都在 balance.ts 的「策略与节奏（第二波）」小节（POLICY_*）。
//
// 【每次被询问时做的事】（顺序即优先级；每样只在状态和目标不一致时才发行动，避免空转）
//  1. 回答待决决策（answerFor，理由写在每个分支的注释里）；不认识的决策选默认选项。
//  2. 发射计划：年飞行目标 = 发射台能力上限（实际飞行只跟着目标走，不会自己涨）；有卫星产线以后运力优先给算力卫星
//     （装不满的余量自动给 Starlink，所以 Starlink 只吃剩下的运力）。
//  3. 卫星：质量配比调到三项（发电、散热、芯片）正好配平的最优点（单星约束）；年产目标跟到产线能力。
//  4. 项目：复飞、加注在钱不紧时开加急档（关键路径）；卫星产线按“门槛还差多少颗 ÷ 计划期”扩产；
//     发射台按“产线年产量需要多少次飞行”加；地面机房在钱、电、芯片都不卡时扩（自建电源）；芯片卡住时立 Terafab。
//  5. 芯片：订单 = 配额（芯片卡、钱不紧时加到超配额上限）；地面与在轨的份额按各自的需求分；电力卡住时地面不再要芯片。
//  6. 资金：份额按各线需求重设；现金少而钱紧时先发债、借不到再增发。董事会的松紧档见 answerFor。
//  钱富余（资金利用率 < POLICY_CASH_RICH_UTIL 且现金超过 POLICY_CASH_RICH_DAYS 天的日预算）时，把钱花在关键路径上：
//  产线计划期缩到 POLICY_SAT_PLAN_YEARS_RICH，机房和发射台各多开 POLICY_RICH_EXTRA_CONCURRENT 个并行项目。
//  “钱紧”看的是资金压力的利用率（各投资线想花的 / 日预算，economy.ts），不是 想花 / 花到。
//
// 【不做的事】不做公开承诺（项目节点只在关键项目上选“加急”）；阶段一不调算力三分（开局的服务 / 训练各半；阶段二起见 computeAlloc）；
// 不设经营单元目标；不做关联交易（合并前两家各花各的）。
//
// 【M3：按业务域拆分】日常操作（上面第 2–5 项）拆成几段，每段属于一个业务域（oversight.DELEGATION_DOMAINS）：
//   launchOps    发射排程     launchPlan   第 2 项的发射计划
//   production   生产配置     satellites   第 3 项的质量配比与年产目标；chipOrders 第 5 项的芯片订单与份额
//   buildout     扩建立项     buildout     第 4 项的立项与资金档
//   computeAlloc 算力分配     computeAlloc 阶段一返回空（开局服务 / 训练各半，这个域阶段一也不开放委托）；阶段二起按出租、服务、
//                                          训练的边际价值调三分（M4-F，见该函数）
//   autoResearch 自动研究     autoResearch 按当前瓶颈和阶段门槛排研究队列（至多发一个 setResearchQueue，见下）
// ROUTINE 按 M2 默认策略原来的顺序列出这几段（发射计划 → 卫星 → 立项 → 芯片 → 算力分配 → 自动研究）。
// - defaultPolicy = 决策回答 + 按 ROUTINE 顺序拼接各段的结果 + 融资 + 研究支出 + 监督（预算与自动研究的委托）。没有委托时，
//   M2 的那几段与拆分前逐项相同（拆分时在一整段阶段一的每个询问点上逐项比对过；tests/dispatcher.test.ts 守着拼接关系，
//   tests/pacing.test.ts 守着节奏）。已委托的域由调度员在每日步进的第 0 步代做，defaultPolicy 跳过这些域，不重复做。
// - DOMAIN_POLICIES[域](s) = 这个域的各段按 ROUTINE 里的相对顺序拼接（在同一个状态上算）。调度员（dispatcher.ts）用它，
//   只放行 oversight.DOMAIN_ACTION_TYPES[域] 里的行动类型。调度员和自动玩家用的是同一套规则。
// 决策回答（第 1 项）、融资（第 6 项）、下面两项预算和委托本身（setDelegation）永远归玩家，不是业务域（调度员不能发这些行动）。
// 用到 defaultPolicy 的只有自动玩家（tools/simulate、测试）：界面里的局和离线推进都不跑它，所以它发的 setDelegation 改不到玩家
// 自己的委托；调度员只跑 DOMAIN_POLICIES，那里没有委托这一项。
//
// 【M3 第二波：跟上新系统】阈值在 balance.ts 的「M3 第二波：默认策略跟上新系统」小节。
// - 自动研究（autoResearch 域）：候选 = 研究承载、没锁定、所属阶段 ≤ 当前阶段、没做完、前置都已完成或也在候选里的节点。
//   排序先看“需求”：有无人看管的委托（或对齐风险还没回到 0）→ 安全；正在卡的那一环（发射 / 电力 / 芯片 / 资金）；阶段门槛
//   在等什么（复飞、加注 → 发射；产线、造星 → 在轨）；然后是固定的兜底顺序（发射、在轨、资金、电力、Grok、芯片、安全）。
//   每种需求有一张能缓解它的效果键表（RESEARCH_NEED_KEYS，按优先级），节点按“最靠前的需求 → 键在表里的名次 → 每人年的效果
//   强度”排，前置排在依赖它的节点前面，取前 TECH_QUEUE_MAX 个。例如卡发射时：发射台快速周转 → 可靠度研究 → 太阳翼 / 散热板
//   （同样的功率少发射质量）。没有效果的路线节点排最后（有空余研究力时才轮到）。做到一半的节点排在最前，做完再换
//   （瓶颈来回切换时不让研究量散落在几个半成品上）。
// - 研究支出（玩家的预算）：平时维持开局水平；研发自动化（AR）宣布以后乘 WM_AR_SURGE_MULT（与 AR 决策选“加大训练投入”一致）；
//   现金少而钱紧时降到 POLICY_RESEARCH_TIGHT_SHARE 倍，钱不紧了再恢复；排不出队列（M4-I 起要当前与下一阶段的树都做完、可重复节点
//   也到上限，见「M4-I」）时降到 POLICY_RESEARCH_IDLE_SHARE 倍的维持水平（同一笔钱还养着 Grok 自己的研究，所以不停掉），有新节点可排后恢复。
// - 监督（玩家的预算与委托，oversight 一段）：
//   · 自动研究的委托（autoResearchPlan）：解锁“调度员”和“自动研究”、而且越过研发自动化（oversight.pastResearchAutomation）
//     以后才委托——之前委托拿不到提速，只占格。档位从完全自主往下找，取第一个“占用 × (1 + POLICY_AUTORESEARCH_HEADROOM) 放得进
//     容量”的档；容量不够时给治理团队补预算（最多到受管资金池平滑年营收的 POLICY_GOVERNANCE_MAX_REVENUE_SHARE），现金少而钱紧时
//     不补、只在现有容量里选，补不起就降档，一档都放不下就收回。对齐风险已到事故线时不新委托。其余业务域一概不委托、也不收回；
//     越过研发自动化之前也不碰自动研究的现状。读的都是监督面板上显示的数（各档占几格、是否越过研发自动化、容量构成）。
//   · 预算：有业务域委托出去（含这次要委托的自动研究）或风险不为 0 时，治理团队与安全研究的年预算补到 POLICY_GOVERNANCE_USD_PER_YEAR /
//     POLICY_SAFETY_USD_PER_YEAR，治理团队再补到自动研究要的数（只往上补）。没有委托、风险为 0 时不花这笔钱：没有委托，风险不会涨。
//     安全研究让出过事留下的风险慢慢回到 0。
// - 新决策：年终预测题用 answerForecast 填概率（forecastProbability：参考世界线的里程碑日期，按时间跨度读数的超前量平移，
//   只读公开读数和先验中位数，不读世界线参数，不跑信号面板）；监管裁决、世界里程碑、对齐事故的理由写在 answerFor 的各分支里。
//
// 【M4-I：阶段二】（设计 10.1 表的阶段二列；阈值在 balance.ts 的「M4-I」小节。阶段三的规则归 I-b，这里只做到“不出错、维持”。）
// - 门槛改成“对当前阶段门槛的缺口”：卫星产线按 orbitalTargetW（当前阶段门槛表里的在轨算力项）规划，阶段一的规则原样保留。
// - 阶段二另加一道上限：产线年产要的芯片不超过一年能给在轨的芯片（外购能力 + Terafab 产出 − Optimus 要的）的
//   POLICY_LINE_CHIP_HEADROOM 倍——比芯片多建一点，芯片卡住时再立 Terafab 模块；不按百吉瓦的缺口一次建满（产线会闲着）。
// - 发射侧：立 Starship V3（200 吨）；研究里排 multiDailyLaunch、deepFoundation（预研，进阶段二当天生效）；一天多次档解锁后，
//   还压在 FAA 上限下的发射台做环评扩容（扩容作用在年上限最低的台上，按这个规则先算好要几次）；发射台按“扩容后能飞多少”规划，
//   同时在建上限 POLICY_MAX_CONCURRENT_PADS_LATE。
// - 芯片：阶段二起立 Terafab 一期（模块要一期完工后才能立）；芯片卡住时立模块，规模 = 缺口 × POLICY_TERAFAB_GAP_MULT，
//   造价不超过 POLICY_TERAFAB_MODULE_BUDGET_DAYS 天的日预算。地面份额留给 Optimus 的机载芯片（> 0）。
// - Optimus：年产目标 = 门槛 × POLICY_OPTIMUS_TARGET_MARGIN；各线满产合计（含在建）不够就立产线。资本份额给 projects 线
//   留出 Optimus 一年后的单位成本。
// - 玩家设置（不属于业务域，playerSettings）：阶段二起造重型卫星（同一条产线每颗的质量约 6.9 倍，产线投资按颗算，重型省得多；
//   壳层利用率也低）；壳层利用率过 KESSLER_WARN_UTILIZATION 时换到另一个更空的壳层；Optimus 年产目标。换规格档的那次询问
//   不跑日常操作（日常操作按换之前的设计算，会把产线按 AI1 的颗数扩），下一次询问再跑。
// - 岗位交给 Grok（监督设置，oversight 一段）：阶段二起、门槛够、监督容量在自动研究之外还有余格时先交一半，再交全部。
// - 研究：采用预研（调度方 R-8 C）——候选含下一阶段的节点（techPreResearchable），当前阶段的节点排在前面（效果马上生效），
//   需要先研究才能立的项目（环评扩容、质量投射器、月面掩体）对应的节点排在同阶段的最前面；可重复节点（发射降本迭代）只排在
//   队尾、做到一半时一直留在队里（不留半截进度）。研究支出只在当前与下一阶段都没有可研究的节点时才降到维持水平。

import {
  DAYS_PER_YEAR, PHASE1_ORBITAL_COMPUTE_W, POLICY_ALLOCATION_FLOOR, POLICY_ALLOCATION_HYSTERESIS, POLICY_CASH_CRITICAL_DAYS,
  POLICY_CASH_LOW_DAYS, POLICY_CASH_RICH_DAYS, POLICY_CASH_TIGHT_RATIO, POLICY_DC_SIZE_W, POLICY_DEBT_DRAW_SHARE,
  POLICY_DEBT_MAX_RATE, POLICY_DESIGN_MIN_GAIN, POLICY_EQUITY_DRAW_SHARE, POLICY_LAUNCH_HEADROOM, POLICY_LINE_MIN_STEP,
  POLICY_MAX_CONCURRENT_DC, POLICY_MAX_CONCURRENT_PADS, POLICY_ORDER_HYSTERESIS, POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS, POLICY_RELEASE_MIN_STEP_OOM,
  POLICY_RUSH_CRITICAL, POLICY_SAT_PLAN_YEARS, POLICY_SAT_PLAN_YEARS_RICH, POLICY_CASH_RICH_UTIL, POLICY_RICH_EXTRA_CONCURRENT, POLICY_SPLIT_HYSTERESIS, REFUEL_MISSION_FLIGHTS,
  SAT_MIN_SHARE, type ProjectTemplateId,
  ALIGNMENT_INCIDENT_RISK, GROK_RESEARCH_USD_PER_YEAR_START, POLICY_AUTORESEARCH_HEADROOM, POLICY_FORECAST_LOG_SCALE, POLICY_FORECAST_MIN_YEARS,
  POLICY_FORECAST_P_RANGE, POLICY_FORECAST_READINGS, POLICY_FORECAST_REF_YEARS, POLICY_GOVERNANCE_MAX_REVENUE_SHARE, POLICY_GOVERNANCE_USD_PER_YEAR,
  POLICY_RESEARCH_IDLE_SHARE, POLICY_RESEARCH_SPEND_HYSTERESIS, POLICY_RESEARCH_TIGHT_SHARE, POLICY_SAFETY_USD_PER_YEAR,
  TECH_QUEUE_MAX, WM_AR_SURGE_MULT,
  POLICY_COMPUTE_ALLOC_HYSTERESIS, POLICY_COMPUTE_ALLOC_SWITCH_MARGIN, POLICY_COMPUTE_SERVE_MIN_SHARE,
  KESSLER_WARN_UTILIZATION, LAUNCH_SITE_EXPANSION_MUL, OPTIMUS_CAPACITY_PER_YEAR, PAD_ANNUAL_CAP_MULTIDAILY,
  PHASE2_OPTIMUS_PER_YEAR, POLICY_JOBS_TO_GROK_STEP, POLICY_LINE_CHIP_HEADROOM, POLICY_MAX_CONCURRENT_MODULES,
  POLICY_MAX_CONCURRENT_PADS_LATE, POLICY_OPTIMUS_LINE_STEP, POLICY_OPTIMUS_TARGET_MARGIN, POLICY_P2_SIZE_CLASS, POLICY_TERAFAB_GAP_MULT,
  POLICY_TERAFAB_MODULE_BUDGET_DAYS, POLICY_TERAFAB_MODULE_STEP, TERAFAB_MAX_MODULES, TERAFAB_TESLA_SHARE, TERAFAB_YIELD_BOOST_COST_SHARE,
  UNIT_RAMP_FACTOR_PER_YEAR, POLICY_P2_ORBITAL_TARGET_MARGIN, POLICY_P2_BACKLOG_DAYS, POLICY_P2_BACKLOG_CLEAR_YEARS, POLICY_P2_PRODUCTION_HYSTERESIS,
  POLICY_TERAFAB_PLAN_YEARS, POLICY_P2_GROUND_DC_CHIP_UTIL,
} from '../data/balance';
import { MEDIAN, STEPS_PER_YEAR, T0, sampleParams, type WorldParams } from '../data/priors';
import { START } from '../data/start2027';
import { TECH_NODES, type TechBonusKey, type TechEffectKey, type TechNodeDef } from '../data/tech';
import type { Action } from './actions';
import { analyzeBottleneck, phaseWait, type PhaseWaitKey } from './bottleneck';
import { dayToYear } from './calendar';
import { moduleCapacityWPerYear, purchaseCapacityWPerYear, terafabModuleCostUsd, terafabOutputWPerYear } from './chips';
import {
  activeLeasedW, leaseRaiseTerms, sellableW, serveUsdPerFlopsYear, spotBaseUsdPerWYear, spotUsdPerFlopsYear, trainShadowUsdPerFlopsYear,
} from './compute';
import {
  CAPEX_LINES, dailyBudgetFor, debtCapacity, entityDebtRate, equityRoom, governedPool, spendable, type CapexLine, type CapitalAllocation,
} from './economy';
import type { Decision } from './events';
import type { GroupConstraint } from './ids';
import { isMergerReview } from './companies';
import { padCapAt, padFaaCap, padTurnaroundDays, starshipFleetFlightsPerYear, starshipFlightsPerYearCap } from './launch';
import {
  SHELL_IDS, busShareOf, currentSatTech, manifestKg, satSpec, shellCapacity, shellUtilization, specEffectiveW, type SatDesign, type ShellId,
} from './orbital';
import { optimusCapacityPerYear, optimusChipNeedWPerYear, optimusExtraCostPerYear, optimusLineBlockedReason } from './optimus';
import { phaseThresholds } from './phases';
import type { Project } from './projects';
import { createRng } from './rng';
import type { ForecastQuestion } from './signals';
import type { GameState } from './state';
import { techEffect, techPreResearchable, techProjectLock, techUnlocked } from './tech';
import { horizonHours, initWorld, stepWorldInPlace, type MilestoneKey, type MilestoneRecord } from './world';
import {
  DELEGATION_DOMAINS, MAX_AUTONOMY, auditCostUsd, autoResearchSlots, capacityWithGovernance, domainSlots, domainSlotsAt, governanceBudgetForCapacity,
  governedRevenuePerYear, isDelegated, jobsToGrokAllowed, jobsToGrokSlots, oversightUsage, pastResearchAutomation, type Autonomy,
  type DelegationDomain,
} from './oversight';

export type Policy = (s: Readonly<GameState>) => Action[];

/** 只回答待决决策（选默认选项），其余什么都不做。测试里需要“不干预”的基线时用它。 */
export const answerDefaultsPolicy: Policy = (s) => {
  const d = s.events.pending;
  if (d !== null) return [{ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId }];
  return [];
};

/** 什么都不做的策略（测试“决策阻塞时间”用）。 */
export const idlePolicy: Policy = () => [];

// ============================================================================
// 读数（只读公开状态）
// ============================================================================

interface View {
  s: GameState;
  /** 受管资金池的现金，美元。 */
  cash: number;
  /** 现行松紧档下的日预算，美元/日。 */
  budgetDaily: number;
  /** 资金压力 想花 / 花到（≥ 1）。 */
  cashRatio: number;
  cashTight: boolean;
  cashLow: boolean;
  /** 钱富余：预算的利用率低于 POLICY_CASH_RICH_UTIL，且现金超过 POLICY_CASH_RICH_DAYS 天的日预算。富余时把钱花在关键路径上。 */
  cashRich: boolean;
  /** 各集团约束是否在卡（利用率 ≥ 阈值）且是最紧的那一环之一。 */
  binding: GroupConstraint;
  isBinding: boolean;
  util: Record<GroupConstraint, number>;
  active: Project[];
}

function makeView(s: GameState): View {
  const f = s.finance;
  const cash = f.pools[governedPool(s)];
  const budgetDaily = Math.max(1, dailyBudgetFor(s, f.plan.stance));
  const cashRatio = f.pressure.supply > 0 ? f.pressure.demand / f.pressure.supply : (f.pressure.demand > 0 ? Infinity : 1);
  const b = analyzeBottleneck(s);
  const util = {} as Record<GroupConstraint, number>;
  for (const r of b.group.readings) util[r.key] = r.utilization;
  util.cash = cashRatio;
  return {
    s, cash, budgetDaily, cashRatio,
    cashTight: cashRatio > POLICY_CASH_TIGHT_RATIO,
    cashLow: cash < POLICY_CASH_LOW_DAYS * budgetDaily,
    cashRich: cashRatio < POLICY_CASH_RICH_UTIL && cash > POLICY_CASH_RICH_DAYS * budgetDaily,
    binding: b.group.binding, isBinding: b.group.isBinding, util,
    active: s.projects.list.filter((p) => p.status === 'active'),
  };
}

const activeOf = (v: View, t: ProjectTemplateId): Project[] => v.active.filter((p) => p.template === t);
const doneOf = (s: GameState, t: ProjectTemplateId): boolean => s.projects.list.some((p) => p.template === t && p.status === 'done');
const startedOf = (s: GameState, t: ProjectTemplateId): boolean => s.projects.list.some((p) => p.template === t && p.status !== 'cancelled');
/** 某约束在卡（利用率 ≥ 1：需求超过供给）。资金另用 cashTight 判断。 */
const tight = (v: View, k: Exclude<GroupConstraint, 'cash'>): boolean => v.util[k] >= 1;

// ============================================================================
// 决策
// ============================================================================

function answerFor(v: View, d: Decision): string {
  const s = v.s;
  const has = (id: string): boolean => d.options.some((o) => o.id === id);
  const pick = (id: string): string => (has(id) ? id : d.defaultOptionId);
  switch (d.kind) {
    case 'merger':
      // 合并：阶段一的头号瓶颈是钱，合并后 Tesla 的现金和现金流都能投进算力和发射；代价是 6–12 个月不能增发，
      // 而 SpaceX 开局有约 900 亿现金、还能借，这段时间用不着增发。所以合并。
      return pick('merge');
    case 'board': {
      // 董事会只管松紧档（份额由每周的 rebalance 按需求重设）：
      //   现金告急 → 保守（只花经营现金流）；钱紧而储备很多 → 激进（加快动用储备）；
      //   不紧了而处在激进档、储备也不再富余 → 回到均衡；其余维持。
      const stance = s.finance.plan.stance;
      if (v.cash < POLICY_CASH_CRITICAL_DAYS * v.budgetDaily) return stance === 'conservative' ? 'keep' : pick('conserve');
      if (v.cashTight && v.cash > POLICY_CASH_RICH_DAYS * v.budgetDaily) return stance === 'aggressive' ? 'keep' : pick('orbitalBet');
      if (stance !== 'balanced' && !v.cashTight) return pick('launchFirst');
      return 'keep';
    }
    case 'leaseExpiry': {
      // 租约到期：比较三条路每年能挣多少（都是界面上公开的数）。
      //   续约 = 现货价 × 功率；要求高价 = 接受概率 × 要价 × 功率（期望值）；收回自用 = 拿去跑服务，每瓦挣服务的边际收入，
      //   但只有服务需求没吃满（市场上限 > 现在的收入）时才有边际收入。
      const lease = s.compute.leases.find((l) => l.id === d.ref);
      if (!lease) return d.defaultOptionId;
      const spot = spotBaseUsdPerWYear(s);
      const { askUsdPerWYear, acceptP } = leaseRaiseTerms(s, lease);
      const raiseEv = acceptP * askUsdPerWYear;
      const sv = s.compute.serve, serveW = s.compute.metrics.serveW;
      const servePerW = serveW > 0 ? sv.capacityPerYear / serveW : 0;
      const reclaimV = sv.marketCapPerYear > sv.revenuePerYear ? servePerW : 0;
      if (reclaimV > spot && reclaimV > raiseEv) return pick('reclaim');
      if (raiseEv > spot) return pick('raise');
      return pick('renew');
    }
    case 'launchAnomaly': {
      // 发射异常：发射是瓶颈（有卫星在排队）→ 钱不紧就加钱加快复飞（多一次飞行的钱、之后 5 次风险翻倍，换 40 天），
      // 钱紧按常规调查。发射不卡 → 彻底整改：多停的 60 天不耽误事，换来的可靠性以后一直有用；
      // 但飞行经验多了以后（失败概率已经很低）整改的收益太小，按常规调查。
      const backlog = s.orbital.manifest.length > 0;
      if (backlog && tight(v, 'launch')) return v.cashTight ? pick('investigate') : pick('expedite');
      const st = s.launch.starship;
      if (st.flightsGame + st.reliabilityFlights < POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS) return pick('overhaul');
      return pick('investigate');
    }
    case 'projectMilestone': {
      // 项目节点：关键路径上的复飞、加注 → 加急（钱紧时不加）；有承诺而可能赶不上 → 钱不紧就加急，否则维持；
      // 其余（要不要承诺）→ 不承诺（默认策略不靠承诺抬估值）。
      const p = s.projects.list.find((x) => x.id === d.ref);
      const critical = p !== undefined && (p.template === 'starshipReflight' || p.template === 'orbitalRefueling');
      if (has('keep')) return !v.cashTight ? pick('rush') : 'keep';
      if (critical && !v.cashTight) return pick('rush');
      return pick('skip');
    }
    case 'modelRelease': {
      // 模型发布：新版本强得不多（< POLICY_RELEASE_MIN_STEP_OOM）就再训一轮，换一次不确定的软件效率收获；
      // 已经加训过（有原定发布日）或新版本明显更强就现在发布。
      const g = s.grok;
      if (g.releaseDueDay !== null) return pick('release');
      return g.G - g.Grel < POLICY_RELEASE_MIN_STEP_OOM ? pick('trainMore') : pick('release');
    }
    case 'regulatory':
      // 监管裁决：合规投入。减速期里它直接让你自己的减速提前约半年结束（研发和扩建都减半，阶段一的项目全在关键路径上），还涨信誉；
      // 钱不够时按比例付，不会透支。游说是一半把握让减速轻 0.2：减速平均 2 年（先验 1–3 年）时期望收益不如提前半年，失败还掉信誉；
      // 硬顶的罚款和信誉损失更大。不在减速期（研发自动化之后的审计听证）时，合规是唯一不掉信誉的选项。
      return pick('comply');
    case 'worldMilestone': {
      const quiet = v.cashTight && v.cashLow;
      switch (d.ref) {
        case 'AR':
          // 研发自动化：AI 开始主导 AI 研究，研究投入的回报变大（Grok 追前沿、科技树都更快）→ 加大训练投入；默认策略委托自动研究时
          // 按容量选档、给治理团队补预算，占用不超容量，对齐风险涨不起来，用不着加大安全研究。现金少而钱紧时照常，钱留给关键路径。
          // 研究支出的日常规则（researchSpend）在 AR 之后也按同样的倍数走，两边一致：当前阶段的科技树已经做完时那条规则只给维持水平，
          // 这里也就不加码（否则下一个询问日就被撤回）。
          return quiet || desiredResearchQueue(v).length === 0 ? pick('steady') : pick('surge');
        case 'AGI':
          // AGI 公开发布：信誉 +3，代价是监管减速期间的倍数再降 0.1。监管减速在临近研发自动化时触发（先验），到 AGI 时要么正在减速、
          // 要么已经过去或不会来；正在减速时低调，否则公开发布（白拿信誉）。
          return regulationOngoing(s) ? pick('steady') : pick('announce');
        case 'ROB':
          // 通用机器人门槛（M4-I）：提前布局的真效果是月面机器人马上完全自主（观望要再等 ROB_EARLY_LEAD_DAYS 天，events.ts），
          // 外加信誉 +2。月面要到阶段三才开工（基地还要建半年），之前公开的 ROB 等到月面开工时早已过了这段等待，30 亿只换信誉，
          // 不如留给关键路径——阶段三以前观望；阶段三里提前布局，现金少而钱紧时观望。
          return quiet || s.phase.current < 3 ? pick('wait') : pick('early');
        default:
          return d.defaultOptionId;
      }
    }
    case 'alignmentIncident':
      // 对齐事故：出事的域收回人工（风险 −10%，不花钱；默认策略自己只委托自动研究，被收回后等风险回到事故线以下再按容量重新选档）。
      // 没有可收回的域时，现金够付审计费而且钱不紧就紧急审计（风险 −10%，无人看管的格数由治理团队补上），否则照旧（审计费是一周的营收）。
      if (has('revoke')) return 'revoke';
      if (has('expand') && !(v.cashTight && v.cashLow) && v.cash >= auditCostUsd(s)) return 'expand';
      return pick('continue');
    case 'forecastQuestion':
      // 预测题用 answerForecast 回答（answerAction）；找不到题目时才走到这里，选“不作答”。
      return d.defaultOptionId;
    case 'kesslerCascade': {
      // 碰撞级联（M4-I；设计 10.1：换壳层）：另一个壳层还在警戒线以下就改投过去——等发射的卫星不用等级联平息，以后造的也不往
      // 挤的壳层送；另一个壳层也挤时等它过去（清出最旧的卫星会直接少掉在轨算力）。
      const id = d.ref;
      if (id !== 'sso' && id !== 'dawnDusk') return d.defaultOptionId;
      return shellUtilization(s, otherShell(id)) < KESSLER_WARN_UTILIZATION ? pick('redirect') : pick('ride');
    }
    case 'solarStorm':
      // 太阳风暴：收拢（几天出力打折，不损失卫星）。照常运行要永久损失一成卫星，一年里少的算力远多于几天的出力。
      return pick('safe');
    case 'terafabYield':
      // Terafab 良率（M4-I）：加钱提速（模块造价的 8%，剩余爬坡时间减半）在钱够时选——芯片是阶段二后段的瓶颈，早满产一个月抵得上
      // 这笔钱；两家的 projects 额度任一家付不起就等（chips.resolveChipsDecision 会拒绝，这里先按同样的条件看）。
      return terafabBoostAffordable(s, d) ? pick('boost') : pick('wait');
    case 'optimusRecall':
      // Optimus 召回：停产整改（设计 10.1：信誉优先）。带病发货丢信誉、压低体力市场的价；停产推迟的是年产爬坡，阶段二的门槛
      // 还有余量（目标留了一成）。
      return pick('halt');
    default:
      return d.defaultOptionId;
  }
}

/** 另一个壳层（壳层只有两个）。 */
function otherShell(id: ShellId): ShellId {
  return id === 'sso' ? 'dawnDusk' : 'sso';
}

/**
 * 'terafabYield' 的“加钱提速”现在付得起吗：与 chips.resolveChipsDecision 同样的条件（模块已爬满或已提过速时不收钱，算付得起；
 * 否则两家各自的 projects 额度够付自己那份）。选了付不起的选项会被拒绝、决策仍待决，自动玩家会停下来，所以先看。
 */
function terafabBoostAffordable(s: GameState, d: Decision): boolean {
  const m = s.chips.modules.find((x) => x.id === d.ref);
  if (m === undefined || m.boosted || m.rampProgress >= 1) return false;
  const cost = terafabModuleCostUsd(m.wafersPerMonth) * TERAFAB_YIELD_BOOST_COST_SHARE;
  const needT = cost * TERAFAB_TESLA_SHARE;
  return spendable(s, 'tesla', 'projects') >= needT && spendable(s, 'spacex', 'projects') >= cost - needT;
}

/** 监管减速正在进行：减速开始的日志已经出过、结束的日志还没出（events.announced 是给玩家看过的记录）。 */
function regulationOngoing(s: GameState): boolean {
  const a = s.events.announced;
  return a.includes('gov') && !a.includes('govEnd');
}

/** 待决决策的回答：预测题填概率（answerForecast），其余选一个选项（answerDecision）。 */
function answerAction(v: View, d: Decision): Action {
  if (d.kind === 'forecastQuestion') {
    const q = v.s.signals.questions.find((x) => x.id === d.ref);
    if (q) return { type: 'answerForecast', decisionId: d.id, probability: forecastProbability(v.s, q) };
  }
  return { type: 'answerDecision', decisionId: d.id, optionId: answerFor(v, d) };
}

// ============================================================================
// 年终预测题的概率（只读公开读数和先验中位数）
// ============================================================================

/** 参考世界线（先验中位参数）：每周的前沿时间跨度（log10 小时）和里程碑日期。第一次用到时算一次（纯函数的缓存）。 */
interface ReferenceTrack {
  t: number[];
  log10H: number[];
  ms: MilestoneRecord;
  tEnd: number;
}

let REFERENCE_TRACK: ReferenceTrack | null = null;

function referenceTrack(): ReferenceTrack {
  if (REFERENCE_TRACK !== null) return REFERENCE_TRACK;
  // 与 createInitialState 的 'reference' 同一组中位参数（寒冬、监管关着，子参数抽到什么都不影响；写法同 markets.ts 的校准）。
  const p = sampleParams(createRng(1), MEDIAN as Partial<WorldParams>);
  const w = initWorld(p);
  const n = Math.ceil(POLICY_FORECAST_REF_YEARS * STEPS_PER_YEAR);
  const t: number[] = [], log10H: number[] = [];
  for (let i = 0; i < n; i++) {
    const d = stepWorldInPlace(w, p);   // d 是这一周开始时的读数（与游戏里同一时刻的 world.reading 相同）
    t.push(d.t);
    log10H.push(Math.log10(horizonHours(p, d.G)));
  }
  REFERENCE_TRACK = { t, log10H, ms: { ...w.ms }, tEnd: T0 + POLICY_FORECAST_REF_YEARS };
  return REFERENCE_TRACK;
}

/** 参考世界线上时间跨度到达 10^x 小时的时刻，小数年（两端之外按端点的斜率外推）。参考世界线的时间跨度单调增。 */
function referenceTimeAtLog10H(tr: ReferenceTrack, x: number): number {
  const h = tr.log10H, t = tr.t, n = h.length;
  const slope = (i: number, j: number): number => Math.max(1e-9, (h[j] - h[i]) / (t[j] - t[i]));
  if (x <= h[0]) return t[0] - (h[0] - x) / slope(0, 1);
  if (x >= h[n - 1]) return t[n - 1] + (x - h[n - 1]) / slope(n - 2, n - 1);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (h[mid] <= x) lo = mid; else hi = mid;
  }
  const dh = h[hi] - h[lo];
  return dh > 0 ? t[lo] + ((t[hi] - t[lo]) * (x - h[lo])) / dh : t[lo];
}

/**
 * 世界比参考世界线超前多少年：最近 POLICY_FORECAST_READINGS 组时间跨度读数，每组读数在参考世界线上对应的时刻减去读数的时刻，取平均。
 * 研发自动化发生在时间跨度到达门槛的那一刻（门槛和起点时间跨度无关），所以时间跨度读数直接量出离里程碑还有多远。没有读数时为 0。
 */
function horizonLeadYears(s: GameState): number {
  const rs = s.signals.readings, tr = referenceTrack();
  let sum = 0, n = 0;
  for (let i = rs.length - 1; i >= 0 && n < POLICY_FORECAST_READINGS; i--) {
    const h = rs[i].values.horizonHours;
    if (!(h > 0)) continue;
    sum += referenceTimeAtLog10H(tr, Math.log10(h)) - rs[i].t;
    n++;
  }
  return n > 0 ? sum / n : 0;
}

/**
 * 默认策略给一道年终预测题填的概率（0–1，按整百分点）。只用公开信息：先验中位参数组成的参考世界线上这个里程碑的日期、
 * 季度读数里的前沿时间跨度、题目的截止时刻和今天的日期。不读世界线参数，也不跑信号面板。
 *   预计剩余时间 τ = max(POLICY_FORECAST_MIN_YEARS, 参考日期 − 超前量 − 今天)；参考世界线到头还没发生的按到头那年算。
 *   ln(实际剩余时间) ~ 逻辑斯谛(ln τ, POLICY_FORECAST_LOG_SCALE)，概率 = P(剩余时间 ≤ 截止 − 今天)。
 * 出题时里程碑还没发生（signals 只挑没发生的），所以按“从今天起还要多久”算就是条件概率。
 */
export function forecastProbability(s: GameState, q: Readonly<ForecastQuestion>): number {
  const [pLo, pHi] = POLICY_FORECAST_P_RANGE;
  const tr = referenceTrack();
  const now = dayToYear(s.day);
  const window = q.deadlineT - now;
  if (!(window > 0)) return pLo;
  const ref = tr.ms[q.key as MilestoneKey] ?? tr.tEnd;
  const eta = Math.max(POLICY_FORECAST_MIN_YEARS, ref - horizonLeadYears(s) - now);
  const z = (Math.log(window) - Math.log(eta)) / POLICY_FORECAST_LOG_SCALE;
  const p = Math.round(100 / (1 + Math.exp(-z))) / 100;
  return p < pLo ? pLo : p > pHi ? pHi : p;
}

// ============================================================================
// 日常操作
// ============================================================================

/**
 * 三项配平的最优质量配比（每项的比功率是常数，所以份额 ∝ 1 / 比功率），夹到最小份额以上。
 * 平台占比按规格档（orbital.busShareOf；A 包交接。ai1 的值就是 SAT_BUS_MASS_SHARE，阶段一逐位不变）。
 */
function optimalDesign(s: GameState): { panelShare: number; radiatorShare: number; computeShare: number } {
  const tech = currentSatTech(s);
  const d = s.orbital.design;
  const unit = (p: number, r: number, c: number): SatDesign => ({ ...d, panelShare: p, radiatorShare: r, computeShare: c });
  const rest = d.massKg * (1 - busShareOf(d.sizeClass));
  const kP = satSpec(unit(1, 0, 0), tech).powerW / rest;
  const kR = satSpec(unit(0, 1, 0), tech).heatW / rest;
  const kC = satSpec(unit(0, 0, 1), tech).chipW / rest;
  let p = 1 / kP, r = 1 / kR, c = 1 / kC;
  const sum = p + r + c;
  p = Math.max(SAT_MIN_SHARE, p / sum); r = Math.max(SAT_MIN_SHARE, r / sum); c = Math.max(SAT_MIN_SHARE, c / sum);
  const t = p + r + c;
  p /= t; r /= t;
  return { panelShare: p, radiatorShare: r, computeShare: 1 - p - r };
}

/** 当前设计的单星有效功率，W。 */
function satEffW(s: GameState, shares?: { panelShare: number; radiatorShare: number; computeShare: number }): number {
  const d = shares ? { ...s.orbital.design, ...shares } : s.orbital.design;
  return specEffectiveW(satSpec(d, currentSatTech(s)));
}

/**
 * 第 i 个（从 0 起）发射台的年能力（次/年）：min(周转允许的, 该台的有效年上限 launch.padCapAt)。还没建成的台按 FAA 上限算
 * （padCapAt 对没有记录的台就是这样算的；E 包交接：原来读 padFaaCap，阶段一两者相同）。
 */
function padCap(s: GameState, i: number): number {
  const perPad = DAYS_PER_YEAR / padTurnaroundDays(s);
  return Math.min(perPad, padCapAt(s, i));
}

/**
 * 第 i 个发射台做完该做的环评扩容以后的年能力（次/年）：一天多次档解锁后，扩容过的台升到 PAD_ANNUAL_CAP_MULTIDAILY（launch.padCapAt），
 * 默认策略会把每个台都扩一次（envExpansionsNeeded），所以按扩容后的数规划发射台；没解锁时就是现在的能力。
 */
function padCapExpanded(s: GameState, i: number): number {
  const perPad = DAYS_PER_YEAR / padTurnaroundDays(s);
  const cap = techUnlocked(s, 'padCapMultiDaily') ? Math.max(PAD_ANNUAL_CAP_MULTIDAILY, padCapAt(s, i)) : padCapAt(s, i);
  return Math.min(perPad, cap);
}

/**
 * 还要立几次环评扩容，现有的发射台才全部越过各自的 FAA 上限（越过后一天多次档才生效，launch.padCapAt）。扩容作用在“记录的年上限”
 * 最低的台上（launch.applyCompletions），所以按这个规则逐次推演：先把在建的 inProgress 次算上，再数还要几次。Starbase 的 FAA 上限
 * 只有 25，扩一次（37.5）仍是最低的，下一次还会落在它身上——这一次是白花的，但不扩它，后面的台永远轮不到，所以照算。
 */
function envExpansionsNeeded(s: GameState, inProgress: number): number {
  const caps = s.launch.starship.padAnnualCap.slice();
  const n = caps.length;
  if (n === 0) return 0;
  const apply = (): void => {
    let b = 0;
    for (let i = 1; i < n; i++) if (caps[i] < caps[b]) b = i;
    caps[b] *= LAUNCH_SITE_EXPANSION_MUL;
  };
  const below = (): boolean => { for (let i = 0; i < n; i++) if (!(caps[i] > padFaaCap(i))) return true; return false; };
  for (let k = 0; k < inProgress; k++) apply();
  let need = 0;
  while (below() && need < 4 * n) { apply(); need++; } // 4n：护栏（每个台最多扩两次就越过 FAA，见上）
  return need;
}

/** 发射排程（launchOps）：年飞行目标拉到发射台能力；有卫星产线以后运力给算力卫星。 */
function launchPlan(v: View, out: Action[]): void {
  const s = v.s;
  const o = s.orbital, L = s.launch;
  const cap = starshipFlightsPerYearCap(s);
  const wantCompute = o.lineCapacityPerYear > 0 || o.manifest.length > 0 ? 1 : 0;
  if (Math.abs(L.starship.targetFlightsPerYear - cap) > 0.5 || L.manifest.orbitalCompute !== wantCompute) {
    out.push({ type: 'setLaunchPlan', starshipFlightsPerYear: cap, manifest: { orbitalCompute: wantCompute, starlink: 1 - wantCompute } });
  }
}

/**
 * 生产配置（production）之一：卫星质量配比调到配平点；年产目标跟到产线能力。阶段二的年产跟着发射走（launchPacedProduction），
 * 与现行值相差超过产线能力的 POLICY_P2_PRODUCTION_HYSTERESIS 才改。阶段三起回到跟产线能力：月面套件只发计算载荷，
 * launchPacedProduction 按整星质量算会少造、让月面物料在物料仓里溢出丢弃；阶段三的年产规则归 I-b。
 */
function satellites(v: View, out: Action[]): void {
  const s = v.s;
  const o = s.orbital;
  // 质量配比
  const best = optimalDesign(s);
  if (satEffW(s, best) > satEffW(s) * (1 + POLICY_DESIGN_MIN_GAIN)) out.push({ type: 'setSatelliteDesign', ...best });
  // 年产目标跟到产能（阶段二跟着发射）
  if (!(o.lineCapacityPerYear > 0)) return;
  if (s.phase.current === 2) {
    const want = Math.round(launchPacedProduction(s));
    if (Math.abs(o.productionPerYear - want) > POLICY_P2_PRODUCTION_HYSTERESIS * o.lineCapacityPerYear) {
      out.push({ type: 'setSatelliteProduction', perYear: want });
    }
  } else if (o.productionPerYear < o.lineCapacityPerYear) {
    out.push({ type: 'setSatelliteProduction', perYear: o.lineCapacityPerYear });
  }
}

/**
 * 阶段二起的卫星年产，颗/年：发射跟得上多少造多少。运力 = min(发射台能力, 机队撑得起的) × 单次运力（都是发射页的公开读数）；
 * 年产 = 运力能装的颗数 + (积压目标 − 现在待发射的质量) ÷ POLICY_P2_BACKLOG_CLEAR_YEARS，积压目标 = POLICY_P2_BACKLOG_DAYS 天的运力；
 * 夹在 0 与产线能力之间。发射卡住时不把芯片和平台的钱压在等发射的卫星里（种子 1 的阶段二前三年地面积压过 50 kt，约千亿美元）。
 */
function launchPacedProduction(s: GameState): number {
  const o = s.orbital;
  const m = o.design.massKg;
  if (!(m > 0)) return o.lineCapacityPerYear;
  const kgPerYear = Math.min(starshipFlightsPerYearCap(s), starshipFleetFlightsPerYear(s)) * s.launch.payloadClassKg.orbitalCompute;
  const wantKg = kgPerYear + ((kgPerYear * POLICY_P2_BACKLOG_DAYS) / DAYS_PER_YEAR - manifestKg(o)) / POLICY_P2_BACKLOG_CLEAR_YEARS;
  return Math.max(0, Math.min(o.lineCapacityPerYear, wantKg / m));
}

/**
 * 当前阶段门槛里的在轨算力目标，W（设计 10.1 的 orbitalTargetW）：阶段一、二读门槛表的 orbitalW 项；阶段三起门槛表里没有这一项，
 * 退化到阶段一的门槛——缺口为 0，产线只维持、不再按算力扩（阶段三的规则归 I-b）。
 */
function orbitalTargetW(s: GameState): number {
  for (const t of phaseThresholds(s)) if (t.key === 'orbitalW') return t.target;
  return PHASE1_ORBITAL_COMPUTE_W;
}

/**
 * 产线规划瞄准的在轨算力，W：阶段二 = 门槛 × POLICY_P2_ORBITAL_TARGET_MARGIN（按“缺口 ÷ 计划期”规划时，越接近门槛年产目标越小，
 * 最后一段很慢；留余量，也抵掉辐射老化）。其余阶段就是 orbitalTargetW（阶段一逐位不变）。
 */
function orbitalGoalW(s: GameState): number {
  const t = orbitalTargetW(s);
  return s.phase.current === 2 ? t * POLICY_P2_ORBITAL_TARGET_MARGIN : t;
}

/** 当前设计的单星芯片功率，W（satSpec 的 chipW；平台占比按规格档）。 */
function satChipW(s: GameState): number {
  return satSpec(s.orbital.design, currentSatTech(s)).chipW;
}

/**
 * 一年里能给在轨的芯片，W/年（阶段二起产线规划的上限用）：外购能力（配额 + 超配额上限）+ Terafab 现在的产出 + 在建模块满良率的产能
 * − Optimus 按年产目标要的机载芯片。都是芯片页上的公开读数。
 */
function orbitChipSupplyWPerYear(v: View): number {
  const s = v.s, c = s.chips;
  let building = 0;
  for (const p of activeOf(v, 'terafabModule')) building += moduleCapacityWPerYear(p.size);
  const optimus = optimusChipNeedWPerYear(s, optimusTargetPerYear());
  return Math.max(0, purchaseCapacityWPerYear(c) + terafabOutputWPerYear(c) + building - optimus);
}

/**
 * 产线规划：门槛还差多少颗 ÷ 计划期 = 年产目标，颗/年。缺口扣掉待发射（含因壳层上限扣在 held 里）的卫星。
 * 阶段二起再加一道上限：年产要的芯片不超过 orbitChipSupplyWPerYear × POLICY_LINE_CHIP_HEADROOM（见文件头「M4-I」）。
 */
function satTargetPerYear(v: View, rich: boolean): number {
  const s = v.s;
  const per = satEffW(s);
  if (!(per > 0)) return 0;
  const missing = Math.max(0, orbitalGoalW(s) - s.orbital.metrics.effectiveW);
  let queued = 0;
  for (const m of s.orbital.manifest) queued += m.count * specEffectiveW(m.spec);
  for (const m of s.orbital.held) queued += m.count * specEffectiveW(m.spec);
  const needSats = Math.max(0, missing - queued) / per;
  const target = needSats / (rich ? POLICY_SAT_PLAN_YEARS_RICH : POLICY_SAT_PLAN_YEARS);
  if (s.phase.current < 2) return target;
  const chipW = satChipW(s);
  if (!(chipW > 0)) return target;
  return Math.min(target, (orbitChipSupplyWPerYear(v) * POLICY_LINE_CHIP_HEADROOM) / chipW);
}

/**
 * 扩建立项（buildout）：关键路径项目的资金档、卫星产线、发射台、地面机房、Terafab；阶段二起再加 Starship V3、环评扩容、
 * Terafab 模块、Optimus 产线（见文件头「M4-I」）。
 */
function buildout(v: View, out: Action[]): void {
  const s = v.s;
  const o = s.orbital;
  const p2 = s.phase.current >= 2;
  const broke = v.cashTight && v.cashLow;
  // 关键路径：复飞、加注（开局就在建；被砍过就重立）
  for (const t of ['starshipReflight', 'orbitalRefueling'] as const) {
    if (!startedOf(s, t)) { out.push({ type: 'startProject', template: t, size: 1, powerSource: null }); continue; }
    for (const p of activeOf(v, t)) {
      const want = POLICY_RUSH_CRITICAL && !v.cashTight ? 3 : 2;
      if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
    }
  }
  // 卫星产线：按当前阶段门槛的缺口扩（阶段二起受芯片上限约束，见 satTargetPerYear）；同时最多一个扩产项目在建
  const lines = activeOf(v, 'satelliteLine');
  const plannedLine = o.lineCapacityPerYear + lines.reduce((a, p) => a + p.size, 0);
  const target = satTargetPerYear(v, v.cashRich);
  const extra = v.cashRich ? POLICY_RICH_EXTRA_CONCURRENT : 0;
  if (lines.length === 0 && target > plannedLine && !broke) {
    const step = Math.max(POLICY_LINE_MIN_STEP, Math.round((target - plannedLine) / POLICY_LINE_MIN_STEP) * POLICY_LINE_MIN_STEP);
    out.push({ type: 'startProject', template: 'satelliteLine', size: step, powerSource: null });
  }
  // 阶段二：Starship V3（200 吨，一次性）。发射是阶段二最硬的卡点（设计第 11 节），进阶段二就立。
  if (p2 && !startedOf(s, 'starshipV3') && !broke) out.push({ type: 'startProject', template: 'starshipV3', size: 1, powerSource: null });
  // 阶段二：V3 与环评扩容是发射的关键路径，花费比芯片小两个量级，不缺钱就开加急档（同复飞、加注）
  if (p2) {
    for (const t of ['starshipV3', 'launchSiteExpansion'] as const) {
      for (const p of activeOf(v, t)) {
        const want = broke ? 2 : 3;
        if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
      }
    }
  }
  // 发射台：产线年产量要多少次飞行（加注演示另算）。阶段二起按扩容后的能力规划（padCapExpanded），并发上限放宽。
  const pads = activeOf(v, 'launchPad');
  const satMass = o.design.massKg;
  const flightsNeeded = (Math.max(plannedLine, target) * satMass) / s.launch.starship.payloadKg * POLICY_LAUNCH_HEADROOM
    + (s.launch.starship.refuelsDone < 1 ? REFUEL_MISSION_FLIGHTS : 0);
  const nPads = s.launch.starship.pads;
  let capPlanned = 0;
  if (p2) {
    for (let i = 0; i < nPads + pads.length; i++) capPlanned += padCapExpanded(s, i);
  } else {
    capPlanned = starshipFlightsPerYearCap(s);
    for (let i = 0; i < pads.length; i++) capPlanned += padCap(s, nPads + i);
  }
  const maxPads = (p2 ? POLICY_MAX_CONCURRENT_PADS_LATE : POLICY_MAX_CONCURRENT_PADS) + extra;
  if (pads.length < maxPads && capPlanned < flightsNeeded && !broke) {
    out.push({ type: 'startProject', template: 'launchPad', size: 1, powerSource: null });
  }
  // 阶段二：环评扩容。一天多次档解锁、立项不再被节点挡住（deepFoundation）以后，把还压在 FAA 上限下的台都扩一次。
  if (p2 && techUnlocked(s, 'padCapMultiDaily') && techProjectLock(s, 'launchSiteExpansion') === null && !broke) {
    const exp = activeOf(v, 'launchSiteExpansion').length;
    if (exp < POLICY_MAX_CONCURRENT_PADS_LATE && envExpansionsNeeded(s, exp) > 0) {
      out.push({ type: 'startProject', template: 'launchSiteExpansion', size: 1, powerSource: null });
    }
  }
  // 地面机房：钱、电、芯片都不卡时扩（自建电源，不排并网队）。阶段二起芯片的利用率要低于 POLICY_P2_GROUND_DC_CHIP_UTIL：
  // 门槛按在轨算力算，芯片紧的时候新机房会把芯片从卫星那边分走（chipOrders 按需求分份额）。
  const dcs = activeOf(v, 'groundDataCenter');
  const chipsOk = p2 ? v.util.chips < POLICY_P2_GROUND_DC_CHIP_UTIL : !tight(v, 'chips');
  if (dcs.length < POLICY_MAX_CONCURRENT_DC + extra && !v.cashTight && !v.cashLow && !tight(v, 'power') && chipsOk) {
    out.push({ type: 'startProject', template: 'groundDataCenter', size: POLICY_DC_SIZE_W, powerSource: 'self' });
  }
  // Terafab 一期：阶段一在芯片卡住、钱不紧时立；阶段二起直接立（百吉瓦要的芯片外购配额供不上，模块要一期完工后才能立）。
  // 加急档：阶段一钱不紧就开，阶段二不缺钱就开。一期按“成熟硬件”拖期（2–4 倍），它晚一年，阶段二的芯片就要多靠外购撑一年
  // （参考线种子 11 抽到约 5 倍，一期立项后 8.7 年才完工，阶段二用了 87 分钟）；阶段一的瓶颈主要是发射和电力，加急多花的钱
  // 不挡阶段一的门槛（见文件头「M4-I」）。
  if (!startedOf(s, 'terafab') && (p2 ? !broke : tight(v, 'chips') && !v.cashTight)) {
    out.push({ type: 'startProject', template: 'terafab', size: 1, powerSource: null });
  }
  for (const p of activeOf(v, 'terafab')) {
    const want = (p2 ? broke : v.cashTight) ? 2 : 3;
    if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
  }
  if (!p2) return;
  // Terafab 模块：钱不紧就开加急档（芯片是阶段二最长的一段，模块晚一年就要多靠外购撑一年）。钱紧时回到正常档：模块造价是
  // 百亿美元级，加急多花的 60% 会挤掉卫星和芯片订单（参考线试过“不缺钱就加急”，阶段二中位慢了约 3 分钟）。
  for (const p of activeOf(v, 'terafabModule')) {
    const want = v.cashTight ? 2 : 3;
    if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
  }
  terafabModules(v, out, broke);
  optimusLines(v, out, broke);
}

/**
 * 阶段二起一年要的芯片，W/年（Terafab 规划用）：在轨算力离 orbitalGoalW 还差的（扣掉待发射的）按 POLICY_TERAFAB_PLAN_YEARS 补齐要的
 * 芯片，加 Optimus 按年产目标要的机载芯片。
 */
function plannedChipNeedWPerYear(v: View): number {
  const s = v.s;
  const per = satEffW(s), chipW = satChipW(s);
  let orbit = 0;
  if (per > 0 && chipW > 0) {
    let queued = 0;
    for (const m of s.orbital.manifest) queued += m.count * specEffectiveW(m.spec);
    const missing = Math.max(0, orbitalGoalW(s) - s.orbital.metrics.effectiveW - queued);
    orbit = (missing / per) * chipW / POLICY_TERAFAB_PLAN_YEARS;
  }
  return orbit + optimusChipNeedWPerYear(s, optimusTargetPerYear());
}

/** 一年能拿到的芯片，W/年（满良率口径）：外购能力 + Terafab 一期与已建模块的满良率产能 + 在建模块的产能。 */
function plannedChipSupplyWPerYear(v: View): number {
  const c = v.s.chips;
  let w = purchaseCapacityWPerYear(c) + (c.terafab.built ? c.terafab.capacityWPerYear : 0);
  for (const m of c.modules) if (m.id !== 'tf0') w += m.capacityWPerYear;
  for (const p of activeOf(v, 'terafabModule')) w += moduleCapacityWPerYear(p.size);
  return w;
}

/**
 * 阶段二：Terafab 模块（设计 10.1：芯片卡住时立，规模 = 缺口 × POLICY_TERAFAB_GAP_MULT）。缺口取两者大的：芯片在卡时，芯片压力的
 * 需求 − 供给 − 在建模块满良率的产能；钱不紧时，按目标算的一年要的芯片（plannedChipNeedWPerYear）− 一年能拿到的
 * （plannedChipSupplyWPerYear）——发射卡住的头两年卫星少造，芯片压力看不出后面要多少，而那时省下的钱正好建厂。规模折成片/月，
 * 按 POLICY_TERAFAB_MODULE_STEP 向上取整，造价不超过 POLICY_TERAFAB_MODULE_BUDGET_DAYS 天的日预算。一期完工后才能立；同时在建
 * 不超过 POLICY_MAX_CONCURRENT_MODULES 个，总数不超过 TERAFAB_MAX_MODULES。
 * 第一个模块不等：一期完工就立一个最小的（POLICY_TERAFAB_MODULE_STEP）。第一个同类项目按“成熟硬件”拖期（START 的 Elon 时间
 * 2–4 倍），之后的按“例行”（1.1–1.8 倍）；拖期类别立项时是公开的。
 */
function terafabModules(v: View, out: Action[], broke: boolean): void {
  const s = v.s;
  if (broke || !doneOf(s, 'terafab')) return;
  const building = activeOf(v, 'terafabModule');
  if (building.length >= POLICY_MAX_CONCURRENT_MODULES) return;
  let n = 0;
  for (const p of s.projects.list) if (p.template === 'terafabModule' && p.status !== 'cancelled') n++;
  if (n >= TERAFAB_MAX_MODULES) return;
  if (n === 0) { out.push({ type: 'startProject', template: 'terafabModule', size: POLICY_TERAFAB_MODULE_STEP, powerSource: null }); return; }
  let gap = 0;
  if (tight(v, 'chips')) {
    gap = s.chips.pressure.demand - s.chips.pressure.supply;
    for (const p of building) gap -= moduleCapacityWPerYear(p.size);
  }
  if (!v.cashTight) gap = Math.max(gap, plannedChipNeedWPerYear(v) - plannedChipSupplyWPerYear(v));
  if (!(gap > 0)) return;
  const perWaferMonth = moduleCapacityWPerYear(1);
  const want = Math.ceil((gap * POLICY_TERAFAB_GAP_MULT) / perWaferMonth / POLICY_TERAFAB_MODULE_STEP) * POLICY_TERAFAB_MODULE_STEP;
  const afford = Math.floor((v.budgetDaily * POLICY_TERAFAB_MODULE_BUDGET_DAYS) / terafabModuleCostUsd(1) / POLICY_TERAFAB_MODULE_STEP)
    * POLICY_TERAFAB_MODULE_STEP;
  const size = Math.min(want, afford);
  if (size >= POLICY_TERAFAB_MODULE_STEP) out.push({ type: 'startProject', template: 'terafabModule', size, powerSource: null });
}

/** Optimus 年产目标，台/年 = 阶段二门槛 × POLICY_OPTIMUS_TARGET_MARGIN（设计 10.1）。 */
function optimusTargetPerYear(): number {
  return PHASE2_OPTIMUS_PER_YEAR * POLICY_OPTIMUS_TARGET_MARGIN;
}

/**
 * 阶段二：Optimus 产线（设计 10.1：产能不足就立）。各线满产合计（含在建产线，按同样的科技倍数）低于年产目标时立一条，规模 = 差额
 * 按 POLICY_OPTIMUS_LINE_STEP 向上取整、不超过单线上限；同时最多一条在建。
 */
function optimusLines(v: View, out: Action[], broke: boolean): void {
  const s = v.s;
  if (broke || activeOf(v, 'optimusLine').length > 0) return;
  const mul = techEffect(s, 'optimusLineCap');
  const short = optimusTargetPerYear() - optimusCapacityPerYear(s);
  if (!(short > 0)) return;
  const size = Math.min(OPTIMUS_CAPACITY_PER_YEAR, Math.ceil(short / mul / POLICY_OPTIMUS_LINE_STEP) * POLICY_OPTIMUS_LINE_STEP);
  if (optimusLineBlockedReason(s, size) === null) out.push({ type: 'startProject', template: 'optimusLine', size, powerSource: null });
}

/** 生产配置（production）之二：芯片订单与地面 / 在轨份额。 */
function chipOrders(v: View, out: Action[]): void {
  const s = v.s, c = s.chips;
  // 订单：配额；芯片卡而钱不紧时加到超配额上限（加价）
  let order = tight(v, 'chips') && !v.cashTight ? purchaseCapacityWPerYear(c) : c.quotaWPerYear;
  // 份额：按需求。在轨 = 产线一年要的芯片；地面 = 有电（含在路上的自建电源）而没装芯片的机位，加上在建机房的规模
  // （电力卡住时在建机房不算：建成了也没电）；阶段二起再加 Optimus 按年产目标一年要的机载芯片（C 包交接）。
  // 平台占比按规格档（orbital.busShareOf；ai1 就是 SAT_BUS_MASS_SHARE，阶段一逐位不变）。
  const o = s.orbital;
  const sats = Math.min(o.productionPerYear, o.lineCapacityPerYear);
  const orbitNeed = sats * s.orbital.design.massKg * (1 - busShareOf(s.orbital.design.sizeClass)) * s.orbital.design.computeShare * currentSatTech(s).computeWPerKg;
  let groundNeed = 0;
  for (const x of s.ground.sites) groundNeed += Math.max(0, Math.min(x.capacityW, x.gridW + x.selfPowerW + x.pendingSelfPowerW) - x.chipW);
  if (!tight(v, 'power')) for (const p of v.active) if (p.template === 'groundDataCenter') groundNeed += p.size;
  if (s.phase.current >= 2) groundNeed += optimusChipNeedWPerYear(s, optimusTargetPerYear());
  const total = orbitNeed + groundNeed;
  // 阶段二起订单按需求下：钱不紧时 = 需求 − Terafab 的产出，夹在配额与外购上限之间（阶段一的“芯片卡住才加到上限”是二选一：
  // 外购上限比需求高时，压力读数显示不卡，订单就停在配额，产线按上限规划却拿不到芯片）
  if (s.phase.current >= 2) {
    order = v.cashTight ? c.quotaWPerYear : Math.min(purchaseCapacityWPerYear(c), Math.max(c.quotaWPerYear, total - terafabOutputWPerYear(c)));
  }
  let orbital = total > 0 ? orbitNeed / total : c.split.orbital;
  if (orbitNeed > 0 && orbital < SAT_MIN_SHARE) orbital = SAT_MIN_SHARE;
  orbital = Math.round(orbital * 20) / 20; // 按 5% 取整，界面上的滑杆也是这个粒度
  // 阶段二起地面有需求时至少留 SAT_MIN_SHARE：份额为 0 的一方领不到公共库存（chips.takeChips），Optimus 会停产（C 包交接）
  if (s.phase.current >= 2 && groundNeed > 0 && orbital > 1 - SAT_MIN_SHARE) orbital = 1 - SAT_MIN_SHARE;
  const changeSplit = Math.abs(orbital - c.split.orbital) > POLICY_SPLIT_HYSTERESIS || (orbitNeed > 0 && c.split.orbital === 0);
  const changeOrder = Math.abs(order - c.orderWPerYear) > POLICY_ORDER_HYSTERESIS * Math.max(order, c.orderWPerYear);
  if (changeSplit || changeOrder) {
    const sp = changeSplit ? { ground: 1 - orbital, orbital } : { ...c.split };
    out.push({ type: 'setChipOrders', wattsPerYear: changeOrder ? order : c.orderWPerYear, split: sp });
  }
}

/**
 * 算力分配（computeAlloc，M4-F；设计 5.8）：阶段二起按边际价值分 现货出租 / 服务 / 训练，发 setComputeAllocation。
 * 阶段一什么都不发（调度方 R-7：阶段一的节奏基线不动，开局的服务 / 训练各半；这个域阶段一也不开放委托，见 oversight.domainUnavailableReason）。
 * 三项的边际价值，美元/(FLOP/s)/年（都是公开读数，compute.ts）：
 *   v_lease = 现货价（spotUsdPerFlopsYear），现货市场吃不下（rent.spotCapW）的部分为 0；
 *   v_serve = 服务每 FLOP/s 的年收入（serveUsdPerFlopsYear），需求吃满（serve.marketCapPerYear）以后的部分为 0；
 *   v_train = 训练的影子价（trainShadowUsdPerFlopsYear：TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR × 芯片折算 × (1 + 落后前沿的量级)）；
 *   回传带宽封顶（compute.sellableW）以外的部分，出租与服务的价值为 0。
 * 训练的价值随投入递减：Grok 的能力随训练算力的对数涨（research.grokGFromInputs），训练拿 T 瓦时每瓦的边际价值 = v_train × 可分配 / T。
 * 所以按价值从高到低填出租与服务：一项只填到它的价值仍高于训练的边际价值为止（累计卖出 ≤ 可分配 × (1 − v_train / v)），同时不超过
 * 它的市场容量和剩下的回传余量；其余给训练。现货与服务谁先填时，现在份额大的那一项占 POLICY_COMPUTE_ALLOC_SWITCH_MARGIN 的优势
 * （两者都线性挣钱，价值接近时不来回整块翻）。服务至少留 POLICY_COMPUTE_SERVE_MIN_SHARE（回传余量够的话）。出租与服务的份额按 1%
 * 向下取整（请求卖出的不超过回传余量），训练拿余数。三项里最大的变化超过 POLICY_COMPUTE_ALLOC_HYSTERESIS 才改；现在的分法要卖的
 * 超出了回传余量（余量缩了，或可分配的涨了）时不等滞回，马上改。
 */
function computeAlloc(v: View, out: Action[]): void {
  const s = v.s;
  if (s.phase.current < 2) return;
  const c = s.compute, m = c.metrics, a = c.alloc;
  const leased = Math.min(m.totalW, activeLeasedW(c)); // 合同功率（回传封顶砍掉的那部分也算，份额是按它之外的可分配算的）
  const rest = m.totalW - leased;
  if (!(rest > 0)) return;
  const vTrain = trainShadowUsdPerFlopsYear(s);
  const sv = c.serve;
  const lease = { v: spotUsdPerFlopsYear(s), capW: c.rent.spotCapW, w: 0 };
  // 需求吃满时的服务功率 = 现在的服务功率 × 需求 / 服务能力（服务能力与服务功率成正比）。
  const serve = { v: serveUsdPerFlopsYear(s), capW: sv.capacityPerYear > 0 ? (m.serveW * sv.marketCapPerYear) / sv.capacityPerYear : 0, w: 0 };
  const room = Math.max(0, sellableW(s) - leased);
  const serveFirst = serve.v * (a.serve >= a.lease ? POLICY_COMPUTE_ALLOC_SWITCH_MARGIN : 1)
    >= lease.v * (a.lease > a.serve ? POLICY_COMPUTE_ALLOC_SWITCH_MARGIN : 1);
  let sold = 0;
  for (const g of serveFirst ? [serve, lease] : [lease, serve]) {
    if (!(g.v > vTrain)) continue;
    let w = rest * (1 - vTrain / g.v) - sold;
    if (w > g.capW) w = g.capW;
    if (w > room - sold) w = room - sold;
    if (w > 0) { g.w = w; sold += w; }
  }
  const minServe = Math.min(POLICY_COMPUTE_SERVE_MIN_SHARE * rest, Math.max(0, room - lease.w));
  if (serve.w < minServe) serve.w = minServe;
  const floorPct = (x: number): number => Math.floor(x * 100 + 1e-9) / 100; // 1e-9：只吸收浮点误差
  const leaseShare = floorPct(lease.w / rest);
  const serveShare = Math.min(1 - leaseShare, floorPct(serve.w / rest));
  const trainShare = Math.max(0, Math.round((1 - leaseShare - serveShare) * 100) / 100);
  const change = Math.max(Math.abs(leaseShare - a.lease), Math.abs(serveShare - a.serve), Math.abs(trainShare - a.train));
  const overRoom = (a.lease + a.serve) * rest > room * (1 + 1e-9);
  if (change > POLICY_COMPUTE_ALLOC_HYSTERESIS + 1e-9 || (overRoom && change > 1e-9)) { // 1e-9：份额是 1% 的整数倍，差正好 5% 不算超过
    out.push({ type: 'setComputeAllocation', lease: leaseShare, serve: serveShare, train: trainShare });
  }
}

/** 研究要缓解的需求。labour、optimus、lunar 是 M4-I 加的（阶段二的人手、Optimus 门槛；阶段三的月面）。 */
type ResearchNeed = 'launch' | 'orbital' | 'power' | 'chips' | 'cash' | 'grok' | 'labour' | 'optimus' | 'lunar' | 'safety';

/**
 * 每种需求能被哪些效果键缓解（按优先级）。发射：发射台周转（多飞）→ 失败率（少停飞）→ 整星比功率（同样的功率少发射质量）；
 * 在轨：整星比功率 → 卫星平台成本 → 抗辐射与壳层容量；资金：入轨成本、卫星平台成本、Starlink 容量、Grok 追赶（收入）、
 * 体力市场可卖份额、芯片能效（每瓦挣得多）、研究人力单价；芯片：能效、Terafab 良率爬坡（瓦数要靠 Terafab 项目）；
 * 人手：工厂 Optimus 的人年；Optimus 门槛：产线上限、召回率；月面：遥操作、月面产出、地月架次；
 * 安全：监督容量、风险累积速度、安全研究速度、读数噪声。
 * M4-I 补了芯片耐温 satRadiatorTempGainK（与散热板面密度同类：同样的散热少用质量）和 M4 的新键（G 包交接）。
 */
const RESEARCH_NEED_KEYS: Readonly<Record<ResearchNeed, readonly (TechEffectKey | TechBonusKey)[]>> = {
  launch: ['padTurnaround', 'launchFailure', 'satPanelWPerKg', 'satRadiatorKgPerM2', 'satRadiatorTempGainK', 'satComputeWPerKg'],
  orbital: ['satPanelWPerKg', 'satRadiatorKgPerM2', 'satRadiatorTempGainK', 'satComputeWPerKg', 'satBusCost', 'satRadHardening', 'shellCapacity', 'kesslerRisk'],
  power: ['selfPowerRate', 'gridQueue'],
  chips: ['chipEfficiency', 'terafabRamp'],
  cash: ['flightCost', 'satBusCost', 'starlinkCapacity', 'grokDiffusion', 'physSaleableShare', 'chipEfficiency', 'researcherCost'],
  grok: ['grokDiffusion', 'chipEfficiency', 'researcherCost'],
  labour: ['optimusLabor'],
  optimus: ['optimusLineCap', 'optimusRecallRate', 'optimusLabor'],
  lunar: ['teleopProductivity', 'lunarProductivity', 'cislunarMultiplier'],
  safety: ['oversightSlots', 'alignmentRiskRate', 'safetyResearch', 'signalNoise'],
};
/** 没有更具体的需求时的顺序：阶段一的门槛（发射、在轨）在前。 */
const RESEARCH_NEED_FALLBACK: readonly ResearchNeed[] = ['launch', 'orbital', 'cash', 'power', 'grok', 'chips', 'safety'];
/** 阶段二起接在兜底顺序后面的 M4 需求（阶段一不加：阶段一节点的研究顺序与 M3 相同）。 */
const RESEARCH_NEED_FALLBACK_M4: readonly ResearchNeed[] = ['optimus', 'labour', 'lunar'];
const BINDING_NEED: Readonly<Record<GroupConstraint, ResearchNeed>> = {
  cash: 'cash', chips: 'chips', power: 'power', launch: 'launch', labour: 'labour',
};
const WAIT_NEED: Readonly<Record<PhaseWaitKey, ResearchNeed>> = {
  reflightProject: 'launch', reflightFlights: 'launch', refuelProject: 'launch', refuelDemo: 'launch', satLine: 'orbital', satProduction: 'orbital',
};
/** 阶段门槛项（phases.phaseThresholds 的 key）→ 没达成时要缓解的需求。阶段一的门槛走 phaseWait（更细），这里管阶段二起。 */
const THRESHOLD_NEED: Readonly<Record<string, ResearchNeed>> = { orbitalW: 'orbital', optimus: 'optimus', moonShare: 'lunar', spaceW: 'lunar' };

/** 现在的需求，按先后：监督缺口 → 正在卡的一环 → 阶段门槛在等的 → 兜底顺序（去重）。 */
function researchNeeds(v: View): ResearchNeed[] {
  const s = v.s, o = s.oversight;
  const out: ResearchNeed[] = [];
  const add = (n: ResearchNeed | null | undefined): void => { if (n != null && !out.includes(n)) out.push(n); };
  if (o.unsupervisedSlots > 0 || o.risk > 0) add('safety');
  if (v.isBinding) add(BINDING_NEED[v.binding]);
  const w = phaseWait(s);
  if (w !== null) add(WAIT_NEED[w.key]);
  if (s.phase.current >= 2) for (const t of phaseThresholds(s)) if (!t.done) add(THRESHOLD_NEED[t.key]);
  for (const n of RESEARCH_NEED_FALLBACK) add(n);
  if (s.phase.current >= 2) for (const n of RESEARCH_NEED_FALLBACK_M4) add(n);
  return out;
}

/** 节点的排序键：最靠前的需求的名次、键在那张表里的名次、每人年的效果强度（|ln 倍数| 或加量 ÷ 工作量）。没有相关效果为 Infinity。 */
function researchRank(n: TechNodeDef, needs: readonly ResearchNeed[]): { need: number; key: number; strength: number } {
  let need = Infinity, key = Infinity, strength = 0;
  for (const e of n.effects) {
    for (let i = 0; i < needs.length && i <= need; i++) {
      const k = RESEARCH_NEED_KEYS[needs[i]].indexOf(e.key);
      if (k < 0) continue;
      const str = (e.mul !== undefined ? Math.abs(Math.log(e.mul)) : Math.abs(e.add ?? 0)) / Math.max(1, n.workPersonYears);
      if (i < need || k < key || (k === key && str > strength)) { need = i; key = k; strength = str; }
      break;
    }
  }
  return { need, key, strength };
}

/**
 * 正在研究的节点：现行队列里第一个能投研究量（tech.techPreResearchable，含预研）的节点，有进度时就是它（研究量落在它身上）；
 * 没有为 null。可重复节点不算（它们只排在队尾，见 desiredResearchQueue）。阶段一里队首总是当前阶段的节点，与 M3 的判断相同。
 */
function researchInProgress(s: GameState): TechNodeDef | null {
  for (const id of s.tech.queue) {
    const n = TECH_NODES.find((x) => x.id === id);
    if (n && techPreResearchable(s, n)) return (s.tech.progress[id] ?? 0) > 0 && !s.tech.done.includes(id) ? n : null;
  }
  return null;
}

/** 节点要先研究完才能立某个项目（unlocksProject：环评扩容、质量投射器、月面掩体）。 */
const unlocksAProject = (n: TechNodeDef): boolean => n.unlocksProject !== undefined && n.unlocksProject.length > 0;

/**
 * 想要的研究队列（见文件头「自动研究」与「M4-I」）。候选 = 研究承载、没锁定、所属阶段 ≤ 当前阶段 + 1、没做完也没预研完、前置都已
 * 完成（或已预研）或也在候选里的节点。分两组：当前阶段的在前（效果马上生效），下一阶段的（预研）在后；每组里做到一半的节点最先，
 * 然后是要先研究才能立项的节点，再按需求排。最后是可重复节点的下一级（排在队尾；做到一半时就算队列满了也留在最后一格）。
 * 阶段一里当前阶段那组的顺序与 M3 相同。
 */
function desiredResearchQueue(v: View): string[] {
  const s = v.s, t = s.tech, phase = s.phase.current;
  const have = (id: string): boolean => t.done.includes(id) || t.preResearched.includes(id);
  const cand = new Map<string, TechNodeDef>();
  for (let grew = true; grew;) {
    grew = false;
    for (const n of TECH_NODES) {
      if (cand.has(n.id) || n.locked || n.carrier.kind !== 'research' || n.phase > phase + 1 || have(n.id)) continue;
      if (n.prereqs.every((p) => have(p) || cand.has(p))) { cand.set(n.id, n); grew = true; }
    }
  }
  const needs = researchNeeds(v);
  const ranked = [...cand.values()].map((n, i) => ({ n, i, r: researchRank(n, needs) }));
  // 两个 Infinity 相减是 NaN（假值），自然落到下一个比较键
  ranked.sort((a, b) => (unlocksAProject(a.n) ? 0 : 1) - (unlocksAProject(b.n) ? 0 : 1)
    || a.r.need - b.r.need || a.r.key - b.r.key || b.r.strength - a.r.strength || a.i - b.i);
  const order: string[] = [];
  const place = (n: TechNodeDef): void => {
    if (order.includes(n.id)) return;
    for (const p of n.prereqs) { const pn = cand.get(p); if (pn) place(pn); }
    order.push(n.id);
  };
  // 做到一半的节点先做完再换（瓶颈来回切换时不让研究量散落在几个半成品上）；下一阶段的半成品排在当前阶段的节点之后
  const prog = researchInProgress(s);
  for (const next of [false, true]) {
    if (prog !== null && cand.has(prog.id) && (prog.phase > phase) === next) place(prog);
    for (const x of ranked) if ((x.n.phase > phase) === next) place(x.n);
  }
  const q = order.slice(0, TECH_QUEUE_MAX);
  // 可重复节点的下一级（已完成、没到上限、所属阶段已到；G 包交接：原来做完第一级就被换出队列，留下半截进度）
  for (const n of TECH_NODES) {
    if (!n.repeatable || !t.done.includes(n.id) || !techPreResearchable(s, n) || q.includes(n.id)) continue;
    if (q.length < TECH_QUEUE_MAX) q.push(n.id);
    else if ((t.progress[n.id] ?? 0) > 0) q[q.length - 1] = n.id;
  }
  return q;
}

/**
 * 自动研究（autoResearch）：按当前瓶颈和阶段门槛排研究队列（见文件头），队列与目标不同才发一个 setResearchQueue。
 * 委托了这个域时由调度员代做（同一套规则）。
 */
function autoResearch(v: View, out: Action[]): void {
  const want = desiredResearchQueue(v);
  const cur = v.s.tech.queue;
  if (want.length !== cur.length || want.some((id, i) => id !== cur[i])) out.push({ type: 'setResearchQueue', queue: want });
}

/**
 * 研究支出（玩家的预算，不是业务域）：开局水平，研发自动化宣布以后乘 WM_AR_SURGE_MULT；现金少而钱紧时降到 POLICY_RESEARCH_TIGHT_SHARE 倍，
 * 已经降过的（现行支出不高于降后的水平）要等钱不紧了才恢复（免得每周来回改）。研发自动化那一刻还在开局水平的，不算降过。
 * 排不出队列时降到 POLICY_RESEARCH_IDLE_SHARE 倍的维持水平，不随研发自动化加码，也不等钱紧；有新节点可排后自动恢复。
 * M4-I 起队列含下一阶段的预研节点和可重复节点的下一级（调度方 R-8），所以当前阶段的树做完不再降：要当前与下一阶段的树都做完、
 * 可重复节点也到了上限才降。
 */
function researchSpend(v: View, out: Action[]): void {
  const s = v.s, cur = s.grok.researchUsdPerYear;
  const full = GROK_RESEARCH_USD_PER_YEAR_START * (s.events.announced.includes('ms:AR') ? WM_AR_SURGE_MULT : 1);
  const cut = full * POLICY_RESEARCH_TIGHT_SHARE;
  const wasCut = cur <= cut * (1 + POLICY_RESEARCH_SPEND_HYSTERESIS);
  let want = v.cashTight && (v.cashLow || wasCut) ? cut : full;
  const idle = GROK_RESEARCH_USD_PER_YEAR_START * POLICY_RESEARCH_IDLE_SHARE;
  if (want > idle && desiredResearchQueue(v).length === 0) want = idle;
  if (Math.abs(cur - want) > POLICY_RESEARCH_SPEND_HYSTERESIS * want) out.push({ type: 'setResearchSpend', usdPerYear: want });
}

/** 默认策略要的“自动研究”委托：档位，和为它准备的治理团队年预算（美元/年）。 */
interface AutoResearchPlan {
  autonomy: Autonomy;
  governanceUsdPerYear: number;
}

/**
 * 自动研究的委托（自动玩家自己的决定，不是业务域；见文件头「监督」）。不该管时返回 null（不碰现状）：没解锁“调度员”或“自动研究”、
 * 还没越过研发自动化（之前委托拿不到提速，只占格），或者对齐风险已到事故线而现在没委托（有委托就可能出事，不新委托）。
 * 档位从完全自主往下找：其余委托的占用 + 这一档的占用，乘 (1 + POLICY_AUTORESEARCH_HEADROOM)，放得进现有治理预算（至少补到下限）
 * 的容量就选它；放不下就算要补多少治理预算（governanceBudgetForCapacity），不超过上限就补，超过就试低一档。上限：现金少而钱紧时
 * 是现有预算（不补），否则是受管资金池平滑年营收的 POLICY_GOVERNANCE_MAX_REVENUE_SHARE（不低于现有预算）。一档都放不下就收回。
 */
function autoResearchPlan(v: View): AutoResearchPlan | null {
  const s = v.s, o = s.oversight;
  if (!techUnlocked(s, 'dispatcher') || !techUnlocked(s, 'autoResearch') || !pastResearchAutomation(s)) return null;
  if (o.delegations.autoResearch.autonomy === 0 && o.risk >= ALIGNMENT_INCIDENT_RISK) return null;
  // “其余”不含岗位交给 Grok 占的格：自动研究先选档，岗位交给 Grok 只用剩下的余格（jobsToGrokPlan；阶段一份额为 0，与 M3 相同）
  const others = oversightUsage(s) - domainSlots(s, 'autoResearch') - jobsToGrokSlots(s);
  const govBase = Math.max(o.governanceUsdPerYear, POLICY_GOVERNANCE_USD_PER_YEAR);
  const capBase = capacityWithGovernance(s, govBase);
  const govMax = v.cashTight && v.cashLow ? govBase : Math.max(govBase, POLICY_GOVERNANCE_MAX_REVENUE_SHARE * governedRevenuePerYear(s));
  for (let a = MAX_AUTONOMY; a >= 1; a--) {
    const need = (others + autoResearchSlots(s, a)) * (1 + POLICY_AUTORESEARCH_HEADROOM);
    if (need <= capBase) return { autonomy: a as Autonomy, governanceUsdPerYear: govBase };
    const gov = governanceBudgetForCapacity(s, need);
    if (gov <= govMax) return { autonomy: a as Autonomy, governanceUsdPerYear: gov > govBase ? gov : govBase };
  }
  return { autonomy: 0, governanceUsdPerYear: govBase };
}

/**
 * 监督（玩家的预算与自动研究的委托；见文件头「监督」）：自动研究按 autoResearchPlan 委托或改档，其余业务域一概不碰；
 * 有业务域委托出去（含这次要委托的自动研究）或风险不为 0 时，治理团队与安全研究的年预算补到下限，治理团队再补到自动研究要的数，
 * 只往上补；没有委托、风险为 0 时不花这笔钱。先发预算再发委托（当天的监督步进先花治理预算再算容量，委托第一天就有人看着）。
 */
function oversight(v: View, out: Action[]): void {
  const s = v.s, o = s.oversight;
  const plan = autoResearchPlan(v);
  const jobs = jobsToGrokPlan(v, plan);
  let delegated = (plan !== null ? plan.autonomy > 0 : isDelegated(s, 'autoResearch')) || jobs > 0;
  for (let i = 0; i < DELEGATION_DOMAINS.length && !delegated; i++) {
    const d = DELEGATION_DOMAINS[i];
    if (d !== 'autoResearch' && isDelegated(s, d)) delegated = true;
  }
  if (delegated || o.risk > 0) {
    let gov = Math.max(o.governanceUsdPerYear, POLICY_GOVERNANCE_USD_PER_YEAR);
    if (plan !== null && plan.governanceUsdPerYear > gov) gov = plan.governanceUsdPerYear;
    const safety = Math.max(o.safetyUsdPerYear, POLICY_SAFETY_USD_PER_YEAR);
    if (gov !== o.governanceUsdPerYear || safety !== o.safetyUsdPerYear) {
      out.push({ type: 'setOversightBudget', governanceUsdPerYear: gov, safetyUsdPerYear: safety });
    }
  }
  if (plan !== null && plan.autonomy !== o.delegations.autoResearch.autonomy) {
    out.push({ type: 'setDelegation', domain: 'autoResearch', autonomy: plan.autonomy });
  }
  if (jobs !== o.jobsToGrok.share) out.push({ type: 'setJobsToGrok', share: jobs });
}

/**
 * 岗位交给 Grok 的份额（M4-I；设计 10.1：认知类可做份额 > 0.5 且监督有余格时先交一半，再交全部）。阶段一不碰（返回现值）。
 * 余格 = 治理预算（自动研究要补的照算）下的容量 −（其余委托 + 自动研究按这次计划的一档）的占用，同样留 POLICY_AUTORESEARCH_HEADROOM
 * 的余量（自动研究先选档，见 autoResearchPlan）。每次最多升一档（POLICY_JOBS_TO_GROK_STEP）：升档要门槛够（oversight.jobsToGrokAllowed）、
 * 对齐风险没到事故线；现在的份额放不下就一档档降到放得下。只用现有容量，不为它另补治理预算。
 */
function jobsToGrokPlan(v: View, plan: AutoResearchPlan | null): number {
  const s = v.s, o = s.oversight, cur = o.jobsToGrok.share;
  if (s.phase.current < 2) return cur;
  const ar = plan !== null ? domainSlotsAt(s, 'autoResearch', plan.autonomy) : domainSlots(s, 'autoResearch');
  const base = oversightUsage(s) - jobsToGrokSlots(s) - domainSlots(s, 'autoResearch') + ar;
  const gov = Math.max(o.governanceUsdPerYear, POLICY_GOVERNANCE_USD_PER_YEAR, plan !== null ? plan.governanceUsdPerYear : 0);
  const cap = capacityWithGovernance(s, gov);
  const fits = (sh: number): boolean => (base + jobsToGrokSlots(s, sh)) * (1 + POLICY_AUTORESEARCH_HEADROOM) <= cap;
  let want = cur;
  const up = Math.min(1, cur + POLICY_JOBS_TO_GROK_STEP);
  if (up > cur && o.risk < ALIGNMENT_INCIDENT_RISK && jobsToGrokAllowed(s) && fits(up)) want = up;
  while (want > 0 && !fits(want)) want = Math.max(0, want - POLICY_JOBS_TO_GROK_STEP);
  return want;
}

/**
 * 阶段二起给 projects 线多留的日额度，美元/日（C 包交接：合并后 Optimus 的单位成本记在 Tesla 的 projects 线上，和项目抢额度；
 * 近期需求是平滑过的，跟不上 ×UNIT_RAMP_FACTOR_PER_YEAR 的爬坡）= 一年后的年产（爬一年，不超过目标）下的单位成本支出 − 现在的，
 * 摊到每天。合并前 Tesla 的钱不归资本计划管，不留。
 */
function optimusRampRoomPerDay(s: GameState): number {
  if (s.phase.current < 2 || !s.finance.merged) return 0;
  const o = s.optimus;
  const next = Math.min(optimusTargetPerYear(), Math.max(o.perYear, START.tesla.optimusProduction.value) * UNIT_RAMP_FACTOR_PER_YEAR);
  return Math.max(0, optimusExtraCostPerYear(s, next) - optimusExtraCostPerYear(s)) / DAYS_PER_YEAR;
}

function finance(v: View, out: Action[]): void {
  const s = v.s, f = s.finance;
  // 份额按各线近期需求（加下限），只在钱不够分时起作用；阶段二起 projects 线另加 Optimus 爬坡要的（optimusRampRoomPerDay）
  const d: Record<CapexLine, number> = { ...f.budget.demandSmooth };
  d.projects += optimusRampRoomPerDay(s);
  let tot = 0;
  for (const k of CAPEX_LINES) tot += d[k];
  if (tot > 0) {
    const raw: Record<string, number> = {};
    let sum = 0;
    for (const k of CAPEX_LINES) { raw[k] = Math.max(POLICY_ALLOCATION_FLOOR, d[k] / tot); sum += raw[k]; }
    const alloc = {} as CapitalAllocation;
    let acc = 0;
    CAPEX_LINES.forEach((k, i) => {
      const x = i === CAPEX_LINES.length - 1 ? 1 - acc : Math.round((raw[k] / sum) * 1000) / 1000;
      alloc[k] = x; acc += x;
    });
    let diff = 0;
    for (const k of CAPEX_LINES) diff = Math.max(diff, Math.abs(alloc[k] - f.allocation[k]));
    if (diff > POLICY_ALLOCATION_HYSTERESIS && alloc[CAPEX_LINES[CAPEX_LINES.length - 1]] >= 0) {
      out.push({ type: 'setCapitalAllocation', allocation: alloc });
    }
  }
  // 现金少而钱紧：先发债（利率不太高时），借不到再增发（审查期内不能增发）。阶段二起钱紧就借，不等现金少：阶段二前段卡在钱上，
  // 在轨算力每年的经营现金流约是每瓦造价的一半，远高于借钱的利率（POLICY_DEBT_MAX_RATE 以上不借，杠杆上限照 economy 的规则）。
  if (v.cashTight && (v.cashLow || s.phase.current >= 2)) {
    const e = 'spacex'; // 受管资金池的主体（合并后现金进 group，债务仍记在 SpaceX 名下）
    const room = debtCapacity(s, e);
    if (room > 0 && entityDebtRate(s, e) < POLICY_DEBT_MAX_RATE) {
      out.push({ type: 'issueDebt', entity: e, usd: room * POLICY_DEBT_DRAW_SHARE });
    } else if (!isMergerReview(s)) {
      const er = equityRoom(s, e);
      if (er > 0) out.push({ type: 'raiseEquity', entity: e, usd: er * POLICY_EQUITY_DRAW_SHARE });
    }
  }
}

/** 日常操作的一段：属于哪个业务域，以及怎么算（读 View，往 out 里追加行动）。 */
interface RoutinePart {
  domain: DelegationDomain;
  run: (v: View, out: Action[]) => void;
}

/** 日常操作的各段，按 M2 默认策略原来的顺序（见文件头）。每个业务域至少一段。 */
const ROUTINE: readonly RoutinePart[] = [
  { domain: 'launchOps', run: launchPlan },
  { domain: 'production', run: satellites },
  { domain: 'buildout', run: buildout },
  { domain: 'production', run: chipOrders },
  { domain: 'computeAlloc', run: computeAlloc },
  { domain: 'autoResearch', run: autoResearch },
];

/** 壳层的负载 =（在轨 + 等发射 + 因上限扣着的、发往这个壳层的卫星）/ 容量。 */
function shellLoad(s: GameState, id: ShellId): number {
  const o = s.orbital;
  let n = o.shells[id].sats;
  for (const m of o.manifest) if (m.spec.shell === id) n += m.count;
  for (const m of o.held) if (m.spec.shell === id) n += m.count;
  const cap = shellCapacity(s, id);
  return cap > 0 ? n / cap : Infinity;
}

/**
 * 阶段二起的玩家设置（setSatelliteSizeClass、setSatelliteShell、setUnitTarget 不在任何业务域的行动表里，调度员不做；见文件头「M4-I」）：
 *   规格档：POLICY_P2_SIZE_CLASS（重型。产线投资按颗算、同一条产线每颗约 6.9 倍质量；壳层利用率低。代价是平台成本的学习曲线按颗数走，
 *     每 kg 贵一些——芯片才是阶段二的大头，这点差别不改结论）。只在阶段二换：正常玩到阶段三时早已是重型；阶段三的规格档归 I-b
 *     （直接摆到阶段三的局面不在第一天把月面产线按旧规格配好的套件换掉）；
 *   壳层：现在的壳层负载过 KESSLER_WARN_UTILIZATION、另一个更空时换过去（设计 10.1）；
 *   Optimus 年产目标：optimusTargetPerYear。
 * 返回这次是否换了规格档：换的那次询问不跑日常操作（它们按换之前的设计算，会把产线按 AI1 的颗数扩、发射按 AI1 的质量配）。
 */
function playerSettings(v: View, out: Action[]): boolean {
  const s = v.s, d = s.orbital.design;
  if (s.phase.current < 2) return false;
  const resize = s.phase.current === 2 && d.sizeClass !== POLICY_P2_SIZE_CLASS;
  if (resize) out.push({ type: 'setSatelliteSizeClass', sizeClass: POLICY_P2_SIZE_CLASS });
  const here = shellLoad(s, d.shell);
  for (const id of SHELL_IDS) {
    if (id !== d.shell && here > KESSLER_WARN_UTILIZATION && shellLoad(s, id) < here) { out.push({ type: 'setSatelliteShell', shell: id }); break; }
  }
  const target = optimusTargetPerYear();
  if (s.optimus.targetPerYear !== target) out.push({ type: 'setUnitTarget', target: 'optimus', value: target });
  return resize;
}

/**
 * 默认策略（“合理的普通玩家”）：决策回答 + 没委托出去的各段日常操作（ROUTINE 顺序）+ 阶段二起的玩家设置 + 融资 + 研究支出 + 监督
 * （预算、自动研究的委托、岗位交给 Grok）。阶段一没有玩家设置这一段，与 M3 的拼接关系相同。
 */
export const defaultPolicy: Policy = (s0) => {
  const s = s0 as GameState;
  const v = makeView(s);
  const out: Action[] = [];
  const d = s.events.pending;
  if (d !== null) out.push(answerAction(v, d));
  const settings: Action[] = [];
  const resize = playerSettings(v, settings);
  for (let i = 0; i < ROUTINE.length && !resize; i++) {
    const r = ROUTINE[i];
    if (!isDelegated(s, r.domain)) r.run(v, out);
  }
  for (const a of settings) out.push(a);
  finance(v, out);
  researchSpend(v, out);
  oversight(v, out);
  return out;
};

/** 测试与工具用：这个策略只读到的“资金紧”判断（与 makeView 一致）。 */
export function policyCashTight(s: GameState): boolean {
  return makeView(s).cashTight;
}

// ============================================================================
// M3：按业务域拆出的日常操作（调度员用；见文件头）
// ============================================================================

/** 一个业务域的日常操作：纯函数，只读状态，只返回这个域允许的行动类型。 */
export type DomainPolicy = (s: Readonly<GameState>) => Action[];

/** 由 ROUTINE 里属于域 d 的各段拼成域函数（各段在同一个状态上算，按 ROUTINE 里的相对顺序拼接）。 */
function domainPolicy(d: DelegationDomain): DomainPolicy {
  const parts = ROUTINE.filter((r) => r.domain === d).map((r) => r.run);
  return (s0) => {
    const v = makeView(s0 as GameState);
    const out: Action[] = [];
    for (let i = 0; i < parts.length; i++) parts[i](v, out);
    return out;
  };
}

/** 各业务域的日常操作（调度员 dispatcher.ts 在每日步进的第 0 步调用）。 */
export const DOMAIN_POLICIES: Readonly<Record<DelegationDomain, DomainPolicy>> = {
  launchOps: domainPolicy('launchOps'),
  production: domainPolicy('production'),
  computeAlloc: domainPolicy('computeAlloc'),
  buildout: domainPolicy('buildout'),
  autoResearch: domainPolicy('autoResearch'),
};
