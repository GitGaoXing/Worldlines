// 六个市场（M3 实现包 A）：上限公式、落后的代价、开局收入与 M2 一致、服务算力的分配与 compute.serve 镜像、体力类、不变量与确定性。

import { describe, expect, it } from 'vitest';
import { DAYS_PER_YEAR, PRICE_FACTOR_PER_OOM_BEHIND, SERVE_DEMAND_HEADROOM_START } from '../src/data/balance';
import { CATS, LN10, N_CATS, startCogShare } from '../src/data/priors';
import { START } from '../src/data/start2027';
import { createInitialState, cloneState, type GameState } from '../src/sim/state';
import { applyAction } from '../src/sim/actions';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { checkInvariants } from '../src/sim/invariants';
import { serveRevenueStartPerYear, servePriceFactor, stepCompute } from '../src/sim/compute';
import { initMarkets, marketCalibration, physicalSalesCapacity, snapshotFromReading, stepMarkets, wageBillPerYear } from '../src/sim/markets';
import { cloneWorldState, observeWorld } from '../src/sim/world';

const json = (s: GameState): string => JSON.stringify(s);
const REV0 = serveRevenueStartPerYear();
const COG = CATS.map((c, j) => (c.phys ? -1 : j)).filter((j) => j >= 0);
const PHYS = CATS.map((c, j) => (c.phys ? j : -1)).filter((j) => j >= 0);

/** 开局并按默认选项答掉合并决策。 */
function started(seed: number, worldLine: 'reference' | 'sampled' = 'reference'): GameState {
  const s = createInitialState(seed, { worldLine });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 当天的算力与市场（tick 的第 8、8b 步），不推进整天。 */
function computeAndMarkets(s: GameState): GameState {
  stepCompute(s);
  stepMarkets(s);
  return s;
}

/** 世界层同一段代码算 c_j(G)：世界层状态的拷贝把 G 改成给定值（lnC = G·ln10，lnQ = 0 → 软件项为 0）。 */
function worldShareAt(s: GameState, G: number): number[] {
  const w = cloneWorldState(s.world.state);
  w.lnC = G * LN10;
  w.lnQ = 0;
  return observeWorld(w, s.world.params).capTarget;
}

const rel = (a: number, b: number): number => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);

describe('上限公式', () => {
  it('工资总额 = 世界产出 × 劳动收入份额 × 工资份额；六类合计 = 世界产出 × 劳动收入份额', () => {
    const s = started(1);
    const gwp = s.world.reading.gwpUsdPerYear;
    expect(gwp).toBe(START.world.worldOutput.value);
    let sum = 0;
    for (let j = 0; j < N_CATS; j++) {
      expect(wageBillPerYear(s, j)).toBeCloseTo(gwp * START.world.laborShare.value * CATS[j].w, -3);
      sum += wageBillPerYear(s, j);
    }
    expect(rel(sum, gwp * START.world.laborShare.value)).toBeLessThan(1e-12);
  });

  it('上限 = 工资总额 × 已实现替代率 × 前沿价格比例 × 落后折价（六类都算，跑一年后照样成立）', () => {
    const s = started(2, 'sampled');
    advance(s, 364, { policy: defaultPolicy });
    computeAndMarkets(s);
    const { priceShare } = marketCalibration();
    const pf = servePriceFactor(s);
    for (let j = 0; j < N_CATS; j++) {
      const want = wageBillPerYear(s, j) * s.markets.snapshot.aHat[j] * priceShare * pf;   // M4-M：aHat 读季度市场快照
      expect(rel(s.markets.cats[j].capPerYear, want), CATS[j].key).toBeLessThan(1e-12);
    }
  });

  it('前沿价格比例由起点数据校准：已实现份额取起点 done0 时，认知四类的需求合计 = 需求余量 × 起点服务收入', () => {
    const { priceShare } = marketCalibration();
    expect(priceShare).toBeGreaterThan(0.2);
    expect(priceShare).toBeLessThan(0.4);
    const s = started(3);
    s.markets.snapshot.aHat = CATS.map((c) => c.done0);   // M4-M：上限读季度市场快照的 aHat
    computeAndMarkets(s);
    expect(rel(s.markets.totalDemandPerYear, SERVE_DEMAND_HEADROOM_START * REV0)).toBeLessThan(1e-12);
  });
});

