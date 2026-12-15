// ObservationsPanel.tsx — 观测更新：按读数和现实事件给已有的世界线加权（不重跑），并排看先验和更新后的分布。
// 现实事件那一节只在有现实事件、或事件项进了似然（现实同步到推演起点之后）时出现；现在两样都没有，所以看不到。

import { useState } from 'preact/hooks';
import type { Ensemble } from '../../forecast/ensemble';
import type { EnsembleSummary } from '../../forecast/summary';
import { QUANTITY_LABELS, type Observation, type ObservationQuantity } from '../../forecast/calibrate';
import { EVENT_KIND_LABELS } from '../../forecast/events';
import {
  FRONTIER_QUANTITIES, HYPOTHETICAL_READINGS, LAB_REVENUE_LIKELIHOOD_ANCHOR, OBSERVATION_QUANTITIES, READINGS, REAL_EVENTS, REALITY_SYNCED_THROUGH,
  RELEASE_LAG, decimalYear, quantityAcceptsReadings, validateReading, type RealEventKind, type ReadingInput,
} from '../../data/observations';
import { T0 } from '../../data/priors';
import { CdfChart } from '../charts/CdfChart';
import { BandChart } from '../charts/BandChart';
import { SegmentedControl } from '../components/Segmented';
import { formatBig, formatCount, formatIsoDate, formatNumber, formatPct, formatYearCompact } from '../format';
import { exactCdf, seriesBand } from './liveAdapter';
import { milestoneInfo } from './labels';
import { calibrationApplies, eventTermCount, type ActiveReading, type ForecastCalibration } from './useForecast';
import type { StoredReading } from './storage';

/** 输入框里的单位换算（只是显示单位，不是模型参数）：份额按百分数输入，收入按亿美元输入。 */
const INPUT_UNITS: Partial<Record<ObservationQuantity, { factor: number; unit: string }>> = {
  cogShareInUse: { factor: 0.01, unit: '%' },
  anthropicAL4Share: { factor: 0.01, unit: '%' },
  labRevenueUSDPerYear: { factor: 1e8, unit: '亿美元/年' },
};
const unitOf = (q: ObservationQuantity) => INPUT_UNITS[q] ?? { factor: 1, unit: QUANTITY_LABELS[q].unit };
/** 需要窗口起点的量：翻倍时间必填，年出货量可选。 */
const WINDOW: Partial<Record<ObservationQuantity, 'required' | 'optional'>> = { horizonDoublingDays: 'required', robotShipmentsPerYear: 'optional' };

function formatObsValue(q: ObservationQuantity, v: number): string {
  const u = unitOf(q);
  const x = v / u.factor;
  return `${x >= 1e5 ? formatBig(x) : formatNumber(x)} ${u.unit}`;
}

function obsInterval(o: Observation): string {
  if (o.ci95) return `95% 区间 ${formatObsValue(o.quantity, o.ci95[0])}–${formatObsValue(o.quantity, o.ci95[1])}`;
  if (o.logSd !== undefined) return `对数标准差 ${formatNumber(o.logSd)}`;
  if (o.sd !== undefined) return `标准差 ${formatObsValue(o.quantity, o.sd)}`;
  if (o.logitSd !== undefined) return `logit 标准差 ${formatNumber(o.logitSd)}`;
  return '';
}

/** “假设：……” → “如果测得……” */
function ifPhrase(label: string): string {
  return `如果测得${label.replace(/^假设[：:]\s*/, '')}`;
}

interface Props {
  active: ActiveReading[];
  calibration: ForecastCalibration | null;
  hypotheticals: string[];
  readings: StoredReading[];
  onToggleHypothetical: (id: string) => void;
  onAdd: (r: StoredReading) => void;
  onRemove: (uid: string) => void;
  ensemble: Ensemble | null;
  priorSummary: EnsembleSummary | null;
  updatedSummary: EnsembleSummary | null;
  updatedPending: boolean;
  tEnd: number;
  headlineKeys: string[];
}

