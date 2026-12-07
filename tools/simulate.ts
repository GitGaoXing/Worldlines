// simulate.ts — 无头平衡模拟（自动玩家）：用 policy.ts 的默认策略把多个种子各跑到指定阶段，打印逐阶段的用时与节奏读数。
//
// 用法：npm run simulate -- [种子数=20] [起始种子=1] [--line reference|sampled] [--csv 文件] [--to-phase N=4]
//                          [--years 上限年数=25] [--every 天数=28] [--yearly 种子] [--check]
//   --line      世界线：reference（先验中位数，默认；种子只影响游戏层的随机）或 sampled（按种子抽一条世界线）。
//   --to-phase  跑到进入这个阶段为止（4 = 走完阶段一到三，默认；3 = 走完阶段一、二）；到上限年数还没到就记“未到达”。
//               默认 25 年够阶段三：参考线阶段一、二合计约 10 年，阶段三 ±25% 的上沿约 9.4 年。
//               7 = 跑到结局（M5 I5a：遇到 'ended' 停下；阶段六由终局门槛走完；默认上限改成 120 年，抽样线慢 T 的世界要 70 年以上）。阶段四至六的分钟按
//               paceScale 逐日积分（pacing.minutesForDays 的第三个参数），目标区间按目标中点 ±25%（任务书：四 30–40、五 40–50、六 20–30）。
//               跑过阶段四时另打印阶段四至六的逐种子表（分钟、游戏年、轮数、事故、纯等倍增占比、结局）、抽样线的总用时分布与
//               阶段四至六的量级（入口、中段、出口，对照设计 15.2）。
//   --belt-seed-mult  小行星带种子规模乘它（policy.withPolicyKnobs；设计 9.3 第 4 条的种子规模敏感性，只报告）。
//   --csv       每个种子每 --every 天一行：seed, date, day, phase, kardashev, compute_w, compute_flops, bottleneck, phase_days
//               （phase_days = 进入当前阶段以来的天数）。
//   --yearly    打印这个种子的逐年摘要（默认第一个种子）。
//   --check     节奏闸门（设计 10.2）：每天检查不变量（慢；出错直接抛出）；参考世界线上每个跑完的阶段、每个种子都要落在
//               PACING_TARGET_MINUTES[阶段] × (1 ± PACING_TOLERANCE) 以内（没走完也算不合格），否则退出码 1。
//               抽样世界线只报告用时 / 目标中点在 0.6–1.6 倍之间的比例（目标 80%），不进退出码（与 backtest 的“退出码只看观测检验”同精神）；
//               只有跑到结局（--to-phase 7）时的总用时判据进退出码（M5 I5b；设计 15.3：开局到结局落在 156–416 分钟的种子 ≥ 80%，
//               没到结局的算不合格）。
// 输出：每个种子一行（各阶段用时 = 游戏日与该阶段基础流速下的现实分钟、决策密度、各阶段的瓶颈占时），每个阶段一段汇总
//       （中位数、落在目标与 ±25% 内的比例、0.6–1.6 倍的比例、决策密度、瓶颈占时、门槛各项达成的时点、“卡住”诊断），以及一个种子的逐年摘要。
//       跑到阶段四时（--to-phase 4）另打印那个种子阶段三入口、中段、出口的关键量（设计第 11 节的量级记录；M4-I-b）。
// 结果是情景，不是预测。runPhase1（阶段一的读数，tests/pacing.test.ts 用）和 runPhases（逐阶段）也给测试用。
// 分钟按各阶段自己的流速折算（sim/pacing.ts：minutes = days / daysPerMinute(阶段)）；阶段一、二的流速倍数是 1。

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BASE_DAYS_PER_MINUTE, DAYS_PER_YEAR, PACING_TARGET_MINUTES, PACING_TOLERANCE, POLICY_BELT_SEED_KG } from '../src/data/balance';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance, type StepContext } from '../src/sim/tick';
import { defaultPolicy, withPolicyKnobs, type Policy } from '../src/sim/policy';
import { isoGameDate } from '../src/sim/calendar';
import {
  analyzeBottleneck, deepSpaceBottleneck, DEEP_SPACE_CONSTRAINTS, DEEP_SPACE_CONSTRAINT_LABELS, PHASE_WAIT_LABELS, type DeepSpaceConstraint,
} from '../src/sim/bottleneck';
import { playerComputeFlops, playerComputeW, playerKardashev, totalCash } from '../src/sim/derived';
import { ocfPerYear } from '../src/sim/economy';
import { gapOOM } from '../src/sim/research';
import { GROUP_CONSTRAINTS, type GroupConstraint } from '../src/sim/ids';
import { daysPerMinute, minutesForDays } from '../src/sim/pacing';
import { MAX_PHASE, phaseDurationDays, phaseName, phaseThresholds, type ThresholdItem } from '../src/sim/phases';
import { beltPublicView } from '../src/sim/belt';
import { swarmPublicView } from '../src/sim/swarm';
import { starshipFleetFlightsPerYear, starshipFlightRate, starshipFlightsPerYearCap } from '../src/sim/launch';
import { purchaseCapacityWPerYear, terafabOutputWPerYear } from '../src/sim/chips';
import {
  lunarAvailability, lunarDriverRatedKgPerYear, lunarPlantsKgPerYear, lunarShelterCoverage, moonMassShare, playerSpacePowerW,
} from '../src/sim/lunar';
import { optimusStockTotal } from '../src/sim/optimus';

/** 瓶颈类型：阶段一至三是集团约束，阶段四至六是深空瓶颈（M5 I5a；'power' 两边共用）；都不卡记 'none'。 */
export type BottleneckKey = GroupConstraint | DeepSpaceConstraint | 'none';
const DEEP_ONLY = DEEP_SPACE_CONSTRAINTS.filter((k) => !(GROUP_CONSTRAINTS as readonly string[]).includes(k));
export const BOTTLENECK_KEYS: readonly BottleneckKey[] = [...GROUP_CONSTRAINTS, ...DEEP_ONLY, 'none'];
/** 阶段四起（深空）的分钟按 paceScale 逐日积分、瓶颈按 deepSpaceBottleneck 读。 */
const LATE_PHASE = 4;

export interface YearRow {
  year: number;
  /** 这一年年初所在的阶段。 */
  phase: number;
  cashUsd: number;
  ocfPerYearUsd: number;
  groundW: number;
  orbitalW: number;
  flights: number;
  /** 年初的年发射能力，次/年（发射台上限之和）。 */
  flightCapPerYear: number;
  /** 年初的单次运力，kg。 */
  payloadKg: number;
  starlinkSubs: number;
  /** 年初的 Optimus 实际年产，台/年。 */
  optimusPerYear: number;
  /** 年初的 Terafab 年产出（一期 + 模块，按当前良率），W/年。 */
  terafabWPerYear: number;
  gapOOM: number;
  topBottleneck: BottleneckKey;
}

/** 阶段一的读数（M2 起的形状；runPhase1 返回，tests/pacing.test.ts 用）。 */
export interface Phase1Run {
  seed: number;
  line: 'reference' | 'sampled';
  /** 跑到的阶段（进入了 toPhase 则等于 toPhase）。 */
  reached: boolean;
  /** 阶段一用时，游戏日；没到达为 null。 */
  phaseDays: number | null;
  /** 折合基础流速下的现实分钟。 */
  minutes: number | null;
  /** 三项门槛各自第一次达成的游戏日（没达成为 null）。 */
  thresholdDay: { reflights: number | null; refuels: number | null; orbitalW: number | null };
  /** 阶段一里各瓶颈类型（按 analyzeBottleneck，正在卡的最紧一环；都不卡记 'none'）占的天数。 */
  bottleneckDays: Record<BottleneckKey, number>;
  /** 每种瓶颈第一次出现的游戏日。 */
  bottleneckFirstDay: Record<BottleneckKey, number | null>;
  /** 阶段一里资金“超支”（各线想花的 > 预算能给的，资金利用率 > 1）的天数。 */
  cashOverDays: number;
  /** 阶段一里没有资源在卡的日子，按门槛在等什么（bottleneck.phaseWait）分的天数。 */
  waitDays: Record<string, number>;
  /** 阶段一里回答的决策数。 */
  decisions: number;
  /** 决策平均间隔，现实分钟。 */
  minutesPerDecision: number | null;
  daysStepped: number;
  stoppedBy: string;
  yearly: YearRow[];
  csv: string[];
  final: GameState;
}

export interface RunOptions {
  line?: 'reference' | 'sampled';
  toPhase?: number;
  maxYears?: number;
  policy?: Policy;
  ctx?: StepContext;
  csvEvery?: number;
  /** 只关心用时（测试用）：不记逐年与 CSV。 */
  lean?: boolean;
}

