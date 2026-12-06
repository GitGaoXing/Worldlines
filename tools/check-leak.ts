// tools/check-leak.ts — M4-M 验收（R-21）：只用界面（selectors）给出的数，世界页签的市场与前沿读数能把隐藏参数反推到多准，
// 与同一局信号面板的 80% 区间宽度比。
//
// 做法：默认策略在抽样世界线上跑 N 局（默认种子 1–8），到阶段二后 --after 天（默认 364）。开局和之后每周（第 7k+1 天）记下
// selectWorldTab 给的六个市场（上限、能卖进去的、可卖份额）、前沿卡（差距、服务定价系数）、市场数据的日期，以及玩家自己的量
// （grok.G、阶段、科技倍数、召回折扣：都是玩家自己的，界面上看得到，直接给攻击者）。前沿 G = 玩家 G − 差距。
// 每个游戏年末（第 364k+1 天，当季信号读数已生成）算一次信号面板的后验：src/forecast/signalPanel.ts 的同一套 SMC。它不导出
// G_AGI 等参数的分位数，所以把源码复制到系统临时目录、补一个导出再加载（不改源码）。
//
// 攻击者知道全部代码与公开常数，只看界面数。三种视图：精确 = 视图里的浮点数；舍入 = formatUsd / formatPct 显示的字解析回数；
// 修前 = 同样的攻击喂世界层的真值（M4-M 之前界面上的数逐日精确等于它们），作对照。精确与舍入按市场数据的日期分组（一季一组，组内取中位）。
//   G_AGI —— 回归：c_w,j = 门槛 + (可卖份额 − 门槛) ÷ min(1, 能卖进去的 ÷ 上限)，x_j = (logit c_w,j − logit can0_j)/(logit .95 − logit can0_j)，
//            1/x_j = G_AGI/G + off_j/G，认知四类加权最小二乘（推演侧复核 invert.mts 的做法；共同冲击在这里约掉）；
//            前沿：G_j = 前沿 G ÷ x_j，G_AGI = G_j − off_j，四类取中位。
//            两种各取“最近一季”与“到此为止全部”的中位，共四种估计。
//   tauDep —— 按世界层的式子从 done0 逐周推进 aHat（目标 c_w 与前沿 G 在观测点之间按 logit / 线性插值），三种拟合：
//            比值：aHat_j / aHat_1 = (上限_j/w_j) ÷ (上限_1/w_1)（世界产出与价格约掉；复核的 fitTau）；
//            水平：结构化体力的 aHat 在头几年停在 done0（目标在覆盖率下限以下），(上限_j/w_j) ÷ (它的上限/w) × done0 就是 aHat_j 的绝对值；
//            产出：同一个锚给出世界产出（÷ 劳动份额、价格比例、服务定价系数），ln 产出 − 3%/年 = lnYa，lnYa 以 tauDep 为时滞追 lnMult
//                  （M4-M 新找到的口子：快照里体力 aHat 不动，世界产出原样漏出）。
//            部署加速用前沿 G 与四种 G_AGI 估计的中位。
// 判据：第 1–3 年末，G_AGI 与 tauDep 各取误差中位最小的那种攻击（精确视图），误差中位 ≥ 面板 80% 区间宽度中位的 1/4
// （复核的判据：市场页签不比面板尖 4 倍以上）。全过退出码 0，否则 1。
// 另量一个不在 M4-M 范围里的口子（只报告，不进退出码）：研究页签的研究速度 = L0·(L/L0)^α_L·X^α_X·m，支出预览
// （selectors.previewResearchSpend）在两个支出下的速度之比 = (人力之比)^α_L，一天就倒出面板参数 α_L。
// 用法：npx tsx tools/check-leak.ts [局数 8] [起始种子 1] [--after 天数] [--json 文件]
//
// 推演结果是情景分布，不是预测；这里只量信息边界，不涉及任何投资判断。

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MARKET_SALEABLE_FLOOR } from '../src/data/balance';
import {
  AHAT_MAX, CATS, DEPLOY_SPEEDUP_EXTRA, DEPLOY_SPEEDUP_SLOPE, GWP_BASE_GROWTH, LOGIT95, MEDIAN, sampleParams, Y0_USD, type WorldParams,
} from '../src/data/priors';
import { START } from '../src/data/start2027';
import { marketCalibration } from '../src/sim/markets';
import { recallMarketCapFactor } from '../src/sim/optimus';
import { defaultPolicy } from '../src/sim/policy';
import { createRng } from '../src/sim/rng';
import { previewResearchSpend, selectWorldTab } from '../src/sim/selectors';
import type { SignalReading } from '../src/sim/signals';
import { createInitialState, type GameState } from '../src/sim/state';
import { techEffect } from '../src/sim/tech';
import { advance } from '../src/sim/tick';
import { formatNumber, formatPct, formatUsd } from '../src/ui/format';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const YEAR = 364;
const QUARTER = 91;
const DT = 1 / 52;
const COG = CATS.map((c, j) => (c.phys ? -1 : j)).filter((j) => j >= 0);
const N_COG = COG.length;
if (COG.some((j, i) => j !== i)) throw new Error('check-leak.ts 假定认知类排在 CATS 前面');
const PHYS_S = CATS.findIndex((c) => c.key === 'physStructured');
const PHYS_U = CATS.findIndex((c) => c.key === 'physUnstructured');
const LABOR = START.world.laborShare.value;
const logit = (p: number): number => Math.log(p / (1 - p));
const sig = (x: number): number => 1 / (1 + Math.exp(-x));
/** 插值用的 logit：先夹在 (0, 1) 内（快的世界里目标会舍入成 1，同 markets.safeLogit）。 */
const clampLogit = (p: number): number => logit(Math.min(1 - 1e-12, Math.max(1e-12, p)));
const L0 = CATS.map((c) => logit(c.can0));
// 产出攻击要 lnMult（CES）：替代弹性 σ_Y 是隐藏参数，攻击者取先验中位（头几年 lnMult 的变化对它几乎不敏感）。
const REF = sampleParams(createRng(1), MEDIAN as Partial<WorldParams>);
const RHO_Y = (REF.sigma - 1) / REF.sigma;
const W_COG = CATS.reduce((a, c) => a + (c.phys ? 0 : c.w), 0), W_PHYS = CATS.reduce((a, c) => a + (c.phys ? c.w : 0), 0);

