// drill-diagnose.ts — 回测演练没过的诊断（世界模型审核，2026-12-16）。只诊断：不判定、不改模型、退出码恒为 0（参数不对除外）。
// 结论和读法见 sync/drafts/drill-diagnosis.md；演练本身是 npm run sync:drill（src/forecast/drill.ts）。
//
// 输出六节：
//   1. METR 前沿纪录前后两段的斜率，对照 2019 起跑世界线（先验，不加权）的斜率和后/前比。
//   2. 多步预测：只用某日之前的纪录加权，之后各条纪录在模型预测里的分位。样本比演练的逐条分位足，噪声小。
//   3. 用纪录加权以后，2026 年底的研究自动化份额和研究提速倍数，对照直接测量 RD_SPEEDUP_2026。
//   4. 对照变体：只改参数（关寒冬、软件效率无上限、算力需求不饱和、算力需求按 r 校准用的历史增速），不改方程。
//   5. 纪录围绕平滑趋势的散布，对照读数自己的误差。
//   6. 2027 起跑（默认先验）：还没到 AR 的世界线，半年窗口的时间跨度翻倍天数。
// 似然用 v1.5 的观测模型（不计发布滞后）：演练里计不计滞后、只用 D₀，三种都不过，方向相同（WORLD_MODEL.md「校准与回测」）。
// 第 2、3 节的分位不以误差链为条件（drillPit 的 chain 传 null），看的是模型本身的预测分布。
//
// 用法：npm run sync:drill-diagnose -- [--n 条数]（默认 DRILL_RUNS = 5,000，种子 DRILL_SEED、REPORT_SEED 固定）

import { DRILL_RUNS, DRILL_SEED, DRILL_SERIES } from '../src/data/drill2019';
import { BACKTEST_END, priors2019For } from '../src/data/backtest2019';
import { decimalYear, RD_SPEEDUP_2026, RD_SPEEDUP_CI95 } from '../src/data/observations';
import { G_X_HIST, sampleParams, STEPS_PER_YEAR, type WorldParams } from '../src/data/priors';
import { createRng } from '../src/sim/rng';
import { initWorld, observeWorld, researchSpeedup, stepWorldInPlace, type StepOptions } from '../src/sim/world';
import { backtestModel, backtestParadigm, START_2019_WORLD } from '../src/forecast/backtest';
import { logLikelihoodsFromPlan, planObservations, weightsFromLogLik, type Observation } from '../src/forecast/calibrate';
import { drillPit, drillPredictor, prepareDrillSeries, simulateDrillLines, type DrillLines } from '../src/forecast/drill';
import { effectiveSampleSize } from '../src/forecast/stats';
import { REPORT_SEED } from '../src/ui/forecast/config';

// ---- 诊断用的设定（不是模型参数）
/** 前后两段的分界：GPT-4 0314 的发布日（ChatGPT 之后第一条纪录）。 */
const SPLIT = decimalYear('2023-03-14');
/** 多步预测的截止日：只用它之前的纪录加权。 */
const MULTI_STEP_CUTS = [2023.5, 2024.5, 2025.5] as const;
/** “明显加速”的后/前斜率比：METR 自己给的 2019 年以来 196 天、2023 年以来 131 天，约 1.5 倍。 */
const RATIO_ACCEL = 1.5;
/** 对照变体：软件效率“无上限”（OOM）、算力需求“不饱和”（ψ_max，占世界产出的比例），都远在 2019–2031 年碰不到的地方。 */
const SMAX_OFF = 100;
const PSIMAX_OFF = 10;
/** r 校准时假定的历史实验算力增速（G_X_HIST = ln 3），换成 OOM/年，作为算力需求增速 g_K0 的对照值。 */
const GK0_CALIBRATION = G_X_HIST / Math.LN10;
/** 2027 起跑的终点与半年窗口。 */
const FWD_END = 2031;
const FWD_WINDOWS: readonly (readonly [number, number])[] = [[2027, 2027.5], [2027.5, 2028], [2028, 2028.5], [2028.5, 2029], [2029, 2030], [2030, 2031]];
const DAYS_PER_YEAR = 365.25;
const LOG2_10 = Math.log2(10);
const PS = [0.1, 0.5, 0.9] as const;

