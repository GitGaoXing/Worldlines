// playtime.ts — 玩家用时模型（设计 14.2；M5 验收②“第二条世界线的用时是第一次的 40–60%”；包 I5b）。
//
// 用法：npm run playtime -- [种子数=20] [起始种子=1] [--presets earlyPower,earlyTerafab] [--line reference|sampled] [--years 上限=120] [--json 文件]
// 每个种子跑两局默认策略（戴森）到结局：第一局不带预案，第二局 = 同一种子 + --presets 里的预案（默认两张开局宏：提前锁电、Terafab 早开工）。
// 验收口径（W-25，用户 2026-12-07 定）：第二局不带常设授权（开局宏照带）。--presets 里有常设授权（董事会授权、例行发布）时只作对照、不判验收，退出码 0：
// 两张常设授权替玩家答掉第一局约六成的阻塞决策，第二局几乎全程 ×64（M5 实测 R ≈ 0.21）。
// 一局的阻塞决策 = 自动玩家（策略）回答的决策，按回答那天记 d_1 < … < d_N（结局的“揭晓”不算：它就是这一局的结束日 d_end）；
// 预案在模拟里当天答掉的决策不阻塞，不算。相邻两个决策之间（含开局到第一个、最后一个到结束）的基础分钟
//   m_k = Σ_{该段的每一天} pacing.minutesForDays(1, 阶段, paceScale)（倍速 ×1；阶段四起乘 paceScale，与 simulate 同一个记法）。
//   第一局（还没有 ×64）：T₁ = Σ_k m_k + PLAYTIME_THINK_MIN × N₁
//   第二局起：           T₂ = Σ_k [ min(m_k, PLAYTIME_OBSERVE_MIN) + max(0, m_k − PLAYTIME_OBSERVE_MIN) / SPEED_MULTIPLIER_META ] + PLAYTIME_THINK_MIN × N₂
//   R = 每个种子 T₂ / T₁ 的中位（第二局用第二局自己的时间线）。三个常数预先登记在 balance.ts（不许为了过验收调）。
// 逐阶段拆开：Σm 按天精确分到阶段；决策数、T 的分项按“这一段结束在哪个阶段”记（最后一段记在结束的阶段）；平均间隔 = Σm / 决策数。
// 这个模型量的是决策密度和预案省下的决策，不量“读信号”：自动玩家不看信号面板，读信号的时间不在 m_k 里，也不在思考时间里。
// 退出码：判验收时 R ∈ [PLAYTIME_R_LO, PLAYTIME_R_HI] → 0，否则 1；带常设授权的对照跑恒为 0。结果是情景，不是预测。

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DAYS_PER_YEAR, PLAYTIME_OBSERVE_MIN, PLAYTIME_THINK_MIN, SPEED_MULTIPLIER_META } from '../src/data/balance';
import type { Action } from '../src/sim/actions';
import { PRESET_IDS, type PresetId } from '../src/sim/meta';
import { minutesForDays } from '../src/sim/pacing';
import { MAX_PHASE, phaseName } from '../src/sim/phases';
import { defaultPolicy, type Policy } from '../src/sim/policy';
import { createInitialState } from '../src/sim/state';
import { advance } from '../src/sim/tick';

/** 验收②的区间（设计 14.2）。 */
export const PLAYTIME_R_LO = 0.4;
export const PLAYTIME_R_HI = 0.6;
/** 跑到结局的默认上限年数（与 simulate --to-phase 7 一样）。 */
const DEFAULT_MAX_YEARS = 120;
/** 默认的两张预案：开局宏（W-25 改：原来是两张常设授权，见文件头）。 */
const DEFAULT_PRESETS: readonly PresetId[] = ['earlyPower', 'earlyTerafab'];
/** 常设授权（meta.answerStandingPresets 替玩家当天答掉的决策）：带了它们的跑只作对照，不判验收（W-25）。 */
export const STANDING_PRESETS: readonly PresetId[] = ['boardMandate', 'releaseCadence'];

