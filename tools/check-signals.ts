// check-signals.ts — 信号面板的验收（PLAN「里程碑」M3：80% 区间覆盖率 70–90%；M4 包 S 加强；M4 包 P 改判据）。
// 对每条按先验抽的“真”世界线，用游戏的读数生成函数（sim/signals.ts，噪声抽 'signals' 流）造若干年的季度读数、用游戏的口径造
// 日志里的公开事件，再用独立种子的信号面板（forecast/signalPanel.ts）算后验。多个种子的世界线合并判定（默认 3 个种子 × 50 条、
// 4 年）。噪声是现实参数（data/observations.ts 的 SIGNAL_NOISE），不为了过关去调它或先验。
//
// 判据（都是“有把握说超出容许范围才判失败”：显著性检验 + Bonferroni，并报效应量；门槛常数都在下面「判据的门槛」里）。
// 包 P 之前的判据是“点估计落在带外就失败”，合格的采样器新种子跑一次全量约一半不过（包 J 的自助法），所以改成下面这样：
//   1. 逐项覆盖率（第 YEARS 年末，合并）：每项 k / n 对 PLAN 的验收带 [PASS_LO, PASS_HI] 做两个单侧的精确二项检验
//      （P(X ≤ k | n, PASS_LO)、P(X ≥ k | n, PASS_HI)），Bonferroni 分给 2 × 判定项数；报效应量 = 覆盖率 − 名义 80% 与 95% 区间。
//      连续参数样本少于 MIN_PARAM_SAMPLES、里程碑样本少于 MIN_MILESTONE_SAMPLES 时只报告不判定。已由公开事件定下的里程碑不计。
//   2. 逐年合计覆盖率：同一条世界线里各项相关，用按世界线聚类的标准误做正态近似的二项检验（同样对验收带，Bonferroni 分给
//      2 × 年数）；“末年 − 首年”按世界线配对，有把握（DECLINE_SE 个标准误）比容差 DECLINE_TOL 降得更多时判为下滑。
//   3. 真参数的秩：真参数的对数似然、参数空间的对数后验密度在后验粒子里的加权秩（合成检验里真值本身就是后验的一个抽样，后验
//      正确时在 0–1 上均匀；采样器没跟上读数时堆在 1 一侧）。均值：有把握说偏离 0.5 超过 RANK_MEAN_TOL 才失败；尾部：落在
//      两端 RANK_TAIL_Q 以内的比例，有把握说超过 RANK_TAIL_Q + RANK_TAIL_TOL 才失败；两种秩 × 三个检验，Bonferroni。KS 只列出。
//   4. 开关起作用的可靠性（撞墙、寒冬、监管减速；口径见 forecast/signalPanel.ts 的 PANEL_SWITCHES）：逐年、按后验概率分箱，
//      箱内真起作用的条数 k 与 Binomial(n, 箱内平均后验概率) 比，双侧 p 值；每年每个开关另做一次总数检验；全部年份的全部检验
//      一起 Bonferroni。已由公开事件定下的（日志里已经发生，或研发自动化已公开而没发生的寒冬、监管减速）不进箱，只列条数。
//   另外列出（不判定）：各项 PIT 的 KS、平均有效样本量、不同粒子数、接受率与自回归步长、每条世界线推进的世界层周数（与仓库修复前
//   的版本比）和 CPU 秒数（参考，随机器负载变）、开关旗标口径与起作用口径之差；长程检验（另一个种子、LONG_YEARS 年，第
//   LONG_FROM_YEAR 年起的覆盖、秩与 PIT，检验的 p 值照算，但先只报告、不进退出码）。
//
// 用法：npm run check:signals -- [选项]
//   --seeds 20270101,20270102,20270103   种子（默认三个）      --worlds 50   每个种子几条世界线     --years 4
//   --quick          迭代用：一个种子、QUICK_WORLDS 条，不跑长程（判据照用，样本少，检验的把握相应变小）
//   --no-events      只用季度读数，不用公开事件（对照）
//   --long-worlds N  长程检验的世界线条数（默认 LONG_WORLDS；0 = 不跑）   --long-years N   --long-seed S
//   --procs N        子进程数（默认 CPU 数 − 2）   --particles N   粒子数   --tuning '{"movesMax":8}'（对照试验用，验收用默认值）
//   --out 文件.jsonl  把逐条世界线的原始数据存下来     --in 文件.jsonl[,…]  只读存下的数据重新判定（不算）
// 世界线分给几个子进程并行算（每条的种子只由主种子和序号决定，所以并行与否结果相同）。

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SIGNAL_PANEL_CANDIDATES, SIGNAL_PANEL_INTERVAL } from '../src/data/balance';
import { PRIORS } from '../src/data/priors';
import {
  COVERAGE_KEYS, coverageCheck, PANEL_MILESTONES, PANEL_MILESTONE_NAMES, type CoverageWorld, type CoverageYear, type SignalPanelStats,
  type SignalPanelTuning,
} from '../src/forecast/signalPanel';

// ============================================================================
// 判据的门槛（检验工具自己的统计口径，不是游戏性常数，不进 balance.ts）
// ============================================================================

/** 验收的默认设置。 */
const DEFAULT_SEEDS = [20270101, 20270102, 20270103];
const DEFAULT_WORLDS = 50, DEFAULT_YEARS = 4, QUICK_WORLDS = 16;
/** 名义覆盖率：面板显示的区间（SIGNAL_PANEL_INTERVAL）包住真值的概率。效应量 = 覆盖率 − 它。 */
export const NOMINAL = SIGNAL_PANEL_INTERVAL[1] - SIGNAL_PANEL_INTERVAL[0];
/** PLAN 的验收带：覆盖率在 70–90% 之间。检验问的是“有没有把握说真覆盖率在带外”。 */
export const PASS_LO = 0.7, PASS_HI = 0.9;
/** 覆盖检验的族显著性水平：逐项一族、逐年合计一族，各自按 Bonferroni 分给族里的单侧检验。 */
export const COVERAGE_ALPHA = 0.05;
/** 连续参数可计的样本少于这个数时只报告、不判定（--quick 等小样本）。 */
export const MIN_PARAM_SAMPLES = 30;
/**
 * 里程碑项可计的样本（没公开的世界线）少于这个数时只报告、不判定：样本只剩“到那年还没公开”的世界线，是按结果挑出来的子集，
 * 包 J 量到它们是逐项判据里假阳性的主要来源（150 条时 56–94 个样本）。
 */
