import { describe, expect, it } from 'vitest';
import { DAYS_PER_YEAR, LEASE_RENEW_TERM_DAYS, PRICE_FACTOR_PER_OOM_BEHIND } from '../src/data/balance';
import { START } from '../src/data/start2027';
import { createInitialState, type GameState } from '../src/sim/state';
import {
  activeLeasedW, leaseRaiseTerms, leaseRevenueStartPerYear, makeLeaseExpiryDecision, resolveComputeDecision,
  serveRevenueStartPerYear, spotBaseUsdPerWYear, stepCompute, summarizeCompute,
} from '../src/sim/compute';
import { stepMarkets } from '../src/sim/markets';
import { applyAction } from '../src/sim/actions';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { uniform } from '../src/sim/random';
import type { Decision } from '../src/sim/events';

const SEED = 777;
const fresh = (): GameState => createInitialState(SEED, { worldLine: 'reference' });

function asDecision(s: GameState, id: string): Decision {
  const lease = s.compute.leases.find((l) => l.id === id)!;
  return { ...makeLeaseExpiryDecision(s, lease), id: 'dx', openedDay: s.day };
}

describe('第 0 天的收入对上 START', () => {
  it('租金年化 260.4 亿、Grok 服务年化 130.9 亿（都由 START 推出；服务收入 M3 起由 markets 记账）', () => {
    const s = fresh();
    const X = START.spacex;
    expect(leaseRevenueStartPerYear()).toBeCloseTo((X.leaseAnthropicPerMonth.value + X.leaseGooglePerMonth.value) * 12, 0);
    expect(leaseRevenueStartPerYear()).toBeCloseTo(260.4e8, -5);
    expect(serveRevenueStartPerYear()).toBeCloseTo(130.88e8, -5);
    const l0 = s.finance.books.today.lease, g0 = s.finance.books.today.grokServe;
    stepCompute(s);
    expect((s.finance.books.today.lease - l0) * DAYS_PER_YEAR / leaseRevenueStartPerYear()).toBeCloseTo(1, 9);
    expect(s.finance.books.today.grokServe).toBe(g0); // compute 不再记服务收入
    stepMarkets(s);
    expect((s.finance.books.today.grokServe - g0) * DAYS_PER_YEAR / serveRevenueStartPerYear()).toBeCloseTo(1, 9);
    expect(s.compute.serve.revenuePerYear).toBeLessThan(s.compute.serve.marketCapPerYear);
  });

  it('开局分配：合同之外没有现货出租，训练与服务各半', () => {
    const s = fresh();
    expect(s.compute.alloc.lease).toBe(0);
    expect(s.compute.metrics.spotW).toBe(0);
    expect(s.compute.metrics.leasedW).toBeCloseTo(START.spacex.leasedComputeShare.value * START.spacex.computePower.value, 0);
    expect(s.compute.metrics.serveW).toBeCloseTo(s.compute.metrics.trainW, 0);
  });
});

describe('分配与现货', () => {
  it('现货出租有收入，且不超过现货市场容量；超出的回流到服务与训练', () => {
    const s = fresh();
    applyAction(s, { type: 'setComputeAllocation', lease: 1, serve: 0, train: 0 });
    stepCompute(s);
    const m = s.compute.metrics;
    expect(m.spotW).toBeCloseTo(s.compute.rent.spotCapW, 0);
    expect(m.leasedW + m.spotW + m.serveW + m.trainW).toBeCloseTo(m.totalW, 0);
    expect(s.compute.rent.spotPerYear).toBeCloseTo(m.spotW * spotBaseUsdPerWYear(s), 0);
    expect(m.trainW).toBeGreaterThan(0);
  });

  it('服务算力越多收入越高，但不超过市场上限（服务收入由 markets 算）', () => {
    const s = fresh();
    applyAction(s, { type: 'setComputeAllocation', lease: 0, serve: 1, train: 0 });
    stepCompute(s); stepMarkets(s);
    const r1 = s.compute.serve.revenuePerYear;
    expect(r1).toBeGreaterThan(serveRevenueStartPerYear());
    expect(r1).toBeLessThanOrEqual(s.compute.serve.marketCapPerYear);
    // 地面算力翻十倍：撞上市场上限
    s.ground.sites[0].chipW *= 10; s.ground.sites[0].gridW *= 10; s.ground.sites[0].capacityW *= 10;
    s.ground.metrics.effectiveW *= 10; s.ground.metrics.flops *= 10;
    stepCompute(s); stepMarkets(s);
    expect(s.compute.serve.revenuePerYear).toBe(s.compute.serve.marketCapPerYear);
  });

  it('落后越多价格越低：已发布版本再落后 1 个量级，服务能力（每 FLOP 的价格）乘价格系数；收入的变化见 markets.test', () => {
    const s = fresh();
    stepCompute(s); stepMarkets(s);
    const c0 = s.compute.serve.capacityPerYear;
    s.grok.Grel -= 1;
    stepCompute(s); stepMarkets(s);
    expect(s.compute.serve.capacityPerYear / c0).toBeCloseTo(PRICE_FACTOR_PER_OOM_BEHIND, 9);
  });

  it('算力掉到合同功率以下：按比例少交付、少收租金，并记日志', () => {
    const s = fresh();
    const contracted = activeLeasedW(s.compute);
    s.ground.metrics.effectiveW = contracted / 2;
    s.ground.metrics.flops = (contracted / 2) * START.engineering.chipEfficiencyH100.value;
    const l0 = s.finance.books.today.lease;
    stepCompute(s);
    expect(s.compute.metrics.leasedW).toBeCloseTo(contracted / 2, 0);
    expect((s.finance.books.today.lease - l0) * DAYS_PER_YEAR).toBeCloseTo(leaseRevenueStartPerYear() / 2, -2);
    expect(s.compute.leaseShortfall).toBe(true);
    expect(s.events.log.some((e) => e.kind === 'lease' && e.text.includes('不够交付'))).toBe(true);
  });
});

