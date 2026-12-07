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
//   M5 地基注册（处理函数是桩，各包实现）：ending、frontierWarning → meta（D5）；vitaminOrder、defectRunaway、spaceTreaty → belt（A5）；
//   swarmCollision、mercuryOutcry → swarm（B5）；layerPlan、matterSource → brain（C5）；alignmentBrink → oversight（D5）。
//
// 【M2 的行为】stepEvents 每天检查排程（tick 顺序 1，在 companies 之前）：
// - 董事会：第一次在开局后一个间隔（阶段一 = 91 天，第二季度第一天），之后每个间隔一次，
//   开 'board' 决策（草稿 economy.makeBoardDecision）。开局的资本计划已经定好，所以第 0 天不开。
//   （M4 修复 G2，调度方 R-36）间隔按现实分钟定（BOARD_INTERVAL_MINUTES），排期时按当时所在阶段的流速折成游戏日（boardIntervalDays）：
//   阶段一、二 91 天（与原来的季度逐位相同），阶段三 182 天，阶段四 273 天，阶段五起 364 天。
// - 租约到期前 LEASE_DECISION_LEAD_DAYS：每份活跃租约开一次 'leaseExpiry'（草稿 compute.makeLeaseExpiryDecision）。
//   announced 里记 'lease:<id>' 防重复。
// - 模型发布：间隔 = MODEL_RELEASE_INTERVAL_DAYS × (1 ± MODEL_RELEASE_JITTER)，用 'release' 流抖动（按游戏日，不随阶段流速变，R-36）；
//   开 'modelRelease'（草稿 research.makeModelReleaseDecision）。
//   旧存档：nextBoardDay 存的是绝对日期，读档后已经排好的那一次董事会照旧在原日期开，开完排下一次时才按新间隔（不升存档版本）。
// - 世界线事件只记日志：世界层里程碑（world.state.ms 里新出现的键，只在世界层步进后的那一天检查；开局已有的键静默登记），
//   投资寒冬的开始与结束（isWinter 的跳变），监管减速的开始与结束（world.state.govUntil）。日志不透露隐藏参数（寒冬时长、
//   监管减速的结束日）。M2 的效果（融资变贵、估值打折、租金下跌）通过纯查询 isWinter(s) 给 economy、compute 读。
// - announced 防重复：'winter'、'winterEnd'、'gov'、'govEnd'、'ms:<键>'、'lease:<id>'。寒冬、监管减速在一条世界线上至多一次。
//   （M4 修复 G2）'stall:<项目 id>'：项目“缺钱停工”的日志已经记过（projects 经 setAnnouncedFlag 写，复工、完工、砍掉时清除）。
// - 目标密度：基础流速下每 1–2 分钟一个决策（DECISION_DENSITY_MINUTES）。
// 发射异常（launch）、项目节点（projects）由各自模块在发生时调用 openDecision。
//
// 【M3】
// - 世界线事件对游戏层的影响（PLAN「事件与风险」）：
//   · 监管减速：regulatorySlowdownFactor(s) 在减速期内返回 < 1 的倍数（研发与扩建速度），其余时间 1。读它的地方：
//     projects（项目推进速度）、ground（并网排队）、tech（科技树的研究速度）、research（Grok 自己的研究，对应世界层给前沿的减速）。
//   · 范式撞墙：世界模型里它只是把研发自动化的门槛 G_AR 抬高 1.5–3 倍（原型 world_v1.mjs），前沿并不停下来。游戏层不另加机制，
//     也不记日志：日志的触发时刻只能用隐藏参数（stall、G_AR）判断，等于把世界线告诉了玩家。玩家从信号面板里撞墙情景的概率、
//     以及研发自动化迟迟不来，自己判断。
// - 'regulatory'（监管裁决）：监管减速开始、满一年复审、研发自动化之后的审计听证各开一次；makeRegulatoryDecision 起草，
//   resolveEventDecision 处理。
// - 'worldMilestone'（世界里程碑带来的选择）：checkWorldMilestones 对 AR、AGI、ROB 在记日志之外开决策，
//   makeWorldMilestoneDecision 起草，resolveEventDecision 处理。
// - 离线推进在 src/save/offline.ts（同一个 tick.advance；离线报告读 log 的 seq 区间）。
// 随机流：'events'（地基之前就已存在、从未被抽过）。

