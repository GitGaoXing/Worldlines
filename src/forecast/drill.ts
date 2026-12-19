// drill.ts — 回测演练（PLAN.md「现实同步」→「上线前的验收」→ 回测演练；命令行 tools/sync-drill.ts，数据 src/data/drill2019.ts）。
// 纯 TypeScript：没有 DOM、没有 Date.now()、没有 Math.random()；随机数只走 sim/rng.ts。同一输入逐位相同的输出。
//
// 做什么：世界线从 2019 年初起跑（回测的起点 START_2019_WORLD 与默认的 2019 先验，同一个 stepWorldInPlace，不另写方程），
//   按时间顺序喂入 2019–2026 年的真实读数。每条读数用 t 严格更早的读数加权，算它在模型预测分布里的分位（PIT），看分位是否大致均匀。
//   检验的是每周现实同步这套做法本身：观测模型（两段式核）、误差链（AR(1) 加独立的一份，READING_ERROR_CORRELATION）和加权。
//
// 与同步共用的部分（逐位同一套代码）：
//   - 似然：calibrate.ts 的 planObservations（传世界线的起点 2019.0）与 logLikelihoodsFromPlan（logLikelihoods 的核心），
//     权重 weightsFromLogLik，有效样本量 effectiveSampleSize。
//   - 分位：sync.ts 的 predictiveQuantile 绑在 Ensemble 上（模型读数走 2027 网格的 predict），这里不能直接调；两边都走 sync.ts 的
//     pitOfComponents（同一个 observationKernel、kernelZ、chainPredictions，同一个 twoPieceCdf / twoPieceCondCdf，两端极限同 kernelCdf）。
//     tests/sync-drill.test.ts 在 2027 年以后的读数上核对两者逐位相同。
//   - 发布滞后（v1.5.1，calibrate.ts 文件头）：同一套观测模型，起点换成 2019.0（ΔL = clamp(β·(t − 2019.0), −B, L_cap)，D₀ 照用；早于 2019.0 的
//     log10 H 用第一个季度的增速往回推）。似然走 logLikelihoodsLagged，分位对 (世界线, β 节点) 一起加权。β 的先验是按 2026 年底的证据定的，
//     用到 2019 年起的读数不对题，所以命令行另列一份只用 D₀ 的结果（releaseLagD0Only）。滞后处处为 0 时走 v1.5 的代码，逐位相同。
// 与同步不同的部分（只有模型读数从哪来）：
//   - 世界线不是 Ensemble：每条线按周记下 log10(时间跨度/小时)（第 k 周 = 第 k 次 step 的推导量，与 ensemble.ts 的记录口径相同），
//     末尾再加 2027.0 那一点（observeWorld）。读数时刻落在两周之间时在 log10 空间线性插值。Ensemble 2027–2045 年是每季度一点，这里更密。
//   - ECI 的换算锚：推演用 ECI(t) = ECI_FRONTIER_START + 5·log2(H(t)/H(2027.0))，锚在 2026-11 的事实上，放进 2023 年的读数会把后来的数据泄进去。
//     演练改锚在序列的第一条纪录上：ECI(t) = ECI(t_a) + ECI_POINTS_PER_DOUBLING·log2(H(t)/H(t_a))（eciFromLog10H）。
//     每 5 分一次翻倍的斜率本身是用后来的数据定的（observations.ts：GPT-5 到 GPT-6 Astra 核对），是较轻的泄漏；锚点自己的误差不计（同推演）。
//
// 世界线：PRIORS_2019（backtestModel 的默认，v1.6：表同 v1.5，另开范式轴），AR 门槛 'share'，START_2019_WORLD（没有进行中的范式追赶），
//   种子与抽法同 runBacktest（createRng(种子)，逐条 sampleParams(rng, {}, 先验, undefined, undefined, 'share', undefined, 'derive')），
//   所以前 m 条与 runBacktest(m 条, 同一种子) 的参数相同。

