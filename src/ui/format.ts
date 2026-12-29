// format.ts — 界面上所有数字的格式化。无 DOM，结果与运行环境的区域设置无关，只看当前页面的语言（i18n/lang.ts，默认中文）。
//
// 约定：
// - 负号一律用 U+2212（−），与正文里的减号一致，数字列也能对齐。
// - 有效数字默认 3 位，末尾的 0 去掉（1.50M → 1.5M）。
// - 数值和单位之间留一个空格（12 万、40 h、1.2 GW）；k/M/G… 这类前缀紧贴数字（1.23M）。

import { getLang, t as tr } from './i18n/lang';

const MINUS = '−';

/** 千位分组：1234567 → "1,234,567"。只处理整数部分。 */
export function groupDigits(intText: string): string {
  return intText.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 按小数位数舍入并去掉末尾的 0，整数部分千位分组。不处理符号。 */
function fixedTrim(abs: number, decimals: number, group = true): string {
  let s = abs.toFixed(decimals);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  const [i, f] = s.split('.');
  const ii = group ? groupDigits(i) : i;
  return f ? `${ii}.${f}` : ii;
}

/** 保留 sig 位有效数字所需的小数位数（abs ≥ 1 时）。 */
function decimalsFor(abs: number, sig: number): number {
  if (abs === 0) return 0;
  const intDigits = Math.floor(Math.log10(abs)) + 1;
  return Math.max(0, sig - intDigits);
}

function sign(x: number): string {
  return x < 0 ? MINUS : '';
}

/** 有效数字舍入（返回数值）。 */
function roundSig(x: number, sig: number): number {
  if (x === 0 || !Number.isFinite(x)) return x;
  return Number(x.toPrecision(sig));
}

/** 科学计数：1.23e27。尾数去掉末尾的 0（1e15，而不是 1.00e15）。 */
export function formatSci(x: number, sig = 3): string {
  if (!Number.isFinite(x)) return formatNonFinite(x);
  if (x === 0) return '0';
  const [m, e] = Math.abs(x).toExponential(sig - 1).split('e');
  const mant = m.includes('.') ? m.replace(/0+$/, '').replace(/\.$/, '') : m;
  const exp = Number(e);
  return `${sign(x)}${mant}e${exp < 0 ? MINUS + Math.abs(exp) : exp}`;
}

function formatNonFinite(x: number): string {
  if (Number.isNaN(x)) return '—';
  return x > 0 ? '∞' : `${MINUS}∞`;
}

/** 一般数值：保留 sig 位有效数字，千位分组，不加单位前缀。 */
export function formatNumber(x: number, sig = 3): string {
  if (!Number.isFinite(x)) return formatNonFinite(x);
  const r = roundSig(x, sig);
  const abs = Math.abs(r);
  if (abs === 0) return '0';
  if (abs < 1e-3) return formatSci(r, sig);
  if (abs < 1) return sign(r) + fixedTrim(abs, sig - 1 - Math.floor(Math.log10(abs)));
  return sign(r) + fixedTrim(abs, decimalsFor(abs, sig));
}

const SI_PREFIXES = ['', 'k', 'M', 'G', 'T', 'P', 'E'] as const;

/**
 * 计划里的大数规则：k / M / G / T / P / E，再往上用科学计数（1.23e27）。
 * 小于 1000 的数按有效数字显示；小于 0.001 的数用科学计数。
 */
export function formatBig(x: number, sig = 3): string {
  if (!Number.isFinite(x)) return formatNonFinite(x);
  const r = roundSig(x, sig);
  const abs = Math.abs(r);
  if (abs < 1000) return formatNumber(r, sig);
  const tier = Math.floor(Math.log10(abs) / 3);
  if (tier >= SI_PREFIXES.length) return formatSci(r, sig);
  const scaled = abs / Math.pow(1000, tier);
  return `${sign(r)}${fixedTrim(scaled, decimalsFor(scaled, sig), false)}${SI_PREFIXES[tier]}`;
}

/** 中文数量单位：万、亿、万亿。 */
const CN_UNITS: readonly [number, string][] = [
  [1e12, '万亿'],
  [1e8, '亿'],
  [1e4, '万'],
];

/** 英文数量单位。 */
const EN_UNITS: readonly [number, string][] = [
  [1e12, 'trillion'],
  [1e9, 'billion'],
  [1e6, 'million'],
];

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const plural = (text: string, unit: string): string => `${text} ${unit}${text === '1' ? '' : 's'}`;

/** 一个中文单位里的数值：≥100 不留小数，≥10 留 1 位，否则 2 位；去掉末尾的 0。 */
function cnScaled(scaled: number): string {
  const d = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return fixedTrim(scaled, d);
}

/** 英文：把 abs 拆成「数值 + 单位」，一百万以下不用单位；舍入后进位到下一级（999.9995 million → 1 billion）。 */
function enSplit(abs: number): { text: string; unit: string } | null {
  for (let i = 0; i < EN_UNITS.length; i++) {
    const [base, unit] = EN_UNITS[i];
    if (abs >= base * 0.9995) return { text: cnScaled(abs / base), unit };
  }
  return null;
}

/** 把 abs 拆成「数值 + 中文单位」；舍入后进位到下一级单位（9,999.6 万 → 1 亿）。 */
function cnSplit(abs: number): { text: string; unit: string } | null {
  for (let i = 0; i < CN_UNITS.length; i++) {
    const [base, unit] = CN_UNITS[i];
    if (abs >= base * 0.99995) {
      const text = cnScaled(abs / base);
      if (Number(text.replace(/,/g, '')) >= 1e4 && i > 0) {
        // 进位：10,000 万 → 1 亿
        const [upBase, upUnit] = CN_UNITS[i - 1];
        return { text: cnScaled(abs / upBase), unit: upUnit };
      }
      return { text, unit };
    }
  }
  return null;
}

/** 计数（人、台、用户）：8,000、12 万、6,400 万、28 亿；到 1 亿亿以上用科学计数。 */
export function formatCount(n: number): string {
  if (!Number.isFinite(n)) return formatNonFinite(n);
  const abs = Math.abs(n);
  if (abs >= 1e16) return formatSci(n);
  const cn = getLang() === 'en' ? enSplit(abs) : cnSplit(abs);
  if (!cn) return sign(n) + fixedTrim(abs, abs < 10 ? 1 : 0);
  return `${sign(n)}${cn.text} ${cn.unit}`;
}

/**
 * 金额（美元），按中文读者的习惯：9,500 美元、3.2 万美元、1,500 亿美元、1.2 万亿美元。
 * 英文写成 $150 billion。到 1 万万亿（1e16）以上，中文单位已经不好读，改用大数规则：12P 美元、1.23e21 美元。
 */
export function formatUsd(x: number, opts: { unit?: boolean } = {}): string {
  if (!Number.isFinite(x)) return formatNonFinite(x);
  const abs = Math.abs(x);
  if (getLang() === 'en') {
    const u = abs >= 1e16 ? null : enSplit(abs);
    const body = abs >= 1e16 ? formatSci(abs) : u ? `${u.text} ${u.unit}` : fixedTrim(abs, abs < 100 ? 2 : 0);
    return `${sign(x)}${opts.unit === false ? '' : '$'}${body}`;
  }
  const suffix = opts.unit === false ? '' : '美元';
  if (abs >= 1e16) return `${formatBig(x)}${suffix ? ' ' + suffix : ''}`;
  const cn = cnSplit(abs);
  if (!cn) return `${sign(x)}${fixedTrim(abs, abs < 100 ? 2 : 0)}${suffix ? ' ' + suffix : ''}`;
  return `${sign(x)}${cn.text} ${cn.unit}${suffix}`;
}

const POWER_UNITS = ['W', 'kW', 'MW', 'GW', 'TW'] as const;

/** 功率：W → kW → MW → GW → TW，再往上用科学计数（1e15 W、1e26 W）。 */
export function formatPower(watts: number, sig = 3): string {
  if (!Number.isFinite(watts)) return formatNonFinite(watts);
  const r = roundSig(watts, sig);
  const abs = Math.abs(r);
  if (abs < 1) return `${formatNumber(r, sig)} W`;
  const tier = Math.floor(Math.log10(abs) / 3);
  if (tier >= POWER_UNITS.length) return `${formatSci(r, sig)} W`;
  const scaled = abs / Math.pow(1000, tier);
  return `${sign(r)}${fixedTrim(scaled, decimalsFor(scaled, sig))} ${POWER_UNITS[tier]}`;
}

/**
 * 百分比（输入是 0–1 的份额）。两端多给精度：0.4%、2.9%、12%、99.6%；
 * 极端值写成 <0.1% 和 >99.9%，只有精确的 0 和 1 才写 0% 和 100%。
 */
export function formatPct(p: number, opts: { decimals?: number } = {}): string {
  if (!Number.isFinite(p)) return formatNonFinite(p);
  if (opts.decimals !== undefined) return `${sign(p)}${fixedTrim(Math.abs(p) * 100, opts.decimals)}%`;
  if (p === 0) return '0%';
  if (p === 1) return '100%';
  if (p < 0 || p > 1) return `${sign(p)}${fixedTrim(Math.abs(p) * 100, 0)}%`;
  if (p < 0.001) return '<0.1%';
  if (p > 0.999) return '>99.9%';
  const pct = p * 100;
  if (pct < 9.95) return `${fixedTrim(pct, 1)}%`;
  if (pct > 99) return `${fixedTrim(pct, 1)}%`;
  return `${fixedTrim(pct, 0)}%`;
}

/** 带符号的数（相关系数、变化量）：+0.64、−0.31、0。 */
export function formatSigned(x: number, decimals = 2): string {
  if (!Number.isFinite(x)) return formatNonFinite(x);
  const t = Math.abs(x).toFixed(decimals);
  if (Number(t) === 0) return (0).toFixed(decimals);
  return `${x < 0 ? MINUS : '+'}${t}`;
}

// ============================================================================
// 时间
// ============================================================================

/** 小数年拆成年和月（1–12）。2032.3 → { year: 2032, month: 4 }。 */
export function yearMonth(t: number): { year: number; month: number } {
  // 加一个很小的量，避免 2032.9999999 这类浮点误差把 1 月算成上一年 12 月
  const tt = t + 1e-9;
  const year = Math.floor(tt);
  const month = Math.min(12, Math.floor((tt - year) * 12) + 1);
  return { year, month };
}

/** 日历日期串 “2026-12-12” → “2026 年 12 月 12 日”；不是这个格式就原样返回。只拆字符串，不经 Date，免得时区挪一天。 */
export function formatIsoDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  if (getLang() === 'en') return `${EN_MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}, ${m[1]}`;
  return `${m[1]} 年 ${Number(m[2])} 月 ${Number(m[3])} 日`;
}