describe('开局收入与 M2 一致', () => {
  it('第 0 天：服务收入年化 = 起点服务收入（130.9 亿），记在 grokServe；镜像的上限与 M2 的式子差不到 1%', () => {
    const s = started(1);
    const g0 = s.finance.books.today.grokServe;
    computeAndMarkets(s);
    expect(rel((s.finance.books.today.grokServe - g0) * DAYS_PER_YEAR, REV0)).toBeLessThan(1e-12);
    const sv = s.compute.serve;
    expect(sv.revenuePerYear).toBe(sv.capacityPerYear);           // 受算力限制：收入 = 服务能力（与 M2 同一个数）
    expect(rel(sv.capacityPerYear, REV0)).toBeLessThan(1e-9);
    expect(sv.revenuePerYear).toBeLessThan(sv.marketCapPerYear);
    const m2Cap = REV0 * SERVE_DEMAND_HEADROOM_START * (s.world.reading.aCog / startCogShare()) * Math.exp(s.world.state.lnY);
    expect(rel(sv.marketCapPerYear, m2Cap)).toBeLessThan(0.01);
  });

  // M4-M：开局快照里的 aHat 是“开局读数（已按世界线走了一周）的进展 × 部署冲击因子”，种子不同冲击也不同，所以上限的差从 < 2% 放到 < 5%。
  it('开局与世界线无关：可卖份额、服务收入逐位相同，上限只差一周的部署（带部署冲击，< 5%）', () => {
    // v1.4：抽样线换成种子 10、9（G_AGI 约 3.0 与 8.1）；v1.3.1 时用种子 1、2（约 1.4 与 9.1），v1.4 下它们只差 0.2
    // v1.5：v 换了先验，种子 10、9 变成约 2.3 与 7.0（差 4.7），种子 9 换成 27（约 9.25）；阈值不变
    const lines = [started(1), started(10, 'sampled'), started(27, 'sampled')].map(computeAndMarkets);
    const gAgi = lines.map((s) => s.world.params.G_AGI);
    expect(Math.max(...gAgi) - Math.min(...gAgi)).toBeGreaterThan(5);
    const [a] = lines;
    for (const b of lines) {
      expect(b.markets.cats.map((m) => m.playerShare)).toEqual(a.markets.cats.map((m) => m.playerShare));
      expect(b.compute.serve.revenuePerYear).toBe(a.compute.serve.revenuePerYear);
      for (let j = 0; j < N_CATS; j++) expect(rel(b.markets.cats[j].capPerYear, a.markets.cats[j].capPerYear)).toBeLessThan(0.05);
    }
  });
});

