// compute.ts — 算力合计与分配（合同租约 / 现货出租 / 跑服务 / 训练）、租约；Grok 服务收入的镜像（M3 起由 markets.ts 算）。
//
// 【所有权】切片 state.compute。读：ground.metrics、orbital.metrics、grok（servePriceFactor：已发布版本落后前沿的量级）、
// markets.snapshot（M4-M：季度市场快照里的电力封顶、全球 AI 用电；不读 world.reading）、chips.flopsPerJ、events.isWinter（寒冬是公开事件）。
// 随机流：'lease'（要求维持高价时租户是否接受）。
// 【季度市场快照】（M4-M）stepCompute 第一件事调 markets.stepMarketSnapshot：每季度最后一天在这里（tick 8 的开头）更新快照，
// 当天 tick 8 起的模块都读新快照，界面在季度翻页时一起变（markets.ts 文件头【季度市场快照】）。
//
// 【分配】总有效功率 = ground.metrics.effectiveW + orbital.metrics.effectiveW。合同租约先占（不超过总量）；
// 剩下的按 alloc 的三个份额分：alloc.lease = 现货出租、alloc.serve = 跑 Grok 服务、alloc.train = 训练（之和为 1；键名沿用
// actions.setComputeAllocation）。现货出租最多租出 SPOT_MARKET_SHARE_OF_WORLD_AI_POWER × 全球 AI 用电，超出的部分按
// serve : train 的比例回流（两者都为 0 时全部回流到训练）。
// 能效按总算力 / 总功率的平均值折算。
//
// 【回传带宽（M4-F，设计 5.3；阶段 ≥ 2）】合同租约、现货、服务要把结果传回地面，占回传带宽；训练不占（结果留在轨上）。地面算力不受限，
// 在轨部分最多卖 orbital.metrics.sellableFlops（= 回传带宽 ÷ BACKHAUL_BITS_PER_FLOP，带宽按 Starlink 网络算，见 orbital.backhaulCapacityBps），
// 折成功率：可卖功率 = 地面有效功率 + 在轨有效功率 × sellableFlops / flops（sellableW）。按 租约 → 现货 → 服务 的顺序填可卖的部分：
// 超出时先砍服务、再砍现货、最后砍租约（租约少交付照旧按比例少收租金），砍下的转训练，置 backhaulLimited。soldFlops = 卖出的在轨
// 算力（地面先卖：卖出功率超过地面有效功率的部分 × 在轨每瓦算力，≤ sellableFlops）。阶段一不封顶：backhaulLimited = false、
// soldFlops = 0，与 M3 逐位相同。简化：回传占的那份 Starlink 容量不从用户侧扣（companies 的用户上限照旧按全网容量）。
// 默认策略的 computeAlloc 规则读的三项边际价值也在这里（spotUsdPerFlopsYear、serveUsdPerFlopsYear、trainShadowUsdPerFlopsYear）。
//
// 【深空算力（M5 I5a，W-2，设计 8.4、16）】阶段四起 brain.deepSpaceComputeW（小行星带芯片 + 戴森群计算环 + 计算层给经营的那份）进总有效功率，
// 和地面、在轨的算力一起按合同租约 → alloc 三分。每瓦算力按当代芯片能效 chips.flopsPerJ 折（就地按当代设计造，自行决定）。
// 深空算力有自己的激光链路，不占 Starlink 回传：可卖功率 = 地面 + 深空 + 在轨 × sellableFlops / flops，卖出的先算地面、再算深空、
// 最后才是在轨（soldFlops 只记在轨的那部分）。世界层只加深空算力里出租（合同 + 现货）的份额（Q-4；brain.deepSpaceLeasedFlops 按比例算）。
// 阶段 < 4 深空算力恒为 0，x + 0 逐位不变。
//
// 【租约】两份旧租约是固定合同（功率、月租、到期日），单价约 51 美元/W/年，远高于现货。每天按 usdPerMonth × 12 / 364 ×
// 实际交付比例记 earn(spacex, 'lease')。
// - 算力掉到合同功率以下时（总有效功率 < 合同合计）：所有租约按同一比例少交付、少收租金（交付比例 = 实际 / 合同），
//   开始和结束时各记一条日志。
// - 到期前 LEASE_DECISION_LEAD_DAYS 天 events 开 'leaseExpiry' 决策（makeLeaseExpiryDecision），resolveComputeDecision 处理：
//   续约 → 按当时的现货价锁定新合同；要求维持高价 → 要价 max(旧单价, 现货 × raise)，租户按概率接受（'lease' 流），
//   拒绝则到期后租约结束；收回自用 → 到期后不再续。
// - endDay 当天租约结束：选了续约（或涨价被接受）的生成一份新租约（期限 LEASE_RENEW_TERM_DAYS）；没有做过决策的按默认选项
//   （续约，按当天现货价）处理；其余结束，算力回到自己手里。
//
// 【现货租金】单价 = START 年化总成本（dataCenterTcoPerWattYear）× 稀缺加成（SPOT_SCARCITY_BASE；世界层电力封顶时再乘
// SPOT_SCARCITY_POWERCAP_FACTOR；寒冬乘 SPOT_WINTER_FACTOR）× min(1, 机群平均能效 / 当代芯片能效)（老芯片租不上价）。
//
// 【Grok 服务收入】M3 起由 markets.ts 算、由它 earn 'grokServe'（六个市场的认知四类；公式和校准见 markets.ts 的文件头）。
// 本模块只保留：算力三分的所有权和 metrics.serveFlops / trainFlops（trainFlops 给 research.ts 算 G_p）；起点校准用的纯函数
// （起点服务收入 130.9 亿 =（aiSolutionsRevenueQ3 − 3 × leaseAnthropicPerMonth）× 4，即 Q3 的 AI 解决方案收入扣掉 Anthropic
// 三个月的租金；起点服务算力；起点价格系数）和当前价格系数 servePriceFactor；compute.serve 三个字段作为镜像，由 markets 经
// recordServeMirror 每天写一次（界面、默认策略和不变量照旧读它）。

