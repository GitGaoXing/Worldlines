// 监督容量、对齐风险与对齐事故（src/sim/oversight.ts，M3 实现包 D）。
import { describe, expect, it } from 'vitest';
import {
  ALIGN_RISK_CAP_FLOOR, ALIGN_RISK_GAIN, ALIGN_RISK_RELAX_PER_WEEK, ALIGNMENT_BRINK_RISK, ALIGNMENT_INCIDENT_RISK, AUTORESEARCH_LOAD_EXP,
  AUTORESEARCH_SHARE_BY_AUTONOMY, DAYS_PER_YEAR, DELEGATION_SLOTS_BY_AUTONOMY, GOVERNANCE_SLOTS_PER_BUSD_YEAR, INCIDENT_AUDIT_RISK_DROP,
  INCIDENT_CREDIBILITY_LOSS, INCIDENT_REVOKE_RISK_DROP, INCIDENT_SEVERITY_BY_AUTONOMY, INCIDENT_THROTTLE_RISK_DROP, INCIDENT_THROTTLE_TO,
  NEURALINK_OVERSIGHT_MULT, NEURALINK_OVERSIGHT_SLOTS_ADD, NEURALINK_START_LEVEL, OVERSIGHT_BUDGET_STEP_USD, OVERSIGHT_FOUNDER_SLOTS,
} from '../src/data/balance';
import { AMDAHL_AT_AR } from '../src/data/priors';
import { TECH_NODES, type TechFlag } from '../src/data/tech';
import { applyAction, type Action } from '../src/sim/actions';
import { stepDispatcher } from '../src/sim/dispatcher';
import { cashOf } from '../src/sim/economy';
import { stepEndings } from '../src/sim/meta';
import { checkInvariants } from '../src/sim/invariants';
import {
  DELEGATION_DOMAINS, autoResearchLoadFactor, autoResearchSlots, capacityWithGovernance, domainSlots, domainSlotsAt, domainStalled,
  domainUnavailableReason, governanceBudgetForCapacity, initOversight, makeAlignmentIncidentDecision, neuralinkLevel, oversightCapacity,
  oversightUsage, pastResearchAutomation, researchAmplification, riskEquilibrium, stepOversight, type Autonomy, type DelegationDomain,
} from '../src/sim/oversight';
import { autoResearchMultiplier, publicResearchParams } from '../src/sim/research';
import { answerDefaultsPolicy, defaultPolicy, type Policy } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { recomputeTechEffects } from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';

const json = (s: GameState): string => JSON.stringify(s);

/** 开局（参考世界线）并按默认选项答掉合并决策（不合并）。 */
function started(seed = 3): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 把解锁这些标志的科技节点记成已完成（节点表里没有时直接置标志）。 */
function unlock(s: GameState, ...flags: TechFlag[]): void {
  for (const f of flags) {
    const n = TECH_NODES.find((x) => x.unlocks.includes(f));
    if (n && !s.tech.done.includes(n.id)) s.tech.done.push(n.id);
  }
  recomputeTechEffects(s);
  for (const f of flags) s.tech.flags[f] = true;
}

function delegate(s: GameState, autonomy: Autonomy, ...domains: DelegationDomain[]): void {
  for (const d of domains) expect(applyAction(s, { type: 'setDelegation', domain: d, autonomy }).ok, d).toBe(true);
}

/** 除了 oversight 切片以外的全部状态（比较“别的切片一位不动”）。 */
function withoutOversight(s: GameState): string {
  const { oversight: _o, ...rest } = s;
  return JSON.stringify(rest);
}

/** 对齐事故答指定选项、其余决策答默认选项的策略。 */
const answerIncidentWith = (optionId: string): Policy => (s) => {
  const d = s.events.pending;
  if (d === null) return [];
  return [{ type: 'answerDecision', decisionId: d.id, optionId: d.kind === 'alignmentIncident' ? optionId : d.defaultOptionId }];
};

