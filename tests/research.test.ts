import { describe, expect, it } from 'vitest';
import { DAYS_PER_YEAR, GROK_EXTRA_TRAIN_DAYS, GROK_GAP_SOFTWARE_SHARE, GROK_RESEARCH_USD_PER_YEAR_START } from '../src/data/balance';
import { START } from '../src/data/start2027';
import { createInitialState, toReading, type GameState } from '../src/sim/state';
import { observeWorld, stepWorldInPlace } from '../src/sim/world';
import { isWorldStepDay } from '../src/sim/calendar';
import {
  computeGapOOM, frontierOwnG, gapOOM, grokGFromInputs, makeModelReleaseDecision, releasedBehindOOM, resolveResearchDecision,
  softwareGapOOM, startGapParts, stepResearch,
} from '../src/sim/research';
import type { Decision } from '../src/sim/events';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { findJsonHazard } from '../src/sim/invariants';
import { LN10 } from '../src/data/priors';
import { playerResearchMultiplier, publicResearchLaborMultiplier, publicResearchParams } from '../src/sim/research';
import { snapshotFromReading } from '../src/sim/markets';

const SEED = 99;
const fresh = (): GameState => createInitialState(SEED, { worldLine: 'reference' });

/**
 * 只推进 research 和世界层（训练算力保持开局值）。M4-M：面向玩家的前沿读数（差距、拆分、反超）读季度市场快照；这里只看研究的
 * 动力学，让快照每天跟着真值走（不带冲击、不按季度），下面的断言照旧拿世界层的真值比。
 */
function runResearch(s: GameState, days: number): void {
  for (let i = 0; i < days; i++) {
    stepResearch(s);
    if (isWorldStepDay(s.day)) {
      const prevG = s.world.reading.G;
      stepWorldInPlace(s.world.state, s.world.params);
      s.world.steps++;
      s.world.reading = toReading(observeWorld(s.world.state, s.world.params), prevG);
    }
    s.day++;
    s.markets.snapshot = snapshotFromReading(s.world.reading, s.day);
  }
}

const asDecision = (s: GameState): Decision => ({ ...makeModelReleaseDecision(s), id: 'dx', openedDay: s.day });

describe('开局', () => {
  it('落后前沿 grokGapToFrontier 个量级，按 GROK_GAP_SOFTWARE_SHARE 拆成软件与算力两部分', () => {
    const s = fresh();
    const gap = START.spacex.grokGapToFrontier.value;
    expect(gapOOM(s)).toBeCloseTo(-gap, 12);
    expect(softwareGapOOM(s)).toBeCloseTo(-gap * GROK_GAP_SOFTWARE_SHARE, 12);
    expect(computeGapOOM(s)).toBeCloseTo(-gap * (1 - GROK_GAP_SOFTWARE_SHARE), 12);
    expect(s.grok.Cp0Flops).toBeGreaterThan(0);
    expect(s.grok.Grel).toBe(s.grok.G);
    expect(s.grok.researchUsdPerYear).toBe(GROK_RESEARCH_USD_PER_YEAR_START);
  });
});

describe('差距的动态', () => {
  it('不投研究、训练算力不变：差距随前沿进步拉大，软件部分被扩散追回一部分', () => {
    const s = fresh();
    s.grok.researchUsdPerYear = 0;
    const sw0 = softwareGapOOM(s);
    runResearch(s, 2 * DAYS_PER_YEAR);
    const front = s.world.reading;
    expect(front.softwareOOM).toBeGreaterThan(0.3);
    // 总差距拉大
    expect(s.grok.G - frontierOwnG(s)).toBeLessThan(-START.spacex.grokGapToFrontier.value);
    // 算力部分：训练算力不变，差距正好多出前沿的硬件进步
    expect(computeGapOOM(s)).toBeCloseTo(-startGapParts().compute - front.hardwareOOM, 9);
    // 软件部分：拉大的幅度小于前沿的软件进步（扩散追回了一部分），而且确实追回了不少
    const widened = sw0 - softwareGapOOM(s);
    expect(widened).toBeLessThan(front.softwareOOM);
    expect(widened).toBeLessThan(front.softwareOOM * 0.7);
    expect(s.grok.lnQp).toBe(0);
    // 分解加起来等于总差距
    expect(computeGapOOM(s) + softwareGapOOM(s)).toBeCloseTo(s.grok.G - frontierOwnG(s), 9);
  });

  it('投研究比不投追得快', () => {
    const a = fresh(), b = fresh();
    b.grok.researchUsdPerYear = 0;
    runResearch(a, DAYS_PER_YEAR);
    runResearch(b, DAYS_PER_YEAR);
    expect(a.grok.lnQp).toBeGreaterThan(0);
    expect(softwareGapOOM(a)).toBeGreaterThan(softwareGapOOM(b));
    expect(a.finance.books.year.research).toBeGreaterThan(0);
  });

  it('训练算力翻十倍，算力项正好多 1 个量级', () => {
    const s = fresh();
    const g = s.grok;
    expect(grokGFromInputs(g, 10 * g.Cp0Flops) - grokGFromInputs(g, g.Cp0Flops)).toBeCloseTo(1, 12);
    // 平滑后的训练算力也翻十倍时，差距的算力部分正好缩小 1 个量级
    const c0 = computeGapOOM(s);
    g.trainFlopsSmooth = 10 * g.Cp0Flops;
    expect(computeGapOOM(s) - c0).toBeCloseTo(1, 12);
  });

  it('训练算力与前沿同比例增长时，算力部分的差距不变', () => {
    const s = fresh();
    const c0 = computeGapOOM(s);
    runResearch(s, DAYS_PER_YEAR);
    s.grok.trainFlopsSmooth = s.grok.Cp0Flops * Math.pow(10, s.world.reading.hardwareOOM);
    expect(computeGapOOM(s)).toBeCloseTo(c0, 12);
  });

  it('反超：训练中的能力超过前沿时 isFrontier、overtakeDay、日志', () => {
    const s = fresh();
    s.compute.metrics.trainFlops = s.grok.Cp0Flops * 1e3;
    s.grok.trainFlopsSmooth = s.grok.Cp0Flops * 1e3;
    stepResearch(s);
    expect(s.grok.isFrontier).toBe(true);
    expect(s.grok.overtakeDay).toBe(s.day);
    expect(s.events.log.some((e) => e.kind === 'grok' && e.text.includes('超过前沿'))).toBe(true);
  });
});

