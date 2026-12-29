// session.ts — 浏览器里的游戏会话：唯一的仓库实例、存档管理器、读档前的检查、Preact 钩子、开发模式的调试入口。
//
// 用法（组件里）：
//   const bar = useGame(selectStatusBar);       // 没开局时为 null；选择器必须是模块级的稳定函数（缓存按函数身份）
//   const meta = useGameMeta();                 // 流速、是否被决策挡住、最近一次行动的错误
//   gameStore.dispatch(action)                  // 或用 ActionButton / useAction（自动显示错误）
//
// 重渲染节流：模拟每推进一天仓库就通知一次；这里把 'tick' 通知合并成每 RENDER_INTERVAL_MS 最多一次，
// 行动、换速、读档立即刷新。同一次刷新里，同一个选择器只算一次（多个组件共用结果）。

import { useEffect, useReducer } from 'preact/hooks';
import { createGameStore, type ChangeReason, type GameStore, type Speed, type ActionError } from './store';
import { createSaveManager, type SaveManager } from '../../save/storage';
import type { LoadResult } from '../../save/codec';
import { advanceOffline, carriedOfflineMsFrom, type OfflineReport } from '../../save/offline';
import type { GameState } from '../../sim/state';
import type { RunLoadout } from '../../sim/meta';
import * as selectors from '../../sim/selectors';
import { metaSession } from '../meta/metaSession';
import { makeRunId, nextRunIndex, questionIdentity, runKeyOf } from '../meta/runMeta';
import { browserPanelCache } from '../meta/panelCache';
import { startPanelSync } from '../meta/panelSync';
import { signalPanelClient } from './signalClient';
import { getLang, t as tr, type Lang } from '../i18n/lang';
import { txView } from '../i18n/simText';

/** 运行中两次重渲染之间的最短间隔，毫秒（每秒最多 4 次）。 */
export const RENDER_INTERVAL_MS = 250;

/**
 * （M5 H5b）校准只认第一次作答：玩家回答预测题（或选“不作答”）成功后，把 {局, 题, p} 写进跨局存档的 firstAnswers；
 * 读档后重答不改（runMeta.withFirstAnswer）。挂在仓库的派发这一层，答题界面不用管。
 */
function recordFirstAnswer(s: GameState, qid: string, p: number | null): void {
  const q = s.signals.questions.find((x) => x.id === qid);
  if (q === undefined) return;
  metaSession().recordFirstAnswer(runKeyOf(s), questionIdentity(q), p);
}

/** 开发模式下模块热更新时沿用原来的仓库，不把正在玩的局丢掉（生产构建里 import.meta.hot 不存在）。 */
const hotData = import.meta.hot?.data as { store?: GameStore } | undefined;
export const gameStore: GameStore = hotData?.store ?? createGameStore({ onForecastAnswer: recordFirstAnswer });
if (hotData) hotData.store = gameStore;

// （M5 H5b）×64 跟着跨局存档的 speed64 走（第一次揭晓之后免费解锁；导入别的跨局存档时也跟着变）
gameStore.setSpeed64Unlocked(metaSession().get().unlocks.speed64);
metaSession().subscribe(() => gameStore.setSpeed64Unlocked(metaSession().get().unlocks.speed64));

// （M5 H5b）信号面板在后台跟上这一局、写侧缓存、年终里程碑题开题时要面板答题者的概率（只在有 Web Worker 的浏览器里）
if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
  startPanelSync({ store: gameStore, client: signalPanelClient(), cache: browserPanelCache() });
}

/**
 * （M5 H5b）开新的一局：局 id 用墙钟与随机数生成（只在界面层），第几局从跨局存档算，loadout 由开局页校验过（runMeta.assembleLoadout）。
 * 清掉旧局的存档与年度检查点，开局后立刻存一次，并在跨局存档里记下进行中的局。
 */
export function startNewRun(seed: number, loadout: RunLoadout): void {
  const meta = metaSession().get();
  const rand = new Uint32Array(1);
  crypto.getRandomValues(rand);
  const runId = makeRunId(Date.now(), rand[0]);
  saves.clear(); // 旧局的年度检查点不属于新局
  clearCarriedOffline();
  gameStore.newGame(seed, { loadout, runId, runIndex: nextRunIndex(meta) });
  saves.saveNow();
  metaSession().setActiveRun(runId);
}

/**
 * 离线推进跨阶段停下时没用掉的现实毫秒（离线报告的 leftoverMs）：存档的 savedAt 往前挪这么多，下次继续时这段时间照样算作“离线”
 * （按那时所在阶段的流速折算）。换局（新开局、读档）时清零。只在这一层读写墙钟。
 */
let carriedOfflineMs = 0;
export function clearCarriedOffline(): void { carriedOfflineMs = 0; }

export const saves: SaveManager = createSaveManager({ getState: () => gameStore.state, now: () => Date.now() - carriedOfflineMs });

// ---------------------------------------------------------------------------
// 节流的界面版本号
// ---------------------------------------------------------------------------

let uiVersion = 0;
let lastFlush = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const uiListeners = new Set<() => void>();

function flush(): void {
  if (timer !== null) { clearTimeout(timer); timer = null; }
  lastFlush = performance.now();
  uiVersion++;
  for (const f of uiListeners) f();
}

gameStore.subscribe((reason: ChangeReason) => {
  if (reason !== 'tick') { flush(); return; }
  const wait = RENDER_INTERVAL_MS - (performance.now() - lastFlush);
  if (wait <= 0) flush();
  else if (timer === null) timer = setTimeout(flush, wait);
});

