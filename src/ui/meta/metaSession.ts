// metaSession.ts — 浏览器里的跨局存档会话：内存里一份 MetaSave，改了就经 save/metaStore 写回 wl.meta，并通知订阅者。
// 跨局存档只在界面层：模拟只读开局时组装进 run 的 loadout，从不读 wl.meta（设计 13.4）。
// localStorage 用不了（隐私模式、Node 测试）时只放内存，写盘的错误记下来给界面提示。

import { useEffect, useReducer } from 'preact/hooks';
import { createMetaStore } from '../../save/metaStore';
import type { KeyValueStorage } from '../../save/storage';
import type { CatalogId, MetaLoadResult, MetaSave, RunSummary } from '../../sim/meta';
import { emptyMetaSave, exportMetaString, importMetaString } from '../../sim/meta';
import { applyReveal, buyUnlock, withFirstAnswer } from './runMeta';
import { t as tr } from '../i18n/lang';

export interface MetaSession {
  get(): MetaSave;
  /** 读的时候跨局存档坏了的原因（没坏为 null）。 */
  loadError(): string | null;
  /** 最近一次写盘失败的原因（成功为 null）。 */
  saveError(): string | null;
  /** 整份替换（导入确认之后）。 */
  replace(next: MetaSave): void;
  /** 记一道题的第一次作答（identity = runMeta.questionIdentity；已记过不改）。 */
  recordFirstAnswer(runKey: string, identity: string, p: number | null): void;
  /** 用洞见买一个解锁；买不起或已解锁返回 false。 */
  buy(id: CatalogId): boolean;
  /** 揭晓写进跨局存档（每局只记一次）；返回是不是第一次。 */
  recordReveal(summary: RunSummary): boolean;
  /** 开局时记下进行中的局。 */
  setActiveRun(runKey: string | null): void;
  exportString(): string;
  /** 只校验、不写入（界面二次确认之后再 replace）。 */
  parseImport(text: string): MetaLoadResult;
  subscribe(fn: () => void): () => void;
  getVersion(): number;
}

/** 一个只放内存的存储（localStorage 用不了时）。 */
export function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k, v) => { m.set(k, v); },
    removeItem: (k) => { m.delete(k); },
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  } as KeyValueStorage;
}

export function createMetaSession(storage: KeyValueStorage): MetaSession {
  const store = createMetaStore({ storage });
  let cur: MetaSave;
  let loadErr: string | null = null;
  try {
    const r = store.loadChecked();
    cur = r.meta;
    loadErr = r.error;
  } catch (e) {
    cur = emptyMetaSave();
    loadErr = tr(`读不了跨局存档：${(e as Error).message}`, `Cannot read the cross-run save: ${(e as Error).message}`);
  }
  let saveErr: string | null = null;
  let version = 0;
  const listeners = new Set<() => void>();

  const commit = (next: MetaSave): void => {
    if (next === cur) return;
    cur = next;
    try {
      store.save(next);
      saveErr = null;
      loadErr = null;   // 写过一次，坏的原文已经被换掉
    } catch (e) {
      saveErr = tr(`跨局存档写不进去（${(e as Error).message}）：这次的变化只在本页有效`, `Cannot write the cross-run save (${(e as Error).message}): this change only lasts on this page`);
    }
    version++;
    for (const f of listeners) f();
  };

  return {
    get: () => cur,
    loadError: () => loadErr,
    saveError: () => saveErr,
    replace: (next) => commit(next),
    recordFirstAnswer: (runKey, identity, p) => commit(withFirstAnswer(cur, runKey, identity, p)),
    buy(id) {
      const next = buyUnlock(cur, id);
      if (next === null) return false;
      commit(next);
      return true;
    },
    recordReveal(summary) {
      const r = applyReveal(cur, summary);
      commit(r.meta);
      return r.first;
    },
    setActiveRun: (runKey) => { if (cur.activeRunId !== runKey) commit({ ...cur, activeRunId: runKey }); },
    exportString: () => exportMetaString(cur),
    parseImport: (text) => importMetaString(text),
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    getVersion: () => version,
  };
}

let shared: MetaSession | null = null;

/** 浏览器里唯一的跨局存档会话（localStorage 用不了时只放内存）。 */
export function metaSession(): MetaSession {
  if (shared === null) {
    let st: KeyValueStorage | null = null;
    try { st = typeof localStorage !== 'undefined' ? (localStorage as KeyValueStorage) : null; } catch { st = null; }
    shared = createMetaSession(st ?? memoryStorage());
  }
  return shared;
}

/** 组件里读跨局存档（变化时重渲染）。 */
export function useMeta(): MetaSave {
  const s = metaSession();
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => s.subscribe(() => force(0)), [s]);
  return s.get();
}
