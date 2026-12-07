import { describe, expect, it } from 'vitest';
import { DAYS_PER_YEAR, LEASE_DECISION_LEAD_DAYS, MODEL_RELEASE_INTERVAL_DAYS, MODEL_RELEASE_JITTER } from '../src/data/balance';
import { createInitialState, type GameState } from '../src/sim/state';
import { boardIntervalDays, closePending, isWinter, stepEvents } from '../src/sim/events';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { totalCash } from '../src/sim/economy';
import { POOL_IDS } from '../src/sim/ids';

// M4 修复 G2（R-36）：董事会的间隔改按现实分钟定义；阶段一折算回游戏日正好是原来的 91 天。
const BOARD_INTERVAL_DAYS = boardIntervalDays(1);

const SEED = 99;

function fresh(): GameState {
  const s = createInitialState(SEED);
  s.events.pending = null;
  s.events.queue.length = 0;
  return s;
}

/** 只跑事件模块一天；当天开出的决策全部关掉（只记下 kind）。 */
function evDay(s: GameState, opened: { day: number; kind: string; ref: string | null }[]): void {
  stepEvents(s);
  while (s.events.pending !== null) {
    opened.push({ day: s.day, kind: s.events.pending.kind, ref: s.events.pending.ref });
    closePending(s);
  }
  s.day++;
}

describe('排程', () => {
  it('季度董事会：第 91 天第一次，之后每季度一次，同一天不重复', () => {
    const s = fresh();
    const opened: { day: number; kind: string; ref: string | null }[] = [];
    for (let i = 0; i < 2 * DAYS_PER_YEAR; i++) evDay(s, opened);
    const boards = opened.filter((o) => o.kind === 'board').map((o) => o.day);
    expect(boards[0]).toBe(BOARD_INTERVAL_DAYS);
    expect(boards).toEqual(Array.from({ length: 7 }, (_, i) => (i + 1) * BOARD_INTERVAL_DAYS));
  });

  it('租约到期前 LEASE_DECISION_LEAD_DAYS 天、每份租约开一次', () => {
    const s = fresh();
    const opened: { day: number; kind: string; ref: string | null }[] = [];
    const lastEnd = Math.max(...s.compute.leases.map((l) => l.endDay));
    while (s.day < lastEnd) evDay(s, opened);
    const leases = opened.filter((o) => o.kind === 'leaseExpiry');
    expect(leases.map((o) => o.ref).sort()).toEqual(s.compute.leases.map((l) => l.id).sort());
    for (const o of leases) {
      const l = s.compute.leases.find((x) => x.id === o.ref)!;
      expect(o.day).toBe(Math.max(0, l.endDay - LEASE_DECISION_LEAD_DAYS));
    }
  });

  it('模型发布：间隔在 MODEL_RELEASE_INTERVAL_DAYS ± 抖动之内，且有抖动', () => {
    const s = fresh();
    const opened: { day: number; kind: string; ref: string | null }[] = [];
    for (let i = 0; i < 6 * DAYS_PER_YEAR; i++) evDay(s, opened);
    const days = opened.filter((o) => o.kind === 'modelRelease').map((o) => o.day);
    expect(days.length).toBeGreaterThan(10);
    const gaps = days.map((d, i) => d - (i === 0 ? 0 : days[i - 1]));
    for (const g of gaps) {
      expect(g).toBeGreaterThanOrEqual(Math.floor(MODEL_RELEASE_INTERVAL_DAYS * (1 - MODEL_RELEASE_JITTER)));
      expect(g).toBeLessThanOrEqual(Math.ceil(MODEL_RELEASE_INTERVAL_DAYS * (1 + MODEL_RELEASE_JITTER)));
    }
    expect(new Set(gaps).size).toBeGreaterThan(1);
  });
});

describe('世界线事件的日志', () => {
  it('新出现的里程碑记一次中文日志；开局已有的不记', () => {
    const s = fresh();
    s.world.state.ms.C1 = 2026.9; // 假装开局已有
    const opened: { day: number; kind: string; ref: string | null }[] = [];
    evDay(s, opened); // 第 0 天：静默登记
    s.world.state.ms.AR = 2027.02;
    while (s.day < 22) evDay(s, opened);
    const w = s.events.log.filter((l) => l.kind === 'world');
    expect(w).toHaveLength(1);
    expect(w[0].text).toContain('研发自动化');
    expect(w[0].day).toBe(7);
  });

  it('寒冬的开始与结束各记一次，不透露时长', () => {
    const s = fresh();
    const p = s.world.params;
    p.winter = true; p.winterStart = 2027.0; p.winterLen = 0.1;
    const opened: { day: number; kind: string; ref: string | null }[] = [];
    expect(isWinter(s)).toBe(true);
    evDay(s, opened);
    evDay(s, opened);
    s.world.reading.t = 2027.2; // 世界层读数越过寒冬结束
    evDay(s, opened);
    evDay(s, opened);
    const texts = s.events.log.filter((l) => l.kind === 'world').map((l) => l.text);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('寒冬开始');
    expect(texts[1]).toContain('寒冬结束');
    for (const t of texts) expect(t).not.toMatch(/\d+(\.\d+)? ?年/);
  });

  it('监管减速的开始与结束各记一次', () => {
    const s = fresh();
    const opened: { day: number; kind: string; ref: string | null }[] = [];
    s.world.state.govUntil = 2027.5;
    evDay(s, opened);
    evDay(s, opened);
    s.world.reading.t = 2027.6;
    evDay(s, opened);
    const texts = s.events.log.filter((l) => l.kind === 'world').map((l) => l.text);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('监管减速');
    expect(texts[1]).toContain('结束');
  });
});

describe('走 tick.advance 的长跑', () => {
  const run = (): GameState => {
    const s = createInitialState(SEED);
    advance(s, DAYS_PER_YEAR * 2, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    return s;
  };
  it('两年：不变量不破、现金池非负、同种子两次结果相同', () => {
    const a = run();
    expect(a.day).toBe(DAYS_PER_YEAR * 2);
    for (const p of POOL_IDS) expect(a.finance.pools[p]).toBeGreaterThanOrEqual(0);
    expect(totalCash(a)).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(run())).toBe(JSON.stringify(a));
  });
});
