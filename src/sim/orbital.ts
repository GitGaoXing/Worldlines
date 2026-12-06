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
// 【M2 的行为】
// - 产线：产能 lineCapacityPerYear = 已完工的卫星产线项目的规模之和（开局 0，0 时不造星）。第一条产线完工时，
//   如果年产目标没有被玩家调低过（≥ 原产能），目标跟到新的产能上限。每天 buildProgress += min(目标, 产能) / 364，
//   攒满 1 颗就试着造：先凑齐 chipW 的芯片（chips.takeChips('orbital', …)，不够的部分留在“已备料” stagedChipW 里，
//   下次接着凑，芯片不会丢），再付平台成本 trySpendExact(spacex, 平台成本, 'orbitalCapex')；缺一样当天就不造。
//   产线停工时 buildProgress 最多攒一颗，不会在恢复后集中补造。造好的按当时的设计进 manifest（同结构的合并，
//   芯片能效按颗数加权平均，用造星时的库存平均能效 chips.inventoryFlopsPerJ）。
// - 平台成本（2.5）：Wright 定律 c(n) = c1 × n^log2(1 − SAT_BUS_LEARNING_RATE)，按质量计；第一颗的每瓦平台成本由
//   “起点时在轨每瓦造价是地面的 spaceComputeCostRatio 倍”反推（satBusFirstCostPerW），n 是累计造星数。
// - 入轨：读 launch.today.deliveredKg.orbitalCompute，从 manifest 头部按质量取出卫星，并入在轨批次（与最后一个批次
//   结构相同就合并，能效按颗数加权）；lostKg 对应的卫星从 manifest 移除（记在 launch.cum.lostKg，不进 cumRemovedKg）。
// - 退化：每天按 SAT_DEGRADATION_PER_YEAR 减少各批次的 count（实数），减少的质量记 cumRemovedKg。
// - metrics：Σ count × spec 的发电、散热、芯片功率和有效功率 min(…)，以及 FLOP/s。不变量：有效功率 ≤ min(三者)。
// - 世界层：tick 把 metrics.flops 换算成世界 2027 年初算力 C0 的倍数传给世界层（WorldExo.extraComputeRel）。
// - FCC 期限（START fcc*）：首星、10%、50%、全部四个期限，提前 FCC_WARN_LEAD_DAYS 天和到期当天，没达标就记日志
//   （M2 只记日志，不收回许可）。
// - 有卫星在等发射而发射计划里算力卫星的份额是 0：记一条提醒日志（直到份额改成正数或清单发空之前不重复）。
// - 压力 pressure（卫星产线的芯片，W/年）：demand = min(目标, 产能) × 单星芯片功率，supply = 平滑后的实际造星速度 × 单星芯片功率。
// - setSatelliteDesign：三个份额 ≥ SAT_MIN_SHARE、之和为 1（已实现）；只影响之后造的卫星。
//
// 【M4 地基新增的字段】（M4 实现包 A 接上；现在都是中性初值，阶段一逐位不变）
// - design.shell（'sso' | 'dawnDusk'，默认 sso）、design.sizeClass（'ai1' | 'heavy'，默认 ai1；massKg 暂时仍是 AI1 的质量）。
// - spec.radiatorTempK（板温，K，= 当前技术的板温）、spec.linkBps（激光链路，bit/s，0）、spec.radiationRadPerYear（年剂量，rad，0）：每批次冻结。
// - cohort.source（'earth' | 'moon'）、cohort.shell、cohort.cumDoseRad（累计剂量，rad）：入轨时记 earth、当前设计的壳层、0。
//   在轨批次只和来源、壳层都相同的最后一个批次合并（阶段一恒为 earth / sso，合并结果不变）。
// - shells（各壳层的颗数与碎片指数）、kessler（碰撞级联）、metrics.backhaulBps / sellableFlops / specificPowerWPerKg：初值 0，暂不维护。
// - 行动 setSatelliteShell、setSatelliteSizeClass、deorbitCohort 和决策 'kesslerCascade'、'solarStorm' 只有桩（还没有开放 / 不会出现）。

