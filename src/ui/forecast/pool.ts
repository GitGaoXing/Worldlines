// pool.ts — 主线程的推演 Worker 池。本身不碰 DOM：Worker 由调用方传进来的工厂创建（workerFactory.ts），
// 所以在 Node 里可以用 inlineWorker 整条链路测一遍。
//
// 设计：
// - 参数在主线程只抽一次（sampleEnsemble），按下标切成连续分片；空闲的推进 Worker 每次领一段（拉取式，自然负载均衡）。
// - 每段结果的类型化数组从 Worker 转移回来；全部到齐后按分片序号 mergeEnsembles，所以结果与 Worker 个数、完成顺序无关。
// - 预览：从第 0 段起连续完成的前缀够一定比例时合并一次交给 onPreview（前缀按下标取，是无偏的子样本）。
// - 取消：新的 run 让旧 job 作废。已经发出去的分段跑完后结果被丢弃（每个 Worker 至多浪费一段），Worker 不重建。
// - 汇总：另有一个汇总 Worker，主线程把每段结果复制一份转给它；summarize / personal 在它那里算，主线程不卡。
// - 退路：某个 Worker 报错（例如不支持模块 Worker）时换成主线程里的 inlineWorker，进行中的分段重新排队。

import { mergeEnsembles, type Ensemble, type SimulateOptions } from '../../forecast/ensemble';
import type { PersonalView } from '../../forecast/personal';
import type { EnsembleSummary, SummarizeOptions } from '../../forecast/summary';
import { chunkSizeFor, planChunks, type Chunk, type FromWorker, type ToWorker } from '../../forecast/workerProtocol';
import type { WorldParams } from '../../data/priors';
import { createInlineWorker, type WorkerLike } from './inlineWorker';

/** 推进 Worker 个数：留一个核给主线程，最多 8 个（再多手机上只会更热，内存也翻倍）。 */
export const MAX_SIM_WORKERS = 8;
export function defaultWorkerCount(hardwareConcurrency: number | undefined): number {
  const hc = hardwareConcurrency && hardwareConcurrency > 0 ? hardwareConcurrency : 4;
  return Math.max(1, Math.min(MAX_SIM_WORKERS, hc - 1));
}

export interface PoolConfig {
  /** 推进 Worker 个数。 */
  simWorkers: number;
  /** 创建一个 Worker（真 Worker 或 inlineWorker）。 */
  create: () => WorkerLike;
  /** Worker 出错时的替身；默认 inlineWorker。 */
  fallback?: () => WorkerLike;
  /** 每个 Worker 大约分到几段。 */
  chunksPerWorker?: number;
}

export interface RunOptions {
  simulate: SimulateOptions;
  /** 结果是否交给汇总 Worker（之后要 summarize / personal 的推演才需要）。 */
  analysis: boolean;
  onProgress?: (done: number, total: number) => void;
  /** 完成比例到这些值时各给一次预览（升序）。 */
  previewFractions?: readonly number[];
  onPreview?: (e: Ensemble, lines: number) => void;
}

export interface RunResult {
  ensemble: Ensemble;
  /** 这次推演的编号；summarize / personal 用它对上汇总 Worker 手里的数据。 */
  job: number;
  workers: number;
  chunks: number;
}

interface Slot { w: WorkerLike; busy: { job: number; chunk: number } | null; inline: boolean }

interface RunState {
  job: number;
  params: readonly WorldParams[];
  chunks: Chunk[];
  queue: number[];
  parts: (Ensemble | undefined)[];
  partial: Map<number, number>;
  completedLines: number;
  nextPreview: number;
  opts: RunOptions;
  resolve: (r: RunResult | null) => void;
  reject: (e: Error) => void;
}

interface Pending { resolve: (v: unknown) => void; reject: (e: Error) => void }