import {
  BOARD_INTERVAL_MINUTES, BOARD_INTERVAL_MINUTES_LATE, DAYS_PER_WEEK, EVENT_LOG_CAP, LEASE_DECISION_LEAD_DAYS, MODEL_RELEASE_INTERVAL_DAYS, MODEL_RELEASE_INTERVAL_MINUTES_LATE, MODEL_RELEASE_JITTER, LATE_DECISION_PHASE,
  REG_AR_HEARING_DELAY_YEARS, REG_BASE_FACTOR, REG_BONUS_MAX, REG_BONUS_MIN, REG_COMPLY_COST_USD, REG_COMPLY_CREDIBILITY, REG_COMPLY_SHIFT_YEARS, REG_CRED_SPAN,
  REG_DEFY_BONUS, REG_DEFY_CREDIBILITY, REG_DEFY_FINE_USD, REG_FACTOR_MAX, REG_FACTOR_MIN, REG_FOLLOWUP_YEARS, REG_LOBBY_BONUS,
  REG_LOBBY_COST_USD, REG_LOBBY_FAIL_CREDIBILITY, REG_LOBBY_SUCCESS_P, WM_AGI_ANNOUNCE_CREDIBILITY, WM_AGI_SCRUTINY_BONUS,
  WM_AR_SAFETY_USD_PER_YEAR, WM_AR_SURGE_MULT, WM_ROB_EARLY_COST_USD, WM_ROB_EARLY_CREDIBILITY, DAYS_PER_YEAR, ROB_EARLY_LEAD_DAYS,
} from '../data/balance';
import { formatUsdZh, makeBoardDecision, trySpend } from './economy';
import { adjustCredibility } from './projects';
import { applyAction } from './actions';
import { makeLeaseExpiryDecision } from './compute';
import { makeModelReleaseDecision, recordResearchAutomationAnchor, resolveResearchDecision } from './research';
import { uniform } from './random';
import { daysForMinutes } from './pacing';
import type { MilestoneKey } from './world';
import type { EntityId } from './ids';
import type { ActionResult } from './actions';
import type { GameState, InitContext } from './state';

export type DecisionKind =
  | 'merger' | 'board' | 'leaseExpiry' | 'launchAnomaly' | 'projectMilestone' | 'modelRelease'
  // M3 新增：年终预测题（signals；答案是概率，用 answerForecast 行动回答，'skip' 选项 = 不作答）、监管裁决与世界里程碑带来的选择
  // （events 自己）、对齐事故（oversight）。
  | 'forecastQuestion' | 'regulatory' | 'worldMilestone' | 'alignmentIncident'
  // M4 新增（阶段二起才会出现）：壳层碰撞级联与太阳风暴（orbital，'orbit' 流）、Terafab 良率爬坡（chips）、
  // Optimus 召回（optimus，'optimus' 流）。处理函数见 actions.DECISION_HANDLERS，各在所属模块里实现。
  | 'kesslerCascade' | 'solarStorm' | 'terafabYield' | 'optimusRecall'
  // M5 地基注册（阶段四起才会出现；对齐临界见 D5b 3.3.3）：结局、地球配套、缺陷失控、戴森群碰撞、计算层规划、物质来源、前沿预警、
  // 太空条约、水星抗议、对齐临界。处理函数见 actions.DECISION_HANDLERS（地基里是桩）；草稿各包写，地基只有 stubDecisionDraft。
  | 'ending' | 'vitaminOrder' | 'defectRunaway' | 'swarmCollision' | 'layerPlan' | 'matterSource' | 'frontierWarning'
  | 'spaceTreaty' | 'mercuryOutcry' | 'alignmentBrink';

/** M5 地基注册的十个决策种类（顺序同上）。 */
export const M5_DECISION_KINDS = [
  'ending', 'vitaminOrder', 'defectRunaway', 'swarmCollision', 'layerPlan', 'matterSource', 'frontierWarning',
  'spaceTreaty', 'mercuryOutcry', 'alignmentBrink',
] as const satisfies readonly DecisionKind[];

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

/**
 * M5 地基：新决策种类的桩草稿（一个“知道了”选项；正文与选项由各包写自己的 makeXDecision 替换）。测试与界面预览用；
 * 地基里没有任何地方开这些决策。
 */