// ---------------------------------------------------------------------------
// 信号面板：复制源码、补导出 G_AGI 等参数的加权分位数
// ---------------------------------------------------------------------------

type PanelQ = Record<string, [number, number, number]>;
type PanelFn = (seed: number, readings: readonly SignalReading[], keys: readonly string[]) => PanelQ;

async function loadPanel(): Promise<PanelFn> {
  const src = resolve(ROOT, 'src/forecast/signalPanel.ts');
  let text = readFileSync(src, 'utf8');
  for (const name of ['function runSmc(', 'function paramValue(', 'weightsFromLogLik', 'weightedQuantiles', 'SIGNAL_PANEL_INTERVAL']) {
    if (!text.includes(name)) throw new Error(`signalPanel.ts 里找不到 ${name}：check-leak.ts 要跟着改`);
  }
  text = text.replace(/from '(\.{1,2}\/[^']+)'/g, (_m, spec: string) => `from '${pathToFileURL(resolve(dirname(src), `${spec}.ts`)).href}'`);
  text += `
export function __checkLeakPosterior(seed: number, readings: readonly SignalReading[], keys: readonly string[]): Record<string, number[]> {
  const st = runSmc(seed, readings, {});
  const w = weightsFromLogLik(st.logw);
  const out: Record<string, number[]> = {};
  for (const k of keys) out[k] = weightedQuantiles(st.pop.map((pt) => paramValue(pt.p, k as ParamKey)), w, [SIGNAL_PANEL_INTERVAL[0], 0.5, SIGNAL_PANEL_INTERVAL[1]]);
  return out;
}
`;
  const file = join(mkdtempSync(join(tmpdir(), 'check-leak-')), 'signalPanel.patched.ts');
  writeFileSync(file, text);
  const mod = (await import(pathToFileURL(file).href)) as { __checkLeakPosterior: PanelFn };
  return mod.__checkLeakPosterior;
}

// ---------------------------------------------------------------------------
// 界面数的舍入（formatUsd / formatPct 的字解析回数）
// ---------------------------------------------------------------------------

