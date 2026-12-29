// liveAdapter.ts — 把实时推演的 Ensemble / EnsembleSummary / PersonalView 转成图表组件的输入。没有 DOM；名称按当前页面的语言取，其余只看输入。
//
// 口径：
// - summary 里“落在未发生那部分质量里”的分位数是 NaN；图表行里换成 +∞（画成越过右边界的箭头，文字写“之后”）。
// - 累积分布按每条世界线的日期精确计算（加权）：纵轴 = 到 t 已发生的权重 / 总权重（含到终点仍未发生的）。

import type { Ensemble, SeriesKey } from '../../forecast/ensemble';
import type { EnsembleSummary, QuantileBand, SeriesBand } from '../../forecast/summary';
import { milestoneQuantiles } from '../../forecast/summary';
import { weightedQuantiles, weightedShare } from '../../forecast/stats';
import { BY_YEAR_MILESTONES } from '../../forecast/montecarlo';
import type { MilestoneKey } from '../../sim/world';
import type { BandPoint, BandSeries, BarItem, CdfPoint, IntervalRow, ProbRow, SeriesRole } from '../charts/types';
import { SENS_ORDER, SIGNPOST_OBSERVABLES, milestoneInfo, paramInfo, sensLabel, signpostGroupLabel, signpostText } from './labels';
import { t as tr } from '../i18n/lang';
import type { SensitivitySet, SignpostData, Tri } from './types';

const inf = (x: number): number => (x === x ? x : Infinity);

/** 一个里程碑的图表行。 */
export function milestoneRow(key: string, q: QuantileBand & { reached: number }): IntervalRow {
  const info = milestoneInfo(key);
  return {
    key, label: info.name, sublabel: info.desc, tier: info.tier, role: info.role,
    p10: inf(q.p10), p25: inf(q.p25), p50: inf(q.p50), p75: inf(q.p75), p90: inf(q.p90), reached: q.reached,
  };
}

/** summary 里的若干里程碑 → 图表行（键不存在的略过）。sort 时按中位排序。 */
export function milestoneRows(s: EnsembleSummary, keys: readonly string[], sort = false): IntervalRow[] {
  const ms = s.milestones as Record<string, (QuantileBand & { reached: number }) | undefined>;
  const rows = keys.filter((k) => ms[k]).map((k) => milestoneRow(k, ms[k]!));
  return sort ? rows.sort((a, b) => a.p50 - b.p50 || a.p90 - b.p90) : rows;
}

/** 年份轴：从起点到最大的有限 p90，向外取整到 step 年，不超过终点；至少 minSpan 年。 */
export function yearDomain(rows: readonly IntervalRow[], t0: number, tEnd: number, step = 5, minSpan = 10): [number, number] {
  let hi = -Infinity;
  for (const r of rows) for (const v of [r.p90, r.p75, r.p50]) if (Number.isFinite(v)) { hi = Math.max(hi, v); break; }
  if (!Number.isFinite(hi)) hi = tEnd;
  const top = Math.min(tEnd, Math.max(t0 + minSpan, Math.ceil(hi / step) * step));
  return [t0, top];
}

/** 太空段的年份轴：最小的有限 p10 到最大的有限 p90，取整到 10 年。 */
export function spanDomain(rows: readonly IntervalRow[], t0: number, tEnd: number, step = 10): [number, number] {
  const lo = Math.min(...rows.map((r) => r.p10).filter(Number.isFinite));
  const his = rows.flatMap((r) => [r.p90, r.p75, r.p50]).filter(Number.isFinite);
  if (!Number.isFinite(lo) || his.length === 0) return [t0, tEnd];
  return [Math.max(t0, Math.floor(lo / step) * step), Math.min(tEnd, Math.ceil(Math.max(...his) / step) * step)];
}

