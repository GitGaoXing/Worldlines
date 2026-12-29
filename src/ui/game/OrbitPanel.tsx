// OrbitPanel.tsx — 建造页签里阶段二、三才有用的几块：轨道壳层与规格档（含碰撞拥挤档位、太阳风暴、回传带宽、主动离轨）、
// 月面物料上轨道装配（物料仓、待装套件、月面装配的卫星）、Terafab 模块与空间级芯片。
// 壳层与规格档按 selectors 给的列表迭代（SHELL_IDS、SAT_SIZE_CLASSES），不写死档名。
// 碰撞风险只给文字档位（宽松 / 拥挤 / 已满），不显示精确概率；读数是情景，不是预测。

import { Card, Disclosure, ProgressBar } from '../components/Basics';
import { SegmentedControl } from '../components/Segmented';
import type { BuildTabView, HazardTier, MoonAssemblyView, OrbitView, ShellView } from '../../sim/selectors';
import { formatFlops, formatNumber, formatPct, formatPower } from '../format';
import type { ShellId, SatSizeClass } from '../../sim/orbital';
import { useAction, ActionError } from './ActionButton';
import { ConfirmAction, Hint } from './controls';
import { formatBps, formatMetric, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { t as tr } from '../i18n/lang';
import { formatGameDate } from '../i18n/simText';

export const HAZARD_LABELS: Readonly<Record<HazardTier, string>> = {
  get low() { return tr('宽松', 'Roomy'); },
  get warn() { return tr('拥挤：有碰撞级联的风险', 'Crowded: risk of a collision cascade'); },
  get cap() { return tr('已满：新卫星要在地面等位置', 'Full: new satellites wait on the ground for a place'); },
};
const HAZARD_TONES: Readonly<Record<HazardTier, 'good' | 'warn' | 'bad'>> = { low: 'good', warn: 'warn', cap: 'bad' };

/** 日照相对太阳同步轨道的说法：基准壳层（倍数为 1）不再“跟自己比”。 */
export function sunText(sunGain: number): string {
  if (Math.abs(sunGain - 1) < 0.005) return tr('日照是各壳层比较的基准', 'Sunlight is the baseline for comparing shells');
  return tr(`日照是太阳同步轨道的 ${formatNumber(sunGain)} 倍`, `${formatNumber(sunGain)}× the sunlight of sun-synchronous orbit`);
}

/** 壳层与规格档的选择、各壳层的拥挤程度、整机队的比功率与出力、回传带宽。 */
export function OrbitCard({ o }: { o: OrbitView }) {
  const act = useAction();
  const shellNow = o.shells.find((x) => x.selected);
  const classNow = o.sizeClasses.find((x) => x.selected);
  return (
    <Card title={tr('轨道与规格', 'Orbit and class')} subtitle={tr('阶段二起可以换壳层和卫星规格；新设计只影响之后造的星。碰撞风险只给档位，不给精确概率。', 'From phase two you can change the shell and the satellite class; a new design only affects satellites built from now on. Collision risk is shown as a level, not an exact probability.')} level={3}>
      {!o.open && <Hint tone="info">{tr('阶段一只用太阳同步轨道、只造 AI1。要到阶段二才能换壳层和规格。', 'Phase one uses only sun-synchronous orbit and builds only AI1. Shells and classes open up in phase two.')}</Hint>}
      <SegmentedControl<ShellId> label={tr('新卫星投往的轨道壳层', 'Shell for new satellites')} value={(shellNow?.id ?? o.shells[0]?.id) as ShellId} disabled={!o.open}
        options={o.shells.map((x) => ({ value: x.id, label: x.label }))}
        onChange={(v) => act.run({ type: 'setSatelliteShell', shell: v })} />
      <SegmentedControl<SatSizeClass> label={tr('新卫星的规格档', 'Class of new satellites')} value={(classNow?.id ?? o.sizeClasses[0]?.id) as SatSizeClass} disabled={!o.open}
        options={o.sizeClasses.map((x) => ({ value: x.id, label: x.label }))}
        onChange={(v) => act.run({ type: 'setSatelliteSizeClass', sizeClass: v })} />
      {act.error && <ActionError message={act.error} />}
      {classNow && (
        <p class="fineprint">
          {tr(<>{classNow.label}：整星约 {formatMetric(classNow.massKg, 'kg')}，平台占 {formatPct(classNow.busShare)}。{shellNow ? tr(`${shellNow.label}：${sunText(shellNow.sunGain)}，不加固时年剂量约 ${formatNumber(shellNow.doseRadPerYear)} rad。`, `${shellNow.label}: ${sunText(shellNow.sunGain)}; about ${formatNumber(shellNow.doseRadPerYear)} rad a year without hardening.`) : ''}</>, <>{classNow.label}: about {formatMetric(classNow.massKg, 'kg')} per satellite, bus {formatPct(classNow.busShare)}. {shellNow ? tr(`${shellNow.label}：${sunText(shellNow.sunGain)}，不加固时年剂量约 ${formatNumber(shellNow.doseRadPerYear)} rad。`, `${shellNow.label}: ${sunText(shellNow.sunGain)}; about ${formatNumber(shellNow.doseRadPerYear)} rad a year without hardening.`) : ''}</>)}
        </p>
      )}
      <ValueList label={tr('各壳层的拥挤程度', 'How crowded each shell is')}>
        {o.shells.map((x) => <ShellRow x={x} />)}
      </ValueList>
      {o.shells.some((x) => x.tier === 'cap') && <Hint>{tr('有壳层已经满了：新造的卫星会被扣在地面，等有空位再发。可以换壳层，或主动离轨老卫星腾位置。', 'A shell is full: new satellites are held on the ground until a place opens. Choose another shell, or deorbit old satellites to make room.')}</Hint>}
      {o.cascade && <Hint>{tr(<>{o.cascade.shellLabel}正在碰撞级联，到 {formatGameDate(o.cascade.untilDay)} 前每年损失一大块卫星，新卫星暂停交付。</>, <>A collision cascade is under way in {o.cascade.shellLabel}. Until {formatGameDate(o.cascade.untilDay)} a large part of its satellites is lost each year and new deliveries are paused.</>)}</Hint>}
      {o.stormSafeUntilDay !== null && <Hint>{tr(<>太阳风暴：卫星在安全模式，到 {formatGameDate(o.stormSafeUntilDay)} 前在轨算力打折，但不损失卫星。</>, <>Solar storm: satellites are in safe mode and orbital compute is reduced until {formatGameDate(o.stormSafeUntilDay)}, but no satellites are lost.</>)}</Hint>}
      <ValueList label={tr('在轨机队读数', 'Readings from the fleet')}>
        <ValueRow label={tr('整星比功率', 'Specific power of whole satellites')} text={`${formatNumber(o.specificPowerWPerKg)} W/kg`} detail={tr('有效功率 ÷ 在轨质量', 'Effective power ÷ mass in orbit')} />
        <ValueRow label={tr('出力系数', 'Output factor')} text={formatPct(o.availability)} tone={o.availability < 1 ? 'warn' : 'default'} detail={o.availability < 1 ? tr('太阳风暴安全模式中', 'In safe mode for a solar storm') : tr('平时是 100%', 'Normally 100%')} />
        <ValueRow label={tr('扣下的卫星', 'Satellites held back')} text={tr(`${formatNumber(o.heldCount)} 颗`, `${formatNumber(o.heldCount)}`)} tone={o.heldCount > 0 ? 'warn' : 'muted'} detail={tr('壳层暂停交付或到了硬上限，暂不发射', 'Not launched for now: the shell is paused or at its hard limit')} />
        {o.open && (
          <ValueRow label={tr('回传带宽', 'Downlink bandwidth')} text={formatBps(o.backhaulBps)}
            detail={tr(`在轨算力 ${formatFlops(o.orbitalFlops)} 里最多能卖 ${formatFlops(o.sellableFlops)}（${o.orbitalFlops > 0 ? formatShareOf(Math.min(1, o.sellableFlops / o.orbitalFlops)) : '—'}）；训练不占回传`, `At most ${formatFlops(o.sellableFlops)} of the ${formatFlops(o.orbitalFlops)} in orbit can be sold (${o.orbitalFlops > 0 ? formatShareOf(Math.min(1, o.sellableFlops / o.orbitalFlops)) : '—'}); training needs no downlink`)} />
        )}
      </ValueList>
      {o.open && <DeorbitList o={o} />}
    </Card>
  );
}

function ShellRow({ x }: { x: ShellView }) {
  return (
    <ValueRow label={<>{x.label}{x.selected && <span class="spec__flag">{tr('新星投这里', 'New satellites go here')}</span>}</>}
      text={`${formatMetric(x.sats, '颗')} / ${formatMetric(x.capacity, '颗')} · ${formatShareOf(x.utilization)}`}
      tone={HAZARD_TONES[x.tier]} detail={x.cascading ? tr('碰撞级联中', 'Collision cascade under way') : HAZARD_LABELS[x.tier]} />
  );
}

function DeorbitList({ o }: { o: OrbitView }) {
  if (o.cohorts.length === 0) return null;
  return (
    <Disclosure summary={tr(`主动离轨 · ${o.cohortCount} 个在轨批次`, `Deorbit · ${o.cohortCount} batches in orbit`)}>
      <p class="fineprint">{tr(<>离轨后整批卫星退出，空出壳层位置、降低碰撞风险，但这批的算力也没了。不能撤回。下面列最近的 {o.cohorts.length} 个批次。</>, <>Deorbiting retires a whole batch, frees room in the shell and lowers collision risk, but its compute is gone too. It cannot be undone. The latest {o.cohorts.length} batches are listed below.</>)}</p>
      <ul class="plain-list">
        {o.cohorts.map((k) => (
          <li class="site">
            <div class="site__head"><span class="site__name">{tr(<>{formatGameDate(k.launchedDay)} 入轨的批次 · {k.shellLabel}{k.source === 'moon' ? tr(' · 月面装配', ' · assembled from lunar material') : ''}</>, <>Batch launched {formatGameDate(k.launchedDay)} · {k.shellLabel}{k.source === 'moon' ? tr(' · 月面装配', ' · assembled from lunar material') : ''}</>)}</span></div>
            <ValueList label={tr(`${formatGameDate(k.launchedDay)} 入轨的批次`, `Batch launched ${formatGameDate(k.launchedDay)}`)}>
              <ValueRow label={tr('卫星', 'Satellites')} text={tr(`${formatNumber(k.count)} 颗`, `${formatNumber(k.count)}`)} detail={tr(`${formatGameDate(k.launchedDay)} 入轨 · 发电 ${formatPower(k.powerW)}`, `Launched ${formatGameDate(k.launchedDay)} · power ${formatPower(k.powerW)}`)} />
            </ValueList>
            <ConfirmAction label={tr('主动离轨', 'Deorbit')} variant="danger"
              question={tr(`确认让 ${formatGameDate(k.launchedDay)} 入轨的这一批（${formatNumber(k.count)} 颗，${k.shellLabel}）主动离轨？卫星和它的算力都没了，不能撤回。`, `Deorbit the batch launched ${formatGameDate(k.launchedDay)} (${formatNumber(k.count)} satellites, ${k.shellLabel})? The satellites and their compute will be gone. This cannot be undone.`)}
              confirmLabel={tr('确认离轨', 'Confirm deorbit')} action={{ type: 'deorbitCohort', cohortId: k.id }} />
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/** 月面物料上轨道装配：物料仓三类库存、待装套件、丢弃累计、月面装配的卫星。阶段三之前整块不显示（没有数）。 */
export function MoonAssemblyCard({ m, phase }: { m: MoonAssemblyView; phase: number }) {
  if (phase < 3 && m.depotKg.total <= 0 && m.moon.satellites <= 0 && m.manifestKits <= 0) return null;
  return (
    <Card title={tr('月面物料装配', 'Assembly from lunar material')} subtitle={tr('月面投射上来的物料先进在轨物料仓，再按套件装成卫星；装不下的超过上限就丢弃（离轨处理）。', 'Material thrown up from the Moon first goes to the depot in orbit, then becomes satellites kit by kit. Whatever exceeds the depot’s limit is discarded (deorbited).')} level={3}>
      <ValueList label={tr('物料仓', 'Depot')}>
        <ValueRow label={tr('太阳翼物料', 'Solar wing material')} text={formatMetric(m.depotKg.panel, 'kg')} detail={tr(`装一颗要 ${formatMetric(m.perKitKg.panel, 'kg')}`, `Each satellite needs ${formatMetric(m.perKitKg.panel, 'kg')}`)} />
        <ValueRow label={tr('散热板物料', 'Radiator material')} text={formatMetric(m.depotKg.radiator, 'kg')} detail={tr(`装一颗要 ${formatMetric(m.perKitKg.radiator, 'kg')}`, `Each satellite needs ${formatMetric(m.perKitKg.radiator, 'kg')}`)} />
        <ValueRow label={tr('结构件物料', 'Structural material')} text={formatMetric(m.depotKg.structure, 'kg')} detail={tr(`装一颗要 ${formatMetric(m.perKitKg.structure, 'kg')}`, `Each satellite needs ${formatMetric(m.perKitKg.structure, 'kg')}`)} />
        <ValueRow label={tr('等物料的套件', 'Kits waiting for material')} text={tr(`${formatNumber(m.kitsWaiting)} 套`, `${formatNumber(m.kitsWaiting)} kits`)} detail={tr(`${m.depotSpsKits > 0 ? tr(`含 SPS 套件 ${formatNumber(m.depotSpsKits)} 件；`, `including ${formatNumber(m.depotSpsKits)} SPS kits; `) : ''}${formatMetric(m.kitsKg, 'kg')}；待发清单里的套件已预订物料 ${formatMetric(m.reservedKg.panel + m.reservedKg.radiator + m.reservedKg.structure, 'kg')}`, `${m.depotSpsKits > 0 ? tr(`含 SPS 套件 ${formatNumber(m.depotSpsKits)} 件；`, `including ${formatNumber(m.depotSpsKits)} SPS kits; `) : ''}${formatMetric(m.kitsKg, 'kg')}; ${formatMetric(m.reservedKg.panel + m.reservedKg.radiator + m.reservedKg.structure, 'kg')} of material is reserved for kits on the launch list`)} tone={m.kitsWaiting > 0 ? 'warn' : 'default'} />
        <ValueRow label={tr('已丢弃的物料', 'Material discarded')} text={formatMetric(m.scrappedKg, 'kg')} tone={m.scrappedKg > 0 ? 'warn' : 'muted'} detail={tr('仓满了当天丢掉的；在涨说明月面产线造得比卫星装得快', 'Thrown away on days when the depot was full. If this rises, the Moon makes material faster than satellites use it')} />
      </ValueList>
      {m.scrappedKg > 0 && <Hint>{tr('物料仓在丢弃物料：月面产出超过了在轨装配的速度。先别急着再扩月壤产线，多造套件或多发地球件。', 'The depot is discarding material: the Moon produces more than can be assembled in orbit. Hold off on more regolith lines; build more kits or launch more parts from Earth.')}</Hint>}
      <ValueList label={tr('待发清单与月面装配的卫星', 'Launch list and satellites assembled from lunar material')}>
        <ValueRow label={tr('待发清单', 'Launch list')} text={tr(`整星 ${formatNumber(m.manifestWhole)} 颗 · 计算套件 ${formatNumber(m.manifestKits)} 套${m.manifestSpsKits > 0 ? tr(` · SPS 套件 ${formatNumber(m.manifestSpsKits)} 件`, ` · SPS kits ${formatNumber(m.manifestSpsKits)}`) : ''}`, `Whole satellites ${formatNumber(m.manifestWhole)} · compute kits ${formatNumber(m.manifestKits)}${m.manifestSpsKits > 0 ? tr(` · SPS 套件 ${formatNumber(m.manifestSpsKits)} 件`, ` · SPS kits ${formatNumber(m.manifestSpsKits)}`) : ''}`)} detail={tr('套件先排队装载', 'Kits load first')} />
        <ValueRow label={tr('月面装配的卫星', 'Satellites from lunar material')} text={tr(`${formatNumber(m.moon.satellites)} 颗`, `${formatNumber(m.moon.satellites)}`)} detail={tr(`有效功率 ${formatPower(m.moon.effectiveW)} · 其中月面物料 ${formatMetric(m.moon.moonKg, 'kg')}`, `Effective power ${formatPower(m.moon.effectiveW)} · of which lunar material ${formatMetric(m.moon.moonKg, 'kg')}`)} />
        <ValueRow label={tr('整星比功率', 'Specific power of whole satellites')} text={`${formatNumber(m.moon.specificPowerWPerKg)} W/kg`} detail={tr('按整星质量（含月面物料）', 'By total mass (including lunar material)')} />
        <ValueRow label={tr('按地球发射质量的比功率', 'Specific power per mass launched from Earth')} text={`${formatNumber(m.moon.earthSpecificPowerWPerKg)} W/kg`} detail={tr('只算从地球发射的那部分', 'Counts only the part launched from Earth')} />
      </ValueList>
    </Card>
  );
}

/** Terafab 的模块列表（产能、良率、爬坡进度）与空间级芯片份额；规模单位是片/月。 */
export function TerafabCard({ v }: { v: BuildTabView }) {
  const c = v.chips;
  if (c.modules.length === 0 && c.modulesBuilding === 0 && !c.spaceGradeUnlocked) return null;
  return (
    <Card title={tr('Terafab 模块', 'Terafab modules')} subtitle={tr('每个模块独立爬良率；爬到一半会问你要不要加钱提速。新模块在公司页签立项（规模是片/月）。', 'Each module climbs its own yield curve. Halfway up you are asked whether to pay for a faster ramp. Start new modules in the Company tab (size is in wafers/month).')} level={3}>
      <ValueList label={tr('Terafab 概况', 'Terafab overview')}>
        <ValueRow label={tr('自产合计', 'Total own output')} text={tr(`${formatPower(c.terafabOutputWPerYear)}/年`, `${formatPower(c.terafabOutputWPerYear)}/yr`)} detail={c.modulesBuilding > 0 ? tr(`另有 ${c.modulesBuilding} 个模块在建`, `${c.modulesBuilding} more modules under construction`) : undefined} />
        <ValueRow label={tr('空间级（耐辐射）芯片', 'Space-grade (radiation-hardened) chips')} text={c.spaceGradeUnlocked ? tr(`库存里占 ${formatShareOf(c.spaceGradeShare)}`, `${formatShareOf(c.spaceGradeShare)} of stock`) : tr('未研究', 'Not researched')} tone={c.spaceGradeUnlocked ? 'good' : 'muted'}
          detail={c.spaceGradeUnlocked ? tr('用在卫星上，降低辐射老化', 'Used in satellites to slow radiation aging') : tr('研究页签研究“空间级芯片”后 Terafab 才能产', 'Terafab can make them once “Space-grade chips” is researched in the Research tab')} />
      </ValueList>
      {c.modules.length > 0 && (
        <ul class="plain-list">
          {c.modules.map((m, i) => (
            <li class="site">
              <div class="site__head"><span class="site__name">{m.phaseOne ? tr('Terafab 一期', 'Terafab phase 1') : tr(`模块 ${i}`, `Module ${i}`)}</span><span class="site__status">{m.boosted ? tr('已提速', 'Sped up') : m.rampProgress >= 1 ? tr('满良率', 'Full yield') : tr('爬坡中', 'Ramping')}</span></div>
              <ProgressBar label={tr(`${m.phaseOne ? tr('一期', 'Phase 1') : tr(`模块 ${i}`, `Module ${i}`)} 良率爬坡`, `${m.phaseOne ? tr('一期', 'Phase 1') : tr(`模块 ${i}`, `Module ${i}`)} yield ramp`)} value={m.yieldFactor} valueText={tr(`良率 ${formatPct(m.yieldFactor)}`, `Yield ${formatPct(m.yieldFactor)}`)} tone="phys" />
              <ValueList label={tr(`${m.phaseOne ? tr('一期', 'Phase 1') : tr(`模块 ${i}`, `Module ${i}`)} 详情`, `${m.phaseOne ? tr('一期', 'Phase 1') : tr(`模块 ${i}`, `Module ${i}`)} details`)}>
                {!m.phaseOne && <ValueRow label={tr('规模', 'Size')} text={tr(`${formatNumber(m.wafersPerMonth)} 片/月`, `${formatNumber(m.wafersPerMonth)} wafers/month`)} />}
                <ValueRow label={tr('满良率产能', 'Capacity at full yield')} text={tr(`${formatPower(m.capacityWPerYear)}/年`, `${formatPower(m.capacityWPerYear)}/yr`)} detail={tr(`现在产出 ${formatPower(m.outputWPerYear)}/年；投产 ${formatGameDate(m.onlineDay)}`, `Output now ${formatPower(m.outputWPerYear)}/yr; in production since ${formatGameDate(m.onlineDay)}`)} />
              </ValueList>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
