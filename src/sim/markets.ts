// markets.ts — 六个市场：每类工作的市场上限、玩家可卖的份额、玩家的收入（PLAN「世界层怎么进入游戏」「研究怎么算」）。M3 实现包 A。
//
// 【所有权】切片 state.markets。只有本文件改写它。顺序同 priors.CATS（认知四类在前，体力两类在后）。
// 读：world.reading（gwpUsdPerYear 世界产出、aHat_j 已实现替代率、capTarget_j = c_j(G)、G 前沿能力）、world.state.eff（每瓦算力进步）、
//     grok.Grel（已发布版本）、compute.servePriceFactor（已发布版本落后前沿自己的量级 → 价格系数）、compute.metrics.serveFlops（服务算力）、
//     START.world.laborShare（劳动收入份额）、priors.CATS[j].w（工资份额）。
//     （M4-C，阶段二起）companies.robotaxiSalesPerYear、optimus.stock.external 与召回（recallMarketCapFactor）、
//     tech（physSaleableShare、physUnstructuredMarket）。
// 写：state.markets；compute.serve 的三个字段只通过 compute.recordServeMirror 写；收入只通过 economy.earn（认知四类记 'grokServe'，SpaceX 收；
//     M4-C 阶段二起体力两类记 Tesla：结构化记 'robotaxi'，非结构化记 'otherRevenue'）。
// 随机流：无。切片没有记忆：每天由当天的输入整体重算（存档迁移给的初值，第二天就被覆盖）。
//
// 【公式】（单位：美元/年；份额 0–1）
//   工资总额_j = 世界产出 × 劳动收入份额 × w_j
//   价格       = P × pf，pf = PRICE_FACTOR_PER_OOM_BEHIND^(已发布版本落后前沿自己的量级)（与 M2 的服务定价同一个系数）
//   上限_j     = 工资总额_j × aHat_j × 价格      —— 这一类已经交给 AI 的工资，按玩家的价位能换成多少收入（六类都算）
//   认知四类：
//     可卖份额 c_p = σ(logit c_j(G) − k_j · b)，b = max(0, G − Grel)（G = reading.G，c_j(G) = reading.capTarget）
//     触达比例 r_j = (c_p − 门槛) / (c_j(G) − 门槛)，夹在 0–1（门槛 = MARKET_SALEABLE_FLOOR）
//     需求_j     = 上限_j × r_j                     —— 玩家最多能卖进这一类的收入
//     服务能力   = 服务算力 × 起点每 FLOP 年收入 × 10^(−eff) × pf / pf0   （M2 的式子原样搬来：一瓦当代芯片挣的钱不变，老芯片挣得少）
//     服务算力按需求_j 的比例分到四类（每 FLOP 同价，这样分收入最大）：收入_j = 需求_j × min(1, 服务能力 / Σ需求)
//     合计 = min(Σ需求, 服务能力)，与 M2 的 min(市场上限, 服务能力) 同形；受算力限制时与 M2 逐位相同。
//   体力两类（M4-C；阶段一与 M3 逐位相同：只算上限，可卖份额、需求、收入为 0，不记账）：
//     阶段二起 上限_j = 工资总额_j × min(1, aHat_j × techEffect('physSaleableShare')) × 价格（与认知类同构，科技倍数乘在可卖的那份上）；
//       非结构化再乘 optimus.recallMarketCapFactor（带病发货期间打折）。aHat 用无噪声读数（调度方 R-11：与认知类同一个未决项，等复核）。
//     可卖份额与认知类同一条式子，但 k_体力 = 0（见下“落后的代价”），所以 c_p = c_j(G)、触达比例 = 1；渠道没开放时份额为 0。
//     渠道（balance.MARKET_PHYS_CHANNELS，调度方 R-5）：结构化 ← Cybercab（Robotaxi 车队，阶段二起就开放）；非结构化 ← Optimus 的对外部署
//       （stock.external × OPTIMUS_REVENUE_PER_UNIT_YEAR），要科技标志 physUnstructuredMarket（灵巧手）。自家工厂里的 Optimus 是内部劳动力，不卖进市场。
//     收入_j = 需求_j = min(上限_j × 触达比例, 销售能力_j)（physicalSalesCapacity），当天记 Tesla 的账。
//     Robotaxi（调度方 R-6）：'robotaxi' 收入线保留；阶段二起 companies 不再记它，由这里先占结构化市场的上限再记，不会两边都记。
//   以 cats 为准：体力两类的上限、需求、收入只在 cats 里算；markets.phys 是阶段二起当天的镜像（外加 cats 里没有的销售能力），
//   同 compute.serve 的做法，不变量查两边相等；阶段一不维护，停在全零。
//
// 【落后的代价 k_j】世界层的 c_j(G) 在 logit 上是 G 的直线，斜率 (logit 0.95 − logit can0_j) / G_j 取决于隐藏的 G_AGI。
//   G < 0（比 2027 年初的前沿弱）时照搬这条线是外推：开局落后 1.3 个量级，按 G_AGI 的 90% 区间（1.9–9.1），远程常规类的 c_j(G_p0)
//   在 0.03%–11% 之间；价格比例固定时开局需求是下面做法的 0.06–3.2 倍（快的世界线上开局收入不到 M2 的一成），开局那天的市场读数
//   还会泄露世界线。所以 k_j 取参考世界线（先验中位参数）上的斜率：
//   用世界层自己的 observeWorld 在参考世界线上取 c_j(0) 与 c_j(−开局差距)，两点 logit 之差 ÷ 开局差距（≈ 1.47–1.58 / 量级）。
//   结果：参考世界线上可卖份额严格等于 c_j(Grel)（世界层同一条式子）；任何世界线的开局状态都相同（开局是观测，不随隐藏参数变）；
//   世界线的快慢通过 c_j(G) 和 aHat_j 随时间显现。已发布版本追平前沿时 c_p = c_j(G)，触达比例 = 1。
//
// 【校准 P】P = 前沿的服务价格占被替代工资的比例。开局（G = 0、b = 开局差距、aHat = done0、世界产出 = Y0）认知四类的需求合计
//   定为 SERVE_DEMAND_HEADROOM_START × 起点服务收入（与 M2 开局的市场上限相同），由此解出 P ≈ 0.31。开局受算力限制，
//   收入 = 服务能力 = 起点服务收入，开局现金流与 M2 相同。核对：开局全球认知类 AI 服务按前沿价约 3,000 亿美元/年
//   （Anthropic 与 OpenAI 的年化收入合计 1,510 亿），量级对得上。
//
// 【和 compute.ts 的交接】compute 保留算力三分的所有权和 metrics.serveFlops，不再算服务收入、不再 earn('grokServe')。
//   compute.serve 留作镜像：本模块每天经 compute.recordServeMirror 写入 revenue = 认知四类收入合计、marketCap = 四类需求合计、
//   capacity = 服务能力。界面、默认策略（租约到期“收回自用”的估值）和不变量第 4 条照旧读它，存档形状不变。
//
// 【tick 位置】顺序 8b：compute 之后、research 之前（更是 economy 之前：当天的收入当天收账）。
// 【不许碰】别的切片；compute.ts 的三分逻辑（只拿 serveFlops）。

