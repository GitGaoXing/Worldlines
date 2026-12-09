// balance.ts — 游戏性常数：节奏、门槛、折扣、事件频率、工期分布、信誉效果。
//
// 硬规则 1：这里只放“调节奏用”的数。起点数据在 start2027.ts，世界线先验在 priors.ts，物理常数在 physics.ts。
// 调节奏只改这个文件，不许动现实参数。每个常数写明含义和单位；数值是 M2 的第一版猜测，交给自动玩家调。
//
// 工程数（芯片单价、散热板发射率、计算载荷比功率、自建电源造价等）都在 start2027.ts 里，带来源；没有来源的在那里标成设定值。

// ============================================================================
// 日历与流速
// ============================================================================

/** 每个游戏年的天数。364 = 52 × 7，所以 7 个游戏日恰好是世界层的一周（DT = 1/52）。 */
export const DAYS_PER_YEAR = 364;
/** 世界层每步的游戏日数。 */
export const DAYS_PER_WEEK = 7;
/** 每个季度的天数（阶段一、二的董事会间隔、财报）。 */
export const DAYS_PER_QUARTER = DAYS_PER_YEAR / 4;
/** 基础流速：游戏日/现实分钟。阶段一、二是 1 个月/分钟（PLAN「时间与决策」）。 */
export const BASE_DAYS_PER_MINUTE = DAYS_PER_YEAR / 12;
/** 可选倍速（PLAN：×1、×4、×16；第二局起 ×64）。 */
export const SPEED_MULTIPLIERS = [1, 4, 16] as const;
/**
 * 第二局起开放的额外倍速（M5 H5b：跨局存档解锁 speed64 后、或失控旁观时，状态栏多这一档；tools/playtime.ts 的用时模型也读它，预先登记）。
 */
export const SPEED_MULTIPLIER_META = 64;

// ============================================================================
// 主循环
// ============================================================================

/** 默认策略每隔多少个游戏日被询问一次（有待决事件时总会被询问）。 */
export const POLICY_INTERVAL_DAYS = 7;
/** 历史缓冲：每隔多少个游戏日记一行（图表用）。缓冲满了以后间隔加倍、隔行抽稀。 */
export const HISTORY_INTERVAL_DAYS = 7;
/** 历史缓冲的最大行数。 */
export const HISTORY_CAP = 1024;
/** 事件日志的最大条数（只保留最近的）。 */
export const EVENT_LOG_CAP = 200;

// ============================================================================
// 阶段门槛（PLAN「六个阶段」；门槛数值是游戏性常数）
// ============================================================================

/** 阶段一：单艘飞船复飞次数（第 1 次飞行不算复飞）。 */
export const PHASE1_SHIP_REFLIGHTS = 10;
/** 阶段一：需要完成的在轨加注次数。 */
export const PHASE1_ORBITAL_REFUELS = 1;
/** 阶段一：在轨算力（有效功率 min(发电, 散热, 芯片)），W。 */
export const PHASE1_ORBITAL_COMPUTE_W = 1e9;
/** 阶段二：在轨算力，W。 */
export const PHASE2_ORBITAL_COMPUTE_W = 100e9;
/** 阶段二：Optimus 年产量，台/年。 */
export const PHASE2_OPTIMUS_PER_YEAR = 1e6;
/** 阶段三：太空功率，W（M4 接入判定；按装机发电算 = 在轨卫星发电 + 月面电源，不按算力，调度方 R-1）。 */
export const PHASE3_SPACE_POWER_W = 10e12;
/** 阶段三：近 364 天新增的在轨质量里来自月球的比例要达到多少（PLAN 只给了文字“过半”；M4 地基新增）。 */
export const PHASE3_MOON_MASS_SHARE = 0.5;
/**
 * 阶段四：太空功率，W（K = 1.0）。按装机发电算（调度方 R-1、M5 Q-2）：在轨 + SPS + 月面 + 小行星带薄膜的发电（belt.beltSpacePowerW）。
 * M5 地基接入 phases.ts 的阶段四门槛（另两项：就地造芯片建成、PHASE4_IMPORT_FREE_DAYS 天不靠地球补给，见「M5-F」小节）。
 */
export const PHASE4_SPACE_POWER_W = 1e16;
/** 阶段五：截获的太阳功率，W（太阳输出的 10%；M5 Q-2 按截获功率判）。M5 地基接入 phases.ts（读 swarm.swarmCapturedW）。 */
export const PHASE5_CAPTURED_W = 3.8e25;
/** 终点：卡尔达舍夫指数。阶段六终局门槛的功率 FINAL_COMPUTE_W（「M5-F」小节）由它换算。 */
export const FINAL_KARDASHEV = 2.0;

/** 节奏目标：各阶段的目标用时（分钟，按基础流速，不含暂停）。PLAN「节奏目标」。 */
export const PACING_TARGET_MINUTES: readonly (readonly [number, number])[] = [
  [45, 55], [60, 70], [35, 45], [30, 40], [40, 50], [20, 30],
];
/** 各阶段的基础流速倍数（相对 1 个月/分钟）。 */
export const PHASE_SPEED_FACTOR: readonly number[] = [1, 1, 2, 3, 4, 4];
/** 参考世界线上每个阶段的允许偏差（±25%）。 */
export const PACING_TOLERANCE = 0.25;

// ============================================================================
// 长周期项目：拖期系数与承诺
// ============================================================================

/**
 * 拖期系数的类别。分布的 90% 区间来自 START「“Elon 时间”」（mature = 硬件 2–4 倍，novel = Starship 入轨 7–14 倍），
 * 在 projects.ts 里读取，不打折。'routine' 是做过的事再做一遍（盖机房、第二个发射台、产线扩产），START 没有对应数据，
 * 取游戏性设定。可重复的模板第一次按模板自己的类别抽，之后一律按 routine。
 *
 * 游戏里的“计划工期”就是公开承诺的那个日期（Elon 时间的分母），所以它本身偏乐观；调节奏改各模板的 plannedDays，
 * 不改拖期分布。
 */
export type SlipClass = 'routine' | 'mature' | 'novel';
/** routine 类拖期系数的 90% 区间（游戏性设定）。 */
export const SLIP_ROUTINE_RANGE: readonly [number, number] = [1.1, 1.8];
/** 拖期系数的下限（不会比计划更快）。 */
export const SLIP_FLOOR = 1.0;
/**
 * 进度过半之后，公开的工期区间才明显收窄（PLAN「区间收窄」）。
 * @deprecated 只有下面的 ETA_STAGE_FIRST 别名引用它，代码里没人直接读；分级收窄以 ETA_STAGE_* 为准。
 */
export const ETA_NARROW_AFTER_PROGRESS = 0.5;
/**
 * 公开工期区间的分级收窄（设定值）。公开进度 q = 已完成工作日 / 计划工期 每越过一个门槛进一级：
 * 门槛 = ETA_STAGE_FIRST + j × ETA_STAGE_STEP（j = 0, 1, 2…，即 0.5、0.75、1.0、1.25…）。
 * 第 k 级的宽度 = max(ETA_MIN_WIDTH_DAYS, 上一级宽度 × ETA_STAGE_SHRINK)（不超过上一级），区间嵌在上一级里、包含真实工期。
 */
export const ETA_STAGE_FIRST = ETA_NARROW_AFTER_PROGRESS;
export const ETA_STAGE_STEP = 0.25;
export const ETA_STAGE_SHRINK = 0.6;
/** 公开工期区间最窄的宽度，天（设定值）。 */
export const ETA_MIN_WIDTH_DAYS = 14;

/** 资金档位：0 暂停、1 半速、2 正常、3 加急。 */
export type FundingLevel = 0 | 1 | 2 | 3;
/** 各档的进度速度（计划工期日/日）。 */
export const FUNDING_SPEED: readonly number[] = [0, 0.5, 1, 1.25];
/** 各档每天花的钱相对“正常档日均预算”的倍数（加急更贵）。 */
export const FUNDING_COST: readonly number[] = [0, 0.5, 1, 1.6];
/** 砍掉项目时能收回的已花费比例。 */
export const CANCEL_RECOVERY = 0.1;
/** 立项的最小计划花费，美元（设定值）：更小的项目不值得董事会立项，也堵住用极小项目刷承诺。开局项目不受影响。 */
export const PROJECT_MIN_COST_USD = 1e7;

/** 信誉：初值、上下限。 */
export const CREDIBILITY_START = 60;
export const CREDIBILITY_MIN = 0;
export const CREDIBILITY_MAX = 100;
/** 按期兑现一条承诺加多少信誉（再乘激进系数）。 */
export const CREDIBILITY_ON_TIME_GAIN = 6;
/** 逾期每个月扣多少信誉。 */
export const CREDIBILITY_LATE_LOSS_PER_MONTH = 1.5;
/** 一条承诺最多扣多少信誉。 */
export const CREDIBILITY_LATE_LOSS_MAX = 25;
/** 承诺刚做出时的估值倍数提升上限（日期越激进越高）。 */
export const COMMIT_VALUATION_BOOST_MAX = 0.15;
/** 承诺对招聘速度的提升上限。 */
export const COMMIT_HIRING_BOOST_MAX = 0.2;
/** 承诺日期比“公开区间中点”早多少（比例）算最激进：激进系数 = clamp((中点 − 承诺) / (中点 · 这个值), 0, 1)。 */
export const COMMIT_AGGRESSIVE_SPAN = 0.5;
/** 承诺必须至少提前多少天做出。 */
export const COMMIT_MIN_LEAD_DAYS = 28;
/**
 * 承诺的重要性 m = min(1, 项目计划花费 / 这个值)：估值权重、兑现加分、逾期扣分都乘 m。
 * 设定值：取最小的里程碑项目「在轨加注」的计划花费（2 亿美元），里程碑级的项目 m = 1。
 */
export const COMMIT_MATERIAL_COST_USD = 2e8;

// ============================================================================
// 项目模板（计划工期与费用的游戏性部分；现实锚点在 projects.ts 里从 START 读取）
//
// 费用口径：costUsd（或 costPerSize × 规模）是「计划工期内按正常档花掉的钱」，即 日费用 × 计划工期。项目拖期时按同样的
// 日费用继续花，所以真实总花费 ≈ 计划费用 × 拖期系数（mature 中位约 2.8 倍，novel 约 10 倍，routine 约 1.4 倍）。
// 因此计划费用要按「现实的年烧钱率 × 计划工期」来定，而不是按最终总花费来定（【待核实】，见 PROGRESS）：
//   飞船复飞：4 亿 / 91 天 ≈ 16 亿美元/年，典型总花费约 11 亿；在轨加注：2 亿 / 61 天 ≈ 12 亿美元/年，典型总花费约 20 亿；
//   发射台：计划 4 亿，第一座（mature）典型约 11 亿，之后（routine）约 5.6 亿；计划工期 300 天是节奏常数（M3 的科技树让阶段一
//   快了约 4 分钟，260 → 300 天把参考世界线的中位拉回 45–55 分钟），真实工期 = 计划 × 拖期系数（第一座 mature 2–4 倍）；
//   算力卫星产线：每 1 颗/年的产能计划 200 万美元，第一条典型约 560 万（约为首颗卫星平台造价 2,000 万的 1/4），之后约 280 万。
// 地面机房与自建电源的计划费用由 projects.ts 从 START 的现实造价除以 routine 拖期的中位数得到（平均总花费对上现实造价）。
// 投资线：研发与工厂类项目都走 'projects' 线；'launchOps' 线只付每次发射，'orbitalCapex' 只付造星，'chips' 只付买芯片——
// 一条线上只有一种花钱的人，连续花钱的项目不会把整笔的发射、造星挤掉。机房与自建电源走 'groundCapex'。
// ============================================================================

/** 项目模板 id。新增模板只在这里和 projects.ts 里加。 */
export type ProjectTemplateId =
  | 'groundDataCenter'   // 地面数据中心（size = IT 功率，W）
  | 'selfPower'          // 储能配自建电源（size = 功率，W），让地面机房不等并网
  | 'starshipReflight'   // 飞船复飞能力（一次性）
  | 'orbitalRefueling'   // 在轨加注（一次性）
  | 'launchPad'          // 新增 Starship 发射台（一次性，可重复）
  | 'satelliteLine'      // 算力卫星产线（size = 年产颗数）
  | 'terafab'            // Terafab 一期（建设期读 START.tesla.terafabBuildMonths）
  | 'starshipV3'         // M4-E：Starship V3 运力升到 200 吨（一次性，阶段二起）
  | 'launchSiteExpansion' // M4-E：发射场环评扩容（可重复，阶段二起；size 不起作用）
  | 'terafabModule'      // M4-B：Terafab 模块（size = 片/月，可重复；一期完工后才能立项）
  // M4-D：月面工业（阶段三；完工效果在 lunar.ts）
  | 'lunarBase'              // 月面基地（一次性；建成后月面 Optimus 才能部署，自带种子电源）
  | 'lunarShelterTunnel'     // Boring 月面掩体（size = m³，可重复）
  | 'regolithSolarPlant'     // 月壤太阳翼产线（size = kg/年，可重复，会自复制）
  | 'regolithRadiatorPlant'  // 月壤散热板产线（size = kg/年）
  | 'regolithStructurePlant' // 月壤结构件产线（size = kg/年）
  | 'lunarSolarField'        // 月面电源（size = W，可重复；超过极地上限的部分要过月夜）
  | 'lunarStorage'           // 月面储能（size = Wh，可重复；单价锚 START 的 Megapack 价格）
  | 'massDriver'             // 质量投射器（size = 台，可重复；单台锚 START 的 1975 年暑期研究）
  | 'optimusLine'        // M4-C：Optimus 产线（size = 满产年产能，台/年；阶段二起）
  | 'rectenna'           // M4-L：整流天线（size = 直流输出 W，可重复；阶段三起，接收 GEO 上 SPS 送下来的微波）
  | 'beltTug';           // M5-A：小行星带拖船（size = 运力 kg/年，可重复；阶段三起，完工后加进 belt.tugKgPerYear）

/** 项目花的钱记在哪条支出线上（economy.COST_LINES 的子集）；也决定它占哪条投资线的预算。 */
export type ProjectCostLine = 'launchOps' | 'groundCapex' | 'orbitalCapex' | 'chips' | 'projects';

export interface ProjectTemplateBalance {
  label: string;
  slip: SlipClass;
  costLine: ProjectCostLine;
  /** 计划工期，天。null = 由 projects.ts 从 START 读（Terafab）。 */
  plannedDays: number | null;
  /** 正常档总费用，美元；null = 按 size 算（单价在 costPerSize 或 START）。 */
  costUsd: number | null;
  /** 每单位 size 的费用，美元/单位；null = 不按 size 计。 */
  costPerSize: number | null;
  /** 能否同时有多个。 */
  repeatable: boolean;
  /** 归属的经营单元（sim/ids.ts 的 UnitId；M4 起放开到全部单元）。 */
  unit: 'launch' | 'grok' | 'auto' | 'terafab' | 'starlink' | 'optimus' | 'boring' | 'neuralink';
  /** （M4）最低阶段：当前阶段低于它时不能立项（projects.handleProjectAction 校验）；不填 = 阶段一起就能立项。 */
  minPhase?: number;
  /**
   * 研发类项目（费用化）：现实里这笔钱记在经营成本里。开局就在建的这类项目，其年烧钱率已经含在 START 推出的 SpaceX 起点
   * 经营成本里，companies 据此从起点成本中扣掉，避免重复计。建设类项目（机房、发射台、产线、晶圆厂）是资本开支，为 false。
   */
  expensed: boolean;
}

/**
 * M4-B：Terafab 模块每 1 片/月产能的建设费用，美元。由一期反解：一期 168 亿美元 × TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR(1.0) ÷ 外购单价
 * (38 × 0.56 = 21.28 美元/W) ≈ 0.79 GW/年，即每 1 W/年产能花 21.28 美元；模块每 1 片/月 = 12 × CHIP_W_PER_WAFER(3e4) = 3.6e5 W/年，
 * 所以每片/月 = 21.28 × 3.6e5 = 7.6608e6 美元。模块与一期同每瓦造价；测试核对它与 START 反解一致。
 * 放在模板表前面（模板表要读它，const 不能先用后定义）；其余 M4-B 常数在文件末的「M4-B」一节。
 */
export const TERAFAB_MODULE_COST_USD_PER_WAFER_MONTH = 7.6608e6;

export const PROJECT_TEMPLATES: Readonly<Record<ProjectTemplateId, ProjectTemplateBalance>> = {
  groundDataCenter: { label: '地面数据中心', slip: 'routine', costLine: 'groundCapex', plannedDays: 182, costUsd: null, costPerSize: null, repeatable: true, unit: 'grok', expensed: false },
  selfPower: { label: '储能配自建电源', slip: 'routine', costLine: 'groundCapex', plannedDays: 182, costUsd: null, costPerSize: null, repeatable: true, unit: 'grok', expensed: false },
  starshipReflight: { label: '飞船复飞', slip: 'mature', costLine: 'projects', plannedDays: 91, costUsd: 4e8, costPerSize: null, repeatable: false, unit: 'launch', expensed: true },
  orbitalRefueling: { label: '在轨加注', slip: 'novel', costLine: 'projects', plannedDays: 61, costUsd: 2e8, costPerSize: null, repeatable: false, unit: 'launch', expensed: true },
  launchPad: { label: 'Starship 发射台', slip: 'mature', costLine: 'projects', plannedDays: 300, costUsd: 4e8, costPerSize: null, repeatable: true, unit: 'launch', expensed: false },
  satelliteLine: { label: '算力卫星产线', slip: 'mature', costLine: 'projects', plannedDays: 120, costUsd: null, costPerSize: 2e6, repeatable: true, unit: 'starlink', expensed: false },
  terafab: { label: 'Terafab 一期', slip: 'mature', costLine: 'projects', plannedDays: null, costUsd: null, costPerSize: null, repeatable: false, unit: 'terafab', expensed: false },
  // M4-E：设定值，待核：见 M4 研究清单 R-2（V3/V4 运力没有一手目标，M4_DATA.json 第 12 项；200 吨取自 START.spacex.starshipPayloadTarget）
  starshipV3: { label: 'Starship V3（200 吨运力）', slip: 'mature', costLine: 'projects', plannedDays: 365, costUsd: 3e9, costPerSize: null, repeatable: false, unit: 'launch', minPhase: 2, expensed: true }, // M4-E
  launchSiteExpansion: { label: '发射场环评扩容', slip: 'mature', costLine: 'projects', plannedDays: 240, costUsd: 1e9, costPerSize: null, repeatable: true, unit: 'launch', minPhase: 2, expensed: false }, // M4-E
  // M4-B：Terafab 模块。size = 晶圆产能，片/月；每片/月的造价与一期同每瓦。一期完工后才能立项（projects.handleProjectAction 校验）。
  terafabModule: { label: 'Terafab 模块', slip: 'mature', costLine: 'projects', plannedDays: 300, costUsd: null, costPerSize: TERAFAB_MODULE_COST_USD_PER_WAFER_MONTH, repeatable: true, unit: 'terafab', minPhase: 2, expensed: false }, // M4-B
  // M4-D：月面工业（阶段三起才能立项）。费用与工期都是设定值，没有现实锚点（待核）；数字写在这里，因为这张表在下面
  // 「M4-D」小节之前求值，引用不到那里的常数。按设计第 11 节阶段三的量级定（末年月面约 3,500 万吨/年、投射器约 32 台）：
  //   月面基地 100 亿美元；掩体 5,000 美元/m³（约为地球 Loop 隧道每 m³ 造价的 3 倍，Boring 出钱）；
  //   月壤三条产线 20 美元 /（kg/年）（起步买 100 万吨/年 的种子产能约 200 亿美元，之后靠自复制）；月面电源 2 美元/W
  //   （远高于月面物料上轨道的每瓦代价，免得直接花钱堆月面电源过 10 TW 门槛）；储能单价在 projects.ts 由 START 的
  //   Megapack 价格算（null）；质量投射器每台 30 亿美元（M4_DATA.json 第 14 项：本体约 1,000 吨，二手；× 月面到位约
  //   3,000 美元/kg，推算）。全部按“首个 mature、之后 routine”拖期。
  lunarBase: { label: '月面基地', slip: 'mature', costLine: 'projects', plannedDays: 180, costUsd: 1e10, costPerSize: null, repeatable: false, unit: 'launch', minPhase: 3, expensed: false },
  lunarShelterTunnel: { label: '月面掩体', slip: 'mature', costLine: 'projects', plannedDays: 120, costUsd: null, costPerSize: 5e3, repeatable: true, unit: 'boring', minPhase: 3, expensed: false },
  regolithSolarPlant: { label: '月壤太阳翼产线', slip: 'mature', costLine: 'projects', plannedDays: 150, costUsd: null, costPerSize: 20, repeatable: true, unit: 'launch', minPhase: 3, expensed: false },
  regolithRadiatorPlant: { label: '月壤散热板产线', slip: 'mature', costLine: 'projects', plannedDays: 150, costUsd: null, costPerSize: 20, repeatable: true, unit: 'launch', minPhase: 3, expensed: false },
  regolithStructurePlant: { label: '月壤结构件产线', slip: 'mature', costLine: 'projects', plannedDays: 150, costUsd: null, costPerSize: 20, repeatable: true, unit: 'launch', minPhase: 3, expensed: false },
  lunarSolarField: { label: '月面电源', slip: 'mature', costLine: 'projects', plannedDays: 120, costUsd: null, costPerSize: 2, repeatable: true, unit: 'launch', minPhase: 3, expensed: false },
  lunarStorage: { label: '月面储能', slip: 'mature', costLine: 'projects', plannedDays: 120, costUsd: null, costPerSize: null, repeatable: true, unit: 'launch', minPhase: 3, expensed: false },
  massDriver: { label: '质量投射器', slip: 'mature', costLine: 'projects', plannedDays: 240, costUsd: null, costPerSize: 3e9, repeatable: true, unit: 'launch', minPhase: 3, expensed: false },
  // M4-C：Optimus 产线。费用按规模 × OPTIMUS_CAPEX_PER_UNIT_YEAR（在 projects.templateCostUsd 里算：那个常数定义在本文件后面，
  // 这里引用会撞上暂时性死区）；计划工期 180 天是节奏常数；第一条按 mature 拖期，之后 routine（与卫星产线同一套规则）。
  optimusLine: { label: 'Optimus 产线', slip: 'mature', costLine: 'projects', plannedDays: 180, costUsd: null, costPerSize: null, repeatable: true, unit: 'optimus', minPhase: 2, expensed: false },
  // M4-L：整流天线（阶段三起；完工效果在 sps.ts：加 orbital.sps.rectennaW）。size = 直流输出 W；单价 RECTENNA_COST_PER_W 在文件末的「M4-L」一节，
  // 由 projects.templateCostUsd 读（本表在那一节之前求值，引用会撞上暂时性死区）。计划工期 365 天是设定值（1978 年参考系统没有给整流天线的
  // 工期，按大型地面电力工程取一年）；第一座按 mature 拖期，之后 routine。钱记地面投资线（地面电力设施，与自建电源同一条）。
  rectenna: { label: '整流天线', slip: 'mature', costLine: 'groundCapex', plannedDays: 365, costUsd: null, costPerSize: null, repeatable: true, unit: 'launch', minPhase: 3, expensed: false },
  // M5-A（W-3）：小行星带拖船。size = 运力 kg/年（地月空间 → 2.7 AU，种子与配套共用；快速航线每 kg 占 BELT_FAST_COST_MULT 倍）。
  // 阶段三起就能立项（阶段三末预发种子要它）；单价与计划工期是占位（没有现实锚点），M5 I5a 定标：单价 20 → 5 美元 /（kg/年）、
  // 工期 180 → 120 天（拖船项目的用时与规模无关，日花费 = 总价 ÷ 工期，人手需求按日花费算；原值下阶段四开头一艘 1e12 kg/年的拖船
  // 要 3 年多、2×10¹³ 美元，人手卡死，阶段四到 55 分钟以上）；数字写在这里，因为这张表在「M5-A」小节之前求值。完工效果在 belt.ts（已完工的 beltTug 规模之和 = belt.tugKgPerYear）。
  beltTug: { label: '小行星带拖船', slip: 'mature', costLine: 'projects', plannedDays: 120, costUsd: null, costPerSize: 5, repeatable: true, unit: 'launch', minPhase: 3, expensed: false },
};

/**
 * 开局就在建的项目（设定值）。现实里这几件事 2026 年底都在做：飞船复飞和在轨加注是 Starship 的下两个节点，
 * AI1 的首飞目标是 2027 年 Q4（要有一条小产线），Colossus 还在扩建（规模没有公开数字，这里取 1 GW、自带电源）。
 * progress 是开局时已完成的计划工作量比例（0–1）。拖期系数照常在开局抽样、隐藏。
 */
export const PROJECTS_AT_START: readonly {
  template: ProjectTemplateId; size: number; powerSource: 'grid' | 'self' | null; progress: number;
}[] = [
  { template: 'starshipReflight', size: 1, powerSource: null, progress: 0 },
  { template: 'orbitalRefueling', size: 1, powerSource: null, progress: 0 },
  { template: 'satelliteLine', size: 200, powerSource: null, progress: 0 },
  { template: 'groundDataCenter', size: 1e9, powerSource: 'self', progress: 0.4 },
];

// ============================================================================
// 地面算力与并网
// ============================================================================

/** 并网排队时长的 90% 区间相对中位数（START.world.gridQueueMedianYears）的倍数。 */
export const GRID_QUEUE_SPREAD: readonly [number, number] = [0.4, 2.0];
/** 自建电源每瓦配多少小时的储能（造价 = 燃气电厂每瓦造价 + 这个小时数 × Megapack 每 Wh 价格，两个价格在 START）。 */
export const SELF_POWER_STORAGE_HOURS = 1;

// ============================================================================
// 发射
// ============================================================================

/** 开局时的 Starship 飞船、助推器数量（START 没有机队数据；游戏性设定）。 */
export const STARSHIP_START_SHIPS = 2;
export const STARSHIP_START_BOOSTERS = 2;
/** 新造一艘飞船 / 一枚助推器的工期，天。 */
export const STARSHIP_BUILD_DAYS = 120;
/** 复飞解锁之后单个发射台的最短周转，天（加注、发射台翻修）。 */
export const PAD_TURNAROUND_DAYS_REUSE = 21;
/** 每次 Starship 飞行的基础失败概率（第一次复飞前）。 */
export const STARSHIP_FAILURE_P0 = 0.08;
/** 失败概率随累计飞行的学习：p = p0 · (1 + n / N_half)^(−1)。 */
export const STARSHIP_FAILURE_HALF_FLIGHTS = 20;
/** 失败后的停飞调查，天。 */
export const STARSHIP_STAND_DOWN_DAYS = 60;
/** 一艘飞船的设计复用上限（达到后退役）。 */
export const STARSHIP_MAX_FLIGHTS = 100;
/**
 * 一次在轨加注任务占用的飞行次数（都不带载荷）。阶段一要的是船对船的转移演示：一艘目标船加一艘油船，共 2 次。
 * 灌满一艘登月飞船要的油船次数各方说法是 4–22 次，留给以后的阶段。
 */
