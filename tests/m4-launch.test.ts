// M4-E 发射扩张：年上限读 padAnnualCap、Starship V3（200 吨）、环评扩容、一天多次的双解锁、地月货运。
// 别的包的接口（节点解锁标志、阶段）在这里直接给状态赋值模拟。

import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_YEAR, LAUNCH_SITE_EXPANSION_MUL, LUNAR_CARGO_FLIGHTS_PER_DELIVERY, PAD_ANNUAL_CAP_MULTIDAILY, PAD_TURNAROUND_DAYS_REUSE,
  POLICY_MAX_CONCURRENT_PADS_LATE, PROJECT_TEMPLATES,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { applyAction } from '../src/sim/actions';
import { checkInvariants } from '../src/sim/invariants';
import { padCapAt, padFaaCap, starshipFlightsPerYearCap, stepLaunch } from '../src/sim/launch';
import { createInitialState, type GameState } from '../src/sim/state';
import { stepDayInPlace } from '../src/sim/tick';
import { deserializeState, serializeState } from '../src/save/codec';

const newState = (seed = 7): GameState => createInitialState(seed, { worldLine: 'reference' });

/** 让发射台不再被复飞前的长周转卡住：解锁复飞，周转 21 天。 */
function unlockReflight(s: GameState): void { s.launch.starship.reflightUnlocked = true; }

/** 把某个模板的项目标成今天完工（发件箱），让 launch 兑现效果。 */
function completeNow(s: GameState, template: 'starshipV3' | 'launchSiteExpansion'): void {
  const base = s.projects.list[0];
  const id = `t${s.projects.list.length}`;
  s.projects.list.push({ ...base, id, template, status: 'done', doneDay: s.day });
  s.projects.completedToday.push(id);
  stepLaunch(s);
  s.projects.completedToday.length = 0;
}

