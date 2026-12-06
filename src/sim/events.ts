// events.ts — 决策事件、事件日志、事件排程（世界线事件与经营事件）。
//
// 【所有权】切片 state.events。改写接口：openDecision（开一个决策）、logEvent（记一条日志）、closePending（由
// actions.ts 在决策被回答后调用）。别的模块要弹决策或记日志，只调这些函数。
//
// 【决策阻塞时间】events.pending 不为 null 时，tick.stepDayInPlace 拒绝推进；只有 answerDecision 行动能解开。
// 同时出现多个决策时排进 queue，回答一个弹出下一个。每个决策有 defaultOptionId，默认策略和离线推进用它。
//
// 【决策的处理归属】决策 kind 决定由哪个模块处理选项（actions.ts 的 DECISION_HANDLERS 分派）：
//   merger → companies，board → economy，leaseExpiry → compute，launchAnomaly → launch，
//   projectMilestone → projects，modelRelease → research；M3：forecastQuestion → signals，regulatory、worldMilestone → events（本文件
//   resolveEventDecision），alignmentIncident → oversight。
//
// 【M2 的行为】stepEvents 每天检查排程（tick 顺序 1，在 companies 之前）：
// - 季度董事会：第一次在 BOARD_INTERVAL_DAYS（第二季度第一天），之后每 BOARD_INTERVAL_DAYS 天一次，
//   开 'board' 决策（草稿 economy.makeBoardDecision）。开局的资本计划已经定好，所以第 0 天不开。
// - 租约到期前 LEASE_DECISION_LEAD_DAYS：每份活跃租约开一次 'leaseExpiry'（草稿 compute.makeLeaseExpiryDecision）。
//   announced 里记 'lease:<id>' 防重复。
// - 模型发布：间隔 = MODEL_RELEASE_INTERVAL_DAYS × (1 ± MODEL_RELEASE_JITTER)，用 'release' 流抖动；
//   开 'modelRelease'（草稿 research.makeModelReleaseDecision）。
// - 世界线事件只记日志：世界层里程碑（world.state.ms 里新出现的键，只在世界层步进后的那一天检查；开局已有的键静默登记），
//   投资寒冬的开始与结束（isWinter 的跳变），监管减速的开始与结束（world.state.govUntil）。日志不透露隐藏参数（寒冬时长、
//   监管减速的结束日）。M2 的效果（融资变贵、估值打折、租金下跌）通过纯查询 isWinter(s) 给 economy、compute 读。
// - announced 防重复：'winter'、'winterEnd'、'gov'、'govEnd'、'ms:<键>'、'lease:<id>'。寒冬、监管减速在一条世界线上至多一次。
// - 目标密度：基础流速下每 1–2 分钟一个决策（DECISION_DENSITY_MINUTES）。
// 发射异常（launch）、项目节点（projects）由各自模块在发生时调用 openDecision。
//
// 【M3 实现包 E 要做的】（地基已留桩，下面的函数现在都是空操作或返回中性值，M2 的行为逐位不变）
// - 世界线事件对游戏层的影响（PLAN「事件与风险」）：
//   · 监管减速：regulatorySlowdownFactor(s) 在 world.state.govUntil 生效期间返回 < 1 的倍数（研发与扩建速度），其余时间 1。
//     读它的地方：tech.stepTech（研究速度，实现包 C）、projects 的推进速度（实现包 E 自己接，projects.ts 里乘一个倍数）。
//   · 范式撞墙：paradigmWallActive(s)（世界线参数 stall 生效、前沿停滞时为 true）。效果（例如模型发布的收获变小、市场上限增长放慢）
//     由实现包 E 定，读取点写在这里的注释里。查询不向界面透露隐藏参数，界面只看日志。
// - 'regulatory'（监管裁决）：监管减速开始时（或别的触发）开决策，选项例如“合规投入 / 游说 / 硬扛”；makeRegulatoryDecision 起草，
//   resolveEventDecision 处理。
// - 'worldMilestone'（世界里程碑带来的选择）：checkWorldMilestones 里对选定的里程碑（例如 AR、AGI、ROB）在记日志之外开决策，
//   makeWorldMilestoneDecision 起草，resolveEventDecision 处理。
// - 离线推进在 src/save/offline.ts（同一个 tick.advance；离线报告读 log 的 seq 区间）。
// 随机流：'events'（地基之前就已存在、从未被抽过）。

