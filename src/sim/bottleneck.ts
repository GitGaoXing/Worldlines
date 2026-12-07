// bottleneck.ts — 瓶颈分析：卫星层面是 min() 取到的发电、散热还是芯片；集团层面是资金、芯片、电力、发射、人手里最紧的一环。
// 纯函数。UI 的瓶颈提示、历史缓冲、默认策略（“优先补当前瓶颈”）共用。
//
// 集团层面的读数来自各模块每天更新的 Pressure（ids.ts）：
//   资金 finance.pressure（美元/日：各投资线想花的 vs 预算能给的，定义见 economy.ts）   芯片 chips.pressure（W/年）   电力 ground.pressure（W）
//   发射 launch.pressure（kg/年）                     人手 optimus.labour（人年/年：在建项目要的人手 vs 人类 + 工厂 Optimus；
//   阶段二起才算，阶段一停在 0/0，见 optimus.ts。M4-I 起改读它，原来读的 companies.labour 是 M2 的占位）
// 利用率 = 需求 / 供给，最大的那个就是瓶颈；利用率 ≥ BOTTLENECK_BIND_UTILIZATION 才算“正在卡”。并列时按 GROUP_CONSTRAINTS 的顺序。
//
// 没有哪种资源在卡的时候，阶段门槛照样要时间：phaseWait 按公开信息估计门槛里每一项还差多久（项目的公开工期区间中点、
// 发射节奏、产线的造星速度），取最久的那一项，说出“门槛在等什么”。它在 group.isBinding 为假时给出（waiting）。
// M4 修复 G2（R-37）：阶段二也有估计；照现在的安排门槛不会再动的（“停了”：没设目标、没有产线、运力份额为 0、月面封顶、SPS 为 0……）
// 不给天数、说缺什么，阶段二起资源卡着时也给；月面自主度卡在遥操作时说“在等通用机器人（ROB）”，不报上万天的估计。

import {
  BOTTLENECK_BIND_UTILIZATION, DAYS_PER_YEAR, PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS,
  REFUEL_MISSION_FLIGHTS, STARSHIP_VEHICLE_TURNAROUND_DAYS,
  LUNAR_DOSE_LOSS, LUNAR_DRIVER_LOSS_SHARE, LUNAR_PHASE, LUNAR_SHELTER_SHIELD_MAX, PHASE3_MOON_MASS_SHARE,
  PHASE3_SPACE_POWER_W,
  LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS, LUNAR_PLANT_W_PER_KG_PER_YEAR, LUNAR_VITAMIN_KG_PER_KG_YEAR, OPTIMUS_LINE_START_SHARE,
  PHASE2_OPTIMUS_PER_YEAR, PHASE2_ORBITAL_COMPUTE_W, ROB_EARLY_LEAD_DAYS, UNIT_RAMP_FACTOR_PER_YEAR,
  DEEPSPACE_PURE_WAIT_MULT, SWARM_COLLISION_ALERT,
} from '../data/balance';
import { starshipFlightRate, starshipFlightsPerYearCap } from './launch';
import {
  lunarAutonomy, lunarDoseFactor, lunarDoublingDays, lunarDriverPowerW, lunarDriverRatedKgPerYear, lunarPlantCapKgPerYear, lunarPlantsKgPerYear, moonMassShare,
  playerSpacePowerW, robMilestonePublic,
} from './lunar';
import { availableChipsW } from './chips';
import { optimusChipNeedWPerYear, optimusLineCapPerYear } from './optimus';
import { techEffect } from './tech';
import { SPS_NEED_PER_W } from './sps';
import { projectEtaInterval } from './projects';
import { GROUP_CONSTRAINTS, GROUP_CONSTRAINT_LABELS, type GroupConstraint, type Pressure } from './ids';
import { specBinding, specEffectiveW, satSpec, currentSatTech } from './orbital';
import { bindingConstraint, type Constraint } from './physics';
import type { GameState } from './state';
import { beltPublicView } from './belt';
import { swarmPublicView } from './swarm';
import type { FleetPublicView } from './replication';

/** 供给为 0 而需求为正时的利用率（“卡死”），用有限的大数以免 Infinity 进入数据。 */
export const UTILIZATION_STUCK = 1e9;

export function utilization(p: Pressure): number {
  if (p.supply > 0) return p.demand / p.supply;
  return p.demand > 0 ? UTILIZATION_STUCK : 0;
}

const UNITS: Readonly<Record<GroupConstraint, string>> = {
  cash: '美元/日', chips: 'W/年', power: 'W', launch: 'kg/年', labour: '人年/年',
};

/**
 * 这一环现在是否接入了模拟。人手（optimus.labour）阶段二起才算，阶段一的需求和供给恒为 0，读数标成没接入（界面不该显示成“很松”）；
 * 其余四环一直接入。
 */
function modeledAt(s: GameState, k: GroupConstraint): boolean {
  return k !== 'labour' || s.phase.current >= 2;
}

function pressureOf(s: GameState, k: GroupConstraint): Pressure {
  switch (k) {
    case 'cash': return s.finance.pressure;
    case 'chips': return s.chips.pressure;
    case 'power': return s.ground.pressure;
    case 'launch': return s.launch.pressure;
    case 'labour': return s.optimus.labour;
  }
}

/** 集团瓶颈在 GROUP_CONSTRAINTS 里的下标（热路径用，不分配内存）。 */
export function groupBindingIndex(s: GameState): number {
  let best = 0, bestU = -1;
  for (let i = 0; i < GROUP_CONSTRAINTS.length; i++) {
    const u = utilization(pressureOf(s, GROUP_CONSTRAINTS[i]));
    if (u > bestU) { bestU = u; best = i; }
  }
  return best;
}

