import { describe, expect, it } from 'vitest';
import { mulberry32, sampleParams, MEDIAN, MEDIAN_V14, MEDIAN_V16, run } from '../prototype/world_v1.mjs';

describe('prototype world_v1 smoke test', () => {
  it('reproduces the reference world-line milestones', () => {
    // v1.6：参考线 MEDIAN_V16（范式轴取约定：没有泊松到达，起点追赶取中位 R = 0.7、T_init = 1.0；c ≈ 0.708）：AR 2033.17、ASI 2041.08
    const v16 = run(sampleParams(mulberry32(1), MEDIAN_V16)) as { ms: Record<string, number> };
    expect(Math.abs(v16.ms.AR - 2033.17)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(v16.ms.ASI - 2041.08)).toBeLessThanOrEqual(0.05);
    // v1.5 旧式开关（--model v1.5，不开范式轴）：参考线 v = 1.2（G_AR ≈ 4.13）、θ = 0.07（认知四类部署走 Bass 形）：AR 2031.19、ASI 2036.60
    const { ms } = run(sampleParams(mulberry32(1), MEDIAN, 'share', 'v1.5')) as { ms: Record<string, number> };
    expect(Math.abs(ms.AR - 2031.19)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(ms.ASI - 2036.60)).toBeLessThanOrEqual(0.05);
    // v1.4 旧式开关（--model v1.4：v = 0.95，θ = 1，G_AR ≈ 5.22）
    const v14 = run(sampleParams(mulberry32(1), MEDIAN_V14, 'share', 'v1.4')) as { ms: Record<string, number> };
    expect(Math.abs(v14.ms.AR - 2033.0)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(v14.ms.ASI - 2037.5)).toBeLessThanOrEqual(0.05);
    // 旧式门槛（v1.3.1，--ar-threshold horizon）：先验 v1.3 的参考线 σ_R = 0.8（研究投入是 CES）；v1.5 起参考线取 MEDIAN_V14（θ = 1）
    const old = run(sampleParams(mulberry32(1), MEDIAN_V14, 'horizon')) as { ms: Record<string, number> };
    expect(Math.abs(old.ms.AR - 2029.96)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(old.ms.ASI - 2033.71)).toBeLessThanOrEqual(0.05);
    // σ_R = 1 就是 v1.2 的参考线（柯布-道格拉斯）
    const v12 = run(sampleParams(mulberry32(1), { ...MEDIAN_V14, sigR: 1 }, 'horizon')).ms as Record<string, number>;
    expect(Math.abs(v12.AR - 2029.87)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(v12.ASI - 2032.81)).toBeLessThanOrEqual(0.05);
  });
});
