// M4 实现包 A（轨道）：质量配比扩展（σ_eff、晨昏轨道、芯片耐温、辐射老化、空间级芯片、规格档）、壳层容量与碰撞级联、
// 太阳风暴、主动离轨、批次合并上限、确定性、存档迁移，以及 256 个批次时在轨日步进的耗时。
// 别的包的接口在本工作树里还是桩：科技效果直接给 s.tech.effects / bonuses 赋值，空间级芯片直接给 s.chips.grade.space 赋值。

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

// 只验证 orbital 自己的逻辑：资本计划的额度换成“只看现金”（与 tests/orbital.test.ts 相同）。
vi.mock('../src/sim/economy', async (importOriginal) => {
  const m = await importOriginal<typeof import('../src/sim/economy')>();
  type S = Parameters<typeof m.trySpend>[0];
  type E = Parameters<typeof m.trySpend>[1];
  const trySpend = (s: S, e: E, usd: number): number => {
    if (!(usd > 0)) return 0;
    const pool = m.poolOf(s, e);
    const amt = Math.min(usd, s.finance.pools[pool]);
    s.finance.pools[pool] -= amt;
    return amt;
  };
  const trySpendExact = (s: S, e: E, usd: number): boolean => {
    if (!(usd > 0) || m.cashOf(s, e) < usd) return false;
    trySpend(s, e, usd);
    return true;
  };
  return { ...m, trySpend, trySpendExact, spendable: (s: S, e: E) => m.cashOf(s, e) };
});

import {
  CHIP_SPACE_GRADE_DOSE_FACTOR, DAYS_PER_YEAR, KESSLER_CASCADE_DAYS, KESSLER_DEORBIT_RESPONSE_SHARE, KESSLER_HARD_CAP_SLACK, MAX_COHORTS,
  SAT_DEGRADATION_PER_YEAR, SAT_DOSE_FACTOR_MAX, SAT_DOSE_FACTOR_MIN, SAT_HEAVY_BUS_MASS_SHARE, SAT_HEAVY_MASS_KG, SHELL_DEFS,
  SOLAR_STORM_RIDE_LOSS_SHARE, SOLAR_STORM_SAFE_DAYS, SOLAR_STORM_SAFE_OUTPUT_LOSS, TECH_SET,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { applyAction } from '../src/sim/actions';
import type { Decision } from '../src/sim/events';
import { loadableComputeKg } from '../src/sim/launch';
import {
  addCohort, applyShellHolds, busShareOf, currentSatTech, doseDecayFactor, equivalentDoseRadPerYear, heldCount, kesslerHazardPerYear,
  makeSolarStormDecision, manifestKg, resolveOrbitalDecision, satSpec, shellCapacity, shellUtilization, specEffectiveW, stepOrbital,
  summarizeOrbital, type SatDesign, type SatSpec, type ShellId,
} from '../src/sim/orbital';
import { defaultPolicy } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { techNode } from '../src/sim/tech';
import { advance } from '../src/sim/tick';
import { deserializeState } from '../src/save/codec';

const near = (a: number, b: number, rel = 1e-9): boolean => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

function newState(seed = 4242, phase = 1): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  s.phase.current = phase;
  return s;
}

/** 当前技术下、指定壳层（和设计改动）的单星规格。 */
function specFor(s: GameState, shell: ShellId, patch: Partial<SatDesign> = {}): SatSpec {
  return satSpec({ ...s.orbital.design, shell, ...patch }, currentSatTech(s));
}

/** 直接送 count 颗入轨（造星、入轨两本账一起记，质量守恒照样闭合）。 */
function deliver(s: GameState, count: number, spec: SatSpec): void {
  const kg = count * spec.massKg;
  s.orbital.cumBuiltKg += kg;
  s.launch.cum.deliveredKg.orbitalCompute += kg;
  addCohort(s, count, { ...spec });
  summarizeOrbital(s.orbital);
}

/** 放 count 颗进待发射清单（造星账一起记）。 */
function queue(s: GameState, count: number, spec: SatSpec): void {
  s.orbital.cumBuiltKg += count * spec.massKg;
  s.orbital.manifest.push({ count, spec: { ...spec } });
}

function runDays(s: GameState, n: number): void {
  for (let i = 0; i < n; i++) { stepOrbital(s); s.projects.completedToday.length = 0; s.day++; }
}

