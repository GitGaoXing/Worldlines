import { describe, expect, it, vi } from 'vitest';

// 在轨的单元测试只验证 orbital 自己的逻辑：资本计划的额度换成“只看现金”。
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
import { DAYS_PER_YEAR, FCC_WARN_LEAD_DAYS, SAT_BUS_LEARNING_RATE, SAT_DEGRADATION_PER_YEAR } from '../src/data/balance';
import { createInitialState, type GameState } from '../src/sim/state';
import {
  ai1Breakdown, currentSatTech, manifestCount, manifestKg, satBusCostUsd, satBusFirstCostPerKg, satBusFirstCostPerW,
  satSpec, satsToGroundParity, stepOrbital,
} from '../src/sim/orbital';
import { stepLaunch } from '../src/sim/launch';
import { isoToDay } from '../src/sim/calendar';

const SEED = 31337;
const newState = (seed = SEED): GameState => createInitialState(seed, { worldLine: 'reference' });
const CHIP_W = (s: GameState): number => satSpec(s.orbital.design, currentSatTech(s)).chipW;

/** 两条质量守恒不变量（与 invariants.ts 同式同容差）。 */
function expectMassConserved(s: GameState): void {
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  const L = s.launch.cum;
  let inOrbit = 0;
  for (const k of s.orbital.cohorts) inOrbit += k.count * k.spec.massKg;
  expect(near(s.orbital.cumBuiltKg, manifestKg(s.orbital) + L.deliveredKg.orbitalCompute + L.lostKg.orbitalCompute)).toBe(true);
  expect(near(L.deliveredKg.orbitalCompute, inOrbit + s.orbital.cumRemovedKg)).toBe(true);
}

/** 给在轨卫星：芯片份额全给在轨，库存加足。 */
function giveChips(s: GameState, w: number): void {
  s.chips.split = { ground: 0, orbital: 1 };
  s.chips.inventoryW += w;
}

function giveLine(s: GameState, perYear: number): void {
  const p = s.projects.list.find((x) => x.template === 'satelliteLine')!;
  p.size = perYear; p.status = 'done'; p.doneDay = s.day;
  s.projects.completedToday.push(p.id);
}

function runDays(s: GameState, n: number, withLaunch = false): void {
  for (let i = 0; i < n; i++) {
    if (withLaunch) stepLaunch(s);
    stepOrbital(s);
    s.projects.completedToday.length = 0;
    s.day++;
  }
}

