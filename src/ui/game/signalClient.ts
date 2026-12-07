// signalClient.ts — 信号面板在主线程这一侧：管 Web Worker、结果缓存、取消与出错；给 SignalPanel.tsx 一个钩子。
//
// 【输入】种子、全部季度读数和日志里公开的世界线事件（sim/selectors.signalPanelInput）。读数和事件按周排成一条时间线
//   （signalWorkerCore.timelineOf），“前缀”都指时间线的前缀。
// 【缓存】按输入指纹（signalWorkerCore.readingPrefixKeys：种子 + 项数 + 累积指纹）存最近 SIGNAL_CACHE_MAX 份结果，包括分段算出的
//   部分结果（前缀上的精确后验）。同一组输入（切页签回来、读档回到同一时刻）直接用缓存，不重算。
// 【显示】只显示当前这一局（同种子）、输入是当前输入前缀的结果里最长的那个：新读数或新事件在算时旧结果照常显示；换了一局立刻清空；
//   读了更早的档时不显示用“未来”读数算出的结果。状态行写显示的结果截至哪天、比最新读数落后几个季度（panelLag）。
// 【请求】同时最多一个在算、一个排队（只留最新的）。新输入是在算那组的延续（同种子、以它为前缀）时等它算完再接着算
//   （Worker 里的增量缓存接得上）；否则（换了局、读了别的档）terminate 掉 Worker、新开一个从头算。Worker 在页签切走后保留。
// 【出错】Worker 起不来、脚本出错或推断抛错：记下中文原因，旧结果照常显示，界面给“重试”。不退回主线程算（会卡住游戏）。

import { useEffect, useReducer } from 'preact/hooks';
import type { PublicWorldEvent, SignalPanelResult } from '../../forecast/signalPanel';
import type { SignalReading } from '../../sim/signals';
import { readingCountsOf, readingPrefixKeys, timelineOf, type SignalFromWorker, type SignalToWorker } from './signalWorkerCore';

