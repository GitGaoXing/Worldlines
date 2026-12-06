// M4 实现包 L（调度方 R-17）：阶段三的太阳能发电卫星（SPS）与 moonMassShare 的新口径。
// 阶段一、二不生效、行动被拒且说明原因；START 的 1978 参考系统自洽；SPS 套件的规格；套件 → 装配 → 发电 → 波束 → 整流天线封顶 → 自用 →
// 售出封顶、收入入账；套件优先装载、物料扣下与物料仓至少留一件；GEO 槽位用满；投射按“当天要的物料”配比；整条 tick 里两条质量链逐天成立、
// 只投射不装配时份额不涨、装配后上升、套件一直排在整星前面；自用抵电费；门槛与卡尔达舍夫含 SPS 与月面电源；阶段三中途存档往返；
// 存档迁移的默认值、findJsonHazard 与不变量能抓住的错。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_YEAR, LUNAR_DEPOT_BUFFER_DAYS, LUNAR_PANEL_W_PER_KG, LUNAR_RADIATOR_KG_PER_M2, PHASE3_MOON_MASS_SHARE, PHASE3_SPACE_POWER_W,
  PROJECT_TEMPLATES, RECTENNA_COST_PER_W, SPS_ARRAY_DEGRADATION_PER_YEAR, SPS_GEO_COLLISION_LOSS_PER_YEAR, SPS_GEO_ECLIPSE_AVAILABILITY,
  SPS_GEO_SPACING_M, SPS_KIT_MODULE_KG, SPS_POWER_PRICE_FACTOR, SPS_TX_MASS_FACTOR, SPS_TX_RADIATOR_TEMP_K, SPS_TX_USD_PER_W,
  SPS_WORLD_AI_SHARE_MAX, type ProjectTemplateId,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { applyAction, validateShape } from '../src/sim/actions';
import { playerKardashev, playerPowerW } from '../src/sim/derived';
import { stepGround } from '../src/sim/ground';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { moonMassShare, playerSpacePowerW, stepLunar } from '../src/sim/lunar';
import {
  currentSatTech, initDepot, initMassDay, kitStructureKg, moonCohortTotals, moonKitSpec, stepOrbital, type MoonKg, type SatSpec,
} from '../src/sim/orbital';
import { phaseComplete, phaseThresholds } from '../src/sim/phases';
import { GEO_RADIUS_M, GEO_RING_CIRCUMFERENCE_M, kardashev, radiatorCapacityW } from '../src/sim/physics';
import { defaultPolicy } from '../src/sim/policy';
import { stepProjects, templateCostUsd } from '../src/sim/projects';
import { selectProjectTemplates } from '../src/sim/selectors';
import {
  addSpsBatch, checkSpsInvariants, initSps, rectennaAreaM2, SPS_ETA_GRID, SPS_ETA_GROUND, SPS_ETA_SPACE, SPS_GEO_CAPACITY_W, SPS_GEO_SLOTS,
  SPS_HEAT_PER_W, SPS_KIT_KG_PER_W, SPS_MODULE_NEED, SPS_MODULE_W, SPS_NEED_PER_W, SPS_PRICE_USD_PER_W_YEAR, spsKitSpec, stepSpsPower,
} from '../src/sim/sps';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { deserializeState, serializeState } from '../src/save/codec';

const json = (x: unknown): string => JSON.stringify(x);
const near = (a: number, b: number, rel = 1e-9): boolean => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
const E = START.engineering;
/** 一天的在轨损失率（太阳阵退化 + GEO 碰撞）。 */
const LOSS_PER_DAY = (SPS_ARRAY_DEGRADATION_PER_YEAR + SPS_GEO_COLLISION_LOSS_PER_YEAR) / DAYS_PER_YEAR;
/** 一件套件装配要的月面物料合计，kg。 */
const MODULE_MOON_KG = SPS_MODULE_NEED.panel + SPS_MODULE_NEED.radiator + SPS_MODULE_NEED.structure;
/** 年建造量：每天 n 件。 */
const perDay = (n: number): number => n * SPS_MODULE_W * DAYS_PER_YEAR;
/** 装配好的规格（与 orbital 内部的 assembledSpec 同式）。 */
const assembled = (k: SatSpec): SatSpec => ({ ...k, kit: false, massKg: k.panelKg + k.radiatorKg + k.computeKg + k.busKg });
const kindOf = (x: SatSpec): string => (x.sps === true ? 'sps' : x.kit ? 'kit' : 'sat');

/** 阶段三的开局（只推进在轨模块用）：钱、芯片都充足；卫星产线停着（只看 SPS），需要时由测试打开。 */
function rig(): GameState {
  const s = createInitialState(1, { worldLine: 'reference' });
  s.phase.current = 3;
  s.phase.enteredDay[2] = 0;
  s.phase.enteredDay[3] = 0;
  s.orbital.lineCapacityPerYear = 0;
  s.orbital.productionPerYear = 0;
  s.chips.inventoryW = 1e12;
  s.chips.grade = { standard: 1e12, space: 0 };
  s.chips.reserved = { ground: 0, orbital: 0 };
  s.chips.split = { ground: 0.5, orbital: 0.5 };
  s.finance.pools.spacex = 1e15;
  s.finance.budget.shared = 1e15;
  return s;
}

/** 今天月面投射上轨道的物料（lunar 的发件箱与两个累计一起记，月球质量链照样闭合）。 */
function throwKg(s: GameState, kg: MoonKg): void {
  s.lunar.today.toOrbitKg = { ...kg };
  const t = kg.panel + kg.radiator + kg.structure;
  s.lunar.cum.launchedKg += t;
  s.lunar.cum.builtKg += t;
}

