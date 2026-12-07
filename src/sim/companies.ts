// companies.ts — 经营单元（汽车与储能、Starlink、Optimus、Neuralink、Boring）的日常经营与治理（合并、薪酬档）。
//
// 【所有权】切片 state.companies。发射（launch.ts）、芯片/Terafab（chips.ts）、Grok（research.ts、compute.ts）
// 各有自己的切片；本模块不碰它们。
//
// 【M2 的行为】
// - 每日经营现金流（全部由 START 推出，见 economy.startBase；年化量 / 364 = 日量）：
//   Tesla：汽车 = 年交付 × 每车营收（'auto'）；储能 = 年部署 × 每 Wh 营收（'storage'）；服务及其他 = 年营收 − 前两项
//     （'otherRevenue'，维持起点值）；Robotaxi、FSD 只记超出起点的增量（起点收入已含在汽车线里）。
//     经营成本（'opex'）= 起点成本率 × (汽车 + 储能 + 其他)，起点成本率使起点自由现金流 = freeCashFlowAnnual（成本里含 Tesla
//     自己的资本开支与利息之外的一切；利息由 economy 另记）。Robotaxi、FSD 的增量按净收入记，不另摊成本。
//   SpaceX（本模块管四条，租金与 Grok 服务由 compute 记）：Starlink 订阅 = 用户 × ARPU × 12（'starlink'）；
//     其他通信（终端、企业与政府）随 Starlink 订阅收入同比例变化，加 AI 广告（维持起点值），记 'otherRevenue'；发射与航天维持起点值
//     （'launchServices'）。经营成本：起点 经营成本 + 利息 = (1 − operatingCashMargin) × 起点总营收（693 亿）。
//     现实的经营成本里有三笔钱在游戏里由别的模块另记：Grok 的研究支出（research.ts，起点 GROK_RESEARCH_USD_PER_YEAR_START）、
//     Starship 的试飞（launch.ts 每次飞行付钱，起点节奏 6 次/年）、开局在建的研发类项目（projects.ts，飞船复飞与在轨加注）。
//     所以起点 经营成本 + 研究 + Starship 飞行 + 研发类项目 + 利息 = 0.52 × 营收，本模块记的经营成本要把这三笔扣掉。
//     之后的规则：起点（经营成本 + 这三笔）按本模块四条线占起点总营收的比例拆成两块，研究整笔从 AI 块扣掉，
//     Starship 飞行与研发类项目从通信与发射块扣掉 ——
//       通信与发射块 ∝ 本模块四条线的当前年化收入 / 起点值；
//       AI 块固定在起点值（xAI 的人员与现有机房的运行，是固定成本）。新机房、新卫星的每瓦运行成本（电费、运维）不在这里：
//       它随算力规模走，应由 ground / compute 按有效功率记 'opex'（避免两边重复记）。不按地面功率放大 AI 块的原因：
//       AI 块折合约 11 美元/W/年，比 START 的数据中心年化总成本（8.5 美元/W/年，含折旧）还高，按它放大会让每座新机房一建成就亏钱。
// - 增长：Starlink 用户按 starlinkSubscriberStep（逻辑斯谛，上限 = min(每单位容量的用户上限 k × 网络容量, 需求上限)，r、k 由订户与
//   容量历史一起拟合，需求上限是 START.spacex.starlinkDemandCap，M4 修复 G1 / R-30）。
//   网络容量按 bit/s 计（starlinkCapacityBps，M2 B 第二轮起；之前按卫星颗数）：起点容量由 Falcon 9 补网维持不变（不建模，低估 2027–2028 的增长），
//   Starship 送上去的每颗 V3 加 START.starlinkV3Downlink；V3 颗数读 launch.cum.deliveredKg.starlink 的增量
//   （自己记上次读到的值），一颗 V3 的质量 = 单次运力 / 满载颗数。所以 Starlink 要长大，得把 Starship 的运力分给它。
//   每户月均收入随规模下降：ARPU = 起点 ARPU ×（用户数 / 起点用户数）^弹性，弹性由 HISTORY 的 ARPU 与订户序列拟合（约 −0.2）。
//   （M4 修复 G1）用户到了需求上限，再送 V3 只加网络容量（回传带宽跟着涨），不加用户和收入；V3 卫星本身不花钱（飞行按整船付，
//   launch.ts），所以默认策略不停送。setUnitTarget 设了目标时，用户增长到目标为止。
//   Cybercab 产量朝目标爬坡（每年最多 × UNIT_RAMP_FACTOR_PER_YEAR，不超过产能 cybercabCapacityPerYear：START 的设计产能，
//   阶段二起再乘 techEffect('cybercabLineCap')），扩产的资本开支 Tesla 付；没设目标时维持现产量。Cybercab 产量进 Robotaxi 车队。
//   FSD 订阅按设定的年增长率增长。
//   （M4-C）Optimus 搬到了 optimus.ts（切片 state.optimus）：产量、存量、目标都在那里推进，本模块只导出爬坡函数 rampOneDay / expand
//   给它用（开局产线 ol0 的扩产与 M3 同一条式子），薪酬档读 optimus.cumBuilt。
//   （M4-C）Robotaxi 收入：阶段一照旧在这里记（只记超出起点车队的增量）；阶段二起改由 markets.ts 卖进结构化体力市场、先占那个市场的
//   上限再记 'robotaxi'（调度方 R-6），这里不再记，免得重复计账。销售能力 robotaxiSalesPerYear 两边共用。
//   （M4-C）经营成本里认知类人力那一份按“岗位交给 Grok”打折：economy.staffAdjustedOpex（份额 0 时原样返回）。
// - 薪酬方案 12 档：解锁档数 = min(达到的市值门槛数, 达到的经营目标数)（经营目标是 4 个产品目标 + 8 个 EBITDA 门槛的池子）。
//   新解锁时 adjustCredibility(+COMP_TIER_CREDIBILITY_GAIN)，记日志。第 11、12 档的 CEO 继任条件 M2 不建模。
// - 合并：选“合并”时从 'merger' 流按 MERGER_REVIEW_DAYS 抽审查期（隐藏）；期满调 economy.mergePools，status = 'merged'，记日志。
// - 人手压力 labour：M2 的占位，M4-I 起没有读者（人手看 optimus.labour），字段只为存档形状保留。

