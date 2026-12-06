// BuildTab.tsx — 建造页签。U0 只放只读概要（证明 selectBuildTab 的数据通了）；
// 第二波在这里做：卫星质量配比滑杆、产线、地面机房与并网、芯片订单、瓶颈分析。

import { Card } from '../components/Basics';
import { selectBuildTab } from '../../sim/selectors';
import { SAT_CONSTRAINT_LABELS } from '../../sim/bottleneck';
import { formatNumber, formatPct } from '../format';
import { useGame } from './session';
import { ValueList, ValueRow } from './ValueRow';

export function BuildTab() {
  const v = useGame(selectBuildTab);
  if (!v) return null;
  const d = v.design;
  return (
    <div class="tab-body">
      <Card title="算力卫星（当前设计）" level={3}>
        <ValueList label="卫星设计">
          <ValueRow label="整星质量" value={d.massKg} unit="kg" />
          <ValueRow label="有效功率" value={d.effectiveW} unit="W" detail={`卡在${SAT_CONSTRAINT_LABELS[d.binding]}`} />
          <ValueRow label="在轨卫星" value={v.fleet.satellites} unit="颗" />
          <ValueRow label="在轨有效功率" value={v.fleet.effectiveW} unit="W" />
          <ValueRow label="年产 / 产线上限" text={`${formatNumber(v.productionPerYear)} / ${formatNumber(v.lineCapacityPerYear)} 颗/年`} />
        </ValueList>
      </Card>
      <Card title="地面与芯片" level={3}>
        <ValueList label="地面与芯片">
          <ValueRow label="地面有效功率" value={v.groundTotals.effectiveW} unit="W" />
          <ValueRow label="并网排队" value={v.groundTotals.queuedW} unit="W" />
          <ValueRow label="芯片库存" value={v.chips.inventoryW} unit="W" />
          <ValueRow label="芯片配额" value={v.chips.quotaWPerYear} unit="W/年" />
        </ValueList>
      </Card>
      <Card title="集团瓶颈" level={3}>
        <ValueList label="各约束的利用率">
          {v.bottleneck.group.readings.map((r) => (
            <ValueRow label={r.label} text={formatPct(Math.max(0, r.utilization))}
              tone={r.key === v.bottleneck.group.binding && v.bottleneck.group.isBinding ? 'warn' : 'default'} />
          ))}
        </ValueList>
      </Card>
      <p class="fineprint">设计滑杆、产线与机房的操作随第二波接入。</p>
    </div>
  );
}