function parseN(argv: readonly string[]): number {
  const i = argv.indexOf('--n');
  if (i < 0) return DRILL_RUNS;
  const n = Number(argv[i + 1]);
  if (!Number.isInteger(n) || n < 100) { process.stderr.write('--n 要一个不小于 100 的整数\n'); process.exit(1); }
  return n;
}

// ---- 加权分位
function wQuantiles(vals: ArrayLike<number>, w: ArrayLike<number> | null, ps: readonly number[]): number[] {
  const n = vals.length, idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => vals[a] - vals[b]);
  let tot = 0;
  for (let i = 0; i < n; i++) tot += w ? w[i] : 1;
  return ps.map((p) => {
    let c = 0;
    for (const i of idx) { c += (w ? w[i] : 1) / tot; if (c >= p) return vals[i]; }
    return vals[idx[n - 1]];
  });
}
function wShare(test: (i: number) => boolean, n: number, w: ArrayLike<number> | null): number {
  let a = 0, t = 0;
  for (let i = 0; i < n; i++) { const x = w ? w[i] : 1; t += x; if (test(i)) a += x; }
  return a / t;
}
const f2 = (x: number): string => x.toFixed(2);
const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;

// ---- 2019 起跑的世界线（与 simulateDrillLines 同一个循环，外加 2026 年底的研究自动化份额和研究提速）
interface Run2019 { lines: DrillLines; aR: Float64Array; speedup: Float64Array; arBefore2027: Uint8Array }
function run2019(n: number, over: Partial<WorldParams>): Run2019 {
  const model = backtestModel({});
  const priors = priors2019For(model), par = backtestParadigm(model);   // v1.6：范式轴（2019 起点没有进行中的追赶）
  const start = START_2019_WORLD, t0 = start.t0, opts: StepOptions = { start };
  const nG = Math.round((BACKTEST_END - t0) * STEPS_PER_YEAR) + 1;
  const log10H = new Float64Array(n * nG), aR = new Float64Array(n), speedup = new Float64Array(n), arBefore2027 = new Uint8Array(n);
  const rng = createRng(DRILL_SEED);
  for (let i = 0; i < n; i++) {
    const p = sampleParams(rng, over, priors, undefined, undefined, 'share', undefined, par);
    const l0 = Math.log10(p.H0), s = initWorld(p, start);
    while (s.t < BACKTEST_END) {
      const k = s.k, d = stepWorldInPlace(s, p, undefined, opts);
      log10H[i * nG + k] = l0 + p.kappa * d.G;
      if (k === nG - 2) { aR[i] = d.aR; speedup[i] = researchSpeedup(p, d.lnLh, d.mL, d.lnC); }
    }
    log10H[i * nG + nG - 1] = l0 + p.kappa * observeWorld(s, p, undefined, opts).G;
    arBefore2027[i] = s.ms.AR !== undefined ? 1 : 0;
  }
  return { lines: { n, seed: DRILL_SEED, t0, nG, log10H }, aR, speedup, arBefore2027 };
}

function lineAt(lines: DrillLines, i: number, t: number): number {
  const pos = (t - lines.t0) * STEPS_PER_YEAR, g = Math.min(Math.floor(pos), lines.nG - 2), f = pos - g, H = lines.log10H, b = i * lines.nG;
  return H[b + g] + (H[b + g + 1] - H[b + g]) * f;
}

// ---- 真实纪录的斜率（log2 H 对 t 的最小二乘，倍增/年）
function olsSlope(pts: readonly { t: number; y: number }[]): number {
  const n = pts.length, mt = pts.reduce((a, p) => a + p.t, 0) / n, my = pts.reduce((a, p) => a + p.y, 0) / n;
  let sxy = 0, sxx = 0;
  for (const p of pts) { sxy += (p.t - mt) * (p.y - my); sxx += (p.t - mt) ** 2; }
  return sxy / sxx;
}