export function stubDecisionDraft(kind: DecisionKind, ref: string | null = null): DecisionDraft {
  return {
    kind, title: kind, body: '（地基桩：这个决策的正文与选项还没有实现）',
    options: [{ id: 'ok', label: '知道了', detail: '' }], defaultOptionId: 'ok', ref,
  };
}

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
  /** 下一次董事会的日子（阶段一、二每季度一次，阶段三起按现实分钟折算后更稀，见 boardIntervalDays）。 */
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
  /**
   * （M5 P5）公开的世界线事件宣布时世界层已经推进的周数（world.steps）：键与 announced 相同（'winter'、'winterEnd'、'gov'、'ms:<键>'），
   * 宣布时登记（含开局静默登记的里程碑）。信号面板的公开事件读它（selectors.publicWorldEvents）。旧存档读档时由
   * selectors.reconstructPublicWeeks 从世界层的状态还原（save/codec.ts）。
   */
  publicWeeks: Record<string, number>;
}

export function initEvents(_ctx: InitContext): EventsState {
  return {
    pending: null, queue: [], log: [], nextLogSeq: 1, nextDecisionId: 1, nextBoardDay: -1, nextModelReleaseDay: -1, announced: [], regShiftYears: 0, regBonus: 0, govSeenT: null,
    publicWeeks: {},
  };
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
 * [REG_FACTOR_MIN, REG_FACTOR_MAX]。读取点：projects.stepProjects（项目推进速度）、ground（并网排队时长）、tech（科技树的研究速度）、
 * research（Grok 自己的研究）。
 * 不向界面透露减速何时结束（只有日志）。
 */
export function regulatorySlowdownFactor(s: GameState): number {
  if (!regulationActive(s)) return 1;
  const f = REG_BASE_FACTOR + (s.events.regBonus ?? 0) + (REG_CRED_SPAN * (s.projects.credibility - 50)) / 50;
  return f < REG_FACTOR_MIN ? REG_FACTOR_MIN : f > REG_FACTOR_MAX ? REG_FACTOR_MAX : f;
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
      body: 'AI 能力跨过通用机器人门槛：机器人可以不靠遥操作、自己干活了。现在提前布局，还是再观望一阵？',
      options: [
        { id: 'wait', label: '观望', detail: `不花钱，等软件和供应链自己成熟：月面的机器人还要约 ${ROB_EARLY_LEAD_DAYS} 天才能完全自主，这之前靠地球遥操作。` },
        { id: 'early', label: '提前布局', detail: `现在投入 ${formatUsdZh(WM_ROB_EARLY_COST_USD)} 预订产线和供应链：信誉 +${WM_ROB_EARLY_CREDIBILITY}，月面的机器人马上完全自主（比观望早约 ${ROB_EARLY_LEAD_DAYS} 天）。` },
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
  ev.regBonus = Math.min(REG_BONUS_MAX, Math.max(REG_BONUS_MIN, (ev.regBonus ?? 0) + d));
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

/**
 * 世界层里程碑的中文说明（日志用）。快照键（G2028、capShare 等）不记；C0 与 ROUTINE50 是同一个条件，只记后者。
 * 世界太空段的 K1、K2 不记（修复包 G5，调度方 R-34）：一条日志就把太空段的倍增时间告诉玩家，叙事上也和“玩家就是太空工业”矛盾；
 * 世界太空段只在推演模式与揭晓页出现，它和玩家的关系由 M5 定。旧存档 announced 里留着的 'ms:K1'、'ms:K2' 没有代码读，无害。
 */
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

/**
 * （M4 修复 G2，R-38）给别的模块用的“这件事已经记过日志”标记：announced 里的 prefix + id（projects 用 'stall:<项目 id>' 让
 * “缺钱停工”只记一次）。查询不拼字符串（热路径不分配）。
 */
export function announcedFlag(s: GameState, prefix: string, id: string): boolean {
  return hasAnnounced(s.events, prefix, id);
}

/** 设置或清除上面的标记（只在状态变化时才拼字符串、改数组；调用方负责在事情结束时清除，数组才有上限）。 */
export function setAnnouncedFlag(s: GameState, prefix: string, id: string, on: boolean): void {
  const ev = s.events;
  if (hasAnnounced(ev, prefix, id) === on) return;
  if (on) ev.announced.push(prefix + id);
  else ev.announced.splice(ev.announced.indexOf(prefix + id), 1);
}

/**
 * 董事会的间隔，游戏日（R-36）：阶段一至三按 BOARD_INTERVAL_MINUTES，阶段 ≥ LATE_DECISION_PHASE 按 BOARD_INTERVAL_MINUTES_LATE（M5 二波 DEN，Q-10），
 * 按 phase 阶段的流速（倍速 ×1，阶段四起再乘 paceScale）折算，取整、至少 1 天。
 * 阶段一、二 91（与原来的季度逐位相同），阶段三 182；阶段四起随流速与 paceScale 变。paceScale 默认 1（阶段一至三不乘，与 M4 逐位相同）。
 * 排期和董事会的标题（economy）都读它。
 */
export function boardIntervalDays(phase: number, paceScale = 1): number {
  const minutes = phase >= LATE_DECISION_PHASE ? BOARD_INTERVAL_MINUTES_LATE : BOARD_INTERVAL_MINUTES;
  return Math.max(1, Math.round(daysForMinutes(minutes, phase, paceScale)));
}

/** “发布决策”的最小间隔，游戏日（阶段 ≥ LATE_DECISION_PHASE）：MODEL_RELEASE_INTERVAL_MINUTES_LATE 个基础分钟，按流速与 paceScale 折算。 */
export function releaseDecisionIntervalDays(phase: number, paceScale = 1): number {
  return Math.max(1, Math.round(daysForMinutes(MODEL_RELEASE_INTERVAL_MINUTES_LATE, phase, paceScale)));
}

/** 下一次模型更新距今的天数（'release' 流抖动）。 */
function nextModelReleaseGap(s: GameState): number {
  const u = uniform(s.rng, 'release');
  return Math.max(1, Math.round(MODEL_RELEASE_INTERVAL_DAYS * (1 - MODEL_RELEASE_JITTER + 2 * MODEL_RELEASE_JITTER * u)));
}

/** announced 里「上一次弹出某种限频决策的游戏日」记号的公共实现（例如 'relDec:<日>'、'stormDec:<日>'）；没有为 null。 */
function lastTaggedDay(ev: EventsState, prefix: string): number | null {
  const a = ev.announced;
  for (let i = 0; i < a.length; i++) if (a[i].startsWith(prefix)) return Number(a[i].slice(prefix.length));
  return null;
}

function markTaggedDay(ev: EventsState, prefix: string, day: number): void {
  const a = ev.announced;
  for (let i = 0; i < a.length; i++) if (a[i].startsWith(prefix)) { a[i] = prefix + day; return; }
  a.push(prefix + day);
}

const RELEASE_DECISION_PREFIX = 'relDec:';
const lastReleaseDecisionDay = (ev: EventsState): number | null => lastTaggedDay(ev, RELEASE_DECISION_PREFIX);
const markReleaseDecision = (ev: EventsState, day: number): void => markTaggedDay(ev, RELEASE_DECISION_PREFIX, day);

const STORM_DECISION_PREFIX = 'stormDec:';

/**
 * （M5 二波 DEN 续，调度方）地球轨道太阳风暴（orbital.ts，ref = null）与水星耀斑（swarm.ts，ref = SWARM_FLARE_REF）共用同一个
 * “上一次弹出风暴决策”的游戏日（announced 的 'stormDec:<日>'，不加存档字段）与同一个限频窗口判断：两种风暴合起来算一个限频。
 */
export const lastStormDecisionDay = (ev: EventsState): number | null => lastTaggedDay(ev, STORM_DECISION_PREFIX);
export const markStormDecisionDay = (ev: EventsState, day: number): void => markTaggedDay(ev, STORM_DECISION_PREFIX, day);

/** 待决或排队里是否已经有一个这种 kind 的决策（任意 ref）：避免同一限频窗口里再弹一次。 */
export function decisionOfKindWaiting(s: Readonly<GameState>, kind: DecisionKind): boolean {
  const ev = s.events;
  if (ev.pending !== null && ev.pending.kind === kind) return true;
  const q = ev.queue;
  for (let i = 0; i < q.length; i++) if (q[i].kind === kind) return true;
  return false;
}

/**
 * 一次模型更新到点（M5 二波 DEN，Q-10：“模型更新”与“发布决策”拆开）。排期（nextModelReleaseDay、'release' 流）不变，Grok 的能力轨迹也不变：
 * 阶段一至三每次更新都弹发布决策（与 M4 逐位相同）；阶段 ≥ LATE_DECISION_PHASE 只有距上一次发布决策满 MODEL_RELEASE_INTERVAL_MINUTES_LATE
 * 个基础分钟（折成游戏日）才弹，其余的更新按默认选项“现在发布”自动处理（经 resolveResearchDecision，日志照记）。
 */
function modelUpdateDue(s: GameState): void {
  const ev = s.events;
  if (s.phase.current < LATE_DECISION_PHASE) { openDecision(s, makeModelReleaseDecision(s)); return; }
  const last = lastReleaseDecisionDay(ev);
  if (last === null || s.day - last >= releaseDecisionIntervalDays(s.phase.current, s.replication.paceScale)) {
    markReleaseDecision(ev, s.day);
    openDecision(s, makeModelReleaseDecision(s));
    return;
  }
  const d = makeModelReleaseDecision(s);
  resolveResearchDecision(s, { ...d, id: 'auto', openedDay: s.day } as Decision, d.defaultOptionId);
}

function checkWorldMilestones(s: GameState, silent: boolean): void {
  const ms = s.world.state.ms, ev = s.events;
  for (let i = 0; i < MILESTONE_KEYS.length; i++) {
    const k = MILESTONE_KEYS[i];
    if (ms[k] === undefined || hasAnnounced(ev, 'ms:', k)) continue;
    ev.announced.push('ms:' + k);
    ev.publicWeeks['ms:' + k] = s.world.steps;   // M5 P5：宣布时登记周数
    if (k === 'AR') recordResearchAutomationAnchor(s);   // 修复包 G5b：公开那天的快照前沿 G 记成玩家这一侧的 G_AR（research.ts【信息边界】）
    if (silent) continue;
    if (k === 'ROB') ev.announced.push('robPending'); // M4-I：月面机器人要等 'robEarly' 或 'robAdopted' 才完全自主（见 checkWorldEvents）
    logEvent(s, 'world', `世界里程碑：${MILESTONE_LABELS[k]}`, 'info');
    if (MILESTONE_DECISION_KEYS.includes(k)) openDecision(s, makeWorldMilestoneDecision(s, k));
  }
}

function checkWorldEvents(s: GameState): void {
  const ev = s.events;
  const w = isWinter(s);
  if (w && !hasKey(ev, 'winter')) {
    ev.announced.push('winter');
    ev.publicWeeks.winter = s.world.steps;   // M5 P5：宣布时登记周数
    logEvent(s, 'world', '投资寒冬开始：资本市场转冷，估值打折、增发折价和发债利率上升，算力租金下跌', 'bad');
  } else if (!w && hasKey(ev, 'winter') && !hasKey(ev, 'winterEnd')) {
    ev.announced.push('winterEnd');
    ev.publicWeeks.winterEnd = s.world.steps;
    logEvent(s, 'world', '投资寒冬结束：融资环境恢复正常', 'good');
  }
  const gu = s.world.state.govUntil, t = s.world.reading.t;
  if (gu !== null && t < gu && !hasKey(ev, 'gov')) {
    ev.announced.push('gov');
    ev.govSeenT = t;
    ev.publicWeeks.gov = s.world.steps;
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
  // M4-I：ROB 公开满 ROB_EARLY_LEAD_DAYS 天，月面机器人不靠遥操作也能完全自主（ROB 决策选“提前布局”的，'robEarly' 当时就到了）。
  // lunar.lunarAutonomy 只读 announced：'robPending' 之后要等 'robEarly' 或 'robAdopted'。
  const robT = s.world.state.ms.ROB;
  if (robT !== undefined && hasKey(ev, 'robPending') && !hasKey(ev, 'robAdopted') && t >= robT + ROB_EARLY_LEAD_DAYS / DAYS_PER_YEAR) {
    ev.announced.push('robAdopted');
    if (!hasKey(ev, 'robEarly')) logEvent(s, 'world', '通用机器人的软件和供应链成熟了：月面作业不再靠地球遥操作', 'info');
  }
  // 范式撞墙不记日志（见文件头）。
}

/** 每日事件排程（tick 顺序 1）。见文件头。 */
export function stepEvents(s: GameState): void {
  const ev = s.events;
  // 排程初始化（第一次调用）：开局已有的里程碑静默登记。
  if (ev.nextBoardDay < 0) ev.nextBoardDay = s.day + boardIntervalDays(s.phase.current, s.replication.paceScale);
  if (ev.nextModelReleaseDay < 0) ev.nextModelReleaseDay = s.day + nextModelReleaseGap(s);
  if (s.day === 0) checkWorldMilestones(s, true);

  // 董事会（间隔按现在所在阶段的流速折算；旧存档里排好的那一次照旧，下一次起按新规则）
  if (s.day >= ev.nextBoardDay) {
    const gap = boardIntervalDays(s.phase.current, s.replication.paceScale);
    while (ev.nextBoardDay <= s.day) ev.nextBoardDay += gap;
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
    modelUpdateDue(s);
  }
  // 世界线事件（世界层每 7 天走一步；步进后的第一天检查里程碑）
  if (s.day > 0 && s.day % DAYS_PER_WEEK === 0) checkWorldMilestones(s, false);
  checkWorldEvents(s);
}
