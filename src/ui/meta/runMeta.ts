// runMeta.ts — 局外界面的纯函数：开局的 loadout 组装、局的键、校准只认第一次作答（firstAnswers）、揭晓时写跨局存档（洞见只发一次）。
// 不碰 localStorage、不读墙钟（局 id 的墙钟与随机数由调用方给）。业务规则（洞见换算、解锁价格、loadout 校验、导出导入）
// 都是 src/sim/meta.ts 的纯函数，这里只把它们和跨局存档 MetaSave 接起来。

import {
  buildRunSummary, calibrationSummary, INSTRUMENT_IDS, PRESET_IDS, purchaseUnlock, revealParamTable, START_IDS, validateLoadout,
  type CalibrationRef, type CalibrationSummary, type CatalogId, type InstrumentId, type MetaSave, type PresetId, type RunLoadout, type RunSummary, type StartId,
} from '../../sim/meta';
import { MODEL_VERSION } from '../../data/priors';
import type { ForecastQuestion } from '../../sim/signals';
import type { GameState } from '../../sim/state';

// ---------------------------------------------------------------------------
// 开局
// ---------------------------------------------------------------------------

/** 开局页上玩家的选择（未校验）。 */
export interface LoadoutChoice {
  presets: PresetId[];
  instruments: InstrumentId[];
  start: StartId;
}

export const EMPTY_CHOICE: LoadoutChoice = { presets: [], instruments: [], start: 'std2027' };

/** 按目录顺序排好、去掉未知 id（与 sim/meta.initRun 的口径一样：未知的丢掉、重复的去重）。 */
export function normalizeChoice(c: Partial<LoadoutChoice>): LoadoutChoice {
  const pick = <T extends string>(xs: readonly unknown[] | undefined, ids: readonly T[]): T[] => ids.filter((id) => (xs ?? []).includes(id));
  const start = (START_IDS as readonly unknown[]).includes(c.start) ? (c.start as StartId) : 'std2027';
  return { presets: pick(c.presets, PRESET_IDS), instruments: pick(c.instruments, INSTRUMENT_IDS), start };
}

/** 勾选或取消一项预案 / 仪器（不管数量上限：上限由 assembleLoadout 校验、界面禁用多余的勾选）。 */
export function toggleChoice(c: LoadoutChoice, id: PresetId | InstrumentId): LoadoutChoice {
  if ((PRESET_IDS as readonly string[]).includes(id)) {
    const p = id as PresetId;
    return normalizeChoice({ ...c, presets: c.presets.includes(p) ? c.presets.filter((x) => x !== p) : [...c.presets, p] });
  }
  const i = id as InstrumentId;
  return normalizeChoice({ ...c, instruments: c.instruments.includes(i) ? c.instruments.filter((x) => x !== i) : [...c.instruments, i] });
}

/**
 * 开局页组装这一局的 loadout：先按目录整理，再经 sim/meta.validateLoadout 对照跨局存档的解锁状态校验。
 * 有错误时 loadout 为 null（开局按钮不发），errors 是中文原因。
 */
export function assembleLoadout(meta: Readonly<MetaSave>, choice: Partial<LoadoutChoice>): { loadout: RunLoadout | null; errors: string[] } {
  const c = normalizeChoice(choice);
  const errors = validateLoadout(meta.unlocks, c);
  return { loadout: errors.length === 0 ? { presets: c.presets, instruments: c.instruments, start: c.start } : null, errors };
}

/** 第几局：已揭晓的局数 + 1（放弃、没揭晓的局不算；“第二局起 ×64”就是第一次揭晓之后）。 */
export function nextRunIndex(meta: Readonly<MetaSave>): number {
  return meta.runs.length + 1;
}

/** 局 id：界面开局时用墙钟与随机数生成（只在界面层；模拟只把它当一个字符串存着）。 */
export function makeRunId(nowMs: number, rand32: number): string {
  return `r${Math.floor(nowMs).toString(36)}-${(rand32 >>> 0).toString(36)}`;
}

/**
 * 局的键（跨局存档的 firstAnswers、侧缓存 ems.panel.<键> 用）：run.id；没有 id 的局（M5 之前的存档、测试与工具开的局）
 * 用种子与局序号拼一个，同一份存档读几次都是同一个键。
 */
export function runKeyOf(s: Pick<GameState, 'seed' | 'run'>): string {
  return s.run.id ?? `seed${s.seed}-run${s.run.index}`;
}

// ---------------------------------------------------------------------------
// 校准只认第一次作答（设计 10.6、Q-5）
// ---------------------------------------------------------------------------