/** 多项式趋势（deg 次）的残差标准差（自由度 n − deg − 1）。 */
function trendResidualSd(pts: readonly { t: number; y: number }[], deg: number): number {
  const m = deg + 1, tc = pts.reduce((a, p) => a + p.t, 0) / pts.length;
  const A = Array.from({ length: m }, () => new Array<number>(m).fill(0)), B = new Array<number>(m).fill(0);
  for (const p of pts) {
    const x = Array.from({ length: m }, (_, j) => (p.t - tc) ** j);
    for (let i = 0; i < m; i++) { B[i] += x[i] * p.y; for (let j = 0; j < m; j++) A[i][j] += x[i] * x[j]; }
  }
  for (let i = 0; i < m; i++) for (let k = i + 1; k < m; k++) {
    const f = A[k][i] / A[i][i];
    for (let j = i; j < m; j++) A[k][j] -= f * A[i][j];
    B[k] -= f * B[i];
  }
  const c = new Array<number>(m).fill(0);
  for (let i = m - 1; i >= 0; i--) { let s = B[i]; for (let j = i + 1; j < m; j++) s -= A[i][j] * c[j]; c[i] = s / A[i][i]; }
  const ss = pts.reduce((a, p) => a + (p.y - c.reduce((s, cj, j) => s + cj * (p.t - tc) ** j, 0)) ** 2, 0);
  return Math.sqrt(ss / (pts.length - m));
}

function seriesSpec(id: 'metr' | 'eci'): (typeof DRILL_SERIES)[number] {
  const spec = DRILL_SERIES.find((s) => s.id === id);
  if (!spec) throw new Error(`DRILL_SERIES 里缺 ${id}`);
  return spec;
}
const metrSpec = seriesSpec('metr');
const eciSpec = seriesSpec('eci');

/** 用 t < cut 的纪录加权（v1.5 观测模型）；没有更早的纪录时等权（null）。 */
function weightsBefore(lines: DrillLines, readings: readonly Observation[], cut: number): { w: Float64Array | null; used: number } {
  const obs = readings.filter((o) => o.t < cut);
  if (!obs.length) return { w: null, used: 0 };
  const pred = drillPredictor(lines, 'horizon', null);
  const r = logLikelihoodsFromPlan(lines.n, planObservations(obs, BACKTEST_END, lines.t0), pred);
  return { w: weightsFromLogLik(r.logLik), used: obs.length };
}

