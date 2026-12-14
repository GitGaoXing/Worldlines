// M5 包 E5：跨局存档、洞见与解锁、预案、仪器（设计 13 节）。地基与 D5 的部分见 tests/m5-foundation.test.ts。

import { describe, expect, it } from 'vitest';
import { applyAction } from '../src/sim/actions';
import {
  buildRunSummary, defaultUnlocks, deserializeMetaSave, emptyMetaSave, exportMetaString, importMetaString, insightFor, instrumentNoiseFactor,
  answerStandingPresets, marketShockFactor, presetAnswerPolicy, purchaseUnlock, unlockPrice, validateLoadout, type InstrumentId, type MetaSave, type PresetId, type RunSummary,
} from '../src/sim/meta';
import { makeBoardDecision } from '../src/sim/economy';
import { openDecision } from '../src/sim/events';
import { defaultPolicy } from '../src/sim/policy';
import { makeModelReleaseDecision } from '../src/sim/research';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance, stepDayInPlace } from '../src/sim/tick';

/** 开局自带一个待决的合并决策（state.ts），先用默认选项答掉，免得挡住这里要测的东西。 */
function answerAll(s: GameState): void {
  while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
}

function freshRun(seed: number, presets: string[] = [], instruments: string[] = []): GameState {
  const s = createInitialState(seed, { loadout: { presets: presets as never, instruments: instruments as never, start: 'std2027' } });
  answerAll(s);
  return s;
}

// ============================================================================
// 预案
// ============================================================================

describe('E5：预案（stepPresets）', () => {
  it('earlyPower：第 0 天立项 selfPower，记进 presetsFired；没带这张预案什么都不发生', () => {
    const s = freshRun(1, ['earlyPower']);
    const before = s.projects.list.length;
    stepDayInPlace(s); // 第 0 天的模块顺序里 stepPresets 排在最前
    expect(s.projects.list.length).toBe(before + 1);
    const p = s.projects.list[s.projects.list.length - 1];
    expect(p.template).toBe('selfPower');
    expect(s.run.presetsFired).toEqual(['earlyPower']);

    const plain = freshRun(1, []);
    stepDayInPlace(plain);
    expect(plain.projects.list.length).toBe(before);
    expect(plain.run.presetsFired).toEqual([]);
  });

  it('earlyTerafab：第 0 天立项 terafab；每张预案最多触发一次（presetsFired 不重复累加）', () => {
    const s = freshRun(2, ['earlyTerafab']);
    expect(s.projects.list.some((p) => p.template === 'terafab')).toBe(false);
    stepDayInPlace(s);
    expect(s.projects.list.some((p) => p.template === 'terafab')).toBe(true);
    expect(s.run.presetsFired).toEqual(['earlyTerafab']);
    const before = s.projects.list.length;
    stepDayInPlace(s); // 第二天：已经触发过，不会再立一个
    expect(s.projects.list.length).toBe(before);
    expect(s.run.presetsFired).toEqual(['earlyTerafab']);
  });

  it('两张预案一起：earlyPower + earlyTerafab 都在第 0 天触发，互不影响', () => {
    const s = freshRun(3, ['earlyPower', 'earlyTerafab']);
    stepDayInPlace(s);
    expect(s.run.presetsFired.sort()).toEqual(['earlyPower', 'earlyTerafab']);
    expect(s.projects.list.some((p) => p.template === 'selfPower')).toBe(true);
    expect(s.projects.list.some((p) => p.template === 'terafab')).toBe(true);
  });

  it('delegationTemplate：还没研究“调度员”时第一天进阶段二会被拒，记日志、记进 presetsFired（不重试）；研究过了才会真的委托', () => {
    const rejected = freshRun(4, ['delegationTemplate']);
    rejected.phase.current = 2;
    const logBefore = rejected.events.log.length;
    stepDayInPlace(rejected);
    expect(rejected.run.presetsFired).toEqual(['delegationTemplate']);
    expect(rejected.oversight.delegations.launchOps.autonomy).toBe(0);
    expect(rejected.events.log.length).toBeGreaterThan(logBefore);
    expect(rejected.events.log.at(-1)?.kind).toBe('preset');

    const ok = freshRun(5, ['delegationTemplate']);
    ok.phase.current = 2;
    ok.tech.flags.dispatcher = true;
    stepDayInPlace(ok);
    expect(ok.run.presetsFired).toEqual(['delegationTemplate']);
    expect(ok.oversight.delegations.launchOps.autonomy).toBe(1);
    expect(ok.oversight.delegations.production.autonomy).toBe(1);
  });

  it('确定性：同一种子 + 同一个 loadout 跑 60 天逐位相同；不同 loadout 只从预案触发的那天起才不同', () => {
    const a = freshRun(6, ['earlyPower']);
    const b = freshRun(6, ['earlyPower']);
    advance(a, 60);
    advance(b, 60);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));

    const plain = freshRun(6, []);
    const withPreset = freshRun(6, ['earlyPower']);
    // 第 0 天之前（也就是开局那一刻）两者相同；跑完第 0 天就分叉
    expect(JSON.stringify({ ...plain, run: null })).toBe(JSON.stringify({ ...withPreset, run: null }));
    stepDayInPlace(plain);
    stepDayInPlace(withPreset);
    expect(plain.projects.list.length).not.toBe(withPreset.projects.list.length);
  });
});

