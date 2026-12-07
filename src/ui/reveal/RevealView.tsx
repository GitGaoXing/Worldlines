// RevealView.tsx — 揭晓页的展示组件（全部无钩子；数据来自 revealModel.buildRevealModel，交互回调由 RevealPage 给）。
// 390×844 下单列：经营卡、校准卡、洞见与解锁、隐藏参数（每个参数一块，两列的键值，不横向滚动）、里程碑时间线（小图 + 答题点）、
// 复制周期、预测题表（每题一块）。长的几节折起来。

import type { ComponentChildren } from 'preact';
import { Card, Disclosure } from '../components/Basics';
import {
  INSTRUMENT_IDS, PRESET_IDS, unlockPrice, type CatalogId, type MetaSave, type RevealParamRow, type RevealQuestionRow,
} from '../../sim/meta';
import { CAL_MIN_ANSWERS } from '../../data/balance';
import { dayToYear, formatGameDate } from '../../sim/calendar';
import { phaseName } from '../../sim/phases';
import { formatKardashev, formatNumber, formatPct, formatSigned, formatYearMonth } from '../format';
import { milestoneInfo } from '../forecast/labels';
import { MILESTONE_LABELS } from '../../sim/events';
import { ENDING_NAMES, INSTRUMENT_INFO, PRESET_INFO } from '../meta/catalog';
import { insightBalance } from '../meta/runMeta';
import type { MilestoneRefState, RevealModel } from './revealModel';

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
const fmtSkill = (x: number | null): string => (x === null ? '不评' : formatSigned(x, 2));
const fmtVal = (x: number | null, unit: string): string => (x === null || !Number.isFinite(x) ? '—' : `${formatNumber(x, 3)}${unit ? ` ${unit}` : ''}`);
const fmtT = (t: number | null): string => (t === null || !Number.isFinite(t) ? '到推算终点没发生' : formatYearMonth(t));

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
    <Card title={`经营：${ENDING_NAMES[e.kind]}`} subtitle={`${formatGameDate(e.day)} · ${phaseName(e.phase)}`}>
      <KV items={[
        { k: '结局', v: ENDING_NAMES[e.kind] },
        { k: '年份', v: formatYearMonth(c.year) },
        { k: '到达', v: phaseName(e.phase) },
        { k: 'K 指数', v: formatKardashev(e.kCompute) },
        { k: '最差一年无人看管', v: formatPct(c.worstYearShare) },
        { k: '最长连续落后前沿', v: `${c.maxSidekickStreakQ} 个季度` },
      ]} />
      <p class="fineprint">判定：{e.reason}</p>
      {runaway && (
        <div class="reveal-compare">
          <p class="reveal-sub">失控那天与揭晓那天</p>
          <dl class="kv kv--3">
            <div class="kv__item kv__item--head"><dt> </dt><dd>失控那天</dd><dd>揭晓那天</dd></div>
            <div class="kv__item"><dt>日期</dt><dd class="num">{formatGameDate(e.day)}</dd><dd class="num">{formatGameDate(m.revealDay)}</dd></div>
            <div class="kv__item"><dt>K 指数</dt><dd class="num">{formatKardashev(e.kCompute)}</dd><dd class="num">{formatKardashev(kToday)}</dd></div>
            <div class="kv__item"><dt>阶段</dt><dd>{phaseName(e.phase)}</dd><dd>{phaseName(Math.max(e.phase, ...phaseDates.map((x) => x.i)))}</dd></div>
          </dl>
          <p class="fineprint">失控之后的增长是 Grok 自己推的，不算你的经营。</p>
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
    <Card title="校准" subtitle={`作答 ${c.nAnswered} / 已揭晓 ${c.nAsked} 题（只认每道题第一次的作答）`}>
      {!c.rated && <p class="notice">作答少于 {CAL_MIN_ANSWERS} 题：不评技巧分，也不发校准洞见。</p>}
      <KV items={[
        { k: '你的 Brier', v: fmtB(c.brier) },
        { k: '技巧分（对先验）', v: fmtSkill(c.skill) },
        { k: `先验答题者 Brier（同 ${c.vsPrior.n} 题）`, v: fmtB(c.brierPrior) },
        { k: `你在这 ${c.vsPrior.n} 题上`, v: fmtB(c.vsPrior.brierPlayer) },
        { k: `面板答题者 Brier（同 ${c.vsPanel.n} 题）`, v: fmtB(c.brierPanel) },
        { k: '比面板好多少', v: fmtSkill(c.skillVsPanel) },
      ]} />
      <p class="fineprint">
        Brier 越小越好，全填 50% 每题 0.25。技巧分 = 1 − 你的 Brier ÷ 先验答题者的 Brier（在同一批作答的题上），大于 0 说明你比只看先验的人准。
        面板答题者通常更准：说明信号面板是个好老师。
      </p>
      {status.prior === 'running' && (
        <p class="fineprint" role="status">先验答题者在推演年终题的概率{status.priorProgress !== null ? `（${formatPct(status.priorProgress)}）` : ''}……算完后技巧分会更新。</p>
      )}
      {status.prior === 'error' && <p class="action-error" role="alert">先验答题者没算出来：{status.priorError}</p>}
      {status.panelLeft > 0 && <p class="fineprint" role="status">还在补算 {status.panelLeft} 道年终题开题时的面板概率……</p>}
      {status.panelError && <p class="action-error" role="alert">面板概率补算失败：{status.panelError}</p>}
      <Disclosure summary="可靠性（你填的概率与实际发生的频率）">
        <ul class="reveal-bins">
          {c.reliability.map((b) => (
            <li>
              <span class="num">{formatPct(b.lo, { decimals: 0 })}–{formatPct(b.hi, { decimals: 0 })}</span>
              <span class="num">{b.n} 题</span>
              <span class="num">平均填 {fmtP(b.meanP)}</span>
              <span class="num">实际 {fmtP(b.freq)}</span>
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
    <Card title={`洞见 +${ins.total}`} subtitle={m.insightRecorded ? `已记入跨局存档 · 余额 ${balance} 点` : '揭晓记录写入跨局存档后发放'}>
      <KV items={[
        { k: '到达的阶段', v: `+${ins.phase}` },
        { k: '结局', v: `+${ins.ending}` },
        { k: '校准', v: `+${ins.calib}` },
        { k: '合计', v: `+${ins.total}` },
      ]} />
      <p class="fineprint">洞见只换解锁，不换任何数值加成。每一局只在第一次揭晓时发一次。{meta.unlocks.speed64 ? '×64 流速已解锁。' : ''}</p>
      {locked.length > 0 && (
        <Disclosure summary={`解锁（余额 ${balance} 点）`}>
          <ul class="meta-list">
            {locked.map((it) => (
              <li class="meta-item is-locked">
                <div class="meta-item__head"><strong>{it.name}</strong><span class="meta-item__price num">{it.price} 洞见</span></div>
                <p class="fineprint">{it.desc}</p>
                <button type="button" class="btn btn--secondary btn--sm" disabled={!m.insightRecorded || balance < it.price} onClick={() => onBuy(it.id)}>
                  {balance >= it.price ? `用 ${it.price} 点解锁` : `还差 ${it.price - balance} 点`}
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
  const prior = r.priorMedian === null ? '—' : `${fmtVal(r.priorMedian, '')}（${fmtVal(r.priorP5, '')}–${fmtVal(r.priorP95, '')}）`;
  const panel = r.panelMedian !== null
    ? `${fmtVal(r.panelMedian, '')}（${fmtVal(r.panelLo80, '')}–${fmtVal(r.panelHi80, '')}）`
    : sw !== undefined ? `起作用的概率 ${formatPct(sw)}` : '—';
  return (
    <li class="reveal-param">
      <p class="reveal-param__name">{r.label}{r.unit ? <span class="fineprint">（{r.unit}）</span> : null}</p>
      <KV items={[
        { k: '真值', v: fmtVal(r.truth, '') },
        { k: '在先验里的分位', v: r.truthQuantile === null ? '—' : formatPct(Math.min(1, Math.max(0, r.truthQuantile))) },
        { k: '先验中位（90%）', v: prior },
        { k: '面板最后一次（80%）', v: panel },
      ]} />
    </li>
  );
}

export function ParamTableView({ m }: { m: RevealModel }) {
  const asOf = m.panelParamsAsOfDay;
  return (
    <section class="reveal-sec" aria-labelledby="reveal-params">
      <h2 class="reveal-sec__title" id="reveal-params">隐藏参数</h2>
      <p class="fineprint">
        每个先验键的真值、先验中位与 90% 区间、真值落在先验的哪个分位。
        {asOf !== null ? `面板一栏是 ${formatGameDate(asOf)} 那一次的后验中位与 80% 区间（本机侧缓存）。` : '本机没有这一局的面板记录（换过设备、导入的存档或清过缓存），面板一栏空着。'}
      </p>
      {/* 32 个参数每个约 130 px，展开约五屏：默认折起，免得把时间线压到很下面 */}
      <Disclosure summary={`展开 ${m.params.length} 个参数（真值、先验、面板）`}>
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
  const label = `${name}：面板从 ${formatYearMonth(pts[0].t)} 到 ${formatYearMonth(last.t)} 的 ${pts.length} 次读数，最后一次中位 ${fmtT(last.median)}`
    + `（八成 ${fmtT(last.lo80)}–${fmtT(last.hi80)}）；真实 ${fmtT(ms.trueT)}。`;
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
          <title>{`截至 ${formatYearMonth(b.t)}：中位 ${fmtT(b.median)}（八成 ${fmtT(b.lo80)}–${fmtT(b.hi80)}）`}</title>
        </circle>
      ))}
    </svg>
  );
}

/** 里程碑的名字：推演页的标签表有的用它（与推演页同名），没有的（C1–C5、PEARTH）用事件日志的说明。 */
function milestoneName(key: string): string {
  const info = milestoneInfo(key);
  return info.name !== key ? info.name : (MILESTONE_LABELS as Readonly<Record<string, string | undefined>>)[key] ?? key;
}

export function TimelineView({ m }: { m: RevealModel }) {
  const tl = m.timeline;
  const refsById = new Map(m.milestoneRefs.map((r) => [r.q.id, r]));
  const p4 = tl.playerPhaseEnteredDay[4] ?? -1;
  return (
    <section class="reveal-sec" aria-labelledby="reveal-tl">
      <h2 class="reveal-sec__title" id="reveal-tl">里程碑时间线</h2>
      <p class="fineprint">
        真实日期（虚线）对照信号面板在各季度给的 80% 区间（带）与中位（线）。{m.panelQuarters === 0 ? '本机没有这一局的面板记录，只列真实日期与你的回答。' : ''}
      </p>
      <ul class="reveal-ms">
        {tl.milestones.map((ms) => {
          const ans = tl.answers.filter((a) => a.key === ms.key);
          return (
            <li class="reveal-ms__item">
              <p class="reveal-ms__head"><strong>{milestoneName(ms.key)}</strong><span class="num">真实：{fmtT(ms.trueT)}</span></p>
              <MilestoneMini ms={ms} />
              {ans.length > 0 && (
                <ul class="reveal-answers">
                  {ans.map((a) => {
                    const ref = refsById.get(a.id);
                    return (
                      <li class="fineprint">
                        {formatGameDate(a.askedDay)} 问“{Math.round(a.deadlineT)} 年前发生？”：你 {fmtP(a.p)} · 先验 {fmtP(ref?.prior)} · 面板 {fmtP(ref?.panel)}
                        {' → '}{a.outcome === null ? '没揭晓' : a.outcome ? '发生了' : '没发生'}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <Disclosure summary="世界模型对这条线的太空段推演（游戏里不显示）">
        <KV items={[
          { k: '世界推演到 K = 1', v: fmtT(tl.worldSpace.k1T) },
          { k: '你进入阶段四（K = 1.0）', v: p4 >= 0 ? formatYearMonth(dayToYear(p4)) : '没到' },
          { k: '世界推演到 K = 2', v: fmtT(tl.worldSpace.k2T) },
          { k: '你的结局', v: `${ENDING_NAMES[m.runCard.ending.kind]} · ${formatYearMonth(m.runCard.year)}` },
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
      <h2 class="reveal-sec__title" id="reveal-cycle">复制周期</h2>
      <KV items={[
        { k: '隐藏的有效周期', v: `${formatNumber(c.teffYears, 3)} 年` },
        { k: '换成一轮基准用时', v: `${formatNumber(c.baseDays, 3)} 天` },
        { k: '你的公开后验（最后）', v: last ? `${formatNumber(last.medianDays, 3)} 天（${formatNumber(last.lo80Days, 3)}–${formatNumber(last.hi80Days, 3)}）` : '没有观测' },
        { k: '观测轮数', v: last ? `${last.n} 轮` : '0' },
      ]} />
      {c.band.length > 1 && (
        <Disclosure summary="后验随轮数收窄">
          <ul class="reveal-bins">
            {c.band.map((p) => (
              <li><span class="num">第 {p.n} 轮</span><span class="num">中位 {formatNumber(p.medianDays, 3)} 天</span><span class="num">{formatNumber(p.lo80Days, 3)}–{formatNumber(p.hi80Days, 3)}</span></li>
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

const KIND_NAMES: Record<RevealQuestionRow['kind'], string> = { milestone: '年终题', cycle: '复制题', param: '参数题' };

function QuestionBlock({ r, mref }: { r: RevealQuestionRow; mref: MilestoneRefState | undefined }) {
  const late = mref?.late ? '（揭晓时补算）' : '';
  return (
    <li class="reveal-q">
      <p class="reveal-q__head"><span class="chip">{KIND_NAMES[r.kind]}</span><span class="fineprint">{formatGameDate(r.askedDay)}</span>
        <span class="reveal-q__out">{r.outcome === null ? '没揭晓' : r.outcome ? '发生了' : '没发生'}</span></p>
      <p class="reveal-q__text">{r.text}</p>
      <KV items={[
        { k: '你（第一次）', v: `${fmtP(r.p)} · ${fmtB(r.brierPlayer)}` },
        { k: '先验答题者', v: `${fmtP(r.priorP)} · ${fmtB(r.brierPrior)}` },
        { k: `面板答题者${late}`, v: `${fmtP(r.panelP)} · ${fmtB(r.brierPanel)}` },
      ]} />
    </li>
  );
}

export function QuestionTableView({ m }: { m: RevealModel }) {
  const refs = new Map(m.milestoneRefs.map((x) => [x.q.id, x]));
  const rows = m.questions.slice().sort((a, b) => a.askedDay - b.askedDay);
  return (
    <section class="reveal-sec" aria-labelledby="reveal-q">
      <h2 class="reveal-sec__title" id="reveal-q">预测题</h2>
      <p class="fineprint">每格是“概率 · Brier”。玩家只认第一次的作答；没作答的题不计分。</p>
      <Disclosure summary={`${rows.length} 道题`}>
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
        <p class="eyebrow">揭晓 · {ENDING_NAMES[m.runCard.ending.kind]}{m.runCard.ending.kind === 'symbiosis' ? '（真结局）' : ''}</p>
        <h1 class="page-title">这条世界线的底牌</h1>
        <p class="notice" role="note">{m.disclaimer}</p>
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
