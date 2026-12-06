import { describe, expect, it } from 'vitest';
import { mulberry32, sampleParams, MEDIAN, run } from '../prototype/world_v1.mjs';

describe('prototype world_v1 smoke test', () => {
  it('reproduces the reference world-line milestones', () => {
    const { ms } = run(sampleParams(mulberry32(1), MEDIAN)) as { ms: Record<string, number> };
    expect(Math.abs(ms.AR - 2029.87)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(ms.ASI - 2032.81)).toBeLessThanOrEqual(0.05);
  });
});
