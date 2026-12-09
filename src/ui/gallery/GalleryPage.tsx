// GalleryPage.tsx — 组件样例：每个组件配真实数据和它的各种状态（空、加载中、长标签）。

import { useState } from 'preact/hooks';
import { FIXTURE_REPORT as R } from './fixture';
import { IntervalChart } from '../charts/IntervalChart';
import { CdfChart } from '../charts/CdfChart';
import { BandChart, BandLegend } from '../charts/BandChart';
import { ProbTable } from '../charts/ProbTable';
import { BarList } from '../charts/BarList';
import { Card, Disclosure, ProgressBar, Stat } from '../components/Basics';
import { SegmentedControl, Tabs, TabPanel } from '../components/Segmented';
import { Slider } from '../components/Slider';
import { Chip, Tag } from '../components/Tag';
import { Sheet } from '../components/Sheet';
import { ErrorNotice } from '../components/ErrorBoundary';
import { sampleDisplacement, samplePriorVsUpdated } from './sampleData';
import { formatCount, formatDuration, formatHours, formatPct, formatPersonTime, formatUsd } from '../format';
import type { Tier } from '../charts/types';

const SWATCHES: [string, string][] = [
  ['--bg', '页面底'], ['--surface-1', '卡片'], ['--surface-2', '凸起'], ['--text-1', '主文字'], ['--text-2', '次文字'],
  ['--accent', '主色 / 更新后'], ['--prior', '先验'], ['--cog', '认知类'], ['--phys', '体力类'],
  ['--neg', '使其提前'], ['--pos', '使其推迟'], ['--tier-a', '等级 A'], ['--tier-b', '等级 B'], ['--tier-c', '等级 C'],
  ['--tier-d', '等级 D'], ['--good', '正常'], ['--warn', '注意'], ['--critical', '危险'],
];

