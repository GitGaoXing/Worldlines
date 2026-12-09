// markets.ts — 六个市场：每类工作的市场上限、玩家可卖的份额、玩家的收入（PLAN「世界层怎么进入游戏」「研究怎么算」）。M3 实现包 A。
//
// 【所有权】切片 state.markets。只有本文件改写它。顺序同 priors.CATS（认知四类在前，体力两类在后）。
// 读：本切片的季度市场快照 snapshot（M4-M：季度最后一天按 world.reading 取的 gwpUsdPerYear 世界产出、aHat_j 已实现替代率、
//     capTarget_j = c_j(G)、G 前沿能力，乘上持续性冲击，见下面【季度市场快照】）、signals.fpwPublic（公开的世界每瓦算力读数；M5 P5 W-22 起不读 world.state.eff）、
//     grok.Grel（已发布版本）、compute.servePriceFactor（已发布版本落后前沿自己的量级 → 价格系数）、compute.metrics.serveFlops（服务算力）、
//     START.world.laborShare（劳动收入份额）、priors.CATS[j].w（工资份额）。
//     （M4-C，阶段二起）companies.robotaxiSalesPerYear、optimus.stock.external 与召回（recallMarketCapFactor）、
//     tech（physSaleableShare、physUnstructuredMarket）。
// 写：state.markets；compute.serve 的三个字段只通过 compute.recordServeMirror 写；收入只通过 economy.earn（认知四类记 'grokServe'，SpaceX 收；
//     M4-C 阶段二起体力两类记 Tesla：结构化记 'robotaxi'，非结构化记 'otherRevenue'）。
// 随机流：'marketShock'（M4-M，季度快照的冲击）。cats、合计与 phys 没有记忆：每天由当天的输入整体重算（存档迁移给的初值，第二天就被覆盖）；
// snapshot、shock、shockVar 有记忆（季度之间的 AR(1)），随存档走。
//
// 【公式】（单位：美元/年；份额 0–1）
//   工资总额_j = 世界产出 × 劳动收入份额 × w_j
//   价格       = P × pf，pf = PRICE_FACTOR_PER_OOM_BEHIND^(已发布版本落后前沿自己的量级)（与 M2 的服务定价同一个系数）
//   上限_j     = 工资总额_j × aHat_j × 价格      —— 这一类已经交给 AI 的工资，按玩家的价位能换成多少收入（六类都算）
//   认知四类：
//     可卖份额 c_p = σ(logit c_j(G) − k_j · b)，b = max(0, G − Grel)（G、c_j(G) 读季度市场快照，见【季度市场快照】）
//     触达比例 r_j = (c_p − 门槛) / (c_j(G) − 门槛)，夹在 0–1（门槛 = MARKET_SALEABLE_FLOOR）
//     需求_j     = 上限_j × r_j                     —— 玩家最多能卖进这一类的收入
//     服务能力   = 服务算力 × 起点每 FLOP 年收入 × (H100 ÷ 公开每瓦算力) × pf / pf0   （M2 的式子原样搬来：一瓦当代芯片挣的钱不变，老芯片挣得少；
//                 M5 P5 W-22 之前是 10^(−eff)，现在 = START H100 ÷ signals.fpwPublic）
//     服务算力按需求_j 的比例分到四类（每 FLOP 同价，这样分收入最大）：收入_j = 需求_j × min(1, 服务能力 / Σ需求)
//     合计 = min(Σ需求, 服务能力)，与 M2 的 min(市场上限, 服务能力) 同形；受算力限制时与 M2 逐位相同。
//   体力两类（M4-C；阶段一与 M3 逐位相同：只算上限，可卖份额、需求、收入为 0，不记账）：
//     阶段二起 上限_j = 工资总额_j × min(1, aHat_j × techEffect('physSaleableShare')) × 价格（与认知类同构，科技倍数乘在可卖的那份上）；
//       非结构化再乘 optimus.recallMarketCapFactor（带病发货期间打折）。aHat 读季度市场快照（调度方 R-11 的未决项由 R-21 定：M4-M 起
//       与认知类一样按快照算）。
//     可卖份额与认知类同一条式子，但 k_体力 = 0（见下“落后的代价”），所以 c_p = c_j(G)、触达比例 = 1；渠道没开放时份额为 0。
//     渠道（balance.MARKET_PHYS_CHANNELS，调度方 R-5）：结构化 ← Cybercab（Robotaxi 车队，阶段二起就开放）；非结构化 ← Optimus 的对外部署
//       （stock.external × OPTIMUS_REVENUE_PER_UNIT_YEAR），要科技标志 physUnstructuredMarket（灵巧手）。自家工厂里的 Optimus 是内部劳动力，不卖进市场。
//     收入_j = 需求_j = min(上限_j × 触达比例, 销售能力_j)（physicalSalesCapacity），当天记 Tesla 的账。
//     Robotaxi（调度方 R-6）：'robotaxi' 收入线保留；阶段二起 companies 不再记它，由这里先占结构化市场的上限再记，不会两边都记。
//   以 cats 为准：体力两类的上限、需求、收入只在 cats 里算；markets.phys 是阶段二起当天的镜像（外加 cats 里没有的销售能力），
//   同 compute.serve 的做法，不变量查两边相等；阶段一不维护，停在全零。
//
// 【落后的代价 k_j】世界层的 c_j(G) 在 logit 上是 G 的直线，斜率 (logit 0.95 − logit can0_j) / G_j 取决于隐藏的 G_AGI。
//   G < 0（比 2027 年初的前沿弱）时照搬这条线是外推：开局落后 1.3 个量级，按 G_AGI 的 90% 区间（1.9–9.1），远程常规类的 c_j(G_p0)
//   在 0.03%–11% 之间；价格比例固定时开局需求是下面做法的 0.06–3.2 倍（快的世界线上开局收入不到 M2 的一成），开局那天的市场读数
//   还会泄露世界线。所以 k_j 取参考世界线（先验中位参数）上的斜率：
//   用世界层自己的 observeWorld 在参考世界线上取 c_j(0) 与 c_j(−开局差距)，两点 logit 之差 ÷ 开局差距（世界模型 v1.5 后 ≈ 1.19–1.32 / 量级；v1.4 时 0.92–1.07，v1.3.1 时 1.47–1.58）。
//   结果：参考世界线上可卖份额严格等于 c_j(Grel)（世界层同一条式子）；任何世界线的开局状态都相同（开局是观测，不随隐藏参数变）；
//   世界线的快慢通过 c_j(G) 和 aHat_j 随时间显现。已发布版本追平前沿时 c_p = c_j(G)，触达比例 = 1。
//
// 【校准 P】P = 前沿的服务价格占被替代工资的比例。开局（G = 0、b = 开局差距、aHat = done0、世界产出 = Y0）认知四类的需求合计
//   定为 SERVE_DEMAND_HEADROOM_START × 起点服务收入（与 M2 开局的市场上限相同），由此解出 P（v1.3.1 时余量 1.5、P ≈ 0.31；
//   世界模型 v1.4 + 平衡包后余量 2.25、P ≈ 0.23；v1.5 后 P ≈ 0.32，见 balance.ts 的 SERVE_DEMAND_HEADROOM_START）。开局受算力限制，
//   收入 = 服务能力 = 起点服务收入，开局现金流与 M2 相同。核对（v1.3.1 时，P ≈ 0.31；v1.4、v1.5 没有重算）：开局全球认知类 AI 服务按前沿价约 3,000 亿美元/年
//   （Anthropic 与 OpenAI 的年化收入合计 1,510 亿），量级对得上。
//
// 【和 compute.ts 的交接】compute 保留算力三分的所有权和 metrics.serveFlops，不再算服务收入、不再 earn('grokServe')。
//   compute.serve 留作镜像：本模块每天经 compute.recordServeMirror 写入 revenue = 认知四类收入合计、marketCap = 四类需求合计、
//   capacity = 服务能力。界面、默认策略（租约到期“收回自用”的估值）和不变量第 4 条照旧读它，存档形状不变。
//
// 【tick 位置】顺序 8b：compute 之后、research 之前（更是 economy 之前：当天的收入当天收账）。
// 【不许碰】别的切片；compute.ts 的三分逻辑（只拿 serveFlops）。
//
// 【季度市场快照】（M4-M，调度方 R-21：世界层读数的信息边界）
//   世界一侧的量只以三种方式到达玩家：季度信号读数（signals.ts，带噪声）、日志里公开的事件、这里的季度市场快照。快照 state.markets.snapshot
//   每季度取一次：每季度最后一天 tick 8 的开头（compute.stepCompute 第一件事调 stepMarketSnapshot；在 ground 之后、compute 之前，
//   所以界面在季度翻页时一起变），按当时的 world.reading 取市场与前沿的读数，乘上持续性冲击，整季度不变。上面公式里的
//   世界产出、aHat、c_j(G)、G 读的都是快照，不是 world.reading——玩家看到的和赚到的是同一个快照：上限、可卖份额、需求、收入、
//   “岗位交给 Grok”的门槛（playerCognitiveShare）、前沿差距与服务价格系数（research.ts 的 gapOOM / frontierOwnG 等）、
//   现货市场上限与电力封顶（compute.ts）、SPS 售电上限（sps.ts）、并网排队的电力封顶（ground.ts）都按快照算。
//   玩家自己的量（Grok 的 G、算力、产能、现金）照常逐日、精确；服务能力里的芯片代际（H100 ÷ 公开每瓦算力）跟着 chips.flopsPerJ
//   读 signals.fpwPublic（季度读数的累计最大值，M5 P5 W-22），不进本切片的快照。
//   冲击：state.markets.shock 是 MARKET_SHOCK_COUNT 个标准化的 AR(1)（平稳分布 N(0,1)），每次取快照前更新一次：z ← ρ z + √(1 − ρ²) w，
//   w 从 'marketShock' 流按固定顺序抽（与玩家的选择无关）。state.markets.shockVar 记每个 z 现在的方差 v（v ← ρ² v + 1 − ρ²；
//   从平稳分布起为 1，从 0 起的头几个季度小于 1）：对数正态因子写成 exp(σ z − σ² v / 2)，任何时候期望都正好是 1；aHat 的因子另取位置参数，
//   让份额本身的期望不变（见下）。
//   参数在 balance.ts「M4-M」：
//   - 份额（c_j、aHat_j）：logit 上相对公开起点 x₀ 的进展乘对数正态因子
//       x' = σ(logit x₀ + (logit x − logit x₀) · exp(σ_共 z_共 + σ_己 z_j + μ))，对数冲击 σ_共 z_共 + σ_己 z_j ~ N(0, s2 = σ_共² v_共 + σ_己² v_j)
//     x₀ 与世界线无关：c_j 取 G = 0 时的 c_j（= can0，体力类按机器人覆盖率下限），aHat_j 取 CATS 的 done0（marketCalibration）。
//     aHat：μ 让份额本身（线性空间）的期望不变，E[x'] = x（shareShockLocation 数值解）。上限 ∝ aHat，μ 取 −s2/2 的话 logit 上的期望不变，
//     份额本身却会偏 −4% 到 +23%（看离起点多远），市场上限跟着整体偏。
//     c_j：μ = −s2/2，进展因子的期望是 1（logit 上的期望不变），份额本身偏 −23% 到 +23%。这是有意的偏离：c_j 进收入只经触达比例
//     （落后时 ≈ e^(−k·差距)，几乎不随 c_j 变）和“岗位交给 Grok”的门槛；c_j 也用线性期望修正时，μ 随各类的真实进展变，等于给类与类之比
//     加了一个随进展变的偏置，check-leak（种子 1–8）第一年末类间回归的误差中位从 3.0 降到 0.67 个量级（面板宽度的 1/6.8，过不了判据）。
//     为什么缩放“进展”而不是在 logit 上加常数：c_j 的进展 ∝ G / G_j，乘因子相当于把门槛 G_j
//     挪一下，水平和斜率一起变，季度之间的差分也只能推出同一个挪过的门槛；加性冲击挡不住差分（任务书的坑①②）。进展为 0 的不受冲击
//     （开局的 c_j 是公开的观测）。六类共用的冲击挡住“拿前沿 G 去比 c_j”的反推，各类自己的冲击挡住类与类之比（比值只含 G_AGI）。
//     aHat 同理：从 done0 起的进展 ≈ (c_j − done0) · t / τ_j，乘因子相当于把部署时滞 tauDep 挪一下（开局读数里的 aHat 已经按世界线
//     走了一周，所以开局的 aHat 也带冲击）。世界模型 v1.5 起认知四类走 Bass 形，早期的进展 ≈ (c_j − done0)·(θ + (1 − θ)·done0/c_j)· t / τ_j，
//     乘因子仍相当于把有效时滞挪一下。
//   - 前沿：G' = G + ε_硬 + ε_软，hardwareOOM' = hardwareOOM + ε_硬，softwareOOM' = softwareOOM + ε_软（OOM，加性）。G 本身是量级（对数），
//     ε = σ z − σ² v · ln10 / 2，让 10^ε 的期望是 1（有效算力在线性空间的期望不变）；收入经差距进来（触达比例 ≈ e^(−k·差距)、
//     价格 × 0.5^差距，k + ln 2 ≈ 2.2，接近 ln 10），这样取收入也几乎无偏。推进速度 dG/dt' = dG/dt × 对数正态因子（期望 1）。
//   - 世界 AI 用电、世界产出：× 对数正态因子（期望 1）。世界产出要单独加：份额进展为 0 的那一类（结构化体力停在覆盖率下限时）的上限
//     不受份额冲击，不加就能精确倒出世界产出，再经产出里按 tauDep 吸收的自动化增量（世界层 lnYa）反推 tauDep。
//     电力是否封顶：取快照那天的值（布尔量，世界层自己的事件节奏，不加冲击）。
//   开局：份额与推进速度的冲击取平稳分布；前沿两项、用电与世界产出从 0 起（开局读数是公开的 START 数据），按 AR(1) 在头几个季度长到
//   平稳方差。开局快照 = 开局读数按开局冲击取（c_j、G、用电、世界产出原样，aHat 与推进速度带冲击；不乘市场情报仪器的倍数）。存档迁移来的：快照 = 迁移时的真值，
//   冲击全为 0。推演模式不用这些量，不受影响。
//   （M5 LKF）信号面板的似然用快照里的前沿三项与 AI 用电（玩家在研究页、状态栏、建造页上能精确读出的值）：signals.ts 在每个季度边界把
//   新快照的这几项连同冲击的公开口径（仪器倍数、当时的方差）记成 MarketSnapObs（snapshotObsOf / frontierSnapshotObs），随下一组季度读数
//   进面板。冲击过程的三段（initialMarketShock、advanceMarketShock、shockedSnapshot）导出给面板的覆盖率检验造“真”世界线的快照，同一段代码。
//   快照对应的世界层周数：第 asOfDay − 1 天 tick 8 取，那时世界层已走 floor((asOfDay − 1) / 7) 步（第 91q 天的快照是第 13q − 1 周），
//   开局是第 0 周（snapshotWorldWeek）。

