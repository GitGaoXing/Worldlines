// M4 实现包 C：Optimus（产线爬坡、Wright 成本、地面芯片、部署与月面运费、退役与 I-5、召回、劳动）、
// 体力市场（R-5 渠道、R-6 Robotaxi 只记一次、科技倍数与阶段门槛）、岗位交给 Grok（门槛、监督容量、人力成本、slip、收回）。
// 份额为 0、阶段一时与 M3 逐位相同的部分由 `npm run simulate -- 20 1 --check`（两条世界线）对照基线验证，这里只测机制。
import { describe, expect, it } from 'vitest';
import {
  ALIGNMENT_INCIDENT_RISK, DAYS_PER_YEAR, INCIDENT_REVOKE_RISK_DROP, JOBS_TO_GROK_MIN_COG_SHARE, JOBS_TO_GROK_SAVING_MAX,
  JOBS_TO_GROK_SLIP_GAIN, JOBS_TO_GROK_SLOTS_FULL, JOBS_TO_GROK_STAFF_OPEX_SHARE, LABOUR_HUMAN_PERSON_YEARS_PER_YEAR,
  LABOUR_MIN_FACTOR, OPTIMUS_CAPABILITY_FLOOR, OPTIMUS_CAPACITY_PER_YEAR, OPTIMUS_CAPEX_PER_UNIT_YEAR, OPTIMUS_CHIP_W_PER_UNIT,
  OPTIMUS_FIRST_UNIT_COST_USD, OPTIMUS_LEARNING_RATE, OPTIMUS_LINE_START_SHARE, OPTIMUS_MASS_KG, OPTIMUS_MAX_LINES,
  OPTIMUS_PERSON_YEARS_PER_UNIT, OPTIMUS_RECALL_CREDIBILITY_LOSS, OPTIMUS_RECALL_HALT_DAYS, OPTIMUS_RECALL_SEVERITY_MIN,
  OPTIMUS_RECALL_SHIP_CAP_FACTOR, OPTIMUS_RECALL_SHIP_DAYS, OPTIMUS_REVENUE_PER_UNIT_YEAR, OPTIMUS_WRIGHT_REF_UNITS,
  PROJECT_LABOUR_PERSON_YEARS_PER_USD, ROBOTAXI_REVENUE_PER_VEHICLE_YEAR, SLIP_FLOOR, UNIT_RAMP_FACTOR_PER_YEAR,
} from '../src/data/balance';
import { CATS, N_CATS, ROBOT_LIFETIME } from '../src/data/priors';
import { START } from '../src/data/start2027';
import { deserializeState, serializeState } from '../src/save/codec';
import { applyAction } from '../src/sim/actions';
import { companyFlowsPerYear, cybercabCapacityPerYear, makeCompanyFlows, robotaxiSalesPerYear, stepCompanies } from '../src/sim/companies';
import { stepCompute } from '../src/sim/compute';
import { staffAdjustedOpex } from '../src/sim/economy';
import { openDecision } from '../src/sim/events';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { marketCalibration, physicalSalesCapacity, physMarketOpen, playerCognitiveShare, stepMarkets } from '../src/sim/markets';
import {
  capabilityFactor, checkOptimusInvariants, labourFactor, lunarShippingCostPerUnitUsd, optimusStockTotal, optimusUnitCostUsd,
  recallMarketCapFactor, stepOptimus,
} from '../src/sim/optimus';
import {
  jobsToGrokAllowed, jobsToGrokBlockedReason, jobsToGrokSlipFactor, jobsToGrokSlots, makeAlignmentIncidentDecision, oversightUsage,
  staffCostFactor, stepOversight,
} from '../src/sim/oversight';
import { defaultPolicy } from '../src/sim/policy';
import { hiringBoost, projectDailyCostUsd, startProject, stepProjects } from '../src/sim/projects';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';

const json = (s: GameState): string => JSON.stringify(s);
const rel = (a: number, b: number): number => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);
/** 开局年产（起点成本里已含），台/年：阶段二起只有超出它的部分收单位成本和芯片。 */
const BASE = START.tesla.optimusProduction.value;

