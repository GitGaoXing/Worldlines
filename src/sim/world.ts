// world.ts — 世界层：算力、G、研发反馈、六类工作、机器人、世界产出、太空。
// 逐式移植自 prototype/world_v0.mjs 的 run()；变量名与原型保持一致，方便对照。
// 每一步 = 原型 while 循环的一次迭代，顺序不变：推导（deriveWorld）→ 写回本周更新 → 标记里程碑 → 积分。
// 单位：时间为小数年；算力、软件、电力用相对 2027-01-01 的自然对数；G 是有效算力高出 2026 年底前沿的量级数（OOM）。

import {
  ABSORB_SPEEDUP_EXTRA, ABSORB_SPEEDUP_SLOPE, AHAT_MAX, AMDAHL_AT_AR, AMDAHL_POST_AR_EXP, AR_SHARE_AT_AR, CATS,
  CLOSURE_CAP, COG_COMPUTE_BOOST, DEPLOY_SPEEDUP_EXTRA, DEPLOY_SPEEDUP_SLOPE, DT, FAB_CAP_OOM, GOV_SLOW,
  GOV_TRIGGER_OOM, GWP_BASE_GROWTH, G_THRESHOLD_FLOOR, IND_PRECLOSURE_FACTOR, K1_W, K2_W, LH_GROWTH0,
  LH_GROWTH_HALFLIFE, LN10, LN2, LN_P_EARTH, LOGIT95, MANUAL_WORKERS, MS_COG90, MS_GWP10, MS_GWP30, MS_HALF,
  MS_P1TW_GW, MS_ROBOT1B, N_CATS, P0_GW, PHYS_COVER_FLOOR, ROBOT_LIFETIME, ROBOT_STOCK0_PER_PROD, ROB_CAP_LEAD,
  ROB_CAP_SLOPE, ROB_DEMAND_MAX, ROB_DEMAND_MIN, ROB_DEMAND_SCALE, ROB_SATURATION, ROB_STRUCT_OFFSET, SPACE_DELAY,
  SPACE_SEED_W, T0, TIND_SPEEDUP_PER_OOM, T_END, WINTER_COMPUTE_FACTOR, WINTER_ROBOT_FACTOR, WORKERS_PER_ROBOT,
  type WorldParams,
} from '../data/priors';
import { clamp } from './rng';

export const sig = (x: number): number => 1 / (1 + Math.exp(-x));
export const logit = (p: number): number => Math.log(p / (1 - p));

/** logit(0.997)：AR 处的研究自动化份额。与原型 `logit(0.997)` 相同。 */
const LOGIT_A1 = logit(AR_SHARE_AT_AR);
/** 各类工作起点可做份额的 logit（原型每步重算 logit(c.can0)，结果相同）。 */
const CAT_L0: readonly number[] = CATS.map((c) => logit(c.can0));
/** 太空功率到 K=1、K=2 时相对 1 GW 种子的自然对数。 */
const LN_K1 = Math.log(K1_W / SPACE_SEED_W);
const LN_K2 = Math.log(K2_W / SPACE_SEED_W);
/** Math.log(GOV_SLOW)，预先算好（Math.log(1) = 0 精确）。 */
const LN_GOV_SLOW = Math.log(GOV_SLOW);

// ============================================================================
// 类型
// ============================================================================

/** 里程碑与快照的键。日期类为小数年；G2028 等是该年年初的读数；capShare、mAR 见原型。 */
export type MilestoneKey =
  | 'AR' | 'AGI' | 'ROB' | 'ASI' | 'ROUTINE50' | 'COG50' | 'COG90' | 'PHYS50' | 'GWP10' | 'GWP30'
  | 'ROBOT1B' | 'P1TW' | 'PEARTH' | 'K1' | 'K2' | 'C0' | 'C1' | 'C2' | 'C3' | 'C4' | 'C5';
export type SnapshotKey =
  | 'G2028' | 'S2028' | 'P2028' | 'A2028' | 'G2029' | 'S2029' | 'P2030' | 'A2030' | 'P2035' | 'A2035'
  | 'capShare' | 'mAR';
/** 原型的 ms 对象：只含已发生的键（未发生即不存在，不写 undefined）。 */
export type MilestoneRecord = { [K in MilestoneKey | SnapshotKey]?: number };

