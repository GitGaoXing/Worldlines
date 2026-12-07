// LaunchTab.tsx — 发射页签：Starship 状态（停飞、失败概率、复飞与加注）、发射计划（年飞行次数、算力卫星与 Starlink 的
// 运力份额，拖动时预览、松手生效）、入轨成本及其走势、机队（每艘船、每枚助推器）、发射台、待发射质量、阶段一门槛。

import { Card, ProgressBar } from '../components/Basics';
import { previewLaunchPlan, selectLaunchCostHistory, selectLaunchTab, type LaunchTabView } from '../../sim/selectors';
import { formatGameDate } from '../../sim/calendar';
import { formatNumber, formatPct, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { DraftSlider, Hint, ShareSliders } from './controls';
import { Sparkline } from './Sparkline';
import { formatMetric, formatProgressPair, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';

/** 年飞行滑杆的范围：发射台能力的这么多倍（可以先把计划定得比现在的能力高），且至少到这么多次。 */
const FLIGHT_SLIDER_HEADROOM = 1.5;
const FLIGHT_SLIDER_MIN_MAX = 12;

/** 待发射清单的说法：算力卫星（含计算套件）与 SPS 套件分开写。 */
export function waitingText(v: LaunchTabView): string {
  const w = v.waiting;
  return w.spsCount > 0 ? `${formatNumber(w.satCount)} 颗算力卫星 + ${formatNumber(w.spsCount)} 件 SPS 套件` : `${formatNumber(w.satCount)} 颗算力卫星`;
}

function StatusCard({ v }: { v: LaunchTabView }) {
  return (
    <Card title="Starship" level={3}>
      {v.standDownUntil !== null && <Hint>停飞调查中，{formatGameDate(v.standDownUntil)} 起才能再飞。</Hint>}
      <ValueList label="Starship 状态">
        <ValueRow label="本局飞行 / 失败" text={`${v.flightsGame} / ${v.failures} 次`} detail={`累计 ${v.flightsTotal} 次（含 2027 年以前）`} />
        <ValueRow label="下一次飞行的失败概率" text={formatPct(v.failureP, { decimals: 1 })} detail="随累计飞行下降" />
        <ValueRow label="飞船复飞" text={v.reflightUnlocked ? '已解锁' : '未解锁'} tone={v.reflightUnlocked ? 'good' : 'muted'}
          detail={v.reflightUnlocked ? `单船最多复飞 ${v.maxShipReflights} 次` : '解锁前每次飞行消耗一艘飞船（立项「飞船复飞」）'} />
        <ValueRow label="在轨加注" text={v.refuelUnlocked ? `已完成 ${v.refuelsDone} 次` : '未解锁'} tone={v.refuelsDone > 0 ? 'good' : 'muted'}
          detail={v.refuelUnlocked ? (v.refuelDemoPending ? '演示任务待飞：占两次不带载荷的飞行' : undefined) : '立项「在轨加注」完工后做一次演示'} />
      </ValueList>
    </Card>
  );
}

function PlanCard({ v }: { v: LaunchTabView }) {
  const s = gameStore.state;
  if (!s) return null;
  const share = v.manifest.orbitalCompute;
  // 机队撑不起计划节奏：在造的箭体到位之前，实际飞不到“实际计划节奏”那么多（刚加台、刚调高计划或刚摔了一艘之后）
  const fleetShort = v.fleetFlightsPerYear < v.flightRate;
  const building = v.shipsBuilding + v.boostersBuilding;
  const maxFlights = Math.max(Math.ceil(v.flightsPerYearCap * FLIGHT_SLIDER_HEADROOM), Math.ceil(v.targetFlightsPerYear), FLIGHT_SLIDER_MIN_MAX);
  const lunarOpen = v.lunar.open;
  const lunarShare = v.manifest.lunarCargo;
  const plan = (flights: number, computeShare: number) => ({
    type: 'setLaunchPlan' as const, starshipFlightsPerYear: flights, manifest: { orbitalCompute: computeShare, starlink: 1 - computeShare - lunarShare, lunarCargo: lunarShare },
  });
  // 阶段三起三项份额联动：算力卫星 + Starlink + 地月货运 = 100%
  const plan3 = ([c, st, lu]: number[]) => ({
    type: 'setLaunchPlan' as const, starshipFlightsPerYear: v.targetFlightsPerYear,
    manifest: { orbitalCompute: Math.round(c * 100) / 100, starlink: Math.round(st * 100) / 100, lunarCargo: Math.max(0, 1 - Math.round(c * 100) / 100 - Math.round(st * 100) / 100) },
  });
  return (
    <Card title="发射计划" subtitle="实际飞行次数跟着计划走，不会自己涨；不超过发射台能力，还受机队、停飞和发射预算限制。" level={3}>
      <ValueList label="发射能力">
        <ValueRow label="发射台能力" text={`${formatNumber(v.flightsPerYearCap)} 次/年`} detail={`${v.pads} 座台，单台最短周转 ${formatNumber(v.padTurnaroundDays)} 天`} />
        <ValueRow label="实际计划节奏" text={`${formatNumber(v.flightRate)} 次/年`} tone={v.targetFlightsPerYear > v.flightsPerYearCap ? 'warn' : 'default'}
          detail={v.targetFlightsPerYear > v.flightsPerYearCap ? '计划超出发射台能力，多出的要等加台' : undefined} />
        <ValueRow label="机队撑得起" text={`${formatNumber(v.fleetFlightsPerYear)} 次/年`} tone={fleetShort ? 'warn' : 'default'}
          detail={fleetShort
            ? `机队不够，眼下只能飞这么多${building > 0 ? `；在造的 ${v.shipsBuilding} 艘飞船、${v.boostersBuilding} 枚助推器到位后跟上（见下方机队）` : ''}`
            : v.reflightUnlocked ? '造好的飞船、助推器里少的那一种，每艘检修后再飞' : '复飞解锁前每次飞行消耗一艘飞船，按造船速度算'} />
        <ValueRow label="每年发射支出" text={formatUsd(v.launchSpendPerYear)} detail={`每次约 ${formatUsd(v.flightCostUsd)}，走「发射」投资线`} />
      </ValueList>
      <DraftSlider label="计划年飞行次数" value={v.targetFlightsPerYear} min={0} max={maxFlights} step={1}
        format={(x) => `${formatNumber(x)} 次/年`}
        toAction={(x) => plan(x, share)}
        preview={(x) => {
          const pv = previewLaunchPlan(s, x, share);
          return <p class="fineprint">按计划可飞 {formatNumber(pv.effectiveFlightsPerYear)} 次/年{v.fleetFlightsPerYear < pv.effectiveFlightsPerYear ? `（机队眼下撑得起 ${formatNumber(v.fleetFlightsPerYear)} 次/年）` : ''} · 入轨成本 {formatUsd(pv.costPerKg)}/kg · 每年约 {formatUsd(pv.spendPerYear)}（固定成本按节奏摊，飞得越多每 kg 越便宜）</p>;
        }} />
      {lunarOpen && (
        <ShareSliders label="运力份额：算力卫星与套件（含 SPS）、Starlink、地月货运"
          items={[
            { key: 'compute', label: '算力卫星与套件（含 SPS）', value: share },
            { key: 'starlink', label: 'Starlink', value: v.manifest.starlink },
            { key: 'lunar', label: '地月货运（送月面）', value: lunarShare },
          ]}
          toAction={plan3}
          preview={([c, , lu]) => {
            const pv = previewLaunchPlan(s, v.targetFlightsPerYear, c, lu);
            return (
              <div class="tradeoff">
                <div class="tradeoff__side">
                  <span class="tradeoff__label">地月货运 → 月面</span>
                  <span class="num">{formatMetric(pv.lunarKgPerYear, 'kg/年')}</span>
                  <span class="tradeoff__note">占运力 {formatMetric(pv.lunarCapacityKgPerYear, 'kg/年')}；一次送到月面要 {formatNumber(v.lunar.cislunarMultiplier)} 架次（含加注），所以只有 1/{formatNumber(v.lunar.cislunarMultiplier)} 到月面</span>
                </div>
                <div class="tradeoff__side">
                  <span class="tradeoff__label">算力卫星与套件 → 阶段三门槛</span>
                  <span class="num">{formatMetric(pv.computeKgPerYear, 'kg/年')}</span>
                  <span class="tradeoff__note">
                    算力卫星、计算套件和 SPS 套件共用这份运力，套件先装载。{v.spsKitKgPerYear > 0 ? `按现在的 SPS 年建造量，SPS 套件一年要 ${formatMetric(v.spsKitKgPerYear, 'kg/年')}${pv.computeKgPerYear > 0 ? `（占这份运力的 ${formatShareOf(Math.min(1, v.spsKitKgPerYear / pv.computeKgPerYear))}${v.spsKitKgPerYear > pv.computeKgPerYear ? '，不够装' : ''}）` : '，这份运力是 0，装不上'}。` : ''}
                    Starlink 约 {formatMetric(pv.starlinkKgPerYear, 'kg/年')}；三项之和是 100%
                  </span>
                </div>
              </div>
            );
          }} />
      )}
      {!lunarOpen && <p class="fineprint">地月货运份额要到阶段三才能分配（运月面的货按 {formatNumber(v.lunar.cislunarMultiplier)} 架次折算）。</p>}
      {!lunarOpen && <DraftSlider label="运力份额：算力卫星" value={share} min={0} max={1} step={0.05}
        format={(x) => `算力卫星 ${formatPct(x)} · Starlink ${formatPct(1 - x)}`}
        toAction={(x) => plan(v.targetFlightsPerYear, Math.round(x * 100) / 100)}
        preview={(x) => {
          const pv = previewLaunchPlan(s, v.targetFlightsPerYear, x);
          return (
            <div class="tradeoff">
              <div class="tradeoff__side">
                <span class="tradeoff__label">算力卫星 → 在轨算力门槛</span>
                <span class="num">{formatMetric(pv.computeKgPerYear, 'kg/年')}</span>
                <span class="tradeoff__note">只装已经造好的星，装不满的余量给 Starlink</span>
              </div>
              <div class="tradeoff__side">
                <span class="tradeoff__label">Starlink → 现金</span>
                <span class="num">{formatMetric(pv.starlinkKgPerYear, 'kg/年')}</span>
                <span class="tradeoff__note">{v.starlink.atDemandCap
                  ? `网络容量已够需求上限 ${formatMetric(v.starlink.demandCap, '户')}：再发 V3 不再抬高用户上限、不加收入，只加网络容量${v.starlink.addsBackhaul ? '（在轨算力的回传带宽跟着涨）' : ''}${v.starlink.subscribers < v.starlink.demandCap ? `；现有 ${formatMetric(v.starlink.subscribers, '户')}会继续向上限增长` : ''}`
                  : `每次满载约 ${formatNumber(v.starlink.satsPerFlight)} 颗 V3，用户上限 +${formatMetric(v.starlink.subsCapPerFlight, '户')}，按现在的 ARPU 约 ${formatUsd(v.starlink.revenuePerFlightYear)}/年（公开估计）`}</span>
              </div>
            </div>
          );
        }} />}
      {v.idleSatellitesWarning && <Hint>有{waitingText(v)}在等发射，但算力卫星与套件的运力份额是 0：一件也发不出去。</Hint>}
      <ValueList label="载荷">
        <ValueRow label="待发射" text={`${waitingText(v)} · ${formatMetric(v.waitingKg, 'kg')}`} tone={v.waitingCount > 0 && share <= 0 ? 'warn' : 'default'}
          detail={v.waiting.spsCount > 0 ? `其中 SPS 套件 ${formatMetric(v.waiting.spsKg, 'kg')}；套件排在整星前面先装载` : undefined} />
        <ValueRow label="累计送入轨道" text={formatMetric(v.cumDeliveredKg.orbitalCompute + v.cumDeliveredKg.starlink, 'kg')}
          detail={`算力卫星 ${formatMetric(v.cumDeliveredKg.orbitalCompute, 'kg')} · Starlink ${formatMetric(v.cumDeliveredKg.starlink, 'kg')}`} />
        {v.lunar.open && <ValueRow label="已送到月面" text={formatMetric(v.lunar.deliveredKg, 'kg')} detail={`单次运力 ${formatMetric(v.lunar.payloadClassKg, 'kg')} · 累计损失 ${formatMetric(v.lunar.lostKg, 'kg')}`} />}
        <ValueRow label="Starlink" text={formatMetric(v.starlink.subscribers, '户')} detail={`每户月均 ${formatNumber(v.starlink.arpuUsdPerMonth)} 美元 · V3 ${formatNumber(v.starlink.v3Satellites)} 颗`} />
      </ValueList>
    </Card>
  );
}

function CostCard({ v }: { v: LaunchTabView }) {
  const h = useGame(selectLaunchCostHistory);
  const first = h && h.usdPerKg.length > 0 ? h.usdPerKg[0] : null;
  return (
    <Card title="入轨成本" subtitle="内部成本，按已验证的复用次数、发射台数和节奏算；不是对外报价。" level={3}>
      <ValueList label="入轨成本">
        <ValueRow label="Starship" text={`${formatUsd(v.costPerKg)}/kg`} detail={`已验证复用 ${v.verifiedReuses} 次 · 单次运力 ${formatMetric(v.payloadKg, 'kg')}`} />
        <ValueRow label="Falcon 9（公开估计）" text={`${formatUsd(v.falcon.costPerKg)}/kg`} detail={`${formatNumber(v.falcon.flightsPerYear)} 次/年`} tone="muted" />
      </ValueList>
      {h && <Sparkline xs={h.year} ys={h.usdPerKg} log label="Starship 入轨成本走势（对数纵轴）"
        startText={first !== null ? `${formatUsd(first)}/kg` : undefined} endText={`${formatUsd(v.costPerKg)}/kg`} />}
    </Card>
  );
}

function FleetCard({ v }: { v: LaunchTabView }) {
  const ships = v.vehicles.filter((x) => x.kind === 'ship');
  const boosters = v.vehicles.filter((x) => x.kind === 'booster');
  const row = (x: LaunchTabView['vehicles'][number]) => (
    <ValueRow label={x.id.toUpperCase()} text={`${x.flights} 次`}
      detail={x.readyDay !== null ? `${x.statusLabel}，${formatGameDate(x.readyDay)} 可用` : x.statusLabel}
      tone={x.status === 'ready' && x.readyDay === null ? 'default' : 'muted'} />
  );
  return (
    <Card title="机队与发射台" subtitle="机队不够时自动开造（造船成本摊在每次飞行里）；发射时优先用飞得最多的那艘。" level={3}>
      <h4 class="op__title">飞船 · {ships.length} 艘</h4>
      {ships.length > 0 ? <ValueList label="飞船">{ships.map(row)}</ValueList> : <p class="fineprint">没有飞船。</p>}
      <h4 class="op__title">助推器 · {boosters.length} 枚</h4>
      {boosters.length > 0 ? <ValueList label="助推器">{boosters.map(row)}</ValueList> : <p class="fineprint">没有助推器。</p>}
      <h4 class="op__title">发射台 · {v.pads} 座</h4>
      <ValueList label="发射台">
        {v.padList.map((p) => <ValueRow label={p.label} text={`${formatNumber(p.flightsPerYearCap)} 次/年`} detail={p.annualCap > p.faaCap ? `有效年上限 ${formatNumber(p.annualCap)} 次（原 FAA 上限 ${p.faaCap} 次，环评扩容或“一天多次”后提高）` : `有效年上限 ${formatNumber(p.annualCap)} 次（FAA 年度上限）`} />)}
      </ValueList>
      <p class="fineprint">加发射台：公司页签立项「Starship 发射台」。</p>
    </Card>
  );
}

function Phase1Card({ v }: { v: LaunchTabView }) {
  if (v.phase1.length === 0) return null;
  return (
    <Card title="阶段一门槛" level={3}>
      {v.phase1.map((t) => (
        <ProgressBar label={t.done ? `${t.label}（已达成）` : t.label} value={t.target > 0 ? t.value / t.target : 0} valueText={formatProgressPair(t.value, t.target, t.unit)} />
      ))}
    </Card>
  );
}

export function LaunchTab() {
  const v = useGame(selectLaunchTab);
  if (!v) return null;
  return (
    <div class="tab-body">
      <StatusCard v={v} />
      <PlanCard v={v} />
      <Phase1Card v={v} />
      <CostCard v={v} />
      <FleetCard v={v} />
    </div>
  );
}