export const REFUEL_MISSION_FLIGHTS = 2;

// ============================================================================
// 在轨算力（卫星质量配比）
// ============================================================================

/** 平台（结构、姿控、通信）占整星质量的比例（设定值，没有公开数据）。默认卫星设计由 orbital.ts 从 START 的 AI1 数字推出。 */
export const SAT_BUS_MASS_SHARE = 0.15;
/**
 * 卫星平台成本的学习率（Wright 定律，累计产量每翻一倍降多少）。设定值，取锂电的 20%。
 * 第一颗的平台成本不在这里：它由“起点时在轨算力的造价约为地面的 4 倍”（START.world.spaceComputeCostRatio）反推。
 */
export const SAT_BUS_LEARNING_RATE = 0.2;
/** 配比滑杆的最小份额（防止某项为零）。 */
export const SAT_MIN_SHARE = 0.05;
/** 卫星年退化率（辐射、故障），1/年。 */
export const SAT_DEGRADATION_PER_YEAR = 0.03;

// ============================================================================
// 芯片
// ============================================================================

/** 外购芯片配额每年的增长倍数（跟随台积电 CoWoS 扩产的游戏化）。 */
export const CHIP_QUOTA_GROWTH_PER_YEAR = 1.35;
/** Terafab 投产后头几个季度的良率爬坡：从这个比例线性升到 1。 */
export const TERAFAB_YIELD_START = 0.3;
/** 良率爬坡时长，天。 */
export const TERAFAB_RAMP_DAYS = 364;
/** Terafab 由 Tesla 出资的比例（其余 SpaceX；合资，游戏性设定）。 */
export const TERAFAB_TESLA_SHARE = 0.5;

// ============================================================================
// 算力分配、租约与 Grok
// ============================================================================

/** 开局非出租算力里用于训练的比例（其余跑服务）。START 没有拆分数据，游戏性设定。 */
export const GROK_TRAIN_SHARE_START = 0.5;
/** 扩散速度 λ：落后者每年追回差距的比例，1/年（PLAN「玩家的 Grok 与前沿」）。 */
export const DIFFUSION_LAMBDA = 1.0;
/**
 * 开局落后前沿的那段差距（START.spacex.grokGapToFrontier，v1.1 起按 Epoch 能力指数推算为 1.3 个量级）里，有多少算在软件效率上。
 * 软件上的差距靠扩散每年追回 λ 倍；其余算在训练算力的规模上，只能靠多投训练算力追。
 */
export const GROK_GAP_SOFTWARE_SHARE = 0.5;
/** 落后前沿时的价格折扣：每落后 1 个量级，价格乘这个数。 */
export const PRICE_FACTOR_PER_OOM_BEHIND = 0.5;
/**
 * 车队和机器人数据把通用机器人门槛对自己降低的最大量级（PLAN「协同机制」数据飞轮）。
 * @deprecated 没有读者：门槛目前不随车队数据下降（M4 的 Optimus 能力系数只看玩家自己的 G）。没有排进 M5 的计划，留着备查。
 */
export const DATA_FLYWHEEL_MAX_OOM = 0.5;
/** 租约到期时续约的价格倍数，都相对当时的现货价：renew = 按现货价续约；raise = 租户能接受的溢价（“要求维持高价”的接受概率见 compute.ts）。 */
export const LEASE_RENEW_PRICE_FACTORS = { renew: 1.0, raise: 1.3 } as const;
/** 租约到期前多少天弹出决策。 */
export const LEASE_DECISION_LEAD_DAYS = 91;

// ============================================================================
// 融资、合并与关联交易
// ============================================================================

/** 增发折价的基础值（相对市值）。 */
export const EQUITY_DISCOUNT_BASE = 0.05;
/** 信誉每低于 100 一分，增发折价多加多少。 */
export const EQUITY_DISCOUNT_PER_CRED_POINT = 0.002;
/** 增发折价的上限（设定值）。 */
export const EQUITY_DISCOUNT_MAX = 0.9;
/**
 * 单季度增发上限占市值的比例。0.5%：SpaceX 开局一个季度约 90 亿美元、一年约 360 亿，与它一年的经营现金流同量级，
 * 能缓一口气但撑不起全部扩张（M2 改自 3%：那样一个季度能拿 500 多亿，比全年经营现金流还多，增发成了无脑选项）。
 */
export const EQUITY_MAX_PER_QUARTER_SHARE = 0.005;
/** 债务上限占市值的比例。 */
export const DEBT_MAX_SHARE_OF_MARKET_CAP = 0.15;
/** 私募轮（Neuralink、Boring）单轮上限占估值的比例。 */
export const PRIVATE_ROUND_MAX_SHARE = 0.1;
/** 合并审查期的 90% 区间，天（PLAN：6–12 个月；审查期内不能增发和并购）。 */
export const MERGER_REVIEW_DAYS: readonly [number, number] = [182, 364];
/** 未合并时 Tesla 与 SpaceX 之间关联交易的年度额度，美元。 */
export const RELATED_PARTY_LIMIT_USD_PER_YEAR = 5e9;
/** 超额部分的罚金比例。 */
export const RELATED_PARTY_FINE_SHARE = 0.1;
/** 一次关联交易诉讼扣的信誉。 */
export const RELATED_PARTY_CREDIBILITY_HIT = 5;

// ============================================================================
// 事件
// ============================================================================

/**
 * 董事会的间隔，现实分钟（M4 修复 G2，调度方 R-36：董事会按现实分钟排）。events.ts 按排期当时所在阶段的流速
 * （pacing.daysForMinutes，倍速 ×1）折成游戏日：阶段一、二 = 一个季度 91 天（3 × 364/12 在浮点上正好是 91，逐位不变），阶段三 182 天，
 * 阶段四 273 天，阶段五起 364 天。写成“一季度 ÷ 基础流速”，换算回来是精确的季度天数。
 */
export const BOARD_INTERVAL_MINUTES = DAYS_PER_QUARTER / BASE_DAYS_PER_MINUTE;
/**
 * 模型发布事件的平均间隔，游戏日（R-36 拍板：仍按游戏日，不随阶段流速变——发布节奏决定玩家的 Grok 多快跟上前沿，是游戏机制，
 * 改它会改世界结局；“发布决策”与“模型更新”拆开留给 M5）。
 * 世界模型 v1.5 后 120 → 130（平衡子代理，2026-12-08）：认知部署改成 Bass 形，COG90 等部署里程碑推迟（参考线 2039.2 → 2046.7），
 * 阶段三的年终预测题一再重开同一道（COG90 每 3 年问一次）。参考线种子 1–20 的阶段三平均每局多 1.65 个决策（v1.4 44.65 → 46.30），
 * 决策间隔 0.93 → 0.87 分钟。发布决策是阶段三里最密的定期决策（按游戏日排，2 倍流速下约 2 分钟一个），放稀约 8%（同样的个数），
 * 间隔回到 0.92（种子 1 0.88 → 0.97，m4-fix-g2 守 0.9）。阶段一、二同样稀约 8%（1.23 → 1.26、1.03 → 1.04 分钟，仍在 1–2 分钟内）。
 */
export const MODEL_RELEASE_INTERVAL_DAYS = 130;
/** 目标决策密度：现实分钟/个（PLAN：每 1–2 分钟一个）。 */
export const DECISION_DENSITY_MINUTES: readonly [number, number] = [1, 2];

// ============================================================================
// 开局设定（游戏性；起点的现实数据在 start2027.ts）
// ============================================================================

/** 开局的资本分配份额（董事会可改；键与 economy.CAPEX_LINES 相同，之和为 1）。 */
export const CAPITAL_ALLOCATION_START = { launch: 0.2, ground: 0.25, orbital: 0.2, chips: 0.15, research: 0.1, projects: 0.1 } as const;
/** 开局时新芯片在地面与在轨之间的分配份额（AI1 首飞前全给地面）。 */
export const CHIP_SPLIT_START = { ground: 1, orbital: 0 } as const;
/** 开局时 Starship 运力在算力卫星与 Starlink 之间的份额。 */
export const LAUNCH_MANIFEST_START = { orbitalCompute: 0, starlink: 1, lunarCargo: 0 } as const;
/** 开局时 Neuralink 等级（PLAN：1 级“意念操控”已在人体实现）。 */
export const NEURALINK_START_LEVEL = 1;
/** 资金压力的平滑时间常数，天。 */
export const FUNDING_SMOOTH_DAYS = 30;
/** 瓶颈提示：利用率达到这个值才算“正在卡”。 */
export const BOTTLENECK_BIND_UTILIZATION = 0.9;

// ============================================================================
// M2 各实现包新增的常数（每个包只往自己的小节里加；用 Edit 小范围追加，不要整文件重写）
// ============================================================================

// ---- S1：经济、公司、事件 ----

/**
 * 资本计划的花钱松紧档。每天的可支配预算 B = max(0, 平滑经营现金流 + 现金 × 动用比例 / 364)（美元/日）：
 * 保守只花经营现金流；均衡每年动用现金储备的一半；激进每年动用 125%（现金按指数衰减，不会一步花光，但很快见底）。
 */
export type CapitalStance = 'conservative' | 'balanced' | 'aggressive';
export const STANCE_RESERVE_DRAW_PER_YEAR: Readonly<Record<CapitalStance, number>> = { conservative: 0, balanced: 0.5, aggressive: 1.25 };
export const STANCE_LABELS: Readonly<Record<CapitalStance, string>> = { conservative: '保守', balanced: '均衡', aggressive: '激进' };
/** 开局的松紧档。 */
export const CAPITAL_STANCE_START: CapitalStance = 'balanced';
/**
 * 董事会可选的资本计划（份额之和为 1，键同 economy.CAPEX_LINES）。份额只在钱不够分的时候起作用。
 * 计划之间的取舍：份额决定钱紧时谁先拿到钱，松紧档决定现金储备烧得多快（激进 → 一两年内见底，之后只剩经营现金流）。
 */
export const CAPITAL_PLANS: Readonly<Record<string, {
  label: string; stance: CapitalStance;
  shares: { launch: number; ground: number; orbital: number; chips: number; research: number; projects: number };
}>> = {
  groundFirst: { label: '地面算力优先', stance: 'balanced', shares: { launch: 0.1, ground: 0.35, orbital: 0.1, chips: 0.25, research: 0.1, projects: 0.1 } },
  launchFirst: { label: '发射与复用优先', stance: 'balanced', shares: { launch: 0.4, ground: 0.15, orbital: 0.15, chips: 0.1, research: 0.1, projects: 0.1 } },
  orbitalBet: { label: '全力押注轨道', stance: 'aggressive', shares: { launch: 0.3, ground: 0.05, orbital: 0.35, chips: 0.15, research: 0.1, projects: 0.05 } },
  conserve: { label: '收紧开支、保现金', stance: 'conservative', shares: { launch: 0.25, ground: 0.2, orbital: 0.15, chips: 0.15, research: 0.1, projects: 0.15 } },
};
/** 各投资线的额度桶最多攒多少天的额度（一次约 1 亿美元的发射靠它攒出来）。 */
export const BUDGET_BUCKET_DAYS = 90;
/** 开局时各线额度桶里预存多少天的份额额度。 */
export const BUDGET_START_DAYS = 30;
/** 整笔支出（trySpendExact）没付成时，记进需求的是 金额 / 这个天数（按天摊，免得每天重试把需求虚增成整笔）。 */
export const BUDGET_LUMP_DAYS = 30;
/** 经营现金流（预算、杠杆用）的平滑时间常数，天。 */
export const OCF_SMOOTH_DAYS = 91;
/** 年化营收（市值用）的平滑时间常数，天。 */
export const REVENUE_SMOOTH_DAYS = 91;
/** 市值向目标值靠拢的时间常数，天（避免逐日乱跳）。 */
export const MARKET_CAP_SMOOTH_DAYS = 30;
/** 估值倍数的信誉系数：信誉 0 时是信誉 100 时的这个比例（中间线性），再除以开局信誉处的值，使开局系数为 1。 */
export const VALUATION_CRED_FLOOR = 0.5;
/** 投资寒冬：估值倍数乘这个数；增发折价多加；发债利率多加。 */
export const WINTER_VALUATION_FACTOR = 0.6;
export const WINTER_EQUITY_EXTRA_DISCOUNT = 0.1;
export const WINTER_DEBT_SPREAD = 0.03;
/**
 * 增发压价：增发金额每占市值 1%，市值的“增发压力系数”下降 这个数 %（市场把增发读成缺钱的信号），
 * 之后按 EQUITY_OVERHANG_DAYS 的时间常数恢复。系数下限 EQUITY_OVERHANG_FLOOR。
 */
export const EQUITY_PRICE_IMPACT = 3;
export const EQUITY_OVERHANG_DAYS = 182;
export const EQUITY_OVERHANG_FLOOR = 0.5;
/**
 * 杠杆 = 债务 / 年化经营现金流。杠杆超过 DEBT_SPREAD_FREE_LEVERAGE 后，每多一倍利率加 DEBT_SPREAD_PER_TURN
 * （利差加在全部债务上，按浮动利率处理），最多加 DEBT_SPREAD_MAX；发债后杠杆不能超过 DEBT_MAX_LEVERAGE。
 * 取值让杠杆到上限 3.5 倍时、开局信誉下的利率约 12.6%，与 XAI 担保票据的 12.5% 同档。
 */
export const DEBT_SPREAD_FREE_LEVERAGE = 1.5;
export const DEBT_SPREAD_PER_TURN = 0.02;
export const DEBT_SPREAD_MAX = 0.1;
export const DEBT_MAX_LEVERAGE = 3.5;

/** 每解锁一档 Tesla 薪酬方案加的信誉。 */
export const COMP_TIER_CREDIBILITY_GAIN = 3;
/** Robotaxi 每辆车每年的净收入，美元/年（只对超出起点车队的增量记账）。设定值，待核实来源。 */
export const ROBOTAXI_REVENUE_PER_VEHICLE_YEAR = 5e4;
/** FSD 订阅月费，美元/月（只对超出起点订阅数的增量记账）。设定值，待核实来源。 */
export const FSD_PRICE_USD_PER_MONTH = 99;
/** FSD 活跃订阅的自然年增长率，1/年（连续复利）。设定值，待核实来源。 */
export const FSD_SUBSCRIBER_GROWTH_PER_YEAR = 0.15;
/** Cybercab、Optimus 产量爬坡：每年最多乘这个倍数（朝 setUnitTarget 的目标爬，没设目标时维持现产量）。 */
export const UNIT_RAMP_FACTOR_PER_YEAR = 3;
/** Optimus 产线的年产能上限，台/年。设定值，待核实来源（Cybercab 的上限读 START 的设计产能）。 */
export const OPTIMUS_CAPACITY_PER_YEAR = 1e6;
/** 扩产的资本开支：每增加 1 辆/年的 Cybercab 产能、1 台/年的 Optimus 产能，Tesla 要花多少美元。设定值，待核实来源。 */
export const CYBERCAB_CAPEX_PER_UNIT_YEAR = 1e4;
export const OPTIMUS_CAPEX_PER_UNIT_YEAR = 2e4;
/** 模型发布间隔的抖动：间隔 = MODEL_RELEASE_INTERVAL_DAYS × (1 ± 这个比例) 的均匀分布。 */
export const MODEL_RELEASE_JITTER = 0.25;

// ---- S2：项目、发射、在轨 ----

/**
 * 承诺带来的估值、招聘提升：每条未到期的承诺贡献一个权重 w = 这个值 + (1 − 这个值) × 激进系数，
 * 多条承诺合成 1 − Π(1 − w)，再乘 COMMIT_VALUATION_BOOST_MAX / COMMIT_HIRING_BOOST_MAX（所以总提升有上限，叠加递减）。
 */
export const COMMIT_BOOST_BASE_WEIGHT = 0.25;
/** 项目节点决策：按计划工作量完成到这个比例（公开进度）时，对有取舍的项目弹一次决策。 */
export const PROJECT_MILESTONE_PROGRESS = 0.5;
/** 项目节点决策里“推迟承诺”立刻扣的信誉（比逾期几个月便宜，但是确定的）。 */
export const MILESTONE_DELAY_CREDIBILITY_COST = 3;

/**
 * 同时在造的 Starship 飞船 / 助推器的上限（各自计；造船不单独花钱，成本摊在每次飞行里）。设定值。
 * M4-I 改 3 → 12（本小节属 M2 的 S2；索引见「M4-I」小节）：机队的稳态飞行上限 ≈ 上限 × 364 / STARSHIP_BUILD_DAYS × STARSHIP_MAX_FLIGHTS，
 * 取 3 时约 910 次/年，阶段二末年要约 2,750 次（设计第 11 节，200 吨），而第 11 节没算机队；参考线种子 1 的阶段二从 2034 年起就被
 * 机队卡在每年约 940 次（发射台上限已到 2,400）。取 12 约 3,600 次/年，每年能多造约 36 艘。阶段一的发射只受发射台周转限制，
 * 参考线 20 个种子的阶段一逐位不变（复飞以前每次飞行耗一艘，那时发射台一年只够飞约 6 次）。
 */
export const STARSHIP_BUILD_SLOTS = 12;
/** 回收后的飞船、助推器再次可用前的检修天数（复飞解锁后的飞船；助推器从开局就回收复用）。设定值。 */
export const STARSHIP_VEHICLE_TURNAROUND_DAYS = 14;
/**
 * 机队目标：在“周期内要飞的次数”之外多备几艘。
 * M4-I 改 1 → 6（本小节属 M2 的 S2；索引见「M4-I」小节）：飞船飞满 STARSHIP_MAX_FLIGHTS 次退役，补的船要造 STARSHIP_BUILD_DAYS 天，
 * 退役到补上之间机队缺的船 ≈ 年飞行 / 100 × 120 / 364，阶段二末年约 2,000 次/年时约 6.6 艘；只备 1 艘时，阶段二同一批造的船
 * 一起到寿（参考线种子 11：2036–2037 年 40 多艘集中退役），机队撑不起发射台的上限，最后一年半被机队卡住。造船不单独花钱，
 * 多备几艘只是早造。阶段一：复飞以前每次飞行耗一艘，多备的船让飞行不等造船，参考线阶段一个别种子快零点几分钟（仍在 45–55 内）。
 */
export const STARSHIP_SPARE_VEHICLES = 6;
/** 发射压力：待发射的算力卫星按多少天发完折成年需求（kg/年）。 */
export const LAUNCH_BACKLOG_CLEAR_DAYS = 182;
/** 发射异常决策“加钱加快复飞”：停飞缩短到这个比例；要多付这么多次飞行的成本；之后几次飞行的失败概率乘这个数。 */
export const ANOMALY_EXPEDITE_STANDDOWN_FACTOR = 1 / 3;
export const ANOMALY_EXPEDITE_COST_FLIGHTS = 1;
export const ANOMALY_EXPEDITE_RISK_MULT = 2;
/** “加快复飞”的风险倍数持续的飞行次数。 */
export const ANOMALY_RISK_FLIGHTS = 5;
/**
 * 发射异常决策“彻底整改”：停飞延长到这个倍数；换来的可靠性相当于多攒这么多次飞行的经验，永久记在失败概率的学习曲线上
 * （p = p0 / (1 + (飞行数 + 等效飞行数) / N_half)）。取 2 × STARSHIP_FAILURE_HALF_FLIGHTS：
 * 飞得少、失败多的早期，整改以后少出的事故比多停的 60 天值；飞到上百次以后收益很小。
 * 原先的设定是“之后 5 次飞行失败概率减半”，换不回多停的 60 天，是个没人会选的选项。
 */
export const ANOMALY_OVERHAUL_STANDDOWN_FACTOR = 2;
export const ANOMALY_OVERHAUL_LEARNING_FLIGHTS = 40;

/** FCC 部署期限：提前多少天记一条提醒日志。 */
export const FCC_WARN_LEAD_DAYS = 364;
/** 卫星产线实际产出（压力读数用）的平滑时间常数，天。 */
export const ORBITAL_BUILD_SMOOTH_DAYS = 30;

// ---- S3：芯片、地面、算力、Grok ----

/** 超出外购配额的订单：最多能多拿配额的这个比例（加价从别处挤货）。游戏性设定。 */
export const CHIP_OVER_QUOTA_MAX_SHARE = 0.5;
/** 超配额部分的单价倍数。游戏性设定。 */
export const CHIP_OVER_QUOTA_PREMIUM = 1.5;
/**
 * 库存超过这么多天的到货量（订单 + 自产）时暂停到货（合同顺延，不再付钱），免得买来装不上的芯片把现金烧光。游戏性设定。
 * M4 修复 G1（R-31）：先停外购（库存够这么多天的外购到货量）；Terafab 按需减产，只产到“够这么多天的全部到货量”那条线为止
 * （当天产出 = min(产能 / 364, 线 − 库存)，chips.stepChips），不再整天开停。
 */
export const CHIP_INVENTORY_MAX_DAYS = 91;
/**
 * 按 split 给某个目的地预留的芯片最多压多少天的到货能力（配额 × (1 + 超配额份额) + Terafab 产能）× 份额；超出的部分变成谁都能领
 * （份额 > 0 的目的地）的公共库存。M4 修复 G1 另加上限 CHIP_RESERVE_MAX_LINE_SHARE（「M4-B」一节）。
 */
export const CHIP_RESERVE_HOLD_DAYS = 28;
/** 芯片压力：已建和在建机房里还空着的机位按多少年装满折成年需求（W/年）。 */
export const CHIP_DEMAND_HORIZON_YEARS = 1;
/**
 * Terafab 一期的产能折算：每 1 美元建厂投资，满良率时每年产出多少美元的芯片（按外购单价计）。
 * 设定值，待核实来源（晶圆厂的资产周转率大致在 0.5–1.5 之间）。取 1 时一期 168 亿美元 ≈ 0.79 GW/年。
 */
export const TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR = 1.0;
/** 自产芯片的单位成本相对外购单价的比例（没有供应商毛利）。设定值，待核实来源。 */
export const TERAFAB_UNIT_COST_SHARE = 0.5;
/**
 * 自建电源（燃气轮机 + 储能）每年能新增的功率上限，W/年（燃气轮机供货与许可）。设定值，待核实来源。
 * 取值让阶段一的瓶颈顺序是“先资金、后电力”：开局一年约 1 GW 的地面扩建主要受钱限制，钱松了以后撞上这个上限。
 */
export const SELF_POWER_MAX_W_PER_YEAR_START = 1.5e9;
/** 自建电源年上限每年的增长倍数（涡轮机扩产）。设定值，待核实来源。 */
export const SELF_POWER_CAP_GROWTH_PER_YEAR = 1.25;
/** 世界层电力封顶（reading.powerCapBinds）时，新进并网队列的排队时长乘这个数。游戏性设定。 */
export const GRID_QUEUE_POWERCAP_FACTOR = 1.5;
/** 现货租金 = START 年化总成本 × 稀缺加成。起点的稀缺加成（设定值，PLAN/M2 说明给的约 1.75）。 */
export const SPOT_SCARCITY_BASE = 1.75;
/** 世界层电力封顶时，稀缺加成再乘这个数。游戏性设定。 */
export const SPOT_SCARCITY_POWERCAP_FACTOR = 1.3;
/** 投资寒冬时，现货租金乘这个数。游戏性设定。 */
export const SPOT_WINTER_FACTOR = 0.6;
/**
 * 现货市场能吃下的玩家算力：全球 AI 用电（读数 aiPowerGW）的这个比例，W。设定值。
 * 依据（二手转述，待核实）：2026 年专做算力出租的几家（CoreWeave 约 1.7 GW、Crusoe 约 1 GW 等）在运合计约 3 GW，
 * 约占全球 AI 用电（35 GW）的一成；这里取玩家最多能在不压价的情况下拿到其中三成。
 */
export const SPOT_MARKET_SHARE_OF_WORLD_AI_POWER = 0.03;
/**
 * Grok 服务的需求上限：起点时是起点服务收入的这个倍数（开局服务算力不够用）。游戏性设定。
 * 原 1.5（M2）。世界模型 v1.4 后参考线 G_AGI 3.86 → 5.72，c_j(G) 在 logit 上的斜率从约 1.5 降到约 1.0，开局落后 1.3 个量级时的触达比例
 * 从世界的 13–17% 升到 26–35%；需求合计仍钉在 余量 × 起点服务收入，于是校准出的前沿价格比例 P 从 0.31 掉到 0.15（markets.test 的 0.2–0.4 之外）。
 * 2.25 时 P ≈ 0.23。服务收入受算力限制（capacity 按起点每 FLOP 收入定，不含 P），所以它几乎不改游戏节奏（平衡包 v1.4）。
 */
export const SERVE_DEMAND_HEADROOM_START = 2.25;
/** 续约（或涨价成功）后新合同的期限，天。游戏性设定。 */
export const LEASE_RENEW_TERM_DAYS = 728;
/**
 * “要求维持高价”时租户接受的概率 = min(LEASE_RAISE_ACCEPT_MAX, (现货价 × LEASE_RENEW_PRICE_FACTORS.raise / 要价)^这个指数)。
 * 要价 = max(旧合同单价, 现货价 × raise)。游戏性设定。
 */
export const LEASE_RAISE_ELASTICITY = 2;
export const LEASE_RAISE_ACCEPT_MAX = 0.9;
/** Grok 研究支出的起点值，美元/年（研究人员与研究算力以外的开销）。设定值，待核实来源。 */
export const GROK_RESEARCH_USD_PER_YEAR_START = 5e9;
/** 训练算力的平滑时间常数，天（模型能力反映一轮训练累积的算力，不随当天的分配跳变）。游戏性设定。 */
export const GROK_TRAIN_SMOOTH_DAYS = 91;
/** 模型发布决策“再训一轮”：推迟的天数，和额外软件效率（OOM）的均匀分布区间（用 'grokBonus' 流抽）。游戏性设定。 */
export const GROK_EXTRA_TRAIN_DAYS = 56;
export const GROK_EXTRA_TRAIN_BONUS_OOM: readonly [number, number] = [0, 0.2];