const C_KEYS: readonly MilestoneKey[] = ['C0', 'C1', 'C2', 'C3', 'C4', 'C5'];

/**
 * 世界层状态：原型 run() 的全部循环变量。纯 JSON 数据（数、数组、普通对象、null），可直接存档。
 * 与原型的唯一形式差别：lnPspace 用 0 表示“太空扩张尚未启动”（原型用 null；原型只在启动时把它置 0 再累加，
 * 别处不读它，所以算术完全相同）。这样热循环里不会因为可空字段而装箱分配。
 */
export interface WorldState {
  /** 小数年。 */
  t: number;
  /** 物理算力（电力 × 能效），相对 2027 年初的自然对数。 */
  lnC: number;
  /** AI 用电（IT 功率），相对 P0 的自然对数。 */
  lnP: number;
  /** 每瓦算力累计进步，OOM。 */
  eff: number;
  /** 每年可新增的 AI 功率，相对 P0 的自然对数。 */
  lnB: number;
  /** 累计研究投入，自然对数。 */
  lnQ: number;
  /** 人类研究人力，自然对数。 */
  lnLh: number;
  /** GWP，相对 2027 年初的自然对数。 */
  lnY: number;
  /** GWP 中已被经济吸收的 AI 增量，自然对数。 */
  lnYa: number;
  /** 六类工作已实现的自动化份额。 */
  aHat: number[];
  /** 通用机器人年产量，台/年。 */
  prod: number;
  /** 通用机器人存量，台。 */
  nRob: number;
  /** 太空功率相对 1 GW 的自然对数；0 = 尚未启动（见上）。 */
  lnPspace: number;
  /** 监管减速结束时刻；null = 尚未触发。 */
  govUntil: number | null;
  /** 太空扩张启动时刻；null = 尚未确定。 */
  spaceStart: number | null;
  /** ASI 之前的周数，以及其中电力封顶的周数。 */
  weeks: number;
  capWeeks: number;
  /** 一年平滑的 GWP 增速，nat/年。 */
  gYsm: number;
  /** 起点的自动化产出倍数（第一步写入）。 */
  lnMult0: number | null;
  /** 机器人闭环后的自我复制增量，自然对数。 */
  lnRep: number;
  /** 里程碑记录（原型的 ms）。 */
  ms: MilestoneRecord;
}

/**
 * 【扩展点，原型没有】游戏层对世界层的外部输入。默认值（0 / null）下算术路径与原型逐位相同。
 * - extraComputeRel：地面电力上限之外的额外物理算力（玩家的在轨算力），以世界 2027 年初算力 C0 为单位。
 *   只进入 G：G = (ln(exp(lnC) + extraComputeRel) + lnS) / ln10。研究投入里的实验算力仍用 lnC。
 * - frontierG：玩家反超前沿后的能力等级；比模型的 G 高时替换 G。
 */
export interface WorldExo {
  extraComputeRel?: number;
  frontierG?: number | null;
}

export interface StepOptions {
  /** 关掉地面电力建设速度的封顶（原型 opts.noPowerCap）。 */
  noPowerCap?: boolean;
}

/**
 * 一步之内推导出的量（不含积分）。“本周更新”类字段（aHat、prod、nRob、lnYa、gYsm …）是这一步写回状态后的值，
 * 也就是原型在里程碑判定和 --trace 记录时看到的值。
 */
export interface WorldDerived {
  t: number;
  /** 积分前的 lnC、lnP（原型记录行用它们）。 */
  lnC: number;
  lnP: number;
  lnS: number;
  G: number;
  aR: number;
  mL: number;
  govUntil: number | null;
  slow: number;
  inWinter: boolean;
  dlnQ: number;
  /** 各类工作 AI 能做的份额 c_j(G)（体力类已按机器人覆盖率封顶）。 */
  target: Float64Array;
  /** 本周更新后的已实现份额。 */
  aHat: Float64Array;
  aCog: number;
  aPhys: number;
  lnMult: number;
  TindEff: number;
  closed: boolean;
  prod: number;
  nRob: number;
  gEff: number;
  gP: number;
  /** 本步电力建设速度是否封顶了算力增长。 */
  capBinds: boolean;
  gB: number;
  /** 人类研究人力增速，nat/年。 */
  gLh: number;
  lnMult0: number;
  lnRep: number;
  lnYa: number;
  lnYnew: number;
  gYsm: number;
}