const emptyCounts = (): Record<BottleneckKey, number> => Object.fromEntries(BOTTLENECK_KEYS.map((k) => [k, 0])) as Record<BottleneckKey, number>;
const emptyFirst = (): Record<BottleneckKey, number | null> => Object.fromEntries(BOTTLENECK_KEYS.map((k) => [k, null])) as Record<BottleneckKey, number | null>;

// ============================================================================
// 多阶段
// ============================================================================

/** 一个阶段的读数。 */
export interface PhaseRun {
  phase: number;
  /** 进入这个阶段的游戏日。 */
  enteredDay: number;
  /** 这个阶段的用时，游戏日；没走完（到上限年数或停在决策）为 null。 */
  days: number | null;
  /** 折合这个阶段自己的基础流速下的现实分钟（pacing.minutesForDays）；没走完为 null。 */
  minutes: number | null;
  /** 这个阶段里各瓶颈类型占的天数（按推进后所在的阶段记：跨进下一阶段的那天记在下一阶段；跨进 toPhase 的那天不记）。 */
  bottleneckDays: Record<BottleneckKey, number>;
  /** 这个阶段里每种瓶颈第一次出现的游戏日。 */
  bottleneckFirstDay: Record<BottleneckKey, number | null>;
  /** 这个阶段里资金“超支”（资金利用率 > 1）的天数。 */
  cashOverDays: number;
  /** 这个阶段里没有资源在卡的日子，按门槛在等什么（bottleneck.phaseWait，没有说法的记 'other'）分的天数。 */
  waitDays: Record<string, number>;
  /** 这个阶段的门槛各项（phases.phaseThresholds 的 key）第一次达成的游戏日；没达成为 null。 */
  thresholdDay: Record<string, number | null>;
  /** 这个阶段里回答的决策数。 */
  decisions: number;
  /** 决策平均间隔，现实分钟（没走完的阶段按已经走的天数算）。 */
  minutesPerDecision: number | null;
  /** 这个阶段里按种类弹出的决策个数（M5 DEN 诊断：按决策开出来时所在的阶段记；只在 --to-phase ≥ 5 时打印）。 */
  byKind: Record<string, number>;
  /** 这个阶段里连续落后（季度快照差距 ≤ −SIDEKICK_LEAD_OOM）的季度数 run.sidekick.streakQ 的最大值（M5 I5c 诊断；到 SIDEKICK_QUARTERS 是配角结局）。 */
  maxStreakQ: number;
}

export interface PhasesRun {
  seed: number;
  line: 'reference' | 'sampled';
  /** 跑到的阶段（s.phase.current）。 */
  reachedPhase: number;
  /** 阶段一到 min(跑到的阶段, toPhase − 1) 逐阶段的读数（最后一个可能没走完）。 */
  phases: PhaseRun[];
  daysStepped: number;
  stoppedBy: string;
  yearly: YearRow[];
  csv: string[];
  final: GameState;
  /** 阶段三的量级快照（M4-I-b；非 lean 且 toPhase ≥ 4 时记）：进入阶段三那天、之后每 MAG_EVERY_DAYS 天、进入阶段四那天。 */
  p3: MagSnap[];
  /** 阶段四至六的快照（M5 I5a；非 lean 且 toPhase ≥ 5 时记）：进入阶段四起每 LATE_MAG_EVERY_DAYS 天、每次换阶段、停下的那天。 */
  late: LateSnap[];
  /** 阶段四起各阶段已经走的现实分钟（按 paceScale 逐日积分；没走完的阶段也有，结局与总用时用）。 */
  lateMinutes: Record<number, number>;
}

/** 阶段四至六快照的间隔，游戏日。 */
const LATE_MAG_EVERY_DAYS = 91;

/** 阶段四至六的一个时点（设计 15.2 的量级记录；都是公开读数）。 */
export interface LateSnap {
  day: number;
  phase: number;
  paceScale: number;
  cashUsd: number;
  gapOOM: number;
  /** 阶段四门槛的太空功率，W；小行星带发电，W。 */
  spacePowerW: number;
  beltGenW: number;
  /** 小行星带：舰队（含待并入）kg、轮数、缺陷份额、累计种子与配套 kg、芯片厂、薄膜（内侧、在途、就地）kg、芯片 W。 */
  beltKg: number;
  beltCycles: number;
  beltDefect: number;
  seedsKg: number;
  vitaminsKg: number;
  fabDone: boolean;
  filmInnerKg: number;
  filmTransitKg: number;
  filmLocalKg: number;
  chipsW: number;
  /** 水星：舰队（含待并入）kg、在途种子 kg、轮数、缺陷份额、截获 W、截获份额、采集面 kg、已采份额。 */
  mercKg: number;
  mercSeedsKg: number;
  mercCycles: number;
  mercDefect: number;
  capturedW: number;
  coverage: number;
  collectorKg: number;
  minedShare: number;
  /** 计算层：质量 kg、第 1 层温度 K、经过计算层的功率 W。 */
  layersKg: number;
  layerTempK: number;
  computeW: number;
  incidents: number;
}

function lateSnapshot(s: GameState): LateSnap {
  const bv = beltPublicView(s), sv = swarmPublicView(s), b = s.brain;
  let layersKg = 0;
  for (const l of b.layers) layersKg += l.massKg;
  return {
    day: s.day, phase: s.phase.current, paceScale: s.replication.paceScale, cashUsd: totalCash(s), gapOOM: gapOOM(s),
    spacePowerW: bv.threshold.spacePowerW, beltGenW: bv.power.generationW,
    beltKg: bv.fleet.fleetKg + bv.fleet.pendingKg, beltCycles: bv.fleet.cyclesDone, beltDefect: bv.fleet.defectShare,
    seedsKg: bv.cum.seedsKg, vitaminsKg: bv.cum.vitaminsOrderedKg, fabDone: bv.fab.done,
    filmInnerKg: bv.film.innerKg, filmTransitKg: bv.film.inTransitKg, filmLocalKg: bv.film.localKg, chipsW: bv.chipsW,
    mercKg: sv.fleet.fleetKg + sv.fleet.pendingKg, mercSeedsKg: sv.seedsInTransitKg, mercCycles: sv.fleet.cyclesDone, mercDefect: sv.fleet.defectShare,
    capturedW: sv.capturedW, coverage: sv.coverage, collectorKg: sv.collectorKg, minedShare: sv.minedShareOfMercury,
    layersKg, layerTempK: b.layers.length > 0 ? b.layers[0].tempK : 0, computeW: b.metrics.computeW, incidents: s.oversight.incidents,
  };
}

/** 终局门槛（戴森 / 共生）走完的最后一个阶段的用时，游戏日（停在别的结局或没走完为 null）。 */
function endedPhaseDays(s: GameState, p: number): number | null {
  const e = s.run.ending;
  if (e === null || p !== MAX_PHASE || s.phase.current !== MAX_PHASE || (e.kind !== 'dyson' && e.kind !== 'symbiosis')) return null;
  return s.day - s.phase.enteredDay[p];
}

/** 阶段三量级快照的间隔，游戏日。 */
const MAG_EVERY_DAYS = 28;

/** 一个时点的量级读数（设计第 11 节；都是公开读数）。 */
export interface MagSnap {
  day: number;
  phase: number;
  /** 在轨算力卫星：发电、有效功率，W；质量，kg；颗数。 */
  orbitalPowerW: number;
  orbitalEffW: number;
  orbitalMassKg: number;
  orbitalSats: number;
  /** SPS：发电、售出，W；在轨质量，kg；整流天线直流容量，W；年建造量，W/年。 */
  spsGenW: number;
  spsSoldW: number;
  spsMassKg: number;
  rectennaW: number;
  spsRateWPerYear: number;
  spaceW: number;
  moonShare: number;
  /** 发射：计划节奏、发射台能力、机队能力，次/年；发射台数；累计飞行；单次运力 kg；地月货运份额。 */
  flightRate: number;
  padCap: number;
  fleetCap: number;
  pads: number;
  flightsGame: number;
  payloadKg: number;
  lunarCargo: number;
  /** 芯片：外购能力 + Terafab 产出，W/年；压力需求，W/年。 */
  chipSupplyWPerYear: number;
  chipDemandWPerYear: number;
  /** 现金，美元；经营现金流、营收、资本开支（30 天平滑的实际花费 × 364），美元/年。 */
  cashUsd: number;
  ocfUsdPerYear: number;
  revenueUsdPerYear: number;
  capexUsdPerYear: number;
  /** 算力收入（租约 + 现货 + 服务）÷ 总有效算力功率，美元/(W·年)。 */
  computeUsdPerWYear: number;
  /** Optimus：地面、月面存量，台；年产，台/年。 */
  optimusEarth: number;
  optimusMoon: number;
  optimusPerYear: number;
  /** 月面：产线产能 kg/年、投射器额定 kg/年、基地发电 W、储能 Wh、掩体覆盖率、可用率、地球物资库存 kg、累计投射上轨道 kg。 */
  plantsKgPerYear: number;
  driversKgPerYear: number;
  lunarPowerW: number;
  storageWh: number;
  shelterCoverage: number;
  availability: number;
  cargoKg: number;
  thrownKg: number;
  /** 人手压力需求 / 供给，人年/年。 */
  labourDemand: number;
  labourSupply: number;
}

