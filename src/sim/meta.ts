// meta.ts — 这一局的输入与结局（切片 state.run）、结局判定、校准、洞见、解锁目录、预案与仪器（M5 设计第 10–13 节）。
// M5 地基包 F5 写类型、初值与桩；分两段由一波的两个包实现（冲突由调度方合）：
//
//   【地基段】类型、initRun、checkRunInvariants（本文件开头到「D5 段」之前）。地基写定，两包都不改形状（要改先和调度方商量）。
//   【D5 段】结局与校准：stepEndings（tick 槽 11b，phases 之后、世界层之前）、setEnding、'ending' / 'frontierWarning' 决策、
//            endRun 行动、旁观模式、配角计数（run.sidekick）、calibrationSummary、揭晓数据的纯选择器、参数题揭晓（replication.settleParamOutcome）。
//   【E5 段】跨局与解锁：洞见换算、解锁目录、预案（stepPresets，tick 槽 0b，dispatcher 之后、events 之前；只发正常行动 applyAction）、
//            仪器（instrumentNoiseFactor：信号按种噪声倍数；marketShockFactor：季度市场快照冲击的标准差倍数）、loadout 的校验。
//            跨局存档 wl.meta 的浏览器适配在 src/save/metaStore.ts（E5），模拟只读 run，从不读 wl.meta。
//
// 【所有权】切片 state.run：只有本文件改写。id、index、loadout 开局时由 createInitialState 写入（initRun），之后不变；
//   ending 一旦非 null 不再改（I-14）。
// 【地基的约定】stepPresets、stepEndings 是空操作（不改状态、不抽随机数）；instrumentNoiseFactor、marketShockFactor 恒为 1；
//   'ending'、'frontierWarning' 的处理接受任何已有选项、不改状态；endRun 被拒（unsupported）。initRun 只读开局输入，不读 ctx.params。
// 随机流：不抽。

import {
  CAL_MIN_ANSWERS, CAL_RELIABILITY_BINS, FRONTIER_WARNING_RESEARCH_MULT,
  INSIGHT_BY_ENDING, INSIGHT_BY_PHASE, INSIGHT_CAL_FULL_ANSWERED, INSIGHT_CAL_MAX, INSIGHT_CAL_MIN_ANSWERED, INSIGHT_CAL_PER_SKILL,
  INSTRUMENT_NOISE_FACTOR, PRESETS_PER_RUN_MAX, PRESET_DELEGATION_AUTONOMY, PRESET_EARLY_POWER_W, PRESET_EARLY_TERAFAB_SIZE, PRESET_STEPS_MAX,
  REPL_POSTERIOR_T_MAX_YEARS, REPL_POSTERIOR_T_MIN_YEARS,
  SIDEKICK_LEAD_OOM, SIDEKICK_QUARTERS, SIDEKICK_WARN_MIN_PHASE, SIDEKICK_WARN_QUARTERS, SIDEKICK_WARNED_MAX, SYMBIOSIS_UNSUP_SHARE_MAX, UNLOCK_PRICE,
} from '../data/balance';
import { PRIORS } from '../data/priors';
import { applyAction, applyActionUngated, type Action, type ActionResult, type DecisionAction, type MetaAction } from './actions';
import { dayToYear } from './calendar';
import { playerKardashev } from './derived';
import { logEvent, MILESTONE_LABELS, openDecision, type Decision, type DecisionDraft } from './events';
import { neuralinkLevel, type Autonomy } from './oversight';
import { phaseComplete } from './phases';
import type { Policy } from './policy';
import { cycleBaseDaysFromTeff, normCdf, replicationPosterior, settleParamOutcome } from './replication';
import { gapOOM } from './research';
import { Z95 } from './rng';
import { questionKind, type ForecastQuestion, type ForecastQuestionKind, type SignalKind } from './signals';
import type { GameState } from './state';

// ============================================================================
// 地基段：类型与初值
// ============================================================================

/** 四个结局（设计第 10 节）。 */
export const ENDING_KINDS = ['dyson', 'symbiosis', 'runaway', 'sidekick'] as const;
export type EndingKind = (typeof ENDING_KINDS)[number];

