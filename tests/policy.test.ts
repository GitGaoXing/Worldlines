// 默认策略（src/sim/policy.ts）：纯函数、只读公开状态、回答每一类决策、按公开计划推进阶段一、行动不被拒绝；
// M3 第二波：研究队列、研究支出、监督预算、四种新决策。
import { describe, expect, it } from 'vitest';
import {
  ALIGNMENT_INCIDENT_RISK, DAYS_PER_YEAR, DELEGATION_SLOTS_BY_AUTONOMY, GROK_RESEARCH_USD_PER_YEAR_START, POLICY_AUTORESEARCH_HEADROOM,
  POLICY_AR_RISK_EQ_MAX, POLICY_FORECAST_P_RANGE, POLICY_GOVERNANCE_MAX_REVENUE_SHARE, POLICY_GOVERNANCE_USD_PER_YEAR, POLICY_INTERVAL_DAYS,
  POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS, POLICY_P2_SIZE_CLASS, POLICY_RESEARCH_IDLE_SHARE, POLICY_RESEARCH_TIGHT_SHARE, POLICY_SAFETY_USD_PER_YEAR,
  TECH_QUEUE_MAX, WM_AR_SURGE_MULT,
} from '../src/data/balance';
import { AMDAHL_AT_AR } from '../src/data/priors';
import { TECH_NODES } from '../src/data/tech';
import { applyAction, type Action } from '../src/sim/actions';
import { dayToYear } from '../src/sim/calendar';
import { makeBoardDecision } from '../src/sim/economy';
import { makeLeaseExpiryDecision } from '../src/sim/compute';
import { makeModelReleaseDecision, publicResearchParams } from '../src/sim/research';
import { makeRegulatoryDecision, makeWorldMilestoneDecision, openDecision, type DecisionDraft, type DecisionKind } from '../src/sim/events';
import { starshipFlightsPerYearCap } from '../src/sim/launch';
import { currentSatTech, satSpec, specEffectiveW } from '../src/sim/orbital';
import {
  autoResearchSlots, capacityWithGovernance, governedRevenuePerYear, makeAlignmentIncidentDecision, oversightUsage, pastResearchAutomation,
  researchAmplification, riskEquilibrium, type IncidentInfo,
} from '../src/sim/oversight';
import { answerDefaultsPolicy, defaultPolicy, DOMAIN_POLICIES, forecastProbability, idlePolicy, type Policy } from '../src/sim/policy';
import { makeForecastDecision, type ForecastQuestion } from '../src/sim/signals';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { recomputeTechEffects, techResearchable } from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';

const SEED = 1;
const fresh = (seed = SEED): GameState => createInitialState(seed, { worldLine: 'reference' });

/** 先回答开局的合并决策，得到一个没有待决决策的状态。 */
function afterMerger(seed = SEED): GameState {
  const s = fresh(seed);
  const d = s.events.pending!;
  expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId }).ok).toBe(true);
  return s;
}

const answerOf = (actions: Action[]): string | null => {
  const a = actions.find((x) => x.type === 'answerDecision');
  return a && a.type === 'answerDecision' ? a.optionId : null;
};

/** 在副本上开这个决策，返回默认策略选的选项。 */
const ask = (s: GameState, draft: DecisionDraft): string | null => {
  const t = cloneState(s);
  openDecision(t, draft);
  return answerOf(defaultPolicy(t));
};

/** 现金少而钱紧：各投资线想花的是预算能给的 10 倍，现金池清空。 */
function squeezed(s: GameState): GameState {
  const t = cloneState(s);
  t.finance.pressure = { demand: 10, supply: 1 };
  for (const k of Object.keys(t.finance.pools) as (keyof typeof t.finance.pools)[]) t.finance.pools[k] = 0;
  return t;
}

/** 对齐事故的说明（损失已经扣过，这里只决定选项）。 */
const incident = (domain: IncidentInfo['domain']): IncidentInfo => ({ kind: 'misdirect', domain, lossUsd: 0, credibilityLoss: 0 });

describe('纯函数', () => {
  it('不改状态；同一状态两次调用返回相同的行动', () => {
    const s = fresh();
    advance(s, 200, { policy: defaultPolicy });
    const before = JSON.stringify(s);
    const a = defaultPolicy(s), b = defaultPolicy(s);
    expect(JSON.stringify(s)).toBe(before);
    expect(b).toEqual(a);
  });
  it('同一种子两次长跑逐位相同', () => {
    const run = (): string => { const s = fresh(7); advance(s, 3 * DAYS_PER_YEAR, { policy: defaultPolicy }); return JSON.stringify(s); };
    expect(run()).toBe(run());
  });
  it('不读隐藏量：改动拖期系数、真实工期、世界线参数、并网日、审查期、加训收获、世界层的真实状态（含里程碑记录与监管结束时刻）、信号的上季真值，行动不变', () => {
    const bump = (o: Record<string, unknown>): void => {
      for (const k of Object.keys(o)) {
        const x = o[k];
        if (typeof x === 'number') o[k] = x * 1.7 + 0.3;
        else if (Array.isArray(x)) o[k] = x.map((y) => (typeof y === 'number' ? y * 1.7 + 0.3 : y));
        else if (x !== null && typeof x === 'object') bump(x as Record<string, unknown>);
      }
    };
    const perturb = (s: GameState): GameState => {
      const t = cloneState(s);
      for (const p of t.projects.list) { p.slip *= 3; p.trueDays *= 3; }
      bump(t.world.params as unknown as Record<string, unknown>);
      for (const x of t.ground.sites) if (x.gridReadyDay !== null) x.gridReadyDay += 999;
      t.companies.governance.merger.reviewEndDay = (t.companies.governance.merger.reviewEndDay ?? 0) + 999;
      t.grok.releaseBonusOOM = 0.77;
      // M3：世界层的真实状态（信号面板要从带噪声的读数里推的东西；里程碑记录、监管减速的结束时刻都在这里）与信号的上季真值
      bump(t.world.state as unknown as Record<string, unknown>);
      t.world.state.govUntil = (t.world.state.govUntil ?? 2030) + 5;
      if (t.signals.prevTrue !== null) bump(t.signals.prevTrue as unknown as Record<string, unknown>);
      return t;
    };
    const s = fresh();
    expect(defaultPolicy(perturb(s))).toEqual(defaultPolicy(s));
    for (let k = 0; k < 8; k++) {
      advance(s, 182, { policy: defaultPolicy });
      expect(defaultPolicy(perturb(s))).toEqual(defaultPolicy(s));
    }
    // 年终预测题待答时（概率只看公开读数与先验中位数）
    const holdForecast: Policy = (st) => (st.events.pending?.kind === 'forecastQuestion' ? [] : defaultPolicy(st));
    const f = fresh();
    expect(advance(f, 2 * DAYS_PER_YEAR, { policy: holdForecast }).stoppedBy).toBe('decision');
    expect(f.events.pending?.kind).toBe('forecastQuestion');
    expect(defaultPolicy(f).some((a) => a.type === 'answerForecast')).toBe(true);
    expect(defaultPolicy(perturb(f))).toEqual(defaultPolicy(f));
  });
});