// ---- 策略与节奏（第二波）----

// 默认策略（policy.ts）的阈值。它们描述的是“合理的普通玩家”怎样读界面上的数，不是世界的参数；
// 改它们会改自动玩家的行为，从而改节奏测试的结果（tests/pacing.test.ts）。

/** 资金“紧”：资金压力的利用率（各投资线想花的 / 预算能给的，见 economy.ts）超过这个值。 */
export const POLICY_CASH_TIGHT_RATIO = 1.0;
/** 现金“少”：受管资金池的现金不到这么多天的日预算。少且紧时才融资。 */
export const POLICY_CASH_LOW_DAYS = 182;
/** 现金“多”：超过这么多天的日预算，而钱又紧（额度不够花）时，董事会改用激进档动用储备。 */
export const POLICY_CASH_RICH_DAYS = 365;
/** 现金“告急”：不到这么多天的日预算时，董事会改用保守档。 */
export const POLICY_CASH_CRITICAL_DAYS = 91;
/** 每次发债借走剩余额度的这个比例；利率高于 POLICY_DEBT_MAX_RATE 时不借。 */
export const POLICY_DEBT_DRAW_SHARE = 0.25;
export const POLICY_DEBT_MAX_RATE = 0.11;
/** 每次增发用掉本季度剩余增发额度的这个比例（只在发债借不到时用）。 */
export const POLICY_EQUITY_DRAW_SHARE = 0.5;
/** 资本份额按各线近期需求的比例重设；每条线至少这个份额；与现行份额相差超过 POLICY_ALLOCATION_HYSTERESIS 才改。 */
export const POLICY_ALLOCATION_FLOOR = 0.03;
export const POLICY_ALLOCATION_HYSTERESIS = 0.1;
/**
 * 卫星产线的规划：按“在轨算力离阶段一门槛还差多少颗卫星 ÷ 这么多年”定年产目标（玩家给自己定的公开计划期）。
 * 产线每次扩产至少 POLICY_LINE_MIN_STEP 颗/年；同时最多一个扩产项目在建。
 */
export const POLICY_SAT_PLAN_YEARS = 1.5;
/** 钱富余时的计划期（更激进地扩产）。 */
export const POLICY_SAT_PLAN_YEARS_RICH = 1.0;
/** 钱富余：资金利用率低于这个值（且现金超过 POLICY_CASH_RICH_DAYS 天的日预算）。 */
export const POLICY_CASH_RICH_UTIL = 0.8;
/** 钱富余时，机房和发射台的同时在建上限各多几个。 */
export const POLICY_RICH_EXTRA_CONCURRENT = 1;
export const POLICY_LINE_MIN_STEP = 200;
/** 发射台：年发射能力要能装下产线年产量的这个倍数（另加加注演示的飞行）。同时在建的发射台项目上限。 */
export const POLICY_LAUNCH_HEADROOM = 1.15;
export const POLICY_MAX_CONCURRENT_PADS = 2;
/** 地面机房：每个新机房的规模（W，自建电源）；同时在建的机房项目上限。 */
export const POLICY_DC_SIZE_W = 1e9;
export const POLICY_MAX_CONCURRENT_DC = 1;
/** 芯片份额：地面与在轨按各自的需求分；与现行份额相差超过这个值才改（改份额会清掉预留）。 */
export const POLICY_SPLIT_HYSTERESIS = 0.1;
/** 芯片订单：目标订单与现行订单相差超过这个比例才改（配额每天都在涨，不必天天改单）。 */
export const POLICY_ORDER_HYSTERESIS = 0.05;
/** 卫星质量配比：最优配比的单星有效功率比现行设计高出这个比例以上才改。 */
export const POLICY_DESIGN_MIN_GAIN = 0.01;
/** 模型发布：新版本比已发布版本强不到这么多个量级时，先再训一轮。 */
export const POLICY_RELEASE_MIN_STEP_OOM = 0.1;
/** 关键路径上的一次性项目（复飞、加注）在资金不紧时开加急档。 */
export const POLICY_RUSH_CRITICAL = true;
/** 发射异常：发射不卡时选“彻底整改”，但飞行经验（飞行数 + 整改换来的等效飞行数）超过这个数以后收益太小，改回常规调查。 */
export const POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS = 100;

// ============================================================================
// M3 各实现包的常数（每个包只往自己的小节里加；用 Edit 小范围追加，不要整文件重写）
// 地基只放定契约时就需要的常数；标“初值”的数由对应实现包校准。
// ============================================================================

// ---- M3-A：六个市场（markets.ts）----

/**
 * 认知四类的“可卖份额”门槛：玩家在第 j 类的可卖份额 c_p（≈ c_j(G_p)，见 markets.ts）超过这个门槛的部分才算数
 * （触达比例 = (c_p − 门槛) / (c_j(G) − 门槛)；低于门槛时质量不够，客户不买）。
 * 校准为 0：c_p 本身已按落后量级在 logit 上衰减（开局落后 1.3 个量级时只有世界的 13–17%；世界模型 v1.4 后 26–35%），再加一道门槛只多出一个
 * 没有数据支撑的悬崖。
 */
export const MARKET_SALEABLE_FLOOR = 0;
// 服务价格占被替代工资的比例 P 不写死：markets.ts 用起点数据校准（开局认知四类的需求合计 = SERVE_DEMAND_HEADROOM_START × 起点服务收入），
// v1.3.1 时余量 1.5、P ≈ 0.31；世界模型 v1.4 后余量 2.25、P ≈ 0.23（前沿价；玩家再按落后量级打折）。要调开局的需求余量，改 SERVE_DEMAND_HEADROOM_START。
/**
 * 市场列表在 UI 和日志里的顺序同 priors.CATS；体力两类的销售渠道（M4 起接产量，markets.ts 记账）。
 * M4-C 按调度方 R-5 改正：驾驶是结构化体力（Cybercab / Robotaxi 车队），人形机器人卖进非结构化体力（Optimus）。
 */
export const MARKET_PHYS_CHANNELS = { physStructured: 'cybercab', physUnstructured: 'optimus' } as const;

// ---- M3-B：信号面板与年终预测题（signals.ts、forecast/signalPanel.ts）----
// 读数的噪声大小是现实参数，不在这里，见 data/observations.ts 的 SIGNAL_NOISE。

/** 读数间隔，游戏日（每季度一组）。 */
export const SIGNAL_INTERVAL_DAYS = DAYS_PER_QUARTER;
/**
 * 状态里最多保留多少组读数（最旧的丢掉）。400 组 = 100 年，覆盖一整局：信号面板的后验要用全部读数，
 * 丢掉最旧的会让增量缓存失效、之后每季度从头算（要几分钟）。每组只有几个数，存档增加不到 100 KB。
 */
export const SIGNAL_LOG_CAP = 400;
/**
 * 状态里最多保留多少道预测题（已结算的最旧的先丢）。M5 地基 64 → 128（M5 设计附录：阶段四以后加复制题与参数题，一局约 80 道复制题）；
 * 阶段一至三一年一道年终题，一局不到 30 道，碰不到 64，所以这一改不改变阶段一至三的结果。
 */
export const FORECAST_QUESTION_CAP = 128;
/** 信号面板的候选世界线条数（forecast/signalPanel.ts）。 */
export const SIGNAL_PANEL_CANDIDATES = 400;
/** 信号面板显示的可信区间（下、上分位数）。 */
export const SIGNAL_PANEL_INTERVAL: readonly [number, number] = [0.1, 0.9];
/**
 * 翻倍天数读数的上限，天（十年）：时间跨度一个季度里没涨、或照这个速度十年都翻不了一倍时记这个数。
 * 读数和信号面板对候选世界线的读数用同一个上限，似然才对得上；存档里也就不会出现 Infinity。
 */
export const SIGNAL_DOUBLING_DAYS_CAP = 3650;
/** 年终预测题问的是出题那年之后第几年的年底（例如 2027 年底出题，问“2030 年底前”）。 */
export const FORECAST_HORIZON_YEARS = 3;
// 信号面板的推断算法（forecast/signalPanel.ts 的序贯蒙特卡洛：自适应回火 + 系统重采样 + 潜变量空间的 MH 移动）。
// 这些只影响后验算得准不准、快不快，不是现实参数；改了要重跑 npm run check:signals。
/**
 * 回火时保持的有效样本量比例：新一组读数让有效样本量跌破 这个比例 × 粒子数 时，分几步加进来，每步之后重采样并移动。
 * M4 包 S：0.5 → 0.4。准确度和计算量都大致只看“每组读数一共做了几轮 MH”（回火步数 × 每步轮数）。check:signals
 * （3 个种子 × 50 条 × 4 年）：0.5 与 0.4 各配 36 轮，合计覆盖率 / 第 4 年末真参数似然秩均值 77.2% / 0.542 与 77.1% / 0.542，
 * 计算量是修复前版本的 1.83 与 1.51 倍；0.3 配 36 轮 1.22 倍，但覆盖率降到 75.8%。
 */
export const SIGNAL_PANEL_ESS_FRACTION = 0.4;
/**
 * 每次重采样后 MH 移动的轮数：至少 MIN 轮；之后“动过”的粒子比例到 SIGNAL_PANEL_MOVED_TARGET 就停，最多 MAX 轮
 * （“动过” = 累计去相关量到 1：独立提议被接受记 1，自回归提议被接受记 1 − ρ²）。36 轮时平均做 33 轮。
 * M4 包 S：12 → 36（与 RHOS、ESS_FRACTION 一起定）。check:signals 在 ESS_FRACTION = 0.5 下第 4 年末真参数似然秩的均值 / KS
 * 与计算量：8 轮 0.595 / 0.161、0.45 倍，12 轮 0.566 / 0.140、0.67 倍，24 轮 0.550 / 0.121、1.29 倍，36 轮 0.542 / 0.111、1.83 倍
 * （修复前的版本 0.800 / 0.487；KS 的 5% 临界值 0.111）。轮数再多收益很小，按轮数外推到无穷多轮，秩均值约 0.525。
 * M4 包 P 之后调度方定：36 → 72（与下面的 SIGNAL_PANEL_TEMPER_MOVES_MAX 一起改，计算量几乎全在回火中间步，只改这个不起作用）。包 J（32 条 × 4 年）与包 P
 * （12 条 × 6 年）分别量过，72 轮是唯一让覆盖、似然秩、区间宽窄三项一起变好的改法：第 4–6 年覆盖 +1.7 / +2.6 / +3.0 点、
 * 似然秩 −0.006 至 −0.014。代价是计算量约 1.8 倍（第 6–16 年每季度约 2–3 秒 → 4–9 秒，Worker 里算、不卡游戏，状态行写落后几季）。
 * 按“推演以准为先，多几秒也没关系”的原则取 72。
 * 世界模型 v1.5 后用户定（2026-12-08）：72 → 144（与 SIGNAL_PANEL_TEMPER_MOVES_MAX 一起改，粒子数不变）。v1.5 下默认 72 轮时 check:signals
 * 的“覆盖率随年份下滑”越线（末年 − 首年 −3.3 点 ± 1.1，判据差 0.1 点）；同一批世界线与读数下 144 轮全部判据通过：逐年 81.1 / 79.4 / 78.0 / 78.6%，
 * 末年 − 首年 −2.5 ± 1.0，长程第 10–12 年 71.5% → 74.1%（θ 56% → 69%）。单条 CPU 4 年 91 → 131 秒、12 年 645 → 1,141 秒（1.4–1.8 倍）。
 * （v1.4 上曾试过粒子与轮数各加倍、计算量 3–3.7 倍，覆盖只多约 2 点，用户定不改；这次只加轮数。）
 */
export const SIGNAL_PANEL_MOVES_MIN = 2;
export const SIGNAL_PANEL_MOVES_MAX = 144;
export const SIGNAL_PANEL_MOVED_TARGET = 0.9;
/**
 * 回火的中间步（β < 1，这组读数还没全加进来）每步最多几轮 MH，不超过 MOVES_MAX；等于 MOVES_MAX 即不另设上限。
 * 计算量几乎全在中间步：每组的最后一步（β = 1）只在有效样本量没跌破门槛时才走到，不重采样也不移动，MOVES_MAX 只在回火步数到
 * MAX_TEMPER_STEPS、被迫一步加完时才用到。M3 实测改成 4 轮，耗时降到约 40%，但合计覆盖率 76.7% → 74.7% 且逐年下滑，所以默认不限。
 * M4 包 P 之后与 MOVES_MAX 一起 36 → 72（包 J、包 P 量 72 轮时两个都设 72，见上）。世界模型 v1.5 后与 MOVES_MAX 一起 72 → 144（用户定，见上）。
 */
export const SIGNAL_PANEL_TEMPER_MOVES_MAX = 144;
/** 独立提议：以粒子云的均值和协方差为中心的正态混合，协方差放大倍数（标准差的倍数）；以 WIDE_PROB 的概率用宽的那一支。 */
export const SIGNAL_PANEL_PROPOSAL_SCALE = 1.2;
export const SIGNAL_PANEL_WIDE_SCALE = 2.5;
export const SIGNAL_PANEL_WIDE_PROB = 0.15;
/**
 * 各轮 MH 提议的自相关 ρ，轮流使用：0 = 独立提议；大于 0 = 围着粒子云高斯的自回归提议（步子小、接受率高）。
 * M4 包 S：[0] → [0, 0.7, 0.9]。独立提议的接受率只有 5–10%（后验不是高斯），自回归提议 10–30%，轮流用走得开。
 */
export const SIGNAL_PANEL_RHOS: readonly number[] = [0, 0.7, 0.9];
/** 一组读数最多分几步回火（到了就一步加完，防止极端读数让步长无限变小）。 */
export const SIGNAL_PANEL_MAX_TEMPER_STEPS = 50;
// M4 包 S 新增（同样只影响后验算得准不准、快不快，不是现实参数）：
/**
 * 公开事件（日志里的寒冬开始与结束、监管减速开始、研发自动化 / AGI / 认知工作过半）在每组季度读数那一周当二元观测时的
 * 误差概率 ε：粒子的状态与日志不符记 ln ε。状态口径与游戏相同，纯世界线上不会不符；ε 只为容下游戏里玩家的外部输入让事件
 * 早晚一点、不让粒子整团清零。它也是后验里“与日志不符”的粒子能占的分量的量级（约 ε × 事件数 × 2），所以要小。
 */
export const SIGNAL_PANEL_EVENT_EPS = 0.001;
/** 每轮 MH 之前做几遍不用推进世界层的精确移动（撞墙开关与研究自动化斜率 v（v1.4 之前是 H_AR）沿 G_AR 不变的脊、还没起作用的寒冬与监管减速的条件重抽）。 */
export const SIGNAL_PANEL_FREE_SWEEPS = 1;
/** 撞墙倍数沿脊随机游走的步长（潜变量的标准差）。 */
export const SIGNAL_PANEL_STALL_STEP = 0.5;
/** 里程碑可信区间推算到这一年为止；之后才发生的显示为“之后”。 */
export const SIGNAL_PANEL_HORIZON_T = 2060;
// M4 包 P 新增（同样只影响后验算得准不准、快不快，不是现实参数）：
/**
 * 自回归提议（ρ > 0 的各轮）步长的自适应，默认关（两个开关都为 0 时与包 S 的采样器逐位相同）：
 * - STEP_SPREAD = δ > 0：步长 s = √(1 − ρ²) 乘倍数 μ（s 不超过 1，到 1 就是独立提议），每个提议随机取一档 μ ∈ {λe^{−δ}, λ, λe^{δ}}，
 *   移动结束后哪一档每个提议平均带来的去相关量（按 Σ 归一的平方跳跃距离）最大，ln λ 就往那一档挪 δ/2。
 * - TARGET_ACCEPT > 0（且 δ = 0）：ln λ += ADAPT_GAIN × (自回归接受率 − 目标)。
 * λ 夹在 [MUL_MIN, MUL_MAX]，同一次移动里不变，只由更早的粒子群定。
 * 包 P 实测（12 条世界线 × 6 年配对，再加一次全量）：两种都只是在“区间宽窄”与“似然秩”之间换，不是混得更好。
 * δ = 0.4：λ 走到约 2.3（多半成了独立提议），区间宽 1–2%、第 4–6 年覆盖 +2 点，但似然秩 +0.05，全量第 4 年末 0.592（包 S 0.536），
 * 判据不过。目标 0.3：区间窄 2–3%、覆盖 −1 点、似然秩 −0.04（低于包 S 按轮数外推到无穷多轮的 0.525）。所以默认不开；
 * 三项一起往对的方向走的只有加轮数（包 J：72 轮覆盖 +1.5–2.4 点、似然秩 −0.007 至 −0.022、计算量 1.6 倍），调度方已定为 72 轮（见 SIGNAL_PANEL_MOVES_MAX）。
 */
export const SIGNAL_PANEL_STEP_SPREAD = 0;
export const SIGNAL_PANEL_TARGET_ACCEPT = 0;
export const SIGNAL_PANEL_ADAPT_GAIN = 2;
export const SIGNAL_PANEL_STEP_MUL_MIN = 0.05;
export const SIGNAL_PANEL_STEP_MUL_MAX = 4;

// ---- M3-C：科技树（tech.ts、data/tech.ts）----

// 研发人均成本已挪到 START.engineering.researcherCostPerYear（现实参数，verified: false）。
/** 研究队列最多几个节点。 */
export const TECH_QUEUE_MAX = 8;
/**
 * 节点工作量的分档，人年（设定值：没有公开数字）。起点研发人力约 3,300 人年/年（50 亿 ÷ 150 万），
 * 所以 XS 约 3 个月、M 约 1.4 年、L 约 2.7 年；Grok 放大倍数和研发算力上去之后会快得多。
 */
export const TECH_WORK_PY = { XS: 800, S: 2000, M: 4500, L: 9000, XL: 20000, XXL: 60000 } as const;
/**
 * 效果的分档（设定值：没有现实数字可取的节点；有现实锚点的节点由 data/tech.ts 用 START 的数字推出，不在这里）。
 * mul：乘到效果键上；越小越好的键用小于 1 的数。add：加到加成键上。
 */
export const TECH_SET = {
  launchFailureMul: 0.5,         // 可靠度研究：Starship 失败概率减半
  /** @deprecated 节点表不再读它（data/tech.ts 现算同名局部量，由 PAD_TURNAROUND_DAYS_MULTIDAILY 推出）；按规则只追加不删。 */
  padMultiDailyMul: 0.44,        // 一天多次发射：周转再缩到约 0.44 倍（与快速周转累计约 0.25 倍）
  starlinkLaserMul: 1.15, starlinkMeshMul: 1.1, starlinkPhasedArrayMul: 1.3,
  chipVolumeMul: 1.1, chipYieldMul: 1.15, chipLeadingMul: 1.25,
  spaceChipTempGainK: 25,        // 耐温更高的芯片：散热板工作温度提高多少 K（面积 ∝ 1/T⁴，由 data/tech.ts 换算）
  radHardComputeMul: 1.1,        // 抗辐射：省下的屏蔽质量折成计算载荷比功率
  catchupDiffusionMul: 1.5, synthDataDiffusionMul: 1.2, fleetDataDiffusionMul: 1.2,
  evalsSignalNoiseMul: 0.8, interpretabilityRiskMul: 0.8, auditSafetyMul: 1.3, redTeamSafetyMul: 1.2,
  evalsSlots: 1, interpretabilitySlots: 1, auditSlots: 2,
  tunnelQueueMul: 0.9, utilityTunnelQueueMul: 0.85, storageQueueMul: 0.8, gridStorageQueueMul: 0.85,
  millionLineBusCostMul: 0.85,
  /** @deprecated 没人读：回传的节点效果改成了容量 ×2（backhaulCapacityMul，M4-G），平台成本打折的设定作废。 */
  backhaulBusCostMul: 0.9,       // 在轨算力回传：卫星平台复用 Starlink 的产线，平台成本打九折
  lockedPlaceholderMul: 0.8,     // 阶段三以后的占位节点：先给一个温和的数，M4 起按阶段再定
  /** @deprecated 没人读：月面质量投射器节点只用来解锁项目（lunarMassDriver），不带飞行成本乘数，这个占位值没有兑现。 */
  massDriverFlightCostMul: 0.5,  // 月面质量投射器（锁定占位，M4 再定）
  reversibleComputeMul: 2,       // 可逆计算（锁定占位，D 级，M5 再定）
  backhaulCapacityMul: 2,        // （M4-G，设计 5.3 的名字，按调度方要求放在这张表里）在轨算力回传：Starlink 激光网容量 ×2，取代上面的 backhaulBusCostMul
} as const;

// ---- M3-D：监督容量、对齐风险与调度员（oversight.ts、dispatcher.ts）----

/** 创始人的注意力：固定的监督容量，格（PLAN「监督容量」）。 */
export const OVERSIGHT_FOUNDER_SLOTS = 3;
/** Neuralink 各等级（下标 0–4）给监督容量加的格数，和乘的倍数（PLAN 表：1 级 +1，2 级 +2，3 级 ×10）。 */
export const NEURALINK_OVERSIGHT_SLOTS_ADD: readonly number[] = [0, 1, 2, 2, 2];
export const NEURALINK_OVERSIGHT_MULT: readonly number[] = [1, 1, 1, 10, 10];
/** Neuralink 各等级的信号噪声倍数（2 级起减半）。 */
export const NEURALINK_SIGNAL_NOISE_FACTOR: readonly number[] = [1, 1, 0.5, 0.5, 0.5];
/** 调度员的自主程度（0 = 不委托，1 = 建议后执行，2 = 常规自主，3 = 完全自主）各占几格监督容量（每个业务域）。初值，实现包 D 校准。 */
export const DELEGATION_SLOTS_BY_AUTONOMY: readonly number[] = [0, 0.5, 1, 2];
/** 调度员每隔多少个游戏日替已委托的业务域做一次日常操作（与默认策略的询问间隔相同）。 */
export const DISPATCHER_INTERVAL_DAYS = POLICY_INTERVAL_DAYS;
/** 对齐风险达到这个值开始出现对齐事故（决策事件）；到 ALIGNMENT_LOSS_RISK 进入失控。 */
export const ALIGNMENT_INCIDENT_RISK = 0.5;
export const ALIGNMENT_LOSS_RISK = 1;
/** 每一格无人看管的自动化每周增加的对齐风险。初值，实现包 D 校准。 */
export const ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK = 0.002;
/** 每 10 亿美元/年的安全研究每周降低的对齐风险。初值，实现包 D 校准。 */
export const ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK = 0.001;
/** 治理团队：每 10 亿美元/年加几格监督容量。初值，实现包 D 校准。 */
export const GOVERNANCE_SLOTS_PER_BUSD_YEAR = 0.5;
/**
 * “自动研究”域的负荷：越过研发自动化以后，占用再乘 (m_deleg / m_AR)^这个指数。m_deleg 是这一档委托拿到的放大倍数（限速之前，
 * research.autoResearchMultiplier），m_AR 是研发自动化那一点的倍数 priors.AMDAHL_AT_AR ≈ 333；完全自主时 m_deleg 就是 Grok 的
 * 研发放大倍数，大约每个量级的能力 ×10，占用每个量级 ×√10。设定值。
 */
export const AUTORESEARCH_LOAD_EXP = 0.5;
/**
 * 委托“自动研究”的各自主程度（下标 0–3）拿到越过研发自动化以后那部分提速的多少，按数量级算：玩家研究用到的放大倍数
 * = m_AR × (m / m_AR)^(份额 × 限速)，m 是 Grok 的研发放大倍数（research.effectiveResearchMultiplier；研发自动化之前 m ≤ m_AR，
 * 委托与否都一样）。设定值：不委托拿不到；“建议后执行”每一步等人复核，人成了串行的一环，只拿一半的数量级；“常规自主”只在
 * 例外时等人，拿八成；“完全自主”全拿。占格按 0.5 : 1 : 2 涨、份额按 0.5 : 0.8 : 1 涨，越高的档每一格换到的数量级越少，
 * 容量紧时降一档是真正的取舍（例如多出 100 倍时三档分别拿到 10、40、100 倍，占 1.6、6.3、20 格）。
 */
export const AUTORESEARCH_SHARE_BY_AUTONOMY: readonly number[] = [0, 0.5, 0.8, 1];
/**
 * 对齐事故的复发：风险在事故阈值以上、这一轮已经出过事之后，每周再出一次事的概率（风险正好在阈值时；按 风险 / 阈值 放大，
 * 风险 100% 时翻倍）。设定值：阈值处约一个季度一次。风险回落到阈值以下再越过时，必定再出一次。
 */
export const ALIGNMENT_INCIDENT_RECUR_P_WEEK = 1 / 13;
/** 对齐事故是“错发指令”的概率（其余是“指标造假”）。设定值。 */
export const INCIDENT_MISDIRECT_P = 0.5;
/** 出事业务域的自主程度（下标 0–3）→ 后果倍数：“建议后执行”有人复核，损失减半；“完全自主”加五成。设定值。 */
export const INCIDENT_SEVERITY_BY_AUTONOMY: readonly number[] = [0, 0.5, 1, 1.5];
/**
 * 对齐事故的后果（再乘严重度 = 自主程度倍数 × 风险 / 阈值，即 1–3 倍）：现金损失 = 这么多天的营收（SpaceX；合并后含 Tesla），
 * 记经营成本；信誉损失（分）。错发指令主要是返工停工，指标造假主要是对外数字被打脸。设定值。
 */
export const INCIDENT_LOSS_REVENUE_DAYS = { misdirect: 14, metricGaming: 3 } as const;
export const INCIDENT_CREDIBILITY_LOSS = { misdirect: 2, metricGaming: 6 } as const;
/** 对齐事故决策“收回这项委托”：对齐风险一次降多少。设定值。 */
export const INCIDENT_REVOKE_RISK_DROP = 0.1;
/** 对齐事故决策“紧急审计并扩编治理团队”：审计费 = 这么多天的营收；对齐风险一次降多少。设定值。 */
export const INCIDENT_AUDIT_REVENUE_DAYS = 7;
export const INCIDENT_AUDIT_RISK_DROP = 0.1;
/** 对齐事故决策“给自动研究限速”：限速到这个比例；对齐风险一次降多少。设定值。 */
export const INCIDENT_THROTTLE_TO = 0.5;
export const INCIDENT_THROTTLE_RISK_DROP = 0.05;
/** 事故决策里自动加的治理预算向上取整到这个粒度，美元/年（界面上的整数）。 */
export const OVERSIGHT_BUDGET_STEP_USD = 1e8;

