import { describe, expect, it } from 'vitest';
import * as proto from '../prototype/world_v0.mjs';
import { createRng, restoreRng } from '../src/sim/rng';
import { CATS, DT, MEDIAN, PRIORS, sampleParams, type WorldParams } from '../src/data/priors';
import {
  cloneWorldState, initWorld, observeWorld, runWorldLine, stepWorld, stepWorldInPlace, worldLineEnded,
  type WorldState,
} from '../src/sim/world';

// 原型是 .mjs，TypeScript 推断不出多少类型，这里手动标注。
type ProtoParams = Record<string, number | boolean>;
const P = proto as unknown as {
  mulberry32: (seed: number) => () => number;
  sampleParams: (rng: () => number, over?: object) => ProtoParams;
  run: (p: ProtoParams, opts?: { record?: boolean; noPowerCap?: boolean }) => { ms: Record<string, number>; rec: Record<string, number>[] | null };
  MEDIAN: object;
  CATS: { key: string; w: number; off: number; lag: number; phys: boolean; can0: number; done0: number }[];
};

const SEEDS = [1, 42, 20270101];

describe('rng', () => {
  it('mulberry32 sequence equals the prototype and survives save/restore', () => {
    for (const seed of SEEDS) {
      const a = P.mulberry32(seed), b = createRng(seed);
      for (let i = 0; i < 1000; i++) expect(b.next()).toBe(a());
      const saved = b.state;
      const x = [b.next(), b.next(), b.next()];
      const c = restoreRng(JSON.parse(JSON.stringify(saved)) as number);
      expect([c.next(), c.next(), c.next()]).toEqual(x);
    }
  });
});

describe('priors', () => {
  it('CATS match the prototype', () => {
    expect(CATS.map(({ label: _l, ...c }) => c)).toEqual(P.CATS);
    expect(MEDIAN).toEqual(P.MEDIAN);
  });

  it('every prior has an evidence tier or is a definition, and keys are unique', () => {
    const keys = PRIORS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const s of PRIORS) if (s.kind !== 'fixed') expect(['A', 'B', 'C', 'D']).toContain(s.tier);
  });

  it.each(SEEDS)('first 200 sampleParams draws equal the prototype field by field (seed %i)', (seed) => {
    const ra = P.mulberry32(seed), rb = createRng(seed);
    for (let i = 0; i < 200; i++) {
      const a = P.sampleParams(ra), b = sampleParams(rb) as unknown as ProtoParams;
      expect(Object.keys(b)).toEqual(Object.keys(a));
      for (const k of Object.keys(a)) expect(b[k], `draw ${i} field ${k}`).toBe(a[k]);
    }
    // 两边消耗的随机数一样多
    expect(rb.next()).toBe(ra());
  });

  it('overrides behave like the prototype (including a G_AR override)', () => {
    for (const over of [MEDIAN, { H_AR: 2000 }, { stall: 1 }, { winter: false, gov: false }, { G_AR: 2.5 }]) {
      const a = P.sampleParams(P.mulberry32(9), over), b = sampleParams(createRng(9), over as Partial<WorldParams>) as unknown as ProtoParams;
      expect(b).toEqual(a);
    }
  });
});

describe('world line vs prototype run', () => {
  it.each(SEEDS)('runWorldLine(p).ms === run(p).ms for every key (seed %i, 40 lines)', (seed) => {
    const ra = P.mulberry32(seed), rb = createRng(seed);
    for (let i = 0; i < 40; i++) {
      const pa = P.sampleParams(ra), pb = sampleParams(rb);
      const ma = P.run(pa).ms, mb = runWorldLine(pb).ms as Record<string, number>;
      expect(Object.keys(mb)).toEqual(Object.keys(ma));
      for (const k of Object.keys(ma)) expect(mb[k], `line ${i} key ${k}`).toBe(ma[k]);
    }
  });

  it('noPowerCap and record options match the prototype', () => {
    const rb = createRng(5), ra = P.mulberry32(5);
    for (let i = 0; i < 5; i++) {
      const pa = P.sampleParams(ra), pb = sampleParams(rb);
      expect(runWorldLine(pb, { noPowerCap: true }).ms).toEqual(P.run(pa, { noPowerCap: true }).ms);
      expect(runWorldLine(pb, { record: true }).rec).toEqual(P.run(pa, { record: true }).rec);
    }
  });

  it('reference world-line (MEDIAN) hits the published milestones', () => {
    const { ms } = runWorldLine(sampleParams(createRng(1), MEDIAN));
    expect(ms.AR!.toFixed(1)).toBe('2030.4');
    expect(ms.AGI!.toFixed(1)).toBe('2030.8');
    expect(ms.ASI!.toFixed(1)).toBe('2033.3');
    expect(ms.ROBOT1B!.toFixed(1)).toBe('2036.4');
  });
});