import { DAYS_PER_YEAR, MARKET_PHYS_CHANNELS, MARKET_SALEABLE_FLOOR, OPTIMUS_REVENUE_PER_UNIT_YEAR, SERVE_DEMAND_HEADROOM_START } from '../data/balance';
import { CATS, LN10, MEDIAN, N_CATS, ROB_STRUCT_OFFSET, sampleParams, Y0_USD, type WorldParams } from '../data/priors';
import { START } from '../data/start2027';
import { robotaxiSalesPerYear } from './companies';
import { priceFactorStart, recordServeMirror, serveFlopsStart, servePriceFactor, serveRevenueStartPerYear } from './compute';
import { earn } from './economy';
import { recallMarketCapFactor } from './optimus';
import { createRng } from './rng';
import { techEffect, techUnlocked } from './tech';
import { cloneWorldState, initWorld, logit, observeWorld, sig } from './world';
import type { GameState, InitContext } from './state';

export interface MarketEntry {
  /** CATS[j].key。 */
  key: string;
  /** 市场上限，美元/年（工资总额 × aHat × 玩家的价位）。 */
  capPerYear: number;
  /** 玩家可卖的份额 c_p（0–1；认知类见文件头；体力类阶段二起渠道开放时 = c_j(G)，否则为 0）。 */
  playerShare: number;
  /** 投到这一类的服务算力，FLOP/s（体力类为 0）。 */
  serveFlops: number;
  /** 玩家最多能卖进这一类的收入，美元/年（认知类 = 上限 × 触达比例；体力类 = min(上限 × 触达比例, 销售能力)，阶段一为 0）。 */
  demandPerYear: number;
  /** 玩家在这一类的收入，美元/年（≤ demandPerYear ≤ capPerYear）。 */
  revenuePerYear: number;
}

