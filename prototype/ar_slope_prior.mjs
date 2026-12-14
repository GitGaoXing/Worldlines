// ar_slope_prior.mjs — 复现世界模型 v1.4 研究自动化斜率 v 的先验推导（只是文档，不改先验里的数）。
// 用法：node prototype/ar_slope_prior.mjs [条数=20000] [种子=20270101]
//
// v 的定义：研究自动化份额 a_R 的 logit 每个量级有效算力 G 涨多少。AR 门槛 G_AR = max(0.3, (logit 0.997 − logit a_R0)/v)·stall。
// 推导：从某个起点（时间跨度 H_起点、当时的份额 a_起点）走到 2027 年初（时间跨度 H0、份额 a_R0），
//   ΔG = log10(H0 / H_起点) / κ，   v = (logit a_R0 − logit a_起点) / ΔG。
// H0、κ、a_R0 照原型的先验逐条抽（sampleParams）；a_起点 按对数均匀抽，它是判断，没有测量。
// 起点的时间跨度取自 src/data/history.ts 的 timeHorizon 序列：
//   GPT-2（2019-02）约 2 秒（二手转述 METR）；GPT-4（0314，2023-03）3.5 分钟（METR TH1.1 修订值）。
// v1.4 的先验（中位 0.95，90% 区间 0.58–1.47，C 级）取自“GPT-4 2023 起算、a_起点 2%–10%”这一行（用户 2026-12-07 定：
// 从 ChatGPT 之后起算）。以后现实同步重估时重跑本脚本；改先验要先改 `WORLD_MODEL.md`，不在这里改。
// 随机流：每条世界线先调一次 sampleParams（推进主发生器，与推演同一口径），再按下表顺序各抽一个均匀数。
import { mulberry32, sampleParams, pct } from './world_v1.mjs';

const logit = (p) => Math.log(p / (1 - p));
const args = process.argv.slice(2);
const N = +(args[0] || 20000), seed = +(args[1] || 20270101);

const STARTS = [
  { name: 'GPT-2 2019-02（2 秒），a_起点 0.5%–3%', H: 2 / 3600, lo: 0.005, hi: 0.03 },
  { name: 'GPT-4 2023-03（3.5 分钟），a_起点 2%–10%（v1.4 采用）', H: 3.5 / 60, lo: 0.02, hi: 0.10 },
  { name: 'GPT-4 2023-03，a_起点 1%–3%', H: 3.5 / 60, lo: 0.01, hi: 0.03 },
  { name: 'GPT-4 2023-03，a_起点 10%–20%', H: 3.5 / 60, lo: 0.10, hi: 0.20 },
];

const rng = mulberry32(seed);
const res = STARTS.map(() => ({ v: [], dG: [] }));
for (let i = 0; i < N; i++) {
  const p = sampleParams(rng, {});
  STARTS.forEach((s, j) => {
    const u = rng();
    const a0 = Math.exp(Math.log(s.lo) + u * (Math.log(s.hi) - Math.log(s.lo)));
    const dG = Math.log10(p.H0 / s.H) / p.kappa;
    res[j].v.push((logit(p.aR0) - logit(a0)) / dG);
    res[j].dG.push(dG);
  });
}

console.log(`v 先验推导（N=${N}，种子 ${seed}）`);
console.log('起点与份额假设'.padEnd(40), 'ΔG p50 | v p5 / p50 / p95');
const f = (x) => x.toFixed(2);
STARTS.forEach((s, j) => {
  const r = res[j];
  console.log(s.name.padEnd(40), f(pct(r.dG, 0.5)), '|', f(pct(r.v, 0.05)), '/', f(pct(r.v, 0.5)), '/', f(pct(r.v, 0.95)));
});
console.log('先验表里的数（v1.4）：中位 0.95，90% 区间 0.58–1.47。上表只用于复核，不自动回写。');
