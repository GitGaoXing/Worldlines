// optimus.ts — Optimus：产线、按部署位置的存量、劳动供给、召回（M4 设计第 3.2、5.5 节；M4 实现包 C）。
//
// 【所有权】切片 state.optimus。只有本文件改写它。M4-C 起 Optimus 的产量、存量、目标只在这里推进（companies 里不再有 Optimus）。
// 读：projects（completedToday：optimusLine 完工 → 新产线；在建项目的日费用 → 人手需求；hiringBoost）、chips（阶段二起领机载芯片）、
//     grok.G（能力系数：只用玩家自己的 G 和参考世界线的公开门槛，不读隐藏的 G_ROB / G_AGI，见设计第 9 节）、lunar.base.built
//     （月面部署的前提，lunar.ts 维护）、launch.costPerKg / cislunarMultiplier（运上月面的运费）、tech（optimusLineCap、optimusLabor、
//     optimusRecallRate，阶段二起才认）。
// 写：只写 state.optimus。花钱只通过 economy.trySpend：开局产线 ol0 扩产的资本开支（Tesla，'projects'）、阶段二起多造的单位成本（Tesla，'opex'：
//     经营成本，不和在建项目抢资本额度，R-23），
//     运上月面的运费（SpaceX，'projects'）；芯片只通过 chips.takeChips('ground')（芯片断档的缓冲另走 chips.borrowChips('ground')，M5 OPX）；
//     信誉只通过 projects.adjustCredibility；
//     决策只通过 events.openDecision（'optimusRecall'）；日志只通过 events.logEvent（kind 'company'）。
//     月面那份（stock.lunar）由 lunar.ts 只读镜像到 lunar.optimusOnMoon（lunar.ts 管；镜像相等的不变量也在那边）。
// 随机流：'optimus'（召回：阶段二起每天判定一次，出事时再抽严重度）。阶段一一个数也不抽。
//
// 【阶段一与 M3 逐位相同】
// - 开局产线 ol0：满产产能 = OPTIMUS_CAPACITY_PER_YEAR（M3 的产能上限），当前年产 = START 的 2 万台/年，产能没付过钱（prepaid = false）。
//   ol0 的爬坡与 M3 的 companies 同一个函数（companies.expand：rampOneDay + 按付到的钱比例扩产，资本开支 Tesla 'projects'）。
// - 累计产量 cumBuilt 与 M3 的 companies.optimus.stock 同一条式子（每天加 perYear / 364）。
// - 取值时点：Optimus 从 tick 第 2 步（companies）挪到第 4b 步。第 2–4 步里读 Optimus 的只有薪酬档（companies.compOperationalGoalsMet
//   读累计产量，门槛 100 万台）：没设目标时年产停在 2 万台，阶段一到不了门槛，读昨天还是今天的值都一样；默认策略不设 Optimus 目标，
//   自动玩家逐字节不变。玩家在阶段一设了目标时有两处细小差别：薪酬档晚一天看到当天的产量；扩产的钱排在项目（3）、芯片（4）之后付，
//   Tesla 当天现金见底时谁先拿到钱会变。
// - 阶段一不收单位成本、不领芯片、不召回、人手压力不算（labourFactor 恒为 1），部署的再分配在默认份额下是恒等变换。
//
// 【产线与产量】（每天）
// - 每条线独立爬坡：玩家目标 T（台/年；null = 维持现产量）按产线顺序分配，第 i 条的目标 = max(0, T − 前面各线当天的年产)，
//   满产产能 = capacityPerYear × techEffect('optimusLineCap')（阶段二起；阶段一不乘）。没付过产能钱的线（ol0）按 companies.expand 扩产，
//   项目建成的线（optimusLine，产能钱在项目里付过了）只按 rampOneDay 爬、不再收资本开支。新线投产时从满产 × OPTIMUS_LINE_START_SHARE 起步。
// - 停产整改（召回）期间：产线冻结、不爬坡，当天年产 0。
// - 阶段二起，超出开局产量（START 2 万台/年，起点成本里已经有它）的部分每台要付单位成本（Wright 律）和 OPTIMUS_CHIP_W_PER_UNIT 的地面芯片；
//   芯片或钱不够时只造得起的那部分（先看芯片够几成，再按这几成去要钱）。perYear = 当天实际年产。
// - 芯片断档的缓冲（M5 OPX，R-23）：地面芯片不够、年产会跌到前一天实际年产 × OPTIMUS_CHIP_SHORTFALL_KEEP 以下时，差的芯片向别处借
//   （份额为 0 时的公共库存、在轨的预留；chips.borrowChips），借到为止，借来的照样付单位成本。前一天的年产已含借来的部分，所以
//   一次断供按天几何摊开（地面份额一次从 25% 调到 10%、外购暂停而 Terafab 接不上，都不再让年产一天砍掉一大截）；没跌到那条线时
//   一瓦不借，与修前逐位相同（默认策略的 Optimus 年产从不下降，不受影响）。在轨的预留也空了时照旧只造得起的那部分。
// - 单位成本 unitCostUsd = wrightCost(首台成本, (参照 + cumBuilt) / 参照, 学习率)（参照 = OPTIMUS_WRIGHT_REF_UNITS，开局时正好是首台成本）
//   × Optimus 降本迭代那一项（M4 修复 G8：tech.optimusCostRepeatMul，下限 = START 的材料与制造下限 ÷ 当天的 Wright 成本；0 级时为 1）。
//
// 【存量与部署】deployment 是四处的目标份额（setOptimusDeployment，之和为 1；默认全在自家工厂）。每天：新造的先进地面，
// 按年龄环退役（ROBOT_LIFETIME = 10 年：第 Y 年里，Y − 10 年造的那批按天均匀退役，各处按比例扣），再把月面补到 总量 × 月面份额
// （只在 lunar.base.built 时；每台运费 = OPTIMUS_MASS_KG × 入轨成本 × 地月架次倍数，SpaceX 付，钱不够只运付得起的；机器人质量
// 不占地月货运运力——自行决定的近似；月面的不运回来），最后地面的总数按工厂 / 对外 / 闲置的份额重新分。
// 四处之和 = cumBuilt − cumRetired（不变量 I-5，checkOptimusInvariants）。
//
// 【劳动】labourPersonYearsPerYear = 工厂存量 × OPTIMUS_PERSON_YEARS_PER_UNIT × techEffect('optimusLabor')（阶段二起才乘）× 能力系数。
//   能力系数 = clamp((grok.G − 参考世界线的结构化体力门槛) / OPTIMUS_CAPABILITY_RAMP_OOM + 1, OPTIMUS_CAPABILITY_FLOOR, 1)。
//   门槛取先验中位参数上的 G_ROB − ROB_STRUCT_OFFSET（markets 校准时一起算，公开、与世界线无关）：世界层体力类的 capTarget
//   被机器人覆盖率夹住（开局两端都是 PHYS_COVER_FLOOR），读不出能力门槛，所以设计说的“公开 capTarget”在这里换成参考世界线。
// - 人手压力 labour（人年/年，阶段二起才算；阶段一停在 0/0）：需求 = 在建项目的年化计划花费 × PROJECT_LABOUR_PERSON_YEARS_PER_USD；
//   供给 = LABOUR_HUMAN_PERSON_YEARS_PER_YEAR × (1 + projects.hiringBoost) + 工厂 Optimus。
//   labourFactor(s) = clamp(供给 / 需求, LABOUR_MIN_FACTOR, 1)，projects.stepProjects 的推进速度乘它（阶段一恒为 1）。
//   需求、供给的式子（labourDemandPersonYears、labourSupplyPersonYears、labourOfDailyUsd）也给立项的人手上限用
//   （projects.projectLabourLoad，M4 修复 G2 / R-35），两边不各算各的。
//
// 【召回】阶段二起、没有进行中的召回时，每天以 OPTIMUS_RECALL_P_PER_DOUBLING × log2(今天的累计 / 昨天的累计) × techEffect('optimusRecallRate')
//   的概率出事（扩产越快越容易出事），严重度在 [OPTIMUS_RECALL_SEVERITY_MIN, 1] 里抽，开 'optimusRecall' 决策：
//   停产整改（全部产线停 OPTIMUS_RECALL_HALT_DAYS × 严重度 天）/ 带病发货（信誉 −OPTIMUS_RECALL_CREDIBILITY_LOSS × 严重度，
//   OPTIMUS_RECALL_SHIP_DAYS × 严重度 天之内非结构化体力市场的上限 × OPTIMUS_RECALL_SHIP_CAP_FACTOR，markets.ts 读 recallShipActive）。默认：停产整改。
//
// 【给默认策略（M4 二波包 I）和界面的查询】optimusCapacityPerYear（各线满产合计）、optimusLineCapPerYear、optimusChipNeedWPerYear
//   （当前产量下每年要的地面芯片）、optimusExtraCostPerYear（当前产量下每年的单位成本支出）、lunarShippingCostPerUnitUsd、
//   capabilityFactor、labourFactor、optimusStockTotal、optimusLineBlockedReason（能不能再立一条产线）。

