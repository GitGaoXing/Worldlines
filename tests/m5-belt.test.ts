// M5 A5：阶段四 小行星带（belt.ts）的行为测试。一轮的账（开始扣配套、结束交付、质量守恒）、停摆（等配套 / 断电）与恢复、缺陷三种处理、
// 门槛三项、送电锁定（中途改 beamW 下一轮才生效）、配套随科技与芯片厂下降、T 不泄露（同一状态不同 T 的公开视图逐字相同）、
// setBeltSplit 的阶段五校验、beltTug 项目给的拖船运力与排期、条约。
//
// 阶段四的状态：tests/fixtures/save-v6-phase4.json（参考线种子 1，刚进阶段四）迁移后答掉待决决策。阶段四以后的科技节点在一波里仍锁着（W-1），
// 测试照 m5-foundation 的做法用 s.tech.done + recomputeTechEffects 打开。舰队直接经 replication.addPendingSeeds 放种子，
// 就地薄膜与配套库存连同 belt.cum 的账一起写（不变量对账）。缺陷份额只有引擎能写（I-9）：缺陷那几条用例连同 stamp 一起改，造“已经泛滥”的状态。

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BELT_FAB_KG, BELT_SEED_FILM_SHARE, BELT_SEED_USD_PER_KG, BELT_TREATY_MIN_VERIFY, BELT_TREATY_SIGN_CREDIBILITY, BELT_TUG_BACKLOG_MAX_DAYS,
  BELT_VITAMIN_ASK_GAP_DAYS, BELT_VITAMIN_ORDER_CASH_SHARE, BELT_VITAMIN_SHARE_MATURE, BELT_VITAMIN_USD_PER_KG, BELT_FAST_COST_MULT, BELT_FAST_TRANSIT_DAYS, DEFECT_ALARM,
  DEFECT_QUARANTINE_CYCLES, DEFECT_QUARANTINE_MULT, DEFECT_RUNAWAY, FILM_YIELD, PHASE4_IMPORT_FREE_DAYS, PHASE4_SPACE_POWER_W, REPL_YIELD,
  DAYS_PER_YEAR, POLICY_BELT_SEED_KG, POLICY_BELT_TUG_LOAD_DAYS,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { applyAction, type Action } from '../src/sim/actions';
import {
  BELT_HOHMANN_DAYS, BELT_POWER_W_PER_KG, beltPublicView, checkBeltInvariants, defectOutputMult, filmWPerKgBelt, filmWPerKgInner, quoteShipment,
  vitaminPlan, vitaminShare,
} from '../src/sim/belt';
import { cashOf } from '../src/sim/economy';
import { phaseComplete, phaseThresholds } from '../src/sim/phases';
import { addPendingSeeds, scaleDefects } from '../src/sim/replication';
import { previewBeltShipment, selectAllViews, selectBelt } from '../src/sim/selectors';
import { cloneState, type GameState } from '../src/sim/state';
import { recomputeTechEffects, techEffect } from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';
import { defaultPolicy, DOMAIN_POLICIES } from '../src/sim/policy';
import { deserializeState } from '../src/save/codec';

const E = START.engineering;
/** 跑几百天的用例的超时，毫秒（每天查不变量）。 */
const SLOW = 120_000;

// M5 I5a：深空作业有了代做规则（policy.deepSpaceOps）。本文件的用例把深空委托到档三只为让自主修正 = 1、一轮跑得短，计划由用例自己下；
// 写这些用例时深空域的代做规则是空的，这里照旧把它换成空（调度员不改用例下的计划）。默认策略本身（defaultPolicy）不受影响。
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

/** 阶段四、深空自主档 3；一轮按 T_eff = Tfloor 跑（短，测试用；T 本身不进任何断言之外的地方）。 */
function prep(...tech: string[]): GameState {
  const s = cloneState(BASE);
  withTech(s, 'selfReplication', ...tech);
  ok(s, { type: 'setDelegation', domain: 'deepSpace', autonomy: 3 });
  s.world.params.Tsp = s.world.params.Tfloor;
  return s;
}

/** 放 kg 工厂进舰队（待命，下一轮并入），薄膜与配套库存连同累计账一起加。 */
function seedFleet(s: GameState, kg: number, o: { filmKg?: number; vitaminsKg?: number } = {}): void {
  addPendingSeeds(s.belt.fleet, kg);
  const film = o.filmKg ?? 0, vit = o.vitaminsKg ?? 0;
  s.belt.filmLocalKg += film;
  s.belt.cum.filmKg += film;
  s.belt.vitamins.stockKg += vit;
  s.belt.cum.vitaminsArrivedKg += vit;
}

/** 让 kg 工厂电够用的就地薄膜，kg。 */
const filmFor = (s: GameState, kg: number): number => (kg * BELT_POWER_W_PER_KG * 1.01) / filmWPerKgBelt(s);

type Answers = Partial<Record<string, string>>;

/** 推进一天（先答掉待决决策：answers 里有的按它，否则默认选项），查不变量。 */
function day(s: GameState, answers: Answers = {}): void {
  while (s.events.pending) {
    const p = s.events.pending;
    const r = applyAction(s, { type: 'answerDecision', decisionId: p.id, optionId: answers[p.kind] ?? p.defaultOptionId });
    if (!r.ok) throw new Error(`${p.kind} 答不了：${r.message}`);
  }
  stepDayInPlace(s, { checkInvariants: true });
}