import {
  COMP_TIER_CREDIBILITY_GAIN, CYBERCAB_CAPEX_PER_UNIT_YEAR, DAYS_PER_YEAR, GROK_RESEARCH_USD_PER_YEAR_START, FSD_PRICE_USD_PER_MONTH, FSD_SUBSCRIBER_GROWTH_PER_YEAR,
  LUNAR_PHASE, LUNAR_TUNNEL_FACTOR,
  MERGER_REVIEW_DAYS, NEURALINK_START_LEVEL, ROBOTAXI_REVENUE_PER_VEHICLE_YEAR,
  UNIT_RAMP_FACTOR_PER_YEAR,
} from '../data/balance';
import { START, TESLA_COMP_PLAN } from '../data/start2027';
import { HISTORY, type HistoryPoint } from '../data/history';
import { makePressure, type Pressure } from './ids';
import { logEvent, type Decision, type DecisionDraft } from './events';
import { lognormalRange } from './random';
import { earn, entityDebtRate, formatUsdZh, lenderAddBack, mergePools, ocfPerYear, staffAdjustedOpex, startBase, trySpend } from './economy';
import { adjustCredibility, startExpensedBurnPerYear } from './projects';
import { starshipStartFlightSpendPerYear } from './launch';
import { techEffect } from './tech';
import { lunarAutonomy } from './lunar';
import type { ActionResult, CompanyAction } from './actions';
import type { GameState, InitContext } from './state';

export type MergerStatus = 'undecided' | 'declined' | 'review' | 'merged';

export interface CompaniesState {
  auto: {
    /** 年交付，辆/年。 */
    deliveriesPerYear: number;
    /** 储能年部署，Wh/年。 */
    storageWhPerYear: number;
    /** Robotaxi 车队，辆。 */
    robotaxiFleet: number;
    /** Cybercab 年产，辆/年。 */
    cybercabPerYear: number;
    /** FSD 活跃订阅，户。 */
    fsdSubscribers: number;
    /** 2027 年起累计交付，辆（薪酬档用）。 */
    cumDeliveries: number;
  };
  starlink: {
    subscribers: number;
    /** 每户月均收入，美元/月。 */
    arpuUsdPerMonth: number;
    /** 在轨卫星，颗。 */
    satellites: number;
    /** 开局之后由 Starship 送入轨道的 V3 颗数（含在 satellites 里）。 */
    v3Satellites: number;
    /** 上次读到的 launch.cum.deliveredKg.starlink，kg。 */
    lastDeliveredKg: number;
  };
  // （M4-C）Optimus 的年产与存量搬到了 state.optimus（optimus.ts）。
  neuralink: {
    implants: number;
    /** 人机带宽，bit/s。 */
    bandwidthBitS: number;
    /** 等级 0–4（PLAN「人机融合」；1 级在 M3 接入监督容量）。 */
    level: number;
  };
  boring: {
    /** 掘进速度，m/周。 */
    tunnelingMPerWeek: number;
    /** 已运营隧道，m。 */
    tunnelM: number;
    /** （M4）月面掘进速度，m/周（M4-D 起由 lunar.ts 维护；阶段一为 0）。 */
    lunarTunnelMPerWeek: number;
  };
  /** 各单元的扩张目标（setUnitTarget），单位同对应字段；null = 维持。Optimus 的目标在 state.optimus.targetPerYear（M4-C）。 */
  targets: { starlinkSubscribers: number | null; cybercabPerYear: number | null };
  governance: {
    merger: { status: MergerStatus; decidedDay: number | null; /** 【隐藏】审查期结束日。 */ reviewEndDay: number | null };
    compTiersUnlocked: number;
  };
  /**
   * 人手压力（人年/年）。
   * @deprecated M2 的占位，没有读者了（bottleneck 与项目推进读 optimus.labour，M4-I 起）。存档形状不能改，字段留着，值不再有意义。
   */
  labour: Pressure;
}