// ============================================================================
// 常设授权（presetAnswerPolicy）
// ============================================================================

describe('E5：常设授权（boardMandate、releaseCadence）', () => {
  it('带 boardMandate 时，待决的 board 决策按默认选项回答；不带时什么都不做', () => {
    const s = freshRun(7, ['boardMandate']);
    const id = openDecision(s, makeBoardDecision(s));
    const def = s.events.pending!.defaultOptionId;
    expect(presetAnswerPolicy(s)).toEqual([{ type: 'answerDecision', decisionId: id, optionId: def }]);

    const without = freshRun(8, []);
    const id2 = openDecision(without, makeBoardDecision(without));
    expect(presetAnswerPolicy(without)).toEqual([]);
    expect(without.events.pending?.id).toBe(id2);
  });

  it('带 releaseCadence 时，待决的 modelRelease 决策按默认选项回答；经正常的 answerDecision 路径生效（不绕过校验）', () => {
    const s = freshRun(9, ['releaseCadence']);
    openDecision(s, makeModelReleaseDecision(s));
    const actions = presetAnswerPolicy(s);
    expect(actions.length).toBe(1);
    const r = applyAction(s, actions[0]);
    expect(r.ok).toBe(true);
    expect(s.events.pending).toBeNull();
  });

  it('决策种类不匹配、或没带对应预案，都不回答', () => {
    const s = freshRun(10, ['boardMandate']);
    openDecision(s, makeModelReleaseDecision(s)); // 带的是 boardMandate，不是 releaseCadence
    expect(presetAnswerPolicy(s)).toEqual([]);
  });

  it('经 tick.advance 的 policy 机制接入时，省掉一个要玩家拍板的董事会决策', () => {
    const s = freshRun(11, ['boardMandate']);
    openDecision(s, makeBoardDecision(s));
    const r = advance(s, 1, { policy: presetAnswerPolicy });
    expect(r.stoppedBy).toBe('days');
    expect(r.daysStepped).toBe(1);
  });

  it('W-12：不接 policy 也生效——当天开出来的 board 决策在槽 11b 由 answerStandingPresets 按默认选项回答；不带预案时照常挡住', () => {
    const s = freshRun(12, ['boardMandate']);
    openDecision(s, makeBoardDecision(s));
    answerStandingPresets(s);
    expect(s.events.pending).toBeNull();
    const without = freshRun(13, []);
    const id = openDecision(without, makeBoardDecision(without));
    answerStandingPresets(without);
    expect(without.events.pending?.id).toBe(id);
    expect(advance(without, 1).stoppedBy).toBe('decision');
  });
});

// ============================================================================
// 仪器
// ============================================================================