import {
  DAYS_PER_YEAR, FCC_WARN_LEAD_DAYS, ORBITAL_BUILD_SMOOTH_DAYS, SAT_BUS_LEARNING_RATE, SAT_BUS_MASS_SHARE,
  SAT_DEGRADATION_PER_YEAR, SAT_MIN_SHARE,
} from '../data/balance';
import { START } from '../data/start2027';
import {
  bindingConstraint, orbitalComputeCostPerW, radiatorCapacityW, solarFluxWm2, SOLAR_CONSTANT_W_M2, type Constraint,
} from './physics';
import { makePressure, type Pressure } from './ids';
import { chipPriceStartUsdPerW, takeChips } from './chips';
import { trySpendExact } from './economy';
import { techEffect } from './tech';
import { logEvent } from './events';
import { formatGameDate, isoToDay } from './calendar';
import type { ActionResult, OrbitalAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** 轨道壳层（M4）：太阳同步轨道、晨昏轨道。 */
export const SHELL_IDS = ['sso', 'dawnDusk'] as const;
export type ShellId = (typeof SHELL_IDS)[number];
/** 卫星规格档（M4）：AI1、重型。 */
export const SAT_SIZE_CLASSES = ['ai1', 'heavy'] as const;
export type SatSizeClass = (typeof SAT_SIZE_CLASSES)[number];
/** 在轨质量的来源（M4）：地球发射、月面投射。 */
export type MassSource = 'earth' | 'moon';

/** 卫星设计：质量配比（三者之和为 1，平台质量另按 SAT_BUS_MASS_SHARE）和整星质量。 */
export interface SatDesign {
  panelShare: number;
  radiatorShare: number;
  computeShare: number;
  /** 整星质量，kg。 */
  massKg: number;
  /** 日距，AU（近地轨道 = 1）。 */
  distanceAU: number;
  /** （M4）轨道壳层；默认 sso。 */
  shell: ShellId;
  /** （M4）规格档；默认 ai1（massKg 暂时仍是 AI1 的质量）。 */
  sizeClass: SatSizeClass;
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
  /** （M4）散热板温度，K。 */
  radiatorTempK: number;
  /** （M4）激光链路容量，bit/s（地基为 0）。 */
  linkBps: number;
  /** （M4）年辐射剂量，rad(Si)/年（地基为 0）。 */
  radiationRadPerYear: number;
}

/** 在轨批次。 */
export interface Cohort {
  id: string;
  /** 存活卫星数（实数，退化连续减少）。 */
  count: number;
  spec: SatSpec;
  launchedDay: number;
  /** （M4）质量来源。 */
  source: MassSource;
  /** （M4）所在壳层。 */
  shell: ShellId;
  /** （M4）累计辐射剂量，rad(Si)。 */
  cumDoseRad: number;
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
  /** 2027 年以来造好的卫星颗数（Wright 定律的累计产量 n）。 */
  satsBuilt: number;
  /** 已领到、还没装上卫星的芯片（凑不齐一颗或平台钱不够时留在这里），W。 */
  stagedChipW: number;
  /** 平滑后的实际造星速度，颗/年（压力读数用）。 */
  buildRateSmooth: number;
  /** “有卫星在等发射但运力份额为 0”的提醒是否已经记过。 */
  idleReminderSent: boolean;
  metrics: {
    satellites: number;
    massKg: number;
    powerW: number;
    heatW: number;
    chipW: number;
    /** Σ count × min(发电, 散热, 芯片)，W。 */
    effectiveW: number;
    flops: number;
    /** （M4）回传带宽合计，bit/s（地基为 0，暂不维护）。 */
    backhaulBps: number;
    /** （M4）回传带宽允许卖出的算力，FLOP/s（地基为 0，暂不维护）。 */
    sellableFlops: number;
    /** （M4）整星比功率 = 有效功率 / 在轨质量，W/kg（地基为 0，暂不维护）。 */
    specificPowerWPerKg: number;
  };
  /** （M4）各壳层的颗数与碎片指数（地基为 0，暂不维护）。 */
  shells: Record<ShellId, { sats: number; debrisIndex: number }>;
  /** （M4）碰撞级联：是否进行中、到哪天（不在进行为 -1）、叠加的年损失率。 */
  kessler: { cascadeActive: boolean; untilDay: number; lossRatePerYear: number };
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
    panelWPerKg: AI1.panelWPerKg * techEffect(s, 'satPanelWPerKg'),
    powerAvailability: AI1.powerAvailability,
    radiatorKgPerM2: START.engineering.radiatorArealDensityHeatPipe.value * techEffect(s, 'satRadiatorKgPerM2'),
    emissivity: START.engineering.radiatorEmissivity.value,
    radiatorTempK: START.engineering.radiatorTempAi1.value,
    computeWPerKg: START.engineering.computePayloadSpecificPower.value * techEffect(s, 'satComputeWPerKg'),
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
    radiatorTempK: tech.radiatorTempK,
    linkBps: 0,
    radiationRadPerYear: 0,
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
  // 默认设计：AI1（质量拆分见 ai1Breakdown）。
  const design: SatDesign = {
    panelShare: AI1.panelShare, radiatorShare: AI1.radiatorShare, computeShare: AI1.computeShare,
    massKg: AI1.massKg,
    distanceAU: 1,
    shell: 'sso',
    sizeClass: 'ai1',
  };
  return {
    design,
    productionPerYear: 0,
    lineCapacityPerYear: 0,
    buildProgress: 0,
    manifest: [],
    cohorts: [],
    nextCohortId: 1,
    // START 的在轨算力是 0 W（还没有算力卫星），所以开局没有造好的、待发射的或在轨的卫星质量。
    cumBuiltKg: 0,
    cumRemovedKg: 0,
    satsBuilt: 0,
    stagedChipW: 0,
    buildRateSmooth: 0,
    idleReminderSent: false,
    metrics: { satellites: 0, massKg: 0, powerW: 0, heatW: 0, chipW: 0, effectiveW: 0, flops: 0, backhaulBps: 0, sellableFlops: 0, specificPowerWPerKg: 0 },
    shells: { sso: { sats: 0, debrisIndex: 0 }, dawnDusk: { sats: 0, debrisIndex: 0 } },
    kessler: { cascadeActive: false, untilDay: -1, lossRatePerYear: 0 },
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

// ---------------------------------------------------------------- 平台成本（纯函数）

/**
 * 第一颗卫星的每瓦平台成本，美元/W（2.5）：起点时在轨每瓦造价 = 地面每瓦造价 × spaceComputeCostRatio，
 * 减去芯片每瓦价和起点入轨成本摊到每瓦的部分（入轨每 kg 成本 / 整星比功率）。约 114 美元/W。
 */
export function satBusFirstCostPerW(): number {
  const W = START.world;
  return W.spaceComputeCostRatio.value * W.dataCenterCostPerWatt.value
    - chipPriceStartUsdPerW()
    - START.spacex.starshipCostPerKg.value / START.engineering.satelliteSpecificPowerStart.value;
}

/** 第一颗卫星的平台成本，美元/kg（整星质量）= 每瓦平台成本 × 起点整星比功率。 */
export function satBusFirstCostPerKg(): number {
  return satBusFirstCostPerW() * START.engineering.satelliteSpecificPowerStart.value;
}

/** Wright 定律的指数 log2(1 − 学习率)（负数）。 */
export function wrightExponent(learningRate: number): number {
  return Math.log2(1 - learningRate);
}

/** 第 n 颗（从 1 起）卫星的平台成本，美元：c1（每 kg）× 整星质量 × n^log2(1 − 学习率)。 */
export function satBusCostUsd(
  massKg: number, n: number, firstCostPerKg: number = satBusFirstCostPerKg(), learningRate: number = SAT_BUS_LEARNING_RATE,
): number {
  return firstCostPerKg * massKg * Math.pow(Math.max(1, n), wrightExponent(learningRate));
}

/**
 * 在轨每瓦造价（芯片 + 平台 + 入轨摊销，physics.orbitalComputeCostPerW）降到地面每瓦造价所需的累计造星数。
 * 入轨成本太高、永远到不了时返回 Infinity（只用于自检和界面提示，不进状态）。
 */
export function satsToGroundParity(launchUsdPerKg: number, learningRate: number = SAT_BUS_LEARNING_RATE): number {
  const sigma = START.engineering.satelliteSpecificPowerStart.value;
  const ground = START.world.dataCenterCostPerWatt.value;
  const busNeeded = ground - orbitalComputeCostPerW({ chipCostPerW: chipPriceStartUsdPerW(), busCostPerW: 0, launchCostPerKg: launchUsdPerKg, specificPowerWPerKg: sigma });
  if (!(busNeeded > 0)) return Number.POSITIVE_INFINITY;
  return Math.pow(busNeeded / satBusFirstCostPerW(), 1 / wrightExponent(learningRate));
}

// ---------------------------------------------------------------- 内部

/**
 * 当前设计的单星芯片功率，W（与 satSpec 的算法逐位相同，但不分配内存）：计算载荷质量 × 计算载荷比功率，
 * 比功率含科技效果 satComputeWPerKg（与 currentSatTech 同一个乘法顺序；M4 地基修正了漏读，效果为 1 时逐位不变）。
 */
function designChipW(s: GameState): number {
  const d = s.orbital.design;
  const busKg = d.massKg * SAT_BUS_MASS_SHARE;
  const rest = d.massKg - busKg;
  return rest * d.computeShare * (START.engineering.computePayloadSpecificPower.value * techEffect(s, 'satComputeWPerKg'));
}

function sameStructure(a: SatSpec, b: SatSpec): boolean {
  return a.massKg === b.massKg && a.panelKg === b.panelKg && a.radiatorKg === b.radiatorKg && a.computeKg === b.computeKg
    && a.busKg === b.busKg && a.powerW === b.powerW && a.heatW === b.heatW && a.chipW === b.chipW
    && a.radiatorTempK === b.radiatorTempK && a.linkBps === b.linkBps && a.radiationRadPerYear === b.radiationRadPerYear;
}

/** 造好一颗进 manifest（与最后一项同结构就合并，能效按颗数加权）。 */
function pushManifest(o: OrbitalState, spec: SatSpec): void {
  const last = o.manifest.length > 0 ? o.manifest[o.manifest.length - 1] : null;
  if (last !== null && sameStructure(last.spec, spec)) {
    last.spec.flopsPerJ = (last.spec.flopsPerJ * last.count + spec.flopsPerJ) / (last.count + 1);
    last.count += 1;
  } else {
    o.manifest.push({ count: 1, spec });
  }
}

/**
 * 并入在轨批次（与最后一个批次同结构、同来源、同壳层就合并，能效按颗数加权）。地基：从地球发射，壳层取当前设计的壳层
 * （造星时没有记壳层；阶段一恒为 sso），累计剂量从 0 起。
 */
function addCohort(s: GameState, count: number, spec: SatSpec): void {
  const o = s.orbital;
  if (o.cohorts.length === 0) {
    logEvent(s, 'orbital', `第一批算力卫星入轨：${+count.toFixed(1)} 颗，每颗有效功率 ${Math.round(specEffectiveW(spec) / 1e3)} kW`, 'good');
  }
  const source: MassSource = 'earth', shell = o.design.shell;
  const last = o.cohorts.length > 0 ? o.cohorts[o.cohorts.length - 1] : null;
  if (last !== null && last.source === source && last.shell === shell && sameStructure(last.spec, spec)) {
    last.spec.flopsPerJ = (last.spec.flopsPerJ * last.count + spec.flopsPerJ * count) / (last.count + count);
    last.count += count;
  } else {
    o.cohorts.push({ id: `c${o.nextCohortId++}`, count, spec: { ...spec }, launchedDay: s.day, source, shell, cumDoseRad: 0 });
  }
}

/** 从 manifest 头部按质量取出 kg；deliver 为真时并入在轨批次。 */
function takeFromManifest(s: GameState, kg: number, deliver: boolean): void {
  const o = s.orbital;
  while (kg > MASS_EPS_KG && o.manifest.length > 0) {
    const item = o.manifest[0];
    const m = item.spec.massKg;
    const itemKg = item.count * m;
    let take: number;
    if (kg >= itemKg * (1 - 1e-12)) { take = item.count; kg -= itemKg; o.manifest.shift(); }
    else { take = kg / m; item.count -= take; kg = 0; }
    if (deliver && take > 0) addCohort(s, take, item.spec);
  }
}

/** 质量比较的绝对容差，kg（浮点累加误差；远小于一颗卫星）。 */
const MASS_EPS_KG = 1e-6;

/** 试着造一颗：凑芯片、付平台成本。成功返回 true。 */
function tryBuildOne(s: GameState): boolean {
  const o = s.orbital;
  const need = designChipW(s);
  if (o.stagedChipW < need) o.stagedChipW += takeChips(s, 'orbital', need - o.stagedChipW);
  if (o.stagedChipW < need * (1 - 1e-12)) return false;
  const bus = satBusCostUsd(o.design.massKg, o.satsBuilt + 1) * techEffect(s, 'satBusCost');
  if (!trySpendExact(s, 'spacex', bus, 'orbitalCapex')) return false;
  const spec = satSpec(o.design, currentSatTech(s));
  spec.flopsPerJ = s.chips.inventoryFlopsPerJ;
  o.stagedChipW = Math.max(0, o.stagedChipW - need);
  o.satsBuilt++;
  o.cumBuiltKg += spec.massKg;
  pushManifest(o, spec);
  return true;
}

/** 产线完工：加产能；年产目标没被调低过时跟到新上限。 */
function applyCompletions(s: GameState): void {
  const ids = s.projects.completedToday;
  if (ids.length === 0) return;
  const o = s.orbital;
  for (let k = 0; k < ids.length; k++) {
    const p = s.projects.list.find((x) => x.id === ids[k]);
    if (!p || p.template !== 'satelliteLine') continue;
    const following = o.productionPerYear >= o.lineCapacityPerYear;
    o.lineCapacityPerYear += p.size;
    if (following && o.productionPerYear < o.lineCapacityPerYear) o.productionPerYear = o.lineCapacityPerYear;
    logEvent(s, 'orbital', `卫星产线扩产 ${Math.round(p.size)} 颗/年，产能合计 ${Math.round(o.lineCapacityPerYear)} 颗/年；年产目标 ${Math.round(o.productionPerYear)} 颗`, 'good');
  }
}

/** FCC 部署期限（游戏日）与要求的在轨颗数比例。 */
const FCC = START.spacex;
const FCC_DEADLINES: readonly { day: number; fraction: number; label: string }[] = [
  { day: isoToDay(FCC.fccFirstSatelliteDeadline.value), fraction: 0, label: '首星入轨' },
  { day: isoToDay(FCC.fccDeploy10pctDeadline.value), fraction: FCC.fccDeploy10pctFraction.value, label: `部署 ${Math.round(FCC.fccDeploy10pctFraction.value * 100)}%` },
  { day: isoToDay(FCC.fccDeploy50pctDeadline.value), fraction: FCC.fccDeploy50pctFraction.value, label: `部署 ${Math.round(FCC.fccDeploy50pctFraction.value * 100)}%` },
  { day: isoToDay(FCC.fccDeployAllDeadline.value), fraction: 1, label: '全部部署' },
];

function checkFcc(s: GameState): void {
  for (let i = 0; i < FCC_DEADLINES.length; i++) {
    const d = FCC_DEADLINES[i];
    const warn = s.day === d.day - FCC_WARN_LEAD_DAYS;
    if (!warn && s.day !== d.day) continue;
    // 首星：至少 1 颗在轨；其余：在轨颗数 ≥ 批准数 × 比例。
    const need = d.fraction > 0 ? d.fraction * FCC.fccAuthorizedSatellites.value : 1;
    const have = s.orbital.metrics.satellites;
    if (have >= need) continue;
    const text = warn
      ? `FCC 期限提醒：${formatGameDate(d.day)} 前要${d.label}（${Math.round(need)} 颗），现在在轨 ${Math.floor(have)} 颗`
      : `FCC 期限已过：没有在 ${formatGameDate(d.day)} 前${d.label}（要 ${Math.round(need)} 颗，在轨 ${Math.floor(have)} 颗），未用的轨道许可面临收回`;
    logEvent(s, 'orbital', text, 'bad');
  }
}

/** 每日在轨算力（tick 顺序 7）：完工效果、入轨记账、退化、造星、提醒、metrics、压力。 */
export function stepOrbital(s: GameState): void {
  const o = s.orbital;
  applyCompletions(s);

  // 入轨与损失（launch 今天装走的，都从 manifest 头部取）
  const t = s.launch.today;
  if (t.deliveredKg.orbitalCompute > 0) takeFromManifest(s, t.deliveredKg.orbitalCompute, true);
  if (t.lostKg.orbitalCompute > 0) takeFromManifest(s, t.lostKg.orbitalCompute, false);

  // 退化
  const rate = SAT_DEGRADATION_PER_YEAR / DAYS_PER_YEAR;
  for (let i = 0; i < o.cohorts.length; i++) {
    const k = o.cohorts[i];
    const dc = k.count * rate;
    k.count -= dc;
    o.cumRemovedKg += dc * k.spec.massKg;
  }

  // 造星
  const perYear = o.productionPerYear < o.lineCapacityPerYear ? o.productionPerYear : o.lineCapacityPerYear;
  let built = 0;
  if (perYear > 0) {
    const daily = perYear / DAYS_PER_YEAR;
    o.buildProgress += daily;
    while (o.buildProgress >= 1 && tryBuildOne(s)) { o.buildProgress -= 1; built++; }
    if (o.buildProgress > 1) o.buildProgress = 1; // 停工时最多攒一颗，恢复后不集中补造
  }
  o.buildRateSmooth += (built * DAYS_PER_YEAR - o.buildRateSmooth) / ORBITAL_BUILD_SMOOTH_DAYS;

  // 等发射却没有运力份额的提醒
  if (o.manifest.length > 0 && s.launch.manifest.orbitalCompute <= 0) {
    if (!o.idleReminderSent) {
      o.idleReminderSent = true;
      logEvent(s, 'orbital', `有 ${Math.round(manifestCount(o))} 颗算力卫星在等发射，但发射计划里给算力卫星的运力份额是 0`, 'bad');
    }
  } else if (o.idleReminderSent) o.idleReminderSent = false;

  checkFcc(s);
  summarizeOrbital(o);
  const chipW = designChipW(s);
  o.pressure.demand = perYear * chipW;
  o.pressure.supply = o.buildRateSmooth * chipW;
}

/** 待发射的颗数。 */
export function manifestCount(o: OrbitalState): number {
  let n = 0;
  for (let i = 0; i < o.manifest.length; i++) n += o.manifest[i].count;
  return n;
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
    // ---- M4 地基：只有桩（M4 实现包 A 实现）----
    case 'setSatelliteShell':
      return { ok: false, code: 'unsupported', message: '换轨道壳层还没有开放' };
    case 'setSatelliteSizeClass':
      return { ok: false, code: 'unsupported', message: '换卫星规格还没有开放' };
    case 'deorbitCohort':
      return { ok: false, code: 'unsupported', message: '主动离轨还没有开放' };
  }
}

/** 'kesslerCascade'、'solarStorm' 决策。地基包：桩（这两种决策还不会出现），接受任何选项、不做事。 */
export function resolveOrbitalDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}