import {
  DAYS_PER_YEAR, LABOUR_HUMAN_PERSON_YEARS_PER_YEAR, LABOUR_MIN_FACTOR, OPTIMUS_CAPABILITY_FLOOR, OPTIMUS_CAPABILITY_RAMP_OOM,
  OPTIMUS_CAPACITY_PER_YEAR, OPTIMUS_CAPEX_PER_UNIT_YEAR, OPTIMUS_CHIP_SHORTFALL_KEEP, OPTIMUS_CHIP_W_PER_UNIT, OPTIMUS_FIRST_UNIT_COST_USD, OPTIMUS_LEARNING_RATE,
  OPTIMUS_LINE_START_SHARE, OPTIMUS_MASS_KG, OPTIMUS_MAX_DAILY_DROP_KEEP, OPTIMUS_MAX_LINES, OPTIMUS_PERSON_YEARS_PER_UNIT, OPTIMUS_RECALL_CREDIBILITY_LOSS,
  OPTIMUS_RECALL_HALT_DAYS, OPTIMUS_RECALL_P_PER_DOUBLING, OPTIMUS_RECALL_SEVERITY_MIN, OPTIMUS_RECALL_SHIP_CAP_FACTOR, OPTIMUS_RECALL_SHIP_DAYS,
  OPTIMUS_SHORTFALL_CHIP_EMPTY_SHARE, OPTIMUS_SHORTFALL_TOLERANCE, OPTIMUS_WRIGHT_REF_UNITS, PROJECT_LABOUR_PERSON_YEARS_PER_USD,
} from '../data/balance';
import { ROBOT_LIFETIME } from '../data/priors';
import { START } from '../data/start2027';
import { availableChipsW, borrowableChipsW, borrowChips, takeChips } from './chips';
import { expand, rampOneDay } from './companies';
import { trySpend } from './economy';
import { logEvent, openDecision } from './events';
import { makePressure, type Pressure } from './ids';
import { marketCalibration } from './markets';
import { wrightCost } from './physics';
import { adjustCredibility, hiringBoost, projectDailyCostUsd } from './projects';
import { chance, uniform } from './random';
import { optimusCostRepeatMul, techEffect } from './tech';
import type { ActionResult, OptimusAction } from './actions';
import type { Project } from './projects';
import type { Decision, DecisionDraft } from './events';
import type { GameState, InitContext } from './state';

