// M4 修复 G8：研究空转（S14；设计 M5_DESIGN_B 第 4 节，调度方 QB-6、QB-7、QB-8）。
// 普通节点工作量按阶段加倍；每个子系统一个向物理极限收敛的可重复节点（approach + repeatEffectMul）；芯片能效的上限按当天世界的能效读数
// （START 的 CMOS 常数，不读世界线的 effMax）；默认策略的研究队列永远不空；研究页的新读数；旧档等级为 0（不升存档版本）。

import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_YEAR, GROK_RESEARCH_USD_PER_YEAR_START, LUNAR_DOUBLING_DAYS, POLICY_RESEARCH_IDLE_SHARE, TECH_PHASE_WORK_MULT, TECH_QUEUE_MAX,
  TECH_REPEAT_BASE_MULT_BY_PHASE, TECH_REPEAT_GAP_CLOSE, TECH_REPEAT_GAP_CLOSE_LUNAR, TECH_REPEAT_GAP_CLOSE_SOLAR, TECH_REPEAT_WORK_GROWTH,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { CMOS_FLOPS_PER_J_MAX, TECH_NODES, ai1PanelWPerKg, type TechApproach, type TechNodeDef } from '../src/data/tech';
import { applyAction } from '../src/sim/actions';
import { stepChips, worldChipFlopsPerJ } from '../src/sim/chips';
import { lunarDoublingDays, lunarPlantDailyGrowthMax } from '../src/sim/lunar';
import { optimusUnitCostUsd } from '../src/sim/optimus';
import { ai1Breakdown, currentSatTech } from '../src/sim/orbital';
import { defaultPolicy } from '../src/sim/policy';
import { selectResearchTab } from '../src/sim/selectors';
import { SCHEMA_VERSION, cloneState, createInitialState, type GameState } from '../src/sim/state';
import {
  chipEfficiencyRepeatMul, optimusCostRepeatMul, recomputeTechEffects, repeatEffectMul, repeatGapClosedShare, techEffect, techEffectOthers, techLevel, techNode,
  techNodeBaseWork, techNodeWork,
} from '../src/sim/tech';
import { advance } from '../src/sim/tick';
import { deserializeState, serializeState } from '../src/save/codec';

const APPROACH_IDS = ['chipEfficiencyIteration', 'solarArrayIteration', 'optimusCostIteration', 'radiatorIteration', 'lunarDoublingIteration'];
const json = (x: unknown): string => JSON.stringify(x);

function node(id: string): TechNodeDef {
  const n = techNode(id);
  if (!n) throw new Error(`没有节点 ${id}`);
  return n;
}

/** 参考世界线开局，答掉开局决策。 */
function started(seed = 5): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  const d = s.events.pending!;
  applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
  return s;
}

/** 记成已完成（含前置链，不走研究），可重复节点记 level 级，重算缓存。 */
function markDone(s: GameState, id: string, level?: number): void {
  const n = node(id);
  for (const p of n.prereqs) if (!s.tech.done.includes(p)) markDone(s, p);
  if (!s.tech.done.includes(id)) s.tech.done.push(id);
  if (n.repeatable) s.tech.levels[id] = level ?? 1;
  recomputeTechEffects(s);
}

/** 测试用的节点：只换 approach。 */
function withApproach(a: Partial<TechApproach>): TechNodeDef {
  const base = node('radiatorIteration');
  return { ...base, approach: { ...base.approach!, ...a } };
}

