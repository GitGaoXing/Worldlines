// units.ts — 游戏界面专用的格式化：把选择器给的「原始数值 + 单位字符串」变成给玩家看的文字。
//
// 用法（第二波页签）：
//   formatMetric(m.value, m.unit)          // MetricView、ThresholdItem 的 unit 字段直接传进来
//   formatDaysLeft(nc.daysLeft)            // “剩 45 天”“剩 1 年 3 个月”“逾期 12 天”
//   formatGrokGap(v.grokGapOOM, v.grokGapMonths)
// 通用的金额、功率、计数格式化仍在 src/ui/format.ts（formatUsd、formatPower、formatCount、formatFlops）。

import { DAYS_PER_YEAR } from '../../data/balance';
import { dayToDate } from '../../sim/calendar';
import { formatBig, formatCount, formatDuration, formatFlops, formatNumber, formatPct, formatPower, formatSigned, formatUsd, formatYearMonth } from '../format';
import { getLang, t as tr } from '../i18n/lang';
import type { ProjectSizeUnit } from '../../sim/selectors';

/** 计数后接单位：8,000 户；6,400 万户（中文数量单位后不再空格）。 */
function countWith(x: number, unit: string): string {
  const c = formatCount(x);
  if (getLang() === 'en') return `${c}${unit}`;
  return /[万亿]$/.test(c) ? `${c}${unit}` : `${c} ${unit}`;
}

const COUNT_UNITS = new Set(['户', '辆', '台', '人', '颗', '次', '座', '个', '艘']);

/** 单位代码的英文写法（直接接在数字后面，要空格的自带）。计数单位多半不写：旁边的标签已经说了是什么。 */
const UNIT_EN: Readonly<Record<string, string>> = {
  户: ' users', 辆: ' cars', 台: ' units', 人: ' people', 颗: '', 次: '', 座: '', 个: '', 艘: '',
  达标: ' met', 天: ' days', 小时: ' h', 倍: '×', 'm/周': ' m/week', '片/月': ' wafers/month', '人年/年': ' person-years/yr',
};

function unitEn(unit: string): string {
  const whole = UNIT_EN[unit];
  if (whole !== undefined) return whole;
  const m = /^(.*?)(\/年)?$/.exec(unit);
  const base = m?.[1] ?? unit, per = m?.[2] ? '/yr' : '';
  return `${UNIT_EN[base] ?? (base === '' ? '' : ` ${base}`)}${per}`;
}

/** 单独写出来的单位代码（没有数字），如滑杆标题里的「台/年」。 */
export function unitLabel(unit: string): string {
  if (getLang() !== 'en') return unit;
  const money: Readonly<Record<string, string>> = { 美元: '$', '美元/年': '$/yr', '美元/kg': '$/kg', '美元/月': '$/month' };
  return money[unit] ?? ({ 颗: 'satellites', '颗/年': 'satellites/yr', 次: 'times', '次/年': 'per year', 台: 'units', '台/年': 'units/yr' } as Record<string, string | undefined>)[unit] ?? unitEn(unit).trim();
}

/**
 * 选择器的 unit 字符串 → 文字。认得的：W、W/年、Wh/年、FLOP/s、美元、美元/年、美元/kg、kg、kg/年、量级、
 * 计数单位（户 辆 台 人 颗 次…，可带“/年”），空串（无量纲）；其余按“数值 单位”原样拼。
 */
