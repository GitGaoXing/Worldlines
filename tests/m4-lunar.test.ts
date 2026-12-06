// M4 实现包 D：月面工业（src/sim/lunar.ts；companies.ts 的月面掘进；projects.ts 的月面模板）。
// 阶段一、二不动；月面模板阶段三才能立项；月夜只看游戏日、极地份额为 1 时没有月夜效果；自复制的倍增不快于 364 天（实测）；
// 遥操作 → ROB 公开后自主度跳到 1，只看 announced；掘进；质量投射器的吞吐、配比分配、损失；完工效果；
// 质量窗口定长、两个和与逐格相加相等、月球质量链守恒（整条 tick 跑阶段三）；存档往返；不变量能抓住的错。

import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_YEAR, LUNAR_BASE_SEED_POWER_W, LUNAR_DOSE_LOSS, LUNAR_DOUBLING_DAYS, LUNAR_DRIVER_LOSS_SHARE,
  LUNAR_LATENCY_PENALTY_PER_SECOND, LUNAR_NIGHT_FLOOR, LUNAR_NIGHT_NO_SHELTER_FACTOR, LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS,
  LUNAR_PLANT_W_PER_KG_PER_YEAR, LUNAR_POLAR_POWER_CAP_W, LUNAR_SHELTER_SHIELD_MAX, LUNAR_STORAGE_COST_FACTOR,
  LUNAR_TELEOP_PRODUCTIVITY, LUNAR_TUNNEL_CROSS_SECTION_M2, LUNAR_TUNNEL_FACTOR, LUNAR_TUNNEL_M3_PER_TBM,
  LUNAR_VITAMIN_KG_PER_KG_YEAR, LUNAR_WINDOW_DAYS, PROJECT_TEMPLATES, SAT_BUS_MASS_SHARE, type ProjectTemplateId,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { applyAction } from '../src/sim/actions';
import { stepCompanies } from '../src/sim/companies';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import {
  checkLunarInvariants, inLunarNight, initLunar, LUNAR_PLANT_DAILY_GROWTH_MAX, LUNAR_TELEOP_AUTONOMY, lunarAutonomy, lunarAvailability,
  lunarDayPhase, lunarDoseFactor, lunarDriverThroughputKgPerYear, lunarNightFactor, lunarNightNeedWh, lunarPlantsKgPerYear,
  lunarShelterNeedM3, moonMassShare, playerSpacePowerW, stepLunar,
} from '../src/sim/lunar';
import { LUNAR_ROUND_TRIP_S, LUNAR_SYNODIC_PERIOD_DAYS } from '../src/sim/physics';
import { projectEntity, stepProjects, templateCostUsd, type Project } from '../src/sim/projects';
import { cloneState, createInitialState, type GameState, type InitContext } from '../src/sim/state';
import { stepDayInPlace } from '../src/sim/tick';
import { deserializeState, serializeState } from '../src/save/codec';

const LUNAR_TEMPLATES: readonly ProjectTemplateId[] = [
  'lunarBase', 'lunarShelterTunnel', 'regolithSolarPlant', 'regolithRadiatorPlant', 'regolithStructurePlant', 'lunarSolarField', 'lunarStorage', 'massDriver',
];

const json = (x: unknown): string => JSON.stringify(x);
const sum = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);

/** 参考世界线的开局，直接摆到阶段三。 */
function phase3(seed = 1): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  s.phase.current = 3;
  s.phase.enteredDay[2] = 0;
  s.phase.enteredDay[3] = 0;
  // M4-G：质量投射器、月面掩体要先研究对应节点才能立项（unlocksProject，拦截与放行见 m4-tech.test.ts）；这里只测月面机制，直接记成已完成
  s.tech.done.push('lunarMassDriver', 'lunarShelter');
  return s;
}

/** 直接摆一个建成的基地（发电 powerW），不走项目。 */
function withBase(s: GameState, powerW: number): GameState {
  s.lunar.base.built = true;
  s.lunar.base.onlineDay = s.day;
  s.lunar.base.powerW = powerW;
  return s;
}

