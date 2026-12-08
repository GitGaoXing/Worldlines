// 修复包 G5（调度方 R-33、R-34）。
// R-33：玩家这一侧的研究——研究速度与预览、m_full / m_eff、自动研究的负荷与占格、默认策略读的放大倍数、Grok 自己的软件研究——
// 只用公开量：公开参数 research.publicResearchParams()（先验中位）、lnL_h 的公开代理 research.publicLnLh、日志里公开的研发自动化
// （events.announced 的 'ms:AR'）与季度市场快照，不读 world.params、world.state、world.reading.researchSpeedup。
// 设计见 src/sim/research.ts 文件头【信息边界】。
// R-34：世界太空段的 K1、K2 不进游戏日志（推演模式照旧）。

import { describe, expect, it } from 'vitest';
import { AMDAHL_AT_AR, G_THRESHOLD_FLOOR, LN10 } from '../src/data/priors';
import { TECH_NODES, type TechFlag } from '../src/data/tech';
import { applyAction } from '../src/sim/actions';
import { MILESTONE_LABELS } from '../src/sim/events';
import { autoResearchLoadFactor, autoResearchSlots, pastResearchAutomation, researchAmplification } from '../src/sim/oversight';
import { defaultPolicy } from '../src/sim/policy';
import {
  effectiveResearchMultiplier, grokGFromInputs, playerResearchMultiplier, publicLnLh, publicResearchLaborMultiplier, publicResearchParams,
  recordResearchAutomationAnchor, stepResearch,
} from '../src/sim/research';
import { previewResearchSpend, previewResearchThrottle, selectOversight, selectResearchTab } from '../src/sim/selectors';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { recomputeTechEffects, techResearchSpeed } from '../src/sim/tech';
import { advance } from '../src/sim/tick';
import { researchLaborMultiplier } from '../src/sim/world';
import { MILESTONES, SPACE_KEYS } from '../src/ui/forecast/labels';

type J = Record<string, any>;
const json = (x: unknown): string => JSON.stringify(x);

function unlock(s: GameState, ...flags: TechFlag[]): void {
  for (const f of flags) {
    const n = TECH_NODES.find((x) => x.unlocks.includes(f));
    if (n && !s.tech.done.includes(n.id)) s.tech.done.push(n.id);
  }
  recomputeTechEffects(s);
  for (const f of flags) s.tech.flags[f] = true;
}

/** 研究页、监督页与默认策略看到的、和玩家研究有关的数。 */
function readouts(s: GameState): unknown {
  return {
    m: [0, s.grok.G, 2, 5].map((G) => playerResearchMultiplier(s, G)),
    eff: effectiveResearchMultiplier(s),
    amp: researchAmplification(s),
    past: pastResearchAutomation(s),
    speed: [1e3, 2e4].map((L) => techResearchSpeed(s, L)),
    slots: [1, 2, 3].map((a) => autoResearchSlots(s, a)),
    load: [1, 2, 3].map((a) => autoResearchLoadFactor(s, a)),
    tab: selectResearchTab(s),
    spend: [5e9, 4e10].map((u) => previewResearchSpend(s, u)),
    throttle: previewResearchThrottle(s, 0.3),
    oversight: selectOversight(s).domains.find((d) => d.domain === 'autoResearch'),
    policy: defaultPolicy(s),
  };
}

/** 改掉玩家不该看到的世界层真值：世界线参数（全部）、人类研究人力 lnL_h、研发自动化的世界层记录（日志里还没公开）、前沿研究提速的真值。 */
function poisonHidden(s: GameState): GameState {
  const t = cloneState(s);
  const p = t.world.params as unknown as Record<string, unknown>;
  for (const k of Object.keys(p)) if (typeof p[k] === 'number') p[k] = (p[k] as number) * 1.37 + 0.11;
  t.world.state.lnLh += 0.9;
  if (t.world.state.ms.AR === undefined) t.world.state.ms.AR = t.world.reading.t;
  t.world.reading.researchSpeedup *= 50;
  return t;
}

