// IntervalChart.tsx — 多个事件放在同一条年份轴上：p10–p90 细线、p25–p75 盒、中位刻线。
// 每行是一个按钮，点一下选中并展开说明；文字在 HTML 里，图形在每行自己的 SVG 里。

import type { IntervalRow } from './types';
import { ChartState } from './ChartState';
import { clampTo, linear, tickAnchor, useWidth, yearTicks, type Scale } from './scale';
import { formatPct, formatYearCompact, formatYearMonth, formatYearTick } from '../format';
import { Tag } from '../components/Tag';
import { t as tr } from '../i18n/lang';

export interface IntervalChartProps {
  rows: IntervalRow[];
  /** 年份轴的范围（小数年）。超出范围的部分在边缘画箭头。 */
  domain: [number, number];
  /** 推演终点的说法，用于“仍未发生”的注记，如“2200 年”。 */
  horizonLabel?: string;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  /** 图的名称（给读屏用）。 */
  title: string;
  showTier?: boolean;
  loading?: boolean;
  emptyText?: string;
}

const PAD_X = 10;
const BAR_H = 22;
/** reached 低于这个值才注明“仍未发生”（0.5% 以下不提，避免噪声）。 */
const UNREACHED_NOTE_MIN = 0.005;
/** 分位数落在“到终点仍未发生”那部分时是 +∞，文字写“之后”。 */
const yc = (v: number): string => (v === Infinity ? tr('之后', 'later') : formatYearCompact(v));
const ym = (v: number): string => (v === Infinity ? tr('推演终点之后', 'after the forecast ends') : formatYearMonth(v));

export function IntervalChart(props: IntervalChartProps) {
  const { rows, domain, horizonLabel = tr('推演终点', 'the end of the forecast'), selectedKey, onSelect, title, showTier, loading, emptyText } = props;
  const [ref, width] = useWidth<HTMLDivElement>();

  const x = linear(domain, [PAD_X, Math.max(PAD_X + 1, width - PAD_X)]);
  const ticks = yearTicks(domain[0], domain[1], width - 2 * PAD_X);
  const empty = loading || rows.length === 0;

  return (
    <div class="ivl" ref={ref} role="group" aria-label={title} aria-busy={loading || undefined}>
      {empty && <ChartState loading={loading} emptyText={emptyText} height={160} />}
      {!empty && width > 0 && (
        <>
          <svg class="ivl__axis" width={width} height={20} aria-hidden="true">
            {ticks.map((t) => (
              <text x={x(t)} y={14} text-anchor={tickAnchor(x(t), width)} class="axis-label">{formatYearTick(t)}</text>
            ))}
          </svg>
          <ul class="ivl__rows">
            {rows.map((r) => (
              <li key={r.key}>
                <IntervalRowView
                  row={r} x={x} ticks={ticks} width={width} domain={domain}
                  selected={selectedKey === r.key} onSelect={onSelect}
                  horizonLabel={horizonLabel} showTier={showTier}
                />
              </li>
            ))}
          </ul>
          <IntervalLegend />
        </>
      )}
    </div>
  );
}

interface RowProps {
  row: IntervalRow;
  x: Scale;
  ticks: number[];
  width: number;
  domain: [number, number];
  selected: boolean;
  onSelect?: (key: string) => void;
  horizonLabel: string;
  showTier?: boolean;
}