import { DRILL_CRITERIA, type DrillReading, type DrillSeriesSpec } from '../data/drill2019';
import { ECI_POINTS_PER_DOUBLING, RELEASE_LAG, type ReleaseLagSpec } from '../data/observations';
import { sampleParams, STEPS_PER_YEAR } from '../data/priors';
import { BACKTEST_END, priors2019For } from '../data/backtest2019';
import { createRng } from '../sim/rng';
import { initWorld, observeWorld, stepWorldInPlace, type StepOptions } from '../sim/world';
import { backtestModel, backtestParadigm, START_2019_WORLD } from './backtest';
import {
  ESS_WARN_FRACTION, frontierReader, logLikelihoodsFromPlan, logLikelihoodsLagged, planObservations, releaseLagIsZero, releaseLagPosterior,
  weightsFromLogLik, type ErrorChain, type FrontierReader, type HorizonTrack, type Observation,
} from './calibrate';
import { effectiveSampleSize } from './stats';
import { chainCondition, PIT_REVIEW_HI, PIT_REVIEW_LO, pitOfComponents, type PitComponent } from './sync';

// ============================================================================
// 2019 年起跑的世界线
// ============================================================================

/** 从 2019 年起跑的一组世界线：每条线每周一个 log10(时间跨度/小时)。 */
export interface DrillLines {
  n: number;
  seed: number;
  /** 起点（小数年）：START_2019_WORLD.t0。 */
  t0: number;
  /** 每条线的点数：第 0 … nG − 1 周，时刻 t0 + k/52；最后一点是终点 BACKTEST_END（2027.0）。 */
  nG: number;
  /** n × nG，按行（第 i 条线第 k 周在 i·nG + k）。 */
  log10H: Float64Array;
}

/**
 * 抽 n 条 2019 年起跑的世界线，推到 BACKTEST_END（2027.0），每周记下 log10 H = log10 H0 + κ·G（与 ensemble.ts 的 writeRow 同一式子）。
 * 推进循环同 backtest.ts 的 runBacktestLine（到终点才停，不因 K2 提前结束）。
 */
export function simulateDrillLines(n: number, seed: number): DrillLines {
  const model = backtestModel({});
  const priors = priors2019For(model), par = backtestParadigm(model);
  const start = START_2019_WORLD, t0 = start.t0;
  const opts: StepOptions = { start };
  const nG = Math.round((BACKTEST_END - t0) * STEPS_PER_YEAR) + 1;
  const log10H = new Float64Array(n * nG);
  const rng = createRng(seed);
  for (let i = 0; i < n; i++) {
    const p = sampleParams(rng, {}, priors, undefined, undefined, 'share', undefined, par);
    const log10H0 = Math.log10(p.H0), base = i * nG;
    const s = initWorld(p, start);
    while (s.t < BACKTEST_END) {
      const k = s.k;
      const d = stepWorldInPlace(s, p, undefined, opts);
      log10H[base + k] = log10H0 + p.kappa * d.G;
    }
    if (s.k !== nG - 1) throw new Error(`simulateDrillLines：推进了 ${s.k} 周，应是 ${nG - 1} 周`);
    log10H[base + nG - 1] = log10H0 + p.kappa * observeWorld(s, p, undefined, opts).G;
  }
  return { n, seed, t0, nG, log10H };
}

/** 世界线记录的终点（小数年）。 */
export const drillLinesEnd = (lines: DrillLines): number => lines.t0 + (lines.nG - 1) / STEPS_PER_YEAR;

/** 发布滞后用的轨迹（v1.5.1）：按周的记录，起点 t0（2019.0）。 */
export const drillHorizonTrack = (lines: DrillLines): HorizonTrack => ({ n: lines.n, tRef: lines.t0, at: (x) => log10HorizonAt(lines, x) });