import {
  DAYS_PER_YEAR, GROK_TRAIN_SHARE_START, LEASE_DECISION_LEAD_DAYS, LEASE_RAISE_ACCEPT_MAX, LEASE_RAISE_ELASTICITY,
  LEASE_RENEW_PRICE_FACTORS, LEASE_RENEW_TERM_DAYS, PRICE_FACTOR_PER_OOM_BEHIND,
  SPOT_MARKET_SHARE_OF_WORLD_AI_POWER, SPOT_SCARCITY_BASE, SPOT_SCARCITY_POWERCAP_FACTOR, SPOT_WINTER_FACTOR,
  TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR,
} from '../data/balance';
import { W_PER_GW } from '../data/priors';
import { START } from '../data/start2027';
import { formatGameDate, isoToDay } from './calendar';
import { earn } from './economy';
import { isWinter, logEvent } from './events';
import { uniform } from './random';
import { stepMarketSnapshot } from './markets';
import { releasedBehindOOM } from './research';
import { deepSpaceComputeW, deepSpaceFlops } from './brain';
import type { ActionResult, ComputeAction } from './actions';
import type { Decision, DecisionDraft } from './events';
import type { GameState, InitContext } from './state';

export interface Lease {
  /** 'l1'、'l2'…… */
  id: string;
  tenant: string;
  /** 合同占用的有效功率，W。 */
  powerW: number;
  /** 月租，美元/月。 */
  usdPerMonth: number;
  startDay: number;
  /** 到期日（游戏日，不含）。 */
  endDay: number;
  status: 'active' | 'expired' | 'reclaimed';
  /** 到期决策的结果：none = 还没决定（到期时按默认选项续约）；renew = 续约；lapse = 涨价被拒，到期结束；reclaim = 收回自用。 */
  decision: 'none' | 'renew' | 'lapse' | 'reclaim';
  /** decision = renew 时新合同的月租，美元/月；否则 0。 */
  renewUsdPerMonth: number;
}

