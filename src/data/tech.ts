// data/tech.ts — 科技树的节点定义（PLAN「科技树与研究」）。只放类型和数据，不放逻辑；逻辑在 src/sim/tech.ts。
//
// 【归属】节点表由 M3 实现包 C 填完（见文件末尾）。类型、效果键与解锁标志的枚举是地基定的，改类型要先和调度方商量。
//
// 【规则】
// - 节点 id 用小驼峰英文，全表唯一；prereqs 只能引用表里已有的 id，不能成环（tests 里由实现包 C 补校验）。
// - workPersonYears：工作量，人年（研究速度的单位是“有效人年/年”，见 sim/tech.ts）。由项目承载的节点填 0，不吃研究人力。
// - evidence：证据等级（PLAN「证据分级」）。D 级节点只在阶段四以后出现（phase ≥ 4）。
// - phase：最早可以研究的阶段。M5 I5a（W-1）起所有节点 locked: false（M3 锁 phase ≥ 3；M4 解锁阶段三；M5 二波解锁阶段四至六）。字段留着给以后的锁定用。
//   M4 起可以预研下一个阶段的节点（调度方 R-8 C，sim/tech.techPreResearchable）：进度照常累积，做完先记“已预研”，
//   效果、标志和 unlocksProject 都到节点所属阶段才生效。
// - effects：完成后生效的效果。mul 是乘到效果键上的倍数（同一键的多个节点连乘）；add 是加到加成键上的量（同一键累加）。
//   一个节点的效果数值是游戏性常数，就写在这张表里（PLAN 目录结构指定 data/tech.ts 放科技节点定义），不再到 balance.ts 重复；
//   没有现实锚点的分档取 balance 的 TECH_SET（M3）与 TECH_SET_M4（M4）。
// - unlocks：完成后置为 true 的解锁标志。
// - unlocksProject（M4）：完成后才允许立项的项目模板（projects.handleProjectAction 的 startProject 校验，sim/tech.techProjectLock）。
// - repeatable / maxLevel（M4，R-8 D）：可重复的工程迭代节点。第一级做完进 done，sim/tech 的 levels 记做完几级；效果每级乘一次；
//   第 k 级（k 从 1 起）的工作量 = workPersonYears × TECH_REPEAT_WORK_GROWTH^(k−1)；maxLevel 由 START 的物理极限推出（见表末）。
// - carrier：'research' = 花研究人力推进；{ project } = 由已有的长周期项目承载（例如飞船复飞、在轨加注、Terafab），
//   项目完工即节点完成，节点本身不吃研究人力。这样 M2 的项目不用改成研究节点，科技树里照样能看到它们。
//
// 效果键（倍数，默认 1）：别的模块只通过 sim/tech.ts 的 techEffect(s, key) 读。“越小越好”的键在注释里写明。
// 加成键（加法，默认 0）：只通过 techBonus(s, key) 读。解锁标志：只通过 techUnlocked(s, flag) 读。

import type { EvidenceTier } from './priors';
import {
  ALIGN_TECH_K_MUL, DAYS_PER_YEAR, FLEET_PHYS_SHARE_GAIN, LUNAR_DOUBLING_DAYS, LUNAR_OPS_GAIN, LUNAR_RELAY_GAIN, PAD_TURNAROUND_DAYS_MULTIDAILY, PAD_TURNAROUND_DAYS_REUSE,
  SAT_BUS_MASS_SHARE, STARSHIP_MAX_FLIGHTS, TECH_REPEAT_FLIGHT_COST_MUL, TECH_REPEAT_GAP_CLOSE, TECH_REPEAT_GAP_CLOSE_LUNAR, TECH_REPEAT_GAP_CLOSE_SOLAR,
  TECH_REPEAT_WORK_GROWTH, TECH_SET, TECH_SET_M4, TECH_WORK_PY, type ProjectTemplateId,
  TECH_COLLECTION_FILM_W_PER_KG_MUL, TECH_REGOLITH_SHIELD_DEFECT_MUL, TECH_DROPLET_RADIATOR_HEAT_MUL, TECH_SWARM_ASSEMBLY_COORD_MUL,
  TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL,
} from './balance';
import { START } from './start2027';

/** 九个分支（顺序即界面上的顺序）。 */
export const TECH_BRANCHES = ['launch', 'starlink', 'tesla', 'terafab', 'optimus', 'boring', 'grok', 'safety', 'energy'] as const;
export type TechBranch = (typeof TECH_BRANCHES)[number];

export const TECH_BRANCH_LABELS: Readonly<Record<TechBranch, string>> = {
  launch: 'SpaceX 发射', starlink: 'Starlink 网络', tesla: 'Tesla 车队与储能', terafab: 'Terafab 芯片', optimus: 'Optimus 制造',
  boring: 'Boring 挖掘', grok: 'Grok 智能', safety: '安全与监督', energy: '能源与散热',
};

/**
 * 效果键（倍数，默认 1），以及读它的地方（M3 地基已经接好读取点，现在都乘 1）：
 * - padTurnaround      发射台最短周转天数的倍数（越小越好）。launch.padTurnaroundDays
 * - flightCost         每 kg 入轨成本的倍数（越小越好）。launch.currentCostPerKg
 * - launchFailure      Starship 失败概率的倍数（越小越好）。launch.starshipBaseFailureP
 * - satPanelWPerKg     太阳翼比功率的倍数。orbital.currentSatTech
 * - satRadiatorKgPerM2 散热板面密度的倍数（越小越好：同样质量的散热板面积更大）。orbital.currentSatTech
 * - satComputeWPerKg   计算载荷比功率的倍数。orbital.currentSatTech
 *   （整星 W/kg 由上面三项和质量配比合成，不单设键。）
 * - satBusCost         卫星平台成本的倍数（越小越好）。orbital 造星付钱处
 * - gridQueue          并网排队时长的倍数（越小越好）。ground 新机房进排队处
 * - selfPowerRate      自建电源（燃气轮机 + 储能）年接通上限的倍数。ground.stepGround
 * - chipEfficiency     芯片能效（FLOP/J）相对世界曲线的倍数。chips.stepChips
 * - starlinkCapacity   Starlink 网络容量的倍数（激光链路）。companies.stepCompanies
 * - grokDiffusion      落后时扩散追赶速度 λ 的倍数。research.stepResearch
 * - signalNoise        信号面板读数噪声的倍数（越小越好）。signals（实现包 B 读）
 * - alignmentRiskRate  对齐风险均衡值 r* 的倍数（越小越好；M5-D5a 起安全节点不再用它，键留给以后）。oversight
 * - safetyResearch     对齐跟进速度 k 的倍数（M5-D5a，D5b 3.2.5：安全节点乘 k）。oversight
 *
 * M4 地基新增（节点效果由 M4 实现包 G 填；括号里是读点所在的包和设计第 5、6、8 节的出处。satRadHardening 没有节点给效果，
 * 见 radHard 的说明；physSaleableShare 和下面调度方补的四个键在 C 包合入之前没有读点）：
 * - satRadHardening     卫星年辐射剂量的除数（越大越好：spec.radiationRadPerYear = 壳层年剂量 / 它）。orbital（A，5.1）
 * - shellCapacity       每个轨道壳层容量的倍数。orbital（A，5.2）
 * - kesslerRisk         碰撞级联风险的倍数（越小越好）。orbital（A，5.2）
 * - cislunarMultiplier  地月货运每次要几架次的倍数（越小越好）。launch（E，5.9 / 6.3）
 * - teleopProductivity  月面遥操作效率的倍数。lunar（D，6.4）
 * - lunarProductivity   月面 Optimus 产出的倍数。lunar（D，8.2）
 * - physSaleableShare   体力市场可卖份额的倍数。markets（C，5.6 / 8.2）
 * - researcherCost      研究人力单价的倍数（越小越好：同样的钱买更多人年）。tech.researchLaborFromSpend（G，8.2）
 * - terafabRamp         Terafab 良率爬坡天数的倍数（越小越好）。chips（B，5.4）
 *
 * M4 一波开工前由调度方补上（设计 8.3 表里要的读点，地基漏了；节点效果由 G 包填）：
 * - optimusLineCap      单条 Optimus 产线年产上限的倍数（millionLine）。optimus（C，5.5 / 8.3）
 * - optimusRecallRate   Optimus 召回概率的倍数（越小越好；optimusReliability）。optimus（C，5.5 / 8.3）
 * - optimusLabor        每台工厂 Optimus 提供的人年数的倍数（factoryDuty；阶段一节点，读点处只在阶段 ≥ 2 生效）。optimus（C，8.3）
 * - cybercabLineCap     Cybercab 单线年产上限的倍数（cybercabMass；阶段一节点，读点处只在阶段 ≥ 2 生效）。companies / markets（C，8.3）
 *
 * M4 修复 G8 新增（只由可重复节点的 approach 给，见下）：
 * - optimusUnitCost     Optimus 单位成本（Wright 律那条）的倍数（越小越好）。optimus.stepOptimus（上限随 Wright 成本变，读点每天算，
 *                       缓存里只有“其余节点”的连乘，现在没有别的节点给它，恒为 1）
 * - lunarDoubling       月面产线自复制倍增天数 LUNAR_DOUBLING_DAYS 的倍数（越小越好）。lunar.lunarDoublingDays
 * 旧的第 6 版存档里没有这两个键：techEffect 缺键时按 1（没有节点完成时的值），下一次重算缓存时补上。
 * M5 地基新增（Q-12、设计第 20 节；读点由一波各包接）：
 * - swarmCoordination   戴森群协调档的加成倍数（越大越好；B5 的 coord = COORD_BY_AUTONOMY[档] × 它，夹到 [0, 1]）。与 grok 分支的节点 id
 *                       'swarmCoordination'（群体轨道协调，M3）同名，但一个是效果键、一个是节点 id，不在同一个名字空间
 * - replicationDefect   深空复制的缺陷率倍数（越小越好；replication.finishCycle 的 ε 乘它）
 * - mercuryHeat         水星舰队的散热倍数 MERCURY_HEAT_MULT 的倍数（越小越好；B5）
 * - filmWPerKg          采集薄膜每 kg 发电的倍数（越大越好；A5、B5）
 * - landauerEfficiency  离兰道尔极限的倍数的倍数（越大越好；只进文明报告的比特率，C5）
 * 第 6 版存档迁移到第 7 版时按节点表重算缓存（codec.migrate6to7），新键齐全。
 */