function magSnapshot(s: GameState): MagSnap {
  const o = s.orbital, sp = o.sps, L = s.lunar, st = s.launch.starship, c = s.compute, f = s.finance;
  const totalW = c.metrics.totalW;
  return {
    day: s.day, phase: s.phase.current,
    orbitalPowerW: o.metrics.powerW, orbitalEffW: o.metrics.effectiveW, orbitalMassKg: o.metrics.massKg, orbitalSats: o.metrics.satellites,
    spsGenW: sp.metrics.generationW, spsSoldW: sp.metrics.soldW, spsMassKg: sp.metrics.massKg, rectennaW: sp.rectennaW, spsRateWPerYear: sp.buildRateWPerYear,
    spaceW: playerSpacePowerW(s), moonShare: moonMassShare(s),
    flightRate: starshipFlightRate(s), padCap: starshipFlightsPerYearCap(s), fleetCap: starshipFleetFlightsPerYear(s), pads: st.pads,
    flightsGame: st.flightsGame, payloadKg: st.payloadKg, lunarCargo: s.launch.manifest.lunarCargo ?? 0,
    chipSupplyWPerYear: purchaseCapacityWPerYear(s.chips) + terafabOutputWPerYear(s.chips), chipDemandWPerYear: s.chips.pressure.demand,
    cashUsd: totalCash(s), ocfUsdPerYear: ocfPerYear(s, 'spacex') + (f.merged ? ocfPerYear(s, 'tesla') : 0),
    revenueUsdPerYear: f.revenue.smoothPerYear.spacex + f.revenue.smoothPerYear.tesla, capexUsdPerYear: f.funding.fundedSmooth * DAYS_PER_YEAR,
    computeUsdPerWYear: totalW > 0 ? (c.rent.leasePerYear + c.rent.spotPerYear + c.serve.revenuePerYear) / totalW : 0,
    optimusEarth: optimusStockTotal(s.optimus) - s.optimus.stock.lunar, optimusMoon: s.optimus.stock.lunar, optimusPerYear: s.optimus.perYear,
    plantsKgPerYear: lunarPlantsKgPerYear(s), driversKgPerYear: lunarDriverRatedKgPerYear(s), lunarPowerW: L.base.powerW, storageWh: L.base.storageWh,
    shelterCoverage: lunarShelterCoverage(s), availability: lunarAvailability(s), cargoKg: L.cargo.stockKg, thrownKg: L.cum.launchedKg,
    labourDemand: s.optimus.labour.demand, labourSupply: s.optimus.labour.supply,
  };
}

/** 阶段 phase 的门槛各项（照 phases.phaseThresholds 的式子，只是按给定的阶段读，不看 s.phase.current）。 */
function thresholdsOf(s: GameState, phase: number): ThresholdItem[] {
  if (s.phase.current === phase) return phaseThresholds(s);
  return phaseThresholds({ ...s, phase: { current: phase, enteredDay: s.phase.enteredDay } });
}

interface PhaseAcc {
  bDays: Record<BottleneckKey, number>;
  bFirst: Record<BottleneckKey, number | null>;
  cashOver: number;
  wait: Record<string, number>;
  th: Record<string, number | null>;
  maxStreak: number;
}

/**
 * 把一个种子跑到进入 toPhase（或上限年数），逐阶段记用时、瓶颈、门槛和决策。每天推进一次，读瓶颈。
 * 阶段一的用时、分钟、决策数、瓶颈天数与 M2 起的 runPhase1 同一个记法（阶段一的流速倍数是 1）。
 */
export function runPhases(seed: number, opts: RunOptions = {}): PhasesRun {
  const line = opts.line ?? 'reference';
  const toPhase = opts.toPhase ?? 2;
  const maxDays = Math.round((opts.maxYears ?? 12) * DAYS_PER_YEAR);
  const basePolicy = opts.policy ?? defaultPolicy;
  // M5 DEN 诊断：包一层只观察的策略，决策第一次作为待决出现时按（阶段，种类）计数；不改策略的输出。
  const kindCounts: Record<number, Record<string, number>> = {};
  let lastSeenDecisionId = '';
  const policy: Policy = (st) => {
    const d = st.events.pending;
    if (d !== null && d.id !== lastSeenDecisionId) {
      lastSeenDecisionId = d.id;
      const k = (kindCounts[st.phase.current] ??= {});
      k[d.kind] = (k[d.kind] ?? 0) + 1;
    }
    return basePolicy(st);
  };
  const ctx = opts.ctx ?? { checkInvariants: false };
  const every = opts.csvEvery ?? 28;
  const s = createInitialState(seed, { worldLine: line });
  const acc: Record<number, PhaseAcc> = {};
  const accOf = (p: number): PhaseAcc => acc[p] ?? (acc[p] = { bDays: emptyCounts(), bFirst: emptyFirst(), cashOver: 0, wait: {}, th: {}, maxStreak: 0 });
  const decisionsAtEnd: Record<number, number> = {};
  const yearly: YearRow[] = [];
  const csv: string[] = [];
  let yearCounts = emptyCounts();
  let flightsAtYearStart = 0;
  let stoppedBy = 'days';
  let yearStart = snapshotYear(s);
  const p3: MagSnap[] = [];
  const mags = !opts.lean && toPhase >= 4;
  const late: LateSnap[] = [];
  const lateMags = !opts.lean && toPhase > LATE_PHASE;
  const lateMin: Record<number, number> = {};

  while (s.day < maxDays && s.phase.current < toPhase) {
    const before = s.phase.current;
    const pace = s.replication.paceScale;
    const r = advance(s, 1, { policy, ctx });
    if (before >= LATE_PHASE) lateMin[before] = (lateMin[before] ?? 0) + minutesForDays(1, before, pace);
    if (r.stoppedBy === 'decision' || r.stoppedBy === 'policyError' || r.stoppedBy === 'ended') { stoppedBy = r.stoppedBy; break; }
    // 门槛：按推进前所在的阶段读（跨阶段的那一天，触发的那一项记在旧阶段）
    const th = accOf(before).th;
    for (const it of thresholdsOf(s, before)) {
      if (!(it.key in th)) th[it.key] = null;
      if (th[it.key] === null && it.done) th[it.key] = s.day;
    }
    if (s.phase.current !== before) decisionsAtEnd[before] = s.stats.decisionsAnswered;
    if (mags && (s.phase.current === 3 || before === 3) && (s.phase.current !== before || (s.day - s.phase.enteredDay[3]) % MAG_EVERY_DAYS === 0)) p3.push(magSnapshot(s));
    if (lateMags && s.phase.current >= LATE_PHASE && (s.phase.current !== before || (s.day - s.phase.enteredDay[LATE_PHASE]) % LATE_MAG_EVERY_DAYS === 0)) late.push(lateSnapshot(s));
    const a = analyzeBottleneck(s).group;
    const b: BottleneckKey = s.phase.current >= LATE_PHASE ? deepSpaceBottleneck(s) ?? 'none' : a.isBinding ? a.binding : 'none';
    if (s.phase.current < toPhase) {
      const ph = accOf(s.phase.current);
      ph.bDays[b]++;
      if (ph.bFirst[b] === null) ph.bFirst[b] = s.day;
      const fp = s.finance.pressure;
      if (fp.supply > 0 && fp.demand / fp.supply > 1) ph.cashOver++;
      if (!a.isBinding) { const k = a.waiting ? a.waiting.key : 'other'; ph.wait[k] = (ph.wait[k] ?? 0) + 1; }
      if (s.run.sidekick.streakQ > ph.maxStreak) ph.maxStreak = s.run.sidekick.streakQ;
    }
    if (!opts.lean) {
      yearCounts[b]++;
      if (s.day % every === 0) {
        csv.push([seed, isoGameDate(s.day), s.day, s.phase.current, playerKardashev(s).toFixed(4), playerComputeW(s).toExponential(4),
          playerComputeFlops(s).toExponential(4), b, s.day - s.phase.enteredDay[s.phase.current]].join(','));
      }
      if (s.day % DAYS_PER_YEAR === 0) {
        let top: BottleneckKey = 'none', n = -1;
        for (const k of BOTTLENECK_KEYS) if (yearCounts[k] > n) { n = yearCounts[k]; top = k; }
        const st = s.launch.starship;
        yearly.push({ ...yearStart, flights: st.flightsGame - flightsAtYearStart, topBottleneck: top });
        yearCounts = emptyCounts();
        flightsAtYearStart = st.flightsGame;
        yearStart = snapshotYear(s);
      }
    }
    if (s.phase.current >= toPhase) { stoppedBy = 'phase'; break; }
  }

  if (lateMags && s.phase.current >= LATE_PHASE && (late.length === 0 || late[late.length - 1].day !== s.day)) late.push(lateSnapshot(s));
  const phases: PhaseRun[] = [];
  const last = Math.min(s.phase.current, toPhase - 1);
  let prevDecisions = 0;
  for (let p = 1; p <= last; p++) {
    const enteredDay = s.phase.enteredDay[p];
    const days = phaseDurationDays(s, p) ?? endedPhaseDays(s, p);
    const decEnd = decisionsAtEnd[p] ?? s.stats.decisionsAnswered;
    const decisions = decEnd - prevDecisions;
    prevDecisions = decEnd;
    const span = days ?? s.day - enteredDay;
    const a = accOf(p);
    for (const it of thresholdsOf(s, p)) if (!(it.key in a.th)) a.th[it.key] = null;
    phases.push({
      phase: p, enteredDay, days, minutes: days === null ? null : minutesForDays(days, p),
      bottleneckDays: a.bDays, bottleneckFirstDay: a.bFirst, cashOverDays: a.cashOver, waitDays: a.wait, thresholdDay: a.th,
      decisions, minutesPerDecision: decisions > 0 ? minutesForDays(span, p) / decisions : null, maxStreakQ: a.maxStreak, byKind: kindCounts[p] ?? {},
    });
  }

  // 阶段四起：分钟按 paceScale 逐日积分（阶段一至三不变）
  for (const ph of phases) {
    if (ph.phase < LATE_PHASE) continue;
    const m = lateMin[ph.phase] ?? 0;
    if (ph.days !== null) ph.minutes = m;
    ph.minutesPerDecision = ph.decisions > 0 ? m / ph.decisions : null;
  }
  return { seed, line, reachedPhase: s.phase.current, phases, daysStepped: s.day, stoppedBy, yearly, csv, final: s, p3, late, lateMinutes: lateMin };
}

