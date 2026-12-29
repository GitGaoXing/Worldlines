// WorldTab.tsx — 世界页签：前沿对手（玩家 Grok 落后几个量级、折合几个月）、六个市场（每类的上限、你的收入与可卖份额，
// 体力两类标明后续版本才能卖）、信号面板（季度读数与由它推断的隐藏参数与里程碑区间，见 SignalPanel.tsx）。
// M4-M：前沿与市场的数来自季度市场快照（每季度更新、围绕趋势波动、整季度不变），两张卡都写明这一点和下次更新的日期。
//
// 这一页都是世界层推出来的情景，不是对现实的预测，也不构成投资建议。

import { Card } from '../components/Basics';
import { Chip } from '../components/Tag';
import { selectWorldTab, type GrokPositionView, type MarketDataView, type MarketView, type WorldTabView } from '../../sim/selectors';
import { formatNumber, formatPct, formatSigned, formatUsd } from '../format';
import { SignalPanel } from './SignalPanel';
import { useGame } from './session';
import { formatGrokGap } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { t as tr } from '../i18n/lang';
import { formatGameDate } from '../i18n/simText';

/** 体力两类的销售渠道（阶段二起靠它们的产量去卖；界面文字里不写版本号）。 */
const CHANNEL_LABELS: Readonly<Record<'optimus' | 'cybercab', string>> = {
  get optimus() { return tr('Optimus 机器人', 'Optimus robots'); },
  get cybercab() { return tr('Cybercab 车队', 'Cybercab fleet'); },
};

function FrontierCard({ g, md }: { g: GrokPositionView; md: MarketDataView }) {
  return (
    <Card title={tr('前沿对手', 'Frontier rivals')} subtitle={tr('前沿是世界上最强的那个模型（不是你）。差距按有效算力的量级算：训练算力 × 软件效率。', 'The frontier is the strongest model in the world (not yours). The gap is counted in orders of magnitude of effective compute: training compute × software efficiency.')} level={3}>
      <ValueList label={tr('与前沿的差距', 'Gap to the frontier')}>
        <ValueRow label={tr('在训版本', 'Version in training')} text={formatGrokGap(g.gapOOM, g.gapMonths)}
          detail={g.gapMonths !== null ? tr(`按这一季前沿的推进速度，差距折合 ${formatNumber(Math.abs(g.gapMonths))} 个月`, `At this quarter’s frontier pace, the gap equals ${formatNumber(Math.abs(g.gapMonths))} months`) : tr('前沿暂时没动，折不出月数', 'The frontier is not moving now, so the gap cannot be put in months')}
          tone={g.isFrontier ? 'good' : g.gapOOM < 0 ? 'warn' : 'default'} />
        <ValueRow label={tr('差在哪', 'Where the gap is')} text={tr(`算力 ${formatSigned(g.computeGapOOM)} · 软件 ${formatSigned(g.softwareGapOOM)}`, `Compute ${formatSigned(g.computeGapOOM)} · software ${formatSigned(g.softwareGapOOM)}`)} detail={tr('个量级（负数 = 落后）：算力靠买卡建电，软件靠研究', 'Orders of magnitude (negative = behind): compute comes from buying chips and building power, software from research')} />
        <ValueRow label={tr('已发布版本', 'Released version')} text={g.releasedBehindOOM > 0 ? tr(`落后前沿 ${formatNumber(g.releasedBehindOOM)} 个量级`, `${formatNumber(g.releasedBehindOOM)} orders of magnitude behind the frontier`) : tr('就是前沿', 'At the frontier')}
          detail={tr(`服务价格只能收到前沿价的 ${formatPct(g.servePriceFactor)}；上次发布 ${formatGameDate(g.lastReleaseDay)}`, `Services only fetch ${formatPct(g.servePriceFactor)} of the frontier price; last release ${formatGameDate(g.lastReleaseDay)}`)} />
        <ValueRow label={tr('你的位置', 'Your position')} text={g.isFrontier ? tr('在前沿', 'At the frontier') : tr('追赶中', 'Catching up')}
          detail={g.isFrontier ? tr('在前沿就没有扩散追赶了：往前全靠自己', 'At the frontier diffusion stops helping: from here it is all your own work') : tr('落后时别人的进展会扩散过来，帮你追一点', 'When behind, other people’s progress spreads to you and helps a little')} tone={g.isFrontier ? 'good' : 'default'} />
        {g.overtakeDay !== null && <ValueRow label={tr('追上前沿', 'Catching the frontier')} text={formatGameDate(g.overtakeDay)} tone="good" />}
      </ValueList>
      <p class="fineprint">{tr(<>前沿的数是季度市场数据，围绕趋势波动，整季度不变，下次更新 {md.nextUpdateDateText}；你自己的能力每天更新。研究队列与发布节奏在研究页签。</>, <>Frontier figures are quarterly market data that fluctuate around a trend and hold for the whole quarter; next update {md.nextUpdateDateText}. Your own capability updates daily. The research queue and release schedule are in the Research tab.</>)}</p>
    </Card>
  );
}

