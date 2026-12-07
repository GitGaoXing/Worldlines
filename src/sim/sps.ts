// sps.ts — 太阳能发电卫星（SPS）：月面物料造、放地球同步轨道（GEO）、微波送电到地面整流天线、卖给地面 AI 机房（M4 实现包 L，调度方 R-17）。
//
// 【所有权】state.orbital 的子对象 orbital.sps（与 orbital.ts 同一个切片、同一个写者：只由 stepOrbital 调进来，行动经 handleOrbitalAction）。
// 单开一个文件是为了把 SPS 的规则放在一处；清单、物料仓、装配、质量链这些管线仍在 orbital.ts。
// 读：phase.current；projects.completedToday（rectenna 完工）；ground.metrics.effectiveW（自家地面机房开局之后新增的用电）；
// markets.snapshot.aiPowerGW（世界 AI 用电：M4-M 起读季度市场快照，与 markets 同一个快照；设计第 9 节）；START（1978 参考系统、电费）。
// 写：orbital.sps；在轨移除记进 orbital.cumRemovedKg / cumRemovedMoonKg（与算力卫星同一套质量链）、造套件记 orbital.cumBuiltKg；
// 钱经 economy（造套件 trySpendExact 记 'orbitalCapex'，售电 earn）。
//
// 【机制】阶段 < 3 什么都不做（orbital.sps 停在初值；setSpsBuildRate 被拒并说明原因）。阶段三起：
// - 套件：玩家定年建造量 buildRateWPerYear（W 发电 / 年，默认 0）。每天进度 += 年量 / 364，攒够一件就造一件 SPS 发射机套件（装船单位，
//   SPS_KIT_MODULE_KG，对应发电 SPS_MODULE_W），要同时满足：GEO 还有槽位（在轨 + 在途 + 在仓的发电不超过 SPS_GEO_CAPACITY_W）、物料仓里
//   没被预订的月面物料够装这一件（三类都够；造的时候预订，同 K 的规则）、付得起电子件的钱（SPS_TX_USD_PER_W）。不要芯片。
//   造不了就当天停，进度最多留一件（不集中补造）。套件交给 orbital 排进 manifest：和计算套件一起排在整星前面，先上火箭。
// - 和计算套件抢物料：SPS 先造（stepOrbital 里排在造卫星之前）。理由：计算卫星缺物料时会改造地球整星（K 的规则），SPS 没有退路；
//   SPS 的量由年建造量控制，设 0 就一点不占。物料不够下一件时把下一件要的物料扣下（计算套件只能用剩下的），否则每颗只要几吨的
//   计算套件会每天先把物料吃光、SPS 永远攒不够一件；物料仓上限也至少给 SPS 留一件的物料（orbital.capDepot）。
// - 规格（每件，功能等效，同 K 的写法）：
//     太阳阵 = 发电 / LUNAR_PANEL_W_PER_KG（月壤太阳翼）；
//     散热板 = 发射机废热 / 2εσT⁴ × LUNAR_RADIATOR_KG_PER_M2，废热 = 发电 × 阵列配电 × 滑环 × 天线配电 × (1 − 直流转微波)；
//     结构   = 发电 × (参考系统结构 + 配电) / 参考系统太阳阵输出 × LUNAR_STRUCTURE_MASS_FACTOR（月面造）；
//     地球件 = 发电 × 参考系统发射子阵 / 太阳阵输出 × SPS_TX_MASS_FACTOR（固态功放、相控阵电子件）。
//   在 SatSpec 里 kit、sps 为真；massKg = earthKg = 地球件；computeKg = 0；busKg = 地球件 + 月面结构（orbital.kitStructureKg 给出月面结构）；
//   powerW = 发电（太阳阵直流，阶段三门槛的口径），heatW = 发射机废热，chipW = 0（有效功率 0：不算力、不占回传、不卖算力）。
// - 装配：套件到轨进物料仓 depot.kits，orbital.assembleKits 按物料装（与计算套件同一段代码），装好的交给 addSpsBatch 进 sps.batches。
// - 在轨：batches 的 count 是“件”数（实数）。每天按 SPS_ARRAY_DEGRADATION_PER_YEAR + SPS_GEO_COLLISION_LOSS_PER_YEAR 连续减少，
//   质量按地球、月面两部分记进 orbital 的两个移除量。GEO 不进 SHELL_IDS：槽位 = floor(GEO 圆周 / SPS_GEO_SPACING_M)，每个槽位一颗
//   参考系统规模的 SPS（START spsArrayOutputPerSatellite）。剂量只进读数（spec.radiationRadPerYear）。
// - 送电（每天，tick 顺序 7）：
//     波束        = 发电 × GEO 日照可用率 × 空间段效率（阵列配电、滑环、天线配电、直流转微波、发射天线）；
//     整流天线直流 = min(波束 × 地面段效率（大气、收集、整流）, 整流天线容量 rectennaW)；能送 = 直流 × 并网接口效率。
//   先抵自家地面机房开局之后新增的用电（selfUseW；ground 第二天按它少付电费），剩下的卖给世界 AI 机房：上限 = 世界 AI 用电 ×
//   SPS_WORLD_AI_SHARE_MAX，价 = START 每瓦年电费 × SPS_POWER_PRICE_FACTOR。收入记 SpaceX 的 'otherRevenue'（收入线表在 economy、
//   界面的 FLOW_LABELS 在 selectors.ts 是穷举的，加新线要改界面文件，不在本包范围），读数 metrics.revenueUsdPerYear 单列。
//   用不掉也卖不掉的弃掉（curtailedW），所以送到地面 deliveredW = 自用 + 售出。
//   （M5 I5a，W-14）阶段四起小行星带一轮开始时锁定的送电 belt.beamLockedW 从发电里先扣掉（那部分电送去 2.7 AU，不再朝地球送、不再卖），
//   波束按扣过的发电算；阶段 < 4 锁定的送电恒为 0，逐位不变。送电少卖的钱不另扣（小行星带只把它记进 belt.cum.beamUsd 作读数，spsSoldWFor）。
// - 整流天线：项目模板 rectenna（size = 直流输出 W），完工当天 rectennaW += size。
// - 读数 metrics：每天在 stepOrbital 末尾重算（stepSpsPower），不分配内存。

