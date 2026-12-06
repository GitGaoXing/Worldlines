// chips.ts — 芯片：外购配额、库存、每瓦算力、Terafab 自产。
//
// 【所有权】切片 state.chips。改写接口：takeChips（ground 装机、orbital 造星时领芯片，返回实际领到的瓦数）。
// 读：projects.completedToday（Terafab 一期完工 → 投产，良率爬坡）、world.state.eff（每瓦算力进步）、
// ground.sites 与 orbital 的设计和产线（只读，算芯片压力）。
//
// 【M2 的行为】
// - 外购：配额 quota(day) = 起点配额 × CHIP_QUOTA_GROWTH_PER_YEAR^(day/364)，起点配额 = START 的 1.7 GW − 一年前 0.6 GW。
//   订单 order ≤ 配额的部分按 priceUsdPerW 买；超出配额的部分最多再拿配额的 CHIP_OVER_QUOTA_MAX_SHARE，单价乘
//   CHIP_OVER_QUOTA_PREMIUM。每天想要的到货 = 年量 / 364，付款 trySpend(spacex, …, 'chips')，钱不够按比例少到货。
//   库存超过 CHIP_INVENTORY_MAX_DAYS 天的到货量（订单 + 自产）时暂停到货（不付钱）。
// - 单价：外购每瓦单价保持起点值（chipPriceStartUsdPerW）；每瓦算力随世界层变好，所以每 FLOP 的价格在下降。
// - 能效：flopsPerJ = START H100 能效 × 10^(world.state.eff)，与世界层同一条曲线。新到货按当天的 flopsPerJ 计，
//   库存能效按瓦数加权平均（inventoryFlopsPerJ）。
// - Terafab：一期项目完工 → 投产。满良率产能（推导）：
//     capacityWPerYear = 一期投资 / (外购单价 × 1 / TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR)
//   即“每 1 美元建厂投资每年产出 TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR 美元的芯片（按外购价计）”，再除以外购每瓦单价
//   换成瓦数。START 一期 168 亿美元、单价 21.28 美元/W、系数 1 → 约 0.79 GW/年。
//   良率从 TERAFAB_YIELD_START 在 TERAFAB_RAMP_DAYS 天内线性升到 1；当天产出 = 产能 × 良率 / 364，不占外购配额。
//   单位成本 = 外购单价 × TERAFAB_UNIT_COST_SHARE。出资拆分：合资双方按 TERAFAB_TESLA_SHARE 各付自己那份生产成本
//   （trySpend(tesla / spacex, …, 'chips')）；M2 里全部产出进 SpaceX 的芯片池，所以 SpaceX 再按成本价买下 Tesla 那份产出，
//   记成 Tesla 的关联供货收入（economy.creditRelatedSupply(…, 'otherRevenue', 0)：Tesla 的成本已经在 'chips' 线上付过，
//   不再另记成本；计入关联交易额度）。合并后两家共用一个池子：集团只付一次全部生产成本（Tesla 那份 + SpaceX 那份），
//   不再有买断款，也不记关联供货。
//   两家里任一家钱不够，按较小的那个比例少产（先用 spendable 算好比例再花，保证不会一家付了钱另一家没付）。
// - 分配：split 是新到芯片（外购和自产）在地面与在轨之间的优先份额。见 takeChips 的说明。
// - 压力 pressure（W/年）：demand = 地面机房（已建与在建）空着的机位 ÷ CHIP_DEMAND_HORIZON_YEARS − 库存折算
//   + 卫星产线想要的芯片（单星芯片功率 × min(年产目标, 产线能力)）；supply = 到货能力（配额 × (1 + 超配额份额) + Terafab 当前产能）。
//
// 【M4 地基新增的字段】（M4 实现包 B 接上；现在不维护，阶段一逐位不变）
// - modules：Terafab 模块化产能（片/月、W/年、上线日、良率）。旧的单体 terafab 字段保留；从第 4 版存档迁移时，已投产的一期记成第 0 号模块。
// - grade：库存按等级分（标准 / 空间级，W）。新开局与迁移时全部算标准级。
// - 决策 'terafabYield' 只有桩（不会出现）。

