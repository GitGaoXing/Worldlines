// M3 实现包 E：世界线事件对游戏层的影响、监管裁决与世界里程碑决策。

import { describe, expect, it } from 'vitest';
import { createInitialState, cloneState, type GameState } from '../src/sim/state';
import { advance, stepDayInPlace } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import {
  makeRegulatoryDecision, makeWorldMilestoneDecision, openDecision, paradigmWallActive, regulatorySlowdownFactor, type DecisionKind,
} from '../src/sim/events';
import { answerDefaultsPolicy } from '../src/sim/policy';
import { totalCash } from '../src/sim/economy';
import { stepGround } from '../src/sim/ground';
import type { Project } from '../src/sim/projects';
import {
  REG_BASE_FACTOR, REG_COMPLY_SHIFT_YEARS, REG_DEFY_BONUS, WM_AR_SURGE_MULT, WM_ROB_EARLY_COST_USD,
} from '../src/data/balance';

function started(seed = 3, over?: Partial<GameState['world']['params']>): GameState {
  const s = createInitialState(seed, over ? { paramsOverride: over } : {});
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 让游戏层处在监管减速里（世界层的 govUntil 设到两年后）。 */
function withGov(s: GameState, years = 2): GameState {
  s.world.state.govUntil = s.world.reading.t + years;
  return s;
}

function answer(s: GameState, optionId: string): void {
  const d = s.events.pending!;
  expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId }).ok).toBe(true);
}

describe('监管减速的游戏层倍数', () => {
  it('没有减速时是 1；减速期内约为一半（含信誉项）；合规提前量用完后回到 1', () => {
    const s = started();
    expect(regulatorySlowdownFactor(s)).toBe(1);
    withGov(s);
    const f = regulatorySlowdownFactor(s);
    expect(f).toBeGreaterThan(0.25);
    expect(f).toBeLessThan(0.7);
    expect(f).toBeCloseTo(REG_BASE_FACTOR + (0.1 * (s.projects.credibility - 50)) / 50, 12);
    s.events.regShiftYears = 5;
    expect(regulatorySlowdownFactor(s)).toBe(1);
  });

  it('项目推进速度被倍数压低：同样的钱，进度约为一半', () => {
    const a = started(5), b = cloneState(a);
    withGov(b);
    const work = (s: GameState): number => s.projects.list.filter((p) => p.status === 'active').reduce((x, p) => x + p.workDays, 0);
    const w0 = work(a);
    for (let i = 0; i < 5; i++) { stepDayInPlace(a); stepDayInPlace(b); if (a.events.pending || b.events.pending) break; }
    const da = work(a) - w0, db = work(b) - w0;
    expect(da).toBeGreaterThan(0);
    expect(db / da).toBeGreaterThan(0.3);
    expect(db / da).toBeLessThan(0.8);
  });

  it('并网排队变长：同一个随机流状态，减速里新机房的排队日数 = 平时 ÷ 倍数', () => {
    const mk = (gov: boolean): { wait: number; f: number } => {
      const s = createInitialState(4242, { worldLine: 'reference' });
      if (gov) withGov(s);
      s.projects.list.push({
        id: 't1', template: 'groundDataCenter', label: 'x', unit: 'grok', size: 5e8, powerSource: 'grid', status: 'done', startDay: 0,
        plannedDays: 100, slip: 1, trueDays: 100, workDays: 100, funding: 2, costUsd: 0, spentUsd: 0, doneDay: 0, commitment: null, milestoneAsked: true,
      } as unknown as Project);
      s.projects.completedToday.push('t1');
      stepGround(s);
      return { wait: s.ground.sites[s.ground.sites.length - 1].gridReadyDay! - s.day, f: regulatorySlowdownFactor(s) };
    };
    const normal = mk(false), slow = mk(true);
    expect(normal.f).toBe(1);
    expect(slow.wait / normal.wait).toBeCloseTo(1 / slow.f, 1);
  });
});

