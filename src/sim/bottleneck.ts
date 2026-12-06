// bottleneck.ts — 瓶颈分析：卫星层面是 min() 取到的发电、散热还是芯片；集团层面是资金、芯片、电力、发射、人手里最紧的一环。
// 纯函数。UI 的瓶颈提示、历史缓冲、默认策略（“优先补当前瓶颈”）共用。
//
// 集团层面的读数来自各模块每天更新的 Pressure（ids.ts）：
//   资金 finance.pressure（美元/日：各投资线想花的 vs 预算能给的，定义见 economy.ts）   芯片 chips.pressure（W/年）   电力 ground.pressure（W）
//   发射 launch.pressure（kg/年）                     人手 optimus.labour（人年/年：在建项目要的人手 vs 人类 + 工厂 Optimus；
//   阶段二起才算，阶段一停在 0/0，见 optimus.ts。M4-I 起改读它，原来读的 companies.labour 是 M2 的占位）
// 利用率 = 需求 / 供给，最大的那个就是瓶颈；利用率 ≥ BOTTLENECK_BIND_UTILIZATION 才算“正在卡”。并列时按 GROUP_CONSTRAINTS 的顺序。
//
// 没有哪种资源在卡的时候，阶段门槛照样要时间：phaseWait 按公开信息估计门槛里每一项还差多久（项目的公开工期区间中点、
// 发射节奏、产线的造星速度），取最久的那一项，说出“门槛在等什么”。它只在 group.isBinding 为假时给出（waiting）。

import {
  BOTTLENECK_BIND_UTILIZATION, DAYS_PER_YEAR, PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS,
  REFUEL_MISSION_FLIGHTS, STARSHIP_VEHICLE_TURNAROUND_DAYS,
  LUNAR_DOSE_LOSS, LUNAR_DOUBLING_DAYS, LUNAR_DRIVER_LOSS_SHARE, LUNAR_PHASE, LUNAR_SHELTER_SHIELD_MAX, PHASE3_MOON_MASS_SHARE,
  PHASE3_SPACE_POWER_W,
} from '../data/balance';
import { starshipFlightRate } from './launch';
import { lunarAutonomy, lunarDoseFactor, lunarDriverRatedKgPerYear, lunarPlantsKgPerYear, moonMassShare, playerSpacePowerW } from './lunar';
import { SPS_NEED_PER_W } from './sps';
import { projectEtaInterval } from './projects';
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

/**
 * 这一环现在是否接入了模拟。人手（optimus.labour）阶段二起才算，阶段一的需求和供给恒为 0，读数标成没接入（界面不该显示成“很松”）；
 * 其余四环一直接入。
 */
function modeledAt(s: GameState, k: GroupConstraint): boolean {
  return k !== 'labour' || s.phase.current >= 2;
}

