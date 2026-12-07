// M5 B5：阶段五 水星与戴森群（swarm.ts）的行为测试。覆盖率与截获的公式（手算）、遮挡在 τ 很大时仍 ≤ 1、碰撞率与 Lacki 2025 一致
// （覆盖率翻倍 → 碰撞率翻倍）、协调 0 / 1 两端、耀斑频率随日心距的指数与节流、水星可采上限（I-12 的账）、阶段五门槛、
// 种子交接（走真实的小行星带一轮）与回收 / 计算层交接的账、T 不泄露、K 从阶段五起按利用的功率。
//
// 阶段五的状态：tests/fixtures/save-v6-phase4.json（参考线种子 1，刚进阶段四）迁移后答掉待决决策，手拨 phase.current = 5。阶段五以后的科技节点
// 照 m5-belt 的做法用 s.tech.done + recomputeTechEffects 打开。采集面直接连同质量账一起写（addCollectors，I-12 对账）。
// 只测本切片的用例直接调 stepSwarm、手拨 s.day（快；只查 checkSwarmInvariants——整体不变量里的日历一项对不上）；
// 门槛、交接、T 不泄露走 stepDayInPlace（每天查全部不变量）。缺陷份额由引擎算，用例里不写死缺陷的收敛值（DFX 在改缺陷账）。

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DOMAIN_POLICIES } from '../src/sim/policy';
import {
  BRAIN_RECYCLE_YIELD, CHIP_YIELD, COORD_BY_AUTONOMY, DAYS_PER_YEAR, FILM_YIELD, LAYER_YIELD, MERCURY_HEAT_MULT, MERCURY_OUTCRY_CONCEDE_CREDIBILITY,
  MERCURY_OUTCRY_MINED_SHARE, MERCURY_OUTCRY_MIN_VERIFY, MERCURY_OUTCRY_PUSH_CREDIBILITY, MERCURY_SEED_USD_PER_KG, PHASE5_CAPTURED_W, REPL_YIELD,
  SOLAR_STORM_P_PER_YEAR, SWARM_COLLISION_ALERT, SWARM_COLLISION_REF_COVERAGE, SWARM_COLLISION_REF_LOSS_PER_YEAR, SWARM_REORDER_DAYS,
  SWARM_STORM_RIDE_LOSS, SWARM_STORM_SAFE_DAYS, TECH_COLLECTION_FILM_W_PER_KG_MUL, TECH_SWARM_ASSEMBLY_COORD_MUL,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { applyAction, type Action } from '../src/sim/actions';
import { BELT_POWER_W_PER_KG, filmWPerKgBelt } from '../src/sim/belt';
import { checkBrainInvariants } from '../src/sim/brain';
import { playerKardashev, playerPowerW } from '../src/sim/derived';
import { cashOf } from '../src/sim/economy';
import { phaseComplete } from '../src/sim/phases';
import { kardashev, MERCURY_MASS_KG, SOLAR_LUMINOSITY_W, AU_M } from '../src/sim/physics';
import { addPendingSeeds } from '../src/sim/replication';
import { selectAllViews } from '../src/sim/selectors';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import {
  BELT_TO_MERCURY_DAYS, captureFraction, checkSwarmInvariants, collisionLossPerYear, collisionRatePerElementPerYear, coordinationAt,
  filmAreaPerKg, flareRatePerYear, INNER_TO_MERCURY_DAYS, mercuryHeatMult, mercuryMantleKg, mercuryMinableKg, receiveBeltSeeds,
  stepSwarm, SWARM_DAMAGE_PER_COLLISION, SWARM_FLARE_REF, SWARM_ORBIT_YEARS, SWARM_SHELL_M2, swarmPublicView,
} from '../src/sim/swarm';
import { recomputeTechEffects } from '../src/sim/tech';
import { stepDayInPlace } from '../src/sim/tick';
import { deserializeState } from '../src/save/codec';

const E = START.engineering;
const SLOW = 120_000;

// M5 I5a：深空作业有了代做规则（policy.deepSpaceOps）。本文件的用例把深空委托出去只为得到相应的自主修正，计划由用例自己下；
// 写这些用例时深空域的代做规则是空的，这里照旧把它换成空（调度员不改用例下的计划）。
beforeAll(() => { vi.spyOn(DOMAIN_POLICIES, 'deepSpace').mockReturnValue([]); });
afterAll(() => { vi.restoreAllMocks(); });
const json = (x: unknown): string => JSON.stringify(x);
const close = (a: number, b: number, rel = 1e-12): boolean => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

/** 刚进阶段四的状态（参考线种子 1；fixture 迁移后答掉待决决策）。只解析一次，每条用例克隆。 */
const BASE: GameState = (() => {
  const r = deserializeState(readFileSync(new URL('./fixtures/save-v6-phase4.json', import.meta.url), 'utf8'));
  if (!r.ok) throw new Error(r.error);
  const s = r.state;
  while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
  return s;
})();

function ok(s: GameState, a: Action): void {
  const r = applyAction(s, a);
  if (!r.ok) throw new Error(`${a.type} 被拒：${r.message}`);
}

function withTech(s: GameState, ...ids: string[]): void {
  for (const id of ids) if (!s.tech.done.includes(id)) s.tech.done.push(id);
  recomputeTechEffects(s);
}

/** 阶段五（手拨）、能发水星种子、深空自主档 autonomy；一轮按 T_eff = Tfloor 跑。 */
function prep5(autonomy: 0 | 1 | 2 | 3, ...tech: string[]): GameState {
  const s = cloneState(BASE);
  withTech(s, 'selfReplication', 'planetaryMining', ...tech);
  s.phase.current = 5;
  s.phase.enteredDay[5] = s.day;
  ok(s, { type: 'setDelegation', domain: 'deepSpace', autonomy });
  s.world.params.Tsp = s.world.params.Tfloor;
  return s;
}

/** 铺光学厚度 tau 的采集面，质量账一起写（产品 + 已采）。 */
function addCollectors(s: GameState, tau: number): number {
  const w = s.swarm, area = tau * SWARM_SHELL_M2, kg = area / filmAreaPerKg(s);
  w.areaM2 += area; w.collectorKg += kg; w.cum.filmKg += kg;
  w.ledger.productKg += kg; w.minedKg += kg;
  return kg;
}

/** 种子直接到达（种子账 + 待并入）。 */
function arriveSeeds(s: GameState, kg: number): void {
  s.swarm.ledger.seedKg += kg;
  addPendingSeeds(s.swarm.fleet, kg);
}

type Answers = Partial<Record<string, string>>;

function answerAll(s: GameState, answers: Answers = {}): void {
  while (s.events.pending) {
    const p = s.events.pending;
    const r = applyAction(s, { type: 'answerDecision', decisionId: p.id, optionId: answers[p.kind] ?? p.defaultOptionId });
    if (!r.ok) throw new Error(`${p.kind} 答不了：${r.message}`);
  }
}

/** 只推进本切片一天（同 tick 的顺序：先答掉待决决策，按当天 stepSwarm，再 s.day++），查本切片的不变量。 */
function swarmDay(s: GameState, answers: Answers = {}): void {
  answerAll(s, answers);
  stepSwarm(s);
  s.day++;
  const bad = checkSwarmInvariants(s);
  if (bad !== null) throw new Error(`第 ${s.day} 天：${bad}`);
}

/** 整体推进一天（先答掉待决决策），查全部不变量。 */
function day(s: GameState, answers: Answers = {}): void {
  answerAll(s, answers);
  stepDayInPlace(s, { checkInvariants: true });
}

/** 只推进本切片，直到水星舰队完成第 n 轮（进行中的一轮直接跳到结束前一天）。 */
function untilSwarmCycles(s: GameState, n: number, answers: Answers = {}): void {
  for (let k = 0; s.swarm.fleet.cyclesDone < n; k++) {
    const c = s.swarm.fleet.cycle;
    if (c !== null && c.endDay > s.day) s.day = c.endDay;
    swarmDay(s, answers);
    if (k > 1000) throw new Error(`没完成第 ${n} 轮`);
  }
}

// ============================================================================
// 覆盖率、截获与遮挡
// ============================================================================

describe('M5 B5：覆盖率与截获（R-12 的遮挡形式）', () => {
  it('水星轨道球面 4π(0.387 AU)² ≈ 4.21×10²² m²；每 kg 面积 = filmWPerKg ÷ 面密度；采集薄膜节点 ×1.3', () => {
    const r = 0.387 * AU_M;
    expect(close(SWARM_SHELL_M2, 4 * Math.PI * r * r)).toBe(true);
    expect(SWARM_SHELL_M2 / 1e22).toBeCloseTo(4.212, 3);
    const s = prep5(0);
    expect(filmAreaPerKg(s)).toBe(1 / E.filmArealDensity.value);
    withTech(s, 'collectionFilm');
    expect(close(filmAreaPerKg(s), TECH_COLLECTION_FILM_W_PER_KG_MUL / E.filmArealDensity.value)).toBe(true);
  });

  it('手算三点：τ = 0.1 时协调 0 → 1 − e^−0.1、协调 1 → 0.1、协调 0.5 → 两者平均；τ = 2 时协调 1 → 1、协调 0 → 1 − e^−2', () => {
    expect(captureFraction(0.1, 0)).toBeCloseTo(0.0951625820, 9);
    expect(captureFraction(0.1, 1)).toBeCloseTo(0.1, 12);
    expect(captureFraction(0.1, 0.5)).toBeCloseTo((0.1 + 0.0951625820) / 2, 9);
    expect(captureFraction(2, 1)).toBe(1);
    expect(captureFraction(2, 0)).toBeCloseTo(0.8646647168, 9);
    expect(captureFraction(0, 0.3)).toBe(0);
  });

  it('τ 很大时截获份额、遮挡都 ≤ 1，截获 ≤ 太阳光度（I-11）；截获份额随 τ 单调、不超过 τ', () => {
    for (const coord of [0, 0.3, 0.8, 1]) {
      let prev = 0;
      for (const tau of [1e-6, 0.01, 0.1, 0.5, 1, 2, 10, 50, 1e3]) {
        const c = captureFraction(tau, coord);
        expect(c).toBeGreaterThanOrEqual(prev);
        expect(c).toBeLessThanOrEqual(Math.min(1, tau) + 1e-15);
        prev = c;
      }
    }
    const s = prep5(1);
    addCollectors(s, 6); // 1 kg/m² 时 τ ≈ 6.3 就把可采的水星用完了
    swarmDay(s);
    const m = s.swarm.metrics;
    expect(m.opticalDepth).toBeGreaterThan(5.9);
    expect(m.coverage).toBeLessThanOrEqual(1);
    expect(m.coverage).toBeGreaterThan(0.99);
    expect(m.shadeLoss).toBeLessThanOrEqual(1);
    expect(m.shadeLoss).toBeGreaterThan(0.8);
    expect(m.capturedW).toBeLessThanOrEqual(SOLAR_LUMINOSITY_W);
    expect(checkSwarmInvariants(s)).toBeNull();
  });

  it('一天之后：截获 = L☉ × c(τ, 协调)，τ 扣掉当天的碰撞；电功率 = 截获 × filmEfficiency；遮挡 = 1 − c/τ', () => {
    const s = prep5(0);
    addCollectors(s, 0.1);
    swarmDay(s);
    const m = s.swarm.metrics;
    expect(m.coordination).toBe(0);
    const tau1 = 0.1 * (1 - collisionLossPerYear(0.1, 0) / DAYS_PER_YEAR);
    expect(close(m.opticalDepth, tau1, 1e-12)).toBe(true);
    expect(close(m.capturedW, SOLAR_LUMINOSITY_W * (1 - Math.exp(-tau1)), 1e-12)).toBe(true);
    expect(close(m.generationW, m.capturedW * E.filmEfficiency.value)).toBe(true);
    expect(close(m.shadeLoss, 1 - m.coverage / tau1, 1e-9)).toBe(true);
    const v = swarmPublicView(s);
    expect(v.capturedW).toBe(m.capturedW);
    expect(v.gateProgress).toBeCloseTo(m.capturedW / PHASE5_CAPTURED_W, 12);
  });
});

// ============================================================================
// 碰撞（Lacki 2025）
// ============================================================================

describe('M5 B5：碰撞（Lacki 2025：每个元件 2πτ / t_orb 次/年）', () => {
  it('水星轨道周期 0.387^1.5 年；τ = 1 时每个元件约 26 次/年；τ 翻倍 → 碰撞率、年损失都翻倍；标定点 f = 10%、协调 0 时 10%/年', () => {
    expect(SWARM_ORBIT_YEARS).toBeCloseTo(0.2408, 4);
    expect(collisionRatePerElementPerYear(1)).toBeCloseTo(2 * Math.PI / 0.387 ** 1.5, 9);
    expect(collisionRatePerElementPerYear(1)).toBeGreaterThan(26);
    expect(collisionRatePerElementPerYear(1)).toBeLessThan(26.2);
    for (const tau of [0.01, 0.05, 0.1, 0.4]) {
      expect(close(collisionRatePerElementPerYear(2 * tau), 2 * collisionRatePerElementPerYear(tau))).toBe(true);
      expect(close(collisionLossPerYear(2 * tau, 0.3), 2 * collisionLossPerYear(tau, 0.3))).toBe(true);
    }
    expect(close(collisionLossPerYear(SWARM_COLLISION_REF_COVERAGE, 0), SWARM_COLLISION_REF_LOSS_PER_YEAR)).toBe(true);
    expect(SWARM_DAMAGE_PER_COLLISION).toBeCloseTo(SWARM_COLLISION_REF_LOSS_PER_YEAR / (2 * Math.PI * SWARM_COLLISION_REF_COVERAGE / SWARM_ORBIT_YEARS), 12);
    expect(SWARM_DAMAGE_PER_COLLISION).toBeGreaterThan(0.03);
    expect(SWARM_DAMAGE_PER_COLLISION).toBeLessThan(0.045);
  });

  it('每天扣 年损失 / 364：面积与薄膜同比例少，质量从产品账挪进损失账，已采不变（I-12）', () => {
    const s = prep5(0);
    const kg = addCollectors(s, 0.1);
    const mined = s.swarm.minedKg;
    swarmDay(s);
    const w = s.swarm, x = collisionLossPerYear(0.1, 0) / DAYS_PER_YEAR;
    expect(close(w.collectorKg, kg * (1 - x))).toBe(true);
    expect(close(w.ledger.lostKg, kg * x)).toBe(true);
    expect(close(w.cum.collisionLostKg, kg * x)).toBe(true);
    expect(close(w.ledger.productKg, kg * (1 - x))).toBe(true);
    expect(w.minedKg).toBe(mined);
  });

  it(`年损失 ≥ ${SWARM_COLLISION_ALERT * 100}% 开 swarmCollision；重排轨道：${SWARM_REORDER_DAYS} 天没有碰撞、不开新一轮，之后照旧、损失没翻倍不再问`, () => {
    const s = prep5(0);
    addCollectors(s, 0.1);
    swarmDay(s);
    const p = s.events.pending!;
    expect(p.kind).toBe('swarmCollision');
    expect(p.options.map((o) => o.id)).toEqual(['pause', 'raise', 'accept']);
    expect(p.defaultOptionId).toBe('accept');
    arriveSeeds(s, 1e12); // 种子已到：重排期间也不开轮
    swarmDay(s, { swarmCollision: 'pause' });
    const w = s.swarm;
    expect(w.reorderUntilDay).toBe(s.day - 1 + SWARM_REORDER_DAYS);
    expect(w.metrics.collisionLossPerYear).toBe(0);
    expect(w.wait).toBe('reorder');
    expect(w.fleet.cycle).toBeNull();
    const lost = w.ledger.lostKg;
    for (let i = 0; i < SWARM_REORDER_DAYS - 2; i++) swarmDay(s);
    expect(w.ledger.lostKg).toBe(lost);
    expect(w.fleet.cycle).toBeNull();
    expect(collisionAsked(s)).toBe(false);
    for (let i = 0; i < 3; i++) swarmDay(s);
    expect(w.wait).toBe('none');
    expect(w.fleet.cycle).not.toBeNull();
    expect(w.metrics.collisionLossPerYear).toBeGreaterThan(SWARM_COLLISION_ALERT);
    expect(w.ledger.lostKg).toBeGreaterThan(lost);
    expect(collisionAsked(s)).toBe(false); // 回答过、没翻倍：不再问
  });

  it('接受损失：之后年损失涨到回答时的 2 倍才再问；降回警戒线以下重新武装', () => {
    const s = prep5(0);
    addCollectors(s, 0.1);
    swarmDay(s);
    expect(collisionAsked(s)).toBe(true);
    swarmDay(s, { swarmCollision: 'accept' });
    const w = s.swarm;
    expect(w.collisionAlarm).toBe('quiet');
    const q = w.collisionQuietRate;
    expect(q).toBeGreaterThan(0.09);
    addCollectors(s, 0.05); // τ ≈ 0.15：损失 ≈ 1.5 倍，不问
    swarmDay(s);
    expect(collisionAsked(s)).toBe(false);
    addCollectors(s, 0.07); // τ ≈ 0.22：过 2 倍，再问
    swarmDay(s);
    expect(collisionAsked(s)).toBe(true);
    swarmDay(s, { swarmCollision: 'accept' });
    ok(s, { type: 'setDelegation', domain: 'deepSpace', autonomy: 3 }); // 协调 1：损失 0，重新武装
    swarmDay(s);
    expect(w.collisionAlarm).toBe('none');
  });

  it('提高协调档：深空自主档 +1，协调变大、损失变小', () => {
    const s = prep5(1);
    addCollectors(s, 0.2);
    swarmDay(s);
    expect(collisionAsked(s)).toBe(true);
    const before = s.swarm.metrics.collisionLossPerYear;
    expect(before).toBeCloseTo(collisionLossPerYear(s.swarm.metrics.opticalDepth, COORD_BY_AUTONOMY[1]), 12);
    swarmDay(s, { swarmCollision: 'raise' });
    expect(s.oversight.delegations.deepSpace.autonomy).toBe(2);
    expect(s.swarm.metrics.coordination).toBe(coordinationAt(s, 2));
    expect(s.swarm.metrics.collisionLossPerYear).toBeLessThan(before / 5);
    expect(s.swarm.collisionQuietRate).toBeCloseTo(before, 12);
  });
});

function collisionAsked(s: GameState): boolean {
  const ev = s.events;
  return (ev.pending !== null && ev.pending.kind === 'swarmCollision') || ev.queue.some((d) => d.kind === 'swarmCollision');
}

// ============================================================================
// 协调两端
// ============================================================================

describe('M5 B5：Grok 协调（0 / 1 两端）', () => {
  it(`协调 = COORD_BY_AUTONOMY[自主档] × swarmCoordination，夹到 [0, 1]；集群装配 ×${TECH_SWARM_ASSEMBLY_COORD_MUL}`, () => {
    const s = prep5(0);
    for (let a = 0; a <= 3; a++) expect(coordinationAt(s, a)).toBe(COORD_BY_AUTONOMY[a]);
    withTech(s, 'swarmAssembly');
    expect(coordinationAt(s, 1)).toBeCloseTo(COORD_BY_AUTONOMY[1] * TECH_SWARM_ASSEMBLY_COORD_MUL, 12);
    expect(coordinationAt(s, 2)).toBe(1); // 0.8 × 1.25 夹到 1
    expect(coordinationAt(s, 3)).toBe(1);
  });

  it('协调 0（不委托）：随机摆放，截获 1 − e^−τ，碰撞按满额；协调 1（自主档 3）：铺成壳，截获 = min(τ, 1)，没有遮挡与碰撞', () => {
    const a = prep5(0);
    addCollectors(a, 0.2);
    swarmDay(a);
    expect(a.swarm.metrics.coordination).toBe(0);
    expect(a.swarm.metrics.collisionLossPerYear).toBeCloseTo(collisionLossPerYear(a.swarm.metrics.opticalDepth, 0), 12);
    expect(a.swarm.metrics.shadeLoss).toBeGreaterThan(0.09);

    const b = prep5(3);
    const kg = addCollectors(b, 0.2);
    swarmDay(b);
    const m = b.swarm.metrics;
    expect(m.coordination).toBe(1);
    expect(m.collisionLossPerYear).toBe(0);
    expect(m.shadeLoss).toBe(0);
    expect(b.swarm.collectorKg).toBe(kg);
    expect(close(m.capturedW, 0.2 * SOLAR_LUMINOSITY_W)).toBe(true);
    expect(collisionAsked(b)).toBe(false);
    const c = prep5(3);
    addCollectors(c, 3);
    swarmDay(c);
    expect(c.swarm.metrics.capturedW).toBe(SOLAR_LUMINOSITY_W);
    expect(c.swarm.metrics.coverage).toBe(1);
  });
});

// ============================================================================
// 耀斑
// ============================================================================

describe('M5 B5：耀斑（频率 ∝ (1 AU / r)^flareDistanceExponent，期望值时钟，节流）', () => {
  it('1 AU 为 SOLAR_STORM_P_PER_YEAR；水星约 3.3 次/年；r 减半 → 频率 × 2^指数', () => {
    const k = E.flareDistanceExponent.value;
    expect(flareRatePerYear(1)).toBe(SOLAR_STORM_P_PER_YEAR);
    expect(flareRatePerYear(0.387)).toBeCloseTo(SOLAR_STORM_P_PER_YEAR / 0.387 ** k, 12);
    expect(flareRatePerYear(0.387)).toBeGreaterThan(3.2);
    expect(flareRatePerYear(0.387)).toBeLessThan(3.5);
    for (const r of [0.2, 0.387, 0.7, 1]) expect(flareRatePerYear(r / 2) / flareRatePerYear(r)).toBeCloseTo(2 ** k, 10);
  });

  it('一年来 floor(3.34) = 3 次：第一次开决策（默认收拢），节流期内的按常设应对自动处理；收拢期间截获为 0；没有采集面时不计', () => {
    const s = prep5(3);
    for (let i = 0; i < 30; i++) swarmDay(s);
    expect(s.swarm.flareClock).toBe(0); // 没有采集面不走
    addCollectors(s, 0.05);
    const rate = flareRatePerYear(0.387);
    let firstAsk = -1, stowSeen = false;
    for (let i = 0; i < DAYS_PER_YEAR; i++) {
      swarmDay(s);
      const p = s.events.pending;
      if (p !== null && p.kind === 'solarStorm') {
        expect(p.ref).toBe(SWARM_FLARE_REF);
        expect(p.options.map((o) => o.id)).toEqual(['safe', 'ride']);
        if (firstAsk < 0) firstAsk = i;
      }
      if (s.day < s.swarm.stowUntilDay && s.events.pending === null) {
        stowSeen = true;
        expect(s.swarm.metrics.capturedW).toBe(0);
      }
    }
    expect(firstAsk).toBe(Math.ceil(DAYS_PER_YEAR / rate) - 1);
    expect(s.swarm.cum.flares).toBe(Math.floor(rate));
    expect(s.swarm.cum.flareAsks).toBe(1);
    expect(stowSeen).toBe(true);
    expect(s.swarm.ledger.lostKg).toBe(0);
    expect(s.orbital.stormSafeUntilDay).toBe(BASE.orbital.stormSafeUntilDay); // 地球轨道的太阳风暴不受影响
  });

  it(`常设应对“硬扛”、回答也选硬扛：每次损失 ${SWARM_STORM_RIDE_LOSS * 100}% 的采集面，记进损失账`, () => {
    const s = prep5(3);
    const kg = addCollectors(s, 0.05);
    ok(s, { type: 'setStormPolicy', policy: 'ride' });
    for (let i = 0; i < DAYS_PER_YEAR; i++) swarmDay(s, { solarStorm: 'ride' });
    answerAll(s, { solarStorm: 'ride' });
    const n = s.swarm.cum.flares;
    expect(n).toBe(3);
    expect(close(s.swarm.collectorKg, kg * (1 - SWARM_STORM_RIDE_LOSS) ** n, 1e-12)).toBe(true);
    expect(close(s.swarm.cum.flareLostKg, kg - s.swarm.collectorKg, 1e-9)).toBe(true);
    expect(s.swarm.stowUntilDay).toBe(0);
  });
});

// ============================================================================
// 门槛与 K
// ============================================================================

describe('M5 B5：阶段五门槛（截获 3.8×10²⁵ W）与 K（阶段五起按利用的功率）', () => {
  it('协调 1、τ = 0.1：截获 0.1 L☉ ≥ 门槛，第二天进入阶段六；协调 0 同样的面积不过；τ = 0.098 不过', () => {
    const a = prep5(3);
    addCollectors(a, 0.1);
    day(a);
    expect(a.phase.current).toBe(6);

    const b = prep5(0);
    addCollectors(b, 0.1);
    day(b, { swarmCollision: 'accept' });
    expect(b.swarm.metrics.capturedW).toBeLessThan(PHASE5_CAPTURED_W);
    expect(b.phase.current).toBe(5);

    const c = prep5(3);
    addCollectors(c, 0.098);
    day(c);
    expect(phaseComplete(c)).toBe(false);
    expect(c.phase.current).toBe(5);
  }, SLOW);

  it('K：阶段五起 = 卡尔达舍夫(playerPowerW + 小行星带发电 + max(截获, 套娃脑 harnessed))；阶段四不变', () => {
    const s = prep5(3);
    s.swarm.metrics.capturedW = 1e24;
    const p = playerPowerW(s) + s.belt.metrics.generationW + Math.max(1e24, s.brain.metrics.harnessedW);
    expect(playerKardashev(s)).toBe(kardashev(p));
    s.phase.current = 4;
    expect(playerKardashev(s)).toBe(playerPowerW(s) > 0 ? kardashev(playerPowerW(s)) : 0);
  });
});

// ============================================================================
// 一轮、热与物质、可采上限
// ============================================================================

describe('M5 B5：一轮（M_heat、M_matter）与水星可采上限（I-12）', () => {
  it(`M_heat = ${MERCURY_HEAT_MULT}，液滴散热后 = 1；开轮锁进 parts.heat、parts.matter（物质倍数来自 C5，≥ 1）；送电系数 1`, () => {
    const s = prep5(3);
    expect(mercuryHeatMult(s)).toBe(MERCURY_HEAT_MULT);
    arriveSeeds(s, 1e12);
    swarmDay(s);
    const c = s.swarm.fleet.cycle!;
    expect(c.parts.heat).toBe(MERCURY_HEAT_MULT);
    expect(c.parts.matter).toBeGreaterThanOrEqual(1);
    expect(c.powerFactor).toBe(1);
    expect(c.inputKg).toBe(1e12);
    withTech(s, 'dropletRadiator');
    expect(mercuryHeatMult(s)).toBe(1);
  });

  it('一轮结束：新工厂 + 产品都算水星的物质；薄膜 ×FILM_YIELD 进采集面、芯片 ×CHIP_YIELD 进计算环；账对得上', () => {
    const s = prep5(3);
    ok(s, { type: 'setFleetPlan', fleet: 'mercury', share: 0.6, verify: 0 });
    ok(s, { type: 'setSwarmSplit', collectors: 0.75, compute: 0.25, layers: 0 });
    arriveSeeds(s, 1e15);
    swarmDay(s);
    const f = s.swarm.fleet, K = f.fleetKg, d = f.defectShare;
    untilSwarmCycles(s, 1);
    const w = s.swarm;
    const grown = f.fleetKg - K;
    const inKg = K * (1 - d) * (1 - 0.6);
    expect(close(grown, K * (1 - d) * 0.6 * REPL_YIELD, 1e-9)).toBe(true);
    expect(close(w.collectorKg + w.ledger.lostKg, inKg * 0.75 * FILM_YIELD, 1e-9)).toBe(true);
    expect(close(w.computeKg, inKg * 0.25 * CHIP_YIELD, 1e-9)).toBe(true);
    expect(close(w.minedKg, grown + inKg * (0.75 * FILM_YIELD + 0.25 * CHIP_YIELD), 1e-9)).toBe(true);
    expect(w.areaM2).toBeGreaterThan(0);
    expect(w.computeW).toBeLessThanOrEqual(w.metrics.capturedW * 0.5 + 1e-6);
  });

  it('可采上限：这一轮新采的超过剩余时新工厂与产品同比例缩到正好填满，之后停在“采完了”；已采 ≤ 上限，I-12 每天成立', () => {
    const s = prep5(3);
    const cap = mercuryMinableKg();
    expect(cap).toBe(MERCURY_MASS_KG * E.mercuryMinableShare.value);
    expect(mercuryMantleKg()).toBeCloseTo(MERCURY_MASS_KG * (1 - E.mercuryCoreMassShare.value), 0);
    // 已经采了 cap − 1.5e21（放在计算环里，不铺面积），舰队 1e21
    const w = s.swarm, fill = cap - 1.5e21;
    w.computeKg = fill; w.ledger.productKg = fill; w.minedKg = fill;
    ok(s, { type: 'setFleetPlan', fleet: 'mercury', share: 0.5, verify: 1 });
    ok(s, { type: 'setSwarmSplit', collectors: 0, compute: 1, layers: 0 });
    arriveSeeds(s, 1e21);
    untilSwarmCycles(s, 2, { mercuryOutcry: 'push' });
    expect(w.minedKg).toBeLessThanOrEqual(cap * (1 + 1e-12));
    expect(w.minedKg).toBeGreaterThan(cap * (1 - 1e-9));
    swarmDay(s);
    expect(w.wait).toBe('matter');
    expect(w.fleet.cycle).toBeNull();
    expect(s.events.log.some((e) => e.kind === 'swarm' && e.text.includes('采完了'))).toBe(true);
    const v = swarmPublicView(s);
    expect(v.coreStarted).toBe(true);
    expect(v.matterMult).toBeGreaterThan(1);
  });
});

// ============================================================================
// 交接：种子（真实的小行星带一轮）、回收、计算层
// ============================================================================

describe('M5 B5：交接的账', () => {
  it(`小行星带一轮结束分出水星种子：按 2.7 → 0.387 AU 霍曼（${BELT_TO_MERCURY_DAYS} 天）排进 seeds；到达时种子账 + 待并入；阶段五开第一轮`, () => {
    const s = cloneState(BASE);
    withTech(s, 'selfReplication', 'planetaryMining');
    ok(s, { type: 'setDelegation', domain: 'deepSpace', autonomy: 3 });
    s.world.params.Tsp = s.world.params.Tfloor;
    const K0 = 2e9, share = 0.6, msplit = 0.5;
    ok(s, { type: 'setFleetPlan', fleet: 'belt', share, verify: 0 });
    ok(s, { type: 'setBeltSplit', fab: 0, local: 0.5, inner: 0, chips: 0, mercurySeeds: msplit });
    addPendingSeeds(s.belt.fleet, K0);
    const film = (4 * K0 * BELT_POWER_W_PER_KG * 1.01) / filmWPerKgBelt(s);
    s.belt.filmLocalKg += film; s.belt.cum.filmKg += film;
    s.belt.vitamins.stockKg += 1e9; s.belt.cum.vitaminsArrivedKg += 1e9;
    day(s);
    const bf = s.belt.fleet;
    expect(bf.cycle).not.toBeNull();
    let K = bf.fleetKg, d = bf.defectShare;
    for (let k = 0; bf.cyclesDone < 1; k++) {
      K = bf.fleetKg; d = bf.defectShare;
      day(s);
      if (k > 2000) throw new Error('小行星带第一轮没完成');
    }
    const sent = s.swarm.seeds;
    expect(sent.length).toBe(1);
    const kg = K * (1 - d) * (1 - share) * msplit * REPL_YIELD;
    expect(close(sent[0].kg, kg, 1e-9)).toBe(true);
    expect(sent[0].from).toBe('belt');
    expect(sent[0].arriveDay - sent[0].departDay).toBe(BELT_TO_MERCURY_DAYS);
    expect(s.swarm.cum.beltSeedsKg).toBe(sent[0].kg);
    expect(BELT_TO_MERCURY_DAYS).toBeGreaterThan(340);
    expect(BELT_TO_MERCURY_DAYS).toBeLessThan(355);
    const arrive = sent[0].arriveDay, got = sent[0].kg;
    ok(s, { type: 'setBeltSplit', fab: 0, local: 1, inner: 0, chips: 0, mercurySeeds: 0 });
    while (s.day <= arrive) day(s);
    const w = s.swarm;
    expect(w.seeds.length).toBe(0);
    expect(w.ledger.seedKg).toBe(got);
    expect(w.fleet.pendingKg).toBe(got);
    expect(w.minedKg).toBe(0);
    expect(w.fleet.cycle).toBeNull(); // 阶段四只待命
    expect(w.wait).toBe('phase');
    expect(checkSwarmInvariants(s)).toBeNull();
    s.phase.current = 5; s.phase.enteredDay[5] = s.day;
    day(s);
    expect(w.fleet.cycle?.inputKg).toBe(got);
    expect(w.fleet.pendingKg).toBe(0);
  }, SLOW);

  it('receiveBeltSeeds：kg ≤ 0 不动；满 64 批并进最后一批', () => {
    const s = prep5(3);
    const before = json(s.swarm);
    receiveBeltSeeds(s, 0);
    receiveBeltSeeds(s, -5);
    expect(json(s.swarm)).toBe(before);
    for (let i = 0; i < 70; i++) receiveBeltSeeds(s, 10);
    expect(s.swarm.seeds.length).toBe(64);
    expect(s.swarm.seeds[63].kg).toBe(70);
    expect(s.swarm.cum.beltSeedsKg).toBe(700);
    expect(checkSwarmInvariants(s)).toBeNull();
  });

  it(`回收（C5 的 recycleFleet）：舰队少 x，计算层得到 x × ${BRAIN_RECYCLE_YIELD}，其余进损失账；已采不变，两边的账都对`, () => {
    const s = prep5(3);
    arriveSeeds(s, 1e15);
    swarmDay(s);
    const w = s.swarm, mined = w.minedKg, rec0 = s.brain.ledger.receivedKg;
    ok(s, { type: 'recycleFleet', kg: 4e14 });
    expect(w.fleet.fleetKg).toBe(6e14);
    expect(close(s.brain.ledger.receivedKg - rec0, 4e14 * BRAIN_RECYCLE_YIELD)).toBe(true);
    expect(close(w.ledger.productKg, 4e14 * BRAIN_RECYCLE_YIELD)).toBe(true);
    expect(close(w.ledger.lostKg, 4e14 * (1 - BRAIN_RECYCLE_YIELD))).toBe(true);
    expect(close(w.layersKg, 4e14 * BRAIN_RECYCLE_YIELD)).toBe(true);
    expect(w.minedKg).toBe(mined);
    expect(checkSwarmInvariants(s)).toBeNull();
    expect(checkBrainInvariants(s)).toBeNull();
    ok(s, { type: 'recycleFleet', kg: 1e20 }); // 拿不了比舰队多的
    expect(w.fleet.fleetKg).toBe(0);
    expect(checkSwarmInvariants(s)).toBeNull();
    const snap = json(s.swarm);
    ok(s, { type: 'recycleFleet', kg: 1e10 }); // 空舰队：什么都不变
    expect(json(s.swarm)).toBe(snap);
  });

  it(`阶段六 split.layers 的产品 ×${LAYER_YIELD} 交给 brain.receiveLayerProductKg；productKg 照样加`, () => {
    const s = prep5(3);
    s.phase.current = 6; s.phase.enteredDay[6] = s.day;
    ok(s, { type: 'setFleetPlan', fleet: 'mercury', share: 0.5, verify: 0 });
    ok(s, { type: 'setSwarmSplit', collectors: 0.5, compute: 0, layers: 0.5 });
    arriveSeeds(s, 1e15);
    swarmDay(s);
    const f = s.swarm.fleet, K = f.fleetKg, d = f.defectShare, rec0 = s.brain.ledger.receivedKg;
    untilSwarmCycles(s, 1);
    const layers = K * (1 - d) * 0.5 * 0.5 * LAYER_YIELD;
    expect(close(s.swarm.layersKg, layers, 1e-9)).toBe(true);
    expect(close(s.brain.ledger.receivedKg - rec0, layers, 1e-9)).toBe(true);
    expect(s.swarm.ledger.productKg).toBeGreaterThan(layers);
    expect(checkBrainInvariants(s)).toBeNull();
  });
});

// ============================================================================
// 行动、水星抗议、阶段 < 5
// ============================================================================

describe('M5 B5：行动、水星抗议、阶段 < 5 不做事', () => {
  it(`内侧种子：要 mercuryMining；花 ${MERCURY_SEED_USD_PER_KG} 美元/kg；${INNER_TO_MERCURY_DAYS} 天后到达，当天并入开轮；from = 'belt' 被拒；被拒不改状态`, () => {
    const s = cloneState(BASE);
    const snap = json(s);
    expect(applyAction(s, { type: 'launchMercurySeeds', kg: 1e6, from: 'inner' }).ok).toBe(false);
    expect(applyAction(s, { type: 'setFleetPlan', fleet: 'mercury', share: 0.5, verify: 0 }).ok).toBe(false);
    expect(applyAction(s, { type: 'setSwarmSplit', collectors: 0.5, compute: 0.5, layers: 0 }).ok).toBe(false);
    expect(json(s)).toBe(snap);
    const p = prep5(3);
    const cash0 = cashOf(p, 'spacex');
    expect(applyAction(p, { type: 'launchMercurySeeds', kg: 1e6, from: 'belt' }).ok).toBe(false);
    expect(applyAction(p, { type: 'setSwarmSplit', collectors: 0.5, compute: 0, layers: 0.5 }).ok).toBe(false); // 计算层阶段六
    ok(p, { type: 'launchMercurySeeds', kg: 1e6, from: 'inner' });
    expect(INNER_TO_MERCURY_DAYS).toBeGreaterThan(100);
    expect(INNER_TO_MERCURY_DAYS).toBeLessThan(110);
    expect(close(cash0 - cashOf(p, 'spacex'), 1e6 * MERCURY_SEED_USD_PER_KG, 1e-9)).toBe(true);
    expect(p.swarm.cum.innerSeedsUsd).toBe(1e6 * MERCURY_SEED_USD_PER_KG);
    const arrive = p.swarm.seeds[0].arriveDay;
    expect(arrive - p.day).toBe(INNER_TO_MERCURY_DAYS);
    while (p.day < arrive) swarmDay(p);
    expect(p.swarm.ledger.seedKg).toBe(0);
    swarmDay(p);
    expect(p.swarm.ledger.seedKg).toBe(1e6);
    expect(p.swarm.fleet.cycle?.inputKg).toBe(1e6);
  });

  it('水星抗议：已采到水星质量的千分之一开一次；让步 → 信誉 +、验证档 ≥ 抽检、之后不能设不验证；硬推 → 信誉 −', () => {
    const s = prep5(3);
    const line = MERCURY_OUTCRY_MINED_SHARE * MERCURY_MASS_KG;
    const w = s.swarm;
    w.computeKg = line * 0.99; w.ledger.productKg = line * 0.99; w.minedKg = line * 0.99;
    swarmDay(s);
    expect(s.events.pending).toBeNull();
    w.computeKg += line * 0.02; w.ledger.productKg += line * 0.02; w.minedKg += line * 0.02;
    swarmDay(s);
    expect(s.events.pending?.kind).toBe('mercuryOutcry');
    const b = cloneState(s);
    s.projects.credibility = 50;
    const cred = s.projects.credibility;
    swarmDay(s, { mercuryOutcry: 'concede' });
    expect(w.outcry).toBe('conceded');
    expect(w.fleet.verify).toBeGreaterThanOrEqual(MERCURY_OUTCRY_MIN_VERIFY);
    expect(s.projects.credibility).toBeCloseTo(cred + MERCURY_OUTCRY_CONCEDE_CREDIBILITY, 9);
    expect(applyAction(s, { type: 'setFleetPlan', fleet: 'mercury', share: 0.5, verify: 0 }).ok).toBe(false);
    for (let i = 0; i < 5; i++) swarmDay(s);
    expect(s.events.pending).toBeNull(); // 只开一次
    b.projects.credibility = 50;
    swarmDay(b, { mercuryOutcry: 'push' });
    expect(b.swarm.outcry).toBe('pushed');
    expect(b.projects.credibility).toBeCloseTo(50 + MERCURY_OUTCRY_PUSH_CREDIBILITY, 9);
    ok(b, { type: 'setFleetPlan', fleet: 'mercury', share: 0.5, verify: 0 });
  });

  it('阶段 < 4：什么都不做、不抽随机数；阶段四：种子到达只待命，不开轮', () => {
    const s = createInitialState(3);
    s.swarm.seeds.push({ kg: 5, departDay: 0, arriveDay: 0, from: 'inner' });
    const before = json([s.swarm, s.rng]);
    stepSwarm(s);
    expect(json([s.swarm, s.rng])).toBe(before);
    const p = cloneState(BASE);
    withTech(p, 'planetaryMining');
    receiveBeltSeeds(p, 1e9);
    p.swarm.seeds[0].arriveDay = p.day;
    const rng = json(p.rng);
    swarmDay(p);
    expect(p.swarm.fleet.pendingKg).toBe(1e9);
    expect(p.swarm.fleet.cycle).toBeNull();
    expect(p.swarm.wait).toBe('phase');
    expect(json(p.rng)).toBe(rng);
  });
});

// ============================================================================
// T 不泄露
// ============================================================================

describe('M5 B5：T 不泄露（同一状态换隐藏的 T，第一轮结束之前公开视图、日志、决策逐字相同）', () => {
  it('Tsp ∈ {Tfloor, 0.5, 2}：开轮、碰撞、耀斑、进行中每天的 swarmPublicView、selectAllViews 与 events 相同；第一轮的结束日不同', () => {
    const base = prep5(1);
    ok(base, { type: 'setFleetPlan', fleet: 'mercury', share: 0.7, verify: 1 });
    addCollectors(base, 0.03);
    arriveSeeds(base, 1e14);
    const fl = base.world.params.Tfloor;
    const vs = [fl, 0.5, 2].map((t) => {
      const s = cloneState(base);
      s.world.params.Tsp = Math.max(t, fl);
      return s;
    });
    let days = 0;
    for (;;) {
      for (const s of vs) day(s);
      if (vs.some((s) => s.swarm.fleet.cyclesDone > 0)) break;
      days++;
      const ref = json([swarmPublicView(vs[0]), selectAllViews(vs[0]), vs[0].events]);
      for (let i = 1; i < vs.length; i++) expect(json([swarmPublicView(vs[i]), selectAllViews(vs[i]), vs[i].events]), `第 ${days} 天`).toBe(ref);
    }
    expect(days).toBeGreaterThan(20);
    expect(vs[0].swarm.cum.flares + vs[0].swarm.cum.collisionLostKg).toBeGreaterThan(0);
    expect(vs.map((s) => s.swarm.fleet.cyclesDone)).not.toEqual([1, 1, 1]);
  }, SLOW);

  it('公开视图里没有隐藏量的键（endDay、Tsp、Tfloor）', () => {
    const s = prep5(3);
    arriveSeeds(s, 1e12);
    addCollectors(s, 0.01);
    swarmDay(s);
    const text = json(swarmPublicView(s));
    for (const k of ['endDay', 'Tsp', 'Tfloor', 'trueDays']) expect(text.includes(`"${k}"`), k).toBe(false);
  });
});