/** （M4）两个体力市场的键（与 priors.CATS 里体力两类的 key 相同）。 */
export const PHYS_KEYS = ['physStructured', 'physUnstructured'] as const;
export type PhysKey = (typeof PHYS_KEYS)[number];

/** （M4）一个体力市场的账：上限、销售能力、收入，美元/年。 */
export interface PhysMarket {
  capUsdPerYear: number;
  salesUsdPerYear: number;
  revenueUsdPerYear: number;
}

export interface MarketsState {
  /** 六个市场，顺序同 priors.CATS。 */
  cats: MarketEntry[];
  /** 六类收入合计，美元/年。 */
  totalRevenuePerYear: number;
  /** 认知四类需求合计，美元/年（= compute.serve.marketCapPerYear）。 */
  totalDemandPerYear: number;
  /** 服务算力能挣的钱（不考虑需求），美元/年（= compute.serve.capacityPerYear）。 */
  serveCapacityPerYear: number;
  /**
   * （M4）两个体力市场（Cybercab、Optimus 卖进去的账）。M4-C 定下以 cats 为准：这里的上限、收入是 cats 里体力两类当天的镜像
   * （阶段二起 stepMarkets 每天写，不变量查相等；阶段一不维护，停在全零），salesUsdPerYear（销售能力，physicalSalesCapacity）只存在这里。
   */
  phys: Record<PhysKey, PhysMarket>;
}

export function initMarkets(_ctx: InitContext): MarketsState {
  const cats: MarketEntry[] = [];
  for (let j = 0; j < N_CATS; j++) cats.push({ key: CATS[j].key, capPerYear: 0, playerShare: 0, serveFlops: 0, demandPerYear: 0, revenuePerYear: 0 });
  const phys = {} as Record<PhysKey, PhysMarket>;
  for (const k of PHYS_KEYS) phys[k] = { capUsdPerYear: 0, salesUsdPerYear: 0, revenueUsdPerYear: 0 };
  return { cats, totalRevenuePerYear: 0, totalDemandPerYear: 0, serveCapacityPerYear: 0, phys };
}

// ============================================================================
// 校准（全部由 START、先验和 balance 推出；第一次用到时算一次）
// ============================================================================

export interface MarketCalibration {
  /** 起点每 FLOP/s 的年收入，美元/(FLOP/s·年) = 起点服务收入 ÷ 起点服务算力。 */
  usdPerFlopsYear0: number;
  /** 起点价格系数 pf0（落后开局差距个量级）。 */
  pf0: number;
  /** 前沿的服务价格占被替代工资的比例 P。 */
  priceShare: number;
  /** 落后的代价 k_j：每落后 1 个量级，可卖份额的 logit 降多少（顺序同 CATS；体力类为 0）。 */
  gapLogitPerOOM: readonly number[];
  /**
   * （M4-C）参考世界线（先验中位参数）上结构化体力的能力门槛 G_ROB − ROB_STRUCT_OFFSET，OOM。Optimus 的能力系数用它：
   * 公开、与世界线无关（不读本局隐藏的 G_ROB）。
   */
  refStructuredPhysG: number;
}