/** 开放委托的三个常规业务域（“算力分配”阶段一不开放）按“完全自主”委托：占 6 格，开局容量 4 格，无人看管 2 格。 */
const OPEN_ROUTINE_DOMAINS: DelegationDomain[] = ['launchOps', 'production', 'buildout'];
function overDelegated(seed = 3): GameState {
  const s = started(seed);
  unlock(s, 'dispatcher');
  delegate(s, 3, ...OPEN_ROUTINE_DOMAINS);
  return s;
}

/**
 * 把玩家的 Grok 推到研发自动化之后 dG 个量级：研发自动化在日志里公开，季度快照的前沿与玩家同高（上限放开，玩家的倍数只由自己的
 * 能力决定）。G5 起玩家这一侧只读公开量（公开参数的 G_AR、events.announced、markets.snapshot）。
 */
function pastAR(s: GameState, dG: number): void {
  if (!s.events.announced.includes('ms:AR')) s.events.announced.push('ms:AR');
  s.grok.G = publicResearchParams().G_AR + dG;
  s.markets.snapshot.G = s.grok.G;
}

describe('监督容量', () => {
  it('开局：创始人 3 格 + Neuralink 起始等级的加成', () => {
    const s = started();
    expect(neuralinkLevel(s)).toBe(NEURALINK_START_LEVEL);
    expect(oversightCapacity(s)).toBe(OVERSIGHT_FOUNDER_SLOTS + NEURALINK_OVERSIGHT_SLOTS_ADD[NEURALINK_START_LEVEL]);
    stepDayInPlace(s);
    expect(s.oversight.capacitySlots).toBe(oversightCapacity(s));
  });

  it('治理团队按实际花到的预算加格；没钱时花不到就不加', () => {
    const s = started();
    const base = oversightCapacity(s);
    expect(applyAction(s, { type: 'setOversightBudget', governanceUsdPerYear: 4e9, safetyUsdPerYear: 0 }).ok).toBe(true);
    const poor = cloneState(s);
    stepDayInPlace(s);
    expect(s.oversight.governanceFundedPerYear).toBeCloseTo(4e9, 0);
    expect(s.oversight.capacitySlots).toBeCloseTo(base + 4 * GOVERNANCE_SLOTS_PER_BUSD_YEAR, 9);
    poor.finance.pools.spacex = 0; // 单独跑这一步（整天推进的话，前面的经营收入会先进账）
    stepOversight(poor);
    expect(poor.oversight.governanceFundedPerYear).toBe(0);
    expect(poor.oversight.capacitySlots).toBe(base);
  });

  it('科技加成加格；Neuralink 2 级 +2 格，3 级 ×10', () => {
    const s = started();
    const base = OVERSIGHT_FOUNDER_SLOTS;
    s.tech.bonuses.oversightSlots = 3;
    expect(oversightCapacity(s)).toBe(base + 3 + NEURALINK_OVERSIGHT_SLOTS_ADD[1]);
    s.tech.flags.neuralinkL2 = true;
    expect(neuralinkLevel(s)).toBe(2);
    expect(oversightCapacity(s)).toBe(base + 3 + NEURALINK_OVERSIGHT_SLOTS_ADD[2]);
    s.tech.flags.neuralinkL3 = true;
    expect(oversightCapacity(s)).toBe((base + 3 + NEURALINK_OVERSIGHT_SLOTS_ADD[3]) * NEURALINK_OVERSIGHT_MULT[3]);
  });
});