export interface ConstraintReading {
  key: GroupConstraint;
  label: string;
  demand: number;
  supply: number;
  unit: string;
  utilization: number;
  /** 这一环是否已经接入模拟；false 时读数恒为 0，界面不该把它显示成“很松”。 */
  modeled: boolean;
}

export const SAT_CONSTRAINT_LABELS: Readonly<Record<Constraint, string>> = { power: '发电', heat: '散热', chips: '芯片' };

export interface SatelliteBottleneck {
  /** 'fleet' = 在轨卫星合计；'design' = 还没有在轨卫星时，看当前设计的单星。 */
  scope: 'fleet' | 'design';
  binding: Constraint;
  label: string;
  powerW: number;
  heatW: number;
  chipW: number;
  effectiveW: number;
}

/**
 * 门槛在等的事（没有资源在卡时；“增长停了”的在资源卡着时也给，见 analyzeBottleneck）。阶段一六项；阶段三（M4-I-b）三项。
 * M4 修复 G2（调度方 R-37）：阶段二补上估计——在轨算力三项（产线工期、造星速度、发射运力）、Optimus 五项（年产目标、产线产能、产线工期、
 * 爬坡、召回）与 Terafab 模块；阶段三加上增长停了的五种（没有产线、月面 Optimus、月面电、地球物资、SPS 年建造量为 0）与“等 ROB”。
 * 阶段二的在轨算力用新键，不沿用阶段一的 satLine / satProduction：默认策略按键找研究需求（policy.WAIT_NEED），阶段二的新键都不对应需求，
 * 默认玩家在阶段二逐位不变；阶段三的新键与原来三项一样归月面需求。
 */
export type PhaseWaitKey = 'reflightProject' | 'reflightFlights' | 'refuelProject' | 'refuelDemo' | 'satLine' | 'satProduction'
  | 'orbitalLine' | 'orbitalProduction' | 'launchCapacity'
  | 'optimusTarget' | 'optimusCapacity' | 'optimusLine' | 'optimusRamp' | 'optimusRecall' | 'terafabModule'
  | 'lunarBase' | 'massDriverProject' | 'lunarGrowth'
  | 'lunarNoPlants' | 'lunarOptimus' | 'lunarPower' | 'lunarCargo' | 'spsZero' | 'robWait';

/** 每一项门槛有“项目”和“项目之后”两个说法，读哪个看哪段更久（见 phaseWait）。“增长停了”的几项直接说缺什么。 */
export const PHASE_WAIT_LABELS: Readonly<Record<PhaseWaitKey, string>> = {
  reflightProject: '复飞研制（项目工期）',
  reflightFlights: '单船复飞（发射节奏）',
  refuelProject: '在轨加注研制（项目工期）',
  refuelDemo: '加注演示飞行（发射节奏）',
  satLine: '卫星产线建设（项目工期）',
  satProduction: '造星速度（产线产能）',
  orbitalLine: '卫星产线建设（项目工期）',
  orbitalProduction: '造星速度（产线产能）',
  launchCapacity: '发射运力（给算力卫星的份额）',
  optimusTarget: 'Optimus 年产目标低于门槛',
  optimusCapacity: 'Optimus 产线产能不够',
  optimusLine: 'Optimus 产线建设（项目工期）',
  optimusRamp: 'Optimus 产线爬坡',
  optimusRecall: 'Optimus 召回停产整改',
  terafabModule: 'Terafab 模块建设（Optimus 的芯片）',
  lunarBase: '月面基地与种子产线（项目工期）',
  massDriverProject: '第一台质量投射器（项目工期）',
  lunarGrowth: '月面产线自复制（倍增速度）',
  lunarNoPlants: '还没有月壤产线',
  lunarOptimus: '月面 Optimus 不够，产线不长了',
  lunarPower: '月面电不够，产线不长了',
  lunarCargo: '地球物资用完了，产线不长了',
  spsZero: 'SPS 年建造量是 0',
  robWait: '通用机器人（ROB）',
};

export interface PhaseWait {
  key: PhaseWaitKey;
  label: string;
  /** 按公开信息估计还要多少天（粗估）。增长停了（stalled）、或在等时间按公开信息估不出来的事（等 ROB）时为 null。 */
  daysLeft: number | null;
  /** 增长停了：照现在的安排，这一项不会再往门槛走（缺哪一环见 label，能做什么见 advice）。 */
  stalled: boolean;
  /** 一句说明（为什么、能做什么），没有为 null。 */
  advice: string | null;
}

/** 产线顶到自复制封顶的相对容差（与月面页签“自复制封顶”变警告色的判断相同）。 */
const STALL_REL_TOL = 1e-4;
/** Optimus 爬坡估计的搜索上限，天（×3/年 的爬坡几十年内必然到满产，搜不到时按“停了”说）。 */
const RAMP_SEARCH_MAX_DAYS = 60 * DAYS_PER_YEAR;
/** 二分的次数（60 年的区间收到一天以内绰绰有余）。 */
const RAMP_SEARCH_STEPS = 40;

function waitOf(key: PhaseWaitKey, daysLeft: number | null, stalled = false, advice: string | null = null): PhaseWait {
  return { key, label: PHASE_WAIT_LABELS[key], daysLeft, stalled, advice };
}

/** 候选里该说的一项：增长停了或时间估不出来的（daysLeft 为 null）先说（按加入的顺序），否则取最久的（并列取先加入的）。 */
function pickWait(cands: readonly PhaseWait[]): PhaseWait | null {
  let best: PhaseWait | null = null;
  for (const c of cands) {
    if (c.daysLeft === null) return c;
    if (best === null || c.daysLeft > (best.daysLeft as number)) best = c;
  }
  return best;
}

