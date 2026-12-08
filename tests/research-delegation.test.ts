// 玩家研究实际用到的放大倍数（research.effectiveResearchMultiplier）：委托“自动研究”与限速只在越过研发自动化以后起作用，
// Grok 自己的研究和科技树用同一个数；监管减速也作用到 Grok 自己的研究；审计费只有一份。
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AUTORESEARCH_SHARE_BY_AUTONOMY, DAYS_PER_YEAR, GROK_RESEARCH_USD_PER_YEAR_START } from '../src/data/balance';
import { AMDAHL_AT_AR, LN10 } from '../src/data/priors';
import { TECH_NODES, type TechFlag } from '../src/data/tech';
import { applyAction, type Action } from '../src/sim/actions';
import { regulatorySlowdownFactor } from '../src/sim/events';
import { autoResearchSlots, domainSlotsAt, oversightUsage, pastResearchAutomation, researchAmplification } from '../src/sim/oversight';
import { answerDefaultsPolicy, defaultPolicy, type Policy } from '../src/sim/policy';
import {
  autoResearchMultiplier, effectiveResearchMultiplier, grokGFromInputs, playerResearchMultiplier, publicResearchParams, stepResearch,
} from '../src/sim/research';
import { previewDelegation, previewResearchThrottle, selectOversight, selectResearchThrottle } from '../src/sim/selectors';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { recomputeTechEffects, techResearchSpeed } from '../src/sim/tech';
import { advance } from '../src/sim/tick';
import { researchRateLn } from '../src/sim/world';

function started(seed = 3): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

function unlock(s: GameState, ...flags: TechFlag[]): void {
  for (const f of flags) {
    const n = TECH_NODES.find((x) => x.unlocks.includes(f));
    if (n && !s.tech.done.includes(n.id)) s.tech.done.push(n.id);
  }
  recomputeTechEffects(s);
  for (const f of flags) s.tech.flags[f] = true;
}

function setAutoResearch(s: GameState, autonomy: 0 | 1 | 2 | 3, throttle: number): void {
  const a: Action = { type: 'setDelegation', domain: 'autoResearch', autonomy };
  expect(applyAction(s, a).ok).toBe(true);
  expect(applyAction(s, { type: 'setResearchThrottle', throttle }).ok).toBe(true);
}

/**
 * 把玩家的 Grok 推到研发自动化之后 dG 个量级：研发自动化在日志里公开，季度快照的前沿与玩家同高（上限放开，玩家的倍数只由自己的
 * 能力决定）。G5 起玩家这一侧只读公开量（公开参数的 G_AR、events.announced、markets.snapshot），不再改 world.reading。
 */
function pushPastAR(s: GameState, dG: number): number {
  if (!s.events.announced.includes('ms:AR')) s.events.announced.push('ms:AR');
  s.grok.G = publicResearchParams().G_AR + dG;
  s.markets.snapshot.G = s.grok.G;
  const m = playerResearchMultiplier(s, s.grok.G);
  expect(m).toBeGreaterThan(AMDAHL_AT_AR);
  return m;
}

const LEVELS = [0, 1, 2, 3] as const;
const THROTTLES = [0, 0.1, 0.45, 1];

describe('effectiveResearchMultiplier：研发自动化之前', () => {
  it('与 playerResearchMultiplier 逐位相同，委托与否、限速多少都一样（一路推进三年，每季度检查）', () => {
    const s = started();
    unlock(s, 'dispatcher', 'autoResearch');
    for (let q = 0; q < 12; q++) {
      advance(s, 91, { policy: answerDefaultsPolicy });
      const m = playerResearchMultiplier(s, s.grok.G);
      expect(m).toBeLessThanOrEqual(AMDAHL_AT_AR);
      const o = s.oversight;
      const keep = { d: { ...o.delegations.autoResearch }, th: o.researchThrottle };
      for (const a of LEVELS) {
        for (const th of THROTTLES) {
          o.delegations.autoResearch.autonomy = a;
          o.researchThrottle = th;
          expect(effectiveResearchMultiplier(s)).toBe(m);
        }
      }
      o.delegations.autoResearch = keep.d;
      o.researchThrottle = keep.th;
    }
  });

  it('纯函数 autoResearchMultiplier：m_full ≤ m_AR 时原样返回（不做浮点运算）', () => {
    for (const m of [1, 1.5, 4, 84.6, 332.999, AMDAHL_AT_AR]) {
      for (const a of LEVELS) for (const th of THROTTLES) expect(autoResearchMultiplier(m, a, th)).toBe(m);
    }
  });

  it('没委托时限速不改任何东西：同一局限速 0.1 与 1 推进两年，除了限速本身逐位相同', () => {
    const run = (th: number): GameState => {
      const s = createInitialState(7, { worldLine: 'reference' });
      s.oversight.researchThrottle = th;
      advance(s, 2 * DAYS_PER_YEAR, { policy: defaultPolicy });
      return s;
    };
    const a = run(1), b = run(0.1);
    expect(b.oversight.researchThrottle).toBe(0.1);
    b.oversight.researchThrottle = 1;
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });
});

