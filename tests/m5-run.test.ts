// M5 I5a：阶段四至六跑通——解锁（W-1）、默认策略的旋钮、阶段四至六的瓶颈、simulate 跑到结局与节奏区间。
// 规范种子跑到结局一次（lean，约半分钟），其余断言都读它。
import { describe, expect, it } from 'vitest';
import {
  BRAIN_BEAM_EFF, PACING_TARGET_MINUTES, PACING_TOLERANCE, POLICY_BELT_SEED_KG, TECH_PHASE_WORK_MULT, TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL,
} from '../src/data/balance';
import { TECH_NODES } from '../src/data/tech';
import { applyAction } from '../src/sim/actions';
import { DEEP_SPACE_CONSTRAINT_LABELS, DEEP_SPACE_CONSTRAINTS, deepSpaceBottleneck } from '../src/sim/bottleneck';
import { brainBeamSupplyW } from '../src/sim/brain';
import { MAX_PHASE } from '../src/sim/phases';
import { policyKnobs, withPolicyKnobs } from '../src/sim/policy';
import { createInitialState, type GameState } from '../src/sim/state';
import { pacingBand, runPhases, type PhasesRun } from '../tools/simulate';

const CANONICAL_SEED = 1;

function started(seed = 5): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  const d = s.events.pending!;
  applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
  return s;
}

describe('解锁（W-1）', () => {
  it('所有科技节点都不锁定；阶段四至六的工作量倍数是 10；递归自我改进的 grokDiffusion 用 I5a 的设计值', () => {
    for (const n of TECH_NODES) expect(n.locked, n.id).toBe(false);
    expect(TECH_PHASE_WORK_MULT.slice(4)).toEqual([10, 10, 10]);
    const ri = TECH_NODES.find((n) => n.id === 'recursiveImprovement')!;
    expect(ri.effects).toEqual([{ key: 'grokDiffusion', mul: TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL }]);
    expect(TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL).toBe(1.5);
  });
});

describe('默认策略的旋钮（I5b 的变体入口）', () => {
  it('withPolicyKnobs 只在回调里生效，正常返回与抛错后都恢复原值；可以嵌套', () => {
    expect(policyKnobs().beltSeedKg).toBe(POLICY_BELT_SEED_KG);
    const v = withPolicyKnobs({ beltSeedKg: 2 * POLICY_BELT_SEED_KG }, () => {
      expect(policyKnobs().beltSeedKg).toBe(2 * POLICY_BELT_SEED_KG);
      withPolicyKnobs({ beltSeedKg: 10 * POLICY_BELT_SEED_KG }, () => expect(policyKnobs().beltSeedKg).toBe(10 * POLICY_BELT_SEED_KG));
      expect(policyKnobs().beltSeedKg).toBe(2 * POLICY_BELT_SEED_KG);
      return 42;
    });
    expect(v).toBe(42);
    expect(policyKnobs().beltSeedKg).toBe(POLICY_BELT_SEED_KG);
    expect(() => withPolicyKnobs({ beltSeedKg: 1 }, () => { throw new Error('x'); })).toThrow('x');
    expect(policyKnobs().beltSeedKg).toBe(POLICY_BELT_SEED_KG);
  });
});

describe('节奏区间', () => {
  it('阶段一至三按目标上下沿 ±25%；阶段四至六按目标中点 ±25%（四 26.25–43.75、五 33.75–56.25、六 18.75–31.25）', () => {
    for (let p = 1; p <= 3; p++) {
      const [lo, hi] = PACING_TARGET_MINUTES[p - 1];
      expect(pacingBand(p)).toMatchObject({ bandLo: lo * (1 - PACING_TOLERANCE), bandHi: hi * (1 + PACING_TOLERANCE) });
    }
    const want: Record<number, [number, number]> = { 4: [26.25, 43.75], 5: [33.75, 56.25], 6: [18.75, 31.25] };
    for (const p of [4, 5, 6]) {
      const b = pacingBand(p);
      expect(b.bandLo, `阶段 ${p}`).toBeCloseTo(want[p][0], 10);
      expect(b.bandHi, `阶段 ${p}`).toBeCloseTo(want[p][1], 10);
    }
  });
});

describe('阶段四至六的瓶颈（设计 9.2）', () => {
  it('八种类型都有中文名；阶段一至三返回 null', () => {
    expect([...DEEP_SPACE_CONSTRAINTS].sort()).toEqual(['coordination', 'fab', 'heat', 'matter', 'power', 'replication', 'transit', 'vitamins']);
    for (const k of DEEP_SPACE_CONSTRAINTS) expect(DEEP_SPACE_CONSTRAINT_LABELS[k].length, k).toBeGreaterThan(0);
    const s = started();
    for (const p of [1, 2, 3]) { s.phase.current = p; expect(deepSpaceBottleneck(s)).toBeNull(); }
  });
});

// 规范种子跑到结局（参考世界线；每天检查不变量）
const run: PhasesRun = runPhases(CANONICAL_SEED, { line: 'reference', toPhase: MAX_PHASE + 1, maxYears: 70, lean: true });
const phaseOf = (p: number) => run.phases.find((x) => x.phase === p)!;

describe(`跑到结局（参考世界线，种子 ${CANONICAL_SEED}）`, () => {
  it('走完阶段六，停在戴森或共生结局；阶段四至六的分钟落在中点 ±25% 以内', () => {
    expect(run.stoppedBy).toBe('ended');
    expect(run.reachedPhase).toBe(MAX_PHASE);
    expect(['dyson', 'symbiosis']).toContain(run.final.run.ending?.kind);
    for (const p of [4, 5, 6]) {
      const ph = phaseOf(p);
      const { bandLo, bandHi } = pacingBand(p);
      expect(ph.days, `阶段 ${p}`).not.toBeNull();
      expect(ph.minutes!, `阶段 ${p}`).toBeGreaterThanOrEqual(bandLo);
      expect(ph.minutes!, `阶段 ${p}`).toBeLessThanOrEqual(bandHi);
    }
    // 阶段六由终局门槛走完：用时 = 结局那天 − 进入阶段六那天
    expect(phaseOf(6).days).toBe(run.final.day - run.final.phase.enteredDay[6]);
  });

  it('阶段四起瓶颈只记深空类型；三个阶段合起来至少轮换过三种；纯等倍增 ≤ 50%（设计 9.2 的诊断目标）', () => {
    const seen = new Set<string>();
    for (const p of [4, 5, 6]) {
      const ph = phaseOf(p);
      let total = 0;
      for (const [k, d] of Object.entries(ph.bottleneckDays)) {
        if (d > 0) {
          expect([...DEEP_SPACE_CONSTRAINTS, 'none'], `阶段 ${p} 的 ${k}`).toContain(k);
          if (k !== 'none') seen.add(k);
        }
        total += d;
      }
      expect(ph.bottleneckDays.replication / total, `阶段 ${p}`).toBeLessThanOrEqual(0.5);
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
  });

  it('结局时：计算环与第 1 层共用一个供电池（第 1 层只用余下的送电）；深空瓶颈仍有读数', () => {
    const s = run.final;
    const pool = BRAIN_BEAM_EFF * s.swarm.metrics.capturedW;
    expect(brainBeamSupplyW(s)).toBe(Math.max(0, pool - s.swarm.computeW));
    expect(brainBeamSupplyW(s)).toBeLessThanOrEqual(pool);
    expect(DEEP_SPACE_CONSTRAINTS).toContain(deepSpaceBottleneck(s));
  });
});
