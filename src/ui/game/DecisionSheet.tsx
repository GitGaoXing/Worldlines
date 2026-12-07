// DecisionSheet.tsx — 待决决策的弹层：从底部升起，挡住操作，不能随手关掉（点遮罩、按 Esc 都不关）。
// 每个选项一张卡（label + detail），点选即回答；年终预测题（forecastQuestion）多一个概率滑杆作答区（ForecastSheet.tsx），「不作答」仍是选项卡。默认选项不预先高亮：打开时焦点落在标题上，而不是第一个选项。
// 用原生 <dialog> 的 showModal：焦点圈在弹层里、背后的页面不可操作。样式沿用 Sheet 的 .sheet* 类。
//
// 「先看看再决定」：弹层收起（dialog.close），时间照停、决策照样待决，屏幕底部浮一个「回去决定」的按钮（在页签栏上方，不挡它）。
// 收起时内容不卸载，所以预测题滑杆上填的概率回来还在。待决期间能做哪些操作由 store 的规则决定，这里不碰。

import { useEffect, useRef, useState } from 'preact/hooks';
import { selectPendingDecision, selectPendingQuestion, type PendingQuestionView } from '../../sim/selectors';
import type { DecisionKind } from '../../sim/events';
import { formatGameDate } from '../../sim/calendar';
import { gameStore, useGame, useOfflineReport } from './session';
import { ForecastAnswer } from './ForecastSheet';
import { DecisionContext } from './deepspace/DecisionContext';

export const KIND_LABELS: Readonly<Record<DecisionKind, string>> = {
  merger: '合并', board: '董事会', leaseExpiry: '租约到期', launchAnomaly: '发射异常', projectMilestone: '项目节点', modelRelease: '模型发布',
  forecastQuestion: '年终预测题', regulatory: '监管裁决', worldMilestone: '世界里程碑', alignmentIncident: '对齐事故',
  kesslerCascade: '轨道碰撞', solarStorm: '太阳风暴', terafabYield: 'Terafab 良率', optimusRecall: 'Optimus 召回',
  // M5（H5a 定稿）：阶段四至六与结局的决策
  ending: '结局', vitaminOrder: '地球配套', defectRunaway: '缺陷失控', swarmCollision: '戴森群碰撞', layerPlan: '计算层规划',
  matterSource: '第二物质来源', frontierWarning: '前沿预警', spaceTreaty: '采矿条约', mercuryOutcry: '拆水星的舆论', alignmentBrink: '对齐临界',
};

/** 预测题按题型分标签（年终里程碑题、复制题、参数题）。 */
const QUESTION_KIND_LABELS: Readonly<Record<PendingQuestionView['kind'], string>> = { milestone: '年终预测题', cycle: '复制题', param: '参数题' };

export function DecisionSheet() {
  const d = useGame(selectPendingDecision);
  const pq = useGame(selectPendingQuestion);
  const ref = useRef<HTMLDialogElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState<string | null>(null);
  /** 玩家点了「先看看再决定」的那个决策 id（只对它生效：换了决策照样弹出来）。 */
  const [peekId, setPeekId] = useState<string | null>(null);
  // 离线报告还没关时先不弹决策（报告里写着停在哪个事件，关掉之后决策弹层再出来）
  const reportOpen = useOfflineReport() !== null;
  const id = d && !reportOpen ? d.id : null;
  const peeking = id !== null && peekId === id;

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (id !== null && !peeking) {
      if (!dlg.open) dlg.showModal();
      headRef.current?.focus();
      dlg.querySelector('.sheet__panel')?.scrollTo(0, 0);
    } else if (dlg.open) {
      dlg.close();
    }
    // 决策答完了（或离线报告先占着）：忘掉“先看看”，下一个决策照常弹出来
    if (id === null) setPeekId(null);
    setError(null);
  }, [id, peeking]);

  const answer = (optionId: string) => {
    if (!d) return;
    const r = gameStore.dispatch({ type: 'answerDecision', decisionId: d.id, optionId });
    setError(r.ok ? null : r.message);
  };

  return (
    <>
    <dialog
      ref={ref}
      class="sheet decision"
      aria-labelledby="decision-title"
      aria-describedby="decision-body"
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => { if (e.key === 'Escape') e.preventDefault(); }}
      onClose={() => {
        // Chrome 连按 Esc 时会无视 cancel 的 preventDefault 强行关闭；决策还没答、也不是玩家自己收起的，就立刻重新打开。
        const dlg = ref.current;
        if (dlg && !dlg.open && !peeking && gameStore.isBlocked()) { dlg.showModal(); headRef.current?.focus(); }
      }}
    >
      {d && id !== null && (
        <div class="sheet__panel">
          <div class="sheet__grip" aria-hidden="true" />
          <header class="decision__head">
            <p class="decision__meta">
              <span class="chip chip--accent">{d.kind === 'forecastQuestion' && pq ? QUESTION_KIND_LABELS[pq.kind] : KIND_LABELS[d.kind]}</span>
              <span class="num">{formatGameDate(d.openedDay)}</span>
              <span>时间已停</span>
            </p>
            <h2 class="sheet__title decision__title" id="decision-title" ref={headRef} tabIndex={-1}>{d.title}</h2>
          </header>
          {d.kind === 'forecastQuestion'
            ? <ForecastAnswer key={d.id} decisionId={d.id} />
            : <p class="decision__body" id="decision-body">{d.body}</p>}
          {d.kind !== 'forecastQuestion' && <DecisionContext kind={d.kind} />}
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
          <button type="button" class="btn btn--secondary decision__peek" onClick={() => setPeekId(d.id)}>先看看再决定</button>
          <p class="fineprint decision__peek-note">
            收起弹层去翻各个页签（比如世界页签的信号面板）：时间仍然停着，这个决策还等着你。
            {d.kind === 'forecastQuestion' ? '滑杆上填的概率回来还在。' : ''}
          </p>
        </div>
      )}
    </dialog>
    {peeking && (
      <div class="peek-bar">
        <button type="button" class="btn btn--primary peek-bar__btn" onClick={() => setPeekId(null)}>回去决定</button>
        <span class="peek-bar__note">时间已停 · 有一个决策等着你</span>
      </div>
    )}
    </>
  );
}