export class ForecastPool {
  readonly size: number;
  private readonly slots: Slot[];
  private analysis: WorkerLike;
  private analysisInline = false;
  private readonly fallback: () => WorkerLike;
  private readonly chunksPerWorker: number;
  private job = 0;
  private req = 0;
  private current: RunState | null = null;
  private readonly pending = new Map<number, Pending>();
  /** 汇总 Worker 当前持有的推演（出错重建时用来补发）。 */
  private analysisData: { job: number; ensemble: Ensemble | null } | null = null;
  private analysisLost = false;

  constructor(cfg: PoolConfig) {
    this.size = Math.max(1, Math.floor(cfg.simWorkers));
    this.fallback = cfg.fallback ?? createInlineWorker;
    this.chunksPerWorker = cfg.chunksPerWorker ?? 4;
    this.slots = [];
    for (let i = 0; i < this.size; i++) {
      const slot: Slot = { w: cfg.create(), busy: null, inline: false };
      this.wireSim(slot);
      this.slots.push(slot);
    }
    this.analysis = cfg.create();
    this.wireAnalysis();
  }

  /** 有几个 Worker 已退回主线程运行。 */
  get inlineCount(): number {
    return this.slots.filter((s) => s.inline).length + (this.analysisInline ? 1 : 0);
  }

  /** 推进一组参数。新的 run 会取消正在进行的 run（旧的 Promise 以 null 结束）。 */
  run(params: readonly WorldParams[], opts: RunOptions): Promise<RunResult | null> {
    this.cancel();
    const job = ++this.job;
    const n = params.length;
    const chunks = planChunks(n, chunkSizeFor(n, this.size, this.chunksPerWorker));
    if (opts.analysis) {
      this.analysisData = { job, ensemble: null };
      this.analysis.postMessage({ type: 'analysis-reset', job, chunks: chunks.length });
    }
    return new Promise<RunResult | null>((resolve, reject) => {
      this.current = {
        job, params, chunks, queue: chunks.map((c) => c.index), parts: new Array(chunks.length).fill(undefined),
        partial: new Map(), completedLines: 0, nextPreview: 0, opts, resolve, reject,
      };
      if (n === 0) { reject(new Error('没有世界线可推')); this.current = null; return; }
      opts.onProgress?.(0, n);
      this.dispatch();
    });
  }