describe('回答决策', () => {
  it('开局的合并：选启动合并', () => {
    const s = fresh();
    expect(s.events.pending?.kind).toBe('merger');
    expect(answerOf(defaultPolicy(s))).toBe('merge');
    expect(answerOf(answerDefaultsPolicy(s))).toBe('decline');
  });

  const draftFor = (s: GameState, kind: DecisionKind): DecisionDraft => {
    switch (kind) {
      case 'board': return makeBoardDecision(s);
      case 'leaseExpiry': return makeLeaseExpiryDecision(s, s.compute.leases[0]);
      case 'modelRelease': return makeModelReleaseDecision(s);
      case 'launchAnomaly': return {
        kind, title: 't', body: 'b', defaultOptionId: 'investigate', ref: 's1',
        options: [{ id: 'investigate', label: 'a', detail: 'a' }, { id: 'expedite', label: 'b', detail: 'b' }, { id: 'overhaul', label: 'c', detail: 'c' }],
      };
      case 'projectMilestone': return {
        kind, title: 't', body: 'b', defaultOptionId: 'skip', ref: s.projects.list.find((p) => p.template === 'orbitalRefueling')!.id,
        options: [{ id: 'skip', label: 'a', detail: 'a' }, { id: 'commit', label: 'b', detail: 'b' }, { id: 'rush', label: 'c', detail: 'c' }],
      };
      case 'regulatory': return makeRegulatoryDecision(s);
      case 'worldMilestone': return makeWorldMilestoneDecision(s, 'AR');
      case 'alignmentIncident': return makeAlignmentIncidentDecision(s, incident(null));
      case 'merger': throw new Error('开局才有');
      case 'forecastQuestion': throw new Error('预测题用 answerForecast 回答，见「M3 第二波」');
      default: throw new Error(`没有覆盖的决策：${kind}`);
    }
  };

  it('每一类决策都给出存在的选项，并且回答能被接受', () => {
    for (const kind of ['board', 'leaseExpiry', 'modelRelease', 'launchAnomaly', 'projectMilestone', 'regulatory', 'worldMilestone', 'alignmentIncident'] as const) {
      const s = afterMerger();
      advance(s, 120, { policy: answerDefaultsPolicy });
      while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
      const draft = draftFor(s, kind);
      const id = openDecision(s, draft);
      const opt = answerOf(defaultPolicy(s));
      expect(draft.options.map((o) => o.id), kind).toContain(opt);
      expect(applyAction(s, { type: 'answerDecision', decisionId: id, optionId: opt! }).ok, kind).toBe(true);
    }
  });
  it('租约到期：按现货价续约的年收入高于高价的期望值时续约', () => {
    const s = afterMerger();
    openDecision(s, makeLeaseExpiryDecision(s, s.compute.leases[0]));
    // 开局的旧单价约 51 美元/W/年，远高于现货 × 1.3，所以要高价的接受概率很低，期望值低于续约
    expect(answerOf(defaultPolicy(s))).toBe('renew');
  });
  it('关键项目的节点：钱不紧时选加急；不认识的决策选默认选项', () => {
    const s = afterMerger();
    const ref = s.projects.list.find((p) => p.template === 'starshipReflight')!.id;
    openDecision(s, {
      kind: 'projectMilestone', title: 't', body: 'b', defaultOptionId: 'skip', ref,
      options: [{ id: 'skip', label: 'a', detail: 'a' }, { id: 'commit', label: 'b', detail: 'b' }, { id: 'rush', label: 'c', detail: 'c' }],
    });
    expect(answerOf(defaultPolicy(s))).toBe('rush');
    const t = afterMerger();
    t.events.pending = { id: 'dx', kind: 'mystery' as DecisionKind, title: 't', body: 'b', options: [{ id: 'a', label: 'a', detail: 'a' }, { id: 'z', label: 'z', detail: 'z' }], defaultOptionId: 'z', openedDay: 0, ref: null };
    expect(answerOf(defaultPolicy(t))).toBe('z');
  });
  it('发射异常：发射不卡时彻底整改（经验多了以后按常规）；发射卡着时钱不紧就加快复飞', () => {
    const open = (s: GameState): void => { openDecision(s, draftFor(s, 'launchAnomaly')); };
    // 开局：没有卫星在排队，发射不是瓶颈，飞得还少 → 整改
    const early = afterMerger();
    expect(early.orbital.manifest.length).toBe(0);
    open(early);
    expect(answerOf(defaultPolicy(early))).toBe('overhaul');
    // 飞行经验已经很多：整改的收益太小 → 常规调查
    const mature = afterMerger();
    mature.launch.starship.flightsGame = POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS;
    open(mature);
    expect(answerOf(defaultPolicy(mature))).toBe('investigate');
    const overhauled = afterMerger();
    overhauled.launch.starship.reliabilityFlights = POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS;
    open(overhauled);
    expect(answerOf(defaultPolicy(overhauled))).toBe('investigate');
    // 有卫星在排队而且发射需求超过供给：加快复飞
    const bound = afterMerger();
    bound.orbital.manifest.push({ count: 100, spec: satSpec(bound.orbital.design, currentSatTech(bound)) });
    bound.launch.pressure.demand = 10; bound.launch.pressure.supply = 1;
    open(bound);
    expect(answerOf(defaultPolicy(bound))).toBe('expedite');
  });
});

