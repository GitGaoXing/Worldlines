// offline.ts — 离线推进（PLAN「UI/UX · 离线推进」）。纯函数，没有 DOM、没有墙钟：现实经过了多少毫秒由调用方（界面）给。
// M3 实现包 E。
//
// 【做什么】玩家回来时，把离线的现实时间按 ×OFFLINE_SPEED_MULTIPLIER 的流速（基础流速 BASE_DAYS_PER_MINUTE 游戏日/现实分钟）
// 折成游戏日，上限 offlineMaxDays（3 个基础分钟：阶段一、二日历 3 个月，阶段三 6 个月，阶段四以后再乘流速倍数；见下面 M5 一段），然后调用 tick.advance 推进——不给策略，所以：
// - 遇到需要拍板的决策就停下（stoppedBy = 'decision'），决策留给玩家回来答；
// - 玩家委托给 Grok 的业务域照常由调度员代做（dispatcher.ts 是每日步进的第 0 步，在 advance 里面），没委托的保持玩家离开时的设置；
// - 走的是和在线完全相同的 stepDayInPlace，所以“离线推进到下一个决策事件”的结果与在线跑到同一时刻逐位相同（M3 验收标准；
//   tests/m3-foundation.test.ts 有这条测试）。
// 不满一个游戏日的零头不推进，按比例换回现实毫秒放进 leftoverMs，由调用方攒到下次。少于 OFFLINE_MIN_MS 的离线不推进。
//
// 【M4 实现包 G：按阶段流速（设计 7.2，调度方 R-12）】现实时间按**离线开始时**所在阶段的流速折算（sim/pacing.daysPerMinute(阶段)，
// 阶段一与 M3 逐位相同；OFFLINE_SPEED_MULTIPLIER 仍是 1，指“不额外加速”）。上限当时仍是 OFFLINE_MAX_DAYS 个游戏日（M5 改，见下）。跨进下一个阶段
// 就停（advance 的 stopAtPhase = 当前阶段 + 1，stoppedBy = 'phase'）：之后的流速变了，没用掉的现实时间按开始时的流速换回
// leftoverMs，报告的 phaseNote 写一句“跨入阶段 N，流速变了，剩下的时间留到下次”。
//
// 【离线报告】OfflineReport 只放“回来时弹窗要显示的数据”：推进了几天、为什么停、现金与信誉的变化、离线期间的日志（按 seq 区间取）、
// 待决决策。界面用它画离线报告卡（实现包 E 定版式；界面文字用简体中文）。报告里不放隐藏量（世界线参数、真实工期）。
//
// 【M5 地基 F5：上限按基础分钟、阶段四以后乘流速倍数（调度方 Q-13、Q-1，设计 15.4）】上限 = OFFLINE_MAX_BASE_MINUTES 个基础分钟按离线开始时
// 的流速折成的游戏日（取整）：阶段一、二 91 天（与 M4 相同），阶段三 182 天，阶段四以后再乘 state.replication.paceScale。折算现实时间
// 的流速也乘 paceScale（阶段一至三恒为 1，逐位不变）。这一局已揭晓（advance 返回 'ended'）时不推进、不退还零头。
//
// 【实现包 E 要补的】报告里更多的摘要（例如飞行次数、完工项目、在轨算力的变化）；（阶段四以后的上限 F5 已做，见上）；和 storage.ts 的接线
// （读档时用存档里的保存时刻和现在的时刻算 elapsedMs——墙钟只在界面层读，不进 src/sim、不进本文件）。
// 【不许碰】tick.ts 的步进顺序；不要为离线写第二套方程（硬规则 3）。

import { OFFLINE_MAX_BASE_MINUTES, OFFLINE_MIN_MS, OFFLINE_REPORT_LOG_CAP, OFFLINE_SPEED_MULTIPLIER } from '../data/balance';
import { advance, type StepContext, type StopReason } from '../sim/tick';
import { totalCash } from '../sim/economy';
import { daysForMinutes, daysPerMinute } from '../sim/pacing';
import { phaseName } from '../sim/phases';
import type { LogEntry } from '../sim/events';
import type { GameState } from '../sim/state';