/**
 * 题目的稳定身份（跨局存档 firstAnswers 的键）。题号 q<n> 是计数器发的，读档回滚后换了玩法，开轮时点、出题顺序一变，
 * 同一个题号就成了另一道题；身份只由题目内容决定，回滚前后同一道题身份相同、不同的题身份不同：
 *   年终里程碑题：m|<key>|<deadlineT>（同一个里程碑每年出一道，靠结算时刻区分）；
 *   复制题：c|<key>|<thresholdDays>（key = cycle:<舰队>:<n>；门槛随已知倍率变，门槛不同就是另一道题）；
 *   参数题：p|<key>|<thresholdYears>（key = param:<累计轮数>）。
 * 选身份而不是 panelCache 那样存 {p, key, askedDay, deadlineT} 再校验：校验失败只能“当没记过”，而回滚后玩家改了 askedDay
 * 重答同一道题，那会让第二次作答变成第一次；身份键直接让同一道题只有一个格子。
 *
 * 【门槛后门与标记格】复制题、参数题的门槛随玩法变（已知倍率、公开后验），而回滚后每轮的随机抽样逐位重放，玩家在时间线 A 里
 * 已经看到这一轮的结果；回到开轮之前改个设置，B 里同一轮的题门槛不同、身份是新的，就能带着后见之明“第一次作答”。
 * 所以复制题、参数题记作答时另记一个按 key 的标记格（c|<key>、p|<key>，值 = 第一次作答的 p 或 null）：
 * 标记格已有而这个门槛的身份格没有（别的时间线里答过同一轮的另一个门槛），这道题只当练习——不写身份格、不进作答表（不计分），
 * 也不退回题目上现在的 p。年终题身份不随玩法变，没有标记格。
 */
export function questionIdentity(q: Readonly<Pick<ForecastQuestion, 'kind' | 'key' | 'deadlineT' | 'meta'>>): string {
  const kind = q.kind ?? 'milestone';
  const m = q.meta;
  if (kind === 'cycle' && m !== undefined && 'thresholdDays' in m) return `c|${q.key}|${m.thresholdDays}`;
  if (kind === 'param' && m !== undefined && 'thresholdYears' in m) return `p|${q.key}|${m.thresholdYears}`;
  return `m|${q.key}|${q.deadlineT}`;
}

/** 旧口径的键（跨局存档里按题号记的：q1、q2……；新键都含“|”，不会混）。 */
function isLegacyKey(k: string): boolean {
  return /^q\d+$/.test(k);
}

/** 复制题、参数题的标记格键（c|<key>、p|<key>）；年终题与其他返回 null。 */
function markerKeyOf(identity: string): string | null {
  const parts = identity.split('|');
  return parts.length === 3 && (parts[0] === 'c' || parts[0] === 'p') ? `${parts[0]}|${parts[1]}` : null;
}

/**
 * 记下玩家对一道题的第一次作答（identity = questionIdentity(q)；p = null 是“不作答”，也算第一次——读档后再填不改）。
 * 已经记过就原样返回同一个对象。复制题、参数题同时记按 key 的标记格；标记格已有而身份格没有（别的门槛的同一道题答过）时
 * 什么都不记（这道题是练习，见 questionIdentity 的注释）。
 */
export function withFirstAnswer(meta: MetaSave, runKey: string, identity: string, p: number | null): MetaSave {
  const cur = meta.firstAnswers[runKey];
  if (cur !== undefined && identity in cur) return meta;
  const marker = markerKeyOf(identity);
  if (marker !== null && cur !== undefined && marker in cur) return meta;
  const add: Record<string, number | null> = { [identity]: p };
  if (marker !== null) add[marker] = p;
  return { ...meta, firstAnswers: { ...meta.firstAnswers, [runKey]: { ...(cur ?? {}), ...add } } };
}

/**
 * 校准用的作答表（calibrationSummary、revealQuestionTable 的 firstAnswers 参数，输出仍按题号）：按题目身份查跨局存档里记下的
 * 第一次作答（null = 第一次选了不作答，按没作答算）；身份没记过时：
 *  - 同一 key 的标记格有（别的时间线里答过另一个门槛的同一轮）：练习题，不进作答表、不退回题目上的 p；
 *  - 有旧口径（按题号 q<n>）的条目就退回它（旧存档，M5 未发布前留下的，不静默丢；这个口径在回滚错位时仍会错，只是不比以前差）；
 *  - 都没有就退回题目上现在的 p（跨局存档之前的存档、别的设备上答的）。
 */
export function answersForCalibration(meta: Readonly<MetaSave>, runKey: string, questions: readonly ForecastQuestion[]): Record<string, number> {
  const fa = meta.firstAnswers[runKey] ?? {};
  const out: Record<string, number> = {};
  for (const q of questions) {
    const id = questionIdentity(q);
    const marker = markerKeyOf(id);
    if (!(id in fa) && marker !== null && marker in fa) continue;
    const key = id in fa ? id : (isLegacyKey(q.id) && q.id in fa ? q.id : null);
    if (key !== null) {
      const p = fa[key];
      if (p !== null && p !== undefined) out[q.id] = p;
    } else if (q.p !== null) {
      out[q.id] = q.p;
    }
  }
  return out;
}