/** 今天投射上轨道 n 件 SPS 套件要的物料。 */
const throwSps = (s: GameState, n: number): void =>
  throwKg(s, { panel: n * SPS_MODULE_NEED.panel, radiator: n * SPS_MODULE_NEED.radiator, structure: n * SPS_MODULE_NEED.structure });

/** 今天把清单头部 kg 这么多送上轨道（launch 的当天量与累计一起记）。 */
function deliverKg(s: GameState, kg: number): void {
  s.launch.today.deliveredKg.orbitalCompute = kg;
  s.launch.cum.deliveredKg.orbitalCompute += kg;
}

/** 今天把待发射清单整个送上轨道。 */
function deliverAll(s: GameState): number {
  let kg = 0;
  for (const m of s.orbital.manifest) kg += m.count * m.spec.massKg;
  deliverKg(s, kg);
  return kg;
}

/** 只推进在轨模块一天（清当天的发件箱与完工发件箱），然后检查全部不变量。 */
function orbitalDay(s: GameState): void {
  stepOrbital(s);
  s.lunar.today.toOrbitKg = { panel: 0, radiator: 0, structure: 0 };
  s.launch.today.deliveredKg.orbitalCompute = 0;
  s.projects.completedToday.length = 0;
  s.day++;
  checkInvariants(s);
}

/** 立项并让它在下一次 stepProjects 完工（走真的项目路径）。 */
function startAndFinish(s: GameState, template: ProjectTemplateId, size: number): void {
  expect(applyAction(s, { type: 'startProject', template, size, powerSource: null }), template).toEqual({ ok: true });
  const p = s.projects.list[s.projects.list.length - 1];
  p.workDays = p.trueDays;
}

/** rig 上直接摆 n 件装配好的 SPS（两条质量链一起记，不变量照样成立）。 */
function withSps(s: GameState, n: number): SatSpec {
  const a = assembled(spsKitSpec());
  s.orbital.cumBuiltKg += n * a.earthKg;
  s.launch.cum.deliveredKg.orbitalCompute += n * a.earthKg;
  s.lunar.cum.launchedKg += n * (a.massKg - a.earthKg);
  s.lunar.cum.builtKg += n * (a.massKg - a.earthKg);
  addSpsBatch(s, n, a);
  stepSpsPower(s);
  return a;
}

const kinds = (s: GameState): string[] => s.orbital.manifest.map((m) => kindOf(m.spec));
const counts = (s: GameState): number[] => s.orbital.manifest.map((m) => m.count);

// ============================================================================

