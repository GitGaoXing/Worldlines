// tick.ts — 每日步进、每周世界层、快进（advance）与重放（replay）。
//
// 游戏模式、推演模式、离线推进和自动玩家都调用这里的同一个 stepDayInPlace（硬规则 3）。
//
// 【每日固定模块顺序】（不要调换；新模块只能插在文档写明的位置，并更新这张表）
//   （一天开始前：玩家的行动 applyAction；它们记的流水进这一天、这一期——前一天的 stepEconomy 末尾已经收过账）
//    0  dispatcher.stepDispatcher （M3）调度员：已委托的业务域到了询问日，用 policy 的域函数拿行动并 applyAction（不进回放日志）
//    0b meta.stepPresets          （M5，E5）预案触发：发正常行动（applyAction，校验照常）。地基：空操作
//    1  events.stepEvents        排程：董事会、租约到期、世界线事件、模型发布 → 可能开决策
//    2  companies.stepCompanies   汽车/储能/Robotaxi、Starlink、Optimus、Neuralink、Boring 的经营现金流；合并审查期
//    3  projects.stepProjects     拨款、推进、完工（写 completedToday）、承诺到期 → 信誉
//    4  chips.stepChips           外购到货、Terafab 产出
//    4b optimus.stepOptimus       （M4）Optimus 产线与部署、劳动供给（在 5/6 之前：工厂 Optimus 当天就提高产能）。阶段一只推进年产与累计
//    5  ground.stepGround         并网排队、新机房、装芯片
//    6  launch.stepLaunch         飞行、复用、加注；写 launch.today（读昨天收盘的 orbital.manifest）
//    6b lunar.stepLunar           （M4）月面工业（发射之后：地球来的物资先到；orbital 之前：月面物料当天进装配）。阶段三才有实质动作
//    6c belt.stepBelt             （M5，A5）小行星带：种子与配套到达、一轮结束 / 开始（复制引擎 replication.ts）、缺陷、送电、薄膜、芯片厂
//    6d swarm.stepSwarm           （M5，B5）水星与戴森群：种子、一轮结束 / 开始、面积与截获、遮挡与碰撞、协调、耀斑
//    6e brain.stepBrain           （M5，C5）套娃脑：计算层建造、层温、吞吐、比特率
//                                 6c–6e 在阶段 < 4 时什么都不做、不抽随机数（地基里阶段四以后也是桩）。同一天一支舰队先结束再开下一轮。
//    7  orbital.stepOrbital       入轨记账、退化、造星进 manifest
//    8  compute.stepCompute       算力合计与三分、租金、服务收入（M3 起服务收入移交 markets）
//    8b markets.stepMarkets       （M3）六个市场的上限、玩家可卖份额、服务收入
//    9  research.stepResearch     Grok：研究支出、训练算力 → G_p、扩散、反超
//    9b tech.stepTech             （M3）科技树：研发人力 → 研究速度 → 节点进度；节点完成时重算效果键
//    9c oversight.stepOversight   （M3）监督容量、占用、对齐风险 → 可能开对齐事故决策；治理与安全研究的支出
//   10  economy.stepEconomy       利息、融资、关联交易、市值、资金压力；最后收账：清当天账，下一天是月初/季初/年初时滚账
//                                 （年初清零关联交易的年度累计）
//   11  phases.stepPhases         阶段门槛（M5 起管到阶段六的终局门槛）
//   11b meta.stepEndings          （M5，D5）结局判定、配角计数、开 'ending' 决策。地基：空操作
//   12  （每 7 天）世界层 stepWorldInPlace，WorldExo 带上玩家的在轨算力和 Grok 的 G；M5 起在轨算力之外只加深空算力里出租的那部分
//       （brain.deepSpaceLeasedFlops，Q-4；地基里为 0，x + 0 逐位不变）
//   12b signals.stepSignals       （M3）季度边界那天生成带噪声的读数（读的是刚更新的 world.reading）；年末那天开预测题决策
//   13  day += 1；history.recordHistory；（可选）invariants.checkInvariants
//
// 一天内开出的决策不会打断当天剩下的模块；它阻塞的是下一天的开始（stepDayInPlace 在 pending 时拒绝推进）。
// （M5）这一局揭晓之后（run.over）stepDayInPlace 抛 RunEndedError，advance 返回 stoppedBy = 'ended'，replay 停在那一天。
//
// 性能：热路径不分配内存（模块各自遵守；世界层读数每周分配一次）。目标每天远低于 50 微秒。

