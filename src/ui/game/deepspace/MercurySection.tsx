// MercurySection.tsx — 深空页签的“水星与戴森群”一段（阶段五）：舰队与产出、后验卡、水星种子、产品去向（采集面 / 计算环 / 计算层）、
// 协调与碰撞、耀斑与收拢、散热与物质、水星的采空进度、舆论。只读 selectDeepSpace().mercury（swarmPublicView）。

import { Disclosure, ProgressBar } from '../../components/Basics';
import { SegmentedControl } from '../../components/Segmented';
import { MERCURY_OUTCRY_MIN_VERIFY, SWARM_COLLISION_ALERT } from '../../../data/balance';
import type { SwarmPublicView } from '../../../sim/selectors';
import { formatNumber, formatPct, formatPower, formatUsd } from '../../format';
import { ActionError, useAction } from '../ActionButton';
import { Hint } from '../controls';
import { ValueList, ValueRow } from '../ValueRow';
import { CycleCard, FleetPlanControl, ShipForm, SplitSliders, type SplitItem } from './parts';
import {
  COLLISION_ALARM_NAMES, OUTCRY_NAMES, STORM_NAMES, SWARM_WAIT_NAMES, VERIFY_NAMES, fleetLine, formatArea, formatDaySpan, formatMass,
} from './text';
import { t as tr } from '../../i18n/lang';
import { formatGameDate } from '../../i18n/simText';

/** 水星种子表单的初始质量，kg（界面呈现，不是游戏性常数）。 */
const START_MERCURY_SEED_KG = 1000;

function SeedsSection({ v, now }: { v: SwarmPublicView; now: number }) {
  return (
    <>
      <p class="fineprint">{tr(<>水星种子有两个来源：从内侧（1 AU）现造现发，{formatUsd(v.innerSeedUsdPerKg)}/kg，约 {v.innerTransitDays} 天到；或在小行星带的“产品去向”里分一份“水星种子”，约 {v.beltTransitDays} 天到。在途 {formatMass(v.seedsInTransitKg)}（{v.seeds.length} 批）。</>, <>Mercury seeds have two sources: made and sent from the inner system (1 AU) at {formatUsd(v.innerSeedUsdPerKg)}/kg, arriving in about {v.innerTransitDays} days; or a “Mercury seeds” share under “Where products go” in the asteroid belt, arriving in about {v.beltTransitDays} days. On the way {formatMass(v.seedsInTransitKg)} ({v.seeds.length} batches).</>)}</p>
      {v.seeds.length > 0 && (
        <ul class="plain-list">
          {v.seeds.map((x) => <li class="num">{tr(<>{formatMass(x.kg)}（{x.from === 'inner' ? tr('内侧', 'inner system') : tr('小行星带', 'asteroid belt')}）· {formatGameDate(x.arriveDay)} 到 · 还有 {x.daysLeft} 天</>, <>{formatMass(x.kg)} ({x.from === 'inner' ? tr('内侧', 'inner system') : tr('小行星带', 'asteroid belt')}) · arrives {formatGameDate(x.arriveDay)} · {x.daysLeft} days left</>)}</li>)}
        </ul>
      )}
      {v.seedsAvailable ? (
        <ShipForm label={tr('从内侧发的水星种子', 'Mercury seeds from the inner system')} buttonLabel={tr('发射水星种子', 'Launch Mercury seeds')} startKg={START_MERCURY_SEED_KG} now={now}
          quote={(kg) => ({ costUsd: kg * v.innerSeedUsdPerKg, arriveDay: now + v.innerTransitDays, maxKg: null, blocked: null })}
          toAction={(kg) => ({ type: 'launchMercurySeeds', kg, from: 'inner' })} />
      ) : (
        <p class="fineprint">{tr('要先研究“行星级采掘”才能向水星发种子。', 'Sending seeds to Mercury requires “Planet-scale mining” first.')}</p>
      )}
    </>
  );
}

