// workerFactory.ts — 浏览器里创建推演 Worker 池。这是唯一用到 Worker API 的地方。

import { createInlineWorker, type WorkerLike } from './inlineWorker';
import { ForecastPool, defaultWorkerCount } from './pool';

/** 浏览器是否能开 Worker。 */
export function workersAvailable(): boolean {
  return typeof Worker !== 'undefined';
}

function createModuleWorker(): WorkerLike {
  try {
    return new Worker(new URL('../../forecast/worker.ts', import.meta.url), { type: 'module', name: '推演' }) as unknown as WorkerLike;
  } catch {
    return createInlineWorker();
  }
}

export interface PoolInfo {
  pool: ForecastPool;
  /** navigator.hardwareConcurrency（没有时为 null）。 */
  hardwareConcurrency: number | null;
  /** 是否用的是真 Worker（否则全在主线程分片跑）。 */
  realWorkers: boolean;
}

export function createBrowserPool(): PoolInfo {
  const hc = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : null;
  if (!workersAvailable()) {
    return { pool: new ForecastPool({ simWorkers: 1, create: createInlineWorker }), hardwareConcurrency: hc, realWorkers: false };
  }
  return { pool: new ForecastPool({ simWorkers: debugWorkerCount() ?? defaultWorkerCount(hc ?? undefined), create: createModuleWorker }), hardwareConcurrency: hc, realWorkers: true };
}

/** 测性能用：localStorage 里的 ems.debug.workers 指定推进 Worker 个数（1–16），没有就按核数自动选。 */
function debugWorkerCount(): number | null {
  try {
    const v = Number(localStorage.getItem('ems.debug.workers'));
    return Number.isInteger(v) && v >= 1 && v <= 16 ? v : null;
  } catch {
    return null;
  }
}
