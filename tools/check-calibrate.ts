// check-calibrate.ts — M1 验收：calibrate.ts 的硬分组复现「路标」第二张表
// （“2027 年的读数 → 占世界线 / AR 在 2030 年前的概率 / AR 中位 / 认知工作过半已替代的中位”）。
// 参照（v1）：不再是 WORLD_MODEL.md 里的数（那是 v0 算的），而是原型自己算的同一张表——prototype/forecast_v1.json 的 signpostTable，
// 由 node prototype/world_v1.mjs 5000 20270101 --json prototype/forecast_v1.json 生成，与 calibrate.ts 互相独立。
// N = 5000，种子 20270101，tEnd = 2200。份额或概率差超过 0.05 个百分点、中位差超过 0.005 年即非零退出
// （参照 JSON 里份额舍入到 4 位小数、年份到 3 位；两边的中位数插值算法不同，只在末位上可能有差别）。
// 另外打印（仅供参考）：经由轨迹网格 + predict 算的同一张表，以及软似然版本。
// 用法：npm run check:calibrate

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { calibrate, conditionWeights, predict, type Observation } from '../src/forecast/calibrate';
import { runEnsemble, type Ensemble } from '../src/forecast/ensemble';
import {
  DAYS_PER_YEAR, SIGNPOST_TABLE_AR_BY, SIGNPOST_TABLE_DBL_FAST, SIGNPOST_TABLE_DBL_SLOW, SIGNPOST_TABLE_GROUPS, SIGNPOST_TABLE_H_HIGH,
  SIGNPOST_TABLE_H_LOW, type ForecastJson,
} from '../src/forecast/montecarlo';
import { milestoneQuantiles } from '../src/forecast/summary';
import { weightedShare } from '../src/forecast/stats';
import { HYPOTHETICAL_READINGS } from '../src/data/observations';

const N = 5000, SEED = 20270101, T_END = 2200;
/** 容差：份额与概率 0.05 个百分点，中位 0.005 年（见文件头）。 */
const TOL_SHARE = 0.0005, TOL_YEAR = 0.005;
/** 表里的分组门槛（与 montecarlo.ts、原型相同）。 */
const DBL_FAST = SIGNPOST_TABLE_DBL_FAST, DBL_SLOW = SIGNPOST_TABLE_DBL_SLOW, H_HIGH = SIGNPOST_TABLE_H_HIGH, H_LOW = SIGNPOST_TABLE_H_LOW;
/** “AR 在 2030 年前”。 */
const AR_BY = SIGNPOST_TABLE_AR_BY;

/** 原型的数（prototype/forecast_v1.json 的 signpostTable）：[分组, 占世界线, AR 在 2030 年前的概率, AR 中位, COG50 中位]；中位 null（未到达）记作 NaN。 */
const protoPath = fileURLToPath(new URL('../prototype/forecast_v1.json', import.meta.url));
const protoTable = (JSON.parse(readFileSync(protoPath, 'utf8')) as ForecastJson).signpostTable;
const DOC: readonly [string, number, number, number, number][] = SIGNPOST_TABLE_GROUPS.map((name) => {
  const r = protoTable[name];
  if (!r) throw new Error(`prototype/forecast_v1.json 缺少分组 ${name}`);
  return [name, r.share, r.pARbefore2030, r.arMedian ?? NaN, r.cog50Median ?? NaN];
});
const sameYear = (a: number, b: number): boolean => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= TOL_YEAR;