// ---- 说明文字里的数（只在诊断里用；界面的格式化在 ui/，sim 里不能引用）----
function fmtKgPerYear(kgPerYear: number): string {
  const t = kgPerYear / 1e3;
  return t >= 1e4 ? `${+(t / 1e4).toFixed(1)} 万吨/年` : `${Math.round(t)} 吨/年`;
}
function fmtKg(kg: number): string {
  const t = kg / 1e3;
  return t >= 1e4 ? `${+(t / 1e4).toFixed(1)} 万吨` : `${Math.round(t)} 吨`;
}
function fmtUnits(n: number): string {
  if (n >= 1e8) return `${+(n / 1e8).toFixed(2)} 亿`;
  if (n >= 1e4) return `${+(n / 1e4).toFixed(1)} 万`;
  return `${Math.round(n)}`;
}
function fmtPowerW(w: number): string {
  if (w >= 1e12) return `${+(w / 1e12).toFixed(2)} TW`;
  if (w >= 1e9) return `${+(w / 1e9).toFixed(1)} GW`;
  return `${+(w / 1e6).toFixed(1)} MW`;
}
function fmtDaysZh(d: number): string {
  return d >= DAYS_PER_YEAR ? `${+(d / DAYS_PER_YEAR).toFixed(1)} 年` : `${Math.round(d)} 天`;
}
function fmtPct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

/** 剩余天数的估计（分配内存；UI、策略、工具用）。没有活跃项目时项目项按“无期”处理。 */
function etaDaysOf(s: GameState, template: string): number | null {
  let best: number | null = null;
  for (const p of s.projects.list) {
    if (p.template !== template || p.status !== 'active') continue;
    const d = Math.max(0, projectEtaInterval(s, p).mid - s.day);
    if (best === null || d < best) best = d;
  }
  return best;
}

/**
 * 按公开信息估计造够 sats 颗星还要多少天。现有产线按年产目标造；在建的产线到公开工期中点时并入产能，
 * 年产目标原来跟着产能走的就一起涨（和 orbital.ts 里产线完工时的规则一致）。
 * lineDays 是其中“等在建产线完工”的那一段：算到最后一条赶得上的产线为止。
 * 既没有产能也没有在建产线时，产线和造星各按“无期”（一年）算。
 * atCapacity：按产线满产算（不看年产目标；阶段二用，见 orbitalComputeWait）。阶段一不传，读数与原来逐位相同。
 */
function satBuildWait(s: GameState, sats: number, atCapacity = false): { total: number; lineDays: number } {
  const o = s.orbital;
  const lines: { eta: number; size: number }[] = [];
  for (const p of s.projects.list) {
    if (p.template !== 'satelliteLine' || p.status !== 'active') continue;
    lines.push({ eta: Math.max(0, projectEtaInterval(s, p).mid - s.day), size: p.size });
  }
  if (lines.length === 0 && o.lineCapacityPerYear <= 0) return { total: 2 * DAYS_PER_YEAR, lineDays: DAYS_PER_YEAR };
  lines.sort((a, b) => a.eta - b.eta);
  const following = atCapacity || o.productionPerYear >= o.lineCapacityPerYear;
  let cap = o.lineCapacityPerYear;
  let rate = atCapacity ? cap : Math.min(o.productionPerYear, cap);
  let t = 0, left = sats, lineDays = 0;
  for (const l of lines) {
    const made = rate * (l.eta - t) / DAYS_PER_YEAR;
    if (made >= left) break; // 这条产线完工前就造够了
    left -= made; t = l.eta; lineDays = l.eta;
    cap += l.size;
    if (following) rate = cap;
  }
  return { total: t + (rate > 0 ? (left / rate) * DAYS_PER_YEAR : DAYS_PER_YEAR), lineDays };
}

/**
 * 当前阶段门槛里最慢的一项在等什么（只用公开信息：项目公开工期区间中点、计划发射节奏、产线产能、当前设计、玩家自己的读数）。
 * 阶段门槛都已达成或当前阶段没有门槛定义时返回 null。粗估，不含失败、停飞和钱的影响（那些由资源读数说）。
 *
 * 每一项都是“先等项目完工，再等后面那一段”（复飞：研制 → 十次复飞；加注：研制 → 演示飞行；在轨算力：产线 → 造星）。
 * 两段里哪段更久就读成哪段：研制只剩一个月而十次复飞要飞一年半时，等的是发射节奏，不是项目工期；
 * 在建的产线太小时，等的是产能，不是产线工期（开局 200 颗/年的线造够 1 GW 约要 29 年）。
 * 阶段二见 phase2Wait，阶段三见 lunarPhaseWait（M4-I-b）。照现在的安排不会再往门槛走的项（“停了”）daysLeft 为 null、stalled 为真，
 * 先说（pickWait）；阶段一没有这种项，读数与原来逐位相同。
 */
export function phaseWait(s: GameState): PhaseWait | null {
  if (s.phase.current === LUNAR_PHASE) return lunarPhaseWait(s);
  if (s.phase.current === 2) return phase2Wait(s);
  if (s.phase.current !== 1) return null;
  const st = s.launch.starship;
  const rate = starshipFlightRate(s);
  const flightGap = rate > 0 ? DAYS_PER_YEAR / rate : DAYS_PER_YEAR;
  const cands: PhaseWait[] = [];
  const add = (key: PhaseWaitKey, days: number): void => { cands.push(waitOf(key, days)); };
  if (st.maxShipReflights < PHASE1_SHIP_REFLIGHTS) {
    const per = Math.max(STARSHIP_VEHICLE_TURNAROUND_DAYS, flightGap);
    const flights = (PHASE1_SHIP_REFLIGHTS - st.maxShipReflights) * per;
    const proj = st.reflightUnlocked ? 0 : etaDaysOf(s, 'starshipReflight') ?? DAYS_PER_YEAR;
    add(proj > flights ? 'reflightProject' : 'reflightFlights', proj + flights);
  }
  if (st.refuelsDone < PHASE1_ORBITAL_REFUELS) {
    const flights = REFUEL_MISSION_FLIGHTS * flightGap;
    const proj = st.refuelUnlocked ? 0 : etaDaysOf(s, 'orbitalRefueling') ?? DAYS_PER_YEAR;
    add(proj > flights ? 'refuelProject' : 'refuelDemo', proj + flights);
  }
  const o = s.orbital;
  if (o.metrics.effectiveW < PHASE1_ORBITAL_COMPUTE_W) {
    const perSat = specEffectiveW(satSpec(o.design, currentSatTech(s)));
    let queued = 0;
    for (const m of o.manifest) queued += m.count * specEffectiveW(m.spec);
    const missing = Math.max(0, PHASE1_ORBITAL_COMPUTE_W - o.metrics.effectiveW - queued);
    const w = satBuildWait(s, perSat > 0 ? missing / perSat : 0);
    add(w.lineDays > w.total - w.lineDays ? 'satLine' : 'satProduction', w.total);
  }
  return pickWait(cands);
}

