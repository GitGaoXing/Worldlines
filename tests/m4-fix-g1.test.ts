// M4 修复 G1：Starlink 的需求上限（R-30）、阶段二起的芯片订单与“库存满先停外购”（R-31）、训练影子价不随落后变大（R-32）。
// 节奏的整体验收由 `npx tsx tools/simulate.ts 20 1 --check`（两条世界线）和 `npm run backtest`（与修前逐字相同）做，这里做机制测试。
import { describe, expect, it } from 'vitest';
import {
  CHIP_INVENTORY_MAX_DAYS, CHIP_OVER_QUOTA_MAX_SHARE, CHIP_RESERVE_HOLD_DAYS, CHIP_RESERVE_MAX_LINE_SHARE, DAYS_PER_YEAR, OPTIMUS_CHIP_W_PER_UNIT, POLICY_CASH_TIGHT_RATIO, SAT_MIN_SHARE, TERAFAB_RAMP_DAYS,
  TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR,
} from '../src/data/balance';
import { STANDALONE_SEED_SALT, STARLINK_BACKTEST, STARLINK_OPERATING_SATS, STARLINK_SUBSCRIBERS_TABLE } from '../src/data/backtest2019';
import { START } from '../src/data/start2027';
import {
  fitStarlinkByCount, fitStarlinkCapacity, starlinkByCountPointForecast, starlinkByCountSample, starlinkCapacityPointForecast, starlinkCapacitySample,
  starlinkCapacitySetups, type StarlinkCapacityFit, type StarlinkFit,
} from '../src/forecast/backtest';
import { applyAction, type Action } from '../src/sim/actions';
import {
  availableChipsW, chipPurchasePaused, purchaseArrivalWPerYear, purchaseCapacityWPerYear, stepChips, terafabOutputWPerYear, terafabPaused,
  terafabRunWPerYear,
} from '../src/sim/chips';
import {
  seriesValueAt, starlinkArpuAt, starlinkCapacityBps, starlinkGrowthParams, starlinkSubscriberCeiling, starlinkSubscriberStep, stepCompanies,
} from '../src/sim/companies';
import { serveUsdPerFlopsYear, spotBaseUsdPerWYear, spotUsdPerFlopsYear, trainShadowUsdPerFlopsYear } from '../src/sim/compute';
import type { FlowLine } from '../src/sim/economy';
import { answerDefaultsPolicy, DOMAIN_POLICIES } from '../src/sim/policy';
import { startProject } from '../src/sim/projects';
import { checkOptimusInvariants, optimusShortfallReason, stepOptimus } from '../src/sim/optimus';
import { marketCalibration } from '../src/sim/markets';
import { gapOOM, releasedBehindOOM } from '../src/sim/research';
import { createRng, gauss } from '../src/sim/rng';
import { selectBuildTab, selectLaunchTab } from '../src/sim/selectors';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';

const CAP = START.spacex.starlinkDemandCap.value;
const rel = (a: number, b: number): number => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);
type Series = readonly { t: number; value: number }[];

function started(seed = 2): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 直接摆进阶段二（进入日 = 今天）。 */
function toPhase2(s: GameState): void {
  s.phase.current = 2;
  s.phase.enteredDay[2] = s.day;
}

/** 只清当天账（只跑公司模块的单元测试用；同 tests/companies.test.ts）。 */
function clearToday(s: GameState): void {
  const b = s.finance.books.today;
  for (const k of Object.keys(b) as FlowLine[]) b[k] = 0;
}

// ============================================================================
// R-30 Starlink 需求上限
// ============================================================================