describe('数据：五个可重复节点与它们的极限', () => {
  it('五个带 approach 的节点都可重复、没有等级上限；发射降本迭代保持 M4（没有 approach、有等级上限）', () => {
    expect(TECH_NODES.filter((n) => n.approach !== undefined).map((n) => n.id)).toEqual(APPROACH_IDS);
    for (const id of APPROACH_IDS) {
      const n = node(id);
      expect(n.repeatable, id).toBe(true);
      expect(n.maxLevel, id).toBeUndefined();
      expect(n.effects, id).toEqual([]);
    }
    const it = node('launchCostIteration');
    expect(it.approach).toBeUndefined();
    expect(it.maxLevel).toBeGreaterThan(0);
  });

  it('极限都由 START 的锚点推出；静态极限的 limitMul = 极限 ÷ 起点值', () => {
    const E = START.engineering;
    const lim = (id: string): TechApproach => node(id).approach!;
    expect(CMOS_FLOPS_PER_J_MAX).toBe(E.chipEfficiencyH100.value * E.chipEfficiencyCmosHeadroom.value);
    expect(lim('chipEfficiencyIteration').limitValue).toBe(CMOS_FLOPS_PER_J_MAX);
    expect(lim('chipEfficiencyIteration').limitMul).toBeNull();
    expect(lim('solarArrayIteration').limitValue).toBe(E.solarArrayLisaTDemonstrated.value);
    expect(lim('solarArrayIteration').limitMul).toBe(E.solarArrayLisaTDemonstrated.value / ai1PanelWPerKg());
    expect(lim('optimusCostIteration').limitValue).toBe(E.optimusMaterialFloorUsd.value);
    expect(lim('optimusCostIteration').limitMul).toBeNull();
    expect(lim('radiatorIteration').limitValue).toBe(E.radiatorArealDensityCarbonCarbon.value);
    expect(lim('radiatorIteration').limitMul).toBe(E.radiatorArealDensityCarbonCarbon.value / E.radiatorArealDensityHeatPipe.value);
    expect(lim('lunarDoublingIteration').limitValue).toBe(E.selfReplicationTime.value * DAYS_PER_YEAR);
    expect(lim('lunarDoublingIteration').limitMul).toBe((E.selfReplicationTime.value * DAYS_PER_YEAR) / LUNAR_DOUBLING_DAYS);
    for (const id of APPROACH_IDS) {
      const a = lim(id);
      if (a.limitMul !== null) expect(a.baseValue! * a.limitMul, id).toBeCloseTo(a.limitValue, 9);
      else expect(a.baseValue, id).toBeNull();
    }
    // f：默认 5%，太阳翼 3%，月面 8%（设计 4.2 的表）
    expect(lim('chipEfficiencyIteration').gapClose).toBe(TECH_REPEAT_GAP_CLOSE);
    expect(lim('solarArrayIteration').gapClose).toBe(TECH_REPEAT_GAP_CLOSE_SOLAR);
    expect(lim('lunarDoublingIteration').gapClose).toBe(TECH_REPEAT_GAP_CLOSE_LUNAR);
  });

  it('太阳翼的起点值与 orbital 的 AI1 拆分逐位相同；新锚点都写了来源和日期，查不到的标 verified: false 并给 range', () => {
    expect(ai1PanelWPerKg()).toBe(ai1Breakdown().panelWPerKg);
    const E = START.engineering;
    for (const a of [E.solarArrayLisaTDemonstrated, E.radiatorArealDensityCarbonCarbon, E.optimusMaterialFloorUsd]) {
      expect(a.source.length).toBeGreaterThan(0);
      expect(a.asOf.length).toBeGreaterThan(0);
      if (a.verified === false) expect(a.range).toBeDefined();
    }
    // 极限要比科技树做完以后的值更远（不然这个节点一开始就没有效果）
    const s = started();
    for (const id of ['rosaFlex', 'thinFilmArray', 'perovskiteTandem', 'heatPipePanel', 'filmRadiator']) markDone(s, id);
    expect(currentSatTech(s).panelWPerKg).toBeLessThan(E.solarArrayLisaTDemonstrated.value);
    expect(currentSatTech(s).radiatorKgPerM2).toBeGreaterThan(E.radiatorArealDensityCarbonCarbon.value);
  });
});