/** 逐年摘要里年初的读数（飞行次数与主瓶颈在年末补上）。 */
function snapshotYear(s: GameState): YearRow {
  return {
    year: 2027 + s.day / DAYS_PER_YEAR, phase: s.phase.current, cashUsd: totalCash(s),
    ocfPerYearUsd: ocfPerYear(s, 'spacex') + (s.finance.merged ? ocfPerYear(s, 'tesla') : 0),
    groundW: s.ground.metrics.effectiveW, orbitalW: s.orbital.metrics.effectiveW, flights: 0,
    flightCapPerYear: starshipFlightsPerYearCap(s), payloadKg: s.launch.starship.payloadKg, starlinkSubs: s.companies.starlink.subscribers,
    optimusPerYear: s.optimus.perYear, terafabWPerYear: terafabOutputWPerYear(s.chips), gapOOM: gapOOM(s), topBottleneck: 'none',
  };
}

// ============================================================================
// 阶段一（M2 起的接口，内部调 runPhases）
// ============================================================================

/**
 * 把一个种子跑到 toPhase（默认 2，即走完阶段一）或上限年数（默认 12 年），返回阶段一的读数。内部调 runPhases：
 * toPhase = 2 时各项就是阶段一的读数；toPhase 更大时瓶颈、资金超支、等待天数、决策按进入 toPhase 之前的全部日子合计（与 M2 的记法相同）。
 */
export function runPhase1(seed: number, opts: RunOptions = {}): Phase1Run {
  const toPhase = opts.toPhase ?? 2;
  const r = runPhases(seed, { ...opts, toPhase, maxYears: opts.maxYears ?? 12 });
  const s = r.final;
  const reached = r.reachedPhase >= toPhase;
  const phaseDays = reached ? s.phase.enteredDay[toPhase] - s.phase.enteredDay[1] : null;
  const bDays = emptyCounts(), bFirst = emptyFirst(), waitDays: Record<string, number> = {};
  let cashOverDays = 0, decisions = 0;
  for (const p of r.phases) {
    for (const k of BOTTLENECK_KEYS) {
      bDays[k] += p.bottleneckDays[k];
      const f = p.bottleneckFirstDay[k];
      if (f !== null && (bFirst[k] === null || f < bFirst[k]!)) bFirst[k] = f;
    }
    cashOverDays += p.cashOverDays;
    for (const [k, d] of Object.entries(p.waitDays)) waitDays[k] = (waitDays[k] ?? 0) + d;
    decisions += p.decisions;
  }
  const th = r.phases[0]?.thresholdDay ?? {};
  const spanDays = phaseDays ?? s.day;
  return {
    seed, line: r.line, reached, phaseDays, minutes: phaseDays === null ? null : phaseDays / BASE_DAYS_PER_MINUTE,
    thresholdDay: { reflights: th.reflights ?? null, refuels: th.refuels ?? null, orbitalW: th.orbitalW ?? null },
    bottleneckDays: bDays, bottleneckFirstDay: bFirst, cashOverDays, waitDays,
    decisions, minutesPerDecision: decisions > 0 ? spanDays / BASE_DAYS_PER_MINUTE / decisions : null,
    daysStepped: r.daysStepped, stoppedBy: r.stoppedBy, yearly: r.yearly, csv: r.csv, final: s,
  };
}

/** 出现过的瓶颈类型（去掉 'none'），按第一次出现的先后。阶段一的读数或某个阶段的读数都可以。 */
export function bottleneckOrder(r: { bottleneckFirstDay: Record<BottleneckKey, number | null> }): Exclude<BottleneckKey, 'none'>[] {
  return BOTTLENECK_KEYS.filter((k): k is Exclude<BottleneckKey, 'none'> => k !== 'none' && r.bottleneckFirstDay[k] !== null)
    .sort((a, b) => (r.bottleneckFirstDay[a]! - r.bottleneckFirstDay[b]!));
}

/**
 * 某阶段的目标分钟与 ±PACING_TOLERANCE 的区间。阶段一至三是“下沿 × (1 − 容差) 到上沿 × (1 + 容差)”；阶段四至六按任务书以目标中点为准：
 * 中点 × (1 ± 容差)（M5 I5a）。
 */
export function pacingBand(phase: number): { lo: number; hi: number; mid: number; bandLo: number; bandHi: number } {
  const [lo, hi] = PACING_TARGET_MINUTES[phase - 1];
  const mid = (lo + hi) / 2;
  if (phase >= LATE_PHASE) return { lo, hi, mid, bandLo: mid * (1 - PACING_TOLERANCE), bandHi: mid * (1 + PACING_TOLERANCE) };
  return { lo, hi, mid, bandLo: lo * (1 - PACING_TOLERANCE), bandHi: hi * (1 + PACING_TOLERANCE) };
}

/** 节奏闸门（--check，参考世界线）：每个种子、阶段一到 toPhase − 1 都要走完并落在 ±25% 区间内。返回不合格的说明（空 = 通过）。 */
export function pacingGateFailures(runs: readonly PhasesRun[], toPhase: number): string[] {
  const out: string[] = [];
  for (const r of runs) {
    for (let p = 1; p < toPhase; p++) {
      const ph = r.phases.find((x) => x.phase === p);
      const { bandLo, bandHi } = pacingBand(p);
      if (!ph || ph.minutes === null) out.push(`种子 ${r.seed}：${phaseName(p)}没走完（停在${phaseName(r.reachedPhase)}，${r.stoppedBy}）`);
      else if (ph.minutes < bandLo || ph.minutes > bandHi) out.push(`种子 ${r.seed}：${phaseName(p)} ${ph.minutes.toFixed(1)} 分钟，不在 ${bandLo.toFixed(2)}–${bandHi.toFixed(2)}`);
    }
  }
  return out;
}

// ============================================================================
// 命令行
// ============================================================================

