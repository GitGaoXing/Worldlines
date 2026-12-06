// M4 二波 H2（界面包）：SPS 卡背后的读数与预览、月面页的太空功率三项与新口径、待发射清单的拆分、整流天线的占地，
// 以及 H 的七处文字修正（轨道壳层计数、回传带宽、日照倍数、Optimus 产线名与单线上限、人年、阶段三发射预览的说法、自主度与说明一致）。
// 界面逻辑在 Node 里测：只读选择器与各面板导出的纯文字函数。

import { describe, expect, it } from 'vitest';
import { SPS_KIT_MODULE_KG, SPS_TX_USD_PER_W } from '../src/data/balance';
import { applyAction } from '../src/sim/actions';
import { lunarAutonomy } from '../src/sim/lunar';
import type { ManifestItem } from '../src/sim/orbital';
import {
  previewSpsBuild, previewStartProject, selectAllViews, selectBuildTab, selectCompanyTab, selectLaunchTab, selectLunarTab, selectOptimusTab, selectScene, selectSps,
} from '../src/sim/selectors';
import {
  addSpsBatch, rectennaAreaM2, SPS_GEO_CAPACITY_W, SPS_KIT_KG_PER_W, SPS_MODULE_NEED, SPS_MODULE_W, spsKitSpec, stepSpsPower,
} from '../src/sim/sps';
import { createInitialState, type GameState } from '../src/sim/state';
import { lineName, lineCapText } from '../src/ui/game/OptimusTab';
import { sunText } from '../src/ui/game/OrbitPanel';
import { waitingText } from '../src/ui/game/LaunchTab';
import { autonomyText } from '../src/ui/game/MoonTab';
import { SPS_RATE_MAX_POS, spsPosOfRate, spsRateAtPos } from '../src/ui/game/spsRate';
import { formatBps, formatMetric, formatPersonYears } from '../src/ui/game/units';
import { SPS_STALL_TEXT } from '../src/ui/game/SpsPanel';

const near = (a: number, b: number, rel = 1e-9): boolean => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

function fresh(phase = 1): GameState {
  const s = createInitialState(20270101, { worldLine: 'reference' });
  s.phase.current = phase;
  if (phase >= 2) s.phase.enteredDay[2] = 0;
  if (phase >= 3) s.phase.enteredDay[3] = 0;
  return s;
}

/** 阶段三，摆好 n 件装配好的 SPS（同 m4-sps 的 withSps：不跑整条 tick，只摆批次并算一次读数）和容量为 rectennaW 的整流天线。 */
function withSps(n: number, rectennaW: number): GameState {
  const s = fresh(3);
  const k = spsKitSpec();
  addSpsBatch(s, n, { ...k, kit: false, massKg: k.panelKg + k.radiatorKg + k.computeKg + k.busKg });
  s.orbital.sps.rectennaW = rectennaW;
  s.markets.snapshot.aiPowerGW = 1e4;   // 世界 AI 用电足够大：售电不先卡在需求上限（M4-M：读季度市场快照）
  stepSpsPower(s);
  return s;
}

const MODULE_MOON_KG = SPS_MODULE_NEED.panel + SPS_MODULE_NEED.radiator + SPS_MODULE_NEED.structure;

describe('SPS 卡：阶段三之前', () => {
  it('只给“要到阶段三”：不开放、有原因，建造量行动被拒；全部视图照常算得出', () => {
    for (const phase of [1, 2]) {
      const s = fresh(phase);
      const v = selectSps(s);
      expect(v.open).toBe(false);
      expect(v.lockedReason).toContain('阶段三');
      expect(v.stalledBy).toBeNull();
      expect(selectBuildTab(s).sps.open).toBe(false);
      const r = applyAction(s, { type: 'setSpsBuildRate', wPerYear: 1e12 });
      expect(r.ok).toBe(false);
      expect(() => selectAllViews(s)).not.toThrow();
    }
  });
});

