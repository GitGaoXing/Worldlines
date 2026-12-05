import { describe, expect, it } from 'vitest';
import {
  formatBig, formatCount, formatDuration, formatHours, formatHoursWithWork, formatNumber, formatPct,
  formatPersonTime, formatPower, formatSci, formatSigned, formatUsd, formatYearCompact, formatYearMonth,
  formatYearTick, groupDigits, yearMonth,
} from '../src/ui/format';

const M = '−';

describe('groupDigits / formatNumber', () => {
  it('groups thousands', () => {
    expect(groupDigits('1234567')).toBe('1,234,567');
    expect(groupDigits('999')).toBe('999');
  });
  it('keeps three significant digits and trims zeros', () => {
    expect(formatNumber(1234.5)).toBe('1,230');
    expect(formatNumber(0.0523)).toBe('0.0523');
    expect(formatNumber(0.5)).toBe('0.5');
    expect(formatNumber(12.5)).toBe('12.5');
    expect(formatNumber(-3.14159)).toBe(`${M}3.14`);
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(0.00012)).toBe('1.2e−4');
    expect(formatNumber(NaN)).toBe('—');
  });
});

describe('formatBig (k / M / G / T / P / E, then scientific)', () => {
  it('uses SI prefixes', () => {
    expect(formatBig(950)).toBe('950');
    expect(formatBig(1234)).toBe('1.23k');
    expect(formatBig(1.5e6)).toBe('1.5M');
    expect(formatBig(2.5e9)).toBe('2.5G');
    expect(formatBig(7.25e12)).toBe('7.25T');
    expect(formatBig(4e15)).toBe('4P');
    expect(formatBig(123e18)).toBe('123E');
  });
  it('switches to scientific notation past E', () => {
    expect(formatBig(1.234e27)).toBe('1.23e27');
    expect(formatBig(1e21)).toBe('1e21');
    expect(formatSci(1e26)).toBe('1e26');
  });
  it('carries over after rounding', () => {
    expect(formatBig(999_950)).toBe('1M');
    expect(formatBig(999_400)).toBe('999k');
  });
  it('handles negatives and non-finite values', () => {
    expect(formatBig(-2.5e9)).toBe(`${M}2.5G`);
    expect(formatBig(Infinity)).toBe('∞');
  });
});

describe('formatUsd (万 / 亿 / 万亿 美元)', () => {
  it('reads like Chinese money', () => {
    expect(formatUsd(9500)).toBe('9,500 美元');
    expect(formatUsd(32_000)).toBe('3.2 万美元');
    expect(formatUsd(1.5e11)).toBe('1,500 亿美元');
    expect(formatUsd(3.9e13)).toBe('39 万亿美元');
    expect(formatUsd(1.2e12)).toBe('1.2 万亿美元');
    expect(formatUsd(12.5)).toBe('12.5 美元');
  });
  it('carries to the next unit after rounding', () => {
    expect(formatUsd(99_996_000)).toBe('1 亿美元');
  });
  it('switches to the big-number rule when absurd', () => {
    expect(formatUsd(1.2e17)).toBe('120P 美元');
    expect(formatUsd(3e22)).toBe('3e22 美元');
  });
  it('can omit the unit and keeps sign', () => {
    expect(formatUsd(-2.4e9, { unit: false })).toBe(`${M}24 亿`);
  });
});

describe('formatPower', () => {
  it('walks W → TW', () => {
    expect(formatPower(800)).toBe('800 W');
    expect(formatPower(1500)).toBe('1.5 kW');
    expect(formatPower(35e9)).toBe('35 GW');
    expect(formatPower(125e9)).toBe('125 GW');
    expect(formatPower(1.1e12)).toBe('1.1 TW');
  });
  it('goes scientific past TW', () => {
    expect(formatPower(1e15)).toBe('1e15 W');
    expect(formatPower(3.83e26)).toBe('3.83e26 W');
  });
});

