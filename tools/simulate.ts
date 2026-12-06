// simulate.ts — 无头平衡模拟（自动玩家）：用 policy.ts 的默认策略把多个种子各跑到阶段门槛，打印阶段用时与节奏读数。
//
// 用法：npm run simulate -- [种子数=20] [起始种子=1] [--line reference|sampled] [--csv 文件] [--to-phase N=2]
//                          [--years 上限年数=12] [--every 天数=28] [--yearly 种子] [--check]
//   --line      世界线：reference（先验中位数，默认；种子只影响游戏层的随机）或 sampled（按种子抽一条世界线）。
//   --to-phase  跑到进入这个阶段为止（2 = 阶段一完成）；到上限年数还没到就记“未到达”。
//   --csv       每个种子每 --every 天一行：seed, date, day, phase, kardashev, compute_w, compute_flops, bottleneck, phase_days。
//   --yearly    打印这个种子的逐年摘要（默认第一个种子）。--check 每天检查不变量（慢）。
// 输出：每个种子一行（阶段一用时 = 游戏日与基础流速下的现实分钟、三项门槛各自达成的日期、各瓶颈类型占的时间比例、
//       决策个数与平均间隔），汇总（中位数、±25% 内的比例、决策密度、瓶颈先后），以及一个种子的逐年摘要。
// 结果是情景，不是预测。runPhase1 也给 tests/pacing.test.ts 用。
// runPhases（M4 地基新增的骨架）：跑到指定阶段，逐阶段记用时（分钟按各阶段自己的流速折算，sim/pacing.ts）、瓶颈和决策；
// 命令行暂时仍走 runPhase1，输出不变（M4 实现包 I 接到 --to-phase 上）。

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BASE_DAYS_PER_MINUTE, DAYS_PER_YEAR, PACING_TARGET_MINUTES, PACING_TOLERANCE, PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS } from '../src/data/balance';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance, type StepContext } from '../src/sim/tick';
import { defaultPolicy, type Policy } from '../src/sim/policy';
import { isoGameDate } from '../src/sim/calendar';
import { analyzeBottleneck, PHASE_WAIT_LABELS } from '../src/sim/bottleneck';
import { playerComputeFlops, playerComputeW, playerKardashev, totalCash } from '../src/sim/derived';
import { ocfPerYear } from '../src/sim/economy';
import { gapOOM } from '../src/sim/research';
import { GROUP_CONSTRAINTS, type GroupConstraint } from '../src/sim/ids';
import { minutesForDays } from '../src/sim/pacing';
import { phaseDurationDays } from '../src/sim/phases';

export type BottleneckKey = GroupConstraint | 'none';
export const BOTTLENECK_KEYS: readonly BottleneckKey[] = [...GROUP_CONSTRAINTS, 'none'];

export interface YearRow {
  year: number;
  cashUsd: number;
  ocfPerYearUsd: number;
  groundW: number;
  orbitalW: number;
  flights: number;
  starlinkSubs: number;
  gapOOM: number;
  topBottleneck: BottleneckKey;
}

export interface Phase1Run {
  seed: number;
  line: 'reference' | 'sampled';
  /** 跑到的阶段（进入了 toPhase 则等于 toPhase）。 */
  reached: boolean;
  /** 阶段一用时，游戏日；没到达为 null。 */
  phaseDays: number | null;
  /** 折合基础流速下的现实分钟。 */
  minutes: number | null;
  /** 三项门槛各自第一次达成的游戏日（没达成为 null）。 */
  thresholdDay: { reflights: number | null; refuels: number | null; orbitalW: number | null };
  /** 阶段一里各瓶颈类型（按 analyzeBottleneck，正在卡的最紧一环；都不卡记 'none'）占的天数。 */
  bottleneckDays: Record<BottleneckKey, number>;
  /** 每种瓶颈第一次出现的游戏日。 */
  bottleneckFirstDay: Record<BottleneckKey, number | null>;
  /** 阶段一里资金“超支”（各线想花的 > 预算能给的，资金利用率 > 1）的天数。 */
  cashOverDays: number;
  /** 阶段一里没有资源在卡的日子，按门槛在等什么（bottleneck.phaseWait）分的天数。 */
  waitDays: Record<string, number>;
  /** 阶段一里回答的决策数。 */
  decisions: number;
  /** 决策平均间隔，现实分钟。 */
  minutesPerDecision: number | null;
  daysStepped: number;
  stoppedBy: string;
  yearly: YearRow[];
  csv: string[];
  final: GameState;
}

