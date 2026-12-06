// ground.ts — 地面数据中心、并网排队、储能配自建电源。
//
// 【所有权】切片 state.ground。
// 读：projects.completedToday（groundDataCenter 完工 → 新机房进入并网排队或用自建电源；selfPower 完工 → 电源分给最缺电的
// 机房），chips（调 chips.takeChips 装芯片），markets.snapshot.powerCapBinds（M4-M：季度市场快照）。随机流：'grid'。
//
// 【M2 的行为】
// - 机房 = 一栋按 IT 功率 capacityW 建好的楼。芯片最多装到 min(capacityW, 已接通的供电)。
// - 新机房建成：powerSource = 'grid' 时进入并网排队，排队时长从 'grid' 流抽（对数正态，中位 START.world.gridQueueMedianYears，
//   90% 区间 = 中位 × GRID_QUEUE_SPREAD；世界层 reading.powerCapBinds 为真时再乘 GRID_QUEUE_POWERCAP_FACTOR），到期接通
//   gridW = 申请功率。排队时长隐藏（gridReadyDay），公开的只有“中位 5 年以上”。
//   powerSource = 'self' 时自带自建电源，不排队；但自建电源受下面的年上限限流。
// - 自建电源的年上限（燃气轮机供货与许可）：额度桶 selfPowerBudgetW 每天按 cap(day)/364 累加，最多攒一年的量，
//   cap(day) = SELF_POWER_MAX_W_PER_YEAR_START × SELF_POWER_CAP_GROWTH_PER_YEAR^(day/364)。
//   【怎样作用到项目上】立项校验归 projects，这里不改它；本模块只在建成时限流：自建电源（自供电机房自带的、或 selfPower 项目）
//   建成后先记成机房的 pendingSelfPowerW（“涡轮机在路上”），每天从额度桶里按机房顺序接通。所以钱再多，地面电力每年
//   也只能新增这么多 —— 这就是阶段一“先资金、后电力”的第二道卡口。
// - selfPower 项目完工：电源按“缺电量” = capacityW − 接通的供电 − 在路上的自建电源（排队中的电网不算）从大到小分给机房；
//   哪个机房都不缺电时进 spareSelfPowerW 储备，之后新建成的机房先从储备里拿。
// - 机房并网接通时，接通的供电 + 在路上的自建电源超过设计功率的部分退回储备（在路上的进 sparePendingSelfPowerW，
//   已接通的进 spareSelfPowerW），再按缺电量分给别的机房。所以总有 gridW + selfPowerW ≤ capacityW（不变量）。
// - 装芯片：每天对 min(capacityW, 供电) > chipW 的机房调 takeChips('ground', …)，新装芯片的能效取 chips.inventoryFlopsPerJ，
//   机房能效按瓦数加权平均。
// - 有效功率 = min(供电, 芯片)；算力 = 有效功率 × 能效（siteEffectiveW / siteFlops）。地面没有散热约束（冷却在造价里）。
// - 电力压力 pressure（W）：demand = 各机房 capacityW + 在建机房项目的规模（想要供电的 IT 负载，现有加在途）；
//   supply = 已接通的供电 + 自建电源额度桶 + 在建 selfPower 项目的规模（今年还能接上的电）。
// - 电费：有效功率超出开局值（START.computePower）的部分，每天按 START.dataCenterEnergyCostPerWattYear 记 SpaceX 的 'opex'。

import {
  DAYS_PER_YEAR, GRID_QUEUE_POWERCAP_FACTOR, GRID_QUEUE_SPREAD, SELF_POWER_CAP_GROWTH_PER_YEAR, SELF_POWER_MAX_W_PER_YEAR_START,
} from '../data/balance';
import { START } from '../data/start2027';
import { logEvent, regulatorySlowdownFactor } from './events';
import { trySpend } from './economy';
import { lognormal90 } from './random';
import { takeChips } from './chips';
import { techEffect } from './tech';
import { makePressure, type Pressure } from './ids';
import type { GameState, InitContext } from './state';