describe('日常操作', () => {
  it('发射计划拉到发射台能力；卫星质量配比调到配平点（单星有效功率不低于 AI1）', () => {
    const s = afterMerger();
    const ai1 = specEffectiveW(satSpec(s.orbital.design, currentSatTech(s)));
    for (const a of defaultPolicy(s)) expect(applyAction(s, a).ok).toBe(true);
    expect(s.launch.starship.targetFlightsPerYear).toBeCloseTo(starshipFlightsPerYearCap(s), 6);
    const now = specEffectiveW(satSpec(s.orbital.design, currentSatTech(s)));
    expect(now).toBeGreaterThanOrEqual(ai1);
    const d = s.orbital.design;
    expect(d.panelShare + d.radiatorShare + d.computeShare).toBeCloseTo(1, 9);
  });
  it('有了卫星产线以后：运力给算力卫星、芯片分一部分给在轨', () => {
    const s = fresh();
    advance(s, 2 * DAYS_PER_YEAR, { policy: defaultPolicy });
    expect(s.orbital.lineCapacityPerYear).toBeGreaterThan(0);
    expect(s.launch.manifest.orbitalCompute).toBe(1);
    expect(s.chips.split.orbital).toBeGreaterThan(0);
    const padsPlanned = s.launch.starship.pads + s.projects.list.filter((p) => p.template === 'launchPad' && p.status === 'active').length;
    expect(padsPlanned).toBeGreaterThan(1);
  });
  it('策略发出的行动（除决策回答外）在一整段阶段一里都不被拒绝；不委托、对齐风险始终为 0、不花监督预算；研究、预测题都用上了', () => {
    const s = fresh();
    const rejected: string[] = [];
    const types = new Set<string>();
    let maxRisk = 0;
    while (s.day < 6 * DAYS_PER_YEAR && s.phase.current === 1) {
      let rounds = 0;
      while ((s.day % POLICY_INTERVAL_DAYS === 0 && rounds === 0) || (s.events.pending !== null && rounds < 16)) {
        rounds++;
        for (const a of defaultPolicy(s)) { types.add(a.type); const r = applyAction(s, a); if (!r.ok) rejected.push(`${s.day} ${a.type}: ${r.message}`); }
      }
      stepDayInPlace(s, { checkInvariants: true });
      maxRisk = Math.max(maxRisk, s.oversight.risk);
    }
    expect(s.phase.current).toBe(2);
    expect(rejected).toEqual([]);
    // “自动研究”是阶段二的节点：阶段一里解锁不了，默认策略不委托；没有委托、风险为 0，监督预算一分不花
    expect(types.has('setDelegation')).toBe(false);
    expect(maxRisk).toBe(0);
    expect(s.oversight.incidents).toBe(0);
    for (const t of ['setResearchQueue', 'answerForecast']) expect(types.has(t), t).toBe(true);
    expect(s.tech.done.length).toBeGreaterThan(10);
    expect(s.signals.questions.filter((q) => q.p !== null).length).toBeGreaterThan(0);
    expect(s.tech.flags.dispatcher).toBe(true);
    expect(types.has('setOversightBudget')).toBe(false);
    expect(s.oversight.governanceUsdPerYear).toBe(0);
    expect(s.oversight.safetyUsdPerYear).toBe(0);
  });
  it('只回答默认选项的策略不推进阶段一（对照）；什么都不做的策略遇到决策就停', () => {
    const s = fresh();
    advance(s, 3 * DAYS_PER_YEAR, { policy: answerDefaultsPolicy });
    expect(s.orbital.metrics.effectiveW).toBe(0);
    expect(advance(fresh(), 10, { policy: idlePolicy }).stoppedBy).toBe('decision');
  });
});

