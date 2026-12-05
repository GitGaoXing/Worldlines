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
//   projectMilestone → projects，modelRelease → research。
//
// 【M2 应有的行为】（实现者：events 包）stepEvents 每天检查排程：
// - 季度董事会（BOARD_INTERVAL_DAYS）：开 'board' 决策（选项由 economy 定义的资本分配预设）。
// - 租约到期前 LEASE_DECISION_LEAD_DAYS：开 'leaseExpiry'（续约 / 涨价 / 收回自用；compute 处理）。
// - 世界线事件：投资寒冬（params.winter / winterStart / winterLen）、监管减速（world.state.govUntil）在开始时记日志，
//   M2 的效果（融资变贵、租金下跌）通过本模块导出的纯查询 isWinter(s) 等给 economy、compute 读。
// - 模型发布（MODEL_RELEASE_INTERVAL_DAYS，用 'events' 随机流抖动）：开 'modelRelease'。
// - 目标密度：基础流速下每 1–2 分钟一个决策（DECISION_DENSITY_MINUTES）。
// 发射异常（launch）、项目节点（projects）由各自模块在发生时调用 openDecision。

import { EVENT_LOG_CAP } from '../data/balance';
import type { GameState, InitContext } from './state';

export type DecisionKind = 'merger' | 'board' | 'leaseExpiry' | 'launchAnomaly' | 'projectMilestone' | 'modelRelease';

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
  nextDecisionId: number;
  /** 下一次季度董事会的日子。 */
  nextBoardDay: number;
  /** 下一次模型发布的日子。 */
  nextModelReleaseDay: number;
  /** 已经宣布过的世界线事件（避免重复记日志）：'winter'、'gov'…… */
  announced: string[];
}

export function initEvents(_ctx: InitContext): EventsState {
  return { pending: null, queue: [], log: [], nextDecisionId: 1, nextBoardDay: -1, nextModelReleaseDay: -1, announced: [] };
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
  log.push({ day: s.day, kind, text, tone });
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

// ============================================================================
// 每日步进
// ============================================================================

/** 【STUB】每日事件排程（tick 顺序 1）。M2 应做的见文件头。现在什么都不做。 */
export function stepEvents(_s: GameState): void {
  // 实现者：董事会、租约到期、世界线事件、模型发布。
}