import {
  CHIP_DEMAND_HORIZON_YEARS, CHIP_INVENTORY_MAX_DAYS, CHIP_OVER_QUOTA_MAX_SHARE, CHIP_OVER_QUOTA_PREMIUM, CHIP_QUOTA_GROWTH_PER_YEAR,
  CHIP_RESERVE_HOLD_DAYS, CHIP_SPLIT_START, DAYS_PER_YEAR, SAT_BUS_MASS_SHARE, TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR, TERAFAB_RAMP_DAYS,
  TERAFAB_TESLA_SHARE, TERAFAB_UNIT_COST_SHARE, TERAFAB_YIELD_START,
} from '../data/balance';
import { START } from '../data/start2027';
import { creditRelatedSupply, spendable, trySpend } from './economy';
import { logEvent } from './events';
import { techEffect } from './tech';
import { makePressure, type Pressure } from './ids';
import type { ActionResult, ChipsAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** （M4）Terafab 的一个模块。 */
export interface TerafabModule {
  id: string;
  /** 晶圆产能，片/月。 */
  wafersPerMonth: number;
  /** 满良率产能，W/年。 */
  capacityWPerYear: number;
  /** 投产的游戏日。 */
  onlineDay: number;
  /** 当前良率，0–1。 */
  yieldFactor: number;
}

export interface ChipsState {
  /** 已到货、未安装的芯片，W（额定功率）。 */
  inventoryW: number;
  /** 库存芯片的平均能效，FLOP/J。 */
  inventoryFlopsPerJ: number;
  /**
   * 库存里按 split 给各目的地预留的部分，W（≤ 库存；两项之和 ≤ inventoryW）。库存减去两项预留就是公共库存。
   */
  reserved: { ground: number; orbital: number };
  /** 外购配额，W/年。 */
  quotaWPerYear: number;
  /** 玩家下的外购订单，W/年（超出配额的部分加价，最多多拿配额的 CHIP_OVER_QUOTA_MAX_SHARE）。 */
  orderWPerYear: number;
  /** 新芯片在地面与在轨之间的分配份额，之和为 1。 */
  split: { ground: number; orbital: number };
  /** 外购单价（配额内），美元/W。 */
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
    /** 自产单位成本，美元/W。 */
    unitCostUsdPerW: number;
  };
  /** 当天到货（外购 + 自产），W。 */
  deliveredTodayW: number;
  /** 2027 年以来累计到货与安装，W。 */
  cumDeliveredW: number;
  cumInstalledW: number;
  /** （M4）Terafab 模块（地基不维护）。 */
  modules: TerafabModule[];
  /** （M4）库存分级，W：标准级、空间级（地基不维护）。 */
  grade: { standard: number; space: number };
  pressure: Pressure;
}

/** 起点的芯片（服务器）单价，美元/W：数据中心每瓦造价 × 服务器占比（都在 START）。 */
export function chipPriceStartUsdPerW(): number {
  return START.world.dataCenterCostPerWatt.value * START.world.dataCenterServerCostShare.value;
}

/** 起点外购配额，W/年 = START 当前算力 − 一年前算力（过去一年拿到的芯片）。 */
export function chipQuotaStartWPerYear(): number {
  return START.spacex.computePower.value - START.spacex.computePowerYearAgo.value;
}

/** 某天的外购配额，W/年。 */
export function chipQuotaAt(day: number): number {
  return chipQuotaStartWPerYear() * Math.pow(CHIP_QUOTA_GROWTH_PER_YEAR, day / DAYS_PER_YEAR);
}

/** Terafab 满良率产能，W/年（推导见文件头）。 */
export function terafabCapacityWPerYear(): number {
  return (START.tesla.terafabPhaseOneInvestment.value * TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR) / chipPriceStartUsdPerW();
}

