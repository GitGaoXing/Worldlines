// Slider.tsx — 原生 range 输入加大号滑块：触控、键盘、读屏都由浏览器负责。

import { useId } from '../charts/scale';

export interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** 拖动时连续触发。 */
  onInput?: (v: number) => void;
  /** 松手（或键盘改值）后触发，适合触发重算。 */
  onChange?: (v: number) => void;
  /** 读数格式；同时作为 aria-valuetext。 */
  format?: (v: number) => string;
  /** 滑杆下方两端的说明，如 ['更早', '更晚']。 */
  endLabels?: [string, string];
  /** 一行说明。 */
  hint?: string;
  disabled?: boolean;
}

export function Slider(props: SliderProps) {
  const { label, value, min, max, step = 1, onInput, onChange, format = String, endLabels, hint, disabled } = props;
  const id = useId('slider');
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
  return (
    <div class={`slider${disabled ? ' is-disabled' : ''}`}>
      <div class="slider__head">
        <label for={id} class="slider__label">{label}</label>
        <output for={id} class="slider__value num">{format(value)}</output>
      </div>
      <input
        id={id}
        type="range"
        class="slider__input"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={format(value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        style={{ '--fill': `${pct}%` }}
        onInput={(e) => onInput?.(Number((e.currentTarget as HTMLInputElement).value))}
        onChange={(e) => onChange?.(Number((e.currentTarget as HTMLInputElement).value))}
      />
      {endLabels && (
        <div class="slider__ends" aria-hidden="true">
          <span>{endLabels[0]}</span>
          <span>{endLabels[1]}</span>
        </div>
      )}
      {hint && <p id={`${id}-hint`} class="slider__hint">{hint}</p>}
    </div>
  );
}
