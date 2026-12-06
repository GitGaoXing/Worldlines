import { describe, expect, it } from 'vitest';
import { START } from '../src/data/start2027';
import {
  CANCEL_RECOVERY, COMMIT_MIN_LEAD_DAYS, COMMIT_VALUATION_BOOST_MAX, CREDIBILITY_LATE_LOSS_MAX,
  CREDIBILITY_LATE_LOSS_PER_MONTH, DAYS_PER_YEAR, FUNDING_COST, FUNDING_SPEED, MILESTONE_DELAY_CREDIBILITY_COST,
  PROJECTS_AT_START, PROJECT_TEMPLATES, SLIP_FLOOR,
} from '../src/data/balance';
import { createInitialState, type GameState } from '../src/sim/state';
import { stepEconomy } from '../src/sim/economy';
import { applyAction } from '../src/sim/actions';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import {
  commitAggressiveness, hiringBoost, projectDailyCostUsd, projectEtaInterval, publicProgress, resolveProjectDecision,
  dataCenterShellCostPerW, routineSlipMedian, selfPowerCostPerW, slipRange, startProject, stepProjects, storageShareOfCost, templateCostUsd, valuationBoost,
  type Project,
} from '../src/sim/projects';

const SEED = 777;
const newState = (seed = SEED): GameState => {
  const s = createInitialState(seed, { worldLine: 'reference' });
  // 钱给足，让单元测试只看项目逻辑（资本计划的额度按现金储备放，现金越多额度越宽）。
  s.finance.pools.spacex = 1e13;
  s.finance.pools.tesla = 1e13;
  return s;
};

/** 推进一天：项目步进，再由经济结算（额度桶靠它每天续上；stepEconomy 末尾收账）。 */
function day(s: GameState): void {
  stepProjects(s);
  stepEconomy(s);
  s.day++;
}
function days(s: GameState, n: number): void { for (let i = 0; i < n; i++) day(s); }

const byTemplate = (s: GameState, t: string): Project => s.projects.list.find((p) => p.template === t && p.status === 'active')!;
const allDecisions = (s: GameState) => [s.events.pending, ...s.events.queue].filter((d) => d !== null).map((d) => d!);

describe('开局在建项目', () => {
  it('按 PROJECTS_AT_START 立项：进度折成工作量，已花的钱按比例记账，开工日前推；拖期系数在 90% 区间附近', () => {
    const s = createInitialState(SEED, { worldLine: 'reference' });
    expect(s.projects.list.length).toBe(PROJECTS_AT_START.length);
    PROJECTS_AT_START.forEach((a, i) => {
      const p = s.projects.list[i];
      expect(p.template).toBe(a.template);
      expect(p.workDays).toBeCloseTo(a.progress * p.plannedDays, 9);
      expect(p.spentUsd).toBeCloseTo(a.progress * p.costUsd, 3);
      expect(p.startDay).toBe(0 - Math.round(a.progress * p.plannedDays));
      expect(p.slip).toBeGreaterThanOrEqual(SLIP_FLOOR);
      const [lo, hi] = slipRange(PROJECT_TEMPLATES[a.template].slip);
      expect(p.slip).toBeGreaterThan(lo * 0.5);
      expect(p.slip).toBeLessThan(hi * 2);
      expect(p.trueDays).toBeCloseTo(p.plannedDays * p.slip, 9);
    });
    const dc = s.projects.list.find((p) => p.template === 'groundDataCenter')!;
    expect(dc.powerSource).toBe('self');
    expect(dc.costUsd).toBeCloseTo(templateCostUsd('groundDataCenter', dc.size, 'self'), 0);
    // 开局不扣现金：现金池仍是 START
    expect(s.finance.pools.spacex).toBe(START.spacex.cash.value);
    // 纯 JSON（没有 -0 之类的往返差异）；同一种子相同
    expect(JSON.parse(JSON.stringify(s.projects))).toEqual(s.projects);
    // 整个开局状态：JSON 往返后 toEqual（toEqual 区分 -0 与 0），且逐项没有 -0
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
    const negZero = (x: unknown): boolean =>
      Object.is(x, -0) || (typeof x === 'object' && x !== null && Object.values(x).some(negZero));
    expect(negZero(s)).toBe(false);
    for (const p of s.projects.list) expect(Object.is(p.startDay, -0)).toBe(false);
    expect(JSON.stringify(createInitialState(SEED, { worldLine: 'reference' }).projects)).toBe(JSON.stringify(s.projects));
  });
  it('自建电源的机房计划费用 = 机房 + 同功率的自建电源；计划费用 × routine 拖期中位数 = START 的现实造价', () => {
    const w = 1e9, med = routineSlipMedian();
    expect(med).toBeCloseTo(Math.sqrt(1.1 * 1.8), 12);
    expect(templateCostUsd('groundDataCenter', w, 'self') - templateCostUsd('groundDataCenter', w, 'grid')).toBeCloseTo((selfPowerCostPerW() * w) / med, 0);
    expect(templateCostUsd('selfPower', w) * med).toBeCloseTo(selfPowerCostPerW() * w, 0);
    expect(templateCostUsd('groundDataCenter', w, 'grid') * med).toBeCloseTo(dataCenterShellCostPerW() * w, 0);
    expect(templateCostUsd('starshipReflight', 7)).toBe(PROJECT_TEMPLATES.starshipReflight.costUsd);
  });
});

