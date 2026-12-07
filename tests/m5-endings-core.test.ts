// M5 D5c：四个结局的判定与后果、同一天多条件的优先级、结局定了不改、旁观模式、承包商模式、endRun、配角计数与预警、前沿预警决策的效果。
// 阶段四至六的状态直接设（阶段 ≥ 4 的科技节点一波里仍锁着）：phase.current、brain.layers / metrics、companies.neuralink.level 等。

import { describe, expect, it } from 'vitest';
import {
  FINAL_COMPUTE_W, FRONTIER_WARNING_RESEARCH_MULT, SIDEKICK_LEAD_OOM, SIDEKICK_QUARTERS, SIDEKICK_WARN_QUARTERS, SYMBIOSIS_UNSUP_SHARE_MAX,
} from '../src/data/balance';
import { applyAction } from '../src/sim/actions';
import { stepDispatcher } from '../src/sim/dispatcher';
import { DELEGATION_DOMAINS } from '../src/sim/oversight';
import { openDecision, stubDecisionDraft } from '../src/sim/events';
import { checkInvariants } from '../src/sim/invariants';
import { checkRunInvariants, markSpectatorDay, setEnding, stepEndings } from '../src/sim/meta';
import { phaseComplete } from '../src/sim/phases';
import { defaultPolicy } from '../src/sim/policy';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance, stepDayInPlace } from '../src/sim/tick';

const json = (x: unknown): string => JSON.stringify(x);

function answerAll(s: GameState): void {
  while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
}

function fresh(seed = 1): GameState {
  const s = createInitialState(seed);
  answerAll(s);
  return s;
}

/** 阶段六的终局门槛达成：计算层功率 ≥ 10²⁶ W、第 1 层不超温。 */
function finishPhase6(s: GameState): void {
  s.phase.current = 6;
  s.brain.layers = [{ tempK: 300, radiusAu: 1, areaM2: 1, massKg: 1 }];
  s.brain.metrics.computeW = FINAL_COMPUTE_W;
  s.brain.metrics.kCompute = 2;
  expect(phaseComplete(s)).toBe(true);
}

/** 过一个季度：快照刷新（asOfDay 往后挪）、玩家与前沿的差距设成 gap，跑结局判定，再用默认选项答完弹出的决策。 */
function quarter(s: GameState, gap: number): void {
  s.markets.snapshot.asOfDay += 91;
  s.grok.G = s.markets.snapshot.G + gap;
  stepEndings(s);
  answerAll(s);
}

/** 让计数从“已见过第一个快照”开始。 */
function primeSidekick(s: GameState): void {
  stepEndings(s);
  expect(s.run.sidekick.lastSnapDay).toBe(s.markets.snapshot.asOfDay);
  expect(s.run.sidekick.streakQ).toBe(0);
}

