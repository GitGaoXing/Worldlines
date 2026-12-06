// ForecastSheet.tsx — 年终预测题的作答区（放在决策弹层里）：0–100% 的概率滑杆（步长 1%），确认后发 answerForecast；
// 说明这道题怎么结算、计不计分。「不作答」仍是一张普通的选项卡（由 DecisionSheet 画）。

import { useState } from 'preact/hooks';
import { Slider } from '../components/Slider';
import { formatYearMonth } from '../format';
import { selectPendingForecast } from '../../sim/selectors';
import { ActionError, useAction } from './ActionButton';
import { useGame } from './session';

/** 滑杆的初始值：50%（对这道题没有倾向）。 */
const START_PERCENT = 50;
const BRIER_COIN_FLIP_TEXT = '0.25';

export function ForecastAnswer({ decisionId }: { decisionId: string }) {
  const f = useGame(selectPendingForecast);
  const [pct, setPct] = useState(START_PERCENT);
  const act = useAction();
  if (!f) return null;
  const p = pct / 100;
  const ifYes = (1 - p) ** 2, ifNo = p ** 2;
  return (
    <section class="forecast" aria-label="作答">
      <div class="forecast__q">
        <p class="forecast__text">{f.text}</p>
        <p class="forecast__when">揭晓时间：约 {formatYearMonth(f.deadlineYear)}（事件提前发生就提前揭晓）</p>
      </div>
      <Slider
        label="你认为会发生的概率" value={pct} min={0} max={100} step={1} format={(v) => `${v}%`}
        endLabels={['0% 绝不会', '100% 一定会']}
        onInput={(v) => { setPct(v); act.clear(); }} onChange={(v) => setPct(v)}
      />
      <p class="forecast__preview num" aria-live="polite">
        如果发生，Brier {ifYes.toFixed(2)}；如果没发生，Brier {ifNo.toFixed(2)}
      </p>
      <button type="button" class="btn btn--primary forecast__confirm"
        onClick={() => { act.run({ type: 'answerForecast', decisionId, probability: pct / 100 }); }}>
        确认填 {pct}%
      </button>
      {act.error && <ActionError message={act.error} />}
      <ul class="plain-list forecast__rules">
        <li><strong>怎么结算：</strong>到揭晓时刻，事件发生了结果记 1，没发生记 0；Brier 分 = (你的概率 − 结果)²，越接近 0 越好，全填 50% 每题 {BRIER_COIN_FLIP_TEXT}。</li>
        <li><strong>计不计分：</strong>作答的题计入校准分（数据页签里有记录）；选“不作答”这道题不计分，也没有惩罚。</li>
        <li>季度读数都带噪声，世界页签的信号面板里有可信区间可以参考。这是情景游戏，不是预测，也不构成投资建议。</li>
        {f.resolvedAnswered > 0 && f.meanBrier !== null && <li>目前已揭晓 {f.resolvedAnswered} 题，平均 Brier {f.meanBrier.toFixed(3)}。</li>}
      </ul>
    </section>
  );
}