/** 开局并按默认选项答掉合并决策（不合并：Tesla、SpaceX 各用各的现金池；SpaceX 是受管资金池）。 */
function started(seed = 1, worldLine: 'reference' | 'sampled' = 'reference'): GameState {
  const s = createInitialState(seed, { worldLine });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 直接摆进阶段二（进入日 = 今天）。 */
function toPhase2(s: GameState): void {
  s.phase.current = 2;
  s.phase.enteredDay[2] = s.day;
}

/** 地面可用芯片正好 w 瓦（全部记成地面预留）。 */
function setGroundChips(s: GameState, w: number): void {
  s.chips.inventoryW = w;
  s.chips.reserved.ground = w;
  s.chips.reserved.orbital = 0;
}

/** 钱和地面芯片都给足（SpaceX 是受管资金池，另给共享额度）。 */
function plenty(s: GameState): void {
  s.finance.pools.tesla = 1e15;
  s.finance.pools.spacex = 1e15;
  s.finance.budget.shared = 1e15;
  setGroundChips(s, 1e13);
}

/** 只推进 Optimus 一天（tick 第 4b 步）再走到下一天：隔离 Optimus 自己的动态。 */
function optimusDay(s: GameState): void {
  stepOptimus(s);
  s.day++;
}

/** 摆一个存量（全在工厂，累计造出同数，I-5 照样成立）。 */
function seedStock(s: GameState, n: number): void {
  s.optimus.stock.factory = n;
  s.optimus.cumBuilt = n;
}

const cat = (s: GameState, key: string) => s.markets.cats.find((m) => m.key === key)!;
const catIndex = (key: string): number => CATS.findIndex((c) => c.key === key);

/**
 * 让玩家自己的 Grok 能做大部分认知类工作：认知四类的 c_j(G) 摆到 0.9，玩家追平前沿（不落后），加权可卖份额 = 0.9。
 * M4-M：门槛（playerCognitiveShare）读季度市场快照，所以摆的是快照。
 */
function capableGrok(s: GameState): void {
  for (let j = 0; j < N_CATS; j++) if (!CATS[j].phys) s.markets.snapshot.capTarget[j] = 0.9;
  s.grok.G = s.markets.snapshot.G;
}

describe('Optimus：产线与产量', () => {
  it('阶段二设年产目标 100 万台、钱和芯片给足：开局产线每年 ×3 爬坡，ln 50 / ln 3 ≈ 3.56 年到（误差一天以内），之后停在目标', () => {
    const s = started(1);
    toPhase2(s);
    plenty(s);
    s.tech.effects.optimusRecallRate = 0; // 只看爬坡：不出召回（召回的停产会把爬坡往后推，见下面整局的测试）
    expect(applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 1e6 }).ok).toBe(true);
    expect(s.optimus.targetPerYear).toBe(1e6);
    let reached = -1;
    for (let d = 0; d < 5 * DAYS_PER_YEAR && reached < 0; d++) {
      optimusDay(s);
      if (s.optimus.perYear >= 1e6) reached = d + 1;
    }
    const years = Math.log(1e6 / BASE) / Math.log(UNIT_RAMP_FACTOR_PER_YEAR);
    expect(years).toBeGreaterThan(3.5);
    expect(years).toBeLessThan(4);
    expect(Math.abs(reached - years * DAYS_PER_YEAR)).toBeLessThanOrEqual(1);
    expect(s.optimus.perYear).toBe(1e6);
    for (let d = 0; d < DAYS_PER_YEAR; d++) optimusDay(s);
    expect(s.optimus.perYear).toBe(1e6);
    expect(s.optimus.lines.map((l) => l.perYear)).toEqual([1e6]);
    expect(s.optimus.pressure).toEqual({ demand: 1e6, supply: 1e6 });
    expect(checkOptimusInvariants(s)).toBeNull();
  });

  it('阶段二起超出开局产量的部分：每台付 Wright 成本、领 500 W 地面芯片；芯片只够一半时只造一半；没芯片时只剩开局产量；阶段一都不收', () => {
    const units = (2e5 - BASE) / DAYS_PER_YEAR;  // 年产 20 万台时当天超出开局产量的台数
    const wNeed = units * OPTIMUS_CHIP_W_PER_UNIT;
    const make = (phase: 1 | 2, chipsW: number): GameState => {
      const s = started(2);
      if (phase === 2) toPhase2(s);
      s.finance.pools.tesla = 1e13;
      s.optimus.lines[0].perYear = 2e5; // 没设目标：维持现产量，产线不爬坡、不收扩产的钱
      s.optimus.perYear = 2e5;
      setGroundChips(s, chipsW);
      return s;
    };
    // 给足
    let s = make(2, wNeed * 10);
    let cash = s.finance.pools.tesla;
    const c0 = s.optimus.unitCostUsd;
    expect(c0).toBe(OPTIMUS_FIRST_UNIT_COST_USD);
    stepOptimus(s);
    expect(s.optimus.perYear).toBe(2e5);
    expect(rel(s.chips.inventoryW, wNeed * 9)).toBeLessThan(1e-12);
    expect(rel(cash - s.finance.pools.tesla, units * c0)).toBeLessThan(1e-9);
    expect(s.optimus.unitCostUsd).toBe(optimusUnitCostUsd(s.optimus.cumBuilt));
    expect(s.optimus.unitCostUsd).toBeLessThan(c0);
    // 芯片只够一半：先看芯片够几成，再按这几成去要钱
    s = make(2, wNeed / 2);
    cash = s.finance.pools.tesla;
    stepOptimus(s);
    expect(rel(s.optimus.perYear, BASE + (2e5 - BASE) / 2)).toBeLessThan(1e-12);
    expect(s.chips.inventoryW).toBeLessThan(wNeed * 1e-9);
    expect(rel(cash - s.finance.pools.tesla, units * 0.5 * c0)).toBeLessThan(1e-9);
    // 没有芯片：只剩开局产量，不花钱
    s = make(2, 0);
    cash = s.finance.pools.tesla;
    stepOptimus(s);
    expect(s.optimus.perYear).toBe(BASE);
    expect(s.finance.pools.tesla).toBe(cash);
    // 阶段一：不收单位成本、不领芯片（与 M3 相同）
    s = make(1, wNeed * 10);
    cash = s.finance.pools.tesla;
    stepOptimus(s);
    expect(s.optimus.perYear).toBe(2e5);
    expect(s.chips.inventoryW).toBe(wNeed * 10);
    expect(s.finance.pools.tesla).toBe(cash);
  });

  it('Wright 律：开局正好是首台成本；（参照 + 累计）每翻一倍单位成本乘 (1 − 学习率)；每天按累计产量更新', () => {
    expect(optimusUnitCostUsd(0)).toBe(OPTIMUS_FIRST_UNIT_COST_USD);
    for (const k of [1, 2, 5]) {
      const cum = OPTIMUS_WRIGHT_REF_UNITS * (2 ** k - 1);
      expect(rel(optimusUnitCostUsd(cum), OPTIMUS_FIRST_UNIT_COST_USD * (1 - OPTIMUS_LEARNING_RATE) ** k)).toBeLessThan(1e-12);
    }
    const s = started(3);
    toPhase2(s);
    plenty(s);
    applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 3e5 });
    for (let d = 0; d < 60; d++) optimusDay(s);
    expect(s.optimus.unitCostUsd).toBe(optimusUnitCostUsd(s.optimus.cumBuilt));
  });

  it('optimusLine 完工 → 新产线：从满产 × 2% 起步，产能钱在项目里付过了（爬坡不再收资本开支）；目标按产线顺序分配', () => {
    const s = started(4);
    toPhase2(s);
    plenty(s);
    s.tech.effects.optimusRecallRate = 0;
    expect(applyAction(s, { type: 'startProject', template: 'optimusLine', size: 5e5, powerSource: null }).ok).toBe(true);
    const p = s.projects.list[s.projects.list.length - 1];
    expect(p.template).toBe('optimusLine');
    expect(p.costUsd).toBe(5e5 * OPTIMUS_CAPEX_PER_UNIT_YEAR);
    expect(p.label).toContain('50 万 台/年');
    // 直接摆成今天完工
    p.status = 'done';
    p.doneDay = s.day;
    s.projects.completedToday.push(p.id);
    s.optimus.lines[0].perYear = OPTIMUS_CAPACITY_PER_YEAR; // 开局产线已满产：目标多出来的部分只能交给新线
    s.optimus.targetPerYear = OPTIMUS_CAPACITY_PER_YEAR + 5e5;
    const cash = s.finance.pools.tesla, c0 = s.optimus.unitCostUsd;
    stepOptimus(s);
    expect(s.optimus.lines.length).toBe(2);
    const l1 = s.optimus.lines[1];
    expect(l1).toMatchObject({ id: 'ol1', capacityPerYear: 5e5, onlineDay: s.day, prepaid: true });
    // 投产当天就朝目标爬了一天
    expect(rel(l1.perYear, 5e5 * OPTIMUS_LINE_START_SHARE * UNIT_RAMP_FACTOR_PER_YEAR ** (1 / DAYS_PER_YEAR))).toBeLessThan(1e-12);
    expect(s.optimus.lines[0].perYear).toBe(OPTIMUS_CAPACITY_PER_YEAR);
    // Tesla 只付了多造那部分的单位成本，没有扩产的资本开支
    const gross = OPTIMUS_CAPACITY_PER_YEAR + l1.perYear;
    expect(s.optimus.perYear).toBe(gross);
    expect(rel(cash - s.finance.pools.tesla, ((gross - BASE) / DAYS_PER_YEAR) * c0)).toBeLessThan(1e-9);
    expect(s.events.log.some((e) => e.text.includes('Optimus 产线 ol1 投产'))).toBe(true);
  });

  it('optimusLine 立项：阶段一不能立；单条超过 100 万台/年、产线（含在建）满 24 条时拒绝', () => {
    const s = started(5);
    const line = (size: number) => applyAction(s, { type: 'startProject', template: 'optimusLine', size, powerSource: null });
    const r1 = line(5e5);
    expect(r1).toMatchObject({ ok: false, code: 'blocked' });
    expect(r1.ok ? '' : r1.message).toContain('阶段二');
    toPhase2(s);
    s.finance.pools.tesla = 1e13;
    const r2 = line(OPTIMUS_CAPACITY_PER_YEAR * 2);
    expect(r2).toMatchObject({ ok: false, code: 'blocked' });
    expect(r2.ok ? '' : r2.message).toContain('100 万');
    while (s.optimus.lines.length < OPTIMUS_MAX_LINES - 2) {
      s.optimus.lines.push({ id: `ol${s.optimus.lines.length}`, capacityPerYear: 1e5, onlineDay: 0, perYear: 0, prepaid: true });
    }
    expect(line(1e5).ok).toBe(true); // 第 23 条（在建）
    expect(line(1e5).ok).toBe(true); // 第 24 条（在建）
    const r3 = line(1e5);
    expect(r3).toMatchObject({ ok: false, code: 'blocked' });
    expect(r3.ok ? '' : r3.message).toContain(`${OPTIMUS_MAX_LINES} 条`);
  });
});

