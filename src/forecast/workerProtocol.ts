// workerProtocol.ts — 推演 Worker 的消息协议和分片计划。纯类型与纯函数，主线程和 Worker 共用。
//
// 两种 Worker，同一个入口（worker.ts），按消息分工：
// - 推进：收到 simulate（一段连续的参数切片），simulateEnsemble 后把类型化数组转移回主线程。
// - 汇总：主线程把每段结果复制一份（analysis-chunk）转给它；之后的 summarize / personal 请求都在它手里的
//   合并结果上算，主线程不做重计算。合并一律按分片序号，所以结果与 Worker 个数无关。
//
// job：每次推演一个编号；新的推演开始后，旧编号的回复一律丢弃（取消）。req：同一 job 内的请求编号。

import type { Ensemble, SimulateOptions } from './ensemble';
import type { EnsembleSummary, SummarizeOptions } from './summary';
import type { PersonalView } from './personal';
import type { WorldParams } from '../data/priors';

export type ToWorker =
  /** 推进一段参数（第 chunk 段）。 */
  | { type: 'simulate'; job: number; chunk: number; params: WorldParams[]; opts: SimulateOptions }
  /** 汇总 Worker：开始接收第 job 次推演的 chunks 段结果（丢掉之前的）。 */
  | { type: 'analysis-reset'; job: number; chunks: number }
  /** 汇总 Worker：第 chunk 段的结果。 */
  | { type: 'analysis-chunk'; job: number; chunk: number; ensemble: Ensemble }
  /** 汇总 Worker：在全部分段合并后的结果上 summarize。weights 为 null 即等权。 */
  | { type: 'summarize'; job: number; req: number; weights: Float64Array | null; opts: SummarizeOptions }
  /** 汇总 Worker：个人面板。 */
  | { type: 'personal'; job: number; req: number; mix: number[]; weights: Float64Array | null };

export type FromWorker =
  | { type: 'progress'; job: number; chunk: number; done: number; total: number }
  | { type: 'simulated'; job: number; chunk: number; ensemble: Ensemble }
  | { type: 'summary'; job: number; req: number; summary: EnsembleSummary }
  | { type: 'personal'; job: number; req: number; view: PersonalView }
  | { type: 'error'; job: number; req?: number; chunk?: number; message: string };

export interface Chunk {
  /** 分片序号。 */
  index: number;
  /** 起止下标 [start, end)。 */
  start: number;
  end: number;
}

/** 把 n 条世界线按下标切成每段至多 size 条的连续分片。 */
export function planChunks(n: number, size: number): Chunk[] {
  const s = Math.max(1, Math.floor(size));
  const out: Chunk[] = [];
  for (let start = 0, i = 0; start < n; start += s, i++) out.push({ index: i, start, end: Math.min(n, start + s) });
  return out;
}

/** 分片大小：每个 Worker 大约 perWorker 段（负载均衡、早出预览），每段在 [min, max] 条之间。 */
export function chunkSizeFor(n: number, workers: number, perWorker = 4, min = 25, max = 250): number {
  const target = Math.ceil(n / Math.max(1, workers * perWorker));
  return Math.max(1, Math.min(n, Math.max(min, Math.min(max, target))));
}

/** 汇总结果里全部类型化数组的底层缓冲（回传时转移，免得复制）。 */
export function summaryTransferables(s: EnsembleSummary): ArrayBuffer[] {
  const set = new Set<ArrayBuffer>();
  if (s.bands) {
    set.add(s.bands.t.buffer as ArrayBuffer);
    for (const b of Object.values(s.bands.series)) {
      for (const a of [b.p10, b.p25, b.p50, b.p75, b.p90]) set.add(a.buffer as ArrayBuffer);
    }
  }
  return [...set];
}

/** 个人面板结果里的类型化数组缓冲。 */
export function personalTransferables(v: PersonalView): ArrayBuffer[] {
  const set = new Set<ArrayBuffer>([v.t.buffer as ArrayBuffer]);
  for (const b of [v.capable, v.displaced]) for (const a of [b.p10, b.p25, b.p50, b.p75, b.p90]) set.add(a.buffer as ArrayBuffer);
  return [...set];
}
