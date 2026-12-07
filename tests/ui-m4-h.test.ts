// M4 二波 H（界面包）：新页签与面板背后的读数与格式化——状态栏流速、轨道壳层与规格档、Terafab 模块、发射页的地月货运、
// Optimus 页、月面页、项目模板的单位与阻碍原因、算力分配的回传封顶预览。界面逻辑在 Node 里测：只读选择器与 units.ts 的格式化。

import { describe, expect, it } from 'vitest';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import {
  previewComputeAlloc, previewJobsToGrok, previewLaunchPlan, previewStartProject, selectAllViews, selectBuildTab, selectCompanyTab,
  selectLaunchTab, selectLunarTab, selectOptimusTab, selectOrbit, selectProjectTemplates, selectStatusBar,
} from '../src/sim/selectors';
import { SAT_SIZE_CLASSES, SHELL_IDS } from '../src/sim/orbital';
import { PROJECT_TEMPLATES } from '../src/data/balance';
import { formatPace, formatProgressPair, formatProjectSize } from '../src/ui/game/units';
import { GAME_TABS } from '../src/ui/game/GameShell';

const SEED = 20270101;
function fresh(phase = 1): GameState {
  const s = createInitialState(SEED, { worldLine: 'reference' });
  s.phase.current = phase;
  return s;
}

describe('状态栏流速', () => {
  it('流速读数 = 阶段流速 × 倍速，文字按个月 / 天 / 年写', () => {
    const s = fresh(1);
    expect(selectStatusBar(s).baseDaysPerMinute).toBeCloseTo(364 / 12, 9);
    expect(formatPace(364 / 12)).toBe('约 1 个月/分钟');
    expect(formatPace(10)).toContain('天/分钟');
    expect(formatPace(400)).toContain('年/分钟');
    expect(formatPace(0)).toBe('暂停');
    s.phase.current = 3;
    expect(selectStatusBar(s).baseDaysPerMinute).toBeGreaterThan(0);
  });
});

describe('页签表', () => {
  it('Optimus 与月面页签在表里，值互不重复', () => {
    const vals = GAME_TABS.map((t) => t.value);
    expect(vals).toContain('optimus');
    expect(vals).toContain('moon');
    expect(new Set(vals).size).toBe(vals.length);
  });
});

describe('建造页：轨道、芯片、回传', () => {
  it('壳层与规格档按常量表迭代，利用率有档位', () => {
    const s = fresh(2);
    const o = selectOrbit(s);
    expect(o.open).toBe(true);
    expect(o.shells.map((x) => x.id)).toEqual([...SHELL_IDS]);
    expect(o.sizeClasses.map((x) => x.id)).toEqual([...SAT_SIZE_CLASSES]);
    expect(o.shells.filter((x) => x.selected)).toHaveLength(1);
    expect(o.sizeClasses.filter((x) => x.selected)).toHaveLength(1);
    // 档位：塞满壳层以后变成 cap
    s.orbital.shells.sso.sats = 1e9;
    expect(selectOrbit(s).shells.find((x) => x.id === 'sso')!.tier).toBe('cap');
    s.orbital.shells.sso.sats = 0;
    expect(selectOrbit(s).shells.find((x) => x.id === 'sso')!.tier).toBe('low');
  });
  it('阶段一轨道面板不开放；换壳层的行动被拒绝并给原因', () => {
    const s = fresh(1);
    expect(selectOrbit(s).open).toBe(false);
    const r = applyAction(s, { type: 'setSatelliteShell', shell: 'dawnDusk' });
    expect(r.ok).toBe(false);
  });
  it('阶段二能换壳层与规格档，读数跟着变；离轨未知批次被拒绝', () => {
    const s = fresh(2);
    expect(applyAction(s, { type: 'setSatelliteShell', shell: 'dawnDusk' }).ok).toBe(true);
    expect(applyAction(s, { type: 'setSatelliteSizeClass', sizeClass: 'heavy' }).ok).toBe(true);
    const v = selectBuildTab(s);
    expect(v.design.shell).toBe('dawnDusk');
    expect(v.design.sizeClass).toBe('heavy');
    expect(v.design.specificPowerWPerKg).toBeGreaterThan(0);
    expect(applyAction(s, { type: 'deorbitCohort', cohortId: 'nope' }).ok).toBe(false);
  });
  it('Terafab 模块、空间级份额与月面物料仓的读数形状', () => {
    const s = advanceTo(2, 400);
    const v = selectBuildTab(s);
    expect(Array.isArray(v.chips.modules)).toBe(true);
    expect(v.chips.spaceGradeShare).toBeGreaterThanOrEqual(0);
    expect(v.orbit.moonAssembly.depotKg.total).toBe(0);
    expect(v.orbit.moonAssembly.moon.satellites).toBe(0);
  });
  it('算力分配预览：阶段一不封顶；阶段二回传封顶时先砍服务', () => {
    const s = fresh(1);
    const a = { lease: 0.2, serve: 0.5, train: 0.3 };
    expect(previewComputeAlloc(s, a).backhaulLimited).toBe(false);
    expect(selectBuildTab(s).compute.sellableW).toBeNull();
    const t = fresh(2);
    t.ground.metrics.effectiveW = 1e9;
    t.orbital.metrics.effectiveW = 1e9; t.orbital.metrics.flops = 1e20; t.orbital.metrics.sellableFlops = 0;
    t.compute.leases = [];   // G7：预览按合同租约算 rest（原来读 metrics.leasedW）；这里让租约列表和下一行的 leasedW = 0 一致
    t.compute.metrics.totalW = 2e9; t.compute.metrics.leasedW = 0; t.compute.metrics.serveW = 1e9; t.compute.serve.capacityPerYear = 1e10;
    t.compute.rent.spotCapW = 1e12;
    const p = previewComputeAlloc(t, { lease: 0.1, serve: 0.8, train: 0.1 });
    expect(p.backhaulLimited).toBe(true);
    expect(p.backhaulCutW).toBeCloseTo(1e9 * 0 + (0.9 * 2e9 - 1e9), 3);
    expect(p.serveW).toBeLessThan(0.8 * 2e9);
    expect(p.spotW + p.serveW + p.trainW).toBeCloseTo(2e9, 3);
  });
});

