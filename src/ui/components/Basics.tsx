// Basics.tsx — 卡片、数字卡、展开块、进度条。

import type { ComponentChildren } from 'preact';
import type { Tier } from '../charts/types';
import { Tag } from './Tag';
import { formatPct } from '../format';

export interface CardProps {
  title?: string;
  /** 标题下的一行说明。 */
  subtitle?: ComponentChildren;
  /** 标题行右侧（控件、标签）。 */
  actions?: ComponentChildren;
  /** 标题的层级，默认 h3。 */
  level?: 2 | 3 | 4;
  /** 卡片 id，用于页内跳转。 */
  id?: string;
  tone?: 'default' | 'placeholder' | 'warn';
  children?: ComponentChildren;
}

export function Card({ title, subtitle, actions, level = 3, id, tone = 'default', children }: CardProps) {
  const H = `h${level}` as 'h2' | 'h3' | 'h4';
  return (
    <section class={`card card--${tone}`} id={id} aria-labelledby={title && id ? `${id}-title` : undefined}>
      {(title || actions) && (
        <header class="card__head">
          <div class="card__titles">
            {title && <H class="card__title" id={id ? `${id}-title` : undefined}>{title}</H>}
            {subtitle && <p class="card__subtitle">{subtitle}</p>}
          </div>
          {actions && <div class="card__actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export interface StatProps {
  label: string;
  value: string;
  /** 数值后的小字单位。 */
  unit?: string;
  /** 数值下方的一行补充（如区间）。 */
  detail?: string;
  tier?: Tier;
  /** 数值未知时显示占位符。 */
  pending?: boolean;
}

export function Stat({ label, value, unit, detail, tier, pending }: StatProps) {
  return (
    <div class={`stat${pending ? ' is-pending' : ''}`}>
      <div class="stat__label">
        <span>{label}</span>
        {tier && <Tag tier={tier} />}
      </div>
      <div class="stat__value num">
        {pending ? '—' : value}
        {unit && !pending && <span class="stat__unit">{unit}</span>}
      </div>
      {detail && <div class="stat__detail num">{detail}</div>}
    </div>
  );
}

export interface DisclosureProps {
  summary: ComponentChildren;
  defaultOpen?: boolean;
  children: ComponentChildren;
}

/** 原生 <details>：键盘和读屏开箱即用。 */
export function Disclosure({ summary, defaultOpen, children }: DisclosureProps) {
  return (
    <details class="disclosure" open={defaultOpen}>
      <summary class="disclosure__summary">
        <span>{summary}</span>
        <svg class="disclosure__chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </summary>
      <div class="disclosure__body">{children}</div>
    </details>
  );
}

export interface ProgressBarProps {
  /** 0–1。 */
  value: number;
  label: string;
  /** 右侧读数，默认百分比。 */
  valueText?: string;
  tone?: 'accent' | 'cog' | 'phys' | 'warn';
}

export function ProgressBar({ value, label, valueText, tone = 'accent' }: ProgressBarProps) {
  const v = Math.min(1, Math.max(0, value));
  const text = valueText ?? formatPct(v);
  return (
    <div class={`progress progress--${tone}`}>
      <div class="progress__head">
        <span class="progress__label">{label}</span>
        <span class="progress__value num">{text}</span>
      </div>
      <div class="progress__track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-valuetext={text}>
        <div class="progress__fill" style={{ width: `${v * 100}%` }} />
      </div>
    </div>
  );
}
