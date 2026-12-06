// LaunchTab.tsx — 发射页签。U0 只放只读概要（证明 selectLaunchTab 的数据通了）；
// 第二波在这里做：发射计划（年飞行次数、载荷分配）、机队与复用、入轨成本曲线、加注任务。

import { Card } from '../components/Basics';
import { selectLaunchTab } from '../../sim/selectors';
import { useGame } from './session';
import { ValueList, ValueRow } from './ValueRow';

export function LaunchTab() {
  const v = useGame(selectLaunchTab);
  if (!v) return null;
  return (
    <div class="tab-body">
      <Card title="Starship" level={3}>
        <ValueList label="Starship 概要">
          <ValueRow label="入轨成本" value={v.costPerKg} unit="美元/kg" />
          <ValueRow label="计划年飞行" value={v.targetFlightsPerYear} unit="次/年" />
          <ValueRow label="发射台" value={v.pads} unit="座" />
          <ValueRow label="本局飞行 / 失败" text={`${v.flightsGame} / ${v.failures} 次`} />
          <ValueRow label="单船最多复飞" value={v.maxShipReflights} unit="次" />
          <ValueRow label="在轨加注" value={v.refuelsDone} unit="次" />
          <ValueRow label="复飞 · 加注" text={`${v.reflightUnlocked ? '已解锁' : '未解锁'} · ${v.refuelUnlocked ? '已解锁' : '未解锁'}`} tone="muted" />
          {v.standDownUntil !== null && <ValueRow label="停飞调查中" text="是" tone="bad" />}
        </ValueList>
      </Card>
      <Card title="载荷" level={3}>
        <ValueList label="载荷">
          <ValueRow label="待发射的算力卫星" value={v.waitingKg} unit="kg" />
          <ValueRow label="累计送入轨道：算力卫星" value={v.cumDeliveredKg.orbitalCompute} unit="kg" />
          <ValueRow label="累计送入轨道：Starlink" value={v.cumDeliveredKg.starlink} unit="kg" />
          <ValueRow label="Falcon 年发射" value={v.falcon.flightsPerYear} unit="次/年" />
        </ValueList>
      </Card>
      <p class="fineprint">发射计划的操作随第二波接入。</p>
    </div>
  );
}