export interface GroundSite {
  /** 'g1'、'g2'…… */
  id: string;
  label: string;
  status: 'queued' | 'online';
  /** 机房的设计 IT 功率，W（芯片最多装到这么多）。 */
  capacityW: number;
  /** 已装芯片的额定功率，W。 */
  chipW: number;
  /** 已装芯片的平均能效，FLOP/J。 */
  flopsPerJ: number;
  /** 已接通的电网功率，W。 */
  gridW: number;
  /** 已接通的自建电源（含储能）功率，W。 */
  selfPowerW: number;
  /** 已建成、等涡轮机额度接通的自建电源，W。 */
  pendingSelfPowerW: number;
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
  /** 自建电源的年额度桶，W（今年还能接通多少）。 */
  selfPowerBudgetW: number;
  /** 建成了但没有机房要的自建电源，W（新机房建成时先用它）。 */
  spareSelfPowerW: number;
  /** 储备里还没接通（等涡轮机额度）的自建电源，W：机房并网后退回来的在路上的部分。分给机房时进它的 pendingSelfPowerW。 */
  sparePendingSelfPowerW: number;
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
    /** 机房设计 IT 功率合计，W。 */
    capacityW: number;
    /** 已建成、等涡轮机额度的自建电源合计，W。 */
    pendingSelfPowerW: number;
  };
  /** 电力压力（W）。 */
  pressure: Pressure;
}

/** 某天的自建电源年上限，W/年。 */
export function selfPowerCapWPerYear(day: number): number {
  return SELF_POWER_MAX_W_PER_YEAR_START * Math.pow(SELF_POWER_CAP_GROWTH_PER_YEAR, day / DAYS_PER_YEAR);
}

export function initGround(_ctx: InitContext): GroundState {
  const w = START.spacex.computePower.value;
  const site: GroundSite = {
    id: 'g1', label: 'Colossus', status: 'online', capacityW: w,
    chipW: w, flopsPerJ: START.engineering.chipEfficiencyH100.value,
    gridW: w, selfPowerW: 0, pendingSelfPowerW: 0, queuedGridW: 0, gridReadyDay: null, projectId: null,
  };
  const g: GroundState = {
    sites: [site], nextId: 2,
    // 开局额度桶是满的（一年的量）。
    selfPowerBudgetW: selfPowerCapWPerYear(0),
    spareSelfPowerW: 0,
    sparePendingSelfPowerW: 0,
    metrics: { powerW: 0, chipW: 0, effectiveW: 0, flops: 0, queuedW: 0, capacityW: 0, pendingSelfPowerW: 0 },
    pressure: makePressure(),
  };
  summarizeGround(g);
  return g;
}

// ============================================================================
// 纯查询
// ============================================================================

/** 机房接通的供电，W。 */
export function sitePowerW(x: GroundSite): number {
  return x.gridW + x.selfPowerW;
}

/** 机房的有效功率 = min(供电, 芯片)，W。 */
export function siteEffectiveW(x: GroundSite): number {
  const p = x.gridW + x.selfPowerW;
  return p < x.chipW ? p : x.chipW;
}

/** 机房算力，FLOP/s。 */
export function siteFlops(x: GroundSite): number {
  return siteEffectiveW(x) * x.flopsPerJ;
}

/** 机房缺电量 = 设计功率 − 接通的供电 − 在路上的自建电源（排队中的电网不算），W。 */
export function siteShortfallW(x: GroundSite): number {
  const d = x.capacityW - x.gridW - x.selfPowerW - x.pendingSelfPowerW;
  return d > 0 ? d : 0;
}

/** 重算 metrics（不分配内存）。 */
export function summarizeGround(g: GroundState): void {
  let pw = 0, cw = 0, ew = 0, fl = 0, qw = 0, cap = 0, pend = 0;
  for (let i = 0; i < g.sites.length; i++) {
    const x = g.sites[i];
    pw += x.gridW + x.selfPowerW; cw += x.chipW; qw += x.queuedGridW; cap += x.capacityW; pend += x.pendingSelfPowerW;
    const e = siteEffectiveW(x);
    ew += e; fl += e * x.flopsPerJ;
  }
  const m = g.metrics;
  m.powerW = pw; m.chipW = cw; m.effectiveW = ew; m.flops = fl; m.queuedW = qw; m.capacityW = cap; m.pendingSelfPowerW = pend;
}

// ============================================================================
// 完工效果（偶发，允许分配）
// ============================================================================

function fmtGW(w: number): string {
  return `${(w / 1e9).toFixed(2)} GW`;
}

