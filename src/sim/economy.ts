// economy.ts — 集团经济：现金池、账本、融资、关联交易、资本计划与各投资线额度、市值。
//
// 【所有权】切片 state.finance。别的模块不直接改它，只通过本文件的改写接口：
//   trySpend / trySpendExact（花钱，永不透支）、earn（收入）、creditRelatedSupply（关联供货）、
//   mergePools（合并完成时由 companies 调用）。
//
// 【M2 的行为】
// - 收入由各模块调 earn 记账（Tesla、SpaceX 的经营线在 companies；租金、Grok 服务在 compute），本模块只汇总，
//   并按实体记当天的营收与经营现金流（营收 − opex − 利息 − 罚款），平滑后用于预算、杠杆和市值。
// - 资本计划（董事会）= 各投资线的份额 allocation + 松紧档 plan.stance。它只管“受管资金池”：
//   未合并时是 SpaceX 的池子，合并后是 group（六条投资线基本都是 SpaceX 付）。Tesla、Neuralink、Boring 只看现金。
//   受限的只有六条投资线对应的支出线（launchOps、groundCapex、orbitalCapex、chips、research、projects）；
//   opex、interest、fines 只看现金。规则（每天在 stepEconomy 末尾为下一天发额度）：
//     1. 预算 B = max(0, 受管池的平滑经营现金流 + 现金 × STANCE_RESERVE_DRAW_PER_YEAR[档] / 364)，美元/日。
//     2. 各线的需求 d_i = 近期请求额的平滑值（trySpend 的请求额；trySpendExact 没付成的整笔按 BUDGET_LUMP_DAYS 摊成日额）。
//     3. 钱够（Σd_i ≤ B）：每条线发 a_i = d_i，余下的 B − Σd_i 进“共享额度”，任何一条线都能用 —— 钱够时谁也不受份额限制。
//        钱不够（Σd_i > B）：加权注水。找水位 λ 使 Σ min(d_i, λ·w_i) = B，a_i = min(d_i, λ·w_i)：需求不到份额的线
//        拿满自己的需求，把余量让给别的线；其余的线按份额 w_i 分。份额为 0 的线拿不到新额度。共享额度不再补充。
//     4. 额度桶：bucket_i = min(bucket_i + a_i, BUDGET_BUCKET_DAYS × max(a_i, w_i·B))；共享额度上限 BUDGET_BUCKET_DAYS × B。
//        桶能攒几十天，所以一次约 1 亿美元的发射不会被日额度卡死。
//     5. 花钱时 spendable = min(现金, bucket_i + 共享额度)；先扣本线的桶，再扣共享额度。
// - 融资：增发（上市公司）/ 私募（Neuralink、Boring）；审查期内 Tesla、SpaceX 不能增发；季度上限；折价随信誉变差、寒冬加价；
//   增发的代价：折价（拿到的钱少于卖掉的市值）、市值的增发压力系数下降（压低之后的增发和发债额度、薪酬档进度），
//   记累计稀释比例。发债：额度 = min(杠杆上限 × 年化经营现金流, 市值上限) − 现有债务；利率 = debtRate(信誉) + 杠杆利差 + 寒冬利差，
//   浮动，作用于全部债务。利息每天按 债务 × 利率 / 364 记到 'interest'，付不出的滚进债务。
// - 关联交易：relatedPartyTransfer 与 creditRelatedSupply（未合并时）累计到 relatedParty.yearUsd。超过年度额度时，
//   对新增的超额部分罚 RELATED_PARTY_FINE_SHARE；每年第一次越线记一次诉讼、扣信誉、记日志（不会每天重复）。
// - 市值：目标 = 起点倍数 × 平滑年化营收 × 信誉系数 × (1 + projects.valuationBoost) × 寒冬系数 × 增发压力系数；
//   起点倍数 = START 市值 / 起点年化营收（所以开局市值等于 START）；市值按 MARKET_CAP_SMOOTH_DAYS 向目标靠拢。
//   Neuralink、Boring 没有营收：估值 = START 估值 × 寒冬系数 × 增发压力系数。
// - 董事会（events 按 boardIntervalDays 排程，kind 'board'）：makeBoardDecision / resolveEconomyDecision。
//
// 【不变量】所有现金池 ≥ 0 且有限；债务 ≥ 0。trySpend 保证前者。

import {
  BUDGET_BUCKET_DAYS, BUDGET_LUMP_DAYS, BUDGET_START_DAYS, CAPITAL_ALLOCATION_START, CAPITAL_PLANS, CAPITAL_STANCE_START,
  CREDIBILITY_MAX, CREDIBILITY_START, DAYS_PER_YEAR, DEBT_MAX_LEVERAGE, DEBT_MAX_SHARE_OF_MARKET_CAP, DEBT_SPREAD_FREE_LEVERAGE,
  DEBT_SPREAD_MAX, DEBT_SPREAD_PER_TURN, GROK_RESEARCH_USD_PER_YEAR_START, EQUITY_DISCOUNT_BASE, EQUITY_DISCOUNT_MAX, EQUITY_DISCOUNT_PER_CRED_POINT, EQUITY_MAX_PER_QUARTER_SHARE,
  EQUITY_OVERHANG_DAYS, EQUITY_OVERHANG_FLOOR, EQUITY_PRICE_IMPACT, FUNDING_SMOOTH_DAYS, MARKET_CAP_SMOOTH_DAYS, OCF_SMOOTH_DAYS,
  PRIVATE_ROUND_MAX_SHARE, RELATED_PARTY_CREDIBILITY_HIT, RELATED_PARTY_FINE_SHARE, RELATED_PARTY_LIMIT_USD_PER_YEAR,
  REVENUE_SMOOTH_DAYS, STANCE_LABELS, STANCE_RESERVE_DRAW_PER_YEAR, VALUATION_CRED_FLOOR, WINTER_DEBT_SPREAD,
  WINTER_EQUITY_EXTRA_DISCOUNT, WINTER_VALUATION_FACTOR, JOBS_TO_GROK_STAFF_OPEX_SHARE,
  type CapitalStance,
} from '../data/balance';
import { START } from '../data/start2027';
import { isMonthStart, isQuarterStart, isYearStart, quarterIndex } from './calendar';
import { ENTITY_IDS, ENTITY_LABELS, POOL_IDS, makePressure, type EntityId, type PoolId, type Pressure, type PublicEntityId } from './ids';
import { boardIntervalDays, isWinter, logEvent } from './events';
import { adjustCredibility, valuationBoost } from './projects';
import { isMergerReview, spacexStartProgramSpendPerYear } from './companies';
import { staffCostFactor } from './oversight';
import type { ActionResult, EconomyAction } from './actions';
import type { Decision, DecisionDraft, DecisionOption } from './events';
import type { GameState, InitContext } from './state';

// ============================================================================
// 账本
// ============================================================================

/** 收入线。 */
export const REVENUE_LINES = ['starlink', 'auto', 'storage', 'robotaxi', 'fsd', 'lease', 'grokServe', 'launchServices', 'otherRevenue'] as const;
/** 支出线。 */
export const COST_LINES = ['opex', 'chips', 'groundCapex', 'orbitalCapex', 'launchOps', 'projects', 'research', 'interest', 'fines'] as const;
/** 融资、内部划转与资产处置线（不算经营现金流，也不算营收）。assetSale = 砍掉项目时收回的残值。 */
export const FINANCING_LINES = ['equity', 'debt', 'repayment', 'relatedIn', 'relatedOut', 'assetSale'] as const;
export const FLOW_LINES = [...REVENUE_LINES, ...COST_LINES, ...FINANCING_LINES] as const;
export type RevenueLine = (typeof REVENUE_LINES)[number];
export type CostLine = (typeof COST_LINES)[number];
export type FinancingLine = (typeof FINANCING_LINES)[number];
export type FlowLine = (typeof FLOW_LINES)[number];
/** 一本账：每条线的累计金额，美元（都是正数；收入/支出由线的类别决定）。 */
export type FlowBook = Record<FlowLine, number>;

