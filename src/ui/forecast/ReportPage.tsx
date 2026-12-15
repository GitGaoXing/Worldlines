// ReportPage.tsx — 推演报告：浏览器里实时跑蒙特卡洛（Web Worker），每一节都由这次推演的世界线算出。
// 状态与计算在 useForecast；这里只管排版和本地交互状态。

import { useMemo, useState } from 'preact/hooks';
import { IntervalChart } from '../charts/IntervalChart';
import { CdfChart } from '../charts/CdfChart';
import { ProbTable } from '../charts/ProbTable';
import { BarList } from '../charts/BarList';
import { BandChart, BandLegend } from '../charts/BandChart';
import { ChartState } from '../charts/ChartState';
import { Card, Disclosure, ProgressBar, Stat } from '../components/Basics';
import { SegmentedControl } from '../components/Segmented';
import { Chip, Tag, TIER_NOTES } from '../components/Tag';
import { SignpostList } from './SignpostList';
import { BeliefsPanel } from './BeliefsPanel';
import { ObservationsPanel } from './ObservationsPanel';
import { PersonalPanel } from './PersonalPanel';
import { CATEGORY_KEYS, HEADLINE_KEYS, MAIN_KEYS, SPACE_KEYS, milestoneInfo } from './labels';
import {
  byYearTable, capShareMedian, exactCdf, groupTable, milestoneRows, sensitivitySets, seriesBand, signpostData, spanDomain, yearDomain,
} from './liveAdapter';
import { HORIZONS, MODEL_LABEL, REPORT_RUNS } from './config';
import { eventTermCount, SHIFT_KEYS, useForecast } from './useForecast';
import { CATS, T0, T_END } from '../../data/priors';
import { formatCount, formatIsoDate, formatPct, formatYearCompact, formatYearMonth } from '../format';
import { REALITY_SYNCED_THROUGH } from '../../data/observations';
import type { Tier } from '../charts/types';

/** 加权徽标：读数和现实事件各几项（事件为 0 时不提）。 */
function weightedLabel(readings: number, events: number): string {
  if (events === 0) return `已按 ${readings} 条读数加权`;
  if (readings === 0) return `已按 ${events} 项现实事件加权`;
  return `已按 ${readings} 条读数和 ${events} 项现实事件加权`;
}

export const LIMITS: string[] = [
  '这是情景分布，不是预测：它回答“如果这些规律成立，各种结果大概各占多少”。结果对研究自动化斜率 v（AI 能接手的研究工作份额随有效算力涨得多快）的先验很敏感，而 v 现在只能从实验室在固定任务上的少数几组跨代重测和 2023 年以来的读数粗估。',
  '如果真正卡住研究自动化的是研究判断力（决定下一步做什么），v 可能只有 0.5 左右。把 v 固定为 0.5 试算（5,000 条世界线）：研发自动化的中位从 2032 年推迟到 2049 年，约七分之一的世界线到 2200 年还没到；认知工作过半从 2038 年推迟到 2049 年。这只是敏感度，没有进先验。',
  '认知四类工作的部署按扩散曲线走（自发采用占比 θ，参照以往技术普及的经验值）：在用份额低的时候主要靠已经用上的人带动，起步慢、后段快。AGI 之后的部署怎么走没有数据：能力远超人类以后，采用可能快得多，也可能被制度卡得更久。',
  '体力两类工作的部署没有改成扩散曲线，仍按部署时滞一阶追赶，另外被机器人数量封顶。',
  '没有建模的东西：战争与地缘冲突、芯片供应链中断、大事故之后的全球暂停、对齐失败、社会和政治对失业的反应。它们只由“投资寒冬”和“监管减速”两个开关粗略代表。',
  '时间跨度按有效算力的指数函数处理，没有单独建模“越往后翻倍越快”的超指数增长。',
  '研究投入里劳动和算力的替代弹性 σ_R 按先验抽（中位 0.8，约三分之二的世界线小于 1，AI 研究员再多也会被实验算力卡住），但这个先验只靠少数几篇口径不一的估计。',
  '世界产出只算到年增速 30%。之后的数字没有接地面的能量和物料约束，不能引用。',
  '太空段的 K = 1、K = 2 年份只由一个倍增时间决定，是量级估计。',
  '六类工作的工资份额、起点份额和门槛是设定值，还没有用职业数据校准，不能回答某个具体职业哪年被替代。',
  '模型不给投资建议。它能说清楚哪些假设推出哪些时间表，以及该盯哪几个读数。',
];

