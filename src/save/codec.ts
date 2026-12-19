// codec.ts — 存档的序列化、反序列化与迁移。纯函数，没有 DOM，可在 Node 里测试。
//
// 存档 = 信封 { format, schema, state }，JSON。导出字符串 = 存档 JSON 的 UTF-8 再 base64（便于复制粘贴）。
// 读档时若 schema 比当前旧，按 MIGRATIONS 逐版升级；比当前新则拒绝（新版本的存档旧代码读不了）。
// 改动 GameState 形状时：state.ts 的 SCHEMA_VERSION 加一，并在 MIGRATIONS 里加一条“从 n 到 n+1”的迁移；同时检查上一条迁移
// 有没有调当前代码的 initX 或键表，有的话先把它冻结成写死的第 n 版形状（3 → 4 在 M4 地基冻结，见下；4 → 5 的随机流键表在 M4-M 冻结）。

import { SCHEMA_VERSION, type GameState, type InitContext, type WorldReading } from '../sim/state';
import { deriveStreamSeed, STREAM_IDS } from '../sim/random';
import {
  COMMIT_MATERIAL_COST_USD, LUNAR_CARGO_FLIGHTS_PER_DELIVERY, OPTIMUS_CAPACITY_PER_YEAR, PROJECTS_AT_START, PROJECT_TEMPLATES, TERAFAB_TESLA_SHARE,
  TERAFAB_YIELD_START, type ProjectTemplateId,
} from '../data/balance';
import { patchWorldParamsV14, patchWorldParamsV15, Y0_USD, type WorldParams } from '../data/priors';
import { START } from '../data/start2027';
import { techCacheFor } from '../sim/tech';
import { observeWorld, type WorldState } from '../sim/world';
import { WORLD_C0_FLOPS } from '../sim/tick';
import { padFaaCap } from '../sim/launch';
import { initOptimus, optimusUnitCostUsd, seedBuiltByYear, START_LINE_ID } from '../sim/optimus';
import { initLunar } from '../sim/lunar';
import { initDepot, initGrowth, initMassDay, shellDoseRadPerYear } from '../sim/orbital';
import { initSps } from '../sim/sps';
import { PHASE_ONE_MODULE_ID } from '../sim/chips';
import { initReplication } from '../sim/replication';
import { initBelt } from '../sim/belt';
import { initSwarm } from '../sim/swarm';
import { initBrain } from '../sim/brain';
import { initRun } from '../sim/meta';
import { emptyExposureWeeks } from '../sim/oversight';
import { reconstructPublicWeeks } from '../sim/selectors';
import { frontierFlopsPerWattFromEff } from '../forecast/calibrate';
import type { RngStreams } from '../sim/random';

export const SAVE_FORMAT = 'worldlines-save';
/** 旧名（Elon Musk Simulator）时期写出的存档格式串；只接受读取，不再写出。 */
const LEGACY_SAVE_FORMAT = 'ems-save';

export interface SaveEnvelope {
  format: typeof SAVE_FORMAT;
  schema: number;
  state: unknown;
}

/** 从版本 n 升到 n+1 的迁移：输入旧状态（纯 JSON），返回新状态。 */
export type Migration = (old: Record<string, unknown>) => Record<string, unknown>;

type Json = Record<string, unknown>;

/**
 * 第 1 版 → 第 2 版（M2 修复包 F）：
 * - rng：补新增的随机流（merger、release、lease、grokBonus、eta），种子照常由主种子和流名派生。
 * - 项目：补 paidUsd（游戏内实付；开局在建的项目扣掉开局前的那部分）、paidTeslaUsd（Terafab 按出资比例）、
 *   etaSeed（由主种子和项目 id 派生）、slipClass（模板类别；可重复模板在同类完工之后立项的按 routine）；
 *   承诺补 slack = 1、materiality = min(1, 计划花费 / COMMIT_MATERIAL_COST_USD)。
 * - 地面：补 sparePendingSelfPowerW = 0。
 */
function migrate1to2(o: Json): Json {
  const seed = (o.seed as number) | 0;
  const rng = { ...(o.rng as Json) };
  for (const id of STREAM_IDS) if (typeof rng[id] !== 'number') rng[id] = deriveStreamSeed(seed, id);
  const projects = o.projects as Json;
  const list = (projects.list as Json[]).map((p) => ({ ...p }));
  for (const p of list) {
    const t = p.template as ProjectTemplateId;
    const startDay = p.startDay as number, cost = p.costUsd as number, spent = p.spentUsd as number;
    // 开局在建的项目按 PROJECTS_AT_START 的顺序编号 p1、p2……，开局前已花 = progress × 计划花费。
    const idx = Number(String(p.id).slice(1)) - 1;
    const at = startDay < 0 ? PROJECTS_AT_START[idx] : undefined;
    const preStart = at !== undefined && at.template === t ? at.progress * cost : 0;
    const paid = Math.max(0, spent - preStart);
    p.paidUsd = paid;
    p.paidTeslaUsd = t === 'terafab' ? paid * TERAFAB_TESLA_SHARE : 0;
    p.etaSeed = deriveStreamSeed(seed, `eta:${p.id as string}`);
    const tb = PROJECT_TEMPLATES[t];
    const routine = tb.repeatable && list.some((q) => q !== p && q.template === t && q.status === 'done' && (q.doneDay as number) <= startDay);
    p.slipClass = routine ? 'routine' : tb.slip;
    if (p.commitment !== null && typeof p.commitment === 'object') {
      p.commitment = { ...(p.commitment as Json), slack: 1, materiality: Math.min(1, cost / COMMIT_MATERIAL_COST_USD) };
    }
  }
  return {
    ...o,
    rng,
    projects: { ...projects, list },
    ground: { ...(o.ground as Json), sparePendingSelfPowerW: 0 },
  };
}

