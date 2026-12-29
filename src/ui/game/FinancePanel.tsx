// FinancePanel.tsx — 公司页签的钱：各公司的现金、市值、债务与利率；合并状态；现金流表；资本计划（份额可改）；
// 融资（增发 / 私募、发债、还债）与关联交易。每个操作在点之前就显示代价（折价、利率、额度还剩多少）。

import { useState } from 'preact/hooks';
import { Card, Disclosure } from '../components/Basics';
import { SegmentedControl } from '../components/Segmented';
import { Slider } from '../components/Slider';
import { type CompanyTabView, type EntityFinanceView } from '../../sim/selectors';
import type { CapexLine } from '../../sim/economy';
import type { EntityId, PublicEntityId } from '../../sim/ids';
import { DAYS_PER_YEAR } from '../../data/balance';
import { formatPct, formatUsd } from '../format';
import { formatDays } from './units';
import { gameStore } from './session';
import { ActionButton } from './ActionButton';
import { ConfirmAction, Hint, ShareSliders } from './controls';
import { ValueList, ValueRow } from './ValueRow';
import { t as tr } from '../i18n/lang';
import { previewDebt, previewEquity, previewRelatedParty } from './previews';

/** 金额滑杆的步长：1 亿美元。 */
const USD_STEP = 1e8;

const amountText = (usd: number) => (usd > 0 ? formatUsd(usd) : '0');

export function EntitiesCard({ v }: { v: CompanyTabView }) {
  return (
    <Card title={tr('各公司', 'Companies')} subtitle={tr(`信誉 ${Math.round(v.credibility)}（影响估值、发债利率和增发折价）${v.inWinter ? tr(' · 投资寒冬：估值打折，融资更贵', ' · Investment winter: valuations are marked down and funding costs more') : ''}`, `Credibility ${Math.round(v.credibility)} (affects valuation, bond rates and the discount on new shares)${v.inWinter ? tr(' · 投资寒冬：估值打折，融资更贵', ' · Investment winter: valuations are marked down and funding costs more') : ''}`)} level={3}>
      <div class="entity-grid">
        {v.entities.map((e) => (
          <div class="entity">
            <div class="entity__name">{e.label}<span class="entity__kind">{e.isPublic ? tr('上市', 'Public') : tr('私营', 'Private')}</span></div>
            <ValueList label={tr(`${e.label} 财务`, `${e.label} finances`)}>
              <ValueRow label={tr('现金', 'Cash')} text={formatUsd(e.cashUsd)} />
              <ValueRow label={e.isPublic ? tr('市值', 'Market cap') : tr('估值', 'Valuation')} text={formatUsd(e.marketCapUsd)} />
              {e.isPublic && <ValueRow label={tr('债务', 'Debt')} text={formatUsd(e.debtUsd)} detail={tr(`年利率 ${formatPct(e.debtRate, { decimals: 1 })}`, `Interest ${formatPct(e.debtRate, { decimals: 1 })} a year`)} />}
            </ValueList>
          </div>
        ))}
      </div>
      {v.merged && <p class="fineprint">{tr('合并后 Tesla 与 SpaceX 共用一个资金池：上面两家显示的是同一笔现金。', 'Since the merger, Tesla and SpaceX share one pool of money: the two show the same cash.')}</p>}
      <ValueList label={tr('合并', 'Merger')}>
        <ValueRow label={tr('Tesla 与 SpaceX 合并', 'Tesla and SpaceX have merged')} text={v.mergerStatus} detail={v.mergerNote} tone={v.mergerReview ? 'warn' : 'default'} />
      </ValueList>
    </Card>
  );
}

