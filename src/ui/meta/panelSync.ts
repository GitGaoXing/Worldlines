// panelSync.ts — 让信号面板在后台跟上这一局，并把结果写进侧缓存（M5 设计 11.2 方案 c）：
// - 季度读数或公开事件变了就把面板输入交给 signalClient（不必等玩家打开信号面板）；客户端按输入指纹去重、停更后不再算。
// - 每收到一份面板结果（含分段的部分结果）写一条紧凑摘要进 ems.panel.<局>（panelCache.writeResult）。
// - 年终里程碑题开题时（待决决策是这道题）向 Worker 要面板答题者的概率，连同数据截止日写进 answers[题 id]。
// 只在界面层：读 GameState 的公开部分（selectors.signalPanelInput），不写 GameState，墙钟与随机数都不碰。

import type { GameStore } from '../game/store';
import type { SignalPanelClient } from '../game/signalClient';
import { readingPrefixKeys } from '../game/signalWorkerCore';
import { signalPanelInput } from '../../sim/selectors';
import { questionKind } from '../../sim/signals';
import type { GameState } from '../../sim/state';
import type { PanelCache } from './panelCache';
import { panelInputAtDay } from './panelFreeze';
import { runKeyOf } from './runMeta';

/** 同一道题面板答题者最多要几次（Worker 被换掉、出错时重要）。界面护栏。 */
const ANSWER_MAX_TRIES = 3;

/** 面板输入有没有变的便宜签名（种子、局、读数组数与最后一组的日子、已宣布的事件数）。 */
function inputSignature(s: GameState): string {
  const rs = s.signals.readings;
  const last = rs.length > 0 ? rs[rs.length - 1].day : -1;
  return `${s.seed}|${s.run.id ?? ''}|${s.run.index}|${rs.length}|${last}|${s.events.announced.length}`;
}

/** 当前待决的年终里程碑题（没有为 null）。 */
export function pendingMilestoneQuestion(s: GameState): GameState['signals']['questions'][number] | null {
  const d = s.events.pending;
  if (d === null || d.kind !== 'forecastQuestion') return null;
  const q = s.signals.questions.find((x) => x.decisionId === d.id);
  return q !== undefined && questionKind(q) === 'milestone' && !q.resolved ? q : null;
}

/**
 * 某一天的面板答题请求的输入（揭晓页补算与开题时同一个函数）：那天的面板输入（停更截断后）、它的前缀键、数据截止日。
 */
export function answerInputAtDay(s: GameState, askedDay: number): {
  readings: ReturnType<typeof signalPanelInput>['readings']; events: ReturnType<typeof signalPanelInput>['events'] | null; key: string; asOfDay: number;
} {
  const inp = signalPanelInput(s);
  const fr = panelInputAtDay(inp.readings, inp.events, askedDay);
  const keys = readingPrefixKeys(s.seed, fr.readings, fr.events);
  const asOfDay = fr.readings.length > 0 ? fr.readings[fr.readings.length - 1].day : -1;
  return { readings: fr.readings, events: fr.events, key: keys[keys.length - 1], asOfDay };
}

export interface PanelSyncDeps {
  store: GameStore;
  client: SignalPanelClient;
  cache: PanelCache;
  /** 是否在后台驱动面板（默认是；测试里可以关掉只测答题与写缓存）。 */
  drive?: boolean;
}

/** 开始同步；返回停止函数。 */
export function startPanelSync({ store, client, cache, drive = true }: PanelSyncDeps): () => void {
  let sig = '';
  const tries = new Map<string, number>();
  const inFlight = new Set<string>();

  client.setResultSink((r) => {
    const s = store.state;
    if (s === null || s.seed !== r.seed) return;
    cache.writeResult(runKeyOf(s), s.seed, { asOfDay: r.asOfDay, count: r.count, key: r.key, result: r.result });
  });

  const askPending = (s: GameState): void => {
    const q = pendingMilestoneQuestion(s);
    if (q === null) return;
    const rk = runKeyOf(s);
    const tag = `${rk}|${q.id}|${q.askedDay}`;
    if (inFlight.has(tag) || (tries.get(tag) ?? 0) >= ANSWER_MAX_TRIES) return;
    const old = cache.read(rk)?.answers[q.id];
    if (old !== undefined && !old.late && old.key === q.key && old.askedDay === q.askedDay) { tries.set(tag, ANSWER_MAX_TRIES); return; }
    const inp = answerInputAtDay(s, q.askedDay);
    const seed = s.seed;
    inFlight.add(tag);
    tries.set(tag, (tries.get(tag) ?? 0) + 1);
    client.requestAnswer({ seed, readings: inp.readings, events: inp.events, key: q.key, askedDay: q.askedDay, deadlineT: q.deadlineT })
      .then((r) => {
        inFlight.delete(tag);
        tries.set(tag, ANSWER_MAX_TRIES);
        cache.writeAnswer(rk, seed, q.id, { p: r.p, asOfDay: inp.asOfDay, k: inp.key, key: q.key, askedDay: q.askedDay, deadlineT: q.deadlineT });
      })
      .catch(() => { inFlight.delete(tag); });
  };

  const check = (): void => {
    const s = store.state;
    if (s === null) { sig = ''; return; }
    if (drive) {
      const next = inputSignature(s);
      if (next !== sig) {
        sig = next;
        const inp = signalPanelInput(s);
        client.update(inp.seed, inp.readings, inp.events);
      }
    }
    askPending(s);
  };

  const unsub = store.subscribe(check);
  check();
  return () => { unsub(); client.setResultSink(null); };
}