import {
  DAYS_PER_WEEK, DAYS_PER_YEAR, MARKET_PHYS_CHANNELS, MARKET_SALEABLE_FLOOR, MARKET_SHOCK_ADOPT_COMMON_SD, MARKET_SHOCK_ADOPT_OWN_SD, MARKET_SHOCK_CAP_COMMON_SD,
  MARKET_SHOCK_CAP_OWN_SD, MARKET_SHOCK_FRONTIER_RATE_SD, MARKET_SHOCK_FRONTIER_SD_OOM, MARKET_SHOCK_GWP_SD, MARKET_SHOCK_POWER_SD,
  MARKET_SHOCK_RHO, MARKET_SNAPSHOT_INTERVAL_DAYS, OPTIMUS_REVENUE_PER_UNIT_YEAR, SERVE_DEMAND_HEADROOM_START,
} from '../data/balance';
import { CATS, LN10, MEDIAN, N_CATS, ROB_STRUCT_OFFSET, sampleParams, Y0_USD, type WorldParams } from '../data/priors';
import { START } from '../data/start2027';
import { robotaxiSalesPerYear } from './companies';
import { priceFactorStart, recordServeMirror, serveFlopsStart, servePriceFactor, serveRevenueStartPerYear } from './compute';
import { earn } from './economy';
import { marketShockFactor } from './meta';
import { recallMarketCapFactor } from './optimus';
import { gaussian, type RngStreams } from './random';
import { createRng } from './rng';
import { techEffect, techUnlocked } from './tech';
import { cloneWorldState, initWorld, logit, observeWorld, sig } from './world';
import type { GameState, InitContext, WorldReading } from './state';

