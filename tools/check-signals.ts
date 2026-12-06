// check-signals.ts — 信号面板的验收（PLAN「里程碑」M3：80% 区间覆盖率 70–90%；M4 包 S 加强）。
// 对每条按先验抽的“真”世界线，用游戏的读数生成函数（sim/signals.ts，噪声抽 'signals' 流）造若干年的季度读数、用游戏的口径造
// 日志里的公开事件，再用独立种子的信号面板（forecast/signalPanel.ts）算后验。多个种子的世界线合并判定（默认 3 个种子 × 50 条、
// 4 年）。噪声是现实参数（data/observations.ts 的 SIGNAL_NOISE），不为了过关去调它或先验。
//
// 判据（都在第 YEARS 年末、全部种子合并；退出码 0 = 全部通过）：
//   1. 合计覆盖率在 70–90%：真值落在 80% 区间里的比例，项 = 15 个连续参数 + 3 个里程碑。已由公开事件定下的里程碑
//      （日志里已经发生的）是已知量，不计入。
//   2. 每一项的合并覆盖率也在 70–90%（某项可计的样本不到 MIN_ITEM_SAMPLES 条时只列出、不判定）。
//   3. 逐年：每年的合计覆盖率都在 70–90%；按世界线配对的“末年 − 首年”覆盖比例之差，有把握（2 个标准误）说比容差 1 个百分点
//      降得更多时判为“随年份下滑”（容差是粒子数有限、后验变窄时 80% 区间本来就会少覆盖的量，见 DECLINE_TOL）。
//   4. 秩检验：真参数的对数似然、参数空间的对数后验密度在后验粒子里的加权秩（合成检验里真值本身就是后验的一个抽样，
//      后验正确时秩在 0–1 上均匀；采样器没跟上读数时堆在 1 一侧）。两者对均匀分布的 KS 距离都低于 5% 临界值 1.358/√n。
//   5. 开关的可靠性（撞墙、寒冬、监管减速）：按后验概率分箱，箱内真发生的条数 k 与 Binomial(n, 箱内平均后验概率) 比，
//      双侧 p 值不低于 0.05 / 检验个数（Bonferroni：全部非空箱 + 每个开关一次总数检验）。
//   另外列出（不判定）：各项 PIT 的 KS、平均有效样本量、不同粒子数、接受率、每条世界线 4 年推进的世界层周数（与仓库修复前的版本比）
//   和 CPU 秒数（参考，随机器负载变）。
//
// 用法：npm run check:signals -- [选项]
//   --seeds 20270101,20270102,20270103   种子（默认三个）      --worlds 50   每个种子几条世界线     --years 4
//   --quick          迭代用：一个种子、QUICK_WORLDS 条（判据照用，样本少、临界值相应放宽）
//   --no-events      只用季度读数，不用公开事件（对照）
//   --procs N        子进程数（默认 CPU 数 − 2）   --particles N   粒子数   --tuning '{"movesMax":8}'（对照试验用，验收用默认值）
//   --out 文件.jsonl  把逐条世界线的原始数据存下来     --in 文件.jsonl[,…]  只读存下的数据重新判定（不算）
// 世界线分给几个子进程并行算（每条的种子只由主种子和序号决定，所以并行与否结果相同）。

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SIGNAL_PANEL_CANDIDATES, SIGNAL_PANEL_INTERVAL } from '../src/data/balance';
import { PRIORS } from '../src/data/priors';
import {
  COVERAGE_KEYS, coverageCheck, PANEL_MILESTONE_NAMES, type CoverageWorld, type SignalPanelStats, type SignalPanelTuning,
} from '../src/forecast/signalPanel';

