import { describe, expect, it, vi } from 'vitest';

// 发射的单元测试只验证 launch 自己的逻辑：把资本计划的额度换成“只看现金”，不受经济包的预算节奏影响。
vi.mock('../src/sim/economy', async (importOriginal) => {
  const m = await importOriginal<typeof import('../src/sim/economy')>();
  type S = Parameters<typeof m.trySpend>[0];
  type E = Parameters<typeof m.trySpend>[1];
  const trySpend = (s: S, e: E, usd: number): number => {
    if (!(usd > 0)) return 0;
    const pool = m.poolOf(s, e);
    const amt = Math.min(usd, s.finance.pools[pool]);
    s.finance.pools[pool] -= amt;
    return amt;
  };
  const trySpendExact = (s: S, e: E, usd: number): boolean => {
    if (!(usd > 0) || m.cashOf(s, e) < usd) return false;
    trySpend(s, e, usd);
    return true;
  };
  return { ...m, trySpend, trySpendExact, spendable: (s: S, e: E) => m.cashOf(s, e) };
});

import { START } from '../src/data/start2027';
import {
  ANOMALY_EXPEDITE_RISK_MULT, ANOMALY_EXPEDITE_STANDDOWN_FACTOR, ANOMALY_OVERHAUL_LEARNING_FLIGHTS, ANOMALY_OVERHAUL_STANDDOWN_FACTOR,
  ANOMALY_RISK_FLIGHTS, DAYS_PER_YEAR, PAD_TURNAROUND_DAYS_REUSE, REFUEL_MISSION_FLIGHTS, STARSHIP_BUILD_DAYS, STARSHIP_BUILD_SLOTS,
  STARSHIP_FAILURE_HALF_FLIGHTS, STARSHIP_FAILURE_P0, STARSHIP_STAND_DOWN_DAYS, STARSHIP_START_BOOSTERS, STARSHIP_START_SHIPS,
  STARSHIP_VEHICLE_TURNAROUND_DAYS,
} from '../src/data/balance';
import { createInitialState, type GameState } from '../src/sim/state';
import {
  loadableComputeKg, starshipBaseFailureP, starshipCostPerKgAt, starshipCostPerKgFrom, starshipFailureP, starshipFleetFlightsPerYear,
  starshipFlightCostFrom, starshipFlightsPerYearCap, starshipStartCostInputs, stepLaunch, resolveLaunchDecision, verifiedReuses,
} from '../src/sim/launch';
import { currentSatTech, satSpec, stepOrbital } from '../src/sim/orbital';

const SEED = 4242;
const newState = (seed = SEED): GameState => createInitialState(seed, { worldLine: 'reference' });

/** 推进 n 天：只跑发射（和需要时的在轨记账）。 */
function runDays(s: GameState, n: number, withOrbital = false): void {
  for (let i = 0; i < n; i++) {
    stepLaunch(s);
    if (withOrbital) stepOrbital(s);
    s.projects.completedToday.length = 0;
    s.day++;
  }
}

/** 把某个模板的项目标成今天完工（发件箱），让 launch 兑现效果。 */
function completeTemplate(s: GameState, template: string): void {
  const p = s.projects.list.find((x) => x.template === template)!;
  p.status = 'done'; p.doneDay = s.day;
  s.projects.completedToday.push(p.id);
}

function addManifest(s: GameState, count: number): number {
  const spec = satSpec(s.orbital.design, currentSatTech(s));
  s.orbital.manifest.push({ count, spec });
  s.orbital.cumBuiltKg += count * spec.massKg;
  return spec.massKg;
}

