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
// 【M5 P5】（调度方 Q-15；复核 J 的 2.3、10 节）
// - 每瓦算力读数：SIGNAL_KINDS 不动（它的成员与 observations.SIGNAL_NOISE、界面的格式化一一对应），新的一种放在 EXTRA_SIGNAL_KINDS：
//   frontierFlopsPerWatt = 世界前沿芯片的每瓦算力（真值 calibrate.frontierFlopsPerWattFromEff(world.state.eff) = H100 × 10^eff，
//   不含玩家的科技倍数），进信号面板的似然；游戏里用的是这些读数的累计最大值 fpwPublic（见下）。噪声 sd = balance.SIGNAL_FPW_LOG_SD × 科技与 Neuralink 的
//   倍数，从 'signalsFpw' 流抽（每组读数恰好一个高斯，排在 SIGNAL_KINDS 的七个 'signals' 高斯之后）：已有各信号的读数逐位不变。
//   读数里这一项是可选字段（values / logSd 里没有它 = 旧存档的读数，面板跳过）。
// - 外部输入时间线（S16）：tick.stepWorldWeek 每个世界步调 recordWorldExo，把这一步喂给世界层的 WorldExo（extraComputeRel、frontierG；
//   都是玩家自己的公开量）追加到 signals.exoPending（每周两个 float64，22 个 base64 字符，见 encodeExoWeek）。出读数那天把攒下的整段
//   搬进这组读数的 exo（这段的最后一周紧挨读数那一周：读数的周 w 之前的 n 周 [w − n, w)），exoPending 清空。信号面板按读数里的这些段
//   重放同一条时间线（forecast/signalPanel.ts）。旧存档读进来时 exoPending 从空串开始：读档之前那几周没有记录，面板按纯世界线推并标明。
// - 公开每瓦算力（调度方 W-22，仿 M4 R-21）：游戏里不再逐日读 world.state.eff。signals.fpwPublic = max(START H100, 历次读数的
//   frontierFlopsPerWatt)，出读数那天更新（tick 12b），第二天起 chips（4）、markets（8b）读到。取累计最大值而不是最新一组：读数带
//   ±2% 的对数噪声，取最新值会让在用芯片的能效随噪声倒退；世界能效单调不减，增长期最大值几乎就是最新读数，平台期略偏高（≤ 噪声的
//   上尾）。存档迁移（6 → 7）时置为当时的真值一次：旧版本的建造页已经逐日显示过它，置真值不多泄露，也免得能效一下退回 H100。
// 【M5 LKF】季度市场快照进信号面板的似然（check:leak“推进速度”：拿表格做回归的玩家不该比面板更有把握）：
// - 每个季度边界（含第 0 天）这一天若是快照的数据日期（markets.snapshot.asOfDay = 今天：第 91q − 1 天刚取的、或开局那份），
//   把它的前沿三项与 AI 用电连同冲击的公开口径记成一条 markets.MarketSnapObs，追加到 snapPending；出读数那天整段搬进这组读数的
//   snaps（开局那份随第一组读数一起给，之后每组一份），snapPending 清空。读数里没有 snaps = 旧存档的读数，面板跳过。
// - 只读 markets 切片（快照、冲击方差）与 meta.marketShockFactor（仪器），不抽随机数：游戏的推进逐位不变。
// 【不许碰】别的切片；SIGNAL_KINDS 的成员和顺序（改要同步 observations.SIGNAL_NOISE、signalPanel.ts，并先和调度方商量）。