export interface RunOptions {
  line?: 'reference' | 'sampled';
  toPhase?: number;
  maxYears?: number;
  policy?: Policy;
  ctx?: StepContext;
  csvEvery?: number;
  /** 只关心用时（测试用）：不记逐年与 CSV。 */
  lean?: boolean;
}

const emptyCounts = (): Record<BottleneckKey, number> => Object.fromEntries(BOTTLENECK_KEYS.map((k) => [k, 0])) as Record<BottleneckKey, number>;
const emptyFirst = (): Record<BottleneckKey, number | null> => Object.fromEntries(BOTTLENECK_KEYS.map((k) => [k, null])) as Record<BottleneckKey, number | null>;

/** 把一个种子跑到 toPhase（或上限年数）。每天推进一次，读瓶颈。 */
export function runPhase1(seed: number, opts: RunOptions = {}): Phase1Run {
  const line = opts.line ?? 'reference';
  const toPhase = opts.toPhase ?? 2;
  const maxDays = Math.round((opts.maxYears ?? 12) * DAYS_PER_YEAR);
  const policy = opts.policy ?? defaultPolicy;
  const ctx = opts.ctx ?? { checkInvariants: false };
  const every = opts.csvEvery ?? 28;
  const s = createInitialState(seed, { worldLine: line });
  const bDays = emptyCounts(), bFirst = emptyFirst();
  const th = { reflights: null as number | null, refuels: null as number | null, orbitalW: null as number | null };
  const yearly: YearRow[] = [];
  const csv: string[] = [];
  let yearCounts = emptyCounts();
  let flightsAtYearStart = 0;
  let stoppedBy = 'days';
  let decisionsAtPhaseEnd: number | null = null;
  let cashOverDays = 0;
  const waitDays: Record<string, number> = {};

  const csvRow = (b: BottleneckKey): void => {
    const pd = s.phase.enteredDay[2] >= 0 ? s.phase.enteredDay[2] - s.phase.enteredDay[1] : '';
    csv.push([seed, isoGameDate(s.day), s.day, s.phase.current, playerKardashev(s).toFixed(4), playerComputeW(s).toExponential(4),
      playerComputeFlops(s).toExponential(4), b, pd].join(','));
  };

  while (s.day < maxDays) {
    const r = advance(s, 1, { policy, ctx });
    if (r.stoppedBy === 'decision' || r.stoppedBy === 'policyError') { stoppedBy = r.stoppedBy; break; }
    const st = s.launch.starship;
    if (th.reflights === null && st.maxShipReflights >= PHASE1_SHIP_REFLIGHTS) th.reflights = s.day;
    if (th.refuels === null && st.refuelsDone >= PHASE1_ORBITAL_REFUELS) th.refuels = s.day;
    if (th.orbitalW === null && s.orbital.metrics.effectiveW >= PHASE1_ORBITAL_COMPUTE_W) th.orbitalW = s.day;
    const a = analyzeBottleneck(s).group;
    const b: BottleneckKey = a.isBinding ? a.binding : 'none';
    if (s.phase.current < toPhase) {
      bDays[b]++;
      if (bFirst[b] === null) bFirst[b] = s.day;
      const fp = s.finance.pressure;
      if (fp.supply > 0 && fp.demand / fp.supply > 1) cashOverDays++;
      if (!a.isBinding) { const k = a.waiting ? a.waiting.key : 'other'; waitDays[k] = (waitDays[k] ?? 0) + 1; }
    }
    if (!opts.lean) {
      yearCounts[b]++;
      if (s.day % every === 0) csvRow(b);
      if (s.day % DAYS_PER_YEAR === 0) {
        let top: BottleneckKey = 'none', n = -1;
        for (const k of BOTTLENECK_KEYS) if (yearCounts[k] > n) { n = yearCounts[k]; top = k; }
        yearly.push({
          year: 2027 + s.day / DAYS_PER_YEAR, cashUsd: totalCash(s), ocfPerYearUsd: ocfPerYear(s, 'spacex') + (s.finance.merged ? ocfPerYear(s, 'tesla') : 0),
          groundW: s.ground.metrics.effectiveW, orbitalW: s.orbital.metrics.effectiveW, flights: st.flightsGame - flightsAtYearStart,
          starlinkSubs: s.companies.starlink.subscribers, gapOOM: gapOOM(s), topBottleneck: top,
        });
        yearCounts = emptyCounts();
        flightsAtYearStart = st.flightsGame;
      }
    }
    if (s.phase.current >= toPhase) {
      if (decisionsAtPhaseEnd === null) decisionsAtPhaseEnd = s.stats.decisionsAnswered;
      stoppedBy = 'phase';
      break;
    }
  }
  const reached = s.phase.current >= toPhase;
  const phaseDays = reached ? s.phase.enteredDay[toPhase] - s.phase.enteredDay[1] : null;
  const minutes = phaseDays === null ? null : phaseDays / BASE_DAYS_PER_MINUTE;
  const decisions = decisionsAtPhaseEnd ?? s.stats.decisionsAnswered;
  const spanDays = phaseDays ?? s.day;
  return {
    seed, line, reached, phaseDays, minutes, thresholdDay: th, bottleneckDays: bDays, bottleneckFirstDay: bFirst, cashOverDays, waitDays,
    decisions, minutesPerDecision: decisions > 0 ? spanDays / BASE_DAYS_PER_MINUTE / decisions : null,
    daysStepped: s.day, stoppedBy, yearly, csv, final: s,
  };
}

