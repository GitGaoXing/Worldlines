import { describe, expect, it } from 'vitest';
import * as proto from '../prototype/world_v1.mjs';
import { createRng, restoreRng } from '../src/sim/rng';
import {
  AI_CAPEX_USD_PER_W, CATS, DT, E_WORLD0_W, MEDIAN, MEDIAN_V14, P_EARTH_W, PRIORS, PRIORS_V14, PSI0, sampleParams, Y0_USD, type WorldParams,
} from '../src/data/priors';
import { START } from '../src/data/start2027';
import {
  cloneWorldState, createDerived, DEFAULT_WORLD_START, deriveWorld, initWorld, observeWorld, researchCesIndexLn, researchCesRho, researchLaborMultiplier,
  researchRateLn, researchSpeedup, runWorldLine, stepWorld, stepWorldInPlace, worldLineEnded,
  type WorldState,
} from '../src/sim/world';

// 原型是 .mjs，TypeScript 推断不出多少类型，这里手动标注。
type ProtoParams = Record<string, number | boolean>;
const P = proto as unknown as {
  mulberry32: (seed: number) => () => number;
  sampleParams: (rng: () => number, over?: object, arMode?: 'share' | 'horizon', model?: string) => ProtoParams;
  run: (p: ProtoParams, opts?: { record?: boolean; noPowerCap?: boolean; noEnergyCap?: boolean }) => { ms: Record<string, number>; rec: Record<string, number>[] | null };
  researchRateLn: (p: ProtoParams, lnL: number, lnX: number) => number;
  researchSpeedup: (p: ProtoParams, lnLh: number, mL: number, lnX: number) => number;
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

  // v1.6：原型 sampleParams 的默认 model 是 'v1.6'（开范式轴），src 不传 par 时不开；本文件对照的是不开范式轴的路径，原型一律显式传 'v1.5'。
  // 开范式轴的逐位对照在 tests/v16-paradigm.test.ts。
  it.each(SEEDS)('first 200 sampleParams draws equal the prototype field by field (seed %i)', (seed) => {
    const ra = P.mulberry32(seed), rb = createRng(seed);
    for (let i = 0; i < 200; i++) {
      const a = P.sampleParams(ra, {}, 'share', 'v1.5'), b = sampleParams(rb) as unknown as ProtoParams;
      expect(Object.keys(b)).toEqual(Object.keys(a));
      for (const k of Object.keys(a)) expect(b[k], `draw ${i} field ${k}`).toBe(a[k]);
    }
    // 两边消耗的随机数一样多
    expect(rb.next()).toBe(ra());
  });

  it('overrides behave like the prototype (including a G_AR override)', () => {
    for (const over of [MEDIAN, { H_AR: 2000 }, { v: 0.6 }, { v: 1.5, stall: 1 }, { stall: 1 }, { winter: false, gov: false }, { G_AR: 2.5 }]) {
      const a = P.sampleParams(P.mulberry32(9), over, 'share', 'v1.5'), b = sampleParams(createRng(9), over as Partial<WorldParams>) as unknown as ProtoParams;
      expect(b).toEqual(a);
    }
  });
});

