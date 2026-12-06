import { describe, expect, it } from 'vitest';
import { START, TESLA_COMP_PLAN } from '../src/data/start2027';
import { HISTORY } from '../src/data/history';
import { COMP_TIER_CREDIBILITY_GAIN, CYBERCAB_CAPEX_PER_UNIT_YEAR, GROK_RESEARCH_USD_PER_YEAR_START, DAYS_PER_YEAR, MERGER_REVIEW_DAYS, PROJECT_TEMPLATES } from '../src/data/balance';
import { createInitialState, type GameState } from '../src/sim/state';
import {
  companyFlowsPerYear, fitLogisticFromSeries, fitLogisticWithCapacity, fitPowerLawExponent, makeCompanyFlows, seriesValueAt, spacexStartProgramSpendPerYear, starlinkArpuAt,
  starlinkCapacityBps, starlinkGrowthParams, starlinkSatelliteMassKg, starlinkSubscriberStep, stepCompanies, isMergerReview,
} from '../src/sim/companies';
import { entityDebtRate, startBase, type FlowLine } from '../src/sim/economy';
import { applyAction } from '../src/sim/actions';
import { stepOptimus } from '../src/sim/optimus';

const SEED = 777;

function fresh(): GameState {
  const s = createInitialState(SEED);
  s.events.pending = null;
  return s;
}

/** 只清当天账（不跑 stepEconomy 的单元测试用；真实的一天由 stepEconomy 末尾收账）。 */
function clearToday(s: GameState): void {
  const b = s.finance.books.today;
  for (const k of Object.keys(b) as FlowLine[]) b[k] = 0;
}

/** 只跑公司模块一天（读 books.today 前先清账）。 */
function compDay(s: GameState): void {
  clearToday(s);
  stepCompanies(s);
  s.day++;
}

describe('第 0 天的年化收入与成本对上起点（2.2 节）', () => {
  const s = fresh();
  const f = companyFlowsPerYear(s, makeCompanyFlows());
  const b = startBase();
  it('Tesla：汽车、储能、其他之和 = 年营收；自由现金流 = 25 亿/年', () => {
    expect(f.teslaAuto).toBeCloseTo(START.tesla.deliveries.value * START.tesla.autoRevenuePerVehicle.value, 0);
    expect(f.teslaAuto + f.teslaStorage + f.teslaOther).toBeCloseTo(START.tesla.revenueAnnual.value, 0);
    expect(f.teslaRobotaxi).toBe(0);
    expect(f.teslaFsd).toBe(0);
    const interest = START.tesla.debt.value * entityDebtRate(s, 'tesla');
    const fcf = f.teslaAuto + f.teslaStorage + f.teslaOther - f.teslaOpex - interest;
    expect(fcf).toBeCloseTo(START.tesla.freeCashFlowAnnual.value, 0);
    expect(fcf).toBeCloseTo(25e8, 0);
  });
  it('SpaceX：本模块四条线合计约 302 亿；总营收约 693 亿；经营成本 + 研究 + Starship 飞行与研发项目 + 利息 = 0.52 × 总营收', () => {
    const mine = f.spacexStarlink + f.spacexOther + f.spacexLaunchServices;
    expect(f.spacexStarlink).toBeCloseTo(112.6e8, -7);
    expect(mine).toBeGreaterThan(301.5e8);
    expect(mine).toBeLessThan(302.5e8);
    expect(b.spacex.total).toBeGreaterThan(693e8);
    expect(b.spacex.total).toBeLessThan(694e8);
    expect(b.spacex.lease).toBeCloseTo(260.4e8, -6);
    expect(b.spacex.grokServe).toBeCloseTo(130.88e8, -6);
    const interest = START.spacex.debt.value * entityDebtRate(s, 'spacex');
    const research = GROK_RESEARCH_USD_PER_YEAR_START;
    // 另记的三笔：研究（research.ts）、起点节奏的 Starship 飞行（launch.ts）、开局在建的研发类项目（projects.ts）
    const program = spacexStartProgramSpendPerYear();
    expect(program).toBeCloseTo(
      START.spacex.starshipFlightsPerYear.value * START.spacex.starshipCostPerFlight.value
      + (PROJECT_TEMPLATES.starshipReflight.costUsd! / PROJECT_TEMPLATES.starshipReflight.plannedDays!) * DAYS_PER_YEAR
      + (PROJECT_TEMPLATES.orbitalRefueling.costUsd! / PROJECT_TEMPLATES.orbitalRefueling.plannedDays!) * DAYS_PER_YEAR, 0);
    expect(f.spacexOpex + research + program + interest).toBeCloseTo((1 - START.spacex.operatingCashMargin.value) * b.spacex.total, 0);
    expect(f.spacexOpex + research + program + interest).toBeCloseTo(0.52 * b.spacex.total, 0);
    // 起点经营现金流（economy 的口径：不含走投资线的三笔）= 0.48 × 营收 + 这三笔
    expect(b.ocfPerYear.spacex).toBeCloseTo(0.48 * b.spacex.total + research + program, 0);
  });
  it('一天的现金流记进账本', () => {
    const t = fresh();
    compDay(t);
    expect(t.finance.books.today.auto * DAYS_PER_YEAR).toBeCloseTo(f.teslaAuto, 0);
    expect(t.finance.books.today.starlink * DAYS_PER_YEAR).toBeGreaterThan(f.spacexStarlink * 0.999);
  });
  it('SpaceX 经营成本：通信与发射块随本模块四条线的收入同比例变化，AI 块固定', () => {
    const t = fresh();
    const f0 = companyFlowsPerYear(t, makeCompanyFlows());
    t.companies.starlink.subscribers *= 2;
    t.ground.metrics.effectiveW *= 3;
    const f1 = companyFlowsPerYear(t, makeCompanyFlows());
    const b = startBase();
    const mine0 = f0.spacexStarlink + f0.spacexOther + f0.spacexLaunchServices;
    const mine1 = f1.spacexStarlink + f1.spacexOther + f1.spacexLaunchServices;
    const interest = START.spacex.debt.value * entityDebtRate(t, 'spacex');
    const opex0 = 0.52 * b.spacex.total - interest; // 经营成本 + 另记的三笔；通信块按它拆，再扣掉 Starship 飞行与研发项目
    const comms0 = opex0 * mine0 / b.spacex.total - spacexStartProgramSpendPerYear();
    expect(f1.spacexOpex - f0.spacexOpex).toBeCloseTo(comms0 * (mine1 / mine0 - 1), 0);
  });
});

