// M5 验收①“四个结局都能用指定种子复现”（设计 14.1；包 I5b）：四个策略变体（src/sim/policyVariants.ts）在参考线上各用自己的指定种子
// （tools/endings.VARIANT_SEEDS：配角 17，其余 1）跑一局到结局（tools/endings.runVariant：整局在 withVariant 里、每天检查不变量），
// 断言结局种类和日子；同一种子跑两遍 JSON 逐字相同。
// 日子是 I5b 合入时的实测值（事件排期、默认策略或常数改了会变，那时照 npm run endings 的输出更新，并在提交说明里写为什么变）。
// 用时：四个变体一遍约 6 秒（失控与配角停在阶段二，戴森、共生跑完阶段六），超时给 60 秒。
import { describe, expect, it } from 'vitest';
import { SIDEKICK_QUARTERS, SYMBIOSIS_UNSUP_SHARE_MAX } from '../src/data/balance';
import { POLICY_VARIANTS, VARIANT_IDS, type VariantId } from '../src/sim/policyVariants';
import { policyKnobs } from '../src/sim/policy';
import { VARIANT_SEEDS, runVariant, symbiosisSlowdown, type EndingRun } from '../tools/endings';

/**
 * 指定种子：都在参考线上，每个变体一个（M5 验收只要求每个结局能用一个指定种子复现）。戴森、共生、失控用种子 1。
 * 配角用种子 17：世界模型 v1.4 后参考线种子 1 走不到（卖不掉的算力自动转训练，世界算力爆发晚了），用户 2026-12-08 定换种子 17；
 * 训练设 0 时多余算力是否闲置留作 M6 设计问题。种子表在 tools/endings.ts（npm run endings 不给 --seed 时也用它）。
 */
const SEEDS: Readonly<Record<VariantId, number>> = VARIANT_SEEDS;
/** 各变体的结局日（游戏日）与阶段（I5b 实测）。 */
const EXPECTED: Record<VariantId, { day: number; phase: number }> = {
  // 世界模型 v1.4 平衡包（SERVE_DEMAND_HEADROOM_START 1.5 → 2.25，POLICY_BRAIN_GROW_SHARE 0.5 → 0.48）后：戴森 18090 → 18452、
  // 共生 24262 → 24241（阶段六的复制份额变了，轮数与每轮用时跟着变）；失控不变。
  // 世界模型 v1.5（v 中位 0.95 → 1.2、认知四类按 Bass 部署，参考线 θ = 0.07；研发自动化公开 2033.02 → 2031.21）后照 npm run endings
  // 更新：戴森 18452 → 18186、共生 24241 → 24409（认知部署前慢后快，阶段四至六的复制份额与轮数跟着变）；失控 3397 → 2824
  // （公开早 1.8 年，失控早 1.6 年；距公开 3.31 → 3.55 年，仍在 2.5–3.6 窗口内）；配角种子 17 从 3366 变成 5459（2036.25 → 2042.00）。
  // v1.5 平衡（MODEL_RELEASE_INTERVAL_DAYS 120 → 130，阶段三决策间隔）后照 npm run endings 更新：戴森 18186 → 18284、共生 24409 → 24262、
  // 失控 2824 → 2803（距公开 3.55 → 3.49 年）、配角 5459 → 5641（2042.00 → 2042.50）；共生比戴森 +21.2% → +20.0%。
  dyson: { day: 18284, phase: 6 },   // DEN 合入后（阶段四起董事会、发布决策、风暴限频）从 17873 变成 17942；世界模型 v1.4（参考线 AR 2030.0 → 2033.0）后 18090
  symbiosis: { day: 24262, phase: 6 },
  runaway: { day: 2803, phase: 2 },   // 世界模型 v1.4 后从 2204 变成 3397（研发自动化晚三年公开，失控跟着晚）；v1.5 后 2824；v1.5 平衡后 2803
  // 种子 1 时：M5 OPX（合并后 Terafab 按两笔合计付到的比例出货）后从 5186 变成 5277（晚一个季度）。
  // 世界模型 v1.4 后种子 1 走不到配角（最长连续落后 14 个季度），用户 2026-12-08 定换种子 17：实测第 3366 天（2036.25），阶段二。
  sidekick: { day: 5641, phase: 2 },
};
/**
 * 失控年份相对研发自动化公开（tools/endings 的 arPublicYear：游戏记下 'ms:AR' 公开时的世界层周数）的窗口，年。
 * 来历：原来是绝对年份 2032.5–2033.6（设计补充 B 3.8 的离线定标：阶段二，多数 2032.5–2033.6），是按参考线研发自动化 2029.98 公开
 * 定的；世界模型 v1.4 后参考线研发自动化 2033.02 公开、失控 2036.33，绝对窗口不再适用。用户 2026-12-08 定改成相对公开的窗口：
 * 公开后 2.5–3.6 年（= 原窗口减 2029.98 再取整到 0.1 年，宽度同为 1.1 年，不是放宽）。v1.3.1 时为 3.07 年，v1.4 为 3.31 年。
 */