/**
 * 第 2 版 → 第 3 版（M2 验收）：
 * - 发射：补 starship.reliabilityFlights = 0（“彻底整改”换来的等效飞行经验）。第 2 版的“整改”是之后几次飞行的
 *   失败概率减半（riskMult < 1），新版本没有这个机制，清掉；“加快复飞”的倍数（> 1）照旧。
 */
function migrate2to3(o: Json): Json {
  const launch = o.launch as Json;
  const st = { ...(launch.starship as Json), reliabilityFlights: 0 } as Json;
  if (typeof st.riskMult === 'number' && st.riskMult < 1) { st.riskMult = 1; st.riskFlightsLeft = 0; }
  return { ...o, launch: { ...launch, starship: st } };
}

// ---- 第 4 版的形状（冻结）---------------------------------------------------------------------------------------
// M4 地基把 3 → 4 迁移冻结：它只产出这里写死的第 4 版形状，不再调当前代码的 initX、也不读当前的键表，所以以后 GameState
// 再怎么改，第 3 版存档都先变成严格的第 4 版，再依次交给 4 → 5 及以后的迁移（不冻结的话，旧档会被迁成新版本的形状、
// 再被后面的迁移处理一遍）。下面的内容就是第 4 版（M3 收尾时）各 initX 的返回值与键表；改它们等于改第 4 版的定义，不要动。

/** 第 4 版的随机流（种子由名字派生，顺序无关）。 */
const V4_STREAM_IDS = ['world', 'projects', 'launch', 'grid', 'signals', 'events', 'market', 'merger', 'release', 'lease', 'grokBonus', 'eta', 'tech', 'oversight'] as const;
/** 第 4 版科技切片的效果键（初值 1）、加成键（初值 0）、解锁标志（初值 false）。 */
const V4_TECH_EFFECT_KEYS = [
  'padTurnaround', 'flightCost', 'launchFailure', 'satPanelWPerKg', 'satRadiatorKgPerM2', 'satComputeWPerKg', 'satBusCost',
  'gridQueue', 'selfPowerRate', 'chipEfficiency', 'starlinkCapacity', 'grokDiffusion', 'signalNoise', 'alignmentRiskRate', 'safetyResearch',
] as const;
const V4_TECH_BONUS_KEYS = ['oversightSlots'] as const;
const V4_TECH_FLAGS = ['dispatcher', 'autoResearch', 'neuralinkL2', 'neuralinkL3', 'neuralinkL4'] as const;
/** 第 4 版里由项目承载的科技节点（节点表里的顺序，前置在前）。 */
const V4_PROJECT_TECH_NODES: readonly { id: string; template: string; prereqs: readonly string[] }[] = [
  { id: 'shipReflight', template: 'starshipReflight', prereqs: [] },
  { id: 'orbitalRefuelNode', template: 'orbitalRefueling', prereqs: ['shipReflight'] },
];
/** 第 4 版的六个市场（顺序同 priors.CATS）。 */
const V4_MARKET_KEYS = ['remoteRoutine', 'remoteLongHorizon', 'inPersonRelational', 'licensedAccountable', 'physStructured', 'physUnstructured'] as const;
/** 第 4 版的五个业务域。 */
const V4_DELEGATION_DOMAINS = ['launchOps', 'production', 'computeAlloc', 'buildout', 'autoResearch'] as const;

function v4Tech(): Json {
  const effects: Json = {}, bonuses: Json = {}, flags: Json = {};
  for (const k of V4_TECH_EFFECT_KEYS) effects[k] = 1;
  for (const k of V4_TECH_BONUS_KEYS) bonuses[k] = 0;
  for (const k of V4_TECH_FLAGS) flags[k] = false;
  return { queue: [], progress: {}, done: [], doneDay: {}, laborPersonYearsPerYear: 0, speedPerYear: 0, effects, bonuses, flags };
}

function v4Markets(): Json {
  const cats = V4_MARKET_KEYS.map((key) => ({ key, capPerYear: 0, playerShare: 0, serveFlops: 0, demandPerYear: 0, revenuePerYear: 0 }));
  return { cats, totalRevenuePerYear: 0, totalDemandPerYear: 0, serveCapacityPerYear: 0 };
}

function v4Oversight(): Json {
  const delegations: Json = {};
  for (const d of V4_DELEGATION_DOMAINS) delegations[d] = { autonomy: 0, sinceDay: null, lastRunDay: null };
  return {
    delegations,
    governanceUsdPerYear: 0, governanceFundedPerYear: 0, safetyUsdPerYear: 0, safetyFundedPerYear: 0,
    researchThrottle: 1,
    capacitySlots: 0, usedSlots: 0, unsupervisedSlots: 0,
    risk: 0, peakRisk: 0, maxUnsupervisedShare: 0, incidentArmed: true, incidents: 0,
    lostControl: false, lostControlDay: null,
  };
}

