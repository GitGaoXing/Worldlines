// M4-B：芯片与 Terafab 量产。模块模板与立项校验、片/月 → W/年、良率爬坡、'terafabYield' 决策、空间级芯片与等级库存、
// takeChips 的领取顺序（与实现包 A 的接口）、一期镜像 tf0 与迁移后的一致、25 GW/年的资本开支量级。

import { describe, expect, it } from 'vitest';
import {
  CHIP_SPACE_GRADE_PREMIUM, CHIP_SPACE_GRADE_SHARE_MAX, CHIP_W_PER_WAFER, PROJECT_TEMPLATES, TERAFAB_MODULE_COST_USD_PER_WAFER_MONTH,
  TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR, TERAFAB_RAMP_DAYS, TERAFAB_YIELD_BOOST_COST_SHARE, TERAFAB_YIELD_START,
} from '../src/data/balance';
import { applyAction } from '../src/sim/actions';
import {
  chipPriceStartUsdPerW, moduleCapacityWPerYear, stepChips, takeChips, terafabCapacityWPerYear, terafabModuleCostUsd, terafabOutputWPerYear,
} from '../src/sim/chips';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { startProject, templateCostUsd } from '../src/sim/projects';
import { createInitialState, type GameState } from '../src/sim/state';

/** 立一个项目并当作今天完工：写 status / completedToday，调一次 stepChips（上线），然后清空发件箱。 */
function finishNow(s: GameState, template: 'terafab' | 'terafabModule', size: number): string {
  const p = startProject(s, template, size, null);
  p.status = 'done';
  p.doneDay = s.day;
  s.projects.completedToday.push(p.id);
  stepChips(s);
  s.projects.completedToday.length = 0;
  return p.id;
}

function dayStep(s: GameState): void {
  s.world.steps = Math.floor((s.day + 1) / 7); // 不变量里世界层周数 = floor(day / 7)
  s.day++;
  stepChips(s);
}

function phase2WithTerafab(): GameState {
  const s = createInitialState(1);
  s.phase.current = 2;
  finishNow(s, 'terafab', 1);
  return s;
}

describe('M4-B 模板与立项校验', () => {
  it('模块每片/月造价由一期反解：与一期同每瓦造价', () => {
    const perWPerYear = chipPriceStartUsdPerW() / TERAFAB_OUTPUT_USD_PER_CAPEX_USD_YEAR; // 每 1 W/年产能花多少美元
    expect(TERAFAB_MODULE_COST_USD_PER_WAFER_MONTH).toBeCloseTo(perWPerYear * 12 * CHIP_W_PER_WAFER, 6);
    // 一期 168 亿 ÷ 每 W/年造价 = 0.79 GW/年
    expect(terafabCapacityWPerYear() / 1e9).toBeCloseTo(0.789, 2);
    expect(PROJECT_TEMPLATES.terafabModule.repeatable).toBe(true);
    expect(PROJECT_TEMPLATES.terafabModule.minPhase).toBe(2);
    expect(PROJECT_TEMPLATES.terafab.repeatable).toBe(false);
    expect(templateCostUsd('terafabModule', 1000)).toBeCloseTo(1000 * TERAFAB_MODULE_COST_USD_PER_WAFER_MONTH, 0);
  });

  it('阶段一不能立模块；阶段二但一期没完工也不能；一期完工后可以，并且可重复', () => {
    const s = createInitialState(1);
    const act = { type: 'startProject', template: 'terafabModule', size: 1000, powerSource: null } as const;
    expect(applyAction(s, act).ok).toBe(false);
    s.phase.current = 2;
    const r = applyAction(s, act);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('一期');
    // 一期只是在建（没完工）也不行
    const p = startProject(s, 'terafab', 1, null);
    expect(applyAction(s, act).ok).toBe(false);
    p.status = 'done';
    expect(applyAction(s, act).ok).toBe(true);
    expect(applyAction(s, act).ok).toBe(true);
    expect(s.projects.list.filter((x) => x.template === 'terafabModule').length).toBe(2);
  });
});

