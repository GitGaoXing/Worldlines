// M4 修复 G2：阶段三的可玩性。
// R-35 月壤产线的进口价（额度内与线性价逐位相同、积分对路径可加、预览 = 立项 = 校验）与立项的人手上限；
// R-36 董事会按现实分钟（91/91/182/273/364 天、标题、旧排期照旧），模型发布仍按游戏日（调度方拍板）；
// R-37 诊断说真话（阶段三的死局说停了、缺什么；ROB 晚不报上万天；阶段二有估计且与实际剩余天数同量级）；
// R-38 Boring 掩体的钱（钱从哪来、停工日志只记一次、掩体卡的现金天数与注资入口）。

import { describe, expect, it } from 'vitest';
import {
  BORING_CASH_TOPUP_DAYS, BORING_CASH_WARN_DAYS, DAYS_PER_YEAR, LABOUR_MIN_FACTOR, LUNAR_PLANT_IMPORT_EXP, LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR,
  LUNAR_PLANT_IMPORT_REF_KG_PER_YEAR, MODEL_RELEASE_INTERVAL_DAYS, MODEL_RELEASE_JITTER, PHASE2_OPTIMUS_PER_YEAR, PHASE2_ORBITAL_COMPUTE_W,
  PROJECT_LABOUR_BLOCK_MULTIPLE, PROJECT_TEMPLATES,
} from '../src/data/balance';
import { applyAction } from '../src/sim/actions';
import { analyzeBottleneck, phaseWait, PHASE_WAIT_LABELS, type PhaseWait } from '../src/sim/bottleneck';
import { makeBoardDecision } from '../src/sim/economy';
import { boardIntervalDays, stepEvents } from '../src/sim/events';
import { lunarAutonomy } from '../src/sim/lunar';
import { daysPerMinute } from '../src/sim/pacing';
import { defaultPolicy } from '../src/sim/policy';
import {
  importedRegolithPlantKgPerYear, projectCostUsd, projectLabourBlockedReason, projectLabourLoad, projectSelfFunded, projectStalled,
  regolithPlantPriceMul, regolithPlantPricedSize, startProject, stepProjects, templateCostUsd,
} from '../src/sim/projects';
import { previewStartProject, selectLunarTab, selectProjects } from '../src/sim/selectors';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import type { WorldParams } from '../src/data/priors';
import { legacyLineOverride } from './helpers/earlyAr';

const F = LUNAR_PLANT_IMPORT_FREE_KG_PER_YEAR;
const REF = LUNAR_PLANT_IMPORT_REF_KG_PER_YEAR;
const relDiff = (a: number, b: number): number => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));

/** 参考世界线的开局，直接摆到阶段三（月面科技记成已完成，同 m4-lunar.test.ts）。 */
function phase3(seed = 1): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  s.phase.current = 3;
  s.phase.enteredDay[2] = 0;
  s.phase.enteredDay[3] = 0;
  s.tech.done.push('lunarMassDriver', 'lunarShelter');
  return s;
}

/**
 * 月面在正常增长的阶段三：基地建成（发电 1 TW）、三条产线合计 2 Mt/年、月面 100 万台 Optimus、物资 1,000 吨、一台投射器、
 * SPS 年建造 100 GW、ROB 已公开（自主度 1）。各个测试从这里拿掉一环。
 */
function growingMoon(seed = 1): GameState {
  const s = phase3(seed);
  const L = s.lunar;
  L.base.built = true;
  L.base.onlineDay = s.day;
  L.base.powerW = 1e12;
  L.plants.panelKgPerYear = 1e9;
  L.plants.radiatorKgPerYear = 5e8;
  L.plants.structureKgPerYear = 5e8;
  L.optimusOnMoon = 1e6;
  L.cargo.stockKg = 1e9;
  L.cargo.cumInKg = 1e9;
  L.drivers.push({ id: 'test-driver', throughputKgPerYear: 1.1e9, powerW: 1e9, onlineDay: s.day });
  s.orbital.sps.buildRateWPerYear = 1e11;
  s.events.announced.push('ms:ROB');
  return s;
}

