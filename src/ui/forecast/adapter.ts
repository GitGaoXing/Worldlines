// adapter.ts — 把推演的 JSON 输出（与 prototype/forecast_v0.json 同构）转成 ReportData。
// 现在只给组件样例页（#/gallery）的示意数据用；推演报告页走实时推演（liveAdapter.ts）。

import type { CdfPoint, IntervalRow, ProbRow } from '../charts/types';
import {
  CATEGORY_KEYS, MAIN_KEYS, SENS_LABELS, SENS_ORDER, SPACE_KEYS, milestoneInfo, paramInfo, SIGNPOST_GROUP_LABELS, SIGNPOST_OBSERVABLES,
} from './labels';
import type { ReportData, SignpostData, Tri } from './types';

/** 推演 JSON 的结构（与 src/forecast/montecarlo.ts 的 ForecastJson 对应，这里只写报告用到的字段）。 */
export interface ForecastJsonLike {
  N: number;
  seed: number;
  milestones: Record<string, { p10: number; p25: number; p50: number; p75: number; p90: number; reached: number }>;
  byYear: Record<string, Record<string, number>>;
  signposts: Record<string, { share: number } & Record<string, number[] | number>>;
  power?: { capShareMedian: number; delayASI: number[] };
  conditional: Record<string, Record<string, number>>;
  sensitivity: Record<string, Record<string, number>>;
}

export interface AdapterOptions {
  /** 推演起点（小数年），累积分布从这里的 0 开始。 */
  t0: number;
  /** 推演终点（小数年）。 */
  tEnd: number;
  source: string;
}


function toRow(key: string, q: ForecastJsonLike['milestones'][string]): IntervalRow {
  const info = milestoneInfo(key);
  return {
    key, label: info.name, sublabel: info.desc, tier: info.tier, role: info.role,
    p10: q.p10, p25: q.p25, p50: q.p50, p75: q.p75, p90: q.p90, reached: q.reached,
  };
}

/** 把日期上界向外取整到 5 年。 */
function niceDomain(lo: number, hi: number, step = 5): [number, number] {
  return [Math.floor(lo / step) * step, Math.ceil(hi / step) * step];
}

/**
 * 用五个分位点和按年概率拼一条累积分布（近似）：起点为 0，分位点 (p_q, q)，
 * “到 Y 年年底”的概率记在 Y+1 年初；排序后取累计最大值保证单调。
 */
export function cdfFromSummary(
  t0: number,
  q: { p10: number; p25: number; p50: number; p75: number; p90: number },
  byYear?: Record<string, number>,
): CdfPoint[] {
  const pts: CdfPoint[] = [
    { t: t0, p: 0 },
    { t: q.p10, p: 0.1 }, { t: q.p25, p: 0.25 }, { t: q.p50, p: 0.5 }, { t: q.p75, p: 0.75 }, { t: q.p90, p: 0.9 },
  ];
  if (byYear) for (const [y, p] of Object.entries(byYear)) pts.push({ t: Number(y) + 1, p });
  pts.sort((a, b) => a.t - b.t || a.p - b.p);
  let m = 0;
  return pts.map((p) => {
    m = Math.max(m, p.p);
    return { t: p.t, p: m };
  });
}

export function fromForecastJson(json: ForecastJsonLike, opts: AdapterOptions): ReportData {
  const ms = json.milestones;
  const has = (k: string) => k in ms;

  const milestones = MAIN_KEYS.filter(has).map((k) => toRow(k, ms[k])).sort((a, b) => a.p50 - b.p50);
  const space = SPACE_KEYS.filter(has).map((k) => toRow(k, ms[k]));
  const categories = CATEGORY_KEYS.filter(has).map((k) => toRow(k, ms[k]));

  const cdfs: Record<string, CdfPoint[]> = {};
  for (const k of Object.keys(ms)) cdfs[k] = cdfFromSummary(opts.t0, ms[k], json.byYear[k]);

  const byYearKeys = Object.keys(json.byYear);
  const years = byYearKeys.length ? Object.keys(json.byYear[byYearKeys[0]]).map(Number).sort((a, b) => a - b) : [];
  const byYearRows: ProbRow[] = byYearKeys
    .map((k) => ({ key: k, label: milestoneInfo(k).short, values: years.map((y) => json.byYear[k][String(y)] ?? null) }))
    // 按 2032 年（或中间一列）的概率从高到低，读起来是一条时间线
    .sort((a, b) => {
      const mid = Math.floor(years.length / 2);
      return (b.values[mid] ?? 0) - (a.values[mid] ?? 0);
    });

  const sensitivity = SENS_ORDER.filter((k) => k in json.sensitivity).map((k) => ({
    key: k,
    label: SENS_LABELS[k] ?? milestoneInfo(k).short,
    items: Object.entries(json.sensitivity[k]).map(([pk, v]) => {
      const p = paramInfo(pk);
      return { key: pk, label: p.label, sublabel: p.symbol, value: v, tier: p.tier ?? undefined };
    }),
  }));

  const condCols = ['AR', 'AGI', 'COG50', 'ASI'];
  const conditional = {
    columns: condCols.map((k) => ({ key: k, label: milestoneInfo(k).short })),
    rows: Object.entries(json.conditional).map(([label, v]) => ({ label, values: condCols.map((k) => v[k] ?? null) })),
  };

  const groupKeys = Object.keys(json.signposts);
  const signposts: SignpostData = {
    groups: groupKeys.map((g) => ({ key: g, label: SIGNPOST_GROUP_LABELS[g] ?? g, share: json.signposts[g].share })),
    rows: SIGNPOST_OBSERVABLES.map((o) => ({
      key: o.key, label: o.label, kind: o.kind, hint: o.hint,
      values: groupKeys.map((g): Tri | null => {
        const v = json.signposts[g][o.key];
        return Array.isArray(v) && v.length === 3 ? { lo: v[0], mid: v[1], hi: v[2] } : null;
      }),
    })),
  };

  const mainHi = Math.max(...milestones.map((r) => r.p90));
  const spaceLo = Math.min(...space.map((r) => r.p10));
  const spaceHi = Math.max(...space.map((r) => r.p90));
  const endYear = Math.round(opts.tEnd);

  return {
    meta: { nWorlds: json.N, seed: json.seed, source: opts.source, horizonLabel: `${endYear} 年` },
    milestones,
    // 主图从推演起点开始，终点向外取整到 5 年
    milestoneDomain: [opts.t0, niceDomain(opts.t0, mainHi)[1]],
    space,
    spaceDomain: space.length ? niceDomain(spaceLo, spaceHi, 10) : [opts.t0, opts.tEnd],
    categories,
    cdfs,
    byYear: { years, rows: byYearRows },
    sensitivity,
    conditional,
    signposts,
    power: json.power && json.power.delayASI.length === 2
      ? { capShareMedian: json.power.capShareMedian, delayASI: [json.power.delayASI[0], json.power.delayASI[1]] }
      : null,
    displacement: null,
  };
}
