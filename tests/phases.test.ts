// 阶段门槛（src/sim/phases.ts）：阶段一的三项条件、达成后进入阶段二并记日志；阶段二、三的判定在 M4 地基接上
// （读 optimus、lunar 切片；这里的测试直接改切片的量）；阶段四以后只显示、还不判定。
import { describe, expect, it } from 'vitest';
import {
  PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS, PHASE2_OPTIMUS_PER_YEAR, PHASE2_ORBITAL_COMPUTE_W,
  PHASE3_MOON_MASS_SHARE, PHASE3_SPACE_POWER_W,
} from '../src/data/balance';
import { moonMassShare, playerSpacePowerW } from '../src/sim/lunar';
import { LAST_JUDGED_PHASE, PHASE_LABELS, phaseComplete, phaseName, phaseThresholds, stepPhases } from '../src/sim/phases';
import { selectPhase } from '../src/sim/selectors';
import { createInitialState, type GameState } from '../src/sim/state';

const fresh = (): GameState => createInitialState(1, { worldLine: 'reference' });

/** 把阶段一的三项条件直接摆到达标。 */
function meetPhase1(s: GameState): void {
  s.launch.starship.maxShipReflights = PHASE1_SHIP_REFLIGHTS;
  s.launch.starship.refuelsDone = PHASE1_ORBITAL_REFUELS;
  s.orbital.metrics.effectiveW = PHASE1_ORBITAL_COMPUTE_W;
}

describe('阶段一 → 二', () => {
  it('开局：三项门槛都没达成，界面标明这一阶段会判定', () => {
    const s = fresh();
    expect(phaseThresholds(s).map((t) => t.key)).toEqual(['reflights', 'refuels', 'orbitalW']);
    expect(phaseThresholds(s).every((t) => !t.done)).toBe(true);
    expect(phaseComplete(s)).toBe(false);
    expect(selectPhase(s).judged).toBe(true);
  });

  it('三项缺任何一项都不过；全部达成后进入阶段二，进入日是下一天，日志用“阶段二”的叫法', () => {
    for (const missing of ['reflights', 'refuels', 'orbitalW'] as const) {
      const s = fresh();
      meetPhase1(s);
      if (missing === 'reflights') s.launch.starship.maxShipReflights = PHASE1_SHIP_REFLIGHTS - 1;
      if (missing === 'refuels') s.launch.starship.refuelsDone = PHASE1_ORBITAL_REFUELS - 1;
      if (missing === 'orbitalW') s.orbital.metrics.effectiveW = PHASE1_ORBITAL_COMPUTE_W * 0.999;
      stepPhases(s);
      expect(s.phase.current, missing).toBe(1);
      expect(phaseThresholds(s).find((t) => t.key === missing)!.done, missing).toBe(false);
    }
    const s = fresh();
    s.day = 1000;
    meetPhase1(s);
    stepPhases(s);
    expect(s.phase.current).toBe(2);
    expect(s.phase.enteredDay[2]).toBe(1001);
    const last = s.events.log[s.events.log.length - 1];
    expect(last.kind).toBe('phase');
    expect(last.tone).toBe('good');
    expect(last.text).toBe(`进入${phaseName(2)}：${PHASE_LABELS[2]}`);
    expect(last.text).toBe('进入阶段二：近地轨道');
  });
});

describe('阶段二以后', () => {
  it('阶段二 → 三：在轨算力 + Optimus 年产（读 optimus 切片；两样都到才进，缺一不进）', () => {
    const s = fresh();
    meetPhase1(s);
    stepPhases(s);
    expect(LAST_JUDGED_PHASE).toBe(6); // M5 地基：阶段四至六也判定（Q-2）
    const view = selectPhase(s);
    expect(view.current).toBe(2);
    expect(view.judged).toBe(true);
    expect(view.thresholds.map((t) => t.key)).toEqual(['orbitalW', 'optimus']);
    // 只有在轨算力达标：Optimus 年产停在开局值，不推进
    s.orbital.metrics.effectiveW = PHASE2_ORBITAL_COMPUTE_W;
    expect(s.optimus.perYear).toBeLessThan(PHASE2_OPTIMUS_PER_YEAR);
    stepPhases(s);
    expect(s.phase.current).toBe(2);
    // （M4-C 删掉了“旧的 companies.optimus 不再是门槛读的量”这一段：companies.optimus 已经搬进 optimus 切片，字段不存在了。）
    s.day = 2000;
    s.optimus.perYear = PHASE2_OPTIMUS_PER_YEAR;
    expect(phaseThresholds(s).every((t) => t.done)).toBe(true);
    expect(phaseComplete(s)).toBe(true);
    stepPhases(s);
    expect(s.phase.current).toBe(3);
    expect(s.phase.enteredDay[3]).toBe(2001);
    expect(s.events.log[s.events.log.length - 1].text).toBe('进入阶段三：地月空间');
  });

  it('阶段三 → 四：月面质量份额 + 太空功率（读 lunar 切片和在轨功率）；阶段四照常判定（M5 地基：三项读数是桩，未达到）', () => {
    const s = fresh();
    meetPhase1(s);
    stepPhases(s);
    s.orbital.metrics.effectiveW = PHASE2_ORBITAL_COMPUTE_W;
    s.optimus.perYear = PHASE2_OPTIMUS_PER_YEAR;
    stepPhases(s);
    expect(s.phase.current).toBe(3);
    expect(selectPhase(s).judged).toBe(true);
    expect(phaseThresholds(s).map((t) => t.key)).toEqual(['moonShare', 'spaceW']);
    // 这里没推进月面切片：份额 0
    expect(moonMassShare(s)).toBe(0);
    s.orbital.metrics.powerW = PHASE3_SPACE_POWER_W;
    expect(playerSpacePowerW(s)).toBe(PHASE3_SPACE_POWER_W);
    stepPhases(s);
    expect(s.phase.current).toBe(3);
    // 滚动窗口里来自月球的质量份额摆到门槛：达标
    s.lunar.window.moonSumKg = PHASE3_MOON_MASS_SHARE;
    s.lunar.window.earthSumKg = 1 - PHASE3_MOON_MASS_SHARE;
    expect(moonMassShare(s)).toBeGreaterThanOrEqual(PHASE3_MOON_MASS_SHARE);
    stepPhases(s);
    expect(s.phase.current).toBe(4);
    expect(selectPhase(s).judged).toBe(true);
    expect(phaseThresholds(s).map((t) => t.key)).toEqual(['spaceW', 'microFab', 'importFree']);
    expect(phaseComplete(s)).toBe(false);
    const logged = s.events.log.length;
    stepPhases(s);
    expect(s.phase.current).toBe(4);
    expect(s.events.log.length).toBe(logged);
  });

  it('阶段的叫法用中文数字', () => {
    expect([1, 2, 3, 4, 5, 6].map(phaseName)).toEqual(['阶段一', '阶段二', '阶段三', '阶段四', '阶段五', '阶段六']);
  });
});