describe('effectiveResearchMultiplier：越过研发自动化以后', () => {
  it('没委托只拿到 m_AR；完全自主、不限速拿到全部 m_full；中间按“份额 × 限速”在数量级上插值', () => {
    const s = started();
    unlock(s, 'dispatcher', 'autoResearch');
    const m = pushPastAR(s, 1);
    for (const th of THROTTLES) {
      setAutoResearch(s, 0, th);
      expect(effectiveResearchMultiplier(s)).toBe(AMDAHL_AT_AR);
    }
    setAutoResearch(s, 3, 1);
    expect(effectiveResearchMultiplier(s)).toBe(m);
    setAutoResearch(s, 3, 0);
    expect(effectiveResearchMultiplier(s)).toBe(AMDAHL_AT_AR);
    for (const a of [1, 2, 3] as const) {
      for (const th of [0.1, 0.45, 1]) {
        setAutoResearch(s, a, th);
        const e = AUTORESEARCH_SHARE_BY_AUTONOMY[a] * th;
        expect(effectiveResearchMultiplier(s)).toBeCloseTo(AMDAHL_AT_AR * Math.pow(m / AMDAHL_AT_AR, e), 6);
      }
    }
    // 档位越高、限速越松，拿得越多
    const at = (a: 0 | 1 | 2 | 3, th: number): number => { setAutoResearch(s, a, th); return effectiveResearchMultiplier(s); };
    expect(at(1, 1)).toBeLessThan(at(2, 1));
    expect(at(2, 1)).toBeLessThan(at(3, 1));
    expect(at(3, 0.1)).toBeLessThan(at(3, 0.45));
    expect(at(3, 0.45)).toBeLessThan(at(3, 1));
    expect(at(1, 1)).toBeGreaterThan(AMDAHL_AT_AR);
  });

  it('科技树的研究速度用同一个倍数：techResearchSpeed 之比等于放大倍数之比', () => {
    const s = started();
    unlock(s, 'dispatcher', 'autoResearch');
    const m = pushPastAR(s, 1);
    const L = 2e4;
    setAutoResearch(s, 0, 1);
    const none = techResearchSpeed(s, L);
    setAutoResearch(s, 3, 1);
    expect(techResearchSpeed(s, L) / none).toBeCloseTo(m / AMDAHL_AT_AR, 6);
    setAutoResearch(s, 2, 0.5);
    expect(techResearchSpeed(s, L) / none).toBeCloseTo(effectiveResearchMultiplier(s) / AMDAHL_AT_AR, 9);
  });
});

