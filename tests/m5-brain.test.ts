// C5：阶段六「套娃脑」（设计第 8 节）。层温/半径/面积与 physics 公式逐项一致、建造与物质守恒、芯片温度上限、终局门槛两条件、
// recycleFleet 在 recycleToLayers 返回 0 时不改状态、matterCycleMult ≥ 1 且物质用尽时变大、'layerPlan' 与 'matterSource' 的每个选项。
// 阶段一至三 simulate 逐字相同（见 npm run forecast / tools/check-forecast 的手动验收，这里只测 brain 在阶段 < 4 不做事）。

import { describe, expect, it } from 'vitest';
import {
  BRAIN_BEAM_EFF, BRAIN_EMISSIVITY, BRAIN_LAYERS_MAX, BRAIN_OPS_SHARE, FINAL_COMPUTE_W, MARS_MATTER_MULT, MATTER_MULT_CAP, VENUS_MATTER_MULT,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { applyAction, validateShape, type Action } from '../src/sim/actions';
import {
  brainChipsWithinLimit, brainComputeW, brainPublicView, checkBrainInvariants, chipMaxTempK, deepSpaceComputeW, handleBrainAction, initBrain,
  matterCycleMult, receiveLayerProductKg, resolveBrainDecision, stepBrain, type BrainState,
} from '../src/sim/brain';
import { stubDecisionDraft, type Decision } from '../src/sim/events';
import { checkInvariants } from '../src/sim/invariants';
import { radiatingAreaM2, shellRadiusAu, shellTempK, STEFAN_BOLTZMANN } from '../src/sim/physics';
import { createInitialState, type GameState } from '../src/sim/state';
import { mercuryMinableKg } from '../src/sim/swarm';

/** 造一个阶段六的状态：phase.current = 6，水星舰队已采一部分（用于 matterCycleMult）、截获功率给定。 */
function phase6State(opts: { capturedW?: number; minedKg?: number } = {}): GameState {
  const s = createInitialState(1);
  s.phase.current = 6;
  s.swarm.metrics.capturedW = opts.capturedW ?? 1e26;
  s.swarm.minedKg = opts.minedKg ?? 0;
  return s;
}

const decision = (kind: 'layerPlan' | 'matterSource'): Decision => ({ ...stubDecisionDraft(kind), kind, id: 'd1', openedDay: 0 });

describe('C5 套娃脑：层温/半径/面积与 physics 公式一致', () => {
  it('shellRadiusAu / shellTempK 互为反函数；手算三个参考点（设计 8.1 的表）', () => {
    for (const [tempK, radiusAu] of [[400, 1.02], [300, 1.82], [500, 0.65]] as const) {
      expect(shellRadiusAu(tempK, BRAIN_EMISSIVITY)).toBeCloseTo(radiusAu, 1);
      expect(shellTempK(shellRadiusAu(tempK, BRAIN_EMISSIVITY), BRAIN_EMISSIVITY)).toBeCloseTo(tempK, 6);
    }
  });

  it('第 1 层面积/质量：P = 1e26 W、400 K 时面积与质量与设计表一致（约 7.7e22 m²、1.5e23 kg）', () => {
    const density = START.engineering.computeLayerArealDensity.value;
    const areaM2 = radiatingAreaM2(1e26, 400, BRAIN_EMISSIVITY);
    expect(areaM2).toBeCloseTo(7.7e22, -22); // 两位有效数字量级核对（设计表本身只给两位）
    expect(areaM2 * density).toBeCloseTo(1.5e23, -22);
    // 辐射能力反过来等于 P（A ε σ T⁴ = P）
    expect(areaM2 * BRAIN_EMISSIVITY * STEFAN_BOLTZMANN * 400 ** 4).toBeCloseTo(1e26, -20);
  });

  it('层建到目标质量后，stepBrain 算出的 computeW 等于送电效率 × 截获功率（直接吸收阳光很小，忽略级数一致）', () => {
    const s = phase6State({ capturedW: 4e25 });
    const r1 = resolveBrainDecision(s, decision('layerPlan'), 'fast');
    expect(r1).toEqual({ ok: true });
    receiveLayerProductKg(s, 1e30); // 远超目标，保证第 1 层吃满
    stepBrain(s);
    const expectW = BRAIN_BEAM_EFF * 4e25;
    expect(s.brain.metrics.computeW).toBeGreaterThan(expectW * 0.999);
    expect(s.brain.metrics.computeW).toBeLessThanOrEqual(s.brain.metrics.harnessedW + 1e-6);
  });
});

describe('C5 套娃脑：建造与物质守恒', () => {
  it('receiveLayerProductKg 只记账，stepBrain 才分进层；物质守恒：收到 = 已建 + 在建 + 损失', () => {
    const s = phase6State({ capturedW: 1e20 }); // 很小的截获功率，目标质量很小，容易留下 queuedKg
    resolveBrainDecision(s, decision('layerPlan'), 'fast');
    receiveLayerProductKg(s, 1000);
    expect(s.brain.queuedKg).toBe(1000); // 还没走 stepBrain，没分配
    stepBrain(s);
    const built = s.brain.layers.reduce((a, l) => a + l.massKg, 0);
    expect(built + s.brain.queuedKg + s.brain.ledger.lostKg).toBeCloseTo(s.brain.ledger.receivedKg, 6);
    expect(checkBrainInvariants(s)).toBeNull();
  });

  it('没有 plan 时，收到的物质全部堆在 queuedKg（不会丢、不会报错）', () => {
    const s = phase6State();
    s.brain.plan = null; // 还没规划
    s.brain.layerPlanAsked = true; // 不让 stepBrain 自动开决策干扰这条
    receiveLayerProductKg(s, 500);
    stepBrain(s);
    expect(s.brain.queuedKg).toBe(500);
    expect(s.brain.layers).toEqual([]);
    expect(checkBrainInvariants(s)).toBeNull();
  });

  it('plan 变短（recomputeTechEffects 之外，直接改 plan + 调 setLayerPlan）时，多出来的质量退回 queuedKg', () => {
    const s = phase6State({ capturedW: 1e26 });
    const limit = chipMaxTempK(s);
    expect(applyAction(s, { type: 'setLayerPlan', tempsK: [limit, 350] }).ok).toBe(true);
    receiveLayerProductKg(s, 1e30);
    stepBrain(s);
    const builtBefore = s.brain.layers.reduce((a, l) => a + l.massKg, 0);
    const totalBefore = builtBefore + s.brain.queuedKg;
    expect(builtBefore).toBeGreaterThan(0);
    expect(s.brain.layers.length).toBe(2);
    expect(applyAction(s, { type: 'setLayerPlan', tempsK: [limit] }).ok).toBe(true);
    expect(s.brain.layers.length).toBe(1);
    const totalAfter = s.brain.layers.reduce((a, l) => a + l.massKg, 0) + s.brain.queuedKg;
    // 总物质（已建 + 在建）不因为改规划而丢失或增加，只是在层之间重新分配
    // （M5 I5a：第 1 层目标改了以后两层的分法变了，1e30 kg 上差一两个末位；按相对误差比）
    expect(Math.abs(totalAfter - totalBefore)).toBeLessThanOrEqual(1e-12 * totalBefore);
    expect(checkBrainInvariants(s)).toBeNull();
  });
});

describe('C5 套娃脑：芯片温度上限', () => {
  it('setLayerPlan 的第 1 层温度超过 chipMaxTempK 时被拒绝（blocked），状态不变', () => {
    const s = phase6State();
    const limit = chipMaxTempK(s);
    const before = JSON.stringify(s.brain);
    const r = applyAction(s, { type: 'setLayerPlan', tempsK: [limit + 50] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('blocked');
    expect(JSON.stringify(s.brain)).toBe(before);
  });

  it('形状校验通过但超温的 custom plan 仍被 handleBrainAction 挡住（validateShape 只管形状）', () => {
    const s = phase6State();
    const limit = chipMaxTempK(s);
    expect(validateShape({ type: 'setLayerPlan', tempsK: [limit + 1] })).toBeNull();
    const r = handleBrainAction(s, { type: 'setLayerPlan', tempsK: [limit + 1] });
    expect(r.ok).toBe(false);
  });

  it('超温时终局不过：第 1 层温度手工改到超过上限，brainChipsWithinLimit 为 false', () => {
    const s = phase6State({ capturedW: 1e30 });
    resolveBrainDecision(s, decision('layerPlan'), 'fast');
    receiveLayerProductKg(s, 1e30);
    stepBrain(s);
    expect(s.brain.metrics.computeW).toBeGreaterThan(0);
    expect(brainChipsWithinLimit(s)).toBe(true);
    s.brain.layers[0].tempK = chipMaxTempK(s) + 10; // 模拟越界
    s.brain.plan![0].tempK = s.brain.layers[0].tempK;
    expect(brainChipsWithinLimit(s)).toBe(false);
    expect(checkBrainInvariants(s)).not.toBeNull();
  });
});

describe('C5 套娃脑：终局门槛（Q-2）', () => {
  it('两条件都满足才算终局：功率够但没有层（false）；层够但功率不够（false）；两条都够（true）', () => {
    const s = phase6State({ capturedW: FINAL_COMPUTE_W / BRAIN_BEAM_EFF + 1e24 });
    expect(brainComputeW(s)).toBe(0);
    expect(brainChipsWithinLimit(s)).toBe(false);
    resolveBrainDecision(s, decision('layerPlan'), 'fast');
    receiveLayerProductKg(s, 1e30);
    stepBrain(s);
    expect(brainChipsWithinLimit(s)).toBe(true);
    expect(brainComputeW(s)).toBeGreaterThanOrEqual(FINAL_COMPUTE_W);
  });

  it('功率不够时 brainComputeW < FINAL_COMPUTE_W（物质没跟上）', () => {
    const s = phase6State({ capturedW: 1e20 });
    resolveBrainDecision(s, decision('layerPlan'), 'fast');
    receiveLayerProductKg(s, 1); // 很少的物质
    stepBrain(s);
    expect(brainComputeW(s)).toBeLessThan(FINAL_COMPUTE_W);
  });
});

describe('C5 套娃脑：recycleFleet 与 swarm.recycleToLayers 的交接', () => {
  it('recycleToLayers 还是地基桩（恒返回 0）时，recycleFleet 不改 s.brain', () => {
    const s = phase6State();
    const before = JSON.stringify(s.brain);
    const r = applyAction(s, { type: 'recycleFleet', kg: 1000 });
    expect(r.ok).toBe(true);
    expect(JSON.stringify(s.brain)).toBe(before);
  });
});

describe("C5 套娃脑：matterCycleMult", () => {
  it('没有第二来源时 ≥ 1，且随水星已采份额上升而变大（物质用尽时变大）', () => {
    const s = phase6State({ minedKg: 0 });
    const cap = mercuryMinableKg();
    const m0 = matterCycleMult(s);
    expect(m0).toBeGreaterThanOrEqual(1);
    s.swarm.minedKg = cap * 0.6;
    const m1 = matterCycleMult(s);
    expect(m1).toBeGreaterThan(m0);
    s.swarm.minedKg = cap * 0.85;
    const m2 = matterCycleMult(s);
    expect(m2).toBeGreaterThan(m1);
    expect(m2).toBeLessThan(MATTER_MULT_CAP); // 仍未到封顶，验证真的在涨，不是撞顶
    s.swarm.minedKg = cap * 0.999;
    const m3 = matterCycleMult(s);
    expect(m3).toBe(MATTER_MULT_CAP); // 接近枯竭时撞顶
  });

  it('开火星 / 金星之后换成固定的物流倍数（≥ 1）', () => {
    const s = phase6State({ minedKg: mercuryMinableKg() * 0.999 });
    expect(resolveBrainDecision(s, decision('matterSource'), 'mars')).toEqual({ ok: true });
    expect(matterCycleMult(s)).toBe(MARS_MATTER_MULT);
    const s2 = phase6State({ minedKg: mercuryMinableKg() * 0.999 });
    expect(resolveBrainDecision(s2, decision('matterSource'), 'venus')).toEqual({ ok: true });
    expect(matterCycleMult(s2)).toBe(VENUS_MATTER_MULT);
  });
});

describe("C5 套娃脑：'layerPlan' 与 'matterSource' 的每个选项", () => {
  it("'layerPlan'：fast / balanced / cold 各给出合法、递减、第 1 层不超限的规划", () => {
    for (const optionId of ['fast', 'balanced', 'cold'] as const) {
      const s = phase6State();
      const limit = chipMaxTempK(s);
      expect(resolveBrainDecision(s, decision('layerPlan'), optionId)).toEqual({ ok: true });
      expect(s.brain.plan).not.toBeNull();
      const temps = s.brain.plan!.map((p) => p.tempK);
      expect(temps[0]).toBeLessThanOrEqual(limit);
      for (let i = 1; i < temps.length; i++) expect(temps[i]).toBeLessThan(temps[i - 1]);
      expect(temps.length).toBeLessThanOrEqual(BRAIN_LAYERS_MAX);
      expect(s.brain.layers.length).toBe(temps.length);
      expect(checkBrainInvariants(s)).toBeNull();
    }
  });

  it("'layerPlan'：未知选项不改状态（仍返回 ok，交给调度员代答兜底）", () => {
    const s = phase6State();
    const before = JSON.stringify(s.brain);
    expect(resolveBrainDecision(s, decision('layerPlan'), '???')).toEqual({ ok: true });
    expect(JSON.stringify(s.brain)).toBe(before);
  });

  it("'matterSource'：mars / venus 各设第二来源一次；none 与第二次选择都不改 source", () => {
    for (const optionId of ['mars', 'venus'] as const) {
      const s = phase6State();
      expect(resolveBrainDecision(s, decision('matterSource'), optionId)).toEqual({ ok: true });
      expect(s.brain.second.source).toBe(optionId);
      expect(s.brain.second.openDay).toBe(s.day);
      // 已经开过之后再选另一个不生效
      expect(resolveBrainDecision(s, decision('matterSource'), optionId === 'mars' ? 'venus' : 'mars')).toEqual({ ok: true });
      expect(s.brain.second.source).toBe(optionId);
    }
    const s = phase6State();
    expect(resolveBrainDecision(s, decision('matterSource'), 'none')).toEqual({ ok: true });
    expect(s.brain.second.source).toBeNull();
  });
});

describe('C5 套娃脑：阶段 < 4 不做事、不抽随机数', () => {
  it('stepBrain 在阶段 1–3 什么都不改', () => {
    for (const phase of [1, 2, 3]) {
      const s = createInitialState(1);
      s.phase.current = phase;
      s.swarm.metrics.capturedW = 1e26;
      const before = JSON.stringify(s.brain);
      stepBrain(s);
      expect(JSON.stringify(s.brain)).toBe(before);
    }
  });
});

describe('C5 套娃脑：公开视图与深空算力聚合', () => {
  it('brainPublicView 给出每层的温度/半径/进度/质量，不含隐藏量', () => {
    const s = phase6State({ capturedW: 1e24 });
    resolveBrainDecision(s, decision('layerPlan'), 'balanced');
    receiveLayerProductKg(s, 1e18);
    stepBrain(s);
    const view = brainPublicView(s);
    expect(view.layers.length).toBe(2);
    for (const l of view.layers) {
      expect(l.progress).toBeGreaterThanOrEqual(0);
      expect(l.progress).toBeLessThanOrEqual(1);
      expect(l.radiusAu).toBeGreaterThan(0);
    }
    expect(view.metrics.computeW).toBe(s.brain.metrics.computeW);
  });

  it('deepSpaceComputeW 含 brain.metrics.opsW（opsW = computeW × BRAIN_OPS_SHARE）', () => {
    const s = phase6State({ capturedW: 1e26 });
    resolveBrainDecision(s, decision('layerPlan'), 'fast');
    receiveLayerProductKg(s, 1e30);
    stepBrain(s);
    expect(s.brain.metrics.opsW).toBeCloseTo(s.brain.metrics.computeW * BRAIN_OPS_SHARE, 3);
    expect(deepSpaceComputeW(s)).toBeGreaterThanOrEqual(s.brain.metrics.opsW);
  });
});

describe('C5 套娃脑：initBrain 不读 ctx.params、不抽随机数', () => {
  it('initBrain() 的形状是空规划、空层、物质账为零', () => {
    const b: BrainState = initBrain();
    expect(b.plan).toBeNull();
    expect(b.layers).toEqual([]);
    expect(b.queuedKg).toBe(0);
    expect(b.ledger).toEqual({ receivedKg: 0, lostKg: 0 });
    expect(b.second).toEqual({ source: null, minedKg: 0, openDay: -1 });
  });
});

describe('C5 套娃脑：全局不变量钩子', () => {
  it('checkInvariants 能跑到 checkBrainInvariants（一条合法的阶段六状态过全部不变量）', () => {
    const s = phase6State({ capturedW: 5e25 });
    resolveBrainDecision(s, decision('layerPlan'), 'balanced');
    receiveLayerProductKg(s, 1e24);
    stepBrain(s);
    expect(() => checkInvariants(s)).not.toThrow();
  });
});

// ============================================================================
// 给 B5、I5 的量级参照（报告用）：参考设计（4 层上限内的默认 1 层 400 K 方案）到终局要多少 kg 物质，占水星可采量多少。
// ============================================================================

describe('C5 套娃脑：报告——参考方案到终局的物质量级', () => {
  it('打印：默认 400 K 单层方案，承载 FINAL_COMPUTE_W 的第 1 层质量与占水星可采量的比例', () => {
    const s = phase6State({ capturedW: FINAL_COMPUTE_W / BRAIN_BEAM_EFF });
    resolveBrainDecision(s, decision('layerPlan'), 'fast'); // chipMaxTempK 默认 398 K（没有 hotChips）
    receiveLayerProductKg(s, 1e30);
    stepBrain(s);
    const massKg = s.brain.layers[0].massKg;
    const cap = mercuryMinableKg();
    // eslint-disable-next-line no-console
    console.log(`[C5 报告] 第 1 层（${s.brain.layers[0].tempK.toFixed(0)} K）到终局约需 ${massKg.toExponential(2)} kg，占水星可采量 ${((massKg / cap) * 100).toFixed(1)}%`);
    expect(massKg).toBeGreaterThan(0);
    expect(cap).toBeGreaterThan(0);
  });
});