export function makeFlowBook(): FlowBook {
  const b = {} as FlowBook;
  for (const k of FLOW_LINES) b[k] = 0;
  return b;
}

function clearBook(b: FlowBook): void {
  for (let i = 0; i < FLOW_LINES.length; i++) b[FLOW_LINES[i]] = 0;
}

function copyBook(from: FlowBook, to: FlowBook): void {
  for (let i = 0; i < FLOW_LINES.length; i++) { const k = FLOW_LINES[i]; to[k] = from[k]; }
}

/** 资本分配的投资线（董事会分配可支配预算）。 */
export const CAPEX_LINES = ['launch', 'ground', 'orbital', 'chips', 'research', 'projects'] as const;
export type CapexLine = (typeof CAPEX_LINES)[number];
/** 各投资线的份额，之和为 1。 */
export type CapitalAllocation = Record<CapexLine, number>;

/** 投资线的中文名。 */
export const CAPEX_LINE_LABELS: Readonly<Record<CapexLine, string>> = {
  launch: '发射', ground: '地面机房', orbital: '在轨卫星', chips: '芯片', research: '研究', projects: '其他项目',
};

/** 支出线 → 投资线；opex、interest、fines 不受资本计划限制（null）。 */
export const CAPEX_LINE_OF: Readonly<Record<CostLine, CapexLine | null>> = {
  opex: null, interest: null, fines: null,
  launchOps: 'launch', groundCapex: 'ground', orbitalCapex: 'orbital', chips: 'chips', research: 'research', projects: 'projects',
};

function makeLineRecord(v = 0): Record<CapexLine, number> {
  const r = {} as Record<CapexLine, number>;
  for (const k of CAPEX_LINES) r[k] = v;
  return r;
}

function makeEntityRecord(v = 0): Record<EntityId, number> {
  const r = {} as Record<EntityId, number>;
  for (const k of ENTITY_IDS) r[k] = v;
  return r;
}

// ============================================================================
// 切片
// ============================================================================

export interface EntityFinance {
  /** 市值（私营公司为估值），美元。 */
  marketCapUsd: number;
  /** 未偿债务，美元。 */
  debtUsd: number;
  /** 未动用授信，美元（M2 只显示，不参与发债额度）。 */
  creditLineUsd: number;
  /** 本季度已增发/私募的金额（按卖出的市值计），美元（季度上限用）。 */
  raisedThisQuarterUsd: number;
  /** raisedThisQuarterUsd 属于哪个季度（calendar.quarterIndex）。 */
  raisedQuarter: number;
  /** 增发压力系数（≤ 1，1 = 没有压力）：增发后下降，随时间恢复；乘进市值。 */
  overhang: number;
  /** 2027 年以来增发累计稀释的股权比例（0–1）：老股东（含 Musk）的持股乘了 1 − 这个数。 */
  dilution: number;
}

export interface CapitalPlanState {
  /** CAPITAL_PLANS 的键；'start' = 开局计划，'custom' = 玩家用 setCapitalAllocation 自定的份额。 */
  id: string;
  label: string;
  stance: CapitalStance;
}

export interface BudgetState {
  /** 各投资线的额度桶，美元。 */
  bucket: Record<CapexLine, number>;
  /** 共享额度（钱够时的余量，任何线都能用），美元。 */
  shared: number;
  /** 各线需求的平滑值，美元/日。 */
  demandSmooth: Record<CapexLine, number>;
  /** 当天各线的请求额与实际花到，美元。 */
  requestedToday: Record<CapexLine, number>;
  fundedToday: Record<CapexLine, number>;
  /** 最近一次发额度时各线拿到的新额度 a_i，美元/日。 */
  grantDaily: Record<CapexLine, number>;
  /** 最近一次的预算 B，美元/日。 */
  dailyUsd: number;
  /** 最近一次发额度时钱是否不够分（份额在起作用）。 */
  constrained: boolean;
  /** 本季度、上季度各线的请求额与实际花到，美元（董事会 body 用）。 */
  quarterRequested: Record<CapexLine, number>;
  quarterFunded: Record<CapexLine, number>;
  prevQuarterRequested: Record<CapexLine, number>;
  prevQuarterFunded: Record<CapexLine, number>;
}

export interface FinanceState {
  /** 各现金池的现金，美元。合并前 'group' 为 0 不用；合并后 'tesla'、'spacex' 为 0 不用。 */
  pools: Record<PoolId, number>;
  /** Tesla 与 SpaceX 的资金池是否已打通（合并完成）。 */
  merged: boolean;
  entities: Record<EntityId, EntityFinance>;
  allocation: CapitalAllocation;
  plan: CapitalPlanState;
  budget: BudgetState;
  books: { today: FlowBook; month: FlowBook; prevMonth: FlowBook; year: FlowBook; prevYear: FlowBook };
  /** 各实体的经营现金流（营收 − opex − 利息 − 罚款），美元：当天、平滑（美元/日）、本季度、上季度。 */
  ocf: { today: Record<EntityId, number>; smooth: Record<EntityId, number>; quarter: Record<EntityId, number>; prevQuarter: Record<EntityId, number> };
  /** 各实体的营收，美元：当天、平滑年化（美元/年，市值用）。 */
  revenue: { today: Record<EntityId, number>; smoothPerYear: Record<EntityId, number> };
  funding: {
    /** 当天各模块想花的钱、实际花到的钱，美元。 */
    requestedToday: number;
    fundedToday: number;
    /** 约 30 天平滑的“想花 / 花到”，美元/日（资金压力用）。 */
    requestedSmooth: number;
    fundedSmooth: number;
  };
  relatedParty: {
    /** 本年度关联交易累计，美元。 */
    yearUsd: number;
    /** 累计诉讼次数。 */
    lawsuits: number;
    /** 本年度已经罚过款的超额部分，美元。 */
    finedExcessUsd: number;
    /** 本年度是否已经越过额度（越线一次记一次诉讼）。 */
    crossedThisYear: boolean;
  };
  /**
   * 资金压力（美元/日），只看受管资金池的六条投资线（经营成本、利息、罚款不受预算管）：
   *   demand = 各线想花的钱 Σ demandSmooth_i（trySpend 的请求额与 trySpendExact 没付成的整笔摊成的日额，平滑）；
   *   supply = 预算能给的钱 = 日预算 B（平滑经营现金流 + 现金 × 松紧档的动用比例 / 364，见 dailyBudgetFor）。
   * 利用率 < 1：预算有余量，不是瓶颈。利用率 > 1：想花的超过预算每天能给的，各线在吃额度桶里攒下的余量，
   * 桶吃空以后就按份额注水、有的线拿不到钱 —— 这就是“钱紧”。额度桶只是几十天的缓冲，不算进供给（否则刚攒满时会把
   * 一次性的存量读成持续的能力）。
   * （M2 第一版是 想花 / 花到，按构造 ≥ 1，什么都不卡时也读成资金瓶颈；第二轮改成现在这样。）
   */
  pressure: Pressure;
}

// ============================================================================
// 起点由 START 推出的量（只依赖常数，第一次用时算好缓存）
// ============================================================================