describe('落后的代价', () => {
  it('参考世界线：快照不带冲击时（= 真值），可卖份额就是世界层的 c_j 按已发布版本的 G 取值（开局和一年后都是）', () => {
    // M4-M：可卖份额按季度市场快照算。开局的快照就是开局读数（份额的进展为 0、前沿冲击从 0 起）；一年后把快照换成当天的真值再比。
    const s = started(4);
    computeAndMarkets(s);
    const check = (): void => {
      const want = worldShareAt(s, s.grok.Grel);
      for (const j of COG) expect(rel(s.markets.cats[j].playerShare, want[j]), CATS[j].key).toBeLessThan(1e-9);
    };
    check();
    expect(s.grok.Grel).toBeCloseTo(-START.spacex.grokGapToFrontier.value, 12);
    advance(s, 364, { policy: defaultPolicy });
    s.markets.snapshot = snapshotFromReading(s.world.reading, s.day);
    computeAndMarkets(s);
    expect(s.grok.Grel).toBeGreaterThan(-1);
    expect(s.world.reading.G - s.grok.Grel).toBeGreaterThan(0.5);
    check();
  });

  it('已发布版本再落后 1 个量级：上限和服务能力乘价格系数；可卖份额更低，需求掉得比价格更多，收入受需求限制', () => {
    const a = started(5), b = cloneState(a);
    computeAndMarkets(a);
    b.grok.Grel -= 1;
    computeAndMarkets(b);
    for (let j = 0; j < N_CATS; j++) expect(b.markets.cats[j].capPerYear / a.markets.cats[j].capPerYear).toBeCloseTo(PRICE_FACTOR_PER_OOM_BEHIND, 12);
    expect(b.compute.serve.capacityPerYear / a.compute.serve.capacityPerYear).toBeCloseTo(PRICE_FACTOR_PER_OOM_BEHIND, 12);
    for (const j of COG) expect(b.markets.cats[j].playerShare).toBeLessThan(a.markets.cats[j].playerShare * 0.5);
    expect(b.markets.totalDemandPerYear).toBeLessThan(a.markets.totalDemandPerYear * PRICE_FACTOR_PER_OOM_BEHIND * 0.5);
    expect(b.compute.serve.revenuePerYear).toBe(b.markets.totalDemandPerYear);
    expect(b.compute.serve.revenuePerYear / a.compute.serve.revenuePerYear).toBeLessThan(PRICE_FACTOR_PER_OOM_BEHIND);
  });

  it('可卖份额随落后量级单调下降；追平或反超前沿时等于世界的 c_j，需求 = 上限、价格不打折', () => {
    const base = started(6);
    let prev: number[] = COG.map(() => 0);
    for (const behind of [2.5, 1.3, 0.6, 0.2]) {
      const s = cloneState(base);
      s.grok.Grel = s.markets.snapshot.G - behind;   // M4-M：落后量级按季度市场快照里的前沿算（开局快照 = 开局读数）
      computeAndMarkets(s);
      const now = COG.map((j) => s.markets.cats[j].playerShare);
      for (let i = 0; i < COG.length; i++) expect(now[i], CATS[COG[i]].key).toBeGreaterThan(prev[i]);
      prev = now;
    }
    const s = cloneState(base);
    s.grok.Grel = s.grok.G = s.markets.snapshot.G + 0.3;
    computeAndMarkets(s);
    expect(servePriceFactor(s)).toBe(1);
    for (const j of COG) {
      const m = s.markets.cats[j];
      expect(rel(m.playerShare, s.markets.snapshot.capTarget[j])).toBeLessThan(1e-12);
      expect(rel(m.demandPerYear, m.capPerYear)).toBeLessThan(1e-12);
    }
  });
});

describe('服务算力的分配与 compute.serve 镜像', () => {
  it('服务算力按需求分到认知四类，合计等于服务算力；受算力限制时各类按同一比例满足', () => {
    const s = computeAndMarkets(started(7));
    const mk = s.markets;
    let flops = 0, rev = 0;
    for (const j of COG) {
      const m = mk.cats[j];
      flops += m.serveFlops;
      rev += m.revenuePerYear;
      expect(rel(m.serveFlops / s.compute.metrics.serveFlops, m.demandPerYear / mk.totalDemandPerYear)).toBeLessThan(1e-12);
      expect(rel(m.revenuePerYear / m.demandPerYear, mk.serveCapacityPerYear / mk.totalDemandPerYear)).toBeLessThan(1e-12);
    }
    expect(rel(flops, s.compute.metrics.serveFlops)).toBeLessThan(1e-12);
    expect(rel(rev, mk.totalRevenuePerYear)).toBeLessThan(1e-12);
    expect(s.compute.serve.revenuePerYear).toBe(mk.totalRevenuePerYear);
    expect(s.compute.serve.marketCapPerYear).toBe(mk.totalDemandPerYear);
    expect(s.compute.serve.capacityPerYear).toBe(mk.serveCapacityPerYear);
  });

  it('服务算力越多收入越高，但不超过需求；算力翻十倍时收入 = 需求合计，各类收入 = 各类需求', () => {
    const s = started(8);
    applyAction(s, { type: 'setComputeAllocation', lease: 0, serve: 1, train: 0 });
    computeAndMarkets(s);
    const r1 = s.compute.serve.revenuePerYear;
    expect(r1).toBeGreaterThan(REV0);
    expect(r1).toBeLessThanOrEqual(s.compute.serve.marketCapPerYear);
    s.ground.sites[0].chipW *= 10; s.ground.sites[0].gridW *= 10; s.ground.sites[0].capacityW *= 10;
    s.ground.metrics.effectiveW *= 10; s.ground.metrics.flops *= 10;
    computeAndMarkets(s);
    expect(s.compute.serve.revenuePerYear).toBe(s.compute.serve.marketCapPerYear);
    for (const j of COG) expect(s.markets.cats[j].revenuePerYear).toBe(s.markets.cats[j].demandPerYear);
    checkInvariants(s);
  });
});

