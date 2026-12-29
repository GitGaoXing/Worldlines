// revealModel.ts — 揭晓页的数据（M5 设计第 11、12 节）：把 sim/meta 的揭晓选择器、侧缓存（wl.panel.<局>）、跨局存档的第一次作答、
// 先验答题者与面板答题者的概率拼成一份展示用的模型。纯函数：不碰 localStorage、不开 Worker（那些在 RevealPage.tsx）。
//
// 隐藏量只经 sim/meta 的揭晓选择器读（它们先查 revealAllowed）。侧缓存只认与这一局最终输入时间线指纹相同的条目
// （读档回滚走出的废弃时间线不算）；没有侧缓存时面板那几栏空着，答过的年终题由 RevealPage 补算“答题那几个时点”。

import {
  calibrationSummary, revealCycleSection, revealParamTable, revealQuestionTable, revealRunCard, revealTimeline,
  type CalibrationRef, type CalibrationSummary, type InsightBreakdown, type MetaSave, type RevealCycleSection, type RevealParamRow,
  type RevealQuestionRow, type RevealRunCard, type RevealTimeline,
} from '../../sim/meta';
import { dayToYear } from '../../sim/calendar';
import { questionKind, type ForecastQuestion } from '../../sim/signals';
import { signalPanelInput } from '../../sim/selectors';
import type { GameState } from '../../sim/state';
import { readingPrefixKeys } from '../game/signalWorkerCore';
import {
  panelBandsForReveal, panelParamsForReveal, validQuarters, type PanelCacheData, type PriorAnswerEntry,
} from '../meta/panelCache';
import { freezePanelInput } from '../meta/panelFreeze';
import { answerInputAtDay } from '../meta/panelSync';
import { answersForCalibration, revealedSummary, summaryForReveal } from '../meta/runMeta';
import { priorAnswererTag } from '../forecast/priorAnswerer';
import { t as tr } from '../i18n/lang';

/** 揭晓页顶上的声明（CLAUDE.md 硬规则 6）。 */
export const REVEAL_DISCLAIMER = '这是游戏里一条抽出来的世界线：推演给的是情景分布，不是预测，也不构成任何投资建议。';
export const REVEAL_DISCLAIMER_EN = 'This is one world line drawn inside the game. The projection gives a scenario distribution, not a forecast, and is not investment advice.';

/** 比较截止时刻的容差（小数年）。 */
const T_EPS = 1e-9;

export interface RevealInputs {
  s: GameState;
  meta: MetaSave;
  runKey: string;
  /** 侧缓存（没有为 null）。 */
  cache: PanelCacheData | null;
  /** 揭晓时算出的先验答题者概率（qid → p；还没算出为 null）。侧缓存里有同一来源的就用侧缓存的。 */
  prior: Readonly<Record<string, number | null>> | null;
  /** 揭晓时补算的面板答题者概率（qid → p）。 */
  panelLate: Readonly<Record<string, number | null>>;
}

/** 一道年终里程碑题在揭晓页的参照状态。 */
export interface MilestoneRefState {
  q: ForecastQuestion;
  /** 玩家第一次作答了没有（没作答的不补算面板）。 */
  answered: boolean;
  prior: number | null | undefined;
  /** 面板答题者：侧缓存里开题当时算的、或揭晓时补算的；undefined = 还没有。 */
  panel: number | null | undefined;
  /** 面板概率是揭晓时补算的。 */
  late: boolean;
  /** 出题那天的面板输入的前缀键与数据截止日（补算与核对侧缓存用）。 */
  inputKey: string;
  asOfDay: number;
}

export interface RevealModel {
  disclaimer: string;
  runKey: string;
  runCard: RevealRunCard;
  /** 揭晓那天（失控时与失控那天对照）。 */
  revealDay: number;
  calibration: CalibrationSummary;
  /** 洞见：已经记进跨局存档的用记下的；还没记的按现在的参照预估。 */
  insight: InsightBreakdown;
  insightRecorded: boolean;
  params: RevealParamRow[];
  /** 面板参数区间的数据截止日（侧缓存最后一条带参数的摘要；没有为 null）与情景开关起作用的概率。 */
  panelParamsAsOfDay: number | null;
  panelSwitches: Record<string, number>;
  timeline: RevealTimeline;
  cycle: RevealCycleSection | null;
  questions: RevealQuestionRow[];
  milestoneRefs: MilestoneRefState[];
  /** 侧缓存里与最终时间线对得上的季度摘要条数（0 = 没有侧缓存可用）。 */
  panelQuarters: number;
  /** 还缺先验答题者概率的年终题（RevealPage 去算）。 */
  needPrior: boolean;
  /** 还缺面板概率、玩家答过的年终题（RevealPage 逐题补算）。 */
  needPanel: MilestoneRefState[];
}

