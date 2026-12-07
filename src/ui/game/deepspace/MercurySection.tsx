// MercurySection.tsx — 深空页签的“水星与戴森群”一段（阶段五）：舰队与产出、后验卡、水星种子、产品去向（采集面 / 计算环 / 计算层）、
// 协调与碰撞、耀斑与收拢、散热与物质、水星的采空进度、舆论。只读 selectDeepSpace().mercury（swarmPublicView）。

import { Disclosure, ProgressBar } from '../../components/Basics';
import { SegmentedControl } from '../../components/Segmented';
import { MERCURY_OUTCRY_MIN_VERIFY, SWARM_COLLISION_ALERT } from '../../../data/balance';
import type { SwarmPublicView } from '../../../sim/selectors';
import { formatGameDate } from '../../../sim/calendar';
import { formatNumber, formatPct, formatPower, formatUsd } from '../../format';
import { ActionError, useAction } from '../ActionButton';
import { Hint } from '../controls';
import { ValueList, ValueRow } from '../ValueRow';
import { CycleCard, FleetPlanControl, ShipForm, SplitSliders, type SplitItem } from './parts';
import {
  COLLISION_ALARM_NAMES, OUTCRY_NAMES, STORM_NAMES, SWARM_WAIT_NAMES, VERIFY_NAMES, fleetLine, formatArea, formatDaySpan, formatMass,
} from './text';

/** 水星种子表单的初始质量，kg（界面呈现，不是游戏性常数）。 */
const START_MERCURY_SEED_KG = 1000;

function SeedsSection({ v, now }: { v: SwarmPublicView; now: number }) {
  return (
    <>
      <p class="fineprint">
        水星种子有两个来源：从内侧（1 AU）现造现发，{formatUsd(v.innerSeedUsdPerKg)}/kg，约 {v.innerTransitDays} 天到；或在小行星带的“产品去向”里分一份“水星种子”，约 {v.beltTransitDays} 天到。
        在途 {formatMass(v.seedsInTransitKg)}（{v.seeds.length} 批）。
      </p>
      {v.seeds.length > 0 && (
        <ul class="plain-list">
          {v.seeds.map((x) => <li class="num">{formatMass(x.kg)}（{x.from === 'inner' ? '内侧' : '小行星带'}）· {formatGameDate(x.arriveDay)} 到 · 还有 {x.daysLeft} 天</li>)}
        </ul>
      )}
      {v.seedsAvailable ? (
        <ShipForm label="从内侧发的水星种子" buttonLabel="发射水星种子" startKg={START_MERCURY_SEED_KG} now={now}
          quote={(kg) => ({ costUsd: kg * v.innerSeedUsdPerKg, arriveDay: now + v.innerTransitDays, maxKg: null, blocked: null })}
          toAction={(kg) => ({ type: 'launchMercurySeeds', kg, from: 'inner' })} />
      ) : (
        <p class="fineprint">要先研究“行星级采掘”才能向水星发种子。</p>
      )}
    </>
  );
}

function SplitSection({ v }: { v: SwarmPublicView }) {
  const sp = v.split;
  const items: SplitItem[] = [
    { key: 'collectors', label: '采集面（截获阳光）', value: sp.collectors, lockedReason: null },
    { key: 'compute', label: '计算环（直接算力）', value: sp.compute, lockedReason: null },
    { key: 'layers', label: '计算层（套娃脑）', value: sp.layers, lockedReason: !v.layersOpen ? '计算层要到阶段六才能造' : null },
  ];
  return (
    <>
      <SplitSliders label="水星产品去向" items={items} toAction={(a) => ({ type: 'setSwarmSplit', collectors: a[0], compute: a[1], layers: a[2] })} />
      <p class="fineprint">没分出去的产品继续留在舰队里复制。采集面越大截获的阳光越多，但越挤、碰撞越多；阶段五的门槛看截获的太阳功率。</p>
    </>
  );
}