export interface MarketEntry {
  /** CATS[j].key。 */
  key: string;
  /** 市场上限，美元/年（工资总额 × aHat × 玩家的价位）。 */
  capPerYear: number;
  /** 玩家可卖的份额 c_p（0–1；认知类见文件头；体力类阶段二起渠道开放时 = c_j(G)，否则为 0）。 */
  playerShare: number;
  /** 投到这一类的服务算力，FLOP/s（体力类为 0）。 */
  serveFlops: number;
  /** 玩家最多能卖进这一类的收入，美元/年（认知类 = 上限 × 触达比例；体力类 = min(上限 × 触达比例, 销售能力)，阶段一为 0）。 */
  demandPerYear: number;
  /** 玩家在这一类的收入，美元/年（≤ demandPerYear ≤ capPerYear）。 */
  revenuePerYear: number;
}

/** （M4）两个体力市场的键（与 priors.CATS 里体力两类的 key 相同）。 */
export const PHYS_KEYS = ['physStructured', 'physUnstructured'] as const;
export type PhysKey = (typeof PHYS_KEYS)[number];

/** （M4）一个体力市场的账：上限、销售能力、收入，美元/年。 */
export interface PhysMarket {
  capUsdPerYear: number;
  salesUsdPerYear: number;
  revenueUsdPerYear: number;
}

/**
 * （M4-M）季度市场快照：世界一侧的市场与前沿读数（含冲击），整季度不变（见文件头【季度市场快照】）。字段与 WorldReading 同名同单位。
 */
export interface MarketSnapshot {
  /** 数据所属的游戏日：季度更新的快照 = 新季度的第一天；开局 = 0；存档迁移来的 = 迁移那天。 */
  asOfDay: number;
  /** 下次更新的游戏日（那天 tick 8 的开头更新；界面上第二天、即新季度的第一天看到新数）。 */
  nextDay: number;
  /** 前沿能力 G（含玩家反超、在轨算力，同 world.reading.G），OOM。 */
  G: number;
  /** 前沿推进速度，OOM/年。 */
  dGdtPerYear: number;
  /** 前沿自己的地面算力进步、软件效率进步，OOM。 */
  hardwareOOM: number;
  softwareOOM: number;
  /** 世界年产出，美元/年。 */
  gwpUsdPerYear: number;
  /** 六类工作已经交给 AI 的份额、AI 能做的份额 c_j(G)（顺序同 priors.CATS）。 */
  aHat: number[];
  capTarget: number[];
  /** 全球 AI 用电，GW。 */
  aiPowerGW: number;
  /** 全球电力建设是否封顶了算力增长。 */
  powerCapBinds: boolean;
}

