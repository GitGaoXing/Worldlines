// 调度员（src/sim/dispatcher.ts）与默认策略的按业务域拆分（src/sim/policy.ts），M3 实现包 D。
import { describe, expect, it } from 'vitest';
import { ALIGNMENT_INCIDENT_RISK, DAYS_PER_YEAR, DISPATCHER_INTERVAL_DAYS } from '../src/data/balance';
import { TECH_NODES, type TechFlag } from '../src/data/tech';
import { applyAction, type Action, type ActionLogEntry, type ActionType } from '../src/sim/actions';
import { DELEGATION_DOMAINS, DOMAIN_ACTION_TYPES, domainUnavailableReason, type DelegationDomain } from '../src/sim/oversight';
import { answerDefaultsPolicy, DOMAIN_POLICIES, defaultPolicy } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { recomputeTechEffects } from '../src/sim/tech';
import { advance, replay, stepDayInPlace } from '../src/sim/tick';

const json = (s: GameState): string => JSON.stringify(s);

function started(seed = 1): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

function unlock(s: GameState, ...flags: TechFlag[]): void {
  for (const f of flags) {
    const n = TECH_NODES.find((x) => x.unlocks.includes(f));
    if (n && !s.tech.done.includes(n.id)) s.tech.done.push(n.id);
  }
  recomputeTechEffects(s);
  for (const f of flags) s.tech.flags[f] = true;
}

function withoutOversight(s: GameState): string {
  const { oversight: _o, ...rest } = s;
  return JSON.stringify(rest);
}

/** 直接把委托写进状态（不经过行动，免得行动计数不同）。 */
function setDelegated(s: GameState, ...domains: DelegationDomain[]): void {
  for (const d of domains) s.oversight.delegations[d] = { autonomy: 1, sinceDay: s.day, lastRunDay: null };
}

/** 手动执行一个域的日常操作（与调度员一样只放行本域的行动类型）。 */
function runDomainByHand(s: GameState, d: DelegationDomain): void {
  for (const a of DOMAIN_POLICIES[d](s)) if (DOMAIN_ACTION_TYPES[d].includes(a.type)) applyAction(s, a);
}

const FINANCE_TYPES: readonly ActionType[] = ['setCapitalAllocation', 'raiseEquity', 'issueDebt', 'repayDebt', 'relatedPartyTransfer'];
/** 永远归玩家、不属于任何业务域的其余行动（M3 第二波：预测题的概率、研究支出、监督预算、委托本身）。 */
const PLAYER_TYPES: readonly ActionType[] = ['answerForecast', 'setResearchSpend', 'setOversightBudget', 'setDelegation'];
/** M2 默认策略里日常操作的先后（发射计划 → 卫星 → 立项 → 芯片 → 算力分配 → 自动研究）。 */
const M2_ORDER: Readonly<Partial<Record<ActionType, number>>> = {
  setLaunchPlan: 0, setSatelliteDesign: 1, setSatelliteProduction: 2, startProject: 3, setProjectFunding: 3, setChipOrders: 4,
  setComputeAllocation: 5, setResearchQueue: 6,
};

/**
 * 用默认策略跑一整段阶段一，每个询问日（先答完决策）把状态交给 visit。返回进入阶段二的日子（没到为 null）。
 * 只在询问日应用日常操作（决策日只答决策），足够产生各种真实的状态。
 */
function walkPhase1(seed: number, visit: (s: GameState) => void, maxDays = 8 * DAYS_PER_YEAR): number | null {
  const s = started(seed);
  while (s.day < maxDays && s.phase.current === 1) {
    for (let k = 0; k < 16 && s.events.pending !== null; k++) {
      // 预测题用 answerForecast 回答（M3 第二波），不答就一直待决
      for (const a of defaultPolicy(s)) if (a.type === 'answerDecision' || a.type === 'answerForecast') applyAction(s, a);
    }
    if (s.day % DISPATCHER_INTERVAL_DAYS === 0) {
      visit(s);
      for (const a of defaultPolicy(s)) applyAction(s, a);
    }
    stepDayInPlace(s);
  }
  return s.phase.current >= 2 ? s.day : null;
}

