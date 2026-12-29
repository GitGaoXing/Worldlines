// BarList.tsx — 带符号的横条（秩相关 −1…1）。零线居中，右推迟、左提前；数值写在最右一列。

import type { BarItem } from './types';
import { ChartState } from './ChartState';
import { formatSigned } from '../format';
import { Tag } from '../components/Tag';
import { t as tr } from '../i18n/lang';

export interface BarListProps {
  items: BarItem[];
  /** 对称的取值上限，默认 1（条从 −1 到 1）。 */
  max?: number;
  /** 图的名称（读屏用）。 */
  title: string;
  /** 两端的含义，如 ['提前', '推迟']；尽量短，放在零线两侧。 */
  poleLabels?: [string, string];
  /** 图上方的一句读法。 */
  caption?: string;
  format?: (v: number) => string;
  /** 最多显示几条（按绝对值排序后截断）；默认全部。 */
  limit?: number;
  showTier?: boolean;
  loading?: boolean;
  emptyText?: string;
}

export function BarList(props: BarListProps) {
  const { items, max = 1, title, poleLabels, caption, format = formatSigned, limit, showTier, loading, emptyText } = props;
  if (loading || items.length === 0) return <ChartState loading={loading} emptyText={emptyText} height={200} />;
  const sorted = [...items].sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const shown = limit ? sorted.slice(0, limit) : sorted;

  return (
    <figure class="barlist">
      {caption && <p class="barlist__caption">{caption}</p>}
      {poleLabels && (
        <div class="barlist__poles" aria-hidden="true">
          <span />
          <span class="barlist__poles-mid">
            <span>← {poleLabels[0]}</span>
            <span>{poleLabels[1]} →</span>
          </span>
          <span />
        </div>
      )}
      <ul class="barlist__rows" aria-label={title}>
        {shown.map((it) => {
          const w = Math.min(1, Math.abs(it.value) / max) * 50;
          const neg = it.value < 0;
          return (
            <li class="barlist__row" key={it.key}>
              <span class="barlist__label">
                <span class="barlist__name">
                  {showTier && it.tier && <Tag tier={it.tier} />}
                  {it.label}
                </span>
                {it.sublabel && <span class="barlist__sub">{it.sublabel}</span>}
              </span>
              <span class="barlist__track" aria-hidden="true">
                <span class="barlist__zero" />
                <span
                  class={`barlist__bar ${neg ? 'barlist__bar--neg' : 'barlist__bar--pos'}`}
                  style={neg ? { right: '50%', width: `${w}%` } : { left: '50%', width: `${w}%` }}
                />
              </span>
              <span class="barlist__value num">
                <span class="sr-only">{poleLabels ? (neg ? poleLabels[0] : poleLabels[1]) + tr('，', ', ') : ''}</span>
                {format(it.value)}
              </span>
            </li>
          );
        })}
      </ul>
      {limit && sorted.length > limit && (
        <figcaption class="barlist__more">{tr(
          `另有 ${sorted.length - limit} 个参数的相关绝对值更小，未列出`,
          `${sorted.length - limit} more parameters with weaker correlations are not listed`,
        )}</figcaption>
      )}
    </figure>
  );
}