describe('R-30 Starlink 的用户上限 = min(容量 × k, 需求上限)', () => {
  it('需求上限是起点数据里的现实量（value / asOf / source / range），游戏的增长参数读的就是它', () => {
    const d = START.spacex.starlinkDemandCap;
    expect(d.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(d.source).toContain('https://');
    expect(d.range![0]).toBeLessThan(d.value);
    expect(d.range![1]).toBeGreaterThan(d.value);
    expect(starlinkGrowthParams().demandCap).toBe(CAP);
  });

  it('纯函数：容量小时上限 = 容量 × k；容量再大，上限也只到需求上限，逐周推进不超过它并收敛到它', () => {
    const p = starlinkGrowthParams();
    const small = START.spacex.starlinkNetworkCapacity.value;
    expect(small * p.k).toBeLessThan(CAP);
    expect(starlinkSubscriberCeiling(small, p)).toBe(small * p.k);
    const huge = (100 * CAP) / p.k;
    expect(starlinkSubscriberCeiling(huge, p)).toBe(CAP);
    let n = START.spacex.starlinkSubscribers.value, max = 0;
    for (let i = 0; i < 15 * 52; i++) { n = starlinkSubscriberStep(n, huge, p, 1 / 52); if (n > max) max = n; }
    expect(max).toBeLessThanOrEqual(CAP);
    expect(n).toBeGreaterThan(0.999 * CAP);
    // 正好在上限上不动；高于上限（比如读进来的旧状态）往上限回落，不会越推越高
    expect(starlinkSubscriberStep(CAP, huge, p, 1 / 52)).toBe(CAP);
    const over = starlinkSubscriberStep(2 * CAP, huge, p, 1);
    expect(over).toBeLessThan(2 * CAP);
    expect(over).toBeGreaterThan(CAP);
  });

  it('游戏里 V3 发得再多，订户也不超过需求上限；ARPU 跟着订户走（stepCompanies 逐日）', () => {
    const s = createInitialState(1);
    s.events.pending = null;
    s.companies.targets.starlinkSubscribers = null;
    const st = s.companies.starlink;
    const p = starlinkGrowthParams();
    st.v3Satellites = 1e7;
    expect(starlinkCapacityBps(st) * p.k).toBeGreaterThan(10 * CAP); // 只按容量的话上限是需求上限的十倍以上
    st.subscribers = 0.5 * CAP;
    let max = 0;
    for (let d = 0; d < 5 * DAYS_PER_YEAR; d++) {
      clearToday(s);
      stepCompanies(s);
      s.day++;
      if (st.subscribers > max) max = st.subscribers;
    }
    expect(max).toBeLessThanOrEqual(CAP);
    expect(st.subscribers).toBeGreaterThan(0.99 * CAP);
    expect(st.arpuUsdPerMonth).toBe(starlinkArpuAt(st.subscribers, p));
  });

  it('发射页“每次发射加多少用户上限”：远离需求上限时 = 一次的 V3 下行容量 × k，到了需求上限是 0', () => {
    const s = started(2);
    const p = starlinkGrowthParams();
    const v0 = selectLaunchTab(s).starlink;
    expect(v0.satsPerFlight).toBeGreaterThan(0);
    expect(rel(v0.subsCapPerFlight, v0.satsPerFlight * START.spacex.starlinkV3Downlink.value * p.k)).toBeLessThan(1e-9);
    expect(v0.atDemandCap).toBe(false);
    expect(v0.demandCap).toBe(CAP);
    s.companies.starlink.v3Satellites = 1e7;
    const v1 = selectLaunchTab(s).starlink;
    expect(v1.subsCapPerFlight).toBe(0);
    expect(v1.revenuePerFlightYear).toBe(0);
    // 到了需求上限：发射页改说“只加网络容量”；网络容量阶段二起才算回传带宽（orbital.backhaulCapacityBps）
    expect(v1.atDemandCap).toBe(true);
    expect(v1.addsBackhaul).toBe(false);
    toPhase2(s);
    expect(selectLaunchTab(s).starlink.addsBackhaul).toBe(true);
  });
});

describe('R-30 回测（2019 → 2026）不触需求上限：与不设上限的同式逐位相同', () => {
  const T = STARLINK_BACKTEST.target, STEP = STARLINK_BACKTEST.stepYears, SIGMA = STARLINK_BACKTEST.noiseSigmaLn;

  /** 与 forecast/backtest.projectStarlinkCapacity 同式，只是不设需求上限；同时记外推期间最大的“容量 × k”。 */
  function projectCapacityUncapped(fit: StarlinkCapacityFit, capacity: Series): { n: number; maxCeiling: number } {
    let n = fit.nLast, t = fit.tLast, maxCeiling = 0;
    while (t < T) {
      const dt = Math.min(STEP, T - t);
      if (fit.k === null) n = n * Math.exp(fit.r * dt);
      else {
        const c = seriesValueAt(capacity, t + dt / 2);
        if (c * fit.k > maxCeiling) maxCeiling = c * fit.k;
        n = starlinkSubscriberStep(n, c, { r: fit.r, k: fit.k, demandCap: Infinity }, dt);
      }
      t += dt;
    }
    return { n, maxCeiling };
  }

  /** 与 forecast/backtest.projectStarlinkByCount 同式，不设需求上限。 */
  function projectByCountUncapped(fit: StarlinkFit): { n: number; maxCeiling: number } {
    let n = fit.nLast, t = fit.tLast, maxCeiling = 0;
    while (t < T) {
      const dt = Math.min(STEP, T - t);
      if (fit.subsPerSatellite === null) n *= Math.exp(fit.r * dt);
      else {
        const c = seriesValueAt(STARLINK_OPERATING_SATS, t + dt / 2);
        if (c * fit.subsPerSatellite > maxCeiling) maxCeiling = c * fit.subsPerSatellite;
        n = starlinkSubscriberStep(n, c, { r: fit.r, k: fit.subsPerSatellite, demandCap: Infinity }, dt);
      }
      t += dt;
    }
    return { n, maxCeiling };
  }

  /** 与 starlinkCapacitySample / starlinkByCountSample 同样的噪声（同一个种子），逐条拟合后交给 project。 */
  function eachNoisyFit(n: number, seed: number, cutoff: number, visit: (i: number, noisy: { t: number; value: number }[]) => void): void {
    const rng = createRng(seed);
    const used = STARLINK_SUBSCRIBERS_TABLE.filter((p) => p.t < cutoff);
    const noisy = used.map((p) => ({ t: p.t, value: p.value }));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < used.length; j++) noisy[j].value = used[j].value * Math.exp(SIGMA * gauss(rng));
      visit(i, noisy);
    }
  }

  it('按容量（主方法与三种敏感性设定）：点估计与抽样都与不设上限的相同，外推期间的“容量 × k”都低于需求上限', () => {
    const N = 48;
    for (const setup of starlinkCapacitySetups()) {
      const pf = starlinkCapacityPointForecast(setup);
      const u = projectCapacityUncapped(pf.fit, setup.capacity);
      expect(pf.value).toBe(u.n);
      expect(u.maxCeiling).toBeLessThan(CAP);
      for (const base of [1, 2]) {
        const seed = base ^ STANDALONE_SEED_SALT.starlink;
        const got = starlinkCapacitySample(N, seed, setup);
        eachNoisyFit(N, seed, setup.cutoff, (i, noisy) => {
          const r = projectCapacityUncapped(fitStarlinkCapacity(noisy, setup.cutoff, setup.capacity), setup.capacity);
          expect(got[i]).toBe(r.n);
          expect(r.maxCeiling).toBeLessThan(CAP);
          expect(r.n).toBeLessThan(CAP);
        });
      }
    }
  });

  it('按颗数的旧方法（参考类）同样不触上限', () => {
    const N = 48;
    const pf = starlinkByCountPointForecast();
    const u = projectByCountUncapped(pf.fit);
    expect(pf.value).toBe(u.n);
    expect(u.maxCeiling).toBeLessThan(CAP);
    const seed = 1 ^ STANDALONE_SEED_SALT.starlink;
    const got = starlinkByCountSample(N, seed);
    eachNoisyFit(N, seed, STARLINK_BACKTEST.cutoff, (i, noisy) => {
      const r = projectByCountUncapped(fitStarlinkByCount(noisy, STARLINK_BACKTEST.cutoff));
      expect(got[i]).toBe(r.n);
      expect(r.maxCeiling).toBeLessThan(CAP);
      expect(r.n).toBeLessThan(CAP);
    });
  });
});