/** 默认策略逐日推进，直到进入 untilPhase（每天推进前调 onDay）；停在决策或策略出错就抛错。 */
function runDefault(
  seed: number, worldLine: 'reference' | 'sampled', untilPhase: number, onDay: (s: GameState) => void = () => {}, paramsOverride?: Partial<WorldParams>,
): GameState {
  const s = createInitialState(seed, { worldLine, paramsOverride });
  while (s.phase.current < untilPhase && s.day < 40 * DAYS_PER_YEAR) {
    onDay(s);
    const r = advance(s, 1, { policy: defaultPolicy });
    if (r.stoppedBy === 'decision' || r.stoppedBy === 'policyError') throw new Error(`种子 ${seed} 停在 ${r.stoppedBy}`);
  }
  return s;
}

// ============================================================================
// R-35：月壤产线的进口价与立项的人手上限
// ============================================================================

describe('月壤产线的进口价（R-35）', () => {
  it('累计不超过额度时与线性价逐位相同（默认玩家的种子 2.2 Mt/年 落在这里）', () => {
    for (const [before, size] of [[0, 1e8], [0, F], [2.2e9, 3e8], [1e9, 1.5e9]]) expect(regolithPlantPricedSize(before, size)).toBe(size);
    for (const t of ['regolithSolarPlant', 'regolithRadiatorPlant', 'regolithStructurePlant'] as const) {
      expect(projectCostUsd([], t, 2.2e9, null)).toBe(templateCostUsd(t, 2.2e9, null));
    }
    // 其他模板不受影响
    expect(projectCostUsd([], 'satelliteLine', 1000, null)).toBe(templateCostUsd('satelliteLine', 1000, null));
  });

  it('超过额度后边际单价 = (1 + 超出 / REF)^EXP；从 2.2 Mt/年 再买 10 Mt/年 是线性价的一百多倍', () => {
    expect(regolithPlantPriceMul(F)).toBe(1);
    expect(regolithPlantPriceMul(F + REF)).toBeCloseTo(2 ** LUNAR_PLANT_IMPORT_EXP, 12);
    expect(regolithPlantPriceMul(F + 3 * REF)).toBeCloseTo(4 ** LUNAR_PLANT_IMPORT_EXP, 12);
    const ratio = regolithPlantPricedSize(2.2e9, 10e9) / 10e9;
    expect(ratio).toBeGreaterThan(100);
    expect(ratio).toBeLessThan(200);
  });

  it('积分对路径可加：拆成几个小项目买、建完再买，合起来一样贵；砍掉的项目不算进累计', () => {
    const whole = regolithPlantPricedSize(1e9, 6e9);
    const parts = regolithPlantPricedSize(1e9, 2e9) + regolithPlantPricedSize(3e9, 1.5e9) + regolithPlantPricedSize(4.5e9, 2.5e9);
    expect(relDiff(whole, parts)).toBeLessThan(1e-12);

    const s = phase3();
    const a = startProject(s, 'regolithSolarPlant', 2e9, null);
    const b = startProject(s, 'regolithRadiatorPlant', 1e9, null);
    expect(a.costUsd).toBe(PROJECT_TEMPLATES.regolithSolarPlant.costPerSize! * 2e9);   // 额度以内：线性
    expect(b.costUsd).toBe(PROJECT_TEMPLATES.regolithRadiatorPlant.costPerSize! * regolithPlantPricedSize(2e9, 1e9));
    expect(importedRegolithPlantKgPerYear(s.projects.list)).toBe(3e9);
    a.status = 'done';                                   // 建完的照样算
    expect(importedRegolithPlantKgPerYear(s.projects.list)).toBe(3e9);
    b.status = 'cancelled';                              // 砍掉的不算
    expect(importedRegolithPlantKgPerYear(s.projects.list)).toBe(2e9);
  });

  it('预览、立项校验、建出来的项目同一个价；预览给出进口价倍数与人手占用', () => {
    const s = phase3();
    s.optimus.labourPersonYearsPerYear = 5e6;   // 阶段三工厂 Optimus 的人手（开局只有人类员工，两条几 Mt/年 的产线就超过上限）
    startProject(s, 'regolithSolarPlant', 2.2e9, null);
    const pv = previewStartProject(s, 'regolithStructurePlant', 1e9, null);
    expect(pv.importPrice).toMatchObject({ importedKgPerYear: 2.2e9, freeKgPerYear: F, mulStart: 1 });
    expect(pv.importPrice!.mulEnd).toBeCloseTo((1 + (3.2e9 - F) / REF) ** LUNAR_PLANT_IMPORT_EXP, 12);
    expect(pv.labour).not.toBeNull();
    expect(pv.labour!.limit).toBe(PROJECT_LABOUR_BLOCK_MULTIPLE);
    expect(pv.labour!.after).toBeCloseTo(pv.labour!.before + pv.labour!.own, 12);
    expect(pv.blocked).toBeNull();
    const r = applyAction(s, { type: 'startProject', template: 'regolithStructurePlant', size: 1e9, powerSource: null });
    expect(r.ok).toBe(true);
    const p = s.projects.list[s.projects.list.length - 1];
    expect(p.template).toBe('regolithStructurePlant');
    expect(p.costUsd).toBe(pv.costUsd);
    expect(p.costUsd).toBe(PROJECT_TEMPLATES.regolithStructurePlant.costPerSize! * regolithPlantPricedSize(2.2e9, 1e9));
    // 不是月壤产线的模板没有进口价
    expect(previewStartProject(s, 'lunarShelterTunnel', 1e5, null).importPrice).toBeNull();
  });
});