/** 侧缓存里与这道题对得上的面板概率（题目几项相同、出题那天的输入前缀键相同）。 */
function cachedPanel(cache: PanelCacheData | null, q: ForecastQuestion, inputKey: string): { p: number | null; late: boolean } | undefined {
  const e = cache?.answers[q.id];
  if (e === undefined || e.key !== q.key || e.askedDay !== q.askedDay || Math.abs(e.deadlineT - q.deadlineT) > T_EPS || e.k !== inputKey) return undefined;
  return { p: e.p, late: e.late === true };
}

/** 侧缓存里与这道题对得上的先验概率（同一个先验答题者来源）。 */
function cachedPrior(cache: PanelCacheData | null, q: ForecastQuestion): number | null | undefined {
  const e: PriorAnswerEntry | undefined = cache?.prior[q.id];
  if (e === undefined || e.tag !== priorAnswererTag() || e.key !== q.key || e.askedDay !== q.askedDay || Math.abs(e.deadlineT - q.deadlineT) > T_EPS) return undefined;
  return e.p;
}

/** 揭晓页的全部数据。没有结局（不许读隐藏量）返回 null。 */
export function buildRevealModel(inp: RevealInputs): RevealModel | null {
  const { s, meta, runKey, cache } = inp;
  const runCard = revealRunCard(s);
  const params = revealParamTable(s);
  const cycleOk = runCard !== null;
  if (runCard === null || params === null) return null;

  // 侧缓存：只认最终（停更截断后）输入时间线上的条目
  const final = signalPanelInput(s);
  const fr = freezePanelInput(final.readings, final.events);
  const validKeys = new Set(readingPrefixKeys(s.seed, fr.readings, fr.events));
  const quarters = validQuarters(cache, validKeys);
  const pp = panelParamsForReveal(quarters);
  const bands = panelBandsForReveal(quarters, dayToYear);

  // 第一次作答（跨局存档）与年终里程碑题的两个参照答题者
  const answers = answersForCalibration(meta, runKey, s.signals.questions);
  const refs: Record<string, CalibrationRef> = {};
  const milestoneRefs: MilestoneRefState[] = [];
  for (const q of s.signals.questions) {
    if (questionKind(q) !== 'milestone') continue;
    const at = answerInputAtDay(s, q.askedDay);
    const c = cachedPanel(cache, q, at.key);
    const late = q.id in inp.panelLate;
    const panel = c !== undefined ? c.p : late ? inp.panelLate[q.id] : undefined;
    const prior = inp.prior !== null && q.id in inp.prior ? inp.prior[q.id] : cachedPrior(cache, q);
    milestoneRefs.push({ q, answered: q.id in answers, prior, panel, late: c !== undefined ? c.late : late, inputKey: at.key, asOfDay: at.asOfDay });
    const ref: CalibrationRef = {};
    if (typeof prior === 'number') ref.prior = prior;
    if (typeof panel === 'number') ref.panel = panel;
    refs[q.id] = ref;
  }

  const calibration = calibrationSummary(s.signals.questions, answers, refs);
  const recorded = revealedSummary(meta, runKey);
  const preview = summaryForReveal(s, runKey, calibration);
  const insight = recorded?.insight ?? preview?.insight ?? { phase: 0, ending: 0, calib: 0, total: 0 };

  const tl = revealTimeline(s, bands) as RevealTimeline;
  // 时间线上的点用第一次作答（与校准一致）
  const timeline: RevealTimeline = { ...tl, answers: tl.answers.map((a) => ({ ...a, p: answers[a.id] ?? null })) };

  return {
    disclaimer: REVEAL_DISCLAIMER, runKey, runCard, revealDay: s.day, calibration, insight, insightRecorded: recorded !== null,
    params: revealParamTable(s, pp?.params) ?? params,
    panelParamsAsOfDay: pp?.asOfDay ?? null, panelSwitches: pp?.switches ?? {},
    timeline, cycle: cycleOk ? revealCycleSection(s) : null,
    questions: revealQuestionTable(s, answers, refs) ?? [],
    milestoneRefs, panelQuarters: quarters.length,
    needPrior: milestoneRefs.some((m) => m.prior === undefined),
    needPanel: milestoneRefs.filter((m) => m.answered && m.q.resolved && m.panel === undefined),
  };
}
