// 监督容量、对齐风险与对齐事故（src/sim/oversight.ts，M3 实现包 D）。
import { describe, expect, it } from 'vitest';
import {
  ALIGNMENT_INCIDENT_RISK, ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK, ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK, AUTORESEARCH_LOAD_EXP,
  DAYS_PER_YEAR, DELEGATION_SLOTS_BY_AUTONOMY, GOVERNANCE_SLOTS_PER_BUSD_YEAR, INCIDENT_AUDIT_RISK_DROP, INCIDENT_CREDIBILITY_LOSS,
  INCIDENT_REVOKE_RISK_DROP, INCIDENT_SEVERITY_BY_AUTONOMY, INCIDENT_THROTTLE_RISK_DROP, INCIDENT_THROTTLE_TO,
  NEURALINK_OVERSIGHT_MULT, NEURALINK_OVERSIGHT_SLOTS_ADD, NEURALINK_START_LEVEL, OVERSIGHT_FOUNDER_SLOTS,
} from '../src/data/balance';
import { AMDAHL_AT_AR } from '../src/data/priors';
import { TECH_NODES, type TechFlag } from '../src/data/tech';
import { applyAction, type Action } from '../src/sim/actions';
import { stepDispatcher } from '../src/sim/dispatcher';
import { cashOf } from '../src/sim/economy';
import { checkInvariants } from '../src/sim/invariants';
import {
  DELEGATION_DOMAINS, autoResearchLoadFactor, domainSlots, initOversight, makeAlignmentIncidentDecision, neuralinkLevel,
  oversightCapacity, oversightUsage, pastResearchAutomation, researchAmplification, stepOversight, throttledResearchMultiplier,
  type Autonomy, type DelegationDomain,
} from '../src/sim/oversight';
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

/** 四个常规业务域按“完全自主”委托：占 8 格，开局容量 4 格，无人看管 4 格。 */
function overDelegated(seed = 3): GameState {
  const s = started(seed);
  unlock(s, 'dispatcher');
  delegate(s, 3, 'launchOps', 'production', 'computeAlloc', 'buildout');
  return s;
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

    // 世界层到了研发自动化，但玩家自己的 Grok 还没到：放大倍数在研发自动化那一点以下，不放大
    s.world.state.ms.AR = s.world.reading.t;
    s.world.reading.researchSpeedup = 1e9; // 前沿的放大倍数放开，玩家的倍数只由自己的能力决定
    s.grok.G = s.world.params.G_AR - 0.3;
    expect(pastResearchAutomation(s)).toBe(true);
    expect(researchAmplification(s)).toBeLessThan(AMDAHL_AT_AR);
    expect(autoResearchLoadFactor(s)).toBe(1);

    // 玩家越过研发自动化一个量级：倍数约 ×10 以上，占用按 (m / m_AR)^指数 上涨
    s.grok.G = s.world.params.G_AR + 1;
    const f1 = autoResearchLoadFactor(s);
    expect(f1).toBeCloseTo(Math.pow(researchAmplification(s) / AMDAHL_AT_AR, AUTORESEARCH_LOAD_EXP), 12);
    expect(f1).toBeGreaterThan(2);
    expect(domainSlots(s, 'autoResearch')).toBeCloseTo(base * 0.5 * f1, 12);
    s.grok.G = s.world.params.G_AR + 2;
    expect(autoResearchLoadFactor(s)).toBeGreaterThan(f1 * 2);

    // 没有世界层的里程碑时，玩家自己越过也算
    delete s.world.state.ms.AR;
    expect(pastResearchAutomation(s)).toBe(true);
  });

  it('限速给研究的代价：放大倍数超出 1 的部分按限速打折；不限速时原样返回', () => {
    const s = started();
    for (const m of [1, 2.5, 7.3, 1234.5678]) expect(throttledResearchMultiplier(s, m)).toBe(m);
    s.oversight.researchThrottle = 0.5;
    expect(throttledResearchMultiplier(s, 7.3)).toBeCloseTo(1 + 6.3 * 0.5, 12);
    s.oversight.researchThrottle = 0;
    expect(throttledResearchMultiplier(s, 7.3)).toBe(1);
  });
});

