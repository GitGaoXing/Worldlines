// ForecastSheet.tsx — 预测题的作答区（放在决策弹层里）：0–100% 的概率滑杆（步长 1%），确认后发 answerForecast；
// 说明这道题怎么结算、计不计分。「不作答」仍是一张普通的选项卡（由 DecisionSheet 画）。
// M5：复制题（某一轮会不会在 X 天内完成）与参数题（倍增时间是否短于 X 年）多一排 10/30/50/70/90% 的快选：点一档只是把滑杆放到那里，
// 仍要点“确认”才作答；年终里程碑题保持原样（没有快选）。揭晓时间的说法按题型换：复制题在这一轮结束时，参数题在这一局揭晓时。

import { useState } from 'preact/hooks';
import { Slider } from '../components/Slider';
import { REPL_CYCLE_LOG_SD } from '../../data/balance';
import { formatYearMonth } from '../format';
import { selectPendingForecast, selectPendingQuestion, type PendingQuestionView } from '../../sim/selectors';
import { ActionError, useAction } from './ActionButton';
import { useGame } from './session';
import { t as tr } from '../i18n/lang';

/** 滑杆的初始值：50%（对这道题没有倾向）。 */
const START_PERCENT = 50;
const BRIER_COIN_FLIP_TEXT = '0.25';
/** 复制题、参数题的快选档位（%，设计 5.4）。 */
export const QUICK_PICKS: readonly number[] = [10, 30, 50, 70, 90];

/** 揭晓时间的说法（按题型）。 */
export function revealText(q: PendingQuestionView | null, deadlineYear: number): string {
  if (q !== null && q.kind === 'cycle') return tr('揭晓时间：这一轮复制结束时（一轮什么时候结束你看不到，只看到已走的天数）', 'Resolves when this replication cycle ends (you cannot see when that will be, only the days elapsed)');
  if (q !== null && q.kind === 'param') return tr('揭晓时间：这一局揭晓的时候（局中不给反馈，免得等于告诉你答案）', 'Resolves when this run is revealed (no feedback during the run, since that would give the answer away)');
  return tr(`揭晓时间：约 ${formatYearMonth(deadlineYear)}（事件提前发生就提前揭晓）`, `Resolves around ${formatYearMonth(deadlineYear)} (earlier if the event happens sooner)`);
}

/** 参考哪里的一句（按题型）。 */
export function referenceText(q: PendingQuestionView | null): string | null {
  if (q === null) return null;
  if (q.kind === 'cycle') {
    return tr(`参考：深空页签的后验卡给了这一轮的 80% 区间；每轮用时还有约 ±${Math.round(REPL_CYCLE_LOG_SD * 100)}% 的随机波动。门槛 ${q.thresholdDays ?? '—'} 天已经把这一轮锁定的已知修正算进去了。点“先看看再决定”可以去翻。`, `For reference: the posterior card in the Deep space tab gives an 80% interval for this cycle, and each cycle varies by about another ±${Math.round(REPL_CYCLE_LOG_SD * 100)}%. The threshold of ${q.thresholdDays ?? '—'} days already includes the known multiplier locked in for this cycle. Tap “Look around first” to check.`);
  }
  if (q.kind === 'param') {
    return tr(`参考：深空页签的后验卡给了倍增时间的公开后验。这道题问的是隐藏的世界线参数（门槛 ${q.thresholdYears ?? '—'} 年），舰队完成的轮数越多后验越窄。`, `For reference: the posterior card in the Deep space tab gives the public posterior for the doubling time. This question is about the hidden world-line parameter (threshold ${q.thresholdYears ?? '—'} years); the more cycles the fleet completes, the narrower the posterior.`);
  }
  return null;
}

