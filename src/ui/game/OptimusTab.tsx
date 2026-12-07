// OptimusTab.tsx — Optimus 页签：产线与年产、四处存量与部署、单价与芯片需求、召回状态、“岗位交给 Grok”。
// 阶段一只有开局那条产线：新产线、单位成本与芯片都从阶段二起才算；月面要基地建成。读数是情景，不是预测。

import { Card, ProgressBar } from '../components/Basics';
import { previewJobsToGrok, selectOptimusTab, type OptimusTabView } from '../../sim/selectors';
import { formatGameDate } from '../../sim/calendar';
import { formatNumber, formatPct, formatPower, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { DraftSlider, Hint, ShareSliders } from './controls';
import { formatDays, formatMetric, formatPersonYears } from './units';
import { ValueList, ValueRow } from './ValueRow';

/** 单线上限的说法：立项规模有基础上限；满产再乘科技倍数（阶段二起）。 */
export function lineCapText(v: Pick<OptimusTabView, 'lineMaxPerYear' | 'lineTechMultiplier' | 'lineMaxWithTechPerYear' | 'maxLines'>): string {
  const base = `立项时单条规模最多 ${formatMetric(v.lineMaxPerYear, '台/年')}（基础上限）`;
  const tech = v.lineTechMultiplier > 1.0001
    ? `；科技倍数 ×${formatNumber(v.lineTechMultiplier)}，单线满产最多 ${formatMetric(v.lineMaxWithTechPerYear, '台/年')}`
    : '；研究「百万台产线」后单线满产还能再乘倍数';
  return `${base}${tech}。产线（含在建）最多 ${v.maxLines} 条`;
}

/** 产线的显示名：按序号（产线 1、产线 2…），不露内部 id。 */
export function lineName(index: number): string {
  return `产线 ${index + 1}`;
}

/** 年产低于各线合计的原因（selectOptimusTab 的 shortfall）。 */
const SHORTFALL_TEXT = { recall: '召回停产整改中', chips: '地面芯片不够', cash: '资金不够付单位成本' } as const;

function LinesCard({ v }: { v: OptimusTabView }) {
  return (
    <Card title="产线与年产" subtitle="每条线从满产的一小部分起步，朝年产目标爬坡。新产线在公司页签立项「Optimus 产线」（阶段二起）；年产目标在公司页签的经营单元里设。" level={3}>
      <ValueList label="Optimus 产量">
        <ValueRow label="当前年产" text={formatMetric(v.perYear, '台/年')} detail={`${v.targetPerYear !== null ? `目标 ${formatMetric(v.targetPerYear, '台/年')}` : '没设目标，维持现产量'}${v.shortfall !== null ? `；比产线眼下能出的少：${SHORTFALL_TEXT[v.shortfall]}` : ''}`} tone={v.shortfall !== null ? 'warn' : undefined} />
        <ValueRow label="各线满产合计" text={formatMetric(v.capacityPerYear, '台/年')} detail={lineCapText(v)} />
        <ValueRow label="在建产线" text={`${v.linesBuilding} 条`} tone={v.linesBuilding > 0 ? 'warn' : 'muted'} />
      </ValueList>
      <ul class="site-list">
        {v.lines.map((l, i) => (
          <li class="site">
            <div class="site__head"><span class="site__name">{lineName(i)}</span><span class="site__status">{formatGameDate(l.onlineDay)} 投产</span></div>
            <ProgressBar label={`${lineName(i)} 爬坡`} value={l.capacityPerYear > 0 ? l.perYear / l.capacityPerYear : 0}
              valueText={`${formatMetric(l.perYear, '台/年')} / ${formatMetric(l.capacityPerYear, '台/年')}`} tone="phys" />
          </li>
        ))}
      </ul>
      {!v.phase2Open && <Hint tone="info">阶段一只有开局那条线。阶段二起可以立项新产线，超出开局产量的每一台还要付单位成本和机载芯片。</Hint>}
    </Card>
  );
}

function StockCard({ v }: { v: OptimusTabView }) {
  const d = v.deployment;
  return (
    <Card title="存量与部署" subtitle="新造的 Optimus 按部署份额分到四处：自家工厂（提供劳动）、对外（体力市场）、月面、闲置。滑杆是目标份额，松手生效。" level={3}>
      <ValueList label="Optimus 存量">
        <ValueRow label="合计" text={formatMetric(v.stock.total, '台')} detail={`累计造出 ${formatMetric(v.cumBuilt, '台')}`} />
        <ValueRow label="自家工厂" text={formatMetric(v.stock.factory, '台')} detail={`提供劳动约 ${formatPersonYears(v.labourFromOptimusPersonYears)}/年`} />
        <ValueRow label="对外（体力市场）" text={formatMetric(v.stock.external, '台')} />
        <ValueRow label="月面" text={formatMetric(v.stock.lunar, '台')} tone={v.moonBaseBuilt ? 'default' : 'muted'} />
        <ValueRow label="闲置" text={formatMetric(v.stock.idle, '台')} tone="muted" />
      </ValueList>
      <ShareSliders label="新造 Optimus 的部署份额"
        items={[
          { key: 'factory', label: '自家工厂', value: d.factory },
          { key: 'external', label: '对外（体力市场）', value: d.external },
          { key: 'lunar', label: '月面', value: d.lunar },
          { key: 'idle', label: '闲置', value: d.idle },
        ]}
        toAction={([factory, external, lunar, idle]) => ({ type: 'setOptimusDeployment', factory, external, lunar, idle })}
        preview={([, , lu]) => (lu > 0
          ? <p class="fineprint">运一台上月面约 {formatUsd(v.lunarShippingPerUnitUsd)}（按入轨成本 × 地月架次折算）。{!v.moonBaseBuilt && '月面基地还没建成，现在提交会被拒绝。'}</p>
          : <p class="fineprint">月面要基地建成（阶段三，公司页签立项「月面基地」）才能部署。</p>)} />
      {!v.moonBaseBuilt && d.lunar > 0 && <Hint>目标里有月面份额，但基地没建成。</Hint>}
    </Card>
  );
}

function CostCard({ v }: { v: OptimusTabView }) {
  const labourShort = v.labour.demand > 0 && v.labour.supply < v.labour.demand;
  return (
    <Card title="单价与芯片" subtitle="单价随累计产量下降（学习曲线）；每台机载芯片占用地面芯片。阶段二起，超出开局产量的部分才收单位成本和芯片。" level={3}>
      <ValueList label="Optimus 成本">
        <ValueRow label="单价" text={`${formatUsd(v.unitCostUsd)}/台`} detail="累计产量每翻一倍降一截" />
        <ValueRow label="机载芯片" text={`${formatNumber(v.chipWPerUnit)} W/台`} />
        {v.phase2Open ? (
          <>
            <ValueRow label="芯片需求" text={`${formatPower(v.chipNeedWPerYear)}/年`} detail="按当前年产；从建造页签的芯片库存里领，要在「芯片」里给地面留份额" />
            <ValueRow label="单位成本支出" text={`${formatUsd(v.extraCostPerYear)}/年`} detail={`开局 ${formatMetric(v.startPerYear, '台/年')} 以内不另收`} />
          </>
        ) : <ValueRow label="芯片需求与单位成本" text="阶段二起计" tone="muted" />}
        <ValueRow label="Grok 能力系数" text={formatPct(v.capabilityFactor)} detail="Grok 的能力够不够驾驭体力工作；低了会拖累 Optimus 的实际产出" tone={v.capabilityFactor < 1 ? 'warn' : 'good'} />
        {v.phase2Open && <ValueRow label="人手" text={`需求 ${formatPersonYears(v.labour.demand)}/年 · 供给 ${formatPersonYears(v.labour.supply)}/年`} tone={labourShort ? 'warn' : 'default'} detail={labourShort ? `在建项目被人手拖慢，推进速度 × ${formatNumber(v.labourFactor)}` : '人手够用'} />}
      </ValueList>
    </Card>
  );
}

function RecallCard({ v }: { v: OptimusTabView }) {
  const s = gameStore.state;
  const r = v.recall;
  return (
    <Card title="召回状态" subtitle="阶段二起，产量每翻一番有一定概率出质量问题，弹出决策：停产整改，或带病发货。" level={3}>
      <ValueList label="召回">
        <ValueRow label="状态" text={r.modeLabel} tone={r.active ? 'warn' : 'good'}
          detail={r.untilDay !== null && s ? `到 ${formatGameDate(r.untilDay)}，还有 ${formatDays(Math.max(0, r.untilDay - s.day))}` : undefined} />
        {r.mode === 'ship' && <ValueRow label="体力市场上限" text={`× ${formatNumber(r.marketCapFactor)}`} tone="warn" detail="带病发货期间客户压价" />}
        {r.mode === 'halt' && <ValueRow label="产线" text="全部停产整改" tone="warn" />}
      </ValueList>
      {!v.phase2Open && <p class="fineprint">阶段一不会召回。</p>}
    </Card>
  );
}

function JobsCard({ v }: { v: OptimusTabView }) {
  const s = gameStore.state;
  if (!s) return null;
  const j = v.jobs;
  return (
    <Card title="岗位交给 Grok" subtitle="把一部分认知类岗位交给 Grok：省下经营成本里认知类人力的一部分、让新立的常规项目少拖期，但占监督容量，无人看管会累积对齐风险。" level={3}>
      {j.blockedReason !== null && <Hint>现在不能调高：{j.blockedReason}。调低或归零总是可以。</Hint>}
      <ValueList label="岗位交给 Grok">
        <ValueRow label="现在的份额" text={formatPct(j.share)} detail={`占监督容量 ${formatNumber(j.slots)} 格（满份额 ${formatNumber(j.slotsFull)} 格）`} />
        <ValueRow label="省下的人力成本" text={formatPct(j.savingNow)} detail={`满份额最多省 ${formatPct(j.savingMax)}，只作用于经营成本里认知类人力的那一份（约占 ${formatPct(j.staffOpexShare)}）`} />
        <ValueRow label="项目少拖期" text={formatPct(j.delayCutNow)} detail={`满份额 ${formatPct(j.delayCutMax)}，只影响之后新立的常规类项目`} />
      </ValueList>
      <DraftSlider label="交给 Grok 的认知类岗位份额" value={j.share} min={0} max={1} step={0.05}
        format={(x) => formatPct(x)}
        toAction={(x) => ({ type: 'setJobsToGrok', share: Math.round(x * 100) / 100 })}
        preview={(x) => {
          const pv = previewJobsToGrok(s, x);
          return (
            <p class="fineprint">
              占 {formatNumber(pv.slotsAfter)} 格，监督占用 {formatNumber(pv.usedAfter)} / {formatNumber(pv.capacity)} 格
              {pv.overCapacity ? '：超出容量，超出的部分无人看管，会累积对齐风险' : ''}。
              省人力成本 {formatPct(pv.saving)}，新项目少拖期 {formatPct(pv.delayCut)}。{pv.blocked ? `（调不上去：${pv.blocked}）` : ''}
            </p>
          );
        }} />
    </Card>
  );
}

export function OptimusTab() {
  const v = useGame(selectOptimusTab);
  if (!v) return null;
  return (
    <div class="tab-body">
      <LinesCard v={v} />
      <StockCard v={v} />
      <CostCard v={v} />
      <RecallCard v={v} />
      <JobsCard v={v} />
      <p class="fineprint">数都是这局游戏里的情景，不是预测。</p>
    </div>
  );
}