// v1.4：参考线研发自动化在 2033 年初公开（v1.3.1 是 2030 年初，审查时推进 1092 天正好越过）。改成按周推进到世界层越过研发自动化为止，
// 复现的是同一个情形：世界层刚越过、玩家自己的 Grok 还没到。
describe('审查的复现：参考世界线、种子 7、推进到世界层越过研发自动化（v1.3.1 下是第 1092 天）', () => {
  const base = (() => {
    const s = createInitialState(7, { worldLine: 'reference' });
    advance(s, 1092, { policy: defaultPolicy });
    while (!pastResearchAutomation(s) && s.day < 12 * DAYS_PER_YEAR) advance(s, 7, { policy: defaultPolicy });
    return s;
  })();
  const keepDecisions: Policy = answerDefaultsPolicy;

  it('世界层刚越过研发自动化，玩家自己的 Grok 还没到——限速 0.1 与 1 的 G、lnSp 逐位相同（这时本来就没有自动研究的提速可收）', () => {
    expect(base.world.state.ms.AR).toBeDefined();
    expect(pastResearchAutomation(base)).toBe(true);
    expect(researchAmplification(base)).toBeLessThan(AMDAHL_AT_AR);
    const s = cloneState(base);
    unlock(s, 'dispatcher', 'autoResearch');
    setAutoResearch(s, 3, 1);
    const a = cloneState(s), b = cloneState(s);
    b.oversight.researchThrottle = 0.1;
    advance(a, 28, { policy: keepDecisions });
    advance(b, 28, { policy: keepDecisions });
    expect(b.grok.G).toBe(a.grok.G);
    expect(b.grok.lnSp).toBe(a.grok.lnSp);
  });

  it('把玩家的 Grok 推过研发自动化：委托自动研究时限速 0.1 的 G、lnSp 明显落后于限速 1；没委托时两者逐位相同，并且慢于委托', () => {
    const s = cloneState(base);
    unlock(s, 'dispatcher', 'autoResearch');
    // 软件效率加到 G = G_AR + 0.5（软件效率是状态，之后每天的 G 都从它算；研发自动化已在日志里公开、快照里的前沿也已越过，
    // 不再卡住玩家的倍数；G_AR 取公开参数，参考线上就是这条线的）
    s.grok.lnSp += (publicResearchParams().G_AR + 0.5 - s.grok.G) * LN10;
    s.grok.G = grokGFromInputs(s.grok, s.grok.trainFlopsSmooth);
    // v1.4：公开当天季度快照的前沿就是锚点（v1.3.1 那时锚点低于快照），玩家的倍数正好夹在 m_AR；快照往前走以后才越过，
    // 下面推进 28 天的几局都要求越过
    expect(researchAmplification(s)).toBeGreaterThanOrEqual(AMDAHL_AT_AR);
    const run = (autonomy: 0 | 3, th: number): GameState => {
      const t = cloneState(s);
      setAutoResearch(t, autonomy, th);
      advance(t, 28, { policy: keepDecisions });
      expect(researchAmplification(t)).toBeGreaterThan(AMDAHL_AT_AR);
      return t;
    };
    const fast = run(3, 1), slow = run(3, 0.1), off1 = run(0, 1), off01 = run(0, 0.1);
    expect(fast.grok.lnSp).toBeGreaterThan(slow.grok.lnSp);
    expect(fast.grok.G).toBeGreaterThan(slow.grok.G);
    expect(fast.grok.lnQp - s.grok.lnQp).toBeGreaterThan(1.2 * (slow.grok.lnQp - s.grok.lnQp));
    expect(off01.grok.G).toBe(off1.grok.G);
    expect(off01.grok.lnSp).toBe(off1.grok.lnSp);
    expect(slow.grok.lnSp).toBeGreaterThan(off1.grok.lnSp);
    // 限速只按比例收回：限速 0.1 时占格也只有一成
    expect(slow.oversight.usedSlots).toBeLessThan(fast.oversight.usedSlots * 0.2);
  });
});

describe('监管减速作用到 Grok 自己的研究', () => {
  const pre = (() => {
    const s = createInitialState(3, { worldLine: 'reference' });
    advance(s, 400, { policy: answerDefaultsPolicy });
    return s;
  })();

  it('不在减速期：与不含监管项的式子逐位相同', () => {
    expect(regulatorySlowdownFactor(pre)).toBe(1);
    const a = cloneState(pre);
    stepResearch(a);
    const g0 = pre.grok, g1 = a.grok, p = publicResearchParams();   // G5：Grok 自己的研究用公开参数
    expect(g1.researchFundedPerYear).toBeGreaterThan(0);
    const dt = 1 / DAYS_PER_YEAR;
    const lnL = Math.log(g1.researchFundedPerYear / GROK_RESEARCH_USD_PER_YEAR_START) + Math.log(effectiveResearchMultiplier(pre));
    const lnX = Math.log(g1.trainFlopsSmooth / g1.Cp0Flops);
    const lnR = researchRateLn(p, lnL, lnX);   // 先验 v1.3：与世界层同一个函数（CES，公开参数的 σ_R）
    expect(g1.lnQp).toBe(g0.lnQp + Math.log1p(Math.exp(lnR - g0.lnQp) * dt));
  });

  it('减速期内研究增量按减速倍数缩，软件效率涨得更慢；科技树的速度同样乘这个倍数', () => {
    const a = cloneState(pre), b = cloneState(pre);
    b.world.state.govUntil = b.world.reading.t + 1;
    const f = regulatorySlowdownFactor(b);
    expect(f).toBeLessThan(1);
    expect(f).toBeGreaterThan(0);
    const L = 2e4;
    expect(techResearchSpeed(b, L) / techResearchSpeed(a, L)).toBeCloseTo(f, 12);
    stepResearch(a);
    stepResearch(b);
    const ra = Math.expm1(a.grok.lnQp - pre.grok.lnQp), rb = Math.expm1(b.grok.lnQp - pre.grok.lnQp); // = R / Q · dt
    expect(rb / ra).toBeCloseTo(f, 9);
    expect(b.grok.lnSp).toBeLessThan(a.grok.lnSp);
    expect(b.grok.G).toBeLessThan(a.grok.G);
  });
});

