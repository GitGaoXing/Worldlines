// 节奏回归（PLAN「校准、平衡与测试」）：参考世界线上，默认策略作为自动玩家，阶段一、阶段二用时落在目标内。
// 改了 balance.ts 的游戏性常数或默认策略之后，这里偏离就失败。跑法与 `npm run simulate -- 20 1 --line reference` 相同；
// 阶段二只抽查几个种子（控制测试时长），20 个种子的全量闸门是 `npm run simulate -- 20 1 --check`。
import { describe, expect, it } from 'vitest';
import { PACING_TARGET_MINUTES, PACING_TOLERANCE, DECISION_DENSITY_MINUTES } from '../src/data/balance';
import { bottleneckOrder, runPhase1, runPhases, type Phase1Run, type PhasesRun } from '../tools/simulate';

/** 规范种子（参考世界线）。 */
const CANONICAL_SEED = 1;
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const [T_LO, T_HI] = PACING_TARGET_MINUTES[0];
const BAND_LO = T_LO * (1 - PACING_TOLERANCE), BAND_HI = T_HI * (1 + PACING_TOLERANCE);

const runs: Phase1Run[] = SEEDS.map((seed) => runPhase1(seed, { line: 'reference', maxYears: 10, lean: true }));
const canonical = runs.find((r) => r.seed === CANONICAL_SEED)!;