export function initCompanies(_ctx: InitContext): CompaniesState {
  const T = START.tesla, X = START.spacex;
  return {
    auto: {
      deliveriesPerYear: T.deliveries.value,
      storageWhPerYear: T.storage.value,
      robotaxiFleet: T.robotaxiFleet.value,
      cybercabPerYear: T.cybercabProduction.value,
      fsdSubscribers: T.fsdSubscribers.value,
      cumDeliveries: 0,
    },
    starlink: { subscribers: X.starlinkSubscribers.value, arpuUsdPerMonth: X.starlinkArpu.value, satellites: X.starlinkOperating.value, v3Satellites: 0, lastDeliveredKg: 0 },
    neuralink: { implants: START.neuralink.implants.value, bandwidthBitS: START.neuralink.bandwidth.value, level: NEURALINK_START_LEVEL },
    boring: { tunnelingMPerWeek: START.boring.tunnelingSpeed.value, tunnelM: START.boring.vegasLoopLength.value, lunarTunnelMPerWeek: 0 },
    targets: { starlinkSubscribers: null, cybercabPerYear: null },
    governance: { merger: { status: 'undecided', decidedDay: null, reviewEndDay: null }, compTiersUnlocked: T.compPlanTiersUnlocked.value },
    labour: makePressure(),
  };
}

// ============================================================================
// Starlink 用户增长（纯函数，参数显式；第三波拿 2019–2026 历史回测）
// ============================================================================

export interface StarlinkGrowthParams {
  /** 逻辑斯谛的内禀增长率，1/年。 */
  r: number;
  /** 每单位网络容量的用户上限 k（上限 K = 容量 × k）。游戏里容量是 bit/s，所以单位是 户/(bit/s)；回测里也可以用别的容量单位。 */
  k: number;
  /** 每户月均收入对用户规模的弹性（负数）：ARPU ∝ 用户数^弹性。 */
  arpuElasticity: number;
  /** （M4 修复 G1，R-30）需求上限（可服务市场），户：START.spacex.starlinkDemandCap。上限 K = min(容量 × k, 它)。 */
  demandCap: number;
}

/** 序列在时刻 t 的值：相邻两点之间按对数线性插值（适合指数增长的量）；t 在序列范围之外时取端点值。 */
export function seriesValueAt(points: readonly Pick<HistoryPoint, 't' | 'value'>[], t: number): number {
  if (points.length === 0) throw new Error('companies: 空序列');
  if (t <= points[0].t) return points[0].value;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    if (t <= b.t) return a.value * Math.pow(b.value / a.value, (t - a.t) / (b.t - a.t));
  }
  return points[points.length - 1].value;
}

/** 幂律 y = a·x^b 的指数 b：对 (ln x, ln y) 做普通最小二乘（纯函数，不调参）。 */
export function fitPowerLawExponent(xs: readonly number[], ys: readonly number[]): number {
  const n = xs.length;
  if (n < 2 || ys.length !== n) throw new Error('companies: 幂律拟合的点数不够');
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += Math.log(xs[i]); my += Math.log(ys[i]); }
  mx /= n; my /= n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { const dx = Math.log(xs[i]) - mx; sxy += dx * (Math.log(ys[i]) - my); sxx += dx * dx; }
  return sxy / sxx;
}

/**
 * 由历史序列拟合逻辑斯谛 dN/dt = r·N·(1 − N/K) 的 r 和 K（纯函数，不调参）：
 *   相邻两点的年增长率 g_i = ln(N_{i+1} / N_i) / (t_{i+1} − t_i)，对应的规模取两点的几何平均 N̄_i；
 *   逻辑斯谛下 g = r − (r/K)·N，所以对 (N̄_i, g_i) 做普通最小二乘：截距 = r，斜率 = −r/K。
 * 斜率不为负（序列看不出减速）时返回 K = +∞ 的替代：K = null。
 */
export function fitLogisticFromSeries(points: readonly Pick<HistoryPoint, 't' | 'value'>[]): { r: number; K: number | null } {
  const xs: number[] = [], ys: number[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    if (!(b.t > a.t) || !(a.value > 0) || !(b.value > 0)) continue;
    xs.push(Math.sqrt(a.value * b.value));
    ys.push(Math.log(b.value / a.value) / (b.t - a.t));
  }
  const n = xs.length;
  if (n < 2) throw new Error('companies: Starlink 历史序列点数不够');
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  const slope = sxy / sxx, r = my - slope * mx;
  return { r, K: slope < 0 ? -r / slope : null };
}

