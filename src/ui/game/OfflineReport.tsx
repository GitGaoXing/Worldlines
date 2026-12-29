// OfflineReport.tsx — 离线报告弹层：开局页点「继续」后，按墙钟差离线推进了多少天、停在什么事件、关键数的变化、要点日志。
// 报告由 session.resumeWithOffline 留下（数据来自 save/offline.ts，里面没有隐藏量）。可以点按钮或按 Esc 关掉；
// 停在待决事件时，关掉之后决策弹层才出来（见 DecisionSheet）。

import { useEffect, useRef } from 'preact/hooks';
import type { OfflineReport } from '../../save/offline';
import { formatPower, formatSigned, formatUsd } from '../format';
import { ValueList, ValueRow } from './ValueRow';
import { KIND_LABELS } from './DecisionSheet';
import { dismissOfflineReport, useOfflineReport } from './session';
import { t as tr } from '../i18n/lang';
import { formatGameDate } from '../i18n/simText';

const MS_PER_MINUTE = 60_000;
const MIN_PER_HOUR = 60;

function formatAway(ms: number): string {
  const min = ms / MS_PER_MINUTE;
  if (min < MIN_PER_HOUR) return tr(`${Math.max(1, Math.round(min))} 分钟`, `${Math.max(1, Math.round(min))} min`);
  const h = min / MIN_PER_HOUR;
  return tr(`${h < 10 ? h.toFixed(1) : Math.round(h)} 小时`, `${h < 10 ? h.toFixed(1) : Math.round(h)} h`);
}

function signedUsd(x: number): string {
  return `${x > 0 ? '+' : ''}${formatUsd(x)}`;
}

function signedPower(w: number): string {
  return `${w > 0 ? '+' : w < 0 ? '−' : ''}${formatPower(Math.abs(w))}`;
}

function stopText(r: OfflineReport): string {
  if (r.stoppedBy === 'decision' && r.stoppedDecision) {
    const k = KIND_LABELS[r.stoppedDecision.kind as keyof typeof KIND_LABELS] ?? tr('事件', 'Event');
    const title = r.stoppedDecision.title;
    // 标题多半已经以类别开头（如「董事会：…」），这时不再重复类别名
    const what = title.startsWith(k) ? tr(`「${title}」`, `“${title}”`) : tr(`${k}「${title}」`, `${k} “${title}”`);
    return tr(`停在待决的事：${what}，时间已停，等你回答。`, `Stopped at a pending decision: ${what}. Time is stopped and waiting for you.`);
  }
  if (r.stoppedBy === 'phase' && r.phaseNote !== null) return r.phaseNote;   // M4-G：跨阶段停下（save/offline.ts）
  if (r.stoppedBy === 'ended') return tr('这一局已经揭晓，时间不再推进。', 'This run has been revealed; time no longer advances.');      // M5 H5b
  if (r.capped) return tr(`离开的时间超过上限，只补了 ${r.maxDays} 个游戏日。`, `You were away longer than the limit, so only ${r.maxDays} game days were caught up.`);
  return tr('离线的时间都补完了。', 'All of the time away has been caught up.');
}

