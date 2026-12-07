// M5 D5c：校准分（Brier 与技巧分手算、少于 5 题不评、只认第一次作答、同一子集）、复制题（refP 与阈值、结算、题间隔）、
// 参数题（第 3、8 轮开、揭晓前不结算）、揭晓选择器在结局之前拒绝读隐藏量。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CAL_MIN_ANSWERS, CYCLE_Q_RATIOS, FORECAST_MIN_GAP_MINUTES, PARAM_Q_X_CHOICES_YEARS, PARAM_Q_X_FIRST_YEARS,
} from '../src/data/balance';
import { applyAction } from '../src/sim/actions';
import {
  calibrationSummary, revealAllowed, revealCycleSection, revealParamTable, revealQuestionTable, revealRunCard, revealTimeline, setEnding,
  type CalibrationRef,
} from '../src/sim/meta';
import { daysForMinutes } from '../src/sim/pacing';
import {
  addPendingSeeds, cyclePredictiveP, cycleQuestionThresholdDays, finishCycle, paramPosteriorP, paramPriorP, priorGrid, replicationGrid, startCycle,
  type CycleInputs,
} from '../src/sim/replication';
import { questionKind, settleCycleQuestion, type ForecastQuestion } from '../src/sim/signals';
import { createInitialState, type GameState } from '../src/sim/state';
import { stepDayInPlace } from '../src/sim/tick';

const json = (x: unknown): string => JSON.stringify(x);
const near = (a: number | null, b: number, d = 12): void => { expect(a).not.toBeNull(); expect(a as number).toBeCloseTo(b, d); };

function answerAll(s: GameState): void {
  while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
}

function q(id: string, p: number | null, outcome: boolean | null, refP?: CalibrationRef): ForecastQuestion {
  return {
    id, key: 'AR', text: id, askedDay: 0, deadlineT: 2030, decisionId: null, p, resolved: outcome !== null, outcome, resolvedDay: outcome !== null ? 1 : null,
    ...(refP ? { refP } : {}),
  };
}

// ============================================================================
// 校准分
// ============================================================================

