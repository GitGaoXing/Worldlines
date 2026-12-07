// M5 二波 DEN：阶段四起的决策密度。“模型更新”（按游戏日、能力轨迹不变）与“发布决策”（阶段 ≥ 4 按基础分钟）拆开；
// 董事会阶段 ≥ 4 按 BOARD_INTERVAL_MINUTES_LATE。阶段一至三不变。
// （续，调度方）地球轨道太阳风暴（orbital.stormHit）与水星耀斑（swarm.stepFlares）阶段 ≥ 4 起共用一个限频（FLARE_MIN_GAP_MINUTES）。

import { describe, expect, it } from 'vitest';
import {
  BOARD_INTERVAL_MINUTES, BOARD_INTERVAL_MINUTES_LATE, FLARE_MIN_GAP_MINUTES, LATE_DECISION_PHASE, MODEL_RELEASE_INTERVAL_MINUTES_LATE,
} from '../src/data/balance';
import {
  boardIntervalDays, closePending, decisionOfKindWaiting, lastStormDecisionDay, markStormDecisionDay, openDecision, releaseDecisionIntervalDays,
  stepEvents,
} from '../src/sim/events';
import { daysForMinutes } from '../src/sim/pacing';
import { makeSolarStormDecision, stormHit } from '../src/sim/orbital';
import { createInitialState, type GameState } from '../src/sim/state';

function fresh(phase: number): GameState {
  const s = createInitialState(7);
  s.phase.current = phase;
  s.events.pending = null;
  s.events.queue.length = 0;
  return s;
}

/** 强制每隔 gapDays 天“模型更新到点”一次，数弹出的发布决策与 Grok 的发布次数（lastReleaseDay 变了）。 */
function countRelease(phase: number, paceScale: number, updates: number, gapDays: number): { decisions: number; releases: number; days: number[] } {
  const s = fresh(phase);
  s.replication.paceScale = paceScale;
  s.events.nextBoardDay = 1e9;
  let decisions = 0, releases = 0;
  const days: number[] = [];
  for (let i = 0; i < updates; i++) {
    s.day = i * gapDays;
    s.events.nextModelReleaseDay = s.day;
    const last = s.grok.lastReleaseDay;
    stepEvents(s);
    if (s.grok.lastReleaseDay !== last) releases++;
    while (s.events.pending !== null) {
      if (s.events.pending.kind === 'modelRelease') { decisions++; days.push(s.day); }
      closePending(s);
    }
  }
  return { decisions, releases, days };
}

describe('M5 DEN：董事会', () => {
  it('阶段一至三与 M4 相同；阶段四起按 BOARD_INTERVAL_MINUTES_LATE × 流速 × paceScale', () => {
    expect([1, 2, 3].map((p) => boardIntervalDays(p))).toEqual([91, 91, 182]);
    for (const p of [4, 5, 6]) {
      for (const k of [1, 2.5, 4]) {
        expect(boardIntervalDays(p, k)).toBe(Math.round(daysForMinutes(BOARD_INTERVAL_MINUTES_LATE, p, k)));
      }
    }
    expect(boardIntervalDays(4, 2)).toBeGreaterThan(boardIntervalDays(4, 1));
    expect(boardIntervalDays(3, 4)).toBe(boardIntervalDays(3, 1));   // 阶段三不乘 paceScale
    expect(BOARD_INTERVAL_MINUTES).toBeLessThanOrEqual(BOARD_INTERVAL_MINUTES_LATE);
  });

  it('阶段四起排下一次董事会时传 paceScale', () => {
    const s = fresh(5);
    s.replication.paceScale = 3;
    s.day = 100;
    s.events.nextBoardDay = s.day;
    s.events.nextModelReleaseDay = 1e9;
    stepEvents(s);
    expect(s.events.nextBoardDay - s.day).toBe(boardIntervalDays(5, 3));
    closePending(s);
  });
});

