// chips.ts — 芯片：外购配额、库存、每瓦算力、Terafab 自产。
//
// 【所有权】切片 state.chips。改写接口：takeChips（ground 装机、orbital 造星时领芯片，返回实际领到的瓦数）；
// borrowChips（M5 OPX：只给 Optimus 芯片断档的缓冲，见 takeChips 的说明）。
// 读：projects.completedToday（Terafab 一期完工 → 投产，良率爬坡）、signals.fpwPublic（公开的世界每瓦算力读数；M5 P5 W-22 起不读 world.state.eff）、
// ground.sites 与 orbital 的设计和产线（只读，算芯片压力）。
//
// 【M2 的行为】
// - 外购：配额 quota(day) = 起点配额 × CHIP_QUOTA_GROWTH_PER_YEAR^(day/364)，起点配额 = START 的 1.7 GW − 一年前 0.6 GW。
//   订单 order ≤ 配额的部分按 priceUsdPerW 买；超出配额的部分最多再拿配额的 CHIP_OVER_QUOTA_MAX_SHARE，单价乘
//   CHIP_OVER_QUOTA_PREMIUM。每天想要的到货 = 年量 / 364，付款 trySpend(spacex, …, 'chips')，钱不够按比例少到货。
//   库存超过 CHIP_INVENTORY_MAX_DAYS 天的到货量（订单 + 自产）时暂停到货（不付钱）。M4 修复 G1（R-31）改成先停外购：库存够这么多天的
//   外购到货量就停外购（chipPurchasePaused）；Terafab 不再全有全无，只产到“够这么多天的全部到货量（外购 + 自产）”那条线为止，
//   当天产出 = min(产能 / 364, max(0, 线 − 库存))，按需减产、跟着领用走（terafabRunWPerYear）。
// - 单价：外购每瓦单价保持起点值（chipPriceStartUsdPerW）；每瓦算力随世界层变好，所以每 FLOP 的价格在下降。
// - 能效：flopsPerJ = 公开的世界每瓦算力 signals.fpwPublic（START H100 与历次季度读数的累计最大值；M5 P5 W-22 之前是逐日的
//   H100 × 10^(world.state.eff)）。新到货按当天的 flopsPerJ 计，库存能效按瓦数加权平均（inventoryFlopsPerJ）。M4 修复 G8：再乘
//   科技倍数与芯片能效迭代那一项（tech.chipEfficiencyRepeatMul，上限是 START 的 CMOS 上限 ÷ 当天的公开能效读数）。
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
//   （M5 OPX）合并后两笔出自同一个池子、同一份额度，不再各算比例：两笔都按全额去要，按两笔合计付到的比例出货。
// - 分配：split 是新到芯片（外购和自产）在地面与在轨之间的优先份额。见 takeChips 的说明。M4 修复 G1：两项预留合计另以库存线的
//   CHIP_RESERVE_MAX_LINE_SHARE 为上限（订单远低于配额时，按到货能力算的预留会比整条库存线还高，库存全压在在轨名下）。
// - 压力 pressure（W/年）：demand = 地面机房（已建与在建）空着的机位 ÷ CHIP_DEMAND_HORIZON_YEARS − 库存折算
//   + 卫星产线想要的芯片（单星芯片功率 × min(年产目标, 产线能力)）；supply = 到货能力（配额 × (1 + 超配额份额) + Terafab 当前产能）。
//
// 【M4-B：Terafab 模块化、空间级芯片、绕过配额】
// - 一期（项目 'terafab'）的行为一字不改，仍由 c.terafab 单体字段推进。它同时被镜像成第 0 号模块 tf0（片/月记 0，只当标记；
//   投产那天由 stepChips 写入，之后每天把 c.terafab 的产能和良率抄进去）。新开局和第 4 版存档迁移（codec.migrate4to5）都是这个形状。
//   产出 = 一期（单体字段）+ 其余模块（id ≠ 'tf0'）各自 产能 × 良率；tf0 不重复计。
// - 模块（项目 'terafabModule'，size = 片/月；一期完工后才允许立项，见 projects.handleProjectAction）完工当天上线：
//     满良率产能 = 片/月 × 12 × CHIP_W_PER_WAFER（W/年；moduleCapacityWPerYear），实际产出再乘当前良率。
//     CHIP_W_PER_WAFER 与每片/月造价的推导见 balance.ts：模块与一期同每瓦造价（每 W/年 21.28 美元），所以一期的 0.79 GW/年不变。
//     参照：START 的 CoWoS 月产能 13 万 → 20 万 → 26 万片，是“一个先进封装厂”的量级。
// - 良率爬坡：每个模块独立，rampProgress 0→1 每天加 1 / (TERAFAB_RAMP_DAYS × techEffect('terafabRamp'))（科技越强越快；
//   用进度累加而不是按上线天数算，所以科技效果中途变化也不会让良率倒退），良率 = TERAFAB_YIELD_START + (1 − TERAFAB_YIELD_START) × 进度。
//   进度到 TERAFAB_YIELD_DECISION_AT（一半）时确定性地开一次 'terafabYield' 决策（不用随机数）：
//   「加钱提速」（花模块建设费用的 TERAFAB_YIELD_BOOST_COST_SHARE，之后爬坡速度 ×TERAFAB_YIELD_BOOST_SPEEDUP，即剩余时间减半）或「等」。
//   默认选项是「等」；“有钱时加钱提速”是默认策略（二波包 I）的事。一期（tf0）不开这个决策（它的行为要和 M3 逐位相同）。
// - 空间级：科技解锁 spaceGradeChips（radHard 节点）之后，Terafab 产出（含一期）的 min(CHIP_SPACE_GRADE_SHARE_MAX, 在轨份额 split.orbital)
//   是空间级，那部分单位成本 ×CHIP_SPACE_GRADE_PREMIUM。在轨份额为 0 就不产空间级（没人要，不付溢价）。
//   grade.standard / grade.space 是同一批库存的另一种划分：grade.standard + grade.space = inventoryW（不变量 M4-B）。
//   【与实现包 A 的接口】takeChips(s, 'orbital', w) 先扣 grade.space 再扣标准级；其他去处先扣标准级、不够再扣空间级。
//   包 A 在领芯片前读 grade.space 推算这批卫星的空间级份额，所以这个顺序不能改。预留（reserved / split）规则不动。
// - 绕过配额：quotaWPerYear 和超配额溢价只管外购；Terafab 的产出走 addToInventory，不经过配额、不占外购订单，
//   这就是“逃出配额”的唯一出口。配额照旧 × CHIP_QUOTA_GROWTH_PER_YEAR 每年增长，超配额最多 CHIP_OVER_QUOTA_MAX_SHARE、溢价 CHIP_OVER_QUOTA_PREMIUM。