// ---- M3-E：事件与离线推进（events.ts、save/offline.ts）----

/**
 * 离线推进的上限，游戏日：阶段一、二的值（日历 3 个月）。M5 地基起 save/offline.offlineMaxDays 按 OFFLINE_MAX_BASE_MINUTES 个基础分钟
 * 折算（「M5-F」小节，调度方 Q-13：阶段一、二仍是 91 天，阶段三 182 天，阶段四以后再乘流速倍数）；这个常数留给界面的开局说明与测试。
 */
export const OFFLINE_MAX_DAYS = 91;
/** 离线推进按哪一档流速折算现实时间（PLAN：按 ×1）。 */
export const OFFLINE_SPEED_MULTIPLIER = 1;
/** 离线少于这么多现实毫秒不推进（切个标签页回来不弹离线报告）。初值，实现包 E 定。 */
export const OFFLINE_MIN_MS = 60_000;

// 监管减速在游戏层的倍数（研发与扩建速度；PLAN：减半）。信誉高审批快：倍数 += CRED_SPAN × (信誉 − 50) / 50。
export const REG_BASE_FACTOR = 0.5;
export const REG_CRED_SPAN = 0.1;
export const REG_FACTOR_MIN = 0.25;
export const REG_FACTOR_MAX = 0.9;
/** 监管减速开始后多久出一次复审（年）；AR 之后多久出一次审计听证（年）。 */
export const REG_FOLLOWUP_YEARS = 1;
export const REG_AR_HEARING_DELAY_YEARS = 0.25;
/** 合规投入：花费（美元）、把游戏层的减速提前结束多少年、信誉。钱不够按比例打折。 */
export const REG_COMPLY_COST_USD = 2e9;
export const REG_COMPLY_SHIFT_YEARS = 0.5;
export const REG_COMPLY_CREDIBILITY = 2;
/** 游说：花费、成功概率（'events' 流抽）、成功时倍数加多少、失败时的信誉。 */
export const REG_LOBBY_COST_USD = 5e8;
export const REG_LOBBY_SUCCESS_P = 0.5;
export const REG_LOBBY_BONUS = 0.2;
export const REG_LOBBY_FAIL_CREDIBILITY = -3;
/** 硬顶：倍数加多少、罚款（美元）、信誉。 */
export const REG_DEFY_BONUS = 0.2;
export const REG_DEFY_FINE_USD = 1e9;
export const REG_DEFY_CREDIBILITY = -4;
/** 各次裁决对减速倍数的累计加减（events.regBonus）的上下限：加分（游说成功、硬顶各 +0.2）最多叠到 +0.4。设定值。 */
export const REG_BONUS_MIN = -0.3;
export const REG_BONUS_MAX = 0.4;
/** 世界里程碑决策：研发自动化时加大研究支出的倍数、安全研究预算加多少（美元/年）；AGI 公开发布的信誉与引来的审查（倍数减多少）；
 *  通用机器人门槛时提前布局 Optimus 扩产的花费（美元）与信誉。 */
export const WM_AR_SURGE_MULT = 1.5;
export const WM_AR_SAFETY_USD_PER_YEAR = 1e9;
export const WM_AGI_ANNOUNCE_CREDIBILITY = 3;
export const WM_AGI_SCRUTINY_BONUS = -0.1;
export const WM_ROB_EARLY_COST_USD = 3e9;
export const WM_ROB_EARLY_CREDIBILITY = 2;
/** 离线报告里保留的日志条数上限（取最重要的，按时间排）。 */
export const OFFLINE_REPORT_LOG_CAP = 12;

// ---- M3 第二波：默认策略跟上新系统（policy.ts）----
// 和「策略与节奏」小节一样，这些是“合理的普通玩家”怎样读界面的阈值，不是世界的参数；改了会改节奏测试的结果。

/**
 * 研究支出：平时维持开局水平（GROK_RESEARCH_USD_PER_YEAR_START），研发自动化（世界里程碑 AR）以后乘 WM_AR_SURGE_MULT；
 * 现金少而钱紧时降到这个比例，缓过来（钱不紧）再恢复。
 */
export const POLICY_RESEARCH_TIGHT_SHARE = 0.5;
/**
 * 研究支出：当前阶段的科技树已经做完（研究队列排不出节点）时降到开局水平的这个比例，等下一个阶段开放新节点再恢复。
 * 同一笔钱还养着 Grok 自己的研究（research.ts 的 lnSp，永远做不完），所以降到维持水平而不是停掉；
 * 省下的现金进扩建，这是阶段一后期最紧的一环。
 */
export const POLICY_RESEARCH_IDLE_SHARE = 0.3;
/** 研究支出：目标与现行支出相差超过这个比例才改。 */
export const POLICY_RESEARCH_SPEND_HYSTERESIS = 0.05;
/**
 * 治理团队与安全研究的年预算下限，美元/年（有业务域委托出去、或对齐风险不为 0 时才补；没有委托时风险不会涨，不花这笔钱）。
 * 治理 2 亿 ≈ 0.1 格监督容量；安全研究 3 亿每周把对齐风险降 0.03 个百分点，出过事之后慢慢回到 0。
 * 只往上补，不压低决策（对齐事故的扩编、研发自动化时的加大安全研究）加上去的预算。
 */
export const POLICY_GOVERNANCE_USD_PER_YEAR = 2e8;
export const POLICY_SAFETY_USD_PER_YEAR = 3e8;
/**
 * 委托自动研究（解锁“自动研究”、越过研发自动化以后）：选档时给占用留的余量，这一档的占用 × (1 + 余量) 放得进容量才选它。
 * 越过研发自动化以后 Grok 每涨一个量级，完全自主的占用约 ×√10；默认策略每周看一次，两成的余量盖得住几周的增长，
 * 不让占用在两次询问之间溢出容量（溢出的部分无人看管，风险每周都涨）。
 */
export const POLICY_AUTORESEARCH_HEADROOM = 0.2;
/**
 * 委托自动研究要的容量不够时，治理团队的年预算最多补到受管资金池平滑年营收的这个比例（不压低已有的预算），再不够就降档；
 * 现金少而钱紧时不加预算，只在现有容量里选档。治理团队是经营成本、和扩建抢钱，每格约 20 亿美元/年；营收的 5% 是普通玩家
 * 为“多拿研究提速”愿意付的上限。
 */
export const POLICY_GOVERNANCE_MAX_REVENUE_SHARE = 0.05;
/**
 * 年终预测题的概率：参考世界线（先验中位参数）上这个里程碑的日期，按前沿时间跨度读数比参考世界线超前多少平移，
 * 剩余时间在对数上取逻辑斯谛分布，尺度是这个数（≈ 对数标准差 0.73；先验 5,000 条世界线上各里程碑的对数离散约 0.4–0.9）。
 */
export const POLICY_FORECAST_LOG_SCALE = 0.4;
/** 平移用最近几组时间跨度读数的平均超前量（读数的噪声大，单组的对数标准差约 0.57）。 */
export const POLICY_FORECAST_READINGS = 4;
/** 估计的剩余时间不短于这么多年（参考世界线说早该发生了而还没发生时，按“快了，但说不准”处理）。 */
export const POLICY_FORECAST_MIN_YEARS = 0.25;
/** 参考世界线推算到 2027 年之后这么多年；到时还没发生的里程碑当成更晚。 */
export const POLICY_FORECAST_REF_YEARS = 60;
/** 填的概率夹在这个区间里（不填 0 和 100%），按整百分点取整（界面的粒度）。 */
export const POLICY_FORECAST_P_RANGE: readonly [number, number] = [0.02, 0.98];

// ============================================================================
// M4 各实现包的常数（阶段二、三）。每个包只往自己的小节里加；用 Edit 小范围追加，不要整文件重写。
// 地基只放定契约时就需要的常数（切片初值要用的）。现实数据的规矩见调度方决定：只有一手出处的进 start2027.ts
// （一波里只由包 E 改），其余（二手、推算、查不到）作为占位放在各包自己的小节，注释写
// “设定值，待核：见 M4 研究清单 R-n” 或 “设定值，待核：M4_DATA.json 第 n 项（二手/推算，区间 …）”。
// 阶段门槛的数值在文件开头的「阶段门槛」小节（PHASE3_MOON_MASS_SHARE 已由地基加上）。
// ============================================================================

// ---- M4-A：轨道（orbital.ts）----
// 归实现包 A（质量配比扩展、晨昏轨道、芯片耐温、辐射老化、整星比功率读数；壳层容量与碰撞级联、主动离轨；批次合并）。
// 放：SHELL_DEFS（各壳层的 sunGain、年剂量、容量）、KESSLER_*（级联速率、警戒利用率、硬上限余量）、SAT_DOSE_*（剂量敏感度、预算）、
//     MAX_COHORTS（批次上限，调度方 R-15 定为 256）、MAX_DAILY_GROWTH（不变量 I-6 的单步增长上限）。
// 现实锚点不在这里：年剂量的基准是 START.engineering.leoDosePerYearSso（150 rad/yr），剂量预算是 trilliumTidTolerance（15 krad），
// 壳层容量合计对 START.spacex.fccAuthorizedSatellites（100 万颗）。下面只放相对它们的倍数和游戏性常数。

/**
 * 轨道壳层（设计 5.1、5.2）。阶段一只用 sso；dawnDusk 要到阶段二（setSatelliteShell）。
 * - sunGain：发电相对默认壳层的倍数（乘在可用系数上）。sso = 1（阶段一逐位不变）；dawnDusk = 1.15（设计 5.1 的自行决定：
 *   晨昏轨道几乎常年在阳光里，上界是 1 / 可用系数 0.83 ≈ 1.20；可用系数里还含变换损耗和余量，只给增量）。
 * - doseMul：年剂量相对 START 太阳同步轨道年剂量的倍数。sso = 1。dawnDusk = 3：设定值，待核：M4_DATA.json 第 15 项（查不到量化数据）。
 *   理由：晨昏面是很窄的一族轨道面，要在 FCC 批的 500–1,002 km 里放下第二个 50 万颗的壳层又不和默认壳层交叉，只能放在上半段
 *   （约 900–1,000 km）；同样屏蔽下，捕获质子剂量从约 600 km 到约 1,000 km 涨几倍（量级判断，区间约 3–10 倍，取下沿）。
 * - capacitySats：壳层容量，颗（利用率 = 在轨颗数 / 容量 × techEffect('shellCapacity')）。两个壳层各 5e5，合计等于 FCC 批准的
 *   100 万颗（设计 5.2 的自行决定）。设定值，待核：M4_DATA.json 第 15 项（MIT 的低轨拥挤研究没有给出可用的容量数）。
 * - debrisHalfLifeYears：碎片指数的半衰期，年。设定值：真实碎片在 550 km 附近约 5–25 年衰减、1,000 km 附近要几百年；这里为了
 *   让级联不做成不可逆（调度方 R-14）取几年量级，高的壳层慢一倍。
 * M4-I 平衡后核对（A 包交接，没改）：参考线 20 个种子的阶段二用重型卫星，sso 的利用率最高 0.10–0.12，晨昏轨道没用上，到不了
 * 级联警戒线 KESSLER_WARN_UTILIZATION；容量取的是 FCC 批准的颗数，不为了“有事件”改小。阶段三起月面套件让颗数涨得更快，I-b 再看。
 */
export const SHELL_DEFS: Readonly<Record<'sso' | 'dawnDusk', {
  sunGain: number; doseMul: number; capacitySats: number; debrisHalfLifeYears: number;
}>> = {
  sso: { sunGain: 1, doseMul: 1, capacitySats: 5e5, debrisHalfLifeYears: 3 },
  dawnDusk: { sunGain: 1.15, doseMul: 3, capacitySats: 5e5, debrisHalfLifeYears: 6 },
};

/**
 * 辐射老化（设计 5.1）：批次日退化率 = 基础退化 × clamp(1 + SAT_DOSE_SENSITIVITY × 累计超额等效剂量 / 剂量预算, MIN, MAX)。
 * 剂量预算 = START trilliumTidTolerance（15 krad 无硬失效）。SAT_DOSE_SENSITIVITY = 15 krad / 2 krad = 7.5：同一条 START 注释说
 * HBM 从 2 krad 起出现异常，取“超额剂量到 2 krad 时退化率翻倍”（设定值，待核：M4_DATA.json 第 15 项，商用 GPU 测到 6 krad）。
 * “超额”是相对基线（sso、标准芯片、没有抗辐射加固）的差额：基础年退化 3% 已经含基线下的老化，所以默认情形附加项恰好为 0。
 */
export const SAT_DOSE_SENSITIVITY = 7.5;
/** 剂量对退化率的倍数下限：抗辐射加固或空间级芯片最多把基础退化压到一半（另一半是与辐射无关的故障）。设定值。 */
export const SAT_DOSE_FACTOR_MIN = 0.5;
/** 剂量对退化率的倍数上限（有界，防止很老的批次退化率失控）：最多 5 倍，即年退化 15%。设定值。 */
export const SAT_DOSE_FACTOR_MAX = 5;
/**
 * 空间级（耐辐射）芯片的剂量敏感度系数：整颗都用空间级时，等效剂量 = 物理剂量 × 它（调度方约定：有空间级时降低该批剂量敏感度）。
 * 设定值，待核：M4_DATA.json 第 15 项（耐辐射器件常标 100 krad 以上，商用芯片的试验点 6–15 krad，约差一个量级；HBM 和封装仍是短板，
 * 保守取 5 倍）。
 */
export const CHIP_SPACE_GRADE_DOSE_FACTOR = 0.2;

/**
 * 碰撞级联（设计 5.2，调度方 R-14：只影响一个壳层，不做全局不可逆）。年风险 = KESSLER_RATE_PER_YEAR × 利用率² × (1 + 碎片指数)
 * × techEffect('kesslerRisk')；利用率超过警戒线才每周判一次（'orbit' 流）。速率 0.5/年：利用率 0.6 时约 0.18/年、满容量时 0.5/年
 * （碰撞率 ∝ 密度²）。设定值，待核：M4_DATA.json 第 15 项（MIT ARCLab：2019→2025 年每月要 10 次以上规避的卫星占比涨了 7 倍，没有量化容量）。
 */
export const KESSLER_RATE_PER_YEAR = 0.5;
/** 警戒利用率：超过它才有级联风险（设计 5.2）。 */
export const KESSLER_WARN_UTILIZATION = 0.6;
/** 硬上限余量：壳层在轨颗数最多到容量的这么多倍，超出的卫星扣在地面不发射（不变量 I-8）。设定值：容许超过名义容量两成。 */
export const KESSLER_HARD_CAP_SLACK = 1.2;
/** 一次级联的急性期，天（碎片云在壳层里散开要几周到几个月）。期间该壳层暂停交付。设定值。 */
export const KESSLER_CASCADE_DAYS = 91;
/**
 * 级联期间该壳层卫星的额外年损失率（再乘当时的利用率：每颗星的碰撞率 ∝ 密度）。满容量时 91 天约损失 9.5%。设定值（温和，
 * 一次级联不毁掉一个壳层）。
 */
export const KESSLER_CASCADE_LOSS_PER_YEAR = 0.4;
/** 一次级联给该壳层碎片指数加多少（加 1 = 之后的级联风险翻倍，按壳层半衰期衰减）。设定值。 */
export const KESSLER_CASCADE_DEBRIS = 1;
/** 碎片指数的上限（有界：风险最多 × 5）。设定值。 */
export const KESSLER_DEBRIS_MAX = 4;
/** 级联决策“清出最旧的卫星”：让该壳层最旧的这么多比例的卫星主动离轨。设定值。 */
export const KESSLER_DEORBIT_RESPONSE_SHARE = 0.2;

/**
 * 太阳风暴（'solarStorm' 决策，'orbit' 流）：每年出现的概率。设定值，待核：NOAA 空间天气等级的频率（每 11 年周期 G5 地磁暴约 4 次、
 * S3 以上辐射暴约 10 次，即每年约 0.4–0.9 次；没核 NOAA 原文），取 0.5/年。
 */
export const SOLAR_STORM_P_PER_YEAR = 0.5;
/** 默认选项“收拢”：安全模式持续的天数（地磁暴一般持续 1–3 天）。设定值。 */
export const SOLAR_STORM_SAFE_DAYS = 3;
/** 安全模式期间在轨算力损失的比例：只在高纬和南大西洋异常区上空关掉计算载荷，约半圈。设定值（温和）。 */
export const SOLAR_STORM_SAFE_OUTPUT_LOSS = 0.5;
/** 选项“照常运行”：永久损坏的卫星比例（单粒子锁定、表面充放电）。设定值（温和：约基础年退化的三分之一）。 */
export const SOLAR_STORM_RIDE_LOSS_SHARE = 0.01;

/**
 * 重型卫星（sizeClass 'heavy'，阶段二起可选）的整星质量，kg。设定值：Starship V3 近地轨道运力约 100 吨的五分之一，整颗装 5 颗；
 * 与国际空间站单个舱段（约 20 吨）同一量级。单星功率约是 AI1 的 7 倍，同样的总功率要的颗数少得多（壳层利用率低）。
 */
export const SAT_HEAVY_MASS_KG = 20000;
/**
 * 重型卫星的平台质量占比（AI1 是 SAT_BUS_MASS_SHARE = 0.15）。设定值：姿控、通信、星务每颗星大致固定，结构随尺寸长，
 * 星越大占比越低。代价是累计颗数涨得慢，Wright 学习曲线走得慢（平台成本按颗数学习）。
 */
export const SAT_HEAVY_BUS_MASS_SHARE = 0.12;

/** 在轨批次数上限（调度方 R-15）：超过时合并最旧的两个同壳层、同来源的批次。 */
export const MAX_COHORTS = 256;

// ---- M4-B：芯片与 Terafab 量产（chips.ts）----
// 归实现包 B（Terafab 模块化、片/月 → W/年、模块良率爬坡、空间级芯片、'terafabYield' 决策）。
// 放：CHIP_W_PER_WAFER（由一期反解，使一期仍约 0.79 GW/年）、CHIP_SPACE_GRADE_*（份额上限、溢价）等。
// 空间级芯片对卫星老化的作用是正向的（调度方改了设计：有空间级时降低该批剂量敏感度），系数归包 A（「M4-A」一节）。
// （TERAFAB_MODULE_COST_USD_PER_WAFER_MONTH 因模板表要读，放在文件前面的模板表上方。）

/**
 * 每片晶圆（月产能按 12 个月折年）产出的芯片功率，W/片（额定功率，已含良品与封装损耗）。设定值，待核：M4_DATA.json 没有直接数字；
 * 量级推算 ≈ 一片 300 mm 晶圆约 60 颗 800 mm² 级大芯片 × 约 700 W × 约 0.7 良品/封装成品率 ≈ 3e4 W。
 * 规模参照：台积电 CoWoS 先进封装月产能 13 万片（2026-09）→ 20 万（2027）→ 26 万（2028）（START.engineering.cowos*），
 * 即“一个先进封装厂”的量级是 10 万–30 万片/月；按 3e4 W/片，25 GW/年 ≈ 7 万片/月，落在这个量级里。
 */
export const CHIP_W_PER_WAFER = 3.0e4;
/** 同时存在（含在建）的 Terafab 模块数上限（状态上限；一期 tf0 不算）。 */
export const TERAFAB_MAX_MODULES = 64;
/** 空间级芯片：占 Terafab 产出的比例上限（实际取 min(上限, 在轨份额)；要科技解锁 spaceGradeChips）。 */
export const CHIP_SPACE_GRADE_SHARE_MAX = 0.5;
/** 空间级芯片的单位成本相对标准级的倍数。设定值，待核：见 M4 研究清单 R-n（耐辐射 / 耐温筛选与封装）。 */
export const CHIP_SPACE_GRADE_PREMIUM = 1.3;
/** 'terafabYield'「加钱提速」的费用：模块建设费用的比例（加开夜班、加购检测设备、工程师驻厂）。设定值，待核（量级 5%–15%）。 */
export const TERAFAB_YIELD_BOOST_COST_SHARE = 0.08;
/** 「加钱提速」之后爬坡速度的倍数（剩余爬坡时间减半 = 2）。 */
export const TERAFAB_YIELD_BOOST_SPEEDUP = 2;
/** 良率爬坡走到这个比例时触发一次 'terafabYield' 决策（确定性，不用随机数）。 */
export const TERAFAB_YIELD_DECISION_AT = 0.5;
/**
 * （M4 修复 G1）两项芯片预留合计的另一道上限：库存线（CHIP_INVENTORY_MAX_DAYS 天的计划到货量 = 按订单的外购 + Terafab 产能）的这个比例；
 * 预留上限取它和 CHIP_RESERVE_HOLD_DAYS 天到货能力的小值（chips.stepChips）。游戏性设定。
 * 取 0.5：库存到线（外购停、Terafab 按需减产）时至少一半是公共库存，份额 > 0 的目的地都领得到。
 * 下限：阶段一默认策略的订单不低于配额 × (1 − POLICY_ORDER_HYSTERESIS) = 0.95 配额，要让第一项一直更小（阶段一与修前逐位相同），
 * 须 ≥ 28 × 1.5 / (91 × 0.95) ≈ 0.49（有 Terafab 产出时下限更低）。
 */
export const CHIP_RESERVE_MAX_LINE_SHARE = 0.5;

// ---- M4-C：Optimus、体力市场、岗位交给 Grok（optimus.ts、markets.ts、oversight.ts、economy.ts 的人力成本乘点）----
// 归实现包 C。放：OPTIMUS_*（单线上限、学习率、机载算力、单台人力、召回概率）、体力市场的单台年收入、JOBS_TO_GROK_*（监督占用、省下的人力成本）。
// 体力市场渠道的改正（调度方 R-5：physStructured ← Cybercab，physUnstructured ← Optimus）改的是上面「M3-A」小节的 MARKET_PHYS_CHANNELS，由 C 包做。

/** Optimus 首台单位成本，美元/台（Wright 律的第一台成本；optimus 切片 unitCostUsd 的初值）。设定值，待核：见 M4 研究清单 R-1。 */
export const OPTIMUS_FIRST_UNIT_COST_USD = 1e5;
// 单线上限沿用上面「S1」小节的 OPTIMUS_CAPACITY_PER_YEAR（100 万台/年，设计 5.5 提议改名 OPTIMUS_LINE_MAX_PER_YEAR；没改名，
// 免得动别处）：开局产线 ol0 与每条新产线的满产产能都不超过它 × techEffect('optimusLineCap')（阶段二起）。
/**
 * Wright 律的参照累计产量，台：单位成本 = 首台成本 × ((参照 + 2027 年以来累计) / 参照)^(−log2(1/(1 − 学习率)))，
 * 开局时正好是 OPTIMUS_FIRST_UNIT_COST_USD。“首台”读成开局那一批（取开局年产 2 万台）：直接当第 1 台用的话，
 * 开局前已经造的上万台会让开局单价只剩几千美元。设定值，待核：见 M4 研究清单 R-1。
 */
export const OPTIMUS_WRIGHT_REF_UNITS = 2e4;
/** Optimus 的学习率（累计产量每翻一倍单位成本降的比例）：设计 5.5 借锂电池的 0.20 当量产电驱产品的代理。设定值，待核：见 M4 研究清单 R-1。 */
export const OPTIMUS_LEARNING_RATE = 0.2;
/** 每台 Optimus 的机载算力功耗，W/台：阶段二起超出开局产量的每台从地面芯片领这么多。设定值，待核：M4_DATA.json 第 2 项（二手，区间 100–800 W）。 */
export const OPTIMUS_CHIP_W_PER_UNIT = 500;
/**
 * 每台工厂 Optimus 顶替的人力，人年/年（能力系数为 1 时）：设计 5.5 取 2.0（三班但有停机，低于世界层口径的 2.5）。
 * 设定值，待核：M4_DATA.json 第 3 项（二手估算约 3 人年/台，按双班、满功能折算，是上限）。
 */
export const OPTIMUS_PERSON_YEARS_PER_UNIT = 2.0;
/** 每台对外部署的 Optimus 一年能卖的服务收入，美元/台/年（非结构化体力市场的销售能力）。设定值，待核：M4_DATA.json 第 4 项（二手，区间 6,000–180,000）。 */
export const OPTIMUS_REVENUE_PER_UNIT_YEAR = 3e4;
/** 每台 Optimus 的质量，kg（运上月面的运费 = 质量 × 入轨成本 × 地月架次倍数）。设定值，待核：不在 M4 研究清单里（二手：第一代约 73 kg，第二代据称轻 10 kg）。 */
export const OPTIMUS_MASS_KG = 63;
/** 新产线投产时的起步年产 = 满产产能 × 这个比例，之后按 UNIT_RAMP_FACTOR_PER_YEAR 爬坡（与开局产线 2 万 / 100 万同比例）。设定值。 */
export const OPTIMUS_LINE_START_SHARE = 0.02;
/** 最多几条 Optimus 产线（含开局的 ol0 和在建的产线项目；状态有上限）。 */
export const OPTIMUS_MAX_LINES = 24;
/** Optimus 防跌不变量（R-23）：没有停产整改时，当天年产不得低于前一天的这个比例（0.5 = 一天跌掉一半以上就报错）。设定值。 */
export const OPTIMUS_MAX_DAILY_DROP_KEEP = 0.5;
/**
 * （M5 OPX）芯片断档的缓冲：阶段二起，地面芯片（自己的预留 + 公共库存）不够、年产会跌到前一天实际年产的这个比例以下时，
 * 差的那部分芯片向别处借（份额为 0 时的公共库存、在轨的预留；chips.borrowChips），借到为止。前一天的年产已经含借来的那部分，
 * 所以一次断供按每天 ×0.9 摊开（约 10 天走完，相当于产线手上约两周的零部件），不会一天砍掉一大截。
 * 必须高于 OPTIMUS_MAX_DAILY_DROP_KEEP（R-23 的不变量门槛）。新增，没有原值；0.9 是设定值：
 * 默认策略（戴森）在两条世界线上 Optimus 年产从来没有一天下降过，这条不会动它。
 */
export const OPTIMUS_CHIP_SHORTFALL_KEEP = 0.9;
/**
 * 能力系数 = clamp((玩家 G − 参考世界线的结构化体力门槛) / OPTIMUS_CAPABILITY_RAMP_OOM + 1, OPTIMUS_CAPABILITY_FLOOR, 1)：
 * 玩家 Grok 追到参考门槛时为 1，每低一个量级降 1/RAMP，最低 FLOOR（设计 5.5 的 clamp((G − G_struct)/1, 0.25, 1)）。设定值。
 */