/** 推进到小行星带舰队完成第 n 轮的那一天（含）为止；返回用了几天。 */
function untilCycles(s: GameState, n: number, answers: Answers = {}, max = 3000): number {
  let k = 0;
  while (s.belt.fleet.cyclesDone < n) {
    day(s, answers);
    if (++k > max) throw new Error(`${max} 天内没完成第 ${n} 轮`);
  }
  return k;
}

const logTexts = (s: GameState, from: number): string[] => s.events.log.filter((e) => e.seq >= from && e.kind === 'belt').map((e) => e.text);

// ============================================================================
// 一轮的账
// ============================================================================

describe('M5 A5：一轮的账（开始扣配套、结束交付、质量守恒）', () => {
  it('开始时一次扣掉这一轮的配套（进窗口）；进行中 K 与薄膜不动；结束时新工厂并进 K、产品按 split 成薄膜，同一天开下一轮', () => {
    const s = prep();
    const K0 = 2e9, share = 0.6;
    ok(s, { type: 'setFleetPlan', fleet: 'belt', share, verify: 0 });
    seedFleet(s, K0, { filmKg: filmFor(s, 4 * K0), vitaminsKg: 1e9 });
    const v0 = s.belt.vitamins.stockKg;
    const expVit = K0 * share * REPL_YIELD * E.replicationVitaminShare.value;
    expect(close(beltPublicView(s).next.vitaminsKg, expVit)).toBe(true); // 待命的工厂算进下一轮的 K
    day(s);
    const b = s.belt, f = b.fleet;
    expect(f.cycle).not.toBeNull();
    expect(f.fleetKg).toBe(K0);
    expect(f.pendingKg).toBe(0);
    expect(close(f.cycle!.vitaminsKg, expVit)).toBe(true);
    expect(close(b.vitamins.stockKg, v0 - expVit)).toBe(true);
    expect(b.cum.vitaminsUsedKg).toBe(f.cycle!.vitaminsKg);
    expect(b.vitamins.usedWeekKg.reduce((x, y) => x + y, 0)).toBe(Math.ceil(expVit));
    expect(b.metrics.importFreeDays).toBe(0);
    expect(b.wait).toBe('none');
    const film0 = b.filmLocalKg, cum0 = b.cum.filmKg;
    // 进行中：K、薄膜、库存都不动
    for (let i = 0; i < 5; i++) day(s);
    expect(f.fleetKg).toBe(K0);
    expect(b.filmLocalKg).toBe(film0);
    expect(close(b.vitamins.stockKg, v0 - expVit)).toBe(true);
    untilCycles(s, 1);
    const newKg = K0 * share * REPL_YIELD;
    const productKg = K0 * (1 - share);
    expect(close(f.fleetKg, K0 + newKg)).toBe(true);
    expect(close(b.filmLocalKg - film0, productKg * FILM_YIELD)).toBe(true);
    expect(close(b.cum.filmKg - cum0, productKg * FILM_YIELD)).toBe(true);
    // 质量守恒：新工厂 + 产品投入 = 有效工厂 × (s × 产率 + 1 − s)
    expect(close((f.fleetKg - K0) + (b.filmLocalKg - film0) / FILM_YIELD, K0 * (share * REPL_YIELD + 1 - share))).toBe(true);
    // 同一天先结束再开始下一轮：第二轮的输入就是长大后的 K，又扣了一次配套
    expect(f.cycle).not.toBeNull();
    expect(f.cycle!.n).toBe(2);
    expect(f.cycle!.inputKg).toBe(f.fleetKg);
    expect(b.cum.vitaminsUsedKg).toBeGreaterThan(expVit);
    expect(checkBeltInvariants(s)).toBeNull();
  }, SLOW);

  it('种子到达：BELT_SEED_FILM_SHARE 是就地薄膜，其余是待命工厂；种子里的配套进窗口', () => {
    const s = prep();
    const kg = 1e9;
    s.belt.seeds.push({ kg, departDay: s.day - 10, arriveDay: s.day, route: 'hohmann' });
    s.belt.cum.seedsKg += kg;
    day(s);
    expect(close(s.belt.cum.filmKg, kg * BELT_SEED_FILM_SHARE)).toBe(true);
    expect(s.belt.seeds.length).toBe(0);
    // 薄膜够这批工厂用电吗：不够也开轮（电少只让一轮变慢）
    expect(s.belt.fleet.cycle === null ? s.belt.wait : 'running').not.toBe('power');
  }, SLOW);
});

// ============================================================================
// 停摆与恢复
// ============================================================================