import {
  CYCLE_Q_RATIOS, DAYS_PER_YEAR, FORECAST_HORIZON_YEARS, FORECAST_MIN_GAP_MINUTES, FORECAST_QUESTION_CAP, NEURALINK_SIGNAL_NOISE_FACTOR,
  PARAM_Q_AFTER_CYCLES, PARAM_Q_X_CHOICES_YEARS, PARAM_Q_X_FIRST_YEARS, SIGNAL_DOUBLING_DAYS_CAP, SIGNAL_FPW_LOG_SD, SIGNAL_INTERVAL_DAYS,
  SIGNAL_LOG_CAP,
} from '../data/balance';
import { SIGNAL_NOISE } from '../data/observations';
import { START } from '../data/start2027';
import { T0 } from '../data/priors';
import { doublingDaysFromLog10, frontierFlopsPerWattFromEff, labRevenueFromCogShare, windowMeanRate } from '../forecast/calibrate';
import { dayToYear, isQuarterStart, isYearStart, yearIndex } from './calendar';
import { spotBaseUsdPerWYear } from './compute';
import { logEvent, openDecision } from './events';
import { frontierSnapshotObs, type MarketSnapObs } from './markets';
import { neuralinkLevel } from './oversight';
import { instrumentNoiseFactor } from './meta';
import { gaussian, type RngStreams, type StreamId } from './random';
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

/**
 * （M5 P5）SIGNAL_KINDS 之外的信号（见文件头【M5 P5】）：读数里是可选项，噪声从各自的流抽，排在 SIGNAL_KINDS 之后。
 * 界面要显示它们得另加（selectWorldTab 只列 SIGNAL_KINDS）。
 */
export const EXTRA_SIGNAL_KINDS = ['frontierFlopsPerWatt'] as const;
export type ExtraSignalKind = (typeof EXTRA_SIGNAL_KINDS)[number];
/** 全部信号种类（面板的似然按这个顺序逐项看）。 */
export const ALL_SIGNAL_KINDS = [...SIGNAL_KINDS, ...EXTRA_SIGNAL_KINDS] as const;
export type AnySignalKind = SignalKind | ExtraSignalKind;

export const EXTRA_SIGNAL_LABELS: Readonly<Record<ExtraSignalKind, { label: string; unit: string }>> = {
  frontierFlopsPerWatt: { label: '前沿芯片每瓦算力', unit: 'FLOP/s/W' },
};

/** 额外信号的基础对数标准差（再乘噪声倍数）与抽噪声的流。 */
const EXTRA_SIGNAL_NOISE: Readonly<Record<ExtraSignalKind, { logSd: number; stream: StreamId }>> = {
  frontierFlopsPerWatt: { logSd: SIGNAL_FPW_LOG_SD, stream: 'signalsFpw' },
};

/** 一组读数的各信号的数：SIGNAL_KINDS 全有，EXTRA_SIGNAL_KINDS 可选（旧存档的读数没有）。 */
export type SignalValues = Record<SignalKind, number> & Partial<Record<ExtraSignalKind, number>>;

/** 读数间隔，小数年（一个季度；翻倍天数和出货量的窗口长度）。 */
export const SIGNAL_INTERVAL_YEARS = SIGNAL_INTERVAL_DAYS / DAYS_PER_YEAR;

/** 一组季度读数（带噪声；真值不存）。 */
export interface SignalReading {
  /** 读数的游戏日与小数年。 */
  day: number;
  t: number;
  /** 各信号的读数。翻倍天数与出货量是刚过去那个季度（[t − SIGNAL_INTERVAL_YEARS, t]）的窗口值。 */
  values: SignalValues;
  /** 生成这组读数时各信号用的对数标准差（似然用；Neuralink 升级、科技会让后来的读数更准）。 */
  logSd: SignalValues;
  /**
   * （M5 P5）世界层的外部输入时间线：这组读数之前的 n 周（[w − n, w)，w = 读数那一周）每个世界步喂的 extraComputeRel 与 frontierG，
   * 每周 EXO_WEEK_CHARS 个字符（encodeExoWeek）。没有 = 没有记录（旧存档读档之前的读数，面板按纯世界线推）。
   */
  exo?: string;
  /**
   * （M5 LKF）上一组读数以来公开的季度市场快照（前沿三项与 AI 用电，连同冲击的公开口径；见文件头【M5 LKF】），按数据日期排；
   * 第一组读数带开局那份和第 91 天那份，之后每组一份。没有 = 旧存档的读数（面板不加这一项）。
   */
  snaps?: MarketSnapObs[];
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
  /**
   * （M5 P5）上一组读数之后各世界步的外部输入（encodeExoWeek 逐周拼接），出下一组读数时整段搬进那组读数的 exo。
   * 都是玩家自己的公开量（在轨与出租的深空算力、Grok 的 G）。
   */
  exoPending: string;
  /**
   * （M5 P5，W-22）公开的世界前沿芯片每瓦算力，FLOP/s/W（= FLOP/J）：起点数据（START H100）与历次读数里 frontierFlopsPerWatt 的累计最大值。
   * 游戏里凡是要“世界芯片能效”的地方（chips.worldChipFlopsPerJ → 建造页的每瓦算力、研究页 G8 的上限；markets 的服务能力）只读它，
   * 不读 world.state.eff：游戏里的值只是面板似然拿到的同一组季度读数的确定函数，不多带面板没有的信息。
   */
  fpwPublic: number;
  /** （M5 LKF）上一组读数之后公开的季度市场快照记录，出下一组读数时整段搬进那组读数的 snaps。都是界面上能读出的公开量。 */
  snapPending: MarketSnapObs[];
}