import {
  DAYS_PER_YEAR, LUNAR_PANEL_W_PER_KG, LUNAR_PHASE, LUNAR_RADIATOR_KG_PER_M2, LUNAR_STRUCTURE_MASS_FACTOR, MAX_COHORTS,
  SPS_ARRAY_DEGRADATION_PER_YEAR, SPS_GEO_COLLISION_LOSS_PER_YEAR, SPS_GEO_DOSE_MUL, SPS_GEO_ECLIPSE_AVAILABILITY, SPS_GEO_SPACING_M,
  SPS_KIT_MODULE_KG, SPS_POWER_PRICE_FACTOR, SPS_TX_MASS_FACTOR, SPS_TX_RADIATOR_TEMP_K, SPS_TX_USD_PER_W, SPS_WORLD_AI_SHARE_MAX,
} from '../data/balance';
import { START } from '../data/start2027';
import { W_PER_GW } from '../data/priors';
import { GEO_RING_CIRCUMFERENCE_M, radiatorCapacityW } from './physics';
import { earn, trySpendExact } from './economy';
import { logEvent } from './events';
import type { ActionResult } from './actions';
import type { ManifestItem, MoonKg, OrbitalState, SatSpec } from './orbital';
import type { GameState } from './state';

// ============================================================================
// 常数（全部由 START 与 balance 推出，模块加载时算一次）
// ============================================================================

const E = START.engineering;