const MS_PER_MINUTE = 60_000;

/**
 * 离线推进的上限，游戏日 = OFFLINE_MAX_BASE_MINUTES 个基础分钟按当前阶段的流速（阶段四以后含 replication.paceScale）折算、取整
 * （Q-13：阶段一、二 91 天 = OFFLINE_MAX_DAYS，阶段三 182 天）。
 */
export function offlineMaxDays(s: Readonly<GameState>): number {
  return Math.round(daysForMinutes(OFFLINE_MAX_BASE_MINUTES, s.phase.current, s.replication.paceScale));
}

/** 日志里“值得在报告里单独列出”的来源：世界线事件、监管、里程碑、阶段、信誉。 */
const HIGHLIGHT_KINDS: readonly string[] = ['world', 'regulatory', 'worldMilestone', 'phase', 'credibility'];

/** 状态里几个关键数的快照（离线前后各取一次，报告里放前后差）。 */
interface Snapshot {
  cash: number; credibility: number; groundPowerW: number; orbitalEffectiveW: number; flights: number; projectsDone: number; grokG: number;
}

function snapshot(s: Readonly<GameState>): Snapshot {
  let done = 0, flights = 0;
  const vs = s.launch.starship.vehicles;
  for (let i = 0; i < vs.length; i++) if (vs[i].kind === 'ship') flights += vs[i].flights;
  const list = s.projects.list;
  for (let i = 0; i < list.length; i++) if (list[i].status === 'done') done++;
  return {
    cash: totalCash(s), credibility: s.projects.credibility, groundPowerW: s.ground.metrics.powerW,
    orbitalEffectiveW: s.orbital.metrics.effectiveW, flights, projectsDone: done, grokG: s.grok.G,
  };
}

/** 报告里的“停在哪个决策”：只放界面要显示的（标题与种类），不放选项。 */
export interface OfflineStop {
  id: string;
  kind: string;
  title: string;
}

/** 离线期间关键数的变化（后 − 前）。 */
export interface OfflineDeltas {
  cashUsd: number;
  credibility: number;
  /** 地面机房实际供电功率的变化，W。 */
  groundPowerW: number;
  /** 在轨有效算力功率的变化，W。 */
  orbitalEffectiveW: number;
  /** 期间新增的星舰飞行次数（飞船的累计已飞次数之差）。 */
  flights: number;
  /** 期间完工的项目数。 */
  projectsCompleted: number;
  /** 玩家 Grok 能力指数 G 的变化（量级）。 */
  grokG: number;
}

export interface OfflineOptions {
  /** 上限，游戏日（默认 offlineMaxDays(s)）。 */
  maxDays?: number;
  ctx?: StepContext;
}

