// CdfChart.tsx — 一个事件日期的累积分布：横轴年份，纵轴“到这时已发生的世界线比例”。
// 默认读数是中位；手指或鼠标划过时显示该时刻的比例，键盘左右键按年移动。

import { useState } from 'preact/hooks';
import type { CdfPoint } from './types';
import { ChartState } from './ChartState';
import { clampTo, clipByT, linear, tickAnchor, useId, useWidth, yearTicks } from './scale';
import { formatPct, formatYearMonth, formatYearTick } from '../format';
import { t as tr } from '../i18n/lang';

export interface CdfChartProps {
  /** 累积分布上的点，按 t 升序或乱序均可；p 应单调不减。 */
  points: CdfPoint[];
  /** 可选：先验的累积分布，画成灰色虚线垫在下面（观测更新前后对比）。 */
  prior?: CdfPoint[];
  domain: [number, number];
  /** 事件名，用于读屏和读数。 */
  label: string;
  height?: number;
  loading?: boolean;
  emptyText?: string;
}

const M = { l: 40, r: 12, t: 10, b: 24 };
const Y_TICKS = [0, 0.25, 0.5, 0.75, 1];

/** 在折线上插值；超出两端取端点值。 */
export function cdfAt(points: CdfPoint[], t: number): number {
  if (points.length === 0) return NaN;
  if (t <= points[0].t) return points[0].p;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (t <= b.t) return b.t === a.t ? b.p : a.p + ((t - a.t) / (b.t - a.t)) * (b.p - a.p);
  }
  return points[points.length - 1].p;
}

/** 第一次达到概率 q 的时刻；达不到返回 NaN。 */
export function cdfInverse(points: CdfPoint[], q: number): number {
  for (let i = 0; i < points.length; i++) {
    if (points[i].p >= q) {
      if (i === 0) return points[0].t;
      const a = points[i - 1], b = points[i];
      return b.p === a.p ? b.t : a.t + ((q - a.p) / (b.p - a.p)) * (b.t - a.t);
    }
  }
  return NaN;
}