/** 太阳阵直流里送进发射机的份额：阵列配电 × 滑环 × 天线配电（START，1978 参考系统）。 */
export const SPS_ETA_TO_TX = E.spsArrayDistributionEfficiency.value * E.spsSlipRingEfficiency.value * E.spsAntennaDistributionEfficiency.value;
/** 空间段效率：太阳阵直流 → 发射天线辐射的微波（不含地影）= 送进发射机的份额 × 直流转微波 × 发射天线。约 0.74。 */
export const SPS_ETA_SPACE = SPS_ETA_TO_TX * E.spsDcToRfEfficiency.value * E.spsTransmitAntennaEfficiency.value;
/** 地面段效率：波束 → 整流天线直流输出 = 大气 × 收集 × 整流。约 0.77。 */
export const SPS_ETA_GROUND = E.spsAtmosphereEfficiency.value * E.spsRectennaCollectionEfficiency.value * E.spsRectennaRfToDcEfficiency.value;
/** 并网接口效率：整流天线直流 → 送到地面用户。 */
export const SPS_ETA_GRID = E.spsGridInterfaceEfficiency.value;
/** 每瓦发电的发射机废热，W/W = 送进发射机的直流 × (1 − 直流转微波效率)。 */
export const SPS_HEAT_PER_W = SPS_ETA_TO_TX * (1 - E.spsDcToRfEfficiency.value);
/** 每瓦发电的地球件（发射机电子件），kg/W = 参考系统发射子阵 / 太阳阵输出 × SPS_TX_MASS_FACTOR。 */
export const SPS_KIT_KG_PER_W = (E.spsTransmitterSubarrayMass.value / E.spsArrayOutputPerSatellite.value) * SPS_TX_MASS_FACTOR;
/** 一件发射机套件（装船单位）对应的发电，W。 */
export const SPS_MODULE_W = SPS_KIT_MODULE_KG / SPS_KIT_KG_PER_W;
/** GEO 一个槽位的 SPS 发电，W：1978 参考系统的单星太阳阵输出。 */
export const SPS_SATELLITE_W = E.spsArrayOutputPerSatellite.value;
/** GEO 槽位数 = floor(GEO 圆周 / 间距)。 */
export const SPS_GEO_SLOTS = Math.floor(GEO_RING_CIRCUMFERENCE_M / SPS_GEO_SPACING_M);
/** GEO 能放的 SPS 发电，W（约 24 TW）。 */
export const SPS_GEO_CAPACITY_W = SPS_GEO_SLOTS * SPS_SATELLITE_W;
/** 售电价，美元 / (W·年) = START 每瓦年电费 × SPS_POWER_PRICE_FACTOR。 */
export const SPS_PRICE_USD_PER_W_YEAR = START.world.dataCenterEnergyCostPerWattYear.value * SPS_POWER_PRICE_FACTOR;
/** 每天的在轨损失率（太阳阵退化 + GEO 碰撞）。 */
const LOSS_PER_DAY = (SPS_ARRAY_DEGRADATION_PER_YEAR + SPS_GEO_COLLISION_LOSS_PER_YEAR) / DAYS_PER_YEAR;

/** 一件 SPS 发射机套件的规格（模板；spsKitSpec 给拷贝）。 */
const SPS_KIT: Readonly<SatSpec> = (() => {
  const w = SPS_MODULE_W, kit = SPS_KIT_MODULE_KG;
  const heatW = w * SPS_HEAT_PER_W;
  const radiatorM2 = heatW / radiatorCapacityW(1, E.radiatorEmissivity.value, SPS_TX_RADIATOR_TEMP_K);
  const structureKg = w * ((E.spsStructureMassSi.value + E.spsPowerDistributionMassSi.value) / E.spsArrayOutputPerSatellite.value) * LUNAR_STRUCTURE_MASS_FACTOR;
  return {
    massKg: kit, panelKg: w / LUNAR_PANEL_W_PER_KG, radiatorKg: radiatorM2 * LUNAR_RADIATOR_KG_PER_M2, computeKg: 0, busKg: kit + structureKg,
    powerW: w, heatW, chipW: 0, flopsPerJ: 0, radiatorTempK: SPS_TX_RADIATOR_TEMP_K, linkBps: 0,
    radiationRadPerYear: E.leoDosePerYearSso.value * SPS_GEO_DOSE_MUL, shell: 'sso', spaceGradeShare: 0, earthKg: kit, kit: true, sps: true,
  };
})();

/** 一件套件装配要的三类月面物料，kg（结构 = busKg + computeKg − earthKg，与 orbital.kitStructureKg 同式，预订与装配用同一个数）。 */
export const SPS_MODULE_NEED: Readonly<MoonKg> = {
  panel: SPS_KIT.panelKg, radiator: SPS_KIT.radiatorKg, structure: SPS_KIT.busKg + SPS_KIT.computeKg - SPS_KIT.earthKg,
};

/** 每瓦发电要的月面物料，kg/W（物料仓的缓冲、月面投射的配比用）。 */
export const SPS_NEED_PER_W: Readonly<MoonKg> = {
  panel: SPS_MODULE_NEED.panel / SPS_MODULE_W, radiator: SPS_MODULE_NEED.radiator / SPS_MODULE_W, structure: SPS_MODULE_NEED.structure / SPS_MODULE_W,
};

/** 一件 SPS 发射机套件的规格（新对象；归调用方所有）。 */
export function spsKitSpec(): SatSpec {
  return { ...SPS_KIT };
}

// ============================================================================
// 状态
// ============================================================================

/** 在轨的一批 SPS（装配好的规格，同结构合并；规格全由常数定，所以正常只有一批）。 */
export interface SpsBatch {
  id: string;
  /** 在轨的套件件数（实数，老化连续减少）；发电 = count × spec.powerW。 */
  count: number;
  /** 装配好的规格（sps = true、kit = false；massKg = 各部件之和，earthKg = 套件质量）。 */
  spec: SatSpec;
  /** 第一次装配的日子。 */
  builtDay: number;
}

