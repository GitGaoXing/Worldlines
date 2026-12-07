// M3 地基的骨架测试：新切片的初值、桩是空操作、存档 3 → 4 迁移、新行动的形状与业务校验、新决策的处理、
// 效果键的读取点、离线推进与在线逐位相同。各实现包在自己的测试文件里补具体行为。

import { describe, expect, it } from 'vitest';
import { createInitialState, cloneState, SCHEMA_VERSION, type GameState } from '../src/sim/state';
import { advance, stepDayInPlace } from '../src/sim/tick';
import { applyAction, DECISION_HANDLERS, validateShape, type Action } from '../src/sim/actions';
import { answerDefaultsPolicy, DOMAIN_POLICIES, defaultPolicy, type Policy } from '../src/sim/policy';
import { openDecision, makeRegulatoryDecision, makeWorldMilestoneDecision, type DecisionKind } from '../src/sim/events';
import { makeForecastDecision, SIGNAL_KINDS, type ForecastQuestion } from '../src/sim/signals';
import { DELEGATION_DOMAINS, DOMAIN_ACTION_TYPES, makeAlignmentIncidentDecision, oversightCapacity } from '../src/sim/oversight';
import { techBonus, techEffect, techUnlocked, initTech, recomputeTechEffects } from '../src/sim/tech';
import { initMarkets, snapshotFromReading } from '../src/sim/markets';
import { initOversight } from '../src/sim/oversight';
import { initSignals } from '../src/sim/signals';
import { padTurnaroundDays, starshipBaseFailureP } from '../src/sim/launch';
import { currentSatTech } from '../src/sim/orbital';
import { findJsonHazard, checkInvariants } from '../src/sim/invariants';
import { createStreams, deriveStreamSeed, STREAM_IDS } from '../src/sim/random';
import { deserializeState, SAVE_FORMAT } from '../src/save/codec';
import { advanceOffline, offlineDaysFor } from '../src/save/offline';
import { TECH_BONUS_KEYS, TECH_EFFECT_KEYS, TECH_FLAGS, TECH_NODES } from '../src/data/tech';
import { SIGNAL_NOISE } from '../src/data/observations';
import { BASE_DAYS_PER_MINUTE, NEURALINK_START_LEVEL, OFFLINE_MAX_DAYS, OVERSIGHT_FOUNDER_SLOTS, NEURALINK_OVERSIGHT_SLOTS_ADD, SIGNAL_INTERVAL_DAYS } from '../src/data/balance';
import type { InitContext } from '../src/sim/state';

const json = (s: GameState): string => JSON.stringify(s);

