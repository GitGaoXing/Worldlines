// replication.ts — 深空自复制引擎与倍增时间的公开后验（M5 设计第 5 节、第 17 节；调度方 Q-1、Q-12）。M5 地基包 F5，完整实现。
//
// 【所有权】
// - 切片 state.replication（全部已完成轮次的观测、公开后验的缓存、流速倍数 paceScale）：只有本文件改写。
// - 舰队 Fleet 的数据放在所属切片里（belt.fleet 归 belt.ts，swarm.fleet 归 swarm.ts），但 fleetKg、defectShare、pendingKg、siteFresh、
//   cycle、cyclesDone、stamp 只许经本文件的改写接口变：startCycle、finishCycle、addPendingSeeds、clearDefects、scaleDefects、removeFleetKg。
//   share（复制份额 s）与 verify（验证档 c）是玩家的设置，所属包直接写（下一轮开始时锁定）。
//   I-9（checkReplicationInvariants）用 stamp 查：改写接口每次写完都把 fleetKg、defectShare 抄进 stamp，别处直接改就对不上。
//
// 【一轮复制】（设计 5.2）
//   T_days     = cycleBaseDaysFromTeff(max(Tsp, Tfloor))                 // 隐藏；只在 hiddenCycleBaseDays 里读世界线参数
//   knownMult  = Π parts，parts = { autonomy, verify, power, site, heat, matter }，每项 ≥ 1（I-10），一轮开始时锁定（公开）
//   z ~ N(0, 1)（流 'replication'，每轮恰好一个高斯）
//   cycleDays  = max(1, round(T_days × knownMult × exp(REPL_CYCLE_LOG_SD × z)))，endDay = startDay + cycleDays（隐藏：界面、策略不许读）
//   开始时：pendingKg 并入 K（种子不带缺陷，d 按质量稀释）；锁定 s、c、自主档、送电系数；记下这一轮一次扣掉的地球配套（调用方扣）。
//   结束时（day ≥ endDay；调用方在自己的槽里查 cycleDueToday）：
//     好工厂 G = K(1 − d)，坏工厂 B = K·d；om = outputMult（夹到 [0, 1]）对全部产出都乘（坏工厂抢原料时谁都少产）。
//     好工厂的后代 G·s·Y·om（其中 ε 份带缺陷）；坏工厂也复制：后代 B·s·Y·om 全带缺陷（坏工厂造出来的更坏）；产品的投入只来自好工厂：G·(1 − s)·om。
//     ε = DEFECT_BASE × VERIFY_DEFECT_MULT[c] × techEffect('replicationDefect') × (1 + DEFECT_INHERIT × d) × s；
//     newKg = (G + B)·s·Y·om = K·s·Y·om；newDefectKg = ε·G·s·Y·om + B·s·Y·om；d' = (B + newDefectKg) / (K + newKg)；K' = K + newKg；记观测、重算后验与 paceScale。
//     （s = 1 一直复制、不验证时 d 单调上升，过得了警戒线；抽检、全检慢得多；“清除”丢质量 K·d，“隔离复检”每轮 scaleDefects 修好一部分、不丢质量。）
//   一轮之内 K、d、产品都不变（硬要求 1：消耗在开始时一次扣，产出在结束时一次交付，一轮之内没有随 T 连续变化的可见量）。
//
// 【公开后验】（设计 5.3）replicationGrid / replicationPosterior：纯函数，只读公开观测和 PRIORS 里 Tsp、Tfloor 的形状（不读 world.params）。
//   y_i = ln(days_i / knownMult_i) ~ N(g(u), σ_c²)，u = ln T_eff（年），g(u) = ln(cycleBaseDaysFromTeff(e^u))；充分统计量 n、ȳ。
//   先验：T_eff = max(Tsp, Tfloor)，CDF F(t) = Φ(a)·Φ(b)，a = (ln t − ln m_sp)/σ_sp，b = (ln t − ln m_fl)/σ_fl，σ = ln(p95/p5)/(2·Z95)；
//   ln t 上的密度 φ(a)Φ(b)/σ_sp + Φ(a)φ(b)/σ_fl，截在 [REPL_POSTERIOR_T_MIN_YEARS, REPL_POSTERIOR_T_MAX_YEARS] 上归一化。
//   数值积分：REPL_POSTERIOR_GRID 个格点（240 格）铺在“定义域 ∩ 似然的 ±REPL_POSTERIOR_LIK_WINDOW_SD 个标准差”上（似然中心在域外时
//   铺到边上，覆盖 q − q_min ≤ W²/2 的那一段，见 window），每格 4 点高斯–勒让德；分位数在格内用牛顿法（带二分保护）解到机器精度。
//   与暴力积分（40 万格）的相对误差远小于 1e-6（tests/m5-foundation）。
//   输出 ReplicationPosterior：中位、10% / 90% 分位（一轮的基准用时，天）、ln(基准用时 天) 的后验均值与标准差。
//   state.replication.post 是缓存（一轮结束时重算；可从 obs 重建，迁移时为 null）；没有观测时用先验（currentPosterior）。
// 【流速倍数】paceScale = clamp(后验中位（天）/ DAYS_PER_YEAR / PACE_T_REF_YEARS, PACE_SCALE_MIN, PACE_SCALE_MAX)（Q-1、设计 15.4），
//   只在一轮结束时变；开局（还没有观测）用先验中位（0.541 年 → 1.08）。pacing.ts 只在阶段 ≥ 4 时乘它。
// 【复制题与参数题】（设计 5.4）这里只给纯函数：cycleQuestionThresholdDays、cyclePredictiveP（后验预测，含先验 = priorGrid()）、
//   paramPosteriorP / paramPriorP；出题、结算在 signals.ts（askCycleQuestion / settleCycleQuestion / maybeAskParamQuestion，D5 实现），
//   startCycle / finishCycle 在固定的位置调它们（调用方不用管）。参数题的揭晓用 settleParamOutcome（读隐藏的 T，只许揭晓时调）。
// 【信息边界】（设计第 17 节）只有本文件读 world.params 的 Tsp / Tfloor（hiddenCycleBaseDays、settleParamOutcome）；界面与默认策略只经
//   fleetPublicView（不含 endDay）、replicationPosterior / currentPosterior 读。tests/m5-foundation 在 src/sim 里搜这两个词。
// 随机流：'replication'（startCycle 里恰好一个高斯；没有舰队开轮就不抽，阶段四以前没人抽）。
// 【不许碰】别的切片（舰队的设置字段除外，见上）。

