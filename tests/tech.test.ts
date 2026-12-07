// M3 实现包 C：科技树。节点表的约束、研究速度公式、队列推进、效果生效、确定性、阶段三以后的锁定。

import { describe, expect, it } from 'vitest';
import { createInitialState, cloneState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import { answerDefaultsPolicy } from '../src/sim/policy';
import { padTurnaroundDays } from '../src/sim/launch';
import { researchLaborFromSpend, techEffect, techNode, techResearchSpeed, techBonus, techUnlocked, recomputeTechEffects } from '../src/sim/tech';
import { TECH_BRANCHES, TECH_NODES, type TechNodeDef } from '../src/data/tech';
import { GROK_RESEARCH_USD_PER_YEAR_START, TECH_QUEUE_MAX } from '../src/data/balance';
import { START } from '../src/data/start2027';
import { playerResearchMultiplier, publicResearchParams } from '../src/sim/research';
import { researchCesIndexLn, researchCesRho } from '../src/sim/world';

function started(seed = 3): GameState {
  const s = createInitialState(seed);
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}
const run = (s: GameState, days: number): void => { advance(s, days, { policy: answerDefaultsPolicy }); };
const node = (id: string): TechNodeDef => techNode(id)!;

describe('节点表', () => {
  it('每个分支 6–10 个节点（可重复的工程迭代节点不算），id 唯一，前置存在且不成环', () => {
    const ids = new Set(TECH_NODES.map((n) => n.id));
    expect(ids.size).toBe(TECH_NODES.length);
    for (const b of TECH_BRANCHES) {
      // M5 地基：设计第 20 节在 terafab 加了 microFab、hotChips，连同 G8 的“芯片能效迭代”是 11 个；PLAN 的 6–10 个指树上的节点，
      // 可重复的迭代节点（M4 G、G8）另算（报调度方：PLAN「科技树与研究」的说法要不要写明）
      const c = TECH_NODES.filter((n) => n.branch === b && !n.repeatable).length;
      expect(c, b).toBeGreaterThanOrEqual(6);
      expect(c, b).toBeLessThanOrEqual(10);
    }
    const state = new Map<string, number>();   // 1 = 访问中，2 = 完成
    const visit = (id: string): void => {
      const st = state.get(id);
      if (st === 2) return;
      expect(st, `环：${id}`).toBeUndefined();
      state.set(id, 1);
      for (const p of node(id).prereqs) { expect(ids.has(p), `${id} 的前置 ${p}`).toBe(true); visit(p); }
      state.set(id, 2);
    };
    for (const id of ids) visit(id);
  });

  it('前置不晚于自己的阶段；D 级只在阶段四以后；一律不锁定；研究承载的节点有正工作量', () => {
    for (const n of TECH_NODES) {
      for (const p of n.prereqs) expect(node(p).phase, `${n.id} ← ${p}`).toBeLessThanOrEqual(n.phase);
      if (n.evidence === 'D') expect(n.phase, n.id).toBeGreaterThanOrEqual(4);
      expect(n.locked, n.id).toBe(false);   // M5 I5a（W-1）：阶段四至六解锁（M4-G 解锁阶段三；原为 phase >= 3 锁定）
      if (n.carrier.kind === 'research') expect(n.workPersonYears, n.id).toBeGreaterThan(0);
      else expect(n.workPersonYears).toBe(0);
    }
  });

  it('效果倍数都是有限正数，“越小越好”的锚点节点方向正确', () => {
    for (const n of TECH_NODES) for (const e of n.effects) {
      if (e.mul !== undefined) expect(e.mul > 0 && Number.isFinite(e.mul), n.id).toBe(true);
    }
    expect(node('heatPipePanel').effects[0].mul).toBeCloseTo(3.5 / 5, 9);
    expect(node('pvManufacturing').effects[0].mul).toBeCloseTo(1 - 0.26, 9);
    expect(node('catchRefurb').effects[0].mul).toBeCloseTo(0.79, 9);
    expect(node('rosaFlex').effects[0].mul).toBeGreaterThan(1);
  });
});

describe('研究速度', () => {
  it('研发人力 = 研究线的钱 ÷ 人均成本；起点约 3,300 人年/年', () => {
    expect(researchLaborFromSpend(GROK_RESEARCH_USD_PER_YEAR_START)).toBeCloseTo(GROK_RESEARCH_USD_PER_YEAR_START / START.engineering.researcherCostPerYear.value, 9);
  });

  it('速度 = L0 · e^{CES(ln(L/L0), ln X)} · m：与世界层同一个 CES 合成（先验 v1.3；σ_R = 1 时就是 L0 (L/L0)^αL X^αX m）', () => {
    const s = started();
    run(s, 10);
    const L0 = GROK_RESEARCH_USD_PER_YEAR_START / START.engineering.researcherCostPerYear.value;
    const p = publicResearchParams();   // G5（R-33）：α_L、α_X、σ_R 取公开参数，不是这条世界线的
    const m = playerResearchMultiplier(s, s.grok.G);
    const x = s.grok.trainFlopsSmooth / s.grok.Cp0Flops;
    const rho = researchCesRho(p);
    expect(p.sigR).toBe(0.8);
    expect(rho).toBeCloseTo(-0.25, 12);
    const idx = (lnL: number): number => researchCesIndexLn(p, rho, lnL, Math.log(x));
    expect(techResearchSpeed(s, L0)).toBeCloseTo(L0 * Math.exp(idx(0)) * m, 6);
    expect(techResearchSpeed(s, 2 * L0) / techResearchSpeed(s, L0)).toBeCloseTo(Math.exp(idx(Math.LN2) - idx(0)), 9);
    // σ_R < 1：只加人力时速度封顶在实验算力决定的值上（研发人力再多也被算力卡住）
    const sumA = p.aL + p.aX;
    const cap = L0 * Math.exp((sumA / rho) * Math.log((p.aX / sumA) * Math.pow(x, rho))) * m;
    expect(techResearchSpeed(s, 1e40 * L0)).toBeLessThan(cap);
    expect(techResearchSpeed(s, 1e40 * L0) / cap).toBeCloseTo(1, 6);
    expect(techResearchSpeed(s, 0)).toBe(0);
  });
});

describe('队列与效果', () => {
  it('没有队列：什么都不推进，效果全是中性值', () => {
    const s = started();
    run(s, 200);
    expect(s.tech.done).toEqual([]);
    expect(s.tech.progress).toEqual({});
    expect(s.tech.speedPerYear).toBeGreaterThan(0);
    expect(techEffect(s, 'padTurnaround')).toBe(1);
  });

  it('前置没完成的节点不推进；队列按顺序投入；完成后记日志、效果生效', () => {
    const s = started();
    // thinFilmArray 的前置 rosaFlex 没做：排在前面也不会被研究
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['thinFilmArray', 'rosaFlex'] }).ok).toBe(true);
    run(s, 20);
    expect(s.tech.progress.thinFilmArray).toBeUndefined();
    expect(s.tech.progress.rosaFlex).toBeGreaterThan(0);
    const before = techEffect(s, 'satPanelWPerKg');
    expect(before).toBe(1);
    for (let i = 0; i < 40 && !s.tech.done.includes('rosaFlex'); i++) run(s, 90);
    expect(s.tech.done).toContain('rosaFlex');
    expect(techEffect(s, 'satPanelWPerKg')).toBeCloseTo(node('rosaFlex').effects[0].mul!, 12);
    expect(s.events.log.some((e) => e.kind === 'tech' && e.text.includes('柔性卷展太阳翼'))).toBe(true);
    expect(s.tech.queue).not.toContain('rosaFlex');
  });

  it('效果读取点：padRapid 需要前置的飞船复飞项目，完成后周转缩短；加成与标志也生效', () => {
    const s = started();
    const base = padTurnaroundDays(s);
    s.tech.done.push('shipReflight'); s.tech.doneDay.shipReflight = s.day;
    s.tech.done.push('padRapid'); s.tech.doneDay.padRapid = s.day;
    s.tech.done.push('evals'); s.tech.done.push('grokDispatcher');
    recomputeTechEffects(s);
    expect(padTurnaroundDays(s)).toBeCloseTo(base * node('padRapid').effects[0].mul!, 9);
    expect(techBonus(s, 'oversightSlots')).toBe(1);
    expect(techUnlocked(s, 'dispatcher')).toBe(true);
    expect(techUnlocked(s, 'autoResearch')).toBe(false);
  });

  it('由项目承载的节点：项目完工时完成', () => {
    const s = started();
    const p = s.projects.list.find((x) => x.template === 'starshipReflight')!;
    p.status = 'done'; p.doneDay = s.day;
    run(s, 1);
    expect(s.tech.done).toContain('shipReflight');
  });

  it('阶段三以后的节点不能排进队列；队列有上限', () => {
    const s = started();
    for (const n of TECH_NODES.filter((x) => x.phase >= 3 && x.carrier.kind === 'research')) {
      expect(applyAction(s, { type: 'setResearchQueue', queue: [n.id] }), n.id).toMatchObject({ ok: false, code: 'blocked' });
    }
    const many = TECH_NODES.filter((x) => !x.locked && x.carrier.kind === 'research').slice(0, TECH_QUEUE_MAX + 1).map((x) => x.id);
    expect(applyAction(s, { type: 'setResearchQueue', queue: many }).ok).toBe(false);
  });

  // M4-G：下一阶段的节点可以预研（原为“phase 2 在阶段一不被研究，进度为 0”）；效果到所属阶段才生效，见 m4-tech.test.ts
  it('下一阶段的节点（phase 2）在阶段一可以预研：进度累积，效果不生效', () => {
    const s = started();
    applyAction(s, { type: 'setResearchQueue', queue: ['autoResearch'] });
    s.tech.done.push('grokDispatcher'); recomputeTechEffects(s);
    run(s, 30);
    expect(s.phase.current).toBe(1);
    expect(s.tech.progress.autoResearch).toBeGreaterThan(0);
    expect(techUnlocked(s, 'autoResearch')).toBe(false);
  });
});

describe('确定性', () => {
  it('同一个种子、同一个队列，两次运行逐位相同；克隆后继续也相同', () => {
    const go = (): GameState => {
      const s = started(7);
      // 三个阶段一的节点（heatPipePanel 已挪到阶段二，排进来在阶段一不会推进）
      applyAction(s, { type: 'setResearchQueue', queue: ['rosaFlex', 'v3Laser', 'pvManufacturing'] });
      run(s, 600);
      return s;
    };
    const a = go(), b = go();
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const c = cloneState(a);
    run(a, 50); run(c, 50);
    expect(JSON.stringify(a)).toBe(JSON.stringify(c));
  });
});
