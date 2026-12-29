// MoonTab.tsx — 月面页签（阶段三起开放）：基地与电力、月面可用率及三个因子、掩体、月壤产线与封顶、质量投射器、月面库存、
// 地月货运，以及阶段三两个门槛的进度（太空功率含 SPS 发电）。阶段三之前只显示“要到阶段三”。
// 新项目（月面基地、掩体、产线、电源、储能、投射器）在公司页签立项，规模单位见各项目。读数是情景，不是预测。

import { Card, ProgressBar } from '../components/Basics';
import { selectLunarTab, type LunarTabView } from '../../sim/selectors';
import { formatNumber, formatPct, formatPower, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { ConfirmAction, Hint } from './controls';
import { formatDays, formatMetric, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { t as tr } from '../i18n/lang';
import { formatGameDate } from '../i18n/simText';
import { previewEquity, previewRelatedParty } from './previews';

/** 自主度的说明只看两个条件：机器人里程碑公开了没有（robPublic）、读数本身（autonomy 与它同一时刻算出，见 selectLunarTab）。
 *  先看读数：公开了但读数不到 100% 时是机器人还没落地（ROB 提前布局的规则，见 lunar.lunarAutonomy），不说“完全自主”（合并时补，调度方）。 */
export function autonomyText(v: Pick<LunarTabView, 'robPublic' | 'autonomy'>): string {
  if (v.robPublic && v.autonomy >= 1) return tr('机器人里程碑已公开，月面机器人完全自主', 'The robotics milestone is public: lunar robots are fully autonomous');
  if (v.robPublic) return tr('机器人里程碑已公开，但机器人还没在月面落地：眼下仍靠地面遥操作', 'The robotics milestone is public, but no robots have landed on the Moon yet: still run by teleoperation from Earth');
  if (v.autonomy >= 1) return tr('遥操作的效率已经到顶（100%）', 'Teleoperation is at its best (100%)');
  return tr('还靠地面遥操作（时延大）；地月中继节点能提高；机器人里程碑公开、机器人落地后变成 100%', 'Still teleoperated from Earth (long delay). Earth–Moon relay nodes improve it; it becomes 100% once the robotics milestone is public and robots have landed');
}

function BaseCard({ v }: { v: LunarTabView }) {
  const b = v.base;
  return (
    <Card title={tr('月面基地与可用率', 'Moon base and availability')} subtitle={tr('可用率 = 自主度 × 月夜因子 × 剂量因子，乘进月面产线和投射器。基地没建成时为 0。', 'Availability = autonomy × lunar-night factor × dose factor, applied to the lunar lines and mass drivers. It is 0 until the base is built.')} level={3}>
      <ValueList label={tr('基地', 'Base')}>
        <ValueRow label={tr('基地', 'Base')} text={b.built ? tr('已建成', 'Built') : tr('未建成', 'Not built')} tone={b.built ? 'good' : 'muted'}
          detail={b.built && b.onlineDay !== null ? tr(`${formatGameDate(b.onlineDay)} 上线`, `Online ${formatGameDate(b.onlineDay)}`) : tr('公司页签立项「月面基地」', 'Start “Moon base” in the Company tab')} />
        <ValueRow label={tr('发电', 'Power generation')} text={formatPower(b.powerW)} detail={tr(`极地站址占 ${formatPct(b.polarShare)}，其余在非极地，要过 14 天月夜`, `${formatPct(b.polarShare)} is at polar sites; the rest is elsewhere and has to get through the 14-day lunar night`)} />
        <ValueRow label={tr('储能', 'Energy storage')} text={`${formatPower(b.storageWh)}h`} detail={b.polarShare < 1 ? tr(`过一个月夜要 ${formatPower(v.nightNeedWh)}h`, `One lunar night needs ${formatPower(v.nightNeedWh)}h`) : tr('全在极地，不用过月夜', 'All at the poles, no lunar night to get through')} />
      </ValueList>
      <ValueList label={tr('月面可用率', 'Availability on the Moon')}>
        <ValueRow label={tr('可用率', 'Availability')} text={formatPct(v.availability)} tone={v.availability < 0.5 ? 'warn' : 'default'} />
        <ValueRow label={tr('自主度', 'Autonomy')} text={formatPct(v.autonomy)} detail={autonomyText(v)} />
        <ValueRow label={tr('月夜因子', 'Lunar-night factor')} text={formatPct(v.nightFactor)} tone={v.inNight && v.nightFactor < 1 ? 'warn' : 'default'} detail={v.inNight ? tr('现在是月夜', 'It is lunar night now') : tr('现在是白天', 'It is daytime now')} />
        <ValueRow label={tr('剂量因子', 'Dose factor')} text={formatPct(v.doseFactor)} detail={tr('掩体盖得越全越高', 'Higher with more shelter coverage')} />
      </ValueList>
    </Card>
  );
}

/** （M4 修复 G2，R-38）掩体的钱：Boring 自己的现金付、不受资本计划管；不够 warnDays 天时警告，给关联交易和 Boring 私募两个入口。 */
function BoringFunds({ v }: { v: LunarTabView }) {
  const f = v.boring;
  const s = gameStore.state;
  const low = f.runwayDays !== null && f.runwayDays < f.warnDays;
  const rp = s && f.transferUsd !== null ? previewRelatedParty(s, 'spacex', 'boring', f.transferUsd) : null;
  const eq = s && f.equityUsd !== null ? previewEquity(s, 'boring', f.equityUsd) : null;
  const pay = f.transferUsd ?? 0, er = f.equityUsd ?? 0;
  return (
    <>
      <ValueList label={tr('掩体的钱', 'Paying for shelters')}>
        <ValueRow label={tr('Boring 现金', 'Boring’s cash')} text={formatUsd(f.cashUsd)} tone={f.stalled ? 'bad' : low ? 'warn' : 'default'}
          detail={f.runwayDays !== null
            ? tr(`够在建掩体 ${formatDays(f.runwayDays)}（每天 ${formatUsd(f.dailyUsd)}）；掩体由 Boring 自己的现金付，不受资本计划管`, `Covers the shelters under construction for ${formatDays(f.runwayDays)} (${formatUsd(f.dailyUsd)} a day). Shelters are paid from Boring’s own cash, outside the capital plan`)
            : tr('没有在建的掩体项目；掩体由 Boring 自己的现金付，不受资本计划管', 'No shelters under construction. They are paid from Boring’s own cash, outside the capital plan')} />
      </ValueList>
      {f.stalled && <Hint>{tr('掩体缺钱停工：Boring 的现金用完了，在建掩体今天一分钱没拨到。给 Boring 注资才能复工。', 'Shelter work has stopped for lack of money: Boring’s cash is gone and nothing was paid today. Put money into Boring to resume.')}</Hint>}
      {!f.stalled && low && <Hint>{tr(<>Boring 的现金不够在建掩体 {f.warnDays} 天了，花完掩体就停工。</>, <>Boring’s cash covers less than {f.warnDays} days of shelter construction; work stops when it runs out.</>)}</Hint>}
      {(f.stalled || low) && f.topUpUsd > 0 && (
        <>
          <p class="fineprint">{tr(<>补到够 {formatDays(f.topUpDays)}还差 {formatUsd(f.topUpUsd)}。</>, <>{formatUsd(f.topUpUsd)} short of covering {formatDays(f.topUpDays)}.</>)}</p>
          {rp && (
            <ConfirmAction label={tr(`SpaceX 付掘进款 ${formatUsd(pay)}（关联交易）`, `SpaceX pays ${formatUsd(pay)} for tunneling (related party)`)} disabled={rp.blocked !== null} variant="primary"
              question={tr(`确认由 SpaceX 按关联交易（供货结算）付给 Boring ${formatUsd(pay)}？本年关联交易累计将是 ${formatUsd(rp.yearAfterUsd)}，额度 ${formatUsd(rp.limitUsd)}。`, `Have SpaceX pay Boring ${formatUsd(pay)} as a related-party supply payment? That brings this year’s related-party total to ${formatUsd(rp.yearAfterUsd)}, against a limit of ${formatUsd(rp.limitUsd)}.`)}
              confirmLabel={tr('确认付款', 'Confirm payment')} action={{ type: 'relatedPartyTransfer', from: 'spacex', to: 'boring', usd: pay, kind: 'supply' }} />
          )}
          {eq && (
            <ConfirmAction label={tr(`Boring 私募 ${formatUsd(er)}`, `Boring private placement ${formatUsd(er)}`)} disabled={eq.blocked !== null}
              question={tr(`确认 Boring 私募？卖出 ${formatUsd(er)} 市值的新股，到账 ${formatUsd(eq.netUsd)}，老股东稀释 ${formatPct(eq.dilutionShare, { decimals: 2 })}，不能撤回。`, `Confirm a private placement by Boring? Sell ${formatUsd(er)} of new shares, receive ${formatUsd(eq.netUsd)}, dilute existing holders by ${formatPct(eq.dilutionShare, { decimals: 2 })}. This cannot be undone.`)}
              confirmLabel={tr('确认私募', 'Confirm placement')} action={{ type: 'raiseEquity', entity: 'boring', usd: er }} />
          )}
          {!rp && !eq && <p class="fineprint">{tr('今年的关联交易额度和本季度的 Boring 私募额度都用完了：可以在公司页签的融资里超额划转（会被罚款）。', 'This year’s related-party limit and this quarter’s placement room for Boring are both used up. You can still transfer over the limit under Funding in the Company tab (with a fine).')}</p>}
        </>
      )}
    </>
  );
}

function ShelterCard({ v }: { v: LunarTabView }) {
  const sh = v.shelter;
  return (
    <Card title={tr('掩体', 'Shelters')} subtitle={tr('Boring 在月面挖掩体，挡辐射、护设备过月夜。需要的体积随基地发电增长。', 'Boring digs shelters on the Moon to block radiation and protect equipment at night. The volume needed grows with the base’s power.')} level={3}>
      <ProgressBar label={tr('掩体覆盖率', 'Shelter coverage')} value={sh.coverage} valueText={formatPct(sh.coverage)} tone="phys" />
      <ValueList label={tr('掩体', 'Shelters')}>
        <ValueRow label={tr('已掘出 / 需要', 'Dug / needed')} text={`${formatNumber(sh.shieldedM3)} / ${formatNumber(sh.needM3)} m³`} detail={tr(`订下 ${formatNumber(sh.volumeM3)} m³ · 掘进机 ${formatNumber(sh.machines)} 台`, `${formatNumber(sh.volumeM3)} m³ ordered · ${formatNumber(sh.machines)} boring machines`)} />
      </ValueList>
      <BoringFunds v={v} />
    </Card>
  );
}

function IndustryCard({ v }: { v: LunarTabView }) {
  const p = v.plants, d = v.drivers;
  const capped = p.total > 0 && p.capKgPerYear < p.total * 1.0001;
  return (
    <Card title={tr('月壤产线与投射器', 'Regolith lines and mass drivers')} subtitle={tr('产线会自复制，增长受月面 Optimus、剩余电力和地球送来的物资封顶；造好的物料由质量投射器抛上轨道。', 'The lines replicate themselves, capped by Optimus on the Moon, spare power and supplies from Earth. Mass drivers throw the material into orbit.')} level={3}>
      <ValueList label={tr('月壤产线', 'Regolith lines')}>
        <ValueRow label={tr('太阳翼产线', 'Solar wing line')} text={formatMetric(p.panel, 'kg/年')} />
        <ValueRow label={tr('散热板产线', 'Radiator line')} text={formatMetric(p.radiator, 'kg/年')} />
        <ValueRow label={tr('结构件产线', 'Structure line')} text={formatMetric(p.structure, 'kg/年')} />
        <ValueRow label={tr('自复制封顶', 'Self-replication cap')} text={formatMetric(p.capKgPerYear, 'kg/年')} tone={capped ? 'warn' : 'default'}
          detail={tr(`取 Optimus、电力、物资三者最小；月面 Optimus ${formatMetric(v.optimusOnMoon, '台')} · 产线电力系数 ${formatPct(p.powerFactor)}`, `The smallest of Optimus, power and supplies; Optimus on the Moon ${formatMetric(v.optimusOnMoon, '台')} · line power factor ${formatPct(p.powerFactor)}`)} />
      </ValueList>
      <ValueList label={tr('质量投射器', 'Mass drivers')}>
        <ValueRow label={tr('投射器', 'Drivers')} text={tr(`${d.count} 个项目`, `${d.count} built`)} detail={tr(`额定吞吐 ${formatMetric(d.ratedKgPerYear, 'kg/年')} · 额定耗电 ${formatPower(d.powerW)}`, `Rated throughput ${formatMetric(d.ratedKgPerYear, 'kg/年')} · rated power ${formatPower(d.powerW)}`)} />
        <ValueRow label={tr('实际吞吐', 'Actual throughput')} text={formatMetric(d.throughputKgPerYear, 'kg/年')} detail={tr(`电力系数 ${formatPct(d.powerFactor)}（乘月夜因子）`, `Power factor ${formatPct(d.powerFactor)} (times the lunar-night factor)`)} tone={d.powerFactor < 1 ? 'warn' : 'default'} />
      </ValueList>
      {d.powerFactor < 1 && <Hint>{tr('投射器耗电超过基地发电，吞吐被电力卡住：加月面电源。', 'The drivers need more power than the base makes, so power limits throughput: add power on the Moon.')}</Hint>}
      <ValueList label={tr('月面库存与累计', 'Stock and totals on the Moon')}>
        <ValueRow label={tr('月面库存', 'Stock on the Moon')} text={formatMetric(v.stockKg.total, 'kg')} detail={tr(`太阳翼 ${formatMetric(v.stockKg.panel, 'kg')} · 散热板 ${formatMetric(v.stockKg.radiator, 'kg')} · 结构件 ${formatMetric(v.stockKg.structure, 'kg')}`, `Solar wings ${formatMetric(v.stockKg.panel, 'kg')} · radiators ${formatMetric(v.stockKg.radiator, 'kg')} · structure ${formatMetric(v.stockKg.structure, 'kg')}`)} />
        <ValueRow label={tr('地球送来的物资', 'Supplies from Earth')} text={formatMetric(v.cargoStockKg, 'kg')} detail={tr('芯片、电子件；产线自复制要消耗它', 'Chips and electronics; self-replication of the lines uses them up')} />
        <ValueRow label={tr('累计造出 / 投射 / 损失', 'Made / launched / lost in total')} text={formatMetric(v.cum.builtKg, 'kg')} detail={tr(`投射上轨 ${formatMetric(v.cum.launchedKg, 'kg')} · 投射损失 ${formatMetric(v.cum.lostKg, 'kg')}`, `Thrown into orbit ${formatMetric(v.cum.launchedKg, 'kg')} · lost on the way ${formatMetric(v.cum.lostKg, 'kg')}`)} />
        <ValueRow label={tr('地月货运', 'Moon cargo')} text={tr(`${formatShareOf(v.cargo.share)} 运力`, `${formatShareOf(v.cargo.share)} of launch capacity`)} detail={tr(`累计送到月面 ${formatMetric(v.cargo.deliveredKg, 'kg')}；一次要 ${formatNumber(v.cargo.cislunarMultiplier)} 架次（发射页签调份额）`, `Delivered to the Moon so far ${formatMetric(v.cargo.deliveredKg, 'kg')}; each delivery takes ${formatNumber(v.cargo.cislunarMultiplier)} flights (set the share in the Launch tab)`)} />
      </ValueList>
    </Card>
  );
}

function ThresholdCard({ v }: { v: LunarTabView }) {
  return (
    <Card title={tr('阶段三门槛', 'Phase three thresholds')} level={3}>
      <ProgressBar label={tr('新增在轨质量来自月球', 'New orbital mass from the Moon')} value={v.moonMassShareTarget > 0 ? v.moonMassShare / v.moonMassShareTarget : 0}
        valueText={`${formatShareOf(v.moonMassShare)} / ${formatShareOf(v.moonMassShareTarget)}`} />
      <p class="fineprint">{tr('口径：近 364 天装配进卫星（算力卫星与 SPS）的月面质量 ÷（它 + 同期从地球送上轨道的质量）。只投射上轨道、还没装进卫星的月面物料不算。', 'Definition: lunar mass assembled into satellites (compute satellites and SPS) over the last 364 days ÷ (that + mass launched from Earth to orbit in the same period). Lunar material that is in orbit but not yet part of a satellite does not count.')}{/* 两句之间不留空格
        */}{tr(<>现在窗口里：月面 {formatMetric(v.moonMassWindow.moonKg, 'kg')}，地球 {formatMetric(v.moonMassWindow.earthKg, 'kg')}。</>, <> In the window now: Moon {formatMetric(v.moonMassWindow.moonKg, 'kg')}, Earth {formatMetric(v.moonMassWindow.earthKg, 'kg')}.</>)}</p>
      <ProgressBar label={tr('太空功率', 'Power in space')} value={v.spacePowerTargetW > 0 ? v.spacePowerW / v.spacePowerTargetW : 0}
        valueText={`${formatPower(v.spacePowerW)} / ${formatPower(v.spacePowerTargetW)}`} />
      <ValueList label={tr('太空功率的组成', 'What makes up power in space')}>
        <ValueRow label={tr('在轨计算卫星发电', 'Compute satellites in orbit')} text={formatPower(v.spacePowerParts.orbitalW)} />
        <ValueRow label={tr('SPS 发电', 'SPS generation')} text={formatPower(v.spacePowerParts.spsW)} tone={v.spacePowerParts.spsW > 0 ? 'default' : 'muted'}
          detail={tr('地球同步轨道上太阳能发电卫星的太阳阵发电；在建造页签的 SPS 卡里造', 'Generated by the solar arrays of solar power satellites in geostationary orbit; built on the SPS card in the Build tab')} />
        <ValueRow label={tr('月面电源', 'Power on the Moon')} text={formatPower(v.spacePowerParts.lunarW)} />
        <ValueRow label={tr('合计（太空功率）', 'Total (power in space)')} text={formatPower(v.spacePowerW)} detail={tr('三项相加', 'Sum of the three')} />
      </ValueList>
    </Card>
  );
}

export function MoonTab() {
  const v = useGame(selectLunarTab);
  if (!v) return null;
  if (!v.open) {
    return (
      <div class="tab-body">
        <Card title={tr('月面', 'Moon')} level={3}>
          <p class="fineprint">{tr(<>{v.lockedReason}。阶段二的门槛达成后进入阶段三，这里会显示月面基地、产线、投射器和阶段三门槛。</>, <>{v.lockedReason}. Once the phase two thresholds are met you enter phase three, and this tab shows the Moon base, production lines, mass drivers and phase three thresholds.</>)}</p>
        </Card>
      </div>
    );
  }
  return (
    <div class="tab-body">
      <BaseCard v={v} />
      <ShelterCard v={v} />
      <IndustryCard v={v} />
      <ThresholdCard v={v} />
      <p class="fineprint">{tr('数都是这局游戏里的情景，不是预测。', 'All figures are a scenario inside this game, not forecasts.')}</p>
    </div>
  );
}