function v4Signals(): Json {
  return { readings: [], prevTrue: null, questions: [], nextQuestionId: 1 };
}

/**
 * 第 3 版 → 第 4 版（M3 地基；M4 地基冻结成只产出第 4 版的形状，见上）：
 * - rng：补第 4 版新增的随机流（tech、oversight），种子照常由主种子和流名派生；已有的流不动。
 * - 新切片 markets、tech、oversight、signals：第 4 版的初值（与存档时刻无关；需要按日期初始化的量用“第一次步进时初始化”
 *   的写法，例如 events.nextBoardDay = -1）。
 * - grok.tree（M2 的占位，从没用过）删掉；科技树在 tech 切片。
 * - world.reading 补 M3 的五个读数（世界产出、增速、机器人存量与产量、太空功率）：用存档里的世界层状态和当前的在轨算力、
 *   Grok 能力重算一次 observeWorld，只取这五个量，原有字段不动。机器人存量与产量是“本周更新后”的值，与下一次世界层步进后
 *   的读数可能差一点（最多 7 天），下一次世界层步进后精确。
 * - 由项目承载的科技节点（飞船复飞、在轨加注）：存档里承载项目早已完工的，按项目的完工日登记为已完成（与没存过档、
 *   当天由 stepTech 登记的结果相同）；不登记的话迁移后第一天才补上，完成日期会写成迁移那天。这两个节点没有效果、不解锁标志，
 *   所以科技的效果缓存不用重算。
 */
function migrate3to4(o: Json): Json {
  const seed = (o.seed as number) | 0;
  const rng = { ...(o.rng as Json) };
  for (const id of V4_STREAM_IDS) if (typeof rng[id] !== 'number') rng[id] = deriveStreamSeed(seed, id);
  const world = o.world as Json;
  const params = world.params as WorldParams;
  const ws = world.state as WorldState;
  const orbitalFlops = ((o.orbital as Json).metrics as Json).flops as number;
  const grokG = (o.grok as Json).G as number;
  const obs = observeWorld(ws, params, { extraComputeRel: orbitalFlops / WORLD_C0_FLOPS, frontierG: grokG });
  const reading: Json = {
    ...(world.reading as Json),
    gwpUsdPerYear: Y0_USD * Math.exp(obs.lnY), gwpGrowthPerYear: obs.gwpGrowth,
    robotStock: obs.nRob, robotProductionPerYear: obs.robotProduction, spacePowerW: obs.spacePowerW,
  };
  const { tree: _tree, ...grok } = o.grok as Json;
  // 事件切片在第 4 版加了监管裁决的三个量（实现包 E）
  const events = { ...(o.events as Json), regShiftYears: 0, regBonus: 0, govSeenT: null };
  const tech = v4Tech();
  const done = tech.done as string[], doneDay = tech.doneDay as Record<string, number>;
  const plist = (o.projects as Json).list as Json[];
  for (const n of V4_PROJECT_TECH_NODES) {
    if (!n.prereqs.every((p) => done.includes(p))) continue;
    let day = Infinity;
    for (const p of plist) if (p.template === n.template && p.status === 'done' && typeof p.doneDay === 'number' && p.doneDay < day) day = p.doneDay;
    if (day === Infinity) continue;
    done.push(n.id);
    doneDay[n.id] = day;
  }
  return {
    ...o,
    rng,
    world: { ...world, reading },
    grok,
    events,
    markets: v4Markets(),
    tech,
    oversight: v4Oversight(),
    signals: v4Signals(),
  };
}