describe('M5 D5c：校准分', () => {
  // 手算：p = [0.9, 0.8, 0.3, 0.6, 0.1]，结果 = [是, 是, 否, 否, 否]
  //   玩家：(0.1² + 0.2² + 0.3² + 0.6² + 0.1²) / 5 = (0.01 + 0.04 + 0.09 + 0.36 + 0.01) / 5 = 0.102
  //   先验答题者全答 0.5：每题 0.25 → 0.25；技巧分 = 1 − 0.102 / 0.25 = 0.592
  //   面板答题者 [0.8, 0.7, 0.4, 0.5, 0.2]：(0.04 + 0.09 + 0.16 + 0.25 + 0.04) / 5 = 0.116；比面板 = 1 − 0.102 / 0.116
  const P = [0.9, 0.8, 0.3, 0.6, 0.1], O = [true, true, false, false, false];
  const PRI = [0.5, 0.5, 0.5, 0.5, 0.5], PAN = [0.8, 0.7, 0.4, 0.5, 0.2];
  const five = (): ForecastQuestion[] => P.map((p, i) => q(`q${i + 1}`, p, O[i], { prior: PRI[i], panel: PAN[i] }));

  it('Brier 与技巧分：五道题的手算结果', () => {
    const c = calibrationSummary(five());
    expect(c.nAsked).toBe(5);
    expect(c.nAnswered).toBe(5);
    near(c.brier, 0.102);
    expect(c.rated).toBe(true);
    near(c.brierPrior, 0.25);
    near(c.brierPanel, 0.116);
    near(c.skill, 1 - 0.102 / 0.25);
    near(c.skillVsPanel, 1 - 0.102 / 0.116);
    expect(c.vsPrior.n).toBe(5);
    near(c.vsPrior.brierPlayer, 0.102);
  });

  it('全填 50% = 先验答题者：技巧分 0；比先验差为负', () => {
    const half = [0, 1, 2, 3, 4].map((i) => q(`h${i}`, 0.5, i % 2 === 0, { prior: 0.5 }));
    near(calibrationSummary(half).skill, 0);
    const bad = [0, 1, 2, 3, 4].map((i) => q(`b${i}`, 0.9, false, { prior: 0.5 }));
    near(calibrationSummary(bad).skill, 1 - 0.81 / 0.25);
  });

  it('少于 CAL_MIN_ANSWERS 题不评：给 Brier，不给技巧分', () => {
    const c = calibrationSummary(five().slice(0, CAL_MIN_ANSWERS - 1));
    expect(c.nAnswered).toBe(CAL_MIN_ANSWERS - 1);
    expect(c.rated).toBe(false);
    expect(c.brier).not.toBeNull();
    expect(c.skill).toBeNull();
    expect(c.skillVsPanel).toBeNull();
  });

  it('只算已揭晓且作答的题：没作答、没揭晓的不计，也不罚', () => {
    const qs = [...five(), q('skip', null, true, { prior: 0.5 }), q('open', 0.5, null, { prior: 0.5 })];
    const c = calibrationSummary(qs);
    expect(c.nAsked).toBe(6);   // 没揭晓的不在分母里
    expect(c.nAnswered).toBe(5);
    near(c.brier, 0.102);
    near(c.skill, 1 - 0.102 / 0.25);
  });

  it('只认第一次作答：给了 firstAnswers 就用它（读档重答的 p 不算，里面没有 = 没作答）', () => {
    const qs = five().map((x) => ({ ...x, p: 1 - (x.p as number) }));   // 题目上的 p 是“重答”的值
    const first: Record<string, number> = {};
    P.forEach((p, i) => { first[`q${i + 1}`] = p; });
    near(calibrationSummary(qs, first).brier, 0.102);
    near(calibrationSummary(qs, first).skill, 1 - 0.102 / 0.25);
    expect(calibrationSummary(qs, { q1: 0.9 }).nAnswered).toBe(1);
    expect(calibrationSummary(qs, {}).nAnswered).toBe(0);
    expect(calibrationSummary(qs).brier).not.toBeCloseTo(0.102);   // 不给 firstAnswers 才用题目上的 p
  });

  it('参照分在同一作答子集上算：缺先验概率的题不进先验的子集（玩家的对照 Brier 也只算那个子集）', () => {
    const qs = [...five(), q('noref', 0.0, true)];   // 玩家在这题上错得很远，但它没有参照概率
    const c = calibrationSummary(qs);
    expect(c.nAnswered).toBe(6);
    near(c.brier, (0.51 + 1) / 6);
    expect(c.vsPrior.n).toBe(5);
    near(c.vsPrior.brierPlayer, 0.102);   // 同一子集
    near(c.skill, 1 - 0.102 / 0.25);      // 不被那道错题拖累：挑题（缺参照的题）不改技巧分
    // refs 参数可以给年终题的参照（题目自己没有 refP），优先于题目自带的
    const refs = { noref: { prior: 0.5, panel: 0.5 }, q1: { prior: 0.6 } };
    const d = calibrationSummary(qs, undefined, refs);
    expect(d.vsPrior.n).toBe(6);
    near(d.vsPrior.brierRef, (0.16 + 0.25 * 4 + 0.25) / 6);
  });

  it('可靠性图：按 p 分箱，箱里给平均 p 与实际频率；空箱 null', () => {
    const c = calibrationSummary(five());
    expect(c.reliability.length).toBe(5);
    expect(c.reliability.map((b) => b.n)).toEqual([1, 1, 0, 1, 2]);   // 0.1 | 0.3 | — | 0.6 | 0.8、0.9（0.8 落在 [0.8, 1]）
    expect(c.reliability[2].meanP).toBeNull();
    near(c.reliability[4].meanP, 0.85);
    near(c.reliability[4].freq, 1);
    expect(calibrationSummary([q('one', 1, true)]).reliability[4].n).toBe(1);   // p = 1 落进最后一箱
  });
});

