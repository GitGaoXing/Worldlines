// scale.ts — 图表用的比例尺、刻度和容器宽度钩子。

import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';

export type Scale = (v: number) => number;

/** 线性比例尺：domain → range。 */
export function linear([d0, d1]: readonly [number, number], [r0, r1]: readonly [number, number]): Scale {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  return (v) => r0 + (v - d0) * k;
}

/** 刻度步长候选（年或一般数值）。 */
const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500];

/**
 * 年份刻度：在 [min, max] 里取整数年，相邻刻度至少相隔 minGapPx 像素。
 * 返回的刻度是 step 的整数倍。
 */
export function yearTicks(min: number, max: number, widthPx: number, minGapPx = 52): number[] {
  const span = max - min;
  if (!(span > 0) || widthPx <= 0) return [];
  const maxTicks = Math.max(2, Math.floor(widthPx / minGapPx));
  const step = STEPS.find((s) => span / s <= maxTicks) ?? STEPS[STEPS.length - 1];
  const out: number[] = [];
  for (let y = Math.ceil(min / step) * step; y <= max + 1e-9; y += step) out.push(y);
  return out;
}

/** 0–1 份额的刻度。 */
export function shareTicks(compact: boolean): number[] {
  return compact ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
}

/** 刻度文字的对齐：靠近左右边缘时改成左对齐 / 右对齐，免得被裁掉。 */
export function tickAnchor(x: number, width: number, halfLabel = 18): 'start' | 'middle' | 'end' {
  if (x - halfLabel < 0) return 'start';
  if (x + halfLabel > width) return 'end';
  return 'middle';
}

/** 把值钳在区间里。 */
export function clampTo(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 测量容器宽度，随容器变化更新。首帧前测量，避免闪烁。 */
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(Math.round(el.getBoundingClientRect().width));
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const cw = Math.round(entries[0].contentRect.width);
      setW((prev) => (prev === cw ? prev : cw));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** 每个图表实例一个稳定的 id 前缀（给 aria 和 SVG 定义用）。 */
let idCounter = 0;
export function useId(prefix: string): string {
  const ref = useRef<string>('');
  if (!ref.current) ref.current = `${prefix}-${++idCounter}`;
  return ref.current;
}

/**
 * 把按 t 升序的折线点裁到 [t0, t1]：区间外的点去掉，两端在边界上插值补一个点。
 * 图形只靠 clip-path 裁掉时，SVG 的几何范围仍会算进页面的溢出（overflow: visible 的 svg 会把页面撑宽），所以先在数据上裁。
 */
export function clipByT<T extends { t: number }>(pts: readonly T[], t0: number, t1: number, lerp: (a: T, b: T, t: number) => T): T[] {
  const out: T[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = i > 0 ? pts[i - 1] : null;
    if (p.t < t0) continue;
    if (prev && prev.t < t0 && p.t > t0) out.push(lerp(prev, p, t0));
    if (p.t > t1) {
      if (prev && prev.t < t1) out.push(lerp(prev, p, t1));
      else if (!prev && out.length === 0) { /* 全在右边 */ }
      break;
    }
    out.push(p);
  }
  return out;
}
