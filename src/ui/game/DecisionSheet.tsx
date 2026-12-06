// DecisionSheet.tsx — 待决决策的弹层：从底部升起，挡住操作，不能随手关掉（没有关闭按钮，点遮罩、按 Esc 都不关）。
// 每个选项一张卡（label + detail），点选即回答。默认选项不预先高亮：打开时焦点落在标题上，而不是第一个选项。
// 用原生 <dialog> 的 showModal：焦点圈在弹层里、背后的页面不可操作。样式沿用 Sheet 的 .sheet* 类。

import { useEffect, useRef, useState } from 'preact/hooks';
import { selectPendingDecision } from '../../sim/selectors';
import type { DecisionKind } from '../../sim/events';
import { formatGameDate } from '../../sim/calendar';
import { gameStore, useGame } from './session';

const KIND_LABELS: Readonly<Record<DecisionKind, string>> = {
  merger: '合并', board: '季度董事会', leaseExpiry: '租约到期', launchAnomaly: '发射异常', projectMilestone: '项目节点', modelRelease: '模型发布',
  forecastQuestion: '年终预测题', regulatory: '监管裁决', worldMilestone: '世界里程碑', alignmentIncident: '对齐事故',
};

export function DecisionSheet() {
  const d = useGame(selectPendingDecision);
  const ref = useRef<HTMLDialogElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState<string | null>(null);
  const id = d?.id ?? null;

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (id !== null) {
      if (!dlg.open) dlg.showModal();
      headRef.current?.focus();
      dlg.querySelector('.sheet__panel')?.scrollTo(0, 0);
    } else if (dlg.open) {
      dlg.close();
    }
    setError(null);
  }, [id]);

  const answer = (optionId: string) => {
    if (!d) return;
    const r = gameStore.dispatch({ type: 'answerDecision', decisionId: d.id, optionId });
    setError(r.ok ? null : r.message);
  };

  return (
    <dialog
      ref={ref}
      class="sheet decision"
      aria-labelledby="decision-title"
      aria-describedby="decision-body"
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => { if (e.key === 'Escape') e.preventDefault(); }}
      onClose={() => {
        // Chrome 连按 Esc 时会无视 cancel 的 preventDefault 强行关闭；决策还没答就立刻重新打开。
        const dlg = ref.current;
        if (dlg && !dlg.open && gameStore.isBlocked()) { dlg.showModal(); headRef.current?.focus(); }
      }}
    >
      {d && (
        <div class="sheet__panel">
          <div class="sheet__grip" aria-hidden="true" />
          <header class="decision__head">
            <p class="decision__meta">
              <span class="chip chip--accent">{KIND_LABELS[d.kind]}</span>
              <span class="num">{formatGameDate(d.openedDay)}</span>
              <span>时间已停</span>
            </p>
            <h2 class="sheet__title decision__title" id="decision-title" ref={headRef} tabIndex={-1}>{d.title}</h2>
          </header>
          <p class="decision__body" id="decision-body">{d.body}</p>
          <ul class="decision__options" aria-label="选项">
            {d.options.map((o) => (
              <li>
                <button type="button" class="decision__option" onClick={() => answer(o.id)}>
                  <span class="decision__label">{o.label}</span>
                  <span class="decision__detail">{o.detail}</span>
                </button>
              </li>
            ))}
          </ul>
          {error && <p class="action-error" role="alert">{error}</p>}
        </div>
      )}
    </dialog>
  );
}