// 冲击状态的下标（state.markets.shock；标准化 AR(1)，平稳分布 N(0,1)）
const Z_CAP_COMMON = 0;
const Z_CAP_OWN = 1;                        // 1 … N_CATS
const Z_ADOPT_COMMON = 1 + N_CATS;
const Z_ADOPT_OWN = 2 + N_CATS;             // 每类一个
const Z_FRONTIER_HW = 2 + 2 * N_CATS;
const Z_FRONTIER_SW = 3 + 2 * N_CATS;
const Z_FRONTIER_RATE = 4 + 2 * N_CATS;
const Z_POWER = 5 + 2 * N_CATS;
const Z_GWP = 6 + 2 * N_CATS;
/** （M4-M）冲击状态的个数（state.markets.shock 的长度）。 */
export const MARKET_SHOCK_COUNT = 7 + 2 * N_CATS;
/** （M5 LKF）面板快照记录（MarketSnapObs）四项各对应哪一个冲击（测试核对面板反解出的 z 用）。 */
export const SNAP_OBS_SHOCK_INDEX = { hardwareOOM: Z_FRONTIER_HW, softwareOOM: Z_FRONTIER_SW, dGdtPerYear: Z_FRONTIER_RATE, aiPowerGW: Z_POWER } as const;

export interface MarketsState {
  /** 六个市场，顺序同 priors.CATS。 */
  cats: MarketEntry[];
  /** 六类收入合计，美元/年。 */
  totalRevenuePerYear: number;
  /** 认知四类需求合计，美元/年（= compute.serve.marketCapPerYear）。 */
  totalDemandPerYear: number;
  /** 服务算力能挣的钱（不考虑需求），美元/年（= compute.serve.capacityPerYear）。 */
  serveCapacityPerYear: number;
  /**
   * （M4）两个体力市场（Cybercab、Optimus 卖进去的账）。M4-C 定下以 cats 为准：这里的上限、收入是 cats 里体力两类当天的镜像
   * （阶段二起 stepMarkets 每天写，不变量查相等；阶段一不维护，停在全零），salesUsdPerYear（销售能力，physicalSalesCapacity）只存在这里。
   */
  phys: Record<PhysKey, PhysMarket>;
  /** （M4-M）季度市场快照（见文件头）。 */
  snapshot: MarketSnapshot;
  /** （M4-M）快照冲击的 AR(1) 状态，标准化（平稳分布 N(0,1)），长度 MARKET_SHOCK_COUNT。 */
  shock: number[];
  /** （M4-M）每个冲击现在的方差（从平稳分布起为 1；从 0 起按 v ← ρ² v + 1 − ρ² 长到 1），长度 MARKET_SHOCK_COUNT。对数正态因子的期望修正用。 */
  shockVar: number[];
}

/** 开局就取平稳分布的冲击：份额与前沿推进速度（开局的 aHat 与推进速度已经按世界线走了一周）。前沿两项、用电与世界产出从 0 起（开局读数是公开数据）。 */
function stationaryAtStart(i: number): boolean {
  return i !== Z_FRONTIER_HW && i !== Z_FRONTIER_SW && i !== Z_POWER && i !== Z_GWP;
}

/**
 * （M5 LKF）快照冲击的初值：开局取平稳分布的冲击从 'marketShock' 流按下标顺序各抽一个 N(0,1)（方差 1），其余为 0（方差 0）。
 * initMarkets 用；信号面板的覆盖率检验造“真”世界线的快照也调它（同一段代码、同一种流的消耗）。
 */
export function initialMarketShock(rng: RngStreams): { shock: number[]; shockVar: number[] } {
  const shock: number[] = [], shockVar: number[] = [];
  for (let i = 0; i < MARKET_SHOCK_COUNT; i++) {
    const st = stationaryAtStart(i);
    shock.push(st ? gaussian(rng, 'marketShock') : 0);   // 按下标顺序抽，从 0 起的不抽
    shockVar.push(st ? 1 : 0);
  }
  return { shock, shockVar };
}

/**
 * （M5 LKF）信号面板的似然用的一份快照记录：快照里玩家能精确读出的前沿三项与全球 AI 用电（研究页的算力差距与软件差距、状态栏的
 * 差距折合月数、建造页的现货上限都由它们算出），加上冲击的公开口径：写进快照时乘的仪器倍数，和取快照时各冲击的方差（未乘倍数；
 * 方差只由取快照的次数和起点定，与世界线无关）。signals.ts 在季度边界记下，随下一组季度读数进面板（signals.SignalReading.snaps）。
 */
export interface MarketSnapObs {
  /** 快照的数据日期（markets.snapshot.asOfDay：开局 0，之后第 91q 天）。 */
  day: number;
  /** 前沿的算力进步、软件效率进步，OOM；推进速度，OOM/年；全球 AI 用电，GW（快照值，含冲击）。 */
  hardwareOOM: number;
  softwareOOM: number;
  dGdtPerYear: number;
  aiPowerGW: number;
  /** 写进这份快照的冲击乘的倍数（市场情报仪器，meta.marketShockFactor；开局快照不乘，记 1）。 */
  shockMult: number;
  /** 取快照时这四个冲击的方差（state.markets.shockVar 对应的几项，未乘倍数）。 */
  varHw: number;
  varSw: number;
  varRate: number;
  varPower: number;
}

/** （M5 LKF）快照 + 仪器倍数 + 当时的冲击方差 → 面板的快照记录（signals.ts 与覆盖率检验共用）。 */
export function snapshotObsOf(snap: Readonly<MarketSnapshot>, shockMult: number, shockVar: readonly number[]): MarketSnapObs {
  return {
    day: snap.asOfDay, hardwareOOM: snap.hardwareOOM, softwareOOM: snap.softwareOOM, dGdtPerYear: snap.dGdtPerYear, aiPowerGW: snap.aiPowerGW,
    shockMult, varHw: shockVar[Z_FRONTIER_HW], varSw: shockVar[Z_FRONTIER_SW], varRate: shockVar[Z_FRONTIER_RATE], varPower: shockVar[Z_POWER],
  };
}

/** （M5 LKF）现在这份快照的面板记录（开局快照没乘仪器倍数，见 initMarkets；之后的乘 marketShockFactor）。 */
export function frontierSnapshotObs(s: Readonly<GameState>): MarketSnapObs {
  const snap = s.markets.snapshot;
  return snapshotObsOf(snap, snap.asOfDay === 0 ? 1 : marketShockFactor(s), s.markets.shockVar);
}