/** 在轨的账：两条质量守恒、各壳层颗数之和、硬上限、批次上限（与 invariants.ts 同式同容差）。 */
function expectBooks(s: GameState): void {
  const o = s.orbital, L = s.launch.cum;
  let inOrbit = 0;
  for (const k of o.cohorts) if (k.source === 'earth') inOrbit += k.count * k.spec.massKg;
  expect(near(o.cumBuiltKg, manifestKg(o) + L.deliveredKg.orbitalCompute + L.lostKg.orbitalCompute)).toBe(true);
  expect(near(L.deliveredKg.orbitalCompute, inOrbit + o.cumRemovedKg)).toBe(true);
  expect(near(o.shells.sso.sats + o.shells.dawnDusk.sats, o.metrics.satellites)).toBe(true);
  for (const id of ['sso', 'dawnDusk'] as const) expect(o.shells[id].sats).toBeLessThanOrEqual(shellCapacity(s, id) * KESSLER_HARD_CAP_SLACK * (1 + 1e-9));
  expect(o.cohorts.length).toBeLessThanOrEqual(MAX_COHORTS);
}

function openDecisions(s: GameState): Decision[] {
  return [s.events.pending, ...s.events.queue].filter((d): d is Decision => d !== null);
}

/** 节点的倍数（每个节点只有一个效果；检查键对得上）。 */
function nodeMul(id: string, key: string): number {
  const e = techNode(id)!.effects[0];
  expect(e.key).toBe(key);
  return e.mul!;
}

/** 三项配平设计的整星比功率（份额 ∝ 1 / 每 kg 能力，三个约束相等），W/kg。 */
function sigmaEff(s: GameState, shell: ShellId = 'sso'): number {
  const tech = currentSatTech(s);
  const unit = (p: number, r: number, c: number): SatDesign => ({ ...s.orbital.design, shell, panelShare: p, radiatorShare: r, computeShare: c });
  const p = 1 / satSpec(unit(1, 0, 0), tech).powerW, r = 1 / satSpec(unit(0, 1, 0), tech).heatW, c = 1 / satSpec(unit(0, 0, 1), tech).chipW;
  const sum = p + r + c;
  const x = satSpec(unit(p / sum, r / sum, c / sum), tech);
  return specEffectiveW(x) / x.massKg;
}

describe('5.1 整星比功率 σ_eff', () => {
  it('三组技术组合：起点 61.7、阶段一末（rosaFlex）70.6、阶段二末 103.5 W/kg（容差 ±0.5 W/kg：设计里的数是手算取整的）', () => {
    const s0 = newState();
    const s1 = cloneState(s0);
    s1.tech.effects.satPanelWPerKg = nodeMul('rosaFlex', 'satPanelWPerKg');
    const s2 = cloneState(s0);
    s2.tech.effects.satPanelWPerKg = nodeMul('rosaFlex', 'satPanelWPerKg') * nodeMul('thinFilmArray', 'satPanelWPerKg');
    s2.tech.effects.satRadiatorKgPerM2 = nodeMul('heatPipePanel', 'satRadiatorKgPerM2') * nodeMul('filmRadiator', 'satRadiatorKgPerM2');
    s2.tech.bonuses.satRadiatorTempGainK = TECH_SET.spaceChipTempGainK;
    s2.tech.effects.satComputeWPerKg = nodeMul('radHard', 'satComputeWPerKg');
    const got = [sigmaEff(s0), sigmaEff(s1), sigmaEff(s2)];
    const want = [61.7, 70.6, 103.5];
    for (let i = 0; i < 3; i++) expect(Math.abs(got[i] - want[i]), `组合 ${i}: ${got[i]}`).toBeLessThan(0.5);
    // 与设计 5.1 的闭式逐项一致：σ = (1 − 平台占比) / (1/(p·可用·sunGain) + ρ/F + 1/c)，F = 2εσT⁴
    const t = currentSatTech(s2), E = START.engineering;
    const F = 2 * t.emissivity * 5.670374419e-8 * t.radiatorTempK ** 4;
    const closed = (1 - busShareOf('ai1')) / (1 / (t.panelWPerKg * t.powerAvailability) + t.radiatorKgPerM2 / F + 1 / t.computeWPerKg);
    expect(near(got[2], closed, 1e-12)).toBe(true);
    expect(t.radiatorTempK).toBe(E.radiatorTempAi1.value + TECH_SET.spaceChipTempGainK);
    // 晨昏轨道：发电 × 1.15，配平后比功率更高（设计说“≈ 115”，按这里的配平是 112 左右）
    const dd = sigmaEff(s2, 'dawnDusk');
    expect(dd).toBeGreaterThan(got[2] * 1.05);
    expect(dd).toBeLessThan(got[2] * SHELL_DEFS.dawnDusk.sunGain);
  });

  it('芯片耐温：板温加 25 K 与散热板面密度乘 (330/355)⁴ 的单星散热能力相同（相对误差 < 1e-12）；spaceChip 节点现在给的就是这个倍数', () => {
    const s = newState();
    const T0 = START.engineering.radiatorTempAi1.value, dT = TECH_SET.spaceChipTempGainK;
    const a = cloneState(s), b = cloneState(s);
    a.tech.effects.satRadiatorKgPerM2 = (T0 / (T0 + dT)) ** 4;
    b.tech.bonuses.satRadiatorTempGainK = dT;
    const ha = satSpec(a.orbital.design, currentSatTech(a)).heatW, hb = satSpec(b.orbital.design, currentSatTech(b)).heatW;
    expect(Math.abs(ha / hb - 1)).toBeLessThan(1e-12);
    expect(satSpec(b.orbital.design, currentSatTech(b)).radiatorTempK).toBe(T0 + dT);
    // M4-G：spaceChip 节点改成直接给板温加成（设计 8.3），不再给面密度倍数
    expect(techNode('spaceChip')!.effects).toEqual([{ key: 'satRadiatorTempGainK', add: dT }]);
  });

  it('整星比功率读数 = 有效功率 / 在轨质量；默认壳层的发电与改造前逐位相同（sunGain = 1）', () => {
    const s = newState(11, 2);
    const x = specFor(s, 'sso');
    deliver(s, 50, x);
    expect(s.orbital.metrics.specificPowerWPerKg).toBe(s.orbital.metrics.effectiveW / s.orbital.metrics.massKg);
    const t = currentSatTech(s);
    expect(x.powerW).toBe(x.panelKg * t.panelWPerKg * 1 * t.powerAvailability);
    expect(specFor(s, 'dawnDusk').powerW / x.powerW).toBeCloseTo(SHELL_DEFS.dawnDusk.sunGain, 12);
  });
});

