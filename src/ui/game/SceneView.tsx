// SceneView.tsx — 场景视图（Canvas 2D）：地球、轨道壳层、算力卫星（数量按对数取样成点）、Starlink 壳层、地面机房的亮点、
// 发射时的一道轨迹。数据只来自 selectScene。
//
// 性能：自己的绘制循环节流到每秒 SCENE_FPS 帧，页面不可见时停；不碰模拟主循环。
// prefers-reduced-motion：不转动、不画移动的轨迹，只在数据变化时重画一帧（发射轨迹静止显示一会儿）。

import { useEffect, useRef } from 'preact/hooks';
import { selectScene, type SceneView as SceneData } from '../../sim/selectors';
import { formatNumber, formatPower } from '../format';
import { useGame } from './session';
import { t as tr } from '../i18n/lang';

/** 动画帧率上限，帧/秒。 */
const SCENE_FPS = 8;
/** 一道发射轨迹显示多久，毫秒。 */
const TRAIL_MS = 1600;
/** 同时最多画几道轨迹。 */
const MAX_TRAILS = 4;
/** 点数的对数取样：点数 = 系数 × log10(1 + 颗数)，不超过上限。 */
const DOTS_PER_DECADE_COMPUTE = 14;
const DOTS_PER_DECADE_STARLINK = 9;
const MAX_DOTS = 96;
/** 轨道转一圈的现实秒数（只是动效）。 */
const ORBIT_PERIOD_S = 40;
/** 俯视的倾斜：椭圆的短轴 / 长轴。 */
const TILT = 0.36;

interface Trail { start: number }

interface Palette { accent: string; text2: string; border: string; planet: string; warn: string; good: string }

function readPalette(el: Element): Palette {
  const cs = getComputedStyle(el);
  const v = (n: string, fb: string) => cs.getPropertyValue(n).trim() || fb;
  return {
    accent: v('--accent', '#3a8fe6'), text2: v('--text-2', '#a3aab4'), border: v('--border-strong', 'rgba(255,255,255,0.16)'),
    planet: v('--surface-3', '#262b31'), warn: v('--warn', '#f5b52e'), good: v('--good', '#2fbf5a'),
  };
}

function dotCount(n: number, perDecade: number): number {
  if (!(n > 0)) return 0;
  return Math.min(MAX_DOTS, Math.max(1, Math.round(perDecade * Math.log10(1 + n))));
}

/** 黄金角分布的确定性位置（同一下标每帧同一处）。 */
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