/** 小数年 → “2032 年 4 月”；英文 “Apr 2032”。 */
export function formatYearMonth(t: number): string {
  if (!Number.isFinite(t)) return '—';
  const { year, month } = yearMonth(t);
  return tr(`${year} 年 ${month} 月`, `${EN_MONTHS[month - 1]} ${year}`);
}

/** 小数年的紧凑形式，用于坐标轴读数和表格：2032.3 → “2032/4”；英文写 “Apr 2032”（2032/4 英文读者容易读成比值）。 */
export function formatYearCompact(t: number): string {
  if (!Number.isFinite(t)) return '—';
  const { year, month } = yearMonth(t);
  return tr(`${year}/${month}`, `${EN_MONTHS[month - 1]} ${year}`);
}

/** 坐标轴的年份刻度：2032 → “2032”；short 时 → “’32”（同一世纪内的窄屏刻度）。 */
export function formatYearTick(year: number, short = false): string {
  const y = Math.round(year);
  if (!short) return String(y);
  return `’${String(y % 100).padStart(2, '0')}`;
}

/** 时长（年）：5 天、3 周、8 个月、1 年 3 个月、3.4 年。 */
export function formatDuration(years: number): string {
  if (!Number.isFinite(years)) return '—';
  const neg = years < 0 ? MINUS : '';
  const y = Math.abs(years);
  const days = y * 365.25;
  if (getLang() === 'en') {
    if (days < 14) return neg + plural(String(Math.max(0, Math.round(days))), 'day');
    if (days < 60) return neg + plural(String(Math.round(days / 7)), 'week');
    const mo = Math.round(y * 12);
    if (mo < 12) return neg + plural(String(mo), 'month');
    if (y < 2) return neg + plural('1', 'year') + (mo > 12 ? ` ${plural(String(mo - 12), 'month')}` : '');
    return neg + plural(fixedTrim(y, y < 10 ? 1 : 0), 'year');
  }
  if (days < 14) return `${neg}${Math.max(0, Math.round(days))} 天`;
  if (days < 60) return `${neg}${Math.round(days / 7)} 周`;
  const months = Math.round(y * 12);
  if (months < 12) return `${neg}${months} 个月`;
  if (y < 2) {
    const m = months - 12;
    return m === 0 ? `${neg}1 年` : `${neg}1 年 ${m} 个月`;
  }
  return `${neg}${fixedTrim(y, y < 10 ? 1 : 0)} 年`;
}