/**
 * 第 4 版 → 第 5 版（M4 地基；M4 设计第 3、13 节）。阶段一的新机制都是中性默认值，迁移后接着跑，旧字段与没存过档的那一局逐位相同。
 * - rng：补新增的随机流（orbit、optimus、lunar），种子由主种子和流名派生；已有的流不动。
 * - 新切片 optimus（M4-C 把 Optimus 从 companies 搬了过来）：initOptimus 的初值，再按存档里的 companies.optimus 补：
 *   开局产线 ol0 = { 满产 OPTIMUS_CAPACITY_PER_YEAR、当前年产 = 存档的年产、产能没付过钱 }（与新开局同一形状，接着按 M3 的扩产规则爬），
 *   存量全部算在自家工厂，cumBuilt = 存量，年龄环按匀速生产摊进各年（optimus.seedBuiltByYear），目标取 companies.targets.optimusPerYear。
 *   搬完删掉 companies.optimus 和 targets.optimusPerYear（Optimus 只在 optimus 切片推进），迁移后接着跑与没存过档的那一局逐位相同。
 * - 新切片 lunar：initLunar 的初值（全零）。
 * - 既有切片的新字段，取阶段一行为不变的值：
 *   orbital.design.shell = 'sso'、sizeClass = 'ai1'；在轨批次 source = 'earth'、shell = 'sso'、cumDoseRad = 0；批次与待发射清单的
 *   规格补 radiatorTempK = START 的 AI1 板温、linkBps = 0、radiationRadPerYear = sso 的年剂量、shell = 'sso'、spaceGradeShare = 0
 *   （与 satSpec 在阶段一给的值相同，同结构照样合并）；shells.sso.sats = 在轨颗数，其余为 0；kessler 不在进行（shell = null）；
 *   metrics 的 backhaulBps、sellableFlops 为 0，specificPowerWPerKg = 有效功率 / 在轨质量（与 summarizeOrbital 同式），出力系数 1；
 *   M4-A 的新字段取初值：cumRemovedMoonKg = 0、held = []、stagedSpaceChipW = 0、stormSafeUntilDay = -1。
 *   M4-K：规格补 earthKg = massKg、kit = false（地球整星）；depot（物料仓）、growth（不变量 I-6 的参照）取 initDepot / initGrowth 的初值。
 *   M4-L：sps（太阳能发电卫星）、massDay（moonMassShare 窗口的当天记录）取 initSps / initMassDay 的初值；depot 的 wantKg 在 initDepot 里；
 *   规格的 sps 字段可选（没有 = 不是 SPS），不用补。
 *   chips.modules：Terafab 一期已投产的记成第 0 号模块 tf0（片/月记 0；M4-B 起带 rampProgress / boosted / asked，新开局投产时 chips.syncPhaseOneModule 写成同样的形状），否则为空；chips.grade：库存全部算标准级。
 *   compute.backhaulLimited = false、soldFlops = 0。launch：载荷补 lunarCargo = 0（当天与累计），padAnnualCap 按发射台数取 FAA 上限，
 *   payloadClassKg = { 存档里的单次运力, 0 }，cislunarMultiplier = LUNAR_CARGO_FLIGHTS_PER_DELIVERY。
 *   companies.boring.lunarTunnelMPerWeek = 0；oversight.jobsToGrok = { 0, -1 }；markets.phys 两类全为 0。
 * - tech（M4-G 改）：补 preResearched = []（预研完成、还没生效的节点）、levels = {}（可重复节点的级数）；效果、加成、标志的缓存
 *   按当前节点表从 done 重算（sim/tech.techCacheFor，与新开局同一份代码；M4-G 改了一些节点的效果，旧缓存会过时。阶段一节点
 *   新加的效果——factoryDuty、cybercabMass、dexterousHand——在阶段一没有读点，所以阶段一照样逐位相同）。
 * 注意：和 M3 的 3 → 4 一样，这里调的是当前代码的 initOptimus / initLunar / initDepot / initGrowth / initSps / initMassDay、techCacheFor
 * 和当前的键表。M4-M 升到第 6 版时只改了 markets 切片和随机流：随机流的键表在这里冻结成第 5 版的 V5_STREAM_IDS（第 6 版的 marketShock
 * 由 5 → 6 补）；上面这些 initX 第 6 版没有改，照旧调当前代码——以后谁改了它们的形状，要先把这里对应的部分写死成第 5 版的值。
 */