function main(): void {
  const n = parseN(process.argv.slice(2));
  const out: string[] = [];
  const say = (s = ''): void => { out.push(s); };
  say('# 回测演练的诊断（不判定，只诊断）');
  say();
  say(`2019 起跑：${n.toLocaleString('en-US')} 条世界线，种子 ${DRILL_SEED}，2019 先验（同 npm run sync:drill）。似然用 v1.5 的观测模型（不计发布滞后）。`);

  const base = run2019(n, {});
  // 与演练用同一组世界线（逐位）
  const ref = simulateDrillLines(n, DRILL_SEED);
  for (let j = 0; j < ref.log10H.length; j++) if (ref.log10H[j] !== base.lines.log10H[j]) throw new Error('诊断的世界线与 simulateDrillLines 不同');

  const prepM = prepareDrillSeries(metrSpec.records, base.lines.t0);
  const anchorM = prepM.anchors[0];
  const allM = [anchorM, ...prepM.readings];
  const early = allM.filter((o) => o.t <= SPLIT), late = allM.filter((o) => o.t >= SPLIT);
  const sE = olsSlope(early.map((o) => ({ t: o.t, y: Math.log2(o.value) }))), sL = olsSlope(late.map((o) => ({ t: o.t, y: Math.log2(o.value) })));
  const tA = anchorM.t, tB = SPLIT, tC = prepM.readings[prepM.readings.length - 1].t;

  // ---- 1
  say();
  say('## 1. 增速的形状：METR 纪录 vs 2019 起跑的世界线（先验）');
  say();
  say(`- 真实纪录（含起点锚 GPT-2），log2 时间跨度对时间的最小二乘：${early[0].asOf}→${early[early.length - 1].asOf} ${early.length} 条，${f2(sE)} 倍增/年（${(DAYS_PER_YEAR / sE).toFixed(0)} 天翻倍）；`
    + `${late[0].asOf}→${late[late.length - 1].asOf} ${late.length} 条，${f2(sL)} 倍增/年（${(DAYS_PER_YEAR / sL).toFixed(0)} 天）。后/前比 ${f2(sL / sE)}。`);
  const slopes = (r: Run2019): { e: number[]; l: number[]; ratio: number[] } => {
    const e: number[] = [], l: number[] = [], ratio: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = (lineAt(r.lines, i, tB) - lineAt(r.lines, i, tA)) * LOG2_10 / (tB - tA);
      const b = (lineAt(r.lines, i, tC) - lineAt(r.lines, i, tB)) * LOG2_10 / (tC - tB);
      e.push(a); l.push(b); ratio.push(b / a);
    }
    return { e, l, ratio };
  };
  const sb = slopes(base);
  say(`- 世界线同两段（端点差）p10 / p50 / p90：前段 ${wQuantiles(sb.e, null, PS).map(f2).join(' / ')}，后段 ${wQuantiles(sb.l, null, PS).map(f2).join(' / ')} 倍增/年；`
    + `后/前比 ${wQuantiles(sb.ratio, null, PS).map(f2).join(' / ')}。后/前比 ≥ ${RATIO_ACCEL} 的占 ${pct(wShare((i) => sb.ratio[i] >= RATIO_ACCEL, n, null))}，≥ ${f2(sL / sE)} 的占 ${pct(wShare((i) => sb.ratio[i] >= sL / sE, n, null))}。`);

  // ---- 2
  say();
  say('## 2. 多步预测：只用截止日之前的 METR 纪录加权，之后各条的分位');
  say();
  const pred = drillPredictor(base.lines, 'horizon', null);
  for (const cut of MULTI_STEP_CUTS) {
    const { w, used } = weightsBefore(base.lines, prepM.readings, cut);
    const ess = w ? effectiveSampleSize(w) : n;
    const later = prepM.readings.filter((o) => o.t >= cut);
    const pits = later.map((o) => drillPit(n, o, pred, w, null).pit);
    say(`- ${cut} 之前 ${used} 条（有效样本 ${ess.toFixed(0)}）：` + later.map((o, j) => `${o.asOf.slice(0, 7)} ${pits[j] === null ? '—' : f2(pits[j] as number)}`).join('，'));
  }

  // ---- 3
  say();
  say(`## 3. 加权以后 2026 年底的研究自动化，对照直接测量（研究提速 ${RD_SPEEDUP_2026} 倍，95% 区间 ${RD_SPEEDUP_CI95[0]}–${RD_SPEEDUP_CI95[1]}）`);
  say();
  const d26: number[] = [];
  for (let i = 0; i < n; i++) d26.push(DAYS_PER_YEAR / ((lineAt(base.lines, i, BACKTEST_END) - lineAt(base.lines, i, BACKTEST_END - 1)) * LOG2_10));
  for (const cut of [null, 2024.5, Infinity] as const) {
    const { w, used } = cut === null ? { w: null, used: 0 } : weightsBefore(base.lines, prepM.readings, cut);
    const ess = w ? effectiveSampleSize(w) : n;
    const lab = cut === null ? '先验' : `${cut === Infinity ? '全部' : `${cut} 之前`} ${used} 条纪录加权（有效样本 ${ess.toFixed(0)}）`;
    say(`- ${lab}：研究提速 p10 / p50 / p90 ${wQuantiles(base.speedup, w, PS).map(f2).join(' / ')}，高于 ${RD_SPEEDUP_CI95[1]} 倍的占 ${pct(wShare((i) => base.speedup[i] > RD_SPEEDUP_CI95[1], n, w))}；`
      + `研究自动化份额 ${wQuantiles(base.aR, w, PS).map(f2).join(' / ')}；2027 前到 AR 的占 ${pct(wShare((i) => base.arBefore2027[i] === 1, n, w))}；2026 年翻倍天数 ${wQuantiles(d26, w, PS).map((x) => x.toFixed(0)).join(' / ')}`);
  }

  // ---- 4
  say();
  say('## 4. 对照变体（只改参数，不改方程；看减速从哪来，不是候选改法）');
  say();
  const variants: readonly [string, Partial<WorldParams>][] = [
    ['基线', {}],
    ['关掉寒冬', { winter: false }],
    [`软件效率无上限（S_max = ${SMAX_OFF}）`, { Smax: SMAX_OFF }],
    [`算力需求不饱和（ψ_max = ${PSIMAX_OFF}）`, { psiMax: PSIMAX_OFF }],
    [`算力需求增速取 r 校准用的 ${Math.exp(G_X_HIST).toFixed(0)} 倍/年（g_K0 = ${GK0_CALIBRATION.toFixed(3)}）`, { gK0: GK0_CALIBRATION }],
    ['以上四项全开', { winter: false, Smax: SMAX_OFF, psiMax: PSIMAX_OFF, gK0: GK0_CALIBRATION }],
  ];
  const cutV = MULTI_STEP_CUTS[1];
  for (const [name, over] of variants) {
    const r = name === '基线' ? base : run2019(n, over);
    const s = slopes(r);
    const { w } = weightsBefore(r.lines, prepM.readings, cutV);
    const pv = drillPredictor(r.lines, 'horizon', null);
    const later = prepM.readings.filter((o) => o.t >= cutV).map((o) => drillPit(n, o, pv, w, null).pit ?? NaN);
    say(`- ${name}：后/前比中位 ${f2(wQuantiles(s.ratio, null, [0.5])[0])}，≥ ${RATIO_ACCEL} 的占 ${pct(wShare((i) => s.ratio[i] >= RATIO_ACCEL, n, null))}；`
      + `用 ${cutV} 之前的纪录加权，之后 ${later.length} 条落在 0.95 分位以上的 ${later.filter((p) => p > 0.95).length} 条`);
  }

  // ---- 5
  say();
  say(`## 5. 纪录围绕平滑趋势的散布（${SPLIT.toFixed(2)} 以后），对照读数自己的误差`);
  say();
  for (const spec of [metrSpec, eciSpec]) {
    const prep = prepareDrillSeries(spec.records, base.lines.t0);
    const rs = prep.readings.filter((o) => o.t >= SPLIT);
    const isLog = spec.mapping === 'horizon';
    const y = (v: number): number => (isLog ? Math.log10(v) : v);
    const sdObs = rs.map((o) => { const c = o.ci95 as readonly [number, number]; return (y(c[1]) - y(c[0])) / (2 * 1.959963984540054); });
    const rms = Math.sqrt(sdObs.reduce((a, x) => a + x * x, 0) / sdObs.length);
    const unit = isLog ? '（log10）' : '分';
    for (const deg of [1, 2]) {
      const sd = trendResidualSd(rs.map((o) => ({ t: o.t, y: y(o.value) })), deg);
      say(`- ${spec.id === 'metr' ? 'METR' : 'ECI'} ${rs.length} 条，${deg} 次趋势：残差标准差 ${sd.toFixed(3)}${unit}，读数自己的标准差（均方根）${rms.toFixed(3)}${unit}，`
        + `超出的部分 ${Math.sqrt(Math.max(0, sd * sd - rms * rms)).toFixed(3)}${unit}`);
    }
  }

  // ---- 6
  say();
  say(`## 6. 2027 起跑（默认先验，${n.toLocaleString('en-US')} 条，种子 ${REPORT_SEED}）：还没到 AR 的世界线，半年窗口的翻倍天数`);
  say();
  for (const [name, over] of [['默认', {}], ['四项全开（同第 4 节）', { winter: false, Smax: SMAX_OFF, psiMax: PSIMAX_OFF, gK0: GK0_CALIBRATION }]] as const) {
    const nW = Math.round((FWD_END - 2027) * STEPS_PER_YEAR) + 1;
    const L = new Float64Array(n * nW), arT = new Float64Array(n);
    const rng = createRng(REPORT_SEED);
    for (let i = 0; i < n; i++) {
      // v1.6：2027 起点（默认起点带进行中的范式追赶）。范式轴跟 backtestModel({}) 的默认走，
      // 即与本文件 2019 回测侧同一个模型版本：backtest.ts 换默认时这里自动跟着换。
      const p = sampleParams(rng, over as Partial<WorldParams>, undefined, undefined, undefined, 'share', undefined, backtestParadigm(backtestModel({})));
      const s = initWorld(p), l0 = Math.log10(p.H0);
      while (s.k < nW) { const k = s.k, d = stepWorldInPlace(s, p); L[i * nW + k] = l0 + p.kappa * d.G; }
      arT[i] = s.ms.AR ?? Infinity;
    }
    const at = (i: number, t: number): number => { const k = Math.min(Math.round((t - 2027) * STEPS_PER_YEAR), nW - 1); return L[i * nW + k]; };
    const parts = FWD_WINDOWS.map(([a, b]) => {
      const dd: number[] = [];
      for (let i = 0; i < n; i++) if (arT[i] > b) dd.push(DAYS_PER_YEAR / ((at(i, b) - at(i, a)) * LOG2_10 / (b - a)));
      return `${a}–${b} ${wQuantiles(dd, null, [0.5])[0].toFixed(0)} 天（${dd.length} 条）`;
    });
    say(`- ${name}：中位 ` + parts.join('，'));
  }
  process.stdout.write(out.join('\n') + '\n');
}

main();