/** 开局产线的 id（M3 的那条线；迁移存档与新开局都用它）。 */
export const START_LINE_ID = 'ol0';

/** 一条 Optimus 产线。 */
export interface OptimusLine {
  id: string;
  /** 满产产能（科技倍数之前），台/年。 */
  capacityPerYear: number;
  /** 投产的游戏日（ol0 为 0）。 */
  onlineDay: number;
  /** 这条线当前的年产（爬坡到哪了），台/年；停产整改时冻结。 */
  perYear: number;
  /** 产能钱是否已经付过：项目建成的线为 true（爬坡不再收资本开支）；开局的 ol0 为 false（照 M3 按扩产付资本开支）。 */
  prepaid: boolean;
}

/** 四处部署（存量，台；或目标份额，0–1）。 */
export interface OptimusPlaces {
  factory: number;
  external: number;
  lunar: number;
  idle: number;
}

/** 召回：none = 没有；halt = 停产整改中；ship = 带病发货中（非结构化体力市场的上限打折）。 */
export type RecallMode = 'none' | 'halt' | 'ship';

export interface OptimusState {
  lines: OptimusLine[];
  /** 当天实际年产，台/年（阶段二门槛读它）。 */
  perYear: number;
  /** 玩家的年产目标，台/年；null = 维持现产量（setUnitTarget('optimus')）。 */
  targetPerYear: number | null;
  /** 部署的目标份额（setOptimusDeployment），四项之和为 1。 */
  deployment: OptimusPlaces;
  /** 按部署位置的存量，台：自家工厂、对外（体力市场）、月面、闲置。四处之和 = cumBuilt − cumRetired。 */
  stock: OptimusPlaces;
  /** 2027 年以来累计造出、退役的台数（薪酬档的“交付机器人”读 cumBuilt）。 */
  cumBuilt: number;
  cumRetired: number;
  /** 年龄环：第 y 个游戏年造的台数记在 [y mod 环长]（环长 = ROBOT_LIFETIME 年）；那一格 10 年后整年按天退役。 */
  builtByYear: number[];
  /** 今年每天退役的台数（年初从年龄环里取出 10 年前那一批 / 364）。 */
  retirePerDay: number;
  /** 当前单位成本，美元/台（Wright 律）。 */
  unitCostUsd: number;
  /** 工厂里的 Optimus 提供的劳动，人年/年。 */
  labourPersonYearsPerYear: number;
  /** 人手压力（人年/年）：需求 = 在建项目要的人手，供给 = 人类 + 工厂 Optimus。阶段二起才算，阶段一为 0/0。 */
  labour: Pressure;
  /** 召回：是否进行中、到哪天结束、严重度（0–1；出事时抽好，决策回答时用）、哪种处理。 */
  recall: { active: boolean; untilDay: number; severity: number; mode: RecallMode };
  /** 产能压力（台/年）：需求 = 目标（没设时为当前年产），供给 = 当天实际年产。 */
  pressure: Pressure;
}

/** 年龄环的长度，年（= 机器人寿命）。 */
const RING_YEARS = Math.max(1, Math.round(ROBOT_LIFETIME));

/** 开局年产，台/年：START 的 2 万台。阶段二起只有超出它的部分收单位成本和芯片（它已经含在 Tesla 的起点成本里）。 */
function baseProductionPerYear(): number {
  return START.tesla.optimusProduction.value;
}

/** 新开局的初值：只读 START 和 balance，不读世界线参数（M3 的教训：initX 不许读 ctx.params）。 */
export function initOptimus(_ctx: InitContext): OptimusState {
  const perYear = baseProductionPerYear();
  const builtByYear: number[] = [];
  for (let i = 0; i < RING_YEARS; i++) builtByYear.push(0);
  return {
    lines: [{ id: START_LINE_ID, capacityPerYear: OPTIMUS_CAPACITY_PER_YEAR, onlineDay: 0, perYear, prepaid: false }],
    perYear,
    targetPerYear: null,
    deployment: { factory: 1, external: 0, lunar: 0, idle: 0 },
    stock: { factory: 0, external: 0, lunar: 0, idle: 0 },
    cumBuilt: 0,
    cumRetired: 0,
    builtByYear,
    retirePerDay: 0,
    unitCostUsd: OPTIMUS_FIRST_UNIT_COST_USD,
    labourPersonYearsPerYear: 0,
    labour: makePressure(),
    recall: { active: false, untilDay: -1, severity: 0, mode: 'none' },
    pressure: makePressure(),
  };
}

/**
 * 把 units 台（2027 年以来到第 day 天累计造的，按匀速生产处理）摊进年龄环（存档迁移用；不是热路径）。
 * 超过一个环长的老机器人与新的挤在同一格（近似，第 4 版存档都在开局几年里）。
 */