function parseUsd(text: string): number {
  let s = text.replace('美元', '').trim();
  let mult = 1;
  if (s.endsWith('万亿')) { mult = 1e12; s = s.slice(0, -2); }
  else if (s.endsWith('亿')) { mult = 1e8; s = s.slice(0, -1); }
  else if (s.endsWith('万')) { mult = 1e4; s = s.slice(0, -1); }
  s = s.trim().replace(/,/g, '').replace('−', '-');
  const m = /^(-?[\d.]+)([kMGTPE]?)$/.exec(s);
  const k: Record<string, number> = { '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };
  if (m) return Number(m[1]) * k[m[2]] * mult;
  return Number(s.replace('e−', 'e-')) * mult;
}

function parsePct(text: string): number | null {
  if (text.startsWith('<') || text.startsWith('>')) return null;
  return Number(text.replace('%', '').replace('−', '-')) / 100;
}

function parseNum(text: string): number {
  return Number(text.replace(/,/g, '').replace(/−/g, '-'));
}

// ---------------------------------------------------------------------------
// 记录
// ---------------------------------------------------------------------------

interface Mk { cap: number; demand: number; share: number | null }
interface Row {
  day: number;
  /** 市场数据的日期（季度快照的 asOfDay，界面上写着）。 */
  asOf: number;
  phase: number;
  /** 体力类上限里玩家自己的科技倍数、Optimus 召回折扣（阶段二起才乘）。 */
  techPhys: number;
  recall: number;
  /** 前沿卡的服务定价系数（玩家自己的已发布版本相对前沿）。 */
  pf: number;
  markets: Mk[];
  frontierG: number;
  /** 研究支出预览：现在的目标支出与两倍时的研发人力、研究速度（研究页签与监督面板显示）；支出为 0 时 null。 */
  rs: { L1: number; S1: number; L2: number; S2: number } | null;
  truth: { capTarget: number[]; aHat: number[]; G: number; gwp: number };
}
interface Run {
  seed: number;
  truth: { G_AGI: number; tauDep: number; aL: number };
  phase2Day: number | null;
  days: number;
  rows: Row[];
  panel: { year: number; q: PanelQ }[];
  secs: number;
}

function record(s: GameState): Row {
  const v = selectWorldTab(s);
  const rd = s.world.reading;
  const usd = s.grok.researchUsdPerYear;
  let rs: Row['rs'] = null;
  if (usd > 0) {
    const p1 = previewResearchSpend(s, usd), p2 = previewResearchSpend(s, 2 * usd);
    if (p1.speedPerYear > 0 && p2.speedPerYear > 0) rs = { L1: p1.laborPersonYearsPerYear, S1: p1.speedPerYear, L2: p2.laborPersonYearsPerYear, S2: p2.speedPerYear };
  }
  return {
    day: s.day, asOf: v.marketData.asOfDay, phase: s.phase.current,
    techPhys: techEffect(s, 'physSaleableShare'), recall: recallMarketCapFactor(s), pf: v.frontier.servePriceFactor,
    markets: v.markets.map((m) => ({ cap: m.capPerYear, demand: m.demandPerYear, share: m.saleableShare })),
    frontierG: s.grok.G - v.frontier.gapOOM, rs,
    truth: { capTarget: rd.capTarget.slice(), aHat: rd.aHat.slice(), G: rd.G, gwp: rd.gwpUsdPerYear },
  };
}

function playGame(seed: number, after: number, maxDays: number, panel: PanelFn): Run {
  const t0 = performance.now();
  const s = createInitialState(seed, { worldLine: 'sampled' });
  const rows: Row[] = [record(s)];
  const pq: { year: number; q: PanelQ }[] = [];
  let phase2Day: number | null = null;
  while (s.day < maxDays) {
    const r = advance(s, 1, { policy: defaultPolicy });
    if (r.stoppedBy !== 'days') { console.error(`种子 ${seed} 停在第 ${s.day} 天：${r.stoppedBy}`); break; }
    if (phase2Day === null && s.phase.current >= 2) phase2Day = s.day;
    if (s.day % 7 === 1) rows.push(record(s));
    if (s.day % YEAR === 1 && s.day > 1 && s.day <= 3 * YEAR + 1 && s.signals.readings.length > 0) {
      pq.push({ year: (s.day - 1) / YEAR, q: panel(s.seed, s.signals.readings, ['G_AGI', 'tauDep', 'aL']) });
    }
    if (phase2Day !== null && s.day > phase2Day + after) break;
  }
  return {
    seed, truth: { G_AGI: s.world.params.G_AGI, tauDep: s.world.params.tauDep, aL: s.world.params.aL }, phase2Day, days: s.day, rows, panel: pq,
    secs: (performance.now() - t0) / 1000,
  };
}

// ---------------------------------------------------------------------------
// 攻击者手里的数
// ---------------------------------------------------------------------------

/** 一个观测点：认知四类的 c_w、六类 aHat 的绝对值（水平、产出）、aHat_j / aHat_1（比值）、前沿 G、世界产出。 */
interface Obs { cw: (number | null)[]; aAbs: (number | null)[]; aRatio: (number | null)[]; G: number; gwp: number | null }
type View = 'exact' | 'rounded' | 'truth';
/** time：观测的日子（修前 = 那天；快照 = 市场数据的日期）；m：读数里 aHat 已经松弛的次数（世界步数 + 1）。 */
interface Point { time: number; m: number; o: Obs }

const okShare = (x: number): number | null => (x > 0 && x < 1 ? x : null);

function observe(row: Row, view: View): Obs {
  if (view === 'truth') {
    const t = row.truth;
    return {
      cw: t.capTarget.slice(0, N_COG), aAbs: t.aHat.slice(), aRatio: t.aHat.slice(0, N_COG).map((a) => a / t.aHat[1]), G: t.G, gwp: t.gwp,
    };
  }
  const ms = view === 'exact' ? row.markets : row.markets.map((m) => ({
    cap: parseUsd(formatUsd(m.cap)), demand: parseUsd(formatUsd(m.demand)), share: m.share === null ? null : parsePct(formatPct(m.share)),
  }));
  // 体力类上限去掉玩家自己的科技倍数与召回折扣（markets.physCapPerYear；阶段一不乘）
  const capPerW = (j: number): number => {
    let f = 1;
    if (CATS[j].phys && row.phase >= 2) f = row.techPhys * (j === PHYS_U ? row.recall : 1);
    return f > 0 ? ms[j].cap / f / CATS[j].w : NaN;
  };
  const anchor = capPerW(PHYS_S) / CATS[PHYS_S].done0;            // = 快照世界产出 × 劳动份额 × 价格
  const base = capPerW(1);
  const F = MARKET_SALEABLE_FLOOR;
  const cw: (number | null)[] = [], aRatio: (number | null)[] = [];
  for (let j = 0; j < N_COG; j++) {
    const m = ms[j];
    if (m.cap > 0 && m.demand > 0 && m.share !== null && m.share > F) cw.push(okShare(F + (m.share - F) / Math.min(1, m.demand / m.cap)));
    else cw.push(null);
    aRatio.push(base > 0 && m.cap > 0 ? capPerW(j) / base : null);
  }
  const aAbs = CATS.map((_c, j) => (anchor > 0 ? okShare(capPerW(j) / anchor) : null));
  const gwp = anchor > 0 && row.pf > 0 ? anchor / (LABOR * marketCalibration().priceShare * row.pf) : null;
  return { cw, aAbs, aRatio, G: row.frontierG, gwp };
}

function median(a: readonly number[]): number {
  const b = a.filter(Number.isFinite).sort((x, y) => x - y);
  return b.length ? b[Math.floor(b.length / 2)] : NaN;
}

function medianOrNull(a: readonly (number | null)[]): number | null {
  const v = median(a.filter((x): x is number => x !== null));
  return Number.isFinite(v) ? v : null;
}

function medianObs(os: readonly Obs[]): Obs {
  const col = (f: (o: Obs) => (number | null)[], n: number): (number | null)[] => Array.from({ length: n }, (_x, j) => medianOrNull(os.map((o) => f(o)[j])));
  return {
    cw: col((o) => o.cw, N_COG), aAbs: col((o) => o.aAbs, CATS.length), aRatio: col((o) => o.aRatio, N_COG),
    G: median(os.map((o) => o.G)), gwp: medianOrNull(os.map((o) => o.gwp)),
  };
}

/** 到第 end 天为止攻击者手里的观测点（快照视图一季一组）。 */
function points(run: Run, view: View, end: number): Point[] {
  const rows = run.rows.filter((r) => r.day <= end);
  if (view === 'truth') return rows.map((r) => ({ time: r.day, m: Math.floor(r.day / 7) + 1, o: observe(r, 'truth') }));
  const groups = new Map<number, Obs[]>();
  for (const r of rows) {
    const g = groups.get(r.asOf);
    if (g) g.push(observe(r, view)); else groups.set(r.asOf, [observe(r, view)]);
  }
  // 快照在季度最后一天的 tick 8 按当时的读数取（世界层那天的一步还没走）：数据日期 D 对应松弛 max(1, ⌈D/7⌉) 次
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([asOf, os]) => ({ time: asOf, m: Math.max(1, Math.ceil(asOf / 7)), o: medianObs(os) }));
}