/** 阶段一里出现过的瓶颈类型（去掉 'none'），按第一次出现的先后。 */
export function bottleneckOrder(r: Phase1Run): GroupConstraint[] {
  return GROUP_CONSTRAINTS.filter((k) => r.bottleneckFirstDay[k] !== null)
    .sort((a, b) => (r.bottleneckFirstDay[a]! - r.bottleneckFirstDay[b]!));
}

// ============================================================================
// 多阶段（M4 地基：骨架）
// ============================================================================

/** 一个阶段的读数。 */
export interface PhaseRun {
  phase: number;
  /** 进入这个阶段的游戏日。 */
  enteredDay: number;
  /** 这个阶段的用时，游戏日；没走完（到上限年数或停在决策）为 null。 */
  days: number | null;
  /** 折合这个阶段自己的基础流速下的现实分钟（pacing.minutesForDays）；没走完为 null。 */
  minutes: number | null;
  /** 这个阶段里各瓶颈类型占的天数（与 runPhase1 同一个记法：按推进后所在的阶段记，跨进 toPhase 的那天不记）。 */
  bottleneckDays: Record<BottleneckKey, number>;
  /** 这个阶段里回答的决策数。 */
  decisions: number;
  /** 决策平均间隔，现实分钟（没走完的阶段按已经走的天数算）。 */
  minutesPerDecision: number | null;
}

export interface PhasesRun {
  seed: number;
  line: 'reference' | 'sampled';
  /** 跑到的阶段（s.phase.current）。 */
  reachedPhase: number;
  /** 阶段一到 min(跑到的阶段, toPhase − 1) 逐阶段的读数（最后一个可能没走完）。 */
  phases: PhaseRun[];
  daysStepped: number;
  stoppedBy: string;
  final: GameState;
}

/**
 * 把一个种子跑到进入 toPhase（或上限年数），逐阶段记用时、瓶颈和决策。阶段一的用时、分钟、决策数与 runPhase1 相同
 * （阶段一的流速倍数是 1）。不记逐年摘要和 CSV（骨架；M4 实现包 I 按需要补）。
 */