/**
 * （M5 LKF）数据日期为 asOfDay 的快照取自世界层的第几周：第 asOfDay − 1 天 tick 8 取（世界层在 tick 12 走步，第 d 天过完之后走一步的
 * 条件是 (d + 1) % 7 = 0），那时已走 floor((asOfDay − 1) / 7) 步；开局快照是第 0 周。信号面板按它对齐粒子的记录周。
 */
export function snapshotWorldWeek(asOfDay: number): number {
  return asOfDay <= 0 ? 0 : Math.floor((asOfDay - 1) / DAYS_PER_WEEK);
}

/** 第 day 天所在季度的最后一天（快照在那天 tick 8 的开头更新）。 */
export function snapshotDueDay(day: number): number {
  return day - (day % MARKET_SNAPSHOT_INTERVAL_DAYS) + MARKET_SNAPSHOT_INTERVAL_DAYS - 1;
}

/** 按读数原样取快照（不加冲击）：开局的底稿（随后按开局冲击改写）与存档迁移用。 */
export function snapshotFromReading(rd: WorldReading, asOfDay: number): MarketSnapshot {
  return {
    asOfDay, nextDay: snapshotDueDay(asOfDay), G: rd.G, dGdtPerYear: rd.dGdtPerYear, hardwareOOM: rd.hardwareOOM, softwareOOM: rd.softwareOOM,
    gwpUsdPerYear: rd.gwpUsdPerYear, aHat: rd.aHat.slice(), capTarget: rd.capTarget.slice(), aiPowerGW: rd.aiPowerGW, powerCapBinds: rd.powerCapBinds,
  };
}

/** 对数正态因子 exp(sd · z − sd² v / 2)：z ~ N(0, v) 时期望正好是 1。 */
function lognormalFactor(sd: number, z: number, v: number): number {
  return Math.exp(sd * z - (sd * sd * v) / 2);
}

export function initMarkets(ctx: InitContext): MarketsState {
  const cats: MarketEntry[] = [];
  for (let j = 0; j < N_CATS; j++) cats.push({ key: CATS[j].key, capPerYear: 0, playerShare: 0, serveFlops: 0, demandPerYear: 0, revenuePerYear: 0 });
  const phys = {} as Record<PhysKey, PhysMarket>;
  for (const k of PHYS_KEYS) phys[k] = { capUsdPerYear: 0, salesUsdPerYear: 0, revenueUsdPerYear: 0 };
  const { shock, shockVar } = initialMarketShock(ctx.rng);
  const snapshot = shockedSnapshot(ctx.reading, shock, shockVar, 0);
  return { cats, totalRevenuePerYear: 0, totalDemandPerYear: 0, serveCapacityPerYear: 0, phys, snapshot, shock, shockVar };
}

// ============================================================================
// 校准（全部由 START、先验和 balance 推出；第一次用到时算一次）
// ============================================================================

export interface MarketCalibration {
  /** 起点每 FLOP/s 的年收入，美元/(FLOP/s·年) = 起点服务收入 ÷ 起点服务算力。 */
  usdPerFlopsYear0: number;
  /** 起点价格系数 pf0（落后开局差距个量级）。 */
  pf0: number;
  /** 前沿的服务价格占被替代工资的比例 P。 */
  priceShare: number;
  /** 落后的代价 k_j：每落后 1 个量级，可卖份额的 logit 降多少（顺序同 CATS；体力类为 0）。 */
  gapLogitPerOOM: readonly number[];
  /**
   * （M4-C）参考世界线（先验中位参数）上结构化体力的能力门槛 G_ROB − ROB_STRUCT_OFFSET，OOM。Optimus 的能力系数用它：
   * 公开、与世界线无关（不读本局隐藏的 G_ROB）。
   */
  refStructuredPhysG: number;
  /**
   * （M4-M）六类份额的公开起点：logit c_j(G = 0)（= can0，体力类按 START 的机器人覆盖率下限）与 logit done0（CATS），与世界线无关。
   * 快照的冲击缩放相对它们的进展。
   */
  startCapLogit: readonly number[];
  startAHatLogit: readonly number[];
}

/** 份额取 logit 之前夹在 (0, 1) 内（c_j 接近 1 时 σ 会舍入成 1）。数值保护，不是模型参数。 */
const SHARE_CLAMP = 1e-12;

function safeLogit(c: number): number {
  return logit(c < SHARE_CLAMP ? SHARE_CLAMP : c > 1 - SHARE_CLAMP ? 1 - SHARE_CLAMP : c);
}

/** 触达比例：玩家可卖份额超过门槛的部分 ÷ 世界的（夹在 0–1）。 */
function reachRatio(cWorld: number, cPlayer: number): number {
  const den = cWorld - MARKET_SALEABLE_FLOOR;
  if (!(den > 0)) return 0;
  const r = (cPlayer - MARKET_SALEABLE_FLOOR) / den;
  return r > 0 ? (r < 1 ? r : 1) : 0;
}

/** 世界产出为 gwp（美元/年）时第 j 类的工资总额，美元/年。 */
function wageBillAt(gwp: number, j: number): number {
  return gwp * START.world.laborShare.value * CATS[j].w;
}

let CAL: MarketCalibration | null = null;

function calibrate(): MarketCalibration {
  const gap0 = START.spacex.grokGapToFrontier.value;
  // 参考世界线：先验中位参数，与 createInitialState 的 'reference' 同一组（门槛 G_AGI 等只由中位参数决定，与抽样无关；
  // 写法同 tools/forecast.ts）。用世界层自己的 observeWorld 取 c_j(0) 和 c_j(−开局差距)。
  const ref = sampleParams(createRng(1), MEDIAN as Partial<WorldParams>);
  const w0 = initWorld(ref);
  const c0 = observeWorld(w0, ref).capTarget;              // G = 0：= σ(logit can0_j)，与世界线无关
  const wb = cloneWorldState(w0);
  wb.lnC = -gap0 * LN10;                                   // G = lnC / ln10 = −开局差距（lnQ = 0，软件项为 0）
  const cb = observeWorld(wb, ref).capTarget;
  const k: number[] = [];
  for (let j = 0; j < N_CATS; j++) k.push(CATS[j].phys ? 0 : (safeLogit(c0[j]) - safeLogit(cb[j])) / gap0);
  // P：开局认知四类的需求合计 = SERVE_DEMAND_HEADROOM_START × 起点服务收入。
  const pf0 = priceFactorStart();
  let base = 0;
  for (let j = 0; j < N_CATS; j++) {
    if (CATS[j].phys) continue;
    const cp = sig(safeLogit(c0[j]) - k[j] * gap0);
    base += wageBillAt(Y0_USD, j) * CATS[j].done0 * reachRatio(c0[j], cp);
  }
  if (!(base > 0)) throw new Error('markets：开局没有可卖的认知类市场（MARKET_SALEABLE_FLOOR 太高？），无法校准服务价格比例');
  const rev0 = serveRevenueStartPerYear();
  return {
    usdPerFlopsYear0: rev0 / serveFlopsStart(), pf0, priceShare: (SERVE_DEMAND_HEADROOM_START * rev0) / (pf0 * base), gapLogitPerOOM: k,
    refStructuredPhysG: ref.G_ROB - ROB_STRUCT_OFFSET,
    startCapLogit: Array.from(c0, safeLogit), startAHatLogit: CATS.map((c) => safeLogit(c.done0)),
  };
}

