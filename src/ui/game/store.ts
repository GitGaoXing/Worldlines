// store.ts — 游戏仓库：持有当前局的 GameState、流速、行动日志和最近一次行动的错误。
//
// 纯 TypeScript，不碰 DOM，不读墙钟（墙钟只在 loop.ts）。可以在 Node 里测。
// - 改状态只有三条路：dispatch（走 sim/actions.applyAction）、advanceByRealMs / advanceDays（走 sim/tick.stepDayInPlace）、
//   newGame / loadState / clear（换局）。界面、调试入口、测试都用同一套方法。
// - 流速：把现实毫秒换成游戏日 = 毫秒 / 60,000 × sim/pacing.daysPerMinute(阶段, 倍速)
//   （= BASE_DAYS_PER_MINUTE × 倍速 × PHASE_SPEED_FACTOR[阶段 − 1] × paceScale（阶段四起，state.replication.paceScale；阶段一至三恒为 1），与离线推进同一个函数）。
//   不足一天的部分累进到下一次调用，不丢。
// - 有待决决策时时间不走：advance 直接返回 0，期间的现实时间不累进（回答后不会一下子补跑一大段）。
//   流速设置保持不变，决策回答后按原来的流速继续。
// - 单次调用最多推进 MAX_DAYS_PER_CALL 天（页面从后台回来时不会卡住主线程）；超出的整天丢掉，只留小数部分。
// - 订阅：subscribe(fn) 在每次变化后调用 fn(reason)；getVersion() 每次变化加一。钩子据此节流重渲染。
// - （M5 H5b）×64：跨局存档解锁 speed64 后（setSpeed64Unlocked，由 session 按跨局存档同步）或失控旁观时多一档 SPEED_MULTIPLIER_META。
//   这一局揭晓（run.over）之后时间不再推进：advance 返回 0（不调 stepDayInPlace，免得它抛 RunEndedError 变成 fault）。
// - （M5 H5b）onForecastAnswer：玩家回答预测题（answerForecast，或在预测题上选“不作答”）成功后通知一次（qid、p；不作答 p = null），
//   session 据此把第一次作答写进跨局存档的 firstAnswers。只是通知，不改状态。

import { applyAction, type Action, type ActionErrorCode, type ActionLogEntry, type ActionResult } from '../../sim/actions';
import { stepDayInPlace, DEFAULT_STEP_CONTEXT, type StepContext } from '../../sim/tick';
import { createInitialState, type GameState, type NewGameOptions } from '../../sim/state';
import { SPEED_MULTIPLIER_META, SPEED_MULTIPLIERS } from '../../data/balance';
import { daysPerMinute } from '../../sim/pacing';
import { t as tr } from '../i18n/lang';

/** 流速：0 = 暂停，其余是 SPEED_MULTIPLIERS 里的倍速，或第二局起的 ×64（SPEED_MULTIPLIER_META）。 */
export type Speed = 0 | (typeof SPEED_MULTIPLIERS)[number] | typeof SPEED_MULTIPLIER_META;

/** 基础的几档（不含 ×64）。 */
export const SPEEDS: readonly Speed[] = [0, ...SPEED_MULTIPLIERS];
/** 解锁 ×64 之后的几档。 */
export const SPEEDS_WITH_META: readonly Speed[] = [...SPEEDS, SPEED_MULTIPLIER_META];
/** ×64 不可用时退回的一档（最快的基础倍速）。 */
const FASTEST_BASE: Speed = SPEED_MULTIPLIERS[SPEED_MULTIPLIERS.length - 1];

/** 一分钟的毫秒数（单位换算）。 */
const MS_PER_MINUTE = 60_000;
/** 单次 advance 最多推进的游戏日（界面节奏的保护，不是游戏性常数）。×16、阶段系数 4 时一帧约 0.5 天，远低于这个数。 */
export const MAX_DAYS_PER_CALL = 30;
/** 判断「攒够一天」时容忍的浮点误差（364/12 这类数累加会差最后一位）。 */
const DAY_EPS = 1e-9;

export type ChangeReason = 'tick' | 'action' | 'speed' | 'load';