import {
  BOARD_INTERVAL_DAYS, DAYS_PER_WEEK, EVENT_LOG_CAP, LEASE_DECISION_LEAD_DAYS, MODEL_RELEASE_INTERVAL_DAYS, MODEL_RELEASE_JITTER,
  REG_AR_HEARING_DELAY_YEARS, REG_BASE_FACTOR, REG_COMPLY_COST_USD, REG_COMPLY_CREDIBILITY, REG_COMPLY_SHIFT_YEARS, REG_CRED_SPAN,
  REG_DEFY_BONUS, REG_DEFY_CREDIBILITY, REG_DEFY_FINE_USD, REG_FACTOR_MAX, REG_FACTOR_MIN, REG_FOLLOWUP_YEARS, REG_LOBBY_BONUS,
  REG_LOBBY_COST_USD, REG_LOBBY_FAIL_CREDIBILITY, REG_LOBBY_SUCCESS_P, WM_AGI_ANNOUNCE_CREDIBILITY, WM_AGI_SCRUTINY_BONUS,
  WM_AR_SAFETY_USD_PER_YEAR, WM_AR_SURGE_MULT, WM_ROB_EARLY_COST_USD, WM_ROB_EARLY_CREDIBILITY,
} from '../data/balance';
import { formatUsdZh, makeBoardDecision, trySpend } from './economy';
import { adjustCredibility } from './projects';
import { applyAction } from './actions';
import { makeLeaseExpiryDecision } from './compute';
import { makeModelReleaseDecision } from './research';
import { uniform } from './random';
import type { MilestoneKey } from './world';
import type { EntityId } from './ids';
import type { ActionResult } from './actions';
import type { GameState, InitContext } from './state';

export type DecisionKind =
  | 'merger' | 'board' | 'leaseExpiry' | 'launchAnomaly' | 'projectMilestone' | 'modelRelease'
  // M3 新增：年终预测题（signals；答案是概率，用 answerForecast 行动回答，'skip' 选项 = 不作答）、监管裁决与世界里程碑带来的选择
  // （events 自己）、对齐事故（oversight）。
  | 'forecastQuestion' | 'regulatory' | 'worldMilestone' | 'alignmentIncident';

export interface DecisionOption {
  id: string;
  /** 按钮文字。 */
  label: string;
  /** 选项后果的说明（一两句）。 */
  detail: string;
}

export interface Decision {
  /** 'd1'、'd2'…… */
  id: string;
  kind: DecisionKind;
  title: string;
  body: string;
  options: DecisionOption[];
  defaultOptionId: string;
  openedDay: number;
  /** 相关对象的 id（项目、租约、飞船），没有为 null。 */
  ref: string | null;
}

/** openDecision 的输入（id 和 openedDay 由 events 分配）。 */
export type DecisionDraft = Omit<Decision, 'id' | 'openedDay'>;

export type LogTone = 'good' | 'bad' | 'info';

export interface LogEntry {
  /** 顺序号：从 1 起，每记一条加一（同一天、同一句话的两条日志也不同；界面用它认新日志）。 */
  seq: number;
  day: number;
  /** 来源模块或事件类型，例如 'project'、'launch'、'decision'、'phase'、'world'。 */
  kind: string;
  text: string;
  tone: LogTone;
}

export interface EventsState {
  pending: Decision | null;
  queue: Decision[];
  /** 最近的日志，最旧的在前，最多 EVENT_LOG_CAP 条。 */
  log: LogEntry[];
  /** 下一条日志的顺序号。 */
  nextLogSeq: number;
  nextDecisionId: number;
  /** 下一次季度董事会的日子。 */
  nextBoardDay: number;
  /** 下一次模型发布的日子。 */
  nextModelReleaseDay: number;
  /** 已经宣布过的世界线事件（避免重复记日志）：'winter'、'gov'…… */
  announced: string[];
  /** 监管裁决的累计效果（实现包 E）：游戏层的减速提前结束多少年；倍数的加减（游说成功、硬顶为正，AGI 公开发布引来审查为负）。
   *  旧存档没有这三个字段，读的时候按 0 / null 处理。 */
  regShiftYears: number;
  regBonus: number;
  /** 监管减速开始时的世界时间（小数年）；没有为 null。复审用。 */
  govSeenT: number | null;
}