/** 新机房建成。 */
function buildSite(s: GameState, projectId: string, sizeW: number, source: 'grid' | 'self'): void {
  const g = s.ground;
  const id = `g${g.nextId++}`;
  const site: GroundSite = {
    id, label: `机房 ${id}`, status: 'queued', capacityW: sizeW, chipW: 0, flopsPerJ: 0,
    gridW: 0, selfPowerW: 0, pendingSelfPowerW: 0, queuedGridW: 0, gridReadyDay: null, projectId,
  };
  // 先用储备里已接通的自建电源；并网的机房再拿储备里在路上的部分（自建电源的机房自带涡轮机，不拿它）。
  if (g.spareSelfPowerW > 0) {
    const take = Math.min(g.spareSelfPowerW, sizeW);
    site.selfPowerW += take; g.spareSelfPowerW -= take;
  }
  if (source === 'grid' && g.sparePendingSelfPowerW > 0) {
    const take = Math.min(g.sparePendingSelfPowerW, sizeW - site.selfPowerW);
    if (take > 0) { site.pendingSelfPowerW += take; g.sparePendingSelfPowerW -= take; }
  }
  if (source === 'self') {
    site.pendingSelfPowerW = Math.max(0, sizeW - site.selfPowerW);
    g.sites.push(site);
    energizePending(s);
    logEvent(s, 'ground', `${site.label} 建成（${fmtGW(sizeW)}，自建电源）：已接通 ${fmtGW(site.selfPowerW)}，其余等燃气轮机额度陆续接通`, 'good');
  } else {
    const med = START.world.gridQueueMedianYears.value;
    let years = lognormal90(s.rng, 'grid', med, med * GRID_QUEUE_SPREAD[0], med * GRID_QUEUE_SPREAD[1]) * techEffect(s, 'gridQueue');
    if (s.markets.snapshot.powerCapBinds) years *= GRID_QUEUE_POWERCAP_FACTOR;   // M4-M：电力封顶读季度市场快照
    years /= regulatorySlowdownFactor(s); // 监管减速：并网审批排队更久
    site.queuedGridW = sizeW;
    site.gridReadyDay = s.day + Math.max(1, Math.round(years * DAYS_PER_YEAR));
    g.sites.push(site);
    energizePending(s);
    logEvent(s, 'ground', `${site.label} 建成（${fmtGW(sizeW)}），进入并网排队：美国并网排队中位 ${med} 年以上${s.markets.snapshot.powerCapBinds ? '，本季度的市场数据显示全球电力建设吃紧，可能更久' : ''}。可以配自建电源先开机`, 'info');
  }
  if (site.selfPowerW > 0) site.status = 'online';
}

/** selfPower 项目建成：按缺电量从大到小分给机房（进 pendingSelfPowerW，再按额度接通）；没人缺电进储备。 */
function addSelfPower(s: GameState, sizeW: number): void {
  const g = s.ground;
  let left = sizeW;
  const got: string[] = [];
  while (left > 0) {
    let best: GroundSite | null = null, bestShort = 0;
    for (const x of g.sites) { const sh = siteShortfallW(x); if (sh > bestShort) { bestShort = sh; best = x; } }
    if (best === null) break;
    const give = Math.min(left, bestShort);
    best.pendingSelfPowerW += give; left -= give;
    got.push(`${best.label} ${fmtGW(give)}`);
  }
  if (left > 0) g.spareSelfPowerW += left;
  energizePending(s);
  const where = got.length > 0 ? `分给 ${got.join('、')}` : '';
  const spare = left > 0 ? `${where ? '；' : ''}${fmtGW(left)} 暂时没有机房要，留作储备` : '';
  logEvent(s, 'ground', `自建电源 ${fmtGW(sizeW)} 建成：${where}${spare}。燃气轮机按年额度陆续接通`, 'good');
}

/**
 * 机房并网接通后，接通的供电 + 在路上的自建电源超过设计功率的部分退回储备：先退在路上的（进 sparePendingSelfPowerW），
 * 再退已接通的（进 spareSelfPowerW）；然后把储备分给别的缺电机房（按缺电量从大到小）。返回退回的瓦数。
 */
function releaseExcessSelfPower(s: GameState, x: GroundSite): number {
  const g = s.ground;
  let excess = x.gridW + x.selfPowerW + x.pendingSelfPowerW - x.capacityW;
  if (!(excess > 0)) return 0;
  const total = excess;
  const rp = x.pendingSelfPowerW < excess ? x.pendingSelfPowerW : excess;
  x.pendingSelfPowerW -= rp; g.sparePendingSelfPowerW += rp; excess -= rp;
  const re = x.selfPowerW < excess ? x.selfPowerW : excess;
  x.selfPowerW -= re; g.spareSelfPowerW += re;
  distributeSpare(s);
  return total;
}

/** 把储备里的自建电源分给缺电的机房：已接通的直接进 selfPowerW，在路上的进 pendingSelfPowerW（不分配内存）。 */
function distributeSpare(s: GameState): void {
  const g = s.ground;
  for (let guard = 0; guard < g.sites.length && (g.spareSelfPowerW > 0 || g.sparePendingSelfPowerW > 0); guard++) {
    let best: GroundSite | null = null, bestShort = 0;
    for (let i = 0; i < g.sites.length; i++) { const sh = siteShortfallW(g.sites[i]); if (sh > bestShort) { bestShort = sh; best = g.sites[i]; } }
    if (best === null) break;
    const e = g.spareSelfPowerW < bestShort ? g.spareSelfPowerW : bestShort;
    best.selfPowerW += e; g.spareSelfPowerW -= e; bestShort -= e;
    const p = g.sparePendingSelfPowerW < bestShort ? g.sparePendingSelfPowerW : bestShort;
    best.pendingSelfPowerW += p; g.sparePendingSelfPowerW -= p;
    if (best.status === 'queued' && best.selfPowerW > 0) best.status = 'online';
  }
  energizePending(s);
}

