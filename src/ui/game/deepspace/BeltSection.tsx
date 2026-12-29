// BeltSection.tsx — 深空页签的“小行星带”一段（阶段四）：舰队与产出、后验卡、门槛、配套订单、种子、送电、产品去向、缺陷与条约。
// 只读 selectDeepSpace().belt（beltPublicView + 门槛进度）；预览走 previewBeltShipment；改动走行动。

import { Disclosure, ProgressBar } from '../../components/Basics';
import { BELT_TREATY_MIN_VERIFY } from '../../../data/balance';
import { type BeltView } from '../../../sim/selectors';
import type { BeltRoute } from '../../../sim/belt';
import { formatNumber, formatPct, formatPower, formatUsd } from '../../format';
import { DraftSlider, Hint } from '../controls';
import { gameStore } from '../session';
import { ValueList, ValueRow } from '../ValueRow';
import { CycleCard, FleetPlanControl, ShipForm, SplitSliders, type ShipQuote, type SplitItem } from './parts';
import { BELT_WAIT_NAMES, DEFECT_ALARM_NAMES, TREATY_NAMES, VERIFY_NAMES, fleetLine, formatDaySpan, formatMass } from './text';
import { useState } from 'preact/hooks';
import { SegmentedControl } from '../../components/Segmented';
import { t as tr } from '../../i18n/lang';
import { formatGameDate } from '../../i18n/simText';
import { previewBeltShipment } from '../previews';

/** 发货表单的初始质量：种子 1000 kg（参考设计的起始舰队），配套 100 kg。界面呈现用，不是游戏性常数。 */
const START_SEED_KG = 1000;
const START_VITAMIN_KG = 100;

function RoutePick({ v, route, setRoute }: { v: BeltView; route: BeltRoute; setRoute: (r: BeltRoute) => void }) {
  return (
    <div class="ds-route">
      <SegmentedControl size="sm" label={tr('航线', 'Route')} value={route} onChange={(r) => setRoute(r as BeltRoute)}
        options={v.routes.map((r) => ({ value: r.route, label: r.label }))} />
      <p class="fineprint">
        {tr(<>{v.routes.map((r) => tr(`${r.label}：${r.transitDays} 天，占拖船 ×${formatNumber(r.tugMult, 2)}`, `${r.label}: ${r.transitDays} days, tug use ×${formatNumber(r.tugMult, 2)}`)).join(tr('；', '; '))}。拖船排期还有 {Math.round(v.tug.backlogDays)} 天（上限 {v.tug.backlogMaxDays} 天），运力 {formatMass(v.tug.kgPerYear)}/年。</>, <>{v.routes.map((r) => tr(`${r.label}：${r.transitDays} 天，占拖船 ×${formatNumber(r.tugMult, 2)}`, `${r.label}: ${r.transitDays} days, tug use ×${formatNumber(r.tugMult, 2)}`)).join(tr('；', '; '))}. Tugs are booked for {Math.round(v.tug.backlogDays)} more days (limit {v.tug.backlogMaxDays}); capacity {formatMass(v.tug.kgPerYear)}/yr.</>)}</p>
    </div>
  );
}

