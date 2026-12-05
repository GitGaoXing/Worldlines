import { describe, expect, it } from 'vitest';
import { mergeEnsembles, sampleEnsemble, simulateEnsemble, type Ensemble } from '../src/forecast/ensemble';
import { summarize } from '../src/forecast/summary';
import { personalView } from '../src/forecast/personal';
import { createWorkerCore } from '../src/forecast/workerCore';
import { chunkSizeFor, planChunks, type FromWorker } from '../src/forecast/workerProtocol';
import { ForecastPool, defaultWorkerCount } from '../src/ui/forecast/pool';
import { createInlineWorker } from '../src/ui/forecast/inlineWorker';

const T_END = 2040;
const params = sampleEnsemble(45, 777);
const whole = simulateEnsemble(params, { tEnd: T_END });

/** 用 workerCore 逐段推进（不经过真 Worker），order 决定各段的完成顺序。 */
function runChunks(size: number, order: 'forward' | 'reverse'): Ensemble {
  const chunks = planChunks(params.length, size);
  const parts: Ensemble[] = [];
  const handle = createWorkerCore((msg: FromWorker) => { if (msg.type === 'simulated') parts[msg.chunk] = msg.ensemble; });
  const seq = order === 'forward' ? chunks : [...chunks].reverse();
  for (const c of seq) handle({ type: 'simulate', job: 1, chunk: c.index, params: params.slice(c.start, c.end), opts: { tEnd: T_END } });
  return mergeEnsembles(parts);
}

describe('chunk plan', () => {
  it('covers every line exactly once, in order', () => {
    for (const [n, s] of [[2000, 72], [10, 3], [5, 50], [1, 1]] as const) {
      const c = planChunks(n, s);
      expect(c[0].start).toBe(0);
      expect(c[c.length - 1].end).toBe(n);
      for (let i = 1; i < c.length; i++) expect(c[i].start).toBe(c[i - 1].end);
      c.forEach((x, i) => expect(x.index).toBe(i));
    }
  });
  it('chooses a sensible chunk size and worker count', () => {
    expect(chunkSizeFor(2000, 7)).toBe(72);
    expect(chunkSizeFor(2000, 1)).toBe(250);
    expect(chunkSizeFor(30, 8)).toBe(25);
    expect(defaultWorkerCount(8)).toBe(7);
    expect(defaultWorkerCount(32)).toBe(8);
    expect(defaultWorkerCount(1)).toBe(1);
    expect(defaultWorkerCount(undefined)).toBe(3);
  });
});

describe('chunk-and-merge', () => {
  it('gives bit-identical results for any chunking and completion order', () => {
    for (const size of [45, 20, 7, 1]) {
      for (const order of ['forward', 'reverse'] as const) {
        expect(runChunks(size, order), `size ${size} ${order}`).toEqual(whole);
      }
    }
  });

  it('the worker core summarizes the merged chunks exactly like summarize()', () => {
    const out: FromWorker[] = [];
    const handle = createWorkerCore((m) => out.push(m));
    const chunks = planChunks(params.length, 10);
    handle({ type: 'analysis-reset', job: 3, chunks: chunks.length });
    for (const c of [...chunks].reverse()) {
      handle({ type: 'analysis-chunk', job: 3, chunk: c.index, ensemble: simulateEnsemble(params.slice(c.start, c.end), { tEnd: T_END }) });
    }
    const w = new Float64Array(params.length).map((_, i) => (i % 3) + 1);
    handle({ type: 'summarize', job: 3, req: 1, weights: w, opts: {} });
    handle({ type: 'personal', job: 3, req: 2, mix: [1, 2, 0, 0, 1, 0], weights: null });
    handle({ type: 'summarize', job: 2, req: 3, weights: null, opts: {} });     // 过期的 job → 报错
    expect(out[0]).toEqual({ type: 'summary', job: 3, req: 1, summary: summarize(whole, w) });
    expect(out[1]).toEqual({ type: 'personal', job: 3, req: 2, view: personalView(whole, [1, 2, 0, 0, 1, 0], null) });
    expect(out[2].type).toBe('error');
  });
});

describe('ForecastPool (inline workers)', () => {
  it('merges to the same ensemble with 1 or 4 workers, previews a prefix, and summarizes off the main path', async () => {
    for (const k of [1, 4]) {
      const pool = new ForecastPool({ simWorkers: k, create: createInlineWorker, chunksPerWorker: 3 });
      const progress: number[] = [];
      const previews: number[] = [];
      const r = await pool.run(params, {
        simulate: { tEnd: T_END }, analysis: true,
        onProgress: (d) => progress.push(d), previewFractions: [0.3], onPreview: (e, lines) => { previews.push(lines); expect(e.n).toBe(lines); },
      });
      expect(r).not.toBeNull();
      expect(r!.ensemble).toEqual(whole);
      expect(progress[progress.length - 1]).toBe(params.length);
      expect(previews.length).toBeLessThanOrEqual(1);
      const s = await pool.summarize(r!.job, null, { bands: false });
      expect(s).toEqual(summarize(whole, null, { bands: false }));
      pool.dispose();
    }
  });

  it('a new run cancels the previous one and reuses the workers', async () => {
    const pool = new ForecastPool({ simWorkers: 2, create: createInlineWorker });
    const other = sampleEnsemble(20, 99);
    const first = pool.run(params, { simulate: { tEnd: T_END }, analysis: true });
    const second = pool.run(other, { simulate: { tEnd: T_END }, analysis: true });
    expect(await first).toBeNull();
    const r = await second;
    expect(r!.ensemble).toEqual(simulateEnsemble(other, { tEnd: T_END }));
    const s = await pool.summarize(r!.job, null, { bands: false, sensitivity: false });
    expect(s.n).toBe(20);
    pool.dispose();
  });

  it('falls back to an inline worker when a worker errors', async () => {
    let made = 0;
    const broken = () => {
      made++;
      const w = createInlineWorker();
      const post = w.postMessage.bind(w);
      // 第一个推进 Worker 一收到消息就报错
      if (made === 1) w.postMessage = () => setTimeout(() => w.onerror?.(new Error('boom')), 0);
      else w.postMessage = post;
      return w;
    };
    const pool = new ForecastPool({ simWorkers: 2, create: broken });
    const r = await pool.run(params, { simulate: { tEnd: T_END }, analysis: false });
    expect(r!.ensemble).toEqual(whole);
    expect(pool.inlineCount).toBe(1);
    pool.dispose();
  });
});