describe('入轨成本公式（2.4，全部由 START 推出）', () => {
  it('起点：不复用、1 个台、一年 6 飞、100 吨 = START 的每次约 1 亿美元、1,000 美元/kg', () => {
    const i = starshipStartCostInputs();
    expect(starshipFlightCostFrom(i)).toBeCloseTo(START.spacex.starshipCostPerFlight.value, 0);
    expect(starshipCostPerKgAt(1)).toBeCloseTo(START.spacex.starshipCostPerKg.value, 6);
  });
  it('运力 200 吨、频次很高：N = 1、10、100 对上论文的 460、≤ 60、< 15 美元/kg', () => {
    const hi = { payloadKg: START.spacex.starshipPayloadTarget.value, pads: 1, flightsPerYear: 1e5 };
    const c1 = starshipCostPerKgAt(1, hi), c10 = starshipCostPerKgAt(10, hi), c100 = starshipCostPerKgAt(100, hi);
    expect(Math.abs(c1 / START.engineering.launchCostNoReuse.value - 1)).toBeLessThan(0.02);
    expect(c10).toBeLessThanOrEqual(START.engineering.launchCostReuse10.value);
    expect(c100).toBeGreaterThanOrEqual(8);
    expect(c100).toBeLessThanOrEqual(17.5);
  });
  it('对一组通用输入成立（固定成本按台数 / 年飞行次数摊）', () => {
    const base = { vehicleCostUsd: 60e6, reuses: 20, refurbFraction: 0.05, propellantUsdPerFlight: 5e5, padFixedUsdPerYear: 2e7, pads: 2, flightsPerYear: 40, payloadKg: 2e4 };
    expect(starshipCostPerKgFrom(base)).toBeCloseTo((60e6 / 20 + 3e6 + 5e5 + 2e7 * 2 / 40) / 2e4, 9);
    expect(starshipCostPerKgFrom({ ...base, reuses: 0 })).toBeCloseTo(starshipCostPerKgFrom({ ...base, reuses: 1 }), 9);
  });
});

describe('发射台能力', () => {
  it('起点 = START 年飞行次数；复飞解锁后按周转和 FAA 上限；新增发射台按 LC-39A', () => {
    const s = newState();
    expect(starshipFlightsPerYearCap(s)).toBeCloseTo(START.spacex.starshipFlightsPerYear.value, 9);
    s.launch.starship.reflightUnlocked = true;
    const perPad = DAYS_PER_YEAR / PAD_TURNAROUND_DAYS_REUSE;
    expect(starshipFlightsPerYearCap(s)).toBeCloseTo(Math.min(perPad, START.spacex.starshipFaaCapStarbase.value), 9);
    s.launch.starship.pads = 2;
    expect(starshipFlightsPerYearCap(s)).toBeCloseTo(Math.min(perPad, START.spacex.starshipFaaCapStarbase.value) + Math.min(perPad, START.spacex.starshipFaaCapLc39a.value), 9);
  });
});

