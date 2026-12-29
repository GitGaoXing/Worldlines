// DataTab.tsx — 数据页签：集团瓶颈（当前读数 + 历史占时）、历史曲线、年终预测题的记录、事件日志。
// 只读 selectDataTab；曲线用 Sparkline（按记录点画，越早的越稀）。

import { Card } from '../components/Basics';
import { selectDataTab, type DataTabView, type ForecastRecordView } from '../../sim/selectors';
import { UTILIZATION_STUCK } from '../../sim/bottleneck';
import { formatKardashev, formatFlops, formatPct, formatPower, formatUsd, formatYearMonth } from '../format';
import { formatDays, formatGrokGap, formatMetric } from './units';
import { useGame } from './session';
import { Sparkline } from './Sparkline';
import { EventLog } from './EventLog';
import { t as tr } from '../i18n/lang';

/** Brier 的“全填 50%”基准（与预测题说明里的 0.25 一致）。 */
const BRIER_COIN_FLIP = 0.25;

function BottleneckCard({ v }: { v: DataTabView }) {
  const g = v.bottleneck.group;
  return (
    <Card title={tr('瓶颈分析', 'Bottleneck analysis')} subtitle={tr('利用率 = 需求 / 供给，从紧到松排列。最紧且很高的那一环正在卡住扩张。', 'Utilization = demand / supply, sorted from tight to loose. The tightest link with very high utilization is holding back expansion.')} level={3}>
      {g.waiting && (
        <p class="fineprint">{g.waiting.stalled ? (g.isBinding ? tr('另外，阶段门槛的进展停了：', 'Also, progress toward the phase threshold has stalled: ') : tr('现在没有哪种资源在卡，但阶段门槛的进展停了：', 'No resource is limiting right now, but progress toward the phase threshold has stalled: ')) : tr('现在没有哪种资源在卡；阶段门槛在等：', 'No resource is limiting right now; the phase threshold is waiting for: ')}{g.waiting.label}{g.waiting.daysLeft !== null ? tr(`（按公开信息粗估还要约 ${formatDays(g.waiting.daysLeft)}）`, ` (roughly ${formatDays(g.waiting.daysLeft)} more, from public information)`) : ''}{tr('。', '. ')}{g.waiting.advice ?? ''}</p>
      )}
      <ul class="bn-list">
        {g.readings.map((r) => {
          const on = r.key === g.binding && g.isBinding;
          const u = Math.max(0, r.utilization);
          const idle = !r.modeled;
          return (
            <li class={`bn${on ? ' is-binding' : ''}`}>
              <div class="bn__head">
                <span class="bn__label">{r.label}{on && <span class="spec__flag">{tr('正在卡', 'Limiting')}</span>}</span>
                <span class="bn__util num">{idle ? '—' : u >= UTILIZATION_STUCK ? tr('卡死', 'Blocked') : formatPct(u)}</span>
              </div>
              <span class="spec__track" aria-hidden="true"><span class="spec__fill" style={{ width: `${Math.min(1, u) * 100}%` }} /></span>
              <span class="bn__detail">{idle ? tr('这一环还没接入，暂时不会卡', 'This link is not in play yet and cannot limit you for now') : tr(`需求 ${formatMetric(r.demand, r.unit)} · 供给 ${formatMetric(r.supply, r.unit)}`, `Demand ${formatMetric(r.demand, r.unit)} · supply ${formatMetric(r.supply, r.unit)}`)}</span>
            </li>
          );
        })}
      </ul>
      <p class="fineprint">{tr(<>卫星层面：{v.bottleneck.satellite.scope === 'fleet' ? tr('在轨机队', 'Fleet in orbit') : tr('当前设计', 'current design')}卡在{v.bottleneck.satellite.label}。</>, <>Satellites ({v.bottleneck.satellite.scope === 'fleet' ? tr('在轨机队', 'fleet in orbit') : tr('当前设计', 'current design')}): limited by {v.bottleneck.satellite.label}.</>)}</p>

      <h4 class="op__title">{tr('历史占时', 'Share of time so far')}</h4>
      {v.historyPoints < 2 ? (
        <p class="fineprint">{tr('记录点还不够，时间走一阵再来看。', 'Not enough records yet. Come back after some time has passed.')}</p>
      ) : (
        <ul class="bn-list" aria-label={tr('各环节做最紧一环的占比', 'Share of time each link was the tightest')}>
          {v.bottleneckShares.filter((x) => x.modeled).sort((a, b) => b.share - a.share).map((x) => (
            <li class="bn">
              <div class="bn__head"><span class="bn__label">{x.label}</span><span class="bn__util num">{formatPct(x.share)}</span></div>
              <span class="spec__track" aria-hidden="true"><span class="spec__fill" style={{ width: `${x.share * 100}%` }} /></span>
            </li>
          ))}
        </ul>
      )}
      <p class="fineprint">{tr(<>占比 = 在 {v.historyPoints} 个记录点里，这一环是“最紧的一环”的比例。越早的记录点越稀。</>, <>Share of the {v.historyPoints} records in which this link was the tightest. Older records are sparser.</>)}</p>
    </Card>
  );
}