function migrate4to5(o: Json): Json {
  const seed = (o.seed as number) | 0;
  const rng = { ...(o.rng as Json) };
  for (const id of V5_STREAM_IDS) if (typeof rng[id] !== 'number') rng[id] = deriveStreamSeed(seed, id);
  const world = o.world as Json;
  const ctx: InitContext = { rng: rng as unknown as RngStreams, params: world.params as WorldParams, reading: world.reading as WorldReading };

  // ---- 新切片（M4-C：Optimus 从 companies 搬进 optimus 切片，搬完删掉 companies.optimus 与 targets.optimusPerYear）
  const companies = o.companies as Json;
  const co = companies.optimus as Json | undefined;
  const targets: Json = { ...(companies.targets as Json) };
  const target = targets.optimusPerYear;
  delete targets.optimusPerYear;
  const companiesV5: Json = { ...companies, boring: { ...(companies.boring as Json), lunarTunnelMPerWeek: 0 }, targets };
  delete companiesV5.optimus;
  const optimus = initOptimus(ctx);
  if (co !== undefined && co !== null) {
    const perYear = co.perYear as number, stock = co.stock as number;
    optimus.lines = [{ id: START_LINE_ID, capacityPerYear: OPTIMUS_CAPACITY_PER_YEAR, onlineDay: 0, perYear, prepaid: false }];
    optimus.perYear = perYear;
    optimus.targetPerYear = typeof target === 'number' ? target : null;
    optimus.stock = { factory: stock, external: 0, lunar: 0, idle: 0 };
    optimus.cumBuilt = stock;
    optimus.cumRetired = 0;
    optimus.builtByYear = seedBuiltByYear(o.day as number, stock);
    optimus.unitCostUsd = optimusUnitCostUsd(stock);
  } else if (o.optimus !== undefined && o.optimus !== null) {
    // 真实的第 4 版存档都有 companies.optimus。没有它的只会是测试从当前状态降级造的旧存档：那里已经带着新形状的 optimus 切片，照用。
    Object.assign(optimus, o.optimus as Json);
  }
  const lunar = initLunar(ctx);

  // ---- 在轨（M4-A：规格补壳层、空间级份额和 sso 的年剂量；比功率读数按存档时的 metrics 算；新状态取初值）
  const orbital = o.orbital as Json;
  const om = orbital.metrics as Json;
  const tempK = START.engineering.radiatorTempAi1.value;
  const doseSso = shellDoseRadPerYear('sso'); // = satSpec 在 sso、没有加固时给的年剂量
  // M4-K：第 4 版的卫星都是地球整星，earthKg = massKg、kit = false（与 satSpec 给的值相同）
  const specV5 = (sp: unknown): Json => ({
    ...(sp as Json), radiatorTempK: tempK, linkBps: 0, radiationRadPerYear: doseSso, shell: 'sso', spaceGradeShare: 0,
    earthKg: (sp as Json).massKg as number, kit: false,
  });
  const omMassKg = om.massKg as number, omEffW = om.effectiveW as number;
  const orbitalV5: Json = {
    ...orbital,
    design: { ...(orbital.design as Json), shell: 'sso', sizeClass: 'ai1' },
    manifest: (orbital.manifest as Json[]).map((m) => ({ ...m, spec: specV5(m.spec) })),
    cohorts: (orbital.cohorts as Json[]).map((c) => ({ ...c, spec: specV5(c.spec), source: 'earth', shell: 'sso', cumDoseRad: 0 })),
    metrics: {
      ...om, backhaulBps: 0, sellableFlops: 0, specificPowerWPerKg: omMassKg > 0 ? omEffW / omMassKg : 0, availability: 1,
    },
    shells: { sso: { sats: om.satellites as number, debrisIndex: 0 }, dawnDusk: { sats: 0, debrisIndex: 0 } },
    kessler: { cascadeActive: false, untilDay: -1, lossRatePerYear: 0, shell: null },
    cumRemovedMoonKg: 0,
    held: [],
    stagedSpaceChipW: 0,
    stormSafeUntilDay: -1,
    // M4-K：物料仓与 I-6 的参照取初值（阶段一里一直是初值）
    depot: initDepot(),
    growth: initGrowth(),
    // M4-L：SPS 与 moonMassShare 窗口的当天记录取初值（阶段三之前一直是初值）
    sps: initSps(),
    massDay: initMassDay(),
  };

  // ---- 芯片
  const chips = o.chips as Json;
  const tf = chips.terafab as Json;
  const modules = tf.built === true
    ? [{
      id: PHASE_ONE_MODULE_ID, wafersPerMonth: 0, capacityWPerYear: tf.capacityWPerYear, onlineDay: typeof tf.onlineDay === 'number' ? tf.onlineDay : 0, yieldFactor: tf.yieldFactor,
      // M4-B：一期镜像的爬坡进度由良率反推（chips.syncPhaseOneModule 同式）；一期不开 'terafabYield' 决策（asked = true）。
      rampProgress: ((tf.yieldFactor as number) - TERAFAB_YIELD_START) / (1 - TERAFAB_YIELD_START), boosted: false, asked: true,
    }]
    : [];

  // ---- 发射
  const launch = o.launch as Json;
  const st = launch.starship as Json;
  const padAnnualCap: number[] = [];
  for (let i = 0; i < (st.pads as number); i++) padAnnualCap.push(padFaaCap(i));
  const withLunar = (p: unknown): Json => ({ ...(p as Json), lunarCargo: 0 });
  const today = launch.today as Json, cum = launch.cum as Json;
  const launchV5: Json = {
    ...launch,
    starship: { ...st, padAnnualCap },
    manifest: { ...(launch.manifest as Json), lunarCargo: 0 },
    today: { ...today, deliveredKg: withLunar(today.deliveredKg), lostKg: withLunar(today.lostKg) },
    cum: { ...cum, deliveredKg: withLunar(cum.deliveredKg), lostKg: withLunar(cum.lostKg) },
    payloadClassKg: { orbitalCompute: st.payloadKg as number, lunarCargo: 0 },
    cislunarMultiplier: LUNAR_CARGO_FLIGHTS_PER_DELIVERY,
  };

  // ---- 科技：补 M4-G 的两个字段（第 4 版没有预研、没有可重复节点），缓存按当前节点表从 done 重算（键与新开局相同：全部当前键）
  const tech = o.tech as Json;
  const levels: Record<string, number> = {};
  const { effects, bonuses, flags } = techCacheFor(tech.done as string[], levels);

  const zeroPhys = (): Json => ({ capUsdPerYear: 0, salesUsdPerYear: 0, revenueUsdPerYear: 0 });
  return {
    ...o,
    rng,
    companies: companiesV5,
    launch: launchV5,
    chips: { ...chips, modules, grade: { standard: chips.inventoryW as number, space: 0 } },
    orbital: orbitalV5,
    compute: { ...(o.compute as Json), backhaulLimited: false, soldFlops: 0 },
    markets: { ...(o.markets as Json), phys: { physStructured: zeroPhys(), physUnstructured: zeroPhys() } },
    tech: { ...tech, effects, bonuses, flags, preResearched: [], levels },
    oversight: { ...(o.oversight as Json), jobsToGrok: { share: 0, appliedDay: -1 } },
    optimus,
    lunar,
  };
}

/** 第 5 版的随机流（冻结；种子由名字派生，顺序无关）。 */
const V5_STREAM_IDS = [...V4_STREAM_IDS, 'orbit', 'optimus', 'lunar'] as const;