describe('监督占用', () => {
  it('每个委托的域按自主程度占格；收回就不占', () => {
    const s = started();
    unlock(s, 'dispatcher');
    expect(oversightUsage(s)).toBe(0);
    for (const a of [1, 2, 3] as const) {
      delegate(s, a, 'launchOps');
      expect(domainSlots(s, 'launchOps')).toBe(DELEGATION_SLOTS_BY_AUTONOMY[a]);
    }
    delegate(s, 1, 'buildout');
    expect(oversightUsage(s)).toBe(DELEGATION_SLOTS_BY_AUTONOMY[3] + DELEGATION_SLOTS_BY_AUTONOMY[1]);
    delegate(s, 0, 'launchOps', 'buildout');
    expect(oversightUsage(s)).toBe(0);
  });

  it('自动研究：按限速比例少占；越过研发自动化以后随研发放大倍数上涨', () => {
    const s = started();
    unlock(s, 'dispatcher', 'autoResearch');
    delegate(s, 2, 'autoResearch');
    const base = DELEGATION_SLOTS_BY_AUTONOMY[2];
    expect(pastResearchAutomation(s)).toBe(false);
    expect(autoResearchLoadFactor(s)).toBe(1);
    expect(domainSlots(s, 'autoResearch')).toBe(base);
    expect(applyAction(s, { type: 'setResearchThrottle', throttle: 0.5 }).ok).toBe(true);
    expect(domainSlots(s, 'autoResearch')).toBe(base * 0.5);

    // 研发自动化在日志里公开了，但玩家自己的 Grok 还没到：放大倍数在研发自动化那一点以下，不放大
    // （季度快照的前沿抬到 G_AR + 2，上限放开，玩家的倍数只由自己的能力决定）
    const G_AR = publicResearchParams().G_AR;
    s.events.announced.push('ms:AR');
    s.markets.snapshot.G = G_AR + 2;
    s.grok.G = G_AR - 0.3;
    expect(pastResearchAutomation(s)).toBe(true);
    expect(researchAmplification(s)).toBeLessThan(AMDAHL_AT_AR);
    expect(autoResearchLoadFactor(s)).toBe(1);

    // 玩家越过研发自动化一个量级：常规自主拿到 (m / m_AR)^0.8 倍，占用按它的 AUTORESEARCH_LOAD_EXP 次方上涨（限速之前）
    s.grok.G = G_AR + 1;
    const r1 = researchAmplification(s) / AMDAHL_AT_AR;
    expect(r1).toBeGreaterThan(10);
    const f1 = autoResearchLoadFactor(s);
    expect(f1).toBeCloseTo(Math.pow(Math.pow(r1, AUTORESEARCH_SHARE_BY_AUTONOMY[2]), AUTORESEARCH_LOAD_EXP), 9);
    expect(f1).toBeGreaterThan(2);
    expect(domainSlots(s, 'autoResearch')).toBeCloseTo(base * 0.5 * f1, 12);
    s.grok.G = G_AR + 2;
    expect(autoResearchLoadFactor(s)).toBeGreaterThan(f1 * 2);

    // G5（R-33）：只认日志里公开的里程碑。没公开时玩家自己越过也不算，倍数夹在研发自动化那一点；世界层的记录不算数
    s.events.announced = s.events.announced.filter((k) => k !== 'ms:AR');
    s.world.state.ms.AR = s.world.reading.t;
    expect(pastResearchAutomation(s)).toBe(false);
    expect(researchAmplification(s)).toBeLessThanOrEqual(AMDAHL_AT_AR);
    expect(autoResearchLoadFactor(s)).toBe(1);
  });

  it('自动研究：各档的负荷倍数按这一档拿到的放大倍数算（限速之前）；占格 = 基准 × 限速 × 负荷；限速不改负荷倍数', () => {
    const s = started();
    unlock(s, 'dispatcher', 'autoResearch');
    // 研发自动化之前：各档负荷都是 1，占格就是基准 × 限速
    s.oversight.researchThrottle = 0.4;
    for (const a of [1, 2, 3]) {
      expect(autoResearchLoadFactor(s, a)).toBe(1);
      expect(autoResearchSlots(s, a)).toBe(DELEGATION_SLOTS_BY_AUTONOMY[a] * 0.4);
    }
    pastAR(s, 1);
    const m = researchAmplification(s);
    expect(m).toBeGreaterThan(AMDAHL_AT_AR);
    const loads = [1, 2, 3].map((a) => autoResearchLoadFactor(s, a));
    for (const [i, a] of [1, 2, 3].entries()) {
      const mDeleg = autoResearchMultiplier(m, a, 1);
      expect(loads[i]).toBeCloseTo(Math.pow(mDeleg / AMDAHL_AT_AR, AUTORESEARCH_LOAD_EXP), 9);
      expect(autoResearchSlots(s, a)).toBeCloseTo(DELEGATION_SLOTS_BY_AUTONOMY[a] * 0.4 * loads[i], 12);
      expect(domainSlotsAt(s, 'autoResearch', a)).toBe(autoResearchSlots(s, a));
    }
    // 档位越高拿得越多，负荷也越大；完全自主的负荷就是 (m / m_AR)^指数
    expect(loads[0]).toBeLessThan(loads[1]);
    expect(loads[1]).toBeLessThan(loads[2]);
    expect(loads[2]).toBeCloseTo(Math.pow(m / AMDAHL_AT_AR, AUTORESEARCH_LOAD_EXP), 9);
    // 限速只按比例少占，不改负荷倍数
    s.oversight.researchThrottle = 1;
    for (const [i, a] of [1, 2, 3].entries()) expect(autoResearchLoadFactor(s, a)).toBe(loads[i]);
    // 0 档不占格；其余业务域各档是基准格数
    expect(autoResearchSlots(s, 0)).toBe(0);
    for (const a of [0, 1, 2, 3]) expect(domainSlotsAt(s, 'launchOps', a)).toBe(DELEGATION_SLOTS_BY_AUTONOMY[a]);
  });

  it('“算力分配”阶段一关闭：委托被拒（中文原因“要到阶段二”），收回总是允许；旧存档里已经委托的照常占格，直到收回', () => {
    const s = started();
    unlock(s, 'dispatcher');
    const reason = domainUnavailableReason(s, 'computeAlloc');
    expect(reason).toContain('要到阶段二');
    // “深空作业”（M5 地基）要到阶段四，另有测试
    for (const d of DELEGATION_DOMAINS) if (d !== 'computeAlloc' && d !== 'deepSpace') expect(domainUnavailableReason(s, d), d).toBeNull();
    for (const a of [1, 2, 3] as const) {
      expect(applyAction(s, { type: 'setDelegation', domain: 'computeAlloc', autonomy: a })).toEqual({ ok: false, code: 'blocked', message: reason });
    }
    expect(s.oversight.delegations.computeAlloc.autonomy).toBe(0);
    expect(applyAction(s, { type: 'setDelegation', domain: 'computeAlloc', autonomy: 0 }).ok).toBe(true);
    // 旧存档：已经委托着
    s.oversight.delegations.computeAlloc = { autonomy: 2, sinceDay: 0, lastRunDay: null };
    expect(domainSlots(s, 'computeAlloc')).toBe(DELEGATION_SLOTS_BY_AUTONOMY[2]);
    expect(applyAction(s, { type: 'setDelegation', domain: 'computeAlloc', autonomy: 0 }).ok).toBe(true);
    expect(domainSlots(s, 'computeAlloc')).toBe(0);
  });

  it('“算力分配”阶段二开放：五个域都可以委托，按档位占格；没研究出调度员时照样被拒', () => {
    const s = started();
    s.phase.current = 2;
    s.phase.enteredDay[2] = s.day;
    for (const d of DELEGATION_DOMAINS) if (d !== 'deepSpace') expect(domainUnavailableReason(s, d), d).toBeNull(); // 深空作业要到阶段四（M5 地基）
    expect(applyAction(s, { type: 'setDelegation', domain: 'computeAlloc', autonomy: 2 })).toEqual({ ok: false, code: 'blocked', message: '还没有研究“调度员”，不能把业务交给 Grok' });
    unlock(s, 'dispatcher');
    for (const a of [1, 2, 3] as const) {
      expect(applyAction(s, { type: 'setDelegation', domain: 'computeAlloc', autonomy: a }).ok).toBe(true);
      expect(s.oversight.delegations.computeAlloc.autonomy).toBe(a);
      expect(domainSlots(s, 'computeAlloc')).toBe(DELEGATION_SLOTS_BY_AUTONOMY[a]);
    }
  });

  it('治理预算与容量互为反函数：capacityWithGovernance 与 oversightCapacity 同式；governanceBudgetForCapacity 按步长向上取整', () => {
    const s = started();
    s.oversight.governanceFundedPerYear = 3e9;
    expect(capacityWithGovernance(s, 3e9)).toBe(oversightCapacity(s));
    const base = capacityWithGovernance(s, 0);
    expect(governanceBudgetForCapacity(s, base)).toBe(0);
    expect(governanceBudgetForCapacity(s, base - 1)).toBe(0);
    const g = governanceBudgetForCapacity(s, base + 1.3);
    expect(g % OVERSIGHT_BUDGET_STEP_USD).toBe(0);
    expect(capacityWithGovernance(s, g)).toBeGreaterThanOrEqual(base + 1.3);
    expect(capacityWithGovernance(s, g - OVERSIGHT_BUDGET_STEP_USD)).toBeLessThan(base + 1.3);
  });
});

