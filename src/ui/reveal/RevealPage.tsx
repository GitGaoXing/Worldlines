// RevealPage.tsx — 揭晓页的容器（这一局 run.over 之后 GameShell 挂它）：
// - 读侧缓存 wl.panel.<局>、跨局存档（第一次作答、洞见）；数据由 revealModel.buildRevealModel 拼好交给 RevealView。
// - 先验答题者：年终里程碑题的先验概率在推演 Worker 池里算（priorAnswerer.ts，固定条数与种子），算完写进侧缓存（下次打开不用再推演）。
// - 面板答题者：侧缓存里缺的、玩家答过的年终题，按出题那天的面板输入逐题在信号面板 Worker 里补算（按出题日先后，增量缓存接得上），标“揭晓时补算”。
// - 两个参照都算完（或出错）后把这一局写进跨局存档（洞见每局只在第一次揭晓时发）；玩家等不及点“开始下一局”时按已有的参照写。
// 全部在界面层：不写 GameState。

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CatalogId } from '../../sim/meta';
import { clearCarriedOffline, gameStore, saves, useUiVersion } from '../game/session';
import { signalPanelClient } from '../game/signalClient';
import { kardashevToday } from '../game/EndingScreen';
import { createBrowserPool } from '../forecast/workerFactory';
import { computePriorRefs, priorAnswererTag } from '../forecast/priorAnswerer';
import { browserPanelCache, type PriorAnswerEntry } from '../meta/panelCache';
import { answerInputAtDay } from '../meta/panelSync';
import { metaSession, useMeta } from '../meta/metaSession';
import { runKeyOf, summaryForReveal } from '../meta/runMeta';
import { buildRevealModel, type RevealModel } from './revealModel';
import { RevealView, type RevealStatus } from './RevealView';
import { getLang, t as tr } from '../i18n/lang';
import { txView } from '../i18n/simText';

/** 把这一局写进跨局存档（已经写过就什么都不做）。 */
function recordReveal(m: RevealModel): void {
  const s = gameStore.state;
  if (s === null || m.insightRecorded) return;
  const sum = summaryForReveal(s, m.runKey, m.calibration);
  if (sum !== null) metaSession().recordReveal(sum);
}