describe('repeatEffectMul：两种写法的单调性与极限', () => {
  const cases: { name: string; n: TechNodeDef; others: number; limit: number }[] = [
    { name: '线性、越小越好', n: withApproach({ mode: 'linear', better: 'lower' }), others: 0.8, limit: 0.29 },
    { name: '线性、越大越好', n: withApproach({ mode: 'linear', better: 'higher' }), others: 1.2, limit: 3 },
    { name: '量级、越小越好', n: withApproach({ mode: 'log', better: 'lower' }), others: 1, limit: 1e-3 },
    { name: '量级、越大越好', n: withApproach({ mode: 'log', better: 'higher' }), others: 1.5, limit: 200 },
  ];
  for (const c of cases) {
    it(`${c.name}：0 级为 1；逐级单调逼近极限、不越过；剩余差距 = (1 − f)^n；很多级以后到极限`, () => {
      const f = c.n.approach!.gapClose;
      const higher = c.n.approach!.better === 'higher';
      expect(repeatEffectMul(c.n, 0, c.others, c.limit)).toBe(1);
      let prev = c.others;
      for (let lv = 1; lv <= 200; lv++) {
        const total = c.others * repeatEffectMul(c.n, lv, c.others, c.limit);
        if (higher) { expect(total).toBeGreaterThan(prev); expect(total).toBeLessThanOrEqual(c.limit); }
        else { expect(total).toBeLessThan(prev); expect(total).toBeGreaterThanOrEqual(c.limit); }
        const keep = c.n.approach!.mode === 'linear' ? (total - c.limit) / (c.others - c.limit) : Math.log(total / c.limit) / Math.log(c.others / c.limit);
        expect(keep).toBeCloseTo(Math.pow(1 - f, lv), 9);
        expect(repeatGapClosedShare(c.n, lv)).toBeCloseTo(1 - Math.pow(1 - f, lv), 12);
        prev = total;
      }
      const far = c.others * repeatEffectMul(c.n, 5000, c.others, c.limit);
      expect(far / c.limit).toBeCloseTo(1, 9);
    });
  }

  it('其余已经到了或越过极限时为 1（总倍数不倒退）；没有 approach、非正数输入为 1', () => {
    const lo = withApproach({ mode: 'linear', better: 'lower' });
    const hi = withApproach({ mode: 'log', better: 'higher' });
    expect(repeatEffectMul(lo, 10, 0.2, 0.29)).toBe(1);
    expect(repeatEffectMul(lo, 10, 0.29, 0.29)).toBe(1);
    expect(repeatEffectMul(hi, 10, 300, 200)).toBe(1);
    expect(repeatEffectMul(hi, 10, 200, 200)).toBe(1);
    for (const v of [repeatEffectMul(lo, 3, 0.8, 0.29), repeatEffectMul(hi, 3, 1.5, 200)]) expect(Number.isFinite(v)).toBe(true);
    expect(repeatEffectMul(node('launchCostIteration'), 3, 1, 0.5)).toBe(1);
    expect(repeatEffectMul(hi, 3, 0, 200)).toBe(1);
    expect(repeatEffectMul(hi, 3, 1.5, 0)).toBe(1);
    expect(repeatEffectMul(hi, Number.NaN, 1.5, 200)).toBe(1);
  });

  it('缓存：静态极限的节点按等级乘进效果键；新的普通节点完成后“其余”变了，总倍数不倒退', () => {
    const s = started();
    markDone(s, 'filmRadiator');
    const before = techEffect(s, 'satRadiatorKgPerM2');
    markDone(s, 'radiatorIteration', 10);
    const a = node('radiatorIteration').approach!;
    const after = techEffect(s, 'satRadiatorKgPerM2');
    expect(techEffectOthers(s, 'satRadiatorKgPerM2')).toBe(before);
    expect(after).toBe(before * repeatEffectMul(node('radiatorIteration'), 10, before, a.limitMul!));
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThan(a.limitMul!);
    // 等级越高越接近下限
    s.tech.levels.radiatorIteration = 11;
    recomputeTechEffects(s);
    expect(techEffect(s, 'satRadiatorKgPerM2')).toBeLessThan(after);
  });
});

