// M5 验收①“四个结局都能用指定种子复现”（设计 14.1；包 I5b）：四个策略变体（src/sim/policyVariants.ts）在参考线种子 1 上各跑一局到结局
// （tools/endings.runVariant：整局在 withVariant 里、每天检查不变量），断言结局种类和日子；同一种子跑两遍 JSON 逐字相同。
// 日子是 I5b 合入时的实测值（事件排期、默认策略或常数改了会变，那时照 npm run endings 的输出更新，并在提交说明里写为什么变）。
// 用时：四个变体一遍约 6 秒（失控与配角停在阶段二，戴森、共生跑完阶段六），超时给 60 秒。
import { describe, expect, it } from 'vitest';
import { SIDEKICK_QUARTERS, SYMBIOSIS_UNSUP_SHARE_MAX } from '../src/data/balance';
import { POLICY_VARIANTS, VARIANT_IDS, type VariantId } from '../src/sim/policyVariants';
import { policyKnobs } from '../src/sim/policy';
import { runVariant, symbiosisSlowdown, type EndingRun } from '../tools/endings';

/** 指定种子：都在参考线种子 1 上（四个结局在参考线上都走得到，不用抽样种子）。 */
const SEED = 1;
/** 各变体的结局日（游戏日）与阶段（I5b 实测）。 */
const EXPECTED: Record<VariantId, { day: number; phase: number }> = {
  dyson: { day: 17942, phase: 6 },   // DEN 合入后（阶段四起董事会、发布决策、风暴限频）从 17873 变成 17942
  symbiosis: { day: 24262, phase: 6 },
  runaway: { day: 2204, phase: 2 },
  sidekick: { day: 5277, phase: 2 },  // M5 OPX（合并后 Terafab 按两笔合计付到的比例出货）后从 5186 变成 5277（晚一个季度）
};

describe('M5 I5b：四个策略变体走到各自的结局（参考线种子 1）', () => {
  it('每个变体：结局种类 = 目标、结局日与阶段 = 实测值；结局条件的读数说得通；跑完旋钮还原', { timeout: 60_000 }, () => {
    const before = policyKnobs();
    const runs: Partial<Record<VariantId, EndingRun>> = {};
    for (const id of VARIANT_IDS) {
      const r = runVariant(id, SEED, 'reference');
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
    // 失控：结局那天就是失控日（设计补充 B 3.8 的离线定标：阶段二，多数 2032.5–2033.6）
    expect(run.lostControlDay).toBe(run.ending!.day);
    expect(run.ending!.year).toBeGreaterThan(2032.5);
    expect(run.ending!.year).toBeLessThan(2033.6);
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
    const a = JSON.stringify(VARIANT_IDS.map((id) => runVariant(id, SEED, 'reference')));
    const b = JSON.stringify(VARIANT_IDS.map((id) => runVariant(id, SEED, 'reference')));
    expect(b).toBe(a);
  });
});