describe('M5 A5：停摆（等配套 / 断电）与恢复', () => {
  it('配套不够：停在“等配套”、不开轮、记停摆天数；配套到库的那天恢复', () => {
    const s = prep();
    seedFleet(s, 1e9, { filmKg: filmFor(s, 1e9) });
    ok(s, { type: 'setFleetPlan', fleet: 'belt', share: 0.5, verify: 0 });
    const seq0 = s.events.nextLogSeq;
    for (let i = 0; i < 4; i++) day(s);
    expect(s.belt.wait).toBe('vitamins');
    expect(s.belt.fleet.cycle).toBeNull();
    expect(s.belt.stallDays).toBe(4);
    expect(beltPublicView(s).waitText).toBe('等地球配套');
    const need = beltPublicView(s).next.vitaminsKg;
    expect(need).toBeGreaterThan(0);
    // 一批配套今天到
    s.belt.vitamins.inTransit.push({ kg: need, arriveDay: s.day });
    s.belt.cum.vitaminsOrderedKg += need;
    day(s);
    expect(s.belt.wait).toBe('none');
    expect(s.belt.fleet.cycle).not.toBeNull();
    expect(s.belt.stallDays).toBe(4);
    const t = logTexts(s, seq0);
    expect(t.some((x) => x.includes('停下：等地球配套'))).toBe(true);
    expect(t.some((x) => x.includes('恢复复制'))).toBe(true);
  }, SLOW);

  it('断电（没有就地薄膜也没有送电）：停在“断电”；没有 powerBeaming 不能送电；研究后送电，第二天开轮，e 按送到的电算', () => {
    const s = prep();
    seedFleet(s, 1e9, { vitaminsKg: 1e9 });
    for (let i = 0; i < 3; i++) day(s);
    expect(s.belt.wait).toBe('power');
    expect(s.belt.stallDays).toBe(3);
    const needW = s.belt.metrics.needW;
    expect(close(needW, 1e9 * BELT_POWER_W_PER_KG)).toBe(true);
    const eff = E.powerBeamEfficiencyAu.value;
    const r = applyAction(s, { type: 'setBeamPower', w: needW / eff });
    expect(r.ok ? 'ok' : r.code).toBe('blocked');
    expect(s.belt.beamW).toBe(0);
    withTech(s, 'solarBackbone');
    ok(s, { type: 'setBeamPower', w: (0.5 * needW) / eff });
    day(s);
    expect(s.belt.wait).toBe('none');
    const c = beltPublicView(s).fleet.cycle!;
    expect(c).not.toBeNull();
    expect(close(c.powerFactor, 0.5, 1e-9)).toBe(true);
    expect(c.parts.power).toBeGreaterThan(1);
    expect(s.belt.stallDays).toBe(3);
  }, SLOW);
});

// ============================================================================
// 送电锁定
// ============================================================================

describe('M5 A5：送电锁定（中途改 beamW 下一轮才生效）', () => {
  it('一轮开始时锁定 e 与送电；中途加大送电只改“下一轮”的预览；下一轮开始时才换上；送电期间按少卖的 SPS 电扣钱', () => {
    const s = prep('solarBackbone');
    const K0 = 1e9, eff = E.powerBeamEfficiencyAu.value;
    ok(s, { type: 'setFleetPlan', fleet: 'belt', share: 1, verify: 0 });
    seedFleet(s, K0, { vitaminsKg: 1e9 });
    const w1 = (0.4 * K0 * BELT_POWER_W_PER_KG) / eff;
    ok(s, { type: 'setBeamPower', w: w1 });
    day(s);
    const f = s.belt.fleet;
    expect(f.cycle).not.toBeNull();
    expect(close(f.cycle!.powerFactor, 0.4, 1e-9)).toBe(true);
    expect(s.belt.beamLockedW).toBe(w1);
    const w2 = 3 * w1;
    ok(s, { type: 'setBeamPower', w: w2 });
    day(s);
    expect(s.belt.beamW).toBe(w2);
    expect(s.belt.beamLockedW).toBe(w1);
    expect(close(f.cycle!.powerFactor, 0.4, 1e-9)).toBe(true);
    expect(beltPublicView(s).next.powerFactor).toBe(1);
    expect(beltPublicView(s).current!.knownMult).toBe(f.cycle!.knownMult);
    expect(s.belt.cum.beamUsd).toBeGreaterThan(0);
    untilCycles(s, 1);
    // 第二轮：K 翻倍，送电 3 × 0.4 / 2 = 0.6
    expect(f.cycle).not.toBeNull();
    expect(s.belt.beamLockedW).toBe(w2);
    expect(close(f.cycle!.powerFactor, 0.6, 1e-9)).toBe(true);
  }, SLOW);

  it('送电按 SPS 发电封顶；没在跑时锁定的送电为 0', () => {
    const s = prep('solarBackbone');
    const g = s.orbital.sps.metrics.generationW;
    expect(g).toBeGreaterThan(0);
    ok(s, { type: 'setBeamPower', w: 10 * g });
    expect(beltPublicView(s).power.beamSendableW).toBe(g);
    expect(s.belt.beamLockedW).toBe(0);
  }, SLOW);
});

// ============================================================================
// 缺陷三种处理
// ============================================================================

/** 跑着第一轮、缺陷份额已经是 d 的舰队（造状态：连同 I-9 的 stamp 一起改）。 */
function runaway(d: number, share = 0.5): GameState {
  const s = prep();
  ok(s, { type: 'setFleetPlan', fleet: 'belt', share, verify: 0 });
  seedFleet(s, 1e9, { filmKg: filmFor(s, 8e9), vitaminsKg: 1e9 });
  day(s);
  const f = s.belt.fleet;
  f.defectShare = d;
  f.stamp.defect = d;
  return s;
}