// ============================================================================
// 复制题
// ============================================================================

describe('M5 D5c：复制题', () => {
  const inputs: CycleInputs = { autonomy: 0, powerFactor: 1, heatMult: 1, matterMult: 1, vitaminsKg: 0 };

  /** 阶段四、小行星带有 1000 kg 种子的状态（参考世界线）。 */
  function phase4(seed = 5): GameState {
    const s = createInitialState(seed, { worldLine: 'reference' });
    answerAll(s);
    s.phase.current = 4;
    addPendingSeeds(s.belt.fleet, 1000);
    s.day = 3000;
    return s;
  }

  it('开一轮时开复制题：门槛、refP（先验 / 公开后验）、meta 都按设计；决策默认“不作答”；文字里没有隐藏量', () => {
    const s = phase4();
    const c = startCycle(s, s.belt.fleet, 'belt', inputs)!;
    expect(c.questionId).not.toBeNull();
    const qq = s.signals.questions.find((x) => x.id === c.questionId)!;
    expect(questionKind(qq)).toBe('cycle');
    const X = cycleQuestionThresholdDays(c.knownMult, CYCLE_Q_RATIOS[0]);
    expect(qq.meta).toEqual({ fleet: 'belt', n: 1, thresholdDays: X });
    expect(qq.refP!.prior).toBe(cyclePredictiveP(priorGrid(), c.knownMult, X));
    expect(qq.refP!.panel).toBe(cyclePredictiveP(replicationGrid(s.replication.obs), c.knownMult, X));
    expect(qq.refP!.prior).toBe(qq.refP!.panel);   // 没有观测：公开后验 = 先验
    expect(qq.key).toBe('cycle:belt:1');
    expect(qq.resolved).toBe(false);
    expect(s.events.pending).toMatchObject({ kind: 'forecastQuestion', ref: qq.id, defaultOptionId: 'skip' });
    const text = json([s.events.pending, qq]);
    expect(text).not.toContain('endDay');
    expect(text).not.toContain(String(c.endDay));
  });

  it('一轮结束时结算：days ≤ X 为发生；作答过的写 Brier；没作答的不计分；已结算的不重复结算', () => {
    for (const [answer, early] of [[0.8, true], [0.8, false], [null, true]] as const) {
      const s = phase4();
      const c = startCycle(s, s.belt.fleet, 'belt', inputs)!;
      const qq = s.signals.questions.find((x) => x.id === c.questionId)!;
      if (answer !== null) expect(applyAction(s, { type: 'answerForecast', decisionId: s.events.pending!.id, probability: answer }).ok).toBe(true);
      else answerAll(s);
      const X = (qq.meta as { thresholdDays: number }).thresholdDays;
      // 造一条观测：用时恰好 X（发生）或 X + 1（没发生）
      s.day = c.startDay + (early ? X : X + 1);
      s.belt.fleet.cycle!.endDay = s.day;
      finishCycle(s, s.belt.fleet, 'belt');
      expect(qq.resolved).toBe(true);
      expect(qq.outcome).toBe(early);
      expect(qq.resolvedDay).toBe(s.day);
      if (answer === null) expect(qq.brier).toBeUndefined();
      else near(qq.brier ?? null, (answer - (early ? 1 : 0)) ** 2);
      const snap = json(qq);
      settleCycleQuestion(s, qq.id, { fleet: 'belt', n: 1, startDay: 0, days: 1, knownMult: 1 });
      expect(json(qq)).toBe(snap);
    }
  });

  it('题间隔：距上一道预测题不到 FORECAST_MIN_GAP_MINUTES 个基础分钟不开；够了再开，门槛倍数轮流取', () => {
    const s = phase4();
    const f = s.belt.fleet;
    const c1 = startCycle(s, f, 'belt', inputs)!;
    answerAll(s);
    const gap = daysForMinutes(FORECAST_MIN_GAP_MINUTES, 4);
    s.day = c1.startDay + 100;   // 比间隔短的一轮（直接改结束日）
    f.cycle!.endDay = s.day;
    finishCycle(s, f, 'belt');
    expect(s.day - c1.startDay).toBeLessThan(gap);   // 这一轮比间隔短：第二轮开不了题
    const c2 = startCycle(s, f, 'belt', inputs)!;
    expect(c2.questionId).toBeNull();
    f.cycle!.endDay = s.day + 1;
    s.day += 1;
    finishCycle(s, f, 'belt');
    s.day = c1.startDay + Math.ceil(gap) + 1;
    const c3 = startCycle(s, f, 'belt', inputs)!;
    expect(c3.questionId).not.toBeNull();
    const q3 = s.signals.questions.find((x) => x.id === c3.questionId)!;
    expect(q3.meta).toMatchObject({ n: 3, thresholdDays: cycleQuestionThresholdDays(c3.knownMult, CYCLE_Q_RATIOS[2]) });
    expect(q3.key).toBe('cycle:belt:3');
  });

  it('复制题不会被年终题的轮换与结算碰到（年终题只轮 milestone）', () => {
    const s = phase4();
    const c = startCycle(s, s.belt.fleet, 'belt', inputs)!;
    answerAll(s);
    const qq = s.signals.questions.find((x) => x.id === c.questionId)!;
    qq.deadlineT = 2000;   // 即使截止时间早已过，年终题的结算也不碰它
    const before = json(qq);
    const day = s.day;
    for (let i = 0; i < 3; i++) { stepDayInPlace(s); answerAll(s); }
    expect(s.day).toBe(day + 3);
    expect(json(qq)).toBe(before);
  });
});