interface ChartSpec {
  key: string;
  title: string;
  ys: number[];
  log?: boolean;
  fmt: (x: number) => string;
}

function ChartsCard({ v }: { v: DataTabView }) {
  const s = v.series;
  const charts: ChartSpec[] = [
    { key: 'cash', title: tr('现金（全集团）', 'Cash (whole group)'), ys: s.cashUsd, fmt: (x) => formatUsd(x) },
    { key: 'compute', title: tr('算力', 'Compute'), ys: s.computeFlops, log: true, fmt: (x) => formatFlops(x) },
    { key: 'orbital', title: tr('在轨有效功率', 'Effective power in orbit'), ys: s.orbitalW, log: true, fmt: (x) => formatPower(x) },
    { key: 'ground', title: tr('地面机房有效功率', 'Effective power of ground data centers'), ys: s.groundW, log: true, fmt: (x) => formatPower(x) },
    { key: 'gap', title: tr('Grok 相对前沿', 'Grok vs the frontier'), ys: s.grokGapOOM, fmt: (x) => formatGrokGap(x, null) },
    { key: 'kardashev', title: tr('K 指数', 'K index'), ys: s.kardashev, fmt: (x) => formatKardashev(x) },
    { key: 'launch', title: tr('入轨成本', 'Cost to orbit'), ys: s.launchUsdPerKg, log: true, fmt: (x) => `${formatUsd(x)}/kg` },
    { key: 'cred', title: tr('信誉', 'Credibility'), ys: s.credibility, fmt: (x) => x.toFixed(0) },
  ];
  const n = s.year.length;
  return (
    <Card title={tr('历史曲线', 'History')} subtitle={n < 2 ? tr('时间走起来以后才有曲线。', 'Charts appear once time starts moving.') : tr(`${formatYearMonth(s.year[0])} 到 ${formatYearMonth(s.year[n - 1])}；跨量级的量用对数纵轴。`, `${formatYearMonth(s.year[0])} to ${formatYearMonth(s.year[n - 1])}; quantities spanning orders of magnitude use a log axis.`)} level={3}>
      <div class="charts">
        {charts.map((c) => (
          <div class="chart-row">
            <p class="chart-row__title">{c.title}{c.log && <span class="chart-row__tag">{tr('对数', 'log')}</span>}</p>
            <Sparkline xs={s.year} ys={c.ys} log={c.log} label={tr(`${c.title}的历史曲线`, `History of ${c.title}`)}
              startText={n > 0 ? c.fmt(c.ys[0]) : undefined} endText={n > 0 ? c.fmt(c.ys[n - 1]) : undefined} />
          </div>
        ))}
      </div>
    </Card>
  );
}