function StormSection({ v }: { v: SwarmPublicView }) {
  const act = useAction();
  return (
    <>
      <ValueList label="耀斑">
        <ValueRow label="水星轨道的耀斑" text={`${formatNumber(v.flaresPerYear, 3)} 次/年`} detail={`约为地球轨道的 ${formatNumber(v.flareRatioToEarth, 3)} 倍；已遇到 ${v.flares} 次`} />
        <ValueRow label="收拢中" text={v.stowedDaysLeft > 0 ? `还要 ${v.stowedDaysLeft} 天` : '没有'} />
        <ValueRow label="已损失（耀斑）" text={formatMass(v.losses.flareKg)} />
      </ValueList>
      <div class="ds-plan__verify">
        <span class="ds-plan__label">耀斑来时</span>
        <SegmentedControl size="sm" label="耀斑的处理方式" value={v.stormPolicy}
          options={[{ value: 'stow', label: STORM_NAMES.stow }, { value: 'ride', label: STORM_NAMES.ride }]}
          onChange={(p) => act.run({ type: 'setStormPolicy', policy: p as 'stow' | 'ride' })} />
        <p class="fineprint">收拢：停产几天，不损失；硬扛：照常产出，按比例损失质量。</p>
      </div>
      {act.error && <ActionError message={act.error} />}
    </>
  );
}

function CollectSection({ v }: { v: SwarmPublicView }) {
  const lossAlert = v.collisionLossPerYear >= SWARM_COLLISION_ALERT;
  return (
    <>
      <ValueList label="采集面与截获">
        <ValueRow label="采集面" text={formatArea(v.areaM2)} detail={`质量 ${formatMass(v.collectorKg)}`} />
        <ValueRow label="覆盖率" text={formatPct(v.coverage, { decimals: 3 })} detail={`光学厚度 τ = ${formatNumber(v.opticalDepth, 3)}`} />
        <ValueRow label="截获功率" text={formatPower(v.capturedW)} detail={`电功率 ${formatPower(v.generationW)} · 遮挡损失 ${formatPct(v.shadeLoss, { decimals: 1 })}`} />
        <ValueRow label="计算环" text={formatPower(v.computeW)} detail={`质量 ${formatMass(v.computeKg)}`} />
        <ValueRow label="Grok 协调" text={formatPct(v.coordination)} detail="协调越高碰撞越少" />
        <ValueRow label="碰撞损失" tone={lossAlert ? 'bad' : 'default'} text={`${formatPct(v.collisionLossPerYear, { decimals: 1 })}/年`}
          detail={`每个元件一年撞 ${formatNumber(v.collisionsPerElementPerYear, 3)} 次 · 警戒线 ${formatPct(SWARM_COLLISION_ALERT)}`} />
        <ValueRow label="碰撞警报" text={COLLISION_ALARM_NAMES[v.collisionAlarm]} tone={v.collisionAlarm === 'open' ? 'bad' : 'default'} />
        {v.reorderDaysLeft > 0 && <ValueRow label="停投重排" text={`还要 ${v.reorderDaysLeft} 天`} detail="重排期间新产品不投进采集面" />}
      </ValueList>
      <p class="fineprint">碰撞损失过了警戒线会弹出决策：停投重排（一段时间不增面积，损失降下来）或接受损失。</p>
    </>
  );
}

function MatterSection({ v }: { v: SwarmPublicView }) {
  return (
    <>
      <ProgressBar label="水星已采" value={v.minedKg / Math.max(1, v.minableKg)} valueText={`${formatMass(v.minedKg)} / ${formatMass(v.minableKg)}`}
        tone={v.matterMult > 1.2 ? 'warn' : 'accent'} />
      <ValueList label="水星与物质">
        <ValueRow label="已采占水星质量" text={formatPct(v.minedShareOfMercury, { decimals: 1 })} detail={v.coreStarted ? '已经越过幔，在拆铁核' : `幔与壳约 ${formatMass(v.mantleKg)}`} />
        <ValueRow label="物质倍数" text={`×${formatNumber(v.matterMult, 3)}`} tone={v.matterMult > 1.5 ? 'warn' : 'default'} detail="下一轮因水星枯竭而变慢的倍数（≥ 1）" />
        <ValueRow label="散热倍数" text={`×${formatNumber(v.heatMult, 3)}`} detail="下一轮因散热而变慢的倍数（≥ 1）" />
        <ValueRow label="水星舆论" text={OUTCRY_NAMES[v.outcry]}
          detail={v.outcry === 'conceded' ? `舰队至少“${VERIFY_NAMES[MERCURY_OUTCRY_MIN_VERIFY]}”` : '采到一定程度天文学界会提出抗议'} tone={v.outcry === 'open' ? 'warn' : 'default'} />
      </ValueList>
      <ValueList label="累计账">
        <ValueRow label="种子" text={formatMass(v.ledger.seedKg)} />
        <ValueRow label="产品" text={formatMass(v.ledger.productKg)} />
        <ValueRow label="损失" text={formatMass(v.ledger.lostKg)} detail={`碰撞 ${formatMass(v.losses.collisionKg)} · 耀斑 ${formatMass(v.losses.flareKg)} · 回收 ${formatMass(v.losses.recycleKg)} · 报废 ${formatMass(v.losses.scrapKg)}`} />
      </ValueList>
    </>
  );
}

