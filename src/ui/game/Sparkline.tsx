// Sparkline.tsx — 页签里的小走势线（SVG，按容器宽度伸缩）。log 为真时纵轴取对数（成本这类跨量级的量）。

import { t as tr } from '../i18n/lang';

export interface SparklineProps {
  xs: number[];
  ys: number[];
  label: string;
  log?: boolean;
  /** 两端的读数文字（左：最早，右：最新）。 */
  startText?: string;
  endText?: string;
}

const W = 300, H = 56, PAD = 4;

export function Sparkline({ xs, ys, label, log, startText, endText }: SparklineProps) {
  const pts: [number, number][] = [];
  for (let i = 0; i < xs.length; i++) {
    const y = ys[i];
    if (!Number.isFinite(y) || (log && !(y > 0))) continue;
    pts.push([xs[i], log ? Math.log10(y) : y]);
  }
  if (pts.length < 2) return <p class="fineprint">{tr('走势要再过一段时间才有。', 'A trend appears after some more time.')}</p>;
  const x0 = pts[0][0], x1 = pts[pts.length - 1][0];
  let y0 = Infinity, y1 = -Infinity;
  for (const [, y] of pts) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (y1 - y0 < 1e-9) { y0 -= 0.5; y1 += 0.5; }
  const sx = (x: number) => PAD + ((x - x0) / Math.max(1e-9, x1 - x0)) * (W - 2 * PAD);
  const sy = (y: number) => H - PAD - ((y - y0) / (y1 - y0)) * (H - 2 * PAD);
  const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`).join('');
  return (
    <figure class="spark">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} class="spark__svg">
        <path d={d} class="spark__line" vector-effect="non-scaling-stroke" />
      </svg>
      {(startText || endText) && <figcaption class="spark__ends num"><span>{startText}</span><span>{endText}</span></figcaption>}
    </figure>
  );
}
