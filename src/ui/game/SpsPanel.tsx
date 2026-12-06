// SpsPanel.tsx — 建造页的“太阳能发电卫星（SPS）”卡：年建造量滑杆与预览（地球要送的套件、月面物料、电子件花费、占发射运力多少）、
// 在轨状态（发电、GEO 槽位、在途与在仓的套件、累计装配、质量）、送电（波束、整流天线、送到地面、自用、售出、弃电、电价、年收入）。
// 阶段三之前只显示一行“要到阶段三”。数都是这局游戏里的情景，不是预测。

import { Card, ProgressBar } from '../components/Basics';
import { previewSpsBuild, type SpsStall, type SpsView } from '../../sim/selectors';
import { formatNumber, formatPower, formatUsd } from '../format';
import { gameStore } from './session';
import { DraftSlider, Hint } from './controls';
import { SPS_RATE_MAX_POS, spsPosOfRate, spsRateAtPos } from './spsRate';
import { formatMetric, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';

export const SPS_STALL_TEXT: Readonly<Record<SpsStall, string>> = {
  geo: '地球同步轨道的槽位用满了：在轨的老化腾出槽位前不再造套件。',
  materials: '物料仓里没被预订的月面物料不够装下一件（太阳翼、散热板、结构件三类都要够）：先扩月面产线和投射器。',
  cash: '钱不够付下一件的电子件：SpaceX 现金不足。',
};

/** 占比：0.4 → 40%；超过 100% 写成 “约 3.2 倍”。 */
function shareOrTimes(x: number | null): string {
  if (x === null) return '—';
  return x > 1 ? `约 ${formatNumber(x)} 倍` : formatShareOf(x);
}

export function SpsCard({ v }: { v: SpsView }) {
  const s = gameStore.state;
  if (!v.open) {
    return (
      <Card title="太阳能发电卫星（SPS）" level={3}>
        <p class="fineprint">{v.lockedReason}。</p>
      </Card>
    );
  }
  if (!s) return null;
  const rateFmt = (pos: number) => (pos <= 0 ? '不造' : `${formatPower(spsRateAtPos(pos, v.moduleW))}/年`);
  const o = v.orbit, p = v.power;
  return (
    <Card title="太阳能发电卫星（SPS）"
      subtitle="在地球同步轨道上用月面物料造大型太阳阵，微波送电到地面的整流天线，先抵自家机房的电费，多的卖给世界的 AI 机房。地球只送发射机电子件。" level={3}>
      <DraftSlider label="SPS 年建造量（发电）" value={spsPosOfRate(v.buildRateWPerYear)} min={0} max={SPS_RATE_MAX_POS} step={1}
        format={rateFmt}
        toAction={(pos) => ({ type: 'setSpsBuildRate', wPerYear: spsRateAtPos(pos, v.moduleW) })}
        hint="刻度按对数分档；0 = 不造。套件和算力卫星走同一份发射运力。"
        preview={(pos) => {
          const w = spsRateAtPos(pos, v.moduleW);
          const pv = previewSpsBuild(s, w);
          return (
            <>
              <ValueList label="年建造量预览">
                <ValueRow label="一年造" text={`${formatNumber(pv.kitsPerYear)} 件套件`} detail={`每件对应发电 ${formatPower(v.moduleW)}，地球送 ${formatMetric(v.moduleEarthKg, 'kg')}`} />
                <ValueRow label="地球送的套件" text={formatMetric(pv.earthKgPerYear, 'kg/年')}
                  tone={pv.launchUse !== null && pv.launchUse > 1 ? 'warn' : 'default'}
                  detail={pv.launchKgPerYear > 0
                    ? `占算力卫星运力份额（${formatMetric(pv.launchKgPerYear, 'kg/年')}）的 ${shareOrTimes(pv.launchUse)}，算力卫星自己也要用这份运力`
                    : '算力卫星的运力份额是 0：套件发不出去（发射页签调份额）'} />
                <ValueRow label="月面物料" text={formatMetric(pv.moonKgPerYear.total, 'kg/年')}
                  tone={pv.driverUse !== null && pv.driverUse > 1 ? 'warn' : 'default'}
                  detail={`太阳翼 ${formatMetric(pv.moonKgPerYear.panel, 'kg/年')} · 散热板 ${formatMetric(pv.moonKgPerYear.radiator, 'kg/年')} · 结构件 ${formatMetric(pv.moonKgPerYear.structure, 'kg/年')}；`
                    + `月面投射器现在每年能抛 ${formatMetric(pv.driverKgPerYear, 'kg/年')}${pv.driverUse !== null ? `，占 ${shareOrTimes(pv.driverUse)}` : ''}`} />
                <ValueRow label="电子件花费" text={`${formatUsd(pv.txUsdPerYear)}/年`} detail={`每瓦发电 ${formatUsd(v.perW.txUsd)}，记在「在轨卫星」投资线上（不要芯片）`} />
              </ValueList>
              {!pv.fitsGeo && w > 0 && <Hint>地球同步轨道只剩 {formatPower(pv.geoRoomW)} 的发电容量，超出的造不了。</Hint>}
              {pv.launchUse !== null && pv.launchUse > 1 && <Hint>套件一年要的运力超过算力卫星的运力份额：套件先装载，算力卫星会被挤到后面。到发射页签调高份额。</Hint>}
              {pv.driverUse !== null && pv.driverUse > 1 && <Hint>月面物料超过投射器现在的吞吐：物料攒不够，套件会一直停在“等物料”。</Hint>}
            </>
          );
        }} />
      {v.buildRateWPerYear > 0 && (
        <>
          <ProgressBar label="下一件套件的建造进度" value={v.buildProgress} valueText={formatShareOf(v.buildProgress)} tone="phys" />
          {v.stalledBy !== null && <Hint>下一件造不出来：{SPS_STALL_TEXT[v.stalledBy]}</Hint>}
        </>
      )}
      <ValueList label="SPS 在轨状态">
        <ValueRow label="在轨发电" text={formatPower(o.generationW)} tone={o.generationW > 0 ? 'good' : 'muted'}
          detail={`折合 1978 年参考系统的 ${formatNumber(o.satellites)} 颗；算进阶段三的太空功率`} />
        <ValueRow label="GEO 占用" text={formatShareOf(v.geo.usedShare)} tone={v.geo.full ? 'bad' : v.geo.usedShare > 0.9 ? 'warn' : 'default'}
          detail={`${formatPower(v.geo.committedW)} / ${formatPower(v.geo.capacityW)}（${formatNumber(v.geo.slots)} 个槽位；在轨、在途、在仓都占）`} />
        <ValueRow label="在途的套件" text={formatPower(o.inTransit.w)} tone={o.inTransit.w > 0 ? 'warn' : 'muted'} detail={`${formatMetric(o.inTransit.kg, 'kg')}；在待发清单里等火箭`} />
        <ValueRow label="在仓的套件" text={formatPower(o.inDepot.w)} tone={o.inDepot.w > 0 ? 'warn' : 'muted'} detail={`${formatMetric(o.inDepot.kg, 'kg')}；已到轨道，等月面物料装配`} />
        <ValueRow label="累计装配" text={formatPower(o.cumAssembledW)} detail="2027 年以来装配上的发电合计，不扣老化" />
        <ValueRow label="在轨质量" text={formatMetric(o.massKg, 'kg')} detail={`其中月面物料 ${formatMetric(o.moonKg, 'kg')}，其余是地球送的发射机电子件`} />
      </ValueList>
      {v.geo.full && v.stalledBy !== 'geo' && <Hint>地球同步轨道的 SPS 槽位用满了：在轨的老化腾出槽位前不再造套件。</Hint>}
      <ValueList label="SPS 送电">
        <ValueRow label="发射天线波束" text={formatPower(p.beamW)} detail="发电扣掉地影和空间段损耗（太阳阵 → 微波）" />
        <ValueRow label="整流天线直流" text={formatPower(p.rectennaDcW)} tone={p.rectennaLimited ? 'warn' : 'default'}
          detail={`容量 ${formatPower(p.rectennaCapW)}${p.rectennaCapW > 0 ? `（占地约 ${formatNumber(p.rectennaAreaKm2)} km²）` : ''}${p.rectennaBuilding > 0 ? ` · 另有 ${p.rectennaBuilding} 座在建` : ''}`} />
        <ValueRow label="送到地面" text={formatPower(p.deliveredW)} detail={`自用 ${formatPower(p.selfUseW)} + 售出 ${formatPower(p.soldW)}`} />
        <ValueRow label="自用（抵电费）" text={formatPower(p.selfUseW)} detail="抵自家地面机房开局之后新增的用电" />
        <ValueRow label="售出" text={formatPower(p.soldW)} detail={`卖给世界的 AI 机房，需求上限 ${formatPower(p.demandCapW)}（按季度市场数据里的世界 AI 用电）`} />
        <ValueRow label="弃电" text={formatPower(p.curtailedW)} tone={p.curtailedW > 0 ? 'warn' : 'muted'} detail="整流天线收得下、但自用和售出都用不掉的部分" />
        <ValueRow label="电价" text={`${formatUsd(p.priceUsdPerWYear)}/W/年`} detail="世界电费的一个折扣" />
        <ValueRow label="售电年收入" text={`${formatUsd(p.revenueUsdPerYear)}/年`} tone={p.revenueUsdPerYear > 0 ? 'good' : 'muted'} detail="按现在的售出量年化，记在「其他收入」里" />
      </ValueList>
      {p.rectennaLimited && (
        <Hint>卡在整流天线：波束折合直流 {formatPower(p.rectennaRawDcW)}，整流天线{p.rectennaCapW > 0 ? `只收得下 ${formatPower(p.rectennaCapW)}` : '还没有建成'}，差 {formatPower(p.rectennaMissW)} 没接住（电送不到地面就收不到钱）。{/* 两句之间不留空格 */}到公司页签立项「整流天线」加容量{p.rectennaBuilding > 0 ? '（已有在建的）' : ''}。</Hint>
      )}
      {p.curtailedW > 0 && (
        <Hint>卡在需求上限：整流天线收得下、自用也已用满，但世界 AI 机房一年只买得下 {formatPower(p.demandCapW)}，多出的 {formatPower(p.curtailedW)} 弃掉。多造整流天线没有用，要等世界的 AI 用电涨起来。</Hint>
      )}
    </Card>
  );
}