describe('对齐风险', () => {
  // M5 D5a 改写（D5b 3.2.4）：风险不再按无人看管的格数线性累积、按安全研究预算线性回落，而是每天向平衡点 r* 指数松弛；
  // 研发自动化之前能力系数只有 0.3，r* = 2.5 × 0.3 × 看不住占比。安全研究改为加快对齐追赶（研发自动化之前 Δ = 0，不起作用）。
  it('风险每天向平衡点 r* 滚动（r* + (r − r*)·e^(−0.04/7)）；研发自动化之前 r* = 0.75 × 看不住占比；收回委托后按同一速率回落，不跳到 0', () => {
    const s = overDelegated();
    advance(s, 7, { policy: answerDefaultsPolicy, ctx: { checkInvariants: true } });
    const o = s.oversight;
    expect(o.usedSlots).toBe(OPEN_ROUTINE_DOMAINS.length * DELEGATION_SLOTS_BY_AUTONOMY[3]);
    expect(o.capacitySlots).toBe(oversightCapacity(s));
    expect(o.unsupervisedSlots).toBeCloseTo(o.usedSlots - o.capacitySlots, 12);
    expect(o.capabilityOOM).toBe(0);
    const rs = riskEquilibrium(s);
    expect(rs).toBeCloseTo(ALIGN_RISK_GAIN * ALIGN_RISK_CAP_FLOOR * o.exposureShare, 12);
    expect(rs).toBeGreaterThan(0);
    expect(o.risk).toBeCloseTo(rs * (1 - Math.exp(-ALIGN_RISK_RELAX_PER_WEEK)), 12);
    expect(o.peakRisk).toBe(o.risk);
    expect(o.maxUnsupervisedShare).toBeCloseTo(o.unsupervisedSlots / o.usedSlots, 12);

    // 收回委托：看不住占比 0、r* = 0，风险一周回落 e^(−0.04)；加安全研究预算不直接扣风险
    delegate(s, 0, ...OPEN_ROUTINE_DOMAINS);
    const before = o.risk;
    expect(applyAction(s, { type: 'setOversightBudget', governanceUsdPerYear: 0, safetyUsdPerYear: 2e9 }).ok).toBe(true);
    advance(s, 7, { policy: answerDefaultsPolicy });
    expect(s.oversight.exposureShare).toBe(0);
    expect(s.oversight.risk).toBeCloseTo(before * Math.exp(-ALIGN_RISK_RELAX_PER_WEEK), 12);
    advance(s, 70, { policy: answerDefaultsPolicy });
    expect(s.oversight.risk).toBeCloseTo(before * Math.exp(-11 * ALIGN_RISK_RELAX_PER_WEEK), 12);
    expect(s.oversight.risk).toBeGreaterThan(0);
    expect(s.oversight.peakRisk).toBe(before);
    expect(s.oversight.unsupervisedSlots).toBe(0);
  });

  it('没有委托、没有预算：stepOversight 只写容量读数，别的切片一位不动；一年半里风险不动、不开事故', () => {
    const s = started(4);
    for (let k = 0; k < 6; k++) {
      advance(s, 91, { policy: defaultPolicy });
      const t = cloneState(s);
      stepOversight(t);
      expect(withoutOversight(t)).toBe(withoutOversight(s));
      expect(t.oversight).toEqual({ ...s.oversight, capacitySlots: oversightCapacity(t) });
      const u = cloneState(s);
      stepDispatcher(u);
      expect(json(u)).toBe(json(s));
    }
    const ctxInit = initOversight({ rng: s.rng, params: s.world.params, reading: s.world.reading });
    expect(s.oversight).toEqual({ ...ctxInit, capacitySlots: oversightCapacity(s) });
    expect(s.events.log.some((e) => e.kind === 'oversight')).toBe(false);
  });
});