describe('阶段一、二：SPS 不生效', () => {
  it('setSpsBuildRate 与整流天线立项被拒并说明原因，状态不变；在轨模块不碰 SPS、当天记录与 wantKg；读数的式子与原来逐位相同', () => {
    for (const phase of [1, 2]) {
      const s = createInitialState(1);
      s.phase.current = phase;
      if (phase === 2) s.phase.enteredDay[2] = 0;
      const before = json(s);
      const r = applyAction(s, { type: 'setSpsBuildRate', wPerYear: 1e12 });
      expect(r, `阶段 ${phase}`).toMatchObject({ ok: false, code: 'blocked' });
      expect(r.ok ? '' : r.message).toContain('阶段三');
      const p = applyAction(s, { type: 'startProject', template: 'rectenna', size: 1e9, powerSource: null });
      expect(p).toMatchObject({ ok: false, code: 'blocked' });
      expect(p.ok ? '' : p.message).toContain('阶段三');
      expect(json(s)).toBe(before);
      s.lunar.today.toOrbitKg = { panel: 1e7, radiator: 1e7, structure: 1e7 };
      stepOrbital(s);
      expect(s.orbital.sps).toEqual(initSps());
      expect(s.orbital.massDay).toEqual(initMassDay());
      expect(s.orbital.depot).toEqual(initDepot());
      expect(checkSpsInvariants(s)).toBeNull();
      expect(playerSpacePowerW(s)).toBe(s.orbital.metrics.powerW + s.lunar.base.powerW);
      expect(playerPowerW(s)).toBe(s.ground.metrics.powerW + s.orbital.metrics.powerW);
    }
  });

  it('默认策略玩 600 天（阶段一，不变量全开）：SPS 与当天记录一直是初值', () => {
    const s = createInitialState(2);
    expect(advance(s, 600, { policy: defaultPolicy, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
    expect(s.phase.current).toBe(1);
    expect(s.orbital.sps).toEqual(initSps());
    expect(s.orbital.massDay).toEqual(initMassDay());
  });

  it('形状校验：年建造量要是非负有限数', () => {
    expect(validateShape({ type: 'setSpsBuildRate', wPerYear: 5e11 })).toBeNull();
    expect(validateShape({ type: 'setSpsBuildRate', wPerYear: 0 })).toBeNull();
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '1e9', undefined]) {
      expect(validateShape({ type: 'setSpsBuildRate', wPerYear: bad })?.ok, String(bad)).toBe(false);
    }
  });
});

describe('现实锚点与常数', () => {
  it('START 的 1978 参考系统自洽：逐环连乘 = 辐射功率、并网 5 GW、微波传输总效率 0.63；质量表加 25% 余量 = 整星质量', () => {
    const out = E.spsArrayOutputPerSatellite.value;
    expect(near(out * SPS_ETA_SPACE, E.spsRadiatedPowerPerSatellite.value, 2e-3)).toBe(true);
    expect(near(out * SPS_ETA_SPACE * SPS_ETA_GROUND * SPS_ETA_GRID, E.spsGridPowerPerSatellite.value, 2e-3)).toBe(true);
    const mpts = E.spsDcToRfEfficiency.value * E.spsTransmitAntennaEfficiency.value * E.spsAtmosphereEfficiency.value
      * E.spsRectennaCollectionEfficiency.value * E.spsRectennaRfToDcEfficiency.value;
    expect(Math.abs(mpts - E.spsMptsEfficiency.value)).toBeLessThan(0.005);
    // 太阳 → 电网约 7%（报告：硅 7.06%）
    expect(near(E.spsGridPowerPerSatellite.value / E.spsSolarInterceptedPerSatellite.value, 0.0706, 2e-3)).toBe(true);
    // 质量表（×10⁶ kg）：太阳阵 + 发射天线 + 阵列与天线接口 0.147，再加 25% 余量
    expect(near((E.spsSolarArrayMassSi.value + E.spsAntennaMass.value + 0.147e6) * (1 + E.spsMassContingency.value), E.spsMassPerSatelliteSi.value, 1e-4)).toBe(true);
    // 整流天线面积：单星并网 5 GW 对应 78.54 km²
    expect(near(rectennaAreaM2(E.spsGridPowerPerSatellite.value / SPS_ETA_GRID), E.spsRectennaAreaPerSatellite.value, 1e-12)).toBe(true);
  });

  it('GEO：半径约 42,164 km；槽位 = floor(圆周 / 间距)，按参考系统单星规模放得下阶段三的 10 TW；售电价 = START 电费 × 系数', () => {
    expect(Math.abs(GEO_RADIUS_M - 42164e3)).toBeLessThan(10e3);
    expect(SPS_GEO_SLOTS).toBe(Math.floor(GEO_RING_CIRCUMFERENCE_M / SPS_GEO_SPACING_M));
    expect(SPS_GEO_CAPACITY_W).toBe(SPS_GEO_SLOTS * E.spsArrayOutputPerSatellite.value);
    expect(SPS_GEO_CAPACITY_W).toBeGreaterThan(PHASE3_SPACE_POWER_W);
    expect(SPS_PRICE_USD_PER_W_YEAR).toBe(START.world.dataCenterEnergyCostPerWattYear.value * SPS_POWER_PRICE_FACTOR);
  });

  it('SPS 发射机套件：不要芯片；地球件按 kg/W；月面部件按等效参数换算；一件装得进一次发射；每次给新对象', () => {
    const k = spsKitSpec();
    expect([k.kit, k.sps, k.chipW, k.computeKg, k.flopsPerJ, k.linkBps]).toEqual([true, true, 0, 0, 0, 0]);
    expect([k.massKg, k.earthKg]).toEqual([SPS_KIT_MODULE_KG, SPS_KIT_MODULE_KG]);
    expect(k.massKg).toBeLessThan(START.spacex.starshipPayload.value);
    expect(near(SPS_KIT_KG_PER_W, (E.spsTransmitterSubarrayMass.value / E.spsArrayOutputPerSatellite.value) * SPS_TX_MASS_FACTOR, 1e-12)).toBe(true);
    expect(near(k.powerW, SPS_KIT_MODULE_KG / SPS_KIT_KG_PER_W, 1e-12)).toBe(true);
    expect(k.powerW).toBe(SPS_MODULE_W);
    expect(near(k.panelKg * LUNAR_PANEL_W_PER_KG, k.powerW, 1e-12)).toBe(true);
    expect(near(k.heatW, k.powerW * SPS_HEAT_PER_W, 1e-12)).toBe(true);
    expect(near(radiatorCapacityW(k.radiatorKg / LUNAR_RADIATOR_KG_PER_M2, E.radiatorEmissivity.value, SPS_TX_RADIATOR_TEMP_K), k.heatW, 1e-12)).toBe(true);
    expect(kitStructureKg(k)).toBe(SPS_MODULE_NEED.structure);
    expect(near(SPS_NEED_PER_W.panel * SPS_MODULE_W, SPS_MODULE_NEED.panel, 1e-12)).toBe(true);
    // 系统级：每 kg 月面物料约 112 W（太阳翼占大头）
    const wPerKg = SPS_MODULE_W / MODULE_MOON_KG;
    expect(wPerKg).toBeGreaterThan(100);
    expect(wPerKg).toBeLessThan(LUNAR_PANEL_W_PER_KG);
    const k2 = spsKitSpec();
    expect(k2).not.toBe(k);
    expect(k2).toEqual(k);
  });

  it('整流天线模板：阶段三起、按直流输出付钱、可重复；立项说明在模板表里', () => {
    const t = PROJECT_TEMPLATES.rectenna;
    expect([t.minPhase, t.repeatable, t.costLine]).toEqual([3, true, 'groundCapex']);
    expect(templateCostUsd('rectenna', 1e9)).toBe(RECTENNA_COST_PER_W * 1e9);
    const v = selectProjectTemplates(rig()).find((x) => x.id === 'rectenna');
    expect(v?.note).toContain('整流天线');
  });
});

describe('套件 → 装配 → 发电 → 送电 → 售电（直接推进在轨模块，每天查全部不变量）', () => {
  it('造套件付现金、预订物料；入轨当天装配；波束、整流天线封顶、自用、售出封顶、收入入账；当天记录两侧质量', () => {
    const s = rig();
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: perDay(10) })).toEqual({ ok: true });
    // 第 0 天：投射上来 25 件的物料 → 造 10 件套件（付电子件的钱，预订 10 件的物料），其余留着（缓冲 30 天 × 10 件 / 天）
    throwSps(s, 25);
    const capex0 = s.finance.books.year.orbitalCapex, built0 = s.orbital.cumBuiltKg;
    orbitalDay(s);
    expect(kinds(s)).toEqual(['sps']);
    expect(counts(s)).toEqual([10]);
    expect(near(s.finance.books.year.orbitalCapex - capex0, 10 * SPS_MODULE_W * SPS_TX_USD_PER_W)).toBe(true);
    expect(near(s.orbital.cumBuiltKg - built0, 10 * SPS_KIT_MODULE_KG)).toBe(true);
    expect(near(s.orbital.depot.panelKg, 25 * SPS_MODULE_NEED.panel)).toBe(true);
    expect(s.orbital.depot.scrappedKg).toBe(0);
    const m = s.orbital.sps.metrics;
    expect(near(m.kitsInTransitW, 10 * SPS_MODULE_W)).toBe(true);
    expect(near(m.kitsInTransitKg, 10 * SPS_KIT_MODULE_KG)).toBe(true);
    expect([m.generationW, m.beamW, m.deliveredW, m.revenueUsdPerYear]).toEqual([0, 0, 0, 0]);
    expect(s.orbital.massDay).toEqual({ day: 0, earthKg: 0, moonKg: 0 });
    // 第 1 天：整流天线（2 亿 W 直流）完工；10 件套件入轨、当天装配；自家机房比开局多用 5,000 万 W；世界 AI 用电 0.4 GW（售电上限 1 亿 W）
    startAndFinish(s, 'rectenna', 2e8);
    stepProjects(s);
    const kg = deliverAll(s);
    s.ground.metrics.effectiveW = START.spacex.computePower.value + 5e7;
    s.markets.snapshot.aiPowerGW = 0.4; // M4-M：售电上限读季度市场快照
    const rev0 = s.finance.books.year.otherRevenue;
    orbitalDay(s);
    const sp = s.orbital.sps;
    expect(sp.rectennaW).toBe(2e8);
    expect(sp.batches).toHaveLength(1);
    const b = sp.batches[0];
    // 入轨当天先装配、再老化一天（与 10 件同时造出的另 10 件在途）
    expect(near(b.count, 10 * (1 - LOSS_PER_DAY), 1e-12)).toBe(true);
    expect([b.spec.kit, b.spec.sps, b.spec.earthKg]).toEqual([false, true, SPS_KIT_MODULE_KG]);
    expect(near(b.spec.massKg - b.spec.earthKg, MODULE_MOON_KG, 1e-12)).toBe(true);
    const gen = b.count * SPS_MODULE_W;
    expect(near(m.generationW, gen)).toBe(true);
    expect(near(m.beamW, gen * SPS_GEO_ECLIPSE_AVAILABILITY * SPS_ETA_SPACE)).toBe(true);
    expect(m.beamW * SPS_ETA_GROUND).toBeGreaterThan(2e8);
    expect(m.rectennaDcW).toBe(2e8); // 整流天线封顶
    expect(near(m.selfUseW, 5e7)).toBe(true); // 先抵自家机房新增的用电
    const capW = 0.4e9 * SPS_WORLD_AI_SHARE_MAX;
    expect(m.demandCapW).toBe(capW);
    expect(m.soldW).toBe(capW); // 售出封顶
    expect(near(m.deliveredW, m.selfUseW + m.soldW)).toBe(true);
    expect(near(m.curtailedW, 2e8 * SPS_ETA_GRID - 5e7 - capW)).toBe(true);
    expect(m.priceUsdPerWYear).toBe(SPS_PRICE_USD_PER_W_YEAR);
    expect(near(m.revenueUsdPerYear, capW * SPS_PRICE_USD_PER_W_YEAR)).toBe(true);
    expect(near(s.finance.books.year.otherRevenue - rev0, m.revenueUsdPerYear / DAYS_PER_YEAR)).toBe(true);
    expect(near(m.massKg, b.count * b.spec.massKg)).toBe(true);
    expect(near(m.moonKg, b.count * MODULE_MOON_KG)).toBe(true);
    // 当天记录：地球一侧 = 今天入轨的套件，月球一侧 = 今天装配进 SPS 的月面物料（老化之前）
    expect(s.orbital.massDay.day).toBe(1);
    expect(s.orbital.massDay.earthKg).toBe(kg);
    expect(near(s.orbital.massDay.moonKg, 10 * MODULE_MOON_KG)).toBe(true);
    expect(s.events.log.some((e) => e.text.includes('整流天线建成'))).toBe(true);
    expect(s.events.log.some((e) => e.text.includes('第一批太阳能发电卫星'))).toBe(true);
    // 没有整流天线时只发电不送电；没有世界需求时只自用
    const t = cloneState(s);
    t.orbital.sps.rectennaW = 0;
    stepSpsPower(t);
    expect([t.orbital.sps.metrics.rectennaDcW, t.orbital.sps.metrics.deliveredW, t.orbital.sps.metrics.revenueUsdPerYear]).toEqual([0, 0, 0]);
    expect(t.orbital.sps.metrics.generationW).toBe(m.generationW);
    const u = cloneState(s);
    u.markets.snapshot.aiPowerGW = 0;
    stepSpsPower(u);
    expect(u.orbital.sps.metrics.soldW).toBe(0);
    expect(near(u.orbital.sps.metrics.selfUseW, 5e7)).toBe(true);
    // 年建造量设回 0：不再造，进度清零
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: 0 })).toEqual({ ok: true });
    orbitalDay(s);
    expect(s.orbital.sps.buildProgressW).toBe(0);
  });

  it('套件优先装载：SPS 套件、计算套件排在整星前面，套件之间按造好的先后；只送得上套件那么多时整星留在清单', () => {
    const s = rig();
    s.orbital.lineCapacityPerYear = 10 * DAYS_PER_YEAR;
    s.orbital.productionPerYear = 10 * DAYS_PER_YEAR;
    const k = moonKitSpec(s.orbital.design, currentSatTech(s));
    // 第 0 天：没有月面物料 → 10 颗整星
    orbitalDay(s);
    expect(kinds(s)).toEqual(['sat']);
    // 第 1 天：SPS 每天 2.5 件；投上来 2 件 SPS + 3 颗计算套件的物料 → SPS 先造 2 件，计算套件 3 颗，整星 7 颗
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: perDay(2.5) })).toEqual({ ok: true });
    throwKg(s, {
      panel: 2 * SPS_MODULE_NEED.panel + 3 * k.panelKg, radiator: 2 * SPS_MODULE_NEED.radiator + 3 * k.radiatorKg,
      structure: 2 * SPS_MODULE_NEED.structure + 3 * kitStructureKg(k),
    });
    orbitalDay(s);
    expect(kinds(s)).toEqual(['sps', 'kit', 'sat']);
    expect(counts(s)).toEqual([2, 3, 17]);
    // 第 2 天：只送得上套件那么多 → 套件全部入轨、当天装配；整星留在清单
    const kitsKg = 2 * SPS_KIT_MODULE_KG + 3 * k.massKg;
    deliverKg(s, kitsKg);
    orbitalDay(s);
    expect(kinds(s).every((x) => x === 'sat')).toBe(true);
    expect(near(s.orbital.sps.batches[0].count, 2 * (1 - LOSS_PER_DAY), 1e-12)).toBe(true);
    expect(near(moonCohortTotals(s.orbital).satellites, 3 * (1 - 0.03 / DAYS_PER_YEAR), 1e-6)).toBe(true);
    expect(s.orbital.massDay.earthKg).toBe(kitsKg);
    expect(near(s.orbital.massDay.moonKg, 2 * MODULE_MOON_KG + 3 * (k.panelKg + k.radiatorKg + kitStructureKg(k)))).toBe(true);
  });

  it('物料不够下一件 SPS 时扣下来（计算套件不能先吃光）；物料仓至少给 SPS 留一件的物料；物料够了就造', () => {
    const s = rig();
    s.orbital.lineCapacityPerYear = 10 * DAYS_PER_YEAR;
    s.orbital.productionPerYear = 10 * DAYS_PER_YEAR;
    const k = moonKitSpec(s.orbital.design, currentSatTech(s));
    // 年建造量很小（30 天攒不出一件）：进度先攒到一件
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: perDay(1) })).toEqual({ ok: true });
    // 第 0 天：投上来半件 SPS 的物料——SPS 想造一件但不够，扣下；计算套件一颗也造不了（它们要的物料被扣下了），造整星
    throwSps(s, 0.5);
    orbitalDay(s);
    expect(kinds(s)).toEqual(['sat']);
    expect(near(s.orbital.depot.panelKg, 0.5 * SPS_MODULE_NEED.panel)).toBe(true); // 没丢：上限至少留一件 SPS 的物料
    expect(s.orbital.depot.scrappedKg).toBe(0);
    // 第 1 天：再来半件多一点 → 够一件，造 SPS 套件；多出来的够计算套件就造计算套件
    throwKg(s, {
      panel: 0.5 * SPS_MODULE_NEED.panel + 2 * k.panelKg, radiator: 0.5 * SPS_MODULE_NEED.radiator + 2 * k.radiatorKg,
      structure: 0.5 * SPS_MODULE_NEED.structure + 2 * kitStructureKg(k),
    });
    orbitalDay(s);
    const sps = s.orbital.manifest.filter((m) => m.spec.sps === true).reduce((a, m) => a + m.count, 0);
    expect(sps).toBe(1);
    // 进度：第 0 天攒到 1 件（多的封顶），第 1 天 +1 件 → 造 1 件后还剩 1 件，又扣下一件的物料：计算套件仍然造不了
    expect(s.orbital.manifest.some((m) => m.spec.kit && m.spec.sps !== true)).toBe(false);
    // 年建造量设 0：不再扣，物料给计算套件
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: 0 })).toEqual({ ok: true });
    orbitalDay(s);
    expect(s.orbital.manifest.filter((m) => m.spec.kit && m.spec.sps !== true).reduce((a, m) => a + m.count, 0)).toBe(2);
  });

  it('GEO 槽位用满：只补得上老化腾出的槽位，提醒只记一次；年建造量低于老化腾出的之后清掉提醒', () => {
    const s = rig();
    // 在轨摆到只差半件就满（约 19 万件；老化一天腾出约 n × LOSS_PER_DAY ≈ 11 件的槽位）
    const n = (SPS_GEO_CAPACITY_W - 0.5 * SPS_MODULE_W) / SPS_MODULE_W;
    withSps(s, n);
    s.day = 1;
    checkInvariants(s);
    // 年建造量远大于老化腾出的槽位；物料足够
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: perDay(100) })).toEqual({ ok: true });
    throwSps(s, 200);
    orbitalDay(s);
    // 当天先老化再造：空槽位 = 半件 + 老化腾出的 → 只造得下 floor(0.5 + n·L) 件；在途的套件也占槽位
    const first = Math.floor(0.5 + n * LOSS_PER_DAY);
    expect(first).toBeGreaterThan(5);
    expect(kinds(s)).toEqual(['sps']);
    expect(counts(s)).toEqual([first]);
    expect(s.orbital.sps.buildProgressW).toBe(SPS_MODULE_W); // 造不了时最多留一件
    expect(s.orbital.sps.geoFullNotified).toBe(true);
    expect(s.events.log.filter((e) => e.text.includes('槽位用满'))).toHaveLength(1);
    // 第二天又补上老化腾出的那些，不再重复提醒
    orbitalDay(s);
    const second = counts(s)[0];
    expect(second - first).toBeGreaterThan(5);
    expect(second - first).toBeLessThanOrEqual(Math.ceil(n * LOSS_PER_DAY));
    expect(s.events.log.filter((e) => e.text.includes('槽位用满'))).toHaveLength(1);
    expect(s.orbital.sps.geoFullNotified).toBe(true);
    // 年建造量降到每天 1 件（低于老化腾出的）：造完还剩空槽位 → 清掉提醒
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: perDay(1) })).toEqual({ ok: true });
    orbitalDay(s);
    expect(counts(s)[0]).toBeGreaterThan(second);
    expect(s.orbital.sps.geoFullNotified).toBe(false);
    expect(s.events.log.filter((e) => e.text.includes('槽位用满'))).toHaveLength(1);
  });

  it('月面投射按“当天要的物料”配比（计算套件 + SPS 套件）；只有 SPS 时按 SPS 的配比', () => {
    const s = rig();
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: perDay(2) })).toEqual({ ok: true });
    stepOrbital(s);
    const w = s.orbital.depot.wantKg;
    expect(near(w.panel, (perDay(2) / DAYS_PER_YEAR) * SPS_NEED_PER_W.panel)).toBe(true);
    expect(near(w.radiator / w.panel, SPS_NEED_PER_W.radiator / SPS_NEED_PER_W.panel, 1e-12)).toBe(true);
    // 加上卫星产线：当天要的 = 产线一天的计算套件 + SPS 一天
    s.orbital.lineCapacityPerYear = 10 * DAYS_PER_YEAR;
    s.orbital.productionPerYear = 10 * DAYS_PER_YEAR;
    stepOrbital(s);
    const kk = s.orbital.depot.perKitKg;
    expect(near(w.structure, 10 * kk.structure + 2 * SPS_MODULE_NEED.structure, 1e-9)).toBe(true);
    // 月面：建好的基地、一台投射器、三类库存都很多 → 第二天投射按 wantKg 的比例
    s.lunar.base.built = true;
    s.lunar.base.onlineDay = s.day;
    s.lunar.base.powerW = 1e9;
    s.lunar.drivers.push({ id: 'md-test', throughputKgPerYear: E.massDriverThroughput.value, powerW: E.massDriverPower.value, onlineDay: s.day });
    s.lunar.stockKg = { panel: 1e9, radiator: 1e9, structure: 1e9 };
    s.lunar.cum.builtKg += 3e9;
    s.day++;
    stepLunar(s);
    const to = s.lunar.today.toOrbitKg;
    expect(to.panel / to.radiator).toBeCloseTo(w.panel / w.radiator, 12);
    expect(to.structure / to.radiator).toBeCloseTo(w.structure / w.radiator, 12);
  });
});

