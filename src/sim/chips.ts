// chips.ts — 芯片：外购配额、库存、每瓦算力、Terafab 自产。
//
// 【所有权】切片 state.chips。改写接口：takeChips（ground 装机、orbital 造星时领芯片，返回实际领到的瓦数）。
// 读：projects.completedToday（Terafab 一期完工 → 投产，良率爬坡）、world.state.eff（每瓦算力进步）。
//
// 【M2 应有的行为】（实现者：chips 包）
// - 外购：每天到货 min(orderWPerYear, quotaWPerYear) / 364 W，按 priceUsdPerW 调 trySpend(spacex, 'chips')，
//   钱不够按比例少到货；配额每年乘 CHIP_QUOTA_GROWTH_PER_YEAR。起点配额 = START 的 1.7 GW − 一年前 0.6 GW。
// - 新到的芯片按当时的 flopsPerJ 计（一代一代变好）；flopsPerJ = START H100 能效 × 10^(world.state.eff)，
//   与世界层同一条能效曲线（不另起方程）。库存的“代”可以简化为加权平均。
// - Terafab：完工后产能 capacityWPerYear（实现者在本文件定义由一期投资折算的产能），良率从 TERAFAB_YIELD_START
//   在 TERAFAB_RAMP_DAYS 内升到 1；自产芯片不占外购配额，成本更低；出资按 TERAFAB_TESLA_SHARE 拆给两家。
// - 分配：split 是新芯片在地面与在轨之间的优先份额（setChipOrders）；takeChips 按份额先满足各自的预留，
//   剩下的先到先得。
// - 压力 pressure：demand = 地面机房和卫星产线想要的芯片（W/年），supply = 到货能力（W/年）。

import { CHIP_SPLIT_START } from '../data/balance';
import { START } from '../data/start2027';
import { makePressure, type Pressure } from './ids';
import type { ActionResult, ChipsAction } from './actions';
import type { GameState, InitContext } from './state';

export interface ChipsState {
  /** 已到货、未安装的芯片，W（额定功率）。 */
  inventoryW: number;
  /** 库存芯片的平均能效，FLOP/J。 */
  inventoryFlopsPerJ: number;
  /** 外购配额，W/年。 */
  quotaWPerYear: number;
  /** 玩家下的外购订单，W/年（≤ 配额才有意义）。 */
  orderWPerYear: number;
  /** 新芯片在地面与在轨之间的分配份额，之和为 1。 */
  split: { ground: number; orbital: number };
  /** 外购单价，美元/W。 */
  priceUsdPerW: number;
  /** 当前一代的能效，FLOP/J。 */
  flopsPerJ: number;
  terafab: {
    built: boolean;
    /** 满良率产能，W/年。 */
    capacityWPerYear: number;
    onlineDay: number | null;
    /** 当前良率，0–1。 */
    yieldFactor: number;
  };
  /** 2027 年以来累计到货与安装，W。 */
  cumDeliveredW: number;
  cumInstalledW: number;
  pressure: Pressure;
}

/** 起点的芯片（服务器）单价，美元/W：数据中心每瓦造价 × 服务器占比（都在 START）。 */
export function chipPriceStartUsdPerW(): number {
  return START.world.dataCenterCostPerWatt.value * START.world.dataCenterServerCostShare.value;
}

export function initChips(_ctx: InitContext): ChipsState {
  const X = START.spacex;
  const quota = X.computePower.value - X.computePowerYearAgo.value;
  return {
    inventoryW: 0,
    inventoryFlopsPerJ: START.engineering.chipEfficiencyH100.value,
    quotaWPerYear: quota,
    orderWPerYear: quota,
    split: { ...CHIP_SPLIT_START },
    priceUsdPerW: chipPriceStartUsdPerW(),
    flopsPerJ: START.engineering.chipEfficiencyH100.value,
    terafab: { built: START.tesla.terafabBuilt.value > 0, capacityWPerYear: 0, onlineDay: null, yieldFactor: 0 },
    cumDeliveredW: 0,
    cumInstalledW: 0,
    pressure: makePressure(),
  };
}

// ============================================================================
// 改写接口
// ============================================================================

/**
 * 领芯片：从库存里最多拿 w 瓦，返回实际拿到的瓦数，并记入 cumInstalledW。
 * 【部分 STUB】还没有按 split 预留；实现者补上目的地份额（dest 已在签名里）。
 */
export function takeChips(s: GameState, _dest: 'ground' | 'orbital', w: number): number {
  if (!(w > 0)) return 0;
  const c = s.chips;
  const got = w < c.inventoryW ? w : c.inventoryW;
  c.inventoryW -= got;
  c.cumInstalledW += got;
  return got;
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 【STUB】每日芯片到货与 Terafab 产出（tick 顺序 4）。现在什么都不做。 */
export function stepChips(_s: GameState): void {
  // 实现者：外购到货、能效更新、Terafab 投产与良率、压力。
}

/** 下单：写入外购年订单量和分配份额。 */
export function handleChipsAction(s: GameState, a: ChipsAction): ActionResult {
  const sum = a.split.ground + a.split.orbital;
  if (Math.abs(sum - 1) > 1e-6) return { ok: false, code: 'invalid', message: '地面与在轨的份额之和必须是 100%' };
  s.chips.orderWPerYear = a.wattsPerYear;
  s.chips.split = { ground: a.split.ground, orbital: a.split.orbital };
  return { ok: true };
}
