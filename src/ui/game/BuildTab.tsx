// BuildTab.tsx — 建造页签：算力卫星的质量配比（三个联动滑杆，拖动时实时显示单星发电、散热、芯片与有效功率，卡在哪一项醒目）、
// 年产目标与产线能力、在轨机队合计、地面机房（供电、芯片、排队）、芯片（库存、配额、订单、地面与在轨的份额）、
// 算力三分（现货出租、服务、训练）、集团瓶颈面板（各约束的需求、供给、利用率，从紧到松）。

import { Card } from '../components/Basics';
import { CHIP_INVENTORY_MAX_DAYS } from '../../data/balance';
import { selectBuildTab, selectFpwSignal, type BuildTabView, type SatDesignView } from '../../sim/selectors';
import { SAT_CONSTRAINT_LABELS, UTILIZATION_STUCK } from '../../sim/bottleneck';
import { formatFlops, formatNumber, formatPct, formatPower, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { DraftSlider, Hint, ShareSliders } from './controls';
import { formatDays, formatGrokGap, formatMetric } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { MoonAssemblyCard, OrbitCard, TerafabCard } from './OrbitPanel';
import { SpsCard } from './SpsPanel';
import { t as tr } from '../i18n/lang';
import { formatGameDate, tx } from '../i18n/simText';
import { previewChipOrder, previewComputeAlloc, previewSatDesign } from './previews';

/** 年产滑杆：产线能力的这么多倍为上限（可以先定高于现有产线的目标），至少到这么多颗，步长。 */
const PROD_SLIDER_HEADROOM = 1.5;
const PROD_SLIDER_MIN_MAX = 400;
const PROD_SLIDER_STEP = 10;
/** 芯片订单滑杆的步长，W/年（10 MW）。 */
const CHIP_ORDER_STEP_W = 1e7;

function SatSpecRows({ d }: { d: SatDesignView }) {
  const bar = (label: string, w: number, key: SatDesignView['binding']) => {
    const max = Math.max(d.powerW, d.heatW, d.chipW);
    const on = d.binding === key;
    return (
      <div class={`spec${on ? ' is-binding' : ''}`}>
        <span class="spec__label">{label}{on && <span class="spec__flag">{tr('卡在这里', 'Limiting factor')}</span>}</span>
        <span class="spec__track" aria-hidden="true"><span class="spec__fill" style={{ width: `${max > 0 ? (w / max) * 100 : 0}%` }} /></span>
        <span class="spec__value num">{formatPower(w)}</span>
      </div>
    );
  };
  return (
    <div class="specs" aria-live="polite">
      {bar(tr('发电', 'Power generation'), d.powerW, 'power')}
      {bar(tr('散热', 'Heat rejection'), d.heatW, 'heat')}
      {bar(tr('芯片', 'Chips'), d.chipW, 'chips')}
      <div class="spec spec--total">
        <span class="spec__label">{tr('单星有效功率', 'Effective power per satellite')}</span>
        <span class="spec__value num">{formatPower(d.effectiveW)}</span>
      </div>
      <p class="fineprint">{tr(<>有效功率 = 三项里最小的那个（卡在{tx(SAT_CONSTRAINT_LABELS[d.binding])}）。整星 {formatMetric(d.massKg, 'kg')}（比功率 {formatNumber(d.specificPowerWPerKg)} W/kg），平台另占一部分质量；芯片能效 {formatFlops(d.flopsPerJ)}/W（按最新季度读数）。</>, <>Effective power is the smallest of the three (now limited by {tx(SAT_CONSTRAINT_LABELS[d.binding])}). Whole satellite {formatMetric(d.massKg, 'kg')} (specific power {formatNumber(d.specificPowerWPerKg)} W/kg); the bus takes part of the mass. Chip efficiency {formatFlops(d.flopsPerJ)}/W (latest quarterly reading).</>)}</p>
    </div>
  );
}

/** 待发射清单的说法：算力卫星（含计算套件）与 SPS 套件分开写（它们走同一条清单、同一份运力）。 */
function waitingText(v: BuildTabView): string {
  const sats = v.manifestCount - v.manifestSpsCount;
  return v.manifestSpsCount > 0 ? tr(`待发射 ${formatNumber(sats)} 颗算力卫星 + ${formatNumber(v.manifestSpsCount)} 件 SPS 套件`, `Awaiting launch: ${formatNumber(sats)} compute satellites + ${formatNumber(v.manifestSpsCount)} SPS kits`) : tr(`待发射 ${formatNumber(sats)} 颗`, `Awaiting launch: ${formatNumber(sats)}`);
}

function SatelliteCard({ v }: { v: BuildTabView }) {
  const s = gameStore.state;
  if (!s) return null;
  const d = v.design;
  const prodMax = Math.max(Math.ceil(v.lineCapacityPerYear * PROD_SLIDER_HEADROOM / PROD_SLIDER_STEP) * PROD_SLIDER_STEP, v.productionPerYear, PROD_SLIDER_MIN_MAX);
  return (
    <Card title={tr('算力卫星', 'Compute satellites')} subtitle={tr('三项质量之和为 100%：多给哪一项，另两项按比例让出。新设计只影响之后造的星。', 'The three mass shares add up to 100%: giving one more takes from the other two in proportion. A new design only affects satellites built from now on.')} level={3}>
      <ShareSliders
        label={tr('卫星质量配比', 'Satellite mass split')}
        min={v.minShare}
        items={[
          { key: 'panel', label: tr('太阳翼（发电）', 'Solar wings (power)'), value: d.panelShare },
          { key: 'radiator', label: tr('散热板（散热）', 'Radiators (heat)'), value: d.radiatorShare },
          { key: 'compute', label: tr('计算载荷（芯片）', 'Compute payload (chips)'), value: d.computeShare },
        ]}
        toAction={([p, r, c]) => ({ type: 'setSatelliteDesign', panelShare: p, radiatorShare: r, computeShare: c })}
        preview={([p, r, c]) => <SatSpecRows d={previewSatDesign(s, { panelShare: p, radiatorShare: r, computeShare: c })} />}
      />
      <DraftSlider label={tr('年产目标', 'Annual build target')} value={v.productionPerYear} min={0} max={prodMax} step={PROD_SLIDER_STEP}
        format={(x) => tr(`${formatNumber(x)} 颗/年`, `${formatNumber(x)} per year`)}
        toAction={(x) => ({ type: 'setSatelliteProduction', perYear: x })}
        preview={(x) => (
          <p class="fineprint">{tr(<>产线能力 {formatNumber(v.lineCapacityPerYear)} 颗/年{x > v.lineCapacityPerYear ? tr('：超出的部分要等扩产线（公司页签立项「算力卫星产线」）', ': anything above it waits for more line capacity (start “Compute satellite line” in the Company tab)') : ''}。</>, <>Line capacity {formatNumber(v.lineCapacityPerYear)} per year{x > v.lineCapacityPerYear ? tr('：超出的部分要等扩产线（公司页签立项「算力卫星产线」）', ': anything above it waits for more line capacity (start “Compute satellite line” in the Company tab)') : ''}.</>)}{/* 两句之间不留空格
            */}{tr(<>按当前设计，一年约 {formatPower(Math.min(x, v.lineCapacityPerYear) * d.effectiveW)} 有效功率、要 {formatPower(Math.min(x, v.lineCapacityPerYear) * d.chipW)} 芯片。</>, <> With the current design that is about {formatPower(Math.min(x, v.lineCapacityPerYear) * d.effectiveW)} of effective power a year and needs {formatPower(Math.min(x, v.lineCapacityPerYear) * d.chipW)} of chips.</>)}</p>
        )} />
      {v.chips.orbitalStarved && <Hint>{tr('在轨的芯片份额是 0：卫星产线领不到芯片，一颗也造不出来。到下面「芯片」里给在轨分一些。', 'Orbit gets 0% of the chips, so the satellite line receives none and cannot build anything. Give orbit a share under “Chips” below.')}</Hint>}
      {v.launchShareZero && v.lineCapacityPerYear > 0 && <Hint>{tr('算力卫星的运力份额是 0：造好的星会一直等在地面。到发射页签调运力份额。', 'Compute satellites get 0% of the launch capacity: finished satellites will wait on the ground. Change the launch shares in the Launch tab.')}</Hint>}
      <ValueList label={tr('在轨机队', 'Fleet in orbit')}>
        <ValueRow label={tr('在轨卫星', 'Satellites in orbit')} text={tr(`${formatNumber(Math.round(v.fleet.satellites))} 颗`, `${formatNumber(Math.round(v.fleet.satellites))}`)} detail={waitingText(v)} />
        <ValueRow label={tr('在轨有效功率', 'Effective power in orbit')} text={formatPower(v.fleet.effectiveW)} detail={tr(`发电 ${formatPower(v.fleet.powerW)} · 散热 ${formatPower(v.fleet.heatW)} · 芯片 ${formatPower(v.fleet.chipW)}`, `Power ${formatPower(v.fleet.powerW)} · heat ${formatPower(v.fleet.heatW)} · chips ${formatPower(v.fleet.chipW)}`)} />
        <ValueRow label={tr('在轨算力', 'Compute in orbit')} text={formatFlops(v.fleet.flops)} />
      </ValueList>
    </Card>
  );
}

function GroundCard({ v }: { v: BuildTabView }) {
  const g = v.groundTotals;
  return (
    <Card title={tr('地面机房', 'Ground data centers')} subtitle={tr('有效功率 = 供电与芯片里小的那个。并网要排队，接通日期不公开；自建电源受每年的燃气轮机额度限制。', 'Effective power is the smaller of power supply and chips. Grid connection means queueing, and the date is not public; self-built power is capped by the yearly gas-turbine allowance.')} level={3}>
      <ValueList label={tr('地面合计', 'Ground total')}>
        <ValueRow label={tr('地面有效功率', 'Effective power on the ground')} text={formatPower(g.effectiveW)} detail={tr(`供电 ${formatPower(g.powerW)} · 芯片 ${formatPower(g.chipW)} · 机位 ${formatPower(g.capacityW)}`, `Supply ${formatPower(g.powerW)} · chips ${formatPower(g.chipW)} · hall capacity ${formatPower(g.capacityW)}`)} />
        <ValueRow label={tr('并网排队', 'Queued for the grid')} text={formatPower(g.queuedW)} tone={g.queuedW > 0 ? 'warn' : 'default'} />
        <ValueRow label={tr('自建电源额度', 'Self-built power allowance')} text={tr(`今年还能接通 ${formatPower(v.selfPowerBudgetW)}`, `${formatPower(v.selfPowerBudgetW)} more can be connected this year`)} detail={tr(`年额度 ${formatPower(v.selfPowerCapWPerYear)}/年；等额度的 ${formatPower(g.pendingSelfPowerW)}`, `Allowance ${formatPower(v.selfPowerCapWPerYear)}/yr; ${formatPower(g.pendingSelfPowerW)} waiting for it`)} />
      </ValueList>
      <ul class="site-list">
        {v.ground.map((x) => (
          <li class="site">
            <div class="site__head"><span class="site__name">{x.label}</span><span class={`site__status${x.status === 'queued' ? ' is-queued' : ''}`}>{x.status === 'online' ? tr('在线', 'Online') : tr('排队并网', 'Queued for the grid')}</span></div>
            <ValueList label={tr(`${x.label} 详情`, `${x.label} details`)}>
              <ValueRow label={tr('有效功率', 'Effective power')} text={formatPower(x.effectiveW)} detail={tr(`机位 ${formatPower(x.capacityW)}`, `Hall capacity ${formatPower(x.capacityW)}`)} />
              <ValueRow label={tr('供电', 'Power supply')} text={formatPower(x.powerW)} detail={tr(`电网 ${formatPower(x.gridW)} · 自建 ${formatPower(x.selfPowerW)}${x.pendingSelfPowerW > 0 ? tr(` · 等额度 ${formatPower(x.pendingSelfPowerW)}`, ` · waiting for allowance ${formatPower(x.pendingSelfPowerW)}`) : ''}`, `Grid ${formatPower(x.gridW)} · self-built ${formatPower(x.selfPowerW)}${x.pendingSelfPowerW > 0 ? tr(` · 等额度 ${formatPower(x.pendingSelfPowerW)}`, ` · waiting for allowance ${formatPower(x.pendingSelfPowerW)}`) : ''}`)} />
              <ValueRow label={tr('芯片', 'Chips')} text={formatPower(x.chipW)} detail={x.chipW < x.capacityW ? tr('机位没装满', 'Halls are not full') : undefined} />
              {x.queuedGridW > 0 && <ValueRow label={tr('排队中的并网', 'Grid connections in the queue')} text={formatPower(x.queuedGridW)} tone="warn" detail={tr('接通日期不公开', 'Connection date not public')} />}
            </ValueList>
          </li>
        ))}
      </ul>
      <p class="fineprint">{tr('新建机房或自建电源：公司页签立项。', 'New data centers and self-built power: start them in the Company tab.')}</p>
    </Card>
  );
}

function ChipsCard({ v }: { v: BuildTabView }) {
  const fpw = useGame(selectFpwSignal);
  const s = gameStore.state;
  if (!s) return null;
  const c = v.chips;
  const orderMax = Math.max(Math.ceil(c.purchaseCapWPerYear / CHIP_ORDER_STEP_W) * CHIP_ORDER_STEP_W, c.orderWPerYear);
  const order = (w: number, orbital: number) => ({ type: 'setChipOrders' as const, wattsPerYear: w, split: { ground: 1 - orbital, orbital } });
  return (
    <Card title={tr('芯片', 'Chips')} subtitle={tr(`外购单价 ${formatUsd(c.priceUsdPerW)}/W；超出配额最多再拿 ${formatPct(c.overQuotaMaxShare)}，单价 × ${c.overQuotaPremium}。`, `Purchase price ${formatUsd(c.priceUsdPerW)}/W; at most ${formatPct(c.overQuotaMaxShare)} more beyond the quota, at ${c.overQuotaPremium}× the price.`)} level={3}>
      <ValueList label={tr('芯片概况', 'Chip overview')}>
        <ValueRow label={tr('库存', 'Stock')} text={formatPower(c.inventoryW)} detail={tr(`地面能领 ${formatPower(c.availableW.ground)} · 在轨能领 ${formatPower(c.availableW.orbital)}`, `Available to ground ${formatPower(c.availableW.ground)} · to orbit ${formatPower(c.availableW.orbital)}`)} />
        <ValueRow label={tr('外购配额', 'Purchase quota')} text={tr(`${formatPower(c.quotaWPerYear)}/年`, `${formatPower(c.quotaWPerYear)}/yr`)}
          detail={tr(`最多能买 ${formatPower(c.purchaseCapWPerYear)}/年${c.purchasePaused ? tr(' · 库存满，外购暂停', ' · stock full, purchases paused') : ''}`, `Can buy at most ${formatPower(c.purchaseCapWPerYear)}/yr${c.purchasePaused ? tr(' · 库存满，外购暂停', ' · stock full, purchases paused') : ''}`)} />
        <ValueRow label={tr('Terafab 自产', 'Terafab output')}
          text={!c.terafabBuilt ? tr('未建成', 'Not built') : tr(`${formatPower(c.terafabRunWPerYear)}/年`, `${formatPower(c.terafabRunWPerYear)}/yr`)}
          detail={c.terafabBuilt && c.terafabRunWPerYear < c.terafabOutputWPerYear
            ? tr(`按需减产：库存已够 ${CHIP_INVENTORY_MAX_DAYS} 天的到货量，只补领走的部分（产能 ${formatPower(c.terafabOutputWPerYear)}/年）`, `Throttled to demand: stock already covers ${CHIP_INVENTORY_MAX_DAYS} days of deliveries, so only what is drawn gets replaced (capacity ${formatPower(c.terafabOutputWPerYear)}/yr)`) : undefined}
          tone={!c.terafabBuilt ? 'muted' : c.terafabRunWPerYear < c.terafabOutputWPerYear ? 'default' : 'good'} />
        <ValueRow label={tr('能效', 'Efficiency')} text={`${formatFlops(c.flopsPerJ)}/W`}
          detail={fpw
            ? tr(`按最新季度读数${fpw.latestDateText ? tr(`（${fpw.latestDateText}）`, ` (${fpw.latestDateText})`) : tr('（还没有读数，用起点值）', ' (no reading yet, using the starting value)')}：每季度跳一次，不逐日变化；下次约 ${fpw.nextDateText}`, `Latest quarterly reading${fpw.latestDateText ? tr(`（${fpw.latestDateText}）`, ` (${fpw.latestDateText})`) : tr('（还没有读数，用起点值）', ' (no reading yet, using the starting value)')}: it steps once a quarter, not daily; next around ${fpw.nextDateText}`)
            : tr('随世界的芯片进步提高', 'Rises with the world’s chip progress')} />
      </ValueList>
      <DraftSlider label={tr('外购年订单', 'Annual chip orders')} value={c.orderWPerYear} min={0} max={orderMax} step={CHIP_ORDER_STEP_W}
        format={(w) => tr(`${formatPower(w)}/年`, `${formatPower(w)}/yr`)}
        toAction={(w) => order(w, c.split.orbital)}
        preview={(w) => {
          const pv = previewChipOrder(s, w);
          return <p class="fineprint">{tr(<>能到 {formatPower(pv.deliverableWPerYear)}/年{pv.overQuotaWPerYear > 0 ? tr(`（其中 ${formatPower(pv.overQuotaWPerYear)} 超配额加价）`, ` (of which ${formatPower(pv.overQuotaWPerYear)} is over quota at a premium)`) : ''}，每年约 {formatUsd(pv.costPerYear)}，走「芯片」投资线；库存满了先停外购，Terafab 按需减产。</>, <>{formatPower(pv.deliverableWPerYear)}/yr can be delivered{pv.overQuotaWPerYear > 0 ? tr(`（其中 ${formatPower(pv.overQuotaWPerYear)} 超配额加价）`, ` (of which ${formatPower(pv.overQuotaWPerYear)} is over quota at a premium)`) : ''}, about {formatUsd(pv.costPerYear)} a year from the “Chips” budget line. When stock is full, purchases stop first and Terafab slows to demand.</>)}</p>;
        }} />
      <DraftSlider label={tr('新芯片的份额：在轨', 'Share of new chips going to orbit')} value={c.split.orbital} min={0} max={1} step={0.05}
        format={(x) => tr(`在轨 ${formatPct(x)} · 地面 ${formatPct(1 - x)}`, `Orbit ${formatPct(x)} · ground ${formatPct(1 - x)}`)}
        toAction={(x) => order(c.orderWPerYear, Math.round(x * 100) / 100)}
        hint={tr('改份额时，原来给两头预留的库存会变成公共库存。份额为 0 的一方领不到公共库存。', 'Changing the split returns stock reserved for either side to the common pool. A side with a 0% share cannot draw from the pool.')} />
      {c.orbitalStarved && <Hint>{tr('在轨份额是 0，而卫星产线已经能造星：产线拿不到芯片。', 'Orbit’s share is 0% although the satellite line can already build: the line gets no chips.')}</Hint>}
    </Card>
  );
}

function ComputeCard({ v }: { v: BuildTabView }) {
  const s = gameStore.state;
  if (!s) return null;
  const m = v.compute;
  return (
    <Card title={tr('算力三分', 'Splitting the compute')} subtitle={tr('合同租约之外的算力分给现货出租（换钱）、Grok 服务（换钱，受模型落后程度影响价格）、训练（追前沿）。', 'Compute outside contract leases is split between spot rental (earns cash), Grok services (earns cash; the price depends on how far the model trails) and training (chasing the frontier).')} level={3}>
      <ValueList label={tr('算力概况', 'Compute overview')}>
        <ValueRow label={tr('总有效功率', 'Total effective power')} text={formatPower(m.totalW)} detail={tr(`合同租约占 ${formatPower(m.leasedW)}，可分配 ${formatPower(m.freeW)}`, `Contract leases take ${formatPower(m.leasedW)}; ${formatPower(m.freeW)} can be allocated`)} />
        <ValueRow label={tr('合同租金', 'Contract rent')} text={tr(`${formatUsd(m.leasePerYear)}/年`, `${formatUsd(m.leasePerYear)}/yr`)} detail={m.leases.map((l) => tr(`${l.tenant} ${formatPower(l.powerW)} 到 ${formatGameDate(l.endDay)}`, `${l.tenant} ${formatPower(l.powerW)} until ${formatGameDate(l.endDay)}`)).join(tr('；', '; ')) || tr('没有合同租约', 'No contract leases')} tone={m.leaseShortfall ? 'bad' : 'default'} />
        <ValueRow label={tr('Grok 对前沿', 'Grok vs the frontier')} text={formatGrokGap(m.grokGapOOM, null)} detail={tr(`训练算力 ${formatFlops(m.trainFlops)}`, `Training compute ${formatFlops(m.trainFlops)}`)} />
      </ValueList>
      {m.leaseShortfall && <Hint>{tr('算力掉到合同功率以下，合同租约正在少交付。', 'Compute has fallen below the contracted power: leases are being under-delivered.')}</Hint>}
      {m.sellableW !== null && (
        <ValueList label={tr('回传带宽', 'Downlink bandwidth')}>
          <ValueRow label={tr('已卖在轨算力', 'Orbital compute sold')} text={formatFlops(m.soldFlops)} detail={tr(`回传带宽最多让卖 ${formatFlops(m.sellableFlops)}；可卖功率合计 ${formatPower(m.sellableW)}`, `Downlink allows at most ${formatFlops(m.sellableFlops)} to be sold; total sellable power ${formatPower(m.sellableW)}`)} tone={m.backhaulLimited ? 'warn' : 'default'} />
        </ValueList>
      )}
      {m.backhaulLimited && <Hint>{tr('回传带宽封顶了：租约、现货、服务里超出的部分被砍掉转去训练（先砍服务、再砍现货、最后砍租约）。训练不占回传。', 'Downlink is the cap: leases, spot and services above it are cut and moved to training (services first, then spot, then leases). Training needs no downlink.')}</Hint>}
      <ShareSliders
        label={tr('非合同算力的去处', 'Where non-contract compute goes')}
        items={[
          { key: 'lease', label: tr('现货出租', 'Spot rental'), value: m.alloc.lease },
          { key: 'serve', label: tr('Grok 服务', 'Grok services'), value: m.alloc.serve },
          { key: 'train', label: tr('训练', 'Training'), value: m.alloc.train },
        ]}
        toAction={([lease, serve, train]) => ({ type: 'setComputeAllocation', lease, serve, train })}
        preview={([lease, serve, train]) => {
          const pv = previewComputeAlloc(s, { lease, serve, train });
          return (
            <>
            {pv.backhaulLimited && <Hint>{tr(<>按这个分法，回传带宽封顶会砍掉 {formatPower(pv.backhaulCutW)}，转去训练。</>, <>With this split, the downlink cap would cut {formatPower(pv.backhaulCutW)} and move it to training.</>)}</Hint>}
            <ValueList label={tr('分配预览', 'Allocation preview')}>
              <ValueRow label={tr('现货出租', 'Spot rental')} text={formatPower(pv.spotW)} detail={tr(`约 ${formatUsd(pv.spotRevenuePerYear)}/年；现货价 ${formatUsd(m.spotUsdPerWYear)}/W/年，市场最多吃下 ${formatPower(m.spotCapW)}${pv.spotOverflowW > 0 ? tr(`，多出的 ${formatPower(pv.spotOverflowW)} 回流给服务与训练`, `; the extra ${formatPower(pv.spotOverflowW)} flows back to services and training`) : ''}`, `About ${formatUsd(pv.spotRevenuePerYear)}/yr; spot price ${formatUsd(m.spotUsdPerWYear)}/W/yr, the market absorbs at most ${formatPower(m.spotCapW)}${pv.spotOverflowW > 0 ? tr(`，多出的 ${formatPower(pv.spotOverflowW)} 回流给服务与训练`, `; the extra ${formatPower(pv.spotOverflowW)} flows back to services and training`) : ''}`)} />
              <ValueRow label={tr('Grok 服务', 'Grok services')} text={formatPower(pv.serveW)} detail={tr(`粗估 ${formatUsd(pv.serveRevenuePerYear)}/年（市场上限 ${formatUsd(m.serveMarketCapPerYear)}/年）`, `Rough estimate ${formatUsd(pv.serveRevenuePerYear)}/yr (market cap ${formatUsd(m.serveMarketCapPerYear)}/yr)`)} />
              <ValueRow label={tr('训练', 'Training')} text={formatPower(pv.trainW)} detail={tr('训练算力不涨，Grok 会越落越远', 'If training compute does not grow, Grok falls further and further behind')} />
            </ValueList>
            </>
          );
        }}
      />
      <p class="fineprint">{tr('收入数是按现在的价格粗估，公开估计。', 'Revenue figures are rough estimates at today’s prices, from public estimates.')}</p>
    </Card>
  );
}

function BottleneckCard({ v }: { v: BuildTabView }) {
  const g = v.bottleneck.group;
  return (
    <Card title={tr('集团瓶颈', 'Group bottleneck')} subtitle={tr('利用率 = 需求 / 供给；从紧到松排列。最紧且利用率很高的那一环正在卡住扩张。', 'Utilization = demand / supply, sorted from tight to loose. The tightest link with very high utilization is what is holding back expansion.')} level={3}>
      {g.waiting && (
        <p class="fineprint">{g.waiting.stalled ? (g.isBinding ? tr('另外，阶段门槛的进展停了：', 'Also, progress toward the phase threshold has stalled: ') : tr('现在没有哪种资源在卡，但阶段门槛的进展停了：', 'No resource is limiting right now, but progress toward the phase threshold has stalled: ')) : tr('现在没有哪种资源在卡；阶段门槛在等：', 'No resource is limiting right now; the phase threshold is waiting for: ')}{g.waiting.label}{g.waiting.daysLeft !== null ? tr(`（按公开信息粗估还要约 ${formatDays(g.waiting.daysLeft)}）`, ` (roughly ${formatDays(g.waiting.daysLeft)} more, from public information)`) : ''}{tr('。', '. ')}{g.waiting.advice ?? ''}</p>
      )}
      <ul class="bn-list">
        {g.readings.map((r) => {
          const on = r.key === g.binding && g.isBinding;
          const u = Math.max(0, r.utilization);
          // 还没接入模拟的一环（现在是人手）读数恒为 0，不显示成“0%，很松”
          const idle = !r.modeled;
          return (
            <li class={`bn${on ? ' is-binding' : ''}`}>
              <div class="bn__head">
                <span class="bn__label">{r.label}{on && <span class="spec__flag">{tr('正在卡', 'Limiting')}</span>}</span>
                <span class="bn__util num">{idle ? '—' : u >= UTILIZATION_STUCK ? tr('卡死', 'Blocked') : formatPct(u)}</span>
              </div>
              <span class="spec__track" aria-hidden="true"><span class="spec__fill" style={{ width: `${Math.min(1, u) * 100}%` }} /></span>
              <span class="bn__detail">{idle ? tr('这一环还没接入，暂时不会卡', 'This link is not in play yet and cannot limit you for now') : tr(`需求 ${formatMetric(r.demand, r.unit)} · 供给 ${formatMetric(r.supply, r.unit)}`, `Demand ${formatMetric(r.demand, r.unit)} · supply ${formatMetric(r.supply, r.unit)}`)}</span>
            </li>
          );
        })}
      </ul>
      <p class="fineprint">{tr(<>卫星层面：{v.bottleneck.satellite.scope === 'fleet' ? tr('在轨机队', 'Fleet in orbit') : tr('当前设计', 'current design')}卡在{v.bottleneck.satellite.label}。</>, <>Satellites ({v.bottleneck.satellite.scope === 'fleet' ? tr('在轨机队', 'fleet in orbit') : tr('当前设计', 'current design')}): limited by {v.bottleneck.satellite.label}.</>)}</p>
    </Card>
  );
}

export function BuildTab() {
  const v = useGame(selectBuildTab);
  if (!v) return null;
  return (
    <div class="tab-body">
      <SatelliteCard v={v} />
      <OrbitCard o={v.orbit} />
      <MoonAssemblyCard m={v.orbit.moonAssembly} phase={v.phase} />
      <SpsCard v={v.sps} />
      <ChipsCard v={v} />
      <TerafabCard v={v} />
      <ComputeCard v={v} />
      <GroundCard v={v} />
      <BottleneckCard v={v} />
    </div>
  );
}