export interface ComputeState {
  /** 合同租约之外的算力怎样分：现货出租 / 服务 / 训练，之和为 1。 */
  alloc: { lease: number; serve: number; train: number };
  leases: Lease[];
  nextLeaseId: number;
  /** 合同租约是否正在少交付（算力掉到合同功率以下）。 */
  leaseShortfall: boolean;
  metrics: {
    /** 总有效功率，W。 */
    totalW: number;
    totalFlops: number;
    /** 合同租约实际交付的功率，W。 */
    leasedW: number;
    /** 现货出租的功率，W。 */
    spotW: number;
    serveW: number;
    trainW: number;
    serveFlops: number;
    trainFlops: number;
  };
  /** 租金（年化，美元/年；stepCompute 写）。 */
  rent: {
    leasePerYear: number;
    spotPerYear: number;
    /** 当前现货单价，美元/W/年（已含老芯片折价）。 */
    spotUsdPerWYear: number;
    /** 现货市场最多吃下的功率，W。 */
    spotCapW: number;
  };
  /** Grok 服务收入的镜像：M3 起由 markets.stepMarkets 经 recordServeMirror 每天写一次，本模块不再算。 */
  serve: {
    /** 当前服务收入（认知四类合计），美元/年。 */
    revenuePerYear: number;
    /** 市场收入上限（认知四类需求合计：玩家这个价位、这个能力最多能卖的收入），美元/年（不变量：revenue ≤ cap）。 */
    marketCapPerYear: number;
    /** 服务算力能挣的钱（不考虑需求上限），美元/年。 */
    capacityPerYear: number;
  };
  /** （M4-F）租约、现货、服务是否被回传带宽封顶（超出可卖功率的部分转了训练）；阶段一恒为 false。 */
  backhaulLimited: boolean;
  /** （M4-F）实际卖出（租约 + 现货 + 服务）的在轨算力，FLOP/s（地面先卖，≤ orbital.metrics.sellableFlops）；阶段一为 0。 */
  soldFlops: number;
}

// ============================================================================
// 起点校准（全部由 START 推出）
// ============================================================================

/** 起点的 Grok 服务收入，美元/年 =（Q3 AI 解决方案收入 − 3 个月 Anthropic 租金）× 4。 */
export function serveRevenueStartPerYear(): number {
  const X = START.spacex;
  return (X.aiSolutionsRevenueQ3.value - 3 * X.leaseAnthropicPerMonth.value) * 4;
}

/** 起点两份租约的年租金，美元/年。 */
export function leaseRevenueStartPerYear(): number {
  const X = START.spacex;
  return (X.leaseAnthropicPerMonth.value + X.leaseGooglePerMonth.value) * 12;
}

/** 起点的服务算力，FLOP/s =（总算力 − 出租）×（1 − 开局训练份额）× H100 能效。 */
export function serveFlopsStart(): number {
  const X = START.spacex;
  const own = X.computePower.value * (1 - X.leasedComputeShare.value);
  return own * (1 - GROK_TRAIN_SHARE_START) * START.engineering.chipEfficiencyH100.value;
}

/** 起点的价格系数（落后 grokGapToFrontier 个量级）。 */
export function priceFactorStart(): number {
  return Math.pow(PRICE_FACTOR_PER_OOM_BEHIND, START.spacex.grokGapToFrontier.value);
}

export function initCompute(_ctx: InitContext): ComputeState {
  const X = START.spacex;
  const leasedW = X.leasedComputeShare.value * X.computePower.value;
  const a = X.leaseAnthropicPerMonth.value, g = X.leaseGooglePerMonth.value;
  // 【缺口】START 只有合计占用约三成；两家各占多少按租金比例拆（设计决定）。
  const leases: Lease[] = [
    { id: 'l1', tenant: 'Anthropic', powerW: (leasedW * a) / (a + g), usdPerMonth: a, startDay: 0, endDay: isoToDay(X.leaseAnthropicEnd.value), status: 'active', decision: 'none', renewUsdPerMonth: 0 },
    { id: 'l2', tenant: 'Google', powerW: (leasedW * g) / (a + g), usdPerMonth: g, startDay: isoToDay(X.leaseGoogleStart.value), endDay: isoToDay(X.leaseGoogleEnd.value), status: 'active', decision: 'none', renewUsdPerMonth: 0 },
  ];
  return {
    // 起点：合同之外的算力没有现货出租，其余按 GROK_TRAIN_SHARE_START 分给训练和服务。
    alloc: { lease: 0, serve: 1 - GROK_TRAIN_SHARE_START, train: GROK_TRAIN_SHARE_START },
    leases,
    nextLeaseId: 3,
    leaseShortfall: false,
    metrics: { totalW: 0, totalFlops: 0, leasedW: 0, spotW: 0, serveW: 0, trainW: 0, serveFlops: 0, trainFlops: 0 },
    rent: { leasePerYear: 0, spotPerYear: 0, spotUsdPerWYear: 0, spotCapW: 0 },
    serve: { revenuePerYear: 0, marketCapPerYear: 0, capacityPerYear: 0 },
    backhaulLimited: false,
    soldFlops: 0,
  };
}

