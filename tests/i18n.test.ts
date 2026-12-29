// i18n.test.ts — 中英双语：语言选择、对照表齐全、模拟层文字都有英文。
//
// 加了新的里程碑、参数、读数或模拟层文字而没写英文时，这里会失败并列出缺的那几条。

import { readdirSync, readFileSync } from 'node:fs';
import { parseAst } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { HYPOTHETICAL_READINGS, REAL_EVENTS, READINGS } from '../src/data/observations';
import { CATS, PRIORS } from '../src/data/priors';
import { POLICY_VARIANTS, withVariant } from '../src/sim/policyVariants';
import { signalPanelInput } from '../src/sim/selectors';
import * as selectors from '../src/sim/selectors';
import type { GameState } from '../src/sim/state';
import { runPhases } from '../tools/simulate';
import { formatIsoDate, formatPower, formatUsd } from '../src/ui/format';
import * as EN from '../src/ui/i18n/en';
import { detectLang, setPageLang, singular, t, tList } from '../src/ui/i18n/lang';
import { SIM_EN } from '../src/ui/i18n/simEn';
import { simToEnglish, tx, txView } from '../src/ui/i18n/simText';

const HAN = /\p{Script=Han}/u;
const CJK = /[\p{Script=Han}，。；：、（）「」？！]/u;

afterEach(() => setPageLang('zh'));

/** 对象里的全部文字（跳过单位代码：它们由 units.ts 换算）。 */
function strings(v: unknown, out: string[] = [], key = ''): string[] {
  if (typeof v === 'string') { if (key !== 'unit' && key !== 'sizeUnit') out.push(v); }
  else if (Array.isArray(v)) for (const x of v) strings(x, out, key);
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) strings(x, out, k);
  return out;
}

describe('选语言', () => {
  it('按浏览器偏好取第一个支持的语言，都不支持时用英文', () => {
    expect(detectLang(['zh-CN', 'en'])).toBe('zh');
    expect(detectLang(['zh-Hant-TW'])).toBe('zh');
    expect(detectLang(['en-US', 'zh'])).toBe('en');
    expect(detectLang(['fr-FR', 'zh-CN'])).toBe('zh');
    expect(detectLang(['ja'])).toBe('en');
    expect(detectLang([])).toBe('en');
  });

  it('t、tList 跟着当前语言走，英文单数去掉 s', () => {
    const list = tList(['甲', '乙'], ['A', 'B']);
    expect([t('天', 'days'), list[0], list.map((x) => x).join()]).toEqual(['天', '甲', '甲,乙']);
    setPageLang('en');
    expect([t('天', 'days'), list[0], list.map((x) => x).join()]).toEqual(['days', 'A', 'A,B']);
    expect(t('1 天', '1 days')).toBe('1 day');
    expect(singular('11 days, 1.1 days, 2–1 days')).toBe('11 days, 1.1 days, 2–1 days');
  });

  it('数字和日期换成英文写法', () => {
    setPageLang('en');
    expect(formatUsd(1.5e12)).toBe('$1.5 trillion');
    expect(formatIsoDate('2027-01-04')).toBe('Jan 4, 2027');
    for (const s of [formatPower(3e9), formatUsd(2e20), formatUsd(12.5)]) expect(s).not.toMatch(CJK);
  });
});

describe('对照表', () => {
  it('参数和工作类别都有英文，英文里没有中文字', () => {
    expect(PRIORS.filter((p) => !EN.PARAMS_EN[p.key]).map((p) => p.key)).toEqual([]);
    expect(CATS.filter((c) => !EN.CAT_EN[c.key]).map((c) => c.key)).toEqual([]);
    expect(strings({ ...EN }).filter((s) => CJK.test(s))).toEqual([]);
  });

  it('每条读数和现实事件都带 labelEn（每周同步加读数时要写）', () => {
    const all = [...READINGS, ...REAL_EVENTS, ...HYPOTHETICAL_READINGS];
    expect(all.filter((o) => !o.labelEn || CJK.test(o.labelEn)).map((o) => o.label)).toEqual([]);
  });

  it('模拟层对照表：占位符两边一致，英文里没有中文字，没有重复', () => {
    const holes = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort().join();
    expect(SIM_EN.filter(([zh, en]) => holes(zh) !== holes(en)).map(([zh]) => zh)).toEqual([]);
    expect(SIM_EN.filter(([, en]) => CJK.test(en)).map(([zh]) => zh)).toEqual([]);
    expect(new Set(SIM_EN.map(([zh]) => zh)).size).toBe(SIM_EN.length);
  });
});

