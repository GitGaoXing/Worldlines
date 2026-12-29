// BandChart.tsx — 随时间变化的中位线，加 50% 和 80% 区间带。
// 可以叠两组分布（先验灰色虚线 vs 更新后实色），也可以做成小图并排（compact）。

import { useState } from 'preact/hooks';
import type { BandPoint, BandSeries, SeriesRole } from './types';
import { ChartState } from './ChartState';
import { clampTo, clipByT, linear, shareTicks, tickAnchor, useId, useWidth, yearTicks } from './scale';
import { formatPct, formatYearMonth, formatYearTick } from '../format';
import { t as tr } from '../i18n/lang';

export interface BandChartProps {
  /** 一组或两组；第二组起叠在上面。role 为 prior 的系列画成灰色虚线。 */
  series: BandSeries[];
  domain: [number, number];
  /** 纵轴范围，默认 0–1（份额）。 */
  yDomain?: [number, number];
  /** 纵轴刻度值，默认按份额取。 */
  yTicks?: number[];
  yFormat?: (v: number) => string;
  /** 图的名称（读屏和读数用）。 */
  title: string;
  height?: number;
  /** 小图模式：更矮、刻度更少、读数只给中位。 */
  compact?: boolean;
  /** 没有指针悬停时读数停在哪个时刻（小数年）；省略时显示操作提示。 */
  readAt?: number;
  loading?: boolean;
  emptyText?: string;
}

const ROLE_CLASS: Record<SeriesRole, string> = {
  accent: 'band--accent',
  updated: 'band--accent',
  prior: 'band--prior',
  cog: 'band--cog',
  phys: 'band--phys',
};

/** 在 t 处插值一组分位数。 */
export function bandAt(points: BandPoint[], t: number): BandPoint | null {
  if (points.length === 0) return null;
  if (t <= points[0].t) return points[0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (t <= b.t) {
      const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
      const f = (u: number, v: number) => u + k * (v - u);
      return { t, p10: f(a.p10, b.p10), p25: f(a.p25, b.p25), p50: f(a.p50, b.p50), p75: f(a.p75, b.p75), p90: f(a.p90, b.p90) };
    }
  }
  return points[points.length - 1];
}

/** 区间带的图例：一组小图共用一个，放在它们上方。 */
export function BandLegend({ role = 'accent' }: { role?: SeriesRole }) {
  const cls = ROLE_CLASS[role];
  return (
    <div class={`chart-legend ${cls}`} aria-hidden="true">
      <span class="chart-legend__item">
        <svg width="18" height="12"><rect x="0" y="0" width="18" height="12" rx="2" class="band-80" /></svg>
        {tr('八成世界线', '80% of worldlines')}
      </span>
      <span class="chart-legend__item">
        <svg width="18" height="12"><rect x="0" y="0" width="18" height="12" rx="2" class="band-50" /></svg>
        {tr('一半世界线', 'Half of worldlines')}
      </span>
      <span class="chart-legend__item">
        <svg width="22" height="12"><line x1="1" x2="21" y1="6" y2="6" class="band-median" /></svg>
        {tr('中位', 'Median')}
      </span>
    </div>
  );
}

