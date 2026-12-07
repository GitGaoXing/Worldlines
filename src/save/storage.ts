// storage.ts — 存档的浏览器适配层：localStorage、每 10 秒自动保存、每个日历年一个检查点、导出/导入字符串。
// 这是 src/sim 之外唯一碰 localStorage 和定时器的地方。序列化与迁移在 codec.ts（纯函数）。
//
// 用法（UI 包）：
//   const saves = createSaveManager({ getState: () => store.state });
//   saves.startAutosave();            // 每 AUTOSAVE_MS 存一次当前局，并在跨年时留检查点
//   const r = saves.loadCurrent();    // { ok, state } | { ok: false, error }
//   saves.listCheckpoints();          // [{ year, key }]，按年份升序
//   saves.exportCurrent() / saves.importString(str)
// 离线推进（M3）：读档后按墙钟差补算到下一个需要拍板的事件为止，用 tick.advance(…, { policy })；墙钟只在这一层读。

import { yearIndex } from '../sim/calendar';
import { findJsonHazard } from '../sim/invariants';
import { T0 } from '../data/priors';
import type { GameState } from '../sim/state';
import { deserializeState, exportString, importString, serializeState, type LoadResult } from './codec';

/** 自动保存间隔，毫秒（PLAN：每 10 秒）。 */
export const AUTOSAVE_MS = 10_000;
/** 最多保留几个年度检查点（localStorage 只有约 5 MB；多出来的删最旧的）。 */
export const CHECKPOINT_KEEP = 12;

const KEY_CURRENT = 'ems.save.current';
const KEY_SAVED_AT = 'ems.save.savedAt';
const KEY_CHECKPOINT_PREFIX = 'ems.save.checkpoint.';

/** localStorage 的最小接口（测试时可以传一个内存实现）。 */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export interface SaveManager {
  saveNow(): { ok: true } | { ok: false; error: string };
  loadCurrent(): LoadResult;
  /** 上次保存的墙钟时间（毫秒），没有存档为 null。离线推进用。 */
  savedAt(): number | null;
  listCheckpoints(): { year: number; key: string }[];
  loadCheckpoint(year: number): LoadResult;
  exportCurrent(): string | null;
  importString(str: string): LoadResult;
  clear(): void;
  startAutosave(): void;
  stopAutosave(): void;
}

export interface SaveManagerOptions {
  getState: () => GameState | null;
  storage?: KeyValueStorage;
  /** 墙钟（毫秒）。默认 Date.now；只在这一层使用。 */
  now?: () => number;
  autosaveMs?: number;
}

export function createSaveManager(opts: SaveManagerOptions): SaveManager {
  const storage = opts.storage ?? globalThis.localStorage;
  const now = opts.now ?? (() => Date.now());
  let timer: ReturnType<typeof setInterval> | null = null;

  const checkpoints = (): { year: number; key: string }[] => {
    const out: { year: number; key: string }[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(KEY_CHECKPOINT_PREFIX)) out.push({ year: +k.slice(KEY_CHECKPOINT_PREFIX.length), key: k });
    }
    return out.sort((a, b) => a.year - b.year);
  };

  /** 写入；空间不够时删最旧的检查点重试。 */
  const put = (key: string, value: string): void => {
    for (;;) {
      try { storage.setItem(key, value); return; } catch (e) {
        const cps = checkpoints().filter((c) => c.key !== key);
        if (cps.length === 0) throw e;
        storage.removeItem(cps[0].key);
      }
    }
  };

  const saveNow = (): { ok: true } | { ok: false; error: string } => {
    const s = opts.getState();
    if (!s) return { ok: false, error: '没有进行中的游戏' };
    // 写盘前查非有限数等 JSON 装不下的值：NaN 存读档会变成 null 按 0 算，两局结果分叉。发现了就不存（上一次的存档原样保留）
    const hazard = findJsonHazard(s);
    if (hazard !== null) {
      console.error(`存档中止：${hazard}`);
      return { ok: false, error: `这一局的数据里出现了无效的数（NaN 或无穷大），为免存坏档这次没有保存；上一次的存档还在。（${hazard}）` };
    }
    try {
      const text = serializeState(s);
      put(KEY_CURRENT, text);
      put(KEY_SAVED_AT, String(now()));
      const year = T0 + yearIndex(s.day);
      const cpKey = KEY_CHECKPOINT_PREFIX + year;
      if (storage.getItem(cpKey) === null) {
        put(cpKey, text);
        const cps = checkpoints();
        for (let i = 0; i < cps.length - CHECKPOINT_KEEP; i++) storage.removeItem(cps[i].key);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: `保存失败：${(e as Error).message}` };
    }
  };

  const load = (key: string): LoadResult => {
    const text = storage.getItem(key);
    return text === null ? { ok: false, error: '没有存档' } : deserializeState(text);
  };

  return {
    saveNow,
    loadCurrent: () => load(KEY_CURRENT),
    savedAt: () => { const v = storage.getItem(KEY_SAVED_AT); return v === null ? null : +v; },
    listCheckpoints: checkpoints,
    loadCheckpoint: (year) => load(KEY_CHECKPOINT_PREFIX + year),
    exportCurrent: () => { const s = opts.getState(); return s ? exportString(s) : null; },
    importString: (str) => importString(str),
    clear: () => {
      for (const c of checkpoints()) storage.removeItem(c.key);
      storage.removeItem(KEY_CURRENT); storage.removeItem(KEY_SAVED_AT);
    },
    startAutosave: () => {
      if (timer !== null) return;
      timer = setInterval(() => { saveNow(); }, opts.autosaveMs ?? AUTOSAVE_MS);
    },
    stopAutosave: () => { if (timer !== null) { clearInterval(timer); timer = null; } },
  };
}
