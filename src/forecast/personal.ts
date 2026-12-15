// personal.ts — 个人面板：按使用者自己的任务构成（六类工作各占多少）看替代时间的分布，以及该盯哪些读数。
// 只陈述时间分布和要看的读数，不给理财或职业上的建议。纯函数。
//
// 口径：
// - 能做份额 = Σ mix_j · c_j(G)（AI 能力上能做的），已替代份额 = Σ mix_j · â_j（实际在用的），都按网格点给加权分位带。
// - 25% / 50% / 75% 已替代的日期：每条世界线把六类工作的已替代曲线拼成 Σ mix_j · â_j(t)，求首次达到该档的时刻。
//   每类曲线由两组点分段线性插值：网格点，以及逐周精确的“份额首次达到 5%、10% … 95%”的时刻（Ensemble.crossings）。
//   所以单一类别的构成在 25/50/75% 上得到的就是逐周精确的日期，50% 正好等于该类的 C 里程碑；混合构成在两点之间是线性插值。

import { CATS, N_CATS, WORKERS_PER_ROBOT } from '../data/priors';
import { LAB_REVENUE_LIKELIHOOD_ANCHOR, LAB_REVENUE_START_USD, RD_SPEEDUP_2026 } from '../data/observations';
import { CAT_MILESTONES, CROSS_LEVELS, type Ensemble } from './ensemble';
import { startCogShare, type ObservationQuantity } from './calibrate';
import { milestoneQuantiles, BAND_QS, type MilestoneSummary, type QuantileBand, type SeriesBand } from './summary';
import { weightedQuantiles, weightedShare } from './stats';

/** 个人面板给出日期的已替代档位。必须在 CROSS_LEVELS 里（这样单一类别时是逐周精确的）。 */
export const PERSONAL_LEVELS = [0.25, 0.5, 0.75] as const;

export interface PersonalThreshold {
  level: number;
  /** 加权分位数（小数年）；落在“到终点还没发生”那部分时为 NaN（界面显示“之后”）。 */
  dates: QuantileBand;
  /** 到 tEnd 还没达到这一档的（加权）比例。 */
  notReached: number;
}

export interface PersonalCategory {
  key: string;
  label: string;
  /** 归一化后的构成比例。 */
  weight: number;
  /** 这一类 50% 已替代的日期（= C 里程碑）。 */
  half: MilestoneSummary;
}

export interface PersonalView {
  /** 归一化后的任务构成。 */
  mix: number[];
  /** 网格时刻。 */
  t: Float64Array;
  /** 任务加权的“AI 能做”份额带。 */
  capable: SeriesBand;
  /** 任务加权的“已替代”份额带。 */
  displaced: SeriesBand;
  thresholds: PersonalThreshold[];
  categories: PersonalCategory[];
  signposts: SignpostAdvice[];
}

/** 归一化任务构成；长度不是 6、有负数或非有限数、全为 0 时抛错。 */
export function normalizeMix(mix: readonly number[]): number[] {
  if (mix.length !== N_CATS) throw new Error(`任务构成要给 ${N_CATS} 个数（六类工作），收到 ${mix.length} 个`);
  let s = 0;
  for (const x of mix) {
    if (!Number.isFinite(x)) throw new Error('任务构成里有不是有限数的项');
    if (x < 0) throw new Error('任务构成不能有负数');
    s += x;
  }
  if (!(s > 0)) throw new Error('任务构成全为 0');
  return mix.map((x) => x / s);
}

function emptyBand(nG: number): SeriesBand {
  return { p10: new Float64Array(nG), p25: new Float64Array(nG), p50: new Float64Array(nG), p75: new Float64Array(nG), p90: new Float64Array(nG) };
}

/** 一条世界线第 j 类的已替代曲线的节点（时间升序、值单调不减）。 */
function catNodes(e: Ensemble, run: number, j: number, ts: number[], vs: number[]): void {
  const nG = e.grid.t.length, a = e.series[`aHat${j as 0 | 1 | 2 | 3 | 4 | 5}`];
  const nL = CROSS_LEVELS.length, cb = (run * N_CATS + j) * nL;
  const pts: [number, number][] = [];
  for (let g = 0; g < nG; g++) pts.push([e.grid.t[g], a[run * nG + g]]);
  for (let l = 0; l < nL; l++) { const t = e.crossings[cb + l]; if (t === t) pts.push([t, CROSS_LEVELS[l]]); }
  pts.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let m = -Infinity;
  ts.length = 0; vs.length = 0;
  for (const [t, v] of pts) { m = Math.max(m, v); ts.push(t); vs.push(m); }
}

/** 在节点上求 t 处的值：t 正好落在节点上取该时刻的第一个（最小的）值，节点之间线性插值，两端外取端点值。 */
function evalNodes(ts: number[], vs: number[], t: number, hint: { i: number }): number {
  let i = hint.i;
  while (i < ts.length && ts[i] < t) i++;
  hint.i = i;
  if (i >= ts.length) return vs[ts.length - 1];
  if (ts[i] === t || i === 0) return vs[i];
  const f = (t - ts[i - 1]) / (ts[i] - ts[i - 1]);
  return vs[i - 1] + (vs[i] - vs[i - 1]) * f;
}