export interface ActionError {
  code: ActionErrorCode;
  message: string;
  actionType: Action['type'];
  /** 出错时的游戏日。 */
  day: number;
}

export interface GameStore {
  /** 当前局；没有开局为 null。状态对象原地修改，读它的人不要缓存引用里的数。 */
  readonly state: GameState | null;
  readonly speed: Speed;
  /** 本次会话里成功应用的行动（重放用；不进存档）。 */
  readonly actionLog: readonly ActionLogEntry[];
  readonly lastError: ActionError | null;
  /** 累进中的不足一天的游戏日（0 ≤ x < 1）。 */
  readonly dayFraction: number;
  /** 模拟层抛错时的说明（此后不再推进，直到换局）；正常为 null。 */
  readonly fault: string | null;

  newGame(seed: number, options?: NewGameOptions): void;
  loadState(state: GameState): void;
  /** 放弃当前局（不碰存档；存档由调用方清）。 */
  clear(): void;
  dispatch(action: Action): ActionResult;
  clearError(): void;
  setSpeed(speed: Speed): void;
  /** 当前每现实毫秒推进多少游戏日（暂停或没开局为 0；不管有没有待决决策）。 */
  daysPerMs(): number;
  /** 把现实毫秒换成游戏日并推进；返回实际推进的天数。 */
  advanceByRealMs(ms: number): number;
  /** 直接推进最多 n 天（调试、测试用），遇到待决决策停下；返回实际推进的天数。 */
  advanceDays(n: number): number;
  isBlocked(): boolean;
  /** （M5 H5b）跨局存档的 speed64 解锁状态（session 同步）。关掉时正在 ×64 的退回 ×16。 */
  setSpeed64Unlocked(on: boolean): void;
  /** 现在能选的几档：解锁了 ×64、或这一局在失控旁观时含 ×64。 */
  availableSpeeds(): readonly Speed[];

  subscribe(fn: (reason: ChangeReason) => void): () => void;
  getVersion(): number;
}

export interface GameStoreOptions {
  ctx?: StepContext;
  /** 新开一局或读档后的流速，默认 ×1。 */
  initialSpeed?: Speed;
  /** （M5 H5b）玩家回答预测题成功后调用（p = null：选了“不作答”）。 */
  onForecastAnswer?: (s: GameState, qid: string, p: number | null) => void;
}

/** 这个行动是不是在回答当前待决的预测题：是的话返回题 id 与概率（“不作答”为 null）。 */
function forecastAnswerOf(s: GameState, action: Action): { qid: string; p: number | null } | null {
  const d = s.events.pending;
  if (d === null || d.kind !== 'forecastQuestion') return null;
  let p: number | null;
  if (action.type === 'answerForecast' && action.decisionId === d.id) p = action.probability;
  else if (action.type === 'answerDecision' && action.decisionId === d.id) p = null;
  else return null;
  const q = s.signals.questions.find((x) => x.decisionId === d.id) ?? s.signals.questions.find((x) => x.id === d.ref);
  return q === undefined ? null : { qid: q.id, p };
}

