// panelFreeze.ts — 信号面板停更（M5 设计 11.2、拍板 Q-6）：面板追的世界里程碑（研发自动化、AGI、认知工作过半）全部公开之后，
// 面板不再算新季度，保留最后一次的结果；后期的推断主角是复制周期 T 的公开后验。这同时封住了每季度计算量随游戏年数线性增长（R-29）。
//
// 纯函数，界面层用（signalClient 截断送进 Worker 的输入；揭晓页补算时按同一规则截断）。不进 GameState、不读隐藏量：
// 只看公开事件（selectors.publicWorldEvents）与季度读数。
//
// 截断点：三个事件里最晚公开的那一周 W。保留读数所在周 ≤ W 的读数、周 ≤ W 的公开事件。它是完整输入时间线
// （signalWorkerCore.timelineOf）的前缀：W 之后公开的事件在完整时间线里也排在“周 > W 的读数”之前、W 之前的读数之后，
// 所以停更后的输入与停更前最后一次算的输入接得上（面板的增量缓存命中，不从头算）。

import type { PublicEventKind, PublicWorldEvent } from '../../forecast/signalPanel';
import { STEPS_PER_YEAR, T0 } from '../../data/priors';
import { DAYS_PER_WEEK } from '../../data/balance';
import type { SignalReading } from '../../sim/signals';

/**
 * 面板追的世界里程碑（与 forecast/signalPanel.ts 的 PANEL_MILESTONES 一致；这里不引推断模块，免得它进主包。
 * tests/ui-m5-meta.test.ts 核对两者相同）。
 */
export const PANEL_TRACKED_MILESTONES: readonly PublicEventKind[] = ['AR', 'AGI', 'COG50'];

/** 读数所在的周（世界层已推进的周数；与 signalWorkerCore 的 readingWeek 同一算式）。 */
export function readingWeekOf(r: Pick<SignalReading, 't'>): number {
  return Math.round((r.t - T0) * STEPS_PER_YEAR);
}

/** 面板停更的那一周：三个里程碑都已公开时取最晚的那一周；还没全公开为 null。 */
export function panelFreezeWeek(events: readonly PublicWorldEvent[] | null | undefined): number | null {
  if (!events) return null;
  let w = -Infinity;
  for (const k of PANEL_TRACKED_MILESTONES) {
    const e = events.find((x) => x.kind === k);
    if (e === undefined) return null;
    if (e.week > w) w = e.week;
  }
  return w;
}

export interface FrozenPanelInput {
  readings: SignalReading[];
  events: PublicWorldEvent[] | null;
  /** 停更的那一周（没停更为 null）。 */
  frozenWeek: number | null;
}

/**
 * 按停更规则截断面板的输入。没停更时原样返回（同一个数组，不复制）；停更时返回截断后的新数组。
 */
export function freezePanelInput(readings: SignalReading[], events: PublicWorldEvent[] | null): FrozenPanelInput {
  const W = panelFreezeWeek(events);
  if (W === null) return { readings, events, frozenWeek: null };
  let n = readings.length;
  while (n > 0 && readingWeekOf(readings[n - 1]) > W) n--;
  const evs = (events ?? []).filter((e) => e.week <= W);
  const sameEvents = events !== null && evs.length === events.length;
  return { readings: n === readings.length ? readings : readings.slice(0, n), events: sameEvents ? events : evs, frozenWeek: W };
}

/**
 * 某一天（出题那天）的面板输入（揭晓时补算“答题那几个时点”用）：那天已经出了的读数（day ≤ 那天）、那天已经公开的事件，
 * 再按停更规则截断。世界层在 (day + 1) 是一周的倍数的那天（calendar.isWorldStepDay）的末尾步进，事件在步进之后的第一天宣布、
 * 登记的周数 = 宣布时世界层已推进的步数（events.ts），所以第 day 天宣布过的事件恰好是周 ≤ ⌊day / 7⌋ 的那些——与当天实时的输入相同。
 */
export function panelInputAtDay(readings: readonly SignalReading[], events: readonly PublicWorldEvent[], day: number): FrozenPanelInput {
  const announcedWeeks = Math.floor(day / DAYS_PER_WEEK);
  const rs = readings.filter((r) => r.day <= day);
  const evs = events.filter((e) => e.week <= announcedWeeks);
  return freezePanelInput(rs, evs);
}

/**
 * 出题那天世界层已经推进到的时刻：那天末尾已经走过 n = ⌊(day + 1) / 7⌋ 步，最后一步的里程碑记在 T0 + (n − 1)/52，
 * “还没发生”就是里程碑日期 ≥ T0 + n/52（或推算到终点也没发生）。先验答题者与面板答题者都按它取条件概率。
 */
export function askedWorldT(day: number): number {
  return T0 + Math.floor((day + 1) / DAYS_PER_WEEK) / STEPS_PER_YEAR;
}