export const MIN_MILESTONE_SAMPLES = 100;
/** 效应量的置信区间（Wilson 区间，95%）。 */
const EFFECT_CI_Z = 1.96;
/**
 * 逐年下滑：按世界线配对，d = 末年覆盖比例 − 首年覆盖比例，均值 md、标准误 se。判为下滑 ⇔ md + DECLINE_SE·se < −DECLINE_TOL，
 * 即有把握（单侧约 97.5%）说末年比首年低出 DECLINE_TOL 以上。容差的来由：加权分位数给的 80% 区间，在有效独立样本为 N 时
 * 覆盖率约为 0.8·N/(N+1)；读数越多后验越窄、粒子越相关，实测最慢的几项第 4 年末只剩约 60 条有效样本，比第 1 年本来就会低
 * 约 1 个百分点（0.8·(1/200 − 1/60) ≈ −0.9%），这不算采样器随年份变坏。
 */
export const DECLINE_SE = 2, DECLINE_TOL = 0.01;
/** 秩检验的族显著性水平（两种秩 × 均值、上尾、下尾 = 6 个单侧检验，Bonferroni）。 */
export const RANK_ALPHA = 0.05;
/**
 * 秩均值的容差：有把握说 |均值 − 0.5| > RANK_MEAN_TOL 才失败。粒子数有限的 SMC 本身有偏（包 S 按轮数外推到无穷多轮，第 4 年末
 * 似然秩均值约 0.525），这部分不算采样器没跟上。
 */
export const RANK_MEAN_TOL = 0.025;
/** 秩的尾部：落在 [0, Q) 与 (1 − Q, 1] 的比例各应为 Q；有把握说超过 Q + TOL 才失败（采样器跟不上读数时堆在上尾）。 */
export const RANK_TAIL_Q = 0.1, RANK_TAIL_TOL = 0.04;
/** 开关可靠性检验的族显著性水平（逐年全部非空箱 + 每年每个开关一次总数检验，Bonferroni）。 */
export const RELIABILITY_ALPHA = 0.05;
/** 可靠性表的分箱边界（后验概率）。 */
const PROB_BINS = [0, 0.01, 0.05, 0.2, 0.5, 0.8, 0.95, 0.99, 1];
/**
 * 长程检验（先只报告，不进退出码）：另一个种子的 LONG_WORLDS 条世界线、LONG_YEARS 年；看第 LONG_FROM_YEAR 年起的合计覆盖、
 * 秩与 PIT。包 J 用 16 条 × 12 年量到第 10–12 年覆盖只剩约 70%，而 16 条时旧判据“样本少不判定”，等于空过。
 */
const LONG_SEED = 20270113, LONG_WORLDS = 32, LONG_YEARS = 12, LONG_FROM_YEAR = 10;
/** PIT 落在 < PIT_EXTREME 或 > 1 − PIT_EXTREME 算“极端”（校准时占 2 × PIT_EXTREME）。只报告。 */
const PIT_EXTREME = 0.02;
/**
 * 仓库修复前的版本（主干 1a188c8，即推演侧复核量的 c64a68d 版本，两者的面板代码相同）每条世界线 4 年推进的世界层周数：
 * 复核的 E1r、E2 实验（种子 20270101–20270103 各 50 条）分别是 1,328 万、1,404 万、1,525 万周，三个种子平均 1,419 万。
 * 只用来报告计算量的倍数，不进判据。
 */
const BASELINE_WEEKS: Readonly<Record<number, number>> = { 20270101: 13.28e6, 20270102: 14.04e6, 20270103: 15.25e6 };

// ============================================================================
// 统计工具
// ============================================================================

export function ksUniform(xs: readonly number[]): number {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b), n = s.length;
  let d = 0;
  for (let i = 0; i < n; i++) d = Math.max(d, Math.abs((i + 1) / n - s[i]), Math.abs(s[i] - i / n));
  return d;
}

function lnChoose(n: number, k: number): number {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log((n - k + i) / i);
  return s;
}

function binomPmf(n: number, j: number, p: number): number {
  return Math.exp(lnChoose(n, j) + j * Math.log(p) + (n - j) * Math.log(1 - p));
}

/** Binomial(n, p) 下 P(X ≤ k)。 */
export function binomCdf(n: number, k: number, p: number): number {
  if (k < 0) return 0;
  if (k >= n || p <= 0) return 1;
  if (p >= 1) return 0;
  let s = 0;
  for (let j = 0; j <= k; j++) s += binomPmf(n, j, p);
  return Math.min(1, s);
}

/** Binomial(n, p) 下 P(X ≥ k)。 */
export function binomSf(n: number, k: number, p: number): number {
  if (k <= 0) return 1;
  if (k > n || p <= 0) return 0;
  if (p >= 1) return 1;
  let s = 0;
  for (let j = k; j <= n; j++) s += binomPmf(n, j, p);
  return Math.min(1, s);
}

/** Binomial(n, p) 下 k 的双侧 p 值：2 × min(P(X ≤ k), P(X ≥ k))，不超过 1。 */
export function binomTwoSided(n: number, k: number, p: number): number {
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === n ? 1 : 0;
  return Math.min(1, 2 * Math.min(binomCdf(n, k, p), binomSf(n, k, p)));
}

/** 标准正态分布函数（Abramowitz–Stegun 26.2.17，绝对误差 < 7.5e-8；只用于 p 值）。下面的系数是这个近似本身的常数。 */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-0.5 * x * x);
  const q = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - q : q;
}