/**
 * 上限随容量变化的逻辑斯谛 dN/dt = r·N·(1 − N/(k·C(t))) 的 r 和 k（纯函数，不调参；游戏和回测共用）：
 *   相邻两个订户点的年增长率 g_i = ln(N_{i+1}/N_i)/Δt，x_i = N̄_i / C̄_i（N̄、C̄ 取两端的几何平均，C 按 seriesValueAt 对数线性插值）；
 *   模型下 g = r − (r/k)·x，对 (x_i, g_i) 做普通最小二乘：截距 = r，斜率 = −r/k。
 *   只用两端都落在容量序列时间范围内的点对（不外推容量）。斜率不为负、或 k 不为正时 k = null（看不出容量约束）。
 *   pairs 是用到的点对数；少于 2 对时抛错。
 */
export function fitLogisticWithCapacity(points: readonly Pick<HistoryPoint, 't' | 'value'>[], capacity: readonly Pick<HistoryPoint, 't' | 'value'>[]): { r: number; k: number | null; pairs: number } {
  if (capacity.length === 0) throw new Error('companies: 容量序列为空');
  const c0 = capacity[0].t, c1 = capacity[capacity.length - 1].t;
  const xs: number[] = [], ys: number[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    if (!(b.t > a.t) || !(a.value > 0) || !(b.value > 0) || a.t < c0 || b.t > c1) continue;
    const cBar = Math.sqrt(seriesValueAt(capacity, a.t) * seriesValueAt(capacity, b.t));
    xs.push(Math.sqrt(a.value * b.value) / cBar);
    ys.push(Math.log(b.value / a.value) / (b.t - a.t));
  }
  const n = xs.length;
  if (n < 2) throw new Error('companies: 落在容量序列范围内的订户点对不够（至少 2 对）');
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  const slope = sxy / sxx, r = my - slope * mx;
  const k = slope < 0 ? -r / slope : null;
  return { r, k: k !== null && k > 0 ? k : null, pairs: n };
}

let STARLINK_PARAMS: StarlinkGrowthParams | null = null;

/**
 * 游戏用的 Starlink 增长参数（M2 B 第二轮：上限按网络容量）：
 * - r、k 由 HISTORY.starlinkSubscribersTable（22 点订户表）和 HISTORY.starlinkCapacity（SpaceX 口径的全网容量，2024 年底到 2026-06 共 4 点）
 *   一起按 fitLogisticWithCapacity 拟合。容量序列只覆盖 2025.0–2026.5，所以实际用到的是这段时间里的 7 个订户点（6 个点对）。
 *   点少、时间短（1.5 年），r 和 k 的误差都大；没有手调，拟合结果是什么就用什么（数值见 PROGRESS.md 的 M2 记录与 tests/companies.test.ts）。
 *   这是样本内拟合；样本外的检验见回测（backtest2019.ts STARLINK_CAPACITY_BACKTEST，用 McDowell 在运行卫星数做的分代容量指数）。
 * - 上限 K = min(k × 当前容量（starlinkCapacityBps）, 需求上限)（starlinkSubscriberCeiling）。
 * - ARPU 弹性：HISTORY.starlinkArpu 的每个点配上同一时刻的订户数（HISTORY.starlinkSubscribers 按对数线性插值），对 (订户数, ARPU) 拟合幂律指数，约 −0.2（做法不变）。
 * - 需求上限（可服务市场，M4 修复 G1，R-30）：START.spacex.starlinkDemandCap，10 亿个宽带终端（不含手机直连，常数，出处与口径见该条目）。
 *   之前没有这一条，用户只受容量限制：参考线阶段三出口到过 472.7 亿订户，约为世界人口的 5 倍。
 */
export function starlinkGrowthParams(): StarlinkGrowthParams {
  if (STARLINK_PARAMS !== null) return STARLINK_PARAMS;
  const fit = fitLogisticWithCapacity(HISTORY.starlinkSubscribersTable.points, HISTORY.starlinkCapacity.points);
  if (fit.k === null) throw new Error('companies: Starlink 订户与容量序列拟合不出上限');
  const arpu = HISTORY.starlinkArpu.points, subs = HISTORY.starlinkSubscribers.points;
  const arpuElasticity = fitPowerLawExponent(arpu.map((a) => seriesValueAt(subs, a.t)), arpu.map((a) => a.value));
  if (!(arpuElasticity <= 0)) throw new Error('companies: Starlink ARPU 弹性拟合成了正数');
  STARLINK_PARAMS = { r: fit.r, k: fit.k, arpuElasticity, demandCap: START.spacex.starlinkDemandCap.value };
  return STARLINK_PARAMS;
}

