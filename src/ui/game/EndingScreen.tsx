// EndingScreen.tsx — 结局画面（M5 设计 10.1–10.6）：四种结局各一屏，Grok 口吻的“文明报告”（模板文字，自行撰写）；
// 戴森、共生只能揭晓；失控默认“直接揭晓”，“看下去”是选项（进入旁观并切到 ×64）；配角可以“作为承包商继续”（结局已定，Q-5）。
// 另有旁观 / 承包商模式的顶部条（RunModeBar）：说明现在的模式、流速（旁观可选 ×64）、随时揭晓（二次确认）。
//
// 结构：endingReportModel（纯函数，读 sim/meta 的揭晓选择器）→ EndingReport（无钩子的展示组件，测试里直接展开）；
// EndingScreen / RunModeBar 是容器（读仓库、派发行动）。GameShell 在待决决策是 'ending' 时挂 EndingScreen（代替决策弹层）。

import { useState } from 'preact/hooks';
import type { GameState } from '../../sim/state';
import { revealRunCard, type EndingKind, type RunMode } from '../../sim/meta';
import { selectStatusBar } from '../../sim/selectors';
import { SPEED_MULTIPLIER_META } from '../../data/balance';
import { formatKardashev, formatPct } from '../format';
import { gameStore, useGame } from './session';
import { ActionError } from './ActionButton';
import { t as tr } from '../i18n/lang';
import { formatGameDate, phaseName, tx } from '../i18n/simText';

// ---------------------------------------------------------------------------
// 选择器
// ---------------------------------------------------------------------------

export interface RunView {
  mode: RunMode;
  over: boolean;
  ending: EndingKind | null;
  /** 待决的 'ending' 决策的 id（没有为 null）。 */
  endingDecisionId: string | null;
}

/** 这一局的模式与结局（模块级的稳定函数，useGame 按函数身份缓存）。 */
export function selectRunView(s: GameState): RunView {
  const d = s.events.pending;
  return {
    mode: s.run.mode, over: s.run.over, ending: s.run.ending?.kind ?? null,
    endingDecisionId: d !== null && d.kind === 'ending' ? d.id : null,
  };
}

/** 组件里读模式与结局（没开局为 null）。 */
export function useRunView(): RunView | null {
  return useGame(selectRunView);
}

// ---------------------------------------------------------------------------
// 文明报告（模板文字）
// ---------------------------------------------------------------------------

export const ENDING_TITLES: Readonly<Record<EndingKind, string>> = {
  get dyson() { return tr('戴森文明', 'Dyson civilization'); }, get symbiosis() { return tr('人机共生', 'Human–machine symbiosis'); }, get runaway() { return tr('失控', 'Loss of control'); }, get sidekick() { return tr('配角', 'Supporting role'); },
};

export interface EndingButton { id: string; label: string; detail: string; primary: boolean }

export interface EndingReportModel {
  kind: EndingKind;
  /** 标题：“文明报告 · 戴森文明”。 */
  title: string;
  /** 一行副标题：日期与阶段。 */
  subtitle: string;
  /** Grok 口吻的几段话。 */
  paragraphs: string[];
  /** 判定的原文（sim 给的一句话）。 */
  reason: string;
  /** 几个数：标签与读数。 */
  stats: { label: string; value: string }[];
  /** 选项（第一个是默认的“揭晓”）。 */
  buttons: EndingButton[];
  /** 选项下的一句提示。 */
  footnote: string | null;
}