const t0 = performance.now();
const ens = runEnsemble(N, SEED, { tEnd: T_END });
console.log(`N=${N} seed=${SEED} tEnd=${T_END}  推演用时 ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// ---- 两种读法：原型的快照（G2028），以及轨迹网格 + predict
const P = ens.params, S = ens.snapshots;
const dblSnap = new Float64Array(N), hSnap = new Float64Array(N);
for (let i = 0; i < N; i++) {
  dblSnap[i] = (DAYS_PER_YEAR * Math.log10(2)) / (P.kappa[i] * S.G2028[i]);
  hSnap[i] = P.H0[i] * Math.pow(10, P.kappa[i] * S.G2028[i]);
}
const base = { id: 'x', value: 1, distribution: 'lognormal', role: 'hypothetical', label: '', source: '', asOf: '' } as const;
const dblGrid = predict(ens, { ...base, quantity: 'horizonDoublingDays', tStart: 2027, t: 2028 });
const hGrid = predict(ens, { ...base, quantity: 'horizonHours', t: 2028 });

type Row = [share: number, pAR: number, arMed: number, cogMed: number];
function row(e: Ensemble, w: Float64Array): Row {
  let s = 0;
  for (let i = 0; i < e.n; i++) s += w[i];
  const ar = e.milestones.AR;
  return [
    s / e.n,
    weightedShare(e.n, w, (i) => ar[i] === ar[i] && ar[i] < AR_BY),
    milestoneQuantiles(e, 'AR', w, [0.5])[0],
    milestoneQuantiles(e, 'COG50', w, [0.5])[0],
  ];
}
function table(dbl: Float64Array, h: Float64Array): Row[] {
  const preds: ((i: number) => boolean)[] = [
    () => true,
    (i) => dbl[i] < DBL_FAST,
    (i) => dbl[i] >= DBL_FAST && dbl[i] <= DBL_SLOW,
    (i) => dbl[i] > DBL_SLOW,
    (i) => h[i] > H_HIGH,
    (i) => h[i] < H_LOW,
  ];
  return preds.map((f) => row(ens, conditionWeights(ens, (i) => f(i))));
}

const pctS = (x: number): string => `${(x * 100).toFixed(1)}%`.padStart(6);
const yr = (x: number): string => (Number.isNaN(x) ? '之后' : x.toFixed(2)).padStart(7);
const snap = table(dblSnap, hSnap);
const failures: string[] = [];
console.log('\n快照读数（原型口径：翻倍天数 = 365·log10(2)/(κ·G2028)，年底时间跨度 = H0·10^(κ·G2028)）  calibrate.ts / 原型');
console.log('读数                         占世界线          AR<2030 概率      AR 中位            COG50 中位');
DOC.forEach(([name, ds, dp, da, dc], r) => {
  const [ms, mp, ma, mc] = snap[r];
  const flag = (bad: boolean, what: string): string => { if (bad) failures.push(`${name}：${what}`); return bad ? '*' : ' '; };
  const f1 = flag(Math.abs(ms - ds) > TOL_SHARE, `占世界线 ${pctS(ms).trim()}，原型 ${pctS(ds).trim()}`);
  const f2 = flag(Math.abs(mp - dp) > TOL_SHARE, `AR<2030 ${pctS(mp).trim()}，原型 ${pctS(dp).trim()}`);
  const f3 = flag(!sameYear(ma, da), `AR 中位 ${yr(ma).trim()}，原型 ${yr(da).trim()}`);
  const f4 = flag(!sameYear(mc, dc), `COG50 中位 ${yr(mc).trim()}，原型 ${yr(dc).trim()}`);
  console.log(`${name.padEnd(22)} ${pctS(ms)} / ${pctS(ds)}${f1}  ${pctS(mp)} / ${pctS(dp)}${f2}  ${yr(ma)} / ${yr(da)}${f3}  ${yr(mc)} / ${yr(dc)}${f4}`);
});

const grid = table(dblGrid, hGrid);
console.log('\n仅供参考：同一张表经由轨迹网格 + predict（窗口 2027.0–2028.0）  网格 / 快照');
DOC.forEach(([name], r) => {
  const g = grid[r], s = snap[r];
  console.log(`${name.padEnd(22)} ${pctS(g[0])} / ${pctS(s[0])}   ${pctS(g[1])} / ${pctS(s[1])}   ${yr(g[2])} / ${yr(s[2])}   ${yr(g[3])} / ${yr(s[3])}`);
});
let maxRelDbl = 0, maxRelH = 0;
for (let i = 0; i < N; i++) {
  maxRelDbl = Math.max(maxRelDbl, Math.abs(dblGrid[i] / dblSnap[i] - 1));
  maxRelH = Math.max(maxRelH, Math.abs(hGrid[i] / hSnap[i] - 1));
}
console.log(`逐条比较：翻倍天数最大相对差 ${(maxRelDbl * 100).toFixed(3)}%，年底时间跨度最大相对差 ${(maxRelH * 100).toFixed(3)}%`);

// ---- 软似然：把假设读数当观测
console.log('\n仅供参考：软似然（两段式对数正态，按 95% 区间）');
console.log('观测                                                   ESS      AR<2030 概率   AR 中位   COG50 中位');
const prior = row(ens, new Float64Array(N).fill(1));
console.log(`${'先验'.padEnd(50)} ${String(N).padStart(7)}   ${pctS(prior[1])}       ${yr(prior[2])}  ${yr(prior[3])}`);
const soft: Observation[] = HYPOTHETICAL_READINGS.filter((o) => o.id === 'hyp-doubling-2027-110' || o.id === 'hyp-doubling-2027-50');
for (const obs of soft) {
  const res = calibrate(ens, [obs]);
  const r = row(ens, res.weights.map((x) => x * N));
  const ci = obs.ci95 ? `${obs.ci95[0]}–${obs.ci95[1]}` : '';
  const name = `2027 年翻倍时间 = ${obs.value} 天（95% ${ci}）`;
  console.log(`${name.padEnd(46)} ${res.ess.toFixed(0).padStart(7)}${res.lowEss ? '!' : ' '}  ${pctS(r[1])}       ${yr(r[2])}  ${yr(r[3])}`);
}

if (failures.length) {
  console.log(`\n${failures.length} 处超出容差（份额与概率 ±0.05 个百分点，中位 ±0.005 年）：`);
  for (const f of failures) console.log('  ' + f);
  process.exit(1);
}
console.log('\n与原型 prototype/forecast_v1.json 的路标分组表一致（份额与概率 ±0.05 个百分点，中位 ±0.005 年）。');
