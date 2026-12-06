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

import { BOARD_INTERVAL_DAYS, DAYS_PER_WEEK, EVENT_LOG_CAP, LEASE_DECISION_LEAD_DAYS, MODEL_RELEASE_INTERVAL_DAYS, MODEL_RELEASE_JITTER } from '../data/balance';
import { makeBoardDecision } from './economy';
import { makeLeaseExpiryDecision } from './compute';
import { makeModelReleaseDecision } from './research';
import { uniform } from './random';
import type { MilestoneKey } from './world';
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
}

export function initEvents(_ctx: InitContext): EventsState {
  return { pending: null, queue: [], log: [], nextLogSeq: 1, nextDecisionId: 1, nextBoardDay: -1, nextModelReleaseDay: -1, announced: [] };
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

/** 监管减速对游戏层研发与扩建速度的倍数（1 = 没有减速）。【桩】M3 实现包 E 实现；现在恒为 1。 */
export function regulatorySlowdownFactor(_s: GameState): number {
  return 1;
}

/** 范式撞墙是否正在生效（前沿停滞）。【桩】M3 实现包 E 实现；现在恒为 false。 */
export function paradigmWallActive(_s: GameState): boolean {
  return false;
}

// ============================================================================
// M3 决策：监管裁决、世界里程碑（实现包 E）
// ============================================================================

/** 监管裁决的决策草稿。【桩】实现包 E 写选项。 */
export function makeRegulatoryDecision(_s: GameState): DecisionDraft {
  return {
    kind: 'regulatory', title: '监管裁决', body: '（M3 实现包 E 补全说明和选项）',
    options: [{ id: 'comply', label: '照章执行', detail: '接受裁决。' }], defaultOptionId: 'comply', ref: null,
  };
}

/** 世界里程碑带来的选择。【桩】实现包 E 写选项；key 是世界层里程碑键。 */
export function makeWorldMilestoneDecision(_s: GameState, key: MilestoneKey): DecisionDraft {
  return {
    kind: 'worldMilestone', title: `世界里程碑：${MILESTONE_LABELS[key] ?? key}`, body: '（M3 实现包 E 补全说明和选项）',
    options: [{ id: 'continue', label: '继续', detail: '照原计划经营。' }], defaultOptionId: 'continue', ref: key,
  };
}

/** 'regulatory' 与 'worldMilestone' 决策的处理。【桩】接受任何已存在的选项，不产生效果。 */
export function resolveEventDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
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
    if (!silent) logEvent(s, 'world', `世界里程碑：${MILESTONE_LABELS[k]}`, 'info');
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
    logEvent(s, 'world', '监管减速：各国收紧前沿 AI 的训练与部署审批，前沿进展放慢', 'bad');
  } else if (gu !== null && t >= gu && hasKey(ev, 'gov') && !hasKey(ev, 'govEnd')) {
    ev.announced.push('govEnd');
    logEvent(s, 'world', '监管减速结束：前沿 AI 的审批恢复正常节奏', 'info');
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