describe('M5 DEN：模型更新与发布决策拆开', () => {
  it('阶段一至三：每次模型更新都弹发布决策，announced 里不多记东西', () => {
    for (const p of [1, 2, 3]) {
      const r = countRelease(p, 1, 6, 120);
      expect(r.decisions).toBe(6);
      const s = fresh(p);
      stepEvents(s);
      expect(s.events.announced.some((a) => a.startsWith('relDec:'))).toBe(false);
    }
  });

  it('阶段四起：更新照常（每次都发布），决策只在满 MODEL_RELEASE_INTERVAL_MINUTES_LATE 个基础分钟后才弹', () => {
    expect(LATE_DECISION_PHASE).toBe(4);
    for (const p of [4, 5, 6]) {
      const r = countRelease(p, 1, 40, 120);
      expect(r.releases + r.decisions).toBe(40);                     // 每次更新要么自动发布，要么弹决策（测试里决策只关不答，所以不计发布）
      expect(r.decisions).toBeLessThan(40);
      expect(r.decisions).toBeGreaterThan(0);
      const gap = releaseDecisionIntervalDays(p, 1);
      for (let i = 1; i < r.days.length; i++) expect(r.days[i] - r.days[i - 1]).toBeGreaterThanOrEqual(gap);
      expect(gap).toBe(Math.round(daysForMinutes(MODEL_RELEASE_INTERVAL_MINUTES_LATE, p, 1)));
    }
  });

  it('paceScale 越大发布决策越稀（折成游戏日的间隔更长）', () => {
    const a = countRelease(5, 1, 60, 120).decisions;
    const b = countRelease(5, 4, 60, 120).decisions;
    expect(b).toBeLessThan(a);
  });

  it('排期与随机数消耗不变：同一天到点，下一次更新的间隔相同，与阶段无关', () => {
    const gaps: number[] = [];
    for (const p of [3, 4]) {
      const s = fresh(p);
      s.day = 500;
      s.events.nextBoardDay = 1e9;
      s.events.nextModelReleaseDay = s.day;
      stepEvents(s);
      while (s.events.pending !== null) closePending(s);
      gaps.push(s.events.nextModelReleaseDay - s.day);
    }
    expect(gaps[0]).toBe(gaps[1]);
  });
});

describe('M5 DEN 续（调度方）：地球轨道太阳风暴与水星耀斑共用一个限频', () => {
  it('events.decisionOfKindWaiting 不管 ref：任一 solarStorm 决策在等，另一边也查得到', () => {
    const s = fresh(5);
    expect(decisionOfKindWaiting(s, 'solarStorm')).toBe(false);
    openDecision(s, makeSolarStormDecision());   // ref = null，地球轨道那种
    expect(decisionOfKindWaiting(s, 'solarStorm')).toBe(true);
    closePending(s);
    expect(decisionOfKindWaiting(s, 'solarStorm')).toBe(false);
  });

  it('lastStormDecisionDay / markStormDecisionDay：记号跨种类共享，不占用别的 announced 前缀', () => {
    const s = fresh(5);
    expect(lastStormDecisionDay(s.events)).toBeNull();
    markStormDecisionDay(s.events, 123);
    expect(lastStormDecisionDay(s.events)).toBe(123);
    markStormDecisionDay(s.events, 456);   // 再次登记覆盖，不是追加
    expect(lastStormDecisionDay(s.events)).toBe(456);
    expect(s.events.announced.filter((a) => a.startsWith('stormDec:')).length).toBe(1);
  });

  it('orbital.stormHit：阶段 < LATE_DECISION_PHASE 不限频，每次都开决策', () => {
    const s = fresh(3);
    s.orbital.metrics.satellites = 10;
    stormHit(s);
    expect(s.events.pending?.kind).toBe('solarStorm');
    closePending(s);
    stormHit(s);
    expect(s.events.pending?.kind).toBe('solarStorm');   // 阶段三不读 lastStormDecisionDay
    expect(lastStormDecisionDay(s.events)).toBeNull();
  });

  it('orbital.stormHit：阶段 ≥ LATE_DECISION_PHASE 起，距上一次风暴决策不到限频窗口就不弹，按默认选项“收拢”自动处理', () => {
    const s = fresh(5);
    s.orbital.metrics.satellites = 10;
    s.day = 1000;
    stormHit(s);
    expect(s.events.pending?.kind).toBe('solarStorm');
    expect(lastStormDecisionDay(s.events)).toBe(1000);
    closePending(s);
    const until = s.orbital.stormSafeUntilDay;
    stormHit(s);   // 同一天，立刻又来一次：限频窗口没过
    expect(s.events.pending).toBeNull();
    expect(s.orbital.stormSafeUntilDay).toBeGreaterThan(until);   // 按默认选项“收拢”自动处理了
    const gap = daysForMinutes(FLARE_MIN_GAP_MINUTES, 5, s.replication.paceScale);
    s.day += Math.ceil(gap);
    stormHit(s);
    expect(s.events.pending?.kind).toBe('solarStorm');   // 窗口过了，又能弹
  });

  it('两种风暴共用限频：已经有一个风暴决策在等（不管哪一种 ref），stormHit 不再开第二个', () => {
    const s = fresh(5);
    s.orbital.metrics.satellites = 10;
    s.day = 2000;
    openDecision(s, { ...makeSolarStormDecision(), ref: 'mercury' });   // 假装是水星那边先开的
    stormHit(s);
    expect(s.events.queue.length).toBe(0);   // 没有排进队列：被 decisionOfKindWaiting 挡住，直接自动处理
    expect(s.events.pending?.ref).toBe('mercury');
  });

  it('FLARE_MIN_GAP_MINUTES 按阶段流速与 paceScale 折成天', () => {
    expect(daysForMinutes(FLARE_MIN_GAP_MINUTES, 5, 2)).toBeGreaterThan(daysForMinutes(FLARE_MIN_GAP_MINUTES, 5, 1));
  });
});
