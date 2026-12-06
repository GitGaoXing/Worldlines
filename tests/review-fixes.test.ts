// review-fixes.test.ts — M2 修复包 F：独立审查确认的 8 个模拟层问题的回归测试。
// 每条测试在修复前失败、修复后通过。新导出一律通过命名空间读取（旧代码里不存在时只让对应的测试失败，不让整个文件加载失败）。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as B from '../src/data/balance';
import { createInitialState, cloneState, SCHEMA_VERSION, type GameState } from '../src/sim/state';
import { applyAction, type Action } from '../src/sim/actions';
import { advance, stepDayInPlace } from '../src/sim/tick';
import * as E from '../src/sim/economy';
import * as P from '../src/sim/projects';
import * as C from '../src/sim/companies';
import { stepChips, terafabOutputWPerYear } from '../src/sim/chips';
import { resolveComputeDecision } from '../src/sim/compute';
import { resolveResearchDecision } from '../src/sim/research';
import { isMonthStart, isYearStart } from '../src/sim/calendar';
import { deserializeState, SAVE_FORMAT } from '../src/save/codec';
import type { Decision } from '../src/sim/events';
import type { Project } from '../src/sim/projects';

const SEED = 4242;
const answerDefault = (s: GameState): Action[] =>
  s.events.pending ? [{ type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId }] : [];
function answer(s: GameState, opt?: string): void {
  const p = s.events.pending!;
  const r = applyAction(s, { type: 'answerDecision', decisionId: p.id, optionId: opt ?? p.defaultOptionId });
  if (!r.ok) throw new Error(JSON.stringify(r));
}
function drain(s: GameState): void { while (s.events.pending) answer(s); }
function stepDays(s: GameState, n: number): void { for (let i = 0; i < n; i++) { drain(s); stepDayInPlace(s); } }
const last = (s: GameState): Project => s.projects.list[s.projects.list.length - 1];
/** 开局（回答完合并决策）。 */
function start(seed = SEED, merge = false): GameState {
  const s = createInitialState(seed);
  answer(s, merge ? 'merge' : 'decline');
  return s;
}

// ============================================================================
// 1【高】承诺零成本刷估值和信誉
// ============================================================================

describe('修复 1：承诺不能零成本刷估值和信誉', () => {
  it('计划花费低于 PROJECT_MIN_COST_USD 的立项被拒绝（审查脚本里的 2 美元卫星产线）', () => {
    const s = start();
    const r = applyAction(s, { type: 'startProject', template: 'satelliteLine', size: 1e-6, powerSource: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('invalid');
    expect(B.PROJECT_MIN_COST_USD).toBe(1e7);
    const okSize = B.PROJECT_MIN_COST_USD / (B.PROJECT_TEMPLATES.satelliteLine.costPerSize as number);
    expect(applyAction(s, { type: 'startProject', template: 'satelliteLine', size: okSize, powerSource: null }).ok).toBe(true);
  });

  it('承诺日期不能晚于公开区间上沿；第 100 万天的承诺被拒绝', () => {
    const s = start();
    const p = s.projects.list.find((x) => x.template === 'orbitalRefueling')!;
    const r = applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: 1_000_000 });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.code).toBe('invalid'); expect(r.message).toBe('承诺日期不能晚于公开的最晚完工日'); }
    const hi = Math.ceil(P.projectEtaInterval(s, p).hi);
    expect(applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: hi + 1 }).ok).toBe(false);
    expect(applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: hi }).ok).toBe(true);
  });

  it('20 个最小规模的项目都承诺在公开区间上沿：估值不涨，兑现也不加信誉', () => {
    const s = start();
    const t0 = E.targetMarketCap(s, 'spacex');
    const cred0 = s.projects.credibility;
    const size = B.PROJECT_MIN_COST_USD / (B.PROJECT_TEMPLATES.satelliteLine.costPerSize as number);
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      expect(applyAction(s, { type: 'startProject', template: 'satelliteLine', size, powerSource: null }).ok).toBe(true);
      const p = last(s);
      ids.push(p.id);
      expect(applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: Math.ceil(P.projectEtaInterval(s, p).hi) }).ok).toBe(true);
    }
    expect(P.valuationBoost(s)).toBe(0);
    expect(E.targetMarketCap(s, 'spacex')).toBe(t0);
    // 让它们马上完工：兑现的信誉变化为 0
    for (const id of ids) { const p = s.projects.list.find((x) => x.id === id)!; p.workDays = p.trueDays; }
    stepDays(s, 1);
    for (const id of ids) {
      const c = s.projects.list.find((x) => x.id === id)!.commitment!;
      expect(c.status).toBe('met');
      expect(c.credibilityDelta).toBe(0);
    }
    expect(s.projects.credibility).toBeLessThanOrEqual(cred0 + 1e-9);
  });

  it('重要性 m 与余量 slack：权重 = m × slack × (基础 + (1 − 基础) × 激进)，承诺时算定存进 commitment', () => {
    const s = start();
    const size = (2 * B.PROJECT_MIN_COST_USD) / (B.PROJECT_TEMPLATES.satelliteLine.costPerSize as number);
    applyAction(s, { type: 'startProject', template: 'satelliteLine', size, powerSource: null });
    const p = last(s);
    const e = P.projectEtaInterval(s, p);
    const due = Math.max(s.day + B.COMMIT_MIN_LEAD_DAYS, Math.round(e.mid));
    expect(applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: due }).ok).toBe(true);
    const c = p.commitment!;
    expect(c.materiality).toBeCloseTo((2 * B.PROJECT_MIN_COST_USD) / B.COMMIT_MATERIAL_COST_USD, 12);
    expect(c.slack).toBe(1);
    const w = c.materiality * c.slack * (B.COMMIT_BOOST_BASE_WEIGHT + (1 - B.COMMIT_BOOST_BASE_WEIGHT) * c.aggressiveness);
    expect(P.valuationBoost(s)).toBeCloseTo(B.COMMIT_VALUATION_BOOST_MAX * w, 12);
    // 逾期扣分也乘 m
    s.projects.credibility = 80;
    p.trueDays = 1e7;
    stepDays(s, due - s.day + 2);
    expect(80 - s.projects.credibility).toBeCloseTo(B.CREDIBILITY_LATE_LOSS_PER_MONTH * c.materiality, 9);
  });
});