export function RevealPage() {
  useUiVersion();
  const s = gameStore.state;
  const meta = useMeta();
  const cache = browserPanelCache();
  const runKey = s ? runKeyOf(s) : '';
  const [cacheVer, setCacheVer] = useState(0);
  const [prior, setPrior] = useState<Record<string, number | null> | null>(null);
  const [panelLate, setPanelLate] = useState<Record<string, number | null>>({});
  const [priorState, setPriorState] = useState<{ st: RevealStatus['prior']; progress: number | null; error: string | null }>({ st: 'idle', progress: null, error: null });
  const [panelError, setPanelError] = useState<string | null>(null);
  const [buyError, setBuyError] = useState<string | null>(null);
  const [confirmNext, setConfirmNext] = useState(false);
  const [tick, setTick] = useState(0);
  const panelBusy = useRef(false);
  const panelFailed = useRef(new Set<string>());

  const cacheData = useMemo(() => (s ? cache.read(runKey) : null), [s, runKey, cacheVer]);
  const m = useMemo(
    () => (s ? buildRevealModel({ s, meta, runKey, cache: cacheData, prior, panelLate }) : null),
    [s, meta, runKey, cacheData, prior, panelLate, getLang()],
  );
  const panelTodo = m ? m.needPanel.filter((r) => !panelFailed.current.has(r.q.id)) : [];

  // 先验答题者（推演 Worker 池；没有 Worker 时池子自己退回主线程分片）
  useEffect(() => {
    if (!s || !m || !m.needPrior || priorState.st !== 'idle') return;
    const qs = m.milestoneRefs.map((r) => ({ id: r.q.id, key: r.q.key, askedDay: r.q.askedDay, deadlineT: r.q.deadlineT }));
    let cancelled = false;
    let disposed = false;
    const { pool } = createBrowserPool();
    const dispose = () => { if (!disposed) { disposed = true; pool.dispose(); } };
    setPriorState({ st: 'running', progress: 0, error: null });
    computePriorRefs(qs, pool, { onProgress: (d, t) => { if (!cancelled) setPriorState({ st: 'running', progress: t > 0 ? d / t : null, error: null }); } })
      .then((refs) => {
        if (cancelled) return;
        const tag = priorAnswererTag();
        const entries: Record<string, PriorAnswerEntry> = {};
        for (const q of qs) entries[q.id] = { p: refs[q.id] ?? null, key: q.key, askedDay: q.askedDay, deadlineT: q.deadlineT, tag };
        cache.writePrior(runKey, s.seed, entries);
        setPrior(refs);
        setPriorState({ st: 'done', progress: null, error: null });
      })
      .catch((e: unknown) => { if (!cancelled) setPriorState({ st: 'error', progress: null, error: e instanceof Error ? e.message : String(e) }); })
      .finally(dispose);
    return () => { cancelled = true; dispose(); };
  }, [m?.needPrior, runKey]);

  // 面板答题者的补算（逐题，按出题日先后）
  useEffect(() => {
    if (!s || !m || panelBusy.current) return;
    const todo = panelTodo.slice().sort((a, b) => a.q.askedDay - b.q.askedDay);
    if (todo.length === 0) return;
    const r = todo[0];
    const at = answerInputAtDay(s, r.q.askedDay);
    panelBusy.current = true;
    signalPanelClient().requestAnswer({ seed: s.seed, readings: at.readings, events: at.events, key: r.q.key, askedDay: r.q.askedDay, deadlineT: r.q.deadlineT })
      .then((res) => {
        cache.writeAnswer(runKey, s.seed, r.q.id, {
          p: res.p, asOfDay: at.asOfDay, k: at.key, key: r.q.key, askedDay: r.q.askedDay, deadlineT: r.q.deadlineT, late: true,
        });
        setPanelLate((x) => ({ ...x, [r.q.id]: res.p }));
        setCacheVer((v) => v + 1);
      })
      .catch((e: unknown) => {
        panelFailed.current.add(r.q.id);
        setPanelError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => { panelBusy.current = false; setTick((t) => t + 1); });
  }, [m, tick]);

  // 两个参照都有了结果（或出错）：写进跨局存档（每局一次）
  const priorSettled = m !== null && (!m.needPrior || priorState.st === 'done' || priorState.st === 'error');
  useEffect(() => {
    if (m && !m.insightRecorded && priorSettled && panelTodo.length === 0) recordReveal(m);
  }, [m, priorSettled, panelTodo.length]);

  if (!s || !m) {
    return <div class="reveal"><div class="reveal__inner"><p class="body-text">{tr('这一局还没有结局，不能揭晓。', 'This run has no ending yet and cannot be revealed.')}</p></div></div>;
  }

  const status: RevealStatus = {
    prior: priorState.st, priorProgress: priorState.progress, priorError: priorState.error, panelLeft: panelTodo.length, panelError,
  };
  const buy = (id: CatalogId) => setBuyError(metaSession().buy(id) ? metaSession().saveError() : tr('洞见不够，或者已经解锁过了。', 'Not enough insight, or already unlocked.'));
  const nextRun = () => {
    if (!confirmNext) { setConfirmNext(true); return; }
    recordReveal(m);   // 等不及参照算完：按已有的参照写（已经写过就不动）
    saves.stopAutosave();
    saves.clear();
    clearCarriedOffline();
    gameStore.clear();
  };
  const pending = !m.insightRecorded && (!priorSettled || panelTodo.length > 0);

  const footer = (
    <div class="reveal__footer">
      <button type="button" class={`btn ${confirmNext ? 'btn--danger' : 'btn--primary'}`} onClick={nextRun}>
        {confirmNext ? tr('再点一次：删除这一局的存档，回到开局页', 'Tap again: delete this run’s save and return to the start page') : tr('开始下一局', 'Start the next run')}
      </button>
      {confirmNext && (
        <p class="fineprint">{tr(<>这一局的存档与年度检查点会删除；揭晓记录、洞见和每道题第一次的作答留在跨局存档里。{pending ? tr('参照答题者还没算完，现在离开就按已经算出来的参照记校准分。', 'The reference answerers are not finished; if you leave now, calibration is scored against those already computed.') : ''}</>, <>This run’s save and yearly checkpoints will be deleted. The reveal record, insight and first answers stay in the cross-run save. {pending ? tr('参照答题者还没算完，现在离开就按已经算出来的参照记校准分。', 'The reference answerers are not finished; if you leave now, calibration is scored against those already computed.') : ''}</>)}
        </p>
      )}
    </div>
  );

  return <RevealView m={txView(m)} meta={meta} status={status} kToday={kardashevToday(s)} onBuy={buy} buyError={buyError} footer={footer} />;
}