/** 掩体正好盖满需要（覆盖率 1）。 */
function fullShelter(s: GameState): void {
  const need = lunarShelterNeedM3(s);
  s.lunar.shelter.volumeM3 = need;
  s.lunar.shelter.shieldedM3 = need;
}

/** 立项并让它在下一次 stepProjects 完工（走真的项目路径：完工 id 进 completedToday）。 */
function startAndFinish(s: GameState, template: ProjectTemplateId, size: number): Project {
  expect(applyAction(s, { type: 'startProject', template, size, powerSource: null }), template).toEqual({ ok: true });
  const p = s.projects.list[s.projects.list.length - 1];
  p.workDays = p.trueDays;
  return p;
}

/** 整条 tick 推进 n 天；待决的决策按默认选项回答；每天检查全部不变量。 */
function runDays(s: GameState, n: number): void {
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 16 && s.events.pending !== null; k++) {
      const d = s.events.pending;
      expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId })).toEqual({ ok: true });
    }
    stepDayInPlace(s, { checkInvariants: true });
  }
}

/** 只推进月面（不跑别的模块），n 天；每天检查月面不变量。返回每天的产线产能。 */
function lunarDays(s: GameState, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    stepLunar(s);
    expect(checkLunarInvariants(s)).toBeNull();
    out.push(lunarPlantsKgPerYear(s));
    s.day++;
  }
  return out;
}

describe('月面：阶段一、二不动', () => {
  it('阶段一、二：stepLunar 是空操作（即使有 ROB、物资、Optimus 等输入），切片停在初值；月面掘进速度为 0', () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    const ctx: InitContext = { rng: s.rng, params: s.world.params, reading: s.world.reading };
    s.events.announced.push('ms:ROB');
    s.optimus.stock.lunar = 50;
    s.launch.today.deliveredKg.lunarCargo = 1e4;
    s.launch.today.deliveredKg.orbitalCompute = 5e4;
    for (const phase of [1, 2]) {
      s.phase.current = phase;
      const before = json(s.lunar);
      stepLunar(s);
      expect(json(s.lunar), `阶段 ${phase}`).toBe(before);
      expect(s.lunar).toEqual(initLunar(ctx));
      expect(checkLunarInvariants(s)).toBeNull();
      stepCompanies(s);
      expect(s.companies.boring.lunarTunnelMPerWeek).toBe(0);
    }
    // 掘进速度只在阶段三、基地建成后才有（阶段二即使摆上 built 也是 0）
    s.lunar.base.built = true;
    stepCompanies(s);
    expect(s.companies.boring.lunarTunnelMPerWeek).toBe(0);
  });

  it('月面模板阶段三之前不能立项；阶段三起可以。费用、标签、出钱的实体', () => {
    const s = createInitialState(1);
    for (const t of LUNAR_TEMPLATES) {
      expect(PROJECT_TEMPLATES[t].minPhase, t).toBe(3);
      const r = applyAction(s, { type: 'startProject', template: t, size: 1e6, powerSource: null });
      expect(r.ok, t).toBe(false);
      if (!r.ok) expect(r.message, t).toContain('阶段三');
    }
    const s3 = phase3();
    expect(applyAction(s3, { type: 'startProject', template: 'massDriver', size: 2, powerSource: null })).toEqual({ ok: true });
    const md = s3.projects.list[s3.projects.list.length - 1];
    expect(md.label).toBe('质量投射器 2 台');
    expect(md.costUsd).toBe(2 * (PROJECT_TEMPLATES.massDriver.costPerSize as number));
    expect(templateCostUsd('lunarStorage', 2e9)).toBeCloseTo(START.world.megapackPricePerWh.value * LUNAR_STORAGE_COST_FACTOR * 2e9, 3);
    for (const t of LUNAR_TEMPLATES) expect(templateCostUsd(t, 1e6), t).toBeGreaterThan(0);
    const tunnel = startAndFinish(s3, 'lunarShelterTunnel', 1e5);
    expect(projectEntity(tunnel)).toBe('boring');
    expect(tunnel.label).toBe('月面掩体 10 万 m³');
    expect(startAndFinish(s3, 'regolithSolarPlant', 2e6).label).toBe('月壤太阳翼产线 2000 吨/年');
    expect(startAndFinish(s3, 'lunarStorage', 2e9).label).toBe('月面储能 2 GWh');
    expect(startAndFinish(s3, 'lunarSolarField', 5e8).label).toBe('月面电源 500 MW');
  });
});