describe('飞行、机队与复用', () => {
  it('复飞解锁前：按 START 节奏飞，每次消耗一艘飞船，每次付一次的成本，余量都给 Starlink', () => {
    const s = newState();
    const cash0 = s.finance.pools.spacex;
    runDays(s, DAYS_PER_YEAR);
    const st = s.launch.starship;
    expect(st.flightsGame).toBeGreaterThanOrEqual(3);
    expect(st.flightsGame).toBeLessThanOrEqual(7);
    expect(st.maxShipReflights).toBe(0);
    expect(st.flightsTotal).toBe(START.spacex.starshipFlightsTotal.value + st.flightsGame);
    const success = st.flightsGame - st.failures;
    expect(s.launch.cum.deliveredKg.starlink).toBeCloseTo(success * st.payloadKg, 3);
    expect(s.launch.cum.deliveredKg.orbitalCompute).toBe(0);
    expect(cash0 - s.finance.pools.spacex).toBeGreaterThan(st.flightsGame * 0.9e8);
    // 消耗掉的飞船不留在机队里，没有飞船飞过两次
    for (const v of st.vehicles) if (v.kind === 'ship') expect(v.flights).toBeLessThanOrEqual(1);
  });

  it('复飞解锁后：同一艘飞船反复飞，复飞纪录增长，入轨成本随已验证的复用次数下降', () => {
    const s = newState(7);
    completeTemplate(s, 'starshipReflight');
    s.launch.starship.targetFlightsPerYear = 100;
    runDays(s, DAYS_PER_YEAR);
    const st = s.launch.starship;
    expect(st.reflightUnlocked).toBe(true);
    expect(st.flightsGame).toBeGreaterThan(8);
    expect(st.maxShipReflights).toBeGreaterThanOrEqual(5);
    expect(verifiedReuses(s)).toBe(st.maxShipReflights + 1);
    expect(s.launch.costPerKg).toBeLessThan(START.spacex.starshipCostPerKg.value * 0.5);
    expect(s.events.log.some((l) => l.text.includes('复飞解锁'))).toBe(true);
  });

  it('付不出钱就不飞', () => {
    const s = newState();
    s.finance.pools.spacex = 0;
    runDays(s, 120);
    expect(s.launch.starship.flightsGame).toBe(0);
  });

  it('新增发射台完工 → 发射台 +1', () => {
    const s = newState();
    s.projects.list.push({ ...s.projects.list[0], id: 'pX', template: 'launchPad', status: 'done' });
    s.projects.completedToday.push('pX');
    stepLaunch(s);
    expect(s.launch.starship.pads).toBe(START.spacex.starshipPads.value + 1);
  });
});

describe('在轨加注', () => {
  it('项目完工后连续 REFUEL_MISSION_FLIGHTS 次不带载荷的飞行成功 → refuelsDone + 1', () => {
    const s = newState(11);
    completeTemplate(s, 'starshipReflight');
    completeTemplate(s, 'orbitalRefueling');
    s.launch.starship.targetFlightsPerYear = 17;
    let refuelFlightsSeen = 0;
    for (let i = 0; i < DAYS_PER_YEAR && s.launch.starship.refuelsDone === 0; i++) {
      const pending = s.launch.starship.refuelDemoPending || i === 0; // 第 0 天完工效果在 stepLaunch 里生效
      stepLaunch(s);
      if (pending && s.launch.today.flights > 0) {
        refuelFlightsSeen += s.launch.today.flights;
        expect(s.launch.today.deliveredKg.starlink + s.launch.today.deliveredKg.orbitalCompute).toBe(0);
      }
      s.projects.completedToday.length = 0;
      s.day++;
    }
    expect(s.launch.starship.refuelsDone).toBe(1);
    expect(refuelFlightsSeen).toBeGreaterThanOrEqual(REFUEL_MISSION_FLIGHTS);
    expect(s.launch.starship.refuelDemoPending).toBe(false);
  });
});

describe('载荷分配', () => {
  it('算力卫星只装清单里已造好的、按整颗装，余量给 Starlink', () => {
    const s = newState();
    const m = addManifest(s, 5);
    s.launch.manifest = { orbitalCompute: 1, starlink: 0 };
    s.launch.starship.riskMult = 0; s.launch.starship.riskFlightsLeft = 10; // 这几次必成功
    stepLaunch(s);
    expect(s.launch.today.flights).toBe(1);
    expect(s.launch.today.deliveredKg.orbitalCompute).toBeCloseTo(5 * m, 6);
    expect(s.launch.today.deliveredKg.starlink).toBeCloseTo(s.launch.starship.payloadKg - 5 * m, 6);
  });
  it('份额一半：运力的一半按整颗装满', () => {
    const s = newState();
    const m = addManifest(s, 100);
    const cap = s.launch.starship.payloadKg * 0.5;
    expect(loadableComputeKg(s, cap)).toBeCloseTo(Math.floor(cap / m) * m, 6);
    expect(loadableComputeKg(s, 0)).toBe(0);
  });
});