export interface StartBase {
  /** SpaceX 起点各条年化收入，美元/年（2.2 节）。 */
  spacex: { starlink: number; otherComms: number; ads: number; launchServices: number; lease: number; grokServe: number; total: number };
  /** Tesla 起点各条年化收入，美元/年。 */
  tesla: { auto: number; storage: number; other: number; total: number };
  /** 起点年化经营现金流（已扣利息），美元/年。 */
  ocfPerYear: Record<EntityId, number>;
  /** 起点年利息，美元/年（按开局信誉、起点杠杆的利率）。 */
  interestPerYear: Record<EntityId, number>;
  /** 起点年化营收，美元/年（市值倍数用）。 */
  revenuePerYear: Record<EntityId, number>;
}

let BASE: StartBase | null = null;

/** 起点基数（纯函数，只读 START 与 balance）。 */
export function startBase(): StartBase {
  if (BASE !== null) return BASE;
  const T = START.tesla, X = START.spacex;
  // SpaceX：Starlink 订阅 = 用户 × ARPU × 12；其他通信 = 通信板块 Q3 × 4 − 订阅；广告 = Q3 × 4；
  // 发射与航天 = Q3 × 4；租金 = 两份月租 × 12；Grok 服务 =（AI 解决方案 Q3 − 3 × Anthropic 月租）× 4（Q3 里只有 Anthropic 的租金）。
  const starlink = X.starlinkSubscribers.value * X.starlinkArpu.value * 12;
  const otherComms = X.revenueConnectivityQ3.value * 4 - starlink;
  const ads = X.aiAdvertisingRevenueQ3.value * 4;
  const launchServices = X.revenueSpaceQ3.value * 4;
  const lease = (X.leaseAnthropicPerMonth.value + X.leaseGooglePerMonth.value) * 12;
  const grokServe = (X.aiSolutionsRevenueQ3.value - 3 * X.leaseAnthropicPerMonth.value) * 4;
  const xTotal = starlink + otherComms + ads + launchServices + lease + grokServe;
  // Tesla：汽车 = 年交付 × 每车营收；储能 = 年部署 × 每 Wh 营收；服务及其他 = 年营收 − 前两项。
  const auto = T.deliveries.value * T.autoRevenuePerVehicle.value;
  const storage = T.storage.value * T.energyRevenuePerWh.value;
  const other = T.revenueAnnual.value - auto - storage;
  const ocfPerYear = makeEntityRecord();
  // 经营现金流 / 营收 = 0.48（已扣利息，含 xAI 研究开支、Starship 试飞和研发项目）。游戏里这三笔走投资线
  // （'research'、'launchOps'、'projects'），不算进本模块的经营现金流，所以起点经营现金流要把它们加回来，平滑值开局才不漂。
  ocfPerYear.spacex = X.operatingCashMargin.value * xTotal + GROK_RESEARCH_USD_PER_YEAR_START + spacexStartProgramSpendPerYear();
  ocfPerYear.tesla = T.freeCashFlowAnnual.value;              // Tesla 用自由现金流（成本里含它的资本开支）
  const interestPerYear = makeEntityRecord();
  interestPerYear.tesla = T.debt.value * rateAt(CREDIBILITY_START, T.debt.value, ocfPerYear.tesla + lenderAddBack('tesla'), false);
  interestPerYear.spacex = X.debt.value * rateAt(CREDIBILITY_START, X.debt.value, ocfPerYear.spacex + lenderAddBack('spacex'), false);
  const revenuePerYear = makeEntityRecord();
  revenuePerYear.spacex = xTotal;
  revenuePerYear.tesla = T.revenueAnnual.value;
  BASE = {
    spacex: { starlink, otherComms, ads, launchServices, lease, grokServe, total: xTotal },
    tesla: { auto, storage, other, total: T.revenueAnnual.value },
    ocfPerYear, interestPerYear, revenuePerYear,
  };
  return BASE;
}

function startDebt(e: EntityId): number {
  return e === 'tesla' ? START.tesla.debt.value : e === 'spacex' ? START.spacex.debt.value : 0;
}

function startCap(e: EntityId): number {
  switch (e) {
    case 'tesla': return START.tesla.marketCap.value;
    case 'spacex': return START.spacex.marketCap.value;
    case 'neuralink': return START.neuralink.valuation.value;
    case 'boring': return START.boring.seriesDValuation.value;
  }
}

/** 由起点状态估算的 SpaceX（受管池）开局日预算，美元/日。 */
function startDailyBudget(): number {
  const b = startBase();
  return Math.max(0, b.ocfPerYear.spacex / DAYS_PER_YEAR + START.spacex.cash.value * STANCE_RESERVE_DRAW_PER_YEAR[CAPITAL_STANCE_START] / DAYS_PER_YEAR);
}

export function initFinance(_ctx: InitContext): FinanceState {
  const pools = {} as Record<PoolId, number>;
  for (const p of POOL_IDS) pools[p] = 0;
  pools.tesla = START.tesla.cash.value;
  pools.spacex = START.spacex.cash.value;
  // 【缺口】START 没有 Neuralink、Boring 的现金；用最近一次募资额作代理。
  pools.neuralink = START.neuralink.lastRoundSize.value;
  pools.boring = START.boring.seriesDRaise.value;
  const ent = (e: EntityId, credit: number): EntityFinance => ({
    marketCapUsd: startCap(e), debtUsd: startDebt(e), creditLineUsd: credit, raisedThisQuarterUsd: 0, raisedQuarter: 0, overhang: 1, dilution: 0,
  });
  const base = startBase();
  const ocfSmooth = makeEntityRecord();
  const revSmooth = makeEntityRecord();
  for (const e of ENTITY_IDS) { ocfSmooth[e] = base.ocfPerYear[e] / DAYS_PER_YEAR; revSmooth[e] = base.revenuePerYear[e]; }
  const B0 = startDailyBudget();
  const bucket = makeLineRecord();
  for (const k of CAPEX_LINES) bucket[k] = BUDGET_START_DAYS * B0 * CAPITAL_ALLOCATION_START[k];
  return {
    pools,
    merged: false,
    entities: {
      tesla: ent('tesla', START.tesla.undrawnCredit.value),
      spacex: ent('spacex', 0),
      neuralink: ent('neuralink', 0),
      boring: ent('boring', 0),
    },
    allocation: { ...CAPITAL_ALLOCATION_START },
    plan: { id: 'start', label: '开局计划', stance: CAPITAL_STANCE_START },
    budget: {
      bucket, shared: 0, demandSmooth: makeLineRecord(), requestedToday: makeLineRecord(), fundedToday: makeLineRecord(),
      grantDaily: makeLineRecord(), dailyUsd: B0, constrained: false,
      quarterRequested: makeLineRecord(), quarterFunded: makeLineRecord(), prevQuarterRequested: makeLineRecord(), prevQuarterFunded: makeLineRecord(),
    },
    books: { today: makeFlowBook(), month: makeFlowBook(), prevMonth: makeFlowBook(), year: makeFlowBook(), prevYear: makeFlowBook() },
    ocf: { today: makeEntityRecord(), smooth: ocfSmooth, quarter: makeEntityRecord(), prevQuarter: makeEntityRecord() },
    revenue: { today: makeEntityRecord(), smoothPerYear: revSmooth },
    funding: { requestedToday: 0, fundedToday: 0, requestedSmooth: 0, fundedSmooth: 0 },
    relatedParty: { yearUsd: 0, lawsuits: 0, finedExcessUsd: 0, crossedThisYear: false },
    pressure: makePressure(),
  };
}