describe('门槛与卡尔达舍夫', () => {
  it('太空功率 = 计算卫星发电 + SPS 发电 + 月面电源；总功率再加地面；阶段三门槛按它判', () => {
    const s = rig();
    s.lunar.base.powerW = 1e12;
    s.lunar.base.built = true;
    const n = (9e12 - s.orbital.metrics.powerW) / SPS_MODULE_W;
    withSps(s, n);
    const gen = s.orbital.sps.metrics.generationW;
    expect(gen).toBeGreaterThan(8.9e12);
    expect(playerSpacePowerW(s)).toBe(s.orbital.metrics.powerW + gen + 1e12);
    expect(playerPowerW(s)).toBe(s.ground.metrics.powerW + s.orbital.metrics.powerW + gen + 1e12);
    expect(playerKardashev(s)).toBe(kardashev(playerPowerW(s)));
    const item = phaseThresholds(s).find((x) => x.key === 'spaceW');
    expect(item?.value).toBe(playerSpacePowerW(s));
    s.lunar.window.moonSumKg = PHASE3_MOON_MASS_SHARE + 0.1;
    s.lunar.window.earthSumKg = 1 - PHASE3_MOON_MASS_SHARE - 0.1;
    expect(playerSpacePowerW(s)).toBeGreaterThanOrEqual(PHASE3_SPACE_POWER_W * (1 - 1e-9));
    expect(phaseComplete(s)).toBe(playerSpacePowerW(s) >= PHASE3_SPACE_POWER_W);
    // 去掉月面电源就不够
    s.lunar.base.powerW = 0;
    expect(phaseComplete(s)).toBe(false);
    // 再多 1.2 TW 的 SPS：够了
    withSps(s, 1.2e12 / SPS_MODULE_W);
    expect(phaseComplete(s)).toBe(true);
  });
});