export function CashFlowCard({ v }: { v: CompanyTabView }) {
  const rev = v.flows.filter((r) => r.kind === 'revenue' && (r.prevMonth !== 0 || r.yearToDate !== 0));
  const cost = v.flows.filter((r) => r.kind === 'cost' && (r.prevMonth !== 0 || r.yearToDate !== 0));
  return (
    <Card title={tr('现金流', 'Cash flow')} subtitle={tr('全集团合计；投资（芯片、机房、卫星、发射、项目、研究）也算支出。', 'Whole group. Investment (chips, data centers, satellites, launches, projects, research) counts as spending.')} level={3}>
      <ValueList label={tr('净现金流', 'Net cash flow')}>
        <ValueRow label={tr('上月净现金流（扣除投资）', 'Net cash flow last month (after investment)')} text={formatUsd(v.operatingNetPrevMonth)} tone={v.operatingNetPrevMonth < 0 ? 'bad' : 'good'} />
        <ValueRow label={tr('本年至今', 'Year to date')} text={formatUsd(v.operatingNetYtd)} tone={v.operatingNetYtd < 0 ? 'bad' : 'good'} />
      </ValueList>
      <Disclosure summary={tr('逐项明细（上月 · 本年至今）', 'Line by line (last month · year to date)')}>
        <table class="flow-table">
          <thead><tr><th scope="col">{tr('项目', 'Item')}</th><th scope="col">{tr('上月', 'Last month')}</th><th scope="col">{tr('本年至今', 'Year to date')}</th></tr></thead>
          <tbody>
            <tr class="flow-table__group"><th scope="rowgroup" colSpan={3}>{tr('收入', 'Revenue')}</th></tr>
            {rev.map((r) => (
              <>
                <tr><th scope="row">{r.label}</th><td class="num">{formatUsd(r.prevMonth)}</td><td class="num">{formatUsd(r.yearToDate)}</td></tr>
                {r.line === 'otherRevenue' && v.spsRevenuePerYear > 0 && (
                  <tr class="flow-table__sub"><th scope="row">{tr('其中 SPS 售电', 'of which SPS electricity sales')}</th><td colSpan={2}>{tr(<>{formatUsd(v.spsRevenuePerYear)}/年（按当前售出年化）</>, <>{formatUsd(v.spsRevenuePerYear)}/yr (annualized from current sales)</>)}</td></tr>
                )}
              </>
            ))}
            <tr class="flow-table__group"><th scope="rowgroup" colSpan={3}>{tr('支出', 'Spending')}</th></tr>
            {cost.map((r) => <tr><th scope="row">{r.label}</th><td class="num">{formatUsd(r.prevMonth)}</td><td class="num">{formatUsd(r.yearToDate)}</td></tr>)}
          </tbody>
        </table>
      </Disclosure>
    </Card>
  );
}

export function CapitalPlanCard({ v }: { v: CompanyTabView }) {
  const p = v.plan;
  const month = (d: number) => formatUsd(d * DAYS_PER_YEAR / 12);
  return (
    <Card title={tr('资本计划', 'Capital plan')} subtitle={tr(`管 ${p.poolLabel} 的投资（Tesla 等其他公司只看现金）。份额只在钱不够分时起作用：需求不到份额的线把余量让给别的线；份额为 0 的线拿不到钱。`, `Governs investment by ${p.poolLabel.replace(/^The /, 'the ')} (Tesla and the other companies only watch their cash). Shares matter only when money is short: a line that needs less than its share passes the rest on, and a line with a 0% share gets nothing.`)} level={3}>
      <ValueList label={tr('资本计划概况', 'Capital plan overview')}>
        <ValueRow label={tr('当前计划', 'Current plan')} text={p.label} detail={tr(`松紧：${p.stanceLabel}（每年动用约 ${formatPct(p.reserveDrawPerYear)} 现金储备）；松紧由董事会定`, `Stance: ${p.stanceLabel} (draws about ${formatPct(p.reserveDrawPerYear)} of cash reserves a year); set by the board`)} />
        <ValueRow label={tr('每月可投', 'Available to invest per month')} text={month(p.dailyBudgetUsd)} detail={p.constrained ? tr('钱不够分，份额正在起作用', 'Money is short, so the shares are in effect') : tr('钱够分，各线想花多少给多少', 'Enough money: every line gets what it asks for')} tone={p.constrained ? 'warn' : 'default'} />
        <ValueRow label={tr(`${p.poolLabel} 现金`, `${p.poolLabel} cash`)} text={formatUsd(p.poolCashUsd)} />
      </ValueList>
      <ShareSliders
        label={tr('各投资线的份额', 'Share of each investment line')}
        items={p.lines.map((l) => ({ key: l.line, label: l.label, value: l.share }))}
        itemDetail={(_, i) => tr(`近期想花 ${month(p.lines[i].demandDailyUsd)}/月 · 实拿 ${month(p.lines[i].grantDailyUsd)}/月`, `Wants ${month(p.lines[i].demandDailyUsd)}/mo · gets ${month(p.lines[i].grantDailyUsd)}/mo`)}
        toAction={(vals) => {
          const allocation = {} as Record<CapexLine, number>;
          p.lines.forEach((l, i) => { allocation[l.line] = vals[i]; });
          return { type: 'setCapitalAllocation', allocation };
        }}
      />
      <p class="fineprint">{tr('改份额后计划变成「自定义份额」，下次董事会可以换回有名字的计划。', 'Changing the shares turns the plan into “Custom shares”; you can switch back to a named plan at the next board meeting.')}</p>
    </Card>
  );
}

