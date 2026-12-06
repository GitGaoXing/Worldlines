// GameShell.tsx — 游戏模式的外壳：没开局时是开局页；开局后是顶部状态栏（流速、关键数、阶段门槛、新事件提示）、
// 中间场景 + 页签内容（自己滚动）、底部六个页签、决策弹层和菜单。
// 生命周期：有局时跑墙钟循环（loop.ts）和自动保存（每 10 秒，页面隐藏时再存一次）；离开游戏页时存一次并停下。

import { useEffect, useState } from 'preact/hooks';
import { Tabs, TabPanel } from '../components/Segmented';
import { Card } from '../components/Basics';
import { navigate } from '../router';
import { gameStore, saves, useGameMeta } from './session';
import { startLoop } from './loop';
import { StatusBar, PhaseProgress } from './StatusBar';
import { DecisionSheet } from './DecisionSheet';
import { EventLog, EventToast } from './EventLog';
import { SaveMenu } from './SaveMenu';
import { StartScreen } from './StartScreen';
import { CompanyTab } from './CompanyTab';
import { LaunchTab } from './LaunchTab';
import { BuildTab } from './BuildTab';

export type GameTab = 'company' | 'launch' | 'build' | 'research' | 'world' | 'data';

interface TabSpec {
  value: GameTab;
  label: string;
  title: string;
  /** 还没做的部分（M3 起），按 PLAN.md「UI/UX」。 */
  later?: string[];
}

export const GAME_TABS: TabSpec[] = [
  { value: 'company', label: '公司', title: '公司' },
  { value: 'launch', label: '发射', title: '发射' },
  { value: 'build', label: '建造', title: '建造' },
  { value: 'research', label: '研究', title: '研究', later: ['科技树', 'Grok 相对前沿的位置与研究投入'] },
  { value: 'world', label: '世界', title: '世界', later: ['前沿对手', '六类工作的替代率', '信号面板：带噪声的观测折算成隐藏参数的可信区间'] },
  { value: 'data', label: '数据', title: '数据', later: ['瓶颈分析：资金、芯片、电力、发射、人手里最紧的一环', '历史曲线与年终预测题的记录'] },
];

function LaterNote({ items }: { items: string[] }) {
  return (
    <div class="later">
      <div class="game__panel-head"><span class="chip chip--neutral">M3 起可用</span></div>
      <ul class="plain-list">{items.map((i) => <li>{i}</li>)}</ul>
    </div>
  );
}

function TabContent({ spec }: { spec: TabSpec }) {
  switch (spec.value) {
    case 'company': return <CompanyTab />;
    case 'launch': return <LaunchTab />;
    case 'build': return <BuildTab />;
    case 'data': return (
      <div class="tab-body">
        <Card title="事件日志" subtitle="最新的在前；绿色是好消息，红色是坏消息。" level={3}>
          <EventLog />
        </Card>
        <LaterNote items={spec.later ?? []} />
      </div>
    );
    default: return <LaterNote items={spec.later ?? []} />;
  }
}

/** 有局时：墙钟循环 + 自动保存；没局时什么都不跑。 */
function useGameLifecycle(hasGame: boolean): void {
  useEffect(() => {
    if (!hasGame) return;
    const stopLoop = startLoop(gameStore);
    saves.startAutosave();
    const onHide = () => { if (document.visibilityState === 'hidden' && gameStore.state) saves.saveNow(); };
    const onPageHide = () => { if (gameStore.state) saves.saveNow(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      stopLoop();
      saves.stopAutosave();
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      if (gameStore.state) saves.saveNow();
    };
  }, [hasGame]);
}

export function GameShell({ tab }: { tab: GameTab }) {
  const meta = useGameMeta();
  const [menuOpen, setMenuOpen] = useState(false);
  useGameLifecycle(meta.hasGame);
  const spec = GAME_TABS.find((t) => t.value === tab) ?? GAME_TABS[0];

  if (!meta.hasGame) {
    return (
      <div class="game game--start">
        <StartScreen />
      </div>
    );
  }

  return (
    <div class="game">
      <header class="game__status" aria-label="状态栏">
        <StatusBar onMenu={() => setMenuOpen(true)} />
        <PhaseProgress />
        <EventToast />
      </header>

      <div class="game__main">
        <section class="game__scene" aria-label="场景视图（占位）">
          <svg class="game__scene-art" viewBox="0 0 200 120" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
            <ellipse cx="100" cy="60" rx="88" ry="34" class="orbit" />
            <ellipse cx="100" cy="60" rx="58" ry="22" class="orbit" />
            <circle cx="100" cy="60" r="16" class="planet" />
          </svg>
          <p class="game__scene-note">场景视图：地球与轨道壳层，随第二波接入。</p>
        </section>

        <TabPanel idPrefix="game" value={spec.value}>
          <div class="game__panel">
            <h2 class="game__panel-title">{spec.title}</h2>
            <TabContent spec={spec} />
          </div>
        </TabPanel>
      </div>

      <nav class="game__tabbar" aria-label="游戏页签">
        <Tabs
          variant="bottom" idPrefix="game" label="游戏页签" active={spec.value}
          tabs={GAME_TABS.map((t) => ({ value: t.value, label: t.label }))}
          onChange={(v) => navigate(`/game/${v}`)}
        />
      </nav>

      <DecisionSheet />
      <SaveMenu open={menuOpen} onClose={() => setMenuOpen(false)} />
    </div>
  );
}