describe('M3 第二波：新决策', () => {
  it('监管裁决选合规投入；世界里程碑：研发自动化加大训练投入、AGI 不在减速期就公开发布、通用机器人阶段三以前观望、阶段三提前布局；现金少而钱紧时照常 / 观望', () => {
    const s = afterMerger();
    expect(ask(s, makeRegulatoryDecision(s))).toBe('comply');
    expect(ask(s, makeRegulatoryDecision(s, 'hearing'))).toBe('comply');
    expect(ask(s, makeWorldMilestoneDecision(s, 'AR'))).toBe('surge');
    expect(ask(s, makeWorldMilestoneDecision(s, 'AGI'))).toBe('announce');
    // M4-I：ROB「提前布局」的真效果是月面机器人马上完全自主（观望要再等 ROB_EARLY_LEAD_DAYS 天）。月面到阶段三才开工，
    // 更早公开的 ROB 等到那时早已过了这段等待，30 亿只换信誉——阶段三以前观望（M3 时这里是 'early'，那时它只加信誉）。
    expect(ask(s, makeWorldMilestoneDecision(s, 'ROB'))).toBe('wait');
    const p2 = cloneState(s);
    p2.phase.current = 2;
    expect(ask(p2, makeWorldMilestoneDecision(p2, 'ROB'))).toBe('wait');
    const p3 = cloneState(s);
    p3.phase.current = 3;
    expect(ask(p3, makeWorldMilestoneDecision(p3, 'ROB'))).toBe('early');
    const poor3 = squeezed(p3);
    expect(ask(poor3, makeWorldMilestoneDecision(poor3, 'ROB'))).toBe('wait');
    // 监管减速正在进行（日志宣布过开始、还没宣布结束）：AGI 低调，免得审查让减速更重
    const gov = cloneState(s);
    gov.events.announced.push('gov');
    expect(ask(gov, makeWorldMilestoneDecision(gov, 'AGI'))).toBe('steady');
    gov.events.announced.push('govEnd');
    expect(ask(gov, makeWorldMilestoneDecision(gov, 'AGI'))).toBe('announce');
    const poor = squeezed(s);
    expect(ask(poor, makeWorldMilestoneDecision(poor, 'AR'))).toBe('steady');
    expect(ask(poor, makeWorldMilestoneDecision(poor, 'ROB'))).toBe('wait');
    // 没有分支的里程碑：默认选项
    const other = makeWorldMilestoneDecision(s, 'ASI');
    expect(ask(s, other)).toBe(other.defaultOptionId);
  });

  // M5 D5a（D5b 3.8）：改成审计优先——审计让对齐一次追上 0.3 个量级、补齐治理，委托留着（选档规则按新的 r* 再判断）；
  // 付不起审计才收回出事的域，没有可收回的就照旧。
  it('对齐事故：现金够付审计费而且不缺钱就紧急审计（有出事的域也审计）；付不起时收回出事的域；没有可收回的域时照旧', () => {
    const s = afterMerger();
    const deleg = cloneState(s);
    deleg.oversight.delegations.launchOps = { autonomy: 2, sinceDay: 0, lastRunDay: null };
    expect(ask(deleg, makeAlignmentIncidentDecision(deleg, incident('launchOps')))).toBe('expand');
    const poorDeleg = squeezed(deleg);
    expect(ask(poorDeleg, makeAlignmentIncidentDecision(poorDeleg, incident('launchOps')))).toBe('revoke');
    expect(ask(s, makeAlignmentIncidentDecision(s, incident(null)))).toBe('expand');
    const poor = squeezed(s);
    expect(ask(poor, makeAlignmentIncidentDecision(poor, incident(null)))).toBe('continue');
  });

  it('年终预测题：用 answerForecast 填概率（夹在区间里、整百分点）；截止越晚概率越高、截止已过取下限；读数显示世界超前时概率更高', () => {
    const s = fresh();
    advance(s, 400, { policy: defaultPolicy });
    expect(s.signals.readings.length).toBeGreaterThan(0);
    const [lo, hi] = POLICY_FORECAST_P_RANGE;
    const q = (key: string, deadlineT: number): ForecastQuestion => ({
      id: `t-${key}-${deadlineT}`, key, text: '测试题', askedDay: s.day, deadlineT, decisionId: null, p: null, resolved: false, outcome: null, resolvedDay: null,
    });
    const now = dayToYear(s.day);
    const ps = [1, 2, 3, 5, 8].map((y) => forecastProbability(s, q('AR', Math.floor(now) + y)));
    for (let i = 1; i < ps.length; i++) expect(ps[i]).toBeGreaterThanOrEqual(ps[i - 1]);
    expect(ps[ps.length - 1]).toBeGreaterThan(ps[0]);
    for (const p of ps) {
      expect(p).toBeGreaterThanOrEqual(lo);
      expect(p).toBeLessThanOrEqual(hi);
      expect(Math.abs(p * 100 - Math.round(p * 100))).toBeLessThan(1e-9);
    }
    expect(forecastProbability(s, q('AR', now - 0.1))).toBe(lo);
    // 时间跨度读数整体乘 4（约两次翻倍）：世界比参考世界线超前，同一道题的概率更高
    const mid = q('AR', Math.floor(now) + 2);
    const ahead = cloneState(s);
    for (const r of ahead.signals.readings) r.values.horizonHours *= 4;
    expect(forecastProbability(ahead, mid)).toBeGreaterThan(forecastProbability(s, mid));
    // 作为决策：发 answerForecast（不是 answerDecision），被接受，概率写进题目
    const t = cloneState(s);
    t.signals.questions.push(mid);
    openDecision(t, makeForecastDecision(t, mid));
    const acts = defaultPolicy(t);
    expect(answerOf(acts)).toBeNull();
    const a = acts.find((x) => x.type === 'answerForecast');
    expect(a).toBeDefined();
    expect(applyAction(t, a!).ok).toBe(true);
    expect(t.signals.questions.find((x) => x.id === mid.id)!.p).toBe(forecastProbability(s, mid));
    expect(t.events.pending).toBeNull();
  });
});