export const TECH_EFFECT_KEYS = [
  'padTurnaround', 'flightCost', 'launchFailure',
  'satPanelWPerKg', 'satRadiatorKgPerM2', 'satComputeWPerKg', 'satBusCost',
  'gridQueue', 'selfPowerRate', 'chipEfficiency', 'starlinkCapacity',
  'grokDiffusion', 'signalNoise', 'alignmentRiskRate', 'safetyResearch',
  // M4
  'satRadHardening', 'shellCapacity', 'kesslerRisk', 'cislunarMultiplier', 'teleopProductivity', 'lunarProductivity',
  'physSaleableShare', 'researcherCost', 'terafabRamp',
  'optimusLineCap', 'optimusRecallRate', 'optimusLabor', 'cybercabLineCap',
  // M4 修复 G8
  'optimusUnitCost', 'lunarDoubling',
  // M5 地基
  'swarmCoordination', 'replicationDefect', 'mercuryHeat', 'filmWPerKg', 'landauerEfficiency',
] as const;
export type TechEffectKey = (typeof TECH_EFFECT_KEYS)[number];

/**
 * 加成键（加法，默认 0）：
 * - oversightSlots        监督容量的加成，格（评测、可解释性、自动研究审计）。oversight.capacity（实现包 D 读）
 * - satRadiatorTempGainK  （M4 地基新增）散热板温度的加量，K：板温 = START 的 AI1 板温 + 它（芯片耐温；设计 5.1，A 包读；spaceChip 给）。
 * - chipTempGainK         （M5 地基新增）计算层芯片最高温度的加量，K：上限 = START.engineering.chipMaxTempK + 它（节点 hotChips；C5 读）。
 */
export const TECH_BONUS_KEYS = ['oversightSlots', 'satRadiatorTempGainK', 'chipTempGainK'] as const;
export type TechBonusKey = (typeof TECH_BONUS_KEYS)[number];

/**
 * 解锁标志（默认 false）：
 * - dispatcher     可以把业务域委托给 Grok（调度员）。oversight.handleOversightAction 的 setDelegation 校验
 * - autoResearch   可以委托“自动研究”这个业务域（选研究节点、研究跟着研发放大倍数走）。同上
 * - neuralinkL2    Neuralink 2 级（感知写入）：监督容量 +2 格、信号噪声减半。oversight.neuralinkLevel
 * - neuralinkL3    Neuralink 3 级（高带宽双向接口）：监督容量 ×10。阶段四以后（M3 锁定）
 * - neuralinkL4    Neuralink 4 级（全脑接口）：人机共生结局的前提。阶段四以后（M3 锁定）
 * M4 一波开工前由调度方补上（设计 8.3；G 包接到节点上）：
 * - physUnstructuredMarket  可以把 Optimus 卖进非结构化体力市场（dexterousHand；阶段一节点，读点处只在阶段 ≥ 2 生效）。markets（C，5.6）
 * - padCapMultiDaily        发射台年上限的“一天多次”档（multiDailyLaunch；还要环评扩容项目，调度方 R-2 的双解锁）。launch（E，5.9）
 * - spaceGradeChips         Terafab 可以产空间级（耐辐射）芯片（radHard）。chips（B，5.4）
 * M5 地基新增（Q-12、设计第 20 节；节点挪位见表，读点由一波各包接）：
 * - beltSeeds      可以向小行星带发自复制种子（selfReplication；阶段三预研后就能发，阶段四才开第一轮）。belt（A5）
 * - powerBeaming   可以从内侧向小行星带送电（solarBackbone）。belt（A5）
 * - mercuryMining  可以向水星发种子（planetaryMining）。swarm（B5）
 * - microFab       可以在小行星带建微型 Terafab 网络（microFab）。belt（A5）
 */
export const TECH_FLAGS = [
  'dispatcher', 'autoResearch', 'neuralinkL2', 'neuralinkL3', 'neuralinkL4',
  'physUnstructuredMarket', 'padCapMultiDaily', 'spaceGradeChips',
  'beltSeeds', 'powerBeaming', 'mercuryMining', 'microFab',
] as const;
export type TechFlag = (typeof TECH_FLAGS)[number];

export type TechCarrier = { kind: 'research' } | { kind: 'project'; template: ProjectTemplateId };

export interface TechEffect {
  /** 效果键与倍数（乘法）；或加成键与加量（加法）。二选一。 */
  key: TechEffectKey | TechBonusKey;
  mul?: number;
  add?: number;
}