export function createDerived(): WorldDerived {
  return {
    t: 0, lnC: 0, lnP: 0, lnS: 0, G: 0, aR: 0, mL: 0, govUntil: null, slow: 1, inWinter: false, dlnQ: 0,
    target: new Float64Array(N_CATS), aHat: new Float64Array(N_CATS), aCog: 0, aPhys: 0, lnMult: 0, TindEff: 0,
    closed: false, prod: 0, nRob: 0, gEff: 0, gP: 0, capBinds: false, gB: 0, gLh: 0, lnMult0: 0, lnRep: 0,
    lnYa: 0, lnYnew: 0, gYsm: 0,
  };
}

/** 原地步进共用的暂存区（单线程；Web Worker 各有一份模块实例）。 */
const SCRATCH: WorldDerived = createDerived();
const NO_OPTS: StepOptions = {};

// ============================================================================
// 初始化
// ============================================================================

export function initWorld(p: WorldParams): WorldState {
  return {
    t: T0,
    lnC: 0, lnP: 0, eff: 0,
    lnB: Math.log(p.b0 / P0_GW),
    lnQ: 0, lnLh: 0,
    lnY: 0, lnYa: 0,
    aHat: CATS.map((c) => c.done0),
    prod: p.prod0, nRob: ROBOT_STOCK0_PER_PROD * p.prod0,
    lnPspace: 0,
    govUntil: null, spaceStart: null,
    weeks: 0, capWeeks: 0,
    gYsm: GWP_BASE_GROWTH, lnMult0: null, lnRep: 0,
    ms: {},
  };
}

export function cloneWorldState(s: WorldState): WorldState {
  return { ...s, aHat: s.aHat.slice(), ms: { ...s.ms } };
}

// ============================================================================
// 推导：原型循环体里积分之前的全部计算。不改动状态，结果写进 d。
// ============================================================================

