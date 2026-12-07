// parts.tsx — 深空页签三段共用的小件：一轮的后验卡、复制份额与验证档、发货表单、深空作业的委托行、不可用份额的联动滑杆。
// 全部只读公开视图（selectDeepSpace 及其里面的 belt / mercury / brain）；改动只走行动。

import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Slider } from '../../components/Slider';
import { SegmentedControl } from '../../components/Segmented';
import type { Action } from '../../../sim/actions';
import type { DeepSpaceDelegationView } from '../../../sim/selectors';
import type { FleetPublicView, VerifyLevel } from '../../../sim/replication';
import type { FleetId } from '../../../sim/replication';
import { formatGameDate } from '../../../sim/calendar';
import { formatNumber, formatPct, formatUsd } from '../../format';
import { ActionError, useAction } from '../ActionButton';
import { DraftSlider, Hint, ShareSliders, type ShareItem } from '../controls';
import { formatSlots } from '../StatusBar';
import { ValueList, ValueRow } from '../ValueRow';
import {
  AUTONOMY_NAMES, VERIFY_DETAILS, VERIFY_NAMES, cycleProgressNote, cycleSentence, elapsedMarkerPos, formatMass, intervalBarSpan,
} from './text';

// ---------------------------------------------------------------------------
// 一轮的后验卡
// ---------------------------------------------------------------------------

export interface CycleForecastLike {
  knownMult: number;
  lo80Days: number;
  medianDays: number;
  hi80Days: number;
}

/** 区间条：80% 区间一段色带，已走的天数一根竖线。条长 = 区间上沿的 1.25 倍。 */
export function IntervalBar({ elapsedDays, lo80Days, hi80Days }: { elapsedDays: number; lo80Days: number; hi80Days: number }) {
  const span = intervalBarSpan(lo80Days, hi80Days);
  const pos = elapsedMarkerPos(elapsedDays, hi80Days);
  return (
    <div class="ds-ibar" role="img" aria-label={`已走 ${Math.round(elapsedDays)} 天，后验预测 80% 区间 ${Math.round(lo80Days)} 到 ${Math.round(hi80Days)} 天`}>
      <div class="ds-ibar__band" style={{ left: `${span.left * 100}%`, width: `${Math.max(0, span.right - span.left) * 100}%` }} />
      <div class="ds-ibar__mark" style={{ left: `${pos * 100}%` }} />
    </div>
  );
}

/**
 * 后验卡的一块：进行中的一轮（已走几天 + 后验预测区间）或下一轮的预测。
 * 不含这一轮的结束日：区间来自公开后验和这一轮锁定的已知修正，已走的天数不会让它收窄。
 */
