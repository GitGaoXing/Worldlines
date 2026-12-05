// sampleData.ts — 组件样例页用的示意数据。只给 #/gallery 用，报告页不用。
// 替代曲线是示意：假设各条世界线的曲线只是左右平移，于是“份额的 p10 曲线”就是以“过半年份的 p90”为中点的
// logistic 曲线，依此类推。形状参数取自 WORLD_MODEL.md 参考世界线的斜率，只为让图有真实的样子。

import type { BandPoint, BandSeries, IntervalRow } from '../charts/types';
import { CATS } from '../../data/priors';

/** 示意曲线的形状：logistic 的时间尺度（年）和上限份额。 */
const SHAPE = { cogWidth: 1.3, physWidth: 0.9, ceiling: 0.98, stepYears: 0.5 };

function logistic(t: number, mid: number, width: number, floor: number): number {
  return floor + (SHAPE.ceiling - floor) / (1 + Math.exp(-(t - mid) / width));
}

/** 由“过半年份”的分位数生成份额的区间带（示意）。 */
export function bandFromHalfDate(row: Pick<IntervalRow, 'p10' | 'p25' | 'p50' | 'p75' | 'p90'>, floor: number, width: number, domain: [number, number]): BandPoint[] {
  const pts: BandPoint[] = [];
  for (let t = domain[0]; t <= domain[1] + 1e-9; t += SHAPE.stepYears) {
    pts.push({
      t,
      p10: logistic(t, row.p90, width, floor),
      p25: logistic(t, row.p75, width, floor),
      p50: logistic(t, row.p50, width, floor),
      p75: logistic(t, row.p25, width, floor),
      p90: logistic(t, row.p10, width, floor),
    });
  }
  return pts;
}

export function sampleDisplacement(categories: IntervalRow[], domain: [number, number]): BandSeries[] {
  return CATS.map((c, i) => {
    const row = categories[i];
    return {
      key: c.key,
      label: c.label,
      role: c.phys ? 'phys' : 'cog',
      points: row ? bandFromHalfDate(row, c.done0, c.phys ? SHAPE.physWidth : SHAPE.cogWidth, domain) : [],
    };
  });
}

/**
 * 先验 vs 更新后（示意）：用 WORLD_MODEL.md 路标表里“2027 年翻倍时间短于 120 天”那一行，
 * 认知工作过半的中位从 2032.3 提前到 2030.4；区间按同样比例收窄。
 */
export function samplePriorVsUpdated(cog50: IntervalRow, domain: [number, number]): BandSeries[] {
  const shift = 2030.4 - 2032.3;
  const squeeze = 0.75;
  const upd = {
    p50: cog50.p50 + shift,
    p10: cog50.p50 + shift + (cog50.p10 - cog50.p50) * squeeze,
    p25: cog50.p50 + shift + (cog50.p25 - cog50.p50) * squeeze,
    p75: cog50.p50 + shift + (cog50.p75 - cog50.p50) * squeeze,
    p90: cog50.p50 + shift + (cog50.p90 - cog50.p50) * squeeze,
  };
  const floor = 0.029;
  return [
    { key: 'prior', label: '先验', role: 'prior', points: bandFromHalfDate(cog50, floor, SHAPE.cogWidth, domain) },
    { key: 'updated', label: '看了 2027 年读数之后', role: 'updated', points: bandFromHalfDate(upd, floor, SHAPE.cogWidth, domain) },
  ];
}
