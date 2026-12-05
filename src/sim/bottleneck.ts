// bottleneck.ts — 瓶颈分析：卫星层面是 min() 取到的发电、散热还是芯片；集团层面是资金、芯片、电力、发射、人手里最紧的一环。
// 纯函数。UI 的瓶颈提示、历史缓冲、默认策略（“优先补当前瓶颈”）共用。
//
// 集团层面的读数来自各模块每天更新的 Pressure（ids.ts）：
//   资金 finance.pressure（美元/日：想花 vs 花到）   芯片 chips.pressure（W/年）   电力 ground.pressure（W）
//   发射 launch.pressure（kg/年）                     人手 companies.labour（人年/年，M2 占位）
// 利用率 = 需求 / 供给，最大的那个就是瓶颈；利用率 ≥ BOTTLENECK_BIND_UTILIZATION 才算“正在卡”。并列时按 GROUP_CONSTRAINTS 的顺序。

import { BOTTLENECK_BIND_UTILIZATION } from '../data/balance';
import { GROUP_CONSTRAINTS, GROUP_CONSTRAINT_LABELS, type GroupConstraint, type Pressure } from './ids';
import { specBinding, specEffectiveW, satSpec, currentSatTech } from './orbital';
import { bindingConstraint, type Constraint } from './physics';
import type { GameState } from './state';

/** 供给为 0 而需求为正时的利用率（“卡死”），用有限的大数以免 Infinity 进入数据。 */
export const UTILIZATION_STUCK = 1e9;

export function utilization(p: Pressure): number {
  if (p.supply > 0) return p.demand / p.supply;
  return p.demand > 0 ? UTILIZATION_STUCK : 0;
}

const UNITS: Readonly<Record<GroupConstraint, string>> = {
  cash: '美元/日', chips: 'W/年', power: 'W', launch: 'kg/年', labour: '人年/年',
};

function pressureOf(s: GameState, k: GroupConstraint): Pressure {
  switch (k) {
    case 'cash': return s.finance.pressure;
    case 'chips': return s.chips.pressure;
    case 'power': return s.ground.pressure;
    case 'launch': return s.launch.pressure;
    case 'labour': return s.companies.labour;
  }
}

/** 集团瓶颈在 GROUP_CONSTRAINTS 里的下标（热路径用，不分配内存）。 */
export function groupBindingIndex(s: GameState): number {
  let best = 0, bestU = -1;
  for (let i = 0; i < GROUP_CONSTRAINTS.length; i++) {
    const u = utilization(pressureOf(s, GROUP_CONSTRAINTS[i]));
    if (u > bestU) { bestU = u; best = i; }
  }
  return best;
}

export interface ConstraintReading {
  key: GroupConstraint;
  label: string;
  demand: number;
  supply: number;
  unit: string;
  utilization: number;
}

export const SAT_CONSTRAINT_LABELS: Readonly<Record<Constraint, string>> = { power: '发电', heat: '散热', chips: '芯片' };

export interface SatelliteBottleneck {
  /** 'fleet' = 在轨卫星合计；'design' = 还没有在轨卫星时，看当前设计的单星。 */
  scope: 'fleet' | 'design';
  binding: Constraint;
  label: string;
  powerW: number;
  heatW: number;
  chipW: number;
  effectiveW: number;
}

export interface BottleneckAnalysis {
  group: {
    binding: GroupConstraint;
    label: string;
    /** 最紧的一环是否真的在卡（利用率 ≥ 阈值）。 */
    isBinding: boolean;
    /** 按利用率从高到低。 */
    readings: ConstraintReading[];
  };
  satellite: SatelliteBottleneck;
}

/** 完整的瓶颈分析（分配内存；UI 和策略用，不进热路径）。 */
export function analyzeBottleneck(s: GameState): BottleneckAnalysis {
  const readings: ConstraintReading[] = GROUP_CONSTRAINTS.map((k) => {
    const p = pressureOf(s, k);
    return { key: k, label: GROUP_CONSTRAINT_LABELS[k], demand: p.demand, supply: p.supply, unit: UNITS[k], utilization: utilization(p) };
  });
  const bi = groupBindingIndex(s);
  const binding = GROUP_CONSTRAINTS[bi];
  const sorted = readings.slice().sort((a, b) => b.utilization - a.utilization || GROUP_CONSTRAINTS.indexOf(a.key) - GROUP_CONSTRAINTS.indexOf(b.key));

  const m = s.orbital.metrics;
  let sat: SatelliteBottleneck;
  if (m.satellites > 0) {
    const b = bindingConstraint(m.powerW, m.heatW, m.chipW);
    sat = { scope: 'fleet', binding: b, label: SAT_CONSTRAINT_LABELS[b], powerW: m.powerW, heatW: m.heatW, chipW: m.chipW, effectiveW: m.effectiveW };
  } else {
    const x = satSpec(s.orbital.design, currentSatTech(s));
    const b = specBinding(x);
    sat = { scope: 'design', binding: b, label: SAT_CONSTRAINT_LABELS[b], powerW: x.powerW, heatW: x.heatW, chipW: x.chipW, effectiveW: specEffectiveW(x) };
  }
  return {
    group: { binding, label: GROUP_CONSTRAINT_LABELS[binding], isBinding: readings[bi].utilization >= BOTTLENECK_BIND_UTILIZATION, readings: sorted },
    satellite: sat,
  };
}