/** 开局并按默认选项答掉合并决策。 */
function started(seed = 3): GameState {
  const s = createInitialState(seed);
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 游戏日数 → 刚好够推进这么多天的离线毫秒数（多给半天，取整后正好是 days）。 */
const msForDays = (days: number): number => ((days + 0.5) / BASE_DAYS_PER_MINUTE) * 60_000;

/** 去掉 M4-M 的季度市场快照、冲击与 marketShock 流（5 → 6 迁移按设计重取，见用处）。 */
function withoutMarketSnapshot(s: GameState): unknown {
  const o = JSON.parse(json(s)) as Record<string, any>;
  delete o.markets.snapshot; delete o.markets.shock; delete o.markets.shockVar; delete o.rng.marketShock;
  return o;
}

function initCtx(s: GameState): InitContext {
  return { rng: s.rng, params: s.world.params, reading: s.world.reading };
}

describe('M3 地基：新切片与桩', () => {
  it('开局有四个新切片，初值是中性的，状态是纯 JSON', () => {
    const s = createInitialState(1);
    expect(s.schema).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(7); // M4 地基升到 5（新切片 optimus、lunar），4 → 5 的迁移见 tests/m4-foundation.test.ts；M4-M 升到 6（季度市场快照），5 → 6 见 tests/m4-m.test.ts；M5 地基升到 7，6 → 7 见 tests/m5-foundation.test.ts
    expect(s.markets.cats.map((m) => m.revenuePerYear)).toEqual([0, 0, 0, 0, 0, 0]);
    for (const k of TECH_EFFECT_KEYS) expect(techEffect(s, k)).toBe(1);
    for (const k of TECH_BONUS_KEYS) expect(techBonus(s, k)).toBe(0);
    for (const f of TECH_FLAGS) expect(techUnlocked(s, f)).toBe(false);
    for (const d of DELEGATION_DOMAINS) expect(s.oversight.delegations[d].autonomy).toBe(0);
    expect(s.oversight.risk).toBe(0);
    expect(s.signals.readings).toEqual([]);
    expect('tree' in s.grok).toBe(false);
    expect(findJsonHazard(s)).toBeNull();
    expect(s.world.reading.gwpUsdPerYear).toBeGreaterThan(1e14);
    expect(s.world.reading.robotProductionPerYear).toBeGreaterThan(0);
  });

  it('跑一年半（默认策略）：新切片照规则变化（研究队列、预测题由第二波的默认策略处理），没委托时监督不动，不变量全程成立', () => {
    const s = started();
    advance(s, 550, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    const ctx = initCtx(s);
    // 六个市场已由实现包 A 实现：每天整体重算；认知四类有收入，体力两类 M3 为 0，compute.serve 是它的镜像
    expect(s.markets.cats.map((m) => m.key)).toEqual(initMarkets(ctx).cats.map((m) => m.key));
    expect(s.markets.cats.map((m) => m.revenuePerYear > 0)).toEqual([true, true, true, true, false, false]);
    expect(s.compute.serve.revenuePerYear).toBe(s.markets.totalRevenuePerYear);
    // 科技树已由实现包 C 实现，研究队列由默认策略排（第二波）：效果、加成、标志的缓存与已完成的节点一致，
    // 进度只记在没做完的节点上；一年半里还解锁不了调度员
    const t0 = initTech(ctx);
    expect(s.tech.queue.length).toBeGreaterThan(0);
    expect(s.tech.done.some((id) => TECH_NODES.find((n) => n.id === id)!.carrier.kind === 'research')).toBe(true);
    for (const id of Object.keys(s.tech.progress)) expect(s.tech.done.includes(id), id).toBe(false);
    const recomputed = cloneState(s);
    recomputeTechEffects(recomputed);
    expect(s.tech.effects).toEqual(recomputed.tech.effects);
    expect(s.tech.bonuses).toEqual(recomputed.tech.bonuses);
    expect(s.tech.flags).toEqual(t0.flags);
    // 监督已由实现包 D 实现：没有委托、没有预算时只每天写一次容量读数，其余仍是初值（风险不动、不开决策、不花钱）。
    // 默认策略不委托，解锁调度员以前也不设预算
    expect(s.oversight).toEqual({ ...initOversight(ctx), capacitySlots: oversightCapacity(s) });
    // 信号已由实现包 B 实现：每个季度边界一组读数（第 91、182、…、546 天）；年末开一道预测题，默认策略按公开读数填概率（第二波）
    expect(s.signals.readings.map((r) => r.day)).toEqual([91, 182, 273, 364, 455, 546]);
    expect(s.signals.questions.map((q) => [q.askedDay, q.resolved])).toEqual([[363, false]]);
    const p = s.signals.questions[0].p;
    expect(p).not.toBeNull();
    expect(p!).toBeGreaterThan(0);
    expect(p!).toBeLessThan(1);
    expect(initSignals(ctx).readings).toEqual([]);
    checkInvariants(s);
  });

  it('新随机流只往后加，已有流的种子不变', () => {
    const old = ['world', 'projects', 'launch', 'grid', 'signals', 'events', 'market', 'merger', 'release', 'lease', 'grokBonus', 'eta'];
    expect(STREAM_IDS.slice(0, old.length)).toEqual(old);
    expect(STREAM_IDS).toContain('tech');
    expect(STREAM_IDS).toContain('oversight');
    const r = createStreams(99);
    for (const id of old) expect(r[id as keyof typeof r]).toBe(deriveStreamSeed(99, id));
  });

  it('监督容量的默认值：创始人 3 格 + Neuralink 起始等级的加成', () => {
    const s = createInitialState(1);
    expect(oversightCapacity(s)).toBe(OVERSIGHT_FOUNDER_SLOTS + NEURALINK_OVERSIGHT_SLOTS_ADD[NEURALINK_START_LEVEL]);
  });
});

describe('M3 地基：数据表', () => {
  it('科技节点 id 唯一、前置存在、一律不锁定、项目承载的节点不吃研究人力', () => {
    const ids = new Set<string>();
    for (const n of TECH_NODES) { expect(ids.has(n.id)).toBe(false); ids.add(n.id); }
    for (const n of TECH_NODES) {
      for (const p of n.prereqs) expect(ids.has(p), `${n.id} 的前置 ${p}`).toBe(true);
      expect(n.locked, n.id).toBe(false);   // M5 I5a（W-1）：阶段四至六解锁（M4-G 解锁阶段三；原为 phase >= 3 锁定）
      if (n.carrier.kind === 'project') expect(n.workPersonYears).toBe(0);
    }
  });

  it('每种信号都有正的噪声和来源说明', () => {
    for (const k of SIGNAL_KINDS) {
      const n = SIGNAL_NOISE[k];
      expect(Number.isFinite(n.logSd) && n.logSd > 0, k).toBe(true);
      expect(n.source.length).toBeGreaterThan(0);
    }
  });

  it('调度员的业务域只允许日常操作，决策和融资不在其中', () => {
    for (const d of DELEGATION_DOMAINS) {
      // 域函数已由实现包 D 从默认策略拆出：只发本域允许的行动类型
      for (const a of DOMAIN_POLICIES[d](createInitialState(1))) expect(DOMAIN_ACTION_TYPES[d], `${d}：${a.type}`).toContain(a.type);
      for (const t of ['answerDecision', 'answerForecast', 'raiseEquity', 'issueDebt', 'repayDebt', 'relatedPartyTransfer', 'setCapitalAllocation']) {
        expect(DOMAIN_ACTION_TYPES[d]).not.toContain(t);
      }
    }
  });
});

describe('M3 地基：效果键的读取点已经接好', () => {
  it('改效果键的缓存，读取点跟着变（实现包 C 完成节点时就是这样生效的）', () => {
    const s = started();
    const turn = padTurnaroundDays(s), fail = starshipBaseFailureP(s), panel = currentSatTech(s).panelWPerKg;
    s.tech.effects.padTurnaround = 0.5;
    s.tech.effects.launchFailure = 0.25;
    s.tech.effects.satPanelWPerKg = 2;
    expect(padTurnaroundDays(s)).toBeCloseTo(turn * 0.5, 12);
    expect(starshipBaseFailureP(s)).toBeCloseTo(fail * 0.25, 12);
    expect(currentSatTech(s).panelWPerKg).toBeCloseTo(panel * 2, 9);
  });
});

describe('M3 地基：存档 3 → 4 迁移', () => {
  /** 把当前状态改回第 3 版的形状。 */
  function toV3(s: GameState): string {
    const o = JSON.parse(json(s)) as Record<string, any>;
    o.schema = 3;
    delete o.markets; delete o.tech; delete o.oversight; delete o.signals;
    o.grok.tree = {};
    delete o.rng.tech; delete o.rng.oversight;
    delete o.rng.marketShock; // M4-M 的流（第 6 版才有；markets 整个删了，快照与冲击也跟着没了）
    for (const k of ['gwpUsdPerYear', 'gwpGrowthPerYear', 'robotStock', 'robotProductionPerYear', 'spacePowerW']) delete o.world.reading[k];
    return JSON.stringify({ format: SAVE_FORMAT, schema: 3, state: o });
  }

  it('开局存档：迁移后与新开局逐键相同', () => {
    const s = createInitialState(5);
    const r = deserializeState(toV3(s));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.migratedFrom).toBe(3);
      // M4-M：5 → 6 迁移按设计给季度市场快照取迁移时的真值、冲击与其方差全为 0、marketShock 流取派生种子；新开局的冲击是从这条流抽的。
      // 这几处另比（5 → 6 的专门测试在 tests/m4-m.test.ts），其余逐键相同。
      expect(withoutMarketSnapshot(r.state)).toEqual(withoutMarketSnapshot(s));
      expect(r.state.markets.shock.every((z) => z === 0)).toBe(true);
      expect(r.state.markets.shockVar.every((v) => v === 0)).toBe(true);
      expect(r.state.markets.snapshot).toEqual(snapshotFromReading(s.world.reading, s.day));
      expect(r.state.rng.marketShock).toBe(deriveStreamSeed(5, 'marketShock'));
    }
  });

  it('玩了一段的存档：迁移后接着跑，与没存过档的那一局逐位相同', () => {
    // 第 3 版存档来自 M2：那时的默认策略不碰新切片。第二波的默认策略开局就排研究队列，所以存档前那段用去掉 M3 行动的默认策略玩，
    // 迁移的前提（新切片在存档时等于初值）才成立；存档之后两边都用完整的默认策略。
    const m3Types: readonly string[] = ['setResearchQueue', 'setResearchSpend', 'setOversightBudget', 'answerForecast'];
    const m2Policy: Policy = (st) => defaultPolicy(st).filter((a) => !m3Types.includes(a.type));
    const s = started(11);
    advance(s, 200, { policy: m2Policy });
    const r = deserializeState(toV3(s));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const a = r.state, b = cloneState(s);
    // M4-M：5 → 6 迁移把季度市场快照重取为存档那天的真值、冲击与其方差归零、marketShock 流取派生种子（按设计）；没存过档的那一局
    // 在同一天照样换成这几样，其余照旧逐位比（比的是 3 → 4 → 5 的迁移）。
    b.markets.snapshot = JSON.parse(JSON.stringify(a.markets.snapshot)) as GameState['markets']['snapshot'];
    b.markets.shock = a.markets.shock.slice();
    b.markets.shockVar = a.markets.shockVar.slice();
    b.rng.marketShock = a.rng.marketShock;
    // M5 P5（W-22）：6 → 7 把公开每瓦算力置为存档那天的真值（没存过档的那一局是读数的累计最大值），同理换上。迁移后的第一个季度边界
    // （第 273 天）迁移的那一局不出读数（见下），没存过档的那一局出读数、更新公开每瓦算力：过了那天再换一次（芯片与服务能力从第二天起读它）。
    b.signals.fpwPublic = a.signals.fpwPublic;
    const q3 = 3 * SIGNAL_INTERVAL_DAYS + 1 - s.day;
    advance(a, q3, { policy: defaultPolicy });
    advance(b, q3, { policy: defaultPolicy });
    expect(b.signals.readings.at(-1)?.day).toBe(3 * SIGNAL_INTERVAL_DAYS);
    b.signals.fpwPublic = a.signals.fpwPublic;
    advance(a, 120 - q3, { policy: defaultPolicy });
    advance(b, 120 - q3, { policy: defaultPolicy });
    expect(a.day).toBe(b.day);
    // 信号切片（实现包 B）第 3 版存档里没有：迁移后从空开始，迁移后的第一个季度边界只记真值、不出读数（也就不抽 'signals' 流），
    // 所以这两样不比；其余逐位相同。
    // M4 地基的桩字段也不比：4 → 5 迁移按存档时的现值补（optimus 照 companies.optimus、chips.grade 照库存、orbital.shells 照卫星数），
    // 没存过档的那一局停在初值（桩没有 step 维护）；两边的 step 都不读它们，其余照样逐位相同。
    const noSignals = (x: GameState): unknown => {
      const o = JSON.parse(json(x)) as Record<string, any>;
      delete o.signals; delete o.rng.signals;
      delete o.rng.signalsFpw;   // M5 P5：每瓦算力读数的流，与 'signals' 流同理（迁移后第一个季度边界不出读数，不抽它）
      delete o.optimus; delete o.chips.grade; delete o.orbital.shells;
      return o;
    };
    expect(noSignals(a)).toEqual(noSignals(b));
  });
});