const LABEL: Record<BottleneckKey, string> = { ...DEEP_SPACE_CONSTRAINT_LABELS, cash: '资金', chips: '芯片', power: '电力', launch: '发射', labour: '人手', none: '无' };
const TH_LABEL: Record<string, string> = { reflights: '复飞≥10', refuels: '加注', orbitalW: '在轨算力', optimus: 'Optimus 百万台', moonShare: '月球质量过半', spaceW: '太空功率' };
const pct = (x: number): string => `${Math.round(x * 100)}%`;
const quantile = (xs: number[], q: number): number => {
  const a = xs.slice().sort((x, y) => x - y);
  if (a.length === 0) return NaN;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
};
const sumDays = (c: Record<BottleneckKey, number>): number => BOTTLENECK_KEYS.reduce((a, k) => a + c[k], 0);

/** 一个阶段的瓶颈占时（按第一次出现的先后），例如“资金12% → 发射60%；无 3%”。 */
function sharesText(ph: PhaseRun): string {
  const span = Math.max(1, sumDays(ph.bottleneckDays));
  const order = bottleneckOrder(ph);
  const none = ph.bottleneckDays.none > 0 ? `；无 ${pct(ph.bottleneckDays.none / span)}` : '';
  return order.map((b) => `${LABEL[b]}${pct(ph.bottleneckDays[b] / span)}`).join('→') + none;
}

