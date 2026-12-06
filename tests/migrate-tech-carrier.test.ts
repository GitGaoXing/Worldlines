// 存档 3 → 4 迁移：由项目承载的科技节点（飞船复飞、在轨加注）。承载项目在旧存档里早已完工的，迁移时按项目的完工日
// 登记为已完成，与没存过档的那一局相同；迁移后第一天不再补记，也不多出“科技完成”的日志。

import { describe, expect, it } from 'vitest';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance, stepDayInPlace } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import { answerDefaultsPolicy, defaultPolicy, type Policy } from '../src/sim/policy';
import { deserializeState, SAVE_FORMAT } from '../src/save/codec';

function started(seed: number): GameState {
  const s = createInitialState(seed);
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 把当前状态改回第 3 版的形状（与 m3-foundation.test.ts 的同名函数相同）。 */
function toV3(s: GameState): string {
  const o = JSON.parse(JSON.stringify(s)) as Record<string, any>;
  o.schema = 3;
  delete o.markets; delete o.tech; delete o.oversight; delete o.signals;
  o.grok.tree = {};
  delete o.rng.tech; delete o.rng.oversight;
  for (const k of ['gwpUsdPerYear', 'gwpGrowthPerYear', 'robotStock', 'robotProductionPerYear', 'spacePowerW']) delete o.world.reading[k];
  return JSON.stringify({ format: SAVE_FORMAT, schema: 3, state: o });
}

describe('存档 3 → 4 迁移：由项目承载的科技节点', () => {
  it('承载项目已完工：按完工日登记，迁移后第一天不补记日志', () => {
    // 第 3 版存档来自 M2，那时的默认策略不碰新切片：存档前用去掉 M3 行动的默认策略玩。
    const m3Types: readonly string[] = ['setResearchQueue', 'setResearchSpend', 'setOversightBudget', 'setDelegation', 'setResearchThrottle', 'answerForecast'];
    const m2Policy: Policy = (st) => defaultPolicy(st).filter((a) => !m3Types.includes(a.type));
    const s = started(11);
    for (let i = 0; i < 40 && !s.tech.done.includes('shipReflight'); i++) advance(s, 30, { policy: m2Policy });
    expect(s.tech.done).toContain('shipReflight');

    const r = deserializeState(toV3(s));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const m = r.state;
    expect(m.tech.done).toEqual(s.tech.done);
    expect(m.tech.doneDay).toEqual(s.tech.doneDay);

    const logLen = m.events.log.length;
    while (m.events.pending) {
      applyAction(m, { type: 'answerDecision', decisionId: m.events.pending.id, optionId: m.events.pending.defaultOptionId });
    }
    stepDayInPlace(m);
    expect(m.events.log.slice(logLen).some((e) => e.kind === 'tech')).toBe(false);
    expect(m.tech.doneDay.shipReflight).toBe(s.tech.doneDay.shipReflight);
    // 迁移后的局照常能往下推进
    advance(m, 30, { policy: answerDefaultsPolicy });
    expect(m.day).toBeGreaterThan(s.day);
  });
});