describe('M5 A5：缺陷（警报、清除、隔离复检、不管、泛滥时的产出折扣）', () => {
  it('d ≥ DEFECT_ALARM 时一轮结束开 defectRunaway（默认隔离复检）；同时开条约', () => {
    const s = runaway(0.3);
    untilCycles(s, 1, { spaceTreaty: 'refuse' });
    expect(s.belt.fleet.defectShare).toBeGreaterThanOrEqual(DEFECT_ALARM);
    expect(s.events.pending?.kind).toBe('defectRunaway');
    expect(s.events.pending?.defaultOptionId).toBe('quarantine');
    expect(s.events.queue.some((q) => q.kind === 'spaceTreaty')).toBe(true);
    expect(s.belt.defectAlarm).toBe('open');
  }, SLOW);

  it('清除：带缺陷的工厂拆掉，K × (1 − d)，d 归零', () => {
    const s = runaway(0.3);
    untilCycles(s, 1);
    const f = s.belt.fleet, K = f.fleetKg, d = f.defectShare;
    day(s, { defectRunaway: 'clear', spaceTreaty: 'refuse' });
    expect(close(f.fleetKg, K * (1 - d), 1e-9)).toBe(true);
    expect(f.defectShare).toBe(0);
    expect(s.belt.defectAlarm).toBe('none');
  }, SLOW);

  it(`隔离复检：接下来 ${DEFECT_QUARANTINE_CYCLES} 轮强制全检，缺陷被稀释，期间不再报警；之后换回玩家的验证档`, () => {
    const s = runaway(0.3);
    const ans = { defectRunaway: 'quarantine', spaceTreaty: 'refuse' };
    untilCycles(s, 1, ans);
    const d1 = s.belt.fleet.defectShare;
    day(s, ans);
    expect(s.belt.quarantineLeft).toBe(DEFECT_QUARANTINE_CYCLES);
    expect(beltPublicView(s).next.verify).toBe(2);
    // 第二轮是警报当天开的（玩家的档）；第三、四轮强制全检
    expect(s.belt.fleet.cycle!.verify).toBe(0);
    untilCycles(s, 2, ans);
    expect(s.events.pending?.kind).not.toBe('defectRunaway');
    expect(s.belt.fleet.cycle!.verify).toBe(2);
    expect(s.belt.fleet.verify).toBe(0);
    untilCycles(s, 3, ans);
    expect(s.belt.fleet.cycle!.verify).toBe(2);
    expect(s.belt.quarantineLeft).toBe(0);
    untilCycles(s, 4, ans);
    expect(s.belt.fleet.cycle!.verify).toBe(0);
    expect(s.belt.fleet.defectShare).toBeLessThan(d1 * 0.6);
  }, SLOW);

  it('隔离复检每轮结束 scaleDefects(×DEFECT_QUARANTINE_MULT)：不丢质量；玩家的那一轮不修；两轮后 d 小于原来的 0.15 倍', () => {
    const s = runaway(0.3);
    // M5 I5a 解锁阶段四节点以后，研究队列几天内就会做完月壤屏蔽（replicationDefect ×0.5）；先做完，免得它在中途改 ε
    withTech(s, 'regolithShield');
    const ans = { defectRunaway: 'quarantine', spaceTreaty: 'refuse' };
    const f = s.belt.fleet;
    untilCycles(s, 1, ans);
    const dAlarm = f.defectShare;
    day(s, ans);
    untilCycles(s, 2, ans); // 第二轮是玩家的档，不修
    expect(s.belt.quarantineCycle).toBe(true); // 第三轮（强制全检）已开
    expect(f.defectShare).toBeGreaterThanOrEqual(dAlarm);
    // 第三轮结束：newKg = K·s·Y·om，坏的 = d·K + ε·好后代 + 坏后代，然后 × 0.3
    const K = f.fleetKg, d = f.defectShare, om = defectOutputMult(d);
    const eps = 0.02 * 0.05 * techEffect(s, 'replicationDefect') * (1 + 2 * d) * 0.5;
    const good = K * (1 - d) * 0.5 * om, bad = K * d * 0.5 * om;
    const dFin = (K * d + eps * good + bad) / (K + good + bad);
    untilCycles(s, 3, ans);
    expect(close(f.fleetKg, K + good + bad, 1e-9)).toBe(true); // scaleDefects 不丢质量
    expect(close(f.defectShare, DEFECT_QUARANTINE_MULT * dFin, 1e-9)).toBe(true);
    const d3 = f.defectShare;
    untilCycles(s, 4, ans);
    expect(s.belt.quarantineCycle).toBe(false);
    expect(f.defectShare).toBeLessThan(d3 * 0.5);
    expect(f.defectShare).toBeLessThan(dAlarm * 0.15);
  }, SLOW);

  it('不管：缺陷在警戒线以上不再提醒；回到警戒线以下重新武装', () => {
    const s = runaway(0.3);
    const ans = { defectRunaway: 'ignore', spaceTreaty: 'refuse' };
    untilCycles(s, 1, ans);
    day(s, ans);
    expect(s.belt.defectAlarm).toBe('ignored');
    untilCycles(s, 2, ans);
    expect(s.belt.fleet.defectShare).toBeGreaterThanOrEqual(DEFECT_ALARM);
    expect(s.events.pending?.kind).not.toBe('defectRunaway');
    // 坏工厂也复制，d 不会自己掉回去：玩家（这里直接调 scaleDefects）修好以后，下一轮结束才重新武装
    scaleDefects(s, s.belt.fleet, 0.1);
    expect(s.belt.fleet.defectShare).toBeLessThan(DEFECT_ALARM);
    untilCycles(s, s.belt.fleet.cyclesDone + 1, ans);
    expect(s.belt.fleet.defectShare).toBeLessThan(DEFECT_ALARM);
    expect(s.belt.defectAlarm).toBe('none');
  }, SLOW);

  it('d ≥ DEFECT_RUNAWAY 时坏工厂抢原料：有效产出乘 1 − 2(d − 0.5)', () => {
    expect(defectOutputMult(0)).toBe(1);
    expect(defectOutputMult(DEFECT_RUNAWAY)).toBe(1);
    expect(defectOutputMult(0.6)).toBeCloseTo(0.8, 12);
    expect(defectOutputMult(1)).toBe(0);
    const s = runaway(0.6, 1);
    const K = s.belt.fleet.fleetKg;
    expect(beltPublicView(s).defect.outputMult).toBeCloseTo(0.8, 12);
    untilCycles(s, 1);
    expect(close(s.belt.fleet.fleetKg - K, K * 1 * 0.8 * REPL_YIELD, 1e-9)).toBe(true); // 全部后代（好 + 坏）× om
  }, SLOW);
});