/** 验收的默认设置与门槛。 */
const DEFAULT_SEEDS = [20270101, 20270102, 20270103];
const DEFAULT_WORLDS = 50, DEFAULT_YEARS = 4, QUICK_WORLDS = 16;
const PASS_LO = 0.7, PASS_HI = 0.9;
/** 某一项可计的样本（不含已知的里程碑）少于这个数时只列出、不判定。 */
const MIN_ITEM_SAMPLES = 30;
/** KS 的 5% 临界值系数（渐近，双侧）。 */
const KS_C05 = 1.358;
/** 可靠性检验的总显著性水平（Bonferroni 分给各个检验）。 */
const RELIABILITY_ALPHA = 0.05;
/**
 * 逐年下滑：按世界线配对，d = 末年覆盖比例 − 首年覆盖比例，均值 md、标准误 se。判为下滑 ⇔ md + DECLINE_SE·se < −DECLINE_TOL，
 * 即有把握（单侧约 97.5%）说末年比首年低出 DECLINE_TOL 以上。容差的来由：加权分位数给的 80% 区间，在有效独立样本为 N 时
 * 覆盖率约为 0.8·N/(N+1)；读数越多后验越窄、粒子越相关，实测最慢的几项第 4 年末只剩约 60 条有效样本，比第 1 年本来就会低
 * 约 1 个百分点（0.8·(1/200 − 1/60) ≈ −0.9%），这不算采样器随年份变坏。
 */
const DECLINE_SE = 2, DECLINE_TOL = 0.01;
/** 可靠性表的分箱边界（后验概率）。 */
const PROB_BINS = [0, 0.01, 0.05, 0.2, 0.5, 0.8, 0.95, 0.99, 1];
/**
 * 仓库修复前的版本（主干 1a188c8，即推演侧复核量的 c64a68d 版本，两者的面板代码相同）每条世界线 4 年推进的世界层周数：
 * 复核的 E1r、E2 实验（种子 20270101–20270103 各 50 条）分别是 1,328 万、1,404 万、1,525 万周，三个种子平均 1,419 万。
 * 只用来报告计算量的倍数，不进判据。
 */
const BASELINE_WEEKS: Readonly<Record<number, number>> = { 20270101: 13.28e6, 20270102: 14.04e6, 20270103: 15.25e6 };

const argv = process.argv.slice(2);
function flag(name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
}
function bool(name: string): boolean {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
}
const workerArg = flag('--worker');
const procsArg = flag('--procs');
const particlesArg = flag('--particles');
const tuningArg = flag('--tuning');
const seedsArg = flag('--seeds');
const worldsArg = flag('--worlds');
const yearsArg = flag('--years');
const outArg = flag('--out');
const inArg = flag('--in');
const QUICK = bool('--quick');
const NO_EVENTS = bool('--no-events');
const SEEDS = seedsArg ? seedsArg.split(',').map(Number) : QUICK ? [DEFAULT_SEEDS[0]] : DEFAULT_SEEDS;
const WORLDS = worldsArg ? Number(worldsArg) : QUICK ? QUICK_WORLDS : DEFAULT_WORLDS;
const YEARS = yearsArg ? Number(yearsArg) : DEFAULT_YEARS;
const PARTICLES = particlesArg ? Number(particlesArg) : SIGNAL_PANEL_CANDIDATES;
const tuning: Partial<SignalPanelTuning> = tuningArg ? (JSON.parse(tuningArg) as Partial<SignalPanelTuning>) : {};

