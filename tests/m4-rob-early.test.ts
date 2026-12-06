// M4-I：通用机器人门槛（ROB）决策的真效果（设计 10.1 末行）。ROB 公开时 events 记 'robPending'；选“提前布局”花 WM_ROB_EARLY_COST_USD、
// 当时记 'robEarly'，月面机器人马上完全自主；选“观望”要等公开满 ROB_EARLY_LEAD_DAYS 天（'robAdopted'）。lunar.lunarAutonomy 只读
// events.announced。默认策略怎么答在 tests/policy.test.ts。
import { describe, expect, it } from 'vitest';
import { ROB_EARLY_LEAD_DAYS, WM_ROB_EARLY_COST_USD } from '../src/data/balance';
import { applyAction } from '../src/sim/actions';
import { totalCash } from '../src/sim/economy';
import type { Decision } from '../src/sim/events';
import { LUNAR_TELEOP_AUTONOMY, lunarAutonomy } from '../src/sim/lunar';
import { answerDefaultsPolicy } from '../src/sim/policy';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { techEffect } from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';

const ADOPTED_LOG = '通用机器人的软件和供应链成熟了：月面作业不再靠地球遥操作';
/** 到期按世界层的读数时间判断，读数每周更新一次：最多晚一周。 */
const WORLD_STEP_DAYS = 7;

function answer(s: GameState, optionId: string): void {
  const d = s.events.pending!;
  expect(applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId }).ok).toBe(true);
}

/** 开局答完合并，推进到第 7 天，把世界层的 ROB 时间设成今天，再推进一天：ROB 公开、开出决策（同 tests/events-m3.test.ts 的做法）。 */
function atRob(seed = 12): GameState {
  const s = createInitialState(seed);
  // 用函数读待决决策：推进一天会改它，直接读 s.events.pending 会被类型收窄成循环结束时的 null
  const pending = (): Decision | null => s.events.pending;
  answer(s, pending()!.defaultOptionId);
  advance(s, 7, { policy: answerDefaultsPolicy });
  for (let d = pending(); d !== null; d = pending()) answer(s, d.defaultOptionId);
  s.world.state.ms.ROB = s.world.reading.t;
  stepDayInPlace(s);
  for (let d = pending(); d !== null && d.kind !== 'worldMilestone'; d = pending()) answer(s, d.defaultOptionId);
  expect(pending()?.ref).toBe('ROB');
  return s;
}

const teleop = (s: GameState): number => Math.min(1, LUNAR_TELEOP_AUTONOMY * techEffect(s, 'teleopProductivity'));
const adoptedLogs = (s: GameState): number => s.events.log.filter((e) => e.text === ADOPTED_LOG).length;

/** 答完以后一天天推进（默认选项答其余决策），返回第几天出现 'robAdopted'（从 ROB 公开那天算）。 */
function daysUntilAdopted(s: GameState, robDay: number, maxDays = ROB_EARLY_LEAD_DAYS + 30): number {
  while (!s.events.announced.includes('robAdopted') && s.day - robDay < maxDays) advance(s, 1, { policy: answerDefaultsPolicy });
  return s.day - robDay;
}

describe('ROB「提前布局」与「观望」（M4-I）', () => {
  it('ROB 公开时记 robPending，月面还是遥操作的自主度；只有 ms:ROB、没有 robPending（这条规则之前的存档）按已经落地算', () => {
    const s = atRob();
    expect(s.events.announced).toContain('ms:ROB');
    expect(s.events.announced).toContain('robPending');
    expect(teleop(s)).toBeLessThan(1);
    expect(lunarAutonomy(s)).toBe(teleop(s));
    const legacy = cloneState(s);
    legacy.events.announced = legacy.events.announced.filter((k) => k !== 'robPending');
    expect(lunarAutonomy(legacy)).toBe(1);
  });

  it(`观望：不花钱；公开满 ${ROB_EARLY_LEAD_DAYS} 天才记 robAdopted、记一条日志，月面自主度这才到 1`, () => {
    const s = atRob();
    const robDay = s.day - 1;
    const cash = totalCash(s);
    answer(s, 'wait');
    expect(totalCash(s)).toBe(cash);
    expect(s.events.announced).not.toContain('robEarly');
    advance(s, ROB_EARLY_LEAD_DAYS - 10, { policy: answerDefaultsPolicy });
    expect(s.events.announced).not.toContain('robAdopted');
    expect(lunarAutonomy(s)).toBe(teleop(s));
    const d = daysUntilAdopted(s, robDay);
    expect(d).toBeGreaterThanOrEqual(ROB_EARLY_LEAD_DAYS);
    expect(d).toBeLessThanOrEqual(ROB_EARLY_LEAD_DAYS + WORLD_STEP_DAYS);
    expect(lunarAutonomy(s)).toBe(1);
    expect(adoptedLogs(s)).toBe(1);
  });

  it('提前布局：付得起时当场记 robEarly，月面自主度马上是 1；到期照样记 robAdopted，但不再记“成熟了”的日志', () => {
    const s = atRob();
    const robDay = s.day - 1;
    const cash = totalCash(s);
    answer(s, 'early');
    expect(cash - totalCash(s)).toBeGreaterThan(0);
    expect(cash - totalCash(s)).toBeLessThanOrEqual(WM_ROB_EARLY_COST_USD + 1);
    expect(s.events.announced).toContain('robEarly');
    expect(lunarAutonomy(s)).toBe(1);
    const d = daysUntilAdopted(s, robDay);
    expect(d).toBeLessThanOrEqual(ROB_EARLY_LEAD_DAYS + WORLD_STEP_DAYS);
    expect(lunarAutonomy(s)).toBe(1);
    expect(adoptedLogs(s)).toBe(0);
  });

  it('提前布局但一分钱都付不出：不记 robEarly，照样要等', () => {
    const s = atRob();
    for (const k of Object.keys(s.finance.pools) as (keyof typeof s.finance.pools)[]) s.finance.pools[k] = 0;
    answer(s, 'early');
    expect(s.events.announced).not.toContain('robEarly');
    expect(lunarAutonomy(s)).toBe(teleop(s));
  });
});
