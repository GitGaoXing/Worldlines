import { describe, expect, it } from 'vitest';
import { migrateStorageKeys } from '../src/save/migrateStorageKeys';

function fakeStorage(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    m,
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

describe('migrateStorageKeys', () => {
  it('把 ems. 键复制到 wl. 并删掉旧键，其他键不动', () => {
    const s = fakeStorage({ 'ems.save.current': 'A', 'ems.panel.index': 'B', 'ems.report.v1': 'C', other: 'D', 'items.x': 'E' });
    migrateStorageKeys(s);
    expect(Object.fromEntries(s.m)).toEqual({ 'wl.save.current': 'A', 'wl.panel.index': 'B', 'wl.report.v1': 'C', other: 'D', 'items.x': 'E' });
  });

  it('已有 wl. 键时不覆盖，但仍删旧键；重复跑无副作用', () => {
    const s = fakeStorage({ 'ems.meta': 'old', 'wl.meta': 'new' });
    migrateStorageKeys(s);
    migrateStorageKeys(s);
    expect(Object.fromEntries(s.m)).toEqual({ 'wl.meta': 'new' });
  });

  it('存储抛错或不可用时不抛', () => {
    const throwing = {
      get length(): number { throw new Error('denied'); },
      key: () => { throw new Error('denied'); },
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    expect(() => migrateStorageKeys(throwing)).not.toThrow();
    expect(() => migrateStorageKeys(null)).not.toThrow();
    const quota = fakeStorage({ 'ems.a': '1' });
    quota.setItem = () => { throw new Error('quota'); };
    expect(() => migrateStorageKeys(quota)).not.toThrow();
    expect(quota.m.has('ems.a')).toBe(true);
  });
});