// ---------------------------------------------------------------------------
// G_AGI
// ---------------------------------------------------------------------------

function progressX(o: Obs, j: number): number | null {
  const c = o.cw[j];
  if (c === null || !(c > 1e-9 && c < 1 - 1e-9)) return null;          // 舍入成 0 或 1 的份额不带信息
  const x = (logit(c) - L0[j]) / (LOGIT95 - L0[j]);
  return x > 1e-4 ? x : null;
}

/** 回归：1/x_j = G_AGI/G + off_j/G，加权最小二乘（复核 invert.mts）。 */
function regress(o: Obs): number {
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
  for (let j = 0; j < N_COG; j++) {
    const x = progressX(o, j);
    if (x === null) continue;
    const w = x * x, X = CATS[j].off, Y = 1 / x;
    sw += w; sx += w * X; sy += w * Y; sxx += w * X * X; sxy += w * X * Y; n++;
  }
  if (n < 2) return NaN;
  const det = sw * sxx - sx * sx;
  if (!(Math.abs(det) > 1e-12)) return NaN;
  const a = (sw * sxy - sx * sy) / det, c = (sy - a * sx) / sw;
  return a > 0 ? c / a : NaN;
}

/** 前沿：G_j = 前沿 G ÷ x_j，G_AGI = G_j − off_j，四类取中位。 */
function viaFrontier(o: Obs): number {
  const xs: number[] = [];
  for (let j = 0; j < N_COG; j++) {
    const x = progressX(o, j);
    if (x !== null && o.G > 0) xs.push(o.G / x - CATS[j].off);
  }
  return median(xs);
}

