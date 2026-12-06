// check-signals.ts — M3 验收：信号面板的 80% 区间在抽样世界线上的覆盖率（PLAN「里程碑」M3：要求 70–90%）。
// 对每条按先验抽的“真”世界线，用游戏的读数生成函数（sim/signals.ts，噪声抽 'signals' 流）造若干年的季度读数，
// 再用独立种子的信号面板（forecast/signalPanel.ts）算区间，统计真值落在 80% 区间里的比例：逐参数、逐里程碑、逐年。
// 情景开关（撞墙、寒冬、监管）是 0/1，80% 区间对它没有意义，不计。噪声是现实参数（data/observations.ts 的 SIGNAL_NOISE），
// 不为了过关去调它或先验。
// 用法：npm run check:signals -- [世界线条数，默认 50] [种子，默认 20270101] [年数，默认 4] [--procs 进程数] [--particles 粒子数]
//   [--tuning '{"movesMax":8}']（对照试验用：临时覆盖推断算法的参数，见 signalPanel.ts 的 SignalPanelTuning；验收用默认值）
// 世界线分给几个子进程并行算（每条的种子只由主种子和序号决定，所以并行与否结果相同）。
// 退出码：最后一年的合计覆盖率在 70–90% 之间为 0，否则 1。

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SIGNAL_PANEL_CANDIDATES, SIGNAL_PANEL_INTERVAL } from '../src/data/balance';
import { PRIORS } from '../src/data/priors';
import {
  aggregateCoverage, COVERAGE_KEYS, coverageCheck, PANEL_MILESTONE_NAMES, type CoverageWorld, type SignalPanelTuning,
} from '../src/forecast/signalPanel';

/** 验收的默认设置与门槛（PLAN：50 条抽样世界线，80% 区间的覆盖率 70–90%）。 */
const DEFAULT_WORLDS = 50, DEFAULT_SEED = 20270101, DEFAULT_YEARS = 4;
const PASS_LO = 0.7, PASS_HI = 0.9;

const argv = process.argv.slice(2);
function flag(name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
}
const workerSlice = flag('--worker');
const procsArg = flag('--procs');
const particlesArg = flag('--particles');
const tuningArg = flag('--tuning');
const [worldsArg, seedArg, yearsArg] = argv;
const WORLDS = worldsArg ? Number(worldsArg) : DEFAULT_WORLDS;
const SEED = seedArg ? Number(seedArg) : DEFAULT_SEED;
const YEARS = yearsArg ? Number(yearsArg) : DEFAULT_YEARS;
const PARTICLES = particlesArg ? Number(particlesArg) : SIGNAL_PANEL_CANDIDATES;
const tuning: Partial<SignalPanelTuning> = tuningArg ? (JSON.parse(tuningArg) as Partial<SignalPanelTuning>) : {};

if (workerSlice) {
  // 子进程：算 [from, to) 这几条，每条一行 JSON（附上用时）。
  const [from, to] = workerSlice.split(':').map(Number);
  let t = performance.now();
  coverageCheck(WORLDS, SEED, YEARS, {
    from, to, candidates: PARTICLES, tuning,
    onWorld: (r) => {
      const now = performance.now();
      process.stdout.write(JSON.stringify({ ...r, secs: (now - t) / 1000 }) + '\n');
      t = now;
    },
  });
} else {
  await main();
}

async function main(): Promise<void> {
  const procs = Math.max(1, Math.min(WORLDS, procsArg ? Number(procsArg) : Math.max(1, availableParallelism() - 2)));
  console.log(`信号面板覆盖率：${WORLDS} 条抽样世界线 × ${YEARS} 年季度读数，粒子 ${PARTICLES}，种子 ${SEED}，${procs} 个进程`);
  const t0 = performance.now();
  const self = fileURLToPath(import.meta.url);
  const results: (CoverageWorld & { secs: number })[] = [];
  // 按序号切成连续的几段，每个进程算一段（每条世界线的种子只由主种子和序号决定，怎么切都不影响结果）。
  const jobs: Promise<void>[] = [];
  const per = Math.ceil(WORLDS / procs);
  for (let k = 0; k < procs; k++) {
    const from = k * per, to = Math.min(WORLDS, from + per);
    if (from >= to) continue;
    const args = [...process.execArgv, self, String(WORLDS), String(SEED), String(YEARS), '--worker', `${from}:${to}`, '--particles', String(PARTICLES)];
    if (tuningArg) args.push('--tuning', tuningArg);
    jobs.push(new Promise((resolve, reject) => {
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
          const r = JSON.parse(line) as CoverageWorld & { secs: number };
          results.push(r);
          process.stdout.write(`\r已完成 ${results.length}/${WORLDS} 条`);
        }
      });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`子进程 ${from}:${to} 退出码 ${code}`))));
    }));
  }
  await Promise.all(jobs);
  results.sort((a, b) => a.index - b.index);
  const wall = (performance.now() - t0) / 1000;
  const cpu = results.reduce((s, r) => s + r.secs, 0);
  const res = aggregateCoverage(results, YEARS);
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  const label = (k: string): string =>
    PRIORS.find((s) => s.key === k)?.label ?? `${PANEL_MILESTONE_NAMES[k as keyof typeof PANEL_MILESTONE_NAMES] ?? k}的年份`;
  console.log(`\r用时 ${wall.toFixed(0)} 秒（单条世界线平均 ${(cpu / results.length).toFixed(1)} 秒 CPU：${YEARS * 4} 组读数从头算，含里程碑推算）`);
  console.log(`平均有效样本量 ${res.meanEss.toFixed(0)} / ${PARTICLES}；MH 提议 ${res.stats.proposals}，接受率 ${pct(res.stats.accepted / Math.max(1, res.stats.proposals))}，`
    + `提前拒绝 ${pct(res.stats.earlyRejected / Math.max(1, res.stats.proposals))}；推进世界层 ${(res.stats.simulatedWeeks / 1e6).toFixed(1)} 百万周`);
  const [qLo, qHi] = SIGNAL_PANEL_INTERVAL;
  console.log(`\n${Math.round((qHi - qLo) * 100)}% 区间包住真值的比例（第 ${YEARS} 年末）`);
  for (const k of COVERAGE_KEYS) {
    const v = res.byParam[k] ?? NaN;
    const mark = v >= PASS_LO && v <= PASS_HI ? ' ' : '*';
    console.log(`  ${k.padEnd(7)} ${pct(v).padStart(6)}${mark} ${label(k)}`);
  }
  console.log('\n逐年的合计覆盖率');
  res.byYear.forEach((v, i) => console.log(`  第 ${i + 1} 年末 ${pct(v)}`));
  console.log(`\n合计 ${pct(res.overall)}（${results.length} 条 × ${COVERAGE_KEYS.length} 项；带 * 的单项在 70–90% 之外，单项只有 ${results.length} 个样本，`
    + `二项分布的标准误约 ${pct(Math.sqrt(0.8 * 0.2 / results.length))}）`);
  if (res.overall >= PASS_LO && res.overall <= PASS_HI) {
    console.log(`通过：合计覆盖率在 ${pct(PASS_LO)}–${pct(PASS_HI)} 之间。`);
  } else {
    console.log(`未通过：合计覆盖率不在 ${pct(PASS_LO)}–${pct(PASS_HI)} 之间。`);
    process.exit(1);
  }
}