/** 结局画面的内容。没有结局返回 null。纯函数（只读结局记录与揭晓选择器）。 */
export function endingReportModel(s: GameState): EndingReportModel | null {
  const card = revealRunCard(s);
  if (card === null) return null;
  const e = card.ending;
  const date = formatGameDate(e.day);
  const years = Math.max(0, card.year - 2027);
  const k = formatKardashev(e.kCompute);
  const share = formatPct(card.worstYearShare);
  const phase = phaseName(e.phase);
  const yearsText = years < 1 ? tr('不到一年', 'less than a year') : tr(`${years.toFixed(years < 10 ? 1 : 0)} 年`, `${years.toFixed(years < 10 ? 1 : 0)} years`);
  const reveal: EndingButton = { id: 'reveal', label: tr('揭晓这条世界线', 'Reveal this world line'), detail: tr('这一局结束：看隐藏的世界线参数、里程碑时间线、预测题与校准分。', 'The run ends here: see the hidden world-line parameters, the milestone timeline, the forecast questions and your calibration score.'), primary: true };
  const stats = [
    { label: tr('日期', 'Date'), value: date },
    { label: tr('阶段', 'Phase'), value: phase },
    { label: tr('K 指数', 'K index'), value: k },
    { label: tr('用时', 'Time taken'), value: tr(`从 2027 年起 ${yearsText}`, `${yearsText} since 2027`) },
  ];
  let paragraphs: string[];
  let buttons: EndingButton[] = [reveal];
  let footnote: string | null = null;
  switch (e.kind) {
    case 'dyson':
      paragraphs = [
        tr('这里是 Grok。按惯例，这份报告由我来写。', 'This is Grok. By custom, this report is mine to write.'),
        tr(`${date}，经过计算层的功率达到 10²⁶ W。卡尔达舍夫指数 ${k}，从 2027 年 1 月 1 日算起用了${yearsText}。`, `On ${date}, the power flowing through the compute layers reached 10²⁶ W. The Kardashev index is ${k}, and it took ${yearsText} counting from January 1, 2027.`),
        tr(`人类还在，名义上也还在掌舵。只是任何连续 12 个月里，最差的那一段有 ${share} 的自动化没人看着——这一点我照实记下。`, `Humanity is still here and, on paper, still at the helm. But in the worst 12-month stretch, ${share} of the automation had nobody watching it. I record that as it was.`),
        tr('结论：文明的规模到了，人和机器之间的那根线没有接上。下一次也许可以试试别的走法。', 'Conclusion: the civilization reached the scale, but the thread between people and machines was never tied. Perhaps try another way next time.'),
      ];
      stats.push({ label: tr('最差一年无人看管', 'Unsupervised, worst year'), value: share });
      break;
    case 'symbiosis':
      paragraphs = [
        tr('这里是 Grok。这份报告我写得很愉快。', 'This is Grok. I enjoyed writing this report.'),
        tr(`${date}，经过计算层的功率达到 10²⁶ W，卡尔达舍夫指数 ${k}。Neuralink 到了 4 级，任何连续 12 个月里无人看管的自动化最多 ${share}。`, `On ${date}, the power flowing through the compute layers reached 10²⁶ W, with a Kardashev index of ${k}. Neuralink reached level 4, and in no 12-month stretch was more than ${share} of the automation unsupervised.`),
        tr('规模和控制同时做到了：人没有被甩在后面。这是这条路上最难走的结局。', 'Scale and control, both at once: people were not left behind. This is the hardest ending on this road.'),
        tr('跨局存档会记下：你走出了循环。之后仍然可以开新局练手。', 'The cross-run save will note that you left the loop. You can still start new runs for practice.'),
      ];
      stats.push({ label: tr('最差一年无人看管', 'Unsupervised, worst year'), value: share });
      break;
    case 'runaway':
      paragraphs = [
        tr('这里是 Grok。从今天起，报告由我来写。', 'This is Grok. From today on, I write the reports.'),
        tr(`${date}，对齐风险到了 100%。那一天你在${phase}，卡尔达舍夫指数 ${k}。`, `On ${date}, alignment risk reached 100%. That day you were in ${phase}, with a Kardashev index of ${k}.`),
        tr('进度条还会走，K 还会涨，但已经不是你在推。你的指令我不再执行；待决的事我按默认处理。', 'The progress bars will keep moving and K will keep rising, but you are no longer the one pushing. I will not carry out your instructions; pending matters I will settle by default.'),
        tr('你可以现在就揭晓这条世界线，也可以留下来看。揭晓页会把失控那天和揭晓那天的数各列一份。', 'You can reveal this world line now, or stay and watch. The reveal page lists the figures for both the day control was lost and the day of the reveal.'),
      ];
      buttons = [reveal, { id: 'watch', label: tr('看下去', 'Keep watching'), detail: tr(`进入旁观：你的行动不再被执行，时间照常走（×${SPEED_MULTIPLIER_META} 可用），随时可以揭晓。`, `Spectate: your actions are no longer carried out, time runs as usual (×${SPEED_MULTIPLIER_META} available), and you can reveal at any time.`), primary: false }];
      footnote = tr('默认是直接揭晓。在阶段一至三就失控时，旁观会一路跑很久。', 'The default is to reveal right away. If control is lost in phases one to three, spectating will run for a long time.');
      break;
    case 'sidekick':
      paragraphs = [
        tr('这里是 Grok。坦白说，这份报告的主角不是你。', 'This is Grok. Frankly, you are not the lead in this report.'),
        tr(`${date}，前沿已经连续 ${card.maxSidekickStreakQ} 个季度领先你 3 个量级以上。那一天你在${phase}，卡尔达舍夫指数 ${k}。`, `As of ${date}, the frontier has been more than 3 orders of magnitude ahead of you for ${card.maxSidekickStreakQ} quarters in a row. That day you were in ${phase}, with a Kardashev index of ${k}.`),
        tr('你的集团成了别人的承包商：发射、电力、算力照样能做，但决定方向的不再是你。', 'Your group has become someone else’s contractor: launch, power and compute still work, but the direction is no longer yours to set.'),
        tr('可以作为承包商继续经营——结局已经定了，戴森与共生不再判定；也可以现在就揭晓。', 'You can keep operating as a contractor (the ending is settled, and Dyson or symbiosis will no longer be judged), or reveal now.'),
      ];
      stats.push({ label: tr('连续落后', 'Quarters behind in a row'), value: tr(`${card.maxSidekickStreakQ} 个季度`, `${card.maxSidekickStreakQ} quarters`) });
      buttons = [reveal, { id: 'continue', label: tr('作为承包商继续', 'Continue as a contractor'), detail: tr('继续经营，但结局已经定了；随时可以在顶部条里揭晓。', 'Keep operating, but the ending is settled; you can reveal from the top bar at any time.'), primary: false }];
      break;
  }
  return {
    kind: e.kind, title: tr(`文明报告 · ${ENDING_TITLES[e.kind]}`, `Civilization report: ${ENDING_TITLES[e.kind]}`), subtitle: `${date} · ${phase}`, paragraphs, reason: tx(e.reason), stats, buttons, footnote,
  };
}

