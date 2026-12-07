// BuildTab.tsx — 建造页签：算力卫星的质量配比（三个联动滑杆，拖动时实时显示单星发电、散热、芯片与有效功率，卡在哪一项醒目）、
// 年产目标与产线能力、在轨机队合计、地面机房（供电、芯片、排队）、芯片（库存、配额、订单、地面与在轨的份额）、
// 算力三分（现货出租、服务、训练）、集团瓶颈面板（各约束的需求、供给、利用率，从紧到松）。

import { Card } from '../components/Basics';
import { CHIP_INVENTORY_MAX_DAYS } from '../../data/balance';
import {
  previewChipOrder, previewComputeAlloc, previewSatDesign, selectBuildTab, selectFpwSignal, type BuildTabView, type SatDesignView,
} from '../../sim/selectors';
import { SAT_CONSTRAINT_LABELS, UTILIZATION_STUCK } from '../../sim/bottleneck';
import { formatGameDate } from '../../sim/calendar';
import { formatFlops, formatNumber, formatPct, formatPower, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { DraftSlider, Hint, ShareSliders } from './controls';
import { formatDays, formatGrokGap, formatMetric } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { MoonAssemblyCard, OrbitCard, TerafabCard } from './OrbitPanel';
import { SpsCard } from './SpsPanel';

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
        <span class="spec__label">{label}{on && <span class="spec__flag">卡在这里</span>}</span>
        <span class="spec__track" aria-hidden="true"><span class="spec__fill" style={{ width: `${max > 0 ? (w / max) * 100 : 0}%` }} /></span>
        <span class="spec__value num">{formatPower(w)}</span>
      </div>
    );
  };
  return (
    <div class="specs" aria-live="polite">
      {bar('发电', d.powerW, 'power')}
      {bar('散热', d.heatW, 'heat')}
      {bar('芯片', d.chipW, 'chips')}
      <div class="spec spec--total">
        <span class="spec__label">单星有效功率</span>
        <span class="spec__value num">{formatPower(d.effectiveW)}</span>
      </div>
      <p class="fineprint">有效功率 = 三项里最小的那个（卡在{SAT_CONSTRAINT_LABELS[d.binding]}）。整星 {formatMetric(d.massKg, 'kg')}（比功率 {formatNumber(d.specificPowerWPerKg)} W/kg），平台另占一部分质量；芯片能效 {formatFlops(d.flopsPerJ)}/W（按最新季度读数）。</p>
    </div>
  );
}

/** 待发射清单的说法：算力卫星（含计算套件）与 SPS 套件分开写（它们走同一条清单、同一份运力）。 */
function waitingText(v: BuildTabView): string {
  const sats = v.manifestCount - v.manifestSpsCount;
  return v.manifestSpsCount > 0 ? `待发射 ${formatNumber(sats)} 颗算力卫星 + ${formatNumber(v.manifestSpsCount)} 件 SPS 套件` : `待发射 ${formatNumber(sats)} 颗`;
}

