// GameShell.tsx — 游戏模式的框架：顶部状态栏、中间场景、底部六个页签。
// M2 之前只有框架；每个区域如实写明将来放什么、哪个里程碑接入。

import { Tabs, TabPanel, SegmentedControl } from '../components/Segmented';
import { navigate } from '../router';

export type GameTab = 'company' | 'launch' | 'build' | 'research' | 'world' | 'data';

interface TabSpec {
  value: GameTab;
  label: string;
  title: string;
  milestone: 'M2' | 'M3';
  items: string[];
}

/** 页签内容取自 PLAN.md「UI/UX」与「里程碑」。 */
export const GAME_TABS: TabSpec[] = [
  {
    value: 'company', label: '公司', title: '公司', milestone: 'M2',
    items: ['八家公司的规模与协同', '四条现金流、资本开支、融资与关联交易', '给在建项目公开承诺日期，状态栏显示最近到期的一条'],
  },
  {
    value: 'launch', label: '发射', title: '发射', milestone: 'M2',
    items: ['Starship 的复用次数与发射节奏', '发射计划与入轨成本的学习曲线'],
  },
  {
    value: 'build', label: '建造', title: '建造', milestone: 'M2',
    items: ['卫星和结构的质量配比滑杆', '地面数据中心与并网', '瓶颈提示：发电、散热还是芯片'],
  },
  {
    value: 'research', label: '研究', title: '研究', milestone: 'M3',
    items: ['科技树', 'Grok 相对前沿的位置'],
  },
  {
    value: 'world', label: '世界', title: '世界', milestone: 'M3',
    items: ['前沿对手', '六类工作的替代率', '信号面板：带噪声的观测折算成隐藏参数的可信区间'],
  },
  {
    value: 'data', label: '数据', title: '数据', milestone: 'M3',
    items: ['瓶颈分析：资金、芯片、电力、发射、人手里最紧的一环', '历史曲线与年终预测题的记录'],
  },
];

const STATUS_FIELDS = ['资金', '信誉', '算力', '监督占用', 'Grok 能力', '卡尔达舍夫指数'];

export function GameShell({ tab }: { tab: GameTab }) {
  const spec = GAME_TABS.find((t) => t.value === tab) ?? GAME_TABS[0];
  return (
    <div class="game">
      <header class="game__status" aria-label="状态栏">
        <div class="game__status-row">
          <div class="game__date">
            <span class="game__date-main num">2027 年 1 月 1 日</span>
            <span class="game__date-sub">未开局</span>
          </div>
          <SegmentedControl
            size="sm" label="时间流速" value="pause" onChange={() => {}} disabled
            options={[
              { value: 'pause', label: '暂停' }, { value: 'x1', label: '×1' }, { value: 'x4', label: '×4' }, { value: 'x16', label: '×16' },
            ]}
          />
        </div>
        <dl class="game__metrics">
          {STATUS_FIELDS.map((f) => (
            <div class="game__metric">
              <dt>{f}</dt>
              <dd class="num">—</dd>
            </div>
          ))}
        </dl>
      </header>

      <div class="game__main">
        <section class="game__scene" aria-label="场景视图">
          <svg class="game__scene-art" viewBox="0 0 200 120" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
            <ellipse cx="100" cy="60" rx="88" ry="34" class="orbit" />
            <ellipse cx="100" cy="60" rx="58" ry="22" class="orbit" />
            <circle cx="100" cy="60" r="16" class="planet" />
          </svg>
          <p class="game__scene-note">场景视图：从“地球 + 轨道壳层”开始，随阶段缩放到整个太阳系。M2 接入。</p>
        </section>

        <TabPanel idPrefix="game" value={spec.value}>
          <div class="game__panel">
            <div class="game__panel-head">
              <h2 class="game__panel-title">{spec.title}</h2>
              <span class="chip chip--neutral">{spec.milestone} 起可用</span>
            </div>
            <p class="body-text">这个页签还没有内容。游戏从 M2 开始可玩，届时这里会有：</p>
            <ul class="plain-list">
              {spec.items.map((i) => <li>{i}</li>)}
            </ul>
            <p class="fineprint">现在可以先看推演报告：同一个世界模型，不进游戏也能看各个里程碑的年份分布。</p>
            <a class="btn btn--secondary" href="#/report">去看推演报告</a>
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
    </div>
  );
}
