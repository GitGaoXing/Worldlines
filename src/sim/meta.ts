// meta.ts — 这一局的输入与结局（切片 state.run）、结局判定、校准、洞见、解锁目录、预案与仪器（M5 设计第 10–13 节）。
// M5 地基包 F5 写类型、初值与桩；分两段由一波的两个包实现（冲突由调度方合）：
//
//   【地基段】类型、initRun、checkRunInvariants（本文件开头到「D5 段」之前）。地基写定，两包都不改形状（要改先和调度方商量）。
//   【D5 段】结局与校准：stepEndings（tick 槽 11b，phases 之后、世界层之前）、setEnding、'ending' / 'frontierWarning' 决策、
//            endRun 行动、旁观模式、配角计数（run.sidekick）、calibrationSummary、揭晓数据的纯选择器、参数题揭晓（replication.settleParamOutcome）。
//   【E5 段】跨局与解锁：洞见换算、解锁目录、预案（stepPresets，tick 槽 0b，dispatcher 之后、events 之前；只发正常行动 applyAction）、
//            仪器（instrumentNoiseFactor：信号按种噪声倍数；marketShockFactor：季度市场快照冲击的标准差倍数）、loadout 的校验。
//            跨局存档 ems.meta 的浏览器适配在 src/save/metaStore.ts（E5），模拟只读 run，从不读 ems.meta。
//
// 【所有权】切片 state.run：只有本文件改写。id、index、loadout 开局时由 createInitialState 写入（initRun），之后不变；
//   ending 一旦非 null 不再改（I-14）。
// 【地基的约定】stepPresets、stepEndings 是空操作（不改状态、不抽随机数）；instrumentNoiseFactor、marketShockFactor 恒为 1；
//   'ending'、'frontierWarning' 的处理接受任何已有选项、不改状态；endRun 被拒（unsupported）。initRun 只读开局输入，不读 ctx.params。
// 随机流：不抽。

import {
  INSIGHT_BY_ENDING, INSIGHT_BY_PHASE, INSIGHT_CAL_FULL_ANSWERED, INSIGHT_CAL_MAX, INSIGHT_CAL_MIN_ANSWERED, INSIGHT_CAL_PER_SKILL,
  INSTRUMENT_NOISE_FACTOR, PRESETS_PER_RUN_MAX, PRESET_DELEGATION_AUTONOMY, PRESET_EARLY_POWER_W, PRESET_EARLY_TERAFAB_SIZE, PRESET_STEPS_MAX,
  SIDEKICK_WARNED_MAX, UNLOCK_PRICE,
} from '../data/balance';
import { applyAction, type ActionResult, type DecisionAction, type MetaAction } from './actions';
import type { Decision } from './events';
import { logEvent } from './events';
import type { Autonomy } from './oversight';
import type { Policy } from './policy';
import type { SignalKind } from './signals';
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
  if (r.ending !== null && !(r.ending.day <= s.day && (ENDING_KINDS as readonly string[]).includes(r.ending.kind))) {
    return `I-14：结局 ${r.ending.kind} 记在第 ${r.ending.day} 天（今天 ${s.day}）`;
  }
  return null;
}

// ============================================================================
// D5 段：结局与校准（地基：桩）
// ============================================================================

/** 结局判定、配角计数、开 'ending' 决策（tick 槽 11b）。地基：空操作（D5 实现，见设计 10.1）。 */
export function stepEndings(_s: GameState): void {
  // D5：if (run.ending !== null) 维持模式；失控 → runaway；配角计数 ≥ SIDEKICK_QUARTERS → sidekick；阶段六门槛 → dyson / symbiosis。
}

/** 'ending'、'frontierWarning' 的处理（地基：桩，接受任何已有选项、不改状态，免得决策卡住时间）。 */
export function resolveMetaDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}

/** endRun 等 run 切片的行动（地基：桩，一律拒绝、不改状态）。 */
export function handleMetaAction(_s: GameState, a: MetaAction): ActionResult {
  return { ok: false, code: 'unsupported', message: `“${a.type === 'endRun' ? '揭晓' : a.type}”还没有实现` };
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
 * 常设授权（boardMandate、releaseCadence）不在这里处理，见下面 presetAnswerPolicy 的说明：这个函数排在 stepEvents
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

const META_EXPORT_PREFIX = 'EMSMETA1.';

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

/** 导出字符串：'EMSMETA1.' + base64url(JSON)（设计 13.4）。 */
export function exportMetaString(meta: MetaSave): string {
  return META_EXPORT_PREFIX + toBase64Url(new TextEncoder().encode(serializeMetaSave(meta)));
}

/** 导入校验：前缀、base64url 解码、JSON、版本都要对，坏数据返回 { ok: false }（界面二次确认后才整体替换 ems.meta）。 */
export function importMetaString(str: string): MetaLoadResult {
  const trimmed = str.trim();
  if (!trimmed.startsWith(META_EXPORT_PREFIX)) return { ok: false, error: '不是本游戏的跨局存档字符串' };
  let text: string;
  try {
    text = new TextDecoder().decode(fromBase64Url(trimmed.slice(META_EXPORT_PREFIX.length)));
  } catch {
    return { ok: false, error: '跨局存档字符串无法解码' };
  }
  return deserializeMetaSave(text);
}
