// 离线推进没用掉的现实毫秒（G7 抽成纯函数 offlineLeftoverMs / carriedOfflineMsFrom 以后补的单测）：
// 跨阶段停下、到上限、补完、被决策截断、零头为零几种情况，以及界面层只在跨阶段停下时攒毫秒。
import { describe, expect, it } from 'vitest';
import { carriedOfflineMsFrom, offlineDaysPerMinute, offlineLeftoverMs } from '../src/save/offline';
const MS_PER_MINUTE = 60_000;

const RATE = 30;   // 游戏日 / 现实分钟（任取一个流速）
const ms = (days: number): number => (days / RATE) * MS_PER_MINUTE;

describe('offlineLeftoverMs：没用掉的现实毫秒', () => {
  it('跨阶段停下、没到上限：还没补的那段（含零头）按开始时的流速退回', () => {
    // 离线折成 10.4 天，只走了 3 天就跨阶段
    expect(offlineLeftoverMs('phase', false, 10.4, 10, 91, 3, RATE)).toBeCloseTo(ms(7.4), 9);
  });
  it('跨阶段停下、被上限截断过：只退上限以内还没补的那段，上限以外的不退', () => {
    // 离线折成 500 天，上限 91 天，走了 1 天就跨阶段 → 退 90 天
    expect(offlineLeftoverMs('phase', true, 500, 500, 91, 1, RATE)).toBeCloseTo(ms(90), 9);
  });
  it('跨阶段停下、正好走到上限那天：没有可退的', () => {
    expect(offlineLeftoverMs('phase', true, 500, 500, 91, 91, RATE)).toBe(0);
  });
  it('补完（stoppedBy = days）、没到上限：只退不满一天的零头', () => {
    expect(offlineLeftoverMs('days', false, 10.4, 10, 91, 10, RATE)).toBeCloseTo(ms(0.4), 9);
  });
  it('补完、零头为零（离线正好整数天）：为 0', () => {
    expect(offlineLeftoverMs('days', false, 10, 10, 91, 10, RATE)).toBe(0);
  });
  it('到上限（capped）：不退，哪怕有零头', () => {
    expect(offlineLeftoverMs('days', true, 120.7, 120, 91, 91, RATE)).toBe(0);
  });
  it('被决策或策略出错截断：不退', () => {
    expect(offlineLeftoverMs('decision', false, 10.4, 10, 91, 4, RATE)).toBe(0);
    expect(offlineLeftoverMs('policyError', false, 10.4, 10, 91, 4, RATE)).toBe(0);
  });
  it('流速换算：同样的剩余天数，流速快一倍，退回的毫秒少一半', () => {
    const slow = offlineLeftoverMs('phase', false, 10.5, 10, 91, 2, RATE);
    const fast = offlineLeftoverMs('phase', false, 10.5, 10, 91, 2, RATE * 2);
    expect(fast).toBeCloseTo(slow / 2, 9);
  });
  it('各阶段的流速不同：用离线开始时所在阶段的流速折算（阶段一 ≠ 阶段三）', () => {
    expect(offlineDaysPerMinute(1)).not.toBe(offlineDaysPerMinute(3));
    const a = offlineLeftoverMs('phase', false, 5, 5, 91, 1, offlineDaysPerMinute(1));
    const b = offlineLeftoverMs('phase', false, 5, 5, 91, 1, offlineDaysPerMinute(3));
    expect(a).toBeCloseTo((4 / offlineDaysPerMinute(1)) * MS_PER_MINUTE, 9);
    expect(b).toBeCloseTo((4 / offlineDaysPerMinute(3)) * MS_PER_MINUTE, 9);
  });
});

describe('carriedOfflineMsFrom：界面层攒到下次的毫秒', () => {
  it('没有报告：0', () => {
    expect(carriedOfflineMsFrom(null)).toBe(0);
  });
  it('跨阶段停下：攒报告里的 leftoverMs', () => {
    expect(carriedOfflineMsFrom({ stoppedBy: 'phase', leftoverMs: 12345 })).toBe(12345);
  });
  it('跨阶段停下但 leftoverMs 是 0 或负数：0', () => {
    expect(carriedOfflineMsFrom({ stoppedBy: 'phase', leftoverMs: 0 })).toBe(0);
    expect(carriedOfflineMsFrom({ stoppedBy: 'phase', leftoverMs: -5 })).toBe(0);
  });
  it('补完、决策、没推进：都不攒（零头由下次存档时间自然带上，不在这里挪）', () => {
    expect(carriedOfflineMsFrom({ stoppedBy: 'days', leftoverMs: 999 })).toBe(0);
    expect(carriedOfflineMsFrom({ stoppedBy: 'decision', leftoverMs: 999 })).toBe(0);
    expect(carriedOfflineMsFrom({ stoppedBy: 'none', leftoverMs: 999 })).toBe(0);
  });
});