/** 按年概率表：按中间一列从高到低，读起来是一条时间线。 */
export function byYearTable(s: EnsembleSummary): { years: number[]; rows: ProbRow[] } {
  const years = s.byYear.years;
  const rows = (BY_YEAR_MILESTONES as readonly string[])
    .filter((k) => (s.byYear.rows as Record<string, number[] | undefined>)[k])
    .map((k): ProbRow => ({ key: k, label: milestoneInfo(k).short, values: (s.byYear.rows as Record<string, number[]>)[k].map((v) => (Number.isFinite(v) ? v : null)) }));
  const mid = Math.floor(years.length / 2);
  return { years, rows: rows.sort((a, b) => (b.values[mid] ?? 0) - (a.values[mid] ?? 0)) };
}

/** 敏感度：每个目标里程碑一组条。 */
export function sensitivitySets(s: EnsembleSummary): SensitivitySet[] {
  return SENS_ORDER.filter((k) => s.sensitivity[k]).map((k) => ({
    key: k,
    label: sensLabel(k),
    items: s.sensitivity[k].filter(([, v]) => Number.isFinite(v)).map(([pk, v]): BarItem => {
      const p = paramInfo(pk);
      return { key: pk, label: p.label, sublabel: p.symbol, value: v, tier: p.tier ?? undefined };
    }),
  }));
}

/** 敏感度排名：各参数在全部目标上的最大 |ρ|，降序。 */
export function sensitivityRanking(s: EnsembleSummary): string[] {
  const best = new Map<string, number>();
  for (const arr of Object.values(s.sensitivity)) for (const [k, v] of arr) if (Number.isFinite(v)) best.set(k, Math.max(best.get(k) ?? 0, Math.abs(v)));
  return [...best].sort((a, b) => b[1] - a[1]).map(([k]) => k);
}

/** 路标表。 */
export function signpostData(s: EnsembleSummary): SignpostData {
  const groupKeys = Object.keys(s.signposts);
  return {
    groups: groupKeys.map((g) => ({ key: g, label: signpostGroupLabel(g), share: s.signposts[g].share })),
    rows: SIGNPOST_OBSERVABLES.map((o) => ({
      key: o.key, ...signpostText(o), kind: o.kind,
      values: groupKeys.map((g): Tri | null => {
        const v = (s.signposts[g] as unknown as Record<string, unknown>)[o.key];
        if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) return null;
        return { lo: v[0], mid: v[1], hi: v[2] };
      }),
    })),
  };
}

/** 分位带 → 图表点，只取 t ≤ tMax 的网格点。 */
export function bandPoints(t: Float64Array, b: SeriesBand, tMax = Infinity): BandPoint[] {
  const out: BandPoint[] = [];
  for (let g = 0; g < t.length; g++) {
    if (t[g] > tMax + 1e-9) break;
    out.push({ t: t[g], p10: b.p10[g], p25: b.p25[g], p50: b.p50[g], p75: b.p75[g], p90: b.p90[g] });
  }
  return out;
}

/** summary 里的一条轨迹带 → 图表系列。 */
export function seriesBand(s: EnsembleSummary | null, key: SeriesKey, label: string, role: SeriesRole, tMax?: number): BandSeries | null {
  if (!s?.bands) return null;
  return { key, label, role, points: bandPoints(s.bands.t, s.bands.series[key], tMax) };
}

/**
 * 加权的精确累积分布。dates：每条世界线的日期（NaN = 到终点未发生）。
 * 返回的点从 (t0, 0) 开始，到 (tEnd, 到终点已发生的比例) 结束；点数压到约 maxPoints 个（按概率或时间每走 1/maxPoints 留一个点）。
 */
export function exactCdf(dates: ArrayLike<number>, weights: ArrayLike<number> | null, t0: number, tEnd: number, maxPoints = 240): CdfPoint[] {
  const idx: number[] = [];
  let W = 0;
  for (let i = 0; i < dates.length; i++) {
    const w = weights ? weights[i] : 1;
    if (!(w > 0)) continue;
    W += w;
    if (dates[i] === dates[i]) idx.push(i);
  }
  if (!(W > 0)) return [];
  idx.sort((a, b) => dates[a] - dates[b] || a - b);
  const pts: CdfPoint[] = [{ t: t0, p: 0 }];
  const dp = 1 / maxPoints, dt = (tEnd - t0) / maxPoints;
  let C = 0, lastP = 0, lastT = t0;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    C += weights ? weights[i] : 1;
    const t = Math.max(t0, dates[i]);
    const next = k + 1 < idx.length ? dates[idx[k + 1]] : NaN;
    if (next === t) continue;                                     // 同一时刻的点合在一起
    const p = C / W;
    if (k === idx.length - 1 || p - lastP >= dp || t - lastT >= dt) { pts.push({ t, p }); lastP = p; lastT = t; }
  }
  const end = pts[pts.length - 1];
  if (end.t < tEnd) pts.push({ t: tEnd, p: end.p });
  return pts;
}