describe('对齐事故', () => {
  /**
   * 风险略过阈值（武装着）、无人看管 2 格的状态，推进一天后事故待决。M5 D5a：研发自动化之前 r* ≤ 0.75 × 占比，风险从阈值下方
   * 只会往 r* 回落、到不了阈值，所以直接放在阈值上方（一天回落不到千分之五）。
   */
  function withIncident(seed = 3): { s: GameState; control: GameState } {
    const s = overDelegated(seed);
    s.oversight.risk = ALIGNMENT_INCIDENT_RISK + 0.01;
    const control = cloneState(s);
    control.oversight.risk = 0.2; // 对照：同样的状态，风险离阈值很远
    stepDayInPlace(s);
    stepDayInPlace(control);
    return { s, control };
  }

  it('风险越过阈值：必定出一次事（扣现金和信誉、开决策），解除武装', () => {
    const { s, control } = withIncident();
    const o = s.oversight;
    const d = s.events.pending!;
    expect(d.kind).toBe('alignmentIncident');
    expect(control.events.pending).toBeNull();
    expect(o.incidents).toBe(1);
    expect(o.incidentArmed).toBe(false);
    expect(DELEGATION_DOMAINS as readonly string[]).toContain(d.ref);
    expect(d.options.map((x) => x.id)).toEqual(['revoke', 'expand', 'continue']);
    expect(d.defaultOptionId).toBe('revoke');
    // 信誉：类型的基数 × 自主程度倍数 × 风险 / 阈值
    const kind = d.title.includes('错发指令') ? 'misdirect' : 'metricGaming';
    const sev = INCIDENT_SEVERITY_BY_AUTONOMY[3] * (o.risk / ALIGNMENT_INCIDENT_RISK);
    expect(control.projects.credibility - s.projects.credibility).toBeCloseTo(INCIDENT_CREDIBILITY_LOSS[kind] * sev, 9);
    expect(cashOf(s, 'spacex')).toBeLessThan(cashOf(control, 'spacex'));
    expect(s.events.log.some((e) => e.kind === 'oversight' && e.tone === 'bad')).toBe(true);
    checkInvariants(s);
  });

  it('四个选项的效果：收回出事的域 / 审计并补足治理预算 / 给自动研究限速 / 照旧', () => {
    const { s } = withIncident();
    const d = s.events.pending!;
    const risk = s.oversight.risk;
    const answer = (t: GameState, optionId: string): void => {
      expect(applyAction(t, { type: 'answerDecision', decisionId: d.id, optionId }).ok, optionId).toBe(true);
      expect(t.events.pending).toBeNull();
    };

    const revoke = cloneState(s);
    answer(revoke, 'revoke');
    expect(revoke.oversight.delegations[d.ref as DelegationDomain].autonomy).toBe(0);
    expect(revoke.oversight.risk).toBeCloseTo(risk - INCIDENT_REVOKE_RISK_DROP, 12);

    const expand = cloneState(s);
    const cash = cashOf(expand, 'spacex');
    answer(expand, 'expand');
    expect(cashOf(expand, 'spacex')).toBeLessThan(cash);
    expect(expand.oversight.risk).toBeCloseTo(risk - INCIDENT_AUDIT_RISK_DROP, 12);
    // M5 D5a：错发指令让出事的域停工（不占格），剩下的占用可能已在容量以内，这时不用补治理预算；否则补到盖住占用
    const stalled = domainStalled(s, d.ref as DelegationDomain);
    if (stalled) expect(expand.oversight.governanceUsdPerYear).toBeGreaterThanOrEqual(0);
    else expect(expand.oversight.governanceUsdPerYear).toBeGreaterThan(0);
    expect(capacityWithGovernance(expand, expand.oversight.governanceUsdPerYear)).toBeGreaterThanOrEqual(oversightUsage(expand) - 1e-9);
    stepDayInPlace(expand); // 预算花到之后，容量盖住占用
    expect(expand.oversight.unsupervisedSlots).toBe(0);

    const keep = cloneState(s);
    answer(keep, 'continue');
    expect(keep.oversight.risk).toBe(risk);
    expect(keep.oversight.delegations).toEqual(s.oversight.delegations);

    // 委托了自动研究时多一个“限速”选项
    const t = cloneState(s);
    unlock(t, 'autoResearch');
    delegate(t, 2, 'autoResearch');
    const draft = makeAlignmentIncidentDecision(t, { kind: 'misdirect', domain: 'autoResearch', lossUsd: 0, credibilityLoss: 0 });
    expect(draft.options.map((x) => x.id)).toEqual(['revoke', 'expand', 'throttle', 'continue']);
    t.events.pending = { ...draft, id: d.id, openedDay: t.day };
    answer(t, 'throttle');
    expect(t.oversight.researchThrottle).toBe(INCIDENT_THROTTLE_TO);
    expect(t.oversight.risk).toBeCloseTo(risk - INCIDENT_THROTTLE_RISK_DROP, 12);
  });

  it('审计钱不够时拒绝这个选项，决策还在；没有出事的域时默认照旧', () => {
    const { s } = withIncident();
    const d = s.events.pending!;
    s.finance.pools.spacex = 0;
    expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: 'expand' })).toMatchObject({ ok: false, code: 'insufficientFunds' });
    expect(s.events.pending?.id).toBe(d.id);
    const bare = makeAlignmentIncidentDecision(started());
    expect(bare.ref).toBeNull();
    expect(bare.defaultOptionId).toBe('continue');
    expect(bare.options.map((x) => x.id)).not.toContain('revoke');
  });

  it('回落到阈值以下重新武装，再越过时必定再出事', () => {
    const { s } = withIncident();
    const culprit = s.events.pending!.ref as DelegationDomain;
    applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'revoke' });
    expect(s.oversight.risk).toBeLessThan(ALIGNMENT_INCIDENT_RISK);
    stepDayInPlace(s);
    expect(s.oversight.incidentArmed).toBe(true);
    delegate(s, 3, culprit); // 再委托回去：又有 2 格无人看管
    s.oversight.risk = ALIGNMENT_INCIDENT_RISK + 0.01;   // M5 D5a：研发自动化之前风险只往 r* 回落，直接放到阈值上方
    stepDayInPlace(s);
    expect(s.events.pending?.kind).toBe('alignmentIncident');
    expect(s.oversight.incidents).toBe(2);
  });

  // M5 D5a：研发自动化之前风险往 r*（很小）回落，每天把风险钉回 0.79（临界 0.8 以下）；三个域都委托，错发指令停工一个域时照样有看不住的部分
  it('风险在阈值以上、已经出过事：每周按概率复发，确定性（同一状态同样的日子）', () => {
    const s = started(5);
    unlock(s, 'dispatcher');
    delegate(s, 1, ...OPEN_ROUTINE_DOMAINS); // 占 1.5 格，有人看管
    s.oversight.incidentArmed = false;
    const t = cloneState(s);
    const days = (x: GameState): number[] => {
      const out: number[] = [];
      let seen = 0;
      while (x.day < 2 * DAYS_PER_YEAR) {
        x.oversight.risk = 0.79;
        advance(x, 1, { policy: answerIncidentWith('continue') });
        if (x.oversight.incidents > seen) { seen = x.oversight.incidents; out.push(x.day); }
      }
      return out;
    };
    const a = days(s), b = days(t);
    expect(a).toEqual(b);
    // 每周概率 = 1/13 × 0.79 / 0.5 ≈ 0.12，两年约 12 次（停工期间那个域不算，别的域照样能出事）
    expect(a.length).toBeGreaterThanOrEqual(5);
    expect(a.length).toBeLessThanOrEqual(25);
    expect(s.oversight.risk).toBeGreaterThan(ALIGNMENT_INCIDENT_RISK);
    expect(s.oversight.risk).toBeLessThan(ALIGNMENT_BRINK_RISK);
  });

  // M5 D5a：研发自动化之前 r* ≤ 0.75，风险到不了 100%；推到研发自动化之后 3 个量级（Δ = c，三个域全看不住，r* ≈ 1.25），直接调 stepOversight
  it('风险到 100%：置失控标志、记日志，之后不再开事故决策', () => {
    const s = overDelegated();
    pastAR(s, 3);
    s.oversight.risk = 1 - 1e-5;
    s.oversight.incidentArmed = true;
    stepOversight(s);
    stepEndings(s);   // 槽 11b：失控之后开结局决策（M5 D5c；这里直接调槽位，不走 advance）
    expect(s.oversight.lostControl).toBe(true);
    expect(s.oversight.lostControlDay).toBe(0);
    expect(s.oversight.risk).toBe(1);
    expect(s.events.pending?.kind).toBe('ending');   // M5 D5c：失控之后开结局决策（不是事故决策）
    expect(s.events.log.some((e) => e.kind === 'oversight' && e.text.includes('失控'))).toBe(true);
    applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'watch' });   // 看下去：旁观模式，时间照走
    advance(s, 60, { policy: answerDefaultsPolicy });
    expect(s.oversight.incidents).toBe(0);
    expect(s.oversight.lostControl).toBe(true);
  });
});