// ---------------------------------------------------------------------------
// tauDep
// ---------------------------------------------------------------------------

/** 观测点之间按 fwd 空间线性插值到松弛次数 0..K（两端取最近的值）。 */
function interp(ms: readonly number[], vals: readonly (number | null)[], K: number, fwd: (x: number) => number, inv: (y: number) => number): Float64Array {
  const xs: number[] = [], ys: number[] = [];
  vals.forEach((v, i) => { if (v !== null && Number.isFinite(v)) { xs.push(ms[i]); ys.push(fwd(v)); } });
  const out = new Float64Array(K + 1).fill(NaN);
  if (xs.length === 0) return out;
  let i = 0;
  for (let k = 0; k <= K; k++) {
    while (i + 1 < xs.length && xs[i + 1] <= k) i++;
    let y: number;
    if (k <= xs[0]) y = ys[0];
    else if (i + 1 >= xs.length) y = ys[xs.length - 1];
    else y = ys[i] + ((k - xs[i]) / (xs[i + 1] - xs[i])) * (ys[i + 1] - ys[i]);
    out[k] = inv(y);
  }
  return out;
}

interface Series { K: number; tgt: Float64Array[]; G: Float64Array; phys: Map<number, Float64Array> }

function buildSeries(pts: readonly Point[]): Series {
  const K = Math.max(...pts.map((p) => p.m));
  const ms = pts.map((p) => p.m);
  const id = (x: number): number => x;
  return {
    K,
    tgt: COG.map((j) => interp(ms, pts.map((p) => p.o.cw[j]), K, clampLogit, sig)),
    G: interp(ms, pts.map((p) => p.o.G), K, id, id),
    phys: new Map([PHYS_S, PHYS_U].map((j) => [j, interp(ms, pts.map((p) => p.o.aAbs[j]), K, clampLogit, sig)] as const)),
  };
}

/** 世界层的 aHat 式子（world.ts）：a_k = max(a_{k−1}, min(AHAT_MAX, a_{k−1} + (目标_k − a_{k−1}) / (tauDep·lag_j / speed_k) · dt))。 */
function simulateAHat(sr: Series, tau: number, GAGI: number, a: Float64Array[]): void {
  for (let j = 0; j < N_COG; j++) a[j][0] = CATS[j].done0;
  for (let k = 1; k <= sr.K; k++) {
    const speed = 1 + DEPLOY_SPEEDUP_EXTRA * sig(DEPLOY_SPEEDUP_SLOPE * (sr.G[k] - GAGI));
    for (let j = 0; j < N_COG; j++) {
      const prev = a[j][k - 1], tgt = sr.tgt[j][k];
      if (!Number.isFinite(tgt)) { a[j][k] = prev; continue; }
      const nx = Math.min(AHAT_MAX, prev + ((tgt - prev) / ((tau * CATS[j].lag) / speed)) * DT);
      a[j][k] = nx > prev ? nx : prev;
    }
  }
}