describe('立项的人手上限（R-35）', () => {
  it('上限 = 1 / LABOUR_MIN_FACTOR：超过以后人手系数已经压在下限', () => {
    expect(PROJECT_LABOUR_BLOCK_MULTIPLE).toBe(1 / LABOUR_MIN_FACTOR);
  });

  it('立完以后在建项目要的人手超过上限：立项被拒、预览写同一个原因；小项目照常立', () => {
    const s = phase3();
    const huge = 20e9;
    const cost = projectCostUsd(s.projects.list, 'regolithSolarPlant', huge, null);
    const load = projectLabourLoad(s, 'regolithSolarPlant', cost)!;
    expect(load.after).toBeGreaterThan(PROJECT_LABOUR_BLOCK_MULTIPLE);
    const why = projectLabourBlockedReason(s, 'regolithSolarPlant', cost);
    expect(why).toContain('人手不够');
    expect(previewStartProject(s, 'regolithSolarPlant', huge, null).blocked).toBe(why);
    const n = s.projects.list.length;
    const r = applyAction(s, { type: 'startProject', template: 'regolithSolarPlant', size: huge, powerSource: null });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('blocked');
      expect(r.message).toBe(why);
    }
    expect(s.projects.list.length).toBe(n);
    // 小项目：占用远低于上限
    expect(applyAction(s, { type: 'startProject', template: 'regolithSolarPlant', size: 1e8, powerSource: null }).ok).toBe(true);
  });

  it('阶段一不算人手：没有占用读数，也不拦', () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    expect(projectLabourLoad(s, 'satelliteLine', 1e12)).toBeNull();
    expect(projectLabourBlockedReason(s, 'satelliteLine', 1e12)).toBeNull();
    expect(previewStartProject(s, 'satelliteLine', 1000, null).labour).toBeNull();
  });
});

// ============================================================================
// R-36：董事会按现实分钟；模型发布仍按游戏日（调度方拍板）
// ============================================================================