describe('M4-E 发射台年上限', () => {
  it('初值等于 FAA 上限，能力读 padAnnualCap', () => {
    const s = newState();
    unlockReflight(s);
    const st = s.launch.starship;
    expect(st.padAnnualCap).toEqual(Array.from({ length: st.pads }, (_, i) => padFaaCap(i)));
    const before = starshipFlightsPerYearCap(s);
    st.padAnnualCap[0] = 5;
    expect(starshipFlightsPerYearCap(s)).toBeCloseTo(Math.min(DAYS_PER_YEAR / PAD_TURNAROUND_DAYS_REUSE, 5) + (before - Math.min(DAYS_PER_YEAR / PAD_TURNAROUND_DAYS_REUSE, padFaaCap(0))), 9);
  });

  it('starshipV3：阶段 < 2 不能立项；完工后运力 = START 的 200 吨，两类单次运力同步', () => {
    const s = newState();
    expect(applyAction(s, { type: 'startProject', template: 'starshipV3', size: 1, powerSource: null }).ok).toBe(false);
    s.phase.current = 2;
    expect(applyAction(s, { type: 'startProject', template: 'starshipV3', size: 1, powerSource: null }).ok).toBe(true);
    expect(PROJECT_TEMPLATES.starshipV3.repeatable).toBe(false);
    expect(applyAction(s, { type: 'startProject', template: 'starshipV3', size: 1, powerSource: null }).ok).toBe(false);
    completeNow(s, 'starshipV3');
    expect(s.launch.starship.payloadKg).toBe(START.spacex.starshipPayloadTarget.value);
    expect(s.launch.payloadClassKg).toEqual({ orbitalCompute: 200e3, lunarCargo: 200e3 });
  });

  it('环评扩容：阶段 < 2 不能立项；完工把年上限最低的台乘 1.5，可重复，并列取序号小的', () => {
    const s = newState();
    expect(applyAction(s, { type: 'startProject', template: 'launchSiteExpansion', size: 1, powerSource: null }).ok).toBe(false);
    s.phase.current = 2;
    s.tech.done.push('deepFoundation');   // M4-G：环评扩容要先研究「深基坑与场地平整」（unlocksProject，拦截与放行见 m4-tech.test.ts）
    expect(applyAction(s, { type: 'startProject', template: 'launchSiteExpansion', size: 1, powerSource: null }).ok).toBe(true);
    expect(applyAction(s, { type: 'startProject', template: 'launchSiteExpansion', size: 1, powerSource: null }).ok).toBe(true);
    const st = s.launch.starship; st.pads = 2; st.padAnnualCap = [25, 44];
    expect(st.padAnnualCap).toEqual([25, 44]);
    completeNow(s, 'launchSiteExpansion');
    expect(st.padAnnualCap[0]).toBeCloseTo(25 * LAUNCH_SITE_EXPANSION_MUL, 9);
    expect(st.padAnnualCap[1]).toBe(44);
    completeNow(s, 'launchSiteExpansion');   // 37.5 仍低于 44，台 0 再乘一次
    expect(st.padAnnualCap[0]).toBeCloseTo(56.25, 9);
    completeNow(s, 'launchSiteExpansion');   // 现在最低的是 44 的台 1
    expect(st.padAnnualCap[1]).toBeCloseTo(66, 9);
  });

  it('双解锁：只有扩容过的台、且节点标志在，才升到 200；缺一不可', () => {
    const s = newState();
    s.phase.current = 2;
    const st = s.launch.starship; st.pads = 2; st.padAnnualCap = [25, 44];
    // 只有标志、没扩容
    s.tech.flags.padCapMultiDaily = true;
    expect(padCapAt(s, 0)).toBe(25);
    expect(padCapAt(s, 1)).toBe(44);
    // 扩容了台 0，标志仍在：台 0 升到 200，台 1 不变
    completeNow(s, 'launchSiteExpansion');
    expect(padCapAt(s, 0)).toBe(PAD_ANNUAL_CAP_MULTIDAILY);
    expect(padCapAt(s, 1)).toBe(44);
    expect(st.padAnnualCap[0]).toBeCloseTo(37.5, 9);   // 存的是扩容后的基数，一天多次档不写回
    // 扩容了但没有标志
    s.tech.flags.padCapMultiDaily = false;
    expect(padCapAt(s, 0)).toBeCloseTo(37.5, 9);
  });

  it('14 个台、200 吨、每台 200 次/年：年运力 ≥ 0.55 Mt（设计第 11 节）', () => {
    const s = newState();
    s.phase.current = 2;
    const st = s.launch.starship;
    unlockReflight(s);
    st.pads = 14;
    st.padAnnualCap = Array.from({ length: 14 }, () => 44 * LAUNCH_SITE_EXPANSION_MUL);   // 每台都做过环评扩容（大于各自的 FAA 上限）
    s.tech.flags.padCapMultiDaily = true;
    // multiDailyLaunch 节点把周转压到 364 / 200 天（节点由二批包接，这里直接给效果倍数）
    s.tech.effects.padTurnaround = (DAYS_PER_YEAR / PAD_ANNUAL_CAP_MULTIDAILY) / PAD_TURNAROUND_DAYS_REUSE;
    completeNow(s, 'starshipV3');
    const flights = starshipFlightsPerYearCap(s);
    expect(flights).toBeCloseTo(14 * PAD_ANNUAL_CAP_MULTIDAILY, 6);
    expect(flights * st.payloadKg).toBeGreaterThanOrEqual(0.55e9);   // kg：0.55 Mt
  });

  it('常数：并发台数上限（给策略包）', () => {
    expect(POLICY_MAX_CONCURRENT_PADS_LATE).toBe(6);
  });
});