export interface OfflineReport {
  /** 离线的现实毫秒（输入）。 */
  elapsedMs: number;
  /** 折算出的游戏日（取整前、封顶前）。 */
  daysOwed: number;
  /** 实际想推进的天数（取整并封顶后）。 */
  daysRequested: number;
  daysStepped: number;
  /**
   * 'days' = 补完了（或到上限）；'decision' = 遇到待决决策停下；'phase' = 跨进下一个阶段停下；'ended' = 这一局已揭晓（M5）；
   * 'none' = 离线太短，没有推进。
   */
  stoppedBy: StopReason | 'none';
  /** 是否被上限（offlineMaxDays）截断。 */
  capped: boolean;
  /**
   * 没用掉的现实毫秒：补完时是不满一天的零头；跨阶段停下时是还没补的那段（按离线开始时的流速换回，不超过上限内想补的部分）；
   * 被决策或上限截断时不退还。
   */
  leftoverMs: number;
  /** 离线开始时所在的阶段；折算用的流速，游戏日 / 现实分钟（该阶段的基础流速 × 阶段四以后的 paceScale × OFFLINE_SPEED_MULTIPLIER）。 */
  phaseAtStart: number;
  daysPerMinute: number;
  /** 跨进下一个阶段停下时的一句话（“跨入阶段二，流速变了，剩下的时间留到下次。”）；没跨阶段为 null。 */
  phaseNote: string | null;
  fromDay: number;
  toDay: number;
  /** 现金合计的变化，美元。 */
  cashDeltaUsd: number;
  /** 信誉的变化。 */
  credibilityDelta: number;
  /** 离线期间新记的日志（seq 大于离线前最后一条）。 */
  log: LogEntry[];
  /** 回来时待决的决策 id；没有为 null。 */
  pendingDecisionId: string | null;
  /** 回来时待决的决策摘要；没有为 null。 */
  stoppedDecision: OfflineStop | null;
  /** 本次用的日历上限，游戏日。 */
  maxDays: number;
  /** 关键数的变化。 */
  deltas: OfflineDeltas;
  /** 日志摘要：世界线事件、监管、里程碑、阶段、信誉和好坏消息优先，最多 OFFLINE_REPORT_LOG_CAP 条，按时间排。 */
  highlights: LogEntry[];
  /** 离线期间各来源的日志条数。 */
  logCounts: Record<string, number>;
}

/**
 * 离线折算用的流速，游戏日 / 现实分钟：所在阶段的基础流速（pacing.daysPerMinute，倍速 ×1；阶段四以后乘 paceScale）
 * × OFFLINE_SPEED_MULTIPLIER。paceScale 默认 1（阶段一至三本来就不乘）。
 */
export function offlineDaysPerMinute(phase = 1, paceScale = 1): number {
  return daysPerMinute(phase, 1, paceScale) * OFFLINE_SPEED_MULTIPLIER;
}

/** 现实毫秒 → 游戏日（小数，未取整、未封顶）。phase 是离线开始时所在的阶段（默认阶段一，与 M3 相同）。 */
export function offlineDaysFor(elapsedMs: number, phase = 1, paceScale = 1): number {
  if (!(elapsedMs > 0)) return 0;
  return (elapsedMs / MS_PER_MINUTE) * offlineDaysPerMinute(phase, paceScale);
}

/**
 * 离线推进没用掉的现实毫秒（纯函数，G7 从 advanceOffline 抽出来好单测）。
 * - 跨阶段停下（'phase'）：上限以内还没补的那段（含不满一天的零头）退回：(capped ? maxDays : owedDays) − daysStepped；
 * - 补完（'days'）且没被上限截断：只退不满一天的零头 owedDays − wholeDays；
 * - 被决策或上限截断：不退（0）。
 * 折算按离线开始时的流速 daysPerMinute（游戏日 / 现实分钟）；没有剩余天数时为 0。
 */
export function offlineLeftoverMs(
  stoppedBy: StopReason, capped: boolean, owedDays: number, wholeDays: number, maxDays: number, daysStepped: number, daysPerMinuteAtStart: number,
): number {
  const leftoverDays = stoppedBy === 'phase' ? (capped ? maxDays : owedDays) - daysStepped
    : stoppedBy === 'days' && !capped ? owedDays - wholeDays : 0;
  return leftoverDays > 0 ? (leftoverDays / daysPerMinuteAtStart) * MS_PER_MINUTE : 0;
}

/** 界面层要攒到下次的离线毫秒：只有跨阶段停下才攒（存档时间往前挪这么多），其余清零。 */
export function carriedOfflineMsFrom(report: Pick<OfflineReport, 'stoppedBy' | 'leftoverMs'> | null): number {
  return report !== null && report.stoppedBy === 'phase' ? Math.max(0, report.leftoverMs) : 0;
}