describe('formatCount (万 / 亿)', () => {
  it('formats counts', () => {
    expect(formatCount(8000)).toBe('8,000');
    expect(formatCount(120_000)).toBe('12 万');
    expect(formatCount(64_000_000)).toBe('6,400 万');
    expect(formatCount(2.8e9)).toBe('28 亿');
    expect(formatCount(4.2e6)).toBe('420 万');
    expect(formatCount(1.25e5)).toBe('12.5 万');
    expect(formatCount(7)).toBe('7');
  });
});

describe('formatPct', () => {
  it('gives precision at both ends', () => {
    expect(formatPct(0.004)).toBe('0.4%');
    expect(formatPct(0.029)).toBe('2.9%');
    expect(formatPct(0.05)).toBe('5%');
    expect(formatPct(0.12)).toBe('12%');
    expect(formatPct(0.5)).toBe('50%');
    expect(formatPct(0.99)).toBe('99%');
    expect(formatPct(0.996)).toBe('99.6%');
    expect(formatPct(0.0995)).toBe('10%');
  });
  it('marks extremes honestly', () => {
    expect(formatPct(0)).toBe('0%');
    expect(formatPct(1)).toBe('100%');
    expect(formatPct(0.0004)).toBe('<0.1%');
    expect(formatPct(0.9996)).toBe('>99.9%');
  });
  it('accepts fixed decimals', () => {
    expect(formatPct(0.4321, { decimals: 1 })).toBe('43.2%');
  });
});

describe('formatSigned', () => {
  it('shows sign with a true minus', () => {
    expect(formatSigned(0.64)).toBe('+0.64');
    expect(formatSigned(-0.31)).toBe(`${M}0.31`);
    expect(formatSigned(-0.001)).toBe('0.00');
  });
});

describe('years and dates', () => {
  it('splits decimal years', () => {
    expect(yearMonth(2032.3)).toEqual({ year: 2032, month: 4 });
    expect(yearMonth(2027.0)).toEqual({ year: 2027, month: 1 });
    expect(yearMonth(2030.9999999999)).toEqual({ year: 2031, month: 1 });
    expect(yearMonth(2031.95)).toEqual({ year: 2031, month: 12 });
  });
  it('formats readable and compact dates', () => {
    expect(formatYearMonth(2032.3)).toBe('2032 年 4 月');
    expect(formatYearMonth(2031.0)).toBe('2031 年 1 月');
    expect(formatYearCompact(2032.3)).toBe('2032/4');
    expect(formatYearTick(2035)).toBe('2035');
    expect(formatYearTick(2035, true)).toBe('’35');
    expect(formatYearMonth(NaN)).toBe('—');
  });
  it('formats durations', () => {
    expect(formatDuration(5 / 365.25)).toBe('5 天');
    expect(formatDuration(3 / 52)).toBe('3 周');
    expect(formatDuration(0.7)).toBe('8 个月');
    expect(formatDuration(1.25)).toBe('1 年 3 个月');
    expect(formatDuration(1.0)).toBe('1 年');
    expect(formatDuration(3.4)).toBe('3.4 年');
    expect(formatDuration(12.3)).toBe('12 年');
  });
});

describe('time-horizon hours', () => {
  it('formats hours', () => {
    expect(formatHours(40)).toBe('40 h');
    expect(formatHours(1240)).toBe('1,240 h');
    expect(formatHours(9000)).toBe('9,000 h');
    expect(formatHours(263_106)).toBe('263,000 h');
    expect(formatHours(2.5e6)).toBe('2.5e6 h');
  });
  it('converts to person-time', () => {
    expect(formatPersonTime(40)).toBe('约 1 人周');
    expect(formatPersonTime(1240)).toBe('约 7.4 人月');
    expect(formatPersonTime(9000)).toBe('约 4.5 人年');
    expect(formatPersonTime(250_000)).toBe('约 125 人年');
    expect(formatHoursWithWork(9000)).toBe('9,000 h（约 4.5 人年）');
  });
});