export interface TechNodeDef {
  id: string;
  branch: TechBranch;
  /** 节点名（界面）。 */
  label: string;
  /** 一两句说明：现实对应和游戏效果。 */
  detail: string;
  /** 工作量，人年。由项目承载的节点为 0。 */
  workPersonYears: number;
  /** 前置节点 id。 */
  prereqs: readonly string[];
  evidence: EvidenceTier;
  /** 最早可研究的阶段，1–6。 */
  phase: number;
  /** 锁定（阶段四以后的节点；M3 时是阶段三以后）；锁定的节点看得见、不能研究。 */
  locked: boolean;
  carrier: TechCarrier;
  effects: readonly TechEffect[];
  unlocks: readonly TechFlag[];
  // ---- M4 地基新增的可选字段（地基定类型，M4 实现包 G 接上）----
  /** 完成后允许立项的项目模板（projects.handleProjectAction 的 startProject 校验它；设计 8.2）。 */
  unlocksProject?: readonly ProjectTemplateId[];
  /** 可重复的工程迭代节点（调度方 R-8 方案 D）：做完一级还能再做下一级，每级工作量按倍数上涨、效果固定（见文件头）。 */
  repeatable?: boolean;
  /** 可重复节点的等级上限（由 START 的物理极限封住；repeatable 而不填 = 没有上限：M4 修复 G8 的 approach 节点）。 */
  maxLevel?: number;
  /**
   * （M4 修复 G8）可重复节点的渐近效果：不填 = M4 的“每级乘 effects 一次”（发射降本迭代）。填了的节点 effects 为空、没有 maxLevel，
   * 每级把这个效果键离物理极限的剩余差距缩小 gapClose（sim/tech.repeatEffectMul），工作量 = workPersonYears × TECH_REPEAT_BASE_MULT_BY_PHASE[phase]
   * × TECH_REPEAT_WORK_GROWTH^(已做级数)（sim/tech.techNodeWork）。
   */
  approach?: TechApproach;
}

/** （M4 修复 G8）可重复节点向物理极限收敛的写法。 */
export interface TechApproach {
  /** 这个节点改的效果键（倍数键）。 */
  key: TechEffectKey;
  /**
   * 'linear'：总倍数_n = 极限 + (其余 − 极限) × (1 − f)^n（量的范围不到一个量级）；
   * 'log'：总倍数_n = 其余 × (极限 / 其余)^(1 − (1 − f)^n)（量跨好几个量级，差距按量级算）。
   * “其余”是这个键上其他已生效节点的连乘；节点自己那一项 = 总倍数 / 其余，永远不比 1 差（其余已经越过极限时就是 1）。
   */
  mode: 'linear' | 'log';
  /** 越小越好（'lower'：成本、面密度、天数）还是越大越好（'higher'）。 */
  better: 'lower' | 'higher';
  /**
   * 物理极限折成这个效果键上的总倍数（由 START 的锚点推出，写在表末）。null = 随状态变，读点每天给：
   * 芯片能效（CMOS 上限 ÷ 当天世界的能效读数，chips.stepChips）、Optimus 单位成本（材料下限 ÷ 当天的 Wright 成本，optimus.stepOptimus）。
   */
  limitMul: number | null;
  /** 每级缩小剩余差距的比例 f。 */
  gapClose: number;
  /** 界面用：效果倍数为 1 时这个量的值（同单位；limitMul = limitValue ÷ 它）。null = 随状态变（与 limitMul 同为 null，研究页按读点的式子现算）。 */
  baseValue: number | null;
  /** 界面用：量的名字、单位、极限值（同单位）与出处（一句中文）。 */
  quantity: string;
  unit: string;
  limitValue: number;
  limitSource: string;
}

// ============================================================================
// 节点表（M3 实现包 C；M4 实现包 G 解锁阶段三、填真效果、加可重复节点）。九个分支，阶段三为止的节点可研究，
// 阶段四以后的是锁定占位（M5 处理）。工作量按档位取 balance.TECH_WORK_PY（设定值）；有现实锚点的效果数值由 START 的数字推出
// （注释写出处），没有锚点的取 balance.TECH_SET / TECH_SET_M4（设定值）。D 级节点只出现在阶段四以后，且都锁定。
// ============================================================================

const E = START.engineering;
const W = TECH_WORK_PY;
const T = TECH_SET;
const G4 = TECH_SET_M4;
/** 缺省为研究承载、不解锁任何标志。 */
function node(
  id: string, branch: TechBranch, label: string, detail: string, work: number, prereqs: readonly string[],
  evidence: EvidenceTier, phase: number, effects: readonly TechEffect[] = [], unlocks: readonly TechFlag[] = [],
): TechNodeDef {
  return { id, branch, label, detail, workPersonYears: work, prereqs, evidence, phase, locked: false, carrier: { kind: 'research' }, effects, unlocks };
}
function projectNode(
  id: string, branch: TechBranch, label: string, detail: string, template: ProjectTemplateId, prereqs: readonly string[], evidence: EvidenceTier,
): TechNodeDef {
  return { id, branch, label, detail, workPersonYears: 0, prereqs, evidence, phase: 1, locked: false, carrier: { kind: 'project', template }, effects: [], unlocks: [] };
}

// 由现实数字推出的倍数
const PAD_REUSE_DAYS = PAD_TURNAROUND_DAYS_REUSE;
const padRapidMul = (E.starshipPadTurnaroundTarget.range?.[0] ?? E.starshipPadTurnaroundTarget.value) / PAD_REUSE_DAYS;   // 所需周转区间的下沿 ÷ 复用后的基准
const reuseCostMul = 1 - E.learningRateLaunch.value;                                                                            // 累计飞行翻一倍，成本降 21%
const rosaMul = E.solarArrayRosaArchitectureForecast.value / E.solarArrayLiteratureMax.value;                               // 文献实测上限 → ROSA 架构预测
const megaflexMul = E.solarArrayMegaFlexForecast.value / E.solarArrayRosaArchitectureForecast.value;
const heatPipeMul = E.radiatorArealDensityHiPeR.value / E.radiatorArealDensityHeatPipe.value;                               // 5 → 3.5 kg/m²
const filmRadMul = E.radiatorArealDensityPotential.value / E.radiatorArealDensityHiPeR.value;                               // 3.5 → 2 kg/m²
const pvBusMul = 1 - E.learningRatePvItrpv2026.value;                                                                       // 累计产量翻一倍，成本降 26%
const storageSelfPowerMul = 1 / (1 - E.learningRateLithium.value);                                                          // 电池成本降 20% → 同样的钱多接 25%
// 一天多次发射：把周转从现有基准（复用后 21 天 × 快速周转的倍数 = 12 天；padRapid 是它的前置）压到 1.8 天，倍数 = 1.8 / 12 = 0.15
const padMultiDailyMul = PAD_TURNAROUND_DAYS_MULTIDAILY / (PAD_REUSE_DAYS * padRapidMul);
const placeholder = T.lockedPlaceholderMul;
// M5 地基（设计第 20 节，Q-12）：新效果键先占位 ×1、新加成键先占位 +0（任务书“效果先占位 1”）；设计值写在各节点的注释里，由一波各包定：
// swarmCoordination ×1.25、mercuryHeat（MERCURY_HEAT_MULT → 1.0）归 B5（已改，balance M5-B），replicationDefect ×0.5 归 A5（已改），filmWPerKg ×1.3 归 A5（已改，W-5），
// landauerEfficiency ×10 与 hotChips 的 chipTempGainK +100 K 归 C5，recursiveImprovement 的 grokDiffusion ×1.5 归 I5。
// 这些节点都在阶段四以后（M5 I5a 解锁；默认策略在阶段三不预研它们，阶段一至三的结果与地基前逐位相同）。
// recursiveImprovement 的 grokDiffusion ×1.5 由 I5a 填（TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL，balance M5-I5a）。
// C5（套娃脑）定的设计值：reversibleCompute 的 landauerEfficiency ×10（只进文明报告的比特率，不进门槛），hotChips 的 chipTempGainK +100 K
// （与 START.engineering.chipMaxTempK = 398 K 相加得 498 K，与 Honeywell 硅 SOI 连续 225 °C 的厂商数据一致，见 start2027.ts 的 note）。
const c5LandauerEfficiencyMul = 10;
const c5HotChipsTempGainK = 100;

