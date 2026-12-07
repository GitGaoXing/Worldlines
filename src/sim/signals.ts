// signals.ts — 信号读数与年终预测题（PLAN「信号与推断」「UI/UX · 信号面板」「承诺与预测题」）。M3 实现包 B。
//
// 【所有权】切片 state.signals。只有本文件改写它。
// 读：world.reading（真值：horizonHours、researchSpeedup、aiPowerGW、aCog、robotProductionPerYear）、world.state.ms（预测题结算）、
//     compute.spotBaseUsdPerWYear(s)（算力租金的真值）、oversight.neuralinkLevel（2 级起噪声减半）、techEffect(s, 'signalNoise')。
//     噪声的现实大小在 data/observations.ts 的 SIGNAL_NOISE（不在 balance）。
// 写：state.signals；开决策只通过 events.openDecision（'forecastQuestion'）；日志 events.logEvent（kind 'signals'）。
// 随机流：'signals'（读数噪声；地基之前就已存在、从未被抽过，所以开始抽它不会让别的流错位）。
//
// 【读数】（tick 顺序 12b：每周世界层步进之后；季度边界那天 world.reading 正好是第 13q 周的读数，t = 2027 + q/4）
// - 每个季度边界（calendar.isQuarterStart，含第 0 天）记下这一刻的真值 prevTrue（隐藏，UI 不读）。
// - 第 q ≥ 1 个季度边界、且 prevTrue 正好是上一季度时，生成一组 SignalReading（makeSignalReading）：
//     每种信号 读数 = 真值 × exp(sd · z)，z = random.gaussian(s.rng, 'signals')，按 SIGNAL_KINDS 的顺序抽（顺序固定）；
//     sd = SIGNAL_NOISE[k].logSd × techEffect('signalNoise') × NEURALINK_SIGNAL_NOISE_FACTOR[neuralinkLevel]，记进读数（似然用）。
//   真值（trueSignalValues，与 forecast/calibrate.ts 的可观测量共用换算函数，信号面板的似然才对得上）：
//     时间跨度、研发提速、AI 用电取当下的值；
//     翻倍天数 = 上一季度到这一季度的时间跨度翻倍时间（doublingDaysFromLog10），没涨或慢过 SIGNAL_DOUBLING_DAYS_CAP 时记上限
//       （存档不能有 ±Infinity；信号面板对候选世界线用同一个上限）；
//     AI 服务收入 = aCog × LAB_REVENUE_PER_COG_SHARE（calibrate 的 labRevenueUSDPerYear 同一代理）；
//     机器人出货量 = 这一季度的平均年产量（两端年产量的对数平均，windowMeanRate）；
//     算力租金 = compute.spotBaseUsdPerWYear（游戏层的量，只显示，不进信号面板的似然）。
//   所以读数窗口永远是刚过去的那个季度：信号面板据此给翻倍天数和出货量补 tStart = t − 1/4。
//   旧存档迁移进来时 prevTrue 为 null：迁移后的第一个季度边界只记真值、不出读数，下一个季度起照常。
//   读数追加到 readings，超过 SIGNAL_LOG_CAP 丢最旧的。读数不记日志（界面直接读 readings；也免得迁移前后的日志对不上）。
// - 年终预测题：每个日历年最后一天（calendar.isYearStart(s.day + 1)）从模板表（FORECAST_TEMPLATES）里挑一道开 'forecastQuestion'
//     决策：只挑世界层还没发生、也没有未揭晓的题在问的里程碑，按表的顺序从上一道题之后轮着挑；截止 = 出题那年之后
//     FORECAST_HORIZON_YEARS 年的年底。玩家用 answerForecast 行动填概率（resolveForecastAnswer），或选默认选项 'skip'（不作答，不计分）。
//     结算（每天检查）：里程碑在截止前发生 → 当天揭晓为“发生”；世界时间到了截止还没发生 → 揭晓为“没发生”。
//     揭晓时写 resolved / outcome / resolvedDay，作答过的再写 brier = (p − 结果)²（校准分在 M5 由这些 Brier 分数算）。
// 【后验不进状态】隐藏参数的可信区间是 (种子, readings) 的纯函数，在 src/forecast/signalPanel.ts，不在这里算、不存进存档。
// 【M5 地基（F5）】（设计 5.4、13.3；调度方 Q-12）
// - 按种噪声倍数：makeSignalReading 的 noiseMult 可以是一个数或按种的表；stepSignals 传 signalNoiseMultipliers(s)
//   = signalNoiseMultiplier(s)（科技 × Neuralink）× meta.instrumentNoiseFactor(s, 种)（仪器，E5；地基恒为 1）。每种信号照样抽一个高斯，
//   随机数消耗不变；倍数全为 1 时读数逐位不变。
// - 题目的 kind（'milestone' 年终里程碑题 / 'cycle' 复制题 / 'param' 参数题；旧存档没有这个字段，按 'milestone' 读）、refP（模拟能算的
//   参照概率：先验、开题时的公开后验）与 meta（复制题的舰队、轮次、天数门槛；参数题的年数门槛）。年终题的挑选、结算只看 milestone 题。
// - 复制题与参数题的接口（D5c 已实现，见下面「M5：复制题与参数题」一节）：askCycleQuestion（replication.startCycle 开轮时调，返回题目 id 或 null）、
//   settleCycleQuestion（replication.finishCycle 结束时调）、maybeAskParamQuestion（finishCycle 之后调；第 3、8 轮结束开参数题）。
//   参照概率用 replication 的纯函数（cyclePredictiveP、paramPosteriorP；先验 = priorGrid()）。参数题揭晓时结算（meta.ts 的 D5 段）。
// 【不许碰】别的切片；SIGNAL_KINDS 的成员和顺序（改要同步 observations.SIGNAL_NOISE、signalPanel.ts，并先和调度方商量）。

