// M5 I5c（调度方 W-10、W-16）：默认策略在阶段一至三不当配角、阶段二人手不主导（policy.ts【M5-I5c】）。
// pacing.test.ts 只抽查参考线六个种子的人手；这里守 20 个参考种子全量，外加抽样线上连续落后最长的六个种子（SAMPLED_SEEDS，挑法见那里）。
// 阈值都是调度方定的验收线，不是调出来的数。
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
/**
 * W-10 在抽样线上的适用范围（用户 2026-12-08 定）：只适用于世界层研发自动化不早于 2029 年的世界线（世界模型 v1.4 下早于 2029 年的
 * 约占 3%）。更早的线上世界算力在玩家阶段二就暴涨，默认策略在阶段三沦为配角，接受这是快世界的合理结局。
 * 年份用世界线上真实越过研发自动化的时刻（world.state.ms.AR：跨过门槛那一步的起点），不是游戏里的公开日（公开晚一周）。
 */
const W10_MIN_WORLD_AR_YEAR = 2029.0;
/**
 * 抽样线种子表：抽样线种子 1–20 里、世界层研发自动化不早于 W10_MIN_WORLD_AR_YEAR 的那些中，当前默认策略下阶段一至三最长连续落后
 * 最大的六个（世界模型 v1.4 + 平衡包下重选，2026-12-08）。各种子阶段一至三的最长连续落后：10 → 6，7 → 5，3、5、6、8、11 → 4，
 * 其余 0；第六名五个并列，按阶段一至三落后的季度总数（8: 12，11: 10，5: 8，3: 7，6: 5）取前四个，按最低季度差距排结果相同
 * （8 −3.81，11 −3.81，3 −3.68，5 −3.56，6 −3.49），去掉 6。
 * 原表 [7, 8, 10, 11, 14, 20] 是 I5c 之前的默认策略下连续落后最长的六个（7 在阶段三出了配角结局，8、10、11、14、20 连续落后 11–16 个季度）。
 * 种子 14 不在表里：v1.4 下这条线研发自动化门槛低，世界层 2027.87 就越过（2027 年底公开），世界算力在玩家阶段二暴涨，默认策略追前沿
 * 把现金饿死，阶段三拿到配角结局（2038.75），不在 W-10 的适用范围里。种子 20 v1.4 下阶段一至三从没落后，挤出了表。
 * “世界算力爆发时玩家的追赶手段”（例如租世界的算力训练、买前沿权重）留作 M6 设计候选。
 * 世界模型 v1.5（v 中位 0.95 → 1.2、认知四类 Bass 部署）下按同一规则重选（scratchpad v15 probe_i5c.txt）：世界层研发自动化早于 2029 的
 * 抽样线变成种子 6（2028.65）、10（2028.73）、12（2028.48）、14（2027.56），出了适用范围（v1.5 下这样的线约占 10%，v1.4 约 3%）；
 * 范围内阶段一至三最长连续落后不为 0 的正好六个：7 → 6，3、9 → 5，8、11 → 4，5 → 3。所以种子 10 换成 9，其余不变，不用排并列。
 */
const SAMPLED_SEEDS = [3, 5, 7, 8, 9, 11];
const refRuns: PhasesRun[] = REF_SEEDS.map((seed) => runPhases(seed, { line: 'reference', toPhase: 4, maxYears: 30, lean: true }));
const samRuns: PhasesRun[] = SAMPLED_SEEDS.map((seed) => runPhases(seed, { line: 'sampled', toPhase: 4, maxYears: 30, lean: true }));
const phaseOf = (r: PhasesRun, p: number): PhaseRun => r.phases.find((x) => x.phase === p)!;
const labourShare = (ph: PhaseRun): number => ph.bottleneckDays.labour / Object.values(ph.bottleneckDays).reduce((a, b) => a + b, 0);

describe('M5 I5c：阶段一至三不当配角（W-10）', () => {
  it('参考线 20 个种子、抽样线六个种子：走完阶段三，没有结局；连续落后从没到第二次前沿预警', () => {
    // 抽样线种子都在 W-10 的适用范围里：世界层研发自动化不早于 W10_MIN_WORLD_AR_YEAR（到阶段四还没越过的也算在范围里）
    for (const r of samRuns) expect(r.final.world.state.ms.AR ?? Infinity, `抽样线种子 ${r.seed} 世界层 AR`).toBeGreaterThanOrEqual(W10_MIN_WORLD_AR_YEAR);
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