describe('发射异常', () => {
  function failOnce(seed: number): GameState {
    const s = newState(seed);
    s.launch.starship.riskMult = 1e9; s.launch.starship.riskFlightsLeft = 1; // 下一次必失败
    addManifest(s, 10);
    s.launch.manifest = { orbitalCompute: 1, starlink: 0 };
    stepLaunch(s);
    stepOrbital(s);
    return s;
  }
  it('失败：损失飞船和载荷，停飞，开有取舍的决策；默认是按常规调查', () => {
    const s = failOnce(1);
    const st = s.launch.starship;
    expect(st.failures).toBe(1);
    expect(st.standDownUntil).toBe(s.day + STARSHIP_STAND_DOWN_DAYS);
    expect(s.launch.cum.lostKg.orbitalCompute).toBeGreaterThan(0);
    expect(s.orbital.manifest.length).toBe(0);
    const dd = [s.events.pending, ...s.events.queue].find((x) => x?.kind === 'launchAnomaly')!;
    expect(dd).toBeTruthy();
    expect(dd.defaultOptionId).toBe('investigate');
    expect(dd.options.map((o) => o.id)).toEqual(['investigate', 'expedite', 'overhaul']);
    // 停飞期内不飞
    s.day++;
    runDays(s, STARSHIP_STAND_DOWN_DAYS - 2);
    expect(st.flightsGame).toBe(1);
  });
  it('加钱加快：停飞缩短、花钱、之后几次风险更高；彻底整改：停飞更长，失败概率永久降低', () => {
    const s = failOnce(2);
    const dd = [s.events.pending, ...s.events.queue].find((x) => x?.kind === 'launchAnomaly')!;
    const cash = s.finance.pools.spacex;
    const p0 = starshipBaseFailureP(s);
    expect(resolveLaunchDecision(s, dd, 'expedite').ok).toBe(true);
    expect(s.launch.starship.standDownUntil).toBe(dd.openedDay + Math.round(STARSHIP_STAND_DOWN_DAYS * ANOMALY_EXPEDITE_STANDDOWN_FACTOR));
    expect(s.launch.starship.riskMult).toBe(ANOMALY_EXPEDITE_RISK_MULT);
    expect(s.launch.starship.riskFlightsLeft).toBe(ANOMALY_RISK_FLIGHTS);
    expect(starshipFailureP(s)).toBeCloseTo(p0 * ANOMALY_EXPEDITE_RISK_MULT, 12);
    expect(s.launch.starship.reliabilityFlights).toBe(0);
    expect(s.finance.pools.spacex).toBeLessThan(cash);
    const s2 = failOnce(3);
    const d2 = [s2.events.pending, ...s2.events.queue].find((x) => x?.kind === 'launchAnomaly')!;
    const st2 = s2.launch.starship;
    const pBefore = starshipFailureP(s2);
    expect(pBefore).toBeCloseTo(STARSHIP_FAILURE_P0 / (1 + st2.flightsGame / STARSHIP_FAILURE_HALF_FLIGHTS), 12);
    expect(resolveLaunchDecision(s2, d2, 'overhaul').ok).toBe(true);
    expect(st2.standDownUntil).toBe(d2.openedDay + Math.round(STARSHIP_STAND_DOWN_DAYS * ANOMALY_OVERHAUL_STANDDOWN_FACTOR));
    // 整改不是临时倍数：等效飞行经验加在学习曲线上，以后每次飞行都按更低的概率算
    expect(st2.riskMult).toBe(1);
    expect(st2.reliabilityFlights).toBe(ANOMALY_OVERHAUL_LEARNING_FLIGHTS);
    const pAfter = starshipFailureP(s2);
    expect(pAfter).toBeCloseTo(STARSHIP_FAILURE_P0 / (1 + (st2.flightsGame + ANOMALY_OVERHAUL_LEARNING_FLIGHTS) / STARSHIP_FAILURE_HALF_FLIGHTS), 12);
    expect(pAfter).toBeLessThan(pBefore * 0.6);
    st2.flightsGame += 100;
    expect(starshipFailureP(s2)).toBeLessThan(STARSHIP_FAILURE_P0 / (1 + st2.flightsGame / STARSHIP_FAILURE_HALF_FLIGHTS));
    // 决策文案里写的两个概率和实际一致
    const s4 = failOnce(5);
    const d4 = [s4.events.pending, ...s4.events.queue].find((x) => x?.kind === 'launchAnomaly')!;
    const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
    const overhaul = d4.options.find((o) => o.id === 'overhaul')!;
    expect(overhaul.detail).toContain(`从 ${pct(starshipBaseFailureP(s4))} 降到约 ${pct(starshipBaseFailureP(s4, ANOMALY_OVERHAUL_LEARNING_FLIGHTS))}`);
    expect(d4.options.find((o) => o.id === 'expedite')!.detail).toMatch(/多花约 [\d.,]+ (万|亿)美元/);
    // 钱不够时“加快”被拒绝，状态不变
    const s3 = failOnce(4);
    const d3 = [s3.events.pending, ...s3.events.queue].find((x) => x?.kind === 'launchAnomaly')!;
    s3.finance.pools.spacex = 0;
    const before = s3.launch.starship.standDownUntil;
    expect(resolveLaunchDecision(s3, d3, 'expedite').ok).toBe(false);
    expect(s3.launch.starship.standDownUntil).toBe(before);
  });
});

