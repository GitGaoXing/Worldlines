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

import { PRESET_STEPS_MAX, SIDEKICK_WARNED_MAX } from '../data/balance';
import type { ActionResult, MetaAction } from './actions';
import type { Decision } from './events';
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
// E5 段：跨局与解锁（地基：桩）
// ============================================================================

/** 预案触发（tick 槽 0b）。地基：空操作（E5 实现：第 0 天、进入某阶段、某项目可以立项的第一天，发正常行动 applyAction）。 */
export function stepPresets(_s: GameState): void {
  // E5
}

/** 仪器对某种信号读数噪声的倍数（≤ 1；内部评测给 horizonHours、horizonDoublingDays 乘 INSTRUMENT_NOISE_FACTOR）。地基：恒为 1。 */
export function instrumentNoiseFactor(_s: Readonly<GameState>, _kind: SignalKind): number {
  return 1;
}

/** 仪器对季度市场快照冲击标准差的倍数（市场情报；markets.ts 乘，'marketShock' 流的消耗不变）。地基：恒为 1，还没有读点。 */
export function marketShockFactor(_s: Readonly<GameState>): number {
  return 1;
}