describe('M3 地基：新行动', () => {
  it('形状校验', () => {
    const bad: unknown[] = [
      { type: 'answerForecast', decisionId: 'd1', probability: 1.2 },
      { type: 'setResearchSpend', usdPerYear: -1 },
      { type: 'setResearchQueue', queue: 'grokDispatcher' },
      { type: 'setResearchQueue', queue: Array.from({ length: 99 }, (_, i) => `n${i}`) },
      { type: 'setDelegation', domain: 'finance', autonomy: 1 },
      { type: 'setDelegation', domain: 'launchOps', autonomy: 4 },
      { type: 'setOversightBudget', governanceUsdPerYear: 1, safetyUsdPerYear: -1 },
      { type: 'setResearchThrottle', throttle: 1.5 },
    ];
    for (const a of bad) expect(validateShape(a)?.ok, JSON.stringify(a)).toBe(false);
    expect(validateShape({ type: 'setDelegation', domain: 'launchOps', autonomy: 2 })).toBeNull();
  });

  it('研究队列：不认识、锁定、由项目承载的节点被拒绝；合法的写进队列', () => {
    const s = createInitialState(1);
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['nope'] })).toMatchObject({ ok: false, code: 'notFound' });
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['lunarMassDriver'] })).toMatchObject({ ok: false, code: 'blocked' });
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['shipReflight'] })).toMatchObject({ ok: false, code: 'blocked' });
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['grokDispatcher'] }).ok).toBe(true);
    expect(s.tech.queue).toEqual(['grokDispatcher']);
  });

  it('委托：没解锁调度员时拒绝；解锁后委托生效，第 0 步按间隔记下代做日（域函数还是空的）', () => {
    const s = started();
    const a: Action = { type: 'setDelegation', domain: 'launchOps', autonomy: 2 };
    expect(applyAction(s, a)).toMatchObject({ ok: false, code: 'blocked' });
    s.tech.flags.dispatcher = true;
    expect(applyAction(s, { type: 'setDelegation', domain: 'autoResearch', autonomy: 1 })).toMatchObject({ ok: false, code: 'blocked' });
    expect(applyAction(s, a).ok).toBe(true);
    expect(s.oversight.delegations.launchOps.sinceDay).toBe(s.day);
    while (s.day % 7 !== 0) advance(s, 1, { policy: answerDefaultsPolicy });
    const before = json(s);
    advance(s, 1, { policy: answerDefaultsPolicy });
    expect(s.oversight.delegations.launchOps.lastRunDay).toBe(s.day - 1);
    expect(before).not.toBe(json(s));
    expect(applyAction(s, { type: 'setDelegation', domain: 'launchOps', autonomy: 0 }).ok).toBe(true);
    expect(s.oversight.delegations.launchOps.sinceDay).toBeNull();
  });

  it('监督预算、自动研究限速、研究支出：存进对应切片', () => {
    const s = createInitialState(1);
    expect(applyAction(s, { type: 'setOversightBudget', governanceUsdPerYear: 1e9, safetyUsdPerYear: 2e9 }).ok).toBe(true);
    expect(applyAction(s, { type: 'setResearchThrottle', throttle: 0.5 }).ok).toBe(true);
    expect(applyAction(s, { type: 'setResearchSpend', usdPerYear: 7e9 }).ok).toBe(true);
    expect([s.oversight.governanceUsdPerYear, s.oversight.safetyUsdPerYear, s.oversight.researchThrottle, s.grok.researchUsdPerYear]).toEqual([1e9, 2e9, 0.5, 7e9]);
  });

  it('年终预测题：answerForecast 记下概率并关闭决策；没有预测题时拒绝', () => {
    const s = started();
    expect(applyAction(s, { type: 'answerForecast', decisionId: 'd1', probability: 0.3 })).toMatchObject({ ok: false, code: 'noDecision' });
    const q: ForecastQuestion = { id: 'q1', key: 'demo', text: '示例题', askedDay: s.day, deadlineT: 2030, decisionId: null, p: null, resolved: false, outcome: null, resolvedDay: null };
    s.signals.questions.push(q);
    const id = openDecision(s, makeForecastDecision(s, q));
    expect(applyAction(s, { type: 'answerForecast', decisionId: id, probability: 0.3 }).ok).toBe(true);
    expect(s.signals.questions[0].p).toBe(0.3);
    expect(s.events.pending).toBeNull();
  });
});