describe('SPS 卡：阶段三的读数', () => {
  it('在轨发电、折合参考系统颗数、质量与月面物料、GEO 占用、送电的各项相互对得上', () => {
    const s = withSps(40, 1e12);
    const v = selectSps(s);
    const m = s.orbital.sps.metrics;
    expect(v.open).toBe(true);
    expect(near(v.orbit.generationW, 40 * SPS_MODULE_W)).toBe(true);
    expect(near(v.orbit.generationW, m.generationW)).toBe(true);
    expect(v.orbit.satellites).toBe(m.satellites);
    expect(near(v.orbit.moonKg + 40 * SPS_KIT_MODULE_KG, v.orbit.massKg, 1e-9)).toBe(true);   // 在轨质量 = 月面物料 + 地球送的套件
    expect(near(v.geo.committedW, 40 * SPS_MODULE_W)).toBe(true);
    expect(near(v.geo.usedShare, (40 * SPS_MODULE_W) / SPS_GEO_CAPACITY_W)).toBe(true);
    expect(v.geo.full).toBe(false);
    // 送电：整流天线够大 → 不卡；送到地面 = 自用 + 售出；收入 = 售出 × 电价
    expect(v.power.rectennaLimited).toBe(false);
    expect(v.power.rectennaMissW).toBe(0);
    expect(v.power.deliveredW).toBeGreaterThan(0);
    expect(near(v.power.deliveredW, v.power.selfUseW + v.power.soldW)).toBe(true);
    expect(near(v.power.revenueUsdPerYear, v.power.soldW * v.power.priceUsdPerWYear)).toBe(true);
    expect(v.power.rectennaCapW).toBe(1e12);
    expect(near(v.power.rectennaAreaKm2, rectennaAreaM2(1e12) / 1e6)).toBe(true);
  });

  it('整流天线容量卡住：标出卡在整流天线，给没接住的直流；没有整流天线时同样标出', () => {
    const s = withSps(40, 1e9);
    const v = selectSps(s);
    expect(v.power.rectennaLimited).toBe(true);
    expect(v.power.rectennaDcW).toBeCloseTo(1e9, 0);
    expect(v.power.rectennaMissW).toBeGreaterThan(0);
    expect(near(v.power.rectennaMissW, v.power.rectennaRawDcW - 1e9)).toBe(true);
    const none = selectSps(withSps(40, 0));
    expect(none.power.rectennaLimited).toBe(true);
    expect(none.power.deliveredW).toBe(0);
  });

  it('弃电来自需求上限：世界 AI 用电很小时，整流天线够大也有弃电，且不是整流天线卡', () => {
    const s = withSps(40, 1e12);
    s.markets.snapshot.aiPowerGW = 1e-3;
    stepSpsPower(s);
    const v = selectSps(s);
    expect(v.power.rectennaLimited).toBe(false);
    expect(v.power.curtailedW).toBeGreaterThan(0);
    expect(v.power.soldW).toBeLessThanOrEqual(v.power.demandCapW * (1 + 1e-9));
  });

  it('GEO 槽位满：geo.full，造不出的原因是槽位；物料不够与钱不够也各有原因', () => {
    const s = withSps(1, 1e9);
    s.orbital.sps.buildRateWPerYear = 1e11;
    s.orbital.sps.buildProgressW = SPS_MODULE_W;
    // 钱：把 SpaceX 现金清零（物料仓也是空的 → 先说物料）
    expect(selectSps(s).stalledBy).toBe('materials');
    s.orbital.depot.panelKg = 1e9; s.orbital.depot.radiatorKg = 1e9; s.orbital.depot.structureKg = 1e9;
    s.finance.pools.spacex = 0; s.finance.pools.group = 0;
    expect(selectSps(s).stalledBy).toBe('cash');
    s.finance.pools.spacex = 1e15; s.finance.pools.group = 1e15;
    expect(selectSps(s).stalledBy).toBeNull();
    // 槽位：在轨批次摆满
    s.orbital.sps.batches[0].count = SPS_GEO_CAPACITY_W / SPS_MODULE_W;
    const v = selectSps(s);
    expect(v.geo.full).toBe(true);
    expect(v.stalledBy).toBe('geo');
    expect(SPS_STALL_TEXT.geo).toContain('槽位');
  });

  it('在途与在仓的套件各自折成发电与质量，也占 GEO 槽位', () => {
    const s = withSps(0, 1e9);
    const kit = spsKitSpec();
    s.orbital.manifest.push({ count: 3, spec: kit });
    s.orbital.depot.kits.push({ count: 2, spec: kit });
    stepSpsPower(s);
    const v = selectSps(s);
    expect(near(v.orbit.inTransit.w, 3 * SPS_MODULE_W)).toBe(true);
    expect(near(v.orbit.inTransit.kg, 3 * SPS_KIT_MODULE_KG)).toBe(true);
    expect(near(v.orbit.inDepot.w, 2 * SPS_MODULE_W)).toBe(true);
    expect(near(v.geo.committedW, 5 * SPS_MODULE_W)).toBe(true);
  });
});