describe('M3 第二波：研究与监督', () => {
  const queueOf = (s: GameState): string[] => {
    const a = defaultPolicy(s).find((x) => x.type === 'setResearchQueue');
    return a && a.type === 'setResearchQueue' ? a.queue : s.tech.queue;
  };
  /** 把某个集团约束设成“正在卡、最紧”。 */
  const bind = (s: GameState, k: 'launch' | 'power'): GameState => {
    const t = cloneState(s);
    (k === 'launch' ? t.launch : t.ground).pressure = { demand: 100, supply: 1 };
    return t;
  };

  it('研究队列：开局就排；排的节点都没锁定、没做完，前置要么已完成要么排在前面；能被接受', () => {
    const s = afterMerger();
    const q = queueOf(s);
    expect(q.length).toBeGreaterThan(0);
    expect(q.length).toBeLessThanOrEqual(TECH_QUEUE_MAX);
    q.forEach((id, i) => {
      const n = TECH_NODES.find((x) => x.id === id)!;
      expect(n.locked || n.carrier.kind !== 'research' || s.tech.done.includes(id), id).toBe(false);
      for (const p of n.prereqs) expect(s.tech.done.includes(p) || q.slice(0, i).includes(p), `${id} 的前置 ${p}`).toBe(true);
    });
    expect(techResearchable(s, TECH_NODES.find((x) => x.id === q[0])!)).toBe(true);
    expect(applyAction(cloneState(s), { type: 'setResearchQueue', queue: q }).ok).toBe(true);
  });

  // M4-I 起队列也排下一阶段的预研节点，但排在当前阶段的节点后面；这里阶段一能排的节点就排满了 TECH_QUEUE_MAX 格（预研见下面「M4-I」一组）
  it('研究队列按瓶颈排：卡发射时可靠度研究打头、太阳翼跟上；卡电力时储能配自建电源打头；有无人看管的委托时评测打头；阶段一的节点排满时不排阶段二的', () => {
    const s = afterMerger();
    s.tech.done.push('shipReflight'); // 复飞完工以后发射分支的节点才能研究
    const launch = queueOf(bind(s, 'launch'));
    // 压周转的 padRapid 在阶段二（PLAN 的发射分支顺序），阶段一能排的是失败率和整星比功率
    expect(launch.slice(0, 2)).toEqual(['flightReliability', 'rosaFlex']);
    expect(launch).not.toContain('padRapid');
    expect(launch.every((id) => TECH_NODES.find((x) => x.id === id)!.phase <= 1)).toBe(true);
    expect(queueOf(bind(s, 'power'))[0]).toBe('storageSelfPower');
    const unsup = bind(s, 'launch');
    unsup.oversight.unsupervisedSlots = 1;
    expect(queueOf(unsup)[0]).toBe('evals');
  });

  it('做到一半的节点先做完再换；委托了自动研究时默认策略不排队列，由域函数排（同一条规则）', () => {
    const s = afterMerger();
    s.tech.done.push('shipReflight');
    const t = bind(s, 'launch');
    t.tech.queue = ['continuousBoring'];
    t.tech.progress = { continuousBoring: 100 };
    expect(queueOf(t).slice(0, 2)).toEqual(['continuousBoring', 'flightReliability']);
    const want = queueOf(s);
    const d = cloneState(s);
    d.oversight.delegations.autoResearch = { autonomy: 1, sinceDay: 0, lastRunDay: null };
    expect(defaultPolicy(d).some((a) => a.type === 'setResearchQueue')).toBe(false);
    expect(DOMAIN_POLICIES.autoResearch(d)).toEqual([{ type: 'setResearchQueue', queue: want }]);
  });

  // M4 修复 G8（研究空转 S14）：队列永远有向物理极限收敛的可重复节点，“排不出队列就降到维持水平”（POLICY_RESEARCH_IDLE_SHARE）不再触发。
  // 原来这条测试断言当前与下一阶段的树都做完以后支出降到维持水平、进阶段二再恢复；改成断言不降、研发自动化以后照常加码。
  it('研究支出：当前与下一阶段的科技树都做完以后，队列里还有可重复节点，支出不降到维持水平；研发自动化以后照常加码', () => {
    const s = afterMerger();
    const idle = GROK_RESEARCH_USD_PER_YEAR_START * POLICY_RESEARCH_IDLE_SHARE;
    const spendOf = (x: GameState): number | null => {
      const a = defaultPolicy(x).find((y) => y.type === 'setResearchSpend');
      return a && a.type === 'setResearchSpend' ? a.usdPerYear : null;
    };
    const queueOfPolicy = (x: GameState): string[] => {
      const a = defaultPolicy(x).find((y) => y.type === 'setResearchQueue');
      return a && a.type === 'setResearchQueue' ? a.queue : x.tech.queue;
    };
    // M4-I（调度方 R-8，采用预研）：只把阶段一的普通节点标成完成时，队列里还有阶段二的预研节点，支出不降
    for (const n of TECH_NODES) if (n.phase <= 1 && n.carrier.kind === 'research' && n.approach === undefined) s.tech.done.push(n.id);
    recomputeTechEffects(s);
    expect(queueOfPolicy(s)).not.toHaveLength(0);
    expect(spendOf(s)).toBeNull();
    // 阶段二的普通节点也预研完（记在 preResearched）：队列只剩阶段一解锁的三个可重复节点（芯片能效、太阳翼、Optimus 降本），支出照样不降
    for (const n of TECH_NODES) if (n.phase === 2 && n.carrier.kind === 'research' && n.approach === undefined) s.tech.preResearched.push(n.id);
    const q = queueOfPolicy(s);
    expect([...q].sort()).toEqual(['chipEfficiencyIteration', 'optimusCostIteration', 'solarArrayIteration']);
    expect(spendOf(s)).toBeNull();
    expect(s.grok.researchUsdPerYear).not.toBe(idle);
    const ar = cloneState(s);
    ar.events.announced.push('ms:AR');
    expect(spendOf(ar)).toBe(GROK_RESEARCH_USD_PER_YEAR_START * WM_AR_SURGE_MULT);
  });

  it('M4-I 预研：阶段一的节点排在前面，后面接阶段二的（要先研究才能立项的 deepFoundation 打头），不排阶段三的；前置要么已完成要么排在前面；能被接受', () => {
    const s = afterMerger();
    const left = ['evals', 'redTeam', 'interpretability'];
    for (const n of TECH_NODES) if (n.phase <= 1 && n.carrier.kind === 'research' && n.approach === undefined && !left.includes(n.id)) s.tech.done.push(n.id);
    recomputeTechEffects(s);
    const q = queueOf(s);
    expect(q.length).toBe(TECH_QUEUE_MAX);
    expect([...q.slice(0, left.length)].sort()).toEqual([...left].sort());
    const rest = q.slice(left.length).map((id) => TECH_NODES.find((x) => x.id === id)!);
    // M4 修复 G8：普通节点最多占 TECH_QUEUE_MAX − 1 格，队尾留给向物理极限收敛的可重复节点（阶段一解锁的三个，前置已完成）
    const normal = rest.filter((n) => n.approach === undefined);
    const reps = rest.filter((n) => n.approach !== undefined);
    expect(reps.length).toBeGreaterThan(0);
    expect(rest.slice(normal.length)).toEqual(reps);
    expect(reps.every((n) => n.phase === 1)).toBe(true);
    expect(normal.every((n) => n.phase === 2)).toBe(true);
    expect(normal[0].id).toBe('deepFoundation');
    q.forEach((id, i) => {
      for (const p of TECH_NODES.find((x) => x.id === id)!.prereqs) expect(s.tech.done.includes(p) || q.slice(0, i).includes(p), `${id} 的前置 ${p}`).toBe(true);
    });
    expect(applyAction(cloneState(s), { type: 'setResearchQueue', queue: q }).ok).toBe(true);
  });

  it('M4-I 可重复节点（发射降本迭代）：所属阶段已到、做完一级、没到上限时排在队尾；队列满了而它做到一半时占最后一格；到上限不排', () => {
    const LCI = 'launchCostIteration';
    const max = TECH_NODES.find((x) => x.id === LCI)!.maxLevel!;
    // 阶段二的第一次询问只换卫星规格档、不跑日常操作；这里直接问自动研究那一段（同一条规则）
    const p2QueueOf = (x: GameState): string[] => {
      const a = DOMAIN_POLICIES.autoResearch(x).find((y) => y.type === 'setResearchQueue');
      return a && a.type === 'setResearchQueue' ? a.queue : x.tech.queue;
    };
    const base = afterMerger();
    base.phase.current = 2;
    // 阶段二以内的节点全做完、阶段三的只剩一个没预研：队列 = 那一个 + 队尾的下一级
    const all = cloneState(base);
    const p3Left = 'scalableOversight';
    for (const n of TECH_NODES) {
      if (n.carrier.kind !== 'research') continue;
      if (n.phase <= 2) all.tech.done.push(n.id);
      else if (n.phase === 3 && n.id !== p3Left) all.tech.preResearched.push(n.id);
    }
    all.tech.levels[LCI] = 1;
    recomputeTechEffects(all);
    // M4 修复 G8：发射降本迭代照 M4 的规则排在普通节点的队尾；再往后是向物理极限收敛的可重复节点（阶段二以内解锁的四个，按下一级工作量 / 基数升序）
    const isApproach = (id: string): boolean => TECH_NODES.find((x) => x.id === id)!.approach !== undefined;
    const qa = p2QueueOf(all);
    expect(qa.filter((id) => !isApproach(id))).toEqual([p3Left, LCI]);
    expect(qa.slice(2).every(isApproach)).toBe(true);
    const capped = cloneState(all);
    capped.tech.levels[LCI] = max;
    expect(p2QueueOf(capped)).not.toContain(LCI);
    // 只做完阶段一和它自己（及前置）：阶段二的节点排满队列，它没进度时不排，做到一半时占最后一格
    const full = cloneState(base);
    for (const n of TECH_NODES) if (n.phase <= 1 && n.carrier.kind === 'research') full.tech.done.push(n.id);
    full.tech.done.push('orbitalRefuelNode', 'fullReuseCost', LCI);
    full.tech.levels[LCI] = 1;
    recomputeTechEffects(full);
    expect(p2QueueOf(full)).toHaveLength(TECH_QUEUE_MAX);
    expect(p2QueueOf(full)).not.toContain(LCI);
    full.tech.progress[LCI] = 100;
    const qf = p2QueueOf(full);
    expect(qf).toHaveLength(TECH_QUEUE_MAX);
    // G8：普通节点那一段的最后一格（最后一格留给向物理极限收敛的可重复节点）
    expect(qf[TECH_QUEUE_MAX - 2]).toBe(LCI);
    expect(isApproach(qf[TECH_QUEUE_MAX - 1])).toBe(true);
  });

  it('研究支出：平时维持开局水平；研发自动化宣布以后提到 WM_AR_SURGE_MULT 倍；现金少而钱紧时减半，钱不紧了再恢复', () => {
    const spendOf = (s: GameState): number | null => {
      const a = defaultPolicy(s).find((x) => x.type === 'setResearchSpend');
      return a && a.type === 'setResearchSpend' ? a.usdPerYear : null;
    };
    const s = afterMerger();
    expect(s.grok.researchUsdPerYear).toBe(GROK_RESEARCH_USD_PER_YEAR_START);
    expect(spendOf(s)).toBeNull();
    const ar = cloneState(s);
    ar.events.announced.push('ms:AR');
    expect(spendOf(ar)).toBe(GROK_RESEARCH_USD_PER_YEAR_START * WM_AR_SURGE_MULT);
    const cut = GROK_RESEARCH_USD_PER_YEAR_START * POLICY_RESEARCH_TIGHT_SHARE;
    const poor = squeezed(s);
    expect(spendOf(poor)).toBe(cut);
    // 已经降过：只要还紧就维持（现金回来了也不来回改）；不紧了才恢复
    const still = cloneState(s);
    still.grok.researchUsdPerYear = cut;
    still.finance.pressure = { demand: 10, supply: 1 };
    expect(spendOf(still)).toBeNull();
    const eased = cloneState(still);
    eased.finance.pressure = { demand: 1, supply: 10 };
    expect(spendOf(eased)).toBe(GROK_RESEARCH_USD_PER_YEAR_START);
  });

  it('监督预算：没有委托、风险为 0 时一分不花；有业务域委托出去（或风险不为 0）才把治理团队与安全研究补到下限，只往上补', () => {
    const budgetOf = (s: GameState): Action | null => defaultPolicy(s).find((x) => x.type === 'setOversightBudget') ?? null;
    const s = afterMerger();
    expect(budgetOf(s)).toBeNull();
    // 解锁了调度员但什么都没委托：不补（没有委托，风险不会涨）
    const u = cloneState(s);
    u.tech.done.push('grokDispatcher');
    recomputeTechEffects(u);
    expect(u.tech.flags.dispatcher).toBe(true);
    expect(budgetOf(u)).toBeNull();
    // 玩家委托了发射排程：补到下限；默认策略只是不再发这个域的行动，此外多一条预算
    const d = cloneState(u);
    d.oversight.delegations.launchOps = { autonomy: 1, sinceDay: 0, lastRunDay: null };
    expect(budgetOf(d)).toEqual({ type: 'setOversightBudget', governanceUsdPerYear: POLICY_GOVERNANCE_USD_PER_YEAR, safetyUsdPerYear: POLICY_SAFETY_USD_PER_YEAR });
    expect(defaultPolicy(d).filter((a) => a.type !== 'setOversightBudget')).toEqual(defaultPolicy(u).filter((a) => a.type !== 'setLaunchPlan'));
    const high = cloneState(d);
    high.oversight.governanceUsdPerYear = 5e9;
    high.oversight.safetyUsdPerYear = 1e8;
    expect(budgetOf(high)).toEqual({ type: 'setOversightBudget', governanceUsdPerYear: 5e9, safetyUsdPerYear: POLICY_SAFETY_USD_PER_YEAR });
    const set = cloneState(d);
    set.oversight.governanceUsdPerYear = POLICY_GOVERNANCE_USD_PER_YEAR;
    set.oversight.safetyUsdPerYear = POLICY_SAFETY_USD_PER_YEAR;
    expect(budgetOf(set)).toBeNull();
    // 出过事（风险不为 0）而没有委托（例如读旧档、收回之后）：同样补预算，让风险回到 0
    const risky = cloneState(s);
    risky.oversight.risk = 0.2;
    expect(budgetOf(risky)).not.toBeNull();
    // 这些情形里都不发委托（自动研究没解锁），也不碰玩家对其余业务域的委托
    for (const x of [s, u, d, risky]) expect(defaultPolicy(x).some((a) => a.type === 'setDelegation')).toBe(false);
  });
});