/** 这组预案的跑判不判验收②：不含常设授权才判（W-25）。 */
export function judgesAcceptance(presets: readonly PresetId[]): boolean {
  return !presets.some((p) => STANDING_PRESETS.includes(p));
}

/** 一局的决策时间线（都按基础分钟记）。 */
export interface Timeline {
  /** 每个阻塞决策回答那一刻，开局以来的基础分钟（单调不减）。 */
  decisionAt: number[];
  /** 每个阻塞决策回答时所在的阶段（与 decisionAt 一一对应）。 */
  decisionPhase: number[];
  /** 开局到结束的基础分钟。 */
  endAt: number;
  /** 结束时所在的阶段。 */
  endPhase: number;
  /** 各阶段的基础分钟（下标 0 = 阶段一），Σ = endAt。 */
  phaseMinutes: number[];
}

/** 一段（相邻两个决策之间）：基础分钟 m 与它结束在哪个阶段。 */
export interface Segment { m: number; phase: number }

/** 时间线切成 N + 1 段：开局 → d_1 → … → d_N → 结束。 */
export function segmentsOf(t: Timeline): Segment[] {
  const out: Segment[] = [];
  let prev = 0;
  for (let k = 0; k < t.decisionAt.length; k++) {
    out.push({ m: t.decisionAt[k] - prev, phase: t.decisionPhase[k] });
    prev = t.decisionAt[k];
  }
  out.push({ m: t.endAt - prev, phase: t.endPhase });
  return out;
}

/** 第一局（×1）一段的分钟：m。 */
export function firstRunSegmentMinutes(m: number): number {
  return m;
}

/** 第二局起一段的分钟：先按 ×1 看 PLAYTIME_OBSERVE_MIN，剩下的按 ×SPEED_MULTIPLIER_META。 */
export function laterRunSegmentMinutes(m: number): number {
  return Math.min(m, PLAYTIME_OBSERVE_MIN) + Math.max(0, m - PLAYTIME_OBSERVE_MIN) / SPEED_MULTIPLIER_META;
}

/** T₁ = Σ m_k + PLAYTIME_THINK_MIN × N。 */
export function playtimeFirst(t: Timeline): number {
  let x = 0;
  for (const sg of segmentsOf(t)) x += firstRunSegmentMinutes(sg.m);
  return x + PLAYTIME_THINK_MIN * t.decisionAt.length;
}

/** T₂ = Σ [min(m_k, OBSERVE) + max(0, m_k − OBSERVE) / ×64] + PLAYTIME_THINK_MIN × N。 */
export function playtimeLater(t: Timeline): number {
  let x = 0;
  for (const sg of segmentsOf(t)) x += laterRunSegmentMinutes(sg.m);
  return x + PLAYTIME_THINK_MIN * t.decisionAt.length;
}

/** 一个阶段的分项。 */
export interface PhaseSplit {
  phase: number;
  /** Σm：这个阶段的基础分钟（按天精确分）。 */
  baseMinutes: number;
  /** 这个阶段里回答的阻塞决策数。 */
  decisions: number;
  /** 平均间隔 = baseMinutes / decisions（没有决策为 null）。 */
  meanInterval: number | null;
  /** 按第一局公式 / 第二局公式算的分项（段按结束的阶段记，含思考时间）。 */
  first: number;
  later: number;
}

/** 逐阶段的分项（阶段一到 MAX_PHASE；没进的阶段全 0）。 */
export function phaseSplits(t: Timeline): PhaseSplit[] {
  const out: PhaseSplit[] = Array.from({ length: MAX_PHASE }, (_, i) => ({
    phase: i + 1, baseMinutes: t.phaseMinutes[i] ?? 0, decisions: 0, meanInterval: null, first: 0, later: 0,
  }));
  for (const p of t.decisionPhase) out[p - 1].decisions++;
  for (const sg of segmentsOf(t)) {
    out[sg.phase - 1].first += firstRunSegmentMinutes(sg.m);
    out[sg.phase - 1].later += laterRunSegmentMinutes(sg.m);
  }
  for (const x of out) {
    x.first += PLAYTIME_THINK_MIN * x.decisions;
    x.later += PLAYTIME_THINK_MIN * x.decisions;
    x.meanInterval = x.decisions > 0 ? x.baseMinutes / x.decisions : null;
  }
  return out;
}