// ============================================================================
// 参数题
// ============================================================================

describe('M5 D5c：参数题', () => {
  const inputs: CycleInputs = { autonomy: 0, powerFactor: 1, heatMult: 1, matterMult: 1, vitaminsKg: 0 };

  /** 跑完 n 轮（每轮用时按 days 天，直接改结束日），返回状态。 */
  function runCycles(n: number, days = 100, seed = 5): GameState {
    const s = createInitialState(seed, { worldLine: 'reference' });
    answerAll(s);
    s.phase.current = 4;
    addPendingSeeds(s.belt.fleet, 1000);
    s.day = 3000;
    for (let i = 0; i < n; i++) {
      startCycle(s, s.belt.fleet, 'belt', inputs)!;
      answerAll(s);
      s.day += days;
      s.belt.fleet.cycle!.endDay = s.day;
      finishCycle(s, s.belt.fleet, 'belt');
      answerAll(s);
    }
    return s;
  }
  const params = (s: GameState): ForecastQuestion[] => s.signals.questions.filter((x) => questionKind(x) === 'param');

  it('第 3 轮结束开第一道（X = 0.5 年），第 8 轮结束开第二道（0.3 或 1.0 里离 50% 更远的）；refP 是先验与公开后验', () => {
    expect(params(runCycles(2))).toHaveLength(0);
    const s3 = runCycles(3);
    expect(params(s3)).toHaveLength(1);
    const p1 = params(s3)[0];
    expect(p1.meta).toEqual({ thresholdYears: PARAM_Q_X_FIRST_YEARS });
    expect(p1.refP).toEqual({ prior: paramPriorP(PARAM_Q_X_FIRST_YEARS), panel: paramPosteriorP(replicationGrid(s3.replication.obs), PARAM_Q_X_FIRST_YEARS) });
    expect(p1.key).toBe('param:3');
    const s8 = runCycles(8);
    const ps = params(s8);
    expect(ps.map((x) => x.key)).toEqual(['param:3', 'param:8']);
    const grid = replicationGrid(s8.replication.obs);
    const far = [...PARAM_Q_X_CHOICES_YEARS].sort((a, b) => Math.abs(paramPosteriorP(grid, b) - 0.5) - Math.abs(paramPosteriorP(grid, a) - 0.5))[0];
    expect((ps[1].meta as { thresholdYears: number }).thresholdYears).toBe(far);
    expect(runCycles(9).signals.questions.filter((x) => questionKind(x) === 'param')).toHaveLength(2);   // 不重复开
  });

  it('揭晓前不结算（局中不给反馈）：到揭晓才按 T_eff < X 结算，写结果与 Brier；没作答的不写 Brier', () => {
    const s = runCycles(8);
    const ps = params(s);
    expect(ps.every((x) => !x.resolved && x.outcome === null)).toBe(true);
    // 模拟一年多：只要没揭晓就一直没结算
    for (let i = 0; i < 30; i++) { stepDayInPlace(s); answerAll(s); }
    expect(ps.every((x) => !x.resolved)).toBe(true);
    ps[0].p = 0.7;
    setEnding(s, 'dyson', '测试');
    answerAll(s);   // ending 决策的默认选项 = 揭晓
    expect(s.run.over).toBe(true);
    const params2 = params(s);
    expect(params2.every((x) => x.resolved && x.outcome !== null)).toBe(true);
    const sect = revealCycleSection(s)!;
    for (const x of params2) {
      const X = (x.meta as { thresholdYears: number }).thresholdYears;
      expect(x.outcome).toBe(sect.teffYears < X);
    }
    near(params2[0].brier ?? null, (0.7 - (params2[0].outcome ? 1 : 0)) ** 2);
    expect(params2[1].brier).toBeUndefined();
  });
});

