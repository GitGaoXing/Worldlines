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
/** 每个季度的天数（季度董事会、财报）。 */
export const DAYS_PER_QUARTER = DAYS_PER_YEAR / 4;
/** 基础流速：游戏日/现实分钟。阶段一、二是 1 个月/分钟（PLAN「时间与决策」）。 */
export const BASE_DAYS_PER_MINUTE = DAYS_PER_YEAR / 12;
/** 可选倍速（PLAN：×1、×4、×16；第二局起 ×64）。 */
export const SPEED_MULTIPLIERS = [1, 4, 16] as const;
/** 第二局起开放的额外倍速。 */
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
/** 阶段三：太空功率，W（M4 接入，M2 不判定）。 */
export const PHASE3_SPACE_POWER_W = 10e12;
/** 阶段四：太空功率，W（K = 1.0）。 */
export const PHASE4_SPACE_POWER_W = 1e16;
/** 阶段五：截获的太阳功率，W（太阳输出的 10%）。 */
export const PHASE5_CAPTURED_W = 3.8e25;
/** 终点：卡尔达舍夫指数。 */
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
/** 进度过半之后，公开的工期区间才明显收窄（PLAN「区间收窄」）。 */
export const ETA_NARROW_AFTER_PROGRESS = 0.5;

/** 资金档位：0 暂停、1 半速、2 正常、3 加急。 */
export type FundingLevel = 0 | 1 | 2 | 3;
/** 各档的进度速度（计划工期日/日）。 */
export const FUNDING_SPEED: readonly number[] = [0, 0.5, 1, 1.25];
/** 各档每天花的钱相对“正常档日均预算”的倍数（加急更贵）。 */
export const FUNDING_COST: readonly number[] = [0, 0.5, 1, 1.6];
/** 砍掉项目时能收回的已花费比例。 */
export const CANCEL_RECOVERY = 0.1;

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

// ============================================================================
// 项目模板（计划工期与费用的游戏性部分；现实锚点在 projects.ts 里从 START 读取）
// ============================================================================

/** 项目模板 id。新增模板只在这里和 projects.ts 里加。 */
export type ProjectTemplateId =
  | 'groundDataCenter'   // 地面数据中心（size = IT 功率，W）
  | 'selfPower'          // 储能配自建电源（size = 功率，W），让地面机房不等并网
  | 'starshipReflight'   // 飞船复飞能力（一次性）
  | 'orbitalRefueling'   // 在轨加注（一次性）
  | 'launchPad'          // 新增 Starship 发射台（一次性，可重复）
  | 'satelliteLine'      // 算力卫星产线（size = 年产颗数）
  | 'terafab';           // Terafab 一期（建设期读 START.tesla.terafabBuildMonths）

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
  /** 归属的经营单元。 */
  unit: 'launch' | 'grok' | 'auto' | 'terafab' | 'starlink';
}

export const PROJECT_TEMPLATES: Readonly<Record<ProjectTemplateId, ProjectTemplateBalance>> = {
  groundDataCenter: { label: '地面数据中心', slip: 'routine', costLine: 'groundCapex', plannedDays: 182, costUsd: null, costPerSize: null, repeatable: true, unit: 'grok' },
  selfPower: { label: '储能配自建电源', slip: 'routine', costLine: 'groundCapex', plannedDays: 182, costUsd: null, costPerSize: null, repeatable: true, unit: 'grok' },
  starshipReflight: { label: '飞船复飞', slip: 'mature', costLine: 'launchOps', plannedDays: 91, costUsd: 2e9, costPerSize: null, repeatable: false, unit: 'launch' },
  orbitalRefueling: { label: '在轨加注', slip: 'novel', costLine: 'launchOps', plannedDays: 61, costUsd: 4e9, costPerSize: null, repeatable: false, unit: 'launch' },
  launchPad: { label: 'Starship 发射台', slip: 'mature', costLine: 'launchOps', plannedDays: 150, costUsd: 1.5e9, costPerSize: null, repeatable: true, unit: 'launch' },
  satelliteLine: { label: '算力卫星产线', slip: 'mature', costLine: 'orbitalCapex', plannedDays: 120, costUsd: null, costPerSize: 2e7, repeatable: true, unit: 'starlink' },
  terafab: { label: 'Terafab 一期', slip: 'mature', costLine: 'chips', plannedDays: null, costUsd: null, costPerSize: null, repeatable: false, unit: 'terafab' },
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
 * 开局落后前沿的那 1 个量级（START.spacex.grokGapToFrontier）里，有多少算在软件效率上。
 * 软件上的差距靠扩散每年追回 λ 倍；其余算在训练算力的规模上，只能靠多投训练算力追。
 */
export const GROK_GAP_SOFTWARE_SHARE = 0.5;
/** 落后前沿时的价格折扣：每落后 1 个量级，价格乘这个数。 */
export const PRICE_FACTOR_PER_OOM_BEHIND = 0.5;
/** 车队和机器人数据把通用机器人门槛对自己降低的最大量级（PLAN「协同机制」数据飞轮）。 */
export const DATA_FLYWHEEL_MAX_OOM = 0.5;
/** 租约到期时续约的价格倍数选项（续约、涨价）。 */
export const LEASE_RENEW_PRICE_FACTORS = { renew: 1.0, raise: 1.3 } as const;
/** 租约到期前多少天弹出决策。 */
export const LEASE_DECISION_LEAD_DAYS = 91;
/** 研究投入：每美元研究支出折算的研究投入单位（与世界层 Q 同量纲的游戏化系数）。 */
export const GROK_RESEARCH_PER_USD = 1e-9;

// ============================================================================
// 融资、合并与关联交易
// ============================================================================

/** 增发折价的基础值（相对市值）。 */
export const EQUITY_DISCOUNT_BASE = 0.05;
/** 信誉每低于 100 一分，增发折价多加多少。 */
export const EQUITY_DISCOUNT_PER_CRED_POINT = 0.002;
/** 单季度增发上限占市值的比例。 */
export const EQUITY_MAX_PER_QUARTER_SHARE = 0.03;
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

/** 季度董事会的间隔，天。 */
export const BOARD_INTERVAL_DAYS = DAYS_PER_QUARTER;
/** 模型发布事件的平均间隔，天。 */
export const MODEL_RELEASE_INTERVAL_DAYS = 120;
/** 目标决策密度：现实分钟/个（PLAN：每 1–2 分钟一个）。 */
export const DECISION_DENSITY_MINUTES: readonly [number, number] = [1, 2];

// ============================================================================
// 开局设定（游戏性；起点的现实数据在 start2027.ts）
// ============================================================================

/** 开局的资本分配份额（季度董事会可改；键与 economy.CAPEX_LINES 相同，之和为 1）。 */
export const CAPITAL_ALLOCATION_START = { launch: 0.2, ground: 0.25, orbital: 0.2, chips: 0.15, research: 0.1, projects: 0.1 } as const;
/** 开局时新芯片在地面与在轨之间的分配份额（AI1 首飞前全给地面）。 */
export const CHIP_SPLIT_START = { ground: 1, orbital: 0 } as const;
/** 开局时 Starship 运力在算力卫星与 Starlink 之间的份额。 */
export const LAUNCH_MANIFEST_START = { orbitalCompute: 0, starlink: 1 } as const;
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

// ---- S2：项目、发射、在轨 ----

// ---- S3：芯片、地面、算力、Grok ----

// ---- 策略与节奏（第二波）----