describe('5.1 辐射老化与空间级芯片', () => {
  it('默认情形（sso、标准芯片、没有加固）：阶段一、二的退化都与原式逐位相同，累计超额剂量恒为 0', () => {
    for (const phase of [1, 2]) {
      const s = newState(5, phase);
      const x = specFor(s, 'sso');
      expect(x.radiationRadPerYear).toBe(START.engineering.leoDosePerYearSso.value);
      expect(equivalentDoseRadPerYear(x)).toBe(START.engineering.leoDosePerYearSso.value);
      deliver(s, 1000, x);
      const rate = SAT_DEGRADATION_PER_YEAR / DAYS_PER_YEAR;
      let ref = 1000, removed = 0;
      for (let d = 0; d < 2 * DAYS_PER_YEAR; d++) {
        stepOrbital(s); s.day++;
        const dc = ref * rate; ref -= dc; removed += dc * x.massKg;
      }
      expect(s.orbital.cohorts[0].count, `阶段 ${phase}`).toBe(ref);
      expect(s.orbital.cohorts[0].cumDoseRad).toBe(0);
      expect(s.orbital.cumRemovedKg).toBe(removed);
      expectBooks(s);
    }
  });

  it('更脏的壳层衰减更快；抗辐射加固、空间级芯片让衰减变慢（5 年）', () => {
    const run = (shell: ShellId, hard: number, space: number): GameState => {
      const s = newState(6, 2);
      s.tech.effects.satRadHardening = hard;
      const x = specFor(s, shell);
      x.spaceGradeShare = space;
      deliver(s, 1000, x);
      runDays(s, 5 * DAYS_PER_YEAR);
      expectBooks(s);
      return s;
    };
    const n = (s: GameState): number => s.orbital.cohorts[0].count;
    const base = run('sso', 1, 0), dirty = run('dawnDusk', 1, 0), dirtyHard = run('dawnDusk', 2, 0), dirtySpace = run('dawnDusk', 1, 1);
    const ssoHard = run('sso', 2, 0), ssoSpace = run('sso', 1, 1);
    expect(n(dirty)).toBeLessThan(n(dirtyHard));
    expect(n(dirtyHard)).toBeLessThan(n(base));
    expect(n(dirtySpace)).toBeGreaterThan(n(base)); // 450 × 0.2 = 90 rad/yr，低于基线 150
    expect(n(ssoHard)).toBeGreaterThan(n(base));
    expect(n(ssoSpace)).toBeGreaterThan(n(ssoHard)); // 150 × 0.2 = 30 < 75
    // 晨昏轨道的超额剂量：(450 − 150) rad/yr × 5 年
    const ex = START.engineering.leoDosePerYearSso.value * (SHELL_DEFS.dawnDusk.doseMul - 1) * 5;
    expect(dirty.orbital.cohorts[0].cumDoseRad).toBeCloseTo(ex, 6);
    expect(equivalentDoseRadPerYear(dirtySpace.orbital.cohorts[0].spec)).toBeCloseTo(START.engineering.leoDosePerYearSso.value * SHELL_DEFS.dawnDusk.doseMul * CHIP_SPACE_GRADE_DOSE_FACTOR, 9);
    // 倍数有界
    expect(doseDecayFactor(0)).toBe(1);
    expect(doseDecayFactor(1e9)).toBe(SAT_DOSE_FACTOR_MAX);
    expect(doseDecayFactor(-1e9)).toBe(SAT_DOSE_FACTOR_MIN);
  });

  it('与芯片包的约定：领芯片前的 grade.space 决定该星的空间级份额（领到的里空间级 = min(领之前的空间级库存, 领到的)）', () => {
    const s = newState(9, 1);
    s.orbital.lineCapacityPerYear = DAYS_PER_YEAR; s.orbital.productionPerYear = DAYS_PER_YEAR; // 每天一颗
    s.chips.split = { ground: 0, orbital: 1 };
    s.chips.inventoryW += 1e10;
    const need = specFor(s, 'sso').chipW;
    s.chips.grade.space = 0.4 * need;
    runDays(s, 1);
    expect(s.orbital.manifest.length).toBe(1);
    expect(s.orbital.manifest[0].spec.spaceGradeShare).toBeCloseTo(0.4, 12);
    s.chips.grade.space = 10 * need;
    runDays(s, 1);
    // 第二颗全是空间级：同结构合并，份额按颗数加权 (0.4 + 1) / 2
    expect(s.orbital.manifest[0].count).toBe(2);
    expect(s.orbital.manifest[0].spec.spaceGradeShare).toBeCloseTo(0.7, 12);
    expect(s.orbital.stagedSpaceChipW).toBeLessThanOrEqual(s.orbital.stagedChipW + 1e-9);
    // 没有空间级库存时份额为 0（阶段一的默认）
    const t = newState(9, 1);
    t.orbital.lineCapacityPerYear = DAYS_PER_YEAR; t.orbital.productionPerYear = DAYS_PER_YEAR;
    t.chips.split = { ground: 0, orbital: 1 }; t.chips.inventoryW += 1e10;
    runDays(t, 3);
    expect(t.orbital.manifest[0].spec.spaceGradeShare).toBe(0);
    expect(t.orbital.stagedSpaceChipW).toBe(0);
  });
});