function ShipSection({ v, now }: { v: BeltView; now: number }) {
  const [route, setRoute] = useState<BeltRoute>('hohmann');
  const quote = (kind: 'seeds' | 'vitamins') => (kg: number): ShipQuote => {
    const s = gameStore.state;
    if (!s) return { costUsd: 0, arriveDay: now, maxKg: null, blocked: null };
    const q = previewBeltShipment(s, kind, kg, route);
    return { costUsd: q.costUsd, departDay: q.departDay, arriveDay: q.arriveDay, maxKg: q.maxKg, blocked: q.blocked };
  };
  return (
    <>
      <RoutePick v={v} route={route} setRoute={setRoute} />
      <h4 class="op__title">{tr('发种子', 'Send seeds')}</h4>
      <p class="fineprint">{tr(<>种子 {formatUsd(v.prices.seedUsdPerKg)}/kg；在途 {formatMass(v.seeds.inTransitKg)}（{v.seeds.batches} 批{v.seeds.nextArriveDay !== null ? tr(`，最近一批 ${formatGameDate(v.seeds.nextArriveDay)} 到`, `, next one arrives ${formatGameDate(v.seeds.nextArriveDay)}`) : ''}），到了没开轮的 {formatMass(v.seeds.arrivedWaitingKg)}。</>, <>Seeds {formatUsd(v.prices.seedUsdPerKg)}/kg; on the way {formatMass(v.seeds.inTransitKg)} ({v.seeds.batches} batches{v.seeds.nextArriveDay !== null ? tr(`，最近一批 ${formatGameDate(v.seeds.nextArriveDay)} 到`, `, next one arrives ${formatGameDate(v.seeds.nextArriveDay)}`) : ''}); arrived but not started {formatMass(v.seeds.arrivedWaitingKg)}.</>)}</p>
      <ShipForm key={`seeds-${route}`} label={tr('种子质量', 'Seed mass')} buttonLabel={tr('发射种子', 'Launch seeds')} startKg={START_SEED_KG} now={now} quote={quote('seeds')}
        toAction={(kg) => ({ type: 'launchBeltSeeds', kg, route })} />
      <h4 class="op__title">{tr('地球配套', 'Parts from Earth')}</h4>
      <p class="fineprint">{tr(<>芯片、轴承、传感器这类小行星带造不了的东西：库存 {formatMass(v.vitamins.stockKg)}，在途 {formatMass(v.vitamins.inTransitKg)}，{formatUsd(v.prices.vitaminUsdPerKg)}/kg。每 kg 新工厂要 {formatPct(v.vitamins.share, { decimals: 1 })}（起步 {formatPct(v.vitamins.shareStart, { decimals: 1 })}，成熟后降到 {formatPct(v.vitamins.shareMature, { decimals: 1 })}）；芯片厂建成后不再需要。过去 13 周动用 {formatMass(v.vitamins.windowKg)}。</>, <>Things the asteroid belt cannot make, such as chips, bearings and sensors: in stock {formatMass(v.vitamins.stockKg)}, on the way {formatMass(v.vitamins.inTransitKg)}, {formatUsd(v.prices.vitaminUsdPerKg)}/kg. Each kg of new factory needs {formatPct(v.vitamins.share, { decimals: 1 })} (starting at {formatPct(v.vitamins.shareStart, { decimals: 1 })}, falling to {formatPct(v.vitamins.shareMature, { decimals: 1 })} when mature). Not needed once the chip plant is built. Used in the past 13 weeks: {formatMass(v.vitamins.windowKg)}.</>)}</p>
      <ValueList label={tr('配套订单建议', 'Suggested order for Earth parts')}>
        <ValueRow label={tr('库存加在途', 'Stock plus on the way')} text={formatMass(v.vitamins.plan.haveKg)} />
        <ValueRow label={tr(`未来 ${Math.round(v.vitamins.plan.horizonDays)} 天要用`, `Needed over the next ${Math.round(v.vitamins.plan.horizonDays)} days`)} text={`${formatMass(v.vitamins.plan.needMedianKg)} – ${formatMass(v.vitamins.plan.needHiKg)}`}
          detail={tr('中位 – 80% 上沿（公开后验）', 'Median – top of the 80% interval (public posterior)')} />
        <ValueRow label={tr('建议下单', 'Suggested order')} text={`${formatMass(v.vitamins.plan.orderMedianKg)} – ${formatMass(v.vitamins.plan.orderHiKg)}`}
          tone={v.vitamins.plan.orderHiKg > 0 ? 'warn' : 'default'} detail={tr('配套要走一整段航程，下少了舰队停在“等配套”', 'Parts take a full transfer to arrive. Order too little and the fleet stops, waiting for them')} />
      </ValueList>
      <ShipForm key={`vit-${route}`} label={tr('配套质量', 'Mass of parts')} buttonLabel={tr('订配套', 'Order parts')} startKg={Math.max(START_VITAMIN_KG, v.vitamins.plan.orderMedianKg)} now={now}
        quote={quote('vitamins')} toAction={(kg) => ({ type: 'orderVitamins', kg, route })} />
    </>
  );
}