describe('E5：仪器（instrumentNoiseFactor、marketShockFactor）', () => {
  it('没装仪器时恰好返回 1（x × 1 逐位不变）', () => {
    const s = freshRun(12, [], []);
    for (const k of ['horizonHours', 'horizonDoublingDays', 'researchSpeedup', 'aiPowerGW'] as const) {
      expect(instrumentNoiseFactor(s, k)).toBe(1);
    }
    expect(marketShockFactor(s)).toBe(1);
    const x = 1.23456789e-7;
    expect(x * instrumentNoiseFactor(s, 'horizonHours')).toBe(x);
  });

  it('internalEvals 只给 horizonHours、horizonDoublingDays 打折，别的信号不变', () => {
    const s = freshRun(13, [], ['internalEvals']);
    expect(instrumentNoiseFactor(s, 'horizonHours')).toBeLessThan(1);
    expect(instrumentNoiseFactor(s, 'horizonDoublingDays')).toBeLessThan(1);
    expect(instrumentNoiseFactor(s, 'researchSpeedup')).toBe(1);
    expect(instrumentNoiseFactor(s, 'aiPowerGW')).toBe(1);
  });

  it('marketIntel 给市场快照冲击打折；装与不装仪器，随机流状态逐位相同（消耗不变）', () => {
    const with_ = freshRun(14, [], ['marketIntel']);
    const without = freshRun(14, [], []);
    expect(marketShockFactor(with_)).toBeLessThan(1);
    expect(marketShockFactor(without)).toBe(1);
    advance(with_, 400, { policy: defaultPolicy });
    advance(without, 400, { policy: defaultPolicy });
    expect(with_.rng.marketShock).toBe(without.rng.marketShock);
    // 快照本身应该不同（冲击标准差打折了）
    expect(with_.markets.snapshot).not.toEqual(without.markets.snapshot);
  });

  it('两个仪器一起装，互不影响', () => {
    const s = freshRun(15, [], ['internalEvals', 'marketIntel']);
    expect(instrumentNoiseFactor(s, 'horizonHours')).toBeLessThan(1);
    expect(marketShockFactor(s)).toBeLessThan(1);
  });
});

// ============================================================================
// 洞见
// ============================================================================

describe('E5：洞见点（insightFor）', () => {
  it('手算例子：阶段 + 结局 + 校准（设计 13.1 的例子：技巧分 0.3、答满 15 题 → 3 点）', () => {
    expect(insightFor({ phaseReached: 3, ending: 'dyson', nAnswered: 15, skill: 0.3 })).toEqual({ phase: 3, ending: 4, calib: 3, total: 10 });
    expect(insightFor({ phaseReached: 6, ending: 'symbiosis', nAnswered: 0, skill: null })).toEqual({ phase: 9, ending: 6, calib: 0, total: 15 });
    expect(insightFor({ phaseReached: 0, ending: null, nAnswered: 100, skill: 0.9 })).toEqual({ phase: 0, ending: 0, calib: 5, total: 5 }); // 封顶 5
    expect(insightFor({ phaseReached: 1, ending: 'runaway', nAnswered: 3, skill: 0.9 })).toEqual({ phase: 1, ending: 1, calib: 0, total: 2 }); // 题太少不给
    expect(insightFor({ phaseReached: 2, ending: 'sidekick', nAnswered: 5, skill: -0.2 })).toEqual({ phase: 2, ending: 1, calib: 0, total: 3 }); // 技巧分为负不扣分
  });

  it('阶段号越界会夹到表的范围内', () => {
    expect(insightFor({ phaseReached: 99, ending: null, nAnswered: 0, skill: null }).phase).toBe(9);
    expect(insightFor({ phaseReached: -1, ending: null, nAnswered: 0, skill: null }).phase).toBe(0);
  });
});

// ============================================================================
// 解锁目录
// ============================================================================