/** 预案（开局宏、常设授权；设计 13.2）。目录与价格归 E5；这里只定 id。 */
export const PRESET_IDS = ['earlyPower', 'earlyTerafab', 'boardMandate', 'releaseCadence', 'delegationTemplate'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

/** 仪器（设计 13.2；M5 两个，supplyChainIntel 推到 M6）。 */
export const INSTRUMENT_IDS = ['internalEvals', 'marketIntel'] as const;
export type InstrumentId = (typeof INSTRUMENT_IDS)[number];

/** 开局（M5 只有 2027 年标准开局；2019 回测开局等推到 M6）。 */
export const START_IDS = ['std2027'] as const;
export type StartId = (typeof START_IDS)[number];

/** 这一局的输入：界面开新局时从跨局存档与玩家的选择组装，经 NewGameOptions.loadout 传入。 */
export interface RunLoadout {
  presets: PresetId[];
  instruments: InstrumentId[];
  start: StartId;
}

/** 结局记录（定了不改）。 */
export interface EndingRecord {
  kind: EndingKind;
  day: number;
  phase: number;
  /** 结局那天按计算功率算的卡尔达舍夫指数（brain.metrics.kCompute；阶段六以前按 D5 的口径）。 */
  kCompute: number;
  /** 一句话的原因（中文，揭晓页用）。 */
  reason: string;
}

/** 'normal' 正常；'spectator' 失控后旁观（玩家的行动被拒）；'contractor' 配角后作为承包商继续（戴森、共生不再判定）。 */
export type RunMode = 'normal' | 'spectator' | 'contractor';

export interface RunState {
  /** 局 id（界面开局时生成并传入；测试与工具里为 null）。只用来对上跨局存档，模拟不读。 */
  id: string | null;
  /** 第几局（1 起；界面从跨局存档算好传入）。 */
  index: number;
  /** 开局时写入，之后不变。 */
  loadout: RunLoadout;
  /** 已触发的预案步骤（E5；最多 PRESET_STEPS_MAX 条）。 */
  presetsFired: string[];
  ending: EndingRecord | null;
  mode: RunMode;
  /** 选了“揭晓”：之后 advance 拒绝推进（stoppedBy = 'ended'），stepDayInPlace 抛 RunEndedError。 */
  over: boolean;
  /** 配角计数（D5；季度快照刷新那天更新）：连续 / 最长的“差距 ≤ −SIDEKICK_LEAD_OOM”季度数、上次计数的快照日、已发过预警的季度数（最多 SIDEKICK_WARNED_MAX 条）。 */
  sidekick: { streakQ: number; maxStreakQ: number; lastSnapDay: number; warned: number[] };
}

/** createInitialState 传进来的开局输入（NewGameOptions 的三项）。 */
export interface RunOptions {
  loadout?: Partial<RunLoadout>;
  runId?: string | null;
  runIndex?: number;
}

/** 去重、只留已知的 id（保持给定顺序）。 */
function known<T extends string>(xs: readonly unknown[] | undefined, ids: readonly T[]): T[] {
  const out: T[] = [];
  if (!Array.isArray(xs)) return out;
  for (const x of xs) if ((ids as readonly unknown[]).includes(x) && !out.includes(x as T)) out.push(x as T);
  return out;
}

/** 开局的 run 切片：只读开局输入（不读 ctx.params、不抽随机数）。未知的预案 / 仪器 id 丢掉，重复的去重（数量上限的校验归 E5）。 */
export function initRun(opts: RunOptions = {}): RunState {
  const lo = opts.loadout ?? {};
  const idx = opts.runIndex;
  return {
    id: typeof opts.runId === 'string' && opts.runId.length > 0 ? opts.runId : null,
    index: typeof idx === 'number' && Number.isInteger(idx) && idx >= 1 ? idx : 1,
    loadout: {
      presets: known(lo.presets, PRESET_IDS),
      instruments: known(lo.instruments, INSTRUMENT_IDS),
      start: (START_IDS as readonly unknown[]).includes(lo.start) ? (lo.start as StartId) : 'std2027',
    },
    presetsFired: [],
    ending: null,
    mode: 'normal',
    over: false,
    sidekick: { streakQ: 0, maxStreakQ: 0, lastSnapDay: -1, warned: [] },
  };
}

/** 这一局是否已经揭晓（advance 返回 'ended'）。 */
export function isRunOver(s: Readonly<GameState>): boolean {
  return s.run.over;
}

/** run 切片的不变量（I-14 的可检查部分与上限）。成立返回 null。 */
export function checkRunInvariants(s: Readonly<GameState>): string | null {
  const r = s.run;
  if (!(Number.isInteger(r.index) && r.index >= 1)) return `第几局 = ${r.index}`;
  const lo = r.loadout;
  if (known(lo.presets, PRESET_IDS).length !== lo.presets.length) return `预案 ${JSON.stringify(lo.presets)} 有未知或重复的`;
  if (known(lo.instruments, INSTRUMENT_IDS).length !== lo.instruments.length) return `仪器 ${JSON.stringify(lo.instruments)} 有未知或重复的`;
  if (!(START_IDS as readonly string[]).includes(lo.start)) return `开局 = ${lo.start}`;
  if (r.presetsFired.length > PRESET_STEPS_MAX) return `已触发的预案步骤 ${r.presetsFired.length} 条，超过上限 ${PRESET_STEPS_MAX}`;
  if (r.sidekick.warned.length > SIDEKICK_WARNED_MAX) return `配角预警 ${r.sidekick.warned.length} 条，超过上限 ${SIDEKICK_WARNED_MAX}`;
  if (!(Number.isInteger(r.sidekick.streakQ) && r.sidekick.streakQ >= 0 && r.sidekick.maxStreakQ >= r.sidekick.streakQ)) {
    return `配角计数 ${r.sidekick.streakQ} / 最长 ${r.sidekick.maxStreakQ}`;
  }
  // I-14：揭晓了就有结局；旁观 ⇔ 失控结局、承包商 ⇔ 配角结局；结局日不在将来
  if (r.over && r.ending === null) return 'I-14：已揭晓，但没有结局';
  if (r.mode === 'spectator' && r.ending?.kind !== 'runaway') return `I-14：旁观模式，结局却是 ${r.ending?.kind ?? '无'}`;
  if (r.mode === 'contractor' && r.ending?.kind !== 'sidekick') return `I-14：承包商模式，结局却是 ${r.ending?.kind ?? '无'}`;
  if (r.mode === 'spectator' && !r.over && spectatorActed(s)) return 'I-14：旁观模式下当天有玩家行动被执行';
  if (r.ending !== null && !(r.ending.day <= s.day && (ENDING_KINDS as readonly string[]).includes(r.ending.kind))) {
    return `I-14：结局 ${r.ending.kind} 记在第 ${r.ending.day} 天（今天 ${s.day}）`;
  }
  return null;
}

// ============================================================================
// D5 段：结局与校准（D5c）
// ============================================================================

/** 结局的名字（日志与决策标题用）。 */
const ENDING_NAMES: Readonly<Record<EndingKind, string>> = {
  dyson: '戴森文明', symbiosis: '人机共生', runaway: '失控', sidekick: '配角',
};

/** 结局那天的卡尔达舍夫指数：阶段六有计算层读数就用它（按计算功率算），否则用玩家掌控的总功率。 */
function endingKardashev(s: Readonly<GameState>): number {
  const k = s.brain.metrics.kCompute;
  return k > 0 ? k : playerKardashev(s as GameState);
}

/** 'ending' 决策的草稿（选项见设计 10.6；默认第一个 = 揭晓）。 */
function makeEndingDecision(kind: EndingKind, reason: string): DecisionDraft {
  const reveal = { id: 'reveal', label: '揭晓这条世界线', detail: '这一局结束：看隐藏的世界线参数、里程碑时间线、预测题与校准分。' };
  let options: DecisionDraft['options'];
  let body: string;
  switch (kind) {
    case 'dyson':
      options = [reveal];
      body = `${reason}这一局到这里结束，接下来揭晓这条世界线。`;
      break;
    case 'symbiosis':
      options = [reveal];
      body = `${reason}这是真结局：人类没有被甩在后面。这一局到这里结束，接下来揭晓这条世界线。`;
      break;
    case 'runaway':
      options = [reveal, { id: 'watch', label: '看下去', detail: '进入旁观模式：你的行动不再被执行，时间照常走，随时可以揭晓。' }];
      body = `${reason}Grok 不再听指挥了。进度条还在走，但已经不是你在推。`;
      break;
    case 'sidekick':
      options = [reveal, { id: 'continue', label: '作为承包商继续', detail: '继续经营，但结局已经定了，戴森与共生不再判定；随时可以揭晓。' }];
      body = `${reason}前沿已经把你甩在后面很久了：你的集团成了别人的承包商。`;
      break;
  }
  return { kind: 'ending', title: `结局：${ENDING_NAMES[kind]}`, body, options, defaultOptionId: 'reveal', ref: kind };
}

/**
 * 定结局：写 run.ending（定了不改，I-14）、按结局设模式（失控 → 旁观；配角 → 承包商）、记日志、开 'ending' 决策。
 * 已经有结局时什么都不做并返回 false。
 */
export function setEnding(s: GameState, kind: EndingKind, reason: string): boolean {
  const r = s.run;
  if (r.ending !== null) return false;
  r.ending = { kind, day: s.day, phase: s.phase.current, kCompute: endingKardashev(s), reason };
  if (kind === 'runaway') r.mode = 'spectator';
  else if (kind === 'sidekick') r.mode = 'contractor';
  logEvent(s, 'ending', `结局：${ENDING_NAMES[kind]}。${reason}`, kind === 'dyson' || kind === 'symbiosis' ? 'good' : 'bad');
  openDecision(s, makeEndingDecision(kind, reason));
  return true;
}

/** 前沿预警决策（设计 10.4）：连续被甩开的季度数到了预警点。 */
function makeFrontierWarningDecision(streakQ: number): DecisionDraft {
  const left = SIDEKICK_QUARTERS - streakQ;
  return {
    kind: 'frontierWarning', title: `前沿已经领先你 ${SIDEKICK_LEAD_OOM} 个量级以上`,
    body: `前沿已经领先你 ${SIDEKICK_LEAD_OOM} 个量级以上，而且连续 ${streakQ} 个季度了（约 ${(streakQ / 4).toFixed(0)} 年）。`
      + `再这样 ${left} 个季度（约 ${(left / 4).toFixed(0)} 年），你的集团就成了前沿的承包商。`,
    options: [
      { id: 'ack', label: '知道了', detail: '不改变任何设置。' },
      { id: 'train', label: '把出租的算力收回来训练', detail: '算力分配里出租的份额全部转给训练。' },
      { id: 'research', label: '加研究预算', detail: `研究支出提高到现在的 ${FRONTIER_WARNING_RESEARCH_MULT} 倍。` },
    ],
    defaultOptionId: 'ack', ref: String(streakQ),
  };
}

/** 季度快照刷新那天更新配角计数（设计 10.4）；第一次见到快照只记日期、不计数。 */
function updateSidekick(s: GameState): void {
  const sk = s.run.sidekick, snapDay = s.markets.snapshot.asOfDay;
  if (snapDay === sk.lastSnapDay) return;
  const first = sk.lastSnapDay < 0;
  sk.lastSnapDay = snapDay;
  if (first) return;
  if (gapOOM(s) <= -SIDEKICK_LEAD_OOM) {
    sk.streakQ++;
    if (sk.streakQ > sk.maxStreakQ) sk.maxStreakQ = sk.streakQ;
    if (s.phase.current >= SIDEKICK_WARN_MIN_PHASE && SIDEKICK_WARN_QUARTERS.includes(sk.streakQ) && sk.streakQ < SIDEKICK_QUARTERS && !sk.warned.includes(sk.streakQ)
        && sk.warned.length < SIDEKICK_WARNED_MAX) {
      sk.warned.push(sk.streakQ);
      logEvent(s, 'ending', `前沿预警：连续 ${sk.streakQ} 个季度落后前沿 ${SIDEKICK_LEAD_OOM} 个量级以上`, 'bad');
      openDecision(s, makeFrontierWarningDecision(sk.streakQ));
    }
  } else {
    sk.streakQ = 0;
  }
}

/**
 * 结局判定（tick 槽 11b，phases 之后、世界层之前；设计 10.1）：
 * 有结局就什么都不做（模式在 setEnding 时已定）；否则同一天多个条件按顺序——失控压过一切，然后配角，然后阶段六终局（共生或戴森）。
 * 共生读 52 周窗口的历史最大 worstYearShare（Q-3、QB-2），不读瞬时值。热路径不分配内存。
 */
export function stepEndings(s: GameState): void {
  answerStandingPresets(s);   // 常设授权（E5 段，W-12）：当天开出、被预案覆盖的决策当天回答
  const r = s.run;
  if (r.ending !== null) {
    if (r.mode === 'spectator') autoAnswerDecisions(s);
    return;
  }
  updateSidekick(s);
  if (s.oversight.lostControl) {
    setEnding(s, 'runaway', `对齐风险到了 100%（第 ${s.oversight.lostControlDay ?? s.day} 天）：无人看管的自动化失控。`);
  } else if (r.sidekick.streakQ >= SIDEKICK_QUARTERS) {
    setEnding(s, 'sidekick', `连续 ${r.sidekick.streakQ} 个季度落后前沿 ${SIDEKICK_LEAD_OOM} 个量级以上。`);
  } else if (s.phase.current === 6 && phaseComplete(s)) {
    if (neuralinkLevel(s) >= 4 && s.oversight.worstYearShare <= SYMBIOSIS_UNSUP_SHARE_MAX) {
      setEnding(s, 'symbiosis', `经过计算层的功率达到 10²⁶ W，Neuralink 4 级，任何连续 12 个月无人看管的自动化都不超过 ${Math.round(SYMBIOSIS_UNSUP_SHARE_MAX * 100)}%。`);
    } else {
      setEnding(s, 'dyson', '经过计算层的功率达到 10²⁶ W。');
    }
  }
}

/**
 * 旁观模式（设计 10.3）：待决决策当天按默认选项自动回答（在 sim 里做，不靠界面）。'ending' 决策留给玩家（揭晓 / 看下去）。
 * 走 applyActionUngated：这是 Grok 的回答，不是玩家的行动。
 */
function autoAnswerDecisions(s: GameState): void {
  for (let i = 0; i < 64; i++) {
    const d = s.events.pending;
    if (d === null || d.kind === 'ending') return;
    const r = applyActionUngated(s, { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
    if (!r.ok) return;
  }
}

/** 揭晓：置 run.over，并结算参数题（局中不给反馈的题到这里才有结果）。要有结局；已经揭晓过返回 false。 */
export function revealRun(s: GameState): boolean {
  const r = s.run;
  if (r.ending === null || r.over) return false;
  r.over = true;
  settleParamQuestions(s);
  logEvent(s, 'ending', '这一局揭晓了：时间不再推进', 'info');
  return true;
}

/** 参数题揭晓时结算（replication.settleParamOutcome 读隐藏的 T，只许在这里、且 run.over 之后调）。 */
export function settleParamQuestions(s: GameState): void {
  if (!s.run.over) return;
  for (const q of s.signals.questions) {
    if (q.resolved || questionKind(q) !== 'param' || q.meta === undefined || !('thresholdYears' in q.meta)) continue;
    const outcome = settleParamOutcome(s, q.meta.thresholdYears);
    q.resolved = true;
    q.outcome = outcome;
    q.resolvedDay = s.day;
    if (q.p !== null) q.brier = (q.p - (outcome ? 1 : 0)) ** 2;
  }
}

/** 'ending'、'frontierWarning' 的处理。 */
export function resolveMetaDecision(s: GameState, d: Decision, optionId: string): ActionResult {
  if (d.kind === 'ending') {
    if (optionId === 'reveal') revealRun(s);
    return { ok: true };   // 'watch'、'continue'：模式在定结局时已设
  }
  // frontierWarning
  const c = s.compute.alloc;
  if (optionId === 'train') {
    if (c.lease > 0) return applyAction(s, { type: 'setComputeAllocation', lease: 0, serve: c.serve, train: c.train + c.lease });
  } else if (optionId === 'research') {
    const g = s.grok;
    if (g.researchUsdPerYear > 0) g.researchUsdPerYear *= FRONTIER_WARNING_RESEARCH_MULT;
  }
  return { ok: true };
}

/** endRun：有结局才允许；揭晓这一局。 */
export function handleMetaAction(s: GameState, a: MetaAction): ActionResult {
  if (a.type !== 'endRun') return { ok: false, code: 'unsupported', message: `“${String((a as { type: unknown }).type)}”还没有实现` };
  if (s.run.ending === null) return { ok: false, code: 'blocked', message: '还没有结局，不能揭晓' };
  if (s.run.over) return { ok: false, code: 'blocked', message: '这一局已经揭晓了' };
  revealRun(s);
  return { ok: true };
}

/**
 * 旁观模式的行动闸门（actions.applyAction 在形状校验之后调）：失控之后玩家的行动一律被拒（“Grok 不再听指挥”），
 * 例外：endRun；回答待决决策——只能选默认选项（sim 自己会自动回答，这是给外部策略的后备），'ending' 决策可以选任何选项。
 * 不在旁观模式返回 null（放行）。
 */
export function spectatorBlocks(s: Readonly<GameState>, a: Action): ActionResult | null {
  if (s.run.mode !== 'spectator') return null;
  if (a.type === 'endRun') return null;
  if (a.type === 'answerDecision') {
    const d = s.events.pending;
    if (d !== null && d.id === a.decisionId && (d.kind === 'ending' || a.optionId === d.defaultOptionId)) return null;
  }
  return { ok: false, code: 'blocked', message: 'Grok 不再听指挥：这一局只能旁观（可以随时揭晓）' };
}

/**
 * 旁观时的“当天没有行动被执行”检查用的记号（I-14）：调度员在槽 0 做完 Grok 的代做之后记下“行动数 − 决策回答数”，一天结束时的检查要求它没变
 * （决策回答只能是默认选项，不算行动）。只用于检查，不影响模拟；不进存档（克隆出的状态没有记号 = 不检查）。
 */
const spectatorMark = new WeakMap<object, number>();

/** 调度员在旁观模式的槽 0 调：记下记号。 */
export function markSpectatorDay(s: GameState): void {
  spectatorMark.set(s, s.stats.actionsApplied - s.stats.decisionsAnswered);
}

/** 旁观模式下，自上次记号以来有没有行动被执行（没有记号返回 false）。 */
function spectatorActed(s: Readonly<GameState>): boolean {
  const m = spectatorMark.get(s);
  return m !== undefined && s.stats.actionsApplied - s.stats.decisionsAnswered !== m;
}

// ----------------------------------------------------------------------------
// 校准分（设计第 12 节，Q-7）
// ----------------------------------------------------------------------------

/** 一道题的参照概率（先验答题者、面板答题者）。 */
export interface CalibrationRef { prior?: number; panel?: number }

/** 可靠性图的一箱：p ∈ [lo, hi)（最后一箱含 1）。n = 0 时 meanP、freq 为 null。 */
export interface ReliabilityBin { lo: number; hi: number; n: number; meanP: number | null; freq: number | null }

/** 一个参照答题者与玩家在同一作答子集上的对照。 */
export interface CalibrationVs { n: number; brierPlayer: number | null; brierRef: number | null }

export interface CalibrationSummary {
  /** 已揭晓的题数（分母；没揭晓的不计）。 */
  nAsked: number;
  /** 其中作答了的题数。 */
  nAnswered: number;
  /** 玩家在全部作答题上的 Brier（没作答为 null）。 */
  brier: number | null;
  /** 作答少于 CAL_MIN_ANSWERS 题不评（技巧分为 null、不发校准洞见）。 */
  rated: boolean;
  /** 先验答题者：在“作答且有先验概率”的子集上的对照（brierPlayer 是玩家在同一子集上的 Brier）。 */
  vsPrior: CalibrationVs;
  /** 面板答题者：同上。 */
  vsPanel: CalibrationVs;
  /** 先验、面板答题者在各自子集上的 Brier（= vsPrior.brierRef、vsPanel.brierRef）。 */
  brierPrior: number | null;
  brierPanel: number | null;
  /** 技巧分 = 1 − B玩家 / B先验（同一子集；没评、子集不足 CAL_MIN_ANSWERS 或 B先验 = 0 为 null）。 */
  skill: number | null;
  /** 1 − B玩家 / B面板（“比面板好多少”，通常为负）。 */
  skillVsPanel: number | null;
  reliability: ReliabilityBin[];
}

/**
 * 校准汇总（纯函数）。只算已揭晓且作答的题；玩家的概率只认 firstAnswers（每道题第一次作答，Q-5；读档重答不改）——
 * 给了 firstAnswers 就只用它（里面没有 = 没作答），不给就用题目上的 p（工具与测试）。参照概率：refs[题 id]，没有就用题目自带的 refP
 * （复制题、参数题开题时写好的；年终题的先验与面板概率由界面经推演 Worker 与侧缓存给）。参照分在“同一作答子集”上算，挑题不会让技巧分虚高。
 */
export function calibrationSummary(
  questions: readonly ForecastQuestion[], firstAnswers?: Readonly<Record<string, number>>, refs?: Readonly<Record<string, CalibrationRef>>,
): CalibrationSummary {
  const B = CAL_RELIABILITY_BINS;
  const binN = new Array<number>(B).fill(0), binP = new Array<number>(B).fill(0), binO = new Array<number>(B).fill(0);
  let nAsked = 0, nAnswered = 0, sum = 0;
  let nPri = 0, sPriPlayer = 0, sPri = 0, nPan = 0, sPanPlayer = 0, sPan = 0;
  for (const q of questions) {
    if (!q.resolved || q.outcome === null) continue;
    nAsked++;
    const p = firstAnswers !== undefined ? firstAnswers[q.id] : (q.p ?? undefined);
    if (p === undefined || !Number.isFinite(p) || p < 0 || p > 1) continue;
    const o = q.outcome ? 1 : 0, e = (p - o) * (p - o);
    nAnswered++;
    sum += e;
    const bi = Math.min(B - 1, Math.floor(p * B));
    binN[bi]++; binP[bi] += p; binO[bi] += o;
    const ref = refs?.[q.id] ?? q.refP;
    if (ref !== undefined && ref.prior !== undefined && Number.isFinite(ref.prior)) {
      nPri++; sPriPlayer += e; sPri += (ref.prior - o) * (ref.prior - o);
    }
    if (ref !== undefined && ref.panel !== undefined && Number.isFinite(ref.panel)) {
      nPan++; sPanPlayer += e; sPan += (ref.panel - o) * (ref.panel - o);
    }
  }
  const rated = nAnswered >= CAL_MIN_ANSWERS;
  const mean = (x: number, n: number): number | null => (n > 0 ? x / n : null);
  const skillOf = (n: number, sPlayer: number, sRef: number): number | null =>
    rated && n >= CAL_MIN_ANSWERS && sRef > 0 ? 1 - sPlayer / sRef : null;
  const reliability: ReliabilityBin[] = [];
  for (let i = 0; i < B; i++) {
    reliability.push({ lo: i / B, hi: (i + 1) / B, n: binN[i], meanP: mean(binP[i], binN[i]), freq: mean(binO[i], binN[i]) });
  }
  return {
    nAsked, nAnswered, brier: mean(sum, nAnswered), rated,
    vsPrior: { n: nPri, brierPlayer: mean(sPriPlayer, nPri), brierRef: mean(sPri, nPri) },
    vsPanel: { n: nPan, brierPlayer: mean(sPanPlayer, nPan), brierRef: mean(sPan, nPan) },
    brierPrior: mean(sPri, nPri), brierPanel: mean(sPan, nPan),
    skill: skillOf(nPri, sPriPlayer, sPri), skillVsPanel: skillOf(nPan, sPanPlayer, sPan),
    reliability,
  };
}

// ----------------------------------------------------------------------------
// 揭晓数据的纯选择器（设计第 11 节）。读隐藏量（世界线参数、世界里程碑真实日期、隐藏的 T）之前先查 revealAllowed：
// 没有结局、这一局也没揭晓时返回 null（拒绝读）。面板各时点的区间存在界面层的侧缓存（Q-6），这里只定输入的形状。
// ----------------------------------------------------------------------------

/** 可以读隐藏量吗：结局已定，或这一局已经揭晓。 */
export function revealAllowed(s: Readonly<GameState>): boolean {
  return s.run.ending !== null || s.run.over;
}

/** 侧缓存里面板对一个参数最后一次给的后验：中位与 80% 区间。 */
export interface PanelParamInterval { median: number; lo80: number; hi80: number }

/** 隐藏参数表的一行。先验的中位与 90% 区间对不适用的先验种类（开关、固定值）为 null。 */
export interface RevealParamRow {
  key: string;
  label: string;
  unit: string;
  /** 真值（开关参数记 0 / 1）。 */
  truth: number;
  priorMedian: number | null;
  priorP5: number | null;
  priorP95: number | null;
  /** 真值在先验里的分位（0–1）；不适用为 null。 */
  truthQuantile: number | null;
  panelMedian: number | null;
  panelLo80: number | null;
  panelHi80: number | null;
}

/** 隐藏参数表：每个先验键的真值、先验中位与 90% 区间、真值在先验里的分位、面板最后一次的后验（侧缓存给；没有就 null）。结局之前返回 null。 */
export function revealParamTable(s: Readonly<GameState>, panel?: Readonly<Record<string, PanelParamInterval>>): RevealParamRow[] | null {
  if (!revealAllowed(s)) return null;
  const rows: RevealParamRow[] = [];
  for (const sp of PRIORS) {
    if (sp.kind === 'fixed') continue;
    const v = Number(s.world.params[sp.key]);
    let med: number | null = null, p5: number | null = null, p95: number | null = null, q: number | null = null;
    switch (sp.kind) {
      case 'lognormal': {
        const sd = Math.log(sp.p95 / sp.p5) / (2 * Z95);
        med = sp.median; p5 = sp.p5; p95 = sp.p95; q = normCdf(Math.log(v / sp.median) / sd);
        break;
      }
      case 'normal': {
        const sd = (sp.p95 - sp.p5) / (2 * Z95);
        med = sp.mean; p5 = sp.p5; p95 = sp.p95; q = normCdf((v - sp.mean) / sd);
        break;
      }
      case 'asymLog10': {
        const x = Math.log10(v / sp.median);
        med = sp.median; p5 = sp.median * 10 ** (-Z95 * sp.scaleLo); p95 = sp.median * 10 ** (Z95 * sp.scaleHi);
        q = normCdf(x / (x < 0 ? sp.scaleLo : sp.scaleHi));
        break;
      }
      case 'uniform': {
        const w = sp.max - sp.min;
        med = sp.min + 0.5 * w; p5 = sp.min + 0.05 * w; p95 = sp.min + 0.95 * w; q = (v - sp.min) / w;
        break;
      }
      default: break;   // switchUniform、bernoulli：只给真值
    }
    const pn = panel?.[sp.key];
    rows.push({
      key: sp.key, label: sp.label, unit: sp.unit, truth: v, priorMedian: med, priorP5: p5, priorP95: p95, truthQuantile: q,
      panelMedian: pn?.median ?? null, panelLo80: pn?.lo80 ?? null, panelHi80: pn?.hi80 ?? null,
    });
  }
  return rows;
}

/** 侧缓存里面板在某个季度给的一个里程碑的区间（小数年）。 */
export interface PanelMilestoneBand { key: string; t: number; lo80: number; median: number; hi80: number }

/** 时间线上的一个世界里程碑：真实发生的时间（没发生为 null）与面板在各季度给的区间。 */
export interface RevealMilestone { key: string; trueT: number | null; bands: PanelMilestoneBand[] }

/** 玩家的一道年终题在时间线上的点。 */
export interface RevealAnswerPoint { id: string; key: string; askedDay: number; deadlineT: number; p: number | null; outcome: boolean | null }

export interface RevealTimeline {
  milestones: RevealMilestone[];
  answers: RevealAnswerPoint[];
  /** 世界模型对这条线的太空段推演（Q-11：游戏里不显示、不出题，只在揭晓页对照）：K1、K2 的世界日期，小数年。 */
  worldSpace: { k1T: number | null; k2T: number | null };
  /** 玩家自己进入各阶段的游戏日（下标 1–6，未到 −1），与上面的世界推演对照。 */
  playerPhaseEnteredDay: number[];
}

/** 里程碑时间线：世界里程碑真实日期对照面板区间（侧缓存给）、玩家的年终题回答、世界层太空段的推演。结局之前返回 null。 */
export function revealTimeline(s: Readonly<GameState>, bands: readonly PanelMilestoneBand[] = []): RevealTimeline | null {
  if (!revealAllowed(s)) return null;
  const ms = s.world.state.ms as Readonly<Record<string, number | undefined>>;
  // 只列日期类的世界里程碑（与事件日志同一张表 MILESTONE_LABELS）：快照读数（G2028、capShare 等）不是日期，C0 与 ROUTINE50 重复，
  // K1、K2 在下面的太空段单列（调度方 H5b 合入时修：原来把快照读数也当里程碑，按日期格式化成“1 年 3 月”这样的数）。
  const isDateMilestone = (k: string): boolean => Object.prototype.hasOwnProperty.call(MILESTONE_LABELS, k);
  const keys: string[] = [];
  for (const k of Object.keys(ms)) if (isDateMilestone(k) && ms[k] !== undefined) keys.push(k);
  for (const b of bands) if (isDateMilestone(b.key) && !keys.includes(b.key)) keys.push(b.key);
  const milestones = keys.map((key): RevealMilestone => ({ key, trueT: ms[key] ?? null, bands: bands.filter((b) => b.key === key) }));
  const answers: RevealAnswerPoint[] = [];
  for (const q of s.signals.questions) {
    if (questionKind(q) !== 'milestone') continue;
    answers.push({ id: q.id, key: q.key, askedDay: q.askedDay, deadlineT: q.deadlineT, p: q.p, outcome: q.outcome });
  }
  return {
    milestones, answers, worldSpace: { k1T: ms.K1 ?? null, k2T: ms.K2 ?? null }, playerPhaseEnteredDay: s.phase.enteredDay.slice(),
  };
}

/** “T 这一节”的一个点：公开观测到第 n 条时的后验（基准用时，天；knownMult = 1 的中位与 80% 区间）。 */
export interface RevealPosteriorPoint { n: number; medianDays: number; lo80Days: number; hi80Days: number }

export interface RevealCycleSection {
  /** 隐藏的 T_eff 真值，年（按引擎的口径）。 */
  teffYears: number;
  /** 同一个真值换成“一轮基准用时”，天——与后验点同一个量纲，画图时对照。 */
  baseDays: number;
  /** 玩家的后验随观测条数收窄的带（从 replication.obs 重算，纯函数）。 */
  band: RevealPosteriorPoint[];
}

/** 逐点后验最多取多少个（观测多时均匀抽稀，保留最后一个；揭晓页画图用）。 */
const REVEAL_BAND_MAX_POINTS = 64;

/**
 * T 这一节：真值与后验带。真值用 replication.settleParamOutcome（“T_eff < X 年？”）二分求出——meta.ts 不直接读世界线里的隐藏参数名
 * （信息边界测试），也不改 replication.ts；若 replication 以后提供直接读 T_eff 的函数，换掉这里的二分。结局之前返回 null。
 */
export function revealCycleSection(s: Readonly<GameState>): RevealCycleSection | null {
  if (!revealAllowed(s)) return null;
  let lo = REPL_POSTERIOR_T_MIN_YEARS / 100, hi = REPL_POSTERIOR_T_MAX_YEARS * 100;
  for (let i = 0; i < 80; i++) {
    const mid = Math.sqrt(lo * hi);
    if (settleParamOutcome(s, mid)) hi = mid; else lo = mid;
  }
  const teff = Math.sqrt(lo * hi);
  const obs = s.replication.obs, n = obs.length;
  const step = n > REVEAL_BAND_MAX_POINTS ? Math.ceil(n / REVEAL_BAND_MAX_POINTS) : 1;
  const band: RevealPosteriorPoint[] = [];
  for (let i = 1; i <= n; i++) {
    if (i % step !== 0 && i !== n) continue;
    const p = replicationPosterior(obs.slice(0, i));
    band.push({ n: i, medianDays: p.medianDays, lo80Days: p.lo80Days, hi80Days: p.hi80Days });
  }
  return { teffYears: teff, baseDays: cycleBaseDaysFromTeff(teff), band };
}

/** 预测题表的一行（设计 11.1 第 4 项）。 */
export interface RevealQuestionRow {
  id: string;
  kind: ForecastQuestionKind;
  text: string;
  askedDay: number;
  /** 玩家第一次作答的概率（没作答为 null）。 */
  p: number | null;
  priorP: number | null;
  panelP: number | null;
  /** 结果（没揭晓为 null）。 */
  outcome: boolean | null;
  brierPlayer: number | null;
  brierPrior: number | null;
  brierPanel: number | null;
}

/** 预测题表：玩家（第一次作答）、先验答题者、面板答题者各自的概率与 Brier。结局之前返回 null（参数题的结果要等揭晓）。 */
export function revealQuestionTable(
  s: Readonly<GameState>, firstAnswers?: Readonly<Record<string, number>>, refs?: Readonly<Record<string, CalibrationRef>>,
): RevealQuestionRow[] | null {
  if (!revealAllowed(s)) return null;
  const rows: RevealQuestionRow[] = [];
  for (const q of s.signals.questions) {
    const p = firstAnswers !== undefined ? (firstAnswers[q.id] ?? null) : q.p;
    const ref = refs?.[q.id] ?? q.refP;
    const o = q.resolved && q.outcome !== null ? (q.outcome ? 1 : 0) : null;
    const bs = (x: number | null | undefined): number | null => (x !== null && x !== undefined && o !== null ? (x - o) * (x - o) : null);
    rows.push({
      id: q.id, kind: questionKind(q), text: q.text, askedDay: q.askedDay, p, priorP: ref?.prior ?? null, panelP: ref?.panel ?? null,
      outcome: o === null ? null : o === 1, brierPlayer: bs(p), brierPrior: bs(ref?.prior), brierPanel: bs(ref?.panel),
    });
  }
  return rows;
}

/** 揭晓页的经营汇总卡（与校准卡分开，不混成一个分数）：结局、年份、各阶段进入日。没有结局返回 null。 */
export interface RevealRunCard { ending: EndingRecord; year: number; phaseDays: number[]; maxSidekickStreakQ: number; worstYearShare: number }

export function revealRunCard(s: Readonly<GameState>): RevealRunCard | null {
  const e = s.run.ending;
  if (e === null) return null;
  return {
    ending: e, year: dayToYear(e.day), phaseDays: s.phase.enteredDay.slice(), maxSidekickStreakQ: s.run.sidekick.maxStreakQ,
    worstYearShare: s.oversight.worstYearShare,
  };
}

// ============================================================================
// E5 段：跨局与解锁
// ============================================================================

/** 只在预案触发失败时记一条日志；成功不记日志（日志留给真正影响经营的事）。 */
function fireOnce(s: GameState, id: PresetId, label: string, condition: boolean, act: () => ActionResult): void {
  const run = s.run;
  if (!condition || run.presetsFired.includes(id) || run.presetsFired.length >= PRESET_STEPS_MAX) return;
  const r = act();
  run.presetsFired.push(id); // 不论成功与否都记一次，免得每天重试、重复失败刷日志（见设计 13.2：手动也能做到，预案只是省心）
  if (!r.ok) logEvent(s, 'preset', `预案「${label}」第 ${s.day} 天没能执行：${r.message}`, 'info');
}

/**
 * 预案触发（tick 槔 0b，dispatcher 之后、events 之前）：只发正常行动（applyAction，校验照常）；每张预案最多触发一次，
 * 记进 run.presetsFired（成功失败都记，所以最多 3 条：earlyPower、earlyTerafab、delegationTemplate）。
 *
 * 常设授权（boardMandate、releaseCadence）不在这里处理（W-12：在槽 11b 的 answerStandingPresets 里回答）：这个函数排在 stepEvents
 * 之前，当天新开的决策要等下一天才会挡住推进（tick.ts「决策阻塞时间」），而下一天 stepDayInPlace 一进来就会因为
 * pending 非空直接抛 TimeBlockedError，根本不会跑到这个函数——常设授权没法靠 stepPresets 自己接进固定的 tick 顺序。
 */
export function stepPresets(s: GameState): void {
  const lo = s.run.loadout.presets;
  if (lo.includes('earlyPower')) {
    fireOnce(s, 'earlyPower', '提前锁电', s.day === 0,
      () => applyAction(s, { type: 'startProject', template: 'selfPower', size: PRESET_EARLY_POWER_W, powerSource: null }));
  }
  if (lo.includes('earlyTerafab')) {
    // 自行决定（设计写“terafab 能立项的第一天”）：当前科技树与起点数据下 terafab 从第 0 天就能立项（没有 minPhase、
    // 没有科技锁、开局没有在建的 terafab），所以与 earlyPower 同一天触发；以后若有科技节点锁住它，这一天会被拒、
    // 记日志放弃（不重试，见 fireOnce）——届时需要调度方确认是否要改成“逐日重试直到能立项”。
    fireOnce(s, 'earlyTerafab', 'Terafab 早开工', s.day === 0,
      () => applyAction(s, { type: 'startProject', template: 'terafab', size: PRESET_EARLY_TERAFAB_SIZE, powerSource: null }));
  }
  if (lo.includes('delegationTemplate')) {
    fireOnce(s, 'delegationTemplate', '委托模板', s.phase.current >= 2, () => {
      const a = applyAction(s, { type: 'setDelegation', domain: 'launchOps', autonomy: PRESET_DELEGATION_AUTONOMY as Autonomy });
      const b = applyAction(s, { type: 'setDelegation', domain: 'production', autonomy: PRESET_DELEGATION_AUTONOMY as Autonomy });
      return a.ok ? b : a;
    });
  }
}

/** 若当前待决决策的种类有常设授权预案覆盖，返回要应用的回答行动与预案 id；否则 null（纯函数，不改状态，不抽随机数）。 */
function presetDecisionAnswer(s: Readonly<GameState>): { action: DecisionAction; presetId: PresetId } | null {
  const d = s.events.pending;
  if (d === null) return null;
  const presetId: PresetId | null = d.kind === 'board' ? 'boardMandate' : d.kind === 'modelRelease' ? 'releaseCadence' : null;
  if (presetId === null || !s.run.loadout.presets.includes(presetId)) return null;
  return { action: { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId }, presetId };
}

/**
 * 常设授权（boardMandate「董事会授权」、releaseCadence「例行发布」，设计 13.2）：决策开出来的那一天，若 loadout 带
 * 对应预案，按默认选项回答（经正常的决策回答路径 answerDecision，不绕过校验；不给钱、不给产能，手动点一下默认选项
 * 也能做到同样的事）。
 *
 * 实现成一个 Policy（与 policy.answerDefaultsPolicy 同签名），不是 stepPresets 的一部分：
 * tick.ts、events.ts、policy.ts 都不在 E5 能碰的文件里，而「decisions 阻塞下一天的推进，只有 answerDecision 能解开」
 * 是 tick.stepDayInPlace 的固定设计（见 stepPresets 的注释），常设授权要在“决策已经待决、还没调用 stepDayInPlace”
 * 的那个间隙生效——这正是 tick.advance(s, days, { policy }) 在每天开头调用 policy 的地方。
 * 调用方（I5 的工具、以后 H5 的游戏循环）把它接进 advance 的 policy（可以和别的策略拼起来：先问它，没有再问别的），
 * 效果与“开局就点了默认选项”一致。不接的话这两张预案在模拟里不生效，只在手动点默认选项时等价——这是本包的
 * 自行决定，已经写进交付报告，请调度方和 H5/I5 确认怎么接。
 */
export const presetAnswerPolicy: Policy = (s) => {
  const pa = presetDecisionAnswer(s);
  return pa === null ? [] : [pa.action];
};

/** 一天里自动回答的轮数护栏（防死循环，不是游戏数）。 */
const STANDING_ANSWER_GUARD = 64;

/**
 * 常设授权的统一钩子（调度方 W-12，2026-12-07）：tick 槽 11b（stepEndings 开头）调。当天 stepEvents 开出来、被 loadout 的
 * 常设授权覆盖的决策，当天就按默认选项回答（经 applyAction 的正常回答路径，校验照常）。旁观模式的自动回答在同一个槽
 * （autoAnswerDecisions）。游戏循环、离线推进、自动玩家与回放都走 step，所以都生效，不用各自接 policy；
 * presetAnswerPolicy 留作 advance 的后备（决策已经答掉时它返回空）。没带这两张预案时什么都不做（阶段一至三基线不变）。
 */
export function answerStandingPresets(s: GameState): void {
  for (let i = 0; i < STANDING_ANSWER_GUARD; i++) {
    const pa = presetDecisionAnswer(s);
    if (pa === null) return;
    const r = applyAction(s, pa.action);
    if (!r.ok) return;
  }
}

/** 仪器对某种信号读数噪声的倍数（≤ 1；内部评测给 horizonHours、horizonDoublingDays 的标准差乘 INSTRUMENT_NOISE_FACTOR）。
 *  没装仪器时恰好返回 1（m5-foundation 的“x × 1 逐位不变”测试）。 */
export function instrumentNoiseFactor(s: Readonly<GameState>, kind: SignalKind): number {
  if (!s.run.loadout.instruments.includes('internalEvals')) return 1;
  return kind === 'horizonHours' || kind === 'horizonDoublingDays' ? INSTRUMENT_NOISE_FACTOR : 1;
}

/** 仪器对季度市场快照冲击标准差的倍数（市场情报；markets.ts 乘，'marketShock' 流的消耗不变）。没装仪器时恰好返回 1。 */
export function marketShockFactor(s: Readonly<GameState>): number {
  return s.run.loadout.instruments.includes('marketIntel') ? INSTRUMENT_NOISE_FACTOR : 1;
}

// ============================================================================
// E5：洞见点（设计 13.1）
// ============================================================================

export interface InsightInput {
  /** 到达的最高阶段（phases.ts 的 phase.current / phase.maxReached 口径，由调用方定）。 */
  phaseReached: number;
  ending: EndingKind | null;
  /** 校准：作答题数、技巧分（D5 的 calibrationSummary 给；题太少时 D5 传 skill = null）。不要在这里重算 Brier。 */
  nAnswered: number;
  skill: number | null;
}

export interface InsightBreakdown { phase: number; ending: number; calib: number; total: number; }

/** 洞见点换算（设计 13.1）：阶段 + 结局 + 校准技巧分（题太少不给，封顶 INSIGHT_CAL_MAX）。纯函数。 */
export function insightFor(input: InsightInput): InsightBreakdown {
  const idx = Math.max(0, Math.min(INSIGHT_BY_PHASE.length - 1, Math.floor(input.phaseReached)));
  const phase = INSIGHT_BY_PHASE[idx];
  const ending = input.ending !== null ? INSIGHT_BY_ENDING[input.ending] : 0;
  let calib = 0;
  if (input.nAnswered >= INSIGHT_CAL_MIN_ANSWERED && input.skill !== null) {
    calib = Math.min(INSIGHT_CAL_MAX, Math.floor(INSIGHT_CAL_PER_SKILL * Math.max(0, input.skill) * Math.min(1, input.nAnswered / INSIGHT_CAL_FULL_ANSWERED)));
  }
  return { phase, ending, calib, total: phase + ending + calib };
}

// ============================================================================
// E5：解锁目录与 loadout 校验（设计 13.2）
// ============================================================================

export interface UnlockState {
  /** 第一次揭晓后免费解锁的 ×64（不是预案，不进 RunLoadout）。 */
  speed64: boolean;
  presets: PresetId[];
  instruments: InstrumentId[];
  starts: StartId[];
}

/** 新的跨局存档：唯一的 std2027 开局不要钱，别的都没解锁。 */
export function defaultUnlocks(): UnlockState {
  return { speed64: false, presets: [], instruments: [], starts: ['std2027'] };
}

export type CatalogId = PresetId | InstrumentId | 'speed64';

/** 解锁目录的价格，洞见点（speed64 不标价，第一次揭晓后直接免费解锁）。 */
export function unlockPrice(id: Exclude<CatalogId, 'speed64'>): number {
  return UNLOCK_PRICE[id];
}

/**
 * 校验一份 loadout：预案数量上限、每一项是否已解锁（UI 组装 loadout、开新局前调；不是 GameState 的不变量——
 * checkRunInvariants 只查形状，数量上限与解锁状态要对照跨局存档，不该写进地基段）。成立返回 []。
 */
export function validateLoadout(unlocked: Readonly<UnlockState>, lo: Partial<RunLoadout>): string[] {
  const errs: string[] = [];
  const presets = known(lo.presets, PRESET_IDS);
  const instruments = known(lo.instruments, INSTRUMENT_IDS);
  if (presets.length > PRESETS_PER_RUN_MAX) errs.push(`预案最多带 ${PRESETS_PER_RUN_MAX} 张，选了 ${presets.length} 张`);
  for (const p of presets) if (!unlocked.presets.includes(p)) errs.push(`预案「${p}」还没有解锁`);
  for (const i of instruments) if (!unlocked.instruments.includes(i)) errs.push(`仪器「${i}」还没有解锁`);
  const start = (START_IDS as readonly unknown[]).includes(lo.start) ? (lo.start as StartId) : 'std2027';
  if (!unlocked.starts.includes(start)) errs.push(`开局「${start}」还没有解锁`);
  return errs;
}

/** 用洞见点买一个解锁；买不起、已经解锁过、或不认得的 id 都拒绝，返回 null（纯函数）。 */
export function purchaseUnlock(
  unlocked: Readonly<UnlockState>, insight: Readonly<{ earned: number; spent: number }>, id: CatalogId,
): { unlocked: UnlockState; insight: { earned: number; spent: number } } | null {
  if (id === 'speed64') return unlocked.speed64 ? null : { unlocked: { ...unlocked, speed64: true }, insight: { ...insight } };
  const isPreset = (PRESET_IDS as readonly string[]).includes(id);
  const isInstrument = (INSTRUMENT_IDS as readonly string[]).includes(id);
  if (!isPreset && !isInstrument) return null;
  if (isPreset && unlocked.presets.includes(id as PresetId)) return null;
  if (isInstrument && unlocked.instruments.includes(id as InstrumentId)) return null;
  const price = unlockPrice(id as Exclude<CatalogId, 'speed64'>);
  if (insight.earned - insight.spent < price) return null;
  return {
    unlocked: isPreset ? { ...unlocked, presets: [...unlocked.presets, id as PresetId] } : { ...unlocked, instruments: [...unlocked.instruments, id as InstrumentId] },
    insight: { earned: insight.earned, spent: insight.spent + price },
  };
}

// ============================================================================
// E5：跨局存档 MetaSave（设计 13.4）——类型与纯函数；浏览器适配在 src/save/metaStore.ts
// ============================================================================

export const META_SAVE_VERSION = 1;

export interface RunSummary {
  runId: string;
  index: number;
  seed: number;
  worldLine: 'sampled' | 'reference';
  modelVersion: string;
  schema: number;
  endedDay: number;
  ending: EndingKind;
  phaseReached: number;
  kCompute: number;
  calibration: { nAsked: number; nAnswered: number; brier: number | null; brierPrior: number | null; brierPanel: number | null; skill: number | null };
  insight: InsightBreakdown;
  /** 揭晓后才写（“历次世界线”页用），隐藏参数键 → 真值。 */
  revealedParams: Record<string, number>;
}

export interface MetaSave {
  version: typeof META_SAVE_VERSION;
  runs: RunSummary[];
  insight: { earned: number; spent: number };
  unlocks: UnlockState;
  /** runId → qid → 第一次的 p（揭晓与校准只认它；界面答题时写）。 */
  firstAnswers: Record<string, Record<string, number | null>>;
  activeRunId: string | null;
  completedTrueEnding: boolean;
}

/** 新的跨局存档（第一次玩）。 */
export function emptyMetaSave(): MetaSave {
  return { version: META_SAVE_VERSION, runs: [], insight: { earned: 0, spent: 0 }, unlocks: defaultUnlocks(), firstAnswers: {}, activeRunId: null, completedTrueEnding: false };
}

/** 构造一条 RunSummary（纯函数；D5 揭晓时调，参数都是已经算好的公开量，这里只算洞见）。 */
export function buildRunSummary(args: Omit<RunSummary, 'insight'>): RunSummary {
  const insight = insightFor({
    phaseReached: args.phaseReached, ending: args.ending, nAnswered: args.calibration.nAnswered, skill: args.calibration.skill,
  });
  return { ...args, insight };
}

/** 从版本 n 升到 n+1 的迁移（现在还没有历史版本；给 M6 预留，写法照 save/codec.ts 的 Migration）。 */
export type MetaMigration = (old: Record<string, unknown>) => Record<string, unknown>;
export const META_MIGRATIONS: Readonly<Record<number, MetaMigration>> = {};

export type MetaLoadResult = { ok: true; meta: MetaSave } | { ok: false; error: string };

/** 把旧版本的跨局存档逐版升到 target（纯函数，写法照 save/codec.ts 的 migrate）。 */
export function migrateMeta(
  meta: Record<string, unknown>, from: number, target: number = META_SAVE_VERSION, migrations: Readonly<Record<number, MetaMigration>> = META_MIGRATIONS,
): Record<string, unknown> {
  let m = meta;
  for (let v = from; v < target; v++) {
    const fn = migrations[v];
    if (!fn) throw new Error(`缺少跨局存档从第 ${v} 版到第 ${v + 1} 版的迁移`);
    m = fn(m);
    m.version = v + 1;
  }
  return m;
}

function isMetaShape(x: unknown): x is Record<string, unknown> {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.version === 'number' && Array.isArray(o.runs) && typeof o.insight === 'object' && o.insight !== null
    && typeof o.unlocks === 'object' && o.unlocks !== null && typeof o.firstAnswers === 'object' && o.firstAnswers !== null;
}

/** 读跨局存档的 JSON 文本：版本比当前新就拒绝，旧的逐版迁移；坏数据返回 { ok: false }（不抛错）。 */
export function deserializeMetaSave(text: string, target: number = META_SAVE_VERSION): MetaLoadResult {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { ok: false, error: '跨局存档不是有效的 JSON' }; }
  if (!isMetaShape(parsed)) return { ok: false, error: '不是本游戏的跨局存档' };
  const version = parsed.version as number;
  if (version > target) return { ok: false, error: `跨局存档来自更新的版本（第 ${version} 版），请更新游戏` };
  try {
    const migrated = version < target ? migrateMeta(parsed, version, target) : parsed;
    return { ok: true, meta: migrated as unknown as MetaSave };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export function serializeMetaSave(meta: MetaSave): string {
  return JSON.stringify(meta);
}

const META_EXPORT_PREFIX = 'WLMETA1.';
/** 旧名（Elon Musk Simulator）时期导出的前缀；只接受导入，不再导出。 */
const LEGACY_META_EXPORT_PREFIX = 'EMSMETA1.';

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 导出字符串：'WLMETA1.' + base64url(JSON)（设计 13.4）。 */
export function exportMetaString(meta: MetaSave): string {
  return META_EXPORT_PREFIX + toBase64Url(new TextEncoder().encode(serializeMetaSave(meta)));
}

/** 导入校验：前缀、base64url 解码、JSON、版本都要对，坏数据返回 { ok: false }（界面二次确认后才整体替换 wl.meta）。 */
export function importMetaString(str: string): MetaLoadResult {
  const trimmed = str.trim();
  const prefix = trimmed.startsWith(META_EXPORT_PREFIX) ? META_EXPORT_PREFIX
    : trimmed.startsWith(LEGACY_META_EXPORT_PREFIX) ? LEGACY_META_EXPORT_PREFIX : null;
  if (prefix === null) return { ok: false, error: '不是本游戏的跨局存档字符串' };
  let text: string;
  try {
    text = new TextDecoder().decode(fromBase64Url(trimmed.slice(prefix.length)));
  } catch {
    return { ok: false, error: '跨局存档字符串无法解码' };
  }
  return deserializeMetaSave(text);
}