describe('月夜（只看游戏日）', () => {
  it('同一天结果相同；一个朔望月约一半是夜，每段夜 14–15 天', () => {
    let nights = 0, run = 0;
    const runs: number[] = [];
    const days = Math.round(LUNAR_SYNODIC_PERIOD_DAYS * 100);
    for (let d = 0; d < days; d++) {
      expect(lunarDayPhase(d)).toBe(lunarDayPhase(d));
      const n = inLunarNight(d);
      if (n) { nights++; run++; } else if (run > 0) { runs.push(run); run = 0; }
    }
    expect(nights / days).toBeCloseTo(0.5, 2);
    for (const r of runs) expect(r === 14 || r === 15, `一段夜 ${r} 天`).toBe(true);
  });

  it('极地份额为 1 时没有月夜效果；超过极地上限后月夜里非极地部分停工，储能与掩体能补回来；同一天两份拷贝逐位相同', () => {
    const s = withBase(phase3(), LUNAR_POLAR_POWER_CAP_W);
    let night = 0;
    while (!inLunarNight(night)) night++;
    let day = night;
    while (inLunarNight(day)) day++;
    // 极地份额 1：整个朔望月的月夜因子都是 1
    for (let d = 0; d < 30; d++) {
      s.day = d;
      stepLunar(s);
      expect(s.lunar.base.polarShare).toBe(1);
      expect(lunarNightFactor(s), `第 ${d} 天`).toBe(1);
    }
    // 发电是极地上限的 4 倍：极地份额 0.25，月夜里没储能、没掩体
    s.lunar.base.powerW = 4 * LUNAR_POLAR_POWER_CAP_W;
    s.day = night;
    stepLunar(s);
    expect(s.lunar.base.polarShare).toBe(0.25);
    expect(lunarNightFactor(s)).toBeCloseTo(0.25 + 0.75 * LUNAR_NIGHT_FLOOR * LUNAR_NIGHT_NO_SHELTER_FACTOR, 12);
    s.day = day;
    expect(lunarNightFactor(s)).toBe(1);
    // 两份拷贝同一天：逐位相同
    s.day = night;
    const a = cloneState(s), b = cloneState(s);
    stepLunar(a);
    stepLunar(b);
    expect(json(a.lunar)).toBe(json(b.lunar));
    expect(lunarNightFactor(a)).toBe(lunarNightFactor(b));
    // 储能够一个月夜、掩体盖满：月夜里也满产
    s.lunar.base.storageWh = lunarNightNeedWh(s);
    fullShelter(s);
    expect(lunarNightNeedWh(s)).toBeCloseTo(0.75 * 4 * LUNAR_POLAR_POWER_CAP_W * (LUNAR_SYNODIC_PERIOD_DAYS / 2) * 24, 0);
    expect(lunarNightFactor(s)).toBe(1);
    // 只有储能、没有掩体：非极地部分按“无掩体过夜”打折
    s.lunar.shelter.shieldedM3 = 0;
    expect(lunarNightFactor(s)).toBeCloseTo(0.25 + 0.75 * LUNAR_NIGHT_NO_SHELTER_FACTOR, 12);
  });
});

