// SignalPanel.tsx — 世界页签的信号面板：季度读数（带噪声的公开观测），和由它推断的隐藏参数、AR / AGI / COG50 年份的 80% 可信区间。
// 推断也用日志里已经公开的世界线事件（寒冬、监管减速、里程碑）：已经发生的直接按日志写（ParamInterval.known）。
// （M5 LKF）还用每季度的市场快照（前沿算力与软件进步、推进速度、全球 AI 用电），按快照偏差逐季延续的规律算。
// 后验在 Web Worker 里算（signalClient.ts）：算的时候显示“正在更新”，旧结果照常显示；出错给原因和重试。
// 区间是这局游戏的候选世界线算出的情景分布，不是预测。

import { Card, Disclosure } from '../components/Basics';
import { Tag } from '../components/Tag';
import type { ParamInterval, SignalPanelResult } from '../../forecast/signalPanel';
import { selectFpwSignal, signalPanelInput, type FpwSignalView, type SignalReadingView, type SignalValueView } from '../../sim/selectors';
import type { SignalKind } from '../../sim/signals';
import { SIGNAL_DOUBLING_DAYS_CAP, SIGNAL_PANEL_HORIZON_T, SIGNAL_PANEL_INTERVAL } from '../../data/balance';
import { W_PER_GW } from '../../data/priors';
import { formatGameDate } from '../../sim/calendar';
import { formatFlops, formatHours, formatNumber, formatPct, formatPower, formatUsd, formatYearMonth } from '../format';
import { EXTRA_SIGNAL_LABELS } from '../../sim/signals';
import { paramInfo } from '../forecast/labels';
import { Hint } from './controls';
import { useGame } from './session';
import { panelFrozenNote, panelLag, signalPanelClient, useSignalPanel, type SignalPanelLag, type SignalPanelSnapshot } from './signalClient';
import { formatMetric } from './units';
import { ValueList, ValueRow } from './ValueRow';

/** 只显示、不进推断的读数（与 forecast/signalPanel.ts 的 QUANTITY_BY_SIGNAL 一致：算力租金是游戏层的量，世界线里没有对应的序列）。 */
const DISPLAY_ONLY: ReadonlySet<SignalKind> = new Set<SignalKind>(['computeRentUsdPerWYear']);

/** 没用上的观测里，哪些本来就只是显示用的（观测 id 形如 signal-<游戏日>-<信号名>，见 signalPanel.signalObsId）。 */
function isDisplayOnlyObs(id: string): boolean {
  for (const k of DISPLAY_ONLY) if (id.endsWith(`-${k}`)) return true;
  return false;
}
/** 情景开关在面板上的叫法（先验表里的 label 是参数的定义，这里显示“这个情景发生的概率”）。 */
const SWITCH_NAMES: Readonly<Record<string, string>> = {
  stall: '范式撞墙（研发自动化的门槛更高）', winter: '投资寒冬', gov: '临近研发自动化时的监管减速',
};
/**
 * 只在研发自动化之前发生的开关（与 forecast/signalPanel.ts 的 BEFORE_AR_SWITCHES 一致；这里不引推断模块，免得它进主包）：
 * 面板给的是它在研发自动化之前真的发生的概率；研发自动化公开时还没发生的，以后也不会来。
 */
const BEFORE_AR_SWITCHES: ReadonlySet<string> = new Set(['winter', 'gov']);

/** 情景开关一行的说明。 */
function switchDetail(iv: ParamInterval): string {
  if (iv.known) return iv.mid >= 1 ? '已经发生（日志里写明了）' : '没有发生（研发自动化已公开，不会再来）';
  return BEFORE_AR_SWITCHES.has(iv.key) ? '在研发自动化之前发生的概率' : '这个情景发生的概率';
}
/** 区间的覆盖比例（80%）。 */
const INTERVAL_PCT = Math.round((SIGNAL_PANEL_INTERVAL[1] - SIGNAL_PANEL_INTERVAL[0]) * 100);