describe('董事会按现实分钟、模型发布按游戏日（R-36）', () => {
  it('董事会间隔：阶段一、二 91 天（与原来的季度逐位相同），阶段三 182 天；阶段四起按 BOARD_INTERVAL_MINUTES_LATE（M5 DEN）折算，见 m5-density.test.ts', () => {
    expect([1, 2, 3].map((p) => boardIntervalDays(p))).toEqual([91, 91, 182]);
  });

  it('阶段三排下一次：董事会隔 182 天，模型发布仍按游戏日（120 天 ± 抖动），不随阶段流速变', () => {
    const s = phase3();
    s.day = 400;
    s.events.nextBoardDay = s.day;
    s.events.nextModelReleaseDay = s.day;
    stepEvents(s);
    expect(s.events.nextBoardDay - s.day).toBe(182);
    const gap = s.events.nextModelReleaseDay - s.day;
    expect(gap).toBeGreaterThanOrEqual(Math.floor(MODEL_RELEASE_INTERVAL_DAYS * (1 - MODEL_RELEASE_JITTER)));
    expect(gap).toBeLessThanOrEqual(Math.ceil(MODEL_RELEASE_INTERVAL_DAYS * (1 + MODEL_RELEASE_JITTER)));
  });

  it('旧存档（不升版本）：已经排好的那一次照旧在原日期开，开完才按新间隔排', () => {
    const s = phase3();
    s.day = 400;
    s.events.nextBoardDay = s.day + 91;   // 旧规则排下的
    s.events.nextModelReleaseDay = s.day + 10_000;
    for (let i = 0; i < 91; i++) {
      stepEvents(s);
      expect(s.events.pending?.kind === 'board').toBe(false);
      s.events.pending = null;
      s.events.queue.length = 0;
      s.day++;
    }
    stepEvents(s);
    expect(s.events.pending?.kind === 'board' || s.events.queue.some((d) => d.kind === 'board')).toBe(true);
    expect(s.events.nextBoardDay - s.day).toBe(182);
  });

  it('董事会的标题写这份计划管多久：阶段一“下季度”，阶段三“接下来半年”并说明为什么变稀', () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    const d1 = makeBoardDecision(s);
    expect(d1.title).toBe('董事会：下季度的资本计划');
    expect(d1.body).not.toContain('阶段越往后');
    s.phase.current = 3;
    const d3 = makeBoardDecision(s);
    expect(d3.title).toBe('董事会：接下来半年的资本计划');
    expect(d3.body).toContain('董事会现在每半年开一次');
    // 阶段四起的间隔改按 BOARD_INTERVAL_MINUTES_LATE × paceScale（M5 DEN 续，调度方：economy.ts 的标题现在传 s.replication.paceScale）。
    s.phase.current = 4;
    expect(makeBoardDecision(s).title).toBe(`董事会：接下来约 ${Math.round(boardIntervalDays(4, s.replication.paceScale) / (DAYS_PER_YEAR / 12))} 个月的资本计划`);
    s.replication.paceScale = 3;
    const d4b = makeBoardDecision(s);
    expect(d4b.title).toBe(`董事会：接下来约 ${Math.round(boardIntervalDays(4, 3) / (DAYS_PER_YEAR / 12))} 个月的资本计划`);
    expect(boardIntervalDays(4, 3)).toBeGreaterThan(boardIntervalDays(4, 1));   // 标题的月数确实跟着 paceScale 变大
  });
});

// ============================================================================
// R-37：诊断说真话
// ============================================================================

function expectStalled(w: PhaseWait | null, key: string, adviceHas: string): void {
  expect(w).not.toBeNull();
  expect(w!.key).toBe(key);
  expect(w!.stalled).toBe(true);
  expect(w!.daysLeft).toBeNull();
  expect(w!.label).toBe(PHASE_WAIT_LABELS[w!.key]);
  expect(w!.advice).toContain(adviceHas);
}

describe('阶段三：增长停了就说停了（R-37）', () => {
  it('对照：月面在正常增长时照常估天数', () => {
    const w = phaseWait(growingMoon())!;
    expect(w.key).toBe('lunarGrowth');
    expect(w.stalled).toBe(false);
    expect(w.daysLeft).toBeGreaterThan(0);
    expect(w.daysLeft).toBeLessThan(10_000);
  });

  it('不派月面 Optimus：说月面 Optimus 不够、产线不长了，去机器人页签分份额', () => {
    const s = growingMoon();
    s.lunar.optimusOnMoon = 0;
    expectStalled(phaseWait(s), 'lunarOptimus', '月面 Optimus 0 台');
    expect(phaseWait(s)!.advice).toContain('机器人页签');
  });

  it('地月货运为 0、物资用完：说地球物资用完了，去发射页签分运力', () => {
    const s = growingMoon();
    s.lunar.cargo.stockKg = 0;
    expect(s.launch.manifest.lunarCargo ?? 0).toBe(0);
    expectStalled(phaseWait(s), 'lunarCargo', '地月货运份额是 0');
  });

  it('月面电不够（投射器先把电用光）：说电不够，去立项月面电源', () => {
    const s = growingMoon();
    s.lunar.base.powerW = 1e9;
    expectStalled(phaseWait(s), 'lunarPower', '「月面电源」');
  });

  it('SPS 年建造量为 0：说月面物料变不成太空功率；同时物资也用完时先说 SPS', () => {
    const s = growingMoon();
    s.orbital.sps.buildRateWPerYear = 0;
    expectStalled(phaseWait(s), 'spsZero', 'SPS 卡片里设年建造量');
    s.lunar.cargo.stockKg = 0;
    expect(phaseWait(s)!.key).toBe('spsZero');
  });

  it('基地建好了却没有月壤产线、也没有在建的：说去立项', () => {
    const s = growingMoon();
    s.lunar.plants.panelKgPerYear = 0;
    s.lunar.plants.radiatorKgPerYear = 0;
    s.lunar.plants.structureKgPerYear = 0;
    expectStalled(phaseWait(s), 'lunarNoPlants', '立项三条月壤产线');
  });

  it('资源正卡着时，停了的项照样报出来（没停的项不报，状态栏只显示卡着的一环）', () => {
    const s = growingMoon();
    s.lunar.optimusOnMoon = 0;
    s.launch.pressure.demand = 10 * s.launch.pressure.supply + 10;   // 发射读成正在卡
    const g = analyzeBottleneck(s).group;
    expect(g.isBinding).toBe(true);
    expect(g.waiting?.key).toBe('lunarOptimus');
    const ok = growingMoon();
    ok.launch.pressure.demand = 10 * ok.launch.pressure.supply + 10;
    expect(analyzeBottleneck(ok).group.isBinding).toBe(true);
    expect(analyzeBottleneck(ok).group.waiting).toBeNull();
  });
});