describe('整合', () => {
  // M5 D5a 改写：研发自动化之前能力系数 0.3，r* ≤ 0.75 × 看不住占比，过度委托也到不了事故线（研发自动化之后的整合测试在
  // tests/m5-oversight-risk.test.ts：事故、审计、临界与全面收回）。
  it('阶段一开放的四个域全部完全自主地委托给自动玩家：研发自动化之前风险停在 r* 附近、到不了事故线，不出事；全程不变量成立、可复现', () => {
    const open = DELEGATION_DOMAINS.filter((d) => domainUnavailableReason(started(6), d) === null);
    expect(open).toEqual(['launchOps', 'production', 'buildout', 'autoResearch']);
    const run = (): GameState => {
      const s = started(6);
      unlock(s, 'dispatcher', 'autoResearch');
      delegate(s, 3, ...open);
      const r = advance(s, 2 * DAYS_PER_YEAR, { policy: defaultPolicy, ctx: { checkInvariants: true } });
      expect(r.stoppedBy).toBe('days');
      return s;
    };
    const s = run();
    expect(pastResearchAutomation(s)).toBe(false);
    expect(s.oversight.incidents).toBe(0);
    expect(s.oversight.peakRisk).toBeGreaterThan(0);
    expect(s.oversight.peakRisk).toBeLessThan(ALIGNMENT_INCIDENT_RISK);
    // 8 格占用、约 4.1 格容量（创始人 3 + Neuralink 1 + 默认策略补的治理预算）：一半左右无人看管
    expect(s.oversight.maxUnsupervisedShare).toBeGreaterThan(0.45);
    expect(json(run())).toBe(json(s));
  });

  it('同一状态、同样的行动：推进结果逐位相同（含委托、预算、限速与事故）', () => {
    const a = overDelegated(8);
    const extra: Action[] = [
      { type: 'setOversightBudget', governanceUsdPerYear: 1e9, safetyUsdPerYear: 5e8 },
      { type: 'setResearchThrottle', throttle: 0.7 },
    ];
    for (const x of extra) expect(applyAction(a, x).ok).toBe(true);
    a.oversight.risk = 0.55;   // M5 D5a：研发自动化之前风险只往 r* 回落，放到阈值上方（武装着，第一天就出事）
    const b = cloneState(a);
    advance(a, 300, { policy: answerIncidentWith('expand') });
    advance(b, 300, { policy: answerIncidentWith('expand') });
    expect(a.oversight.incidents).toBeGreaterThanOrEqual(1);
    expect(json(a)).toBe(json(b));
  });
});