export function deriveWorld(s: WorldState, p: WorldParams, exo: WorldExo | undefined, opts: StepOptions, d: WorldDerived): WorldDerived {
  const t = s.t;
  const lnC = s.lnC, lnP = s.lnP, lnLh = s.lnLh, lnQ = s.lnQ, nRob0 = s.nRob;
  const SmaxLn = p.Smax * LN10;
  const lnS = SmaxLn * (1 - Math.exp(-(p.r * lnQ) / SmaxLn));
  let G: number;
  // 【扩展】在轨算力：只在非默认值时走另一条算术路径，默认路径与原型逐位相同。
  const extra = exo === undefined ? 0 : (exo.extraComputeRel ?? 0);
  if (extra > 0) G = (Math.log(Math.exp(lnC) + extra) + lnS) / LN10;
  else G = (lnC + lnS) / LN10;
  // 【扩展】玩家反超前沿。
  const frontierG = exo === undefined ? null : (exo.frontierG ?? null);
  if (frontierG !== null && frontierG > G) G = frontierG;

  // ---- 研究自动化与研究投入
  const logitA0 = logit(p.aR0);
  const aR = sig(logitA0 + (LOGIT_A1 - logitA0) * (G / p.G_AR));
  const amdahl = G < p.G_AR ? 1 / (1 - aR) : AMDAHL_AT_AR * Math.pow(10, AMDAHL_POST_AR_EXP * (G - p.G_AR));
  const supply = 1 + (p.nu * Math.pow(10, G - p.G_AR)) / Math.exp(lnLh);
  const mL0 = 1 / (1 - p.aR0);
  const mL = Math.min(amdahl, Math.max(supply, mL0));
  const lnL = lnLh + Math.log(mL);                    // 起点的研究速度 = 历史速度 × 当前的 AI 助力
  let govUntil = s.govUntil;
  if (p.gov && govUntil === null && G >= p.G_AR - GOV_TRIGGER_OOM) govUntil = t + p.govLen;
  let slow = 1;
  if (govUntil !== null && t < govUntil) slow = GOV_SLOW;
  const inWinter = p.winter && t >= p.winterStart && t < p.winterStart + p.winterLen && s.ms.AR === undefined;
  const lnR = Math.log(p.rhoHist) + p.aL * lnL + p.aX * lnC + (slow === 1 ? 0 : LN_GOV_SLOW);   // = Math.log(slow)，逐位相同
  const dlnQ = Math.exp(lnR - lnQ) * DT;

  // ---- 六类工作的自动化
  const cover = Math.min(1, (nRob0 * WORKERS_PER_ROBOT) / MANUAL_WORKERS);   // 一台机器人顶 2.5 个人
  let aCog = 0, wCog = 0, aPhys = 0, wPhys = 0, lnXc = 0, lnXp = 0;
  const speed = 1 + DEPLOY_SPEEDUP_EXTRA * sig(DEPLOY_SPEEDUP_SLOPE * (G - p.G_AGI));   // AGI 之后部署最多快到 3 倍
  const aHatS = s.aHat, target = d.target, aHatD = d.aHat;
  for (let j = 0; j < N_CATS; j++) {
    const c = CATS[j];
    const Gj = Math.max(G_THRESHOLD_FLOOR, (c.phys ? p.G_ROB : p.G_AGI) + c.off);
    const l0 = CAT_L0[j];
    let tgt = sig(l0 + (LOGIT95 - l0) * (G / Gj));   // 从今天能做的份额出发，到门槛处达到 95%
    if (c.phys) tgt = Math.min(tgt, Math.max(cover, PHYS_COVER_FLOOR));
    const tau = (p.tauDep * c.lag) / speed;
    const a0 = aHatS[j];
    const next = Math.min(AHAT_MAX, a0 + ((tgt - a0) / tau) * DT);
    const a = next > a0 ? next : a0;
    target[j] = tgt;
    aHatD[j] = a;
    if (c.phys) { lnXp -= c.w * Math.log(1 - a); aPhys += c.w * a; wPhys += c.w; }
    else { lnXc -= c.w * Math.log(1 - a); aCog += c.w * a; wCog += c.w; }
  }
  aCog /= wCog; aPhys /= wPhys; lnXc /= wCog; lnXp /= wPhys;
  const rho = (p.sigma - 1) / p.sigma;
  const lnMult = Math.abs(rho) < 1e-6 ? wCog * lnXc + wPhys * lnXp
    : Math.log(wCog * Math.exp(rho * lnXc) + wPhys * Math.exp(rho * lnXp)) / rho;

  // ---- 机器人
  const capStruct = sig(ROB_CAP_SLOPE * (G - (p.G_ROB - ROB_STRUCT_OFFSET) + ROB_CAP_LEAD));
  const capUnstr = sig(ROB_CAP_SLOPE * (G - p.G_ROB + ROB_CAP_LEAD));
  const TindEff = Math.max(p.Tfloor, p.Tind / (1 + TIND_SPEEDUP_PER_OOM * Math.max(0, G - p.G_ROB)));
  const closed = capUnstr > CLOSURE_CAP && G >= p.G_AGI;     // 机器人能造机器人，工业闭环
  let gRobNow = Math.log(p.gRob) * clamp(ROB_DEMAND_SCALE * capStruct, ROB_DEMAND_MIN, ROB_DEMAND_MAX);
  if (closed) gRobNow = Math.max(gRobNow, LN2 / TindEff);
  gRobNow *= Math.max(0, 1 - nRob0 / ROB_SATURATION);
  if (inWinter) gRobNow *= WINTER_ROBOT_FACTOR;
  const prod = s.prod * Math.exp(gRobNow * DT);
  const nRob = nRob0 + (prod - nRob0 / ROBOT_LIFETIME) * DT;

  // ---- 算力：先算需求侧增速，再拆成能效和电力，电力受建设速度约束
  let gC = LN10 * (p.gKinf + (p.gK0 - p.gKinf) * Math.pow(0.5, (t - T0) / p.tauK));
  if (inWinter) gC = LN10 * p.gKinf * WINTER_COMPUTE_FACTOR;
  gC += LN10 * COG_COMPUTE_BOOST * aCog;                 // AI 收入和 AI 设计的芯片抬高投资
  gC = Math.min(gC, LN10 * FAB_CAP_OOM);                 // 晶圆厂扩产的上限，机器人闭环前有效
  const gInd = (LN2 / TindEff) * aPhys * (closed ? 1 : IND_PRECLOSURE_FACTOR);
  gC = (gC + gInd) * slow;
  const gEff = s.eff < p.effMax ? LN10 * p.gEff0 * (1 + aCog) * slow : 0;
  let gP = Math.max(0, gC - gEff);
  let capBinds = false;
  if (!opts.noPowerCap) {
    const gPmax = lnP >= LN_P_EARTH ? 0 : Math.exp(s.lnB - lnP);
    if (gP > gPmax) { gP = gPmax; capBinds = true; }
  }
  const gB = (inWinter ? 0 : Math.log(p.gB)) + gInd;

  // ---- GWP：潜在增量经过一段吸收时滞才进入产出
  const lnMult0 = s.lnMult0 === null ? lnMult : s.lnMult0;
  const lnRep = s.lnRep + (LN2 / TindEff) * aHatD[4] * aHatD[5] * (closed ? 1 : 0) * DT;
  const tauAbs = p.tauDep / (1 + ABSORB_SPEEDUP_EXTRA * sig(ABSORB_SPEEDUP_SLOPE * (G - p.G_ASI)));   // ASI 之后最多快到 3 倍
  const lnYa = s.lnYa + (((lnMult - lnMult0) + lnRep - s.lnYa) / tauAbs) * DT;
  const lnYnew = GWP_BASE_GROWTH * (t - T0) + lnYa;
  const gYsm = s.gYsm + ((lnYnew - s.lnY) / DT - s.gYsm) * DT;   // 一年平滑

  // ---- 人类研究人力的增速（积分时用）
  const gLh = inWinter ? 0 : LH_GROWTH0 * Math.pow(0.5, (t - T0) / LH_GROWTH_HALFLIFE);

  d.t = t; d.lnC = lnC; d.lnP = lnP; d.lnS = lnS; d.G = G; d.aR = aR; d.mL = mL;
  d.govUntil = govUntil; d.slow = slow; d.inWinter = inWinter; d.dlnQ = dlnQ;
  d.aCog = aCog; d.aPhys = aPhys; d.lnMult = lnMult; d.TindEff = TindEff; d.closed = closed;
  d.prod = prod; d.nRob = nRob; d.gEff = gEff; d.gP = gP; d.capBinds = capBinds; d.gB = gB; d.gLh = gLh;
  d.lnMult0 = lnMult0; d.lnRep = lnRep; d.lnYa = lnYa; d.lnYnew = lnYnew; d.gYsm = gYsm;
  return d;
}

