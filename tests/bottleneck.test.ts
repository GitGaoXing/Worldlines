// 瓶颈读数说真话：资金压力 = 各投资线想花的 / 预算能给的；没有资源在卡时说出门槛在等什么。
import { describe, expect, it } from 'vitest';
import { PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS } from '../src/data/balance';
import { analyzeBottleneck, phaseWait, PHASE_WAIT_LABELS } from '../src/sim/bottleneck';
import { CAPEX_LINES, stepEconomy } from '../src/sim/economy';
import { answerDefaultsPolicy } from '../src/sim/policy';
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

describe('门槛在等什么', () => {
  it('复飞和加注都完成以后，在等的是在轨算力（产线或造星）', () => {
    const s = settled();
    s.launch.starship.maxShipReflights = PHASE1_SHIP_REFLIGHTS;
    s.launch.starship.refuelsDone = PHASE1_ORBITAL_REFUELS;
    expect(['satLine', 'satProduction']).toContain(phaseWait(s)!.key);
    s.orbital.lineCapacityPerYear = 1000; s.orbital.productionPerYear = 1000;
    expect(phaseWait(s)!.key).toBe('satProduction');
  });
  it('复飞解锁前，复飞那一项在等项目工期；解锁后在等发射节奏', () => {
    const s = settled();
    s.launch.starship.refuelsDone = PHASE1_ORBITAL_REFUELS;
    s.orbital.metrics.effectiveW = 1e12; // 在轨已达标，只剩复飞
    expect(phaseWait(s)!.key).toBe('reflightProject');
    s.launch.starship.reflightUnlocked = true;
    expect(phaseWait(s)!.key).toBe('reflightFlights');
  });
  it('阶段一以外返回 null', () => {
    const s = settled();
    s.phase.current = 2;
    expect(phaseWait(s)).toBeNull();
  });
});