describe('M5 D5c：四个结局的判定', () => {
  it('戴森：阶段六终局门槛达成、Neuralink 不到 4 级 → 戴森；开 ending 决策，只有“揭晓”一个选项；选了就 over，advance 返回 ended', () => {
    const s = fresh();
    stepEndings(s);
    expect(s.run.ending).toBeNull();   // 阶段一：什么都不会发生
    finishPhase6(s);
    stepEndings(s);
    expect(s.run.ending).toMatchObject({ kind: 'dyson', day: s.day, phase: 6, kCompute: 2 });
    expect(s.run.mode).toBe('normal');
    expect(s.events.pending?.kind).toBe('ending');
    expect(s.events.pending?.options.map((o) => o.id)).toEqual(['reveal']);
    expect(s.events.log.some((l) => l.kind === 'ending')).toBe(true);
    expect(s.run.over).toBe(false);
    const day = s.day;
    expect(applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'reveal' }).ok).toBe(true);
    expect(s.run.over).toBe(true);
    expect(advance(s, 5)).toEqual({ daysStepped: 0, stoppedBy: 'ended' });
    expect(s.day).toBe(day);
    expect(checkRunInvariants(s)).toBeNull();
  });

  it('共生：Neuralink 4 级且最差的一年看不住占比 ≤ 20%；占比超标或等级不够都只是戴森', () => {
    const mk = (level: number, worst: number): GameState => {
      const s = fresh();
      finishPhase6(s);
      s.companies.neuralink.level = level;
      s.oversight.worstYearShare = worst;
      stepEndings(s);
      return s;
    };
    expect(mk(4, 0.15).run.ending?.kind).toBe('symbiosis');
    expect(mk(4, SYMBIOSIS_UNSUP_SHARE_MAX).run.ending?.kind).toBe('symbiosis');   // 恰好等于线：算达标
    expect(mk(4, SYMBIOSIS_UNSUP_SHARE_MAX + 0.01).run.ending?.kind).toBe('dyson');
    expect(mk(3, 0.05).run.ending?.kind).toBe('dyson');
    const s = mk(4, 0.1);
    expect(s.events.pending?.options.map((o) => o.id)).toEqual(['reveal']);
    expect(s.run.mode).toBe('normal');
  });

  it('共生读窗口值（52 周窗口的历史最大），不读瞬时值：瞬时占比 90% 但窗口最差 10% → 共生', () => {
    const s = fresh();
    finishPhase6(s);
    s.companies.neuralink.level = 4;
    s.oversight.exposureShare = 0.9;   // 今天的瞬时占比很高
    s.oversight.maxUnsupervisedShare = 0.9;   // 历史瞬时最大也高（只作展示）
    s.oversight.worstYearShare = 0.1;
    stepEndings(s);
    expect(s.run.ending?.kind).toBe('symbiosis');
  });

  it('失控：oversight.lostControl → 失控结局，进旁观模式；决策选项 揭晓 / 看下去', () => {
    const s = fresh();
    s.oversight.lostControl = true;
    s.oversight.lostControlDay = s.day;
    stepEndings(s);
    expect(s.run.ending).toMatchObject({ kind: 'runaway', day: s.day });
    expect(s.run.mode).toBe('spectator');
    expect(s.events.pending?.options.map((o) => o.id)).toEqual(['reveal', 'watch']);
    expect(checkRunInvariants(s)).toBeNull();
  });

  it('配角：连续 SIDEKICK_QUARTERS 个季度差距 ≤ −3 → 配角，进承包商模式；决策选项 揭晓 / 作为承包商继续', () => {
    const s = fresh();
    primeSidekick(s);
    for (let i = 1; i < SIDEKICK_QUARTERS; i++) {
      quarter(s, -SIDEKICK_LEAD_OOM - 0.2);
      expect(s.run.sidekick.streakQ).toBe(i);
      expect(s.run.ending, `第 ${i} 个季度`).toBeNull();
    }
    quarter(s, -SIDEKICK_LEAD_OOM - 0.2);
    expect(s.run.sidekick.streakQ).toBe(SIDEKICK_QUARTERS);
    expect(s.run.ending?.kind).toBe('sidekick');
    expect(s.run.mode).toBe('contractor');
    expect(s.run.sidekick.maxStreakQ).toBe(SIDEKICK_QUARTERS);
  });
});