import { POLICY_INTERVAL_DAYS } from '../data/balance';
import { P0_GW, W_PER_GW } from '../data/priors';
import { START } from '../data/start2027';
import { observeWorld, stepWorldInPlace, type StepOptions, type WorldExo } from './world';
import { stepEconomy } from './economy';
import { stepEvents } from './events';
import { stepCompanies } from './companies';
import { stepProjects } from './projects';
import { stepChips } from './chips';
import { stepOptimus } from './optimus';
import { stepGround } from './ground';
import { stepLaunch } from './launch';
import { stepLunar } from './lunar';
import { stepOrbital } from './orbital';
import { stepCompute } from './compute';
import { stepResearch } from './research';
import { stepMarkets } from './markets';
import { stepTech } from './tech';
import { stepOversight } from './oversight';
import { recordWorldExo, stepSignals } from './signals';
import { stepDispatcher } from './dispatcher';
import { stepPhases } from './phases';
import { stepBelt } from './belt';
import { stepSwarm } from './swarm';
import { deepSpaceLeasedFlops, stepBrain } from './brain';
import { stepEndings, stepPresets } from './meta';
import { recordHistory } from './history';
import { checkInvariants } from './invariants';
import { isWorldStepDay } from './calendar';
import { applyAction, type ActionLogEntry, type ActionResult } from './actions';
import { cloneState, toReading, type GameState } from './state';
import type { Policy } from './policy';

export interface StepContext {
  /** 每天结束时检查不变量（测试打开；游戏和平衡测试可关掉省时间）。 */
  checkInvariants: boolean;
  /** 世界层选项（推演模式的 noPowerCap 等）；默认不传。 */
  worldOpts?: StepOptions;
}

export const DEFAULT_STEP_CONTEXT: StepContext = { checkInvariants: false };

/** 世界层 2027 年初的物理算力 C0，FLOP/s = 起点 AI 用电 × 起点每瓦算力（WorldExo.extraComputeRel 的单位）。 */
export const WORLD_C0_FLOPS = P0_GW * W_PER_GW * START.engineering.chipEfficiencyH100.value;

/** 世界层外部输入的共用对象（不分配）。 */
const EXO: WorldExo = { extraComputeRel: 0, frontierG: null };

export class TimeBlockedError extends Error {
  constructor(decisionId: string) { super(`有待决事件 ${decisionId}，时间不能推进`); this.name = 'TimeBlockedError'; }
}

/** （M5）这一局已经揭晓（run.over），时间不再推进。 */
export class RunEndedError extends Error {
  constructor() { super('这一局已经揭晓，时间不能推进'); this.name = 'RunEndedError'; }
}

/**
 * 推进世界层一周（只由 stepDayInPlace 调用）。（M5 P5）这一步的外部输入原样记进 signals 的时间线（signals.recordWorldExo），
 * 信号面板的粒子按同一条时间线推进。
 */
function stepWorldWeek(s: GameState, ctx: StepContext): void {
  EXO.extraComputeRel = (s.orbital.metrics.flops + deepSpaceLeasedFlops(s)) / WORLD_C0_FLOPS;
  EXO.frontierG = s.grok.G;
  recordWorldExo(s, EXO.extraComputeRel, EXO.frontierG);
  stepWorldInPlace(s.world.state, s.world.params, EXO, ctx.worldOpts);
  s.world.steps++;
  s.world.reading = toReading(observeWorld(s.world.state, s.world.params, EXO, ctx.worldOpts), s.world.reading.G);
}

/** 原地推进一天。有待决决策时抛 TimeBlockedError（时间不走）。 */
export function stepDayInPlace(s: GameState, ctx: StepContext = DEFAULT_STEP_CONTEXT): void {
  if (s.events.pending !== null) throw new TimeBlockedError(s.events.pending.id);
  if (s.run.over) throw new RunEndedError();
  stepDispatcher(s);
  stepPresets(s);
  stepEvents(s);
  stepCompanies(s);
  stepProjects(s);
  stepChips(s);
  stepOptimus(s);
  stepGround(s);
  stepLaunch(s);
  stepLunar(s);
  stepBelt(s);
  stepSwarm(s);
  stepBrain(s);
  stepOrbital(s);
  stepCompute(s);
  stepMarkets(s);
  stepResearch(s);
  stepTech(s);
  stepOversight(s);
  stepEconomy(s);
  stepPhases(s);
  stepEndings(s);
  if (isWorldStepDay(s.day)) stepWorldWeek(s, ctx);
  stepSignals(s);
  s.day++;
  s.stats.daysStepped++;
  recordHistory(s);
  if (ctx.checkInvariants) checkInvariants(s);
}