function summarizeLog(entries: readonly LogEntry[]): { highlights: LogEntry[]; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  for (const e of entries) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  if (entries.length <= OFFLINE_REPORT_LOG_CAP) return { highlights: entries.slice(), counts };
  const important = (e: LogEntry): boolean => HIGHLIGHT_KINDS.includes(e.kind) || e.tone !== 'info';
  const picked = new Set<number>();
  for (let i = entries.length - 1; i >= 0 && picked.size < OFFLINE_REPORT_LOG_CAP; i--) if (important(entries[i])) picked.add(entries[i].seq);
  for (let i = entries.length - 1; i >= 0 && picked.size < OFFLINE_REPORT_LOG_CAP; i--) picked.add(entries[i].seq);
  return { highlights: entries.filter((e) => picked.has(e.seq)), counts };
}

/**
 * 原地离线推进（见文件头）。有待决决策时不推进（stoppedBy = 'decision'，daysStepped = 0）。
 * 不给策略：走的就是在线的 tick.advance，所以到下一个决策事件为止的结果与在线逐日跑到同一时刻逐位相同。
 */
export function advanceOffline(s: GameState, elapsedMs: number, opts: OfflineOptions = {}): OfflineReport {
  const maxDays = opts.maxDays ?? offlineMaxDays(s);
  const phaseAtStart = s.phase.current;
  const pace = s.replication.paceScale;
  const rate = offlineDaysPerMinute(phaseAtStart, pace);
  const owed = offlineDaysFor(elapsedMs, phaseAtStart, pace);
  const whole = Math.floor(owed);
  const capped = whole > maxDays;
  const requested = capped ? maxDays : whole;
  const fromDay = s.day, before = snapshot(s);
  const lastSeq = s.events.nextLogSeq - 1;
  const base = { elapsedMs, daysOwed: owed, daysRequested: requested, capped, fromDay, maxDays, phaseAtStart, daysPerMinute: rate };
  const pend = (): OfflineStop | null => {
    const d = s.events.pending;
    return d === null ? null : { id: d.id, kind: d.kind, title: d.title };
  };
  if (!(elapsedMs >= OFFLINE_MIN_MS) || requested <= 0) {
    return {
      ...base, daysStepped: 0, stoppedBy: 'none', leftoverMs: elapsedMs > 0 ? elapsedMs : 0, phaseNote: null, toDay: s.day,
      cashDeltaUsd: 0, credibilityDelta: 0, log: [], pendingDecisionId: s.events.pending?.id ?? null, stoppedDecision: pend(),
      deltas: { cashUsd: 0, credibility: 0, groundPowerW: 0, orbitalEffectiveW: 0, flights: 0, projectsCompleted: 0, grokG: 0 },
      highlights: [], logCounts: {},
    };
  }
  const r = advance(s, requested, { ctx: opts.ctx, stopAtPhase: phaseAtStart + 1 });
  const after = snapshot(s);
  // 跨阶段停下：上限以内还没补的那段（含不满一天的零头）退回；补完：只退零头；被决策或上限截断：不退
  const log = s.events.log.filter((e) => e.seq > lastSeq);
  const sum = summarizeLog(log);
  return {
    ...base,
    daysStepped: r.daysStepped,
    stoppedBy: r.stoppedBy,
    leftoverMs: offlineLeftoverMs(r.stoppedBy, capped, owed, whole, maxDays, r.daysStepped, rate),
    phaseNote: r.stoppedBy === 'phase' ? `跨入${phaseName(s.phase.current)}，流速变了，剩下的时间留到下次。` : null,
    toDay: s.day,
    cashDeltaUsd: after.cash - before.cash,
    credibilityDelta: after.credibility - before.credibility,
    log,
    pendingDecisionId: s.events.pending?.id ?? null,
    stoppedDecision: pend(),
    deltas: {
      cashUsd: after.cash - before.cash, credibility: after.credibility - before.credibility,
      groundPowerW: after.groundPowerW - before.groundPowerW, orbitalEffectiveW: after.orbitalEffectiveW - before.orbitalEffectiveW,
      flights: after.flights - before.flights, projectsCompleted: after.projectsDone - before.projectsDone, grokG: after.grokG - before.grokG,
    },
    highlights: sum.highlights,
    logCounts: sum.counts,
  };
}