/** 用额度桶接通在路上的自建电源（按机房顺序；不分配内存）。 */
function energizePending(s: GameState): void {
  const g = s.ground;
  for (let i = 0; i < g.sites.length && g.selfPowerBudgetW > 0; i++) {
    const x = g.sites[i];
    if (x.pendingSelfPowerW <= 0) continue;
    const e = x.pendingSelfPowerW < g.selfPowerBudgetW ? x.pendingSelfPowerW : g.selfPowerBudgetW;
    x.pendingSelfPowerW -= e; x.selfPowerW += e; g.selfPowerBudgetW -= e;
    if (x.status === 'queued' && x.selfPowerW > 0) x.status = 'online';
  }
}

// ============================================================================
// 每日步进
// ============================================================================

/** 每日地面机房（tick 顺序 5）。 */
export function stepGround(s: GameState): void {
  const g = s.ground;

  // ---- 完工效果
  const done = s.projects.completedToday;
  for (let i = 0; i < done.length; i++) {
    const list = s.projects.list;
    for (let j = 0; j < list.length; j++) {
      const p = list[j];
      if (p.id !== done[i]) continue;
      if (p.template === 'groundDataCenter') buildSite(s, p.id, p.size, p.powerSource === 'grid' ? 'grid' : 'self');
      else if (p.template === 'selfPower') addSelfPower(s, p.size);
    }
  }

  // ---- 自建电源额度：每天累加，最多一年的量；再接通在路上的电源。
  const cap = selfPowerCapWPerYear(s.day) * techEffect(s, 'selfPowerRate');
  g.selfPowerBudgetW += cap / DAYS_PER_YEAR;
  if (g.selfPowerBudgetW > cap) g.selfPowerBudgetW = cap;
  energizePending(s);

  // ---- 并网到期
  for (let i = 0; i < g.sites.length; i++) {
    const x = g.sites[i];
    if (x.gridReadyDay !== null && s.day >= x.gridReadyDay) {
      x.gridW += x.queuedGridW; x.queuedGridW = 0; x.gridReadyDay = null; x.status = 'online';
      const freed = releaseExcessSelfPower(s, x);
      logEvent(s, 'ground', `${x.label} 并网接通：电网供电 ${fmtGW(x.gridW)}${freed > 0 ? `；用不上的自建电源 ${fmtGW(freed)} 退回储备，可以分给别的缺电机房` : ''}`, 'good');
    }
  }

  // ---- 装芯片
  const fpj = s.chips.inventoryFlopsPerJ;
  for (let i = 0; i < g.sites.length; i++) {
    const x = g.sites[i];
    const pw = x.gridW + x.selfPowerW;
    const room = (pw < x.capacityW ? pw : x.capacityW) - x.chipW;
    if (room <= 0) continue;
    const got = takeChips(s, 'ground', room);
    if (got > 0) {
      x.flopsPerJ = (x.chipW * x.flopsPerJ + got * fpj) / (x.chipW + got);
      x.chipW += got;
    }
  }

  summarizeGround(g);

  // ---- 电费：开局之后新增的有效功率按 START 的每瓦年电费记经营成本（开局已有机房的运行成本含在 companies 的 AI 块里；
  //      自建电源的燃料与运维按同一个单价算；在轨算力没有这笔钱）。M4-L：SPS 送到地面、自家机房用掉的那部分（orbital 昨天收盘的
  //      sps.metrics.selfUseW，阶段三之前为 0）不再付电费。
  const extraW = g.metrics.effectiveW - START.spacex.computePower.value - s.orbital.sps.metrics.selfUseW;
  if (extraW > 0) trySpend(s, 'spacex', (extraW * START.world.dataCenterEnergyCostPerWattYear.value) / DAYS_PER_YEAR, 'opex');

  // ---- 电力压力（W）
  let demand = g.metrics.capacityW, supply = g.metrics.powerW + g.selfPowerBudgetW;
  const list = s.projects.list;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.status !== 'active') continue;
    if (p.template === 'groundDataCenter') demand += p.size;
    else if (p.template === 'selfPower') supply += p.size;
  }
  g.pressure.demand = demand;
  g.pressure.supply = supply;
}