function SatelliteCard({ v }: { v: BuildTabView }) {
  const s = gameStore.state;
  if (!s) return null;
  const d = v.design;
  const prodMax = Math.max(Math.ceil(v.lineCapacityPerYear * PROD_SLIDER_HEADROOM / PROD_SLIDER_STEP) * PROD_SLIDER_STEP, v.productionPerYear, PROD_SLIDER_MIN_MAX);
  return (
    <Card title="算力卫星" subtitle="三项质量之和为 100%：多给哪一项，另两项按比例让出。新设计只影响之后造的星。" level={3}>
      <ShareSliders
        label="卫星质量配比"
        min={v.minShare}
        items={[
          { key: 'panel', label: '太阳翼（发电）', value: d.panelShare },
          { key: 'radiator', label: '散热板（散热）', value: d.radiatorShare },
          { key: 'compute', label: '计算载荷（芯片）', value: d.computeShare },
        ]}
        toAction={([p, r, c]) => ({ type: 'setSatelliteDesign', panelShare: p, radiatorShare: r, computeShare: c })}
        preview={([p, r, c]) => <SatSpecRows d={previewSatDesign(s, { panelShare: p, radiatorShare: r, computeShare: c })} />}
      />
      <DraftSlider label="年产目标" value={v.productionPerYear} min={0} max={prodMax} step={PROD_SLIDER_STEP}
        format={(x) => `${formatNumber(x)} 颗/年`}
        toAction={(x) => ({ type: 'setSatelliteProduction', perYear: x })}
        preview={(x) => (
          <p class="fineprint">
            产线能力 {formatNumber(v.lineCapacityPerYear)} 颗/年{x > v.lineCapacityPerYear ? '：超出的部分要等扩产线（公司页签立项「算力卫星产线」）' : ''}。{/* 两句之间不留空格
            */}按当前设计，一年约 {formatPower(Math.min(x, v.lineCapacityPerYear) * d.effectiveW)} 有效功率、要 {formatPower(Math.min(x, v.lineCapacityPerYear) * d.chipW)} 芯片。
          </p>
        )} />
      {v.chips.orbitalStarved && <Hint>在轨的芯片份额是 0：卫星产线领不到芯片，一颗也造不出来。到下面「芯片」里给在轨分一些。</Hint>}
      {v.launchShareZero && v.lineCapacityPerYear > 0 && <Hint>算力卫星的运力份额是 0：造好的星会一直等在地面。到发射页签调运力份额。</Hint>}
      <ValueList label="在轨机队">
        <ValueRow label="在轨卫星" text={`${formatNumber(Math.round(v.fleet.satellites))} 颗`} detail={waitingText(v)} />
        <ValueRow label="在轨有效功率" text={formatPower(v.fleet.effectiveW)} detail={`发电 ${formatPower(v.fleet.powerW)} · 散热 ${formatPower(v.fleet.heatW)} · 芯片 ${formatPower(v.fleet.chipW)}`} />
        <ValueRow label="在轨算力" text={formatFlops(v.fleet.flops)} />
      </ValueList>
    </Card>
  );
}