/** Worker 的最小接口（测试里用假的）。 */
export interface SignalWorkerLike {
  postMessage(msg: SignalToWorker): void;
  onmessage: ((ev: { data: SignalFromWorker }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  terminate(): void;
}

/** 最多缓存几份结果（含部分结果）。 */
export const SIGNAL_CACHE_MAX = 16;

export const NO_WORKER_MESSAGE = '这个浏览器开不了后台线程（Web Worker）。信号面板的推断很慢，不放在主线程上算，以免卡住游戏。';

export interface SignalPanelShown {
  result: SignalPanelResult;
  /** 结果覆盖的读数组数（前缀长度）。 */
  count: number;
  /** 结果截至哪一天：覆盖的最后一组读数的游戏日；一组读数都没用（先验）时为 null。 */
  asOfDay: number | null;
}

/** 状态行要的数（界面层算，不进状态、不进存档）。 */
export interface SignalPanelLag {
  /** 显示的结果截至哪一天（游戏日；先验为 null）。 */
  asOfDay: number | null;
  /** 比最新读数落后几个季度：还没算进去的读数组数（每季度一组）。 */
  lagQuarters: number;
}

/** 显示的结果截至哪一天、比最新读数落后几个季度；没有可显示的结果时为 null。 */
export function panelLag(snap: Pick<SignalPanelSnapshot, 'shown' | 'wantedCount'>): SignalPanelLag | null {
  if (!snap.shown) return null;
  return { asOfDay: snap.shown.asOfDay, lagQuarters: Math.max(0, snap.wantedCount - snap.shown.count) };
}

export interface SignalPanelSnapshot {
  /** 快照对应的那一局的种子（还没收到输入为 null）。 */
  seed: number | null;
  /** 正在显示的结果；没有可显示的为 null。 */
  shown: SignalPanelShown | null;
  /** 当前一共几组读数。 */
  wantedCount: number;
  /** 当前读数的结果还没算出来（且没出错）。 */
  busy: boolean;
  /** 分段计算的进度（已算到第几组 / 一共几组）；没有为 null。 */
  progress: { done: number; total: number } | null;
  /** 出错的原因；没出错为 null。 */
  error: string | null;
}

interface Want {
  seed: number;
  readings: SignalReading[];
  /** 公开事件（null = 只用读数）。 */
  events: PublicWorldEvent[] | null;
  /** keys[L] = 时间线前 L 项的缓存键；counts[L] = 其中有几组读数。 */
  keys: string[];
  counts: number[];
}
interface Job extends Want { id: number }

const EMPTY: SignalPanelSnapshot = { seed: null, shown: null, wantedCount: 0, busy: false, progress: null, error: null };

function lastKey(w: Want): string {
  return w.keys[w.keys.length - 1];
}

function workerErrorText(ev: unknown): string {
  const m = ev && typeof ev === 'object' && 'message' in ev ? (ev as { message: unknown }).message : null;
  return typeof m === 'string' && m ? `后台线程出错：${m}` : '后台线程出错';
}

export class SignalPanelClient {
  private worker: SignalWorkerLike | null = null;
  private job: Job | null = null;
  private queued: Want | null = null;
  private want: Want | null = null;
  private readonly cache = new Map<string, SignalPanelResult>();
  private progress: { done: number; total: number } | null = null;
  private error: string | null = null;
  private snap: SignalPanelSnapshot = EMPTY;
  private readonly listeners = new Set<() => void>();
  private nextId = 1;

  constructor(private readonly create: () => SignalWorkerLike) {}

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  getSnapshot(): SignalPanelSnapshot {
    return this.snap;
  }

  /**
   * 当前这一局的输入（种子、全部读数、公开事件；events 不给 = 只用读数）。每次渲染后调用；输入没变时什么也不做。
   * readings、events 交给本对象保管，调用方不要再改。
   */
  update(seed: number, readings: SignalReading[], events: PublicWorldEvent[] | null = null): void {
    const keys = readingPrefixKeys(seed, readings, events);
    if (this.want && lastKey(this.want) === keys[keys.length - 1]) return;
    const w: Want = { seed, readings, events, keys, counts: readingCountsOf(timelineOf(readings, events)) };
    this.want = w;
    this.error = null;
    if (this.cache.has(lastKey(w))) {
      this.queued = null;
      if (this.job && !this.continues(this.job, w)) this.cancel();
    } else if (!this.job) {
      this.start(w);
    } else if (this.continues(this.job, w)) {
      this.queued = w;
    } else {
      this.cancel();
      this.start(w);
    }
    this.refresh();
  }

  /** 出错后重试（新开一个 Worker）。 */
  retry(): void {
    const w = this.want;
    if (!w) return;
    this.error = null;
    if (!this.cache.has(lastKey(w)) && !this.job) this.start(w);
    this.refresh();
  }

  /** 关掉 Worker（测试、热更新用）。缓存保留。 */
  dispose(): void {
    this.cancel();
    this.refresh();
  }

  /** w 的输入是否以在算的那组为前缀（同种子、时间线前缀）：是的话等它算完，Worker 里的增量缓存接得上。 */
  private continues(job: Job, w: Want): boolean {
    const c = job.keys.length - 1;
    return job.seed === w.seed && c < w.keys.length && w.keys[c] === job.keys[c];
  }

  private start(w: Want): void {
    let worker: SignalWorkerLike;
    try {
      worker = this.ensureWorker();
    } catch (e) {
      this.job = null;
      this.error = e instanceof Error && e.message ? e.message : NO_WORKER_MESSAGE;
      return;
    }
    const id = this.nextId++;
    this.job = { ...w, id };
    this.progress = null;
    try {
      worker.postMessage({ type: 'posterior', id, seed: w.seed, readings: w.readings, events: w.events });
    } catch (e) {
      this.cancel();
      this.error = `后台线程收不到读数：${e instanceof Error ? e.message : String(e)}`;
    }
  }

  private ensureWorker(): SignalWorkerLike {
    if (this.worker) return this.worker;
    const w = this.create();
    w.onmessage = (ev) => this.onMessage(ev.data);
    w.onerror = (ev) => this.fail(workerErrorText(ev));
    this.worker = w;
    return w;
  }

  /** 丢掉在算的和排队的，terminate 掉 Worker（下次新开一个）。 */
  private cancel(): void {
    this.job = null;
    this.queued = null;
    this.progress = null;
    const w = this.worker;
    this.worker = null;
    if (w) {
      w.onmessage = null;
      w.onerror = null;
      w.terminate();
    }
  }

  private fail(message: string): void {
    this.cancel();
    this.error = message;
    this.refresh();
  }

  private onMessage(msg: SignalFromWorker): void {
    const job = this.job;
    if (!job || !msg || msg.id !== job.id) return;
    if (msg.type === 'error') {
      this.fail(`信号面板算不出来：${msg.message}`);
      return;
    }
    const key = job.keys[msg.items ?? msg.count];
    if (key !== undefined) this.put(key, msg.result);
    if (msg.type === 'partial') {
      this.progress = { done: msg.count, total: msg.total };
    } else {
      this.job = null;
      this.progress = null;
      const next = this.queued;
      this.queued = null;
      if (next && !this.cache.has(lastKey(next))) this.start(next);
    }
    this.refresh();
  }

  private put(key: string, r: SignalPanelResult): void {
    this.cache.delete(key);
    this.cache.set(key, r);
    while (this.cache.size > SIGNAL_CACHE_MAX) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.cache.delete(oldest.value);
    }
  }

  /** 重算快照并通知订阅者：显示与当前输入同种子、是其前缀的缓存结果里最长的那个。 */
  private refresh(): void {
    const w = this.want;
    let shown: SignalPanelShown | null = null;
    if (w) {
      for (let c = w.keys.length - 1; c >= 0; c--) {
        const r = this.cache.get(w.keys[c]);
        if (r) {
          // 正在显示的那份挪到最近使用，免得被新来的部分结果挤出缓存
          this.cache.delete(w.keys[c]);
          this.cache.set(w.keys[c], r);
          const count = w.counts[c];
          shown = { result: r, count, asOfDay: count > 0 ? w.readings[count - 1].day : null };
          break;
        }
      }
    }
    this.snap = {
      seed: w ? w.seed : null, shown, wantedCount: w ? w.readings.length : 0,
      busy: w !== null && this.error === null && !this.cache.has(lastKey(w)),
      progress: this.job ? this.progress : null, error: this.error,
    };
    for (const f of this.listeners) f();
  }
}

function createSignalWorker(): SignalWorkerLike {
  if (typeof Worker === 'undefined') throw new Error(NO_WORKER_MESSAGE);
  return new Worker(new URL('./signalWorker.ts', import.meta.url), { type: 'module', name: '信号面板' }) as unknown as SignalWorkerLike;
}

let shared: SignalPanelClient | null = null;

/** 全局唯一的信号面板客户端（第一次用时创建；Worker 等到第一次要算时才开）。 */
export function signalPanelClient(): SignalPanelClient {
  if (!shared) shared = new SignalPanelClient(createSignalWorker);
  return shared;
}

/**
 * 组件里用：把当前这一局的输入交给客户端，返回要显示的快照（Worker 有新结果时自动重渲染）。
 * 输入在渲染之后才交给客户端（effect 里），所以刚换局、刚读档、刚出新读数的那一帧快照可能还没跟上：种子对不上时什么都不显示，
 * 读数组数对不上时按“正在更新”返回（只留覆盖的组数不超过当前读数的旧结果）。
 */
export function useSignalPanel(seed: number | null, readings: SignalReading[] | null, events: PublicWorldEvent[] | null = null): SignalPanelSnapshot {
  const client = signalPanelClient();
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => client.subscribe(() => force(0)), [client]);
  useEffect(() => {
    if (seed !== null && readings) client.update(seed, readings, events);
  }, [client, seed, readings, events]);
  const snap = client.getSnapshot();
  if (seed === null || !readings) return EMPTY;
  if (snap.seed !== seed) return { seed, shown: null, wantedCount: readings.length, busy: true, progress: null, error: null };
  if (snap.wantedCount !== readings.length) {
    const shown = snap.shown && snap.shown.count <= readings.length ? snap.shown : null;
    return { ...snap, shown, wantedCount: readings.length, busy: true, progress: null, error: null };
  }
  return snap;
}
