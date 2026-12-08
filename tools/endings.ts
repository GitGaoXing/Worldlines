// endings.ts — 四个策略变体（src/sim/policyVariants.ts）各跑一局到结局，看每个结局能不能用指定种子复现（M5 验收①；包 I5b）。
//
// 用法：npm run endings -- [--line reference|sampled] [--seed N] [--variants dyson,symbiosis,runaway,sidekick] [--years 上限=120] [--json 文件]
//   --line      世界线：reference（先验中位数，默认）或 sampled（按种子抽一条世界线）。
//   --seed      种子：给了就所有变体都用它；不给时每个变体用自己的指定种子（VARIANT_SEEDS：配角 17，其余 1）。
//   --variants  只跑这几个变体（逗号分隔；默认四个都跑）。有的变体在参考线上走不到目标结局时，用抽样种子单独跑它。
//   --json      把逐变体的读数写成 JSON（键顺序固定，不含计时；同一命令跑两遍逐字相同）。
// 每个变体一段：结局、哪天（游戏日、日期、年）、哪个阶段、卡尔达舍夫指数（结局那天）、开局到结局的现实分钟（逐阶段）、
//   共生条件（Neuralink 等级 ≥ 4、最差 52 周看不住占比 ≤ SYMBIOSIS_UNSUP_SHARE_MAX）、配角计数（最长连续落后季度 / SIDEKICK_QUARTERS）、
//   失控日（对齐风险到 100% 的那天）、对齐事故数、研发自动化公开的年份（失控了另报失控距公开几年）。
//   整局在 withVariant 里跑（调度员代做的域也读变体的旋钮），每天检查不变量。
// 戴森与共生都跑了时另报共生比戴森慢多少（QB-10 的口径：开局到结局的总分钟；阶段四至六的分钟与结局年份同时列出）。
// 退出码：跑的变体都走到各自的目标结局 → 0，否则 1。
// 结果是情景，不是预测。

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DAYS_PER_YEAR, SIDEKICK_QUARTERS, SYMBIOSIS_UNSUP_SHARE_MAX } from '../src/data/balance';
import { STEPS_PER_YEAR, T0 } from '../src/data/priors';
import { isoGameDate } from '../src/sim/calendar';
import type { EndingKind } from '../src/sim/meta';
import { neuralinkLevel } from '../src/sim/oversight';
import { minutesForDays } from '../src/sim/pacing';
import { MAX_PHASE, phaseName } from '../src/sim/phases';
import { POLICY_VARIANTS, VARIANT_IDS, withVariant, type VariantId } from '../src/sim/policyVariants';
import { playedMinutes, runPhases, type PhasesRun } from './simulate';

/** 阶段四起的分钟按 paceScale 逐日积分（与 simulate 同一个记法）。 */
const LATE_PHASE = 4;
/** 跑到结局的默认上限年数（与 simulate --to-phase 7 一样）。 */
const DEFAULT_MAX_YEARS = 120;

/**
 * 各变体的指定种子（参考线；M5 验收①“四个结局都能用指定种子复现”，每个变体一个指定种子即可）。没给 --seed 时用它，
 * tests/m5-endings.test.ts 也读它。
 * 配角原来也是种子 1：世界模型 v1.4 后参考线种子 1 走不到配角（卖不掉的算力自动转训练，世界算力爆发晚了，变体追得上前沿；
 * 最长连续落后 14 个季度），用户 2026-12-08 定换种子 17（平衡包实测 2036.25 走到）。训练设 0 时多余算力是否闲置留作 M6 设计问题。
 */
export const VARIANT_SEEDS: Readonly<Record<VariantId, number>> = { dyson: 1, symbiosis: 1, runaway: 1, sidekick: 17 };

/** 一个变体一局的读数（都是公开读数或结局记录；JSON 的键按这里的顺序）。 */
export interface EndingRun {
  variant: VariantId;
  target: EndingKind;
  line: 'reference' | 'sampled';
  seed: number;
  /** 走到了目标结局。 */
  reached: boolean;
  /** 结局记录（没到结局为 null）。 */
  ending: { kind: EndingKind; day: number; date: string; year: number; phase: number; kCompute: number; reason: string } | null;
  /** 停下的原因（runPhases 的 stoppedBy：'ended' = 结局揭晓；'days' = 到年限）。 */
  stoppedBy: string;
  /** 停下那天的游戏日与所在阶段。 */
  finalDay: number;
  finalPhase: number;
  /** 开局到停下的现实分钟（simulate.playedMinutes）。 */
  totalMinutes: number;
  /** 逐阶段的现实分钟（下标 0 = 阶段一；没进的阶段为 null；最后一个没走完的阶段按已经走的日子折算）。 */
  phaseMinutes: (number | null)[];
  /** 阶段四至六的现实分钟之和。 */
  lateMinutes: number;
  /** 回答过的决策数（含常设授权与旁观自动回答）。 */
  decisions: number;
  /** 共生条件：Neuralink 等级（≥ 4）、最差 52 周看不住占比（≤ SYMBIOSIS_UNSUP_SHARE_MAX）。 */
  neuralinkLevel: number;
  worstYearShare: number;
  /** 配角计数：最长连续落后季度（SIDEKICK_QUARTERS 个季度是配角）。 */
  maxSidekickStreakQ: number;
  /** 失控日（对齐风险到 100% 的那天；没失控为 null）。 */
  lostControlDay: number | null;
  /** 对齐事故数。 */
  incidents: number;
  /**
   * 研发自动化在日志里公开的年份（世界时间）：events.publicWeeks['ms:AR']（events.checkWorldMilestones 宣布那天登记的世界层周数）
   * 换成年 = T0 + 周数 / STEPS_PER_YEAR。没公开为 null。
   */
  arPublicYear: number | null;
}