/** 市场的校准常数（第一次调用时算，之后复用）。 */
export function marketCalibration(): MarketCalibration {
  if (CAL === null) CAL = calibrate();
  return CAL;
}

// ============================================================================
// 纯查询
// ============================================================================

/** 第 j 类工作的工资总额，美元/年 = 世界产出（季度快照）× 劳动收入份额 × CATS[j].w。 */
export function wageBillPerYear(s: GameState, j: number): number {
  return wageBillAt(s.markets.snapshot.gwpUsdPerYear, j);
}

const isPhysKey = (key: string): key is PhysKey => key === 'physStructured' || key === 'physUnstructured';

/**
 * （M4-C）体力市场是否对玩家开放：阶段二起；结构化（Cybercab）直接开放，非结构化（Optimus）还要科技标志 physUnstructuredMarket
 * （灵巧手是阶段一节点，在这里判阶段）。渠道见 balance.MARKET_PHYS_CHANNELS。
 */
export function physMarketOpen(s: GameState, key: string): boolean {
  if (s.phase.current < 2 || !isPhysKey(key)) return false;
  return MARKET_PHYS_CHANNELS[key] === 'cybercab' || techUnlocked(s, 'physUnstructuredMarket');
}

/**
 * 体力类的销售能力（产品一年能顶替的工资换成的收入上限，美元/年；M4-C）。key 是 'physStructured' 或 'physUnstructured'，
 * 渠道见 balance.MARKET_PHYS_CHANNELS（R-5：结构化 ← Cybercab，非结构化 ← Optimus）。市场没开放（含整个阶段一）时为 0。
 * Cybercab：companies.robotaxiSalesPerYear（超出起点车队的车数 × 每辆年收入）；Optimus：对外部署的台数 × OPTIMUS_REVENUE_PER_UNIT_YEAR。
 */
export function physicalSalesCapacity(s: GameState, key: string): number {
  if (!physMarketOpen(s, key) || !isPhysKey(key)) return 0;
  return MARKET_PHYS_CHANNELS[key] === 'cybercab' ? robotaxiSalesPerYear(s) : s.optimus.stock.external * OPTIMUS_REVENUE_PER_UNIT_YEAR;
}

/**
 * （M4-C）玩家能力为 G 时认知四类按工资份额加权的可卖份额（aCog 的口径）：c_p,j = σ(logit c_j(前沿 G) − k_j · max(0, 前沿 G − G))，
 * 与 stepMarkets 同一条式子，只把已发布版本换成 G。“岗位交给 Grok”的门槛读它（oversight.jobsToGrokBlockedReason，传玩家自己的 grok.G）；
 * 前沿 G 与 c_j 读季度市场快照（M4-M，与认知市场同一个快照）。
 */
export function playerCognitiveShare(s: GameState, G: number): number {
  const cal = marketCalibration(), rd = s.markets.snapshot;
  const gap = rd.G - G;
  const b = gap > 0 ? gap : 0;
  let acc = 0, wsum = 0;
  for (let j = 0; j < N_CATS; j++) {
    if (CATS[j].phys) continue;
    acc += CATS[j].w * sig(safeLogit(rd.capTarget[j]) - cal.gapLogitPerOOM[j] * b);
    wsum += CATS[j].w;
  }
  return wsum > 0 ? acc / wsum : 0;
}

/** 阶段二起体力类 j 的上限，美元/年（见文件头；price = P × pf；aHat 读季度快照）。 */
function physCapPerYear(s: GameState, j: number, key: PhysKey, price: number): number {
  const a = s.markets.snapshot.aHat[j] * techEffect(s, 'physSaleableShare');
  const cap = wageBillPerYear(s, j) * (a < 1 ? a : 1) * price;
  return MARKET_PHYS_CHANNELS[key] === 'optimus' ? cap * recallMarketCapFactor(s) : cap;
}

/**
 * 一个体力市场的一天（见文件头）：写 cats 的份额、需求、收入和 markets.phys 的镜像，记 Tesla 的账；返回收入，美元/年。
 * 阶段一：份额、需求、收入为 0，不记账，markets.phys 不维护（停在全零，同地基；与没存过档的一局、迁移来的存档都一样）。
 */
function stepPhysMarket(s: GameState, m: MarketEntry, j: number, key: PhysKey): number {
  const open = physMarketOpen(s, key);
  const sales = open ? physicalSalesCapacity(s, key) : 0;
  const cw = s.markets.snapshot.capTarget[j];
  const cp = open ? cw : 0;                                   // k_体力 = 0：c_p = c_j(G)
  const reachable = open ? m.capPerYear * reachRatio(cw, cp) : 0;
  const r = sales < reachable ? sales : reachable;
  m.playerShare = cp; m.serveFlops = 0; m.demandPerYear = r; m.revenuePerYear = r;
  if (s.phase.current >= 2) {
    const ph = s.markets.phys[key];
    ph.capUsdPerYear = m.capPerYear; ph.salesUsdPerYear = sales; ph.revenueUsdPerYear = r;
  }
  if (r > 0) earn(s, 'tesla', r / DAYS_PER_YEAR, MARKET_PHYS_CHANNELS[key] === 'cybercab' ? 'robotaxi' : 'otherRevenue');
  return r;
}

// ============================================================================
// 季度市场快照（M4-M）
// ============================================================================