/** 第 6 版的季度市场快照更新间隔，天（= 一个季度；冻结在迁移里，以后改 balance 不影响第 6 版的迁移结果）。 */
const V6_SNAPSHOT_INTERVAL_DAYS = 91;
/** 第 6 版的冲击状态个数（六类 × 2 + 7，见 markets.MARKET_SHOCK_COUNT）。 */
const V6_SHOCK_COUNT = 19;
/** 6 → 7 给旧世界线补的 σ_R：先验 v1.2 及以前研究投入是柯布-道格拉斯，替代弹性固定为 1（world.researchCesRho 按原式算，逐位不变）。 */
const V7_LEGACY_SIG_R = 1;

/**
 * 第 5 版 → 第 6 版（M4-M，调度方 R-21：世界层读数的信息边界）：
 * - rng：补随机流 marketShock（种子由主种子和流名派生；已有的流不动）。
 * - markets：补季度市场快照 snapshot、冲击 shock 与冲击的方差 shockVar（markets.ts 文件头【季度市场快照】）。按任务书：快照取迁移时的
 *   真值（world.reading 原样，不加冲击），冲击全为 0（方差也为 0）；下次更新日 = 存档那天所在季度的最后一天（同 markets.snapshotDueDay），
 *   那天起照常按 AR(1) 加冲击，冲击从 0 起，头几个季度长到平稳方差。所以旧存档迁移后到下次更新之前，市场与前沿读数和旧版本一样精确（一次性的）。
 *   不调 initMarkets（它要抽随机数），形状写死在这里（第 6 版冻结）。
 */
function migrate5to6(o: Json): Json {
  const seed = (o.seed as number) | 0;
  const rng = { ...(o.rng as Json) };
  if (typeof rng.marketShock !== 'number') rng.marketShock = deriveStreamSeed(seed, 'marketShock');
  const rd = (o.world as Json).reading as WorldReading;
  const day = o.day as number;
  const snapshot: Json = {
    asOfDay: day, nextDay: day - (day % V6_SNAPSHOT_INTERVAL_DAYS) + V6_SNAPSHOT_INTERVAL_DAYS - 1,
    G: rd.G, dGdtPerYear: rd.dGdtPerYear, hardwareOOM: rd.hardwareOOM, softwareOOM: rd.softwareOOM, gwpUsdPerYear: rd.gwpUsdPerYear,
    aHat: rd.aHat.slice(), capTarget: rd.capTarget.slice(), aiPowerGW: rd.aiPowerGW, powerCapBinds: rd.powerCapBinds,
  };
  const shock: number[] = [], shockVar: number[] = [];
  for (let i = 0; i < V6_SHOCK_COUNT; i++) { shock.push(0); shockVar.push(0); }
  return { ...o, rng, markets: { ...(o.markets as Json), snapshot, shock, shockVar } };
}

/**
 * 第 6 版 → 第 7 版（M5 地基 F5；设计第 19 节，按 D5b 与调度方 Q-16 修正）。5 → 6 冻结，不再改。
 * - 新切片 replication、belt、swarm、brain、run：取当前代码的初值（initX 只用常数与开局输入，不读世界线参数也不抽随机数）。
 *   replication.paceScale 是先验中位换算的值（设计 15.4，≈ 1.08；第 19 节草稿写的 1 与 15.4 冲突，按 15.4），post 为 null。
 *   run：id = null、第 1 局、空 loadout（旧存档没有跨局输入）。新切片插在 lunar 之后，键的顺序与新开局相同。
 * - oversight：补 D5b 3.2.1 的字段（初值照表：exposureWeeks 52 个 0，worstYearShare 0，brinkArmed true，stallUntilDay {}……）、
 *   delegations.deepSpace = { autonomy 0 }。
 * - rng：补随机流 replication（种子由主种子和流名派生；已有的流不动）。
 * - tech：效果、加成、标志的缓存按当前节点表从 done 与 levels 重算（新键齐全；地基第二步挪了节点、加了标志）。
 * - signals.questions[i].kind：不写，缺省读作 'milestone'（signals.questionKind）。events.announced 里旧的 'ms:K1'、'ms:K2' 保留。
 * - world.params：补先验 v1.3 的 sigR = 1（研究投入里人力与实验算力的替代弹性；旧存档的世界线是在 v1.2 下抽的，那一版固定为 1，
 *   即柯布-道格拉斯），迁移后世界层接着跑与没存过档的那一局逐位相同。玩家这一侧的研究用公开参数（先验中位 σ_R = 0.8），照当前版本算。
 * - （P5，调度方 Q-15）rng：补随机流 signalsFpw（每瓦算力读数的噪声）。events：补 publicWeeks（公开事件宣布时的世界层周数），
 *   由 selectors.reconstructPublicWeeks 从世界层的状态还原（与宣布时登记的值相同）。signals：补 exoPending = ''（外部输入时间线
 *   从读档起记；读档之前的读数没有 exo，信号面板按纯世界线推那几周并在结果里标明 exoMissingWeeks）。旧读数没有每瓦算力，面板跳过。
 *   signals.fpwPublic（W-22，公开的世界每瓦算力）一律置为存档当时的真值 H100 × 10^eff：旧版本的建造页逐日显示过它，不多泄露，
 *   也免得芯片能效一下退回 H100（3 → 4 迁移调的是当前的 initSignals，那里给的 H100 起点值在这里覆盖掉）。之后按读数的累计最大值走。
 * - （世界模型 v1.4）world.params：补 AR 门槛的斜率 v 与 AL4+ 口径映射 λ_AL（priors.patchWorldParamsV14）。存档里的 G_AR 等派生门槛原样保留，
 *   世界线不跳变；v 由 G_AR 反推（v = (logit 0.997 − logit a_R0)/(G_AR/stall)，封底时取恰好封底的值），λ_AL 取先验中位（游戏不读它）。
 * - （世界模型 v1.5）world.params：补认知类部署的自发采用占比 θ = 1（priors.patchWorldParamsV15）：Bass 形在 θ = 1 时就是 v1.4 的一阶追赶，
 *   旧存档的世界线照原样接着跑；v 不换成新先验（已经抽过）。
 * - （世界模型 v1.6）不用补：范式轴的参数（parC、parInitA、parInitT、parSched）全部可缺，缺省就是没有范式轴（v1.5.1 的行为）；
 *   游戏本来就不开范式轴，新旧存档的世界线都不带这些键。
 * 注意：M5 期间不发布，后面的包（一波、P5）要加的存档字段直接加进这个迁移（Q-15）；这里调的是当前代码的 initX——M5 发布之后
 * 谁再改这些 initX 的形状，要先把这里写死成第 7 版的值。
 */
