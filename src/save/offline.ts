// offline.ts — 离线推进（PLAN「UI/UX · 离线推进」）。纯函数，没有 DOM、没有墙钟：现实经过了多少毫秒由调用方（界面）给。
// M3 实现包 E。
//
// 【做什么】玩家回来时，把离线的现实时间按 ×OFFLINE_SPEED_MULTIPLIER 的流速（基础流速 BASE_DAYS_PER_MINUTE 游戏日/现实分钟）
// 折成游戏日，上限 OFFLINE_MAX_DAYS（日历 3 个月；阶段四以后放宽，M5 定），然后调用 tick.advance 推进——不给策略，所以：
// - 遇到需要拍板的决策就停下（stoppedBy = 'decision'），决策留给玩家回来答；
// - 玩家委托给 Grok 的业务域照常由调度员代做（dispatcher.ts 是每日步进的第 0 步，在 advance 里面），没委托的保持玩家离开时的设置；
// - 走的是和在线完全相同的 stepDayInPlace，所以“离线推进到下一个决策事件”的结果与在线跑到同一时刻逐位相同（M3 验收标准；
//   tests/m3-foundation.test.ts 有这条测试）。
// 不满一个游戏日的零头不推进，按比例换回现实毫秒放进 leftoverMs，由调用方攒到下次。少于 OFFLINE_MIN_MS 的离线不推进。
//
// 【离线报告】OfflineReport 只放“回来时弹窗要显示的数据”：推进了几天、为什么停、现金与信誉的变化、离线期间的日志（按 seq 区间取）、
// 待决决策。界面用它画离线报告卡（实现包 E 定版式；界面文字用简体中文）。报告里不放隐藏量（世界线参数、真实工期）。
//
// 【实现包 E 要补的】报告里更多的摘要（例如飞行次数、完工项目、在轨算力的变化）；阶段四以后的上限；和 storage.ts 的接线
// （读档时用存档里的保存时刻和现在的时刻算 elapsedMs——墙钟只在界面层读，不进 src/sim、不进本文件）。
// 【不许碰】tick.ts 的步进顺序；不要为离线写第二套方程（硬规则 3）。

import { BASE_DAYS_PER_MINUTE, OFFLINE_MAX_DAYS, OFFLINE_MIN_MS, OFFLINE_SPEED_MULTIPLIER } from '../data/balance';
import { advance, type StepContext, type StopReason } from '../sim/tick';
import { totalCash } from '../sim/economy';
import type { LogEntry } from '../sim/events';
import type { GameState } from '../sim/state';

const MS_PER_MINUTE = 60_000;

export interface OfflineOptions {
  /** 上限，游戏日（默认 OFFLINE_MAX_DAYS）。 */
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
  /** 'days' = 补完了（或到上限）；'decision' = 遇到待决决策停下；'none' = 离线太短，没有推进。 */
  stoppedBy: StopReason | 'none';
  /** 是否被 3 个月的上限截断。 */
  capped: boolean;
  /** 没用掉的现实毫秒（不满一天的零头；被决策或上限截断时不退还）。 */
  leftoverMs: number;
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
}

/** 现实毫秒 → 游戏日（小数，未取整、未封顶）。 */
export function offlineDaysFor(elapsedMs: number): number {
  if (!(elapsedMs > 0)) return 0;
  return (elapsedMs / MS_PER_MINUTE) * BASE_DAYS_PER_MINUTE * OFFLINE_SPEED_MULTIPLIER;
}

/**
 * 原地离线推进（见文件头）。有待决决策时不推进（stoppedBy = 'decision'，daysStepped = 0）。
 * 【地基】已经是可用的最小实现；离线报告的更多内容由实现包 E 补。
 */
export function advanceOffline(s: GameState, elapsedMs: number, opts: OfflineOptions = {}): OfflineReport {
  const maxDays = opts.maxDays ?? OFFLINE_MAX_DAYS;
  const owed = offlineDaysFor(elapsedMs);
  const whole = Math.floor(owed);
  const capped = whole > maxDays;
  const requested = capped ? maxDays : whole;
  const fromDay = s.day, cash0 = totalCash(s), cred0 = s.projects.credibility;
  const lastSeq = s.events.nextLogSeq - 1;
  const base = {
    elapsedMs, daysOwed: owed, daysRequested: requested, capped, fromDay,
  };
  if (!(elapsedMs >= OFFLINE_MIN_MS) || requested <= 0) {
    return {
      ...base, daysStepped: 0, stoppedBy: 'none', leftoverMs: elapsedMs > 0 ? elapsedMs : 0, toDay: s.day,
      cashDeltaUsd: 0, credibilityDelta: 0, log: [], pendingDecisionId: s.events.pending?.id ?? null,
    };
  }
  const r = advance(s, requested, { ctx: opts.ctx });
  const leftoverDays = r.stoppedBy === 'days' && !capped ? owed - whole : 0;
  return {
    ...base,
    daysStepped: r.daysStepped,
    stoppedBy: r.stoppedBy,
    leftoverMs: leftoverDays > 0 ? (leftoverDays / (BASE_DAYS_PER_MINUTE * OFFLINE_SPEED_MULTIPLIER)) * MS_PER_MINUTE : 0,
    toDay: s.day,
    cashDeltaUsd: totalCash(s) - cash0,
    credibilityDelta: s.projects.credibility - cred0,
    log: s.events.log.filter((e) => e.seq > lastSeq),
    pendingDecisionId: s.events.pending?.id ?? null,
  };
}