describe('M3 第二波：默认策略委托自动研究', () => {
  /**
   * 解锁调度员和自动研究，把玩家的 Grok 推到研发自动化之后 dG 个量级：研发自动化在日志里公开，季度快照的前沿与玩家同高（上限放开，
   * 玩家的倍数只由自己的能力决定）。G5 起默认策略只读公开量（公开参数的 G_AR、events.announced、markets.snapshot）。
   */
  function pastAR(dG = 1, seed = SEED): GameState {
    const s = afterMerger(seed);
    for (const flag of ['dispatcher', 'autoResearch'] as const) {
      const n = TECH_NODES.find((x) => x.unlocks.includes(flag))!;
      if (!s.tech.done.includes(n.id)) s.tech.done.push(n.id);
    }
    recomputeTechEffects(s);
    expect(s.tech.flags.dispatcher && s.tech.flags.autoResearch).toBe(true);
    if (!s.events.announced.includes('ms:AR')) s.events.announced.push('ms:AR');
    s.grok.G = publicResearchParams().G_AR + dG;
    s.markets.snapshot.G = s.grok.G;
    expect(researchAmplification(s)).toBeGreaterThan(AMDAHL_AT_AR);
    expect(pastResearchAutomation(s)).toBe(true);
    return s;
  }
  const delegationOf = (acts: Action[]): number | null => {
    const a = acts.find((x) => x.type === 'setDelegation');
    if (!a || a.type !== 'setDelegation') return null;
    expect(a.domain).toBe('autoResearch');
    return a.autonomy;
  };
  /** 受管资金池的营收给大一些，治理预算的上限（营收的 POLICY_GOVERNANCE_MAX_REVENUE_SHARE）够补好几格。 */
  const rich = (s: GameState): GameState => { const t = cloneState(s); t.finance.revenue.smoothPerYear.spacex = 1e12; return t; };
  const H = 1 + POLICY_AUTORESEARCH_HEADROOM;

  it('越过研发自动化、解锁以后委托：选占用（留余量）放得进容量的最高档，需要时先补治理预算；第二天的占用不超过容量', () => {
    for (const s of [pastAR(1), rich(pastAR(1)), rich(pastAR(0.3))]) {
      const acts = defaultPolicy(s);
      const a = delegationOf(acts);
      expect(a).not.toBeNull();
      expect(a!).toBeGreaterThan(0);
      // 先发预算再发委托
      const iB = acts.findIndex((x) => x.type === 'setOversightBudget'), iD = acts.findIndex((x) => x.type === 'setDelegation');
      expect(iB).toBeGreaterThanOrEqual(0);
      expect(iB).toBeLessThan(iD);
      const t = cloneState(s);
      for (const x of acts) expect(applyAction(t, x).ok, x.type).toBe(true);
      const gov = t.oversight.governanceUsdPerYear;
      expect(gov).toBeGreaterThanOrEqual(POLICY_GOVERNANCE_USD_PER_YEAR);
      expect(oversightUsage(t) * H).toBeLessThanOrEqual(capacityWithGovernance(t, gov) + 1e-9);
      // 高一档（若有）在治理预算的上限之内也放不下，否则就该选它
      if (a! < 3) {
        const govMax = Math.max(gov, POLICY_GOVERNANCE_MAX_REVENUE_SHARE * governedRevenuePerYear(t));
        expect(autoResearchSlots(t, a! + 1) * H).toBeGreaterThan(capacityWithGovernance(t, govMax));
      }
      // 委托之后的下一个询问日不再改档（同一状态）
      expect(delegationOf(defaultPolicy(t))).toBeNull();
      stepDayInPlace(t);
      expect(t.oversight.unsupervisedSlots).toBe(0);
      expect(t.oversight.usedSlots).toBeLessThanOrEqual(t.oversight.capacitySlots);
      // M5 D5a：研发自动化之后对齐从 0 起追（Δ > 0），全有人看管时也有一点看不住（miss(Δ) > 0），风险不再恰好是 0；选中的档 r* 在线内
      expect(riskEquilibrium(t)).toBeLessThanOrEqual(POLICY_AR_RISK_EQ_MAX);
      expect(t.oversight.risk).toBeLessThan(0.01);
    }
    // 营收大、治理预算补得起时档位更高
    expect(delegationOf(defaultPolicy(rich(pastAR(1))))!).toBeGreaterThanOrEqual(delegationOf(defaultPolicy(pastAR(1)))!);
  });

  it('还没越过研发自动化、或者没解锁“自动研究”时不委托，也不收回玩家自己的委托；对齐风险到了事故线不新委托', () => {
    const pre = pastAR(1);
    pre.grok.G = publicResearchParams().G_AR - 1;
    pre.events.announced = pre.events.announced.filter((k) => k !== 'ms:AR');   // 研发自动化还没在日志里公开
    expect(pastResearchAutomation(pre)).toBe(false);
    expect(delegationOf(defaultPolicy(pre))).toBeNull();
    const mine = cloneState(pre);
    mine.oversight.delegations.autoResearch = { autonomy: 2, sinceDay: 0, lastRunDay: null };
    expect(delegationOf(defaultPolicy(mine))).toBeNull();
    const locked = pastAR(1);
    locked.tech.flags.autoResearch = false;
    expect(delegationOf(defaultPolicy(locked))).toBeNull();
    const risky = pastAR(1);
    risky.oversight.risk = ALIGNMENT_INCIDENT_RISK;
    expect(delegationOf(defaultPolicy(risky))).toBeNull();
    // 已经委托着、风险在事故线以上：照常按容量管档位（出事时由事故决策收回）
    const held = cloneState(risky);
    held.oversight.delegations.autoResearch = { autonomy: 1, sinceDay: 0, lastRunDay: null };
    expect(defaultPolicy(held).some((a) => a.type === 'setDelegation' && a.autonomy === 0)).toBe(false);
  });

  it('现金少而钱紧时不加治理预算，只在现有容量里选档；放不下就降档，一档都放不下就收回', () => {
    const s = rich(pastAR(1));
    const full = delegationOf(defaultPolicy(s))!;
    const poor = squeezed(s);
    const acts = defaultPolicy(poor);
    const budget = acts.find((x) => x.type === 'setOversightBudget');
    expect(budget).toMatchObject({ governanceUsdPerYear: POLICY_GOVERNANCE_USD_PER_YEAR });
    const a = delegationOf(acts) ?? 0;
    expect(a).toBeLessThanOrEqual(full);
    if (a > 0) expect(autoResearchSlots(poor, a) * H).toBeLessThanOrEqual(capacityWithGovernance(poor, POLICY_GOVERNANCE_USD_PER_YEAR));
    // 已经完全自主地委托着、占用放不下：降档
    const over = cloneState(poor);
    over.oversight.delegations.autoResearch = { autonomy: 3, sinceDay: 0, lastRunDay: null };
    expect(autoResearchSlots(over, 3) * H).toBeGreaterThan(capacityWithGovernance(over, POLICY_GOVERNANCE_USD_PER_YEAR));
    expect(delegationOf(defaultPolicy(over))).toBe(a);
    // Grok 远远越过研发自动化：最低一档也放不下 → 收回
    const far = squeezed(pastAR(6));
    far.oversight.delegations.autoResearch = { autonomy: 1, sinceDay: 0, lastRunDay: null };
    expect(autoResearchSlots(far, 1) * H).toBeGreaterThan(capacityWithGovernance(far, POLICY_GOVERNANCE_USD_PER_YEAR));
    expect(delegationOf(defaultPolicy(far))).toBe(0);
  });

  it('只动自动研究：玩家委托着的其余业务域照旧，它们的占用也算进容量', () => {
    const s = rich(pastAR(1));
    s.oversight.delegations.launchOps = { autonomy: 3, sinceDay: 0, lastRunDay: null };
    s.oversight.delegations.buildout = { autonomy: 2, sinceDay: 0, lastRunDay: null };
    const acts = defaultPolicy(s);
    expect(acts.filter((x) => x.type === 'setDelegation').length).toBe(1);
    const t = cloneState(s);
    for (const x of acts) expect(applyAction(t, x).ok, x.type).toBe(true);
    expect(t.oversight.delegations.launchOps.autonomy).toBe(3);
    expect(t.oversight.delegations.buildout.autonomy).toBe(2);
    expect(oversightUsage(t) * H).toBeLessThanOrEqual(capacityWithGovernance(t, t.oversight.governanceUsdPerYear) + 1e-9);
    expect(oversightUsage(t)).toBeGreaterThan(DELEGATION_SLOTS_BY_AUTONOMY[3] + DELEGATION_SLOTS_BY_AUTONOMY[2]);
  });
});