// 份额冲击的线性期望修正用的求积：标准正态在 ±QUAD_HALF_WIDTH 个标准差内的等距梯形求积（被积函数光滑，梯形法按指数收敛，
// 这个步长下误差在 1e-12 以下）；位置参数 μ 用带区间保护的牛顿法解。数值方法的参数，不是模型参数。
const QUAD_HALF_WIDTH = 8;
const QUAD_STEP = 0.2;
const MU_BRACKET = 20;
const MU_TOL = 1e-13;
const MU_MAX_ITER = 100;

function buildQuadrature(): { z: Float64Array; w: Float64Array } {
  const n = Math.round((2 * QUAD_HALF_WIDTH) / QUAD_STEP) + 1;
  const z = new Float64Array(n), w = new Float64Array(n);
  let sum = 0;
  for (let k = 0; k < n; k++) {
    z[k] = -QUAD_HALF_WIDTH + k * QUAD_STEP;
    w[k] = Math.exp(-(z[k] * z[k]) / 2);
    sum += w[k];
  }
  for (let k = 0; k < n; k++) w[k] /= sum;
  return { z, w };
}

const QUAD = buildQuadrature();
/** exp(√s2 · ζ_k) 的暂存（不分配）。 */
const QUAD_EZ = new Float64Array(QUAD.z.length);

/**
 * （M4-M）份额冲击的位置参数 μ：让 E[σ(x₀ + u · exp(√s2 · ζ + μ))] = x（ζ ~ N(0, 1)；u = logit x − x₀），即份额在线性空间的期望不变。
 * 期望对 μ 单调（u > 0 时增、u < 0 时减），有唯一解。u = 0 或 s2 = 0 时为 0（不受冲击 / 没有冲击）。导出给测试。
 */
export function shareShockLocation(x: number, x0Logit: number, s2: number): number {
  const u = safeLogit(x) - x0Logit;
  if (u === 0 || !(s2 > 0)) return 0;
  const sd = Math.sqrt(s2), qz = QUAD.z, qw = QUAD.w, ez = QUAD_EZ, n = qz.length;
  for (let k = 0; k < n; k++) ez[k] = Math.exp(sd * qz[k]);
  let lo = -MU_BRACKET, hi = MU_BRACKET, mu = -s2 / 2;           // 从对数正态的修正 −s2/2 起（logit 上的期望不变）
  for (let it = 0; it < MU_MAX_ITER; it++) {
    const um = u * Math.exp(mu);
    let g = -x, dg = 0;
    for (let k = 0; k < n; k++) {
      const t = um * ez[k];
      const p = sig(x0Logit + t);
      g += qw[k] * p;
      dg += qw[k] * p * (1 - p) * t;
    }
    if (g === 0) break;
    if ((g > 0) === (u > 0)) hi = mu; else lo = mu;              // 根在 μ 的哪一侧（u 的正负决定单调方向）
    const step = g / dg;
    if (Math.abs(step) < MU_TOL) { mu -= step; break; }          // 牛顿步已小于容差：收敛（先判，免得落在区间端点上被当成出界）
    let next = mu - step;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;         // 牛顿步出了区间（或不是数）就二分
    mu = next;
    if (hi - lo < MU_TOL) break;
  }
  return mu;
}

/**
 * （M4-M）带冲击的份额：x' = σ(x₀ + u · exp(g + μ))，u = logit x − x₀ 是相对公开起点的进展，g 是这次的对数冲击（分布 N(0, s2)）。
 * linearMean：μ = shareShockLocation(x, x₀, s2)，份额本身的期望不变（E[x'] = x）；否则 μ = −s2 / 2，logit 上的期望不变（进展因子期望为 1）。
 * 进展正好为 0 时原样返回（开局读数不受冲击，也不经 σ∘logit 的舍入）。导出给测试。
 */
export function shockedShare(x: number, x0Logit: number, g: number, s2: number, linearMean: boolean): number {
  const u = safeLogit(x) - x0Logit;
  if (u === 0) return x;
  return sig(x0Logit + u * Math.exp(g + (linearMean ? shareShockLocation(x, x0Logit, s2) : -s2 / 2)));
}

/** 按读数 rd 与冲击 z 写快照（不分配；见文件头【季度市场快照】）。 */
function writeShockedSnapshot(
  snap: MarketSnapshot, rd: WorldReading, z: readonly number[], v: readonly number[], asOfDay: number, nextDay: number,
): void {
  const cal = marketCalibration();
  for (let j = 0; j < N_CATS; j++) {
    const gc = CC * z[Z_CAP_COMMON] + CO * z[Z_CAP_OWN + j], sc = CC * CC * v[Z_CAP_COMMON] + CO * CO * v[Z_CAP_OWN + j];
    const ga = AC * z[Z_ADOPT_COMMON] + AO * z[Z_ADOPT_OWN + j], sa = AC * AC * v[Z_ADOPT_COMMON] + AO * AO * v[Z_ADOPT_OWN + j];
    snap.capTarget[j] = shockedShare(rd.capTarget[j], cal.startCapLogit[j], gc, sc, false);   // c_j：logit 上的期望不变（见文件头）
    snap.aHat[j] = shockedShare(rd.aHat[j], cal.startAHatLogit[j], ga, sa, true);             // aHat：份额本身的期望不变（上限 ∝ aHat）
  }
  const FS = MARKET_SHOCK_FRONTIER_SD_OOM;
  const eh = FS * z[Z_FRONTIER_HW] - (FS * FS * v[Z_FRONTIER_HW] * LN10) / 2;   // 10^ε 的期望是 1（见文件头）
  const es = FS * z[Z_FRONTIER_SW] - (FS * FS * v[Z_FRONTIER_SW] * LN10) / 2;
  snap.hardwareOOM = rd.hardwareOOM + eh;
  snap.softwareOOM = rd.softwareOOM + es;
  snap.G = rd.G + eh + es;
  snap.dGdtPerYear = rd.dGdtPerYear * lognormalFactor(MARKET_SHOCK_FRONTIER_RATE_SD, z[Z_FRONTIER_RATE], v[Z_FRONTIER_RATE]);
  snap.aiPowerGW = rd.aiPowerGW * lognormalFactor(MARKET_SHOCK_POWER_SD, z[Z_POWER], v[Z_POWER]);
  snap.gwpUsdPerYear = rd.gwpUsdPerYear * lognormalFactor(MARKET_SHOCK_GWP_SD, z[Z_GWP], v[Z_GWP]);
  snap.powerCapBinds = rd.powerCapBinds;
  snap.asOfDay = asOfDay;
  snap.nextDay = nextDay;
}