describe('Optimus：存量、部署、退役（I-5）', () => {
  it('十一年：每天四处存量之和 = 累计造出 − 累计退役；第 10 年按天退役第 0 年造的那批；地面三处按份额分', () => {
    const s = started(6);
    toPhase2(s);
    plenty(s);
    s.tech.effects.optimusRecallRate = 0;
    applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 1e6 });
    expect(applyAction(s, { type: 'setOptimusDeployment', factory: 0.6, external: 0.3, lunar: 0, idle: 0.1 }).ok).toBe(true);
    expect(ROBOT_LIFETIME).toBe(10);
    let builtYear0 = 0;
    for (let d = 0; d < 11 * DAYS_PER_YEAR; d++) {
      const before = s.optimus.cumBuilt;
      optimusDay(s);
      if (d < DAYS_PER_YEAR) builtYear0 += s.optimus.cumBuilt - before;
      if (d === 10 * DAYS_PER_YEAR - 1) expect(s.optimus.cumRetired).toBe(0); // 前十年没有退役
      const why = checkOptimusInvariants(s);
      if (why !== null) throw new Error(`第 ${d} 天：${why}`);
    }
    expect(rel(s.optimus.cumRetired, builtYear0)).toBeLessThan(1e-9);
    const st = s.optimus.stock, earth = st.factory + st.external + st.idle;
    expect(rel(st.factory, earth * 0.6)).toBeLessThan(1e-12);
    expect(rel(st.external, earth * 0.3)).toBeLessThan(1e-12);
    expect(rel(st.idle, earth * 0.1)).toBeLessThan(1e-9);
    expect(st.lunar).toBe(0);
  });

  it('月面部署：基地没建成时拒绝；建成后月面补到 总量 × 份额，每台运费 = 63 kg × 入轨成本 × 地月架次倍数（SpaceX 付）；钱不够只运付得起的；月面的不运回', () => {
    const setup = (): GameState => {
      const s = started(7);
      toPhase2(s);
      seedStock(s, 1e5);
      return s;
    };
    const s = setup();
    const r = applyAction(s, { type: 'setOptimusDeployment', factory: 0.5, external: 0, lunar: 0.5, idle: 0 });
    expect(r).toMatchObject({ ok: false, code: 'blocked' });
    expect(s.optimus.deployment).toEqual({ factory: 1, external: 0, lunar: 0, idle: 0 });
    expect(applyAction(s, { type: 'setOptimusDeployment', factory: 0.5, external: 0.2, lunar: 0, idle: 0.2 })).toMatchObject({ ok: false, code: 'invalid' });

    s.lunar.base.built = true;
    expect(applyAction(s, { type: 'setOptimusDeployment', factory: 0.9, external: 0, lunar: 0.1, idle: 0 }).ok).toBe(true);
    s.finance.pools.spacex = 1e13;
    s.finance.budget.shared = 1e13;
    const perUnit = lunarShippingCostPerUnitUsd(s);
    expect(perUnit).toBe(OPTIMUS_MASS_KG * s.launch.costPerKg * s.launch.cislunarMultiplier);
    expect(perUnit).toBeGreaterThan(0);
    const cash = s.finance.pools.spacex;
    stepOptimus(s); // 没设目标：年产维持开局的 2 万台/年
    const total = optimusStockTotal(s.optimus);
    expect(rel(s.optimus.stock.lunar, total * 0.1)).toBeLessThan(1e-12);
    expect(rel(cash - s.finance.pools.spacex, s.optimus.stock.lunar * perUnit)).toBeLessThan(1e-9);
    expect(checkOptimusInvariants(s)).toBeNull();
    // 份额调回 0：月面的不运回
    expect(applyAction(s, { type: 'setOptimusDeployment', factory: 1, external: 0, lunar: 0, idle: 0 }).ok).toBe(true);
    const moon = s.optimus.stock.lunar;
    optimusDay(s);
    optimusDay(s);
    expect(s.optimus.stock.lunar).toBe(moon);
    expect(checkOptimusInvariants(s)).toBeNull();

    // SpaceX 只有一半运费：只运一半
    const t = setup();
    t.lunar.base.built = true;
    applyAction(t, { type: 'setOptimusDeployment', factory: 0.9, external: 0, lunar: 0.1, idle: 0 });
    const want = (1e5 + BASE / DAYS_PER_YEAR) * 0.1;
    t.finance.pools.spacex = (want * lunarShippingCostPerUnitUsd(t)) / 2;
    t.finance.budget.shared = 1e13;
    stepOptimus(t);
    expect(rel(t.optimus.stock.lunar, want / 2)).toBeLessThan(1e-9);
    expect(t.finance.pools.spacex).toBe(0);
    expect(checkOptimusInvariants(t)).toBeNull();
  });
});

