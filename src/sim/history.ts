// history.ts — 图表用的有界历史缓冲。
//
// 【所有权】切片 state.history，只由 tick.ts 通过 recordHistory 写。
// 列式存储（每列一个数组，JSON 安全）。每 intervalDays 记一行；行数超过 HISTORY_CAP 时隔行抽稀、间隔加倍，
// 所以整局都有覆盖，越早的越稀。新增一列：在 HISTORY_COLUMNS 里加名字、在 sampleRow 里写值，并写存档迁移。

import { HISTORY_CAP, HISTORY_INTERVAL_DAYS } from '../data/balance';
import { groupBindingIndex } from './bottleneck';
import { playerComputeFlops, playerKardashev, totalCash } from './derived';
import type { GameState, InitContext } from './state';

export const HISTORY_COLUMNS = [
  'day', 'cashUsd', 'computeFlops', 'groundW', 'orbitalW', 'launchUsdPerKg', 'grokGapOOM', 'credibility', 'kardashev', 'bottleneck', 'phase',
] as const;
export type HistoryColumn = (typeof HISTORY_COLUMNS)[number];

export interface HistoryState {
  intervalDays: number;
  /** 下一次记录的日子。 */
  nextDay: number;
  /** 列式数据。bottleneck 是 GROUP_CONSTRAINTS 的下标。 */
  cols: Record<HistoryColumn, number[]>;
}

export function initHistory(_ctx: InitContext): HistoryState {
  const cols = {} as Record<HistoryColumn, number[]>;
  for (const c of HISTORY_COLUMNS) cols[c] = [];
  return { intervalDays: HISTORY_INTERVAL_DAYS, nextDay: 0, cols };
}

function sampleValue(s: GameState, c: HistoryColumn): number {
  switch (c) {
    case 'day': return s.day;
    case 'cashUsd': return totalCash(s);
    case 'computeFlops': return playerComputeFlops(s);
    case 'groundW': return s.ground.metrics.effectiveW;
    case 'orbitalW': return s.orbital.metrics.effectiveW;
    case 'launchUsdPerKg': return s.launch.costPerKg;
    case 'grokGapOOM': return s.grok.G - s.markets.snapshot.G;   // = research.gapOOM（M4-M：前沿读季度市场快照，不读 world.reading）
    case 'credibility': return s.projects.credibility;
    case 'kardashev': return playerKardashev(s);
    case 'bottleneck': return groupBindingIndex(s);
    case 'phase': return s.phase.current;
  }
}

/** 到点就记一行（tick 每天调用；不到点立即返回）。 */
export function recordHistory(s: GameState): void {
  const h = s.history;
  if (s.day < h.nextDay) return;
  for (let i = 0; i < HISTORY_COLUMNS.length; i++) {
    const c = HISTORY_COLUMNS[i];
    h.cols[c].push(sampleValue(s, c));
  }
  if (h.cols.day.length > HISTORY_CAP) {
    for (let i = 0; i < HISTORY_COLUMNS.length; i++) {
      const col = h.cols[HISTORY_COLUMNS[i]];
      let w = 0;
      for (let r = 0; r < col.length; r += 2) col[w++] = col[r];
      col.length = w;
    }
    h.intervalDays *= 2;
  }
  h.nextDay = s.day + h.intervalDays;
}