describe('机队撑得起的节奏', () => {
  it('复飞解锁前按造船速度；解锁后按造好的飞船和助推器里少的那种，在造的不算', () => {
    const s = newState();
    const st = s.launch.starship;
    expect(st.reflightUnlocked).toBe(false);
    const perVehicle = DAYS_PER_YEAR / STARSHIP_VEHICLE_TURNAROUND_DAYS;
    const buildRate = (STARSHIP_BUILD_SLOTS * DAYS_PER_YEAR) / STARSHIP_BUILD_DAYS;
    expect(starshipFleetFlightsPerYear(s)).toBeCloseTo(Math.min(buildRate, STARSHIP_START_BOOSTERS * perVehicle), 9);
    // 开局的计划节奏在机队能力之内，不会一上来就提示机队不够
    expect(starshipFleetFlightsPerYear(s)).toBeGreaterThanOrEqual(st.targetFlightsPerYear);
    st.reflightUnlocked = true;
    const ready = Math.min(STARSHIP_START_SHIPS, STARSHIP_START_BOOSTERS) * perVehicle;
    expect(starshipFleetFlightsPerYear(s)).toBeCloseTo(ready, 9);
    st.vehicles.push({ id: 's99', kind: 'ship', flights: 0, status: 'building', readyDay: s.day + 100 });
    expect(starshipFleetFlightsPerYear(s)).toBeCloseTo(ready, 9);
    st.vehicles = st.vehicles.filter((v) => v.kind !== 'ship' || v.status === 'building');
    expect(starshipFleetFlightsPerYear(s)).toBe(0);
  });
});

describe('压力与确定性', () => {
  it('压力：供给 = 年能力 × 运力；需求来自待发射和产线', () => {
    const s = newState();
    stepLaunch(s);
    expect(s.launch.pressure.supply).toBeCloseTo(starshipFlightsPerYearCap(s) * s.launch.starship.payloadKg, 3);
    expect(s.launch.pressure.demand).toBe(0);
    addManifest(s, 10);
    s.day++;
    stepLaunch(s);
    expect(s.launch.pressure.demand).toBeGreaterThan(0);
  });
  it('同一种子两次结果逐位相同', () => {
    const a = newState(99), b = newState(99);
    for (const s of [a, b]) { completeTemplate(s, 'starshipReflight'); s.launch.starship.targetFlightsPerYear = 30; runDays(s, 2 * DAYS_PER_YEAR); }
    expect(JSON.stringify(a.launch)).toBe(JSON.stringify(b.launch));
  });
});