export function CycleCard({ fleet, current, next }: {
  fleet: FleetPublicView;
  current: CycleForecastLike | null;
  next: (CycleForecastLike & { vitaminsKg?: number }) | null;
}) {
  const c = fleet.cycle;
  return (
    <div class="ds-cycle">
      {c !== null && current !== null ? (
        <>
          <p class="ds-cycle__line" aria-live="polite">{cycleSentence(c.n, c.elapsedDays, current.lo80Days, current.hi80Days)}</p>
          <IntervalBar elapsedDays={c.elapsedDays} lo80Days={current.lo80Days} hi80Days={current.hi80Days} />
          <p class="fineprint">{cycleProgressNote(c.elapsedDays, current.lo80Days, current.hi80Days)}已知修正 ×{formatNumber(c.knownMult, 3)}（开轮时锁定）。</p>
        </>
      ) : (
        <p class="ds-cycle__line">现在没有一轮在跑。</p>
      )}
      {next !== null && (
        <p class="fineprint">
          下一轮（按现在的设置）：已知修正 ×{formatNumber(next.knownMult, 3)}，后验预测 80% 在 {Math.round(next.lo80Days)}–{Math.round(next.hi80Days)} 天，中位约 {Math.round(next.medianDays)} 天。
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 复制份额与验证档
// ---------------------------------------------------------------------------

/** 复制份额 s 与验证档：两项在下一轮开始时一起锁定；发 setFleetPlan。minVerify = 条约或观察员规定的最低验证档。 */
export function FleetPlanControl({ fleetId, fleet, minVerify, quarantineLeft = 0 }: {
  fleetId: FleetId;
  fleet: FleetPublicView;
  minVerify: number;
  quarantineLeft?: number;
}) {
  const act = useAction();
  const send = (share: number, verify: number) => act.run({ type: 'setFleetPlan', fleet: fleetId, share, verify: verify as VerifyLevel });
  return (
    <div class="ctl ds-plan">
      <DraftSlider
        label="复制份额" value={Math.round(fleet.share * 100)} min={0} max={100} step={1} format={(v) => `${v}%`}
        toAction={(v) => ({ type: 'setFleetPlan', fleet: fleetId, share: v / 100, verify: fleet.verify })}
        endLabels={['全做产品', '全部再复制']}
        hint="每轮产出里留给再复制的比例，其余当产品（造薄膜、芯片厂、发电）。全复制长得最快，但没有产品。下一轮开始时锁定。"
      />
      <div class="ds-plan__verify">
        <span class="ds-plan__label">验证档</span>
        <SegmentedControl
          size="sm" label="验证档" value={String(fleet.verify)} disabled={false}
          options={VERIFY_NAMES.map((n, i) => ({ value: String(i), label: n, disabled: i < minVerify }))}
          onChange={(v) => send(fleet.share, Number(v))}
        />
        <p class="fineprint">{VERIFY_DETAILS[fleet.verify]}{minVerify > 0 ? '条约或观察员规定了最低档。' : ''}{quarantineLeft > 0 ? `隔离复检还有 ${quarantineLeft} 轮：这几轮强制全检。` : ''}</p>
      </div>
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 发货表单（种子、配套、水星种子）：按对数滑杆选质量，预览价钱与到达日
// ---------------------------------------------------------------------------

export interface ShipQuote {
  costUsd: number;
  departDay?: number;
  arriveDay: number;
  /** 这条路线现在最多能排多少 kg；没有上限信息为 null。 */
  maxKg: number | null;
  blocked: string | null;
}

/** 滑杆指数 → 质量：10^x 取两位有效数字（1、1.2、……、9.5、10 的倍数），不少于 1 kg。 */
export function kgFromExponent(x: number): number {
  const v = Math.pow(10, x);
  if (v < 100) return Math.max(1, Math.round(v));
  const mag = Math.pow(10, Math.floor(Math.log10(v)) - 1);
  return Math.round(v / mag) * mag;
}

const EXPONENT_STEP = 0.05;
/** 水星种子等没有排期上限时，滑杆最大的指数（10^k kg）。 */
const EXPONENT_MAX_UNBOUNDED = 12;

export function ShipForm({ label, buttonLabel, startKg, quote, toAction, now, extra }: {
  label: string;
  buttonLabel: string;
  /** 滑杆的初始质量，kg。 */
  startKg: number;
  quote: (kg: number) => ShipQuote;
  toAction: (kg: number) => Action;
  now: number;
  extra?: ComponentChildren;
}) {
  const [exp, setExp] = useState(() => Math.log10(Math.max(1, startKg)));
  const act = useAction();
  const kg = kgFromExponent(exp);
  const q = quote(kg);
  const top = q.maxKg !== null && q.maxKg >= 1 ? Math.max(1, Math.log10(q.maxKg)) : EXPONENT_MAX_UNBOUNDED;
  const shown = Math.min(exp, top);
  const kgShown = kgFromExponent(shown);
  const qq = shown === exp ? q : quote(kgShown);
  return (
    <div class="ctl ds-ship">
      <Slider label={label} value={shown} min={0} max={top} step={EXPONENT_STEP} format={() => formatMass(kgShown)}
        onInput={(v) => { setExp(v); act.clear(); }} onChange={(v) => setExp(v)} />
      <p class="fineprint num">
        约 {formatUsd(qq.costUsd)}{qq.departDay !== undefined ? ` · 出发 ${formatGameDate(qq.departDay)}` : ''} · 到达 {formatGameDate(qq.arriveDay)}（{Math.max(0, Math.round(qq.arriveDay - now))} 天后）
        {qq.maxKg !== null ? ` · 这条航线最多还能排 ${formatMass(qq.maxKg)}` : ''}
      </p>
      {extra}
      {qq.blocked && <Hint>{qq.blocked}</Hint>}
      <button type="button" class="btn btn--primary btn--sm ds-ship__btn" disabled={qq.blocked !== null}
        onClick={() => { act.run(toAction(kgFromExponent(Math.min(exp, top)))); }}>
        {buttonLabel} {formatMass(kgShown)}
      </button>
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 产品去向：只列现在能分的几项，其余固定为 0
// ---------------------------------------------------------------------------

export interface SplitItem extends ShareItem {
  /** 这一项现在不能分的原因；能分为 null。 */
  lockedReason: string | null;
}

/** 联动滑杆：只有 lockedReason 为 null 的项进滑杆；锁住的项在下面列出原因。toAction 的参数是“全部项的份额”（锁住的为 0），顺序同 items。 */
export function SplitSliders({ label, items, toAction, detail }: {
  label: string;
  items: SplitItem[];
  toAction: (all: number[]) => Action;
  detail?: (key: string, value: number) => ComponentChildren;
}) {
  const open = items.filter((x) => x.lockedReason === null);
  const locked = items.filter((x) => x.lockedReason !== null);
  const expand = (vals: number[]): number[] => {
    let j = 0;
    return items.map((x) => (x.lockedReason === null ? vals[j++] : 0));
  };
  // 锁住的项如果还留着份额（旧设置），并进滑杆里的第一项显示不出来——先按 0 处理，发行动时再归一
  const base = open.map((x) => x.value);
  const sum = base.reduce((a, b) => a + b, 0);
  const norm = sum > 0 ? base.map((v) => v / sum) : open.map((_, i) => (i === 0 ? 1 : 0));
  return (
    <div class="ctl">
      <ShareSliders
        label={label} items={open.map((x, i) => ({ key: x.key, label: x.label, value: norm[i] }))}
        toAction={(vals) => toAction(expand(vals))}
        itemDetail={detail ? (v, i) => detail(open[i].key, v) : undefined}
      />
      {locked.length > 0 && (
        <ul class="plain-list ds-locked">
          {locked.map((x) => <li><strong>{x.label}：</strong>{x.lockedReason}</li>)}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 深空作业的委托
// ---------------------------------------------------------------------------

export function DelegationCard({ d }: { d: DeepSpaceDelegationView }) {
  const act = useAction();
  const exposureDeltaAt3 = d.exposureDeltaAtMax;
  const locked = d.lockedReason !== null;
  return (
    <div class="ctl ds-deleg">
      <div class="deleg__head">
        <span class="deleg__name">深空作业的自主档</span>
        <span class="deleg__now num">{d.autonomy === 0 ? '自己管' : `${AUTONOMY_NAMES[d.autonomy]} · 占 ${formatSlots(d.slots)} 格`}</span>
      </div>
      <div class="deleg__opts" role="group" aria-label="深空作业的自主程度">
        {[0, 1, 2, 3].map((a) => (
          <button type="button" class={`deleg__opt${a === d.autonomy ? ' is-on' : ''}`} aria-pressed={a === d.autonomy} disabled={locked && a > 0}
            onClick={() => { if (a !== d.autonomy) act.run({ type: 'setDelegation', domain: 'deepSpace', autonomy: a as 0 | 1 | 2 | 3 }); }}>
            <span class="deleg__opt-name">{AUTONOMY_NAMES[a]}</span>
            <span class="deleg__opt-slots num">{formatSlots(d.slotsByAutonomy[a])} 格</span>
            <span class="deleg__opt-slots num">一轮 ×{formatNumber(d.cycleMultByAutonomy[a], 2)}</span>
          </button>
        ))}
      </div>
      <p class="fineprint">
        自主档越低每轮越慢（不委托慢到 ×{formatNumber(d.cycleMultByAutonomy[0], 2)}），越高越占监督格、看不住的风险越大；舰队的档在每一轮开始时锁定，中途降档要到下一轮才少占。
        深空规模负荷 ×{formatNumber(d.load, 2)}（深空质量 {formatMass(d.opsKg)}）。
        {d.locked > d.autonomy ? `现在有一轮按 ${AUTONOMY_NAMES[d.locked]} 锁着，占格也按它算。` : ''}
        {exposureDeltaAt3 !== null && d.autonomy < 3 ? `委托到“完全自主”会让看不住占比 ${exposureDeltaAt3 >= 0 ? '+' : ''}${formatPct(exposureDeltaAt3, { decimals: 1 })}。` : ''}
      </p>
      {d.stalled && <Hint>深空作业事故停工中：调度员暂时不替它操作。</Hint>}
      {locked && <p class="fineprint">{d.lockedReason}。</p>}
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}

/** 一块“标签 数值”的小表（ValueList 的薄封装，少写一层）。 */
export function Rows({ label, children }: { label: string; children: ComponentChildren }) {
  return <ValueList label={label}>{children}</ValueList>;
}

export { ValueRow };