// ============================================================================
// R-31 芯片订单与库存满
// ============================================================================

describe('R-31 阶段二起的芯片订单按净需求下，不以配额为下限', () => {
  /** Terafab 的产出直接摆成 wPerYear（满良率；不经过项目）。 */
  function setTerafab(s: GameState, wPerYear: number): void {
    const tf = s.chips.terafab;
    tf.built = wPerYear > 0;
    tf.capacityWPerYear = wPerYear;
    tf.yieldFactor = 1;
  }
  /** production 域（卫星 + 芯片订单）这一天发的芯片订单，没发就是 null。 */
  function orderOf(s: GameState): number | null {
    const a = DOMAIN_POLICIES.production(s).find((x) => x.type === 'setChipOrders');
    return a !== undefined && a.type === 'setChipOrders' ? a.wattsPerYear : null;
  }

  it('钱不紧：订单 = min(外购上限, 需求 − Terafab 产出)；净需求低于配额时订单也低于配额，Terafab 够了就不外购', () => {
    const s = started(1);
    toPhase2(s);
    const c = s.chips, quota = c.quotaWPerYear;
    c.orderWPerYear = 0; // 现在的订单为 0：任何正的新订单都超过滞回
    const need = orderOf(s)!;
    // 前提：开局阶段二的需求（主要是 Optimus 的机载芯片）在配额与外购上限之间
    expect(need).toBeGreaterThan(quota);
    expect(need).toBeLessThan(purchaseCapacityWPerYear(c));
    setTerafab(s, need - 0.5 * quota); // 净需求 = 半个配额（修前订单停在配额）
    expect(rel(orderOf(s)!, 0.5 * quota)).toBeLessThan(1e-9);
    c.orderWPerYear = quota;
    setTerafab(s, 2 * need);
    expect(orderOf(s)).toBe(0);
  });

  it('钱紧：订单 = min(配额, 净需求)，同样不以配额为下限', () => {
    const s = started(1);
    toPhase2(s);
    const c = s.chips, quota = c.quotaWPerYear;
    c.orderWPerYear = 0;
    const need = orderOf(s)!;
    s.finance.pressure.demand = 2 * POLICY_CASH_TIGHT_RATIO;
    s.finance.pressure.supply = 1;
    expect(orderOf(s)).toBe(quota);
    setTerafab(s, need - 0.5 * quota);
    expect(rel(orderOf(s)!, 0.5 * quota)).toBeLessThan(1e-9);
  });

  it('阶段二地面有需求而地面份额为 0：份额改到在轨 95%、地面 5%，不等滞回（1 → 0.95 只差 0.05）', () => {
    const s = started(1);
    toPhase2(s);
    const c = s.chips, o = s.orbital;
    o.productionPerYear = 1e7; // 在轨需求远大于地面：按需求算的在轨份额取整后是 100%，再压到 95%
    o.lineCapacityPerYear = 1e7;
    c.split = { ground: 0, orbital: 1 };
    const a = DOMAIN_POLICIES.production(s).find((x) => x.type === 'setChipOrders');
    expect(a !== undefined && a.type === 'setChipOrders').toBe(true);
    if (a === undefined || a.type !== 'setChipOrders') return;
    expect(a.split.orbital).toBe(1 - SAT_MIN_SHARE);
    expect(a.split.ground).toBeGreaterThan(0);
  });
});

