// data/tech.ts — 科技树的节点定义（PLAN「科技树与研究」）。只放类型和数据，不放逻辑；逻辑在 src/sim/tech.ts。
//
// 【归属】M3 实现包 C 填完整的节点表（九个分支各 6–10 个节点，阶段二为止的可研究，阶段三以后的先定义成锁定）。
// 地基只放类型、效果键与解锁标志的枚举，以及三个示例节点（一个普通研究节点、一个“由项目承载”的节点、一个锁定节点）。
//
// 【规则】
// - 节点 id 用小驼峰英文，全表唯一；prereqs 只能引用表里已有的 id，不能成环（tests 里由实现包 C 补校验）。
// - workPersonYears：工作量，人年（研究速度的单位是“有效人年/年”，见 sim/tech.ts）。由项目承载的节点填 0，不吃研究人力。
// - evidence：证据等级（PLAN「证据分级」）。D 级节点只在阶段四以后出现（phase ≥ 4）。
// - phase：最早可以研究的阶段。phase ≥ 3 的节点在 M3 一律 locked: true（M4 起按阶段解锁）。
// - effects：完成后生效的效果。mul 是乘到效果键上的倍数（同一键的多个节点连乘）；add 是加到加成键上的量（同一键累加）。
//   一个节点的效果数值是游戏性常数，就写在这张表里（PLAN 目录结构指定 data/tech.ts 放科技节点定义），不再到 balance.ts 重复。
// - unlocks：完成后置为 true 的解锁标志。
// - carrier：'research' = 花研究人力推进；{ project } = 由已有的长周期项目承载（例如飞船复飞、在轨加注、Terafab），
//   项目完工即节点完成，节点本身不吃研究人力。这样 M2 的项目不用改成研究节点，科技树里照样能看到它们。
//
// 效果键（倍数，默认 1）：别的模块只通过 sim/tech.ts 的 techEffect(s, key) 读。“越小越好”的键在注释里写明。
// 加成键（加法，默认 0）：只通过 techBonus(s, key) 读。解锁标志：只通过 techUnlocked(s, flag) 读。

import type { EvidenceTier } from './priors';
import type { ProjectTemplateId } from './balance';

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
 * - alignmentRiskRate  无人看管时对齐风险累积速度的倍数（越小越好）。oversight（实现包 D 读）
 * - safetyResearch     安全研究每周降低风险的速度的倍数。oversight（实现包 D 读）
 */
export const TECH_EFFECT_KEYS = [
  'padTurnaround', 'flightCost', 'launchFailure',
  'satPanelWPerKg', 'satRadiatorKgPerM2', 'satComputeWPerKg', 'satBusCost',
  'gridQueue', 'selfPowerRate', 'chipEfficiency', 'starlinkCapacity',
  'grokDiffusion', 'signalNoise', 'alignmentRiskRate', 'safetyResearch',
] as const;
export type TechEffectKey = (typeof TECH_EFFECT_KEYS)[number];

/**
 * 加成键（加法，默认 0）：
 * - oversightSlots  监督容量的加成，格（评测、可解释性、自动研究审计）。oversight.capacity（实现包 D 读）
 */
export const TECH_BONUS_KEYS = ['oversightSlots'] as const;
export type TechBonusKey = (typeof TECH_BONUS_KEYS)[number];

/**
 * 解锁标志（默认 false）：
 * - dispatcher     可以把业务域委托给 Grok（调度员）。oversight.handleOversightAction 的 setDelegation 校验
 * - autoResearch   可以委托“自动研究”这个业务域（选研究节点、研究跟着研发放大倍数走）。同上
 * - neuralinkL2    Neuralink 2 级（感知写入）：监督容量 +2 格、信号噪声减半。oversight.neuralinkLevel
 * - neuralinkL3    Neuralink 3 级（高带宽双向接口）：监督容量 ×10。阶段四以后（M3 锁定）
 * - neuralinkL4    Neuralink 4 级（全脑接口）：人机共生结局的前提。阶段四以后（M3 锁定）
 */
export const TECH_FLAGS = ['dispatcher', 'autoResearch', 'neuralinkL2', 'neuralinkL3', 'neuralinkL4'] as const;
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
  /** M3 里锁定（阶段三以后的节点）；锁定的节点看得见、不能研究。 */
  locked: boolean;
  carrier: TechCarrier;
  effects: readonly TechEffect[];
  unlocks: readonly TechFlag[];
}

/**
 * 节点表。地基只放三个示例，完整表由实现包 C 填（按 PLAN 表里九个分支的代表节点，由早到晚）。
 * 示例的数值是占位，实现包 C 可以改。
 */
export const TECH_NODES: readonly TechNodeDef[] = [
  {
    id: 'shipReflight', branch: 'launch', label: '飞船复飞',
    detail: '由“飞船复飞”项目承载：项目完工即节点完成。之后的发射节点以它为前置。',
    workPersonYears: 0, prereqs: [], evidence: 'A', phase: 1, locked: false,
    carrier: { kind: 'project', template: 'starshipReflight' }, effects: [], unlocks: [],
  },
  {
    id: 'grokDispatcher', branch: 'grok', label: '调度员',
    detail: '把发射排程、生产配置等日常业务交给 Grok 代管；每个委托的业务域占用监督容量。',
    workPersonYears: 400, prereqs: [], evidence: 'B', phase: 1, locked: false,
    carrier: { kind: 'research' }, effects: [], unlocks: ['dispatcher'],
  },
  {
    id: 'lunarMassDriver', branch: 'launch', label: '月面质量投射器',
    detail: '阶段三的节点（M4 解锁）：把月面物料送上轨道。',
    workPersonYears: 20000, prereqs: ['shipReflight'], evidence: 'C', phase: 3, locked: true,
    carrier: { kind: 'research' }, effects: [{ key: 'flightCost', mul: 0.5 }], unlocks: [],
  },
];
