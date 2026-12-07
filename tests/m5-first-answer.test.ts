// M5 FAK：校准的“第一次作答”按稳定的题目身份记（读档回滚后题号错位）。纯函数 + 构造的题目，不跑整局。

import { describe, expect, it } from 'vitest';
import { calibrationSummary, emptyMetaSave, type MetaSave } from '../src/sim/meta';
import type { ForecastQuestion } from '../src/sim/signals';
import { answersForCalibration, applyImport, mergeFirstAnswers, questionIdentity, withFirstAnswer } from '../src/ui/meta/runMeta';

function q(over: Partial<ForecastQuestion> & Pick<ForecastQuestion, 'id' | 'key'>): ForecastQuestion {
  return {
    text: '题', askedDay: 100, deadlineT: 2030, decisionId: null, p: null, resolved: true, outcome: true, resolvedDay: 200, ...over,
  };
}
const cycle = (id: string, n: number, X = 120, p: number | null = null): ForecastQuestion =>
  q({ id, key: `cycle:belt:${n}`, kind: 'cycle', deadlineT: 2028, meta: { fleet: 'belt', n, thresholdDays: X }, p });
const param = (id: string, done: number, X = 8, p: number | null = null): ForecastQuestion =>
  q({ id, key: `param:${done}`, kind: 'param', meta: { thresholdYears: X }, p });
const milestone = (id: string, key: string, deadlineT: number, p: number | null = null): ForecastQuestion => q({ id, key, deadlineT, p });

describe('questionIdentity', () => {
  it('三类题各有身份，与题号无关', () => {
    expect(questionIdentity(milestone('q1', 'starship.orbit', 2030))).toBe('m|starship.orbit|2030');
    expect(questionIdentity(milestone('q9', 'starship.orbit', 2030))).toBe('m|starship.orbit|2030');
    expect(questionIdentity(milestone('q2', 'starship.orbit', 2031))).not.toBe('m|starship.orbit|2030');
    expect(questionIdentity(cycle('q1', 1, 120))).toBe('c|cycle:belt:1|120');
    expect(questionIdentity(cycle('q5', 1, 120))).toBe(questionIdentity(cycle('q1', 1, 120)));
    expect(questionIdentity(cycle('q1', 1, 90))).not.toBe(questionIdentity(cycle('q1', 1, 120)));
    expect(questionIdentity(param('q3', 3, 8))).toBe('p|param:3|8');
    expect(questionIdentity(param('q3', 3, 5))).not.toBe(questionIdentity(param('q3', 3, 8)));
  });
});

describe('分叉回滚：题号错位', () => {
  // 时间线 A：q1 = 复制题（答 0.5）、q2 = 年终题（跳过）；读档后时间线 B：q1 = 年终题（答 0.3）、q2 = 复制题（带后见之明答 0.01）
  const cyc = (id: string, p: number | null) => cycle(id, 1, 120, p);
  const ms = (id: string, p: number | null) => milestone(id, 'ai.agi', 2030, p);

  it('结算时每道题用自己第一次的作答', () => {
    let m = emptyMetaSave();
    const a = [cyc('q1', 0.5), ms('q2', null)];
    m = withFirstAnswer(m, 'r1', questionIdentity(a[0]), 0.5);
    m = withFirstAnswer(m, 'r1', questionIdentity(a[1]), null);
    const b = [ms('q1', 0.3), cyc('q2', 0.01)];
    m = withFirstAnswer(m, 'r1', questionIdentity(b[0]), 0.3);   // 年终题第一次是“不作答”：不改
    m = withFirstAnswer(m, 'r1', questionIdentity(b[1]), 0.01);  // 复制题第一次是 0.5：不改
    const ans = answersForCalibration(m, 'r1', b);
    expect(ans.q1).toBeUndefined();   // 年终题第一次是不作答
    expect(ans.q2).toBe(0.5);         // 复制题用 A 里的 0.5
    const s = calibrationSummary(b, ans);
    expect(s.nAnswered).toBe(1);
    expect(s.brier).toBeCloseTo(0.25);   // outcome = true：(0.5 − 1)²
  });

  it('B 里新出、A 里没出过的题用 B 的作答', () => {
    let m = emptyMetaSave();
    m = withFirstAnswer(m, 'r1', questionIdentity(cyc('q1', 0.5)), 0.5);
    const extra = param('q2', 3, 8, 0.9);
    m = withFirstAnswer(m, 'r1', questionIdentity(extra), 0.9);
    const ans = answersForCalibration(m, 'r1', [extra, cyc('q1', 0.01)]);
    expect(ans.q2).toBe(0.9);
    expect(ans.q1).toBe(0.5);
  });

  it('同一条时间线回滚重答：仍认第一次', () => {
    let m = emptyMetaSave();
    m = withFirstAnswer(m, 'r1', questionIdentity(cyc('q1', 0.2)), 0.2);
    const again = withFirstAnswer(m, 'r1', questionIdentity(cyc('q1', 0.9)), 0.9);
    expect(again).toBe(m);
    expect(answersForCalibration(m, 'r1', [cyc('q1', 0.9)]).q1).toBe(0.2);
  });
});