export const OPTIMUS_CAPABILITY_FLOOR = 0.25;
export const OPTIMUS_CAPABILITY_RAMP_OOM = 1;
/** 召回（阶段二起）：累计产量每翻一倍出一次召回的概率；按当天累计产量的 log2 增量折成当天的概率，再乘 techEffect('optimusRecallRate')。设定值。 */
export const OPTIMUS_RECALL_P_PER_DOUBLING = 0.25;
/** 召回的严重度在 [这个值, 1] 里均匀抽（'optimus' 流）。设定值。 */
export const OPTIMUS_RECALL_SEVERITY_MIN = 0.3;
/** 停产整改：全部产线停 这么多天 × 严重度（不出新机器人，产线也不爬坡）。设定值。 */
export const OPTIMUS_RECALL_HALT_DAYS = 90;
/** 带病发货：信誉 −（这个值 × 严重度）；这么多天 × 严重度 之内非结构化体力市场的上限 × OPTIMUS_RECALL_SHIP_CAP_FACTOR。设定值。 */
export const OPTIMUS_RECALL_CREDIBILITY_LOSS = 6;
export const OPTIMUS_RECALL_SHIP_DAYS = 180;
export const OPTIMUS_RECALL_SHIP_CAP_FACTOR = 0.8;
/**
 * 人手（阶段二起；projects 的推进速度乘 labourFactor = clamp(供给 / 需求, LABOUR_MIN_FACTOR, 1)，阶段一恒为 1）：
 * 需求 = 在建项目的年化花费 × PROJECT_LABOUR_PERSON_YEARS_PER_USD；供给 = 人类 × (1 + 承诺带来的招聘提速) + 工厂 Optimus。
 * 人类 15 万人年/年是为节奏定的值，不是现实数据：量级取 Tesla + SpaceX 的员工总数（约 15 万）；每美元 3×10⁻⁶ 人年 ≈ 人工占项目花费三成、每人年 10 万美元。
 * 默认节奏（阶段二初每年约 260–350 亿美元项目花费）不卡人手；只靠人类时花费到约 500 亿美元/年以上就卡。
 * M5 PCF 曾为节奏补丁上调到 1.8e5：先验 v1.3（研究投入改 CES）与 D5a 之后 Grok 研究慢了，阶段二头一年 G 落后参考门槛约 0.4 个量级，
 * Optimus 劳动折算只有 0.6，人手几乎整年卡着（参考线种子 3 卡人手 26.0%）；补丁之后 20 个参考种子里仍有 3 个超过 25%。
 * M5 I5c 修了根子、退回 1.5e5（policy.ts【M5-I5c】）：阶段二训练份额不让 G 低于参考门槛（能力系数满额），人手卡着时 Terafab 模块不加急，
 * Terafab 模块按人手缩规模。之后 20 个参考种子阶段二卡人手 0–9.2%（PCF 时 0–26.0%），抽查的六个种子 0–8.1%。设定值。
 */
export const LABOUR_HUMAN_PERSON_YEARS_PER_YEAR = 1.5e5;
export const PROJECT_LABOUR_PERSON_YEARS_PER_USD = 3e-6;
export const LABOUR_MIN_FACTOR = 0.25;
/**
 * 岗位交给 Grok（调度方 R-9：oversight 里的一个设置，不是业务域）。交出去的认知类岗位份额 share（0–1）：
 * - 占监督容量 share × JOBS_TO_GROK_SLOTS_FULL 格；被抽中出事时按 JOBS_TO_GROK_INCIDENT_SEVERITY 算后果（= “常规自主”档）；
 * - 经营成本里认知类人力那一份（JOBS_TO_GROK_STAFF_OPEX_SHARE）乘 staffCostFactor = 1 − share × JOBS_TO_GROK_SAVING_MAX；
 * - 新立项的 routine 类项目，拖期系数乘 1 − share × JOBS_TO_GROK_SLIP_GAIN（协调变快）；
 * - 阶段二起、玩家自己的 G 下认知四类按工资加权的可卖份额 > JOBS_TO_GROK_MIN_COG_SHARE 时才能调高（调低、交还随时可以）。设定值。
 */
export const JOBS_TO_GROK_SLOTS_FULL = 2;
export const JOBS_TO_GROK_SAVING_MAX = 0.6;
export const JOBS_TO_GROK_STAFF_OPEX_SHARE = 0.15;
export const JOBS_TO_GROK_SLIP_GAIN = 0.05;
export const JOBS_TO_GROK_MIN_COG_SHARE = 0.5;
export const JOBS_TO_GROK_INCIDENT_SEVERITY = 1;

/**
 * Optimus 缺口原因的判据（optimus.optimusShortfallReason，只给界面读）。G7 从字面量搬来，值不变，只是不再是魔法数。
 * 年产低于各线合计的这个比例以上才算有缺口（容忍浮点与每日平滑的小差）；地面可用的芯片功率低于这一天需要量的这个比例，才说“芯片见底”，否则说“钱不够”。
 */
export const OPTIMUS_SHORTFALL_TOLERANCE = 0.999;
export const OPTIMUS_SHORTFALL_CHIP_EMPTY_SHARE = 0.01;

// ---- M4-M：世界层读数的信息边界——季度市场快照（markets.ts；调度方 R-21）----
// 全部是游戏性常数（不是现实数据，也不是世界线先验）。世界一侧的市场与前沿读数每季度取一次快照，乘上持续性冲击，整季度不变；
// 冲击是标准化的 AR(1)（平稳分布 N(0,1)），每季度更新一次：z ← ρ z + √(1 − ρ²) w。用法见 markets.ts 文件头【季度市场快照】。
// 量级的定法：市场页签不能比信号面板更能推断世界线。tools/check-leak.ts 只用界面数尽力反推 G_AGI、tauDep，要求第 1–3 年末误差的
// 中位不小于面板 80% 区间宽度的 1/4（误差中位 ≈ 0.67σ、80% 宽 ≈ 2.56σ，大致等于“市场推断的 σ 不小于面板的 σ”）。
// 第一年面板对 G_AGI 几乎还是先验（80% 宽约 4.5 个量级，约为 G_AGI 的 ±40%），而 c_j 的进展正比于 G / G_j，份额冲击的 σ 就是
// 反推门槛的相对误差，所以要到 0.4–0.5。同类噪声参照 observations.SIGNAL_NOISE 的对数标准差（研究提速 0.15、AI 收入 0.17、
// 电力 0.29、机器人 0.35、时间跨度 0.57），在同一个范围里；面板的噪声每季度独立，快照的冲击有持续性，几年平均也平均不掉。
// 期望（任务书：线性空间均值为 1）：用电、世界产出、前沿推进速度乘期望为 1 的对数正态因子；前沿偏差 ε 让 10^ε 的期望为 1；aHat 让份额本身的
// 期望不变；c_j 只保 logit 上的期望（有意的偏离，理由见 markets.ts 文件头）。

/** 快照的更新间隔，天（一个季度；在每季度最后一天的 tick 8 更新，界面上随季度翻页一起变）。 */
export const MARKET_SNAPSHOT_INTERVAL_DAYS = DAYS_PER_QUARTER;
/**
 * 冲击的季度持续性 ρ（AR(1) 系数；半衰期 ln 0.5 / ln ρ 个季度）。冲击作用在“相对 2027 年初的进展”上（见 markets.ts），水平与斜率
 * 一起缩放，相邻季度的差分推不出门槛，所以持续性可以取得高：几年里只有寥寥几个独立样本，平均不掉。设定值。
 */
export const MARKET_SHOCK_RHO = 0.8;
/**
 * 六类“AI 能做的份额”（capTarget）在 logit 上相对开局的进展：六类共用的冲击、各类自己的冲击，对数标准差。设定值。
 * 共用的挡住“拿前沿 G 去比 c_j”（门槛 G_j = G ÷ 进展比例，相对误差 ≈ σ_共）；自己的挡住类与类之间的回归（共用的在回归里约掉，
 * 门槛偏移 off_j 只差 1.3 个量级，杠杆小）。check-leak（种子 1–8）第一年末：前者误差中位 1.7 个量级、后者 3.0，面板 80% 宽 4.55。
 * 对收入影响小：落后前沿时触达比例 ≈ e^(−k·差距)，几乎不随 c_j 变；主要动的是“岗位交给 Grok”门槛的到达时间。代价是界面上的
 * 可卖份额按季度大起大落：c_j 在 0.5 上下时，P16–P84 约 0.15–0.85（can0 3%–6% 的类）、0.33–0.67（远程常规，can0 20%）。
 */
export const MARKET_SHOCK_CAP_COMMON_SD = 0.5;
export const MARKET_SHOCK_CAP_OWN_SD = 0.3;
/**
 * 六类“已经交给 AI 的份额”（aHat）在 logit 上相对开局的进展：共用、各类自己的，对数标准差。设定值。
 * 头几年 aHat 的进展 ∝ 1 / tauDep，σ_共 就是反推 tauDep 的对数误差：知道冲击怎么加的攻击者误差中位 ≈ 0.67 σ_共 / ln10 ≈ 0.09（log10），
 * 面板第 3 年 tauDep 的 80% 宽 0.23，1/4 是 0.06，σ_共 取 0.2 就没有余量了。check-leak（种子 1–8）第 1–3 年末最准的攻击误差中位
 * 0.32 / 0.17 / 0.19，面板 80% 宽 0.34 / 0.27 / 0.23。上限 ∝ aHat（期望不变，见 markets.ts），所以市场上限按季度浮动（P16–P84 ÷ 真值）：
 * 进展小时约 ±12–15%；aHat 到 0.2–0.3 时，远程常规类（done0 6%）约 0.65–1.35，done0 2% 的类约 0.45–1.6、1% 的约 0.35–1.7；
 * 相邻季度的变化约为它的 0.6 倍。
 * 没有取得更大，就是为了收入别太颠簸。
 */
export const MARKET_SHOCK_ADOPT_COMMON_SD = 0.3;
export const MARKET_SHOCK_ADOPT_OWN_SD = 0.12;
/** 前沿的地面算力进步、软件效率进步各自的加性冲击，OOM（标准差；减去 σ² v · ln10 / 2，让 10^ε 的期望为 1，见 markets.ts）。设定值。 */
export const MARKET_SHOCK_FRONTIER_SD_OOM = 0.07;
/** 前沿推进速度（“差距折合几个月”用）的对数标准差。设定值。 */
export const MARKET_SHOCK_FRONTIER_RATE_SD = 0.2;
/** 世界 AI 用电（现货市场上限、SPS 售电上限用）的对数标准差。设定值。 */
export const MARKET_SHOCK_POWER_SD = 0.15;
/**
 * 世界产出（六类工资总额、市场上限用）的对数标准差。设定值：世界产出里“自动化吸收进产出”的那部分（世界层 lnYa，按 tauDep 的
 * 时滞吸收）前三年多半只有 0.1%–7%，不加冲击时从份额进展为 0 的那一类（结构化体力在机器人覆盖率下限上）的上限就能精确倒出世界产出，
 * 再经 lnYa 反推 tauDep；5% 的持续性冲击把它盖住，又远小于份额冲击，对收入节奏几乎没有影响。
 */
export const MARKET_SHOCK_GWP_SD = 0.05;

// ---- M4-D：月面工业（lunar.ts；companies.ts 的月面掘进；projects.ts 的月面项目模板）----
// 归实现包 D（掩体与屏蔽、月壤造太阳翼/散热板/结构、质量投射器、遥操作与 ROB、月夜、阶段三的质量窗口）。
// 放：LUNAR_*（倍增天数 LUNAR_DOUBLING_DAYS = 420 见调度方 R-3、月夜下限、遥操作效率、掘进折减、月面太阳翼比功率、窗口天数）、
//     极地站址的面积上限（调度方 R-13）、质量投射器的占位（Ames 暑期研究量级，二手）。
// 实现时的说明：质量投射器不另设占位，单台直接用 START.engineering 的 1975 年暑期研究原文数（1.1 Mt/年、192 MW、2.4 km/s）；
// 月壤物料的比功率 LUNAR_PANEL_W_PER_KG 归轨道侧（二波 K 包），这里的产线、库存、发件箱一律按 kg 计。
// 月面项目模板的费用与工期在上面的 PROJECT_TEMPLATES 里（标 M4-D）。

/** 月面工业从这个阶段开始：之前 lunar 切片停在初值，月面掘进速度为 0（月面项目模板的 minPhase 也是 3）。 */
export const LUNAR_PHASE = 3;
/**
 * 月面产线自复制的倍增天数，满可用率时（可用率 a = 自主度 × 月夜因子 × 剂量因子 < 1 时，倍增要 LUNAR_DOUBLING_DAYS / a 天）。
 * 调度方 R-3：游戏性常数 420，不读 priors.T_sp。物理下界 364 天（一年）：START.engineering 的 NASA 1980 种子工厂
 * （selfReplicationSeedMass 100 吨、selfReplicationTime 1 年复制出一份自己）与光伏能量回收期 pvEnergyPaybackTime（1 年，
 * Fraunhofer）都是一年一倍。取 420，略慢于锚点；不许调到 364 以下（tests/m4-lunar.test.ts 检查）。
 */
export const LUNAR_DOUBLING_DAYS = 420;
/** 遥操作（ROB 公开之前）时月面机器人的产出，相对完全自主的比例，不含时延折减。设定值（设计 6.4 自行决定）。 */
export const LUNAR_TELEOP_PRODUCTIVITY = 0.2;
/**
 * 遥操作的时延罚：效率 = 1 / (1 + 这个值 × 往返时延秒数)。地月往返 2.565 s 时效率约 0.40，起步自主度 ≈ 0.2 × 0.40 ≈ 0.08。
 * 设定值，待核：M4_DATA.json 第 10 项（学术团队的分析，不是 NASA/ESA 的实验，二手：往返时延 2.6 s 时任务耗时增加 150%，
 * 即 ×2.5 → (2.5 − 1) / 2.6 ≈ 0.58）。设计稿原取 0.3（自行决定，起步自主度 ≈ 0.11）。
 */
export const LUNAR_LATENCY_PENALTY_PER_SECOND = (2.5 - 1) / 2.6;
/** 月夜里非极地部分在没有储能时还剩的产能比例（保温与少量储能的底子）。设定值（设计 6.5 自行决定）。 */
export const LUNAR_NIGHT_FLOOR = 0.1;
/** 没有掩体时，非极地设备过月夜的产能再乘这个数（约 −170 °C 的冷夜会冻坏设备）。设定值（设计 6.1 自行决定）。 */
export const LUNAR_NIGHT_NO_SHELTER_FACTOR = 0.5;
/**
 * 极地站址（常年日照、面积有限）最多能放多少发电功率，W；基地发电超过它的部分落在非极地，要过 14 天月夜（储能或停工）。调度方 R-13。
 * 设定值，待核：M4_DATA.json 第 9 项（南极候选区全年受光约 80%，二手；没有可用面积的数字）。1 GW ≈ 3 km² 竖立阵列
 * （1,361 W/m² × 25% 效率）。极地部分按常年日照算，不扣那 20%。
 */
export const LUNAR_POLAR_POWER_CAP_W = 1e9;
/**
 * 月面储能的单价相对 Megapack（START.world.megapackPricePerWh）的倍数：月面就地造（月壤储热一类），只从地球运电子件。
 * 设定值，待核：M4_DATA.json 与研究清单都没有这一项（推算：地球熔盐储热约 20–30 美元/kWh，二手）。
 */
export const LUNAR_STORAGE_COST_FACTOR = 0.2;
/**
 * 掩体最多能压掉多少电子件受的辐射剂量（设计 6.1 的 SHELTER_SHIELD_MAX）：全覆盖时剂量是无掩体的 10%。
 * 设定值（设计 6.1 原值），待核：M4_DATA.json 与研究清单都没有这一项。
 */
export const LUNAR_SHELTER_SHIELD_MAX = 0.9;
/**
 * 无掩体时辐射让月面设备损失的可用率（单粒子翻转、停机检修）。剂量因子（可用率的乘数）= 1 − 这个值 × (1 − SHIELD_MAX × 覆盖率)：
 * 无掩体 0.7，全覆盖 0.97。设定值（自行决定；设计 6.1 写的“1 − 0.9 × 覆盖率”是剂量本身，直接乘进可用率会让掩体越多产能越低）。
 */
export const LUNAR_DOSE_LOSS = 0.3;
/** 每瓦基地发电要多少 m³ 掩体（控制间、电子件、机器人检修间随基地规模走），m³/W：1 GW 约 1 万 m³。设定值。 */
export const LUNAR_SHELTER_M3_PER_W = 1e-5;
/**
 * 月面掘进相对地球的折减（1/6 g、真空、没有水冷；设计 6.1 自行决定）：月面掘进速度 = START 掘进速度 × 这个值 × 自主度。
 * 设定值，待核：M4_DATA.json 第 13 项（找不到量化的月面折减；地球 TBM 每周 200–1,600 m，二手）。
 */
export const LUNAR_TUNNEL_FACTOR = 0.3;
/** 月面隧道截面积，m²：Prufrock 的 12 英尺内径（3.66 m）→ π × 1.83² ≈ 10.5 m²。设定值，待核：M4_DATA.json 与研究清单都没有这一项（二手）。 */
export const LUNAR_TUNNEL_CROSS_SECTION_M2 = 10.5;
/**
 * 每多少 m³ 的掩体订单配一台掘进机：台数 = 掩体总体积 / 这个值（按体积配，拆成小项目不会多出机器）。
 * 一台满速（自主度 1）每天约 240 m³，约 200 天挖完自己那份。设定值。
 */
export const LUNAR_TUNNEL_M3_PER_TBM = 5e4;
/** 月面基地建成时自带的发电，W（随基地落月的种子电源）。设定值。 */
export const LUNAR_BASE_SEED_POWER_W = 1e8;
/**
 * 每 1 kg/年 的月壤产线产能满负荷要多少电，W。设定值，待核：M4_DATA.json 与研究清单都没有这一项（推算：约 10 kWh/kg；
 * 熔融月壤电解制氧与金属约 10–15 kWh/kg，烧结玻璃与结构件更低，二手），10,000 Wh ÷ (364 × 24 h) ≈ 1.15 W。
 */
export const LUNAR_PLANT_W_PER_KG_PER_YEAR = 1.15;
/**
 * 每台月面 Optimus 撑得起多少 kg/年 的产线产能（自复制的人手上限；再乘 techEffect('lunarProductivity')）。
 * 设定值，待核：M4_DATA.json 与研究清单都没有这一项（推算：约 100 吨/年；地球钢铁业约 300 吨/人/年，二手）；
 * 末年 3,500 万吨/年 要约 35 万台。
 */
export const LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS = 1e5;
/**
 * 自复制每多出 1 kg/年 的产能要消耗多少 kg 地球物资（芯片、电子件这类月壤造不了的“维生素”）。地球送到月面的物资
 * （launch.today.deliveredKg.lunarCargo）先进月面库存，自复制从库存里扣，库存不够就封顶。设定值，待核：M4_DATA.json 与
 * 研究清单都没有这一项（推算：物料闭合 99.9%；NASA 1980 种子工厂估 90–96%，这里只算电子件，约占机器质量的 0.1%，二手）。
 */
export const LUNAR_VITAMIN_KG_PER_KG_YEAR = 1e-3;
/** 质量投射器投出、没被接住的比例（进 cum.lostKg）。设定值。 */
export const LUNAR_DRIVER_LOSS_SHARE = 0.01;
/** 阶段三质量窗口的天数（“364 天里新增在轨质量过半来自月球”，设计 6.6 自行决定）；定长环形缓冲，按游戏日取模。 */
export const LUNAR_WINDOW_DAYS = DAYS_PER_YEAR;
/**
 * 从地球买的月壤产线越买越贵（M4 修复 G2，调度方 R-35，J 的 R-24 修法）：三条月壤产线已立项、没砍掉的规模合计 P（kg/年，在建 + 完工；
 * 自复制长出来的不算）超过 LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR 之后，边际单价 = 模板表单价 costPerSize ×
 * (1 + (P − FREE) / LUNAR_PLANT_IMPORT_REF_KG_PER_YEAR)^LUNAR_PLANT_IMPORT_EXP；一个项目的费用 = 边际单价从立项前的 P0 积到 P0 + 规模
 * （解析积分，拆成几个小项目买、建完再买都一样贵）。额度略大于默认策略的种子（POLICY_P3_SEED_DRIVERS × 投射器吞吐 = 2.2 Mt/年），
 * 默认玩家不受影响。设定值（游戏性）：J 在副本里量过 REF 1e9 / 5e8、EXP 2 / 3 四组，选了这组。G2 实测（参考线种子 1–3，阶段三默认 40.7–41.7 分钟）：
 * 进阶段三多买 10 Mt/年（绕过下面的人手上限直接立，计划约 28 万亿美元）91–95 分钟（J 量的线性价是 26 分钟）；正常立项时最大的太阳翼那条
 * 被人手上限挡下；入口花四分之一现金买（+2.1–2.7 Mt/年）34–35 分钟。
 */
export const LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR = 2.5e9;
export const LUNAR_PLANT_IMPORT_REF_KG_PER_YEAR = 5e8;
export const LUNAR_PLANT_IMPORT_EXP = 2;
/**
 * 立项的人手上限（R-35 的陷阱：付不起的超大项目按计划日费用占人手，所有项目一直降到最低速度）：阶段二起，立完之后在建项目要的人手
 * 超过现有人手（人类员工 + 工厂 Optimus）的这么多倍就不让立。取 1 / LABOUR_MIN_FACTOR：超过它以后人手系数已经压在下限，
 * 再多的计划工作量只是让所有项目一起按最低速度拖着。默认玩家立项后最高约 2.6 倍（参考线 2.25、抽样线 2.63，20 个种子），碰不到。
 */
export const PROJECT_LABOUR_BLOCK_MULTIPLE = 1 / LABOUR_MIN_FACTOR;
/** 掩体卡：Boring 现金够在建项目付这么多天以下时用警告色（R-38；与默认策略补钱的线 POLICY_P3_BORING_LOW_DAYS 同值，各自独立）。 */
export const BORING_CASH_WARN_DAYS = 30;
/** 掩体卡的“注资”按钮一次补到够付这么多天（R-38；与默认策略补到的天数 POLICY_P3_BORING_RESERVE_DAYS 同值，各自独立）。 */
export const BORING_CASH_TOPUP_DAYS = 120;

// ---- M4-E：发射扩张（launch.ts）----
// 归实现包 E（Starship 200 吨运力、发射台年上限档、环评扩容项目、地月货运）。
// 放：PAD_ANNUAL_CAP_*（一天多次发射的上限档，调度方 R-2：项目 + 节点双解锁）、LAUNCH_SITE_EXPANSION_MUL、POLICY_MAX_CONCURRENT_PADS_LATE 等。

/**
 * 一天多次档的发射台年上限，次/年（≈ 每 1.8 天一次）。设定值；FAA 现值 25 / 44 仍在 START 不动。
 * 只有“做过环评扩容的台”且 multiDailyLaunch 节点解锁（techUnlocked 'padCapMultiDaily'）时才升到这个数（调度方 R-2 双解锁）。
 */
export const PAD_ANNUAL_CAP_MULTIDAILY = 200;
/** 一次环评扩容把一个发射台的年上限乘多少（设定值）。 */
export const LAUNCH_SITE_EXPANSION_MUL = 1.5;
/** 阶段 ≥ 2 默认策略同时在建的发射台数上限（给包 I 用；本包不改 policy.ts）。设定值，对应设计第 11 节“14 台”量级。 */
export const POLICY_MAX_CONCURRENT_PADS_LATE = 6;

/**
 * 地月货运：一次送到月面要几次 Starship 飞行（含在轨加注），launch.cislunarMultiplier 的初值（越小越好；deepSpaceTug 节点改善）。
 * 设定值，待核：见 M4 研究清单 R-11（公开讨论里 Artemis HLS 的加注次数区间 4–22，取偏低值）。
 */
export const LUNAR_CARGO_FLIGHTS_PER_DELIVERY = 6;

// ---- M4-F：算力分配与回传带宽（compute.ts；policy.ts 的 computeAlloc 规则）----
// 归实现包 F（不是地基包）：回传带宽封顶可卖的在轨算力、开放“算力分配”业务域（调度方 R-7：阶段一不可委托、规则不生效）。
// 回传带宽按 Starlink 网络算（orbital.backhaulCapacityBps），不按单星链路，所以没有 SAT_LINK_BPS_BASE（spec.linkBps 恒为 0）。

/**
 * 回传每 FLOP 算力要的比特数，bit/FLOP（FLOP 按游戏口径：芯片峰值，即 START chipEfficiencyH100 那套 FP16 稠密算力）。
 * 设定值，待核：M4_DATA.json 第 6 项（推算，证据 D）。推理服务的流量 ≈ token：每 token 约 32–36 bit（英文 / 代码约 4–4.5 字符；
 * 中文约 1.5 字 × 3 字节），每 token 约 2 × 激活参数 FLOP。折成每峰值 FLOP：DeepSeek-R1（激活 37B）在 B200 上 5,842 token/s/GPU
 * （MLPerf Offline，第 6 项）× 36 bit ÷ B200 的 FP16 稠密峰值约 2.25e15 FLOP/s ≈ 0.9e-10；Llama-2-70B 在 H100 上约 3,000 token/s
 * × 32 bit ÷ 9.9e14 ≈ 1.0e-10（第 6 项按“有效 FLOP”算是 4.9e-10，峰值利用率约两成）。区间约 1e-11（激活参数大一个量级的前沿模型）
 * 到 1e-9（图像生成、多模态输入；设计占位的 1e-9 在这一头）。取 1e-10。
 */
export const BACKHAUL_BITS_PER_FLOP = 1e-10;
/**
 * Starlink 全网下行容量里分给在轨算力回传的份额（回传带宽 = 份额 × companies.starlinkCapacityBps × techEffect('starlinkCapacity')）。
 * 设定值：网络主要卖给用户，回传只拿一小份（不从用户侧扣，见 compute.ts 文件头）。按上面的 bit/FLOP，1% 的份额在卖出的在轨算力
 * 到百 GW 量级（阶段二末、阶段三）时才封顶；阶段二入口（网络约 2 Pbit/s）能卖约 2e23 FLOP/s，是当时在轨算力的约 50 倍。
 */
