// simulate.ts — 无头平衡模拟（自动玩家）：用 policy.ts 的默认策略跑一局，输出 CSV 和阶段用时。
// 用法：npm run simulate -- [种子=20270101] [年数=10] [--sampled] [--csv 文件] [--every 天数=28] [--check]
//   默认用参考世界线（先验中位数）；--sampled 改为按种子抽一条世界线。--check 每天检查不变量（慢）。
// 输出：每 --every 天一行（日期、阶段、现金、算力、瓶颈、卡尔达舍夫指数），末尾是阶段用时（换算成基础流速下的分钟）
// 和每个游戏日的耗时（微秒）。结果只是情景，不是预测。

import { writeFileSync } from 'node:fs';
import { BASE_DAYS_PER_MINUTE, DAYS_PER_YEAR, PACING_TARGET_MINUTES, PHASE_SPEED_FACTOR } from '../src/data/balance';
import { createInitialState } from '../src/sim/state';
import { advance, type StepContext } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { isoGameDate } from '../src/sim/calendar';
import { analyzeBottleneck } from '../src/sim/bottleneck';
import { playerComputeFlops, playerComputeW, playerKardashev, totalCash } from '../src/sim/derived';
import { phaseDurationDays, PHASE_LABELS } from '../src/sim/phases';
import type { ActionLogEntry } from '../src/sim/actions';

const args = process.argv.slice(2);
const flagVal = (name: string): string | null => { const i = args.indexOf(name); return i >= 0 && i + 1 < args.length ? args[i + 1] : null; };
const valued = new Set(['--csv', '--every']);
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && valued.has(args[i - 1])));
const seed = +(pos[0] ?? 20270101);
const years = +(pos[1] ?? 10);
const every = +(flagVal('--every') ?? 28);
const csvPath = flagVal('--csv');
const sampled = args.includes('--sampled');
const ctx: StepContext = { checkInvariants: args.includes('--check') };

const s = createInitialState(seed, { worldLine: sampled ? 'sampled' : 'reference' });
const totalDays = Math.round(years * DAYS_PER_YEAR);
const log: ActionLogEntry[] = [];
const rows: string[] = ['date,day,phase,cash_usd,compute_w,compute_flops,bottleneck,kardashev'];
const row = (): string => {
  const b = analyzeBottleneck(s).group;
  return [isoGameDate(s.day), s.day, s.phase.current, totalCash(s).toExponential(4), playerComputeW(s).toExponential(4),
    playerComputeFlops(s).toExponential(4), b.isBinding ? b.binding : 'none', playerKardashev(s).toFixed(4)].join(',');
};
rows.push(row());

let stepped = 0;
let stepMs = 0;
while (stepped < totalDays) {
  const chunk = Math.min(every, totalDays - stepped);
  const t0 = performance.now();
  const r = advance(s, chunk, { policy: defaultPolicy, log, ctx });
  stepMs += performance.now() - t0;
  stepped += r.daysStepped;
  rows.push(row());
  if (r.stoppedBy === 'decision' || r.stoppedBy === 'policyError') {
    console.error(`在第 ${s.day} 天停下：${r.stoppedBy}${r.rejected ? `（${r.rejected.result.ok ? '' : r.rejected.result.message}）` : ''}`);
    break;
  }
}

const csv = rows.join('\n') + '\n';
if (csvPath) writeFileSync(csvPath, csv);
else console.log(csv.split('\n').filter((_, i) => i === 0 || i % 13 === 1).join('\n'));

console.log(`\n种子 ${seed}，${sampled ? '抽样' : '参考'}世界线，推进 ${stepped} 天（到 ${isoGameDate(s.day)}），应用行动 ${log.length} 个`);
console.log('阶段用时（基础流速下的分钟；目标区间）:');
for (let p = 1; p <= 6; p++) {
  const d = phaseDurationDays(s, p);
  const target = PACING_TARGET_MINUTES[p - 1];
  const minutes = d === null ? null : d / (BASE_DAYS_PER_MINUTE * PHASE_SPEED_FACTOR[p - 1]);
  const status = s.phase.enteredDay[p] < 0 ? '未到达' : d === null ? '进行中' : `${(d / DAYS_PER_YEAR).toFixed(2)} 年 = ${minutes!.toFixed(1)} 分钟`;
  console.log(`  阶段${p} ${PHASE_LABELS[p]}：${status}（目标 ${target[0]}–${target[1]} 分钟）`);
}
console.log(`每个游戏日耗时：${((stepMs * 1000) / Math.max(1, stepped)).toFixed(2)} 微秒${ctx.checkInvariants ? '（含不变量检查）' : ''}`);
