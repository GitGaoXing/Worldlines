// workerCore.ts — Worker 的消息处理逻辑，与运行环境无关（纯 TypeScript，没有 self / DOM）。
// worker.ts 把它接到 Worker 的全局作用域上；测试和“没有 Worker 时的退路”直接调用它。

import { ensembleTransferables, mergeEnsembles, simulateEnsemble, type Ensemble } from './ensemble';
import { personalView } from './personal';
import { summarize } from './summary';
import { personalTransferables, summaryTransferables, type FromWorker, type ToWorker } from './workerProtocol';

export type Post = (msg: FromWorker, transfer?: ArrayBuffer[]) => void;

/** 新建一个处理器。返回的函数逐条处理消息（同步）。 */
export function createWorkerCore(post: Post): (msg: ToWorker) => void {
  // 汇总 Worker 的状态：当前 job 的分段结果和合并后的结果。
  let job = -1;
  let parts: (Ensemble | undefined)[] = [];
  let merged: Ensemble | null = null;

  const mergedFor = (j: number): Ensemble => {
    if (j !== job) throw new Error(`汇总 Worker 手里是第 ${job} 次推演，请求的是第 ${j} 次`);
    if (!merged) {
      const missing = parts.findIndex((p) => p === undefined);
      if (missing >= 0 || parts.length === 0) throw new Error(`第 ${j} 次推演的第 ${missing} 段结果还没到`);
      merged = mergeEnsembles(parts as Ensemble[]);
      parts = [];
    }
    return merged;
  };

  return (msg: ToWorker): void => {
    try {
      switch (msg.type) {
        case 'simulate': {
          const e = simulateEnsemble(msg.params, msg.opts, (done, total) => {
            if (done < total) post({ type: 'progress', job: msg.job, chunk: msg.chunk, done, total });
          });
          post({ type: 'simulated', job: msg.job, chunk: msg.chunk, ensemble: e }, ensembleTransferables(e));
          return;
        }
        case 'analysis-reset':
          job = msg.job;
          parts = new Array<Ensemble | undefined>(msg.chunks).fill(undefined);
          merged = null;
          return;
        case 'analysis-chunk':
          if (msg.job !== job || merged) return;                   // 过期的分段
          parts[msg.chunk] = msg.ensemble;
          return;
        case 'summarize': {
          const s = summarize(mergedFor(msg.job), msg.weights, msg.opts);
          post({ type: 'summary', job: msg.job, req: msg.req, summary: s }, summaryTransferables(s));
          return;
        }
        case 'personal': {
          const v = personalView(mergedFor(msg.job), msg.mix, msg.weights);
          post({ type: 'personal', job: msg.job, req: msg.req, view: v }, personalTransferables(v));
          return;
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const m = msg as { job: number; req?: number; chunk?: number };
      post({ type: 'error', job: m.job, req: m.req, chunk: m.chunk, message });
    }
  };
}