// ============================================================================
// 纯查询
// ============================================================================

/** 活跃租约合计占用（合同功率），W。 */
export function activeLeasedW(c: ComputeState): number {
  let w = 0;
  for (let i = 0; i < c.leases.length; i++) if (c.leases[i].status === 'active') w += c.leases[i].powerW;
  return w;
}

/** 现货市场最多能吃下的玩家算力，W（全球 AI 用电读季度市场快照）。 */
export function spotCapW(s: GameState): number {
  return SPOT_MARKET_SHARE_OF_WORLD_AI_POWER * s.markets.snapshot.aiPowerGW * W_PER_GW;
}

/** 当代芯片的现货单价（不含老芯片折价），美元/W/年（电力封顶读季度市场快照）。 */
export function spotBaseUsdPerWYear(s: GameState): number {
  let k = SPOT_SCARCITY_BASE;
  if (s.markets.snapshot.powerCapBinds) k *= SPOT_SCARCITY_POWERCAP_FACTOR;
  if (isWinter(s)) k *= SPOT_WINTER_FACTOR;
  return START.world.dataCenterTcoPerWattYear.value * k;
}

/** 玩家机群的现货单价（按机群平均能效相对当代芯片折价），美元/W/年。 */
export function spotUsdPerWYear(s: GameState): number {
  const m = s.compute.metrics;
  const fpj = m.totalW > 0 ? m.totalFlops / m.totalW : 0;
  const cur = s.chips.flopsPerJ;
  const rel = cur > 0 ? fpj / cur : 1;
  return spotBaseUsdPerWYear(s) * (rel < 1 ? rel : 1);
}

/** 当前的服务价格系数（相对起点 pf0 之前的绝对值）。markets.ts 的服务定价用。 */
export function servePriceFactor(s: GameState): number {
  return Math.pow(PRICE_FACTOR_PER_OOM_BEHIND, releasedBehindOOM(s));
}

/**
 * （M4-F）回传带宽允许卖出（租约 + 现货 + 服务）的总功率，W = 地面全部有效功率 + 在轨有效功率 × sellableFlops / flops。
 * 阶段一不封顶（Infinity）；在轨算力全部可卖时 = 总有效功率。
 */
export function sellableW(s: GameState): number {
  if (s.phase.current < 2) return Infinity;
  const g = s.ground.metrics, o = s.orbital.metrics;
  return g.effectiveW + (o.sellableFlops < o.flops ? o.effectiveW * (o.sellableFlops / o.flops) : o.effectiveW) + deepSpaceComputeW(s);
}

/** （M4-F）现货出租每 FLOP/s 的年收入，美元/(FLOP/s)/年 = 现货单价（含老芯片折价）÷ 机群平均每瓦算力；没有算力时 0。 */
export function spotUsdPerFlopsYear(s: GameState): number {
  const m = s.compute.metrics;
  return m.totalFlops > 0 ? (spotUsdPerWYear(s) * m.totalW) / m.totalFlops : 0;
}

/** （M4-F）服务每 FLOP/s 的年收入，美元/(FLOP/s)/年 = 服务能力（不考虑需求）÷ 服务算力（markets 写的镜像）；没有服务算力时 0。 */
export function serveUsdPerFlopsYear(s: GameState): number {
  const c = s.compute;
  return c.metrics.serveFlops > 0 ? c.serve.capacityPerYear / c.metrics.serveFlops : 0;
}

