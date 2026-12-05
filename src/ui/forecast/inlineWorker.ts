// inlineWorker.ts — 在主线程里模拟一个 Worker：浏览器不支持 Worker（或 Worker 启动失败）时的退路，测试也用它。
// 每条消息放到一个新的宏任务里处理，回复也异步送回；分片很小（约 0.1–0.3 秒），所以页面在分片之间仍能响应。
// 不做结构化复制：调用方不改动发出去的对象（Ensemble 合并时会复制）。

import { createWorkerCore } from '../../forecast/workerCore';
import type { FromWorker, ToWorker } from '../../forecast/workerProtocol';

export interface WorkerLike {
  postMessage(msg: ToWorker, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: FromWorker }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  terminate(): void;
}

export function createInlineWorker(): WorkerLike {
  let alive = true;
  const w: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(msg) {
      setTimeout(() => { if (alive) handle(msg); }, 0);
    },
    terminate() { alive = false; },
  };
  const handle = createWorkerCore((msg) => {
    setTimeout(() => { if (alive) w.onmessage?.({ data: msg }); }, 0);
  });
  return w;
}
