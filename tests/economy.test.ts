import { describe, expect, it } from 'vitest';
import { START } from '../src/data/start2027';
import {
  BUDGET_LUMP_DAYS, CAPITAL_ALLOCATION_START, CAPITAL_PLANS, DAYS_PER_QUARTER, DAYS_PER_YEAR, EQUITY_MAX_PER_QUARTER_SHARE,
  RELATED_PARTY_CREDIBILITY_HIT, RELATED_PARTY_FINE_SHARE, RELATED_PARTY_LIMIT_USD_PER_YEAR,
} from '../src/data/balance';
import { createInitialState, type GameState } from '../src/sim/state';
import {
  CAPEX_LINES, beginDayEconomy, debtCapacity, entityDebtRate, equityDiscount, handleEconomyAction, makeBoardDecision,
  resolveEconomyDecision, spendable, startBase, stepEconomy, trySpend, trySpendExact, waterFill, type CapexLine,
} from '../src/sim/economy';
import { openDecision } from '../src/sim/events';

const SEED = 4242;
const json = (x: unknown): string => JSON.stringify(x);
const lines = (v: Partial<Record<CapexLine, number>>): Record<CapexLine, number> => {
  const r = {} as Record<CapexLine, number>;
  for (const k of CAPEX_LINES) r[k] = v[k] ?? 0;
  return r;
};

/** 一天只跑经济模块：开账 → fn（各模块花钱）→ 结算。 */
function econDay(s: GameState, fn: (s: GameState) => void = () => {}): void {
  beginDayEconomy(s);
  fn(s);
  stepEconomy(s);
  s.day++;
}

function fresh(): GameState {
  const s = createInitialState(SEED);
  s.events.pending = null; // 只测经济模块，不需要回答合并决策
  return s;
}

describe('加权注水（waterFill）', () => {
  const w = { ...CAPITAL_ALLOCATION_START };
  it('钱够：每条线拿满需求，余量返回', () => {
    const d = lines({ launch: 10, ground: 20, chips: 5 });
    const out = lines({});
    const surplus = waterFill(100, d, w, out);
    expect(surplus).toBeCloseTo(65, 9);
    expect(out).toEqual(d);
  });
  it('钱不够：需求不到份额的线拿满，把余量让给别的线；其余按份额分；总额 = 预算', () => {
    const d = lines({ launch: 1, ground: 1000, orbital: 1000, chips: 1000, research: 1000, projects: 1000 });
    const out = lines({});
    expect(waterFill(100, d, w, out)).toBe(-1);
    expect(out.launch).toBe(1); // 份额 20% 远大于需求 1：拿满，让出余量
    let sum = 0;
    for (const k of CAPEX_LINES) sum += out[k];
    expect(sum).toBeCloseTo(100, 9);
    // 其余五条线按份额分剩下的 99：ground : chips = 0.25 : 0.15
    expect(out.ground / out.chips).toBeCloseTo(0.25 / 0.15, 9);
    expect(out.ground).toBeCloseTo(99 * 0.25 / 0.8, 9);
  });
  it('份额为 0 的线在钱不够时拿不到新额度', () => {
    const w0 = { launch: 0, ground: 0.5, orbital: 0.5, chips: 0, research: 0, projects: 0 };
    const out = lines({});
    waterFill(10, lines({ launch: 100, ground: 100, orbital: 100 }), w0, out);
    expect(out.launch).toBe(0);
    expect(out.ground).toBeCloseTo(5, 9);
  });
});