export function GalleryPage() {
  const [sel, setSel] = useState<string | null>('AR');
  const [vAR, setVAR] = useState(1.2);
  const [tau, setTau] = useState(5);
  const [theta, setTheta] = useState(0.07);
  const [seg, setSeg] = useState<'AR' | 'COG50' | 'ASI'>('AR');
  const [tab, setTab] = useState<'a' | 'b' | 'c'>('a');
  const [sheet, setSheet] = useState(false);
  const domain = R.milestoneDomain;
  const core = R.milestones.filter((r) => ['AR', 'AGI', 'ROB', 'ASI'].includes(r.key));
  const displacement = sampleDisplacement(R.categories, domain);
  const cog50 = R.milestones.find((r) => r.key === 'COG50');
  const overlayDomain: [number, number] = [2027, 2045];
  const overlay = cog50 ? samplePriorVsUpdated(cog50, overlayDomain) : [];
  const sens = R.sensitivity.find((s) => s.key === seg) ?? R.sensitivity[0];

  return (
    <article class="page gallery">
      <header class="report__header">
        <p class="eyebrow">组件样例</p>
        <h1 class="page-title">界面组件与状态</h1>
        <p class="lead">图表用旧版原型 world_v0.mjs 的一次推演结果（{formatCount(R.meta.nWorlds)} 条世界线，v0 样例，数字不是当前模型的）。替代曲线和先验对比是示意数据，已在图上注明。</p>
      </header>

      <Card title="色彩" level={2} subtitle="深色优先；系统切到浅色时自动换一组。数据色都过了色觉差异检查。">
        <ul class="swatches">
          {SWATCHES.map(([v, name]) => (
            <li class="swatches__item">
              <span class="swatches__chip" style={{ background: `var(${v})` }} />
              <span class="swatches__name">{name}</span>
              <code class="swatches__var">{v}</code>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="字号与数字" level={2}>
        <div class="type-specimen">
          <p class="page-title">页面标题 28</p>
          <p class="card__title">卡片标题 18</p>
          <p class="body-text">正文 16：能做和在用之间隔着部署时滞。</p>
          <p class="fineprint">说明 13：曲线由五个分位点连成，是近似。</p>
          <p class="num body-text">表格数字等宽：{formatHours(1240)} · {formatUsd(1.5e11)} · {formatPct(0.996)} · {formatDuration(3.4)} · {formatPersonTime(9000)}</p>
        </div>
      </Card>

      <Card title="IntervalChart · 里程碑年份" level={2} subtitle="点一行选中并展开。">
        <IntervalChart title="四个里程碑" rows={core} domain={domain} selectedKey={sel} onSelect={setSel} showTier horizonLabel="2200 年" />
      </Card>
      <Card title="IntervalChart · 长标签与全部 12 项" level={2}>
        <IntervalChart title="全部里程碑" rows={R.milestones} domain={domain} selectedKey={sel} onSelect={setSel} horizonLabel="2200 年" />
      </Card>
      <Card title="IntervalChart · 超出范围与未发生" level={2} subtitle="右端箭头表示区间延伸到轴外。">
        <IntervalChart title="太空段" rows={R.space} domain={[2040, 2120]} horizonLabel="2200 年" showTier />
      </Card>
      <Card title="IntervalChart · 加载中 / 空" level={2}>
        <IntervalChart title="加载中" rows={[]} domain={domain} loading />
        <IntervalChart title="空" rows={[]} domain={domain} emptyText="这组条件下没有世界线到达任何里程碑" />
      </Card>

      <Card title="CdfChart · 一个事件的日期分布" level={2} subtitle="手指划过或用左右键读数。">
        <CdfChart label="AI 研究自动化" points={R.cdfs.AR} domain={domain} />
        <CdfChart label="卡尔达舍夫 K = 2" points={R.cdfs.K2} domain={[2040, 2200]} height={160} />
      </Card>

      <Card title="BandChart · 先验与更新后" level={2} subtitle="示意数据：全部认知工作已替代份额。">
        <BandChart title="全部认知工作已替代份额" series={overlay} domain={overlayDomain} readAt={2031} />
      </Card>
      <Card title="BandChart · 六类工作小图" level={2} subtitle="示意数据：由各类“过半年份”的分位数平移得到。">
        <BandLegend />
        <div class="multiples">
          {displacement.map((s) => (
            <div class="multiples__cell">
              <h4 class="multiples__title"><span class={`swatch swatch--${s.role}`} />{s.label}</h4>
              <BandChart compact title={`${s.label}已替代份额`} series={[s]} domain={domain} />
            </div>
          ))}
        </div>
      </Card>
      <Card title="BandChart · 加载中 / 空" level={2}>
        <div class="multiples">
          <div class="multiples__cell"><BandChart compact title="加载中" series={[]} domain={domain} loading /></div>
          <div class="multiples__cell"><BandChart compact title="空" series={[]} domain={domain} emptyText="接入推演后显示" /></div>
        </div>
      </Card>

      <Card title="ProbTable · 按年概率" level={2}>
        <ProbTable caption="到某年年底已经发生的概率" years={R.byYear.years} rows={R.byYear.rows} selectedKey={sel} onSelect={setSel} />
      </Card>

      <Card title="BarList · 敏感度" level={2}>
        <SegmentedControl label="目标里程碑" value={seg} onChange={setSeg}
          options={[{ value: 'AR', label: '研发自动化' }, { value: 'COG50', label: '认知过半' }, { value: 'ASI', label: 'ASI' }]} />
        {sens && <BarList title="秩相关" items={sens.items} poleLabels={['参数越大越早', '参数越大越晚']} showTier />}
        <BarList title="空" items={[]} emptyText="还没有敏感度结果" />
      </Card>

      <Card title="Slider" level={2}>
        <div class="stack">
          <Slider label="研究自动化斜率 v" value={vAR} min={0.6} max={2.1} step={0.01}
            onInput={setVAR} format={(v) => `每量级 ${v.toFixed(2)}（logit）`} endLabels={['自动化更慢', '自动化更快']}
            hint="先验中位 1.2，九成区间 0.7–2.0；越高，研发自动化来得越早" />
          <Slider label="部署时滞" value={tau} min={2} max={12} step={0.5} onInput={setTau} format={(v) => `${v} 年`} />
          <Slider label="认知类部署的自发采用占比 θ" value={theta} min={0.01} max={0.3} step={0.01}
            onInput={setTheta} format={formatPct} endLabels={['靠口碑扩散', '各自独立采用']}
            hint="先验中位 7%，九成区间 2%–25%；越低，在用份额起步越慢、后段越陡" />
          <Slider label="已停用的滑杆" value={0.12} min={0} max={0.5} step={0.01} format={formatPct} disabled />
        </div>
      </Card>

      <Card title="SegmentedControl 与 Tabs" level={2}>
        <div class="stack">
          <SegmentedControl label="时间流速" value="x1" onChange={() => {}}
            options={[{ value: 'pause', label: '暂停' }, { value: 'x1', label: '×1' }, { value: 'x4', label: '×4' }, { value: 'x16', label: '×16' }]} />
          <div>
            <Tabs idPrefix="gal" label="样例页签" active={tab} onChange={setTab}
              tabs={[{ value: 'a', label: '先验' }, { value: 'b', label: '更新后' }, { value: 'c', label: '差别', badge: '新' }]} />
            <TabPanel idPrefix="gal" value={tab}>
              <p class="body-text">
                {tab === 'a' ? '默认先验：AR 中位 2031 年 1 月。' : tab === 'b' ? '看了 2027 年读数之后的分布在这里。' : '两者的差别：中位移动了多少、区间收窄了多少。'}
              </p>
            </TabPanel>
          </div>
        </div>
      </Card>

      <Card title="Stat、Tag、Chip" level={2}>
        <div class="stat-grid">
          <Stat label="研发自动化" value="2031 年 1 月" detail="八成 2028/4–2037/10" tier="C" />
          <Stat label="起点 AI 用电" value="35" unit="GW" tier="A" />
          <Stat label="入轨成本" value="—" pending />
          <Stat label="头部实验室年化收入" value={formatUsd(1.5e11)} detail="OpenAI 与 Anthropic 合计" />
        </div>
        <div class="row-wrap">
          {(['A', 'B', 'C', 'D'] as Tier[]).map((t) => <Tag tier={t} full />)}
        </div>
        <div class="row-wrap">
          <Chip>M2 起可用</Chip><Chip tone="accent">更新后</Chip><Chip tone="cog">认知类</Chip><Chip tone="phys">体力类</Chip><Chip tone="warn">注意：电力封顶</Chip>
        </div>
      </Card>

      <Card title="Disclosure 与 ProgressBar" level={2}>
        <Disclosure summary="为什么体力工作晚七年">
          <p class="body-text">体力工作过半被替代的中位年份是 2039 年，卡在机器人数量上：通用机器人存量到 10 亿台的中位年份是 2038 年。</p>
        </Disclosure>
        <div class="stack">
          <ProgressBar label="认知工作已替代（2027 年初）" value={0.029} tone="cog" />
          <ProgressBar label="体力工作已替代（2027 年初）" value={0.012} tone="phys" />
          <ProgressBar label="阶段一门槛" value={0.62} />
          <ProgressBar label="电网接入排队" value={0.91} tone="warn" valueText="91%，接近上限" />
        </div>
      </Card>

      <Card title="ErrorNotice · 页面出错时" level={2} subtitle="某一页渲染出错时整页换成这张卡；这里的按钮不会真的刷新。">
        <ErrorNotice message="starshipFleetFlightsPerYear is not defined" onReload={() => undefined} />
      </Card>

      <Card title="Sheet · 决策事件" level={2} subtitle="手机上从底部升起，宽屏居中。Esc 或点遮罩关闭。">
        <button type="button" class="btn btn--primary" onClick={() => setSheet(true)}>打开示例事件</button>
      </Card>
      <Sheet
        open={sheet} title="Starship 第 12 次飞行：按期还是推迟？" onClose={() => setSheet(false)}
        actions={
          <>
            <button type="button" class="btn btn--secondary" onClick={() => setSheet(false)}>推迟 6 周</button>
            <button type="button" class="btn btn--primary" onClick={() => setSheet(false)}>按期发射</button>
          </>
        }
      >
        <p class="body-text">发动机地面测试发现一处焊缝隐患。按期发射能兑现上个月公开承诺的日期；推迟 6 周可以换掉这批部件。</p>
        <ul class="plain-list">
          <li>按期：信誉不变，这次飞行的失败概率升高</li>
          <li>推迟：承诺到期未兑现，信誉下降</li>
        </ul>
      </Sheet>
    </article>
  );
}
