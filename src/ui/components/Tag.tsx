// Tag.tsx — 证据等级标签。字母永远显示，颜色只是第二编码；full 时附上等级名称。

import type { ComponentChildren } from 'preact';
import type { Tier } from '../charts/types';

export const TIER_NAMES: Record<Tier, string> = {
  A: '实测数据',
  B: '趋势外推',
  C: '模型判断',
  D: '推测',
};

export const TIER_NOTES: Record<Tier, string> = {
  A: '公开数据直接量出来的数',
  B: '把多年趋势往前延，前提是趋势不断',
  C: '文献里只有区间、没有共识，推演对它抽样',
  D: '只有物理上界可依，只能当量级估计',
};

interface TagProps {
  tier: Tier;
  /** 显示等级名称（“A 实测数据”），否则只显示字母。 */
  full?: boolean;
}

export function Tag({ tier, full }: TagProps) {
  return (
    <span class={`tag tag--tier tag--${tier.toLowerCase()}`} title={`证据等级 ${tier}：${TIER_NAMES[tier]}`}>
      <span class="tag__letter" aria-hidden="true">{tier}</span>
      {full ? <span class="tag__name">{TIER_NAMES[tier]}</span> : <span class="sr-only">证据等级 {tier}，{TIER_NAMES[tier]}</span>}
    </span>
  );
}

/** 普通文字标签（状态、类别）。tone 决定颜色；文字本身必须能独立说明含义。 */
export function Chip({ tone = 'neutral', children }: { tone?: 'neutral' | 'accent' | 'warn' | 'cog' | 'phys'; children: ComponentChildren }) {
  return <span class={`chip chip--${tone}`}>{children}</span>;
}