function pressureOf(s: GameState, k: GroupConstraint): Pressure {
  switch (k) {
    case 'cash': return s.finance.pressure;
    case 'chips': return s.chips.pressure;
    case 'power': return s.ground.pressure;
    case 'launch': return s.launch.pressure;
    case 'labour': return s.optimus.labour;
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
  /** 这一环是否已经接入模拟；false 时读数恒为 0，界面不该把它显示成“很松”。 */
  modeled: boolean;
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

/** 门槛在等的事（没有资源在卡时）。阶段一六项；阶段三（M4-I-b）三项。阶段二没有估计（读数为 null）。 */
export type PhaseWaitKey = 'reflightProject' | 'reflightFlights' | 'refuelProject' | 'refuelDemo' | 'satLine' | 'satProduction'
  | 'lunarBase' | 'massDriverProject' | 'lunarGrowth';

/** 每一项门槛有“项目”和“项目之后”两个说法，读哪个看哪段更久（见 phaseWait）。 */
export const PHASE_WAIT_LABELS: Readonly<Record<PhaseWaitKey, string>> = {
  reflightProject: '复飞研制（项目工期）',
  reflightFlights: '单船复飞（发射节奏）',
  refuelProject: '在轨加注研制（项目工期）',
  refuelDemo: '加注演示飞行（发射节奏）',
  satLine: '卫星产线建设（项目工期）',
  satProduction: '造星速度（产线产能）',
  lunarBase: '月面基地与种子产线（项目工期）',
  massDriverProject: '第一台质量投射器（项目工期）',
  lunarGrowth: '月面产线自复制（倍增速度）',
};

export interface PhaseWait {
  key: PhaseWaitKey;
  label: string;
  /** 按公开信息估计还要多少天（粗估）。 */
  daysLeft: number;
}

/** 剩余天数的估计（分配内存；UI、策略、工具用）。没有活跃项目时项目项按“无期”处理。 */
function etaDaysOf(s: GameState, template: string): number | null {
  let best: number | null = null;
  for (const p of s.projects.list) {
    if (p.template !== template || p.status !== 'active') continue;
    const d = Math.max(0, projectEtaInterval(s, p).mid - s.day);
    if (best === null || d < best) best = d;
  }
  return best;
}

/**
 * 按公开信息估计造够 sats 颗星还要多少天。现有产线按年产目标造；在建的产线到公开工期中点时并入产能，
 * 年产目标原来跟着产能走的就一起涨（和 orbital.ts 里产线完工时的规则一致）。
 * lineDays 是其中“等在建产线完工”的那一段：算到最后一条赶得上的产线为止。
 * 既没有产能也没有在建产线时，产线和造星各按“无期”（一年）算。
 */
function satBuildWait(s: GameState, sats: number): { total: number; lineDays: number } {
  const o = s.orbital;
  const lines: { eta: number; size: number }[] = [];
  for (const p of s.projects.list) {
    if (p.template !== 'satelliteLine' || p.status !== 'active') continue;
    lines.push({ eta: Math.max(0, projectEtaInterval(s, p).mid - s.day), size: p.size });
  }
  if (lines.length === 0 && o.lineCapacityPerYear <= 0) return { total: 2 * DAYS_PER_YEAR, lineDays: DAYS_PER_YEAR };
  lines.sort((a, b) => a.eta - b.eta);
  const following = o.productionPerYear >= o.lineCapacityPerYear;
  let cap = o.lineCapacityPerYear;
  let rate = Math.min(o.productionPerYear, cap);
  let t = 0, left = sats, lineDays = 0;
  for (const l of lines) {
    const made = rate * (l.eta - t) / DAYS_PER_YEAR;
    if (made >= left) break; // 这条产线完工前就造够了
    left -= made; t = l.eta; lineDays = l.eta;
    cap += l.size;
    if (following) rate = cap;
  }
  return { total: t + (rate > 0 ? (left / rate) * DAYS_PER_YEAR : DAYS_PER_YEAR), lineDays };
}

/**
 * 当前阶段门槛里最慢的一项在等什么（只用公开信息：项目公开工期区间中点、计划发射节奏、产线产能、当前设计）。
 * 阶段门槛都已达成或当前阶段没有门槛定义时返回 null。粗估，不含失败、停飞和钱的影响（那些由资源读数说）。
 *
 * 每一项都是“先等项目完工，再等后面那一段”（复飞：研制 → 十次复飞；加注：研制 → 演示飞行；在轨算力：产线 → 造星）。
 * 两段里哪段更久就读成哪段：研制只剩一个月而十次复飞要飞一年半时，等的是发射节奏，不是项目工期；
 * 在建的产线太小时，等的是产能，不是产线工期（开局 200 颗/年的线造够 1 GW 约要 29 年）。
 * 阶段三见 lunarPhaseWait（M4-I-b）；阶段二没有估计，返回 null（阶段二的读数在卡的日子占九成以上，见 tools/simulate.ts 的诊断行）。
 */
export function phaseWait(s: GameState): PhaseWait | null {
  if (s.phase.current === LUNAR_PHASE) return lunarPhaseWait(s);
  if (s.phase.current !== 1) return null;
  const st = s.launch.starship;
  const rate = starshipFlightRate(s);
  const flightGap = rate > 0 ? DAYS_PER_YEAR / rate : DAYS_PER_YEAR;
  const cands: PhaseWait[] = [];
  const add = (key: PhaseWaitKey, days: number): void => { cands.push({ key, label: PHASE_WAIT_LABELS[key], daysLeft: days }); };
  if (st.maxShipReflights < PHASE1_SHIP_REFLIGHTS) {
    const per = Math.max(STARSHIP_VEHICLE_TURNAROUND_DAYS, flightGap);
    const flights = (PHASE1_SHIP_REFLIGHTS - st.maxShipReflights) * per;
    const proj = st.reflightUnlocked ? 0 : etaDaysOf(s, 'starshipReflight') ?? DAYS_PER_YEAR;
    add(proj > flights ? 'reflightProject' : 'reflightFlights', proj + flights);
  }
  if (st.refuelsDone < PHASE1_ORBITAL_REFUELS) {
    const flights = REFUEL_MISSION_FLIGHTS * flightGap;
    const proj = st.refuelUnlocked ? 0 : etaDaysOf(s, 'orbitalRefueling') ?? DAYS_PER_YEAR;
    add(proj > flights ? 'refuelProject' : 'refuelDemo', proj + flights);
  }
  const o = s.orbital;
  if (o.metrics.effectiveW < PHASE1_ORBITAL_COMPUTE_W) {
    const perSat = specEffectiveW(satSpec(o.design, currentSatTech(s)));
    let queued = 0;
    for (const m of o.manifest) queued += m.count * specEffectiveW(m.spec);
    const missing = Math.max(0, PHASE1_ORBITAL_COMPUTE_W - o.metrics.effectiveW - queued);
    const w = satBuildWait(s, perSat > 0 ? missing / perSat : 0);
    add(w.lineDays > w.total - w.lineDays ? 'satLine' : 'satProduction', w.total);
  }
  if (cands.length === 0) return null;
  let best = cands[0];
  for (const c of cands) if (c.daysLeft > best.daysLeft) best = c;
  return best;
}

/** 三条月壤产线的模板。 */
const REGOLITH_PLANT_TEMPLATES = ['regolithSolarPlant', 'regolithRadiatorPlant', 'regolithStructurePlant'] as const;

/**
 * 阶段三（M4-I-b）门槛在等什么。只用公开读数：项目公开工期区间中点、月面页的产线产能与可用率、两项门槛的读数。
 * - 月球质量过半：还没有投射器在运转时，等基地（含种子产线）与第一台投射器两个项目里晚完工的那个（基地或投射器没有在建的按“无期”一年）。
 *   有投射器以后这一项几个月内就过（设计第 11 节：一台投射器 1.1 Mt/年，地球约 0.5 Mt/年），不再估。
 * - 太空功率：先等基地与种子产线（同上），再等月面产线长出补足缺口的物料：缺口 × SPS 每瓦月面物料 ÷ (1 − 投射损失) = 要的累计产量 M；
 *   产线（已有 + 在建）P kg/年按可用率 a 产出、每 LUNAR_DOUBLING_DAYS / a 天翻倍，t 天累计 P·a/364 × T/ln2 × (2^(t/T) − 1)，解出 t。
 *   可用率：基地建成后按自主度 × 当前剂量因子（不含月夜：月夜按储能补足算），没建成时按掩体全覆盖。没有产线、也没有在建的按“无期”一年。
 *   两段哪段更久读成哪段。粗估：不含投射器、电源、储能、发射与 SPS 年建造量跟不上的时间（那些另有读数）。
 */
function lunarPhaseWait(s: GameState): PhaseWait | null {
  const cands: PhaseWait[] = [];
  const add = (key: PhaseWaitKey, days: number): void => { cands.push({ key, label: PHASE_WAIT_LABELS[key], daysLeft: days }); };
  const L = s.lunar;
  const built = lunarPlantsKgPerYear(s);
  let plants = built, plantEta: number | null = null;
  for (const t of REGOLITH_PLANT_TEMPLATES) {
    for (const p of s.projects.list) if (p.template === t && p.status === 'active') plants += p.size;
    const e = etaDaysOf(s, t);
    if (e !== null && (plantEta === null || e < plantEta)) plantEta = e;
  }
  // 月面开始运转还要几天：基地没建成时等基地；还没有产线产能时等最早的一条产线（都没有在建的按“无期”一年）
  let startDays = L.base.built ? 0 : etaDaysOf(s, 'lunarBase') ?? DAYS_PER_YEAR;
  if (!(built > 0)) startDays = Math.max(startDays, plantEta ?? DAYS_PER_YEAR);
  if (moonMassShare(s) < PHASE3_MOON_MASS_SHARE && !(lunarDriverRatedKgPerYear(s) > 0)) {
    const drv = etaDaysOf(s, 'massDriver') ?? DAYS_PER_YEAR;
    add(startDays >= drv ? 'lunarBase' : 'massDriverProject', Math.max(startDays, drv));
  }
  const gapW = PHASE3_SPACE_POWER_W - playerSpacePowerW(s);
  if (gapW > 0) {
    const avail = lunarAutonomy(s) * (L.base.built ? lunarDoseFactor(s) : 1 - LUNAR_DOSE_LOSS * (1 - LUNAR_SHELTER_SHIELD_MAX));
    const kgPerW = SPS_NEED_PER_W.panel + SPS_NEED_PER_W.radiator + SPS_NEED_PER_W.structure;
    const needKg = (gapW * kgPerW) / (1 - LUNAR_DRIVER_LOSS_SHARE);
    let grow = DAYS_PER_YEAR;
    if (plants > 0 && avail > 0) {
      const T = LUNAR_DOUBLING_DAYS / avail;
      const perDay = (plants * avail) / DAYS_PER_YEAR;
      grow = T * Math.log2(1 + (needKg * Math.LN2) / (perDay * T));
    }
    add(startDays >= grow ? 'lunarBase' : 'lunarGrowth', startDays + grow);
  }
  if (cands.length === 0) return null;
  let best = cands[0];
  for (const c of cands) if (c.daysLeft > best.daysLeft) best = c;
  return best;
}

export interface BottleneckAnalysis {
  group: {
    binding: GroupConstraint;
    label: string;
    /** 最紧的一环是否真的在卡（利用率 ≥ 阈值）。 */
    isBinding: boolean;
    /** 按利用率从高到低。 */
    readings: ConstraintReading[];
    /** 没有资源在卡（isBinding 为假）时，阶段门槛实际在等什么；其余时候为 null。 */
    waiting: PhaseWait | null;
  };
  satellite: SatelliteBottleneck;
}

/** 完整的瓶颈分析（分配内存；UI 和策略用，不进热路径）。 */
export function analyzeBottleneck(s: GameState): BottleneckAnalysis {
  const readings: ConstraintReading[] = GROUP_CONSTRAINTS.map((k) => {
    const p = pressureOf(s, k);
    return { key: k, label: GROUP_CONSTRAINT_LABELS[k], demand: p.demand, supply: p.supply, unit: UNITS[k], utilization: utilization(p), modeled: modeledAt(s, k) };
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
  const isBinding = readings[bi].utilization >= BOTTLENECK_BIND_UTILIZATION;
  return {
    group: { binding, label: GROUP_CONSTRAINT_LABELS[binding], isBinding, readings: sorted, waiting: isBinding ? null : phaseWait(s) },
    satellite: sat,
  };
}
