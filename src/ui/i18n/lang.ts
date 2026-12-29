// lang.ts — 界面语言：按浏览器语言自动选，手工切换后记在 localStorage。没有依赖。
//
// 用法：界面文字就地写成 t('中文', 'English')，两种语言放在一起，改一处就看得见另一处。
// 按键查的名称（里程碑、参数、观测量…）的英文在 en.ts；数据里的中文（priors.ts 等）不动，免得改变模型指纹。
//
// 两个概念：
// - 用户选的语言（userLang）：顶栏用它，也是推演报告的语言。
// - 当前页面的语言（pageLang）：t() 和 format.ts 用它。组件样例页只有中文，由 App 在渲染时设定。
// 模拟层写的中文（日志、决策、选择器里的名称）不在这里翻，见 simText.ts。
// 不在浏览器里（测试、命令行工具）时默认中文，不看运行环境的语言。

import { useEffect, useState } from 'preact/hooks';

export type Lang = 'zh' | 'en';

export const LANG_KEY = 'wl.lang';

/** 按浏览器的语言偏好顺序取第一个支持的（中文或英文）；都不支持时用英文。 */
export function detectLang(preferred: readonly string[]): Lang {
  for (const p of preferred) {
    const base = p.toLowerCase().split(/[-_]/)[0];
    if (base === 'zh' || base === 'en') return base;
  }
  return 'en';
}

let userLang: Lang = 'zh';
let pageLang: Lang = 'zh';
const listeners = new Set<(l: Lang) => void>();

const isLang = (x: unknown): x is Lang => x === 'zh' || x === 'en';

/** 页面启动时调用一次：手工选过的优先，否则看浏览器语言。 */
export function initLang(): void {
  let saved: string | null = null;
  try { saved = localStorage.getItem(LANG_KEY); } catch { /* 存储不可用：按浏览器语言 */ }
  userLang = isLang(saved) ? saved : detectLang(navigator.languages?.length ? navigator.languages : [navigator.language ?? '']);
  pageLang = userLang;
}

/** 手工切换：立即生效并记住。 */
export function setUserLang(l: Lang): void {
  userLang = l;
  try { localStorage.setItem(LANG_KEY, l); } catch { /* 存不了：这次访问仍然生效 */ }
  for (const fn of listeners) fn(l);
}

/** 用户选的语言，切换时重新渲染。 */
export function useUserLang(): Lang {
  const [l, set] = useState<Lang>(userLang);
  useEffect(() => {
    listeners.add(set);
    return () => { listeners.delete(set); };
  }, []);
  return l;
}

/** 设定当前页面的语言（App 渲染子页面之前调用；测试也用它）。 */
export function setPageLang(l: Lang): void { pageLang = l; }

export function getLang(): Lang { return pageLang; }

/** 按当前页面的语言取一种写法。 */
export function t<A, B>(zh: A, en: B): A | B {
  if (pageLang !== 'en') return zh;
  return typeof en === 'string' ? singular(en) as B & string : en;
}

/** 英文单复数：模板里一律写复数，数值正好是 1 时改成单数（1 days → 1 day）。 */
export function singular(en: string): string {
  return en.replace(/(^|[^\d.,\u2013-])1 (day|week|month|year|quarter|cycle|slot|time|person-year|refueling|flight|satellite|kit|project|line|layer|node|batch|unit|pad|question|run|reading|round|item|module|driver|prerequisite|failure|order|character)(e?)s\b/g,
    (_, pre: string, unit: string) => `${pre}1 ${unit}`);
}

/**
 * 模块顶层的名称列表：每次读取时按当前语言取，不会在导入时定死。
 * 顶层的单个字符串同理要写成函数或 getter，不能直接写 const X = t(…)。
 */
export function tList(zh: readonly string[], en: readonly string[]): readonly string[] {
  return new Proxy([...zh], { get: (_, k) => Reflect.get(pageLang === 'en' ? en : zh, k) });
}

export const HTML_LANG: Record<Lang, string> = { zh: 'zh-CN', en: 'en' };
