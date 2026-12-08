import { describe, it, expect } from 'vitest';
import { HISTORY, type HistorySeries } from '../src/data/history';

const ASOF_RE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

const series: HistorySeries[] = Object.values(HISTORY);

describe('HISTORY data integrity', () => {
  for (const s of series) {
    describe(`series: ${s.key}`, () => {
      it('has a non-empty points array', () => {
        expect(s.points.length).toBeGreaterThan(0);
      });

      it('points are sorted by t', () => {
        const ts = s.points.map((p) => p.t);
        const sorted = [...ts].sort((a, b) => a - b);
        expect(ts).toEqual(sorted);
      });

      it('every value is finite and > 0', () => {
        for (const p of s.points) {
          expect(Number.isFinite(p.value)).toBe(true);
          expect(p.value).toBeGreaterThan(0);
        }
      });

      it('every asOf matches YYYY | YYYY-MM | YYYY-MM-DD', () => {
        for (const p of s.points) {
          expect(p.asOf).toMatch(ASOF_RE);
        }
      });

      it('every source starts with http', () => {
        for (const p of s.points) {
          expect(p.source.startsWith('http')).toBe(true);
        }
      });

      it('every t is within [2010, 2027.1]', () => {
        for (const p of s.points) {
          expect(p.t).toBeGreaterThanOrEqual(2010);
          expect(p.t).toBeLessThanOrEqual(2027.1);
        }
      });

      it('every point has a valid quality tag', () => {
        for (const p of s.points) {
          expect(['primary', 'secondary', 'estimate']).toContain(p.quality);
        }
      });
    });
  }
});

describe('spot checks against START_2027.md', () => {
  it('starlinkSubscribers: latest point is 13.6e6 at 2026-09-30', () => {
    const points = HISTORY.starlinkSubscribers.points;
    const latest = points[points.length - 1];
    expect(latest.value).toBe(13.6e6);
    expect(latest.asOf).toBe('2026-09-30');
  });

  it('timeHorizon: GPT-6 Astra point matches the 40h / 110-day-doubling anchor', () => {
    const points = HISTORY.timeHorizon.points;
    const astra = points.find((p) => p.label === 'GPT-6 Astra');
    expect(astra).toBeDefined();
    expect(astra?.value).toBe(40);

    const longRun = HISTORY.timeHorizon.trend?.find((t) => t.doublingDays === 110);
    expect(longRun).toBeDefined();
  });

  it('falconLaunchesPerYear: 2025 is 165 and 2026 (partial) is 129', () => {
    const points = HISTORY.falconLaunchesPerYear.points;
    const y2025 = points.find((p) => p.asOf === '2025');
    const y2026 = points.find((p) => p.asOf === '2026-12-04');
    expect(y2025?.value).toBe(165);
    expect(y2026?.value).toBe(129);
  });

  it('labRevenue: OpenAI ~70e9 (2026-09-29) and Anthropic ~81e9 (2026-10-31) anchors present', () => {
    const points = HISTORY.labRevenue.points;
    const openai = points.find((p) => p.label === 'OpenAI');
    const anthropic = points.find((p) => p.label === 'Anthropic' && p.asOf === '2026-10-31');
    expect(openai?.value).toBe(70e9);
    expect(anthropic?.value).toBe(81e9);
  });
});