// ============================================================================
// 配套随科技与芯片厂下降
// ============================================================================

describe('M5 A5：配套占比随科技与芯片厂下降', () => {
  it('起步 0.05；月壤屏蔽 ×0.5；不低于成熟闭合度；乘 (1 − 芯片厂进度)；建成后为 0', () => {
    const s = prep();
    expect(vitaminShare(s)).toBe(E.replicationVitaminShare.value);
    withTech(s, 'regolithShield');
    expect(close(vitaminShare(s), E.replicationVitaminShare.value * 0.5)).toBe(true);
    s.belt.fab.progressKg = BELT_FAB_KG / 2;
    expect(close(vitaminShare(s), E.replicationVitaminShare.value * 0.5 * 0.5)).toBe(true);
    const t = cloneState(s);
    t.tech.effects.replicationDefect = 1e-6;
    expect(close(vitaminShare(t), BELT_VITAMIN_SHARE_MATURE * 0.5)).toBe(true);
    s.belt.fab.progressKg = BELT_FAB_KG;
    s.belt.fab.done = true;
    expect(vitaminShare(s)).toBe(0);
  }, SLOW);

  it('产品分给芯片厂：建成后配套为 0，91 天后“不靠补给”满；建成前分芯片被拒、建成后分给芯片厂被拒', () => {
    const s = prep('microFab');
    const K0 = 4e9, share = 0.5;
    ok(s, { type: 'setFleetPlan', fleet: 'belt', share, verify: 0 });
    let r = applyAction(s, { type: 'setBeltSplit', fab: 0, local: 0.5, inner: 0, chips: 0.5, mercurySeeds: 0 });
    expect(r.ok ? 'ok' : r.code).toBe('blocked');
    ok(s, { type: 'setBeltSplit', fab: 1, local: 0, inner: 0, chips: 0, mercurySeeds: 0 });
    seedFleet(s, K0, { filmKg: filmFor(s, 16 * K0), vitaminsKg: 1e9 });
    day(s);
    const v1 = s.belt.fleet.cycle!.vitaminsKg;
    expect(v1).toBeGreaterThan(0);
    expect(vitaminPlan(s).needHiKg).toBe(0); // 这一轮的产品够建成芯片厂：之后不再要配套
    untilCycles(s, 1);
    expect(s.belt.fab.done).toBe(true);
    expect(s.belt.fab.doneDay).toBe(s.day - 1);
    expect(s.belt.metrics.selfSufficient).toBe(true);
    expect(s.belt.fleet.cycle!.vitaminsKg).toBe(0);
    // 溢出的部分成了就地薄膜
    expect(close(s.belt.fab.progressKg, BELT_FAB_KG)).toBe(true);
    r = applyAction(s, { type: 'setBeltSplit', fab: 0.5, local: 0.5, inner: 0, chips: 0, mercurySeeds: 0 });
    expect(r.ok ? 'ok' : r.code).toBe('blocked');
    ok(s, { type: 'setBeltSplit', fab: 0, local: 0.5, inner: 0, chips: 0.5, mercurySeeds: 0 });
    // 13 周之后窗口全 0
    for (let i = 0; i < PHASE4_IMPORT_FREE_DAYS + 7; i++) day(s);
    expect(s.belt.metrics.importFreeDays).toBe(PHASE4_IMPORT_FREE_DAYS);
  }, SLOW);
});

// ============================================================================
// 门槛三项
// ============================================================================