/** 分组看：硬分组后各组的中位年份（代替原型那张要额外重跑的条件推演表）。 */
export interface GroupRow { label: string; share: number; values: number[] }

export interface GroupTable { columns: { key: string; label: string }[]; rows: GroupRow[] }

const GROUP_COLUMNS: MilestoneKey[] = ['AR', 'AGI', 'COG50', 'ASI'];

export function groupTable(e: Ensemble, weights: ArrayLike<number> | null): GroupTable {
  const P = e.params as unknown as Record<string, Float64Array | undefined>;
  const n = e.n;
  const groups: { label: string; pick: (i: number) => boolean }[] = [];
  // v1.4：按研究自动化斜率 v 三分组（v1.3.1 按 H_AR）。v 高 → 份额涨得快 → 研发自动化早，所以从 v 最高的一组排起（研发自动化最早的在上）。
  const v = P.v;
  if (v) {
    const [q1, q2] = weightedQuantiles(v, weights, [1 / 3, 2 / 3]);
    const sym = paramInfo('v').symbol;
    groups.push(
      { label: tr(`${sym} 最高的三分之一`, `Highest third of ${sym}`), pick: (i) => v[i] > q2 },
      { label: tr(`${sym} 居中的三分之一`, `Middle third of ${sym}`), pick: (i) => v[i] > q1 && v[i] <= q2 },
      { label: tr(`${sym} 最低的三分之一`, `Lowest third of ${sym}`), pick: (i) => v[i] <= q1 },
    );
  }
  const stall = P.stall;
  if (stall) {
    groups.push({ label: tr('撞墙情景发生', 'Wall scenario happens'), pick: (i) => stall[i] > 1 }, { label: tr('撞墙情景没发生', 'No wall scenario'), pick: (i) => !(stall[i] > 1) });
  }
  const winter = P.winter, gov = P.gov;
  if (winter && gov) groups.push({ label: tr('寒冬和监管减速都没发生', 'No winter and no regulatory slowdown'), pick: (i) => winter[i] === 0 && gov[i] === 0 });
  const rows = groups.map((g): GroupRow => {
    const gw = new Float64Array(n);
    for (let i = 0; i < n; i++) gw[i] = g.pick(i) ? (weights ? weights[i] : 1) : 0;
    return {
      label: g.label,
      share: weightedShare(n, weights, g.pick),
      values: GROUP_COLUMNS.map((k) => milestoneQuantiles(e, k, gw, [0.5])[0]),
    };
  });
  return { columns: GROUP_COLUMNS.map((k) => ({ key: k, label: milestoneInfo(k).short })), rows };
}

/** 电力：中位世界线里算力增长被电力建设封顶的时间占比（原型的 capShare 快照）。 */
export function capShareMedian(e: Ensemble, weights: ArrayLike<number> | null): number {
  const v = (e.snapshots as unknown as Record<string, Float64Array | undefined>).capShare;
  return v ? weightedQuantiles(v, weights, [0.5])[0] : NaN;
}

/** 头条里程碑的中位与 80% 区间（“我的信念”前后对比、观测前后对比用）：键 → [p10, p50, p90]。 */
export function headlineQuantiles(e: Ensemble, keys: readonly string[], weights: ArrayLike<number> | null): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const k of keys) if ((e.milestones as Record<string, unknown>)[k]) out[k] = milestoneQuantiles(e, k as MilestoneKey, weights, [0.1, 0.5, 0.9]);
  return out;
}