// ============================================================================
// 阶段二（M4 修复 G2，调度方 R-37）
// ============================================================================

/**
 * 阶段二门槛在等什么：在轨算力（orbitalComputeWait）与 Optimus 年产（optimusWait）各估一个，取该说的那个（pickWait：停了的先说，
 * 否则取久的）。只用公开读数：项目公开工期区间中点、计划发射节奏与运力份额、卫星产线产能与年产目标、玩家自己的 Optimus 产线、
 * 召回状态与地面芯片库存。不读 world.params / world.state。
 */
function phase2Wait(s: GameState): PhaseWait | null {
  const cands: PhaseWait[] = [];
  if (s.orbital.metrics.effectiveW < PHASE2_ORBITAL_COMPUTE_W) cands.push(orbitalComputeWait(s, PHASE2_ORBITAL_COMPUTE_W));
  if (s.optimus.perYear < PHASE2_OPTIMUS_PER_YEAR) cands.push(optimusWait(s, PHASE2_OPTIMUS_PER_YEAR));
  return pickWait(cands);
}

/**
 * 在轨算力还差多少天（阶段二）：造星复用 satBuildWait，再加发射运力的约束——造好没发的（清单）和还要造的星，
 * 按“计划年飞行次数 × 单次运力 × 给算力卫星的份额”运完要几天。造和运同时进行，取两者里久的那个，运得比造得慢时读成“发射运力”。
 * 造星按产线满产算（atCapacity），不按年产目标：阶段二的年产目标是跟着发射走的拨杆（默认策略清积压时会临时压低，
 * 按它算会把“等发射”读成“等造星”、估出几万天），能随手调；产线和运力才要时间去建。年产目标低于产能而造星是最久的一段时，
 * 提示里另给“照现在的年产目标”的天数。
 * 要造星却年产目标为 0、或既没有产线也没有在建的，或者有东西要运却一点运力都没有（份额为 0、计划不飞），说“停了”。
 * 估计只算现有和在建的产线、现在的运力，阶段二里玩家一般还会扩（默认玩家扩到 5–10 倍），所以早期的估计偏长，提示里说明。
 * 粗估：不含芯片、钱、壳层容量（扣下的星不算在清单里）的影响。
 */
function orbitalComputeWait(s: GameState, targetW: number): PhaseWait {
  const o = s.orbital;
  const spec = satSpec(o.design, currentSatTech(s));
  const perSat = specEffectiveW(spec);
  let queuedW = 0, queuedKg = 0;
  for (const m of o.manifest) { queuedW += m.count * specEffectiveW(m.spec); queuedKg += m.count * m.spec.massKg; }
  const missingW = Math.max(0, targetW - o.metrics.effectiveW - queuedW);
  const sats = perSat > 0 ? missingW / perSat : 0;
  if (sats > 0) {
    let building = false;
    for (const p of s.projects.list) if (p.template === 'satelliteLine' && p.status === 'active') building = true;
    if (!(o.productionPerYear > 0)) return waitOf('orbitalProduction', null, true, '算力卫星的年产目标是 0：在建造页签把年产目标调上去。');
    if (!(o.lineCapacityPerYear > 0) && !building) return waitOf('orbitalLine', null, true, '没有算力卫星产线，也没有在建的：在公司页签立项「算力卫星产线」。');
  }
  const share = s.launch.manifest.orbitalCompute;
  const kgPerYear = starshipFlightRate(s) * s.launch.starship.payloadKg * share;
  const toLaunchKg = queuedKg + sats * spec.massKg;
  if (toLaunchKg > 0 && !(kgPerYear > 0)) {
    return waitOf('launchCapacity', null, true, share > 0
      ? 'Starship 的计划年飞行次数是 0，造好的星发不出去：在发射页签把发射计划调上去。'
      : '发射计划里给算力卫星的运力份额是 0，造好的星发不出去：在发射页签调高算力卫星的份额。');
  }
  const build = sats > 0 ? satBuildWait(s, sats, true) : { total: 0, lineDays: 0 };
  const launchDays = toLaunchKg > 0 ? (toLaunchKg / kgPerYear) * DAYS_PER_YEAR : 0;
  if (launchDays > build.total) {
    return waitOf('launchCapacity', launchDays, false,
      `还要运 ${fmtKg(toLaunchKg)}，给算力卫星的运力每年约 ${fmtKg(kgPerYear)}。估计按现在的运力算：多建「Starship 发射台」`
      + (s.launch.starship.targetFlightsPerYear < starshipFlightsPerYearCap(s) * (1 - STALL_REL_TOL) ? '、调高发射计划的年飞行次数' : '')
      + (share < 1 - STALL_REL_TOL ? '、调高算力卫星的运力份额' : '') + '能缩短。');
  }
  const low = o.productionPerYear < o.lineCapacityPerYear * (1 - STALL_REL_TOL);
  const atTarget = low ? satBuildWait(s, sats).total : 0;
  return waitOf(build.lineDays > build.total - build.lineDays ? 'orbitalLine' : 'orbitalProduction', build.total, false,
    `还差约 ${fmtUnits(Math.ceil(sats))} 颗算力卫星。估计按现有和在建的产线满产算（现在 ${fmtUnits(o.lineCapacityPerYear)} 颗/年），再立「算力卫星产线」能缩短。`
    + (low && atTarget > build.total ? `年产目标现在是 ${fmtUnits(o.productionPerYear)} 颗/年，照这个年产要约 ${fmtDaysZh(atTarget)}。` : ''));
}

