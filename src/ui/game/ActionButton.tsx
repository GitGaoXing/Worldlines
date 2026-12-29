// ActionButton.tsx — 发行动的通用按钮与钩子：dispatch 失败时把模拟层给的中文 message 显示在按钮下面。
//
// 用法（第二波页签）：
//   <ActionButton label="开工" action={() => ({ type: 'startProject', template: 'pad', size: 1, powerSource: null })} />
//   <ActionButton label="追加投入" variant="secondary" action={{ type: 'setProjectFunding', projectId: p.id, level: 3 }}
//                 onDone={() => setOpen(false)} />
//   // 自己排版时：
//   const act = useAction();
//   <button onClick={() => act.run({ type: 'setChipOrders', … })}>下单</button>
//   {act.error && <ActionError message={act.error} />}
// action 可以是 Action，也可以是在点击时才构造 Action 的函数（读滑杆等本地状态）；函数返回 null 表示不发。

import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Action, ActionResult } from '../../sim/actions';
import { gameStore } from './session';
import { tx } from '../i18n/simText';

export interface UseAction {
  run: (a: Action) => ActionResult;
  /** 最近一次失败的 message；成功或 clear 后为 null。 */
  error: string | null;
  clear: () => void;
}

export function useAction(): UseAction {
  const [error, setError] = useState<string | null>(null);
  return {
    run: (a) => {
      const r = gameStore.dispatch(a);
      setError(r.ok ? null : r.message);
      return r;
    },
    error,
    clear: () => setError(null),
  };
}

export function ActionError({ message }: { message: string }) {
  return <p class="action-error" role="alert">{tx(message)}</p>;
}

export interface ActionButtonProps {
  label: ComponentChildren;
  action: Action | (() => Action | null);
  variant?: 'primary' | 'secondary';
  size?: 'md' | 'sm';
  disabled?: boolean;
  /** 成功之后调用。 */
  onDone?: () => void;
  /** 读屏用的完整说明（label 太短时）。 */
  ariaLabel?: string;
}

export function ActionButton({ label, action, variant = 'primary', size = 'md', disabled, onDone, ariaLabel }: ActionButtonProps) {
  const act = useAction();
  const onClick = () => {
    const a = typeof action === 'function' ? action() : action;
    if (!a) return;
    if (act.run(a).ok) onDone?.();
  };
  return (
    <div class="action">
      <button type="button" class={`btn btn--${variant}${size === 'sm' ? ' btn--sm' : ''}`} disabled={disabled} aria-label={ariaLabel} onClick={onClick}>
        {label}
      </button>
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}
