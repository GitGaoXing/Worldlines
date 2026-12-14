// migrateStorageKeys.ts — 项目改名（Elon Musk Simulator → Worldlines / 世界线）后，把 localStorage 里旧前缀 ems. 的键搬到 wl.。
// 只在浏览器入口（src/main.tsx）启动最前调一次。已有同名 wl. 键时不覆盖；搬完删旧键；存储不可用或抛错时静默跳过。

export const LEGACY_KEY_PREFIX = 'ems.';
export const KEY_PREFIX = 'wl.';

interface MigratableStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): MigratableStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function migrateStorageKeys(storage: MigratableStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    const oldKeys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null && k.startsWith(LEGACY_KEY_PREFIX)) oldKeys.push(k);
    }
    for (const k of oldKeys) {
      try {
        const nk = KEY_PREFIX + k.slice(LEGACY_KEY_PREFIX.length);
        if (storage.getItem(nk) === null) {
          const v = storage.getItem(k);
          if (v !== null) storage.setItem(nk, v);
        }
        storage.removeItem(k);
      } catch {
        // 单个键失败（如配额满）：留着旧键，下次启动再试
      }
    }
  } catch {
    // 存储整体不可用：不影响启动
  }
}