/** SPS 的每日读数（stepSpsPower 重算；阶段三之前全为 0）。 */
export interface SpsMetrics {
  /** 在轨发电折合成参考系统的颗数（发电 / SPS_SATELLITE_W）。 */
  satellites: number;
  /** 太阳阵直流发电，W（阶段三门槛与卡尔达舍夫指数的口径）。 */
  generationW: number;
  /** 发射天线辐射的微波（含 GEO 地影），W。 */
  beamW: number;
  /** 整流天线的直流输出（按容量封顶），W。 */
  rectennaDcW: number;
  /** 送到地面（自用 + 售出），W。 */
  deliveredW: number;
  /** 抵扣自家地面机房开局之后新增的用电，W（ground 第二天按它少付电费）。 */
  selfUseW: number;
  /** 卖给世界 AI 机房，W。 */
  soldW: number;
  /** 整流天线能送、但用不掉也卖不掉而弃掉的，W。 */
  curtailedW: number;
  /** 售电上限 = 世界 AI 用电 × SPS_WORLD_AI_SHARE_MAX，W。 */
  demandCapW: number;
  /** 售电价，美元 / (W·年)。 */
  priceUsdPerWYear: number;
  /** 售电收入（年化）= soldW × priceUsdPerWYear，美元/年（每天记 1/364 进 SpaceX 的 'otherRevenue'）。 */
  revenueUsdPerYear: number;
  /** 在轨 SPS 总质量，kg；其中月面物料 moonKg（其余是地球送的发射机电子件）。 */
  massKg: number;
  moonKg: number;
  /** 在途（manifest + held）的 SPS 套件：对应发电 W、质量 kg。 */
  kitsInTransitW: number;
  kitsInTransitKg: number;
  /** 在物料仓里等装配的 SPS 套件：对应发电 W、质量 kg。 */
  kitsInDepotW: number;
  kitsInDepotKg: number;
}

export interface SpsState {
  /** 年建造量，W（发电）/ 年（setSpsBuildRate；默认 0 = 不造）。 */
  buildRateWPerYear: number;
  /** 小数累进的建造进度，W（攒够 SPS_MODULE_W 造一件；造不了时最多留一件）。 */
  buildProgressW: number;
  batches: SpsBatch[];
  nextId: number;
  /** 整流天线容量（直流输出），W：rectenna 项目完工累加。 */
  rectennaW: number;
  /** 2027 年以来装配上的 SPS 发电合计，W（读数）。 */
  cumAssembledW: number;
  /** “GEO 槽位用完了”的提醒是否已经记过（腾出槽位后清掉）。 */
  geoFullNotified: boolean;
  metrics: SpsMetrics;
}

function zeroMetrics(): SpsMetrics {
  return {
    satellites: 0, generationW: 0, beamW: 0, rectennaDcW: 0, deliveredW: 0, selfUseW: 0, soldW: 0, curtailedW: 0, demandCapW: 0,
    priceUsdPerWYear: 0, revenueUsdPerYear: 0, massKg: 0, moonKg: 0, kitsInTransitW: 0, kitsInTransitKg: 0, kitsInDepotW: 0, kitsInDepotKg: 0,
  };
}

/** SPS 的初值（开局与第 4 版存档迁移共用；阶段三之前一直停在这里）。 */
export function initSps(): SpsState {
  return {
    buildRateWPerYear: 0, buildProgressW: 0, batches: [], nextId: 1, rectennaW: 0, cumAssembledW: 0, geoFullNotified: false,
    metrics: zeroMetrics(),
  };
}

// ============================================================================
// 读数（纯函数）
// ============================================================================

/** 一张清单里 SPS 套件对应的发电，W。 */
function queuedW(list: readonly ManifestItem[]): number {
  let w = 0;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (m.spec.sps === true) w += m.count * m.spec.powerW;
  }
  return w;
}

/** 占着 GEO 槽位的 SPS 发电，W：在轨 + 在途（manifest、held）+ 在仓（depot.kits）。不分配内存。 */
export function spsCommittedW(o: OrbitalState): number {
  let w = queuedW(o.manifest) + queuedW(o.held) + queuedW(o.depot.kits);
  const bs = o.sps.batches;
  for (let i = 0; i < bs.length; i++) w += bs[i].count * bs[i].spec.powerW;
  return w;
}