/** Optimus 爬坡估计里的一条产线：从第 start 天（距今）起，年产从 p0 按 UNIT_RAMP_FACTOR_PER_YEAR 每年的倍数爬到满产 cap。 */
interface RampLine { start: number; p0: number; cap: number }

/** t 天后各线年产之和，台/年。companies.rampOneDay 的连续近似：max(起点, 1) × 倍数^(天 / 364)，不超过满产；开始之前为 0（在建或停产整改）。 */
function rampSumAt(lines: readonly RampLine[], t: number): number {
  let sum = 0;
  for (const l of lines) {
    if (t < l.start) continue;
    const p = Math.max(l.p0, 1) * Math.pow(UNIT_RAMP_FACTOR_PER_YEAR, (t - l.start) / DAYS_PER_YEAR);
    sum += p < l.cap ? p : l.cap;
  }
  return sum;
}

/**
 * Optimus 年产还差多少天（阶段二）：产线工期、爬坡、召回、Terafab 模块四项（R-37），说其中最久的那段。
 * - 年产目标没设（维持现产量）或低于门槛、现有加在建的产线满产合计不到门槛：停了（照现在的安排到不了），说缺什么。
 * - 现有产线从当前年产爬；在建的 optimusLine 到公开工期中点投产，从满产 × OPTIMUS_LINE_START_SHARE 起爬（满产乘 optimusLineCap 科技）；
 *   停产整改（召回）期间全部冻结，到期才开始爬。各线之和第一次到门槛的那天（二分）就是估计（产线按顺序分目标，目标 ≥ 门槛时近似为各线独立爬）。
 *   “产线工期” = 满产合计第一次够门槛要等到哪条在建线投产；“召回” = 停产整改还剩几天；“爬坡” = 其余的时间。
 * - Terafab 模块：今天各线能出的比实际造出来的多、而且地面芯片已经领光（芯片不够），又有在建的 Terafab 模块时，等最早投产的那个模块。
 * 粗估：不含钱（开局产线 ol0 的扩产要付资本开支）与芯片的长期供给。
 */
function optimusWait(s: GameState, need: number): PhaseWait {
  const o = s.optimus;
  const T = o.targetPerYear;
  if (T === null || T < need) {
    const now = T === null ? `没设（维持现在的 ${fmtUnits(o.perYear)} 台/年）` : `是 ${fmtUnits(T)} 台/年`;
    return waitOf('optimusTarget', null, true, `Optimus 年产目标${now}，门槛要 ${fmtUnits(need)} 台/年：在公司页签的经营单元里调高 Optimus 的年产目标。`);
  }
  const rc = o.recall;
  const halt = rc.active && rc.mode === 'halt' ? Math.max(0, rc.untilDay - s.day) : 0;
  const lineCapMul = techEffect(s, 'optimusLineCap');
  const lines: RampLine[] = [];
  let capNow = 0;
  for (const l of o.lines) {
    const cap = optimusLineCapPerYear(s, l);
    lines.push({ start: halt, p0: l.perYear, cap });
    capNow += cap;
  }
  const building: { eta: number; cap: number }[] = [];
  for (const p of s.projects.list) {
    if (p.template !== 'optimusLine' || p.status !== 'active') continue;
    const eta = Math.max(0, projectEtaInterval(s, p).mid - s.day);
    building.push({ eta, cap: p.size * lineCapMul });
    lines.push({ start: Math.max(eta, halt), p0: p.size * OPTIMUS_LINE_START_SHARE, cap: p.size * lineCapMul });
  }
  let capAll = capNow;
  for (const b of building) capAll += b.cap;
  if (capAll < need) {
    return waitOf('optimusCapacity', null, true, `现有和在建的 Optimus 产线满产合计 ${fmtUnits(capAll)} 台/年，不够门槛的 ${fmtUnits(need)} 台/年：在公司页签立项「Optimus 产线」。`);
  }
  // 产线工期：满产合计第一次够门槛时投产的那条在建线
  let lineDays = 0;
  if (capNow < need) {
    building.sort((a, b) => a.eta - b.eta);
    let c = capNow;
    for (const b of building) { c += b.cap; if (c >= need) { lineDays = b.eta; break; } }
  }
  // 爬坡：各线之和第一次到门槛的那天
  let total = 0;
  if (rampSumAt(lines, 0) < need) {
    if (rampSumAt(lines, RAMP_SEARCH_MAX_DAYS) < need) {
      return waitOf('optimusRamp', null, true, `照现在的产线，${fmtDaysZh(RAMP_SEARCH_MAX_DAYS)}内爬不到门槛的 ${fmtUnits(need)} 台/年。`);
    }
    let lo = 0, hi = RAMP_SEARCH_MAX_DAYS;
    for (let i = 0; i < RAMP_SEARCH_STEPS; i++) {
      const mid = (lo + hi) / 2;
      if (rampSumAt(lines, mid) >= need) hi = mid; else lo = mid;
    }
    total = hi;
  }
  // Terafab 模块：芯片不够、又有在建模块时，等最早投产的那个
  let gross = 0;
  for (const l of o.lines) gross += l.perYear;
  const short = halt === 0 && gross > o.perYear * (1 + STALL_REL_TOL) && availableChipsW(s.chips, 'ground') * DAYS_PER_YEAR < optimusChipNeedWPerYear(s, gross);
  const modDays = short ? etaDaysOf(s, 'terafabModule') ?? 0 : 0;
  const segs: readonly [PhaseWaitKey, number][] = [
    ['optimusLine', lineDays], ['optimusRamp', total - Math.max(lineDays, halt)], ['optimusRecall', halt], ['terafabModule', modDays],
  ];
  let key: PhaseWaitKey = segs[0][0], longest = segs[0][1];
  for (const [k, d] of segs) if (d > longest) { key = k; longest = d; }
  return waitOf(key, Math.max(total, modDays));
}

