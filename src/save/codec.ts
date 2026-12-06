// codec.ts — 存档的序列化、反序列化与迁移。纯函数，没有 DOM，可在 Node 里测试。
//
// 存档 = 信封 { format, schema, state }，JSON。导出字符串 = 存档 JSON 的 UTF-8 再 base64（便于复制粘贴）。
// 读档时若 schema 比当前旧，按 MIGRATIONS 逐版升级；比当前新则拒绝（新版本的存档旧代码读不了）。
// 改动 GameState 形状时：state.ts 的 SCHEMA_VERSION 加一，并在 MIGRATIONS 里加一条“从 n 到 n+1”的迁移。

import { SCHEMA_VERSION, type GameState, type InitContext, type WorldReading } from '../sim/state';
import { deriveStreamSeed, STREAM_IDS } from '../sim/random';
import { COMMIT_MATERIAL_COST_USD, PROJECTS_AT_START, PROJECT_TEMPLATES, TERAFAB_TESLA_SHARE, type ProjectTemplateId } from '../data/balance';
import { Y0_USD, type WorldParams } from '../data/priors';
import { observeWorld, type WorldState } from '../sim/world';
import { WORLD_C0_FLOPS } from '../sim/tick';
import { initMarkets } from '../sim/markets';
import { initTech } from '../sim/tech';
import { TECH_NODES } from '../data/tech';
import { initOversight } from '../sim/oversight';
import { initSignals } from '../sim/signals';
import type { RngStreams } from '../sim/random';

export const SAVE_FORMAT = 'ems-save';

export interface SaveEnvelope {
  format: typeof SAVE_FORMAT;
  schema: number;
  state: unknown;
}

/** 从版本 n 升到 n+1 的迁移：输入旧状态（纯 JSON），返回新状态。 */
export type Migration = (old: Record<string, unknown>) => Record<string, unknown>;

type Json = Record<string, unknown>;

/**
 * 第 1 版 → 第 2 版（M2 修复包 F）：
 * - rng：补新增的随机流（merger、release、lease、grokBonus、eta），种子照常由主种子和流名派生。
 * - 项目：补 paidUsd（游戏内实付；开局在建的项目扣掉开局前的那部分）、paidTeslaUsd（Terafab 按出资比例）、
 *   etaSeed（由主种子和项目 id 派生）、slipClass（模板类别；可重复模板在同类完工之后立项的按 routine）；
 *   承诺补 slack = 1、materiality = min(1, 计划花费 / COMMIT_MATERIAL_COST_USD)。
 * - 地面：补 sparePendingSelfPowerW = 0。
 */
function migrate1to2(o: Json): Json {
  const seed = (o.seed as number) | 0;
  const rng = { ...(o.rng as Json) };
  for (const id of STREAM_IDS) if (typeof rng[id] !== 'number') rng[id] = deriveStreamSeed(seed, id);
  const projects = o.projects as Json;
  const list = (projects.list as Json[]).map((p) => ({ ...p }));
  for (const p of list) {
    const t = p.template as ProjectTemplateId;
    const startDay = p.startDay as number, cost = p.costUsd as number, spent = p.spentUsd as number;
    // 开局在建的项目按 PROJECTS_AT_START 的顺序编号 p1、p2……，开局前已花 = progress × 计划花费。
    const idx = Number(String(p.id).slice(1)) - 1;
    const at = startDay < 0 ? PROJECTS_AT_START[idx] : undefined;
    const preStart = at !== undefined && at.template === t ? at.progress * cost : 0;
    const paid = Math.max(0, spent - preStart);
    p.paidUsd = paid;
    p.paidTeslaUsd = t === 'terafab' ? paid * TERAFAB_TESLA_SHARE : 0;
    p.etaSeed = deriveStreamSeed(seed, `eta:${p.id as string}`);
    const tb = PROJECT_TEMPLATES[t];
    const routine = tb.repeatable && list.some((q) => q !== p && q.template === t && q.status === 'done' && (q.doneDay as number) <= startDay);
    p.slipClass = routine ? 'routine' : tb.slip;
    if (p.commitment !== null && typeof p.commitment === 'object') {
      p.commitment = { ...(p.commitment as Json), slack: 1, materiality: Math.min(1, cost / COMMIT_MATERIAL_COST_USD) };
    }
  }
  return {
    ...o,
    rng,
    projects: { ...projects, list },
    ground: { ...(o.ground as Json), sparePendingSelfPowerW: 0 },
  };
}