export function BandChart(props: BandChartProps) {
  const {
    series, domain, yDomain = [0, 1], yFormat = formatPct, title, compact = false, loading, emptyText,
  } = props;
  const height = props.height ?? (compact ? 128 : 220);
  const yTickVals = props.yTicks ?? shareTicks(compact);
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hoverT, setHoverT] = useState<number | null>(null);
  const clipId = useId('band-clip');
  const empty = loading || series.length === 0 || series.every((s) => s.points.length === 0);

  const m = compact ? { l: 34, r: 8, t: 8, b: 20 } : { l: 40, r: 12, t: 10, b: 24 };
  const x = linear(domain, [m.l, Math.max(m.l + 1, width - m.r)]);
  const y = linear(yDomain, [height - m.b, m.t]);
  const ticks = yearTicks(domain[0], domain[1], width - m.l - m.r, compact ? 30 : 52);
  const shortTicks = compact && domain[1] < 2100;

  const area = (pts: BandPoint[], lo: keyof BandPoint, hi: keyof BandPoint) => {
    if (!pts.length) return '';
    const top = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p[hi]).toFixed(1)}`).join('');
    const bot = [...pts].reverse().map((p) => `L${x(p.t).toFixed(1)},${y(p[lo]).toFixed(1)}`).join('');
    return `${top}${bot}Z`;
  };
  const medianPath = (pts: BandPoint[]) =>
    pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.p50).toFixed(1)}`).join('');

  // 先画先验，再画其他系列
  const lerpBand = (a: BandPoint, b: BandPoint, t: number): BandPoint => bandAt([a, b], t) as BandPoint;
  const clipPts = (pts: BandPoint[]) => clipByT(pts, domain[0], domain[1], lerpBand);
  const ordered = [...series].sort((a, b) => (a.role === 'prior' ? -1 : 0) - (b.role === 'prior' ? -1 : 0));

  const readT = hoverT ?? props.readAt ?? null;
  const readout = (() => {
    if (readT === null) return compact
      ? tr('划过图表读数', 'Slide to read')
      : tr('手指划过图表，或聚焦后按左右键读数', 'Slide over the chart, or focus it and use the arrow keys');
    return formatYearMonth(readT) + tr('：', ': ') + series.map((s) => {
      const b = bandAt(s.points, readT);
      if (!b) return '';
      const prefix = series.length > 1 ? `${s.label} ` : '';
      return compact
        ? `${prefix}${yFormat(b.p50)}`
        : prefix + tr(
          `中位 ${yFormat(b.p50)}（八成 ${yFormat(b.p10)}–${yFormat(b.p90)}）`,
          `median ${yFormat(b.p50)} (80%: ${yFormat(b.p10)}–${yFormat(b.p90)})`,
        );
    }).join(tr('，', ', '));
  })();

  const summary = title + tr('。', '. ') + series.map((s) => {
    const first = s.points[0], last = s.points[s.points.length - 1];
    if (!first || !last) return '';
    return tr(
      `${s.label}：中位从 ${formatYearMonth(first.t)} 的 ${yFormat(first.p50)} 到 ${formatYearMonth(last.t)} 的 ${yFormat(last.p50)}，`
        + `终点八成区间 ${yFormat(last.p10)}–${yFormat(last.p90)}。`,
      `${s.label}: median from ${yFormat(first.p50)} in ${formatYearMonth(first.t)} to ${yFormat(last.p50)} in ${formatYearMonth(last.t)}, `
        + `80% interval at the end ${yFormat(last.p10)}–${yFormat(last.p90)}. `,
    );
  }).join('');

  const toT = (clientX: number, el: Element) => {
    const rect = el.getBoundingClientRect();
    const t = domain[0] + ((clientX - rect.left - m.l) / (width - m.l - m.r)) * (domain[1] - domain[0]);
    return clampTo(t, domain[0], domain[1]);
  };

  return (
    <div class={`band${compact ? ' band--compact' : ''}`} ref={ref}>
      {empty && <ChartState loading={loading} emptyText={emptyText} height={height} />}
      {!empty && width > 0 && (
        <>
          <p class="chart-readout num" aria-live="polite">{readout}</p>
          <svg
            width={width} height={height} role="img" aria-label={summary} tabIndex={0}
            class="chart-svg chart-svg--interactive"
            onPointerMove={(e) => setHoverT(toT(e.clientX, e.currentTarget))}
            onPointerDown={(e) => setHoverT(toT(e.clientX, e.currentTarget))}
            onPointerLeave={() => setHoverT(null)}
            onBlur={() => setHoverT(null)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              const base = hoverT ?? domain[0];
              setHoverT(clampTo(Math.round(base) + (e.key === 'ArrowRight' ? 1 : -1), domain[0], domain[1]));
            }}
          >
            <defs>
              <clipPath id={clipId}><rect x={m.l} y={0} width={Math.max(0, width - m.l - m.r)} height={height} /></clipPath>
            </defs>
            {yTickVals.map((v) => (
              <g>
                <line x1={m.l} x2={width - m.r} y1={y(v)} y2={y(v)} class={v === yDomain[0] ? 'axis-line' : 'grid-line'} />
                <text x={m.l - 6} y={y(v) + 4} text-anchor="end" class="axis-label">{yFormat(v)}</text>
              </g>
            ))}
            {ticks.map((t) => (
              <text x={x(t)} y={height - 5} text-anchor={tickAnchor(x(t), width, shortTicks ? 12 : 18)} class="axis-label">{formatYearTick(t, shortTicks)}</text>
            ))}
            <g clip-path={`url(#${clipId})`}>
              {ordered.map((s) => {
                const cls = ROLE_CLASS[s.role ?? 'accent'];
                return (
                  <g class={`band-series ${cls}`}>
                    <path d={area(clipPts(s.points), 'p10', 'p90')} class="band-80" />
                    <path d={area(clipPts(s.points), 'p25', 'p75')} class="band-50" />
                    <path d={medianPath(clipPts(s.points))} class="band-median" />
                  </g>
                );
              })}
            </g>
            {readT !== null && (
              <g class="crosshair">
                <line x1={x(readT)} x2={x(readT)} y1={m.t} y2={height - m.b} class="crosshair-line" />
                {series.map((s) => {
                  const b = bandAt(s.points, readT);
                  return b ? <circle cx={x(readT)} cy={y(b.p50)} r={compact ? 4 : 5} class={`crosshair-dot ${ROLE_CLASS[s.role ?? 'accent']}`} /> : null;
                })}
              </g>
            )}
          </svg>
          {series.length > 1 && (
            <div class="chart-legend" aria-hidden="true">
              {series.map((s) => (
                <span class={`chart-legend__item ${ROLE_CLASS[s.role ?? 'accent']}`}>
                  <svg width="24" height="12">
                    <rect x="0" y="1" width="24" height="10" rx="2" class="band-80" />
                    <line x1="0" x2="24" y1="6" y2="6" class="band-median" />
                  </svg>
                  {s.label}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
