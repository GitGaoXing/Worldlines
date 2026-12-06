// optimus.ts — Optimus：产线、按部署位置的存量、劳动供给、召回（M4 设计第 3.2、5.5 节）。
//
// 【所有权】切片 state.optimus。只有本文件改写它。M4 实现包 C 填。
// 读（C 包接上以后）：projects.completedToday（optimusLine 完工 → 新产线）、chips（takeChips 领机载芯片）、grok.G 与公开的 capTarget
//     （能力系数，不读隐藏的 G_ROB）、companies.targets / 本切片 targetPerYear（玩家目标）。
// 写：只写 state.optimus。月面那份（stock.lunar）由 lunar.ts 只读镜像到 lunar.optimusOnMoon。
// 随机流：'optimus'（召回判定；地基新增，暂未使用）。
//
// 【地基包的状态】切片、类型和接口都定了，stepOptimus 是空操作：
// - 现在真正推进 Optimus 产量和存量的仍是 companies.stepCompanies（companies.optimus.perYear / stock，目标在 companies.targets.optimusPerYear），
//   界面、默认策略和薪酬档都读那里，阶段一逐位不变。
// - 本切片新开局时按 START 给初值，之后不动；从第 4 版存档迁移过来的按存档里的 companies.optimus 补（src/save/codec.ts 的 4 → 5 迁移）。
// - 阶段二门槛（phases.phaseComplete）读的是本切片的 perYear，所以在 C 包接手之前它停在初值，阶段二不会因为 Optimus 达标。
// - 把 Optimus 从 companies 搬到这里（删掉 companies 里的产量推进、改 setUnitTarget('optimus') 的去向）要动 companies.ts、actions.ts、
//   selectors.ts，不在 C 包的文件范围里，由调度方安排。
//
// 【C 包要实现的】（tick 顺序 4b：chips 之后、ground 之前——工厂 Optimus 当天就提高产能；劳动供给给 10 economy 用）
// - 每条产线独立爬坡（UNIT_RAMP_FACTOR_PER_YEAR），perYear = Σ 产线有效产能 ×（召回停产因子）。
// - 存量四处之和 = cumBuilt − cumRetired（不变量 I-5，见 checkOptimusInvariants）。
// - unitCostUsd：Wright 律，首台 OPTIMUS_FIRST_UNIT_COST_USD。
// - labourPersonYearsPerYear = stock.factory × 单台人力 × 能力系数。
// - 召回：chance(rng, 'optimus', p) → 'optimusRecall' 决策（resolveOptimusDecision）。
// - pressure：demand = 目标 + 体力市场需求；supply = perYear。

import { OPTIMUS_FIRST_UNIT_COST_USD } from '../data/balance';
import { START } from '../data/start2027';
import { makePressure, type Pressure } from './ids';
import type { ActionResult, OptimusAction } from './actions';
import type { Decision } from './events';
import type { GameState, InitContext } from './state';

/** 一条 Optimus 产线。 */
export interface OptimusLine {
  id: string;
  /** 满产产能，台/年。 */
  capacityPerYear: number;
  /** 投产的游戏日。 */
  onlineDay: number;
  /** 当前良率 / 爬坡系数，0–1。 */
  yieldFactor: number;
}

export interface OptimusState {
  lines: OptimusLine[];
  /** 当前实际年产，台/年。 */
  perYear: number;
  /** 玩家的年产目标，台/年；null = 维持。 */
  targetPerYear: number | null;
  /** 按部署位置的存量，台：自家工厂、对外（体力市场）、月面、闲置。四处之和 = cumBuilt − cumRetired。 */
  stock: { factory: number; external: number; lunar: number; idle: number };
  /** 2027 年以来累计造出、退役的台数。 */
  cumBuilt: number;
  cumRetired: number;
  /** 当前单位成本，美元/台。 */
  unitCostUsd: number;
  /** 工厂里的 Optimus 提供的劳动，人年/年。 */
  labourPersonYearsPerYear: number;
  /** 召回事件：是否停产整改、到哪天、严重度（0–1）。 */
  recall: { active: boolean; untilDay: number; severity: number };
  /** 产能压力（台/年）。 */
  pressure: Pressure;
}

/** 新开局的初值：只读 START 和 balance，不读世界线参数（M3 的教训：initX 不许读 ctx.params）。 */
export function initOptimus(_ctx: InitContext): OptimusState {
  const perYear = START.tesla.optimusProduction.value;
  return {
    lines: [{ id: 'ol0', capacityPerYear: perYear, onlineDay: 0, yieldFactor: 1 }],
    perYear,
    targetPerYear: null,
    stock: { factory: 0, external: 0, lunar: 0, idle: 0 },
    cumBuilt: 0,
    cumRetired: 0,
    unitCostUsd: OPTIMUS_FIRST_UNIT_COST_USD,
    labourPersonYearsPerYear: 0,
    recall: { active: false, untilDay: -1, severity: 0 },
    pressure: makePressure(),
  };
}

/** 存量合计，台。 */
export function optimusStockTotal(o: OptimusState): number {
  return o.stock.factory + o.stock.external + o.stock.lunar + o.stock.idle;
}

/** 每日 Optimus（tick 顺序 4b）。地基包：空操作（C 包实现）。 */
export function stepOptimus(_s: GameState): void {
  // 桩：见文件头。
}

/** Optimus 的行动（setOptimusDeployment）。地基包：还没有实现。 */
export function handleOptimusAction(_s: GameState, a: OptimusAction): ActionResult {
  switch (a.type) {
    case 'setOptimusDeployment':
      return { ok: false, code: 'unsupported', message: 'Optimus 的部署分配还没有开放' };
  }
}

/** 'optimusRecall' 决策。地基包：桩（这种决策还不会出现），接受任何选项、不做事。 */
export function resolveOptimusDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}

/**
 * 不变量钩子（invariants.checkInvariants 每天调用）：返回第一处问题的说明，没有问题返回 null。
 * 地基包：空。C 包补 I-5（存量四处之和 = cumBuilt − cumRetired；stock.lunar = lunar.optimusOnMoon）、各量非负，
 * 以及 I-6 的 perYear 单步增长上限。
 */
export function checkOptimusInvariants(_s: GameState): string | null {
  return null;
}
