// markets.ts — 六个市场：每类工作的市场上限、玩家可卖的份额、玩家的收入（PLAN「世界层怎么进入游戏」「研究怎么算」）。M3 实现包 A。
//
// 【所有权】切片 state.markets。只有本文件改写它。顺序同 priors.CATS（认知四类在前，体力两类在后）。
// 读：world.reading（aHat_j 已实现替代率、capTarget、gwpUsdPerYear 世界产出、robotProductionPerYear 等）、world.params（G_AGI、G_ROB
//     的门槛，算 c_j(G_p) 用世界层同一条式子）、grok（Grel 已发布版本、releasedBehindOOM 落后量级）、compute.metrics.serveFlops
//     （服务算力）、companies（Cybercab、Optimus 的产量，M4 才接）、START.world.worldOutput / laborShare（工资总额）。
// 写：state.markets；收入只通过 economy.earn（认知四类记 'grokServe'，SpaceX 收）。
// 随机流：无。
//
// 【公式】（PLAN；常数在 balance「M3-A」，标“初值”的由本包校准）
//   工资总额_j = 世界产出 × 劳动收入份额 × CATS[j].w                                   （美元/年）
//   上限_j     = 工资总额_j × aHat_j × 价格折扣                                         （美元/年；价格折扣 = MARKET_PRICE_SHARE_OF_WAGE
//                × PRICE_FACTOR_PER_OOM_BEHIND^落后量级，具体拆法由本包定）
//   认知四类：玩家可卖份额 = c_j(G_p)（世界层 c_j 式子按玩家已发布版本的 G 取值，低于 MARKET_SALEABLE_FLOOR 的不算）；
//            玩家收入_j = min(上限_j × 可卖份额相对世界的比例, 投到这一类的服务算力能挣的钱)。服务算力在四类之间怎么分由本包定
//            （例如按上限的比例，或给玩家一个设置）。
//   体力两类：M3 只算上限，玩家收入为 0；接口 physicalSalesCapacity(s, key) 留给 M4（Cybercab → physUnstructured，
//            Optimus → physStructured，见 balance.MARKET_PHYS_CHANNELS）。
// 【不变量】每个市场 revenuePerYear ≤ capPerYear（invariants.ts 已加检查）。
//
// 【和 compute.ts 的交接】M2 的 Grok 服务收入在 compute.stepCompute 里（compute.serve.*，earn 'grokServe'）。本包接管时：
// - compute 保留算力三分（出租 / 服务 / 训练）的所有权和 metrics.serveFlops，不再算服务收入、不再 earn('grokServe')；
// - 服务收入改由 stepMarkets 算并 earn；compute.serve 的三个字段要么删掉（存档迁移、界面跟着改），要么改成由本模块回写的镜像
//   ——本包选一种，并同步改 invariants.ts 第 4 条和 policy.ts 里读 compute.serve 的地方（租约到期的“收回自用”估值）。
// - 交接之前（地基）stepMarkets 是空操作，compute 照旧记服务收入，M2 的行为逐位不变。
//
// 【tick 位置】顺序 8b：compute 之后、research 之前（更是 economy 之前：当天的收入当天收账）。
// 【不许碰】别的切片；compute.ts 的三分逻辑（只拿 serveFlops）。

import { CATS, N_CATS } from '../data/priors';
import type { GameState, InitContext } from './state';

export interface MarketEntry {
  /** CATS[j].key。 */
  key: string;
  /** 市场上限，美元/年。 */
  capPerYear: number;
  /** 玩家可卖的份额（0–1；认知类 = c_j(G_p)；体力类 M3 为 0）。 */
  playerShare: number;
  /** 投到这一类的服务算力，FLOP/s（体力类为 0）。 */
  serveFlops: number;
  /** 玩家在这一类的收入，美元/年（≤ capPerYear）。 */
  revenuePerYear: number;
}

export interface MarketsState {
  /** 六个市场，顺序同 priors.CATS。 */
  cats: MarketEntry[];
  /** 六类收入合计，美元/年。 */
  totalRevenuePerYear: number;
}

export function initMarkets(_ctx: InitContext): MarketsState {
  const cats: MarketEntry[] = [];
  for (let j = 0; j < N_CATS; j++) cats.push({ key: CATS[j].key, capPerYear: 0, playerShare: 0, serveFlops: 0, revenuePerYear: 0 });
  return { cats, totalRevenuePerYear: 0 };
}

// ============================================================================
// 纯查询
// ============================================================================

/** 第 j 类工作的工资总额，美元/年。【桩】实现包 A 实现（世界产出 × 劳动收入份额 × CATS[j].w）。 */
export function wageBillPerYear(_s: GameState, _j: number): number {
  return 0;
}

/**
 * 体力类的销售能力（台·年能顶替的工资，美元/年）：M4 接 Cybercab / Optimus 的产量。【桩】M3 返回 0。
 * key 是 'physStructured' 或 'physUnstructured'。
 */
export function physicalSalesCapacity(_s: GameState, _key: string): number {
  return 0;
}

// ============================================================================
// 每日步进
// ============================================================================

/** 每日市场（tick 顺序 8b）。【桩】M3 实现包 A 实现；现在什么都不做（compute 照旧记服务收入）。 */
export function stepMarkets(_s: GameState): void {
  // 桩：见文件头。
}
