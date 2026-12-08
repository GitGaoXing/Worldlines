// state.ts — GameState 的总装与初始状态。
//
// GameState 是纯 JSON 数据（数、字符串、布尔、数组、普通对象、null），也就是存档本身：
// 不放类实例、Map、Set、类型化数组、函数、值为 undefined 的键、NaN 或 ±Infinity。JSON.stringify/parse 往返不变。
//
// 【切片所有权】GameState 按模块切成互不相交的切片。规则：
//   1. 一个切片只由它的所属文件里定义的函数改写；别的模块只读，或者调用所属文件导出的“改写接口”
//      （例如花钱只能调 economy.trySpend，加减信誉只能调 projects.adjustCredibility，开决策只能调 events.openDecision）。
//   2. 跨模块的“当天发生了什么”用发件箱：生产者在自己切片里写 today/completedToday，每天开头自己清空，
//      排在它后面的模块读（例如 launch.today.deliveredKg → orbital；projects.completedToday → ground、launch、chips）。
//   3. 切片的类型定义在所属文件里，这里只做组合。实现者只改自己的文件。
//
//   切片        所属文件            内容
//   day/stats   tick.ts            日历计数、计数器
//   rng         random.ts（接口）  各命名随机数流的状态；谁抽谁写，只通过 random.ts 的函数
//   world       tick.ts            隐藏的世界线参数、世界层状态、每周读数
//   finance     economy.ts         现金池、账本、市值与债务、资本分配、关联交易
//   companies   companies.ts       汽车/储能/Robotaxi、Starlink、Optimus、Neuralink、Boring、治理（合并、薪酬档）
//   projects    projects.ts        长周期项目、承诺、信誉
//   launch      launch.ts          Starship/Falcon、机队与复用、发射计划、入轨质量
//   chips       chips.ts           芯片库存、外购配额、Terafab 产能
//   ground      ground.ts          地面数据中心、并网排队、自建电源
//   orbital     orbital.ts         卫星设计（质量配比）、待发射清单、在轨卫星批次
//   compute     compute.ts         算力合计、出租/服务/训练三分、租约、服务收入
//   grok        research.ts        玩家 Grok 的 G_p、S_p、Q_p，与前沿的差距、研究支出
//   markets     markets.ts         （M3）六个市场：上限、玩家可卖份额、玩家收入
//   tech        tech.ts            （M3）科技树：研发人力、研究速度、节点进度、效果键 / 加成 / 解锁标志的缓存
//   oversight   oversight.ts       （M3）监督容量、对齐风险、调度员的委托（第 0 步的代做在 dispatcher.ts，不拥有切片）
//   signals     signals.ts         （M3）季度信号读数（带噪声）、年终预测题
//   optimus     optimus.ts         （M4）Optimus 产线、按部署位置的存量、劳动供给、召回（M4-C 起产量由它推进，阶段一照 M3 的式子）
//   lunar       lunar.ts           （M4）月面基地、掩体、月壤产线、质量投射器、遥操作 / 自主、月夜、阶段三的质量窗口
//   replication replication.ts     （M5）深空自复制的已完成轮次观测、倍增时间公开后验的缓存、阶段四至六的流速倍数
//   belt        belt.ts            （M5）阶段四：小行星带（种子、舰队、配套、缺陷、就地芯片厂、薄膜、送电）
//   swarm       swarm.ts           （M5）阶段五：水星舰队、采集面、截获、遮挡与碰撞、协调、耀斑、水星质量账
//   brain       brain.ts           （M5）阶段六：计算层规划与建造、层温、计算吞吐、比特率、第二物质来源
//   run         meta.ts            （M5）这一局的输入（局 id、第几局、预案、仪器、开局）、结局、旁观 / 承包商模式、配角计数
//   events      events.ts          待决事件、决策队列、事件日志、排程
//   phase       phases.ts          当前阶段、各阶段进入日
//   history     history.ts         图表用的有界历史缓冲
//
// 【以后的扩展点】新增切片时提高 SCHEMA_VERSION，并在 src/save/codec.ts 的 MIGRATIONS
// 里写迁移（给旧存档补初值）。M3 的四个切片在第 4 版加入（3→4 迁移）；Neuralink 等级仍在 companies，监督容量读它
// （oversight.neuralinkLevel 再并上科技解锁）。M4 的两个切片（optimus、lunar）和既有切片的新字段在第 5 版加入（4→5 迁移）。
// M4-M 的季度市场快照（markets.snapshot、markets.shock、markets.shockVar）与随机流 marketShock 在第 6 版加入（5→6 迁移）。
// M5 的五个切片（replication、belt、swarm、brain、run）、oversight 的新字段与 deepSpace 域、随机流 replication 在第 7 版加入（6→7 迁移）。
// M5 的新切片的 initX 都不读 ctx.params（开局状态不得随隐藏参数变；tests/m5-foundation 用陷阱代理核对）。