export function runPhases(seed: number, opts: RunOptions = {}): PhasesRun {
  const line = opts.line ?? 'reference';
  const toPhase = opts.toPhase ?? 2;
  const maxDays = Math.round((opts.maxYears ?? 12) * DAYS_PER_YEAR);
  const policy = opts.policy ?? defaultPolicy;
  const ctx = opts.ctx ?? { checkInvariants: false };
  const s = createInitialState(seed, { worldLine: line });
  const bDays: Record<number, Record<BottleneckKey, number>> = {};
  const decisionsAtEnd: Record<number, number> = {};
  let stoppedBy = 'days';
  while (s.day < maxDays && s.phase.current < toPhase) {
    const before = s.phase.current;
    const r = advance(s, 1, { policy, ctx });
    if (r.stoppedBy === 'decision' || r.stoppedBy === 'policyError') { stoppedBy = r.stoppedBy; break; }
    if (s.phase.current !== before) decisionsAtEnd[before] = s.stats.decisionsAnswered;
    if (s.phase.current >= toPhase) { stoppedBy = 'phase'; break; }
    const a = analyzeBottleneck(s).group;
    const counts = bDays[s.phase.current] ?? (bDays[s.phase.current] = emptyCounts());
    counts[a.isBinding ? a.binding : 'none']++;
  }
  const phases: PhaseRun[] = [];
  const last = Math.min(s.phase.current, toPhase - 1);
  let prevDecisions = 0;
  for (let p = 1; p <= last; p++) {
    const enteredDay = s.phase.enteredDay[p];
    const days = phaseDurationDays(s, p);
    const decEnd = decisionsAtEnd[p] ?? s.stats.decisionsAnswered;
    const decisions = decEnd - prevDecisions;
    prevDecisions = decEnd;
    const span = days ?? s.day - enteredDay;
    phases.push({
      phase: p, enteredDay, days, minutes: days === null ? null : minutesForDays(days, p), bottleneckDays: bDays[p] ?? emptyCounts(),
      decisions, minutesPerDecision: decisions > 0 ? minutesForDays(span, p) / decisions : null,
    });
  }
  return { seed, line, reachedPhase: s.phase.current, phases, daysStepped: s.day, stoppedBy, final: s };
}

// ============================================================================
// 命令行
// ============================================================================

const LABEL: Record<BottleneckKey, string> = { cash: '资金', chips: '芯片', power: '电力', launch: '发射', labour: '人手', none: '无' };
const pct = (x: number): string => `${Math.round(x * 100)}%`;
const dayText = (d: number | null): string => (d === null ? '—' : isoGameDate(d).slice(0, 7));
const quantile = (xs: number[], q: number): number => {
  const a = xs.slice().sort((x, y) => x - y);
  if (a.length === 0) return NaN;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
};