// ============================================================================
// 整条 tick（默认策略接着玩，不变量全开）
// ============================================================================

/**
 * 默认策略玩到阶段二（不变量全开），再直接摆到阶段三（同 m4-moon-assembly 的 phase3Game）：ROB 公开、月面 Optimus 10 万台、地球物资
 * 1 万吨；立项并当天完工月面基地、3 亿 W 电源、一台投射器、掩体，以及只有太阳翼的月壤产线（散热板、结构件产线后面再上）。
 */
function phase3Game(seed: number): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  const r = advance(s, 12 * DAYS_PER_YEAR, { policy: defaultPolicy, stopAtPhase: 2, ctx: { checkInvariants: true } });
  expect(r.stoppedBy).toBe('phase');
  s.phase.current = 3;
  s.phase.enteredDay[3] = s.day;
  s.events.announced.push('ms:ROB');
  s.optimus.stock.lunar += 1e5;
  s.optimus.cumBuilt += 1e5;
  s.lunar.cargo.stockKg += 1e7;
  s.lunar.cargo.cumInKg += 1e7;
  for (const id of ['lunarMassDriver', 'lunarShelter']) if (!s.tech.done.includes(id)) s.tech.done.push(id);
  for (const [t, size] of [
    ['lunarBase', 1], ['lunarSolarField', 3e8], ['regolithSolarPlant', SPS_RATE * SPS_NEED_PER_W.panel], ['massDriver', 1], ['lunarShelterTunnel', 2e4],
  ] as [ProjectTemplateId, number][]) startAndFinish(s, t, size);
  return s;
}