export function seedBuiltByYear(day: number, units: number): number[] {
  const ring: number[] = [];
  for (let i = 0; i < RING_YEARS; i++) ring.push(0);
  if (!(units > 0)) return ring;
  if (!(day > 0)) { ring[0] = units; return ring; }
  const yNow = Math.floor(day / DAYS_PER_YEAR);
  for (let y = 0; y <= yNow; y++) {
    const days = y < yNow ? DAYS_PER_YEAR : day - yNow * DAYS_PER_YEAR;
    if (days > 0) ring[y % RING_YEARS] += (units * days) / day;
  }
  return ring;
}

// ============================================================================
// 纯查询
// ============================================================================

/** 累计造了 cumBuilt 台时的单位成本，美元/台（Wright 律，见文件头；stepOptimus 与存档迁移共用）。 */
export function optimusUnitCostUsd(cumBuilt: number): number {
  return wrightCost(OPTIMUS_FIRST_UNIT_COST_USD, (OPTIMUS_WRIGHT_REF_UNITS + cumBuilt) / OPTIMUS_WRIGHT_REF_UNITS, OPTIMUS_LEARNING_RATE);
}

/** 存量合计，台。 */
export function optimusStockTotal(o: OptimusState): number {
  return o.stock.factory + o.stock.external + o.stock.lunar + o.stock.idle;
}

/** 单条产线的满产产能，台/年：capacityPerYear × techEffect('optimusLineCap')（阶段二起；阶段一不乘）。 */
export function optimusLineCapPerYear(s: GameState, line: OptimusLine): number {
  return s.phase.current >= 2 ? line.capacityPerYear * techEffect(s, 'optimusLineCap') : line.capacityPerYear;
}

/** 各产线满产产能合计，台/年。 */
export function optimusCapacityPerYear(s: GameState): number {
  let c = 0;
  for (const l of s.optimus.lines) c += optimusLineCapPerYear(s, l);
  return c;
}

/** 年产为 perYear 时超出开局产量、要付单位成本和芯片的部分，台/年（阶段一为 0）。 */
function extraPerYear(s: GameState, perYear: number): number {
  if (s.phase.current < 2) return 0;
  const x = perYear - baseProductionPerYear();
  return x > 0 ? x : 0;
}

/** 年产为 perYear（默认当前）时每年要的地面芯片，W/年（阶段二起；默认策略分芯片时用）。 */
export function optimusChipNeedWPerYear(s: GameState, perYear: number = s.optimus.perYear): number {
  return extraPerYear(s, perYear) * OPTIMUS_CHIP_W_PER_UNIT;
}

/** 年产为 perYear（默认当前）时每年的单位成本支出，美元/年（按当前单位成本；阶段二起）。 */
export function optimusExtraCostPerYear(s: GameState, perYear: number = s.optimus.perYear): number {
  return extraPerYear(s, perYear) * s.optimus.unitCostUsd;
}

/** 运一台 Optimus 上月面的运费，美元：OPTIMUS_MASS_KG × 入轨成本 × 地月架次倍数（不占地月货运运力，近似）。 */
export function lunarShippingCostPerUnitUsd(s: GameState): number {
  return OPTIMUS_MASS_KG * s.launch.costPerKg * s.launch.cislunarMultiplier;
}

/**
 * 能力系数（0.25–1）：clamp((grok.G − 参考世界线的结构化体力门槛) / OPTIMUS_CAPABILITY_RAMP_OOM + 1, OPTIMUS_CAPABILITY_FLOOR, 1)。
 * 只用玩家自己的 G 和公开的参考门槛（见文件头），不读隐藏参数。
 */
export function capabilityFactor(s: GameState): number {
  const x = (s.grok.G - marketCalibration().refStructuredPhysG) / OPTIMUS_CAPABILITY_RAMP_OOM + 1;
  return x >= 1 ? 1 : x > OPTIMUS_CAPABILITY_FLOOR ? x : OPTIMUS_CAPABILITY_FLOOR;
}

/**
 * 人手系数（projects.stepProjects 的推进速度乘它）：阶段一恒为 1；阶段二起 clamp(供给 / 需求, LABOUR_MIN_FACTOR, 1)，
 * 读的是昨天 stepOptimus 算好的人手压力（projects 排在 optimus 前面）。
 */
export function labourFactor(s: GameState): number {
  if (s.phase.current < 2) return 1;
  const L = s.optimus.labour;
  if (!(L.demand > 0)) return 1;
  const r = L.supply / L.demand;
  return r >= 1 ? 1 : r > LABOUR_MIN_FACTOR ? r : LABOUR_MIN_FACTOR;
}

/** 带病发货中（非结构化体力市场的上限 × OPTIMUS_RECALL_SHIP_CAP_FACTOR；markets.ts 读）。 */
export function recallShipActive(s: GameState): boolean {
  const r = s.optimus.recall;
  return r.active && r.mode === 'ship';
}

/** 带病发货期间非结构化体力市场上限的倍数（没有时为 1）。 */
export function recallMarketCapFactor(s: GameState): number {
  return recallShipActive(s) ? OPTIMUS_RECALL_SHIP_CAP_FACTOR : 1;
}