describe('M5 A5：阶段四门槛三项（太空功率、就地造芯片、91 天不靠补给）', () => {
  /** 舰队在、芯片厂建成、窗口全 0、内侧薄膜够 PHASE4_SPACE_POWER_W：三项都满的状态（造状态）。 */
  function full(): GameState {
    const s = prep('microFab');
    seedFleet(s, 1e9, { filmKg: filmFor(s, 1e9) });
    const b = s.belt;
    b.fab.progressKg = BELT_FAB_KG; b.fab.done = true; b.fab.doneDay = s.day; b.cum.filmKg += BELT_FAB_KG;
    const inner = PHASE4_SPACE_POWER_W / filmWPerKgInner(s);
    b.filmInnerKg = inner; b.cum.filmKg += inner;
    return s;
  }

  it('三项都满：phaseComplete 为真，第二天进入阶段五', () => {
    const s = full();
    stepDayInPlace(s, { checkInvariants: true });
    // 推进的这一天里门槛读数已更新；phases 在本日末尾判定
    expect(s.phase.current).toBe(5);
  }, SLOW);

  it('缺任何一项都不过：太空功率不够、芯片厂没建成、最近 13 周动用过配套', () => {
    const a = full();
    a.belt.filmInnerKg *= 0.5; a.belt.cum.filmKg -= a.belt.filmInnerKg;
    day(a);
    expect(phaseThresholds(a).find((t) => t.key === 'spaceW')!.done).toBe(false);
    expect(a.phase.current).toBe(4);

    const b = full();
    b.belt.fab.progressKg = BELT_FAB_KG * 0.99; b.belt.fab.done = false; b.belt.fab.doneDay = -1; b.belt.cum.filmKg -= BELT_FAB_KG * 0.01;
    b.belt.vitamins.stockKg = 1e9; b.belt.cum.vitaminsArrivedKg += 1e9;
    day(b);
    expect(b.phase.current).toBe(4);
    expect(phaseThresholds(b).find((t) => t.key === 'microFab')!.done).toBe(false);
    expect(phaseThresholds(b).find((t) => t.key === 'importFree')!.done).toBe(false); // 这一轮刚扣了配套
    expect(b.belt.metrics.importFreeDays).toBe(0);

    const c = full();
    const slot = Math.floor(c.day / 7) % 13;
    c.belt.vitamins.usedWeekKg[slot] = 5; c.belt.cum.importLoggedKg += 5;
    day(c);
    expect(c.phase.current).toBe(4);
    expect(phaseComplete(c)).toBe(false);
    expect(c.belt.metrics.importFreeDays).toBeLessThan(PHASE4_IMPORT_FREE_DAYS);
    const v = beltPublicView(c).threshold;
    expect(v.spacePowerW).toBeGreaterThanOrEqual(PHASE4_SPACE_POWER_W);
    expect(v.fabDone).toBe(true);
  }, SLOW);
});

// ============================================================================
// T 不泄露
// ============================================================================

describe('M5 A5：T 不泄露（同一状态换隐藏的 T，第一轮结束之前公开视图、日志、决策逐字相同）', () => {
  it('Tsp ∈ {Tfloor, 0.5, 2}：等配套、开轮、送电、进行中每天的 selectAllViews 与 events 相同；第一轮的结束日不同', () => {
    const base = prep('solarBackbone', 'microFab');
    ok(base, { type: 'setFleetPlan', fleet: 'belt', share: 0.7, verify: 1 });
    ok(base, { type: 'setBeltSplit', fab: 0.5, local: 0.5, inner: 0, chips: 0, mercurySeeds: 0 });
    seedFleet(base, 2e9, { filmKg: filmFor(base, 1e9) });
    ok(base, { type: 'setBeamPower', w: (0.3e9 * BELT_POWER_W_PER_KG) / E.powerBeamEfficiencyAu.value });
    base.belt.vitamins.inTransit.push({ kg: 1e9, arriveDay: base.day + 5 });
    base.belt.cum.vitaminsOrderedKg += 1e9;
    const fl = base.world.params.Tfloor;
    const vs = [fl, 0.5, 2].map((t) => {
      const s = cloneState(base);
      s.world.params.Tsp = Math.max(t, fl);
      return s;
    });
    let days = 0, started = false;
    for (;;) {
      for (const s of vs) day(s);
      if (vs.some((s) => s.belt.fleet.cyclesDone > 0)) break;
      days++;
      started ||= vs[0].belt.fleet.cycle !== null;
      const ref = json([selectAllViews(vs[0]), vs[0].events, beltPublicView(vs[0])]);
      for (let i = 1; i < vs.length; i++) expect(json([selectAllViews(vs[i]), vs[i].events, beltPublicView(vs[i])]), `第 ${days} 天`).toBe(ref);
    }
    expect(started).toBe(true);
    expect(days).toBeGreaterThan(20);
    expect(vs.map((s) => s.belt.fleet.cyclesDone)).not.toEqual([1, 1, 1]);
  }, SLOW);

  it('公开视图与 selectBelt 里没有隐藏量的键（endDay、Tsp、Tfloor）', () => {
    const s = prep();
    seedFleet(s, 1e9, { filmKg: filmFor(s, 1e9), vitaminsKg: 1e9 });
    day(s);
    const text = json([beltPublicView(s), selectBelt(s), previewBeltShipment(s, 'seeds', 1e9, 'hohmann')]);
    for (const k of ['endDay', 'Tsp', 'Tfloor', 'trueDays']) expect(text.includes(`"${k}"`), k).toBe(false);
  }, SLOW);
});

// ============================================================================
// 行动校验
// ============================================================================