/** 一个读数按它的单位写出来。读数为 0 表示这一季没有有效读数（推断会跳过它）。 */
function formatReading(v: SignalValueView): string {
  if (!(v.value > 0)) return '—';
  switch (v.kind) {
    case 'horizonHours': return formatHours(v.value);
    case 'horizonDoublingDays':
      return v.value >= SIGNAL_DOUBLING_DAYS_CAP ? `≥ ${formatNumber(SIGNAL_DOUBLING_DAYS_CAP)} 天（几乎没涨）` : `${formatNumber(v.value)} 天`;
    case 'researchSpeedup': return `${formatNumber(v.value)} 倍`;
    case 'aiServiceRevenue': return formatMetric(v.value, '美元/年');
    case 'aiPowerGW': return formatPower(v.value * W_PER_GW);
    case 'computeRentUsdPerWYear': return `${formatUsd(v.value)}/W/年`;
    case 'robotShipmentsPerYear': return formatMetric(v.value, '台/年');
  }
}

/** 隐藏参数的取值按先验表的单位写出来。 */
function formatParam(x: number, unit: string): string {
  if (!Number.isFinite(x)) return '—';
  switch (unit) {
    case 'h': return formatHours(x);
    case '份额': case '占世界年产出的比例': return formatPct(x);
    case '台/年': return formatMetric(x, '台/年');
    case 'GW/年': return `${formatPower(x * W_PER_GW)}/年`;
    case 'OOM': return `${formatNumber(x)} 个量级`;
    case 'OOM/年': return `${formatNumber(x)} 个量级/年`;
    case 'OOM/OOM': return `${formatNumber(x)} 个量级/量级`;
    case '×/年': return `${formatNumber(x)} 倍/年`;
    case '× 人类研究队伍': return `${formatNumber(x)} 倍`;
    case '年': return `${formatNumber(x)} 年`;
    case '': case '—': return formatNumber(x);
    default: return `${formatNumber(x)} ${unit}`;
  }
}

/** 里程碑日期：2031 年 4 月；推算到面板的终点还没发生的写“之后”。 */
function formatMilestone(t: number): string {
  return Number.isFinite(t) ? formatYearMonth(t) : `${SIGNAL_PANEL_HORIZON_T} 年之后`;
}

function IntervalRows({ items }: { items: ParamInterval[] }) {
  return (
    <ValueList label="可信区间">
      {items.map((iv) => {
        if (iv.kind === 'switch') {
          return <ValueRow key={iv.key} label={SWITCH_NAMES[iv.key] ?? iv.label} text={formatPct(iv.mid)} detail={switchDetail(iv)} />;
        }
        if (iv.kind === 'milestone') {
          if (iv.known) return <ValueRow key={iv.key} label={iv.label} text={formatMilestone(iv.mid)} detail="已经发生（日志里的日期）" />;
          return <ValueRow key={iv.key} label={iv.label} text={formatMilestone(iv.mid)} detail={`${INTERVAL_PCT}% 区间 ${formatMilestone(iv.lo)} – ${formatMilestone(iv.hi)}`} />;
        }
        const tier = paramInfo(iv.key).tier;
        return (
          <ValueRow key={iv.key} label={<span class="sig-param">{iv.label}{tier && <Tag tier={tier} />}</span>} text={formatParam(iv.mid, iv.unit)}
            detail={`${INTERVAL_PCT}% 区间 ${formatParam(iv.lo, iv.unit)} – ${formatParam(iv.hi, iv.unit)}`} />
        );
      })}
    </ValueList>
  );
}

/** 前沿芯片每瓦算力读数（P5 的 EXTRA_SIGNAL_KINDS；旧存档的读数没有这一项）写成文字。 */
export function formatFpw(v: number | null): string {
  return v !== null && v > 0 ? `${formatFlops(v)}/W` : '—';
}

function ReadingGrid({ r, fpw }: { r: SignalReadingView; fpw?: number | null }) {
  return (
    <dl class="sig-grid">
      {r.values.map((x) => (
        <div class="sig-grid__row" key={x.kind}>
          <dt>{x.label}</dt>
          <dd class="num">{formatReading(x)}{DISPLAY_ONLY.has(x.kind) ? '（只显示）' : ''}</dd>
        </div>
      ))}
      {fpw !== undefined && (
        <div class="sig-grid__row" key="frontierFlopsPerWatt">
          <dt>{EXTRA_SIGNAL_LABELS.frontierFlopsPerWatt.label}</dt>
          <dd class="num">{formatFpw(fpw)}</dd>
        </div>
      )}
    </dl>
  );
}