/** 一个人周、人月、人年的工时（按每周 40 h、每年 2,000 h 计）。 */
export const HOURS_PER_PERSON_WEEK = 40;
export const HOURS_PER_PERSON_YEAR = 2000;
export const HOURS_PER_PERSON_MONTH = HOURS_PER_PERSON_YEAR / 12;

/** 时间跨度读数（小时）：40 h、1,240 h、263,000 h；百万小时以上用科学计数。 */
export function formatHours(h: number): string {
  if (!Number.isFinite(h)) return formatNonFinite(h);
  const abs = Math.abs(h);
  if (abs >= 1e6) return `${formatSci(h)} h`;
  if (abs < 10) return `${formatNumber(h, 2)} h`;
  // 一万以内取整（40 h、1,240 h、9,000 h），再往上 3 位有效数字（263,106 → 263,000 h）
  if (abs < 1e4) return `${sign(h)}${groupDigits(Math.round(abs).toString())} h`;
  return `${formatNumber(h, 3)} h`;
}

/** 把工时折成人力：约 1 人周、约 7.4 人月、约 4.5 人年。 */
export function formatPersonTime(h: number): string {
  if (!Number.isFinite(h) || h <= 0) return '—';
  if (getLang() === 'en') {
    const [n, unit] = h < HOURS_PER_PERSON_MONTH * 0.95 ? [h / HOURS_PER_PERSON_WEEK, 'person-week']
      : h < HOURS_PER_PERSON_YEAR ? [h / HOURS_PER_PERSON_MONTH, 'person-month'] : [h / HOURS_PER_PERSON_YEAR, 'person-year'];
    return `about ${plural(fixedTrim(n, n >= 10 ? 0 : 1), unit)}`;
  }
  if (h < HOURS_PER_PERSON_MONTH * 0.95) return `约 ${fixedTrim(h / HOURS_PER_PERSON_WEEK, h < 10 * HOURS_PER_PERSON_WEEK ? 1 : 0)} 人周`;
  if (h < HOURS_PER_PERSON_YEAR) return `约 ${fixedTrim(h / HOURS_PER_PERSON_MONTH, 1)} 人月`;
  const py = h / HOURS_PER_PERSON_YEAR;
  return `约 ${py >= 100 ? groupDigits(Math.round(py).toString()) : fixedTrim(py, py >= 10 ? 0 : 1)} 人年`;
}

/** 时间跨度读数加人力折算：“9,000 h（约 4.5 人年）”。 */
export function formatHoursWithWork(h: number): string {
  return tr(`${formatHours(h)}（${formatPersonTime(h)}）`, `${formatHours(h)} (${formatPersonTime(h)})`);
}

// ============================================================================
// 游戏界面
// ============================================================================

/**
 * 算力（FLOP/s），按大数规则：850 FLOP/s、12k FLOP/s、3.4E FLOP/s；E 以上用科学计数（1.23e21 FLOP/s）。
 * 前缀紧贴数字（与 formatBig 一致），单位前留一个空格。
 */
export function formatFlops(flopsPerS: number, sig = 3): string {
  if (!Number.isFinite(flopsPerS)) return formatNonFinite(flopsPerS);
  return `${formatBig(flopsPerS, sig)} FLOP/s`;
}

/** 卡尔达舍夫指数：保留两位小数（PLAN「UI/UX」）。0.73、1.05；负数用 U+2212。 */
export function formatKardashev(k: number): string {
  if (!Number.isFinite(k)) return formatNonFinite(k);
  const t = Math.abs(k).toFixed(2);
  return Number(t) === 0 ? '0.00' : `${sign(k)}${t}`;
}
