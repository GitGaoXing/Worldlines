// types.ts — 推演报告页的输入。全部是普通数组和数字：fixture 和以后的推演 API 都先转成这个形状。

import type { BarItem, BandSeries, CdfPoint, IntervalRow, ProbRow } from '../charts/types';
import type { SignpostKind } from './labels';

export interface ReportMeta {
  /** 世界线条数。 */
  nWorlds: number;
  seed: number;
  /** 数据来源的一句话，如“原型 world_v0.mjs，2026-12-05 运行”。 */
  source: string;
  /** 推演终点的说法，如“2200 年”。 */
  horizonLabel: string;
}

export interface SensitivitySet {
  /** 目标里程碑的键。 */
  key: string;
  label: string;
  items: BarItem[];
}

export interface ConditionalTable {
  columns: { key: string; label: string }[];
  rows: { label: string; values: (number | null)[] }[];
}

export interface Tri {
  lo: number;
  mid: number;
  hi: number;
}

export interface SignpostData {
  groups: { key: string; label: string; share: number }[];
  rows: { key: string; label: string; kind: SignpostKind; hint?: string; values: (Tri | null)[] }[];
}

export interface ReportData {
  meta: ReportMeta;
  /** 主图：认知、经济与机器人里程碑。 */
  milestones: IntervalRow[];
  milestoneDomain: [number, number];
  /** 太空段（量级估计）。 */
  space: IntervalRow[];
  spaceDomain: [number, number];
  /** 六类工作各自过半。 */
  categories: IntervalRow[];
  /** 各里程碑日期的累积分布。 */
  cdfs: Record<string, CdfPoint[]>;
  byYear: { years: number[]; rows: ProbRow[] };
  sensitivity: SensitivitySet[];
  conditional: ConditionalTable;
  signposts: SignpostData;
  power: { capShareMedian: number; delayASI: [number, number] } | null;
  /** 六类工作替代曲线；推演 API 接入前为空。 */
  displacement: BandSeries[] | null;
}