/** 在轨 SPS 的地球部分与月面部分，kg（不变量第 3 组的两条链用）。 */
export function spsMassSplitKg(o: OrbitalState): { earthKg: number; moonKg: number } {
  let e = 0, m = 0;
  const bs = o.sps.batches;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i], x = b.spec;
    e += b.count * x.earthKg;
    m += b.count * (x.massKg - x.earthKg);
  }
  return { earthKg: e, moonKg: m };
}

/** 整流天线的地面面积，m²（1978 参考系统：单星 5 GW 并网对应 78.54 km²；按直流输出折算）。 */
export function rectennaAreaM2(dcW: number): number {
  return (dcW * SPS_ETA_GRID * E.spsRectennaAreaPerSatellite.value) / E.spsGridPowerPerSatellite.value;
}

// ============================================================================
// 每日步进的几段（stepOrbital 调用，阶段三起）
// ============================================================================

/** rectenna 项目完工：加整流天线容量。 */
export function applySpsCompletions(s: GameState): void {
  const ids = s.projects.completedToday;
  if (ids.length === 0) return;
  const sp = s.orbital.sps, list = s.projects.list;
  for (let k = 0; k < ids.length; k++) {
    let p = null;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].id === ids[k]) { p = list[i]; break; }
    if (p === null || p.template !== 'rectenna') continue;
    sp.rectennaW += p.size;
    logEvent(s, 'orbital', `整流天线建成：新增直流输出 ${fmtW(p.size)}（占地约 ${Math.round(rectennaAreaM2(p.size) / 1e6)} km²），合计 ${fmtW(sp.rectennaW)}`, 'good');
  }
}

/** 在轨 SPS 每天的损失（太阳阵退化 + GEO 碰撞）：件数连续减少，质量按地球、月面两部分记进 orbital 的移除量。 */
export function ageSps(s: GameState): void {
  const o = s.orbital, bs = o.sps.batches;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i], x = b.spec;
    const dc = b.count * LOSS_PER_DAY;
    b.count -= dc;
    o.cumRemovedKg += dc * x.earthKg;
    o.cumRemovedMoonKg += dc * (x.massKg - x.earthKg);
  }
}

/**
 * 造 SPS 发射机套件（在造卫星之前调用，先占物料）。free 是物料仓里还没被预订的月面物料（就地扣掉这里预订的，之后造卫星接着用）；
 * queue 把套件排进 manifest（orbital 的 insertKit：排在整星前面）。
 * 物料不够下一件时，把下一件要的物料从 free 里扣下（free 可以变成负数）：计算套件每颗只要几吨，若不扣下，每天投上来的物料都会被
 * 计算套件先吃掉，SPS（每件一千多吨）永远攒不够——扣下后物料在仓里攒到一件就造。钱不够或 GEO 满了不扣（那时 SPS 本来就造不了）。
 */
export function buildSpsKits(s: GameState, free: MoonKg, queue: (o: OrbitalState, item: ManifestItem) => void): void {
  const o = s.orbital, sp = o.sps;
  const rate = sp.buildRateWPerYear;
  if (!(rate > 0)) { sp.buildProgressW = 0; return; }
  const w = SPS_MODULE_W, need = SPS_MODULE_NEED;
  sp.buildProgressW += rate / DAYS_PER_YEAR;
  if (sp.buildProgressW < w) return;
  let room = SPS_GEO_CAPACITY_W - spsCommittedW(o);
  while (sp.buildProgressW >= w) {
    if (room < w) {
      if (!sp.geoFullNotified) {
        sp.geoFullNotified = true;
        logEvent(s, 'orbital', `地球同步轨道的 SPS 槽位用满了（${SPS_GEO_SLOTS} 个槽位、约 ${fmtW(SPS_GEO_CAPACITY_W)} 发电）：在轨的老化腾出槽位前不再造 SPS 套件`, 'bad');
      }
      break;
    }
    if (free.panel < need.panel || free.radiator < need.radiator || free.structure < need.structure) {
      free.panel -= need.panel; free.radiator -= need.radiator; free.structure -= need.structure; // 扣下下一件的物料（见上）
      break;
    }
    if (!trySpendExact(s, 'spacex', w * SPS_TX_USD_PER_W, 'orbitalCapex')) break;
    free.panel -= need.panel; free.radiator -= need.radiator; free.structure -= need.structure;
    o.cumBuiltKg += SPS_KIT.massKg;
    queue(o, { count: 1, spec: spsKitSpec() });
    sp.buildProgressW -= w;
    room -= w;
  }
  if (sp.geoFullNotified && room >= w) sp.geoFullNotified = false;
  if (sp.buildProgressW > w) sp.buildProgressW = w; // 造不了时最多留一件，恢复后不集中补造
}

