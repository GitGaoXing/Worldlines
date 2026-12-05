// types.ts — 图表组件的输入类型。全部是普通数组和数字，不依赖推演代码的内部类型。

/** 证据等级：A 实测，B 趋势外推，C 模型判断，D 推测。 */
export type Tier = 'A' | 'B' | 'C' | 'D';

/** 一个事件的日期分布（小数年）。reached 是推演终点前已发生的世界线比例。 */
export interface IntervalRow {
  key: string;
  label: string;
  /** 一句话说明，显示在标签下方（可省略）。 */
  sublabel?: string;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  /** 0–1；小于 1 时注明“x% 的世界线到推演终点仍未发生”。 */
  reached: number;
  tier?: Tier;
  /** 认知类或体力类，决定盒子的颜色；省略时用主色。 */
  role?: 'cog' | 'phys';
}

/** 累积分布上的一点：到时刻 t（小数年）已发生的比例 p。 */
export interface CdfPoint {
  t: number;
  p: number;
}

/** 某一时刻的分位数。 */
export interface BandPoint {
  t: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

/** 系列的语义角色，决定颜色和线型。 */
export type SeriesRole = 'accent' | 'updated' | 'prior' | 'cog' | 'phys';

export interface BandSeries {
  key: string;
  label: string;
  role?: SeriesRole;
  points: BandPoint[];
}

/** 按年概率表的一行；values 与表头年份一一对应，null 表示没有数。 */
export interface ProbRow {
  key: string;
  label: string;
  sublabel?: string;
  values: (number | null)[];
}

/** 带符号的条（秩相关等）。 */
export interface BarItem {
  key: string;
  label: string;
  sublabel?: string;
  value: number;
  tier?: Tier;
}