/**
 * （M4-F）训练的影子价（设计 5.8 的 v_train），美元/(FLOP/s)/年
 * = TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR × (开局芯片能效 / 当代芯片能效 chips.flopsPerJ)。
 * M4 修复 G1（R-32）去掉了 × (1 + 落后前沿的量级)：服务价已经乘了 0.5^落后，追回 δ 个量级多挣的 ≈ 现在的服务收入 × δ·ln2，
 * 落后越多越少，影子价不该反过来随落后变大。修前 Grok 落后 2.88 个量级时默认策略把 73% 的算力投训练，越投越追不上。
 */
export function trainShadowUsdPerFlopsYear(s: GameState): number {
  const cur = s.chips.flopsPerJ;
  const deflate = cur > 0 ? START.engineering.chipEfficiencyH100.value / cur : 1;
  return TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR * deflate;
}

/**
 * 写 Grok 服务收入的镜像（compute.serve 的改写接口；只由 markets.stepMarkets 每天调一次）。
 * revenue = 认知四类收入合计，marketCap = 四类需求合计，capacity = 服务算力能挣的钱（不考虑需求），都是美元/年。
 */
export function recordServeMirror(s: GameState, revenuePerYear: number, marketCapPerYear: number, capacityPerYear: number): void {
  const sv = s.compute.serve;
  sv.revenuePerYear = revenuePerYear;
  sv.marketCapPerYear = marketCapPerYear;
  sv.capacityPerYear = capacityPerYear;
}

/** splitCompute 的结果（W）。 */
export interface ComputeSplit {
  /** 合同租约占用（回传封顶砍过以后的值）。 */
  leasedW: number;
  spotW: number;
  serveW: number;
  trainW: number;
  /** 现货出租超出市场容量、回流给服务与训练的功率（回传封顶之前）。 */
  overflowW: number;
  /** 回传带宽封顶砍下、转去训练的功率（已从 leasedW / spotW / serveW 里扣掉）；没封顶为 0。 */
  cutW: number;
  limited: boolean;
}

/** summarizeCompute 每天复用的结果对象（热路径不分配）；只在 summarizeCompute 里读写。 */
const SUMMARY_SPLIT: ComputeSplit = { leasedW: 0, spotW: 0, serveW: 0, trainW: 0, overflowW: 0, cutW: 0, limited: false };

export function newComputeSplit(): ComputeSplit {
  return { leasedW: 0, spotW: 0, serveW: 0, trainW: 0, overflowW: 0, cutW: 0, limited: false };
}

/**
 * 算力三分（模拟层 summarizeCompute 与界面预览 selectors.previewComputeAlloc 共用，G7 抽出）：合同租约先占（不超过总量），
 * 剩下的按 alloc 分给现货、服务、训练，现货超出市场容量的部分按 serve : train 回流；阶段 ≥ 2 再按回传带宽封顶
 * （可卖功率按 租约 → 现货 → 服务 填，先砍服务、再砍现货、最后砍租约，砍下的转训练）。
 * 结果写进 out 并返回它（不分配内存）。totalW、contractedW、capW 由调用方给：模拟层用现算的值，预览用现有读数。
 */
export function splitCompute(
  s: GameState, totalW: number, contractedW: number, al: { lease: number; serve: number; train: number }, capW: number, out: ComputeSplit,
): ComputeSplit {
  let leased = totalW < contractedW ? totalW : contractedW;
  const rest = totalW - leased;
  const spotWant = rest * al.lease;
  let spotW = spotWant < capW ? spotWant : capW;
  const overflow = spotWant - spotW;
  const st = al.serve + al.train;
  let serveW = rest * al.serve + (st > 0 ? (overflow * al.serve) / st : 0);
  let trainW = Math.max(0, rest - spotW - serveW);
  // M4-F：回传带宽封顶（阶段 ≥ 2）。可卖功率按 租约 → 现货 → 服务 填，填不下的转训练。
  let limited = false, cut = 0;
  if (s.phase.current >= 2) {
    const g = s.ground.metrics, o = s.orbital.metrics;
    if (o.sellableFlops < o.flops) {
      let over = leased + spotW + serveW - (g.effectiveW + o.effectiveW * (o.sellableFlops / o.flops) + deepSpaceComputeW(s));
      if (over > 0) {
        limited = true;
        const cutServe = over < serveW ? over : serveW; serveW -= cutServe; over -= cutServe;
        const cutSpot = over < spotW ? over : spotW; spotW -= cutSpot; over -= cutSpot;
        const cutLease = over < leased ? over : leased; leased -= cutLease;
        cut = cutServe + cutSpot + cutLease;
        trainW += cut;
      }
    }
  }
  out.leasedW = leased; out.spotW = spotW; out.serveW = serveW; out.trainW = trainW;
  out.overflowW = overflow; out.cutW = cut; out.limited = limited;
  return out;
}

