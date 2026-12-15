// useForecast.ts — 推演报告页的状态：设置（存 localStorage）→ 抽参数 → Worker 池推进 → 汇总 → 观测加权 → 个人面板。
// 观测加权 = 读数（现实、假设、自己输入的）× 现实事件（REAL_EVENTS 截至 REALITY_SYNCED_THROUGH，forecast/events.ts）。现实事件和现实读数
// 一样总是生效；截止日早于推演起点、又没有现实事件时没有任何事件项，结果与只用读数逐位相同。
// 重计算全在 Worker 里；主线程只做抽参数（毫秒级）、观测加权（毫秒级）、预览汇总（不算轨迹带，几十毫秒）。

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { sampleEnsemble, type Ensemble } from '../../forecast/ensemble';
import { summarize, type EnsembleSummary } from '../../forecast/summary';
import { calibrate, type CalibrationResult, type Observation } from '../../forecast/calibrate';
import { eventLikelihood, type EventLikelihood } from '../../forecast/events';
import type { PersonalView } from '../../forecast/personal';
import { PRIORS, CATS } from '../../data/priors';
import { HYPOTHETICAL_READINGS, READINGS, REAL_EVENTS, REALITY_SYNCED_THROUGH, validateReading } from '../../data/observations';
import { applyBeliefs, beliefsKey, chooseBeliefs, cleanBeliefs, type BeliefSpec, type Beliefs } from './beliefs';
import { PREVIEW_FRACTIONS, REPORT_RUNS, REPORT_SEED, modelFingerprint } from './config';
import { headlineQuantiles, sensitivityRanking } from './liveAdapter';
import { HEADLINE_KEYS } from './labels';
import { loadBaseline, loadSettings, saveBaseline, saveSettings, type ReportSettings, type StoredReading } from './storage';
import { createBrowserPool, type PoolInfo } from './workerFactory';

/** 信念前后对比用的里程碑。 */
export const SHIFT_KEYS = [...HEADLINE_KEYS, 'COG50'];

export interface RunTimings {
  /** 从开始到第一次预览，毫秒。 */
  preview: number | null;
  /** 推进完成。 */
  simulated: number | null;
  /** 完整汇总（含轨迹带）完成。 */
  summarized: number | null;
}

export interface RunMeta {
  n: number;
  seed: number;
  tEnd: number;
  workers: number;
  realWorkers: boolean;
  inlineWorkers: number;
  hardwareConcurrency: number | null;
  chunks: number;
  timings: RunTimings;
}

export interface ActiveReading { obs: Observation; kind: 'real' | 'hypothetical' | 'custom'; uid?: string }

/** 观测加权的结果：calibrate 的结果（used 只数读数），加上一起生效的事件似然（算不了时为 null，只用读数）。 */
export type ForecastCalibration = CalibrationResult & { events: EventLikelihood | null };

/** 进了似然的事件项有几项。 */
export const eventTermCount = (c: ForecastCalibration | null): number => c?.events?.terms.length ?? 0;

/** 观测加权有没有生效：用上了读数或事件项，且没有退化。 */
export function calibrationApplies(c: ForecastCalibration | null): c is ForecastCalibration {
  return !!c && (c.used.length > 0 || eventTermCount(c) > 0) && !c.degenerate;
}

export interface ForecastState {
  settings: ReportSettings;
  update: (patch: Partial<ReportSettings>) => void;
  status: 'running' | 'summarizing' | 'done' | 'error';
  error: string | null;
  progress: number;
  meta: RunMeta | null;
  /** 推进完成的 Ensemble（预览阶段为 null）。 */
  ensemble: Ensemble | null;
  /** 预览（前缀子样本，不含轨迹带）。 */
  preview: { summary: EnsembleSummary; lines: number } | null;
  /** 先验（等权）的完整汇总。 */
  priorSummary: EnsembleSummary | null;
  /** 观测加权后的完整汇总（没有生效的观测时为 null）。 */
  updatedSummary: EnsembleSummary | null;
  updatedPending: boolean;
  /** 报告各节用的汇总：有观测时是加权后的，否则是先验的，再没有就是预览。 */
  current: EnsembleSummary | null;
  /** 观测加权的结果（没有生效的读数，也没有事件项时为 null）。 */
  calibration: ForecastCalibration | null;
  /** 观测给出的权重（null = 没有生效的观测）。个人面板用它。 */
  weights: Float64Array | null;
  /** 报告各节用的权重：与 current 一致（加权汇总还没回来时仍是 null）。 */
  reportWeights: Float64Array | null;
  active: ActiveReading[];
  beliefSpecs: BeliefSpec[];
  /** 生效的信念（与默认不同的项）。 */
  beliefs: Beliefs;
  /** 默认先验的头条里程碑 [p10, p50, p90]（不含观测更新）；还没有时为 null。 */
  baseline: Record<string, number[]> | null;
  /** 当前先验的头条里程碑（不含观测更新）。 */
  mine: Record<string, number[]> | null;
  personal: PersonalView | null;
  personalPending: boolean;
}