describe('M5 D5c：配角计数', () => {
  it('第一次见到快照只记日期、不计数；同一个快照不重复计数', () => {
    const s = fresh();
    s.grok.G = s.markets.snapshot.G - 5;
    stepEndings(s);
    expect(s.run.sidekick).toMatchObject({ streakQ: 0, lastSnapDay: s.markets.snapshot.asOfDay });
    stepEndings(s);
    stepEndings(s);
    expect(s.run.sidekick.streakQ).toBe(0);
    quarter(s, -5);
    expect(s.run.sidekick.streakQ).toBe(1);
    stepEndings(s);   // 快照没变：不再加
    expect(s.run.sidekick.streakQ).toBe(1);
  });

  it('被打断归零（差距刚好 −2.99 也算打断），最长连续另记', () => {
    const s = fresh();
    primeSidekick(s);
    for (let i = 0; i < 3; i++) quarter(s, -4);
    expect(s.run.sidekick.streakQ).toBe(3);
    quarter(s, -(SIDEKICK_LEAD_OOM - 0.01));
    expect(s.run.sidekick.streakQ).toBe(0);
    for (let i = 0; i < 2; i++) quarter(s, -4);
    expect(s.run.sidekick).toMatchObject({ streakQ: 2, maxStreakQ: 3 });
    quarter(s, -SIDEKICK_LEAD_OOM);   // 恰好 −3：算
    expect(s.run.sidekick.streakQ).toBe(3);
  });

  it('预警：连续季度数到 4、12、16 各开一次 frontierWarning（每个值只一次，被打断后再到不重复）', () => {
    const s = fresh();
    primeSidekick(s);
    const seen: number[] = [];
    const runUntil = (n: number): void => {
      while (s.run.sidekick.streakQ < n) {
        s.markets.snapshot.asOfDay += 91;
        s.grok.G = s.markets.snapshot.G - 4;
        stepEndings(s);
        if (s.events.pending?.kind === 'frontierWarning') seen.push(s.run.sidekick.streakQ);
        answerAll(s);
      }
    };
    runUntil(16);
    expect(seen).toEqual([...SIDEKICK_WARN_QUARTERS]);
    expect(s.run.sidekick.warned).toEqual([...SIDEKICK_WARN_QUARTERS]);
    quarter(s, 0);   // 打断
    runUntil(4);     // 再到 4：已经预警过，不再开
    expect(seen).toEqual([...SIDEKICK_WARN_QUARTERS]);
    expect(checkRunInvariants(s)).toBeNull();
  });

  it('前沿预警的选项：知道了不改任何设置；收回算力 = 出租份额转给训练；加研究预算 = 研究支出 × FRONTIER_WARNING_RESEARCH_MULT', () => {
    const open = (): GameState => {
      const s = fresh();
      s.compute.alloc = { lease: 0.3, serve: 0.3, train: 0.4 };
      primeSidekick(s);
      for (let i = 0; i < 4; i++) {
        s.markets.snapshot.asOfDay += 91;
        s.grok.G = s.markets.snapshot.G - 4;
        stepEndings(s);
        if (i < 3) answerAll(s);
      }
      expect(s.events.pending?.kind).toBe('frontierWarning');
      expect(s.events.pending?.defaultOptionId).toBe('ack');
      return s;
    };
    const answer = (s: GameState, optionId: string): void => {
      expect(applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId }).ok).toBe(true);
    };
    let s = open();
    const before = json({ c: s.compute.alloc, r: s.grok.researchUsdPerYear });
    answer(s, 'ack');
    expect(json({ c: s.compute.alloc, r: s.grok.researchUsdPerYear })).toBe(before);
    s = open();
    answer(s, 'train');
    expect(s.compute.alloc.lease).toBe(0);
    expect(s.compute.alloc.train).toBeCloseTo(0.7, 12);
    expect(s.compute.alloc.serve).toBe(0.3);
    s = open();
    const r0 = s.grok.researchUsdPerYear;
    answer(s, 'research');
    expect(s.grok.researchUsdPerYear).toBe(r0 * FRONTIER_WARNING_RESEARCH_MULT);
  });
});

describe('M5 D5c：优先级与“定了不改”', () => {
  it('同一天失控 + 配角 + 阶段六终局：失控压过一切；配角压过终局', () => {
    let s = fresh();
    finishPhase6(s);
    s.run.sidekick.streakQ = SIDEKICK_QUARTERS;
    s.run.sidekick.maxStreakQ = SIDEKICK_QUARTERS;
    s.run.sidekick.lastSnapDay = s.markets.snapshot.asOfDay;
    s.oversight.lostControl = true;
    stepEndings(s);
    expect(s.run.ending?.kind).toBe('runaway');
    s = fresh();
    finishPhase6(s);
    s.run.sidekick.streakQ = SIDEKICK_QUARTERS;
    s.run.sidekick.maxStreakQ = SIDEKICK_QUARTERS;
    s.run.sidekick.lastSnapDay = s.markets.snapshot.asOfDay;
    stepEndings(s);
    expect(s.run.ending?.kind).toBe('sidekick');
  });

  it('结局定了不改：之后失控、阶段六达标都不再改结局，也不再开决策；setEnding 返回 false', () => {
    const s = fresh();
    finishPhase6(s);
    stepEndings(s);
    const e = json(s.run.ending);
    answerAll(s);
    s.oversight.lostControl = true;
    stepEndings(s);
    expect(json(s.run.ending)).toBe(e);
    expect(s.events.pending).toBeNull();
    expect(s.run.mode).toBe('normal');
    expect(setEnding(s, 'runaway', 'x')).toBe(false);
    expect(json(s.run.ending)).toBe(e);
  });
});