/**
 * 重算 metrics（不分配内存）：总量来自 ground 与 orbital；合同租约先占（不超过总量），剩下的按 alloc 分给现货、服务、训练，
 * 现货超出市场容量的部分按 serve : train 回流。阶段 ≥ 2 再按回传带宽封顶（M4-F，见文件头）。
 */
export function summarizeCompute(s: GameState): void {
  const c = s.compute, m = c.metrics;
  const deepW = deepSpaceComputeW(s);
  let totalW = s.ground.metrics.effectiveW + s.orbital.metrics.effectiveW;
  let totalFlops = s.ground.metrics.flops + s.orbital.metrics.flops;
  if (deepW > 0) { totalW += deepW; totalFlops += deepSpaceFlops(s, deepW); }   // M5 I5a（W-2）：阶段 < 4 不进这一支，逐位不变
  const cap = spotCapW(s);
  const sp = splitCompute(s, totalW, activeLeasedW(c), c.alloc, cap, SUMMARY_SPLIT);
  let soldFlops = 0;
  if (s.phase.current >= 2) {
    const g = s.ground.metrics, o = s.orbital.metrics;
    const orbSoldW = sp.leasedW + sp.spotW + sp.serveW - g.effectiveW - deepW; // 地面先卖，再卖深空（不占回传）
    if (orbSoldW > 0 && o.effectiveW > 0) {
      const f = orbSoldW * (o.flops / o.effectiveW);
      soldFlops = f < o.sellableFlops ? f : o.sellableFlops;
    }
  }
  const fpj = totalW > 0 ? totalFlops / totalW : 0;
  m.totalW = totalW; m.totalFlops = totalFlops; m.leasedW = sp.leasedW; m.spotW = sp.spotW; m.serveW = sp.serveW; m.trainW = sp.trainW;
  m.serveFlops = sp.serveW * fpj; m.trainFlops = sp.trainW * fpj;
  c.rent.spotCapW = cap;
  c.backhaulLimited = sp.limited; c.soldFlops = soldFlops;
}

// ============================================================================
// 每日步进与行动
// ============================================================================

function yi(usd: number): string {
  return `${(usd / 1e8).toFixed(1)} 亿美元`;
}

/** 租约到期（偶发，允许分配）。 */
function expireLease(s: GameState, l: Lease): void {
  const c = s.compute;
  const oldYear = l.usdPerMonth * 12;
  let renewMonthly = 0;
  if (l.decision === 'renew') renewMonthly = l.renewUsdPerMonth;
  else if (l.decision === 'none') renewMonthly = (l.powerW * spotBaseUsdPerWYear(s) * LEASE_RENEW_PRICE_FACTORS.renew) / 12;
  l.status = l.decision === 'reclaim' ? 'reclaimed' : 'expired';
  if (renewMonthly > 0) {
    c.leases.push({
      id: `l${c.nextLeaseId++}`, tenant: l.tenant, powerW: l.powerW, usdPerMonth: renewMonthly,
      startDay: s.day, endDay: s.day + LEASE_RENEW_TERM_DAYS, status: 'active', decision: 'none', renewUsdPerMonth: 0,
    });
    const tone = renewMonthly * 12 >= oldYear ? 'good' : 'bad';
    logEvent(s, 'lease', `${l.tenant} 的租约到期续签：年租金从 ${yi(oldYear)} 变为 ${yi(renewMonthly * 12)}，新合同到 ${formatGameDate(s.day + LEASE_RENEW_TERM_DAYS)}`, tone);
  } else {
    logEvent(s, 'lease', `${l.tenant} 的租约结束：每年少收 ${yi(oldYear)} 租金，${((l.powerW) / 1e9).toFixed(2)} GW 算力回到自己手里`, 'bad');
  }
}

