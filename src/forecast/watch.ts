// watch.ts — “哪里更新了”的比较（npm run sync:watch 的核心）。清单在 src/data/watchlist.ts。
// 纯函数：没有 DOM、Date.now()、fetch；联网、读写文件、报告排版在 tools/sync-watch.ts。
// 这里只产出线索，不碰 READINGS、不进似然。
//
// 规则：
// - 只有 status 为 closed 的点算实际数据。其他（estimate、partial、forecast、proxy、annual 等）排在最新 closed 点之后的另外标出，不当新数据。
// - 状态只记每条序列最新的 closed 点。新增 = 日期晚于它的 closed 点；修订 = 那个日期的值变了，或那个 closed 点没了。
//   更早的历史值被改不会发现。
// - 某条序列缺失或格式不对：列进 problems，状态里保留上次的记录，不影响别的序列。

export const WATCH_STATE_SCHEMA = 1;
/** 寒冬线索看的序列（四大云厂商季度资本开支）。 */
export const WINTER_SERIES_ID = 'master_51';
/** 判“值改过”的相对容差：只滤掉浮点噪声。 */
const REVISION_REL_TOL = 1e-9;
/** 季度数据相邻两点相隔的月数。 */
const QUARTER_MONTHS = 3;

export interface SeriesPoint { date: string; value: number; status: string }
export interface Series { id: string; unit: string; frequency: string; data: SeriesPoint[] }
export interface Problem { id: string; text: string }
export interface ParsedResponse { series: Map<string, Series>; problems: Problem[] }

export interface WatchStateEntry { date: string; value: number }
export interface WatchState { schemaVersion: number; series: Record<string, WatchStateEntry> }

/** 同比：'pp' 是百分点差（份额类），'pct' 是相对变化（0.1 = 10%）。 */
export interface Yoy { kind: 'pp' | 'pct'; change: number }

export interface SeriesDiff {
  id: string;
  unit: string;
  latest: SeriesPoint;
  /** 最新 closed 点之后的非 closed 点。 */
  pending: SeriesPoint[];
  previous: WatchStateEntry | null;
  /** 没有上次记录。此时 added 为空，不把历史当新增。 */
  first: boolean;
  added: SeriesPoint[];
  /** 上次记的点现在的样子：value 为 null 表示那个 closed 点没了。 */
  revised: { date: string; from: number; to: number | null } | null;
  yoy: Yoy | null;
}

export interface WinterQuarter { date: string; value: number; yoy: number | null }
export interface WinterClue {
  /** 最近两个相邻季度同比都为负。数据不够为 null。 */
  flag: boolean | null;
  /** 从旧到新，最多两个。 */
  quarters: WinterQuarter[];
}

export interface WatchResult {
  updated: SeriesDiff[];
  unchanged: SeriesDiff[];
  winter: WinterClue;
  problems: Problem[];
  nextState: WatchState;
}

/** 'YYYY-MM' → 从公元 0 年起的月序号；格式不对返回 null。 */
function monthIndex(date: unknown): number | null {
  const m = typeof date === 'string' ? /^(\d{4})-(0[1-9]|1[0-2])$/.exec(date) : null;
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** 校验一条序列；不合格时返回原因。 */
function checkSeries(raw: Record<string, unknown>, id: string): Series | string {
  const { unit, frequency, data } = raw;
  if (typeof unit !== 'string') return 'unit 不是字符串';
  if (typeof frequency !== 'string') return 'frequency 不是字符串';
  if (!Array.isArray(data)) return 'data 不是数组';
  const points: SeriesPoint[] = [];
  let last = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const p: unknown = data[i];
    if (!isObject(p)) return `第 ${i + 1} 个点不是对象`;
    const at = monthIndex(p.date);
    if (at === null) return `第 ${i + 1} 个点的日期格式不对：${String(p.date)}`;
    if (at <= last) return `日期没有从旧到新或有重复：${String(p.date)}`;
    if (typeof p.value !== 'number' || !Number.isFinite(p.value)) return `${String(p.date)} 的数值不是有限数：${String(p.value)}`;
    if (typeof p.status !== 'string' || p.status === '') return `${String(p.date)} 缺 status`;
    last = at;
    points.push({ date: p.date as string, value: p.value, status: p.status });
  }
  if (!points.some((p) => p.status === 'closed')) return '没有 closed 的点';
  return { id, unit, frequency, data: points };
}

/** 解析接口返回 { series: [...] }。整体结构不对时抛错；单条的问题记进 problems。 */
export function parseSeriesResponse(raw: unknown, ids: readonly string[]): ParsedResponse {
  if (!isObject(raw) || !Array.isArray(raw.series)) throw new Error('接口返回格式不对：没有 series 数组');
  const series = new Map<string, Series>();
  const problems: Problem[] = [];
  for (const id of ids) {
    const found = (raw.series as unknown[]).filter((x): x is Record<string, unknown> => isObject(x) && x.id === id);
    if (found.length !== 1) {
      problems.push({ id, text: found.length === 0 ? '接口返回里没有这条序列' : `接口返回里这个 id 出现了 ${found.length} 次` });
      continue;
    }
    const s = checkSeries(found[0], id);
    if (typeof s === 'string') problems.push({ id, text: s });
    else series.set(id, s);
  }
  return { series, problems };
}