export function ObservationsPanel(p: Props) {
  const { calibration: cal, ensemble } = p;
  const [cdfKey, setCdfKey] = useState(p.headlineKeys[0]);
  const reasonFor = (id: string) => cal?.skipped.find((s) => s.id === id)?.reason;
  const weights = calibrationApplies(cal) ? cal.weights : null;
  const n = ensemble?.n ?? 0;
  const nEv = eventTermCount(cal);
  const ev = cal?.events ?? null;
  const eventSkip = (kind: string, date: string) => ev?.skipped.find((s) => s.kind === kind && s.date === date)?.reason;
  const notHappened: RealEventKind[] = ev ? ev.terms.filter((t) => t.type === 'notHappened').map((t) => t.kind) : [];

  return (
    <div class="obs">
      <section class="obs__group" aria-labelledby="obs-real">
        <h3 class="subhead" id="obs-real">现实读数</h3>
        {READINGS.length === 0 ? (
          <p class="fineprint">还没有推演起点（2027-01-01）之后的现实读数。新读数按季度追加到 src/data/observations.ts，出来后会自动用上。</p>
        ) : (
          <ul class="obs__list">
            {READINGS.map((o) => (
              <li class="obs__item" key={o.id}>
                <span class="obs__label">{o.label}</span>
                <span class="obs__detail num">{formatObsValue(o.quantity, o.value)} · {obsInterval(o)} · {o.asOf}</span>
                {reasonFor(o.id) && <span class="obs__warn">没有使用：{reasonFor(o.id)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {(REAL_EVENTS.length > 0 || nEv > 0) && (
        <section class="obs__group" aria-labelledby="obs-events">
          <h3 class="subhead" id="obs-events">现实事件</h3>
          <p class="fineprint">
            截至 {formatIsoDate(REALITY_SYNCED_THROUGH)}。{'发生了的事件按日期给世界线加权，现实判定的日期有几个月到一年的误差；还没发生的当作“截至这天未发生”。'}
          </p>
          {REAL_EVENTS.length > 0 && (
            <ul class="obs__list">
              {REAL_EVENTS.map((e) => (
                <li class="obs__item" key={`${e.kind}-${e.date}`}>
                  <span class="obs__label">{e.label}</span>
                  <span class="obs__detail num">{EVENT_KIND_LABELS[e.kind] ?? e.kind} · {formatIsoDate(e.date)}</span>
                  {eventSkip(e.kind, e.date) && <span class="obs__warn">没有使用：{eventSkip(e.kind, e.date)}</span>}
                </li>
              ))}
            </ul>
          )}
          {notHappened.length > 0 && (
            <p class="fineprint">截至这天还没发生：{notHappened.map((k) => EVENT_KIND_LABELS[k]).join('、')}。</p>
          )}
        </section>
      )}

      <section class="obs__group" aria-labelledby="obs-hyp">
        <h3 class="subhead" id="obs-hyp">假设读数</h3>
        <p class="fineprint">不是现实数据。打开一个，看“如果真测到这个数”分布会往哪边移。假设的都是已公开发布的模型，按发布滞后对照（见下面输入框的说明）。</p>
        <ul class="obs__list">
          {HYPOTHETICAL_READINGS.map((o) => {
            const on = p.hypotheticals.includes(o.id);
            return (
              <li key={o.id}>
                <button type="button" class={`toggle${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => p.onToggleHypothetical(o.id)}>
                  <span class="toggle__box" aria-hidden="true">{on ? '✓' : ''}</span>
                  <span class="toggle__text">
                    <span>{ifPhrase(o.label)}</span>
                    <span class="obs__detail num">{obsInterval(o)}</span>
                  </span>
                </button>
                {on && reasonFor(o.id) && <span class="obs__warn">没有使用：{reasonFor(o.id)}</span>}
              </li>
            );
          })}
        </ul>
      </section>

      <section class="obs__group" aria-labelledby="obs-mine">
        <h3 class="subhead" id="obs-mine">自己输入的读数</h3>
        {p.readings.length > 0 && (
          <ul class="obs__list">
            {p.readings.map((r) => {
              const act = p.active.find((a) => a.uid === r.uid);
              const q = r.input.quantity as ObservationQuantity;
              const known = (OBSERVATION_QUANTITIES as readonly string[]).includes(q);
              return (
                <li class="obs__item obs__item--row" key={r.uid}>
                  <span class="obs__text">
                    <span class="obs__label">{known ? QUANTITY_LABELS[q].label : r.input.quantity}{r.startDate ? `（${r.startDate} 至 ${r.date}）` : `（${r.date}）`}</span>
                    {known && (
                      <span class="obs__detail num">
                        {formatObsValue(q, r.input.value)}
                        {r.input.ci95 && ` · 95% 区间 ${formatObsValue(q, r.input.ci95[0])}–${formatObsValue(q, r.input.ci95[1])}`}
                      </span>
                    )}
                    {!act && <span class="obs__warn">这条读数在当前设置下不合法（例如晚于推演终点），没有使用</span>}
                    {act && reasonFor(act.obs.id) && <span class="obs__warn">没有使用：{reasonFor(act.obs.id)}</span>}
                  </span>
                  <button type="button" class="btn btn--secondary btn--sm" onClick={() => p.onRemove(r.uid)} aria-label={`删除这条读数：${known ? QUANTITY_LABELS[q].label : ''} ${r.date}`}>删除</button>
                </li>
              );
            })}
          </ul>
        )}
        <ReadingForm tEnd={p.tEnd} onAdd={p.onAdd} />
      </section>

      <section class="obs__group" aria-labelledby="obs-result" aria-live="polite">
        <h3 class="subhead" id="obs-result">先验与更新后</h3>
        {!cal || (cal.used.length === 0 && nEv === 0) ? (
          <p class="fineprint">还没有生效的读数，下面的报告都是先验。打开一个假设读数或输入一条读数试试。</p>
        ) : cal.degenerate ? (
          <p class="notice notice--warn">所有世界线都和这些读数对不上（每条的似然都是 0），没法加权。报告仍显示先验。检查一下读数和区间，或者去掉其中一条。</p>
        ) : (
          <>
            <p class="body-text num">
              用了 {cal.used.length} 条读数{nEv > 0 ? `、${nEv} 项事件` : ''}。有效样本量 {formatCount(Math.round(cal.ess))} 条，占 {formatCount(n)} 条的 {formatPct(cal.essFraction)}：
              加权之后，结果大约相当于这么多条等权世界线的分量。
            </p>
            {cal.lowEss && (
              <p class="notice notice--warn">
                有效样本量很小，结果主要由少数几条世界线决定，区间和年份都不可靠。读数的区间可能太窄，或者和模型的大多数世界线不相容。
              </p>
            )}
            <CompareTable prior={p.priorSummary} updated={p.updatedSummary} keys={p.headlineKeys} pending={p.updatedPending} />
          </>
        )}
        {ensemble && weights && (
          <>
            <SegmentedControl
              size="sm" label="累积分布的里程碑" value={cdfKey} onChange={setCdfKey}
              options={p.headlineKeys.map((k) => ({ value: k, label: milestoneInfo(k).short }))}
            />
            <CdfChart
              label={`${milestoneInfo(cdfKey).name}（更新后）`}
              points={exactCdf((ensemble.milestones as Record<string, Float64Array>)[cdfKey], weights, T0, ensemble.tEnd)}
              prior={exactCdf((ensemble.milestones as Record<string, Float64Array>)[cdfKey], null, T0, ensemble.tEnd)}
              domain={[T0, Math.min(ensemble.tEnd, 2050)]}
            />
            <div class="chart-legend" aria-hidden="true">
              <span class="chart-legend__item"><svg width="22" height="10"><line x1="1" x2="21" y1="5" y2="5" class="cdf-line cdf-line--prior" /></svg>先验</span>
              <span class="chart-legend__item"><svg width="22" height="10"><line x1="1" x2="21" y1="5" y2="5" class="cdf-line" /></svg>更新后</span>
            </div>
            <BandChart
              title="认知工作已替代份额：先验与更新后"
              loading={p.updatedPending || !p.priorSummary}
              domain={[T0, Math.min(ensemble.tEnd, 2045)]}
              series={[
                seriesBand(p.priorSummary, 'aCog', '先验', 'prior', 2045),
                seriesBand(p.updatedSummary, 'aCog', '更新后', 'updated', 2045),
              ].filter((s): s is NonNullable<typeof s> => s !== null)}
            />
          </>
        )}
      </section>
    </div>
  );
}

function CompareTable({ prior, updated, keys, pending }: { prior: EnsembleSummary | null; updated: EnsembleSummary | null; keys: string[]; pending: boolean }) {
  const ms = (s: EnsembleSummary | null, k: string) => (s?.milestones as Record<string, { p10: number; p50: number; p90: number }> | undefined)?.[k];
  const y = (v: number | undefined) => (v === undefined ? '…' : Number.isFinite(v) ? formatYearCompact(v) : '之后');
  return (
    <div class="table-wrap" tabIndex={0} role="region" aria-label="先验与更新后的中位年份">
      <table class="data-table num">
        <thead>
          <tr><th scope="col">里程碑</th><th scope="col">先验中位</th><th scope="col">更新后中位</th><th scope="col">更新后八成</th></tr>
        </thead>
        <tbody>
          {keys.map((k) => {
            const a = ms(prior, k), b = ms(updated, k);
            return (
              <tr key={k}>
                <th scope="row">{milestoneInfo(k).short}</th>
                <td>{y(a?.p50)}</td>
                <td>{pending ? '…' : y(b?.p50)}</td>
                <td>{pending || !b ? '…' : `${y(b.p10)}–${y(b.p90)}`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- 输入表单

let uidCounter = 0;
const newUid = () => `${Date.now().toString(36)}-${(++uidCounter).toString(36)}`;

function ReadingForm({ tEnd, onAdd }: { tEnd: number; onAdd: (r: StoredReading) => void }) {
  const [q, setQ] = useState<ObservationQuantity>('horizonHours');
  const [date, setDate] = useState('');
  const [start, setStart] = useState('');
  const [value, setValue] = useState('');
  const [lo, setLo] = useState('');
  const [hi, setHi] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const u = unitOf(q);
  const win = WINDOW[q];

  const submit = (e: Event) => {
    e.preventDefault();
    const errs: string[] = [];
    const num = (s: string, name: string) => {
      const x = Number(s.replace(/,/g, '').trim());
      if (s.trim() === '' || !Number.isFinite(x)) { errs.push(`${name}要填一个数`); return NaN; }
      return x * u.factor;
    };
    let t = NaN, tStart: number | undefined;
    try { if (date) t = decimalYear(date); else errs.push('要填读数的日期'); } catch { errs.push('日期格式不对'); }
    if (win === 'required' && !start) errs.push('翻倍时间要填窗口起点的日期');
    if (start) { try { tStart = decimalYear(start); } catch { errs.push('窗口起点的日期格式不对'); } }
    const v = num(value, '读数'), l = num(lo, '95% 区间下限'), h = num(hi, '95% 区间上限');
    if (errs.length) { setErrors(errs); return; }
    const input: ReadingInput = { quantity: q, value: v, t, ci95: [l, h], label: `${QUANTITY_LABELS[q].label}（自己输入）`, asOf: date };
    if (tStart !== undefined) input.tStart = tStart;
    const res = validateReading(input, tEnd);
    if (!res.ok) { setErrors(res.errors); return; }
    onAdd({ uid: newUid(), input, date, startDate: start || undefined });
    setErrors([]); setValue(''); setLo(''); setHi('');
  };

  return (
    <form class="reading-form" onSubmit={submit} noValidate>
      <label class="field">
        <span class="field__label">观测量</span>
        <select class="field__input" value={q} onChange={(e) => { setQ((e.currentTarget as HTMLSelectElement).value as ObservationQuantity); setErrors([]); }}>
          {OBSERVATION_QUANTITIES.filter(quantityAcceptsReadings).map((k) => <option value={k} key={k}>{QUANTITY_LABELS[k].label}</option>)}
        </select>
      </label>
      <div class="field-row">
        {win && (
          <label class="field">
            <span class="field__label">窗口起点{win === 'optional' ? '（可不填）' : ''}</span>
            <input class="field__input" type="date" min="2027-01-01" value={start} onInput={(e) => setStart((e.currentTarget as HTMLInputElement).value)} />
          </label>
        )}
        <label class="field">
          <span class="field__label">{win ? '窗口终点' : '读数日期'}</span>
          <input class="field__input" type="date" min="2027-01-01" value={date} onInput={(e) => setDate((e.currentTarget as HTMLInputElement).value)} />
        </label>
      </div>
      <div class="field-row field-row--3">
        <label class="field">
          <span class="field__label">读数（{u.unit}）</span>
          <input class="field__input num" inputMode="decimal" value={value} onInput={(e) => setValue((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <label class="field">
          <span class="field__label">95% 下限</span>
          <input class="field__input num" inputMode="decimal" value={lo} onInput={(e) => setLo((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <label class="field">
          <span class="field__label">95% 上限</span>
          <input class="field__input num" inputMode="decimal" value={hi} onInput={(e) => setHi((e.currentTarget as HTMLInputElement).value)} />
        </label>
      </div>
      {q === 'labRevenueUSDPerYear' && (
        <p class="fineprint">
          收入读数要和锚点同一口径：OpenAI 自己对外报的口径（不计云伙伴代售）加 Anthropic run-rate（过去 28 天按量收费 ×13 加月订阅 ×12），锚点约 {Math.round(LAB_REVENUE_LIKELIHOOD_ANCHOR.value / 1e8).toLocaleString('en-US')} 亿美元（2026 年 10 月前后）。
          模型假设每份额收入随时间涨、涨多快不确定，所以收入读数是很弱的读数；多条收入读数只用日期最新的一条，其余不会进入加权。
        </p>
      )}
      {FRONTIER_QUANTITIES.includes(q) && (
        <p class="fineprint">
          {`按已公开发布的模型填，日期填发布日。模型里的能力是实验室内部的前沿，公开的模型落后它一段：起点约 ${formatNumber(RELEASE_LAG.d0Years * 12, 2)} 个月，`
            + `以后多落后多少不确定（可能追回一点，也可能多落后至多 ${RELEASE_LAG.maxExtraYears} 年）。加权时按这段发布滞后对照，所以测得慢一些，一部分会被读成“扣着没发布”。`}
        </p>
      )}
      {errors.length > 0 && (
        <ul class="form-errors" role="alert">
          {errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}
      <button type="submit" class="btn btn--primary">加入这条读数</button>
      <p class="fineprint">读数只存在这台设备的浏览器里。日期要在 2027-01-01 之后：更早的读数模型起点已经用过。</p>
    </form>
  );
}
