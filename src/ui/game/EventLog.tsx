// EventLog.tsx — 事件日志（最新的在前，按 tone 着色，带日期）和状态栏下方的新事件提示条。

import { useEffect, useRef, useState } from 'preact/hooks';
import { selectEventLog } from '../../sim/selectors';
import type { LogEntry, LogTone } from '../../sim/events';
import { gameStore, useGame } from './session';
import { t as tr } from '../i18n/lang';

type ShownEntry = LogEntry & { dateText: string };

/** 提示条停留的毫秒数。 */
export const TOAST_MS = 4500;
/** 日志列表最多显示几条。 */
const LOG_LIMIT = 50;

const TONE_LABELS: Readonly<Record<LogTone, string>> = { get good() { return tr('好消息', 'Good news'); }, get bad() { return tr('坏消息', 'Bad news'); }, info: '' };

const selectLog = (s: Parameters<typeof selectEventLog>[0]) => selectEventLog(s, LOG_LIMIT);

const keyOf = (e: LogEntry): string => String(e.seq);

export function EventLog() {
  const log = useGame(selectLog);
  if (!log) return null;
  if (log.length === 0) return <p class="fineprint">{tr('还没有事件。时间走起来以后，完工、发射、决策的结果都记在这里。', 'No events yet. Once time moves, completions, launches and the results of decisions are recorded here.')}</p>;
  return (
    <ol class="event-log" aria-label={tr('事件日志，最新的在前', 'Event log, newest first')}>
      {log.map((e) => (
        <li key={e.seq} class={`event event--${e.tone}`}>
          <span class="event__date num">{e.dateText}</span>
          <span class="event__text">
            {e.tone !== 'info' && <span class="sr-only">{TONE_LABELS[e.tone]}{tr('：', ': ')}</span>}
            {e.text}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** 新出现的好坏事件闪一条（info 不闪）。读档、新开一局时不闪旧事件。 */
export function EventToast() {
  const log = useGame(selectLog);
  const seen = useRef<{ state: unknown; key: string | null }>({ state: null, key: null });
  const [toast, setToast] = useState<{ entry: ShownEntry; more: number; n: number } | null>(null);

  useEffect(() => {
    if (!log) { seen.current = { state: null, key: null }; setToast(null); return; }
    const st = gameStore.state;
    const topKey = log.length > 0 ? keyOf(log[0]) : null;
    if (seen.current.state !== st) { seen.current = { state: st, key: topKey }; setToast(null); return; }
    if (topKey === seen.current.key) return;
    const fresh: ShownEntry[] = [];
    for (const e of log) {
      if (keyOf(e) === seen.current.key) break;
      if (e.tone !== 'info') fresh.push(e);
    }
    seen.current.key = topKey;
    if (fresh.length > 0) setToast((t) => ({ entry: fresh[0], more: fresh.length - 1, n: (t?.n ?? 0) + 1 }));
  }, [log]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [toast?.n]);

  return (
    <div class="toast-slot" aria-live="polite">
      {toast && (
        <button type="button" class={`toast toast--${toast.entry.tone}`} key={toast.n} onClick={() => setToast(null)} aria-label={tr(`${TONE_LABELS[toast.entry.tone]}：${toast.entry.text}。点按收起`, `${TONE_LABELS[toast.entry.tone]}: ${toast.entry.text}. Tap to dismiss`)}>
          <span class="toast__date num">{toast.entry.dateText}</span>
          <span class="toast__text">{toast.entry.text}</span>
          {toast.more > 0 && <span class="toast__more">{tr(<>另有 {toast.more} 条</>, <>{toast.more} more</>)}</span>}
        </button>
      )}
    </div>
  );
}
