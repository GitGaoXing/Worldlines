// BeltSection.tsx — 深空页签的“小行星带”一段（阶段四）：舰队与产出、后验卡、门槛、配套订单、种子、送电、产品去向、缺陷与条约。
// 只读 selectDeepSpace().belt（beltPublicView + 门槛进度）；预览走 previewBeltShipment；改动走行动。

import { Disclosure, ProgressBar } from '../../components/Basics';
import { BELT_TREATY_MIN_VERIFY } from '../../../data/balance';
import { previewBeltShipment, type BeltView } from '../../../sim/selectors';
import type { BeltRoute } from '../../../sim/belt';
import { formatGameDate } from '../../../sim/calendar';
import { formatNumber, formatPct, formatPower, formatUsd } from '../../format';
import { DraftSlider, Hint } from '../controls';
import { gameStore } from '../session';
import { ValueList, ValueRow } from '../ValueRow';
import { CycleCard, FleetPlanControl, ShipForm, SplitSliders, type ShipQuote, type SplitItem } from './parts';
import { BELT_WAIT_NAMES, DEFECT_ALARM_NAMES, TREATY_NAMES, VERIFY_NAMES, fleetLine, formatDaySpan, formatMass } from './text';
import { useState } from 'preact/hooks';
import { SegmentedControl } from '../../components/Segmented';

/** 发货表单的初始质量：种子 1000 kg（参考设计的起始舰队），配套 100 kg。界面呈现用，不是游戏性常数。 */
const START_SEED_KG = 1000;
const START_VITAMIN_KG = 100;

function RoutePick({ v, route, setRoute }: { v: BeltView; route: BeltRoute; setRoute: (r: BeltRoute) => void }) {
  return (
    <div class="ds-route">
      <SegmentedControl size="sm" label="航线" value={route} onChange={(r) => setRoute(r as BeltRoute)}
        options={v.routes.map((r) => ({ value: r.route, label: r.label }))} />
      <p class="fineprint">
        {v.routes.map((r) => `${r.label}：${r.transitDays} 天，占拖船 ×${formatNumber(r.tugMult, 2)}`).join('；')}。拖船排期还有 {Math.round(v.tug.backlogDays)} 天
        （上限 {v.tug.backlogMaxDays} 天），运力 {formatMass(v.tug.kgPerYear)}/年。
      </p>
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
      <h4 class="op__title">发种子</h4>
      <p class="fineprint">
        种子 {formatUsd(v.prices.seedUsdPerKg)}/kg；在途 {formatMass(v.seeds.inTransitKg)}（{v.seeds.batches} 批
        {v.seeds.nextArriveDay !== null ? `，最近一批 ${formatGameDate(v.seeds.nextArriveDay)} 到` : ''}），到了没开轮的 {formatMass(v.seeds.arrivedWaitingKg)}。
      </p>
      <ShipForm key={`seeds-${route}`} label="种子质量" buttonLabel="发射种子" startKg={START_SEED_KG} now={now} quote={quote('seeds')}
        toAction={(kg) => ({ type: 'launchBeltSeeds', kg, route })} />
      <h4 class="op__title">地球配套</h4>
      <p class="fineprint">
        芯片、轴承、传感器这类小行星带造不了的东西：库存 {formatMass(v.vitamins.stockKg)}，在途 {formatMass(v.vitamins.inTransitKg)}，
        {formatUsd(v.prices.vitaminUsdPerKg)}/kg。每 kg 新工厂要 {formatPct(v.vitamins.share, { decimals: 1 })}（起步 {formatPct(v.vitamins.shareStart, { decimals: 1 })}，
        成熟后降到 {formatPct(v.vitamins.shareMature, { decimals: 1 })}）；芯片厂建成后不再需要。过去 13 周动用 {formatMass(v.vitamins.windowKg)}。
      </p>
      <ValueList label="配套订单建议">
        <ValueRow label="库存加在途" text={formatMass(v.vitamins.plan.haveKg)} />
        <ValueRow label={`未来 ${Math.round(v.vitamins.plan.horizonDays)} 天要用`} text={`${formatMass(v.vitamins.plan.needMedianKg)} – ${formatMass(v.vitamins.plan.needHiKg)}`}
          detail="中位 – 80% 上沿（公开后验）" />
        <ValueRow label="建议下单" text={`${formatMass(v.vitamins.plan.orderMedianKg)} – ${formatMass(v.vitamins.plan.orderHiKg)}`}
          tone={v.vitamins.plan.orderHiKg > 0 ? 'warn' : 'default'} detail="配套要走一整段航程，下少了舰队停在“等配套”" />
      </ValueList>
      <ShipForm key={`vit-${route}`} label="配套质量" buttonLabel="订配套" startKg={Math.max(START_VITAMIN_KG, v.vitamins.plan.orderMedianKg)} now={now}
        quote={quote('vitamins')} toAction={(kg) => ({ type: 'orderVitamins', kg, route })} />
    </>
  );
}