/** 抽样世界线开局推进 400 天（默认策略）。 */
function sampled(seed = 5): GameState {
  const s = createInitialState(seed, { worldLine: 'sampled' });
  advance(s, 400, { policy: defaultPolicy });
  return s;
}

/**
 * 解锁并委托自动研究，研发自动化在日志里公开（G5b：同时按公开那天的规则记锚点 = 当时的季度快照前沿 G），玩家的软件效率加到
 * G = 公开 G_AR + dG（季度快照的前沿再高半个量级）。
 */
function postAR(s: GameState, dG: number): GameState {
  const t = cloneState(s);
  unlock(t, 'dispatcher', 'autoResearch');
  expect(applyAction(t, { type: 'setDelegation', domain: 'autoResearch', autonomy: 2 }).ok).toBe(true);
  expect(applyAction(t, { type: 'setResearchThrottle', throttle: 0.6 }).ok).toBe(true);
  t.events.announced.push('ms:AR');
  recordResearchAutomationAnchor(t);
  t.grok.lnSp += (publicResearchParams().G_AR + dG - t.grok.G) * LN10;
  t.grok.G = grokGFromInputs(t.grok, t.grok.trainFlopsSmooth);
  t.markets.snapshot.G = t.grok.G + 0.5;
  return t;
}