function main(): void {
  const args = process.argv.slice(2);
  const valued = new Set(['--csv', '--every', '--line', '--to-phase', '--years', '--yearly', '--belt-seed-mult']);
  const flagVal = (name: string): string | null => { const i = args.indexOf(name); return i >= 0 && i + 1 < args.length ? args[i + 1] : null; };
  const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && valued.has(args[i - 1])));
  const n = +(pos[0] ?? 20);
  const seed0 = +(pos[1] ?? 1);
  const lineArg = flagVal('--line') ?? 'reference';
  if (lineArg !== 'reference' && lineArg !== 'sampled') throw new Error('--line 只能是 reference 或 sampled');
  const line = lineArg;
  const toPhase = +(flagVal('--to-phase') ?? 4);
  if (!(toPhase >= 2 && toPhase <= PACING_TARGET_MINUTES.length + 1)) throw new Error(`--to-phase 要在 2–${PACING_TARGET_MINUTES.length + 1} 之间`);
  const maxYears = +(flagVal('--years') ?? (toPhase > LATE_PHASE ? 120 : 25));
  const seedMult = +(flagVal('--belt-seed-mult') ?? 1);
  const every = +(flagVal('--every') ?? 28);
  const csvPath = flagVal('--csv');
  const yearlySeed = flagVal('--yearly') !== null ? +flagVal('--yearly')! : seed0;
  const check = args.includes('--check');
  const ctx: StepContext = { checkInvariants: check };
  const phasesRun = Array.from({ length: toPhase - 1 }, (_, i) => i + 1);

  const goal = toPhase > MAX_PHASE ? '结局' : `进入${phaseName(toPhase)}`;
  const seedText = seedMult !== 1 ? `；小行星带种子 ×${seedMult}` : '';
  console.log(`自动玩家：${line === 'reference' ? '参考' : '抽样'}世界线，种子 ${seed0}–${seed0 + n - 1}，跑到${goal}（上限 ${maxYears} 年）${check ? '；每天检查不变量' : ''}${seedText}`);
  for (const p of phasesRun) {
    const b = pacingBand(p);
    const paced = p >= LATE_PHASE ? ' × paceScale' : '';
    console.log(`  ${phaseName(p)}目标 ${b.lo}–${b.hi} 分钟（±25%：${b.bandLo.toFixed(2)}–${b.bandHi.toFixed(2)}）；1 分钟 = ${daysPerMinute(p).toFixed(2)} 游戏日${paced}`);
  }
  console.log(`\n种子   ${phasesRun.map((p) => `${phaseName(p)}分钟(日)`.padEnd(15)).join('')}决策 分钟/个        瓶颈占时（先后，逐阶段）`);
  const runs: PhasesRun[] = [];
  const csv: string[] = ['seed,date,day,phase,kardashev,compute_w,compute_flops,bottleneck,phase_days'];
  const t0 = performance.now();
  for (let k = 0; k < n; k++) {
    const r = withPolicyKnobs({ beltSeedKg: POLICY_BELT_SEED_KG * seedMult }, () => runPhases(seed0 + k, { line, toPhase, maxYears, ctx, csvEvery: every }));
    runs.push(r);
    csv.push(...r.csv);
    const cols = phasesRun.map((p) => {
      const ph = r.phases.find((x) => x.phase === p);
      if (!ph) return '—'.padEnd(15);
      if (ph.minutes === null) return '未走完'.padEnd(15);
      const b = pacingBand(p);
      const mark = ph.minutes >= b.lo && ph.minutes <= b.hi ? ' ' : ph.minutes >= b.bandLo && ph.minutes <= b.bandHi ? '~' : '!';
      return `${ph.minutes.toFixed(1)}(${ph.days})${mark}`.padEnd(15);
    }).join('');
    const dens = r.phases.map((ph) => (ph.minutesPerDecision === null ? '—' : ph.minutesPerDecision.toFixed(2))).join('/');
    const shares = r.phases.map((ph) => sharesText(ph)).join(' | ');
    const stop = r.stoppedBy === 'decision' || r.stoppedBy === 'policyError' ? `（停在 ${r.stoppedBy}）` : '';
    const e = r.final.run.ending;
    const endText = e !== null ? `（结局：${e.kind}，第 ${e.day} 天，阶段 ${e.phase}）` : '';
    console.log(`${String(r.seed).padEnd(7)}${cols}${dens.padEnd(16)}${shares}${stop}${endText}`);
  }
  const ms = (performance.now() - t0) / n;
  console.log('（分钟后的标记：空格 = 落在目标内；~ = 在 ±25% 内；! = 超出 ±25%）');
  // M5 I5c 诊断（不进退出码）：每个种子各阶段最长的连续落后季度数（配角结局在 SIDEKICK_QUARTERS），阶段二卡人手的占时（精确到 0.1%）
  const streakText = runs.map((r) => `${r.seed}:${r.phases.map((ph) => ph.maxStreakQ).join('/')}`).join(' ');
  const lab2 = runs.map((r) => { const ph = r.phases.find((x) => x.phase === 2); return ph ? (100 * ph.bottleneckDays.labour) / Math.max(1, sumDays(ph.bottleneckDays)) : NaN; });
  const endings = runs.filter((r) => r.final.run.ending !== null).map((r) => `${r.seed}:${r.final.run.ending!.kind}`);
  console.log(`最长连续落后季度（种子:${phasesRun.map((p) => phaseName(p)).join('/')}）：${streakText}；最大 ${Math.max(0, ...runs.flatMap((r) => r.phases.map((ph) => ph.maxStreakQ)))}；结局 ${endings.length > 0 ? endings.join(' ') : '无'}`);
  if (toPhase > 2) console.log(`${phaseName(2)}卡人手占时（种子:%）：${runs.map((r, i) => `${r.seed}:${Number.isFinite(lab2[i]) ? lab2[i].toFixed(1) : '—'}`).join(' ')}；最大 ${Math.max(...lab2.filter(Number.isFinite)).toFixed(1)}%，超过 25% 的 ${lab2.filter((x) => x > 25).length} 个`);

  console.log(`\n汇总（${runs.length} 个种子，每个种子 ${ms.toFixed(0)} 毫秒）`);
  for (const p of phasesRun) {
    const b = pacingBand(p);
    const phs = runs.map((r) => r.phases.find((x) => x.phase === p)).filter((x): x is PhaseRun => x !== undefined);
    const done = phs.filter((x) => x.minutes !== null);
    const mins = done.map((x) => x.minutes!);
    console.log(`\n  【${phaseName(p)}】走完：${done.length}/${runs.length}`);
    if (mins.length > 0) {
      const inT = mins.filter((m) => m >= b.lo && m <= b.hi).length;
      const inB = mins.filter((m) => m >= b.bandLo && m <= b.bandHi).length;
      const ratio = mins.filter((m) => m / b.mid >= 0.6 && m / b.mid <= 1.6).length;
      console.log(`    用时（分钟）：中位 ${quantile(mins, 0.5).toFixed(1)}，P10 ${quantile(mins, 0.1).toFixed(1)}，P90 ${quantile(mins, 0.9).toFixed(1)}，最短 ${Math.min(...mins).toFixed(1)}，最长 ${Math.max(...mins).toFixed(1)}；目标中点 ${b.mid}`);
      console.log(`    落在目标 ${b.lo}–${b.hi} 内：${inT}/${runs.length}；±25% 内：${inB}/${runs.length}（${pct(inB / runs.length)}）；用时 / 目标中点在 0.6–1.6 倍之间：${ratio}/${runs.length}（${pct(ratio / runs.length)}）`);
    }
    const dens = phs.filter((x) => x.minutesPerDecision !== null).map((x) => x.minutesPerDecision!);
    if (dens.length > 0) console.log(`    决策密度：平均每 ${(dens.reduce((x, y) => x + y, 0) / dens.length).toFixed(2)} 分钟一个（范围 ${Math.min(...dens).toFixed(2)}–${Math.max(...dens).toFixed(2)}）`);
    const tot = emptyCounts();
    let over = 0;
    const wd: Record<string, number> = {};
    for (const ph of phs) {
      for (const k of BOTTLENECK_KEYS) tot[k] += ph.bottleneckDays[k];
      over += ph.cashOverDays;
      for (const [k, d] of Object.entries(ph.waitDays)) wd[k] = (wd[k] ?? 0) + d;
    }
    const all = Math.max(1, sumDays(tot));
    const types = phs.map((ph) => bottleneckOrder(ph).length);
    console.log(`    瓶颈占时合计：${BOTTLENECK_KEYS.filter((k) => tot[k] > 0).map((k) => `${LABEL[k]} ${pct(tot[k] / all)}`).join('，')}；每个种子出现过的类型数 ${Math.min(...types)}–${Math.max(...types)}`);
    // 瓶颈轮换：每个种子按占时最多的三种的先后（第一次出现）
    const rot: Record<string, number> = {};
    for (const ph of phs) {
      const order = bottleneckOrder(ph).filter((k) => ph.bottleneckDays[k] / Math.max(1, sumDays(ph.bottleneckDays)) >= 0.05);
      const key = order.map((k) => LABEL[k]).join('→') || '—';
      rot[key] = (rot[key] ?? 0) + 1;
    }
    console.log(`    瓶颈轮换（占时 ≥ 5% 的类型按第一次出现排）：${Object.entries(rot).sort((x, y) => y[1] - x[1]).map(([k, c]) => `${k} ×${c}`).join('；')}`);
    console.log(`    资金超支（想花的 > 预算能给的）占阶段内时间：${pct(over / all)}`);
    // 门槛各项达成的时点（相对进入本阶段，年）
    const keys = [...new Set(phs.flatMap((ph) => Object.keys(ph.thresholdDay)))];
    const thText = keys.map((key) => {
      const ys = phs.filter((ph) => ph.thresholdDay[key] !== null && ph.thresholdDay[key] !== undefined).map((ph) => (ph.thresholdDay[key]! - ph.enteredDay) / DAYS_PER_YEAR);
      return `${TH_LABEL[key] ?? key} ${ys.length}/${phs.length}${ys.length > 0 ? `，中位第 ${quantile(ys, 0.5).toFixed(2)} 年` : ''}`;
    }).join('；');
    if (thText) console.log(`    门槛各项第一次达成（进入本阶段后）：${thText}`);
    // “卡住”诊断：没有资源在卡的日子里门槛最常在等什么；没走完的种子停在哪一项
    const WL: Record<string, string> = { ...PHASE_WAIT_LABELS, other: '其他（没有门槛估计）' };
    const waits = Object.entries(wd).sort((x, y) => y[1] - x[1]);
    const stuck = phs.filter((x) => x.minutes === null);
    const top = waits.length > 0 ? `没有资源在卡的日子占 ${pct(waits.reduce((x, y) => x + y[1], 0) / all)}，门槛最常在等「${WL[waits[0][0]] ?? waits[0][0]}」（${pct(waits[0][1] / all)}）` : '每天都有资源在卡';
    const stuckText = stuck.length > 0 ? `；没走完 ${stuck.length} 个：` + stuck.map((ph) => {
      const r = runs.find((x) => x.phases.includes(ph))!;
      const items = thresholdsOf(r.final, p).map((it) => `${TH_LABEL[it.key] ?? it.key} ${pct(Math.min(1, it.value / it.target))}`).join('、');
      return `种子 ${r.seed}（${items}）`;
    }).join('，') : '';
    console.log(`    卡住诊断：${top}${stuckText}`);
  }

  if (toPhase > LATE_PHASE) printLate(runs, toPhase);

  if (check) {
    if (line === 'reference') {
      const fails = pacingGateFailures(runs, toPhase);
      if (fails.length === 0) console.log(`\n节奏闸门（参考世界线）：通过——${phasesRun.map((p) => phaseName(p)).join('、')}每个种子都落在目标 ±25% 内；不变量全程成立`);
      else {
        console.log(`\n节奏闸门（参考世界线）：不通过（${fails.length} 处）`);
        for (const f of fails) console.log(`  ${f}`);
        process.exitCode = 1;
      }
    } else {
      const parts = phasesRun.map((p) => {
        const b = pacingBand(p);
        const ok = runs.filter((r) => { const ph = r.phases.find((x) => x.phase === p); return ph && ph.minutes !== null && ph.minutes / b.mid >= 0.6 && ph.minutes / b.mid <= 1.6; }).length;
        return `${phaseName(p)} ${ok}/${runs.length}（${pct(ok / runs.length)}，目标 80%）`;
      });
      console.log(`\n节奏读数（抽样世界线，不进退出码）：用时 / 目标中点在 0.6–1.6 倍之间 —— ${parts.join('；')}；不变量全程成立`);
      // 总用时判据（设计 15.3；M5 I5b）：跑到结局时进退出码
      if (toPhase > MAX_PHASE) {
        const g = totalMinutesInBand(runs);
        const verdict = g.ok ? '通过' : '不通过';
        console.log(`总用时判据（抽样世界线，进退出码）：${verdict}——开局到结局落在 ${TOTAL_MINUTES_LO}–${TOTAL_MINUTES_HI} 分钟的 ${g.inBand}/${g.n}（${pct(g.share)}），要 ≥ ${pct(TOTAL_MINUTES_MIN_SHARE)}`);
        if (!g.ok) process.exitCode = 1;
      }
    }
  }

  const yr = runs.find((r) => r.seed === yearlySeed) ?? runs[0];
  if (yr && yr.yearly.length > 0) {
    console.log(`\n逐年摘要（种子 ${yr.seed}；年初读数，飞行与主瓶颈是当年的）`);
    console.log('年份  阶段  现金(亿)  经营现金流(亿/年)  地面GW  在轨GW  飞行  能力(次/年)  运力t  Optimus(万/年)  Terafab GW/年  Grok差距  主瓶颈');
    for (const y of yr.yearly) {
      console.log(
        String(Math.round(y.year)).padEnd(6), String(y.phase).padStart(3), (y.cashUsd / 1e8).toFixed(0).padStart(9), (y.ocfPerYearUsd / 1e8).toFixed(0).padStart(14),
        (y.groundW / 1e9).toFixed(2).padStart(9), (y.orbitalW / 1e9).toFixed(2).padStart(7), String(y.flights).padStart(5), y.flightCapPerYear.toFixed(0).padStart(9),
        (y.payloadKg / 1000).toFixed(0).padStart(6), (y.optimusPerYear / 1e4).toFixed(1).padStart(10), (y.terafabWPerYear / 1e9).toFixed(2).padStart(12),
        y.gapOOM.toFixed(2).padStart(10), '  ' + LABEL[y.topBottleneck],
      );
    }
    const f = yr.final;
    console.log(`  结束：${isoGameDate(f.day)}，${phaseName(f.phase.current)}，现金 ${(totalCash(f) / 1e8).toFixed(0)} 亿，地面 ${(f.ground.metrics.effectiveW / 1e9).toFixed(2)} GW，在轨 ${(f.orbital.metrics.effectiveW / 1e9).toFixed(2)} GW，`
      + `发射台 ${f.launch.starship.pads}，产线 ${Math.round(f.orbital.lineCapacityPerYear)} 颗/年，Optimus ${(f.optimus.perYear / 1e4).toFixed(1)} 万台/年`);
  }
  if (yr && yr.p3.length > 0) printMagnitudes(yr);
  if (yr && yr.late.length > 0) printLateMagnitudes(yr);
  if (csvPath) { writeFileSync(csvPath, csv.join('\n') + '\n'); console.log(`\nCSV 写到 ${csvPath}（${csv.length - 1} 行）`); }
  console.log('\n（推演结果是情景分布，不是预测。）');
}