export function initEvents(_ctx: InitContext): EventsState {
  return { pending: null, queue: [], log: [], nextLogSeq: 1, nextDecisionId: 1, nextBoardDay: -1, nextModelReleaseDay: -1, announced: [], regShiftYears: 0, regBonus: 0, govSeenT: null };
}

// ============================================================================
// 改写接口
// ============================================================================

/** 开一个决策：没有待决的就成为 pending，否则排队。返回分配的 id。 */
export function openDecision(s: GameState, draft: DecisionDraft): string {
  const ev = s.events;
  if (!draft.options.some((o) => o.id === draft.defaultOptionId)) throw new Error(`events: 决策 ${draft.kind} 的默认选项不存在`);
  const d: Decision = { ...draft, id: `d${ev.nextDecisionId++}`, openedDay: s.day };
  if (ev.pending === null) ev.pending = d;
  else ev.queue.push(d);
  return d.id;
}

/** 关闭当前待决决策，弹出队列里的下一个。只由 actions.ts 在处理完回答之后调用。 */
export function closePending(s: GameState): void {
  const ev = s.events;
  ev.pending = ev.queue.length > 0 ? ev.queue.shift()! : null;
}

/** 记一条日志（超过上限丢掉最旧的）。 */
export function logEvent(s: GameState, kind: string, text: string, tone: LogTone = 'info'): void {
  const log = s.events.log;
  log.push({ seq: s.events.nextLogSeq++, day: s.day, kind, text, tone });
  if (log.length > EVENT_LOG_CAP) log.splice(0, log.length - EVENT_LOG_CAP);
}

// ============================================================================
// 纯查询
// ============================================================================

/** 当前是否处在投资寒冬里（世界线事件；寒冬只在研发自动化之前生效，与世界层相同）。 */
export function isWinter(s: GameState): boolean {
  const p = s.world.params;
  const t = s.world.reading.t;
  return p.winter && t >= p.winterStart && t < p.winterStart + p.winterLen && s.world.state.ms.AR === undefined;
}

/** 游戏层的监管减速是否仍在生效：世界线的减速期（世界层的 govUntil）减去玩家合规换来的提前量。 */
function regulationActive(s: GameState): boolean {
  const gu = s.world.state.govUntil;
  if (gu === null) return false;
  return s.world.reading.t < gu - (s.events.regShiftYears ?? 0);
}

/**
 * 监管减速对游戏层研发与扩建速度的倍数（1 = 没有减速）。减速期内 = REG_BASE_FACTOR + 裁决累计加减 + 信誉项，夹在
 * [REG_FACTOR_MIN, REG_FACTOR_MAX]。读取点：projects.stepProjects（项目推进速度）、ground（并网排队时长）、tech（研究速度，实现包 C）。
 * 不向界面透露减速何时结束（只有日志）。
 */
export function regulatorySlowdownFactor(s: GameState): number {
  if (!regulationActive(s)) return 1;
  const f = REG_BASE_FACTOR + (s.events.regBonus ?? 0) + (REG_CRED_SPAN * (s.projects.credibility - 50)) / 50;
  return f < REG_FACTOR_MIN ? REG_FACTOR_MIN : f > REG_FACTOR_MAX ? REG_FACTOR_MAX : f;
}

/**
 * 范式撞墙是否正在生效（前沿停滞）：世界线带撞墙情景（stall > 1），前沿已达到“没撞墙时的研发自动化门槛”G_AR / stall，
 * 而研发自动化还没发生。世界层已经让前沿停滞；游戏层只记日志、并在信号面板里体现（时间跨度读数增长放慢），不另加机制。
 * 读取点：checkWorldEvents（日志）。
 */
export function paradigmWallActive(s: GameState): boolean {
  const p = s.world.params;
  return p.stall > 1 && s.world.state.ms.AR === undefined && s.world.reading.G >= p.G_AR / p.stall;
}

// ============================================================================
// M3 决策：监管裁决、世界里程碑（实现包 E）
// ============================================================================

/** 监管裁决的场合：'start' 减速开始；'followUp' 减速一年后复审；'hearing' 研发自动化之后的审计听证。 */
export type RegulatoryContext = 'start' | 'followUp' | 'hearing';