function SplitSection({ v }: { v: BeltView }) {
  const sp = v.split;
  const items: SplitItem[] = [
    { key: 'fab', label: tr('建微型 Terafab', 'Build the micro-Terafab'), value: sp.fab, lockedReason: !v.fab.unlocked ? tr('要先研究“微型 Terafab 网络”', 'Requires “Micro-Terafab network” first') : v.fab.done ? tr('已经建成，不用再分', 'Already built; no need to give it more') : null },
    { key: 'local', label: tr('就地铺薄膜（小行星带发电）', 'Lay film locally (power in the belt)'), value: sp.local, lockedReason: null },
    { key: 'inner', label: tr('运回内侧发电', 'Ship to the inner system for power'), value: sp.inner, lockedReason: null },
    { key: 'chips', label: tr('造芯片（算力）', 'Make chips (compute)'), value: sp.chips, lockedReason: !v.fab.done ? tr('要等微型 Terafab 建成', 'Needs the micro-Terafab') : null },
    { key: 'mercurySeeds', label: tr('水星种子', 'Mercury seeds'), value: sp.mercurySeeds, lockedReason: !v.mercurySeedsUnlocked ? tr('要先研究“行星级采掘”', 'Requires “Planet-scale mining” first') : null },
  ];
  const detail = (key: string): string | null => {
    switch (key) {
      case 'local': return tr(`每 kg 发 ${formatPower(v.power.filmWPerKgBelt)}（2.7 AU 光照弱）`, `${formatPower(v.power.filmWPerKgBelt)} per kg (weak sunlight at 2.7 AU)`);
      case 'inner': return tr(`每 kg 发 ${formatPower(v.power.filmWPerKgInner)}，但要先运回去`, `${formatPower(v.power.filmWPerKgInner)} per kg, but it has to be shipped back first`);
      case 'chips': return tr(`每 kg 约 ${formatPower(v.chipWPerKg)} 算力`, `About ${formatPower(v.chipWPerKg)} of compute per kg`);
      default: return null;
    }
  };
  return (
    <>
      <SplitSliders label={tr('产品去向', 'Where products go')} items={items}
        toAction={(a) => ({ type: 'setBeltSplit', fab: a[0], local: a[1], inner: a[2], chips: a[3], mercurySeeds: a[4] })}
        detail={(key) => { const t = detail(key); return t ? <span class="fineprint">{t}</span> : null; }} />
      <p class="fineprint">{tr(<>就地放马上发电；运回内侧每 kg 发电多得多，但要多等一段航程。分给芯片厂的产品累计到 {formatMass(v.fab.targetKg)} 就建成（现在 {formatMass(v.fab.progressKg)}）。</>, <>Film laid locally makes power at once; shipped to the inner system it makes far more per kg, after a full transfer. The chip plant is finished once it has received {formatMass(v.fab.targetKg)} of products (now {formatMass(v.fab.progressKg)}).</>)}</p>
    </>
  );
}

function PowerSection({ v }: { v: BeltView }) {
  const p = v.power;
  const max = Math.max(p.spsGenerationW, p.beamW);
  return (
    <>
      <ValueList label={tr('小行星带的电', 'Power in the asteroid belt')}>
        <ValueRow label={tr('发电（就地 + 内侧薄膜）', 'Generation (local + inner film)')} text={formatPower(p.generationW)} detail={tr(`就地 ${formatPower(p.localW)} · 内侧 ${formatPower(p.innerW)}`, `Local ${formatPower(p.localW)} · inner ${formatPower(p.innerW)}`)} />
        <ValueRow label={tr('舰队用电', 'Fleet power use')} text={formatPower(p.needW)} detail={tr(`每 kg ${formatPower(p.wPerKg)}`, `${formatPower(p.wPerKg)} per kg`)} />
        <ValueRow label={tr('送电系数', 'Supply factor')} text={formatPct(p.powerFactor)} tone={p.powerFactor < 1 ? 'warn' : 'good'}
          detail={tr('可用电 ÷ 用电，不足时一轮会变慢（开轮时锁定）', 'Power available ÷ needed; a shortage slows the cycle (locked in when the cycle starts)')} />
        <ValueRow label={tr('薄膜库存', 'Film in stock')} text={formatMass(v.film.localKg + v.film.innerKg)} detail={tr(`运往内侧途中 ${formatMass(v.film.inTransitKg)}`, `On the way to the inner system ${formatMass(v.film.inTransitKg)}`)} />
      </ValueList>
      {p.beamUnlocked ? (
        <DraftSlider
          label={tr('从内侧送电', 'Beam power from the inner system')} value={p.beamW} min={0} max={Math.max(max, 1)} step={Math.max(1, max / 100)} format={(x) => formatPower(x)}
          toAction={(w) => ({ type: 'setBeamPower', w })}
          preview={(x) => (
            <p class="fineprint">{tr(<>送出 {formatPower(x)}，到小行星带约 {formatPower(x * p.beamEfficiency)}（效率 {formatPct(p.beamEfficiency)}）；这部分电 SPS 就少卖给地球。进行中的一轮锁着 {formatPower(p.beamLockedW)}，改了下一轮才生效。</>, <>Send {formatPower(x)}; about {formatPower(x * p.beamEfficiency)} arrives in the belt (efficiency {formatPct(p.beamEfficiency)}). SPS sells that much less to Earth. The running cycle is locked at {formatPower(p.beamLockedW)}; changes apply from the next one.</>)}</p>
          )}
          disabled={max <= 0}
        />
      ) : (
        <p class="fineprint">{tr('要先研究“太阳系骨干网”才能从内侧向小行星带送电。', 'Beaming power from the inner system to the belt requires “Solar system backbone” first.')}</p>
      )}
      {p.beamUnlocked && max <= 0 && <p class="fineprint">{tr('内侧还没有 SPS 发电可送。', 'No SPS generation in the inner system to beam yet.')}</p>}
    </>
  );
}