import {
  CYCLE_Q_RATIOS, DAYS_PER_YEAR, FORECAST_HORIZON_YEARS, FORECAST_MIN_GAP_MINUTES, FORECAST_QUESTION_CAP, NEURALINK_SIGNAL_NOISE_FACTOR,
  PARAM_Q_AFTER_CYCLES, PARAM_Q_X_CHOICES_YEARS, PARAM_Q_X_FIRST_YEARS, SIGNAL_DOUBLING_DAYS_CAP, SIGNAL_INTERVAL_DAYS, SIGNAL_LOG_CAP,
} from '../data/balance';
import { SIGNAL_NOISE } from '../data/observations';
import { T0 } from '../data/priors';
import { doublingDaysFromLog10, labRevenueFromCogShare, windowMeanRate } from '../forecast/calibrate';
import { dayToYear, isQuarterStart, isYearStart, yearIndex } from './calendar';
import { spotBaseUsdPerWYear } from './compute';
import { logEvent, openDecision } from './events';
import { neuralinkLevel } from './oversight';
import { instrumentNoiseFactor } from './meta';
import { gaussian, type RngStreams } from './random';
import { techEffect } from './tech';
import { daysForMinutes } from './pacing';
import { cyclePredictiveP, cycleQuestionThresholdDays, paramPosteriorP, paramPriorP, priorGrid, replicationGrid } from './replication';
import type { ActionResult } from './actions';
import type { Decision, DecisionDraft } from './events';
import type { GameState, InitContext } from './state';
import type { MilestoneKey } from './world';
import type { CycleObs, CycleRun, FleetId } from './replication';