describe('阶段一节奏（参考世界线）', () => {
  it(`规范种子 ${CANONICAL_SEED} 的阶段一用时落在 ${T_LO}–${T_HI} 分钟`, () => {
    expect(canonical.reached).toBe(true);
    expect(canonical.minutes!).toBeGreaterThanOrEqual(T_LO);
    expect(canonical.minutes!).toBeLessThanOrEqual(T_HI);
  });
  it('20 个种子里至少八成落在目标的 ±25% 以内', () => {
    const ok = runs.filter((r) => r.minutes !== null && r.minutes >= BAND_LO && r.minutes <= BAND_HI).length;
    expect(ok / runs.length).toBeGreaterThanOrEqual(0.8);
  });
  it('决策密度：平均每 1–2 分钟一个', () => {
    const per = runs.map((r) => r.minutesPerDecision!);
    const mean = per.reduce((a, b) => a + b, 0) / per.length;
    expect(mean).toBeGreaterThanOrEqual(DECISION_DENSITY_MINUTES[0]);
    expect(mean).toBeLessThanOrEqual(DECISION_DENSITY_MINUTES[1]);
  });
  it('瓶颈（真实读数）：每个种子的阶段一里至少出现三种类型；资金真的有吃紧的日子', () => {
    for (const r of runs) expect(bottleneckOrder(r).length, `种子 ${r.seed}`).toBeGreaterThanOrEqual(3);
    // 资金读数说真话以后，“先资金、后电力”在现在的方程下不成立：电力（燃气轮机额度）先卡，资金在扩建高峰时才吃紧。
    // 这里记下自然顺序，顺序变了就提醒（见 PROGRESS / 交接报告）。
    const powerFirst = runs.filter((r) => {
      const p = r.bottleneckFirstDay.power, c = r.bottleneckFirstDay.cash;
      return p !== null && (c === null || p < c);
    }).length;
    expect(powerFirst / runs.length).toBeGreaterThanOrEqual(0.8);
    expect(runs.reduce((a, r) => a + r.cashOverDays, 0)).toBeGreaterThan(0);
  });
  it('单个种子的整段阶段一模拟远小于 1 秒', () => {
    const t0 = performance.now();
    runPhase1(CANONICAL_SEED, { line: 'reference', lean: true });
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

// M4-I：阶段二。抽查规范种子、前几个种子和参考线上最慢的种子 11（Terafab 一期拖期抽得重，约 83 分钟，离 ±25% 的上沿最近）。
const P2_SEEDS = [1, 2, 3, 4, 5, 11];
const [T2_LO, T2_HI] = PACING_TARGET_MINUTES[1];
const P2_BAND_LO = T2_LO * (1 - PACING_TOLERANCE), P2_BAND_HI = T2_HI * (1 + PACING_TOLERANCE);
const p2Runs: PhasesRun[] = P2_SEEDS.map((seed) => runPhases(seed, { line: 'reference', toPhase: 3, maxYears: 25, lean: true }));
const phase2Of = (r: PhasesRun) => r.phases.find((p) => p.phase === 2)!;

describe('阶段二节奏（参考世界线，抽查几个种子）', () => {
  it(`抽查的种子都走完阶段二，用时落在目标 ${T2_LO}–${T2_HI} 分钟的 ±25% 以内；规范种子 ${CANONICAL_SEED} 落在目标内`, () => {
    for (const r of p2Runs) {
      expect([r.reachedPhase, r.stoppedBy], `种子 ${r.seed}`).toEqual([3, 'phase']);
      const m = phase2Of(r).minutes!;
      expect(m, `种子 ${r.seed}`).toBeGreaterThanOrEqual(P2_BAND_LO);
      expect(m, `种子 ${r.seed}`).toBeLessThanOrEqual(P2_BAND_HI);
    }
    const c = phase2Of(p2Runs.find((r) => r.seed === CANONICAL_SEED)!).minutes!;
    expect(c).toBeGreaterThanOrEqual(T2_LO);
    expect(c).toBeLessThanOrEqual(T2_HI);
  });
  // PLAN 阶段二：“主瓶颈是发射频率和芯片”；钱在扩建高峰吃紧（参考线 20 个种子里 19 个是 发射 → 资金 → …… → 芯片，另一个人手插在资金前）。
  // 人手（Optimus）不算这条轮换：种子 1、3 在阶段二有 16–36% 的日子卡人手，v1.2 先验下种子 2 的人手第一次出现落到芯片之后（第 2668 天）。
  // 一部分是 R-23（Optimus 单位成本走项目线、被项目抢钱）造成的；G3 修法 A 之后六个抽查种子的人手占时 0–12%（种子 1、2、3、4、5、11：
  // 10、0、12、2、12、0%）。G1 合入后升到 18、2、15、3、12、0%（G1 退回修——Terafab 按需减产、芯片预留另设上限——之后是
  // 18、2、10、3、12、0%），原因不是 R-23（两局都没有缺钱少造的日子）：芯片不再按配额下限订、
  // 训练份额降下来，省下的钱开了更多在建项目（种子 1 2032–2034 年人手需求高 20–50%）；Grok 训练少、能力低，Optimus 的劳动折算随能力
  // 走（种子 3 2034 年供给 197 → 149 万人年/年）。R-23 由 m4-optimus 的“年产不跌”（默认策略下每天查防跌不变量）直接守着，
  // 这里只管人手不主导阶段二：占时 ≤ 25%。
  // 先验 v1.3（研究投入改 CES）与 D5a 之后种子 3 升到 26.0%（阶段二头一年 Grok 的 G 落后参考门槛，能力系数 0.6，几乎整年卡人手）；
  // M5 PCF 把 LABOUR_HUMAN_PERSON_YEARS_PER_YEAR 从 15 万调到 18 万人年/年，抽查的六个种子（1、2、3、4、5、11）为 18、5、20、6、13、0%。
  // M5 I5c 修根子（policy.ts【M5-I5c】：阶段二训练份额让 G 不低于参考门槛、人手卡着时 Terafab 模块不加急、模块按人手缩规模），
  // 人类基数退回 15 万：六个种子为 8.1、1.5、5.8、0.6、2.5、0.0%；20 个参考种子全量（≤ 25%）由 tests/m5-i5c-policy.test.ts 守。
  it('瓶颈轮换（不计人手）：每个种子都是发射先卡、芯片最后到，中间资金卡过', () => {
    for (const r of p2Runs) {
      const order = bottleneckOrder(phase2Of(r)).filter((k) => k !== 'labour');
      expect(order[0], `种子 ${r.seed}：${order.join('→')}`).toBe('launch');
      expect(order[order.length - 1], `种子 ${r.seed}：${order.join('→')}`).toBe('chips');
      expect(order, `种子 ${r.seed}`).toContain('cash');
    }
  });
  it('人手不主导阶段二：卡人手的日子不超过 25%', () => {
    for (const r of p2Runs) {
      const ph = phase2Of(r);
      const days = Object.values(ph.bottleneckDays).reduce((x, y) => x + y, 0);
      expect(ph.bottleneckDays.labour / days, `种子 ${r.seed}`).toBeLessThanOrEqual(0.25);
    }
  });
  it('决策密度：平均每 1–2 分钟一个', () => {
    const per = p2Runs.map((r) => phase2Of(r).minutesPerDecision!);
    const mean = per.reduce((a, b) => a + b, 0) / per.length;
    expect(mean).toBeGreaterThanOrEqual(DECISION_DENSITY_MINUTES[0]);
    expect(mean).toBeLessThanOrEqual(DECISION_DENSITY_MINUTES[1]);
  });
});

// M4-I-b：阶段三。抽查规范种子、种子 2 和参考线上最慢的两个（13、16：月面基地拖期抽得重，约 44–45 分钟，离目标上沿最近）。
// 阶段三的决策密度还不在这里断言：M4 修复 G2（R-36）把董事会改按现实分钟排（阶段三每 182 天一次）以后，
// 参考线 20 个种子平均每 0.95 分钟一个（0.87–1.08；改前约 0.73），抽样线 0.95（0.82–1.09），仍略低于 1–2 分钟的下沿。
// 剩下的大头是模型发布：它仍按游戏日排（120 天 ± 25%，阶段三约每 2 分钟一次），调度方定为不改，
// “发布决策”与“模型更新”拆开留给 M5；拆完再在这里补阶段三的密度断言。
const P3_SEEDS = [1, 2, 13, 16];
const [T3_LO, T3_HI] = PACING_TARGET_MINUTES[2];
const P3_BAND_LO = T3_LO * (1 - PACING_TOLERANCE), P3_BAND_HI = T3_HI * (1 + PACING_TOLERANCE);
const p3Runs: PhasesRun[] = P3_SEEDS.map((seed) => runPhases(seed, { line: 'reference', toPhase: 4, maxYears: 30, lean: true }));
const phase3Of = (r: PhasesRun) => r.phases.find((p) => p.phase === 3)!;

describe('阶段三节奏（参考世界线，抽查几个种子）', () => {
  it(`抽查的种子都走完阶段三，用时落在目标 ${T3_LO}–${T3_HI} 分钟的 ±25% 以内；规范种子 ${CANONICAL_SEED} 落在目标内`, () => {
    for (const r of p3Runs) {
      expect([r.reachedPhase, r.stoppedBy], `种子 ${r.seed}`).toEqual([4, 'phase']);
      const m = phase3Of(r).minutes!;
      expect(m, `种子 ${r.seed}`).toBeGreaterThanOrEqual(P3_BAND_LO);
      expect(m, `种子 ${r.seed}`).toBeLessThanOrEqual(P3_BAND_HI);
    }
    const c = phase3Of(p3Runs.find((r) => r.seed === CANONICAL_SEED)!).minutes!;
    expect(c).toBeGreaterThanOrEqual(T3_LO);
    expect(c).toBeLessThanOrEqual(T3_HI);
  });
  // R-19：月球质量过半先到，10 TW 太空功率才是真正的约束；没有资源在卡的日子里门槛等的是月面产线的自复制（物料），不是人手
  it('门槛：月球质量过半先于太空功率；卡住诊断以月面产线自复制为主，人手很少卡', () => {
    for (const r of p3Runs) {
      const ph = phase3Of(r);
      expect(ph.thresholdDay.moonShare!, `种子 ${r.seed}`).toBeLessThan(ph.thresholdDay.spaceW!);
      const waits = Object.entries(ph.waitDays).sort((a, b) => b[1] - a[1]);
      expect(waits[0]?.[0], `种子 ${r.seed}`).toBe('lunarGrowth');
      const days = Object.values(ph.bottleneckDays).reduce((a, b) => a + b, 0);
      expect(ph.bottleneckDays.labour / days, `种子 ${r.seed}`).toBeLessThan(0.1);
    }
  });
});
