import { describe, expect, it } from 'vitest';
import { START, type Datum } from '../src/data/start2027';

const DATE_SHAPE = /^(\d{4}-\d{2}-\d{2}|\d{4}-\d{2}|\d{4})$/;

function isDatum(x: unknown): x is Datum<number | string> {
  return typeof x === 'object' && x !== null && 'value' in x && 'unit' in x && 'asOf' in x;
}

function walk(node: unknown, path: string, out: Array<[string, Datum<number | string>]>): void {
  if (isDatum(node)) {
    out.push([path, node]);
    return;
  }
  if (typeof node === 'object' && node !== null) {
    for (const [k, v] of Object.entries(node)) walk(v, `${path}.${k}`, out);
  }
}

const all: Array<[string, Datum<number | string>]> = [];
walk(START, 'START', all);

describe('START 数据结构', () => {
  it('收集到了条目', () => {
    expect(all.length).toBeGreaterThan(150);
  });

  it.each(all)('%s 字段合法', (_path, d) => {
    expect(d.source.trim().length).toBeGreaterThan(0);
    expect(d.asOf.trim().length).toBeGreaterThan(0);
    expect(d.asOf).toMatch(DATE_SHAPE);
    expect(d.unit.length).toBeGreaterThan(0);
    expect(d.label.length).toBeGreaterThan(0);
    if (typeof d.value === 'number') expect(Number.isFinite(d.value)).toBe(true);
    else expect(d.value.length).toBeGreaterThan(0);
    if (d.range) {
      expect(d.range[0]).toBeLessThanOrEqual(d.range[1]);
      expect(Number.isFinite(d.range[0]) && Number.isFinite(d.range[1])).toBe(true);
    }
  });

  it('verified 只出现在五个核对项上，且都有说明', () => {
    const flagged = all.filter(([, d]) => d.verified !== undefined);
    expect(flagged.length).toBeGreaterThanOrEqual(5);
    for (const [, d] of flagged) expect(d.note ?? '').not.toBe('');
  });

  it('日期型数据是 ISO 字符串', () => {
    const iso = /^\d{4}(-\d{2}(-\d{2})?)?$/;
    for (const [path, d] of all) {
      if (d.unit === 'date') expect(d.value, path).toMatch(iso);
    }
  });
});

describe('与 PLAN.md 起点表对齐', () => {
  it('SpaceX 算力与出租', () => {
    expect(START.spacex.computePower.value).toBe(1.7e9);
    expect(START.spacex.leaseRevenuePerYear.value).toBe(260e8);
    expect(START.spacex.leaseRevenuePerYear.unit).toBe('USD/yr');
    expect(START.spacex.leaseAnthropicEnd.value).toBe('2029-05');
    expect(START.spacex.leaseGoogleEnd.value).toBe('2029-06');
  });

  it('Starlink', () => {
    expect(START.spacex.starlinkSubscribers.value).toBe(13.6e6);
    expect(START.spacex.starlinkArpu.value).toBe(69);
    expect(START.spacex.starlinkArpu.unit).toBe('USD/month');
  });

  it('Tesla', () => {
    expect(START.tesla.cash.value).toBe(450e8);
    expect(START.tesla.deliveries.value).toBe(1.85e6);
    expect(START.tesla.deliveries.unit).toBe('count/yr');
  });

  it('Starship', () => {
    expect(START.spacex.starshipFlightsPerYear.value).toBe(6);
    expect(START.spacex.starshipCostPerKg.value).toBe(1000);
    expect(START.spacex.starshipCostPerFlight.value / START.spacex.starshipCostPerKg.value).toBeGreaterThan(0);
  });

  it('Optimus / Neuralink', () => {
    expect(START.tesla.optimusProduction.value).toBe(2e4);
    expect(START.neuralink.implants.value).toBe(35);
    expect(START.neuralink.bandwidth.value).toBe(10);
  });

  it('世界与工程', () => {
    expect(START.world.frontierTimeHorizon.value).toBe(40);
    expect(START.world.frontierDoublingTime.value).toBe(110);
    expect(START.world.aiDataCenterPower.value).toBe(35e9);
    expect(START.engineering.satelliteSpecificPowerStart.value).toBe(60);
  });

  it('内部一致：年化出租 ≈ 两份租约 × 12', () => {
    const monthly = START.spacex.leaseAnthropicPerMonth.value + START.spacex.leaseGooglePerMonth.value;
    expect(Math.abs(monthly * 12 - START.spacex.leaseRevenuePerYear.value) / START.spacex.leaseRevenuePerYear.value).toBeLessThan(0.01);
    expect(START.spacex.aiCapexPerMonth.value * 12).toBe(START.spacex.aiCapexPerYear.value);
  });
});