// ============================================================================
// 改写接口（别的模块只能通过这些函数动 finance）
// ============================================================================

/** 实体当前用哪个现金池。 */
export function poolOf(s: GameState, e: EntityId): PoolId {
  return s.finance.merged && (e === 'tesla' || e === 'spacex') ? 'group' : e;
}

/** 资本计划管的资金池：未合并时 SpaceX，合并后 group。 */
export function governedPool(s: GameState): PoolId {
  return s.finance.merged ? 'group' : 'spacex';
}

/** 实体可动用的现金，美元。 */
export function cashOf(s: GameState, e: EntityId): number {
  return s.finance.pools[poolOf(s, e)];
}

/** 全集团现金，美元。 */
export function totalCash(s: GameState): number {
  const p = s.finance.pools;
  return p.tesla + p.spacex + p.neuralink + p.boring + p.group;
}

function addToBooks(f: FinanceState, line: FlowLine, usd: number): void {
  const b = f.books;
  b.today[line] += usd; b.month[line] += usd; b.year[line] += usd;
}

/** 这笔支出是否受资本计划约束；是的话返回投资线，否则 null。 */
function governedLine(s: GameState, e: EntityId, line: CostLine): CapexLine | null {
  const cl = CAPEX_LINE_OF[line];
  if (cl === null) return null;
  return poolOf(s, e) === governedPool(s) ? cl : null;
}

/**
 * 花钱：从实体的现金池里最多扣 usd，返回实际扣掉的金额（≤ 现金，受管的投资线还 ≤ 额度；永不透支）。
 * usd 非有限或 ≤ 0 时什么都不做，返回 0。调用方按返回值推进（钱不够就按比例慢下来）。
 */
export function trySpend(s: GameState, e: EntityId, usd: number, line: CostLine): number {
  if (!(usd > 0) || !Number.isFinite(usd)) return 0;
  const f = s.finance;
  const pool = poolOf(s, e);
  const have = f.pools[pool];
  const cl = governedLine(s, e, line);
  const bg = f.budget;
  let limit = have;
  if (cl !== null) { const room = bg.bucket[cl] + bg.shared; if (room < limit) limit = room; }
  let amt = usd < limit ? usd : limit;
  if (!(amt > 0)) amt = 0;
  f.pools[pool] = Math.max(0, have - amt);
  f.funding.requestedToday += usd;
  f.funding.fundedToday += amt;
  if (cl !== null) {
    bg.requestedToday[cl] += usd; bg.fundedToday[cl] += amt;
    bg.quarterRequested[cl] += usd; bg.quarterFunded[cl] += amt;
    const fromBucket = amt < bg.bucket[cl] ? amt : bg.bucket[cl];
    bg.bucket[cl] -= fromBucket;
    bg.shared = Math.max(0, bg.shared - (amt - fromBucket));
  }
  if (amt > 0) {
    addToBooks(f, line, amt);
    if (line === 'opex' || line === 'interest' || line === 'fines') { f.ocf.today[e] -= amt; f.ocf.quarter[e] -= amt; }
  }
  return amt;
}

/**
 * 这条支出线现在最多还能花多少，美元：现金与额度两头取小（不受资本计划约束的支出只看现金）。
 * 离散的大额支出（一次发射、一颗卫星）先问这个，够了再花。
 */
export function spendable(s: GameState, e: EntityId, line: CostLine): number {
  const cash = cashOf(s, e);
  const cl = governedLine(s, e, line);
  if (cl === null) return cash;
  const room = s.finance.budget.bucket[cl] + s.finance.budget.shared;
  return room < cash ? room : cash;
}

/**
 * 整笔支出：钱和额度都够就全额花掉并返回 true；不够就一分不花、返回 false，同时把这笔按 BUDGET_LUMP_DAYS 摊成日额
 * 记成“想花没花到”（资金压力和这条线的需求；调用方往往每天重试，摊开记才不会把需求虚增成每天一整笔）。
 */
export function trySpendExact(s: GameState, e: EntityId, usd: number, line: CostLine): boolean {
  if (!(usd > 0) || !Number.isFinite(usd)) return false;
  if (spendable(s, e, line) < usd) {
    const per = usd / BUDGET_LUMP_DAYS;
    const f = s.finance;
    f.funding.requestedToday += per;
    const cl = governedLine(s, e, line);
    if (cl !== null) { f.budget.requestedToday[cl] += per; f.budget.quarterRequested[cl] += per; }
    return false;
  }
  trySpend(s, e, usd, line);
  return true;
}

/**
 * 关联供货入账：付款方已经用 trySpend 付过钱，这里把其中属于集团内另一家公司的那部分记成它的收入
 * （例如自建电源里的 Megapack 由 Tesla 供货），同时按供货方的成本率 supplierCostRate 记一笔它的 'opex'（造货的成本；
 * 供货方已经另付过成本的传 0）。计入关联交易的年度累计。
 * 合并后什么都不记：集团按全价付了款，内部那部分不再回流（不然同一笔钱会回到同一个池子，还多出一笔营收）。
 */
export function creditRelatedSupply(s: GameState, to: EntityId, usd: number, line: RevenueLine, supplierCostRate: number): void {
  if (!(usd > 0) || !Number.isFinite(usd)) return;
  if (s.finance.merged) return;
  earn(s, to, usd, line);
  if (supplierCostRate > 0) trySpend(s, to, usd * supplierCostRate, 'opex');
  s.finance.relatedParty.yearUsd += usd;
}

/** 记一笔资产处置流入（砍掉项目收回的残值），进实体的现金池。不是营收：不进经营现金流，也不进市值用的年化营收。 */
export function addAssetSale(s: GameState, e: EntityId, usd: number): void {
  if (!(usd > 0) || !Number.isFinite(usd)) return;
  const f = s.finance;
  f.pools[poolOf(s, e)] += usd;
  addToBooks(f, 'assetSale', usd);
}

/** 记一笔收入，进实体的现金池。 */
export function earn(s: GameState, e: EntityId, usd: number, line: RevenueLine): void {
  if (!(usd > 0) || !Number.isFinite(usd)) return;
  const f = s.finance;
  f.pools[poolOf(s, e)] += usd;
  addToBooks(f, line, usd);
  f.revenue.today[e] += usd;
  f.ocf.today[e] += usd;
  f.ocf.quarter[e] += usd;
}

/** 记一笔融资流入（增发、借款），进实体的现金池。 */
export function addFinancing(s: GameState, e: EntityId, usd: number, line: 'equity' | 'debt'): void {
  if (!(usd > 0) || !Number.isFinite(usd)) return;
  const f = s.finance;
  f.pools[poolOf(s, e)] += usd;
  addToBooks(f, line, usd);
}

/** 合并完成：把 Tesla 与 SpaceX 的现金并入 'group'。只由 companies.ts 在审查期结束时调用。额度桶原样转给 group。 */
export function mergePools(s: GameState): void {
  const f = s.finance;
  if (f.merged) return;
  f.pools.group += f.pools.tesla + f.pools.spacex;
  f.pools.tesla = 0;
  f.pools.spacex = 0;
  f.merged = true;
}

// ============================================================================
// 纯查询
// ============================================================================

/**
 * 按信誉插值的发债年利率。两端取 START 的现实利率：信誉 100 时是美国投资级公司债收益率，
 * 信誉 0 时是 XAI 担保优先票据的票面利率。
 */
export function debtRate(credibility: number): number {
  const x = credibility / CREDIBILITY_MAX;
  const lo = START.world.usIgYield.value, hi = START.spacex.xaiNotesRate.value;
  return hi + (lo - hi) * x;
}