/** 整条 tick 里的 SPS 年建造量，W/年（月壤产线按它的配比建）。 */
const SPS_RATE = 20e9;

let cached: GameState | null = null;
/** 阶段三 60 天（只有太阳翼物料、没有装配）之后，开 SPS、补上另两条产线、整流天线当天完工，再跑 300 天；只算一次。 */
let spsRun: { only: GameState; after: GameState; kitsPrefixOk: boolean } | null = null;

function run(s: GameState, days: number): void {
  expect(advance(s, days, { policy: defaultPolicy, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
}

function spsGame(): { only: GameState; after: GameState; kitsPrefixOk: boolean } {
  if (spsRun !== null) return spsRun;
  if (cached === null) cached = phase3Game(1);
  const s = cloneState(cached);
  run(s, 60);
  const only = cloneState(s);
  expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: SPS_RATE })).toEqual({ ok: true });
  startAndFinish(s, 'regolithRadiatorPlant', SPS_RATE * SPS_NEED_PER_W.radiator);
  startAndFinish(s, 'regolithStructurePlant', SPS_RATE * SPS_NEED_PER_W.structure);
  startAndFinish(s, 'rectenna', 5e8);
  let ok = true;
  for (let d = 0; d < 300; d++) {
    run(s, 1);
    let whole = false;
    for (const m of s.orbital.manifest) { if (!m.spec.kit) whole = true; else if (whole) ok = false; }
  }
  spsRun = { only, after: s, kitsPrefixOk: ok };
  return spsRun;
}