describe('监督面板的选择器跟上新机制', () => {
  it('“算力分配”阶段一锁着并写明要到阶段二（解锁调度员以后也锁着），其余开放的域解锁后不锁；阶段二起解锁后也不锁', () => {
    const s = started();
    const closed = (x: GameState) => selectOversight(x).domains.find((d) => d.domain === 'computeAlloc')!;
    expect(closed(s).lockedReason).toContain('要到阶段二');
    unlock(s, 'dispatcher', 'autoResearch');
    expect(closed(s).lockedReason).toContain('要到阶段二');
    // “深空作业”（M5 地基）要到阶段四
    for (const d of selectOversight(s).domains) if (d.domain !== 'computeAlloc' && d.domain !== 'deepSpace') expect(d.lockedReason, d.domain).toBeNull();
    // 阶段二：开放；没研究出调度员时锁的原因换成“先研究调度员”
    const p2 = started();
    p2.phase.current = 2;
    p2.phase.enteredDay[2] = p2.day;
    expect(closed(p2).lockedReason).toContain('调度员');
    unlock(p2, 'dispatcher', 'autoResearch');
    for (const d of selectOversight(p2).domains) if (d.domain !== 'deepSpace') expect(d.lockedReason, d.domain).toBeNull();
  });

  it('自动研究：各档占格、预览与模拟层同一个函数；研究效果之前都是 1，越过以后档位越高越快，其余域没有研究效果', () => {
    const s = started();
    unlock(s, 'dispatcher', 'autoResearch');
    s.oversight.researchThrottle = 0.5;
    let v = selectOversight(s).domains.find((d) => d.domain === 'autoResearch')!;
    expect(v.research).not.toBeNull();
    expect(v.research!.pastResearchAutomation).toBe(false);
    expect(v.research!.boostByAutonomy).toEqual([1, 1, 1, 1]);
    expect(v.research!.shareByAutonomy).toEqual([...AUTORESEARCH_SHARE_BY_AUTONOMY]);
    for (const d of selectOversight(s).domains) if (d.domain !== 'autoResearch') expect(d.research).toBeNull();

    const m = pushPastAR(s, 1);   // 含研发自动化在日志里公开
    v = selectOversight(s).domains.find((d) => d.domain === 'autoResearch')!;
    expect(v.research!.pastResearchAutomation).toBe(true);
    for (const a of LEVELS) {
      expect(v.slotsByAutonomy[a]).toBe(domainSlotsAt(s, 'autoResearch', a));
      expect(v.slotsByAutonomy[a]).toBe(a === 0 ? 0 : autoResearchSlots(s, a));
      const pv = previewDelegation(s, 'autoResearch', a);
      expect(pv.domainSlotsAfter).toBe(v.slotsByAutonomy[a]);
      expect(pv.usedAfter).toBeCloseTo(oversightUsage(s) + v.slotsByAutonomy[a], 12);
      expect(v.research!.boostByAutonomy[a]).toBeCloseTo(autoResearchMultiplier(m, a, 0.5) / AMDAHL_AT_AR, 9);
    }
    const b = v.research!.boostByAutonomy;
    expect(b[0]).toBe(1);
    expect(b[1]).toBeGreaterThan(1);
    expect(b[2]).toBeGreaterThan(b[1]);
    expect(b[3]).toBeGreaterThan(b[2]);
    // 委托之后预览与实际占用一致
    const pv = previewDelegation(s, 'autoResearch', 2);
    expect(applyAction(s, { type: 'setDelegation', domain: 'autoResearch', autonomy: 2 }).ok).toBe(true);
    expect(selectOversight(s).used).toBeCloseTo(pv.usedAfter, 12);
  });

  it('限速视图带上“是否越过研发自动化”；限速预览：没委托时速度不随限速变，委托且越过以后限速越紧越慢', () => {
    const s = started();
    unlock(s, 'dispatcher', 'autoResearch');
    expect(selectResearchThrottle(s).pastResearchAutomation).toBe(false);
    expect(previewResearchThrottle(s, 0.2).speedPerYear).toBe(previewResearchThrottle(s, 1).speedPerYear);
    pushPastAR(s, 1);   // 含研发自动化在日志里公开
    expect(selectResearchThrottle(s).pastResearchAutomation).toBe(true);
    expect(previewResearchThrottle(s, 0.2).speedPerYear).toBe(previewResearchThrottle(s, 1).speedPerYear);   // 没委托
    setAutoResearch(s, 3, 1);
    const tight = previewResearchThrottle(s, 0.2), loose = previewResearchThrottle(s, 1);
    expect(tight.speedPerYear).toBeLessThan(loose.speedPerYear);
    expect(tight.autoResearchSlots).toBeLessThan(loose.autoResearchSlots);
  });
});

describe('审计费只有一份', () => {
  it('auditCostUsd 只在 oversight.ts 里定义（policy.ts 从那里导入）', () => {
    const dir = new URL('../src/sim/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    const defs = files.filter((f) => /function\s+auditCostUsd\b/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(defs).toEqual(['oversight.ts']);
    expect(readFileSync(new URL('policy.ts', dir), 'utf8')).toMatch(/import\s*\{[^}]*\bauditCostUsd\b[^}]*\}\s*from\s*'\.\/oversight'/);
  });
});