describe('SPS 卡：滑杆与预览', () => {
  it('预览：一年几件、地球要送的套件、三类月面物料、电子件花费，都按每瓦系数线性算', () => {
    const s = fresh(3);
    const w = 20 * SPS_MODULE_W;
    const pv = previewSpsBuild(s, w);
    expect(near(pv.kitsPerYear, 20)).toBe(true);
    expect(near(pv.earthKgPerYear, 20 * SPS_KIT_MODULE_KG)).toBe(true);
    expect(near(pv.earthKgPerYear, w * SPS_KIT_KG_PER_W)).toBe(true);
    expect(near(pv.moonKgPerYear.total, 20 * MODULE_MOON_KG)).toBe(true);
    expect(near(pv.moonKgPerYear.panel + pv.moonKgPerYear.radiator + pv.moonKgPerYear.structure, pv.moonKgPerYear.total)).toBe(true);
    expect(near(pv.txUsdPerYear, w * SPS_TX_USD_PER_W)).toBe(true);
    expect(pv.fitsGeo).toBe(true);
    expect(previewSpsBuild(s, SPS_GEO_CAPACITY_W * 2).fitsGeo).toBe(false);
    expect(previewSpsBuild(s, -5).kitsPerYear).toBe(0);
  });

  it('预览对比发射计划：套件占算力卫星运力份额的比例；份额为 0 时给 null', () => {
    const s = fresh(3);
    s.launch.manifest = { orbitalCompute: 0.5, starlink: 0.5, lunarCargo: 0 };
    const w = 100 * SPS_MODULE_W;
    const pv = previewSpsBuild(s, w);
    expect(pv.launchKgPerYear).toBeGreaterThan(0);
    expect(near(pv.launchUse as number, pv.earthKgPerYear / pv.launchKgPerYear)).toBe(true);
    s.launch.manifest = { orbitalCompute: 0, starlink: 1, lunarCargo: 0 };
    expect(previewSpsBuild(s, w).launchUse).toBeNull();
  });

  it('对数刻度：0 = 不造；每档都是整数件套件；单调；能还原；上限够到几 TW/年', () => {
    expect(spsRateAtPos(0, SPS_MODULE_W)).toBe(0);
    expect(spsPosOfRate(0)).toBe(0);
    let prev = 0;
    for (let p = 1; p <= SPS_RATE_MAX_POS; p++) {
      const r = spsRateAtPos(p, SPS_MODULE_W);
      expect(r).toBeGreaterThanOrEqual(prev);
      expect(near(r / SPS_MODULE_W, Math.round(r / SPS_MODULE_W), 1e-9)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(SPS_MODULE_W);
      expect(spsPosOfRate(r)).toBe(p);
      prev = r;
    }
    expect(spsRateAtPos(SPS_RATE_MAX_POS, SPS_MODULE_W)).toBeGreaterThan(5e12);
    expect(spsRateAtPos(SPS_RATE_MAX_POS, SPS_MODULE_W)).toBeLessThan(SPS_GEO_CAPACITY_W);
  });

  it('滑杆的行动被模拟层接受（阶段三），读数里的年建造量跟着变', () => {
    const s = fresh(3);
    const w = spsRateAtPos(30, SPS_MODULE_W);
    expect(applyAction(s, { type: 'setSpsBuildRate', wPerYear: w })).toEqual({ ok: true });
    expect(selectSps(s).buildRateWPerYear).toBe(w);
    expect(spsPosOfRate(selectSps(s).buildRateWPerYear)).toBe(30);
  });
});

describe('月面页：太空功率与新口径', () => {
  it('SPS 发电进太空功率：三项相加 = 总数，SPS 一项 = 在轨发电', () => {
    const s = withSps(40, 1e9);
    s.orbital.metrics.powerW = 3e9;
    s.lunar.base.powerW = 2e9;
    const v = selectLunarTab(s);
    expect(v.spsPowerW).toBe(s.orbital.sps.metrics.generationW);
    expect(v.spacePowerParts.spsW).toBe(v.spsPowerW);
    expect(v.spacePowerParts.spsW).toBeGreaterThan(0);
    expect(near(v.spacePowerParts.orbitalW + v.spacePowerParts.spsW + v.spacePowerParts.lunarW, v.spacePowerW)).toBe(true);
  });

  it('月球质量份额：窗口里装配进卫星的月面质量与地球送上去的质量一起给出', () => {
    const s = fresh(3);
    s.lunar.window.moonSumKg = 3e6;
    s.lunar.window.earthSumKg = 7e6;
    const v = selectLunarTab(s);
    expect(v.moonMassWindow).toEqual({ moonKg: 3e6, earthKg: 7e6 });
    expect(near(v.moonMassShare, 0.3)).toBe(true);
  });
});

describe('待发射清单拆开', () => {
  it('算力卫星（含计算套件）与 SPS 套件分开计数与计质量；文字写成“N 颗算力卫星 + M 件 SPS 套件”', () => {
    const s = fresh(3);
    const kit = spsKitSpec();
    const sat: ManifestItem = { count: 4, spec: { ...kit, sps: false, kit: false, massKg: 2000, earthKg: 2000 } };
    s.orbital.manifest.push(sat, { count: 3, spec: kit });
    const l = selectLaunchTab(s);
    expect(l.waiting.satCount).toBe(4);
    expect(l.waiting.spsCount).toBe(3);
    expect(near(l.waiting.spsKg, 3 * SPS_KIT_MODULE_KG)).toBe(true);
    expect(near(l.waiting.satKg + l.waiting.spsKg, l.waitingKg)).toBe(true);
    expect(l.waitingCount).toBe(7);
    expect(waitingText(l)).toBe('4 颗算力卫星 + 3 件 SPS 套件');
    const b = selectBuildTab(s);
    expect(b.manifestSpsCount).toBe(3);
    expect(b.manifestCount).toBe(7);
    expect(b.orbit.moonAssembly.manifestSpsKits).toBe(3);
    expect(b.orbit.moonAssembly.manifestKits).toBe(0);
    // 没有 SPS 套件时不提它
    const t = fresh(3);
    t.orbital.manifest.push(sat);
    expect(waitingText(selectLaunchTab(t))).toBe('4 颗算力卫星');
  });

  it('SPS 年建造量折成每年的套件质量（发射页的三项份额预览用）；阶段三之前为 0', () => {
    const s = fresh(3);
    s.orbital.sps.buildRateWPerYear = 50 * SPS_MODULE_W;
    expect(near(selectLaunchTab(s).spsKitKgPerYear, 50 * SPS_KIT_MODULE_KG)).toBe(true);
    const e = fresh(2);
    e.orbital.sps.buildRateWPerYear = 50 * SPS_MODULE_W;
    expect(selectLaunchTab(e).spsKitKgPerYear).toBe(0);
  });
});

describe('立项页与公司页', () => {
  it('整流天线的预览带占地（km²），别的模板没有', () => {
    const s = fresh(3);
    const pv = previewStartProject(s, 'rectenna', 5e9, null);
    expect(pv.rectennaAreaKm2).not.toBeNull();
    expect(near(pv.rectennaAreaKm2 as number, rectennaAreaM2(5e9) / 1e6)).toBe(true);
    expect(previewStartProject(s, 'groundDataCenter', 1e9, 'grid').rectennaAreaKm2).toBeNull();
  });

  it('公司页给出 SPS 售电的年化收入（计入其他收入）；阶段三之前为 0', () => {
    expect(selectCompanyTab(fresh(2)).spsRevenuePerYear).toBe(0);
    const s = withSps(40, 1e12);
    const v = selectCompanyTab(s);
    expect(v.spsRevenuePerYear).toBe(s.orbital.sps.metrics.revenueUsdPerYear);
    expect(v.spsRevenuePerYear).toBeGreaterThan(0);
    expect(v.flows.some((r) => r.line === 'otherRevenue')).toBe(true);
  });
});

describe('H 的七处文字修正', () => {
  it('①壳层计数用中文数量单位，不出现英文 k', () => {
    expect(formatMetric(10600, '颗')).toBe('1.06 万颗');
    expect(formatMetric(500000, '颗')).toBe('50 万颗');
    expect(formatMetric(8000, '颗')).toBe('8,000 颗');
  });

  it('（合并时补）吨数到“万”以上也用中文数量单位；不到 10 吨仍写 kg', () => {
    expect(formatMetric(891e6, 'kg/年')).toBe('89.1 万吨/年');
    expect(formatMetric(4.54e7, 'kg')).toBe('4.54 万吨');
    expect(formatMetric(7.91e6, 'kg/年')).toBe('7,910 吨/年');
    expect(formatMetric(3e4, 'kg')).toBe('30 吨');
    expect(formatMetric(9000, 'kg')).toBe('9,000 kg');
  });

  it('（合并时补）场景条在有 SPS 时单列它的发电', () => {
    expect(selectScene(fresh(1)).spsW).toBe(0);
    expect(selectScene(withSps(4, 1e12)).spsW).toBeCloseTo(4 * SPS_MODULE_W, 0);
  });

  it('②回传带宽：数值与前缀之间留空格', () => {
    expect(formatBps(56.1e12)).toBe('56.1 Tbit/s');
    expect(formatBps(800e9)).toBe('800 Gbit/s');
    expect(formatBps(500)).toBe('500 bit/s');
  });

  it('③日照倍数为 1 时不再“跟自己比”', () => {
    expect(sunText(1)).not.toContain('倍');
    expect(sunText(1)).toContain('基准');
    expect(sunText(1.4)).toContain('1.4 倍');
    const o = selectBuildTab(fresh(2)).orbit;
    const sso = o.shells.find((x) => x.id === 'sso')!;
    expect(sunText(sso.sunGain)).toBe(sunText(1));
  });

  it('④Optimus 产线按序号叫，不露内部 id；单线上限写清基础上限与科技倍数', () => {
    expect(lineName(0)).toBe('产线 1');
    expect(lineName(2)).toBe('产线 3');
    const s = fresh(2);
    expect(selectOptimusTab(s).lines[0].id).toBe('ol0');
    expect(lineName(0)).not.toContain('ol0');
    const base = selectOptimusTab(s);
    expect(base.lineTechMultiplier).toBeGreaterThanOrEqual(1);
    expect(near(base.lineMaxWithTechPerYear, base.lineMaxPerYear * base.lineTechMultiplier)).toBe(true);
    const txt = lineCapText(base);
    expect(txt).toContain('基础上限');
    expect(txt).toContain('100 万台/年');
    // 研究了倍数以后：基础上限 100 万、科技倍数 ×2、满产最多 200 万——不再自相矛盾
    const t2 = lineCapText({ ...base, lineTechMultiplier: 2, lineMaxWithTechPerYear: 2 * base.lineMaxPerYear });
    expect(t2).toContain('基础上限');
    expect(t2).toContain('×2');
    expect(t2).toContain('200 万台/年');
  });

  it('⑤人年改用万', () => {
    expect(formatPersonYears(317000)).toBe('31.7 万人年');
    expect(formatPersonYears(79400)).toBe('7.94 万人年');
    expect(formatPersonYears(467000)).toBe('46.7 万人年');
    expect(formatPersonYears(4600)).toBe('4,600 人年');
  });

  it('⑥阶段三的运力份额与门槛说法：算力卫星与套件（含 SPS）', () => {
    // 文字在 LaunchTab 的 JSX 里；这里锁住它依赖的读数：阶段三的待发射拆分与 SPS 年套件质量都在 LaunchTabView 里
    const l = selectLaunchTab(fresh(3));
    expect(l.lunar.open).toBe(true);
    expect(l.waiting).toEqual({ satCount: 0, satKg: 0, spsCount: 0, spsKg: 0 });
    expect(l.spsKitKgPerYear).toBe(0);
  });

  it('⑦自主度与说明同一时刻算出：ROB 公开后读数是 100%，即使切片里的 autonomy 还是旧值 0', () => {
    const s = fresh(3);
    s.lunar.autonomy = 0;                // 切片里的值每天在 stepLunar 开头才更新：这里模拟落后一天
    s.events.announced.push('ms:ROB');
    const v = selectLunarTab(s);
    expect(v.robPublic).toBe(true);
    expect(v.autonomy).toBe(1);
    expect(v.autonomy).toBe(lunarAutonomy(s));
    expect(autonomyText(v)).toContain('完全自主');
    // 没公开：读数是遥操作的效率，说明说遥操作
    const t = fresh(3);
    const w = selectLunarTab(t);
    expect(w.robPublic).toBe(false);
    expect(w.autonomy).toBe(lunarAutonomy(t));
    expect(autonomyText(w)).toContain('遥操作');
    // 基地建成后，可用率用同一个自主度乘（页面自洽）
    s.lunar.base.built = true;
    const a = selectLunarTab(s);
    expect(near(a.availability, a.autonomy * a.nightFactor * a.doseFactor)).toBe(true);
  });
});