/** 只在程序出错时进错误信息的检查函数：不翻。 */
const INTERNAL = /^(check|validate|assert)|Invariant/;

/** 单位：由 simText.ts 的数值规则和 units.ts 换算，不在对照表里。 */
const UNIT = /^ ?(年|月|日|万|亿|万亿)? ?(吨|美元|m³|kg|m|Wh|次|人年)?(\/(日|周|月|年))? ?$/;

describe('模拟层文字', () => {
  it('源码里的每段中文都在对照表里', () => {
    const known = [...SIM_EN.map(([zh]) => zh), ...PRIORS.map((p) => p.label), ...CATS.map((c) => c.label)].join('\n');
    const missing: string[] = [];
    const files = ['../src/sim/', '../src/save/'].map((d) => new URL(d, import.meta.url))
      .flatMap((dir) => readdirSync(dir).filter((x) => x.endsWith('.ts') && x !== 'invariants.ts').map((f) => ({ f, url: new URL(f, dir) })));
    for (const { f, url } of files) {
      type N = Record<string, unknown> & { type?: string };
      const visit = (n: unknown): void => {
        if (Array.isArray(n)) { n.forEach(visit); return; }
        if (n === null || typeof n !== 'object') return;
        const o = n as N;
        if (o.type === 'ThrowStatement') return;
        if (o.type === 'FunctionDeclaration' && INTERNAL.test((o.id as { name: string }).name)) return;
        const text = o.type === 'Literal' ? o.value : o.type === 'TemplateElement' ? (o.value as { cooked: string }).cooked : null;
        if (typeof text === 'string' && HAN.test(text) && !UNIT.test(text) && !known.includes(text)) missing.push(`${f}: ${text}`);
        for (const k of Object.keys(o)) visit(o[k]);
      };
      visit(parseAst(readFileSync(url, 'utf8'), { lang: 'ts' }));
    }
    expect(missing).toEqual([]);
  });

  it('中文界面原样返回；英文界面保留单位代码，不改原对象', () => {
    const v = { label: '月面掩体', unit: '万吨', list: [1, 2] };
    expect(txView(v)).toBe(v);
    setPageLang('en');
    const e = txView(v);
    expect(e).toEqual({ label: tx('月面掩体'), unit: '万吨', list: v.list });
    expect(e.label).not.toMatch(CJK);
    expect(e.list).toBe(v.list);
    expect(v.label).toBe('月面掩体');
  });

  it('拼接出来的文字：数值、日期、并列、可有可无的补充', () => {
    setPageLang('en');
    for (const [zh, en] of [
      ['2031 年 4 月 2 日', 'Apr 2, 2031'],
      ['106 亿美元', '$10.6 billion'],
      ['科技完成：SpaceX 发射「发射降本迭代」第 5 级', 'Research done: SpaceX launches: Launch cost iterations, level 5'],
    ]) expect(simToEnglish(zh)).toBe(en);
  });

  for (const [id, seed] of [['dyson', 1], ['runaway', 1]] as const) {
    it(`自动玩家走完「${id}」一局，界面视图、决策和日志都有英文`, () => {
      setPageLang('en');
      const missing = new Set<string>();
      const seen = new Set<string>();
      const scan = (v: unknown) => {
        for (const s of strings(v)) {
          const shape = s.replace(/[\d.,]+/g, '#');
          if (!CJK.test(s) || seen.has(shape)) continue;
          seen.add(shape);
          const en = simToEnglish(s);
          if (en === null || CJK.test(en)) missing.add(s);
        }
      };
      let last = -Infinity, lastDecision = '';
      const base = POLICY_VARIANTS[id].policy;
      const policy = (s: GameState) => {
        const d = s.events.pending;
        if (s.day - last >= 30 || (d && d.id !== lastDecision)) {
          last = s.day;
          if (d) lastDecision = d.id;
          scan(selectors.selectAllViews(s)); scan(d);
          const input = signalPanelInput(s);
          expect(txView(input)).toBe(input);
        }
        return base(s);
      };
      withVariant(id, () => runPhases(seed, { line: 'reference', toPhase: 7, maxYears: 120, policy, lean: true }));
      expect(seen.size).toBeGreaterThan(300);
      expect([...missing]).toEqual([]);
    }, 60_000);
  }
});