describe('模型发布', () => {
  it('现在发布：已发布能力 = 训练中能力，服务落后量级随之变化', () => {
    const s = fresh();
    s.grok.trainFlopsSmooth = s.grok.Cp0Flops * 3;
    s.compute.metrics.trainFlops = s.grok.Cp0Flops * 3;
    stepResearch(s);
    const d = asDecision(s);
    expect(d.options.map((o) => o.id)).toEqual(['release', 'trainMore']);
    expect(d.defaultOptionId).toBe('release');
    const before = releasedBehindOOM(s);
    expect(resolveResearchDecision(s, d, 'release').ok).toBe(true);
    expect(s.grok.Grel).toBe(s.grok.G);
    expect(releasedBehindOOM(s)).toBeLessThan(before);
  });

  it('再训一轮：期间按旧版本定价，到期自动发布并带上额外的软件效率', () => {
    const s = fresh();
    const grel0 = s.grok.Grel;
    resolveResearchDecision(s, asDecision(s), 'trainMore');
    expect(s.grok.releaseDueDay).toBe(s.day + GROK_EXTRA_TRAIN_DAYS);
    const bonus = s.grok.releaseBonusOOM;
    runResearch(s, GROK_EXTRA_TRAIN_DAYS); // 第 0 … 55 天
    expect(s.grok.Grel).toBe(grel0);
    const lnSpBefore = s.grok.lnSp;
    runResearch(s, 1);
    expect(s.grok.releaseDueDay).toBeNull();
    expect(s.grok.Grel).toBe(s.grok.G);
    expect(s.grok.lnSp - lnSpBefore).toBeGreaterThanOrEqual(bonus * Math.LN10 - 1e-9);
  });
});

describe('确定性', () => {
  it('同种子两次逐位相同', () => {
    const run = (): string => {
      const s = fresh();
      resolveResearchDecision(s, asDecision(s), 'trainMore');
      runResearch(s, 500);
      return JSON.stringify([s.grok, s.rng, s.finance.pools]);
    };
    expect(run()).toBe(run());
  });
});

describe('快起飞世界线上的数值稳定（回归）', () => {
  // 种子 20270101 的抽样世界线起飞很快（r ≈ 4.8，一年内前沿越过 G_AR）。早先玩家的研究用显式欧拉积分，
  // 一步就把 lnQp 加了几万，G 冲到十几万个量级，再把世界层带成 NaN。
  it('玩家 Grok 和世界层保持有限；软件效率不超过上限；日志里没有 NaN', () => {
    const s = createInitialState(20270101);
    const r = advance(s, 3 * DAYS_PER_YEAR, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    expect(r.stoppedBy).toBe('days');
    expect(findJsonHazard(s)).toBeNull();
    const g = s.grok;
    expect(Number.isFinite(g.G) && Number.isFinite(g.lnQp) && Number.isFinite(g.lnSp)).toBe(true);
    // 软件效率的绝对值（相对世界层起点）不超过 Smax 个量级；G 是量级数，不会离谱。
    expect(g.G).toBeLessThan(60);
    expect(s.world.reading.softwareOOM).toBeLessThanOrEqual(s.world.params.Smax + 1e-9);
    expect(s.world.state.lnQ / LN10).toBeLessThan(200);
    expect(s.events.log.some((e) => e.text.includes('NaN') || e.text.includes('Infinity'))).toBe(false);
  });
  it('AI 对玩家研究的助力不超过前沿当前的 m_L（G5：公开模型在季度快照的前沿能力上的值），也不低于 1', () => {
    const s = createInitialState(20270101);
    advance(s, DAYS_PER_YEAR, { policy: defaultPolicy });
    expect(s.grok.isFrontier).toBe(false);
    const p = publicResearchParams();
    const frontier = publicResearchLaborMultiplier(s, s.markets.snapshot.G);
    for (const G of [0, s.grok.G, p.G_AR, p.G_AR + 5, 1e3]) {
      const m = playerResearchMultiplier(s, G);
      expect(m).toBeGreaterThanOrEqual(1);
      expect(m).toBeLessThanOrEqual(frontier);
    }
  });
});
