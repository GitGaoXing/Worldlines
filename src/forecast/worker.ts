// worker.ts — 推演 Web Worker 的入口。只把 workerCore 接到 Worker 的全局作用域上；协议见 workerProtocol.ts。
// 主线程用 new Worker(new URL('../../forecast/worker.ts', import.meta.url), { type: 'module' }) 启动（src/ui/forecast/workerFactory.ts）。

import { createWorkerCore } from './workerCore';
import type { FromWorker, ToWorker } from './workerProtocol';

interface WorkerScope {
  postMessage(msg: FromWorker, transfer: ArrayBuffer[]): void;
  onmessage: ((ev: { data: ToWorker }) => void) | null;
}

const scope = self as unknown as WorkerScope;
const handle = createWorkerCore((msg, transfer) => scope.postMessage(msg, transfer ?? []));
scope.onmessage = (ev) => handle(ev.data);
