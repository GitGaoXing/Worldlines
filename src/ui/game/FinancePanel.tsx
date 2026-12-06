// FinancePanel.tsx — 公司页签的钱：各公司的现金、市值、债务与利率；合并状态；现金流表；资本计划（份额可改）；
// 融资（增发 / 私募、发债、还债）与关联交易。每个操作在点之前就显示代价（折价、利率、额度还剩多少）。

import { useState } from 'preact/hooks';
import { Card, Disclosure } from '../components/Basics';
import { SegmentedControl } from '../components/Segmented';
import { Slider } from '../components/Slider';
import {
  previewDebt, previewEquity, previewRelatedParty, type CompanyTabView, type EntityFinanceView,
} from '../../sim/selectors';
import type { CapexLine } from '../../sim/economy';
import type { EntityId, PublicEntityId } from '../../sim/ids';
import { DAYS_PER_YEAR } from '../../data/balance';
import { formatPct, formatUsd } from '../format';
import { formatDays } from './units';
import { gameStore } from './session';
import { ActionButton } from './ActionButton';
import { ConfirmAction, Hint, ShareSliders } from './controls';
import { ValueList, ValueRow } from './ValueRow';

/** 金额滑杆的步长：1 亿美元。 */
const USD_STEP = 1e8;

const amountText = (usd: number) => (usd > 0 ? formatUsd(usd) : '0');

export function EntitiesCard({ v }: { v: CompanyTabView }) {
  return (
    <Card title="各公司" subtitle={`信誉 ${Math.round(v.credibility)}（影响估值、发债利率和增发折价）${v.inWinter ? ' · 投资寒冬：估值打折，融资更贵' : ''}`} level={3}>
      <div class="entity-grid">
        {v.entities.map((e) => (
          <div class="entity">
            <div class="entity__name">{e.label}<span class="entity__kind">{e.isPublic ? '上市' : '私营'}</span></div>
            <ValueList label={`${e.label} 财务`}>
              <ValueRow label="现金" text={formatUsd(e.cashUsd)} />
              <ValueRow label={e.isPublic ? '市值' : '估值'} text={formatUsd(e.marketCapUsd)} />
              {e.isPublic && <ValueRow label="债务" text={formatUsd(e.debtUsd)} detail={`年利率 ${formatPct(e.debtRate, { decimals: 1 })}`} />}
            </ValueList>
          </div>
        ))}
      </div>
      {v.merged && <p class="fineprint">合并后 Tesla 与 SpaceX 共用一个资金池：上面两家显示的是同一笔现金。</p>}
      <ValueList label="合并">
        <ValueRow label="Tesla 与 SpaceX 合并" text={v.mergerStatus} detail={v.mergerNote} tone={v.mergerReview ? 'warn' : 'default'} />
      </ValueList>
    </Card>
  );
}

export function CashFlowCard({ v }: { v: CompanyTabView }) {
  const rev = v.flows.filter((r) => r.kind === 'revenue' && (r.prevMonth !== 0 || r.yearToDate !== 0));
  const cost = v.flows.filter((r) => r.kind === 'cost' && (r.prevMonth !== 0 || r.yearToDate !== 0));
  return (
    <Card title="现金流" subtitle="全集团合计；投资（芯片、机房、卫星、发射、项目、研究）也算支出。" level={3}>
      <ValueList label="净现金流">
        <ValueRow label="上月净现金流（扣除投资）" text={formatUsd(v.operatingNetPrevMonth)} tone={v.operatingNetPrevMonth < 0 ? 'bad' : 'good'} />
        <ValueRow label="本年至今" text={formatUsd(v.operatingNetYtd)} tone={v.operatingNetYtd < 0 ? 'bad' : 'good'} />
      </ValueList>
      <Disclosure summary="逐项明细（上月 · 本年至今）">
        <table class="flow-table">
          <thead><tr><th scope="col">项目</th><th scope="col">上月</th><th scope="col">本年至今</th></tr></thead>
          <tbody>
            <tr class="flow-table__group"><th scope="rowgroup" colSpan={3}>收入</th></tr>
            {rev.map((r) => (
              <>
                <tr><th scope="row">{r.label}</th><td class="num">{formatUsd(r.prevMonth)}</td><td class="num">{formatUsd(r.yearToDate)}</td></tr>
                {r.line === 'otherRevenue' && v.spsRevenuePerYear > 0 && (
                  <tr class="flow-table__sub"><th scope="row">其中 SPS 售电</th><td colSpan={2}>{formatUsd(v.spsRevenuePerYear)}/年（按现在的售出量年化）</td></tr>
                )}
              </>
            ))}
            <tr class="flow-table__group"><th scope="rowgroup" colSpan={3}>支出</th></tr>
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
    <Card title="资本计划" subtitle={`管 ${p.poolLabel} 的投资（Tesla 等其他公司只看现金）。份额只在钱不够分时起作用：需求不到份额的线把余量让给别的线；份额为 0 的线拿不到钱。`} level={3}>
      <ValueList label="资本计划概况">
        <ValueRow label="当前计划" text={p.label} detail={`松紧：${p.stanceLabel}（每年动用约 ${formatPct(p.reserveDrawPerYear)} 现金储备）；松紧由季度董事会定`} />
        <ValueRow label="每月可投" text={month(p.dailyBudgetUsd)} detail={p.constrained ? '钱不够分，份额正在起作用' : '钱够分，各线想花多少给多少'} tone={p.constrained ? 'warn' : 'default'} />
        <ValueRow label={`${p.poolLabel} 现金`} text={formatUsd(p.poolCashUsd)} />
      </ValueList>
      <ShareSliders
        label="各投资线的份额"
        items={p.lines.map((l) => ({ key: l.line, label: l.label, value: l.share }))}
        itemDetail={(_, i) => `近期想花 ${month(p.lines[i].demandDailyUsd)}/月 · 实拿 ${month(p.lines[i].grantDailyUsd)}/月`}
        toAction={(vals) => {
          const allocation = {} as Record<CapexLine, number>;
          p.lines.forEach((l, i) => { allocation[l.line] = vals[i]; });
          return { type: 'setCapitalAllocation', allocation };
        }}
      />
      <p class="fineprint">改份额后计划变成「自定义份额」，下次董事会可以换回有名字的计划。</p>
    </Card>
  );
}