/** 再立一条规模为 size（台/年）的 Optimus 产线的阻碍；可以立为 null（projects.handleProjectAction 的 optimusLine 分支调）。 */
export function optimusLineBlockedReason(s: GameState, size: number): string | null {
  if (size > OPTIMUS_CAPACITY_PER_YEAR) return `单条 Optimus 产线最多 ${fmtUnits(OPTIMUS_CAPACITY_PER_YEAR)} 台/年`;
  let n = s.optimus.lines.length;
  for (const p of s.projects.list) if (p.template === 'optimusLine' && p.status === 'active') n++;
  if (n >= OPTIMUS_MAX_LINES) return `Optimus 产线（含在建）最多 ${OPTIMUS_MAX_LINES} 条`;
  return null;
}

/** 台数 → 「12.3 万」「1.25 亿」。 */
function fmtUnits(n: number): string {
  if (n >= 1e8) return `${+(n / 1e8).toFixed(2)} 亿`;
  if (n >= 1e4) return `${+(n / 1e4).toFixed(1)} 万`;
  return `${Math.round(n)}`;
}

// ============================================================================
// 每日步进（内部）
// ============================================================================

/** 当天完工的 optimusLine 项目 → 新产线（读 projects.completedToday，不分配内存之外的东西）。 */
function addCompletedLines(s: GameState): void {
  const done = s.projects.completedToday;
  if (done.length === 0) return;
  const o = s.optimus, list = s.projects.list;
  for (let i = 0; i < done.length; i++) {
    for (let j = 0; j < list.length; j++) {
      const p = list[j];
      if (p.id !== done[i] || p.template !== 'optimusLine') continue;
      if (o.lines.length >= OPTIMUS_MAX_LINES) break; // 立项时已校验；防御
      const id = `ol${o.lines.length}`;
      const start = p.size * OPTIMUS_LINE_START_SHARE;
      o.lines.push({ id, capacityPerYear: p.size, onlineDay: s.day, perYear: start, prepaid: true });
      logEvent(s, 'company', `Optimus 产线 ${id} 投产：满产 ${fmtUnits(p.size)} 台/年，从 ${fmtUnits(start)} 台/年起步，朝年产目标爬坡`, 'good');
    }
  }
}

/** 各产线爬坡一天，返回各线年产之和（台/年）。见文件头。 */
function rampLines(s: GameState): number {
  const o = s.optimus;
  const T = o.targetPerYear;
  let sum = 0;
  for (let i = 0; i < o.lines.length; i++) {
    const L = o.lines[i];
    const cap = optimusLineCapPerYear(s, L);
    let goal: number | null = null;
    if (T !== null) { const rem = T - sum; goal = rem > 0 ? rem : 0; }
    L.perYear = L.prepaid ? rampOneDay(L.perYear, goal, cap) : expand(s, L.perYear, goal, cap, OPTIMUS_CAPEX_PER_UNIT_YEAR);
    sum += L.perYear;
  }
  return sum;
}

/**
 * 阶段二起超出开局产量的部分付单位成本和芯片（见文件头），返回当天实际年产（台/年）。
 * gross 是各产线能出的年产。先看芯片够几成，再按这几成去要钱；芯片按最后真正造的台数领。
 * 芯片断档的缓冲（M5 OPX）：地面芯片不够、年产会跌到前一天实际年产（s.optimus.perYear，这时还没改写）× OPTIMUS_CHIP_SHORTFALL_KEEP
 * 以下时，差的芯片向别处借（chips.borrowableChipsW / borrowChips），借到为止；借来的照样按台付单位成本。没跌到那条线时一瓦不借，
 * 与修前逐位相同。
 */
function payExtraProduction(s: GameState, gross: number): number {
  const extra = extraPerYear(s, gross);
  if (!(extra > 0)) return gross;
  const units = extra / DAYS_PER_YEAR;
  const wNeed = units * OPTIMUS_CHIP_W_PER_UNIT;
  const avail = availableChipsW(s.chips, 'ground');
  let chipFrac = avail >= wNeed ? 1 : avail > 0 ? avail / wNeed : 0;
  let borrowW = 0;
  if (chipFrac < 1) {
    borrowW = shortfallBorrowW(s, gross, extra, wNeed, chipFrac);
    if (borrowW > 0) { chipFrac += borrowW / wNeed; if (chipFrac > 1) chipFrac = 1; }
  }
  const cost = units * chipFrac * s.optimus.unitCostUsd;
  const paid = cost > 0 ? trySpend(s, 'tesla', cost, 'opex') : 0;
  const frac = cost > 0 ? chipFrac * (paid / cost) : 0;
  if (frac > 0) {
    const w = wNeed * frac;
    const got = takeChips(s, 'ground', w);
    if (borrowW > 0 && got < w) borrowChips(s, 'ground', w - got < borrowW ? w - got : borrowW);
  }
  return gross - extra + extra * frac;
}

/**
 * 芯片断档的缓冲（M5 OPX）：今天要借多少芯片（W）才能让年产不低于 min(前一天实际年产 × OPTIMUS_CHIP_SHORTFALL_KEEP, gross)，
 * 不超过能借到的（chips.borrowableChipsW）；不用借时为 0。chipFrac 是地面芯片（自己的预留 + 公共库存）够的比例。
 * 前一天的年产已经含借来的那部分，所以借的量按天几何递减：一次断供摊到约 1 / (1 − KEEP) 天，不会一天砍掉一大截（R-23）。
 */