describe('立项', () => {
  it('不可重复的模板在建或已完工时拒绝；砍掉后可以重新立', () => {
    const s = newState();
    const r = applyAction(s, { type: 'startProject', template: 'starshipReflight', size: 1, powerSource: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/在建/);
    const p = byTemplate(s, 'starshipReflight');
    expect(applyAction(s, { type: 'cancelProject', projectId: p.id }).ok).toBe(true);
    expect(applyAction(s, { type: 'startProject', template: 'starshipReflight', size: 1, powerSource: null }).ok).toBe(true);
  });
  it('地面机房必须选供电方式', () => {
    const s = newState();
    expect(applyAction(s, { type: 'startProject', template: 'groundDataCenter', size: 1e9, powerSource: null }).ok).toBe(false);
    expect(applyAction(s, { type: 'startProject', template: 'groundDataCenter', size: 1e9, powerSource: 'grid' }).ok).toBe(true);
  });
  it('可重复的模板：完工过一次以后按 routine 抽拖期（明显比 mature 短）', () => {
    const s = newState();
    const first: number[] = [], later: number[] = [];
    for (let i = 0; i < 25; i++) first.push(startProject(s, 'launchPad', 1, null).slip);
    s.projects.list.find((p) => p.template === 'launchPad')!.status = 'done';
    for (let i = 0; i < 25; i++) later.push(startProject(s, 'launchPad', 1, null).slip);
    const med = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    expect(med(first)).toBeGreaterThan(2);
    expect(med(later)).toBeLessThan(2);
  });
});

describe('每日推进', () => {
  it('正常档：每天花一份日费用、进度 +1；加急：1.6 倍的钱、1.25 倍的进度；暂停：不花不动', () => {
    const s = newState();
    day(s); // 热身一天，额度桶续上
    const p = byTemplate(s, 'starshipReflight');
    const w0 = p.workDays, sp0 = p.spentUsd;
    days(s, 10);
    expect(p.workDays - w0).toBeCloseTo(10 * FUNDING_SPEED[2], 6);
    expect(p.spentUsd - sp0).toBeCloseTo(10 * (p.costUsd / p.plannedDays) * FUNDING_COST[2], 0);
    expect(applyAction(s, { type: 'setProjectFunding', projectId: p.id, level: 3 }).ok).toBe(true);
    const w1 = p.workDays, sp1 = p.spentUsd;
    days(s, 4);
    expect(p.workDays - w1).toBeCloseTo(4 * FUNDING_SPEED[3], 6);
    expect(p.spentUsd - sp1).toBeCloseTo(4 * projectDailyCostUsd(p), 0);
    applyAction(s, { type: 'setProjectFunding', projectId: p.id, level: 0 });
    const w2 = p.workDays, sp2 = p.spentUsd;
    days(s, 5);
    expect(p.workDays).toBe(w2);
    expect(p.spentUsd).toBe(sp2);
  });
  it('workDays 到真实工期即完工：进发件箱、记日志；第二天发件箱清空', () => {
    const s = newState();
    const p = byTemplate(s, 'starshipReflight');
    p.workDays = p.trueDays - 0.5;
    stepProjects(s);
    expect(p.status).toBe('done');
    expect(p.doneDay).toBe(s.day);
    expect(s.projects.completedToday).toEqual([p.id]);
    expect(s.events.log.some((l) => l.text.includes('完工'))).toBe(true);
    stepEconomy(s); s.day++;
    day(s);
    expect(s.projects.completedToday).toEqual([]);
  });
  it('自建电源里的储能部分记成 Tesla 的关联供货收入', () => {
    const s = newState();
    day(s);
    const p = startProject(s, 'selfPower', 1e9, null);
    const share = storageShareOfCost(p);
    expect(share).toBeCloseTo(0.3 / (START.world.gasPlantCostPerWatt.value + 0.3), 9);
    const st0 = s.finance.books.year.storage, sp0 = p.spentUsd;
    stepProjects(s);
    const spent = p.spentUsd - sp0;
    expect(spent).toBeGreaterThan(0);
    // 当天所有自建电源相关项目（含开局的自建电源机房）的储能部分都记账；这里至少包含新项目的那份
    expect(s.finance.books.year.storage - st0).toBeGreaterThanOrEqual(spent * share * (1 - 1e-9));
  });
});

describe('承诺与信誉', () => {
  it('承诺：提前量不够被拒绝；做出后估值和招聘提升；越激进系数越大', () => {
    const s = newState();
    const p = byTemplate(s, 'orbitalRefueling');
    expect(applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: s.day + COMMIT_MIN_LEAD_DAYS - 1 }).ok).toBe(false);
    const mid = Math.round(projectEtaInterval(s, p).mid);
    expect(commitAggressiveness(s, p, mid)).toBeCloseTo(0, 1);
    expect(commitAggressiveness(s, p, s.day + COMMIT_MIN_LEAD_DAYS)).toBeGreaterThan(0.5);
    expect(valuationBoost(s)).toBe(0);
    expect(applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: mid }).ok).toBe(true);
    expect(valuationBoost(s)).toBeGreaterThan(0);
    expect(valuationBoost(s)).toBeLessThanOrEqual(COMMIT_VALUATION_BOOST_MAX);
    expect(hiringBoost(s)).toBeGreaterThan(0);
    expect(applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: mid + 10 }).ok).toBe(false);
  });
  it('按期完工：信誉上升，承诺带来的估值提升消失', () => {
    const s = newState();
    const p = byTemplate(s, 'starshipReflight');
    applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: s.day + 100 });
    p.workDays = p.trueDays - 0.5;
    const c0 = s.projects.credibility;
    day(s);
    expect(p.commitment!.status).toBe('met');
    expect(s.projects.credibility).toBeGreaterThan(c0);
    expect(valuationBoost(s)).toBe(0);
  });
  it('逾期：过了承诺日先扣一个月的份，此后每满一个月再扣，累计不超过上限', () => {
    const s = newState();
    const p = byTemplate(s, 'orbitalRefueling');
    p.trueDays = 1e6; // 让它远远赶不上
    applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: s.day + COMMIT_MIN_LEAD_DAYS });
    s.projects.credibility = 100;
    days(s, COMMIT_MIN_LEAD_DAYS + 2); // 承诺日当天还不算逾期，过了承诺日的第一天才算
    expect(p.commitment!.status).toBe('missed');
    expect(100 - s.projects.credibility).toBeCloseTo(CREDIBILITY_LATE_LOSS_PER_MONTH, 9);
    days(s, Math.ceil(DAYS_PER_YEAR / 12) * 3);
    expect(100 - s.projects.credibility).toBeCloseTo(4 * CREDIBILITY_LATE_LOSS_PER_MONTH, 9);
    days(s, DAYS_PER_YEAR * 2);
    expect(100 - s.projects.credibility).toBeCloseTo(CREDIBILITY_LATE_LOSS_MAX, 9);
  });
  it('砍掉：收回已花费的一部分；有承诺的按永远逾期一次扣到上限', () => {
    const s = newState();
    const p = byTemplate(s, 'orbitalRefueling');
    days(s, 5);
    applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: s.day + 200 });
    s.projects.credibility = 80;
    const cash = s.finance.pools.spacex;
    expect(applyAction(s, { type: 'cancelProject', projectId: p.id }).ok).toBe(true);
    expect(p.status).toBe('cancelled');
    expect(s.finance.pools.spacex - cash).toBeCloseTo(p.spentUsd * CANCEL_RECOVERY, 0);
    expect(s.projects.credibility).toBeCloseTo(80 - CREDIBILITY_LATE_LOSS_MAX, 9);
    expect(applyAction(s, { type: 'cancelProject', projectId: p.id }).ok).toBe(false);
  });
});