function outcomeText(r: ForecastRecordView): string {
  if (r.outcome === null) return '';
  return r.outcome ? tr('发生了', 'Happened') : tr('没有发生', 'Did not happen');
}

function ForecastRow({ r }: { r: ForecastRecordView }) {
  const statusText = r.status === 'resolved' ? tr(`已揭晓 · ${outcomeText(r)}`, `Resolved · ${outcomeText(r)}`) : r.status === 'awaiting' ? tr('等你作答', 'Waiting for your answer') : tr(`约 ${formatYearMonth(r.deadlineYear)} 揭晓`, `Resolves around ${formatYearMonth(r.deadlineYear)}`);
  return (
    <li class="fq">
      <p class="fq__text">{r.text}</p>
      <dl class="fq__facts">
        <div><dt>{tr('出题', 'Asked')}</dt><dd class="num">{r.askedDateText}</dd></div>
        <div><dt>{tr('你填的', 'Your answer')}</dt><dd class="num">{r.p === null ? tr('不作答', 'Skipped') : formatPct(r.p)}</dd></div>
        <div><dt>{tr('结果', 'Result')}</dt><dd class={r.outcome === null ? undefined : r.outcome ? 'is-good' : 'is-bad'}>{statusText}</dd></div>
        <div><dt>Brier</dt><dd class="num">{r.brier === null ? '—' : r.brier.toFixed(3)}</dd></div>
      </dl>
    </li>
  );
}

function ForecastCard({ v }: { v: DataTabView }) {
  const f = v.forecasts;
  return (
    <Card title={tr('年终预测题', 'Year-end forecast questions')} subtitle={tr('每年一道。Brier 分 = (你填的概率 − 结果)²，结果发生记 1、没发生记 0；越小越好，全填 50% 每题 0.25。', 'One each year. Brier score = (your probability − outcome)², where the outcome is 1 if it happened and 0 if not. Lower is better; answering 50% every time scores 0.25 per question.')} level={3}>
      {f.rows.length === 0 ? (
        <p class="fineprint">{tr('第一道题在年底出现。', 'The first question arrives at the end of the year.')}</p>
      ) : (
        <>
          <dl class="fq__sum">
            <div><dt>{tr('已作答', 'Answered')}</dt><dd class="num">{tr(<>{f.answered} 题</>, <>{f.answered}</>)}</dd></div>
            <div><dt>{tr('已揭晓', 'Resolved')}</dt><dd class="num">{tr(<>{f.resolvedAnswered} 题</>, <>{f.resolvedAnswered}</>)}</dd></div>
            <div>
              <dt>{tr('平均 Brier', 'Average Brier')}</dt>
              <dd class={`num${f.meanBrier !== null ? (f.meanBrier < BRIER_COIN_FLIP ? ' is-good' : ' is-bad') : ''}`}>{f.meanBrier === null ? '—' : f.meanBrier.toFixed(3)}</dd>
            </div>
          </dl>
          <ol class="fq-list" aria-label={tr('预测题记录，最新的在前', 'Forecast question record, newest first')}>{f.rows.map((r) => <ForecastRow r={r} />)}</ol>
        </>
      )}
      <p class="fineprint">{tr('这是对情景的校准练习，不是对现实的预测，也不构成投资建议。', 'This is calibration practice on a scenario, not a forecast of reality or investment advice.')}</p>
    </Card>
  );
}

export function DataTab() {
  const v = useGame(selectDataTab);
  if (!v) return null;
  return (
    <div class="tab-body">
      <BottleneckCard v={v} />
      <ChartsCard v={v} />
      <ForecastCard v={v} />
      <Card title={tr('事件日志', 'Event log')} subtitle={tr('最新的在前；绿色是好消息，红色是坏消息。', 'Newest first; green is good news, red is bad news.')} level={3}>
        <EventLog />
      </Card>
    </div>
  );
}