describe('自复制（R-3：LUNAR_DOUBLING_DAYS = 420，物理下界 364 天）', () => {
  /** 极地、ROB 公开、掩体盖满、电与 Optimus 与物资都富余的基地，三条产线各 1,000 吨/年。 */
  function abundant(): GameState {
    const s = withBase(phase3(), LUNAR_POLAR_POWER_CAP_W);
    s.events.announced.push('ms:ROB');
    fullShelter(s);
    s.lunar.plants.panelKgPerYear = 1e6;
    s.lunar.plants.radiatorKgPerYear = 1e6;
    s.lunar.plants.structureKgPerYear = 1e6;
    s.lunar.optimusOnMoon = 1e6;
    s.optimus.stock.lunar = 1e6;
    s.lunar.cargo.stockKg = 1e9;
    s.lunar.cargo.cumInKg = 1e9;
    return s;
  }

  it('锚点：倍增天数不低于 START 的种子工厂复制周期与光伏能量回收期（各 1 年 = 364 天）', () => {
    expect(START.engineering.selfReplicationTime.value * DAYS_PER_YEAR).toBe(364);
    expect(START.engineering.pvEnergyPaybackTime.value * DAYS_PER_YEAR).toBe(364);
    expect(LUNAR_DOUBLING_DAYS).toBeGreaterThanOrEqual(START.engineering.selfReplicationTime.value * DAYS_PER_YEAR);
    expect(LUNAR_DOUBLING_DAYS).toBeGreaterThanOrEqual(START.engineering.pvEnergyPaybackTime.value * DAYS_PER_YEAR);
    expect(LUNAR_DOUBLING_DAYS).toBe(420);
  });

  it('实测：最好的条件下（可用率 0.97）约 433 天翻一倍，单日增长从不超过 2^(1/420)', () => {
    const s = abundant();
    stepLunar(s);
    const a = lunarAvailability(s);
    expect(a).toBeCloseTo(1 - LUNAR_DOSE_LOSS * (1 - LUNAR_SHELTER_SHIELD_MAX), 12);
    s.day++;
    const start = 3e6;
    const series = [lunarPlantsKgPerYear(s), ...lunarDays(s, 600)];
    for (let i = 1; i < series.length; i++) expect(series[i] / series[i - 1]).toBeLessThanOrEqual(LUNAR_PLANT_DAILY_GROWTH_MAX * (1 + 1e-12));
    const first = series.findIndex((x) => x >= 2 * start);
    // series[0] 是第一天长过之后的值，所以翻倍用的天数 = 下标 + 1
    const days = first + 1;
    expect(days).toBeGreaterThanOrEqual(364);
    expect(days).toBeGreaterThanOrEqual(Math.floor(LUNAR_DOUBLING_DAYS / a) - 1);
    expect(days).toBeLessThanOrEqual(Math.ceil(LUNAR_DOUBLING_DAYS / a) + 1);
  });

  it('遥操作（ROB 之前）慢得多：可用率约 0.08，一年只长约 6%', () => {
    const s = abundant();
    s.events.announced = s.events.announced.filter((k) => k !== 'ms:ROB');
    const series = lunarDays(s, 364);
    expect(s.lunar.autonomy).toBeCloseTo(LUNAR_TELEOP_AUTONOMY, 12);
    const g = series[series.length - 1] / 3e6;
    expect(g).toBeCloseTo(2 ** ((364 * LUNAR_TELEOP_AUTONOMY * (1 - LUNAR_DOSE_LOSS * (1 - LUNAR_SHELTER_SHIELD_MAX))) / LUNAR_DOUBLING_DAYS), 6);
    expect(g).toBeLessThan(1.08);
  });

  it('封顶：Optimus、电、地球物资各自卡住；lunarProductivity 抬高 Optimus 的封顶但不加快倍增；物资按比例扣', () => {
    // Optimus：45 台 × 100 吨/年 = 4,500 吨/年（从 3,000 吨/年 长上去，到顶停住）
    const o = abundant();
    o.optimus.stock.lunar = 45;
    const so = lunarDays(o, 600);
    expect(Math.max(...so)).toBeCloseTo(45 * LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS, 3);
    expect(so[so.length - 1]).toBeCloseTo(so[so.length - 2], 3);
    // lunarProductivity ×2：封顶翻倍，单日增长仍不超过上限
    const o2 = abundant();
    o2.optimus.stock.lunar = 45;
    o2.tech.effects.lunarProductivity = 2;
    const so2 = lunarDays(o2, 900);
    expect(Math.max(...so2)).toBeCloseTo(90 * LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS, 3);
    for (let i = 1; i < so2.length; i++) expect(so2[i] / so2[i - 1]).toBeLessThanOrEqual(LUNAR_PLANT_DAILY_GROWTH_MAX * (1 + 1e-12));
    // 电：只够 400 万 kg/年 的产线（极地份额仍为 1）
    const p = abundant();
    p.lunar.base.powerW = 4e6 * LUNAR_PLANT_W_PER_KG_PER_YEAR;
    fullShelter(p);
    const sp = lunarDays(p, 600);
    expect(Math.max(...sp)).toBeCloseTo(4e6, 3);
    // 地球物资：500 kg 只够多长 50 万 kg/年
    const c = abundant();
    c.lunar.cargo.stockKg = 500;
    c.lunar.cargo.cumInKg = 500;
    const sc = lunarDays(c, 600);
    expect(Math.max(...sc)).toBeCloseTo(3e6 + 500 / LUNAR_VITAMIN_KG_PER_KG_YEAR, 3);
    expect(c.lunar.cargo.cumUsedKg).toBeCloseTo(500, 6);
    expect(c.lunar.cargo.stockKg).toBeCloseTo(0, 6);
  });
});