/**
 * 阶段三的量级记录（设计第 11 节；M4-I-b）：入口（进入阶段三那天）、中段（离入口与出口的中点最近的快照）、出口（进入阶段四那天；
 * 没走完时取最后一个快照）。实飞次数按前一个快照到这一个之间的实际飞行折年。
 */
function printMagnitudes(r: PhasesRun): void {
  const xs = r.p3;
  const entry = xs[0], exit = xs[xs.length - 1];
  const midDay = (entry.day + exit.day) / 2;
  let mid = entry;
  for (const x of xs) if (Math.abs(x.day - midDay) < Math.abs(mid.day - midDay)) mid = x;
  const flown = (x: MagSnap): string => {
    const i = xs.indexOf(x);
    if (i <= 0) return '—';
    const p = xs[i - 1];
    return x.day > p.day ? ((x.flightsGame - p.flightsGame) * DAYS_PER_YEAR / (x.day - p.day)).toFixed(0) : '—';
  };
  const done = exit.phase >= 4;
  console.log(`\n阶段三量级（种子 ${r.seed}；入口 ${isoGameDate(entry.day)} → 中段 ${isoGameDate(mid.day)} → ${done ? '出口' : '最后（没走完）'} ${isoGameDate(exit.day)}）`);
  const G = 1e9, T = 1e12;
  const rows: [string, (x: MagSnap) => string][] = [
    ['在轨算力卫星 发电 / 有效 GW，质量 Mt，万颗', (x) => `${(x.orbitalPowerW / G).toFixed(1)} / ${(x.orbitalEffW / G).toFixed(1)}，${(x.orbitalMassKg / 1e9).toFixed(2)}，${(x.orbitalSats / 1e4).toFixed(1)}`],
    ['SPS 发电 TW，售电 GW，在轨 Mt，整流天线 GW，年建造量 TW/年', (x) => `${(x.spsGenW / T).toFixed(2)}，${(x.spsSoldW / G).toFixed(0)}，${(x.spsMassKg / 1e9).toFixed(1)}，${(x.rectennaW / G).toFixed(0)}，${(x.spsRateWPerYear / T).toFixed(2)}`],
    ['太空功率 TW，月球质量份额', (x) => `${(x.spaceW / T).toFixed(2)}，${pct(x.moonShare)}`],
    ['发射 计划 / 发射台 / 机队 次/年，实飞 次/年，发射台，地月货运份额', (x) => `${x.flightRate.toFixed(0)} / ${x.padCap.toFixed(0)} / ${x.fleetCap.toFixed(0)}，${flown(x)}，${x.pads}，${pct(x.lunarCargo)}`],
    ['芯片 供给 / 需求 GW/年', (x) => `${(x.chipSupplyWPerYear / G).toFixed(1)} / ${(x.chipDemandWPerYear / G).toFixed(1)}`],
    ['现金 万亿，经营现金流 / 营收 / 资本开支 万亿/年', (x) => `${(x.cashUsd / 1e12).toFixed(2)}，${(x.ocfUsdPerYear / 1e12).toFixed(2)} / ${(x.revenueUsdPerYear / 1e12).toFixed(2)} / ${(x.capexUsdPerYear / 1e12).toFixed(2)}`],
    ['算力每瓦年收入 美元/(W·年)', (x) => x.computeUsdPerWYear.toFixed(2)],
    ['Optimus 地面 / 月面 万台，年产 万台/年', (x) => `${(x.optimusEarth / 1e4).toFixed(0)} / ${(x.optimusMoon / 1e4).toFixed(1)}，${(x.optimusPerYear / 1e4).toFixed(0)}`],
    ['月面 产线 Mt/年，投射器额定 Mt/年，发电 GW，储能 TWh', (x) => `${(x.plantsKgPerYear / 1e9).toFixed(2)}，${(x.driversKgPerYear / 1e9).toFixed(1)}，${(x.lunarPowerW / G).toFixed(2)}，${(x.storageWh / T).toFixed(2)}`],
    ['月面 掩体覆盖，可用率，物资库存 t，累计投射 Mt', (x) => `${pct(x.shelterCoverage)}，${pct(x.availability)}，${(x.cargoKg / 1e3).toFixed(0)}，${(x.thrownKg / 1e9).toFixed(2)}`],
    ['人手 需求 / 供给 万人年/年', (x) => `${(x.labourDemand / 1e4).toFixed(0)} / ${(x.labourSupply / 1e4).toFixed(0)}`],
  ];
  for (const [label, f] of rows) console.log(`  ${label}：${f(entry)} → ${f(mid)} → ${f(exit)}`);
}

// ============================================================================
// M5 I5a：阶段四至六（逐种子表、总用时分布、量级）
// ============================================================================

/** 抽样线总用时（阶段一至六）的判据区间，分钟（设计 15.3：0.6–1.6 × 260）。 */
export const TOTAL_MINUTES_LO = 156;
export const TOTAL_MINUTES_HI = 416;
/** 抽样线总用时落在区间里的种子要占的份额（设计 15.3；M5 I5b 起进 --to-phase 7 --check 的退出码）。 */
export const TOTAL_MINUTES_MIN_SHARE = 0.8;

/**
 * 总用时判据（设计 15.3；M5 I5b）：到了结局、而且开局到结局的总用时落在 TOTAL_MINUTES_LO–TOTAL_MINUTES_HI 分钟的种子数，
 * 分母是全部种子（到年限还没结局的算不合格）。
 */
export function totalMinutesInBand(runs: readonly PhasesRun[]): { inBand: number; n: number; share: number; ok: boolean } {
  const inBand = runs.filter((r) => r.final.run.ending !== null).map(playedMinutes).filter((t) => t >= TOTAL_MINUTES_LO && t <= TOTAL_MINUTES_HI).length;
  const n = runs.length;
  const share = n > 0 ? inBand / n : 0;
  return { inBand, n, share, ok: n > 0 && share >= TOTAL_MINUTES_MIN_SHARE };
}

/** 阶段 p 的入口快照（进入那天的第一张），没有为 null。 */
function lateEntry(r: PhasesRun, p: number): LateSnap | null {
  return r.late.find((x) => x.phase === p) ?? null;
}

/** 阶段 p 的出口快照：进入下一阶段那天的第一张；最后一个阶段停下时取最后一张（走完与否看 PhaseRun.days）。 */
function lateExit(r: PhasesRun, p: number): LateSnap | null {
  const next = r.late.find((x) => x.phase === p + 1);
  if (next) return next;
  const last = r.late[r.late.length - 1];
  return last && last.phase === p ? last : null;
}

/** 开局到停下（结局或年限）已经玩的现实分钟：走完的阶段取 PhaseRun.minutes，最后没走完的阶段按已经走的日子折算（阶段四起按 paceScale 积分）。 */
export function playedMinutes(r: PhasesRun): number {
  let t = 0;
  for (const ph of r.phases) {
    if (ph.minutes !== null) t += ph.minutes;
    else t += ph.phase >= LATE_PHASE ? (r.lateMinutes[ph.phase] ?? 0) : minutesForDays(r.final.day - ph.enteredDay, ph.phase);
  }
  return t;
}

/** 纯等倍增（'replication'）占这个阶段瓶颈读数日子的份额。 */
function pureWaitShare(ph: PhaseRun): number {
  return ph.bottleneckDays.replication / Math.max(1, sumDays(ph.bottleneckDays));
}

/** M5 DEN 诊断：各阶段按决策种类的个数（每个种子的平均）与决策密度（分钟/个，各种子的平均）。 */
function printKindCounts(runs: readonly PhasesRun[], toPhase: number): void {
  console.log('  决策按种类（每个种子的平均个数；密度 = 阶段分钟 / 决策数，各种子平均）：');
  for (let p = 1; p < toPhase && p <= MAX_PHASE; p++) {
    const phs = runs.map((r) => r.phases.find((x) => x.phase === p)).filter((x): x is PhaseRun => x !== undefined);
    if (phs.length === 0) continue;
    const kinds = new Set<string>();
    for (const ph of phs) for (const k of Object.keys(ph.byKind)) kinds.add(k);
    const parts = [...kinds].sort().map((k) => `${k} ${(phs.reduce((a, ph) => a + (ph.byKind[k] ?? 0), 0) / phs.length).toFixed(1)}`);
    const dens = phs.filter((x) => x.minutesPerDecision !== null).map((x) => x.minutesPerDecision!);
    console.log(`    ${phaseName(p)}：密度 ${dens.length > 0 ? (dens.reduce((a, b) => a + b, 0) / dens.length).toFixed(2) : '—'} 分钟/个；${parts.join('，')}`);
  }
}

