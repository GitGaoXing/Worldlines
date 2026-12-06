// ValueRow.tsx — 页签里的「名称 …… 数值」行和它的列表容器。数值用等宽数字，右对齐，不随位数抖动。
//
// 用法（第二波页签）：
//   <ValueList>
//     <ValueRow label="入轨成本" value={v.costPerKg} unit="美元/kg" />          // 按 units.formatMetric 格式化
//     <ValueRow label="发射台" text={`${v.pads} 座`} />                          // 已经格式化好的文字
//     <ValueRow label="复飞" text="已解锁" tone="good" detail="最多 3 次" />
//   </ValueList>
//   进度条用 components/Basics 的 <ProgressBar value={0.4} label="…" valueText="…" />。

import type { ComponentChildren } from 'preact';
import { formatMetric } from './units';

export interface ValueRowProps {
  label: ComponentChildren;
  /** 原始数值 + 选择器的单位字符串；与 text 二选一。 */
  value?: number;
  unit?: string;
  text?: ComponentChildren;
  /** 数值下的一行小字。 */
  detail?: ComponentChildren;
  tone?: 'default' | 'good' | 'bad' | 'warn' | 'muted';
}

export function ValueRow({ label, value, unit = '', text, detail, tone = 'default' }: ValueRowProps) {
  const shown = text ?? (value === undefined ? '—' : formatMetric(value, unit));
  return (
    <div class={`vrow vrow--${tone}`}>
      <dt class="vrow__label">{label}</dt>
      <dd class="vrow__value num">
        {shown}
        {detail && <span class="vrow__detail">{detail}</span>}
      </dd>
    </div>
  );
}

export function ValueList({ children, label }: { children: ComponentChildren; label?: string }) {
  return <dl class="vlist" aria-label={label}>{children}</dl>;
}