/**
 * 导入跨局存档时 firstAnswers 取并集：本地已有的第一次作答不被导入的覆盖（含 null），导入里有、本地没有的才加进来。
 * 返回新的 firstAnswers（local 与 imported 都不改）。
 */
export function mergeFirstAnswers(
  local: Readonly<MetaSave['firstAnswers']>, imported: Readonly<MetaSave['firstAnswers']>,
): MetaSave['firstAnswers'] {
  const out: MetaSave['firstAnswers'] = {};
  for (const run of Object.keys(local)) out[run] = { ...local[run] };
  for (const run of Object.keys(imported)) {
    const dst = out[run] ?? (out[run] = {});
    for (const k of Object.keys(imported[run])) if (!(k in dst)) dst[k] = imported[run][k];
  }
  return out;
}

/** 导入确认后要写进去的跨局存档：用导入的整份替换，但 firstAnswers 取并集（insight、unlocks、runs 照旧整体替换）。 */
export function applyImport(local: Readonly<MetaSave>, imported: MetaSave): MetaSave {
  return { ...imported, firstAnswers: mergeFirstAnswers(local.firstAnswers, imported.firstAnswers) };
}

// ---------------------------------------------------------------------------
// 揭晓：写跨局存档（洞见每局只在第一次揭晓时发）
// ---------------------------------------------------------------------------

/** 到达的最高阶段（进入日 ≥ 0 的最大阶段号；至少是当前阶段）。 */
export function phaseReachedOf(s: Pick<GameState, 'phase'>): number {
  let p = s.phase.current;
  s.phase.enteredDay.forEach((d, i) => { if (d >= 0 && i > p) p = i; });
  return p;
}

/** 揭晓那天的一条 RunSummary（洞见由 sim/meta.buildRunSummary 算）。要有结局；没有返回 null。 */
export function summaryForReveal(s: GameState, runKey: string, calib: CalibrationSummary): RunSummary | null {
  const e = s.run.ending;
  if (e === null) return null;
  // 隐藏参数只经 sim/meta 的揭晓选择器读（它先查 revealAllowed），界面层不直接碰 world.params
  const revealedParams: Record<string, number> = {};
  for (const row of revealParamTable(s) ?? []) if (Number.isFinite(row.truth)) revealedParams[row.key] = row.truth;
  return buildRunSummary({
    runId: runKey, index: s.run.index, seed: s.seed, worldLine: s.options.worldLine, modelVersion: MODEL_VERSION, schema: s.schema,
    endedDay: s.day, ending: e.kind, phaseReached: phaseReachedOf(s), kCompute: e.kCompute,
    calibration: {
      nAsked: calib.nAsked, nAnswered: calib.nAnswered, brier: calib.brier, brierPrior: calib.brierPrior, brierPanel: calib.brierPanel,
      skill: calib.skill,
    },
    revealedParams,
  });
}

/**
 * 揭晓写进跨局存档：这一局第一次揭晓时追加 RunSummary、把洞见计入、免费解锁 ×64、共生记“走出循环”、清掉进行中的局；
 * 已经记过（同一局读档后再揭晓）就原样返回（洞见不重复发）。
 */
export function applyReveal(meta: MetaSave, summary: RunSummary): { meta: MetaSave; first: boolean } {
  if (meta.runs.some((r) => r.runId === summary.runId)) return { meta, first: false };
  const next: MetaSave = {
    ...meta,
    runs: [...meta.runs, summary],
    insight: { earned: meta.insight.earned + summary.insight.total, spent: meta.insight.spent },
    unlocks: meta.unlocks.speed64 ? meta.unlocks : { ...meta.unlocks, speed64: true },
    completedTrueEnding: meta.completedTrueEnding || summary.ending === 'symbiosis',
    activeRunId: meta.activeRunId === summary.runId ? null : meta.activeRunId,
  };
  return { meta: next, first: true };
}

/** 这一局有没有记进跨局存档（揭晓过）。 */
export function revealedSummary(meta: Readonly<MetaSave>, runKey: string): RunSummary | null {
  return meta.runs.find((r) => r.runId === runKey) ?? null;
}

/** 校准汇总（揭晓页、RunSummary 共用）：参照概率 refs 只给年终里程碑题，复制题与参数题用题目自带的 refP。 */
export function calibrationFor(meta: Readonly<MetaSave>, runKey: string, s: GameState, refs: Readonly<Record<string, CalibrationRef>>): CalibrationSummary {
  return calibrationSummary(s.signals.questions, answersForCalibration(meta, runKey, s.signals.questions), refs);
}

/** 用洞见点买一个解锁（sim/meta.purchaseUnlock）；买不起或已解锁返回 null。 */
export function buyUnlock(meta: MetaSave, id: CatalogId): MetaSave | null {
  const r = purchaseUnlock(meta.unlocks, meta.insight, id);
  return r === null ? null : { ...meta, unlocks: r.unlocked, insight: r.insight };
}

/** 洞见余额。 */
export function insightBalance(meta: Readonly<MetaSave>): number {
  return meta.insight.earned - meta.insight.spent;
}
