// RevealView.tsx — 揭晓页的展示组件（全部无钩子；数据来自 revealModel.buildRevealModel，交互回调由 RevealPage 给）。
// 390×844 下单列：经营卡、校准卡、洞见与解锁、隐藏参数（每个参数一块，两列的键值，不横向滚动）、里程碑时间线（小图 + 答题点）、
// 复制周期、预测题表（每题一块）。长的几节折起来。

import type { ComponentChildren } from 'preact';
import { Card, Disclosure } from '../components/Basics';
import {
  INSTRUMENT_IDS, PRESET_IDS, unlockPrice, type CatalogId, type MetaSave, type RevealParamRow, type RevealQuestionRow,
} from '../../sim/meta';
import { CAL_MIN_ANSWERS } from '../../data/balance';
import { dayToYear } from '../../sim/calendar';
import { formatKardashev, formatNumber, formatPct, formatSigned, formatYearMonth } from '../format';
import { milestoneInfo, unitText } from '../forecast/labels';
import { MILESTONE_LABELS } from '../../sim/events';
import { ENDING_NAMES, INSTRUMENT_INFO, PRESET_INFO } from '../meta/catalog';
import { insightBalance } from '../meta/runMeta';
import { REVEAL_DISCLAIMER_EN, type MilestoneRefState, type RevealModel } from './revealModel';
import { t as tr } from '../i18n/lang';
import { formatGameDate, phaseName, tx } from '../i18n/simText';

// ---------------------------------------------------------------------------
// 小件
// ---------------------------------------------------------------------------

/** 两列的键值块（窄屏不横向滚动）。 */
function KV({ items }: { items: { k: string; v: ComponentChildren }[] }) {
  return (
    <dl class="kv">
      {items.map((it) => <div class="kv__item"><dt>{it.k}</dt><dd class="num">{it.v}</dd></div>)}
    </dl>
  );
}

const fmtP = (p: number | null | undefined): string => (p === null || p === undefined ? '—' : formatPct(p));
const fmtB = (b: number | null | undefined): string => (b === null || b === undefined ? '—' : b.toFixed(3));
const fmtSkill = (x: number | null): string => (x === null ? tr('不评', 'Not scored') : formatSigned(x, 2));
const fmtVal = (x: number | null, unit: string): string => (x === null || !Number.isFinite(x) ? '—' : `${formatNumber(x, 3)}${unit ? ` ${unit}` : ''}`);
const fmtRange = (mid: number | null, lo: number | null, hi: number | null): string =>
  tr(`${fmtVal(mid, '')}（${fmtVal(lo, '')}–${fmtVal(hi, '')}）`, `${fmtVal(mid, '')} (${fmtVal(lo, '')}–${fmtVal(hi, '')})`);
const fmtT = (t: number | null): string => (t === null || !Number.isFinite(t) ? tr('到推算终点没发生', 'did not happen by the end of the projection') : formatYearMonth(t));

export interface RevealStatus {
  /** 先验答题者：'running' 在推演、'done'、'error'（附原因）。 */
  prior: 'idle' | 'running' | 'done' | 'error';
  priorProgress: number | null;
  priorError: string | null;
  /** 面板补算：还剩几题；出错的原因。 */
  panelLeft: number;
  panelError: string | null;
}

// ---------------------------------------------------------------------------
// 经营卡
// ---------------------------------------------------------------------------