/** 同结构（SPS 的规格全由常数定，正常总是同结构）。 */
function sameSpsSpec(a: SatSpec, b: SatSpec): boolean {
  return a.massKg === b.massKg && a.panelKg === b.panelKg && a.radiatorKg === b.radiatorKg && a.busKg === b.busKg
    && a.earthKg === b.earthKg && a.powerW === b.powerW && a.heatW === b.heatW;
}

/**
 * 装配好的 SPS 进在轨批次（orbital.assembleKits 调用）：并进同结构的最后一批，否则新开一批；批次数超过 MAX_COHORTS 时把最旧的两批
 * 按件数加权合并（Σ 件数 × 各字段守恒）。阶段 ≥ 2 时把装配的发电记进 growth.pendingAddedW（I-6 的白名单）。
 */
export function addSpsBatch(s: GameState, count: number, spec: SatSpec): void {
  const o = s.orbital, sp = o.sps, bs = sp.batches;
  if (s.phase.current >= 2) o.growth.pendingAddedW += count * spec.powerW;
  if (sp.cumAssembledW === 0) {
    logEvent(s, 'orbital', `第一批太阳能发电卫星（SPS）在地球同步轨道装配完成：发电 ${fmtW(count * spec.powerW)}；地球只送发射机电子件 `
      + `${+((count * spec.earthKg) / 1e3).toFixed(1)} 吨，太阳阵、散热板和结构 ${+((count * (spec.massKg - spec.earthKg)) / 1e3).toFixed(0)} 吨都是月面物料`, 'good');
  }
  sp.cumAssembledW += count * spec.powerW;
  const last = bs.length > 0 ? bs[bs.length - 1] : null;
  if (last !== null && sameSpsSpec(last.spec, spec)) { last.count += count; return; }
  bs.push({ id: `sps${sp.nextId++}`, count, spec: { ...spec }, builtDay: s.day });
  while (bs.length > MAX_COHORTS) {
    const a = bs[0], b = bs[1], x = a.spec, y = b.spec, n = a.count + b.count;
    if (n > 0) {
      const avg = (u: number, v: number): number => (a.count * u + b.count * v) / n;
      x.massKg = avg(x.massKg, y.massKg); x.earthKg = avg(x.earthKg, y.earthKg); x.panelKg = avg(x.panelKg, y.panelKg);
      x.radiatorKg = avg(x.radiatorKg, y.radiatorKg); x.busKg = avg(x.busKg, y.busKg); x.powerW = avg(x.powerW, y.powerW); x.heatW = avg(x.heatW, y.heatW);
    }
    a.count = n;
    bs.splice(1, 1);
  }
}

/**
 * 每天的读数与送电（stepOrbital 末尾，装配、老化之后）：在轨合计、在途与在仓的套件、波束、整流天线、自用、售电；售出的那部分当天记
 * 1/364 年收入进 SpaceX。不分配内存。
 */
export function stepSpsPower(s: GameState): void {
  const o = s.orbital, sp = o.sps, m = sp.metrics;
  let gen = 0, mass = 0, moon = 0;
  const bs = sp.batches;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i], x = b.spec;
    gen += b.count * x.powerW;
    mass += b.count * x.massKg;
    moon += b.count * (x.massKg - x.earthKg);
  }
  m.satellites = gen / SPS_SATELLITE_W;
  m.generationW = gen;
  m.massKg = mass;
  m.moonKg = moon;
  let tw = 0, tk = 0, dw = 0, dk = 0;
  for (let i = 0; i < o.manifest.length; i++) {
    const it = o.manifest[i];
    if (it.spec.sps === true) { tw += it.count * it.spec.powerW; tk += it.count * it.spec.massKg; }
  }
  for (let i = 0; i < o.held.length; i++) {
    const it = o.held[i];
    if (it.spec.sps === true) { tw += it.count * it.spec.powerW; tk += it.count * it.spec.massKg; }
  }
  for (let i = 0; i < o.depot.kits.length; i++) {
    const it = o.depot.kits[i];
    if (it.spec.sps === true) { dw += it.count * it.spec.powerW; dk += it.count * it.spec.massKg; }
  }
  m.kitsInTransitW = tw; m.kitsInTransitKg = tk; m.kitsInDepotW = dw; m.kitsInDepotKg = dk;
  // 送电：波束 → 整流天线（封顶）→ 并网；先自用，再售出，其余弃掉。M5 I5a（W-14）：先扣掉锁定给小行星带的送电
  const lock = s.belt.beamLockedW;
  const earthGen = lock > 0 ? (gen > lock ? gen - lock : 0) : gen;
  const beam = earthGen * SPS_GEO_ECLIPSE_AVAILABILITY * SPS_ETA_SPACE;
  const raw = beam * SPS_ETA_GROUND;
  const dc = raw < sp.rectennaW ? raw : sp.rectennaW;
  const potential = dc * SPS_ETA_GRID;
  const extra = s.ground.metrics.effectiveW - START.spacex.computePower.value;
  const self = extra > 0 ? (potential < extra ? potential : extra) : 0;
  const cap = spsDemandCapW(s);
  const rest = potential - self;
  const sold = rest < cap ? rest : cap;
  m.beamW = beam;
  m.rectennaDcW = dc;
  m.selfUseW = self;
  m.soldW = sold;
  m.deliveredW = self + sold;
  m.curtailedW = potential - self - sold;
  m.demandCapW = cap;
  m.priceUsdPerWYear = SPS_PRICE_USD_PER_W_YEAR;
  m.revenueUsdPerYear = sold * SPS_PRICE_USD_PER_W_YEAR;
  if (sold > 0) earn(s, 'spacex', m.revenueUsdPerYear / DAYS_PER_YEAR, 'otherRevenue');
}

