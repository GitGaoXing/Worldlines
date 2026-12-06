// orbital.ts — 在轨算力：卫星设计（质量配比）、产线、待发射清单、在轨批次。
//
// 【所有权】切片 state.orbital。
// 读：launch.today（当天送入轨道 / 损失的算力卫星质量），chips（调 takeChips('orbital', …) 造星），
// projects.completedToday（satelliteLine 完工 → 产能增加）。
//
// 【质量守恒】（invariants.ts 检查）
//   cumBuiltKg = manifest 中的质量 + launch.cum.deliveredKg.orbitalCompute + launch.cum.lostKg.orbitalCompute
//   launch.cum.deliveredKg.orbitalCompute = 在轨批次质量合计 + cumRemovedKg
//
// 【M2 应有的行为】（实现者：orbital 包）
// - 产线：每天造 productionPerYear / 364 颗（小数累进 buildProgress），每颗要 spec.chipW 的芯片（takeChips）和
//   spec.costUsd（trySpend(spacex, 'orbitalCapex')）；缺芯片或缺钱就少造。造好的按当时的设计进 manifest。
//   产能上限 = 卫星产线项目累计的规模（开局为 0，AI1 首飞前的样星可以给一个小的初始产能，放 balance）。
// - 入轨：读 launch.today.deliveredKg.orbitalCompute，从 manifest 头部按质量取出卫星，记成一个新批次（同一天同一设计
//   合并）；lostKg 对应的卫星从 manifest 移除（记在 launch.cum.lostKg，不进 cumRemovedKg）。
// - 退化：每天按 SAT_DEGRADATION_PER_YEAR 减少各批次的 count（实数），减少的质量记 cumRemovedKg。
// - metrics：Σ count × spec 的发电、散热、芯片功率和有效功率 min(…)，以及 FLOP/s。不变量：有效功率 ≤ min(三者)。
// - 世界层：tick 把 metrics.flops 换算成世界 2027 年初算力 C0 的倍数传给世界层（WorldExo.extraComputeRel）。
// - FCC 期限（START fcc*）：到期前开 'projectMilestone' 或记日志；逾期收回未用的轨道许可（M2 可只记日志）。
// - setSatelliteDesign：三个份额 ≥ SAT_MIN_SHARE、之和为 1（已实现）；只影响之后造的卫星。

import { SAT_BUS_MASS_SHARE, SAT_MIN_SHARE } from '../data/balance';
import { START } from '../data/start2027';
import { bindingConstraint, radiatorCapacityW, solarFluxWm2, SOLAR_CONSTANT_W_M2, type Constraint } from './physics';
import { makePressure, type Pressure } from './ids';
import type { ActionResult, OrbitalAction } from './actions';
import type { GameState, InitContext } from './state';

/** 卫星设计：质量配比（三者之和为 1，平台质量另按 SAT_BUS_MASS_SHARE）和整星质量。 */
export interface SatDesign {
  panelShare: number;
  radiatorShare: number;
  computeShare: number;
  /** 整星质量，kg。 */
  massKg: number;
  /** 日距，AU（近地轨道 = 1）。 */
  distanceAU: number;
}

/** 由设计和当前技术算出的单星规格（纯数据，存进批次，之后不随技术变）。 */
export interface SatSpec {
  massKg: number;
  panelKg: number;
  radiatorKg: number;
  computeKg: number;
  busKg: number;
  /** 太阳翼能供给计算载荷的功率，W（标称发电 × 可用系数）。 */
  powerW: number;
  /** 散热能力，W。 */
  heatW: number;
  /** 芯片额定功率，W。 */
  chipW: number;
  /** 芯片能效，FLOP/J。 */
  flopsPerJ: number;
}

/** 在轨批次。 */
export interface Cohort {
  id: string;
  /** 存活卫星数（实数，退化连续减少）。 */
  count: number;
  spec: SatSpec;
  launchedDay: number;
}

/** 待发射的一组卫星（同一设计）。 */
export interface ManifestItem {
  count: number;
  spec: SatSpec;
}