function EntityPicker({ value, onChange, entities }: { value: EntityId; onChange: (e: EntityId) => void; entities: EntityFinanceView[] }) {
  return <SegmentedControl label={tr('公司', 'Company')} value={value} onChange={onChange} options={entities.map((e) => ({ value: e.entity, label: e.label }))} />;
}

function AmountSlider({ label, max, value, onInput }: { label: string; max: number; value: number; onInput: (v: number) => void }) {
  const steps = Math.floor(max / USD_STEP);
  return (
    <Slider label={label} value={Math.min(value, steps * USD_STEP)} min={0} max={Math.max(USD_STEP, steps * USD_STEP)} step={USD_STEP}
      format={amountText} disabled={steps < 1} onInput={onInput} onChange={onInput} hint={steps < 1 ? tr('额度不足 1 亿美元', 'Room is below $100 million') : undefined} />
  );
}

function EquityOp({ v }: { v: CompanyTabView }) {
  const [entity, setEntity] = useState<EntityId>('spacex');
  const [usd, setUsd] = useState(0);
  const e = v.entities.find((x) => x.entity === entity)!;
  const s = gameStore.state;
  if (!s) return null;
  const pv = previewEquity(s, entity, usd);
  const kind = e.isPublic ? tr('增发', 'Share issue') : tr('私募', 'Private placement');
  return (
    <div class="op">
      <h4 class="op__title">{tr('增发 / 私募', 'Share issue / private placement')}</h4>
      <EntityPicker value={entity} onChange={(x) => { setEntity(x); setUsd(0); }} entities={v.entities} />
      {e.equityBlocked ? <Hint>{e.equityBlocked}</Hint> : (
        <>
          <AmountSlider label={tr(`卖出市值（本季度还剩 ${formatUsd(pv.roomUsd)}）`, `Value to sell (${formatUsd(pv.roomUsd)} left this quarter)`)} max={pv.roomUsd} value={usd} onInput={setUsd} />
          <ValueList label={tr(`${kind}的代价`, `Cost of the ${kind}`)}>
            <ValueRow label={tr('折价', 'Discount')} text={formatPct(pv.discount)} detail={tr('信誉越低、寒冬里折价越大', 'Larger when credibility is low or during an investment winter')} />
            <ValueRow label={tr('实际到账', 'Cash received')} text={formatUsd(pv.netUsd)} />
            <ValueRow label={tr('老股东被稀释', 'Dilution of existing holders')} text={formatPct(pv.dilutionShare, { decimals: 2 })} detail={tr(`2027 年以来累计 ${formatPct(e.dilution, { decimals: 2 })}`, `${formatPct(e.dilution, { decimals: 2 })} in total since 2027`)} />
            <ValueRow label={tr('估值承压', 'Pressure on valuation')} text={formatPct(pv.valuationHit, { decimals: 1 })} detail={tr(`约 ${formatDays(v.rules.equityOverhangDays)}恢复；期间压低市值和后续额度`, `Recovers in about ${formatDays(v.rules.equityOverhangDays)}; until then it lowers market cap and later room`)} tone={pv.valuationHit > 0.02 ? 'warn' : 'default'} />
          </ValueList>
          <p class="fineprint">{tr(<>季度上限是市值的 {formatPct(e.equityQuarterCapShare, { decimals: 1 })}。</>, <>The quarterly limit is {formatPct(e.equityQuarterCapShare, { decimals: 1 })} of market cap.</>)}</p>
          <ConfirmAction label={`${kind} ${amountText(usd)}`} disabled={pv.blocked !== null}
            question={tr(`确认${kind}？卖出 ${formatUsd(usd)} 市值的新股，到账 ${formatUsd(pv.netUsd)}，老股东稀释 ${formatPct(pv.dilutionShare, { decimals: 2 })}，不能撤回。`, `Confirm the ${kind}? Sell ${formatUsd(usd)} of new shares, receive ${formatUsd(pv.netUsd)}, dilute existing holders by ${formatPct(pv.dilutionShare, { decimals: 2 })}. This cannot be undone.`)}
            confirmLabel={tr(`确认${kind}`, `Confirm ${kind}`)} variant="primary"
            action={{ type: 'raiseEquity', entity, usd }} onDone={() => setUsd(0)} />
        </>
      )}
    </div>
  );
}

