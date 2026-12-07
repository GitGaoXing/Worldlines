// signalWorker.ts — 信号面板的 Web Worker 入口：把 signalWorkerCore 接到 Worker 的全局作用域上，注入真的后验函数。
// 主线程用 new Worker(new URL('./signalWorker.ts', import.meta.url), { type: 'module' }) 启动（signalClient.ts）。
// 推断代码（forecast/signalPanel.ts 及其依赖）只打进这个 Worker 的包，不进主包。

import { signalPosterior } from '../../forecast/signalPanel';
import { panelMilestoneAnswer } from '../meta/panelAnswer';
import { createSignalWorkerCore, type SignalToWorker, type SignalWorkerReply } from './signalWorkerCore';

interface WorkerScope {
  postMessage(msg: SignalWorkerReply): void;
  onmessage: ((ev: { data: SignalToWorker }) => void) | null;
}

const scope = self as unknown as WorkerScope;
const handle = createSignalWorkerCore(
  (msg) => scope.postMessage(msg), (seed, readings, events) => signalPosterior(seed, readings, events), () => performance.now(),
  (seed, readings, events, q) => panelMilestoneAnswer(seed, readings, events, q),   // M5 H5b：面板答题者
  (msg) => scope.postMessage(msg),
);
scope.onmessage = (ev) => handle(ev.data);
