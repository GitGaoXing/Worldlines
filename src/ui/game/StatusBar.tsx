// StatusBar.tsx — 顶部状态栏：日期与阶段、流速控制、菜单按钮；两行关键数；阶段门槛的可折叠进度。
// 数据只来自 selectStatusBar / selectPhase；格式化在 format.ts 与 units.ts。

import { SegmentedControl } from '../components/Segmented';
import { ProgressBar } from '../components/Basics';
import { selectDeepSpaceBadge, selectOversightBadge, selectPhase, selectStatusBar } from '../../sim/selectors';
import { phaseName } from '../../sim/phases';
import { formatKardashev, formatPower, formatFlops, formatPct, formatUsd } from '../format';
import { formatCredibility, formatDaysLeft, formatGrokGap, formatPace, formatProgressPair } from './units';
import { gameStore, useGame, useGameMeta } from './session';
import type { Speed } from './store';
import { OfflineReportSheet } from './OfflineReport';

const SPEED_OPTIONS: { value: string; label: string }[] = [
  { value: '0', label: '暂停' }, { value: '1', label: '×1' }, { value: '4', label: '×4' }, { value: '16', label: '×16' },
];

/** 监督格数：整数不带小数，半格写 0.5。 */
export function formatSlots(x: number): string {
  const r = Math.round(x * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

export function StatusBar({ onMenu }: { onMenu: () => void }) {
  const bar = useGame(selectStatusBar);
  const ov = useGame(selectOversightBadge);
  const deep = useGame(selectDeepSpaceBadge);
  const meta = useGameMeta();
  if (!bar) return null;
  const blocked = bar.blockedByDecision;
  const nc = bar.nearestCommitment;
  const sub = blocked ? '等你拍板 · 时间已停' : meta.speed === 0 ? `${phaseName(bar.phase)} · ${bar.phaseLabel} · 已暂停` : `${phaseName(bar.phase)} · ${bar.phaseLabel}`;

  return (
    <>
    <div class="hud">
      <div class="hud__row">
        <div class="hud__date">
          <span class="hud__date-main num">{bar.dateText}</span>
          <span class={`hud__date-sub${blocked ? ' is-blocked' : ''}`} aria-live="polite">{sub}</span>
        </div>
        <SegmentedControl
          size="sm" label="时间流速" value={String(meta.speed)} disabled={blocked || meta.fault !== null}
          onChange={(v) => gameStore.setSpeed(Number(v) as Speed)}
          options={SPEED_OPTIONS}
        />
        <button type="button" class="icon-btn hud__menu" aria-label="菜单：存档与读档" onClick={onMenu}>
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M3 5.5h14M3 10h14M3 14.5h14" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
          </svg>
        </button>
      </div>

      {meta.fault && <p class="action-error" role="alert">{meta.fault}</p>}
      <dl class="hud__metrics">
        <div class="hud__metric"><dt>现金</dt><dd class="num">{formatUsd(bar.cashUsd)}</dd></div>
        <div class="hud__metric"><dt>信誉</dt><dd class="num">{formatCredibility(bar.credibility)}</dd></div>
        <div class="hud__metric" title={formatFlops(bar.computeFlops)}>
          <dt>算力</dt><dd class="num">{formatPower(bar.computeW)}<span class="sr-only">，{formatFlops(bar.computeFlops)}</span></dd>
        </div>
        <div class="hud__metric"><dt>K 指数</dt><dd class="num">{formatKardashev(bar.kardashev)}</dd></div>
      </dl>
      <dl class="hud__metrics hud__metrics--2">
        <div class="hud__metric"><dt>Grok 对前沿</dt><dd class="num">{formatGrokGap(bar.grokGapOOM, bar.grokGapMonths)}</dd></div>
        <div class="hud__metric" title="游戏里的时间每现实分钟走多少：随阶段和倍速变">
          <dt>流速{meta.speed > 1 ? ` ×${meta.speed}` : ''}</dt>
          <dd class="num">{meta.speed === 0 ? '已暂停' : formatPace(bar.baseDaysPerMinute * meta.speed)}</dd>
        </div>
      </dl>
      <dl class="hud__metrics hud__metrics--1">
        <div class="hud__metric hud__metric--inline">
          <dt>{nc ? `最近承诺 · ${formatDaysLeft(nc.daysLeft)}` : '最近承诺'}</dt>
          <dd class={nc && nc.daysLeft < 0 ? 'is-bad' : undefined}>{nc ? nc.label : '没有'}</dd>
        </div>
      </dl>
      {/* 瓶颈读数独占一行：三种说法都比一格宽（390 宽度下一格约 100 px），挤在一格里会被截断 */}
      <dl class="hud__metrics hud__metrics--1">
        <div class={`hud__metric hud__metric--inline${bar.bottleneck.isBinding ? ' is-binding' : ''}`}>
          <dt>{(deep ? '地球侧' : '') + (bar.bottleneck.isBinding ? '瓶颈 · 正在卡' : bar.bottleneck.waitingLabel ? '没有资源在卡 · 门槛在等' : '最紧一环')}</dt>
          <dd>{bar.bottleneck.isBinding || !bar.bottleneck.waitingLabel ? bar.bottleneck.label : bar.bottleneck.waitingLabel}</dd>
        </div>
      </dl>
      {/* 阶段四至六：深空的主瓶颈（八种之一）；整条瓶颈行已读全局最紧一环，这里补深空自己的 */}
      {deep && deep.bottleneckLabel && (
        <dl class="hud__metrics hud__metrics--1">
          <div class="hud__metric hud__metric--inline">
            <dt>深空主瓶颈 · {deep.phaseName}</dt>
            <dd>{deep.bottleneckLabel}</dd>
          </div>
        </dl>
      )}
      {/* 监督占用：解锁调度员、有委托或有对齐风险时才出现；风险到事故阈值标红，占用超出容量或有无人看管的占用标黄 */}
      {ov && (
        <dl class="hud__metrics hud__metrics--1">
          <div class={`hud__metric hud__metric--inline hud__oversight is-${ov.level}`}>
            <dt>监督占用</dt>
            <dd class="num">{formatSlots(ov.used)} / {formatSlots(ov.capacity)} 格{ov.risk > 0 && <span> · 对齐风险 {formatPct(ov.risk)}</span>}</dd>
          </div>
        </dl>
      )}
    </div>
    <OfflineReportSheet />
    </>
  );
}

export function PhaseProgress() {
  const p = useGame(selectPhase);
  if (!p || p.thresholds.length === 0) return null;
  const done = p.thresholds.filter((t) => t.done).length;
  return (
    <details class="phase-progress">
      <summary class="phase-progress__summary">
        <span>{phaseName(p.current)}门槛</span>
        <span class="phase-progress__count num">{done} / {p.thresholds.length} 达成</span>
        <span class="phase-progress__mini" aria-hidden="true">
          {p.thresholds.map((t) => <span class="phase-progress__pip" style={{ '--fill': `${Math.min(1, t.target > 0 ? t.value / t.target : 0) * 100}%` }} />)}
        </span>
        <svg class="disclosure__chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </summary>
      <div class="phase-progress__body">
        {p.thresholds.map((t) => (
          <ProgressBar
            label={t.done ? `${t.label}（已达成）` : t.label}
            value={t.target > 0 ? t.value / t.target : 0}
            valueText={formatProgressPair(t.value, t.target, t.unit)}
          />
        ))}
        {!p.judged && <p class="fineprint">这一阶段的玩法还没做完：进度照常显示，但暂时不会进入下一阶段。</p>}
      </div>
    </details>
  );
}