const seconds = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : `${(ms / 1000).toFixed(1)} 秒`);
const horizonText = (t: number) => `${Math.round(t)} 年`;

export function ReportPage() {
  const f = useForecast();
  const [scope, setScope] = useState<'core' | 'all'>('core');
  const [selected, setSelected] = useState<string>('AR');
  const [sensKey, setSensKey] = useState<string>('AR');

  const s = f.current;
  const tEnd = f.meta?.tEnd ?? f.settings.horizon;
  const horizonLabel = horizonText(tEnd);
  const loading = !s;
  const isPreview = !!s && !f.priorSummary;
  const weighted = !!f.reportWeights;
  const w = f.reportWeights;

  const allRows = useMemo(() => (s ? milestoneRows(s, MAIN_KEYS, true) : []), [s]);
  const rows = scope === 'core' ? allRows.filter((r) => HEADLINE_KEYS.includes(r.key)) : allRows;
  const catRows = useMemo(() => (s ? milestoneRows(s, CATEGORY_KEYS) : []), [s]);
  const spaceRows = useMemo(() => (s ? milestoneRows(s, SPACE_KEYS) : []), [s]);
  const headRows = useMemo(() => (s ? milestoneRows(s, HEADLINE_KEYS) : []), [s]);
  const domain = useMemo(() => yearDomain(allRows, T0, tEnd), [allRows, tEnd]);
  const spaceDomain = useMemo(() => spanDomain(spaceRows, T0, tEnd), [spaceRows, tEnd]);
  const byYear = useMemo(() => (s ? byYearTable(s) : null), [s]);
  const sens = useMemo(() => (s ? sensitivitySets(s) : []), [s]);
  const signposts = useMemo(() => (s ? signpostData(s) : null), [s]);
  const groups = useMemo(() => (f.ensemble ? groupTable(f.ensemble, w) : null), [f.ensemble, w]);
  const capShare = useMemo(() => (f.ensemble ? capShareMedian(f.ensemble, w) : NaN), [f.ensemble, w]);

  const ms = f.ensemble?.milestones as Record<string, Float64Array> | undefined;
  const cdf = useMemo(() => (ms?.[selected] ? exactCdf(ms[selected], w, T0, tEnd) : []), [ms, selected, w, tEnd]);
  const cdfPrior = useMemo(() => (ms?.[selected] && w ? exactCdf(ms[selected], null, T0, tEnd) : undefined), [ms, selected, w, tEnd]);

  const byKey = new Map([...allRows, ...catRows, ...spaceRows].map((r) => [r.key, r]));
  const sel = byKey.get(selected);
  const selInfo = milestoneInfo(selected);
  const sensSet = sens.find((x) => x.key === sensKey) ?? sens[0];
  const select = (k: string) => setSelected(k);
  const nText = formatCount(f.meta?.n ?? REPORT_RUNS);
  const running = f.status === 'running';
  const bandsLoading = !s?.bands;
  const dispDomain: [number, number] = [T0, Math.min(tEnd, Math.max(domain[1], 2060))];

  return (
    <article class="page report">
      <header class="report__header">
        <div class="report__eyebrow-row">
          <p class="eyebrow">推演报告</p>
          <span class="report__synced" title="每周对照现实一次：这天之前公开的现实读数已经查过">
            <Chip tone="accent"><span class="num">现实同步到 {formatIsoDate(REALITY_SYNCED_THROUGH)}</span></Chip>
          </span>
        </div>
        <h1 class="page-title">智能起飞的时间表，<wbr />按世界线数一数</h1>
        <p class="lead">
          这是 {nText} 条世界线的情景分布，不是预测。每条世界线从先验里抽一组参数，用同一套方程从 2027 年推下去；
          下面的年份说的是“在这些假设下，各种结果大概各占多少”。模型不给投资建议。
        </p>

        <div class="run-panel">
          <div class="run-panel__row">
            <span class="run-panel__label" id="horizon-label">推到</span>
            <SegmentedControl
              size="sm" label="推演终点" value={String(f.settings.horizon)}
              onChange={(v) => f.update({ horizon: Number(v) })}
              options={HORIZONS.map((h) => ({ value: String(h), label: horizonText(h) }))}
            />
          </div>
          {(f.status === 'running' || f.status === 'summarizing') && (
            <ProgressBar
              value={f.status === 'running' ? f.progress : 1}
              label={f.status === 'running' ? `正在推演 ${nText} 条世界线` : '正在汇总轨迹分位带'}
              valueText={f.status === 'running' ? formatPct(f.progress) : '…'}
            />
          )}
          {f.status === 'error' && <p class="notice notice--warn" role="alert">推演出错：{f.error}</p>}
          <RunMeta f={f} />
        </div>

        <div class="row-wrap" aria-live="polite">
          {isPreview && f.preview && <Chip tone="warn">预览：已完成 {formatCount(f.preview.lines)} 条，完整的 {nText} 条还在算</Chip>}
          {Object.keys(f.beliefs).length > 0 && <Chip tone="accent">用的是你改过的先验</Chip>}
          {weighted && f.calibration && <Chip tone="accent">{weightedLabel(f.calibration.used.length, eventTermCount(f.calibration))}</Chip>}
        </div>

        <div class="stat-grid">
          {HEADLINE_KEYS.map((k) => {
            const r = headRows.find((x) => x.key === k);
            const info = milestoneInfo(k);
            return (
              <Stat
                key={k} label={info.short} pending={!r}
                value={r ? (Number.isFinite(r.p50) ? formatYearMonth(r.p50) : `${horizonLabel}之后`) : '—'}
                detail={r ? `八成 ${yc(r.p10)}–${yc(r.p90)}` : '正在推演'}
              />
            );
          })}
        </div>
        <p class="fineprint">数字是中位年份：一半世界线早于它，一半晚于它。“八成”是 p10–p90 区间。</p>
      </header>

      <Card
        id="milestones" level={2} title="里程碑年份分布"
        subtitle="点一行看它的累积分布和说明。"
        actions={
          <SegmentedControl
            size="sm" label="显示范围" value={scope} onChange={setScope}
            options={[{ value: 'core', label: '四个里程碑' }, { value: 'all', label: `全部 ${allRows.length || MAIN_KEYS.length} 项` }]}
          />
        }
      >
        <IntervalChart
          title="里程碑年份分布" rows={rows} domain={domain} horizonLabel={horizonLabel}
          selectedKey={selected} onSelect={select} showTier loading={loading}
        />
        {scope === 'all' && (
          <div class="legend-inline" aria-hidden="true">
            <span class="swatch swatch--cog" />认知工作
            <span class="swatch swatch--phys" />体力与机器人
            <span class="swatch swatch--accent" />能力与经济
          </div>
        )}
        {sel && rows.some((r) => r.key === selected) && (
          <div class="detail" aria-live="polite">
            <div class="detail__head">
              <h3 class="detail__title">{selInfo.name}</h3>
              <Tag tier={selInfo.tier} full />
            </div>
            <p class="detail__desc">{selInfo.desc}</p>
            <CdfChart points={cdf} prior={cdfPrior} domain={domain} label={selInfo.name} loading={!f.ensemble} />
            <p class="fineprint">
              曲线按每条世界线的日期精确算出{weighted ? '（按观测加权；灰色虚线是先验）' : ''}；纵轴是到这时已经发生的世界线比例。
              {sel.reached < 0.995 && `另有 ${formatPct(1 - sel.reached)} 的世界线到 ${horizonLabel}仍未发生。`}
            </p>
          </div>
        )}
      </Card>

      <Card id="byyear" level={2} title="到某年年底已经发生的概率" subtitle="颜色越深，概率越高。点名称在上图里查看。">
        <ProbTable
          caption="到某年年底已经发生的概率" years={byYear?.years ?? []} rows={byYear?.rows ?? []} loading={loading}
          selectedKey={selected}
          onSelect={(k) => {
            setSelected(k);
            setScope('all');
            const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            document.getElementById('milestones')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
          }}
        />
      </Card>

      <Card id="categories" level={2} title="六类工作各自过半的年份" subtitle="能做和在用之间隔着部署时滞，认知四类还要等扩散（起步慢、后段快）；体力两类还卡在机器人数量上。">
        <IntervalChart
          title="六类工作各自过半已替代的年份" rows={catRows} domain={domain} loading={loading}
          horizonLabel={horizonLabel} selectedKey={selected} onSelect={select}
        />
        <div class="legend-inline" aria-hidden="true">
          <span class="swatch swatch--cog" />认知类
          <span class="swatch swatch--phys" />体力类
        </div>
      </Card>

      <Card id="displacement" level={2} title="六类工作的替代曲线" subtitle="每类工作已实际由 AI 或机器人在做的份额，随时间的中位和区间。">
        <BandLegend />
        <div class="multiples">
          {CATS.map((c, j) => {
            const b = seriesBand(s, `aHat${j as 0 | 1 | 2 | 3 | 4 | 5}`, c.label, c.phys ? 'phys' : 'cog', dispDomain[1]);
            return (
              <div class="multiples__cell" key={c.key}>
                <h4 class="multiples__title"><span class={`swatch swatch--${c.phys ? 'phys' : 'cog'}`} />{c.label}</h4>
                <BandChart compact title={`${c.label}已替代份额`} domain={dispDomain} series={b ? [b] : []} loading={bandsLoading} />
              </div>
            );
          })}
        </div>
      </Card>

      <Card id="sensitivity" level={2} title="哪些参数决定结果" subtitle="参数与里程碑年份的秩相关：条越长，这个参数对结果越要紧。">
        <SegmentedControl
          size="sm" label="目标里程碑" value={sensSet?.key ?? sensKey} onChange={setSensKey}
          options={(sens.length ? sens : [{ key: 'AR', label: '研发自动化', items: [] }]).map((x) => ({ value: x.key, label: x.label }))}
        />
        <BarList
          title={`与${sensSet?.label ?? ''}年份的秩相关`} items={sensSet?.items ?? []} poleLabels={['提前', '推迟']}
          caption="参数取值越大时，里程碑是提前还是推迟。" limit={8} showTier loading={loading}
        />
        {groups && groups.rows.length > 0 && (
          <Disclosure summary="把世界线分组看中位年份">
            <p class="body-text">按抽到的参数把这次推演的世界线分组，各组自己的中位年份。研究自动化斜率 v 高的那三分之一和低的那三分之一，差别最大：v 越高，研发自动化来得越早。</p>
            <div class="table-wrap" tabIndex={0} role="region" aria-label="分组的中位年份">
              <table class="data-table num">
                <thead>
                  <tr>
                    <th scope="col">分组</th>
                    <th scope="col">占比</th>
                    {groups.columns.map((c) => <th scope="col" key={c.key}>{c.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {groups.rows.map((r) => (
                    <tr key={r.label}>
                      <th scope="row">{r.label}</th>
                      <td>{formatPct(r.share)}</td>
                      {r.values.map((v, i) => <td key={i}>{Number.isFinite(v) ? v.toFixed(1) : '之后'}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p class="fineprint">表里写小数年：2031.1 就是 2031 年 2 月前后。</p>
          </Disclosure>
        )}
        {Number.isFinite(capShare) && (
          <p class="body-text">
            电力是尾部风险，不是中位瓶颈：中位世界线里有 {formatPct(capShare)} 的时间算力增长被电力建设封顶。
          </p>
        )}
      </Card>

      <Card id="signposts" level={2} title="路标：该盯哪些读数" subtitle="参数看不见，但会在 2027–2028 年的公开数据里留下痕迹。把世界线按 AR 年份分成三组，同一时点的读数差别很大。">
        {signposts ? <SignpostList data={signposts} /> : <ChartState loading height={200} />}
      </Card>

      <Card id="space" level={2} title="太空段：只是量级估计" subtitle="由 D 级参数决定，看量级，不看年份。">
        <IntervalChart
          title="太空段里程碑" rows={spaceRows} domain={spaceDomain} horizonLabel={horizonLabel}
          selectedKey={selected} onSelect={select} showTier loading={loading}
        />
        {tEnd < T_END && (
          <div class="row-wrap">
            <p class="fineprint">现在只推到 {horizonLabel}，K = 2 在很多世界线里还没到。看完整的太空段要推到 {horizonText(T_END)}（多花一点时间）。</p>
            <button type="button" class="btn btn--secondary" onClick={() => f.update({ horizon: T_END })}>推到 {horizonText(T_END)}</button>
          </div>
        )}
      </Card>

      <Card id="beliefs" level={2} title="我的信念" subtitle="拖动滑杆改先验，松手后重算。">
        <BeliefsPanel
          specs={f.beliefSpecs} beliefs={f.beliefs} running={running}
          onChange={(b) => f.update({ beliefs: b })}
          baseline={f.baseline} mine={f.mine} shiftKeys={SHIFT_KEYS}
        />
      </Card>

      <Card id="observations" level={2} title="观测更新" subtitle="新的现实读数出来后，给每条世界线按似然加权，不用重跑，看分布往哪边移。">
        <ObservationsPanel
          active={f.active} calibration={f.calibration}
          hypotheticals={f.settings.hypotheticals} readings={f.settings.readings}
          onToggleHypothetical={(id) => {
            const h = f.settings.hypotheticals;
            f.update({ hypotheticals: h.includes(id) ? h.filter((x) => x !== id) : [...h, id] });
          }}
          onAdd={(r) => f.update({ readings: [...f.settings.readings, r] })}
          onRemove={(uid) => f.update({ readings: f.settings.readings.filter((r) => r.uid !== uid) })}
          ensemble={f.ensemble} priorSummary={f.priorSummary} updatedSummary={f.updatedSummary} updatedPending={f.updatedPending}
          tEnd={tEnd} headlineKeys={SHIFT_KEYS}
        />
      </Card>

      <Card id="personal" level={2} title="个人面板" subtitle="按你自己的任务构成（六类工作各占多少），看这些任务在模型里何时被替代，以及该盯哪些读数。">
        <PersonalPanel
          mix={f.settings.mix} onChange={(mix) => f.update({ mix })}
          view={f.personal} pending={f.personalPending} weighted={!!f.weights}
          domain={dispDomain} horizonLabel={horizonLabel}
        />
      </Card>

      <Card id="tiers" level={2} title="证据等级">
        <ul class="tier-list">
          {(['A', 'B', 'C', 'D'] as Tier[]).map((t) => (
            <li key={t}><Tag tier={t} full /><span>{TIER_NOTES[t]}</span></li>
          ))}
        </ul>
        <p class="body-text">
          认知侧的里程碑由 A–C 级参数决定，可以当情景分布读；机器人开始造机器人之后的工业倍增和整个太空段由 D 级参数决定，只是量级估计。
        </p>
      </Card>

      <Card id="limits" level={2} title="模型的边界">
        <ol class="limits">
          {LIMITS.map((t) => <li key={t}>{t}</li>)}
        </ol>
      </Card>

      <footer class="page-footer">
        <a href="#/gallery" class="link">组件样例</a>
        <span class="meta">推演结果是情景分布，不是预测，也不构成投资建议。</span>
      </footer>
    </article>
  );
}

const yc = (v: number) => (Number.isFinite(v) ? formatYearCompact(v) : '之后');

function RunMeta({ f }: { f: ReturnType<typeof useForecast> }) {
  const m = f.meta;
  if (!m) return <p class="meta num">{MODEL_LABEL}</p>;
  const workerText = m.realWorkers
    ? `${m.workers} 个 Worker${m.inlineWorkers ? `（${m.inlineWorkers} 个退回主线程）` : ''}`
    : '浏览器不支持 Worker，在主线程分段运行';
  return (
    <dl class="run-meta num">
      <div><dt>世界线</dt><dd>{formatCount(m.n)} 条 · 种子 {m.seed}</dd></div>
      <div><dt>终点</dt><dd>{horizonText(m.tEnd)}</dd></div>
      <div><dt>用时</dt><dd>
        推进 {seconds(m.timings.simulated)}{m.timings.preview !== null ? `（预览 ${seconds(m.timings.preview)}）` : ''} · 汇总完成 {seconds(m.timings.summarized)}
      </dd></div>
      <div><dt>并行</dt><dd>{workerText}{m.hardwareConcurrency ? `，本机 ${m.hardwareConcurrency} 个逻辑核` : ''}，{m.chunks} 段</dd></div>
      <div><dt>模型</dt><dd>{MODEL_LABEL}</dd></div>
    </dl>
  );
}