describe('门槛后门：回滚后改设置让门槛变', () => {
  it('复制题：B 里同一轮门槛不同 = 练习，不计分、不退回现在的 p；同门槛照用 A 的作答', () => {
    let m = emptyMetaSave();
    m = withFirstAnswer(m, 'r1', questionIdentity(cycle('q1', 1, 120)), 0.5);
    expect(m.firstAnswers.r1['c|cycle:belt:1']).toBe(0.5);
    const b = cycle('q1', 1, 90, 0.01);   // 门槛变了
    const m2 = withFirstAnswer(m, 'r1', questionIdentity(b), 0.01);
    expect(m2).toBe(m);   // 什么都不记
    expect(answersForCalibration(m2, 'r1', [b]).q1).toBeUndefined();
    expect(calibrationSummary([b], answersForCalibration(m2, 'r1', [b])).nAnswered).toBe(0);
    expect(answersForCalibration(m2, 'r1', [cycle('q7', 1, 120, 0.99)]).q7).toBe(0.5);
  });

  it('A 里选了不作答也算第一次：B 里别的门槛仍是练习', () => {
    const m = withFirstAnswer(emptyMetaSave(), 'r1', questionIdentity(cycle('q1', 1, 120)), null);
    const b = cycle('q1', 1, 90, 0.9);
    expect(withFirstAnswer(m, 'r1', questionIdentity(b), 0.9)).toBe(m);
    expect(answersForCalibration(m, 'r1', [b]).q1).toBeUndefined();
  });

  it('参数题同理；年终题没有标记格', () => {
    let m = withFirstAnswer(emptyMetaSave(), 'r1', questionIdentity(param('q2', 3, 8)), 0.4);
    expect(m.firstAnswers.r1['p|param:3']).toBe(0.4);
    const b = param('q2', 3, 5, 0.95);
    expect(withFirstAnswer(m, 'r1', questionIdentity(b), 0.95)).toBe(m);
    expect(answersForCalibration(m, 'r1', [b]).q2).toBeUndefined();
    expect(answersForCalibration(m, 'r1', [param('q9', 3, 8)]).q9).toBe(0.4);
    m = withFirstAnswer(m, 'r1', questionIdentity(milestone('q3', 'ai.agi', 2030)), 0.2);
    expect(Object.keys(m.firstAnswers.r1).filter((k) => k.startsWith('m|'))).toEqual(['m|ai.agi|2030']);
  });

  it('导入合并时标记格也是普通键', () => {
    const local = withFirstAnswer(emptyMetaSave(), 'r1', 'c|cycle:belt:1|120', 0.5);
    const f = mergeFirstAnswers(local.firstAnswers, { r1: { 'c|cycle:belt:1': 0.9, 'c|cycle:belt:2': 0.1 } });
    expect(f.r1['c|cycle:belt:1']).toBe(0.5);
    expect(f.r1['c|cycle:belt:2']).toBe(0.1);
  });
});

describe('旧条目（按题号 q<n> 记的）', () => {
  it('身份没记过时退回旧口径；身份记过的优先；都没有退回题目上的 p', () => {
    const m: MetaSave = { ...emptyMetaSave(), firstAnswers: { r1: { q1: 0.25, q2: null, [questionIdentity(cycle('q3', 2))]: 0.7 } } };
    const qs = [cycle('q1', 1, 120, 0.9), milestone('q2', 'a', 2030, 0.8), cycle('q3', 2, 120, 0.1), param('q4', 3, 8, 0.6)];
    const ans = answersForCalibration(m, 'r1', qs);
    expect(ans.q1).toBe(0.25);        // 旧口径
    expect(ans.q2).toBeUndefined();   // 旧口径里是“不作答”
    expect(ans.q3).toBe(0.7);         // 身份键
    expect(ans.q4).toBe(0.6);         // 没记过：题目上的 p
  });

  it('旧条目不被新写入吞掉或改动', () => {
    const m: MetaSave = { ...emptyMetaSave(), firstAnswers: { r1: { q1: 0.25 } } };
    const next = withFirstAnswer(m, 'r1', questionIdentity(cycle('q1', 1)), 0.4);
    expect(next.firstAnswers.r1.q1).toBe(0.25);
    expect(Object.keys(next.firstAnswers.r1)).toHaveLength(3);   // q1 + 身份格 + 标记格
  });
});

describe('导入合并', () => {
  const local: MetaSave = { ...emptyMetaSave(), insight: { earned: 1, spent: 0 }, firstAnswers: { r1: { 'c|x|1': 0.2, 'c|y|1': null }, r2: { 'm|z|2030': 0.5 } } };
  const imported: MetaSave = { ...emptyMetaSave(), insight: { earned: 9, spent: 2 }, firstAnswers: { r1: { 'c|x|1': 0.99, 'c|y|1': 0.8, 'c|w|1': 0.3 }, r3: { 'p|a|8': 0.1 } } };

  it('本地已有的不被覆盖（含不作答），本地没有的加进来', () => {
    const f = mergeFirstAnswers(local.firstAnswers, imported.firstAnswers);
    expect(f.r1).toEqual({ 'c|x|1': 0.2, 'c|y|1': null, 'c|w|1': 0.3 });
    expect(f.r2).toEqual({ 'm|z|2030': 0.5 });
    expect(f.r3).toEqual({ 'p|a|8': 0.1 });
    expect(local.firstAnswers.r1['c|x|1']).toBe(0.2);   // 不改入参
  });

  it('applyImport：其余字段仍整体替换，只有 firstAnswers 取并集', () => {
    const r = applyImport(local, imported);
    expect(r.insight).toEqual({ earned: 9, spent: 2 });
    expect(r.firstAnswers.r1['c|x|1']).toBe(0.2);
    expect(r.firstAnswers.r3).toBeDefined();
  });
});