/** 所有世界线在时刻 t 的 log10 H：相邻两周之间在 log10 空间线性插值。超出记录范围抛错。 */
export function log10HorizonAt(lines: DrillLines, t: number): Float64Array {
  const pos = (t - lines.t0) * STEPS_PER_YEAR, last = lines.nG - 1;
  if (!(pos >= -1e-9 && pos <= last + 1e-9)) throw new Error(`时刻 ${t} 超出世界线记录的范围 [${lines.t0}, ${drillLinesEnd(lines)}]`);
  const g = Math.min(Math.max(Math.floor(pos), 0), last), frac = g === last ? 0 : Math.max(0, pos - g);
  const out = new Float64Array(lines.n), H = lines.log10H, nG = lines.nG;
  for (let i = 0; i < lines.n; i++) {
    const a = H[i * nG + g];
    out[i] = frac === 0 ? a : a + (H[i * nG + g + 1] - a) * frac;
  }
  return out;
}

// ============================================================================
// 模型读数
// ============================================================================

/** ECI 的换算（锚在序列的第一条纪录上）：ECI(t) = ECI(t_a) + 每次翻倍的分数 × log2(H(t)/H(t_a))，H 用 log10 给。 */
export function eciFromLog10H(eciAnchor: number, log10HAnchor: number, log10H: number): number {
  return eciAnchor + (ECI_POINTS_PER_DOUBLING / Math.log10(2)) * (log10H - log10HAnchor);
}

/**
 * 一条序列的模型读数：obs → 每条世界线一个值（按观测缓存）。mapping 与锚见 DrillSeriesSpec。
 * lag（v1.5.1）：给了就按发布滞后读公开前沿（读数和 ECI 的换算锚都是公开纪录，都用 publicAt）；不给是世界线状态（v1.5）。
 */
export function drillPredictor(
  lines: DrillLines, mapping: DrillSeriesSpec['mapping'], anchor: Observation | null, lag: { reader: FrontierReader; beta: number } | null = null,
): (obs: Observation) => Float64Array {
  const cache = new Map<Observation, Float64Array>();
  const hAt = (t: number): Float64Array => (lag ? lag.reader.publicAt(t, lag.beta) : log10HorizonAt(lines, t));
  let anchorH: Float64Array | null = null;
  if (mapping === 'eciAnchored') {
    if (!anchor) throw new Error('ECI 的换算要一个锚');
    anchorH = hAt(anchor.t);
  }
  return (obs) => {
    let x = cache.get(obs);
    if (!x) {
      const h = hAt(obs.t);
      if (mapping === 'horizon') x = h.map((v) => Math.pow(10, v));
      else {
        const a = anchorH as Float64Array, eciA = (anchor as Observation).value;
        x = h.map((v, i) => eciFromLog10H(eciA, a[i], v));
      }
      cache.set(obs, x);
    }
    return x;
  };
}

// ============================================================================
// 读数整理：同一天合并、锚、起点之前
// ============================================================================

export interface PreparedSeries<T extends Observation> {
  /** 进演练的读数：按 t 排好，每个时刻一条，都在起点之后。 */
  readings: T[];
  /** 起点锚（合并同一天之后 role = anchor 的）：不进似然。 */
  anchors: T[];
  /** 同一天有几条时：留下最高的一条，其余丢掉（同分时留数组里靠前的）。 */
  collapsed: { kept: T; dropped: T[] }[];
  /** 不晚于世界线起点的读数：不进演练（起点只取它之后的读数）。 */
  beforeStart: T[];
}

/**
 * 整理一条序列（PLAN.md 的判定标准：同一天的几条只留最高的那条；只取起点之后的读数；起点已经用过的读数是锚）。
 * 先按 t 稳定排序、同一 t 的合成一条（留最高的），再分：留下的是 anchor → 锚；t ≤ t0 → 起点之前；其余是读数。
 */
export function prepareDrillSeries<T extends Observation>(records: readonly T[], t0: number): PreparedSeries<T> {
  const order = records.map((o, i) => ({ o, i })).sort((a, b) => a.o.t - b.o.t || a.i - b.i).map((x) => x.o);
  const out: PreparedSeries<T> = { readings: [], anchors: [], collapsed: [], beforeStart: [] };
  for (let j = 0; j < order.length;) {
    let end = j;
    while (end < order.length && order[end].t === order[j].t) end++;
    const group = order.slice(j, end);
    let kept = group[0];
    for (const o of group) if (o.value > kept.value) kept = o;
    if (group.length > 1) out.collapsed.push({ kept, dropped: group.filter((o) => o !== kept) });
    if (kept.role === 'anchor') out.anchors.push(kept);
    else if (!(kept.t > t0)) out.beforeStart.push(kept);
    else out.readings.push(kept);
    j = end;
  }
  return out;
}