/** 每日算力分配、租金（tick 顺序 8）。服务收入在紧随其后的 markets.stepMarkets（8b）。 */
export function stepCompute(s: GameState): void {
  const c = s.compute;
  stepMarketSnapshot(s);   // M4-M：季度最后一天更新季度市场快照（见文件头）

  // ---- 租约到期
  for (let i = 0; i < c.leases.length; i++) {
    const l = c.leases[i];
    if (l.status === 'active' && s.day >= l.endDay) expireLease(s, l);
  }

  summarizeCompute(s);
  const m = c.metrics;

  // ---- 合同租金（按实际交付比例）
  const contracted = activeLeasedW(c);
  const frac = contracted > 0 ? m.leasedW / contracted : 1;
  let leaseYear = 0;
  for (let i = 0; i < c.leases.length; i++) if (c.leases[i].status === 'active') leaseYear += c.leases[i].usdPerMonth * 12;
  leaseYear *= frac;
  const short = contracted > 0 && frac < 1 - 1e-9;
  if (short !== c.leaseShortfall) {
    c.leaseShortfall = short;
    if (short) logEvent(s, 'lease', `${c.backhaulLimited ? '回传带宽' : '算力'}不够交付租约：合同 ${(contracted / 1e9).toFixed(2)} GW，只能交付 ${(m.leasedW / 1e9).toFixed(2)} GW，租金按比例少收`, 'bad');
    else logEvent(s, 'lease', '算力恢复，租约重新足额交付', 'good');
  }

  // ---- 现货租金
  const spotPrice = spotUsdPerWYear(s);
  const spotYear = m.spotW * spotPrice;

  c.rent.leasePerYear = leaseYear; c.rent.spotPerYear = spotYear; c.rent.spotUsdPerWYear = spotPrice;

  earn(s, 'spacex', (leaseYear + spotYear) / DAYS_PER_YEAR, 'lease');
}

export function handleComputeAction(s: GameState, a: ComputeAction): ActionResult {
  const sum = a.lease + a.serve + a.train;
  if (Math.abs(sum - 1) > 1e-6) return { ok: false, code: 'invalid', message: '现货出租、服务、训练三项之和必须是 100%' };
  s.compute.alloc = { lease: a.lease, serve: a.serve, train: a.train };
  return { ok: true };
}

/** “要求维持高价”的要价（美元/W/年）和租户接受的概率。 */
export function leaseRaiseTerms(s: GameState, l: Lease): { askUsdPerWYear: number; acceptP: number } {
  const spot = spotBaseUsdPerWYear(s);
  const old = l.powerW > 0 ? (l.usdPerMonth * 12) / l.powerW : 0;
  const fair = spot * LEASE_RENEW_PRICE_FACTORS.raise;
  const ask = old > fair ? old : fair;
  const p = ask > 0 ? Math.pow(fair / ask, LEASE_RAISE_ELASTICITY) : 0;
  return { askUsdPerWYear: ask, acceptP: p < LEASE_RAISE_ACCEPT_MAX ? p : LEASE_RAISE_ACCEPT_MAX };
}

/**
 * 租约到期的决策草稿（events.ts 在到期前 LEASE_DECISION_LEAD_DAYS 调用，再交给 events.openDecision）。
 * 选项：按现货价续约（默认，稳妥）、要求维持高价（租户可能拒绝）、收回自用。ref 是租约 id。
 */
