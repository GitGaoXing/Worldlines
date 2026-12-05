// companies.ts — 经营单元（汽车与储能、Starlink、Optimus、Neuralink、Boring）的日常经营与治理（合并、薪酬档）。
//
// 【所有权】切片 state.companies。发射（launch.ts）、芯片/Terafab（chips.ts）、Grok（research.ts、compute.ts）
// 各有自己的切片；本模块不碰它们。
//
// 【M2 应有的行为】（实现者：companies 包）
// - 每日经营：四条现金流里的三条在这里（Starlink 订阅 = 用户 × ARPU；汽车与储能 = 交付 × 单价 + 储能；
//   Robotaxi = 车队 × 每车年收入），调 economy.earn；经营成本调 economy.trySpend(…, 'opex')。
//   起点年营收要对上 START（Tesla revenueAnnual / freeCashFlowAnnual；SpaceX revenueAnnualized 扣掉 Starlink、
//   租金和 Grok 服务后的余额记为 launchServices + otherRevenue）。
// - 增长：Starlink 用户、Cybercab 产量、Optimus 产量按 setUnitTarget 设定的目标爬坡（不超过产能，扩产走项目）。
// - 薪酬方案 12 档（compPlanTiersUnlocked）：市值和经营目标达到时解锁，adjustCredibility 加分，记日志。
// - 合并（开局决策 'merger'）：选“合并”进入审查期（MERGER_REVIEW_DAYS，用 'events' 流抽），期间
//   isMergerReview(s) 为真（economy 禁止增发和并购）；审查期满调 economy.mergePools，status = 'merged'。
//   选“不合并”保留两个资金池，关联交易受限（economy 处理）。
// - 人手压力 labour：M2 只做占位（Optimus 和员工的供需，M4 才真正绑定）。

import { NEURALINK_START_LEVEL } from '../data/balance';
import { START } from '../data/start2027';
import { makePressure, type Pressure } from './ids';
import { logEvent, type Decision, type DecisionDraft } from './events';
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
  };
  optimus: {
    /** 年产，台/年。 */
    perYear: number;
    /** 存量，台。 */
    stock: number;
  };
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
  };
  /** 各单元的扩张目标（setUnitTarget），单位同对应字段；null = 维持。 */
  targets: { starlinkSubscribers: number | null; cybercabPerYear: number | null; optimusPerYear: number | null };
  governance: {
    merger: { status: MergerStatus; decidedDay: number | null; /** 【隐藏】审查期结束日。 */ reviewEndDay: number | null };
    compTiersUnlocked: number;
  };
  /** 人手压力（人年/年）。M2 占位。 */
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
    starlink: { subscribers: X.starlinkSubscribers.value, arpuUsdPerMonth: X.starlinkArpu.value, satellites: X.starlinkOperating.value },
    optimus: { perYear: T.optimusProduction.value, stock: 0 },
    neuralink: { implants: START.neuralink.implants.value, bandwidthBitS: START.neuralink.bandwidth.value, level: NEURALINK_START_LEVEL },
    boring: { tunnelingMPerWeek: START.boring.tunnelingSpeed.value, tunnelM: START.boring.vegasLoopLength.value },
    targets: { starlinkSubscribers: null, cybercabPerYear: null, optimusPerYear: null },
    governance: { merger: { status: 'undecided', decidedDay: null, reviewEndDay: null }, compTiersUnlocked: T.compPlanTiersUnlocked.value },
    labour: makePressure(),
  };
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
      { id: 'merge', label: '启动合并', detail: '进入审查期；期满后资金池打通。' },
      { id: 'decline', label: '暂不合并', detail: '两家各自融资；跨公司调钱受关联交易额度限制。' },
    ],
    defaultOptionId: 'decline',
    ref: null,
  };
}

/**
 * 处理 companies 归属的决策（目前只有 'merger'）。
 * 【部分 STUB】记下选择和日期、写日志；审查期抽样、期满并池由实现者在 stepCompanies 里完成。
 */
export function resolveCompanyDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  if (d.kind !== 'merger') return { ok: false, code: 'invalid', message: '这个决策不归公司模块处理' };
  const m = s.companies.governance.merger;
  m.decidedDay = s.day;
  if (optionId === 'merge') {
    m.status = 'review';
    logEvent(s, 'decision', '启动 Tesla 与 SpaceX 合并，进入审查期', 'info');
  } else {
    m.status = 'declined';
    logEvent(s, 'decision', '暂不合并：两家公司各自融资', 'info');
  }
  return { ok: true };
}

// ============================================================================
// 每日步进与行动
// ============================================================================

/** 【STUB】每日经营（tick 顺序 2）。M2 应做的见文件头。现在什么都不做。 */
export function stepCompanies(_s: GameState): void {
  // 实现者：收入、成本、增长、薪酬档、合并审查期。
}

/** 设定扩张目标。校验数值，写入 targets（爬坡由 stepCompanies 实现）。 */
export function handleCompanyAction(s: GameState, a: CompanyAction): ActionResult {
  const key = a.target === 'starlink' ? 'starlinkSubscribers' : a.target === 'cybercab' ? 'cybercabPerYear' : 'optimusPerYear';
  s.companies.targets[key] = a.value;
  return { ok: true };
}