/** Starlink 用户的上限 K，户 = min(capacity × k, 需求上限)（M4 修复 G1，R-30）。capacity 与 k 的单位见 starlinkSubscriberStep。 */
export function starlinkSubscriberCeiling(capacity: number, p: Pick<StarlinkGrowthParams, 'k' | 'demandCap'>): number {
  const K = capacity * p.k;
  return K < p.demandCap ? K : p.demandCap;
}

/**
 * Starlink 用户推进 dtYears 年（逻辑斯谛的解析解，任何步长都稳定）：
 *   K = min(capacity × k, 需求上限)；N(t + dt) = K / (1 + (K/N − 1)·e^(−r·dt))。
 * capacity 是网络容量（游戏里是 bit/s，见 starlinkCapacityBps；回测里是容量指数或在运行卫星数），k 的单位与它配套。
 * 回测传同一个需求上限（START.spacex.starlinkDemandCap）；2019–2026 年的订户远在它之下，结果与不设上限逐位相同。
 * N > K（容量不够）时用户向 K 回落。
 */
export function starlinkSubscriberStep(subscribers: number, capacity: number, p: Pick<StarlinkGrowthParams, 'r' | 'k' | 'demandCap'>, dtYears: number): number {
  const K = starlinkSubscriberCeiling(capacity, p);
  if (!(subscribers > 0) || !(K > 0)) return Math.max(0, subscribers);
  return K / (1 + (K / subscribers - 1) * Math.exp(-p.r * dtYears));
}

/** 一颗 Starlink V3 的质量，kg：START 单次运力 / 满载颗数（推算值，约 1,700 kg；媒体估计约 2,000 kg）。 */
export function starlinkSatelliteMassKg(): number {
  return START.spacex.starshipPayload.value / START.spacex.starshipStarlinkV3FullLoad.value;
}

/**
 * Starlink 全网下行容量，bit/s = START 的起点容量 + 开局后 Starship 送上去的 V3 颗数 × 单颗 V3 下行容量。
 * 简化：起点容量（存量卫星）视为由 Falcon 9 补网维持不变，不建模 Falcon 继续发 V2 mini 带来的增长，
 * 所以低估 2027–2028 年的容量增长（2025–2026 年实际每年新增约 200–300 Tbps）。起点容量取的是 2026-06-30 的值，没有外推到 2027 年初。
 */
export function starlinkCapacityBps(st: { v3Satellites: number }): number {
  const X = START.spacex;
  return X.starlinkNetworkCapacity.value + st.v3Satellites * X.starlinkV3Downlink.value;
}

/** Starlink 每户月均收入，美元/月：START 的 ARPU ×（用户数 / START 用户数）^弹性。 */
export function starlinkArpuAt(subscribers: number, p: Pick<StarlinkGrowthParams, 'arpuElasticity'>): number {
  const X = START.spacex;
  if (!(subscribers > 0)) return X.starlinkArpu.value;
  return X.starlinkArpu.value * Math.pow(subscribers / X.starlinkSubscribers.value, p.arpuElasticity);
}

// ============================================================================
// 纯查询
// ============================================================================

/** 合并审查期内（不能增发和并购）。 */
export function isMergerReview(s: GameState): boolean {
  return s.companies.governance.merger.status === 'review';
}

/** Starlink 年化订阅收入，美元/年。 */
export function starlinkRevenuePerYear(s: GameState): number {
  const st = s.companies.starlink;
  return st.subscribers * st.arpuUsdPerMonth * 12;
}

/** 本模块记账的年化现金流，美元/年（out 由调用方提供，热路径传模块级对象，不分配）。 */
export interface CompanyFlows {
  teslaAuto: number; teslaStorage: number; teslaOther: number; teslaRobotaxi: number; teslaFsd: number; teslaOpex: number;
  spacexStarlink: number; spacexOther: number; spacexLaunchServices: number; spacexOpex: number;
}

export function makeCompanyFlows(): CompanyFlows {
  return { teslaAuto: 0, teslaStorage: 0, teslaOther: 0, teslaRobotaxi: 0, teslaFsd: 0, teslaOpex: 0, spacexStarlink: 0, spacexOther: 0, spacexLaunchServices: 0, spacexOpex: 0 };
}

/**
 * Tesla 的起点成本率 = 起点经营成本 / 起点营收，起点经营成本 = 营收 − 自由现金流 − 利息（含 Tesla 自己的资本开支）。
 * 汽车、储能、其他三条线的经营成本按它记；Tesla 给集团内关联供货（自建电源里的 Megapack）时也按它记造货成本。
 */
export function teslaCostRate(): number {
  const b = startBase();
  return (b.tesla.total - b.ocfPerYear.tesla - b.interestPerYear.tesla) / b.tesla.total;
}