describe('租约到期', () => {
  it('续约：按现货价锁定新合同，到期日生成新租约；body 写出新旧年租金', () => {
    const s = fresh();
    const l1 = s.compute.leases[0];
    const d = asDecision(s, 'l1');
    expect(d.body).toContain('年租金');
    expect(d.options.map((o) => o.id)).toEqual(['renew', 'raise', 'reclaim']);
    expect(d.defaultOptionId).toBe('renew');
    expect(resolveComputeDecision(s, d, 'renew').ok).toBe(true);
    const expectMonthly = (spotBaseUsdPerWYear(s) * l1.powerW) / 12;
    expect(l1.renewUsdPerMonth).toBeCloseTo(expectMonthly, 0);
    s.day = l1.endDay;
    stepCompute(s);
    expect(l1.status).toBe('expired');
    const nl = s.compute.leases[s.compute.leases.length - 1];
    expect(nl.tenant).toBe('Anthropic');
    expect(nl.status).toBe('active');
    expect(nl.usdPerMonth).toBeCloseTo(expectMonthly, 0);
    expect(nl.endDay).toBe(s.day + LEASE_RENEW_TERM_DAYS);
    expect(nl.usdPerMonth).toBeLessThan(l1.usdPerMonth / 2); // 现货价远低于旧合同：现金断崖
  });

  it('收回自用：到期后租约结束，算力回到自己手里', () => {
    const s = fresh();
    const l1 = s.compute.leases[0];
    resolveComputeDecision(s, asDecision(s, 'l1'), 'reclaim');
    s.day = l1.endDay;
    const own0 = s.compute.metrics.serveW + s.compute.metrics.trainW;
    stepCompute(s);
    expect(l1.status).toBe('reclaimed');
    expect(s.compute.leases.length).toBe(2);
    expect(s.compute.metrics.serveW + s.compute.metrics.trainW).toBeCloseTo(own0 + l1.powerW, 0);
  });

  it('要求维持高价：按 market 流决定接受与否，拒绝则到期结束', () => {
    const s = fresh();
    const l1 = s.compute.leases[0];
    const { acceptP, askUsdPerWYear } = leaseRaiseTerms(s, l1);
    expect(acceptP).toBeGreaterThan(0);
    expect(acceptP).toBeLessThan(1);
    const peek = { ...s.rng };
    const u = uniform(peek, 'market');
    resolveComputeDecision(s, asDecision(s, 'l1'), 'raise');
    if (u < acceptP) {
      expect(l1.decision).toBe('renew');
      expect(l1.renewUsdPerMonth).toBeCloseTo((askUsdPerWYear * l1.powerW) / 12, 0);
    } else {
      expect(l1.decision).toBe('lapse');
      s.day = l1.endDay;
      stepCompute(s);
      expect(l1.status).toBe('expired');
      expect(s.compute.leases.length).toBe(2);
    }
  });

  it('没做决定就到期：按默认选项（现货价续约）', () => {
    const s = fresh();
    const l2 = s.compute.leases[1];
    s.day = l2.endDay;
    stepCompute(s);
    expect(l2.status).toBe('expired');
    expect(s.compute.leases.some((l) => l.tenant === 'Google' && l.status === 'active')).toBe(true);
  });
});

describe('长跑（走 tick.advance）', () => {
  it('两年：不变量不破，服务收入不超过上限，同种子两次结果逐位相同', () => {
    const run = (): GameState => {
      const s = createInitialState(SEED, { worldLine: 'reference' });
      advance(s, 364 * 2, { policy: defaultPolicy, ctx: { checkInvariants: true } });
      return s;
    };
    const a = run(), b = run();
    expect(a.compute.serve.revenuePerYear).toBeLessThanOrEqual(a.compute.serve.marketCapPerYear);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    summarizeCompute(a);
    expect(Number.isFinite(a.grok.G)).toBe(true);
  });
});