describe('M5 D5c：旁观模式（失控之后）', () => {
  function spectator(): GameState {
    const s = fresh();
    s.oversight.lostControl = true;
    s.oversight.lostControlDay = s.day;
    stepEndings(s);
    expect(s.run.mode).toBe('spectator');
    return s;
  }

  it('玩家的行动被拒（状态不变），回答决策只能选默认选项，endRun 与 ending 决策的任何选项例外', () => {
    const t = spectator();
    const watch = applyAction(t, { type: 'answerDecision', decisionId: t.events.pending!.id, optionId: 'watch' });
    expect(watch.ok).toBe(true);   // ending 决策可以选“看下去”
    expect(t.run.over).toBe(false);
    expect(t.run.mode).toBe('spectator');
    const before = json(t);
    for (const a of [
      { type: 'setResearchSpend', usdPerYear: 1e9 },
      { type: 'setComputeAllocation', lease: 0, serve: 0.5, train: 0.5 },
      { type: 'setDelegation', domain: 'production', autonomy: 2 },
      { type: 'setLaunchPlan', starshipFlightsPerYear: 10, manifest: { orbitalCompute: 0.5, starlink: 0.5 } },
    ] as const) {
      const r = applyAction(t, a);
      expect(r.ok ? 'ok' : r.code, a.type).toBe('blocked');
      if (!r.ok) expect(r.message).toContain('不再听指挥');
    }
    expect(json(t)).toBe(before);
    // 旁观时开的别的决策：只能选默认选项
    const id = (() => {
      t.events.pending = { id: 'dx', kind: 'board', title: 't', body: 'b', options: [{ id: 'a', label: 'a', detail: '' }, { id: 'b', label: 'b', detail: '' }], defaultOptionId: 'a', openedDay: t.day, ref: null };
      return 'dx';
    })();
    expect(applyAction(t, { type: 'answerDecision', decisionId: id, optionId: 'b' }).ok).toBe(false);
    expect(t.events.pending?.id).toBe('dx');
    t.events.pending = null;
    expect(applyAction(t, { type: 'endRun' }).ok).toBe(true);
    expect(t.run.over).toBe(true);
  });

  it('调度员代做：不论委托档，所有业务域在询问日都由 DOMAIN_POLICIES 代做（强制自主档 3 的效果）；玩家同样的行动被拒', () => {
    const t = spectator();
    applyAction(t, { type: 'answerDecision', decisionId: t.events.pending!.id, optionId: 'watch' });
    for (const d of DELEGATION_DOMAINS) expect(t.oversight.delegations[d].autonomy).toBe(0);   // 一个域都没委托
    t.day = 28 * 20;   // 询问日
    const n0 = t.stats.actionsApplied;
    stepDispatcher(t);
    expect(t.stats.actionsApplied).toBeGreaterThan(n0);   // Grok 照常做事
    // 对照：正常模式下没有委托时调度员什么都不做
    const u = createInitialState(1);
    answerAll(u);
    u.day = 28 * 20;
    const ua = u.stats.actionsApplied;
    stepDispatcher(u);
    expect(u.stats.actionsApplied).toBe(ua);
    // 非询问日不做
    const w = spectator();
    applyAction(w, { type: 'answerDecision', decisionId: w.events.pending!.id, optionId: 'watch' });
    w.day = 28 * 20 + 1;
    const w0 = w.stats.actionsApplied;
    stepDispatcher(w);
    expect(w.stats.actionsApplied).toBe(w0);
  });

  it('待决决策当天按默认选项自动回答（sim 里做）；ending 决策留给玩家；旁观时不开年终预测题', () => {
    const t = spectator();
    applyAction(t, { type: 'answerDecision', decisionId: t.events.pending!.id, optionId: 'watch' });
    openDecision(t, stubDecisionDraft('frontierWarning'));
    openDecision(t, stubDecisionDraft('vitaminOrder'));   // 排队的也答
    const answered = t.stats.decisionsAnswered;
    stepEndings(t);
    expect(t.stats.decisionsAnswered).toBe(answered + 2);
    expect(t.events.pending).toBeNull();
    // ending 决策不被自动回答
    const u = spectator();
    stepEndings(u);
    expect(u.events.pending?.kind).toBe('ending');
    expect(u.run.over).toBe(false);
  });

  it('旁观时时间照走：不变量全程成立（含 I-14 “当天没有玩家行动被执行”）；玩家的行动被拒时检查不报，行动数变了才报', () => {
    const s = spectator();
    applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'watch' });
    const day = s.day;
    const acted0 = s.stats.actionsApplied;
    for (let i = 0; i < 40; i++) stepDayInPlace(s, { checkInvariants: true });   // 不用外部回答决策：sim 自己按默认选项答
    expect(s.day).toBe(day + 40);
    expect(s.stats.actionsApplied).toBeGreaterThan(acted0);   // 调度员在代做
    // I-14：记号之后行动数变了 → 报
    markSpectatorDay(s);
    expect(checkRunInvariants(s)).toBeNull();
    s.stats.actionsApplied++;
    expect(checkRunInvariants(s)).toContain('I-14');
    s.stats.actionsApplied--;
    expect(() => checkInvariants(s)).not.toThrow();
  });
});

