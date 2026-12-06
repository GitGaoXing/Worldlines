// MoonTab.tsx — 月面页签（阶段三起开放）：基地与电力、月面可用率及三个因子、掩体、月壤产线与封顶、质量投射器、月面库存、
// 地月货运，以及阶段三两个门槛的进度（给“SPS 发电”留了一行）。阶段三之前只显示“要到阶段三”。
// 新项目（月面基地、掩体、产线、电源、储能、投射器）在公司页签立项，规模单位见各项目。读数是情景，不是预测。

import { Card, ProgressBar } from '../components/Basics';
import { selectLunarTab, type LunarTabView } from '../../sim/selectors';
import { formatGameDate } from '../../sim/calendar';
import { formatNumber, formatPct, formatPower } from '../format';
import { useGame } from './session';
import { Hint } from './controls';
import { formatMetric, formatShareOf } from './units';
import { ValueList, ValueRow } from './ValueRow';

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
        <ValueRow label="自主度" text={formatPct(v.autonomy)} detail={v.robPublic ? '机器人已自主' : '还靠地面遥操作（时延大）；地月中继节点能提高'} />
        <ValueRow label="月夜因子" text={formatPct(v.nightFactor)} tone={v.inNight && v.nightFactor < 1 ? 'warn' : 'default'} detail={v.inNight ? '现在是月夜' : '现在是白天'} />
        <ValueRow label="剂量因子" text={formatPct(v.doseFactor)} detail="掩体盖得越全越高" />
      </ValueList>
    </Card>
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
      <ProgressBar label="太空功率" value={v.spacePowerTargetW > 0 ? v.spacePowerW / v.spacePowerTargetW : 0}
        valueText={`${formatPower(v.spacePowerW)} / ${formatPower(v.spacePowerTargetW)}`} />
      <ValueList label="太空功率的组成">
        <ValueRow label="在轨卫星发电" text={formatPower(v.spacePowerParts.orbitalW)} />
        <ValueRow label="月面电源" text={formatPower(v.spacePowerParts.lunarW)} />
        <ValueRow label="SPS 发电（地球同步轨道）" text={v.spsPowerW === null ? '—' : formatPower(v.spsPowerW)} tone="muted" detail="太阳能发电卫星，还没开放" />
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