import {
  BELT_ENERGY_SHARE, BELT_POWER_FACTOR_MIN, DAYS_PER_YEAR, DEEPSPACE_CYCLE_MULT_BY_AUTONOMY, DEFECT_BASE, DEFECT_INHERIT,
  PACE_SCALE_MAX, PACE_SCALE_MIN, PACE_T_REF_YEARS, REPL_CYCLE_LOG_SD, REPL_FIRST_CYCLE_MULT, REPL_OBS_CAP, REPL_POSTERIOR_GRID,
  REPL_POSTERIOR_LIK_WINDOW_SD, REPL_POSTERIOR_T_MAX_YEARS, REPL_POSTERIOR_T_MIN_YEARS, REPL_T_COMPRESS_EXP, REPL_T_COMPRESS_REF_YEARS,
  REPL_T_SCALE, REPL_YIELD, VERIFY_CYCLE_MULT, VERIFY_DEFECT_MULT,
} from '../data/balance';
import { PRIORS } from '../data/priors';
import { gaussian } from './random';
import { Z95 } from './rng';
import { techEffect } from './tech';
import { askCycleQuestion, maybeAskParamQuestion, settleCycleQuestion } from './signals';
import type { GameState, InitContext } from './state';

// ============================================================================
// 类型（设计 3.2）
// ============================================================================

/** 两支自复制舰队：小行星带（belt.fleet）、水星（swarm.fleet；阶段六的计算层也由它造）。 */
export const FLEET_IDS = ['belt', 'mercury'] as const;
export type FleetId = (typeof FLEET_IDS)[number];
/** 验证档：0 不验证 / 1 抽检 / 2 全检。 */
export type VerifyLevel = 0 | 1 | 2;
export const MAX_VERIFY = 2;

/** 一轮的已知修正（公开，界面拆开显示）；每项 ≥ 1。 */
export const KNOWN_MULT_PARTS = ['autonomy', 'verify', 'power', 'site', 'heat', 'matter'] as const;
export type KnownMultPart = (typeof KNOWN_MULT_PARTS)[number];

/** 改写接口最近一次写下的舰队质量与缺陷份额（I-9 对账用；只由本文件写）。 */
export interface FleetStamp {
  kg: number;
  defect: number;
  /** 最近一次改写的游戏日；没改过为 -1。 */
  day: number;
}

/** 一支自复制舰队。 */
export interface Fleet {
  /** 工作中的工厂质量 K，kg。只在一轮开始 / 结束、清除缺陷、回收时变（I-9）。 */
  fleetKg: number;
  /** 带缺陷的份额 d ∈ [0, 1)。 */
  defectShare: number;
  /** 设置：下一轮的复制份额 s ∈ [0, 1]（一轮开始时锁定）。 */
  share: number;
  /** 设置：下一轮的验证档（一轮开始时锁定）。 */
  verify: VerifyLevel;
  /** 到了但还没并进来的种子，kg（下一轮开始时并入）。 */
  pendingKg: number;
  /** 下一轮是不是这个场址的第一轮（调试倍数 REPL_FIRST_CYCLE_MULT）。 */
  siteFresh: boolean;
  cycle: CycleRun | null;
  /** 这支舰队完成的轮数。 */
  cyclesDone: number;
  stamp: FleetStamp;
}

/** 进行中的一轮。endDay 是隐藏的：界面、默认策略都不许读（用 fleetPublicView）。 */
export interface CycleRun {
  /** 舰队内第几轮（1 起）。 */
  n: number;
  startDay: number;
  /** 【隐藏】结束日。 */
  endDay: number;
  /** 已知修正之积（≥ 1；公开）。 */
  knownMult: number;
  parts: Record<KnownMultPart, number>;
  /** 锁定的设置：复制份额、验证档、自主档（0–3）、送电系数 e ∈ (0, 1]。 */
  share: number;
  verify: VerifyLevel;
  autonomy: number;
  powerFactor: number;
  /** 开始时的 K（并入种子之后），kg。 */
  inputKg: number;
  /** 开始时一次扣掉的地球配套，kg（调用方扣，这里只记）。 */
  vitaminsKg: number;
  /** 这一轮挂的复制题 id（signals.askCycleQuestion 给；没有为 null）。 */
  questionId: string | null;
}

/** 一条已完成的观测（公开）。 */
export interface CycleObs {
  fleet: FleetId;
  n: number;
  startDay: number;
  /** 这一轮实际用了几天（≥ 1）。 */
  days: number;
  knownMult: number;
}

/** 公开后验的摘要（存进 replication.post）。天 = 一轮的基准用时（knownMult = 1 时的中位用时），按游戏日。 */
export interface ReplicationPosterior {
  /** 观测条数。 */
  n: number;
  medianDays: number;
  /** 10%、90% 分位（80% 区间）。 */
  lo80Days: number;
  hi80Days: number;
  /** ln(基准用时，天) 的后验均值与标准差。 */
  meanLn: number;
  sdLn: number;
}