/** 显示的结果截至哪天：“截至 2029 年 4 月 1 日的结果”；先验写“先验区间（还没用任何读数）”。 */
function asOfText(lag: SignalPanelLag): string {
  return lag.asOfDay === null ? '先验区间（还没用任何读数）' : `截至 ${formatGameDate(lag.asOfDay)}的结果`;
}

/** 落后几季：落后 0 季时说明还在补什么。 */
function lagText(lag: SignalPanelLag, busy: boolean): string {
  if (lag.lagQuarters > 0) return `，比最新读数落后 ${lag.lagQuarters} 个季度`;
  return busy ? '（读数已是最新，正在补上新公开的世界线事件）' : '';
}

function StatusLine({ snap, readingCount }: { snap: SignalPanelSnapshot; readingCount: number }) {
  const lag = panelLag(snap);
  if (snap.error) {
    return (
      <div class="sig-sec">
        <Hint>{snap.error}{lag ? ` 下面是上一次算出的${asOfText(lag)}${lagText(lag, false)}。` : ''}</Hint>
        <button type="button" class="btn btn--secondary btn--sm" onClick={() => signalPanelClient().retry()}>重试</button>
      </div>
    );
  }
  if (snap.busy) {
    const p = snap.progress;
    return (
      <p class="sig-status is-busy" role="status" aria-live="polite">
        <span class="sig-status__dot" aria-hidden="true" />
        <span>
          正在更新{p ? `（已算到第 ${p.done} / ${p.total} 组读数）` : '…'}
          {lag ? `。下面先显示${asOfText(lag)}${lagText(lag, true)}。` : '。第一次算要等一会儿（读档后要从头算，局越长越久），游戏照常进行。'}
        </span>
      </p>
    );
  }
  if (!snap.shown || !lag) return null;
  return (
    <p class="sig-status" role="status" aria-live="polite">
      {readingCount === 0 || lag.asOfDay === null
        ? '还没有季度读数：下面是先验区间（还没用任何观测）。第一组读数在开局一个季度后出来。'
        : `已按全部 ${snap.shown.count} 组读数更新，结果截至 ${formatGameDate(lag.asOfDay)}。`}
    </p>
  );
}

/** 面板没有记到玩家外部输入的周数（P5 的 exoMissingWeeks）：> 0 时给提示，否则 null。 */
export function exoMissingText(weeks: number | undefined): string | null {
  if (weeks === undefined || !(weeks > 0)) return null;
  return `有 ${weeks} 周没有记下你的在轨算力和 Grok 的进度（旧存档读档之前，或太早的读数已经丢掉）：面板按没有你参与的世界推这几周，区间会略偏。`;
}

function ResultBlock({ result }: { result: SignalPanelResult }) {
  const ms = result.intervals.filter((x) => x.kind === 'milestone');
  const sw = result.intervals.filter((x) => x.kind === 'switch');
  const ps = result.intervals.filter((x) => x.kind === 'param');
  const others = result.skipped.filter((x) => !isDisplayOnlyObs(x.id));
  const otherSkips = [...new Set(others.map((x) => x.reason))];
  const usedEvents = result.used.some((id) => id.startsWith('public-'));
  const usedSnaps = result.used.some((id) => id.startsWith('snap-'));
  return (
    <>
      {result.lowEss && <Hint>有效样本只剩约 {formatNumber(result.ess, 2)} 条候选世界线，区间可能偏窄、不稳；再来几组读数会好一些。</Hint>}
      <div class="sig-sec">
        <h4 class="sig-sec__title">关键里程碑</h4>
        <IntervalRows items={ms} />
      </div>
      <div class="sig-sec">
        <h4 class="sig-sec__title">世界线情景</h4>
        <IntervalRows items={sw} />
      </div>
      <Disclosure summary={`隐藏参数（${ps.length} 个）`}>
        <p class="fineprint">中间的数是中位；字母是证据等级。</p>
        <IntervalRows items={ps} />
      </Disclosure>
      {usedEvents && (
        <p class="fineprint">已按日志里公开的世界线事件校正（投资寒冬开始与结束、监管减速开始、研发自动化、AGI、认知工作过半）：已经发生的按日志写；推断按每次季度读数那天日志里有没有算，两次读数之间公开的事件从下一次读数起计入。</p>
      )}
      {usedSnaps && (
        <p class="fineprint">也用上了每季度的市场快照（前沿的算力与软件效率进步、前沿推进速度、全球 AI 用电；研究页的差距与折合月数、建造页的现货上限都由它们算出）：快照的偏差会延续好几个季度，推断按这个规律算，不把快照当成真值。</p>
      )}
      {others.length > 0 && <p class="fineprint">有 {others.length} 个读数没有用上：{otherSkips.join('；')}。</p>}
      {exoMissingText(result.exoMissingWeeks) && <p class="fineprint">{exoMissingText(result.exoMissingWeeks)}</p>}
    </>
  );
}