function MarketRow({ m }: { m: MarketView }) {
  const share = m.capPerYear > 0 ? m.revenuePerYear / m.capPerYear : 0;
  return (
    <li class={`mkt${m.phys ? ' mkt--phys' : ''}`}>
      <div class="mkt__head">
        <span class="mkt__name">{m.label}</span>
        <Chip tone={m.phys ? 'phys' : 'cog'}>{m.phys ? tr('体力', 'physical') : tr('认知', 'cognitive')}</Chip>
      </div>
      <ValueList label={tr(`${m.label} 市场`, `${m.label} market`)}>
        <ValueRow label={tr('市场上限', 'Market ceiling')} text={tr(`${formatUsd(m.capPerYear)}/年`, `${formatUsd(m.capPerYear)}/yr`)} detail={tr('这一类已经交给 AI 的工作，按你的价位折成的收入', 'Work of this kind already handed to AI, as revenue at your price level')} />
        <ValueRow label={tr('你能卖进去', 'You can sell')} text={tr(`${formatUsd(m.demandPerYear)}/年`, `${formatUsd(m.demandPerYear)}/yr`)}
          detail={m.phys
            ? tr(`要靠${m.channel !== null ? ` ${CHANNEL_LABELS[m.channel]}` : tr('实体产品', ' physical products')}出货才能卖：阶段二起开放${m.channel === 'optimus' ? tr('，还要研究“灵巧手”', ', and requires researching “Dexterous hands”') : ''}，卖多少看产量和单价`, `Needs shipments of${m.channel !== null ? ` ${CHANNEL_LABELS[m.channel]}` : tr('实体产品', ' physical products')}: opens in phase two${m.channel === 'optimus' ? tr('，还要研究“灵巧手”', ', and requires researching “Dexterous hands”') : ''}; how much you sell depends on output and unit price`)
            : m.saleableShare !== null ? tr(`你的模型能触达 ${formatPct(m.saleableShare)}（落后前沿就卖不上价）`, `Your model can reach ${formatPct(m.saleableShare)} (trailing the frontier lowers the price)`) : undefined}
          tone={m.phys ? 'muted' : 'default'} />
        <ValueRow label={tr('你的收入', 'Your revenue')} text={tr(`${formatUsd(m.revenuePerYear)}/年`, `${formatUsd(m.revenuePerYear)}/yr`)}
          detail={m.revenuePerYear > 0 ? tr(`占这一类市场的 ${formatPct(share)}`, `${formatPct(share)} of this market`) : m.phys ? tr('还卖不了', 'Cannot sell yet') : tr('服务算力或模型能力不够', 'Not enough service compute or model capability')}
          tone={m.revenuePerYear > 0 ? 'good' : 'muted'} />
      </ValueList>
    </li>
  );
}

function MarketsCard({ v }: { v: WorldTabView }) {
  return (
    <Card title={tr('六个市场', 'Six markets')} subtitle={tr('世界把工作交给 AI 的四类认知工作和两类体力工作。上限由世界层推演给出，你只能卖进自己触达得到的那部分。', 'Four kinds of cognitive work and two kinds of physical work that the world hands to AI. The caps come from the world layer; you can only sell into the part you can reach.')} level={3}>
      <p class="fineprint">{tr(<>季度市场数据，围绕趋势波动：{v.marketData.asOfDateText}起的这一季，上限、能卖进去的、可卖份额都按这一份算，收入也按它结算。下次更新 {v.marketData.nextUpdateDateText}。</>, <>Quarterly market data that fluctuates around a trend. For the quarter starting {v.marketData.asOfDateText}, the caps, what you can sell and the reachable share all use this set, and revenue is settled on it. Next update {v.marketData.nextUpdateDateText}.</>)}</p>
      <ValueList label={tr('合计', 'Total')}>
        <ValueRow label={tr('你的 AI 收入', 'Your AI revenue')} text={tr(`${formatUsd(v.revenuePerYear)}/年`, `${formatUsd(v.revenuePerYear)}/yr`)} detail={tr('六类合计（认知四类现在是全部）', 'Total of all six (for now all from the four cognitive kinds)')} />
        <ValueRow label={tr('认知类能卖的需求', 'Cognitive demand you can sell to')} text={tr(`${formatUsd(v.cognitiveDemandPerYear)}/年`, `${formatUsd(v.cognitiveDemandPerYear)}/yr`)}
          detail={tr(`服务算力按现在的价位能挣 ${formatUsd(v.serveCapacityPerYear)}/年`, `At current prices your service compute can earn ${formatUsd(v.serveCapacityPerYear)}/yr`)} />
        <ValueRow label={tr('卡在哪', 'What limits it')} text={v.serveLimitedBy === 'compute' ? tr('服务算力不够', 'Not enough service compute') : tr('能卖的需求不够', 'Not enough demand you can reach')}
          detail={v.serveLimitedBy === 'compute' ? tr('把更多算力分给 Grok 服务（建造页签），或多建算力', 'Give more compute to Grok services (Build tab), or build more') : tr('模型再强一点、或等世界把更多工作交给 AI', 'A stronger model, or the world handing more work to AI')}
          tone="warn" />
      </ValueList>
      <ul class="mkt-list">
        {v.markets.map((m) => <MarketRow key={m.key} m={m} />)}
      </ul>
      <p class="fineprint">{tr(<>体力两类（{v.markets.filter((m) => m.phys).map((m) => m.label).join(tr('、', ', '))}）的上限照常推演；要靠 Optimus 与 Cybercab 的产量去卖，阶段二起开放（Optimus 还要研究“灵巧手”）。</>, <>The caps of the two physical markets ({v.markets.filter((m) => m.phys).map((m) => m.label).join(tr('、', ', '))}) follow the model as usual. Selling there takes Optimus and Cybercab output and opens in phase two (Optimus also needs “Dexterous hands”).</>)}</p>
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
      <p class="fineprint">{tr('世界页签上的数都是这局的情景推演，不是对现实的预测，也不构成投资建议。', 'The figures in the World tab are this game’s scenario. They are not forecasts of reality or investment advice.')}</p>
    </div>
  );
}