export const BACKHAUL_NETWORK_SHARE = 0.01;
/**
 * 训练的影子价，美元/(FLOP/s)/年，按开局芯片能效（START chipEfficiencyH100）计价。默认策略的 computeAlloc 规则（设计 5.8）用：
 * v_train = 它 × (chipEfficiencyH100 / chips.flopsPerJ)。按当代芯片每瓦算力折算，是因为出租、服务的每 FLOP
 * 价格跟着芯片进步一路跌（阶段二八年跌两三个量级），不折算的常数影子价几年内就压过一切，默认策略会把算力全转训练。
 * 设定值：与现货价同一量级（开局现货 = 8.5 × 1.75 / 1.4e12 ≈ 1.1e-11），取约三成。
 * M4 修复 G1（R-32）去掉了式子里的 × (1 + 落后前沿的量级)（理由见 compute.trainShadowUsdPerFlopsYear），数值没改：参考世界线种子 1
 * 进入阶段二那天 v_train / v_serve 从 0.44 变成 0.19；同一个种子默认策略的训练份额阶段二约 14%、阶段三约 12–21%（修前阶段二约 25%，
 * 阶段三平均 53%、最高 74%）。入口那天的训练份额从开局的一半降下来，算力收入往上走，不掉台阶。服务需求和现货市场都吃满时
 * （例如抽样世界线种子 2 的阶段三后段），剩下的算力照旧全归训练。
 */
export const TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR = 3e-12;
/** computeAlloc 规则：服务份额的下限（Grok 的产品一直开着；也让“每 FLOP/s 的服务收入”读数一直有值）。设定值。 */
export const POLICY_COMPUTE_SERVE_MIN_SHARE = 0.1;
/** computeAlloc 规则：三项份额里最大的变化超过它才改（不每周来回调）。设定值。 */
export const POLICY_COMPUTE_ALLOC_HYSTERESIS = 0.05;
/**
 * computeAlloc 规则：现货与服务谁先填时，现在份额大的那一项的价值按这个倍数算（另一项要贵出这么多才换）。两者都按 FLOP 线性挣钱，
 * 价值接近时不加这一条会每隔几周整块翻一次。设定值。
 */
export const POLICY_COMPUTE_ALLOC_SWITCH_MARGIN = 1.15;

// ---- M4-G：门槛、流速、科技树解锁与离线（phases.ts、pacing.ts、tech.ts、data/tech.ts、save/offline.ts）----
// 归实现包 G（科技树 phase ≥ 4 才锁定、阶段三节点的真效果、预研与可重复的工程迭代节点（调度方 R-8 的 C + D）、离线按阶段流速（R-12））。
// 放：可重复节点的工作量倍数与等级上限、预研相关的常数等。流速本身仍是上面「日历与流速」小节的 BASE_DAYS_PER_MINUTE 与
// 「阶段门槛」小节的 PHASE_SPEED_FACTOR，sim/pacing.ts 读它们。
// 实现时的说明：预研（R-8 C）没有新常数——能预研的范围固定是“下一个阶段”。可重复节点的等级上限不是常数，由 data/tech.ts 用
// START 的物理极限推出（发射降本迭代：总的入轨成本倍数不能把每次飞行压到推进剂成本以下）。M3-C 的 TECH_SET 里
// padMultiDailyMul、backhaulBusCostMul、massDriverFlightCostMul 三项从此不再被节点表读（被下面的数取代），按规则只追加不删。
// 例外：在轨算力回传的 backhaulCapacityMul 按设计 5.3 的名字和调度方的要求加在 M3-C 的 TECH_SET 末尾（本节以外唯一的一处改动）。

/**
 * 一天多次发射节点把发射台最短周转压到的天数（E 包交接：否则每台受周转限制到不了一天多次档的 PAD_ANNUAL_CAP_MULTIDAILY = 200 次/年；
 * 364 / 1.8 ≈ 202 次/年，年上限 200 成为约束）。设定值：现实里 Starship 没有这个数；Falcon 9 同一发射台最短约 45 小时 ≈ 1.9 天（二手）。
 * data/tech.ts 用它和现有周转基准（复用后 PAD_TURNAROUND_DAYS_REUSE × 快速周转节点的倍数 = 12 天）反推节点的倍数。
 */
export const PAD_TURNAROUND_DAYS_MULTIDAILY = 1.8;
/** 地月中继节点给月面遥操作效率（techEffect 'teleopProductivity'）乘的倍数（设计 8.2）。设定值。 */
export const LUNAR_RELAY_GAIN = 1.5;
/** 月面作业节点给月面 Optimus 产出（techEffect 'lunarProductivity'）乘的倍数（设计 8.2）。设定值。 */
export const LUNAR_OPS_GAIN = 1.5;
/**
 * 体力类 Grok 节点给体力市场可卖份额加的比例（设计 8.2 写作“+FLEET_PHYS_SHARE_GAIN”）。physSaleableShare 是倍数键，
 * 按 ×(1 + 这个值) 写进节点表；份额不超过 1 由读点（C 包 markets）保证。设定值。
 */
export const FLEET_PHYS_SHARE_GAIN = 0.25;
/**
 * M4 起节点效果的分档（设定值，没有现实数字；有现实锚点的倍数由 data/tech.ts 用 START 推出）。M3-C 的 TECH_SET 在上面的小节里，
 * 本包只能在这一节追加，所以另起一张表。mul 乘到效果键上（越小越好的键用小于 1 的数），slots 加到加成键上。
 */
export const TECH_SET_M4 = {
  optimusLineCapMul: 2,          // 百万台产线：单条 Optimus 产线年产上限 ×2（调度方补）
  optimusRecallMul: 0.5,         // Optimus 可靠性研究：召回概率减半（设计 8.3）
  optimusLaborMul: 1.5,          // 工厂上岗：每台工厂 Optimus 的人年 ×1.5（设计 8.3；阶段一节点，读点处只在阶段 ≥ 2 生效）
  cybercabLineCapMul: 2,         // Cybercab 量产：单线年产上限 ×2（设计 8.3；同上）
  terafabRampMul: 0.7,           // 良率爬坡、先进制程：Terafab 良率爬坡天数各 ×0.7（设计 5.4 / 8.3）
  cislunarMul: 0.5,              // 深空拖船：地月货运每次要的架次 ×0.5（设计 8.2）
  relayStarlinkMul: 1.25,        // 地月中继：Starlink 网络容量 ×1.25（设计 8.2，保留 M3 占位的量级）
  insituComputeMul: 1.25,        // 就地制造（在轨封装）：计算载荷比功率 ×1.25（设计 8.2）
  insituBusCostMul: 0.9,         // 就地制造：卫星平台成本 ×0.9（设计 8.2）
  researcherCostMul: 0.5,        // 研究员智能体群：研究人力单价减半，同样的钱买两倍人年（设计 8.2）
  swarmShellCapacityMul: 2,      // 群体轨道协调：每个壳层的容量 ×2（设计 8.2）
  swarmKesslerMul: 0.5,          // 群体轨道协调：碰撞级联风险减半（设计 8.2）
  scalableOversightSlots: 4,     // 可扩展监督：监督容量 +4 格（设计 8.2）
} as const;
/** 可重复的工程迭代节点（R-8 D）：每做完一级，下一级的工作量乘这个数（设计 8.4：每次 ×2）。设定值。 */
export const TECH_REPEAT_WORK_GROWTH = 2;
/** 发射降本迭代每级给入轨成本（techEffect 'flightCost'）乘的倍数（设计 8.4 的例子：每级 −5%）。设定值；等级上限见 data/tech.ts。 */
export const TECH_REPEAT_FLIGHT_COST_MUL = 0.95;

// ---- M4-K：月面物料上轨道装配、跨包不变量（orbital.ts 的物料仓与计算套件；invariants.ts 的 I-3 两条链、I-5、I-6）----
// 归实现包 K（一波第二批）。放：月面物料的等效性能（太阳翼比功率、月壤散热板面密度、结构件质量倍数）、计算套件里地球平台件的份额、
// 物料仓的缓冲天数、不变量 I-6 的单日增长上限，以及按规格档的平台占比表（chips 与 orbital 共用）。

/**
 * 规格档 → 平台质量占比（orbital.busShareOf 与 chips 估算单星芯片功率共用；值就是上面「M4-A」的两个常数，ai1 逐位不变）。
 * 放在数据层：chips.ts 读这张表就不用 import orbital.ts（orbital.ts 已经 import chips.ts，反过来会成环）。
 */
export const SAT_BUS_MASS_SHARE_BY_CLASS: Readonly<Record<'ai1' | 'heavy', number>> = { ai1: SAT_BUS_MASS_SHARE, heavy: SAT_HEAVY_BUS_MASS_SHARE };

/**
 * 月壤工艺太阳翼的比功率（标称发电），W/kg（设计 6.2 的 150：约为阶段三地球薄膜 250+ W/kg 的 0.6）。
 * 设定值，待核：M4_DATA.json 第 8 项（查不到月壤电池的比功率；地球同类薄膜 / 砷化镓空间阵列常见 100–300 W/kg，未核）。
 */
export const LUNAR_PANEL_W_PER_KG = 150;
/**
 * 月壤散热板（熔融月壤电解得到的铝、铁做翅片，没有热管工质和复合材料）的面密度，kg/m²；地球热管式是
 * START.engineering.radiatorArealDensityHeatPipe（5 kg/m²）。设定值，待核：M4_DATA.json 与研究清单都没有这一项（取地球热管式的 2 倍）。
 */
export const LUNAR_RADIATOR_KG_PER_M2 = 10;
/**
 * 月面造的结构件相对地球结构件的质量倍数（同样刚度，用月面冶炼的铝、铁、玻璃纤维代替碳纤维复合材料）。
 * 设定值，待核：M4_DATA.json 与研究清单都没有这一项。
 */
export const LUNAR_STRUCTURE_MASS_FACTOR = 1.5;
/**
 * 计算套件里从地球带的平台件占整星平台质量的份额：星务计算机、姿控、电推、电源管理、激光终端这类月壤造不了的电子与机电件；
 * 其余（主结构、支架、线束）月面造。设定值，待核：航天器干质量的常见分配（结构与线束约占平台的一半多），没有查证来源。
 */
export const LUNAR_KIT_CORE_BUS_SHARE = 0.4;
/**
 * 在轨物料仓的上限：每类物料最多留“在途与在仓的计算套件要用的 + 卫星产线这么多天要用的”，多出来的当天丢弃（离轨处理，
 * 记在 orbital.depot.scrappedKg）。没有产线时只留套件要用的。设定值：一个月，够吸收月夜和发射排期的起伏。
 */
export const LUNAR_DEPOT_BUFFER_DAYS = 30;
/**
 * 不变量 I-6 的单日增长上限（设计第 12 节；取代 PLAN 的“单步增长超过 5% 时自动细分子步”，设计差异 #3）。
 * 对在轨发电、月壤三条产线、Optimus 年产检查 x_t ≤ x_{t−1} × (1 + MAX_DAILY_GROWTH) + 当天的一次性跃升（白名单见 invariants.ts「M4-K」）。
 */
export const MAX_DAILY_GROWTH = 0.05;

// ---- M4-L：太阳能发电卫星（SPS）、整流天线、售电（sps.ts 与 orbital.ts；projects 的 rectenna 模板；ground 的电费抵扣）----
// 归实现包 L（调度方 R-17）。现实锚点（1978 年参考系统的效率链、质量表、整流天线面积、频率）在 START.engineering 的 sps* 各项；
// 这里只放查不到的设定值。GEO 半径与圆周是物理常数，在 physics.ts。整流天线模板的计划工期写在上面的 PROJECT_TEMPLATES 里。

/**
 * GEO 上相邻两颗 SPS 的间距，m：槽位数 = floor(GEO 圆周 / 间距)，每颗按 1978 参考系统的单星规模（太阳阵输出 9.08 GW）算，
 * 所以 GEO 能放的 SPS 发电约 2,649 × 9.08 GW ≈ 24 TW（阶段三门槛 10 TW 放得下，再往上要离开 GEO）。
 * 设定值，待核：参考系统单星 5.3 km × 10.4 km，取约 10 倍星长的间距（相互遮挡、碰撞规避、给通信卫星留轨位）；没有查到 SPS 星座轨位间距的研究。
 */
export const SPS_GEO_SPACING_M = 100e3;
/**
 * GEO 的年均日照可用率（春分、秋分前后各约 44 天、每天最长约 70 分钟进地影）。乘在波束功率上，不乘装机发电（阶段三门槛按装机，R-1）。
 * 设定值，待核：按地影几何（半角 arcsin(地球半径 / GEO 半径) ≈ 8.7°）估算约 0.991，没有查一手来源。
 */
export const SPS_GEO_ECLIPSE_AVAILABILITY = 0.99;
/**
 * GEO 年剂量相对太阳同步轨道基线（START.engineering.leoDosePerYearSso）的倍数（GEO 在辐射带外缘，太阳质子事件没有地磁屏蔽）。
 * SPS 没有芯片，所以只进读数 spec.radiationRadPerYear，不进退化公式（太阳阵的剂量–退化关系查不到，年退化直接取下面的设定值）。设定值，待核。
 */
export const SPS_GEO_DOSE_MUL = 3;
/**
 * SPS 太阳阵的年退化：在轨“单元”连续减少，记账同算力卫星（质量按地球、月面两部分记进移除量，GEO 槽位跟着空出）。
 * 设定值，待核：比算力卫星的 SAT_DEGRADATION_PER_YEAR（3%）低——没有芯片；1978 参考系统按 30 年寿命设计（START spsDesignLife）。
 */
export const SPS_ARRAY_DEGRADATION_PER_YEAR = 0.02;
/** GEO 的碰撞与碎片年损失（记账同上）。设定值，待核：GEO 碎片稀少、相对速度低，取太阳阵退化的二十分之一。 */
export const SPS_GEO_COLLISION_LOSS_PER_YEAR = 0.001;
/**
 * 地球造的发射机电子件（固态功放、相控阵模块）每瓦质量，相对 1978 参考系统发射子阵（速调管 + 波导：START spsTransmitterSubarrayMass ÷
 * spsArrayOutputPerSatellite ≈ 0.79 g/W 发电）的倍数；散热板、结构、配电用月面物料。设定值，待核：固态功放比速调管轻、波导与支撑结构改用
 * 月面铝，取十分之一（约 0.08 g/W，10 TW 要地球送约 79 万吨）；没有查到现代空间功放的整机比质量。
 */
export const SPS_TX_MASS_FACTOR = 0.1;
/** 发射机电子件的造价，美元 / W（发电）；10 TW 约 1 万亿美元。设定值，待核：没有现实数字，按“只是电子件，比地面光伏组件便宜一个量级”取。 */
export const SPS_TX_USD_PER_W = 0.1;
/**
 * 一件 SPS 发射机套件（装船单位）的质量，kg。launch 只整件装（loadableComputeKg），必须小于单次运力（START starshipPayload 100 吨），
 * 否则排在清单头部的套件装不上，会堵住整条清单。设定值：10 吨（约 1.3 亿 W 发电）。
 */
export const SPS_KIT_MODULE_KG = 10e3;
/**
 * 发射机散热板温度，K（固态功放的底板）。散热板面积 = 发射机废热（进发射机的直流 × (1 − 直流转微波效率)）÷ 2εσT⁴，
 * 质量 = 面积 × LUNAR_RADIATOR_KG_PER_M2（月壤散热板）。设定值，待核：GaN 功放底板常见 85 °C 上下，取 350 K。
 */
export const SPS_TX_RADIATOR_TEMP_K = 350;
/**
 * 整流天线造价，美元 / W（直流输出）。设定值，待核：1978 参考系统的整流天线 10 km × 13 km（START spsRectennaAreaPerSatellite），
 * 主体是地网、偶极子和二极管，比同功率的地面光伏场简单；没有查到现代造价，取 0.5 美元/W。
 */
export const RECTENNA_COST_PER_W = 0.5;
/** 售电上限：世界 AI 机房用电（world.reading.aiPowerGW，公开统计量）里 SPS 最多能卖的份额（要靠近整流天线、接得上电网、签得到长约）。设定值，待核。 */
export const SPS_WORLD_AI_SHARE_MAX = 0.25;
/** 售电价相对 START 每瓦年电费（START.world.dataCenterEnergyCostPerWattYear）的倍数：长约要比电网便宜才有人买。设定值，待核。 */
export const SPS_POWER_PRICE_FACTOR = 0.8;

// ---- M4-I：阶段二的默认策略与节奏（policy.ts；tools/simulate.ts 的节奏闸门）----
// 归二波包 I-a（阶段三的策略与节奏归 I-b）。放：阶段二默认策略的阈值、ROB「提前布局」的提前天数。为阶段二节奏调过的别处常数在原处
// 注明改前改后和理由，这里只留索引：STARSHIP_BUILD_SLOTS 3 → 12、STARSHIP_SPARE_VEHICLES 1 → 6（都在 M2 的 S2 小节）。
// 只核对、没改的：SHELL_DEFS 的壳层容量（A 包交接，理由写在原处）、OPTIMUS_RECALL_*（C 包交接：召回停产没有把阶段二推出区间）。

/**
 * ROB「提前布局」的真效果（设计 10.1 末行）：选“提前布局”月面机器人在 ROB 公开时马上完全自主；选“观望”要等到 ROB 公开满
 * 这么多天（events.ts 开决策时推 'robPending'、到时推 'robAdopted'；lunar.lunarAutonomy 只读 announced）。设定值：半年。
 */
export const ROB_EARLY_LEAD_DAYS = 180;
/** 阶段二默认策略的 Optimus 年产目标 = 门槛 PHASE2_OPTIMUS_PER_YEAR × 这个倍数（设计 10.1：留一成余量）。 */
export const POLICY_OPTIMUS_TARGET_MARGIN = 1.1;
/** 默认策略新立 Optimus 产线的规模粒度，台/年（差额按它向上取整）。 */
export const POLICY_OPTIMUS_LINE_STEP = 1e5;
/** 阶段二起默认策略造的卫星规格档（见 policy.playerSettings 的理由）。 */
export const POLICY_P2_SIZE_CLASS: 'ai1' | 'heavy' = 'heavy';
/**
 * 阶段二卫星产线规划的芯片上限：产线年产要的芯片不超过“一年能给在轨的芯片”（外购能力 + Terafab 产出与在建模块 − Optimus）的这个倍数。
 * 比芯片多建一点，芯片卡住时立 Terafab 模块；不按百吉瓦的缺口一次建满（产线会闲着、钱压在产线上）。设定值。
 */
export const POLICY_LINE_CHIP_HEADROOM = 1.2;
/** Terafab 模块的规模 = 芯片缺口 × 这个倍数（设计 10.1）。 */
export const POLICY_TERAFAB_GAP_MULT = 1.5;
/** Terafab 规划的计划期，年：在轨算力离目标还差的按这么多年补齐，算一年要多少芯片（policy.plannedChipNeedWPerYear）。设定值。 */
export const POLICY_TERAFAB_PLAN_YEARS = 3;
/** Terafab 模块规模的粒度，片/月（1,000 片/月 ≈ 0.36 GW/年，造价约 77 亿美元）。 */
export const POLICY_TERAFAB_MODULE_STEP = 1000;
/** 单个 Terafab 模块的造价不超过这么多天的日预算（钱紧时不一次压上整个缺口）。设定值。 */
export const POLICY_TERAFAB_MODULE_BUDGET_DAYS = 120;
/** 默认策略同时在建的 Terafab 模块上限。设定值。 */
export const POLICY_MAX_CONCURRENT_MODULES = 2;
/** 岗位交给 Grok：默认策略每次调整的份额（设计 10.1：先交一半，再交全部）。 */
export const POLICY_JOBS_TO_GROK_STEP = 0.5;
/**
 * 阶段二产线规划的在轨算力目标 = 门槛 × 这个倍数。产线按“缺口 ÷ 计划期”规划，越接近门槛年产目标越小，最后一段走得很慢
 * （种子 1 最后两年线性爬、现金堆到上万亿）；留余量，也抵掉辐射老化。设定值。
 */
export const POLICY_P2_ORBITAL_TARGET_MARGIN = 1.25;
/**
 * 阶段二卫星年产跟着发射走：待发射的积压目标 = 这么多天的运力；多出来的按 POLICY_P2_BACKLOG_CLEAR_YEARS 消化（少造），
 * 不够时多造（不超过产线能力）。发射卡住时不把芯片和平台的钱压在地面上等发射的卫星里。设定值。
 */
export const POLICY_P2_BACKLOG_DAYS = 30;
export const POLICY_P2_BACKLOG_CLEAR_YEARS = 0.25;
/** 阶段二卫星年产目标与现行值相差超过产线能力的这个比例才改（不每次询问都改）。 */
export const POLICY_P2_PRODUCTION_HYSTERESIS = 0.05;
/** 阶段二起新立地面机房要求芯片的利用率低于这个值（门槛按在轨算力算，芯片紧时机房会把芯片从卫星那边分走）。设定值。 */
export const POLICY_P2_GROUND_DC_CHIP_UTIL = 0.8;

// ---- M4-I-b：阶段三的默认策略（policy.ts 文件头「M4-I-b」）----
// 月面的规则是“买种子、靠自复制长、其余投入跟着产线走”：三条月壤产线只立一次种子（之后靠自复制，D 包模板注释的本意），
// 电源、掩体、投射器、储能、月面 Optimus、地月货运都按“产线在若干天后会长到多大”提前备好，SPS 年建造量跟着投射器走。

/**
 * 月壤产线的种子规模（三条合计）= 这么多台质量投射器的额定吞吐（START massDriverThroughput，1.1 Mt/年），三条按 SPS_NEED_PER_W 的配比分：
 * 头几台投射器一上线就有料可投，之后产线靠自复制长，投射器跟着加。设定值：D 包模板注释“起步买 100 万吨/年 的种子产能约 200 亿美元，
 * 之后靠自复制”的量级。
 */
export const POLICY_P3_SEED_DRIVERS = 2;
/** 产线在这么多天后会长到的产能（按满可用率的自复制推算）超过已有 + 在建的电源、投射器、掩体、储能、月面 Optimus 能撑的，就立项补。设定值。 */
export const POLICY_P3_TRIGGER_DAYS = 300;
/** 补的时候按这么多天后的产能定规模（比触发的天数多，项目不至于每周立一个）。设定值：约等于第二个同类项目（routine 拖期、加急）的工期 + 半年。 */
export const POLICY_P3_AHEAD_DAYS = 480;
/**
 * 掩体比电源再提前这么多天（触发与规模都按“这么多天之后”的发电）：掩体完工后还要掘进（新订的一份占总体积四成时约 80 天），
 * 和电源同时完工时，电源一并网覆盖率就掉。设定值：掘进约 80 天 + routine 拖期的离散。
 */
export const POLICY_P3_SHELTER_LEAD_DAYS = 120;
/**
 * 第一份掩体按要的体积的这么多倍订：掘进机台数 = 订下的体积 / 每台 5 万 m³，所以第一份（没有已掘的垫底）不管订多少都要约 207 天
 * 才掘完；订三倍，要的那三分之一约 70 天掘出来，基地建成时就有覆盖。掩体约 0.05 美元/W，多订的钱可以忽略。设定值。
 */
export const POLICY_P3_SHELTER_FIRST_MULT = 3;
/** 储能比电源提前这么多天（同一个模板工期、各自拖期，同时立的话约一半的时候储能晚于电源建成，月夜打折）。设定值。 */
export const POLICY_P3_STORAGE_LEAD_DAYS = 60;
/** 每种月面项目同时在建的上限（规模按缺口定，不靠多开）。设定值。 */
export const POLICY_P3_MAX_CONCURRENT = 2;
/** 月面 Optimus = 自复制要的台数（产能 ÷ 每台撑得起的产能）× 这个倍数（留余量：退役、产线超前长）。设定值。 */
export const POLICY_P3_OPTIMUS_MARGIN = 1.25;
/** 月面 Optimus 份额的粒度（向上取整）与改动的最小差额。设定值。 */
export const POLICY_P3_OPTIMUS_SHARE_STEP = 0.005;
/** 地月货运（维生素物资）= 一年自复制要消耗的物资 × 这个倍数 − 库存。设定值。 */
export const POLICY_P3_CARGO_MARGIN = 1.5;
/** 地月货运份额的粒度（向上取整）与上限。设定值。 */
export const POLICY_P3_CARGO_SHARE_STEP = 0.01;
export const POLICY_P3_CARGO_SHARE_MAX = 0.2;
/** SPS 年建造量 = 投射器（已有 + 在建）额定吞吐能造的 SPS × 这个倍数：建造量高于来料时只按来料造，不会囤，见 policy.spsBuildRateWanted。设定值。 */
export const POLICY_P3_SPS_RATE_HEADROOM = 1.25;
/** SPS 年建造量与现行值相差超过这个比例才改。设定值。 */
export const POLICY_P3_SPS_RATE_HYSTERESIS = 0.05;
/** 整流天线按“这么多年后的 SPS 发电”封顶（整流天线计划工期一年，第一座按 mature 拖期）。设定值。 */
export const POLICY_P3_RECTENNA_LEAD_YEARS = 2;
/** 整流天线：规划容量比已有 + 在建多出这个比例才立项（不每周立一座小的）。设定值。 */
export const POLICY_P3_RECTENNA_STEP_SHARE = 0.25;
/** 人手利用率（optimus.labour 需求 / 供给）高于这个值时不立整流天线（不在关键路径上、按造价算的人手多）。设定值。 */
export const POLICY_P3_RECTENNA_MAX_LABOUR_UTIL = 0.8;
/**
 * 月面掩体由 Boring 出钱（模板 unit = 'boring'），Boring 的现金池不跟集团合并。它的现金少于在建项目这么多天的日费用时，
 * 默认策略从受管资金池按关联交易（供货结算）补到 POLICY_P3_BORING_RESERVE_DAYS 天，不超过当年关联交易额度的余量；额度用完时
 * 差的部分由 Boring 私募。设定值。
 */
export const POLICY_P3_BORING_LOW_DAYS = 30;
export const POLICY_P3_BORING_RESERVE_DAYS = 120;

// ---- M4-I（修复包 G3）：Terafab 加急档的滞回（policy.ts 的 terafab 资金档）----
/** 已在加急（funding 3）的 Terafab 项目：资金压力比（需求 / 供给）超过这个值才降回常规档。加急 ×1.6 自己会把压力比推过 1，所以要比 1 高一点。设定值。 */
export const POLICY_RUSH_DROP_RATIO = 1.1;
/** 不在加急的 Terafab 项目：预计升档后的压力比（加上升档多出的日费用）不超过这个值才升到加急。设定值。 */
export const POLICY_RUSH_RAISE_RATIO = 1.0;

