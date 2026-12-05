// invariants.ts — 不变量检查（PLAN「校准、平衡与测试」）。tick 在 ctx.checkInvariants 为真时每天调用；测试默认打开。
//
//   1. 算力 ≤ min(发电, 散热, 芯片) × 每瓦算力：在轨每个批次、地面每个机房都检查。
//   2. 资金和质量不为负、都是有限数。
//   3. 质量守恒：造好的 = 待发射 + 入轨 + 发射损失；入轨 = 在轨 + 退化移除。
//   4. 市场收入不超过市场上限。
//   5. 日历：世界层周数 = floor(day / 7)；信誉在 0–100；阶段在 1–6。
// 违反时抛 InvariantError（消息说明哪一条、数值多少）。

import { CREDIBILITY_MAX, CREDIBILITY_MIN, DAYS_PER_WEEK } from '../data/balance';
import { POOL_IDS, ENTITY_IDS } from './ids';
import { manifestKg, specEffectiveW } from './orbital';
import { siteEffectiveW } from './ground';
import type { GameState } from './state';

export class InvariantError extends Error {
  constructor(message: string) { super(`不变量被破坏：${message}`); this.name = 'InvariantError'; }
}

/** 相对容差（浮点累加误差）。 */
const REL_TOL = 1e-9;

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= REL_TOL * Math.max(1, Math.abs(a), Math.abs(b));
}

function nonNeg(name: string, x: number): void {
  if (!Number.isFinite(x) || x < 0) throw new InvariantError(`${name} = ${x}`);
}

export function checkInvariants(s: GameState): void {
  // 2. 资金
  for (const p of POOL_IDS) nonNeg(`现金池 ${p}`, s.finance.pools[p]);
  for (const e of ENTITY_IDS) nonNeg(`${e} 债务`, s.finance.entities[e].debtUsd);
  if (s.finance.merged && (s.finance.pools.tesla !== 0 || s.finance.pools.spacex !== 0)) throw new InvariantError('合并后 Tesla/SpaceX 现金池应为 0');

  // 1 + 2. 地面
  for (const x of s.ground.sites) {
    nonNeg(`机房 ${x.id} 芯片`, x.chipW); nonNeg(`机房 ${x.id} 电网`, x.gridW); nonNeg(`机房 ${x.id} 自建电源`, x.selfPowerW);
    const cap = Math.min(x.gridW + x.selfPowerW, x.chipW);
    if (siteEffectiveW(x) > cap * (1 + REL_TOL)) throw new InvariantError(`机房 ${x.id} 有效功率超过 min(供电, 芯片)`);
  }
  const gm = s.ground.metrics;
  if (gm.flops > gm.effectiveW * maxSiteEff(s) * (1 + REL_TOL) + 1e-6) throw new InvariantError('地面算力超过有效功率 × 能效');

  // 1 + 2. 在轨
  let effSum = 0, massSum = 0;
  for (const k of s.orbital.cohorts) {
    const x = k.spec;
    nonNeg(`批次 ${k.id} 数量`, k.count);
    for (const v of [x.massKg, x.panelKg, x.radiatorKg, x.computeKg, x.busKg, x.powerW, x.heatW, x.chipW, x.flopsPerJ]) nonNeg(`批次 ${k.id} 规格`, v);
    const e = specEffectiveW(x);
    if (e > Math.min(x.powerW, x.heatW, x.chipW) * (1 + REL_TOL)) throw new InvariantError(`批次 ${k.id} 有效功率超过 min(发电, 散热, 芯片)`);
    effSum += k.count * e; massSum += k.count * x.massKg;
  }
  const om = s.orbital.metrics;
  if (om.effectiveW > Math.min(om.powerW, om.heatW, om.chipW) * (1 + REL_TOL) + 1e-6) throw new InvariantError('在轨有效功率超过 min(发电, 散热, 芯片)');
  if (!near(om.effectiveW, effSum) && s.day > 0) throw new InvariantError(`在轨 metrics 与批次不一致：${om.effectiveW} vs ${effSum}`);

  // 3. 质量守恒
  const L = s.launch.cum;
  nonNeg('入轨质量', L.deliveredKg.orbitalCompute); nonNeg('发射损失', L.lostKg.orbitalCompute);
  const mk = manifestKg(s.orbital);
  nonNeg('待发射质量', mk);
  if (!near(s.orbital.cumBuiltKg, mk + L.deliveredKg.orbitalCompute + L.lostKg.orbitalCompute)) {
    throw new InvariantError(`造星质量 ${s.orbital.cumBuiltKg} ≠ 待发射 ${mk} + 入轨 ${L.deliveredKg.orbitalCompute} + 损失 ${L.lostKg.orbitalCompute}`);
  }
  if (!near(L.deliveredKg.orbitalCompute, massSum + s.orbital.cumRemovedKg)) {
    throw new InvariantError(`入轨质量 ${L.deliveredKg.orbitalCompute} ≠ 在轨 ${massSum} + 移除 ${s.orbital.cumRemovedKg}`);
  }
  nonNeg('芯片库存', s.chips.inventoryW);

  // 4. 市场
  const sv = s.compute.serve;
  if (sv.revenuePerYear > sv.marketCapPerYear * (1 + REL_TOL) + 1e-6) throw new InvariantError(`服务收入 ${sv.revenuePerYear} 超过市场上限 ${sv.marketCapPerYear}`);

  // 5. 日历与范围
  if (!Number.isInteger(s.day) || s.day < 0) throw new InvariantError(`day = ${s.day}`);
  if (s.world.steps !== Math.floor(s.day / DAYS_PER_WEEK)) throw new InvariantError(`世界层周数 ${s.world.steps} ≠ floor(${s.day} / 7)`);
  const c = s.projects.credibility;
  if (!(c >= CREDIBILITY_MIN && c <= CREDIBILITY_MAX)) throw new InvariantError(`信誉 = ${c}`);
  if (!(s.phase.current >= 1 && s.phase.current <= 6)) throw new InvariantError(`阶段 = ${s.phase.current}`);
}

function maxSiteEff(s: GameState): number {
  let m = 0;
  for (const x of s.ground.sites) if (x.flopsPerJ > m) m = x.flopsPerJ;
  return m;
}

/**
 * 存档安全检查（测试用，较慢）：只允许 null、有限数、字符串、布尔、数组、普通对象；不允许 undefined 值、NaN、±Infinity、
 * 类实例。返回第一个问题的路径，没有问题返回 null。
 */
export function findJsonHazard(x: unknown, path = 'state'): string | null {
  if (x === null) return null;
  switch (typeof x) {
    case 'number': return Number.isFinite(x) ? null : `${path} = ${x}`;
    case 'string': case 'boolean': return null;
    case 'object': {
      if (Array.isArray(x)) {
        for (let i = 0; i < x.length; i++) { const r = findJsonHazard(x[i], `${path}[${i}]`); if (r) return r; }
        return null;
      }
      const proto = Object.getPrototypeOf(x);
      if (proto !== Object.prototype && proto !== null) return `${path} 不是普通对象`;
      for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
        if (v === undefined) return `${path}.${k} = undefined`;
        const r = findJsonHazard(v, `${path}.${k}`); if (r) return r;
      }
      return null;
    }
    default: return `${path} 的类型是 ${typeof x}`;
  }
}