const TABLE: readonly TechNodeDef[] = [
  // ---- SpaceX 发射 ----
  projectNode('shipReflight', 'launch', '飞船复飞', '由“飞船复飞”项目承载：项目完工即节点完成。之后的发射节点以它为前置。', 'starshipReflight', [], 'A'),
  projectNode('orbitalRefuelNode', 'launch', '在轨加注', '由“在轨加注”项目承载：项目完工即节点完成。深空任务和一天多次发射都要它。', 'orbitalRefueling', ['shipReflight'], 'B'),
  node('catchRefurb', 'launch', '接住后快速翻新', '助推器与飞船接住后少拆多检。Falcon 9 同一助推器最短 9 天周转（二手）。累计飞行翻一倍，入轨成本降一个发射学习率（21%）。',
    W.M, ['shipReflight'], 'B', 1, [{ key: 'flightCost', mul: reuseCostMul }]),
  // 阶段二：PLAN 的发射分支顺序是 复飞 → 在轨加注 → 一天多次发射，在轨加注是阶段一的门槛，所以压周转的两个节点
  // （这个和 multiDailyLaunch，合起来就是 PLAN 的“一天多次发射”）都在加注之后。放在阶段一时它把阶段一缩短约 6–7 分钟。
  node('padRapid', 'launch', '发射台快速周转', 'NASA 监察报告引用的 Starship 所需周转 12–24 天（二手）；取区间下沿相对复用基准 21 天。Falcon 9 同台最短 45 小时。',
    W.M, ['shipReflight'], 'B', 2, [{ key: 'padTurnaround', mul: padRapidMul }]),
  node('flightReliability', 'launch', '可靠度研究', '失败调查、冗余与老化数据，Starship 失败概率减半（设定值）。',
    W.S, ['shipReflight'], 'B', 1, [{ key: 'launchFailure', mul: T.launchFailureMul }]),
  node('fullReuseCost', 'launch', '完全复用降本', '加注解决运力后，再翻一倍累计飞行，入轨成本再降 21%。',
    W.L, ['catchRefurb', 'orbitalRefuelNode'], 'B', 2, [{ key: 'flightCost', mul: reuseCostMul }]),
  node('multiDailyLaunch', 'launch', '一天多次发射', `发射台周转压到约 ${PAD_TURNAROUND_DAYS_MULTIDAILY} 天（设定值，现实里 Starship 还没有这个数），并开放发射台年上限的“一天多次”档（做过环评扩容的台才升档）。`,
    W.L, ['padRapid', 'orbitalRefuelNode'], 'C', 2, [{ key: 'padTurnaround', mul: padMultiDailyMul }], ['padCapMultiDaily']),
  { ...node('lunarMassDriver', 'launch', '月面质量投射器', '把月面物料送上轨道：完成后才能立项“质量投射器”。',
    W.XL, ['shipReflight'], 'C', 3), unlocksProject: ['massDriver'] },
  node('deepSpaceTug', 'launch', '深空拖船', '在地月之间运货：一次送到月面要的 Starship 架次减半（设定值）。',
    W.XXL, ['orbitalRefuelNode', 'lunarMassDriver'], 'C', 3, [{ key: 'cislunarMultiplier', mul: G4.cislunarMul }]),

  // ---- Starlink 网络 ----
  node('v3Laser', 'starlink', 'V3 激光链路', '星间激光链路让网络容量更高；V3 到 2026-12 还没有在轨运行。倍数是设定值。',
    W.S, [], 'B', 1, [{ key: 'starlinkCapacity', mul: T.starlinkLaserMul }]),
  node('meshRouting', 'starlink', '网状路由', '激光链路成网后的路由优化（设定值）。', W.S, ['v3Laser'], 'B', 1, [{ key: 'starlinkCapacity', mul: T.starlinkMeshMul }]),
  node('phasedArrayV4', 'starlink', '新一代相控阵', '终端与卫星天线升级，网络容量再提高（设定值）。', W.M, ['v3Laser'], 'B', 2, [{ key: 'starlinkCapacity', mul: T.starlinkPhasedArrayMul }]),
  node('orbitalBackhaul', 'starlink', '在轨算力回传', '在轨算力经 Starlink 激光网回传结果：网络容量翻倍（设定值）。在轨算力想卖出去，先要有回传带宽。', W.M, ['v3Laser'], 'B', 2, [{ key: 'starlinkCapacity', mul: T.backhaulCapacityMul }]),
  node('lunarRelay', 'starlink', '地月中继', `地月之间的通信中继：月面遥操作效率 ×${LUNAR_RELAY_GAIN}，网络容量 ×${G4.relayStarlinkMul}（设定值）。`, W.XL, ['orbitalBackhaul'], 'C', 3,
    [{ key: 'teleopProductivity', mul: LUNAR_RELAY_GAIN }, { key: 'starlinkCapacity', mul: G4.relayStarlinkMul }]),
  // M5 地基（第 20 节）：效果换成标志 powerBeaming（从内侧向小行星带送电）
  node('solarBackbone', 'starlink', '太阳系骨干网', '阶段四以后（D 级，没有现实对应）：可以从内侧向小行星带送电。', W.XXL, ['lunarRelay'], 'D', 4, [], ['powerBeaming']),

  // ---- Tesla 车队与储能 ----
  node('unsupervisedExpansion', 'tesla', '无人监督扩城', 'Robotaxi 去掉安全员后扩到更多城市；收入由 Tesla 的经营模型决定，这里只是路线节点。', W.M, [], 'B', 1),
  node('cybercabMass', 'tesla', 'Cybercab 量产', `专用无人车型的量产爬坡：Cybercab 单线年产上限 ×${G4.cybercabLineCapMul}（设定值，阶段二起生效）。`, W.L, ['unsupervisedExpansion'], 'B', 1,
    [{ key: 'cybercabLineCap', mul: G4.cybercabLineCapMul }]),
  node('storageSelfPower', 'tesla', '储能配自建电源', '电池储能配燃气轮机，缩短并网排队、加快自建电源接通。锂电学习率 20%：同样的钱多接 25%；排队缩短是设定值。',
    W.M, [], 'A', 1, [{ key: 'selfPowerRate', mul: storageSelfPowerMul }, { key: 'gridQueue', mul: T.storageQueueMul }]),
  node('gridStorage', 'tesla', '并网储能调峰', '储能做电网调峰，换取更快的并网（设定值）。', W.M, ['storageSelfPower'], 'B', 2, [{ key: 'gridQueue', mul: T.gridStorageQueueMul }]),
  node('fleetDataBackhaul', 'tesla', '车队数据回传', '车队数据回传给 Grok，加快落后时的追赶（设定值）。', W.M, ['unsupervisedExpansion'], 'C', 2, [{ key: 'grokDiffusion', mul: T.fleetDataDiffusionMul }]),
  node('fleetPhysicalAI', 'tesla', '体力类 Grok', `车队数据训出的体力类能力：落后时追赶更快，体力市场的可卖份额 +${FLEET_PHYS_SHARE_GAIN * 100}%（设定值）。`, W.XL, ['fleetDataBackhaul'], 'C', 3,
    [{ key: 'grokDiffusion', mul: 1 / placeholder }, { key: 'physSaleableShare', mul: 1 + FLEET_PHYS_SHARE_GAIN }]),

  // ---- Terafab 芯片 ----
  node('testChip', 'terafab', '测试芯片', 'Terafab 的第一批试产。', W.S, [], 'B', 1),
  node('volumeProduction', 'terafab', '量产', '产线爬坡后的能效改进（设定值）。', W.M, ['testChip'], 'B', 1, [{ key: 'chipEfficiency', mul: T.chipVolumeMul }]),
  node('yieldRamp', 'terafab', '良率爬坡', `工艺成熟后每瓦算力提高；新建 Terafab 模块的良率爬坡时间 ×${G4.terafabRampMul}（设定值）。`, W.M, ['volumeProduction'], 'B', 2,
    [{ key: 'chipEfficiency', mul: T.chipYieldMul }, { key: 'terafabRamp', mul: G4.terafabRampMul }]),
  node('leadingEdgeNode', 'terafab', '先进制程', `追上最先进的制程节点；良率爬坡时间再 ×${G4.terafabRampMul}（设定值）。`, W.L, ['yieldRamp'], 'C', 2,
    [{ key: 'chipEfficiency', mul: T.chipLeadingMul }, { key: 'terafabRamp', mul: G4.terafabRampMul }]),
  // 芯片耐温：效果从“散热板面密度 × (330/355)⁴”改成“板温 +25 K”（设计 5.1、8.3）。单星散热 F = 2εσT⁴A，两种写法给出同样的单星散热能力，
  // 但温度成了一等量，阶段三以后的节点可以继续叠（tests/m4-tech.test.ts 核对两种写法的单星散热相同）。
  node('spaceChip', 'terafab', '太空芯片（耐温更高）', `芯片能在更高温下工作，散热板板温提高 ${T.spaceChipTempGainK} K，同样的散热板多排约 ${Math.round((Math.pow((E.radiatorTempAi1.value + T.spaceChipTempGainK) / E.radiatorTempAi1.value, 4) - 1) * 100)}% 的热（∝ T⁴）。评论文章称需要 ${E.chipJunctionNeededForSmallRadiator.value} °C 以上（二手）。`,
    W.L, ['volumeProduction'], 'C', 2, [{ key: 'satRadiatorTempGainK', add: T.spaceChipTempGainK }]),
  // 抗辐射：不另给 satRadHardening（年剂量的除数）。芯片本身的耐辐射已经经 spaceGradeChips → 空间级芯片份额 → A 包的剂量敏感度
  // （CHIP_SPACE_GRADE_DOSE_FACTOR）计入，省下的屏蔽质量计入 satComputeWPerKg ×1.1；再除剂量就把同一件事算了三遍。
  node('radHard', 'terafab', '抗辐射', `Trillium TPU 质子束试验 ${E.trilliumTidTolerance.value / 1e3} krad(Si) 无硬失效，太阳同步轨道年剂量约 ${E.leoDosePerYearSso.value} rad：芯片本身余量充足，省下屏蔽质量（效果为设定值）。完成后 Terafab 可以产空间级芯片。`,
    W.M, ['volumeProduction'], 'B', 2, [{ key: 'satComputeWPerKg', mul: T.radHardComputeMul }], ['spaceGradeChips']),
  node('insituFab', 'terafab', '就地制造', `在轨封装芯片：计算载荷比功率 ×${G4.insituComputeMul}，卫星平台成本 ×${G4.insituBusCostMul}（设定值）。`, W.XL, ['spaceChip', 'radHard'], 'C', 3,
    [{ key: 'satComputeWPerKg', mul: G4.insituComputeMul }, { key: 'satBusCost', mul: G4.insituBusCostMul }]),
  // M5 地基（第 20 节）：保留芯片能效，另给 landauerEfficiency（设计值 ×10，只进文明报告；占位 ×1，C5 定）
  node('reversibleCompute', 'terafab', '可逆计算', '阶段五以后（D 级，没有现实对应）。', W.XXL, ['insituFab'], 'D', 5,
    [{ key: 'chipEfficiency', mul: T.reversibleComputeMul }, { key: 'landauerEfficiency', mul: c5LandauerEfficiencyMul }]),
  // M5 地基新节点（第 20 节）：小行星带的微型 Terafab 网络（阶段四门槛的“就地造芯片”要它）
  node('microFab', 'terafab', '微型 Terafab 网络', '阶段四以后（D 级，没有现实对应）：自复制舰队在小行星带就地造芯片。', W.XXL, ['insituFab', 'selfReplication'], 'D', 4, [], ['microFab']),
  // M5 地基新节点（第 20 节）：计算层芯片的最高工作温度（设计值 +100 K；占位 +0，C5 定）。前置取 reversibleCompute（同分支上一个节点；设计没写前置）
  node('hotChips', 'terafab', '高温芯片', '阶段六以后（D 级，没有现实对应）：计算层第 1 层的芯片能在更高温度下工作。', W.XXL, ['reversibleCompute'], 'D', 6,
    [{ key: 'chipTempGainK', add: c5HotChipsTempGainK }]),

  // ---- Optimus 制造 ----
  node('dexterousHand', 'optimus', '灵巧手', '手部执行器与触觉：Optimus 可以卖进非结构化体力市场（阶段二起生效）。', W.M, [], 'B', 1, [], ['physUnstructuredMarket']),
  node('factoryDuty', 'optimus', '工厂上岗', `在 Tesla 工厂里做重复工位：每台工厂 Optimus 顶的人年 ×${G4.optimusLaborMul}（设定值，阶段二起生效）。`, W.M, ['dexterousHand'], 'B', 1,
    [{ key: 'optimusLabor', mul: G4.optimusLaborMul }]),
  node('optimusReliability', 'optimus', '可靠性研究', `降低召回概率：召回概率 ×${G4.optimusRecallMul}（设定值）。`, W.M, ['factoryDuty'], 'B', 2, [{ key: 'optimusRecallRate', mul: G4.optimusRecallMul }]),
  node('millionLine', 'optimus', '百万台产线', `机器人造机器人的产线：单条 Optimus 产线年产上限 ×${G4.optimusLineCapMul}，卫星平台成本也随之降低（设定值）。`, W.L, ['factoryDuty'], 'C', 2,
    [{ key: 'optimusLineCap', mul: G4.optimusLineCapMul }, { key: 'satBusCost', mul: T.millionLineBusCostMul }]),
  node('lunarOps', 'optimus', '月面作业', `机器人在月面施工：月面 Optimus 产出 ×${LUNAR_OPS_GAIN}（设定值）。`, W.XL, ['millionLine'], 'C', 3, [{ key: 'lunarProductivity', mul: LUNAR_OPS_GAIN }]),
  // M5 地基（第 20 节）：集群装配挪到阶段五，效果换成戴森群协调档的加成 swarmCoordination（设计值 ×1.25，B5 已定：TECH_SWARM_ASSEMBLY_COORD_MUL）；
  // 自复制挪到阶段四、前置改成月面作业，标志 beltSeeds（向小行星带发种子）
  node('swarmAssembly', 'optimus', '集群装配', '大批机器人协同装配大型在轨设施：戴森群的协调更好。', W.XXL, ['lunarOps'], 'C', 5, [{ key: 'swarmCoordination', mul: TECH_SWARM_ASSEMBLY_COORD_MUL }]),
  node('selfReplication', 'optimus', '自复制', '阶段四以后（D 级）：可以向小行星带发自复制种子。', W.XXL, ['lunarOps'], 'D', 4, [], ['beltSeeds']),

  // ---- Boring 挖掘 ----
  node('continuousBoring', 'boring', '连续掘进', '连续掘进缩短管线与电缆施工，间接缩短并网排队（设定值）。', W.M, [], 'B', 1, [{ key: 'gridQueue', mul: T.tunnelQueueMul }]),
  node('utilityTunnels', 'boring', '电缆与物流隧道', '地下电缆通道加快并网（设定值）。', W.M, ['continuousBoring'], 'B', 1, [{ key: 'gridQueue', mul: T.utilityTunnelQueueMul }]),
  { ...node('deepFoundation', 'boring', '深基坑与场地平整', '大型机房与发射场的场地施工：完成后才能立项“发射场环评扩容”。', W.M, ['continuousBoring'], 'B', 2),
    unlocksProject: ['launchSiteExpansion'] },
  { ...node('lunarShelter', 'boring', '月面掩体', '在月面挖掘掩体，挡辐射和温差：完成后才能立项“月面掩体”。', W.XL, ['deepFoundation'], 'C', 3),
    unlocksProject: ['lunarShelterTunnel'] },
  // M5 地基（第 20 节）：月壤屏蔽降低深空复制的缺陷率 replicationDefect（A5：设计值 ×0.5，TECH_REGOLITH_SHIELD_DEFECT_MUL；belt 的配套占比也乘它，
  // 屏蔽与耐辐射件改用月壤、少进口）；行星级采掘给标志 mercuryMining
  node('regolithShield', 'boring', '月壤屏蔽', '用月壤降低屏蔽质量：深空复制的缺陷更少。', W.XL, ['lunarShelter'], 'C', 4, [{ key: 'replicationDefect', mul: TECH_REGOLITH_SHIELD_DEFECT_MUL }]),
  node('planetaryMining', 'boring', '行星级采掘', '阶段五以后（D 级）：可以开采水星。', W.XXL, ['regolithShield'], 'D', 5, [], ['mercuryMining']),

  // ---- Grok 智能 ----
  node('frontierCatchup', 'grok', '追上前沿', '加强蒸馏与对标，落后时更快追上（设定值）。', W.M, [], 'B', 1, [{ key: 'grokDiffusion', mul: T.catchupDiffusionMul }]),
  node('synthData', 'grok', '合成数据管线', '自产训练数据，追赶更快（设定值）。', W.M, [], 'B', 1, [{ key: 'grokDiffusion', mul: T.synthDataDiffusionMul }]),
  node('grokDispatcher', 'grok', '调度员', '把发射排程、生产配置等日常业务交给 Grok 代管；每个委托的业务域占用监督容量。', W.M, [], 'B', 1, [], ['dispatcher']),
  node('autoResearch', 'grok', '自动研究', '把研究交给 Grok：它自己排研究队列。越过研发自动化以后，超出的那部分提速要委托它才拿得到，自主程度越高拿得越多；占用监督容量，可限速。', W.L, ['grokDispatcher'], 'C', 2, [], ['autoResearch']),
  node('researchAgentFleet', 'grok', '研究员智能体群', `成批的研究员智能体并行做研究：研究人力单价 ×${G4.researcherCostMul}，同样的研究支出买两倍人年（设定值）。`, W.XL, ['autoResearch'], 'C', 3,
    [{ key: 'researcherCost', mul: G4.researcherCostMul }]),
  node('swarmCoordination', 'grok', '群体轨道协调', `协调大量在轨卫星：每个轨道壳层的容量 ×${G4.swarmShellCapacityMul}，碰撞级联风险 ×${G4.swarmKesslerMul}（设定值）。`, W.XL, ['autoResearch'], 'C', 3,
    [{ key: 'shellCapacity', mul: G4.swarmShellCapacityMul }, { key: 'kesslerRisk', mul: G4.swarmKesslerMul }]),
  // M5 地基（第 20 节）：后期追前沿 grokDiffusion（设计值 ×1.5，占位 ×1，I5 定）
  node('recursiveImprovement', 'grok', '递归自我改进', '阶段五以后（D 级）：落后时追前沿更快。', W.XXL, ['researchAgentFleet'], 'D', 5, [{ key: 'grokDiffusion', mul: TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL }]),

  // ---- 安全与监督 ----
  node('evals', 'safety', '评测', '内部评测让读数噪声更小、监督多一格（设定值）。', W.S, [], 'A', 1,
    [{ key: 'signalNoise', mul: T.evalsSignalNoiseMul }, { key: 'oversightSlots', add: T.evalsSlots }]),
  // M5-D5a：安全节点改乘对齐跟进速度 k（D5b 3.2.5；倍数在 balance 的 M5-D5b 节 ALIGN_TECH_K_MUL，取代 TECH_SET 里给 M4 线性衰减用的那几个）
  node('redTeam', 'safety', '红队演练', `对齐跟上能力的速度 ×${ALIGN_TECH_K_MUL.redTeam}（设定值）。`, W.S, ['evals'], 'B', 1,
    [{ key: 'safetyResearch', mul: ALIGN_TECH_K_MUL.redTeam }]),
  node('interpretability', 'safety', '可解释性', `看得懂模型在做什么：监督多一格，对齐跟上能力的速度 ×${ALIGN_TECH_K_MUL.interpretability}（设定值）。`, W.M, ['evals'], 'B', 1,
    [{ key: 'oversightSlots', add: T.interpretabilitySlots }, { key: 'safetyResearch', mul: ALIGN_TECH_K_MUL.interpretability }]),
  node('autoResearchAudit', 'safety', '自动研究审计', `审计自动研究的产出：监督多两格，对齐跟上能力的速度 ×${ALIGN_TECH_K_MUL.autoResearchAudit}（设定值）。`, W.L, ['interpretability', 'autoResearch'], 'C', 2,
    [{ key: 'oversightSlots', add: T.auditSlots }, { key: 'safetyResearch', mul: ALIGN_TECH_K_MUL.autoResearchAudit }]),
  node('neuralinkL2', 'safety', 'Neuralink 2 级（感知写入）', '官方 2026-01 页面：21 名参与者；信息传输纪录约 11 bit/s（2026-10）。2 级：监督 +2 格、噪声减半（由监督模块读标志）。',
    W.L, ['evals'], 'C', 2, [], ['neuralinkL2']),
  node('scalableOversight', 'safety', '可扩展监督', `用 AI 协助人监督更强的 AI：对齐跟上能力的速度 ×${ALIGN_TECH_K_MUL.scalableOversight}，监督容量 +${G4.scalableOversightSlots} 格（设定值）。`, W.XL, ['autoResearchAudit'], 'C', 3,
    [{ key: 'safetyResearch', mul: ALIGN_TECH_K_MUL.scalableOversight }, { key: 'oversightSlots', add: G4.scalableOversightSlots }]),
  node('neuralinkL3', 'safety', 'Neuralink 3 级（高带宽双向接口）', '阶段四以后（D 级）：监督容量 ×10。', W.XXL, ['neuralinkL2'], 'D', 4, [], ['neuralinkL3']),
  node('neuralinkL4', 'safety', 'Neuralink 4 级（全脑接口）', '阶段五以后（D 级）：人机共生结局的前提。', W.XXL, ['neuralinkL3'], 'D', 5, [], ['neuralinkL4']),

  // ---- 能源与散热 ----
  node('rosaFlex', 'energy', '柔性卷展太阳翼', `ROSA 各构型约 ${E.solarArraySpecificPowerRosa.range?.[0]}–${E.solarArraySpecificPowerRosa.range?.[1]} W/kg；文献阵列上限 ${E.solarArrayLiteratureMax.value} W/kg，ROSA 架构预测 ${E.solarArrayRosaArchitectureForecast.value} W/kg（预测，二手）。`,
    W.M, [], 'A', 1, [{ key: 'satPanelWPerKg', mul: rosaMul }]),
  // 阶段二：PLAN 的能源分支顺序是 刚性太阳翼 → 柔性薄膜 → 热管散热板 → 液滴散热，热管散热板排在柔性太阳翼（rosaFlex）之后。
  node('heatPipePanel', 'energy', '薄膜热管散热板', `Airbus HiPeR 柔性薄膜热管板 < ${E.radiatorArealDensityHiPeR.value} kg/m²（二手），相对 5 kg/m² 的热管基准。`,
    W.M, [], 'B', 2, [{ key: 'satRadiatorKgPerM2', mul: heatPipeMul }]),
  node('pvManufacturing', 'energy', '光伏产线放量', `光伏学习率 ${E.learningRatePvItrpv2026.value * 100}%/累计翻倍（ITRPV 2026，原文）：一次翻倍，卫星平台成本降这么多。`,
    W.M, [], 'A', 1, [{ key: 'satBusCost', mul: pvBusMul }]),
  node('thinFilmArray', 'energy', '轻量薄膜阵列', `MegaFlex 约 ${E.solarArrayMegaFlexForecast.value} W/kg（预测，二手）；DOE 2035 目标 ≥ ${E.solarArrayDoe2035Target.value} W/kg（二手）。`,
    W.L, ['rosaFlex'], 'C', 2, [{ key: 'satPanelWPerKg', mul: megaflexMul }]),
  node('filmRadiator', 'energy', '超轻散热膜', `向 2 kg/m² 的潜力值（NASA 1987）靠拢；相对 HiPeR 的 ${E.radiatorArealDensityHiPeR.value} kg/m²。`,
    W.L, ['heatPipePanel'], 'C', 2, [{ key: 'satRadiatorKgPerM2', mul: filmRadMul }]),
  // 设计 8.2 写“×(250/218)，锚 solarArrayMegaFlexForecast / solarArrayDoe2035Target”；START 里 DOE 目标是 200，218 是 ROSA 架构预测，
  // 这里按写明的数 250/218 取（MegaFlex 预测 ÷ ROSA 架构预测，与轻量薄膜阵列同一步长）。
  node('perovskiteTandem', 'energy', '钙钛矿叠层', `裸电池 2–3 万 W/kg，阵列级目标另算：阵列比功率再 ×${E.solarArrayMegaFlexForecast.value}/${E.solarArrayRosaArchitectureForecast.value}（与轻量薄膜阵列同一步长，设定值）。`,
    W.XL, ['thinFilmArray'], 'C', 3, [{ key: 'satPanelWPerKg', mul: megaflexMul }]),
  // M5 地基（第 20 节）：液滴散热挪到阶段五，效果换成水星舰队的散热倍数 mercuryHeat（设计：MERCURY_HEAT_MULT → 1.0；B5 已定：TECH_DROPLET_RADIATOR_HEAT_MUL）；
  // 采集薄膜的效果换成 filmWPerKg（A5：设计值 ×1.3，TECH_COLLECTION_FILM_W_PER_KG_MUL；W-5，B5 只读）
  node('dropletRadiator', 'energy', '液滴散热', `阶段五以后（D 级）：1987 年分析的比质量估计，没有在轨实测（约 ${E.radiatorDropletEstimate.value} kg/kW）；水星舰队散热更容易。`,
    W.XXL, ['filmRadiator'], 'D', 5, [{ key: 'mercuryHeat', mul: TECH_DROPLET_RADIATOR_HEAT_MUL }]),
  node('collectionFilm', 'energy', '采集薄膜', '阶段五以后（D 级）：戴森群的采集面，每 kg 发电更多。', W.XXL, ['perovskiteTandem', 'dropletRadiator'], 'D', 5, [{ key: 'filmWPerKg', mul: TECH_COLLECTION_FILM_W_PER_KG_MUL }]),
];