/** JSON 里写 ±Infinity（里程碑“推算终点之前没发生”）。 */
const replacer = (_k: string, v: unknown): unknown => (v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity' : v);
const reviver = (_k: string, v: unknown): unknown => (v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity : v);

type WorldRec = CoverageWorld & { seed: number };

async function compute(): Promise<WorldRec[]> {
  const jobsTotal = SEEDS.length * WORLDS;
  const procs = Math.max(1, Math.min(jobsTotal, procsArg ? Number(procsArg) : Math.max(1, availableParallelism() - 2)));
  console.log(`信号面板验收：种子 ${SEEDS.join('、')} 各 ${WORLDS} 条世界线 × ${YEARS} 年季度读数${NO_EVENTS ? '（不用公开事件）' : ' + 公开事件'}，粒子 ${PARTICLES}，${procs} 个进程`);
  if (tuningArg) console.log(`算法参数覆盖：${tuningArg}`);
  const self = fileURLToPath(import.meta.url);
  const results: WorldRec[] = [];
  // 每个种子按序号切成几段；所有段排成队列，最多 procs 个子进程同时跑。
  const per = Math.max(1, Math.ceil(jobsTotal / procs / 2));
  const slices: [number, number, number][] = [];
  for (const seed of SEEDS) for (let from = 0; from < WORLDS; from += per) slices.push([seed, from, Math.min(WORLDS, from + per)]);
  let next = 0;
  const runOne = (seed: number, from: number, to: number): Promise<void> => new Promise((resolve, reject) => {
    const args = [...process.execArgv, self, '--worker', `${seed}:${from}:${to}`, '--worlds', String(WORLDS), '--years', String(YEARS), '--particles', String(PARTICLES)];
    if (tuningArg) args.push('--tuning', tuningArg);
    if (NO_EVENTS) args.push('--no-events');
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
        process.stdout.write(`\r已完成 ${results.length}/${jobsTotal} 条`);
      }
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`子进程 ${seed}:${from}:${to} 退出码 ${code}`))));
  });
  const lane = async (): Promise<void> => {
    while (next < slices.length) {
      const [seed, from, to] = slices[next++];
      await runOne(seed, from, to);
    }
  };
  await Promise.all(Array.from({ length: Math.min(procs, slices.length) }, lane));
  process.stdout.write('\n');
  results.sort((a, b) => a.seed - b.seed || a.index - b.index);
  return results;
}

function readSaved(files: string): WorldRec[] {
  const out: WorldRec[] = [];
  for (const f of files.split(',')) for (const line of readFileSync(f, 'utf8').split('\n')) if (line.trim()) out.push(JSON.parse(line, reviver) as WorldRec);
  out.sort((a, b) => a.seed - b.seed || a.index - b.index);
  return out;
}

// ---- 统计工具

function ksUniform(xs: readonly number[]): number {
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

/** Binomial(n, p) 下 k 的双侧 p 值：2 × min(P(X ≤ k), P(X ≥ k))，不超过 1。 */
function binomTwoSided(n: number, k: number, p: number): number {
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === n ? 1 : 0;
  const pmf = (j: number): number => Math.exp(lnChoose(n, j) + j * Math.log(p) + (n - j) * Math.log(1 - p));
  let lo = 0, hi = 0;
  for (let j = 0; j <= k; j++) lo += pmf(j);
  for (let j = k; j <= n; j++) hi += pmf(j);
  return Math.min(1, 2 * Math.min(lo, hi));
}

const pct = (x: number, d = 1): string => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : '—');

function label(k: string): string {
  return PRIORS.find((s) => s.key === k)?.label ?? `${PANEL_MILESTONE_NAMES[k as keyof typeof PANEL_MILESTONE_NAMES] ?? k}的年份`;
}

/** 一条世界线某一年的覆盖比例（不含已知量）。 */
function worldCoverage(w: WorldRec, y: number): number {
  let h = 0, c = 0;
  for (const k of w.years[y - 1].keys) if (!k.known) { c++; if (k.hit) h++; }
  return c > 0 ? h / c : NaN;
}