function shortfallBorrowW(s: GameState, gross: number, extra: number, wNeed: number, chipFrac: number): number {
  const floor = s.optimus.perYear * OPTIMUS_CHIP_SHORTFALL_KEEP;
  const want = floor < gross ? floor : gross;
  const wantFrac = (want - (gross - extra)) / extra;
  if (!(wantFrac > chipFrac)) return 0;
  const needW = wNeed * (wantFrac - chipFrac);
  const can = borrowableChipsW(s.chips, 'ground');
  return needW < can ? needW : can > 0 ? can : 0;
}

/**
 * 当天年产低于各线合计的原因（界面用，只读）：召回停产整改 → 'recall'；否则按这一天领走芯片后地面芯片是否见底分：见底 → 'chips'，
 * 还有余量 → 'cash'（钱不够，只造得起一部分）；没有缺口为 null。阶段一不收单位成本与芯片，恒为 null。
 */
export function optimusShortfallReason(s: GameState): 'recall' | 'chips' | 'cash' | null {
  const o = s.optimus;
  let gross = 0;
  for (let i = 0; i < o.lines.length; i++) gross += o.lines[i].perYear;
  if (o.recall.active && o.recall.mode === 'halt') return gross > 0 ? 'recall' : null;
  if (s.phase.current < 2 || !(o.perYear < gross * OPTIMUS_SHORTFALL_TOLERANCE)) return null;
  const wNeed = (extraPerYear(s, gross) / DAYS_PER_YEAR) * OPTIMUS_CHIP_W_PER_UNIT;
  return availableChipsW(s.chips, 'ground') < wNeed * OPTIMUS_SHORTFALL_CHIP_EMPTY_SHARE ? 'chips' : 'cash';
}

/** 年龄环与退役（见文件头）：年初取出 10 年前那一批定今年每天的退役数；当天造的记进今年那一格；按比例从四处扣。 */
function ageAndRetire(s: GameState, built: number): void {
  const o = s.optimus;
  const year = Math.floor(s.day / DAYS_PER_YEAR);
  const idx = year % RING_YEARS;
  if (s.day > 0 && s.day % DAYS_PER_YEAR === 0) {
    o.retirePerDay = o.builtByYear[idx] / DAYS_PER_YEAR;
    o.builtByYear[idx] = 0;
  }
  if (built > 0) o.builtByYear[idx] += built;
  if (!(o.retirePerDay > 0)) return;
  const st = o.stock;
  const total = optimusStockTotal(o);
  if (!(total > 0)) return;
  const r = o.retirePerDay < total ? o.retirePerDay : total;
  const keep = 1 - r / total;
  st.factory *= keep; st.external *= keep; st.lunar *= keep; st.idle *= keep;
  o.cumRetired += r;
}

/**
 * 部署：月面补到 总量 × 月面份额（基地建成时；付运费，钱不够只运付得起的；月面的不运回），
 * 地面的总数按工厂 / 对外 / 闲置的份额重新分（闲置取差额，保证地面三处之和不漂）。默认份额（全在工厂）下是恒等变换。
 */
function redeploy(s: GameState): void {
  const o = s.optimus, st = o.stock, d = o.deployment;
  let earth = st.factory + st.external + st.idle;
  if (d.lunar > 0 && s.lunar.base.built) {
    const want = (earth + st.lunar) * d.lunar - st.lunar;
    if (want > 0 && earth > 0) {
      const n = want < earth ? want : earth;
      const cost = n * lunarShippingCostPerUnitUsd(s);
      const paid = cost > 0 ? trySpend(s, 'spacex', cost, 'projects') : 0;
      const shipped = cost > 0 ? n * (paid / cost) : n;
      if (shipped > 0) { st.lunar += shipped; earth -= shipped; }
    }
  }
  const se = d.factory + d.external + d.idle;
  if (se > 0) {
    st.factory = earth * (d.factory / se);
    st.external = earth * (d.external / se);
    const rest = earth - st.factory - st.external;
    st.idle = rest > 0 ? rest : 0;
  } else {
    st.factory = 0; st.external = 0; st.idle = earth;
  }
}

/**
 * 在建项目要的人手，人年/年 = Σ（在拨款的在建项目的计划日费用）× 364 × PROJECT_LABOUR_PERSON_YEARS_PER_USD。
 * 人手压力的需求（stepOptimus）与立项的人手上限（projects.projectLabourLoad，M4 修复 G2 / R-35）共用这一条，不各算各的。
 */
export function labourDemandPersonYears(list: readonly Project[]): number {
  let usdPerDay = 0;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.status === 'active' && p.funding > 0) usdPerDay += projectDailyCostUsd(p);
  }
  return labourOfDailyUsd(usdPerDay);
}

/** 每天花 usdPerDay 美元的项目要的人手，人年/年 = usdPerDay × 364 × PROJECT_LABOUR_PERSON_YEARS_PER_USD（上面的需求与立项时新项目自己的那份都用它）。 */
export function labourOfDailyUsd(usdPerDay: number): number {
  return usdPerDay * DAYS_PER_YEAR * PROJECT_LABOUR_PERSON_YEARS_PER_USD;
}

/**
 * 现有人手，人年/年 = 人类员工 × (1 + 招聘加成) + 工厂 Optimus 的劳动（读当前的 labourPersonYearsPerYear）。
 * 人手压力的供给（stepOptimus）与立项的人手上限共用。
 */
export function labourSupplyPersonYears(s: GameState): number {
  return LABOUR_HUMAN_PERSON_YEARS_PER_YEAR * (1 + hiringBoost(s)) + s.optimus.labourPersonYearsPerYear;
}