/** 良率：投产后 days 天，从 TERAFAB_YIELD_START 线性升到 1。 */
export function terafabYield(daysOnline: number): number {
  if (daysOnline >= TERAFAB_RAMP_DAYS) return 1;
  const x = daysOnline > 0 ? daysOnline / TERAFAB_RAMP_DAYS : 0;
  return TERAFAB_YIELD_START + (1 - TERAFAB_YIELD_START) * x;
}

export function initChips(_ctx: InitContext): ChipsState {
  const quota = chipQuotaStartWPerYear();
  return {
    inventoryW: 0,
    inventoryFlopsPerJ: START.engineering.chipEfficiencyH100.value,
    reserved: { ground: 0, orbital: 0 },
    quotaWPerYear: quota,
    orderWPerYear: quota,
    split: { ...CHIP_SPLIT_START },
    priceUsdPerW: chipPriceStartUsdPerW(),
    flopsPerJ: START.engineering.chipEfficiencyH100.value,
    terafab: { built: START.tesla.terafabBuilt.value > 0, capacityWPerYear: 0, onlineDay: null, yieldFactor: 0, unitCostUsdPerW: 0 },
    deliveredTodayW: 0,
    cumDeliveredW: 0,
    cumInstalledW: 0,
    modules: [],
    grade: { standard: 0, space: 0 },
    pressure: makePressure(),
  };
}

// ============================================================================
// 纯查询
// ============================================================================

/** 外购的年到货能力（配额 + 超配额上限），W/年。 */
export function purchaseCapacityWPerYear(c: ChipsState): number {
  return c.quotaWPerYear * (1 + CHIP_OVER_QUOTA_MAX_SHARE);
}

/** Terafab 当前年产出（产能 × 良率），W/年。 */
export function terafabOutputWPerYear(c: ChipsState): number {
  return c.terafab.built ? c.terafab.capacityWPerYear * c.terafab.yieldFactor : 0;
}

/** 公共库存（没有预留给任何目的地），W。 */
export function freeInventoryW(c: ChipsState): number {
  const f = c.inventoryW - c.reserved.ground - c.reserved.orbital;
  return f > 0 ? f : 0;
}

/** 某目的地现在最多能领多少，W（自己的预留 + 份额 > 0 时的公共库存）。 */
export function availableChipsW(c: ChipsState, dest: 'ground' | 'orbital'): number {
  return c.reserved[dest] + (c.split[dest] > 0 ? freeInventoryW(c) : 0);
}

// ============================================================================
// 改写接口
// ============================================================================

/**
 * 领芯片：最多拿 w 瓦，返回实际拿到的瓦数，并记入 cumInstalledW。
 *
 * 【预留规则】每天新到的芯片按 split 记进两个目的地的预留（reserved.ground / reserved.orbital），每个目的地的预留最多
 * 压 CHIP_RESERVE_HOLD_DAYS 天的到货能力 × 它的份额，超出的部分转成公共库存（stepChips 每天到货后结算）。
 * 领芯片时先扣自己的预留，不够再从公共库存拿；份额为 0 的目的地不能拿公共库存，只能拿自己剩下的预留
 * （改 split 时预留清零，所以份额为 0 的目的地一瓦也领不到）。另一个目的地的预留永远拿不到，所以
 * 份额各半时，先领的一方（tick 里地面排在在轨前面）再贪心也饿不死后领的一方。
 */
