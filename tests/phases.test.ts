// 阶段门槛（src/sim/phases.ts）：阶段一的三项条件、达成后进入阶段二并记日志；阶段二的门槛只显示、还不判定。
import { describe, expect, it } from 'vitest';
import {
  PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS, PHASE2_OPTIMUS_PER_YEAR, PHASE2_ORBITAL_COMPUTE_W,
} from '../src/data/balance';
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
  it('门槛照常显示进度，但还没接入判定：达成了也不推进，界面拿到 judged = false', () => {
    const s = fresh();
    meetPhase1(s);
    stepPhases(s);
    expect(LAST_JUDGED_PHASE).toBe(1);
    const view = selectPhase(s);
    expect(view.current).toBe(2);
    expect(view.judged).toBe(false);
    expect(view.thresholds.map((t) => t.key)).toEqual(['orbitalW', 'optimus']);
    s.orbital.metrics.effectiveW = PHASE2_ORBITAL_COMPUTE_W;
    s.companies.optimus.perYear = PHASE2_OPTIMUS_PER_YEAR;
    expect(phaseThresholds(s).every((t) => t.done)).toBe(true);
    const logged = s.events.log.length;
    stepPhases(s);
    expect(s.phase.current).toBe(2);
    expect(s.events.log.length).toBe(logged);
  });

  it('阶段的叫法用中文数字', () => {
    expect([1, 2, 3, 4, 5, 6].map(phaseName)).toEqual(['阶段一', '阶段二', '阶段三', '阶段四', '阶段五', '阶段六']);
  });
});