/** 一局的结果。 */
export interface PlayRun {
  seed: number;
  presets: PresetId[];
  /** 结局种类（到上限年数还没结局为 null）。 */
  ending: string | null;
  endDay: number;
  timeline: Timeline;
  /** 按回答的阻塞决策种类计数（键按字母序）。 */
  kinds: Record<string, number>;
}

/** 用默认策略跑一局到结局，记阻塞决策的时间线。 */
export function recordTimeline(seed: number, line: 'reference' | 'sampled', presets: readonly PresetId[], maxYears = DEFAULT_MAX_YEARS, policy: Policy = defaultPolicy): PlayRun {
  const s = createInitialState(seed, { worldLine: line, loadout: { presets: [...presets], instruments: [], start: 'std2027' } });
  const maxDays = Math.round(maxYears * DAYS_PER_YEAR);
  const t: Timeline = { decisionAt: [], decisionPhase: [], endAt: 0, endPhase: 1, phaseMinutes: Array.from({ length: MAX_PHASE }, () => 0) };
  const seen = new Set<string>();
  const kinds: Record<string, number> = {};
  let cum = 0;
  // 记录策略回答的决策（第一次发出 answerDecision 或 answerForecast 的那一刻；“揭晓”不算）
  const rec: Policy = (st) => {
    const acts: Action[] = policy(st);
    const d = st.events.pending;
    for (const a of acts) {
      // 预测题（年终题、复制题、参数题）走 answerForecast，同样是阻塞决策（调度方合入时补上：原来只数 answerDecision，漏了它们）
      if ((a.type !== 'answerDecision' && a.type !== 'answerForecast') || d === null || a.decisionId !== d.id || seen.has(d.id)) continue;
      seen.add(d.id);
      if (d.kind === 'ending') continue;
      t.decisionAt.push(cum);
      t.decisionPhase.push(st.phase.current);
      kinds[d.kind] = (kinds[d.kind] ?? 0) + 1;
    }
    return acts;
  };
  while (s.day < maxDays) {
    const before = s.phase.current, pace = s.replication.paceScale, d0 = s.day;
    const r = advance(s, 1, { policy: rec, ctx: { checkInvariants: false } });
    const dm = minutesForDays(s.day - d0, before, pace);
    cum += dm;
    t.phaseMinutes[before - 1] += dm;
    if (r.stoppedBy === 'ended') break;
    if (r.stoppedBy !== 'days') throw new Error(`种子 ${seed} 第 ${s.day} 天停在 ${r.stoppedBy}`);
  }
  t.endAt = cum;
  t.endPhase = s.phase.current;
  const sorted: Record<string, number> = {};
  for (const k of Object.keys(kinds).sort()) sorted[k] = kinds[k];
  return { seed, presets: [...presets], ending: s.run.ending?.kind ?? null, endDay: s.day, timeline: t, kinds: sorted };
}

const median = (xs: readonly number[]): number => {
  const a = [...xs].sort((x, y) => x - y);
  const n = a.length;
  return n === 0 ? NaN : n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
};