describe('Starlink 用户增长（纯函数）', () => {
  it('参数由订户表与容量序列一起拟合（M2 B 第二轮）：r > 0，起点上限高于起点用户', () => {
    const fit = fitLogisticWithCapacity(HISTORY.starlinkSubscribersTable.points, HISTORY.starlinkCapacity.points);
    expect(fit.pairs).toBe(6); // 2025.0–2026.5 里的 7 个订户点
    expect(fit.r).toBeGreaterThan(0);
    expect(fit.k).not.toBeNull();
    const p = starlinkGrowthParams();
    expect(p.r).toBe(fit.r);
    expect(p.k).toBe(fit.k);
    expect(p.k * START.spacex.starlinkNetworkCapacity.value).toBeGreaterThan(START.spacex.starlinkSubscribers.value);
  });
  it('按容量的拟合：一条容量在涨、上限随容量的逻辑斯谛序列能还原 r、k；容量序列之外的点对不用', () => {
    const r = 1.5, k = 2e-8, C0 = 3e14, g = 0.6;
    const cap = Array.from({ length: 41 }, (_, i) => ({ t: i * 0.1, value: C0 * Math.exp(g * i * 0.1) }));
    // 细步长数值积分出“真”序列，取 9 个点
    let n = 1e6; const pts: { t: number; value: number }[] = [];
    for (let i = 0; i <= 4000; i++) {
      const t = i / 1000;
      if (i % 500 === 0) pts.push({ t, value: n });
      n += r * n * (1 - n / (k * C0 * Math.exp(g * t))) / 1000;
    }
    const fit = fitLogisticWithCapacity(pts, cap);
    expect(fit.r).toBeCloseTo(r, 0);
    expect(fit.k! / k).toBeGreaterThan(0.85);
    expect(fit.k! / k).toBeLessThan(1.15);
    expect(fitLogisticWithCapacity([...pts, { t: 9, value: 1e9 }], cap)).toEqual(fit);
    expect(() => fitLogisticWithCapacity(pts.slice(0, 2), cap)).toThrow();
  });
  it('逻辑斯谛：拟合一条纯逻辑斯谛的序列能还原参数', () => {
    const r = 0.8, K = 5e7, N0 = 1e6;
    const pts = [0, 1, 2, 3, 4, 5].map((t) => ({ t, value: K / (1 + (K / N0 - 1) * Math.exp(-r * t)) }));
    const fit = fitLogisticFromSeries(pts);
    expect(fit.r).toBeCloseTo(r, 1);
    expect(fit.K! / K).toBeGreaterThan(0.85);
    expect(fit.K! / K).toBeLessThan(1.15);
  });
  it('一步的解析解：用户向上限靠近，不超过；容量越大上限越高；步长拆分结果相同', () => {
    const p = starlinkGrowthParams();
    const n0 = START.spacex.starlinkSubscribers.value, sats = START.spacex.starlinkNetworkCapacity.value;
    const n1 = starlinkSubscriberStep(n0, sats, p, 1);
    expect(n1).toBeGreaterThan(n0);
    expect(n1).toBeLessThan(sats * p.k);
    expect(starlinkSubscriberStep(n0, 2 * sats, p, 1)).toBeGreaterThan(n1);
    let n = n0;
    for (let i = 0; i < DAYS_PER_YEAR; i++) n = starlinkSubscriberStep(n, sats, p, 1 / DAYS_PER_YEAR);
    expect(n / n1).toBeCloseTo(1, 9);
  });
  it('一次满载的 Starship 送上 START 的满载颗数；每颗 V3 加 START 的单颗下行容量', () => {
    const s = fresh();
    const st = s.companies.starlink;
    const cap0 = starlinkCapacityBps(st);
    expect(cap0).toBe(START.spacex.starlinkNetworkCapacity.value);
    s.launch.cum.deliveredKg.starlink += START.spacex.starshipPayload.value;
    compDay(s);
    const full = START.spacex.starshipStarlinkV3FullLoad.value;
    expect(st.v3Satellites).toBeCloseTo(full, 9);
    expect(st.satellites).toBeCloseTo(START.spacex.starlinkOperating.value + full, 9);
    expect(starlinkCapacityBps(st)).toBeCloseTo(cap0 + full * START.spacex.starlinkV3Downlink.value, -3);
  });
  it('每户月均收入随规模下降：弹性由历史拟合，在 −0.4 到 −0.1 之间；起点等于 START 的 ARPU', () => {
    const p = starlinkGrowthParams();
    expect(p.arpuElasticity).toBeLessThan(-0.1);
    expect(p.arpuElasticity).toBeGreaterThan(-0.4);
    const n0 = START.spacex.starlinkSubscribers.value;
    expect(starlinkArpuAt(n0, p)).toBe(START.spacex.starlinkArpu.value);
    expect(starlinkArpuAt(2 * n0, p)).toBeCloseTo(START.spacex.starlinkArpu.value * Math.pow(2, p.arpuElasticity), 9);
    // 用户翻倍，订阅收入增加但不到翻倍
    const rev = (n: number): number => n * starlinkArpuAt(n, p);
    expect(rev(2 * n0)).toBeGreaterThan(rev(n0));
    expect(rev(2 * n0)).toBeLessThan(2 * rev(n0));
  });
  it('幂律拟合与序列插值（纯函数）', () => {
    const xs = [1, 2, 4, 8], ys = xs.map((x) => 3 * Math.pow(x, -0.25));
    expect(fitPowerLawExponent(xs, ys)).toBeCloseTo(-0.25, 12);
    const pts = [{ t: 0, value: 1 }, { t: 2, value: 100 }];
    expect(seriesValueAt(pts, 1)).toBeCloseTo(10, 9);
    expect(seriesValueAt(pts, -1)).toBe(1);
    expect(seriesValueAt(pts, 5)).toBe(100);
  });
  it('其他通信收入随 Starlink 订阅收入同比例变化；逐日推进时 ARPU 跟着用户数走', () => {
    const s = fresh();
    const b = startBase();
    const f0 = companyFlowsPerYear(s, makeCompanyFlows());
    expect(f0.spacexOther).toBeCloseTo(b.spacex.otherComms + b.spacex.ads, 0);
    s.launch.cum.deliveredKg.starlink += 20 * START.spacex.starshipPayload.value;
    for (let i = 0; i < DAYS_PER_YEAR; i++) compDay(s);
    const st = s.companies.starlink;
    expect(st.subscribers).toBeGreaterThan(START.spacex.starlinkSubscribers.value * 1.5);
    expect(st.arpuUsdPerMonth).toBeCloseTo(starlinkArpuAt(st.subscribers, starlinkGrowthParams()), 9);
    expect(st.arpuUsdPerMonth).toBeLessThan(START.spacex.starlinkArpu.value);
    const f1 = companyFlowsPerYear(s, makeCompanyFlows());
    expect((f1.spacexOther - b.spacex.ads) / b.spacex.otherComms).toBeCloseTo(f1.spacexStarlink / b.spacex.starlink, 9);
  });
  it('卫星数读 launch.cum.deliveredKg.starlink 的增量', () => {
    const s = fresh();
    const sat0 = s.companies.starlink.satellites;
    s.launch.cum.deliveredKg.starlink += 10 * starlinkSatelliteMassKg();
    compDay(s);
    expect(s.companies.starlink.satellites).toBeCloseTo(sat0 + 10, 9);
    compDay(s);
    expect(s.companies.starlink.satellites).toBeCloseTo(sat0 + 10, 9);
  });
  it('设了目标时用户增长到目标为止', () => {
    const s = fresh();
    const target = START.spacex.starlinkSubscribers.value + 1e5;
    expect(applyAction(s, { type: 'setUnitTarget', target: 'starlink', value: target }).ok).toBe(true);
    for (let i = 0; i < 100; i++) compDay(s);
    expect(s.companies.starlink.subscribers).toBe(target);
  });
});

