// compute.ts — 算力合计与三分（出租 / 跑服务 / 训练）、租约、Grok 服务收入。
//
// 【所有权】切片 state.compute。读：ground.metrics、orbital.metrics、grok（服务价格按落后量级打折）、world.reading。
//
// 【M2 应有的行为】（实现者：compute 包）
// - 合计：总有效功率 = ground.metrics.effectiveW + orbital.metrics.effectiveW；总算力同理（已实现于 summarizeCompute）。
// - 出租：活跃租约占用固定功率 powerW（合同），每天按 usdPerMonth × 12 / 364 调 earn(spacex, 'lease')；租约到期
//   （endDay）前 LEASE_DECISION_LEAD_DAYS 由 events 开 'leaseExpiry' 决策，本模块的 resolveComputeDecision 处理：
//   续约（LEASE_RENEW_PRICE_FACTORS.renew）、涨价（raise，租户可能拒绝，用 'market' 流）、收回自用。
//   世界层 reading.powerCapBinds 为真时新租约价格上涨；投资寒冬（events.isWinter）时下跌。
// - 剩余算力按 alloc.serve : alloc.train 分给服务和训练（alloc.lease 是“愿意出租的上限”，影响新租约）。
// - 服务收入：M2 用一个简单市场：收入上限 = 世界层认知类已实现份额 × START 世界产出 × 劳动报酬占比 × 价格折扣
//   （PRICE_FACTOR_PER_OOM_BEHIND ^ 落后量级），实际收入 = min(上限 × 玩家份额, serve 算力 × 每 FLOP 价格)。
//   不变量：serve.revenuePerYear ≤ serve.marketCapPerYear。M3 换成六个市场（markets 切片），接口不变。
// - metrics.trainFlops 给 research.ts 算 G_p。

import { GROK_TRAIN_SHARE_START } from '../data/balance';
import { START } from '../data/start2027';
import { isoToDay } from './calendar';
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
}

export interface ComputeState {
  /** 三分份额，之和为 1。lease 是愿意出租的上限份额；serve、train 分剩下的。 */
  alloc: { lease: number; serve: number; train: number };
  leases: Lease[];
  nextLeaseId: number;
  metrics: {
    /** 总有效功率，W。 */
    totalW: number;
    totalFlops: number;
    leasedW: number;
    serveW: number;
    trainW: number;
    serveFlops: number;
    trainFlops: number;
  };
  serve: {
    /** 当前服务收入，美元/年。 */
    revenuePerYear: number;
    /** 市场收入上限，美元/年（不变量：revenue ≤ cap）。 */
    marketCapPerYear: number;
  };
}

export function initCompute(_ctx: InitContext): ComputeState {
  const X = START.spacex;
  const leasedW = X.leasedComputeShare.value * X.computePower.value;
  const a = X.leaseAnthropicPerMonth.value, g = X.leaseGooglePerMonth.value;
  // 【缺口】START 只有合计占用约三成；两家各占多少按租金比例拆（设计决定）。
  const leases: Lease[] = [
    { id: 'l1', tenant: 'Anthropic', powerW: (leasedW * a) / (a + g), usdPerMonth: a, startDay: 0, endDay: isoToDay(X.leaseAnthropicEnd.value), status: 'active' },
    { id: 'l2', tenant: 'Google', powerW: (leasedW * g) / (a + g), usdPerMonth: g, startDay: isoToDay(X.leaseGoogleStart.value), endDay: isoToDay(X.leaseGoogleEnd.value), status: 'active' },
  ];
  const own = 1 - X.leasedComputeShare.value;
  return {
    alloc: { lease: X.leasedComputeShare.value, serve: own * (1 - GROK_TRAIN_SHARE_START), train: own * GROK_TRAIN_SHARE_START },
    leases,
    nextLeaseId: 3,
    metrics: { totalW: 0, totalFlops: 0, leasedW: 0, serveW: 0, trainW: 0, serveFlops: 0, trainFlops: 0 },
    serve: { revenuePerYear: 0, marketCapPerYear: 0 },
  };
}

// ============================================================================
// 纯查询
// ============================================================================

/** 活跃租约合计占用，W。 */
export function activeLeasedW(c: ComputeState): number {
  let w = 0;
  for (let i = 0; i < c.leases.length; i++) if (c.leases[i].status === 'active') w += c.leases[i].powerW;
  return w;
}

/**
 * 重算 metrics（不分配内存）：总量来自 ground 与 orbital；租约先占（不超过总量），剩下按 serve : train 分。
 * 能效按总算力 / 总功率的平均值折算。
 */
export function summarizeCompute(s: GameState): void {
  const c = s.compute, m = c.metrics;
  const totalW = s.ground.metrics.effectiveW + s.orbital.metrics.effectiveW;
  const totalFlops = s.ground.metrics.flops + s.orbital.metrics.flops;
  const leased = Math.min(totalW, activeLeasedW(c));
  const rest = totalW - leased;
  const st = c.alloc.serve + c.alloc.train;
  const serveW = st > 0 ? (rest * c.alloc.serve) / st : 0;
  const trainW = rest - serveW;
  const fpj = totalW > 0 ? totalFlops / totalW : 0;
  m.totalW = totalW; m.totalFlops = totalFlops; m.leasedW = leased; m.serveW = serveW; m.trainW = trainW;
  m.serveFlops = serveW * fpj; m.trainFlops = trainW * fpj;
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 【STUB】每日算力分配、租金、服务收入（tick 顺序 8）。现在只重算 metrics。M2 应做的见文件头。 */
export function stepCompute(s: GameState): void {
  summarizeCompute(s);
}

export function handleComputeAction(s: GameState, a: ComputeAction): ActionResult {
  const sum = a.lease + a.serve + a.train;
  if (Math.abs(sum - 1) > 1e-6) return { ok: false, code: 'invalid', message: '出租、服务、训练三项之和必须是 100%' };
  s.compute.alloc = { lease: a.lease, serve: a.serve, train: a.train };
  return { ok: true };
}

/**
 * 【STUB】租约到期的决策草稿（events.ts 在到期前 LEASE_DECISION_LEAD_DAYS 调用，再交给 events.openDecision）。
 * 实现者：选项是续约、涨价（租户可能拒绝）、收回自用；ref 是租约 id；body 里写这份租约的月租和占用功率。
 */
export function makeLeaseExpiryDecision(_s: GameState, lease: Lease): DecisionDraft {
  return {
    kind: 'leaseExpiry',
    title: `${lease.tenant} 的算力租约即将到期`,
    body: '租约到期后，这部分算力可以续租，也可以收回自用。',
    options: [
      { id: 'renew', label: '续约', detail: '按现在的市场价续租。' },
      { id: 'reclaim', label: '收回自用', detail: '算力回到自己手里，租金停止。' },
    ],
    defaultOptionId: 'renew',
    ref: lease.id,
  };
}

/** 【STUB】'leaseExpiry' 决策的处理（续约 / 涨价 / 收回自用）。 */
export function resolveComputeDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}
