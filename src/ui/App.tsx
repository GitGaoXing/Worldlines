// App.tsx — 外壳：顶栏（两个入口：推演 / 游戏，加语言切换）+ 按 hash 路由切换页面。
// 只有推演报告有英文；游戏和组件样例页一律中文，选了英文时在页面上方说明。

import { useEffect } from 'preact/hooks';
import { useHashRoute } from './router';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ReportPage } from './forecast/ReportPage';
import { GalleryPage } from './gallery/GalleryPage';
import { HTML_LANG, setPageLang, setUserLang, useUserLang, type Lang } from './i18n/lang';
import { GAME_TABS, GameShell, type GameTab } from './game/GameShell';

type Section = 'report' | 'game' | 'gallery';

const TITLES: Record<Lang, Record<Section, string>> = {
  zh: { report: '推演报告', game: '游戏', gallery: '组件样例' },
  en: { report: 'Forecast report', game: 'Game', gallery: 'Component gallery' },
};

export function App() {
  const segs = useHashRoute();
  const section: Section = segs[0] === 'game' ? 'game' : segs[0] === 'gallery' ? 'gallery' : 'report';
  const gameTab = (GAME_TABS.some((t) => t.value === segs[1]) ? segs[1] : 'company') as GameTab;

  const lang = useUserLang();
  const en = lang === 'en';
  // 子页面在这之后渲染，t() 和数字格式按它取语言。
  const pageLang: Lang = section === 'report' ? lang : 'zh';
  setPageLang(pageLang);

  useEffect(() => { window.scrollTo(0, 0); }, [section]);
  useEffect(() => {
    document.documentElement.lang = HTML_LANG[lang];
    document.title = `${TITLES[lang][section]} · ${en ? 'Worldlines' : '世界线'}`;
  }, [section, lang]);

  return (
    <div class={`app app--${section}`}>
      <a class="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>
        {en ? 'Skip to content' : '跳到正文'}
      </a>
      <header class="appbar">
        <div class="appbar__inner">
          <a class="appbar__brand" href="#/report">{en ? 'Worldlines' : '世界线'}</a>
          <div class="appbar__right">
            <nav class="appbar__nav" aria-label={en ? 'Main' : '主导航'}>
              <a class={`appbar__link${section === 'report' ? ' is-on' : ''}`} href="#/report" aria-current={section === 'report' ? 'page' : undefined}>{en ? 'Forecast' : '推演'}</a>
              <a class={`appbar__link${section === 'game' ? ' is-on' : ''}`} href="#/game" aria-current={section === 'game' ? 'page' : undefined}>{en ? 'Game' : '游戏'}</a>
            </nav>
            {/* 按钮写的是另一种语言的名字，用那种语言写，看不懂当前语言的人也认得 */}
            <button
              type="button" class="appbar__lang" lang={HTML_LANG[en ? 'zh' : 'en']}
              aria-label={en ? '切换到中文' : 'Switch to English'} onClick={() => setUserLang(en ? 'zh' : 'en')}
            >
              {en ? '中文' : 'EN'}
            </button>
          </div>
        </div>
      </header>
      <main id="main" class="app__main" tabIndex={-1} lang={HTML_LANG[pageLang]}>
        {pageLang !== lang && <p class="lang-note" lang="en">{section === 'game' ? 'The game' : 'This page'} is only available in Chinese for now. The <a class="link" href="#/report">forecast report</a> is in English.</p>}
        {/* key：换到另一个入口时边界重新挂载，出过错的页面不会一直挡着 */}
        <ErrorBoundary key={section}>
          {section === 'report' && <ReportPage />}
          {section === 'gallery' && <GalleryPage />}
          {section === 'game' && <GameShell tab={gameTab} />}
        </ErrorBoundary>
      </main>
    </div>
  );
}