// ============================================================================
// 揭晓选择器
// ============================================================================

describe('M5 D5c：揭晓选择器', () => {
  it('结局之前拒绝读隐藏量（全部返回 null）；结局定了、或揭晓了才给', () => {
    const s = createInitialState(3);
    answerAll(s);
    expect(revealAllowed(s)).toBe(false);
    expect(revealParamTable(s)).toBeNull();
    expect(revealTimeline(s)).toBeNull();
    expect(revealCycleSection(s)).toBeNull();
    expect(revealQuestionTable(s)).toBeNull();
    expect(revealRunCard(s)).toBeNull();
    setEnding(s, 'runaway', '测试');
    expect(revealAllowed(s)).toBe(true);
    expect(revealParamTable(s)).not.toBeNull();
    expect(revealTimeline(s)).not.toBeNull();
    expect(revealCycleSection(s)).not.toBeNull();
    expect(revealRunCard(s)!.ending.kind).toBe('runaway');
  });

  it('参数表：真值取世界线参数、先验分位在 (0, 1)、面板后验原样带出；T 一节的真值与引擎口径一致，后验带随观测收窄', () => {
    const s = createInitialState(3, { worldLine: 'sampled' });
    answerAll(s);
    setEnding(s, 'dyson', '测试');
    const rows = revealParamTable(s, { H0: { median: 60, lo80: 40, hi80: 90 } })!;
    expect(rows.length).toBeGreaterThan(20);
    const h0 = rows.find((r) => r.key === 'H0')!;
    expect(h0.truth).toBe(s.world.params.H0);
    expect(h0.truthQuantile).toBeGreaterThan(0);
    expect(h0.truthQuantile).toBeLessThan(1);
    expect(h0).toMatchObject({ panelMedian: 60, panelLo80: 40, panelHi80: 90, priorMedian: 60 });
    expect(rows.find((r) => r.key === 'gov')!.truthQuantile).toBeNull();
    const t = rows.find((r) => r.key === 'Tsp')!;
    expect(t.truth).toBe(s.world.params.Tsp);
    // 隐藏的 T：二分出来的真值 = 世界线参数里 max(…)
    const sect = revealCycleSection(s)!;
    expect(sect.teffYears).toBeCloseTo(Math.max(s.world.params.Tsp, s.world.params.Tfloor), 9);
    expect(sect.band).toEqual([]);   // 没有观测
  });

  it('后验带：观测越多区间越窄；预测题表带出第一次作答与先验、面板的 Brier', () => {
    const inputs: CycleInputs = { autonomy: 0, powerFactor: 1, heatMult: 1, matterMult: 1, vitaminsKg: 0 };
    const s = createInitialState(5, { worldLine: 'reference' });
    answerAll(s);
    s.phase.current = 4;
    addPendingSeeds(s.belt.fleet, 1000);
    s.day = 3000;
    for (let i = 0; i < 6; i++) {
      startCycle(s, s.belt.fleet, 'belt', inputs);
      answerAll(s);
      s.day += 150 + 10 * i;
      s.belt.fleet.cycle!.endDay = s.day;
      finishCycle(s, s.belt.fleet, 'belt');
      answerAll(s);
    }
    setEnding(s, 'dyson', '测试');
    const sect = revealCycleSection(s)!;
    expect(sect.band.map((b) => b.n)).toEqual([1, 2, 3, 4, 5, 6]);
    const width = (b: { lo80Days: number; hi80Days: number }): number => Math.log(b.hi80Days / b.lo80Days);
    expect(width(sect.band[5])).toBeLessThan(width(sect.band[0]));
    // 题表
    const cyc = s.signals.questions.filter((x) => questionKind(x) === 'cycle');
    expect(cyc.length).toBeGreaterThan(0);
    const rows = revealQuestionTable(s, { [cyc[0].id]: 0.7 })!;
    const row = rows.find((r) => r.id === cyc[0].id)!;
    expect(row.p).toBe(0.7);
    expect(row.priorP).toBe(cyc[0].refP!.prior);
    expect(row.outcome).toBe(cyc[0].outcome);
    near(row.brierPlayer, (0.7 - (cyc[0].outcome ? 1 : 0)) ** 2);
    near(row.brierPrior, ((cyc[0].refP!.prior as number) - (cyc[0].outcome ? 1 : 0)) ** 2);
    const other = rows.find((r) => r.id !== cyc[0].id && r.kind !== 'cycle');
    if (other) expect(other.p).toBeNull();   // 给了 firstAnswers：里面没有 = 没作答
  });

  it('时间线：世界里程碑的真实日期、面板区间带、年终题回答；太空段的世界推演（K1、K2）在揭晓页才读', () => {
    const s = createInitialState(7, { worldLine: 'reference' });
    answerAll(s);
    s.world.state.ms.AR = 2031.5;
    s.world.state.ms.K1 = 2060;
    setEnding(s, 'dyson', '测试');
    const tl = revealTimeline(s, [{ key: 'AR', t: 2028, lo80: 2029, median: 2031, hi80: 2034 }])!;
    const ar = tl.milestones.find((m) => m.key === 'AR')!;
    expect(ar.trueT).toBe(2031.5);
    expect(ar.bands).toHaveLength(1);
    expect(tl.worldSpace).toEqual({ k1T: 2060, k2T: null });
    expect(tl.milestones.some((m) => m.key === 'K1')).toBe(false);   // K1、K2 单列
    expect(tl.playerPhaseEnteredDay[1]).toBe(0);
  });
});

// ============================================================================
// 信息边界
// ============================================================================

describe('M5 D5c：信息边界', () => {
  it('meta.ts、signals.ts 不出现隐藏的复制周期参数名；复制题的文字、日志不带结束日', () => {
    for (const f of ['meta.ts', 'signals.ts', 'dispatcher.ts']) {
      const src = readFileSync(new URL(`../src/sim/${f}`, import.meta.url), 'utf8');
      expect(/Tsp|Tfloor/.test(src), f).toBe(false);
      expect(/endDay/.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), `${f} 代码里读了 endDay`).toBe(false);
    }
  });
});