describe('M4-B 一期镜像与模块上线', () => {
  it('一期投产时写第 0 号模块 tf0（片/月 0），与单体字段一致，不重复计产出', () => {
    const s = phase2WithTerafab();
    expect(s.chips.modules.length).toBe(1);
    const m = s.chips.modules[0];
    expect(m.id).toBe('tf0');
    expect(m.wafersPerMonth).toBe(0);
    expect(m.capacityWPerYear).toBe(s.chips.terafab.capacityWPerYear);
    expect(m.yieldFactor).toBe(s.chips.terafab.yieldFactor);
    expect(terafabOutputWPerYear(s.chips)).toBe(s.chips.terafab.capacityWPerYear * s.chips.terafab.yieldFactor);
    for (let i = 0; i < 100; i++) dayStep(s);
    expect(s.chips.modules[0].yieldFactor).toBe(s.chips.terafab.yieldFactor);
    expect(s.chips.modules[0].asked).toBe(true);
    expect(s.events.pending?.kind).not.toBe('terafabYield'); // 一期不开良率决策
  });

  it('模块上线：片/月 × 12 × 每片瓦数；良率从 0.3 线性爬到 1 用 364 天；产出 = 一期 + 模块', () => {
    const s = phase2WithTerafab();
    const id = finishNow(s, 'terafabModule', 10000);
    const m = s.chips.modules.find((x) => x.id === id)!;
    expect(m.capacityWPerYear).toBe(moduleCapacityWPerYear(10000));
    expect(m.capacityWPerYear).toBe(10000 * 12 * CHIP_W_PER_WAFER);
    expect(m.yieldFactor).toBe(TERAFAB_YIELD_START);
    const t0 = s.day;
    for (let i = 0; i < 100; i++) dayStep(s);
    expect(m.yieldFactor).toBeCloseTo(TERAFAB_YIELD_START + (1 - TERAFAB_YIELD_START) * (100 / TERAFAB_RAMP_DAYS), 9);
    const tf = s.chips.terafab;
    expect(terafabOutputWPerYear(s.chips)).toBeCloseTo(tf.capacityWPerYear * tf.yieldFactor + m.capacityWPerYear * m.yieldFactor, 3);
    s.events.pending = null; s.events.queue.length = 0;
    while (s.day - t0 < TERAFAB_RAMP_DAYS + 2) { dayStep(s); s.events.pending = null; }
    expect(m.yieldFactor).toBe(1);
    expect(m.rampProgress).toBe(1);
  });

  it('terafabRamp 科技效果缩短爬坡，进度只增不减', () => {
    const s = phase2WithTerafab();
    s.tech.effects.terafabRamp = 0.5;
    const id = finishNow(s, 'terafabModule', 5000);
    const m = s.chips.modules.find((x) => x.id === id)!;
    for (let i = 0; i < 91; i++) { const before = m.rampProgress; dayStep(s); s.events.pending = null; expect(m.rampProgress).toBeGreaterThanOrEqual(before); }
    expect(m.rampProgress).toBeCloseTo(91 / (TERAFAB_RAMP_DAYS * 0.5), 9);
    s.tech.effects.terafabRamp = 1; // 效果变差也不让进度倒退
    const p = m.rampProgress;
    dayStep(s);
    expect(m.rampProgress).toBeGreaterThan(p);
  });

  it('确定性：两局相同输入的模块状态逐位相同，存档无非法值，不变量成立', () => {
    const run = (): GameState => {
      const s = phase2WithTerafab();
      finishNow(s, 'terafabModule', 8000);
      for (let i = 0; i < 300; i++) { dayStep(s); s.events.pending = null; checkInvariants(s); }
      return s;
    };
    const a = run(), b = run();
    expect(JSON.stringify(a.chips)).toBe(JSON.stringify(b.chips));
    expect(findJsonHazard(a)).toBeNull();
  });
});