describe('平台成本（Wright 定律，2.5）', () => {
  it('第一颗的每瓦平台成本由“在轨造价是地面的 4 倍”反推，约 114 美元/W，一颗 AI1 约 2,000 万美元', () => {
    const perW = satBusFirstCostPerW();
    expect(perW).toBeGreaterThan(110);
    expect(perW).toBeLessThan(118);
    const ai1 = ai1Breakdown();
    expect(satBusCostUsd(ai1.massKg, 1)).toBeCloseTo(perW * START.spacex.ai1AvgComputePower.value, -3);
    expect(satBusCostUsd(ai1.massKg, 1)).toBeGreaterThan(1.8e7);
    expect(satBusCostUsd(ai1.massKg, 1)).toBeLessThan(2.2e7);
  });
  it('累计产量每翻一倍，单颗平台成本降 SAT_BUS_LEARNING_RATE', () => {
    const c1 = satBusCostUsd(1000, 1), c2 = satBusCostUsd(1000, 2), c64 = satBusCostUsd(1000, 64);
    expect(c2 / c1).toBeCloseTo(1 - SAT_BUS_LEARNING_RATE, 12);
    expect(c64 / c1).toBeCloseTo((1 - SAT_BUS_LEARNING_RATE) ** 6, 12);
    expect(satBusCostUsd(1000, 1)).toBeCloseTo(satBusFirstCostPerKg() * 1000, 6);
  });
  it('自检：入轨 200 美元/kg 时，在轨每瓦造价与地面持平所需的累计造星数在 300–3,000 颗之间', () => {
    const n = satsToGroundParity(START.world.suncatcherBreakevenLaunchCost.value);
    expect(n).toBeGreaterThan(300);
    expect(n).toBeLessThan(3000);
    // 入轨成本高到摊销就超过地面时永远到不了
    expect(satsToGroundParity(1e6)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('产线与造星', () => {
  it('产线能力为 0 时不造星（芯片和钱都够也不造）', () => {
    const s = newState();
    s.orbital.productionPerYear = 500;
    giveChips(s, 1e9);
    runDays(s, 60);
    expect(s.orbital.satsBuilt).toBe(0);
    expect(manifestCount(s.orbital)).toBe(0);
  });

  it('第一条产线完工：产能加上规模，年产目标跟到上限；芯片和平台成本都到位时按节奏造', () => {
    const s = newState();
    giveChips(s, 1e10);
    giveLine(s, 200);
    const cash0 = s.finance.pools.spacex, chips0 = s.chips.inventoryW;
    runDays(s, DAYS_PER_YEAR);
    const o = s.orbital;
    expect(o.lineCapacityPerYear).toBe(200);
    expect(o.productionPerYear).toBe(200);
    expect(o.satsBuilt).toBeGreaterThanOrEqual(198);
    expect(o.satsBuilt).toBeLessThanOrEqual(200);
    expect(manifestCount(o)).toBe(o.satsBuilt);
    expect(o.manifest.length).toBe(1); // 同结构合并
    expect(chips0 - s.chips.inventoryW).toBeCloseTo(o.satsBuilt * CHIP_W(s), 0);
    // 平台总花费 = Σ c(n)，第一颗约 2,000 万美元，之后按学习曲线下降
    let bus = 0;
    for (let n = 1; n <= o.satsBuilt; n++) bus += satBusCostUsd(o.design.massKg, n);
    expect(cash0 - s.finance.pools.spacex).toBeCloseTo(bus, -2);
    expect(o.cumBuiltKg).toBeCloseTo(o.satsBuilt * o.design.massKg, 3);
    expect(s.events.log.some((l) => l.text.includes('卫星产线扩产'))).toBe(true);
    expectMassConserved(s);
  });

  it('玩家调低过年产目标，新产线完工时不覆盖', () => {
    const s = newState();
    giveLine(s, 200);
    runDays(s, 1);
    s.orbital.productionPerYear = 50;
    const p2 = { ...s.projects.list.find((x) => x.template === 'satelliteLine')!, id: 'pL2', size: 300 };
    s.projects.list.push(p2);
    s.projects.completedToday.push('pL2');
    runDays(s, 1);
    expect(s.orbital.lineCapacityPerYear).toBe(500);
    expect(s.orbital.productionPerYear).toBe(50);
  });

  it('芯片不够：凑不齐一颗时领到的芯片记在“已备料”，补齐后接着造，芯片不丢', () => {
    const s = newState();
    const need = CHIP_W(s);
    giveLine(s, 364); // 每天 1 颗
    giveChips(s, need * 0.4);
    runDays(s, 3);
    expect(s.orbital.satsBuilt).toBe(0);
    expect(s.orbital.stagedChipW).toBeCloseTo(need * 0.4, 6);
    expect(s.chips.inventoryW).toBeCloseTo(0, 6);
    giveChips(s, need * 0.6);
    runDays(s, 1);
    expect(s.orbital.satsBuilt).toBe(1);
    expect(s.orbital.stagedChipW).toBeCloseTo(0, 6);
  });

  it('平台的钱不够：芯片留在已备料、不造；钱到了用备料造', () => {
    const s = newState();
    const need = CHIP_W(s);
    giveLine(s, 364);
    giveChips(s, need * 5);
    s.finance.pools.spacex = 0;
    runDays(s, 5);
    expect(s.orbital.satsBuilt).toBe(0);
    expect(s.orbital.stagedChipW).toBeCloseTo(need, 6);
    expect(s.chips.inventoryW).toBeCloseTo(need * 4, 6);
    // 停工期间不攒补造量
    expect(s.orbital.buildProgress).toBeLessThanOrEqual(1);
    s.finance.pools.spacex = 1e12;
    runDays(s, 1);
    expect(s.orbital.satsBuilt).toBeGreaterThanOrEqual(1);
    expect(s.orbital.satsBuilt).toBeLessThanOrEqual(2);
    expect(s.chips.inventoryW + s.orbital.stagedChipW + s.orbital.satsBuilt * need).toBeCloseTo(need * 5, 3);
  });
});

describe('入轨记账与质量守恒', () => {
  function readyState(seed: number): GameState {
    const s = newState(seed);
    giveChips(s, 1e10);
    giveLine(s, 364 * 4); // 每天 4 颗
    runDays(s, 30);
    expectMassConserved(s);
    return s;
  }

  it('造：只进清单，守恒', () => {
    const s = readyState(1);
    expect(s.orbital.satsBuilt).toBeGreaterThan(100);
    expect(s.orbital.cohorts.length).toBe(0);
    expectMassConserved(s);
  });

  it('发射成功：从清单头部取出、并入在轨批次；metrics 与批次一致', () => {
    const s = readyState(2);
    s.launch.manifest = { orbitalCompute: 1, starlink: 0 };
    s.launch.starship.riskMult = 0; s.launch.starship.riskFlightsLeft = 1000;
    s.launch.starship.reflightUnlocked = true; s.launch.starship.targetFlightsPerYear = 17;
    runDays(s, 120, true);
    expectMassConserved(s);
    expect(s.launch.cum.deliveredKg.orbitalCompute).toBeGreaterThan(0);
    expect(s.orbital.cohorts.length).toBeGreaterThanOrEqual(1);
    const m = s.orbital.metrics;
    expect(m.effectiveW).toBeLessThanOrEqual(Math.min(m.powerW, m.heatW, m.chipW) * (1 + 1e-12));
    expect(m.effectiveW).toBeGreaterThan(0);
    expect(m.flops).toBeGreaterThan(0);
    expect(s.events.log.some((l) => l.text.includes('第一批算力卫星入轨'))).toBe(true);
  });

  it('发射失败：卫星从清单移除，记在发射损失，不进在轨也不进移除量', () => {
    const s = readyState(3);
    s.launch.manifest = { orbitalCompute: 1, starlink: 0 };
    s.launch.starship.riskMult = 1e9; s.launch.starship.riskFlightsLeft = 1;
    const before = manifestKg(s.orbital);
    stepLaunch(s);
    stepOrbital(s);
    expect(s.launch.cum.lostKg.orbitalCompute).toBeGreaterThan(0);
    expect(s.orbital.cohorts.length).toBe(0);
    expect(s.orbital.cumRemovedKg).toBe(0);
    expect(manifestKg(s.orbital)).toBeLessThan(before + s.orbital.design.massKg * 5);
    expectMassConserved(s);
  });

  it('退化：在轨颗数按年率减少，减少的质量记进 cumRemovedKg', () => {
    const s = readyState(4);
    s.launch.manifest = { orbitalCompute: 1, starlink: 0 };
    s.launch.starship.riskMult = 0; s.launch.starship.riskFlightsLeft = 1000;
    runDays(s, 2, true);
    s.orbital.lineCapacityPerYear = 0; // 停产，只看退化
    s.launch.starship.targetFlightsPerYear = 0;
    const n0 = s.orbital.metrics.satellites;
    expect(n0).toBeGreaterThan(0);
    runDays(s, DAYS_PER_YEAR);
    expect(s.orbital.metrics.satellites / n0).toBeCloseTo((1 - SAT_DEGRADATION_PER_YEAR / DAYS_PER_YEAR) ** DAYS_PER_YEAR, 9);
    expect(s.orbital.cumRemovedKg).toBeGreaterThan(0);
    expectMassConserved(s);
  });
});

describe('提醒与期限', () => {
  it('有卫星在等发射而算力卫星份额为 0：记一条提醒，不每天重复', () => {
    const s = newState();
    giveChips(s, 1e10);
    giveLine(s, 364);
    runDays(s, 30);
    const n = s.events.log.filter((l) => l.text.includes('运力份额是 0')).length;
    expect(n).toBe(1);
  });
  it('FCC 首星期限前一年还没有卫星在轨：记提醒', () => {
    const s = newState();
    s.day = isoToDay(START.spacex.fccFirstSatelliteDeadline.value) - FCC_WARN_LEAD_DAYS;
    stepOrbital(s);
    expect(s.events.log.some((l) => l.text.includes('FCC 期限提醒'))).toBe(true);
  });
});

describe('确定性', () => {
  it('同一种子两次结果逐位相同', () => {
    const a = newState(5), b = newState(5);
    for (const s of [a, b]) {
      giveChips(s, 1e10); giveLine(s, 1000);
      s.launch.manifest = { orbitalCompute: 0.8, starlink: 0.2 };
      s.launch.starship.reflightUnlocked = true; s.launch.starship.targetFlightsPerYear = 20;
      runDays(s, DAYS_PER_YEAR, true);
      expectMassConserved(s);
    }
    expect(JSON.stringify(a.orbital)).toBe(JSON.stringify(b.orbital));
  });
});