function migrate6to7(o: Json): Json {
  const seed = (o.seed as number) | 0;
  const rng = { ...(o.rng as Json) };
  if (typeof rng.replication !== 'number') rng.replication = deriveStreamSeed(seed, 'replication');
  if (typeof rng.signalsFpw !== 'number') rng.signalsFpw = deriveStreamSeed(seed, 'signalsFpw');
  const p5 = p5Fields(o, true);
  const ov = o.oversight as Json;
  const delegations = { ...(ov.delegations as Json) };
  if (delegations.deepSpace === undefined) delegations.deepSpace = { autonomy: 0, sinceDay: null, lastRunDay: null };
  const oversight: Json = {
    ...ov, delegations,
    alignmentOOM: 0, capabilityOOM: 0, capabilityGrowthOOMPerYear: 0,
    exposureShare: 0, exposureWeeks: emptyExposureWeeks(), worstYearShare: 0, brinkArmed: true, stallUntilDay: {},
  };
  const tech = o.tech as Json;
  const levels = (tech.levels as Record<string, number> | undefined) ?? {};
  const cache = techCacheFor(tech.done as string[], levels);
  const added: Json = { replication: initReplication(), belt: initBelt(), swarm: initSwarm(), brain: initBrain(), run: initRun() };
  const w = o.world as Json, wp = w.params as Json;
  const withSigR: Json = typeof wp.sigR === 'number' ? wp : { ...wp, sigR: V7_LEGACY_SIG_R };
  const patched = patchWorldParamsV15(patchWorldParamsV14(withSigR));
  const world: Json = patched === wp ? w : { ...w, params: patched };
  const out: Json = {};
  for (const k of Object.keys(o)) {
    if (k in added) continue;
    out[k] = k === 'rng' ? rng : k === 'oversight' ? oversight : k === 'tech' ? { ...tech, ...cache, levels } : k === 'world' ? world
      : k === 'events' ? p5.events : k === 'signals' ? p5.signals : o[k];
    if (k === 'lunar') Object.assign(out, added);
  }
  for (const k of Object.keys(added)) if (!(k in out)) out[k] = added[k];
  return out;
}

/**
 * （P5）events.publicWeeks、signals.exoPending 与 signals.fpwPublic：缺的补上（publicWeeks 用 selectors.reconstructPublicWeeks 还原，
 * exoPending 从空串起，fpwPublic 取存档当时的真值 H100 × 10^eff；M5 LKF 起 signals.snapPending 从空数组起），已有的原样保留；forceFpw 时 fpwPublic 不管有没有都置为真值
 * （6 → 7 迁移：3 → 4 迁移已经按当前的 initSignals 放了 H100 起点值）。6 → 7 迁移与第 7 版开发存档的读档补丁共用。
 */
function p5Fields(o: Json, forceFpw: boolean): { events: Json; signals: Json } {
  const ev = o.events as Json, sg = o.signals as Json;
  const events = ev.publicWeeks !== null && typeof ev.publicWeeks === 'object' ? ev
    : { ...ev, publicWeeks: reconstructPublicWeeks(o as unknown as Pick<GameState, 'events' | 'world'>) };
  let signals = typeof sg.exoPending === 'string' ? sg : { ...sg, exoPending: '' };
  // （M5 LKF）季度市场快照的面板记录从读档起记（读档之前的读数没有 snaps，面板不加这一项；之后的从下一个季度边界起有）
  if (!Array.isArray(signals.snapPending)) signals = { ...signals, snapPending: [] };
  if (forceFpw || typeof sg.fpwPublic !== 'number') {
    const eff = ((o.world as Json).state as Json).eff as number;
    signals = { ...signals, fpwPublic: frontierFlopsPerWattFromEff(eff) };
  }
  return { events, signals };
}