  /** 取消正在进行的 run。 */
  cancel(): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    c.resolve(null);
  }

  summarize(job: number, weights: Float64Array | null, opts: SummarizeOptions = {}): Promise<EnsembleSummary> {
    return this.request<EnsembleSummary>((req) => ({ type: 'summarize', job, req, weights, opts }));
  }

  personal(job: number, mix: number[], weights: Float64Array | null): Promise<PersonalView> {
    return this.request<PersonalView>((req) => ({ type: 'personal', job, req, mix, weights }));
  }

  dispose(): void {
    this.cancel();
    for (const s of this.slots) s.w.terminate();
    this.analysis.terminate();
    for (const p of this.pending.values()) p.reject(new Error('Worker 池已关闭'));
    this.pending.clear();
  }

  // ---------------------------------------------------------------- 内部

  private request<T>(make: (req: number) => ToWorker): Promise<T> {
    if (this.analysisLost) this.resendAnalysis();
    const req = ++this.req;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(req, { resolve: resolve as (v: unknown) => void, reject });
      this.analysis.postMessage(make(req));
    });
  }

  private dispatch(): void {
    const c = this.current;
    if (!c) return;
    for (const slot of this.slots) {
      if (slot.busy || c.queue.length === 0) continue;
      const idx = c.queue.shift() as number;
      const ch = c.chunks[idx];
      slot.busy = { job: c.job, chunk: idx };
      slot.w.postMessage({ type: 'simulate', job: c.job, chunk: idx, params: c.params.slice(ch.start, ch.end), opts: c.opts.simulate });
    }
  }

  private wireSim(slot: Slot): void {
    slot.w.onmessage = (ev) => this.onSim(slot, ev.data);
    slot.w.onerror = () => this.replaceSim(slot);
  }

  private replaceSim(slot: Slot): void {
    try { slot.w.terminate(); } catch { /* 已经坏了 */ }
    slot.w = this.fallback();
    slot.inline = true;
    this.wireSim(slot);
    const b = slot.busy;
    slot.busy = null;
    const c = this.current;
    if (b && c && b.job === c.job) { c.partial.delete(b.chunk); c.queue.unshift(b.chunk); }
    this.dispatch();
  }

  private onSim(slot: Slot, msg: FromWorker): void {
    const c = this.current;
    switch (msg.type) {
      case 'progress':
        if (c && msg.job === c.job) { c.partial.set(msg.chunk, msg.done); this.reportProgress(c); }
        return;
      case 'simulated': {
        slot.busy = null;
        if (c && msg.job === c.job && c.parts[msg.chunk] === undefined) {
          c.parts[msg.chunk] = msg.ensemble;
          c.partial.delete(msg.chunk);
          c.completedLines += msg.ensemble.n;
          if (c.opts.analysis) this.analysis.postMessage({ type: 'analysis-chunk', job: c.job, chunk: msg.chunk, ensemble: msg.ensemble });
          this.reportProgress(c);
          if (c.completedLines >= c.params.length) this.finish(c);
          else this.maybePreview(c);
        }
        this.dispatch();
        return;
      }
      case 'error':
        slot.busy = null;
        if (c && msg.job === c.job) { this.current = null; c.reject(new Error(msg.message)); }
        this.dispatch();
        return;
      default:
        return;
    }
  }

  private reportProgress(c: RunState): void {
    let done = c.completedLines;
    for (const v of c.partial.values()) done += v;
    c.opts.onProgress?.(Math.min(done, c.params.length), c.params.length);
  }

  private maybePreview(c: RunState): void {
    const fr = c.opts.previewFractions;
    if (!fr || !c.opts.onPreview || c.nextPreview >= fr.length) return;
    let k = 0;
    while (k < c.parts.length && c.parts[k] !== undefined) k++;
    if (k === 0) return;
    const lines = c.chunks[k - 1].end;
    const n = c.params.length;
    let fire = false;
    while (c.nextPreview < fr.length && lines >= fr[c.nextPreview] * n) { c.nextPreview++; fire = true; }
    if (fire) c.opts.onPreview(mergeEnsembles(c.parts.slice(0, k) as Ensemble[]), lines);
  }

  private finish(c: RunState): void {
    this.current = null;
    const ensemble = mergeEnsembles(c.parts as Ensemble[]);
    if (c.opts.analysis && this.analysisData?.job === c.job) this.analysisData.ensemble = ensemble;
    c.resolve({ ensemble, job: c.job, workers: this.size, chunks: c.chunks.length });
  }

  private wireAnalysis(): void {
    this.analysis.onmessage = (ev) => {
      const msg = ev.data;
      if (msg.type !== 'summary' && msg.type !== 'personal' && msg.type !== 'error') return;
      if (msg.req === undefined) return;
      const p = this.pending.get(msg.req);
      if (!p) return;
      this.pending.delete(msg.req);
      if (msg.type === 'error') p.reject(new Error(msg.message));
      else p.resolve(msg.type === 'summary' ? msg.summary : msg.view);
    };
    this.analysis.onerror = () => {
      try { this.analysis.terminate(); } catch { /* 已经坏了 */ }
      this.analysis = this.fallback();
      this.analysisInline = true;
      this.wireAnalysis();
      this.analysisLost = true;
      for (const p of this.pending.values()) p.reject(new Error('汇总 Worker 出错，已改在主线程运行，请重试'));
      this.pending.clear();
      // 已经转过去的分段丢了；新的汇总 Worker 不认旧 job 的分段，推演结束后的第一个请求会把合并结果整体补发。
    };
  }

  private resendAnalysis(): void {
    const d = this.analysisData;
    if (!d || !d.ensemble) return;                                  // 推演还没结束：结束后的请求会再触发补发
    this.analysis.postMessage({ type: 'analysis-reset', job: d.job, chunks: 1 });
    this.analysis.postMessage({ type: 'analysis-chunk', job: d.job, chunk: 0, ensemble: d.ensemble });
    this.analysisLost = false;
  }
}