// ============================================================================
// 可重复的工程迭代节点（M4 实现包 G，调度方 R-8 方案 D；阶段二起）。等级上限由 START 的物理极限推出：每级乘一次，乘到再乘一级就越过
// 极限为止，其余节点按“表里没锁定的都做完”算。设计 8.4 列了三条分支，START 里三项都在，只有发射这一条还有余量：
// - 太阳翼比功率不超过 solarArrayDoe2035Target（200 W/kg）：AI1 起点约 169 W/kg（orbital.ai1Breakdown），柔性卷展太阳翼一个节点之后
//   就约 223 W/kg，已经越过，不做；
// - 散热板面密度不低于 radiatorArealDensityPotential（2 kg/m²）：热管板 5 kg/m² × 薄膜热管 × 超轻散热膜正好到 2 kg/m²，不做。
// M4 修复 G8 另加五个向物理极限收敛的可重复节点（带 approach，见本节末），太阳翼与散热板改用比树走得更远的锚点（LISA-T 演示值、碳-碳热管推算值）。
// ============================================================================

/** 表里没锁定的节点给某个效果键的倍数连乘。 */
function unlockedMulProduct(nodes: readonly TechNodeDef[], key: TechEffectKey): number {
  let p = 1;
  for (const n of nodes) if (!n.locked) for (const e of n.effects) if (e.key === key && e.mul !== undefined) p *= e.mul;
  return p;
}