function DefectSection({ v }: { v: BeltView }) {
  const d = v.defect;
  return (
    <>
      <ValueList label={tr('缺陷', 'Defects')}>
        <ValueRow label={tr('带缺陷的工厂', 'Defective factories')} text={formatPct(d.share, { decimals: 1 })} tone={d.share >= d.alarm ? 'bad' : 'default'}
          detail={tr(`警戒线 ${formatPct(d.alarm)} · 失控线 ${formatPct(d.runaway)}；坏工厂照样复制，产出乘 ×${formatNumber(d.outputMult, 2)}`, `Alert line ${formatPct(d.alarm)} · runaway line ${formatPct(d.runaway)}; bad factories still copy themselves; output ×${formatNumber(d.outputMult, 2)}`)} />
        <ValueRow label={tr('警报', 'Alert')} text={DEFECT_ALARM_NAMES[d.alarmState]} tone={d.alarmState === 'open' ? 'bad' : 'default'} />
        {d.quarantineLeft > 0 && <ValueRow label={tr('隔离复检', 'Quarantine and recheck')} text={tr(`还有 ${d.quarantineLeft} 轮`, `${d.quarantineLeft} cycles left`)} detail={tr('强制全检，每轮结束修好一部分坏工厂', 'Full inspection is forced; each cycle repairs some of the bad factories')} />}
      </ValueList>
      <p class="fineprint">{tr('验证档越高新工厂越少带缺陷，但每轮越慢。超过警戒线会弹出处理决策：清除、隔离复检，或不管。', 'Higher verification means fewer new defects but slower cycles. Crossing the alert line brings a decision: purge, quarantine and recheck, or leave it.')}</p>
      <ValueList label={tr('小行星采矿条约', 'Asteroid mining treaty')}>
        <ValueRow label={tr('条约', 'Treaty')} text={TREATY_NAMES[v.treaty]}
          detail={v.treaty === 'signed' ? tr(`舰队至少“${VERIFY_NAMES[BELT_TREATY_MIN_VERIFY]}”`, `Fleet must use at least “${VERIFY_NAMES[BELT_TREATY_MIN_VERIFY]}”`) : v.treaty === 'refused' ? tr('验证档自己定', 'You choose the verification level') : tr('第一轮复制完成后各国会提出', 'Governments propose it after the first replication cycle')} />
      </ValueList>
    </>
  );
}