describe('默认策略按业务域拆分', () => {
  it('默认策略的日常操作 = 各域函数按 M2 的顺序拼接；每个行动恰好属于一个域；已委托的域被跳过', () => {
    let points = 0, nonEmpty = 0;
    const perDomain: Record<string, number> = {};
    walkPhase1(1, (s) => {
      points++;
      const all = defaultPolicy(s);
      const routine = all.filter((a) => a.type !== 'answerDecision' && !FINANCE_TYPES.includes(a.type) && !PLAYER_TYPES.includes(a.type));
      for (const a of routine) {
        expect(DELEGATION_DOMAINS.filter((d) => DOMAIN_ACTION_TYPES[d].includes(a.type)).length, a.type).toBe(1);
      }
      for (const d of DELEGATION_DOMAINS) {
        const mine = DOMAIN_POLICIES[d](s);
        expect(routine.filter((a) => DOMAIN_ACTION_TYPES[d].includes(a.type)), `第 ${s.day} 天 ${d}`).toEqual(mine);
        for (const a of mine) expect(DOMAIN_ACTION_TYPES[d]).toContain(a.type);
        perDomain[d] = (perDomain[d] ?? 0) + mine.length;
      }
      const ranks = routine.map((a) => M2_ORDER[a.type] ?? -1);
      for (let i = 1; i < ranks.length; i++) expect(ranks[i]).toBeGreaterThanOrEqual(ranks[i - 1]);
      if (routine.length > 0) {
        nonEmpty++;
        // 委托出发射排程与生产配置：默认策略不再发这两个域的行动，其余不变（有了委托才补监督预算，那一条另算）
        const t = cloneState(s);
        setDelegated(t, 'launchOps', 'production');
        const skip = [...DOMAIN_ACTION_TYPES.launchOps, ...DOMAIN_ACTION_TYPES.production];
        expect(defaultPolicy(t).filter((a) => a.type !== 'setOversightBudget')).toEqual(all.filter((a) => !skip.includes(a.type)));
        expect(all.some((a) => a.type === 'setOversightBudget')).toBe(false);
      }
    });
    expect(points).toBeGreaterThan(150);
    expect(nonEmpty).toBeGreaterThan(30);
    // 四个域在阶段一里都真的发过行动（自动研究从第二波起排研究队列）；算力分配的规则阶段一不生效（调度方 R-7）
    expect(perDomain.launchOps).toBeGreaterThan(0);
    expect(perDomain.production).toBeGreaterThan(0);
    expect(perDomain.buildout).toBeGreaterThan(0);
    expect(perDomain.autoResearch).toBeGreaterThan(0);
    expect(perDomain.computeAlloc).toBe(0);
  });

  it('域函数是纯函数：不改状态，同一状态两次结果相同', () => {
    const s = started(2);
    advance(s, 300, { policy: defaultPolicy });
    const before = json(s);
    for (const d of DELEGATION_DOMAINS) expect(DOMAIN_POLICIES[d](s)).toEqual(DOMAIN_POLICIES[d](s));
    expect(json(s)).toBe(before);
  });
});