function lnMultOf(a: readonly number[]): number {
  let xc = 0, xp = 0;
  for (let j = 0; j < CATS.length; j++) {
    if (CATS[j].phys) xp -= CATS[j].w * Math.log(1 - a[j]);
    else xc -= CATS[j].w * Math.log(1 - a[j]);
  }
  xc /= W_COG; xp /= W_PHYS;
  return Math.abs(RHO_Y) < 1e-6 ? W_COG * xc + W_PHYS * xp : Math.log(W_COG * Math.exp(RHO_Y * xc) + W_PHYS * Math.exp(RHO_Y * xp)) / RHO_Y;
}

type TauMode = '比值' | '水平' | '产出';
const T_KEYS: readonly TauMode[] = ['比值', '水平', '产出'];

function sse(pts: readonly Point[], sr: Series, tau: number, GAGI: number, mode: TauMode, a: Float64Array[]): number {
  simulateAHat(sr, tau, GAGI, a);
  let s = 0, n = 0;
  if (mode === '产出') {
    const lnYa = new Float64Array(sr.K + 1);
    const six = new Array<number>(CATS.length).fill(0);
    let lnMult0 = NaN;
    for (let k = 1; k <= sr.K; k++) {
      for (let j = 0; j < CATS.length; j++) {
        const v = j < N_COG ? a[j][k] : (sr.phys.get(j)?.[k] ?? NaN);
        six[j] = Number.isFinite(v) ? v : CATS[j].done0;
      }
      const lm = lnMultOf(six);
      if (k === 1) lnMult0 = lm;
      lnYa[k] = lnYa[k - 1] + (((lm - lnMult0) - lnYa[k - 1]) / tau) * DT;
    }
    for (const p of pts) {
      if (p.m < 2 || p.o.gwp === null) continue;
      const obs = Math.log(p.o.gwp / Y0_USD) - GWP_BASE_GROWTH * ((p.m - 2) / 52);
      const d = lnYa[p.m - 1] - obs;
      s += d * d; n++;
    }
    return n > 0 ? s / n : Infinity;
  }
  for (const p of pts) {
    for (let j = 0; j < N_COG; j++) {
      if (mode === '水平') {
        const v = p.o.aAbs[j];
        if (v !== null) { const d = logit(a[j][p.m]) - logit(v); s += d * d; n++; }
      } else if (j !== 1) {
        const v = p.o.aRatio[j];
        if (v !== null && v > 0) { const d = Math.log(a[j][p.m] / a[1][p.m]) - Math.log(v); s += d * d; n++; }
      }
    }
  }
  return n > 0 ? s / n : Infinity;
}

function fitTau(pts: readonly Point[], GAGI: number, mode: TauMode): number {
  const sr = buildSeries(pts);
  const a = COG.map(() => new Float64Array(sr.K + 1));
  const f = (tau: number): number => sse(pts, sr, tau, GAGI, mode, a);
  let best = NaN, bv = Infinity;
  for (let k = 0; k <= 120; k++) { const t = 0.3 * Math.pow(10, k / 60); const v = f(t); if (v < bv) { bv = v; best = t; } }
  if (!Number.isFinite(best)) return NaN;
  let lo = Math.log(best / 1.04), hi = Math.log(best * 1.04);
  for (let it = 0; it < 50; it++) {
    const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
    if (f(Math.exp(m1)) < f(Math.exp(m2))) hi = m2; else lo = m1;
  }
  return Math.exp(0.5 * (lo + hi));
}

// ---------------------------------------------------------------------------
// 一局一年的攻击
// ---------------------------------------------------------------------------

const G_KEYS = ['回归/季', '回归/全', '前沿/季', '前沿/全'] as const;
type Est = { G: Record<string, number>; T: Record<string, number> };