// ============================================================================
// 2【高】年初/月初当天的行动绕过年度额度、流水被清掉
// ============================================================================

describe('修复 2：行动记的流水进新的一天、新的一期', () => {
  const atDay = (d: number): GameState => {
    const s = start(7);
    advance(s, d, { policy: answerDefault });
    drain(s);
    expect(s.day).toBe(d);
    return s;
  };
  const transferAndStep = (s: GameState): { lawsuits: number; fines: number } => {
    drain(s);
    const l0 = s.finance.relatedParty.lawsuits, f0 = s.finance.books.year.fines;
    expect(applyAction(s, { type: 'relatedPartyTransfer', from: 'tesla', to: 'spacex', usd: 20e9, kind: 'transfer' }).ok).toBe(true);
    stepDayInPlace(s);
    return { lawsuits: s.finance.relatedParty.lawsuits - l0, fines: s.finance.books.year.fines - f0 };
  };

  it('第 364 天（年初）和第 365 天各转 200 亿：都要罚款、诉讼 +1', () => {
    expect(isYearStart(B.DAYS_PER_YEAR)).toBe(true);
    const s364 = atDay(B.DAYS_PER_YEAR);
    const s365 = cloneState(s364);
    stepDays(s365, 1);
    for (const s of [s364, s365]) {
      const r = transferAndStep(s);
      expect(r.lawsuits).toBe(1);
      expect(r.fines).toBeCloseTo((20e9 - B.RELATED_PARTY_LIMIT_USD_PER_YEAR) * B.RELATED_PARTY_FINE_SHARE, -3);
      expect(s.finance.relatedParty.yearUsd).toBeGreaterThanOrEqual(20e9);
    }
  });

  it('月初当天的行动支出记进当月账本', () => {
    let d = 1;
    while (!isMonthStart(d)) d++;
    const s = atDay(d);
    expect(s.finance.books.month.repayment).toBe(0);
    expect(applyAction(s, { type: 'repayDebt', entity: 'tesla', usd: 1e9 }).ok).toBe(true);
    stepDayInPlace(s);
    expect(s.finance.books.month.repayment).toBeCloseTo(1e9, 0);
    expect(s.finance.books.prevMonth.repayment).toBe(0);
  });
});

// ============================================================================
// 3【中】砍掉开局在建项目凭空退钱，退款记成营收
// ============================================================================