/** 卖给世界 AI 机房的上限，W（全球 AI 用电读季度市场快照 × SPS_WORLD_AI_SHARE_MAX；M4-M）。 */
function spsDemandCapW(s: Readonly<GameState>): number {
  const capW = s.markets.snapshot.aiPowerGW * W_PER_GW * SPS_WORLD_AI_SHARE_MAX;
  return capW > 0 ? capW : 0;
}

/**
 * （M5 I5a，W-14）SPS 发电为 genW 时能卖出的功率，W（与 stepSpsPower 同一套式子：波束 → 整流天线封顶 → 并网 → 先自用、再售出到需求上限）。
 * 小行星带用它算“锁定的送电少卖了多少电”（belt.cum.beamUsd 的读数，不扣钱）。纯查询，不分配内存。
 */
export function spsSoldWFor(s: Readonly<GameState>, genW: number): number {
  if (!(genW > 0)) return 0;
  const raw = genW * SPS_GEO_ECLIPSE_AVAILABILITY * SPS_ETA_SPACE * SPS_ETA_GROUND;
  const dc = raw < s.orbital.sps.rectennaW ? raw : s.orbital.sps.rectennaW;
  const potential = dc * SPS_ETA_GRID;
  const extra = s.ground.metrics.effectiveW - START.spacex.computePower.value;
  const self = extra > 0 ? (potential < extra ? potential : extra) : 0;
  const cap = spsDemandCapW(s), rest = potential - self;
  return rest < cap ? rest : cap;
}

// ============================================================================
// 行动
// ============================================================================

/** setSpsBuildRate：阶段三起才能设（W 发电 / 年，形状校验保证有限、非负）。 */
export function setSpsBuildRate(s: GameState, wPerYear: number): ActionResult {
  if (s.phase.current < LUNAR_PHASE) {
    return { ok: false, code: 'blocked', message: '要到阶段三才能造太阳能发电卫星（SPS）：它的太阳阵、散热板和结构都用月面物料' };
  }
  s.orbital.sps.buildRateWPerYear = wPerYear;
  return { ok: true };
}

// ============================================================================
// 不变量（invariants.checkInvariants 第 12 组调用）
// ============================================================================

const TOL = 1e-9;

function nonNeg(x: number): boolean {
  return Number.isFinite(x) && x >= 0;
}

function over(a: number, b: number): boolean {
  return a > b * (1 + TOL) + 1e-6;
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= TOL * Math.max(1, Math.abs(a), Math.abs(b)) + 1e-6;
}

/**
 * M4-L 的不变量：返回第一处问题的说明，没有问题返回 null。发电非负；波束 ≤ 发电 × 空间段效率；整流天线直流 ≤ min(波束 × 地面段效率,
 * 容量)；送到地面 ≤ 直流 × 并网效率，且 = 自用 + 售出；售出 ≤ 需求上限；收入 = 售出 × 价格；在轨 + 在途 + 在仓 ≤ GEO 容量；
 * 在轨批次都是装配好的 SPS，算力卫星的批次里没有 SPS，清单与物料仓里的 SPS 都是套件。阶段三之前停在初值。
 */