/** 订阅节流后的刷新；返回当前界面版本号。 */
export function useUiVersion(): number {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const f = () => force(0);
    uiListeners.add(f);
    return () => { uiListeners.delete(f); };
  }, []);
  return uiVersion;
}

interface CacheEntry { v: number; state: GameState | null; lang: Lang; value: unknown }
const selectorCache = new WeakMap<object, CacheEntry>();

/** 用选择器读当前局。同一次刷新里结果被缓存；没开局时返回 null。模拟层写的中文在英文界面上已经译好（i18n/simText.ts）。 */
export function useGame<T>(selector: (s: GameState) => T): T | null {
  const v = useUiVersion();
  const s = gameStore.state;
  const lang = getLang();
  let c = selectorCache.get(selector);
  if (!c || c.v !== v || c.state !== s || c.lang !== lang) {
    c = { v, state: s, lang, value: s ? txView(selector(s)) : null };
    selectorCache.set(selector, c);
  }
  return c.value as T | null;
}

// ---------------------------------------------------------------------------
// 离线推进与离线报告（墙钟只在这一层读，传给 save/offline.ts 的是毫秒数）
// ---------------------------------------------------------------------------

let offlineReport: OfflineReport | null = null;

/** 界面上等玩家确认的离线报告；没有为 null。 */
export function useOfflineReport(): OfflineReport | null {
  useUiVersion();
  return txView(offlineReport);
}

/** 玩家看完离线报告。 */
export function dismissOfflineReport(): void {
  if (offlineReport === null) return;
  offlineReport = null;
  flush();
}

/**
 * 「继续」：读当前存档，按存档时间到现在的墙钟差离线推进（不足 OFFLINE_MIN_MS 不推进；上限见 offline.ts），
 * 成功后换成当前局、立刻存一次（免得刷新页面又按旧时间补推一次），有推进时留下离线报告。失败返回中文原因，现有的局不变。
 */
export function resumeWithOffline(): string | null {
  const r = saves.loadCurrent();
  if (!r.ok) return r.error;
  const savedAt = saves.savedAt();
  const elapsedMs = savedAt === null ? 0 : Math.max(0, Date.now() - savedAt);
  let report: OfflineReport | null = null;
  let loaded = r;
  if (elapsedMs > 0) {
    try {
      report = advanceOffline(r.state, elapsedMs);
    } catch {
      // 离线推进出错：丢掉推了一半的状态，从存档原样读回来
      const again = saves.loadCurrent();
      if (!again.ok) return again.error;
      loaded = again;
      report = null;
    }
  }
  // 先留下报告再换局：换局那次刷新里，报告弹层就已经在了。一天都没推进（比如存档里本来就有待决决策）就不出报告，
  // 决策弹层直接出来
  offlineReport = report !== null && report.stoppedBy !== 'none' && report.daysStepped > 0 ? report : null;
  const err = adoptLoad(loaded);
  if (err) { offlineReport = null; return err; }
  // 跨阶段停下：没补完的那段现实时间留到下次（G 的交接：savedAt 往前挪 leftoverMs）
  carriedOfflineMs = carriedOfflineMsFrom(report);
  saves.saveNow();
  return null;
}

export interface GameMeta {
  hasGame: boolean;
  speed: Speed;
  blocked: boolean;
  lastError: ActionError | null;
  /** 模拟层出错时的说明（见 store.fault）。 */
  fault: string | null;
}

export function useGameMeta(): GameMeta {
  useUiVersion();
  return { hasGame: gameStore.state !== null, speed: gameStore.speed, blocked: gameStore.isBlocked(), lastError: gameStore.lastError, fault: gameStore.fault };
}

// ---------------------------------------------------------------------------
// 读档
// ---------------------------------------------------------------------------

/** 读档前把界面要用的选择器都跑一遍：存档内容残缺时在这里失败，不会把现有的局换掉。 */
export function checkLoadable(s: GameState): string | null {
  try {
    // 全部单参数视图（新加的选择器加进 selectAllViews）。
    selectors.selectAllViews(s);
    return null;
  } catch (e) {
    return tr(`存档内容不完整，读不出来（${(e as Error).message}）`, `The save is incomplete and cannot be read (${(e as Error).message})`);
  }
}

/** 把一个读档结果换成当前局。失败时现有的局不变，返回中文原因；成功返回 null。 */
export function adoptLoad(r: LoadResult): string | null {
  if (!r.ok) return r.error;
  carriedOfflineMs = 0;
  const bad = checkLoadable(r.state);
  if (bad) return bad;
  gameStore.loadState(r.state);
  return null;
}

/** 界面层生成的随机种子（不进模拟层的随机数流；只作为 createInitialState 的输入）。 */
export function randomSeed(): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % 2_147_483_647;
}

// ---------------------------------------------------------------------------
// 调试入口：开发模式下挂到 window.__wl（生产构建里这段被整体去掉）
// ---------------------------------------------------------------------------

if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __wl: unknown }).__wl = {
    store: gameStore,
    saves,
    selectors,
    /** 快进 n 天（遇到决策停下）。 */
    ff: (n: number) => gameStore.advanceDays(n),
    /** 用默认选项回答当前决策。 */
    answerDefault: () => {
      const d = gameStore.state?.events.pending;
      return d ? gameStore.dispatch({ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId }) : null;
    },
    status: () => (gameStore.state ? selectors.selectStatusBar(gameStore.state) : null),
  };
}