describe('修复 3：砍项目只退游戏内实付的钱，记资产处置不记营收', () => {
  it('第 0 天砍掉开局在建的机房：一分钱不退，也不记营收', () => {
    const s = start(1);
    const dc = s.projects.list.find((p) => p.template === 'groundDataCenter')!;
    expect(dc.spentUsd).toBeGreaterThan(0);
    const cash0 = E.totalCash(s), rev0 = s.finance.books.year.otherRevenue, today0 = s.finance.revenue.today.spacex;
    expect(applyAction(s, { type: 'cancelProject', projectId: dc.id }).ok).toBe(true);
    expect(E.totalCash(s)).toBe(cash0);
    expect(s.finance.books.year.otherRevenue).toBe(rev0);
    expect(s.finance.revenue.today.spacex).toBe(today0);
  });

  it('游戏内立的项目：按实付 × CANCEL_RECOVERY 退，进 assetSale，不进营收和经营现金流', () => {
    const s = start(1);
    applyAction(s, { type: 'startProject', template: 'selfPower', size: 1e9, powerSource: null });
    const p = last(s);
    stepDays(s, 20);
    expect(p.paidUsd).toBeGreaterThan(0);
    expect(p.paidUsd).toBe(p.spentUsd);
    const cash0 = s.finance.pools.spacex, rev0 = s.finance.books.year.otherRevenue, ocf0 = s.finance.ocf.today.spacex, rt0 = s.finance.revenue.today.spacex;
    const sale0 = (s.finance.books.year as Record<string, number>).assetSale ?? 0;
    expect(applyAction(s, { type: 'cancelProject', projectId: p.id }).ok).toBe(true);
    const back = p.paidUsd * B.CANCEL_RECOVERY;
    expect(s.finance.pools.spacex - cash0).toBeCloseTo(back, 0);
    expect((s.finance.books.year as Record<string, number>).assetSale - sale0).toBeCloseTo(back, 0);
    expect(s.finance.books.year.otherRevenue).toBe(rev0);
    expect(s.finance.ocf.today.spacex).toBe(ocf0);
    expect(s.finance.revenue.today.spacex).toBe(rt0);
  });

  it('Terafab：按两家各自实付的比例退', () => {
    const s = start(1);
    applyAction(s, { type: 'startProject', template: 'terafab', size: 1, powerSource: null });
    const p = last(s);
    stepDays(s, 5);
    expect(p.paidUsd).toBeGreaterThan(0);
    expect(p.paidTeslaUsd).toBeCloseTo(p.paidUsd * B.TERAFAB_TESLA_SHARE, 0);
    const t0 = s.finance.pools.tesla, x0 = s.finance.pools.spacex;
    applyAction(s, { type: 'cancelProject', projectId: p.id });
    expect(s.finance.pools.tesla - t0).toBeCloseTo(p.paidTeslaUsd * B.CANCEL_RECOVERY, 0);
    expect(s.finance.pools.spacex - x0).toBeCloseTo((p.paidUsd - p.paidTeslaUsd) * B.CANCEL_RECOVERY, 0);
  });
});

// ============================================================================
// 4【中】隐藏的真实完工日不能从公开区间反推
// ============================================================================

/** 一组项目：几个种子的开局项目 + 每种模板新立的项目。 */
function sampleProjects(): { s: GameState; p: Project }[] {
  const out: { s: GameState; p: Project }[] = [];
  for (let seed = 1; seed <= 12; seed++) {
    const s = start(seed);
    for (const t of ['launchPad', 'groundDataCenter', 'orbitalRefueling', 'satelliteLine', 'selfPower'] as const) {
      P.startProject(s, t, t === 'groundDataCenter' || t === 'selfPower' ? 1e9 : t === 'satelliteLine' ? 200 : 1, t === 'groundDataCenter' ? 'grid' : null);
    }
    for (const p of s.projects.list) out.push({ s, p: { ...p, workDays: 0 } });
  }
  return out;
}