describe('遥操作与 ROB（信息边界：只看 events.announced）', () => {
  it('ROB 公开之前自主度 = 遥操作值（地月中继的科技倍数生效）；世界里有了 ROB 但没公开不算；公开后跳到 1', () => {
    expect(LUNAR_ROUND_TRIP_S).toBeCloseTo(2.564, 3);
    expect(LUNAR_TELEOP_AUTONOMY).toBeCloseTo(LUNAR_TELEOP_PRODUCTIVITY / (1 + LUNAR_LATENCY_PENALTY_PER_SECOND * LUNAR_ROUND_TRIP_S), 15);
    expect(LUNAR_TELEOP_AUTONOMY).toBeGreaterThan(0.07);
    expect(LUNAR_TELEOP_AUTONOMY).toBeLessThan(0.09);
    const s = withBase(phase3(), 1e9);
    stepLunar(s);
    expect(s.lunar.autonomy).toBe(LUNAR_TELEOP_AUTONOMY);
    // 隐藏的世界状态里出现 ROB：不算（只看公开过的里程碑）
    (s.world.state.ms as unknown as Record<string, number>).ROB = 2033;
    stepLunar(s);
    expect(s.lunar.autonomy).toBe(LUNAR_TELEOP_AUTONOMY);
    // 地月中继：teleopProductivity ×1.5
    s.tech.effects.teleopProductivity = 1.5;
    stepLunar(s);
    expect(s.lunar.autonomy).toBeCloseTo(1.5 * LUNAR_TELEOP_AUTONOMY, 15);
    // 公开 ROB：跳到 1
    s.events.announced.push('ms:ROB');
    stepLunar(s);
    expect(s.lunar.autonomy).toBe(1);
    expect(lunarAutonomy(s)).toBe(1);
  });

  it('月面模块完全不读世界层：把 world 换成一碰就抛错的代理，照样推进', () => {
    const s = withBase(phase3(), 2e9);
    s.events.announced.push('ms:ROB');
    s.lunar.plants.panelKgPerYear = 1e6;
    (s as unknown as { world: unknown }).world = new Proxy({}, {
      get: (_t, k) => { throw new Error(`月面读了 world.${String(k)}`); },
      has: (_t, k) => { throw new Error(`月面查了 world 里有没有 ${String(k)}`); },
    });
    expect(() => { lunarDays(s, 40); lunarAutonomy(s); lunarAvailability(s); }).not.toThrow();
    expect(s.lunar.autonomy).toBe(1);
  });
});