/** 每级乘 mul（< 1）、其余节点的连乘是 others 时，总倍数不低于 floor 的最高等级（逐级乘，与 sim/tech 重算缓存的乘法一致）。 */
function levelsAboveFloor(floor: number, others: number, mul: number): number {
  if (!(mul > 0 && mul < 1)) return 0;
  let n = 0;
  for (let x = others * mul; x >= floor; x *= mul) n++;
  return n;
}

// 发射降本迭代的上限（设计 8.4：flightCost 不低于 推进剂成本下限 / 当前成本）。每次飞行的成本 = 飞船造价 V / 复用次数 + 翻修 + 推进剂
// + 发射台固定成本的摊销（launch.currentCostPerKg）。最便宜的情形是复用到设计上限 STARSHIP_MAX_FLIGHTS 次、固定成本摊到 0：
// V/100 + 1% V + 推进剂 = 0.9 + 0.9 + 1.6 = 3.4 百万美元，其中推进剂（START 推进剂成本下限 8 美元/kg × 200 吨）占 1.6 / 3.4 ≈ 0.47。
// 总的 flightCost 倍数不低于这个数，任何状态下每次飞行都不比推进剂便宜（与运力无关：两边都按每次飞行算）。
const STARSHIP_V = START.spacex.starshipVehicleCost.value;
const PROPELLANT_PER_FLIGHT = E.launchCostPropellantFloor.value * START.spacex.starshipPayloadTarget.value;
const FLIGHT_COST_FLOOR_MUL = PROPELLANT_PER_FLIGHT / (STARSHIP_V / STARSHIP_MAX_FLIGHTS + E.launchRefurbishFraction.value * STARSHIP_V + PROPELLANT_PER_FLIGHT);
const launchIterMax = levelsAboveFloor(FLIGHT_COST_FLOOR_MUL, unlockedMulProduct(TABLE, 'flightCost'), TECH_REPEAT_FLIGHT_COST_MUL);