/** 研发自动化公开的年份（见 EndingRun.arPublicYear）。 */
function arPublicYearOf(s: PhasesRun['final']): number | null {
  if (!s.events.announced.includes('ms:AR')) return null;
  const w = s.events.publicWeeks['ms:AR'];
  return w === undefined ? null : T0 + w / STEPS_PER_YEAR;
}

/** 逐阶段已经玩的分钟（与 playedMinutes 同一个记法，只是拆开）。 */
function phaseMinutesOf(r: PhasesRun): (number | null)[] {
  const out: (number | null)[] = Array.from({ length: MAX_PHASE }, () => null);
  for (const ph of r.phases) {
    out[ph.phase - 1] = ph.minutes !== null ? ph.minutes
      : ph.phase >= LATE_PHASE ? (r.lateMinutes[ph.phase] ?? 0) : minutesForDays(r.final.day - ph.enteredDay, ph.phase);
  }
  return out;
}

/** 用变体 id 跑种子 seed 的一局到结局（或上限年数）。每天检查不变量。 */
export function runVariant(id: VariantId, seed: number, line: 'reference' | 'sampled' = 'reference', maxYears = DEFAULT_MAX_YEARS): EndingRun {
  const v = POLICY_VARIANTS[id];
  const r = withVariant(id, () => runPhases(seed, { line, toPhase: MAX_PHASE + 1, maxYears, policy: v.policy, ctx: { checkInvariants: true }, lean: true }));
  const s = r.final, e = s.run.ending, o = s.oversight;
  const pm = phaseMinutesOf(r);
  let late = 0;
  for (let p = LATE_PHASE; p <= MAX_PHASE; p++) late += pm[p - 1] ?? 0;
  return {
    variant: id, target: v.target, line, seed,
    reached: e !== null && e.kind === v.target,
    ending: e === null ? null : { kind: e.kind, day: e.day, date: isoGameDate(e.day), year: 2027 + e.day / DAYS_PER_YEAR, phase: e.phase, kCompute: e.kCompute, reason: e.reason },
    stoppedBy: r.stoppedBy, finalDay: s.day, finalPhase: s.phase.current,
    totalMinutes: playedMinutes(r), phaseMinutes: pm, lateMinutes: late, decisions: s.stats.decisionsAnswered,
    neuralinkLevel: neuralinkLevel(s), worstYearShare: o.worstYearShare, maxSidekickStreakQ: s.run.sidekick.maxStreakQ,
    lostControlDay: o.lostControlDay, incidents: o.incidents, arPublicYear: arPublicYearOf(s),
  };
}

/** 共生比戴森慢多少（份额：0.15 = 慢 15%）：总分钟、阶段四至六分钟、结局年份差。两边都要走到各自的结局，否则为 null。 */
export function symbiosisSlowdown(sym: EndingRun, dys: EndingRun): { total: number; late: number; years: number } | null {
  if (!sym.reached || !dys.reached || sym.ending === null || dys.ending === null) return null;
  return { total: sym.totalMinutes / dys.totalMinutes - 1, late: sym.lateMinutes / dys.lateMinutes - 1, years: sym.ending.year - dys.ending.year };
}

const pct = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;