describe('项目节点决策', () => {
  it('一次性的关键项目过半且没承诺：问要不要承诺；可重复且没承诺的不弹', () => {
    const s = newState();
    const p = byTemplate(s, 'starshipReflight');
    p.trueDays = p.plannedDays * 3;
    p.workDays = p.plannedDays * 0.5 - 0.5;
    const dc = byTemplate(s, 'groundDataCenter');
    dc.trueDays = dc.plannedDays * 3;
    dc.workDays = dc.plannedDays * 0.5 - 0.5;
    day(s);
    const ds = allDecisions(s).filter((d) => d.kind === 'projectMilestone');
    expect(ds.length).toBe(1);
    expect(ds[0].ref).toBe(p.id);
    expect(ds[0].defaultOptionId).toBe('skip');
    expect(ds[0].options.map((o) => o.id)).toEqual(['skip', 'commit', 'rush']);
    expect(resolveProjectDecision(s, ds[0], 'commit').ok).toBe(true);
    expect(p.commitment).not.toBeNull();
    // 只问一次
    days(s, 5);
    expect(allDecisions(s).filter((d) => d.kind === 'projectMilestone').length).toBe(1);
  });
  it('有承诺而公开区间上沿晚于承诺日：维持 / 加急 / 推迟承诺（确定地扣一点信誉）', () => {
    const s = newState();
    const p = byTemplate(s, 'orbitalRefueling');
    applyAction(s, { type: 'commitProject', projectId: p.id, dueDay: s.day + COMMIT_MIN_LEAD_DAYS + 5 });
    p.workDays = p.plannedDays * 0.5 - 0.5;
    day(s);
    const d = allDecisions(s).find((x) => x.kind === 'projectMilestone' && x.ref === p.id)!;
    expect(d.options.map((o) => o.id)).toEqual(['keep', 'rush', 'delay']);
    expect(d.defaultOptionId).toBe('keep');
    const c0 = s.projects.credibility, due0 = p.commitment!.dueDay;
    expect(resolveProjectDecision(s, d, 'delay').ok).toBe(true);
    expect(s.projects.credibility).toBeCloseTo(c0 - MILESTONE_DELAY_CREDIBILITY_COST, 9);
    expect(p.commitment!.dueDay).toBeGreaterThan(due0);
    expect(p.commitment!.dueDay).toBeGreaterThanOrEqual(Math.ceil(projectEtaInterval(s, p).hi) - 1);
    // 加急
    expect(resolveProjectDecision(s, d, 'rush').ok).toBe(true);
    expect(p.funding).toBe(3);
  });
  it('已经在加急档：两种节点决策都不再给“加急”选项', () => {
    const s = newState();
    const p = byTemplate(s, 'starshipReflight');
    p.funding = 3;
    p.trueDays = p.plannedDays * 3;
    p.workDays = p.plannedDays * 0.5 - 0.5;
    day(s);
    const d1 = allDecisions(s).find((x) => x.kind === 'projectMilestone' && x.ref === p.id)!;
    expect(d1.options.map((o) => o.id)).toEqual(['skip', 'commit']);
    expect(JSON.stringify(d1)).not.toMatch(/加急/);

    const s2 = newState();
    const q = byTemplate(s2, 'orbitalRefueling');
    q.funding = 3;
    applyAction(s2, { type: 'commitProject', projectId: q.id, dueDay: s2.day + COMMIT_MIN_LEAD_DAYS + 5 });
    q.workDays = q.plannedDays * 0.5 - 0.5;
    day(s2);
    const d2 = allDecisions(s2).find((x) => x.kind === 'projectMilestone' && x.ref === q.id)!;
    expect(d2.options.map((o) => o.id)).toEqual(['keep', 'delay']);
  });
  it('公开信息不泄露隐藏量：日志、决策文字里没有拖期系数或真实工期', () => {
    const s = newState();
    for (const p of s.projects.list) p.workDays = Math.max(p.workDays, p.plannedDays * 0.5 - 0.5);
    days(s, 3);
    const text = JSON.stringify([s.events.log, allDecisions(s)]);
    expect(text).not.toMatch(/slip|trueDays/);
    for (const p of s.projects.list) {
      expect(text).not.toContain(p.slip.toFixed(2));
      expect(text).not.toContain(String(Math.round(p.trueDays)) + ' 天');
    }
    for (const p of s.projects.list) expect(publicProgress(p)).toBeLessThanOrEqual(0.99);
  });
});

describe('长跑（走 tick）', () => {
  it('参考世界线两年：每天检查不变量不破；同一种子两次结果逐位相同', () => {
    const run = (): string => {
      const s = createInitialState(SEED, { worldLine: 'reference' });
      advance(s, DAYS_PER_YEAR * 2, { policy: defaultPolicy, ctx: { checkInvariants: true } });
      expect(s.day).toBe(DAYS_PER_YEAR * 2);
      return JSON.stringify(s);
    };
    expect(run()).toBe(run());
  });
});