function main(): void {
  const args = process.argv.slice(2);
  const valued = new Set(['--presets', '--line', '--years', '--json']);
  const flagVal = (name: string): string | null => { const i = args.indexOf(name); return i >= 0 && i + 1 < args.length ? args[i + 1] : null; };
  const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && valued.has(args[i - 1])));
  const n = +(pos[0] ?? 20);
  const seed0 = +(pos[1] ?? 1);
  const lineArg = flagVal('--line') ?? 'reference';
  if (lineArg !== 'reference' && lineArg !== 'sampled') throw new Error('--line 只能是 reference 或 sampled');
  const pArg = flagVal('--presets');
  const presets = (pArg === null ? [...DEFAULT_PRESETS] : pArg.split(',').map((x) => x.trim()).filter((x) => x !== '')) as PresetId[];
  for (const p of presets) if (!(PRESET_IDS as readonly string[]).includes(p)) throw new Error(`没有这张预案：${p}（可选 ${PRESET_IDS.join('、')}）`);
  const maxYears = +(flagVal('--years') ?? DEFAULT_MAX_YEARS);
  const jsonPath = flagVal('--json');

  console.log(`玩家用时模型（设计 14.2）：${lineArg === 'reference' ? '参考' : '抽样'}世界线，种子 ${seed0}–${seed0 + n - 1}，默认策略跑到结局（上限 ${maxYears} 年）`);
  console.log(`  第一局不带预案；第二局 = 同一种子 + 预案 ${presets.length > 0 ? presets.join('、') : '（无）'}`);
  console.log(`  T₁ = Σm + ${PLAYTIME_THINK_MIN} × N₁；T₂ = Σ[min(m, ${PLAYTIME_OBSERVE_MIN}) + max(0, m − ${PLAYTIME_OBSERVE_MIN}) / ${SPEED_MULTIPLIER_META}] + ${PLAYTIME_THINK_MIN} × N₂（常数预先登记，不调）`);
  console.log('  这个模型量的是决策密度和预案省下的决策，不量“读信号”（自动玩家不看信号面板）。');
  console.log('\n种子   结局(一/二)          Σm₁     N₁   T₁      Σm₂     N₂   T₂      T₂/T₁');

  const rows: { seed: number; a: PlayRun; b: PlayRun; t1: number; t2: number; ratio: number }[] = [];
  for (let k = 0; k < n; k++) {
    const seed = seed0 + k;
    const a = recordTimeline(seed, lineArg, [], maxYears);
    const b = recordTimeline(seed, lineArg, presets, maxYears);
    const t1 = playtimeFirst(a.timeline), t2 = playtimeLater(b.timeline);
    rows.push({ seed, a, b, t1, t2, ratio: t2 / t1 });
    const end = `${a.ending ?? '无'}/${b.ending ?? '无'}`;
    console.log(`${String(seed).padEnd(7)}${end.padEnd(21)}${a.timeline.endAt.toFixed(1).padStart(6)}  ${String(a.timeline.decisionAt.length).padStart(4)}  ${t1.toFixed(1).padStart(6)}  `
      + `${b.timeline.endAt.toFixed(1).padStart(6)}  ${String(b.timeline.decisionAt.length).padStart(4)}  ${t2.toFixed(1).padStart(6)}  ${(t2 / t1).toFixed(3)}`);
  }
  const R = median(rows.map((r) => r.ratio));
  const ok = R >= PLAYTIME_R_LO && R <= PLAYTIME_R_HI;
  const judged = judgesAcceptance(presets);
  console.log(`\nR = 中位 T₂/T₁ = ${R.toFixed(3)}（验收区间 ${PLAYTIME_R_LO}–${PLAYTIME_R_HI}：${ok ? '在区间里' : '不在区间里'}${judged ? '' : '；带常设授权，只作对照、不判验收'}）；`
    + `范围 ${Math.min(...rows.map((r) => r.ratio)).toFixed(3)}–${Math.max(...rows.map((r) => r.ratio)).toFixed(3)}；中位 T₁ ${median(rows.map((r) => r.t1)).toFixed(1)} 分钟、T₂ ${median(rows.map((r) => r.t2)).toFixed(1)} 分钟`);

  // 逐阶段（各种子的中位）
  console.log('\n逐阶段（各种子的中位；段按结束的阶段记）');
  console.log('阶段     Σm₁     N₁    间隔₁   T₁分项   Σm₂     N₂    间隔₂   T₂分项   T₂/T₁   T₁−T₂   占总差');
  const totalDiff = median(rows.map((r) => r.t1 - r.t2));
  for (let p = 1; p <= MAX_PHASE; p++) {
    const sa = rows.map((r) => phaseSplits(r.a.timeline)[p - 1]), sb = rows.map((r) => phaseSplits(r.b.timeline)[p - 1]);
    const med = (f: (x: PhaseSplit) => number, xs: PhaseSplit[]): number => median(xs.map(f));
    const iv = (xs: PhaseSplit[]): string => { const v = xs.filter((x) => x.meanInterval !== null).map((x) => x.meanInterval!); return v.length > 0 ? median(v).toFixed(2) : '—'; };
    const f1 = med((x) => x.first, sa), f2 = med((x) => x.later, sb);
    const diff = median(rows.map((_, i) => sa[i].first - sb[i].later));
    const ratio = median(rows.map((_, i) => (sa[i].first > 0 ? sb[i].later / sa[i].first : NaN)).filter(Number.isFinite));
    console.log(`${phaseName(p).padEnd(6)}${med((x) => x.baseMinutes, sa).toFixed(1).padStart(7)}  ${med((x) => x.decisions, sa).toFixed(0).padStart(4)}  ${iv(sa).padStart(6)}  ${f1.toFixed(1).padStart(7)}  `
      + `${med((x) => x.baseMinutes, sb).toFixed(1).padStart(7)}  ${med((x) => x.decisions, sb).toFixed(0).padStart(4)}  ${iv(sb).padStart(6)}  ${f2.toFixed(1).padStart(7)}  `
      + `${Number.isFinite(ratio) ? ratio.toFixed(3) : '—'}`.padEnd(8) + `${diff.toFixed(1).padStart(7)}  ${totalDiff > 0 ? `${((100 * diff) / totalDiff).toFixed(0)}%` : '—'}`);
  }
  // 预案省下的决策（第一局 − 第二局，按种类，各种子合计）
  const kindsA: Record<string, number> = {}, kindsB: Record<string, number> = {};
  for (const r of rows) {
    for (const [k, c] of Object.entries(r.a.kinds)) kindsA[k] = (kindsA[k] ?? 0) + c;
    for (const [k, c] of Object.entries(r.b.kinds)) kindsB[k] = (kindsB[k] ?? 0) + c;
  }
  const keys = [...new Set([...Object.keys(kindsA), ...Object.keys(kindsB)])].sort();
  const nA = rows.reduce((x, r) => x + r.a.timeline.decisionAt.length, 0), nB = rows.reduce((x, r) => x + r.b.timeline.decisionAt.length, 0);
  console.log(`\n阻塞决策（${rows.length} 个种子合计）：第一局 ${nA}，第二局 ${nB}（预案省下 ${nA - nB}，${nA > 0 ? ((100 * (nA - nB)) / nA).toFixed(1) : '—'}%）`);
  console.log(`  按种类（第一局/第二局）：${keys.map((k) => `${k} ${kindsA[k] ?? 0}/${kindsB[k] ?? 0}`).join('，')}`);
  if (jsonPath) {
    const out = {
      line: lineArg, presets, R, inRange: ok, judged,
      seeds: rows.map((r) => ({ seed: r.seed, endingFirst: r.a.ending, endingSecond: r.b.ending, t1: r.t1, t2: r.t2, ratio: r.ratio,
        first: phaseSplits(r.a.timeline), second: phaseSplits(r.b.timeline), kindsFirst: r.a.kinds, kindsSecond: r.b.kinds })),
    };
    writeFileSync(jsonPath, JSON.stringify(out, null, 2) + '\n');
    console.log(`JSON 写到 ${jsonPath}`);
  }
  console.log('（推演结果是情景分布，不是预测。）');
  if (judged && !ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