/** 信号的种类（顺序即抽样顺序和界面顺序）。 */
export const SIGNAL_KINDS = [
  'horizonHours', 'horizonDoublingDays', 'researchSpeedup', 'aiServiceRevenue', 'aiPowerGW', 'computeRentUsdPerWYear', 'robotShipmentsPerYear',
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export const SIGNAL_LABELS: Readonly<Record<SignalKind, { label: string; unit: string }>> = {
  horizonHours: { label: '前沿时间跨度', unit: '小时' },
  horizonDoublingDays: { label: '时间跨度翻倍天数', unit: '天' },
  researchSpeedup: { label: '实验室研发提速', unit: '倍' },
  aiServiceRevenue: { label: 'AI 服务收入', unit: '美元/年' },
  aiPowerGW: { label: '全球 AI 用电', unit: 'GW' },
  computeRentUsdPerWYear: { label: '算力租金', unit: '美元/W/年' },
  robotShipmentsPerYear: { label: '通用机器人出货量', unit: '台/年' },
};

/** 读数间隔，小数年（一个季度；翻倍天数和出货量的窗口长度）。 */
export const SIGNAL_INTERVAL_YEARS = SIGNAL_INTERVAL_DAYS / DAYS_PER_YEAR;

/** 一组季度读数（带噪声；真值不存）。 */
export interface SignalReading {
  /** 读数的游戏日与小数年。 */
  day: number;
  t: number;
  /** 各信号的读数。翻倍天数与出货量是刚过去那个季度（[t − SIGNAL_INTERVAL_YEARS, t]）的窗口值。 */
  values: Record<SignalKind, number>;
  /** 生成这组读数时各信号用的对数标准差（似然用；Neuralink 升级、科技会让后来的读数更准）。 */
  logSd: Record<SignalKind, number>;
}

/** 题型（M5）：年终里程碑题 / 复制题（下一轮会不会在 X 天内完成）/ 参数题（T 是否短于 X 年，揭晓时结算）。 */
export type ForecastQuestionKind = 'milestone' | 'cycle' | 'param';

/** 题目的参照概率（M5；只存模拟能算的纯函数结果，开题时写定）：先验答题者、开题时公开后验（面板）答题者的概率。 */
export interface ForecastRefP {
  prior?: number;
  panel?: number;
}

/** 复制题、参数题的配置（开题时锁定）。 */
export type ForecastQuestionMeta =
  | { fleet: FleetId; n: number; thresholdDays: number }
  | { thresholdYears: number };

/** 一道预测题（M3 的年终题；M5 起还有复制题、参数题，见 kind）。 */
export interface ForecastQuestion {
  /** 'q1'、'q2'…… */
  id: string;
  /** 题型；没有这个字段（M3、M4 的存档与年终题）= 'milestone'。读用 questionKind。 */
  kind?: ForecastQuestionKind;
  /** 模板键（年终题：FORECAST_TEMPLATES 的键，即世界层里程碑的键；复制题、参数题由 D5 定，例如 'cycle:belt:3'）。 */
  key: string;
  /** 题目（中文）。 */
  text: string;
  /** 出题的游戏日。 */
  askedDay: number;
  /** 结算时刻，小数年。 */
  deadlineT: number;
  /** 对应的决策 id（还没开决策为 null）。 */
  decisionId: string | null;
  /** 玩家填的概率（0–1）；没答或选了不作答为 null。 */
  p: number | null;
  resolved: boolean;
  /** 结果（事件是否在 deadlineT 前发生）；未结算为 null。 */
  outcome: boolean | null;
  resolvedDay: number | null;
  /** Brier 分数 (p − 结果)²，揭晓时写入；没作答或未揭晓时没有这个字段。M5 用它算校准分。 */
  brier?: number;
  /** （M5）参照概率；年终题没有。 */
  refP?: ForecastRefP;
  /** （M5）复制题、参数题的配置；年终题没有。 */
  meta?: ForecastQuestionMeta;
}

/** 题型（缺省 'milestone'）。 */
export function questionKind(q: Readonly<ForecastQuestion>): ForecastQuestionKind {
  return q.kind ?? 'milestone';
}

/** 上一季度边界的真值（隐藏）。 */
export interface SignalPrevTrue {
  t: number;
  horizonHours: number;
  robotProductionPerYear: number;
}

export interface SignalsState {
  /** 季度读数，最旧的在前，最多 SIGNAL_LOG_CAP 组。 */
  readings: SignalReading[];
  /** 【隐藏】上一季度边界的真值（算翻倍天数和季度出货量用）；第一个季度边界之前为 null。UI 不得读取。 */
  prevTrue: SignalPrevTrue | null;
  questions: ForecastQuestion[];
  nextQuestionId: number;
}

export function initSignals(_ctx: InitContext): SignalsState {
  return { readings: [], prevTrue: null, questions: [], nextQuestionId: 1 };
}

// ============================================================================
// 读数的生成（纯函数；信号面板的覆盖率检验用同一套函数造“真”世界线的读数）
// ============================================================================

/** 某一时刻的真值（无噪声）。 */
export interface SignalTruth {
  t: number;
  horizonHours: number;
  researchSpeedup: number;
  aiPowerGW: number;
  /** 认知工作已替代份额（收入代理的输入）。 */
  aCog: number;
  robotProductionPerYear: number;
  computeRentUsdPerWYear: number;
}

/** 游戏当下的真值（world.reading 与现货租金）。 */
export function signalTruthNow(s: GameState): SignalTruth {
  const r = s.world.reading;
  return {
    t: r.t, horizonHours: r.horizonHours, researchSpeedup: r.researchSpeedup, aiPowerGW: r.aiPowerGW, aCog: r.aCog,
    robotProductionPerYear: r.robotProductionPerYear, computeRentUsdPerWYear: spotBaseUsdPerWYear(s),
  };
}

/** 季度翻倍天数的真值：窗口两端的时间跨度 → 翻倍天数，封顶 SIGNAL_DOUBLING_DAYS_CAP（没涨也记上限）。信号面板用同一个函数。 */
export function cappedDoublingDays(hStart: number, hEnd: number, years: number): number {
  const d = doublingDaysFromLog10(Math.log10(hStart), Math.log10(hEnd), years);
  return d < SIGNAL_DOUBLING_DAYS_CAP ? d : SIGNAL_DOUBLING_DAYS_CAP;
}

/** 一组读数的真值：当下的真值 cur，加上上一季度边界的真值 prev（窗口类信号用）。 */
export function trueSignalValues(cur: SignalTruth, prev: SignalPrevTrue): Record<SignalKind, number> {
  return {
    horizonHours: cur.horizonHours,
    horizonDoublingDays: cappedDoublingDays(prev.horizonHours, cur.horizonHours, cur.t - prev.t),
    researchSpeedup: cur.researchSpeedup,
    aiServiceRevenue: labRevenueFromCogShare(cur.aCog),
    aiPowerGW: cur.aiPowerGW,
    computeRentUsdPerWYear: cur.computeRentUsdPerWYear,
    robotShipmentsPerYear: windowMeanRate(prev.robotProductionPerYear, cur.robotProductionPerYear),
  };
}

/** 现在的噪声倍数：科技（evals 等）× Neuralink 等级（各种信号共用的部分）。 */
export function signalNoiseMultiplier(s: GameState): number {
  return techEffect(s, 'signalNoise') * (NEURALINK_SIGNAL_NOISE_FACTOR[neuralinkLevel(s)] ?? 1);
}

/** （M5）按种的噪声倍数：signalNoiseMultiplier(s) × 仪器的倍数（meta.instrumentNoiseFactor，E5；地基恒为 1，逐位等于共用的倍数）。 */
export function signalNoiseMultipliers(s: GameState): Record<SignalKind, number> {
  const base = signalNoiseMultiplier(s);
  const out = {} as Record<SignalKind, number>;
  for (const k of SIGNAL_KINDS) out[k] = base * instrumentNoiseFactor(s, k);
  return out;
}

/**
 * 给真值加噪声，得到一组读数：按 SIGNAL_KINDS 的顺序各抽一个 'signals' 流的标准正态。noiseMult 是各种共用的倍数，或按种的表（M5）。
 * 真值不是有限正数时（不应发生）读数记 0，信号面板会跳过它，存档里也不会出现 NaN/±Infinity。
 */
export function makeSignalReading(
  streams: RngStreams, day: number, t: number, truth: Readonly<Record<SignalKind, number>>, noiseMult: number | Readonly<Record<SignalKind, number>>,
): SignalReading {
  const values = {} as Record<SignalKind, number>;
  const logSd = {} as Record<SignalKind, number>;
  for (const k of SIGNAL_KINDS) {
    const sd = SIGNAL_NOISE[k].logSd * (typeof noiseMult === 'number' ? noiseMult : noiseMult[k]);
    const z = gaussian(streams, 'signals');
    const v = truth[k] * Math.exp(sd * z);
    values[k] = Number.isFinite(v) && v > 0 ? v : 0;
    logSd[k] = sd;
  }
  return { day, t, values, logSd };
}

// ============================================================================
// 年终预测题的模板
// ============================================================================

/** 预测题的模板：键是世界层里程碑，事件 = 该里程碑在截止前发生。表的顺序就是轮流出题的顺序。 */
export const FORECAST_TEMPLATES: readonly { key: MilestoneKey; text: (year: number) => string }[] = [
  { key: 'AR', text: (y) => `研发自动化（AI 开始主导 AI 研究）会不会在 ${y} 年底前到来？` },
  { key: 'ROUTINE50', text: (y) => `远程常规认知工作（写代码、文书、客服这类）会不会在 ${y} 年底前过半由 AI 完成？` },
  { key: 'P1TW', text: (y) => `全球 AI 用电会不会在 ${y} 年底前达到 1 TW？` },
  { key: 'AGI', text: (y) => `前沿 AI 会不会在 ${y} 年底前达到通用人工智能（AGI）？` },
  { key: 'COG50', text: (y) => `认知类工作会不会在 ${y} 年底前过半由 AI 完成？` },
  { key: 'GWP10', text: (y) => `世界产出的年增速会不会在 ${y} 年底前超过 10%？` },
  { key: 'ROB', text: (y) => `AI 能力会不会在 ${y} 年底前跨过通用机器人的门槛？` },
  { key: 'ROBOT1B', text: (y) => `全球通用机器人存量会不会在 ${y} 年底前达到 10 亿台？` },
  { key: 'ASI', text: (y) => `前沿 AI 会不会在 ${y} 年底前达到超级智能（ASI）？` },
  { key: 'COG90', text: (y) => `认知类工作会不会在 ${y} 年底前九成由 AI 完成？` },
  { key: 'PHYS50', text: (y) => `体力类工作会不会在 ${y} 年底前过半由机器完成？` },
  { key: 'GWP30', text: (y) => `世界产出的年增速会不会在 ${y} 年底前超过 30%？` },
];

/** 结算的时间容差（小数年；世界时间是 T0 + k/52，截止时刻是整年）。 */
const T_EPS = 1e-9;

/** 最近一道年终题（milestone）的模板键；没有为 null。 */
function lastMilestoneKey(s: GameState): string | null {
  const qs = s.signals.questions;
  for (let i = qs.length - 1; i >= 0; i--) if (questionKind(qs[i]) === 'milestone') return qs[i].key;
  return null;
}

/** 挑下一道题的模板：从上一道年终题的模板之后按表的顺序轮，跳过已发生的和正在问的。都不合适时返回 null。 */
function pickTemplate(s: GameState): (typeof FORECAST_TEMPLATES)[number] | null {
  const sg = s.signals, ms = s.world.state.ms;
  const last = lastMilestoneKey(s);
  const n = FORECAST_TEMPLATES.length;
  const start = last === null ? 0 : FORECAST_TEMPLATES.findIndex((x) => x.key === last) + 1;
  for (let i = 0; i < n; i++) {
    const tpl = FORECAST_TEMPLATES[(start + i) % n];
    if (ms[tpl.key] !== undefined) continue;
    if (sg.questions.some((q) => !q.resolved && questionKind(q) === 'milestone' && q.key === tpl.key)) continue;
    return tpl;
  }
  return null;
}

/** 年末出题：开一道 'forecastQuestion' 决策。 */
function askForecastQuestion(s: GameState): void {
  if (s.run.mode === 'spectator') return;   // （M5，D5c）旁观模式没有玩家作答：不开年终题（开了决策会挡住时间）
  const tpl = pickTemplate(s);
  if (!tpl) return;
  const sg = s.signals;
  const year = T0 + yearIndex(s.day) + FORECAST_HORIZON_YEARS;   // 题目里的“YYYY 年底”
  const q: ForecastQuestion = {
    id: `q${sg.nextQuestionId++}`, key: tpl.key, text: tpl.text(year), askedDay: s.day, deadlineT: year + 1,
    decisionId: null, p: null, resolved: false, outcome: null, resolvedDay: null,
  };
  pushQuestion(s, q);
  q.decisionId = openDecision(s, makeForecastDecision(s, q));
}

/** 记一道题（超过 FORECAST_QUESTION_CAP 时丢最旧的已揭晓的题，没有已揭晓的丢最旧的）。 */
function pushQuestion(s: GameState, q: ForecastQuestion): void {
  const qs = s.signals.questions;
  qs.push(q);
  if (qs.length > FORECAST_QUESTION_CAP) {
    const i = qs.findIndex((x) => x.resolved);
    qs.splice(i >= 0 ? i : 0, 1);
  }
}

/** 揭晓到期或已发生的年终题（复制题、参数题另有结算，见文件头）。 */
function settleQuestions(s: GameState): void {
  const t = s.world.reading.t, ms = s.world.state.ms;
  for (const q of s.signals.questions) {
    if (q.resolved || questionKind(q) !== 'milestone') continue;
    const at = ms[q.key as MilestoneKey];
    let outcome: boolean;
    if (at !== undefined && at <= q.deadlineT + T_EPS) outcome = true;
    else if (t >= q.deadlineT - T_EPS) outcome = false;
    else continue;
    q.resolved = true;
    q.outcome = outcome;
    q.resolvedDay = s.day;
    const verdict = outcome ? '发生了' : '没有发生';
    if (q.p !== null) {
      const b = (q.p - (outcome ? 1 : 0)) ** 2;
      q.brier = b;
      logEvent(s, 'signals', `预测题揭晓：「${q.text}」——${verdict}。你填的是 ${Math.round(q.p * 100)}%，Brier 分数 ${b.toFixed(2)}（0 最好，1 最差）`, 'info');
    } else {
      logEvent(s, 'signals', `预测题揭晓：「${q.text}」——${verdict}（这道题你没有作答，不计分）`, 'info');
    }
  }
}

// ============================================================================
// 每日步进、决策与行动
// ============================================================================

/** 每日信号（tick 顺序 12b：世界层周步之后）。 */
export function stepSignals(s: GameState): void {
  const sg = s.signals;
  if (sg.questions.length > 0) settleQuestions(s);
  if (isQuarterStart(s.day)) {
    const cur = signalTruthNow(s);
    const prev = sg.prevTrue;
    if (s.day > 0 && prev !== null && Math.abs(cur.t - prev.t - SIGNAL_INTERVAL_YEARS) < T_EPS) {
      sg.readings.push(makeSignalReading(s.rng, s.day, cur.t, trueSignalValues(cur, prev), signalNoiseMultipliers(s)));
      if (sg.readings.length > SIGNAL_LOG_CAP) sg.readings.splice(0, sg.readings.length - SIGNAL_LOG_CAP);
    }
    sg.prevTrue = { t: cur.t, horizonHours: cur.horizonHours, robotProductionPerYear: cur.robotProductionPerYear };
  }
  if (isYearStart(s.day + 1)) askForecastQuestion(s);
}

// ============================================================================
// M5：复制题与参数题（D5c；设计 5.4）
// ============================================================================
// 复制题（kind 'cycle'）：某一轮开始时开，“第 n 轮复制会不会在 X 天内完成？”，一轮结束时结算（days ≤ X）。题目配置在开始时锁定，
//   key = 'cycle:<舰队>:<n>'，meta = { fleet, n, thresholdDays }，deadlineT = 开题时刻 + X 天（只是个公开的“期望完成时刻”；题目由一轮结束结算，不看它）。
//   refP.prior / refP.panel = 先验 / 开题时公开后验的预测概率（replication 的纯函数，存进题目，确定、可重放）。
//   不读 cycle.endDay（隐藏）。距上一道预测题（任何种类）不到 FORECAST_MIN_GAP_MINUTES 个基础分钟（按当前阶段的基础流速折成游戏日，不乘 paceScale）不开。
// 参数题（kind 'param'）：全部舰队累计完成第 3、8 轮后各开一道，“这条世界线的太空工业倍增时间短于 X 年吗？”；揭晓时结算（meta.settleParamQuestions），
//   局中不给反馈。deadlineT = 开题时刻（没有截止；占位）。不受题间隔限制。

const FLEET_NAMES: Readonly<Record<FleetId, string>> = { belt: '小行星带', mercury: '水星' };

/** 最近一道预测题（任何种类）的开题日；没有为 -Infinity（比较用，不进状态）。 */
function lastQuestionDay(s: Readonly<GameState>): number {
  const qs = s.signals.questions;
  let d = -Infinity;
  for (let i = qs.length - 1; i >= 0; i--) if (qs[i].askedDay > d) d = qs[i].askedDay;
  return d;
}

/** 复制题 / 参数题的决策草稿：说明 + 默认“不作答”；答案用 answerForecast 填概率。 */
function makeSideQuestionDecision(q: ForecastQuestion, title: string, body: string): DecisionDraft {
  return {
    kind: 'forecastQuestion', title, body,
    options: [{ id: 'skip', label: '不作答', detail: '这道题不计入校准分。' }],
    defaultOptionId: 'skip', ref: q.id,
  };
}

/**
 * 一轮开始时（replication.startCycle 调）：距上一道预测题够久就开复制题，返回题目 id；否则返回 null。
 * 门槛 X = cycleQuestionThresholdDays(knownMult, CYCLE_Q_RATIOS[(n − 1) % 3])；不读 cycle.endDay。
 */
export function askCycleQuestion(s: GameState, fleet: FleetId, cycle: Readonly<CycleRun>): string | null {
  if (s.day - lastQuestionDay(s) < daysForMinutes(FORECAST_MIN_GAP_MINUTES, s.phase.current)) return null;
  const ratio = CYCLE_Q_RATIOS[(cycle.n - 1) % CYCLE_Q_RATIOS.length];
  const X = cycleQuestionThresholdDays(cycle.knownMult, ratio);
  const sg = s.signals;
  const q: ForecastQuestion = {
    id: `q${sg.nextQuestionId++}`, kind: 'cycle', key: `cycle:${fleet}:${cycle.n}`,
    text: `${FLEET_NAMES[fleet]}舰队的第 ${cycle.n} 轮复制，会在 ${X} 天内完成吗？`,
    askedDay: s.day, deadlineT: dayToYear(s.day + X), decisionId: null, p: null, resolved: false, outcome: null, resolvedDay: null,
    refP: {
      prior: cyclePredictiveP(priorGrid(), cycle.knownMult, X),
      panel: cyclePredictiveP(replicationGrid(s.replication.obs), cycle.knownMult, X),
    },
    meta: { fleet, n: cycle.n, thresholdDays: X },
  };
  pushQuestion(s, q);
  q.decisionId = openDecision(s, makeSideQuestionDecision(
    q, '复制题',
    `${q.text}一轮的用时每次都有约 ±30% 的随机波动，已知的修正（自主程度、验证、送电、新场址等）已经算进门槛。填一个 0–100% 的概率，`
      + '这一轮结束时揭晓，按 Brier 分数计入校准分。可以参考舰队页的“后验预测区间”。',
  ));
  return q.id;
}

/** 一轮结束时（replication.finishCycle 调）：结算这一轮挂的复制题（days ≤ thresholdDays 为“发生”）。 */
export function settleCycleQuestion(s: GameState, questionId: string | null, obs: Readonly<CycleObs>): void {
  if (questionId === null) return;
  const q = s.signals.questions.find((x) => x.id === questionId);
  if (q === undefined || q.resolved || questionKind(q) !== 'cycle' || q.meta === undefined || !('thresholdDays' in q.meta)) return;
  const outcome = obs.days <= q.meta.thresholdDays;
  q.resolved = true;
  q.outcome = outcome;
  q.resolvedDay = s.day;
  const verdict = outcome ? `在 ${q.meta.thresholdDays} 天内完成了（用了 ${obs.days} 天）` : `没有在 ${q.meta.thresholdDays} 天内完成（用了 ${obs.days} 天）`;
  if (q.p !== null) {
    const b = (q.p - (outcome ? 1 : 0)) ** 2;
    q.brier = b;
    logEvent(s, 'signals', `复制题揭晓：「${q.text}」——${verdict}。你填的是 ${Math.round(q.p * 100)}%，Brier 分数 ${b.toFixed(2)}`, 'info');
  } else {
    logEvent(s, 'signals', `复制题揭晓：「${q.text}」——${verdict}（这道题你没有作答，不计分）`, 'info');
  }
}

/** 一轮结束、后验更新之后（replication.finishCycle 调）：全部舰队累计完成第 3、8 轮时各开一道参数题（揭晓时才结算）。 */
export function maybeAskParamQuestion(s: GameState): void {
  const done = s.belt.fleet.cyclesDone + s.swarm.fleet.cyclesDone;
  if (!PARAM_Q_AFTER_CYCLES.includes(done)) return;
  const key = `param:${done}`;
  const sg = s.signals;
  if (sg.questions.some((q) => q.key === key)) return;
  const grid = replicationGrid(s.replication.obs);
  let X = PARAM_Q_X_FIRST_YEARS;
  if (done !== PARAM_Q_AFTER_CYCLES[0]) {
    // 第二道起：在备选门槛里取公开后验概率离 50% 更远的一个（平局取靠前的）
    let best = PARAM_Q_X_CHOICES_YEARS[0], bestDist = -1;
    for (const x of PARAM_Q_X_CHOICES_YEARS) {
      const d = Math.abs(paramPosteriorP(grid, x) - 0.5);
      if (d > bestDist) { best = x; bestDist = d; }
    }
    X = best;
  }
  const q: ForecastQuestion = {
    id: `q${sg.nextQuestionId++}`, kind: 'param', key,
    text: `这条世界线的太空工业倍增时间，短于 ${X} 年吗？`,
    askedDay: s.day, deadlineT: dayToYear(s.day), decisionId: null, p: null, resolved: false, outcome: null, resolvedDay: null,
    refP: { prior: paramPriorP(X), panel: paramPosteriorP(grid, X) },
    meta: { thresholdYears: X },
  };
  pushQuestion(s, q);
  q.decisionId = openDecision(s, makeSideQuestionDecision(
    q, '参数题',
    `${q.text}这是对隐藏的世界线参数的判断：局中不会告诉你对不对，要等这一局揭晓才结算。填一个 0–100% 的概率，按 Brier 分数计入校准分。`
      + '舰队每完成一轮，公开后验就收窄一点——可以先看看它现在的中位数和区间。',
  ));
}

/** 年终预测题的决策草稿：题目 + 说明；答案是概率，用 answerForecast 行动填，默认选项“不作答”。 */
export function makeForecastDecision(s: GameState, q: ForecastQuestion): DecisionDraft {
  const yearsLeft = Math.max(0, q.deadlineT - dayToYear(s.day));
  return {
    kind: 'forecastQuestion',
    title: '年终预测题',
    body: `${q.text}填一个 0–100% 的概率。约 ${yearsLeft.toFixed(0)} 年后揭晓（事件提前发生就提前揭晓），按 Brier 分数计入校准分：`
      + '越接近 0 越好，全填 50% 每题 0.25。季度读数都带噪声，可以先看信号面板的可信区间。',
    options: [{ id: 'skip', label: '不作答', detail: '这道题不计入校准分。' }],
    defaultOptionId: 'skip',
    ref: q.id,
  };
}

/** 'forecastQuestion' 决策的选项处理（answerDecision；只有 'skip'）：把对应题目的 p 记为 null。 */
export function resolveSignalsDecision(s: GameState, d: Decision, _optionId: string): ActionResult {
  const q = s.signals.questions.find((x) => x.id === d.ref);
  if (q) q.p = null;
  return { ok: true };
}

/** answerForecast 行动：记下玩家填的概率（actions.ts 已校验决策 id 和 0 ≤ p ≤ 1，处理成功后关闭决策）。 */
export function resolveForecastAnswer(s: GameState, d: Decision, probability: number): ActionResult {
  const q = s.signals.questions.find((x) => x.id === d.ref);
  if (!q) return { ok: false, code: 'notFound', message: '找不到这道预测题' };
  q.p = probability;
  return { ok: true };
}
