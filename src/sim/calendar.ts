// calendar.ts — 游戏日历。纯函数。
//
// 游戏时间是整数日计数 day（0 = 2027-01-01 开始的那一天，还没过完）。一年 DAYS_PER_YEAR = 364 个游戏日，
// 所以 7 个游戏日恰好是世界层的一周。小数年 year = T0 + day / 364（2027.0 = 2027-01-01）。
// 显示日期时把小数年按真实日历（365/366 天）换算，所以显示日期每年会“跳”过一两天，这是有意的。

import { DAYS_PER_QUARTER, DAYS_PER_WEEK, DAYS_PER_YEAR } from '../data/balance';
import { T0 } from '../data/priors';

/** 游戏日 → 小数年。 */
export function dayToYear(day: number): number {
  return T0 + day / DAYS_PER_YEAR;
}

/** 小数年 → 游戏日（向下取整到整日）。 */
export function yearToDay(year: number): number {
  return Math.floor((year - T0) * DAYS_PER_YEAR + 1e-9);
}

/** 第几个游戏年（0 = 2027）。 */
export function yearIndex(day: number): number {
  return Math.floor(day / DAYS_PER_YEAR);
}

/** 第几个季度（从 2027 Q1 = 0 起）。 */
export function quarterIndex(day: number): number {
  return Math.floor(day / DAYS_PER_QUARTER);
}

/** 第几个月（从 2027-01 = 0 起；一个游戏月 = 364/12 天）。 */
export function monthIndex(day: number): number {
  return Math.floor((day * 12) / DAYS_PER_YEAR);
}

/** 这一天是不是世界层步进日（这一天过完之后世界层走一周）。 */
export function isWorldStepDay(day: number): boolean {
  return (day + 1) % DAYS_PER_WEEK === 0;
}

/** 这一天是不是新月份的第一天。 */
export function isMonthStart(day: number): boolean {
  return day === 0 || monthIndex(day) !== monthIndex(day - 1);
}

/** 这一天是不是新季度的第一天。 */
export function isQuarterStart(day: number): boolean {
  return day === 0 || quarterIndex(day) !== quarterIndex(day - 1);
}

/** 这一天是不是新年的第一天。 */
export function isYearStart(day: number): boolean {
  return day % DAYS_PER_YEAR === 0;
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export interface CalendarDate {
  year: number;
  /** 1–12 */
  month: number;
  /** 1–31 */
  day: number;
}

/** 小数年 → 真实日历日期。 */
export function yearToDate(decimalYear: number): CalendarDate {
  const y = Math.floor(decimalYear + 1e-9);
  const len = isLeap(y) ? 366 : 365;
  let doy = Math.floor((decimalYear - y) * len + 1e-9);
  if (doy < 0) doy = 0;
  if (doy >= len) doy = len - 1;
  let m = 0;
  for (; m < 12; m++) {
    const md = m === 1 && isLeap(y) ? 29 : MONTH_DAYS[m];
    if (doy < md) break;
    doy -= md;
  }
  return { year: y, month: m + 1, day: doy + 1 };
}

/** 游戏日 → 真实日历日期。 */
export function dayToDate(day: number): CalendarDate {
  return yearToDate(dayToYear(day));
}

/** 「2027 年 1 月 1 日」。 */
export function formatGameDate(day: number): string {
  const d = dayToDate(day);
  return `${d.year} 年 ${d.month} 月 ${d.day} 日`;
}

/** 「2027-01-01」（CSV、存档名用）。 */
export function isoGameDate(day: number): string {
  const d = dayToDate(day);
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

/**
 * START 里的日期字符串（'YYYY-MM-DD' | 'YYYY-MM' | 'YYYY'）→ 游戏日（取该日期所在时刻，月份取月初，年份取年初）。
 * 早于 2027-01-01 的日期给出负数。
 */
export function isoToDay(iso: string): number {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(iso);
  if (!m) throw new Error(`calendar: 无法解析日期 ${iso}`);
  const y = +m[1], mo = m[2] ? +m[2] : 1, d = m[3] ? +m[3] : 1;
  let doy = d - 1;
  for (let i = 0; i < mo - 1; i++) doy += i === 1 && isLeap(y) ? 29 : MONTH_DAYS[i];
  const len = isLeap(y) ? 366 : 365;
  return Math.round((y + doy / len - T0) * DAYS_PER_YEAR);
}