export function initSignals(_ctx: InitContext): SignalsState {
  return {
    readings: [], prevTrue: null, questions: [], nextQuestionId: 1, exoPending: '', fpwPublic: START.engineering.chipEfficiencyH100.value, snapPending: [],
  };
}

/** （M5 P5，W-22）新的一组读数进来后更新公开的每瓦算力：取累计最大值（读数噪声不让能效倒退）。读数里没有这一项时不变。 */
export function publicFpwAfter(prev: number, r: SignalReading): number {
  const v = r.values.frontierFlopsPerWatt;
  return v !== undefined && v > prev ? v : prev;
}

// ============================================================================
// 外部输入时间线（M5 P5）：每个世界步两个 float64（extraComputeRel、frontierG；null 记 NaN），小端，base64 不补 '='
// ============================================================================

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INV: Int8Array = (() => {
  const a = new Int8Array(128).fill(-1);
  for (let i = 0; i < 64; i++) a[B64.charCodeAt(i)] = i;
  return a;
})();
/** 每个世界步的字符数：16 字节 → 22 个 base64 字符（最后一组只有一个字节，两个字符，不补 '='）。 */
export const EXO_WEEK_CHARS = 22;
const EXO_BUF = new ArrayBuffer(16);
const EXO_VIEW = new DataView(EXO_BUF);
const EXO_BYTES = new Uint8Array(EXO_BUF);