function SplitSection({ v }: { v: BeltView }) {
  const sp = v.split;
  const items: SplitItem[] = [
    { key: 'fab', label: '建微型 Terafab', value: sp.fab, lockedReason: !v.fab.unlocked ? '要先研究“微型 Terafab 网络”' : v.fab.done ? '已经建成，不用再分' : null },
    { key: 'local', label: '就地铺薄膜（小行星带发电）', value: sp.local, lockedReason: null },
    { key: 'inner', label: '运回内侧发电', value: sp.inner, lockedReason: null },
    { key: 'chips', label: '造芯片（算力）', value: sp.chips, lockedReason: !v.fab.done ? '要等微型 Terafab 建成' : null },
    { key: 'mercurySeeds', label: '水星种子', value: sp.mercurySeeds, lockedReason: !v.mercurySeedsUnlocked ? '要先研究“行星级采掘”' : null },
  ];
  const detail = (key: string): string | null => {
    switch (key) {
      case 'local': return `每 kg 发 ${formatPower(v.power.filmWPerKgBelt)}（2.7 AU 光照弱）`;
      case 'inner': return `每 kg 发 ${formatPower(v.power.filmWPerKgInner)}，但要先运回去`;
      case 'chips': return `每 kg 约 ${formatPower(v.chipWPerKg)} 算力`;
      default: return null;
    }
  };
  return (
    <>
      <SplitSliders label="产品去向" items={items}
        toAction={(a) => ({ type: 'setBeltSplit', fab: a[0], local: a[1], inner: a[2], chips: a[3], mercurySeeds: a[4] })}
        detail={(key) => { const t = detail(key); return t ? <span class="fineprint">{t}</span> : null; }} />
      <p class="fineprint">就地放马上发电；运回内侧每 kg 发电多得多，但要多等一段航程。分给芯片厂的产品累计到 {formatMass(v.fab.targetKg)} 就建成（现在 {formatMass(v.fab.progressKg)}）。</p>
    </>
  );
}

function PowerSection({ v }: { v: BeltView }) {
  const p = v.power;
  const max = Math.max(p.spsGenerationW, p.beamW);
  return (
    <>
      <ValueList label="小行星带的电">
        <ValueRow label="发电（就地 + 内侧薄膜）" text={formatPower(p.generationW)} detail={`就地 ${formatPower(p.localW)} · 内侧 ${formatPower(p.innerW)}`} />
        <ValueRow label="舰队用电" text={formatPower(p.needW)} detail={`每 kg ${formatPower(p.wPerKg)}`} />
        <ValueRow label="送电系数" text={formatPct(p.powerFactor)} tone={p.powerFactor < 1 ? 'warn' : 'good'}
          detail="可用电 ÷ 用电，不足时一轮会变慢（开轮时锁定）" />
        <ValueRow label="薄膜库存" text={formatMass(v.film.localKg + v.film.innerKg)} detail={`运往内侧途中 ${formatMass(v.film.inTransitKg)}`} />
      </ValueList>
      {p.beamUnlocked ? (
        <DraftSlider
          label="从内侧送电" value={p.beamW} min={0} max={Math.max(max, 1)} step={Math.max(1, max / 100)} format={(x) => formatPower(x)}
          toAction={(w) => ({ type: 'setBeamPower', w })}
          preview={(x) => (
            <p class="fineprint">
              送出 {formatPower(x)}，到小行星带约 {formatPower(x * p.beamEfficiency)}（效率 {formatPct(p.beamEfficiency)}）；这部分电 SPS 就少卖给地球。
              进行中的一轮锁着 {formatPower(p.beamLockedW)}，改了下一轮才生效。
            </p>
          )}
          disabled={max <= 0}
        />
      ) : (
        <p class="fineprint">要先研究“太阳系骨干网”才能从内侧向小行星带送电。</p>
      )}
      {p.beamUnlocked && max <= 0 && <p class="fineprint">内侧还没有 SPS 发电可送。</p>}
    </>
  );
}