export interface ReplicationState {
  /** 全部已完成轮次（两支舰队混在一起，最旧的在前；超过 REPL_OBS_CAP 丢最旧的）。 */
  obs: CycleObs[];
  /** 缓存：一轮结束时重算的后验摘要；还没有观测（或刚从第 6 版存档迁移）时为 null，读用 currentPosterior。 */
  post: ReplicationPosterior | null;
  /** 阶段四至六的流速倍数（Q-1；只在一轮结束时更新；pacing.ts 只在阶段 ≥ 4 时乘）。 */
  paceScale: number;
}

/** 一轮开始时调用方给的输入（startCycle）。 */
export interface CycleInputs {
  /** 这一轮锁定的自主档（0–3；深空业务域的委托档，A5 / B5 读 oversight）。 */
  autonomy: number;
  /** 送电系数 e ∈ (0, 1]（小行星带的发电 / 需求；水星为 1）。 */
  powerFactor: number;
  /** 散热倍数 M_heat（≥ 1；水星，B5）；小行星带为 1。 */
  heatMult: number;
  /** 物质枯竭倍数 M_matter（≥ 1；C5）；没有时为 1。 */
  matterMult: number;
  /** 这一轮一次扣掉的地球配套，kg（调用方已经从库存扣掉）。 */
  vitaminsKg: number;
}

/** finishCycle 的结果（调用方按自己的产品产率与去向分配）。 */
export interface CycleResult {
  /** 新工厂（全部后代，好工厂的加坏工厂的），kg（已并进 K）。 */
  newKg: number;
  /** 新工厂里带缺陷的质量，kg（好工厂后代里的 ε 份 + 坏工厂的全部后代）。 */
  newDefectKg: number;
  /** 产品的投入，kg = K(1 − d)·om·(1 − s)（只有好工厂做产品）；产品质量 = 它 × 产品产率（FILM_YIELD 等，调用方乘）。 */
  productInputKg: number;
  /** 这一轮新增的缺陷份额 ε。 */
  defectAdded: number;
  obs: CycleObs;
}

// ============================================================================
// 初值与舰队的改写接口
// ============================================================================

/** 空舰队（belt.ts、swarm.ts 的 initX 调；默认设置：全复制、不验证，所属包可以在自己的 initX 里改设置）。 */
export function initFleet(): Fleet {
  return {
    fleetKg: 0, defectShare: 0, share: 1, verify: 0, pendingKg: 0, siteFresh: true, cycle: null, cyclesDone: 0,
    stamp: { kg: 0, defect: 0, day: -1 },
  };
}

/** 开局：没有观测，paceScale 取先验中位换算的值（设计 15.4）。不读 ctx.params（先验的形状来自 PRIORS，是公开的）。 */
export function initReplication(_ctx?: InitContext): ReplicationState {
  return { obs: [], post: null, paceScale: paceScaleFromPosterior(priorGrid().summary) };
}

function touch(s: GameState, f: Fleet): void {
  f.stamp.kg = f.fleetKg;
  f.stamp.defect = f.defectShare;
  f.stamp.day = s.day;
}

/** 种子到达：进 pendingKg（下一轮开始时并入 K）。kg ≤ 0 时什么都不做。 */
export function addPendingSeeds(f: Fleet, kg: number): void {
  if (kg > 0) f.pendingKg += kg;
}

/** 清除缺陷（'defectRunaway' 的“清除”）：K ← K(1 − d)，d ← 0。返回丢掉的质量，kg。可以在一轮进行中调（这一轮的 inputKg 不变）。 */
export function clearDefects(s: GameState, f: Fleet): number {
  const lost = f.fleetKg * f.defectShare;
  f.fleetKg -= lost;
  f.defectShare = 0;
  touch(s, f);
  return lost;
}

/**
 * 修复缺陷（“隔离复检”每轮结束时调）：d ← d × mult（mult 夹到 [0, 1]），K 不变。返回修好的坏工厂质量，kg = K·d·(1 − mult)。
 * 与 clearDefects 的区别：clearDefects 把坏工厂拆掉（丢质量 K·d，K ← K(1 − d)，d ← 0）；scaleDefects 不丢质量，坏工厂就地修好变成好工厂，只是只修一部分。
 */
export function scaleDefects(s: GameState, f: Fleet, mult: number): number {
  const m = mult > 0 ? (mult < 1 ? mult : 1) : 0;
  const fixed = f.fleetKg * f.defectShare * (1 - m);
  f.defectShare *= m;
  touch(s, f);
  return fixed;
}

/** 从舰队拿走 kg 的工厂（回收进计算层等；C5）。d 不变。返回实际拿走的质量，kg。 */
export function removeFleetKg(s: GameState, f: Fleet, kg: number): number {
  const x = kg > 0 ? Math.min(kg, f.fleetKg) : 0;
  if (x > 0) {
    f.fleetKg -= x;
    touch(s, f);
  }
  return x;
}

// ============================================================================
// 一轮复制
// ============================================================================

/** 一轮的基准用时，天：T_game × DAYS_PER_YEAR × REPL_T_SCALE；T_game 按备用的压缩映射（REPL_T_COMPRESS_EXP = 1 时就是 T_eff）。公开换算。 */
export function cycleBaseDaysFromTeff(tEffYears: number): number {
  const tGame = BETA === 1 ? tEffYears : REPL_T_COMPRESS_REF_YEARS * (tEffYears / REPL_T_COMPRESS_REF_YEARS) ** BETA;
  return tGame * DAYS_PER_YEAR * REPL_T_SCALE;
}

/** 【隐藏】这条世界线一轮的基准用时，天（Q-1：T_eff = max(Tsp, Tfloor)，不压缩）。只在本文件里用。 */
function hiddenCycleBaseDays(s: GameState): number {
  const p = s.world.params;
  return cycleBaseDaysFromTeff(Math.max(p.Tsp, p.Tfloor));
}