// ============================================================================
// 阶段三（M4-I-b；M4 修复 G2 / R-37 补“停了”与“等 ROB”）
// ============================================================================

/** 三条月壤产线的模板。 */
const REGOLITH_PLANT_TEMPLATES = ['regolithSolarPlant', 'regolithRadiatorPlant', 'regolithStructurePlant'] as const;

/**
 * 阶段三门槛在等什么。只用公开读数：项目公开工期区间中点、月面页的产线产能、封顶的三项与可用率、两项门槛的读数、发射计划与部署份额。
 * - 月球质量过半：还没有投射器在运转时，等基地（含种子产线）与第一台投射器两个项目里晚完工的那个（基地或投射器没有在建的按“无期”一年）。
 *   有投射器以后这一项几个月内就过（设计第 11 节：一台投射器 1.1 Mt/年，地球约 0.5 Mt/年），不再估。
 * - 太空功率：
 *   1. 增长停了就说停了（lunarStall，基地建成后）：没有月壤产线也没有在建的；产线顶到自复制封顶（月面 Optimus、剩电、地球物资三者取小，
 *      说是哪一项、能做什么）；有投射器而 SPS 年建造量为 0（月面物料变不成太空功率）。不给天数。
 *   2. 月面自主度 < 1（ROB 没公开，或公开了还没落地）而按现在的可用率一个倍增期内补不上缺口：说“在等通用机器人（ROB）”，不给天数——
 *      遥操作下倍增要约 3,600 天，估出来是上万天，而 ROB 什么时候来按公开信息估不出来。一个倍增期内补得上的照常估。
 *   3. 其余照原来的估计：先等基地与种子产线（同上），再等月面产线长出补足缺口的物料：缺口 × SPS 每瓦月面物料 ÷ (1 − 投射损失) = 要的累计
 *      产量 M；产线（已有 + 在建）P kg/年按可用率 a 产出、每 lunarDoublingDays / a 天翻倍（LUNAR_DOUBLING_DAYS × 月面倍增迭代），t 天累计 P·a/364 × T/ln2 × (2^(t/T) − 1)，
 *      解出 t。可用率：基地建成后按自主度 × 当前剂量因子（不含月夜：月夜按储能补足算），没建成时按掩体全覆盖。没有产线、也没有在建的
 *      按“无期”一年。两段哪段更久读成哪段。粗估：不含投射器、电源、储能、发射跟不上的时间（那些另有读数）。
 */
function lunarPhaseWait(s: GameState): PhaseWait | null {
  const cands: PhaseWait[] = [];
  const L = s.lunar;
  const built = lunarPlantsKgPerYear(s);
  let plants = built, plantEta: number | null = null;
  for (const t of REGOLITH_PLANT_TEMPLATES) {
    for (const p of s.projects.list) if (p.template === t && p.status === 'active') plants += p.size;
    const e = etaDaysOf(s, t);
    if (e !== null && (plantEta === null || e < plantEta)) plantEta = e;
  }
  // 月面开始运转还要几天：基地没建成时等基地；还没有产线产能时等最早的一条产线（都没有在建的按“无期”一年）
  let startDays = L.base.built ? 0 : etaDaysOf(s, 'lunarBase') ?? DAYS_PER_YEAR;
  if (!(built > 0)) startDays = Math.max(startDays, plantEta ?? DAYS_PER_YEAR);
  if (moonMassShare(s) < PHASE3_MOON_MASS_SHARE && !(lunarDriverRatedKgPerYear(s) > 0)) {
    const drv = etaDaysOf(s, 'massDriver') ?? DAYS_PER_YEAR;
    cands.push(waitOf(startDays >= drv ? 'lunarBase' : 'massDriverProject', Math.max(startDays, drv)));
  }
  const gapW = PHASE3_SPACE_POWER_W - playerSpacePowerW(s);
  if (gapW > 0) {
    const stall = L.base.built ? lunarStall(s, built, plantEta !== null) : null;
    if (stall !== null) cands.push(stall);
    else {
      const autonomy = lunarAutonomy(s);
      const avail = autonomy * (L.base.built ? lunarDoseFactor(s) : 1 - LUNAR_DOSE_LOSS * (1 - LUNAR_SHELTER_SHIELD_MAX));
      const kgPerW = SPS_NEED_PER_W.panel + SPS_NEED_PER_W.radiator + SPS_NEED_PER_W.structure;
      const needKg = (gapW * kgPerW) / (1 - LUNAR_DRIVER_LOSS_SHARE);
      let grow = DAYS_PER_YEAR;
      const T = avail > 0 ? lunarDoublingDays(s) / avail : Infinity;   // M4 修复 G8：含月面倍增迭代
      if (plants > 0 && avail > 0) {
        const perDay = (plants * avail) / DAYS_PER_YEAR;
        grow = T * Math.log2(1 + (needKg * Math.LN2) / (perDay * T));
      }
      if (autonomy < 1 && plants > 0 && avail > 0 && grow > T) cands.push(robWaitOf(s, autonomy, T, startDays));
      else cands.push(waitOf(startDays >= grow ? 'lunarBase' : 'lunarGrowth', startDays + grow));
    }
  }
  return pickWait(cands);
}