function SplitSection({ v }: { v: SwarmPublicView }) {
  const sp = v.split;
  const items: SplitItem[] = [
    { key: 'collectors', label: tr('采集面（截获阳光）', 'Collectors (capture sunlight)'), value: sp.collectors, lockedReason: null },
    { key: 'compute', label: tr('计算环（直接算力）', 'Compute ring (direct compute)'), value: sp.compute, lockedReason: null },
    { key: 'layers', label: tr('计算层（套娃脑）', 'Compute layers (Matrioshka brain)'), value: sp.layers, lockedReason: !v.layersOpen ? tr('计算层要到阶段六才能造', 'Compute layers can only be built from phase six') : null },
  ];
  return (
    <>
      <SplitSliders label={tr('水星产品去向', 'Where Mercury’s products go')} items={items} toAction={(a) => ({ type: 'setSwarmSplit', collectors: a[0], compute: a[1], layers: a[2] })} />
      <p class="fineprint">{tr('没分出去的产品继续留在舰队里复制。采集面越大截获的阳光越多，但越挤、碰撞越多；阶段五的门槛看截获的太阳功率。', 'Products you do not assign stay in the fleet and keep copying. More collectors capture more sunlight but crowd the orbits and collide more. The phase five threshold counts captured solar power.')}</p>
    </>
  );
}

function StormSection({ v }: { v: SwarmPublicView }) {
  const act = useAction();
  return (
    <>
      <ValueList label={tr('耀斑', 'Flares')}>
        <ValueRow label={tr('水星轨道的耀斑', 'Flares at Mercury’s orbit')} text={tr(`${formatNumber(v.flaresPerYear, 3)} 次/年`, `${formatNumber(v.flaresPerYear, 3)} flights/yr`)} detail={tr(`约为地球轨道的 ${formatNumber(v.flareRatioToEarth, 3)} 倍；已遇到 ${v.flares} 次`, `About ${formatNumber(v.flareRatioToEarth, 3)}× as many as at Earth’s orbit; ${v.flares} so far`)} />
        <ValueRow label={tr('收拢中', 'Stowed')} text={v.stowedDaysLeft > 0 ? tr(`还要 ${v.stowedDaysLeft} 天`, `${v.stowedDaysLeft} more days`) : tr('没有', 'None')} />
        <ValueRow label={tr('已损失（耀斑）', 'Lost (flares)')} text={formatMass(v.losses.flareKg)} />
      </ValueList>
      <div class="ds-plan__verify">
        <span class="ds-plan__label">{tr('耀斑来时', 'When a flare comes')}</span>
        <SegmentedControl size="sm" label={tr('耀斑的处理方式', 'How to handle flares')} value={v.stormPolicy}
          options={[{ value: 'stow', label: STORM_NAMES.stow }, { value: 'ride', label: STORM_NAMES.ride }]}
          onChange={(p) => act.run({ type: 'setStormPolicy', policy: p as 'stow' | 'ride' })} />
        <p class="fineprint">{tr('收拢：停产几天，不损失；硬扛：照常产出，按比例损失质量。', 'Stow: production stops for a few days, nothing is lost. Ride it out: production continues and a share of the mass is lost.')}</p>
      </div>
      {act.error && <ActionError message={act.error} />}
    </>
  );
}

function CollectSection({ v }: { v: SwarmPublicView }) {
  const lossAlert = v.collisionLossPerYear >= SWARM_COLLISION_ALERT;
  return (
    <>
      <ValueList label={tr('采集面与截获', 'Collectors and capture')}>
        <ValueRow label={tr('采集面', 'Collectors')} text={formatArea(v.areaM2)} detail={tr(`质量 ${formatMass(v.collectorKg)}`, `Mass ${formatMass(v.collectorKg)}`)} />
        <ValueRow label={tr('覆盖率', 'Coverage')} text={formatPct(v.coverage, { decimals: 3 })} detail={tr(`光学厚度 τ = ${formatNumber(v.opticalDepth, 3)}`, `Optical depth τ = ${formatNumber(v.opticalDepth, 3)}`)} />
        <ValueRow label={tr('截获功率', 'Power captured')} text={formatPower(v.capturedW)} detail={tr(`电功率 ${formatPower(v.generationW)} · 遮挡损失 ${formatPct(v.shadeLoss, { decimals: 1 })}`, `Electric power ${formatPower(v.generationW)} · shading loss ${formatPct(v.shadeLoss, { decimals: 1 })}`)} />
        <ValueRow label={tr('计算环', 'Compute ring')} text={formatPower(v.computeW)} detail={tr(`质量 ${formatMass(v.computeKg)}`, `Mass ${formatMass(v.computeKg)}`)} />
        <ValueRow label={tr('Grok 协调', 'Coordination by Grok')} text={formatPct(v.coordination)} detail={tr('协调越高碰撞越少', 'Better coordination means fewer collisions')} />
        <ValueRow label={tr('碰撞损失', 'Collision loss')} tone={lossAlert ? 'bad' : 'default'} text={tr(`${formatPct(v.collisionLossPerYear, { decimals: 1 })}/年`, `${formatPct(v.collisionLossPerYear, { decimals: 1 })}/yr`)}
          detail={tr(`每个元件一年撞 ${formatNumber(v.collisionsPerElementPerYear, 3)} 次 · 警戒线 ${formatPct(SWARM_COLLISION_ALERT)}`, `${formatNumber(v.collisionsPerElementPerYear, 3)} hits per element a year · alert line ${formatPct(SWARM_COLLISION_ALERT)}`)} />
        <ValueRow label={tr('碰撞警报', 'Collision alert')} text={COLLISION_ALARM_NAMES[v.collisionAlarm]} tone={v.collisionAlarm === 'open' ? 'bad' : 'default'} />
        {v.reorderDaysLeft > 0 && <ValueRow label={tr('停投重排', 'Paused to re-space')} text={tr(`还要 ${v.reorderDaysLeft} 天`, `${v.reorderDaysLeft} more days`)} detail={tr('重排期间新产品不投进采集面', 'New products do not go to collectors while re-spacing')} />}
      </ValueList>
      <p class="fineprint">{tr('碰撞损失过了警戒线会弹出决策：停投重排（一段时间不增面积，损失降下来）或接受损失。', 'When collision loss passes the alert line, a decision appears: pause and re-space (no growth for a while, lower loss) or accept the loss.')}</p>
    </>
  );
}