/** 监管裁决的决策草稿。默认选项 'comply'（合规投入）：花钱、涨信誉、缩短游戏层的减速。 */
export function makeRegulatoryDecision(s: GameState, context: RegulatoryContext = 'start'): DecisionDraft {
  const active = regulationActive(s);
  const head = context === 'start' ? '各国收紧了前沿 AI 的训练与部署审批，你的研发和扩建项目要排队等批文，速度大约减半。'
    : context === 'followUp' ? '审批收紧已满一年，监管机构开复审会，评估你的合规记录。'
      : 'AI 开始主导 AI 研究之后，监管机构要求对你的实验室做一次审计听证。';
  const tail = active ? '你的回应会影响这段减速对你自己的项目持续多久、减多少。' : '你的回应会影响信誉。';
  return {
    kind: 'regulatory', title: context === 'hearing' ? '监管听证' : context === 'followUp' ? '监管复审' : '监管裁决',
    body: `${head}${tail}`,
    options: [
      { id: 'comply', label: '合规投入', detail: `花 ${formatUsdZh(REG_COMPLY_COST_USD)} 建合规与审计团队：信誉 +${REG_COMPLY_CREDIBILITY}，你自己的减速提前约 ${REG_COMPLY_SHIFT_YEARS} 年结束（钱不够按比例打折）。` },
      { id: 'lobby', label: '游说', detail: `花 ${formatUsdZh(REG_LOBBY_COST_USD)}：约一半把握争取到宽限（减速幅度小一些），否则被批评，信誉 ${REG_LOBBY_FAIL_CREDIBILITY}。` },
      { id: 'defy', label: '硬顶', detail: `不配合：被罚 ${formatUsdZh(REG_DEFY_FINE_USD)}，信誉 ${REG_DEFY_CREDIBILITY}，但减速幅度小一些。` },
    ],
    defaultOptionId: 'comply', ref: context,
  };
}

/** 世界里程碑带来选择的那几个里程碑。 */
const MILESTONE_DECISION_KEYS: readonly MilestoneKey[] = ['AR', 'AGI', 'ROB'];

/** 世界里程碑带来的选择。key 是世界层里程碑键（AR、AGI、ROB；别的键给一个“照常经营”的单选项）。默认选项都是“照常”。 */
export function makeWorldMilestoneDecision(_s: GameState, key: MilestoneKey): DecisionDraft {
  const title = `世界里程碑：${MILESTONE_LABELS[key] ?? key}`;
  if (key === 'AR') {
    return {
      kind: 'worldMilestone', title,
      body: 'AI 已经能主导 AI 研究：谁多投训练，谁的进展就更快；但自动化跑得越快，越需要有人看着。',
      options: [
        { id: 'steady', label: '照常', detail: '维持现有的研究与安全投入。' },
        { id: 'surge', label: '加大训练投入', detail: `研究支出提高到 ${WM_AR_SURGE_MULT} 倍（之后可以在研究页调回）。` },
        { id: 'safety', label: '加大安全研究', detail: `安全研究预算每年加 ${formatUsdZh(WM_AR_SAFETY_USD_PER_YEAR)}（之后可以调回）。` },
      ],
      defaultOptionId: 'steady', ref: key,
    };
  }
  if (key === 'AGI') {
    return {
      kind: 'worldMilestone', title,
      body: '前沿 AI 已达到通用人工智能。要不要公开展示你们的进展？',
      options: [
        { id: 'steady', label: '低调', detail: '不公开表态。' },
        { id: 'announce', label: '公开发布', detail: `信誉 +${WM_AGI_ANNOUNCE_CREDIBILITY}，但引来监管的注意：监管减速期间的倍数再降 ${Math.abs(WM_AGI_SCRUTINY_BONUS)}。` },
      ],
      defaultOptionId: 'steady', ref: key,
    };
  }
  if (key === 'ROB') {
    return {
      kind: 'worldMilestone', title,
      body: 'AI 能力跨过通用机器人门槛：Optimus 扩产的窗口打开了。现在提前布局，还是再观望一阵？',
      options: [
        { id: 'wait', label: '观望', detail: '不动，等 Optimus 的实际产量再说。' },
        { id: 'early', label: '提前布局', detail: `现在投入 ${formatUsdZh(WM_ROB_EARLY_COST_USD)} 预订产线和供应链：信誉 +${WM_ROB_EARLY_CREDIBILITY}，并记下“已提前布局”（M4 的 Optimus 产线读它）。` },
      ],
      defaultOptionId: 'wait', ref: key,
    };
  }
  return {
    kind: 'worldMilestone', title, body: '世界又跨过了一道门槛。', options: [{ id: 'continue', label: '继续', detail: '照原计划经营。' }],
    defaultOptionId: 'continue', ref: key,
  };
}