describe('5.1 规格档与壳层（行动）', () => {
  const build = (s: GameState, days: number): void => {
    s.orbital.lineCapacityPerYear = DAYS_PER_YEAR; s.orbital.productionPerYear = DAYS_PER_YEAR;
    s.chips.split = { ground: 0, orbital: 1 }; s.chips.inventoryW += 1e12;
    s.finance.pools.spacex += 1e12;
    runDays(s, days);
  };

  it('阶段一：换规格、换壳层、离轨都返回 blocked，状态不变', () => {
    const s = newState(3, 1);
    const before = JSON.stringify(s);
    for (const a of [
      { type: 'setSatelliteSizeClass', sizeClass: 'heavy' }, { type: 'setSatelliteShell', shell: 'dawnDusk' }, { type: 'deorbitCohort', cohortId: 'c1' },
    ] as const) {
      const r = applyAction(s, a);
      expect(r.ok ? 'ok' : r.code, a.type).toBe('blocked');
    }
    expect(JSON.stringify(s)).toBe(before);
  });

  it('阶段二：重型卫星只影响之后造的；质量与平台占比按规格档，领的芯片与单星芯片功率一致', () => {
    const s = newState(3, 2);
    build(s, 1);
    expect(s.orbital.manifest[0].spec.massKg).toBe(s.orbital.design.massKg);
    const ai1Kg = s.orbital.design.massKg;
    expect(applyAction(s, { type: 'setSatelliteSizeClass', sizeClass: 'heavy' }).ok).toBe(true);
    expect(s.orbital.design.massKg).toBe(SAT_HEAVY_MASS_KG);
    expect(s.orbital.manifest[0].spec.massKg).toBe(ai1Kg); // 已造好的不变
    const chips0 = s.chips.cumInstalledW, staged0 = s.orbital.stagedChipW;
    build(s, 1);
    const heavy = s.orbital.manifest[s.orbital.manifest.length - 1].spec;
    expect(heavy.massKg).toBe(SAT_HEAVY_MASS_KG);
    expect(heavy.busKg).toBe(SAT_HEAVY_MASS_KG * SAT_HEAVY_BUS_MASS_SHARE);
    expect(near(s.chips.cumInstalledW - chips0 + staged0 - s.orbital.stagedChipW, heavy.chipW, 1e-12)).toBe(true);
    expect(heavy.chipW / specFor(newState(3, 2), 'sso').chipW).toBeCloseTo((SAT_HEAVY_MASS_KG * (1 - SAT_HEAVY_BUS_MASS_SHARE)) / (ai1Kg * (1 - busShareOf('ai1'))), 12);
    expectBooks(s);
  });

  it('阶段二：换壳层只影响之后造的卫星，规格记下壳层（发电 × sunGain、年剂量 × doseMul）', () => {
    const s = newState(3, 2);
    build(s, 1);
    expect(applyAction(s, { type: 'setSatelliteShell', shell: 'dawnDusk' }).ok).toBe(true);
    build(s, 1);
    const [a, b] = s.orbital.manifest;
    expect([a.spec.shell, b.spec.shell]).toEqual(['sso', 'dawnDusk']);
    expect(b.spec.powerW / a.spec.powerW).toBeCloseTo(SHELL_DEFS.dawnDusk.sunGain, 12);
    expect(b.spec.radiationRadPerYear / a.spec.radiationRadPerYear).toBeCloseTo(SHELL_DEFS.dawnDusk.doseMul, 12);
  });

  it('主动离轨：整批移走，质量记进移除量，两条质量守恒照样闭合；没有这个批次返回 notFound', () => {
    const s = newState(8, 2);
    deliver(s, 300, specFor(s, 'sso'));
    deliver(s, 200, specFor(s, 'dawnDusk'));
    const id = s.orbital.cohorts.find((k) => k.shell === 'dawnDusk')!.id;
    const removed0 = s.orbital.cumRemovedKg;
    expect(applyAction(s, { type: 'deorbitCohort', cohortId: 'nope' })).toMatchObject({ ok: false, code: 'notFound' });
    expect(applyAction(s, { type: 'deorbitCohort', cohortId: id }).ok).toBe(true);
    expect(s.orbital.cohorts.some((k) => k.id === id)).toBe(false);
    expect(s.orbital.shells.dawnDusk.sats).toBe(0);
    expect(s.orbital.cumRemovedKg - removed0).toBeCloseTo(200 * specFor(s, 'dawnDusk').massKg, 3);
    expectBooks(s);
    runDays(s, 30);
    expectBooks(s);
  });
});