/** 杠杆 = 债务 / 年化经营现金流（Tesla 加回资本开支，见 lenderAddBack）；经营现金流 ≤ 0 时为 +∞ 的替代值（返回 null）。 */
export function leverageOf(debtUsd: number, ocfPerYear: number): number | null {
  if (!(ocfPerYear > 0)) return debtUsd > 0 ? null : 0;
  return debtUsd / ocfPerYear;
}

/** 杠杆利差（加在 debtRate 上），年利率。 */
export function leverageSpread(debtUsd: number, ocfPerYear: number): number {
  const L = leverageOf(debtUsd, ocfPerYear);
  if (L === null) return DEBT_SPREAD_MAX;
  const x = DEBT_SPREAD_PER_TURN * (L - DEBT_SPREAD_FREE_LEVERAGE);
  return x <= 0 ? 0 : x < DEBT_SPREAD_MAX ? x : DEBT_SPREAD_MAX;
}

function rateAt(cred: number, debtUsd: number, ocfPerYear: number, winter: boolean): number {
  return debtRate(cred) + leverageSpread(debtUsd, ocfPerYear) + (winter ? WINTER_DEBT_SPREAD : 0);
}

/**
 * 算杠杆时加回的年化金额，美元/年：Tesla 的经营成本里含它自己的资本开支（起点自由现金流 = 25 亿是扣过资本开支的），
 * 放贷方看的是资本开支之前的现金流，所以加回 START 的资本开支指引。SpaceX 的资本开支走投资线，不在经营现金流里，不加回。
 */
export function lenderAddBack(e: EntityId): number {
  return e === 'tesla' ? START.tesla.capexGuidance2026.value : 0;
}

/** 实体的年化经营现金流（平滑），美元/年。 */
export function ocfPerYear(s: GameState, e: EntityId): number {
  return s.finance.ocf.smooth[e] * DAYS_PER_YEAR;
}

/** 实体现在的债务年利率（信誉 + 杠杆利差 + 寒冬利差；作用于全部债务）。 */
export function entityDebtRate(s: GameState, e: EntityId): number {
  return rateAt(s.projects.credibility, s.finance.entities[e].debtUsd, ocfPerYear(s, e) + lenderAddBack(e), isWinter(s));
}

/** 实体现在还能发多少债，美元：min(杠杆上限 × 年化经营现金流（含 lenderAddBack）, 市值上限) − 现有债务。 */
export function debtCapacity(s: GameState, e: PublicEntityId): number {
  const ef = s.finance.entities[e];
  const ocf = ocfPerYear(s, e) + lenderAddBack(e);
  const byLev = ocf > 0 ? DEBT_MAX_LEVERAGE * ocf : 0;
  const byCap = DEBT_MAX_SHARE_OF_MARKET_CAP * ef.marketCapUsd;
  return Math.max(0, Math.min(byLev, byCap) - ef.debtUsd);
}

/** 增发折价（相对市值）：基础值 + 信誉每低于 100 一分加一点，寒冬再加。 */
export function equityDiscount(s: GameState): number {
  const d = EQUITY_DISCOUNT_BASE + EQUITY_DISCOUNT_PER_CRED_POINT * (CREDIBILITY_MAX - s.projects.credibility) + (isWinter(s) ? WINTER_EQUITY_EXTRA_DISCOUNT : 0);
  return Math.min(EQUITY_DISCOUNT_MAX, Math.max(0, d));
}

/** 本季度还能增发/私募多少（按卖出的市值计），美元。 */
export function equityRoom(s: GameState, e: EntityId): number {
  const ef = s.finance.entities[e];
  const cap = (isPublic(e) ? EQUITY_MAX_PER_QUARTER_SHARE : PRIVATE_ROUND_MAX_SHARE) * ef.marketCapUsd;
  const used = ef.raisedQuarter === quarterIndex(s.day) ? ef.raisedThisQuarterUsd : 0;
  return Math.max(0, cap - used);
}

/** 估值的信誉系数（开局信誉处为 1）。 */
export function credibilityValuationFactor(cred: number): number {
  const now = VALUATION_CRED_FLOOR + (1 - VALUATION_CRED_FLOOR) * (cred / CREDIBILITY_MAX);
  const start = VALUATION_CRED_FLOOR + (1 - VALUATION_CRED_FLOOR) * (CREDIBILITY_START / CREDIBILITY_MAX);
  return now / start;
}

/** 实体市值的目标值（stepEconomy 让市值向它平滑靠拢），美元。 */
export function targetMarketCap(s: GameState, e: EntityId): number {
  const f = s.finance;
  const winter = isWinter(s) ? WINTER_VALUATION_FACTOR : 1;
  const oh = f.entities[e].overhang;
  if (e === 'neuralink' || e === 'boring') return startCap(e) * winter * oh;
  const base = startBase();
  const multiple = startCap(e) / base.revenuePerYear[e];
  return multiple * f.revenue.smoothPerYear[e] * credibilityValuationFactor(s.projects.credibility) * (1 + valuationBoost(s)) * winter * oh;
}

/** 受管池的平滑经营现金流，美元/日。 */
function governedOcfDaily(s: GameState): number {
  const sm = s.finance.ocf.smooth;
  return s.finance.merged ? sm.tesla + sm.spacex : sm.spacex;
}

/** 按某个松紧档算出的日预算 B，美元/日（给定当前受管池的现金与经营现金流）。 */
export function dailyBudgetFor(s: GameState, stance: CapitalStance): number {
  const cash = s.finance.pools[governedPool(s)];
  return Math.max(0, governedOcfDaily(s) + cash * STANCE_RESERVE_DRAW_PER_YEAR[stance] / DAYS_PER_YEAR);
}

/**
 * M4-C：“岗位交给 Grok”对经营成本的折扣（staffCostFactor 的唯一乘入点；companies 记 Tesla、SpaceX 的 'opex' 前调用）。
 * 只有认知类人力那一份（JOBS_TO_GROK_STAFF_OPEX_SHARE）打折：opex × (1 − 人力份额 × (1 − staffCostFactor))。
 * 份额为 0 时原样返回同一个数（不做任何乘法），阶段一和不用这个设置的局逐位不变。
 */
export function staffAdjustedOpex(s: GameState, opexUsd: number): number {
  if (!(s.oversight.jobsToGrok.share > 0)) return opexUsd;
  return opexUsd * (1 - JOBS_TO_GROK_STAFF_OPEX_SHARE * (1 - staffCostFactor(s)));
}

/** 经营现金流（收入减支出，不含融资），美元，取自某本账。 */
export function operatingNet(b: FlowBook): number {
  let r = 0;
  for (const k of REVENUE_LINES) r += b[k];
  for (const k of COST_LINES) r -= b[k];
  return r;
}

export function isPublic(e: EntityId): e is PublicEntityId {
  return e === 'tesla' || e === 'spacex';
}

/** 金额的中文写法（日志、决策、错误信息用）。 */
export function formatUsdZh(usd: number): string {
  const a = Math.abs(usd), sign = usd < 0 ? '−' : '';
  if (a >= 1e12) return `${sign}${(a / 1e12).toFixed(2)} 万亿美元`;
  if (a >= 1e10) return `${sign}${(a / 1e8).toFixed(0)} 亿美元`;
  if (a >= 1e8) return `${sign}${(a / 1e8).toFixed(1)} 亿美元`;
  if (a >= 1e4) return `${sign}${(a / 1e4).toFixed(0)} 万美元`;
  return `${sign}${a.toFixed(0)} 美元`;
}