/** 花钱（最多 usd，永不透支），返回实际花掉的比例 0–1。 */
function payShare(s: GameState, usd: number, line: 'opex' | 'fines', entity: EntityId = 'spacex'): number {
  const paid = trySpend(s, entity, usd, line);
  return usd > 0 ? paid / usd : 1;
}

function addRegBonus(ev: EventsState, d: number): void {
  ev.regBonus = Math.min(0.4, Math.max(-0.3, (ev.regBonus ?? 0) + d));
}

function resolveRegulatory(s: GameState, optionId: string): ActionResult {
  const ev = s.events;
  if (optionId === 'comply') {
    const f = payShare(s, REG_COMPLY_COST_USD, 'opex');
    ev.regShiftYears = (ev.regShiftYears ?? 0) + REG_COMPLY_SHIFT_YEARS * f;
    adjustCredibility(s, REG_COMPLY_CREDIBILITY * f, '合规投入');
    logEvent(s, 'regulatory', f > 0 ? '合规团队就位：审批排队缩短' : '合规投入：现金不足，没有实际投入', f > 0 ? 'good' : 'bad');
    return { ok: true };
  }
  if (optionId === 'lobby') {
    const f = payShare(s, REG_LOBBY_COST_USD, 'opex');
    const u = uniform(s.rng, 'events');
    if (u < REG_LOBBY_SUCCESS_P * f) {
      addRegBonus(ev, REG_LOBBY_BONUS);
      logEvent(s, 'regulatory', '游说见效：监管机构给了宽限，审批排队没那么长', 'good');
    } else {
      adjustCredibility(s, REG_LOBBY_FAIL_CREDIBILITY, '游说被批评');
      logEvent(s, 'regulatory', '游说没有奏效', 'bad');
    }
    return { ok: true };
  }
  if (optionId === 'defy') {
    payShare(s, REG_DEFY_FINE_USD, 'fines');
    addRegBonus(ev, REG_DEFY_BONUS);
    adjustCredibility(s, REG_DEFY_CREDIBILITY, '拒不配合监管');
    logEvent(s, 'regulatory', '你选择硬顶：被罚款，审批照走但没那么严', 'bad');
    return { ok: true };
  }
  return { ok: false, code: 'invalid', message: '没有这个选项' };
}

function resolveWorldMilestone(s: GameState, d: Decision, optionId: string): ActionResult {
  const key = d.ref;
  if (optionId === 'steady' || optionId === 'wait' || optionId === 'continue') return { ok: true };
  if (key === 'AR' && optionId === 'surge') {
    applyAction(s, { type: 'setResearchSpend', usdPerYear: s.grok.researchUsdPerYear * WM_AR_SURGE_MULT });
    logEvent(s, 'worldMilestone', `研究支出提高到 ${formatUsdZh(s.grok.researchUsdPerYear)}/年`, 'info');
    return { ok: true };
  }
  if (key === 'AR' && optionId === 'safety') {
    const o = s.oversight;
    applyAction(s, { type: 'setOversightBudget', governanceUsdPerYear: o.governanceUsdPerYear, safetyUsdPerYear: o.safetyUsdPerYear + WM_AR_SAFETY_USD_PER_YEAR });
    logEvent(s, 'worldMilestone', `安全研究预算提高到 ${formatUsdZh(s.oversight.safetyUsdPerYear)}/年`, 'info');
    return { ok: true };
  }
  if (key === 'AGI' && optionId === 'announce') {
    adjustCredibility(s, WM_AGI_ANNOUNCE_CREDIBILITY, '公开发布');
    addRegBonus(s.events, WM_AGI_SCRUTINY_BONUS);
    return { ok: true };
  }
  if (key === 'ROB' && optionId === 'early') {
    const f = payShare(s, WM_ROB_EARLY_COST_USD, 'opex', 'tesla');
    if (f > 0 && !hasKey(s.events, 'robEarly')) s.events.announced.push('robEarly');
    adjustCredibility(s, WM_ROB_EARLY_CREDIBILITY * f, '提前布局 Optimus 扩产');
    logEvent(s, 'worldMilestone', f > 0 ? '已提前布局 Optimus 扩产' : '现金不足，提前布局没有落实', f > 0 ? 'good' : 'bad');
    return { ok: true };
  }
  return { ok: false, code: 'invalid', message: '没有这个选项' };
}