describe('Optimus：召回', () => {
  it('阶段一不判召回（optimus 流一个数也不抽）', () => {
    const s = started(8);
    plenty(s);
    s.tech.effects.optimusRecallRate = 1e9;
    applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 5e5 });
    const rng0 = s.rng.optimus;
    for (let d = 0; d < 60; d++) optimusDay(s);
    expect(s.optimus.perYear).toBeGreaterThan(BASE);
    expect(s.rng.optimus).toBe(rng0);
    expect(s.events.pending).toBeNull();
    expect(s.optimus.recall).toEqual({ active: false, untilDay: -1, severity: 0, mode: 'none' });
  });

  it('阶段二起扩产时出事：开决策（默认停产整改）；停产期间全部产线冻结、不出货；到期恢复', () => {
    const s = started(8);
    toPhase2(s);
    plenty(s);
    seedStock(s, 1e5);
    s.tech.effects.optimusRecallRate = 1e9; // 概率 ≥ 1：当天累计一增长就出事
    applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 5e5 });
    stepOptimus(s);
    const d = s.events.pending!;
    expect(d.kind).toBe('optimusRecall');
    expect(d.defaultOptionId).toBe('halt');
    expect(d.options.map((o) => o.id)).toEqual(['halt', 'ship']);
    const sev = s.optimus.recall.severity;
    expect(sev).toBeGreaterThanOrEqual(OPTIMUS_RECALL_SEVERITY_MIN);
    expect(sev).toBeLessThanOrEqual(1);
    expect(s.optimus.recall.active).toBe(false); // 回答之前还没开始
    expect(s.events.log.some((e) => e.text.includes('批量缺陷'))).toBe(true);

    s.tech.effects.optimusRecallRate = 0;
    expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: 'halt' }).ok).toBe(true);
    const until = s.day + Math.round(OPTIMUS_RECALL_HALT_DAYS * sev);
    expect(s.optimus.recall).toEqual({ active: true, untilDay: until, severity: sev, mode: 'halt' });
    s.day++;
    const frozen = s.optimus.lines[0].perYear, cum = s.optimus.cumBuilt;
    while (s.day < until) {
      optimusDay(s);
      expect(s.optimus.perYear).toBe(0);
    }
    expect(s.optimus.lines[0].perYear).toBe(frozen);
    expect(s.optimus.cumBuilt).toBe(cum);
    optimusDay(s); // 到期那天：恢复并接着爬坡
    expect(s.optimus.recall).toEqual({ active: false, untilDay: -1, severity: 0, mode: 'none' });
    expect(s.optimus.lines[0].perYear).toBeGreaterThan(frozen);
    expect(s.optimus.perYear).toBe(s.optimus.lines[0].perYear);
    expect(s.events.log.some((e) => e.text.includes('停产整改结束'))).toBe(true);
  });

  it('带病发货：信誉 −6 × 严重度；期间产线照常，非结构化体力市场的上限 × 0.8（结构化不变）；到期恢复', () => {
    const s = started(9);
    toPhase2(s);
    plenty(s);
    seedStock(s, 1e5);
    s.tech.effects.optimusRecallRate = 1e9;
    applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 5e5 });
    stepOptimus(s);
    const d = s.events.pending!;
    expect(d.kind).toBe('optimusRecall');
    const sev = s.optimus.recall.severity;
    s.tech.effects.optimusRecallRate = 0;
    const cred = s.projects.credibility;
    expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: 'ship' }).ok).toBe(true);
    expect(s.projects.credibility).toBeCloseTo(cred - OPTIMUS_RECALL_CREDIBILITY_LOSS * sev, 9);
    const until = s.day + Math.round(OPTIMUS_RECALL_SHIP_DAYS * sev);
    expect(s.optimus.recall).toEqual({ active: true, untilDay: until, severity: sev, mode: 'ship' });
    expect(recallMarketCapFactor(s)).toBe(OPTIMUS_RECALL_SHIP_CAP_FACTOR);

    const plain = cloneState(s);
    plain.optimus.recall = { active: false, untilDay: -1, severity: 0, mode: 'none' };
    stepCompute(s); stepMarkets(s);
    stepCompute(plain); stepMarkets(plain);
    expect(cat(s, 'physUnstructured').capPerYear).toBe(cat(plain, 'physUnstructured').capPerYear * OPTIMUS_RECALL_SHIP_CAP_FACTOR);
    expect(cat(s, 'physStructured').capPerYear).toBe(cat(plain, 'physStructured').capPerYear);

    s.day++;
    const py = s.optimus.perYear;
    optimusDay(s);
    expect(s.optimus.perYear).toBeGreaterThan(py); // 产线照常爬坡
    while (s.optimus.recall.active && s.day <= until) optimusDay(s);
    expect(s.day - 1).toBe(until);
    expect(recallMarketCapFactor(s)).toBe(1);
  });
});