/** 送电系数 e → 一轮用时的倍数 M_power = (1 − E) + E / max(e, E_MIN)（≥ 1；设计 6.3）。 */
export function powerCycleMult(powerFactor: number): number {
  const e = powerFactor > BELT_POWER_FACTOR_MIN ? (powerFactor < 1 ? powerFactor : 1) : BELT_POWER_FACTOR_MIN;
  return (1 - BELT_ENERGY_SHARE) + BELT_ENERGY_SHARE / e;
}

/** 下一轮（按舰队现在的设置和给定输入）的各项已知修正。startCycle 锁定的就是它；界面的“下一轮”预览也用它。 */
export function knownMultParts(f: Readonly<Fleet>, inputs: Readonly<CycleInputs>): Record<KnownMultPart, number> {
  const a = Math.round(inputs.autonomy);
  return {
    autonomy: DEEPSPACE_CYCLE_MULT_BY_AUTONOMY[a < 0 ? 0 : a > 3 ? 3 : a],
    verify: VERIFY_CYCLE_MULT[f.verify],
    power: powerCycleMult(inputs.powerFactor),
    site: f.siteFresh ? REPL_FIRST_CYCLE_MULT : 1,
    heat: inputs.heatMult,
    matter: inputs.matterMult,
  };
}

/** 各项之积（顺序固定）。 */
export function knownMultOf(parts: Readonly<Record<KnownMultPart, number>>): number {
  let m = 1;
  for (const k of KNOWN_MULT_PARTS) m *= parts[k];
  return m;
}

/**
 * 开一轮：并入 pendingKg、锁定设置、抽这一轮的用时（'replication' 流恰好一个高斯）、挂复制题。舰队已经在跑或没有工厂时返回 null
 * （不抽随机数、不改状态——除了并入种子：K 为 0 而 pendingKg > 0 时照样并入并开轮）。调用方先确认配套够、再扣配套、再调它。
 */
export function startCycle(s: GameState, f: Fleet, fleetId: FleetId, inputs: Readonly<CycleInputs>): CycleRun | null {
  if (f.cycle !== null) return null;
  if (!(f.fleetKg + f.pendingKg > 0)) return null;
  if (f.pendingKg > 0) {
    const k = f.fleetKg + f.pendingKg;
    f.defectShare = (f.defectShare * f.fleetKg) / k;
    f.fleetKg = k;
    f.pendingKg = 0;
  }
  const parts = knownMultParts(f, inputs);
  const knownMult = knownMultOf(parts);
  const z = gaussian(s.rng, 'replication');
  const raw = Math.round(hiddenCycleBaseDays(s) * knownMult * Math.exp(REPL_CYCLE_LOG_SD * z));
  const days = raw > 1 ? raw : 1;
  const c: CycleRun = {
    n: f.cyclesDone + 1, startDay: s.day, endDay: s.day + days, knownMult, parts,
    share: f.share, verify: f.verify, autonomy: Math.round(inputs.autonomy), powerFactor: inputs.powerFactor,
    inputKg: f.fleetKg, vitaminsKg: inputs.vitaminsKg > 0 ? inputs.vitaminsKg : 0, questionId: null,
  };
  f.cycle = c;
  f.siteFresh = false;
  touch(s, f);
  c.questionId = askCycleQuestion(s, fleetId, c);
  return c;
}

/** 这支舰队今天有没有一轮到期（调用方在自己的槽里查；到期就 finishCycle，再按新设置 startCycle）。 */
export function cycleDueToday(s: Readonly<GameState>, f: Readonly<Fleet>): boolean {
  return f.cycle !== null && s.day >= f.cycle.endDay;
}

/**
 * 结束进行中的一轮（见文件头的账）：交付新工厂、算缺陷、记观测、重算后验与 paceScale、结算复制题、按需开参数题。
 * outputMult（默认 1，∈ [0, 1]）：缺陷泛滥时的产出折扣（A5 的 'defectRunaway'“不管”分支）；对全部产出（好、坏后代与产品）同比例乘。没有进行中的一轮时返回 null。
 */
export function finishCycle(s: GameState, f: Fleet, fleetId: FleetId, outputMult = 1): CycleResult | null {
  const c = f.cycle;
  if (c === null) return null;
  const K = f.fleetKg, d = f.defectShare;
  const om = outputMult > 0 ? (outputMult < 1 ? outputMult : 1) : 0;
  const good = K * (1 - d), bad = K * d;
  const eps = DEFECT_BASE * VERIFY_DEFECT_MULT[c.verify] * techEffect(s, 'replicationDefect') * (1 + DEFECT_INHERIT * d) * c.share;
  const goodKids = good * c.share * REPL_YIELD * om, badKids = bad * c.share * REPL_YIELD * om;
  const newKg = goodKids + badKids;
  const newDefectKg = eps * goodKids + badKids;
  const productInputKg = good * om * (1 - c.share);
  const k2 = K + newKg;
  f.defectShare = k2 > 0 ? (bad + newDefectKg) / k2 : 0;
  f.fleetKg = k2;
  const obs: CycleObs = { fleet: fleetId, n: c.n, startDay: c.startDay, days: c.endDay - c.startDay, knownMult: c.knownMult };
  const r = s.replication;
  r.obs.push(obs);
  if (r.obs.length > REPL_OBS_CAP) r.obs.splice(0, r.obs.length - REPL_OBS_CAP);
  r.post = replicationPosterior(r.obs);
  r.paceScale = paceScaleFromPosterior(r.post);
  f.cycle = null;
  f.cyclesDone++;
  touch(s, f);
  settleCycleQuestion(s, c.questionId, obs);
  maybeAskParamQuestion(s);
  return { newKg, newDefectKg, productInputKg, defectAdded: eps, obs };
}