// ---- M4-G8：研究空转（S14；tech.ts、data/tech.ts、policy.ts 的研究队列；设计 M5_DESIGN_B 第 4 节，调度方 QB-6、QB-7）----
// 两层：普通节点的工作量按所属阶段乘一个固定的小倍数（只管“树别太小”，不按阶段入口的研究速度定标——阶段三入口的速度跨 4 个量级）；
// 剩下的研究量交给每个子系统一个可重复节点：第 k 级工作量 = 基数 × TECH_REPEAT_WORK_GROWTH^(k−1)（几何增长，研究速度指数涨时匀速升级），
// 每级把离物理极限的剩余差距缩小 f（sim/tech.repeatEffectMul），永远到不了底、也永远有事做。物理极限是现实数字，在 start2027.ts；
// 这里只有游戏性常数。发射降本迭代（launchCostIteration）保持 M4 的语义（每级 ×TECH_REPEAT_FLIGHT_COST_MUL、等级上限），不受本节影响。

/**
 * 普通研究节点（不可重复、研究承载）的工作量倍数，下标 = 节点所属阶段（0 不用）：节点的实际工作量 = workPersonYears × 它（sim/tech.techNodeWork）。
 * 阶段一 ×2：阶段一卡在复飞、加注、在轨功率三项物理门槛上，研究不在关键路径上，×2 只把树做完的日子从阶段一的约 55% 挪到约 65%；
 * 阶段二 ×10、阶段三 ×1000：设计实测节奏不变（再加到 [2, 30, 3×10⁴] 抽样 1 的阶段三就出判据）。
 * 阶段四至六 ×10（M5 I5a，W-1）：进阶段四时的研究速度跨近 5 个量级（参考线 2.9×10¹¹–6.8×10¹¹，抽样线最慢 1.2×10⁷ 有效人年/年），
 * 按快线定标的倍数会让慢线卡在科技上（×10⁵ 时慢线一个节点要几百年）。×10 时最慢的线一个 XXL 节点约 18 天，阶段四的三个关键节点
 * （自复制、送电、微型 Terafab）在拖船建成之前就做完：研究不在阶段四至六的关键路径上，可重复节点照旧吸收多余的研究量。设定值。
 */
export const TECH_PHASE_WORK_MULT: readonly number[] = [1, 2, 10, 1000, 10, 10, 10];
/**
 * 向物理极限收敛的可重复节点（data/tech.ts 里带 approach 的节点）第一级的工作量相对 workPersonYears（都取 TECH_WORK_PY.M）的倍数，
 * 下标 = 解锁阶段：≈ 参考线进这个阶段时的研究速度 × 0.25 年 ÷ TECH_WORK_PY.M（阶段二入口约 1.7×10⁶、阶段三入口约 1.2×10¹⁰ 有效人年/年）。
 * 阶段一设计填 1，G8 实测改 4（节奏）：阶段一解锁的三个（芯片能效、太阳翼、Optimus 降本）少做约两级，芯片能效那一项让阶段二提前得太多，
 * 规范种子 1 的阶段二从 63.4 分钟落到 59.97（目标 60–70 之外）；×4 时 61.1，20 局最短 60.9（太阳翼的 f 从 0.03 降到 0.015 都拉不回来，
 * 见 G8 报告）。阶段四以后先填 1（M5 定）。设定值。
 */
export const TECH_REPEAT_BASE_MULT_BY_PHASE: readonly number[] = [1, 4, 100, 1e6, 1, 1, 1];
/** 可重复节点每做完一级，离物理极限的剩余差距缩小的比例 f（默认；下面两个节点单独给）。差距 ∝ 累计研究量^(−β)，β = −ln(1−f)/ln2 ≈ 0.074。设定值。 */
export const TECH_REPEAT_GAP_CLOSE = 0.05;
/** 太阳翼比功率迭代的 f：太阳翼在阶段一、二的在轨功率门槛上（设计说它对节奏敏感，是第一个可调的旋钮），比默认小；G8 实测阶段二对它几乎不敏感，阶段二的旋钮是芯片能效与 TECH_REPEAT_BASE_MULT_BY_PHASE[1]。设定值。 */
export const TECH_REPEAT_GAP_CLOSE_SOLAR = 0.03;
/** 月面倍增迭代的 f：阶段三才解锁、只有一个阶段的研究量，比默认大。设定值。 */
export const TECH_REPEAT_GAP_CLOSE_LUNAR = 0.08;

// ============================================================================
// M5 各实现包的常数（阶段四至六、四个结局、世界线循环）。每个包只往自己的小节里加；用 Edit 小范围追加，不要整文件重写。
// 设计稿 scratchpad/m5/M5_DESIGN.md 附录「常数该进哪个文件」；拍板 M5_DECISIONS.md。地基（F5）只建 M5-F 与 M5-D5b 两节，
// 其余各节只有标题，由一波各包填。现实数据（薄膜面密度、芯片最高温度……）在 start2027.ts 的 engineering 组（占位，待 R5）。
// ============================================================================

// ---- M5-F：地基（复制引擎 replication.ts、流速倍数 pacing.ts、阶段四至六门槛 phases.ts、离线上限 save/offline.ts、深空业务域 oversight.ts）----
// 设计第 5 节、15.4 节、6.6–6.7 节；调度方 Q-1、Q-2、Q-10、Q-13。“地基注册，A5 调”的几项是复制引擎读的、按设计归小行星带包调的数。

/** 每轮复制用时的随机波动：cycleDays = T × knownMult × exp(它 × z)，z ~ N(0, 1)（每轮恰好一个高斯，流 'replication'）。公开（界面写“约 ±30%”）。设定值。 */
export const REPL_CYCLE_LOG_SD = 0.3;
/** 新场址第一轮的调试、选矿倍数（knownMult 的 site 项；公开）。设定值。 */
export const REPL_FIRST_CYCLE_MULT = 2;
/** 隐藏的倍增时间换成游戏里一轮的基准用时的倍数：T_days = T_eff × DAYS_PER_YEAR × 它（Q-1：不压缩，1）。备用旋钮。 */
export const REPL_T_SCALE = 1;
/**
 * 备用的压缩映射（Q-1 批了流速倍数，默认不压缩）：T_game = REPL_T_COMPRESS_REF_YEARS × (T_eff / REPL_T_COMPRESS_REF_YEARS)^它。
 * 1 = 不压缩（直接用 T_eff）。改它时后验用同一套公开换算（replication.cycleBaseDaysFromTeff）。
 */
export const REPL_T_COMPRESS_EXP = 1;
/** 压缩映射的参照点，年（设计 5.1 方案 C 的 0.5 年）。 */
export const REPL_T_COMPRESS_REF_YEARS = 0.5;
/** 公开后验的网格点数（ln T 上均匀）。 */
export const REPL_POSTERIOR_GRID = 241;
/** 公开后验的定义域，年：T_eff ∈ [它, REPL_POSTERIOR_T_MAX_YEARS]（设计 5.3：ln(0.02 年) 到 ln(5 年)）。先验在域外的部分截掉。 */
export const REPL_POSTERIOR_T_MIN_YEARS = 0.02;
export const REPL_POSTERIOR_T_MAX_YEARS = 5;
/**
 * 有观测时网格只铺在似然的 ±它 个标准差之内（与定义域取交；似然的标准差 = REPL_CYCLE_LOG_SD / √n）。数值积分的参数，不是游戏性：
 * 网格跟着后验收窄，观测再多也有约 0.1 个标准差一格，分位数与矩的数值误差远小于 1e-6。
 */
export const REPL_POSTERIOR_LIK_WINDOW_SD = 10;
/** replication.obs 最多保留多少条观测（超过丢最旧的；一局实际 < 80）。 */
export const REPL_OBS_CAP = 256;
/** 一轮复制的新工厂产出率，kg 新工厂 / kg 有效工厂（水星种子也按它算）。设定值。 */
export const REPL_YIELD = 1;
/** 自主档（0–3）→ 深空一轮用时的倍数 M_autonomy（2.7 AU 单程光延迟 15–25 分钟，遥操作挖矿基本不可行）。设定值，地基注册，A5 调。 */
export const DEEPSPACE_CYCLE_MULT_BY_AUTONOMY: readonly number[] = [3, 1.6, 1.1, 1];
/** 验证档（0 不验证 / 1 抽检 / 2 全检）→ 一轮用时的倍数 M_verify。设定值，地基注册，A5 调。 */
export const VERIFY_CYCLE_MULT: readonly number[] = [1, 1.1, 1.3];
/** 每轮的缺陷率基数（复制份额 s = 1、不验证时新工厂里带缺陷的份额）。设定值，地基注册，A5 调。 */
export const DEFECT_BASE = 0.02;
/** 验证档 → 缺陷率的倍数。设定值，地基注册，A5 调。 */
export const VERIFY_DEFECT_MULT: readonly number[] = [1, 0.3, 0.05];
/** 缺陷的遗传：ε 再乘 (1 + 它 × d)（坏工厂造的更坏）。设定值，地基注册，A5 调。 */
export const DEFECT_INHERIT = 2;
/** 一轮用时里受电力限制的那一份 E：M_power(e) = (1 − E) + E / max(e, BELT_POWER_FACTOR_MIN)。设定值，地基注册，A5 调。 */
export const BELT_ENERGY_SHARE = 0.5;
/** 送电系数 e 的下限（e 再低也按它算，一轮最慢 (1 − E) + E / 它 倍）。设定值，地基注册，A5 调。 */
export const BELT_POWER_FACTOR_MIN = 0.05;

/** 流速倍数的参照倍增时间，年：paceScale = clamp(公开后验中位（年）/ 它, PACE_SCALE_MIN, PACE_SCALE_MAX)（Q-1）。 */
export const PACE_T_REF_YEARS = 0.5;
export const PACE_SCALE_MIN = 1;
export const PACE_SCALE_MAX = 4;

/** 离线推进的上限，基础分钟（Q-13）：按离线开始时的阶段流速（含阶段四以后的 paceScale）折成游戏日。阶段一、二 91 天，阶段三 182 天。 */
export const OFFLINE_MAX_BASE_MINUTES = 3;
/**
 * 阶段四以后董事会、“发布决策”的间隔，基础分钟（设计 Q-10；M5 二波 DEN 起有读者，见下面 M5-DEN 一节）。events.ts 按排期当时的阶段流速
 * 乘 paceScale 折成游戏日。“模型更新”（Grok 能力跟上）仍按 MODEL_RELEASE_INTERVAL_DAYS 排、轨迹不变；不弹决策的更新按默认选项自动处理。
 * 值由 DEN 按决策密度定标（目标：阶段四至六平均每 1.0–1.5 个基础分钟一个决策），原值 6（地基占位）。
 */
export const BOARD_INTERVAL_MINUTES_LATE = 6;
export const MODEL_RELEASE_INTERVAL_MINUTES_LATE = 6;
/** 两道预测题（含复制题）之间至少隔多少个基础分钟（设计 5.4；D5 的复制题读）。 */
export const FORECAST_MIN_GAP_MINUTES = 4;
// FORECAST_QUESTION_CAP 改成 128 在上面 M3-B 小节（同名常数只能有一处）。

/** 阶段四门槛：连续多少天没有动用地球配套（belt.vitamins.usedWeekKg 的 13 周窗口全为 0，Q-2）。 */
export const PHASE4_IMPORT_FREE_DAYS = 91;
/** 配套动用量窗口的周数（= PHASE4_IMPORT_FREE_DAYS / DAYS_PER_WEEK = 13）。 */
export const BELT_IMPORT_WINDOW_WEEKS = PHASE4_IMPORT_FREE_DAYS / DAYS_PER_WEEK;
/**
 * 阶段六终局门槛：经过计算层的功率，W（Q-2）= physics.kardashevPowerW(FINAL_KARDASHEV) = 10²⁶ W。balance 不引 sim，式子照抄
 * （tests/m5-foundation 核对与 kardashevPowerW 相等）。
 */
export const FINAL_COMPUTE_W = 10 ** (10 * FINAL_KARDASHEV + 6);
/** 深空业务域的负荷：占用 = DELEGATION_SLOTS_BY_AUTONOMY[档] × max(1, 深空质量 / 它)^DEEPSPACE_LOAD_EXP（设计 6.7）。设定值，地基注册，A5 调。 */
export const DEEPSPACE_LOAD_REF_KG = 1e10;
export const DEEPSPACE_LOAD_EXP = 0.12;
/** 每条在途清单（种子、配套、薄膜）最多几批（新增状态的上限；超过时由各包合并进最后一批）。 */
export const DEEPSPACE_SHIPMENTS_MAX = 64;
/** 计算层（套娃脑）最多几层（brain.plan、brain.layers 的上限；setLayerPlan 的形状校验）。 */
export const BRAIN_LAYERS_MAX = 4;
/** run.presetsFired 最多记几条（预案步骤的上限）。 */
export const PRESET_STEPS_MAX = 32;
/** run.sidekick.warned 最多记几条（前沿预警的季度数）。 */
export const SIDEKICK_WARNED_MAX = 8;

// ---- M5-D5b：对齐风险（设计补充 M5_DESIGN_B 3.7；调度方 QB-1…QB-10）----
// 地基只放常数，没有读者（SYMBIOSIS_WINDOW_WEEKS 除外：oversight 的 52 周窗口用它定长度）。全部设定值，D5 / I5 在真实 step 上校准。

/** 对齐跟进速度基础，1/年。 */
export const ALIGN_K0 = 0.6;
/** 安全研究强度每翻一倍（相对参照），k 加多少（倍数）。 */
export const ALIGN_K_PER_DOUBLING = 0.5;
/** 安全研究强度的参照（占营收）。 */
export const ALIGN_SAFETY_SHARE_REF = 0.005;
/** 算强度时营收的下限，美元/年（开局营收小，免得几亿美元就“占营收 1%”）。 */
export const ALIGN_REVENUE_FLOOR_USD = 1e10;
/** 能力每高这么多个量级，k 再除一份，OOM。 */
export const ALIGN_C_HALF_OOM = 8;
/** 能力增速的平滑天数（界面）。 */
export const ALIGN_GROWTH_SMOOTH_DAYS = 91;
/** 看不住概率的半数点，OOM。 */
export const ALIGN_MISS_HALF_OOM = 1.5;
/** 逻辑斯蒂宽度（10 倍一档），OOM。 */
export const ALIGN_MISS_WIDTH_OOM = 0.5;
/** 自主档（0–3）的看不住倍数。 */
export const ALIGN_MISS_BY_AUTONOMY: readonly number[] = [0, 0.6, 0.85, 1];
/** 岗位交给 Grok 按“常规自主”算。 */
export const ALIGN_JOBS_AUTONOMY = 2;
/** 风险分量：各业务域与岗位的权重。 */
export const ALIGN_DOMAIN_WEIGHT = {
  autoResearch: 2, launchOps: 1, production: 1, computeAlloc: 1, buildout: 1, jobs: 1, deepSpace: 3,
} as const;
/**
 * 深空的看不住下限（光延迟），按自主档 0–3。QB-10 的主杠杆，I5 定标（M5 I5b）：2 档 0.25 → 0.45（1、3 档不变）。
 * 理由：0.25 时深空 2 档单项只占看不住占比 3 × 0.25 / 10 = 7.5%，谨慎的共生玩法阶段四、五照样用 2 档，共生只比戴森慢 0–3%
 * （参考种子 1、2 实测，阶段六进门降到 1 档就够）。0.45 时 2 档单项 13.5%，超过共生变体的稳态预算（共生线的一半，
 * POLICY_SYMBIOSIS_EXPOSURE_MARGIN），共生阶段四至六得用 1 档（每轮 ×1.6、协调 0.3）；戴森的 2 档 r* = 2.5 × 0.135 = 0.34，
 * 仍在默认策略的升档线 POLICY_AR_RISK_EQ_MAX × (1 − POLICY_AR_RISK_EQ_RAISE_MARGIN) = 0.405 以内，档不变。上沿：2 档单项
 * 不能超过 0.162（升档线 ÷ 2.5），即这一格 ≤ 0.54，否则戴森也退到 1 档。“常规自主”隔着 5–30 光分钟：人看到时多半已经执行完。
 * 局限：13.5% 仍在共生线 20% 以内，会算的玩家阶段四、五用 2 档、进阶段六降到 1 档，定标后仍只比戴森慢 0–4%（参考种子 1、2 实测）。
 * 事故线与共生线是同一个 20%，这一格拉不开两者的稳态；10–25% 是谨慎变体的代价，不是共生的最低代价。
 */
export const DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY: readonly number[] = [0, 0.05, 0.45, 0.6];
/** r* = 它 × 看不住占比 × 能力系数（事故线 0.5 ⇔ 看不住 20%）。 */
export const ALIGN_RISK_GAIN = 2.5;
/** 风险向均衡值松弛的速率 δ，1/周（τ = 25 周）。 */
export const ALIGN_RISK_RELAX_PER_WEEK = 0.04;
/** 能力系数 = min(1, ALIGN_RISK_CAP_FLOOR + ALIGN_RISK_CAP_PER_OOM × c)。 */
export const ALIGN_RISK_CAP_FLOOR = 0.3;
export const ALIGN_RISK_CAP_PER_OOM = 0.35;
/** 临界决策（'alignmentBrink'）的风险线、重新武装的风险线。 */
export const ALIGNMENT_BRINK_RISK = 0.8;
export const ALIGNMENT_BRINK_REARM_RISK = 0.6;
/** Neuralink 等级（0–4）对对齐跟进速度 k 的倍数。 */
export const NEURALINK_ALIGN_K_MULT: readonly number[] = [1, 1, 1, 1.5, 2];
/** 事故造成的停工天数（再乘严重度）。 */
export const INCIDENT_STALL_DAYS = { misdirect: 14, metricGaming: 0 } as const;
/** 紧急审计一次补的对齐，OOM。 */
export const INCIDENT_AUDIT_ALIGN_GAIN_OOM = 0.3;
/** 默认策略的安全研究：占营收的比例、上限、每出一次事的倍数（替换 POLICY_SAFETY_USD_PER_YEAR；下限仍 3×10⁸）。 */
export const POLICY_SAFETY_REVENUE_SHARE = 0.0025;
export const POLICY_SAFETY_REVENUE_SHARE_MAX = 0.04;
export const POLICY_SAFETY_RAISE_ON_INCIDENT = 2;
/** 人机共生：任意连续 SYMBIOSIS_WINDOW_WEEKS 周的看不住占比均值不超过它（Q-3、QB-2）。 */
export const SYMBIOSIS_UNSUP_SHARE_MAX = 0.2;
/** 共生窗口的周数（oversight.exposureWeeks 的长度；地基读）。 */
export const SYMBIOSIS_WINDOW_WEEKS = 52;
// D5a 追加（设计补充 3.2.5、3.3.3、3.8 里没给数、由 D5a 定的；全部设定值）：
/**
 * 安全节点对对齐跟进速度 k 的倍数（效果键 safetyResearch，data/tech.ts 读；D5b 3.2.5：安全节点乘 k）。取代 TECH_SET 里给 M4 线性衰减用的
 * redTeamSafetyMul / auditSafetyMul / interpretabilityRiskMul 与可扩展监督的占位：可解释性、可扩展监督原来给 alignmentRiskRate（乘 r*），
 * 改给 k，免得 r* 不再是“2.5 × 看不住占比”、事故线与共生线脱钩（QB-3）。这几个节点的研究量在阶段二、三几乎不要钱，相当于白送的 k，
 * 所以取小：阶段二入口（红队、可解释性、自动研究审计）合计约 ×1.3，阶段三再加可扩展监督约 ×1.4——比“安全研究 0.25% → 4% 营收”的 ×2 小。D5a 在真实 step 上定。
 */
export const ALIGN_TECH_K_MUL = { redTeam: 1.1, interpretability: 1.1, autoResearchAudit: 1.1, scalableOversight: 1.1 } as const;
/** “全面收回”时深空作业降到的自主档（D5b 3.3.3：深空下一轮按 1 档，这一轮已锁定；光延迟让深空作业不可能全由人做）。 */
export const ALIGNMENT_BRINK_RECALL_DEEPSPACE_AUTONOMY = 1;
/** 默认策略：自动研究某一档下的风险均衡值 r* 超过它就降一档（D5b 3.8，只读公开量）。 */
export const POLICY_AR_RISK_EQ_MAX = 0.45;
/** 默认策略：升档（比现在的档高）要 r* ≤ POLICY_AR_RISK_EQ_MAX × (1 − 它)，免得在线上每周来回改档。设定值。 */
export const POLICY_AR_RISK_EQ_RAISE_MARGIN = 0.1;
/** 默认策略：安全研究的目标比现行预算高出这个比例才改（营收每周都在涨，不每周发一次预算）。设定值。 */
export const POLICY_SAFETY_HYSTERESIS = 0.1;

// ---- M5-A：小行星带（belt.ts；包 A5）----
// 设计第 6 节；拍板 W-1、W-3、W-5、W-6。现实数（薄膜面密度与效率、送电效率、配套占比、每 kg 能耗）在 START.engineering，这里只放设定值。
// 标“I5 定标”的是节奏占位：二波 I5 在真实 step 上调，不为节奏改 START 的现实数。

/** 参考一轮，年：舰队用电 W/kg = START.engineering.replicationEnergyPerKg ÷ (它 × 一年的秒数)（W-6：约 32 W/kg，不随 T 变）。设定值。 */
export const BELT_REF_CYCLE_YEARS = 0.5;
/** 快速航线（地球 → 小行星带）的航程，天；霍曼转移由 physics.hohmannHalfPeriodDays(1, 2.7) 算（约 458 天）。设计 6.1 的设定值。 */
export const BELT_FAST_TRANSIT_DAYS = 300;
/** 快速航线每 kg 占用的拖船运力是霍曼的几倍（贵、快）。设计 6.1 的设定值。 */
export const BELT_FAST_COST_MULT = 2.5;
/** 拖船排期最多排到多少天以后（排满了就不能再发；免得一次排出几十年的单子）。设定值。 */
export const BELT_TUG_BACKLOG_MAX_DAYS = 364;
/** 种子工厂本体（月面产线的拷贝，不含地球配套）的价格，美元/kg。占位，I5 定标（设计 6.1 原本扣月面产线产能，belt 不能写 lunar，改成花钱）。 */
export const BELT_SEED_USD_PER_KG = 100;
/** 地球配套（芯片、轴承、传感器这类小行星带造不了的高技术件，含运到地月空间）的价格，美元/kg。设计 6.5：2e9 kg 约 10 万亿美元。I5 定标。 */
export const BELT_VITAMIN_USD_PER_KG = 5000;
/** 种子套件里薄膜的份额：到达后就地铺开，给第一轮供电（设计 6.3：“只靠少量薄膜，e ≈ 0.14”；0.1 时 e ≈ 0.16）。设定值，I5 定标。 */
export const BELT_SEED_FILM_SHARE = 0.1;
/**
 * 成熟闭合度：配套占新工厂质量的比例靠科技能降到的下限（设计稿的 1e-3 是科技目标，不是现实数；起步值是 START.engineering.replicationVitaminShare
 * = 0.05）。belt.vitaminShare：起步值 × techEffect('replicationDefect')（月壤屏蔽 ×0.5：屏蔽与耐辐射件改用月壤，少进口），不低于它；
 * 再乘 (1 − 芯片厂进度)，芯片厂建成后为 0。
 */
export const BELT_VITAMIN_SHARE_MATURE = 1e-3;
/**
 * 薄膜（就地、运回内侧、芯片厂构件）的产出率，kg 产品 / kg 产品投入（设计 6.4：薄膜比工厂简单得多）。设定值，M5 I5a 定标 10 → 20：
 * 阶段四门槛薄膜与就地供电都按它算，10 时参考线阶段四 45 分钟以上（就地供电只够复制份额 ≈ 0.85）；它不影响阶段五（水星种子随小行星带规模），
 * 阶段六的计算层材料也用它（更快）。
 */
export const FILM_YIELD = 20;
/** 芯片的产出率，kg 芯片 / kg 产品投入（要芯片厂建成；每 kg 的计算功率按 START.engineering.computePayloadSpecificPower）。设定值。 */
export const CHIP_YIELD = 1;
/** 微型 Terafab 网络建成要投入的产品质量（按薄膜算），kg（设计 6.5：一个分布式芯片厂网络的质量量级）。设定值，I5 定标。 */
export const BELT_FAB_KG = 1e10;
/** 缺陷份额到这条线就开 'defectRunaway'（PLAN 的“失控增殖”）。设计 6.2 的设定值。 */
export const DEFECT_ALARM = 0.15;
/** 缺陷份额过这条线，坏工厂开始抢原料：一轮的有效产出再乘 1 − DEFECT_RUNAWAY_SLOPE × (d − 它)（夹到 [0, 1]）。设计 6.2。 */
export const DEFECT_RUNAWAY = 0.5;
export const DEFECT_RUNAWAY_SLOPE = 2;
/** “隔离复检”强制全检（验证档 2）的轮数（设计 6.2）。这几轮里新工厂几乎不带缺陷，每轮结束时还要修好一部分坏工厂（DEFECT_QUARANTINE_MULT）。 */
export const DEFECT_QUARANTINE_CYCLES = 2;
/** “隔离复检”的每一轮结束时，缺陷份额乘它（replication.scaleDefects：就地修好七成坏工厂，不丢质量）。设计 6.2 原文的值（W-13）。I5 定标。 */
export const DEFECT_QUARANTINE_MULT = 0.3;
/** 两次 'vitaminOrder' 提醒之间至少隔多少天（一轮结束、后验更新时不受它限）。设定值，I5 按决策密度定。 */
export const BELT_VITAMIN_ASK_GAP_DAYS = 91;
/**
 * 'vitaminOrder' 决策一次最多花掉现金（'opex' 能花的）的多少：公开后验刚开始很宽（80% 下沿的一轮约是中位的 0.4），按它把复制份额复利推一段霍曼航程，
 * 建议量能比真用量大一两个量级；不封顶时默认选项会把公司现金一次花光（自行决定的保护）。设定值，I5 定标。
 */
export const BELT_VITAMIN_ORDER_CASH_SHARE = 0.25;
/** 'spaceTreaty'（小行星采矿条约）：签约加的信誉、拒签扣的信誉（信誉 0–100）；签约后验证档至少为它（条约要求抽检）。设定值。 */
export const BELT_TREATY_SIGN_CREDIBILITY = 4;
export const BELT_TREATY_REFUSE_CREDIBILITY = -3;
export const BELT_TREATY_MIN_VERIFY = 1;
/** 月壤屏蔽（regolithShield）对深空复制缺陷率的倍数（设计第 20 节的设计值）。 */
export const TECH_REGOLITH_SHIELD_DEFECT_MUL = 0.5;
/** 采集薄膜（collectionFilm）对薄膜每 kg 发电的倍数（设计第 20 节的设计值；W-5 归 A5，B5 只读这个效果）。 */
export const TECH_COLLECTION_FILM_W_PER_KG_MUL = 1.3;

