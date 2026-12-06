import { describe, expect, it } from 'vitest';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { applyAction, type Action } from '../src/sim/actions';
import type { Policy } from '../src/sim/policy';
import {
  previewChipOrder, previewCommitment, previewComputeAlloc, previewDebt, previewEquity, previewLaunchPlan, previewRelatedParty,
  previewSatDesign, previewStartProject, selectAllViews, selectBuildTab, selectCompanyTab, selectLaunchTab, selectProjectTemplates,
  selectProjects, selectScene,
} from '../src/sim/selectors';
import { cashOf, entityDebtRate } from '../src/sim/economy';
import { rebalanceShares } from '../src/ui/game/shares';

const SEED = 20270101;

/** 只回答待决决策（默认选项）。本文件自带，不依赖 policy.ts 的演进。 */
const answerDefaults: Policy = (s) => (s.events.pending ? [{ type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId }] : []);

function run(days: number, seed = SEED): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  advance(s, days, { policy: answerDefaults });
  return s;
}

function ok(s: GameState, a: Action): void {
  const r = applyAction(s, a);
  expect(r).toEqual({ ok: true });
}

const HIDDEN_KEYS = ['slip', 'trueDays', 'etaSeed', 'gridReadyDay', 'reviewEndDay', 'releaseBonusOOM'];

/** 递归收集一个 JSON 值里出现过的全部键名。 */
function keysOf(x: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(x)) for (const v of x) keysOf(v, out);
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { out.add(k); keysOf(v, out); }
  return out;
}

function allPreviews(s: GameState): unknown[] {
  const p = s.projects.list.find((x) => x.status === 'active');
  const d = s.orbital.design;
  return [
    previewEquity(s, 'spacex', 1e9), previewEquity(s, 'neuralink', 1e8), previewDebt(s, 'spacex', 1e9), previewDebt(s, 'tesla', 1e9),
    previewRelatedParty(s, 'tesla', 'spacex', 1e9),
    ...selectProjectTemplates(s).map((t) => previewStartProject(s, t.id, t.sizeDefault, t.needsPowerSource ? 'self' : null)),
    p ? previewCommitment(s, p.id, s.day + 200) : null,
    previewLaunchPlan(s, 20, 0.5), previewSatDesign(s, { panelShare: d.panelShare, radiatorShare: d.radiatorShare, computeShare: d.computeShare }),
    previewChipOrder(s, 2e9), previewComputeAlloc(s, { lease: 0.2, serve: 0.4, train: 0.4 }),
  ];
}

describe('选择器：隐藏量不外泄', () => {
  it('全部视图与预览序列化后没有隐藏键，也没有世界线参数对象', () => {
    const s = run(400);
    // 合并审查中（审查期结束日是隐藏的）：也不能漏出来
    s.companies.governance.merger.status = 'review';
    s.companies.governance.merger.reviewEndDay = s.day + 123;
    const views = [...selectAllViews(s), ...allPreviews(s)];
    const keys = keysOf(JSON.parse(JSON.stringify(views)));
    for (const k of HIDDEN_KEYS) expect(keys.has(k), `视图里出现了隐藏键 ${k}`).toBe(false);
    const text = JSON.stringify(views);
    for (const k of HIDDEN_KEYS) expect(text).not.toContain(k);
    // 世界线参数：任何一个参数名都不应作为键出现（参数对象整个没进视图）
    const paramKeys = Object.keys(s.world.params);
    expect(paramKeys.length).toBeGreaterThan(3);
    const leaked = paramKeys.filter((k) => keys.has(k));
    expect(leaked, `世界线参数名出现在视图里：${leaked.join(', ')}`).toEqual([]);
    // 审查期结束日不出现在合并说明里
    const c = selectCompanyTab(s);
    expect(c.mergerReview).toBe(true);
    expect(c.mergerNote).not.toMatch(/\d{4} 年/);
    expect(c.entities.find((e) => e.entity === 'spacex')!.equityBlocked).toMatch(/审查期/);
  });

  it('项目视图只有公开量：超期天数按计划工期算', () => {
    const s = run(10);
    const p = s.projects.list.find((x) => x.status === 'active' && x.template === 'orbitalRefueling')!;
    p.startDay = s.day - p.plannedDays - 40;
    const v = selectProjects(s).find((x) => x.id === p.id)!;
    expect(v.overdueDays).toBe(40);
    expect(v.plannedEndDay).toBe(s.day - 40);
    expect(v.fundingOptions.map((o) => o.level)).toEqual([0, 1, 2, 3]);
  });
});

