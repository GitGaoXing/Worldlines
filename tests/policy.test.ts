// 默认策略（src/sim/policy.ts）：纯函数、只读公开状态、回答每一类决策、按公开计划推进阶段一、行动不被拒绝。
import { describe, expect, it } from 'vitest';
import { DAYS_PER_YEAR, POLICY_INTERVAL_DAYS, POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS } from '../src/data/balance';
import { applyAction, type Action } from '../src/sim/actions';
import { makeBoardDecision } from '../src/sim/economy';
import { makeLeaseExpiryDecision } from '../src/sim/compute';
import { makeModelReleaseDecision } from '../src/sim/research';
import { openDecision, type DecisionDraft, type DecisionKind } from '../src/sim/events';
import { starshipFlightsPerYearCap } from '../src/sim/launch';
import { currentSatTech, satSpec, specEffectiveW } from '../src/sim/orbital';
import { answerDefaultsPolicy, defaultPolicy, idlePolicy } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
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
  it('不读隐藏量：改动拖期系数、真实工期、世界线参数、并网日、审查期、加训收获，行动不变', () => {
    const perturb = (s: GameState): GameState => {
      const t = cloneState(s);
      for (const p of t.projects.list) { p.slip *= 3; p.trueDays *= 3; }
      const wp = t.world.params as unknown as Record<string, unknown>;
      for (const k of Object.keys(wp)) if (typeof wp[k] === 'number') wp[k] = (wp[k] as number) * 1.7 + 0.3;
      for (const x of t.ground.sites) if (x.gridReadyDay !== null) x.gridReadyDay += 999;
      t.companies.governance.merger.reviewEndDay = (t.companies.governance.merger.reviewEndDay ?? 0) + 999;
      t.grok.releaseBonusOOM = 0.77;
      return t;
    };
    const s = fresh();
    expect(defaultPolicy(perturb(s))).toEqual(defaultPolicy(s));
    for (let k = 0; k < 8; k++) {
      advance(s, 182, { policy: defaultPolicy });
      expect(defaultPolicy(perturb(s))).toEqual(defaultPolicy(s));
    }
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
      case 'merger': throw new Error('开局才有');
      default: throw new Error(`M3 的决策（${kind}）由各实现包补测试`);
    }
  };

  it('每一类决策都给出存在的选项，并且回答能被接受', () => {
    for (const kind of ['board', 'leaseExpiry', 'modelRelease', 'launchAnomaly', 'projectMilestone'] as const) {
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
  it('策略发出的行动（除决策回答外）在一整段阶段一里都不被拒绝', () => {
    const s = fresh();
    const rejected: string[] = [];
    while (s.day < 6 * DAYS_PER_YEAR && s.phase.current === 1) {
      let rounds = 0;
      while ((s.day % POLICY_INTERVAL_DAYS === 0 && rounds === 0) || (s.events.pending !== null && rounds < 16)) {
        rounds++;
        for (const a of defaultPolicy(s)) { const r = applyAction(s, a); if (!r.ok) rejected.push(`${s.day} ${a.type}: ${r.message}`); }
      }
      stepDayInPlace(s, { checkInvariants: true });
    }
    expect(s.phase.current).toBe(2);
    expect(rejected).toEqual([]);
  });
  it('只回答默认选项的策略不推进阶段一（对照）；什么都不做的策略遇到决策就停', () => {
    const s = fresh();
    advance(s, 3 * DAYS_PER_YEAR, { policy: answerDefaultsPolicy });
    expect(s.orbital.metrics.effectiveW).toBe(0);
    expect(advance(fresh(), 10, { policy: idlePolicy }).stoppedBy).toBe('decision');
  });
});