/**
 * Robotaxi 的销售能力，美元/年 = 超出起点车队的车数 × ROBOTAXI_REVENUE_PER_VEHICLE_YEAR（起点车队的收入已含在汽车线里）。
 * 阶段一由本模块按它记 'robotaxi'；阶段二起 markets.ts 拿它卖进结构化体力市场，先占那个市场的上限（调度方 R-6）。
 */
export function robotaxiSalesPerYear(s: GameState): number {
  return Math.max(0, s.companies.auto.robotaxiFleet - START.tesla.robotaxiFleet.value) * ROBOTAXI_REVENUE_PER_VEHICLE_YEAR;
}

/** Cybercab 的产能上限，辆/年：START 的设计产能；阶段二起乘 techEffect('cybercabLineCap')（cybercabMass 是阶段一节点，读点处判阶段）。 */
export function cybercabCapacityPerYear(s: GameState): number {
  const cap = START.tesla.cybercabDesignCapacity.value;
  return s.phase.current >= 2 ? cap * techEffect(s, 'cybercabLineCap') : cap;
}

/** 计算当前状态下本模块各条线的年化金额（美元/年），写进 out 并返回它。 */
export function companyFlowsPerYear(s: GameState, out: CompanyFlows): CompanyFlows {
  const b = startBase(), c = s.companies, T = START.tesla, X = START.spacex;
  // Tesla
  out.teslaAuto = c.auto.deliveriesPerYear * T.autoRevenuePerVehicle.value;
  out.teslaStorage = c.auto.storageWhPerYear * T.energyRevenuePerWh.value;
  out.teslaOther = b.tesla.other;
  // 阶段二起 Robotaxi 由 markets.ts 记（先占结构化体力市场的上限），这里为 0。
  out.teslaRobotaxi = s.phase.current >= 2 ? 0 : robotaxiSalesPerYear(s);
  out.teslaFsd = Math.max(0, c.auto.fsdSubscribers - T.fsdSubscribers.value) * FSD_PRICE_USD_PER_MONTH * 12;
  out.teslaOpex = staffAdjustedOpex(s, teslaCostRate() * (out.teslaAuto + out.teslaStorage + out.teslaOther));
  // SpaceX
  out.spacexStarlink = c.starlink.subscribers * c.starlink.arpuUsdPerMonth * 12;
  out.spacexOther = b.spacex.otherComms * (out.spacexStarlink / b.spacex.starlink) + b.spacex.ads;
  out.spacexLaunchServices = b.spacex.launchServices;
  const mine0 = b.spacex.starlink + b.spacex.otherComms + b.spacex.ads + b.spacex.launchServices;
  const mine = out.spacexStarlink + out.spacexOther + out.spacexLaunchServices;
  // 起点：经营成本 + Grok 研究支出 + Starship 飞行 + 研发类项目 + 利息 = (1 − operatingCashMargin) × 起点总营收。
  // 先把总额按收入比例拆成两块；研究支出整笔从 AI 块里扣掉（它是 xAI 的开支），Starship 的飞行与研发类项目从通信与发射块里
  // 扣掉（它们由 research / launch / projects 另记），避免重复计。
  const opexAll0 = (1 - X.operatingCashMargin.value) * b.spacex.total - b.interestPerYear.spacex;
  const commsAll0 = opexAll0 * (mine0 / b.spacex.total);
  const commsOpex0 = commsAll0 - spacexStartProgramSpendPerYear();
  const aiOpex0 = opexAll0 - commsAll0 - GROK_RESEARCH_USD_PER_YEAR_START;
  out.spacexOpex = staffAdjustedOpex(s, commsOpex0 * (mine / mine0) + aiOpex0);
  return out;
}

/** 起点时由 launch / projects 另记、现实里含在 SpaceX 经营成本中的钱，美元/年：起点节奏的 Starship 飞行 + 开局在建的研发类项目。 */
export function spacexStartProgramSpendPerYear(): number {
  return starshipStartFlightSpendPerYear() + startExpensedBurnPerYear('spacex');
}

const FLOWS = makeCompanyFlows();

/**
 * 薪酬方案：达到的经营目标数（4 个产品目标 + 8 个 EBITDA 门槛）。EBITDA 用 年化经营现金流 + 利息 + 资本开支指引 近似。
 * “交付机器人”读 optimus.cumBuilt（2027 年以来累计造出，与 M3 的 companies.optimus.stock 同一个数；M4-C 搬家后在 tick 第 4b 步更新，
 * 这里在第 2 步读到的是昨天的值，见 optimus.ts 文件头）。
 */