function ReportBody({ r }: { r: OfflineReport }) {
  const d = r.deltas;
  const cred = formatSigned(d.credibility, 1);
  const credUnchanged = cred === (0).toFixed(1); // 舍入到一位小数是 0，就写“不变”
  const rows: { label: string; text: string; tone?: 'good' | 'bad' }[] = [
    { label: tr('现金', 'Cash'), text: signedUsd(d.cashUsd), tone: d.cashUsd > 0 ? 'good' : d.cashUsd < 0 ? 'bad' : undefined },
    { label: tr('信誉', 'Credibility'), text: credUnchanged ? tr('不变', 'no change') : cred, tone: credUnchanged ? undefined : d.credibility > 0 ? 'good' : 'bad' },
  ];
  if (d.groundPowerW !== 0) rows.push({ label: tr('地面机房供电', 'Ground data center power supply'), text: signedPower(d.groundPowerW) });
  if (d.orbitalEffectiveW !== 0) rows.push({ label: tr('在轨有效功率', 'Effective power in orbit'), text: signedPower(d.orbitalEffectiveW) });
  if (d.flights > 0) rows.push({ label: tr('星舰飞行', 'Starship flights'), text: tr(`+${d.flights} 次`, `+${d.flights}`) });
  if (d.projectsCompleted > 0) rows.push({ label: tr('完工项目', 'Projects finished'), text: tr(`+${d.projectsCompleted} 个`, `+${d.projectsCompleted}`) });
  if (d.grokG !== 0) rows.push({ label: tr('Grok 能力', 'Grok capability'), text: tr(`${formatSigned(d.grokG, 2)} 个量级`, `${formatSigned(d.grokG, 2)} orders of magnitude`) });
  const total = Object.values(r.logCounts).reduce((a, b) => a + b, 0);
  return (
    <>
      <p class="decision__body">{tr(<>你离开了 {formatAway(r.elapsedMs)}，游戏里推进了 </>, <>You were away for {formatAway(r.elapsedMs)}. The game moved forward by </>)}<strong class="num">{r.daysStepped}</strong>{tr(<> 天（{formatGameDate(r.fromDay)} → {formatGameDate(r.toDay)}）。{stopText(r)}</>, <> days ({formatGameDate(r.fromDay)} → {formatGameDate(r.toDay)}). {stopText(r)}</>)}
      </p>
      <ValueList label={tr('离线期间的变化', 'Changes while you were away')}>
        {rows.map((x) => <ValueRow label={x.label} text={x.text} tone={x.tone ?? 'default'} />)}
      </ValueList>
      <h3 class="op__title">{tr('要点', 'Highlights')}</h3>
      {r.highlights.length === 0 ? (
        <p class="fineprint">{tr('这段时间没有值得记的事。', 'Nothing worth noting happened in this time.')}</p>
      ) : (
        <ol class="event-log" aria-label={tr('离线期间的要点，按时间排', 'Highlights while you were away, in time order')}>
          {r.highlights.map((e) => (
            <li key={e.seq} class={`event event--${e.tone}`}>
              <span class="event__date num">{formatGameDate(e.day)}</span>
              <span class="event__text">{e.text}</span>
            </li>
          ))}
        </ol>
      )}
      {total > r.highlights.length && <p class="fineprint">{tr(<>共 {total} 条日志，这里只列了最要紧的；全部在数据页签的事件日志里。</>, <>{total} log entries in all; only the most important are listed here. The rest are in the event log in the Data tab.</>)}</p>}
      <p class="fineprint">{tr('离线时你没有调整任何设置；已委托的业务域由调度员照常代做，融资和决策事件仍等你亲自处理。', 'No settings were changed while you were away. Delegated business areas were run by the dispatcher as usual; funding and decision events still wait for you.')}</p>
    </>
  );
}

export function OfflineReportSheet() {
  const r = useOfflineReport();
  const ref = useRef<HTMLDialogElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const open = r !== null;

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) { dlg.showModal(); headRef.current?.focus(); dlg.querySelector('.sheet__panel')?.scrollTo(0, 0); }
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  return (
    <dialog ref={ref} class="sheet decision" aria-labelledby="offline-title" onCancel={(e) => { e.preventDefault(); dismissOfflineReport(); }}>
      {r && (
        <div class="sheet__panel">
          <div class="sheet__grip" aria-hidden="true" />
          <header class="decision__head">
            <p class="decision__meta"><span class="chip chip--accent">{tr('离线报告', 'Offline report')}</span></p>
            <h2 class="sheet__title decision__title" id="offline-title" ref={headRef} tabIndex={-1}>{tr('你不在的时候', 'While you were away')}</h2>
          </header>
          <ReportBody r={r} />
          <button type="button" class="btn btn--primary offline__ok" onClick={dismissOfflineReport}>
            {r.stoppedBy === 'decision' ? tr('知道了，去处理', 'Got it, deal with it') : tr('知道了', 'Got it')}
          </button>
        </div>
      )}
    </dialog>
  );
}
