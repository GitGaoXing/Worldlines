// simText.ts — 模拟层写的中文（日志、决策、选择器里的名称和说明、错误信息）在英文界面上的显示。
//
// 模拟层和存档只有中文，这里只在显示时翻译，不改状态，也不影响计算：
//   tx('「月面基地」完工：…')        // 一条文字
//   txView(view)                     // 一个选择器视图里的全部文字（unit 字段是单位代码，不翻，由 units.ts 换算）
//   localized(previewSpsBuild)       // 把返回视图的函数包一层
// 中文界面上三者都原样返回。对照表在 simEn.ts。

import { formatGameDate as formatGameDateZh } from '../../sim/calendar';
import { phaseName as phaseNameZh } from '../../sim/phases';
import { formatCount, formatIsoDate, formatUsd } from '../format';
import { getLang, singular } from './lang';
import { CATS, PRIORS } from '../../data/priors';
import { CAT_EN, PARAMS_EN } from './en';
import { SIM_EN } from './simEn';

const HAN = /\p{Script=Han}/u;
const CJK = /[\p{Script=Han}，。；：、（）「」“”？！]/u;
const HOLE = /\{(\d+)\}/;

interface Pattern { res: RegExp[]; key: string; order: number[]; en: string; weight: number }

const exact = new Map<string, string>();
const patterns: Pattern[] = [];
// 先验和工作类别的名称按键查 en.ts，不重复写
for (const p of PRIORS) if (PARAMS_EN[p.key]) exact.set(p.label, PARAMS_EN[p.key].label);
for (const c of CATS) if (CAT_EN[c.key]) exact.set(c.label, CAT_EN[c.key]);
for (const [zh, en] of SIM_EN) {
  if (!HOLE.test(zh)) { exact.set(zh, en); continue; }
  const parts = zh.split(/\{(\d+)\}/);
  const lits = parts.filter((_, i) => i % 2 === 0);
  if (!lits.some((l) => CJK.test(l))) continue;
  // 两个占位符挨着时切法不唯一：后一个通常是可有可无的补充（「，少 62%」），先按标点切，再试整段归前一个，最后按最短切
  const src = (tail: string) => parts.map((p, i) => (i % 2 ? (i > 1 && parts[i - 1] === '' ? tail : '(.*?)')
    : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  patterns.push({
    res: [...new Set(['((?:[，。；、：（].*?)?)', '()', '(.*?)'].map(src))].map((x) => new RegExp(`^${x}$`, 'su')), en,
    key: lits.reduce((a, b) => (b.length > a.length ? b : a)),
    order: parts.filter((_, i) => i % 2).map(Number),
    weight: lits.join('').length,
  });
}
// 固定文字越长的模板越具体，先试
patterns.sort((a, b) => b.weight - a.weight);

const SCALE: Readonly<Record<string, number>> = { 万亿: 1e12, 亿: 1e8, 万: 1e4, 千: 1e3 };
const PER: Readonly<Record<string, string>> = { 年: '/yr', 月: '/month', 日: '/day', 天: '/day' };
const COUNTED: Readonly<Record<string, string>> = {
  天: 'days', 周: 'weeks', 个月: 'months', 年: 'years', 小时: 'hours', 轮: 'cycles', 人年: 'person-years', 台: 'units', 片: 'wafers', 颗: 'satellites', 级: 'levels', 项: 'items', 个: '', 次: '', 件: '', 批: 'batches',
};

/** 单独一个带单位的数或日期；认不出返回 null。 */
function value(zh: string): string | null {
  let m = /^(\d{4}) 年 (\d+) 月 (\d+) 日$/.exec(zh);
  if (m) return formatIsoDate(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
  m = /^(\d{4}) 年$/.exec(zh);
  if (m) return m[1];
  m = /^([+−-]?)([\d,]+(?:\.\d+)?) ?(万亿|亿|万|千)? ?(美元|吨|片|m³|FLOP\/s|[kMGT]?Wh?|天|周|个月|年|小时|轮|人年|台|颗|级|项|个|次|件|批)?(?:\/(年|月|日|天))?$/.exec(zh);
  if (!m || !(m[3] || m[4])) return null;
  const n = Number(m[2].replace(/,/g, '')) * (m[3] ? SCALE[m[3]] : 1), per = m[5] ? PER[m[5]] : '';
  if (m[4] === '美元') return `${m[1]}${formatUsd(n)}${per}`;
  const num = m[3] ? formatCount(n) : m[2];
  const unit = m[4] === undefined ? '' : m[4] === '吨' ? 't' : COUNTED[m[4]] ?? m[4];
  return singular(`${m[1]}${num}${unit && ` ${unit}`}${per}`);
}

const PUNCT: Readonly<Record<string, string>> = { '，': ', ', '。': '. ', '；': '; ', '：': ': ', '、': ', ', '？': '? ', '！': '! ', '（': ' (', '）': ')', '「': '“', '」': '”' };
const SEPARATORS = ['。', '；', '，', '、', '：', '（', '）', '/', ' · ', ' → ', ' '];

const memo = new Map<string, string | null>();
/** 缓存条数上限：带日期和数字的文字每天都变，满了就清空重来。 */
const MEMO_MAX = 20_000;

function lookup(zh: string): string | null {
  if (!CJK.test(zh)) return zh;
  const hit = memo.get(zh);
  if (hit !== undefined) return hit;
  if (memo.size > MEMO_MAX) memo.clear();
  const r = resolve(zh);
  memo.set(zh, r);
  return r;
}

function resolve(zh: string): string | null {
  const e = exact.get(zh) ?? value(zh);
  if (e !== null && e !== undefined) return e;
  if (!HAN.test(zh)) return zh.replace(/[，。；：、？！（）「」]/g, (c) => PUNCT[c]);
  if (/^\s|\s$/.test(zh)) {
    const core = lookup(zh.trim());
    return core === null ? null : zh.replace(zh.trim(), () => core);
  }
  for (const p of patterns) {
    if (!zh.includes(p.key)) continue;
    for (const re of p.res) {
      const m = re.exec(zh);
      if (!m) continue;
      const args: string[] = [];
      let ok = true;
      for (let i = 0; i < p.order.length && ok; i++) {
        const a = lookup(m[i + 1]);
        if (a === null) ok = false; else args[p.order[i]] = a;
      }
      if (ok) return p.en.replace(/\{(\d+)\}/g, (_, i: string) => args[Number(i)] ?? '');
    }
  }
  // 「名称」：引号里的名称单独翻
  const quoted = /^「([^「」]*)」$/.exec(zh);
  if (quoted) { const q = lookup(quoted[1]); return q === null ? null : `“${q}”`; }
  // 分支「节点」
  const named = /^([^「」]+)「([^「」]*)」$/.exec(zh);
  if (named) {
    const a = lookup(named[1]), b = lookup(named[2]);
    if (a !== null && b !== null) return `${a}: ${b}`;
  }
  // 后面跟一个括号注
  for (let i = zh.endsWith('）') ? zh.lastIndexOf('（') : -1; i > 0; i = zh.lastIndexOf('（', i - 1)) {
    const a = lookup(zh.slice(0, i)), b = lookup(zh.slice(i));
    if (a !== null && b !== null) return `${a} ${b}`;
  }
  // 几句话接在一起：在句号后断开
  for (let i = zh.indexOf('。'); i >= 0 && i < zh.length - 1; i = zh.indexOf('。', i + 1)) {
    const a = lookup(zh.slice(0, i + 1)), b = a === null ? null : lookup(zh.slice(i + 1));
    if (a !== null && b !== null) return `${a} ${b}`;
  }
  // 几段拼起来的文字：按标点从大到小拆开，每段都翻得出才算
  for (const sep of SEPARATORS) {
    if (!zh.includes(sep) || zh === sep) continue;
    const parts = zh.split(sep).map((s) => (s === '' ? '' : lookup(s)));
    if (parts.every((s): s is string => s !== null)) return parts.join(PUNCT[sep] ?? sep);
  }
  // 名称后面跟编号或数值：「地面数据中心 3」「发射 3%」「月面掩体 9.6 万 m³」「…第 5 级」
  const numbered = /^(.*?[^\d\s.,]) ?((?:第 )?\d.*)$/u.exec(zh);
  if (numbered) {
    const n = lookup(numbered[1]), v = lookup(numbered[2]);
    if (n !== null && v !== null) return `${n} ${v}`;
  }
  // 英文名直接接中文：「Boring私募」
  const latin = /^([\x21-\x7e][\x20-\x7e]*?) ?(\p{Script=Han}.*)$/u.exec(zh);
  if (latin) { const n = lookup(latin[2]); if (n !== null) return `${latin[1]} ${n}`; }
  return null;
}

/** 序数词：1st、2nd、3rd、11th。 */
function ordinal(n: number): string {
  const d = n % 100 >= 11 && n % 100 <= 13 ? 0 : n % 10;
  return `${n}${['th', 'st', 'nd', 'rd'][d] ?? 'th'}`;
}

/** 拼接留下的多余空格、标点和大小写。 */
function tidy(s: string): string {
  return singular(s.replace(/ {2,}/g, ' ').replace(/ ([,;:.](?:\s|$))/g, '$1').replace(/([.;,:]) ?\.(?=\s|$)/g, '.').replace(/\( /g, '(')
    .replace(/([a-z%)”]\.)(?=[A-Z“])/g, '$1 ')
    .replace(/(\. )([a-z])(?=[a-z’]* )/g, (_, dot: string, c: string) => dot + c.toUpperCase())
    .replace(/([a-z%)]; )(The|A|An|It) /g, (_, sep: string, w: string) => `${sep}${w.toLowerCase()} `)
    .replace(/\b(\d+)th\b/g, (_, n: string) => ordinal(Number(n)))
    .replace(/\bphase (two|three|four|five|six) node/gi, (m) => m.toLowerCase()));
}

/** 模拟层的一条中文，翻不出来返回 null（测试用它查漏）。数字格式跟着当前语言，所以只在英文界面上调用。 */
export function simToEnglish(zh: string): string | null {
  const r = lookup(zh);
  return r === null ? null : /^\s/.test(zh) ? tidy(r) : tidy(r).trimStart();
}

/** 模拟层的一条文字按当前语言显示；英文界面上翻不出来的照原样显示。 */
export function tx(zh: string): string {
  if (getLang() !== 'en' || !CJK.test(zh)) return zh;
  return simToEnglish(zh) ?? zh;
}

/** 单位代码字段：formatMetric 按中文代码识别，不翻。 */
const UNIT_KEYS = new Set(['unit', 'sizeUnit']);

function walk(v: unknown): unknown {
  if (typeof v === 'string') return tx(v);
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < v.length; i++) {
      const x = walk(v[i]);
      if (x !== v[i]) (out ??= v.slice())[i] = x;
    }
    return out ?? v;
  }
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return v;
  const o = v as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  for (const k of Object.keys(o)) {
    if (UNIT_KEYS.has(k)) continue;
    const x = walk(o[k]);
    if (x !== o[k]) (out ??= { ...o })[k] = x;
  }
  return out ?? v;
}

/** 选择器视图里的全部文字按当前语言显示；没有要翻的就返回同一个对象。 */
export function txView<T>(view: T): T {
  return getLang() === 'en' ? walk(view) as T : view;
}

/** 返回视图的函数包一层：结果里的文字按当前语言显示。 */
export function localized<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return (...args) => txView(fn(...args));
}

/** 游戏日 → 日期：2031 年 4 月 2 日；Apr 2, 2031。 */
export const formatGameDate = localized(formatGameDateZh);
/** 阶段名：阶段二；Phase two。 */
export const phaseName = localized(phaseNameZh);
