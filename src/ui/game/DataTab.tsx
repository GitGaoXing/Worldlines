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

/** Brier 的“全填 50%”基准（与预测题说明里的 0.25 一致）。 */
const BRIER_COIN_FLIP = 0.25;

function BottleneckCard({ v }: { v: DataTabView }) {
  const g = v.bottleneck.group;
  return (
    <Card title="瓶颈分析" subtitle="利用率 = 需求 / 供给，从紧到松排列。最紧且很高的那一环正在卡住扩张。" level={3}>
      {g.waiting && (
        <p class="fineprint">{g.waiting.stalled ? (g.isBinding ? '另外，阶段门槛的进展停了：' : '现在没有哪种资源在卡，但阶段门槛的进展停了：') : '现在没有哪种资源在卡；阶段门槛在等：'}{g.waiting.label}{g.waiting.daysLeft !== null ? `（按公开信息粗估还要约 ${formatDays(g.waiting.daysLeft)}）` : ''}。{g.waiting.advice ?? ''}</p>
      )}
      <ul class="bn-list">
        {g.readings.map((r) => {
          const on = r.key === g.binding && g.isBinding;
          const u = Math.max(0, r.utilization);
          const idle = !r.modeled;
          return (
            <li class={`bn${on ? ' is-binding' : ''}`}>
              <div class="bn__head">
                <span class="bn__label">{r.label}{on && <span class="spec__flag">正在卡</span>}</span>
                <span class="bn__util num">{idle ? '—' : u >= UTILIZATION_STUCK ? '卡死' : formatPct(u)}</span>
              </div>
              <span class="spec__track" aria-hidden="true"><span class="spec__fill" style={{ width: `${Math.min(1, u) * 100}%` }} /></span>
              <span class="bn__detail">{idle ? '这一环还没接入，暂时不会卡' : `需求 ${formatMetric(r.demand, r.unit)} · 供给 ${formatMetric(r.supply, r.unit)}`}</span>
            </li>
          );
        })}
      </ul>
      <p class="fineprint">卫星层面：{v.bottleneck.satellite.scope === 'fleet' ? '在轨机队' : '当前设计'}卡在{v.bottleneck.satellite.label}。</p>

      <h4 class="op__title">历史占时</h4>
      {v.historyPoints < 2 ? (
        <p class="fineprint">记录点还不够，时间走一阵再来看。</p>
      ) : (
        <ul class="bn-list" aria-label="各环节做最紧一环的占比">
          {v.bottleneckShares.filter((x) => x.modeled).sort((a, b) => b.share - a.share).map((x) => (
            <li class="bn">
              <div class="bn__head"><span class="bn__label">{x.label}</span><span class="bn__util num">{formatPct(x.share)}</span></div>
              <span class="spec__track" aria-hidden="true"><span class="spec__fill" style={{ width: `${x.share * 100}%` }} /></span>
            </li>
          ))}
        </ul>
      )}
      <p class="fineprint">占比 = 在 {v.historyPoints} 个记录点里，这一环是“最紧的一环”的比例。越早的记录点越稀。</p>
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
    { key: 'cash', title: '现金（全集团）', ys: s.cashUsd, fmt: (x) => formatUsd(x) },
    { key: 'compute', title: '算力', ys: s.computeFlops, log: true, fmt: (x) => formatFlops(x) },
    { key: 'orbital', title: '在轨有效功率', ys: s.orbitalW, log: true, fmt: (x) => formatPower(x) },
    { key: 'ground', title: '地面机房有效功率', ys: s.groundW, log: true, fmt: (x) => formatPower(x) },
    { key: 'gap', title: 'Grok 相对前沿', ys: s.grokGapOOM, fmt: (x) => formatGrokGap(x, null) },
    { key: 'kardashev', title: 'K 指数', ys: s.kardashev, fmt: (x) => formatKardashev(x) },
    { key: 'launch', title: '入轨成本', ys: s.launchUsdPerKg, log: true, fmt: (x) => `${formatUsd(x)}/kg` },
    { key: 'cred', title: '信誉', ys: s.credibility, fmt: (x) => x.toFixed(0) },
  ];
  const n = s.year.length;
  return (
    <Card title="历史曲线" subtitle={n < 2 ? '时间走起来以后才有曲线。' : `${formatYearMonth(s.year[0])} 到 ${formatYearMonth(s.year[n - 1])}；跨量级的量用对数纵轴。`} level={3}>
      <div class="charts">
        {charts.map((c) => (
          <div class="chart-row">
            <p class="chart-row__title">{c.title}{c.log && <span class="chart-row__tag">对数</span>}</p>
            <Sparkline xs={s.year} ys={c.ys} log={c.log} label={`${c.title}的历史曲线`}
              startText={n > 0 ? c.fmt(c.ys[0]) : undefined} endText={n > 0 ? c.fmt(c.ys[n - 1]) : undefined} />
          </div>
        ))}
      </div>
    </Card>
  );
}

function outcomeText(r: ForecastRecordView): string {
  if (r.outcome === null) return '';
  return r.outcome ? '发生了' : '没有发生';
}

function ForecastRow({ r }: { r: ForecastRecordView }) {
  const statusText = r.status === 'resolved' ? `已揭晓 · ${outcomeText(r)}` : r.status === 'awaiting' ? '等你作答' : `约 ${formatYearMonth(r.deadlineYear)} 揭晓`;
  return (
    <li class="fq">
      <p class="fq__text">{r.text}</p>
      <dl class="fq__facts">
        <div><dt>出题</dt><dd class="num">{r.askedDateText}</dd></div>
        <div><dt>你填的</dt><dd class="num">{r.p === null ? '不作答' : formatPct(r.p)}</dd></div>
        <div><dt>结果</dt><dd class={r.outcome === null ? undefined : r.outcome ? 'is-good' : 'is-bad'}>{statusText}</dd></div>
        <div><dt>Brier</dt><dd class="num">{r.brier === null ? '—' : r.brier.toFixed(3)}</dd></div>
      </dl>
    </li>
  );
}

function ForecastCard({ v }: { v: DataTabView }) {
  const f = v.forecasts;
  return (
    <Card title="年终预测题" subtitle="每年一道。Brier 分 = (你填的概率 − 结果)²，结果发生记 1、没发生记 0；越小越好，全填 50% 每题 0.25。" level={3}>
      {f.rows.length === 0 ? (
        <p class="fineprint">第一道题在年底出现。</p>
      ) : (
        <>
          <dl class="fq__sum">
            <div><dt>已作答</dt><dd class="num">{f.answered} 题</dd></div>
            <div><dt>已揭晓</dt><dd class="num">{f.resolvedAnswered} 题</dd></div>
            <div>
              <dt>平均 Brier</dt>
              <dd class={`num${f.meanBrier !== null ? (f.meanBrier < BRIER_COIN_FLIP ? ' is-good' : ' is-bad') : ''}`}>{f.meanBrier === null ? '—' : f.meanBrier.toFixed(3)}</dd>
            </div>
          </dl>
          <ol class="fq-list" aria-label="预测题记录，最新的在前">{f.rows.map((r) => <ForecastRow r={r} />)}</ol>
        </>
      )}
      <p class="fineprint">这是对情景的校准练习，不是对现实的预测，也不构成投资建议。</p>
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
      <Card title="事件日志" subtitle="最新的在前；绿色是好消息，红色是坏消息。" level={3}>
        <EventLog />
      </Card>
    </div>
  );
}
