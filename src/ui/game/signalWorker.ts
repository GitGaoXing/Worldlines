// signalWorker.ts — 信号面板的 Web Worker 入口：把 signalWorkerCore 接到 Worker 的全局作用域上，注入真的后验函数。
// 主线程用 new Worker(new URL('./signalWorker.ts', import.meta.url), { type: 'module' }) 启动（signalClient.ts）。
// 推断代码（forecast/signalPanel.ts 及其依赖）只打进这个 Worker 的包，不进主包。

import { signalPosterior } from '../../forecast/signalPanel';
import { createSignalWorkerCore, type SignalFromWorker, type SignalToWorker } from './signalWorkerCore';

interface WorkerScope {
  postMessage(msg: SignalFromWorker): void;
  onmessage: ((ev: { data: SignalToWorker }) => void) | null;
}

const scope = self as unknown as WorkerScope;
const handle = createSignalWorkerCore((msg) => scope.postMessage(msg), (seed, readings, events) => signalPosterior(seed, readings, events), () => performance.now());
scope.onmessage = (ev) => handle(ev.data);