describe('Boring 月面掘进', () => {
  it('速度 = START 掘进速度 × 月面折减 × 自主度（阶段三、基地建成后）；掩体按掘进机台数挖，挖到订下的体积为止', () => {
    const s = withBase(phase3(), 1e9);
    stepCompanies(s);
    const v0 = START.boring.tunnelingSpeed.value * LUNAR_TUNNEL_FACTOR;
    expect(s.companies.boring.lunarTunnelMPerWeek).toBeCloseTo(v0 * LUNAR_TELEOP_AUTONOMY, 12);
    s.events.announced.push('ms:ROB');
    stepCompanies(s);
    expect(s.companies.boring.lunarTunnelMPerWeek).toBeCloseTo(v0, 12);
    // 两台掘进机的体积
    s.lunar.shelter.volumeM3 = 2 * LUNAR_TUNNEL_M3_PER_TBM;
    stepLunar(s);
    const perDay = 2 * (v0 / 7) * LUNAR_TUNNEL_CROSS_SECTION_M2;
    expect(s.lunar.shelter.shieldedM3).toBeCloseTo(perDay, 9);
    const covBefore = lunarDoseFactor(s);
    lunarDays(s, 400);
    expect(s.lunar.shelter.shieldedM3).toBe(s.lunar.shelter.volumeM3);
    expect(lunarDoseFactor(s)).toBeGreaterThan(covBefore);
    expect(lunarDoseFactor(s)).toBeCloseTo(1 - LUNAR_DOSE_LOSS * (1 - LUNAR_SHELTER_SHIELD_MAX), 12);
  });
});

describe('质量投射器（单台 = START 的 1975 年暑期研究原文数）', () => {
  it('START 的三个数自洽：出口动能功率小于耗电', () => {
    const E = START.engineering;
    const kineticW = (E.massDriverThroughput.value * E.massDriverExitVelocity.value ** 2) / 2 / (DAYS_PER_YEAR * 86400);
    expect(kineticW / E.massDriverPower.value).toBeGreaterThan(0.4);
    expect(kineticW / E.massDriverPower.value).toBeLessThan(1);
  });

  it('吞吐 = 额定 × min(1, 发电 / 耗电) × 月夜因子；按在轨设计的质量配比分配；损失进 lostKg；质量链守恒', () => {
    const s = withBase(phase3(), START.engineering.massDriverPower.value / 2);
    startAndFinish(s, 'massDriver', 1);
    stepProjects(s);
    s.lunar.base.powerW = START.engineering.massDriverPower.value / 2; // 种子电源之外不加电：只有一半
    const st = s.lunar.stockKg;
    st.panel = 1e9; st.radiator = 1e9; st.structure = 1e9;
    s.lunar.cum.builtKg = 3e9;
    stepLunar(s);
    s.projects.completedToday.length = 0; // 真 tick 里 stepProjects 每天开头清发件箱；这里手动推进月面，自己清
    expect(s.lunar.drivers).toHaveLength(1);
    const cap = START.engineering.massDriverThroughput.value / DAYS_PER_YEAR * 0.5;
    const to = s.lunar.today.toOrbitKg;
    const orbit = to.panel + to.radiator + to.structure;
    expect(orbit).toBeCloseTo(cap * (1 - LUNAR_DRIVER_LOSS_SHARE), 3);
    expect(s.lunar.cum.lostKg).toBeCloseTo(cap * LUNAR_DRIVER_LOSS_SHARE, 3);
    expect(s.lunar.cum.launchedKg).toBeCloseTo(orbit, 6);
    const d = s.orbital.design;
    const wP = (1 - SAT_BUS_MASS_SHARE) * d.panelShare, wR = (1 - SAT_BUS_MASS_SHARE) * d.radiatorShare, wS = SAT_BUS_MASS_SHARE;
    expect(to.panel / orbit).toBeCloseTo(wP / (wP + wR + wS), 12);
    expect(to.radiator / orbit).toBeCloseTo(wR / (wP + wR + wS), 12);
    expect(to.structure / orbit).toBeCloseTo(wS / (wP + wR + wS), 12);
    expect(lunarDriverThroughputKgPerYear(s)).toBeCloseTo(START.engineering.massDriverThroughput.value * 0.5, 0);
    expect(checkLunarInvariants(s)).toBeNull();
    // 散热板库存只剩 1 吨：全投出去，其余按配比分剩下的运力
    st.radiator = 1e3;
    s.lunar.cum.builtKg = s.lunar.cum.launchedKg + s.lunar.cum.lostKg + st.panel + st.radiator + st.structure;
    s.day++;
    stepLunar(s);
    expect(st.radiator).toBe(0);
    const o2 = to.panel + to.radiator + to.structure;
    expect(o2).toBeCloseTo(cap * (1 - LUNAR_DRIVER_LOSS_SHARE), 3);
    expect(to.radiator).toBeCloseTo(1e3 * (1 - LUNAR_DRIVER_LOSS_SHARE), 6);
    expect(to.panel / to.structure).toBeCloseTo(wP / wS, 12);
    expect(checkLunarInvariants(s)).toBeNull();
    // 超过极地上限、月夜、没储能没掩体：吞吐再乘月夜因子
    s.lunar.base.powerW = 4 * LUNAR_POLAR_POWER_CAP_W;
    let night = s.day;
    while (!inLunarNight(night)) night++;
    s.day = night;
    stepLunar(s);
    const f = lunarNightFactor(s);
    expect(f).toBeLessThan(0.5);
    expect(lunarDriverThroughputKgPerYear(s)).toBeCloseTo(START.engineering.massDriverThroughput.value * f, 0);
  });

  it('完工效果：基地、掩体、三条产线、电源、储能、投射器（2 台 = 2 × START 吞吐与耗电）', () => {
    const s = phase3();
    const sizes: [ProjectTemplateId, number][] = [
      ['lunarBase', 1], ['lunarShelterTunnel', 1e5], ['regolithSolarPlant', 2e6], ['regolithRadiatorPlant', 1e6],
      ['regolithStructurePlant', 5e5], ['lunarSolarField', 5e8], ['lunarStorage', 2e9], ['massDriver', 2],
    ];
    const ps = sizes.map(([t, size]) => startAndFinish(s, t, size));
    stepProjects(s);
    expect(s.projects.completedToday).toEqual(ps.map((p) => p.id));
    stepLunar(s);
    const L = s.lunar;
    expect(L.base).toEqual({ built: true, onlineDay: s.day, powerW: LUNAR_BASE_SEED_POWER_W + 5e8, storageWh: 2e9, polarShare: 1 });
    expect(L.shelter.volumeM3).toBe(1e5);
    expect(L.plants).toEqual({ panelKgPerYear: 2e6, radiatorKgPerYear: 1e6, structureKgPerYear: 5e5 });
    expect(L.today.plantsAddedKgPerYear).toBe(3.5e6);
    const E = START.engineering;
    expect(L.drivers).toEqual([{ id: ps[7].id, throughputKgPerYear: 2 * E.massDriverThroughput.value, powerW: 2 * E.massDriverPower.value, onlineDay: s.day }]);
    expect(playerSpacePowerW(s)).toBe(s.orbital.metrics.powerW + LUNAR_BASE_SEED_POWER_W + 5e8);
    expect(checkLunarInvariants(s)).toBeNull();
    expect(s.events.log.filter((e) => e.kind === 'lunar')).toHaveLength(8);
  });
});