describe('Cybercab、Optimus 爬坡', () => {
  it('没设目标时维持；设了目标就爬坡（不超过产能），Tesla 付扩产的钱，Cybercab 进车队', () => {
    const s = fresh();
    const c0 = s.companies.auto.cybercabPerYear;
    compDay(s);
    expect(s.companies.auto.cybercabPerYear).toBe(c0);
    applyAction(s, { type: 'setUnitTarget', target: 'cybercab', value: 1e7 });
    const cash0 = s.finance.pools.tesla;
    const fleet0 = s.companies.auto.robotaxiFleet;
    let capex = 0;
    for (let i = 0; i < 4 * DAYS_PER_YEAR; i++) { compDay(s); capex += s.finance.books.today.projects; }
    expect(s.companies.auto.cybercabPerYear).toBe(START.tesla.cybercabDesignCapacity.value);
    expect(s.companies.auto.robotaxiFleet).toBeGreaterThan(fleet0 + 1e5);
    expect(capex).toBeCloseTo((START.tesla.cybercabDesignCapacity.value - c0) * CYBERCAB_CAPEX_PER_UNIT_YEAR, -3);
    expect(s.finance.pools.tesla).not.toBe(cash0);
    // Robotaxi 增量开始记收入
    expect(s.finance.books.today.robotaxi).toBeGreaterThan(0);
  });
  it('目标低于现产量时立刻降到目标', () => {
    // M4-C：Optimus 的产量从 companies 搬进 optimus 切片（调度方批准），由 stepOptimus 推进，读 s.optimus.perYear。
    const s = fresh();
    applyAction(s, { type: 'setUnitTarget', target: 'optimus', value: 100 });
    stepOptimus(s);
    expect(s.optimus.perYear).toBe(100);
  });
});

