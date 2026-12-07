import { describe, expect, it } from 'vitest';
import {
  CHIP_OVER_QUOTA_MAX_SHARE, CHIP_OVER_QUOTA_PREMIUM, CHIP_QUOTA_GROWTH_PER_YEAR, DAYS_PER_YEAR, GRID_QUEUE_POWERCAP_FACTOR,
  GRID_QUEUE_SPREAD, TERAFAB_RAMP_DAYS, TERAFAB_TESLA_SHARE, TERAFAB_UNIT_COST_SHARE, TERAFAB_YIELD_START, type ProjectTemplateId,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { createInitialState, cloneState, type GameState } from '../src/sim/state';
import { chipPriceStartUsdPerW, chipQuotaStartWPerYear, stepChips, takeChips, terafabCapacityWPerYear } from '../src/sim/chips';
import { selfPowerCapWPerYear, siteEffectiveW, stepGround } from '../src/sim/ground';
import { applyAction } from '../src/sim/actions';
import type { Project } from '../src/sim/projects';

const SEED = 4242;
const fresh = (): GameState => createInitialState(SEED, { worldLine: 'reference' });

/** 手工放一个当天完工的项目进 projects.list 和 completedToday。 */
function completeProject(s: GameState, template: ProjectTemplateId, size: number, powerSource: 'grid' | 'self' | null): Project {
  const p = {
    id: `t${s.projects.list.length + 100}`, template, label: template, unit: 'grok', size, powerSource, status: 'done',
    startDay: 0, plannedDays: 100, slip: 1, trueDays: 100, workDays: 100, funding: 2, costUsd: 0, spentUsd: 0, doneDay: s.day,
    commitment: null, milestoneAsked: true,
  } as unknown as Project;
  s.projects.list.push(p);
  s.projects.completedToday.push(p.id);
  return p;
}

/** 只推进自己的模块：清发件箱、芯片、地面，day + 1。 */
function stepOwn(s: GameState, n: number): void {
  for (let i = 0; i < n; i++) {
    stepChips(s);
    stepGround(s);
    s.projects.completedToday.length = 0;
    s.day++;
  }
}

describe('芯片：外购到货', () => {
  it('第 0 天按配额到货，按单价付钱，到货能效 = H100 × 10^eff', () => {
    const s = fresh();
    const before = s.finance.books.today.chips;
    stepChips(s);
    const paid = s.finance.books.today.chips - before;
    const want = chipQuotaStartWPerYear() / DAYS_PER_YEAR;
    expect(s.chips.quotaWPerYear).toBeCloseTo(chipQuotaStartWPerYear(), 0);
    expect(s.chips.deliveredTodayW).toBeCloseTo((want * paid) / (want * chipPriceStartUsdPerW()), 3);
    expect(paid).toBeGreaterThan(0);
    expect(s.chips.flopsPerJ).toBeCloseTo(START.engineering.chipEfficiencyH100.value * Math.pow(10, s.world.state.eff), 0);
  });

  it('钱不够按比例少到货；没钱一瓦不到', () => {
    const s = fresh();
    const cost = (chipQuotaStartWPerYear() * chipPriceStartUsdPerW()) / DAYS_PER_YEAR;
    s.finance.pools.spacex = cost / 2;
    stepChips(s);
    expect(s.finance.pools.spacex).toBeGreaterThanOrEqual(0);
    expect(s.chips.deliveredTodayW).toBeLessThanOrEqual(chipQuotaStartWPerYear() / DAYS_PER_YEAR / 2 + 1e-6);
    s.finance.pools.spacex = 0;
    stepChips(s);
    expect(s.chips.deliveredTodayW).toBe(0);
  });

  it('配额每年乘增长倍数；超配额部分加价，最多多拿配额的一定比例', () => {
    const s = fresh();
    s.day = DAYS_PER_YEAR;
    stepChips(s);
    expect(s.chips.quotaWPerYear).toBeCloseTo(chipQuotaStartWPerYear() * CHIP_QUOTA_GROWTH_PER_YEAR, 0);
    const t = fresh();
    applyAction(t, { type: 'setChipOrders', wattsPerYear: chipQuotaStartWPerYear() * 10, split: { ground: 1, orbital: 0 } });
    const before = t.finance.books.today.chips;
    stepChips(t);
    const paid = t.finance.books.today.chips - before;
    const q = chipQuotaStartWPerYear();
    const fullCost = ((q + q * CHIP_OVER_QUOTA_MAX_SHARE * CHIP_OVER_QUOTA_PREMIUM) * chipPriceStartUsdPerW()) / DAYS_PER_YEAR;
    const fullW = (q * (1 + CHIP_OVER_QUOTA_MAX_SHARE)) / DAYS_PER_YEAR;
    expect(t.chips.deliveredTodayW).toBeCloseTo((fullW * paid) / fullCost, 3);
    expect(t.chips.deliveredTodayW).toBeLessThanOrEqual(fullW * (1 + 1e-12));
  });

  it('库存能效按瓦数加权', () => {
    const s = fresh();
    s.chips.inventoryW = 100; s.chips.inventoryFlopsPerJ = 1e12;
    s.signals.fpwPublic = START.engineering.chipEfficiencyH100.value * 10; // 新到货能效 = H100 × 10（M5 P5 W-22：读公开的每瓦算力，不读 world.state.eff）
    s.finance.pools.spacex = 1e15;
    stepChips(s);
    const w = s.chips.deliveredTodayW;
    expect(w).toBeGreaterThan(0);
    expect(s.chips.inventoryFlopsPerJ).toBeCloseTo((100 * 1e12 + w * START.engineering.chipEfficiencyH100.value * 10) / (100 + w), -3);
  });
});

describe('芯片：takeChips 的预留', () => {
  it('在轨份额为 0 时在轨一瓦也领不到', () => {
    const s = fresh();
    s.finance.pools.spacex = 1e15;
    stepChips(s); stepChips(s);
    expect(s.chips.inventoryW).toBeGreaterThan(0);
    expect(takeChips(s, 'orbital', 1e12)).toBe(0);
    expect(takeChips(s, 'ground', 1e12)).toBeGreaterThan(0);
  });

  it('份额各半时，地面先贪心地领，在轨照样领到自己那一半', () => {
    const s = fresh();
    s.finance.pools.spacex = 1e15;
    applyAction(s, { type: 'setChipOrders', wattsPerYear: s.chips.orderWPerYear, split: { ground: 0.5, orbital: 0.5 } });
    let orbitalGot = 0, delivered = 0;
    for (let d = 0; d < 10; d++) {
      stepChips(s);
      delivered += s.chips.deliveredTodayW;
      takeChips(s, 'ground', 1e15);
      orbitalGot += takeChips(s, 'orbital', 1e15);
    }
    expect(delivered).toBeGreaterThan(0);
    expect(orbitalGot).toBeCloseTo(delivered / 2, 0);
    // 反过来在轨先领，地面也不会被饿死。
    let groundGot = 0, del2 = 0;
    for (let d = 0; d < 10; d++) {
      stepChips(s);
      del2 += s.chips.deliveredTodayW;
      takeChips(s, 'orbital', 1e15);
      groundGot += takeChips(s, 'ground', 1e15);
    }
    expect(groundGot).toBeCloseTo(del2 / 2, 0);
  });

  it('改 split 时预留清零；领到的不超过库存，库存不为负', () => {
    const s = fresh();
    s.finance.pools.spacex = 1e15;
    applyAction(s, { type: 'setChipOrders', wattsPerYear: s.chips.orderWPerYear, split: { ground: 0.5, orbital: 0.5 } });
    stepChips(s);
    expect(s.chips.reserved.orbital).toBeGreaterThan(0);
    applyAction(s, { type: 'setChipOrders', wattsPerYear: s.chips.orderWPerYear, split: { ground: 1, orbital: 0 } });
    expect(s.chips.reserved.orbital).toBe(0);
    expect(takeChips(s, 'orbital', 1e15)).toBe(0);
    const inv = s.chips.inventoryW;
    expect(takeChips(s, 'ground', 1e15)).toBeCloseTo(inv, 6);
    expect(s.chips.inventoryW).toBe(0);
  });
});

describe('芯片：Terafab', () => {
  it('完工投产：产能由一期投资折算，良率爬坡，出资两家拆分，自产芯片进库存', () => {
    const s = fresh();
    s.finance.pools.spacex = 1e13; s.finance.pools.tesla = 1e13;
    applyAction(s, { type: 'setChipOrders', wattsPerYear: 0, split: { ground: 1, orbital: 0 } });
    completeProject(s, 'terafab', 1, null);
    const tesla0 = s.finance.books.year.chips;
    const teslaCash0 = s.finance.pools.tesla, spacexCash0 = s.finance.pools.spacex;
    stepChips(s);
    const tf = s.chips.terafab;
    expect(tf.built).toBe(true);
    expect(tf.capacityWPerYear).toBeCloseTo(START.tesla.terafabPhaseOneInvestment.value / chipPriceStartUsdPerW(), 0);
    expect(tf.capacityWPerYear).toBeCloseTo(terafabCapacityWPerYear(), 6);
    expect(tf.yieldFactor).toBeCloseTo(TERAFAB_YIELD_START, 12);
    const out = (tf.capacityWPerYear * TERAFAB_YIELD_START) / DAYS_PER_YEAR;
    expect(s.chips.deliveredTodayW).toBeCloseTo(out, 3);
    const cost = out * chipPriceStartUsdPerW() * TERAFAB_UNIT_COST_SHARE;
    // SpaceX 付全部成本（自己那份 + 买下 Tesla 那份），Tesla 付自己那份、再收回买断款：现金净额 0。
    expect(spacexCash0 - s.finance.pools.spacex).toBeCloseTo(cost, 0);
    expect(teslaCash0 - s.finance.pools.tesla).toBeCloseTo(0, 0);
    expect(s.finance.books.year.chips - tesla0).toBeCloseTo(cost * (1 + TERAFAB_TESLA_SHARE), 0);
    // 一年后满良率
    s.day += TERAFAB_RAMP_DAYS;
    stepChips(s);
    expect(s.chips.terafab.yieldFactor).toBe(1);
  });
});

describe('地面机房', () => {
  it('并网机房进排队，排队时长隐藏且在区间内，到期接通；电力封顶时排得更久', () => {
    const s = fresh();
    const a = cloneState(s);
    completeProject(s, 'groundDataCenter', 5e8, 'grid');
    stepGround(s);
    const site = s.ground.sites[s.ground.sites.length - 1];
    expect(site.status).toBe('queued');
    expect(site.gridW + site.selfPowerW).toBe(0);
    expect(site.queuedGridW).toBe(5e8);
    const med = START.world.gridQueueMedianYears.value;
    const wait = site.gridReadyDay! - s.day;
    expect(wait).toBeGreaterThan(med * GRID_QUEUE_SPREAD[0] * DAYS_PER_YEAR * 0.3);
    expect(wait).toBeLessThan(med * GRID_QUEUE_SPREAD[1] * DAYS_PER_YEAR * 3);
    // 日志里不出现接通日
    expect(s.events.log.some((e) => e.text.includes(String(site.gridReadyDay)))).toBe(false);
    // 同一个随机流状态，电力封顶时排队 × 系数（M4-M：并网排队读季度市场快照里的电力封顶）
    a.markets.snapshot.powerCapBinds = true;
    completeProject(a, 'groundDataCenter', 5e8, 'grid');
    stepGround(a);
    const siteA = a.ground.sites[a.ground.sites.length - 1];
    expect((siteA.gridReadyDay! - a.day) / wait).toBeCloseTo(GRID_QUEUE_POWERCAP_FACTOR, 2);
    // 到期接通
    s.projects.completedToday.length = 0;
    s.day = site.gridReadyDay!;
    stepGround(s);
    expect(site.status).toBe('online');
    expect(site.gridW).toBe(5e8);
  });

  it('自供电机房不排队，但自建电源受年额度限流，之后逐日接通', () => {
    const s = fresh();
    s.ground.selfPowerBudgetW = 2e8;
    completeProject(s, 'groundDataCenter', 1e9, 'self');
    stepGround(s);
    const site = s.ground.sites[s.ground.sites.length - 1];
    const perDay = selfPowerCapWPerYear(s.day) / DAYS_PER_YEAR;
    expect(site.gridReadyDay).toBeNull();
    expect(site.selfPowerW).toBeCloseTo(2e8 + perDay, 0);
    expect(site.pendingSelfPowerW).toBeCloseTo(1e9 - 2e8 - perDay, 0);
    expect(site.status).toBe('online');
    stepOwn(s, 30);
    expect(site.selfPowerW).toBeGreaterThan(2e8 + 25 * perDay);
    expect(site.selfPowerW + site.pendingSelfPowerW).toBeCloseTo(1e9, 0);
  });

  it('自建电源项目分给最缺电的机房（排队中的电网不算有电）', () => {
    const s = fresh();
    completeProject(s, 'groundDataCenter', 3e8, 'grid');
    completeProject(s, 'groundDataCenter', 8e8, 'grid');
    stepGround(s);
    s.projects.completedToday.length = 0;
    const big = s.ground.sites[s.ground.sites.length - 1];
    const small = s.ground.sites[s.ground.sites.length - 2];
    completeProject(s, 'selfPower', 9e8, null);
    s.ground.selfPowerBudgetW = 1e10;
    stepGround(s);
    expect(big.selfPowerW).toBeCloseTo(8e8, 0);
    expect(small.selfPowerW).toBeCloseTo(1e8, 0);
  });

  it('装芯片：按瓦数加权能效，不超过 min(设计功率, 供电)', () => {
    const s = fresh();
    s.ground.selfPowerBudgetW = 1e10;
    completeProject(s, 'groundDataCenter', 1e8, 'self');
    s.chips.inventoryW = 5e7; s.chips.inventoryFlopsPerJ = 2e12;
    stepGround(s);
    const site = s.ground.sites[s.ground.sites.length - 1];
    expect(site.chipW).toBeCloseTo(5e7, 0);
    expect(site.flopsPerJ).toBeCloseTo(2e12, 0);
    s.chips.inventoryW = 1e9; s.chips.inventoryFlopsPerJ = 4e12;
    s.projects.completedToday.length = 0;
    stepGround(s);
    expect(site.chipW).toBeCloseTo(1e8, 0);
    expect(site.flopsPerJ).toBeCloseTo(3e12, 0);
    expect(siteEffectiveW(site)).toBeCloseTo(1e8, 0);
    expect(s.ground.metrics.effectiveW).toBeCloseTo(START.spacex.computePower.value + 1e8, 0);
  });

  it('电力压力：开局不卡；建了排队的机房以后卡住', () => {
    const s = fresh();
    stepGround(s);
    expect(s.ground.pressure.demand / s.ground.pressure.supply).toBeLessThan(0.9);
    completeProject(s, 'groundDataCenter', 5e9, 'grid');
    stepGround(s);
    expect(s.ground.pressure.demand / s.ground.pressure.supply).toBeGreaterThan(1);
  });
});

describe('芯片与地面合起来', () => {
  it('确定性：同种子两次结果逐位相同', () => {
    const run = (): string => {
      const s = fresh();
      completeProject(s, 'groundDataCenter', 1e9, 'grid');
      completeProject(s, 'groundDataCenter', 1e9, 'self');
      stepOwn(s, 400);
      return JSON.stringify([s.chips, s.ground, s.rng]);
    };
    expect(run()).toBe(run());
  });
});

describe('地面：新增机房的电费', () => {
  it('开局不记；有效功率超出开局值的部分按 START 的每瓦年电费记 SpaceX 的经营成本', () => {
    const s = fresh();
    s.chips.orderWPerYear = 0;
    stepGround(s);
    expect(s.finance.books.today.opex).toBe(0);
    const x = s.ground.sites[0];
    const add = 1e9;
    x.capacityW += add; x.gridW += add; x.chipW += add;
    const cash0 = s.finance.pools.spacex;
    stepGround(s);
    const perDay = (add * START.world.dataCenterEnergyCostPerWattYear.value) / DAYS_PER_YEAR;
    expect(s.finance.books.today.opex).toBeCloseTo(perDay, 3);
    expect(cash0 - s.finance.pools.spacex).toBeCloseTo(perDay, 3);
  });
});