/**
 * 第 2 版 → 第 3 版（M2 验收）：
 * - 发射：补 starship.reliabilityFlights = 0（“彻底整改”换来的等效飞行经验）。第 2 版的“整改”是之后几次飞行的
 *   失败概率减半（riskMult < 1），新版本没有这个机制，清掉；“加快复飞”的倍数（> 1）照旧。
 */
function migrate2to3(o: Json): Json {
  const launch = o.launch as Json;
  const st = { ...(launch.starship as Json), reliabilityFlights: 0 } as Json;
  if (typeof st.riskMult === 'number' && st.riskMult < 1) { st.riskMult = 1; st.riskFlightsLeft = 0; }
  return { ...o, launch: { ...launch, starship: st } };
}

/**
 * 第 3 版 → 第 4 版（M3 地基）：
 * - rng：补新增的随机流（tech、oversight），种子照常由主种子和流名派生；已有的流不动。
 * - 新切片 markets、tech、oversight、signals：调各模块的 initX 给初值（地基里它们与存档时刻无关；需要按日期初始化的量
 *   用“第一次步进时初始化”的写法，例如 events.nextBoardDay = -1）。注意：迁移调的是当前代码的 initX，实现包改了切片初值，
 *   迁移自动跟上；到第 5 版若再改这些切片的形状，要把这里改成写死第 4 版的形状。
 * - grok.tree（M2 的占位，从没用过）删掉；科技树在 tech 切片。
 * - world.reading 补 M3 的五个读数（世界产出、增速、机器人存量与产量、太空功率）：用存档里的世界层状态和当前的在轨算力、
 *   Grok 能力重算一次 observeWorld，只取这五个量，原有字段不动。机器人存量与产量是“本周更新后”的值，与下一次世界层步进后
 *   的读数可能差一点（最多 7 天），下一次世界层步进后精确。
 * - 由项目承载的科技节点（飞船复飞、在轨加注）：存档里承载项目早已完工的，按项目的完工日登记为已完成（与没存过档、
 *   当天由 stepTech 登记的结果相同）；不登记的话迁移后第一天才补上，完成日期会写成迁移那天。这两个节点没有效果、不解锁标志，
 *   所以科技的效果缓存不用重算。
 */
function migrate3to4(o: Json): Json {
  const seed = (o.seed as number) | 0;
  const rng = { ...(o.rng as Json) };
  for (const id of STREAM_IDS) if (typeof rng[id] !== 'number') rng[id] = deriveStreamSeed(seed, id);
  const world = o.world as Json;
  const params = world.params as WorldParams;
  const ws = world.state as WorldState;
  const orbitalFlops = ((o.orbital as Json).metrics as Json).flops as number;
  const grokG = (o.grok as Json).G as number;
  const obs = observeWorld(ws, params, { extraComputeRel: orbitalFlops / WORLD_C0_FLOPS, frontierG: grokG });
  const reading: WorldReading = {
    ...(world.reading as WorldReading),
    gwpUsdPerYear: Y0_USD * Math.exp(obs.lnY), gwpGrowthPerYear: obs.gwpGrowth,
    robotStock: obs.nRob, robotProductionPerYear: obs.robotProduction, spacePowerW: obs.spacePowerW,
  };
  const ctx: InitContext = { rng: rng as unknown as RngStreams, params, reading };
  const { tree: _tree, ...grok } = o.grok as Json;
  // 事件切片在第 4 版加了监管裁决的三个量（实现包 E）
  const events = { ...(o.events as Json), regShiftYears: 0, regBonus: 0, govSeenT: null };
  const tech = initTech(ctx);
  const plist = (o.projects as Json).list as Json[];
  for (const n of TECH_NODES) {
    if (n.carrier.kind !== 'project' || !n.prereqs.every((p) => tech.done.includes(p))) continue;
    const tpl = n.carrier.template;
    let day = Infinity;
    for (const p of plist) if (p.template === tpl && p.status === 'done' && typeof p.doneDay === 'number' && p.doneDay < day) day = p.doneDay;
    if (day === Infinity) continue;
    tech.done.push(n.id);
    tech.doneDay[n.id] = day;
  }
  return {
    ...o,
    rng,
    world: { ...world, reading },
    grok,
    events,
    markets: initMarkets(ctx),
    tech,
    oversight: initOversight(ctx),
    signals: initSignals(ctx),
  };
}

/** 迁移表：键是“从哪一版”。 */
export const MIGRATIONS: Readonly<Record<number, Migration>> = { 1: migrate1to2, 2: migrate2to3, 3: migrate3to4 };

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