export function formatMetric(value: number, unit: string): string {
  switch (unit) {
    case 'W': return formatPower(value);
    case 'W/年': return tr(`${formatPower(value)}/年`, `${formatPower(value)}/yr`);
    case 'Wh/年': return tr(`${formatPower(value)}h/年`, `${formatPower(value)}h/yr`);
    case 'FLOP/s': return formatFlops(value);
    case '美元': return formatUsd(value);
    case '美元/年': return tr(`${formatUsd(value)}/年`, `${formatUsd(value)}/yr`);
    case '美元/日': return tr(`${formatUsd(value)}/日`, `${formatUsd(value)}/day`);
    case '美元/月': return tr(`${formatUsd(value)}/月`, `${formatUsd(value)}/month`);
    case '美元/kg': return `${formatUsd(value)}/kg`;
    // 吨数到“万”以上用中文数量单位（89.1 万吨），与计数同一规则（M4-H2 合并时补，调度方）
    case 'kg': return value >= 1e4 ? countWith(value / 1e3, tr('吨', ' t')) : `${formatNumber(value)} kg`;
    case 'kg/年': return value >= 1e4 ? `${countWith(value / 1e3, tr('吨', ' t'))}${tr('/年', '/yr')}` : tr(`${formatNumber(value)} kg/年`, `${formatNumber(value)} kg/yr`);
    case '量级': return tr(`${formatSigned(value, 2)} 个量级`, `${formatSigned(value, 2)} orders of magnitude`);
    case '比例': return formatPct(value, { decimals: value > 0 && value < 0.1 ? 1 : 0 });
    case '': return formatNumber(value);
  }
  const base = unit.endsWith('/年') ? unit.slice(0, -2) : unit;
  if (COUNT_UNITS.has(base)) return countWith(value, tr(unit, unitEn(unit)));
  return tr(`${formatNumber(value)} ${unit}`, `${formatNumber(value)}${unitEn(unit)}`);
}

/** 门槛读数：“3 / 10 次”“120 MW / 1 GW”。 */
export function formatProgressPair(value: number, target: number, unit: string): string {
  if (unit === 'W') return `${formatPower(value)} / ${formatPower(target)}`;
  if (unit === '比例') return `${formatShareOf(value)} / ${formatShareOf(target)}`;
  return `${formatNumber(value)} / ${formatMetric(target, unit)}`;
}

/** 距承诺到期还有几天（游戏日）：剩 45 天；剩 1 年 3 个月；今天到期；逾期 12 天。 */
export function formatDaysLeft(days: number): string {
  if (!Number.isFinite(days)) return '—';
  const d = Math.round(days);
  if (d === 0) return tr('今天到期', 'due today');
  const abs = Math.abs(d);
  const text = abs < 60 ? tr(`${abs} 天`, `${abs} days`) : formatDuration(abs / DAYS_PER_YEAR);
  return d < 0 ? tr(`逾期 ${text}`, `overdue by ${text}`) : tr(`剩 ${text}`, `${text} left`);
}

/** Grok 相对前沿：落后 14 个月；领先 3 周；与前沿持平；前沿不动时用量级：落后 0.50 个量级。 */
export function formatGrokGap(gapOOM: number, gapMonths: number | null): string {
  if (gapMonths === null || !Number.isFinite(gapMonths)) {
    if (!Number.isFinite(gapOOM) || Math.abs(gapOOM) < 0.005) return tr('与前沿持平', 'level with the frontier');
    return tr(`${gapOOM < 0 ? '落后' : '领先'} ${Math.abs(gapOOM).toFixed(2)} 个量级`, `${Math.abs(gapOOM).toFixed(2)} orders of magnitude ${gapOOM < 0 ? 'behind' : 'ahead'}`);
  }
  if (Math.abs(gapMonths) < 0.5) return tr('与前沿持平', 'level with the frontier');
  const text = formatDuration(Math.abs(gapMonths) / 12);
  return tr(`${gapMonths < 0 ? '落后' : '领先'} ${text}`, `${text} ${gapMonths < 0 ? 'behind' : 'ahead'}`);
}

/** 游戏日 → 「2028 年 3 月」（区间、到期日用；精确到日的写法见 sim/calendar.formatGameDate）。 */
export function formatMonth(day: number): string {
  const d = dayToDate(day);
  return getLang() === 'en' ? formatYearMonth(d.year + (d.month - 0.5) / 12) : `${d.year} 年 ${d.month} 月`;
}