describe('调度员：每日步进的第 0 步', () => {
  /** 阶段一里每个域各取几个“这个域有事可做”的询问日状态。 */
  function samples(seed = 1, perDomain = 3): Record<'launchOps' | 'production' | 'buildout', GameState[]> {
    const out = { launchOps: [] as GameState[], production: [] as GameState[], buildout: [] as GameState[] };
    walkPhase1(seed, (s) => {
      for (const d of ['launchOps', 'production', 'buildout'] as const) {
        if (out[d].length < perDomain && DOMAIN_POLICIES[d](s).length > 0 && s.events.pending === null) out[d].push(cloneState(s));
      }
    });
    return out;
  }
  const sampled = samples();

  it('委托一个域：询问日的第 0 步与玩家在这天开始时手动执行这个域的日常操作逐位相同（监督切片以外）', () => {
    for (const d of ['launchOps', 'production', 'buildout'] as const) {
      expect(sampled[d].length, d).toBe(3);
      for (const base of sampled[d]) {
        unlock(base, 'dispatcher');
        const a = cloneState(base), b = cloneState(base);
        setDelegated(a, d);
        stepDayInPlace(a);
        runDomainByHand(b, d);
        stepDayInPlace(b);
        expect(withoutOversight(a), `${d} 第 ${base.day} 天`).toBe(withoutOversight(b));
        expect(withoutOversight(a)).not.toBe(withoutOversight((() => { const c = cloneState(base); stepDayInPlace(c); return c; })()));
        expect(a.oversight.delegations[d].lastRunDay).toBe(base.day);
      }
    }
  });

  it('委托多个域：按业务域的顺序逐个执行，后一个域看到前一个域生效后的状态', () => {
    const base = sampled.buildout[0];
    const doms: DelegationDomain[] = ['launchOps', 'production', 'buildout'];
    const a = cloneState(base), b = cloneState(base);
    setDelegated(a, ...doms);
    stepDayInPlace(a);
    for (const d of DELEGATION_DOMAINS) if (doms.includes(d)) runDomainByHand(b, d);
    stepDayInPlace(b);
    expect(withoutOversight(a)).toBe(withoutOversight(b));
    for (const d of doms) expect(a.oversight.delegations[d].lastRunDay).toBe(base.day);
    expect(a.oversight.delegations.computeAlloc.lastRunDay).toBeNull();
  });

  it('不在询问日什么都不做', () => {
    const base = cloneState(sampled.launchOps[0]);
    stepDayInPlace(base); // 询问日的第二天
    expect(base.day % DISPATCHER_INTERVAL_DAYS).not.toBe(0);
    const a = cloneState(base), b = cloneState(base);
    setDelegated(a, ...DELEGATION_DOMAINS);
    stepDayInPlace(a);
    stepDayInPlace(b);
    expect(withoutOversight(a)).toBe(withoutOversight(b));
    for (const d of DELEGATION_DOMAINS) expect(a.oversight.delegations[d].lastRunDay).toBeNull();
  });

  it('调度员的行动不进回放日志；按日志重放逐位复现', () => {
    const initial = started(3);
    unlock(initial, 'dispatcher');
    const s = cloneState(initial);
    const log: ActionLogEntry[] = [];
    for (const d of ['launchOps', 'production', 'buildout'] as const) {
      const a: Action = { type: 'setDelegation', domain: d, autonomy: 2 };
      expect(applyAction(s, a).ok).toBe(true);
      log.push({ day: s.day, action: a });
    }
    advance(s, 500, { policy: answerDefaultsPolicy, log });
    expect(log.every((e) => e.action.type === 'answerDecision' || e.action.type === 'setDelegation')).toBe(true);
    expect(s.stats.actionsApplied).toBeGreaterThan(log.length + 10); // 调度员做了不少事，但都不在日志里
    expect(s.orbital.lineCapacityPerYear).toBeGreaterThan(0);
    expect(json(replay(initial, log, s.day))).toBe(json(s));
  });

  it('阶段一开放的四个域全部委托（建议后执行，不超容量）：自动玩家只答决策和融资，阶段一照样能过，用时与不委托相近', () => {
    const base = walkPhase1(1, () => {});
    const open = DELEGATION_DOMAINS.filter((d) => domainUnavailableReason(started(1), d) === null);
    expect(open.length).toBe(DELEGATION_DOMAINS.length - 2); // 阶段一关着“算力分配”和（M5 地基起）“深空作业”
    const run = (): GameState => {
      const s = started(1);
      unlock(s, 'dispatcher', 'autoResearch');
      for (const d of open) expect(applyAction(s, { type: 'setDelegation', domain: d, autonomy: 1 }).ok).toBe(true);
      expect(applyAction(s, { type: 'setDelegation', domain: 'computeAlloc', autonomy: 1 }).ok).toBe(false);
      advance(s, 8 * DAYS_PER_YEAR, { policy: defaultPolicy, stopAtPhase: 2 });
      return s;
    };
    const s = run();
    expect(s.phase.current).toBe(2);
    expect(base).not.toBeNull();
    expect(Math.abs(s.day - base!) / base!).toBeLessThan(0.2);
    // M5 D5a：有人看管的委托也有一点看不住（miss(Δ) > 0；越过研发自动化后 Δ > 0），风险不再恰好是 0，但远在事故线以下
    expect(s.oversight.risk).toBeLessThan(ALIGNMENT_INCIDENT_RISK);
    expect(s.oversight.incidents).toBe(0);
    expect(json(run())).toBe(json(s));
  });

  it('阶段二：“算力分配”可以委托；询问日的第 0 步与玩家手动执行这个域的日常操作逐位相同（监督切片以外）', () => {
    const base = started(1);
    base.phase.current = 2;
    base.phase.enteredDay[2] = base.day;
    unlock(base, 'dispatcher');
    expect(applyAction(cloneState(base), { type: 'setDelegation', domain: 'computeAlloc', autonomy: 1 }).ok).toBe(true);
    // 走到下一个询问日（决策按默认选项答），让阶段二的算力读数先算出来
    const answer = (x: GameState): void => { for (let k = 0; k < 16 && x.events.pending !== null; k++) for (const a of answerDefaultsPolicy(x)) applyAction(x, a); };
    do { answer(base); stepDayInPlace(base); answer(base); } while (base.day % DISPATCHER_INTERVAL_DAYS !== 0);
    base.compute.alloc = { lease: 0, serve: 0, train: 1 }; // 离规则的目标足够远：这个域一定有事可做
    expect(DOMAIN_POLICIES.computeAlloc(base).map((a) => a.type)).toEqual(['setComputeAllocation']);
    const a = cloneState(base), b = cloneState(base);
    setDelegated(a, 'computeAlloc');
    stepDayInPlace(a);
    runDomainByHand(b, 'computeAlloc');
    stepDayInPlace(b);
    expect(a.oversight.delegations.computeAlloc.lastRunDay).toBe(base.day);
    expect(withoutOversight(a)).toBe(withoutOversight(b));
    expect(a.compute.alloc).not.toEqual({ lease: 0, serve: 0, train: 1 });
  });
});