function draw(ctx: CanvasRenderingContext2D, w: number, h: number, d: SceneData, pal: Palette, tSec: number, trails: Trail[], now: number, still: boolean): void {
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2;
  const R = Math.min(h * 0.27, w * 0.12);
  const rot = still ? 0 : (tSec / ORBIT_PERIOD_S) * Math.PI * 2;
  const shells = [
    { rx: R * 2.0, n: dotCount(d.starlinkSatellites, DOTS_PER_DECADE_STARLINK), color: pal.text2, size: 1.1, speed: 1.3 },
    { rx: R * 2.9, n: dotCount(d.orbitalSatellites, DOTS_PER_DECADE_COMPUTE), color: pal.accent, size: 1.8, speed: 0.8 },
  ];
  // 轨道壳层（后半圈）
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  ctx.strokeStyle = pal.border;
  for (const sh of shells) { ctx.beginPath(); ctx.ellipse(cx, cy, sh.rx, sh.rx * TILT, 0, Math.PI, Math.PI * 2); ctx.stroke(); }
  ctx.setLineDash([]);
  // 后半圈的卫星
  const dots = (front: boolean) => {
    for (const sh of shells) {
      ctx.fillStyle = sh.color;
      for (let i = 0; i < sh.n; i++) {
        const a = i * GOLDEN * 7 + rot * sh.speed;
        const sinA = Math.sin(a);
        if ((sinA > 0) !== front) continue;
        ctx.globalAlpha = front ? 1 : 0.45;
        ctx.beginPath(); ctx.arc(cx + Math.cos(a) * sh.rx, cy + sinA * sh.rx * TILT, sh.size, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  };
  dots(false);
  // 地球
  const grad = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.1, cx, cy, R);
  grad.addColorStop(0, pal.accent);
  grad.addColorStop(1, pal.planet);
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
  // 地面机房的亮点：按下标分布在朝向观众的半球，大小 ∝ log(功率)
  const sites = d.groundSites;
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i];
    const lon = -0.9 + ((i * 0.61803) % 1) * 1.8, lat = -0.5 + ((i * 0.38197 + 0.3) % 1) * 1.0;
    const x = cx + Math.sin(lon) * R * 0.8, y = cy + lat * R * 0.8;
    const r = s.effectiveW > 0 ? Math.max(1.2, Math.log10(s.effectiveW / 1e6 + 1) * 1.4) : 1;
    ctx.fillStyle = s.online ? pal.warn : pal.text2;
    ctx.globalAlpha = s.online ? 0.95 : 0.5;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // 前半圈的壳层和卫星
  ctx.setLineDash([3, 4]);
  ctx.strokeStyle = pal.border;
  for (const sh of shells) { ctx.beginPath(); ctx.ellipse(cx, cy, sh.rx, sh.rx * TILT, 0, 0, Math.PI); ctx.stroke(); }
  ctx.setLineDash([]);
  dots(true);
  // 发射轨迹：从地面升到算力卫星壳层的一道弧
  for (const tr of trails) {
    const k = Math.min(1, (now - tr.start) / TRAIL_MS);
    const grow = still ? 1 : Math.min(1, k * 1.6);
    const fade = still ? 0.8 : 1 - Math.max(0, (k - 0.6) / 0.4);
    const x0 = cx + R * 0.3, y0 = cy - R * 0.9;
    const x2 = cx + shells[1].rx * 0.75, y2 = cy - shells[1].rx * TILT * 0.9 - R * 0.2;
    const x1 = cx + R * 0.4, y1 = cy - R * 2.2;
    ctx.strokeStyle = pal.good;
    ctx.globalAlpha = Math.max(0, fade);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const steps = 20;
    for (let j = 0; j <= steps * grow; j++) {
      const t = j / steps, u = 1 - t;
      const x = u * u * x0 + 2 * u * t * x1 + t * t * x2, y = u * u * y0 + 2 * u * t * y1 + t * t * y2;
      if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1;
}

export function SceneView() {
  const scene = useGame(selectScene);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<SceneData | null>(null);
  const trailsRef = useRef<Trail[]>([]);
  const lastFlightsRef = useRef<number | null>(null);
  const redrawRef = useRef<() => void>(() => {});

  // 新的飞行 → 加一道轨迹（读档或新开一局时计数可能变小，只重置基线）
  if (scene) {
    const last = lastFlightsRef.current;
    if (last !== null && scene.flightsGame > last) {
      const now = performance.now();
      const add = Math.min(MAX_TRAILS, scene.flightsGame - last);
      for (let i = 0; i < add; i++) trailsRef.current.push({ start: now - i * (TRAIL_MS / 4) });
      if (trailsRef.current.length > MAX_TRAILS) trailsRef.current.splice(0, trailsRef.current.length - MAX_TRAILS);
    }
    lastFlightsRef.current = scene.flightsGame;
  }
  dataRef.current = scene;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let pal = readPalette(canvas);
    let w = 0, h = 0;
    let raf = 0, last = 0;
    const t0 = performance.now();

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width; h = r.height;
      canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      pal = readPalette(canvas);
    };
    const frame = (now: number) => {
      const d = dataRef.current;
      trailsRef.current = trailsRef.current.filter((t) => now - t.start < TRAIL_MS * (mq.matches ? 1.5 : 1));
      if (d && w > 0) draw(ctx, w, h, d, pal, (now - t0) / 1000, trailsRef.current, now, mq.matches);
    };
    const loop = (now: number) => {
      raf = 0;
      if (document.hidden) return;
      if (now - last >= 1000 / SCENE_FPS) { last = now; frame(now); }
      if (!mq.matches || trailsRef.current.length > 0) raf = requestAnimationFrame(loop);
    };
    const kick = () => { if (raf === 0 && !document.hidden) raf = requestAnimationFrame(loop); };
    // 减少动效时：数据变了才画一帧（组件重渲染时调 redrawRef）。
    redrawRef.current = () => { if (mq.matches) { frame(performance.now()); if (trailsRef.current.length > 0) kick(); } };

    resize();
    frame(performance.now());
    kick();
    const ro = new ResizeObserver(() => { resize(); frame(performance.now()); });
    ro.observe(canvas);
    const onVis = () => { if (!document.hidden) kick(); };
    const onMq = () => { frame(performance.now()); kick(); };
    document.addEventListener('visibilitychange', onVis);
    mq.addEventListener('change', onMq);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      mq.removeEventListener('change', onMq);
      redrawRef.current = () => {};
    };
  }, []);

  useEffect(() => { redrawRef.current(); });

  const label = scene
    ? tr(`场景：地球；Starlink ${formatNumber(scene.starlinkSatellites)} 颗；算力卫星 ${formatNumber(Math.round(scene.orbitalSatellites))} 颗，${formatPower(scene.orbitalW)}；`, `Scene: Earth; ${formatNumber(scene.starlinkSatellites)} Starlink satellites; ${formatNumber(Math.round(scene.orbitalSatellites))} compute satellites, ${formatPower(scene.orbitalW)}; `)
      + tr(`${scene.spsW > 0 ? tr(`太阳能发电卫星 ${formatPower(scene.spsW)}；`, `solar power satellites ${formatPower(scene.spsW)}; `) : ''}地面机房 ${scene.groundSites.length} 座，${formatPower(scene.groundW)}`, `${scene.spsW > 0 ? tr(`太阳能发电卫星 ${formatPower(scene.spsW)}；`, `solar power satellites ${formatPower(scene.spsW)}; `) : ''}${scene.groundSites.length} ground data centers, ${formatPower(scene.groundW)}`)
    : tr('场景', 'Scene');
  return (
    <section class="game__scene" aria-label={label}>
      <canvas ref={canvasRef} class="game__scene-canvas" aria-hidden="true" />
      {scene && (
        <p class="game__scene-note num" aria-hidden="true">
          <span>{tr(<>地面 {formatPower(scene.groundW)}</>, <>Ground {formatPower(scene.groundW)}</>)}</span>
          <span>{tr(<>在轨 {formatNumber(Math.round(scene.orbitalSatellites))} 颗 · {formatPower(scene.orbitalW)}</>, <>In orbit {formatNumber(Math.round(scene.orbitalSatellites))} · {formatPower(scene.orbitalW)}</>)}</span>
          {scene.spsW > 0 && <span>SPS {formatPower(scene.spsW)}</span>}
          {scene.standDown && <span class="is-warn">{tr('停飞中', 'Grounded')}</span>}
        </p>
      )}
    </section>
  );
}