describe('5.2 壳层容量、碰撞级联（只影响一个壳层）、硬上限', () => {
  /** sso 利用率 0.9（级联风险调高 50 倍以便很快触发），dawnDusk 一小批（加固到恰好基线剂量，超额为 0），sso 有 10 颗在等发射。 */
  function crowded(seed = 21): { s: GameState; ddSpec: SatSpec } {
    const s = newState(seed, 2);
    const sso = specFor(s, 'sso');
    s.tech.effects.satRadHardening = SHELL_DEFS.dawnDusk.doseMul;
    const dd = specFor(s, 'dawnDusk');
    s.tech.effects.satRadHardening = 1;
    expect(equivalentDoseRadPerYear(dd)).toBe(START.engineering.leoDosePerYearSso.value);
    deliver(s, 0.9 * SHELL_DEFS.sso.capacitySats, sso);
    deliver(s, 1000, dd);
    queue(s, 10, sso);
    s.tech.effects.kesslerRisk = 50;
    return { s, ddSpec: dd };
  }

  function runUntilCascade(s: GameState, maxDays = 400): void {
    for (let i = 0; i < maxDays && !s.orbital.kessler.cascadeActive; i++) runDays(s, 1);
    expect(s.orbital.kessler.cascadeActive).toBe(true);
  }

  it('利用率与年风险：警戒线以下为 0，以上按利用率²、碎片指数、kesslerRisk 走；容量吃 shellCapacity', () => {
    const s = newState(1, 2);
    deliver(s, 0.5 * SHELL_DEFS.sso.capacitySats, specFor(s, 'sso'));
    expect(shellUtilization(s, 'sso')).toBeCloseTo(0.5, 12);
    expect(kesslerHazardPerYear(s, 'sso')).toBe(0);
    deliver(s, 0.3 * SHELL_DEFS.sso.capacitySats, specFor(s, 'sso'));
    const h = kesslerHazardPerYear(s, 'sso');
    expect(h).toBeGreaterThan(0);
    s.orbital.shells.sso.debrisIndex = 1;
    expect(kesslerHazardPerYear(s, 'sso')).toBeCloseTo(2 * h, 12);
    s.tech.effects.shellCapacity = 2;
    expect(shellCapacity(s, 'sso')).toBe(2 * SHELL_DEFS.sso.capacitySats);
    expect(kesslerHazardPerYear(s, 'sso')).toBe(0); // 利用率 0.4
  });

  it('级联：只在一个壳层；该壳层加速损失、交付暂停（扣在 held，launch 装不到）；另一个壳层逐位照常；到期自动恢复', () => {
    const { s, ddSpec } = crowded();
    runUntilCascade(s);
    s.tech.effects.kesslerRisk = 0; // 不再触发第二次级联（上面调高了 50 倍）
    const o = s.orbital;
    expect(o.kessler.shell).toBe('sso');
    expect(o.shells.sso.debrisIndex).toBeGreaterThan(0);
    expect(o.shells.dawnDusk.debrisIndex).toBe(0);
    const d = openDecisions(s).find((x) => x.kind === 'kesslerCascade')!;
    expect(d.ref).toBe('sso');
    expect(d.defaultOptionId).toBe('ride');
    expect(heldCount(o)).toBe(10);
    expect(loadableComputeKg(s, 1e9)).toBe(0);
    expectBooks(s);
    // 之后 30 天：dawnDusk 批次按基础退化逐位照常，sso 批次多损失
    const ddK = o.cohorts.find((k) => k.shell === 'dawnDusk')!, ssoK = o.cohorts.find((k) => k.shell === 'sso')!;
    let ref = ddK.count;
    const sso0 = ssoK.count;
    const rate = SAT_DEGRADATION_PER_YEAR / DAYS_PER_YEAR;
    for (let i = 0; i < 30; i++) { runDays(s, 1); ref -= ref * rate; }
    expect(ddK.count).toBe(ref);
    expect(ddK.spec.radiationRadPerYear).toBe(ddSpec.radiationRadPerYear);
    expect(1 - ssoK.count / sso0).toBeGreaterThan(30 * rate * 3);
    expect(o.kessler.lossRatePerYear).toBeGreaterThan(0);
    // 到期：自动结束，扣下的放回 manifest
    runDays(s, KESSLER_CASCADE_DAYS);
    expect(o.kessler).toEqual({ cascadeActive: false, untilDay: -1, lossRatePerYear: 0, shell: null });
    expect(heldCount(o)).toBe(0);
    expect(loadableComputeKg(s, 1e9)).toBeGreaterThan(0);
    expectBooks(s);
  });

  it('级联决策“清出最旧的卫星”：该壳层最旧的约两成离轨，利用率与之后的损失率下降，质量守恒', () => {
    const { s } = crowded();
    runUntilCascade(s);
    const d = openDecisions(s).find((x) => x.kind === 'kesslerCascade')!;
    const sats0 = s.orbital.shells.sso.sats, rate0 = s.orbital.kessler.lossRatePerYear;
    expect(resolveOrbitalDecision(s, d, 'deorbit')).toEqual({ ok: true });
    expect(s.orbital.shells.sso.sats / sats0).toBeCloseTo(1 - KESSLER_DEORBIT_RESPONSE_SHARE, 9);
    expectBooks(s);
    runDays(s, 1);
    expect(s.orbital.kessler.lossRatePerYear).toBeLessThan(rate0 * (1 - KESSLER_DEORBIT_RESPONSE_SHARE * 0.9));
  });

  it('级联决策“改投另一个壳层”：设计改投晨昏轨道，等发射的卫星按新壳层换算后立刻能发射', () => {
    const { s } = crowded();
    runUntilCascade(s);
    const d = openDecisions(s).find((x) => x.kind === 'kesslerCascade')!;
    const p0 = s.orbital.held[0].spec.powerW;
    expect(resolveOrbitalDecision(s, d, 'redirect')).toEqual({ ok: true });
    expect(s.orbital.design.shell).toBe('dawnDusk');
    expect(heldCount(s.orbital)).toBe(0);
    const m = s.orbital.manifest[s.orbital.manifest.length - 1];
    expect(m.spec.shell).toBe('dawnDusk');
    expect(m.spec.powerW / p0).toBeCloseTo(SHELL_DEFS.dawnDusk.sunGain, 12);
    expect(loadableComputeKg(s, 1e9)).toBeGreaterThan(0);
    expectBooks(s);
  });

  it('默认选项“等它过去”什么也不改；认不出的决策引用也什么都不做', () => {
    const { s } = crowded();
    runUntilCascade(s);
    const d = openDecisions(s).find((x) => x.kind === 'kesslerCascade')!;
    const before = JSON.stringify(s.orbital);
    expect(resolveOrbitalDecision(s, d, 'ride')).toEqual({ ok: true });
    expect(resolveOrbitalDecision(s, { ...d, ref: null }, 'deorbit')).toEqual({ ok: true });
    expect(JSON.stringify(s.orbital)).toBe(before);
  });

  it('硬上限：壳层在轨颗数到容量 × 余量后，多的待发射卫星扣在地面；容量提高后放回', () => {
    const s = newState(2, 2);
    const x = specFor(s, 'sso');
    const hardCap = SHELL_DEFS.sso.capacitySats * KESSLER_HARD_CAP_SLACK;
    deliver(s, hardCap - 5, x);
    queue(s, 20, x);
    queue(s, 7, specFor(s, 'dawnDusk'));
    applyShellHolds(s);
    const inManifest = (id: ShellId): number => s.orbital.manifest.filter((m) => m.spec.shell === id).reduce((a, m) => a + m.count, 0);
    expect(inManifest('sso')).toBe(5);
    expect(inManifest('dawnDusk')).toBe(7);
    expect(heldCount(s.orbital)).toBe(15);
    expectBooks(s);
    s.tech.effects.shellCapacity = 2;
    applyShellHolds(s);
    expect(inManifest('sso')).toBe(20);
    expect(heldCount(s.orbital)).toBe(0);
    expectBooks(s);
  });
});