/**
 * 月面增长停了没有（基地建成后；见 lunarPhaseWait 第 1 条）。停了返回说明（daysLeft 为 null、stalled 为真），没停返回 null。
 * 先后：没有产线 → SPS 年建造量是 0（有投射器时；产线长了也进不了太空功率）→ 产线顶到封顶（缺月面 Optimus、电或地球物资里最紧的那样）。
 * 产线顶到封顶的判断与 lunar.ts 的自复制相同（封顶 ≤ 产能时不长；相对容差 STALL_REL_TOL，同月面页签“自复制封顶”的警告）。
 */
function lunarStall(s: GameState, built: number, plantsBuilding: boolean): PhaseWait | null {
  const L = s.lunar;
  if (!(built > 0)) {
    if (plantsBuilding) return null;
    return waitOf('lunarNoPlants', null, true, '月面基地建好了，但还没有月壤产线：在公司页签立项三条月壤产线（太阳翼、散热板、结构件），它们会自己复制长大。');
  }
  // SPS 年建造量是 0 时月面长得再快也进不了太空功率，先说它（产线同时顶到封顶时，改好 SPS 以后再说那一环）
  if (lunarDriverRatedKgPerYear(s) > 0 && !(s.orbital.sps.buildRateWPerYear > 0)) {
    return waitOf('spsZero', null, true, '月面物料抛上轨道以后要装成 SPS 才算进太空功率；年建造量是 0 时只有算力卫星在涨。在建造页签的 SPS 卡片里设年建造量。');
  }
  if (lunarPlantCapKgPerYear(s) <= built * (1 + STALL_REL_TOL)) {
    const byOptimus = L.optimusOnMoon * LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS * techEffect(s, 'lunarProductivity');
    const driverW = lunarDriverPowerW(s);
    const byPower = Math.max(0, L.base.powerW - driverW) / LUNAR_PLANT_W_PER_KG_PER_YEAR;
    const byCargo = built + L.cargo.stockKg / LUNAR_VITAMIN_KG_PER_KG_YEAR;
    const now = `现在的产线是 ${fmtKgPerYear(built)}。`;
    if (byOptimus <= byPower && byOptimus <= byCargo) {
      const share = s.optimus.deployment.lunar;
      return waitOf('lunarOptimus', null, true, `月面 Optimus ${fmtUnits(L.optimusOnMoon)} 台，只撑得起 ${fmtKgPerYear(byOptimus)} 的产线；${now}`
        + (share > 0 ? `在机器人页签调高月面部署份额（现在 ${fmtPct(share)}）。` : '月面部署份额是 0：在机器人页签给月面分一些份额。'));
    }
    if (byPower <= byCargo) {
      return waitOf('lunarPower', null, true, `月面发电 ${fmtPowerW(L.base.powerW)}，投射器先用掉 ${fmtPowerW(Math.min(driverW, L.base.powerW))}，`
        + `剩下的只撑得起 ${fmtKgPerYear(byPower)} 的产线；${now}在公司页签立项「月面电源」。`);
    }
    const share = s.launch.manifest.lunarCargo ?? 0;
    return waitOf('lunarCargo', null, true, `月面的地球物资（芯片、电子件）用完了，产线每长 1 万吨/年 要 ${fmtKg(1e7 * LUNAR_VITAMIN_KG_PER_KG_YEAR)} 物资。`
      + (share > 0 ? `在发射页签调高地月货运的份额（现在 ${fmtPct(share)}）。` : '地月货运份额是 0：在发射页签的发射计划里给地月货运分一些运力。'));
  }
  return null;
}

/** “在等通用机器人（ROB）”（见 lunarPhaseWait 第 2 条）：不给天数；说现在的自主度与倍增速度、ROB 落地以后会怎样、玩家能做什么。 */
function robWaitOf(s: GameState, autonomy: number, doublingDays: number, startDays: number): PhaseWait {
  const pub = robMilestonePublic(s);
  const head = pub
    ? `通用机器人（ROB）已经公开，月面的机器人还在适配，公开满约 ${ROB_EARLY_LEAD_DAYS} 天后完全自主。`
    : '通用机器人（ROB）还没有公开。';
  const now = `在那之前月面靠地球遥操作，自主度 ${fmtPct(autonomy)}，产线约 ${fmtDaysZh(doublingDays)}才翻一倍；ROB 落地以后自主度是 100%。`;
  const tail = pub ? '' : 'ROB 什么时候来，按公开信息估不出来；Grok 领先前沿时，算力多给训练能让 ROB 早来。';
  const base = s.lunar.base.built ? '' : `月面基地还没建成（按公开工期约 ${fmtDaysZh(startDays)}）。`;
  return waitOf('robWait', null, false, head + now + tail + base);
}

export interface BottleneckAnalysis {
  group: {
    binding: GroupConstraint;
    label: string;
    /** 最紧的一环是否真的在卡（利用率 ≥ 阈值）。 */
    isBinding: boolean;
    /** 按利用率从高到低。 */
    readings: ConstraintReading[];
    /**
     * 没有资源在卡（isBinding 为假）时，阶段门槛实际在等什么；阶段二起，门槛的增长停了（stalled）时资源卡着也给（R-37：停了比卡着更要紧，
     * 加资源也不会动）；其余时候为 null。
     */
    waiting: PhaseWait | null;
  };
  satellite: SatelliteBottleneck;
}