import {
  CHIP_DEMAND_HORIZON_YEARS, CHIP_INVENTORY_MAX_DAYS, CHIP_OVER_QUOTA_MAX_SHARE, CHIP_OVER_QUOTA_PREMIUM, CHIP_QUOTA_GROWTH_PER_YEAR,
  CHIP_RESERVE_HOLD_DAYS, CHIP_RESERVE_MAX_LINE_SHARE, CHIP_SPACE_GRADE_PREMIUM, CHIP_SPACE_GRADE_SHARE_MAX, CHIP_SPLIT_START, CHIP_W_PER_WAFER, DAYS_PER_YEAR,
  SAT_BUS_MASS_SHARE_BY_CLASS, TERAFAB_MODULE_COST_USD_PER_WAFER_MONTH, TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR, TERAFAB_RAMP_DAYS,
  TERAFAB_TESLA_SHARE, TERAFAB_UNIT_COST_SHARE, TERAFAB_YIELD_BOOST_COST_SHARE, TERAFAB_YIELD_BOOST_SPEEDUP, TERAFAB_YIELD_DECISION_AT,
  TERAFAB_YIELD_START,
} from '../data/balance';
import { START } from '../data/start2027';
import { creditRelatedSupply, spendable, trySpend } from './economy';
import { logEvent, openDecision } from './events';
import { chipEfficiencyRepeatMul, techEffect, techUnlocked } from './tech';
import { makePressure, type Pressure } from './ids';
import type { ActionResult, ChipsAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** 第 0 号模块（一期的镜像）的 id。散落各处的 'tf0' 字面量统一走这里（G7）。 */
export const PHASE_ONE_MODULE_ID = 'tf0';
/** 这个模块 id 是不是一期的镜像（它的产能在 c.terafab 单体字段里，不能重复计）。 */
export function isPhaseOneModuleId(id: string): boolean { return id === PHASE_ONE_MODULE_ID; }

/** （M4）Terafab 的一个模块。id 'tf0' 是一期的镜像（片/月 = 0，只当标记）；其余模块的 id 就是项目 id。 */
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
  /** （M4-B）爬坡进度 0–1：良率 = TERAFAB_YIELD_START + (1 − TERAFAB_YIELD_START) × 进度。 */
  rampProgress: number;
  /** （M4-B）已经花钱提速（爬坡速度 ×TERAFAB_YIELD_BOOST_SPEEDUP）。 */
  boosted: boolean;
  /** （M4-B）'terafabYield' 决策已经开过（一个模块只开一次；一期镜像记 true）。 */
  asked: boolean;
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

/** （M4-B）模块的产能，W/年 = 片/月 × 12 × CHIP_W_PER_WAFER × 良率（yieldFactor = 1 即满良率产能）。 */
export function moduleCapacityWPerYear(wafersPerMonth: number, yieldFactor = 1): number {
  return wafersPerMonth * 12 * CHIP_W_PER_WAFER * yieldFactor;
}

/** （M4-B）模块的建设费用，美元（「加钱提速」按它的比例收费）。 */
export function terafabModuleCostUsd(wafersPerMonth: number): number {
  return wafersPerMonth * TERAFAB_MODULE_COST_USD_PER_WAFER_MONTH;
}

/** Terafab 当前年产出（一期 产能 × 良率，加其余模块各自 产能 × 良率），W/年。tf0 是一期的镜像，不重复计。 */
export function terafabOutputWPerYear(c: ChipsState): number {
  const base = c.terafab.built ? c.terafab.capacityWPerYear * c.terafab.yieldFactor : 0;
  const ms = c.modules;
  let extra = 0;
  for (let i = 0; i < ms.length; i++) if (!isPhaseOneModuleId(ms[i].id)) extra += ms[i].capacityWPerYear * ms[i].yieldFactor;
  return extra > 0 ? base + extra : base;
}

/** 外购每年想要的到货，W/年 = 配额内的订单 + 超配额部分（不超过配额 × CHIP_OVER_QUOTA_MAX_SHARE）。与 stepChips 同式。 */
export function purchaseArrivalWPerYear(c: ChipsState): number {
  const order = c.orderWPerYear > 0 ? c.orderWPerYear : 0;
  const inQ = order < c.quotaWPerYear ? order : c.quotaWPerYear;
  const overCap = c.quotaWPerYear * CHIP_OVER_QUOTA_MAX_SHARE;
  const overRaw = order - inQ;
  return inQ + (overRaw < overCap ? overRaw : overCap);
}

/** 库存是否已够 CHIP_INVENTORY_MAX_DAYS 天的到货量（perYear，W/年）。 */
function inventoryCovers(c: ChipsState, perYear: number): boolean {
  return c.inventoryW > 0 && c.inventoryW >= (perYear / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS;
}

/**
 * （M4 修复 G1）Terafab 当天产出，W：只产到“库存够 CHIP_INVENTORY_MAX_DAYS 天的全部到货量”那条线为止
 * = min(产能 / 364, max(0, 线 − 库存))，线 = (外购到货 purchasePerYear + Terafab 产能 tfPerYear) / 364 × 天数。stepChips 与界面同式。
 * 库存离线还差一天以上的产出时就是满产（与修前逐位相同）。
 */
function terafabDayW(c: ChipsState, purchasePerYear: number, tfPerYear: number): number {
  const full = tfPerYear / DAYS_PER_YEAR;
  const room = ((purchasePerYear + tfPerYear) / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS - c.inventoryW;
  return room >= full ? full : room > 0 ? room : 0;
}

/** （M4 修复 G1，R-31）库存满、外购暂停：有外购订单，且库存够 CHIP_INVENTORY_MAX_DAYS 天的外购到货量（与 stepChips 同一条线；界面读）。 */
export function chipPurchasePaused(c: ChipsState): boolean {
  const p = purchaseArrivalWPerYear(c);
  return p > 0 && inventoryCovers(c, p);
}

/** （M4 修复 G1）按现在的库存，Terafab 每天的产出折成 W/年（与下一次 stepChips 同式；按需减产时低于产能 terafabOutputWPerYear；界面读）。 */
export function terafabRunWPerYear(c: ChipsState): number {
  return terafabDayW(c, purchaseArrivalWPerYear(c), terafabOutputWPerYear(c)) * DAYS_PER_YEAR;
}

/** （M4 修复 G1）Terafab 有产能，但库存已到线上，一瓦也不产（只在没人领芯片时出现）。 */
export function terafabPaused(c: ChipsState): boolean {
  return terafabOutputWPerYear(c) > 0 && terafabRunWPerYear(c) === 0;
}

/** 第 0 号模块 = 一期的镜像。 */
function phaseOneModule(c: ChipsState): TerafabModule | null {
  const m = c.modules.length > 0 ? c.modules[0] : null;
  return m !== null && isPhaseOneModuleId(m.id) ? m : null;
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
 * 压 hold × 它的份额，超出的部分转成公共库存（stepChips 每天到货后结算）。hold 取两者的小值：CHIP_RESERVE_HOLD_DAYS 天的到货能力
 * （配额 × 1.5 + Terafab 产能），和库存线（CHIP_INVENTORY_MAX_DAYS 天的计划到货量：按订单的外购 + Terafab 产能）× CHIP_RESERVE_MAX_LINE_SHARE
 * （M4 修复 G1 加的第二项；阶段一订单不低于配额，一直是第一项更小，与修前逐位相同）。
 * 领芯片时先扣自己的预留，不够再从公共库存拿；份额为 0 的目的地不能拿公共库存，只能拿自己剩下的预留
 * （改 split 时预留清零，所以份额为 0 的目的地一瓦也领不到）。另一个目的地的预留用 takeChips 永远拿不到，所以
 * 份额各半时，先领的一方（tick 里地面排在在轨前面）再贪心也饿不死后领的一方。
 * 唯一的例外是 Optimus 芯片断档的缓冲（M5 OPX，borrowChips）：只借到“年产一天最多降到前一天的 OPTIMUS_CHIP_SHORTFALL_KEEP”为止，
 * 借的量随 Optimus 年产按天几何递减，饿不死另一方。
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
  takeGrade(c, dest, got);
  return got;
}

/** （M5 OPX）dest 在 availableChipsW 之外还能借到的芯片，W：份额为 0 时的公共库存 + 另一个目的地的预留（只给 Optimus 的断档缓冲用）。 */
export function borrowableChipsW(c: ChipsState, dest: 'ground' | 'orbital'): number {
  return c.reserved[dest === 'ground' ? 'orbital' : 'ground'] + (c.split[dest] > 0 ? 0 : freeInventoryW(c));
}

/**
 * （M5 OPX）借芯片：在 takeChips 领完之后再最多拿 w 瓦——先拿份额为 0 时领不到的公共库存，再拿另一个目的地的预留；返回实际拿到的
 * 瓦数，记入 cumInstalledW，等级照 takeGrade（去地面的先扣标准级，在轨要的空间级留给在轨）。只由 optimus.payExtraProduction 在
 * 芯片断档的缓冲里调用（见 balance.ts 的 OPTIMUS_CHIP_SHORTFALL_KEEP），借多少由那边按“年产一天最多降到前一天的几成”算好。
 */
export function borrowChips(s: GameState, dest: 'ground' | 'orbital', w: number): number {
  if (!(w > 0)) return 0;
  const c = s.chips;
  let got = 0;
  if (!(c.split[dest] > 0)) { const free = freeInventoryW(c); got = w < free ? w : free; }
  const other = dest === 'ground' ? 'orbital' : 'ground';
  const rest = w - got;
  if (rest > 0) { const r = c.reserved[other]; const t = rest < r ? rest : r; c.reserved[other] = r - t; got += t; }
  if (!(got > 0)) return 0;
  c.inventoryW -= got;
  if (c.inventoryW < 0) c.inventoryW = 0;
  c.cumInstalledW += got;
  takeGrade(c, dest, got);
  return got;
}

/**
 * （M4-B）领走 got 瓦之后维护等级库存：去在轨的先扣空间级，其他去处先扣标准级（不够再扣另一级）。
 * 总量一律以 inventoryW 为准（另一级 = inventoryW − 这一级），保证 standard + space = inventoryW 不积累浮点误差。
 */
function takeGrade(c: ChipsState, dest: 'ground' | 'orbital', got: number): void {
  const g = c.grade, inv = c.inventoryW;
  if (dest === 'orbital') {
    g.space -= got < g.space ? got : g.space;
    if (g.space > inv) g.space = inv;
    g.standard = inv - g.space;
  } else {
    g.standard -= got < g.standard ? got : g.standard;
    if (g.standard > inv) g.standard = inv;
    g.space = inv - g.standard;
  }
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 把 w 瓦（其中 spaceW 瓦是空间级）、能效 fpj 的新芯片放进库存，按 split 记预留。 */
function addToInventory(c: ChipsState, w: number, fpj: number, spaceW = 0): void {
  if (!(w > 0)) return;
  const tot = c.inventoryW + w;
  c.inventoryFlopsPerJ = (c.inventoryW * c.inventoryFlopsPerJ + w * fpj) / tot;
  c.inventoryW = tot;
  if (spaceW > 0) c.grade.space += spaceW > w ? w : spaceW;
  c.grade.standard = tot - c.grade.space;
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
 * M4-K：平台占比按规格档（balance 的 SAT_BUS_MASS_SHARE_BY_CLASS，与 orbital.busShareOf 同一张表；不 import orbital，免得成环）；
 * ai1 的值就是 SAT_BUS_MASS_SHARE，逐位不变。
 */
function satChipW(s: GameState): number {
  const d = s.orbital.design;
  return d.massKg * (1 - SAT_BUS_MASS_SHARE_BY_CLASS[d.sizeClass]) * d.computeShare * (START.engineering.computePayloadSpecificPower.value * techEffect(s, 'satComputeWPerKg'));
}

/** （M4-B）把一期单体字段抄进第 0 号模块 tf0（没有就新建）。一期的爬坡是按天数算的，进度由良率反推。 */
function syncPhaseOneModule(c: ChipsState): void {
  const tf = c.terafab;
  let m = phaseOneModule(c);
  if (m === null) {
    m = { id: PHASE_ONE_MODULE_ID, wafersPerMonth: 0, capacityWPerYear: 0, onlineDay: tf.onlineDay ?? 0, yieldFactor: 0, rampProgress: 0, boosted: false, asked: true };
    c.modules.unshift(m);
  }
  m.capacityWPerYear = tf.capacityWPerYear;
  m.yieldFactor = tf.yieldFactor;
  m.rampProgress = (tf.yieldFactor - TERAFAB_YIELD_START) / (1 - TERAFAB_YIELD_START);
}

/**
 * （M4-B）模块的每日步进：先推进已有模块的良率爬坡（到一半开一次 'terafabYield' 决策），再让今天完工的 terafabModule 项目上线。
 * 先爬坡再上线，所以上线当天良率 = TERAFAB_YIELD_START（与一期同）。不分配内存（决策只在触发那天创建）。
 */
function stepModules(s: GameState): void {
  const c = s.chips;
  const ms = c.modules;
  if (ms.length > 0) {
    const perDay = 1 / (TERAFAB_RAMP_DAYS * techEffect(s, 'terafabRamp'));
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (isPhaseOneModuleId(m.id) || m.rampProgress >= 1) continue;
      const p = m.rampProgress + (m.boosted ? perDay * TERAFAB_YIELD_BOOST_SPEEDUP : perDay);
      m.rampProgress = p < 1 ? p : 1;
      m.yieldFactor = TERAFAB_YIELD_START + (1 - TERAFAB_YIELD_START) * m.rampProgress;
      if (!m.asked && m.rampProgress >= TERAFAB_YIELD_DECISION_AT && m.rampProgress < 1) {
        m.asked = true;
        openYieldDecision(s, m);
      }
    }
  }
  const done = s.projects.completedToday;
  for (let i = 0; i < done.length; i++) {
    const list = s.projects.list;
    for (let j = 0; j < list.length; j++) {
      const p = list[j];
      if (p.id !== done[i] || p.template !== 'terafabModule') continue;
      const m: TerafabModule = {
        id: p.id, wafersPerMonth: p.size, capacityWPerYear: moduleCapacityWPerYear(p.size), onlineDay: s.day,
        yieldFactor: TERAFAB_YIELD_START, rampProgress: 0, boosted: false, asked: false,
      };
      ms.push(m);
      logEvent(s, 'chips', `Terafab 模块「${p.label}」投产：满良率约 ${(m.capacityWPerYear / 1e9).toFixed(2)} GW/年，良率从 ${Math.round(TERAFAB_YIELD_START * 100)}% 起爬坡`, 'good');
    }
  }
}

/** 'terafabYield' 决策：爬坡过半，加钱提速还是等。费用 = 模块建设费用 × TERAFAB_YIELD_BOOST_COST_SHARE（合资双方按出资比例分摊）。 */
function openYieldDecision(s: GameState, m: TerafabModule): void {
  const cost = terafabModuleCostUsd(m.wafersPerMonth) * TERAFAB_YIELD_BOOST_COST_SHARE;
  const remain = Math.round(((1 - m.rampProgress) * TERAFAB_RAMP_DAYS * techEffect(s, 'terafabRamp')));
  openDecision(s, {
    kind: 'terafabYield',
    title: 'Terafab 模块良率：要不要加钱提速？',
    body: `模块 ${m.id}（${Math.round(m.wafersPerMonth / 1000)} 千片/月）良率已爬到 ${Math.round(m.yieldFactor * 100)}%，按现在的速度还要约 ${remain} 天到满良率。可以请工程师驻厂、加开夜班、加购检测设备来加快爬坡。`,
    options: [
      { id: 'boost', label: '加钱提速', detail: `花约 ${(cost / 1e9).toFixed(1)} 十亿美元（模块建设费用的 ${Math.round(TERAFAB_YIELD_BOOST_COST_SHARE * 100)}%，Tesla 与 SpaceX 各半），剩余爬坡时间减半` },
      { id: 'wait', label: '等', detail: '不花钱，按原速度爬坡' },
    ],
    defaultOptionId: 'wait',
    ref: m.id,
  });
}

/**
 * 当天公开的世界芯片能效读数，FLOP/J（= signals.fpwPublic：START H100 与历次季度读数的累计最大值；建造页的每瓦算力是它乘科技倍数）。
 * stepChips 与研究页（G8 芯片能效迭代的上限）共用。M5 P5（W-22）起不读 world.state.eff（真值 H100 × 10^eff 只进读数的真值）。
 */
export function worldChipFlopsPerJ(s: GameState): number {
  return s.signals.fpwPublic;
}

/** 每日芯片到货与 Terafab 产出（tick 顺序 4）。 */
export function stepChips(s: GameState): void {
  const c = s.chips;
  c.deliveredTodayW = 0;
  // M4 修复 G8：芯片能效迭代那一项按当天世界的能效读数算上限（START 的 CMOS 上限，不读世界线的 effMax；0 级时为 1，逐位不变）
  const worldFlopsPerJ = worldChipFlopsPerJ(s);
  c.flopsPerJ = worldFlopsPerJ * techEffect(s, 'chipEfficiency') * chipEfficiencyRepeatMul(s, worldFlopsPerJ);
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
    syncPhaseOneModule(c);
  }
  stepModules(s);

  const supplyPerYear = purchaseCapacityWPerYear(c) + terafabOutputWPerYear(c); // 到货能力：压力读数与预留上限的第一项
  const order = c.orderWPerYear > 0 ? c.orderWPerYear : 0;
  const inQ = order < c.quotaWPerYear ? order : c.quotaWPerYear;
  const overCap = c.quotaWPerYear * CHIP_OVER_QUOTA_MAX_SHARE;
  const overRaw = order - inQ;
  const over = overRaw < overCap ? overRaw : overCap;
  const buyPerYear = inQ + over;
  const tfPerYear = terafabOutputWPerYear(c);
  // 库存满（M4 修复 G1，R-31：先停要花钱买的）：库存够 CHIP_INVENTORY_MAX_DAYS 天的外购到货量就停外购（全有全无，与修前同）。
  // Terafab 只产到“够这么多天的全部到货量（外购 + 自产）”那条线为止：当天产出 = min(产能 / 364, max(0, 线 − 库存))，按需减产、
  // 跟着领用走。修复 G1 第一版是到线就整天停、离线就满产，库存在线附近时 Terafab 隔天开停，停的那天没有新到货，
  // 地面一瓦也领不到，Optimus 一天跌回开局产量。两者都按今天到货之前的库存判断（与修前同一个时点）。
  const buyFull = inventoryCovers(c, buyPerYear);
  const tfDayW = terafabDayW(c, buyPerYear, tfPerYear);

  // ---- 外购到货
  if (!buyFull) {
    const wantW = (inQ + over) / DAYS_PER_YEAR;
    if (wantW > 0) {
      const cost = ((inQ + over * CHIP_OVER_QUOTA_PREMIUM) * c.priceUsdPerW) / DAYS_PER_YEAR;
      const paid = trySpend(s, 'spacex', cost, 'chips');
      addToInventory(c, (wantW * paid) / cost, c.flopsPerJ);
    }
  }

  // ---- Terafab 产出（不占配额；只产到库存线，见上）
  const outW = tfDayW;
  if (outW > 0) {
    // 空间级（M4-B）：科技解锁后，产出里 min(份额上限, 在轨份额) 是空间级，那部分成本 ×溢价；没解锁时 spaceShare = 0，式子与 M3 逐位相同。
    const spaceShare = techUnlocked(s, 'spaceGradeChips') ? (c.split.orbital < CHIP_SPACE_GRADE_SHARE_MAX ? c.split.orbital : CHIP_SPACE_GRADE_SHARE_MAX) : 0;
    const cost = spaceShare > 0 ? outW * tf.unitCostUsdPerW * (1 + spaceShare * (CHIP_SPACE_GRADE_PREMIUM - 1)) : outW * tf.unitCostUsdPerW;
    const tShare = TERAFAB_TESLA_SHARE;
    // SpaceX：自己那份生产成本 + 按成本价买下 Tesla 那份产出 = 全部成本；Tesla：自己那份生产成本（买断款再记回收入）。
    // 合并后同一个池子：只付一次全部成本（needT + needX = cost）。
    const needT = cost * tShare, needX = s.finance.merged ? cost - needT : cost;
    if (s.finance.merged) {
      // M5 OPX：合并后两笔花的是同一个池子、同一份额度，按两笔合计付到的比例出货，两笔都按全额去要（额度的需求读数记全额，与外购同）。
      // 修前先用 spendable 各算一个比例：两笔看到的是同一份余额，余额不够全部成本时 Tesla 那笔先把余额花掉，SpaceX 那笔只付到零头，
      // 产出却按 SpaceX 付到的比例算——钱花了、芯片没到（抽样线配角变体种子 7 第 2976 天：外购停了以后芯片额度 9,166 万美元
      // 只换来 63.5 万 W，按成本价该到约 860 万 W；Optimus 一天从 39.8 万台/年跌到 11.2 万台/年）。付得起全部成本时与修前逐位相同。
      const paidT = trySpend(s, 'tesla', needT, 'chips');
      const paidX = trySpend(s, 'spacex', needX, 'chips');
      const k = paidT >= needT && paidX >= needX ? 1 : cost > 0 ? (paidT + paidX) / cost : 0;
      if (k > 0) { const gotW = outW * k; addToInventory(c, gotW, c.flopsPerJ, gotW * spaceShare); }
    } else {
      const sx = spendable(s, 'spacex', 'chips'), st = spendable(s, 'tesla', 'chips');
      let f = 1;
      if (needX > 0 && sx < needX) f = sx / needX;
      if (needT > 0 && st < needT && st / needT < f) f = st / needT;
      if (f > 0) {
        const paidT = trySpend(s, 'tesla', needT * f, 'chips');
        const paidX = trySpend(s, 'spacex', needX * f, 'chips');
        creditRelatedSupply(s, 'tesla', paidT < paidX * tShare ? paidT : paidX * tShare, 'otherRevenue', 0);
        const fx = needX > 0 ? paidX / needX : 0;
        const gotW = outW * (fx < f ? fx : f);
        addToInventory(c, gotW, c.flopsPerJ, gotW * spaceShare);
      }
    }
  }

  // ---- 预留结算：每个目的地最多压 hold × 份额，超出的转成公共库存。hold = min(CHIP_RESERVE_HOLD_DAYS 天的到货能力,
  // 库存线 × CHIP_RESERVE_MAX_LINE_SHARE)。第二项是 M4 修复 G1 加的：阶段二起订单按净需求下、可以是 0，到货能力（配额 × 1.5，
  // 阶段三上百 GW/年）却照样涨，在轨的预留上限比整条库存线还高，库存全记在在轨名下；库存到了线上（外购停、Terafab 按需减产），
  // 地面只能领新到货的 5%，Optimus 一天跌回开局产量。现在库存到线时至少一半是公共库存。阶段一订单不低于配额，第一项一直更小。
  const holdCap = (supplyPerYear / DAYS_PER_YEAR) * CHIP_RESERVE_HOLD_DAYS;
  const holdLine = ((buyPerYear + tfPerYear) / DAYS_PER_YEAR) * CHIP_INVENTORY_MAX_DAYS * CHIP_RESERVE_MAX_LINE_SHARE;
  const hold = holdCap < holdLine ? holdCap : holdLine;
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

/**
 * 'terafabYield' 决策：'wait' 什么都不做；'boost' 付模块建设费用的 TERAFAB_YIELD_BOOST_COST_SHARE（Tesla 与 SpaceX 按 TERAFAB_TESLA_SHARE 分），
 * 之后这个模块的爬坡速度 ×TERAFAB_YIELD_BOOST_SPEEDUP。钱不够（任一家付不起自己那份）就失败、决策仍待决，玩家可改选「等」。
 * 模块已经爬满或已经提过速（决策放久了）就不收钱。
 */
export function resolveChipsDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  if (optionId !== 'boost') return { ok: true };
  const m = s.chips.modules.find((x) => x.id === d.ref);
  if (m === undefined || m.boosted || m.rampProgress >= 1) return { ok: true };
  const cost = terafabModuleCostUsd(m.wafersPerMonth) * TERAFAB_YIELD_BOOST_COST_SHARE;
  const needT = cost * TERAFAB_TESLA_SHARE, needX = cost - needT;
  if (spendable(s, 'tesla', 'projects') < needT || spendable(s, 'spacex', 'projects') < needX) {
    return { ok: false, code: 'blocked', message: `资金不足：加钱提速要约 ${(cost / 1e9).toFixed(1)} 十亿美元（Tesla 与 SpaceX 各出一半）` };
  }
  trySpend(s, 'tesla', needT, 'projects');
  trySpend(s, 'spacex', needX, 'projects');
  m.boosted = true;
  logEvent(s, 'chips', `Terafab 模块 ${m.id} 加钱提速：花 ${(cost / 1e9).toFixed(1)} 十亿美元，剩余爬坡时间减半`, 'info');
  return { ok: true };
}