const CC = MARKET_SHOCK_CAP_COMMON_SD, CO = MARKET_SHOCK_CAP_OWN_SD, AC = MARKET_SHOCK_ADOPT_COMMON_SD, AO = MARKET_SHOCK_ADOPT_OWN_SD;
const RHO2 = MARKET_SHOCK_RHO * MARKET_SHOCK_RHO;
const AR_INNOVATION = Math.sqrt(1 - RHO2);

/**
 * （M5，E5）按倍数 f 缩放一份冲击数组，给 writeShockedSnapshot 用：f = 1（没装市场情报仪器）原样返回，不分配、不逐位改动；
 * f ≠ 1 时返回新数组，不改 s.markets.shock / shockVar 本身（那是 AR(1) 的真实状态，'marketShock' 流的消耗与它无关）。
 */
function scaledShock(xs: readonly number[], f: number): readonly number[] {
  if (f === 1) return xs;
  const out = new Array<number>(xs.length);
  for (let i = 0; i < xs.length; i++) out[i] = xs[i] * f;
  return out;
}

/**
 * （M5 LKF）冲击按 AR(1) 推进一季：z ← ρ z + √(1 − ρ²) w，v ← ρ² v + 1 − ρ²，w 从 'marketShock' 流按下标顺序抽 MARKET_SHOCK_COUNT 个 N(0,1)。
 * stepMarketSnapshot 用；信号面板的覆盖率检验同一段。
 */
export function advanceMarketShock(z: number[], v: number[], rng: RngStreams): void {
  for (let i = 0; i < MARKET_SHOCK_COUNT; i++) {
    z[i] = MARKET_SHOCK_RHO * z[i] + AR_INNOVATION * gaussian(rng, 'marketShock');
    v[i] = RHO2 * v[i] + (1 - RHO2);
  }
}

/**
 * （M5 LKF）按读数 rd 与冲击（z、方差 v，已乘过仪器倍数的话照传）取一份新快照，数据日期 asOfDay、下次更新日 snapshotDueDay(asOfDay)。
 * initMarkets（开局快照）用；信号面板的覆盖率检验造“真”世界线的季度快照也调它（与 stepMarketSnapshot 写快照的同一个 writeShockedSnapshot）。
 */
export function shockedSnapshot(rd: WorldReading, z: readonly number[], v: readonly number[], asOfDay: number): MarketSnapshot {
  const snap = snapshotFromReading(rd, asOfDay);
  writeShockedSnapshot(snap, rd, z, v, asOfDay, snapshotDueDay(asOfDay));
  return snap;
}

/**
 * 到了更新日就更新快照（每季度最后一天；compute.stepCompute 在 tick 8 的开头调，见文件头）：先按 AR(1) 推进冲击
 * （'marketShock' 流按下标顺序抽 MARKET_SHOCK_COUNT 个 N(0,1)），再按当天的 world.reading 取快照，数据记作新季度第一天的。
 */
export function stepMarketSnapshot(s: GameState): void {
  const snap = s.markets.snapshot;
  if (s.day < snap.nextDay) return;
  const z = s.markets.shock, v = s.markets.shockVar;
  advanceMarketShock(z, v, s.rng);
  // （M5，E5）市场情报仪器：写进快照的冲击标准差乘 marketShockFactor(s)（≤ 1；'marketShock' 流的消耗已经抽完，不受影响）。
  const mkf = marketShockFactor(s);
  writeShockedSnapshot(snap, s.world.reading, scaledShock(z, mkf), scaledShock(v, mkf * mkf), s.day + 1, snapshotDueDay(s.day + 1));
}

// ============================================================================
// 每日步进
// ============================================================================

/** 认知各类的需求（暂存，不分配）。 */
const DEMAND = new Float64Array(N_CATS);

/**
 * 每日市场（tick 顺序 8b）：六类的上限、玩家可卖份额、服务算力分配、收入；写 compute.serve 镜像；认知四类收入记 'grokServe'；
 * 阶段二起体力两类的收入记 Tesla（M4-C）。世界一侧的量读季度市场快照（M4-M）。
 */
export function stepMarkets(s: GameState): void {
  const cal = marketCalibration();
  const mk = s.markets, rd = mk.snapshot;
  const pf = servePriceFactor(s);
  const price = cal.priceShare * pf;
  const gap = rd.G - s.grok.Grel;
  const b = gap > 0 ? gap : 0;
  const serveFlops = s.compute.metrics.serveFlops;
  const pfRel = pf / cal.pf0;
  const capacity = serveFlops * cal.usdPerFlopsYear0 * (START.engineering.chipEfficiencyH100.value / s.signals.fpwPublic) * pfRel;
  const p2 = s.phase.current >= 2;

  // ---- 上限、可卖份额、需求
  let demand = 0;
  for (let j = 0; j < N_CATS; j++) {
    const m = mk.cats[j];
    if (CATS[j].phys) {
      // 阶段一与 M3 同一条式子；阶段二起乘科技倍数和召回的折扣（M4-C，见文件头）。
      m.capPerYear = p2 ? physCapPerYear(s, j, m.key as PhysKey, price) : wageBillPerYear(s, j) * rd.aHat[j] * price;
      DEMAND[j] = 0;
      continue;
    }
    m.capPerYear = wageBillPerYear(s, j) * rd.aHat[j] * price;
    const cw = rd.capTarget[j];
    const cp = sig(safeLogit(cw) - cal.gapLogitPerOOM[j] * b);
    m.playerShare = cp;
    DEMAND[j] = m.capPerYear * reachRatio(cw, cp);
    demand += DEMAND[j];
  }

  // ---- 服务算力按需求分到认知四类；受算力限制时各类按同一比例满足
  const revenue = capacity < demand ? capacity : demand;
  const fill = capacity < demand ? capacity / demand : 1;
  let physRevenue = 0;
  for (let j = 0; j < N_CATS; j++) {
    const m = mk.cats[j];
    if (CATS[j].phys) {
      physRevenue += stepPhysMarket(s, m, j, m.key as PhysKey);
      continue;
    }
    m.demandPerYear = DEMAND[j];
    m.serveFlops = demand > 0 ? serveFlops * (DEMAND[j] / demand) : 0;
    m.revenuePerYear = DEMAND[j] * fill;
  }

  mk.totalRevenuePerYear = revenue + physRevenue;
  mk.totalDemandPerYear = demand;
  mk.serveCapacityPerYear = capacity;
  recordServeMirror(s, revenue, demand, capacity);
  earn(s, 'spacex', revenue / DAYS_PER_YEAR, 'grokServe');
}