/** 阶段四至六的逐种子表与汇总（只在 --to-phase ≥ 5 时打印；只报告，不进退出码）。 */
function printLate(runs: readonly PhasesRun[], toPhase: number): void {
  const ps = [4, 5, 6].filter((p) => p < toPhase);
  console.log(`\n阶段四至六（逐种子；分钟按 paceScale 逐日积分；年 = 游戏年；轮 = 阶段四小行星带、阶段五六水星舰队这个阶段完成的轮数）`);
  console.log(`种子   ${ps.map((p) => `${phaseName(p)} 分钟/年/轮`.padEnd(20)).join('')}事故 ${ps.map((p) => phaseName(p).slice(2)).join('/')}   纯等倍增       结局`);
  const pure: number[] = [];
  const inc: Record<number, number[]> = {};
  for (const r of runs) {
    const cols = ps.map((p) => {
      const ph = r.phases.find((x) => x.phase === p);
      const a = lateEntry(r, p), z = lateExit(r, p);
      const cyc = a && z ? (p === 4 ? z.beltCycles - a.beltCycles : z.mercCycles - a.mercCycles) : null;
      if (a && z) (inc[p] ??= []).push(z.incidents - a.incidents);
      if (!ph) return '—'.padEnd(20);
      const span = ph.days ?? (z && a ? z.day - a.day : 0);
      const min = ph.minutes === null ? '未走完' : ph.minutes.toFixed(1);
      return `${min}/${(span / DAYS_PER_YEAR).toFixed(1)}/${cyc ?? '—'}`.padEnd(20);
    }).join('');
    const incText = ps.map((p) => { const a = lateEntry(r, p), z = lateExit(r, p); return a && z ? String(z.incidents - a.incidents) : '—'; }).join('/');
    const pw = ps.map((p) => { const ph = r.phases.find((x) => x.phase === p); if (!ph) return '—'; pure.push(pureWaitShare(ph)); return pct(pureWaitShare(ph)); }).join('/');
    const e = r.final.run.ending;
    const endText = e !== null ? `${e.kind} ${isoGameDate(e.day)}（${(2027 + e.day / DAYS_PER_YEAR).toFixed(1)}）` : `未到结局（${r.stoppedBy}）`;
    console.log(`${String(r.seed).padEnd(7)}${cols}${incText.padEnd(11)}${pw.padEnd(15)}${endText}`);
  }
  const incSummary = ps.map((p) => { const xs = inc[p] ?? []; return xs.length > 0 ? `${phaseName(p)} 中位 ${quantile(xs, 0.5).toFixed(0)}、最多 ${Math.max(...xs)}` : `${phaseName(p)} —`; }).join('；');
  console.log(`  对齐事故（每个阶段）：${incSummary}`);
  if (pure.length > 0) console.log(`  纯等倍增（已知修正 ≤ 1.05 且没有停摆的日子）占各阶段的份额：中位 ${pct(quantile(pure, 0.5))}，最多 ${pct(Math.max(...pure))}（设计 9.2 的诊断目标 ≤ 50%，只报告）`);
  printKindCounts(runs, toPhase);
  const endings: Record<string, number> = {};
  for (const r of runs) { const k = r.final.run.ending?.kind ?? '无'; endings[k] = (endings[k] ?? 0) + 1; }
  console.log(`  结局：${Object.entries(endings).map(([k, c]) => `${k} ×${c}`).join('，')}`);
  if (toPhase > MAX_PHASE) {
    const ended = runs.filter((r) => r.final.run.ending !== null);
    const totals = ended.map(playedMinutes);
    const capped = runs.filter((r) => r.final.run.ending === null).map(playedMinutes);
    const inBand = totals.filter((t) => t >= TOTAL_MINUTES_LO && t <= TOTAL_MINUTES_HI).length;
    const stats = totals.length > 0 ? `中位 ${quantile(totals, 0.5).toFixed(0)}，P90 ${quantile(totals, 0.9).toFixed(0)}，最短 ${Math.min(...totals).toFixed(0)}，最长 ${Math.max(...totals).toFixed(0)}` : '—';
    const cappedText = capped.length > 0 ? `；没到结局的 ${capped.length} 个到年限时已玩 ${capped.map((t) => t.toFixed(0)).join('、')} 分钟（不算进区间）` : '';
    console.log(`  总用时（开局到结局，任何结局，分钟）：到结局 ${ended.length}/${runs.length}；${stats}；落在 ${TOTAL_MINUTES_LO}–${TOTAL_MINUTES_HI} 分钟：${inBand}/${runs.length}（${pct(inBand / runs.length)}，设计 15.3 的抽样线判据 ≥ ${pct(TOTAL_MINUTES_MIN_SHARE)}；抽样线 --check 时进退出码）${cappedText}`);
  }
}

/** 阶段四至六的量级（M5 I5a；设计 15.2 的入口、中段、出口）：中段取离入口与出口中点最近的快照。 */
function printLateMagnitudes(r: PhasesRun): void {
  const yr = (x: LateSnap): string => `${isoGameDate(x.day)}（${(2027 + x.day / DAYS_PER_YEAR).toFixed(1)}）`;
  const e = (x: number): string => (x > 0 ? x.toExponential(2) : '0');
  const spec: Record<number, { dates: string; rows: [string, (x: LateSnap) => string, string][] }> = {
    4: {
      dates: '2043.7 → ~2048 → ~2052.3',
      rows: [
        ['太空功率 W（门槛 1e16）', (x) => e(x.spacePowerW), '1.0e13 → ~1e13 → 1.0e16'],
        ['小行星带舰队 kg，轮', (x) => `${e(x.beltKg)}，${x.beltCycles}`, '种子 1e10 发出 → ~1e11 → ~2e12'],
        ['薄膜 内侧 + 在途 / 就地 kg', (x) => `${e(x.filmInnerKg + x.filmTransitKg)} / ${e(x.filmLocalKg)}`, '— → 就地 ~2e11 → 内侧 2.9e13 + 就地 ~4e12'],
        ['累计种子 / 配套 kg，芯片厂', (x) => `${e(x.seedsKg)} / ${e(x.vitaminsKg)}，${x.fabDone ? '建成' : '未建成'}`, '1e10 → 配套 ~1.9e8、在建 → 自给'],
      ],
    },
    5: {
      dates: '2052.3 → ~2060 → ~2067.4',
      rows: [
        ['截获 W（门槛 3.8e25），截获份额', (x) => `${e(x.capturedW)}，${(x.coverage * 100).toFixed(2)}%`, '~4e16 → ~1e21 → 3.8e25、9.9%'],
        ['水星舰队 + 在途种子 kg，轮', (x) => `${e(x.mercKg)} + ${e(x.mercSeedsKg)}，${x.mercCycles}`, '种子 1e12–1e13 → — → 2.9e20'],
        ['采集面 kg，水星已采', (x) => `${e(x.collectorKg)}，${(x.minedShare * 100).toFixed(2)}%`, '— → — → 4.2e21、1.3%'],
      ],
    },
    6: {
      dates: '2067.4 → ~2071 → ~2073.9',
      rows: [
        ['水星舰队 kg，水星已采', (x) => `${e(x.mercKg)}，${(x.minedShare * 100).toFixed(1)}%`, '2.9e20 → ~1e22、~15% → 已采 ~80%'],
        ['计算层 kg，第 1 层 K', (x) => `${e(x.layersKg)}，${x.layerTempK > 0 ? x.layerTempK.toFixed(0) : '—'}`, '— → — → 1.5e23、400 K'],
        ['经过计算层的功率 W（终局 1e26）', (x) => e(x.computeW), '— → — → 1e26'],
      ],
    },
  };
  console.log(`\n阶段四至六量级（种子 ${r.seed}；括号里是设计 15.2 的参考线：入口 → 中段 → 出口）`);
  for (const p of [4, 5, 6]) {
    const a = lateEntry(r, p), z = lateExit(r, p);
    if (!a || !z) continue;
    const midDay = (a.day + z.day) / 2;
    let m = a;
    for (const x of r.late) if (x.phase === p && Math.abs(x.day - midDay) < Math.abs(m.day - midDay)) m = x;
    const ph = r.phases.find((x) => x.phase === p);
    const done = ph !== undefined && ph.days !== null;
    console.log(`  【${phaseName(p)}】${yr(a)} → ${yr(m)} → ${done ? '' : '（没走完）'}${yr(z)}（设计 ${spec[p].dates}）；paceScale ${a.paceScale.toFixed(2)} → ${z.paceScale.toFixed(2)}`);
    for (const [label, f, ref] of spec[p].rows) console.log(`    ${label}：${f(a)} → ${f(m)} → ${f(z)}（${ref}）`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