const closedPoints = (s: Series): SeriesPoint[] => s.data.filter((p) => p.status === 'closed');

/** 去年同月的 closed 点。 */
function yearBefore(closed: readonly SeriesPoint[], date: string): SeriesPoint | null {
  const at = monthIndex(date)! - 12;
  return closed.find((p) => monthIndex(p.date) === at) ?? null;
}

/** 按月份对齐去年同月；没有就 null。基数不大于 0 时相对变化没有意义，也给 null。 */
export function yearOverYear(s: Series, date: string): Yoy | null {
  const closed = closedPoints(s);
  const now = closed.find((p) => p.date === date);
  const then = yearBefore(closed, date);
  if (!now || !then) return null;
  if (s.unit === '%') return { kind: 'pp', change: now.value - then.value };
  return then.value > 0 ? { kind: 'pct', change: now.value / then.value - 1 } : null;
}

const changed = (a: number, b: number): boolean => Math.abs(a - b) > REVISION_REL_TOL * Math.max(Math.abs(a), Math.abs(b));

export function diffSeries(s: Series, previous: WatchStateEntry | null): SeriesDiff {
  const closed = closedPoints(s);
  const latest = closed[closed.length - 1];
  let added: SeriesPoint[] = [];
  let revised: SeriesDiff['revised'] = null;
  if (previous) {
    const at = monthIndex(previous.date)!;
    added = closed.filter((p) => monthIndex(p.date)! > at);
    const same = closed.find((p) => p.date === previous.date);
    if (!same || changed(same.value, previous.value)) revised = { date: previous.date, from: previous.value, to: same ? same.value : null };
  }
  return {
    id: s.id, unit: s.unit, latest,
    pending: s.data.filter((p) => p.status !== 'closed' && monthIndex(p.date)! > monthIndex(latest.date)!),
    previous, first: !previous, added, revised, yoy: yearOverYear(s, latest.date),
  };
}

/**
 * 寒冬线索：最近两个相邻季度（相隔正好 3 个月）的资本开支同比是否都为负，和 SYNC.md 第 4 节草案的“连续两个季度同比下降”一致。
 * 只是线索：这条序列是四家的全部资本开支，不只 AI 相关，判定事件要查各家披露。
 */
export function winterClue(s: Series | undefined): WinterClue {
  if (!s) return { flag: null, quarters: [] };
  const closed = closedPoints(s);
  const quarters = closed.slice(-2).map((p): WinterQuarter => {
    const then = yearBefore(closed, p.date);
    return { date: p.date, value: p.value, yoy: then && then.value > 0 ? p.value / then.value - 1 : null };
  });
  if (quarters.length < 2 || monthIndex(quarters[1].date)! - monthIndex(quarters[0].date)! !== QUARTER_MONTHS) return { flag: null, quarters };
  const [a, b] = quarters;
  if (a.yoy === null || b.yoy === null) return { flag: null, quarters };
  return { flag: a.yoy < 0 && b.yoy < 0, quarters };
}

/** 整份比较。ids 是清单顺序；previous 为 null 表示第一次运行。 */
export function compareWatch(parsed: ParsedResponse, previous: WatchState | null, ids: readonly string[]): WatchResult {
  const updated: SeriesDiff[] = [];
  const unchanged: SeriesDiff[] = [];
  const next: Record<string, WatchStateEntry> = {};
  for (const id of ids) {
    const before = previous?.series[id] ?? null;
    const s = parsed.series.get(id);
    if (!s) {
      if (before) next[id] = before;
      continue;
    }
    const d = diffSeries(s, before);
    (d.first || d.added.length > 0 || d.revised ? updated : unchanged).push(d);
    next[id] = { date: d.latest.date, value: d.latest.value };
  }
  return {
    updated, unchanged, problems: parsed.problems,
    winter: winterClue(parsed.series.get(WINTER_SERIES_ID)),
    nextState: { schemaVersion: WATCH_STATE_SCHEMA, series: next },
  };
}

export function serializeWatchState(state: WatchState): string {
  return `${JSON.stringify(state, null, 2)}\n`;
}

export function parseWatchState(text: string): WatchState {
  const fail = (why: string): never => { throw new Error(`状态文件格式不对：${why}`); };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail('不是 JSON');
  }
  if (!isObject(raw)) return fail('不是对象');
  if (raw.schemaVersion !== WATCH_STATE_SCHEMA) fail(`schemaVersion 是 ${String(raw.schemaVersion)}，这版工具只认 ${WATCH_STATE_SCHEMA}`);
  if (!isObject(raw.series)) return fail('series 不是对象');
  for (const [id, e] of Object.entries(raw.series)) {
    if (!isObject(e) || monthIndex(e.date) === null || typeof e.value !== 'number' || !Number.isFinite(e.value)) fail(`${id} 的 date 或 value 不对`);
  }
  return raw as unknown as WatchState;
}
