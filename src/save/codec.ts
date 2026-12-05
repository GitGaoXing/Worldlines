// codec.ts — 存档的序列化、反序列化与迁移。纯函数，没有 DOM，可在 Node 里测试。
//
// 存档 = 信封 { format, schema, state }，JSON。导出字符串 = 存档 JSON 的 UTF-8 再 base64（便于复制粘贴）。
// 读档时若 schema 比当前旧，按 MIGRATIONS 逐版升级；比当前新则拒绝（新版本的存档旧代码读不了）。
// 改动 GameState 形状时：state.ts 的 SCHEMA_VERSION 加一，并在 MIGRATIONS 里加一条“从 n 到 n+1”的迁移。

import { SCHEMA_VERSION, type GameState } from '../sim/state';

export const SAVE_FORMAT = 'ems-save';

export interface SaveEnvelope {
  format: typeof SAVE_FORMAT;
  schema: number;
  state: unknown;
}

/** 从版本 n 升到 n+1 的迁移：输入旧状态（纯 JSON），返回新状态。 */
export type Migration = (old: Record<string, unknown>) => Record<string, unknown>;

/** 迁移表：键是“从哪一版”。M2 是第 1 版，还没有迁移。 */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

export type LoadResult = { ok: true; state: GameState; migratedFrom: number | null } | { ok: false; error: string };

export function serializeState(s: GameState): string {
  const env: SaveEnvelope = { format: SAVE_FORMAT, schema: s.schema, state: s };
  return JSON.stringify(env);
}

/** 把旧版本状态逐版升级到 target。 */
export function migrate(
  state: Record<string, unknown>, from: number, target: number = SCHEMA_VERSION, migrations: Readonly<Record<number, Migration>> = MIGRATIONS,
): Record<string, unknown> {
  let s = state;
  for (let v = from; v < target; v++) {
    const m = migrations[v];
    if (!m) throw new Error(`缺少从第 ${v} 版到第 ${v + 1} 版的存档迁移`);
    s = m(s);
    s.schema = v + 1;
  }
  return s;
}

export function deserializeState(
  text: string, opts: { target?: number; migrations?: Readonly<Record<number, Migration>> } = {},
): LoadResult {
  const target = opts.target ?? SCHEMA_VERSION;
  let env: SaveEnvelope;
  try {
    env = JSON.parse(text) as SaveEnvelope;
  } catch {
    return { ok: false, error: '存档不是有效的 JSON' };
  }
  if (!env || env.format !== SAVE_FORMAT || typeof env.schema !== 'number' || typeof env.state !== 'object' || env.state === null) {
    return { ok: false, error: '不是本游戏的存档' };
  }
  if (env.schema > target) return { ok: false, error: `存档来自更新的版本（第 ${env.schema} 版），请更新游戏` };
  try {
    const migrated = env.schema < target ? migrate(env.state as Record<string, unknown>, env.schema, target, opts.migrations ?? MIGRATIONS) : env.state;
    return { ok: true, state: migrated as unknown as GameState, migratedFrom: env.schema < target ? env.schema : null };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- 导出字符串（base64，UTF-8 安全）

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function exportString(s: GameState): string {
  return toBase64(new TextEncoder().encode(serializeState(s)));
}

export function importString(str: string): LoadResult {
  let text: string;
  try {
    text = new TextDecoder().decode(fromBase64(str.trim()));
  } catch {
    return { ok: false, error: '存档字符串无法解码' };
  }
  return deserializeState(text);
}
