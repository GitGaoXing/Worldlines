// DeepSpaceTab.tsx — 深空页签（阶段四起出现）：小行星带 / 水星与戴森群 / 套娃脑三段，加上主瓶颈、倍增时间的公开后验、深空作业的自主档。
// 读 selectDeepSpace（舰队与计算层的公开视图：没有一轮的结束日，没有世界线参数）；改动只走行动。
// 排版：390 宽一列。顶上一张总览卡；三段各是一个可折叠块（当前阶段的那段默认展开），段内再按主题折叠。

import { Card, Disclosure } from '../components/Basics';
import { Chip } from '../components/Tag';
import { selectDeepSpace, selectOversightDeep, type DeepSpaceView } from '../../sim/selectors';
import { formatNumber } from '../format';
import { useGame } from './session';
import { ValueList, ValueRow } from './ValueRow';
import { BeltSection, beltChip } from './deepspace/BeltSection';
import { MercurySection } from './deepspace/MercurySection';
import { BrainSection } from './deepspace/BrainSection';
import { DelegationCard } from './deepspace/parts';
import { SWARM_WAIT_NAMES, bottleneckHelp, formatDaySpan } from './deepspace/text';
import { t as tr } from '../i18n/lang';

function OverviewCard({ v }: { v: DeepSpaceView }) {
  const key = v.bottleneck.key;
  const p = v.posterior;
  return (
    <Card title={tr('深空作业', 'Deep space operations')} subtitle={v.phaseText} level={3}
      actions={key !== null ? <Chip tone="warn">{tr(<>主瓶颈 · {v.bottleneck.label}</>, <>Main bottleneck · {v.bottleneck.label}</>)}</Chip> : undefined}>
      {key !== null && <p class="fineprint">{bottleneckHelp(key, v.phase)}</p>}
      <ValueList label={tr('倍增时间的公开后验', 'Public posterior for the doubling time')}>
        <ValueRow label={tr('一轮的基准用时', 'Base length of one cycle')} text={formatDaySpan(p.lo80Days, p.hi80Days)}
          detail={tr(`中位 ${Math.round(p.medianDays)} 天 · 80% 区间 · 已观测 ${p.n} 轮`, `Median ${Math.round(p.medianDays)} days · 80% interval · ${p.n} cycles observed`)} />
      </ValueList>
      <p class="fineprint">{tr(<>这是对“已知修正 = 1 时一轮要多久”的判断：每完成一轮就收窄一点。每一轮的实际用时还有约 ±{formatNumber(p.cycleLogSd * 100, 2)}% 的随机波动，这一轮什么时候结束你看不到，只看到已走的天数。后验是情景，不是预测。</>, <>This estimates how long a cycle takes when the known multiplier is 1, and it narrows with every completed cycle. Each actual cycle still varies by about ±{formatNumber(p.cycleLogSd * 100, 2)}%. You cannot see when a cycle will end, only the days elapsed. The posterior is a scenario, not a forecast.</>)}</p>
      <DelegationCard d={v.delegation} />
    </Card>
  );
}

function MercuryChip({ v }: { v: DeepSpaceView }) {
  const m = v.mercury;
  if (!m.open) return <Chip tone="neutral">{v.phase < 5 ? tr('阶段五开放', 'Opens in phase five') : tr('未开放', 'Not open')}</Chip>;
  return <Chip tone={m.wait === 'none' ? 'accent' : 'warn'}>{m.wait === 'none' ? (m.fleet.cycle ? tr(`第 ${m.fleet.cycle.n} 轮`, `Cycle ${m.fleet.cycle.n}`) : tr('待开轮', 'Waiting to start a cycle')) : SWARM_WAIT_NAMES[m.wait]}</Chip>;
}

export function DeepSpaceTab() {
  const v = useGame(selectDeepSpace);
  if (!v) return null;
  const bc = beltChip(v.belt);
  return (
    <div class="tab-body ds-tab">
      <OverviewCard v={v} />
      <Disclosure defaultOpen={v.phase === 4} summary={<span class="ds-sum">{tr('小行星带 ', 'Asteroid belt ')}<Chip tone={bc.tone}>{bc.text}</Chip></span>}>
        <BeltSection v={v.belt} now={v.day} />
      </Disclosure>
      <Disclosure defaultOpen={v.phase === 5} summary={<span class="ds-sum">{tr('水星与戴森群 ', 'Mercury and the Dyson swarm ')}<MercuryChip v={v} /></span>}>
        <MercurySection v={v.mercury} now={v.day} phase={v.phase} posterior={v.posterior} />
      </Disclosure>
      <Disclosure defaultOpen={v.phase >= 6} summary={<span class="ds-sum">{tr('套娃脑 ', 'Matrioshka brain ')}<Chip tone={v.brain.open ? 'accent' : 'neutral'}>{v.brain.open ? tr(`${v.brain.layers.length} 层`, `${v.brain.layers.length} layers`) : tr('阶段六开放', 'Opens in phase six')}</Chip></span>}>
        <BrainSection v={v.brain} mercury={v.mercury} phase={v.phase} />
      </Disclosure>
      <SelectedOversightNote />
      <p class="fineprint">{tr('深空页签上的数都是这局的情景推演，不是对现实的预测，也不构成投资建议。', 'The figures in the Deep space tab are this game’s scenario. They are not forecasts of reality or investment advice.')}</p>
    </div>
  );
}

/** 监督与风险的入口说明（卡本身在公司页签）：深空占的格数和现在的风险一行带过。 */
function SelectedOversightNote() {
  const o = useGame(selectOversightDeep);
  if (!o) return null;
  return (
    <p class="fineprint">{tr(<>监督与对齐风险在公司页签的“调度员与监督”卡里：现在看不住 {formatNumber(o.exposure * 100, 2)}%，对齐风险 {formatNumber(o.risk * 100, 2)}%。深空作业占 {formatNumber(o.deepSpace.slots, 2)} 格。</>, <>Oversight and alignment risk are on the “Dispatcher and oversight” card in the Company tab: {formatNumber(o.exposure * 100, 2)}% is unsupervised now and alignment risk is {formatNumber(o.risk * 100, 2)}%. Deep space operations take {formatNumber(o.deepSpace.slots, 2)} slots.</>)}</p>
  );
}