describe('发射页：地月货运', () => {
  it('阶段三以前地月份额不开放；阶段三起可以分，三项之和 100%', () => {
    const s = fresh(2);
    expect(selectLaunchTab(s).lunar.open).toBe(false);
    expect(applyAction(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 6, manifest: { orbitalCompute: 0.5, starlink: 0.3, lunarCargo: 0.2 } }).ok).toBe(false);
    s.phase.current = 3;
    expect(applyAction(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 6, manifest: { orbitalCompute: 0.5, starlink: 0.3, lunarCargo: 0.2 } }).ok).toBe(true);
    const v = selectLaunchTab(s);
    expect(v.manifest.lunarCargo).toBeCloseTo(0.2, 12);
    expect(v.lunar.open).toBe(true);
    const pv = previewLaunchPlan(s, 6, 0.5, 0.2);
    expect(pv.lunarKgPerYear).toBeCloseTo(pv.lunarCapacityKgPerYear / v.lunar.cislunarMultiplier, 6);
    expect(pv.computeKgPerYear + pv.starlinkKgPerYear + pv.lunarCapacityKgPerYear).toBeCloseTo(6 * s.launch.starship.payloadKg, 3);
  });
  it('发射台读有效年上限 padCapAt', () => {
    const s = fresh(2);
    const v = selectLaunchTab(s);
    for (const p of v.padList) expect(p.annualCap).toBeGreaterThanOrEqual(p.faaCap);
  });
});

describe('Optimus 页', () => {
  it('阶段一：只有开局的一条线，岗位交给 Grok 被阶段挡住', () => {
    const s = fresh(1);
    const v = selectOptimusTab(s);
    expect(v.phase2Open).toBe(false);
    expect(v.lines).toHaveLength(1);
    expect(v.jobs.blockedReason).toContain('阶段二');
    expect(v.chipNeedWPerYear).toBe(0);
    expect(v.recall.active).toBe(false);
    expect(applyAction(s, { type: 'setJobsToGrok', share: 0.3 }).ok).toBe(false);
  });
  it('阶段二：芯片需求与单位成本只算超出开局产量的部分；部署份额之和为 1，月面要基地', () => {
    const s = fresh(2);
    s.optimus.perYear = s.optimus.perYear + 1e5;
    const v = selectOptimusTab(s);
    expect(v.phase2Open).toBe(true);
    expect(v.chipNeedWPerYear).toBeCloseTo(1e5 * v.chipWPerUnit, 3);
    expect(v.extraCostPerYear).toBeCloseTo(1e5 * v.unitCostUsd, 3);
    const r = applyAction(s, { type: 'setOptimusDeployment', factory: 0.5, external: 0.2, lunar: 0.3, idle: 0 });
    expect(r.ok).toBe(false);
    expect(applyAction(s, { type: 'setOptimusDeployment', factory: 0.6, external: 0.4, lunar: 0, idle: 0 }).ok).toBe(true);
    expect(selectOptimusTab(s).deployment.external).toBeCloseTo(0.4, 12);
  });
  it('岗位交给 Grok 的预览：占格线性、调低总允许', () => {
    const s = fresh(2);
    const pv = previewJobsToGrok(s, 0.5);
    expect(pv.slotsAfter).toBeCloseTo(0.5 * selectOptimusTab(s).jobs.slotsFull, 12);
    expect(pv.saving).toBeCloseTo(0.5 * selectOptimusTab(s).jobs.savingMax, 12);
    expect(previewJobsToGrok(s, 0).blocked).toBeNull();
  });
  it('公司页的 Optimus 产能上限读 optimusCapacityPerYear，单位是台/年', () => {
    const s = fresh(2);
    const u = selectCompanyTab(s).units.find((x) => x.id === 'optimus')!;
    expect(u.target!.unit).toBe('台/年');
    expect(u.target!.capacity).toBeGreaterThan(0);
  });
});

