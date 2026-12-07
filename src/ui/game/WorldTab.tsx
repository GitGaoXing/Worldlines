// WorldTab.tsx — 世界页签：前沿对手（玩家 Grok 落后几个量级、折合几个月）、六个市场（每类的上限、你的收入与可卖份额，
// 体力两类标明后续版本才能卖）、信号面板（季度读数与由它推断的隐藏参数与里程碑区间，见 SignalPanel.tsx）。
// M4-M：前沿与市场的数来自季度市场快照（每季度更新、围绕趋势波动、整季度不变），两张卡都写明这一点和下次更新的日期。
//
// 这一页都是世界层推出来的情景，不是对现实的预测，也不构成投资建议。

import { Card } from '../components/Basics';
import { Chip } from '../components/Tag';
import { selectWorldTab, type GrokPositionView, type MarketDataView, type MarketView, type WorldTabView } from '../../sim/selectors';
import { formatGameDate } from '../../sim/calendar';
import { formatNumber, formatPct, formatSigned, formatUsd } from '../format';
import { SignalPanel } from './SignalPanel';
import { useGame } from './session';
import { formatGrokGap } from './units';
import { ValueList, ValueRow } from './ValueRow';

/** 体力两类的销售渠道（阶段二起靠它们的产量去卖；界面文字里不写版本号）。 */
const CHANNEL_LABELS: Readonly<Record<'optimus' | 'cybercab', string>> = {
  optimus: 'Optimus 机器人',
  cybercab: 'Cybercab 车队',
};

function FrontierCard({ g, md }: { g: GrokPositionView; md: MarketDataView }) {
  return (
    <Card title="前沿对手" subtitle="前沿是世界上最强的那个模型（不是你）。差距按有效算力的量级算：训练算力 × 软件效率。" level={3}>
      <ValueList label="与前沿的差距">
        <ValueRow label="在训版本" text={formatGrokGap(g.gapOOM, g.gapMonths)}
          detail={g.gapMonths !== null ? `按这一季前沿的推进速度，差距折合 ${formatNumber(Math.abs(g.gapMonths))} 个月` : '前沿暂时没动，折不出月数'}
          tone={g.isFrontier ? 'good' : g.gapOOM < 0 ? 'warn' : 'default'} />
        <ValueRow label="差在哪" text={`算力 ${formatSigned(g.computeGapOOM)} · 软件 ${formatSigned(g.softwareGapOOM)}`} detail="个量级（负数 = 落后）：算力靠买卡建电，软件靠研究" />
        <ValueRow label="已发布版本" text={g.releasedBehindOOM > 0 ? `落后前沿 ${formatNumber(g.releasedBehindOOM)} 个量级` : '就是前沿'}
          detail={`服务价格只能收到前沿价的 ${formatPct(g.servePriceFactor)}；上次发布 ${formatGameDate(g.lastReleaseDay)}`} />
        <ValueRow label="你的位置" text={g.isFrontier ? '在前沿' : '追赶中'}
          detail={g.isFrontier ? '在前沿就没有扩散追赶了：往前全靠自己' : '落后时别人的进展会扩散过来，帮你追一点'} tone={g.isFrontier ? 'good' : 'default'} />
        {g.overtakeDay !== null && <ValueRow label="追上前沿" text={formatGameDate(g.overtakeDay)} tone="good" />}
      </ValueList>
      <p class="fineprint">前沿的数是季度市场数据，围绕趋势波动，整季度不变，下次更新 {md.nextUpdateDateText}；你自己的能力每天更新。研究队列与发布节奏在研究页签。</p>
    </Card>
  );
}

function MarketRow({ m }: { m: MarketView }) {
  const share = m.capPerYear > 0 ? m.revenuePerYear / m.capPerYear : 0;
  return (
    <li class={`mkt${m.phys ? ' mkt--phys' : ''}`}>
      <div class="mkt__head">
        <span class="mkt__name">{m.label}</span>
        <Chip tone={m.phys ? 'phys' : 'cog'}>{m.phys ? '体力' : '认知'}</Chip>
      </div>
      <ValueList label={`${m.label} 市场`}>
        <ValueRow label="市场上限" text={`${formatUsd(m.capPerYear)}/年`} detail="这一类已经交给 AI 的工作，按你的价位折成的收入" />
        <ValueRow label="你能卖进去" text={`${formatUsd(m.demandPerYear)}/年`}
          detail={m.phys
            ? `要靠${m.channel !== null ? ` ${CHANNEL_LABELS[m.channel]}` : '实体产品'}出货才能卖：阶段二起开放${m.channel === 'optimus' ? '，还要研究“灵巧手”' : ''}，卖多少看产量和单价`
            : m.saleableShare !== null ? `你的模型能触达 ${formatPct(m.saleableShare)}（落后前沿就卖不上价）` : undefined}
          tone={m.phys ? 'muted' : 'default'} />
        <ValueRow label="你的收入" text={`${formatUsd(m.revenuePerYear)}/年`}
          detail={m.revenuePerYear > 0 ? `占这一类市场的 ${formatPct(share)}` : m.phys ? '还卖不了' : '服务算力或模型能力不够'}
          tone={m.revenuePerYear > 0 ? 'good' : 'muted'} />
      </ValueList>
    </li>
  );
}

function MarketsCard({ v }: { v: WorldTabView }) {
  return (
    <Card title="六个市场" subtitle="世界把工作交给 AI 的四类认知工作和两类体力工作。上限由世界层推演给出，你只能卖进自己触达得到的那部分。" level={3}>
      <p class="fineprint">季度市场数据，围绕趋势波动：{v.marketData.asOfDateText}起的这一季，上限、能卖进去的、可卖份额都按这一份算，收入也按它结算。下次更新 {v.marketData.nextUpdateDateText}。</p>
      <ValueList label="合计">
        <ValueRow label="你的 AI 收入" text={`${formatUsd(v.revenuePerYear)}/年`} detail="六类合计（认知四类现在是全部）" />
        <ValueRow label="认知类能卖的需求" text={`${formatUsd(v.cognitiveDemandPerYear)}/年`}
          detail={`服务算力按现在的价位能挣 ${formatUsd(v.serveCapacityPerYear)}/年`} />
        <ValueRow label="卡在哪" text={v.serveLimitedBy === 'compute' ? '服务算力不够' : '能卖的需求不够'}
          detail={v.serveLimitedBy === 'compute' ? '把更多算力分给 Grok 服务（建造页签），或多建算力' : '模型再强一点、或等世界把更多工作交给 AI'}
          tone="warn" />
      </ValueList>
      <ul class="mkt-list">
        {v.markets.map((m) => <MarketRow key={m.key} m={m} />)}
      </ul>
      <p class="fineprint">体力两类（{v.markets.filter((m) => m.phys).map((m) => m.label).join('、')}）的上限照常推演；要靠 Optimus 与 Cybercab 的产量去卖，阶段二起开放（Optimus 还要研究“灵巧手”）。</p>
    </Card>
  );
}

export function WorldTab() {
  const v = useGame(selectWorldTab);
  if (!v) return null;
  return (
    <div class="tab-body">
      <FrontierCard g={v.frontier} md={v.marketData} />
      <MarketsCard v={v} />
      <SignalPanel readings={v.readings} readingCount={v.readingCount} noiseMultiplier={v.noiseMultiplier} />
      <p class="fineprint">世界页签上的数都是这局的情景推演，不是对现实的预测，也不构成投资建议。</p>
    </div>
  );
}
