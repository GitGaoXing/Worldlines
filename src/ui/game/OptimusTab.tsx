// OptimusTab.tsx — Optimus 页签：产线与年产、四处存量与部署、单价与芯片需求、召回状态、“岗位交给 Grok”。
// 阶段一只有开局那条产线：新产线、单位成本与芯片都从阶段二起才算；月面要基地建成。读数是情景，不是预测。

import { Card, ProgressBar } from '../components/Basics';
import { selectOptimusTab, type OptimusTabView } from '../../sim/selectors';
import { formatNumber, formatPct, formatPower, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { DraftSlider, Hint, ShareSliders } from './controls';
import { formatDays, formatMetric, formatPersonYears } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { t as tr } from '../i18n/lang';
import { formatGameDate } from '../i18n/simText';
import { previewJobsToGrok } from './previews';

/** 单线上限的说法：立项规模有基础上限；满产再乘科技倍数（阶段二起）。 */
export function lineCapText(v: Pick<OptimusTabView, 'lineMaxPerYear' | 'lineTechMultiplier' | 'lineMaxWithTechPerYear' | 'maxLines'>): string {
  const base = tr(`立项时单条规模最多 ${formatMetric(v.lineMaxPerYear, '台/年')}（基础上限）`, `A new line can be planned at up to ${formatMetric(v.lineMaxPerYear, '台/年')} (base limit)`);
  const tech = v.lineTechMultiplier > 1.0001
    ? tr(`；科技倍数 ×${formatNumber(v.lineTechMultiplier)}，单线满产最多 ${formatMetric(v.lineMaxWithTechPerYear, '台/年')}`, `; technology multiplier ×${formatNumber(v.lineTechMultiplier)}, so at most ${formatMetric(v.lineMaxWithTechPerYear, '台/年')} per line at full output`)
    : tr('；研究「百万台产线」后单线满产还能再乘倍数', '; researching “Million-unit line” raises full output per line further');
  return tr(`${base}${tech}。产线（含在建）最多 ${v.maxLines} 条`, `${base}${tech}. At most ${v.maxLines} lines, including those under construction`);
}

/** 产线的显示名：按序号（产线 1、产线 2…），不露内部 id。 */
export function lineName(index: number): string {
  return tr(`产线 ${index + 1}`, `Line ${index + 1}`);
}

/** 年产低于各线合计的原因（selectOptimusTab 的 shortfall）。 */
const SHORTFALL_TEXT = { get recall() { return tr('召回停产整改中', 'stopped for recall repairs'); }, get chips() { return tr('地面芯片不够', 'not enough chips on the ground'); }, get cash() { return tr('资金不够付单位成本', 'not enough cash for unit costs'); } } as const;

function LinesCard({ v }: { v: OptimusTabView }) {
  return (
    <Card title={tr('产线与年产', 'Lines and annual output')} subtitle={tr('每条线从满产的一小部分起步，朝年产目标爬坡。新产线在公司页签立项「Optimus 产线」（阶段二起）；年产目标在公司页签的经营单元里设。', 'Each line starts at a small part of full output and ramps up toward the annual target. New lines: start “Optimus line” in the Company tab (from phase two). Set the annual target under Operating units in the Company tab.')} level={3}>
      <ValueList label={tr('Optimus 产量', 'Optimus output')}>
        <ValueRow label={tr('当前年产', 'Current annual output')} text={formatMetric(v.perYear, '台/年')} detail={`${v.targetPerYear !== null ? tr(`目标 ${formatMetric(v.targetPerYear, '台/年')}`, `Target ${formatMetric(v.targetPerYear, '台/年')}`) : tr('没设目标，维持现产量', 'No target set; holding current output')}${v.shortfall !== null ? tr(`；比产线眼下能出的少：${SHORTFALL_TEXT[v.shortfall]}`, `; below what the lines could make now: ${SHORTFALL_TEXT[v.shortfall]}`) : ''}`} tone={v.shortfall !== null ? 'warn' : undefined} />
        <ValueRow label={tr('各线满产合计', 'All lines at full output')} text={formatMetric(v.capacityPerYear, '台/年')} detail={lineCapText(v)} />
        <ValueRow label={tr('在建产线', 'Lines under construction')} text={tr(`${v.linesBuilding} 条`, `${v.linesBuilding}`)} tone={v.linesBuilding > 0 ? 'warn' : 'muted'} />
      </ValueList>
      <ul class="site-list">
        {v.lines.map((l, i) => (
          <li class="site">
            <div class="site__head"><span class="site__name">{lineName(i)}</span><span class="site__status">{tr(<>{formatGameDate(l.onlineDay)} 投产</>, <>In production from {formatGameDate(l.onlineDay)}</>)}</span></div>
            <ProgressBar label={tr(`${lineName(i)} 爬坡`, `${lineName(i)} ramp-up`)} value={l.capacityPerYear > 0 ? l.perYear / l.capacityPerYear : 0}
              valueText={`${formatMetric(l.perYear, '台/年')} / ${formatMetric(l.capacityPerYear, '台/年')}`} tone="phys" />
          </li>
        ))}
      </ul>
      {!v.phase2Open && <Hint tone="info">{tr('阶段一只有开局那条线。阶段二起可以立项新产线，超出开局产量的每一台还要付单位成本和机载芯片。', 'Phase one only has the starting line. From phase two you can start new lines, and every unit above the starting output also costs money and an onboard chip.')}</Hint>}
    </Card>
  );
}

function StockCard({ v }: { v: OptimusTabView }) {
  const d = v.deployment;
  return (
    <Card title={tr('存量与部署', 'Stock and deployment')} subtitle={tr('新造的 Optimus 按部署份额分到四处：自家工厂（提供劳动）、对外（体力市场）、月面、闲置。滑杆是目标份额，松手生效。', 'New Optimus units are split four ways: own factories (labor), external customers (physical work market), the Moon, and idle. The sliders set target shares and take effect when released.')} level={3}>
      <ValueList label={tr('Optimus 存量', 'Optimus stock')}>
        <ValueRow label={tr('合计', 'Total')} text={formatMetric(v.stock.total, '台')} detail={tr(`累计造出 ${formatMetric(v.cumBuilt, '台')}`, `${formatMetric(v.cumBuilt, '台')} built in total`)} />
        <ValueRow label={tr('自家工厂', 'Own factories')} text={formatMetric(v.stock.factory, '台')} detail={tr(`提供劳动约 ${formatPersonYears(v.labourFromOptimusPersonYears)}/年`, `Provides about ${formatPersonYears(v.labourFromOptimusPersonYears)}/yr of labor`)} />
        <ValueRow label={tr('对外（体力市场）', 'External (physical work market)')} text={formatMetric(v.stock.external, '台')} />
        <ValueRow label={tr('月面', 'Moon')} text={formatMetric(v.stock.lunar, '台')} tone={v.moonBaseBuilt ? 'default' : 'muted'} />
        <ValueRow label={tr('闲置', 'Idle')} text={formatMetric(v.stock.idle, '台')} tone="muted" />
      </ValueList>
      <ShareSliders label={tr('新造 Optimus 的部署份额', 'Where new Optimus units go')}
        items={[
          { key: 'factory', label: tr('自家工厂', 'Own factories'), value: d.factory },
          { key: 'external', label: tr('对外（体力市场）', 'External (physical work market)'), value: d.external },
          { key: 'lunar', label: tr('月面', 'Moon'), value: d.lunar },
          { key: 'idle', label: tr('闲置', 'Idle'), value: d.idle },
        ]}
        toAction={([factory, external, lunar, idle]) => ({ type: 'setOptimusDeployment', factory, external, lunar, idle })}
        preview={([, , lu]) => (lu > 0
          ? <p class="fineprint">{tr(<>运一台上月面约 {formatUsd(v.lunarShippingPerUnitUsd)}（按入轨成本 × 地月架次折算）。{!v.moonBaseBuilt && tr('月面基地还没建成，现在提交会被拒绝。', 'The Moon base is not built yet, so this would be rejected now.')}</>, <>Shipping one to the Moon costs about {formatUsd(v.lunarShippingPerUnitUsd)} (cost to orbit × flights per Moon delivery). {!v.moonBaseBuilt && tr('月面基地还没建成，现在提交会被拒绝。', 'The Moon base is not built yet, so this would be rejected now.')}</>)}</p>
          : <p class="fineprint">{tr('月面要基地建成（阶段三，公司页签立项「月面基地」）才能部署。', 'Units can only go to the Moon once the base is built (phase three, start “Moon base” in the Company tab).')}</p>)} />
      {!v.moonBaseBuilt && d.lunar > 0 && <Hint>{tr('目标里有月面份额，但基地没建成。', 'The target includes a Moon share, but there is no base yet.')}</Hint>}
    </Card>
  );
}

function CostCard({ v }: { v: OptimusTabView }) {
  const labourShort = v.labour.demand > 0 && v.labour.supply < v.labour.demand;
  return (
    <Card title={tr('单价与芯片', 'Unit cost and chips')} subtitle={tr('单价随累计产量下降（学习曲线）；每台机载芯片占用地面芯片。阶段二起，超出开局产量的部分才收单位成本和芯片。', 'Unit cost falls with cumulative output (learning curve). Each onboard chip comes out of the ground chip supply. From phase two, only output above the starting level is charged for unit cost and chips.')} level={3}>
      <ValueList label={tr('Optimus 成本', 'Optimus costs')}>
        <ValueRow label={tr('单价', 'Unit cost')} text={tr(`${formatUsd(v.unitCostUsd)}/台`, `${formatUsd(v.unitCostUsd)} each`)} detail={tr('累计产量每翻一倍降一截', 'Drops a step every time cumulative output doubles')} />
        <ValueRow label={tr('机载芯片', 'Onboard chip')} text={tr(`${formatNumber(v.chipWPerUnit)} W/台`, `${formatNumber(v.chipWPerUnit)} W each`)} />
        {v.phase2Open ? (
          <>
            <ValueRow label={tr('芯片需求', 'Chip demand')} text={tr(`${formatPower(v.chipNeedWPerYear)}/年`, `${formatPower(v.chipNeedWPerYear)}/yr`)} detail={tr('按当前年产；从建造页签的芯片库存里领，要在「芯片」里给地面留份额', 'At current output; taken from the chip stock in the Build tab, so leave ground a share under “Chips”')} />
            <ValueRow label={tr('单位成本支出', 'Spending on unit costs')} text={tr(`${formatUsd(v.extraCostPerYear)}/年`, `${formatUsd(v.extraCostPerYear)}/yr`)} detail={tr(`开局 ${formatMetric(v.startPerYear, '台/年')} 以内不另收`, `No extra charge up to the starting ${formatMetric(v.startPerYear, '台/年')}`)} />
          </>
        ) : <ValueRow label={tr('芯片需求与单位成本', 'Chip demand and unit costs')} text={tr('阶段二起计', 'Counted from phase two')} tone="muted" />}
        <ValueRow label={tr('Grok 能力系数', 'Grok capability factor')} text={formatPct(v.capabilityFactor)} detail={tr('Grok 的能力够不够驾驭体力工作；低了会拖累 Optimus 的实际产出', 'Whether Grok is capable enough to run physical work; a low value holds back real Optimus output')} tone={v.capabilityFactor < 1 ? 'warn' : 'good'} />
        {v.phase2Open && <ValueRow label={tr('人手', 'Labor')} text={tr(`需求 ${formatPersonYears(v.labour.demand)}/年 · 供给 ${formatPersonYears(v.labour.supply)}/年`, `Demand ${formatPersonYears(v.labour.demand)}/yr · supply ${formatPersonYears(v.labour.supply)}/yr`)} tone={labourShort ? 'warn' : 'default'} detail={labourShort ? tr(`在建项目被人手拖慢，推进速度 × ${formatNumber(v.labourFactor)}`, `Projects are slowed by a labor shortage: speed × ${formatNumber(v.labourFactor)}`) : tr('人手够用', 'Enough labor')} />}
      </ValueList>
    </Card>
  );
}

function RecallCard({ v }: { v: OptimusTabView }) {
  const s = gameStore.state;
  const r = v.recall;
  return (
    <Card title={tr('召回状态', 'Recall status')} subtitle={tr('阶段二起，产量每翻一番有一定概率出质量问题，弹出决策：停产整改，或带病发货。', 'From phase two, each doubling of output may bring a quality problem and a decision: stop and repair, or ship with the defect.')} level={3}>
      <ValueList label={tr('召回', 'Recall')}>
        <ValueRow label={tr('状态', 'Status')} text={r.modeLabel} tone={r.active ? 'warn' : 'good'}
          detail={r.untilDay !== null && s ? tr(`到 ${formatGameDate(r.untilDay)}，还有 ${formatDays(Math.max(0, r.untilDay - s.day))}`, `Until ${formatGameDate(r.untilDay)}, ${formatDays(Math.max(0, r.untilDay - s.day))} left`) : undefined} />
        {r.mode === 'ship' && <ValueRow label={tr('体力市场上限', 'Physical work market cap')} text={`× ${formatNumber(r.marketCapFactor)}`} tone="warn" detail={tr('带病发货期间客户压价', 'Customers push prices down while units ship with the defect')} />}
        {r.mode === 'halt' && <ValueRow label={tr('产线', 'Lines')} text={tr('全部停产整改', 'All stopped for repairs')} tone="warn" />}
      </ValueList>
      {!v.phase2Open && <p class="fineprint">{tr('阶段一不会召回。', 'No recalls in phase one.')}</p>}
    </Card>
  );
}

function JobsCard({ v }: { v: OptimusTabView }) {
  const s = gameStore.state;
  if (!s) return null;
  const j = v.jobs;
  return (
    <Card title={tr('岗位交给 Grok', 'Jobs handed to Grok')} subtitle={tr('把一部分认知类岗位交给 Grok：省下经营成本里认知类人力的一部分、让新立的常规项目少拖期，但占监督容量，无人看管会累积对齐风险。', 'Hand part of the cognitive jobs to Grok. This saves part of the cognitive staff cost in operating expenses and shortens delays on new routine projects, but it takes oversight capacity, and leaving it unsupervised builds up alignment risk.')} level={3}>
      {j.blockedReason !== null && <Hint>{tr(<>现在不能调高：{j.blockedReason}。调低或归零总是可以。</>, <>Cannot be raised now: {j.blockedReason}. Lowering it or setting it to zero is always possible.</>)}</Hint>}
      <ValueList label={tr('岗位交给 Grok', 'Jobs handed to Grok')}>
        <ValueRow label={tr('现在的份额', 'Share now')} text={formatPct(j.share)} detail={tr(`占监督容量 ${formatNumber(j.slots)} 格（满份额 ${formatNumber(j.slotsFull)} 格）`, `Takes ${formatNumber(j.slots)} oversight slots (${formatNumber(j.slotsFull)} at full share)`)} />
        <ValueRow label={tr('省下的人力成本', 'Labor cost saved')} text={formatPct(j.savingNow)} detail={tr(`满份额最多省 ${formatPct(j.savingMax)}，只作用于经营成本里认知类人力的那一份（约占 ${formatPct(j.staffOpexShare)}）`, `At most ${formatPct(j.savingMax)} at full share, and only on the cognitive staff part of operating costs (about ${formatPct(j.staffOpexShare)})`)} />
        <ValueRow label={tr('项目少拖期', 'Shorter project delays')} text={formatPct(j.delayCutNow)} detail={tr(`满份额 ${formatPct(j.delayCutMax)}，只影响之后新立的常规类项目`, `${formatPct(j.delayCutMax)} at full share; only affects routine projects started from now on`)} />
      </ValueList>
      <DraftSlider label={tr('交给 Grok 的认知类岗位份额', 'Share of cognitive jobs handed to Grok')} value={j.share} min={0} max={1} step={0.05}
        format={(x) => formatPct(x)}
        toAction={(x) => ({ type: 'setJobsToGrok', share: Math.round(x * 100) / 100 })}
        preview={(x) => {
          const pv = previewJobsToGrok(s, x);
          return (
            <p class="fineprint">{tr(<>占 {formatNumber(pv.slotsAfter)} 格，监督占用 {formatNumber(pv.usedAfter)} / {formatNumber(pv.capacity)} 格{pv.overCapacity ? tr('：超出容量，超出的部分无人看管，会累积对齐风险', ': over capacity, and the excess is unsupervised and builds up alignment risk') : ''}。省人力成本 {formatPct(pv.saving)}，新项目少拖期 {formatPct(pv.delayCut)}。{pv.blocked ? tr(`（调不上去：${pv.blocked}）`, `(cannot be raised: ${pv.blocked})`) : ''}</>, <>Takes {formatNumber(pv.slotsAfter)} slots; oversight in use {formatNumber(pv.usedAfter)} / {formatNumber(pv.capacity)}{pv.overCapacity ? tr('：超出容量，超出的部分无人看管，会累积对齐风险', ': over capacity, and the excess is unsupervised and builds up alignment risk') : ''}. Labor cost saved {formatPct(pv.saving)}, shorter delays on new projects {formatPct(pv.delayCut)}. {pv.blocked ? tr(`（调不上去：${pv.blocked}）`, `(cannot be raised: ${pv.blocked})`) : ''}</>)}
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
      <p class="fineprint">{tr('数都是这局游戏里的情景，不是预测。', 'All figures are a scenario inside this game, not forecasts.')}</p>
    </div>
  );
}