function DefectSection({ v }: { v: BeltView }) {
  const d = v.defect;
  return (
    <>
      <ValueList label="缺陷">
        <ValueRow label="带缺陷的工厂" text={formatPct(d.share, { decimals: 1 })} tone={d.share >= d.alarm ? 'bad' : 'default'}
          detail={`警戒线 ${formatPct(d.alarm)} · 失控线 ${formatPct(d.runaway)}；坏工厂照样复制，产出乘 ×${formatNumber(d.outputMult, 2)}`} />
        <ValueRow label="警报" text={DEFECT_ALARM_NAMES[d.alarmState]} tone={d.alarmState === 'open' ? 'bad' : 'default'} />
        {d.quarantineLeft > 0 && <ValueRow label="隔离复检" text={`还有 ${d.quarantineLeft} 轮`} detail="强制全检，每轮结束修好一部分坏工厂" />}
      </ValueList>
      <p class="fineprint">验证档越高新工厂越少带缺陷，但每轮越慢。超过警戒线会弹出处理决策：清除、隔离复检，或不管。</p>
      <ValueList label="小行星采矿条约">
        <ValueRow label="条约" text={TREATY_NAMES[v.treaty]}
          detail={v.treaty === 'signed' ? `舰队至少“${VERIFY_NAMES[BELT_TREATY_MIN_VERIFY]}”` : v.treaty === 'refused' ? '验证档自己定' : '第一轮复制完成后各国会提出'} />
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
      <ValueList label="小行星带舰队">
        <ValueRow label="状态" tone={waitTone} text={BELT_WAIT_NAMES[v.wait]} detail={v.waitText ?? (v.stallDays > 0 ? `累计停摆 ${v.stallDays} 天` : undefined)} />
        <ValueRow label="舰队" text={formatMass(f.fleetKg)} detail={fleetLine(f.fleetKg, f.pendingKg, f.cyclesDone)} />
        <ValueRow label="复制份额 / 验证" text={`${formatPct(f.share)} · ${VERIFY_NAMES[f.verify]}`} detail={f.siteFresh ? '新址：第一轮要先铺开，慢一些' : undefined} />
        <ValueRow label="缺陷" text={formatPct(v.defect.share, { decimals: 1 })} tone={v.defect.share >= v.defect.alarm ? 'bad' : 'default'} />
        <ValueRow label="芯片算力" text={v.fab.done ? formatPower(v.chipsW) : '芯片厂没建成'} />
      </ValueList>
      <CycleCard fleet={f} current={v.current} next={v.next} />
      <p class="fineprint">基准用时（已知修正 = 1）的公开后验：{formatDaySpan(v.posterior.lo80Days, v.posterior.hi80Days)}，中位 {Math.round(v.posterior.medianDays)} 天，已观测 {v.posterior.n} 轮。</p>
      <div class="ds-gate">
        <ProgressBar label="太空功率" value={v.progress.spacePower} valueText={`${formatPower(th.spacePowerW)} / ${formatPower(th.spacePowerTargetW)}`} />
        <ProgressBar label="微型 Terafab" value={v.progress.fab} valueText={v.fab.done ? '已建成' : `${formatMass(v.fab.progressKg)} / ${formatMass(v.fab.targetKg)}`} />
        <ProgressBar label="不进口的天数" value={v.progress.importFree} valueText={`${th.importFreeDays} / ${th.importFreeTargetDays} 天`} />
      </div>
      <Disclosure summary="舰队设置：复制份额与验证档">
        <FleetPlanControl fleetId="belt" fleet={f} minVerify={minVerify} quarantineLeft={v.defect.quarantineLeft} />
        <p class="fineprint">下一轮（按现在的设置）自主档 {v.next.autonomy}、验证档 {VERIFY_NAMES[v.next.verify]}，要从配套库存里扣 {formatMass(v.next.vitaminsKg)}。</p>
      </Disclosure>
      <Disclosure summary="种子与配套订单"><ShipSection v={v} now={now} /></Disclosure>
      <Disclosure summary="产品去向"><SplitSection v={v} /></Disclosure>
      <Disclosure summary="电力与送电"><PowerSection v={v} /></Disclosure>
      <Disclosure summary="缺陷与条约"><DefectSection v={v} /></Disclosure>
      {v.canLaunchSeeds ? null : <Hint tone="info">要先研究“自复制”才能向小行星带发种子。</Hint>}
      {v.wait === 'vitamins' && <Hint>舰队停在“等配套”：在“种子与配套订单”里下单，配套要走一整段航程才到。</Hint>}
    </div>
  );
}

export function beltChip(v: BeltView): { tone: 'neutral' | 'warn' | 'accent'; text: string } {
  if (!v.open) return { tone: 'neutral', text: '未开放' };
  if (v.wait !== 'none') return { tone: 'warn', text: BELT_WAIT_NAMES[v.wait] };
  return { tone: 'accent', text: v.fleet.cycle ? `第 ${v.fleet.cycle.n} 轮` : '待开轮' };
}