describe('steppable core', () => {
  const p = sampleParams(createRng(1), MEDIAN);

  it('looping the pure step equals runWorldLine, and does not mutate its input', () => {
    let s: WorldState = initWorld(p);
    const first = JSON.stringify(s);
    const s1 = stepWorld(s, p);
    expect(JSON.stringify(s)).toBe(first);
    s = s1;
    while (!worldLineEnded(s)) s = stepWorld(s, p);
    expect(s.ms).toEqual(runWorldLine(p).ms);
  });

  it('a state that went through JSON mid-run continues to the same result', () => {
    const s = initWorld(p);
    while (s.t < 2031.3) stepWorldInPlace(s, p);
    const restored = JSON.parse(JSON.stringify(s)) as WorldState;
    expect(restored).toEqual(s);
    let a = cloneWorldState(s), b = restored;
    while (!worldLineEnded(a)) stepWorldInPlace(a, p);
    while (!worldLineEnded(b)) b = stepWorld(b, p);
    expect(b).toEqual(a);
    expect(a.ms).toEqual(runWorldLine(p).ms);
  });

  it('observeWorld agrees with the trace record and does not advance', () => {
    const rec = runWorldLine(p, { record: true }).rec!;
    const s = initWorld(p);
    let row = 0;
    while (!worldLineEnded(s) && row < rec.length) {
      if (Math.abs(s.t - Math.round(s.t)) < DT / 2) {
        const before = JSON.stringify(s);
        const o = observeWorld(s, p);
        expect(JSON.stringify(s)).toBe(before);
        const r = rec[row++];
        expect(+o.G.toFixed(2)).toBe(r.G);
        expect(+o.softwareOOM.toFixed(2)).toBe(r.S);
        expect(+o.hardwareOOM.toFixed(2)).toBe(r.C);
        expect(+o.aiPowerGW.toPrecision(3)).toBe(r.P_GW);
        expect(+o.horizonHours.toPrecision(3)).toBe(r.H_h);
        expect(+o.aR.toFixed(3)).toBe(r.aR);
        expect(+o.aCog.toFixed(2)).toBe(r.aCog);
        expect(+o.aPhys.toFixed(2)).toBe(r.aPhys);
        expect(+o.gwpGrowth.toFixed(3)).toBe(r.gY);
        expect(+o.nRob.toPrecision(2)).toBe(r.nRob);
        expect(o.capTarget).toHaveLength(6);
        expect(o.aHat).toHaveLength(6);
      }
      stepWorldInPlace(s, p);
    }
    expect(row).toBe(rec.length);
  });
});

describe('exo extension point (not in the prototype)', () => {
  const p = sampleParams(createRng(42));

  it('defaults are neutral: bit-identical trajectories', () => {
    const base = initWorld(p), e1 = initWorld(p), e2 = initWorld(p);
    while (!worldLineEnded(base)) {
      stepWorldInPlace(base, p);
      stepWorldInPlace(e1, p, {});
      stepWorldInPlace(e2, p, { extraComputeRel: 0, frontierG: null });
    }
    expect(e1).toEqual(base);
    expect(e2).toEqual(base);
    expect(base.ms).toEqual(runWorldLine(p).ms);
  });

  it('non-defaults raise G', () => {
    const s = initWorld(p);
    while (s.t < 2028) stepWorldInPlace(s, p);
    const g0 = observeWorld(s, p).G;
    const gOrbit = observeWorld(s, p, { extraComputeRel: 2 }).G;
    expect(gOrbit).toBeGreaterThan(g0);
    expect(gOrbit).toBeCloseTo((Math.log(Math.exp(s.lnC) + 2) + observeWorld(s, p).softwareOOM * Math.LN10) / Math.LN10, 12);
    expect(observeWorld(s, p, { frontierG: g0 + 1 }).G).toBe(g0 + 1);
    expect(observeWorld(s, p, { frontierG: g0 - 1 }).G).toBe(g0);
    // 在轨算力让 AR 提前
    const a = initWorld(p), b = initWorld(p);
    while (!worldLineEnded(a)) stepWorldInPlace(a, p);
    while (!worldLineEnded(b)) stepWorldInPlace(b, p, { extraComputeRel: 1 });
    expect(b.ms.AR!).toBeLessThan(a.ms.AR!);
  });
});