describe('太阳风暴', () => {
  it('“收拢”（默认）：之后几天在轨算力打折、不损失卫星，到期恢复；“照常运行”：每批损失一小部分，质量守恒', () => {
    const s = newState(13, 2);
    deliver(s, 500, specFor(s, 'sso'));
    const d = { ...makeSolarStormDecision(), id: 'dx', openedDay: s.day } as Decision;
    expect(d.defaultOptionId).toBe('safe');
    const safe = cloneState(s);
    expect(resolveOrbitalDecision(safe, d, 'safe')).toEqual({ ok: true });
    const n0 = safe.orbital.metrics.satellites;
    runDays(safe, 1);
    const m = safe.orbital.metrics;
    expect(m.availability).toBe(1 - SOLAR_STORM_SAFE_OUTPUT_LOSS);
    let eff = 0;
    for (const k of safe.orbital.cohorts) eff += k.count * specEffectiveW(k.spec);
    expect(near(m.effectiveW, eff * m.availability)).toBe(true);
    expect(m.specificPowerWPerKg).toBe(eff / m.massKg); // 比功率不乘出力系数
    expect(m.satellites / n0).toBeCloseTo(1 - SAT_DEGRADATION_PER_YEAR / DAYS_PER_YEAR, 12);
    runDays(safe, SOLAR_STORM_SAFE_DAYS);
    expect(safe.orbital.metrics.availability).toBe(1);
    expectBooks(safe);

    const ride = cloneState(s);
    expect(resolveOrbitalDecision(ride, d, 'ride')).toEqual({ ok: true });
    expect(ride.orbital.metrics.satellites / s.orbital.metrics.satellites).toBeCloseTo(1 - SOLAR_STORM_RIDE_LOSS_SHARE, 12);
    expect(ride.orbital.metrics.availability).toBe(1);
    expectBooks(ride);
  });

  it('阶段二有卫星在轨时会出现（每周抽 orbit 流）；阶段一不出现，也不抽 orbit 流', () => {
    const s = newState(17, 2);
    deliver(s, 500, specFor(s, 'sso'));
    runDays(s, 10 * DAYS_PER_YEAR);
    expect(openDecisions(s).filter((d) => d.kind === 'solarStorm').length).toBeGreaterThan(0);
    const p1 = newState(17, 1);
    deliver(p1, 500, specFor(p1, 'sso'));
    const rng0 = p1.rng.orbit;
    runDays(p1, 2 * DAYS_PER_YEAR);
    expect(openDecisions(p1).some((d) => d.kind === 'solarStorm' || d.kind === 'kesslerCascade')).toBe(false);
    expect(p1.rng.orbit).toBe(rng0);
  });
});