function printRun(r: EndingRun): void {
  const v = POLICY_VARIANTS[r.variant];
  const e = r.ending;
  console.log(`\n【${v.label}】种子 ${r.seed}；目标：${r.target}；${r.reached ? '走到了' : '没走到'}`);
  if (e !== null) {
    console.log(`  结局：${e.kind}，第 ${e.day} 天（${e.date}，${e.year.toFixed(2)}），${phaseName(e.phase)}，卡尔达舍夫指数 ${e.kCompute.toFixed(3)}`);
    console.log(`  说明：${e.reason}`);
  } else {
    console.log(`  没有结局：停在第 ${r.finalDay} 天（${isoGameDate(r.finalDay)}），${phaseName(r.finalPhase)}（${r.stoppedBy}）`);
  }
  const pm = r.phaseMinutes.map((m, i) => (m === null ? null : `${phaseName(i + 1).slice(2)} ${m.toFixed(1)}`)).filter((x) => x !== null).join('，');
  console.log(`  用时：开局到${e !== null ? '结局' : '停下'} ${r.totalMinutes.toFixed(1)} 分钟（${pm}）；阶段四至六 ${r.lateMinutes.toFixed(1)} 分钟；回答决策 ${r.decisions} 个`);
  const nlOk = r.neuralinkLevel >= 4, wsOk = r.worstYearShare <= SYMBIOSIS_UNSUP_SHARE_MAX;
  console.log(`  共生条件：Neuralink ${r.neuralinkLevel} 级（要 ≥ 4：${nlOk ? '满足' : '不满足'}）；最差 52 周看不住占比 ${(r.worstYearShare * 100).toFixed(1)}%（要 ≤ ${Math.round(SYMBIOSIS_UNSUP_SHARE_MAX * 100)}%：${wsOk ? '满足' : '不满足'}）`);
  const lc = r.lostControlDay;
  console.log(`  配角计数：最长连续落后 ${r.maxSidekickStreakQ} 个季度（${SIDEKICK_QUARTERS} 个季度是配角）；失控日：${lc === null ? '无' : `第 ${lc} 天（${isoGameDate(lc)}，${(2027 + lc / DAYS_PER_YEAR).toFixed(2)}）`}；对齐事故 ${r.incidents} 次`);
  const ar = r.arPublicYear;
  console.log(`  研发自动化公开：${ar === null ? '没公开' : ar.toFixed(2)}${ar !== null && lc !== null ? `；失控距公开 ${(2027 + lc / DAYS_PER_YEAR - ar).toFixed(2)} 年` : ''}`);
}

function main(): void {
  const args = process.argv.slice(2);
  const flagVal = (name: string): string | null => { const i = args.indexOf(name); return i >= 0 && i + 1 < args.length ? args[i + 1] : null; };
  const lineArg = flagVal('--line') ?? 'reference';
  if (lineArg !== 'reference' && lineArg !== 'sampled') throw new Error('--line 只能是 reference 或 sampled');
  const seedArg = flagVal('--seed');
  const seed = seedArg === null ? null : +seedArg;
  if (seed !== null && !Number.isInteger(seed)) throw new Error('--seed 要是整数');
  const seedOf = (id: VariantId): number => seed ?? VARIANT_SEEDS[id];
  const maxYears = +(flagVal('--years') ?? DEFAULT_MAX_YEARS);
  const vArg = flagVal('--variants');
  const ids = (vArg === null ? [...VARIANT_IDS] : vArg.split(',').map((x) => x.trim())) as VariantId[];
  for (const id of ids) if (!(VARIANT_IDS as readonly string[]).includes(id)) throw new Error(`没有这个变体：${id}（可选 ${VARIANT_IDS.join('、')}）`);
  const jsonPath = flagVal('--json');

  const seedNote = seed !== null ? `种子 ${seed}` : `各变体的指定种子 ${ids.map((id) => `${id} ${VARIANT_SEEDS[id]}`).join('、')}`;
  console.log(`策略变体到结局：${lineArg === 'reference' ? '参考' : '抽样'}世界线，${seedNote}，变体 ${ids.join('、')}（上限 ${maxYears} 年；每天检查不变量）`);
  const runs = ids.map((id) => runVariant(id, seedOf(id), lineArg, maxYears));
  for (const r of runs) printRun(r);

  console.log('\n汇总');
  for (const r of runs) {
    const e = r.ending;
    const where = e === null ? `无结局（${r.stoppedBy}）` : `${e.kind} 第 ${e.day} 天（${e.year.toFixed(2)}），${phaseName(e.phase)}`;
    console.log(`  ${r.variant.padEnd(10)}种子 ${String(r.seed).padEnd(4)}目标 ${r.target.padEnd(10)}${r.reached ? '✓' : '✗'}  ${where}；${r.totalMinutes.toFixed(1)} 分钟`);
  }
  const sym = runs.find((r) => r.variant === 'symbiosis'), dys = runs.find((r) => r.variant === 'dyson');
  if (sym && dys) {
    const d = symbiosisSlowdown(sym, dys);
    if (d === null) console.log('  共生比戴森慢：—（有一边没走到自己的结局）');
    else console.log(`  共生比戴森慢（QB-10 的口径 = 开局到结局的总分钟，要在 +10%–+25%）：总分钟 ${pct(d.total)}；阶段四至六分钟 ${pct(d.late)}；结局晚 ${d.years.toFixed(2)} 年`);
  }
  const ok = runs.every((r) => r.reached);
  console.log(`\n${ok ? '全部走到目标结局' : `没走到目标结局：${runs.filter((r) => !r.reached).map((r) => r.variant).join('、')}`}`);
  if (jsonPath) { writeFileSync(jsonPath, JSON.stringify(runs, null, 2) + '\n'); console.log(`JSON 写到 ${jsonPath}`); }
  console.log('（推演结果是情景分布，不是预测。）');
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