describe('选择器：预览与模拟层实际的结果一致', () => {
  it('增发：到账金额与预览相同', () => {
    const s = run(5);
    const room = selectCompanyTab(s).entities.find((e) => e.entity === 'spacex')!.equityRoomUsd;
    const usd = Math.floor(room / 2);
    const pv = previewEquity(s, 'spacex', usd);
    expect(pv.blocked).toBeNull();
    const before = cashOf(s, 'spacex');
    ok(s, { type: 'raiseEquity', entity: 'spacex', usd });
    expect(cashOf(s, 'spacex') - before).toBeCloseTo(pv.netUsd, 0);
    expect(previewEquity(s, 'spacex', room).blocked).not.toBeNull();
  });

  it('发债：借完之后的利率与预览相同', () => {
    const s = run(120);
    const pv = previewDebt(s, 'spacex', 2e10);
    expect(pv.blocked).toBeNull();
    ok(s, { type: 'issueDebt', entity: 'spacex', usd: 2e10 });
    expect(entityDebtRate(s, 'spacex')).toBeCloseTo(pv.rateAfter, 12);
  });

  it('关联交易：超额度的罚款按预览', () => {
    const s = run(5);
    const usd = 6e9;
    const pv = previewRelatedParty(s, 'tesla', 'spacex', usd);
    expect(pv.excessUsd).toBeCloseTo(s.finance.relatedParty.yearUsd + usd - pv.limitUsd, 0);
    expect(pv.fineUsd).toBeCloseTo(pv.excessUsd * selectCompanyTab(s).relatedParty.fineShare, 0);
    expect(pv.firstCrossing).toBe(true);
    expect(previewRelatedParty(s, 'tesla', 'tesla', 1e9).blocked).not.toBeNull();
  });

  it('立项：预算与计划工期与真正立出来的项目相同', () => {
    const s = run(5);
    for (const [t, size, ps] of [['groundDataCenter', 2e9, 'grid'], ['selfPower', 5e8, null], ['launchPad', 1, null], ['satelliteLine', 400, null]] as const) {
      const pv = previewStartProject(s, t, size, ps);
      expect(pv.blocked).toBeNull();
      ok(s, { type: 'startProject', template: t, size, powerSource: ps });
      const p = s.projects.list[s.projects.list.length - 1];
      expect(p.costUsd).toBeCloseTo(pv.costUsd, 3);
      expect(p.plannedDays).toBe(pv.plannedDays);
      expect(pv.etaHiDay).toBeGreaterThan(pv.etaLoDay);
    }
    // 一次性项目已经在建：预览给出原因
    expect(previewStartProject(s, 'starshipReflight', 1, null).blocked).toBe('已经在建');
  });

  it('承诺：激进程度与模拟层记下的相同', () => {
    const s = run(5);
    const p = s.projects.list.find((x) => x.status === 'active' && x.template === 'starshipReflight')!;
    const due = s.day + 150;
    const pv = previewCommitment(s, p.id, due)!;
    expect(pv.blocked).toBeNull();
    ok(s, { type: 'commitProject', projectId: p.id, dueDay: due });
    expect(p.commitment!.aggressiveness).toBeCloseTo(pv.aggressiveness, 12);
    expect(previewCommitment(s, p.id, due + 10)!.blocked).not.toBeNull();
    expect(previewCommitment(s, p.id, s.day + 1)!.minDueDay).toBeGreaterThan(s.day);
    expect(selectProjects(s).find((x) => x.id === p.id)!.canCommit).toBe(false);
  });

  it('卫星配比：预览的单星规格与提交后的视图相同', () => {
    const s = run(5);
    const sh = { panelShare: 0.5, radiatorShare: 0.3, computeShare: 0.2 };
    const pv = previewSatDesign(s, sh);
    ok(s, { type: 'setSatelliteDesign', ...sh });
    expect(selectBuildTab(s).design).toEqual(pv);
    expect(pv.effectiveW).toBe(Math.min(pv.powerW, pv.heatW, pv.chipW));
  });

  it('发射计划：当前计划下的入轨成本与模拟层每天算出的相同', () => {
    const s = run(30);
    const st = s.launch.starship;
    ok(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 9, manifest: { orbitalCompute: 0.4, starlink: 0.6 } });
    advance(s, 1, { policy: answerDefaults });
    const pv = previewLaunchPlan(s, st.targetFlightsPerYear, 0.4);
    expect(pv.costPerKg).toBeCloseTo(s.launch.costPerKg, 6);
    const v = selectLaunchTab(s);
    expect(v.flightRate).toBe(Math.min(9, v.flightsPerYearCap));
    expect(v.starlink.satsPerFlight).toBeGreaterThan(0);
    expect(v.starlink.subsCapPerFlight).toBeGreaterThan(0);
  });

  it('算力三分：按当前份额的预览与模拟层的分法相同', () => {
    const s = run(30);
    const pv = previewComputeAlloc(s, s.compute.alloc);
    const m = s.compute.metrics;
    expect(pv.spotW).toBeCloseTo(m.spotW, 3);
    expect(pv.serveW).toBeCloseTo(m.serveW, 3);
    expect(pv.trainW).toBeCloseTo(m.trainW, 3);
  });

  it('芯片订单：超配额部分加价', () => {
    const s = run(5);
    const q = s.chips.quotaWPerYear;
    const a = previewChipOrder(s, q), b = previewChipOrder(s, q * 1.2);
    expect(a.overQuotaWPerYear).toBe(0);
    expect(b.overQuotaWPerYear).toBeCloseTo(q * 0.2, 0);
    expect(b.costPerYear).toBeGreaterThan(a.costPerYear * 1.2);
    expect(previewChipOrder(s, q * 100).deliverableWPerYear).toBeCloseTo(selectBuildTab(s).chips.purchaseCapWPerYear, 0);
  });
});

