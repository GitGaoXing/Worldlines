// text.ts — 深空页签的文字与小格式化（纯函数，不读状态；测试直接调）。
// 只写公开量的说法：一轮的结束日是隐藏的，这里没有任何“还剩几天”，只有“已走几天”和公开后验给的区间。

import { DAYS_PER_YEAR } from '../../../data/balance';
import type { DeepSpaceConstraint } from '../../../sim/bottleneck';
import type { FrontierWarningView } from '../../../sim/selectors';
import { formatNumber, formatSci, formatSigned } from '../../format';
import { formatDays, formatMetric } from '../units';

/** 质量：1.2 万吨 / 3.4e19 kg（吨数在中文数量单位之内，更大的用科学计数）。 */
export function formatMass(kg: number): string {
  if (!Number.isFinite(kg)) return '—';
  if (kg < 1e4) return `${formatNumber(kg)} kg`;
  if (kg < 1e18) return formatMetric(kg, 'kg');
  return `${formatSci(kg)} kg`;
}

/** 面积，m²。 */
export function formatArea(m2: number): string {
  return m2 < 1e6 ? `${formatNumber(m2)} m²` : `${formatSci(m2)} m²`;
}

/** 天数区间：“120–260 天”（两端取整；长了写成年）。 */
export function formatDaySpan(lo: number, hi: number): string {
  const a = Math.round(lo), b = Math.round(hi);
  if (b < 2 * DAYS_PER_YEAR) return `${a}–${b} 天`;
  return `${formatDays(lo)}–${formatDays(hi)}`;
}

/**
 * 后验卡里“这一轮”的一句话（设计 17）：只有已走的天数（公开）和后验预测的 80% 区间，不含结束日。
 * 例：第 3 轮：已 140 天；后验预测 80% 在 120–260 天。
 */
export function cycleSentence(n: number, elapsedDays: number, lo80Days: number, hi80Days: number): string {
  return `第 ${n} 轮：已 ${Math.max(0, Math.round(elapsedDays))} 天；后验预测 80% 在 ${formatDaySpan(lo80Days, hi80Days)}`;
}

/** 已走的天数与区间的关系（只提示位置，不外推结束时间）。 */
export function cycleProgressNote(elapsedDays: number, lo80Days: number, hi80Days: number): string {
  if (elapsedDays < lo80Days) return '还没到区间的下沿：这一轮大概率还要一阵。';
  if (elapsedDays <= hi80Days) return '已进入区间：随时可能完成。';
  return '已经超出区间的上沿：比多数情况慢，这是一轮随机波动的上尾。';
}

/** 一轮的用时在一个区间条上的位置（0–1）：条的范围取 [0, 区间上沿的 1.25 倍]。 */
export function elapsedMarkerPos(elapsedDays: number, hi80Days: number): number {
  const top = hi80Days * 1.25;
  return top > 0 ? Math.min(1, Math.max(0, elapsedDays / top)) : 0;
}

/** 区间在条上的左右端（0–1），与 elapsedMarkerPos 同一个比例。 */
export function intervalBarSpan(lo80Days: number, hi80Days: number): { left: number; right: number } {
  const top = hi80Days * 1.25;
  return top > 0 ? { left: Math.min(1, lo80Days / top), right: Math.min(1, hi80Days / top) } : { left: 0, right: 0 };
}

export const VERIFY_NAMES: readonly string[] = ['不验证', '抽检', '全检'];
export const VERIFY_DETAILS: readonly string[] = [
  '最快，缺陷积累得最快。',
  '一轮慢约 10%，缺陷少一些。',
  '一轮慢约 30%，缺陷最少；隔离复检期间固定全检。',
];

export const AUTONOMY_NAMES: readonly string[] = ['不委托', '建议后执行', '常规自主', '完全自主'];