/** 份额取 logit 之前夹在 (0, 1) 内（c_j 接近 1 时 σ 会舍入成 1）。数值保护，不是模型参数。 */
const SHARE_CLAMP = 1e-12;

function safeLogit(c: number): number {
  return logit(c < SHARE_CLAMP ? SHARE_CLAMP : c > 1 - SHARE_CLAMP ? 1 - SHARE_CLAMP : c);
}

/** 触达比例：玩家可卖份额超过门槛的部分 ÷ 世界的（夹在 0–1）。 */
function reachRatio(cWorld: number, cPlayer: number): number {
  const den = cWorld - MARKET_SALEABLE_FLOOR;
  if (!(den > 0)) return 0;
  const r = (cPlayer - MARKET_SALEABLE_FLOOR) / den;
  return r > 0 ? (r < 1 ? r : 1) : 0;
}

/** 世界产出为 gwp（美元/年）时第 j 类的工资总额，美元/年。 */
function wageBillAt(gwp: number, j: number): number {
  return gwp * START.world.laborShare.value * CATS[j].w;
}

let CAL: MarketCalibration | null = null;

function calibrate(): MarketCalibration {
  const gap0 = START.spacex.grokGapToFrontier.value;
  // 参考世界线：先验中位参数，与 createInitialState 的 'reference' 同一组（门槛 G_AGI 等只由中位参数决定，与抽样无关；
  // 写法同 tools/forecast.ts）。用世界层自己的 observeWorld 取 c_j(0) 和 c_j(−开局差距)。
  const ref = sampleParams(createRng(1), MEDIAN as Partial<WorldParams>);
  const w0 = initWorld(ref);
  const c0 = observeWorld(w0, ref).capTarget;              // G = 0：= σ(logit can0_j)，与世界线无关
  const wb = cloneWorldState(w0);
  wb.lnC = -gap0 * LN10;                                   // G = lnC / ln10 = −开局差距（lnQ = 0，软件项为 0）
  const cb = observeWorld(wb, ref).capTarget;
  const k: number[] = [];
  for (let j = 0; j < N_CATS; j++) k.push(CATS[j].phys ? 0 : (safeLogit(c0[j]) - safeLogit(cb[j])) / gap0);
  // P：开局认知四类的需求合计 = SERVE_DEMAND_HEADROOM_START × 起点服务收入。
  const pf0 = priceFactorStart();
  let base = 0;
  for (let j = 0; j < N_CATS; j++) {
    if (CATS[j].phys) continue;
    const cp = sig(safeLogit(c0[j]) - k[j] * gap0);
    base += wageBillAt(Y0_USD, j) * CATS[j].done0 * reachRatio(c0[j], cp);
  }
  if (!(base > 0)) throw new Error('markets：开局没有可卖的认知类市场（MARKET_SALEABLE_FLOOR 太高？），无法校准服务价格比例');
  const rev0 = serveRevenueStartPerYear();
  return {
    usdPerFlopsYear0: rev0 / serveFlopsStart(), pf0, priceShare: (SERVE_DEMAND_HEADROOM_START * rev0) / (pf0 * base), gapLogitPerOOM: k,
    refStructuredPhysG: ref.G_ROB - ROB_STRUCT_OFFSET,
  };
}

/** 市场的校准常数（第一次调用时算，之后复用）。 */
export function marketCalibration(): MarketCalibration {
  if (CAL === null) CAL = calibrate();
  return CAL;
}

// ============================================================================
// 纯查询
// ============================================================================