describe('Optimus：劳动', () => {
  it('labourFactor：阶段一恒为 1；阶段二起 = clamp(供给 / 需求, 0.25, 1)；项目推进速度乘它', () => {
    const s = started(10);
    s.finance.pools.tesla = 1e13;
    s.finance.pools.spacex = 1e13;
    s.finance.budget.shared = 1e13;
    s.optimus.labour.demand = 100;
    s.optimus.labour.supply = 10;
    expect(labourFactor(s)).toBe(1);
    toPhase2(s);
    expect(labourFactor(s)).toBe(LABOUR_MIN_FACTOR);
    s.optimus.labour.supply = 50;
    expect(labourFactor(s)).toBe(0.5);
    s.optimus.labour.supply = 500;
    expect(labourFactor(s)).toBe(1);
    s.optimus.labour.demand = 0;
    expect(labourFactor(s)).toBe(1);

    const a = cloneState(s), b = cloneState(s);
    a.optimus.labour.demand = 100; a.optimus.labour.supply = 100;
    b.optimus.labour.demand = 100; b.optimus.labour.supply = 50;
    const w0 = a.projects.list.map((p) => p.workDays);
    stepProjects(a);
    stepProjects(b);
    let progressed = 0;
    for (let i = 0; i < w0.length; i++) {
      const da = a.projects.list[i].workDays - w0[i], db = b.projects.list[i].workDays - w0[i];
      if (da > 0) { progressed++; expect(rel(db, da * 0.5)).toBeLessThan(1e-9); } else expect(db).toBe(0);
    }
    expect(progressed).toBeGreaterThan(0);
  });

  it('人手压力（阶段二起每天算）：需求 = 在建项目的年化计划花费 × 系数；供给 = 人类 × (1 + 招聘加成) + 工厂 Optimus × 2 人年 × 能力系数；阶段一不算', () => {
    const s = started(11);
    toPhase2(s);
    seedStock(s, 1e5);
    stepOptimus(s);
    let usdPerDay = 0;
    for (const p of s.projects.list) if (p.status === 'active' && p.funding > 0) usdPerDay += projectDailyCostUsd(p);
    expect(usdPerDay).toBeGreaterThan(0);
    expect(rel(s.optimus.labour.demand, usdPerDay * DAYS_PER_YEAR * PROJECT_LABOUR_PERSON_YEARS_PER_USD)).toBeLessThan(1e-12);
    const lab = s.optimus.stock.factory * OPTIMUS_PERSON_YEARS_PER_UNIT * s.tech.effects.optimusLabor * capabilityFactor(s);
    expect(rel(s.optimus.labourPersonYearsPerYear, lab)).toBeLessThan(1e-12);
    expect(rel(s.optimus.labour.supply, LABOUR_HUMAN_PERSON_YEARS_PER_YEAR * (1 + hiringBoost(s)) + lab)).toBeLessThan(1e-12);

    const s1 = started(11);
    seedStock(s1, 1e5);
    stepOptimus(s1);
    expect(s1.optimus.labour).toEqual({ demand: 0, supply: 0 });
    expect(labourFactor(s1)).toBe(1);
  });

  it('能力系数：只看玩家自己的 G 和参考世界线的门槛（两条世界线同一个 G 给同一个数），夹在 0.25–1', () => {
    const ref = marketCalibration().refStructuredPhysG;
    expect(ref).toBeGreaterThan(0);
    for (const line of ['reference', 'sampled'] as const) {
      const s = started(12, line);
      s.grok.G = ref;
      expect(capabilityFactor(s)).toBe(1);
      s.grok.G = ref + 2;
      expect(capabilityFactor(s)).toBe(1);
      s.grok.G = ref - 0.5;
      expect(capabilityFactor(s)).toBeCloseTo(0.5, 12);
      s.grok.G = ref - 10;
      expect(capabilityFactor(s)).toBe(OPTIMUS_CAPABILITY_FLOOR);
    }
  });
});