export function compOperationalGoalsMet(s: GameState): number {
  const c = s.companies, g = TESLA_COMP_PLAN.productGoals;
  let n = 0;
  if (c.auto.cumDeliveries >= g.vehiclesDelivered) n++;
  if (c.auto.fsdSubscribers >= g.fsdSubscriptions) n++;
  if (s.optimus.cumBuilt >= g.botsDelivered) n++;
  if (c.auto.robotaxiFleet >= g.robotaxisOperating) n++;
  const ebitda = compEbitdaPerYear(s);
  const m = TESLA_COMP_PLAN.adjustedEbitdaMilestonesUsd;
  for (let i = 0; i < m.length; i++) if (ebitda >= m[i]) n++;
  return n;
}

/** Tesla 调整后 EBITDA 的近似，美元/年：平滑经营现金流（已扣利息和资本开支）+ 利息 + 资本开支指引（推算）。 */
export function compEbitdaPerYear(s: GameState): number {
  const debt = s.finance.entities.tesla.debtUsd;
  return ocfPerYear(s, 'tesla') + debt * entityDebtRate(s, 'tesla') + lenderAddBack('tesla');
}

/** 薪酬方案：达到的市值门槛数。 */
export function compMarketCapMet(s: GameState): number {
  const cap = s.finance.entities.tesla.marketCapUsd, m = TESLA_COMP_PLAN.marketCapMilestonesUsd;
  let n = 0;
  for (let i = 0; i < m.length; i++) if (cap >= m[i]) n++;
  return n;
}

// ============================================================================
// 开局决策：合并
// ============================================================================

/** 开局的合并决策（state.createInitialState 调用）。文字是界面文案。 */
export function makeMergerDecision(_s: GameState): DecisionDraft {
  return {
    kind: 'merger',
    title: 'Tesla 与 SpaceX 合并？',
    body: '双方的委员会在评估换股合并。合并后两边的资金池打通，关联交易不再受限；代价是 6–12 个月的审查期，期间不能增发和并购。不合并则保留两个资金池和两套股东。',
    options: [
      { id: 'merge', label: '启动合并', detail: '进入 6–12 个月的审查期，期间两家都不能增发；期满后资金池打通，Tesla 的现金可以直接投进算力和发射。' },
      { id: 'decline', label: '暂不合并', detail: '两家各自融资、随时可以增发；跨公司调钱每年超过额度就会被股东起诉、罚款、扣信誉。' },
    ],
    defaultOptionId: 'decline',
    ref: null,
  };
}

/** 处理 companies 归属的决策（目前只有 'merger'）。选“合并”时抽审查期（隐藏），期满由 stepCompanies 并池。 */
export function resolveCompanyDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  if (d.kind !== 'merger') return { ok: false, code: 'invalid', message: '这个决策不归公司模块处理' };
  const m = s.companies.governance.merger;
  if (m.status !== 'undecided') return { ok: false, code: 'blocked', message: '合并已经决定过了' };
  m.decidedDay = s.day;
  if (optionId === 'merge') {
    m.status = 'review';
    m.reviewEndDay = s.day + Math.round(lognormalRange(s.rng, 'merger', MERGER_REVIEW_DAYS[0], MERGER_REVIEW_DAYS[1]));
    logEvent(s, 'decision', '启动 Tesla 与 SpaceX 合并，进入 6–12 个月的审查期；审查期内两家都不能增发', 'info');
  } else {
    m.status = 'declined';
    logEvent(s, 'decision', '暂不合并：两家公司各自融资，跨公司调钱受关联交易额度限制', 'info');
  }
  return { ok: true };
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 产量朝目标爬一天：返回新的年产量（不超过产能；目标低于现产量时立刻降到目标）。Cybercab 与 Optimus 各产线共用（M4-C 导出）。 */
export function rampOneDay(current: number, target: number | null, capacity: number): number {
  if (target === null) return current;
  const goal = target < capacity ? target : capacity;
  if (goal <= current) return goal;
  const next = Math.max(current, 1) * Math.pow(UNIT_RAMP_FACTOR_PER_YEAR, 1 / DAYS_PER_YEAR);
  return next < goal ? next : goal;
}

/**
 * 扩产：按目标爬坡，扩产的资本开支由 Tesla 付（'projects'）；钱不够时只扩付得起的那部分。返回新产量。
 * Cybercab 与 Optimus 的开局产线 ol0 共用（M4-C 导出，optimus.ts 调）。
 */
export function expand(s: GameState, current: number, target: number | null, capacity: number, capexPerUnitYear: number): number {
  const want = rampOneDay(current, target, capacity);
  if (want <= current) return want;
  const cost = (want - current) * capexPerUnitYear;
  const paid = trySpend(s, 'tesla', cost, 'projects');
  return current + (want - current) * (cost > 0 ? paid / cost : 1);
}

