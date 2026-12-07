// M4 修复 G7（代码卫生）补的测试：
// 1. 算力三分的预览与模拟层共用 compute.splitCompute：回传封顶砍到租约时，预览的数与 summarizeCompute 写进 metrics 的数一致（原来 rest 偏大）；
// 2. 立项滑杆的默认值与上限（SIZE_SPECS）读同一个来源：月面电源默认 = 极地上限、整流天线默认读 START、Optimus 产线上限 = 立项校验的上限；
// 3. 具名常数：开局产线 id、Terafab 一期模块 id、缺口判据的两个常数与原来的字面量相同；
// 4. 缺口原因 optimusShortfallReason 仍按原判据分。
import { describe, expect, it } from 'vitest';
import {
  LUNAR_POLAR_POWER_CAP_W, OPTIMUS_CAPACITY_PER_YEAR, OPTIMUS_SHORTFALL_CHIP_EMPTY_SHARE, OPTIMUS_SHORTFALL_TOLERANCE,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { isPhaseOneModuleId, PHASE_ONE_MODULE_ID } from '../src/sim/chips';
import { newComputeSplit, splitCompute, summarizeCompute } from '../src/sim/compute';
import { optimusLineBlockedReason, START_LINE_ID } from '../src/sim/optimus';
import { previewComputeAlloc, selectProjectTemplates } from '../src/sim/selectors';
import { createInitialState, type GameState } from '../src/sim/state';

function fresh(phase: number): GameState {
  const s = createInitialState(20270101, { worldLine: 'reference' });
  s.phase.current = phase;
  return s;
}

/** 阶段二：地面 1 GW、在轨 1 GW 但在轨的算力一点也卖不出去（回传带宽 0），合同租约 1.5 GW。 */
function backhaulCutState(): GameState {
  const s = fresh(2);
  s.ground.metrics.effectiveW = 1e9; s.ground.metrics.flops = 1e19;
  s.orbital.metrics.effectiveW = 1e9; s.orbital.metrics.flops = 1e20; s.orbital.metrics.sellableFlops = 0;
  s.compute.leases = [{
    id: 'l-test', tenant: 'T', powerW: 1.5e9, usdPerMonth: 1e8, startDay: 0, endDay: 1e6, status: 'active', decision: 'none', renewUsdPerMonth: 0,
  }];
  s.compute.alloc = { lease: 0.1, serve: 0.8, train: 0.1 };
  return s;
}

describe('splitCompute：预览与模拟层同一套分法', () => {
  it('回传封顶砍到租约：预览的现货 / 服务 / 训练与 summarizeCompute 写进 metrics 的数逐位相同，砍下的功率 = 0.95 GW', () => {
    const s = backhaulCutState();
    summarizeCompute(s);
    const m = s.compute.metrics;
    expect(s.compute.backhaulLimited).toBe(true);
    expect(m.leasedW).toBeCloseTo(1e9, 3);            // 租约 1.5 GW 被砍到地面能卖的 1 GW
    const pv = previewComputeAlloc(s, s.compute.alloc);
    expect(pv.spotW).toBe(m.spotW);
    expect(pv.serveW).toBe(m.serveW);
    expect(pv.trainW).toBe(m.trainW);
    expect(pv.backhaulLimited).toBe(true);
    // 修正前：预览按“砍后的租约 1 GW”算 rest = 1 GW，砍下 0.9 GW；现在按合同租约 1.5 GW 算 rest = 0.5 GW，砍下 0.95 GW
    expect(pv.backhaulCutW).toBeCloseTo(0.95e9, 3);
    expect(pv.spotW + pv.serveW + pv.trainW + m.leasedW).toBeCloseTo(2e9, 3);
  });

  it('不封顶（阶段一）时 cutW = 0、租约不被砍；结果写进传入的对象并原样返回', () => {
    const s = fresh(1);
    const out = newComputeSplit();
    const r = splitCompute(s, 1e9, 4e8, { lease: 0.2, serve: 0.5, train: 0.3 }, 1e12, out);
    expect(r).toBe(out);
    expect(r.limited).toBe(false);
    expect(r.cutW).toBe(0);
    expect(r.leasedW).toBe(4e8);
    expect(r.spotW).toBeCloseTo(0.2 * 6e8, 3);
    expect(r.serveW).toBeCloseTo(0.5 * 6e8, 3);
    expect(r.trainW).toBeCloseTo(0.3 * 6e8, 3);
  });

  it('合同租约比总量大时只占总量：rest 为 0', () => {
    const s = fresh(1);
    const r = splitCompute(s, 1e9, 3e9, { lease: 0.2, serve: 0.5, train: 0.3 }, 1e12, newComputeSplit());
    expect(r.leasedW).toBe(1e9);
    expect(r.spotW + r.serveW + r.trainW).toBe(0);
  });
});

describe('立项滑杆：SIZE_SPECS 的默认值与上限', () => {
  const view = (s: GameState, id: string) => selectProjectTemplates(s).find((t) => t.id === id)!;

  it('月面电源默认 = 极地上限（常数改了，默认跟着变）', () => {
    expect(view(fresh(3), 'lunarSolarField').sizeDefault).toBe(LUNAR_POLAR_POWER_CAP_W);
  });
  it('整流天线默认 = 1978 年参考系统单星并网功率（读 START）', () => {
    expect(view(fresh(3), 'rectenna').sizeDefault).toBe(START.engineering.spsGridPowerPerSatellite.value);
  });
  it('Optimus 产线滑杆上限 = 立项校验的上限（更大的规模会被拒；满产再乘科技倍数，那是满产不是立项规模）', () => {
    const s = fresh(2);
    const v = view(s, 'optimusLine');
    expect(v.sizeMax).toBe(OPTIMUS_CAPACITY_PER_YEAR);
    expect(optimusLineBlockedReason(s, v.sizeMax)).toBeNull();
    expect(optimusLineBlockedReason(s, v.sizeMax + 1)).not.toBeNull();
  });
});

describe('具名常数与原字面量相同', () => {
  it('开局产线 id、Terafab 一期模块 id', () => {
    expect(START_LINE_ID).toBe('ol0');
    expect(PHASE_ONE_MODULE_ID).toBe('tf0');
    expect(isPhaseOneModuleId('tf0')).toBe(true);
    expect(isPhaseOneModuleId('tf1')).toBe(false);
    expect(fresh(1).optimus.lines[0].id).toBe(START_LINE_ID);
  });
  it('Optimus 缺口判据的两个常数', () => {
    expect(OPTIMUS_SHORTFALL_TOLERANCE).toBe(0.999);
    expect(OPTIMUS_SHORTFALL_CHIP_EMPTY_SHARE).toBe(0.01);
  });
});