describe('薪酬方案 12 档', () => {
  it('市值门槛与经营目标都达到时解锁一档，加信誉、记日志', () => {
    const s = fresh();
    compDay(s);
    expect(s.companies.governance.compTiersUnlocked).toBe(0);
    s.finance.entities.tesla.marketCapUsd = TESLA_COMP_PLAN.marketCapMilestonesUsd[1] + 1;
    compDay(s);
    // 只有市值没有经营目标（起点 EBITDA 近似不到 500 亿）：不解锁
    const tiersWithCapOnly = s.companies.governance.compTiersUnlocked;
    s.companies.auto.cumDeliveries = TESLA_COMP_PLAN.productGoals.vehiclesDelivered;
    const cred0 = s.projects.credibility;
    compDay(s);
    expect(s.companies.governance.compTiersUnlocked).toBe(tiersWithCapOnly + 1);
    expect(s.projects.credibility).toBeCloseTo(cred0 + COMP_TIER_CREDIBILITY_GAIN, 9);
    expect(s.events.log.some((l) => l.text.includes('薪酬方案解锁'))).toBe(true);
  });
});

describe('合并', () => {
  it('选合并：抽隐藏的审查期（6–12 个月附近），期满并池并记日志', () => {
    const s = createInitialState(SEED);
    const d = s.events.pending!;
    expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: 'merge' })).toEqual({ ok: true });
    expect(isMergerReview(s)).toBe(true);
    const end = s.companies.governance.merger.reviewEndDay!;
    expect(end).toBeGreaterThan(MERGER_REVIEW_DAYS[0] * 0.6);
    expect(end).toBeLessThan(MERGER_REVIEW_DAYS[1] * 1.6);
    expect(s.events.log.some((l) => l.text.includes(String(end)))).toBe(false);
    const total = s.finance.pools.tesla + s.finance.pools.spacex;
    while (s.day < end) compDay(s);
    expect(s.finance.merged).toBe(false);
    compDay(s);
    expect(s.finance.merged).toBe(true);
    expect(s.companies.governance.merger.status).toBe('merged');
    expect(s.finance.pools.tesla).toBe(0);
    expect(s.finance.pools.group).toBeGreaterThan(0.5 * total);
  });
  it('同一种子抽到的审查期相同；不同种子一般不同', () => {
    const pick = (seed: number): number => {
      const s = createInitialState(seed);
      applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'merge' });
      return s.companies.governance.merger.reviewEndDay!;
    };
    expect(pick(1)).toBe(pick(1));
    expect(new Set([1, 2, 3, 4, 5].map(pick)).size).toBeGreaterThan(1);
  });
});
