// 研究页签与世界页签：选择器（科技树、研究队列、支出与限速预览、六个市场、季度读数）、
// 信号面板的读数指纹与 Worker 核心（分段、接着算、出错），以及主线程这一侧的缓存 / 排队 / 取消。
// 口径：界面只读选择器，预览与模拟层同式，隐藏量不外泄。

import { describe, expect, it } from 'vitest';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import type { Policy } from '../src/sim/policy';
import {
  previewOversightBudget, previewResearchSpend, previewResearchThrottle, selectAllViews, selectResearchTab, selectResearchThrottle,
  selectWorldTab, signalPanelInput,
} from '../src/sim/selectors';
import { recomputeTechEffects, researchLaborFromSpend, techEffect, techNode, techNodeBaseWork, techResearchSpeed } from '../src/sim/tech';
import { domainSlots, oversightCapacity, oversightUsage } from '../src/sim/oversight';
import { ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK } from '../src/data/balance';
import { SIGNAL_KINDS, type SignalReading } from '../src/sim/signals';
import { TECH_BRANCHES, TECH_NODES } from '../src/data/tech';
import { TECH_QUEUE_MAX } from '../src/data/balance';
import { CATS } from '../src/data/priors';
import type { SignalPanelResult } from '../src/forecast/signalPanel';
import {
  createSignalWorkerCore, isReadingPrefix, readingPrefixKeys, readingsKey, SIGNAL_FIRST_CHUNK,
  type SignalFromWorker,
} from '../src/ui/game/signalWorkerCore';
import { SignalPanelClient, type SignalWorkerLike } from '../src/ui/game/signalClient';

const SEED = 20270101;
/** 不该出现在视图里的键：隐藏量（含读数的噪声大小 logSd）。 */
const HIDDEN_KEYS = ['slip', 'trueDays', 'etaSeed', 'gridReadyDay', 'reviewEndDay', 'releaseBonusOOM', 'prevTrue', 'incidentArmed', 'logSd'];

const answerDefaults: Policy = (s) => (s.events.pending ? [{ type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId }] : []);

function run(days: number): GameState {
  const s = createInitialState(SEED, { worldLine: 'reference' });
  if (days > 0) advance(s, days, { policy: answerDefaults });
  return s;
}

function keysOf(x: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(x)) for (const v of x) keysOf(v, out);
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { out.add(k); keysOf(v, out); }
  return out;
}

function queue(s: GameState, ids: string[]): void {
  const r = applyAction(s, { type: 'setResearchQueue', queue: ids });
  expect(r.ok, r.ok ? '' : r.message).toBe(true);
}

// ---------------------------------------------------------------------------
// 隐藏量不外泄
// ---------------------------------------------------------------------------

describe('研究页签与世界页签：隐藏量不外泄', () => {
  it('视图与预览里没有隐藏键，也没有世界线参数名', () => {
    const s = run(800);
    const views = [selectResearchTab(s), selectWorldTab(s), previewResearchSpend(s, 5e9), previewResearchThrottle(s, 0.4), ...selectAllViews(s)];
    const keys = keysOf(JSON.parse(JSON.stringify(views)));
    for (const k of HIDDEN_KEYS) expect(keys.has(k), `视图里出现了隐藏键 ${k}`).toBe(false);
    expect(Object.keys(s.world.params).filter((k) => keys.has(k))).toEqual([]);
  });

  it('世界页签的读数只带数值，不带噪声大小；signalPanelInput 另给一份带 logSd 的副本', () => {
    const s = run(800);
    const v = selectWorldTab(s);
    expect(v.readingCount).toBeGreaterThan(0);
    expect(v.readings.length).toBeGreaterThan(0);
    for (const r of v.readings) {
      expect(Object.keys(r).sort()).toEqual(['dateText', 'day', 't', 'values']);
      expect(r.values.map((x) => x.kind)).toEqual([...SIGNAL_KINDS]);
    }
    // 最新的在前
    for (let i = 1; i < v.readings.length; i++) expect(v.readings[i].day).toBeLessThan(v.readings[i - 1].day);
    const input = signalPanelInput(s);
    expect(input.seed).toBe(s.seed);
    expect(input.readings.length).toBe(s.signals.readings.length);
    for (const k of SIGNAL_KINDS) expect(input.readings[0].logSd[k]).toBe(s.signals.readings[0].logSd[k]);
    // 副本：改了不影响局内状态
    input.readings[0].values[SIGNAL_KINDS[0]] = -1;
    expect(s.signals.readings[0].values[SIGNAL_KINDS[0]]).not.toBe(-1);
  });
});

