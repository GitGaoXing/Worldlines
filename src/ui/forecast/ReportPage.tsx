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
import { Chip, Tag, tierNote } from '../components/Tag';
import { SignpostList } from './SignpostList';
import { BeliefsPanel } from './BeliefsPanel';
import { ObservationsPanel } from './ObservationsPanel';
import { PersonalPanel } from './PersonalPanel';
import { CATEGORY_KEYS, HEADLINE_KEYS, MAIN_KEYS, SPACE_KEYS, catLabel, milestoneInfo, sensLabel } from './labels';
import {
  byYearTable, capShareMedian, exactCdf, groupTable, milestoneRows, sensitivitySets, seriesBand, signpostData, spanDomain, yearDomain,
} from './liveAdapter';
import { HORIZONS, REPORT_RUNS, modelLabel } from './config';
import { eventTermCount, SHIFT_KEYS, useForecast } from './useForecast';
import { CATS, T0, T_END } from '../../data/priors';
import { formatCount, formatIsoDate, formatPct, formatYearCompact, formatYearMonth } from '../format';
import { REALITY_SYNCED_THROUGH } from '../../data/observations';
import type { Tier } from '../charts/types';
import { getLang, t as tr } from '../i18n/lang';

/** 加权徽标：读数和现实事件各几项（事件为 0 时不提）。 */
function weightedLabel(readings: number, events: number): string {
  const rEn = `${readings} reading${readings === 1 ? '' : 's'}`, eEn = `${events} real-world event${events === 1 ? '' : 's'}`;
  if (events === 0) return tr(`已按 ${readings} 条读数加权`, `Weighted by ${rEn}`);
  if (readings === 0) return tr(`已按 ${events} 项现实事件加权`, `Weighted by ${eEn}`);
  return tr(`已按 ${readings} 条读数和 ${events} 项现实事件加权`, `Weighted by ${rEn} and ${eEn}`);
}

/** 模型的边界，每条中英各一份：改中文时一起改英文。 */
export const LIMITS: readonly { zh: string; en: string }[] = [
  {
    zh: '这是情景分布，不是预测：它回答“如果这些规律成立，各种结果大概各占多少”。结果对研究自动化斜率 v（AI 能接手的研究工作份额随有效算力涨得多快）的先验很敏感，而 v 现在只能从实验室在固定任务上的少数几组跨代重测和 2023 年以来的读数粗估。',
    en: 'This is a distribution of scenarios, not a prediction. It answers “if these regularities hold, roughly what share does each outcome get?” The result is very sensitive to the prior on the research automation slope v (how fast the share of research work AI can take over grows with effective compute). For now v can only be estimated roughly, from a few cross-generation retests that labs ran on fixed tasks and from readings since 2023.',
  },
  {
    zh: '如果真正卡住研究自动化的是研究判断力（决定下一步做什么），v 可能只有 0.5 左右。把 v 固定为 0.5 试算（5,000 条世界线，v1.6）：研发自动化的中位从 2032 年推迟到 2044 年，认知工作过半从 2037 年推迟到 2046 年。这只是敏感度，没有进先验。',
    en: 'If the real obstacle to automating research is research judgment (deciding what to do next), v may be only about 0.5. In a trial with v fixed at 0.5 (5,000 worldlines, v1.6), the median for AI R&D automation moves from 2032 to 2044, and half of cognitive work from 2037 to 2046. This is a sensitivity check only and is not in the prior.',
  },
  {
    zh: '认知四类工作的部署按扩散曲线走（自发采用占比 θ，参照以往技术普及的经验值）：在用份额低的时候主要靠已经用上的人带动，起步慢、后段快。AGI 之后的部署怎么走没有数据：能力远超人类以后，采用可能快得多，也可能被制度卡得更久。',
    en: 'Deployment of the four kinds of cognitive work follows a diffusion curve (the share of spontaneous adoption θ is taken from how earlier technologies spread). While few people use it, growth comes mainly from those who already do, so it starts slowly and speeds up later. There is no data on deployment after AGI: once AI is far beyond humans, adoption could be much faster, or institutions could hold it back for longer.',
  },
  {
    zh: '体力两类工作的部署没有改成扩散曲线，仍按部署时滞一阶追赶，另外被机器人数量封顶。',
    en: 'Deployment of the two kinds of physical work does not use a diffusion curve. It still catches up at a rate set by the deployment lag, and is also capped by the number of robots.',
  },
  {
    zh: '没有建模的东西：战争与地缘冲突、芯片供应链中断、大事故之后的全球暂停、对齐失败、社会和政治对失业的反应。它们只由“投资寒冬”和“监管减速”两个开关粗略代表。',
    en: 'Not modeled: war and geopolitical conflict, disruption of the chip supply chain, a global pause after a major accident, alignment failure, and social and political reactions to unemployment. Two switches, “investment winter” and “regulatory slowdown”, stand in for them only roughly.',
  },
  {
    zh: '时间跨度按有效算力的指数函数处理，没有单独建模“越往后翻倍越快”的超指数增长。',
    en: 'The time horizon is treated as an exponential function of effective compute. Faster-than-exponential growth, where each doubling comes sooner than the last, is not modeled separately.',
  },
  {
    zh: '研究投入里劳动和算力的替代弹性 σ_R 按先验抽（中位 0.8，约三分之二的世界线小于 1，AI 研究员再多也会被实验算力卡住），但这个先验只靠少数几篇口径不一的估计。',
    en: 'The elasticity of substitution between labor and compute in research, σ_R, is sampled from a prior (median 0.8; below 1 in about two thirds of worldlines, where experiment compute stays the bottleneck however many AI researchers there are). That prior rests on only a few estimates that do not measure quite the same thing.',
  },
  {
    zh: '世界产出只算到年增速 30%。之后的数字没有接地面的能量和物料约束，不能引用。',
    en: 'World output is only computed up to 30% annual growth. Numbers beyond that ignore the energy and material limits on the ground and should not be quoted.',
  },
  {
    zh: '太空段的 K = 1、K = 2 年份只由一个倍增时间决定，是量级估计。',
    en: 'The K = 1 and K = 2 dates in the space section are set by a single doubling time and are order-of-magnitude estimates.',
  },
  {
    zh: '六类工作的工资份额、起点份额和门槛是设定值，还没有用职业数据校准，不能回答某个具体职业哪年被替代。',
    en: 'The wage shares, starting shares and thresholds of the six kinds of work are assumed values. They have not been calibrated against occupational data, so the model cannot say in which year a specific job will be displaced.',
  },
  {
    zh: '模型不给投资建议。它能说清楚哪些假设推出哪些时间表，以及该盯哪几个读数。',
    en: 'The model gives no investment advice. What it can do is show which assumptions lead to which timelines, and which readings to watch.',
  },
];

