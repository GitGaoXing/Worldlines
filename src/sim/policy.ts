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
// 【不做的事】不做公开承诺（项目节点只在关键项目上选“加急”）；不调算力三分（开局的服务 / 训练各半）；
// 不设经营单元目标；不做关联交易（合并前两家各花各的）。
//
// 【M3：按业务域拆分】日常操作（上面第 2–5 项）拆成几段，每段属于一个业务域（oversight.DELEGATION_DOMAINS）：
//   launchOps    发射排程     launchPlan   第 2 项的发射计划
//   production   生产配置     satellites   第 3 项的质量配比与年产目标；chipOrders 第 5 项的芯片订单与份额
//   buildout     扩建立项     buildout     第 4 项的立项与资金档
//   computeAlloc 算力分配     computeAlloc M3 第一波返回空（M2 的策略不调算力三分）；第二波按六个市场的服务边际收入 vs 训练补规则
//   autoResearch 自动研究     autoResearch M3 第一波返回空；第二波接科技树选题（至多发一个 setResearchQueue）
// ROUTINE 按 M2 默认策略原来的顺序列出这几段（发射计划 → 卫星 → 立项 → 芯片 → 算力分配 → 自动研究）。
// - defaultPolicy = 决策回答 + 按 ROUTINE 顺序拼接各段的结果 + 融资。没有任何委托时与拆分前的 M2 策略逐项相同
//   （拆分时在一整段阶段一的每个询问点上逐项比对过；tests/dispatcher.test.ts 守着拼接关系，tests/pacing.test.ts 守着节奏）。
//   已委托的域由调度员在每日步进的第 0 步代做，defaultPolicy 跳过这些域，不重复做。
// - DOMAIN_POLICIES[域](s) = 这个域的各段按 ROUTINE 里的相对顺序拼接（在同一个状态上算）。调度员（dispatcher.ts）用它，
//   只放行 oversight.DOMAIN_ACTION_TYPES[域] 里的行动类型。调度员和自动玩家用的是同一套规则。
// 融资（第 6 项）和决策回答（第 1 项）永远归玩家，不是业务域。

import {
  DAYS_PER_YEAR, PHASE1_ORBITAL_COMPUTE_W, POLICY_ALLOCATION_FLOOR, POLICY_ALLOCATION_HYSTERESIS, POLICY_CASH_CRITICAL_DAYS,
  POLICY_CASH_LOW_DAYS, POLICY_CASH_RICH_DAYS, POLICY_CASH_TIGHT_RATIO, POLICY_DC_SIZE_W, POLICY_DEBT_DRAW_SHARE,
  POLICY_DEBT_MAX_RATE, POLICY_DESIGN_MIN_GAIN, POLICY_EQUITY_DRAW_SHARE, POLICY_LAUNCH_HEADROOM, POLICY_LINE_MIN_STEP,
  POLICY_MAX_CONCURRENT_DC, POLICY_MAX_CONCURRENT_PADS, POLICY_ORDER_HYSTERESIS, POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS, POLICY_RELEASE_MIN_STEP_OOM,
  POLICY_RUSH_CRITICAL, POLICY_SAT_PLAN_YEARS, POLICY_SAT_PLAN_YEARS_RICH, POLICY_CASH_RICH_UTIL, POLICY_RICH_EXTRA_CONCURRENT, POLICY_SPLIT_HYSTERESIS, REFUEL_MISSION_FLIGHTS, SAT_BUS_MASS_SHARE,
  SAT_MIN_SHARE, type ProjectTemplateId,
} from '../data/balance';
import type { Action } from './actions';
import { analyzeBottleneck } from './bottleneck';
import { purchaseCapacityWPerYear } from './chips';
import { leaseRaiseTerms, spotBaseUsdPerWYear } from './compute';
import {
  CAPEX_LINES, dailyBudgetFor, debtCapacity, entityDebtRate, equityRoom, governedPool, type CapitalAllocation,
} from './economy';
import type { Decision } from './events';
import type { GroupConstraint } from './ids';
import { isMergerReview } from './companies';
import { padFaaCap, padTurnaroundDays, starshipFlightsPerYearCap } from './launch';
import { currentSatTech, satSpec, specEffectiveW, type SatDesign } from './orbital';
import type { Project } from './projects';
import type { GameState } from './state';
import { isDelegated, type DelegationDomain } from './oversight';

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
    default:
      return d.defaultOptionId;
  }
}

// ============================================================================
// 日常操作
// ============================================================================