let poolInfo: PoolInfo | null = null;
function getPool(): PoolInfo {
  if (!poolInfo) poolInfo = createBrowserPool();
  return poolInfo;
}

/** 离开报告页再回来时直接复用上次的结果（同一组设置）。 */
interface RunCache {
  runKey: string; job: number; ensemble: Ensemble; priorSummary: EnsembleSummary | null; meta: RunMeta;
}
let runCache: RunCache | null = null;
const baselineMem = new Map<string, Record<string, number[]>>();

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : 0);

function readingsFrom(settings: ReportSettings, tEnd: number): { active: ActiveReading[]; invalid: string[] } {
  const active: ActiveReading[] = READINGS.map((obs) => ({ obs, kind: 'real' as const }));
  for (const obs of HYPOTHETICAL_READINGS) if (settings.hypotheticals.includes(obs.id)) active.push({ obs, kind: 'hypothetical' });
  const invalid: string[] = [];
  for (const r of settings.readings) {
    const v = validateReading(r.input, tEnd);
    if (v.ok) active.push({ obs: { ...v.observation, id: `${v.observation.id}#${r.uid}` }, kind: 'custom', uid: r.uid });
    else invalid.push(r.uid);
  }
  return { active, invalid };
}

export function useForecast(): ForecastState {
  const [settings, setSettings] = useState<ReportSettings>(loadSettings);
  const update = (patch: Partial<ReportSettings>) => setSettings((s) => ({ ...s, ...patch }));
  useEffect(() => saveSettings(settings), [settings]);

  // ---- 先验与运行键
  const [ranking, setRanking] = useState<string[]>([]);
  const beliefSpecs = useMemo(() => chooseBeliefs(PRIORS, ranking), [ranking]);
  const beliefs = useMemo(() => cleanBeliefs(settings.beliefs, beliefSpecs), [settings.beliefs, beliefSpecs]);
  const bKey = beliefsKey(beliefs);
  const fp = useMemo(modelFingerprint, []);
  const runKey = `${REPORT_RUNS}|${REPORT_SEED}|${settings.horizon}|${fp}|${bKey}`;
  const baseKey = `${REPORT_RUNS}|${REPORT_SEED}|${settings.horizon}|${fp}`;

  const cached = runCache && runCache.runKey === runKey ? runCache : null;
  const [status, setStatus] = useState<ForecastState['status']>(cached ? (cached.priorSummary ? 'done' : 'summarizing') : 'running');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(cached ? 1 : 0);
  const [meta, setMeta] = useState<RunMeta | null>(cached?.meta ?? null);
  const [run, setRun] = useState<{ job: number; ensemble: Ensemble } | null>(cached ? { job: cached.job, ensemble: cached.ensemble } : null);
  const [preview, setPreview] = useState<ForecastState['preview']>(null);
  const [priorSummary, setPriorSummary] = useState<EnsembleSummary | null>(cached?.priorSummary ?? null);
  const [baseline, setBaseline] = useState<Record<string, number[]> | null>(() => baselineMem.get(baseKey) ?? loadBaseline(baseKey));
  const startedFor = useRef<string | null>(cached ? runKey : null);

  // ---- 推进
  useEffect(() => {
    if (startedFor.current === runKey) return;
    startedFor.current = runKey;
    const info = getPool();
    const t0 = now();
    const timings: RunTimings = { preview: null, simulated: null, summarized: null };
    const tEnd = settings.horizon;
    setStatus('running'); setError(null); setProgress(0); setPreview(null); setRun(null); setPriorSummary(null);
    const params = sampleEnsemble(REPORT_RUNS, REPORT_SEED, { priors: applyBeliefs(PRIORS, beliefs) });
    let alive = true;
    info.pool.run(params, {
      simulate: { tEnd }, analysis: true,
      onProgress: (d, t) => { if (alive) setProgress(d / t); },
      previewFractions: PREVIEW_FRACTIONS,
      onPreview: (e, lines) => {
        if (!alive) return;
        const s = summarize(e, null, { bands: false });
        if (timings.preview === null) timings.preview = now() - t0;
        setPreview({ summary: s, lines });
      },
    }).then((r) => {
      if (!alive || !r) return;
      timings.simulated = now() - t0;
      const m: RunMeta = {
        n: r.ensemble.n, seed: REPORT_SEED, tEnd, workers: r.workers, realWorkers: info.realWorkers,
        inlineWorkers: info.pool.inlineCount, hardwareConcurrency: info.hardwareConcurrency, chunks: r.chunks, timings: { ...timings },
      };
      setRun({ job: r.job, ensemble: r.ensemble });
      setMeta(m);
      setStatus('summarizing');
      if (bKey === '') {
        const b = headlineQuantiles(r.ensemble, SHIFT_KEYS, null);
        baselineMem.set(baseKey, b); saveBaseline(baseKey, b); setBaseline(b);
      }
      runCache = { runKey, job: r.job, ensemble: r.ensemble, priorSummary: null, meta: m };
      return info.pool.summarize(r.job, null, {}).then((s) => {
        if (!alive) return;
        timings.summarized = now() - t0;
        const m2 = { ...m, timings: { ...timings } };
        setMeta(m2);
        setPriorSummary(s);
        setRanking(sensitivityRanking(s));
        setStatus('done');
        runCache = { runKey, job: r.job, ensemble: r.ensemble, priorSummary: s, meta: m2 };
      });
    }).catch((err: unknown) => {
      if (!alive) return;
      setError(err instanceof Error ? err.message : String(err));
      setStatus('error');
    });
    return () => { alive = false; };
    // runKey 已包含 horizon 与信念
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runKey]);

  // 离开页面时不关 Worker 池（回来时复用），但把正在进行的推进取消。
  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => () => { if (statusRef.current === 'running') getPool().pool.cancel(); }, []);

  // ---- 默认先验的基线（“我的信念”前后对比）：信念不是默认、又没有缓存时，等主推演汇总完再补跑一次。
  useEffect(() => {
    const mem = baselineMem.get(baseKey) ?? loadBaseline(baseKey);
    if (mem) { baselineMem.set(baseKey, mem); setBaseline(mem); return; }
    setBaseline(null);
    if (bKey === '' || status !== 'done') return;
    let alive = true;
    const info = getPool();
    info.pool.run(sampleEnsemble(REPORT_RUNS, REPORT_SEED), { simulate: { tEnd: settings.horizon }, analysis: false }).then((r) => {
      if (!r) return;
      const b = headlineQuantiles(r.ensemble, SHIFT_KEYS, null);
      baselineMem.set(baseKey, b); saveBaseline(baseKey, b);
      if (alive) setBaseline(b);
    }).catch(() => { /* 基线只是参考，失败就不显示 */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseKey, bKey, status]);

  const mine = useMemo(() => (run ? headlineQuantiles(run.ensemble, SHIFT_KEYS, null) : null), [run]);

  // ---- 观测加权
  const { active } = useMemo(() => readingsFrom(settings, settings.horizon), [settings.hypotheticals, settings.readings, settings.horizon]);
  const activeKey = active.map((a) => a.obs.id).join('|');
  const events = useMemo<EventLikelihood | null>(() => {
    if (!run) return null;
    try { return eventLikelihood(run.ensemble, REAL_EVENTS, REALITY_SYNCED_THROUGH); } catch { return null; }
  }, [run]);
  const calibration = useMemo<ForecastCalibration | null>(() => {
    if (!run || (active.length === 0 && !(events && events.terms.length > 0))) return null;
    try { return { ...calibrate(run.ensemble, active.map((a) => a.obs), events?.lik ?? null), events }; } catch { return null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, activeKey, events]);
  const weights = calibrationApplies(calibration) ? calibration.weights : null;

  const [updated, setUpdated] = useState<{ key: string; summary: EnsembleSummary } | null>(null);
  const updKey = run && weights ? `${run.job}|${activeKey}` : '';
  useEffect(() => {
    if (!run || !weights || status !== 'done') return;
    if (updated?.key === updKey) return;
    let alive = true;
    getPool().pool.summarize(run.job, weights, {}).then((s) => { if (alive) setUpdated({ key: updKey, summary: s }); }).catch(() => { /* 换了推演，丢弃 */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updKey, status]);
  const updatedSummary = weights && updated?.key === updKey ? updated.summary : null;

  // ---- 个人面板
  const mixArr = CATS.map((c) => settings.mix[c.key] ?? 0);
  const mixKey = mixArr.join(',');
  const [personal, setPersonal] = useState<{ key: string; view: PersonalView } | null>(null);
  const pKey = run ? `${run.job}|${updKey}|${mixKey}` : '';
  useEffect(() => {
    if (!run || status !== 'done' || !mixArr.some((x) => x > 0)) return;
    if (personal?.key === pKey) return;
    let alive = true;
    getPool().pool.personal(run.job, mixArr, weights).then((v) => { if (alive) setPersonal({ key: pKey, view: v }); }).catch(() => { /* 丢弃 */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pKey, status]);

  const current = (weights ? updatedSummary : null) ?? priorSummary ?? preview?.summary ?? null;

  return {
    settings, update, status, error, progress, meta,
    ensemble: run?.ensemble ?? null,
    preview, priorSummary, updatedSummary, updatedPending: !!weights && !updatedSummary,
    current, calibration, weights, reportWeights: updatedSummary ? weights : null, active, beliefSpecs, beliefs, baseline, mine,
    personal: personal?.view ?? null, personalPending: !!run && personal?.key !== pKey,
  };
}

export type { StoredReading };
