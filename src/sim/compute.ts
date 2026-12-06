// compute.ts — 算力合计与分配（合同租约 / 现货出租 / 跑服务 / 训练）、租约、Grok 服务收入。
//
// 【所有权】切片 state.compute。读：ground.metrics、orbital.metrics、grok（服务价格按已发布版本落后前沿的量级打折）、
// world.reading / world.state（认知类实现份额、世界产出、电力封顶、能效）、chips.flopsPerJ、events.isWinter。随机流：'lease'（要求维持高价时租户是否接受）。
//
// 【分配】总有效功率 = ground.metrics.effectiveW + orbital.metrics.effectiveW。合同租约先占（不超过总量）；
// 剩下的按 alloc 的三个份额分：alloc.lease = 现货出租、alloc.serve = 跑 Grok 服务、alloc.train = 训练（之和为 1；键名沿用
// actions.setComputeAllocation）。现货出租最多租出 SPOT_MARKET_SHARE_OF_WORLD_AI_POWER × 全球 AI 用电，超出的部分按
// serve : train 的比例回流（两者都为 0 时全部回流到训练）。
// 能效按总算力 / 总功率的平均值折算。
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
// 【Grok 服务收入】起点校准到年化 130.9 亿 =（aiSolutionsRevenueQ3 − 3 × leaseAnthropicPerMonth）× 4（Q3 的 AI 解决方案收入里
// 扣掉 Anthropic 三个月的租金；Google 的租约 Q3 还没开始）。价格系数 pf = PRICE_FACTOR_PER_OOM_BEHIND^(已发布版本落后前沿的量级)。
//   服务能力收入 = 服务算力（FLOP/s）× 起点每 FLOP 年收入 × 10^(−world.state.eff) × pf / pf0
//     （每 FLOP 的价格随当代芯片能效下降：一瓦当代芯片挣的钱不变，老芯片挣得少）
//   市场上限 marketCapPerYear = 起点收入 × SERVE_DEMAND_HEADROOM_START × (aCog / 起点 aCog) × e^(world.lnY) × pf / pf0
//     （随认知类工作的已实现份额和世界产出增长；离前沿越近越高）
//   实际收入 revenuePerYear = min(市场上限, 服务能力收入) —— 不变量 revenue ≤ cap 由构造保证。
// - metrics.trainFlops 给 research.ts 算 G_p。
//
// 【M3 交接】服务收入（上面这一段和 compute.serve、earn 'grokServe'）由 markets.ts（实现包 A）接管：本模块保留算力三分的所有权和
// metrics.serveFlops，交接方式见 markets.ts 的文件头。交接之前这里的逻辑不动。

import {
  DAYS_PER_YEAR, GROK_TRAIN_SHARE_START, LEASE_DECISION_LEAD_DAYS, LEASE_RAISE_ACCEPT_MAX, LEASE_RAISE_ELASTICITY,
  LEASE_RENEW_PRICE_FACTORS, LEASE_RENEW_TERM_DAYS, PRICE_FACTOR_PER_OOM_BEHIND, SERVE_DEMAND_HEADROOM_START,
  SPOT_MARKET_SHARE_OF_WORLD_AI_POWER, SPOT_SCARCITY_BASE, SPOT_SCARCITY_POWERCAP_FACTOR, SPOT_WINTER_FACTOR,
} from '../data/balance';
import { startCogShare, W_PER_GW } from '../data/priors';
import { START } from '../data/start2027';
import { formatGameDate, isoToDay } from './calendar';
import { earn } from './economy';
import { isWinter, logEvent } from './events';
import { uniform } from './random';
import { releasedBehindOOM } from './research';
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
  serve: {
    /** 当前服务收入，美元/年。 */
    revenuePerYear: number;
    /** 市场收入上限，美元/年（不变量：revenue ≤ cap）。 */
    marketCapPerYear: number;
    /** 服务算力能挣的钱（不考虑需求上限），美元/年。 */
    capacityPerYear: number;
  };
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