const seconds = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : tr(`${(ms / 1000).toFixed(1)} 秒`, `${(ms / 1000).toFixed(1)} s`));
const horizonText = (t: number) => tr(`${Math.round(t)} 年`, String(Math.round(t)));

export function ReportPage() {
  const f = useForecast();
  const lang = getLang();   // 切换语言时，带名称的 useMemo 要重算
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

  const allRows = useMemo(() => (s ? milestoneRows(s, MAIN_KEYS, true) : []), [s, lang]);
  const rows = scope === 'core' ? allRows.filter((r) => HEADLINE_KEYS.includes(r.key)) : allRows;
  const catRows = useMemo(() => (s ? milestoneRows(s, CATEGORY_KEYS) : []), [s, lang]);
  const spaceRows = useMemo(() => (s ? milestoneRows(s, SPACE_KEYS) : []), [s, lang]);
  const headRows = useMemo(() => (s ? milestoneRows(s, HEADLINE_KEYS) : []), [s, lang]);
  const domain = useMemo(() => yearDomain(allRows, T0, tEnd), [allRows, tEnd]);
  const spaceDomain = useMemo(() => spanDomain(spaceRows, T0, tEnd), [spaceRows, tEnd]);
  const byYear = useMemo(() => (s ? byYearTable(s) : null), [s, lang]);
  const sens = useMemo(() => (s ? sensitivitySets(s) : []), [s, lang]);
  const signposts = useMemo(() => (s ? signpostData(s) : null), [s, lang]);
  const groups = useMemo(() => (f.ensemble ? groupTable(f.ensemble, w) : null), [f.ensemble, w, lang]);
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
          <p class="eyebrow">{tr('推演报告', 'Forecast report')}</p>
          <span class="report__synced" title={tr('每周对照现实一次：这天之前公开的现实读数已经查过', 'Checked against reality once a week: readings published up to this date have been reviewed')}>
            <Chip tone="accent"><span class="num">{tr('现实同步到 ', 'Synced with reality through ')}{formatIsoDate(REALITY_SYNCED_THROUGH)}</span></Chip>
          </span>
        </div>
        <h1 class="page-title">{tr(<>智能起飞的时间表，<wbr />按世界线数一数</>, 'A timeline of the intelligence takeoff, counted in worldlines')}</h1>
        <p class="lead">
          {tr(
            `这是 ${nText} 条世界线的情景分布，不是预测。每条世界线从先验里抽一组参数，用同一套方程从 2027 年推下去；`
              + '下面的年份说的是“在这些假设下，各种结果大概各占多少”。模型不给投资建议。',
            `This is a distribution of scenarios across ${nText} worldlines, not a prediction. Each worldline draws a set of parameters from the priors and runs the same equations forward from 2027. `
              + 'The years below say roughly what share each outcome gets under these assumptions. The model gives no investment advice.',
          )}
        </p>

        <div class="run-panel">
          <div class="run-panel__row">
            <span class="run-panel__label" id="horizon-label">{tr('推到', 'Run to')}</span>
            <SegmentedControl
              size="sm" label={tr('推演终点', 'End of the forecast')} value={String(f.settings.horizon)}
              onChange={(v) => f.update({ horizon: Number(v) })}
              options={HORIZONS.map((h) => ({ value: String(h), label: horizonText(h) }))}
            />
          </div>
          {(f.status === 'running' || f.status === 'summarizing') && (
            <ProgressBar
              value={f.status === 'running' ? f.progress : 1}
              label={f.status === 'running' ? tr(`正在推演 ${nText} 条世界线`, `Running ${nText} worldlines`) : tr('正在汇总轨迹分位带', 'Summarizing the trajectories')}
              valueText={f.status === 'running' ? formatPct(f.progress) : '…'}
            />
          )}
          {f.status === 'error' && <p class="notice notice--warn" role="alert">{tr('推演出错：', 'The forecast failed: ')}{f.error}</p>}
          <RunMeta f={f} />
        </div>

        <div class="row-wrap" aria-live="polite">
          {isPreview && f.preview && <Chip tone="warn">{tr(
            `预览：已完成 ${formatCount(f.preview.lines)} 条，完整的 ${nText} 条还在算`,
            `Preview: ${formatCount(f.preview.lines)} done, the full ${nText} are still running`,
          )}</Chip>}
          {Object.keys(f.beliefs).length > 0 && <Chip tone="accent">{tr('用的是你改过的先验', 'Using your modified priors')}</Chip>}
          {weighted && f.calibration && <Chip tone="accent">{weightedLabel(f.calibration.used.length, eventTermCount(f.calibration))}</Chip>}
        </div>

        <div class="stat-grid">
          {HEADLINE_KEYS.map((k) => {
            const r = headRows.find((x) => x.key === k);
            const info = milestoneInfo(k);
            return (
              <Stat
                key={k} label={info.short} pending={!r}
                value={r ? (Number.isFinite(r.p50) ? formatYearMonth(r.p50) : tr(`${horizonLabel}之后`, `After ${horizonLabel}`)) : '—'}
                detail={r ? tr(`八成 ${yc(r.p10)}–${yc(r.p90)}`, `80%: ${yc(r.p10)} – ${yc(r.p90)}`) : tr('正在推演', 'Running')}
              />
            );
          })}
        </div>
        <p class="fineprint">{tr('数字是中位年份：一半世界线早于它，一半晚于它。“八成”是 p10–p90 区间。', 'The large dates are medians: half of worldlines get there earlier, half later. “80%” is the p10–p90 interval.')}</p>
      </header>

      <Card
        id="milestones" level={2} title={tr('里程碑年份分布', 'When each milestone happens')}
        subtitle={tr('点一行看它的累积分布和说明。', 'Tap a row for its cumulative distribution and an explanation.')}
        actions={
          <SegmentedControl
            size="sm" label={tr('显示范围', 'Rows shown')} value={scope} onChange={setScope}
            options={[{ value: 'core', label: tr('四个里程碑', 'Main four') }, { value: 'all', label: tr(`全部 ${allRows.length || MAIN_KEYS.length} 项`, `All ${allRows.length || MAIN_KEYS.length}`) }]}
          />
        }
      >
        <IntervalChart
          title={tr('里程碑年份分布', 'When each milestone happens')} rows={rows} domain={domain} horizonLabel={horizonLabel}
          selectedKey={selected} onSelect={select} showTier loading={loading}
        />
        {scope === 'all' && (
          <div class="legend-inline" aria-hidden="true">
            <span class="swatch swatch--cog" />{tr('认知工作', 'Cognitive work')}
            <span class="swatch swatch--phys" />{tr('体力与机器人', 'Physical work and robots')}
            <span class="swatch swatch--accent" />{tr('能力与经济', 'Capability and economy')}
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
              {tr(
                `曲线按每条世界线的日期精确算出${weighted ? '（按观测加权；灰色虚线是先验）' : ''}；纵轴是到这时已经发生的世界线比例。`,
                `The curve is computed from the exact date in each worldline${weighted ? ' (weighted by observations; the dashed gray line is the prior)' : ''}. The vertical axis is the share of worldlines that have got there by then.`,
              )}
              {sel.reached < 0.995 && tr(
                `另有 ${formatPct(1 - sel.reached)} 的世界线到 ${horizonLabel}仍未发生。`,
                ` In ${formatPct(1 - sel.reached)} of worldlines it has not happened by ${horizonLabel}.`,
              )}
            </p>
          </div>
        )}
      </Card>

      <Card id="byyear" level={2} title={tr('到某年年底已经发生的概率', 'Probability of having happened by the end of a year')} subtitle={tr('颜色越深，概率越高。点名称在上图里查看。', 'Darker means more likely. Tap a name to see it in the chart above.')}>
        <ProbTable
          caption={tr('到某年年底已经发生的概率', 'Probability of having happened by the end of a year')} years={byYear?.years ?? []} rows={byYear?.rows ?? []} loading={loading}
          selectedKey={selected}
          onSelect={(k) => {
            setSelected(k);
            setScope('all');
            const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            document.getElementById('milestones')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
          }}
        />
      </Card>

      <Card id="categories" level={2} title={tr('六类工作各自过半的年份', 'When half of each kind of work is displaced')} subtitle={tr('能做和在用之间隔着部署时滞，认知四类还要等扩散（起步慢、后段快）；体力两类还卡在机器人数量上。', 'Between “can do” and “in use” lies a deployment lag. The four cognitive kinds also wait for diffusion (slow start, faster later); the two physical kinds are limited by the number of robots.')}>
        <IntervalChart
          title={tr('六类工作各自过半已替代的年份', 'When half of each of the six kinds of work is displaced')} rows={catRows} domain={domain} loading={loading}
          horizonLabel={horizonLabel} selectedKey={selected} onSelect={select}
        />
        <div class="legend-inline" aria-hidden="true">
          <span class="swatch swatch--cog" />{tr('认知类', 'Cognitive')}
          <span class="swatch swatch--phys" />{tr('体力类', 'Physical')}
        </div>
      </Card>

      <Card id="displacement" level={2} title={tr('六类工作的替代曲线', 'Displacement curves for six kinds of work')} subtitle={tr('每类工作已实际由 AI 或机器人在做的份额，随时间的中位和区间。', 'The share of each kind of work actually done by AI or robots over time: median and intervals.')}>
        <BandLegend />
        <div class="multiples">
          {CATS.map((c, j) => {
            const b = seriesBand(s, `aHat${j as 0 | 1 | 2 | 3 | 4 | 5}`, catLabel(c), c.phys ? 'phys' : 'cog', dispDomain[1]);
            return (
              <div class="multiples__cell" key={c.key}>
                <h4 class="multiples__title"><span class={`swatch swatch--${c.phys ? 'phys' : 'cog'}`} />{catLabel(c)}</h4>
                <BandChart compact title={tr(`${c.label}已替代份额`, `${catLabel(c)}: share displaced`)} domain={dispDomain} series={b ? [b] : []} loading={bandsLoading} />
              </div>
            );
          })}
        </div>
      </Card>

      <Card id="sensitivity" level={2} title={tr('哪些参数决定结果', 'Which parameters drive the result')} subtitle={tr('参数与里程碑年份的秩相关：条越长，这个参数对结果越要紧。', 'Rank correlation between each parameter and the milestone date: the longer the bar, the more the parameter matters.')}>
        <SegmentedControl
          size="sm" label={tr('目标里程碑', 'Milestone')} value={sensSet?.key ?? sensKey} onChange={setSensKey}
          options={(sens.length ? sens : [{ key: 'AR', label: sensLabel('AR'), items: [] }]).map((x) => ({ value: x.key, label: x.label }))}
        />
        <BarList
          title={tr(`与${sensSet?.label ?? ''}年份的秩相关`, `Rank correlation with the date of ${sensSet?.label ?? ''}`)} items={sensSet?.items ?? []} poleLabels={tr(['提前', '推迟'], ['earlier', 'later'])}
          caption={tr('参数取值越大时，里程碑是提前还是推迟。', 'Whether a larger value of the parameter brings the milestone forward or pushes it back.')} limit={8} showTier loading={loading}
        />
        {groups && groups.rows.length > 0 && (
          <Disclosure summary={tr('把世界线分组看中位年份', 'Median dates by group of worldlines')}>
            <p class="body-text">{tr(
              '按抽到的参数把这次推演的世界线分组，各组自己的中位年份。研究自动化斜率 v 高的那三分之一和低的那三分之一，差别最大：v 越高，研发自动化来得越早。',
              'The worldlines of this run grouped by the parameters they drew, with the median dates of each group. The biggest gap is between the third with the highest research automation slope v and the third with the lowest: the higher v is, the earlier AI R&D is automated.',
            )}</p>
            <div class="table-wrap" tabIndex={0} role="region" aria-label={tr('分组的中位年份', 'Median dates by group')}>
              <table class="data-table num">
                <thead>
                  <tr>
                    <th scope="col">{tr('分组', 'Group')}</th>
                    <th scope="col">{tr('占比', 'Share')}</th>
                    {groups.columns.map((c) => <th scope="col" key={c.key}>{c.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {groups.rows.map((r) => (
                    <tr key={r.label}>
                      <th scope="row">{r.label}</th>
                      <td>{formatPct(r.share)}</td>
                      {r.values.map((v, i) => <td key={i}>{Number.isFinite(v) ? v.toFixed(1) : tr('之后', 'later')}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p class="fineprint">{tr('表里写小数年：2031.1 就是 2031 年 2 月前后。', 'Dates are decimal years: 2031.1 is around February 2031.')}</p>
          </Disclosure>
        )}
        {Number.isFinite(capShare) && (
          <p class="body-text">
            {tr(
              `电力是尾部风险，不是中位瓶颈：中位世界线里有 ${formatPct(capShare)} 的时间算力增长被电力建设封顶。`,
              `Power is a tail risk, not the median bottleneck: in the median worldline, power construction caps compute growth ${formatPct(capShare)} of the time.`,
            )}
          </p>
        )}
      </Card>

      <Card id="signposts" level={2} title={tr('路标：该盯哪些读数', 'Signposts: which readings to watch')} subtitle={tr('参数看不见，但会在 2027–2028 年的公开数据里留下痕迹。把世界线按 AR 年份分成三组，同一时点的读数差别很大。', 'The parameters cannot be seen, but they leave traces in the public data of 2027–2028. Split into three groups by when AI research automation (AR) arrives, the worldlines give very different readings at the same date.')}>
        {signposts ? <SignpostList data={signposts} /> : <ChartState loading height={200} />}
      </Card>

      <Card id="space" level={2} title={tr('太空段：只是量级估计', 'Space: order-of-magnitude estimates only')} subtitle={tr('由 D 级参数决定，看量级，不看年份。', 'Set by tier D parameters. Read the magnitude, not the year.')}>
        <IntervalChart
          title={tr('太空段里程碑', 'Space milestones')} rows={spaceRows} domain={spaceDomain} horizonLabel={horizonLabel}
          selectedKey={selected} onSelect={select} showTier loading={loading}
        />
        {tEnd < T_END && (
          <div class="row-wrap">
            <p class="fineprint">{tr(
              `现在只推到 ${horizonLabel}，K = 2 在很多世界线里还没到。看完整的太空段要推到 ${horizonText(T_END)}（多花一点时间）。`,
              `This run stops at ${horizonLabel}, before many worldlines reach K = 2. Run to ${horizonText(T_END)} to see all of the space section (takes a little longer).`,
            )}</p>
            <button type="button" class="btn btn--secondary" onClick={() => f.update({ horizon: T_END })}>{tr('推到 ', 'Run to ')}{horizonText(T_END)}</button>
          </div>
        )}
      </Card>

      <Card id="beliefs" level={2} title={tr('我的信念', 'My beliefs')} subtitle={tr('拖动滑杆改先验，松手后重算。', 'Drag a slider to change a prior; the forecast reruns when you let go.')}>
        <BeliefsPanel
          specs={f.beliefSpecs} beliefs={f.beliefs} running={running}
          onChange={(b) => f.update({ beliefs: b })}
          baseline={f.baseline} mine={f.mine} shiftKeys={SHIFT_KEYS}
        />
      </Card>

      <Card id="observations" level={2} title={tr('观测更新', 'Updating on observations')} subtitle={tr('新的现实读数出来后，给每条世界线按似然加权，不用重跑，看分布往哪边移。', 'When a new real-world reading comes out, each worldline is weighted by how well it fits. No rerun is needed; see which way the distribution moves.')}>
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

      <Card id="personal" level={2} title={tr('个人面板', 'Your own work')} subtitle={tr('按你自己的任务构成（六类工作各占多少），看这些任务在模型里何时被替代，以及该盯哪些读数。', 'Set your own mix of the six kinds of work to see when the model has those tasks displaced, and which readings to watch.')}>
        <PersonalPanel
          mix={f.settings.mix} onChange={(mix) => f.update({ mix })}
          view={f.personal} pending={f.personalPending} weighted={!!f.weights}
          domain={dispDomain} horizonLabel={horizonLabel}
        />
      </Card>

      <Card id="tiers" level={2} title={tr('证据等级', 'Evidence tiers')}>
        <ul class="tier-list">
          {(['A', 'B', 'C', 'D'] as Tier[]).map((t) => (
            <li key={t}><Tag tier={t} full /><span>{tierNote(t)}</span></li>
          ))}
        </ul>
        <p class="body-text">
          {tr(
            '认知侧的里程碑由 A–C 级参数决定，可以当情景分布读；机器人开始造机器人之后的工业倍增和整个太空段由 D 级参数决定，只是量级估计。',
            'The cognitive milestones depend on tier A–C parameters and can be read as a distribution of scenarios. Industrial doubling after robots start building robots, and everything in space, depend on tier D parameters and are order-of-magnitude estimates only.',
          )}
        </p>
      </Card>

      <Card id="limits" level={2} title={tr('模型的边界', 'Limits of the model')}>
        <ol class="limits">
          {LIMITS.map((x) => <li key={x.zh}>{tr(x.zh, x.en)}</li>)}
        </ol>
      </Card>

      <footer class="page-footer">
        {/* 样例页只有中文 */}
        {lang === 'zh' && <a href="#/gallery" class="link">组件样例</a>}
        <span class="meta">{tr('推演结果是情景分布，不是预测，也不构成投资建议。', 'These results are a distribution of scenarios, not a prediction, and not investment advice.')}</span>
      </footer>
    </article>
  );
}

const yc = (v: number) => (Number.isFinite(v) ? formatYearCompact(v) : tr('之后', 'later'));

function RunMeta({ f }: { f: ReturnType<typeof useForecast> }) {
  const m = f.meta;
  if (!m) return <p class="meta num">{modelLabel()}</p>;
  const workerText = m.realWorkers
    ? tr(
      `${m.workers} 个 Worker${m.inlineWorkers ? `（${m.inlineWorkers} 个退回主线程）` : ''}`,
      `${m.workers} workers${m.inlineWorkers ? ` (${m.inlineWorkers} fell back to the main thread)` : ''}`,
    )
    : tr('浏览器不支持 Worker，在主线程分段运行', 'No Worker support in this browser; running in chunks on the main thread');
  return (
    <dl class="run-meta num">
      <div><dt>{tr('世界线', 'Lines')}</dt><dd>{tr(`${formatCount(m.n)} 条 · 种子 ${m.seed}`, `${formatCount(m.n)} · seed ${m.seed}`)}</dd></div>
      <div><dt>{tr('终点', 'End')}</dt><dd>{horizonText(m.tEnd)}</dd></div>
      <div><dt>{tr('用时', 'Time')}</dt><dd>
        {tr('推进 ', 'simulated in ')}{seconds(m.timings.simulated)}
        {m.timings.preview !== null ? tr(`（预览 ${seconds(m.timings.preview)}）`, ` (preview ${seconds(m.timings.preview)})`) : ''}
        {tr(' · 汇总完成 ', ' · summarized by ')}{seconds(m.timings.summarized)}
      </dd></div>
      <div><dt>{tr('并行', 'Parallel')}</dt><dd>{workerText}{m.hardwareConcurrency ? tr(`，本机 ${m.hardwareConcurrency} 个逻辑核`, `, ${m.hardwareConcurrency} logical cores`) : ''}{tr(`，${m.chunks} 段`, `, ${m.chunks} chunks`)}</dd></div>
      <div><dt>{tr('模型', 'Model')}</dt><dd>{modelLabel()}</dd></div>
    </dl>
  );
}