export function RunCardView({ m, kToday }: { m: RevealModel; kToday: number }) {
  const c = m.runCard, e = c.ending;
  const phaseDates = c.phaseDays.map((d, i) => ({ i, d })).filter((x) => x.i >= 1 && x.d >= 0);
  const runaway = e.kind === 'runaway' && m.revealDay > e.day;
  return (
    <Card title={tr(`经营：${ENDING_NAMES[e.kind]}`, `Operations: ${ENDING_NAMES[e.kind]}`)} subtitle={`${formatGameDate(e.day)} · ${phaseName(e.phase)}`}>
      <KV items={[
        { k: tr('结局', 'Ending'), v: ENDING_NAMES[e.kind] },
        { k: tr('年份', 'Year'), v: formatYearMonth(c.year) },
        { k: tr('到达', 'Reached'), v: phaseName(e.phase) },
        { k: tr('K 指数', 'K index'), v: formatKardashev(e.kCompute) },
        { k: tr('最差一年无人看管', 'Unsupervised, worst year'), v: formatPct(c.worstYearShare) },
        { k: tr('最长连续落后前沿', 'Longest run behind the frontier'), v: tr(`${c.maxSidekickStreakQ} 个季度`, `${c.maxSidekickStreakQ} quarters`) },
      ]} />
      <p class="fineprint">{tr(<>判定：{e.reason}</>, <>Ruling: {e.reason}</>)}</p>
      {runaway && (
        <div class="reveal-compare">
          <p class="reveal-sub">{tr('失控那天与揭晓那天', 'The day control was lost and the day of the reveal')}</p>
          <dl class="kv kv--3">
            <div class="kv__item kv__item--head"><dt> </dt><dd>{tr('失控那天', 'Day control was lost')}</dd><dd>{tr('揭晓那天', 'Day of the reveal')}</dd></div>
            <div class="kv__item"><dt>{tr('日期', 'Date')}</dt><dd class="num">{formatGameDate(e.day)}</dd><dd class="num">{formatGameDate(m.revealDay)}</dd></div>
            <div class="kv__item"><dt>{tr('K 指数', 'K index')}</dt><dd class="num">{formatKardashev(e.kCompute)}</dd><dd class="num">{formatKardashev(kToday)}</dd></div>
            <div class="kv__item"><dt>{tr('阶段', 'Phase')}</dt><dd>{phaseName(e.phase)}</dd><dd>{phaseName(Math.max(e.phase, ...phaseDates.map((x) => x.i)))}</dd></div>
          </dl>
          <p class="fineprint">{tr('失控之后的增长是 Grok 自己推的，不算你的经营。', 'Growth after control was lost was driven by Grok itself and does not count as your doing.')}</p>
        </div>
      )}
      {phaseDates.length > 0 && (
        <ul class="reveal-phases">
          {phaseDates.map((x) => <li><span>{phaseName(x.i)}</span><span class="num">{formatGameDate(x.d)}</span></li>)}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 校准卡
// ---------------------------------------------------------------------------

export function CalibrationCardView({ m, status }: { m: RevealModel; status: RevealStatus }) {
  const c = m.calibration;
  return (
    <Card title={tr('校准', 'Calibration')} subtitle={tr(`作答 ${c.nAnswered} / 已揭晓 ${c.nAsked} 题（只认每道题第一次的作答）`, `${c.nAnswered} answered / ${c.nAsked} resolved (only the first answer to each question counts)`)}>
      {!c.rated && <p class="notice">{tr(<>作答少于 {CAL_MIN_ANSWERS} 题：不评技巧分，也不发校准洞见。</>, <>Fewer than {CAL_MIN_ANSWERS} answers: no skill score and no calibration insight.</>)}</p>}
      <KV items={[
        { k: tr('你的 Brier', 'Your Brier'), v: fmtB(c.brier) },
        { k: tr('技巧分（对先验）', 'Skill score (vs the prior)'), v: fmtSkill(c.skill) },
        { k: tr(`先验答题者 Brier（同 ${c.vsPrior.n} 题）`, `Prior answerer’s Brier (same ${c.vsPrior.n} questions)`), v: fmtB(c.brierPrior) },
        { k: tr(`你在这 ${c.vsPrior.n} 题上`, `You on these ${c.vsPrior.n} questions`), v: fmtB(c.vsPrior.brierPlayer) },
        { k: tr(`面板答题者 Brier（同 ${c.vsPanel.n} 题）`, `Panel answerer’s Brier (same ${c.vsPanel.n} questions)`), v: fmtB(c.brierPanel) },
        { k: tr('比面板好多少', 'How much you beat the panel by'), v: fmtSkill(c.skillVsPanel) },
      ]} />
      <p class="fineprint">{tr('Brier 越小越好，全填 50% 每题 0.25。技巧分 = 1 − 你的 Brier ÷ 先验答题者的 Brier（在同一批作答的题上），大于 0 说明你比只看先验的人准。面板答题者通常更准：说明信号面板是个好老师。', 'Lower Brier is better; answering 50% every time scores 0.25 per question. Skill score = 1 − your Brier ÷ the prior answerer’s Brier (on the questions you answered). Above 0 means you were more accurate than someone who only looks at the prior. The panel answerer is usually more accurate, which shows the signal panel is a good teacher.')}</p>
      {status.prior === 'running' && (
        <p class="fineprint" role="status">{tr(<>先验答题者在推演年终题的概率{status.priorProgress !== null ? tr(`（${formatPct(status.priorProgress)}）`, ` (${formatPct(status.priorProgress)})`) : ''}……算完后技巧分会更新。</>, <>The prior answerer is computing probabilities for the year-end questions{status.priorProgress !== null ? tr(`（${formatPct(status.priorProgress)}）`, ` (${formatPct(status.priorProgress)})`) : ''}… The skill score updates when it finishes.</>)}</p>
      )}
      {status.prior === 'error' && <p class="action-error" role="alert">{tr(<>先验答题者没算出来：{status.priorError}</>, <>The prior answerer could not be computed: {status.priorError}</>)}</p>}
      {status.panelLeft > 0 && <p class="fineprint" role="status">{tr(<>还在补算 {status.panelLeft} 道年终题开题时的面板概率……</>, <>Still computing the panel’s probability at the time of asking for {status.panelLeft} year-end questions…</>)}</p>}
      {status.panelError && <p class="action-error" role="alert">{tr(<>面板概率补算失败：{status.panelError}</>, <>Could not compute the panel’s probabilities: {status.panelError}</>)}</p>}
      <Disclosure summary={tr('可靠性（你填的概率与实际发生的频率）', 'Reliability (your probabilities against how often things happened)')}>
        <ul class="reveal-bins">
          {c.reliability.map((b) => (
            <li>
              <span class="num">{formatPct(b.lo, { decimals: 0 })}–{formatPct(b.hi, { decimals: 0 })}</span>
              <span class="num">{tr(<>{b.n} 题</>, <>{b.n}</>)}</span>
              <span class="num">{tr(<>平均填 {fmtP(b.meanP)}</>, <>Average answer {fmtP(b.meanP)}</>)}</span>
              <span class="num">{tr(<>实际 {fmtP(b.freq)}</>, <>Actual {fmtP(b.freq)}</>)}</span>
            </li>
          ))}
        </ul>
      </Disclosure>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 洞见与解锁
// ---------------------------------------------------------------------------

export function InsightCardView({ m, meta, onBuy, buyError }: { m: RevealModel; meta: MetaSave; onBuy: (id: CatalogId) => void; buyError: string | null }) {
  const ins = m.insight;
  const balance = insightBalance(meta);
  const locked = [
    ...PRESET_IDS.filter((id) => !meta.unlocks.presets.includes(id)).map((id) => ({ id: id as CatalogId, name: PRESET_INFO[id].name, desc: PRESET_INFO[id].desc, price: unlockPrice(id) })),
    ...INSTRUMENT_IDS.filter((id) => !meta.unlocks.instruments.includes(id)).map((id) => ({ id: id as CatalogId, name: INSTRUMENT_INFO[id].name, desc: INSTRUMENT_INFO[id].desc, price: unlockPrice(id) })),
  ];
  return (
    <Card title={tr(`洞见 +${ins.total}`, `Insight +${ins.total}`)} subtitle={m.insightRecorded ? tr(`已记入跨局存档 · 余额 ${balance} 点`, `Recorded in the cross-run save · balance ${balance}`) : tr('揭晓记录写入跨局存档后发放', 'Awarded once the reveal is written to the cross-run save')}>
      <KV items={[
        { k: tr('到达的阶段', 'Phase reached'), v: `+${ins.phase}` },
        { k: tr('结局', 'Ending'), v: `+${ins.ending}` },
        { k: tr('校准', 'Calibration'), v: `+${ins.calib}` },
        { k: tr('合计', 'Total'), v: `+${ins.total}` },
      ]} />
      <p class="fineprint">{tr(<>洞见只换解锁，不换任何数值加成。每一局只在第一次揭晓时发一次。{meta.unlocks.speed64 ? tr('×64 流速已解锁。', '×64 speed is unlocked.') : ''}</>, <>Insight only unlocks things and never buys a numerical bonus. Each run pays out once, at its first reveal. {meta.unlocks.speed64 ? tr('×64 流速已解锁。', '×64 speed is unlocked.') : ''}</>)}</p>
      {locked.length > 0 && (
        <Disclosure summary={tr(`解锁（余额 ${balance} 点）`, `Unlocks (balance ${balance})`)}>
          <ul class="meta-list">
            {locked.map((it) => (
              <li class="meta-item is-locked">
                <div class="meta-item__head"><strong>{it.name}</strong><span class="meta-item__price num">{tr(<>{it.price} 洞见</>, <>{it.price} insight</>)}</span></div>
                <p class="fineprint">{it.desc}</p>
                <button type="button" class="btn btn--secondary btn--sm" disabled={!m.insightRecorded || balance < it.price} onClick={() => onBuy(it.id)}>
                  {balance >= it.price ? tr(`用 ${it.price} 点解锁`, `Unlock for ${it.price}`) : tr(`还差 ${it.price - balance} 点`, `${it.price - balance} more needed`)}
                </button>
              </li>
            ))}
          </ul>
          {buyError && <p class="action-error" role="alert">{buyError}</p>}
        </Disclosure>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 隐藏参数
// ---------------------------------------------------------------------------

function ParamBlock({ r, sw }: { r: RevealParamRow; sw: number | undefined }) {
  const prior = r.priorMedian === null ? '—' : fmtRange(r.priorMedian, r.priorP5, r.priorP95);
  const panel = r.panelMedian !== null
    ? fmtRange(r.panelMedian, r.panelLo80, r.panelHi80)
    : sw !== undefined ? tr(`起作用的概率 ${formatPct(sw)}`, `Probability of being active ${formatPct(sw)}`) : '—';
  return (
    <li class="reveal-param">
      <p class="reveal-param__name">{r.label}{r.unit ? <span class="fineprint">{tr(`（${r.unit}）`, ` (${unitText(r.unit)})`)}</span> : null}</p>
      <KV items={[
        { k: tr('真值', 'True value'), v: fmtVal(r.truth, '') },
        { k: tr('在先验里的分位', 'Percentile in the prior'), v: r.truthQuantile === null ? '—' : formatPct(Math.min(1, Math.max(0, r.truthQuantile))) },
        { k: tr('先验中位（90%）', 'Prior median (90%)'), v: prior },
        { k: tr('面板最后一次（80%）', 'Last panel (80%)'), v: panel },
      ]} />
    </li>
  );
}

export function ParamTableView({ m }: { m: RevealModel }) {
  const asOf = m.panelParamsAsOfDay;
  return (
    <section class="reveal-sec" aria-labelledby="reveal-params">
      <h2 class="reveal-sec__title" id="reveal-params">{tr('隐藏参数', 'Hidden parameters')}</h2>
      <p class="fineprint">{tr(<>每个先验键的真值、先验中位与 90% 区间、真值落在先验的哪个分位。{asOf !== null ? tr(`面板一栏是 ${formatGameDate(asOf)} 那一次的后验中位与 80% 区间（本机侧缓存）。`, `The panel column shows the posterior median and 80% interval from ${formatGameDate(asOf)} (cached on this device).`) : tr('本机没有这一局的面板记录（换过设备、导入的存档或清过缓存），面板一栏空着。', 'This device has no panel record for this run (another device, an imported save or a cleared cache), so the panel column is empty.')}</>, <>For every prior key: the true value, the prior median and 90% interval, and where the true value falls in the prior. {asOf !== null ? tr(`面板一栏是 ${formatGameDate(asOf)} 那一次的后验中位与 80% 区间（本机侧缓存）。`, `The panel column shows the posterior median and 80% interval from ${formatGameDate(asOf)} (cached on this device).`) : tr('本机没有这一局的面板记录（换过设备、导入的存档或清过缓存），面板一栏空着。', 'This device has no panel record for this run (another device, an imported save or a cleared cache), so the panel column is empty.')}</>)}
      </p>
      {/* 32 个参数每个约 130 px，展开约五屏：默认折起，免得把时间线压到很下面 */}
      <Disclosure summary={tr(`展开 ${m.params.length} 个参数（真值、先验、面板）`, `Show ${m.params.length} parameters (true value, prior, panel)`)}>
        <ul class="reveal-params">{m.params.map((r) => <ParamBlock r={r} sw={m.panelSwitches[r.key]} />)}</ul>
      </Disclosure>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 里程碑时间线
// ---------------------------------------------------------------------------

const MINI_W = 320, MINI_H = 96, MINI_PAD = { l: 34, r: 6, t: 6, b: 16 };

/** 一个里程碑的小图：横轴 = 面板数据截至的时刻，纵轴 = 面板给的日期（80% 带与中位）；虚线 = 真实日期。无钩子。 */
export function MilestoneMini({ ms }: { ms: RevealModel['timeline']['milestones'][number] }) {
  const pts = ms.bands.filter((b) => Number.isFinite(b.t)).sort((a, b) => a.t - b.t);
  if (pts.length === 0) return null;
  const finite = (x: number) => Number.isFinite(x);
  const ys = pts.flatMap((b) => [b.lo80, b.median, b.hi80]).filter(finite);
  if (ms.trueT !== null) ys.push(ms.trueT);
  const yLo = Math.floor(Math.min(...ys, pts[0].t)), yHi = Math.ceil(Math.max(...ys)) + 1;
  const xLo = pts[0].t, xHi = Math.max(pts[pts.length - 1].t, xLo + 0.25);
  const X = (t: number) => MINI_PAD.l + ((t - xLo) / (xHi - xLo)) * (MINI_W - MINI_PAD.l - MINI_PAD.r);
  const Y = (v: number) => {
    const c = finite(v) ? v : yHi;
    return MINI_PAD.t + (1 - (c - yLo) / (yHi - yLo)) * (MINI_H - MINI_PAD.t - MINI_PAD.b);
  };
  const top = pts.map((b, i) => `${i ? 'L' : 'M'}${X(b.t).toFixed(1)},${Y(b.hi80).toFixed(1)}`).join('');
  const bot = [...pts].reverse().map((b) => `L${X(b.t).toFixed(1)},${Y(b.lo80).toFixed(1)}`).join('');
  const med = pts.map((b, i) => `${i ? 'L' : 'M'}${X(b.t).toFixed(1)},${Y(b.median).toFixed(1)}`).join('');
  const last = pts[pts.length - 1];
  const name = milestoneInfo(ms.key).name;
  const label = tr(`${name}：面板从 ${formatYearMonth(pts[0].t)} 到 ${formatYearMonth(last.t)} 的 ${pts.length} 次读数，最后一次中位 ${fmtT(last.median)}`, `${name}: ${pts.length} panel readings from ${formatYearMonth(pts[0].t)} to ${formatYearMonth(last.t)}; last median ${fmtT(last.median)}`)
    + tr(`（八成 ${fmtT(last.lo80)}–${fmtT(last.hi80)}）；真实 ${fmtT(ms.trueT)}。`, ` (80% ${fmtT(last.lo80)}–${fmtT(last.hi80)}); true ${fmtT(ms.trueT)}.`);
  return (
    <svg class="chart-svg reveal-mini band--accent" viewBox={`0 0 ${MINI_W} ${MINI_H}`} width="100%" role="img" aria-label={label}>
      <line class="axis-line" x1={MINI_PAD.l} x2={MINI_W - MINI_PAD.r} y1={MINI_H - MINI_PAD.b} y2={MINI_H - MINI_PAD.b} />
      <text class="axis-label" x={MINI_PAD.l - 4} y={MINI_PAD.t + 10} text-anchor="end">{yHi}</text>
      <text class="axis-label" x={MINI_PAD.l - 4} y={MINI_H - MINI_PAD.b} text-anchor="end">{yLo}</text>
      <text class="axis-label" x={MINI_PAD.l} y={MINI_H - 2}>{formatYearMonth(xLo)}</text>
      <text class="axis-label" x={MINI_W - MINI_PAD.r} y={MINI_H - 2} text-anchor="end">{formatYearMonth(xHi)}</text>
      <path class="band-80" d={`${top}${bot}Z`} />
      <path class="band-median" d={med} />
      {ms.trueT !== null && <line class="reveal-true" x1={MINI_PAD.l} x2={MINI_W - MINI_PAD.r} y1={Y(ms.trueT)} y2={Y(ms.trueT)} />}
      {pts.map((b) => (
        <circle class="reveal-hit" cx={X(b.t)} cy={Y(b.median)} r={6}>
          <title>{tr(`截至 ${formatYearMonth(b.t)}：中位 ${fmtT(b.median)}（八成 ${fmtT(b.lo80)}–${fmtT(b.hi80)}）`, `As of ${formatYearMonth(b.t)}: median ${fmtT(b.median)} (80% ${fmtT(b.lo80)}–${fmtT(b.hi80)})`)}</title>
        </circle>
      ))}
    </svg>
  );
}

/** 里程碑的名字：推演页的标签表有的用它（与推演页同名），没有的（C1–C5、PEARTH）用事件日志的说明。 */
function milestoneName(key: string): string {
  const info = milestoneInfo(key);
  return info.name !== key ? info.name : tx((MILESTONE_LABELS as Readonly<Record<string, string | undefined>>)[key] ?? key);
}

export function TimelineView({ m }: { m: RevealModel }) {
  const tl = m.timeline;
  const refsById = new Map(m.milestoneRefs.map((r) => [r.q.id, r]));
  const p4 = tl.playerPhaseEnteredDay[4] ?? -1;
  return (
    <section class="reveal-sec" aria-labelledby="reveal-tl">
      <h2 class="reveal-sec__title" id="reveal-tl">{tr('里程碑时间线', 'Milestone timeline')}</h2>
      <p class="fineprint">{tr(<>真实日期（虚线）对照信号面板在各季度给的 80% 区间（带）与中位（线）。{m.panelQuarters === 0 ? tr('本机没有这一局的面板记录，只列真实日期与你的回答。', 'This device has no panel record for this run, so only true dates and your answers are listed.') : ''}</>, <>True dates (dashed) against the signal panel’s 80% interval (band) and median (line) each quarter. {m.panelQuarters === 0 ? tr('本机没有这一局的面板记录，只列真实日期与你的回答。', 'This device has no panel record for this run, so only true dates and your answers are listed.') : ''}</>)}
      </p>
      <ul class="reveal-ms">
        {tl.milestones.map((ms) => {
          const ans = tl.answers.filter((a) => a.key === ms.key);
          return (
            <li class="reveal-ms__item">
              <p class="reveal-ms__head"><strong>{milestoneName(ms.key)}</strong><span class="num">{tr(<>真实：{fmtT(ms.trueT)}</>, <>True: {fmtT(ms.trueT)}</>)}</span></p>
              <MilestoneMini ms={ms} />
              {ans.length > 0 && (
                <ul class="reveal-answers">
                  {ans.map((a) => {
                    const ref = refsById.get(a.id);
                    return (
                      <li class="fineprint">
                        {tr(<>{formatGameDate(a.askedDay)} 问“{Math.round(a.deadlineT)} 年前发生？”：你 {fmtP(a.p)} · 先验 {fmtP(ref?.prior)} · 面板 {fmtP(ref?.panel)}{' → '}{a.outcome === null ? tr('没揭晓', 'not resolved') : a.outcome ? tr('发生了', 'Happened') : tr('没发生', 'did not happen')}</>, <>{formatGameDate(a.askedDay)} asked “before {Math.round(a.deadlineT)}?”: you {fmtP(a.p)} · prior {fmtP(ref?.prior)} · panel {fmtP(ref?.panel)}{' → '}{a.outcome === null ? tr('没揭晓', 'not resolved') : a.outcome ? tr('发生了', 'Happened') : tr('没发生', 'did not happen')}</>)}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <Disclosure summary={tr('世界模型对这条线的太空段推演（游戏里不显示）', 'The world model’s space projection for this line (not shown during play)')}>
        <KV items={[
          { k: tr('世界推演到 K = 1', 'World model reaches K = 1'), v: fmtT(tl.worldSpace.k1T) },
          { k: tr('你进入阶段四（K = 1.0）', 'You entered phase four (K = 1.0)'), v: p4 >= 0 ? formatYearMonth(dayToYear(p4)) : tr('没到', 'Not reached') },
          { k: tr('世界推演到 K = 2', 'World model reaches K = 2'), v: fmtT(tl.worldSpace.k2T) },
          { k: tr('你的结局', 'Your ending'), v: `${ENDING_NAMES[m.runCard.ending.kind]} · ${formatYearMonth(m.runCard.year)}` },
        ]} />
      </Disclosure>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 复制周期
// ---------------------------------------------------------------------------

export function CycleView({ m }: { m: RevealModel }) {
  const c = m.cycle;
  if (c === null) return null;
  const last = c.band[c.band.length - 1];
  return (
    <section class="reveal-sec" aria-labelledby="reveal-cycle">
      <h2 class="reveal-sec__title" id="reveal-cycle">{tr('复制周期', 'Replication cycle')}</h2>
      <KV items={[
        { k: tr('隐藏的有效周期', 'Hidden effective cycle'), v: tr(`${formatNumber(c.teffYears, 3)} 年`, `${formatNumber(c.teffYears, 3)} years`) },
        { k: tr('换成一轮基准用时', 'As the base length of one cycle'), v: tr(`${formatNumber(c.baseDays, 3)} 天`, `${formatNumber(c.baseDays, 3)} days`) },
        { k: tr('你的公开后验（最后）', 'Your public posterior (last)'), v: last ? tr(`${formatNumber(last.medianDays, 3)} 天（${formatNumber(last.lo80Days, 3)}–${formatNumber(last.hi80Days, 3)}）`, `${formatNumber(last.medianDays, 3)} days (${formatNumber(last.lo80Days, 3)}–${formatNumber(last.hi80Days, 3)})`) : tr('没有观测', 'No observations') },
        { k: tr('观测轮数', 'Cycles observed'), v: last ? tr(`${last.n} 轮`, `${last.n}`) : '0' },
      ]} />
      {c.band.length > 1 && (
        <Disclosure summary={tr('后验随轮数收窄', 'The posterior narrows with each cycle')}>
          <ul class="reveal-bins">
            {c.band.map((p) => (
              <li><span class="num">{tr(<>第 {p.n} 轮</>, <>Cycle {p.n}</>)}</span><span class="num">{tr(<>中位 {formatNumber(p.medianDays, 3)} 天</>, <>Median {formatNumber(p.medianDays, 3)} days</>)}</span><span class="num">{formatNumber(p.lo80Days, 3)}–{formatNumber(p.hi80Days, 3)}</span></li>
            ))}
          </ul>
        </Disclosure>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 预测题表
// ---------------------------------------------------------------------------

const KIND_NAMES: Record<RevealQuestionRow['kind'], string> = { get milestone() { return tr('年终题', 'Year-end question'); }, get cycle() { return tr('复制题', 'Replication question'); }, get param() { return tr('参数题', 'Parameter question'); } };

function QuestionBlock({ r, mref }: { r: RevealQuestionRow; mref: MilestoneRefState | undefined }) {
  const late = mref?.late ? tr('（揭晓时补算）', ' (computed at the reveal)') : '';
  return (
    <li class="reveal-q">
      <p class="reveal-q__head"><span class="chip">{KIND_NAMES[r.kind]}</span><span class="fineprint">{formatGameDate(r.askedDay)}</span>
        <span class="reveal-q__out">{r.outcome === null ? tr('没揭晓', 'not resolved') : r.outcome ? tr('发生了', 'Happened') : tr('没发生', 'did not happen')}</span></p>
      <p class="reveal-q__text">{r.text}</p>
      <KV items={[
        { k: tr('你（第一次）', 'You (first answer)'), v: `${fmtP(r.p)} · ${fmtB(r.brierPlayer)}` },
        { k: tr('先验答题者', 'Prior answerer'), v: `${fmtP(r.priorP)} · ${fmtB(r.brierPrior)}` },
        { k: tr(`面板答题者${late}`, `Panel answerer${late}`), v: `${fmtP(r.panelP)} · ${fmtB(r.brierPanel)}` },
      ]} />
    </li>
  );
}

export function QuestionTableView({ m }: { m: RevealModel }) {
  const refs = new Map(m.milestoneRefs.map((x) => [x.q.id, x]));
  const rows = m.questions.slice().sort((a, b) => a.askedDay - b.askedDay);
  return (
    <section class="reveal-sec" aria-labelledby="reveal-q">
      <h2 class="reveal-sec__title" id="reveal-q">{tr('预测题', 'Forecast questions')}</h2>
      <p class="fineprint">{tr('每格是“概率 · Brier”。玩家只认第一次的作答；没作答的题不计分。', 'Each cell is “probability · Brier”. Only your first answer counts; unanswered questions are not scored.')}</p>
      <Disclosure summary={tr(`${rows.length} 道题`, `${rows.length} questions`)}>
        <ul class="reveal-qs">{rows.map((r) => <QuestionBlock r={r} mref={refs.get(r.id)} />)}</ul>
      </Disclosure>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 整页
// ---------------------------------------------------------------------------

export interface RevealViewProps {
  m: RevealModel;
  meta: MetaSave;
  status: RevealStatus;
  /** 揭晓那天的 K 指数（失控时与失控那天对照）。 */
  kToday: number;
  onBuy: (id: CatalogId) => void;
  buyError: string | null;
  /** 页尾的操作（开始下一局）。 */
  footer?: ComponentChildren;
}

export function RevealView({ m, meta, status, kToday, onBuy, buyError, footer }: RevealViewProps) {
  return (
    <div class="reveal">
      <div class="reveal__inner">
        <p class="eyebrow">{tr(<>揭晓 · {ENDING_NAMES[m.runCard.ending.kind]}{m.runCard.ending.kind === 'symbiosis' ? tr('（真结局）', ' (true ending)') : ''}</>, <>Reveal · {ENDING_NAMES[m.runCard.ending.kind]}{m.runCard.ending.kind === 'symbiosis' ? tr('（真结局）', ' (true ending)') : ''}</>)}</p>
        <h1 class="page-title">{tr('这条世界线的底牌', 'The hidden cards of this world line')}</h1>
        <p class="notice" role="note">{tr(m.disclaimer, REVEAL_DISCLAIMER_EN)}</p>
        <RunCardView m={m} kToday={kToday} />
        <CalibrationCardView m={m} status={status} />
        <InsightCardView m={m} meta={meta} onBuy={onBuy} buyError={buyError} />
        <ParamTableView m={m} />
        <TimelineView m={m} />
        <CycleView m={m} />
        <QuestionTableView m={m} />
        {footer}
      </div>
    </div>
  );
}