/** 一个世界步的外部输入 → EXO_WEEK_CHARS 个字符（确定性；float64 原样，逐位可还原）。 */
export function encodeExoWeek(extraComputeRel: number, frontierG: number | null): string {
  EXO_VIEW.setFloat64(0, extraComputeRel, true);
  EXO_VIEW.setFloat64(8, frontierG === null ? NaN : frontierG, true);
  let out = '';
  for (let i = 0; i < 15; i += 3) {
    const n = (EXO_BYTES[i] << 16) | (EXO_BYTES[i + 1] << 8) | EXO_BYTES[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const last = EXO_BYTES[15];
  return out + B64[last >> 2] + B64[(last & 3) << 4];
}

/** 一段外部输入有几周；长度不是 EXO_WEEK_CHARS 的整数倍（损坏）时为 −1。 */
export function exoWeeks(str: string): number {
  return str.length % EXO_WEEK_CHARS === 0 ? str.length / EXO_WEEK_CHARS : -1;
}

/**
 * 解码一段外部输入：第 i 周写进 extra[at + i]、frontierG[at + i]（null 写 NaN）。返回周数；字符不合法时返回 −1（已写的不回滚）。
 * 不分配内存（信号面板建表时用）。
 */
export function decodeExoInto(str: string, extra: Float64Array, frontierG: Float64Array, at: number): number {
  const n = exoWeeks(str);
  if (n < 0) return -1;
  for (let w = 0; w < n; w++) {
    const base = w * EXO_WEEK_CHARS;
    for (let i = 0, c = base; i < 15; i += 3, c += 4) {
      const a = b64At(str, c), b = b64At(str, c + 1), d = b64At(str, c + 2), e = b64At(str, c + 3);
      if ((a | b | d | e) < 0) return -1;
      const v = (a << 18) | (b << 12) | (d << 6) | e;
      EXO_BYTES[i] = (v >> 16) & 255; EXO_BYTES[i + 1] = (v >> 8) & 255; EXO_BYTES[i + 2] = v & 255;
    }
    const a = b64At(str, base + 20), b = b64At(str, base + 21);
    if ((a | b) < 0 || (b & 15) !== 0) return -1;
    EXO_BYTES[15] = (a << 2) | (b >> 4);
    extra[at + w] = EXO_VIEW.getFloat64(0, true);
    frontierG[at + w] = EXO_VIEW.getFloat64(8, true);
  }
  return n;
}

function b64At(str: string, i: number): number {
  const c = str.charCodeAt(i);
  return c < 128 ? B64_INV[c] : -1;
}

/** 解码成普通数组（测试与诊断用）。损坏时返回 null。 */
export function decodeExo(str: string): { extraComputeRel: number[]; frontierG: (number | null)[] } | null {
  const n = exoWeeks(str);
  if (n < 0) return null;
  const e = new Float64Array(n), g = new Float64Array(n);
  if (decodeExoInto(str, e, g, 0) !== n) return null;
  return { extraComputeRel: Array.from(e), frontierG: Array.from(g, (x) => (Number.isNaN(x) ? null : x)) };
}

/** tick.stepWorldWeek 在每个世界步推进之前调：记下这一步喂给世界层的外部输入。 */
export function recordWorldExo(s: GameState, extraComputeRel: number, frontierG: number | null): void {
  s.signals.exoPending += encodeExoWeek(extraComputeRel, frontierG);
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
  /** （M5 P5）世界前沿芯片的每瓦算力，FLOP/s/W。没有时不出这一项读数（也不抽它的噪声）。 */
  frontierFlopsPerWatt?: number;
}

/** 游戏当下的真值（world.reading、world.state.eff 与现货租金）。 */
export function signalTruthNow(s: GameState): SignalTruth {
  const r = s.world.reading;
  return {
    t: r.t, horizonHours: r.horizonHours, researchSpeedup: r.researchSpeedup, aiPowerGW: r.aiPowerGW, aCog: r.aCog,
    robotProductionPerYear: r.robotProductionPerYear, computeRentUsdPerWYear: spotBaseUsdPerWYear(s),
    frontierFlopsPerWatt: frontierFlopsPerWattFromEff(s.world.state.eff),
  };
}

/** 季度翻倍天数的真值：窗口两端的时间跨度 → 翻倍天数，封顶 SIGNAL_DOUBLING_DAYS_CAP（没涨也记上限）。信号面板用同一个函数。 */
export function cappedDoublingDays(hStart: number, hEnd: number, years: number): number {
  const d = doublingDaysFromLog10(Math.log10(hStart), Math.log10(hEnd), years);
  return d < SIGNAL_DOUBLING_DAYS_CAP ? d : SIGNAL_DOUBLING_DAYS_CAP;
}

/** 一组读数的真值：当下的真值 cur，加上上一季度边界的真值 prev（窗口类信号用）。每瓦算力只在 cur 里有时才有。 */
export function trueSignalValues(cur: SignalTruth, prev: SignalPrevTrue): SignalValues {
  const out: SignalValues = {
    horizonHours: cur.horizonHours,
    horizonDoublingDays: cappedDoublingDays(prev.horizonHours, cur.horizonHours, cur.t - prev.t),
    researchSpeedup: cur.researchSpeedup,
    aiServiceRevenue: labRevenueFromCogShare(cur.aCog),
    aiPowerGW: cur.aiPowerGW,
    computeRentUsdPerWYear: cur.computeRentUsdPerWYear,
    robotShipmentsPerYear: windowMeanRate(prev.robotProductionPerYear, cur.robotProductionPerYear),
  };
  if (cur.frontierFlopsPerWatt !== undefined) out.frontierFlopsPerWatt = cur.frontierFlopsPerWatt;
  return out;
}

/** 现在的噪声倍数：科技（evals 等）× Neuralink 等级（各种信号共用的部分）。 */
export function signalNoiseMultiplier(s: GameState): number {
  return techEffect(s, 'signalNoise') * (NEURALINK_SIGNAL_NOISE_FACTOR[neuralinkLevel(s)] ?? 1);
}

/**
 * （M5）按种的噪声倍数：signalNoiseMultiplier(s) × 仪器的倍数（meta.instrumentNoiseFactor，E5；地基恒为 1，逐位等于共用的倍数）。
 * （M5 P5）EXTRA_SIGNAL_KINDS 只乘共用的倍数（仪器不覆盖它们）。
 */
export function signalNoiseMultipliers(s: GameState): SignalValues {
  const base = signalNoiseMultiplier(s);
  const out = {} as SignalValues;
  for (const k of SIGNAL_KINDS) out[k] = base * instrumentNoiseFactor(s, k);
  for (const k of EXTRA_SIGNAL_KINDS) out[k] = base;
  return out;
}

/**
 * 给真值加噪声，得到一组读数：按 SIGNAL_KINDS 的顺序各抽一个 'signals' 流的标准正态。noiseMult 是各种共用的倍数，或按种的表（M5）。
 * 真值不是有限正数时（不应发生）读数记 0，信号面板会跳过它，存档里也不会出现 NaN/±Infinity。
 * （M5 P5）然后 EXTRA_SIGNAL_KINDS 里真值给了的各抽一个自己那条流的标准正态（EXTRA_SIGNAL_NOISE；按种的表里没有它时倍数取 1）：
 * 'signals' 流的消耗不变，所以已有各信号的读数逐位不变。
 */
export function makeSignalReading(
  streams: RngStreams, day: number, t: number, truth: Readonly<SignalValues>, noiseMult: number | Readonly<SignalValues>,
): SignalReading {
  const values = {} as SignalValues;
  const logSd = {} as SignalValues;
  for (const k of SIGNAL_KINDS) {
    const sd = SIGNAL_NOISE[k].logSd * (typeof noiseMult === 'number' ? noiseMult : noiseMult[k]);
    const z = gaussian(streams, 'signals');
    const v = truth[k] * Math.exp(sd * z);
    values[k] = Number.isFinite(v) && v > 0 ? v : 0;
    logSd[k] = sd;
  }
  for (const k of EXTRA_SIGNAL_KINDS) {
    const x = truth[k];
    if (x === undefined) continue;
    const spec = EXTRA_SIGNAL_NOISE[k];
    const sd = spec.logSd * (typeof noiseMult === 'number' ? noiseMult : (noiseMult[k] ?? 1));
    const z = gaussian(streams, spec.stream);
    const v = x * Math.exp(sd * z);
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
    // （M5 LKF）今天公开的季度市场快照（第 91q − 1 天刚取的，或开局那份）记一条，随这组（或下一组）读数进面板
    if (s.markets.snapshot.asOfDay === s.day) sg.snapPending.push(frontierSnapshotObs(s));
    const cur = signalTruthNow(s);
    const prev = sg.prevTrue;
    if (s.day > 0 && prev !== null && Math.abs(cur.t - prev.t - SIGNAL_INTERVAL_YEARS) < T_EPS) {
      const r = makeSignalReading(s.rng, s.day, cur.t, trueSignalValues(cur, prev), signalNoiseMultipliers(s));
      // （M5 P5）上一组读数以来的外部输入搬进这组读数（没有记录时不写这个字段）
      if (sg.exoPending.length > 0) { r.exo = sg.exoPending; sg.exoPending = ''; }
      // （M5 LKF）上一组读数以来的快照记录同样搬进来
      if (sg.snapPending.length > 0) { r.snaps = sg.snapPending; sg.snapPending = []; }
      sg.fpwPublic = publicFpwAfter(sg.fpwPublic, r);
      sg.readings.push(r);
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