export interface OrbitalState {
  design: SatDesign;
  /** 年产目标，颗/年（setSatelliteProduction）。 */
  productionPerYear: number;
  /** 产线能力，颗/年（项目完工增加）。 */
  lineCapacityPerYear: number;
  /** 小数累进的造星进度，颗。 */
  buildProgress: number;
  manifest: ManifestItem[];
  cohorts: Cohort[];
  nextCohortId: number;
  /** 2027 年以来造好的卫星质量，kg。 */
  cumBuiltKg: number;
  /** 退化、离轨移除的在轨质量，kg。 */
  cumRemovedKg: number;
  metrics: {
    satellites: number;
    massKg: number;
    powerW: number;
    heatW: number;
    chipW: number;
    /** Σ count × min(发电, 散热, 芯片)，W。 */
    effectiveW: number;
    flops: number;
  };
  pressure: Pressure;
}

/** 当前技术（M2 读 START；M3 的研究会改写这些量，届时从 research 切片取）。 */
export interface SatTech {
  /** 太阳翼比功率（标称发电），W/kg。 */
  panelWPerKg: number;
  /** 标称发电里能供给计算载荷的比例（变换损耗、进出地影、退化裕量）。 */
  powerAvailability: number;
  /** 散热板面密度，kg/m²。 */
  radiatorKgPerM2: number;
  emissivity: number;
  radiatorTempK: number;
  /** 计算载荷比功率，W/kg。 */
  computeWPerKg: number;
  flopsPerJ: number;
}

/**
 * AI1 的质量拆分，全部由 START 的数字推出（自上而下）：
 *   整星质量 = 平均算力功率 / 整星比功率初值（175 kW / 60 W/kg ≈ 2.9 吨）
 *   平台     = 整星 × SAT_BUS_MASS_SHARE（设定）
 *   散热板   = 160 m² × 热管式面密度 5 kg/m² = 0.8 吨
 *   计算载荷 = 175 kW / 计算载荷比功率（设定 400 W/kg）≈ 0.44 吨
 *   太阳翼   = 剩下的 ≈ 1.24 吨，对应 210 kW，即约 170 W/kg —— 高于 ROSA 实测的 71–124 W/kg，
 *              这是“整星 60 W/kg”这个初值隐含的要求（START 里 AI1 设计值折算的区间是 55–90 W/kg）。
 * 可用系数 = 平均算力功率 / 太阳翼功率（175 / 210 ≈ 0.83）。按这组数，AI1 的发电和芯片正好配平，散热板在 330 K 下留约一成余量。
 */
export interface Ai1Breakdown {
  massKg: number;
  busKg: number;
  panelKg: number;
  radiatorKg: number;
  computeKg: number;
  /** 三项占“整星质量 − 平台”的份额，之和为 1。 */
  panelShare: number;
  radiatorShare: number;
  computeShare: number;
  /** 由 AI1 反推的太阳翼比功率，W/kg。 */
  panelWPerKg: number;
  powerAvailability: number;
}

export function ai1Breakdown(): Ai1Breakdown {
  const X = START.spacex, E = START.engineering;
  const massKg = X.ai1AvgComputePower.value / E.satelliteSpecificPowerStart.value;
  const busKg = massKg * SAT_BUS_MASS_SHARE;
  const radiatorKg = X.ai1RadiatorArea.value * E.radiatorArealDensityHeatPipe.value;
  const computeKg = X.ai1AvgComputePower.value / E.computePayloadSpecificPower.value;
  const rest = massKg - busKg;
  const panelKg = rest - radiatorKg - computeKg;
  if (!(panelKg > 0)) throw new Error('orbital: AI1 的质量拆分不成立（太阳翼质量不是正数），检查 START 的整星比功率和部件数字');
  return {
    massKg, busKg, panelKg, radiatorKg, computeKg,
    panelShare: panelKg / rest, radiatorShare: radiatorKg / rest, computeShare: computeKg / rest,
    panelWPerKg: X.ai1SolarArrayPower.value / panelKg,
    powerAvailability: X.ai1AvgComputePower.value / X.ai1SolarArrayPower.value,
  };
}

const AI1 = ai1Breakdown();

export function currentSatTech(s: GameState): SatTech {
  return {
    panelWPerKg: AI1.panelWPerKg,
    powerAvailability: AI1.powerAvailability,
    radiatorKgPerM2: START.engineering.radiatorArealDensityHeatPipe.value,
    emissivity: START.engineering.radiatorEmissivity.value,
    radiatorTempK: START.engineering.radiatorTempAi1.value,
    computeWPerKg: START.engineering.computePayloadSpecificPower.value,
    flopsPerJ: s.chips.flopsPerJ,
  };
}