// ---------------------------------------------------------------------------
// 科技树与研究队列
// ---------------------------------------------------------------------------

describe('研究页签：科技树', () => {
  it('九个分支都在，节点数与节点表一致，状态只有五种', () => {
    const s = run(0);
    const v = selectResearchTab(s);
    expect(v.branches.map((b) => b.branch)).toEqual([...TECH_BRANCHES]);
    expect(v.branches.reduce((a, b) => a + b.total, 0)).toBe(TECH_NODES.length);
    const all = v.branches.flatMap((b) => b.nodes);
    for (const n of all) {
      expect(['done', 'researchable', 'blocked', 'locked', 'project']).toContain(n.status);
      // 做不了的节点都给原因，能做的不给
      expect(n.reason === null).toBe(n.status === 'done' || n.status === 'researchable');
      const def = techNode(n.id)!;
      // M4 修复 G8：研究承载的节点给乘过阶段倍数的第一级工作量（tech.techNodeBaseWork）
      expect(n.workPersonYears).toBe(def.carrier.kind === 'research' ? techNodeBaseWork(def) : def.workPersonYears);
      expect(n.phase).toBe(def.phase);
    }
    // 锁定的节点就是节点表里锁定的那些；项目承载的节点不进队列
    expect(all.filter((n) => n.status === 'locked').map((n) => n.id).sort())
      .toEqual(TECH_NODES.filter((n) => n.locked).map((n) => n.id).sort());
    for (const n of all.filter((x) => techNode(x.id)!.carrier.kind === 'project')) {
      expect(n.queueAdds).toEqual([]);
      expect(n.queueBlocked).not.toBeNull();
    }
  });

  it('加入队列时把缺的研究前置按依赖顺序带上，队列满了给原因', () => {
    const s = run(0);
    // 找一个前置没完成、前置也是研究承载的节点
    const target = TECH_NODES.find((n) => !n.locked && n.carrier.kind === 'research' && n.prereqs.length > 0
      && n.prereqs.every((p) => techNode(p)!.carrier.kind === 'research' && !techNode(p)!.locked))!;
    expect(target).toBeDefined();
    const view = selectResearchTab(s).branches.flatMap((b) => b.nodes).find((n) => n.id === target.id)!;
    expect(view.status).toBe('blocked');
    expect(view.queueAdds[view.queueAdds.length - 1]).toBe(target.id);
    for (const p of target.prereqs) {
      expect(view.queueAdds).toContain(p);
      expect(view.queueAdds.indexOf(p)).toBeLessThan(view.queueAdds.indexOf(target.id));
    }
    // 这条链排进去，模拟层接受
    queue(s, view.queueAdds);
    const after = selectResearchTab(s).branches.flatMap((b) => b.nodes).find((n) => n.id === target.id)!;
    expect(after.queueIndex).toBe(view.queueAdds.length - 1);
    expect(after.queueAdds).toEqual([]);
    expect(after.queueBlocked).toContain('已在队列');
    // 排满之后给“放不下”的原因
    const ready = TECH_NODES.filter((n) => !n.locked && n.carrier.kind === 'research' && n.prereqs.length === 0).map((n) => n.id);
    expect(ready.length).toBeGreaterThanOrEqual(TECH_QUEUE_MAX);
    queue(s, ready.slice(0, TECH_QUEUE_MAX));
    const full = selectResearchTab(s).branches.flatMap((b) => b.nodes).find((n) => n.id === ready[TECH_QUEUE_MAX])!;
    expect(full.queueAdds).toEqual([]);
    expect(full.queueBlocked).toContain('队列');
  });

  it('队列：第一个可研究的节点在做，后面的节点给“前面还要多少工作量”，排不上的给原因', () => {
    const s = run(0);
    const ready = TECH_NODES.filter((n) => !n.locked && n.carrier.kind === 'research' && n.prereqs.length === 0).slice(0, 2);
    // 一个阶段不够（锁定之外）的节点：前置不在队列里 → 排不上
    const waiting = TECH_NODES.find((n) => !n.locked && n.carrier.kind === 'research' && n.prereqs.length > 0)!;
    queue(s, [ready[0].id, ready[1].id, waiting.id]);
    const v = selectResearchTab(s);
    expect(v.queueIds).toEqual([ready[0].id, ready[1].id, waiting.id]);
    expect(v.queueIdle).toBe(false);
    expect(v.queue[0].active).toBe(true);
    expect(v.queue[0].workAheadPersonYears).toBe(0);
    expect(v.queue[1].active).toBe(false);
    expect(v.queue[1].workAheadPersonYears).toBeCloseTo(v.queue[0].remainingPersonYears, 12);
    expect(v.queue[2].workAheadPersonYears).toBeNull();
    expect(v.queue[2].blockedReason).toBeTruthy();
    expect(v.queue[2].blockedReason!.length).toBeGreaterThan(0);
  });

  // M4-G：下一阶段的节点可以预研（原为“自动研究只因阶段不够排不上”：workAhead 为 null、原因“要到阶段二”）
  it('排得上的前置不算原因：调度员排在前面时，下一阶段的自动研究可以预研，排在调度员之后', () => {
    const s = run(0);
    const dispatcher = techNode('grokDispatcher')!, auto = techNode('autoResearch')!;
    expect(dispatcher.phase).toBe(1);
    expect(auto.phase).toBe(2);
    expect(auto.prereqs).toEqual(['grokDispatcher']);
    queue(s, ['grokDispatcher', 'autoResearch']);
    const v = selectResearchTab(s);
    expect(v.queue[0].active).toBe(true);
    expect(v.queue[1].workAheadPersonYears).toBeCloseTo(v.queue[0].remainingPersonYears, 12);
    expect(v.queue[1].blockedReason).toBeNull();
    expect(v.queue[1].preResearch).toBe(true);
  });

  it('队列里全是排不上的节点时 queueIdle 为真', () => {
    const s = run(0);
    const waiting = TECH_NODES.find((n) => !n.locked && n.carrier.kind === 'research' && n.prereqs.length > 0)!;
    queue(s, [waiting.id]);
    const v = selectResearchTab(s);
    expect(v.queueIdle).toBe(true);
    expect(v.queue[0].active).toBe(false);
  });

  it('当前阶段能研究的节点都做完时 phaseTreeDone 为真，差一个就为假；下一阶段的节点排进来可以预研', () => {
    const s = run(0);
    expect(selectResearchTab(s).phaseTreeDone).toBe(false);
    const missing = TECH_NODES
      .filter((n) => !n.locked && n.carrier.kind === 'research' && n.phase <= s.phase.current && !s.tech.done.includes(n.id))
      .map((n) => n.id);
    expect(missing.length).toBeGreaterThan(1);
    s.tech.done.push(...missing.slice(1));
    expect(selectResearchTab(s).phaseTreeDone).toBe(false);
    s.tech.done.push(missing[0]);
    expect(selectResearchTab(s).phaseTreeDone).toBe(true);
    queue(s, ['autoResearch']);
    const v = selectResearchTab(s);
    expect(v.phaseTreeDone).toBe(true);
    // M4-G：可以预研（原为 queueIdle 为真、原因“要到阶段二”）
    expect(v.queueIdle).toBe(false);
    expect(v.queue[0].active).toBe(true);
    expect(v.queue[0].preResearch).toBe(true);
    expect(v.queue[0].blockedReason).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 研究支出与限速的预览：与模拟层同式
// ---------------------------------------------------------------------------

describe('研究页签：支出与限速预览', () => {
  it('支出预览的人力与速度与模拟层同式', () => {
    const s = run(400);
    for (const usd of [0, 1e8, 5e9, 5e10]) {
      const pv = previewResearchSpend(s, usd);
      expect(pv.laborPersonYearsPerYear).toBeCloseTo(researchLaborFromSpend(usd), 9);
      expect(pv.speedPerYear).toBeCloseTo(techResearchSpeed(s, researchLaborFromSpend(usd)), 9);
    }
    // 单调：钱多速度不会变慢
    const a = previewResearchSpend(s, 1e9), b = previewResearchSpend(s, 1e10);
    expect(b.speedPerYear).toBeGreaterThanOrEqual(a.speedPerYear);
    // 当前支出的预览就是页签上的速度
    const v = selectResearchTab(s);
    expect(previewResearchSpend(s, v.spendTargetUsdPerYear).speedPerYear).toBeCloseTo(v.speedAtTargetPerYear, 9);
  });

  it('页签上的速度等于模拟层按实际花到的钱算出来的速度', () => {
    const s = run(400);
    const v = selectResearchTab(s);
    const labor = researchLaborFromSpend(s.grok.researchFundedPerYear);
    expect(v.laborPersonYearsPerYear).toBeCloseTo(labor, 9);
    expect(v.speedPerYear).toBeCloseTo(techResearchSpeed(s, labor), 9);
    expect(v.spendFundedUsdPerYear).toBeCloseTo(s.grok.researchFundedPerYear, 9);
  });

  it('限速预览只改限速：没委托自动研究、还没越过研发自动化时速度不变，监督占用用模拟层同一组函数算，原状态不变', () => {
    const s = run(400);
    const before = JSON.stringify({ th: s.oversight.researchThrottle, usage: oversightUsage(s) });
    const full = previewResearchThrottle(s, 1);
    const half = previewResearchThrottle(s, 0.5);
    // 限速只收回委托的自动研究在越过研发自动化以后拿到的提速（越过以后的情形见 tests/research-delegation.test.ts）
    expect(half.speedPerYear).toBe(full.speedPerYear);
    expect(half.capacitySlots).toBeCloseTo(oversightCapacity(s), 12);
    expect(full.usedSlots).toBeCloseTo(oversightUsage({ ...s, oversight: { ...s.oversight, researchThrottle: 1 } }), 12);
    expect(full.autoResearchSlots).toBeCloseTo(domainSlots({ ...s, oversight: { ...s.oversight, researchThrottle: 1 } }, 'autoResearch'), 12);
    expect(full.unsupervisedSlots).toBeGreaterThanOrEqual(0);
    expect(full.riskNetPerWeek).toBeLessThanOrEqual(full.riskUpPerWeek);
    // 预览不改状态
    expect(JSON.stringify({ th: s.oversight.researchThrottle, usage: oversightUsage(s) })).toBe(before);
    // 越界的入参按 0–1 截断
    expect(previewResearchThrottle(s, 2).speedPerYear).toBeCloseTo(full.speedPerYear, 12);
    expect(previewResearchThrottle(s, -1).speedPerYear).toBeCloseTo(previewResearchThrottle(s, 0).speedPerYear, 12);
  });

  it('两个预览的对齐风险算式一致，都带上安全研究科技的倍数（与 stepOversight 同式）', () => {
    const s = run(400);
    // 红队演练让 safetyResearch 的倍数不等于 1：两个预览都要乘上它
    s.tech.done.push('evals', 'redTeam');
    recomputeTechEffects(s);
    const mul = techEffect(s, 'safetyResearch');
    expect(mul).not.toBeCloseTo(1, 6);
    const usd = 2e9;
    const expected = (usd / 1e9) * ALIGNMENT_RISK_DECAY_PER_BUSD_WEEK * mul;
    expect(previewOversightBudget(s, 0, usd).riskDecayPerWeek).toBeCloseTo(expected, 12);
    // 限速预览按实际花到的安全研究预算算同一条式子
    s.oversight.safetyFundedPerYear = usd;
    const pv = previewResearchThrottle(s, 1);
    expect(pv.riskUpPerWeek - pv.riskNetPerWeek).toBeCloseTo(expected, 12);
  });

  it('限速是一个设置：selectResearchThrottle 与研究页签读到的一致', () => {
    const s = run(400);
    const r = applyAction(s, { type: 'setResearchThrottle', throttle: 0.45 });
    expect(r.ok).toBe(true);
    const t = selectResearchThrottle(s);
    expect(t.throttle).toBeCloseTo(0.45, 12);
    expect(t.throttle).toBeCloseTo(selectResearchTab(s).throttle, 12);
    expect(t.autoResearchUnlocked).toBe(selectResearchTab(s).autoResearchUnlocked);
    expect(t.autoResearchDelegated).toBe(selectResearchTab(s).autoResearchDelegated);
    expect(t.pastResearchAutomation).toBe(false);
  });
});

describe('界面文字：不出现版本号', () => {
  it('选择器自己写的说明里没有「M4」「后续版本」，锁定节点写“这部分玩法还没做完”', () => {
    const s = run(400);
    const v = selectResearchTab(s);
    const nodes = v.branches.flatMap((b) => b.nodes);
    // 这里只查选择器自己拼的文字：节点的 detail 来自 data/tech.ts（那边的“（M4 解锁）”不在本包范围内）
    const mine = [...nodes.flatMap((n) => [n.reason, n.queueBlocked]), ...v.queue.map((q) => q.blockedReason)];
    for (const t of mine) {
      if (t === null) continue;
      expect(t).not.toContain('M4');
      expect(t).not.toContain('后续版本');
    }
    // M5 I5a 以后节点表里没有锁定的节点：临时锁一个（hotChips）看选择器给锁定节点写的说明，查完复原
    const def = techNode('hotChips') as { locked: boolean };
    def.locked = true;
    try {
      const locked = selectResearchTab(s).branches.flatMap((b) => b.nodes).find((n) => n.status === 'locked')!;
      expect(locked.id).toBe('hotChips');
      expect(locked.reason).toContain('这部分玩法还没做完');
    } finally {
      def.locked = false;
    }
  });
});

// ---------------------------------------------------------------------------
// 世界页签：六个市场与前沿
// ---------------------------------------------------------------------------

describe('世界页签：市场与前沿', () => {
  it('六个市场顺序同 CATS，合计对得上，体力两类标出渠道且现在卖不了', () => {
    const s = run(800);
    const v = selectWorldTab(s);
    expect(v.markets.map((m) => m.key)).toEqual(CATS.map((c) => c.key));
    expect(v.markets.map((m) => m.phys)).toEqual(CATS.map((c) => c.phys));
    expect(v.revenuePerYear).toBeCloseTo(s.markets.totalRevenuePerYear, 9);
    const sum = v.markets.reduce((a, m) => a + m.revenuePerYear, 0);
    // 相对误差（收入在 1e10 量级，按绝对 5e-7 比等于要求逐位相同，M4-M 的快照换了数以后差 1 ulp 就过不了）
    expect(Math.abs(sum - v.revenuePerYear) / v.revenuePerYear).toBeLessThan(1e-12);
    for (const m of v.markets) {
      expect(m.capPerYear).toBeGreaterThanOrEqual(0);
      if (m.phys) {
        expect(m.saleableShare).toBeNull();
        expect(m.channel === 'optimus' || m.channel === 'cybercab').toBe(true);
        expect(m.demandPerYear).toBe(0);
        expect(m.revenuePerYear).toBe(0);
      } else {
        expect(m.channel).toBeNull();
        expect(m.saleableShare).not.toBeNull();
        expect(m.saleableShare!).toBeGreaterThanOrEqual(0);
        expect(m.saleableShare!).toBeLessThanOrEqual(1);
      }
    }
    expect(['compute', 'demand']).toContain(v.serveLimitedBy);
  });

  it('前沿位置：研究页签与世界页签给的是同一组数', () => {
    const s = run(400);
    expect(JSON.stringify(selectWorldTab(s).frontier)).toBe(JSON.stringify(selectResearchTab(s).grok));
    const g = selectWorldTab(s).frontier;
    expect(Number.isFinite(g.gapOOM)).toBe(true);
    expect(g.releasedBehindOOM).toBeGreaterThanOrEqual(0);
    expect(g.servePriceFactor).toBeGreaterThan(0);
    expect(g.servePriceFactor).toBeLessThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// 读数指纹
// ---------------------------------------------------------------------------

function reading(day: number, v: number, sd = 0.2): SignalReading {
  const values = {} as Record<string, number>, logSd = {} as Record<string, number>;
  for (const k of SIGNAL_KINDS) { values[k] = v; logSd[k] = sd; }
  return { day, t: 2027 + day / 365.25, values, logSd } as SignalReading;
}

describe('信号面板：读数指纹', () => {
  it('前缀键稳定、逐组累积；改一个数或换种子就变', () => {
    const rs = [reading(91, 1), reading(182, 2), reading(273, 3)];
    const keys = readingPrefixKeys(7, rs);
    expect(keys.length).toBe(4);
    expect(new Set(keys).size).toBe(4);
    expect(readingPrefixKeys(7, rs.slice(0, 2))).toEqual(keys.slice(0, 3));
    expect(readingsKey(7, rs)).toBe(keys[3]);
    expect(readingPrefixKeys(8, rs)[3]).not.toBe(keys[3]);
    const changed = [reading(91, 1), reading(182, 2), reading(273, 3.0000001)];
    expect(readingPrefixKeys(7, changed)[3]).not.toBe(keys[3]);
    expect(readingPrefixKeys(7, changed)[2]).toBe(keys[2]);
    // 噪声大小也进指纹（似然要用）
    const sd = [reading(91, 1), reading(182, 2, 0.3), reading(273, 3)];
    expect(readingPrefixKeys(7, sd)[2]).not.toBe(keys[2]);
  });

  it('isReadingPrefix 只认逐位相同的前缀', () => {
    const rs = [reading(91, 1), reading(182, 2)];
    expect(isReadingPrefix(rs.slice(0, 1), rs)).toBe(true);
    expect(isReadingPrefix(rs, rs.slice(0, 1))).toBe(false);
    expect(isReadingPrefix([reading(91, 1.5)], rs)).toBe(false);
    expect(isReadingPrefix([], rs)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Worker 核心：分段、接着算、出错
// ---------------------------------------------------------------------------

/** 假后验：结果里记下用了几组读数（真的 signalPosterior 很慢，这里只测调度）。 */
function fakeResult(count: number): SignalPanelResult {
  return { intervals: [], ess: count, lowEss: false, used: [], skipped: [], stats: {} as SignalPanelResult['stats'] };
}

function makeCore(msPerReading: number, calls: { seed: number; count: number }[]) {
  let now = 0;
  const out: SignalFromWorker[] = [];
  const handle = createSignalWorkerCore(
    (m) => out.push(m),
    (seed, readings) => { calls.push({ seed, count: readings.length }); now += msPerReading * Math.max(1, readings.length); return fakeResult(readings.length); },
    () => now,
  );
  return { handle, out };
}

describe('信号面板 Worker 核心', () => {
  it('第一次分段算：每段之后一条 partial，最后一条 result，段长按实测耗时变', () => {
    const calls: { seed: number; count: number }[] = [];
    const { handle, out } = makeCore(1, calls);
    const rs = Array.from({ length: 10 }, (_, i) => reading((i + 1) * 91, i + 1));
    handle({ type: 'posterior', id: 1, seed: 5, readings: rs });
    expect(out[out.length - 1]).toMatchObject({ type: 'result', id: 1, count: 10 });
    expect(out.filter((m) => m.type === 'partial').length).toBeGreaterThan(0);
    // 第一段的组数是 SIGNAL_FIRST_CHUNK（还不知道每组多慢）
    expect(calls[0].count).toBe(SIGNAL_FIRST_CHUNK);
    for (const m of out) if (m.type === 'partial') expect(m.total).toBe(10);
    // 每条消息的 count 严格递增，部分结果就是那个前缀上的后验
    const counts = out.map((m) => (m.type === 'error' ? -1 : m.count));
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeGreaterThan(counts[i - 1]);
    for (const m of out) if (m.type !== 'error') expect(m.result.ess).toBe(m.count);
  });

  it('读数很少时一次算完，不发 partial', () => {
    const calls: { seed: number; count: number }[] = [];
    const { handle, out } = makeCore(1, calls);
    handle({ type: 'posterior', id: 2, seed: 5, readings: [reading(91, 1)] });
    expect(out.length).toBe(1);
    expect(out[0]).toMatchObject({ type: 'result', count: 1 });
  });

  it('延续同一组读数时接着算（只算新增的几组）；换种子或改旧读数时从头算', () => {
    const calls: { seed: number; count: number }[] = [];
    const { handle } = makeCore(1, calls);
    const rs = Array.from({ length: 4 }, (_, i) => reading((i + 1) * 91, i + 1));
    handle({ type: 'posterior', id: 1, seed: 5, readings: rs });
    calls.length = 0;
    handle({ type: 'posterior', id: 2, seed: 5, readings: [...rs, reading(455, 5)] });
    expect(calls).toEqual([{ seed: 5, count: 5 }]);      // 从 4 组接着算到 5 组：只调一次
    calls.length = 0;
    handle({ type: 'posterior', id: 3, seed: 6, readings: rs });
    expect(calls[0].count).toBeLessThanOrEqual(rs.length);
    expect(calls[0].seed).toBe(6);
  });

  it('算出错时回一条 error，并且下次从头算', () => {
    let fail = true;
    const calls: { seed: number; count: number }[] = [];
    const out: SignalFromWorker[] = [];
    const handle = createSignalWorkerCore(
      (m) => out.push(m),
      (seed, readings) => {
        calls.push({ seed, count: readings.length });
        if (fail) throw new Error('粒子全死了');
        return fakeResult(readings.length);
      },
      () => 0,
    );
    handle({ type: 'posterior', id: 1, seed: 5, readings: [reading(91, 1)] });
    expect(out[0]).toMatchObject({ type: 'error', id: 1, message: '粒子全死了' });
    fail = false;
    calls.length = 0;
    handle({ type: 'posterior', id: 2, seed: 5, readings: [reading(91, 1)] });
    expect(calls).toEqual([{ seed: 5, count: 1 }]);
    expect(out[out.length - 1]).toMatchObject({ type: 'result', id: 2, count: 1 });
  });
});

// ---------------------------------------------------------------------------
// 主线程这一侧：缓存、排队、取消、出错
// ---------------------------------------------------------------------------

interface FakeWorker extends SignalWorkerLike {
  sent: { id: number; seed: number; count: number }[];
  terminated: boolean;
}

function fakeClient() {
  const workers: FakeWorker[] = [];
  const client = new SignalPanelClient(() => {
    const w: FakeWorker = {
      sent: [], terminated: false, onmessage: null, onerror: null,
      postMessage: (msg) => { w.sent.push({ id: msg.id, seed: msg.seed, count: msg.readings.length }); },
      terminate: () => { w.terminated = true; },
    };
    workers.push(w);
    return w;
  });
  const live = () => workers[workers.length - 1];
  const reply = (m: SignalFromWorker) => { live().onmessage?.({ data: m }); };
  return { client, workers, live, reply };
}

describe('信号面板客户端', () => {
  it('第一组读数：开一个 Worker、显示“正在更新”，结果回来后显示并缓存', () => {
    const { client, live, reply } = fakeClient();
    const rs = [reading(91, 1), reading(182, 2)];
    client.update(3, rs);
    expect(live().sent).toEqual([{ id: 1, seed: 3, count: 2 }]);
    let snap = client.getSnapshot();
    expect(snap).toMatchObject({ seed: 3, busy: true, shown: null, wantedCount: 2, error: null });
    reply({ type: 'partial', id: 1, count: 1, total: 2, result: fakeResult(1) });
    snap = client.getSnapshot();
    expect(snap.busy).toBe(true);
    expect(snap.shown).toMatchObject({ count: 1 });
    expect(snap.progress).toEqual({ done: 1, total: 2 });
    reply({ type: 'result', id: 1, count: 2, result: fakeResult(2) });
    snap = client.getSnapshot();
    expect(snap.busy).toBe(false);
    expect(snap.shown).toMatchObject({ count: 2 });
    expect(snap.progress).toBeNull();
    // 同一组读数再来一次：不再算
    client.update(3, [...rs]);
    expect(live().sent.length).toBe(1);
    expect(client.getSnapshot().busy).toBe(false);
  });

  it('新读数是在算那组的延续：等它算完再接着算，不新开 Worker', () => {
    const { client, workers, live, reply } = fakeClient();
    const rs = [reading(91, 1)];
    client.update(3, rs);
    const more = [...rs, reading(182, 2)];
    client.update(3, more);
    expect(live().sent.length).toBe(1);                   // 排队，不打断
    expect(workers.length).toBe(1);
    expect(client.getSnapshot()).toMatchObject({ wantedCount: 2, busy: true });
    reply({ type: 'result', id: 1, count: 1, result: fakeResult(1) });
    expect(live().sent).toEqual([{ id: 1, seed: 3, count: 1 }, { id: 2, seed: 3, count: 2 }]);
    // 旧结果照常显示（1 组读数的那份），busy 还是真
    expect(client.getSnapshot()).toMatchObject({ busy: true, shown: { count: 1 } });
    reply({ type: 'result', id: 2, count: 2, result: fakeResult(2) });
    expect(client.getSnapshot()).toMatchObject({ busy: false, shown: { count: 2 } });
    expect(workers[0].terminated).toBe(false);
  });

  it('换了一局（种子不同）：算到一半的被 terminate 掉，新开一个从头算，不显示上一局的结果', () => {
    const { client, workers, reply } = fakeClient();
    client.update(3, [reading(91, 1)]);
    reply({ type: 'result', id: 1, count: 1, result: fakeResult(1) });
    expect(client.getSnapshot().shown).toMatchObject({ count: 1 });
    // 换一局：上一份算完了，没有要打断的，Worker 接着用
    client.update(4, [reading(91, 1)]);
    expect(workers.length).toBe(1);
    expect(client.getSnapshot()).toMatchObject({ seed: 4, shown: null, busy: true });
    // 这一份还在算的时候又换一局：terminate 掉，新开一个
    client.update(5, [reading(91, 1)]);
    expect(workers.length).toBe(2);
    expect(workers[0].terminated).toBe(true);
    expect(workers[1].sent).toEqual([{ id: 3, seed: 5, count: 1 }]);
    reply({ type: 'result', id: 3, count: 1, result: fakeResult(11) });
    expect(client.getSnapshot().shown!.result.ess).toBe(11);
    // 回到第一局：结果还在缓存里，不用重算
    client.update(3, [reading(91, 1)]);
    expect(client.getSnapshot()).toMatchObject({ seed: 3, busy: false, shown: { count: 1 } });
    expect(workers[1].sent.length).toBe(1);
  });

  it('读了更早的档：不显示用“未来”读数算出来的结果', () => {
    const { client, reply } = fakeClient();
    const rs = [reading(91, 1), reading(182, 2)];
    client.update(3, rs);
    reply({ type: 'result', id: 1, count: 2, result: fakeResult(2) });
    client.update(3, rs.slice(0, 1));
    const snap = client.getSnapshot();
    expect(snap.wantedCount).toBe(1);
    expect(snap.shown === null || snap.shown.count <= 1).toBe(true);
  });

  it('Worker 出错：记下原因、旧结果照常显示，retry 重开一个', () => {
    const { client, workers, reply } = fakeClient();
    const rs = [reading(91, 1)];
    client.update(3, rs);
    reply({ type: 'result', id: 1, count: 1, result: fakeResult(1) });
    const more = [...rs, reading(182, 2)];
    client.update(3, more);
    reply({ type: 'error', id: 2, message: '粒子全死了' });
    const snap = client.getSnapshot();
    expect(snap.error).toContain('粒子全死了');
    expect(snap.busy).toBe(false);                        // 出错了就不说“正在更新”
    expect(snap.shown).toMatchObject({ count: 1 });       // 旧结果还在
    expect(workers[workers.length - 1].terminated).toBe(true);
    client.retry();
    expect(client.getSnapshot().error).toBeNull();
    expect(workers.length).toBe(2);
    expect(workers[1].sent).toEqual([{ id: 3, seed: 3, count: 2 }]);
  });

  it('开不了 Worker：给中文原因，不在主线程上算', () => {
    const client = new SignalPanelClient(() => { throw new Error('这个浏览器开不了后台线程'); });
    client.update(3, [reading(91, 1)]);
    const snap = client.getSnapshot();
    expect(snap.error).toContain('后台线程');
    expect(snap.busy).toBe(false);
    expect(snap.shown).toBeNull();
  });

  it('真实读数：同一组读数的指纹稳定，客户端只算一次', () => {
    const s = run(800);
    const { client, live } = fakeClient();
    const a = signalPanelInput(s), b = signalPanelInput(s);
    client.update(a.seed, a.readings);
    client.update(b.seed, b.readings);
    expect(live().sent.length).toBe(1);
    expect(live().sent[0].count).toBe(s.signals.readings.length);
  });
});