// ============================================================================
// 读数的预测分位（同 sync.ts 的 predictiveQuantile，模型读数由调用方给）
// ============================================================================

export interface DrillPit {
  /** 读数在模型预测分布里的分位；算不了时为 null，原因见 note。 */
  pit: number | null;
  /** 模型读数不合法、被剔除的世界线所占的权重比例。 */
  droppedWeight: number;
  /** 模型读数本身（不加读数误差）的加权 p10 / p50 / p90。 */
  predicted: [number, number, number] | null;
  note?: string;
}

/**
 * 读数的预测分位：Σ wᵢ·F(读数 | 世界线 i) / Σ wᵢ。与 sync.ts 的 predictiveQuantile 的非收入分支同一个核心（pitOfComponents，一个成分），
 * 只是模型读数来自 predictOf。chain 是 planObservations 给的链上位置：k ≥ 1 时 F 以链上更早各条为条件（twoPieceCondCdf，μ、S 来自 chainPredictions）。
 */
export function drillPit(
  n: number, obs: Observation, predictOf: (o: Observation) => ArrayLike<number>, weights: ArrayLike<number> | null,
  chain: { chain: ErrorChain; k: number } | null,
): DrillPit {
  return pitOfComponents(n, obs, [{ pred: predictOf(obs), weights, cond: chainCondition(n, chain, predictOf) }]);
}

// ============================================================================
// 判定
// ============================================================================

/** 与均匀分布的 KS 距离 D = maxᵢ max(i/n − u₍ᵢ₎, u₍ᵢ₎ − (i − 1)/n)（u 从小到大排好，i 从 1 起）。空列表为 NaN。 */
export function ksDistanceUniform(pits: readonly number[]): number {
  const n = pits.length;
  if (n === 0) return NaN;
  const u = [...pits].sort((a, b) => a - b);
  let d = 0;
  for (let i = 0; i < n; i++) d = Math.max(d, (i + 1) / n - u[i], u[i] - i / n);
  return d;
}

/** KS 距离的界：ksCoef/√n（DRILL_CRITERIA，5% 水平的渐近临界值）。 */
export const ksBound = (n: number): number => DRILL_CRITERIA.ksCoef / Math.sqrt(n);

/** Binomial(n, p) 的 q 分位：满足 P(X ≤ k) ≥ q 的最小 k（逐项累加概率；n 是几十条，精度足够）。 */
export function binomialQuantile(n: number, p: number, q: number): number {
  if (!(n >= 0) || !Number.isInteger(n) || !(p >= 0 && p <= 1) || !(q > 0 && q <= 1)) throw new Error('binomialQuantile：参数不对');
  if (p === 0) return 0;
  if (p === 1) return n;
  let pmf = Math.pow(1 - p, n), cdf = pmf;
  for (let k = 0; k < n; k++) {
    if (cdf >= q) return k;
    pmf *= ((n - k) / (k + 1)) * (p / (1 - p));
    cdf += pmf;
  }
  return n;
}

/** 落在 80% 区间之外：分位低于 PIT_REVIEW_LO 或高于 PIT_REVIEW_HI（与 sync.ts 的审核触发同一条线）。 */
export const outside80 = (p: number): boolean => p < PIT_REVIEW_LO || p > PIT_REVIEW_HI;

export interface DrillVerdict {
  /** 分位的个数（算得出分位的读数）。 */
  n: number;
  ks: { d: number; bound: number; pass: boolean };
  outside: { count: number; bound: number; pass: boolean };
  pass: boolean;
}