/** 完工区间：「2028 年 3 月 – 2029 年 1 月」；两端同月时只写一个。 */
export function formatMonthRange(lo: number, hi: number): string {
  const a = formatMonth(lo), b = formatMonth(hi);
  return a === b ? a : `${a} – ${b}`;
}

/** 游戏日数 → 「45 天」「1 年 3 个月」。 */
export function formatDays(days: number): string {
  const d = Math.max(0, Math.round(days));
  return d < 60 ? tr(`${d} 天`, `${d} days`) : formatDuration(d / DAYS_PER_YEAR);
}

/** 项目规模的显示（selectors.ProjectSizeUnit）：W → 「1 GW」，颗/年 → 「400 颗/年」，kg/年 → 「10 万吨/年」，Wh → 「100 GWh」，m³、片/月、台。null = 一次性项目。 */
export function formatProjectSize(unit: ProjectSizeUnit | null, size: number): string {
  switch (unit) {
    case null: return '—';
    case 'W': return formatPower(size);
    case 'Wh': return `${formatPower(size)}h`;
    case 'kg/年': return formatMetric(size, 'kg/年');
    case 'm³': return `${formatNumber(size)} m³`;
    case '片/月': return tr(`${formatNumber(size)} 片/月`, `${formatNumber(size)} wafers/month`);
    case '台': return tr(`${formatNumber(size)} 台`, `${formatNumber(size)}`);
    case '颗/年': case '台/年': return tr(`${formatNumber(size)} ${unit}`, `${formatNumber(size)}/yr`);
  }
}

/** 一个月的游戏日数（流速读数用；只是显示换算，不进模拟）。 */
const DAYS_PER_MONTH = DAYS_PER_YEAR / 12;

/**
 * 流速文字（状态栏）：游戏日 / 现实分钟 → 「约 1 个月/分钟」「约 12 天/分钟」「约 2 年/分钟」；0 = 暂停。
 */
export function formatPace(daysPerMinute: number): string {
  if (!(daysPerMinute > 0)) return tr('暂停', 'paused');
  const d = daysPerMinute;
  if (d >= DAYS_PER_YEAR) return tr(`约 ${formatNumber(d / DAYS_PER_YEAR, 2)} 年/分钟`, `~${formatNumber(d / DAYS_PER_YEAR, 2)} yr/min`);
  if (d >= DAYS_PER_MONTH * 0.95) return tr(`约 ${formatNumber(d / DAYS_PER_MONTH, 2)} 个月/分钟`, `~${formatNumber(d / DAYS_PER_MONTH, 2)} mo/min`);
  return tr(`约 ${formatNumber(d, 2)} 天/分钟`, `~${formatNumber(d, 2)} days/min`);
}

/** 份额 / 比例读数：0.43 → 43%；不到 10% 留一位小数。 */
export function formatShareOf(x: number): string {
  return formatPct(x, { decimals: x > 0 && x < 0.1 ? 1 : 0 });
}

/** 信誉（0–100）取整。 */
export function formatCredibility(c: number): string {
  return Number.isFinite(c) ? String(Math.round(c)) : '—';
}

/** 带宽（bit/s）：数值与单位前缀之间留空格，前缀紧贴 bit/s：56.1 Tbit/s、800 Gbit/s、500 bit/s。 */
export function formatBps(bps: number): string {
  const b = formatBig(bps);
  const m = /^(−?[\d,.]+)([kMGTPE]?)$/.exec(b);
  return m ? `${m[1]} ${m[2]}bit/s` : `${b} bit/s`;
}

/** 人年（劳动量）：31.7 万人年、4,600 人年；到“万”以上用中文数量单位。 */
export function formatPersonYears(x: number): string {
  const c = formatCount(x);
  if (getLang() === 'en') return `${c} person-years`;
  return /[万亿]$/.test(c) ? `${c}人年` : `${c} 人年`;
}