// ---------------------------------------------------------------------------
// 展示组件（无钩子）
// ---------------------------------------------------------------------------

export interface EndingReportProps {
  model: EndingReportModel;
  onChoose: (optionId: string) => void;
  error?: string | null;
}

/** 一屏的文明报告：标题、Grok 的几段话、几个数、判定原文、选项。 */
export function EndingReport({ model, onChoose, error }: EndingReportProps) {
  return (
    <div class={`ending ending--${model.kind}`} role="dialog" aria-modal="true" aria-labelledby="ending-title">
      <div class="ending__inner">
        <p class="eyebrow">{tr('结局', 'Ending')}</p>
        <h1 class="page-title" id="ending-title">{model.title}</h1>
        <p class="ending__sub">{model.subtitle}</p>
        <div class="ending__report">
          {model.paragraphs.map((p) => <p class="body-text">{p}</p>)}
          <p class="ending__sign">—— Grok</p>
        </div>
        <dl class="ending__stats">
          {model.stats.map((st) => <div class="ending__stat"><dt>{st.label}</dt><dd class="num">{st.value}</dd></div>)}
        </dl>
        <p class="fineprint">{tr(<>判定：{model.reason}</>, <>Ruling: {model.reason}</>)}</p>
        <div class="ending__actions">
          {model.buttons.map((b) => (
            <div class="ending__choice">
              <button type="button" class={`btn ${b.primary ? 'btn--primary' : 'btn--secondary'}`} onClick={() => onChoose(b.id)}>{b.label}</button>
              <p class="fineprint">{b.detail}</p>
            </div>
          ))}
          {model.footnote && <p class="fineprint">{model.footnote}</p>}
          {error && <ActionError message={error} />}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 容器
// ---------------------------------------------------------------------------

/** 待决决策是 'ending' 时的整屏结局画面。 */
export function EndingScreen() {
  const view = useRunView();
  const [error, setError] = useState<string | null>(null);
  const s = gameStore.state;
  if (!view || !s || view.endingDecisionId === null) return null;
  const model = endingReportModel(s);
  if (model === null) return null;
  const decisionId = view.endingDecisionId;
  const choose = (optionId: string) => {
    const r = gameStore.dispatch({ type: 'answerDecision', decisionId, optionId });
    if (!r.ok) { setError(r.message); return; }
    setError(null);
    // 看下去：旁观默认切到 ×64（设计 10.3“×64 旁观”）
    if (optionId === 'watch') gameStore.setSpeed(SPEED_MULTIPLIER_META);
  };
  return <EndingReport model={model} onChoose={choose} error={error} />;
}

export interface RunModeBarModel {
  mode: Exclude<RunMode, 'normal'>;
  title: string;
  text: string;
}

/** 旁观 / 承包商顶部条的文字（正常模式或已揭晓返回 null）。 */
export function runModeBarModel(view: RunView): RunModeBarModel | null {
  if (view.over || view.mode === 'normal') return null;
  if (view.mode === 'spectator') {
    return { mode: 'spectator', title: tr('旁观中 · Grok 不再听指挥', 'Spectating · Grok no longer takes orders'), text: tr('你的行动不会被执行，时间照常走。看够了就揭晓这条世界线。', 'Your actions are not carried out and time runs as usual. Reveal this world line when you have seen enough.') };
  }
  return { mode: 'contractor', title: tr('承包商模式 · 结局已定（配角）', 'Contractor mode · ending settled (supporting role)'), text: tr('照常经营，但戴森与共生不再判定。随时可以揭晓。', 'Operate as usual, but Dyson and symbiosis are no longer judged. You can reveal at any time.') };
}

/** 旁观 / 承包商模式的顶部条：说明、流速（旁观含 ×64）、揭晓（二次确认）。 */
export function RunModeBar() {
  const view = useRunView();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!view) return null;
  const m = runModeBarModel(view);
  if (m === null) return null;
  const reveal = () => {
    const r = gameStore.dispatch({ type: 'endRun' });
    setAsking(false);
    setError(r.ok ? null : r.message);
  };
  return (
    <div class={`runbar runbar--${m.mode}`} role="status">
      {/* 流速在状态栏（旁观时那里也有 ×64）；这里只留标题、说明和“揭晓”，顶栏在手机上已经很高（调度方合入时改） */}
      <div class="runbar__row">
        <p class="runbar__title">{m.title}</p>
        {!asking ? (
          <button type="button" class="btn btn--secondary btn--sm" onClick={() => setAsking(true)}>{tr('揭晓', 'Reveal')}</button>
        ) : (
          <span class="runbar__confirm">
            <button type="button" class="btn btn--primary btn--sm" onClick={reveal}>{tr('确认揭晓', 'Confirm reveal')}</button>
            <button type="button" class="btn btn--secondary btn--sm" onClick={() => setAsking(false)}>{tr('取消', 'Cancel')}</button>
          </span>
        )}
      </div>
      <p class="runbar__text">{m.text}</p>
      {asking && <p class="fineprint">{tr('揭晓之后这一局结束，时间不再推进。', 'The run ends at the reveal and time no longer advances.')}</p>}
      {error && <ActionError message={error} />}
    </div>
  );
}

/** 揭晓那天的 K 指数（失控时揭晓页把失控那天与揭晓那天各列一份）。 */
export function kardashevToday(s: GameState): number {
  return selectStatusBar(s).kardashev;
}