/** 召回的决策草稿（severity 是出事时抽的严重度）。 */
export function makeRecallDecision(s: GameState, severity: number = s.optimus.recall.severity): DecisionDraft {
  const sev = severity > 0 ? severity : OPTIMUS_RECALL_SEVERITY_MIN;
  const haltDays = recallDays(OPTIMUS_RECALL_HALT_DAYS, sev), shipDays = recallDays(OPTIMUS_RECALL_SHIP_DAYS, sev);
  const cred = OPTIMUS_RECALL_CREDIBILITY_LOSS * sev;
  const capPct = Math.round((1 - OPTIMUS_RECALL_SHIP_CAP_FACTOR) * 100);
  return {
    kind: 'optimusRecall',
    title: 'Optimus 召回：一批机器人有缺陷',
    body: `最近出厂的 Optimus 查出批量缺陷（严重度 ${Math.round(sev * 100)}%），现在年产 ${fmtUnits(s.optimus.perYear)} 台。`
      + '停线整改最稳妥，但要停产一段时间；照常发货能保住产量，代价是信誉和客户的信任。',
    options: [
      { id: 'halt', label: '停产整改', detail: `全部 Optimus 产线停 ${haltDays} 天：这段时间不出新机器人，产线也不爬坡；之后照常。` },
      { id: 'ship', label: '带病发货', detail: `产线照常：信誉 −${cred.toFixed(1)}，${shipDays} 天之内非结构化体力市场的客户压价，市场上限少 ${capPct}%。` },
    ],
    defaultOptionId: 'halt',
    ref: null,
  };
}

function recallDays(days: number, severity: number): number {
  const d = Math.round(days * severity);
  return d > 1 ? d : 1;
}

/**
 * 召回判定（阶段二起、没有进行中的召回时；见文件头）。prevCum 是今天开工前的累计产量。
 * 召回决策开出来以后要先回答时间才会走（tick.stepDayInPlace 有待决决策时不推进），所以第二天判定时不会还有没回答的召回决策。
 */
function maybeRecall(s: GameState, prevCum: number): void {
  const o = s.optimus;
  if (o.recall.active || !(prevCum > 0) || !(o.cumBuilt > prevCum)) return;
  const p = OPTIMUS_RECALL_P_PER_DOUBLING * Math.log2(o.cumBuilt / prevCum) * techEffect(s, 'optimusRecallRate');
  if (!chance(s.rng, 'optimus', p)) return;
  const sev = OPTIMUS_RECALL_SEVERITY_MIN + (1 - OPTIMUS_RECALL_SEVERITY_MIN) * uniform(s.rng, 'optimus');
  o.recall.severity = sev;
  logEvent(s, 'company', `Optimus 查出批量缺陷（严重度 ${Math.round(sev * 100)}%），要决定是否停产整改`, 'bad');
  openDecision(s, makeRecallDecision(s, sev));
}

// ============================================================================
// 每日步进、行动与决策
// ============================================================================

/** 每日 Optimus（tick 顺序 4b：chips 之后、ground 之前）。见文件头。 */
export function stepOptimus(s: GameState): void {
  const o = s.optimus;
  const p2 = s.phase.current >= 2;

  // ---- 新产线、召回到期
  if (p2) addCompletedLines(s);
  const rc = o.recall;
  if (rc.active && s.day >= rc.untilDay) {
    logEvent(s, 'company', rc.mode === 'halt' ? 'Optimus 停产整改结束，产线恢复' : 'Optimus 带病发货的影响过去了，客户恢复正常采购', 'info');
    rc.active = false; rc.mode = 'none'; rc.untilDay = -1; rc.severity = 0;
  }
  const halted = rc.active && rc.mode === 'halt';

  // ---- 产线爬坡与当天产量（停产整改时冻结、不出货）
  const gross = halted ? 0 : rampLines(s);
  const perYear = p2 ? payExtraProduction(s, gross) : gross;
  o.perYear = perYear;
  const built = perYear / DAYS_PER_YEAR;
  const prevCum = o.cumBuilt;
  o.cumBuilt += built;
  const wright = optimusUnitCostUsd(o.cumBuilt);
  o.unitCostUsd = wright * techEffect(s, 'optimusUnitCost') * optimusCostRepeatMul(s, wright);

  // ---- 存量：新造的进地面，退役，部署
  o.stock.factory += built;
  ageAndRetire(s, built);
  redeploy(s);

  // ---- 劳动与人手压力
  o.labourPersonYearsPerYear = o.stock.factory * OPTIMUS_PERSON_YEARS_PER_UNIT * (p2 ? techEffect(s, 'optimusLabor') : 1) * capabilityFactor(s);
  if (p2) {
    o.labour.demand = labourDemandPersonYears(s.projects.list);
    o.labour.supply = labourSupplyPersonYears(s);
  }
  o.pressure.demand = o.targetPerYear !== null ? o.targetPerYear : perYear;
  o.pressure.supply = perYear;

  // ---- 召回
  if (p2) maybeRecall(s, prevCum);
}

/** 设年产目标（setUnitTarget('optimus') 由 actions.ts 转到这里；数值的形状校验已做）。 */
export function setOptimusTarget(s: GameState, value: number): ActionResult {
  s.optimus.targetPerYear = value;
  return { ok: true };
}