export function CdfChart({ points: raw, prior: priorRaw, domain, label, height = 190, loading, emptyText }: CdfChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hoverT, setHoverT] = useState<number | null>(null);
  const clipId = useId('cdf-clip');
  const points = [...raw].sort((a, b) => a.t - b.t);
  const lerpCdf = (a: CdfPoint, b: CdfPoint, t: number): CdfPoint => ({ t, p: b.t === a.t ? b.p : a.p + ((t - a.t) / (b.t - a.t)) * (b.p - a.p) });
  const shown = clipByT(points, domain[0], domain[1], lerpCdf);
  const empty = loading || points.length === 0;

  const x = linear(domain, [M.l, Math.max(M.l + 1, width - M.r)]);
  const y = linear([0, 1], [height - M.b, M.t]);
  const ticks = yearTicks(domain[0], domain[1], width - M.l - M.r);
  const median = cdfInverse(points, 0.5);
  const end = points.length ? points[points.length - 1] : null;

  const pathOf = (pts: CdfPoint[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join('');
  const line = pathOf(shown);
  const priorPts = priorRaw && priorRaw.length ? [...priorRaw].sort((a, b) => a.t - b.t) : null;
  const priorMedian = priorPts ? cdfInverse(priorPts, 0.5) : NaN;
  const area = shown.length
    ? `${line}L${x(shown[shown.length - 1].t).toFixed(1)},${y(0)}L${x(shown[0].t).toFixed(1)},${y(0)}Z`
    : '';

  const readT = hoverT ?? (Number.isFinite(median) ? median : null);
  const readP = readT === null ? NaN : cdfAt(points, readT);
  const priorNote = (v: string) => tr(`（先验 ${v}）`, ` (prior ${v})`);
  const readout =
    readT === null
      ? tr('到推演终点仍不到一半的世界线发生', 'Fewer than half of worldlines get there before the forecast ends')
      : hoverT === null
        ? tr(`中位 ${formatYearMonth(readT)}：一半的世界线已发生`, `Median ${formatYearMonth(readT)}: reached in half of worldlines`) +
          (priorPts ? priorNote(Number.isFinite(priorMedian) ? formatYearMonth(priorMedian) : tr('终点之后', 'after the end')) : '')
        : tr(`到 ${formatYearMonth(readT)}：${formatPct(readP)} 的世界线已发生`, `By ${formatYearMonth(readT)}: reached in ${formatPct(readP)} of worldlines`) +
          (priorPts ? priorNote(formatPct(cdfAt(priorPts, readT))) : '');

  const toT = (clientX: number, el: Element) => {
    const rect = el.getBoundingClientRect();
    const px = clientX - rect.left;
    const t = domain[0] + ((px - M.l) / (width - M.l - M.r)) * (domain[1] - domain[0]);
    return clampTo(t, domain[0], domain[1]);
  };

  const summary =
    tr(`${label}的累积分布。`, `Cumulative distribution of ${label}. `) +
    (Number.isFinite(median) ? tr(`中位 ${formatYearMonth(median)}。`, `Median ${formatYearMonth(median)}. `) : '') +
    [0.1, 0.9].map((q) => {
      const t = cdfInverse(points, q);
      return Number.isFinite(t) ? tr(`${formatPct(q)} 的世界线在 ${formatYearMonth(t)} 前发生。`, `Reached in ${formatPct(q)} of worldlines by ${formatYearMonth(t)}. `) : '';
    }).join('') +
    (end && end.p < 1 ? tr(`到图上最后一个时刻共 ${formatPct(end.p)}。`, `${formatPct(end.p)} by the last date on the chart.`) : '');

  return (
    <div class="cdf" ref={ref}>
      {empty && <ChartState loading={loading} emptyText={emptyText} height={height} />}
      {!empty && width > 0 && (
        <>
          <p class="chart-readout num" aria-live="polite">{readout}</p>
          <svg
            width={width} height={height} role="img" aria-label={summary}
            tabIndex={0} class="chart-svg chart-svg--interactive"
            onPointerMove={(e) => setHoverT(toT(e.clientX, e.currentTarget))}
            onPointerDown={(e) => setHoverT(toT(e.clientX, e.currentTarget))}
            onPointerLeave={() => setHoverT(null)}
            onBlur={() => setHoverT(null)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              const base = hoverT ?? (Number.isFinite(median) ? Math.round(median) : domain[0]);
              setHoverT(clampTo(base + (e.key === 'ArrowRight' ? 1 : -1), domain[0], domain[1]));
            }}
          >
            <defs>
              <clipPath id={clipId}><rect x={M.l} y={0} width={Math.max(0, width - M.l - M.r)} height={height} /></clipPath>
            </defs>
            {Y_TICKS.map((v) => (
              <g>
                <line x1={M.l} x2={width - M.r} y1={y(v)} y2={y(v)} class={v === 0 ? 'axis-line' : 'grid-line'} />
                <text x={M.l - 6} y={y(v) + 4} text-anchor="end" class="axis-label">{formatPct(v)}</text>
              </g>
            ))}
            {ticks.map((t) => (
              <text x={x(t)} y={height - 6} text-anchor={tickAnchor(x(t), width)} class="axis-label">{formatYearTick(t)}</text>
            ))}
            <g clip-path={`url(#${clipId})`}>
              <path d={area} class="cdf-area" />
              {priorPts && <path d={pathOf(clipByT(priorPts, domain[0], domain[1], lerpCdf))} class="cdf-line cdf-line--prior" />}
              <path d={line} class="cdf-line" />
            </g>
            {readT !== null && Number.isFinite(readP) && (
              <g class="crosshair">
                <line x1={x(readT)} x2={x(readT)} y1={M.t} y2={height - M.b} class="crosshair-line" />
                <circle cx={x(readT)} cy={y(readP)} r={5} class="crosshair-dot" />
              </g>
            )}
          </svg>
        </>
      )}
    </div>
  );
}