/** 按 DRILL_CRITERIA 判定一组分位（PLAN.md 的判定标准）。n = 0 时不通过。 */
export function judgeDrill(pits: readonly number[]): DrillVerdict {
  const n = pits.length;
  const d = ksDistanceUniform(pits), bound = n > 0 ? ksBound(n) : NaN;
  const count = pits.filter(outside80).length;
  const kMax = n > 0 ? binomialQuantile(n, DRILL_CRITERIA.outsideProb, DRILL_CRITERIA.outsideQuantile) : NaN;
  const ks = { d, bound, pass: n > 0 && d < bound };
  const outside = { count, bound: kMax, pass: n > 0 && count <= kMax };
  return { n, ks, outside, pass: ks.pass && outside.pass };
}

// ============================================================================
// 一条序列的演练
// ============================================================================

export interface DrillRow<T extends Observation = Observation> {
  obs: T;
  pit: number | null;
  note?: string;
  /** 落在 80% 区间之外；分位算不了时为 null。 */
  outside: boolean | null;
  droppedWeight: number;
  predicted: [number, number, number] | null;
  /** 算这条分位用的权重（t 严格更早的读数）：几条读数、有效样本量、占世界线的比例。 */
  conditionedOn: number;
  ess: number;
  essFraction: number;
  /** 误差链上更早的读数：几条，与最近一条误差的相关系数 (1 − f)·exp(−Δt/τ)；链首为 null。 */
  chain: { earlier: number; r: number } | null;
}

export interface DrillSeriesResult<T extends Observation = Observation> {
  spec: DrillSeriesSpec;
  prepared: PreparedSeries<T>;
  /** ECI 换算的锚（mapping = eciAnchored 时；否则 null）。 */
  mappingAnchor: T | null;
  rows: DrillRow<T>[];
  pits: number[];
  verdict: DrillVerdict;
  /** 用全部读数加权后的有效样本量与比例。 */
  finalEss: number;
  finalEssFraction: number;
  /** 有效样本量低于世界线的 ESS_WARN_FRACTION（5%）：从哪一条读数起（算分位用的权重），以及最终的是否低于。 */
  lowEssFrom: string | null;
  lowFinalEss: boolean;
  /** 似然跳过的读数（整理之后不该有；有就是演练的问题，报告里列出）。 */
  skipped: { id: string; reason: string }[];
  /** 用的发布滞后（v1.5.1）。 */
  releaseLag: ReleaseLagSpec;
  /** 用全部读数加权后 β 的后验（v1.5.1）；滞后处处为 0 时为 null。 */
  betaPosterior: number[] | null;
}

/**
 * 跑一条序列：整理读数，逐条用 t 严格更早的读数加权（与 sync.ts 的 conditioner 同一规则），算分位，最后判定。
 * 链上位置取全部读数的 planObservations（同 runSync）。spec.records 里的读数都要是 spec.quantity、spec.version。
 * lag：发布滞后（v1.5.1，默认 RELEASE_LAG，起点换成 lines.t0）。滞后处处为 0 时走 v1.5 的代码路径，逐位相同。
 */
