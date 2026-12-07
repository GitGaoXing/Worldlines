// metaStore.ts — 跨局存档 ems.meta 的浏览器适配层（M5，E5；设计 13.4）。唯一碰 localStorage 键 ems.meta 的地方；
// 与 storage.ts 的 ems.save.* 分开（清存档不清它）。序列化、迁移、导出/导入字符串、洞见与解锁的业务逻辑都是
// src/sim/meta.ts 的纯函数，这里只做“读、写、替换”。
//
// 用法（界面，H5）：
//   const meta = createMetaStore();
//   const cur = meta.load();                 // MetaSave（第一次用返回 emptyMetaSave()）
//   meta.save({ ...cur, insight: { earned: cur.insight.earned + 5, spent: cur.insight.spent } });
//   meta.recordRun(summary);                 // 追加一条 RunSummary，并把它的洞见计入 insight.earned
//   meta.exportCurrent() / meta.importString(str)（导入前界面要二次确认，导入成功后整体替换 ems.meta）

import {
  deserializeMetaSave, emptyMetaSave, exportMetaString, importMetaString, type MetaLoadResult, type MetaSave, type RunSummary,
} from '../sim/meta';
import type { KeyValueStorage } from './storage';

const KEY_META = 'ems.meta';

export interface MetaStore {
  /** 读跨局存档；没有存过或坏了就返回一份新的（emptyMetaSave()），不抛错。 */
  load(): MetaSave;
  /** 整份替换（导入、或界面自己改完 insight/unlocks/firstAnswers 之后写回）。 */
  save(meta: MetaSave): void;
  /** 追加一条 RunSummary，并把它的洞见计入 insight.earned（纯函数 buildRunSummary 已经算好 summary.insight）。 */
  recordRun(meta: MetaSave, summary: RunSummary): MetaSave;
  exportCurrent(meta: MetaSave): string;
  /** 导入校验；成功只返回解析结果，不自动写盘——界面二次确认后再调 save()。 */
  importString(str: string): MetaLoadResult;
  clear(): void;
}

export interface MetaStoreOptions {
  storage?: KeyValueStorage;
}

export function createMetaStore(opts: MetaStoreOptions = {}): MetaStore {
  const storage = opts.storage ?? globalThis.localStorage;

  const load = (): MetaSave => {
    const text = storage.getItem(KEY_META);
    if (text === null) return emptyMetaSave();
    const r = deserializeMetaSave(text);
    return r.ok ? r.meta : emptyMetaSave();
  };

  const save = (meta: MetaSave): void => {
    storage.setItem(KEY_META, JSON.stringify(meta));
  };

  return {
    load,
    save,
    recordRun: (meta, summary) => ({
      ...meta,
      runs: [...meta.runs, summary],
      insight: { earned: meta.insight.earned + summary.insight.total, spent: meta.insight.spent },
    }),
    exportCurrent: (meta) => exportMetaString(meta),
    importString: (str) => importMetaString(str),
    clear: () => storage.removeItem(KEY_META),
  };
}