// ============================================================================
// 公开视图（界面、默认策略只经它读舰队；不含 endDay）
// ============================================================================

export interface FleetPublicView {
  fleetKg: number;
  defectShare: number;
  share: number;
  verify: VerifyLevel;
  pendingKg: number;
  siteFresh: boolean;
  cyclesDone: number;
  /** 进行中的一轮（没有为 null）：已经走了几天、锁定的设置与已知修正；不含结束日。 */
  cycle: {
    n: number; startDay: number; elapsedDays: number; knownMult: number; parts: Record<KnownMultPart, number>;
    share: number; verify: VerifyLevel; autonomy: number; powerFactor: number; inputKg: number; vitaminsKg: number;
  } | null;
}

/** 一支舰队的公开视图（A5 的 beltPublicView、B5 的 swarmPublicView 在它上面加各自的量）。 */
export function fleetPublicView(s: Readonly<GameState>, f: Readonly<Fleet>): FleetPublicView {
  const c = f.cycle;
  return {
    fleetKg: f.fleetKg, defectShare: f.defectShare, share: f.share, verify: f.verify, pendingKg: f.pendingKg, siteFresh: f.siteFresh,
    cyclesDone: f.cyclesDone,
    cycle: c === null ? null : {
      n: c.n, startDay: c.startDay, elapsedDays: s.day - c.startDay, knownMult: c.knownMult, parts: { ...c.parts },
      share: c.share, verify: c.verify, autonomy: c.autonomy, powerFactor: c.powerFactor, inputKg: c.inputKg, vitaminsKg: c.vitaminsKg,
    },
  };
}

/** 现在的公开后验（缓存；还没有观测时是先验）。 */
export function currentPosterior(s: Readonly<GameState>): ReplicationPosterior {
  return s.replication.post ?? priorGrid().summary;
}

/** 流速倍数：clamp(后验中位（天）/ DAYS_PER_YEAR / PACE_T_REF_YEARS, PACE_SCALE_MIN, PACE_SCALE_MAX)。 */
export function paceScaleFromPosterior(post: Readonly<ReplicationPosterior>): number {
  const x = post.medianDays / DAYS_PER_YEAR / PACE_T_REF_YEARS;
  return x < PACE_SCALE_MIN ? PACE_SCALE_MIN : x > PACE_SCALE_MAX ? PACE_SCALE_MAX : x;
}

// ============================================================================
// 公开后验（纯函数）
// ============================================================================

/** 压缩映射的指数（Q-1：1 = 不压缩）。 */
const BETA: number = REPL_T_COMPRESS_EXP;
const SIGMA_C = REPL_CYCLE_LOG_SD;
const LN_DAYS = Math.log(DAYS_PER_YEAR * REPL_T_SCALE);
const LN_REF = Math.log(REPL_T_COMPRESS_REF_YEARS);
const U_MIN = Math.log(REPL_POSTERIOR_T_MIN_YEARS);
const U_MAX = Math.log(REPL_POSTERIOR_T_MAX_YEARS);
const CELLS = REPL_POSTERIOR_GRID - 1;
/** 4 点高斯–勒让德的节点与权（[−1, 1] 上；算法本身的常数）。 */
const GL_X = [-0.8611363115940526, -0.33998104358485626, 0.33998104358485626, 0.8611363115940526] as const;
const GL_W = [0.34785484513745385, 0.6521451548625461, 0.6521451548625461, 0.34785484513745385] as const;
const SQRT_2PI = Math.sqrt(2 * Math.PI);
/** 80% 区间的标准正态分位（Φ⁻¹(0.9)）。 */
const Z90 = 1.2815515655446004;

/** PRIORS 里一个对数正态先验的 ln 中位与对数标准差（σ = ln(p95/p5)/(2·Z95)，与 sampleParams 的抽法一致）。 */
function lognShape(key: 'Tsp' | 'Tfloor'): { lnMed: number; sd: number } {
  const p = PRIORS.find((x) => x.key === key);
  if (p === undefined || p.kind !== 'lognormal') throw new Error(`PRIORS 里没有对数正态的 ${key}`);
  return { lnMed: Math.log(p.median), sd: Math.log(p.p95 / p.p5) / (2 * Z95) };
}
const SP = lognShape('Tsp');
const FL = lognShape('Tfloor');

/**
 * 标准正态分布函数 Φ（West 2005 里 Hart 1968 的双精度算法，相对误差约 1e-15；与 forecast/signalPanel.ts 的私有实现相同，
 * 那边不导出，按“src/sim 不依赖 src/forecast 的面板”抄一份）。下面的系数是算法本身的常数。
 */
export function normCdf(x: number): number {
  const a = Math.abs(x);
  let c: number;
  if (a > 37) c = 0;
  else {
    const e = Math.exp(-0.5 * a * a);
    if (a < 7.07106781186547) {
      let n = 3.52624965998911e-2 * a + 0.700383064443688;
      n = n * a + 6.37396220353165; n = n * a + 33.912866078383; n = n * a + 112.079291497871;
      n = n * a + 221.213596169931; n = n * a + 220.206867912376;
      let d = 8.83883476483184e-2 * a + 1.75566716318264;
      d = d * a + 16.064177579207; d = d * a + 86.7807322029461; d = d * a + 296.564248779674;
      d = d * a + 637.333633378831; d = d * a + 793.826512519948; d = d * a + 440.413735824752;
      c = (e * n) / d;
    } else {
      let b = a + 0.65; b = a + 4 / b; b = a + 3 / b; b = a + 2 / b; b = a + 1 / b;
      c = e / b / 2.506628274631;
    }
  }
  return x > 0 ? 1 - c : c;
}

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / SQRT_2PI;
}