export function checkSpsInvariants(s: GameState): string | null {
  const o = s.orbital, sp = o.sps, m = sp.metrics;
  if (s.phase.current < LUNAR_PHASE) {
    // 阶段三之前停在初值（便宜的抽查；下面的条件在初值上都成立，阶段一、二不用再算）
    if (sp.batches.length !== 0 || sp.buildRateWPerYear !== 0 || sp.buildProgressW !== 0 || sp.rectennaW !== 0 || sp.cumAssembledW !== 0
      || m.generationW !== 0 || m.deliveredW !== 0 || m.soldW !== 0 || m.selfUseW !== 0 || m.revenueUsdPerYear !== 0) {
      return '阶段三之前 SPS 应停在初值';
    }
    return null;
  }
  if (!nonNeg(sp.buildRateWPerYear) || !nonNeg(sp.buildProgressW) || !nonNeg(sp.rectennaW) || !nonNeg(sp.cumAssembledW)) {
    return `年建造量 ${sp.buildRateWPerYear}、进度 ${sp.buildProgressW}、整流天线 ${sp.rectennaW}、累计装配 ${sp.cumAssembledW} 应为非负有限数`;
  }
  if (over(sp.buildProgressW, SPS_MODULE_W)) return `建造进度 ${sp.buildProgressW} W 超过一件套件 ${SPS_MODULE_W} W（造不了时最多留一件）`;
  for (const k of Object.keys(m) as (keyof SpsMetrics)[]) if (!nonNeg(m[k])) return `读数 ${k} = ${m[k]}`;
  let gen = 0;
  for (const b of sp.batches) {
    const x = b.spec;
    if (!nonNeg(b.count)) return `SPS 批次 ${b.id} 的件数 = ${b.count}`;
    if (x.sps !== true || x.kit) return `SPS 批次 ${b.id} 不是装配好的 SPS`;
    if (x.chipW !== 0 || x.computeKg !== 0) return `SPS 批次 ${b.id} 带了芯片`;
    if (!(x.earthKg > 0 && x.earthKg <= x.massKg) || !nonNeg(x.powerW)) return `SPS 批次 ${b.id} 的地球部分 ${x.earthKg} / 质量 ${x.massKg} kg、发电 ${x.powerW} W 不对`;
    gen += b.count * x.powerW;
  }
  for (const k of o.cohorts) if (k.spec.sps === true) return `算力卫星批次 ${k.id} 是 SPS`;
  for (const list of [o.manifest, o.held, o.depot.kits]) {
    for (const it of list) if (it.spec.sps === true && !it.spec.kit) return '清单或物料仓里的 SPS 应是没装配的套件';
  }
  if (!near(m.generationW, gen)) return `SPS 发电读数 ${m.generationW} W ≠ 批次合计 ${gen} W`;
  if (over(m.beamW, m.generationW * SPS_ETA_SPACE)) return `波束 ${m.beamW} W 超过发电 ${m.generationW} W × 空间段效率 ${SPS_ETA_SPACE}`;
  if (over(m.rectennaDcW, m.beamW * SPS_ETA_GROUND) || over(m.rectennaDcW, sp.rectennaW)) {
    return `整流天线直流 ${m.rectennaDcW} W 超过 min(波束 × 地面段效率 ${m.beamW * SPS_ETA_GROUND}, 容量 ${sp.rectennaW})`;
  }
  if (over(m.deliveredW, m.rectennaDcW * SPS_ETA_GRID)) return `送到地面 ${m.deliveredW} W 超过直流 ${m.rectennaDcW} W × 并网效率`;
  if (!near(m.selfUseW + m.soldW, m.deliveredW)) return `自用 ${m.selfUseW} + 售出 ${m.soldW} ≠ 送到地面 ${m.deliveredW} W`;
  if (over(m.soldW, m.demandCapW)) return `售出 ${m.soldW} W 超过需求上限 ${m.demandCapW} W`;
  if (!near(m.revenueUsdPerYear, m.soldW * m.priceUsdPerWYear)) return `售电收入 ${m.revenueUsdPerYear} ≠ 售出 ${m.soldW} × 价格 ${m.priceUsdPerWYear}`;
  const committed = spsCommittedW(o);
  if (over(committed, SPS_GEO_CAPACITY_W)) return `在轨 + 在途 + 在仓的 SPS 发电 ${committed} W 超过 GEO 容量 ${SPS_GEO_CAPACITY_W} W`;
  return null;
}

function fmtW(w: number): string {
  if (w >= 1e12) return `${+(w / 1e12).toFixed(2)} TW`;
  if (w >= 1e9) return `${+(w / 1e9).toFixed(2)} GW`;
  if (w >= 1e6) return `${+(w / 1e6).toFixed(1)} MW`;
  return `${Math.round(w / 1e3)} kW`;
}