// ============================================================================
// 步进
// ============================================================================

/**
 * 原地推进一周（原型 while 循环的一次迭代）。不分配内存（除了里程碑第一次出现时给 ms 加键）。
 * 返回本步的推导量；返回的是模块内共用的暂存对象，下一次调用会覆盖它。
 */
export function stepWorldInPlace(s: WorldState, p: WorldParams, exo?: WorldExo, opts: StepOptions = NO_OPTS): WorldDerived {
  const d = deriveWorld(s, p, exo, opts, SCRATCH);
  const t = d.t;
  const ms = s.ms;

  // ---- 写回本周更新（原型在推导过程中就地改的那些量）
  s.govUntil = d.govUntil;
  for (let j = 0; j < N_CATS; j++) s.aHat[j] = d.aHat[j];
  s.prod = d.prod;
  s.nRob = d.nRob;
  if (d.capBinds && ms.ASI === undefined) s.capWeeks++;
  if (ms.ASI === undefined) s.weeks++;
  s.lnMult0 = d.lnMult0;
  s.lnRep = d.lnRep;
  s.lnYa = d.lnYa;
  s.gYsm = d.gYsm;

  // ---- 里程碑（原型里 C0–C5 在工作循环中标记，早于下面各项；顺序保持一致）
  for (let j = 0; j < N_CATS; j++) {
    if (s.aHat[j] >= MS_HALF && ms[C_KEYS[j]] === undefined) ms[C_KEYS[j]] = t;
  }
  const G = d.G, lnP = d.lnP, aCog = d.aCog, aPhys = d.aPhys;
  const P_GW = P0_GW * Math.exp(lnP);   // 原型在各处重复算同一个式子，值相同
  if (ms.G2028 === undefined && t >= 2028) { ms.G2028 = G; ms.S2028 = d.lnS / LN10; ms.P2028 = P_GW; ms.A2028 = aCog; }
  if (ms.G2029 === undefined && t >= 2029) { ms.G2029 = G; ms.S2029 = d.lnS / LN10; }
  if (ms.P2030 === undefined && t >= 2030) { ms.P2030 = P_GW; ms.A2030 = aCog; }
  if (ms.P2035 === undefined && t >= 2035) { ms.P2035 = P_GW; ms.A2035 = aCog; }
  if (G >= p.G_AR && ms.AR === undefined) ms.AR = t;
  if (G >= p.G_AGI && ms.AGI === undefined) ms.AGI = t;
  if (G >= p.G_ROB && ms.ROB === undefined) ms.ROB = t;
  if (G >= p.G_ASI) { if (ms.ASI === undefined) { ms.capShare = s.capWeeks / Math.max(1, s.weeks); ms.ASI = t; } }
  if (s.aHat[0] >= MS_HALF && ms.ROUTINE50 === undefined) ms.ROUTINE50 = t;
  if (aCog >= MS_HALF && ms.COG50 === undefined) ms.COG50 = t;
  if (aCog >= MS_COG90 && ms.COG90 === undefined) ms.COG90 = t;
  if (aPhys >= MS_HALF && ms.PHYS50 === undefined) ms.PHYS50 = t;
  if (d.gYsm >= MS_GWP10 && ms.GWP10 === undefined) ms.GWP10 = t;
  if (d.gYsm >= MS_GWP30 && ms.GWP30 === undefined) ms.GWP30 = t;
  if (ms.AR !== undefined && ms.mAR === undefined) ms.mAR = Math.pow(d.mL, p.aL);
  if (d.nRob >= MS_ROBOT1B && ms.ROBOT1B === undefined) ms.ROBOT1B = t;
  if (P_GW >= MS_P1TW_GW && ms.P1TW === undefined) ms.P1TW = t;
  if (lnP >= LN_P_EARTH && ms.PEARTH === undefined) ms.PEARTH = t;
  // 太空扩张：需要 ASI 加上一半体力工作自动化，再用 3 年铺开
  if (s.spaceStart === null && ms.ASI !== undefined && aPhys >= MS_HALF) s.spaceStart = t + SPACE_DELAY;
  if (s.spaceStart !== null && t >= s.spaceStart) {
    s.lnPspace += (LN2 / Math.max(p.Tsp, p.Tfloor)) * DT;
    if (s.lnPspace >= LN_K1 && ms.K1 === undefined) ms.K1 = t;
    if (s.lnPspace >= LN_K2 && ms.K2 === undefined) ms.K2 = t;
  }

  // ---- 积分
  s.lnQ += d.dlnQ;
  s.eff += (d.gEff / LN10) * DT;
  s.lnP += d.gP * DT;
  s.lnC += (d.gEff + d.gP) * DT;
  s.lnB += d.gB * DT;
  s.lnLh += d.gLh * DT;
  s.lnY = d.lnYnew;
  s.t += DT;
  return d;
}