/** 第 j 类工作的工资总额，美元/年 = 世界产出 × 劳动收入份额 × CATS[j].w。 */
export function wageBillPerYear(s: GameState, j: number): number {
  return wageBillAt(s.world.reading.gwpUsdPerYear, j);
}

const isPhysKey = (key: string): key is PhysKey => key === 'physStructured' || key === 'physUnstructured';

/**
 * （M4-C）体力市场是否对玩家开放：阶段二起；结构化（Cybercab）直接开放，非结构化（Optimus）还要科技标志 physUnstructuredMarket
 * （灵巧手是阶段一节点，在这里判阶段）。渠道见 balance.MARKET_PHYS_CHANNELS。
 */
export function physMarketOpen(s: GameState, key: string): boolean {
  if (s.phase.current < 2 || !isPhysKey(key)) return false;
  return MARKET_PHYS_CHANNELS[key] === 'cybercab' || techUnlocked(s, 'physUnstructuredMarket');
}

/**
 * 体力类的销售能力（产品一年能顶替的工资换成的收入上限，美元/年；M4-C）。key 是 'physStructured' 或 'physUnstructured'，
 * 渠道见 balance.MARKET_PHYS_CHANNELS（R-5：结构化 ← Cybercab，非结构化 ← Optimus）。市场没开放（含整个阶段一）时为 0。
 * Cybercab：companies.robotaxiSalesPerYear（超出起点车队的车数 × 每辆年收入）；Optimus：对外部署的台数 × OPTIMUS_REVENUE_PER_UNIT_YEAR。
 */
export function physicalSalesCapacity(s: GameState, key: string): number {
  if (!physMarketOpen(s, key) || !isPhysKey(key)) return 0;
  return MARKET_PHYS_CHANNELS[key] === 'cybercab' ? robotaxiSalesPerYear(s) : s.optimus.stock.external * OPTIMUS_REVENUE_PER_UNIT_YEAR;
}

/**
 * （M4-C）玩家能力为 G 时认知四类按工资份额加权的可卖份额（aCog 的口径）：c_p,j = σ(logit c_j(前沿 G) − k_j · max(0, 前沿 G − G))，
 * 与 stepMarkets 同一条式子，只把已发布版本换成 G。“岗位交给 Grok”的门槛读它（oversight.jobsToGrokBlockedReason，传玩家自己的 grok.G）；
 * capTarget 是无噪声读数，与认知市场同一个信息边界未决项（R-11）。
 */
export function playerCognitiveShare(s: GameState, G: number): number {
  const cal = marketCalibration(), rd = s.world.reading;
  const gap = rd.G - G;
  const b = gap > 0 ? gap : 0;
  let acc = 0, wsum = 0;
  for (let j = 0; j < N_CATS; j++) {
    if (CATS[j].phys) continue;
    acc += CATS[j].w * sig(safeLogit(rd.capTarget[j]) - cal.gapLogitPerOOM[j] * b);
    wsum += CATS[j].w;
  }
  return wsum > 0 ? acc / wsum : 0;
}

/** 阶段二起体力类 j 的上限，美元/年（见文件头；price = P × pf）。 */
function physCapPerYear(s: GameState, j: number, key: PhysKey, price: number): number {
  const a = s.world.reading.aHat[j] * techEffect(s, 'physSaleableShare');
  const cap = wageBillPerYear(s, j) * (a < 1 ? a : 1) * price;
  return MARKET_PHYS_CHANNELS[key] === 'optimus' ? cap * recallMarketCapFactor(s) : cap;
}

/**
 * 一个体力市场的一天（见文件头）：写 cats 的份额、需求、收入和 markets.phys 的镜像，记 Tesla 的账；返回收入，美元/年。
 * 阶段一：份额、需求、收入为 0，不记账，markets.phys 不维护（停在全零，同地基；与没存过档的一局、迁移来的存档都一样）。
 */