describe('M5 A5：行动校验（setBeltSplit 的阶段五校验、阶段三以前关着、被拒不改状态）', () => {
  it('水星种子要 mercuryMining（或预研完 planetaryMining）；份额之和不是 1 的形状被拒', () => {
    const s = prep();
    const before = json(s.belt);
    const r = applyAction(s, { type: 'setBeltSplit', fab: 0, local: 0.5, inner: 0, chips: 0, mercurySeeds: 0.5 });
    expect(r.ok ? 'ok' : r.code).toBe('blocked');
    expect(json(s.belt)).toBe(before);
    const p = cloneState(s);
    p.tech.preResearched.push('planetaryMining');
    expect(applyAction(p, { type: 'setBeltSplit', fab: 0, local: 0.5, inner: 0.5, chips: 0, mercurySeeds: 1 }).ok).toBe(false);
    ok(p, { type: 'setBeltSplit', fab: 0, local: 0.25, inner: 0.25, chips: 0, mercurySeeds: 0.5 });
    expect(p.belt.split).toEqual({ fab: 0, local: 0.25, inner: 0.25, chips: 0, mercurySeeds: 0.5 });
    withTech(s, 'planetaryMining');
    ok(s, { type: 'setBeltSplit', fab: 0, local: 0.5, inner: 0, chips: 0, mercurySeeds: 0.5 });
    expect(checkBeltInvariants(s)).toBeNull();
  }, SLOW);

  it('芯片厂份额要 microFab；阶段三以前（没有预研自复制）一律关着', () => {
    const s = prep();
    expect(applyAction(s, { type: 'setBeltSplit', fab: 1, local: 0, inner: 0, chips: 0, mercurySeeds: 0 }).ok).toBe(false);
    const early = cloneState(BASE);
    early.phase.current = 3;
    const before = json(early.belt);
    for (const a of [
      { type: 'setBeltSplit', fab: 0, local: 1, inner: 0, chips: 0, mercurySeeds: 0 },
      { type: 'setBeamPower', w: 0 },
      { type: 'setFleetPlan', fleet: 'belt', share: 0.5, verify: 1 },
      { type: 'launchBeltSeeds', kg: 1e6, route: 'hohmann' },
      { type: 'orderVitamins', kg: 1e6, route: 'hohmann' },
    ] as Action[]) {
      const r = applyAction(early, a);
      expect(r.ok ? 'ok' : r.code, a.type).toBe('blocked');
    }
    expect(json(early.belt)).toBe(before);
  }, SLOW);
});

// ============================================================================
// 拖船、种子、配套下单
// ============================================================================