describe('R-33：玩家这一侧的研究只读公开量', () => {
  // G5b：研发自动化公开以后 G_AR 换成锚点 grok.arAnchorG（公开那天的季度快照前沿 G）。锚点是快照里的公开读数、存在玩家这一侧的状态里，
  // 世界层的真值改了它也不变，所以三种情形的断言照旧；它本身变了，读数跟着变（公开信息，见 m4-fix-g5b.test.ts）。
  it('改掉世界线参数、lnL_h、研发自动化的世界层记录、研究提速真值：研究页、监督页、默认策略的数逐位不变，Grok 的一天研究也逐位不变', () => {
    const base = sampled();
    const cases: [string, GameState][] = [['研发自动化之前', base], ['研发自动化公开以后、委托了自动研究', postAR(base, 1)]];
    const front = postAR(base, 1);
    front.grok.isFrontier = true;
    cases.push(['在前沿', front]);
    for (const [name, s] of cases) {
      const bad = poisonHidden(s);
      expect(json(readouts(bad)), name).toBe(json(readouts(s)));
      const a = cloneState(s), b = cloneState(bad);
      stepResearch(a);
      stepResearch(b);
      expect(json(b.grok), name).toBe(json(a.grok));
      expect(json(b.finance), name).toBe(json(a.finance));
    }
    expect(researchAmplification(cases[1][1])).toBeGreaterThan(AMDAHL_AT_AR);   // 第二种情形确实走到了研发自动化以后的分支
    expect(cases[1][1].grok.arAnchorG).toBe(Math.max(G_THRESHOLD_FLOOR, base.markets.snapshot.G));   // 而且用的是锚点
  });

  it('季度中途连续 30 天每天乱改前沿研究提速的真值（world.reading.researchSpeedup）：除 world.reading 外整个状态与研究页逐位不变', () => {
    const s = createInitialState(5, { worldLine: 'sampled' });
    advance(s, 100, { policy: defaultPolicy });
    const a = cloneState(s), b = cloneState(s);
    const strip = (x: GameState): J => { const o = JSON.parse(json(x)) as J; delete o.world.reading; return o; };
    for (let d = 0; d < 30; d++) {
      b.world.reading.researchSpeedup *= d % 2 === 0 ? 40 : 1 / 70;
      advance(a, 1, { policy: defaultPolicy });
      advance(b, 1, { policy: defaultPolicy });
      expect(a.day).toBeLessThan(a.markets.snapshot.nextDay + 1);
      expect(strip(b)).toEqual(strip(a));
      expect(json(selectResearchTab(b))).toBe(json(selectResearchTab(a)));
    }
  });

  it('开局：研究倍数、研究速度、支出预览、研发放大倍数与世界线无关（四条抽样线与参考线逐位相同）', () => {
    const at = (seed: number, line: 'sampled' | 'reference'): unknown => {
      const s = createInitialState(seed, { worldLine: line });
      return {
        m: playerResearchMultiplier(s, s.grok.G), eff: effectiveResearchMultiplier(s), amp: researchAmplification(s),
        speed: techResearchSpeed(s, 2e4), spend: previewResearchSpend(s, 2e10), tab: selectResearchTab(s).speedAtTargetPerYear,
      };
    };
    const ref = json(at(1, 'reference'));
    for (const seed of [1, 2, 3, 4]) expect(json(at(seed, 'sampled')), `种子 ${seed}`).toBe(ref);
    // 抽样线的世界线参数确实各不相同（a_R0、α_L 是 R-33 要藏的那几个）
    const p = [1, 2, 3, 4].map((seed) => createInitialState(seed, { worldLine: 'sampled' }).world.params);
    expect(new Set(p.map((x) => x.aR0)).size).toBe(4);
    expect(new Set(p.map((x) => x.aL)).size).toBe(4);
  });

  // G5b：研发自动化公开以后 G_AR 换成锚点（快照读数，不等于这条线的 G_AR），参考线上也只在公开之前与按真值算的相同。
  it('参考世界线：公开参数就是这条线的参数，lnL_h 的代理与世界层逐周累加只差舍入；研发自动化公开之前研究倍数与按真值算的相同（每季度）', () => {
    const s = createInitialState(3, { worldLine: 'reference' });
    const pub = publicResearchParams(), w = s.world.params;
    for (const k of ['aR0', 'G_AR', 'nu', 'aL', 'aX', 'rhoHist', 'r', 'Smax'] as const) expect(pub[k], k).toBe(w[k]);
    let quarters = 0;
    for (let q = 0; q < 12; q++) {
      advance(s, 91, { policy: defaultPolicy });
      if (s.events.announced.includes('ms:AR')) break;
      quarters++;
      expect(Math.abs(publicLnLh(s) - s.world.state.lnLh)).toBeLessThan(1e-12);
      const G = s.grok.G;
      expect(G).toBeLessThan(w.G_AR);
      // 改之前的式子：世界线参数、世界层的 lnL_h，不超过前沿研究提速真值换成的 m_L。v1.3.1 起读数是 CES 口径，不能再用 读数^(1/α_L)
      // 反解 m_L，直接取世界层这一周的 m_L（与 deriveWorld 同一条式子，读数 G 就是世界层这一步用的 G）
      const old = Math.min(researchLaborMultiplier(w, G, s.world.state.lnLh), researchLaborMultiplier(w, s.world.reading.G, s.world.state.lnLh));
      expect(Math.abs(playerResearchMultiplier(s, G) / old - 1)).toBeLessThan(1e-12);
    }
    expect(quarters).toBeGreaterThanOrEqual(8);   // 参考线 2029 年以后才公开
  });

  it('研发自动化在日志里公开之前，玩家越过公开的 G_AR 也夹在那一点（≤ m_AR）；公开之后放开。pastResearchAutomation 只认公开', () => {
    const s = createInitialState(5, { worldLine: 'sampled' });
    const G_AR = publicResearchParams().G_AR;
    s.markets.snapshot.G = G_AR + 3;              // 前沿在前面，上限不起作用
    s.grok.G = G_AR + 1;
    s.world.state.ms.AR = s.world.reading.t;      // 世界层记下了，日志还没公开
    expect(pastResearchAutomation(s)).toBe(false);
    expect(playerResearchMultiplier(s, s.grok.G)).toBe(publicResearchLaborMultiplier(s, G_AR));
    expect(researchAmplification(s)).toBeLessThanOrEqual(AMDAHL_AT_AR);
    expect(autoResearchLoadFactor(s, 3)).toBe(1);
    s.events.announced.push('ms:AR');
    expect(pastResearchAutomation(s)).toBe(true);
    expect(researchAmplification(s)).toBeGreaterThan(10 * AMDAHL_AT_AR);
    // 世界层的记录删掉也不影响（只看日志）
    delete s.world.state.ms.AR;
    expect(pastResearchAutomation(s)).toBe(true);
  });

  it('上限：不在前沿时不超过公开模型在季度快照前沿能力上的值；在前沿时不封顶', () => {
    const s = createInitialState(5, { worldLine: 'sampled' });
    s.events.announced.push('ms:AR');
    const G_AR = publicResearchParams().G_AR;
    s.grok.G = G_AR + 1;
    s.markets.snapshot.G = G_AR + 0.5;
    s.grok.isFrontier = false;
    expect(playerResearchMultiplier(s, s.grok.G)).toBe(publicResearchLaborMultiplier(s, G_AR + 0.5));
    expect(playerResearchMultiplier(s, G_AR)).toBe(publicResearchLaborMultiplier(s, G_AR));
    s.grok.isFrontier = true;
    expect(playerResearchMultiplier(s, s.grok.G)).toBe(publicResearchLaborMultiplier(s, G_AR + 1));
    expect(publicResearchLaborMultiplier(s, G_AR + 1)).toBeGreaterThan(publicResearchLaborMultiplier(s, G_AR + 0.5));
  });

  it('lnL_h 的公开代理只随日历走：同一天的不同世界线相同', () => {
    const a = sampled(5), b = sampled(6);
    expect(a.world.steps).toBe(b.world.steps);
    expect(publicLnLh(a)).toBe(publicLnLh(b));
    expect(publicLnLh(a)).toBeGreaterThan(0);
  });
});