function GroundCard({ v }: { v: BuildTabView }) {
  const g = v.groundTotals;
  return (
    <Card title="地面机房" subtitle="有效功率 = 供电与芯片里小的那个。并网要排队，接通日期不公开；自建电源受每年的燃气轮机额度限制。" level={3}>
      <ValueList label="地面合计">
        <ValueRow label="地面有效功率" text={formatPower(g.effectiveW)} detail={`供电 ${formatPower(g.powerW)} · 芯片 ${formatPower(g.chipW)} · 机位 ${formatPower(g.capacityW)}`} />
        <ValueRow label="并网排队" text={formatPower(g.queuedW)} tone={g.queuedW > 0 ? 'warn' : 'default'} />
        <ValueRow label="自建电源额度" text={`今年还能接通 ${formatPower(v.selfPowerBudgetW)}`} detail={`年额度 ${formatPower(v.selfPowerCapWPerYear)}/年；等额度的 ${formatPower(g.pendingSelfPowerW)}`} />
      </ValueList>
      <ul class="site-list">
        {v.ground.map((x) => (
          <li class="site">
            <div class="site__head"><span class="site__name">{x.label}</span><span class={`site__status${x.status === 'queued' ? ' is-queued' : ''}`}>{x.status === 'online' ? '在线' : '排队并网'}</span></div>
            <ValueList label={`${x.label} 详情`}>
              <ValueRow label="有效功率" text={formatPower(x.effectiveW)} detail={`机位 ${formatPower(x.capacityW)}`} />
              <ValueRow label="供电" text={formatPower(x.powerW)} detail={`电网 ${formatPower(x.gridW)} · 自建 ${formatPower(x.selfPowerW)}${x.pendingSelfPowerW > 0 ? ` · 等额度 ${formatPower(x.pendingSelfPowerW)}` : ''}`} />
              <ValueRow label="芯片" text={formatPower(x.chipW)} detail={x.chipW < x.capacityW ? '机位没装满' : undefined} />
              {x.queuedGridW > 0 && <ValueRow label="排队中的并网" text={formatPower(x.queuedGridW)} tone="warn" detail="接通日期不公开" />}
            </ValueList>
          </li>
        ))}
      </ul>
      <p class="fineprint">新建机房或自建电源：公司页签立项。</p>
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
    <Card title="芯片" subtitle={`外购单价 ${formatUsd(c.priceUsdPerW)}/W；超出配额最多再拿 ${formatPct(c.overQuotaMaxShare)}，单价 × ${c.overQuotaPremium}。`} level={3}>
      <ValueList label="芯片概况">
        <ValueRow label="库存" text={formatPower(c.inventoryW)} detail={`地面能领 ${formatPower(c.availableW.ground)} · 在轨能领 ${formatPower(c.availableW.orbital)}`} />
        <ValueRow label="外购配额" text={`${formatPower(c.quotaWPerYear)}/年`}
          detail={`最多能买 ${formatPower(c.purchaseCapWPerYear)}/年${c.purchasePaused ? ' · 库存满，外购暂停' : ''}`} />
        <ValueRow label="Terafab 自产"
          text={!c.terafabBuilt ? '未建成' : `${formatPower(c.terafabRunWPerYear)}/年`}
          detail={c.terafabBuilt && c.terafabRunWPerYear < c.terafabOutputWPerYear
            ? `按需减产：库存已够 ${CHIP_INVENTORY_MAX_DAYS} 天的到货量，只补领走的部分（产能 ${formatPower(c.terafabOutputWPerYear)}/年）` : undefined}
          tone={!c.terafabBuilt ? 'muted' : c.terafabRunWPerYear < c.terafabOutputWPerYear ? 'default' : 'good'} />
        <ValueRow label="能效" text={`${formatFlops(c.flopsPerJ)}/W`}
          detail={fpw
            ? `按最新季度读数${fpw.latestDateText ? `（${fpw.latestDateText}）` : '（还没有读数，用起点值）'}：每季度跳一次，不逐日变化；下次约 ${fpw.nextDateText}`
            : '随世界的芯片进步提高'} />
      </ValueList>
      <DraftSlider label="外购年订单" value={c.orderWPerYear} min={0} max={orderMax} step={CHIP_ORDER_STEP_W}
        format={(w) => `${formatPower(w)}/年`}
        toAction={(w) => order(w, c.split.orbital)}
        preview={(w) => {
          const pv = previewChipOrder(s, w);
          return <p class="fineprint">能到 {formatPower(pv.deliverableWPerYear)}/年{pv.overQuotaWPerYear > 0 ? `（其中 ${formatPower(pv.overQuotaWPerYear)} 超配额加价）` : ''}，每年约 {formatUsd(pv.costPerYear)}，走「芯片」投资线；库存满了先停外购，Terafab 按需减产。</p>;
        }} />
      <DraftSlider label="新芯片的份额：在轨" value={c.split.orbital} min={0} max={1} step={0.05}
        format={(x) => `在轨 ${formatPct(x)} · 地面 ${formatPct(1 - x)}`}
        toAction={(x) => order(c.orderWPerYear, Math.round(x * 100) / 100)}
        hint="改份额时，原来给两头预留的库存会变成公共库存。份额为 0 的一方领不到公共库存。" />
      {c.orbitalStarved && <Hint>在轨份额是 0，而卫星产线已经能造星：产线拿不到芯片。</Hint>}
    </Card>
  );
}

