// GameShell.tsx — 游戏模式的外壳：没开局时是开局页；开局后是顶部状态栏（流速、关键数、阶段门槛、新事件提示）、
// 中间场景（Canvas，SceneView.tsx）+ 页签内容（自己滚动）、底部六个页签、决策弹层和菜单。
// 生命周期：有局时跑墙钟循环（loop.ts）和自动保存（每 10 秒，页面隐藏时再存一次）；离开游戏页时存一次并停下。

import { useEffect, useState } from 'preact/hooks';
import { Tabs, TabPanel } from '../components/Segmented';
import { Card } from '../components/Basics';
import { navigate } from '../router';
import { gameStore, saves, useGame, useGameMeta } from './session';
import { startLoop } from './loop';
import { StatusBar, PhaseProgress } from './StatusBar';
import { DecisionSheet } from './DecisionSheet';
import { EventToast } from './EventLog';
import { SaveMenu } from './SaveMenu';
import { StartScreen } from './StartScreen';
import { CompanyTab } from './CompanyTab';
import { LaunchTab } from './LaunchTab';
import { BuildTab } from './BuildTab';
import { SceneView } from './SceneView';
import { DataTab } from './DataTab';
import { ResearchTab } from './ResearchTab';
import { WorldTab } from './WorldTab';
import { OptimusTab } from './OptimusTab';
import { MoonTab } from './MoonTab';
import { DeepSpaceTab } from './DeepSpaceTab';
import { selectDeepSpaceBadge } from '../../sim/selectors';
import { EndingScreen, RunModeBar, useRunView } from './EndingScreen';   // M5 H5b：结局画面与旁观条
import { RevealPage } from '../reveal/RevealPage';                      // M5 H5b：揭晓页

export type GameTab = 'company' | 'launch' | 'build' | 'optimus' | 'research' | 'moon' | 'deepspace' | 'world' | 'data';

interface TabSpec {
  value: GameTab;
  label: string;
  title: string;
  /** 从哪个阶段起出现在底栏（没写 = 一直在）。 */
  minPhase?: number;
  /** 还没做的部分（M3 起），按 PLAN.md「UI/UX」。 */
  later?: string[];
}

export const GAME_TABS: TabSpec[] = [
  { value: 'company', label: '公司', title: '公司' },
  { value: 'launch', label: '发射', title: '发射' },
  { value: 'build', label: '建造', title: '建造' },
  { value: 'optimus', label: '机器人', title: 'Optimus' },
  { value: 'research', label: '研究', title: '研究' },
  { value: 'moon', label: '月面', title: '月面' },
  { value: 'deepspace', label: '深空', title: '深空', minPhase: 4 },
  { value: 'world', label: '世界', title: '世界' },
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
    case 'optimus': return <OptimusTab />;
    case 'moon': return <MoonTab />;
    case 'deepspace': return <DeepSpaceTab />;
    case 'research': return <ResearchTab />;
    case 'world': return <WorldTab />;
    case 'data': return <DataTab />;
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
  // 阶段四起底栏多一个“深空”页签，角标写主瓶颈（阶段名在状态栏）；当前正停在深空页签时它一直在
  const deep = useGame(selectDeepSpaceBadge);
  const phase = deep ? deep.phase : 1;
  const barTabs = GAME_TABS.filter((t) => (t.minPhase ?? 0) <= phase || t.value === spec.value);
  const run = useRunView();   // M5 H5b

  // M5 H5b：这一局揭晓之后是揭晓页。key 让它换一个新的容器：否则 Preact 复用局内那个 div，揭晓页停在旁观时的滚动位置（调度方合入时补）
  if (meta.hasGame && run?.over) return <div class="game game--start" key="reveal"><RevealPage /></div>;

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
        <RunModeBar />
        <EventToast />
      </header>

      <div class="game__main">
        <SceneView />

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
          tabs={barTabs.map((t) => ({ value: t.value, label: t.label, badge: t.value === 'deepspace' && deep ? deep.bottleneckLabel || undefined : undefined }))}
          onChange={(v) => navigate(`/game/${v}`)}
        />
      </nav>

      {run?.endingDecisionId ? <EndingScreen /> : <DecisionSheet />}
      <SaveMenu open={menuOpen} onClose={() => setMenuOpen(false)} />
    </div>
  );
}
