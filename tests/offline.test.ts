// M3 实现包 E：离线推进。验收：离线推进到下一个决策事件的结果，与在线逐日跑到同一时刻逐位相同（多个种子、不同起点）。

import { describe, expect, it } from 'vitest';
import { createInitialState, cloneState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import { defaultPolicy } from '../src/sim/policy';
import { advanceOffline, offlineDaysFor, offlineMaxDays } from '../src/save/offline';
import { totalCash } from '../src/sim/economy';
import { recomputeTechEffects } from '../src/sim/tech';
import { TECH_NODES } from '../src/data/tech';
import { BASE_DAYS_PER_MINUTE, OFFLINE_MAX_DAYS, OFFLINE_REPORT_LOG_CAP } from '../src/data/balance';

const json = (s: GameState): string => JSON.stringify(s);
const msForDays = (days: number): number => ((days + 0.5) / BASE_DAYS_PER_MINUTE) * 60_000;

function started(seed: number, playDays = 0): GameState {
  const s = createInitialState(seed);
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  if (playDays > 0) advance(s, playDays, { policy: defaultPolicy });
  // 起点要在“没有待决决策”的时刻
  while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
  return s;
}

/** 在线逐日：每次一天，遇到待决决策就停。 */
function onlineDayByDay(s: GameState, days: number): number {
  let n = 0;
  while (n < days) {
    const r = advance(s, 1);
    if (r.daysStepped === 0) break;
    n += r.daysStepped;
  }
  return n;
}

describe('离线推进与在线逐位相同', () => {
  const cases: [number, number][] = [[1, 0], [2, 0], [3, 120], [4, 200], [5, 400], [7, 30], [11, 650]];
  for (const [seed, play] of cases) {
    it(`种子 ${seed}，先玩 ${play} 天：离线到下一个决策与在线逐日跑到同一时刻 JSON 全等`, () => {
      const online = started(seed, play), offline = cloneState(online);
      const rep = advanceOffline(offline, msForDays(OFFLINE_MAX_DAYS));
      const n = onlineDayByDay(online, rep.daysRequested);
      expect(n).toBe(rep.daysStepped);
      expect(json(offline)).toBe(json(online));
      expect(rep.toDay).toBe(offline.day);
      expect(rep.toDay - rep.fromDay).toBe(rep.daysStepped);
      if (rep.stoppedBy === 'decision') expect(rep.stoppedDecision?.id).toBe(offline.events.pending?.id);
    });
  }

  it('一连几次离线（每次回来答掉停下的决策）与在线（同样的回答）一致', () => {
    const online = started(9, 50), offline = cloneState(online);
    for (let k = 0; k < 6; k++) {
      const rep = advanceOffline(offline, msForDays(OFFLINE_MAX_DAYS));
      onlineDayByDay(online, rep.daysRequested);
      for (const s of [offline, online]) {
        while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
      }
      expect(json(offline)).toBe(json(online));
    }
  });

  it('业务委托给调度员时（每日步进的第 0 步代做日常操作），离线与在线逐日一致，几轮下来仍全等', () => {
    const answerAll = (s: GameState): void => {
      while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
    };
    for (const [seed, play] of [[3, 0], [6, 300]] as const) {
      const online = started(seed, play);
      // 解锁调度员和自动研究（同 dispatcher.test 的 unlock），开放的四个域都委托到“常规自主”；超容量也照样能委托
      for (const f of ['dispatcher', 'autoResearch'] as const) {
        const n = TECH_NODES.find((x) => x.unlocks.includes(f))!;
        if (!online.tech.done.includes(n.id)) online.tech.done.push(n.id);
      }
      recomputeTechEffects(online);
      online.tech.flags.dispatcher = true;
      online.tech.flags.autoResearch = true;
      for (const domain of ['launchOps', 'production', 'buildout', 'autoResearch'] as const) {
        const r = applyAction(online, { type: 'setDelegation', domain, autonomy: 2 });
        expect(r.ok, r.ok ? '' : r.message).toBe(true);
      }
      const offline = cloneState(online);
      for (let k = 0; k < 4; k++) {
        const rep = advanceOffline(offline, msForDays(OFFLINE_MAX_DAYS));
        expect(onlineDayByDay(online, rep.daysRequested)).toBe(rep.daysStepped);
        expect(json(offline), `种子 ${seed} 第 ${k + 1} 轮`).toBe(json(online));
        answerAll(offline);
        answerAll(online);
      }
      expect(Object.values(offline.oversight.delegations).some((d) => d.lastRunDay !== null), `种子 ${seed}：调度员没有代做过`).toBe(true);
    }
  });
});

describe('离线报告', () => {
  it('数据自洽：天数、现金与信誉变化、日志区间、停下的决策', () => {
    const s = started(21, 100);
    const cash0 = totalCash(s), cred0 = s.projects.credibility, seq0 = s.events.nextLogSeq;
    const rep = advanceOffline(s, msForDays(OFFLINE_MAX_DAYS));
    expect(rep.maxDays).toBe(OFFLINE_MAX_DAYS);
    expect(rep.cashDeltaUsd).toBe(totalCash(s) - cash0);
    expect(rep.deltas.cashUsd).toBe(rep.cashDeltaUsd);
    expect(rep.credibilityDelta).toBe(s.projects.credibility - cred0);
    expect(rep.log.every((e) => e.seq >= seq0)).toBe(true);
    expect(rep.log.length).toBe(s.events.nextLogSeq - seq0);
    expect(Object.values(rep.logCounts).reduce((a, b) => a + b, 0)).toBe(rep.log.length);
    expect(rep.highlights.length).toBeLessThanOrEqual(OFFLINE_REPORT_LOG_CAP);
    const seqs = rep.highlights.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(rep.deltas.projectsCompleted).toBeGreaterThanOrEqual(0);
    expect(rep.deltas.flights).toBeGreaterThanOrEqual(0);
    if (rep.stoppedBy === 'decision') {
      expect(rep.pendingDecisionId).not.toBeNull();
      expect(rep.stoppedDecision).toMatchObject({ id: rep.pendingDecisionId, kind: s.events.pending!.kind, title: s.events.pending!.title });
    }
    expect(JSON.stringify(rep)).not.toMatch(/trueDays|govUntil|slip/);
  });

  it('日志多于上限时摘要取重要的、按时间排，计数仍是全量', () => {
    const s = started(22, 0);
    const rep = advanceOffline(s, msForDays(OFFLINE_MAX_DAYS), { maxDays: 400 });
    expect(rep.highlights.length).toBeLessThanOrEqual(OFFLINE_REPORT_LOG_CAP);
    expect(rep.highlights.every((h) => rep.log.some((e) => e.seq === h.seq))).toBe(true);
  });

  it('上限：超过日历 3 个月被截断，maxDays 选项可以放宽；离线太短或有待决决策时不推进', () => {
    expect(offlineMaxDays(started(23))).toBe(OFFLINE_MAX_DAYS);
    const s = started(23);
    const rep = advanceOffline(s, msForDays(1000));
    expect(rep.capped).toBe(true);
    expect(rep.daysRequested).toBe(OFFLINE_MAX_DAYS);
    const t = started(23);
    const wide = advanceOffline(t, msForDays(1000), { maxDays: 1500 });
    expect(wide.capped).toBe(false);
    expect(wide.daysRequested).toBe(1000);
    expect(wide.daysStepped).toBeGreaterThanOrEqual(rep.daysStepped);
    const u = started(24);
    expect(advanceOffline(u, 1000)).toMatchObject({ stoppedBy: 'none', daysStepped: 0, highlights: [] });
    const v = createInitialState(24); // 合并决策待决
    const blocked = advanceOffline(v, msForDays(30));
    expect(blocked).toMatchObject({ daysStepped: 0, stoppedBy: 'decision' });
    expect(blocked.stoppedDecision?.kind).toBe('merger');
  });

  it('换算：现实分钟 × 基础流速', () => {
    expect(offlineDaysFor(120_000)).toBeCloseTo(2 * BASE_DAYS_PER_MINUTE, 12);
  });
});