export function makeLeaseExpiryDecision(s: GameState, lease: Lease): DecisionDraft {
  const gw = lease.powerW / 1e9;
  const oldYear = lease.usdPerMonth * 12;
  const oldUnit = lease.powerW > 0 ? oldYear / lease.powerW : 0;
  const spot = spotBaseUsdPerWYear(s) * LEASE_RENEW_PRICE_FACTORS.renew;
  const renewYear = spot * lease.powerW;
  const { askUsdPerWYear, acceptP } = leaseRaiseTerms(s, lease);
  const drop = oldYear > 0 ? Math.round((1 - renewYear / oldYear) * 100) : 0;
  const daysLeft = Math.max(0, lease.endDay - s.day);
  return {
    kind: 'leaseExpiry',
    title: `${lease.tenant} 的算力租约 ${Math.round(daysLeft / 30)} 个月后到期`,
    body: `这份租约占用 ${gw.toFixed(2)} GW，月租 ${yi(lease.usdPerMonth)}，年租金 ${yi(oldYear)}（约 ${oldUnit.toFixed(0)} 美元/W/年）。`
      + `现在的现货价约 ${spot.toFixed(1)} 美元/W/年，按现货价续约，年租金降到 ${yi(renewYear)}${drop > 0 ? `，少 ${drop}%` : ''}。`
      + `租约 ${formatGameDate(lease.endDay)} 到期，到期前照旧收租。`,
    options: [
      { id: 'renew', label: '按现货价续约', detail: `新合同年租金 ${yi(renewYear)}，锁定 ${Math.round(LEASE_RENEW_TERM_DAYS / DAYS_PER_YEAR)} 年；收入确定，但比现在少 ${yi(Math.max(0, oldYear - renewYear))}/年。` },
      { id: 'raise', label: '要求维持高价', detail: `按 ${askUsdPerWYear.toFixed(0)} 美元/W/年要价（年租金 ${yi(askUsdPerWYear * lease.powerW)}），租户大约有 ${Math.round(acceptP * 100)}% 的可能接受；拒绝的话租约到期就结束，现货市场吃不下这么多算力。` },
      { id: 'reclaim', label: '收回自用', detail: `到期后 ${gw.toFixed(2)} GW 回来做训练或服务，帮 Grok 追前沿；每年少收 ${yi(oldYear)} 租金。` },
    ],
    defaultOptionId: 'renew',
    ref: lease.id,
  };
}

/** 'leaseExpiry' 决策的处理（续约 / 要求维持高价 / 收回自用）。租约不在或已结束时不做事（决策照常关闭）。 */
export function resolveComputeDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  let l: Lease | null = null;
  for (const x of s.compute.leases) if (x.id === d.ref) l = x;
  if (l === null || l.status !== 'active') return { ok: true };
  switch (optionId) {
    case 'renew': {
      l.decision = 'renew';
      l.renewUsdPerMonth = (spotBaseUsdPerWYear(s) * LEASE_RENEW_PRICE_FACTORS.renew * l.powerW) / 12;
      logEvent(s, 'lease', `与 ${l.tenant} 按现货价续约：到期后年租金 ${yi(l.renewUsdPerMonth * 12)}`, 'info');
      return { ok: true };
    }
    case 'raise': {
      const { askUsdPerWYear, acceptP } = leaseRaiseTerms(s, l);
      if (uniform(s.rng, 'lease') < acceptP) {
        l.decision = 'renew';
        l.renewUsdPerMonth = (askUsdPerWYear * l.powerW) / 12;
        logEvent(s, 'lease', `${l.tenant} 接受了高价续约：到期后年租金 ${yi(l.renewUsdPerMonth * 12)}`, 'good');
      } else {
        l.decision = 'lapse';
        l.renewUsdPerMonth = 0;
        logEvent(s, 'lease', `${l.tenant} 拒绝了 ${askUsdPerWYear.toFixed(0)} 美元/W/年的要价，租约 ${formatGameDate(l.endDay)} 到期后结束，每年少收 ${yi(l.usdPerMonth * 12)}`, 'bad');
      }
      return { ok: true };
    }
    case 'reclaim': {
      l.decision = 'reclaim';
      l.renewUsdPerMonth = 0;
      logEvent(s, 'lease', `决定收回 ${l.tenant} 租用的 ${(l.powerW / 1e9).toFixed(2)} GW：${formatGameDate(l.endDay)} 到期后转自用`, 'info');
      return { ok: true };
    }
    default:
      return { ok: false, code: 'invalid', message: '没有这个选项' };
  }
}

/** 租约到期决策应在哪天弹出（events 排程用的参考；events 也可以自己算）。 */
export function leaseDecisionDay(l: Lease): number {
  return l.endDay - LEASE_DECISION_LEAD_DAYS;
}