describe('M5 A5：beltTug 项目给的拖船运力、排期、配套下单', () => {
  /** 立项 beltTug（size kg/年）并让它在下一天完工（只改进度，完工走 projects 的正常路径）。 */
  function withTug(s: GameState, size: number): void {
    ok(s, { type: 'startProject', template: 'beltTug', size, powerSource: null });
    const p = s.projects.list[s.projects.list.length - 1];
    expect(p.template).toBe('beltTug');
    p.workDays = p.trueDays;
    day(s);
    expect(p.status).toBe('done');
  }

  it('没有拖船不能发；完工后运力 = 规模；一批占用 kg × 364 ÷ 运力 天，排在上一批后面；排期最多一年；快速航线贵、快', () => {
    const s = prep();
    expect(quoteShipment(s, 'seeds', 1e9, 'hohmann').blocked).not.toBeNull();
    expect(applyAction(s, { type: 'launchBeltSeeds', kg: 1e9, route: 'hohmann' }).ok).toBe(false);
    const tug = 2e9;
    withTug(s, tug);
    expect(s.belt.tugKgPerYear).toBe(tug);
    expect(beltPublicView(s).tug.kgPerYear).toBe(tug);
    const cash0 = cashOf(s, 'spacex');
    const q = quoteShipment(s, 'seeds', 1e9, 'hohmann');
    expect(q.blocked).toBeNull();
    expect(q.tugDays).toBe(Math.ceil((1e9 * 364) / tug));
    expect(q.arriveDay - q.departDay).toBe(BELT_HOHMANN_DAYS);
    expect(q.costUsd).toBe(1e9 * (BELT_SEED_USD_PER_KG + E.replicationSeedVitaminShare.value * BELT_VITAMIN_USD_PER_KG));
    ok(s, { type: 'launchBeltSeeds', kg: 1e9, route: 'hohmann' });
    expect(cash0 - cashOf(s, 'spacex')).toBeCloseTo(q.costUsd, -3);
    expect(s.belt.seeds[0]).toEqual({ kg: 1e9, departDay: q.departDay, arriveDay: q.arriveDay, route: 'hohmann' });
    expect(s.belt.vitamins.usedWeekKg.reduce((x, y) => x + y, 0)).toBe(Math.ceil(1e9 * E.replicationSeedVitaminShare.value));
    const q2 = quoteShipment(s, 'vitamins', 1e8, 'fast');
    expect(q2.departDay).toBe(q.departDay + Math.ceil((1e8 * BELT_FAST_COST_MULT * 364) / tug));
    expect(q2.arriveDay - q2.departDay).toBe(BELT_FAST_TRANSIT_DAYS);
    expect(q2.costUsd).toBe(1e8 * BELT_VITAMIN_USD_PER_KG);
    const big = quoteShipment(s, 'seeds', 3e9, 'hohmann');
    expect(big.blocked).not.toBeNull();
    expect(big.maxKg).toBeLessThan(3e9);
    expect(quoteShipment(s, 'seeds', big.maxKg, 'hohmann').departDay - s.day).toBeLessThanOrEqual(BELT_TUG_BACKLOG_MAX_DAYS);
    expect(previewBeltShipment(s, 'seeds', 1e9, 'hohmann')).toEqual(quoteShipment(s, 'seeds', 1e9, 'hohmann'));
  }, SLOW);

  it('种子在途时提醒订配套（默认按 80% 上沿，经拖船、到库进库存）；选“不下”之后隔 BELT_VITAMIN_ASK_GAP_DAYS 天再问', () => {
    const s = prep('microFab');
    withTug(s, 4e9);
    ok(s, { type: 'setFleetPlan', fleet: 'belt', share: 0.8, verify: 0 });
    ok(s, { type: 'launchBeltSeeds', kg: 1e9, route: 'hohmann' });
    const u = cloneState(s);
    ok(s, { type: 'setBeltSplit', fab: 1, local: 0, inner: 0, chips: 0, mercurySeeds: 0 });
    const t = cloneState(s);
    day(s);
    expect(s.events.pending?.kind).toBe('vitaminOrder');
    const plan = vitaminPlan(s);
    expect(plan.orderHiKg).toBeGreaterThan(0);
    expect(plan.needHiKg).toBeGreaterThanOrEqual(plan.needMedianKg);
    day(s);
    expect(s.belt.cum.vitaminsOrderedKg).toBe(plan.orderHiKg);
    expect(s.belt.vitamins.inTransit.length).toBe(1);
    // 不下
    day(t, { vitaminOrder: 'skip' });
    const askDay = t.belt.vitaminAskDay;
    expect(t.belt.cum.vitaminsOrderedKg).toBe(0);
    day(t, { vitaminOrder: 'skip' });
    expect(askDay - (t.day - 2)).toBe(BELT_VITAMIN_ASK_GAP_DAYS);
    for (let i = 0; i < 20; i++) day(t, { vitaminOrder: 'skip' });
    expect(t.events.pending?.kind).not.toBe('vitaminOrder');
    // 产品不分给芯片厂：配套永远要，按 80% 上沿复利推出来的建议量很大；一次最多花掉现金的 BELT_VITAMIN_ORDER_CASH_SHARE
    day(u);
    expect(u.events.pending?.kind).toBe('vitaminOrder');
    const big = vitaminPlan(u).orderHiKg;
    const cash = cashOf(u, 'spacex');
    day(u);
    const bought = u.belt.cum.vitaminsOrderedKg;
    expect(bought).toBeGreaterThan(0);
    expect(bought).toBeLessThan(big);
    expect(bought * BELT_VITAMIN_USD_PER_KG).toBeLessThanOrEqual(BELT_VITAMIN_ORDER_CASH_SHARE * cash * 1.001);
  }, SLOW);

  // M5 I5a：默认策略有了阶段四的深空作业（原用例“从不立项 beltTug”是 A5 时默认策略还没管小行星带）
  it('默认策略阶段四开头立一艘 beltTug（种子要拖船），规模让种子在 POLICY_BELT_TUG_LOAD_DAYS 天内装完；不重复立项（阶段四跑 120 天）', () => {
    const s = cloneState(BASE);
    advance(s, 120, { policy: defaultPolicy });
    const tugs = s.projects.list.filter((p) => p.template === 'beltTug');
    expect(tugs.length).toBe(1);
    expect(tugs[0].size).toBeGreaterThanOrEqual((POLICY_BELT_SEED_KG * DAYS_PER_YEAR) / POLICY_BELT_TUG_LOAD_DAYS);
  }, SLOW);
});

// ============================================================================
// 条约
// ============================================================================

describe('M5 A5：小行星采矿条约（第一轮结束时问一次）', () => {
  it('签约：信誉加、验证档至少抽检、之后不能设成不验证；拒签：信誉减、档自己定', () => {
    const s = prep();
    seedFleet(s, 1e9, { filmKg: filmFor(s, 4e9), vitaminsKg: 1e9 });
    ok(s, { type: 'setFleetPlan', fleet: 'belt', share: 0.5, verify: 0 });
    untilCycles(s, 1);
    expect(s.events.pending?.kind).toBe('spaceTreaty');
    const t = cloneState(s);
    const c0 = s.projects.credibility;
    day(s, { spaceTreaty: 'sign' });
    expect(s.belt.treaty).toBe('signed');
    expect(s.projects.credibility - c0).toBeCloseTo(BELT_TREATY_SIGN_CREDIBILITY, 9);
    expect(s.belt.fleet.verify).toBe(BELT_TREATY_MIN_VERIFY);
    expect(applyAction(s, { type: 'setFleetPlan', fleet: 'belt', share: 0.5, verify: 0 }).ok).toBe(false);
    day(t, { spaceTreaty: 'refuse' });
    expect(t.belt.treaty).toBe('refused');
    expect(t.projects.credibility).toBeLessThan(c0);
    ok(t, { type: 'setFleetPlan', fleet: 'belt', share: 0.5, verify: 0 });
    untilCycles(t, 2);
    expect(t.events.pending?.kind).not.toBe('spaceTreaty');
  }, SLOW);
});
