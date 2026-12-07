// M5 J5：check-leak 新加的两条攻击（推进速度、用电冲击）在没有噪声的合成数据上能把真值找回来——拟合式子与世界层一致，
// check:leak 里攻击“不够尖”就不是因为拟合本身写错。数据直接由世界层（initWorld / stepWorldInPlace / observeWorld）逐周推出，
// 按快照与读数的时点（快照 = 第 13q − 1 步，读数 = 第 13q 步）摆成攻击的输入，不加冲击、不加读数噪声。
import { describe, expect, it } from 'vitest';
import { MEDIAN, sampleParams, type WorldParams } from '../src/data/priors';
import { createRng } from '../src/sim/rng';
import { cappedDoublingDays } from '../src/sim/signals';
import { initWorld, observeWorld, stepWorldInPlace, type WorldObservation } from '../src/sim/world';
import {
  paceFit, powerFit, powerInputs, softwareFit, type HRead, type QSnap,
} from '../tools/check-leak';

const QUARTERS = 12;

function synth(over: Partial<WorldParams>): { p: WorldParams; snaps: QSnap[]; reads: HRead[] } {
  const p = sampleParams(createRng(1), { ...(MEDIAN as Partial<WorldParams>), winter: false, gov: false, ...over });
  const s = initWorld(p);
  const obs: WorldObservation[] = [], eff: number[] = [];
  for (let k = 0; k <= 13 * QUARTERS + 1; k++) {
    obs.push(observeWorld(s, p));
    eff.push(s.eff);
    stepWorldInPlace(s, p);
  }
  const snaps: QSnap[] = [], reads: HRead[] = [];
  for (let q = 0; q <= QUARTERS; q++) {
    const k = q === 0 ? 0 : 13 * q - 1;
    const o = obs[k];
    const rate = q === 0 ? (obs[1].G - o.G) * 52 : (o.G - obs[k - 1].G) * 52;
    snaps.push({
      asOf: 91 * q, k, G: o.G, rate, hw: o.hardwareOOM, sw: o.softwareOOM, powGW: o.aiPowerGW, binds: o.powerCapBinds,
      eff: q === 0 ? 0 : eff[k + 1], aCog: o.aCog, winter: false, gov: false,
    });
    if (q > 0) {
      const h = obs[13 * q].horizonHours, h0 = obs[13 * (q - 1)].horizonHours;
      reads.push({ day: 91 * q, H: h, DD: cappedDoublingDays(h0, h, 0.25) });
    }
  }
  return { p, snaps, reads };
}

describe('M5 J5：推进速度攻击', () => {
  const { p, snaps, reads } = synth({});
  it('三种方法都把 κ、H0 找回来（无噪声）', () => {
    for (const m of ['水平', '比值', '差分'] as const) {
      const f = paceFit(snaps, reads, m);
      expect(f, m).not.toBeNull();
      expect(Math.abs(f!.kappa - p.kappa), m).toBeLessThan(0.03 * p.kappa);
      expect(Math.abs(Math.log10(f!.H0 / p.H0)), m).toBeLessThan(0.03);
    }
  });
  it('软件进步的回归找回 gS0·m_L0^α_L（起点的软件进步）', () => {
    const want = p.gS0 * Math.pow(1 / (1 - p.aR0), p.aL);
    const q = softwareFit(snaps, '二次')!;
    const y1 = softwareFit(snaps, '一年斜率')!;
    expect(Math.abs(Math.log10(q / want))).toBeLessThan(0.04);
    expect(Math.abs(Math.log10(y1 / want))).toBeLessThan(0.1);
  });
});

// 参数能不能找回取决于这条世界线给不给信息：一直封顶时用电只由建设速度决定（gK0、ψmax 不出现在数据里），一直不封顶时 b0、gB 只受
// “从没封顶”这个不等式约束。三条世界线各查能识别的那几个。
describe('M5 J5：用电冲击攻击', () => {
  const uses = [{ snap: true, hw: true }, { snap: true, hw: false }, { snap: false, hw: true }];
  const close = (a: number, b: number, tol: number, what: string): void => { expect(Math.abs(Math.log10(a / b)), what).toBeLessThan(tol); };
  it('第二年起封顶：四个参数都找回（无噪声）', () => {
    const { p, snaps } = synth({ b0: 32, gB: 1.25 });
    expect(snaps.some((q) => q.binds) && snaps.some((q) => q.k > 0 && !q.binds)).toBe(true);
    const inp = powerInputs(snaps, () => false)!;
    close(inp.gEff0, p.gEff0, 0.005, 'gEff0');
    for (const use of uses) {
      const f = powerFit(inp, use), u = JSON.stringify(use);
      close(f.gK0, p.gK0, 0.02, `gK0 ${u}`); close(f.psiMax, p.psiMax, 0.05, `psiMax ${u}`);
      close(f.b0, p.b0, 0.02, `b0 ${u}`); close(f.gB, p.gB, 0.01, `gB ${u}`);
    }
  });
  it('一开始就封顶：b0、gB 找回', () => {
    const { p, snaps } = synth({ b0: 15, gB: 1.3 });
    expect(snaps.every((q) => q.binds)).toBe(true);
    const inp = powerInputs(snaps, () => false)!;
    for (const use of uses) {
      const f = powerFit(inp, use), u = JSON.stringify(use);
      close(f.b0, p.b0, 0.02, `b0 ${u}`); close(f.gB, p.gB, 0.01, `gB ${u}`);
    }
  });
  it('从不封顶：gK0、ψmax 找回', () => {
    const { p, snaps } = synth({ b0: 45, gB: 1.7 });
    expect(snaps.some((q) => q.binds)).toBe(false);
    const inp = powerInputs(snaps, () => false)!;
    for (const use of uses) {
      const f = powerFit(inp, use), u = JSON.stringify(use);
      close(f.gK0, p.gK0, 0.02, `gK0 ${u}`); close(f.psiMax, p.psiMax, 0.05, `psiMax ${u}`);
    }
  });
});