import { MEDIAN, sampleParams, Y0_USD, type WorldParams } from '../data/priors';
import { initWorld, observeWorld, stepWorld, type WorldObservation, type WorldState } from './world';
import { borrowRng, createStreams, type RngStreams } from './random';
import { initFinance, type FinanceState } from './economy';
import { initCompanies, makeMergerDecision, type CompaniesState } from './companies';
import { initProjects, type ProjectsState } from './projects';
import { initLaunch, type LaunchState } from './launch';
import { initChips, type ChipsState } from './chips';
import { initGround, type GroundState } from './ground';
import { initOrbital, type OrbitalState } from './orbital';
import { initCompute, summarizeCompute, type ComputeState } from './compute';
import { calibrateGrokBaseline, initGrok, type GrokState } from './research';
import { initEvents, openDecision, type EventsState } from './events';
import { initPhases, type PhaseState } from './phases';
import { initMarkets, type MarketsState } from './markets';
import { initTech, type TechState } from './tech';
import { initOversight, type OversightState } from './oversight';
import { initSignals, type SignalsState } from './signals';
import { initOptimus, type OptimusState } from './optimus';
import { initLunar, type LunarState } from './lunar';
import { initReplication, type ReplicationState } from './replication';
import { initBelt, type BeltState } from './belt';
import { initSwarm, type SwarmState } from './swarm';
import { initBrain, type BrainState } from './brain';
import { initRun, type RunLoadout, type RunState } from './meta';
import { initHistory, recordHistory, type HistoryState } from './history';

/** 存档结构版本。改动 GameState 的形状（加切片、改字段）时加一，并写迁移。 */
export const SCHEMA_VERSION = 7;

/**
 * 世界层的每周读数（真值；玩家看不到参数）。M4-M 起面向玩家的机制不直接读它：市场与前沿经 markets.snapshot（季度快照，带冲击），
 * 信号面板经 signals.ts（季度读数，带噪声），世界线事件经 events.ts 的公开日志。
 */
export interface WorldReading {
  /** 读数时刻，小数年。 */
  t: number;
  /** 前沿能力等级 G，OOM（相对 2027 年初的前沿）。 */
  G: number;
  /** G 的年增速，OOM/年（相邻两周读数之差 × 52；第一周为 0）。 */
  dGdtPerYear: number;
  /** 软件效率进步，OOM。 */
  softwareOOM: number;
  /** 地面物理算力进步，OOM。 */
  hardwareOOM: number;
  /** 全球 AI 用电，GW。 */
  aiPowerGW: number;
  /** 前沿 50% 时间跨度，小时。 */
  horizonHours: number;
  /** 研究提速倍数。 */
  researchSpeedup: number;
  /** 本周全球电力建设速度是否封顶了算力增长（算力租金上涨的信号）。 */
  powerCapBinds: boolean;
  aCog: number;
  aPhys: number;
  /** 六类工作已实现份额（顺序同 priors.CATS）。 */
  aHat: number[];
  /** 六类工作 AI 能做的份额 c_j(G)。 */
  capTarget: number[];
  // ---- M3 新增（市场、信号面板用）----
  /** 世界年产出，美元/年（= 2027 年初的 Y0 × e^lnY）。 */
  gwpUsdPerYear: number;
  /** 一年平滑的世界产出增速，nat/年。 */
  gwpGrowthPerYear: number;
  /** 全球通用机器人存量，台。 */
  robotStock: number;
  /** 全球通用机器人年产量（出货量），台/年。 */
  robotProductionPerYear: number;
  /** 世界层的太空功率，W（未启动为 0）。 */
  spacePowerW: number;
}