/** 纯函数版：复制状态再推进一周，原状态不变。 */
export function stepWorld(s: WorldState, p: WorldParams, exo?: WorldExo, opts?: StepOptions): WorldState {
  const next = cloneWorldState(s);
  stepWorldInPlace(next, p, exo, opts);
  return next;
}

/** 原型的终止条件：到 tEnd，或已到 K2。 */
export function worldLineEnded(s: WorldState, tEnd: number = T_END): boolean {
  return !(s.t < tEnd) || s.ms.K2 !== undefined;
}

// ============================================================================
// 读数
// ============================================================================

/** 不推进时间的读数。与 step 走同一个 deriveWorld；本周更新类的量与原型在时刻 t 判定里程碑、写 --trace 时看到的值相同。 */
export interface WorldObservation {
  t: number;
  /** 能力等级，OOM。 */
  G: number;
  /** 软件效率进步，OOM。 */
  softwareOOM: number;
  /** 物理算力进步（地面），OOM。 */
  hardwareOOM: number;
  /** 50% 时间跨度，小时。 */
  horizonHours: number;
  /** AI 用电，GW。 */
  aiPowerGW: number;
  /** 研究任务自动化份额。 */
  aR: number;
  /** 研究速度倍数 mL^aL。 */
  researchSpeedup: number;
  /** 各类工作 AI 能做的份额 c_j(G)。 */
  capTarget: number[];
  /** 各类工作已实现份额。 */
  aHat: number[];
  aCog: number;
  aPhys: number;
  /** 机器人存量，台。 */
  nRob: number;
  /** 机器人年产量，台/年。 */
  robotProduction: number;
  /** 一年平滑的 GWP 增速，nat/年。 */
  gwpGrowth: number;
  /** 太空功率，W（未启动为 0）。 */
  spacePowerW: number;
  /** 本周电力建设速度是否封顶了算力增长。 */
  powerCapBinds: boolean;
}

