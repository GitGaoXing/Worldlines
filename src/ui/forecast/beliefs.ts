// beliefs.ts — “我的信念”：把滑杆的取值变成一张改过的先验表，交给 sampleEnsemble。纯函数，没有 DOM。
//
// 规则：
// - 改过的表与 PRIORS 键相同、顺序相同、种类相同，所以每条世界线消耗的随机数个数不变，随机数流不变：
//   没改的参数逐条取值相同，改了的参数在同一个随机数上换算，世界线前后可以一一对照。
// - 只开放“改中心、不改宽度”的种类：对数正态改中位（5%、95% 分位按同一倍数平移），正态改均值（分位按同一差值平移，
//   夹紧边界不变），伯努利开关改概率。撞墙情景（switchUniform）命中时多消耗一个随机数，改概率会让随机数流错位，所以不开放。
// - 滑杆范围就是默认先验的 90% 区间（概率是 0–100%）。所有名称、单位、证据等级都从 PRIORS 读。

import type { PriorSpec } from '../../data/priors';

/**
 * 滑杆候选参数，按敏感度排序（2,000 条、种子 20270101、推到 2100 年时，各参数对 AR、COG50、ASI、PHYS50
 * 四个里程碑秩相关绝对值的最大值）。v1.5 重算（v 中位 1.2、认知四类按 Bass 部署）：v 0.66、τ 0.62、g_S0 0.34、
 * （a_R0 0.30、撞墙 0.23 不能做滑杆：均匀分布与开关型均匀）、γ_rob 0.25、θ 0.24（COG50；对 COG90 是 0.25）、Δ_ROB 0.23、T_ind 0.22、
 * Δ_AGI 0.19、α_X 0.16、α_L 0.16、σ_R 0.15。θ 排第五，进了五个滑杆，Δ_ROB 退到第六（两者只差 0.01）。
 * v1.4 是 v 0.64、τ 0.43、g_S0 0.33、γ_rob 0.24、Δ_ROB 0.22、Δ_AGI 0.20、T_ind 0.18、α_X、α_L 0.13、σ_R 0.09。
 * v1.3.1 是 H_AR 0.68、τ 0.44、g_S0 0.34、κ 0.31、T_ind 0.28、σ_R 0.25、α_L 0.22。
 * 先验表里没有的键（例如改名之后）自动略过，不足时由当前推演的敏感度排名补齐。
 */
export const BELIEF_CANDIDATES: readonly string[] = ['v', 'tauDep', 'gS0', 'gRob', 'depTheta', 'dROB', 'Tind', 'dAGI', 'aX', 'aL', 'sigR'];
/** 连续参数滑杆的个数。 */
export const BELIEF_SLIDER_COUNT = 5;
/** 滑杆的格数（范围等分）。 */
const SLIDER_STEPS = 100;

export type BeliefKind = 'logCenter' | 'linearCenter' | 'probability';

export interface BeliefSpec {
  key: string;
  label: string;
  unit: string;
  tier: PriorSpec['tier'];
  kind: BeliefKind;
  /** 默认值（中位、均值或概率），自然单位。 */
  defaultValue: number;
  /** 滑杆范围，自然单位。 */
  min: number;
  max: number;
  /** 滑杆在“滑杆空间”里的值：对数类是 log10。 */
  toSlider: (v: number) => number;
  fromSlider: (s: number) => number;
  sliderMin: number;
  sliderMax: number;
  sliderStep: number;
}

/** 这个先验能不能做成滑杆，能的话给出规格。 */
export function beliefSpecFor(p: PriorSpec): BeliefSpec | null {
  const base = { key: p.key as string, label: p.label, unit: p.unit, tier: p.tier };
  switch (p.kind) {
    case 'lognormal': {
      const lo = Math.log10(p.p5), hi = Math.log10(p.p95);
      return {
        ...base, kind: 'logCenter', defaultValue: p.median, min: p.p5, max: p.p95,
        toSlider: Math.log10, fromSlider: (s) => Math.pow(10, s), sliderMin: lo, sliderMax: hi, sliderStep: (hi - lo) / SLIDER_STEPS,
      };
    }
    case 'normal':
      return {
        ...base, kind: 'linearCenter', defaultValue: p.mean, min: p.p5, max: p.p95,
        toSlider: (v) => v, fromSlider: (s) => s, sliderMin: p.p5, sliderMax: p.p95, sliderStep: (p.p95 - p.p5) / SLIDER_STEPS,
      };
    case 'bernoulli':
      return {
        ...base, kind: 'probability', defaultValue: p.prob, min: 0, max: 1,
        toSlider: (v) => v, fromSlider: (s) => s, sliderMin: 0, sliderMax: 1, sliderStep: 0.01,
      };
    default:
      return null;
  }
}

/**
 * 选滑杆：先按候选表，再用敏感度排名补齐（ranking 是参数键，按重要性降序），最多 count 个连续参数；
 * 再加上全部伯努利情景开关。
 */
export function chooseBeliefs(priors: readonly PriorSpec[], ranking: readonly string[] = [], count = BELIEF_SLIDER_COUNT): BeliefSpec[] {
  const byKey = new Map(priors.map((p) => [p.key as string, p]));
  const out: BeliefSpec[] = [];
  const seen = new Set<string>();
  for (const k of [...BELIEF_CANDIDATES, ...ranking]) {
    if (out.length >= count) break;
    if (seen.has(k)) continue;
    seen.add(k);
    const p = byKey.get(k);
    if (!p || p.tier === null) continue;
    const s = beliefSpecFor(p);
    if (s && s.kind !== 'probability') out.push(s);
  }
  for (const p of priors) {
    if (p.kind !== 'bernoulli') continue;
    const s = beliefSpecFor(p);
    if (s) out.push(s);
  }
  return out;
}

/** 信念：参数键 → 选定的中心值或概率（自然单位）。没写的键用默认。 */
export type Beliefs = Record<string, number>;

/** 把信念套到先验表上：键、顺序、种类都不变。认不出的键或不合法的值忽略。 */
export function applyBeliefs(priors: readonly PriorSpec[], beliefs: Beliefs): PriorSpec[] {
  return priors.map((p): PriorSpec => {
    const v = beliefs[p.key as string];
    if (v === undefined || !Number.isFinite(v)) return p;
    switch (p.kind) {
      case 'lognormal': {
        if (!(v > 0)) return p;
        const f = v / p.median;
        return { ...p, median: v, p5: p.p5 * f, p95: p.p95 * f };
      }
      case 'normal': {
        const d = v - p.mean;
        return { ...p, mean: v, p5: p.p5 + d, p95: p.p95 + d };
      }
      case 'bernoulli':
        return { ...p, prob: Math.min(1, Math.max(0, v)) };
      default:
        return p;
    }
  });
}

/** 只留下与默认不同、且属于给定滑杆的信念（存储与“已改动”判断用）。 */
export function cleanBeliefs(beliefs: Beliefs, specs: readonly BeliefSpec[]): Beliefs {
  const out: Beliefs = {};
  for (const s of specs) {
    const v = beliefs[s.key];
    if (v === undefined || !Number.isFinite(v)) continue;
    const c = Math.min(s.max, Math.max(s.min, v));
    if (Math.abs(s.toSlider(c) - s.toSlider(s.defaultValue)) > s.sliderStep / 2) out[s.key] = c;
  }
  return out;
}

/** 信念的稳定字符串（缓存键）。 */
export function beliefsKey(beliefs: Beliefs): string {
  return Object.keys(beliefs).sort().map((k) => `${k}=${beliefs[k].toPrecision(6)}`).join(',');
}
