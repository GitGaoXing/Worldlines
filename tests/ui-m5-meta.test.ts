// M5 H5b：局外界面——开局页的 loadout、跨局存档导出导入、四个结局画面、揭晓页（有、无侧缓存）、侧缓存不改 GameState、
// firstAnswers 只认第一次作答、×64、面板停更与面板答题者、先验答题者。
//
// 测试环境是 Node（没有 DOM）：展示组件都不用钩子，这里把 VNode 树直接展开成一段 HTML 样的文字再查内容。

import { describe, expect, it } from 'vitest';
import { Fragment, type VNode } from 'preact';
import { PANEL_MILESTONES, type PublicWorldEvent, type SignalPanelResult } from '../src/forecast/signalPanel';
import { sampleEnsemble } from '../src/forecast/ensemble';
import { SPEED_MULTIPLIER_META } from '../src/data/balance';
import { MODEL_VERSION, PRIORS } from '../src/data/priors';
import { createMetaStore } from '../src/save/metaStore';
import {
  defaultUnlocks, emptyMetaSave, ENDING_KINDS, exportMetaString, importMetaString, setEnding, validateLoadout,
  type EndingKind, type MetaSave,
} from '../src/sim/meta';
import type { ForecastQuestion, SignalReading } from '../src/sim/signals';
import { applyAction } from '../src/sim/actions';
import { createInitialState, type GameState } from '../src/sim/state';
import { createGameStore, type GameStore } from '../src/ui/game/store';
import { panelFrozenNote, SignalPanelClient, type SignalWorkerLike } from '../src/ui/game/signalClient';
import { createSignalWorkerCore, readingPrefixKeys, timelineOf, type SignalAnswerFromWorker, type SignalFromWorker } from '../src/ui/game/signalWorkerCore';
import { EndingReport, endingReportModel, kardashevToday, runModeBarModel, selectRunView } from '../src/ui/game/EndingScreen';
import { createPanelCache, PANEL_ALGO_VERSION, PANEL_CACHE_PREFIX, panelCacheVersion } from '../src/ui/meta/panelCache';
import { freezePanelInput, PANEL_TRACKED_MILESTONES, panelFreezeWeek } from '../src/ui/meta/panelFreeze';
import { milestoneTimeOnLine, panelMilestoneAnswer } from '../src/ui/meta/panelAnswer';
import { answerInputAtDay, startPanelSync } from '../src/ui/meta/panelSync';
import { createMetaSession, memoryStorage } from '../src/ui/meta/metaSession';
import { LoadoutPicker, MetaImportPreview } from '../src/ui/meta/MetaPanel';
import {
  answersForCalibration, applyReveal, assembleLoadout, makeRunId, nextRunIndex, questionIdentity, runKeyOf, summaryForReveal, toggleChoice, withFirstAnswer,
} from '../src/ui/meta/runMeta';
import { computePriorRefs, priorAnswererTag, priorMilestoneP } from '../src/ui/forecast/priorAnswerer';
import { ForecastPool } from '../src/ui/forecast/pool';
import { createInlineWorker } from '../src/ui/forecast/inlineWorker';
import { buildRevealModel, REVEAL_DISCLAIMER } from '../src/ui/reveal/revealModel';
import { RevealView, type RevealStatus } from '../src/ui/reveal/RevealView';

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/** 把无钩子的组件树展开成 HTML 样的文字（函数组件直接调用；事件回调不输出）。 */
function renderText(v: unknown): string {
  if (v === null || v === undefined || typeof v === 'boolean') return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(renderText).join('');
  const node = v as VNode<Record<string, unknown>>;
  if (typeof node.type === 'function') return renderText((node.type as (p: unknown) => unknown)(node.props));
  const props = node.props ?? {};
  const kids = renderText(props.children);
  if (node.type === (Fragment as unknown)) return kids;
  const attrs = Object.entries(props)
    .filter(([k, x]) => k !== 'children' && typeof x !== 'function' && x !== undefined && x !== null && x !== false)
    .map(([k, x]) => ` ${k}="${String(x)}"`).join('');
  return `<${String(node.type)}${attrs}>${kids}</${String(node.type)}>`;
}