describe("M4-B 'terafabYield' 决策", () => {
  function atDecision(): { s: GameState; id: string } {
    const s = phase2WithTerafab();
    const id = finishNow(s, 'terafabModule', 10000);
    s.events.pending = null; s.events.queue.length = 0;
    let n = 0;
    while (s.events.pending === null && n++ < 400) dayStep(s);
    return { s, id };
  }

  it('爬坡过半确定性地开一次，且只开一次；默认选项是等', () => {
    const { s, id } = atDecision();
    const d = s.events.pending!;
    expect(d).not.toBeNull();
    expect(d.kind).toBe('terafabYield');
    expect(d.ref).toBe(id);
    expect(d.options.map((o) => o.id)).toEqual(['boost', 'wait']);
    expect(d.defaultOptionId).toBe('wait');
    const m = s.chips.modules.find((x) => x.id === id)!;
    expect(m.rampProgress).toBeGreaterThanOrEqual(0.5);
    expect(s.day).toBeLessThanOrEqual(184);
    applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: 'wait' });
    for (let i = 0; i < 300; i++) dayStep(s);
    expect(s.events.pending).toBeNull();
  });

  it('选「加钱提速」：花模块建设费用的比例（两家按出资比例），之后爬坡速度翻倍', () => {
    const { s, id } = atDecision();
    const d = s.events.pending!;
    const m = s.chips.modules.find((x) => x.id === id)!;
    const cost = terafabModuleCostUsd(10000) * TERAFAB_YIELD_BOOST_COST_SHARE;
    s.finance.budget.shared = 1e15; // 项目线的额度够用（测试里没跑经济步进）
    const cashBefore = s.finance.pools.tesla + s.finance.pools.spacex;
    const r = applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: 'boost' });
    expect(r.ok).toBe(true);
    expect(m.boosted).toBe(true);
    expect(cashBefore - (s.finance.pools.tesla + s.finance.pools.spacex)).toBeCloseTo(cost, 0);
    const p0 = m.rampProgress;
    dayStep(s);
    expect(m.rampProgress - p0).toBeCloseTo(2 / TERAFAB_RAMP_DAYS, 9);
    // 剩余时间减半：从过半到满约 91 天
    let n = 1;
    while (m.rampProgress < 1 && n < 200) { dayStep(s); n++; }
    expect(n).toBeGreaterThan(85);
    expect(n).toBeLessThan(96);
  });

  it('选「等」不花钱、速度不变；钱不够时「加钱提速」失败、决策仍待决', () => {
    const a = atDecision();
    const cash = a.s.finance.pools.tesla + a.s.finance.pools.spacex;
    expect(applyAction(a.s, { type: 'answerDecision', decisionId: a.s.events.pending!.id, optionId: 'wait' }).ok).toBe(true);
    expect(a.s.finance.pools.tesla + a.s.finance.pools.spacex).toBe(cash);
    expect(a.s.chips.modules.find((x) => x.id === a.id)!.boosted).toBe(false);

    const b = atDecision();
    b.s.finance.pools.tesla = 0; b.s.finance.pools.spacex = 0;
    const r = applyAction(b.s, { type: 'answerDecision', decisionId: b.s.events.pending!.id, optionId: 'boost' });
    expect(r.ok).toBe(false);
    expect(b.s.events.pending).not.toBeNull();
    expect(b.s.chips.modules.find((x) => x.id === b.id)!.boosted).toBe(false);
  });
});