/** 深空瓶颈八种：一句说明与建议（状态栏、页签栏只用短标签，这里是页签里的解释）。 */
export const BOTTLENECK_HELP: Readonly<Record<DeepSpaceConstraint, string>> = {
  transit: '在途：种子、拖船或运回内侧的薄膜还在路上；新址的第一轮也要先铺开。',
  power: '缺电：2.7 AU 光照弱，舰队停摆或这一轮的电力修正最大。多铺薄膜、从内侧送电。',
  vitamins: '缺配套：地球配套库存不够，舰队停在“等配套”。配套要提前一整段航程下单。',
  fab: '芯片厂：太空功率够了，门槛在等微型 Terafab 建成、或连续不进口的天数。',
  coordination: '协调：自主档、验证档的修正，或碰撞损失过了警戒线，是现在最大的那一项。',
  heat: '散热：芯片的散热倍数最大，层温和舰队规模会推高它。',
  matter: '物质：水星可采的质量快用完了，枯竭倍数在拖慢每一轮。考虑第二物质来源。',
  replication: '复制：已知的修正都很小，真的在等倍增时间——没什么可调的，等后验收窄。',
};

/**
 * 瓶颈说明按阶段取：'fab' 在阶段四是“门槛在等芯片厂与自给”，在阶段六是“芯片厂规模”（bottleneck.ts：计算层材料要舰队的产品来造，
 * 这一轮的修正主要来自自主档与验证档的开销，散热、物质都还不是最大的一项）。
 */
export function bottleneckHelp(key: DeepSpaceConstraint, phase: number): string {
  if (key === 'fab' && phase >= 6) return '芯片厂规模：计算层要舰队的产品来造，这一轮最大的修正来自自主档与验证档的开销（散热、物质还不是最大的一项）。'
    + '委托档越高一轮越快，但看不住的风险也越大。';
  return BOTTLENECK_HELP[key];
}

export const BELT_WAIT_NAMES = { none: '运转中', vitamins: '等配套', power: '缺电' } as const;
export const DEFECT_ALARM_NAMES = { none: '没有警报', open: '警报：等你处理', ignored: '已选择不管' } as const;
export const TREATY_NAMES = { unasked: '还没有提出', open: '等你答复', signed: '已签约', refused: '已拒签' } as const;
export const STORM_NAMES = { stow: '收拢', ride: '硬扛' } as const;
export const OUTCRY_NAMES = { unasked: '还没有舆论', open: '等你答复', conceded: '接受了观察员', pushed: '硬推' } as const;
export const COLLISION_ALARM_NAMES = { none: '没有警报', open: '警报：等你处理', quiet: '已选择接受' } as const;
export const SWARM_WAIT_NAMES = { none: '运转中', phase: '等阶段五', reorder: '停投重排中', matter: '物质不够' } as const;
export const MATTER_SOURCE_NAMES = { mars: '火星', venus: '金星' } as const;

/** 舰队的一行：质量、缺陷份额、已完成轮数。 */
export function fleetLine(fleetKg: number, pendingKg: number, cyclesDone: number): string {
  return `工厂 ${formatMass(fleetKg)}${pendingKg > 0 ? `（另有 ${formatMass(pendingKg)} 等着开轮）` : ''} · 已完成 ${cyclesDone} 轮`;
}

// ---------------------------------------------------------------------------
// 前沿预警（W-21）：差距拆成算力与软件两部分
// ---------------------------------------------------------------------------

export interface FrontierWarningText {
  computeText: string;
  softwareText: string;
  streakText: string;
  /** 软件差距 ≥ 0 时说明“加研究预算”帮不上，要补的是算力；否则说两头都要补。 */
  advice: string;
}

/** 预警正文里补的数：算力、软件各差几个量级，连续落后几个季度、还剩几个季度，以及对症的建议。 */
export function frontierWarningText(v: FrontierWarningView): FrontierWarningText {
  const side = (x: number): string => `${formatSigned(x)} 个量级（${x < 0 ? '落后' : '领先'}）`;
  const advice = v.softwareOk
    ? '软件效率已经不落后：差距全在算力上，“加研究预算”帮不上。要补的是训练算力——把出租的算力收回来训练，或多建算力。'
    : v.computeGapOOM >= 0
      ? '算力不落后，差距在软件效率上：“加研究预算”对症。'
      : '算力和软件两头都落后：收回出租的算力能补算力，加研究预算能补软件。';
  return {
    computeText: side(v.computeGapOOM),
    softwareText: side(v.softwareGapOOM),
    streakText: `连续 ${v.streakQ} 个季度落后 ${v.leadOOM} 个量级以上；再 ${v.quartersLeft} 个季度（共 ${v.quartersToSidekick} 个）你的集团就成了前沿的承包商。`,
    advice,
  };
}
