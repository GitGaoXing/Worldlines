// App.tsx — 外壳：顶栏（两个入口：推演 / 游戏）+ 按 hash 路由切换页面。

import { useEffect } from 'preact/hooks';
import { useHashRoute } from './router';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ReportPage } from './forecast/ReportPage';
import { GalleryPage } from './gallery/GalleryPage';
import { GAME_TABS, GameShell, type GameTab } from './game/GameShell';

type Section = 'report' | 'game' | 'gallery';

export function App() {
  const segs = useHashRoute();
  const section: Section = segs[0] === 'game' ? 'game' : segs[0] === 'gallery' ? 'gallery' : 'report';
  const gameTab = (GAME_TABS.some((t) => t.value === segs[1]) ? segs[1] : 'company') as GameTab;

  useEffect(() => {
    window.scrollTo(0, 0);
    const titles: Record<Section, string> = { report: '推演报告', game: '游戏', gallery: '组件样例' };
    document.title = `${titles[section]} · Elon Musk 模拟器`;
  }, [section]);

  return (
    <div class={`app app--${section}`}>
      <a class="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>
        跳到正文
      </a>
      <header class="appbar">
        <div class="appbar__inner">
          <a class="appbar__brand" href="#/report">Elon Musk 模拟器</a>
          <nav class="appbar__nav" aria-label="主导航">
            <a class={`appbar__link${section === 'report' ? ' is-on' : ''}`} href="#/report" aria-current={section === 'report' ? 'page' : undefined}>推演</a>
            <a class={`appbar__link${section === 'game' ? ' is-on' : ''}`} href="#/game" aria-current={section === 'game' ? 'page' : undefined}>游戏</a>
          </nav>
        </div>
      </header>
      <main id="main" class="app__main" tabIndex={-1}>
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