describe('额度：spendable / trySpend', () => {
  it('钱够时任何线都不被额度卡住（连续一年每天要 2,000 万美元）', () => {
    const s = fresh();
    s.finance.pools.spacex = 1e12; // 钱够：预算远大于六条线的需求之和（这里只跑经济模块，没有收入）
    const X = 2e7;
    for (let i = 0; i < DAYS_PER_YEAR; i++) {
      econDay(s, (st) => {
        for (const k of ['launchOps', 'groundCapex', 'orbitalCapex', 'chips', 'research', 'projects'] as const) {
          expect(trySpend(st, 'spacex', X, k)).toBe(X);
        }
      });
    }
    expect(s.finance.budget.constrained).toBe(false);
  });

  it('钱不够时按份额分；opex、利息不受额度限制', () => {
    const s = fresh();
    s.finance.plan.stance = 'conservative';
    // 两条线都要远超预算的钱
    const ask = 1e9;
    const got = lines({});
    for (let i = 0; i < 200; i++) {
      econDay(s, (st) => {
        const g = trySpend(st, 'spacex', ask, 'groundCapex');
        const c = trySpend(st, 'spacex', ask, 'chips');
        if (i >= 100) { got.ground += g; got.chips += c; }
      });
    }
    expect(s.finance.budget.constrained).toBe(true);
    // 稳态下两条线按份额 0.25 : 0.15 拿钱
    expect(got.ground / got.chips).toBeCloseTo(CAPITAL_ALLOCATION_START.ground / CAPITAL_ALLOCATION_START.chips, 1);
    // 额度用完以后，opex 仍然只看现金
    for (const k of CAPEX_LINES) s.finance.budget.bucket[k] = 0;
    s.finance.budget.shared = 0;
    beginDayEconomy(s);
    expect(spendable(s, 'spacex', 'groundCapex')).toBe(0);
    expect(trySpend(s, 'spacex', 1e8, 'groundCapex')).toBe(0);
    expect(trySpend(s, 'spacex', 1e8, 'opex')).toBe(1e8);
    expect(spendable(s, 'spacex', 'interest')).toBe(s.finance.pools.spacex);
  });

  it('余量会让出去：需求小的线不占份额，别的线拿到超过自己份额的钱', () => {
    const s = fresh();
    s.finance.plan.stance = 'conservative';
    let ground = 0;
    for (let i = 0; i < 200; i++) {
      econDay(s, (st) => { const g = trySpend(st, 'spacex', 1e9, 'groundCapex'); if (i >= 100) ground += g; });
    }
    // 只有地面在要钱：它拿到的远超 25% 的份额（接近全部预算）
    const B = s.finance.budget.dailyUsd;
    expect(ground / 100).toBeGreaterThan(0.9 * B);
  });

  it('钱紧时整笔约 1 亿美元的发射也付得出去（额度桶能攒）', () => {
    const s = fresh();
    s.finance.plan.stance = 'conservative';
    for (const k of CAPEX_LINES) s.finance.budget.bucket[k] = 0;
    // 别的线把钱抢光；发射每天尝试一次整笔 1 亿
    let paidDay = -1;
    for (let i = 0; i < 180 && paidDay < 0; i++) {
      econDay(s, (st) => {
        trySpend(st, 'spacex', 1e9, 'groundCapex');
        trySpend(st, 'spacex', 1e9, 'chips');
        if (trySpendExact(st, 'spacex', 1e8, 'launchOps')) paidDay = i;
      });
    }
    expect(s.finance.budget.constrained).toBe(true);
    expect(paidDay).toBeGreaterThan(0);
    expect(paidDay).toBeLessThan(120);
  });

  it('整笔没付成时一分不花，需求按天摊记', () => {
    const s = fresh();
    beginDayEconomy(s);
    const before = s.finance.pools.spacex;
    expect(trySpendExact(s, 'spacex', 1e15, 'launchOps')).toBe(false);
    expect(s.finance.pools.spacex).toBe(before);
    expect(s.finance.budget.requestedToday.launch).toBeCloseTo(1e15 / BUDGET_LUMP_DAYS, 0);
  });

  it('Tesla 的支出不受资本计划管（未合并时）', () => {
    const s = fresh();
    for (const k of CAPEX_LINES) s.finance.budget.bucket[k] = 0;
    expect(spendable(s, 'tesla', 'chips')).toBe(START.tesla.cash.value);
    expect(spendable(s, 'spacex', 'chips')).toBe(0);
  });
});