export function MercurySection({ v, now, phase, posterior }: {
  v: SwarmPublicView;
  now: number;
  phase: number;
  posterior: { n: number; medianDays: number; lo80Days: number; hi80Days: number };
}) {
  const f = v.fleet;
  const early = phase < 5;
  const minVerify = v.outcry === 'conceded' ? MERCURY_OUTCRY_MIN_VERIFY : 0;
  return (
    <div class="ds-body">
      {early && <Hint tone="info">水星的舰队要到阶段五才开放；阶段四可以先从小行星带的产品里分“水星种子”、或从内侧发种子，等阶段五一到就能开轮。</Hint>}
      <ValueList label="水星舰队">
        <ValueRow label="状态" text={SWARM_WAIT_NAMES[v.wait]} tone={v.wait === 'none' ? 'good' : 'warn'} detail={v.waitText ?? undefined} />
        <ValueRow label="舰队" text={formatMass(f.fleetKg)} detail={fleetLine(f.fleetKg, f.pendingKg, f.cyclesDone)} />
        <ValueRow label="复制份额 / 验证" text={`${formatPct(f.share)} · ${VERIFY_NAMES[f.verify]}`} detail={f.siteFresh ? '新址：第一轮要先铺开，慢一些' : undefined} />
        <ValueRow label="缺陷" text={formatPct(f.defectShare, { decimals: 1 })} />
      </ValueList>
      <CycleCard fleet={f} current={v.current} next={v.next} />
      {v.next !== null && (
        <p class="fineprint">
          下一轮的已知修正拆开：{Object.entries(v.next.parts).filter(([, x]) => x > 1.0005).map(([k, x]) => `${PART_NAMES[k] ?? k} ×${formatNumber(x, 3)}`).join('、') || '都是 ×1'}。
        </p>
      )}
      <p class="fineprint">基准用时的公开后验：{formatDaySpan(posterior.lo80Days, posterior.hi80Days)}，中位 {Math.round(posterior.medianDays)} 天，已观测 {posterior.n} 轮。</p>
      <ProgressBar label="阶段五门槛：截获的太阳功率" value={Math.min(1, v.gateProgress)} valueText={`${formatPower(v.capturedW)} / ${formatPower(v.gateW)}`} />
      <Disclosure summary="舰队设置：复制份额与验证档">
        <FleetPlanControl fleetId="mercury" fleet={f} minVerify={minVerify} />
      </Disclosure>
      <Disclosure summary="水星种子"><SeedsSection v={v} now={now} /></Disclosure>
      <Disclosure summary="产品去向"><SplitSection v={v} /></Disclosure>
      <Disclosure summary="采集面、协调与碰撞"><CollectSection v={v} /></Disclosure>
      <Disclosure summary="耀斑与收拢"><StormSection v={v} /></Disclosure>
      <Disclosure summary="水星物质、散热与舆论"><MatterSection v={v} /></Disclosure>
    </div>
  );
}

/** 已知修正各项的叫法（replication.KNOWN_MULT_PARTS）。 */
const PART_NAMES: Readonly<Record<string, string>> = {
  autonomy: '自主档', verify: '验证', power: '电力', site: '新址', heat: '散热', matter: '物质',
};
