// MoonTab.tsx — 月面页签（阶段三起开放）：基地与电力、月面可用率及三个因子、掩体、月壤产线与封顶、质量投射器、月面库存、
// 地月货运，以及阶段三两个门槛的进度（太空功率含 SPS 发电）。阶段三之前只显示“要到阶段三”。
// 新项目（月面基地、掩体、产线、电源、储能、投射器）在公司页签立项，规模单位见各项目。读数是情景，不是预测。

import { Card, ProgressBar } from '../components/Basics';
import { previewEquity, previewRelatedParty, selectLunarTab, type LunarTabView } from '../../sim/selectors';
import { formatGameDate } from '../../sim/calendar';
import { formatNumber, formatPct, formatPower, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { ConfirmAction, Hint } from './controls';
import { formatDays, formatMetric, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';

/** 自主度的说明只看两个条件：机器人里程碑公开了没有（robPublic）、读数本身（autonomy 与它同一时刻算出，见 selectLunarTab）。
 *  先看读数：公开了但读数不到 100% 时是机器人还没落地（ROB 提前布局的规则，见 lunar.lunarAutonomy），不说“完全自主”（合并时补，调度方）。 */
export function autonomyText(v: Pick<LunarTabView, 'robPublic' | 'autonomy'>): string {
  if (v.robPublic && v.autonomy >= 1) return '机器人里程碑已公开，月面机器人完全自主';
  if (v.robPublic) return '机器人里程碑已公开，但机器人还没在月面落地：眼下仍靠地面遥操作';
  if (v.autonomy >= 1) return '遥操作的效率已经到顶（100%）';
  return '还靠地面遥操作（时延大）；地月中继节点能提高；机器人里程碑公开、机器人落地后变成 100%';
}

function BaseCard({ v }: { v: LunarTabView }) {
  const b = v.base;
  return (
    <Card title="月面基地与可用率" subtitle="可用率 = 自主度 × 月夜因子 × 剂量因子，乘进月面产线和投射器。基地没建成时为 0。" level={3}>
      <ValueList label="基地">
        <ValueRow label="基地" text={b.built ? '已建成' : '未建成'} tone={b.built ? 'good' : 'muted'}
          detail={b.built && b.onlineDay !== null ? `${formatGameDate(b.onlineDay)} 上线` : '公司页签立项「月面基地」'} />
        <ValueRow label="发电" text={formatPower(b.powerW)} detail={`极地站址占 ${formatPct(b.polarShare)}，其余在非极地，要过 14 天月夜`} />
        <ValueRow label="储能" text={`${formatPower(b.storageWh)}h`} detail={b.polarShare < 1 ? `过一个月夜要 ${formatPower(v.nightNeedWh)}h` : '全在极地，不用过月夜'} />
      </ValueList>
      <ValueList label="月面可用率">
        <ValueRow label="可用率" text={formatPct(v.availability)} tone={v.availability < 0.5 ? 'warn' : 'default'} />
        <ValueRow label="自主度" text={formatPct(v.autonomy)} detail={autonomyText(v)} />
        <ValueRow label="月夜因子" text={formatPct(v.nightFactor)} tone={v.inNight && v.nightFactor < 1 ? 'warn' : 'default'} detail={v.inNight ? '现在是月夜' : '现在是白天'} />
        <ValueRow label="剂量因子" text={formatPct(v.doseFactor)} detail="掩体盖得越全越高" />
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
  const tr = f.transferUsd ?? 0, er = f.equityUsd ?? 0;
  return (
    <>
      <ValueList label="掩体的钱">
        <ValueRow label="Boring 现金" text={formatUsd(f.cashUsd)} tone={f.stalled ? 'bad' : low ? 'warn' : 'default'}
          detail={f.runwayDays !== null
            ? `够在建掩体 ${formatDays(f.runwayDays)}（每天 ${formatUsd(f.dailyUsd)}）；掩体由 Boring 自己的现金付，不受资本计划管`
            : '没有在建的掩体项目；掩体由 Boring 自己的现金付，不受资本计划管'} />
      </ValueList>
      {f.stalled && <Hint>掩体缺钱停工：Boring 的现金用完了，在建掩体今天一分钱没拨到。给 Boring 注资才能复工。</Hint>}
      {!f.stalled && low && <Hint>Boring 的现金不够在建掩体 {f.warnDays} 天了，花完掩体就停工。</Hint>}
      {(f.stalled || low) && f.topUpUsd > 0 && (
        <>
          <p class="fineprint">补到够 {formatDays(f.topUpDays)}还差 {formatUsd(f.topUpUsd)}。</p>
          {rp && (
            <ConfirmAction label={`SpaceX 付掘进款 ${formatUsd(tr)}（关联交易）`} disabled={rp.blocked !== null} variant="primary"
              question={`确认由 SpaceX 按关联交易（供货结算）付给 Boring ${formatUsd(tr)}？本年关联交易累计将是 ${formatUsd(rp.yearAfterUsd)}，额度 ${formatUsd(rp.limitUsd)}。`}
              confirmLabel="确认付款" action={{ type: 'relatedPartyTransfer', from: 'spacex', to: 'boring', usd: tr, kind: 'supply' }} />
          )}
          {eq && (
            <ConfirmAction label={`Boring 私募 ${formatUsd(er)}`} disabled={eq.blocked !== null}
              question={`确认 Boring 私募？卖出 ${formatUsd(er)} 市值的新股，到账 ${formatUsd(eq.netUsd)}，老股东稀释 ${formatPct(eq.dilutionShare, { decimals: 2 })}，不能撤回。`}
              confirmLabel="确认私募" action={{ type: 'raiseEquity', entity: 'boring', usd: er }} />
          )}
          {!rp && !eq && <p class="fineprint">今年的关联交易额度和本季度的 Boring 私募额度都用完了：可以在公司页签的融资里超额划转（会被罚款）。</p>}
        </>
      )}
    </>
  );
}

function ShelterCard({ v }: { v: LunarTabView }) {
  const sh = v.shelter;
  return (
    <Card title="掩体" subtitle="Boring 在月面挖掩体，挡辐射、护设备过月夜。需要的体积随基地发电增长。" level={3}>
      <ProgressBar label="掩体覆盖率" value={sh.coverage} valueText={formatPct(sh.coverage)} tone="phys" />
      <ValueList label="掩体">
        <ValueRow label="已掘出 / 需要" text={`${formatNumber(sh.shieldedM3)} / ${formatNumber(sh.needM3)} m³`} detail={`订下 ${formatNumber(sh.volumeM3)} m³ · 掘进机 ${formatNumber(sh.machines)} 台`} />
      </ValueList>
      <BoringFunds v={v} />
    </Card>
  );
}

function IndustryCard({ v }: { v: LunarTabView }) {
  const p = v.plants, d = v.drivers;
  const capped = p.total > 0 && p.capKgPerYear < p.total * 1.0001;
  return (
    <Card title="月壤产线与投射器" subtitle="产线会自复制，增长受月面 Optimus、剩余电力和地球送来的物资封顶；造好的物料由质量投射器抛上轨道。" level={3}>
      <ValueList label="月壤产线">
        <ValueRow label="太阳翼产线" text={formatMetric(p.panel, 'kg/年')} />
        <ValueRow label="散热板产线" text={formatMetric(p.radiator, 'kg/年')} />
        <ValueRow label="结构件产线" text={formatMetric(p.structure, 'kg/年')} />
        <ValueRow label="自复制封顶" text={formatMetric(p.capKgPerYear, 'kg/年')} tone={capped ? 'warn' : 'default'}
          detail={`取 Optimus、电力、物资三者最小；月面 Optimus ${formatMetric(v.optimusOnMoon, '台')} · 产线电力系数 ${formatPct(p.powerFactor)}`} />
      </ValueList>
      <ValueList label="质量投射器">
        <ValueRow label="投射器" text={`${d.count} 个项目`} detail={`额定吞吐 ${formatMetric(d.ratedKgPerYear, 'kg/年')} · 额定耗电 ${formatPower(d.powerW)}`} />
        <ValueRow label="实际吞吐" text={formatMetric(d.throughputKgPerYear, 'kg/年')} detail={`电力系数 ${formatPct(d.powerFactor)}（乘月夜因子）`} tone={d.powerFactor < 1 ? 'warn' : 'default'} />
      </ValueList>
      {d.powerFactor < 1 && <Hint>投射器耗电超过基地发电，吞吐被电力卡住：加月面电源。</Hint>}
      <ValueList label="月面库存与累计">
        <ValueRow label="月面库存" text={formatMetric(v.stockKg.total, 'kg')} detail={`太阳翼 ${formatMetric(v.stockKg.panel, 'kg')} · 散热板 ${formatMetric(v.stockKg.radiator, 'kg')} · 结构件 ${formatMetric(v.stockKg.structure, 'kg')}`} />
        <ValueRow label="地球送来的物资" text={formatMetric(v.cargoStockKg, 'kg')} detail="芯片、电子件；产线自复制要消耗它" />
        <ValueRow label="累计造出 / 投射 / 损失" text={formatMetric(v.cum.builtKg, 'kg')} detail={`投射上轨 ${formatMetric(v.cum.launchedKg, 'kg')} · 投射损失 ${formatMetric(v.cum.lostKg, 'kg')}`} />
        <ValueRow label="地月货运" text={`${formatShareOf(v.cargo.share)} 运力`} detail={`累计送到月面 ${formatMetric(v.cargo.deliveredKg, 'kg')}；一次要 ${formatNumber(v.cargo.cislunarMultiplier)} 架次（发射页签调份额）`} />
      </ValueList>
    </Card>
  );
}

function ThresholdCard({ v }: { v: LunarTabView }) {
  return (
    <Card title="阶段三门槛" level={3}>
      <ProgressBar label="新增在轨质量来自月球" value={v.moonMassShareTarget > 0 ? v.moonMassShare / v.moonMassShareTarget : 0}
        valueText={`${formatShareOf(v.moonMassShare)} / ${formatShareOf(v.moonMassShareTarget)}`} />
      <p class="fineprint">
        口径：近 364 天装配进卫星（算力卫星与 SPS）的月面质量 ÷（它 + 同期从地球送上轨道的质量）。只投射上轨道、还没装进卫星的月面物料不算。{/* 两句之间不留空格
        */}现在窗口里：月面 {formatMetric(v.moonMassWindow.moonKg, 'kg')}，地球 {formatMetric(v.moonMassWindow.earthKg, 'kg')}。
      </p>
      <ProgressBar label="太空功率" value={v.spacePowerTargetW > 0 ? v.spacePowerW / v.spacePowerTargetW : 0}
        valueText={`${formatPower(v.spacePowerW)} / ${formatPower(v.spacePowerTargetW)}`} />
      <ValueList label="太空功率的组成">
        <ValueRow label="在轨计算卫星发电" text={formatPower(v.spacePowerParts.orbitalW)} />
        <ValueRow label="SPS 发电" text={formatPower(v.spacePowerParts.spsW)} tone={v.spacePowerParts.spsW > 0 ? 'default' : 'muted'}
          detail="地球同步轨道上太阳能发电卫星的太阳阵发电；在建造页签的 SPS 卡里造" />
        <ValueRow label="月面电源" text={formatPower(v.spacePowerParts.lunarW)} />
        <ValueRow label="合计（太空功率）" text={formatPower(v.spacePowerW)} detail="三项相加" />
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
        <Card title="月面" level={3}>
          <p class="fineprint">{v.lockedReason}。阶段二的门槛达成后进入阶段三，这里会显示月面基地、产线、投射器和阶段三门槛。</p>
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
      <p class="fineprint">数都是这局游戏里的情景，不是预测。</p>
    </div>
  );
}