describe('批次合并（R-15）与确定性', () => {
  it(`批次数不超过 ${MAX_COHORTS}：合并保持颗数、质量、发电、有效功率与算力的合计（约束不同的批次也守恒）`, () => {
    const s = newState(19, 2);
    let n = 0, mass = 0, power = 0, eff = 0, flops = 0, heat = 0, chip = 0;
    for (let i = 0; i < 400; i++) {
      // 发电受限与散热受限的设计交替，份额每次略有不同，结构各不相同
      const j = i * 1e-4;
      const patch = i % 2 === 0 ? { panelShare: 0.3 + j, radiatorShare: 0.4, computeShare: 0.3 - j } : { panelShare: 0.5 + j, radiatorShare: 0.2, computeShare: 0.3 - j };
      const x = specFor(s, i % 3 === 0 ? 'dawnDusk' : 'sso', patch);
      x.flopsPerJ *= 1 + (i % 7) * 0.05;
      const c = 10 + (i % 5);
      deliver(s, c, x);
      const e = specEffectiveW(x);
      n += c; mass += c * x.massKg; power += c * x.powerW; eff += c * e; flops += c * e * x.flopsPerJ; heat += c * x.heatW; chip += c * x.chipW;
      expect(s.orbital.cohorts.length).toBeLessThanOrEqual(MAX_COHORTS);
    }
    const m = s.orbital.metrics;
    expect(s.orbital.cohorts.length).toBe(MAX_COHORTS);
    expect(near(m.satellites, n)).toBe(true);
    expect(near(m.massKg, mass)).toBe(true);
    expect(near(m.powerW, power)).toBe(true);
    expect(near(m.effectiveW, eff)).toBe(true);
    expect(near(m.flops, flops)).toBe(true);
    expect(m.heatW).toBeLessThanOrEqual(heat * (1 + 1e-12));
    expect(m.chipW).toBeLessThanOrEqual(chip * (1 + 1e-12));
    for (const k of s.orbital.cohorts) expect(specEffectiveW(k.spec)).toBeLessThanOrEqual(Math.min(k.spec.powerW, k.spec.heatW, k.spec.chipW));
    expectBooks(s);
  });

  it('同一状态推进两次逐位相同（含级联、风暴、扣放、合并）', () => {
    const mk = (): GameState => {
      const s = newState(23, 2);
      s.tech.effects.kesslerRisk = 20;
      deliver(s, 0.85 * SHELL_DEFS.sso.capacitySats, specFor(s, 'sso'));
      deliver(s, 3000, specFor(s, 'dawnDusk'));
      queue(s, 50, specFor(s, 'sso'));
      return s;
    };
    const a = mk(), b = mk();
    runDays(a, 3 * DAYS_PER_YEAR); runDays(b, 3 * DAYS_PER_YEAR);
    expect(JSON.stringify(a.orbital)).toBe(JSON.stringify(b.orbital));
    expect(a.rng.orbit).toBe(b.rng.orbit);
    expect(JSON.stringify(openDecisions(a))).toBe(JSON.stringify(openDecisions(b)));
    expectBooks(a);
  });
});