describe('M4-B 空间级芯片与等级库存', () => {
  it('没解锁 spaceGradeChips 时一律标准级', () => {
    const s = phase2WithTerafab();
    finishNow(s, 'terafabModule', 10000);
    s.chips.split = { ground: 0, orbital: 1 };
    for (let i = 0; i < 60; i++) { dayStep(s); s.events.pending = null; }
    expect(s.chips.grade.space).toBe(0);
    expect(s.chips.grade.standard).toBe(s.chips.inventoryW);
  });

  it('解锁后产空间级：占产出的 min(份额上限, 在轨份额)，成本 ×溢价，standard + space = inventoryW', () => {
    const mk = (flag: boolean): GameState => {
      const s = phase2WithTerafab();
      finishNow(s, 'terafabModule', 10000);
      s.tech.flags.spaceGradeChips = flag;
      s.chips.orderWPerYear = 0; // 只看自产
      s.chips.split = { ground: 0.2, orbital: 0.8 };
      return s;
    };
    const on = mk(true), off = mk(false);
    for (const s of [on, off]) { dayStep(s); s.events.pending = null; }
    const delivered = on.chips.deliveredTodayW;
    expect(delivered).toBeGreaterThan(0);
    expect(on.chips.grade.space / delivered).toBeCloseTo(CHIP_SPACE_GRADE_SHARE_MAX, 9);
    expect(on.chips.grade.standard + on.chips.grade.space).toBeCloseTo(on.chips.inventoryW, 3);
    // 同样的产出，开着空间级多花 (1 + 0.5 × 0.3) 倍成本
    expect(on.chips.deliveredTodayW).toBeCloseTo(off.chips.deliveredTodayW, 3);
    const spentOn = off.finance.pools.spacex + off.finance.pools.tesla - (on.finance.pools.spacex + on.finance.pools.tesla);
    expect(spentOn).toBeGreaterThan(0);
    // 在轨份额小于上限时按在轨份额
    const low = mk(true);
    low.chips.split = { ground: 0.8, orbital: 0.2 };
    dayStep(low); low.events.pending = null;
    expect(low.chips.grade.space / low.chips.deliveredTodayW).toBeCloseTo(0.2, 9);
    expect(CHIP_SPACE_GRADE_PREMIUM).toBeGreaterThan(1);
  });

  it('takeChips：去在轨的先扣空间级；其他去处先扣标准级，标准级不够再扣空间级；总量守恒', () => {
    const s = createInitialState(1);
    const c = s.chips;
    c.inventoryW = 100; c.grade = { standard: 60, space: 40 };
    c.reserved = { ground: 0, orbital: 0 }; c.split = { ground: 0.5, orbital: 0.5 };
    expect(takeChips(s, 'orbital', 30)).toBe(30);
    expect(c.grade).toEqual({ standard: 60, space: 10 });
    expect(takeChips(s, 'orbital', 25)).toBe(25); // 空间级只剩 10，再扣标准级 15
    expect(c.grade).toEqual({ standard: 45, space: 0 });
    c.inventoryW = 70; c.grade = { standard: 30, space: 40 };
    expect(takeChips(s, 'ground', 20)).toBe(20);
    expect(c.grade).toEqual({ standard: 10, space: 40 });
    expect(takeChips(s, 'ground', 25)).toBe(25); // 标准级只剩 10，再扣空间级 15
    expect(c.grade).toEqual({ standard: 0, space: 25 });
    expect(c.grade.standard + c.grade.space).toBe(c.inventoryW);
    checkInvariants(s);
  });

  it('预留规则不受等级影响：在轨领芯片仍只能拿自己的预留 + 公共库存', () => {
    const s = createInitialState(1);
    const c = s.chips;
    c.inventoryW = 100; c.grade = { standard: 0, space: 100 };
    c.reserved = { ground: 70, orbital: 10 }; c.split = { ground: 0.5, orbital: 0.5 };
    // 在轨：自己的预留 10 + 公共库存 20 = 30，地面预留 70 拿不到（即使它们是空间级）
    expect(takeChips(s, 'orbital', 100)).toBe(30);
    expect(c.reserved.ground).toBe(70);
    expect(c.grade.space).toBe(70);
  });
});

describe('M4-B 量级：25 GW/年的模块资本开支', () => {
  it('模块与一期同每瓦造价：25 GW/年 ≈ 5.3e11 美元，落在设计第 11 节 0.4–0.7 万亿的区间内', () => {
    const wpm = 25e9 / (12 * CHIP_W_PER_WAFER);
    const capex = terafabModuleCostUsd(wpm);
    expect(wpm).toBeGreaterThan(5e4);
    expect(wpm).toBeLessThan(1e5);
    expect(capex).toBeGreaterThan(0.4e12);
    expect(capex).toBeLessThan(0.7e12);
  });
});