describe('M3 地基：新决策类型', () => {
  it('四种新决策都有处理函数，默认选项能被接受', () => {
    const kinds: DecisionKind[] = ['forecastQuestion', 'regulatory', 'worldMilestone', 'alignmentIncident'];
    for (const k of kinds) expect(typeof DECISION_HANDLERS[k]).toBe('function');
    const s = started();
    const q: ForecastQuestion = { id: 'q1', key: 'demo', text: '示例题', askedDay: s.day, deadlineT: 2030, decisionId: null, p: 0.4, resolved: false, outcome: null, resolvedDay: null };
    s.signals.questions.push(q);
    for (const draft of [makeForecastDecision(s, q), makeRegulatoryDecision(s), makeWorldMilestoneDecision(s, 'AR'), makeAlignmentIncidentDecision(s)]) {
      const id = openDecision(s, draft);
      expect(applyAction(s, { type: 'answerDecision', decisionId: id, optionId: draft.defaultOptionId }).ok, draft.kind).toBe(true);
    }
    expect(s.signals.questions[0].p).toBeNull(); // “不作答”
    expect(s.events.pending).toBeNull();
  });
});

describe('M3 地基：离线推进', () => {
  it('现实时间按 ×1 流速折成游戏日', () => {
    expect(offlineDaysFor(60_000)).toBeCloseTo(BASE_DAYS_PER_MINUTE, 12);
    expect(offlineDaysFor(-5)).toBe(0);
  });

  it('离线推进到下一个决策事件，与在线跑到同一时刻逐位相同', () => {
    const online = started(21), offline = cloneState(online);
    const rep = advanceOffline(offline, msForDays(OFFLINE_MAX_DAYS));
    const r = advance(online, rep.daysRequested);
    expect(rep.stoppedBy).toBe(r.stoppedBy);
    expect(rep.daysStepped).toBe(r.daysStepped);
    expect(json(offline)).toBe(json(online));
    // 季度董事会在第 91 天，所以三个月的离线一定在决策处停下
    expect(rep.stoppedBy).toBe('decision');
    expect(rep.pendingDecisionId).toBe(offline.events.pending?.id);
    expect(rep.toDay - rep.fromDay).toBe(rep.daysStepped);
  });

  it('不到上限、没有决策时补完并退还零头；离线太短不推进；有待决决策时不推进', () => {
    // 找一段至少 36 天没有决策的时间（在线试跑），离线补 35 天（约 70 秒，超过 OFFLINE_MIN_MS）
    const s = started(22);
    for (;;) {
      const probe = cloneState(s);
      if (advance(probe, 36).daysStepped >= 36) break;
      advance(s, 1, { policy: answerDefaultsPolicy }); // 往后挪一天（顺手答掉待决的决策）再试
    }
    const rep = advanceOffline(s, msForDays(35));
    expect(rep.stoppedBy).toBe('days');
    expect(rep.daysStepped).toBe(35);
    expect(rep.leftoverMs).toBeGreaterThan(0);
    const short = advanceOffline(s, 1000);
    expect(short.stoppedBy).toBe('none');
    const t = createInitialState(1); // 合并决策待决
    const blocked = advanceOffline(t, msForDays(30));
    expect(blocked.daysStepped).toBe(0);
    expect(blocked.stoppedBy).toBe('decision');
  });

  it('超过 3 个月的离线被截断', () => {
    const s = started(23);
    const rep = advanceOffline(s, msForDays(1000));
    expect(rep.capped).toBe(true);
    expect(rep.daysRequested).toBe(OFFLINE_MAX_DAYS);
    expect(rep.daysStepped).toBeLessThanOrEqual(OFFLINE_MAX_DAYS);
  });
});

describe('M3 地基：每日顺序', () => {
  it('stepDayInPlace 仍是确定性的：同一状态推进两次结果相同', () => {
    const a = started(31), b = cloneState(a);
    for (let i = 0; i < 30; i++) { if (a.events.pending) break; stepDayInPlace(a); stepDayInPlace(b); }
    expect(json(a)).toBe(json(b));
  });
});
