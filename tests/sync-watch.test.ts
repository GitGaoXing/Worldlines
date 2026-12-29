// sync-watch.test.ts — “哪里更新了”（src/forecast/watch.ts 与 src/data/watchlist.ts）。数据全是手写的小样例，不联网。

import { describe, expect, it } from 'vitest';
import { OBSERVATION_QUANTITIES } from '../src/data/observations';
import { WATCHLIST } from '../src/data/watchlist';
import {
  compareWatch, parseSeriesResponse, parseWatchState, serializeWatchState, winterClue, yearOverYear,
  type Series, type WatchState,
} from '../src/forecast/watch';

type P = [string, number, string?];
const series = (id: string, points: P[], unit = 'x'): Series =>
  ({ id, unit, frequency: 'M', data: points.map(([date, value, status = 'closed']) => ({ date, value, status })) });
const run = (list: Series[], previous: WatchState | null, ids = list.map((s) => s.id)) =>
  compareWatch(parseSeriesResponse({ series: list }, ids), previous, ids);
const state = (entries: WatchState['series']): WatchState => ({ schemaVersion: 1, series: entries });

describe('比较', () => {
  it('第一次运行标“首次”，历史不算新增', () => {
    const r = run([series('a', [['2026-01', 1], ['2026-02', 2]])], null);
    expect(r.updated[0]).toMatchObject({ first: true, added: [], revised: null, latest: { date: '2026-02' } });
    expect(r.nextState.series.a).toEqual({ date: '2026-02', value: 2 });
  });

  it('只有 closed 的新点算新增；非 closed 的另外标出', () => {
    const prev = state({ a: { date: '2026-01', value: 1 } });
    const same = run([series('a', [['2026-01', 1], ['2026-02', 5, 'estimate']])], prev);
    expect(same.updated).toEqual([]);
    expect(same.unchanged[0].pending.map((p) => p.date)).toEqual(['2026-02']);
    expect(same.nextState.series.a).toEqual({ date: '2026-01', value: 1 });
    const more = run([series('a', [['2026-01', 1], ['2026-02', 2], ['2026-03', 3], ['2026-04', 4, 'forecast']])], prev);
    expect(more.updated[0].added.map((p) => p.date)).toEqual(['2026-02', '2026-03']);
    expect(more.updated[0].latest.date).toBe('2026-03');
  });

  it('上次记下的值被改过或没了，算修订', () => {
    const prev = state({ a: { date: '2026-02', value: 2 } });
    expect(run([series('a', [['2026-02', 2.5]])], prev).updated[0].revised).toEqual({ date: '2026-02', from: 2, to: 2.5 });
    expect(run([series('a', [['2026-01', 1], ['2026-02', 2, 'partial']])], prev).updated[0].revised).toEqual({ date: '2026-02', from: 2, to: null });
  });

  it('坏序列和缺的序列报出来，不拖累别的，状态保留上次记录', () => {
    const prev = state({ nan: { date: '2026-01', value: 1 }, gone: { date: '2026-01', value: 7 } });
    const bad = [
      series('nan', [['2026-01', Number.NaN]]), series('date', [['2026-13', 1]]), series('order', [['2026-02', 1], ['2026-01', 1]]),
      series('open', [['2026-01', 1, 'estimate']]), series('ok', [['2026-01', 3]]),
    ];
    const r = run(bad, prev, ['nan', 'date', 'order', 'open', 'gone', 'ok']);
    expect(r.problems.map((p) => p.id)).toEqual(['nan', 'date', 'order', 'open', 'gone']);
    expect(r.updated.map((d) => d.id)).toEqual(['ok']);
    expect(r.nextState.series).toEqual({ ...prev.series, ok: { date: '2026-01', value: 3 } });
  });

  it('整体结构不对时抛错', () => {
    expect(() => parseSeriesResponse({ error: 'x' }, ['a'])).toThrow('series');
  });
});

describe('同比', () => {
  const s = series('a', [['2025-01', 10], ['2025-02', 20, 'estimate'], ['2026-01', 15], ['2026-02', 30]]);
  it('按月份对齐；去年同月没有 closed 点就是 null', () => {
    expect(yearOverYear(s, '2026-01')).toEqual({ kind: 'pct', change: 0.5 });
    expect(yearOverYear(s, '2026-02')).toBeNull();
  });
  it('单位是 % 时给百分点差', () => {
    expect(yearOverYear({ ...s, unit: '%' }, '2026-01')).toEqual({ kind: 'pp', change: 5 });
  });
});

describe('寒冬线索', () => {
  const capex = (a: number, b: number, extra: P[] = []) =>
    series('master_51', [['2025-01', 100], ['2025-04', 100], ['2026-01', a], ['2026-04', b], ...extra]);
  it('两个相邻季度同比都下降才是 true', () => {
    expect(winterClue(capex(90, 95)).flag).toBe(true);
    expect(winterClue(capex(90, 105)).flag).toBe(false);
    expect(winterClue(capex(110, 95)).flag).toBe(false);
    expect(winterClue(capex(90, 95, [['2026-07', 1, 'estimate']])).flag).toBe(true);
  });
  it('数据不够是 null', () => {
    expect(winterClue(undefined).flag).toBeNull();
    expect(winterClue(series('master_51', [['2026-01', 1]])).flag).toBeNull();
    expect(winterClue(series('master_51', [['2025-04', 100], ['2026-01', 90], ['2026-04', 90]])).flag).toBeNull();
  });
  it('两个季度不相邻是 null', () => {
    const gap = series('master_51', [['2025-01', 100], ['2025-07', 100], ['2026-01', 90], ['2026-07', 90]]);
    expect(winterClue(gap).flag).toBeNull();
  });
});

describe('状态文件', () => {
  it('往返不变', () => {
    const s = state({ a: { date: '2026-02', value: 55.11629 } });
    expect(parseWatchState(serializeWatchState(s))).toEqual(s);
  });
  it('读不了时报清楚', () => {
    expect(() => parseWatchState('{')).toThrow('不是 JSON');
    expect(() => parseWatchState('{"schemaVersion":9,"series":{}}')).toThrow('schemaVersion');
    expect(() => parseWatchState('{"schemaVersion":1,"series":{"a":{"date":"2026","value":1}}}')).toThrow('a 的 date');
  });
});

describe('清单', () => {
  it('id 不重复，对应的量都是可观测量，来源是 https', () => {
    expect(new Set(WATCHLIST.map((w) => w.id)).size).toBe(WATCHLIST.length);
    for (const w of WATCHLIST) {
      if (w.quantity !== null) expect(OBSERVATION_QUANTITIES).toContain(w.quantity);
      expect(w.primary).toMatch(/^https:\/\//);
    }
  });
});