describe('E5：解锁目录与 loadout 校验', () => {
  it('校验：预案超过 2 张被拒；未解锁的预案 / 仪器 / 开局都被拒；都满足时通过', () => {
    const unlocked = defaultUnlocks();
    expect(validateLoadout(unlocked, { presets: ['earlyPower'], instruments: [], start: 'std2027' })).toEqual(['预案「earlyPower」还没有解锁']);
    const full = { ...unlocked, presets: ['earlyPower', 'earlyTerafab', 'boardMandate'] as PresetId[] };
    expect(validateLoadout(full, { presets: ['earlyPower', 'earlyTerafab', 'boardMandate'], instruments: [], start: 'std2027' }))
      .toEqual(['预案最多带 2 张，选了 3 张']);
    const ok = { ...unlocked, presets: ['earlyPower'] as PresetId[], instruments: ['internalEvals'] as InstrumentId[] };
    expect(validateLoadout(ok, { presets: ['earlyPower'], instruments: ['internalEvals'], start: 'std2027' })).toEqual([]);
    expect(validateLoadout(unlocked, {})).toEqual([]); // 空 loadout 总是合法
  });

  it('购买：买得起才解锁，解锁后洞见扣掉价格；买不起、已经解锁过、不认得的 id 都拒绝（返回 null）', () => {
    let unlocked = defaultUnlocks();
    let insight = { earned: 2, spent: 0 };
    expect(purchaseUnlock(unlocked, insight, 'earlyPower')).toBeNull(); // 买不起（要 3 点，只有 2 点）
    insight = { earned: 10, spent: 0 };
    const r = purchaseUnlock(unlocked, insight, 'earlyPower');
    expect(r).not.toBeNull();
    if (r) { unlocked = r.unlocked; insight = r.insight; }
    expect(unlocked.presets).toEqual(['earlyPower']);
    expect(insight).toEqual({ earned: 10, spent: unlockPrice('earlyPower') });
    expect(purchaseUnlock(unlocked, insight, 'earlyPower')).toBeNull(); // 已经解锁过
    expect(purchaseUnlock(unlocked, insight, 'nope' as never)).toBeNull(); // 不认得
    const r2 = purchaseUnlock(unlocked, insight, 'speed64');
    expect(r2?.unlocked.speed64).toBe(true);
    expect(r2?.insight).toEqual(insight); // speed64 不要钱
  });
});

// ============================================================================
// 跨局存档
// ============================================================================

describe('E5：跨局存档 MetaSave', () => {
  it('新存档、记一局：insight.earned 加上这一局的洞见', () => {
    const meta = emptyMetaSave();
    const summary: RunSummary = buildRunSummary({
      runId: 'r1', index: 1, seed: 1, worldLine: 'reference', modelVersion: 'v1', schema: 7,
      endedDay: 1000, ending: 'dyson', phaseReached: 6, kCompute: 1.9,
      calibration: { nAsked: 20, nAnswered: 15, brier: 0.1, brierPrior: 0.2, brierPanel: 0.15, skill: 0.5 },
      revealedParams: { Tsp: 0.5 },
    });
    expect(summary.insight.total).toBe(INSIGHT_TOTAL_FOR(summary));
    const next: MetaSave = { ...meta, runs: [...meta.runs, summary], insight: { earned: meta.insight.earned + summary.insight.total, spent: 0 } };
    expect(next.insight.earned).toBe(summary.insight.total);
    expect(next.runs).toHaveLength(1);
  });

  function INSIGHT_TOTAL_FOR(summary: RunSummary): number {
    return insightFor({
      phaseReached: summary.phaseReached, ending: summary.ending, nAnswered: summary.calibration.nAnswered, skill: summary.calibration.skill,
    }).total;
  }

  it('导出 / 导入往返相同', () => {
    const meta = emptyMetaSave();
    meta.insight.earned = 7;
    meta.unlocks.presets.push('earlyPower');
    const str = exportMetaString(meta);
    expect(str.startsWith('WLMETA1.')).toBe(true);
    const r = importMetaString(str);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.meta).toEqual(meta);
  });

  it('旧前缀 EMSMETA1. 的导出字符串仍可导入', () => {
    const meta = emptyMetaSave();
    meta.insight.earned = 3;
    const old = exportMetaString(meta).replace(/^WLMETA1\./, 'EMSMETA1.');
    expect(old.startsWith('EMSMETA1.')).toBe(true);
    const r = importMetaString(old);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.meta).toEqual(meta);
  });

  it('坏数据被拒：不是 JSON、不是本游戏的存档、版本比当前新、前缀不对的导出字符串', () => {
    expect(deserializeMetaSave('不是 json').ok).toBe(false);
    expect(deserializeMetaSave(JSON.stringify({ foo: 1 })).ok).toBe(false);
    expect(deserializeMetaSave(JSON.stringify({ version: 99, runs: [], insight: {}, unlocks: {}, firstAnswers: {} })).ok).toBe(false);
    expect(importMetaString('不是前缀.xxxx').ok).toBe(false);
    expect(importMetaString('WLMETA1.不是合法的base64url!!').ok).toBe(false);
  });

  it('版本比当前新的拒绝读（即使形状是对的）', () => {
    const meta = emptyMetaSave();
    const text = JSON.stringify({ ...meta, version: 2 });
    const r = deserializeMetaSave(text, 1);
    expect(r.ok).toBe(false);
  });
});
