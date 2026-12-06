// signals.ts — 信号读数与年终预测题（PLAN「信号与推断」「UI/UX · 信号面板」「承诺与预测题」）。M3 实现包 B。
//
// 【所有权】切片 state.signals。只有本文件改写它。
// 读：world.reading（真值：horizonHours、researchSpeedup、aiPowerGW、aCog、robotProductionPerYear）、world.state.ms（预测题结算）、
//     compute.spotBaseUsdPerWYear(s)（算力租金的真值）、oversight.neuralinkLevel（2 级起噪声减半）、techEffect(s, 'signalNoise')。
//     噪声的现实大小在 data/observations.ts 的 SIGNAL_NOISE（不在 balance）。
// 写：state.signals；开决策只通过 events.openDecision（'forecastQuestion'）；日志 events.logEvent（kind 'signals'）。
// 随机流：'signals'（读数噪声；地基之前就已存在、从未被抽过，所以开始抽它不会让别的流错位）。
//
// 【要实现的】（tick 顺序 12b：每周世界层步进之后；也就是当天 world.reading 已经是最新一周的读数）
// - 读数：季度边界那天（calendar.isQuarterStart(s.day)，第 0 天除外——开局的读数就是起点数据）生成一组 SignalReading：
//     每种信号 真值 × exp(sd · z)，z = random.gaussian(s.rng, 'signals')，sd = SIGNAL_NOISE[k].logSd × techEffect('signalNoise')
//     × NEURALINK_SIGNAL_NOISE_FACTOR[neuralinkLevel]；按 SIGNAL_KINDS 的顺序抽（顺序固定，保证确定性）。
//     翻倍天数的真值 = 上一季度到这一季度的时间跨度翻倍时间（用 prevTrue 里记的上一季度真值；时间跨度没涨时记为上限，不要 Infinity，
//     存档不能有 ±Infinity）。aiServiceRevenue 的真值与 calibrate.ts 的 labRevenueUSDPerYear 同一代理（aCog × LAB_REVENUE_PER_COG_SHARE），
//     这样信号面板的似然对得上。读数追加到 readings，超过 SIGNAL_LOG_CAP 丢最旧的。
// - 年终预测题：每个日历年最后一天（calendar.isYearStart(s.day + 1)）开一道 'forecastQuestion' 决策（makeForecastDecision）：
//     题目从模板里按状态选（例如“研发自动化会不会在 YYYY 年底前到来”），deadlineT 是结算时刻。玩家用 answerForecast 行动填概率
//     （resolveForecastAnswer），或选默认选项 'skip'（不作答，不计分）。
//     结算：到 deadlineT（或事件提前发生）时写 resolved / outcome / resolvedDay（结局揭晓时按 Brier 分数算校准分，是 M5 的事）。
// 【后验不进状态】隐藏参数的可信区间是 (种子, readings) 的纯函数，在 src/forecast/signalPanel.ts，不在这里算、不存进存档。
// 【桩】地基里 stepSignals 什么都不做（不抽 'signals' 流、不开决策），所以 M2 的行为逐位不变。
// 【不许碰】别的切片；SIGNAL_KINDS 的成员和顺序（改要同步 observations.SIGNAL_NOISE、signalPanel.ts，并先和调度方商量）。

import type { ActionResult } from './actions';
import type { Decision, DecisionDraft } from './events';
import type { GameState, InitContext } from './state';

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

/** 一组季度读数（带噪声；真值不存）。 */
export interface SignalReading {
  /** 读数的游戏日与小数年。 */
  day: number;
  t: number;
  /** 各信号的读数。 */
  values: Record<SignalKind, number>;
  /** 生成这组读数时各信号用的对数标准差（似然用；Neuralink 升级、科技会让后来的读数更准）。 */
  logSd: Record<SignalKind, number>;
}

/** 一道年终预测题。 */
export interface ForecastQuestion {
  /** 'q1'、'q2'…… */
  id: string;
  /** 模板键（实现包 B 定义模板表）。 */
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
}

export interface SignalsState {
  /** 季度读数，最旧的在前，最多 SIGNAL_LOG_CAP 组。 */
  readings: SignalReading[];
  /** 【隐藏】上一季度的真值（算翻倍天数用）；第一次读数前为 null。UI 不得读取。 */
  prevTrue: { t: number; horizonHours: number } | null;
  questions: ForecastQuestion[];
  nextQuestionId: number;
}

export function initSignals(_ctx: InitContext): SignalsState {
  return { readings: [], prevTrue: null, questions: [], nextQuestionId: 1 };
}

// ============================================================================
// 每日步进、决策与行动
// ============================================================================

/** 每日信号（tick 顺序 12b：世界层周步之后）。【桩】M3 实现包 B 实现；现在什么都不做。 */
export function stepSignals(_s: GameState): void {
  // 桩：见文件头。
}

/** 年终预测题的决策草稿。【桩】实现包 B 写题目；地基只给“不作答”这个默认选项，让类型和 openDecision 的校验成立。 */
export function makeForecastDecision(_s: GameState, q: ForecastQuestion): DecisionDraft {
  return {
    kind: 'forecastQuestion',
    title: '年终预测题',
    body: q.text,
    options: [{ id: 'skip', label: '不作答', detail: '这道题不计入校准分。' }],
    defaultOptionId: 'skip',
    ref: q.id,
  };
}

/** 'forecastQuestion' 决策的选项处理（answerDecision；只有 'skip'）。【桩】把对应题目的 p 记为 null。 */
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