describe('对齐风险', () => {
  it('无人看管的格数按周速率累积（每天 1/7），安全研究按预算回落，夹在 0 以上', () => {
    const s = overDelegated();
    advance(s, 7, { policy: answerDefaultsPolicy, ctx: { checkInvariants: true } });
    const o = s.oversight;
    expect(o.usedSlots).toBe(4 * DELEGATION_SLOTS_BY_AUTONOMY[3]);
    expect(o.capacitySlots).toBe(oversightCapacity(s));
    expect(o.unsupervisedSlots).toBeCloseTo(o.usedSlots - o.capacitySlots, 12);
    expect(o.risk).toBeCloseTo(o.unsupervisedSlots * ALIGNMENT_RISK_PER_UNSUPERVISED_SLOT_WEEK, 12);
    expect(o.peakRisk).toBe(o.risk);
    expect(o.maxUnsupervisedShare).toBeCloseTo(o.unsupervisedSlots / o.usedSlots, 12);

    // 收回委托、加安全研究预算：一周降 预算/10 亿 × 速率；降到 0 为止
    delegate(s, 0, 'launchOps', 'production', 'computeAlloc', 'buildout');
    const before = o.risk;
    expect(applyAction(s, { type: 'setOversightBudget', governanceUsdPerYear: 0, safetyUsdPerYear: 2e9 }).ok).toBe(true);
    advance(s, 7, { policy: answerDefaultsPolicy });
    expect(s.oversight.risk).toBeCloseTo(before - 2 * ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK, 9);
    advance(s, 70, { policy: answerDefaultsPolicy });
    expect(s.oversight.risk).toBe(0);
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
  /** 风险差一点到阈值、无人看管 4 格的状态，推进一天后事故待决。 */
  function withIncident(seed = 3): { s: GameState; control: GameState } {
    const s = overDelegated(seed);
    s.oversight.risk = ALIGNMENT_INCIDENT_RISK - 1e-4;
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
    expect(expand.oversight.governanceUsdPerYear).toBeGreaterThan(0);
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
    applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'revoke' });
    expect(s.oversight.risk).toBeLessThan(ALIGNMENT_INCIDENT_RISK);
    stepDayInPlace(s);
    expect(s.oversight.incidentArmed).toBe(true);
    s.oversight.risk = ALIGNMENT_INCIDENT_RISK - 1e-6;
    stepDayInPlace(s);
    expect(s.events.pending?.kind).toBe('alignmentIncident');
    expect(s.oversight.incidents).toBe(2);
  });

  it('风险在阈值以上、已经出过事：每周按概率复发，确定性（同一状态同样的日子）', () => {
    const s = started(5);
    unlock(s, 'dispatcher');
    delegate(s, 1, 'launchOps'); // 占 0.5 格，有人看管：风险不再涨
    s.oversight.risk = 0.8;
    s.oversight.incidentArmed = false;
    const t = cloneState(s);
    const days = (x: GameState): number[] => {
      const out: number[] = [];
      let seen = 0;
      while (x.day < 2 * DAYS_PER_YEAR) {
        advance(x, 1, { policy: answerIncidentWith('continue') });
        if (x.oversight.incidents > seen) { seen = x.oversight.incidents; out.push(x.day); }
      }
      return out;
    };
    const a = days(s), b = days(t);
    expect(a).toEqual(b);
    // 每周概率 = 1/13 × 0.8 / 0.5 ≈ 0.12，两年约 13 次
    expect(a.length).toBeGreaterThanOrEqual(5);
    expect(a.length).toBeLessThanOrEqual(25);
    expect(s.oversight.risk).toBe(0.8);
  });

  it('风险到 100%：置失控标志、记日志，之后不再开事故决策', () => {
    const s = overDelegated();
    s.oversight.risk = 1 - 1e-5;
    s.oversight.incidentArmed = true;
    stepDayInPlace(s);
    expect(s.oversight.lostControl).toBe(true);
    expect(s.oversight.lostControlDay).toBe(0);
    expect(s.oversight.risk).toBe(1);
    expect(s.events.pending).toBeNull();
    expect(s.events.log.some((e) => e.kind === 'oversight' && e.text.includes('失控'))).toBe(true);
    advance(s, 60, { policy: answerDefaultsPolicy });
    expect(s.oversight.incidents).toBe(0);
    expect(s.oversight.lostControl).toBe(true);
  });
});

describe('整合', () => {
  it('五个域全部完全自主地委托给自动玩家：风险涨到阈值，出事，默认策略收回出事的域，全程不变量成立、可复现', () => {
    const run = (): GameState => {
      const s = started(6);
      unlock(s, 'dispatcher', 'autoResearch');
      delegate(s, 3, ...DELEGATION_DOMAINS);
      const r = advance(s, 2 * DAYS_PER_YEAR, { policy: defaultPolicy, ctx: { checkInvariants: true } });
      expect(r.stoppedBy).toBe('days');
      return s;
    };
    const s = run();
    expect(s.oversight.incidents).toBeGreaterThanOrEqual(1);
    expect(s.oversight.peakRisk).toBeGreaterThanOrEqual(ALIGNMENT_INCIDENT_RISK);
    expect(DELEGATION_DOMAINS.some((d) => s.oversight.delegations[d].autonomy === 0)).toBe(true);
    expect(s.oversight.maxUnsupervisedShare).toBeGreaterThan(0.5);
    expect(json(run())).toBe(json(s));
  });

  it('同一状态、同样的行动：推进结果逐位相同（含委托、预算、限速与事故）', () => {
    const a = overDelegated(8);
    const extra: Action[] = [
      { type: 'setOversightBudget', governanceUsdPerYear: 1e9, safetyUsdPerYear: 5e8 },
      { type: 'setResearchThrottle', throttle: 0.7 },
    ];
    for (const x of extra) expect(applyAction(a, x).ok).toBe(true);
    a.oversight.risk = 0.45;
    const b = cloneState(a);
    advance(a, 300, { policy: answerIncidentWith('expand') });
    advance(b, 300, { policy: answerIncidentWith('expand') });
    expect(a.oversight.incidents).toBeGreaterThanOrEqual(1);
    expect(json(a)).toBe(json(b));
  });
});