/** u = ln T_eff（年）→ ln(一轮基准用时，天)（cycleBaseDaysFromTeff 的对数形式）。 */
function lnBaseDays(u: number): number {
  return LN_DAYS + (BETA === 1 ? u : LN_REF + BETA * (u - LN_REF));
}

/** lnBaseDays 的反函数。 */
function uFromLnBaseDays(y: number): number {
  return BETA === 1 ? y - LN_DAYS : LN_REF + (y - LN_DAYS - LN_REF) / BETA;
}

/** 先验 T_eff = max(Tsp, Tfloor) 在 u = ln T_eff 上的密度（未截断）。 */
export function priorDensityLn(u: number): number {
  const a = (u - SP.lnMed) / SP.sd, b = (u - FL.lnMed) / FL.sd;
  return (normPdf(a) * normCdf(b)) / SP.sd + (normCdf(a) * normPdf(b)) / FL.sd;
}

/** 先验 CDF：P(T_eff ≤ t)（未截断）。 */
export function priorCdf(tYears: number): number {
  const u = Math.log(tYears);
  return normCdf((u - SP.lnMed) / SP.sd) * normCdf((u - FL.lnMed) / FL.sd);
}

/** 网格后验（不进存档：纯函数的中间结果；复制题、参数题的精确概率用它）。 */
export interface GridPost {
  readonly n: number;
  /** ȳ = 观测的 ln(days / knownMult) 均值（n = 0 时为 0）。 */
  readonly ybar: number;
  /** 网格的左端（u = ln T_eff，年）、格宽、格数。 */
  readonly lo: number;
  readonly h: number;
  readonly cells: number;
  /** 似然指数的偏移（数值稳定）与归一化常数。 */
  readonly qmin: number;
  readonly z: number;
  /** 4 × cells 个积分节点的 u 与后验概率（和为 1）。 */
  readonly nodeU: readonly number[];
  readonly nodeW: readonly number[];
  /** cells + 1 个格界上的累积概率（0 … 1）。 */
  readonly cum: readonly number[];
  readonly summary: ReplicationPosterior;
}

/** 未归一化的后验密度（u 上）：先验密度 × exp(−(q(u) − qmin))，q = n(ȳ − g(u))² / (2σ_c²)。 */
function postDensity(n: number, ybar: number, qmin: number, u: number): number {
  const prior = priorDensityLn(u);
  if (n === 0) return prior;
  const r = ybar - lnBaseDays(u);
  return prior * Math.exp(-((n * r * r) / (2 * SIGMA_C * SIGMA_C) - qmin));
}

/** [a, b] 上未归一化密度的 4 点高斯–勒让德积分。 */
function integrate(n: number, ybar: number, qmin: number, a: number, b: number): number {
  const m = 0.5 * (a + b), r = 0.5 * (b - a);
  let acc = 0;
  for (let i = 0; i < 4; i++) acc += GL_W[i] * postDensity(n, ybar, qmin, m + r * GL_X[i]);
  return acc * r;
}

/** 观测的充分统计量。 */
function sufficient(obs: readonly CycleObs[]): { n: number; ybar: number } {
  const n = obs.length;
  if (n === 0) return { n: 0, ybar: 0 };
  let sum = 0;
  for (const o of obs) sum += Math.log(o.days / o.knownMult);
  return { n, ybar: sum / n };
}

/**
 * 积分窗口：定义域 ∩ 似然中心 u* 的 ±R，R = √(hw² + (u_c − u*)²)，hw = W·σ_c/(β√n)，u_c = clamp(u*, 域)。u* 在域内时 R = hw；
 * 在域外时窗口贴着最近的边、覆盖 q − q_min ≤ W²/2 的那一段（再往外的后验质量 < e^(−W²/2) × 先验的起伏，可以忽略）。
 */
function window(n: number, ybar: number): { lo: number; hi: number; qmin: number } {
  if (n === 0) return { lo: U_MIN, hi: U_MAX, qmin: 0 };
  const uStar = uFromLnBaseDays(ybar);
  const hw = (REPL_POSTERIOR_LIK_WINDOW_SD * SIGMA_C) / (BETA * Math.sqrt(n));
  const uc = uStar < U_MIN ? U_MIN : uStar > U_MAX ? U_MAX : uStar;
  const R = Math.sqrt(hw * hw + (uc - uStar) * (uc - uStar));
  const lo = Math.max(U_MIN, uStar - R), hi = Math.min(U_MAX, uStar + R);
  const r = ybar - lnBaseDays(uc);
  return { lo, hi, qmin: (n * r * r) / (2 * SIGMA_C * SIGMA_C) };
}

/** 网格后验去掉摘要的部分（算分位数时摘要还没有）。 */
type GridCore = Omit<GridPost, 'summary'>;

/** 网格后验上 u 的 p 分位（格内牛顿法，带二分保护）。cellMass 是各格未归一化的质量。 */
function quantileU(gp: GridCore, cellMass: readonly number[], p: number): number {
  // 找到 cum[k] ≤ p < cum[k+1] 的格
  let k = 0;
  while (k < gp.cells - 1 && gp.cum[k + 1] <= p) k++;
  const a = gp.lo + k * gp.h, b = a + gp.h;
  const rem = (p - gp.cum[k]) * gp.z;
  let xl = a, xr = b;
  let x = cellMass[k] > 0 ? a + gp.h * Math.min(1, Math.max(0, rem / cellMass[k])) : 0.5 * (a + b);
  for (let it = 0; it < 60; it++) {
    const r = integrate(gp.n, gp.ybar, gp.qmin, a, x) - rem;
    if (r > 0) xr = x; else xl = x;
    const fx = postDensity(gp.n, gp.ybar, gp.qmin, x);
    let xn = fx > 0 ? x - r / fx : Number.NaN;
    if (!(xn > xl && xn < xr)) xn = 0.5 * (xl + xr);
    if (Math.abs(xn - x) <= 1e-15 * Math.max(1, Math.abs(x)) || xr - xl <= 1e-15 * Math.max(1, Math.abs(x))) return xn;
    x = xn;
  }
  return x;
}