describe('月面页', () => {
  it('阶段三之前显示锁定原因，之后给出读数；还没有 SPS 时它的发电为 0', () => {
    const s = fresh(2);
    const a = selectLunarTab(s);
    expect(a.open).toBe(false);
    expect(a.lockedReason).toContain('阶段三');
    s.phase.current = 3;
    const b = selectLunarTab(s);
    expect(b.open).toBe(true);
    expect(b.base.built).toBe(false);
    expect(b.availability).toBe(0);
    expect(b.spsPowerW).toBe(0);   // M4-H2：SPS 发电已接入（原为 null）
    expect(b.moonMassShareTarget).toBeGreaterThan(0);
    expect(b.spacePowerTargetW).toBeGreaterThan(b.spacePowerW);
  });
  it('阶段三门槛的“比例”单位按百分比写', () => {
    expect(formatProgressPair(0.25, 0.5, '比例')).toBe('25% / 50%');
  });
});

describe('项目页：单位与阻碍原因', () => {
  it('每个按规模计费的模板都有规模单位，默认规模的预算不低于最低花费', () => {
    const s = fresh(3);
    for (const t of selectProjectTemplates(s)) {
      const tb = PROJECT_TEMPLATES[t.id];
      if (tb.costUsd !== null) { expect(t.sizeUnit, t.id).toBeNull(); continue; }
      if (t.id === 'terafab') continue;
      expect(t.sizeUnit, t.id).not.toBeNull();
      expect(t.sizeMin).toBeLessThanOrEqual(t.sizeDefault);
      expect(t.sizeDefault).toBeLessThanOrEqual(t.sizeMax);
      expect(previewStartProject(s, t.id, t.sizeDefault, t.needsPowerSource ? 'self' : null).costUsd, t.id).toBeGreaterThanOrEqual(1e7);
      expect(formatProjectSize(t.sizeUnit, t.sizeDefault)).not.toBe('—');
    }
  });
  it('阶段不够、科技没研究、一期没完工各给原因', () => {
    const s = fresh(1);
    const by = (id: string) => selectProjectTemplates(s).find((x) => x.id === id)!;
    expect(by('lunarBase').blocked).toContain('阶段三');
    expect(by('lunarBase').minPhase).toBe(3);
    expect(by('optimusLine').blocked).toContain('阶段二');
    s.phase.current = 2;
    expect(by('terafabModule').blocked).toContain('Terafab 一期');
    s.phase.current = 3;
    const lockedByTech = selectProjectTemplates(s).filter((x) => x.techLock !== null);
    for (const x of lockedByTech) expect(x.blocked).toBe(`要先研究「${x.techLock}」`);
    expect(previewStartProject(s, 'optimusLine', 2e6, null).blocked).not.toBeNull();
  });
});

describe('读档检查与视图', () => {
  it('跑一阵之后全部单参数视图仍能算出来', () => {
    const s = advanceTo(2, 300);
    expect(() => selectAllViews(s)).not.toThrow();
  });
});

function advanceTo(phase: number, days: number): GameState {
  const s = createInitialState(SEED, { worldLine: 'reference' });
  advance(s, days, { policy: (st) => (st.events.pending ? [{ type: 'answerDecision', decisionId: st.events.pending.id, optionId: st.events.pending.defaultOptionId }] : []) });
  if (s.phase.current < phase) s.phase.current = phase;
  return s;
}