describe('M4-E 地月货运', () => {
  /** 阶段三、飞得多、不会失败（经验给得很大），全部运力分给地月货运 share。 */
  function lunarState(share: number): GameState {
    const s = newState(11);
    s.phase.current = 3;
    unlockReflight(s);
    s.launch.starship.reliabilityFlights = 1e9;
    s.launch.starship.targetFlightsPerYear = 40;
    s.finance.pools.spacex = 1e13;
    s.launch.manifest = { orbitalCompute: 0, starlink: 1 - share, lunarCargo: share };
    return s;
  }

  it('送到月面的 kg = 架次 × 单次运力 × 份额 ÷ 架次倍数；lunarCargo 不进 orbitalCompute 的账', () => {
    const s = lunarState(0.5);
    run(s, 120, true);
    const L = s.launch;
    expect(L.cum.deliveredKg.lunarCargo + L.cum.lostKg.lunarCargo).toBeGreaterThan(0);
    const flown = L.starship.flightsGame;
    expect(flown).toBeGreaterThan(5);
    const expected = (flown * L.payloadClassKg.lunarCargo * 0.5) / (LUNAR_CARGO_FLIGHTS_PER_DELIVERY * 1);
    expect(L.cum.deliveredKg.lunarCargo + L.cum.lostKg.lunarCargo).toBeCloseTo(expected, 3);
    expect(L.cum.deliveredKg.orbitalCompute).toBe(0);
    expect(L.cislunarMultiplier).toBe(LUNAR_CARGO_FLIGHTS_PER_DELIVERY);
    checkInvariants(s);
  });

  it('份额 0（默认）时月面货运恒为 0', () => {
    const s = lunarState(0);
    run(s, 60);
    expect(s.launch.cum.deliveredKg.lunarCargo).toBe(0);
    expect(s.launch.cum.lostKg.lunarCargo).toBe(0);
  });

  it('架次倍数跟着科技效果（deepSpaceTug 把它减半）', () => {
    const s = lunarState(1);
    s.tech.effects.cislunarMultiplier = 0.5;
    run(s, 30);
    expect(s.launch.cislunarMultiplier).toBe(LUNAR_CARGO_FLIGHTS_PER_DELIVERY * 0.5);
  });

  it('setLaunchPlan：阶段 < 3 设正数失败并带原因；不传 lunarCargo 保持原值；份额之和要为 1', () => {
    const s = newState();
    const r = applyAction(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 10, manifest: { orbitalCompute: 0.5, starlink: 0.3, lunarCargo: 0.2 } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('阶段三');
    s.phase.current = 3;
    expect(applyAction(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 10, manifest: { orbitalCompute: 0.5, starlink: 0.3, lunarCargo: 0.2 } }).ok).toBe(true);
    expect(s.launch.manifest.lunarCargo).toBe(0.2);
    // 不传：保持 0.2，所以另两项要凑成 0.8
    expect(applyAction(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 10, manifest: { orbitalCompute: 0.4, starlink: 0.4 } }).ok).toBe(true);
    expect(s.launch.manifest).toEqual({ orbitalCompute: 0.4, starlink: 0.4, lunarCargo: 0.2 });
    expect(applyAction(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 10, manifest: { orbitalCompute: 0.5, starlink: 0.5 } }).ok).toBe(false);
    // 形状校验
    expect(applyAction(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 10, manifest: { orbitalCompute: 0, starlink: 1, lunarCargo: 1.5 } }).ok).toBe(false);
    expect(applyAction(s, { type: 'setLaunchPlan', starshipFlightsPerYear: 10, manifest: { orbitalCompute: 0, starlink: 1, lunarCargo: 0 } }).ok).toBe(true);
  });

  it('存档往返保留 manifest.lunarCargo', () => {
    const s = lunarState(0.25);
    const r = deserializeState(serializeState(s));
    expect(r.ok).toBe(true);
    const back = (r as { state: GameState }).state;
    expect(back.launch.manifest).toEqual({ orbitalCompute: 0, starlink: 0.75, lunarCargo: 0.25 });
  });
});

/** 逐天推进整个世界（不挂策略；开局的待决决策直接丢掉，只为让时间走）。 */
function run(s: GameState, days: number, invariants = false): void {
  for (let i = 0; i < days; i++) {
    s.events.pending = null;
    stepDayInPlace(s, invariants ? { checkInvariants: true } : undefined);
  }
}