/** 三项配平的最优质量配比（每项的比功率是常数，所以份额 ∝ 1 / 比功率），夹到最小份额以上。 */
function optimalDesign(s: GameState): { panelShare: number; radiatorShare: number; computeShare: number } {
  const tech = currentSatTech(s);
  const d = s.orbital.design;
  const unit = (p: number, r: number, c: number): SatDesign => ({ ...d, panelShare: p, radiatorShare: r, computeShare: c });
  const rest = d.massKg * (1 - SAT_BUS_MASS_SHARE);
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

/** 单个新发射台的年能力（次/年）：第 i 个（从 0 起）台。 */
function padCap(s: GameState, i: number): number {
  const perPad = DAYS_PER_YEAR / padTurnaroundDays(s);
  return Math.min(perPad, padFaaCap(i));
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

/** 生产配置（production）之一：卫星质量配比调到配平点；年产目标跟到产线能力。 */
function satellites(v: View, out: Action[]): void {
  const s = v.s;
  const o = s.orbital;
  // 质量配比
  const best = optimalDesign(s);
  if (satEffW(s, best) > satEffW(s) * (1 + POLICY_DESIGN_MIN_GAIN)) out.push({ type: 'setSatelliteDesign', ...best });
  // 年产目标跟到产能
  if (o.lineCapacityPerYear > 0 && o.productionPerYear < o.lineCapacityPerYear) {
    out.push({ type: 'setSatelliteProduction', perYear: o.lineCapacityPerYear });
  }
}

/** 产线规划：门槛还差多少颗 ÷ 计划期 = 年产目标，颗/年。 */
function satTargetPerYear(s: GameState, rich: boolean): number {
  const per = satEffW(s);
  if (!(per > 0)) return 0;
  const missing = Math.max(0, PHASE1_ORBITAL_COMPUTE_W - s.orbital.metrics.effectiveW);
  let queued = 0;
  for (const m of s.orbital.manifest) queued += m.count * specEffectiveW(m.spec);
  const needSats = Math.max(0, missing - queued) / per;
  return needSats / (rich ? POLICY_SAT_PLAN_YEARS_RICH : POLICY_SAT_PLAN_YEARS);
}

/** 扩建立项（buildout）：关键路径项目的资金档、卫星产线、发射台、地面机房、Terafab。 */
function buildout(v: View, out: Action[]): void {
  const s = v.s;
  const o = s.orbital;
  // 关键路径：复飞、加注（开局就在建；被砍过就重立）
  for (const t of ['starshipReflight', 'orbitalRefueling'] as const) {
    if (!startedOf(s, t)) { out.push({ type: 'startProject', template: t, size: 1, powerSource: null }); continue; }
    for (const p of activeOf(v, t)) {
      const want = POLICY_RUSH_CRITICAL && !v.cashTight ? 3 : 2;
      if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
    }
  }
  // 卫星产线（阶段一里；之后照样按缺口扩）
  const lines = activeOf(v, 'satelliteLine');
  const plannedLine = o.lineCapacityPerYear + lines.reduce((a, p) => a + p.size, 0);
  const target = satTargetPerYear(s, v.cashRich);
  const extra = v.cashRich ? POLICY_RICH_EXTRA_CONCURRENT : 0;
  if (lines.length === 0 && s.phase.current === 1 && target > plannedLine && !(v.cashTight && v.cashLow)) {
    const step = Math.max(POLICY_LINE_MIN_STEP, Math.round((target - plannedLine) / POLICY_LINE_MIN_STEP) * POLICY_LINE_MIN_STEP);
    out.push({ type: 'startProject', template: 'satelliteLine', size: step, powerSource: null });
  }
  // 发射台：产线年产量要多少次飞行（加注演示另算）
  const pads = activeOf(v, 'launchPad');
  const satMass = o.design.massKg;
  const flightsNeeded = (Math.max(plannedLine, target) * satMass) / s.launch.starship.payloadKg * POLICY_LAUNCH_HEADROOM
    + (s.launch.starship.refuelsDone < 1 ? REFUEL_MISSION_FLIGHTS : 0);
  let capPlanned = starshipFlightsPerYearCap(s);
  const nPads = s.launch.starship.pads;
  for (let i = 0; i < pads.length; i++) capPlanned += padCap(s, nPads + i);
  if (s.phase.current === 1 && pads.length < POLICY_MAX_CONCURRENT_PADS + extra && capPlanned < flightsNeeded && !(v.cashTight && v.cashLow)) {
    out.push({ type: 'startProject', template: 'launchPad', size: 1, powerSource: null });
  }
  // 地面机房：钱、电、芯片都不卡时扩（自建电源，不排并网队）
  const dcs = activeOf(v, 'groundDataCenter');
  if (dcs.length < POLICY_MAX_CONCURRENT_DC + extra && !v.cashTight && !v.cashLow && !tight(v, 'power') && !tight(v, 'chips')) {
    out.push({ type: 'startProject', template: 'groundDataCenter', size: POLICY_DC_SIZE_W, powerSource: 'self' });
  }
  // Terafab：芯片卡住、钱不紧
  if (!startedOf(s, 'terafab') && tight(v, 'chips') && !v.cashTight) {
    out.push({ type: 'startProject', template: 'terafab', size: 1, powerSource: null });
  }
}

/** 生产配置（production）之二：芯片订单与地面 / 在轨份额。 */
function chipOrders(v: View, out: Action[]): void {
  const s = v.s, c = s.chips;
  // 订单：配额；芯片卡而钱不紧时加到超配额上限（加价）
  const order = tight(v, 'chips') && !v.cashTight ? purchaseCapacityWPerYear(c) : c.quotaWPerYear;
  // 份额：按需求。在轨 = 产线一年要的芯片；地面 = 有电（含在路上的自建电源）而没装芯片的机位，加上在建机房的规模
  // （电力卡住时在建机房不算：建成了也没电）。
  const o = s.orbital;
  const sats = Math.min(o.productionPerYear, o.lineCapacityPerYear);
  const orbitNeed = sats * s.orbital.design.massKg * (1 - SAT_BUS_MASS_SHARE) * s.orbital.design.computeShare * currentSatTech(s).computeWPerKg;
  let groundNeed = 0;
  for (const x of s.ground.sites) groundNeed += Math.max(0, Math.min(x.capacityW, x.gridW + x.selfPowerW + x.pendingSelfPowerW) - x.chipW);
  if (!tight(v, 'power')) for (const p of v.active) if (p.template === 'groundDataCenter') groundNeed += p.size;
  const total = orbitNeed + groundNeed;
  let orbital = total > 0 ? orbitNeed / total : c.split.orbital;
  if (orbitNeed > 0 && orbital < SAT_MIN_SHARE) orbital = SAT_MIN_SHARE;
  orbital = Math.round(orbital * 20) / 20; // 按 5% 取整，界面上的滑杆也是这个粒度
  const changeSplit = Math.abs(orbital - c.split.orbital) > POLICY_SPLIT_HYSTERESIS || (orbitNeed > 0 && c.split.orbital === 0);
  const changeOrder = Math.abs(order - c.orderWPerYear) > POLICY_ORDER_HYSTERESIS * Math.max(order, c.orderWPerYear);
  if (changeSplit || changeOrder) {
    const sp = changeSplit ? { ground: 1 - orbital, orbital } : { ...c.split };
    out.push({ type: 'setChipOrders', wattsPerYear: changeOrder ? order : c.orderWPerYear, split: sp });
  }
}

/**
 * 算力分配（computeAlloc）：发 setComputeAllocation。M3 第一波什么都不发（M2 的默认策略不调算力三分，开局的服务 / 训练各半），
 * 所以委托这个域眼下只占监督容量。第二波在六个市场接管服务收入之后，按“服务的边际收入 vs 训练”补规则。
 */
function computeAlloc(_v: View, _out: Action[]): void {
  // 第二波实现。
}

/**
 * 自动研究（autoResearch）：选研究节点，发至多一个 setResearchQueue（队列与目标一致时不发）。M3 第一波什么都不发；
 * 第二波接科技树的选题规则（读 tech 的公开状态：可研究的节点、当前队列、瓶颈）。
 */
function autoResearch(_v: View, _out: Action[]): void {
  // 第二波实现。
}

function finance(v: View, out: Action[]): void {
  const s = v.s, f = s.finance;
  // 份额按各线近期需求（加下限），只在钱不够分时起作用
  const d = f.budget.demandSmooth;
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
  // 现金少而钱紧：先发债（利率不太高时），借不到再增发（审查期内不能增发）
  if (v.cashTight && v.cashLow) {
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

/** 默认策略（“合理的普通玩家”）：决策回答 + 没委托出去的各段日常操作（ROUTINE 顺序）+ 融资。 */
export const defaultPolicy: Policy = (s0) => {
  const s = s0 as GameState;
  const v = makeView(s);
  const out: Action[] = [];
  const d = s.events.pending;
  if (d !== null) out.push({ type: 'answerDecision', decisionId: d.id, optionId: answerFor(v, d) });
  for (let i = 0; i < ROUTINE.length; i++) {
    const r = ROUTINE[i];
    if (!isDelegated(s, r.domain)) r.run(v, out);
  }
  finance(v, out);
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