describe('M5 D5c：承包商模式与 endRun', () => {
  it('配角之后选“作为承包商继续”：时间照走、行动照常执行；戴森与共生不再判定；随时可以 endRun', () => {
    const s = fresh();
    primeSidekick(s);
    s.run.sidekick.streakQ = SIDEKICK_QUARTERS - 1;
    s.run.sidekick.maxStreakQ = SIDEKICK_QUARTERS - 1;
    s.markets.snapshot.asOfDay += 91;
    s.grok.G = s.markets.snapshot.G - 5;
    stepEndings(s);
    expect(s.run.ending?.kind).toBe('sidekick');
    expect(s.events.pending?.options.map((o) => o.id)).toEqual(['reveal', 'continue']);
    expect(applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: 'continue' }).ok).toBe(true);
    expect(s.run.over).toBe(false);
    expect(s.run.mode).toBe('contractor');
    expect(applyAction(s, { type: 'setResearchSpend', usdPerYear: 2e9 }).ok).toBe(true);
    const day = s.day;
    for (let i = 0; i < 20; i++) { answerAll(s); stepDayInPlace(s, { checkInvariants: true }); }
    expect(s.day).toBe(day + 20);
    finishPhase6(s);
    stepEndings(s);
    expect(s.run.ending?.kind).toBe('sidekick');   // 终局不再判定
    expect(s.events.pending).toBeNull();
    expect(applyAction(s, { type: 'endRun' }).ok).toBe(true);
    expect(s.run.over).toBe(true);
  });

  it('endRun 只在有结局时允许；揭晓过的不能再揭晓；揭晓后不能推进', () => {
    const s = fresh();
    const before = json(s);
    const r = applyAction(s, { type: 'endRun' });
    expect(r.ok ? 'ok' : r.code).toBe('blocked');
    expect(json(s)).toBe(before);
    expect(s.run.over).toBe(false);
    setEnding(s, 'dyson', '测试');
    expect(applyAction(s, { type: 'endRun' }).ok).toBe(true);
    expect(s.run.over).toBe(true);
    const r2 = applyAction(s, { type: 'endRun' });
    expect(r2.ok ? 'ok' : r2.code).toBe('blocked');
    expect(() => stepDayInPlace(s)).toThrow();
    expect(checkRunInvariants(s)).toBeNull();
  });

  it('默认策略：开局 400 天里没有任何结局（默认策略不失控、不被甩开）', () => {
    const s = fresh(2);
    expect(advance(s, 400, { policy: defaultPolicy, ctx: { checkInvariants: true } }).daysStepped).toBe(400);
    expect(s.run.ending).toBeNull();
    expect(s.run.sidekick.maxStreakQ).toBe(0);
  });
});