/** 用仓库推进 days 天：预测题答 p，其他决策选默认。 */
function play(store: GameStore, days: number, p = 0.3): void {
  const target = (store.state as GameState).day + days;
  for (let guard = 0; guard < 100_000; guard++) {
    const s = store.state as GameState;
    if (s.day >= target || store.fault !== null || s.run.over) break;
    const d = s.events.pending;
    if (d !== null) {
      const r = d.kind === 'forecastQuestion'
        ? store.dispatch({ type: 'answerForecast', decisionId: d.id, probability: p })
        : store.dispatch({ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
      if (!r.ok) store.dispatch({ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
      continue;
    }
    store.advanceDays(target - s.day);
  }
  expect(store.fault).toBeNull();
}

const FAKE_RESULT = {
  intervals: [
    { key: 'AR', label: '研发自动化', unit: '年', kind: 'milestone', lo: 2030, mid: 2033, hi: 2038 },
    { key: 'AGI', label: 'AGI', unit: '年', kind: 'milestone', lo: 2031, mid: 2035, hi: Infinity },
    { key: 'COG50', label: '认知过半', unit: '年', kind: 'milestone', lo: 2032, mid: 2037, hi: Infinity },
    { key: PRIORS.find((p) => p.kind !== 'fixed')?.key ?? 'x', label: '参数', unit: '', kind: 'param', lo: 1, mid: 2, hi: 3 },
  ],
  ess: 100, lowEss: false, used: [], skipped: [], stats: {},
} as unknown as SignalPanelResult;

/** 同步回答的假信号面板 Worker（后验回 FAKE_RESULT，答题回 p = 0.4）；记下收到的消息。 */
function syncWorker(log: { type: string; n: number }[]): SignalWorkerLike {
  const w: SignalWorkerLike = {
    onmessage: null, onerror: null, terminate() { /* 无 */ },
    postMessage(msg) {
      log.push({ type: msg.type, n: msg.readings.length });
      if (msg.type === 'answer') {
        w.onmessage?.({ data: { type: 'answer', id: msg.id, p: 0.4, coverage: 1 } });
      } else {
        w.onmessage?.({ data: { type: 'result', id: msg.id, count: msg.readings.length, items: timelineOf(msg.readings, msg.events ?? null).length, result: FAKE_RESULT } });
      }
    },
  };
  return w;
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

/** 开局当天就有待决的决策（并购等）：先都按默认选项答掉，结局决策才会是待决的那一个。 */
function drainDecisions(s: GameState): void {
  for (let i = 0; i < 64 && s.events.pending !== null; i++) {
    const d = s.events.pending;
    if (!applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId }).ok) break;
  }
  expect(s.events.pending).toBeNull();
}

// 共用的一局（跑两年多，有读数、有年终题）——各测试只读或复制它
let sharedStore: GameStore | null = null;
function playedStore(): GameStore {
  if (sharedStore) return sharedStore;
  const store = createGameStore();
  store.newGame(11, { runId: 'r-test-1', runIndex: 1 });
  play(store, 800);
  sharedStore = store;
  return store;
}
function clonePlayed(): GameState {
  return structuredClone(playedStore().state as GameState);
}

// ---------------------------------------------------------------------------
// 开局页
// ---------------------------------------------------------------------------

describe('开局页：loadout 经 validateLoadout 校验', () => {
  it('没解锁、超过张数都被拒，错误与 validateLoadout 一致；合法的 loadout 原样进 createInitialState', () => {
    const meta = emptyMetaSave();
    const a = assembleLoadout(meta, { presets: ['earlyPower'] });
    expect(a.loadout).toBeNull();
    expect(a.errors).toEqual(validateLoadout(defaultUnlocks(), { presets: ['earlyPower'], instruments: [], start: 'std2027' }));
    expect(a.errors.join('')).toContain('还没有解锁');

    const rich: MetaSave = { ...meta, unlocks: { ...meta.unlocks, presets: ['earlyPower', 'earlyTerafab', 'boardMandate'], instruments: ['internalEvals'] } };
    const three = assembleLoadout(rich, { presets: ['earlyPower', 'earlyTerafab', 'boardMandate'] });
    expect(three.loadout).toBeNull();
    expect(three.errors).toEqual(validateLoadout(rich.unlocks, { presets: ['earlyPower', 'earlyTerafab', 'boardMandate'], instruments: [], start: 'std2027' }));

    const ok = assembleLoadout(rich, { presets: ['boardMandate', 'earlyPower'], instruments: ['internalEvals'] });
    expect(ok.errors).toEqual([]);
    expect(ok.loadout).toEqual({ presets: ['earlyPower', 'boardMandate'], instruments: ['internalEvals'], start: 'std2027' });
    const runId = makeRunId(1_800_000_000_000, 12345);
    expect(runId).toMatch(/^r[0-9a-z]+-[0-9a-z]+$/);
    const s = createInitialState(3, { loadout: ok.loadout ?? undefined, runId, runIndex: nextRunIndex(rich) });
    expect(s.run.loadout).toEqual(ok.loadout);
    expect(s.run.id).toBe(runId);
    expect(s.run.index).toBe(1);
    expect(nextRunIndex({ ...rich, runs: [{} as never, {} as never] })).toBe(3);
  });

  it('勾选与展示：已解锁可勾、没解锁标价与洞见余额', () => {
    const meta: MetaSave = { ...emptyMetaSave(), insight: { earned: 5, spent: 0 }, unlocks: { ...defaultUnlocks(), presets: ['earlyPower'] } };
    let c = toggleChoice({ presets: [], instruments: [], start: 'std2027' }, 'earlyPower');
    expect(c.presets).toEqual(['earlyPower']);
    c = toggleChoice(c, 'marketIntel');
    expect(c.instruments).toEqual(['marketIntel']);
    c = toggleChoice(c, 'earlyPower');
    expect(c.presets).toEqual([]);
    const html = renderText(LoadoutPicker({ meta, choice: { presets: ['earlyPower'], instruments: [], start: 'std2027' }, onToggle: () => {}, onBuy: () => {}, errors: ['预案「earlyTerafab」还没有解锁'] }));
    expect(html).toContain('洞见 5 点');
    expect(html).toContain('提前锁电');
    expect(html).toContain('✓');
    expect(html).toContain('3 洞见');          // 没解锁的预案标价
    expect(html).toContain('6 洞见');          // 仪器
    expect(html).toContain('还差 1 点洞见');    // 6 点的仪器买不起
    expect(html).toContain('「Terafab 早开工」还没有解锁');   // 错误里的 id 换成中文名
    expect(html).toContain('第 1 局的准备');
  });
});

// ---------------------------------------------------------------------------
// 跨局存档
// ---------------------------------------------------------------------------

describe('跨局存档：导出导入', () => {
  const sample = (): MetaSave => ({
    ...emptyMetaSave(),
    insight: { earned: 17, spent: 6 },
    unlocks: { speed64: true, presets: ['earlyPower', 'releaseCadence'], instruments: ['marketIntel'], starts: ['std2027'] },
    firstAnswers: { 'r1': { q1: 0.25, q2: null }, 'seed3-run1': { q9: 1 } },
    activeRunId: 'r2',
    completedTrueEnding: true,
  });

  it('导出 → 导入逐项相同；会话整份替换后再导出也相同', () => {
    const m = sample();
    const str = exportMetaString(m);
    expect(str.startsWith('EMSMETA1.')).toBe(true);
    const back = importMetaString(str);
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.meta).toEqual(m);

    const ms = createMetaSession(memoryStorage());
    const parsed = ms.parseImport(str);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) ms.replace(parsed.meta);
    expect(ms.get()).toEqual(m);
    expect(ms.exportString()).toBe(str);
    // 二次确认前给玩家看的摘要
    const html = renderText(MetaImportPreview({ next: m, cur: emptyMetaSave() }));
    expect(html).toContain('洞见余额 11 点');
    expect(html).toContain('整份替换');
  });

  it('坏字符串一律拒绝，现有的跨局存档不变', () => {
    const ms = createMetaSession(memoryStorage());
    ms.replace(sample());
    const before = ms.exportString();
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const bad = ['', 'hello', 'EMSSAVE1.abc', 'EMSMETA1.', 'EMSMETA1.!!!!', `EMSMETA1.${b64({ x: 1 })}`, `EMSMETA1.${b64({ ...sample(), version: 99 })}`,
      `EMSMETA1.${Buffer.from('not json').toString('base64url')}`];
    for (const t of bad) expect(ms.parseImport(t).ok, t).toBe(false);
    expect(ms.exportString()).toBe(before);
  });

  it('metaStore.loadChecked：坏了给出原因、从空白开始', () => {
    const st = memoryStorage();
    const store = createMetaStore({ storage: st });
    store.save(sample());
    expect(store.loadChecked()).toEqual({ meta: sample(), error: null });
    st.setItem('ems.meta', '{oops');
    const r = store.loadChecked();
    expect(r.error).not.toBeNull();
    expect(r.meta).toEqual(emptyMetaSave());
    const ms = createMetaSession(st);
    expect(ms.loadError()).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// ×64 与揭晓后的仓库
// ---------------------------------------------------------------------------

describe('×64', () => {
  it('没解锁时不能选；解锁后能选；失控旁观时没解锁也能选；揭晓后时间不走、不报错', () => {
    const store = createGameStore();
    store.newGame(5);
    expect(store.availableSpeeds()).not.toContain(SPEED_MULTIPLIER_META);
    store.setSpeed(SPEED_MULTIPLIER_META);
    expect(store.speed).toBe(1);
    store.setSpeed64Unlocked(true);
    store.setSpeed(SPEED_MULTIPLIER_META);
    expect(store.speed).toBe(SPEED_MULTIPLIER_META);
    store.setSpeed64Unlocked(false);
    expect(store.speed).toBe(16);   // 解锁被收回（导入了别的跨局存档）：退回 ×16

    const s = store.state as GameState;
    drainDecisions(s);
    setEnding(s, 'runaway', '测试');
    const d = s.events.pending;
    expect(d?.kind).toBe('ending');
    expect(store.dispatch({ type: 'answerDecision', decisionId: (d as { id: string }).id, optionId: 'watch' }).ok).toBe(true);
    expect(s.run.mode).toBe('spectator');
    expect(store.availableSpeeds()).toContain(SPEED_MULTIPLIER_META);
    store.setSpeed(SPEED_MULTIPLIER_META);
    expect(store.speed).toBe(SPEED_MULTIPLIER_META);
    expect(store.advanceDays(10)).toBe(10);
    expect(store.dispatch({ type: 'endRun' }).ok).toBe(true);
    expect(s.run.over).toBe(true);
    expect(store.advanceDays(10)).toBe(0);
    expect(store.advanceByRealMs(60_000)).toBe(0);
    expect(store.daysPerMs()).toBe(0);
    expect(store.fault).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 结局画面
// ---------------------------------------------------------------------------

describe('结局画面', () => {
  const titles: Record<EndingKind, string> = { dyson: '戴森文明', symbiosis: '人机共生', runaway: '失控', sidekick: '配角' };
  for (const kind of ENDING_KINDS) {
    it(`${titles[kind]}：一屏文明报告，选项与设计 10.6 一致`, () => {
      const s = createInitialState(21);
      drainDecisions(s);
      expect(endingReportModel(s)).toBeNull();
      expect(setEnding(s, kind, '测试的判定原因。')).toBe(true);
      const view = selectRunView(s);
      expect(view.endingDecisionId).not.toBeNull();
      const m = endingReportModel(s);
      expect(m).not.toBeNull();
      if (!m) return;
      const ids = m.buttons.map((b) => b.id);
      expect(ids[0]).toBe('reveal');
      expect(ids).toEqual(kind === 'runaway' ? ['reveal', 'watch'] : kind === 'sidekick' ? ['reveal', 'continue'] : ['reveal']);
      // 选项都是 sim 开的决策里有的
      const d = s.events.pending;
      for (const id of ids) expect(d?.options.some((o) => o.id === id)).toBe(true);
      const html = renderText(EndingReport({ model: m, onChoose: () => {} }));
      expect(html).toContain(`文明报告 · ${titles[kind]}`);
      expect(html).toContain('这里是 Grok');
      expect(html).toContain('测试的判定原因。');
      expect(html).toContain('揭晓这条世界线');
      if (kind === 'runaway') expect(html).toContain('看下去');
      if (kind === 'sidekick') expect(html).toContain('作为承包商继续');
      expect(html).not.toMatch(/投资建议|买入|卖出/);
    });
  }

  it('旁观 / 承包商条：只在这两种模式、没揭晓时出现', () => {
    expect(runModeBarModel({ mode: 'normal', over: false, ending: null, endingDecisionId: null })).toBeNull();
    expect(runModeBarModel({ mode: 'spectator', over: false, ending: 'runaway', endingDecisionId: null })?.title).toContain('旁观');
    expect(runModeBarModel({ mode: 'contractor', over: false, ending: 'sidekick', endingDecisionId: null })?.title).toContain('承包商');
    expect(runModeBarModel({ mode: 'spectator', over: true, ending: 'runaway', endingDecisionId: null })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 揭晓页
// ---------------------------------------------------------------------------

const STATUS: RevealStatus = { prior: 'idle', priorProgress: null, priorError: null, panelLeft: 0, panelError: null };

/** 一局揭晓了的状态（共用的那局复制一份，定结局、揭晓）。 */
function revealedState(kind: EndingKind = 'dyson'): GameState {
  const store = createGameStore();
  store.loadState(clonePlayed());
  const s = store.state as GameState;
  setEnding(s, kind, '测试。');
  const d = s.events.pending as { id: string };
  expect(store.dispatch({ type: 'answerDecision', decisionId: d.id, optionId: 'reveal' }).ok).toBe(true);
  expect(s.run.over).toBe(true);
  return s;
}

describe('揭晓页', () => {
  it('没有侧缓存：照样渲染，面板几栏空着，写明“情景分布，不是预测”', () => {
    const s = revealedState();
    const m = buildRevealModel({ s, meta: emptyMetaSave(), runKey: runKeyOf(s), cache: null, prior: null, panelLate: {} });
    expect(m).not.toBeNull();
    if (!m) return;
    expect(m.panelQuarters).toBe(0);
    expect(m.params.length).toBeGreaterThan(5);
    expect(m.params.every((r) => r.panelMedian === null)).toBe(true);
    expect(m.milestoneRefs.length).toBeGreaterThan(0);   // 两年里至少出过一道年终题
    expect(m.needPrior).toBe(true);
    const html = renderText(RevealView({ m, meta: emptyMetaSave(), status: STATUS, kToday: kardashevToday(s), onBuy: () => {}, buyError: null }));
    expect(html).toContain('情景分布，不是预测');
    expect(html).toContain(REVEAL_DISCLAIMER);
    expect(html).toContain('隐藏参数');
    expect(html).toContain('本机没有这一局的面板记录');
    expect(html).toContain('里程碑时间线');
    expect(html).toContain('预测题');
    expect(html).not.toContain('<table');   // 窄屏不用横向滚动的表
  });

  it('有侧缓存：面板区间、面板答题者、先验答题者都读出来；对不上最终时间线的条目不算', () => {
    const s = revealedState();
    const rk = runKeyOf(s);
    const cache = createPanelCache(memoryStorage());
    // 最终（停更截断后）输入的全长前缀键
    const inp = answerInputAtDay(s, s.day);
    const fr = freezePanelInput(inp.readings, inp.events);
    const keys = readingPrefixKeys(s.seed, fr.readings, fr.events);
    const lastDay = fr.readings[fr.readings.length - 1].day;
    cache.writeResult(rk, s.seed, { asOfDay: lastDay, count: fr.readings.length, key: keys[keys.length - 1], result: FAKE_RESULT });
    cache.writeResult(rk, s.seed, { asOfDay: lastDay + 1, count: fr.readings.length, key: 'stale-key', result: FAKE_RESULT });
    const mq = s.signals.questions.filter((q) => (q.kind ?? 'milestone') === 'milestone');
    expect(mq.length).toBeGreaterThan(0);
    const q0 = mq[0];
    const at = answerInputAtDay(s, q0.askedDay);
    cache.writeAnswer(rk, s.seed, q0.id, { p: 0.42, asOfDay: at.asOfDay, k: at.key, key: q0.key, askedDay: q0.askedDay, deadlineT: q0.deadlineT });
    const prior: Record<string, { p: number; key: string; askedDay: number; deadlineT: number; tag: string }> = {};
    for (const q of mq) prior[q.id] = { p: 0.2, key: q.key, askedDay: q.askedDay, deadlineT: q.deadlineT, tag: priorAnswererTag() };
    cache.writePrior(rk, s.seed, prior);

    const data = cache.read(rk);
    expect(data?.quarters.length).toBe(2);
    const m = buildRevealModel({ s, meta: emptyMetaSave(), runKey: rk, cache: data, prior: null, panelLate: {} });
    if (!m) throw new Error('没有揭晓模型');
    expect(m.panelQuarters).toBe(1);   // stale-key 那条不算
    expect(m.params.some((r) => r.panelMedian === 2)).toBe(true);
    expect(m.panelParamsAsOfDay).toBe(lastDay);
    expect(m.needPrior).toBe(false);
    const r0 = m.milestoneRefs.find((r) => r.q.id === q0.id);
    expect(r0?.panel).toBe(0.42);
    expect(r0?.prior).toBe(0.2);
    expect(r0?.late).toBe(false);
    expect(m.timeline.milestones.some((x) => x.bands.length > 0)).toBe(true);
    const html = renderText(RevealView({ m, meta: emptyMetaSave(), status: STATUS, kToday: kardashevToday(s), onBuy: () => {}, buyError: null }));
    expect(html).toContain('面板一栏是');
    expect(html).toContain('情景分布，不是预测');
    expect(html).toContain('<svg');
  });

  it('失控之后旁观再揭晓：失控那天与揭晓那天各列一份；洞见每局只记一次', () => {
    const store = createGameStore();
    store.loadState(clonePlayed());
    const s = store.state as GameState;
    setEnding(s, 'runaway', '测试。');
    store.dispatch({ type: 'answerDecision', decisionId: (s.events.pending as { id: string }).id, optionId: 'watch' });
    expect(store.advanceDays(30)).toBe(30);
    expect(store.dispatch({ type: 'endRun' }).ok).toBe(true);
    const rk = runKeyOf(s);
    const meta0 = emptyMetaSave();
    const m = buildRevealModel({ s, meta: meta0, runKey: rk, cache: null, prior: {}, panelLate: {} });
    if (!m) throw new Error('没有揭晓模型');
    expect(m.revealDay).toBeGreaterThan(m.runCard.ending.day);
    const html = renderText(RevealView({ m, meta: meta0, status: STATUS, kToday: kardashevToday(s), onBuy: () => {}, buyError: null }));
    expect(html).toContain('失控那天与揭晓那天');

    const sum = summaryForReveal(s, rk, m.calibration);
    if (!sum) throw new Error('没有 RunSummary');
    const once = applyReveal(meta0, sum);
    expect(once.first).toBe(true);
    expect(once.meta.insight.earned).toBe(sum.insight.total);
    expect(once.meta.unlocks.speed64).toBe(true);
    const twice = applyReveal(once.meta, sum);
    expect(twice.first).toBe(false);
    expect(twice.meta).toBe(once.meta);
    // 隐藏参数只经揭晓选择器读
    expect(Object.keys(sum.revealedParams).length).toBeGreaterThan(5);
  });
});

// ---------------------------------------------------------------------------
// 侧缓存与面板同步：不改 GameState
// ---------------------------------------------------------------------------

describe('侧缓存', () => {
  it('同一局有没有侧缓存与面板同步，GameState 的 JSON 逐位相同；侧缓存确实写了季度摘要与面板答题者', async () => {
    const a = createGameStore();
    const b = createGameStore();
    a.newGame(11, { runId: 'r-test-1', runIndex: 1 });
    b.newGame(11, { runId: 'r-test-1', runIndex: 1 });
    const log: { type: string; n: number }[] = [];
    const client = new SignalPanelClient(() => syncWorker(log));
    const cache = createPanelCache(memoryStorage());
    const stop = startPanelSync({ store: b, client, cache });
    for (let i = 0; i < 8; i++) {
      play(a, 100);
      play(b, 100);
      await flush();
      expect(JSON.stringify(b.state)).toBe(JSON.stringify(a.state));
    }
    stop();
    expect(JSON.stringify(b.state)).toBe(JSON.stringify(a.state));
    const data = cache.read(runKeyOf(b.state as GameState));
    expect(data).not.toBeNull();
    expect(data?.quarters.length).toBeGreaterThan(3);
    expect(Object.keys(data?.answers ?? {}).length).toBeGreaterThan(0);
    expect(Object.values(data?.answers ?? {})[0].p).toBe(0.4);
    expect(log.some((x) => x.type === 'answer')).toBe(true);
  });

  it('只保留最近 3 局；版本（MODEL_VERSION、面板算法版本）对不上整份作废', () => {
    const st = memoryStorage();
    const cache = createPanelCache(st);
    for (const rk of ['a', 'b', 'c', 'd']) cache.writeResult(rk, 1, { asOfDay: 1, count: 1, key: 'k', result: FAKE_RESULT });
    expect(cache.runs()).toEqual(['b', 'c', 'd']);
    expect(cache.read('a')).toBeNull();
    const raw = JSON.parse(st.getItem(`${PANEL_CACHE_PREFIX}d`) ?? 'null') as { v: string };
    expect(raw.v).toBe(panelCacheVersion());
    expect(raw.v).toContain(MODEL_VERSION);
    expect(raw.v).toContain(PANEL_ALGO_VERSION);
    st.setItem(`${PANEL_CACHE_PREFIX}d`, JSON.stringify({ ...raw, v: 'old' }));
    expect(cache.read('d')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 校准只认第一次作答
// ---------------------------------------------------------------------------

describe('firstAnswers', () => {
  it('纯函数：第二次作答（含第一次选了不作答）不覆盖', () => {
    let m = emptyMetaSave();
    m = withFirstAnswer(m, 'r1', 'q1', 0.2);
    const same = withFirstAnswer(m, 'r1', 'q1', 0.9);
    expect(same).toBe(m);
    m = withFirstAnswer(m, 'r1', 'q2', null);
    expect(withFirstAnswer(m, 'r1', 'q2', 0.7).firstAnswers.r1.q2).toBeNull();
    expect(m.firstAnswers.r1).toEqual({ q1: 0.2, q2: null });
  });

  it('经仓库派发：读档后重答不改跨局存档里的第一次作答，校准用第一次的', () => {
    const ms = createMetaSession(memoryStorage());
    const store = createGameStore({ onForecastAnswer: (s, qid, p) => ms.recordFirstAnswer(runKeyOf(s), questionIdentity(s.signals.questions.find((q) => q.id === qid) as ForecastQuestion), p) });
    store.newGame(11, { runId: 'r-fa', runIndex: 1 });
    // 推进到第一道预测题（其他决策选默认）
    let saved: GameState | null = null;
    for (let guard = 0; guard < 10_000 && saved === null; guard++) {
      const s = store.state as GameState;
      const d = s.events.pending;
      if (d === null) { store.advanceDays(400); continue; }
      if (d.kind === 'forecastQuestion') { saved = structuredClone(s); break; }
      store.dispatch({ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
    }
    if (saved === null) throw new Error('没有等到预测题');
    // 其他决策没有写 firstAnswers
    expect(ms.get().firstAnswers['r-fa']).toBeUndefined();
    const d = (store.state as GameState).events.pending as { id: string };
    expect(store.dispatch({ type: 'answerForecast', decisionId: d.id, probability: 0.2 }).ok).toBe(true);
    const fa = ms.get().firstAnswers['r-fa'];
    const ident = Object.keys(fa)[0];
    const qid = (store.state as GameState).signals.questions.find((q) => questionIdentity(q) === ident)?.id as string;
    expect(fa[ident]).toBe(0.2);
    // 读档（回到答题之前），这次答 0.9
    store.loadState(saved);
    const d2 = (store.state as GameState).events.pending as { id: string };
    expect(store.dispatch({ type: 'answerForecast', decisionId: d2.id, probability: 0.9 }).ok).toBe(true);
    expect(ms.get().firstAnswers['r-fa'][ident]).toBe(0.2);
    const s = store.state as GameState;
    expect(s.signals.questions.find((q) => q.id === qid)?.p).toBe(0.9);
    expect(answersForCalibration(ms.get(), 'r-fa', s.signals.questions)[qid]).toBe(0.2);
  });
});

// ---------------------------------------------------------------------------
// 面板停更、面板答题者、先验答题者
// ---------------------------------------------------------------------------

function reading(day: number, week: number): SignalReading {
  return { day, t: 2027 + week / 52, values: { horizonHours: 1 } as SignalReading['values'], logSd: { horizonHours: 0.1 } as SignalReading['logSd'] };
}

describe('面板停更', () => {
  it('追的里程碑与 signalPanel 一致；三个都公开后截断在最晚那一周，之后不再算', () => {
    expect([...PANEL_TRACKED_MILESTONES]).toEqual([...PANEL_MILESTONES]);
    const evs: PublicWorldEvent[] = [{ kind: 'AR', week: 26 }, { kind: 'AGI', week: 39 }];
    const rs = [1, 2, 3, 4, 5, 6].map((q) => reading(91 * q, 13 * q));
    expect(panelFreezeWeek(evs)).toBeNull();
    expect(freezePanelInput(rs, evs).readings).toBe(rs);
    const all: PublicWorldEvent[] = [...evs, { kind: 'COG50', week: 40 }];
    const fr = freezePanelInput(rs, all);
    expect(fr.frozenWeek).toBe(40);
    expect(fr.readings.length).toBe(3);   // 第 13、26、39 周

    const log: { type: string; n: number }[] = [];
    const client = new SignalPanelClient(() => syncWorker(log));
    client.update(3, rs.slice(0, 2), evs);
    expect(client.getSnapshot().frozenWeek).toBeNull();
    expect(panelFrozenNote(client.getSnapshot())).toBeNull();
    client.update(3, rs, all);
    expect(log[log.length - 1]).toEqual({ type: 'posterior', n: 3 });
    const snap = client.getSnapshot();
    expect(snap.frozenWeek).toBe(40);
    expect(snap.wantedCount).toBe(3);
    expect(snap.busy).toBe(false);
    expect(panelFrozenNote(snap)).toContain('停止更新');
    const n = log.length;
    client.update(3, [...rs, reading(91 * 7, 91)], all);   // 新季度：停更后不再算
    expect(log.length).toBe(n);
  });
});

describe('面板答题者', () => {
  it('Worker 核心：answer 消息经 postAnswer 回答；没有答题函数时回 error', () => {
    const out: SignalFromWorker[] = [];
    const ans: SignalAnswerFromWorker[] = [];
    const core = createSignalWorkerCore((m) => out.push(m), () => FAKE_RESULT, () => 0, () => ({ p: 0.25, coverage: 0.8 }), (m) => ans.push(m));
    core({ type: 'answer', id: 7, seed: 1, readings: [], events: null, key: 'AR', askedDay: 363, deadlineT: 2030 });
    expect(ans).toEqual([{ type: 'answer', id: 7, p: 0.25, coverage: 0.8 }]);
    const bare = createSignalWorkerCore((m) => out.push(m), () => FAKE_RESULT, () => 0);
    bare({ type: 'answer', id: 8, seed: 1, readings: [], events: null, key: 'AR', askedDay: 363, deadlineT: 2030 });
    expect(out[out.length - 1]).toMatchObject({ type: 'error', id: 8 });
  });

  it('按粒子权重数“截止前发生 / 出题时还没发生”', () => {
    const p = createInitialState(1, { worldLine: 'reference' }).world.params;
    const at = milestoneTimeOnLine(p, 'AR', 2200, null);
    expect(at).not.toBeNull();
    const post = () => ({ params: [p, p], weights: [1, 3] });
    const yes = panelMilestoneAnswer(1, [], null, { key: 'AR', askedDay: 0, deadlineT: Math.ceil(at as number) }, post);
    expect(yes).toEqual({ p: 1, coverage: 1 });
    const no = panelMilestoneAnswer(1, [], null, { key: 'AR', askedDay: 0, deadlineT: Math.floor(at as number) - 1 }, post);
    expect(no.p).toBe(0);
    // 出题时已经发生：分母为 0，不评
    const late = panelMilestoneAnswer(1, [], null, { key: 'AR', askedDay: Math.ceil(((at as number) - 2027 + 1) * 364), deadlineT: 2200 }, post);
    expect(late.p).toBeNull();
  });
});

describe('先验答题者', () => {
  it('P(截止前 | 出题时还没发生)：早于出题的线不计入分母，NaN = 没发生', () => {
    expect(priorMilestoneP([NaN, 2026.5, 2028, 2031], { askedDay: 0, deadlineT: 2030 })).toBeCloseTo(1 / 3, 12);
    expect(priorMilestoneP([2026.5], { askedDay: 0, deadlineT: 2030 })).toBeNull();
  });

  it('在推演 Worker 池里算，同一组条数与种子结果相同', async () => {
    const qs = [{ id: 'q1', key: 'AR', askedDay: 363, deadlineT: 2035 }, { id: 'q2', key: 'AGI', askedDay: 727, deadlineT: 2040 }];
    const run = async () => {
      const pool = new ForecastPool({ simWorkers: 1, create: createInlineWorker });
      try { return await computePriorRefs(qs, pool, { runs: 40, seed: 3 }); } finally { pool.dispose(); }
    };
    const r1 = await run();
    const r2 = await run();
    expect(r1).toEqual(r2);
    for (const q of qs) {
      const v = r1[q.id];
      expect(v === null || (v >= 0 && v <= 1)).toBe(true);
    }
    expect(sampleEnsemble(40, 3).length).toBe(40);
  }, 60_000);
});
