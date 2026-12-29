// LaunchTab.tsx — 发射页签：Starship 状态（停飞、失败概率、复飞与加注）、发射计划（年飞行次数、算力卫星与 Starlink 的
// 运力份额，拖动时预览、松手生效）、入轨成本及其走势、机队（每艘船、每枚助推器）、发射台、待发射质量、阶段一门槛。

import { Card, ProgressBar } from '../components/Basics';
import { selectLaunchCostHistory, selectLaunchTab, type LaunchTabView } from '../../sim/selectors';
import { formatNumber, formatPct, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { DraftSlider, Hint, ShareSliders } from './controls';
import { Sparkline } from './Sparkline';
import { formatMetric, formatProgressPair, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { t as tr } from '../i18n/lang';
import { formatGameDate } from '../i18n/simText';
import { previewLaunchPlan } from './previews';

/** 年飞行滑杆的范围：发射台能力的这么多倍（可以先把计划定得比现在的能力高），且至少到这么多次。 */
const FLIGHT_SLIDER_HEADROOM = 1.5;
const FLIGHT_SLIDER_MIN_MAX = 12;

/** 待发射清单的说法：算力卫星（含计算套件）与 SPS 套件分开写。 */
export function waitingText(v: LaunchTabView): string {
  const w = v.waiting;
  return w.spsCount > 0 ? tr(`${formatNumber(w.satCount)} 颗算力卫星 + ${formatNumber(w.spsCount)} 件 SPS 套件`, `${formatNumber(w.satCount)} compute satellites + ${formatNumber(w.spsCount)} SPS kits`) : tr(`${formatNumber(w.satCount)} 颗算力卫星`, `${formatNumber(w.satCount)} compute satellites`);
}

function StatusCard({ v }: { v: LaunchTabView }) {
  return (
    <Card title="Starship" level={3}>
      {v.standDownUntil !== null && <Hint>{tr(<>停飞调查中，{formatGameDate(v.standDownUntil)} 起才能再飞。</>, <>Grounded for investigation; flights can resume from {formatGameDate(v.standDownUntil)}.</>)}</Hint>}
      <ValueList label={tr('Starship 状态', 'Starship status')}>
        <ValueRow label={tr('本局飞行 / 失败', 'Flights / failures this run')} text={tr(`${v.flightsGame} / ${v.failures} 次`, `${v.flightsGame} / ${v.failures}`)} detail={tr(`累计 ${v.flightsTotal} 次（含 2027 年以前）`, `${v.flightsTotal} in total (including before 2027)`)} />
        <ValueRow label={tr('下一次飞行的失败概率', 'Failure chance on the next flight')} text={formatPct(v.failureP, { decimals: 1 })} detail={tr('随累计飞行下降', 'Falls as flights accumulate')} />
        <ValueRow label={tr('飞船复飞', 'Ship reuse')} text={v.reflightUnlocked ? tr('已解锁', 'Unlocked') : tr('未解锁', 'Not unlocked')} tone={v.reflightUnlocked ? 'good' : 'muted'}
          detail={v.reflightUnlocked ? tr(`单船最多复飞 ${v.maxShipReflights} 次`, `A ship has flown again up to ${v.maxShipReflights} times`) : tr('解锁前每次飞行消耗一艘飞船（立项「飞船复飞」）', 'Until unlocked, every flight uses up a ship (start “Ship reuse”)')} />
        <ValueRow label={tr('在轨加注', 'Orbital refueling')} text={v.refuelUnlocked ? tr(`已完成 ${v.refuelsDone} 次`, `Done ${v.refuelsDone} times`) : tr('未解锁', 'Not unlocked')} tone={v.refuelsDone > 0 ? 'good' : 'muted'}
          detail={v.refuelUnlocked ? (v.refuelDemoPending ? tr('演示任务待飞：占两次不带载荷的飞行', 'Demo waiting to fly: uses two flights without payload') : undefined) : tr('立项「在轨加注」完工后做一次演示', 'Demonstrated once after the “Orbital refueling” project is finished')} />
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
    <Card title={tr('发射计划', 'Launch plan')} subtitle={tr('实际飞行次数跟着计划走，不会自己涨；不超过发射台能力，还受机队、停飞和发射预算限制。', 'Actual flights follow the plan and do not grow by themselves. They cannot exceed pad capacity and are also limited by the fleet, groundings and the launch budget.')} level={3}>
      <ValueList label={tr('发射能力', 'Launch capability')}>
        <ValueRow label={tr('发射台能力', 'Pad capacity')} text={tr(`${formatNumber(v.flightsPerYearCap)} 次/年`, `${formatNumber(v.flightsPerYearCap)} flights/yr`)} detail={tr(`${v.pads} 座台，单台最短周转 ${formatNumber(v.padTurnaroundDays)} 天`, `${v.pads} pads, fastest turnaround ${formatNumber(v.padTurnaroundDays)} days per pad`)} />
        <ValueRow label={tr('实际计划节奏', 'Actual planned rate')} text={tr(`${formatNumber(v.flightRate)} 次/年`, `${formatNumber(v.flightRate)} flights/yr`)} tone={v.targetFlightsPerYear > v.flightsPerYearCap ? 'warn' : 'default'}
          detail={v.targetFlightsPerYear > v.flightsPerYearCap ? tr('计划超出发射台能力，多出的要等加台', 'The plan exceeds pad capacity; the rest waits for more pads') : undefined} />
        <ValueRow label={tr('机队撑得起', 'Fleet can support')} text={tr(`${formatNumber(v.fleetFlightsPerYear)} 次/年`, `${formatNumber(v.fleetFlightsPerYear)} flights/yr`)} tone={fleetShort ? 'warn' : 'default'}
          detail={fleetShort
            ? tr(`机队不够，眼下只能飞这么多${building > 0 ? tr(`；在造的 ${v.shipsBuilding} 艘飞船、${v.boostersBuilding} 枚助推器到位后跟上（见下方机队）`, `; catches up once ${v.shipsBuilding} ships and ${v.boostersBuilding} boosters under construction are ready (see the fleet below)`) : ''}`, `Not enough vehicles: only this many can fly for now${building > 0 ? tr(`；在造的 ${v.shipsBuilding} 艘飞船、${v.boostersBuilding} 枚助推器到位后跟上（见下方机队）`, `; catches up once ${v.shipsBuilding} ships and ${v.boostersBuilding} boosters under construction are ready (see the fleet below)`) : ''}`)
            : v.reflightUnlocked ? tr('造好的飞船、助推器里少的那一种，每艘检修后再飞', 'The scarcer of finished ships and boosters, each flying again after checks') : tr('复飞解锁前每次飞行消耗一艘飞船，按造船速度算', 'Until reuse is unlocked every flight uses up a ship, so this follows the build rate')} />
        <ValueRow label={tr('每年发射支出', 'Launch spending per year')} text={formatUsd(v.launchSpendPerYear)} detail={tr(`每次约 ${formatUsd(v.flightCostUsd)}，走「发射」投资线`, `About ${formatUsd(v.flightCostUsd)} per flight, from the “Launch” budget line`)} />
      </ValueList>
      <DraftSlider label={tr('计划年飞行次数', 'Planned flights per year')} value={v.targetFlightsPerYear} min={0} max={maxFlights} step={1}
        format={(x) => tr(`${formatNumber(x)} 次/年`, `${formatNumber(x)} flights/yr`)}
        toAction={(x) => plan(x, share)}
        preview={(x) => {
          const pv = previewLaunchPlan(s, x, share);
          return <p class="fineprint">{tr(<>按计划可飞 {formatNumber(pv.effectiveFlightsPerYear)} 次/年{v.fleetFlightsPerYear < pv.effectiveFlightsPerYear ? tr(`（机队眼下撑得起 ${formatNumber(v.fleetFlightsPerYear)} 次/年）`, ` (the fleet can support ${formatNumber(v.fleetFlightsPerYear)} for now)`) : ''} · 入轨成本 {formatUsd(pv.costPerKg)}/kg · 每年约 {formatUsd(pv.spendPerYear)}（固定成本按节奏摊，飞得越多每 kg 越便宜）</>, <>The plan allows {formatNumber(pv.effectiveFlightsPerYear)} flights/yr{v.fleetFlightsPerYear < pv.effectiveFlightsPerYear ? tr(`（机队眼下撑得起 ${formatNumber(v.fleetFlightsPerYear)} 次/年）`, ` (the fleet can support ${formatNumber(v.fleetFlightsPerYear)} for now)`) : ''} · cost to orbit {formatUsd(pv.costPerKg)}/kg · about {formatUsd(pv.spendPerYear)} a year (fixed costs are spread over flights, so more flights mean cheaper kilograms)</>)}</p>;
        }} />
      {lunarOpen && (
        <ShareSliders label={tr('运力份额：算力卫星与套件（含 SPS）、Starlink、地月货运', 'Launch shares: compute satellites and kits (incl. SPS), Starlink, Moon cargo')}
          items={[
            { key: 'compute', label: tr('算力卫星与套件（含 SPS）', 'Compute satellites and kits (incl. SPS)'), value: share },
            { key: 'starlink', label: 'Starlink', value: v.manifest.starlink },
            { key: 'lunar', label: tr('地月货运（送月面）', 'Moon cargo'), value: lunarShare },
          ]}
          toAction={plan3}
          preview={([c, , lu]) => {
            const pv = previewLaunchPlan(s, v.targetFlightsPerYear, c, lu);
            return (
              <div class="tradeoff">
                <div class="tradeoff__side">
                  <span class="tradeoff__label">{tr('地月货运 → 月面', 'Moon cargo → lunar surface')}</span>
                  <span class="num">{formatMetric(pv.lunarKgPerYear, 'kg/年')}</span>
                  <span class="tradeoff__note">{tr(<>占运力 {formatMetric(pv.lunarCapacityKgPerYear, 'kg/年')}；一次送到月面要 {formatNumber(v.lunar.cislunarMultiplier)} 架次（含加注），所以只有 1/{formatNumber(v.lunar.cislunarMultiplier)} 到月面</>, <>Uses {formatMetric(pv.lunarCapacityKgPerYear, 'kg/年')} of capacity; one delivery to the Moon takes {formatNumber(v.lunar.cislunarMultiplier)} flights (including refueling), so only 1/{formatNumber(v.lunar.cislunarMultiplier)} arrives</>)}</span>
                </div>
                <div class="tradeoff__side">
                  <span class="tradeoff__label">{tr('算力卫星与套件 → 阶段三门槛', 'Compute satellites and kits → phase three threshold')}</span>
                  <span class="num">{formatMetric(pv.computeKgPerYear, 'kg/年')}</span>
                  <span class="tradeoff__note">{tr('算力卫星、计算套件和 SPS 套件共用这份运力，套件先装载。', 'Compute satellites, compute kits and SPS kits share this capacity; kits load first.')}{v.spsKitKgPerYear > 0 ? tr(`按现在的 SPS 年建造量，SPS 套件一年要 ${formatMetric(v.spsKitKgPerYear, 'kg/年')}${pv.computeKgPerYear > 0 ? tr(`（占这份运力的 ${formatShareOf(Math.min(1, v.spsKitKgPerYear / pv.computeKgPerYear))}${v.spsKitKgPerYear > pv.computeKgPerYear ? tr('，不够装', ', not enough room') : ''}）`, ` (${formatShareOf(Math.min(1, v.spsKitKgPerYear / pv.computeKgPerYear))} of this share${v.spsKitKgPerYear > pv.computeKgPerYear ? tr('，不够装', ', not enough room') : ''})`) : tr('，这份运力是 0，装不上', '; this share is 0%, so none can be loaded')}。`, `At the current SPS build rate, SPS kits need ${formatMetric(v.spsKitKgPerYear, 'kg/年')} a year${pv.computeKgPerYear > 0 ? tr(`（占这份运力的 ${formatShareOf(Math.min(1, v.spsKitKgPerYear / pv.computeKgPerYear))}${v.spsKitKgPerYear > pv.computeKgPerYear ? tr('，不够装', ', not enough room') : ''}）`, ` (${formatShareOf(Math.min(1, v.spsKitKgPerYear / pv.computeKgPerYear))} of this share${v.spsKitKgPerYear > pv.computeKgPerYear ? tr('，不够装', ', not enough room') : ''})`) : tr('，这份运力是 0，装不上', '; this share is 0%, so none can be loaded')}.`) : ''}{tr(<>Starlink 约 {formatMetric(pv.starlinkKgPerYear, 'kg/年')}；三项之和是 100%</>, <>Starlink about {formatMetric(pv.starlinkKgPerYear, 'kg/年')}; the three add up to 100%</>)}</span>
                </div>
              </div>
            );
          }} />
      )}
      {!lunarOpen && <p class="fineprint">{tr(<>地月货运份额要到阶段三才能分配（运月面的货按 {formatNumber(v.lunar.cislunarMultiplier)} 架次折算）。</>, <>Moon cargo can only be given a share from phase three (cargo to the Moon counts as {formatNumber(v.lunar.cislunarMultiplier)} flights).</>)}</p>}
      {!lunarOpen && <DraftSlider label={tr('运力份额：算力卫星', 'Launch share')} value={share} min={0} max={1} step={0.05}
        format={(x) => tr(`算力卫星 ${formatPct(x)} · Starlink ${formatPct(1 - x)}`, `Satellites ${formatPct(x)} · Starlink ${formatPct(1 - x)}`)}
        toAction={(x) => plan(v.targetFlightsPerYear, Math.round(x * 100) / 100)}
        preview={(x) => {
          const pv = previewLaunchPlan(s, v.targetFlightsPerYear, x);
          return (
            <div class="tradeoff">
              <div class="tradeoff__side">
                <span class="tradeoff__label">{tr('算力卫星 → 在轨算力门槛', 'Compute satellites → orbital compute threshold')}</span>
                <span class="num">{formatMetric(pv.computeKgPerYear, 'kg/年')}</span>
                <span class="tradeoff__note">{tr('只装已经造好的星，装不满的余量给 Starlink', 'Only finished satellites are loaded; spare room goes to Starlink')}</span>
              </div>
              <div class="tradeoff__side">
                <span class="tradeoff__label">{tr('Starlink → 现金', 'Starlink → cash')}</span>
                <span class="num">{formatMetric(pv.starlinkKgPerYear, 'kg/年')}</span>
                <span class="tradeoff__note">{v.starlink.atDemandCap
                  ? tr(`网络容量已够需求上限 ${formatMetric(v.starlink.demandCap, '户')}：再发 V3 不再抬高用户上限、不加收入，只加网络容量${v.starlink.addsBackhaul ? tr('（在轨算力的回传带宽跟着涨）', ' (which also raises the downlink for orbital compute)') : ''}${v.starlink.subscribers < v.starlink.demandCap ? tr(`；现有 ${formatMetric(v.starlink.subscribers, '户')}会继续向上限增长`, `; the current ${formatMetric(v.starlink.subscribers, '户')} keep growing toward the cap`) : ''}`, `The network already covers the demand cap of ${formatMetric(v.starlink.demandCap, '户')}: more V3 launches no longer raise the user cap or revenue, only network capacity${v.starlink.addsBackhaul ? tr('（在轨算力的回传带宽跟着涨）', ' (which also raises the downlink for orbital compute)') : ''}${v.starlink.subscribers < v.starlink.demandCap ? tr(`；现有 ${formatMetric(v.starlink.subscribers, '户')}会继续向上限增长`, `; the current ${formatMetric(v.starlink.subscribers, '户')} keep growing toward the cap`) : ''}`)
                  : tr(`每次满载约 ${formatNumber(v.starlink.satsPerFlight)} 颗 V3，用户上限 +${formatMetric(v.starlink.subsCapPerFlight, '户')}，按现在的 ARPU 约 ${formatUsd(v.starlink.revenuePerFlightYear)}/年（公开估计）`, `A full launch carries about ${formatNumber(v.starlink.satsPerFlight)} V3 satellites, raises the user cap by ${formatMetric(v.starlink.subsCapPerFlight, '户')} and brings about ${formatUsd(v.starlink.revenuePerFlightYear)}/yr at today’s ARPU (public estimate)`)}</span>
              </div>
            </div>
          );
        }} />}
      {v.idleSatellitesWarning && <Hint>{tr(<>有{waitingText(v)}在等发射，但算力卫星与套件的运力份额是 0：一件也发不出去。</>, <>Waiting for launch: {waitingText(v)}. But compute satellites and kits get 0% of the launch capacity, so none can go up.</>)}</Hint>}
      <ValueList label={tr('载荷', 'Payloads')}>
        <ValueRow label={tr('待发射', 'Awaiting launch')} text={`${waitingText(v)} · ${formatMetric(v.waitingKg, 'kg')}`} tone={v.waitingCount > 0 && share <= 0 ? 'warn' : 'default'}
          detail={v.waiting.spsCount > 0 ? tr(`其中 SPS 套件 ${formatMetric(v.waiting.spsKg, 'kg')}；套件排在整星前面先装载`, `of which SPS kits ${formatMetric(v.waiting.spsKg, 'kg')}; kits load ahead of whole satellites`) : undefined} />
        <ValueRow label={tr('累计送入轨道', 'Sent to orbit in total')} text={formatMetric(v.cumDeliveredKg.orbitalCompute + v.cumDeliveredKg.starlink, 'kg')}
          detail={tr(`算力卫星 ${formatMetric(v.cumDeliveredKg.orbitalCompute, 'kg')} · Starlink ${formatMetric(v.cumDeliveredKg.starlink, 'kg')}`, `Compute satellites ${formatMetric(v.cumDeliveredKg.orbitalCompute, 'kg')} · Starlink ${formatMetric(v.cumDeliveredKg.starlink, 'kg')}`)} />
        {v.lunar.open && <ValueRow label={tr('已送到月面', 'Delivered to the Moon')} text={formatMetric(v.lunar.deliveredKg, 'kg')} detail={tr(`单次运力 ${formatMetric(v.lunar.payloadClassKg, 'kg')} · 累计损失 ${formatMetric(v.lunar.lostKg, 'kg')}`, `${formatMetric(v.lunar.payloadClassKg, 'kg')} per delivery · ${formatMetric(v.lunar.lostKg, 'kg')} lost in total`)} />}
        <ValueRow label="Starlink" text={formatMetric(v.starlink.subscribers, '户')} detail={tr(`每户月均 ${formatNumber(v.starlink.arpuUsdPerMonth)} 美元 · V3 ${formatNumber(v.starlink.v3Satellites)} 颗`, `$${formatNumber(v.starlink.arpuUsdPerMonth)} per user per month · ${formatNumber(v.starlink.v3Satellites)} V3 satellites`)} />
      </ValueList>
    </Card>
  );
}

function CostCard({ v }: { v: LaunchTabView }) {
  const h = useGame(selectLaunchCostHistory);
  const first = h && h.usdPerKg.length > 0 ? h.usdPerKg[0] : null;
  return (
    <Card title={tr('入轨成本', 'Cost to orbit')} subtitle={tr('内部成本，按已验证的复用次数、发射台数和节奏算；不是对外报价。', 'Internal cost, from proven reuses, number of pads and flight rate; not a quoted price.')} level={3}>
      <ValueList label={tr('入轨成本', 'Cost to orbit')}>
        <ValueRow label="Starship" text={`${formatUsd(v.costPerKg)}/kg`} detail={tr(`已验证复用 ${v.verifiedReuses} 次 · 单次运力 ${formatMetric(v.payloadKg, 'kg')}`, `${v.verifiedReuses} reuses proven · ${formatMetric(v.payloadKg, 'kg')} per flight`)} />
        <ValueRow label={tr('Falcon 9（公开估计）', 'Falcon 9 (public estimate)')} text={`${formatUsd(v.falcon.costPerKg)}/kg`} detail={tr(`${formatNumber(v.falcon.flightsPerYear)} 次/年`, `${formatNumber(v.falcon.flightsPerYear)} flights/yr`)} tone="muted" />
      </ValueList>
      {h && <Sparkline xs={h.year} ys={h.usdPerKg} log label={tr('Starship 入轨成本走势（对数纵轴）', 'Starship cost to orbit over time (log axis)')}
        startText={first !== null ? `${formatUsd(first)}/kg` : undefined} endText={`${formatUsd(v.costPerKg)}/kg`} />}
    </Card>
  );
}

function FleetCard({ v }: { v: LaunchTabView }) {
  const ships = v.vehicles.filter((x) => x.kind === 'ship');
  const boosters = v.vehicles.filter((x) => x.kind === 'booster');
  const row = (x: LaunchTabView['vehicles'][number]) => (
    <ValueRow label={x.id.toUpperCase()} text={tr(`${x.flights} 次`, `${x.flights} flights`)}
      detail={x.readyDay !== null ? tr(`${x.statusLabel}，${formatGameDate(x.readyDay)} 可用`, `${x.statusLabel}, ready ${formatGameDate(x.readyDay)}`) : x.statusLabel}
      tone={x.status === 'ready' && x.readyDay === null ? 'default' : 'muted'} />
  );
  return (
    <Card title={tr('机队与发射台', 'Fleet and pads')} subtitle={tr('机队不够时自动开造（造船成本摊在每次飞行里）；发射时优先用飞得最多的那艘。', 'New vehicles are started automatically when the fleet is short (the cost is spread over flights). The most-flown vehicle launches first.')} level={3}>
      <h4 class="op__title">{tr(<>飞船 · {ships.length} 艘</>, <>Ships · {ships.length}</>)}</h4>
      {ships.length > 0 ? <ValueList label={tr('飞船', 'Ships')}>{ships.map(row)}</ValueList> : <p class="fineprint">{tr('没有飞船。', 'No ships.')}</p>}
      <h4 class="op__title">{tr(<>助推器 · {boosters.length} 枚</>, <>Boosters · {boosters.length}</>)}</h4>
      {boosters.length > 0 ? <ValueList label={tr('助推器', 'Boosters')}>{boosters.map(row)}</ValueList> : <p class="fineprint">{tr('没有助推器。', 'No boosters.')}</p>}
      <h4 class="op__title">{tr(<>发射台 · {v.pads} 座</>, <>Pads · {v.pads}</>)}</h4>
      <ValueList label={tr('发射台', 'Launch pads')}>
        {v.padList.map((p) => <ValueRow label={p.label} text={tr(`${formatNumber(p.flightsPerYearCap)} 次/年`, `${formatNumber(p.flightsPerYearCap)} flights/yr`)} detail={p.annualCap > p.faaCap ? tr(`有效年上限 ${formatNumber(p.annualCap)} 次（原 FAA 上限 ${p.faaCap} 次，环评扩容或“一天多次”后提高）`, `Effective yearly limit ${formatNumber(p.annualCap)} flights (original FAA limit ${p.faaCap}; raised by the environmental expansion or “Several flights a day”)`) : tr(`有效年上限 ${formatNumber(p.annualCap)} 次（FAA 年度上限）`, `Effective yearly limit ${formatNumber(p.annualCap)} flights (FAA annual limit)`)} />)}
      </ValueList>
      <p class="fineprint">{tr('加发射台：公司页签立项「Starship 发射台」。', 'More pads: start “Starship launch pad” in the Company tab.')}</p>
    </Card>
  );
}

function Phase1Card({ v }: { v: LaunchTabView }) {
  if (v.phase1.length === 0) return null;
  return (
    <Card title={tr('阶段一门槛', 'Phase one thresholds')} level={3}>
      {v.phase1.map((t) => (
        <ProgressBar label={t.done ? tr(`${t.label}（已达成）`, `${t.label} (met)`) : t.label} value={t.target > 0 ? t.value / t.target : 0} valueText={formatProgressPair(t.value, t.target, t.unit)} />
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