/** 完整的瓶颈分析（分配内存；UI 和策略用，不进热路径）。 */
export function analyzeBottleneck(s: GameState): BottleneckAnalysis {
  const readings: ConstraintReading[] = GROUP_CONSTRAINTS.map((k) => {
    const p = pressureOf(s, k);
    return { key: k, label: GROUP_CONSTRAINT_LABELS[k], demand: p.demand, supply: p.supply, unit: UNITS[k], utilization: utilization(p), modeled: modeledAt(s, k) };
  });
  const bi = groupBindingIndex(s);
  const binding = GROUP_CONSTRAINTS[bi];
  const sorted = readings.slice().sort((a, b) => b.utilization - a.utilization || GROUP_CONSTRAINTS.indexOf(a.key) - GROUP_CONSTRAINTS.indexOf(b.key));

  const m = s.orbital.metrics;
  let sat: SatelliteBottleneck;
  if (m.satellites > 0) {
    const b = bindingConstraint(m.powerW, m.heatW, m.chipW);
    sat = { scope: 'fleet', binding: b, label: SAT_CONSTRAINT_LABELS[b], powerW: m.powerW, heatW: m.heatW, chipW: m.chipW, effectiveW: m.effectiveW };
  } else {
    const x = satSpec(s.orbital.design, currentSatTech(s));
    const b = specBinding(x);
    sat = { scope: 'design', binding: b, label: SAT_CONSTRAINT_LABELS[b], powerW: x.powerW, heatW: x.heatW, chipW: x.chipW, effectiveW: specEffectiveW(x) };
  }
  const isBinding = readings[bi].utilization >= BOTTLENECK_BIND_UTILIZATION;
  // 阶段一在卡时不估（与原来逐位相同）；阶段二起在卡时只留“停了”的
  const w = isBinding && s.phase.current < 2 ? null : phaseWait(s);
  const waiting = isBinding ? (w !== null && w.stalled ? w : null) : w;
  return {
    group: { binding, label: GROUP_CONSTRAINT_LABELS[binding], isBinding, readings: sorted, waiting },
    satellite: sat,
  };
}

// ============================================================================
// M5 I5a：阶段四至六的瓶颈（设计 9.2；只读公开视图）
// ============================================================================

/**
 * 阶段四至六的瓶颈种类（设计 9.2）。阶段四看小行星带舰队，阶段五、六看水星舰队：
 *   'transit' 在途（拖船、种子还在路上；门槛薄膜在运回内侧的路上；新址第一轮要先铺开）；'power' 缺电（停摆或这一轮的电力修正最大）；
 *   'vitamins' 缺配套停摆；'fab' 芯片厂与自给（阶段四的太空功率已够、门槛在等芯片厂建成或连续不进口的天数）；
 *   'coordination' 协调（深空自主档与验证档的修正最大、停投重排、碰撞损失过警戒线）；'heat' 散热（M_heat）；'matter' 物质（水星枯竭倍数）；
 *   'replication' 纯等倍增：这一轮的已知修正 ≤ DEEPSPACE_PURE_WAIT_MULT 且没有停摆——真的在等 T。
 */
export const DEEP_SPACE_CONSTRAINTS = ['transit', 'power', 'vitamins', 'fab', 'coordination', 'heat', 'matter', 'replication'] as const;
export type DeepSpaceConstraint = (typeof DEEP_SPACE_CONSTRAINTS)[number];
export const DEEP_SPACE_CONSTRAINT_LABELS: Readonly<Record<DeepSpaceConstraint, string>> = {
  transit: '在途', power: '电', vitamins: '配套', fab: '芯片厂', coordination: '协调', heat: '散热', matter: '物质', replication: '复制',
};

/** 进行中这一轮按已知修正的哪一项最大归类（自主档 × 验证档合成“协调”；新址记“在途”）；修正都很小时是纯等倍增。 */
function cycleConstraint(c: NonNullable<FleetPublicView['cycle']>): DeepSpaceConstraint {
  if (c.knownMult <= DEEPSPACE_PURE_WAIT_MULT) return 'replication';
  const p = c.parts;
  const cands: [DeepSpaceConstraint, number][] = [
    ['coordination', p.autonomy * p.verify], ['power', p.power], ['heat', p.heat], ['matter', p.matter], ['transit', p.site],
  ];
  let best = cands[0];
  for (const x of cands) if (x[1] > best[1]) best = x;
  return best[0];
}

/** 阶段四至六今天的瓶颈（阶段一至三返回 null）。 */
export function deepSpaceBottleneck(s: GameState): DeepSpaceConstraint | null {
  const phase = s.phase.current;
  if (phase < 4) return null;
  if (phase === 4) {
    const bv = beltPublicView(s);
    if (bv.wait === 'vitamins') return 'vitamins';
    if (bv.wait === 'power') return 'power';
    const f = bv.fleet, th = bv.threshold;
    if (!(f.fleetKg > 0) && f.cycle === null) return 'transit';
    if (th.spacePowerW >= th.spacePowerTargetW) return 'fab';
    if (th.spacePowerW + bv.film.inTransitKg * bv.power.filmWPerKgInner >= th.spacePowerTargetW) return 'transit';
    return f.cycle !== null ? cycleConstraint(f.cycle) : 'replication';
  }
  const sv = swarmPublicView(s);
  if (sv.wait === 'reorder') return 'coordination';
  if (sv.wait === 'matter') return 'matter';
  const f = sv.fleet;
  if (f.cycle === null) return f.fleetKg + f.pendingKg > 0 ? 'replication' : 'transit';
  if (phase === 5 && sv.collisionLossPerYear >= SWARM_COLLISION_ALERT) return 'coordination';
  if (phase === 6 && f.cycle.knownMult > DEEPSPACE_PURE_WAIT_MULT) {
    // 设计 9.2 的阶段六：芯片厂规模（计算层材料要舰队的产品来造）→ 物质（水星可采上限）→ 散热；监督与验证档的开销算在“芯片厂规模”里
    if (sv.matterMult > DEEPSPACE_PURE_WAIT_MULT && sv.matterMult >= sv.heatMult) return 'matter';
    if (sv.heatMult > DEEPSPACE_PURE_WAIT_MULT) return 'heat';
    return 'fab';
  }
  return cycleConstraint(f.cycle);
}
