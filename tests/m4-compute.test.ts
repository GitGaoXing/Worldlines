// M4 实现包 F：回传带宽（按 Starlink 网络算，封顶可卖的在轨算力）、算力三分按 租约 → 现货 → 服务 填可卖的部分、
// 默认策略的 computeAlloc 规则（阶段二起按边际价值分）、存档往返。
// 阶段一与 M3 逐位相同的整体验证由 `npm run simulate -- 20 1 --check`（两条世界线）对照基线做，这里做抽查和机制测试。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BACKHAUL_BITS_PER_FLOP, BACKHAUL_NETWORK_SHARE, DAYS_PER_YEAR, POLICY_COMPUTE_SERVE_MIN_SHARE, POLICY_P2_SIZE_CLASS,
  TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { deserializeState, serializeState } from '../src/save/codec';
import { applyAction, type Action } from '../src/sim/actions';
import { starlinkCapacityBps } from '../src/sim/companies';
import {
  activeLeasedW, sellableW, serveUsdPerFlopsYear, spotBaseUsdPerWYear, spotCapW, spotUsdPerFlopsYear, stepCompute, summarizeCompute,
  trainShadowUsdPerFlopsYear,
} from '../src/sim/compute';
import { marketCalibration } from '../src/sim/markets';
import { addCohort, backhaulCapacityBps, currentSatTech, satSpec, specEffectiveW, summarizeOrbital, type SatSpec } from '../src/sim/orbital';
import { answerDefaultsPolicy, defaultPolicy, DOMAIN_POLICIES } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';

const json = (s: GameState): string => JSON.stringify(s);
const rel = (a: number, b: number): number => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);