describe('techNodeWork 的倍数', () => {
  it('TECH_PHASE_WORK_MULT 照拍板：[1, 2, 10, 1000, 10, 10, 10]（M5 I5a 定阶段四至六）', () => {
    expect([...TECH_PHASE_WORK_MULT]).toEqual([1, 2, 10, 1000, 10, 10, 10]);
  });

  it('普通研究节点 = 档位值 × 阶段倍数；approach 节点第 k 级 = 档位值 × 阶段基数 × 2^k；发射降本迭代照 M4', () => {
    const s = started();
    for (const n of TECH_NODES) {
      if (n.repeatable || n.carrier.kind !== 'research') continue;
      expect(techNodeWork(s, n), n.id).toBe(n.workPersonYears * TECH_PHASE_WORK_MULT[n.phase]);
      expect(techNodeBaseWork(n), n.id).toBe(techNodeWork(s, n));
    }
    for (const id of APPROACH_IDS) {
      const n = node(id);
      const b = n.workPersonYears * TECH_REPEAT_BASE_MULT_BY_PHASE[n.phase];
      expect(techNodeBaseWork(n), id).toBe(b);
      expect(techNodeWork(s, n), id).toBe(b);
      for (let k = 1; k <= 30; k += 7) {
        s.tech.levels[id] = k;
        expect(techNodeWork(s, n), `${id} 第 ${k} 级`).toBe(b * Math.pow(TECH_REPEAT_WORK_GROWTH, k));
      }
      delete s.tech.levels[id];
    }
    const it = node('launchCostIteration');
    expect(techNodeBaseWork(it)).toBe(it.workPersonYears);
    s.tech.levels.launchCostIteration = 3;
    expect(techNodeWork(s, it)).toBe(it.workPersonYears * TECH_REPEAT_WORK_GROWTH ** 3);
  });

  it('研究页的节点工作量是乘过阶段倍数的第一级', () => {
    const s = started();
    for (const b of selectResearchTab(s).branches) for (const v of b.nodes) {
      const n = node(v.id);
      expect(v.workPersonYears, v.id).toBe(n.carrier.kind === 'research' ? techNodeBaseWork(n) : n.workPersonYears);
    }
  });
});

describe('芯片能效：上限按 START 的 CMOS 常数与当天世界的能效读数，不读 effMax', () => {
  /** 世界的能效在 CMOS 上限以下，芯片能效迭代做了 12 级。 */
  function chipState(): GameState {
    const s = started();
    advance(s, 30, { policy: defaultPolicy });
    markDone(s, 'chipEfficiencyIteration', 12);
    return s;
  }

  it('那一项 > 1，并且只看 START 常数与世界的能效读数：改 effMax 的真值，芯片能效和研究页逐位不变', () => {
    const a = chipState();
    expect(worldChipFlopsPerJ(a)).toBeLessThan(CMOS_FLOPS_PER_J_MAX);
    expect(chipEfficiencyRepeatMul(a, worldChipFlopsPerJ(a))).toBeGreaterThan(1);
    const b = cloneState(a);
    b.world.params.effMax = a.world.params.effMax + 2;
    const c = cloneState(a);
    c.world.params.effMax = Math.max(0.1, a.world.params.effMax - 1);
    for (const x of [a, b, c]) stepChips(x);
    expect(b.chips.flopsPerJ).toBe(a.chips.flopsPerJ);
    expect(c.chips.flopsPerJ).toBe(a.chips.flopsPerJ);
    expect(json(selectResearchTab(b))).toBe(json(selectResearchTab(a)));
    expect(json(selectResearchTab(c))).toBe(json(selectResearchTab(a)));
    // 芯片能效 = 世界读数 × 科技倍数 × 这一项（与研究页的现值同式）
    const row = selectResearchTab(a).repeatables.find((r) => r.id === 'chipEfficiencyIteration')!;
    expect(row.current).toBe(a.chips.flopsPerJ);
    expect(row.limit).toBe(CMOS_FLOPS_PER_J_MAX);
    expect(row.next).toBeGreaterThan(row.current);
    expect(row.next).toBeLessThan(CMOS_FLOPS_PER_J_MAX);
  });

  it('世界的能效越过 CMOS 上限以后这一项为 1（不越过上限，也不倒退）；0 级时为 1', () => {
    const s = chipState();
    // M5 P5（W-22）：世界的能效读数是公开的每瓦算力（季度读数的累计最大值），不读 world.state.eff
    s.signals.fpwPublic = START.engineering.chipEfficiencyH100.value * Math.pow(10, Math.log10(START.engineering.chipEfficiencyCmosHeadroom.value) + 0.1);
    expect(chipEfficiencyRepeatMul(s, worldChipFlopsPerJ(s))).toBe(1);
    const row = selectResearchTab(s).repeatables.find((r) => r.id === 'chipEfficiencyIteration')!;
    expect(row.atLimit).toBe(true);
    const z = started();
    expect(chipEfficiencyRepeatMul(z, worldChipFlopsPerJ(z))).toBe(1);
  });
});