const SERVE_REV0 = serveRevenueStartPerYear();
/** 起点每 FLOP/s 的年收入，美元/(FLOP/s·年)。 */
const USD_PER_FLOPS_YEAR0 = SERVE_REV0 / serveFlopsStart();
const PF0 = priceFactorStart();
const ACOG0 = startCogShare();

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

/** 现货市场最多能吃下的玩家算力，W。 */
export function spotCapW(s: GameState): number {
  return SPOT_MARKET_SHARE_OF_WORLD_AI_POWER * s.world.reading.aiPowerGW * W_PER_GW;
}

/** 当代芯片的现货单价（不含老芯片折价），美元/W/年。 */
export function spotBaseUsdPerWYear(s: GameState): number {
  let k = SPOT_SCARCITY_BASE;
  if (s.world.reading.powerCapBinds) k *= SPOT_SCARCITY_POWERCAP_FACTOR;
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

/** 当前的服务价格系数（相对起点 pf0 之前的绝对值）。 */
export function servePriceFactor(s: GameState): number {
  return Math.pow(PRICE_FACTOR_PER_OOM_BEHIND, releasedBehindOOM(s));
}

/**
 * 重算 metrics（不分配内存）：总量来自 ground 与 orbital；合同租约先占（不超过总量），剩下的按 alloc 分给现货、服务、训练，
 * 现货超出市场容量的部分按 serve : train 回流。
 */
export function summarizeCompute(s: GameState): void {
  const c = s.compute, m = c.metrics;
  const totalW = s.ground.metrics.effectiveW + s.orbital.metrics.effectiveW;
  const totalFlops = s.ground.metrics.flops + s.orbital.metrics.flops;
  const contracted = activeLeasedW(c);
  const leased = totalW < contracted ? totalW : contracted;
  const rest = totalW - leased;
  const al = c.alloc;
  const spotWant = rest * al.lease;
  const cap = spotCapW(s);
  const spotW = spotWant < cap ? spotWant : cap;
  const overflow = spotWant - spotW;
  const st = al.serve + al.train;
  const serveW = rest * al.serve + (st > 0 ? (overflow * al.serve) / st : 0);
  const trainW = Math.max(0, rest - spotW - serveW);
  const fpj = totalW > 0 ? totalFlops / totalW : 0;
  m.totalW = totalW; m.totalFlops = totalFlops; m.leasedW = leased; m.spotW = spotW; m.serveW = serveW; m.trainW = trainW;
  m.serveFlops = serveW * fpj; m.trainFlops = trainW * fpj;
  c.rent.spotCapW = cap;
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

/** 每日算力分配、租金、服务收入（tick 顺序 8）。 */
export function stepCompute(s: GameState): void {
  const c = s.compute;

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
    if (short) logEvent(s, 'lease', `算力不够交付租约：合同 ${(contracted / 1e9).toFixed(2)} GW，只能交付 ${(m.leasedW / 1e9).toFixed(2)} GW，租金按比例少收`, 'bad');
    else logEvent(s, 'lease', '算力恢复，租约重新足额交付', 'good');
  }

  // ---- 现货租金
  const spotPrice = spotUsdPerWYear(s);
  const spotYear = m.spotW * spotPrice;

  // ---- Grok 服务
  const pfRel = servePriceFactor(s) / PF0;
  const capacity = m.serveFlops * USD_PER_FLOPS_YEAR0 * Math.pow(10, -s.world.state.eff) * pfRel;
  const market = SERVE_REV0 * SERVE_DEMAND_HEADROOM_START * (s.world.reading.aCog / ACOG0) * Math.exp(s.world.state.lnY) * pfRel;
  const revenue = capacity < market ? capacity : market;

  c.rent.leasePerYear = leaseYear; c.rent.spotPerYear = spotYear; c.rent.spotUsdPerWYear = spotPrice;
  c.serve.capacityPerYear = capacity; c.serve.marketCapPerYear = market; c.serve.revenuePerYear = revenue;

  earn(s, 'spacex', (leaseYear + spotYear) / DAYS_PER_YEAR, 'lease');
  earn(s, 'spacex', revenue / DAYS_PER_YEAR, 'grokServe');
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
