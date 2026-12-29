// controls.tsx — 页签里的操作小件：拖动时本地预览、松手才发行动的滑杆（单个、联动的几项份额），
// 二次确认的按钮，控件旁的一句提示。失败时把模拟层给的中文 message 显示在控件下面。

import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { Slider } from '../components/Slider';
import type { Action, ActionResult } from '../../sim/actions';
import { ActionError, useAction } from './ActionButton';
import { rebalanceShares } from './shares';
import { formatPct } from '../format';
import { gameStore, useGameMeta } from './session';
import type { Speed } from './store';
import { t as tr } from '../i18n/lang';

// ---- 流速档（M5 H5b：×64）

/** 流速档的标签：暂停、×1、×4、×16、×64。 */
export function speedLabel(sp: Speed): string {
  return sp === 0 ? tr('暂停', 'Pause') : `×${sp}`;
}

/** 分段控件的选项。 */
export function speedOptions(speeds: readonly Speed[]): { value: string; label: string }[] {
  return speeds.map((sp) => ({ value: String(sp), label: speedLabel(sp) }));
}

/**
 * 现在能选的流速档：基础四档；跨局存档解锁 speed64（第一次揭晓之后）或这一局在失控旁观时多一档 ×64。
 * 状态栏的流速控件用它代替写死的四档（StatusBar.tsx 归 H5a：`options={useSpeedOptions()}` 一行）。
 */
export function useSpeedOptions(): { value: string; label: string }[] {
  useGameMeta();
  return speedOptions(gameStore.availableSpeeds());
}

/** 控件旁的一句提示（警告色）。 */
export function Hint({ children, tone = 'warn' }: { children: ComponentChildren; tone?: 'warn' | 'info' }) {
  return <p class={`hint hint--${tone}`} role={tone === 'warn' ? 'status' : undefined}>{children}</p>;
}

export interface DraftSliderProps {
  label: string;
  /** 模拟层现在的值。 */
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  /** 松手时：把值变成 Action（返回 null 不发）。 */
  toAction: (v: number) => Action | null;
  /** 拖动中（和没拖时）在滑杆下显示的预览，参数是当前显示的值。 */
  preview?: (v: number) => ComponentChildren;
  hint?: string;
  endLabels?: [string, string];
  disabled?: boolean;
}

/** 单个滑杆：拖动时只改本地的值（预览跟着变），松手才 dispatch；失败时退回模拟层的值并显示原因。 */
export function DraftSlider({ label, value, min, max, step, format, toAction, preview, hint, endLabels, disabled }: DraftSliderProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const act = useAction();
  const shown = draft ?? value;
  const commit = (v: number) => {
    setDraft(null);
    const a = toAction(v);
    if (a) act.run(a);
  };
  return (
    <div class="ctl">
      <Slider label={label} value={shown} min={min} max={Math.max(max, min + step)} step={step} format={format} hint={hint} endLabels={endLabels}
        disabled={disabled} onInput={(v) => { setDraft(v); act.clear(); }} onChange={commit} />
      {preview && <div class="ctl__preview">{preview(shown)}</div>}
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}

export interface ShareItem {
  key: string;
  label: string;
  value: number;
}

export interface ShareSlidersProps {
  /** 读屏用的组名。 */
  label: string;
  items: ShareItem[];
  /** 每项的下限（0–1）。 */
  min?: number;
  /** 松手时：把各项份额（与 items 同序，和为 1）变成 Action。 */
  toAction: (values: number[]) => Action;
  /** 预览（参数是当前显示的各项份额）。 */
  preview?: (values: number[]) => ComponentChildren;
  /** 每项标签后面的小字（参数是这一项的份额与下标）。 */
  itemDetail?: (value: number, i: number) => ComponentChildren;
  disabled?: boolean;
}

/** 几项份额联动的滑杆（和为 100%）：拖一项时其余按比例让出份额；松手发一次行动。 */
export function ShareSliders({ label, items, min = 0, toAction, preview, itemDetail, disabled }: ShareSlidersProps) {
  const [draft, setDraft] = useState<number[] | null>(null);
  const draftRef = useRef<number[] | null>(null);
  const act = useAction();
  const base = items.map((x) => x.value);
  const shown = draft ?? base;
  const onInput = (i: number, pct: number) => {
    const next = rebalanceShares(draftRef.current ?? base, i, pct / 100, min);
    draftRef.current = next;
    setDraft(next);
    act.clear();
  };
  const onCommit = (i: number, pct: number) => {
    const next = rebalanceShares(draftRef.current ?? base, i, pct / 100, min);
    draftRef.current = null;
    setDraft(null);
    act.run(toAction(next));
  };
  return (
    <div class="ctl" role="group" aria-label={label}>
      {items.map((it, i) => (
        <div class="share-row">
          <Slider label={it.label} value={shown[i] * 100} min={0} max={100} step={1} format={(v) => formatPct(v / 100)} disabled={disabled}
            onInput={(v) => onInput(i, v)} onChange={(v) => onCommit(i, v)} />
          {itemDetail && <div class="share-row__detail">{itemDetail(shown[i], i)}</div>}
        </div>
      ))}
      {preview && <div class="ctl__preview">{preview(shown)}</div>}
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}

export interface ConfirmActionProps {
  label: string;
  /** 二次确认时的问题，写清楚后果。 */
  question: ComponentChildren;
  confirmLabel: string;
  action: Action | (() => Action | null);
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  onDone?: (r: ActionResult) => void;
}

/** 需要二次确认的操作：第一次点出现确认行，再点「确认」才 dispatch。 */
export function ConfirmAction({ label, question, confirmLabel, action, variant = 'secondary', disabled, onDone }: ConfirmActionProps) {
  const [asking, setAsking] = useState(false);
  const act = useAction();
  const go = () => {
    const a = typeof action === 'function' ? action() : action;
    setAsking(false);
    if (!a) return;
    const r = act.run(a);
    if (r.ok) onDone?.(r);
  };
  return (
    <div class="action">
      {!asking ? (
        <button type="button" class={`btn btn--${variant} btn--sm`} disabled={disabled} onClick={() => { act.clear(); setAsking(true); }}>{label}</button>
      ) : (
        <div class="confirm" role="alertdialog" aria-label={label}>
          <p class="confirm__q">{question}</p>
          <div class="confirm__btns">
            <button type="button" class={`btn btn--${variant === 'secondary' ? 'primary' : variant} btn--sm`} onClick={go}>{confirmLabel}</button>
            <button type="button" class="btn btn--secondary btn--sm" onClick={() => setAsking(false)}>{tr('取消', 'Cancel')}</button>
          </div>
        </div>
      )}
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}
