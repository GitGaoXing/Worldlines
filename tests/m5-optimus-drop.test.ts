// M5 OPX：Optimus 年产一天跌掉一半以上（不变量 R-23）。抽样线“配角”变体种子 7 第 2976 天、种子 8 第 3067 天的两个情形，构造状态复现，
// 不跑整局（整局由 `npx tsx tools/endings.ts --line sampled --seed 7|8 --variants sidekick` 验收）。
// - 种子 7：合并后 Terafab 两笔出资花的是同一个池子、同一份额度，修前各拿整份余额算比例：余额不够全部成本时钱花了、芯片没到
//   （外购暂停那天芯片额度 9,166 万美元只换来 63.5 万 W）。
// - 种子 8：芯片按额度只够买一部分，默认策略把地面份额从 25% 调到 10%，地面当天的到货少六成，Optimus 没有任何缓冲，当天跟着砍。
//   修法：芯片断档的缓冲（OPTIMUS_CHIP_SHORTFALL_KEEP），差的芯片向在轨的预留借，一天最多降到前一天的 0.9。
import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_YEAR, OPTIMUS_CHIP_SHORTFALL_KEEP, OPTIMUS_CHIP_W_PER_UNIT, OPTIMUS_MAX_DAILY_DROP_KEEP, TERAFAB_RAMP_DAYS,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import { applyAction } from '../src/sim/actions';
import { availableChipsW, borrowableChipsW, stepChips } from '../src/sim/chips';
import { mergePools } from '../src/sim/economy';
import { checkOptimusInvariants, stepOptimus } from '../src/sim/optimus';
import { createInitialState, type GameState } from '../src/sim/state';

const rel = (a: number, b: number): number => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);
/** 开局年产（起点成本里已含），台/年：阶段二起只有超出它的部分收单位成本和芯片。 */
const BASE = START.tesla.optimusProduction.value;

function started(seed: number): GameState {
  const s = createInitialState(seed, { worldLine: 'sampled' });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  s.phase.current = 2;
  s.phase.enteredDay[2] = s.day;
  s.tech.effects.optimusRecallRate = 0; // 只看芯片：不出召回
  return s;
}

// ============================================================================
// 种子 7：合并后 Terafab 的出资
// ============================================================================

describe('M5 OPX 种子 7：合并后 Terafab 按两笔合计付到的比例出货', () => {
  /** 种子 7 第 2976 天的缩小版：合并后，外购订单 0，Terafab 满良率、按成本价 10.64 美元/W，当天芯片额度只够全部成本的约一半。 */
  function setup(roomUsd: number): { s: GameState; outW: number; unit: number } {
    const s = started(7);
    mergePools(s);
    s.finance.pools.group = 1e13;
    s.finance.budget.shared = 0;
    s.finance.budget.bucket.chips = roomUsd;
    const c = s.chips;
    c.orderWPerYear = 0;
    c.inventoryW = 0; c.reserved.ground = 0; c.reserved.orbital = 0; c.grade.standard = 0; c.grade.space = 0;
    const tf = c.terafab;
    tf.built = true;
    tf.onlineDay = s.day - TERAFAB_RAMP_DAYS;
    tf.capacityWPerYear = 6.03e9;
    tf.unitCostUsdPerW = c.priceUsdPerW / 2;
    return { s, outW: tf.capacityWPerYear / DAYS_PER_YEAR, unit: tf.unitCostUsdPerW };
  }

  it('额度不够全部成本：额度全部花掉，芯片 = 额度 ÷ 单位成本（修前只到约 4%）；需求读数记全部成本', () => {
    const room = 9.1664e7;
    const { s, outW, unit } = setup(room);
    expect(outW * unit).toBeGreaterThan(room);       // 全部成本超过额度
    expect(outW * unit / 2).toBeLessThan(room);      // 但每一笔单看都够：修前的两笔比例都是 1，Tesla 那笔先花掉一半多
    stepChips(s);
    const c = s.chips;
    expect(rel(c.deliveredTodayW, room / unit)).toBeLessThan(1e-9);
    expect(c.deliveredTodayW).toBeGreaterThan(8e6);   // 修前 63.5 万 W 量级
    expect(rel(s.finance.budget.fundedToday.chips, room)).toBeLessThan(1e-12);
    expect(rel(s.finance.budget.requestedToday.chips, outW * unit)).toBeLessThan(1e-12);
  });

  it('额度只够全部成本的三成（每一笔单看都不够）：照样按付到的比例出货，不再一瓦不到', () => {
    const { s, outW, unit } = setup(0);
    const room = 0.3 * outW * unit;
    s.finance.budget.bucket.chips = room;
    stepChips(s);
    expect(rel(s.chips.deliveredTodayW, 0.3 * outW)).toBeLessThan(1e-9);
  });

  it('额度够全部成本：全额出货，花的正好是全部成本（与修前同一条路）', () => {
    const { s, outW, unit } = setup(1e12);
    stepChips(s);
    expect(s.chips.deliveredTodayW).toBe(outW);
    expect(rel(s.finance.budget.fundedToday.chips, outW * unit)).toBeLessThan(1e-12);
  });
});

