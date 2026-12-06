// 节奏回归（PLAN「校准、平衡与测试」）：参考世界线上，默认策略作为自动玩家，阶段一、阶段二用时落在目标内。
// 改了 balance.ts 的游戏性常数或默认策略之后，这里偏离就失败。跑法与 `npm run simulate -- 20 1 --line reference` 相同；
// 阶段二只抽查几个种子（控制测试时长），20 个种子的全量闸门是 `npm run simulate -- 20 1 --check`。
import { describe, expect, it } from 'vitest';
import { PACING_TARGET_MINUTES, PACING_TOLERANCE, DECISION_DENSITY_MINUTES } from '../src/data/balance';
import { bottleneckOrder, runPhase1, runPhases, type Phase1Run, type PhasesRun } from '../tools/simulate';

/** 规范种子（参考世界线）。 */
const CANONICAL_SEED = 1;
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const [T_LO, T_HI] = PACING_TARGET_MINUTES[0];
const BAND_LO = T_LO * (1 - PACING_TOLERANCE), BAND_HI = T_HI * (1 + PACING_TOLERANCE);

const runs: Phase1Run[] = SEEDS.map((seed) => runPhase1(seed, { line: 'reference', maxYears: 10, lean: true }));
const canonical = runs.find((r) => r.seed === CANONICAL_SEED)!;

describe('阶段一节奏（参考世界线）', () => {
  it(`规范种子 ${CANONICAL_SEED} 的阶段一用时落在 ${T_LO}–${T_HI} 分钟`, () => {
    expect(canonical.reached).toBe(true);
    expect(canonical.minutes!).toBeGreaterThanOrEqual(T_LO);
    expect(canonical.minutes!).toBeLessThanOrEqual(T_HI);
  });
  it('20 个种子里至少八成落在目标的 ±25% 以内', () => {
    const ok = runs.filter((r) => r.minutes !== null && r.minutes >= BAND_LO && r.minutes <= BAND_HI).length;
    expect(ok / runs.length).toBeGreaterThanOrEqual(0.8);
  });
  it('决策密度：平均每 1–2 分钟一个', () => {
    const per = runs.map((r) => r.minutesPerDecision!);
    const mean = per.reduce((a, b) => a + b, 0) / per.length;
    expect(mean).toBeGreaterThanOrEqual(DECISION_DENSITY_MINUTES[0]);
    expect(mean).toBeLessThanOrEqual(DECISION_DENSITY_MINUTES[1]);
  });
  it('瓶颈（真实读数）：每个种子的阶段一里至少出现三种类型；资金真的有吃紧的日子', () => {
    for (const r of runs) expect(bottleneckOrder(r).length, `种子 ${r.seed}`).toBeGreaterThanOrEqual(3);
    // 资金读数说真话以后，“先资金、后电力”在现在的方程下不成立：电力（燃气轮机额度）先卡，资金在扩建高峰时才吃紧。
    // 这里记下自然顺序，顺序变了就提醒（见 PROGRESS / 交接报告）。
    const powerFirst = runs.filter((r) => {
      const p = r.bottleneckFirstDay.power, c = r.bottleneckFirstDay.cash;
      return p !== null && (c === null || p < c);
    }).length;
    expect(powerFirst / runs.length).toBeGreaterThanOrEqual(0.8);
    expect(runs.reduce((a, r) => a + r.cashOverDays, 0)).toBeGreaterThan(0);
  });
  it('单个种子的整段阶段一模拟远小于 1 秒', () => {
    const t0 = performance.now();
    runPhase1(CANONICAL_SEED, { line: 'reference', lean: true });
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

// M4-I：阶段二。抽查规范种子、前几个种子和参考线上最慢的种子 11（Terafab 一期拖期抽得重，约 83 分钟，离 ±25% 的上沿最近）。
const P2_SEEDS = [1, 2, 3, 4, 5, 11];
const [T2_LO, T2_HI] = PACING_TARGET_MINUTES[1];
const P2_BAND_LO = T2_LO * (1 - PACING_TOLERANCE), P2_BAND_HI = T2_HI * (1 + PACING_TOLERANCE);
const p2Runs: PhasesRun[] = P2_SEEDS.map((seed) => runPhases(seed, { line: 'reference', toPhase: 3, maxYears: 25, lean: true }));
const phase2Of = (r: PhasesRun) => r.phases.find((p) => p.phase === 2)!;

describe('阶段二节奏（参考世界线，抽查几个种子）', () => {
  it(`抽查的种子都走完阶段二，用时落在目标 ${T2_LO}–${T2_HI} 分钟的 ±25% 以内；规范种子 ${CANONICAL_SEED} 落在目标内`, () => {
    for (const r of p2Runs) {
      expect([r.reachedPhase, r.stoppedBy], `种子 ${r.seed}`).toEqual([3, 'phase']);
      const m = phase2Of(r).minutes!;
      expect(m, `种子 ${r.seed}`).toBeGreaterThanOrEqual(P2_BAND_LO);
      expect(m, `种子 ${r.seed}`).toBeLessThanOrEqual(P2_BAND_HI);
    }
    const c = phase2Of(p2Runs.find((r) => r.seed === CANONICAL_SEED)!).minutes!;
    expect(c).toBeGreaterThanOrEqual(T2_LO);
    expect(c).toBeLessThanOrEqual(T2_HI);
  });
  // PLAN 阶段二：“主瓶颈是发射频率和芯片”；钱在扩建高峰吃紧（参考线 20 个种子里 19 个是 发射 → 资金 → …… → 芯片，另一个人手插在资金前）
  it('瓶颈轮换：每个种子都是发射先卡、芯片最后到，中间资金卡过', () => {
    for (const r of p2Runs) {
      const order = bottleneckOrder(phase2Of(r));
      expect(order[0], `种子 ${r.seed}：${order.join('→')}`).toBe('launch');
      expect(order[order.length - 1], `种子 ${r.seed}：${order.join('→')}`).toBe('chips');
      expect(order, `种子 ${r.seed}`).toContain('cash');
    }
  });
  it('决策密度：平均每 1–2 分钟一个', () => {
    const per = p2Runs.map((r) => phase2Of(r).minutesPerDecision!);
    const mean = per.reduce((a, b) => a + b, 0) / per.length;
    expect(mean).toBeGreaterThanOrEqual(DECISION_DENSITY_MINUTES[0]);
    expect(mean).toBeLessThanOrEqual(DECISION_DENSITY_MINUTES[1]);
  });
});