const REPEATABLE: readonly TechNodeDef[] = [
  {
    ...node('launchCostIteration', 'launch', '发射降本迭代',
      `可重复：每级入轨成本再降 ${Math.round((1 - TECH_REPEAT_FLIGHT_COST_MUL) * 100)}%，下一级工作量 ×${TECH_REPEAT_WORK_GROWTH}（设定值）。最多 ${launchIterMax} 级：再往下，每次飞行就比推进剂还便宜（START 推进剂成本下限 ${E.launchCostPropellantFloor.value} 美元/kg）。`,
      W.M, ['fullReuseCost'], 'C', 2, [{ key: 'flightCost', mul: TECH_REPEAT_FLIGHT_COST_MUL }]),
    repeatable: true, maxLevel: launchIterMax,
  },
];

// ============================================================================
// M4 修复 G8：每个子系统一个向物理极限收敛的可重复节点（研究空转 S14；设计 M5_DESIGN_B 4.2，调度方 QB-6、QB-7）。
// 前置是各分支在解锁阶段的最后一个普通节点；工作量都按 TECH_WORK_PY.M 起算，再乘 TECH_REPEAT_BASE_MULT_BY_PHASE[解锁阶段]
// （sim/tech.techNodeWork）。极限都来自 START（出处写在条目里），折成效果键上的总倍数的写法与上面的 FLIGHT_COST_FLOOR_MUL 同法：
// - 芯片能效 ≤ CMOS 上限 = H100 × chipEfficiencyCmosHeadroom（arXiv 2312.08595：FP16 约 2.9×10¹⁴ FLOP/J ≈ H100 的 207 倍，复核过）。
//   上限折成倍数要除以当天世界的能效读数（chips.flopsPerJ 的世界部分），所以 limitMul = null、由 chips.stepChips 每天给；不读世界线的 effMax。
// - 太阳翼比功率 ≤ solarArrayLisaTDemonstrated（378.5 W/kg）÷ AI1 太阳翼的比功率（下面按 orbital.ai1Breakdown 同一组 START 数推出，
//   tests 核对两边相等）。设计写的 250 W/kg（MegaFlex 预测）比树上已有的三个节点乘出来的约 294 W/kg 还低，用它这个节点就一点用都没有。
// - Optimus 单位成本 ≥ optimusMaterialFloorUsd（约 1,000 美元，推算）÷ 当天的 Wright 成本：limitMul = null，由 optimus.stepOptimus 每天给。
// - 散热板面密度 ≥ radiatorArealDensityCarbonCarbon（1.45 kg/m²）÷ 热管板基准 5 kg/m²（orbital.currentSatTech 的基准）。设计写的 2 kg/m²
//   正好是薄膜热管 × 超轻散热膜做完后的值，差距从阶段二一开始就是 0。
// - 月面倍增 ≥ selfReplicationTime（一年 = DAYS_PER_YEAR 天）÷ LUNAR_DOUBLING_DAYS（与 balance 的注释、tests/m4-lunar 的下限检查同一个锚点）。
// 不做的（设计 4.2）：Grok 软件、Starlink 容量、发射台周转、在轨计算载荷 W/kg；不给隐藏的复制周期 T 做可重复节点（QB-7）。
// ============================================================================