// ============================================================================
// 种子 8：地面份额一次从 25% 调到 10%
// ============================================================================

describe('M5 OPX 种子 8：芯片断档的缓冲，Optimus 年产一天最多降到前一天的 OPTIMUS_CHIP_SHORTFALL_KEEP', () => {
  const GROSS = 7.9e5;                // 各产线能出的年产（没设目标：维持现产量）
  const PREV = 7.757e5;               // 前一天的实际年产（已经被芯片卡住一点）
  const DELIVERED = 4.157e6;          // 每天到货（芯片额度只够这么多），W
  const NEED = ((GROSS - BASE) / DAYS_PER_YEAR) * OPTIMUS_CHIP_W_PER_UNIT; // 满产一天要的芯片，W

  function setup(groundShare: number): GameState {
    const s = started(8);
    s.finance.pools.tesla = 1e13;
    s.optimus.lines[0].perYear = GROSS;
    s.optimus.perYear = PREV;
    const c = s.chips;
    c.split = { ground: groundShare, orbital: 1 - groundShare };
    arrive(s);
    return s;
  }

  /** 当天到货按份额记进两边的预留（库存只剩当天到货：种子 8 那几天库存天天领空）。 */
  function arrive(s: GameState): void {
    const c = s.chips;
    c.reserved.ground = DELIVERED * c.split.ground;
    c.reserved.orbital = DELIVERED * c.split.orbital;
    c.inventoryW = DELIVERED;
    c.grade.standard = DELIVERED;
    c.grade.space = 0;
  }

  it('修前的情形：地面只到 10%（够满产的四成），没有缓冲时会从 77.6 万跌到 32 万台/年（R-23 报错）', () => {
    const s = setup(0.1);
    const frac = availableChipsW(s.chips, 'ground') / NEED;
    expect(frac).toBeLessThan(0.45);
    expect((BASE + (GROSS - BASE) * frac) / PREV).toBeLessThan(OPTIMUS_MAX_DAILY_DROP_KEEP);
    expect(borrowableChipsW(s.chips, 'ground')).toBeGreaterThan(NEED); // 在轨的预留借得到
  });

  it('当天降到前一天 × 0.9；借的是在轨的预留，芯片守恒（库存减少 = 领走 = 造出的超额台数 × 500 W），钱按实际造的台数付', () => {
    const s = setup(0.1);
    const c = s.chips;
    const inv0 = c.inventoryW, inst0 = c.cumInstalledW, orb0 = c.reserved.orbital, cash0 = s.finance.pools.tesla, cost0 = s.optimus.unitCostUsd;
    stepOptimus(s);
    const o = s.optimus;
    expect(rel(o.perYear, PREV * OPTIMUS_CHIP_SHORTFALL_KEEP)).toBeLessThan(1e-12);
    expect(o.perYear / PREV).toBeGreaterThan(OPTIMUS_MAX_DAILY_DROP_KEEP);
    const usedW = ((o.perYear - BASE) / DAYS_PER_YEAR) * OPTIMUS_CHIP_W_PER_UNIT;
    expect(rel(inv0 - c.inventoryW, usedW)).toBeLessThan(1e-12);
    expect(rel(c.cumInstalledW - inst0, usedW)).toBeLessThan(1e-12);
    expect(c.reserved.ground).toBe(0);
    expect(rel(orb0 - c.reserved.orbital, usedW - DELIVERED * 0.1)).toBeLessThan(1e-9);
    expect(rel(cash0 - s.finance.pools.tesla, ((o.perYear - BASE) / DAYS_PER_YEAR) * cost0)).toBeLessThan(1e-9);
    expect(checkOptimusInvariants(s)).toBeNull();
  });

  it('之后每天到货照旧 10%：年产按天 ×0.9 往下走、不再一天砍一截，约 9 天落到地面份额供得起的水平，之后不再借', () => {
    const s = setup(0.1);
    const level = BASE + (GROSS - BASE) * (DELIVERED * 0.1) / NEED; // 地面份额供得起的年产
    let prev = PREV, days = -1;
    for (let d = 0; d < 30; d++) {
      if (d > 0) arrive(s);
      const orb0 = s.chips.reserved.orbital;
      stepOptimus(s);
      const y = s.optimus.perYear;
      expect(y / prev).toBeGreaterThanOrEqual(OPTIMUS_CHIP_SHORTFALL_KEEP * (1 - 1e-12));
      expect(y).toBeGreaterThanOrEqual(level * (1 - 1e-12));
      if (days < 0 && rel(y, level) < 1e-9) days = d + 1;
      if (days > 0 && d + 1 > days) expect(s.chips.reserved.orbital).toBe(orb0); // 落到底以后一瓦不借
      prev = y;
      s.day++;
    }
    expect(days).toBeGreaterThan(5);
    expect(days).toBeLessThanOrEqual(12);
  });

  it('跌得不到一成时一瓦不借（与修前同一条路）；在轨的预留也空了时照旧只造得起的那部分', () => {
    // 地面芯片够满产的 95%：前一天满产，今天跌 5%，不借
    let s = setup(0.1);
    s.optimus.perYear = GROSS;
    s.chips.reserved.ground = NEED * 0.95;
    s.chips.inventoryW = s.chips.reserved.ground + s.chips.reserved.orbital;
    s.chips.grade.standard = s.chips.inventoryW;
    const orb0 = s.chips.reserved.orbital;
    stepOptimus(s);
    expect(rel(s.optimus.perYear, BASE + (GROSS - BASE) * 0.95)).toBeLessThan(1e-12);
    expect(s.chips.reserved.orbital).toBe(orb0);
    // 在轨的预留是 0、公共库存也没有：只造得起的那部分（缓冲只能用库存里真有的芯片）
    s = setup(1);
    s.chips.reserved.ground = NEED * 0.3;
    s.chips.reserved.orbital = 0;
    s.chips.inventoryW = NEED * 0.3;
    s.chips.grade.standard = NEED * 0.3;
    expect(borrowableChipsW(s.chips, 'ground')).toBe(0);
    stepOptimus(s);
    expect(rel(s.optimus.perYear, BASE + (GROSS - BASE) * 0.3)).toBeLessThan(1e-12);
  });

  it('OPTIMUS_CHIP_SHORTFALL_KEEP 高于不变量门槛 OPTIMUS_MAX_DAILY_DROP_KEEP、低于 1', () => {
    expect(OPTIMUS_CHIP_SHORTFALL_KEEP).toBeGreaterThan(OPTIMUS_MAX_DAILY_DROP_KEEP);
    expect(OPTIMUS_CHIP_SHORTFALL_KEEP).toBeLessThan(1);
  });
});