/** 'regulatory' 与 'worldMilestone' 决策的处理。 */
export function resolveEventDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  if (!d.options.some((o) => o.id === optionId)) return { ok: false, code: 'invalid', message: '没有这个选项' };
  return d.kind === 'regulatory' ? resolveRegulatory(s, optionId) : resolveWorldMilestone(s, d, optionId);
}

// ============================================================================
// 每日步进
// ============================================================================

/** 世界层里程碑的中文说明（日志用）。快照键（G2028、capShare 等）不记；C0 与 ROUTINE50 是同一个条件，只记后者。 */
export const MILESTONE_LABELS: Readonly<Partial<Record<MilestoneKey, string>>> = {
  AR: '前沿 AI 实现研发自动化：AI 开始主导 AI 研究',
  AGI: '前沿 AI 达到通用人工智能',
  ROB: 'AI 能力跨过通用机器人门槛',
  ASI: '前沿 AI 达到超级智能',
  ROUTINE50: '远程常规认知工作过半由 AI 完成',
  COG50: '认知类工作过半由 AI 完成',
  COG90: '认知类工作九成由 AI 完成',
  PHYS50: '体力类工作过半由机器完成',
  GWP10: '世界产出年增速超过 10%',
  GWP30: '世界产出年增速超过 30%',
  ROBOT1B: '全球通用机器人存量达到 10 亿台',
  P1TW: '全球 AI 用电达到 1 TW',
  PEARTH: 'AI 用电触及地球可用电力的上限',
  K1: '太空功率达到卡尔达舍夫 1 级',
  K2: '太空功率达到卡尔达舍夫 2 级',
  C1: '远程长程认知工作过半由 AI 完成',
  C2: '现场与关系型工作过半由 AI 完成',
  C3: '持证问责型工作过半由 AI 完成',
  C4: '结构化体力工作过半由机器完成',
  C5: '非结构化体力工作过半由机器完成',
};

const MILESTONE_KEYS = Object.keys(MILESTONE_LABELS) as MilestoneKey[];

/** announced 里是否有 prefix + id（不拼字符串，热路径不分配）。 */
function hasAnnounced(ev: EventsState, prefix: string, id: string): boolean {
  const a = ev.announced, n = prefix.length + id.length;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x.length === n && x.startsWith(prefix) && x.endsWith(id)) return true;
  }
  return false;
}

function hasKey(ev: EventsState, key: string): boolean {
  const a = ev.announced;
  for (let i = 0; i < a.length; i++) if (a[i] === key) return true;
  return false;
}

/** 下一次模型发布距今的天数（'release' 流抖动）。 */
function nextModelReleaseGap(s: GameState): number {
  const u = uniform(s.rng, 'release');
  return Math.max(1, Math.round(MODEL_RELEASE_INTERVAL_DAYS * (1 - MODEL_RELEASE_JITTER + 2 * MODEL_RELEASE_JITTER * u)));
}

function checkWorldMilestones(s: GameState, silent: boolean): void {
  const ms = s.world.state.ms, ev = s.events;
  for (let i = 0; i < MILESTONE_KEYS.length; i++) {
    const k = MILESTONE_KEYS[i];
    if (ms[k] === undefined || hasAnnounced(ev, 'ms:', k)) continue;
    ev.announced.push('ms:' + k);
    if (silent) continue;
    logEvent(s, 'world', `世界里程碑：${MILESTONE_LABELS[k]}`, 'info');
    if (MILESTONE_DECISION_KEYS.includes(k)) openDecision(s, makeWorldMilestoneDecision(s, k));
  }
}

