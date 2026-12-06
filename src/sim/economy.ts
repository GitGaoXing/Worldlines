// economy.ts — 集团经济：现金池、账本、融资、关联交易、资本分配。
//
// 【所有权】切片 state.finance。别的模块不直接改它，只通过本文件的改写接口：
//   trySpend（花钱，永不透支）、earn（收入）、mergePools（合并完成时由 companies 调用）。
//
// 【M2 应有的行为】（实现者：economy 包）
// - 四条现金流：Starlink 订阅、汽车与储能、算力租约、Robotaxi —— 收入由各自模块调 earn 记账，本模块只汇总。
// - 资本开支：各模块调 trySpend；钱不够时按调用顺序（tick 的固定模块顺序）先到先得，trySpend 返回实际花掉的钱，
//   调用方按实际金额推进。funding.requestedToday / fundedToday 记录当天想花与花到的钱，压力读数 pressure 用它们的
//   平滑值（资金瓶颈）。
// - 资本分配（季度董事会）：allocation 是可支配预算在各投资线之间的份额；实现者可在 trySpend 里按投资线限额。
// - 融资：上市公司（Tesla、SpaceX）增发或发债，价格取决于市值和信誉（balance：EQUITY_*、DEBT_*）；
//   Neuralink、Boring 只能私募（PRIVATE_ROUND_MAX_SHARE）。合并审查期内不能增发（companies.isMergerReview）。
//   利息每天按 debtUsd × 利率 / 364 记到 'interest'。
// - 关联交易：未合并时 Tesla ↔ SpaceX 的转账、借款、供货累计到 relatedParty.yearUsd，超过年度额度
//   （RELATED_PARTY_LIMIT_USD_PER_YEAR）的部分罚款（RELATED_PARTY_FINE_SHARE）并扣信誉（projects.adjustCredibility），
//   记一条事件。合并后不受限。
// - 市值：M2 可以用“营收倍数 × 信誉 × 承诺带来的估值提升（projects.valuationBoost）”的简单式子，写在本文件里。
// - 季度董事会决策（events 排程，kind 'board'）的选项和处理写在 resolveEconomyDecision。
//
// 【不变量】所有现金池 ≥ 0 且有限；债务 ≥ 0。trySpend 保证前者。

import { CAPITAL_ALLOCATION_START, CREDIBILITY_MAX, FUNDING_SMOOTH_DAYS } from '../data/balance';
import { START } from '../data/start2027';
import { isMonthStart, isYearStart } from './calendar';
import { POOL_IDS, makePressure, type EntityId, type PoolId, type Pressure, type PublicEntityId } from './ids';
import type { ActionResult, EconomyAction } from './actions';
import type { Decision, DecisionDraft } from './events';
import type { GameState, InitContext } from './state';

// ============================================================================
// 账本
// ============================================================================

/** 收入线。 */
export const REVENUE_LINES = ['starlink', 'auto', 'storage', 'robotaxi', 'fsd', 'lease', 'grokServe', 'launchServices', 'otherRevenue'] as const;
/** 支出线。 */
export const COST_LINES = ['opex', 'chips', 'groundCapex', 'orbitalCapex', 'launchOps', 'projects', 'research', 'interest', 'fines'] as const;
/** 融资与内部划转线（不算经营现金流）。 */
export const FINANCING_LINES = ['equity', 'debt', 'repayment', 'relatedIn', 'relatedOut'] as const;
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

/** 资本分配的投资线（季度董事会分配可支配预算）。 */
export const CAPEX_LINES = ['launch', 'ground', 'orbital', 'chips', 'research', 'projects'] as const;
export type CapexLine = (typeof CAPEX_LINES)[number];
/** 各投资线的份额，之和为 1。 */
export type CapitalAllocation = Record<CapexLine, number>;

// ============================================================================
// 切片
// ============================================================================

export interface EntityFinance {
  /** 市值（私营公司为估值），美元。 */
  marketCapUsd: number;
  /** 未偿债务，美元。 */
  debtUsd: number;
  /** 未动用授信，美元。 */
  creditLineUsd: number;
  /** 本季度已增发/私募的金额，美元（季度上限用）。 */
  raisedThisQuarterUsd: number;
}