describe('world line vs prototype run', () => {
  it.each(SEEDS)('runWorldLine(p).ms === run(p).ms for every key (seed %i, 40 lines)', (seed) => {
    const ra = P.mulberry32(seed), rb = createRng(seed);
    for (let i = 0; i < 40; i++) {
      const pa = P.sampleParams(ra, {}, 'share', 'v1.5'), pb = sampleParams(rb);
      const ma = P.run(pa).ms, mb = runWorldLine(pb).ms as Record<string, number>;
      expect(Object.keys(mb)).toEqual(Object.keys(ma));
      for (const k of Object.keys(ma)) expect(mb[k], `line ${i} key ${k}`).toBe(ma[k]);
    }
  });

  it('noPowerCap and record options match the prototype', () => {
    const rb = createRng(5), ra = P.mulberry32(5);
    for (let i = 0; i < 5; i++) {
      const pa = P.sampleParams(ra, {}, 'share', 'v1.5'), pb = sampleParams(rb);
      expect(runWorldLine(pb, { noPowerCap: true }).ms).toEqual(P.run(pa, { noPowerCap: true }).ms);
      expect(runWorldLine(pb, { record: true }).rec).toEqual(P.run(pa, { record: true }).rec);
    }
  });

  it('reference world-line (MEDIAN) hits the published milestones', () => {
    // v1.5：参考线 v = 1.2，G_AR = (logit 0.997 − logit 0.70)/1.2 ≈ 4.13；θ = 0.07（认知四类部署走 Bass 形）：AR 2031.2、AGI 2031.9、
    // ASI 2036.6、机器人 10 亿台 2038.4、COG50 2036.1
    const { ms } = runWorldLine(sampleParams(createRng(1), MEDIAN));
    expect(ms.AR!.toFixed(1)).toBe('2031.2');
    expect(ms.AGI!.toFixed(1)).toBe('2031.9');
    expect(ms.ASI!.toFixed(1)).toBe('2036.6');
    expect(ms.ROBOT1B!.toFixed(1)).toBe('2038.4');
    expect(ms.COG50!.toFixed(1)).toBe('2036.1');
    // v1.4 旧式开关（PRIORS_V14、MEDIAN_V14：v = 0.95，θ = 1，G_AR ≈ 5.22）：AR 2033.0、AGI 2033.7、ASI 2037.5、机器人 10 亿台 2039.5
    const v14 = runWorldLine(sampleParams(createRng(1), MEDIAN_V14, PRIORS_V14)).ms;
    expect([v14.AR!.toFixed(1), v14.AGI!.toFixed(1), v14.ASI!.toFixed(1), v14.ROBOT1B!.toFixed(1)]).toEqual(['2033.0', '2033.7', '2037.5', '2039.5']);
    // 旧式门槛（v1.3.1）：σ_R = 0.8 的参考线 AR 2030.0、AGI 2030.4、ASI 2033.7、机器人 10 亿台 2036.6；σ_R = 1 就是 v1.2 的参考线
    // （v1.5 起旧式参考线取 MEDIAN_V14，θ = 1；先验表不给时 'horizon' 默认用 PRIORS_V14）
    const old = runWorldLine(sampleParams(createRng(1), MEDIAN_V14, undefined, undefined, undefined, 'horizon')).ms;
    expect([old.AR!.toFixed(1), old.AGI!.toFixed(1), old.ASI!.toFixed(1), old.ROBOT1B!.toFixed(1)]).toEqual(['2030.0', '2030.4', '2033.7', '2036.6']);
    const v12 = runWorldLine(sampleParams(createRng(1), { ...MEDIAN_V14, sigR: 1 }, undefined, undefined, undefined, 'horizon')).ms;
    expect([v12.AR!.toFixed(1), v12.AGI!.toFixed(1), v12.ASI!.toFixed(1), v12.ROBOT1B!.toFixed(1)]).toEqual(['2029.9', '2030.3', '2032.8', '2036.0']);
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

describe('v1 changes', () => {
  it('start constants for ψ equal the START data, so they cannot drift', () => {
    expect(Y0_USD).toBe(START.world.worldOutput.value);
    expect(AI_CAPEX_USD_PER_W).toBe(START.world.dataCenterCostPerWatt.value);
    expect(PSI0).toBeCloseTo(0.010390625, 15);
    expect(DEFAULT_WORLD_START.psi0).toBe(PSI0);
  });

  it('integer clock: year boundaries are exact and k is saved with the state', () => {
    const p = sampleParams(createRng(3));
    const s = initWorld(p);
    expect(s.k).toBe(0);
    for (let i = 0; i < 52; i++) stepWorldInPlace(s, p);
    expect(s.k).toBe(52);
    expect(s.t).toBe(2028);
    expect(s.ms.G2028).toBeUndefined();
    const d = stepWorldInPlace(s, p);   // 第 53 步的时刻正好是 2028.0：年初快照在这一步取（v0 晚一周）
    expect(d.t).toBe(2028);
    expect(s.ms.G2028).toBe(d.G);
    for (let i = 0; i < 52 * 7 - 1; i++) stepWorldInPlace(s, p);
    expect(s.t).toBe(2035);
    expect((JSON.parse(JSON.stringify(s)) as WorldState).k).toBe(52 * 8);
  });

  it('ψ starts at ψ0 with full head room; head is 0 when ψmax ≤ ψ0', () => {
    const p = sampleParams(createRng(1), MEDIAN);
    const d = deriveWorld(initWorld(p), p, undefined, {}, createDerived());
    expect(d.psi).toBe(PSI0);
    expect(d.head).toBe(1);
    const q = sampleParams(createRng(1), { ...MEDIAN, psiMax: PSI0 / 2 });
    expect(deriveWorld(initWorld(q), q, undefined, {}, createDerived()).head).toBe(0);
  });

  it('research labour multiplier: mL0 at the start, Amdahl or 1 + ν/L_h before AR, continuous at AR', () => {
    // aL = 1、σ_R = 1（柯布-道格拉斯），读数 researchSpeedup 就是 mL 本身（v1.3.1 起读数是 CES 口径，σ_R ≠ 1 时不等于 mL^aL）。
    const p = sampleParams(createRng(1), { ...MEDIAN, aL: 1, sigR: 1, G_AR: 3 });
    const s = initWorld(p);
    const mL = (G: number): number => observeWorld(s, p, { frontierG: G }).researchSpeedup;
    const amdahl = (G: number): number => 1 / (1 - observeWorld(s, p, { frontierG: G }).aR);
    expect(mL(0)).toBeCloseTo(1 / (1 - p.aR0), 12);
    // ν = 1000 远大于 Amdahl：AR 之前跟着 Amdahl 1/(1 − a_R(G)) 走
    for (const G of [0.5, 1.5, 2.5, 2.99]) expect(mL(G)).toBeCloseTo(amdahl(G), 9);
    // AR 处供给项连续；ν = 1000 时两侧都由 Amdahl 决定，左侧 1/(1 − 0.997) = 333.3、右侧 AMDAHL_AT_AR = 333（v0 就有的 0.1% 台阶）
    const eps = 1e-9;
    expect(Math.abs(mL(3 - eps) / mL(3 + eps) - 1)).toBeLessThan(1.1e-3);
    const r = sampleParams(createRng(1), { ...MEDIAN, aL: 1, sigR: 1, G_AR: 3, nu: 100 });   // ν < 333：两侧都由供给决定，严格连续
    const sr = initWorld(r);
    expect(observeWorld(sr, r, { frontierG: 3 - eps }).researchSpeedup).toBeCloseTo(observeWorld(sr, r, { frontierG: 3 + eps }).researchSpeedup, 6);
    // ν 很小时 AR 之前停在 1 + ν/L_h（L_h 起点为 1）
    const q = sampleParams(createRng(1), { ...MEDIAN, aL: 1, sigR: 1, G_AR: 3, nu: 5 });
    const sq = initWorld(q);
    expect(observeWorld(sq, q, { frontierG: 2.5 }).researchSpeedup).toBeCloseTo(6, 12);
  });
});

describe('researchLaborMultiplier（游戏层给玩家的 Grok 用）', () => {
  it('与 deriveWorld 算出的 m_L 逐周一致（中位数和抽样世界线，跨过 G_AR 前后）', () => {
    const lines: WorldParams[] = [sampleParams(createRng(1), MEDIAN), ...SEEDS.map((seed) => sampleParams(createRng(seed)))];
    for (const p of lines) {
      const st = initWorld(p);
      const d = createDerived();
      let crossed = false;
      for (let k = 0; k < 52 * 12 && !worldLineEnded(st); k++) {
        deriveWorld(st, p, undefined, {}, d);
        const m = researchLaborMultiplier(p, d.G, st.lnLh);
        expect(Number.isFinite(m)).toBe(true);
        expect(m / d.mL).toBeCloseTo(1, 12);
        if (d.G >= p.G_AR) crossed = true;
        stepWorldInPlace(st, p);
      }
      expect(crossed).toBe(true);
    }
  });
  it('随能力等级单调不减，起点不低于 1 / (1 − aR0)', () => {
    const p: WorldParams = sampleParams(createRng(1), MEDIAN);
    const st = initWorld(p);
    let prev = 0;
    for (let G = 0; G <= p.G_AR + 3; G += 0.05) {
      const m = researchLaborMultiplier(p, G, st.lnLh);
      expect(m).toBeGreaterThanOrEqual(prev);
      prev = m;
    }
    expect(researchLaborMultiplier(p, 0, st.lnLh)).toBeGreaterThanOrEqual(1 / (1 - p.aR0) - 1e-12);
  });
});

describe('v1.3：研究投入的 CES 与先验 σ_R', () => {
  it('σ_R 从派生子流抽：主发生器的消耗与不含 σ_R 的先验表相同，其余参数逐条相同', () => {
    const noSigR = PRIORS.filter((s) => s.key !== 'sigR');
    for (const seed of SEEDS) {
      const ra = createRng(seed), rb = createRng(seed);
      for (let i = 0; i < 200; i++) {
        const a = sampleParams(ra) as unknown as Record<string, number | boolean>;
        const b = sampleParams(rb, {}, noSigR) as unknown as Record<string, number | boolean>;
        expect(Object.keys(a).filter((k) => k !== 'sigR')).toEqual(Object.keys(b));
        for (const k of Object.keys(b)) expect(a[k], `draw ${i} field ${k}`).toBe(b[k]);
        expect(a.sigR).toBeGreaterThan(0);
        expect(ra.state).toBe(rb.state);
      }
    }
  });

  it('σ_R 的先验：中位 0.8，90% 区间 0.35–1.8，约 67% 小于 1；over 覆盖不改其余参数', () => {
    const rng = createRng(20270101), xs: number[] = [];
    for (let i = 0; i < 20000; i++) xs.push(sampleParams(rng).sigR);
    xs.sort((a, b) => a - b);
    const q = (f: number): number => xs[Math.floor(f * (xs.length - 1))];
    expect(q(0.5)).toBeCloseTo(0.8, 1);
    expect(Math.abs(q(0.05) / 0.35 - 1)).toBeLessThan(0.05);
    expect(Math.abs(q(0.95) / 1.8 - 1)).toBeLessThan(0.05);
    expect(Math.abs(xs.filter((x) => x < 1).length / xs.length - 0.67)).toBeLessThan(0.02);
    const a = sampleParams(createRng(9)), b = sampleParams(createRng(9), { sigR: 1 });
    expect(b.sigR).toBe(1);
    expect({ ...b, sigR: a.sigR }).toEqual(a);
  });

  it('起点处与柯布-道格拉斯相同：值与两个局部指数', () => {
    const p = sampleParams(createRng(1), MEDIAN), cd = { ...p, sigR: 1 };
    expect(p.sigR).toBe(0.8);
    const lnmL0 = Math.log(1 / (1 - p.aR0)), h = 1e-6;
    expect(researchRateLn(p, lnmL0, 0)).toBeCloseTo(researchRateLn(cd, lnmL0, 0), 12);
    expect((researchRateLn(p, lnmL0 + h, 0) - researchRateLn(p, lnmL0 - h, 0)) / (2 * h)).toBeCloseTo(p.aL, 6);
    expect((researchRateLn(p, lnmL0, h) - researchRateLn(p, lnmL0, -h)) / (2 * h)).toBeCloseTo(p.aX, 6);
    expect(researchCesIndexLn(p, researchCesRho(p), 0, 0)).toBeCloseTo(0, 14);
  });

  it('σ_R < 1：人力涨到无穷时研究速度封顶在实验算力决定的值上；σ_R > 1 不封顶；σ_R 在 1 附近连续', () => {
    const base = sampleParams(createRng(1), MEDIAN);
    const lnmL0 = Math.log(1 / (1 - base.aR0)), lnX = 3;
    const lo = { ...base, sigR: 0.5 }, rho = researchCesRho(lo), sumA = lo.aL + lo.aX;
    const cap = Math.log(lo.rhoHist) + lo.aL * lnmL0 + (sumA / rho) * Math.log((lo.aX / sumA) * Math.exp(rho * lnX));
    expect(researchRateLn(lo, lnmL0 + 200, lnX)).toBeCloseTo(cap, 9);
    expect(researchRateLn(lo, lnmL0 + 20, lnX)).toBeLessThan(cap);
    const hi = { ...base, sigR: 1.5 };
    expect(researchRateLn(hi, lnmL0 + 200, lnX) - researchRateLn(hi, lnmL0 + 100, lnX)).toBeGreaterThan(10);
    // 柯布-道格拉斯介于两者之间；阈值两侧（|ρ| 约 1e-8 走 CES、1e-10 走原式）几乎相同
    const cd = { ...base, sigR: 1 };
    for (const s of [1 + 1e-8, 1 - 1e-8, 1 + 1e-10]) {
      expect(Math.abs(researchRateLn({ ...base, sigR: s }, lnmL0 + 10, lnX) - researchRateLn(cd, lnmL0 + 10, lnX))).toBeLessThan(1e-5);
    }
    expect(researchCesRho({ ...base, sigR: 1 + 1e-10 })).toBe(0);
    // 极端输入不溢出
    expect(Number.isFinite(researchRateLn({ ...base, sigR: 0.35 }, lnmL0 + 5000, -5000))).toBe(true);
    expect(Number.isFinite(researchRateLn({ ...base, sigR: 3 }, lnmL0 + 5000, 5000))).toBe(true);
  });

  it('σ_R = 1：世界层的研究增量逐位等于 v1.2 的柯布-道格拉斯原式', () => {
    const p = sampleParams(createRng(42), { sigR: 1 });
    const s = initWorld(p), d = createDerived();
    for (let k = 0; k < 52 * 15 && !worldLineEnded(s); k++) {
      deriveWorld(s, p, undefined, {}, d);
      const lnR = Math.log(p.rhoHist) + p.aL * (s.lnLh + Math.log(d.mL)) + p.aX * s.lnC + Math.log(d.slow);
      expect(d.dlnQ).toBe(Math.exp(lnR - s.lnQ) * DT);
      stepWorldInPlace(s, p);
    }
  });

  it('原型与移植版的 σ_R 和研究速度相同（含 σ_R ≠ 1 的世界线）', () => {
    const ra = P.mulberry32(20270101), rb = createRng(20270101);
    for (let i = 0; i < 50; i++) {
      const pa = P.sampleParams(ra, {}, 'share', 'v1.5'), pb = sampleParams(rb);
      expect(pb.sigR).toBe(pa.sigR);
      for (const [lnL, lnX] of [[1, 0], [8, 2], [30, 5], [-2, 10]]) expect(researchRateLn(pb, lnL, lnX)).toBe(P.researchRateLn(pa, lnL, lnX));
    }
  });
});

describe('v1.3.1：研究提速读数的 CES 口径与工业复制的能源封顶', () => {
  it('研究提速 = 同样的人和实验算力下有 AI 助力与没有的研究速度之比；σ_R = 1 时逐位是 mL^α_L；与原型逐位相同', () => {
    const p = sampleParams(createRng(1), MEDIAN), cd = { ...p, sigR: 1 };
    const mL0 = 1 / (1 - p.aR0);
    for (const [lnLh, mL, lnX] of [[0, mL0, 0], [0.5, 40, 2], [1, 5e4, 6], [0.8, 1e9, 3]]) {
      expect(researchSpeedup(cd, lnLh, mL, lnX)).toBe(Math.pow(mL, cd.aL));
      expect(researchSpeedup(p, lnLh, mL, lnX)).toBeCloseTo(Math.exp(researchRateLn(p, lnLh + Math.log(mL), lnX) - researchRateLn(p, lnLh, lnX)), 12);
    }
    // 先验中位那条线（σ_R 0.8）起点 1.674，柯布-道格拉斯口径 1.619；σ_R < 1 时人力远多于算力后被算力卡住，比 mL^α_L 小
    expect(researchSpeedup(p, 0, mL0, 0)).toBeCloseTo(1.6737, 4);
    expect(researchSpeedup(p, 0.5, 1e6, 1)).toBeLessThan(Math.pow(1e6, p.aL));
    const ra = P.mulberry32(20270101), rb = createRng(20270101);
    for (let i = 0; i < 50; i++) {
      const pa = P.sampleParams(ra, {}, 'share', 'v1.5'), pb = sampleParams(rb);
      for (const [lnLh, mL, lnX] of [[0, 1 / (1 - pb.aR0), 0], [0.4, 300, 2], [1.2, 1e7, 7]]) {
        expect(researchSpeedup(pb, lnLh, mL, lnX)).toBe(P.researchSpeedup(pa, lnLh, mL, lnX));
      }
    }
  });

  it('读数、AR 快照都调 researchSpeedup（积分前的 lnL_h、lnC）', () => {
    const p = sampleParams(createRng(7));
    const s = initWorld(p);
    for (let k = 0; k < 52 * 6; k++) {
      const o = observeWorld(s, p);
      const d = deriveWorld(s, p, undefined, {}, createDerived());
      expect(d.lnLh).toBe(s.lnLh);
      expect(o.researchSpeedup).toBe(researchSpeedup(p, s.lnLh, d.mL, s.lnC));
      const hadAR = s.ms.AR !== undefined;
      const lnLh = s.lnLh, lnC = s.lnC;
      const dd = stepWorldInPlace(s, p);
      if (!hadAR && s.ms.AR !== undefined) expect(s.ms.mAR).toBe(researchSpeedup(p, lnLh, dd.mL, lnC));
    }
  });

  it('E_WORLD0_W 读起点数据（EI 2025 年总能源供应 600.31 EJ）', () => {
    expect(E_WORLD0_W).toBe(START.world.primaryEnergyUseW.value);
    expect(E_WORLD0_W).toBe(600.31 * 3.169e10);
    expect(Math.log(P_EARTH_W / E_WORLD0_W)).toBeCloseTo(3.962, 3);
  });

  it('工业复制按能源封顶：太空扩张之前 lnRep 不超过 ln(P_EARTH_W / E_WORLD0_W)；noEnergyCap 时与原型的 noEnergyCap 逐位相同', () => {
    const cap = Math.log(P_EARTH_W / E_WORLD0_W);
    const rng = createRng(20270101);
    let closedLines = 0;
    for (let i = 0; i < 40; i++) {
      const p = sampleParams(rng);
      const s = initWorld(p);
      let maxBeforeSpace = 0;
      while (!worldLineEnded(s, 2080)) {
        stepWorldInPlace(s, p);
        if (s.lnPspace === 0) maxBeforeSpace = Math.max(maxBeforeSpace, s.lnRep);
      }
      if (s.lnRep > 0) closedLines++;
      expect(maxBeforeSpace).toBeLessThanOrEqual(cap);
    }
    expect(closedLines).toBeGreaterThan(20);
    const ra = P.mulberry32(11), rb = createRng(11);
    for (let i = 0; i < 8; i++) {
      const pa = P.sampleParams(ra, {}, 'share', 'v1.5'), pb = sampleParams(rb);
      expect(runWorldLine(pb, { noEnergyCap: true }).ms).toEqual(P.run(pa, { noEnergyCap: true }).ms);
      expect(runWorldLine(pb, { noEnergyCap: true, noPowerCap: true }).ms).toEqual(P.run(pa, { noEnergyCap: true, noPowerCap: true }).ms);
    }
  });

  it('封顶只压低工业闭环之后的世界产出：闭环之前与不封顶逐位相同，之后不高于不封顶', () => {
    const p = sampleParams(createRng(1), MEDIAN);
    const a = initWorld(p), b = initWorld(p);
    let closedSeen = false;
    while (!worldLineEnded(a, 2060)) {
      stepWorldInPlace(a, p);
      stepWorldInPlace(b, p, undefined, { noEnergyCap: true });
      if (!closedSeen && a.lnRep === 0) expect(a).toEqual(b);
      if (a.lnRep > 0) closedSeen = true;
      expect(a.lnRep).toBeLessThanOrEqual(b.lnRep);
    }
    expect(closedSeen).toBe(true);
    expect(b.lnY - a.lnY).toBeGreaterThan(1);
  });
});