const pct = (x: number, digits = 0): string => `${(x * 100).toFixed(digits)}%`;

// ============================================================================
// 加权注水（纯函数，导出供测试）
// ============================================================================

const WF_ACTIVE = new Uint8Array(CAPEX_LINES.length);

/**
 * 把日预算 B 按需求 d 与份额 w 分给各线，结果写进 out（不分配内存）。返回 { constrained, surplus } 编码成数：
 * 钱够（Σd ≤ B）时 out = d，返回余量 B − Σd（≥ 0）；钱不够时做加权注水，返回 −1。
 * 加权注水：找水位 λ 使 Σ min(d_i, λ·w_i) = B；需求不到 λ·w_i 的线拿满需求、退出，其余按份额分剩下的。
 */
export function waterFill(B: number, d: Readonly<Record<CapexLine, number>>, w: Readonly<Record<CapexLine, number>>, out: Record<CapexLine, number>): number {
  const n = CAPEX_LINES.length;
  let sumD = 0;
  for (let i = 0; i < n; i++) sumD += d[CAPEX_LINES[i]];
  if (sumD <= B) {
    for (let i = 0; i < n; i++) { const k = CAPEX_LINES[i]; out[k] = d[k]; }
    return B - sumD;
  }
  let remaining = B;
  for (let i = 0; i < n; i++) { const k = CAPEX_LINES[i]; out[k] = 0; WF_ACTIVE[i] = w[k] > 0 && d[k] > 0 ? 1 : 0; }
  for (let iter = 0; iter < n + 1; iter++) {
    let sw = 0;
    for (let i = 0; i < n; i++) if (WF_ACTIVE[i]) sw += w[CAPEX_LINES[i]];
    if (!(sw > 0) || !(remaining > 0)) break;
    const lambda = remaining / sw;
    let changed = false;
    for (let i = 0; i < n; i++) {
      if (!WF_ACTIVE[i]) continue;
      const k = CAPEX_LINES[i];
      if (d[k] <= lambda * w[k]) { out[k] = d[k]; remaining -= d[k]; WF_ACTIVE[i] = 0; changed = true; }
    }
    if (!changed) {
      for (let i = 0; i < n; i++) if (WF_ACTIVE[i]) { const k = CAPEX_LINES[i]; out[k] = lambda * w[k]; }
      break;
    }
  }
  return -1;
}

/** 为下一天发额度（stepEconomy 末尾调用）。 */
function grantBudget(s: GameState): void {
  const f = s.finance, bg = f.budget;
  const B = dailyBudgetFor(s, f.plan.stance);
  const surplus = waterFill(B, bg.demandSmooth, f.allocation, bg.grantDaily);
  bg.dailyUsd = B;
  bg.constrained = surplus < 0;
  for (let i = 0; i < CAPEX_LINES.length; i++) {
    const k = CAPEX_LINES[i];
    const a = bg.grantDaily[k];
    const cap = BUDGET_BUCKET_DAYS * Math.max(a, f.allocation[k] * B);
    const v = bg.bucket[k] + a;
    bg.bucket[k] = v < cap ? v : cap;
  }
  if (surplus > 0) {
    const v = bg.shared + surplus, cap = BUDGET_BUCKET_DAYS * B;
    bg.shared = v < cap ? v : cap;
  } else if (bg.shared > BUDGET_BUCKET_DAYS * B) bg.shared = BUDGET_BUCKET_DAYS * B;
}

// ============================================================================
// 每日步进
// ============================================================================

/**
 * 收账（stepEconomy 的最后一步，平滑量读完当天的账之后）：清当天账；下一天是月初/季初/年初时滚账，年初还把关联交易的
 * 年度累计清零。放在一天的末尾而不是下一天的开头，是因为玩家的行动在下一天的 stepDayInPlace 之前应用：这样行动记的
 * 流水和关联交易都算进新的一天、新的一期，不会被清掉，也不会记进上一期。
 */
function closeDayEconomy(s: GameState): void {
  const f = s.finance;
  const next = s.day + 1;
  clearBook(f.books.today);
  f.funding.requestedToday = 0;
  f.funding.fundedToday = 0;
  const bg = f.budget;
  for (let i = 0; i < CAPEX_LINES.length; i++) { const k = CAPEX_LINES[i]; bg.requestedToday[k] = 0; bg.fundedToday[k] = 0; }
  for (let i = 0; i < ENTITY_IDS.length; i++) { const e = ENTITY_IDS[i]; f.ocf.today[e] = 0; f.revenue.today[e] = 0; }
  if (isMonthStart(next)) { copyBook(f.books.month, f.books.prevMonth); clearBook(f.books.month); }
  if (isQuarterStart(next)) {
    for (let i = 0; i < CAPEX_LINES.length; i++) {
      const k = CAPEX_LINES[i];
      bg.prevQuarterRequested[k] = bg.quarterRequested[k]; bg.prevQuarterFunded[k] = bg.quarterFunded[k];
      bg.quarterRequested[k] = 0; bg.quarterFunded[k] = 0;
    }
    for (let i = 0; i < ENTITY_IDS.length; i++) { const e = ENTITY_IDS[i]; f.ocf.prevQuarter[e] = f.ocf.quarter[e]; f.ocf.quarter[e] = 0; }
  }
  if (isYearStart(next)) {
    copyBook(f.books.year, f.books.prevYear); clearBook(f.books.year);
    f.relatedParty.yearUsd = 0;
    f.relatedParty.finedExcessUsd = 0;
    f.relatedParty.crossedThisYear = false;
  }
}

/** 利息：每个实体按 债务 × 利率 / 364 付息，付不出的滚进债务。 */
function payInterest(s: GameState): void {
  const ents = s.finance.entities;
  for (let i = 0; i < ENTITY_IDS.length; i++) {
    const e = ENTITY_IDS[i];
    const ef = ents[e];
    if (!(ef.debtUsd > 0)) continue;
    const due = ef.debtUsd * entityDebtRate(s, e) / DAYS_PER_YEAR;
    const paid = trySpend(s, e, due, 'interest');
    if (due > paid) ef.debtUsd += due - paid;
  }
}

/** 关联交易超额：对新增的超额部分罚款；每年第一次越线记一次诉讼、扣信誉。 */
function settleRelatedParty(s: GameState): void {
  const rp = s.finance.relatedParty;
  const excess = rp.yearUsd - RELATED_PARTY_LIMIT_USD_PER_YEAR;
  if (!(excess > rp.finedExcessUsd)) return;
  const fine = (excess - rp.finedExcessUsd) * RELATED_PARTY_FINE_SHARE;
  rp.finedExcessUsd = excess;
  // 罚金两家各担一半（合并后都从 group 付）；付不出的部分不再追。
  trySpend(s, 'tesla', fine / 2, 'fines');
  trySpend(s, 'spacex', fine / 2, 'fines');
  if (!rp.crossedThisYear) {
    rp.crossedThisYear = true;
    rp.lawsuits++;
    logEvent(s, 'finance',
      `Tesla 与 SpaceX 本年关联交易累计 ${formatUsdZh(rp.yearUsd)}，超过 ${formatUsdZh(RELATED_PARTY_LIMIT_USD_PER_YEAR)} 的年度额度，小股东起诉；超额部分按 ${pct(RELATED_PARTY_FINE_SHARE)} 罚款（本次 ${formatUsdZh(fine)}），今年再超额继续罚`,
      'bad');
    adjustCredibility(s, -RELATED_PARTY_CREDIBILITY_HIT, '关联交易诉讼');
  }
}