describe('月面倍增迭代', () => {
  it('倍增天数随等级变短，永远不短于一年；产线单日增长上限跟着变大', () => {
    const s = started();
    expect(lunarDoublingDays(s)).toBe(LUNAR_DOUBLING_DAYS);
    const limit = START.engineering.selfReplicationTime.value * DAYS_PER_YEAR;
    let prev = LUNAR_DOUBLING_DAYS;
    for (const lv of [1, 5, 20, 100, 1000]) {
      markDone(s, 'lunarDoublingIteration', lv);
      const d = lunarDoublingDays(s);
      expect(d).toBeLessThan(prev);
      expect(d).toBeGreaterThanOrEqual(limit * (1 - 1e-12));
      expect(lunarPlantDailyGrowthMax(s)).toBeCloseTo(2 ** (1 / d), 15);
      prev = d;
    }
  });
});

describe('存档：等级进 tech.levels，旧档读进来等级为 0，不升版本', () => {
  it('第 6 版旧档（没有 G8 的两个效果键、没有新节点的等级）读进来：五个节点 0 级，效果按 1，接着推进没有 NaN', () => {
    expect(SCHEMA_VERSION).toBe(7); // M5 地基升到 7；这里存的是当前版本的档，不经迁移
    const s = started();
    advance(s, 60, { policy: defaultPolicy });
    const env = JSON.parse(serializeState(s)) as { state: GameState };
    const eff = env.state.tech.effects as Record<string, number>;
    delete eff.optimusUnitCost;
    delete eff.lunarDoubling;
    for (const id of APPROACH_IDS) {
      delete env.state.tech.levels[id];
      delete env.state.tech.progress[id];
      env.state.tech.queue = env.state.tech.queue.filter((q) => q !== id);
      env.state.tech.done = env.state.tech.done.filter((q) => q !== id);
    }
    const r = deserializeState(JSON.stringify(env));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.state;
    expect(r.migratedFrom).toBeNull();
    for (const id of APPROACH_IDS) expect(techLevel(t, node(id)), id).toBe(0);
    expect(techEffect(t, 'optimusUnitCost')).toBe(1);
    expect(techEffect(t, 'lunarDoubling')).toBe(1);
    expect(lunarDoublingDays(t)).toBe(LUNAR_DOUBLING_DAYS);
    advance(t, 30, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    expect(Number.isFinite(t.chips.flopsPerJ)).toBe(true);
    expect(Number.isFinite(t.optimus.unitCostUsd)).toBe(true);
    for (const r2 of selectResearchTab(t).repeatables) {
      expect(Number.isFinite(r2.current), r2.id).toBe(true);
      expect(Number.isFinite(r2.next), r2.id).toBe(true);
    }
  });

  it('等级随存档往返', () => {
    const s = started();
    markDone(s, 'solarArrayIteration', 7);
    const r = deserializeState(serializeState(s));
    expect(r.ok && r.state.tech.levels.solarArrayIteration).toBe(7);
    expect(r.ok && techEffect(r.state, 'satPanelWPerKg')).toBe(techEffect(s, 'satPanelWPerKg'));
  });
});

describe('默认策略：研究队列永远不空，研究支出不再降到维持水平', () => {
  // 阶段一不要求可重复节点升级（世界模型 v1.4，用户 2026-12-08 定）：v1.4 下研发自动化晚三年（参考线 ms:AR 2030.0 → 2033.0），
  // 自动化之前的研究倍数整体变小，阶段一的研究量刚够做完阶段一的普通树，默认策略（普通节点排在可重复节点前面）腾不出量升可重复节点。
  // 研究没有空转（G8 原本防的是空转）：“每天队列不空、有能做的节点、支出从不等于维持水平”对所有阶段照旧；人类玩家也可以自己先排可重复节点。
  it('参考线种子 1 跑到阶段四：每天队列不空、有能做的节点；支出从不等于维持水平；阶段二、三各有可重复节点升级（阶段一不要求，世界模型 v1.4）', () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    const idle = GROK_RESEARCH_USD_PER_YEAR_START * POLICY_RESEARCH_IDLE_SHARE;
    let idleDays = 0, idleSpendDays = 0;
    const levelAtPhase: Record<number, number> = {};
    while (s.phase.current < 4 && s.day < 25 * DAYS_PER_YEAR) {
      advance(s, 1, { policy: defaultPolicy });
      if (s.tech.queue.length === 0) idleDays++;
      if (s.grok.researchUsdPerYear === idle) idleSpendDays++;
      levelAtPhase[s.phase.current] = APPROACH_IDS.reduce((a, id) => a + (s.tech.levels[id] ?? 0), 0);
      if (s.day % 91 === 0) expect(selectResearchTab(s).queueIdle, `第 ${s.day} 天`).toBe(false);
    }
    expect(s.phase.current).toBe(4);
    expect(idleDays).toBe(0);
    expect(idleSpendDays).toBe(0);
    // 阶段二、三各自有升级（阶段末的等级合计比上一阶段末多）；阶段一的等级可以是 0（见上）
    expect(levelAtPhase[2]).toBeGreaterThan(levelAtPhase[1]);
    expect(levelAtPhase[3]).toBeGreaterThan(levelAtPhase[2]);
    // 阶段三末每个可重复节点离极限还有 > 10% 的差距
    for (const id of APPROACH_IDS) {
      const lv = s.tech.levels[id] ?? 0;
      expect(Math.pow(1 - node(id).approach!.gapClose, lv), id).toBeGreaterThan(0.1);
    }
  }, 120_000);

  it('队列里普通节点在前，可重复节点按“下一级工作量 / 基数”升序排在最后；普通节点排满时也留一个位置给可重复节点', () => {
    const queueOf = (x: GameState): string[] => {
      const set = defaultPolicy(x).find((a) => a.type === 'setResearchQueue');
      return set && set.type === 'setResearchQueue' ? set.queue : x.tech.queue;
    };
    const s = started();
    for (const n of TECH_NODES) if (n.phase <= 1 && n.carrier.kind === 'research' && !n.repeatable) s.tech.done.push(n.id);
    s.tech.done.push('chipEfficiencyIteration', 'solarArrayIteration', 'optimusCostIteration');
    s.tech.levels = { ...s.tech.levels, chipEfficiencyIteration: 3, solarArrayIteration: 1, optimusCostIteration: 2 };
    recomputeTechEffects(s);
    // 阶段二的普通节点还能预研：普通节点占 TECH_QUEUE_MAX − 1 格，最后一格是“下一级工作量 / 基数”最小的可重复节点
    const q = queueOf(s);
    expect(q).toHaveLength(TECH_QUEUE_MAX);
    expect(q.slice(0, -1).every((id) => node(id).approach === undefined)).toBe(true);
    expect(q[q.length - 1]).toBe('solarArrayIteration');
    // 阶段二的普通节点也预研完：普通节点那一段只剩发射降本迭代的第一级（预研，M4 规则），后面是三个可重复节点，按比值升序
    for (const n of TECH_NODES) if (n.phase === 2 && n.carrier.kind === 'research' && !n.repeatable) s.tech.preResearched.push(n.id);
    expect(queueOf(s)).toEqual(['launchCostIteration', 'solarArrayIteration', 'optimusCostIteration', 'chipEfficiencyIteration']);
  });
});