/** Optimus 的行动：setOptimusDeployment（四处的目标份额；月面要基地建成）。 */
export function handleOptimusAction(s: GameState, a: OptimusAction): ActionResult {
  switch (a.type) {
    case 'setOptimusDeployment': {
      if (a.lunar > 0 && !s.lunar.base.built) return { ok: false, code: 'blocked', message: '月面基地还没建成，Optimus 上不了月面' };
      const d = s.optimus.deployment;
      d.factory = a.factory; d.external = a.external; d.lunar = a.lunar; d.idle = a.idle;
      return { ok: true };
    }
  }
}

/** 'optimusRecall' 决策：停产整改 / 带病发货（严重度取出事时抽的 recall.severity）。 */
export function resolveOptimusDecision(s: GameState, _d: Decision, optionId: string): ActionResult {
  const rc = s.optimus.recall;
  const sev = rc.severity > 0 ? rc.severity : OPTIMUS_RECALL_SEVERITY_MIN;
  switch (optionId) {
    case 'halt': {
      const days = recallDays(OPTIMUS_RECALL_HALT_DAYS, sev);
      rc.active = true; rc.mode = 'halt'; rc.untilDay = s.day + days; rc.severity = sev;
      logEvent(s, 'company', `Optimus 全部产线停产整改 ${days} 天`, 'info');
      return { ok: true };
    }
    case 'ship': {
      const days = recallDays(OPTIMUS_RECALL_SHIP_DAYS, sev);
      rc.active = true; rc.mode = 'ship'; rc.untilDay = s.day + days; rc.severity = sev;
      adjustCredibility(s, -OPTIMUS_RECALL_CREDIBILITY_LOSS * sev, 'Optimus 带病发货');
      logEvent(s, 'company', `Optimus 带病发货：${days} 天之内非结构化体力市场的客户压价`, 'bad');
      return { ok: true };
    }
    default:
      return { ok: false, code: 'invalid', message: '没有这个选项' };
  }
}

/** 相对容差（浮点累加误差），同 invariants.ts。 */
const REL_TOL = 1e-9;

/**
 * 不变量钩子（invariants.checkInvariants 每天调用）：返回第一处问题的说明，没有问题返回 null。
 * I-5：四处存量之和 = cumBuilt − cumRetired；各量非负有限；部署份额之和为 1；产线数有上限；召回严重度在 0–1。
 * stock.lunar = lunar.optimusOnMoon 的镜像相等由 M4 实现包 D 在 lunar 的钩子里查（镜像在 lunar.ts 里写）。
 */
export function checkOptimusInvariants(s: GameState): string | null {
  const o = s.optimus, st = o.stock;
  const bad = (x: number): boolean => !Number.isFinite(x) || x < 0;
  if (bad(st.factory) || bad(st.external) || bad(st.lunar) || bad(st.idle)) {
    return `存量：工厂 ${st.factory}、对外 ${st.external}、月面 ${st.lunar}、闲置 ${st.idle}`;
  }
  if (bad(o.cumBuilt) || bad(o.cumRetired)) return `累计造出 ${o.cumBuilt}、退役 ${o.cumRetired}`;
  const sum = optimusStockTotal(o), net = o.cumBuilt - o.cumRetired;
  if (Math.abs(sum - net) > REL_TOL * Math.max(1, o.cumBuilt)) return `四处存量之和 ${sum} ≠ 累计造出 ${o.cumBuilt} − 退役 ${o.cumRetired}`;
  if (bad(o.perYear)) return `年产 = ${o.perYear}`;
  if (bad(o.unitCostUsd) || bad(o.labourPersonYearsPerYear) || bad(o.retirePerDay)) return '单位成本、劳动供给或退役速度不是非负有限数';
  if (bad(o.labour.demand) || bad(o.labour.supply)) return `人手压力 ${o.labour.demand} / ${o.labour.supply}`;
  if (o.lines.length < 1 || o.lines.length > OPTIMUS_MAX_LINES) return `产线 ${o.lines.length} 条`;
  for (const l of o.lines) if (bad(l.perYear) || !(l.capacityPerYear > 0)) return `产线 ${l.id}：年产 ${l.perYear}、产能 ${l.capacityPerYear}`;
  if (o.builtByYear.length !== RING_YEARS) return `年龄环 ${o.builtByYear.length} 格`;
  for (const x of o.builtByYear) if (bad(x)) return `年龄环里有 ${x}`;
  const d = o.deployment;
  for (const v of [d.factory, d.external, d.lunar, d.idle]) if (!(v >= 0 && v <= 1)) return `部署份额 ${v}`;
  if (Math.abs(d.factory + d.external + d.lunar + d.idle - 1) > 1e-6) return '部署份额之和不是 1';
  if (!(o.recall.severity >= 0 && o.recall.severity <= 1)) return `召回严重度 = ${o.recall.severity}`;
  // R-23 防跌：非停产整改时年产一天不得跌掉一半以上（召回是有日志的事件，不算）。参照用 orbital.growth 的相邻两天记录（阶段 ≥ 2 才有）
  const ya = s.orbital.growth.prev, td = s.orbital.growth.cur;
  if (ya.day >= 0 && td.day === ya.day + 1 && !(o.recall.active && o.recall.mode === 'halt')
    && td.optimusPerYear < ya.optimusPerYear * OPTIMUS_MAX_DAILY_DROP_KEEP) {
    return `年产一天从 ${ya.optimusPerYear} 跌到 ${td.optimusPerYear} 台/年（没有停产整改）`;
  }
  return null;
}