async function main(): Promise<void> {
  const t0 = performance.now();
  const results = inArg ? readSaved(inArg) : await compute();
  if (outArg && !inArg) writeFileSync(outArg, results.map((r) => JSON.stringify(r, replacer)).join('\n') + '\n');
  if (results.length === 0) { console.log('没有结果'); process.exit(1); }
  const nY = Math.min(...results.map((r) => r.years.length));
  const n = results.length;
  const fails: string[] = [];
  const wall = (performance.now() - t0) / 1000;

  // ---- 计算量
  const last = (r: WorldRec): SignalPanelStats => r.years[nY - 1].stats;
  const meanOf = (f: (r: WorldRec) => number): number => results.reduce((s, r) => s + f(r), 0) / n;
  const weeks = meanOf((r) => last(r).simulatedWeeks);
  const seedsIn = [...new Set(results.map((r) => r.seed))];
  const base = seedsIn.every((s) => BASELINE_WEEKS[s] !== undefined) ? meanOf((r) => BASELINE_WEEKS[r.seed]) : NaN;
  const sumStats = (k: keyof SignalPanelStats): number => results.reduce((s, r) => s + last(r)[k], 0);
  console.log(`\n世界线 ${n} 条（种子 ${seedsIn.join('、')}），${nY} 年${inArg ? `（读自 ${inArg}）` : `，用时 ${wall.toFixed(0)} 秒`}`);
  console.log(`计算量：每条世界线 ${nY} 年推进世界层 ${(weeks / 1e6).toFixed(2)} 百万周`
    + (Number.isFinite(base) && nY === DEFAULT_YEARS ? `（修复前同种子 ${(base / 1e6).toFixed(2)} 百万周，倍数 ${(weeks / base).toFixed(2)}）` : '')
    + `；单条 CPU ${meanOf((r) => r.secs).toFixed(1)} 秒（参考）`);
  console.log(`  每组回火 ${(sumStats('temperSteps') / Math.max(1, sumStats('groups'))).toFixed(2)} 步；MH 提议 ${(sumStats('proposals') / n).toFixed(0)} 次/条，`
    + `接受率 ${pct(sumStats('accepted') / Math.max(1, sumStats('proposals')))}，提前拒绝 ${pct(sumStats('earlyRejected') / Math.max(1, sumStats('proposals')))}；`
    + `撞墙脊移动接受率 ${pct(sumStats('freeAccepted') / Math.max(1, sumStats('freeProposals')))}`);
  console.log(`  末年平均有效样本量 ${meanOf((r) => r.years[nY - 1].ess).toFixed(0)} / ${PARTICLES}，不同粒子 ${meanOf((r) => r.years[nY - 1].unique).toFixed(0)}`);

  // ---- 1、2：合计与逐项覆盖率
  const [qLo, qHi] = SIGNAL_PANEL_INTERVAL;
  console.log(`\n${Math.round((qHi - qLo) * 100)}% 区间包住真值的比例（第 ${nY} 年末，合并；已公开的里程碑不计）`);
  console.log('  项       覆盖率   样本  低侧漏/高侧漏  PIT 的 KS');
  let hAll = 0, cAll = 0;
  for (const key of COVERAGE_KEYS) {
    const ks = results.map((r) => r.years[nY - 1].keys.find((k) => k.key === key)).filter((k) => k !== undefined && !k.known);
    const c = ks.length, h = ks.filter((k) => k!.hit).length;
    hAll += h; cAll += c;
    const v = c > 0 ? h / c : NaN;
    const lo = ks.filter((k) => k!.pit < qLo).length, hi = ks.filter((k) => k!.pit > qHi).length;
    const judged = c >= MIN_ITEM_SAMPLES;
    const ok = !judged || (v >= PASS_LO && v <= PASS_HI);
    if (!ok) fails.push(`${key} 的覆盖率 ${pct(v)} 不在 ${pct(PASS_LO, 0)}–${pct(PASS_HI, 0)}`);
    console.log(`  ${key.padEnd(7)} ${pct(v).padStart(6)}${ok ? ' ' : '*'} ${String(c).padStart(5)}  ${String(lo).padStart(5)} / ${String(hi).padEnd(5)}  ${ksUniform(ks.map((k) => k!.pit)).toFixed(3)}  ${label(key)}${judged ? '' : '（样本少，不判定）'}`);
  }
  const overall = cAll > 0 ? hAll / cAll : NaN;
  const okAll = overall >= PASS_LO && overall <= PASS_HI;
  if (!okAll) fails.push(`合计覆盖率 ${pct(overall)} 不在 ${pct(PASS_LO, 0)}–${pct(PASS_HI, 0)}`);
  console.log(`  合计 ${pct(overall)}${okAll ? '' : '*'}（${cAll} 个样本；单项 ${n} 个样本时二项标准误约 ${pct(Math.sqrt(0.8 * 0.2 / n))}）`);

  // ---- 3：逐年
  console.log('\n逐年的合计覆盖率（已公开的里程碑不计）');
  const byYear: number[] = [];
  for (let y = 1; y <= nY; y++) {
    let h = 0, c = 0;
    for (const r of results) for (const k of r.years[y - 1].keys) if (!k.known) { c++; if (k.hit) h++; }
    const v = c > 0 ? h / c : NaN;
    byYear.push(v);
    const ok = v >= PASS_LO && v <= PASS_HI;
    if (!ok) fails.push(`第 ${y} 年末的合计覆盖率 ${pct(v)} 不在 ${pct(PASS_LO, 0)}–${pct(PASS_HI, 0)}`);
    console.log(`  第 ${y} 年末 ${pct(v)}${ok ? '' : '*'}`);
  }
  if (nY >= 2) {
    const d = results.map((r) => worldCoverage(r, nY) - worldCoverage(r, 1)).filter((x) => Number.isFinite(x));
    const md = d.reduce((a, b) => a + b, 0) / d.length;
    const se = Math.sqrt(d.reduce((a, b) => a + (b - md) ** 2, 0) / Math.max(1, d.length - 1) / d.length);
    const decline = md + DECLINE_SE * se < -DECLINE_TOL;
    if (decline) fails.push(`覆盖率随年份下滑：末年比首年低 ${pct(-md)}（标准误 ${pct(se)}），超出容差 ${pct(DECLINE_TOL, 0)} 有 ${DECLINE_SE} 个标准误以上`);
    console.log(`  末年 − 首年（按世界线配对）${md >= 0 ? '+' : ''}${pct(md)}，标准误 ${pct(se)}：${decline ? '下滑*' : '没有判为下滑'}`
      + `（判据：md + ${DECLINE_SE}·标准误 < −${pct(DECLINE_TOL, 0)} 判下滑）`);
  }

  // ---- 4：秩检验
  const crit = KS_C05 / Math.sqrt(n);
  console.log(`\n真参数的秩（均匀时 KS 小于 5% 临界值 ${crit.toFixed(3)}；均值 0.5，>0.9 的比例 10%）`);
  for (let y = 1; y <= nY; y++) {
    const ll = results.map((r) => r.years[y - 1].rankLL), lp = results.map((r) => r.years[y - 1].rankLP);
    const ksLL = ksUniform(ll), ksLP = ksUniform(lp);
    const mean = (a: number[]): number => a.reduce((s, x) => s + x, 0) / a.length;
    const frac = (a: number[]): string => pct(a.filter((x) => x > 0.9).length / a.length, 0);
    const judged = y === nY;
    if (judged && !(ksLL < crit)) fails.push(`第 ${y} 年末似然秩的 KS ${ksLL.toFixed(3)} ≥ ${crit.toFixed(3)}`);
    if (judged && !(ksLP < crit)) fails.push(`第 ${y} 年末后验密度秩的 KS ${ksLP.toFixed(3)} ≥ ${crit.toFixed(3)}`);
    console.log(`  第 ${y} 年末  似然秩：均值 ${mean(ll).toFixed(3)}，KS ${ksLL.toFixed(3)}${judged && !(ksLL < crit) ? '*' : ''}，>0.9 ${frac(ll)}`
      + `｜后验密度秩：均值 ${mean(lp).toFixed(3)}，KS ${ksLP.toFixed(3)}${judged && !(ksLP < crit) ? '*' : ''}，>0.9 ${frac(lp)}${judged ? '' : '（只列出）'}`);
  }

  // ---- 5：开关的可靠性
  const sw: { key: 'pStall' | 'pWinter' | 'pGov'; name: string; truth: (r: WorldRec) => boolean }[] = [
    { key: 'pStall', name: '撞墙', truth: (r) => r.truth.stall !== 1 },
    { key: 'pWinter', name: '投资寒冬', truth: (r) => r.truth.winter },
    { key: 'pGov', name: '监管减速', truth: (r) => r.truth.gov },
  ];
  interface Bin { name: string; lo: number; hi: number; n: number; k: number; pMean: number; pv: number }
  const tables: { name: string; bins: Bin[]; total: { n: number; k: number; pSum: number; pv: number } }[] = [];
  let tests = 0;
  for (const s of sw) {
    const bins: Bin[] = [];
    for (let b = 0; b + 1 < PROB_BINS.length; b++) {
      const lo = PROB_BINS[b], hi = PROB_BINS[b + 1];
      const inBin = results.filter((r) => { const p = r.years[nY - 1][s.key]; return p >= lo && (p < hi || (hi === 1 && p <= 1)); });
      if (inBin.length === 0) continue;
      const k = inBin.filter(s.truth).length;
      const pMean = inBin.reduce((a, r) => a + r.years[nY - 1][s.key], 0) / inBin.length;
      bins.push({ name: s.name, lo, hi, n: inBin.length, k, pMean, pv: binomTwoSided(inBin.length, k, pMean) });
      tests++;
    }
    const k = results.filter(s.truth).length, pSum = results.reduce((a, r) => a + r.years[nY - 1][s.key], 0);
    // 总数检验：真发生的条数与后验概率之和比（正态近似，方差 Σp(1−p)）
    const v = results.reduce((a, r) => { const p = r.years[nY - 1][s.key]; return a + p * (1 - p); }, 0);
    const zt = v > 0 ? (k - pSum) / Math.sqrt(v) : (k === Math.round(pSum) ? 0 : Infinity);
    const pv = Math.min(1, 2 * (1 - normalCdf(Math.abs(zt))));
    tests++;
    tables.push({ name: s.name, bins, total: { n, k, pSum, pv } });
  }
  const alpha = RELIABILITY_ALPHA / Math.max(1, tests);
  console.log(`\n开关的可靠性（第 ${nY} 年末；箱内真发生条数与 Binomial(n, 平均后验概率) 比，双侧 p 值门槛 ${alpha.toExponential(1)} = 0.05 / ${tests} 个检验）`);
  for (const t of tables) {
    console.log(`  ${t.name}：真发生 ${t.total.k} / ${t.total.n}，后验概率之和 ${t.total.pSum.toFixed(1)}，总数检验 p = ${t.total.pv.toFixed(3)}${t.total.pv < alpha ? '*' : ''}`);
    if (t.total.pv < alpha) fails.push(`${t.name}：真发生 ${t.total.k} 条，后验概率之和 ${t.total.pSum.toFixed(1)}（p = ${t.total.pv.toExponential(1)}）`);
    for (const b of t.bins) {
      const bad = b.pv < alpha;
      if (bad) fails.push(`${t.name}：后验概率 ${b.lo}–${b.hi} 的 ${b.n} 条里真发生 ${b.k} 条，平均后验概率 ${b.pMean.toFixed(3)}（p = ${b.pv.toExponential(1)}）`);
      console.log(`    [${String(b.lo).padEnd(4)}, ${String(b.hi).padEnd(4)}) ${String(b.n).padStart(4)} 条  真发生 ${String(b.k).padStart(3)}（${pct(b.k / b.n, 0).padStart(4)}）  平均后验 ${pct(b.pMean, 1).padStart(6)}  p = ${b.pv.toFixed(3)}${bad ? '*' : ''}`);
    }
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

/** 标准正态分布函数（Abramowitz–Stegun 26.2.17，绝对误差 < 7.5e-8；只用于总数检验的 p 值）。下面的系数是这个近似本身的常数。 */
function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-0.5 * x * x);
  const q = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - q : q;
}

// ---- 入口（放在文件末尾：上面的 const 这时都已初始化）
if (workerArg) {
  // 子进程：算 [from, to) 这几条，每条一行 JSON。
  const [seed, from, to] = workerArg.split(':').map(Number);
  coverageCheck(WORLDS, seed, YEARS, {
    from, to, candidates: PARTICLES, tuning, events: !NO_EVENTS, now: () => performance.now(),
    onWorld: (r) => process.stdout.write(JSON.stringify({ ...r, seed }, replacer) + '\n'),
  });
} else {
  await main();
}
