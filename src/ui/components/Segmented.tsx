// Segmented.tsx — 分段控件（单选，radiogroup）与页签（tablist）。都支持方向键。

import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';

export interface Option<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

/** 方向键在一组按钮之间移动焦点并选中。 */
function onArrow<T extends string>(e: KeyboardEvent, options: Option<T>[], current: T, pick: (v: T) => void, root: HTMLElement | null) {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  e.preventDefault();
  const enabled = options.filter((o) => !o.disabled);
  const i = enabled.findIndex((o) => o.value === current);
  let j = i;
  if (e.key === 'Home') j = 0;
  else if (e.key === 'End') j = enabled.length - 1;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + enabled.length) % enabled.length;
  else j = (i + 1) % enabled.length;
  const next = enabled[j];
  if (!next) return;
  pick(next.value);
  const btn = root?.querySelector<HTMLElement>(`[data-value="${next.value}"]`);
  btn?.focus();
}

export interface SegmentedControlProps<T extends string> {
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  /** 控件名称（读屏用）。 */
  label: string;
  size?: 'md' | 'sm';
  disabled?: boolean;
}

export function SegmentedControl<T extends string>({ options, value, onChange, label, size = 'md', disabled }: SegmentedControlProps<T>) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      class={`segmented segmented--${size}${disabled ? ' is-disabled' : ''}`}
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      onKeyDown={(e) => !disabled && onArrow(e, options, value, onChange, ref.current)}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-value={o.value}
            disabled={disabled || o.disabled}
            class={`segmented__item${on ? ' is-on' : ''}`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export interface TabItem<T extends string> extends Option<T> {
  /** 角标（如“M2”），可省略。 */
  badge?: string;
}

export interface TabsProps<T extends string> {
  tabs: TabItem<T>[];
  active: T;
  onChange: (v: T) => void;
  label: string;
  /** top：内容区上方的下划线页签；bottom：手机底栏。 */
  variant?: 'top' | 'bottom';
  /** 被控制的面板 id 前缀：面板 id = `${idPrefix}-${value}`。 */
  idPrefix: string;
}

export function Tabs<T extends string>({ tabs, active, onChange, label, variant = 'top', idPrefix }: TabsProps<T>) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      class={`tabs tabs--${variant}`}
      role="tablist"
      aria-label={label}
      onKeyDown={(e) => onArrow(e, tabs, active, onChange, ref.current)}
    >
      {tabs.map((t) => {
        const on = t.value === active;
        return (
          <button
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${t.value}`}
            aria-selected={on}
            aria-controls={`${idPrefix}-${t.value}`}
            tabIndex={on ? 0 : -1}
            data-value={t.value}
            disabled={t.disabled}
            class={`tabs__item${on ? ' is-on' : ''}`}
            onClick={() => onChange(t.value)}
          >
            <span class="tabs__label">{t.label}</span>
            {t.badge && <span class="tabs__badge">{t.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** 页签对应的面板。 */
export function TabPanel({ idPrefix, value, children }: { idPrefix: string; value: string; children: ComponentChildren }) {
  return (
    <div role="tabpanel" id={`${idPrefix}-${value}`} aria-labelledby={`${idPrefix}-tab-${value}`} tabIndex={0} class="tabpanel">
      {children}
    </div>
  );
}