export function runDrillSeries(lines: DrillLines, spec: DrillSeriesSpec, lag: ReleaseLagSpec = RELEASE_LAG): DrillSeriesResult<DrillReading> {
  for (const o of spec.records) {
    if (o.quantity !== spec.quantity || o.version !== spec.version) throw new Error(`读数 ${o.id} 的观测量或版本与序列 ${spec.id} 不符`);
  }
  const prepared = prepareDrillSeries(spec.records, lines.t0);
  let mappingAnchor: DrillReading | null = null;
  if (spec.mapping === 'eciAnchored') {
    if (prepared.anchors.length !== 1) throw new Error(`序列 ${spec.id}：ECI 的换算要正好一个锚，现在有 ${prepared.anchors.length} 个`);
    mappingAnchor = prepared.anchors[0];
  }
  const n = lines.n, gridEnd = drillLinesEnd(lines);
  const readings = prepared.readings;
  const chains = new Map<Observation, { chain: ErrorChain; k: number }>();
  for (const p of planObservations(readings, gridEnd, lines.t0)) if (p.chain) chains.set(p.obs, p.chain);
  const skipped: { id: string; reason: string }[] = [];
  const noteSkipped = (list: readonly { id: string; reason: string }[]): void => {
    for (const s of list) if (!skipped.some((x) => x.id === s.id)) skipped.push(s);
  };

  /** 加权用的东西：边际权重（null = 等权，没有更早的读数），各 β 节点的联合权重（滞后为 0 时 null），β 的后验。 */
  type Cond = { w: Float64Array | null; nodeW: Float64Array[] | null; posterior: number[] | null };
  let condOf: (obs: readonly Observation[]) => Cond;
  let pitOf: (obs: DrillReading, c: Cond, pos: { chain: ErrorChain; k: number } | null) => DrillPit;
  if (releaseLagIsZero(lag)) {
    // v1.5 的代码路径（逐位相同）
    const predictOf = drillPredictor(lines, spec.mapping, mappingAnchor);
    condOf = (obs) => {
      if (!obs.length) return { w: null, nodeW: null, posterior: null };
      const r = logLikelihoodsFromPlan(n, planObservations(obs, gridEnd, lines.t0), predictOf);
      noteSkipped(r.skipped);
      return { w: weightsFromLogLik(r.logLik), nodeW: null, posterior: null };
    };
    pitOf = (obs, c, pos) => drillPit(n, obs, predictOf, c.w, pos);
  } else {
    const reader = frontierReader(drillHorizonTrack(lines), lag);
    const preds = lag.betas.map((beta) => drillPredictor(lines, spec.mapping, mappingAnchor, { reader, beta }));
    condOf = (obs) => {
      if (!obs.length) {
        return { w: null, nodeW: lag.weights.map((wk) => new Float64Array(n).fill(wk)), posterior: [...lag.weights] };
      }
      const r = logLikelihoodsLagged(n, planObservations(obs, gridEnd, lines.t0), (o, k) => preds[k](o), undefined, lag);
      noteSkipped(r.skipped);
      const w = weightsFromLogLik(r.logLik);
      if (!r.lag) return { w, nodeW: lag.weights.map((wk) => w.map((x) => x * wk)), posterior: [...lag.weights] };
      const post = releaseLagPosterior(r.lag, null);
      return { w, nodeW: post.nodeWeights, posterior: post.posterior };
    };
    pitOf = (obs, c, pos) => pitOfComponents(n, obs, preds.map((p, k): PitComponent => ({
      pred: p(obs), weights: (c.nodeW as Float64Array[])[k], cond: chainCondition(n, pos, p),
    })));
  }

  let lowEssFrom: string | null = null;
  const rows = readings.map((obs): DrillRow<DrillReading> => {
    const earlier = readings.filter((o) => o.t < obs.t);
    const c = condOf(earlier);
    const ess = c.w ? effectiveSampleSize(c.w) : n;
    if (lowEssFrom === null && ess < ESS_WARN_FRACTION * n) lowEssFrom = obs.id;
    const pos = chains.get(obs) ?? null;
    const chain = pos && pos.k > 0 ? { earlier: pos.k, r: (1 - pos.chain.f) * pos.chain.r[pos.k] } : null;
    const base = { obs, conditionedOn: earlier.length, ess, essFraction: ess / n, chain };
    if (c.w && ess === 0) return { ...base, pit: null, note: '更早的读数让所有世界线的权重都是 0', outside: null, droppedWeight: 0, predicted: null };
    const q = pitOf(obs, c, pos);
    return { ...base, pit: q.pit, note: q.note, outside: q.pit === null ? null : outside80(q.pit), droppedWeight: q.droppedWeight, predicted: q.predicted };
  });

  const finalC = condOf(readings);
  const finalEss = finalC.w ? effectiveSampleSize(finalC.w) : n;
  const pits = rows.flatMap((r) => (r.pit === null ? [] : [r.pit]));
  return {
    spec, prepared, mappingAnchor, rows, pits, verdict: judgeDrill(pits),
    finalEss, finalEssFraction: finalEss / n, lowEssFrom, lowFinalEss: finalEss < ESS_WARN_FRACTION * n, skipped,
    releaseLag: lag, betaPosterior: finalC.posterior,
  };
}
