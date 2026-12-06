import { describe, expect, it } from 'vitest';
import { createGameStore, MAX_DAYS_PER_CALL, type GameStore } from '../src/ui/game/store';
import { BASE_DAYS_PER_MINUTE, DAYS_PER_YEAR, PHASE_SPEED_FACTOR } from '../src/data/balance';

/** 用默认选项回答所有待决决策。 */
function answerAll(store: GameStore): void {
  for (let i = 0; i < 32 && store.state?.events.pending; i++) {
    const d = store.state.events.pending;
    const r = store.dispatch({ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
    expect(r.ok).toBe(true);
  }
}

describe('游戏仓库：流速换算', () => {
  it('×1 下 60 秒现实时间 = 364/12 天', () => {
    const store = createGameStore();
    store.newGame(42);
    expect(store.speed).toBe(1);
    expect(store.daysPerMs() * 60_000).toBeCloseTo(DAYS_PER_YEAR / 12, 12);
    expect(BASE_DAYS_PER_MINUTE).toBeCloseTo(364 / 12, 12);
  });

  it('小数累进不丢：每次 1 秒，3 分钟正好 91 天', () => {
    const store = createGameStore();
    store.newGame(42);
    answerAll(store);
    const day0 = store.state!.day;
    for (let i = 0; i < 60; i++) store.advanceByRealMs(1000);
    expect(store.state!.day - day0).toBe(30);
    expect(store.dayFraction).toBeCloseTo(1 / 3, 9);
    for (let i = 0; i < 120; i++) {
      answerAll(store);
      store.advanceByRealMs(1000);
    }
    expect(store.state!.day - day0).toBe(91);
    expect(store.dayFraction).toBeLessThan(1e-6);
  });

  it('倍速与阶段系数相乘', () => {
    const store = createGameStore();
    store.newGame(42);
    const base = store.daysPerMs();
    store.setSpeed(16);
    expect(store.daysPerMs()).toBeCloseTo(base * 16, 15);
    store.state!.phase.current = 3;
    expect(store.daysPerMs()).toBeCloseTo(base * 16 * PHASE_SPEED_FACTOR[2], 15);
    store.setSpeed(0);
    expect(store.daysPerMs()).toBe(0);
    expect(store.advanceByRealMs(60_000)).toBe(0);
  });

  it('单次调用推进的天数有上限（后台回来不卡死），小数部分留着', () => {
    const store = createGameStore();
    store.newGame(42);
    answerAll(store);
    store.setSpeed(16);
    const day0 = store.state!.day;
    const n = store.advanceByRealMs(3_600_000);
    expect(n).toBeLessThanOrEqual(MAX_DAYS_PER_CALL);
    expect(store.state!.day - day0).toBe(n);
    expect(store.dayFraction).toBeGreaterThanOrEqual(0);
    expect(store.dayFraction).toBeLessThan(1);
  });
});

describe('游戏仓库：待决决策', () => {
  it('有待决决策时时间不走，现实时间也不累进', () => {
    const store = createGameStore();
    store.newGame(42);
    expect(store.state!.events.pending).not.toBeNull();
    expect(store.isBlocked()).toBe(true);
    expect(store.advanceByRealMs(60_000)).toBe(0);
    expect(store.state!.day).toBe(0);
    expect(store.dayFraction).toBe(0);
    expect(store.speed).toBe(1);
  });

  it('回答后按原来的流速继续', () => {
    const store = createGameStore();
    store.newGame(42);
    store.setSpeed(4);
    store.advanceByRealMs(10_000);
    answerAll(store);
    expect(store.isBlocked()).toBe(false);
    expect(store.speed).toBe(4);
    const n = store.advanceByRealMs(1000);
    // ×4：1 秒 ≈ 2.02 天
    expect(n).toBe(Math.floor((BASE_DAYS_PER_MINUTE * 4) / 60));
  });

  it('advanceDays 遇到决策停下', () => {
    const store = createGameStore();
    store.newGame(42);
    expect(store.advanceDays(10)).toBe(0);
    answerAll(store);
    const n = store.advanceDays(DAYS_PER_YEAR);
    expect(n).toBeGreaterThan(0);
    expect(n === DAYS_PER_YEAR || store.isBlocked()).toBe(true);
  });
});

describe('游戏仓库：行动', () => {
  it('成功的行动记进日志，失败的不记，错误留着', () => {
    const store = createGameStore();
    store.newGame(42);
    const bad = store.dispatch({ type: 'answerDecision', decisionId: 'nope', optionId: 'x' });
    expect(bad.ok).toBe(false);
    expect(store.actionLog.length).toBe(0);
    expect(store.lastError?.message).toBe((bad as { message: string }).message);
    const d = store.state!.events.pending!;
    const ok = store.dispatch({ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
    expect(ok.ok).toBe(true);
    expect(store.actionLog).toEqual([{ day: 0, action: { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId } }]);
    expect(store.lastError).toBeNull();
  });

  it('没开局时 dispatch 失败、不抛错', () => {
    const store = createGameStore();
    const r = store.dispatch({ type: 'setUnitTarget', target: 'optimus', value: 1 });
    expect(r.ok).toBe(false);
  });

  it('订阅：每次变化通知并加版本号', () => {
    const store = createGameStore();
    const reasons: string[] = [];
    const off = store.subscribe((r) => reasons.push(r));
    const v0 = store.getVersion();
    store.newGame(42);
    store.setSpeed(16);
    answerAll(store);
    store.advanceByRealMs(1000);
    off();
    store.setSpeed(4);
    expect(reasons).toEqual(['load', 'speed', 'action', 'tick']);
    expect(store.getVersion()).toBe(v0 + 5);
  });
});

describe('游戏仓库：模拟出错', () => {
  it('stepDayInPlace 抛错时暂停、记下 fault，不往外抛', () => {
    const store = createGameStore();
    store.newGame(42);
    answerAll(store);
    store.setSpeed(16);
    (store.state as unknown as Record<string, unknown>).finance = undefined;
    expect(() => store.advanceByRealMs(5000)).not.toThrow();
    expect(store.fault).toMatch(/出错/);
    expect(store.speed).toBe(0);
    store.setSpeed(4);
    expect(store.speed).toBe(0);
    store.newGame(42);
    expect(store.fault).toBeNull();
  });
});

describe('游戏仓库：确定性', () => {
  it('同样的调用序列得到逐位相同的状态', () => {
    const run = (): string => {
      const store = createGameStore();
      store.newGame(7);
      store.setSpeed(16);
      for (let i = 0; i < 400; i++) {
        answerAll(store);
        store.advanceByRealMs(16.7 + (i % 5));
      }
      return JSON.stringify({ state: store.state, log: store.actionLog, frac: store.dayFraction });
    };
    const a = run();
    expect(a).toBe(run());
    expect(JSON.parse(a).state.day).toBeGreaterThan(30);
  });
});
