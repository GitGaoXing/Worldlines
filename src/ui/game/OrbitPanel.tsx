// OrbitPanel.tsx — 建造页签里阶段二、三才有用的几块：轨道壳层与规格档（含碰撞拥挤档位、太阳风暴、回传带宽、主动离轨）、
// 月面物料上轨道装配（物料仓、待装套件、月面装配的卫星）、Terafab 模块与空间级芯片。
// 壳层与规格档按 selectors 给的列表迭代（SHELL_IDS、SAT_SIZE_CLASSES），不写死档名。
// 碰撞风险只给文字档位（宽松 / 拥挤 / 已满），不显示精确概率；读数是情景，不是预测。

import { Card, Disclosure, ProgressBar } from '../components/Basics';
import { SegmentedControl } from '../components/Segmented';
import type { BuildTabView, HazardTier, MoonAssemblyView, OrbitView, ShellView } from '../../sim/selectors';
import { formatGameDate } from '../../sim/calendar';
import { formatFlops, formatNumber, formatPct, formatPower } from '../format';
import type { ShellId, SatSizeClass } from '../../sim/orbital';
import { useAction, ActionError } from './ActionButton';
import { ConfirmAction, Hint } from './controls';
import { formatBps, formatMetric, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';

export const HAZARD_LABELS: Readonly<Record<HazardTier, string>> = {
  low: '宽松',
  warn: '拥挤：有碰撞级联的风险',
  cap: '已满：新卫星要在地面等位置',
};
const HAZARD_TONES: Readonly<Record<HazardTier, 'good' | 'warn' | 'bad'>> = { low: 'good', warn: 'warn', cap: 'bad' };

/** 日照相对太阳同步轨道的说法：基准壳层（倍数为 1）不再“跟自己比”。 */
export function sunText(sunGain: number): string {
  if (Math.abs(sunGain - 1) < 0.005) return '日照是各壳层比较的基准';
  return `日照是太阳同步轨道的 ${formatNumber(sunGain)} 倍`;
}

/** 壳层与规格档的选择、各壳层的拥挤程度、整机队的比功率与出力、回传带宽。 */
export function OrbitCard({ o }: { o: OrbitView }) {
  const act = useAction();
  const shellNow = o.shells.find((x) => x.selected);
  const classNow = o.sizeClasses.find((x) => x.selected);
  return (
    <Card title="轨道与规格" subtitle="阶段二起可以换壳层和卫星规格；新设计只影响之后造的星。碰撞风险只给档位，不给精确概率。" level={3}>
      {!o.open && <Hint tone="info">阶段一只用太阳同步轨道、只造 AI1。要到阶段二才能换壳层和规格。</Hint>}
      <SegmentedControl<ShellId> label="新卫星投往的轨道壳层" value={(shellNow?.id ?? o.shells[0]?.id) as ShellId} disabled={!o.open}
        options={o.shells.map((x) => ({ value: x.id, label: x.label }))}
        onChange={(v) => act.run({ type: 'setSatelliteShell', shell: v })} />
      <SegmentedControl<SatSizeClass> label="新卫星的规格档" value={(classNow?.id ?? o.sizeClasses[0]?.id) as SatSizeClass} disabled={!o.open}
        options={o.sizeClasses.map((x) => ({ value: x.id, label: x.label }))}
        onChange={(v) => act.run({ type: 'setSatelliteSizeClass', sizeClass: v })} />
      {act.error && <ActionError message={act.error} />}
      {classNow && (
        <p class="fineprint">
          {classNow.label}：整星约 {formatMetric(classNow.massKg, 'kg')}，平台占 {formatPct(classNow.busShare)}。
          {shellNow ? `${shellNow.label}：${sunText(shellNow.sunGain)}，不加固时年剂量约 ${formatNumber(shellNow.doseRadPerYear)} rad。` : ''}
        </p>
      )}
      <ValueList label="各壳层的拥挤程度">
        {o.shells.map((x) => <ShellRow x={x} />)}
      </ValueList>
      {o.shells.some((x) => x.tier === 'cap') && <Hint>有壳层已经满了：新造的卫星会被扣在地面，等有空位再发。可以换壳层，或主动离轨老卫星腾位置。</Hint>}
      {o.cascade && <Hint>{o.cascade.shellLabel}正在碰撞级联，到 {formatGameDate(o.cascade.untilDay)} 前每年损失一大块卫星，新卫星暂停交付。</Hint>}
      {o.stormSafeUntilDay !== null && <Hint>太阳风暴：卫星在安全模式，到 {formatGameDate(o.stormSafeUntilDay)} 前在轨算力打折，但不损失卫星。</Hint>}
      <ValueList label="在轨机队读数">
        <ValueRow label="整星比功率" text={`${formatNumber(o.specificPowerWPerKg)} W/kg`} detail="有效功率 ÷ 在轨质量" />
        <ValueRow label="出力系数" text={formatPct(o.availability)} tone={o.availability < 1 ? 'warn' : 'default'} detail={o.availability < 1 ? '太阳风暴安全模式中' : '平时是 100%'} />
        <ValueRow label="扣下的卫星" text={`${formatNumber(o.heldCount)} 颗`} tone={o.heldCount > 0 ? 'warn' : 'muted'} detail="壳层暂停交付或到了硬上限，暂不发射" />
        {o.open && (
          <ValueRow label="回传带宽" text={formatBps(o.backhaulBps)}
            detail={`在轨算力 ${formatFlops(o.orbitalFlops)} 里最多能卖 ${formatFlops(o.sellableFlops)}（${o.orbitalFlops > 0 ? formatShareOf(Math.min(1, o.sellableFlops / o.orbitalFlops)) : '—'}）；训练不占回传`} />
        )}
      </ValueList>
      {o.open && <DeorbitList o={o} />}
    </Card>
  );
}

function ShellRow({ x }: { x: ShellView }) {
  return (
    <ValueRow label={<>{x.label}{x.selected && <span class="spec__flag">新星投这里</span>}</>}
      text={`${formatMetric(x.sats, '颗')} / ${formatMetric(x.capacity, '颗')} · ${formatShareOf(x.utilization)}`}
      tone={HAZARD_TONES[x.tier]} detail={x.cascading ? '碰撞级联中' : HAZARD_LABELS[x.tier]} />
  );
}

function DeorbitList({ o }: { o: OrbitView }) {
  if (o.cohorts.length === 0) return null;
  return (
    <Disclosure summary={`主动离轨 · ${o.cohortCount} 个在轨批次`}>
      <p class="fineprint">离轨后整批卫星退出，空出壳层位置、降低碰撞风险，但这批的算力也没了。不能撤回。下面列最近的 {o.cohorts.length} 个批次。</p>
      <ul class="plain-list">
        {o.cohorts.map((k) => (
          <li class="site">
            <div class="site__head"><span class="site__name">{formatGameDate(k.launchedDay)} 入轨的批次 · {k.shellLabel}{k.source === 'moon' ? ' · 月面装配' : ''}</span></div>
            <ValueList label={`${formatGameDate(k.launchedDay)} 入轨的批次`}>
              <ValueRow label="卫星" text={`${formatNumber(k.count)} 颗`} detail={`${formatGameDate(k.launchedDay)} 入轨 · 发电 ${formatPower(k.powerW)}`} />
            </ValueList>
            <ConfirmAction label="主动离轨" variant="danger"
              question={`确认让 ${formatGameDate(k.launchedDay)} 入轨的这一批（${formatNumber(k.count)} 颗，${k.shellLabel}）主动离轨？卫星和它的算力都没了，不能撤回。`}
              confirmLabel="确认离轨" action={{ type: 'deorbitCohort', cohortId: k.id }} />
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
    <Card title="月面物料装配" subtitle="月面投射上来的物料先进在轨物料仓，再按套件装成卫星；装不下的超过上限就丢弃（离轨处理）。" level={3}>
      <ValueList label="物料仓">
        <ValueRow label="太阳翼物料" text={formatMetric(m.depotKg.panel, 'kg')} detail={`装一颗要 ${formatMetric(m.perKitKg.panel, 'kg')}`} />
        <ValueRow label="散热板物料" text={formatMetric(m.depotKg.radiator, 'kg')} detail={`装一颗要 ${formatMetric(m.perKitKg.radiator, 'kg')}`} />
        <ValueRow label="结构件物料" text={formatMetric(m.depotKg.structure, 'kg')} detail={`装一颗要 ${formatMetric(m.perKitKg.structure, 'kg')}`} />
        <ValueRow label="等物料的套件" text={`${formatNumber(m.kitsWaiting)} 套`} detail={`${m.depotSpsKits > 0 ? `含 SPS 套件 ${formatNumber(m.depotSpsKits)} 件；` : ''}${formatMetric(m.kitsKg, 'kg')}；待发清单里的套件已预订物料 ${formatMetric(m.reservedKg.panel + m.reservedKg.radiator + m.reservedKg.structure, 'kg')}`} tone={m.kitsWaiting > 0 ? 'warn' : 'default'} />
        <ValueRow label="已丢弃的物料" text={formatMetric(m.scrappedKg, 'kg')} tone={m.scrappedKg > 0 ? 'warn' : 'muted'} detail="仓满了当天丢掉的；在涨说明月面产线造得比卫星装得快" />
      </ValueList>
      {m.scrappedKg > 0 && <Hint>物料仓在丢弃物料：月面产出超过了在轨装配的速度。先别急着再扩月壤产线，多造套件或多发地球件。</Hint>}
      <ValueList label="待发清单与月面装配的卫星">
        <ValueRow label="待发清单" text={`整星 ${formatNumber(m.manifestWhole)} 颗 · 计算套件 ${formatNumber(m.manifestKits)} 套${m.manifestSpsKits > 0 ? ` · SPS 套件 ${formatNumber(m.manifestSpsKits)} 件` : ''}`} detail="套件先排队装载" />
        <ValueRow label="月面装配的卫星" text={`${formatNumber(m.moon.satellites)} 颗`} detail={`有效功率 ${formatPower(m.moon.effectiveW)} · 其中月面物料 ${formatMetric(m.moon.moonKg, 'kg')}`} />
        <ValueRow label="整星比功率" text={`${formatNumber(m.moon.specificPowerWPerKg)} W/kg`} detail="按整星质量（含月面物料）" />
        <ValueRow label="按地球发射质量的比功率" text={`${formatNumber(m.moon.earthSpecificPowerWPerKg)} W/kg`} detail="只算从地球发射的那部分" />
      </ValueList>
    </Card>
  );
}

/** Terafab 的模块列表（产能、良率、爬坡进度）与空间级芯片份额；规模单位是片/月。 */
export function TerafabCard({ v }: { v: BuildTabView }) {
  const c = v.chips;
  if (c.modules.length === 0 && c.modulesBuilding === 0 && !c.spaceGradeUnlocked) return null;
  return (
    <Card title="Terafab 模块" subtitle="每个模块独立爬良率；爬到一半会问你要不要加钱提速。新模块在公司页签立项（规模是片/月）。" level={3}>
      <ValueList label="Terafab 概况">
        <ValueRow label="自产合计" text={`${formatPower(c.terafabOutputWPerYear)}/年`} detail={c.modulesBuilding > 0 ? `另有 ${c.modulesBuilding} 个模块在建` : undefined} />
        <ValueRow label="空间级（耐辐射）芯片" text={c.spaceGradeUnlocked ? `库存里占 ${formatShareOf(c.spaceGradeShare)}` : '未研究'} tone={c.spaceGradeUnlocked ? 'good' : 'muted'}
          detail={c.spaceGradeUnlocked ? '用在卫星上，降低辐射老化' : '研究页签研究“空间级芯片”后 Terafab 才能产'} />
      </ValueList>
      {c.modules.length > 0 && (
        <ul class="plain-list">
          {c.modules.map((m, i) => (
            <li class="site">
              <div class="site__head"><span class="site__name">{m.phaseOne ? 'Terafab 一期' : `模块 ${i}`}</span><span class="site__status">{m.boosted ? '已提速' : m.rampProgress >= 1 ? '满良率' : '爬坡中'}</span></div>
              <ProgressBar label={`${m.phaseOne ? '一期' : `模块 ${i}`} 良率爬坡`} value={m.yieldFactor} valueText={`良率 ${formatPct(m.yieldFactor)}`} tone="phys" />
              <ValueList label={`${m.phaseOne ? '一期' : `模块 ${i}`} 详情`}>
                {!m.phaseOne && <ValueRow label="规模" text={`${formatNumber(m.wafersPerMonth)} 片/月`} />}
                <ValueRow label="满良率产能" text={`${formatPower(m.capacityWPerYear)}/年`} detail={`现在产出 ${formatPower(m.outputWPerYear)}/年；投产 ${formatGameDate(m.onlineDay)}`} />
              </ValueList>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