describe('研究页：时间写法与可重复节点一行一个', () => {
  it('五行齐；现值、下一级、极限同单位；下一级的天数 = 剩余工作量 ÷ 研究速度；树上剩的节点与天数；“详细”的倍数 = 速度 ÷ 人力', () => {
    const s = started();
    advance(s, 120, { policy: defaultPolicy });
    markDone(s, 'solarArrayIteration', 4);
    markDone(s, 'optimusCostIteration', 2);
    const v = selectResearchTab(s);
    expect(v.repeatables.map((r) => r.id)).toEqual(APPROACH_IDS);
    for (const r of v.repeatables) {
      const n = node(r.id);
      expect(r.level, r.id).toBe(s.tech.done.includes(r.id) ? (s.tech.levels[r.id] ?? 0) : 0);
      expect(r.gapClosedShare).toBe(repeatGapClosedShare(n, r.level));
      if (!r.atLimit) {
        if (r.better === 'higher') expect(r.next, r.id).toBeGreaterThan(r.current);
        else expect(r.next, r.id).toBeLessThan(r.current);
      }
      expect(r.days === null ? null : r.days).toBe(v.speedPerYear > 0 ? (r.remainingPersonYears / v.speedPerYear) * DAYS_PER_YEAR : null);
    }
    const solar = v.repeatables.find((r) => r.id === 'solarArrayIteration')!;
    expect(solar.current).toBeCloseTo(currentSatTech(s).panelWPerKg, 9);
    expect(solar.reason).toBeNull();
    // Optimus：现值与 optimus.stepOptimus 同式（Wright 成本 × 科技倍数 × 这一项），下限是 START 的材料与制造下限
    const opt = v.repeatables.find((r) => r.id === 'optimusCostIteration')!;
    const wright = optimusUnitCostUsd(s.optimus.cumBuilt);
    expect(opt.current).toBe(wright * techEffect(s, 'optimusUnitCost') * optimusCostRepeatMul(s, wright));
    expect(opt.current).toBeLessThan(wright);
    expect(opt.limit).toBe(START.engineering.optimusMaterialFloorUsd.value);
    const lunar = v.repeatables.find((r) => r.id === 'lunarDoublingIteration')!;
    expect(lunar.reason).not.toBeNull();
    expect(lunar.current).toBe(LUNAR_DOUBLING_DAYS);
    // 顶部：下一级取能做的里剩余工作量最少的
    const can = v.repeatables.filter((r) => r.reason === null);
    expect(v.nextLevel?.id).toBe(can.reduce((a, b) => (b.remainingPersonYears < a.remainingPersonYears ? b : a)).id);
    const left = TECH_NODES.filter((n) => !n.locked && !n.repeatable && n.carrier.kind === 'research' && n.phase <= s.phase.current && !s.tech.done.includes(n.id));
    expect(v.treeLeftNodes).toBe(left.length);
    expect(v.perResearcherMultiple).toBe(v.speedPerYear / v.laborPersonYearsPerYear);
    // 没研究出“自动研究”时没有档位卡
    expect(v.autoResearchTiers).toEqual([]);
  });

  it('自动研究档位：研发自动化之前各档一样；之后高档更快、每级天数更少；现在的档标出来', () => {
    const s = started();
    advance(s, 30, { policy: defaultPolicy });
    markDone(s, 'autoResearch');
    markDone(s, 'solarArrayIteration', 2);
    const before = selectResearchTab(s).autoResearchTiers;
    expect(before.map((t) => t.autonomy)).toEqual([0, 1, 2, 3]);
    for (const t of before) expect(t.speedPerYear).toBeCloseTo(before[0].speedPerYear, 6);
    expect(before.filter((t) => t.current).map((t) => t.autonomy)).toEqual([s.oversight.delegations.autoResearch.autonomy]);
    const ar = cloneState(s);
    ar.events.announced.push('ms:AR');
    ar.grok.G = ar.grok.G + 6;   // 越过研发自动化很远：放大倍数大于 AMDAHL_AT_AR，各档才有差别
    const after = selectResearchTab(ar).autoResearchTiers;
    for (let i = 1; i < after.length; i++) {
      expect(after[i].boost).toBeGreaterThanOrEqual(after[i - 1].boost);
      if (after[i].daysPerLevel !== null && after[i - 1].daysPerLevel !== null) expect(after[i].daysPerLevel!).toBeLessThanOrEqual(after[i - 1].daysPerLevel!);
    }
    expect(after[0].boost).toBe(1);
  });

  it('手动把没有等级上限的可重复节点排在前面：后面的节点排不上，原因写清楚', () => {
    const s = started();
    markDone(s, 'rosaFlex');
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['solarArrayIteration', 'v3Laser'] }).ok).toBe(true);
    const v = selectResearchTab(s);
    expect(v.queue[0].active).toBe(true);
    expect(v.queue[1].workAheadPersonYears).toBeNull();
    expect(v.queue[1].blockedReason).toContain('没有等级上限');
  });
});