describe('体力市场', () => {
  it('Robotaxi 只记一次：阶段一由 companies 记、体力市场没有收入；阶段二起只由结构化体力市场记（先占上限），companies 那边为 0', () => {
    for (const phase of [1, 2] as const) {
      for (const extra of [2e4, 1e9]) {
        const s = started(13);
        if (phase === 2) toPhase2(s);
        s.companies.auto.robotaxiFleet = START.tesla.robotaxiFleet.value + extra;
        const r0 = s.finance.books.today.robotaxi;
        stepCompanies(s);
        stepCompute(s);
        stepMarkets(s);
        const booked = (s.finance.books.today.robotaxi - r0) * DAYS_PER_YEAR;
        const m = cat(s, 'physStructured');
        const flows = companyFlowsPerYear(s, makeCompanyFlows());
        const tag = `阶段 ${phase}，多 ${extra} 辆`;
        if (phase === 1) {
          expect(m.revenuePerYear, tag).toBe(0);
          expect(physicalSalesCapacity(s, 'physStructured'), tag).toBe(0);
          expect(s.markets.phys.physStructured, tag).toEqual({ capUsdPerYear: 0, salesUsdPerYear: 0, revenueUsdPerYear: 0 });
          expect(flows.teslaRobotaxi, tag).toBe(robotaxiSalesPerYear(s));
          expect(rel(booked, extra * ROBOTAXI_REVENUE_PER_VEHICLE_YEAR), tag).toBeLessThan(1e-9);
        } else {
          const sales = robotaxiSalesPerYear(s); // markets 排在 companies 后面：读当天扩完车队以后的销售能力
          expect(flows.teslaRobotaxi, tag).toBe(0);
          expect(m.revenuePerYear, tag).toBe(Math.min(sales, m.capPerYear));
          expect(m.revenuePerYear, tag).toBe(extra > 1e8 ? m.capPerYear : sales); // 车多到上限卡住时只记上限
          expect(s.markets.phys.physStructured, tag).toEqual({ capUsdPerYear: m.capPerYear, salesUsdPerYear: sales, revenueUsdPerYear: m.revenuePerYear });
          expect(rel(booked, m.revenuePerYear), tag).toBeLessThan(1e-9);
        }
        checkInvariants(s);
      }
    }
  });

  it('非结构化体力市场：要阶段二 + 灵巧手标志；只卖对外部署的 Optimus（台数 × 每台年收入），记 Tesla 的“其他收入”；工厂里的不卖', () => {
    const s = started(14);
    toPhase2(s);
    s.optimus.stock.factory = 6e4;
    s.optimus.stock.external = 4e4;
    s.optimus.cumBuilt = 1e5;
    expect(physMarketOpen(s, 'physStructured')).toBe(true);
    expect(physMarketOpen(s, 'physUnstructured')).toBe(false);
    expect(physicalSalesCapacity(s, 'physUnstructured')).toBe(0);
    stepCompute(s);
    stepMarkets(s);
    expect(cat(s, 'physUnstructured').revenuePerYear).toBe(0);
    expect(cat(s, 'physUnstructured').playerShare).toBe(0);

    s.tech.flags.physUnstructuredMarket = true;
    expect(physMarketOpen(s, 'physUnstructured')).toBe(true);
    expect(physicalSalesCapacity(s, 'physUnstructured')).toBe(4e4 * OPTIMUS_REVENUE_PER_UNIT_YEAR);
    const o0 = s.finance.books.today.otherRevenue;
    stepCompute(s);
    stepMarkets(s);
    const m = cat(s, 'physUnstructured');
    expect(m.revenuePerYear).toBeGreaterThan(0);
    expect(m.revenuePerYear).toBe(Math.min(4e4 * OPTIMUS_REVENUE_PER_UNIT_YEAR, m.capPerYear));
    expect(m.playerShare).toBe(s.markets.snapshot.capTarget[catIndex('physUnstructured')]); // M4-M：读季度市场快照
    expect(rel((s.finance.books.today.otherRevenue - o0) * DAYS_PER_YEAR, m.revenuePerYear)).toBeLessThan(1e-9);
    checkInvariants(s);

    const s1 = started(14);
    s1.tech.flags.physUnstructuredMarket = true;
    s1.optimus.stock.external = 4e4;
    expect(physMarketOpen(s1, 'physUnstructured')).toBe(false);
    expect(physicalSalesCapacity(s1, 'physUnstructured')).toBe(0);
  });

  it('科技倍数只在阶段二起生效：physSaleableShare 乘在可卖的那份上（封顶 100%），cybercabLineCap 乘 Cybercab 产能', () => {
    const s = started(15);
    s.tech.effects.physSaleableShare = 3;
    s.tech.effects.cybercabLineCap = 2;
    const base = cloneState(s);
    base.tech.effects.physSaleableShare = 1;
    base.tech.effects.cybercabLineCap = 1;
    stepCompute(s); stepMarkets(s);
    stepCompute(base); stepMarkets(base);
    expect(cat(s, 'physStructured').capPerYear).toBe(cat(base, 'physStructured').capPerYear);
    expect(cybercabCapacityPerYear(s)).toBe(START.tesla.cybercabDesignCapacity.value);

    toPhase2(s);
    toPhase2(base);
    stepCompute(s); stepMarkets(s);
    stepCompute(base); stepMarkets(base);
    for (const k of ['physStructured', 'physUnstructured']) {
      expect(rel(cat(s, k).capPerYear, 3 * cat(base, k).capPerYear), k).toBeLessThan(1e-12);
    }
    expect(cybercabCapacityPerYear(s)).toBe(2 * START.tesla.cybercabDesignCapacity.value);
    // 封顶：aHat × 倍数超过 1 时按 1 算（这里 0.5 × 3 → 1，对照 0.5 × 1）
    const j = catIndex('physStructured');
    s.markets.snapshot.aHat[j] = 0.5;     // M4-M：体力上限读季度市场快照的 aHat
    base.markets.snapshot.aHat[j] = 0.5;
    stepCompute(s); stepMarkets(s);
    stepCompute(base); stepMarkets(base);
    expect(rel(cat(s, 'physStructured').capPerYear, 2 * cat(base, 'physStructured').capPerYear)).toBeLessThan(1e-12);
  });
});