function EntityPicker({ value, onChange, entities }: { value: EntityId; onChange: (e: EntityId) => void; entities: EntityFinanceView[] }) {
  return <SegmentedControl label="公司" value={value} onChange={onChange} options={entities.map((e) => ({ value: e.entity, label: e.label }))} />;
}

function AmountSlider({ label, max, value, onInput }: { label: string; max: number; value: number; onInput: (v: number) => void }) {
  const steps = Math.floor(max / USD_STEP);
  return (
    <Slider label={label} value={Math.min(value, steps * USD_STEP)} min={0} max={Math.max(USD_STEP, steps * USD_STEP)} step={USD_STEP}
      format={amountText} disabled={steps < 1} onInput={onInput} onChange={onInput} hint={steps < 1 ? '额度不足 1 亿美元' : undefined} />
  );
}

function EquityOp({ v }: { v: CompanyTabView }) {
  const [entity, setEntity] = useState<EntityId>('spacex');
  const [usd, setUsd] = useState(0);
  const e = v.entities.find((x) => x.entity === entity)!;
  const s = gameStore.state;
  if (!s) return null;
  const pv = previewEquity(s, entity, usd);
  const kind = e.isPublic ? '增发' : '私募';
  return (
    <div class="op">
      <h4 class="op__title">增发 / 私募</h4>
      <EntityPicker value={entity} onChange={(x) => { setEntity(x); setUsd(0); }} entities={v.entities} />
      {e.equityBlocked ? <Hint>{e.equityBlocked}</Hint> : (
        <>
          <AmountSlider label={`卖出市值（本季度还剩 ${formatUsd(pv.roomUsd)}）`} max={pv.roomUsd} value={usd} onInput={setUsd} />
          <ValueList label={`${kind}的代价`}>
            <ValueRow label="折价" text={formatPct(pv.discount)} detail="信誉越低、寒冬里折价越大" />
            <ValueRow label="实际到账" text={formatUsd(pv.netUsd)} />
            <ValueRow label="老股东被稀释" text={formatPct(pv.dilutionShare, { decimals: 2 })} detail={`2027 年以来累计 ${formatPct(e.dilution, { decimals: 2 })}`} />
            <ValueRow label="估值承压" text={formatPct(pv.valuationHit, { decimals: 1 })} detail={`约 ${formatDays(v.rules.equityOverhangDays)}恢复；期间压低市值和后续额度`} tone={pv.valuationHit > 0.02 ? 'warn' : 'default'} />
          </ValueList>
          <p class="fineprint">季度上限是市值的 {formatPct(e.equityQuarterCapShare, { decimals: 1 })}。</p>
          <ConfirmAction label={`${kind} ${amountText(usd)}`} disabled={pv.blocked !== null}
            question={`确认${kind}？卖出 ${formatUsd(usd)} 市值的新股，到账 ${formatUsd(pv.netUsd)}，老股东稀释 ${formatPct(pv.dilutionShare, { decimals: 2 })}，不能撤回。`}
            confirmLabel={`确认${kind}`} variant="primary"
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
      <h4 class="op__title">发债与还债</h4>
      <SegmentedControl label="公司" value={entity} onChange={(x) => { setEntity(x); setUsd(0); setRepay(0); }}
        options={[{ value: 'spacex', label: 'SpaceX' }, { value: 'tesla', label: 'Tesla' }]} />
      <AmountSlider label={`借款（还能借 ${formatUsd(pv.capacityUsd)}）`} max={pv.capacityUsd} value={usd} onInput={setUsd} />
      <ValueList label="发债的代价">
        <ValueRow label="现在的年利率" text={formatPct(pv.rateNow, { decimals: 1 })} />
        <ValueRow label="借完之后（作用于全部债务）" text={formatPct(pv.rateAfter, { decimals: 1 })} tone={pv.rateAfter > pv.rateNow + 0.005 ? 'warn' : 'default'} />
        <ValueRow label="借完之后每年利息" text={formatUsd(pv.interestAfterPerYear)} />
      </ValueList>
      <p class="fineprint">额度 = 年化经营现金流的 {v.rules.debtMaxLeverage} 倍与市值的 {formatPct(v.rules.debtMaxShareOfMarketCap)} 中较小的那个，减去现有债务；杠杆越高，利差越大。付不出的利息滚进债务。</p>
      <ActionButton label={`发债 ${amountText(usd)}`} disabled={pv.blocked !== null} action={{ type: 'issueDebt', entity, usd }} onDone={() => setUsd(0)} />
      {e.debtUsd > 0 && (
        <>
          <AmountSlider label={`还款（债务 ${formatUsd(e.debtUsd)}）`} max={repayMax} value={repay} onInput={setRepay} />
          <ActionButton label={`还债 ${amountText(repay)}`} variant="secondary" disabled={!(repay > 0)} action={{ type: 'repayDebt', entity, usd: repay }} onDone={() => setRepay(0)} />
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
      <h4 class="op__title">关联交易</h4>
      <p class="fineprint">本年累计 {formatUsd(rp.yearUsd)} / 额度 {formatUsd(rp.limitUsd)}；超额部分罚 {formatPct(rp.fineShare)}，每年第一次越线记一次诉讼、扣 {rp.credibilityHit} 点信誉。累计诉讼 {rp.lawsuits} 次。</p>
      <div class="field-row">
        <label class="field"><span class="field__label">转出</span>
          <select class="field__input" value={from} onChange={(e) => { setFrom((e.currentTarget as HTMLSelectElement).value as EntityId); setUsd(0); }}>
            {v.entities.map((e) => <option value={e.entity}>{e.label}</option>)}
          </select>
        </label>
        <label class="field"><span class="field__label">转入</span>
          <select class="field__input" value={to} onChange={(e) => setTo((e.currentTarget as HTMLSelectElement).value as EntityId)}>
            {v.entities.map((e) => <option value={e.entity}>{e.label}</option>)}
          </select>
        </label>
      </div>
      <AmountSlider label="金额" max={fromCash} value={usd} onInput={setUsd} />
      {over && <Hint>这一笔有 {formatUsd(pv.excessUsd)} 超出年度额度，罚款 {formatUsd(pv.fineUsd)}{pv.firstCrossing ? `，并记一次诉讼、扣 ${pv.credibilityHit} 点信誉` : ''}。</Hint>}
      {pv.blocked && usd > 0 && <Hint>{pv.blocked}</Hint>}
      <ConfirmAction label={`划转 ${amountText(usd)}`} disabled={pv.blocked !== null}
        question={over ? `确认划转？会被罚款 ${formatUsd(pv.fineUsd)}${pv.firstCrossing ? `并扣 ${pv.credibilityHit} 点信誉` : ''}。` : `确认从 ${label(from)} 划转 ${formatUsd(usd)} 到 ${label(to)}？本年累计将是 ${formatUsd(pv.yearAfterUsd)}。`}
        confirmLabel="确认划转"
        action={{ type: 'relatedPartyTransfer', from, to, usd, kind: 'transfer' }} onDone={() => setUsd(0)} />
    </div>
  );
}

export function FinancingCard({ v }: { v: CompanyTabView }) {
  return (
    <Card title="融资" subtitle="每个操作下面先列出代价；点下去才生效。" level={3}>
      <EquityOp v={v} />
      <DebtOp v={v} />
      <RelatedPartyOp v={v} />
    </Card>
  );
}