function started(seed = 2, worldLine: 'reference' | 'sampled' = 'reference'): GameState {
  const s = createInitialState(seed, { worldLine });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 直接摆进阶段二（进入日 = 今天）。 */
function toPhase2(s: GameState): void {
  s.phase.current = 2;
  s.phase.enteredDay[2] = s.day;
}

/** 直接送 count 颗入轨（造星、入轨两本账一起记，质量守恒照样闭合；同 tests/m4-orbital.test.ts）。 */
function deliver(s: GameState, count: number, spec: SatSpec): void {
  const kg = count * spec.massKg;
  s.orbital.cumBuiltKg += kg;
  s.launch.cum.deliveredKg.orbitalCompute += kg;
  addCohort(s, count, { ...spec });
  summarizeOrbital(s.orbital);
}

/** 地面、在轨的功率与算力直接摆好（地面 2 TFLOP/J、在轨 3 TFLOP/J），在轨可卖 sellShare 份（回传带宽与之配套）。 */
function setFleet(s: GameState, groundW: number, orbitalW: number, sellShare: number): void {
  const g = s.ground.metrics, o = s.orbital.metrics;
  g.effectiveW = groundW; g.flops = groundW * 2e12;
  o.effectiveW = orbitalW; o.flops = orbitalW * 3e12;
  o.sellableFlops = sellShare * o.flops;
  o.backhaulBps = o.sellableFlops * BACKHAUL_BITS_PER_FLOP;
}

/** M3 的分法（阶段一 summarizeCompute 的式子，照抄）：合同先占，剩下的按 alloc 分，现货超出市场容量的部分按 serve : train 回流。 */
function m3Split(s: GameState): { totalW: number; totalFlops: number; leasedW: number; spotW: number; serveW: number; trainW: number; fpj: number } {
  const c = s.compute, al = c.alloc;
  const totalW = s.ground.metrics.effectiveW + s.orbital.metrics.effectiveW;
  const totalFlops = s.ground.metrics.flops + s.orbital.metrics.flops;
  const contracted = activeLeasedW(c);
  const leasedW = totalW < contracted ? totalW : contracted;
  const rest = totalW - leasedW;
  const spotWant = rest * al.lease;
  const cap = spotCapW(s);
  const spotW = spotWant < cap ? spotWant : cap;
  const overflow = spotWant - spotW;
  const st = al.serve + al.train;
  const serveW = rest * al.serve + (st > 0 ? (overflow * al.serve) / st : 0);
  const trainW = Math.max(0, rest - spotW - serveW);
  return { totalW, totalFlops, leasedW, spotW, serveW, trainW, fpj: totalW > 0 ? totalFlops / totalW : 0 };
}

describe('阶段一逐位不变（抽查）', () => {
  it('阶段一不封顶：在轨算力远大于地面、回传带宽为 0 时，分法与 M3 逐位相同，backhaulLimited = false、soldFlops = 0', () => {
    const s = started(2);
    setFleet(s, 1e9, 9e9, 0);
    s.markets.snapshot.aiPowerGW = 1e6; // M4-M：现货上限读季度市场快照
    s.compute.alloc = { lease: 0.3, serve: 0.6, train: 0.1 };
    summarizeCompute(s);
    const e = m3Split(s), m = s.compute.metrics;
    expect([m.totalW, m.totalFlops, m.leasedW, m.spotW, m.serveW, m.trainW]).toEqual([e.totalW, e.totalFlops, e.leasedW, e.spotW, e.serveW, e.trainW]);
    expect([m.serveFlops, m.trainFlops]).toEqual([e.serveW * e.fpj, e.trainW * e.fpj]);
    expect([s.compute.backhaulLimited, s.compute.soldFlops]).toEqual([false, 0]);
    expect(sellableW(s)).toBe(Infinity);
    expect(backhaulCapacityBps(s)).toBe(0);
  });

  it('阶段一默认策略跑两年（不变量全开）：算力三分一次没改，回传带宽、可卖、卖出恒为 0；算力分配域不发行动', { timeout: 120_000 }, () => {
    const s = createInitialState(4);
    const alloc0 = { ...s.compute.alloc };
    for (let q = 0; q < 8; q++) {
      advance(s, 91, { policy: defaultPolicy, ctx: { checkInvariants: true } });
      expect(s.phase.current).toBe(1);
      expect(s.compute.alloc).toEqual(alloc0);
      expect(DOMAIN_POLICIES.computeAlloc(s)).toEqual([]);
      const o = s.orbital.metrics;
      expect([o.backhaulBps, o.sellableFlops, s.compute.soldFlops, s.compute.backhaulLimited]).toEqual([0, 0, 0, false]);
    }
    expect(s.orbital.metrics.flops).toBeGreaterThan(0);
  });

  it('单星 linkBps 恒为 0：改 Starlink 容量的阶段一节点做完了也一样，同结构的批次照样合并', () => {
    const s = started(2);
    s.tech.effects.starlinkCapacity = 1.15 * 1.1; // v3Laser、meshRouting 都做完
    const spec = satSpec(s.orbital.design, currentSatTech(s));
    expect(spec.linkBps).toBe(0);
    deliver(s, 10, spec);
    deliver(s, 5, satSpec(s.orbital.design, currentSatTech(s)));
    expect(s.orbital.cohorts.length).toBe(1);
    expect(s.orbital.cohorts[0].count).toBe(15);
    expect(s.orbital.metrics.sellableFlops).toBe(0);
  });
});

describe('回传带宽封顶（阶段 ≥ 2）', () => {
  function capped(groundW: number, orbitalW: number, sellShare: number, alloc: { lease: number; serve: number; train: number }): GameState {
    const s = started(2);
    toPhase2(s);
    setFleet(s, groundW, orbitalW, sellShare);
    s.markets.snapshot.aiPowerGW = 1e6; // 现货市场吃得下（M4-M：现货上限读季度市场快照）
    s.compute.alloc = alloc;
    summarizeCompute(s);
    return s;
  }

  it('回传带宽 = 份额 × Starlink 全网下行容量 × 科技倍数；可卖 = min(在轨算力, 带宽 ÷ 每 FLOP 比特数)', () => {
    const s = started(2);
    toPhase2(s);
    s.tech.effects.starlinkCapacity = 2;
    s.companies.starlink.v3Satellites = 1000;
    expect(backhaulCapacityBps(s)).toBe(BACKHAUL_NETWORK_SHARE * (START.spacex.starlinkNetworkCapacity.value + 1000 * START.spacex.starlinkV3Downlink.value) * 2);
    expect(backhaulCapacityBps(s)).toBe(BACKHAUL_NETWORK_SHARE * starlinkCapacityBps(s.companies.starlink) * 2);
    const spec = satSpec(s.orbital.design, currentSatTech(s));
    deliver(s, 100, spec);
    const o = s.orbital.metrics;
    o.backhaulBps = 1e9;
    summarizeOrbital(s.orbital);
    expect(o.sellableFlops).toBe(Math.min(o.flops, 1e9 / BACKHAUL_BITS_PER_FLOP));
    o.backhaulBps = 1e3;
    summarizeOrbital(s.orbital);
    expect(o.sellableFlops).toBe(1e3 / BACKHAUL_BITS_PER_FLOP);
    expect(o.sellableFlops).toBeLessThan(o.flops);
  });

  it('在轨算力全可卖时不封顶：分法与 M3 逐位相同；soldFlops = 卖出功率超过地面的部分 × 在轨每瓦算力（地面先卖）', () => {
    const s = capped(2e9, 8e9, 1, { lease: 0.2, serve: 0.6, train: 0.2 });
    const e = m3Split(s), m = s.compute.metrics;
    expect([m.leasedW, m.spotW, m.serveW, m.trainW]).toEqual([e.leasedW, e.spotW, e.serveW, e.trainW]);
    expect(s.compute.backhaulLimited).toBe(false);
    expect(rel(s.compute.soldFlops, (e.leasedW + e.spotW + e.serveW - 2e9) * 3e12)).toBeLessThan(1e-12);
    // 卖出不超过地面：在轨一点没卖
    const t = capped(2e9, 8e9, 1, { lease: 0, serve: 0.1, train: 0.9 });
    expect(t.compute.metrics.leasedW + t.compute.metrics.serveW).toBeLessThan(2e9);
    expect(t.compute.soldFlops).toBe(0);
  });

  it('封顶：可卖功率按 租约 → 现货 → 服务 填，先砍服务，砍下的转训练，置标志；卖出的在轨算力 = 可卖', () => {
    const s = capped(2e9, 8e9, 0.25, { lease: 0.2, serve: 0.6, train: 0.2 });
    const e = m3Split(s), m = s.compute.metrics, c = s.compute;
    const sell = 2e9 + 8e9 * 0.25;
    expect(sellableW(s)).toBe(sell);
    const over = e.leasedW + e.spotW + e.serveW - sell;
    expect(over).toBeGreaterThan(0);
    expect(over).toBeLessThan(e.serveW); // 只砍服务就够
    expect(c.backhaulLimited).toBe(true);
    expect([m.leasedW, m.spotW]).toEqual([e.leasedW, e.spotW]);
    expect(rel(m.serveW, e.serveW - over)).toBeLessThan(1e-12);
    expect(rel(m.trainW, e.trainW + over)).toBeLessThan(1e-12);
    expect(rel(m.leasedW + m.spotW + m.serveW, sell)).toBeLessThan(1e-12);
    expect(rel(m.leasedW + m.spotW + m.serveW + m.trainW, m.totalW)).toBeLessThan(1e-12);
    expect(rel(c.soldFlops, s.orbital.metrics.sellableFlops)).toBeLessThan(1e-12);
    expect(c.soldFlops).toBeLessThanOrEqual(s.orbital.metrics.sellableFlops);
    expect(rel(m.serveFlops, m.serveW * e.fpj)).toBeLessThan(1e-12); // 服务算力（markets 读它）跟着封顶
  });

  it('地面不受限：在轨一点都卖不出去时，卖出正好是地面的全部；服务不够砍时接着砍现货，租约不动', () => {
    const s = capped(2e9, 8e9, 0, { lease: 0.2, serve: 0.6, train: 0.2 });
    const e = m3Split(s), m = s.compute.metrics;
    expect(e.leasedW + e.spotW + e.serveW - 2e9).toBeGreaterThan(e.serveW); // 服务砍光还不够
    expect(s.compute.backhaulLimited).toBe(true);
    expect(m.serveW).toBe(0);
    expect(m.leasedW).toBe(e.leasedW);
    expect(rel(m.leasedW + m.spotW, 2e9)).toBeLessThan(1e-12);
    expect(s.compute.soldFlops).toBe(0);
  });

  it('连租约都装不下时按比例少交付、少收租金，日志写明是回传带宽', () => {
    const s = started(2);
    toPhase2(s);
    const L = activeLeasedW(s.compute);
    setFleet(s, L / 2, 8e9, 0);
    s.compute.alloc = { lease: 0, serve: 0.5, train: 0.5 };
    let full = 0;
    for (const l of s.compute.leases) if (l.status === 'active') full += l.usdPerMonth * 12;
    stepCompute(s);
    const m = s.compute.metrics;
    expect(s.compute.backhaulLimited).toBe(true);
    expect([m.spotW, m.serveW]).toEqual([0, 0]);
    expect(rel(m.leasedW, L / 2)).toBeLessThan(1e-12);
    expect(rel(s.compute.rent.leasePerYear, full * 0.5)).toBeLessThan(1e-9);
    expect(s.compute.leaseShortfall).toBe(true);
    expect(s.events.log.some((x) => x.kind === 'lease' && x.text.startsWith('回传带宽不够交付租约'))).toBe(true);
  });
});

describe('阶段二整段推进（不变量全开）', () => {
  /** 把 Starlink 的科技倍数压到千分之一（每天重设：做完节点会重算效果），让回传带宽封顶。 */
  const choke = (x: GameState): void => { x.tech.effects.starlinkCapacity = 1e-3; };

  function chokedFleet(): GameState {
    const s = started(5);
    toPhase2(s);
    const spec = satSpec(s.orbital.design, currentSatTech(s));
    deliver(s, Math.ceil(6e9 / specEffectiveW(spec)), spec);
    s.compute.alloc = { lease: 0, serve: 0.9, train: 0.1 };
    for (let i = 0; i < 28; i++) {
      choke(s);
      expect(advance(s, 1, { policy: answerDefaultsPolicy, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
    }
    return s;
  }

  it('带宽不够时在轨只卖可卖的那部分，多出的转训练；地面照卖；之后默认策略只请求回传余量以内的出租与服务', () => {
    const s = chokedFleet();
    const o = s.orbital.metrics, c = s.compute, m = c.metrics, g = s.ground.metrics;
    expect(o.backhaulBps).toBe(BACKHAUL_NETWORK_SHARE * starlinkCapacityBps(s.companies.starlink) * 1e-3);
    expect(o.sellableFlops).toBe(o.backhaulBps / BACKHAUL_BITS_PER_FLOP);
    expect(o.sellableFlops).toBeLessThan(o.flops / 10);
    expect(c.backhaulLimited).toBe(true);
    expect(rel(c.soldFlops, o.sellableFlops)).toBeLessThan(1e-9);
    const sold = m.leasedW + m.spotW + m.serveW;
    expect(rel(sold, sellableW(s))).toBeLessThan(1e-9);
    expect(sold).toBeGreaterThan(g.effectiveW); // 地面全卖了，在轨卖了可卖的那一点
    const rest = m.totalW - m.leasedW;
    expect(m.trainW).toBeGreaterThan(0.5 * rest); // 要了九成服务，大半转了训练

    // 默认策略接手：出租与服务的价值在回传余量以外为 0，规则每次发的分法要卖的都在当时的余量以内
    let emitted = 0, limitedDays = 0;
    for (let i = 0; i < 28; i++) {
      choke(s);
      const cm = s.compute.metrics, leased = Math.min(cm.totalW, activeLeasedW(s.compute));
      for (const a of DOMAIN_POLICIES.computeAlloc(s)) {
        if (a.type !== 'setComputeAllocation') continue;
        emitted++;
        expect((a.lease + a.serve) * (cm.totalW - leased)).toBeLessThanOrEqual(Math.max(0, sellableW(s) - leased) * (1 + 1e-9));
      }
      advance(s, 1, { policy: defaultPolicy, ctx: { checkInvariants: true } });
      if (s.compute.backhaulLimited) limitedDays++;
    }
    expect(emitted).toBeGreaterThan(0);
    expect(s.compute.alloc.train).toBeGreaterThan(0.5);
    expect(limitedDays).toBeLessThan(7); // 只剩两次询问之间余量变化造成的零星几天
  });

  it('存档往返：封顶中的阶段二局存档再读档逐位相同，接着推进也逐位相同', () => {
    const s = chokedFleet();
    expect(s.compute.backhaulLimited).toBe(true);
    expect(s.compute.soldFlops).toBeGreaterThan(0);
    const r = deserializeState(serializeState(s));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.state;
    expect(json(t)).toBe(json(s));
    for (let i = 0; i < 14; i++) {
      choke(s); choke(t);
      advance(s, 1, { policy: defaultPolicy });
      advance(t, 1, { policy: defaultPolicy });
    }
    expect(json(t)).toBe(json(s));
  });

  it('第 4 版存档迁移：compute 与在轨块里本包的字段取阶段一的值（不封顶、全 0）', () => {
    const text = readFileSync(new URL('./fixtures/save-v4.json', import.meta.url), 'utf8');
    const r = deserializeState(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const m = r.state;
    expect([m.compute.backhaulLimited, m.compute.soldFlops]).toEqual([false, 0]);
    expect([m.orbital.metrics.backhaulBps, m.orbital.metrics.sellableFlops]).toEqual([0, 0]);
    for (const k of m.orbital.cohorts) expect(k.spec.linkBps).toBe(0);
  });

  it('自然进入阶段二（参考世界线种子 1）：阶段一造的卫星第二天就全可卖，入口前后算力收入没有悬崖，头一年回传带宽都不封顶', { timeout: 120_000 }, () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    const rev: number[] = []; // 每天推进后的算力收入（年化）
    // 按芯片代际折算的收入（× 公开每瓦算力）：M5 P5（W-22）起服务收入里的芯片代际读季度读数 signals.fpwPublic，每季度跳一次（参考线种子 1
    // 入口前 10 天跳了 +17%，服务收入跟着跌）；这条测试守的是 M4 进阶段二时回传带宽封顶的断崖，不是季度读数的台阶，所以 28 天窗口按代际折算后比。
    const revVintage: number[] = [];
    const revenue = (x: GameState): number => x.compute.rent.leasePerYear + x.compute.rent.spotPerYear + x.compute.serve.revenuePerYear;
    const push = (): void => { rev.push(revenue(s)); revVintage.push(revenue(s) * s.signals.fpwPublic); };
    while (s.phase.current < 2 && s.day < 12 * DAYS_PER_YEAR) { advance(s, 1, { policy: defaultPolicy }); push(); }
    expect(s.phase.current).toBe(2);
    const entry = rev.length; // 之后的每一天都按阶段二算
    advance(s, 1, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    push();
    const o = s.orbital.metrics;
    expect(o.flops).toBeGreaterThan(0);
    expect(o.sellableFlops).toBe(o.flops);
    expect(o.backhaulBps / BACKHAUL_BITS_PER_FLOP).toBeGreaterThan(10 * o.flops);
    for (let i = 0; i < DAYS_PER_YEAR; i++) {
      advance(s, 1, { policy: defaultPolicy, ctx: { checkInvariants: true } });
      push();
      expect(s.compute.backhaulLimited).toBe(false);
    }
    const avg = (a: number, b: number, xs: readonly number[] = rev): number => xs.slice(a, b).reduce((x, y) => x + y, 0) / (b - a);
    expect(rev[entry]).toBeGreaterThan(0.9 * rev[entry - 1]); // 入口那一天本身没有断崖
    expect(avg(entry, entry + 28, revVintage)).toBeGreaterThan(0.9 * avg(entry - 28, entry, revVintage));
    expect(avg(entry + 91, entry + 182)).toBeGreaterThan(0.9 * avg(entry - 28, entry));
  });
});

describe('默认策略的 computeAlloc 规则（设计 5.8）', () => {
  /**
   * 阶段二的一局（2027 年，地面算力），读数先算出来。M5 I5c：阶段二的训练下限（能力目标，policy.grokTrainFloorShare）在 2027 年的
   * G 下会咬住（G 远低于 Optimus 能力系数的参考门槛，训练份额被托到开局的 0.5）；这里把 G 摆到参考门槛之上 1 个量级，只测边际价值的
   * 分法（下限不咬住时与 I5c 之前逐位相同；下限本身见 tests/m5-i5c-policy.test.ts）。
   */
  function phase2Base(seed = 2): GameState {
    const s = started(seed);
    toPhase2(s);
    advance(s, 7, { policy: answerDefaultsPolicy });
    s.grok.G = marketCalibration().refStructuredPhysG + 1;
    return s;
  }

  /**
   * 把三项边际价值摆成 v_train : v_lease : v_serve = 1 : kL : kS。M4 修复 G1 起训练影子价不随落后变（v_train = P × H100 能效 /
   * 当代能效），改用当代芯片能效摆比值：当代能效不高于机群平均时现货不打折，v_lease = 现货基价 / 机群能效，
   * 所以 v_lease / v_train = 现货基价 × 当代能效 / (P × H100 能效 × 机群能效)，当代能效 = 机群能效 × kL × P × H100 能效 / 现货基价。
   * 服务价由镜像定；需求默认远大于服务能力（serveCapShare 给了就让需求在“可分配 × 这个份额”的服务功率处吃满）；现货市场吃得下。
   */
  function setValues(s: GameState, kL: number, kS: number, serveCapShare?: number): { vT: number; vL: number; vS: number } {
    const c = s.compute, m = c.metrics;
    const fleet = m.totalFlops / m.totalW;
    const base = (TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR * START.engineering.chipEfficiencyH100.value) / spotBaseUsdPerWYear(s);
    expect(kL * base).toBeLessThanOrEqual(1); // 当代能效不高于机群平均（现货不打折）
    s.chips.flopsPerJ = fleet * kL * base;
    const vT = trainShadowUsdPerFlopsYear(s), vL = spotUsdPerFlopsYear(s);
    expect(vL / vT).toBeCloseTo(kL, 9);
    m.serveFlops = m.serveW * fleet;
    c.serve.capacityPerYear = kS * vT * m.serveFlops;
    expect(serveUsdPerFlopsYear(s) / vT).toBeCloseTo(kS, 9);
    const rest = m.totalW - Math.min(m.totalW, activeLeasedW(c));
    c.serve.marketCapPerYear = serveCapShare === undefined ? 1e6 * c.serve.capacityPerYear : (c.serve.capacityPerYear * serveCapShare * rest) / m.serveW;
    c.rent.spotCapW = 1e30;
    return { vT, vL, vS: kS * vT };
  }

  const ruleOf = (s: GameState): Action[] => DOMAIN_POLICIES.computeAlloc(s);
  const alloc = (lease: number, serve: number, train: number): Action => ({ type: 'setComputeAllocation', lease, serve, train });

  it('阶段一不做事（调度方 R-7），同样的读数到阶段二才发 setComputeAllocation', () => {
    const s = phase2Base();
    setValues(s, 2, 2.5);
    expect(ruleOf(s)).toEqual([alloc(0, 0.6, 0.4)]);
    const p1 = cloneState(s);
    p1.phase.current = 1;
    expect(ruleOf(p1)).toEqual([]);
    expect(defaultPolicy(p1).some((a) => a.type === 'setComputeAllocation')).toBe(false);
    // M4-I：默认策略进阶段二的第一次询问只换卫星规格档（重型），不跑日常操作（日常操作按换之前的设计算）；先把规格档换好再问
    expect(applyAction(s, { type: 'setSatelliteSizeClass', sizeClass: POLICY_P2_SIZE_CLASS }).ok).toBe(true);
    expect(defaultPolicy(s).filter((a) => a.type === 'setComputeAllocation')).toEqual([alloc(0, 0.6, 0.4)]);
  });

  it('按边际价值排：服务 > 现货 > 训练 → 服务先填到“价值仍高于训练的边际价值”（1 − v_train / v_serve），现货的余地已被占完，其余训练', () => {
    const s = phase2Base();
    setValues(s, 2, 2.5);
    expect(ruleOf(s)).toEqual([alloc(0, 0.6, 0.4)]);
  });

  it('现货 > 服务 > 训练 → 现货先填；服务只留下限 POLICY_COMPUTE_SERVE_MIN_SHARE', () => {
    const s = phase2Base();
    setValues(s, 2.5, 1.75);
    expect(ruleOf(s)).toEqual([alloc(0.6, POLICY_COMPUTE_SERVE_MIN_SHARE, 0.3)]);
  });

  it('训练 > 现货、服务 → 除了服务下限全给训练', () => {
    const s = phase2Base();
    const v = setValues(s, 0.8, 0.9);
    expect(v.vT).toBeGreaterThan(Math.max(v.vL, v.vS));
    expect(ruleOf(s)).toEqual([alloc(0, POLICY_COMPUTE_SERVE_MIN_SHARE, 1 - POLICY_COMPUTE_SERVE_MIN_SHARE)]);
  });

  it('服务需求吃满以后的部分没有价值：服务只填到需求，下一项（现货）接着填', () => {
    const s = phase2Base();
    setValues(s, 2, 2.5, 0.2);
    expect(ruleOf(s)).toEqual([alloc(0.3, 0.2, 0.5)]);
  });

  it('现货与服务价值接近时现在领先的一项占优势（不来回整块翻）；差得多了才换', () => {
    const s = phase2Base();
    setValues(s, 2.5, 2.3); // 服务领先（开局服务一半、现货 0）：2.3 × 1.15 > 2.5，服务先填
    const [a] = ruleOf(s);
    expect(a.type === 'setComputeAllocation' && a.serve > a.lease).toBe(true);
    const t = phase2Base();
    t.compute.alloc = { lease: 0.6, serve: 0.1, train: 0.3 }; // 现货领先：同样的价值，现货先填，目标正是现在的分法，不改
    setValues(t, 2.5, 2.3);
    expect(ruleOf(t)).toEqual([]);
  });

  it('滞回：目标与现在的分法差不过 POLICY_COMPUTE_ALLOC_HYSTERESIS 就不改', () => {
    const s = phase2Base();
    setValues(s, 2, 2.5);
    const [a] = ruleOf(s);
    expect(applyAction(s, a).ok).toBe(true);
    expect(ruleOf(s)).toEqual([]);
    setValues(s, 2, 2.6); // 目标 0.61：差 0.01
    expect(ruleOf(s)).toEqual([]);
  });

  it('回传余量：出租与服务只填到余量（余量以外两者的价值为 0），余量为 0 时全给训练', () => {
    const s = phase2Base();
    const L = Math.min(10e9, activeLeasedW(s.compute));
    const rest = 10e9 - L;
    const room = 0.255 * rest;
    setFleet(s, 2e9, 8e9, (room + L - 2e9) / 8e9);
    summarizeCompute(s);
    setValues(s, 2, 2.5);
    expect(rel(sellableW(s) - L, room)).toBeLessThan(1e-9);
    expect(ruleOf(s)).toEqual([alloc(0, 0.25, 0.75)]);
    // 可卖功率还装不下合同：余量为 0，不论三项价值如何都全给训练（连服务下限也不留）
    const t = phase2Base();
    const Lt = activeLeasedW(t.compute);
    setFleet(t, Lt / 2, 8e9, 0);
    summarizeCompute(t);
    expect(sellableW(t)).toBeLessThan(Lt);
    expect(ruleOf(t)).toEqual([alloc(0, 0, 1)]);
  });
});
