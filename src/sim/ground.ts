// ground.ts — 地面数据中心、并网排队、储能配自建电源。
//
// 【所有权】切片 state.ground。
// 读：projects.completedToday（groundDataCenter 完工 → 新机房进入并网排队或直接用自建电源；selfPower 完工 → 给指定
// 机房加自建电源），chips（调 chips.takeChips 装芯片）。
//
// 【M2 应有的行为】（实现者：ground 包）
// - 新机房建成后：powerSource = 'grid' 时进入并网排队，排队时长从 'grid' 随机流抽（中位 START.world.gridQueueMedianYears，
//   90% 区间 × GRID_QUEUE_SPREAD），到期 gridW = 申请功率；'self' 时用自建电源，不排队（PLAN：储能让数据中心不等并网）。
//   排队时长是隐藏的；公开的是“中位 5 年以上”的区间。
// - 装芯片：每天对 powerW > chipW 的机房调 takeChips('ground', …)，新装芯片的能效取 chips.inventoryFlopsPerJ，
//   机房能效按瓦数加权平均。
// - 每个机房的有效功率 = min(供电, 芯片)；算力 = 有效功率 × 能效（siteEffectiveW / siteFlops，已实现）。
//   地面没有散热约束（冷却在造价里）。
// - metrics 每天汇总；压力 pressure（电力）：demand = 已装和在途的芯片功率 + 排队中的申请，supply = 已接通的供电。
// - 地面电力卡口：世界层 reading.powerCapBinds 为真时，新排队的时长拉长（游戏性系数放 balance），算力租金上涨（compute）。

import { START } from '../data/start2027';
import { makePressure, type Pressure } from './ids';
import type { GameState, InitContext } from './state';

export interface GroundSite {
  /** 'g1'、'g2'…… */
  id: string;
  label: string;
  status: 'queued' | 'online';
  /** 已装芯片的额定功率，W。 */
  chipW: number;
  /** 已装芯片的平均能效，FLOP/J。 */
  flopsPerJ: number;
  /** 已接通的电网功率，W。 */
  gridW: number;
  /** 自建电源（含储能）功率，W。 */
  selfPowerW: number;
  /** 排队中的并网申请，W。 */
  queuedGridW: number;
  /** 【隐藏】并网接通日；不排队为 null。 */
  gridReadyDay: number | null;
  /** 来自哪个项目；开局已有的机房为 null。 */
  projectId: string | null;
}

export interface GroundState {
  sites: GroundSite[];
  nextId: number;
  /** 每天汇总（stepGround 写）。 */
  metrics: {
    /** 接通的供电合计，W。 */
    powerW: number;
    /** 已装芯片合计，W。 */
    chipW: number;
    /** 有效功率合计 Σ min(供电, 芯片)，W。 */
    effectiveW: number;
    /** 算力合计，FLOP/s。 */
    flops: number;
    /** 排队中的并网申请合计，W。 */
    queuedW: number;
  };
  /** 电力压力（W）。 */
  pressure: Pressure;
}

export function initGround(_ctx: InitContext): GroundState {
  const w = START.spacex.computePower.value;
  const site: GroundSite = {
    id: 'g1', label: 'Colossus', status: 'online',
    chipW: w, flopsPerJ: START.engineering.chipEfficiencyH100.value,
    gridW: w, selfPowerW: 0, queuedGridW: 0, gridReadyDay: null, projectId: null,
  };
  const g: GroundState = {
    sites: [site], nextId: 2,
    metrics: { powerW: 0, chipW: 0, effectiveW: 0, flops: 0, queuedW: 0 },
    pressure: makePressure(),
  };
  summarizeGround(g);
  return g;
}

// ============================================================================
// 纯查询
// ============================================================================

/** 机房的有效功率 = min(供电, 芯片)，W。 */
export function siteEffectiveW(x: GroundSite): number {
  const p = x.gridW + x.selfPowerW;
  return p < x.chipW ? p : x.chipW;
}

/** 机房算力，FLOP/s。 */
export function siteFlops(x: GroundSite): number {
  return siteEffectiveW(x) * x.flopsPerJ;
}

/** 重算 metrics（不分配内存）。 */
export function summarizeGround(g: GroundState): void {
  let pw = 0, cw = 0, ew = 0, fl = 0, qw = 0;
  for (let i = 0; i < g.sites.length; i++) {
    const x = g.sites[i];
    pw += x.gridW + x.selfPowerW; cw += x.chipW; qw += x.queuedGridW;
    const e = siteEffectiveW(x);
    ew += e; fl += e * x.flopsPerJ;
  }
  const m = g.metrics;
  m.powerW = pw; m.chipW = cw; m.effectiveW = ew; m.flops = fl; m.queuedW = qw;
}

// ============================================================================
// 每日步进
// ============================================================================

/** 【STUB】每日地面机房（tick 顺序 5）。现在只重算 metrics。M2 应做的见文件头。 */
export function stepGround(s: GameState): void {
  summarizeGround(s.ground);
}
