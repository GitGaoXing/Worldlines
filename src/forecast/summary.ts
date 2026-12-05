// summary.ts — 由 Ensemble 和逐条权重算出报告要显示的全部汇总。纯函数。
// 权重省略 = 等权；等权、tEnd = 2200 时与 runForecast 的里程碑、按年概率、路标、敏感度一致（同样舍入）。
//
// 口径：
// - 未发生的里程碑记作 +∞。分位数落在“未发生”那部分质量里（或要向 +∞ 插值）时返回 NaN，界面显示“之后”。
//   runForecast 沿用原型，把未发生记作 2201 并照常插值，所以那些格子两边不同：这里是 NaN，原型是 2200–2201 之间的数。
// - 敏感度：加权 Spearman（中点质量秩 + 加权 Pearson，见 stats.ts），未发生记作 +∞ 参与排序。等权时与原型逐位相同。
// - 轨迹带：每个网格点上的加权 p10/p25/p50/p75/p90；log10 存储的序列先在 log10 空间求分位数再换回自然单位
//   （分位数在单调变换下不变，只有插值那一点点按几何插值）。

import type { MilestoneKey } from '../sim/world';
import {
  CAT_MILESTONES, MILESTONE_KEYS, PARAM_COLUMNS, SERIES, type Ensemble, type ParamColumn, type SeriesKey,
} from './ensemble';
import {
  BY_YEAR_YEARS, DAYS_PER_YEAR, MS_QS, SENSITIVITY_SETS, SIGNPOST_AR_GROUPS, inSignpostGroup, type Tri,
} from './montecarlo';
import { effectiveSampleSize, weightedMean, weightedQuantiles, weightedShare, weightedSpearman } from './stats';

/** 轨迹带与参数可信区间用的分位点。 */
export const BAND_QS = [0.1, 0.25, 0.5, 0.75, 0.9] as const;

export interface QuantileBand { p10: number; p25: number; p50: number; p75: number; p90: number }
export interface MilestoneSummary extends QuantileBand {
  /** 到 tEnd 已发生的（加权）比例。 */
  reached: number;
}
export interface SeriesBand {
  p10: Float64Array; p25: Float64Array; p50: Float64Array; p75: Float64Array; p90: Float64Array;
}
/** 路标表的一行（未舍入）。Tri = [p25, p50, p75]。 */
export interface SignpostSummary {
  share: number;
  dblDays2027: Tri; h2027: Tri; h2028: Tri; softOOM2027: Tri; power2028: Tri; power2030: Tri; cog2028: Tri; cog2030: Tri;
}
export interface ParamSummary extends QuantileBand { mean: number }

export interface TakeoffSummary {
  /** AR → ASI 间隔（年），[p10, p50, p90]；只算两者都发生的世界线。 */
  arToAsi: Tri;
  arToAsiExplosive: Tri;
  arToAsiNonExplosive: Tri;
  /** AGI → COG50 间隔（年）。 */
  agiToCog50: Tri;
  /** r·α_L > 1 的（加权）比例。 */
  explosiveShare: number;
}

export interface EnsembleSummary {
  n: number;
  tEnd: number;
  /** 总权重（等权时 = n）。 */
  totalWeight: number;
  /** 有效样本量。 */
  ess: number;
  milestones: Record<MilestoneKey, MilestoneSummary>;
  /** 到某年年底已发生的（加权）比例：rows[k][i] 对应 years[i]。 */
  byYear: { years: number[]; rows: Record<MilestoneKey, number[]> };
  takeoff: TakeoffSummary;
  /** 轨迹带：t 为网格时刻；值是自然单位（见 SERIES）。opts.bands = false 时为 null。 */
  bands: { t: Float64Array; series: Record<SeriesKey, SeriesBand> } | null;
  /** 敏感度：目标里程碑 → [参数, ρ]，按 |ρ| 降序。opts.sensitivity = false 时为空对象。 */
  sensitivity: Record<string, [string, number][]>;
  /** 路标表（按 AR 年份分组）。 */
  signposts: Record<string, SignpostSummary>;
  /** 隐藏参数的加权分位数与均值（布尔参数的均值 = 开关打开的概率）。 */
  params: Record<ParamColumn, ParamSummary>;
}

export interface SummarizeOptions {
  /** 按年概率表的年份；默认同 runForecast。 */
  years?: readonly number[];
  /** 是否算轨迹带（最耗时的一项）；默认 true。 */
  bands?: boolean;
  /** 是否算敏感度；默认 true。 */
  sensitivity?: boolean;
}

/** NaN（未发生）→ +∞。 */
function datesInf(a: Float64Array): Float64Array {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] === a[i] ? a[i] : Infinity;
  return out;
}
/** +∞ → NaN（“之后”）。 */
const finiteOrNaN = (x: number): number => (x === Infinity ? NaN : x);

function band(q: number[]): QuantileBand {
  return { p10: q[0], p25: q[1], p50: q[2], p75: q[3], p90: q[4] };
}