/** 网格后验（见文件头）。观测为空时就是先验（截在定义域上）。 */
export function replicationGrid(obs: readonly CycleObs[]): GridPost {
  const { n, ybar } = sufficient(obs);
  const w = window(n, ybar);
  const h = (w.hi - w.lo) / CELLS;
  const nodeU: number[] = new Array(4 * CELLS);
  const nodeW: number[] = new Array(4 * CELLS);
  const cellMass: number[] = new Array(CELLS);
  const cum: number[] = new Array(CELLS + 1);
  let z = 0;
  cum[0] = 0;
  for (let k = 0; k < CELLS; k++) {
    const m = w.lo + h * (k + 0.5), r = 0.5 * h;
    let acc = 0;
    for (let i = 0; i < 4; i++) {
      const u = m + r * GL_X[i];
      const f = GL_W[i] * r * postDensity(n, ybar, w.qmin, u);
      nodeU[4 * k + i] = u;
      nodeW[4 * k + i] = f;
      acc += f;
    }
    cellMass[k] = acc;
    z += acc;
    cum[k + 1] = z;
  }
  for (let j = 0; j < nodeW.length; j++) nodeW[j] /= z;
  for (let k = 0; k <= CELLS; k++) cum[k] /= z;
  cum[CELLS] = 1;
  // 矩：ln(基准用时，天) 的均值与标准差（两遍）
  let mean = 0;
  for (let j = 0; j < nodeU.length; j++) mean += nodeW[j] * lnBaseDays(nodeU[j]);
  let v = 0;
  for (let j = 0; j < nodeU.length; j++) { const d = lnBaseDays(nodeU[j]) - mean; v += nodeW[j] * d * d; }
  const partial: GridCore = { n, ybar, lo: w.lo, h, cells: CELLS, qmin: w.qmin, z, nodeU, nodeW, cum };
  const days = (p: number): number => Math.exp(lnBaseDays(quantileU(partial, cellMass, p)));
  const summary: ReplicationPosterior = {
    n, medianDays: days(0.5), lo80Days: days(0.1), hi80Days: days(0.9), meanLn: mean, sdLn: Math.sqrt(v),
  };
  return { ...partial, summary };
}

/** 公开后验的摘要（replicationGrid(obs).summary）。 */
export function replicationPosterior(obs: readonly CycleObs[]): ReplicationPosterior {
  return replicationGrid(obs).summary;
}

let PRIOR_GRID: GridPost | null = null;
/** 先验（没有观测时的网格后验；模块内缓存，纯函数的结果）。 */
export function priorGrid(): GridPost {
  if (PRIOR_GRID === null) PRIOR_GRID = replicationGrid([]);
  return PRIOR_GRID;
}

/** 网格后验的 CDF：P(ln T_eff ≤ u)。 */
function gridCdfU(gp: GridPost, u: number): number {
  if (u <= gp.lo) return 0;
  const hi = gp.lo + gp.cells * gp.h;
  if (u >= hi) return 1;
  let k = Math.floor((u - gp.lo) / gp.h);
  if (k >= gp.cells) k = gp.cells - 1;
  const a = gp.lo + k * gp.h;
  const p = gp.cum[k] + integrate(gp.n, gp.ybar, gp.qmin, a, u) / gp.z;
  return p < 0 ? 0 : p > 1 ? 1 : p;
}

// ============================================================================
// 复制题与参数题（设计 5.4；出题与结算在 signals.ts，D5）
// ============================================================================

/**
 * 下一轮（已知修正 knownMult）在 thresholdDays 天内完成的后验预测概率：P(max(1, round(T_days·K·e^(σz))) ≤ X)
 * = P(T_days·K·e^(σz) < ⌊X⌋ + 0.5)（X ≥ 1；X < 1 为 0）。给网格后验时按节点精确求和；给摘要时用对数正态近似
 * N(meanLn + ln K, sdLn² + σ_c²)（界面用）。先验预测概率 = cyclePredictiveP(priorGrid(), …)。
 */
export function cyclePredictiveP(post: Readonly<ReplicationPosterior> | GridPost, knownMult: number, thresholdDays: number): number {
  if (!(thresholdDays >= 1)) return 0;
  const lnX = Math.log(Math.floor(thresholdDays) + 0.5) - Math.log(knownMult);
  if ('nodeW' in post) {
    let p = 0;
    for (let j = 0; j < post.nodeW.length; j++) p += post.nodeW[j] * normCdf((lnX - lnBaseDays(post.nodeU[j])) / SIGMA_C);
    return p < 0 ? 0 : p > 1 ? 1 : p;
  }
  return normCdf((lnX - post.meanLn) / Math.sqrt(post.sdLn * post.sdLn + SIGMA_C * SIGMA_C));
}

/** 一轮用时的后验预测 80% 区间与中位，天（对数正态近似；界面“后验预测 80% 在 120–260 天”）。 */
export function cyclePredictiveInterval(post: Readonly<ReplicationPosterior>, knownMult: number): { lo80Days: number; medianDays: number; hi80Days: number } {
  const m = post.meanLn + Math.log(knownMult), sd = Math.sqrt(post.sdLn * post.sdLn + SIGMA_C * SIGMA_C);
  return { lo80Days: Math.exp(m - Z90 * sd), medianDays: Math.exp(m), hi80Days: Math.exp(m + Z90 * sd) };
}