describe('阶段三整条 tick（默认策略，不变量全开：两条质量链、第 12 组逐天成立）', () => {
  it('只投射上轨道、没有装配时 moonMassShare 不涨（窗口月球一侧为 0）', () => {
    const { only } = spsGame();
    expect(only.lunar.cum.launchedKg).toBeGreaterThan(0);
    expect(only.lunar.window.moonSumKg).toBe(0);
    expect(only.lunar.window.earthSumKg).toBeGreaterThan(0);
    expect(moonMassShare(only)).toBe(0);
    expect(only.orbital.sps.batches).toHaveLength(0);
  });

  it('开 SPS 后：套件造出、入轨、装配，发电、送电、售电；份额上升；套件一直排在整星前面；读数都对得上', () => {
    const { after: s, kitsPrefixOk } = spsGame();
    expect(kitsPrefixOk).toBe(true);
    const sp = s.orbital.sps, m = sp.metrics;
    expect(sp.batches.length).toBeGreaterThan(0);
    expect(m.generationW).toBeGreaterThan(5 * SPS_MODULE_W);
    expect(sp.rectennaW).toBe(5e8);
    expect(m.rectennaDcW).toBeGreaterThan(0);
    expect(m.deliveredW).toBeGreaterThan(0);
    expect(m.revenueUsdPerYear + m.selfUseW).toBeGreaterThan(0);
    expect(s.lunar.window.moonSumKg).toBeGreaterThan(0);
    expect(moonMassShare(s)).toBeGreaterThan(0);
    expect(playerSpacePowerW(s)).toBe(s.orbital.metrics.powerW + m.generationW + s.lunar.base.powerW);
    expect(checkSpsInvariants(s)).toBeNull();
    expect(findJsonHazard(s)).toBeNull();
  });

  it('自用抵电费：同一天，自家机房用掉 SPS 的 x W，ground 少付 x × 每瓦年电费 / 364', () => {
    const { after } = spsGame();
    const a = cloneState(after), b = cloneState(after);
    const extra = a.ground.metrics.effectiveW - START.spacex.computePower.value;
    expect(extra).toBeGreaterThan(2e9);
    a.orbital.sps.metrics.selfUseW = 1e9;
    b.orbital.sps.metrics.selfUseW = 0;
    const oa = a.finance.books.today.opex, ob = b.finance.books.today.opex;
    stepGround(a);
    stepGround(b);
    const da = a.finance.books.today.opex - oa, db = b.finance.books.today.opex - ob;
    expect(near(db - da, (1e9 * START.world.dataCenterEnergyCostPerWattYear.value) / DAYS_PER_YEAR, 1e-6)).toBe(true);
  });

  it('阶段三中途存档再读：逐位相同，接着跑 60 天逐位相同（含 SPS、在途套件、当天记录）', () => {
    const s = cloneState(spsGame().after);
    const r = deserializeState(serializeState(s));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.state;
    expect(json(t)).toBe(json(s));
    run(s, 60);
    run(t, 60);
    expect(json(t)).toBe(json(s));
  });
});