function IntervalRowView({ row: r, x, ticks, width, domain, selected, onSelect, horizonLabel, showTier }: RowProps) {
  const [d0, d1] = domain;
  const cx = (v: number) => x(clampTo(v, d0, d1));
  const unreached = 1 - r.reached;
  const mid = BAR_H / 2;
  const medianIn = r.p50 >= d0 && r.p50 <= d1;
  const unreachedText = tr(
    `${formatPct(unreached)} 的世界线到 ${horizonLabel}仍未发生`,
    `Not reached by ${horizonLabel} in ${formatPct(unreached)} of worldlines`,
  );
  const label =
    tr(
      `${r.label}：中位 ${ym(r.p50)}，80% 区间 ${ym(r.p10)} 至 ${ym(r.p90)}`,
      `${r.label}: median ${ym(r.p50)}, 80% interval ${ym(r.p10)} to ${ym(r.p90)}`,
    ) + (unreached >= UNREACHED_NOTE_MIN ? tr('；', '. ') + unreachedText : '');

  const body = (
    <>
      <span class="ivl-row__head">
        <span class="ivl-row__label">
          {showTier && r.tier && <Tag tier={r.tier} />}
          <span>{r.label}</span>
        </span>
        <span class="ivl-row__median num">{yc(r.p50)}</span>
      </span>
      <svg class="ivl-row__bar" width={width} height={BAR_H} aria-hidden="true">
        {ticks.map((t) => <line x1={x(t)} x2={x(t)} y1={0} y2={BAR_H} class="grid-line" />)}
        <line x1={cx(r.p10)} x2={cx(r.p90)} y1={mid} y2={mid} class="ivl-whisker" />
        <rect
          x={cx(r.p25)} y={mid - 5} width={Math.max(2, cx(r.p75) - cx(r.p25))} height={10} rx={3}
          class="ivl-box"
        />
        {r.p90 > d1 && <path d={`M${x(d1) - 1},${mid - 5} L${x(d1) + 5},${mid} L${x(d1) - 1},${mid + 5} Z`} class="ivl-arrow" />}
        {r.p10 < d0 && <path d={`M${x(d0) + 1},${mid - 5} L${x(d0) - 5},${mid} L${x(d0) + 1},${mid + 5} Z`} class="ivl-arrow" />}
        {medianIn && <rect x={x(r.p50) - 2} y={mid - 9} width={4} height={18} rx={2} class="ivl-median" />}
      </svg>
      {unreached >= UNREACHED_NOTE_MIN && (
        <span class="ivl-row__note">{unreachedText}</span>
      )}
      {selected && (
        <span class="ivl-row__detail">
          {r.sublabel && <span class="ivl-row__sub">{r.sublabel}</span>}
          <span class="ivl-row__q num">
            {tr(
              `中位 ${ym(r.p50)} · 一半世界线在 ${yc(r.p25)}–${yc(r.p75)} · 八成在 ${yc(r.p10)}–${yc(r.p90)}`,
              `Median ${ym(r.p50)} · half of worldlines ${yc(r.p25)} – ${yc(r.p75)} · 80% ${yc(r.p10)} – ${yc(r.p90)}`,
            )}
          </span>
        </span>
      )}
    </>
  );

  if (!onSelect) {
    return <div class={`ivl-row${r.role ? ` ivl-row--${r.role}` : ''}`} role="img" aria-label={label}>{body}</div>;
  }
  return (
    <button
      type="button"
      class={`ivl-row ivl-row--button${r.role ? ` ivl-row--${r.role}` : ''}${selected ? ' is-selected' : ''}`}
      aria-pressed={selected}
      aria-label={label}
      onClick={() => onSelect(r.key)}
    >
      {body}
    </button>
  );
}

function IntervalLegend() {
  return (
    <div class="chart-legend" aria-hidden="true">
      <span class="chart-legend__item">
        <svg width="22" height="10"><line x1="1" x2="21" y1="5" y2="5" class="ivl-whisker" /></svg>
        {tr('八成世界线（p10–p90）', '80% of worldlines (p10–p90)')}
      </span>
      <span class="chart-legend__item">
        <svg width="18" height="10"><rect x="1" y="0" width="16" height="10" rx="3" class="ivl-box" /></svg>
        {tr('一半世界线', 'Half of worldlines')}
      </span>
      <span class="chart-legend__item">
        <svg width="6" height="14"><rect x="1" y="0" width="4" height="14" rx="2" class="ivl-median" /></svg>
        {tr('中位', 'Median')}
      </span>
    </div>
  );
}