export interface WorldSlice {
  /** 隐藏的世界线参数（通关后揭晓；UI 不得读取）。 */
  params: WorldParams;
  /** 世界层状态，world.ts 的 WorldState。 */
  state: WorldState;
  /** 已经推进的世界层周数；恒等于 floor(day / 7)。 */
  steps: number;
  reading: WorldReading;
}

export interface GameStats {
  /** 已推进的游戏日数（= day，冗余，用于自检）。 */
  daysStepped: number;
  /** 成功应用的行动数。 */
  actionsApplied: number;
  /** 回答过的决策数。 */
  decisionsAnswered: number;
}

export type WorldLineMode = 'sampled' | 'reference';

export interface NewGameOptions {
  /** 'sampled'（默认）：从先验抽一条隐藏世界线。'reference'：先验中位数组成的参考世界线（节奏测试用）。 */
  worldLine?: WorldLineMode;
  /** 覆盖部分世界线参数（测试、名家先验）。必须是 JSON 安全的值。 */
  paramsOverride?: Partial<WorldParams>;
  /** （M5）这一局的预案、仪器、开局（界面从跨局存档与玩家的选择组装；不给 = 空）。写进 run.loadout，之后不变。 */
  loadout?: Partial<RunLoadout>;
  /** （M5）局 id（界面用墙钟生成；测试与工具里不给 = null）。模拟不读，只用来对上跨局存档。 */
  runId?: string | null;
  /** （M5）第几局（1 起；不给 = 1）。 */
  runIndex?: number;
}

export interface GameState {
  schema: number;
  /** 主种子；各随机数流由它派生。 */
  seed: number;
  options: { worldLine: WorldLineMode };
  /** 游戏日计数：0 = 2027-01-01，正在模拟/即将模拟的那一天。 */
  day: number;
  rng: RngStreams;
  world: WorldSlice;
  finance: FinanceState;
  companies: CompaniesState;
  projects: ProjectsState;
  launch: LaunchState;
  chips: ChipsState;
  ground: GroundState;
  orbital: OrbitalState;
  compute: ComputeState;
  grok: GrokState;
  markets: MarketsState;
  tech: TechState;
  oversight: OversightState;
  signals: SignalsState;
  optimus: OptimusState;
  lunar: LunarState;
  replication: ReplicationState;
  belt: BeltState;
  swarm: SwarmState;
  brain: BrainState;
  run: RunState;
  events: EventsState;
  phase: PhaseState;
  history: HistoryState;
  stats: GameStats;
}

/** 各模块 initX 的输入。初始化可以从 rng 的命名流抽隐藏量（例如项目的拖期系数用 'projects' 流）。 */
export interface InitContext {
  rng: RngStreams;
  params: WorldParams;
  reading: WorldReading;
}