describe('存档与不变量', () => {
  it('第 4 版存档迁移：SPS、当天记录、wantKg 取初值', () => {
    const r = deserializeState(readFileSync(new URL('./fixtures/save-v4.json', import.meta.url), 'utf8'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.orbital.sps).toEqual(initSps());
    expect(r.state.orbital.massDay).toEqual(initMassDay());
    expect(r.state.orbital.depot.wantKg).toEqual({ panel: 0, radiator: 0, structure: 0 });
  });

  it('findJsonHazard 覆盖新字段（注入 NaN、±Infinity、undefined 都能找到路径）', () => {
    const base = rig();
    withSps(base, 3);
    expect(findJsonHazard(base)).toBeNull();
    const cases: [string, (x: GameState) => void][] = [
      ['state.orbital.sps.buildRateWPerYear', (x) => { x.orbital.sps.buildRateWPerYear = Number.NaN; }],
      ['state.orbital.sps.batches[0].count', (x) => { x.orbital.sps.batches[0].count = Number.POSITIVE_INFINITY; }],
      ['state.orbital.sps.batches[0].spec.sps', (x) => { (x.orbital.sps.batches[0].spec as { sps?: boolean }).sps = undefined; }],
      ['state.orbital.sps.metrics.soldW', (x) => { x.orbital.sps.metrics.soldW = Number.NaN; }],
      ['state.orbital.sps.rectennaW', (x) => { x.orbital.sps.rectennaW = Number.NEGATIVE_INFINITY; }],
      ['state.orbital.massDay.moonKg', (x) => { x.orbital.massDay.moonKg = Number.NaN; }],
      ['state.orbital.depot.wantKg.panel', (x) => { x.orbital.depot.wantKg.panel = Number.POSITIVE_INFINITY; }],
    ];
    for (const [path, poke] of cases) {
      const x = cloneState(base);
      poke(x);
      expect(findJsonHazard(x), path).toContain(path);
    }
  });

  it('第 12 组能抓住的错：发电读数、波束、整流天线、自用 + 售出、需求上限、收入、建造进度、GEO 容量、清单里装配好的 SPS、阶段三之前不在初值', () => {
    const base = rig();
    base.orbital.sps.rectennaW = 1e8;
    base.markets.snapshot.aiPowerGW = 0.2; // M4-M：售电上限读季度市场快照
    withSps(base, 3);
    base.day = 1;
    checkInvariants(base);
    expect(checkSpsInvariants(base)).toBeNull();
    expect(base.orbital.sps.metrics.soldW).toBeGreaterThan(0);
    const cases: [string, (x: GameState) => void][] = [
      ['发电读数', (x) => { x.orbital.sps.metrics.generationW += 1e9; }],
      ['波束', (x) => { x.orbital.sps.metrics.beamW = x.orbital.sps.metrics.generationW; }],
      ['整流天线直流', (x) => { x.orbital.sps.metrics.rectennaDcW = 2 * x.orbital.sps.rectennaW; }],
      ['自用', (x) => { x.orbital.sps.metrics.soldW += 1e6; }],
      ['需求上限', (x) => { x.orbital.sps.metrics.demandCapW = 0; }],
      ['售电收入', (x) => { x.orbital.sps.metrics.revenueUsdPerYear *= 2; }],
      ['建造进度', (x) => { x.orbital.sps.buildProgressW = 2 * SPS_MODULE_W; }],
      ['GEO 容量', (x) => { x.orbital.sps.batches[0].count = (2 * SPS_GEO_CAPACITY_W) / SPS_MODULE_W; stepSpsPower(x); }],
      ['套件', (x) => { x.orbital.manifest.push({ count: 1, spec: { ...x.orbital.sps.batches[0].spec } }); }],
      ['初值', (x) => { x.phase.current = 2; }],
    ];
    for (const [want, poke] of cases) {
      const x = cloneState(base);
      poke(x);
      expect(checkSpsInvariants(x), want).toContain(want);
    }
  });

  it('第 3 组两条链把 SPS 算进去：拿掉在轨 SPS 地球链不平，月面部分对不上月球链不平', () => {
    const base = rig();
    withSps(base, 4);
    base.day = 1;
    checkInvariants(base);
    const a = cloneState(base);
    a.orbital.sps.batches.length = 0;
    stepSpsPower(a);
    expect(() => checkInvariants(a)).toThrow(/入轨质量/);
    const b = cloneState(base);
    b.orbital.sps.batches[0].spec.massKg += 1e6;
    stepSpsPower(b);
    expect(() => checkInvariants(b)).toThrow(/月球链不平/);
  });

  it(`物料仓上限：SPS 年建造量的 ${LUNAR_DEPOT_BUFFER_DAYS} 天缓冲；年建造量 0 时 SPS 不留物料`, () => {
    const s = rig();
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: perDay(100) })).toEqual({ ok: true });
    s.finance.pools.spacex = 0; // 付不起电子件：一件也不造，物料只能等或丢
    s.finance.budget.shared = 0;
    throwSps(s, 5000);
    orbitalDay(s);
    expect(s.orbital.manifest).toHaveLength(0);
    expect(near(s.orbital.depot.panelKg, 100 * LUNAR_DEPOT_BUFFER_DAYS * SPS_MODULE_NEED.panel, 1e-9)).toBe(true);
    expect(near(s.orbital.depot.scrappedKg, (5000 - 100 * LUNAR_DEPOT_BUFFER_DAYS) * MODULE_MOON_KG, 1e-9)).toBe(true);
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: 0 })).toEqual({ ok: true });
    orbitalDay(s);
    expect(s.orbital.depot.panelKg + s.orbital.depot.radiatorKg + s.orbital.depot.structureKg).toBe(0);
  });
});