export function takeChips(s: GameState, dest: 'ground' | 'orbital', w: number): number {
  if (!(w > 0)) return 0;
  const c = s.chips;
  const own = c.reserved[dest];
  const t1 = w < own ? w : own;
  c.reserved[dest] = own - t1;
  let got = t1;
  const rest = w - t1;
  if (rest > 0 && c.split[dest] > 0) {
    const free = c.inventoryW - t1 - c.reserved.ground - c.reserved.orbital;
    if (free > 0) got += rest < free ? rest : free;
  }
  c.inventoryW -= got;
  if (c.inventoryW < 0) c.inventoryW = 0;
  c.cumInstalledW += got;
  return got;
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 把 w 瓦、能效 fpj 的新芯片放进库存，按 split 记预留。 */
function addToInventory(c: ChipsState, w: number, fpj: number): void {
  if (!(w > 0)) return;
  const tot = c.inventoryW + w;
  c.inventoryFlopsPerJ = (c.inventoryW * c.inventoryFlopsPerJ + w * fpj) / tot;
  c.inventoryW = tot;
  c.reserved.ground += w * c.split.ground;
  c.reserved.orbital += w * c.split.orbital;
  c.deliveredTodayW += w;
  c.cumDeliveredW += w;
}

/** Terafab 项目当天完工？（读 projects.completedToday，不分配内存） */
function terafabCompletedToday(s: GameState): boolean {
  const done = s.projects.completedToday;
  for (let i = 0; i < done.length; i++) {
    const list = s.projects.list;
    for (let j = 0; j < list.length; j++) if (list[j].id === done[i] && list[j].template === 'terafab') return true;
  }
  return false;
}

/**
 * 单颗当前设计卫星的芯片功率，W（与 orbital.satSpec 同式：计算载荷质量 × 计算载荷比功率；不分配内存）。
 * 比功率含科技效果 satComputeWPerKg（M4 地基修正了漏读，效果为 1 时逐位不变）。
 */
function satChipW(s: GameState): number {
  const d = s.orbital.design;
  return d.massKg * (1 - SAT_BUS_MASS_SHARE) * d.computeShare * (START.engineering.computePayloadSpecificPower.value * techEffect(s, 'satComputeWPerKg'));
}

/** 每日芯片到货与 Terafab 产出（tick 顺序 4）。 */
export function stepChips(s: GameState): void {
  const c = s.chips;
  c.deliveredTodayW = 0;
  c.flopsPerJ = START.engineering.chipEfficiencyH100.value * Math.pow(10, s.world.state.eff) * techEffect(s, 'chipEfficiency');
  c.quotaWPerYear = chipQuotaAt(s.day);

  // ---- Terafab 投产与良率
  const tf = c.terafab;
  if (!tf.built && terafabCompletedToday(s)) {
    tf.built = true;
    tf.onlineDay = s.day;
    tf.capacityWPerYear = terafabCapacityWPerYear();
    tf.unitCostUsdPerW = c.priceUsdPerW * TERAFAB_UNIT_COST_SHARE;
    logEvent(s, 'chips', `Terafab 一期投产：满良率产能约 ${(tf.capacityWPerYear / 1e9).toFixed(2)} GW/年，良率从 ${Math.round(TERAFAB_YIELD_START * 100)}% 起爬坡，约 ${Math.round(TERAFAB_RAMP_DAYS / 30)} 个月到满产`, 'good');
  }
  if (tf.built && tf.onlineDay !== null) {
    if (tf.capacityWPerYear === 0) { tf.capacityWPerYear = terafabCapacityWPerYear(); tf.unitCostUsdPerW = c.priceUsdPerW * TERAFAB_UNIT_COST_SHARE; }
    tf.yieldFactor = terafabYield(s.day - tf.onlineDay);
  }

  const supplyPerYear = purchaseCapacityWPerYear(c) + terafabOutputWPerYear(c);
  const order = c.orderWPerYear > 0 ? c.orderWPerYear : 0;
  const inQ = order < c.quotaWPerYear ? order : c.quotaWPerYear;
  const overCap = c.quotaWPerYear * CHIP_OVER_QUOTA_MAX_SHARE;
  const overRaw = order - inQ;
  const over = overRaw < overCap ? overRaw : overCap;
  // 库存超过 CHIP_INVENTORY_MAX_DAYS 天的到货量（订单 + 自产）就暂停到货。
  const full = c.inventoryW > 0 && c.inventoryW >= ((inQ + over + terafabOutputWPerYear(c)) / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS;

  if (!full) {
    // ---- 外购到货
    const wantW = (inQ + over) / DAYS_PER_YEAR;
    if (wantW > 0) {
      const cost = ((inQ + over * CHIP_OVER_QUOTA_PREMIUM) * c.priceUsdPerW) / DAYS_PER_YEAR;
      const paid = trySpend(s, 'spacex', cost, 'chips');
      addToInventory(c, (wantW * paid) / cost, c.flopsPerJ);
    }

    // ---- Terafab 产出（不占配额）
    const outW = terafabOutputWPerYear(c) / DAYS_PER_YEAR;
    if (outW > 0) {
      const cost = outW * tf.unitCostUsdPerW;
      const tShare = TERAFAB_TESLA_SHARE;
      // SpaceX：自己那份生产成本 + 按成本价买下 Tesla 那份产出 = 全部成本；Tesla：自己那份生产成本（买断款再记回收入）。
      // 合并后同一个池子：只付一次全部成本（needT + needX = cost）。
      const needT = cost * tShare, needX = s.finance.merged ? cost - needT : cost;
      const sx = spendable(s, 'spacex', 'chips'), st = spendable(s, 'tesla', 'chips');
      let f = 1;
      if (needX > 0 && sx < needX) f = sx / needX;
      if (needT > 0 && st < needT && st / needT < f) f = st / needT;
      if (f > 0) {
        const paidT = trySpend(s, 'tesla', needT * f, 'chips');
        const paidX = trySpend(s, 'spacex', needX * f, 'chips');
        if (!s.finance.merged) creditRelatedSupply(s, 'tesla', paidT < paidX * tShare ? paidT : paidX * tShare, 'otherRevenue', 0);
        const fx = needX > 0 ? paidX / needX : 0;
        addToInventory(c, outW * (fx < f ? fx : f), c.flopsPerJ);
      }
    }
  }

  // ---- 预留结算：每个目的地最多压 CHIP_RESERVE_HOLD_DAYS 天的到货能力 × 份额，超出的转成公共库存。
  const hold = (supplyPerYear / DAYS_PER_YEAR) * CHIP_RESERVE_HOLD_DAYS;
  const capG = hold * c.split.ground, capO = hold * c.split.orbital;
  if (c.reserved.ground > capG) c.reserved.ground = capG;
  if (c.reserved.orbital > capO) c.reserved.orbital = capO;
  const rsum = c.reserved.ground + c.reserved.orbital;
  if (rsum > c.inventoryW && rsum > 0) { const k = c.inventoryW / rsum; c.reserved.ground *= k; c.reserved.orbital *= k; }

  // ---- 压力（W/年）
  let groundGap = 0;
  const sites = s.ground.sites;
  for (let i = 0; i < sites.length; i++) { const g = sites[i].capacityW - sites[i].chipW; if (g > 0) groundGap += g; }
  const list = s.projects.list;
  for (let i = 0; i < list.length; i++) if (list[i].status === 'active' && list[i].template === 'groundDataCenter') groundGap += list[i].size;
  const groundNet = groundGap - availableChipsW(c, 'ground');
  const o = s.orbital;
  const sats = o.productionPerYear < o.lineCapacityPerYear ? o.productionPerYear : o.lineCapacityPerYear;
  c.pressure.demand = (groundNet > 0 ? groundNet / CHIP_DEMAND_HORIZON_YEARS : 0) + (sats > 0 ? sats * satChipW(s) : 0);
  c.pressure.supply = supplyPerYear;
}

/** 下单：写入外购年订单量和分配份额。份额变了就把预留清零（变成公共库存）。 */
export function handleChipsAction(s: GameState, a: ChipsAction): ActionResult {
  const sum = a.split.ground + a.split.orbital;
  if (Math.abs(sum - 1) > 1e-6) return { ok: false, code: 'invalid', message: '地面与在轨的份额之和必须是 100%' };
  const c = s.chips;
  if (c.split.ground !== a.split.ground || c.split.orbital !== a.split.orbital) { c.reserved.ground = 0; c.reserved.orbital = 0; }
  c.orderWPerYear = a.wattsPerYear;
  c.split = { ground: a.split.ground, orbital: a.split.orbital };
  return { ok: true };
}

/** 'terafabYield' 决策。地基包：桩（这种决策还不会出现），接受任何选项、不做事。 */
export function resolveChipsDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}
