// 瓶颈读数说真话：资金压力 = 各投资线想花的 / 预算能给的；没有资源在卡时说出门槛在等什么。
import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_YEAR, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS, REFUEL_MISSION_FLIGHTS, STARSHIP_VEHICLE_TURNAROUND_DAYS,
} from '../src/data/balance';
import { analyzeBottleneck, phaseWait, PHASE_WAIT_LABELS } from '../src/sim/bottleneck';
import { CAPEX_LINES, stepEconomy } from '../src/sim/economy';
import { starshipFlightRate } from '../src/sim/launch';
import { answerDefaultsPolicy } from '../src/sim/policy';
import { projectEtaInterval } from '../src/sim/projects';
import { selectStatusBar } from '../src/sim/selectors';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';

function settled(): GameState {
  const s = createInitialState(1, { worldLine: 'reference' });
  advance(s, 60, { policy: answerDefaultsPolicy });
  return s;
}
function quietOthers(s: GameState): void {
  for (const p of [s.chips.pressure, s.ground.pressure, s.launch.pressure, s.companies.labour]) { p.demand = 0; p.supply = 1; }
}

describe('资金压力', () => {
  it('需求 = 各投资线的平滑需求之和，供给 = 日预算 B', () => {
    const s = settled();
    const bg = s.finance.budget;
    let want = 0;
    for (const k of CAPEX_LINES) want += bg.demandSmooth[k];
    expect(s.finance.pressure.demand).toBeCloseTo(want, 6);
    expect(s.finance.pressure.supply).toBeCloseTo(bg.dailyUsd, 6);
  });
  it('预算有余量时利用率 < 1，不读成瓶颈；没有资源在卡时给出门槛在等什么', () => {
    const s = settled();
    quietOthers(s);
    const a = analyzeBottleneck(s).group;
    expect(s.finance.pressure.demand).toBeLessThan(s.finance.pressure.supply);
    expect(a.isBinding).toBe(false);
    expect(a.waiting).not.toBeNull();
    expect(Object.keys(PHASE_WAIT_LABELS)).toContain(a.waiting!.key);
    const bar = selectStatusBar(s);
    expect(bar.bottleneck.isBinding).toBe(false);
    expect(bar.bottleneck.waitingLabel).toBe(a.waiting!.label);
  });
  it('想花的超过预算能给的：资金读成正在卡，waiting 为 null', () => {
    const s = settled();
    const B = s.finance.budget.dailyUsd;
    s.finance.budget.demandSmooth.ground = 5 * B;
    stepEconomy(s);
    quietOthers(s);
    const a = analyzeBottleneck(s).group;
    expect(a.binding).toBe('cash');
    expect(a.isBinding).toBe(true);
    expect(a.waiting).toBeNull();
    expect(selectStatusBar(s).bottleneck.waitingLabel).toBeNull();
  });
});

describe('还没接入的一环', () => {
  it('人手在 M2 只有占位：读数标成 modeled = false，其余四环是 true', () => {
    const r = analyzeBottleneck(settled()).group.readings;
    expect(r.filter((x) => !x.modeled).map((x) => x.key)).toEqual(['labour']);
    expect(r.find((x) => x.key === 'labour')).toMatchObject({ demand: 0, supply: 0, utilization: 0 });
  });
});