/** 最新读数里的“前沿芯片每瓦算力”一行：读数本身，加游戏里用的公开值（累计最大值，每季度跳一次）。 */
function FpwRow({ f, latestDay }: { f: FpwSignalView; latestDay: number }) {
  const r = f.readings.find((x) => x.day === latestDay);
  return (
    <ValueRow label={f.label} text={formatFpw(r ? r.value : null)}
      detail={`游戏里的芯片能效按历次读数的最大值 ${formatFpw(f.publicValue)}（每季度更新一次，下次约 ${f.nextDateText}）；这一项进推断`} />
  );
}

export interface SignalPanelProps {
  /** 最近的读数，最新的在前（selectWorldTab）。 */
  readings: SignalReadingView[];
  readingCount: number;
  noiseMultiplier: number;
}

export function SignalPanel({ readings, readingCount, noiseMultiplier }: SignalPanelProps) {
  const input = useGame(signalPanelInput);
  const snap = useSignalPanel(input ? input.seed : null, input ? input.readings : null, input ? input.events : null);
  const fpw = useGame(selectFpwSignal);
  const latest = readings[0];
  const older = readings.slice(1);
  const fpwAt = (day: number): number | null | undefined => (fpw ? (fpw.readings.find((x) => x.day === day)?.value ?? null) : undefined);
  return (
    <Card title="信号面板" subtitle={`每个季度一组带噪声的公开读数。面板对几百条候选世界线按读数加权，给出隐藏参数和关键里程碑的 ${INTERVAL_PCT}% 区间；读数越多，区间越窄。`} level={3}>
      <StatusLine snap={snap} readingCount={readingCount} />
      {panelFrozenNote(snap) && <Hint tone="info">{panelFrozenNote(snap)}</Hint>}
      {snap.shown && <ResultBlock result={snap.shown.result} />}
      <div class="sig-sec">
        <h4 class="sig-sec__title">{latest ? `最新读数（${latest.dateText}）` : '季度读数'}</h4>
        {latest ? (
          <ValueList label="最新一组读数">
            {latest.values.map((x) => (
              <ValueRow key={x.kind} label={x.label} text={formatReading(x)} detail={DISPLAY_ONLY.has(x.kind) ? '只显示，不进推断' : undefined} />
            ))}
            {fpw && <FpwRow f={fpw} latestDay={latest.day} />}
          </ValueList>
        ) : (
          <p class="fineprint">还没有读数：每个季度末出一组（时间跨度、翻倍天数、研发提速、AI 服务收入、AI 用电、算力租金、机器人出货量、前沿芯片每瓦算力）。</p>
        )}
        {older.length > 0 && (
          <Disclosure summary={`更早的读数（${older.length} 组）`}>
            <ul class="sig-readings">
              {older.map((r) => (
                <li class="sig-reading" key={r.day}>
                  <span class="sig-reading__date">{r.dateText}</span>
                  <ReadingGrid r={r} fpw={fpwAt(r.day)} />
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
        {readingCount > readings.length && <p class="fineprint">一共 {readingCount} 组读数，这里列最近 {readings.length} 组；推断用的是全部读数。</p>}
        {noiseMultiplier < 1 && <p class="fineprint">读数噪声是现实里的 {formatPct(noiseMultiplier)}：科技与 Neuralink 让新读数更准。</p>}
      </div>
      <p class="fineprint">区间来自这局游戏的候选世界线，是情景分布，不是对现实的预测，也不构成投资建议。</p>
    </Card>
  );
}