/** 纯函数版：拷贝后推进一天，原状态不变。 */
export function step(s: GameState, ctx: StepContext = DEFAULT_STEP_CONTEXT): GameState {
  const next = cloneState(s);
  stepDayInPlace(next, ctx);
  return next;
}

// ============================================================================
// 快进
// ============================================================================

export interface AdvanceOptions {
  /** 决策和日常操作由谁来做；不给则遇到决策就停。 */
  policy?: Policy;
  /** 成功应用的行动追加到这里（回放用）。 */
  log?: ActionLogEntry[];
  ctx?: StepContext;
  /** 进入这个阶段时停下（例如 2 = 阶段一完成）。 */
  stopAtPhase?: number;
  /** 策略的询问间隔，天；默认 POLICY_INTERVAL_DAYS。 */
  policyIntervalDays?: number;
}

/** （M5）'ended'：这一局已经揭晓（run.over），不再推进。 */
export type StopReason = 'days' | 'decision' | 'phase' | 'policyError' | 'ended';

export interface AdvanceResult {
  daysStepped: number;
  stoppedBy: StopReason;
  /** stoppedBy = 'policyError' 时，被拒绝的行动和原因。 */
  rejected?: { action: unknown; result: ActionResult };
}

/** 一天之内为了答完连环决策最多询问策略几次。 */
const MAX_POLICY_ROUNDS_PER_DAY = 16;

/**
 * 原地快进最多 days 天。每天开始时：若有待决决策或到了询问日，询问策略并应用它返回的行动（成功的记进 log）；
 * 若仍有待决决策则停下（stoppedBy = 'decision'）。自动玩家、离线推进（src/save/offline.ts：不给策略，到下一个需要拍板的事件为止）都用它。
 * 策略返回的行动被拒绝时：决策回答被拒绝 → 停下（'policyError'）；其他行动被拒绝 → 忽略，继续。
 * （M5）这一局揭晓了（run.over，开始时已经是，或策略的回答让它变成）→ 停下（'ended'）。
 */
export function advance(s: GameState, days: number, opts: AdvanceOptions = {}): AdvanceResult {
  const ctx = opts.ctx ?? DEFAULT_STEP_CONTEXT;
  const interval = opts.policyIntervalDays ?? POLICY_INTERVAL_DAYS;
  const policy = opts.policy;
  let n = 0;
  while (n < days) {
    if (s.run.over) return { daysStepped: n, stoppedBy: 'ended' };
    if (policy) {
      let rounds = 0;
      const due = s.day % interval === 0;
      while ((due && rounds === 0) || (s.events.pending !== null && rounds < MAX_POLICY_ROUNDS_PER_DAY)) {
        const pendingBefore = s.events.pending?.id ?? null;
        const actions = policy(s);
        rounds++;
        for (const a of actions) {
          const r = applyAction(s, a);
          if (r.ok) opts.log?.push({ day: s.day, action: a });
          else if (a.type === 'answerDecision') return { daysStepped: n, stoppedBy: 'policyError', rejected: { action: a, result: r } };
        }
        if (s.events.pending !== null && s.events.pending.id === pendingBefore) break; // 策略没有回答，别空转
      }
    }
    if (s.run.over) return { daysStepped: n, stoppedBy: 'ended' };
    if (s.events.pending !== null) return { daysStepped: n, stoppedBy: 'decision' };
    stepDayInPlace(s, ctx);
    n++;
    if (opts.stopAtPhase !== undefined && s.phase.current >= opts.stopAtPhase) return { daysStepped: n, stoppedBy: 'phase' };
  }
  return { daysStepped: n, stoppedBy: 'days' };
}

/**
 * 重放：从初始状态（会被拷贝，不改）出发，按日志在每天开始时应用行动，推进到 toDay。
 * 日志里的行动必须全部成功、并且能解开每个决策，否则抛错（日志与初始状态不匹配）。
 * （M5）这一局揭晓了（run.over）就停在那一天（与 advance 的 'ended' 一致）。
 */
export function replay(initial: GameState, log: readonly ActionLogEntry[], toDay: number, ctx: StepContext = DEFAULT_STEP_CONTEXT): GameState {
  const s = cloneState(initial);
  let i = 0;
  while (s.day < toDay) {
    while (i < log.length && log[i].day === s.day) {
      const r = applyAction(s, log[i].action);
      if (!r.ok) throw new Error(`replay: 第 ${s.day} 天的行动被拒绝：${r.message}`);
      i++;
    }
    if (i < log.length && log[i].day < s.day) throw new Error('replay: 日志没有按日期排序');
    if (s.run.over) break;
    stepDayInPlace(s, ctx);
  }
  return s;
}