describe('阶段三：ROB 没来时说在等 ROB，不报上万天（R-37）', () => {
  it('遥操作下一个倍增期补不上缺口：在等通用机器人，不给天数；提示算力多给训练能让 ROB 早来（不给具体天数）', () => {
    const s = growingMoon();
    s.events.announced.splice(s.events.announced.indexOf('ms:ROB'), 1);
    expect(lunarAutonomy(s)).toBeLessThan(1);
    const w = phaseWait(s)!;
    expect(w.key).toBe('robWait');
    expect(w.label).toBe('通用机器人（ROB）');
    expect(w.daysLeft).toBeNull();
    expect(w.stalled).toBe(false);
    expect(w.advice).toContain('算力多给训练能让 ROB 早来');
    expect(w.advice).not.toMatch(/\d\s*天/);
    // 公开了、还在适配（robPending）：同样不给天数，说明公开满约 180 天后完全自主
    s.events.announced.push('ms:ROB', 'robPending');
    const w2 = phaseWait(s)!;
    expect(w2.key).toBe('robWait');
    expect(w2.advice).toContain('已经公开');
    expect(w2.advice).not.toContain('算力多给训练');
    // 落地以后照常估
    s.events.announced.push('robAdopted');
    expect(phaseWait(s)!.key).toBe('lunarGrowth');
  });

  // v1.4：种子 2 自己的门槛变成 3.99（ROB 早），钉回 v1.3.1 下的那条世界线（G_AR 8.8，ROB 晚）
  it('ROB 晚的整局（抽样线种子 2 的 v1.3.1 世界线，进阶段三时 ROB 没公开）：阶段三每天的估计都不过一万天，在等 ROB 的那些天不给天数', { timeout: 120_000 }, () => {
    let maxEst = 0, robDays = 0, phase3Days = 0, autonomyAtEntry = -1;
    runDefault(2, 'sampled', 4, (s) => {
      if (s.phase.current !== 3) return;
      if (autonomyAtEntry < 0) autonomyAtEntry = lunarAutonomy(s);
      phase3Days++;
      const w = phaseWait(s);
      if (w === null) return;
      if (w.daysLeft !== null && w.daysLeft > maxEst) maxEst = w.daysLeft;
      if (w.key === 'robWait') {
        robDays++;
        expect(w.daysLeft).toBeNull();
      }
    }, legacyLineOverride(2));
    expect(autonomyAtEntry).toBeLessThan(1);
    expect(robDays).toBeGreaterThan(DAYS_PER_YEAR);
    expect(maxEst).toBeLessThan(10_000);
    expect(phase3Days).toBeGreaterThan(robDays);
  });
});