describe('修复 4：公开区间分级嵌套', () => {
  it('(a) 任何时刻真实完工日都在公开区间里（先验级只在真实值落在 90% 区间内时要求），各级逐级嵌套', () => {
    let checked = 0, tails = 0;
    for (const { s, p } of sampleProjects()) {
      const [a, b] = P.slipRange(p.slipClass);
      const inPrior = p.trueDays >= p.plannedDays * a && p.trueDays <= p.plannedDays * b;
      if (!inPrior) tails++;
      const step = Math.max(0.5, p.trueDays / 400);
      let prevStage = -1;
      for (let w = 0; w < p.trueDays; w += step) {
        p.workDays = w;
        const k = P.etaStage(p);
        const e = P.projectEtaInterval(s, p);
        const trueEnd = s.day + (p.trueDays - w);
        if (k >= 1 || inPrior) {
          expect(e.lo).toBeLessThanOrEqual(trueEnd + 1e-6);
          expect(e.hi).toBeGreaterThanOrEqual(trueEnd - 1e-6);
          checked++;
        }
        if (k !== prevStage && k >= 1) {
          const cur = P.etaWindowAtStage(p, k), par = P.etaWindowAtStage(p, k - 1);
          expect(cur.lo).toBeLessThanOrEqual(p.trueDays + 1e-9);
          expect(cur.hi).toBeGreaterThanOrEqual(p.trueDays - 1e-9);
          if (k >= 2 || inPrior) {
            expect(cur.lo).toBeGreaterThanOrEqual(par.lo - 1e-9);
            expect(cur.hi).toBeLessThanOrEqual(par.hi + 1e-9);
          }
          prevStage = k;
        }
      }
    }
    expect(checked).toBeGreaterThan(10000);
    expect(tails).toBeGreaterThan(0); // 样本里有真实值落在先验区间外的项目，第 1 级之后照样包含真实值
  });

  it('进级只看公开进度：门槛 0.5、0.75、1.0……', () => {
    const p = { workDays: 0, plannedDays: 100 };
    const at = (q: number): number => P.etaStage({ ...p, workDays: q * 100 });
    expect([at(0.49), at(0.5), at(0.74), at(0.75), at(1.0), at(1.3)]).toEqual([0, 1, 1, 2, 3, 4]);
  });

  it('(b) 存在两个真实工期不同、但公开区间序列完全相同的项目（反推不唯一）', () => {
    const s = start(3);
    const base = P.startProject(s, 'launchPad', 1, null);
    const [a] = P.slipRange(base.slipClass);
    const L0 = base.plannedDays * a;
    let found: { A: Project; B: Project } | null = null;
    for (let seed = 1; seed < 500 && found === null; seed++) {
      const A: Project = { ...base, etaSeed: seed, trueDays: L0 + 1, workDays: 0 };
      const Bp: Project = { ...base, etaSeed: seed, trueDays: L0 + 3, workDays: 0 };
      let same = true;
      for (let w = 0; w < A.trueDays && same; w += 0.5) {
        A.workDays = w; Bp.workDays = w;
        const ea = P.projectEtaInterval(s, A), eb = P.projectEtaInterval(s, Bp);
        same = ea.lo === eb.lo && ea.hi === eb.hi;
      }
      if (same) found = { A, B: Bp };
    }
    expect(found).not.toBeNull();
    expect(found!.A.trueDays).not.toBe(found!.B.trueDays);
  });

  it('(c) 审查脚本的反推公式不再得到真实完工日', () => {
    let exact = 0, tried = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const s = start(seed);
      applyAction(s, { type: 'startProject', template: 'launchPad', size: 1, powerSource: null });
      const p = last(s);
      const [a, b] = P.slipRange(B.PROJECT_TEMPLATES[p.template].slip);
      const loEnd = p.startDay + p.plannedDays * a, hiEnd = p.startDay + p.plannedDays * b;
      for (let d = 0; d < 3000 && p.status === 'active'; d++) {
        stepDays(s, 1);
        if (p.status !== 'active') break;
        const e = P.projectEtaInterval(s, p);
        const w = 1 - (e.hi - e.lo) / (hiEnd - loEnd);
        if (w > 1e-6) {
          const T = (e.lo - loEnd * (1 - w)) / w;
          const actual = s.day + p.trueDays - p.workDays;
          tried++;
          if (Math.abs(T - actual) < 0.5) exact++;
          break;
        }
      }
    }
    expect(tried).toBeGreaterThan(5);
    expect(exact).toBeLessThan(tried / 2);
  });

  it('etaSeed 由 eta 流抽、立项与否不影响别的流；u_k 是确定的', () => {
    const s = start(5), t = start(5);
    const before = { ...s.rng };
    P.startProject(s, 'launchPad', 1, null);
    expect(s.rng.eta).not.toBe(before.eta);
    expect(s.rng.world).toBe(before.world);
    const p = last(s);
    P.startProject(t, 'launchPad', 1, null);
    expect(last(t).etaSeed).toBe(p.etaSeed);
    expect(JSON.stringify(P.etaWindowAtStage(p, 3))).toBe(JSON.stringify(P.etaWindowAtStage(last(t), 3)));
  });
});