describe('选择器：控件旁的提示', () => {
  it('在轨芯片份额为 0、运力份额为 0 时给出提示', () => {
    const s = run(5);
    s.orbital.lineCapacityPerYear = 200;
    s.orbital.manifest.push({ count: 3, spec: { ...s.orbital.manifest[0]?.spec, massKg: 1000, panelKg: 0, radiatorKg: 0, computeKg: 0, busKg: 0, powerW: 1, heatW: 1, chipW: 1, flopsPerJ: 1 } });
    s.launch.manifest = { orbitalCompute: 0, starlink: 1 };
    s.chips.split = { ground: 1, orbital: 0 };
    const b = selectBuildTab(s), l = selectLaunchTab(s);
    expect(b.chips.orbitalStarved).toBe(true);
    expect(b.launchShareZero).toBe(true);
    expect(l.idleSatellitesWarning).toBe(true);
    expect(l.waitingCount).toBe(3);
  });

  it('场景视图带地面机房与飞行计数', () => {
    const s = run(5);
    const sc = selectScene(s);
    expect(sc.groundSites.length).toBe(s.ground.sites.length);
    expect(sc.flightsGame).toBe(s.launch.starship.flightsGame);
  });
});

describe('份额联动（界面的本地预览）', () => {
  it('拖一项时其余按比例让出，和为 1，且不低于下限', () => {
    const r = rebalanceShares([0.5, 0.3, 0.2], 0, 0.8, 0.05);
    expect(r.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(r[0]).toBeCloseTo(0.8, 12);
    expect(r[1] / r[2]).toBeCloseTo(1.5, 9);
    const t = rebalanceShares([0.5, 0.45, 0.05], 0, 0.99, 0.05);
    expect(t[0]).toBeCloseTo(0.9, 12);
    expect(Math.min(...t)).toBeGreaterThanOrEqual(0.05 - 1e-12);
    expect(t.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    const z = rebalanceShares([1, 0, 0], 0, 0.4);
    expect(z[1]).toBeCloseTo(0.3, 12);
    expect(z[2]).toBeCloseTo(0.3, 12);
  });
});
