// 修复包 G5b（调度方批准 G5 报告的第 1 点）：研发自动化在日志里公开以后，玩家这一侧的 G_AR 改用锚点 grok.arAnchorG——
// 公开那天（events.checkWorldMilestones 登记 'ms:AR'，tick 第 1 步）的季度快照前沿 G，以后不变。公开之前照旧（先验中位、夹在那一点）；
// 旧存档研发自动化已经公开却没有这个字段时按先验中位。可选字段，存档版本不变。设计见 src/sim/research.ts 文件头【信息边界】。
// 公开之后 m_L 不低于公开之前那套的值（调度方定的下限，publicResearchLaborMultiplier 里现算），免得公开当天掉速。

import { describe, expect, it } from 'vitest';
import { G_THRESHOLD_FLOOR } from '../src/data/priors';
import { deserializeState, serializeState } from '../src/save/codec';
import { defaultPolicy } from '../src/sim/policy';
import {
  playerResearchMultiplier, publicLnLh, publicResearchLaborMultiplier, publicResearchParams,
} from '../src/sim/research';
import { cloneState, createInitialState, SCHEMA_VERSION, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { researchLaborMultiplier } from '../src/sim/world';

type J = Record<string, any>;
const json = (x: unknown): string => JSON.stringify(x);
const announced = (s: GameState): boolean => s.events.announced.includes('ms:AR');

/** 一天一天推进到研发自动化在日志里公开的那一天（默认策略）；返回公开前一天收工时（即公开那天开头）的快照前沿 G。 */
function runToAnnouncement(s: GameState, maxYear = 2040): number {
  let snapBefore = s.markets.snapshot.G;
  while (!announced(s)) {
    expect(s.grok.arAnchorG).toBeUndefined();
    expect(s.world.reading.t).toBeLessThan(maxYear);
    snapBefore = s.markets.snapshot.G;
    expect(advance(s, 1, { policy: defaultPolicy }).stoppedBy).toBe('days');
  }
  return snapBefore;
}

function roundTrip(s: GameState): GameState {
  const r = deserializeState(serializeState(s));
  if (!r.ok) throw new Error(r.error);
  return r.state;
}

/** 抽样世界线种子 1：研发自动化 2027 年 8 月前后就公开（真 G_AR 1.26），跑得快。 */
const SEED = 1;

describe('锚点：公开那天的季度快照前沿 G，以后不变', () => {
  for (const [line, seed] of [['sampled', SEED], ['reference', 3]] as const) {
    it(`${line === 'sampled' ? '抽样' : '参考'}世界线：公开当天记下，等于那天开头的快照 G；再跑一年不变（快照已经换过），研究倍数按它算`, () => {
      const s = createInitialState(seed, { worldLine: line });
      const snap = runToAnnouncement(s);
      const day = s.day;
      expect(s.grok.arAnchorG).toBe(Math.max(G_THRESHOLD_FLOOR, snap));
      const a = s.grok.arAnchorG!;
      advance(s, 364, { policy: defaultPolicy });
      expect(s.grok.arAnchorG).toBe(a);
      expect(s.markets.snapshot.G).not.toBe(snap);
      expect(s.day).toBe(day + 364);
      const p = { ...publicResearchParams(), G_AR: a };
      expect(publicResearchLaborMultiplier(s, s.grok.G)).toBe(researchLaborMultiplier(p, s.grok.G, publicLnLh(s)));
      if (line === 'reference') expect(a).not.toBe(s.world.params.G_AR);   // 参考线上锚点也是快照读数，不是这条线的 G_AR
    });
  }
});

describe('存档往返', () => {
  it('公开之前存、公开之后存：读回来接着跑，与不存档的一局逐位相同', () => {
    const s = createInitialState(SEED, { worldLine: 'sampled' });
    advance(s, 120, { policy: defaultPolicy });
    expect(announced(s)).toBe(false);
    const pre = roundTrip(s);
    expect(json(pre)).toBe(json(s));
    advance(s, 400, { policy: defaultPolicy });
    advance(pre, 400, { policy: defaultPolicy });
    expect(announced(s)).toBe(true);
    expect(s.grok.arAnchorG).toBeDefined();
    expect(json(pre)).toBe(json(s));
    const post = roundTrip(s);
    expect(post.grok.arAnchorG).toBe(s.grok.arAnchorG);
    advance(s, 300, { policy: defaultPolicy });
    advance(post, 300, { policy: defaultPolicy });
    expect(json(post)).toBe(json(s));
    expect(post.schema).toBe(SCHEMA_VERSION);
  });

  it('旧存档（研发自动化已经公开、没有 arAnchorG）：G_AR 按先验中位，以后也不补记', () => {
    const s = createInitialState(SEED, { worldLine: 'sampled' });
    runToAnnouncement(s);
    // 公开一年后再存：公开当天 G_p 还是负的，下限咬住，锚点版与中位版都等于公开之前那套；一年后 G_p > 0，锚点版更大，两者才分得开
    advance(s, 364, { policy: defaultPolicy });
    expect(s.grok.G).toBeGreaterThan(0);
    const o = JSON.parse(serializeState(s)) as J;
    delete o.state.grok.arAnchorG;
    const r = deserializeState(json(o));
    if (!r.ok) throw new Error(r.error);
    const old = r.state;
    expect(old.grok.arAnchorG).toBeUndefined();
    const med = publicResearchParams();
    const check = (x: GameState): void => {
      expect(publicResearchLaborMultiplier(x, x.grok.G)).toBe(researchLaborMultiplier(med, x.grok.G, publicLnLh(x)));
    };
    check(old);
    expect(playerResearchMultiplier(old, old.grok.G)).not.toBe(playerResearchMultiplier(s, s.grok.G));
    advance(old, 200, { policy: defaultPolicy });
    expect(old.grok.arAnchorG).toBeUndefined();
    check(old);
  });
});

/** 只用锚点、没有下限的 m_L（G5b 上一版的 publicResearchLaborMultiplier 公开之后那一支）。 */
function anchorOnly(s: GameState, G: number): number {
  return researchLaborMultiplier({ ...publicResearchParams(), G_AR: s.grok.arAnchorG! }, G, publicLnLh(s));
}

/** 同一状态当作研发自动化还没公开（去掉 'ms:AR' 和锚点）时的 m_full，即公开之前那套规则。 */
function preRuleMFull(s: GameState): number {
  const t = cloneState(s);
  t.events.announced = t.events.announced.filter((k) => k !== 'ms:AR');
  delete t.grok.arAnchorG;
  return playerResearchMultiplier(t, t.grok.G);
}

interface DayEnd { m: number; G: number; snapG: number; frontier: boolean; steps: number }
const dayEnd = (s: GameState): DayEnd => ({
  m: playerResearchMultiplier(s, s.grok.G), G: s.grok.G, snapG: s.markets.snapshot.G, frontier: s.grok.isFrontier, steps: s.world.steps,
});

/** 一天一天推进到公开那天收工；返回公开前一天收工时的 m_full 等读数。 */
function stepThroughAnnouncement(s: GameState, maxYear = 2040): DayEnd {
  let prev = dayEnd(s);
  while (!announced(s)) {
    expect(s.world.reading.t).toBeLessThan(maxYear);
    prev = dayEnd(s);
    expect(advance(s, 1, { policy: defaultPolicy }).stoppedBy).toBe('days');
  }
  return prev;
}

describe('公开当天不掉速：m_L 不低于公开之前那套的值', () => {
  // 抽样线：种子 3、14 锚点高于中位、公开前已越过中位（夹在 m_AR），只用锚点会掉到 ×0.30 / ×0.34；种子 1 公开极早（锚点 0.73 低于中位，
  // 但 G_p 为负，只用锚点也会掉）；种子 6 公开那天 G_p 自己往下走了一点（训练算力平滑），原始读数比前一天低 0.2%，中位版同样低，
  // 与公开无关（M5 I5c 起阶段二有训练下限，这一天 G_p 改成往上走，“G_p 没往下走就不低于前一天”那条对它也生效了）；种子 7 锚点低于中位、G_p 为正，下限不咬住（公开当天照常往上跳）。参考线锚点都低于中位，下限不咬住。
  const cases = [['sampled', 1], ['sampled', 3], ['sampled', 6], ['sampled', 7], ['sampled', 14],
    ['reference', 1], ['reference', 2], ['reference', 3]] as const;
  for (const [line, seed] of cases) {
    it(`${line === 'sampled' ? '抽样' : '参考'}世界线种子 ${seed}：逐日跑过公开那天，公开当天的 m_full 不低于前一天`, () => {
      const s = createInitialState(seed, { worldLine: line });
      const prev = stepThroughAnnouncement(s, 2035);
      // 公开当天：世界层不步进（lnL_h 代理不变）、快照与前沿与否没换，所以只剩公开本身和 G_p 当天的变化
      expect(s.world.steps).toBe(prev.steps);
      expect(s.markets.snapshot.G).toBe(prev.snapG);
      expect(s.grok.isFrontier).toBe(prev.frontier);
      const today = playerResearchMultiplier(s, s.grok.G);
      // 只看公开带来的跳变：G_p 按前一天的算，不低于前一天
      expect(playerResearchMultiplier(s, prev.G)).toBeGreaterThanOrEqual(prev.m);
      // 当天的读数不低于同一状态按公开之前的规则算的值；G_p 没往下走的话就不低于前一天
      expect(today).toBeGreaterThanOrEqual(preRuleMFull(s));
      if (s.grok.G >= prev.G) expect(today).toBeGreaterThanOrEqual(prev.m);
      const a = s.grok.arAnchorG!, pub = publicResearchParams();
      if (line === 'sampled' && (seed === 3 || seed === 14)) {
        // 调度方点名的情形：锚点高于中位、G_p 已越过中位，公开前夹在 m_AR；现在照旧拿那个值，只用锚点会低得多
        expect(a).toBeGreaterThan(pub.G_AR);
        expect(s.grok.G).toBeGreaterThan(pub.G_AR);
        expect(today).toBe(prev.m);
        expect(anchorOnly(s, s.grok.G)).toBeLessThan(today / 2);
      }
      if (line === 'sampled' && seed === 6) expect(s.grok.G).toBeGreaterThanOrEqual(prev.G);   // 见上：I5c 之前这一天 G_p 往下走（原始读数下降来自 G_p 自己）
      if (line === 'sampled' && seed === 7) expect(today).toBe(anchorOnly(s, s.grok.G));
    });
  }

  it('参考线（种子 1、2、3）：锚点低于中位、G_p ≥ 0，下限一直不咬住——公开当天起两年里每天两处取值都与只用锚点的上一版逐位相同', () => {
    // 玩家这一侧只在 G_p 与快照 G 两处取 m_L（playerResearchMultiplier 和它的上限；研究速度、m_eff、监督读数都经过它），
    // 这两处每天都等于上一版，所以参考线上的结果与上一版逐位相同（simulate 参考线的输出也逐位相同，见交付报告）。
    const pub = publicResearchParams();
    for (const seed of [1, 2, 3]) {
      const s = createInitialState(seed, { worldLine: 'reference' });
      stepThroughAnnouncement(s, 2035);
      expect(s.grok.arAnchorG!).toBeLessThan(pub.G_AR);
      for (let d = 0; d < 730; d++) {
        expect(s.grok.G).toBeGreaterThanOrEqual(0);
        expect(publicResearchLaborMultiplier(s, s.grok.G)).toBe(anchorOnly(s, s.grok.G));
        expect(publicResearchLaborMultiplier(s, s.markets.snapshot.G)).toBe(anchorOnly(s, s.markets.snapshot.G));
        advance(s, 1, { policy: defaultPolicy });
      }
    }
  });
});

// 公开之前照旧：开局四条抽样线与参考线逐位相同、改世界线真值研究页逐位不变，见 tests/m4-fix-g5.test.ts（G5b 没改那两条的断言）。