/** 时间跨度（小时）：H = H0 · 10^(κG)。 */
export function horizonHours(p: WorldParams, G: number): number {
  return p.H0 * Math.pow(10, p.kappa * G);
}

export function observeWorld(s: WorldState, p: WorldParams, exo?: WorldExo, opts: StepOptions = NO_OPTS): WorldObservation {
  const d = deriveWorld(s, p, exo, opts, createDerived());
  return {
    t: d.t,
    G: d.G,
    softwareOOM: d.lnS / LN10,
    hardwareOOM: d.lnC / LN10,
    horizonHours: horizonHours(p, d.G),
    aiPowerGW: P0_GW * Math.exp(d.lnP),
    aR: d.aR,
    researchSpeedup: Math.pow(d.mL, p.aL),
    capTarget: Array.from(d.target),
    aHat: Array.from(d.aHat),
    aCog: d.aCog,
    aPhys: d.aPhys,
    nRob: d.nRob,
    robotProduction: d.prod,
    gwpGrowth: d.gYsm,
    spacePowerW: s.lnPspace === 0 ? 0 : SPACE_SEED_W * Math.exp(s.lnPspace),
    powerCapBinds: d.capBinds,
  };
}

// ============================================================================
// 整条世界线
// ============================================================================

/** 原型 --trace 的年初记录行。 */
export interface WorldRecordRow {
  t: number; G: number; S: number; C: number; P_GW: number; H_h: number;
  aR: number; aCog: number; aPhys: number; gY: number; nRob: number;
}

function recordRow(d: WorldDerived, p: WorldParams): WorldRecordRow {
  return {
    t: Math.round(d.t), G: +d.G.toFixed(2), S: +(d.lnS / LN10).toFixed(2), C: +(d.lnC / LN10).toFixed(2),
    P_GW: +(P0_GW * Math.exp(d.lnP)).toPrecision(3), H_h: +horizonHours(p, d.G).toPrecision(3),
    aR: +d.aR.toFixed(3), aCog: +d.aCog.toFixed(2), aPhys: +d.aPhys.toFixed(2), gY: +d.gYsm.toFixed(3),
    nRob: +d.nRob.toPrecision(2),
  };
}

export interface RunWorldLineOptions {
  record?: boolean;
  noPowerCap?: boolean;
  /** 终点，小数年；默认 2200（原型 T_END）。 */
  tEnd?: number;
}

/** 跑完一条世界线，等价于原型 run(p, opts)。 */
export function runWorldLine(p: WorldParams, opts: RunWorldLineOptions = {}): { ms: MilestoneRecord; rec: WorldRecordRow[] | null } {
  const rec: WorldRecordRow[] | null = opts.record ? [] : null;
  const tEnd = opts.tEnd ?? T_END;
  const stepOpts: StepOptions = { noPowerCap: !!opts.noPowerCap };
  const s = initWorld(p);
  while (s.t < tEnd) {
    const d = stepWorldInPlace(s, p, undefined, stepOpts);
    if (rec && Math.abs(d.t - Math.round(d.t)) < DT / 2) rec.push(recordRow(d, p));
    if (s.ms.K2 !== undefined) break;
  }
  return { ms: s.ms, rec };
}
