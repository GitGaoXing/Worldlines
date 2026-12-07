// M5 验收②的玩家用时模型（设计 14.2；包 I5b；tools/playtime.ts）：在合成的时间线上手算 T₁、T₂ 与逐阶段分项；
// 三个常数是预先登记的（不许为了过验收调），这里守住它们的值；再跑两年真实时间线，看预案答掉的决策不算阻塞决策。
import { describe, expect, it } from 'vitest';
import { PLAYTIME_OBSERVE_MIN, PLAYTIME_THINK_MIN, SPEED_MULTIPLIER_META } from '../src/data/balance';
import {
  judgesAcceptance, laterRunSegmentMinutes, phaseSplits, playtimeFirst, playtimeLater, recordTimeline, segmentsOf, type Timeline,
} from '../tools/playtime';

/** 合成时间线：阶段一 0–2 分钟、阶段二 2–4 分钟；决策在 1、1.2（阶段一）和 3.2（阶段二）分钟，4 分钟结束。 */
const T: Timeline = { decisionAt: [1, 1.2, 3.2], decisionPhase: [1, 1, 2], endAt: 4, endPhase: 2, phaseMinutes: [2, 2, 0, 0, 0, 0] };

describe('M5 I5b：玩家用时模型（设计 14.2）', () => {
  it('三个常数是设计时预先登记的值', () => {
    expect([PLAYTIME_THINK_MIN, PLAYTIME_OBSERVE_MIN, SPEED_MULTIPLIER_META]).toEqual([0.25, 0.5, 64]);
  });

  it('验收②只判不带常设授权的跑（W-25）：开局宏、不带预案判；带董事会授权或例行发布只作对照', () => {
    expect(judgesAcceptance([])).toBe(true);
    expect(judgesAcceptance(['earlyPower', 'earlyTerafab'])).toBe(true);
    expect(judgesAcceptance(['delegationTemplate'])).toBe(true);
    expect(judgesAcceptance(['boardMandate', 'releaseCadence'])).toBe(false);
    expect(judgesAcceptance(['earlyPower', 'releaseCadence'])).toBe(false);
  });

  it('时间线切成 N + 1 段，段按结束的阶段记', () => {
    const sg = segmentsOf(T);
    expect(sg.map((x) => x.phase)).toEqual([1, 1, 2, 2]);
    expect(sg.map((x) => x.m)).toEqual([1, 1.2 - 1, 3.2 - 1.2, 4 - 3.2]);
  });

  it('T₁ = Σm + 0.25 × N；T₂ = Σ[min(m, 0.5) + max(0, m − 0.5) / 64] + 0.25 × N（手算）', () => {
    expect(playtimeFirst(T)).toBeCloseTo(4 + 0.25 * 3, 12);
    // 段 1、0.2、2.0、0.8：0.5 + 0.5/64，0.2，0.5 + 1.5/64，0.5 + 0.3/64
    const t2 = (0.5 + 0.5 / 64) + 0.2 + (0.5 + 1.5 / 64) + (0.5 + 0.3 / 64) + 0.25 * 3;
    expect(playtimeLater(T)).toBeCloseTo(t2, 12);
    expect(laterRunSegmentMinutes(0.3)).toBe(0.3);
    expect(laterRunSegmentMinutes(0.5 + 64)).toBeCloseTo(1.5, 12);
  });

  it('逐阶段分项：Σm 按天、决策数、平均间隔、两种公式的分项加起来等于整局', () => {
    const ps = phaseSplits(T);
    expect(ps[0]).toMatchObject({ phase: 1, baseMinutes: 2, decisions: 2, meanInterval: 1 });
    expect(ps[1]).toMatchObject({ phase: 2, baseMinutes: 2, decisions: 1, meanInterval: 2 });
    expect(ps[0].first).toBeCloseTo(1 + 0.2 + 0.5, 12);
    expect(ps[1].first).toBeCloseTo(2 + 0.8 + 0.25, 12);
    expect(ps[0].later).toBeCloseTo((0.5 + 0.5 / 64) + 0.2 + 0.5, 12);
    expect(ps[1].later).toBeCloseTo((0.5 + 1.5 / 64) + (0.5 + 0.3 / 64) + 0.25, 12);
    expect(ps.slice(2).every((x) => x.baseMinutes === 0 && x.decisions === 0 && x.meanInterval === null && x.first === 0)).toBe(true);
    expect(ps.reduce((a, x) => a + x.first, 0)).toBeCloseTo(playtimeFirst(T), 12);
    expect(ps.reduce((a, x) => a + x.later, 0)).toBeCloseTo(playtimeLater(T), 12);
  });

  it('没有决策：一段，T₁ = 总分钟，T₂ = 0.5 + 其余 / 64', () => {
    const t: Timeline = { decisionAt: [], decisionPhase: [], endAt: 10, endPhase: 1, phaseMinutes: [10, 0, 0, 0, 0, 0] };
    expect(playtimeFirst(t)).toBe(10);
    expect(playtimeLater(t)).toBeCloseTo(0.5 + 9.5 / 64, 12);
  });

  it('真实时间线（参考线种子 1，两年）：决策时刻单调、各阶段分钟之和 = 总分钟；两张常设授权答掉的董事会与发布决策不算阻塞决策', () => {
    const a = recordTimeline(1, 'reference', [], 2);
    const b = recordTimeline(1, 'reference', ['boardMandate', 'releaseCadence'], 2);
    for (const r of [a, b]) {
      const t = r.timeline;
      expect(t.decisionAt.length).toBe(t.decisionPhase.length);
      for (let k = 1; k < t.decisionAt.length; k++) expect(t.decisionAt[k]).toBeGreaterThanOrEqual(t.decisionAt[k - 1]);
      expect(t.phaseMinutes.reduce((x, y) => x + y, 0)).toBeCloseTo(t.endAt, 9);
      expect(r.ending).toBeNull();
    }
    expect((a.kinds.board ?? 0) + (a.kinds.modelRelease ?? 0)).toBeGreaterThan(0);
    expect(b.kinds.board ?? 0).toBe(0);
    expect(b.kinds.modelRelease ?? 0).toBe(0);
    expect(b.timeline.decisionAt.length).toBeLessThan(a.timeline.decisionAt.length);
  });
});