/** 每日经营（tick 顺序 2）：收入、成本、增长、薪酬档、合并审查期。 */
export function stepCompanies(s: GameState): void {
  const c = s.companies;
  const D = DAYS_PER_YEAR;
  // 合并审查期满
  const m = c.governance.merger;
  if (m.status === 'review' && m.reviewEndDay !== null && s.day >= m.reviewEndDay) {
    mergePools(s);
    m.status = 'merged';
    logEvent(s, 'decision', `Tesla 与 SpaceX 合并完成：资金池打通，合计现金 ${formatUsdZh(s.finance.pools.group)}，关联交易不再受限`, 'good');
  }

  // 现金流
  const f = companyFlowsPerYear(s, FLOWS);
  earn(s, 'tesla', f.teslaAuto / D, 'auto');
  earn(s, 'tesla', f.teslaStorage / D, 'storage');
  earn(s, 'tesla', f.teslaOther / D, 'otherRevenue');
  earn(s, 'tesla', f.teslaRobotaxi / D, 'robotaxi');
  earn(s, 'tesla', f.teslaFsd / D, 'fsd');
  trySpend(s, 'tesla', f.teslaOpex / D, 'opex');
  earn(s, 'spacex', f.spacexStarlink / D, 'starlink');
  earn(s, 'spacex', f.spacexOther / D, 'otherRevenue');
  earn(s, 'spacex', f.spacexLaunchServices / D, 'launchServices');
  trySpend(s, 'spacex', f.spacexOpex / D, 'opex');

  // Starlink：卫星数（读累计送入轨道的 Starlink 质量的增量）与用户
  const st = c.starlink;
  const kg = s.launch.cum.deliveredKg.starlink;
  if (kg > st.lastDeliveredKg) { const n = (kg - st.lastDeliveredKg) / starlinkSatelliteMassKg(); st.satellites += n; st.v3Satellites += n; st.lastDeliveredKg = kg; }
  const sp = starlinkGrowthParams();
  let subs = starlinkSubscriberStep(st.subscribers, starlinkCapacityBps(st) * techEffect(s, 'starlinkCapacity'), sp, 1 / D);
  const tgt = c.targets.starlinkSubscribers;
  if (tgt !== null && subs > st.subscribers) { const cap = tgt > st.subscribers ? tgt : st.subscribers; if (subs > cap) subs = cap; }
  st.subscribers = subs;
  st.arpuUsdPerMonth = starlinkArpuAt(subs, sp);

  // Tesla：交付、FSD、Cybercab → Robotaxi（Optimus 在 optimus.stepOptimus，tick 第 4b 步）
  const a = c.auto;
  a.cumDeliveries += a.deliveriesPerYear / D;
  a.fsdSubscribers *= Math.exp(FSD_SUBSCRIBER_GROWTH_PER_YEAR / D);
  a.cybercabPerYear = expand(s, a.cybercabPerYear, c.targets.cybercabPerYear, cybercabCapacityPerYear(s), CYBERCAB_CAPEX_PER_UNIT_YEAR);
  a.robotaxiFleet += a.cybercabPerYear / D;

  // （M4-D）Boring 月面掘进速度，m/周：阶段三起、月面基地建成后 = START 掘进速度 × 月面折减 × 自主度（设计 6.1；
  // labourFactor 等 C 包接上）；否则为 0。lunar.ts 读它掘掩体。
  c.boring.lunarTunnelMPerWeek = s.phase.current >= LUNAR_PHASE && s.lunar.base.built
    ? START.boring.tunnelingSpeed.value * LUNAR_TUNNEL_FACTOR * lunarAutonomy(s)
    : 0;

  // 薪酬档
  const g = c.governance;
  const tiers = Math.min(compMarketCapMet(s), compOperationalGoalsMet(s), TESLA_COMP_PLAN.marketCapMilestonesUsd.length);
  if (tiers > g.compTiersUnlocked) {
    const added = tiers - g.compTiersUnlocked;
    g.compTiersUnlocked = tiers;
    logEvent(s, 'company', `Tesla 薪酬方案解锁第 ${tiers} 档（共 12 档）：市值 ${formatUsdZh(s.finance.entities.tesla.marketCapUsd)}，经营目标达成 ${compOperationalGoalsMet(s)} 项`, 'good');
    adjustCredibility(s, COMP_TIER_CREDIBILITY_GAIN * added, '解锁 Tesla 薪酬档');
  }
}

/**
 * 设定扩张目标。校验数值，写入 targets（爬坡由 stepCompanies 实现）。
 * Optimus 的目标归 optimus.ts（actions.ts 把 setUnitTarget('optimus') 转给 optimus.setOptimusTarget，不经过这里）。
 */
export function handleCompanyAction(s: GameState, a: CompanyAction): ActionResult {
  if (a.target === 'optimus') return { ok: false, code: 'invalid', message: 'Optimus 的年产目标归 Optimus 模块' };
  s.companies.targets[a.target === 'starlink' ? 'starlinkSubscribers' : 'cybercabPerYear'] = a.value;
  return { ok: true };
}