// ---- M5-B：水星与戴森群（swarm.ts；包 B5）----
// 设计第 7 节；拍板 Q-2、W-4、W-6；R5 的 R-7、R-8、R-12。现实数（薄膜面密度与效率、水星可采份额与铁核份额、耀斑的距离指数）在 START.engineering，
// 物理（水星轨道半径、太阳光度、霍曼转移）在 physics.ts，这里只放设定值。标“I5 定标”的是节奏占位：二波 I5 在真实 step 上调，不为节奏改 START 的现实数。
// 产品产率借用别的节：薄膜 FILM_YIELD、芯片 CHIP_YIELD（M5-A），计算层 LAYER_YIELD、回收 BRAIN_RECYCLE_YIELD、送电 BRAIN_BEAM_EFF（M5-C）。

/** 水星舰队一轮的散热倍数 M_heat（设计 7.1：水星轨道光强是 1 AU 的 6.7 倍，能量不缺，难在散热）。设计值，I5 定标。 */
export const MERCURY_HEAT_MULT = 1.3;
/** 液滴散热（dropletRadiator）给效果键 mercuryHeat 的倍数：M_heat = MERCURY_HEAT_MULT × 它 = 1.0（设计第 20 节）。 */
export const TECH_DROPLET_RADIATOR_HEAT_MUL = 1 / MERCURY_HEAT_MULT;
/** 集群装配（swarmAssembly）给效果键 swarmCoordination 的倍数（设计第 20 节：协调档 ×1.25）。 */
export const TECH_SWARM_ASSEMBLY_COORD_MUL = 1.25;
/** 深空自主档 0–3 → 戴森群的协调程度（设计 7.3 的占位，自行决定）；乘 techEffect('swarmCoordination') 后夹到 [0, 1]。I5 定标。 */
export const COORD_BY_AUTONOMY: readonly number[] = [0, 0.3, 0.8, 1];
/**
 * 碰撞损失的标定点（R-12 改过的口径）：每个元件的碰撞率按 Lacki 2025（ApJ 985:191，arXiv 2504.21151，R5 已核实）的随机轨道群
 * t_coll ≈ t_orb / (2πF)，即 2πF / t_orb 次/年（F = 采集面面积 ÷ 水星轨道球面，水星约 26·F 次/年），所以面积的年损失率 ∝ F（不是设计稿的 F²）。
 * 每次碰撞毁掉多少没有文献标定（R5 没找到），**自行决定**：沿用设计稿的口径——F = SWARM_COLLISION_REF_COVERAGE、协调为 0 时
 * 年损失 SWARM_COLLISION_REF_LOSS_PER_YEAR（设计 7.3：f = 10%、coord = 0 时约 10%/年），由此反推每次碰撞平均毁掉元件面积的约 3.8%。
 * 协调只降撞速、不降碰撞次数（Lacki：排队不拉长初始碰撞时间，只降相对速度），损伤按动能 ∝ (1 − 协调)²。I5 定标。
 */
export const SWARM_COLLISION_REF_COVERAGE = 0.1;
export const SWARM_COLLISION_REF_LOSS_PER_YEAR = 0.1;
/** 年碰撞损失到这条线开 'swarmCollision'（设计 7.3）。 */
export const SWARM_COLLISION_ALERT = 0.05;
/** 'swarmCollision' 回答之后，年损失涨到回答时的这么多倍才再提醒；降回警戒线以下重新武装（自行决定，免得每天重复问）。 */
export const SWARM_COLLISION_REALERT_MULT = 2;
/** “暂停投放、重排轨道”的天数：这几天水星舰队不开新一轮、没有碰撞损失（设计 7.3：停投 60 天）。 */
export const SWARM_REORDER_DAYS = 60;
/** 耀斑“收拢”的天数（设计 7.5）。 */
export const SWARM_STORM_SAFE_DAYS = 5;
/** 收拢期间截获功率的折扣（1 = 全停；设计 7.5 “产出停 5 天”）。 */
export const SWARM_STORM_SAFE_OUTPUT_LOSS = 1;
/** 耀斑“硬扛”毁掉的采集面份额（设计 7.5：0.5%）。 */
export const SWARM_STORM_RIDE_LOSS = 0.005;
/**
 * 两次风暴决策之间至少隔几个基础分钟（设计 7.5；按当时阶段的流速 × paceScale 折成天）；不足时按常设应对自动处理、只记日志。
 * （M5 二波 DEN 续，调度方）阶段 ≥ LATE_DECISION_PHASE 起，地球轨道太阳风暴（orbital.stormHit）与水星耀斑（swarm.stepFlares）
 * 共用这一个限频：两种风暴合起来算一次。值由 DEN 按决策密度定标（目标：阶段四至六平均每 1.0–1.5 个基础分钟一个决策，原值 3）。
 */
export const FLARE_MIN_GAP_MINUTES = 4;
/** 内侧（1 AU）现造的水星种子，美元/kg（设计 7.1 “内侧工业”，自行决定：与小行星带种子本体同价；I5 定标）。 */
export const MERCURY_SEED_USD_PER_KG = 100;
/** 'mercuryOutcry'：水星已采质量到水星质量的这个份额时开一次（自行决定：千分之一，地球上的望远镜看得出表面在变）。 */
export const MERCURY_OUTCRY_MINED_SHARE = 1e-3;
/** 'mercuryOutcry'：让步加的信誉、硬推扣的信誉（信誉 0–100）；让步后水星舰队至少是这个验证档（接受观察员 = 抽检）。设定值。 */
export const MERCURY_OUTCRY_CONCEDE_CREDIBILITY = 4;
export const MERCURY_OUTCRY_PUSH_CREDIBILITY = -5;
export const MERCURY_OUTCRY_MIN_VERIFY = 1;

// ---- M5-C：套娃脑（brain.ts；包 C5）----设计第 8 节；调度方 Q-2。全部设定值（**自行决定**/**待核**，见设计 8.1–8.4）。

/** 计算层的外表面发射率 ε（设计 8.1，**待核**）。 */
export const BRAIN_EMISSIVITY = 0.9;
/** 戴森群采集面 → 计算层的送电端到端效率（设计 7.2，**待核**；与送小行星带的 powerBeamEfficiencyAu 是不同的量，没有专门的现实数）。 */
export const BRAIN_BEAM_EFF = 0.5;
/** 计算层给经营的那份功率，占经过计算层的功率（设计 8.4：分给 Grok 训练与研究，其余是“文明本身在算”）。 */
export const BRAIN_OPS_SHARE = 0.001;
/** 水星可采质量的枯竭倍数封顶（设计 8.3）。 */
export const MATTER_MULT_CAP = 5;
/**
 * 水星可采质量的枯竭指数（设计 8.3：M_matter = 1 / (1 − (mined/cap)^它)）。设计附录把它放进 M5-B 一节，但实际只有
 * matterCycleMult（C5，brain.ts）读它——B5 的 swarm.ts 从不直接用它，只读 C5 给的 matterCycleMult 结果；放这里避免跨节重复声明。
 */
export const MINING_DEPLETION_EXP = 2;
/** 开火星做第二物质来源之后，M_matter 另乘的倍数（设计 8.3：航程约 0.7 年，逻辑略慢）。 */
export const MARS_MATTER_MULT = 1.5;
/** 开金星做第二物质来源之后，M_matter 另乘的倍数（设计 8.3：逃逸 10.4 km/s、大气与高温，逻辑更慢）。 */
export const VENUS_MATTER_MULT = 3;
/** 'matterSource' 决策的触发线：水星枯竭倍数达到它、且规划里有 ≤ 300 K 的层（冷方案）时开（**自行决定**，地基没有定）。 */
export const MATTER_SOURCE_ALERT_MULT = 1.5;
/**
 * 水星舰队回收进计算层的产出率（设计 8.2：一次性决定，工厂本身就是水星的物质）。地基注册，B5 的 swarm.recycleToLayers 实现时读，
 * C5 的 recycleFleet 行动只管调用、不乘它。
 */
export const BRAIN_RECYCLE_YIELD = 0.8;
/** 计算层的产出率，kg 新计算层 / kg 有效工厂 / 轮（设计 8.2：芯片比薄膜难得多）。地基注册，B5 在水星产品分 split.layers 时乘它。 */
export const LAYER_YIELD = 1;

// ---- M5-D：结局与校准（meta.ts 的结局与校准段、signals.ts 的复制题与参数题；包 D5）----
// 设计第 5.4、10、12 节；调度方 Q-3…Q-7。全部设定值；节奏相关的（配角年限、题间隔）I5 在真实 step 上定标。

/** 配角：界面上的季度快照差距 gapOOM ≤ −它（量级）算“被前沿甩开”的一个季度（Q-4）。设定值。 */
export const SIDEKICK_LEAD_OOM = 3;
/** 配角：连续这么多个季度被甩开 → 配角结局（Q-4：20 个季度 = 5 年）。I5 定标。 */
export const SIDEKICK_QUARTERS = 20;
/** 配角预警：连续季度数到这些值时开一次 'frontierWarning'（每个值至多一次；个数不超过 SIDEKICK_WARNED_MAX）。设定值。 */
export const SIDEKICK_WARN_QUARTERS: readonly number[] = [4, 12, 16];
/**
 * 前沿预警最早在哪个阶段开（默认 1 = 任何阶段）。默认策略在阶段三的快线上会落后前沿 3 个量级以上、连续 4 个季度，
 * 所以阶段三会多出几个 frontierWarning 决策（只改“决策密度”的统计，别的读数不变）；要让阶段一至三的 simulate 与主干逐字相同就改成 4。设定值。
 */
export const SIDEKICK_WARN_MIN_PHASE = 1;
/** 预警决策“加研究预算”选项：研究支出乘它。设定值。 */
export const FRONTIER_WARNING_RESEARCH_MULT = 2;

/** 复制题的门槛倍数 r：X = round(T_ref_days × knownMult × r)，按舰队的轮次 (n − 1) % 3 轮流取（设计 5.4）。 */
export const CYCLE_Q_RATIOS: readonly number[] = [0.7, 1.0, 1.4];
/** 参数题在“全部舰队累计完成第几轮”之后各开一道（设计 5.4：第 3 轮、第 8 轮结束）。 */
export const PARAM_Q_AFTER_CYCLES: readonly number[] = [3, 8];
/** 第一道参数题的门槛，年（T_eff < X 年？）。 */
export const PARAM_Q_X_FIRST_YEARS = 0.5;
/** 之后的参数题：在这两个门槛里取公开后验概率离 50% 更远的一个，年（设计 5.4：0.3 或 1.0）。 */
export const PARAM_Q_X_CHOICES_YEARS: readonly number[] = [0.3, 1.0];

/** 校准分：作答（已揭晓）少于它不评分、不发校准洞见（设计第 12 节）。 */
export const CAL_MIN_ANSWERS = 5;
/** 可靠性图的分箱数（把 [0, 1] 等分成这么多箱）。 */
export const CAL_RELIABILITY_BINS = 5;

// ---- M5-E：跨局与解锁（meta.ts 的洞见、目录、预案段，save/metaStore.ts；包 E5）----
// 设计 13.1、13.2（M5_DECISIONS.md Q-8）。全部设定值，地基没有读者。

/** 洞见点（13.1）：到达的最高阶段（0–6）换算的洞见，下标 = 阶段。 */
export const INSIGHT_BY_PHASE: readonly number[] = [0, 1, 2, 3, 5, 7, 9];
/** 洞见点：四个结局各换算的洞见。 */
export const INSIGHT_BY_ENDING: Readonly<Record<'dyson' | 'symbiosis' | 'runaway' | 'sidekick', number>> = {
  dyson: 4, symbiosis: 6, runaway: 1, sidekick: 1,
};
/** 校准技巧分换算的洞见：封顶、每单位技巧分的洞见（技巧分 0.3、答满 15 题 → 3 点，设计 13.1 的例子）。 */
export const INSIGHT_CAL_MAX = 5;
export const INSIGHT_CAL_PER_SKILL = 10;
/** 低于这题数不发校准洞见（与 D5 的 CAL_MIN_ANSWERS 同值 5，各包自己的节里各放一份，数值保持一致）。 */
export const INSIGHT_CAL_MIN_ANSWERED = 5;
/** 技巧分换算洞见时，题数的“答满”基准（design 13.1：min(1, nAnswered / 15)）。 */
export const INSIGHT_CAL_FULL_ANSWERED = 15;

/** 每局最多带几张预案（设计 13.2）；仪器不设上限。 */
export const PRESETS_PER_RUN_MAX = 2;

/** 解锁目录的价格，洞见点（设计 13.2 的表；speed64 第一次揭晓后免费解锁，不在目录里要钱）。 */
export const UNLOCK_PRICE = {
  earlyPower: 3, earlyTerafab: 3, boardMandate: 4, releaseCadence: 4, delegationTemplate: 3,
  internalEvals: 6, marketIntel: 6,
} as const;

/** 仪器对读数噪声标准差 / 市场快照冲击标准差的倍数（设计 13.3：× 0.5，两个仪器同一个倍数）。 */
export const INSTRUMENT_NOISE_FACTOR = 0.5;

/** 预案「提前锁电」第 0 天立项 selfPower 的规模，W（与手动同价：UI 滑杆给的默认值，selectors.ts 的 PROJECT_SLIDER.selfPower.def）。 */
export const PRESET_EARLY_POWER_W = 1e9;
/** 预案「Terafab 早开工」立项的规模（terafab 模板的 size 不计价，与默认策略起项目同一个值，policy.ts 的 ROUTINE）。 */
export const PRESET_EARLY_TERAFAB_SIZE = 1;
/** 预案「委托模板」进入阶段二那天委托到的自主档（1 = 弱自主，设计 13.2）。 */
export const PRESET_DELEGATION_AUTONOMY = 1;

// ---- M5-I5c：阶段一至三的默认策略别让 Grok 掉队、阶段二人手不主导（policy.ts【M5-I5c】；调度方 W-10、W-16）----
// “合理的普通玩家”怎样读界面的阈值，不是世界的参数。训练下限在 computeAlloc 里，阶段一不用（computeAlloc 阶段一不发行动）。

/**
 * 训练下限的能力目标（W-16，只在阶段二）：玩家 G 要追到 Optimus 能力系数的参考门槛（界面 Optimus 页的“Grok 能力系数”到 100%）
 * 之上这么多个量级；所要的训练份额封顶在开局的 GROK_TRAIN_SHARE_START（不为它把服务和出租挤到开局以下）。
 * 设定值：留一点余量，免得 G 正好压在门槛上、能力系数在 99% 上下来回。
 */
export const POLICY_GROK_CAP_MARGIN_OOM = 0.05;
/**
 * 训练下限的前沿目标（W-10，阶段二、三）：界面上的前沿差距不低于 −(SIDEKICK_LEAD_OOM − 它)，即离配角线至少留这么多个量级。设定值。
 */
export const POLICY_FRONTIER_MARGIN_OOM = 0.5;
/**
 * 前沿目标从连续落后（季度快照差距 ≤ −SIDEKICK_LEAD_OOM）这么多个季度起生效，取第一次前沿预警（SIDEKICK_WARN_QUARTERS[0]）的同一个数：
 * 玩家看到预警才开始追。设定值（更早追会在慢世界线上挤掉阶段三的现金，抽样线种子 7、8、14 走不完阶段三）。
 */
export const POLICY_FRONTIER_STREAK_Q = 4;
/** 前沿目标所要的训练份额最多占可分配算力（合同租约之外）的这么多：服务至少留 POLICY_COMPUTE_SERVE_MIN_SHARE。设定值。 */
export const POLICY_GROK_TRAIN_FLOOR_MAX = 0.9;
/** 阶段二起（与 POLICY_P2_* 同一个口径）的 Terafab 模块按人手缩规模：立完以后在建项目要的人手不超过现有人手的这个倍数（policy.terafabModules）。设定值。 */
export const POLICY_P2_TERAFAB_LABOUR_MAX = 1;

// ---- M5-I5a：阶段四至六跑通与节奏（科技解锁、深空算力、送电扣减、阶段四至六的默认策略；包 I5a）----
// 设计第 6–9、15 节；拍板 W-1、W-2、W-14、W-17、W-18。默认策略的常数都是游戏性设定值（“合理的普通玩家”的做法），不是现实数据。

/** recursiveImprovement（阶段五）的 grokDiffusion 倍数：落后时追前沿更快（设计第 20 节 ×1.5，原占位 1）。设定值。 */
export const TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL = 1.5;

// 默认策略（policy.ts「M5 I5a」一节；只读公开量，不读 T 与世界线参数）。全部设定值。
/** 小行星带的种子规模，kg（设计 15.2 的入口：1e10 kg；设计 9.3 第 4 条的敏感性就是对它测）。 */
export const POLICY_BELT_SEED_KG = 1e10;
/** 种子与第一轮配套走的航线（快速航线 300 天，占拖船 BELT_FAST_COST_MULT 倍；霍曼要 458 天）。 */
export const POLICY_BELT_SEED_ROUTE = 'fast' as const;
/** 拖船规模 = 种子 × 航线的拖船倍数 × 364 ÷ 它：种子在它天内装完（拖船只在阶段四开头用一次，之后只运少量配套）。 */
export const POLICY_BELT_TUG_LOAD_DAYS = 91;
/** 一批种子最多花掉 SpaceX 能花的经营现金的多少（钱不够时先发一部分，下一次询问再发）。 */
export const POLICY_BELT_SEED_CASH_SHARE = 0.5;
/**
 * 生长期的复制份额：产品里的就地薄膜正好够下一轮的用电——(1 − s) × FILM_YIELD × 就地每 kg 发电 ≥ (1 + s) × 每 kg 用电，
 * FILM_YIELD = 20、46.7 W/kg、31.8 W/kg 时 s ≤ 0.93；取 0.9 留一点余量（产品还要分给芯片厂与门槛薄膜），再高就要一直靠内侧送电。
 */
export const POLICY_BELT_GROW_SHARE = 0.9;
/** 第一轮配套（跟种子一起走同一条航线）按要用的量乘它下单。 */
export const POLICY_BELT_VITAMIN_MARGIN = 1.2;
/** 送电最多占 SPS 发电的份额（其余照常卖给地球）。 */
export const POLICY_BELT_BEAM_MAX_SHARE = 0.5;
/** 产品去向、送电的份额变化小于它时不改（免得每周发一次设置）。 */
export const POLICY_DEEPSPACE_SPLIT_HYSTERESIS = 0.02;
/** 收产品（阶段四的薄膜、阶段五的采集面、阶段六的计算层）按门槛缺口乘它算要多少。 */
export const POLICY_DEEPSPACE_HARVEST_MARGIN = 1.1;
/** 深空作业的委托档（2 = 常规自主：一轮 ×1.1、协调 0.8；3 档的光延迟看不住下限 0.6，单这一项就把风险均衡值推到事故线附近）。 */
export const POLICY_DEEPSPACE_AUTONOMY = 2;
/** 风险投影（设计补充 3.6）：风险照现在的均衡值走、不到这么多周就到事故线时，先把安全研究加一档，加满了再给深空降一档。 */
export const POLICY_RISK_PROJECTION_WEEKS = 26;
/**
 * 水星舰队：公开的缺陷份额到这两条线时验证档升到 1、2（水星没有清除缺陷的决策，验证档是唯一的手段）。水星的 d 只少产品、不拖慢复制，
 * 验证一档每轮慢 10%，所以到警戒线 0.15 才验证（参考线上 d 到阶段六末约 0.13，通常只在接受观察员时才升档）。
 */
export const POLICY_MERCURY_VERIFY_D: readonly number[] = [0.15, 0.3];
/** 阶段五起水星舰队还是空的、小行星带也没有舰队时，从内侧现造的种子，kg（每 kg MERCURY_SEED_USD_PER_KG 美元）。 */
export const POLICY_MERCURY_INNER_SEED_KG = 1e10;
/**
 * 小行星带的芯片：每轮新增的芯片算力最多是现有可卖算力（compute.sellableW）的这么多倍。芯片厂一建成，小行星带一轮的产品够把算力抬两个量级，
 * 对齐风险的均衡值一下子越过事故线（设计补充 3.6 的投影来不及反应，参考线每局多两次事故、深空停一年）；每轮至多翻一番时风险是渐进的。
 */
export const POLICY_BELT_CHIP_RAMP = 1;
/**
 * 阶段六水星舰队的复制份额（产品全进计算层，边长边收）：计算层一建成就有算力给训练与研究（BRAIN_OPS_SHARE），舰队回收的材料够补齐
 * 第 1 层时整体回收。全复制、最后一次回收最快，但阶段六只剩 13–18 分钟（hotChips 把第 1 层的质量减到 400 K 时的 0.4 倍）；
 * 0.5 时参考线 21–26 分钟、0.3 时 29–32 分钟（设计 15.2 的目标 20–30 分钟）。节奏设定值。
 * 世界模型 v1.4 后改 0.48（平衡包 v1.4）：0.5（与 0.49）时参考线种子 19 阶段六 18.6 分钟（6.2 年、10 轮），落在节奏闸门 18.75 之外；
 * 阶段六的轮数是离散的，0.48 时它多一轮。参考线 20 个种子阶段六：0.5 时 18.6–29.0（中位 23.4），0.47–0.48 时 21.1–27.5（中位 24.4，
 * v1.3.1 是 21.2–29.0、中位 24.1）；0.44–0.46 时种子 5 多一轮到 31.3（超出 31.25），0.42 时 21.0–31.1，0.40 时 33.3。
 */
export const POLICY_BRAIN_GROW_SHARE = 0.48;
/** 阶段四至六的“纯等倍增”（bottleneck.deepSpaceBottleneck 的 'replication'）：这一轮的已知修正不超过它且没有停摆（设计 9.2 的值）。 */
export const DEEPSPACE_PURE_WAIT_MULT = 1.05;

// ---- M5-P：信号面板的三项修补（signals.ts 的每瓦算力读数；包 P5，调度方 Q-15）----

/**
 * 季度读数「前沿芯片每瓦算力」（signals.ts 的 frontierFlopsPerWatt = H100 × 10^world.state.eff，不含玩家的科技倍数）的对数标准差
 * （自然对数）。**自行决定**，游戏性常数，不是现实数据：每瓦算力在现实里是公开的规格数据，所以噪声取得小；它只代表“世界前沿”
 * 这个口径本身的含糊（不同芯片、精度、稀疏度的折算）。游戏里的芯片能效（建造页、研究页、服务能力）读的是这些读数的累计最大值
 * signals.fpwPublic（调度方 W-22），不再逐日读世界层的 eff。和别的信号一样乘科技与
 * Neuralink 的噪声倍数（signals.signalNoiseMultiplier；仪器 E5 不覆盖这一种）。噪声从 'signalsFpw' 流抽（random.ts），已有各信号的读数逐位不变。
 */
export const SIGNAL_FPW_LOG_SD = 0.02;

// ============================================================================
// M5-DEN：阶段四至六的决策密度（二波；拍板 Q-10、W-23）
// ============================================================================

/** 从这个阶段起，董事会与发布决策按 *_INTERVAL_MINUTES_LATE 排（阶段一至三不变，逐位相同）。 */
export const LATE_DECISION_PHASE = 4;

// ---- M5-I：策略变体、结局与用时工具（policyVariants.ts、tools/endings.ts、tools/playtime.ts；包 I5b）----
// 设计 14.1、14.2、10.2；设计补充 B 3.8；拍板 Q-9、QB-10。

/**
 * 玩家用时模型（设计 14.2，拍板 Q-9）：每个阻塞决策的思考时间，现实分钟；第二局起每个决策之后按 ×1 看多久再切到
 * ×SPEED_MULTIPLIER_META，现实分钟。**M5 设计时定，预先登记，不许为了过验收调**（tools/playtime.ts 读；验收② R ∈ [0.4, 0.6]）。
 * 第三个常数 SPEED_MULTIPLIER_META（64）在文件开头的倍速一节，同样是预先登记的、不许为了过验收调。
 */
export const PLAYTIME_THINK_MIN = 0.25;
export const PLAYTIME_OBSERVE_MIN = 0.5;

// 共生变体（policyVariants.symbiosisPolicy = 默认策略 + 这几个旋钮；设计补充 B 3.8 的 cautious 与设计 14.1 的“委托 ≤ 容量 × 0.8”两边都做）。
// “合理的谨慎玩家”的做法，设定值，不是世界的参数。
/** 自动研究委托的最高档（B 3.8：≤ 1 档）。 */
export const POLICY_SYMBIOSIS_AR_MAX_AUTONOMY = 1;
/** 安全研究占受管营收的起步份额（B 3.8：1–4%；每出一次事 ×POLICY_SAFETY_RAISE_ON_INCIDENT，到 POLICY_SAFETY_REVENUE_SHARE_MAX 为止）。 */
export const POLICY_SYMBIOSIS_SAFETY_REVENUE_SHARE = 0.01;
/** 委托的容量余量：占用 × (1 + 它) ≤ 容量，即占用 ≤ 容量 × 0.8（设计 14.1：“委托始终 ≤ 容量 × 0.8”）。 */
export const POLICY_SYMBIOSIS_CAPACITY_HEADROOM = 0.25;
/** 深空作业委托的目标档（B 3.8：深空 ≤ 2 档）。 */
export const POLICY_SYMBIOSIS_DEEPSPACE_AUTONOMY = 2;
/**
 * 选档（自动研究、岗位、深空）时看不住占比的稳态预算 = 共生线 SYMBIOSIS_UNSUP_SHARE_MAX × 它（自行决定：一半）。
 * 理由：共生窗口看的是任何连续 52 周的均值，选档只看当天的估计；阶段六算力层上线时能力两周内跳 4–5 个量级（参考种子 1 实测
 * c 12 → 17），对齐追上之前深空 1 档单项就有 3 × 0.6 / 10 = 18%，一轮锁定的档又降不下来——谨慎的玩家平时只用一半的线。
 * 事故线 0.5 ⇔ 看不住 20%，与共生线是同一个数：稳态下戴森能用的档共生也能用，共生的代价只能来自这份更保守的预算（QB-10 的定标见
 * DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY）。
 */
export const POLICY_SYMBIOSIS_EXPOSURE_MARGIN = 0.5;