describe('岗位交给 Grok', () => {
  it('门槛：阶段一不能交；阶段二起要 Grok 能做的认知类工作超过 50%；调低、归零总是允许；份额没变时什么都不写', () => {
    const s = started(17);
    const set = (share: number) => applyAction(s, { type: 'setJobsToGrok', share });
    const r1 = set(0.5);
    expect(r1).toMatchObject({ ok: false, code: 'blocked' });
    expect(r1.ok ? '' : r1.message).toContain('阶段二');
    expect(s.oversight.jobsToGrok).toEqual({ share: 0, appliedDay: -1 });
    toPhase2(s);
    expect(playerCognitiveShare(s, s.grok.G)).toBeLessThan(JOBS_TO_GROK_MIN_COG_SHARE); // 开局落后前沿，能做的不到一半
    const r2 = set(0.5);
    expect(r2).toMatchObject({ ok: false, code: 'blocked' });
    expect(r2.ok ? '' : r2.message).toContain('%');
    expect(jobsToGrokAllowed(s)).toBe(false);

    capableGrok(s);
    expect(playerCognitiveShare(s, s.grok.G)).toBeCloseTo(0.9, 12);
    expect(jobsToGrokBlockedReason(s)).toBeNull();
    s.day = 100;
    expect(set(0.5).ok).toBe(true);
    expect(s.oversight.jobsToGrok).toEqual({ share: 0.5, appliedDay: 100 });

    for (let j = 0; j < N_CATS; j++) if (!CATS[j].phys) s.markets.snapshot.capTarget[j] = 0.1; // 门槛又不满足了（M4-M：快照）
    s.day = 120;
    expect(set(0.2).ok).toBe(true); // 调低总是允许
    expect(s.oversight.jobsToGrok).toEqual({ share: 0.2, appliedDay: 120 });
    expect(set(0.3)).toMatchObject({ ok: false, code: 'blocked' });
    s.day = 130;
    expect(set(0.2).ok).toBe(true);
    expect(s.oversight.jobsToGrok.appliedDay).toBe(120); // 份额没变：不写
    expect(set(1.5)).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('效果：占 share × 2 格监督容量；Tesla、SpaceX 经营成本里人力那一份打折；新立的常规类项目 slip 变小（非常规类不变）', () => {
    const s = started(18);
    toPhase2(s);
    capableGrok(s);
    const usage0 = oversightUsage(s);
    const flows0 = companyFlowsPerYear(s, makeCompanyFlows());
    const a = cloneState(s);
    expect(applyAction(s, { type: 'setJobsToGrok', share: 0.5 }).ok).toBe(true);
    expect(jobsToGrokSlots(s)).toBe(0.5 * JOBS_TO_GROK_SLOTS_FULL);
    expect(oversightUsage(s)).toBe(usage0 + 0.5 * JOBS_TO_GROK_SLOTS_FULL);

    expect(staffCostFactor(s)).toBe(1 - 0.5 * JOBS_TO_GROK_SAVING_MAX);
    const k = 1 - JOBS_TO_GROK_STAFF_OPEX_SHARE * 0.5 * JOBS_TO_GROK_SAVING_MAX; // 经营成本里 15% 是认知类人力，这一份省 30%
    const flows1 = companyFlowsPerYear(s, makeCompanyFlows());
    expect(rel(flows1.teslaOpex, flows0.teslaOpex * k)).toBeLessThan(1e-12);
    expect(rel(flows1.spacexOpex, flows0.spacexOpex * k)).toBeLessThan(1e-12);
    expect(flows1.teslaAuto).toBe(flows0.teslaAuto);
    expect(flows1.spacexStarlink).toBe(flows0.spacexStarlink);

    stepOversight(s);
    expect(s.oversight.usedSlots).toBe(usage0 + 0.5 * JOBS_TO_GROK_SLOTS_FULL);

    // slip：同一个随机数，常规类乘 1 − share × 0.05；非常规类不变
    const b = cloneState(a);
    b.oversight.jobsToGrok.share = 0.5;
    const f = jobsToGrokSlipFactor(b);
    expect(f).toBe(1 - 0.5 * JOBS_TO_GROK_SLIP_GAIN);
    const pa = startProject(a, 'groundDataCenter', 1e8, 'grid'), pb = startProject(b, 'groundDataCenter', 1e8, 'grid');
    expect(pa.slipClass).toBe('routine');
    expect(pb.slip).toBe(Math.max(SLIP_FLOOR, pa.slip * f));
    if (pa.slip * f > SLIP_FLOOR) expect(pb.slip).toBeLessThan(pa.slip);
    const qa = startProject(a, 'optimusLine', 1e5, null), qb = startProject(b, 'optimusLine', 1e5, null);
    expect(qa.slipClass).toBe('mature');
    expect(qb.slip).toBe(qa.slip);
  });

  it('份额为 0 时什么都不生效：人力成本原样（同一个数）、slip 倍数 1、不占监督格', () => {
    const s = started(19);
    expect(s.oversight.jobsToGrok).toEqual({ share: 0, appliedDay: -1 });
    expect(staffCostFactor(s)).toBe(1);
    expect(jobsToGrokSlipFactor(s)).toBe(1);
    expect(jobsToGrokSlots(s)).toBe(0);
    for (const x of [0, 1, 123.456, 9.87e11, 1 / 3]) expect(staffAdjustedOpex(s, x)).toBe(x);
  });

  it('对齐事故里出事的一方可以是交给 Grok 的岗位：“收回”把份额归零、风险下降', () => {
    const s = started(20);
    toPhase2(s);
    capableGrok(s);
    applyAction(s, { type: 'setJobsToGrok', share: 0.5 });
    // 没有委托业务域时，占监督格的只有这些岗位：预览的事故落在它头上，默认“收回”
    const draft = makeAlignmentIncidentDecision(s);
    expect(draft.ref).toBe('jobsToGrok');
    expect(draft.defaultOptionId).toBe('revoke');
    expect(draft.options[0]).toMatchObject({ id: 'revoke', label: '收回交给 Grok 的岗位' });
    s.oversight.risk = 0.6;
    const id = openDecision(s, draft);
    s.day = 200;
    expect(applyAction(s, { type: 'answerDecision', decisionId: id, optionId: 'revoke' }).ok).toBe(true);
    expect(s.oversight.jobsToGrok).toEqual({ share: 0, appliedDay: 200 });
    expect(s.oversight.risk).toBeCloseTo(0.6 - INCIDENT_REVOKE_RISK_DROP, 12);
    expect(jobsToGrokSlots(s)).toBe(0);

    // stepOversight 抽出事的一方：只有这些岗位占格时就是它
    const t = started(20);
    toPhase2(t);
    capableGrok(t);
    applyAction(t, { type: 'setJobsToGrok', share: 0.5 });
    t.oversight.risk = ALIGNMENT_INCIDENT_RISK + 0.05;
    t.oversight.incidentArmed = true;
    stepOversight(t);
    expect(t.events.pending?.kind).toBe('alignmentIncident');
    expect(t.events.pending?.ref).toBe('jobsToGrok');
  });
});

describe('接到整局里', () => {
  // M4-I 把区间从 3.5–4 年放宽到 3.5–5 年，理由是 R-23（单位成本记 projects 线、排在项目之后，被饿的日子只出 2 万台）。
  // 修复包 G3 只做修法 A（单位成本改记 opex、删 optimusRampRoomPerDay）：被饿的日子降到 0、年产不再跳变（下面每天的 checkInvariants
  // 现在查“非召回时年产一天不跌一半以上”），但 ol0 扩产的资本开支仍排在项目之后付，到百万台还是要 3.57–4.7 年（种子 1–5：
  // 4.17、3.98、4.17、3.57、4.70），回不到 ≤ 4 年（要回去得做每日顺序 B2，调度方否决了：读档重复读 completedToday、阶段一不逐位相同）。
  // 所以区间仍是 3.5–5 年，但放宽的原因变了，R-23 本身由防跌检查盖住。
  it('默认策略打进阶段二后把 Optimus 年产目标设到 100 万台：每天不变量成立（含 I-5、体力市场镜像、Robotaxi 只记一次、年产不跌），3.5–5 年到', () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    advance(s, 12 * DAYS_PER_YEAR, { policy: defaultPolicy, stopAtPhase: 2 });
    expect(s.phase.current).toBe(2);
    const p2 = s.day;
    expect(applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 1e6 }).ok).toBe(true);
    let reached = -1;
    while (reached < 0 && s.day - p2 < 5 * DAYS_PER_YEAR) {
      expect(advance(s, 1, { policy: defaultPolicy, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
      if (s.optimus.perYear >= 1e6) reached = s.day - p2;
    }
    const years = reached / DAYS_PER_YEAR;
    expect(years).toBeGreaterThanOrEqual(3.5);
    expect(years).toBeLessThanOrEqual(5);
    expect(findJsonHazard(s)).toBeNull();
  });

  it('防跌不变量：非停产整改时年产一天跌掉一半以上报错；停产整改不报', () => {
    const s = started(23);
    toPhase2(s);
    advance(s, 3, { policy: defaultPolicy });
    const g = s.orbital.growth;
    s.optimus.recall.active = false; s.optimus.recall.mode = 'none'; // 这个种子刚进阶段二就召回停产，先清掉
    expect(g.prev.day).toBeGreaterThanOrEqual(0);
    g.prev.optimusPerYear = 1e6; g.cur.optimusPerYear = 6e5;
    expect(checkOptimusInvariants(s)).toBeNull();
    g.cur.optimusPerYear = 4e5;
    expect(checkOptimusInvariants(s)).toMatch(/跌到/);
    s.optimus.recall.active = true; s.optimus.recall.mode = 'halt';
    expect(checkOptimusInvariants(s)).toBeNull();
  });

  it('存档往返：阶段二有新目标、部署、对外销售时存档再读，接着跑与不存档逐位相同', () => {
    const s = started(22);
    toPhase2(s);
    s.tech.flags.physUnstructuredMarket = true;
    applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 3e5 });
    applyAction(s, { type: 'setOptimusDeployment', factory: 0.7, external: 0.2, lunar: 0, idle: 0.1 });
    advance(s, 120, { policy: defaultPolicy });
    const loaded = deserializeState(serializeState(s));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const b = loaded.state;
    advance(s, 120, { policy: defaultPolicy });
    advance(b, 120, { policy: defaultPolicy });
    expect(s.optimus.stock.external).toBeGreaterThan(0);
    expect(json(b)).toBe(json(s));
  });
});
