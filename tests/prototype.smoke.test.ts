import { describe, expect, it } from 'vitest';
import { mulberry32, sampleParams, MEDIAN, run } from '../prototype/world_v0.mjs';

describe('prototype world_v0 smoke test', () => {
  it('reproduces the reference world-line milestones', () => {
    const { ms } = run(sampleParams(mulberry32(1), MEDIAN)) as { ms: Record<string, number> };
    expect(Math.abs(ms.AR - 2030.4)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(ms.ASI - 2033.3)).toBeLessThanOrEqual(0.05);
  });
});