/** 平滑经营现金流、营收；市值向目标值靠拢；增发压力系数恢复。 */
function updateValuation(s: GameState): void {
  const f = s.finance;
  const aO = 1 / OCF_SMOOTH_DAYS, aR = 1 / REVENUE_SMOOTH_DAYS, aC = 1 / MARKET_CAP_SMOOTH_DAYS, aH = 1 / EQUITY_OVERHANG_DAYS;
  for (let i = 0; i < ENTITY_IDS.length; i++) {
    const e = ENTITY_IDS[i];
    f.ocf.smooth[e] += (f.ocf.today[e] - f.ocf.smooth[e]) * aO;
    f.revenue.smoothPerYear[e] += (f.revenue.today[e] * DAYS_PER_YEAR - f.revenue.smoothPerYear[e]) * aR;
    const ef = f.entities[e];
    ef.overhang += (1 - ef.overhang) * aH;
    const target = targetMarketCap(s, e);
    ef.marketCapUsd += (target - ef.marketCapUsd) * aC;
    if (!(ef.marketCapUsd > 0)) ef.marketCapUsd = 0;
  }
}

/**
 * 每日经济结算（tick 顺序 10，在所有花钱的模块之后）：利息、关联交易超额、经营现金流与营收的平滑、市值、
 * 各线需求的平滑与下一天的额度、资金压力；季度末把增发额度清零；最后收账（清当天账，按下一天滚月/季/年账）。
 */
export function stepEconomy(s: GameState): void {
  const f = s.finance;
  payInterest(s);
  settleRelatedParty(s);
  updateValuation(s);
  const bg = f.budget;
  const a = 1 / FUNDING_SMOOTH_DAYS;
  for (let i = 0; i < CAPEX_LINES.length; i++) {
    const k = CAPEX_LINES[i];
    bg.demandSmooth[k] += (bg.requestedToday[k] - bg.demandSmooth[k]) * a;
  }
  grantBudget(s);
  f.funding.requestedSmooth += (f.funding.requestedToday - f.funding.requestedSmooth) * a;
  f.funding.fundedSmooth += (f.funding.fundedToday - f.funding.fundedSmooth) * a;
  let want = 0;
  for (let i = 0; i < CAPEX_LINES.length; i++) want += bg.demandSmooth[CAPEX_LINES[i]];
  f.pressure.demand = want;
  f.pressure.supply = bg.dailyUsd;
  // 季度末：清零增发额度（raiseEquity 另按 raisedQuarter 惰性判断，两者一致）。
  if (isQuarterStart(s.day + 1)) {
    for (let i = 0; i < ENTITY_IDS.length; i++) { const ef = f.entities[ENTITY_IDS[i]]; ef.raisedThisQuarterUsd = 0; ef.raisedQuarter = quarterIndex(s.day + 1); }
  }
  closeDayEconomy(s);
}

// ============================================================================
// 行动
// ============================================================================

const fail = (code: 'invalid' | 'insufficientFunds' | 'blocked', message: string): ActionResult => ({ ok: false, code, message });

function raiseEquity(s: GameState, e: EntityId, usd: number): ActionResult {
  const label = ENTITY_LABELS[e];
  if (isPublic(e) && isMergerReview(s)) return fail('blocked', '合并审查期内 Tesla 和 SpaceX 都不能增发');
  const ef = s.finance.entities[e];
  if (!(ef.marketCapUsd > 0)) return fail('blocked', `${label} 现在没有估值，无法融资`);
  const room = equityRoom(s, e);
  const kind = isPublic(e) ? '增发' : '私募';
  if (usd > room) return fail('blocked', `${label} 本季度最多还能${kind} ${formatUsdZh(room)}（上限是市值的 ${pct(isPublic(e) ? EQUITY_MAX_PER_QUARTER_SHARE : PRIVATE_ROUND_MAX_SHARE, 1)}）`);
  const disc = equityDiscount(s);
  const net = usd * (1 - disc);
  const q = quarterIndex(s.day);
  const used = ef.raisedQuarter === q ? ef.raisedThisQuarterUsd : 0;
  addFinancing(s, e, net, 'equity');
  ef.raisedThisQuarterUsd = used + usd;
  ef.raisedQuarter = q;
  // 稀释：新股按市价占增发后总股本的 usd / (市值 + usd)。
  const share = usd / (ef.marketCapUsd + usd);
  ef.dilution = 1 - (1 - ef.dilution) * (1 - share);
  const before = ef.overhang;
  ef.overhang = Math.max(EQUITY_OVERHANG_FLOOR, ef.overhang * (1 - EQUITY_PRICE_IMPACT * usd / ef.marketCapUsd));
  logEvent(s, 'finance',
    `${label}${kind}：卖出市值 ${formatUsdZh(usd)} 的新股，折价 ${pct(disc)}，到账 ${formatUsdZh(net)}；老股东被稀释 ${pct(share, 2)}，市场把它读成缺钱的信号，估值承压约 ${pct(1 - ef.overhang / before, 1)}`,
    'info');
  return { ok: true };
}

function issueDebt(s: GameState, e: PublicEntityId, usd: number): ActionResult {
  const label = ENTITY_LABELS[e];
  const cap = debtCapacity(s, e);
  if (usd > cap) {
    return fail('blocked', cap > 0
      ? `${label} 最多还能借 ${formatUsdZh(cap)}（债务不能超过年化经营现金流的 ${DEBT_MAX_LEVERAGE} 倍，也不能超过市值的 ${pct(DEBT_MAX_SHARE_OF_MARKET_CAP)}）`
      : `${label} 的杠杆已到上限或经营现金流为负，借不到新债`);
  }
  const ef = s.finance.entities[e];
  addFinancing(s, e, usd, 'debt');
  ef.debtUsd += usd;
  const rate = entityDebtRate(s, e);
  logEvent(s, 'finance', `${label} 发债 ${formatUsdZh(usd)}，债务合计 ${formatUsdZh(ef.debtUsd)}，全部债务的年利率变为 ${pct(rate, 1)}`, 'info');
  return { ok: true };
}

function repayDebt(s: GameState, e: EntityId, usd: number): ActionResult {
  const label = ENTITY_LABELS[e];
  const ef = s.finance.entities[e];
  if (!(ef.debtUsd > 0)) return fail('invalid', `${label} 没有未偿债务`);
  if (usd > ef.debtUsd * (1 + 1e-9)) return fail('invalid', `还款额超过 ${label} 的未偿债务 ${formatUsdZh(ef.debtUsd)}`);
  const pool = poolOf(s, e);
  if (s.finance.pools[pool] < usd) return fail('insufficientFunds', `${label} 现金只有 ${formatUsdZh(s.finance.pools[pool])}，不够还 ${formatUsdZh(usd)}`);
  const amt = Math.min(usd, ef.debtUsd);
  s.finance.pools[pool] -= amt;
  addToBooks(s.finance, 'repayment', amt);
  ef.debtUsd = Math.max(0, ef.debtUsd - amt);
  logEvent(s, 'finance', `${label} 还债 ${formatUsdZh(amt)}，剩余债务 ${formatUsdZh(ef.debtUsd)}`, 'info');
  return { ok: true };
}

const TRANSFER_KIND_LABELS = { loan: '借款', supply: '供货结算', transfer: '划转' } as const;

/**
 * 关联交易：from → to 转现金。三种类型在 M2 的现金效果相同（不建应收款），只影响日志文字。
 * 合并后 Tesla ↔ SpaceX 共用一个池子，划转没有意义，返回 blocked。其余组合（含 Neuralink、Boring）都计入年度累计。
 */