// ============================================================================
// 5【中低】随机流共用
// ============================================================================

describe('修复 5：玩家的选择不让别的系统的随机序列错位', () => {
  it('同一种子下合并与不合并，模型发布日程相同', () => {
    const a = start(4, true), b = start(4, false);
    stepDayInPlace(a); stepDayInPlace(b);
    expect(a.events.nextModelReleaseDay).toBe(b.events.nextModelReleaseDay);
    expect(a.companies.governance.merger.reviewEndDay).not.toBeNull();
  });

  it('先加训一次不改变租约涨价的结果', () => {
    let differ = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const s = start(seed);
      const t = cloneState(s);
      const lease = s.compute.leases[0];
      const d = { id: 'dx', kind: 'leaseExpiry', ref: lease.id } as unknown as Decision;
      s.grok.releaseDueDay = null;
      resolveResearchDecision(s, { id: 'dm', kind: 'modelRelease', ref: null } as unknown as Decision, 'trainMore');
      resolveComputeDecision(s, d, 'raise');
      resolveComputeDecision(t, d, 'raise');
      const ls = s.compute.leases[0], lt = t.compute.leases[0];
      if (ls.decision !== lt.decision || ls.renewUsdPerMonth !== lt.renewUsdPerMonth) differ++;
    }
    expect(differ).toBe(0);
  });

  it('新增的流都在，种子由流名派生', () => {
    const s = createInitialState(9);
    for (const id of ['merger', 'release', 'lease', 'grokBonus', 'eta']) expect(typeof (s.rng as Record<string, number>)[id]).toBe('number');
  });
});

// ============================================================================
// 6【中低】并网后占着的自建电源被永久闲置
// ============================================================================

describe('修复 6：并网接通后多余的自建电源退回储备', () => {
  it('储备 0.5 GW、新建 1 GW 并网机房：接通后供电不超过设计功率，储备回到 0.5 GW', () => {
    const s = start(7);
    s.ground.spareSelfPowerW = 0.5e9;
    applyAction(s, { type: 'startProject', template: 'groundDataCenter', size: 1e9, powerSource: 'grid' });
    const p = last(s);
    p.workDays = p.trueDays;
    stepDays(s, 1);
    const site = s.ground.sites.find((x) => x.projectId === p.id)!;
    expect(site.selfPowerW).toBeCloseTo(0.5e9, 0);
    expect(s.ground.spareSelfPowerW).toBeCloseTo(0, 0);
    site.gridReadyDay = s.day;
    stepDays(s, 1);
    expect(site.gridW + site.selfPowerW).toBeLessThanOrEqual(site.capacityW * (1 + 1e-12));
    expect(s.ground.spareSelfPowerW).toBeCloseTo(0.5e9, 0);
  });

  it('不变量：站点 gridW + selfPowerW ≤ capacityW（违反时 checkInvariants 报错）', async () => {
    const { checkInvariants } = await import('../src/sim/invariants');
    const s = start(7);
    const x = s.ground.sites[0];
    x.selfPowerW = x.capacityW * 0.5;
    expect(() => checkInvariants(s)).toThrow(/超过设计功率/);
  });
});

// ============================================================================
// 7【低】集团内部供货
// ============================================================================