function DebtOp({ v }: { v: CompanyTabView }) {
  const [entity, setEntity] = useState<PublicEntityId>('spacex');
  const [usd, setUsd] = useState(0);
  const [repay, setRepay] = useState(0);
  const s = gameStore.state;
  if (!s) return null;
  const e = v.entities.find((x) => x.entity === entity)!;
  const pv = previewDebt(s, entity, usd);
  const repayMax = Math.min(e.debtUsd, e.cashUsd);
  return (
    <div class="op">
      <h4 class="op__title">{tr('发债与还债', 'Borrow and repay')}</h4>
      <SegmentedControl label={tr('公司', 'Company')} value={entity} onChange={(x) => { setEntity(x); setUsd(0); setRepay(0); }}
        options={[{ value: 'spacex', label: 'SpaceX' }, { value: 'tesla', label: 'Tesla' }]} />
      <AmountSlider label={tr(`借款（还能借 ${formatUsd(pv.capacityUsd)}）`, `Borrow (${formatUsd(pv.capacityUsd)} more available)`)} max={pv.capacityUsd} value={usd} onInput={setUsd} />
      <ValueList label={tr('发债的代价', 'Cost of borrowing')}>
        <ValueRow label={tr('现在的年利率', 'Interest rate now')} text={formatPct(pv.rateNow, { decimals: 1 })} />
        <ValueRow label={tr('借完之后（作用于全部债务）', 'After borrowing (applies to all debt)')} text={formatPct(pv.rateAfter, { decimals: 1 })} tone={pv.rateAfter > pv.rateNow + 0.005 ? 'warn' : 'default'} />
        <ValueRow label={tr('借完之后每年利息', 'Yearly interest after borrowing')} text={formatUsd(pv.interestAfterPerYear)} />
      </ValueList>
      <p class="fineprint">{tr(<>额度 = 年化经营现金流的 {v.rules.debtMaxLeverage} 倍与市值的 {formatPct(v.rules.debtMaxShareOfMarketCap)} 中较小的那个，减去现有债务；杠杆越高，利差越大。付不出的利息滚进债务。</>, <>Room = the smaller of {v.rules.debtMaxLeverage}× annualized operating cash flow and {formatPct(v.rules.debtMaxShareOfMarketCap)} of market cap, minus existing debt. Higher leverage means a wider spread. Unpaid interest is added to the debt.</>)}</p>
      <ActionButton label={tr(`发债 ${amountText(usd)}`, `Borrow ${amountText(usd)}`)} disabled={pv.blocked !== null} action={{ type: 'issueDebt', entity, usd }} onDone={() => setUsd(0)} />
      {e.debtUsd > 0 && (
        <>
          <AmountSlider label={tr(`还款（债务 ${formatUsd(e.debtUsd)}）`, `Repay (debt ${formatUsd(e.debtUsd)})`)} max={repayMax} value={repay} onInput={setRepay} />
          <ActionButton label={tr(`还债 ${amountText(repay)}`, `Repay ${amountText(repay)}`)} variant="secondary" disabled={!(repay > 0)} action={{ type: 'repayDebt', entity, usd: repay }} onDone={() => setRepay(0)} />
        </>
      )}
    </div>
  );
}