describe('R-34：世界太空段的 K1、K2 不进游戏日志', () => {
  it('日志的里程碑表没有 K1、K2；推演模式的太空段照旧', () => {
    expect('K1' in MILESTONE_LABELS).toBe(false);
    expect('K2' in MILESTONE_LABELS).toBe(false);
    expect(MILESTONE_LABELS.AR).toBeDefined();
    expect(SPACE_KEYS).toEqual(['K1', 'K2']);
    for (const k of SPACE_KEYS) expect(MILESTONES[k].name).toContain('卡尔达舍夫');
  });

  it('世界层同一周记下 K1、K2 和另一个里程碑：下一次每周检查只记后者，announced 里没有 K1、K2', () => {
    const s = createInitialState(5, { worldLine: 'sampled' });
    advance(s, 30, { policy: defaultPolicy });
    expect(s.events.announced.includes('ms:GWP30')).toBe(false);
    const t = s.world.reading.t;
    s.world.state.ms.K1 = t;
    s.world.state.ms.K2 = t;
    s.world.state.ms.GWP30 = t;
    const seq0 = s.events.nextLogSeq;
    advance(s, 7, { policy: defaultPolicy });
    const fresh = s.events.log.filter((e) => e.seq >= seq0);
    expect(fresh.some((e) => e.kind === 'world' && e.text.includes(MILESTONE_LABELS.GWP30!))).toBe(true);
    expect(fresh.some((e) => e.text.includes('卡尔达舍夫'))).toBe(false);
    expect(s.events.announced.includes('ms:GWP30')).toBe(true);
    expect(s.events.announced.includes('ms:K1') || s.events.announced.includes('ms:K2')).toBe(false);
  });

  it('真跑：抽样世界线种子 8 跑到世界层 K1 之后四周，游戏日志里没有卡尔达舍夫的条目', { timeout: 120_000 }, () => {
    const s = createInitialState(8, { worldLine: 'sampled' });
    let lastSeq = 0, k1Day: number | null = null;
    while (s.world.reading.t < 2060 && (k1Day === null || s.day < k1Day + 28)) {
      expect(advance(s, 7, { policy: defaultPolicy }).stoppedBy).toBe('days');
      for (const e of s.events.log) if (e.seq > lastSeq) expect(e.text.includes('卡尔达舍夫'), `第 ${e.day} 天：${e.text}`).toBe(false);
      lastSeq = s.events.nextLogSeq - 1;
      if (k1Day === null && s.world.state.ms.K1 !== undefined) k1Day = s.day;
    }
    expect(k1Day).not.toBeNull();
    expect(s.events.announced.includes('ms:K1')).toBe(false);
  });
});