describe('监管减速事件：日志与监管裁决', () => {
  it('世界线一旦触发减速：记日志、开监管裁决；合规缩短，减速结束时记日志', () => {
    const s = started(2, { gov: true, govLen: 2, G_AR: 0.2 });
    let guard = 0;
    while (!s.events.announced.includes('gov') && guard++ < 120) advance(s, 1, { policy: answerDefaultsPolicy });
    expect(s.events.announced).toContain('gov');
    expect(s.events.log.some((e) => e.text.includes('监管减速'))).toBe(true);
    const reg = [s.events.pending, ...s.events.queue].find((d) => d?.kind === 'regulatory');
    expect(reg).toBeTruthy();
    expect(reg!.defaultOptionId).toBe('comply');
    expect(regulatorySlowdownFactor(s)).toBeLessThan(1);
    const cash0 = totalCash(s);
    while (s.events.pending && s.events.pending.kind !== 'regulatory') answer(s, s.events.pending.defaultOptionId);
    answer(s, 'comply');
    expect(s.events.regShiftYears).toBeCloseTo(REG_COMPLY_SHIFT_YEARS, 6);
    expect(totalCash(s)).toBeLessThan(cash0);
    // 合规提前量够大时，下一天记“监管减速结束”
    s.events.regShiftYears = 10;
    while (s.events.pending) answer(s, s.events.pending.defaultOptionId);
    advance(s, 1, { policy: answerDefaultsPolicy });
    expect(s.events.announced).toContain('govEnd');
    expect(s.events.log.some((e) => e.text.includes('监管减速结束'))).toBe(true);
    expect(regulatorySlowdownFactor(s)).toBe(1);
  });

  it('三个选项：合规花钱涨信誉；硬顶罚款降信誉但倍数更高；游说抽 events 流，不动别的流', () => {
    const base = withGov(started(4));
    const cred0 = base.projects.credibility;
    const f0 = regulatorySlowdownFactor(base);

    const c = cloneState(base);
    openDecision(c, makeRegulatoryDecision(c));
    answer(c, 'comply');
    expect(c.projects.credibility).toBeGreaterThan(cred0);

    const d = cloneState(base);
    openDecision(d, makeRegulatoryDecision(d));
    const cash = totalCash(d);
    answer(d, 'defy');
    expect(d.projects.credibility).toBeLessThan(cred0);
    expect(totalCash(d)).toBeLessThan(cash);
    expect(d.events.regBonus).toBeCloseTo(REG_DEFY_BONUS, 12);
    expect(regulatorySlowdownFactor(d)).toBeGreaterThan(f0 - 0.1 * (cred0 - d.projects.credibility) / 50);

    const outcomes = new Set<string>();
    for (let seed = 1; seed < 40 && outcomes.size < 2; seed++) {
      const l = withGov(started(seed));
      const before = JSON.stringify({ ...l.rng, events: 0 });
      openDecision(l, makeRegulatoryDecision(l));
      const c0 = l.projects.credibility;
      answer(l, 'lobby');
      expect(JSON.stringify({ ...l.rng, events: 0 })).toBe(before);
      outcomes.add(l.events.regBonus > 0 ? 'win' : 'lose');
      if (l.events.regBonus > 0) expect(l.projects.credibility).toBe(c0);
      else expect(l.projects.credibility).toBeLessThan(c0);
    }
    expect(outcomes.size).toBe(2);
  });

  it('现金不足时合规按比例打折，不透支', () => {
    const s = withGov(started(6));
    for (const k of Object.keys(s.finance.pools) as (keyof typeof s.finance.pools)[]) s.finance.pools[k] = 0;
    openDecision(s, makeRegulatoryDecision(s));
    answer(s, 'comply');
    expect(s.events.regShiftYears).toBe(0);
    expect(totalCash(s)).toBe(0);
  });
});

describe('范式撞墙', () => {
  it('stall > 1 且前沿到达没撞墙时的门槛：开始记日志；研发自动化发生后结束', () => {
    const s = started(9, { stall: 2 });
    expect(paradigmWallActive(s)).toBe(false);
    s.world.reading.G = s.world.params.G_AR / 2 + 0.01;
    expect(paradigmWallActive(s)).toBe(true);
    stepDayInPlace(s);
    expect(s.events.announced).toContain('wall');
    expect(s.events.log.some((e) => e.text.includes('范式撞墙'))).toBe(true);
    while (s.events.pending) answer(s, s.events.pending.defaultOptionId);
    s.world.state.ms.AR = s.world.reading.t;
    expect(paradigmWallActive(s)).toBe(false);
    stepDayInPlace(s);
    expect(s.events.announced).toContain('wallEnd');
  });

  it('没有撞墙情景的世界线永远是 false', () => {
    const s = started(10, { stall: 1 });
    s.world.reading.G = 99;
    expect(paradigmWallActive(s)).toBe(false);
  });
});

