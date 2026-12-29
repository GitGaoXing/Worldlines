// SpsPanel.tsx — 建造页的“太阳能发电卫星（SPS）”卡：年建造量滑杆与预览（地球要送的套件、月面物料、电子件花费、占发射运力多少）、
// 在轨状态（发电、GEO 槽位、在途与在仓的套件、累计装配、质量）、送电（波束、整流天线、送到地面、自用、售出、弃电、电价、年收入）。
// 阶段三之前只显示一行“要到阶段三”。数都是这局游戏里的情景，不是预测。

import { Card, ProgressBar } from '../components/Basics';
import { type SpsStall, type SpsView } from '../../sim/selectors';
import { formatNumber, formatPower, formatUsd } from '../format';
import { gameStore } from './session';
import { DraftSlider, Hint } from './controls';
import { SPS_RATE_MAX_POS, spsPosOfRate, spsRateAtPos } from './spsRate';
import { formatMetric, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { t as tr } from '../i18n/lang';
import { previewSpsBuild } from './previews';

export const SPS_STALL_TEXT: Readonly<Record<SpsStall, string>> = {
  get geo() { return tr('地球同步轨道的槽位用满了：在轨的老化腾出槽位前不再造套件。', 'Slots in geostationary orbit are full: no more kits are built until aging frees some.'); },
  get materials() { return tr('物料仓里没被预订的月面物料不够装下一件（太阳翼、散热板、结构件三类都要够）：先扩月面产线和投射器。', 'Not enough unreserved lunar material in the depot for one kit (solar wings, radiators and structure are all needed): expand lunar lines and mass drivers first.'); },
  get cash() { return tr('钱不够付下一件的电子件：SpaceX 现金不足。', 'Not enough money for the next kit’s electronics: SpaceX is short of cash.'); },
};

/** 占比：0.4 → 40%；超过 100% 写成 “约 3.2 倍”。 */
function shareOrTimes(x: number | null): string {
  if (x === null) return '—';
  return x > 1 ? tr(`约 ${formatNumber(x)} 倍`, `about ${formatNumber(x)}×`) : formatShareOf(x);
}

export function SpsCard({ v }: { v: SpsView }) {
  const s = gameStore.state;
  if (!v.open) {
    return (
      <Card title={tr('太阳能发电卫星（SPS）', 'Solar power satellites (SPS)')} level={3}>
        <p class="fineprint">{v.lockedReason}{tr('。', '.')}</p>
      </Card>
    );
  }
  if (!s) return null;
  const rateFmt = (pos: number) => (pos <= 0 ? tr('不造', 'None') : tr(`${formatPower(spsRateAtPos(pos, v.moduleW))}/年`, `${formatPower(spsRateAtPos(pos, v.moduleW))}/yr`));
  const o = v.orbit, p = v.power;
  return (
    <Card title={tr('太阳能发电卫星（SPS）', 'Solar power satellites (SPS)')}
      subtitle={tr('在地球同步轨道上用月面物料造大型太阳阵，微波送电到地面的整流天线，先抵自家机房的电费，多的卖给世界的 AI 机房。地球只送发射机电子件。', 'Builds large solar arrays in geostationary orbit from lunar material and beams power by microwave to rectennas on the ground. It first offsets your own data centers’ electricity bill; the rest is sold to the world’s AI data centers. Earth only sends the transmitter electronics.')} level={3}>
      <DraftSlider label={tr('SPS 年建造量（发电）', 'SPS built per year (generation)')} value={spsPosOfRate(v.buildRateWPerYear)} min={0} max={SPS_RATE_MAX_POS} step={1}
        format={rateFmt}
        toAction={(pos) => ({ type: 'setSpsBuildRate', wPerYear: spsRateAtPos(pos, v.moduleW) })}
        hint={tr('刻度按对数分档；0 = 不造。套件和算力卫星走同一份发射运力。', 'The scale is logarithmic; 0 = none. Kits use the same launch share as compute satellites.')}
        preview={(pos) => {
          const w = spsRateAtPos(pos, v.moduleW);
          const pv = previewSpsBuild(s, w);
          return (
            <>
              <ValueList label={tr('年建造量预览', 'Preview of the annual build')}>
                <ValueRow label={tr('一年造', 'Built per year')} text={tr(`${formatNumber(pv.kitsPerYear)} 件套件`, `${formatNumber(pv.kitsPerYear)} kits`)} detail={tr(`每件对应发电 ${formatPower(v.moduleW)}，地球送 ${formatMetric(v.moduleEarthKg, 'kg')}`, `Each generates ${formatPower(v.moduleW)}; Earth sends ${formatMetric(v.moduleEarthKg, 'kg')}`)} />
                <ValueRow label={tr('地球送的套件', 'Kits from Earth')} text={formatMetric(pv.earthKgPerYear, 'kg/年')}
                  tone={pv.launchUse !== null && pv.launchUse > 1 ? 'warn' : 'default'}
                  detail={pv.launchKgPerYear > 0
                    ? tr(`占算力卫星运力份额（${formatMetric(pv.launchKgPerYear, 'kg/年')}）的 ${shareOrTimes(pv.launchUse)}，算力卫星自己也要用这份运力`, `${shareOrTimes(pv.launchUse)} of the compute satellite launch share (${formatMetric(pv.launchKgPerYear, 'kg/年')}), which compute satellites need too`)
                    : tr('算力卫星的运力份额是 0：套件发不出去（发射页签调份额）', 'Compute satellites get 0% of launch capacity: kits cannot go up (change the shares in the Launch tab)')} />
                <ValueRow label={tr('月面物料', 'Lunar material')} text={formatMetric(pv.moonKgPerYear.total, 'kg/年')}
                  tone={pv.driverUse !== null && pv.driverUse > 1 ? 'warn' : 'default'}
                  detail={tr(`太阳翼 ${formatMetric(pv.moonKgPerYear.panel, 'kg/年')} · 散热板 ${formatMetric(pv.moonKgPerYear.radiator, 'kg/年')} · 结构件 ${formatMetric(pv.moonKgPerYear.structure, 'kg/年')}；`, `Solar wings ${formatMetric(pv.moonKgPerYear.panel, 'kg/年')} · radiators ${formatMetric(pv.moonKgPerYear.radiator, 'kg/年')} · structure ${formatMetric(pv.moonKgPerYear.structure, 'kg/年')}; `)
                    + tr(`月面投射器现在每年能抛 ${formatMetric(pv.driverKgPerYear, 'kg/年')}${pv.driverUse !== null ? tr(`，占 ${shareOrTimes(pv.driverUse)}`, `, this uses ${shareOrTimes(pv.driverUse)}`) : ''}`, `lunar mass drivers can throw ${formatMetric(pv.driverKgPerYear, 'kg/年')} now${pv.driverUse !== null ? tr(`，占 ${shareOrTimes(pv.driverUse)}`, `, this uses ${shareOrTimes(pv.driverUse)}`) : ''}`)} />
                <ValueRow label={tr('电子件花费', 'Electronics cost')} text={tr(`${formatUsd(pv.txUsdPerYear)}/年`, `${formatUsd(pv.txUsdPerYear)}/yr`)} detail={tr(`每瓦发电 ${formatUsd(v.perW.txUsd)}，记在「在轨卫星」投资线上（不要芯片）`, `${formatUsd(v.perW.txUsd)} per watt generated, charged to the “Orbital satellites” budget line (no chips needed)`)} />
              </ValueList>
              {!pv.fitsGeo && w > 0 && <Hint>{tr(<>地球同步轨道只剩 {formatPower(pv.geoRoomW)} 的发电容量，超出的造不了。</>, <>Geostationary orbit only has room for {formatPower(pv.geoRoomW)} more; anything beyond that cannot be built.</>)}</Hint>}
              {pv.launchUse !== null && pv.launchUse > 1 && <Hint>{tr('套件一年要的运力超过算力卫星的运力份额：套件先装载，算力卫星会被挤到后面。到发射页签调高份额。', 'Kits need more launch capacity a year than the compute satellite share provides. Kits load first, so compute satellites get pushed back. Raise the share in the Launch tab.')}</Hint>}
              {pv.driverUse !== null && pv.driverUse > 1 && <Hint>{tr('月面物料超过投射器现在的吞吐：物料攒不够，套件会一直停在“等物料”。', 'Lunar material needed exceeds what the mass drivers throw now: kits will keep waiting for material.')}</Hint>}
            </>
          );
        }} />
      {v.buildRateWPerYear > 0 && (
        <>
          <ProgressBar label={tr('下一件套件的建造进度', 'Progress on the next kit')} value={v.buildProgress} valueText={formatShareOf(v.buildProgress)} tone="phys" />
          {v.stalledBy !== null && <Hint>{tr(<>下一件造不出来：{SPS_STALL_TEXT[v.stalledBy]}</>, <>The next kit cannot be built: {SPS_STALL_TEXT[v.stalledBy]}</>)}</Hint>}
        </>
      )}
      <ValueList label={tr('SPS 在轨状态', 'SPS in orbit')}>
        <ValueRow label={tr('在轨发电', 'Generation in orbit')} text={formatPower(o.generationW)} tone={o.generationW > 0 ? 'good' : 'muted'}
          detail={tr(`折合 1978 年参考系统的 ${formatNumber(o.satellites)} 颗；算进阶段三的太空功率`, `Equal to ${formatNumber(o.satellites)} satellites of the 1978 reference system; counts toward phase three power in space`)} />
        <ValueRow label={tr('GEO 占用', 'Geostationary orbit use')} text={formatShareOf(v.geo.usedShare)} tone={v.geo.full ? 'bad' : v.geo.usedShare > 0.9 ? 'warn' : 'default'}
          detail={tr(`${formatPower(v.geo.committedW)} / ${formatPower(v.geo.capacityW)}（${formatNumber(v.geo.slots)} 个槽位；在轨、在途、在仓都占）`, `${formatPower(v.geo.committedW)} / ${formatPower(v.geo.capacityW)} (${formatNumber(v.geo.slots)} slots; in orbit, on the way and in the depot all count)`)} />
        <ValueRow label={tr('在途的套件', 'Kits on the way')} text={formatPower(o.inTransit.w)} tone={o.inTransit.w > 0 ? 'warn' : 'muted'} detail={tr(`${formatMetric(o.inTransit.kg, 'kg')}；在待发清单里等火箭`, `${formatMetric(o.inTransit.kg, 'kg')}; on the launch list waiting for a rocket`)} />
        <ValueRow label={tr('在仓的套件', 'Kits in the depot')} text={formatPower(o.inDepot.w)} tone={o.inDepot.w > 0 ? 'warn' : 'muted'} detail={tr(`${formatMetric(o.inDepot.kg, 'kg')}；已到轨道，等月面物料装配`, `${formatMetric(o.inDepot.kg, 'kg')}; in orbit, waiting for lunar material`)} />
        <ValueRow label={tr('累计装配', 'Assembled in total')} text={formatPower(o.cumAssembledW)} detail={tr('2027 年以来装配上的发电合计，不扣老化', 'Total generation assembled since 2027, before aging')} />
        <ValueRow label={tr('在轨质量', 'Mass in orbit')} text={formatMetric(o.massKg, 'kg')} detail={tr(`其中月面物料 ${formatMetric(o.moonKg, 'kg')}，其余是地球送的发射机电子件`, `of which lunar material ${formatMetric(o.moonKg, 'kg')}; the rest is transmitter electronics from Earth`)} />
      </ValueList>
      {v.geo.full && v.stalledBy !== 'geo' && <Hint>{tr('地球同步轨道的 SPS 槽位用满了：在轨的老化腾出槽位前不再造套件。', 'SPS slots in geostationary orbit are full: no more kits are built until aging frees some.')}</Hint>}
      <ValueList label={tr('SPS 送电', 'SPS power delivery')}>
        <ValueRow label={tr('发射天线波束', 'Transmitted beam')} text={formatPower(p.beamW)} detail={tr('发电扣掉地影和空间段损耗（太阳阵 → 微波）', 'Generation minus eclipses and losses in space (solar array → microwave)')} />
        <ValueRow label={tr('整流天线直流', 'Rectenna DC output')} text={formatPower(p.rectennaDcW)} tone={p.rectennaLimited ? 'warn' : 'default'}
          detail={tr(`容量 ${formatPower(p.rectennaCapW)}${p.rectennaCapW > 0 ? tr(`（占地约 ${formatNumber(p.rectennaAreaKm2)} km²）`, ` (about ${formatNumber(p.rectennaAreaKm2)} km² of land)`) : ''}${p.rectennaBuilding > 0 ? tr(` · 另有 ${p.rectennaBuilding} 座在建`, ` · ${p.rectennaBuilding} more under construction`) : ''}`, `Capacity ${formatPower(p.rectennaCapW)}${p.rectennaCapW > 0 ? tr(`（占地约 ${formatNumber(p.rectennaAreaKm2)} km²）`, ` (about ${formatNumber(p.rectennaAreaKm2)} km² of land)`) : ''}${p.rectennaBuilding > 0 ? tr(` · 另有 ${p.rectennaBuilding} 座在建`, ` · ${p.rectennaBuilding} more under construction`) : ''}`)} />
        <ValueRow label={tr('送到地面', 'Delivered to the ground')} text={formatPower(p.deliveredW)} detail={tr(`自用 ${formatPower(p.selfUseW)} + 售出 ${formatPower(p.soldW)}`, `Own use ${formatPower(p.selfUseW)} + sold ${formatPower(p.soldW)}`)} />
        <ValueRow label={tr('自用（抵电费）', 'Own use (offsets the bill)')} text={formatPower(p.selfUseW)} detail={tr('抵自家地面机房开局之后新增的用电', 'Offsets electricity your ground data centers added since the start')} />
        <ValueRow label={tr('售出', 'Sold')} text={formatPower(p.soldW)} detail={tr(`卖给世界的 AI 机房，需求上限 ${formatPower(p.demandCapW)}（按季度市场数据里的世界 AI 用电）`, `Sold to the world’s AI data centers; demand cap ${formatPower(p.demandCapW)} (from world AI electricity use in the quarterly market data)`)} />
        <ValueRow label={tr('弃电', 'Curtailed')} text={formatPower(p.curtailedW)} tone={p.curtailedW > 0 ? 'warn' : 'muted'} detail={tr('整流天线收得下、但自用和售出都用不掉的部分', 'What the rectennas can receive but neither own use nor sales can absorb')} />
        <ValueRow label={tr('电价', 'Electricity price')} text={tr(`${formatUsd(p.priceUsdPerWYear)}/W/年`, `${formatUsd(p.priceUsdPerWYear)}/W/yr`)} detail={tr('世界电费的一个折扣', 'At a discount to the world price')} />
        <ValueRow label={tr('售电年收入', 'Revenue from sales per year')} text={tr(`${formatUsd(p.revenueUsdPerYear)}/年`, `${formatUsd(p.revenueUsdPerYear)}/yr`)} tone={p.revenueUsdPerYear > 0 ? 'good' : 'muted'} detail={tr('按现在的售出量年化，记在「其他收入」里', 'Annualized from current sales, counted under “Other revenue”')} />
      </ValueList>
      {p.rectennaLimited && (
        <Hint>{tr(<>卡在整流天线：波束折合直流 {formatPower(p.rectennaRawDcW)}，整流天线{p.rectennaCapW > 0 ? tr(`只收得下 ${formatPower(p.rectennaCapW)}`, `can take only ${formatPower(p.rectennaCapW)}`) : tr('还没有建成', 'are not built yet')}，差 {formatPower(p.rectennaMissW)} 没接住（电送不到地面就收不到钱）。</>, <>Limited by rectennas: the beam is worth {formatPower(p.rectennaRawDcW)} DC but the rectennas {p.rectennaCapW > 0 ? tr(`只收得下 ${formatPower(p.rectennaCapW)}`, `can take only ${formatPower(p.rectennaCapW)}`) : tr('还没有建成', 'are not built yet')}, so {formatPower(p.rectennaMissW)} is lost (power that does not reach the ground earns nothing).</>)}{/* 两句之间不留空格 */}{tr(<>到公司页签立项「整流天线」加容量{p.rectennaBuilding > 0 ? tr('（已有在建的）', ' (one is under construction)') : ''}。</>, <>Start “Rectenna” in the Company tab to add capacity{p.rectennaBuilding > 0 ? tr('（已有在建的）', ' (one is under construction)') : ''}.</>)}</Hint>
      )}
      {p.curtailedW > 0 && (
        <Hint>{tr(<>卡在需求上限：整流天线收得下、自用也已用满，但世界 AI 机房一年只买得下 {formatPower(p.demandCapW)}，多出的 {formatPower(p.curtailedW)} 弃掉。多造整流天线没有用，要等世界的 AI 用电涨起来。</>, <>Limited by demand: the rectennas can take it and own use is covered, but the world’s AI data centers can only buy {formatPower(p.demandCapW)}, so {formatPower(p.curtailedW)} is curtailed. More rectennas will not help until world AI electricity use grows.</>)}</Hint>
      )}
    </Card>
  );
}