/** 每条世界线首次达到各档的时刻（+∞ = 到终点未达到）。返回 [档位][run]。 */
function mixCrossingDates(e: Ensemble, mix: readonly number[], levels: readonly number[]): Float64Array[] {
  const out = levels.map(() => new Float64Array(e.n).fill(Infinity));
  const cats = mix.map((_, j) => j).filter((j) => mix[j] > 0);
  const nodesT: number[][] = cats.map(() => []), nodesV: number[][] = cats.map(() => []);
  for (let i = 0; i < e.n; i++) {
    for (let c = 0; c < cats.length; c++) catNodes(e, i, cats[c], nodesT[c], nodesV[c]);
    const cand = Array.from(new Set(nodesT.flat())).sort((x, y) => x - y);
    const hints = cats.map(() => ({ i: 0 }));
    let prevT = NaN, prevM = NaN, li = 0;
    for (const t of cand) {
      let M = 0;
      for (let c = 0; c < cats.length; c++) M += mix[cats[c]] * evalNodes(nodesT[c], nodesV[c], t, hints[c]);
      while (li < levels.length && M >= levels[li]) {
        const L = levels[li];
        out[li][i] = M === L || prevT !== prevT ? t : prevT + (t - prevT) * ((L - prevM) / (M - prevM));
        li++;
      }
      if (li >= levels.length) break;
      prevT = t; prevM = M;
    }
  }
  return out;
}

/** 个人面板。mix：六类工作的构成（会归一化；不能有负数）。 */
export function personalView(e: Ensemble, mix: readonly number[], weights?: ArrayLike<number> | null): PersonalView {
  const m = normalizeMix(mix);
  const w = weights ?? null;
  const nG = e.grid.t.length, n = e.n;
  const capable = emptyBand(nG), displaced = emptyBand(nG);
  const colC = new Float64Array(n), colD = new Float64Array(n);
  const cats = m.map((_, j) => j).filter((j) => m[j] > 0) as (0 | 1 | 2 | 3 | 4 | 5)[];
  for (let g = 0; g < nG; g++) {
    for (let i = 0; i < n; i++) {
      let c = 0, d = 0;
      for (const j of cats) { c += m[j] * e.series[`target${j}`][i * nG + g]; d += m[j] * e.series[`aHat${j}`][i * nG + g]; }
      colC[i] = c; colD[i] = d;
    }
    const qc = weightedQuantiles(colC, w, BAND_QS), qd = weightedQuantiles(colD, w, BAND_QS);
    capable.p10[g] = qc[0]; capable.p25[g] = qc[1]; capable.p50[g] = qc[2]; capable.p75[g] = qc[3]; capable.p90[g] = qc[4];
    displaced.p10[g] = qd[0]; displaced.p25[g] = qd[1]; displaced.p50[g] = qd[2]; displaced.p75[g] = qd[3]; displaced.p90[g] = qd[4];
  }

  const dates = mixCrossingDates(e, m, PERSONAL_LEVELS);
  const thresholds: PersonalThreshold[] = PERSONAL_LEVELS.map((level, li) => {
    const q = weightedQuantiles(dates[li], w, BAND_QS).map((x) => (x === Infinity ? NaN : x));
    return {
      level,
      dates: { p10: q[0], p25: q[1], p50: q[2], p75: q[3], p90: q[4] },
      notReached: weightedShare(n, w, (i) => dates[li][i] === Infinity),
    };
  });

  const categories: PersonalCategory[] = CATS.map((c, j) => {
    const v = e.milestones[CAT_MILESTONES[j]];
    const q = milestoneQuantiles(e, CAT_MILESTONES[j], w, BAND_QS);
    return {
      key: c.key, label: c.label, weight: m[j],
      half: { p10: q[0], p25: q[1], p50: q[2], p75: q[3], p90: q[4], reached: weightedShare(n, w, (i) => v[i] === v[i]) },
    };
  });

  return { mix: m, t: e.grid.t.slice(), capable, displaced, thresholds, categories, signposts: signpostsFor(m) };
}

/** 个人面板的日期列（每条世界线首次达到某档的时刻，+∞ = 未达到），给测试和需要逐条数据的界面用。 */
export function personalCrossingDates(e: Ensemble, mix: readonly number[], level: number): Float64Array {
  return mixCrossingDates(e, normalizeMix(mix), [level])[0];
}

// ============================================================================
// 该盯的读数（按规则）
// ============================================================================

export interface SignpostAdvice {
  id: string;
  /** 对应的可观测量；“部署时滞”没有单一的数值读数，为 null。 */
  quantity: ObservationQuantity | null;
  title: string;
  why: string;
  /** 与这个构成的相关程度（0–1，越大越该盯）。 */
  relevance: number;
}