function relatedPartyTransfer(s: GameState, from: EntityId, to: EntityId, usd: number, kind: 'loan' | 'supply' | 'transfer'): ActionResult {
  const f = s.finance;
  const pf = poolOf(s, from), pt = poolOf(s, to);
  if (pf === pt) return fail('blocked', '合并后 Tesla 和 SpaceX 共用一个资金池，不需要划转');
  if (f.pools[pf] < usd) return fail('insufficientFunds', `${ENTITY_LABELS[from]} 现金只有 ${formatUsdZh(f.pools[pf])}，不够转出 ${formatUsdZh(usd)}`);
  f.pools[pf] -= usd;
  f.pools[pt] += usd;
  addToBooks(f, 'relatedOut', usd);
  addToBooks(f, 'relatedIn', usd);
  f.relatedParty.yearUsd += usd;
  const left = RELATED_PARTY_LIMIT_USD_PER_YEAR - f.relatedParty.yearUsd;
  logEvent(s, 'finance',
    `关联交易（${TRANSFER_KIND_LABELS[kind]}）：${ENTITY_LABELS[from]} → ${ENTITY_LABELS[to]} ${formatUsdZh(usd)}；本年累计 ${formatUsdZh(f.relatedParty.yearUsd)}，${left >= 0 ? `离年度额度还剩 ${formatUsdZh(left)}` : `已超出年度额度 ${formatUsdZh(-left)}，超额部分会被罚款`}`,
    left >= 0 ? 'info' : 'bad');
  return { ok: true };
}

/**
 * 处理经济类行动。校验失败返回 { ok: false, code, message }，状态不变，message 是给玩家看的中文。
 */
export function handleEconomyAction(s: GameState, a: EconomyAction): ActionResult {
  switch (a.type) {
    case 'setCapitalAllocation': {
      s.finance.allocation = { ...a.allocation };
      s.finance.plan = { id: 'custom', label: '自定义份额', stance: s.finance.plan.stance };
      return { ok: true };
    }
    case 'raiseEquity': return raiseEquity(s, a.entity, a.usd);
    case 'issueDebt': return issueDebt(s, a.entity, a.usd);
    case 'repayDebt': return repayDebt(s, a.entity, a.usd);
    case 'relatedPartyTransfer': return relatedPartyTransfer(s, a.from, a.to, a.usd, a.kind);
  }
}

// ============================================================================
// 董事会
// ============================================================================

function sharesText(sh: Readonly<Record<CapexLine, number>>): string {
  const parts: string[] = [];
  for (const k of CAPEX_LINES) parts.push(`${CAPEX_LINE_LABELS[k]} ${pct(sh[k])}`);
  return parts.join('、');
}

function stanceDetail(s: GameState, stance: CapitalStance): string {
  const B = dailyBudgetFor(s, stance);
  const month = B * DAYS_PER_YEAR / 12;
  const draw = STANCE_RESERVE_DRAW_PER_YEAR[stance];
  const how = draw === 0 ? '只花经营现金流，现金储备不动' : `每年动用约 ${pct(draw)} 的现金储备`;
  return `${STANCE_LABELS[stance]}：${how}，按现在的现金流每月可投约 ${formatUsdZh(month)}`;
}

/**
 * 董事会的决策草稿（events.ts 按 boardIntervalDays 排期调用，再交给 events.openDecision；阶段一、二每季度一次，阶段三起更稀）。
 * 选项是几套有名字的资本计划（份额 + 松紧），外加“维持现状”；body 写上季度的经营现金流、现金余额、哪条线钱不够。
 */
export function makeBoardDecision(s: GameState): DecisionDraft {
  const f = s.finance, bg = f.budget;
  const who = f.merged ? '集团（合并后）' : 'SpaceX ';
  const qOcf = f.merged ? f.ocf.prevQuarter.tesla + f.ocf.prevQuarter.spacex : f.ocf.prevQuarter.spacex;
  const cash = f.pools[governedPool(s)];
  const short: string[] = [];
  for (const k of CAPEX_LINES) {
    const req = bg.prevQuarterRequested[k];
    if (req > 0 && bg.prevQuarterFunded[k] < 0.9 * req) short.push(`${CAPEX_LINE_LABELS[k]}只拿到 ${pct(bg.prevQuarterFunded[k] / req)}`);
  }
  const shortText = short.length > 0 ? `钱不够的线：${short.join('，')}。` : '上季度各投资线都拿到了想要的钱。';
  const teslaText = f.merged ? '' : `Tesla 现金 ${formatUsdZh(f.pools.tesla)}（不受这份计划管）。`;
  const body = `${who}上季度经营现金流 ${formatUsdZh(qOcf)}，现金余额 ${formatUsdZh(cash)}。${shortText}${teslaText}`
    + `现行计划「${f.plan.label}」（${STANCE_LABELS[f.plan.stance]}）：${sharesText(f.allocation)}。份额只在钱不够分时起作用：需求不到份额的线把余量让给别的线。`;
  const options: DecisionOption[] = [
    { id: 'keep', label: '维持现状', detail: `份额和松紧都不变。${stanceDetail(s, f.plan.stance)}。` },
  ];
  for (const id of Object.keys(CAPITAL_PLANS)) {
    const p = CAPITAL_PLANS[id];
    options.push({ id, label: p.label, detail: `${sharesText(p.shares)}。${stanceDetail(s, p.stance)}。` });
  }
  // M4 修复 G2（R-36）：董事会按现实分钟排，阶段三起不再是每季度一次，标题写这份计划管多久（到下一次董事会）。
  // （M5 二波 DEN 续，调度方）阶段四起还要乘 paceScale，否则标题的月数会跟实际间隔不一致。
  const span = boardSpan(boardIntervalDays(s.phase.current, s.replication.paceScale));
  const every = span.quarterly ? '' : `阶段越往后时间走得越快，董事会现在每${span.every}开一次。`;
  return { kind: 'board', title: `董事会：${span.title}的资本计划`, body: body + every, options, defaultOptionId: 'keep', ref: null };
}

/** 董事会间隔（天）→ 标题里的「下季度」「接下来半年」……与“每半年开一次”里的「半年」（其他按月数）。 */
function boardSpan(days: number): { quarterly: boolean; title: string; every: string } {
  const months = Math.round(days / (DAYS_PER_YEAR / 12));
  switch (months) {
    case 3: return { quarterly: true, title: '下季度', every: '季度' };
    case 6: return { quarterly: false, title: '接下来半年', every: '半年' };
    case 9: return { quarterly: false, title: '接下来九个月', every: '九个月' };
    case 12: return { quarterly: false, title: '接下来一年', every: '年' };
    default: return { quarterly: false, title: `接下来约 ${months} 个月`, every: `约 ${months} 个月` };
  }
}

/** 董事会等经济类决策的处理。返回 ok 即视为已处理。 */
export function resolveEconomyDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  if (d.kind !== 'board') return fail('invalid', '这个决策不归经济模块处理');
  if (optionId === 'keep') { logEvent(s, 'decision', `董事会：维持「${s.finance.plan.label}」`, 'info'); return { ok: true }; }
  const p = CAPITAL_PLANS[optionId];
  if (p === undefined) return fail('invalid', '没有这个资本计划');
  s.finance.allocation = { ...p.shares };
  s.finance.plan = { id: optionId, label: p.label, stance: p.stance };
  logEvent(s, 'decision', `董事会通过资本计划「${p.label}」（${STANCE_LABELS[p.stance]}）`, 'info');
  return { ok: true };
}