/** 设计 + 技术 → 单星规格（physics.ts 的散热公式；发电按比功率并乘日距修正）。 */
export function satSpec(d: SatDesign, tech: SatTech): SatSpec {
  const busKg = d.massKg * SAT_BUS_MASS_SHARE;
  const rest = d.massKg - busKg;
  const panelKg = rest * d.panelShare, radiatorKg = rest * d.radiatorShare, computeKg = rest * d.computeShare;
  const fluxRatio = solarFluxWm2(d.distanceAU) / SOLAR_CONSTANT_W_M2;
  return {
    massKg: d.massKg, panelKg, radiatorKg, computeKg, busKg,
    powerW: panelKg * tech.panelWPerKg * fluxRatio * tech.powerAvailability,
    heatW: radiatorCapacityW(radiatorKg / tech.radiatorKgPerM2, tech.emissivity, tech.radiatorTempK),
    chipW: computeKg * tech.computeWPerKg,
    flopsPerJ: tech.flopsPerJ,
  };
}

/** 单星有效功率 min(发电, 散热, 芯片)，W。 */
export function specEffectiveW(x: SatSpec): number {
  return Math.min(x.powerW, x.heatW, x.chipW);
}

/** 单星的约束：发电、散热还是芯片（physics.bindingConstraint）。 */
export function specBinding(x: SatSpec): Constraint {
  return bindingConstraint(x.powerW, x.heatW, x.chipW);
}

export function initOrbital(_ctx: InitContext): OrbitalState {
  const X = START.spacex;
  // 默认设计：AI1（质量拆分见 ai1Breakdown）。
  const design: SatDesign = {
    panelShare: AI1.panelShare, radiatorShare: AI1.radiatorShare, computeShare: AI1.computeShare,
    massKg: AI1.massKg,
    distanceAU: 1,
  };
  return {
    design,
    productionPerYear: 0,
    lineCapacityPerYear: 0,
    buildProgress: 0,
    manifest: [],
    cohorts: [],
    nextCohortId: 1,
    cumBuiltKg: X.orbitalComputeInitial.value,
    cumRemovedKg: 0,
    metrics: { satellites: 0, massKg: 0, powerW: 0, heatW: 0, chipW: 0, effectiveW: 0, flops: 0 },
    pressure: makePressure(),
  };
}

/** 重算 metrics（不分配内存）。 */
export function summarizeOrbital(o: OrbitalState): void {
  let n = 0, m = 0, p = 0, h = 0, c = 0, e = 0, f = 0;
  for (let i = 0; i < o.cohorts.length; i++) {
    const k = o.cohorts[i], x = k.spec, cnt = k.count;
    const ew = specEffectiveW(x);
    n += cnt; m += cnt * x.massKg; p += cnt * x.powerW; h += cnt * x.heatW; c += cnt * x.chipW;
    e += cnt * ew; f += cnt * ew * x.flopsPerJ;
  }
  const mt = o.metrics;
  mt.satellites = n; mt.massKg = m; mt.powerW = p; mt.heatW = h; mt.chipW = c; mt.effectiveW = e; mt.flops = f;
}

/** 待发射清单的质量合计，kg。 */
export function manifestKg(o: OrbitalState): number {
  let m = 0;
  for (let i = 0; i < o.manifest.length; i++) m += o.manifest[i].count * o.manifest[i].spec.massKg;
  return m;
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 【STUB】每日在轨算力（tick 顺序 7）。现在只重算 metrics。M2 应做的见文件头。 */
export function stepOrbital(s: GameState): void {
  summarizeOrbital(s.orbital);
}

export function handleOrbitalAction(s: GameState, a: OrbitalAction): ActionResult {
  switch (a.type) {
    case 'setSatelliteDesign': {
      const { panelShare: p, radiatorShare: r, computeShare: c } = a;
      if (p < SAT_MIN_SHARE || r < SAT_MIN_SHARE || c < SAT_MIN_SHARE) {
        return { ok: false, code: 'invalid', message: `每一项至少占 ${Math.round(SAT_MIN_SHARE * 100)}%` };
      }
      if (Math.abs(p + r + c - 1) > 1e-6) return { ok: false, code: 'invalid', message: '三项份额之和必须是 100%' };
      const d = s.orbital.design;
      d.panelShare = p; d.radiatorShare = r; d.computeShare = c;
      return { ok: true };
    }
    case 'setSatelliteProduction': {
      s.orbital.productionPerYear = a.perYear;
      return { ok: true };
    }
  }
}