describe('门槛在等什么', () => {
  it('复飞和加注都完成以后，在等的是在轨算力（产线或造星）', () => {
    const s = settled();
    s.launch.starship.maxShipReflights = PHASE1_SHIP_REFLIGHTS;
    s.launch.starship.refuelsDone = PHASE1_ORBITAL_REFUELS;
    expect(['satLine', 'satProduction']).toContain(phaseWait(s)!.key);
    s.orbital.lineCapacityPerYear = 1000; s.orbital.productionPerYear = 1000;
    expect(phaseWait(s)!.key).toBe('satProduction');
  });
  it('产线还在建时：按在建产能造够门槛比工期久，读成造星速度；产线够大才读成产线工期', () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    s.launch.starship.maxShipReflights = PHASE1_SHIP_REFLIGHTS;
    s.launch.starship.refuelsDone = PHASE1_ORBITAL_REFUELS;
    const line = s.projects.list.find((p) => p.template === 'satelliteLine' && p.status === 'active')!;
    expect(line).toBeDefined();
    expect(s.orbital.lineCapacityPerYear).toBe(0);
    // 开局在建的是 200 颗/年的线：造够 1 GW 要几十年，等的是产能
    const small = phaseWait(s)!;
    expect(small.key).toBe('satProduction');
    expect(small.daysLeft).toBeGreaterThan(10 * DAYS_PER_YEAR);
    // 同一条线如果规模足够大，造星只要几个月，等的就是工期
    line.size = 1e6;
    const big = phaseWait(s)!;
    expect(big.key).toBe('satLine');
    expect(big.daysLeft).toBeLessThan(3 * DAYS_PER_YEAR);
  });
  it('复飞解锁前：研制剩的工期和后面十次复飞哪段久读哪段；解锁后只剩发射节奏', () => {
    const s = settled();
    s.launch.starship.refuelsDone = PHASE1_ORBITAL_REFUELS;
    s.orbital.metrics.effectiveW = 1e12; // 在轨已达标，只剩复飞
    const proj = s.projects.list.find((p) => p.template === 'starshipReflight' && p.status === 'active')!;
    const etaDays = projectEtaInterval(s, proj).mid - s.day;
    const flightDays = (n: number): number => n * Math.max(STARSHIP_VEHICLE_TURNAROUND_DAYS, DAYS_PER_YEAR / starshipFlightRate(s));
    // 开局的计划节奏下，十次复飞比研制剩的工期久：等的是发射节奏
    expect(flightDays(PHASE1_SHIP_REFLIGHTS)).toBeGreaterThan(etaDays);
    const slow = phaseWait(s)!;
    expect(slow.key).toBe('reflightFlights');
    expect(slow.daysLeft).toBeCloseTo(etaDays + flightDays(PHASE1_SHIP_REFLIGHTS), 6);
    // 只差最后一次复飞时，剩下的主要是研制
    s.launch.starship.maxShipReflights = PHASE1_SHIP_REFLIGHTS - 1;
    expect(flightDays(1)).toBeLessThan(etaDays);
    expect(phaseWait(s)!.key).toBe('reflightProject');
    s.launch.starship.reflightUnlocked = true;
    const after = phaseWait(s)!;
    expect(after.key).toBe('reflightFlights');
    expect(after.daysLeft).toBeCloseTo(flightDays(1), 6);
  });
  it('加注同理：研制剩的工期比两次演示飞行久读成研制，解锁后读成演示飞行', () => {
    const s = settled();
    s.launch.starship.maxShipReflights = PHASE1_SHIP_REFLIGHTS;
    s.orbital.metrics.effectiveW = 1e12; // 只剩加注
    const proj = s.projects.list.find((p) => p.template === 'orbitalRefueling' && p.status === 'active')!;
    const etaDays = projectEtaInterval(s, proj).mid - s.day;
    const demo = REFUEL_MISSION_FLIGHTS * DAYS_PER_YEAR / starshipFlightRate(s);
    expect(phaseWait(s)!.key).toBe(etaDays > demo ? 'refuelProject' : 'refuelDemo');
    expect(phaseWait(s)!.daysLeft).toBeCloseTo(etaDays + demo, 6);
    s.launch.starship.refuelUnlocked = true;
    expect(phaseWait(s)!.key).toBe('refuelDemo');
    expect(phaseWait(s)!.daysLeft).toBeCloseTo(demo, 6);
  });
  it('在建的产线并入估计：小线在产、大线在建时，按大线完工后的产能估，不按小线估成几十年', () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    s.launch.starship.maxShipReflights = PHASE1_SHIP_REFLIGHTS;
    s.launch.starship.refuelsDone = PHASE1_ORBITAL_REFUELS;
    const line = s.projects.list.find((p) => p.template === 'satelliteLine' && p.status === 'active')!;
    const etaDays = projectEtaInterval(s, line).mid - s.day;
    // 已有 200 颗/年在产（年产目标跟着产能），在建的那条改成 3,600 颗/年
    s.orbital.lineCapacityPerYear = 200; s.orbital.productionPerYear = 200;
    line.size = 3600;
    const w = phaseWait(s)!;
    expect(w.key).toBe('satProduction');
    expect(w.daysLeft).toBeGreaterThan(etaDays);
    expect(w.daysLeft).toBeLessThan(etaDays + 2 * DAYS_PER_YEAR);
    // 年产目标被玩家压在产能以下时不跟着涨：还是按 100 颗/年估
    s.orbital.productionPerYear = 100;
    expect(phaseWait(s)!.daysLeft).toBeGreaterThan(10 * DAYS_PER_YEAR);
    // 年产目标是 0：造不出来，读成造星速度
    s.orbital.productionPerYear = 0;
    expect(phaseWait(s)!.key).toBe('satProduction');
  });
  it('阶段一到三以外返回 null（阶段二、三的估计见 m4-fix-g2.test.ts）', () => {
    const s = settled();
    s.phase.current = 4;
    expect(phaseWait(s)).toBeNull();
  });
});