function RelatedPartyOp({ v }: { v: CompanyTabView }) {
  const [from, setFrom] = useState<EntityId>('tesla');
  const [to, setTo] = useState<EntityId>('spacex');
  const [usd, setUsd] = useState(0);
  const s = gameStore.state;
  if (!s) return null;
  const rp = v.relatedParty;
  const fromCash = v.entities.find((x) => x.entity === from)!.cashUsd;
  const pv = previewRelatedParty(s, from, to, usd);
  const over = pv.excessUsd > 0;
  const label = (x: EntityId) => v.entities.find((e) => e.entity === x)?.label ?? x;
  return (
    <div class="op">
      <h4 class="op__title">{tr('关联交易', 'Related-party transfers')}</h4>
      <p class="fineprint">{tr(<>本年累计 {formatUsd(rp.yearUsd)} / 额度 {formatUsd(rp.limitUsd)}；超额部分罚 {formatPct(rp.fineShare)}，每年第一次越线记一次诉讼、扣 {rp.credibilityHit} 点信誉。累计诉讼 {rp.lawsuits} 次。</>, <>{formatUsd(rp.yearUsd)} so far this year / limit {formatUsd(rp.limitUsd)}. Amounts over the limit are fined {formatPct(rp.fineShare)}; the first breach each year also brings a lawsuit and costs {rp.credibilityHit} credibility. Lawsuits so far: {rp.lawsuits}.</>)}</p>
      <div class="field-row">
        <label class="field"><span class="field__label">{tr('转出', 'From')}</span>
          <select class="field__input" value={from} onChange={(e) => { setFrom((e.currentTarget as HTMLSelectElement).value as EntityId); setUsd(0); }}>
            {v.entities.map((e) => <option value={e.entity}>{e.label}</option>)}
          </select>
        </label>
        <label class="field"><span class="field__label">{tr('转入', 'To')}</span>
          <select class="field__input" value={to} onChange={(e) => setTo((e.currentTarget as HTMLSelectElement).value as EntityId)}>
            {v.entities.map((e) => <option value={e.entity}>{e.label}</option>)}
          </select>
        </label>
      </div>
      <AmountSlider label={tr('金额', 'Amount')} max={fromCash} value={usd} onInput={setUsd} />
      {over && <Hint>{tr(<>这一笔有 {formatUsd(pv.excessUsd)} 超出年度额度，罚款 {formatUsd(pv.fineUsd)}{pv.firstCrossing ? tr(`，并记一次诉讼、扣 ${pv.credibilityHit} 点信誉`, `, plus a lawsuit and −${pv.credibilityHit} credibility`) : ''}。</>, <>{formatUsd(pv.excessUsd)} of this transfer is over the yearly limit: fine {formatUsd(pv.fineUsd)}{pv.firstCrossing ? tr(`，并记一次诉讼、扣 ${pv.credibilityHit} 点信誉`, `, plus a lawsuit and −${pv.credibilityHit} credibility`) : ''}.</>)}</Hint>}
      {pv.blocked && usd > 0 && <Hint>{pv.blocked}</Hint>}
      <ConfirmAction label={tr(`划转 ${amountText(usd)}`, `Transfer ${amountText(usd)}`)} disabled={pv.blocked !== null}
        question={over ? tr(`确认划转？会被罚款 ${formatUsd(pv.fineUsd)}${pv.firstCrossing ? tr(`并扣 ${pv.credibilityHit} 点信誉`, ` and lose ${pv.credibilityHit} credibility`) : ''}。`, `Confirm the transfer? You will be fined ${formatUsd(pv.fineUsd)}${pv.firstCrossing ? tr(`并扣 ${pv.credibilityHit} 点信誉`, ` and lose ${pv.credibilityHit} credibility`) : ''}.`) : tr(`确认从 ${label(from)} 划转 ${formatUsd(usd)} 到 ${label(to)}？本年累计将是 ${formatUsd(pv.yearAfterUsd)}。`, `Transfer ${formatUsd(usd)} from ${label(from)} to ${label(to)}? That brings this year’s total to ${formatUsd(pv.yearAfterUsd)}.`)}
        confirmLabel={tr('确认划转', 'Confirm transfer')}
        action={{ type: 'relatedPartyTransfer', from, to, usd, kind: 'transfer' }} onDone={() => setUsd(0)} />
    </div>
  );
}

export function FinancingCard({ v }: { v: CompanyTabView }) {
  return (
    <Card title={tr('融资', 'Funding')} subtitle={tr('每个操作下面先列出代价；点下去才生效。', 'Each action lists its cost first and only takes effect when you tap it.')} level={3}>
      <EquityOp v={v} />
      <DebtOp v={v} />
      <RelatedPartyOp v={v} />
    </Card>
  );
}