function ComputeCard({ v }: { v: BuildTabView }) {
  const s = gameStore.state;
  if (!s) return null;
  const m = v.compute;
  return (
    <Card title="算力三分" subtitle="合同租约之外的算力分给现货出租（换钱）、Grok 服务（换钱，受模型落后程度影响价格）、训练（追前沿）。" level={3}>
      <ValueList label="算力概况">
        <ValueRow label="总有效功率" text={formatPower(m.totalW)} detail={`合同租约占 ${formatPower(m.leasedW)}，可分配 ${formatPower(m.freeW)}`} />
        <ValueRow label="合同租金" text={`${formatUsd(m.leasePerYear)}/年`} detail={m.leases.map((l) => `${l.tenant} ${formatPower(l.powerW)} 到 ${formatGameDate(l.endDay)}`).join('；') || '没有合同租约'} tone={m.leaseShortfall ? 'bad' : 'default'} />
        <ValueRow label="Grok 对前沿" text={formatGrokGap(m.grokGapOOM, null)} detail={`训练算力 ${formatFlops(m.trainFlops)}`} />
      </ValueList>
      {m.leaseShortfall && <Hint>算力掉到合同功率以下，合同租约正在少交付。</Hint>}
      {m.sellableW !== null && (
        <ValueList label="回传带宽">
          <ValueRow label="已卖在轨算力" text={formatFlops(m.soldFlops)} detail={`回传带宽最多让卖 ${formatFlops(m.sellableFlops)}；可卖功率合计 ${formatPower(m.sellableW)}`} tone={m.backhaulLimited ? 'warn' : 'default'} />
        </ValueList>
      )}
      {m.backhaulLimited && <Hint>回传带宽封顶了：租约、现货、服务里超出的部分被砍掉转去训练（先砍服务、再砍现货、最后砍租约）。训练不占回传。</Hint>}
      <ShareSliders
        label="非合同算力的去处"
        items={[
          { key: 'lease', label: '现货出租', value: m.alloc.lease },
          { key: 'serve', label: 'Grok 服务', value: m.alloc.serve },
          { key: 'train', label: '训练', value: m.alloc.train },
        ]}
        toAction={([lease, serve, train]) => ({ type: 'setComputeAllocation', lease, serve, train })}
        preview={([lease, serve, train]) => {
          const pv = previewComputeAlloc(s, { lease, serve, train });
          return (
            <>
            {pv.backhaulLimited && <Hint>按这个分法，回传带宽封顶会砍掉 {formatPower(pv.backhaulCutW)}，转去训练。</Hint>}
            <ValueList label="分配预览">
              <ValueRow label="现货出租" text={formatPower(pv.spotW)} detail={`约 ${formatUsd(pv.spotRevenuePerYear)}/年；现货价 ${formatUsd(m.spotUsdPerWYear)}/W/年，市场最多吃下 ${formatPower(m.spotCapW)}${pv.spotOverflowW > 0 ? `，多出的 ${formatPower(pv.spotOverflowW)} 回流给服务与训练` : ''}`} />
              <ValueRow label="Grok 服务" text={formatPower(pv.serveW)} detail={`粗估 ${formatUsd(pv.serveRevenuePerYear)}/年（市场上限 ${formatUsd(m.serveMarketCapPerYear)}/年）`} />
              <ValueRow label="训练" text={formatPower(pv.trainW)} detail="训练算力不涨，Grok 会越落越远" />
            </ValueList>
            </>
          );
        }}
      />
      <p class="fineprint">收入数是按现在的价格粗估，公开估计。</p>
    </Card>
  );
}

function BottleneckCard({ v }: { v: BuildTabView }) {
  const g = v.bottleneck.group;
  return (
    <Card title="集团瓶颈" subtitle="利用率 = 需求 / 供给；从紧到松排列。最紧且利用率很高的那一环正在卡住扩张。" level={3}>
      {g.waiting && (
        <p class="fineprint">{g.waiting.stalled ? (g.isBinding ? '另外，阶段门槛的进展停了：' : '现在没有哪种资源在卡，但阶段门槛的进展停了：') : '现在没有哪种资源在卡；阶段门槛在等：'}{g.waiting.label}{g.waiting.daysLeft !== null ? `（按公开信息粗估还要约 ${formatDays(g.waiting.daysLeft)}）` : ''}。{g.waiting.advice ?? ''}</p>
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
                <span class="bn__label">{r.label}{on && <span class="spec__flag">正在卡</span>}</span>
                <span class="bn__util num">{idle ? '—' : u >= UTILIZATION_STUCK ? '卡死' : formatPct(u)}</span>
              </div>
              <span class="spec__track" aria-hidden="true"><span class="spec__fill" style={{ width: `${Math.min(1, u) * 100}%` }} /></span>
              <span class="bn__detail">{idle ? '这一环还没接入，暂时不会卡' : `需求 ${formatMetric(r.demand, r.unit)} · 供给 ${formatMetric(r.supply, r.unit)}`}</span>
            </li>
          );
        })}
      </ul>
      <p class="fineprint">卫星层面：{v.bottleneck.satellite.scope === 'fleet' ? '在轨机队' : '当前设计'}卡在{v.bottleneck.satellite.label}。</p>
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