/** 迁移表：键是“从哪一版”。 */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {
  1: migrate1to2, 2: migrate2to3, 3: migrate3to4, 4: migrate4to5, 5: migrate5to6, 6: migrate6to7,
};

export type LoadResult = { ok: true; state: GameState; migratedFrom: number | null } | { ok: false; error: string };

export function serializeState(s: GameState): string {
  const env: SaveEnvelope = { format: SAVE_FORMAT, schema: s.schema, state: s };
  return JSON.stringify(env);
}

/** 把旧版本状态逐版升级到 target。 */
export function migrate(
  state: Record<string, unknown>, from: number, target: number = SCHEMA_VERSION, migrations: Readonly<Record<number, Migration>> = MIGRATIONS,
): Record<string, unknown> {
  let s = state;
  for (let v = from; v < target; v++) {
    const m = migrations[v];
    if (!m) throw new Error(`缺少从第 ${v} 版到第 ${v + 1} 版的存档迁移`);
    s = m(s);
    s.schema = v + 1;
  }
  return s;
}

/** 开发版第 5 版存档的读档提示（界面直接显示）。 */
export const DEV_V5_ERROR = '这个存档来自开发中的旧版本，无法继续，请开新局。';

export function deserializeState(
  text: string, opts: { target?: number; migrations?: Readonly<Record<number, Migration>> } = {},
): LoadResult {
  const target = opts.target ?? SCHEMA_VERSION;
  let env: SaveEnvelope;
  try {
    env = JSON.parse(text) as SaveEnvelope;
  } catch {
    return { ok: false, error: '存档不是有效的 JSON' };
  }
  if (!env || (env.format !== SAVE_FORMAT && (env.format as string) !== LEGACY_SAVE_FORMAT) || typeof env.schema !== 'number' || typeof env.state !== 'object' || env.state === null) {
    return { ok: false, error: '不是本游戏的存档' };
  }
  if (env.schema > target) return { ok: false, error: `存档来自更新的版本（第 ${env.schema} 版），请更新游戏` };
  // 开发中的第 5 版存档（M4-L 之前出的，orbital 里还没有 sps）：形状对不上，迁移补不全，读进去会在第一天推进时抛英文错误。
  if (env.schema === 5 && (env.state as { orbital?: { sps?: unknown } }).orbital?.sps === undefined) {
    return { ok: false, error: DEV_V5_ERROR };
  }
  // 开发中的第 7 版存档（M5 期间、先验 v1.3 之前出的）：世界线没有 sigR，研究速度会算成 NaN。与 6 → 7 同口径补 σ_R = 1（那一局是在 v1.2 下抽的）。
  if (env.schema === 7) {
    const w = (env.state as { world?: { params?: Record<string, unknown> } }).world;
    if (w?.params && typeof w.params.sigR !== 'number') w.params = { ...w.params, sigR: V7_LEGACY_SIG_R };
    // 世界模型 v1.4 之前出的第 7 版存档：世界线没有 v、λ_AL（揭晓表等按先验表逐键读参数的地方会出 NaN）。与 6 → 7 同口径补，
    // 不动存档里的 G_AR 等派生门槛（patchWorldParamsV14：已有就原样返回）。
    if (w?.params) w.params = patchWorldParamsV14(w.params);
    // 世界模型 v1.5 之前出的第 7 版存档：世界线没有 θ（depTheta）。补 θ = 1（patchWorldParamsV15），部署照 v1.4 的式子走，世界线不跳变。
    if (w?.params) w.params = patchWorldParamsV15(w.params);
    // 开发中的第 7 版存档（P5 之前出的）：没有每瓦算力的随机流、公开事件的登记周数、外部输入时间线、公开每瓦算力。与 6 → 7 同口径补
    // （publicWeeks 由还原函数补，与登记值相同；时间线从读档起记，读档之前的几周面板按纯世界线推并标明；fpwPublic 缺的取当时的真值）。
    const st = env.state as Json;
    if (st.rng !== null && typeof st.rng === 'object' && typeof (st.rng as Json).signalsFpw !== 'number') {
      st.rng = { ...(st.rng as Json), signalsFpw: deriveStreamSeed(((st.seed as number) | 0), 'signalsFpw') };
    }
    if (st.events !== null && typeof st.events === 'object' && st.signals !== null && typeof st.signals === 'object' && st.world !== null && typeof st.world === 'object') {
      const p5 = p5Fields(st, false);
      st.events = p5.events; st.signals = p5.signals;
    }
  }
  try {
    const migrated = env.schema < target ? migrate(env.state as Record<string, unknown>, env.schema, target, opts.migrations ?? MIGRATIONS) : env.state;
    return { ok: true, state: migrated as unknown as GameState, migratedFrom: env.schema < target ? env.schema : null };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- 导出字符串（base64，UTF-8 安全）

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function exportString(s: GameState): string {
  return toBase64(new TextEncoder().encode(serializeState(s)));
}

export function importString(str: string): LoadResult {
  let text: string;
  try {
    text = new TextDecoder().decode(fromBase64(str.trim()));
  } catch {
    return { ok: false, error: '存档字符串无法解码' };
  }
  return deserializeState(text);
}