/** AI1 太阳翼的比功率，W/kg：与 orbital.ai1Breakdown 同一组 START 数、同一条式子（数据表不能反过来导入模拟层，tests 核对两边逐位相等）。 */
export function ai1PanelWPerKg(): number {
  const X = START.spacex;
  const massKg = X.ai1AvgComputePower.value / E.satelliteSpecificPowerStart.value;
  const busKg = massKg * SAT_BUS_MASS_SHARE;
  const radiatorKg = X.ai1RadiatorArea.value * E.radiatorArealDensityHeatPipe.value;
  const computeKg = X.ai1AvgComputePower.value / E.computePayloadSpecificPower.value;
  const rest = massKg - busKg;
  const panelKg = rest - radiatorKg - computeKg;
  return X.ai1SolarArrayPower.value / panelKg;
}

/** CMOS 能效上限，FLOP/J（START：H100 × chipEfficiencyCmosHeadroom）。 */
export const CMOS_FLOPS_PER_J_MAX = E.chipEfficiencyH100.value * E.chipEfficiencyCmosHeadroom.value;

function approachNodes(): TechNodeDef[] {
  const pct = (f: number): number => Math.round(f * 100);
  const g = TECH_REPEAT_WORK_GROWTH;
  const solarLimit = E.solarArrayLisaTDemonstrated.value;
  const radLimit = E.radiatorArealDensityCarbonCarbon.value;
  const lunarLimitDays = E.selfReplicationTime.value * DAYS_PER_YEAR;
  const optimusFloor = E.optimusMaterialFloorUsd.value;
  const rep = (base: TechNodeDef, approach: TechApproach): TechNodeDef => ({ ...base, repeatable: true, approach });
  return [
    rep(node('chipEfficiencyIteration', 'terafab', '芯片能效迭代',
      `可重复：每级把芯片能效离 CMOS 上限（H100 的 ${E.chipEfficiencyCmosHeadroom.value} 倍，约 ${CMOS_FLOPS_PER_J_MAX.toExponential(1)} FLOP/J，arXiv 2312.08595）的剩余差距（按量级算）缩小 ${pct(TECH_REPEAT_GAP_CLOSE)}%；世界的芯片越接近上限，这一项越小。下一级工作量 ×${g}（设定值）。`,
      W.M, ['volumeProduction'], 'C', 1),
    { key: 'chipEfficiency', mode: 'log', better: 'higher', limitMul: null, baseValue: null, gapClose: TECH_REPEAT_GAP_CLOSE,
      quantity: '芯片能效', unit: 'FLOP/J', limitValue: CMOS_FLOPS_PER_J_MAX, limitSource: `CMOS 上限：H100 的约 ${E.chipEfficiencyCmosHeadroom.value} 倍（arXiv 2312.08595）` }),
    rep(node('solarArrayIteration', 'energy', '太阳翼比功率迭代',
      `可重复：每级把太阳翼比功率离 ${solarLimit} W/kg（NASA LISA-T 小卫星阵列的演示值，含结构）的剩余差距（按量级算）缩小 ${pct(TECH_REPEAT_GAP_CLOSE_SOLAR)}%。下一级工作量 ×${g}（设定值）。`,
      W.M, ['rosaFlex'], 'C', 1),
    { key: 'satPanelWPerKg', mode: 'log', better: 'higher', limitMul: solarLimit / ai1PanelWPerKg(), baseValue: ai1PanelWPerKg(), gapClose: TECH_REPEAT_GAP_CLOSE_SOLAR,
      quantity: '太阳翼比功率', unit: 'W/kg', limitValue: solarLimit, limitSource: 'NASA LISA-T 阵列的演示值（2018）' }),
    rep(node('optimusCostIteration', 'optimus', 'Optimus 降本迭代',
      `可重复：每级把 Optimus 单位成本离材料与制造的下限（约 ${optimusFloor} 美元/台：整机约 60 kg × 每 kg 约 14–20 美元，推算）的剩余差距（按量级算）缩小 ${pct(TECH_REPEAT_GAP_CLOSE)}%；只作用在阶段二起超出开局产量要付的单位成本上。下一级工作量 ×${g}（设定值）。`,
      W.M, ['factoryDuty'], 'C', 1),
    { key: 'optimusUnitCost', mode: 'log', better: 'lower', limitMul: null, baseValue: null, gapClose: TECH_REPEAT_GAP_CLOSE,
      quantity: 'Optimus 单位成本', unit: '美元/台', limitValue: optimusFloor, limitSource: '整机质量 × 量产机械每 kg 的制造成本（推算）' }),
    rep(node('radiatorIteration', 'energy', '散热板减重迭代',
      `可重复：每级把散热板面密度离 ${radLimit} kg/m²（NASA 1998 年由碳-碳复合材料热管原型推算）的剩余差距缩小 ${pct(TECH_REPEAT_GAP_CLOSE)}%。下一级工作量 ×${g}（设定值）。`,
      W.M, ['filmRadiator'], 'C', 2),
    { key: 'satRadiatorKgPerM2', mode: 'linear', better: 'lower', limitMul: radLimit / E.radiatorArealDensityHeatPipe.value, baseValue: E.radiatorArealDensityHeatPipe.value, gapClose: TECH_REPEAT_GAP_CLOSE,
      quantity: '散热板面密度', unit: 'kg/m²', limitValue: radLimit, limitSource: 'NASA 碳-碳热管原型推算（1998）' }),
    rep(node('lunarDoublingIteration', 'optimus', '月面倍增迭代',
      `可重复：每级把月面产线自复制的倍增天数离 ${lunarLimitDays} 天（一年：NASA 1980 种子工厂的复制周期，也是光伏的能量回收期）的剩余差距缩小 ${pct(TECH_REPEAT_GAP_CLOSE_LUNAR)}%。下一级工作量 ×${g}（设定值）。`,
      W.M, ['lunarOps'], 'C', 3),
    { key: 'lunarDoubling', mode: 'linear', better: 'lower', limitMul: lunarLimitDays / LUNAR_DOUBLING_DAYS, baseValue: LUNAR_DOUBLING_DAYS, gapClose: TECH_REPEAT_GAP_CLOSE_LUNAR,
      quantity: '月面倍增', unit: '天', limitValue: lunarLimitDays, limitSource: 'NASA 1980 种子工厂复制周期一年' }),
  ];
}

export const TECH_NODES: readonly TechNodeDef[] = [...TABLE, ...REPEATABLE, ...approachNodes()];
