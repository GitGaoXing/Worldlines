// lunar.ts — 月面工业：基地供电与储能、Boring 掩体、月壤产线、质量投射器、遥操作/自主、月夜（M4 设计第 3.3、6 节）。
//
// 【所有权】切片 state.lunar。只有本文件改写它。M4 实现包 D 填。
// 读（D 包接上以后）：launch.today.deliveredKg.lunarCargo（地球送来的基建物资）、optimus.stock.lunar（镜像到 optimusOnMoon）、
//     projects.completedToday（月面项目完工）、events.announced（公开过的 ROB 里程碑；不读 world.state.ms，见设计第 9 节）。
// 写：只写 state.lunar。发件箱 today.toOrbitKg（今天投射上轨道的月面物料），orbital 排在后面读。
// 随机流：'lunar'（地基新增，暂未使用）。
//
// 【地基包的状态】切片、类型和接口都定了，stepLunar 是空操作，切片全是零（阶段一、二不碰月面）。
// 阶段三门槛的两个读数也在这里（phases.ts 读）：moonMassShare 读窗口里预先维护的两个和（热路径不分配、不 reduce），
// 现在窗口是空的，恒为 0；playerSpacePowerW 按调度方 R-1 的口径（装机发电：在轨发电 + 月面电源）。
//
// 【D 包要实现的】（tick 顺序 6b：launch 之后——地球来的物资先到；orbital 之前——月面物料当天进装配）
// - 掩体、三条月壤产线、质量投射器、月夜（R-13：极地起步，base.polarShare 是极地站址的份额，扩张到非极地才要过月夜）。
// - window：364 天滚动窗口（定长环形缓冲，不许无界增长），earthSumKg / moonSumKg 随窗口增减维护。
// - 质量守恒的月球链（不变量 I-3），见 checkLunarInvariants。

import { makePressure, type Pressure } from './ids';
import type { GameState, InitContext } from './state';

/** 一台质量投射器。 */
export interface MassDriver {
  id: string;
  /** 吞吐，kg/年。 */
  throughputKgPerYear: number;
  /** 用电，W。 */
  powerW: number;
  onlineDay: number;
}

export interface LunarState {
  /** 基地：是否建成、上线日（未建为 -1）、电源功率 W、储能 Wh（过月夜用）、极地站址的份额（0–1，R-13）。 */
  base: { built: boolean; onlineDay: number; powerW: number; storageWh: number; polarShare: number };
  /** Boring 掘进出来的掩体，m³；shieldedM3 / volumeM3 决定辐射折减。 */
  shelter: { volumeM3: number; shieldedM3: number };
  /** 月壤产线的年产能：太阳翼 W/年、散热板 m²/年、结构 kg/年。 */
  plants: { panelWPerYear: number; radiatorM2PerYear: number; structureKgPerYear: number };
  drivers: MassDriver[];
  /** 月面上的 Optimus，台（optimus.stock.lunar 的只读镜像）。 */
  optimusOnMoon: number;
  /** 自主度，0–1（遥操作起步，ROB 公布后跳到 1）。 */
  autonomy: number;
  /** 发件箱：今天投射上轨道的月面物料，kg。 */
  today: { toOrbitKg: { panel: number; radiator: number; structure: number } };
  /** 累计：月面造出、投射上轨道、损失的质量，kg（质量守恒用）。 */
  cum: { builtKg: number; launchedKg: number; lostKg: number };
  /**
   * 364 天滚动窗口：每天新增的在轨质量按来源记（地球、月球），kg。earthSumKg / moonSumKg 是窗口内的和，
   * 随窗口增减维护（阶段三门槛每天读，不在热路径里求和）。
   */
  window: { day: number[]; earthKg: number[]; moonKg: number[]; earthSumKg: number; moonSumKg: number };
  /** 物料压力（kg/年）：demand = 轨道要的物料；supply = 投射器吞吐 × 月夜可用率。 */
  pressure: Pressure;
}

/** 新开局的初值：全零（不读世界线参数）。 */
export function initLunar(_ctx: InitContext): LunarState {
  return {
    base: { built: false, onlineDay: -1, powerW: 0, storageWh: 0, polarShare: 1 },
    shelter: { volumeM3: 0, shieldedM3: 0 },
    plants: { panelWPerYear: 0, radiatorM2PerYear: 0, structureKgPerYear: 0 },
    drivers: [],
    optimusOnMoon: 0,
    autonomy: 0,
    today: { toOrbitKg: { panel: 0, radiator: 0, structure: 0 } },
    cum: { builtKg: 0, launchedKg: 0, lostKg: 0 },
    window: { day: [], earthKg: [], moonKg: [], earthSumKg: 0, moonSumKg: 0 },
    pressure: makePressure(),
  };
}

/** 每日月面（tick 顺序 6b）。地基包：空操作（D 包实现）。 */
export function stepLunar(_s: GameState): void {
  // 桩：见文件头。
}

/** 阶段三门槛：近 364 天新增的在轨质量里来自月球的比例（窗口为空时为 0）。不分配内存。 */
export function moonMassShare(s: GameState): number {
  const w = s.lunar.window;
  const tot = w.earthSumKg + w.moonSumKg;
  return tot > 0 ? w.moonSumKg / tot : 0;
}

/** 阶段三门槛：玩家的太空功率，W = 在轨卫星的发电 + 月面电源（R-1：按装机发电，不按算力）。不分配内存。 */
export function playerSpacePowerW(s: GameState): number {
  return s.orbital.metrics.powerW + s.lunar.base.powerW;
}

/**
 * 不变量钩子（invariants.checkInvariants 每天调用）：返回第一处问题的说明，没有问题返回 null。
 * 地基包：空。D 包补月球质量链（cum.builtKg = launchedKg + 月面存量 + lostKg；launchedKg = Σ 月球来源批次 + 移除）、
 * 各量非负、窗口定长，以及 I-6 的 plants 单步增长上限。
 */
export function checkLunarInvariants(_s: GameState): string | null {
  return null;
}