function MatterSection({ v }: { v: SwarmPublicView }) {
  return (
    <>
      <ProgressBar label={tr('水星已采', 'Mercury mined')} value={v.minedKg / Math.max(1, v.minableKg)} valueText={`${formatMass(v.minedKg)} / ${formatMass(v.minableKg)}`}
        tone={v.matterMult > 1.2 ? 'warn' : 'accent'} />
      <ValueList label={tr('水星与物质', 'Mercury and matter')}>
        <ValueRow label={tr('已采占水星质量', 'Share of Mercury’s mass mined')} text={formatPct(v.minedShareOfMercury, { decimals: 1 })} detail={v.coreStarted ? tr('已经越过幔，在拆铁核', 'Past the mantle; the iron core is being taken apart') : tr(`幔与壳约 ${formatMass(v.mantleKg)}`, `Mantle and crust are about ${formatMass(v.mantleKg)}`)} />
        <ValueRow label={tr('物质倍数', 'Matter multiplier')} text={`×${formatNumber(v.matterMult, 3)}`} tone={v.matterMult > 1.5 ? 'warn' : 'default'} detail={tr('下一轮因水星枯竭而变慢的倍数（≥ 1）', 'How much Mercury’s depletion slows the next cycle (≥ 1)')} />
        <ValueRow label={tr('散热倍数', 'Heat multiplier')} text={`×${formatNumber(v.heatMult, 3)}`} detail={tr('下一轮因散热而变慢的倍数（≥ 1）', 'How much heat rejection slows the next cycle (≥ 1)')} />
        <ValueRow label={tr('水星舆论', 'Public opinion on Mercury')} text={OUTCRY_NAMES[v.outcry]}
          detail={v.outcry === 'conceded' ? tr(`舰队至少“${VERIFY_NAMES[MERCURY_OUTCRY_MIN_VERIFY]}”`, `Fleet must use at least “${VERIFY_NAMES[MERCURY_OUTCRY_MIN_VERIFY]}”`) : tr('采到一定程度天文学界会提出抗议', 'Astronomers will protest once enough has been mined')} tone={v.outcry === 'open' ? 'warn' : 'default'} />
      </ValueList>
      <ValueList label={tr('累计账', 'Running totals')}>
        <ValueRow label={tr('种子', 'Seeds')} text={formatMass(v.ledger.seedKg)} />
        <ValueRow label={tr('产品', 'Products')} text={formatMass(v.ledger.productKg)} />
        <ValueRow label={tr('损失', 'Losses')} text={formatMass(v.ledger.lostKg)} detail={tr(`碰撞 ${formatMass(v.losses.collisionKg)} · 耀斑 ${formatMass(v.losses.flareKg)} · 回收 ${formatMass(v.losses.recycleKg)} · 报废 ${formatMass(v.losses.scrapKg)}`, `Collisions ${formatMass(v.losses.collisionKg)} · flares ${formatMass(v.losses.flareKg)} · recycled ${formatMass(v.losses.recycleKg)} · scrapped ${formatMass(v.losses.scrapKg)}`)} />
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
      {early && <Hint tone="info">{tr('水星的舰队要到阶段五才开放；阶段四可以先从小行星带的产品里分“水星种子”、或从内侧发种子，等阶段五一到就能开轮。', 'The Mercury fleet opens in phase five. In phase four you can already assign “Mercury seeds” from the belt’s products or send seeds from the inner system, ready to start the moment phase five begins.')}</Hint>}
      <ValueList label={tr('水星舰队', 'Mercury fleet')}>
        <ValueRow label={tr('状态', 'Status')} text={SWARM_WAIT_NAMES[v.wait]} tone={v.wait === 'none' ? 'good' : 'warn'} detail={v.waitText ?? undefined} />
        <ValueRow label={tr('舰队', 'Fleet')} text={formatMass(f.fleetKg)} detail={fleetLine(f.fleetKg, f.pendingKg, f.cyclesDone)} />
        <ValueRow label={tr('复制份额 / 验证', 'Copying share / verification')} text={`${formatPct(f.share)} · ${VERIFY_NAMES[f.verify]}`} detail={f.siteFresh ? tr('新址：第一轮要先铺开，慢一些', 'New site: the first cycle has to spread out and is slower') : undefined} />
        <ValueRow label={tr('缺陷', 'Defects')} text={formatPct(f.defectShare, { decimals: 1 })} />
      </ValueList>
      <CycleCard fleet={f} current={v.current} next={v.next} />
      {v.next !== null && (
        <p class="fineprint">{tr(<>下一轮的已知修正拆开：{Object.entries(v.next.parts).filter(([, x]) => x > 1.0005).map(([k, x]) => `${PART_NAMES[k] ?? k} ×${formatNumber(x, 3)}`).join(tr('、', ', ')) || tr('都是 ×1', 'all ×1')}。</>, <>Known multiplier of the next cycle, by factor: {Object.entries(v.next.parts).filter(([, x]) => x > 1.0005).map(([k, x]) => `${PART_NAMES[k] ?? k} ×${formatNumber(x, 3)}`).join(tr('、', ', ')) || tr('都是 ×1', 'all ×1')}.</>)}</p>
      )}
      <p class="fineprint">{tr(<>基准用时的公开后验：{formatDaySpan(posterior.lo80Days, posterior.hi80Days)}，中位 {Math.round(posterior.medianDays)} 天，已观测 {posterior.n} 轮。</>, <>Public posterior for the base length: {formatDaySpan(posterior.lo80Days, posterior.hi80Days)}, median {Math.round(posterior.medianDays)} days, {posterior.n} cycles observed.</>)}</p>
      <ProgressBar label={tr('阶段五门槛：截获的太阳功率', 'Phase five threshold: solar power captured')} value={Math.min(1, v.gateProgress)} valueText={`${formatPower(v.capturedW)} / ${formatPower(v.gateW)}`} />
      <Disclosure summary={tr('舰队设置：复制份额与验证档', 'Fleet settings: copying share and verification')}>
        <FleetPlanControl fleetId="mercury" fleet={f} minVerify={minVerify} />
      </Disclosure>
      <Disclosure summary={tr('水星种子', 'Mercury seeds')}><SeedsSection v={v} now={now} /></Disclosure>
      <Disclosure summary={tr('产品去向', 'Where products go')}><SplitSection v={v} /></Disclosure>
      <Disclosure summary={tr('采集面、协调与碰撞', 'Collectors, coordination and collisions')}><CollectSection v={v} /></Disclosure>
      <Disclosure summary={tr('耀斑与收拢', 'Flares and stowing')}><StormSection v={v} /></Disclosure>
      <Disclosure summary={tr('水星物质、散热与舆论', 'Mercury’s matter, heat and opinion')}><MatterSection v={v} /></Disclosure>
    </div>
  );
}

/** 已知修正各项的叫法（replication.KNOWN_MULT_PARTS）。 */
const PART_NAMES: Readonly<Record<string, string>> = {
  get autonomy() { return tr('自主档', 'autonomy'); }, get verify() { return tr('验证', 'verification'); }, get power() { return tr('电力', 'power'); }, get site() { return tr('新址', 'new site'); }, get heat() { return tr('散热', 'Heat rejection'); }, get matter() { return tr('物质', 'Matter'); },
};