describe('R-31 库存满：先停外购，Terafab 照产；两边都够了才停 Terafab', () => {
  /** 阶段二、Terafab 一期今天投产（同 tests/m4-chips.test.ts 的 finishNow）。 */
  function withTerafab(): GameState {
    const s = createInitialState(1);
    s.phase.current = 2;
    const p = startProject(s, 'terafab', 1, null);
    p.status = 'done';
    p.doneDay = s.day;
    s.projects.completedToday.push(p.id);
    stepChips(s);
    s.projects.completedToday.length = 0;
    return s;
  }
  function setInventory(s: GameState, w: number): void {
    const c = s.chips;
    c.inventoryW = w;
    c.grade.space = 0;
    c.grade.standard = w;
    c.reserved.ground = 0;
    c.reserved.orbital = 0;
  }
  /** 两条线（W）：库存够 CHIP_INVENTORY_MAX_DAYS 天的外购到货 → 停外购；够这么多天的全部到货 → 停 Terafab。 */
  function lines(s: GameState): { P: number; T: number; buyFull: number; full: number } {
    const P = purchaseArrivalWPerYear(s.chips), T = terafabOutputWPerYear(s.chips);
    return { P, T, buyFull: (P / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS, full: ((P + T) / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS };
  }
  /** 同一天再跑一次 stepChips（配额、良率不变），返回当天到货。 */
  function deliveredAt(s: GameState, inventoryW: number): number {
    setInventory(s, inventoryW);
    stepChips(s);
    return s.chips.deliveredTodayW;
  }

  it('两条线之间：外购停、Terafab 照产；全部到货线以上：都停；外购线以下：都到', () => {
    const s = withTerafab();
    const L = lines(s);
    expect(L.P).toBeGreaterThan(0);
    expect(L.T).toBeGreaterThan(0);
    expect(rel(deliveredAt(s, 0.5 * L.buyFull), (L.P + L.T) / DAYS_PER_YEAR)).toBeLessThan(1e-9);
    expect(rel(deliveredAt(s, 0.5 * (L.buyFull + L.full)), L.T / DAYS_PER_YEAR)).toBeLessThan(1e-9);
    expect(deliveredAt(s, 1.01 * L.full)).toBe(0);
  });

  it('Terafab 按需减产：离线不到一天的产出时只补到线上（当天产出 = 线 − 库存），不再整天停', () => {
    const s = withTerafab();
    const L = lines(s);
    const day = L.T / DAYS_PER_YEAR;
    for (const k of [0.25, 0.5, 0.9]) {
      setInventory(s, L.full - k * day);
      expect(terafabPaused(s.chips)).toBe(false);
      expect(rel(terafabRunWPerYear(s.chips), k * L.T)).toBeLessThan(1e-6);
      expect(rel(deliveredAt(s, L.full - k * day), k * day)).toBeLessThan(1e-6);
    }
    setInventory(s, L.full - 2 * day);
    expect(terafabRunWPerYear(s.chips)).toBe(L.T);
  });

  it('没有 Terafab 产出时两条线重合（外购与修前同一条线）；没有产能也就谈不上暂停', () => {
    const s = createInitialState(1);
    stepChips(s);
    expect(terafabOutputWPerYear(s.chips)).toBe(0);
    const L = lines(s);
    expect(L.full).toBe(L.buyFull);
    for (const k of [0.5, 0.999, 1, 1.001, 2]) {
      setInventory(s, k * L.buyFull);
      expect(chipPurchasePaused(s.chips)).toBe(k >= 1);
      expect(terafabPaused(s.chips)).toBe(false);
      expect(terafabRunWPerYear(s.chips)).toBe(0);
    }
    expect(deliveredAt(s, 1.001 * L.buyFull)).toBe(0);
    expect(deliveredAt(s, 0.999 * L.buyFull)).toBeGreaterThan(0);
  });

  it('建设页的读数与 stepChips 同一条线（selectBuildTab().chips.purchasePaused / terafabRunWPerYear）', () => {
    const s = withTerafab();
    const L = lines(s);
    const day = L.T / DAYS_PER_YEAR;
    const cases: [number, boolean, number][] = [
      [0.5 * L.buyFull, false, L.T], [0.5 * (L.buyFull + L.full), true, L.T], [L.full - 0.5 * day, true, 0.5 * L.T], [1.01 * L.full, true, 0],
    ];
    for (const [inv, buy, run] of cases) {
      setInventory(s, inv);
      const v = selectBuildTab(s).chips;
      expect(v.purchasePaused).toBe(buy);
      expect(Math.abs(v.terafabRunWPerYear - run)).toBeLessThanOrEqual(1e-6 * L.T);
      expect(v.terafabOutputWPerYear).toBe(L.T);
    }
  });
});

describe('G1 退回修：订单 0、只有 Terafab、库存在线附近、在轨份额 95%，地面天天领得到芯片', () => {
  /**
   * 合入主干后抽样线种子 15 的情形缩小版：阶段二，外购订单 0，Terafab 满良率、产能远高于领用，库存摆在线上而且全记在在轨名下
   * （修前预留上限按到货能力 = 配额 × 1.5 + Terafab，比整个库存还大），在轨份额 95%；Optimus 维持年产 20 万台（超出开局产量的
   * 部分每台领 500 W 地面芯片）。修前：Terafab 隔天开停，地面只分到新到货的 5%，Optimus 跌回开局产量。
   */
  function setup(): GameState {
    const s = started(1);
    toPhase2(s);
    s.finance.pools.tesla = 1e15;
    s.finance.pools.spacex = 1e15;
    s.finance.budget.shared = 1e15;
    s.tech.effects.optimusRecallRate = 0; // 只看芯片：不出召回
    s.optimus.lines[0].perYear = 2e5;
    s.optimus.perYear = 2e5;
    const c = s.chips;
    c.orderWPerYear = 0;
    c.split = { ground: SAT_MIN_SHARE, orbital: 1 - SAT_MIN_SHARE };
    const tf = c.terafab;
    tf.built = true;
    tf.onlineDay = s.day - TERAFAB_RAMP_DAYS;
    tf.capacityWPerYear = 0.4 * c.quotaWPerYear; // 修前的预留上限 28 × (1.5 × 配额 + T) × 0.95 高过 91 天的 T：库存可以全压在在轨名下
    tf.unitCostUsdPerW = c.priceUsdPerW;
    const line = (tf.capacityWPerYear / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS;
    expect((((1.5 * c.quotaWPerYear + tf.capacityWPerYear) / DAYS_PER_YEAR) * CHIP_RESERVE_HOLD_DAYS) * c.split.orbital).toBeGreaterThan(line);
    const inv = line - (0.5 * tf.capacityWPerYear) / DAYS_PER_YEAR; // 离线半天的产出
    c.inventoryW = inv;
    c.grade.standard = inv;
    c.grade.space = 0;
    c.reserved.ground = 0;
    c.reserved.orbital = inv;
    return s;
  }

  it('120 天里地面每天都领得到、Optimus 不跌不缺芯片、Terafab 每天都在产（按需减产，不开停）、库存守在线附近', () => {
    const s = setup();
    const c = s.chips;
    const need = ((2e5 - START.tesla.optimusProduction.value) / DAYS_PER_YEAR) * OPTIMUS_CHIP_W_PER_UNIT;
    let throttled = 0;
    for (let d = 0; d < 120; d++) {
      stepChips(s);
      const T = terafabOutputWPerYear(c);
      const line = (T / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS;
      expect(c.deliveredTodayW).toBeGreaterThan(0);                   // 每天都有到货（修前到线那天一瓦不产）
      expect(availableChipsW(c, 'ground')).toBeGreaterThanOrEqual(need); // 地面能领的够 Optimus 当天要的
      if (c.deliveredTodayW < T / DAYS_PER_YEAR) throttled++;
      stepOptimus(s);
      expect(optimusShortfallReason(s)).toBeNull();
      expect(s.optimus.perYear).toBe(2e5);
      expect(checkOptimusInvariants(s)).toBeNull();
      expect(c.inventoryW).toBeLessThanOrEqual(line * (1 + 1e-12));
      expect(c.inventoryW).toBeGreaterThan(line - T / DAYS_PER_YEAR);
      s.day++;
    }
    expect(throttled).toBe(120); // 领用远低于产能：天天按需减产，而不是满产一天、停一天
  });

  it('预留上限 = min(28 天到货能力, 库存线 × 0.5)：订单 0 时是后者（库存到线时至少一半是公共库存）；订单 = 配额、没有 Terafab 时与修前相同', () => {
    const s = setup();
    const c = s.chips;
    stepChips(s);
    const T = terafabOutputWPerYear(c), Q = c.quotaWPerYear;
    const line = (T / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS;
    const capOld = (((Q * (1 + CHIP_OVER_QUOTA_MAX_SHARE) + T) / DAYS_PER_YEAR) * CHIP_RESERVE_HOLD_DAYS);
    expect(capOld * c.split.orbital).toBeGreaterThan(line);              // 修前的上限比整条库存线还高
    expect(c.reserved.orbital).toBeLessThanOrEqual(line * CHIP_RESERVE_MAX_LINE_SHARE * c.split.orbital * (1 + 1e-12));
    expect(c.inventoryW - c.reserved.ground - c.reserved.orbital).toBeGreaterThanOrEqual(c.inventoryW - line * CHIP_RESERVE_MAX_LINE_SHARE * (1 + 1e-12));
    // 阶段一的形状：订单 = 配额、没有 Terafab、预留满到上限以上 → 结算后正好是修前的 28 天 × 配额 × 1.5 × 份额
    const p = createInitialState(1);
    const pc = p.chips;
    pc.split = { ground: 0.5, orbital: 0.5 };
    pc.inventoryW = 1e12; pc.grade.standard = 1e12; pc.grade.space = 0;
    pc.reserved.ground = 4e11; pc.reserved.orbital = 4e11;
    stepChips(p);
    const hold = ((pc.quotaWPerYear * (1 + CHIP_OVER_QUOTA_MAX_SHARE)) / DAYS_PER_YEAR) * CHIP_RESERVE_HOLD_DAYS;
    expect(pc.orderWPerYear).toBe(pc.quotaWPerYear);
    expect(pc.reserved.ground).toBe(hold * 0.5);
    expect(pc.reserved.orbital).toBe(hold * 0.5);
  });
});

// ============================================================================
// R-32 训练影子价
// ============================================================================

describe('R-32 训练影子价 v_train 不随落后变大', () => {
  it('v_train = P × H100 能效 / 当代能效：Grok 的差距、已发布的落后怎么变都不变，只随芯片能效折算', () => {
    const s = started(2);
    const v0 = trainShadowUsdPerFlopsYear(s);
    expect(rel(v0, (TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR * START.engineering.chipEfficiencyH100.value) / s.chips.flopsPerJ)).toBeLessThan(1e-12);
    let gap = gapOOM(s), behind = releasedBehindOOM(s);
    for (const d of [1, 3, 6]) {
      s.grok.G -= d;
      s.grok.Grel -= d;
      expect(gapOOM(s)).toBeLessThan(gap);
      expect(releasedBehindOOM(s)).toBeGreaterThan(behind);
      gap = gapOOM(s);
      behind = releasedBehindOOM(s);
      expect(trainShadowUsdPerFlopsYear(s)).toBe(v0);
    }
    s.chips.flopsPerJ *= 2;
    expect(rel(trainShadowUsdPerFlopsYear(s), v0 / 2)).toBeLessThan(1e-12);
  });

  it('computeAlloc：现货、服务价不变时，Grok 多落后 3 个量级，分法不变（修前训练的价值 × (1 + 落后)，训练份额跟着落后涨）', () => {
    const s = started(2);
    toPhase2(s);
    advance(s, 7, { policy: answerDefaultsPolicy });
    // M5 I5c：阶段二的训练下限（能力目标）在 G 低于 Optimus 能力系数的参考门槛时把训练份额托到开局的 0.5（封顶，有意让落后
    // 影响份额，但不超过开局）；这里只测 v_train 本身不随落后变，把 G 摆在参考门槛之上 3.5 个量级，落后 3 个量级后仍在门槛之上，下限不咬住。
    s.grok.G = marketCalibration().refStructuredPhysG + 3.5;
    // 同 tests/m4-compute.test.ts 的 setValues：v_train : v_lease : v_serve = 1 : 2 : 2.5，服务需求、现货市场都吃得下
    const c = s.compute, m = c.metrics;
    const fleet = m.totalFlops / m.totalW;
    s.chips.flopsPerJ = (fleet * 2 * TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR * START.engineering.chipEfficiencyH100.value) / spotBaseUsdPerWYear(s);
    const vT = trainShadowUsdPerFlopsYear(s);
    m.serveFlops = m.serveW * fleet;
    c.serve.capacityPerYear = 2.5 * vT * m.serveFlops;
    c.serve.marketCapPerYear = 1e6 * c.serve.capacityPerYear;
    c.rent.spotCapW = 1e30;
    expect(spotUsdPerFlopsYear(s) / vT).toBeCloseTo(2, 9);
    expect(serveUsdPerFlopsYear(s) / vT).toBeCloseTo(2.5, 9);
    const want: Action[] = [{ type: 'setComputeAllocation', lease: 0, serve: 0.6, train: 0.4 }];
    expect(DOMAIN_POLICIES.computeAlloc(s)).toEqual(want);
    const behind = releasedBehindOOM(s);
    s.grok.G -= 3;
    s.grok.Grel -= 3;
    expect(releasedBehindOOM(s)).toBeCloseTo(behind + 3, 9);
    expect(DOMAIN_POLICIES.computeAlloc(s)).toEqual(want);
  });
});