export function summarize(e: Ensemble, weights?: ArrayLike<number> | null, opts: SummarizeOptions = {}): EnsembleSummary {
  const n = e.n;
  const w = weights ?? null;
  if (w && w.length !== n) throw new Error(`summarize：权重长度 ${w.length} 与世界线条数 ${n} 不符`);
  let totalWeight = 0;
  for (let i = 0; i < n; i++) { const wi = w ? w[i] : 1; if (wi > 0) totalWeight += wi; }
  const ess = w ? effectiveSampleSize(w) : n;
  const years = opts.years ? [...opts.years] : [...BY_YEAR_YEARS];

  // ---- 里程碑
  const inf = {} as Record<MilestoneKey, Float64Array>;
  for (const k of MILESTONE_KEYS) inf[k] = datesInf(e.milestones[k]);
  const milestones = {} as Record<MilestoneKey, MilestoneSummary>;
  const byYearRows = {} as Record<MilestoneKey, number[]>;
  for (const k of MILESTONE_KEYS) {
    const v = inf[k];
    const q = weightedQuantiles(v, w, MS_QS).map(finiteOrNaN);
    milestones[k] = { ...band(q), reached: weightedShare(n, w, (i) => v[i] !== Infinity) };
    byYearRows[k] = years.map((y) => weightedShare(n, w, (i) => v[i] < y + 1));
  }

  // ---- 起飞速度
  const ar = inf.AR, asi = inf.ASI, agi = inf.AGI, cog50 = inf.COG50;
  const explosive = e.params.explosive;
  const gapTri = (pick: (i: number) => boolean, a: Float64Array, b: Float64Array): Tri => {
    const gaps = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) if (a[i] !== Infinity && b[i] !== Infinity && pick(i)) gaps[i] = b[i] - a[i];
    const q = weightedQuantiles(gaps, w, [0.1, 0.5, 0.9]);
    return [q[0], q[1], q[2]];
  };
  const takeoff: TakeoffSummary = {
    arToAsi: gapTri(() => true, ar, asi),
    arToAsiExplosive: gapTri((i) => explosive[i] > 1, ar, asi),
    arToAsiNonExplosive: gapTri((i) => explosive[i] <= 1, ar, asi),
    agiToCog50: gapTri(() => true, agi, cog50),
    explosiveShare: weightedShare(n, w, (i) => explosive[i] > 1),
  };

  // ---- 轨迹带
  let bands: EnsembleSummary['bands'] = null;
  if (opts.bands !== false) {
    const nG = e.grid.weeks.length;
    const col = new Float64Array(n);
    const series = {} as Record<SeriesKey, SeriesBand>;
    for (const spec of SERIES) {
      const data = e.series[spec.key];
      const b: SeriesBand = { p10: new Float64Array(nG), p25: new Float64Array(nG), p50: new Float64Array(nG), p75: new Float64Array(nG), p90: new Float64Array(nG) };
      for (let g = 0; g < nG; g++) {
        for (let i = 0; i < n; i++) col[i] = data[i * nG + g];
        const q = weightedQuantiles(col, w, BAND_QS);
        const tr = spec.store === 'log10' ? q.map((x) => Math.pow(10, x)) : q;
        b.p10[g] = tr[0]; b.p25[g] = tr[1]; b.p50[g] = tr[2]; b.p75[g] = tr[3]; b.p90[g] = tr[4];
      }
      series[spec.key] = b;
    }
    bands = { t: e.grid.t.slice(), series };
  }

  // ---- 敏感度
  const sensitivity: Record<string, [string, number][]> = {};
  if (opts.sensitivity !== false) {
    for (const [target, names] of SENSITIVITY_SETS) {
      const y = inf[target];
      sensitivity[target] = names
        .map((k): [string, number] => [k, weightedSpearman(e.params[k], y, w)])
        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    }
  }

  // ---- 路标
  const P = e.params, S = e.snapshots;
  const signposts: Record<string, SignpostSummary> = {};
  const dbl = new Float64Array(n), h27 = new Float64Array(n), h28 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    dbl[i] = (DAYS_PER_YEAR * Math.log10(2)) / (P.kappa[i] * S.G2028[i]);
    h27[i] = P.H0[i] * Math.pow(10, P.kappa[i] * S.G2028[i]);
    h28[i] = P.H0[i] * Math.pow(10, P.kappa[i] * S.G2029[i]);
  }
  for (const g of SIGNPOST_AR_GROUPS) {
    const gw = new Float64Array(n);
    for (let i = 0; i < n; i++) gw[i] = inSignpostGroup(g, ar[i]) ? (w ? w[i] : 1) : 0;
    const tri = (v: ArrayLike<number>): Tri => {
      const q = weightedQuantiles(v, gw, [0.25, 0.5, 0.75]);
      return [q[0], q[1], q[2]];
    };
    let gsum = 0;
    for (let i = 0; i < n; i++) if (gw[i] > 0) gsum += gw[i];
    signposts[g.name] = {
      share: totalWeight > 0 ? gsum / totalWeight : NaN,
      dblDays2027: tri(dbl), h2027: tri(h27), h2028: tri(h28), softOOM2027: tri(S.S2028),
      power2028: tri(S.P2028), power2030: tri(S.P2030), cog2028: tri(S.A2028), cog2030: tri(S.A2030),
    };
  }

  // ---- 参数可信区间
  const params = {} as Record<ParamColumn, ParamSummary>;
  for (const k of PARAM_COLUMNS) {
    const q = weightedQuantiles(e.params[k], w, BAND_QS);
    params[k] = { ...band(q), mean: weightedMean(e.params[k], w) };
  }

  return { n, tEnd: e.tEnd, totalWeight, ess, milestones, byYear: { years, rows: byYearRows }, takeoff, bands, sensitivity, signposts, params };
}

/** 某个里程碑日期（NaN = 未发生）的加权分位数，未发生质量里的分位数为 NaN。 */
export function milestoneQuantiles(e: Ensemble, key: MilestoneKey, weights: ArrayLike<number> | null | undefined, qs: readonly number[]): number[] {
  return weightedQuantiles(datesInf(e.milestones[key]), weights, qs).map(finiteOrNaN);
}

/** 便捷：第 j 类工作 50% 已替代的日期列（= C_j 里程碑）。 */
export function catMilestone(e: Ensemble, j: number): Float64Array {
  return e.milestones[CAT_MILESTONES[j]];
}