function attack(run: Run, view: View, year: number): Est {
  const end = year * YEAR + 1;
  const pts = points(run, view, end);
  const recent = pts.map((p) => p.time > end - QUARTER);
  const reg = pts.map((p) => regress(p.o)), fr = pts.map((p) => viaFrontier(p.o));
  const G: Record<string, number> = {
    '回归/季': median(reg.filter((_x, i) => recent[i])), '回归/全': median(reg),
    '前沿/季': median(fr.filter((_x, i) => recent[i])), '前沿/全': median(fr),
  };
  const gHat = median(Object.values(G));
  const gUse = Number.isFinite(gHat) ? gHat : 5;
  const T: Record<string, number> = {};
  for (const k of T_KEYS) T[k] = fitTau(pts, gUse, k);
  return { G, T };
}

// ---------------------------------------------------------------------------
// 主程序
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const N = Number(pos[0] ?? 8), SEED0 = Number(pos[1] ?? 1), AFTER = Number(flag('--after') ?? 364), JSON_OUT = flag('--json');
const fmt = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : String(x));

const panel = await loadPanel();
const runs: Run[] = [];
for (let seed = SEED0; seed < SEED0 + N; seed++) {
  const run = playGame(seed, AFTER, 12 * YEAR, panel);
  runs.push(run);
  console.log(`种子 ${seed}：真 G_AGI ${fmt(run.truth.G_AGI)}、tauDep ${fmt(run.truth.tauDep)}；阶段二第 ${run.phase2Day} 天，跑到第 ${run.days} 天，${run.rows.length} 个观测日，${fmt(run.secs, 1)} 秒`);
}

const VIEWS: View[] = ['exact', 'rounded', 'truth'];
const VIEW_NAMES: Record<View, string> = { exact: '精确', rounded: '舍入', truth: '修前' };
type Errs = Record<View, Record<string, number[]>>;
interface YearRes { gErr: Errs; tErr: Errs; gW: number[]; tW: number[] }
const years: YearRes[] = [];
const perRun = runs.map((r) => ({ seed: r.seed, truth: r.truth, phase2Day: r.phase2Day, days: r.days, panel: r.panel, est: {} as Record<string, unknown> }));
for (let y = 1; y <= 3; y++) {
  const res: YearRes = { gErr: { exact: {}, rounded: {}, truth: {} }, tErr: { exact: {}, rounded: {}, truth: {} }, gW: [], tW: [] };
  for (const v of VIEWS) { for (const k of G_KEYS) res.gErr[v][k] = []; for (const k of T_KEYS) res.tErr[v][k] = []; }
  console.log(`\n==== 第 ${y} 年末（每局：真值；面板 80% 区间；精确视图的估计）`);
  runs.forEach((run, ri) => {
    const pq = run.panel.find((p) => p.year === y);
    const gW = pq ? pq.q.G_AGI[2] - pq.q.G_AGI[0] : NaN, tW = pq ? Math.log10(pq.q.tauDep[2] / pq.q.tauDep[0]) : NaN;
    res.gW.push(gW); res.tW.push(tW);
    let line = '';
    const est: Record<string, Est> = {};
    for (const v of VIEWS) {
      const e = attack(run, v, y);
      est[v] = e;
      for (const k of G_KEYS) res.gErr[v][k].push(e.G[k] - run.truth.G_AGI);
      for (const k of T_KEYS) res.tErr[v][k].push(Math.log10(e.T[k] / run.truth.tauDep));
      if (v === 'exact') line = `G_AGI ${G_KEYS.map((k) => `${k} ${fmt(e.G[k])}`).join('，')}｜tauDep ${T_KEYS.map((k) => `${k} ${fmt(e.T[k])}`).join('，')}`;
    }
    perRun[ri].est[`year${y}`] = est;
    const iv = (q: [number, number, number] | undefined): string => (q ? `[${fmt(q[0])}, ${fmt(q[2])}]` : '—');
    console.log(`  种子 ${run.seed}：真 ${fmt(run.truth.G_AGI)} / ${fmt(run.truth.tauDep)}；面板 G_AGI ${iv(pq?.q.G_AGI)} tauDep ${iv(pq?.q.tauDep)}；${line}`);
  });
  years.push(res);
}