function stepPhysMarket(s: GameState, m: MarketEntry, j: number, key: PhysKey): number {
  const open = physMarketOpen(s, key);
  const sales = open ? physicalSalesCapacity(s, key) : 0;
  const cw = s.world.reading.capTarget[j];
  const cp = open ? cw : 0;                                   // k_体力 = 0：c_p = c_j(G)
  const reachable = open ? m.capPerYear * reachRatio(cw, cp) : 0;
  const r = sales < reachable ? sales : reachable;
  m.playerShare = cp; m.serveFlops = 0; m.demandPerYear = r; m.revenuePerYear = r;
  if (s.phase.current >= 2) {
    const ph = s.markets.phys[key];
    ph.capUsdPerYear = m.capPerYear; ph.salesUsdPerYear = sales; ph.revenueUsdPerYear = r;
  }
  if (r > 0) earn(s, 'tesla', r / DAYS_PER_YEAR, MARKET_PHYS_CHANNELS[key] === 'cybercab' ? 'robotaxi' : 'otherRevenue');
  return r;
}

// ============================================================================
// 每日步进
// ============================================================================

/** 认知各类的需求（暂存，不分配）。 */
const DEMAND = new Float64Array(N_CATS);

/**
 * 每日市场（tick 顺序 8b）：六类的上限、玩家可卖份额、服务算力分配、收入；写 compute.serve 镜像；认知四类收入记 'grokServe'；
 * 阶段二起体力两类的收入记 Tesla（M4-C）。
 */
export function stepMarkets(s: GameState): void {
  const cal = marketCalibration();
  const mk = s.markets, rd = s.world.reading;
  const pf = servePriceFactor(s);
  const price = cal.priceShare * pf;
  const gap = rd.G - s.grok.Grel;
  const b = gap > 0 ? gap : 0;
  const serveFlops = s.compute.metrics.serveFlops;
  const pfRel = pf / cal.pf0;
  const capacity = serveFlops * cal.usdPerFlopsYear0 * Math.pow(10, -s.world.state.eff) * pfRel;
  const p2 = s.phase.current >= 2;

  // ---- 上限、可卖份额、需求
  let demand = 0;
  for (let j = 0; j < N_CATS; j++) {
    const m = mk.cats[j];
    if (CATS[j].phys) {
      // 阶段一与 M3 同一条式子；阶段二起乘科技倍数和召回的折扣（M4-C，见文件头）。
      m.capPerYear = p2 ? physCapPerYear(s, j, m.key as PhysKey, price) : wageBillPerYear(s, j) * rd.aHat[j] * price;
      DEMAND[j] = 0;
      continue;
    }
    m.capPerYear = wageBillPerYear(s, j) * rd.aHat[j] * price;
    const cw = rd.capTarget[j];
    const cp = sig(safeLogit(cw) - cal.gapLogitPerOOM[j] * b);
    m.playerShare = cp;
    DEMAND[j] = m.capPerYear * reachRatio(cw, cp);
    demand += DEMAND[j];
  }

  // ---- 服务算力按需求分到认知四类；受算力限制时各类按同一比例满足
  const revenue = capacity < demand ? capacity : demand;
  const fill = capacity < demand ? capacity / demand : 1;
  let physRevenue = 0;
  for (let j = 0; j < N_CATS; j++) {
    const m = mk.cats[j];
    if (CATS[j].phys) {
      physRevenue += stepPhysMarket(s, m, j, m.key as PhysKey);
      continue;
    }
    m.demandPerYear = DEMAND[j];
    m.serveFlops = demand > 0 ? serveFlops * (DEMAND[j] / demand) : 0;
    m.revenuePerYear = DEMAND[j] * fill;
  }

  mk.totalRevenuePerYear = revenue + physRevenue;
  mk.totalDemandPerYear = demand;
  mk.serveCapacityPerYear = capacity;
  recordServeMirror(s, revenue, demand, capacity);
  earn(s, 'spacex', revenue / DAYS_PER_YEAR, 'grokServe');
}