function checkWorldEvents(s: GameState): void {
  const ev = s.events;
  const w = isWinter(s);
  if (w && !hasKey(ev, 'winter')) {
    ev.announced.push('winter');
    logEvent(s, 'world', '投资寒冬开始：资本市场转冷，估值打折、增发折价和发债利率上升，算力租金下跌', 'bad');
  } else if (!w && hasKey(ev, 'winter') && !hasKey(ev, 'winterEnd')) {
    ev.announced.push('winterEnd');
    logEvent(s, 'world', '投资寒冬结束：融资环境恢复正常', 'good');
  }
  const gu = s.world.state.govUntil, t = s.world.reading.t;
  if (gu !== null && t < gu && !hasKey(ev, 'gov')) {
    ev.announced.push('gov');
    ev.govSeenT = t;
    logEvent(s, 'world', '监管减速：各国收紧前沿 AI 的训练与部署审批，前沿进展放慢；你的研发和扩建项目也要排队等批文', 'bad');
    openDecision(s, makeRegulatoryDecision(s, 'start'));
  } else if (hasKey(ev, 'gov')) {
    // 游戏层的减速结束 = 世界层的减速期结束，或玩家合规换来的提前量用完（regulationActive）。
    if (!regulationActive(s) && !hasKey(ev, 'govEnd')) {
      ev.announced.push('govEnd');
      logEvent(s, 'world', '监管减速结束：审批恢复正常节奏，项目不再排队等批文', 'info');
    } else if (!hasKey(ev, 'govEnd') && !hasKey(ev, 'regFollow') && ev.govSeenT !== null && t >= ev.govSeenT + REG_FOLLOWUP_YEARS) {
      ev.announced.push('regFollow');
      openDecision(s, makeRegulatoryDecision(s, 'followUp'));
    }
  }
  const arT = s.world.state.ms.AR;
  if (arT !== undefined && !hasKey(ev, 'regAR') && t >= arT + REG_AR_HEARING_DELAY_YEARS) {
    ev.announced.push('regAR');
    openDecision(s, makeRegulatoryDecision(s, 'hearing'));
  }
  const wall = paradigmWallActive(s);
  if (wall && !hasKey(ev, 'wall')) {
    ev.announced.push('wall');
    logEvent(s, 'world', '范式撞墙：前沿进展停滞，模型的时间跨度读数增长明显放慢（信号面板上看得到）；算力和制造的投入比押注智能更稳', 'bad');
  } else if (!wall && hasKey(ev, 'wall') && !hasKey(ev, 'wallEnd')) {
    ev.announced.push('wallEnd');
    logEvent(s, 'world', '范式撞墙结束：新的技术路线打通，前沿重新起步', 'good');
  }
}

/** 每日事件排程（tick 顺序 1）。见文件头。 */
export function stepEvents(s: GameState): void {
  const ev = s.events;
  // 排程初始化（第一次调用）：开局已有的里程碑静默登记。
  if (ev.nextBoardDay < 0) ev.nextBoardDay = s.day + BOARD_INTERVAL_DAYS;
  if (ev.nextModelReleaseDay < 0) ev.nextModelReleaseDay = s.day + nextModelReleaseGap(s);
  if (s.day === 0) checkWorldMilestones(s, true);

  // 季度董事会
  if (s.day >= ev.nextBoardDay) {
    while (ev.nextBoardDay <= s.day) ev.nextBoardDay += BOARD_INTERVAL_DAYS;
    openDecision(s, makeBoardDecision(s));
  }
  // 租约到期
  const leases = s.compute.leases;
  for (let i = 0; i < leases.length; i++) {
    const l = leases[i];
    if (l.status !== 'active' || s.day < l.endDay - LEASE_DECISION_LEAD_DAYS || hasAnnounced(ev, 'lease:', l.id)) continue;
    ev.announced.push('lease:' + l.id);
    openDecision(s, makeLeaseExpiryDecision(s, l));
  }
  // 模型发布
  if (s.day >= ev.nextModelReleaseDay) {
    ev.nextModelReleaseDay = s.day + nextModelReleaseGap(s);
    openDecision(s, makeModelReleaseDecision(s));
  }
  // 世界线事件（世界层每 7 天走一步；步进后的第一天检查里程碑）
  if (s.day > 0 && s.day % DAYS_PER_WEEK === 0) checkWorldMilestones(s, false);
  checkWorldEvents(s);
}