describe('修复 7：关联供货记成本；合并后不回流', () => {
  it('未合并：Tesla 记营收的同时按 Tesla 成本率记 opex，计入关联交易累计', () => {
    const s = start(2);
    const rate = C.teslaCostRate();
    expect(rate).toBeGreaterThan(0);
    expect(rate).toBeLessThan(1);
    const st0 = s.finance.books.year.storage, op0 = s.finance.books.year.opex, y0 = s.finance.relatedParty.yearUsd, rev0 = s.finance.revenue.today.tesla;
    E.creditRelatedSupply(s, 'tesla', 1e8, 'storage', rate);
    expect(s.finance.books.year.storage - st0).toBeCloseTo(1e8, 0);
    expect(s.finance.books.year.opex - op0).toBeCloseTo(1e8 * rate, 0);
    expect(s.finance.relatedParty.yearUsd - y0).toBeCloseTo(1e8, 0);
    expect(s.finance.revenue.today.tesla - rev0).toBeCloseTo(1e8, 0);
  });

  it('合并后：关联供货什么都不记（不回流到同一个池子，不多出营收）', () => {
    const s = start(2);
    E.mergePools(s);
    const g0 = s.finance.pools.group, st0 = s.finance.books.year.storage, rev0 = s.finance.revenue.today.tesla, y0 = s.finance.relatedParty.yearUsd;
    E.creditRelatedSupply(s, 'tesla', 1e8, 'storage', C.teslaCostRate());
    expect(s.finance.pools.group).toBe(g0);
    expect(s.finance.books.year.storage).toBe(st0);
    expect(s.finance.revenue.today.tesla).toBe(rev0);
    expect(s.finance.relatedParty.yearUsd).toBe(y0);
  });

  it('合并后 Terafab：集团只付一次全部生产成本，不记买断收入', () => {
    const run = (terafab: boolean): { chips: number; other: number; out: number } => {
      const s = start(2);
      E.mergePools(s);
      s.chips.terafab.built = terafab;
      s.chips.terafab.onlineDay = terafab ? 0 : null;
      const c0 = s.finance.books.today.chips, o0 = s.finance.books.today.otherRevenue;
      stepChips(s);
      const out = (terafabOutputWPerYear(s.chips) / B.DAYS_PER_YEAR) * s.chips.terafab.unitCostUsdPerW;
      return { chips: s.finance.books.today.chips - c0, other: s.finance.books.today.otherRevenue - o0, out };
    };
    const a = run(true), b = run(false);
    expect(a.out).toBeGreaterThan(0);
    expect(a.chips - b.chips).toBeCloseTo(a.out, 0);
    expect(a.other - b.other).toBe(0);
  });
});

// ============================================================================
// 8【低】魔法数
// ============================================================================

describe('修复 8：增发折价上限挪进 balance.ts', () => {
  it('EQUITY_DISCOUNT_MAX = 0.9，economy.ts 里不再写 Math.min(0.9', () => {
    expect(B.EQUITY_DISCOUNT_MAX).toBe(0.9);
    const src = readFileSync(new URL('../src/sim/economy.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/Math\.min\(0\.9/);
    const s = start(1);
    s.projects.credibility = 0;
    expect(E.equityDiscount(s)).toBeLessThanOrEqual(B.EQUITY_DISCOUNT_MAX);
  });
});

// ============================================================================
// 存档：第 1 版 → 第 2 版的迁移补上新字段
// ============================================================================

describe('存档迁移 1 → 2', () => {
  it('补随机流、项目的 paidUsd / paidTeslaUsd / etaSeed / slipClass、承诺的 slack / materiality、地面的在路上储备', () => {
    const s = start(11);
    applyAction(s, { type: 'commitProject', projectId: s.projects.list[1].id, dueDay: Math.round(P.projectEtaInterval(s, s.projects.list[1]).mid) });
    stepDays(s, 3);
    const old = JSON.parse(JSON.stringify(s)) as Record<string, any>;
    old.schema = 1;
    for (const id of ['merger', 'release', 'lease', 'grokBonus', 'eta']) delete old.rng[id];
    for (const p of old.projects.list) {
      delete p.paidUsd; delete p.paidTeslaUsd; delete p.etaSeed; delete p.slipClass;
      if (p.commitment) { delete p.commitment.slack; delete p.commitment.materiality; }
    }
    delete old.ground.sparePendingSelfPowerW;
    const r = deserializeState(JSON.stringify({ format: SAVE_FORMAT, schema: 1, state: old }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.migratedFrom).toBe(1);
    const m = r.state;
    expect(m.schema).toBe(SCHEMA_VERSION); // 逐版升到当前版本（1 → 2 → …）
    for (const id of ['merger', 'release', 'lease', 'grokBonus', 'eta']) expect(Number.isInteger((m.rng as Record<string, number>)[id])).toBe(true);
    for (let i = 0; i < m.projects.list.length; i++) {
      const a = m.projects.list[i], b = s.projects.list[i];
      expect(a.slipClass).toBe(b.slipClass);
      expect(a.paidUsd).toBeCloseTo(b.paidUsd, 0);
      expect(Number.isInteger(a.etaSeed)).toBe(true);
    }
    expect(m.projects.list[1].commitment!.materiality).toBe(1);
    expect(m.ground.sparePendingSelfPowerW).toBe(0);
    stepDays(m, 5); // 迁移后的状态能继续跑
  });
});