/** 相关程度低于这个值的读数不列出（但至少列一条）。 */
export const SIGNPOST_MIN_RELEVANCE = 0.1;
/** 收入和研究提速相对时间跨度的权重：它们是认知侧的第二、第三读数（收入是间接代理，研究提速只看 AR 前后）。收入读数进似然时带每份额收入的漂移，信息很弱，这个系数只管路标排序。 */
const REVENUE_RELEVANCE_FACTOR = 0.8;
const SPEEDUP_RELEVANCE_FACTOR = 0.6;

const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** 规则：认知为主 → 时间跨度与翻倍时间、实验室收入；体力为主 → 机器人出货与存量；现场/持证 → 部署时滞。 */
export function signpostsFor(mix: readonly number[]): SignpostAdvice[] {
  const m = normalizeMix(mix);
  let cog = 0, phys = 0;
  for (let j = 0; j < N_CATS; j++) { if (CATS[j].phys) phys += m[j]; else cog += m[j]; }
  const slow = m[2] + m[3];                                         // 现场与关系型 + 持证问责型
  const lagRemote = CATS[0].lag;
  const items: SignpostAdvice[] = [
    {
      id: 'horizon', quantity: 'horizonDoublingDays', relevance: cog,
      title: '时间跨度和它的翻倍时间（METR 的评估报告和系统卡）',
      why: `你的任务里约 ${pct(cog)} 是认知类。认知类工作的门槛挂在研发自动化（AR）和认知全能（AGI）上。时间跨度的翻倍时间是能力涨得多快最直接、分辨力最高的公开读数（公开模型落后实验室内部一段，实验室扣着不发时会显得偏慢）：2027 年的翻倍时间偏短的世界线，AR 普遍更早。离 AR 门槛还有多远，最直接的读数是 Anthropic 研发自动化指数里 AL4+ 的份额。`,
    },
    {
      id: 'revenue', quantity: 'labRevenueUSDPerYear', relevance: cog * REVENUE_RELEVANCE_FACTOR,
      title: '头部实验室的年化收入',
      why: `认知工作实际被替代了多少没有直接统计，模型用 OpenAI 与 Anthropic 的年化收入作代理（起点约 ${(startCogShare() * 100).toFixed(1)}% 的已替代份额对应约 ${Math.round(LAB_REVENUE_START_USD / 1e8).toLocaleString('en-US')} 亿美元）。它看的是“已经在用”，比能力读数滞后，但更接近你的工作是否真被换掉。模型里认知类的部署按扩散曲线走：在用份额还低的时候主要靠已经用上的同行带动，起步慢、越往后越快。现实里的收入近两年涨得比在用份额的调查快得多（每份额的收入每年涨好几倍）；这可能说明部署比调查看到的快，也可能是收入里有很多还没替代劳动的支出。模型假设每份额收入会随时间涨，涨多快不确定，所以收入读数现在是很弱的读数，只有离预期很远时才会推动结论，也只用最新一条。读数要和锚点同一口径：OpenAI 自己对外报的口径（不计云伙伴代售）加 Anthropic run-rate，锚点约 ${Math.round(LAB_REVENUE_LIKELIHOOD_ANCHOR.value / 1e8).toLocaleString('en-US')} 亿美元（2026 年 10 月前后；比上面的数低，因为 OpenAI 一项用它自己对外报的口径，不用对标 Anthropic 折算的那个数）。`,
    },
    {
      id: 'speedup', quantity: 'researchSpeedup', relevance: cog * SPEEDUP_RELEVANCE_FACTOR,
      title: '实验室内部的研发提速倍数',
      why: `研发提速决定 AR 之后能力涨得多快，也就决定认知类工作从“AI 能做”到“过半已替代”之间隔多久。现在只有零星的第三方评估（起点约 ${RD_SPEEDUP_2026} 倍），口径不统一。`,
    },
    {
      id: 'robots', quantity: 'robotShipmentsPerYear', relevance: phys,
      title: '通用机器人的年出货量和存量',
      why: `你的任务里约 ${pct(phys)} 是体力类。体力工作能替代多少，除了能力门槛，还被机器人数量封顶：一台机器人大约顶 ${WORKERS_PER_ROBOT} 个工人，存量不够时能力再强也换不掉。出货量的增速是体力类时间表的主要读数。`,
    },
    {
      id: 'deployment', quantity: null, relevance: slow,
      title: '部署时滞：执照、监管和责任规则',
      why: `你的任务里约 ${pct(slow)} 是现场与关系型或持证问责型。模型里这两类的部署时滞分别是远程常规认知的 ${(CATS[2].lag / lagRemote).toFixed(1)} 倍和 ${(CATS[3].lag / lagRemote).toFixed(1)} 倍：能力到位以后还要等制度、责任和信任跟上。认知类的部署还按扩散曲线走：在用的占能做的比例越低，追得越慢，同行里用上的多了才明显加快。值得看的是执照与监管规则的变化，以及同类工作里 AI 真正上岗的案例，而不只是能力读数。`,
    },
  ];
  items.sort((a, b) => b.relevance - a.relevance);
  const kept = items.filter((x) => x.relevance >= SIGNPOST_MIN_RELEVANCE);
  return kept.length ? kept : items.slice(0, 1);
}