const medAbs = (a: readonly number[]): number => median(a.map(Math.abs));
const bestOf = (errs: Record<string, number[]>, keys: readonly string[]): [string, number] => {
  let bk = keys[0], bv = Infinity;
  for (const k of keys) { const e = medAbs(errs[k]); if (e < bv) { bv = e; bk = k; } }
  return [bk, bv];
};
console.log('\n==== 汇总：|误差| 的中位（G_AGI：OOM；tauDep：log10）与面板 80% 区间宽度的中位');
let pass = true;
const summary: unknown[] = [];
years.forEach((res, i) => {
  const y = i + 1;
  const wG = median(res.gW), wT = median(res.tW);
  console.log(`第 ${y} 年末：面板宽度中位 G_AGI ${fmt(wG)} OOM、tauDep ${fmt(wT, 3)}（log10）`);
  for (const v of VIEWS) {
    console.log(`  ${VIEW_NAMES[v]}：G_AGI ${G_KEYS.map((k) => `${k} ${fmt(medAbs(res.gErr[v][k]), 3)}`).join('，')}｜tauDep ${T_KEYS.map((k) => `${k} ${fmt(medAbs(res.tErr[v][k]), 3)}`).join('，')}`);
  }
  const [kG, bestG] = bestOf(res.gErr.exact, G_KEYS), [kT, bestT] = bestOf(res.tErr.exact, T_KEYS);
  const [kG0, bestG0] = bestOf(res.gErr.truth, G_KEYS), [kT0, bestT0] = bestOf(res.tErr.truth, T_KEYS);
  const okG = bestG >= wG / 4, okT = bestT >= wT / 4;
  pass = pass && okG && okT;
  console.log(`  判据（精确视图最准的攻击）：G_AGI ${kG} 误差 ${fmt(bestG, 3)}，面板宽度 ÷ 误差 = ${fmt(wG / bestG, 1)} 倍 ${okG ? '✓' : '✗'}；`
    + `tauDep ${kT} 误差 ${fmt(bestT, 3)}，${fmt(wT / bestT, 1)} 倍 ${okT ? '✓' : '✗'}（要求 ≤ 4 倍）`);
  console.log(`  对照修前：G_AGI ${kG0} ${fmt(bestG0, 3)}（${fmt(wG / bestG0, 0)} 倍）；tauDep ${kT0} ${fmt(bestT0, 3)}（${fmt(wT / bestT0, 0)} 倍）`);
  summary.push({
    year: y, panelWidth: { G_AGI: wG, tauDep: wT }, best: { G_AGI: [kG, bestG], tauDep: [kT, bestT] },
    bestBefore: { G_AGI: [kG0, bestG0], tauDep: [kT0, bestT0] }, gErr: res.gErr, tErr: res.tErr, widths: { G_AGI: res.gW, tauDep: res.tW },
  });
});
console.log(pass ? '\n通过：第 1–3 年末，市场与前沿读数都不比信号面板尖 4 倍以上。' : '\n没通过：有的年份市场读数比信号面板尖 4 倍以上（见上面的 ✗）。');

// ---- 不在 M4-M 范围里的口子（只报告）：研究支出预览 → α_L
const aLEst = (r: Row, rounded: boolean): number => {
  if (r.rs === null) return NaN;
  const q = (x: number): number => (rounded ? parseNum(formatNumber(x)) : x);
  return Math.log(q(r.rs.S2) / q(r.rs.S1)) / Math.log(q(r.rs.L2) / q(r.rs.L1));
};
const alSummary: unknown[] = [];
console.log('\n==== 不在 M4-M 范围里的口子（只报告，不进退出码）：研究支出预览两档的速度之比 → α_L（面板参数）');
for (let y = 1; y <= 3; y++) {
  const ex: number[] = [], ro: number[] = [], w: number[] = [];
  for (const run of runs) {
    const row = run.rows.filter((r) => r.day <= y * YEAR + 1).at(-1);
    const pq = run.panel.find((p) => p.year === y);
    if (row) { ex.push(aLEst(row, false) - run.truth.aL); ro.push(aLEst(row, true) - run.truth.aL); }
    if (pq) w.push(pq.q.aL[2] - pq.q.aL[0]);
  }
  const eEx = medAbs(ex), eRo = medAbs(ro), wM = median(w);
  console.log(`第 ${y} 年末：面板 α_L 的 80% 宽中位 ${fmt(wM, 3)}；一天的预览反推误差中位：精确 ${eEx.toExponential(1)}、按界面三位有效数字 ${fmt(eRo, 4)}（面板宽度 ÷ 误差 = ${fmt(wM / eRo, 0)} 倍）`);
  alSummary.push({ year: y, panelWidth: wM, errExact: ex, errRounded: ro });
}
if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify({ runs: perRun, summary, aL: alSummary }, null, 1));
process.exit(pass ? 0 : 1);