/** world.ts 的读数 → WorldReading（每周调用一次，允许分配）。 */
export function toReading(o: WorldObservation, prevG: number | null): WorldReading {
  return {
    t: o.t,
    G: o.G,
    dGdtPerYear: prevG === null ? 0 : (o.G - prevG) * 52,
    softwareOOM: o.softwareOOM,
    hardwareOOM: o.hardwareOOM,
    aiPowerGW: o.aiPowerGW,
    horizonHours: o.horizonHours,
    researchSpeedup: o.researchSpeedup,
    powerCapBinds: o.powerCapBinds,
    aCog: o.aCog,
    aPhys: o.aPhys,
    aHat: o.aHat.slice(),
    capTarget: o.capTarget.slice(),
    gwpUsdPerYear: Y0_USD * Math.exp(o.lnY),
    gwpGrowthPerYear: o.gwpGrowth,
    robotStock: o.nRob,
    robotProductionPerYear: o.robotProduction,
    spacePowerW: o.spacePowerW,
  };
}

/**
 * 开局读数（world.reading 的初值）：起点状态的读数，dG/dt 向前看一周（纯函数 stepWorld，不改 ws，不带外部输入）。
 * （M5 LKF）抽出来给信号面板的覆盖率检验造“真”世界线的开局快照用（同一段代码）。
 */
export function startReading(ws: WorldState, params: WorldParams): WorldReading {
  const g1 = observeWorld(stepWorld(ws, params), params).G;
  const reading = toReading(observeWorld(ws, params), null);
  reading.dGdtPerYear = (g1 - reading.G) * 52;
  return reading;
}

/** 新开一局：从 START 数据和一条抽样（或参考）世界线构造 2027-01-01 的状态。开局的合并决策已经待决。 */
export function createInitialState(seed: number, options: NewGameOptions = {}): GameState {
  const worldLine: WorldLineMode = options.worldLine ?? 'sampled';
  const rng = createStreams(seed);
  const borrowed = borrowRng(rng, 'world');
  const over: Partial<WorldParams> = worldLine === 'reference'
    ? { ...(MEDIAN as Partial<WorldParams>), ...(options.paramsOverride ?? {}) }
    : { ...(options.paramsOverride ?? {}) };
  const params = sampleParams(borrowed.rng, over);
  borrowed.commit();
  const ws = initWorld(params);
  // 起点读数的 dG/dt：向前看一周（纯函数 stepWorld，不改 ws）。
  const reading = startReading(ws, params);
  const ctx: InitContext = { rng, params, reading };

  const s: GameState = {
    schema: SCHEMA_VERSION,
    seed: seed | 0,
    options: { worldLine },
    day: 0,
    rng,
    world: { params, state: ws, steps: 0, reading },
    finance: initFinance(ctx),
    companies: initCompanies(ctx),
    projects: initProjects(ctx),
    launch: initLaunch(ctx),
    chips: initChips(ctx),
    ground: initGround(ctx),
    orbital: initOrbital(ctx),
    compute: initCompute(ctx),
    grok: initGrok(ctx),
    markets: initMarkets(ctx),
    tech: initTech(ctx),
    oversight: initOversight(ctx),
    signals: initSignals(ctx),
    optimus: initOptimus(ctx),
    lunar: initLunar(ctx),
    replication: initReplication(ctx),
    belt: initBelt(ctx),
    swarm: initSwarm(ctx),
    brain: initBrain(ctx),
    run: initRun({ loadout: options.loadout, runId: options.runId, runIndex: options.runIndex }),
    events: initEvents(ctx),
    phase: initPhases(ctx),
    history: initHistory(ctx),
    stats: { daysStepped: 0, actionsApplied: 0, decisionsAnswered: 0 },
  };
  // 派生量：算力合计，再把开局训练算力定为 Grok 的 C_p0。
  summarizeCompute(s);
  calibrateGrokBaseline(s);
  // 开局的第一个决策事件：与 Tesla 合并（PLAN「公司矩阵 · 合并」）。
  openDecision(s, makeMergerDecision(s));
  recordHistory(s);
  return s;
}

/** 深拷贝（JSON 往返）。状态是纯 JSON，所以这就是完整拷贝。 */
export function cloneState(s: GameState): GameState {
  return JSON.parse(JSON.stringify(s)) as GameState;
}
