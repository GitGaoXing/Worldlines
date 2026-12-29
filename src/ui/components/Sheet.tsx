// Sheet.tsx — 决策事件用的浮层：手机上从底部升起，宽屏居中。
// 用原生 <dialog> 的 showModal：焦点圈定、Esc 关闭、顶层渲染都由浏览器负责。

import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { useId } from '../charts/scale';
import { t } from '../i18n/lang';

export interface SheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  /** 底部按钮区。 */
  actions?: ComponentChildren;
  children: ComponentChildren;
  /** 点遮罩是否关闭；需要玩家必须拍板的事件设为 false。 */
  dismissible?: boolean;
}

export function Sheet({ open, title, onClose, actions, children, dismissible = true }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId('sheet');

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      class="sheet"
      aria-labelledby={`${id}-title`}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissible) onClose();
      }}
      onClick={(e) => {
        // 点在 dialog 自身（遮罩区域）而不是内容上
        if (dismissible && e.target === e.currentTarget) onClose();
      }}
    >
      <div class="sheet__panel">
        <div class="sheet__grip" aria-hidden="true" />
        <header class="sheet__head">
          <h2 class="sheet__title" id={`${id}-title`}>{title}</h2>
          {dismissible && (
            <button type="button" class="icon-btn" aria-label={t('关闭', 'Close')} onClick={onClose}>
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
              </svg>
            </button>
          )}
        </header>
        <div class="sheet__body">{children}</div>
        {actions && <footer class="sheet__actions">{actions}</footer>}
      </div>
    </dialog>
  );
}