export function QuickPicks({ value, onPick }: { value: number; onPick: (pct: number) => void }) {
  return (
    <div class="qpick" role="group" aria-label={tr('快选概率', 'Quick picks')}>
      <div class="qpick__row">
        {QUICK_PICKS.map((p) => (
          <button type="button" class={`qpick__btn num${p === value ? ' is-on' : ''}`} aria-pressed={p === value} onClick={() => onPick(p)}>{p}%</button>
        ))}
      </div>
      <p class="qpick__hint">{tr('点一档把滑杆放到那里，要微调再拖滑杆；最后点“确认”才算作答。', 'Tap one to put the slider there, then fine-tune by dragging. Nothing counts until you tap “Confirm”.')}</p>
    </div>
  );
}

export function ForecastAnswer({ decisionId }: { decisionId: string }) {
  const f = useGame(selectPendingForecast);
  const q = useGame(selectPendingQuestion);
  const [pct, setPct] = useState(START_PERCENT);
  const act = useAction();
  if (!f) return null;
  const quick = q !== null && (q.kind === 'cycle' || q.kind === 'param');
  const ref = referenceText(q);
  const p = pct / 100;
  const ifYes = (1 - p) ** 2, ifNo = p ** 2;
  return (
    <section class="forecast" aria-label={tr('作答', 'Answer')}>
      <div class="forecast__q">
        <p class="forecast__text">{f.text}</p>
        <p class="forecast__when">{revealText(q, f.deadlineYear)}</p>
      </div>
      {quick && <QuickPicks value={pct} onPick={(v) => { setPct(v); act.clear(); }} />}
      <Slider
        label={tr('你认为会发生的概率', 'Probability that it happens')} value={pct} min={0} max={100} step={1} format={(v) => `${v}%`}
        endLabels={[tr('0% 绝不会', '0% never'), tr('100% 一定会', '100% certain')]}
        onInput={(v) => { setPct(v); act.clear(); }} onChange={(v) => setPct(v)}
      />
      <p class="forecast__preview num" aria-live="polite">{tr(<>如果发生，Brier {ifYes.toFixed(2)}；如果没发生，Brier {ifNo.toFixed(2)}</>, <>If it happens, Brier {ifYes.toFixed(2)}; if not, Brier {ifNo.toFixed(2)}</>)}
      </p>
      <button type="button" class="btn btn--primary forecast__confirm"
        onClick={() => { act.run({ type: 'answerForecast', decisionId, probability: pct / 100 }); }}>{tr(<>确认填 {pct}%</>, <>Confirm {pct}%</>)}</button>
      {act.error && <ActionError message={act.error} />}
      <ul class="plain-list forecast__rules">
        <li><strong>{tr('怎么结算：', 'How it is settled: ')}</strong>{tr(<>到揭晓时刻，事件发生了结果记 1，没发生记 0；Brier 分 = (你的概率 − 结果)²，越接近 0 越好，全填 50% 每题 {BRIER_COIN_FLIP_TEXT}。</>, <>at resolution the outcome is 1 if the event happened and 0 if not. Brier score = (your probability − outcome)²; closer to 0 is better, and answering 50% every time scores {BRIER_COIN_FLIP_TEXT} per question.</>)}</li>
        <li><strong>{tr('计不计分：', 'Does it count: ')}</strong>{tr('作答的题计入校准分（数据页签里有记录）；选“不作答”这道题不计分，也没有惩罚。', 'answered questions count toward your calibration score (recorded in the Data tab). A skipped question does not count and carries no penalty.')}</li>
        {ref && <li>{ref}</li>}
        <li>{tr('季度读数都带噪声，世界页签的信号面板里有可信区间可以参考。这是情景游戏，不是预测，也不构成投资建议。', 'Quarterly readings are noisy; the signal panel in the World tab has credible intervals to consult. This is a scenario game, not a forecast or investment advice.')}</li>
        {f.resolvedAnswered > 0 && f.meanBrier !== null && <li>{tr(<>目前已揭晓 {f.resolvedAnswered} 题，平均 Brier {f.meanBrier.toFixed(3)}。</>, <>{f.resolvedAnswered} resolved so far, average Brier {f.meanBrier.toFixed(3)}.</>)}</li>}
      </ul>
    </section>
  );
}
