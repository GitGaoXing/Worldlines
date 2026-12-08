import { describe, expect, it } from 'vitest';
import { mulberry32, sampleParams, MEDIAN, run } from '../prototype/world_v1.mjs';

describe('prototype world_v1 smoke test', () => {
  it('reproduces the reference world-line milestones', () => {
    // v1.4：AR 门槛按研究自动化斜率 v（参考线 v = 0.95，G_AR ≈ 5.22）
    const { ms } = run(sampleParams(mulberry32(1), MEDIAN)) as { ms: Record<string, number> };
    expect(Math.abs(ms.AR - 2033.0)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(ms.ASI - 2037.5)).toBeLessThanOrEqual(0.05);
    // 旧式门槛（v1.3.1，--ar-threshold horizon）：先验 v1.3 的参考线 σ_R = 0.8（研究投入是 CES）
    const old = run(sampleParams(mulberry32(1), MEDIAN, 'horizon')) as { ms: Record<string, number> };
    expect(Math.abs(old.ms.AR - 2029.96)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(old.ms.ASI - 2033.71)).toBeLessThanOrEqual(0.05);
    // σ_R = 1 就是 v1.2 的参考线（柯布-道格拉斯）
    const v12 = run(sampleParams(mulberry32(1), { ...MEDIAN, sigR: 1 }, 'horizon')).ms as Record<string, number>;
    expect(Math.abs(v12.AR - 2029.87)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(v12.ASI - 2032.81)).toBeLessThanOrEqual(0.05);
  });
});