/** 复制题的天数门槛 X = max(1, round(T_ref_days × knownMult × ratio))，T_ref_days = 先验中位（设计 5.4；ratio 取 CYCLE_Q_RATIOS，D5）。 */
export function cycleQuestionThresholdDays(knownMult: number, ratio: number): number {
  const x = Math.round(priorGrid().summary.medianDays * knownMult * ratio);
  return x > 1 ? x : 1;
}

/** 参数题“T_eff < X 年”的后验概率（按公开观测；n = 0 时是截断后的先验）。 */
export function paramPosteriorP(post: GridPost, thresholdYears: number): number {
  return thresholdYears > 0 ? gridCdfU(post, Math.log(thresholdYears)) : 0;
}

/** 参数题的先验概率（截在定义域上）。 */
export function paramPriorP(thresholdYears: number): number {
  return paramPosteriorP(priorGrid(), thresholdYears);
}

/** 【读隐藏的 T】参数题的结果 T_eff < X 年。只许在揭晓时调（meta.ts 的 D5 段）；局中调就等于告诉玩家 T。 */
export function settleParamOutcome(s: Readonly<GameState>, thresholdYears: number): boolean {
  const p = s.world.params;
  return Math.max(p.Tsp, p.Tfloor) < thresholdYears;
}

// ============================================================================
// 不变量（invariants.ts 调；I-9、I-10、I-15 与上限）
// ============================================================================

function checkFleet(s: Readonly<GameState>, name: string, f: Readonly<Fleet>): string | null {
  if (!(Number.isFinite(f.fleetKg) && f.fleetKg >= 0)) return `${name} 舰队质量 = ${f.fleetKg}`;
  if (!(f.defectShare >= 0 && f.defectShare < 1)) return `${name} 缺陷份额 = ${f.defectShare}`;
  if (!(f.share >= 0 && f.share <= 1)) return `${name} 复制份额 = ${f.share}`;
  if (!(f.verify === 0 || f.verify === 1 || f.verify === 2)) return `${name} 验证档 = ${f.verify}`;
  if (!(Number.isFinite(f.pendingKg) && f.pendingKg >= 0)) return `${name} 待并入的种子 = ${f.pendingKg}`;
  if (!(Number.isInteger(f.cyclesDone) && f.cyclesDone >= 0)) return `${name} 完成轮数 = ${f.cyclesDone}`;
  // I-9：质量与缺陷只经改写接口变
  if (f.fleetKg !== f.stamp.kg || f.defectShare !== f.stamp.defect) {
    return `I-9：${name} 舰队的质量 / 缺陷（${f.fleetKg} kg / ${f.defectShare}）没有经 replication.ts 的改写接口变（记账是 ${f.stamp.kg} kg / ${f.stamp.defect}）`;
  }
  const c = f.cycle;
  if (c !== null) {
    // I-10：每项 ≥ 1、积一致、至少一天
    for (const k of KNOWN_MULT_PARTS) if (!(c.parts[k] >= 1)) return `I-10：${name} 第 ${c.n} 轮的已知修正 ${k} = ${c.parts[k]} < 1`;
    const prod = knownMultOf(c.parts);
    if (!(Math.abs(prod - c.knownMult) <= 1e-12 * prod)) return `I-10：${name} 第 ${c.n} 轮 knownMult ${c.knownMult} ≠ 各项之积 ${prod}`;
    if (!(Number.isInteger(c.endDay) && c.endDay - c.startDay >= 1)) return `I-10：${name} 第 ${c.n} 轮 ${c.startDay} → ${c.endDay} 不到一天`;
    if (c.n !== f.cyclesDone + 1) return `${name} 进行中的是第 ${c.n} 轮，完成了 ${f.cyclesDone} 轮`;
    if (c.startDay > s.day) return `${name} 第 ${c.n} 轮的开始日 ${c.startDay} 在今天 ${s.day} 之后`;
    if (!(c.powerFactor > 0 && c.powerFactor <= 1)) return `${name} 第 ${c.n} 轮的送电系数 = ${c.powerFactor}`;
    if (!(c.vitaminsKg >= 0 && c.inputKg >= 0)) return `${name} 第 ${c.n} 轮的投入 = ${c.inputKg} kg / 配套 ${c.vitaminsKg} kg`;
  }
  return null;
}

/** 复制引擎的不变量（I-9、I-10、I-15、上限）；成立返回 null，否则返回说明。 */
export function checkReplicationInvariants(s: Readonly<GameState>): string | null {
  const r = s.replication;
  if (r.obs.length > REPL_OBS_CAP) return `观测 ${r.obs.length} 条，超过上限 ${REPL_OBS_CAP}`;
  for (const o of r.obs) {
    if (!(Number.isInteger(o.days) && o.days >= 1)) return `I-10：观测 ${o.fleet} 第 ${o.n} 轮用了 ${o.days} 天`;
    if (!(o.knownMult >= 1)) return `I-10：观测 ${o.fleet} 第 ${o.n} 轮的已知修正 ${o.knownMult} < 1`;
  }
  if (!(r.paceScale >= PACE_SCALE_MIN && r.paceScale <= PACE_SCALE_MAX)) return `流速倍数 = ${r.paceScale}`;
  if (r.post !== null && r.post.n !== r.obs.length) return `后验缓存的观测数 ${r.post.n} ≠ ${r.obs.length}`;
  const b = checkFleet(s, '小行星带', s.belt.fleet);
  if (b !== null) return b;
  const m = checkFleet(s, '水星', s.swarm.fleet);
  if (m !== null) return m;
  // I-15：观测条数 = 两支舰队完成轮数之和（不超过上限时）
  const done = s.belt.fleet.cyclesDone + s.swarm.fleet.cyclesDone;
  const want = done < REPL_OBS_CAP ? done : REPL_OBS_CAP;
  if (r.obs.length !== want) return `I-15：观测 ${r.obs.length} 条，两支舰队共完成 ${done} 轮`;
  return null;
}