/** k / n 的 Wilson 区间（EFFECT_CI_Z）。 */
function wilson(n: number, k: number): [number, number] {
  if (n <= 0) return [NaN, NaN];
  const z = EFFECT_CI_Z, p = k / n, z2 = z * z;
  const c = (p + z2 / (2 * n)) / (1 + z2 / n), h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [c - h, c + h];
}

// ============================================================================
// 判据（纯函数：输入逐条世界线的原始数据，输出报告行与失败原因；测试直接调）
// ============================================================================

export type WorldRec = CoverageWorld & { seed: number; part?: 'main' | 'long' };

const pct = (x: number, d = 1): string => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : '—');
const pts = (x: number): string => (Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)} 点` : '—');
const pv = (p: number): string => (p >= 0.001 ? p.toFixed(3) : p.toExponential(1));

function label(k: string): string {
  return PRIORS.find((s) => s.key === k)?.label ?? `${PANEL_MILESTONE_NAMES[k as keyof typeof PANEL_MILESTONE_NAMES] ?? k}的年份`;
}

const isMilestone = (k: string): boolean => (PANEL_MILESTONES as readonly string[]).includes(k);

/** 逐项覆盖率的检验结果。 */
export interface ItemCoverage {
  key: string;
  n: number;
  hits: number;
  coverage: number;
  /** 覆盖率 − 名义值，与它的 95% 区间（Wilson 区间减名义值）。 */
  effect: number;
  effectLo: number;
  effectHi: number;
  /** 两个单侧精确二项检验：真覆盖率低于 PASS_LO、高于 PASS_HI 的证据（p 值）。 */
  pLow: number;
  pHigh: number;
  judged: boolean;
  /** PIT 落在区间下侧、上侧外面的条数，和 PIT 的 KS（只报告）。 */
  lowMiss: number;
  highMiss: number;
  pitKs: number;
}

/** 某一年某一项的覆盖检验（不判定，只算数；是否判定与门槛由调用方定）。 */
export function itemCoverage(results: readonly WorldRec[], year: number, key: string): ItemCoverage {
  const ks = results.map((r) => r.years[year - 1]?.keys.find((k) => k.key === key)).filter((k) => k !== undefined && !k.known);
  const n = ks.length, hits = ks.filter((k) => k!.hit).length;
  const [qLo, qHi] = SIGNAL_PANEL_INTERVAL;
  const [wl, wh] = wilson(n, hits);
  const minN = isMilestone(key) ? MIN_MILESTONE_SAMPLES : MIN_PARAM_SAMPLES;
  return {
    key, n, hits, coverage: n > 0 ? hits / n : NaN, effect: n > 0 ? hits / n - NOMINAL : NaN, effectLo: wl - NOMINAL, effectHi: wh - NOMINAL,
    pLow: binomCdf(n, hits, PASS_LO), pHigh: binomSf(n, hits, PASS_HI), judged: n >= minN,
    lowMiss: ks.filter((k) => k!.pit < qLo).length, highMiss: ks.filter((k) => k!.pit > qHi).length, pitKs: ksUniform(ks.map((k) => k!.pit)),
  };
}

/** 合计覆盖率（各项合并）与按世界线聚类的标准误：p̂ = Σk / Σn，var(p̂) ≈ Σ_w (k_w − p̂·n_w)² / (n̄²·W·(W − 1))。 */
export interface PooledCoverage {
  n: number;
  hits: number;
  worlds: number;
  coverage: number;
  se: number;
  /** 对验收带的两个单侧检验（正态近似）。 */
  pLow: number;
  pHigh: number;
}

export function pooledCoverage(results: readonly WorldRec[], year: number): PooledCoverage {
  const per: [number, number][] = [];
  for (const r of results) {
    const yr = r.years[year - 1];
    if (!yr) continue;
    let h = 0, c = 0;
    for (const k of yr.keys) if (!k.known) { c++; if (k.hit) h++; }
    if (c > 0) per.push([h, c]);
  }
  const W = per.length, hits = per.reduce((a, x) => a + x[0], 0), n = per.reduce((a, x) => a + x[1], 0);
  const p = n > 0 ? hits / n : NaN, nBar = n / Math.max(1, W);
  const ss = per.reduce((a, [h, c]) => a + (h - p * c) ** 2, 0);
  const se = W > 1 ? Math.sqrt(ss / (nBar * nBar * W * (W - 1))) : NaN;
  // 单侧 p 值：真覆盖率恰在带边上时，看到 p̂ 这么低（这么高）或更甚的概率
  const pLow = se > 0 ? normalCdf((p - PASS_LO) / se) : p < PASS_LO ? 0 : 1;
  const pHigh = se > 0 ? normalCdf((PASS_HI - p) / se) : p > PASS_HI ? 0 : 1;
  return { n, hits, worlds: W, coverage: p, se, pLow, pHigh };
}

/** 一条世界线某一年的覆盖比例（不含已知量）。 */
function worldCoverage(w: WorldRec, y: number): number {
  let h = 0, c = 0;
  for (const k of w.years[y - 1].keys) if (!k.known) { c++; if (k.hit) h++; }
  return c > 0 ? h / c : NaN;
}

/** 秩的检验：均值（正态近似，方差 1/12n）与两端的比例（精确二项），都对容差做单侧检验。 */
export interface RankTest {
  n: number;
  mean: number;
  ks: number;
  upper: number;
  lower: number;
  pMean: number;
  pUpper: number;
  pLower: number;
}

export function rankTest(xs: readonly number[]): RankTest {
  const v = xs.filter((x) => Number.isFinite(x)), n = v.length;
  const mean = v.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const se = Math.sqrt(1 / 12 / Math.max(1, n));
  const up = v.filter((x) => x > 1 - RANK_TAIL_Q).length, lo = v.filter((x) => x < RANK_TAIL_Q).length;
  return {
    n, mean, ks: ksUniform(v), upper: up / Math.max(1, n), lower: lo / Math.max(1, n),
    pMean: n > 0 ? 1 - normalCdf((Math.abs(mean - 0.5) - RANK_MEAN_TOL) / se) : 1,
    pUpper: binomSf(n, up, RANK_TAIL_Q + RANK_TAIL_TOL), pLower: binomSf(n, lo, RANK_TAIL_Q + RANK_TAIL_TOL),
  };
}

/** 开关的口径：后验概率、已知与否、真起作用与否。 */
const SWITCHES: { name: string; p: (y: CoverageYear) => number; known: (y: CoverageYear) => boolean; truth: (r: WorldRec) => boolean }[] = [
  { name: '撞墙', p: (y) => y.pStall, known: () => false, truth: (r) => r.truth.stall !== 1 },
  { name: '投资寒冬', p: (y) => y.pWinter, known: (y) => y.knownWinter, truth: (r) => r.truth.winterEff },
  { name: '监管减速', p: (y) => y.pGov, known: (y) => y.knownGov, truth: (r) => r.truth.govEff },
];

export interface JudgeOptions {
  /** 粒子数（只用于报告）。 */
  particles?: number;
  /** 只判定前几年（默认数据里共同的年数）。 */
  years?: number;
}

export interface Judgement {
  lines: string[];
  fails: string[];
}

/** 主检验的判定（第 1–4 条判据），返回报告行与失败原因。 */
export function judgeSignals(results: readonly WorldRec[], opts: JudgeOptions = {}): Judgement {
  const lines: string[] = [], fails: string[] = [];
  const out = (s = ''): void => { lines.push(s); };
  if (results.length === 0) return { lines: ['没有结果'], fails: ['没有结果'] };
  const nY = Math.min(opts.years ?? Infinity, ...results.map((r) => r.years.length));
  const n = results.length;

  // ---- 1：逐项覆盖率
  const items = COVERAGE_KEYS.map((k) => itemCoverage(results, nY, k));
  const judgedItems = items.filter((x) => x.judged).length;
  const aItem = COVERAGE_ALPHA / Math.max(1, 2 * judgedItems);
  out(`${Math.round(NOMINAL * 100)}% 区间包住真值的比例（第 ${nY} 年末，合并；已公开的里程碑不计）`);
  out(`  判据：对验收带 ${pct(PASS_LO, 0)}–${pct(PASS_HI, 0)} 的两个单侧精确二项检验，p < ${aItem.toExponential(1)}（= ${COVERAGE_ALPHA} / ${2 * judgedItems} 个单侧检验）判失败；效应量 = 覆盖率 − ${pct(NOMINAL, 0)}`);
  out('  项       覆盖率   样本  效应量（95% 区间）            p(低于带)  p(高于带)  低侧漏/高侧漏  PIT 的 KS');
  for (const it of items) {
    const bad = it.judged && Math.min(it.pLow, it.pHigh) < aItem;
    if (bad) fails.push(`${it.key} 的覆盖率 ${pct(it.coverage)}（${it.hits}/${it.n}）有把握在 ${pct(PASS_LO, 0)}–${pct(PASS_HI, 0)} 之外（p = ${pv(Math.min(it.pLow, it.pHigh))}）`);
    const why = it.judged ? '' : `（样本少于 ${isMilestone(it.key) ? MIN_MILESTONE_SAMPLES : MIN_PARAM_SAMPLES}，只报告）`;
    out(`  ${it.key.padEnd(7)} ${pct(it.coverage).padStart(6)}${bad ? '*' : ' '} ${String(it.n).padStart(5)}  ${pts(it.effect).padStart(8)}（${pts(it.effectLo)} … ${pts(it.effectHi)}）`
      + `  ${pv(it.pLow).padStart(8)}  ${pv(it.pHigh).padStart(8)}  ${String(it.lowMiss).padStart(5)} / ${String(it.highMiss).padEnd(5)}  ${it.pitKs.toFixed(3)}  ${label(it.key)}${why}`);
  }

  // ---- 2：逐年合计覆盖率与下滑
  const aYear = COVERAGE_ALPHA / Math.max(1, 2 * nY);
  out('');
  out(`逐年的合计覆盖率（已公开的里程碑不计；按世界线聚类的标准误，对验收带的单侧检验 p < ${aYear.toExponential(1)} 判失败）`);
  for (let y = 1; y <= nY; y++) {
    const pc = pooledCoverage(results, y);
    const bad = Math.min(pc.pLow, pc.pHigh) < aYear;
    if (bad) fails.push(`第 ${y} 年末的合计覆盖率 ${pct(pc.coverage)}（标准误 ${pct(pc.se)}）有把握在 ${pct(PASS_LO, 0)}–${pct(PASS_HI, 0)} 之外`);
    out(`  第 ${y} 年末 ${pct(pc.coverage)}${bad ? '*' : ''}（${pc.n} 个样本，标准误 ${pct(pc.se)}；效应量 ${pts(pc.coverage - NOMINAL)} ± ${pts(EFFECT_CI_Z * pc.se).replace('+', '')}；`
      + `p(低于带) ${pv(pc.pLow)}，p(高于带) ${pv(pc.pHigh)}）`);
  }
  if (nY >= 2) {
    const d = results.map((r) => worldCoverage(r, nY) - worldCoverage(r, 1)).filter((x) => Number.isFinite(x));
    const md = d.reduce((a, b) => a + b, 0) / d.length;
    const se = Math.sqrt(d.reduce((a, b) => a + (b - md) ** 2, 0) / Math.max(1, d.length - 1) / d.length);
    const decline = md + DECLINE_SE * se < -DECLINE_TOL;
    if (decline) fails.push(`覆盖率随年份下滑：末年比首年低 ${pct(-md)}（标准误 ${pct(se)}），超出容差 ${pct(DECLINE_TOL, 0)} 有 ${DECLINE_SE} 个标准误以上`);
    out(`  末年 − 首年（按世界线配对）${pts(md)}，标准误 ${pct(se)}：${decline ? '下滑*' : '没有判为下滑'}（判据：md + ${DECLINE_SE}·标准误 < −${pct(DECLINE_TOL, 0)} 判下滑）`);
  }

  // ---- 3：秩
  const aRank = RANK_ALPHA / 6;
  out('');
  out(`真参数的秩（第 ${nY} 年末判定：均值有把握偏离 0.5 超过 ${RANK_MEAN_TOL}，或落在两端 ${RANK_TAIL_Q} 以内的比例有把握超过 ${pct(RANK_TAIL_Q + RANK_TAIL_TOL, 0)}，`
    + `单侧 p < ${aRank.toExponential(1)} 判失败；KS 只列出，5% 临界值 ${(1.358 / Math.sqrt(n)).toFixed(3)}）`);
  for (let y = 1; y <= nY; y++) {
    const judged = y === nY;
    const parts: string[] = [];
    for (const [nm, f] of [['似然秩', (yr: CoverageYear) => yr.rankLL], ['后验密度秩', (yr: CoverageYear) => yr.rankLP]] as const) {
      const t = rankTest(results.map((r) => f(r.years[y - 1])));
      const bm = t.pMean < aRank, bu = t.pUpper < aRank, bl = t.pLower < aRank;
      if (judged && bm) fails.push(`第 ${y} 年末${nm}的均值 ${t.mean.toFixed(3)} 有把握偏离 0.5 超过 ${RANK_MEAN_TOL}（p = ${pv(t.pMean)}）`);
      if (judged && bu) fails.push(`第 ${y} 年末${nm}落在 > ${1 - RANK_TAIL_Q} 的比例 ${pct(t.upper)} 有把握超过 ${pct(RANK_TAIL_Q + RANK_TAIL_TOL, 0)}（p = ${pv(t.pUpper)}）`);
      if (judged && bl) fails.push(`第 ${y} 年末${nm}落在 < ${RANK_TAIL_Q} 的比例 ${pct(t.lower)} 有把握超过 ${pct(RANK_TAIL_Q + RANK_TAIL_TOL, 0)}（p = ${pv(t.pLower)}）`);
      const star = (b: boolean): string => (judged && b ? '*' : '');
      parts.push(`${nm}：均值 ${t.mean.toFixed(3)}${star(bm)}（p ${pv(t.pMean)}），>${1 - RANK_TAIL_Q} ${pct(t.upper, 0)}${star(bu)}，<${RANK_TAIL_Q} ${pct(t.lower, 0)}${star(bl)}，KS ${t.ks.toFixed(3)}`);
    }
    out(`  第 ${y} 年末  ${parts.join('｜')}${judged ? '' : '（只列出）'}`);
  }

  // ---- 4：开关起作用的可靠性（逐年分箱）
  interface Bin { year: number; sw: string; lo: number; hi: number; n: number; k: number; pMean: number; pv: number }
  interface Total { year: number; sw: string; n: number; k: number; pSum: number; pv: number; known: number; knownOn: number }
  const bins: Bin[] = [], totals: Total[] = [];
  for (let y = 1; y <= nY; y++) {
    for (const s of SWITCHES) {
      const inferred = results.filter((r) => !s.known(r.years[y - 1]));
      const kn = results.filter((r) => s.known(r.years[y - 1]));
      for (let b = 0; b + 1 < PROB_BINS.length; b++) {
        const lo = PROB_BINS[b], hi = PROB_BINS[b + 1];
        const inBin = inferred.filter((r) => { const p = s.p(r.years[y - 1]); return p >= lo && (p < hi || (hi === 1 && p <= 1)); });
        if (inBin.length === 0) continue;
        const k = inBin.filter(s.truth).length;
        const pMean = inBin.reduce((a, r) => a + s.p(r.years[y - 1]), 0) / inBin.length;
        bins.push({ year: y, sw: s.name, lo, hi, n: inBin.length, k, pMean, pv: binomTwoSided(inBin.length, k, pMean) });
      }
      const k = inferred.filter(s.truth).length, pSum = inferred.reduce((a, r) => a + s.p(r.years[y - 1]), 0);
      const v = inferred.reduce((a, r) => { const p = s.p(r.years[y - 1]); return a + p * (1 - p); }, 0);
      const zt = v > 0 ? (k - pSum) / Math.sqrt(v) : (k === Math.round(pSum) ? 0 : Infinity);
      totals.push({
        year: y, sw: s.name, n: inferred.length, k, pSum, pv: Math.min(1, 2 * (1 - normalCdf(Math.abs(zt)))),
        known: kn.length, knownOn: kn.filter((r) => s.p(r.years[y - 1]) >= 1).length,
      });
    }
  }
  const tests = bins.length + totals.length;
  const aRel = RELIABILITY_ALPHA / Math.max(1, tests);
  out('');
  out(`开关起作用的可靠性（逐年；箱内真起作用的条数与 Binomial(n, 平均后验概率) 比，双侧 p 值门槛 ${aRel.toExponential(1)} = ${RELIABILITY_ALPHA} / ${tests} 个检验；`
    + '日志已定下的不进箱）');
  for (let y = 1; y <= nY; y++) {
    out(`  第 ${y} 年末`);
    for (const s of SWITCHES) {
      const t = totals.find((x) => x.year === y && x.sw === s.name)!;
      const bad = t.pv < aRel;
      if (bad) fails.push(`第 ${y} 年末${s.name}：推断的 ${t.n} 条里真起作用 ${t.k} 条，后验概率之和 ${t.pSum.toFixed(1)}（p = ${pv(t.pv)}）`);
      out(`    ${s.name}：推断 ${t.n} 条，真起作用 ${t.k}，后验概率之和 ${t.pSum.toFixed(1)}，总数检验 p = ${pv(t.pv)}${bad ? '*' : ''}`
        + (t.known > 0 ? `；日志已定 ${t.known} 条（发生 ${t.knownOn}、排除 ${t.known - t.knownOn}）` : ''));
      for (const b of bins.filter((x) => x.year === y && x.sw === s.name)) {
        const bb = b.pv < aRel;
        if (bb) fails.push(`第 ${y} 年末${s.name}：后验概率 ${b.lo}–${b.hi} 的 ${b.n} 条里真起作用 ${b.k} 条，平均后验概率 ${b.pMean.toFixed(3)}（p = ${pv(b.pv)}）`);
        out(`      [${String(b.lo).padEnd(4)}, ${String(b.hi).padEnd(4)}) ${String(b.n).padStart(4)} 条  真起作用 ${String(b.k).padStart(3)}（${pct(b.k / b.n, 0).padStart(4)}）`
          + `  平均后验 ${pct(b.pMean, 1).padStart(6)}  p = ${pv(b.pv)}${bb ? '*' : ''}`);
      }
    }
  }
  // 对照：旗标口径（包 P 之前面板显示的）与起作用口径之差
  if (results.every((r) => r.years.every((y) => Number.isFinite(y.pWinterFlag)))) {
    out('  对照：|旗标的后验 − 起作用的概率|（包 P 之前面板显示的是旗标）');
    for (let y = 1; y <= nY; y++) {
      const dW = results.map((r) => Math.abs(r.years[y - 1].pWinterFlag - r.years[y - 1].pWinter));
      const dG = results.map((r) => Math.abs(r.years[y - 1].pGovFlag - r.years[y - 1].pGov));
      const mean = (a: number[]): number => a.reduce((s, x) => s + x, 0) / a.length;
      out(`    第 ${y} 年末：寒冬 均值 ${pct(mean(dW))}、最大 ${pct(Math.max(...dW))}；监管减速 均值 ${pct(mean(dG))}、最大 ${pct(Math.max(...dG))}`);
    }
  }
  return { lines, fails };
}

/** 长程检验的报告（只报告，不判定）：逐年合计覆盖、PIT 极端比例、秩，和第 fromYear 年起合并的检验（p 值照算）。 */
export function reportLong(results: readonly WorldRec[], fromYear: number = LONG_FROM_YEAR): string[] {
  const lines: string[] = [];
  if (results.length === 0) return lines;
  const nY = Math.max(...results.map((r) => r.years.length));
  lines.push(`长程检验（只报告，不进退出码）：${results.length} 条世界线（种子 ${[...new Set(results.map((r) => r.seed))].join('、')}），${nY} 年`);
  for (let y = 1; y <= nY; y++) {
    const rs = results.filter((r) => r.years.length >= y);
    const pc = pooledCoverage(rs, y);
    let ext = 0, ce = 0;
    for (const r of rs) for (const k of r.years[y - 1].keys) if (!k.known && Number.isFinite(k.pit)) { ce++; if (k.pit < PIT_EXTREME || k.pit > 1 - PIT_EXTREME) ext++; }
    const rl = rankTest(rs.map((r) => r.years[y - 1].rankLL));
    const ess = rs.reduce((a, r) => a + r.years[y - 1].ess, 0) / rs.length;
    lines.push(`  第 ${String(y).padStart(2)} 年末：覆盖 ${pct(pc.coverage)} ± ${pct(pc.se)}（${pc.n}）  PIT 极端 ${pct(ext / Math.max(1, ce))}（校准时 ${pct(2 * PIT_EXTREME, 0)}）`
      + `  似然秩均值 ${rl.mean.toFixed(3)}、>${1 - RANK_TAIL_Q} ${pct(rl.upper, 0)}、<${RANK_TAIL_Q} ${pct(rl.lower, 0)}  ESS ${ess.toFixed(0)}`);
  }
  // 第 fromYear 年起：每条世界线各年的覆盖比例平均（聚类到世界线），秩合并
  const ys = Array.from({ length: Math.max(0, nY - fromYear + 1) }, (_, i) => fromYear + i);
  if (ys.length > 0) {
    let h = 0, c = 0;
    const perWorld: [number, number][] = [];
    for (const r of results) {
      let hw = 0, cw = 0;
      for (const y of ys) { const yr = r.years[y - 1]; if (!yr) continue; for (const k of yr.keys) if (!k.known) { cw++; if (k.hit) hw++; } }
      if (cw > 0) { perWorld.push([hw, cw]); h += hw; c += cw; }
    }
    const p = h / Math.max(1, c), W = perWorld.length, nBar = c / Math.max(1, W);
    const se = W > 1 ? Math.sqrt(perWorld.reduce((a, [hw, cw]) => a + (hw - p * cw) ** 2, 0) / (nBar * nBar * W * (W - 1))) : NaN;
    const rl = rankTest(results.flatMap((r) => ys.map((y) => r.years[y - 1]?.rankLL).filter((x): x is number => x !== undefined)));
    lines.push(`  第 ${fromYear}–${nY} 年合并：覆盖 ${pct(p)}（效应量 ${pts(p - NOMINAL)} ± ${pts(EFFECT_CI_Z * se).replace('+', '')}，按世界线聚类），`
      + `p(低于带 ${pct(PASS_LO, 0)}) ${pv(se > 0 ? normalCdf((p - PASS_LO) / se) : NaN)}；似然秩均值 ${rl.mean.toFixed(3)}，>${1 - RANK_TAIL_Q} ${pct(rl.upper, 0)}，<${RANK_TAIL_Q} ${pct(rl.lower, 0)}`
      + `（同一条世界线各年相关，秩的 p 值不可直接用）`);
    const per = COVERAGE_KEYS.map((k) => {
      let hk = 0, ck = 0;
      for (const r of results) for (const y of ys) { const x = r.years[y - 1]?.keys.find((q) => q.key === k); if (x && !x.known) { ck++; if (x.hit) hk++; } }
      return `${k} ${pct(hk / Math.max(1, ck), 0)}`;
    });
    lines.push(`  第 ${fromYear}–${nY} 年逐项：${per.join('，')}`);
  }
  return lines;
}

// ============================================================================
// 命令行
// ============================================================================

/** JSON 里写 ±Infinity（里程碑“推算终点之前没发生”）。 */
const replacer = (_k: string, v: unknown): unknown => (v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity' : v);
const reviver = (_k: string, v: unknown): unknown => (v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity : v);

interface Cli {
  argv: string[];
  worker: string | undefined;
  procs: number | undefined;
  particles: number;
  tuningArg: string | undefined;
  tuning: Partial<SignalPanelTuning>;
  seeds: number[];
  worlds: number;
  years: number;
  out: string | undefined;
  inFiles: string | undefined;
  quick: boolean;
  noEvents: boolean;
  longWorlds: number;
  longYears: number;
  longSeed: number;
}

function parseCli(args: string[]): Cli {
  const argv = args.slice();
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    argv.splice(i, 2);
    return v;
  };
  const bool = (name: string): boolean => {
    const i = argv.indexOf(name);
    if (i < 0) return false;
    argv.splice(i, 1);
    return true;
  };
  const worker = flag('--worker'), procsArg = flag('--procs'), particlesArg = flag('--particles'), tuningArg = flag('--tuning');
  const seedsArg = flag('--seeds'), worldsArg = flag('--worlds'), yearsArg = flag('--years'), out = flag('--out'), inFiles = flag('--in');
  const longWorldsArg = flag('--long-worlds'), longYearsArg = flag('--long-years'), longSeedArg = flag('--long-seed');
  const quick = bool('--quick'), noEvents = bool('--no-events');
  return {
    argv, worker, procs: procsArg ? Number(procsArg) : undefined, particles: particlesArg ? Number(particlesArg) : SIGNAL_PANEL_CANDIDATES,
    tuningArg, tuning: tuningArg ? (JSON.parse(tuningArg) as Partial<SignalPanelTuning>) : {},
    seeds: seedsArg ? seedsArg.split(',').map(Number) : quick ? [DEFAULT_SEEDS[0]] : DEFAULT_SEEDS,
    worlds: worldsArg ? Number(worldsArg) : quick ? QUICK_WORLDS : DEFAULT_WORLDS, years: yearsArg ? Number(yearsArg) : DEFAULT_YEARS,
    out, inFiles, quick, noEvents,
    longWorlds: longWorldsArg ? Number(longWorldsArg) : quick ? 0 : LONG_WORLDS, longYears: longYearsArg ? Number(longYearsArg) : LONG_YEARS,
    longSeed: longSeedArg ? Number(longSeedArg) : LONG_SEED,
  };
}

/** 一段任务：种子、[from, to)、这个种子共几条世界线、几年、属于主检验还是长程。 */
type Slice = [seed: number, from: number, to: number, worlds: number, years: number, part: 'main' | 'long'];

async function compute(cli: Cli): Promise<WorldRec[]> {
  const mainJobs = cli.seeds.length * cli.worlds, longJobs = cli.longWorlds;
  // 长程的世界线一条顶主检验 longYears / years 条，排在前面先开工
  const procs = Math.max(1, Math.min(mainJobs + longJobs, cli.procs ?? Math.max(1, availableParallelism() - 2)));
  console.log(`信号面板验收：种子 ${cli.seeds.join('、')} 各 ${cli.worlds} 条世界线 × ${cli.years} 年季度读数${cli.noEvents ? '（不用公开事件）' : ' + 公开事件'}，粒子 ${cli.particles}，${procs} 个进程`);
  if (longJobs > 0) console.log(`长程检验：种子 ${cli.longSeed} 的 ${longJobs} 条世界线 × ${cli.longYears} 年（只报告）`);
  if (cli.tuningArg) console.log(`算法参数覆盖：${cli.tuningArg}`);
  const self = fileURLToPath(import.meta.url);
  const results: WorldRec[] = [];
  const slices: Slice[] = [];
  for (let from = 0; from < longJobs; from++) slices.push([cli.longSeed, from, from + 1, longJobs, cli.longYears, 'long']);
  const per = Math.max(1, Math.ceil(mainJobs / procs / 2));
  for (const seed of cli.seeds) for (let from = 0; from < cli.worlds; from += per) slices.push([seed, from, Math.min(cli.worlds, from + per), cli.worlds, cli.years, 'main']);
  const total = mainJobs + longJobs;
  let next = 0;
  const runOne = ([seed, from, to, worlds, years, part]: Slice): Promise<void> => new Promise((resolve, reject) => {
    const args = [...process.execArgv, self, '--worker', `${seed}:${from}:${to}:${worlds}:${years}:${part}`, '--particles', String(cli.particles)];
    if (cli.tuningArg) args.push('--tuning', cli.tuningArg);
    if (cli.noEvents) args.push('--no-events');
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        results.push(JSON.parse(line, reviver) as WorldRec);
        process.stdout.write(`\r已完成 ${results.length}/${total} 条`);
      }
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`子进程 ${seed}:${from}:${to} 退出码 ${code}`))));
  });
  const lane = async (): Promise<void> => {
    while (next < slices.length) await runOne(slices[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(procs, slices.length) }, lane));
  process.stdout.write('\n');
  results.sort((a, b) => (a.part === b.part ? 0 : a.part === 'long' ? 1 : -1) || a.seed - b.seed || a.index - b.index);
  return results;
}

function readSaved(files: string): WorldRec[] {
  const out: WorldRec[] = [];
  for (const f of files.split(',')) for (const line of readFileSync(f, 'utf8').split('\n')) if (line.trim()) out.push(JSON.parse(line, reviver) as WorldRec);
  out.sort((a, b) => a.seed - b.seed || a.index - b.index);
  return out;
}

/** 计算量与接受率（只报告）。 */
function reportCost(results: readonly WorldRec[], nY: number, particles: number): string[] {
  const n = results.length;
  const last = (r: WorldRec): SignalPanelStats => r.years[nY - 1].stats;
  const meanOf = (f: (r: WorldRec) => number): number => results.reduce((s, r) => s + f(r), 0) / n;
  const sumStats = (k: keyof SignalPanelStats): number => results.reduce((s, r) => s + (last(r)[k] ?? 0), 0);
  const weeks = meanOf((r) => last(r).simulatedWeeks);
  const seedsIn = [...new Set(results.map((r) => r.seed))];
  const base = seedsIn.every((s) => BASELINE_WEEKS[s] !== undefined) ? meanOf((r) => BASELINE_WEEKS[r.seed]) : NaN;
  const lines = [
    `计算量：每条世界线 ${nY} 年推进世界层 ${(weeks / 1e6).toFixed(2)} 百万周`
      + (Number.isFinite(base) && nY === DEFAULT_YEARS ? `（修复前同种子 ${(base / 1e6).toFixed(2)} 百万周，倍数 ${(weeks / base).toFixed(2)}）` : '')
      + `；单条 CPU ${meanOf((r) => r.secs).toFixed(1)} 秒（参考）`,
    // M5 P5：记录周不再多推一步，改成单独算一次推导量（约半步），这里另记，折成周数便于与 R-46 的口径对照
    `  记录周单独推导 ${(meanOf((r) => last(r).recordDerives ?? 0) / 1e6).toFixed(3)} 百万次/条（每次约半步；折合后 ${((weeks + 0.5 * meanOf((r) => last(r).recordDerives ?? 0)) / 1e6).toFixed(2)} 百万周`
      + (Number.isFinite(base) && nY === DEFAULT_YEARS ? `，倍数 ${((weeks + 0.5 * meanOf((r) => last(r).recordDerives ?? 0)) / base).toFixed(2)}` : '') + '）',
    `  每组回火 ${(sumStats('temperSteps') / Math.max(1, sumStats('groups'))).toFixed(2)} 步；MH 提议 ${(sumStats('proposals') / n).toFixed(0)} 次/条，`
      + `接受率 ${pct(sumStats('accepted') / Math.max(1, sumStats('proposals')))}（自回归 ${pct(sumStats('localAccepted') / Math.max(1, sumStats('localProposals')))}），`
      + `提前拒绝 ${pct(sumStats('earlyRejected') / Math.max(1, sumStats('proposals')))}；撞墙脊移动接受率 ${pct(sumStats('freeAccepted') / Math.max(1, sumStats('freeProposals')))}`,
    `  移动 ${(sumStats('moveCalls') / n).toFixed(1)} 次/条，跑满轮数上限 ${pct(sumStats('movesCapped') / Math.max(1, sumStats('moveCalls')))}，移动结束时动过的粒子 `
      + `${pct(sumStats('movedFracSum') / Math.max(1, sumStats('moveCalls')))}；末年自回归步长倍数 λ 均值 ${meanOf((r) => last(r).stepMul ?? 1).toFixed(2)}`,
    `  末年平均有效样本量 ${meanOf((r) => r.years[nY - 1].ess).toFixed(0)} / ${particles}，不同粒子 ${meanOf((r) => r.years[nY - 1].unique).toFixed(0)}`,
  ];
  // 逐年接受率（按年差分）
  const byYear: string[] = [];
  for (let y = 1; y <= nY; y++) {
    const d = (k: keyof SignalPanelStats): number => results.reduce((s, r) => s + ((r.years[y - 1].stats[k] ?? 0) - (y > 1 ? (r.years[y - 2].stats[k] ?? 0) : 0)), 0);
    byYear.push(`第 ${y} 年 ${pct(d('accepted') / Math.max(1, d('proposals')), 0)}（自回归 ${pct(d('localAccepted') / Math.max(1, d('localProposals')), 0)}，跑满 ${pct(d('movesCapped') / Math.max(1, d('moveCalls')), 0)}）`);
  }
  lines.push(`  逐年接受率：${byYear.join('，')}`);
  return lines;
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2));
  const t0 = performance.now();
  const all = cli.inFiles ? readSaved(cli.inFiles) : await compute(cli);
  if (cli.out && !cli.inFiles) writeFileSync(cli.out, all.map((r) => JSON.stringify(r, replacer)).join('\n') + '\n');
  const results = all.filter((r) => r.part !== 'long'), long = all.filter((r) => r.part === 'long');
  if (results.length === 0) { console.log('没有结果'); process.exit(1); }
  const nY = Math.min(...results.map((r) => r.years.length));
  const wall = (performance.now() - t0) / 1000;
  console.log(`\n世界线 ${results.length} 条（种子 ${[...new Set(results.map((r) => r.seed))].join('、')}），${nY} 年${cli.inFiles ? `（读自 ${cli.inFiles}）` : `，用时 ${wall.toFixed(0)} 秒`}`);
  for (const l of reportCost(results, nY, cli.particles)) console.log(l);
  console.log('');
  const { lines, fails } = judgeSignals(results, { particles: cli.particles });
  for (const l of lines) console.log(l);
  if (long.length > 0) {
    console.log('');
    for (const l of reportLong(long)) console.log(l);
    const nL = Math.min(...long.map((r) => r.years.length));
    for (const l of reportCost(long, nL, cli.particles)) console.log(l);
  }
  console.log('');
  if (fails.length === 0) {
    console.log('通过：上面全部判据都满足。');
  } else {
    console.log(`未通过（${fails.length} 条）：`);
    for (const f of fails) console.log(`  - ${f}`);
    process.exit(1);
  }
}

function runWorker(cli: Cli): void {
  // 子进程：算 [from, to) 这几条，每条一行 JSON。
  const [seedS, fromS, toS, worldsS, yearsS, part] = (cli.worker as string).split(':');
  coverageCheck(Number(worldsS), Number(seedS), Number(yearsS), {
    from: Number(fromS), to: Number(toS), candidates: cli.particles, tuning: cli.tuning, events: !cli.noEvents, now: () => performance.now(),
    onWorld: (r) => process.stdout.write(JSON.stringify({ ...r, seed: Number(seedS), part }, replacer) + '\n'),
  });
}

// ---- 入口（直接运行时；测试 import 判据函数时不跑）
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cli = parseCli(process.argv.slice(2));
  if (cli.worker) runWorker(cli);
  else await main();
}