export interface FinanceState {
  /** 各现金池的现金，美元。合并前 'group' 为 0 不用；合并后 'tesla'、'spacex' 为 0 不用。 */
  pools: Record<PoolId, number>;
  /** Tesla 与 SpaceX 的资金池是否已打通（合并完成）。 */
  merged: boolean;
  entities: Record<EntityId, EntityFinance>;
  allocation: CapitalAllocation;
  books: { today: FlowBook; month: FlowBook; prevMonth: FlowBook; year: FlowBook; prevYear: FlowBook };
  funding: {
    /** 当天各模块想花的钱、实际花到的钱，美元。 */
    requestedToday: number;
    fundedToday: number;
    /** 约 30 天平滑的“想花 / 花到”，美元/日（资金压力用）。 */
    requestedSmooth: number;
    fundedSmooth: number;
  };
  relatedParty: {
    /** 本年度 Tesla ↔ SpaceX 关联交易累计，美元。 */
    yearUsd: number;
    /** 累计诉讼次数。 */
    lawsuits: number;
  };
  /** 资金压力：demand = 平滑想花，supply = 平滑花到（美元/日）。 */
  pressure: Pressure;
}

export function initFinance(_ctx: InitContext): FinanceState {
  const pools = {} as Record<PoolId, number>;
  for (const p of POOL_IDS) pools[p] = 0;
  pools.tesla = START.tesla.cash.value;
  pools.spacex = START.spacex.cash.value;
  // 【缺口】START 没有 Neuralink、Boring 的现金；用最近一次募资额作代理。
  pools.neuralink = START.neuralink.lastRoundSize.value;
  pools.boring = START.boring.seriesDRaise.value;
  const ent = (cap: number, credit: number, debt = 0): EntityFinance => ({ marketCapUsd: cap, debtUsd: debt, creditLineUsd: credit, raisedThisQuarterUsd: 0 });
  return {
    pools,
    merged: false,
    entities: {
      tesla: ent(START.tesla.marketCap.value, START.tesla.undrawnCredit.value, START.tesla.debt.value),
      spacex: ent(START.spacex.marketCap.value, 0, START.spacex.debt.value),
      neuralink: ent(START.neuralink.valuation.value, 0),
      boring: ent(START.boring.seriesDValuation.value, 0),
    },
    allocation: { ...CAPITAL_ALLOCATION_START },
    books: { today: makeFlowBook(), month: makeFlowBook(), prevMonth: makeFlowBook(), year: makeFlowBook(), prevYear: makeFlowBook() },
    funding: { requestedToday: 0, fundedToday: 0, requestedSmooth: 0, fundedSmooth: 0 },
    relatedParty: { yearUsd: 0, lawsuits: 0 },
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

/**
 * 花钱：从实体的现金池里最多扣 usd，返回实际扣掉的金额（≤ 现金，永不透支）。
 * usd 非有限或 ≤ 0 时什么都不做，返回 0。调用方按返回值推进（钱不够就按比例慢下来）。
 */
export function trySpend(s: GameState, e: EntityId, usd: number, line: CostLine): number {
  if (!(usd > 0) || !Number.isFinite(usd)) return 0;
  const f = s.finance;
  const pool = poolOf(s, e);
  const have = f.pools[pool];
  const amt = usd < have ? usd : have;
  f.pools[pool] = have - amt;
  f.funding.requestedToday += usd;
  f.funding.fundedToday += amt;
  if (amt > 0) addToBooks(f, line, amt);
  return amt;
}

/**
 * 这条支出线现在最多还能花多少，美元。离散的大额支出（一次发射、一颗卫星）先问这个，够了再花。
 * 【STUB】现在只看现金；实现者加上资本计划对各投资线的限额。
 */
export function spendable(s: GameState, e: EntityId, _line: CostLine): number {
  return cashOf(s, e);
}

/**
 * 整笔支出：钱（和预算）够就全额花掉并返回 true；不够就一分不花、返回 false，同时把这笔记成“想花没花到”（资金压力）。
 */
export function trySpendExact(s: GameState, e: EntityId, usd: number, line: CostLine): boolean {
  if (!(usd > 0) || !Number.isFinite(usd)) return false;
  if (spendable(s, e, line) < usd) { s.finance.funding.requestedToday += usd; return false; }
  trySpend(s, e, usd, line);
  return true;
}

/**
 * 关联供货入账：付款方已经用 trySpend 付过钱，这里把其中属于集团内另一家公司的那部分记成它的收入
 * （例如自建电源里的 Megapack 由 Tesla 供货）。未合并时计入关联交易的年度累计。
 */
export function creditRelatedSupply(s: GameState, to: EntityId, usd: number, line: RevenueLine): void {
  if (!(usd > 0) || !Number.isFinite(usd)) return;
  earn(s, to, usd, line);
  if (!s.finance.merged) s.finance.relatedParty.yearUsd += usd;
}

/** 记一笔收入，进实体的现金池。 */
export function earn(s: GameState, e: EntityId, usd: number, line: RevenueLine): void {
  if (!(usd > 0) || !Number.isFinite(usd)) return;
  const f = s.finance;
  f.pools[poolOf(s, e)] += usd;
  addToBooks(f, line, usd);
}

/** 记一笔融资流入（增发、借款），进实体的现金池。 */
export function addFinancing(s: GameState, e: EntityId, usd: number, line: 'equity' | 'debt'): void {
  if (!(usd > 0) || !Number.isFinite(usd)) return;
  const f = s.finance;
  f.pools[poolOf(s, e)] += usd;
  addToBooks(f, line, usd);
}

/** 合并完成：把 Tesla 与 SpaceX 的现金并入 'group'。只由 companies.ts 在审查期结束时调用。 */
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

// ============================================================================
// 每日步进
// ============================================================================

/** 每天第一个调用（tick 顺序 0）：清当天账、按月/年滚账。 */
export function beginDayEconomy(s: GameState): void {
  const f = s.finance;
  clearBook(f.books.today);
  f.funding.requestedToday = 0;
  f.funding.fundedToday = 0;
  if (s.day > 0 && isMonthStart(s.day)) { copyBook(f.books.month, f.books.prevMonth); clearBook(f.books.month); }
  if (s.day > 0 && isYearStart(s.day)) {
    copyBook(f.books.year, f.books.prevYear); clearBook(f.books.year);
    f.relatedParty.yearUsd = 0;
  }
}

/**
 * 【STUB】每日经济结算（tick 顺序 10，在所有花钱的模块之后）。
 * M2 应做：利息、季度增发额度清零、市值更新、关联交易超额处理、资金压力。
 * 现在只做资金压力的平滑（瓶颈分析需要），其余是空的。
 */
export function stepEconomy(s: GameState): void {
  const f = s.finance;
  const a = 1 / FUNDING_SMOOTH_DAYS;
  f.funding.requestedSmooth += (f.funding.requestedToday - f.funding.requestedSmooth) * a;
  f.funding.fundedSmooth += (f.funding.fundedToday - f.funding.fundedSmooth) * a;
  f.pressure.demand = f.funding.requestedSmooth;
  f.pressure.supply = f.funding.fundedSmooth;
}

// ============================================================================
// 行动与决策
// ============================================================================

/**
 * 处理经济类行动。setCapitalAllocation 已实现；增发、发债、还债、关联交易是 【STUB】（返回 unsupported）。
 * 校验失败返回 { ok: false, code, message }，message 是给玩家看的中文。
 */
export function handleEconomyAction(s: GameState, a: EconomyAction): ActionResult {
  switch (a.type) {
    case 'setCapitalAllocation': {
      s.finance.allocation = { ...a.allocation };
      return { ok: true };
    }
    case 'raiseEquity':
    case 'issueDebt':
    case 'repayDebt':
    case 'relatedPartyTransfer':
      return { ok: false, code: 'unsupported', message: '这项操作还没有实现（M2 economy 包）' };
  }
}

/**
 * 【STUB】季度董事会的决策草稿（events.ts 在每个季度初调用，再交给 events.openDecision）。
 * 实现者：选项是几套资本计划（各投资线的份额 + 资本开支上限的松紧），外加“维持现状”；body 里写上季度的现金流和余额。
 */
export function makeBoardDecision(_s: GameState): DecisionDraft {
  return {
    kind: 'board',
    title: '季度董事会',
    body: '董事会审议下一季度的资本计划。',
    options: [{ id: 'keep', label: '维持现状', detail: '各投资线的份额不变。' }],
    defaultOptionId: 'keep',
    ref: null,
  };
}

/** 【STUB】季度董事会等经济类决策的处理。返回 ok 即视为已处理。 */
export function resolveEconomyDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}