const RUNAWAY_AFTER_AR_PUBLIC_YEARS = { min: 2.5, max: 3.6 };

describe('M5 I5b：四个策略变体走到各自的结局（参考线指定种子：配角 17，其余 1）', () => {
  it('每个变体：结局种类 = 目标、结局日与阶段 = 实测值；结局条件的读数说得通；跑完旋钮还原', { timeout: 60_000 }, () => {
    const before = policyKnobs();
    const runs: Partial<Record<VariantId, EndingRun>> = {};
    for (const id of VARIANT_IDS) {
      const r = runVariant(id, SEEDS[id], 'reference');
      runs[id] = r;
      expect(r.reached, id).toBe(true);
      expect(r.ending?.kind, id).toBe(POLICY_VARIANTS[id].target);
      expect([r.ending?.day, r.ending?.phase], id).toEqual([EXPECTED[id].day, EXPECTED[id].phase]);
      expect(r.stoppedBy, id).toBe('ended');
    }
    const dys = runs.dyson!, sym = runs.symbiosis!, run = runs.runaway!, side = runs.sidekick!;
    // 戴森：默认策略不研究 neuralinkL4（设计 14.1），所以不会顺手走成共生
    expect(dys.neuralinkLevel).toBeLessThan(4);
    // 共生：Neuralink 4 级，最差 52 周看不住占比在共生线以内
    expect(sym.neuralinkLevel).toBe(4);
    expect(sym.worstYearShare).toBeLessThanOrEqual(SYMBIOSIS_UNSUP_SHARE_MAX);
    // 失控：结局那天就是失控日；失控在研发自动化公开后 2.5–3.6 年（见 RUNAWAY_AFTER_AR_PUBLIC_YEARS），阶段二
    expect(run.lostControlDay).toBe(run.ending!.day);
    expect(run.arPublicYear).not.toBeNull();
    const afterAr = run.ending!.year - run.arPublicYear!;
    expect(afterAr).toBeGreaterThan(RUNAWAY_AFTER_AR_PUBLIC_YEARS.min);
    expect(afterAr).toBeLessThan(RUNAWAY_AFTER_AR_PUBLIC_YEARS.max);
    // 配角：连续落后到 SIDEKICK_QUARTERS 个季度
    expect(side.maxSidekickStreakQ).toBe(SIDEKICK_QUARTERS);
    expect(side.lostControlDay).toBeNull();
    // QB-10：共生比戴森慢 10–25%（开局到结局的总分钟）
    const d = symbiosisSlowdown(sym, dys)!;
    expect(d.total).toBeGreaterThan(0.1);
    expect(d.total).toBeLessThan(0.25);
    // withVariant 跑完把旋钮还原
    expect(policyKnobs()).toEqual(before);
  });

  it('同一种子跑两遍：逐变体的 JSON 逐字相同', { timeout: 60_000 }, () => {
    const a = JSON.stringify(VARIANT_IDS.map((id) => runVariant(id, SEEDS[id], 'reference')));
    const b = JSON.stringify(VARIANT_IDS.map((id) => runVariant(id, SEEDS[id], 'reference')));
    expect(b).toBe(a);
  });
});
