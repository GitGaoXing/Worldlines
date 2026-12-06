// 节奏回归（PLAN「校准、平衡与测试」）：参考世界线上，默认策略作为自动玩家，阶段一用时落在目标内。
// 改了 balance.ts 的游戏性常数或默认策略之后，这里偏离就失败。跑法与 `npm run simulate -- 20 1 --line reference` 相同。
import { describe, expect, it } from 'vitest';
import { PACING_TARGET_MINUTES, PACING_TOLERANCE, DECISION_DENSITY_MINUTES } from '../src/data/balance';
import { bottleneckOrder, runPhase1, type Phase1Run } from '../tools/simulate';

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