describe('利息、市值', () => {
  it('第 0 天的利息与起点推算一致；付不出的利息滚进债务', () => {
    const s = fresh();
    const daily = START.spacex.debt.value * entityDebtRate(s, 'spacex') / DAYS_PER_YEAR;
    expect(daily * DAYS_PER_YEAR).toBeCloseTo(startBase().interestPerYear.spacex, 0);
    beginDayEconomy(s);
    stepEconomy(s);
    expect(s.finance.books.today.interest).toBeGreaterThan(0);
    s.finance.pools.spacex = 0;
    const d0 = s.finance.entities.spacex.debtUsd;
    econDay(s);
    expect(s.finance.entities.spacex.debtUsd).toBeGreaterThan(d0);
  });

  it('开局市值等于 START；营收不变时平滑地留在原处', () => {
    const s = fresh();
    expect(s.finance.entities.spacex.marketCapUsd).toBe(START.spacex.marketCap.value);
    expect(s.finance.entities.tesla.marketCapUsd).toBe(START.tesla.marketCap.value);
    // 只跑经济模块：没人记收入，营收下降，市值平滑下降而不是一步跳
    econDay(s);
    const r = s.finance.entities.spacex.marketCapUsd / START.spacex.marketCap.value;
    expect(r).toBeLessThan(1);
    expect(r).toBeGreaterThan(0.99);
  });
});

describe('融资行动', () => {
  it('增发：季度上限、折价、稀释与估值压力；失败时状态不变', () => {
    const s = fresh();
    const cap = s.finance.entities.spacex.marketCapUsd;
    const room = EQUITY_MAX_PER_QUARTER_SHARE * cap;
    const before = json(s);
    const r = handleEconomyAction(s, { type: 'raiseEquity', entity: 'spacex', usd: room * 1.01 });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.code).toBe('blocked'); expect(r.message).toMatch(/[一-鿿]/); }
    expect(json(s)).toBe(before);
    const cash0 = s.finance.pools.spacex;
    expect(handleEconomyAction(s, { type: 'raiseEquity', entity: 'spacex', usd: room })).toEqual({ ok: true });
    expect(s.finance.pools.spacex - cash0).toBeCloseTo(room * (1 - equityDiscount(s)), 0);
    expect(s.finance.entities.spacex.dilution).toBeGreaterThan(0);
    expect(s.finance.entities.spacex.overhang).toBeLessThan(1);
    // 同一季度不能再增发
    expect(handleEconomyAction(s, { type: 'raiseEquity', entity: 'spacex', usd: 1e6 }).ok).toBe(false);
    // 下个季度额度恢复
    for (let i = 0; i < DAYS_PER_QUARTER; i++) econDay(s);
    expect(handleEconomyAction(s, { type: 'raiseEquity', entity: 'spacex', usd: 1e6 }).ok).toBe(true);
  });

  it('增发折价随信誉变差而变大；审查期内禁止增发', () => {
    const s = fresh();
    s.projects.credibility = 90;
    const hi = equityDiscount(s);
    s.projects.credibility = 20;
    expect(equityDiscount(s)).toBeGreaterThan(hi);
    s.companies.governance.merger.status = 'review';
    const r = handleEconomyAction(s, { type: 'raiseEquity', entity: 'tesla', usd: 1e8 });
    expect(r.ok).toBe(false);
    expect(handleEconomyAction(s, { type: 'raiseEquity', entity: 'neuralink', usd: 1e8 }).ok).toBe(true);
  });

  it('发债：额度受杠杆限制，利率随杠杆上升；还债', () => {
    const s = fresh();
    const r0 = entityDebtRate(s, 'spacex');
    const capUsd = debtCapacity(s, 'spacex');
    expect(capUsd).toBeGreaterThan(0);
    expect(handleEconomyAction(s, { type: 'issueDebt', entity: 'spacex', usd: capUsd * 1.01 }).ok).toBe(false);
    expect(handleEconomyAction(s, { type: 'issueDebt', entity: 'spacex', usd: capUsd })).toEqual({ ok: true });
    expect(entityDebtRate(s, 'spacex')).toBeGreaterThan(r0 + 0.03);
    expect(debtCapacity(s, 'spacex')).toBeCloseTo(0, -3);
    expect(handleEconomyAction(s, { type: 'repayDebt', entity: 'spacex', usd: 1e20 }).ok).toBe(false);
    const d = s.finance.entities.spacex.debtUsd;
    expect(handleEconomyAction(s, { type: 'repayDebt', entity: 'spacex', usd: 1e10 })).toEqual({ ok: true });
    expect(s.finance.entities.spacex.debtUsd).toBeCloseTo(d - 1e10, 0);
    expect(handleEconomyAction(s, { type: 'repayDebt', entity: 'boring', usd: 1 }).ok).toBe(false);
  });

  it('关联交易：越过年度额度时罚款并扣信誉，只记一次诉讼，不每天重复罚', () => {
    const s = fresh();
    const cred0 = s.projects.credibility;
    expect(handleEconomyAction(s, { type: 'relatedPartyTransfer', from: 'tesla', to: 'spacex', usd: RELATED_PARTY_LIMIT_USD_PER_YEAR + 1e9, kind: 'loan' })).toEqual({ ok: true });
    econDay(s);
    expect(s.finance.relatedParty.lawsuits).toBe(1);
    expect(s.finance.books.today.fines).toBeCloseTo(1e9 * RELATED_PARTY_FINE_SHARE, 0);
    expect(s.projects.credibility).toBeCloseTo(cred0 - RELATED_PARTY_CREDIBILITY_HIT, 9);
    for (let i = 0; i < 10; i++) econDay(s);
    expect(s.finance.relatedParty.lawsuits).toBe(1);
    expect(s.finance.books.year.fines).toBeCloseTo(1e9 * RELATED_PARTY_FINE_SHARE, 0);
    // 再超额：只对新增部分罚款，同一年不再记诉讼
    handleEconomyAction(s, { type: 'relatedPartyTransfer', from: 'spacex', to: 'tesla', usd: 1e9, kind: 'transfer' });
    econDay(s);
    expect(s.finance.relatedParty.lawsuits).toBe(1);
    expect(s.finance.books.year.fines).toBeCloseTo(2e9 * RELATED_PARTY_FINE_SHARE, 0);
  });

  it('关联交易：钱不够被拒绝；合并后 Tesla ↔ SpaceX 划转被拒绝', () => {
    const s = fresh();
    const before = json(s);
    expect(handleEconomyAction(s, { type: 'relatedPartyTransfer', from: 'boring', to: 'spacex', usd: 1e15, kind: 'transfer' }).ok).toBe(false);
    expect(json(s)).toBe(before);
    s.finance.merged = true;
    s.finance.pools.group = s.finance.pools.tesla + s.finance.pools.spacex; s.finance.pools.tesla = 0; s.finance.pools.spacex = 0;
    const r = handleEconomyAction(s, { type: 'relatedPartyTransfer', from: 'tesla', to: 'spacex', usd: 1e9, kind: 'transfer' });
    expect(r.ok).toBe(false);
  });
});