export function BeltSection({ v, now }: { v: BeltView; now: number }) {
  if (!v.open) return <p class="fineprint">{v.lockedReason}</p>;
  const f = v.fleet;
  const waitTone = v.wait === 'none' ? 'good' : 'warn';
  const minVerify = v.treaty === 'signed' ? BELT_TREATY_MIN_VERIFY : 0;
  const th = v.threshold;
  return (
    <div class="ds-body">
      <ValueList label={tr('小行星带舰队', 'Asteroid belt fleet')}>
        <ValueRow label={tr('状态', 'Status')} tone={waitTone} text={BELT_WAIT_NAMES[v.wait]} detail={v.waitText ?? (v.stallDays > 0 ? tr(`累计停摆 ${v.stallDays} 天`, `Stalled for ${v.stallDays} days in total`) : undefined)} />
        <ValueRow label={tr('舰队', 'Fleet')} text={formatMass(f.fleetKg)} detail={fleetLine(f.fleetKg, f.pendingKg, f.cyclesDone)} />
        <ValueRow label={tr('复制份额 / 验证', 'Copying share / verification')} text={`${formatPct(f.share)} · ${VERIFY_NAMES[f.verify]}`} detail={f.siteFresh ? tr('新址：第一轮要先铺开，慢一些', 'New site: the first cycle has to spread out and is slower') : undefined} />
        <ValueRow label={tr('缺陷', 'Defects')} text={formatPct(v.defect.share, { decimals: 1 })} tone={v.defect.share >= v.defect.alarm ? 'bad' : 'default'} />
        <ValueRow label={tr('芯片算力', 'Chip compute')} text={v.fab.done ? formatPower(v.chipsW) : tr('芯片厂没建成', 'Chip plant not built')} />
      </ValueList>
      <CycleCard fleet={f} current={v.current} next={v.next} />
      <p class="fineprint">{tr(<>基准用时（已知修正 = 1）的公开后验：{formatDaySpan(v.posterior.lo80Days, v.posterior.hi80Days)}，中位 {Math.round(v.posterior.medianDays)} 天，已观测 {v.posterior.n} 轮。</>, <>Public posterior for the base length (known multiplier 1): {formatDaySpan(v.posterior.lo80Days, v.posterior.hi80Days)}, median {Math.round(v.posterior.medianDays)} days, {v.posterior.n} cycles observed.</>)}</p>
      <div class="ds-gate">
        <ProgressBar label={tr('太空功率', 'Power in space')} value={v.progress.spacePower} valueText={`${formatPower(th.spacePowerW)} / ${formatPower(th.spacePowerTargetW)}`} />
        <ProgressBar label={tr('微型 Terafab', 'Micro-Terafab')} value={v.progress.fab} valueText={v.fab.done ? tr('已建成', 'Built') : `${formatMass(v.fab.progressKg)} / ${formatMass(v.fab.targetKg)}`} />
        <ProgressBar label={tr('不进口的天数', 'Days without imports')} value={v.progress.importFree} valueText={tr(`${th.importFreeDays} / ${th.importFreeTargetDays} 天`, `${th.importFreeDays} / ${th.importFreeTargetDays} days`)} />
      </div>
      <Disclosure summary={tr('舰队设置：复制份额与验证档', 'Fleet settings: copying share and verification')}>
        <FleetPlanControl fleetId="belt" fleet={f} minVerify={minVerify} quarantineLeft={v.defect.quarantineLeft} />
        <p class="fineprint">{tr(<>下一轮（按现在的设置）自主档 {v.next.autonomy}、验证档 {VERIFY_NAMES[v.next.verify]}，要从配套库存里扣 {formatMass(v.next.vitaminsKg)}。</>, <>Next cycle (current settings): autonomy {v.next.autonomy}, verification {VERIFY_NAMES[v.next.verify]}; uses {formatMass(v.next.vitaminsKg)} of parts from stock.</>)}</p>
      </Disclosure>
      <Disclosure summary={tr('种子与配套订单', 'Seeds and part orders')}><ShipSection v={v} now={now} /></Disclosure>
      <Disclosure summary={tr('产品去向', 'Where products go')}><SplitSection v={v} /></Disclosure>
      <Disclosure summary={tr('电力与送电', 'Power and beaming')}><PowerSection v={v} /></Disclosure>
      <Disclosure summary={tr('缺陷与条约', 'Defects and treaty')}><DefectSection v={v} /></Disclosure>
      {v.canLaunchSeeds ? null : <Hint tone="info">{tr('要先研究“自复制”才能向小行星带发种子。', 'Sending seeds to the asteroid belt requires “Self-replication” first.')}</Hint>}
      {v.wait === 'vitamins' && <Hint>{tr('舰队停在“等配套”：在“种子与配套订单”里下单，配套要走一整段航程才到。', 'The fleet has stopped, waiting for parts: order under “Seeds and part orders”. Parts take a full transfer to arrive.')}</Hint>}
    </div>
  );
}

export function beltChip(v: BeltView): { tone: 'neutral' | 'warn' | 'accent'; text: string } {
  if (!v.open) return { tone: 'neutral', text: tr('未开放', 'Not open') };
  if (v.wait !== 'none') return { tone: 'warn', text: BELT_WAIT_NAMES[v.wait] };
  return { tone: 'accent', text: v.fleet.cycle ? tr(`第 ${v.fleet.cycle.n} 轮`, `Cycle ${v.fleet.cycle.n}`) : tr('待开轮', 'Waiting to start a cycle') };
}