function main(): void {
  const args = process.argv.slice(2);
  const valued = new Set(['--csv', '--every', '--line', '--to-phase', '--years', '--yearly']);
  const flagVal = (name: string): string | null => { const i = args.indexOf(name); return i >= 0 && i + 1 < args.length ? args[i + 1] : null; };
  const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && valued.has(args[i - 1])));
  const n = +(pos[0] ?? 20);
  const seed0 = +(pos[1] ?? 1);
  const lineArg = flagVal('--line') ?? 'reference';
  if (lineArg !== 'reference' && lineArg !== 'sampled') throw new Error('--line 只能是 reference 或 sampled');
  const line = lineArg;
  const toPhase = +(flagVal('--to-phase') ?? 2);
  const maxYears = +(flagVal('--years') ?? 12);
  const every = +(flagVal('--every') ?? 28);
  const csvPath = flagVal('--csv');
  const yearlySeed = flagVal('--yearly') !== null ? +flagVal('--yearly')! : seed0;
  const ctx: StepContext = { checkInvariants: args.includes('--check') };
  const [tLo, tHi] = PACING_TARGET_MINUTES[toPhase - 2];
  const tMid = (tLo + tHi) / 2, bandLo = tLo * (1 - PACING_TOLERANCE), bandHi = tHi * (1 + PACING_TOLERANCE);

  console.log(`自动玩家：${line === 'reference' ? '参考' : '抽样'}世界线，种子 ${seed0}–${seed0 + n - 1}，跑到阶段${toPhase}（上限 ${maxYears} 年）`);
  console.log(`目标 ${tLo}–${tHi} 分钟（±25%：${bandLo.toFixed(2)}–${bandHi.toFixed(2)}）；1 分钟 = ${BASE_DAYS_PER_MINUTE.toFixed(2)} 游戏日\n`);
  console.log('种子      用时(日)  分钟   复飞≥10  加注    在轨1GW   决策  分钟/个  瓶颈占时（先后）');
  const runs: Phase1Run[] = [];
  const csv: string[] = ['seed,date,day,phase,kardashev,compute_w,compute_flops,bottleneck,phase_days'];
  const t0 = performance.now();
  for (let k = 0; k < n; k++) {
    const r = runPhase1(seed0 + k, { line, toPhase, maxYears, ctx, csvEvery: every });
    runs.push(r);
    csv.push(...r.csv);
    const span = Math.max(1, BOTTLENECK_KEYS.reduce((a, b) => a + r.bottleneckDays[b], 0));
    const order = bottleneckOrder(r);
    const shares = order.map((b) => `${LABEL[b]}${pct(r.bottleneckDays[b] / span)}`).join(' → ');
    const none = r.bottleneckDays.none > 0 ? `；无 ${pct(r.bottleneckDays.none / span)}` : '';
    console.log(
      String(r.seed).padEnd(9), String(r.phaseDays ?? '未到达').padStart(7), (r.minutes === null ? '—' : r.minutes.toFixed(1)).padStart(6),
      dayText(r.thresholdDay.reflights).padStart(9), dayText(r.thresholdDay.refuels).padStart(8), dayText(r.thresholdDay.orbitalW).padStart(9),
      String(r.decisions).padStart(5), (r.minutesPerDecision === null ? '—' : r.minutesPerDecision.toFixed(2)).padStart(7), ' ', shares + none,
      r.stoppedBy === 'decision' || r.stoppedBy === 'policyError' ? `（停在 ${r.stoppedBy}）` : '',
    );
  }
  const ms = (performance.now() - t0) / n;

  const mins = runs.filter((r) => r.minutes !== null).map((r) => r.minutes!);
  const inBand = runs.filter((r) => r.minutes !== null && r.minutes >= bandLo && r.minutes <= bandHi).length;
  const inTarget = runs.filter((r) => r.minutes !== null && r.minutes >= tLo && r.minutes <= tHi).length;
  const dens = runs.filter((r) => r.minutesPerDecision !== null).map((r) => r.minutesPerDecision!);
  const types = runs.map((r) => bottleneckOrder(r).length);
  const cashFirst = runs.filter((r) => {
    const c = r.bottleneckFirstDay.cash, p = r.bottleneckFirstDay.power;
    return c !== null && (p === null || c <= p);
  }).length;
  const cashThenPower = runs.filter((r) => {
    const c = r.bottleneckFirstDay.cash, p = r.bottleneckFirstDay.power;
    return c !== null && p !== null && c < p;
  }).length;
  const totalDays = emptyCounts();
  for (const r of runs) for (const k of BOTTLENECK_KEYS) totalDays[k] += r.bottleneckDays[k];
  const allDays = Math.max(1, BOTTLENECK_KEYS.reduce((a, b) => a + totalDays[b], 0));

  console.log(`\n汇总（${runs.length} 个种子，每个种子 ${ms.toFixed(0)} 毫秒）`);
  console.log(`  到达阶段${toPhase}：${mins.length}/${runs.length}`);
  if (mins.length > 0) {
    console.log(`  用时（分钟）：中位 ${quantile(mins, 0.5).toFixed(1)}，P10 ${quantile(mins, 0.1).toFixed(1)}，P90 ${quantile(mins, 0.9).toFixed(1)}，最短 ${Math.min(...mins).toFixed(1)}，最长 ${Math.max(...mins).toFixed(1)}；目标中点 ${tMid}`);
    console.log(`  落在目标 ${tLo}–${tHi} 内：${inTarget}/${runs.length}；落在 ±25% 内：${inBand}/${runs.length}（${pct(inBand / runs.length)}）`);
    console.log(`  用时 / 目标中点：0.6–1.6 倍之间 ${runs.filter((r) => r.minutes !== null && r.minutes / tMid >= 0.6 && r.minutes / tMid <= 1.6).length}/${runs.length}`);
  }
  if (dens.length > 0) console.log(`  决策密度：平均每 ${(dens.reduce((a, b) => a + b, 0) / dens.length).toFixed(2)} 分钟一个（范围 ${Math.min(...dens).toFixed(2)}–${Math.max(...dens).toFixed(2)}）`);
  console.log(`  瓶颈类型数（阶段内出现过的）：最少 ${Math.min(...types)}，最多 ${Math.max(...types)}；资金先于电力出现：${cashFirst}/${runs.length}，资金之后出现电力：${cashThenPower}/${runs.length}`);
  const overDays = runs.reduce((a, r) => a + r.cashOverDays, 0);
  console.log(`  资金超支（想花的 > 预算能给的）占阶段内时间：${pct(overDays / allDays)}`);
  const wd: Record<string, number> = {};
  for (const r of runs) for (const [k, d] of Object.entries(r.waitDays)) wd[k] = (wd[k] ?? 0) + d;
  const WL: Record<string, string> = { ...PHASE_WAIT_LABELS, other: '其他' };
  console.log(`  没有资源在卡时门槛在等：${Object.entries(wd).sort((x, y) => y[1] - x[1]).map(([k, d]) => `${WL[k] ?? k} ${pct(d / allDays)}`).join('，') || '—'}`);
  console.log(`  瓶颈占时合计：${BOTTLENECK_KEYS.filter((k) => totalDays[k] > 0).map((k) => `${LABEL[k]} ${pct(totalDays[k] / allDays)}`).join('，')}`);

  const yr = runs.find((r) => r.seed === yearlySeed) ?? runs[0];
  if (yr && yr.yearly.length > 0) {
    console.log(`\n逐年摘要（种子 ${yr.seed}；年初读数，飞行与瓶颈是上一年的）`);
    console.log('年份   现金(亿)  经营现金流(亿/年)  地面GW  在轨GW  飞行  Starlink(万户)  Grok差距  主瓶颈');
    for (const y of yr.yearly) {
      console.log(
        String(Math.round(y.year)).padEnd(6), (y.cashUsd / 1e8).toFixed(0).padStart(8), (y.ocfPerYearUsd / 1e8).toFixed(0).padStart(14),
        (y.groundW / 1e9).toFixed(2).padStart(9), (y.orbitalW / 1e9).toFixed(3).padStart(7), String(y.flights).padStart(5),
        (y.starlinkSubs / 1e4).toFixed(0).padStart(12), y.gapOOM.toFixed(2).padStart(10), '  ' + LABEL[y.topBottleneck],
      );
    }
    const f = yr.final;
    console.log(`  结束：${isoGameDate(f.day)}，现金 ${(totalCash(f) / 1e8).toFixed(0)} 亿，地面 ${(f.ground.metrics.effectiveW / 1e9).toFixed(2)} GW，在轨 ${(f.orbital.metrics.effectiveW / 1e9).toFixed(3)} GW，发射台 ${f.launch.starship.pads}，产线 ${Math.round(f.orbital.lineCapacityPerYear)} 颗/年`);
  }
  if (csvPath) { writeFileSync(csvPath, csv.join('\n') + '\n'); console.log(`\nCSV 写到 ${csvPath}（${csv.length - 1} 行）`); }
  console.log('\n（推演结果是情景分布，不是预测。）');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