describe('阶段二有估计（R-37）', () => {
  it('默认玩家的阶段二（参考线种子 1）：每 91 天都有估计或“停了”；最后三年的估计与实际剩余天数同量级', { timeout: 120_000 }, () => {
    const samples: { day: number; w: PhaseWait | null }[] = [];
    let d2 = -1;
    const s = runDefault(1, 'reference', 3, (st) => {
      if (st.phase.current !== 2) return;
      if (d2 < 0) d2 = st.day;
      if ((st.day - d2) % 91 === 0) samples.push({ day: st.day, w: phaseWait(st) });
    });
    const d3 = s.day;
    expect(samples.length).toBeGreaterThan(10);
    const keys = new Set(['orbitalLine', 'orbitalProduction', 'launchCapacity', 'optimusTarget', 'optimusCapacity', 'optimusLine', 'optimusRamp', 'optimusRecall', 'terafabModule']);
    const late: number[] = [];
    for (const x of samples) {
      expect(x.w).not.toBeNull();
      expect(keys.has(x.w!.key)).toBe(true);
      if (x.w!.stalled) { expect(x.w!.advice).toBeTruthy(); continue; }
      expect(x.w!.daysLeft).not.toBeNull();
      const actual = d3 - x.day;
      if (actual <= 3 * DAYS_PER_YEAR) late.push(x.w!.daysLeft! / actual);
    }
    expect(late.length).toBeGreaterThan(8);
    for (const r of late) {
      expect(r).toBeGreaterThan(0.5);
      expect(r).toBeLessThan(2.5);
    }
    late.sort((a, b) => a - b);
    const med = late[Math.floor(late.length / 2)];
    expect(med).toBeGreaterThan(0.8);
    expect(med).toBeLessThan(1.25);
  });

  it('“停了”的两种：给算力卫星的运力份额为 0、Optimus 年产目标没设（停了的先说）', { timeout: 120_000 }, () => {
    const s = runDefault(1, 'reference', 2);
    expect(s.orbital.metrics.effectiveW).toBeLessThan(PHASE2_ORBITAL_COMPUTE_W);
    expect(s.optimus.perYear).toBeLessThan(PHASE2_OPTIMUS_PER_YEAR);
    s.optimus.targetPerYear = null;
    s.launch.manifest = { ...s.launch.manifest, orbitalCompute: 0, starlink: 1 };
    const w = phaseWait(s)!;
    expect(w.key).toBe('launchCapacity');
    expect(w.stalled).toBe(true);
    expect(w.daysLeft).toBeNull();
    expect(w.advice).toContain('份额是 0');
    s.launch.manifest = { ...s.launch.manifest, orbitalCompute: 1, starlink: 0 };
    const w2 = phaseWait(s)!;
    expect(w2.key).toBe('optimusTarget');
    expect(w2.stalled).toBe(true);
    expect(w2.advice).toContain('年产目标没设');
  });

  // 董事会按游戏日排时，参考线种子 1 的阶段三约每 0.76 分钟一个决策；改按现实分钟后约 0.99。
  // 模型发布仍按游戏日（R-36 拍板），补到 1 分钟以上留给 M5 拆“发布决策”与“模型更新”，所以这里只守住 0.9 这条线。
  it('阶段三默认玩家的决策间隔不再被定期事件挤到 0.9 分钟以下（参考线种子 1）', { timeout: 120_000 }, () => {
    let d3 = -1, dec3 = 0;
    const s = runDefault(1, 'reference', 4, (st) => {
      if (st.phase.current === 3 && d3 < 0) { d3 = st.day; dec3 = st.stats.decisionsAnswered; }
    });
    const minutes = (s.day - d3) / daysPerMinute(3);
    const decisions = s.stats.decisionsAnswered - dec3;
    expect(decisions).toBeGreaterThan(0);
    const per = minutes / decisions;
    expect(per).toBeGreaterThanOrEqual(0.9);
    expect(per).toBeLessThanOrEqual(2);
  });
});

// ============================================================================
// R-38：Boring 掩体的钱
// ============================================================================