describe('体力两类', () => {
  it('只算上限：可卖份额、服务算力、需求、收入都是 0；M4 的销售能力接口现在返回 0；grokServe 只记认知四类', () => {
    const s = started(9);
    const g0 = s.finance.books.today.grokServe;
    computeAndMarkets(s);
    for (const j of PHYS) {
      const m = s.markets.cats[j];
      expect(m.capPerYear).toBeGreaterThan(0);
      expect([m.playerShare, m.serveFlops, m.demandPerYear, m.revenuePerYear]).toEqual([0, 0, 0, 0]);
      expect(physicalSalesCapacity(s, m.key)).toBe(0);
    }
    let cog = 0;
    for (const j of COG) cog += s.markets.cats[j].revenuePerYear;
    expect(rel((s.finance.books.today.grokServe - g0) * DAYS_PER_YEAR, cog)).toBeLessThan(1e-12);
  });
});

describe('不变量与确定性', () => {
  it('两年（默认策略，一条会出现需求不足的抽样世界线）：每天不变量成立，收入不超过上限；同种子两次逐位相同', () => {
    // M4-M：市场按季度快照算以后，原来的种子 14 两年里不再出现需求不足；种子 31（G_AGI ≈ 10 的慢世界线）第 91 天起出现，共约 280 天。
    const run = (): { s: GameState; bound: number } => {
      const s = started(31, 'sampled');
      let bound = 0;
      for (let d = 0; d < 728; d++) {
        advance(s, 1, { policy: defaultPolicy, ctx: { checkInvariants: true } });
        for (const m of s.markets.cats) expect(m.revenuePerYear).toBeLessThanOrEqual(m.capPerYear);
        if (s.markets.totalDemandPerYear < s.markets.serveCapacityPerYear) bound++;
      }
      return { s, bound };
    };
    const a = run(), b = run();
    expect(a.bound).toBeGreaterThan(0);                  // 需求不足的分支也走到了
    expect(json(a.s)).toBe(json(b.s));
  });

  it('切片没有记忆（季度快照与冲击除外）：把其余字段换成初值再步进，结果与原来逐位相同', () => {
    // M4-M：snapshot、shock、shockVar 是季度之间的记忆（AR(1)），原样留着；initMarkets 会从 marketShock 流抽开局冲击，所以给它一份流的拷贝。
    const s = started(10, 'sampled');
    advance(s, 200, { policy: defaultPolicy });
    const a = cloneState(s), b = cloneState(s);
    const init = initMarkets({ rng: { ...b.rng }, params: b.world.params, reading: b.world.reading });
    b.markets = { ...init, snapshot: b.markets.snapshot, shock: b.markets.shock, shockVar: b.markets.shockVar };
    stepMarkets(a);
    stepMarkets(b);
    expect(json(a)).toBe(json(b));
  });
});