describe('阶段一与存档', () => {
  it('阶段一（默认策略 900 天）：不抽 orbit 流、不级联、不扣卫星，比功率读数有值，不变量全程成立', () => {
    const s = createInitialState(3);
    const rng0 = s.rng.orbit;
    advance(s, 900, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    expect(s.phase.current).toBe(1);
    expect(s.rng.orbit).toBe(rng0);
    expect(s.orbital.kessler.cascadeActive).toBe(false);
    expect(s.orbital.held).toEqual([]);
    expect(s.orbital.metrics.availability).toBe(1);
    expect(s.orbital.metrics.specificPowerWPerKg).toBeGreaterThan(40);
    expect(s.orbital.cohorts.length).toBeLessThan(MAX_COHORTS);
  });

  it('第 4 版存档迁移：规格补 sso 年剂量、壳层、空间级份额 0；新字段取初值；比功率按存档时的 metrics 算', () => {
    const text = readFileSync(new URL('./fixtures/save-v4.json', import.meta.url), 'utf8');
    const r = deserializeState(text);
    if (!r.ok) throw new Error(r.error);
    const o = r.state.orbital;
    for (const k of o.cohorts) {
      expect([k.spec.radiationRadPerYear, k.spec.shell, k.spec.spaceGradeShare]).toEqual([START.engineering.leoDosePerYearSso.value, 'sso', 0]);
    }
    expect([o.held, o.stagedSpaceChipW, o.stormSafeUntilDay, o.cumRemovedMoonKg, o.metrics.availability]).toEqual([[], 0, -1, 0, 1]);
    expect(o.kessler.shell).toBeNull();
    expect(o.metrics.specificPowerWPerKg).toBe(o.metrics.massKg > 0 ? o.metrics.effectiveW / o.metrics.massKg : 0);
  });
});

describe('性能', () => {
  it(`${MAX_COHORTS} 个批次时在轨日步进 < 50 μs（打印实测值）`, () => {
    const s = newState(29, 2);
    for (let i = 0; i < MAX_COHORTS; i++) {
      const j = i * 1e-4;
      const x = specFor(s, i % 2 === 0 ? 'sso' : 'dawnDusk', { panelShare: 0.4 + j, radiatorShare: 0.3, computeShare: 0.3 - j });
      if (i % 4 === 0) x.spaceGradeShare = 0.5;
      deliver(s, 100, x);
    }
    expect(s.orbital.cohorts.length).toBe(MAX_COHORTS);
    runDays(s, 200); // 预热
    const days = 3000;
    const t0 = performance.now();
    runDays(s, days);
    const us = ((performance.now() - t0) * 1000) / days;
    console.log(`在轨日步进（${s.orbital.cohorts.length} 个批次）：${us.toFixed(2)} μs/天`);
    expect(us).toBeLessThan(50);
  });
});