describe('季度董事会', () => {
  it('选项是维持现状加几套有名字的计划；body 写现金流、余额和缺钱的线；选了就生效', () => {
    const s = fresh();
    s.finance.budget.prevQuarterRequested.ground = 100;
    s.finance.budget.prevQuarterFunded.ground = 40;
    const d = makeBoardDecision(s);
    expect(d.kind).toBe('board');
    expect(d.defaultOptionId).toBe('keep');
    expect(d.options.map((o) => o.id)).toEqual(['keep', ...Object.keys(CAPITAL_PLANS)]);
    expect(d.body).toContain('经营现金流');
    expect(d.body).toContain('地面机房只拿到 40%');
    for (const o of d.options) expect(o.detail.length).toBeGreaterThan(10);
    const id = openDecision(s, d);
    const dec = s.events.pending!;
    expect(dec.id).toBe(id);
    expect(resolveEconomyDecision(s, dec, 'orbitalBet')).toEqual({ ok: true });
    expect(s.finance.allocation).toEqual(CAPITAL_PLANS.orbitalBet.shares);
    expect(s.finance.plan.stance).toBe('aggressive');
    expect(resolveEconomyDecision(s, dec, 'keep')).toEqual({ ok: true });
    expect(s.finance.plan.id).toBe('orbitalBet');
  });
});
