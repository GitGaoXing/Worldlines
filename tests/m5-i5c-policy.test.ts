// M5 I5c（调度方 W-10、W-16）：默认策略在阶段一至三不当配角、阶段二人手不主导（policy.ts【M5-I5c】）。
// pacing.test.ts 只抽查参考线六个种子的人手；这里守 20 个参考种子全量，外加抽样线上 I5c 之前连续落后最长的六个种子
// （7 在阶段三出了配角结局，8、10、11、14、20 连续落后 11–16 个季度）。阈值都是调度方定的验收线，不是调出来的数。
// 用时：参考线 20 个种子跑到阶段四约 8 秒、抽样线 6 个约 3 秒（单线程、机器空闲时；simulate --check 每个种子约 0.4 秒）。
import { describe, expect, it } from 'vitest';
import {
  GROK_TRAIN_SHARE_START, POLICY_COMPUTE_ALLOC_HYSTERESIS, POLICY_FRONTIER_STREAK_Q, POLICY_GROK_TRAIN_FLOOR_MAX, SIDEKICK_LEAD_OOM,
  SIDEKICK_WARN_QUARTERS,
} from '../src/data/balance';
import type { Action } from '../src/sim/actions';
import { openDecision } from '../src/sim/events';
import { defaultPolicy } from '../src/sim/policy';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { runPhases, type PhaseRun, type PhasesRun } from '../tools/simulate';

const REF_SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const SAMPLED_SEEDS = [7, 8, 10, 11, 14, 20];
const refRuns: PhasesRun[] = REF_SEEDS.map((seed) => runPhases(seed, { line: 'reference', toPhase: 4, maxYears: 30, lean: true }));
const samRuns: PhasesRun[] = SAMPLED_SEEDS.map((seed) => runPhases(seed, { line: 'sampled', toPhase: 4, maxYears: 30, lean: true }));
const phaseOf = (r: PhasesRun, p: number): PhaseRun => r.phases.find((x) => x.phase === p)!;
const labourShare = (ph: PhaseRun): number => ph.bottleneckDays.labour / Object.values(ph.bottleneckDays).reduce((a, b) => a + b, 0);

describe('M5 I5c：阶段一至三不当配角（W-10）', () => {
  it('参考线 20 个种子、抽样线六个种子：走完阶段三，没有结局；连续落后从没到第二次前沿预警', () => {
    for (const r of [...refRuns, ...samRuns]) {
      const tag = `${r.line} 种子 ${r.seed}`;
      expect([r.reachedPhase, r.stoppedBy], tag).toEqual([4, 'phase']);
      expect(r.final.run.ending, tag).toBeNull();
      for (const p of [1, 2, 3]) expect(phaseOf(r, p).maxStreakQ, `${tag} 阶段 ${p}`).toBeLessThan(SIDEKICK_WARN_QUARTERS[1]);
    }
  });
});

describe('M5 I5c：阶段二人手不主导（W-16）', () => {
  it('参考线 20 个种子：阶段二卡人手的日子都不超过 25%', () => {
    for (const r of refRuns) expect(labourShare(phaseOf(r, 2)), `种子 ${r.seed}`).toBeLessThanOrEqual(0.25);
  });
});

describe('M5 I5c：训练下限与前沿预警的回答', () => {
  /** 参考线种子 1 进阶段二后 91 天的状态。 */
  const phase2State = (): GameState => {
    const s = createInitialState(1, { worldLine: 'reference' });
    while (s.phase.current < 2) advance(s, 1, { policy: defaultPolicy, ctx: { checkInvariants: false } });
    advance(s, 91, { policy: defaultPolicy, ctx: { checkInvariants: false } });
    return s;
  };
  const allocOf = (acts: Action[]): { lease: number; serve: number; train: number } | null => {
    const a = acts.find((x) => x.type === 'setComputeAllocation');
    return a && a.type === 'setComputeAllocation' ? { lease: a.lease, serve: a.serve, train: a.train } : null;
  };
  const base = phase2State();

  it(`前沿目标：连续落后到 ${POLICY_FRONTIER_STREAK_Q} 个季度时同一次询问就把训练份额提上去（远落后时到封顶），之前不动`, () => {
    const far = (streakQ: number): GameState => {
      const s = structuredClone(base);
      s.markets.snapshot.G = s.grok.G + SIDEKICK_LEAD_OOM + 1;   // 差距 −4：前沿目标比现在的 G 高 1 + POLICY_FRONTIER_MARGIN_OOM 个量级
      s.run.sidekick.streakQ = streakQ;
      return s;
    };
    const before = allocOf(defaultPolicy(far(POLICY_FRONTIER_STREAK_Q - 1)));
    const trainBefore = before ? before.train : base.compute.alloc.train;
    expect(trainBefore).toBeLessThan(POLICY_GROK_TRAIN_FLOOR_MAX);
    const s = far(POLICY_FRONTIER_STREAK_Q);
    const after = allocOf(defaultPolicy(s));
    expect(after).not.toBeNull();
    expect(after!.train).toBeGreaterThanOrEqual(POLICY_GROK_TRAIN_FLOOR_MAX - 1e-9);
    expect(after!.lease + after!.serve + after!.train).toBeCloseTo(1, 9);
  });

  it('能力目标（阶段二）：G 远低于 Optimus 能力系数的参考门槛时，训练份额至少到开局的份额（它的封顶），不再往上', () => {
    const s = structuredClone(base);
    s.grok.G -= 3;   // 所要的份额远超封顶；连续落后计数为 0，前沿目标不起作用
    s.run.sidekick.streakQ = 0;
    const a = allocOf(defaultPolicy(s));
    const train = a ? a.train : s.compute.alloc.train;   // 没发行动：现在的份额与目标之差在滞回以内
    expect(train).toBeGreaterThanOrEqual(GROK_TRAIN_SHARE_START - POLICY_COMPUTE_ALLOC_HYSTERESIS - 1e-9);
    expect(train).toBeLessThan(POLICY_GROK_TRAIN_FLOOR_MAX);
  });

  it("前沿预警回答“知道了”（不用默认选项：这里把默认设成“收回算力”也一样）", () => {
    const s = structuredClone(base);
    s.events.pending = null;
    s.events.queue = [];
    openDecision(s, {
      kind: 'frontierWarning', title: '前沿预警', body: '测试',
      options: [{ id: 'ack', label: '知道了', detail: '' }, { id: 'train', label: '收回算力', detail: '' }, { id: 'research', label: '加研究', detail: '' }],
      defaultOptionId: 'train', ref: String(POLICY_FRONTIER_STREAK_Q),
    });
    const ans = defaultPolicy(s).find((x) => x.type === 'answerDecision');
    expect(ans && ans.type === 'answerDecision' ? ans.optionId : null).toBe('ack');
  });
});