describe('Boring 掩体的钱（R-38）', () => {
  it('项目卡与立项预览写对钱从哪来：掩体由 Boring 自己的现金付、不记在资本计划的线上；SpaceX 的项目记在线上', () => {
    const s = phase3();
    const p = startProject(s, 'lunarShelterTunnel', 1e5, null);
    expect(projectSelfFunded(s, p)).toBe(true);
    const v = selectProjects(s).find((x) => x.id === p.id)!;
    expect(v.selfFunded).toBe(true);
    expect(v.capexLine).toBeNull();
    expect(v.moneySource).toBe('Boring 自己的现金出钱，不受资本计划管');
    expect(previewStartProject(s, 'lunarShelterTunnel', 1e5, null).moneySource).toBe(v.moneySource);
    const q = s.projects.list.find((x) => x.status === 'active' && x.unit === 'launch')!;
    expect(projectSelfFunded(s, q)).toBe(false);
    const vq = selectProjects(s).find((x) => x.id === q.id)!;
    expect(vq.selfFunded).toBe(false);
    expect(vq.capexLine).not.toBeNull();
    expect(vq.moneySource).toContain('SpaceX 出钱，记在资本计划的「');
  });

  it('Boring 没钱：停工只记一次日志，项目卡和掩体卡写停工；用现有的关联交易注资后复工，也只记一次', () => {
    const s = phase3();
    const p = startProject(s, 'lunarShelterTunnel', 1e5, null);
    s.finance.pools.boring = 0;
    const logsOf = (word: string): number => s.events.log.filter((e) => e.text.includes(`「${p.label}」${word}`)).length;
    for (let i = 0; i < 5; i++) { stepProjects(s); s.day++; }
    expect(logsOf('缺钱停工')).toBe(1);
    expect(projectStalled(s, p)).toBe(true);
    expect(p.workDays).toBe(0);
    const card = selectProjects(s).find((x) => x.id === p.id)!;
    expect(card.stallText).toContain('Boring 的现金用完了');
    expect(card.stallText).toContain('掩体卡');
    const b = selectLunarTab(s).boring;
    expect(b.stalled).toBe(true);
    expect(b.cashUsd).toBe(0);
    expect(b.runwayDays).toBe(0);
    expect(b.dailyUsd).toBeGreaterThan(0);
    expect(b.topUpDays).toBe(BORING_CASH_TOPUP_DAYS);
    expect(b.topUpUsd).toBeCloseTo(b.dailyUsd * BORING_CASH_TOPUP_DAYS, 6);
    expect(b.transferUsd).not.toBeNull();
    // 掩体卡的注资按钮发的就是这条行动
    const r = applyAction(s, { type: 'relatedPartyTransfer', from: 'spacex', to: 'boring', usd: b.transferUsd!, kind: 'supply' });
    expect(r.ok).toBe(true);
    for (let i = 0; i < 3; i++) { stepProjects(s); s.day++; }
    expect(logsOf('复工')).toBe(1);
    expect(logsOf('缺钱停工')).toBe(1);
    expect(projectStalled(s, p)).toBe(false);
    expect(p.workDays).toBeGreaterThan(0);
    expect(selectProjects(s).find((x) => x.id === p.id)!.stallText).toBeNull();
    const after = selectLunarTab(s).boring;
    expect(after.stalled).toBe(false);
    expect(after.runwayDays!).toBeGreaterThan(BORING_CASH_WARN_DAYS);
    // 复工以后标记清掉（announced 不留下）
    expect(s.events.announced.includes(`stall:${p.id}`)).toBe(false);
  });

  it('掩体卡的现金天数：不到 BORING_CASH_WARN_DAYS 天时界面用警告色；没有在建的 Boring 项目时为 null', () => {
    const s = phase3();
    expect(selectLunarTab(s).boring.runwayDays).toBeNull();
    const p = startProject(s, 'lunarShelterTunnel', 1e5, null);
    const daily = selectLunarTab(s).boring.dailyUsd;
    s.finance.pools.boring = daily * 10;
    const b = selectLunarTab(s).boring;
    expect(b.runwayDays).toBeCloseTo(10, 9);
    expect(b.runwayDays!).toBeLessThan(b.warnDays);
    expect(b.warnDays).toBe(BORING_CASH_WARN_DAYS);
    p.status = 'cancelled';
    expect(selectLunarTab(s).boring.runwayDays).toBeNull();
  });

  it('砍掉停工中的项目：停工标记随之清掉', () => {
    const s = phase3();
    const p = startProject(s, 'lunarShelterTunnel', 1e5, null);
    s.finance.pools.boring = 0;
    stepProjects(s);
    expect(projectStalled(s, p)).toBe(true);
    expect(applyAction(s, { type: 'cancelProject', projectId: p.id }).ok).toBe(true);
    expect(projectStalled(s, p)).toBe(false);
    expect(s.events.announced.includes(`stall:${p.id}`)).toBe(false);
  });
});
