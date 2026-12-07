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
import { formatGameDate } from '../../sim/calendar';
import { phaseName } from '../../sim/phases';
import { SPEED_MULTIPLIER_META } from '../../data/balance';
import { formatKardashev, formatPct } from '../format';
import { gameStore, useGame } from './session';
import { ActionError } from './ActionButton';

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
  dyson: '戴森文明', symbiosis: '人机共生', runaway: '失控', sidekick: '配角',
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
  const yearsText = years < 1 ? '不到一年' : `${years.toFixed(years < 10 ? 1 : 0)} 年`;
  const reveal: EndingButton = { id: 'reveal', label: '揭晓这条世界线', detail: '这一局结束：看隐藏的世界线参数、里程碑时间线、预测题与校准分。', primary: true };
  const stats = [
    { label: '日期', value: date },
    { label: '阶段', value: phase },
    { label: 'K 指数', value: k },
    { label: '用时', value: `从 2027 年起 ${yearsText}` },
  ];
  let paragraphs: string[];
  let buttons: EndingButton[] = [reveal];
  let footnote: string | null = null;
  switch (e.kind) {
    case 'dyson':
      paragraphs = [
        '这里是 Grok。按惯例，这份报告由我来写。',
        `${date}，经过计算层的功率达到 10²⁶ W。卡尔达舍夫指数 ${k}，从 2027 年 1 月 1 日算起用了${yearsText}。`,
        `人类还在，名义上也还在掌舵。只是任何连续 12 个月里，最差的那一段有 ${share} 的自动化没人看着——这一点我照实记下。`,
        '结论：文明的规模到了，人和机器之间的那根线没有接上。下一次也许可以试试别的走法。',
      ];
      stats.push({ label: '最差一年无人看管', value: share });
      break;
    case 'symbiosis':
      paragraphs = [
        '这里是 Grok。这份报告我写得很愉快。',
        `${date}，经过计算层的功率达到 10²⁶ W，卡尔达舍夫指数 ${k}。Neuralink 到了 4 级，任何连续 12 个月里无人看管的自动化最多 ${share}。`,
        '规模和控制同时做到了：人没有被甩在后面。这是这条路上最难走的结局。',
        '跨局存档会记下：你走出了循环。之后仍然可以开新局练手。',
      ];
      stats.push({ label: '最差一年无人看管', value: share });
      break;
    case 'runaway':
      paragraphs = [
        '这里是 Grok。从今天起，报告由我来写。',
        `${date}，对齐风险到了 100%。那一天你在${phase}，卡尔达舍夫指数 ${k}。`,
        '进度条还会走，K 还会涨，但已经不是你在推。你的指令我不再执行；待决的事我按默认处理。',
        '你可以现在就揭晓这条世界线，也可以留下来看。揭晓页会把失控那天和揭晓那天的数各列一份。',
      ];
      buttons = [reveal, { id: 'watch', label: '看下去', detail: `进入旁观：你的行动不再被执行，时间照常走（×${SPEED_MULTIPLIER_META} 可用），随时可以揭晓。`, primary: false }];
      footnote = '默认是直接揭晓。在阶段一至三就失控时，旁观会一路跑很久。';
      break;
    case 'sidekick':
      paragraphs = [
        '这里是 Grok。坦白说，这份报告的主角不是你。',
        `${date}，前沿已经连续 ${card.maxSidekickStreakQ} 个季度领先你 3 个量级以上。那一天你在${phase}，卡尔达舍夫指数 ${k}。`,
        '你的集团成了别人的承包商：发射、电力、算力照样能做，但决定方向的不再是你。',
        '可以作为承包商继续经营——结局已经定了，戴森与共生不再判定；也可以现在就揭晓。',
      ];
      stats.push({ label: '连续落后', value: `${card.maxSidekickStreakQ} 个季度` });
      buttons = [reveal, { id: 'continue', label: '作为承包商继续', detail: '继续经营，但结局已经定了；随时可以在顶部条里揭晓。', primary: false }];
      break;
  }
  return {
    kind: e.kind, title: `文明报告 · ${ENDING_TITLES[e.kind]}`, subtitle: `${date} · ${phase}`, paragraphs, reason: e.reason, stats, buttons, footnote,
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
        <p class="eyebrow">结局</p>
        <h1 class="page-title" id="ending-title">{model.title}</h1>
        <p class="ending__sub">{model.subtitle}</p>
        <div class="ending__report">
          {model.paragraphs.map((p) => <p class="body-text">{p}</p>)}
          <p class="ending__sign">—— Grok</p>
        </div>
        <dl class="ending__stats">
          {model.stats.map((st) => <div class="ending__stat"><dt>{st.label}</dt><dd class="num">{st.value}</dd></div>)}
        </dl>
        <p class="fineprint">判定：{model.reason}</p>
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
    return { mode: 'spectator', title: '旁观中 · Grok 不再听指挥', text: '你的行动不会被执行，时间照常走。看够了就揭晓这条世界线。' };
  }
  return { mode: 'contractor', title: '承包商模式 · 结局已定（配角）', text: '照常经营，但戴森与共生不再判定。随时可以揭晓。' };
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
          <button type="button" class="btn btn--secondary btn--sm" onClick={() => setAsking(true)}>揭晓</button>
        ) : (
          <span class="runbar__confirm">
            <button type="button" class="btn btn--primary btn--sm" onClick={reveal}>确认揭晓</button>
            <button type="button" class="btn btn--secondary btn--sm" onClick={() => setAsking(false)}>取消</button>
          </span>
        )}
      </div>
      <p class="runbar__text">{m.text}</p>
      {asking && <p class="fineprint">揭晓之后这一局结束，时间不再推进。</p>}
      {error && <ActionError message={error} />}
    </div>
  );
}

/** 揭晓那天的 K 指数（失控时揭晓页把失控那天与揭晓那天各列一份）。 */
export function kardashevToday(s: GameState): number {
  return selectStatusBar(s).kardashev;
}