export function createGameStore(opts: GameStoreOptions = {}): GameStore {
  const ctx = opts.ctx ?? DEFAULT_STEP_CONTEXT;
  const initialSpeed: Speed = opts.initialSpeed ?? SPEED_MULTIPLIERS[0];
  let state: GameState | null = null;
  let speed: Speed = 0;
  let actionLog: ActionLogEntry[] = [];
  let lastError: ActionError | null = null;
  let frac = 0;
  let fault: string | null = null;
  let version = 0;
  let speed64 = false;
  const listeners = new Set<(r: ChangeReason) => void>();

  const emit = (r: ChangeReason): void => {
    version++;
    for (const fn of listeners) fn(r);
  };

  const reset = (s: GameState | null, sp: Speed): void => {
    state = s;
    speed = s ? sp : 0;
    actionLog = [];
    lastError = null;
    frac = 0;
    fault = null;
  };

  /** 逐日推进最多 whole 天；遇到待决决策停下。模拟层抛错时暂停并记下 fault（不让墙钟循环崩掉）。 */
  const stepDays = (whole: number): number => {
    const s = state;
    if (!s || fault !== null) return 0;
    let n = 0;
    try {
      while (n < whole && s.events.pending === null && !s.run.over) {
        stepDayInPlace(s, ctx);
        n++;
      }
    } catch (e) {
      fault = tr(`模拟在第 ${s.day} 天出错，已暂停：${(e as Error).message}`, `The simulation failed on day ${s.day} and is paused: ${(e as Error).message}`);
      speed = 0;
      emit('speed');
    }
    return n;
  };

  const store: GameStore = {
    get state() { return state; },
    get speed() { return speed; },
    get actionLog() { return actionLog; },
    get lastError() { return lastError; },
    get dayFraction() { return frac; },
    get fault() { return fault; },

    newGame(seed, options = {}) {
      reset(createInitialState(seed, options), initialSpeed);
      emit('load');
    },

    loadState(s) {
      reset(s, 0);
      emit('load');
    },

    clear() {
      reset(null, 0);
      emit('load');
    },

    dispatch(action) {
      if (!state) {
        const r: ActionResult = { ok: false, code: 'blocked', message: tr('还没有开局', 'No run started yet') };
        lastError = { code: r.code, message: r.message, actionType: action.type, day: 0 };
        emit('action');
        return r;
      }
      const day = state.day;
      const fa = opts.onForecastAnswer ? forecastAnswerOf(state, action) : null;
      const r = applyAction(state, action);
      if (r.ok) {
        actionLog.push({ day, action });
        lastError = null;
        if (fa !== null && opts.onForecastAnswer) {
          try { opts.onForecastAnswer(state, fa.qid, fa.p); } catch { /* 跨局存档写不进去不影响这一局 */ }
        }
        // 揭晓之后、或离开旁观之后不该停在 ×64：没解锁时退回 ×16
        if (!store.availableSpeeds().includes(speed)) speed = FASTEST_BASE;
      } else {
        lastError = { code: r.code, message: r.message, actionType: action.type, day };
      }
      emit('action');
      return r;
    },

    clearError() {
      if (lastError === null) return;
      lastError = null;
      emit('action');
    },

    setSpeed(sp) {
      if (!store.availableSpeeds().includes(sp) || !state || sp === speed || (fault !== null && sp !== 0)) return;
      speed = sp;
      emit('speed');
    },

    setSpeed64Unlocked(on) {
      if (speed64 === on) return;
      speed64 = on;
      if (!store.availableSpeeds().includes(speed)) speed = FASTEST_BASE;
      emit('speed');
    },

    availableSpeeds() {
      return speed64 || state?.run.mode === 'spectator' ? SPEEDS_WITH_META : SPEEDS;
    },

    daysPerMs() {
      if (!state || speed === 0 || state.run.over) return 0;
      // 阶段四起乘流速倍数 paceScale（与推演、离线推进同一个 pacing.daysPerMinute；调度方 M5 H5b 合入时补上，原来漏乘）
      return daysPerMinute(state.phase.current, speed, state.replication.paceScale) / MS_PER_MINUTE;
    },

    advanceByRealMs(ms) {
      if (!state || !(ms > 0) || state.events.pending !== null || state.run.over) return 0;
      const rate = store.daysPerMs();
      if (rate === 0) return 0;
      frac += ms * rate;
      const whole = Math.floor(frac + DAY_EPS);
      if (whole < 1) return 0;
      const n = stepDays(Math.min(whole, MAX_DAYS_PER_CALL));
      // 推进了 n 天；没走完的整天（被决策打断或超过上限）丢掉，只留小数部分。
      frac = Math.max(0, frac - whole);
      if (n > 0) emit('tick');
      return n;
    },

    advanceDays(nDays) {
      const n = stepDays(Math.max(0, Math.floor(nDays)));
      if (n > 0) emit('tick');
      return n;
    },

    isBlocked() {
      return state !== null && state.events.pending !== null;
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },

    getVersion() { return version; },
  };
  return store;
}