describe('世界里程碑决策', () => {
  /** 推进到第 7 天开头（世界里程碑只在 day % 7 == 0 的一天检查），再设置里程碑。 */
  function atMilestone(key: 'AR' | 'AGI' | 'ROB', seed = 12): GameState {
    const s = started(seed);
    while (s.day < 7) advance(s, 1, { policy: answerDefaultsPolicy });
    expect(s.day).toBe(7);
    while (s.events.pending) answer(s, s.events.pending.defaultOptionId);
    s.world.state.ms[key] = s.world.reading.t;
    stepDayInPlace(s);
    return s;
  }

  it('AR、AGI、ROB 各开一个 worldMilestone 决策，默认选项能被接受；其他里程碑只记日志', () => {
    for (const k of ['AR', 'AGI', 'ROB'] as const) {
      const s = atMilestone(k);
      const d = [s.events.pending, ...s.events.queue].find((x) => x?.kind === 'worldMilestone');
      expect(d?.ref, k).toBe(k);
      expect(d!.options.some((o) => o.id === d!.defaultOptionId)).toBe(true);
      expect(d!.options.length).toBeGreaterThanOrEqual(2);
    }
    const s = started(12);
    while (s.day < 7) advance(s, 1, { policy: answerDefaultsPolicy });
    while (s.events.pending) answer(s, s.events.pending.defaultOptionId);
    s.world.state.ms.COG50 = s.world.reading.t;
    stepDayInPlace(s);
    expect([s.events.pending, ...s.events.queue].some((x) => x?.kind === 'worldMilestone')).toBe(false);
    expect(s.events.log.some((e) => e.text.includes('认知类工作过半'))).toBe(true);
  });

  it('AR：加大训练投入把研究支出乘上倍数；加大安全研究加预算；默认照常不变', () => {
    const run = (opt: string): GameState => {
      const s = atMilestone('AR');
      while (s.events.pending && s.events.pending.kind !== 'worldMilestone') answer(s, s.events.pending.defaultOptionId);
      const r0 = s.grok.researchUsdPerYear, sf0 = s.oversight.safetyUsdPerYear;
      answer(s, opt);
      if (opt === 'surge') expect(s.grok.researchUsdPerYear).toBeCloseTo(r0 * WM_AR_SURGE_MULT, 3);
      else expect(s.grok.researchUsdPerYear).toBe(r0);
      if (opt === 'safety') expect(s.oversight.safetyUsdPerYear).toBeGreaterThan(sf0);
      else expect(s.oversight.safetyUsdPerYear).toBe(sf0);
      return s;
    };
    run('steady'); run('surge'); run('safety');
  });

  it('ROB：提前布局花钱、涨信誉、留标记；观望什么都不变', () => {
    const s = atMilestone('ROB');
    while (s.events.pending && s.events.pending.kind !== 'worldMilestone') answer(s, s.events.pending.defaultOptionId);
    const w = cloneState(s);
    const cash = totalCash(s), cred = s.projects.credibility;
    answer(s, 'early');
    expect(cash - totalCash(s)).toBeGreaterThan(0);
    expect(cash - totalCash(s)).toBeLessThanOrEqual(WM_ROB_EARLY_COST_USD + 1);
    expect(s.projects.credibility).toBeGreaterThan(cred);
    expect(s.events.announced).toContain('robEarly');
    const cash2 = totalCash(w);
    answer(w, 'wait');
    expect(totalCash(w)).toBe(cash2);
    expect(w.events.announced).not.toContain('robEarly');
  });

  it('草稿：未知键给单选项；每个草稿的默认选项存在', () => {
    const s = started();
    for (const k of ['AR', 'AGI', 'ROB', 'PHYS50'] as const) {
      const d = makeWorldMilestoneDecision(s, k);
      expect(d.kind).toBe<DecisionKind>('worldMilestone');
      expect(d.options.some((o) => o.id === d.defaultOptionId)).toBe(true);
    }
    for (const c of ['start', 'followUp', 'hearing'] as const) expect(makeRegulatoryDecision(s, c).options.length).toBe(3);
  });
});

describe('确定性', () => {
  it('同一状态、同一回答序列：减速期内两条路径逐位相同', () => {
    const a = withGov(started(14)), b = cloneState(a);
    advance(a, 60, { policy: answerDefaultsPolicy });
    advance(b, 60, { policy: answerDefaultsPolicy });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