describe('质量窗口与不变量（整条 tick 跑阶段三）', () => {
  /** 摆到阶段三、ROB 公开，立项并当天完工一套月面设施；月面 Optimus 与地球物资直接摆上（C、E 包接上之前）。 */
  function lunarRun(seed: number): GameState {
    const s = phase3(seed);
    s.events.announced.push('ms:ROB');
    s.optimus.stock.lunar = 1e5;
    s.optimus.cumBuilt += 1e5; // 合并 C 后：Optimus 账（四处存量 = 累计造出 − 退役）要平
    s.lunar.cargo.stockKg = 1e7;
    s.lunar.cargo.cumInKg = 1e7;
    for (const [t, size] of [
      ['lunarBase', 1], ['lunarSolarField', 9e8], ['regolithSolarPlant', 5e7], ['regolithRadiatorPlant', 3e7],
      ['regolithStructurePlant', 2e7], ['massDriver', 1], ['lunarShelterTunnel', 2e4],
    ] as const) startAndFinish(s, t, size);
    return s;
  }

  // M4-L 改（调度方 R-17）：moonMassShare 的月球一侧只算装配进卫星的月面物料。这条线没有卫星产线、也没设 SPS 年建造量，投射上轨道的
  // 物料没有套件可装、全被物料仓丢弃，所以份额一直是 0（原来按“投射上轨道”算，断言 > 0、> 0.5）；装配后份额上升见 m4-moon-assembly、
  // m4-sps。窗口晚一天写（写 orbital 昨天记下的那一天），所以最旧、最新的一格各早一天（原来是今天 − 364、今天 − 1）。
  it('窗口一直是 364 格（不随天数增长）、两个和逐位等于逐格相加、月球质量链守恒；只投射上轨道、不装配进卫星时份额不涨（R-17）', () => {
    const s = lunarRun(5);
    runDays(s, 30);
    const w = s.lunar.window;
    expect(s.lunar.base.built).toBe(true);
    expect([w.day.length, w.earthKg.length, w.moonKg.length]).toEqual([LUNAR_WINDOW_DAYS, LUNAR_WINDOW_DAYS, LUNAR_WINDOW_DAYS]);
    expect(s.lunar.cum.launchedKg).toBeGreaterThan(0);
    expect(s.orbital.depot.scrappedKg).toBeGreaterThan(0); // 投上去了，但没有套件可装
    expect(moonMassShare(s)).toBe(0);
    runDays(s, 400);
    expect([w.day.length, w.earthKg.length, w.moonKg.length]).toEqual([LUNAR_WINDOW_DAYS, LUNAR_WINDOW_DAYS, LUNAR_WINDOW_DAYS]);
    expect(w.earthSumKg).toBe(sum(w.earthKg));
    expect(w.moonSumKg).toBe(sum(w.moonKg));
    for (let i = 0; i < LUNAR_WINDOW_DAYS; i++) expect(w.day[i] % LUNAR_WINDOW_DAYS).toBe(i);
    expect(Math.min(...w.day)).toBe(s.day - LUNAR_WINDOW_DAYS - 1);
    expect(Math.max(...w.day)).toBe(s.day - 2);
    const L = s.lunar;
    expect(L.cum.builtKg).toBeCloseTo(L.cum.launchedKg + L.stockKg.panel + L.stockKg.radiator + L.stockKg.structure + L.cum.lostKg, 0);
    expect(L.cum.launchedKg).toBeGreaterThan(1e8);
    expect(w.moonSumKg).toBe(0);
    expect(moonMassShare(s)).toBe(0);
    expect(L.shelter.shieldedM3).toBe(L.shelter.volumeM3);
    expect(lunarPlantsKgPerYear(s)).toBeGreaterThan(1e8);
    expect(L.pressure.supply).toBeGreaterThan(0);
    expect(findJsonHazard(s)).toBeNull();
    checkInvariants(s);
  });

  it('阶段三中途存档再读：接着跑 60 天逐位相同', () => {
    const s = lunarRun(9);
    runDays(s, 120);
    const r = deserializeState(serializeState(s));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.state;
    runDays(s, 60);
    runDays(t, 60);
    expect(json(t)).toBe(json(s));
  });

  it('不变量能抓住的错：窗口变长、和不对、质量链不平、产线一天暴涨、阶段三之前切片不在初值', () => {
    const base = lunarRun(3);
    runDays(base, 20);
    expect(checkLunarInvariants(base)).toBeNull();
    const a = cloneState(base);
    a.lunar.window.day.push(-1); a.lunar.window.earthKg.push(0); a.lunar.window.moonKg.push(0);
    expect(checkLunarInvariants(a)).toContain('窗口长度');
    const b = cloneState(base);
    b.lunar.window.moonSumKg += 1;
    expect(checkLunarInvariants(b)).toContain('窗口的和');
    const c = cloneState(base);
    c.lunar.stockKg.panel += 1e6;
    expect(checkLunarInvariants(c)).toContain('质量链');
    const d = cloneState(base);
    d.lunar.plants.panelKgPerYear *= 2;
    expect(checkLunarInvariants(d)).toContain('单日上限');
    const e = cloneState(base);
    e.phase.current = 2;
    expect(checkLunarInvariants(e)).toContain('初值');
  });
});
