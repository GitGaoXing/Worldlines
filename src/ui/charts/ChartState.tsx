// ChartState.tsx — 图表的加载中和空状态，占住与图表相同的高度，避免页面跳动。

import { t as tr } from '../i18n/lang';

interface Props {
  loading?: boolean;
  /** 空状态的说明文字。 */
  emptyText?: string;
  /** 占位高度，px。 */
  height?: number;
}

export function ChartState({ loading, emptyText = tr('暂无数据', 'No data'), height = 160 }: Props) {
  if (loading) {
    return (
      <div class="chart-state chart-state--loading" style={{ minHeight: `${height}px` }} role="status" aria-live="polite">
        <span class="skeleton-bar" style={{ width: '72%' }} />
        <span class="skeleton-bar" style={{ width: '54%' }} />
        <span class="skeleton-bar" style={{ width: '64%' }} />
        <span class="chart-state__text">{tr('正在推演…', 'Running the forecast…')}</span>
      </div>
    );
  }
  return (
    <div class="chart-state" style={{ minHeight: `${height}px` }}>
      <span class="chart-state__text">{emptyText}</span>
    </div>
  );
}
