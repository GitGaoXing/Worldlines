import { describe, expect, it } from 'vitest';
import { REALITY_SYNCED_THROUGH } from '../src/data/observations';
import { formatIsoDate } from '../src/ui/format';

describe('现实同步日期', () => {
  it('REALITY_SYNCED_THROUGH 是有效的 YYYY-MM-DD，且不早于 2026-12-12', () => {
    expect(REALITY_SYNCED_THROUGH).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const d = new Date(`${REALITY_SYNCED_THROUGH}T00:00:00Z`);
    expect(d.toISOString().slice(0, 10)).toBe(REALITY_SYNCED_THROUGH);
    expect(REALITY_SYNCED_THROUGH >= '2026-12-12').toBe(true);
  });

  it('formatIsoDate 拆成中文日期，不经时区', () => {
    expect(formatIsoDate('2026-12-12')).toBe('2026 年 12 月 12 日');
    expect(formatIsoDate('2027-01-04')).toBe('2027 年 1 月 4 日');
    expect(formatIsoDate('不是日期')).toBe('不是日期');
  });
});
