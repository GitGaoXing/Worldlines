// M4-M：世界层读数的信息边界（调度方 R-21）。季度市场快照的开局值、更新时刻与整季度不变、冲击的统计性质（标准化 AR(1)、
// 期望不变）、季度中途世界层的市场真值怎么变玩家这一侧都逐位不变、冲击与玩家的选择无关、季度中途存读档逐位相同、
// 第 5 版存档 → 第 6 版的迁移、世界页签给出数据日期与下次更新日期。设计见 src/sim/markets.ts 文件头【季度市场快照】。

import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_YEAR, MARKET_SHOCK_ADOPT_COMMON_SD, MARKET_SHOCK_ADOPT_OWN_SD, MARKET_SHOCK_CAP_COMMON_SD, MARKET_SHOCK_CAP_OWN_SD,
  MARKET_SHOCK_FRONTIER_RATE_SD, MARKET_SHOCK_FRONTIER_SD_OOM, MARKET_SHOCK_GWP_SD, MARKET_SHOCK_POWER_SD, MARKET_SHOCK_RHO,
  MARKET_SNAPSHOT_INTERVAL_DAYS,
} from '../src/data/balance';
import { CATS, N_CATS } from '../src/data/priors';
import { frontierFlopsPerWattFromEff } from '../src/forecast/calibrate';
import { formatGameDate } from '../src/sim/calendar';
import { servePriceFactor } from '../src/sim/compute';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import {
  MARKET_SHOCK_COUNT, marketCalibration, shareShockLocation, shockedShare, snapshotDueDay, snapshotFromReading, stepMarketSnapshot,
} from '../src/sim/markets';
import { answerDefaultsPolicy, defaultPolicy } from '../src/sim/policy';
import { deriveStreamSeed, gaussian } from '../src/sim/random';
import { gapMonths, gapOOM } from '../src/sim/research';
import { selectWorldTab } from '../src/sim/selectors';
import { cloneState, createInitialState, SCHEMA_VERSION, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { logit } from '../src/sim/world';
import { deserializeState, MIGRATIONS, SAVE_FORMAT, serializeState } from '../src/save/codec';

type J = Record<string, any>;
const json = (x: unknown): string => JSON.stringify(x);

/** 去掉 M4-M 新加的几样（快照、冲击与其方差、marketShock 流）。 */
function withoutM4M(s: GameState): J {
  const o = JSON.parse(json(s)) as J;
  delete o.markets.snapshot; delete o.markets.shock; delete o.markets.shockVar; delete o.rng.marketShock;
  return o;
}

/** 把当前状态改回第 5 版的形状（M4-M 之前）。 */
function toV5(s: GameState): string {
  const o = withoutM4M(s);
  o.schema = 5;
  return json({ format: SAVE_FORMAT, schema: 5, state: o });
}

describe('季度市场快照：开局与更新时刻', () => {
  it('开局：c_j、前沿、用电、世界产出 = 开局读数（公开），aHat 与推进速度按开局冲击取；冲击 7 + 2 × 类数个；第一季度最后一天更新', () => {
    const s = createInitialState(7, { worldLine: 'reference' });
    const snap = s.markets.snapshot, rd = s.world.reading, z = s.markets.shock;
    expect(MARKET_SHOCK_COUNT).toBe(7 + 2 * N_CATS);
    expect(z).toHaveLength(MARKET_SHOCK_COUNT);
    expect([snap.asOfDay, snap.nextDay]).toEqual([0, MARKET_SNAPSHOT_INTERVAL_DAYS - 1]);
    expect(snapshotDueDay(0)).toBe(MARKET_SNAPSHOT_INTERVAL_DAYS - 1);
    const plain = snapshotFromReading(rd, 0);
    expect({ ...snap, dGdtPerYear: 0, aHat: [] }).toEqual({ ...plain, dGdtPerYear: 0, aHat: [] });
    // 前沿两项、用电、世界产出的冲击从 0 起（方差 0），其余取平稳分布（方差 1）；推进速度 = 开局读数 × exp(σ z − σ²/2)
    const fromZero = [2 + 2 * N_CATS, 3 + 2 * N_CATS, 5 + 2 * N_CATS, 6 + 2 * N_CATS];
    expect(fromZero.map((i) => z[i])).toEqual([0, 0, 0, 0]);
    expect(s.markets.shockVar).toEqual(z.map((_, i) => (fromZero.includes(i) ? 0 : 1)));
    const lf = (sd: number, x: number) => Math.exp(sd * x - (sd * sd) / 2);
    expect(snap.dGdtPerYear).toBeCloseTo(rd.dGdtPerYear * lf(MARKET_SHOCK_FRONTIER_RATE_SD, z[4 + 2 * N_CATS]), 12);
    // aHat：开局读数已经按世界线走了一周，从 done0 起的 logit 进展乘因子 exp(g + μ)（g = 共用 + 各类的冲击；μ 让线性期望不变）
    const cal = marketCalibration();
    const A = MARKET_SHOCK_ADOPT_COMMON_SD, B = MARKET_SHOCK_ADOPT_OWN_SD, s2 = A * A + B * B;
    for (let j = 0; j < N_CATS; j++) {
      const g = A * z[1 + N_CATS] + B * z[2 + N_CATS + j];
      const u = logit(rd.aHat[j]) - cal.startAHatLogit[j];
      if (u === 0) { expect(snap.aHat[j]).toBe(rd.aHat[j]); continue; }
      expect(snap.aHat[j]).toBe(shockedShare(rd.aHat[j], cal.startAHatLogit[j], g, s2, true));
      const mu = shareShockLocation(rd.aHat[j], cal.startAHatLogit[j], s2);
      expect(logit(snap.aHat[j]) - cal.startAHatLogit[j]).toBeCloseTo(u * Math.exp(g + mu), 9);
    }
    // 开局的 c_j、前沿、用电、世界产出是公开读数，与世界线无关：同一个种子换世界线，快照里的这些数逐位相同（冲击也相同）
    const t = createInitialState(7, { worldLine: 'sampled' });
    expect(t.world.params.G_AGI).not.toBe(s.world.params.G_AGI);
    const pick = (x: GameState) => { const n = x.markets.snapshot; return [n.capTarget, n.G, n.hardwareOOM, n.softwareOOM, n.gwpUsdPerYear, n.aiPowerGW]; };
    expect(pick(t)).toEqual(pick(s));
    expect(t.markets.shock).toEqual(s.markets.shock);
  });

  it('每季度最后一天更新一次（数据记作新季度第一天），其余日子快照与 marketShock 流都不动；更新那天流正好走 MARKET_SHOCK_COUNT 个正态数', () => {
    const s = createInitialState(3);
    const updates: number[] = [];
    for (let d = 0; d < 2 * DAYS_PER_YEAR; d++) {
      const day = s.day, before = json(s.markets.snapshot), streams = { ...s.rng }, z0 = s.markets.shock.slice(), v0 = s.markets.shockVar.slice();
      advance(s, 1, { policy: defaultPolicy });
      if (json(s.markets.snapshot) === before) {
        expect(s.rng.marketShock, `第 ${day} 天`).toBe(streams.marketShock);
        expect(s.markets.shock).toEqual(z0);
        continue;
      }
      updates.push(day);
      expect(s.markets.snapshot.asOfDay).toBe(day + 1);
      expect(s.markets.snapshot.nextDay).toBe(day + MARKET_SNAPSHOT_INTERVAL_DAYS);
      const w: number[] = [];
      for (let i = 0; i < MARKET_SHOCK_COUNT; i++) w.push(gaussian(streams, 'marketShock'));
      expect(s.rng.marketShock).toBe(streams.marketShock);
      const k = Math.sqrt(1 - MARKET_SHOCK_RHO * MARKET_SHOCK_RHO);
      for (let i = 0; i < MARKET_SHOCK_COUNT; i++) {
        expect(s.markets.shock[i]).toBe(MARKET_SHOCK_RHO * z0[i] + k * w[i]);
        expect(s.markets.shockVar[i]).toBe(MARKET_SHOCK_RHO ** 2 * v0[i] + (1 - MARKET_SHOCK_RHO ** 2));
      }
    }
    const q = MARKET_SNAPSHOT_INTERVAL_DAYS;
    expect(updates).toEqual(Array.from({ length: 8 }, (_, i) => (i + 1) * q - 1));
  });

  it('季度内：前沿 G、c_j、aHat 不动，差距只随玩家自己的 G 变，认知市场上限 ÷ 价格系数不变', () => {
    const s = createInitialState(12);
    advance(s, 95, { policy: defaultPolicy });
    const snap0 = json(s.markets.snapshot);
    const frontier = s.grok.G - gapOOM(s);
    const capOverPf = (x: GameState) => x.markets.cats.slice(0, 4).map((m) => m.capPerYear / servePriceFactor(x));
    const base = capOverPf(s);
    const truthG: number[] = [];
    for (let d = 0; d < 80; d++) {
      advance(s, 1, { policy: defaultPolicy });
      expect(json(s.markets.snapshot)).toBe(snap0);
      expect(s.grok.G - gapOOM(s)).toBeCloseTo(frontier, 12);
      const now = capOverPf(s);
      for (let j = 0; j < 4; j++) expect(Math.abs(now[j] / base[j] - 1)).toBeLessThan(1e-12);
      truthG.push(s.world.reading.G);
    }
    expect(Math.max(...truthG) - Math.min(...truthG)).toBeGreaterThan(0.02); // 同一段时间里世界层的真值在动
  });
});

describe('冲击的统计性质', () => {
  // 两万个季度、每季度 6 次求解 aHat 冲击的位置参数（每次约 9 μs），单跑约 2 秒，机器忙时可能超过默认的 5 秒
  it('标准化 AR(1)：均值 0、方差 1、一阶自相关 ρ；aHat、用电、推进速度、10^(前沿偏差) 在线性空间的期望不变，c_j 的进展因子期望为 1', { timeout: 120_000 }, () => {
    const s = createInitialState(11);
    const rd = s.world.reading;
    // 真值固定在有进展的位置（不推进世界层），只反复取快照
    rd.capTarget = rd.capTarget.map(() => 0.5);
    rd.aHat = rd.aHat.map(() => 0.2);
    rd.dGdtPerYear = 0.6;
    const cal = marketCalibration();
    const N = 20000;
    const sum = { z: 0, zz: 0, zlag: 0, cap: 0, adopt: 0, dG: 0, dG2: 0, dGlin: 0, power: 0, rate: 0, gwp: 0, lcap: 0, lcap2: 0, ladopt: 0, ladopt2: 0, lpow2: 0, lgwp2: 0 };
    let prev = s.markets.shock[0];
    for (let q = 0; q < N; q++) {
      s.day = s.markets.snapshot.nextDay;
      stepMarketSnapshot(s);
      const sn = s.markets.snapshot, z = s.markets.shock[0];
      sum.z += z; sum.zz += z * z; sum.zlag += z * prev; prev = z;
      for (let j = 0; j < N_CATS; j++) {
        const fc = (logit(sn.capTarget[j]) - cal.startCapLogit[j]) / (logit(0.5) - cal.startCapLogit[j]);
        const fa = (logit(sn.aHat[j]) - cal.startAHatLogit[j]) / (logit(0.2) - cal.startAHatLogit[j]);
        sum.cap += fc / N_CATS;                         // c_j：logit 进展的因子
        sum.adopt += sn.aHat[j] / 0.2 / N_CATS;         // aHat：份额本身（线性空间）÷ 真值
        if (j === 0) { sum.lcap += Math.log(fc); sum.lcap2 += Math.log(fc) ** 2; sum.ladopt += Math.log(fa); sum.ladopt2 += Math.log(fa) ** 2; }
      }
      const dG = sn.G - rd.G;
      sum.dG += dG; sum.dG2 += dG * dG; sum.dGlin += 10 ** dG;
      sum.power += sn.aiPowerGW / rd.aiPowerGW;
      sum.lpow2 += (Math.log(sn.aiPowerGW / rd.aiPowerGW) + MARKET_SHOCK_POWER_SD ** 2 / 2) ** 2;
      sum.rate += sn.dGdtPerYear / rd.dGdtPerYear;
      sum.gwp += sn.gwpUsdPerYear / rd.gwpUsdPerYear;
      sum.lgwp2 += (Math.log(sn.gwpUsdPerYear / rd.gwpUsdPerYear) + MARKET_SHOCK_GWP_SD ** 2 / 2) ** 2;
      expect(sn.powerCapBinds).toBe(rd.powerCapBinds);   // 电力封顶原样
    }
    const mean = (x: number) => x / N;
    expect(Math.abs(mean(sum.z))).toBeLessThan(0.05);
    expect(Math.abs(mean(sum.zz) - 1)).toBeLessThan(0.08);
    expect(Math.abs(mean(sum.zlag) - MARKET_SHOCK_RHO)).toBeLessThan(0.05);
    expect(Math.abs(mean(sum.cap) - 1)).toBeLessThan(0.03);
    expect(Math.abs(mean(sum.adopt) - 1)).toBeLessThan(0.03);
    expect(Math.abs(mean(sum.power) - 1)).toBeLessThan(0.03);
    expect(Math.abs(mean(sum.rate) - 1)).toBeLessThan(0.03);
    expect(Math.abs(mean(sum.gwp) - 1)).toBeLessThan(0.01);
    expect(Math.abs(Math.sqrt(mean(sum.lgwp2)) / MARKET_SHOCK_GWP_SD - 1)).toBeLessThan(0.08);
    const sd = (x: number, x2: number) => Math.sqrt(x2 / N - (x / N) ** 2);
    // 前沿偏差：10^ε 的期望是 1（量级上的均值 = −σ² ln10 / 2，两项合计约 −0.011），标准差 √2 σ
    expect(Math.abs(mean(sum.dGlin) - 1)).toBeLessThan(0.01);
    expect(mean(sum.dG)).toBeCloseTo(-(MARKET_SHOCK_FRONTIER_SD_OOM ** 2) * Math.LN10, 2);
    expect(sd(sum.dG, sum.dG2)).toBeCloseTo(Math.SQRT2 * MARKET_SHOCK_FRONTIER_SD_OOM, 2);
    // 一类份额的进展因子：对数标准差 = √(σ_共² + σ_己²)；对数均值 c_j = −方差 / 2（因子期望为 1），aHat = 位置参数 μ（份额本身的期望不变）；
    // 用电因子的对数标准差 = σ
    const capSd = Math.hypot(MARKET_SHOCK_CAP_COMMON_SD, MARKET_SHOCK_CAP_OWN_SD), adoptSd = Math.hypot(MARKET_SHOCK_ADOPT_COMMON_SD, MARKET_SHOCK_ADOPT_OWN_SD);
    expect(Math.abs(sd(sum.lcap, sum.lcap2) / capSd - 1)).toBeLessThan(0.08);
    expect(Math.abs(sd(sum.ladopt, sum.ladopt2) / adoptSd - 1)).toBeLessThan(0.08);
    expect(Math.abs(mean(sum.lcap) + capSd ** 2 / 2)).toBeLessThan(0.03);
    const muA = shareShockLocation(0.2, cal.startAHatLogit[0], adoptSd ** 2);
    expect(Math.abs(muA + adoptSd ** 2 / 2)).toBeGreaterThan(0.01);   // 与 −方差/2 确实不同
    expect(Math.abs(mean(sum.ladopt) - muA)).toBeLessThan(0.03);
    expect(Math.abs(Math.sqrt(mean(sum.lpow2)) / MARKET_SHOCK_POWER_SD - 1)).toBeLessThan(0.08);
  });

  it('aHat 冲击的线性期望不变：E[x′] = x（独立的细求积核对，相对误差 < 1e-9）；进展为 0 时原样，没有冲击时 μ = 0', () => {
    const lg = (x: number) => Math.log(x / (1 - x));
    const sg = (y: number) => 1 / (1 + Math.exp(-y));
    // 独立于 markets.ts 的求积：Simpson，±12 个标准差，4800 段
    const linearMean = (x: number, x0: number, s2: number): number => {
      const n = 4800, half = 12, h = (2 * half) / n, sd = Math.sqrt(s2), u = lg(x) - x0, mu = shareShockLocation(x, x0, s2);
      let acc = 0, wsum = 0;
      for (let k = 0; k <= n; k++) {
        const t = -half + k * h, w = (k === 0 || k === n ? 1 : k % 2 ? 4 : 2) * Math.exp(-(t * t) / 2);
        acc += w * sg(x0 + u * Math.exp(sd * t + mu));
        wsum += w;
      }
      return acc / wsum;
    };
    const capS2 = MARKET_SHOCK_CAP_COMMON_SD ** 2 + MARKET_SHOCK_CAP_OWN_SD ** 2, adoptS2 = MARKET_SHOCK_ADOPT_COMMON_SD ** 2 + MARKET_SHOCK_ADOPT_OWN_SD ** 2;
    for (const x0s of [0.005, 0.03, 0.2]) {
      for (const x of [0.01, 0.1, 0.5, 0.9, 0.99]) {
        for (const s2 of [0.01, adoptS2, capS2]) {
          expect(Math.abs(linearMean(x, lg(x0s), s2) / x - 1), `起点 ${x0s}、份额 ${x}、方差 ${s2}`).toBeLessThan(1e-9);
        }
      }
    }
    // shockedShare 就是 σ(x₀ + u · exp(g + μ))：线性期望（aHat）用 shareShockLocation，logit 期望（c_j）用 −方差/2
    const x0 = lg(0.02), mu = shareShockLocation(0.3, x0, capS2);
    expect(shockedShare(0.3, x0, 0.4, capS2, true)).toBeCloseTo(sg(x0 + (lg(0.3) - x0) * Math.exp(0.4 + mu)), 14);
    expect(shockedShare(0.3, x0, 0.4, capS2, false)).toBeCloseTo(sg(x0 + (lg(0.3) - x0) * Math.exp(0.4 - capS2 / 2)), 14);
    expect(mu).not.toBeCloseTo(-capS2 / 2, 2);                  // 不是 logit 上的期望修正
    for (const lin of [true, false]) expect(shockedShare(0.3, logit(0.3), 1.2, capS2, lin)).toBe(0.3);   // 进展为 0：原样
    expect(shareShockLocation(0.3, x0, 0)).toBe(0);              // 没有冲击（迁移来的存档在第一次更新前）
  });

  it('进展为 0 的份额不受冲击（c_j = 开局的 c_j、aHat = done0 时原样）；份额总在 [0, 1] 内，中段的值严格在 (0, 1) 内', () => {
    const s = createInitialState(13);
    s.world.reading.aHat = CATS.map((c) => c.done0);
    for (let q = 0; q < 50; q++) {
      s.day = s.markets.snapshot.nextDay;
      stepMarketSnapshot(s);
      expect(s.markets.snapshot.capTarget).toEqual(s.world.reading.capTarget);
      expect(s.markets.snapshot.aHat).toEqual(s.world.reading.aHat);
    }
    // 极端值与接近饱和的值：进展乘上大的因子以后 σ 会舍入到端点（c_j = 0.999999 时 logit 进展约 15，乘 e^1.5 就是 1；aHat = 0.98
    // 时为了线性期望不变，因子的中位要上移，上尾也会舍入成 1）；下游都经 safeLogit 夹住，不出 NaN
    for (const [c, a] of [[0.999999, 1e-7], [0.95, 0.98]]) {
      s.world.reading.capTarget = s.world.reading.capTarget.map(() => c);
      s.world.reading.aHat = s.world.reading.aHat.map(() => a);
      for (let q = 0; q < 50; q++) {
        s.day = s.markets.snapshot.nextDay;
        stepMarketSnapshot(s);
        for (const x of [...s.markets.snapshot.capTarget, ...s.markets.snapshot.aHat]) expect(x >= 0 && x <= 1).toBe(true);
      }
    }
    // 中段的值（c_j 0.5、aHat 0.3）：严格在 (0, 1) 内
    s.world.reading.capTarget = s.world.reading.capTarget.map(() => 0.5);
    s.world.reading.aHat = s.world.reading.aHat.map(() => 0.3);
    for (let q = 0; q < 50; q++) {
      s.day = s.markets.snapshot.nextDay;
      stepMarketSnapshot(s);
      for (const x of [...s.markets.snapshot.capTarget, ...s.markets.snapshot.aHat]) expect(x > 0 && x < 1).toBe(true);
    }
  });

  it('冲击与玩家的选择无关：默认策略与只答决策的两局，同一天的冲击与 marketShock 流逐位相同', () => {
    const a = createInitialState(9), b = createInitialState(9);
    advance(a, 400, { policy: defaultPolicy });
    advance(b, 400, { policy: answerDefaultsPolicy });
    expect(a.markets.shock).toEqual(b.markets.shock);
    expect(a.rng.marketShock).toBe(b.rng.marketShock);
    expect(json(a.finance)).not.toBe(json(b.finance));
  });
});

describe('信息边界：季度中途世界层的市场真值不进玩家这一侧', () => {
  it('连续 30 天每天乱改世界层的 c_j、aHat、世界产出、AI 用电、电力封顶、推进速度：除 world.reading 外整个状态与界面逐位不变', () => {
    const s = createInitialState(5, { worldLine: 'sampled' });
    advance(s, 100, { policy: defaultPolicy });
    const a = cloneState(s), b = cloneState(s);
    for (let d = 0; d < 30; d++) {
      const r = b.world.reading, k = 1 + (d % 5);
      r.capTarget = r.capTarget.map((c) => Math.min(0.99, c * (1 + k)));
      r.aHat = r.aHat.map((x) => Math.min(0.99, x * (1 + 0.5 * k)));
      r.gwpUsdPerYear *= 1 + 0.1 * k;
      r.aiPowerGW *= 1 + k;
      r.powerCapBinds = !r.powerCapBinds;
      r.dGdtPerYear *= 1 + k;
      advance(a, 1, { policy: defaultPolicy });
      advance(b, 1, { policy: defaultPolicy });
      expect(a.day).toBeLessThan(a.markets.snapshot.nextDay + 1);
      const strip = (x: GameState): J => { const o = JSON.parse(json(x)) as J; delete o.world.reading; return o; };
      expect(strip(b)).toEqual(strip(a));
      expect(selectWorldTab(b)).toEqual(selectWorldTab(a));
      expect(gapMonths(b)).toBe(gapMonths(a));
    }
  });
});

describe('存档', () => {
  it('季度中途存读档逐位相同（之后跨两个季度边界）', () => {
    const s = createInitialState(8);
    advance(s, 140, { policy: defaultPolicy });
    expect(s.day % MARKET_SNAPSHOT_INTERVAL_DAYS).not.toBe(0);
    const r = deserializeState(serializeState(s));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.migratedFrom).toBeNull();
    const a = r.state, b = cloneState(s);
    advance(a, 200, { policy: defaultPolicy });
    advance(b, 200, { policy: defaultPolicy });
    expect(json(a)).toBe(json(b));
    expect(a.markets.snapshot.asOfDay).toBe(3 * MARKET_SNAPSHOT_INTERVAL_DAYS);
  });

  it('第 5 版 → 第 6 版：快照 = 存档那天的真值、冲击与其方差全为 0、marketShock 取派生种子、当季最后一天照常更新；其余字段原样', () => {
    expect(SCHEMA_VERSION).toBe(7); // M5 地基升到 7：读进来再走一步 6 → 7（新切片取初值，与新开局同一局的相同）
    const s = createInitialState(21);
    advance(s, 150, { policy: defaultPolicy });
    const r = deserializeState(toV5(s));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.migratedFrom).toBe(5);
    const m = r.state;
    expect(m.schema).toBe(7);
    m.run.sidekick.lastSnapDay = s.run.sidekick.lastSnapDay;   // 迁移给初值 −1；D5c 的配角计数从第一个季度快照起维护它
    // M5 P5（W-22）：6 → 7 把公开每瓦算力置为存档那天的真值（旧版本建造页逐日显示过它）；存档那一局是读数的累计最大值。另比
    expect(m.signals.fpwPublic).toBe(frontierFlopsPerWattFromEff(s.world.state.eff));
    const mm = withoutM4M(m);
    mm.signals.fpwPublic = s.signals.fpwPublic;
    expect(mm).toEqual(withoutM4M(s));
    expect(m.markets.snapshot).toEqual(snapshotFromReading(s.world.reading, s.day));
    expect(m.markets.snapshot.nextDay).toBe(2 * MARKET_SNAPSHOT_INTERVAL_DAYS - 1);
    expect(m.markets.shock).toEqual(new Array(MARKET_SHOCK_COUNT).fill(0));
    expect(m.markets.shockVar).toEqual(new Array(MARKET_SHOCK_COUNT).fill(0));
    expect(m.rng.marketShock).toBe(deriveStreamSeed(21, 'marketShock'));
    expect(findJsonHazard(m)).toBeNull();
    checkInvariants(m);
    // 迁移写死的第 6 版形状与当前代码相同（MIGRATIONS[5] 不调 initMarkets）
    const raw = MIGRATIONS[5](withoutM4M(s)) as J;
    expect(Object.keys(raw.markets.snapshot).sort()).toEqual(Object.keys(s.markets.snapshot).sort());
    // 接着跑：当季最后一天更新，冲击从 0 起按 AR(1) 长（第一次更新后 = √(1 − ρ²) × 正态数）
    advance(m, 400, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    expect(m.markets.snapshot.asOfDay).toBe(6 * MARKET_SNAPSHOT_INTERVAL_DAYS);
    expect(m.markets.shock.some((z) => z !== 0)).toBe(true);
    expect(findJsonHazard(m)).toBeNull();
  });
});

describe('界面', () => {
  it('世界页签给出快照的日期与下次更新（新季度第一天）的日期', () => {
    const s = createInitialState(4);
    expect(selectWorldTab(s).marketData).toEqual({
      asOfDay: 0, asOfDateText: formatGameDate(0), nextUpdateDay: MARKET_SNAPSHOT_INTERVAL_DAYS, nextUpdateDateText: formatGameDate(MARKET_SNAPSHOT_INTERVAL_DAYS),
    });
    advance(s, MARKET_SNAPSHOT_INTERVAL_DAYS, { policy: defaultPolicy });
    const v = selectWorldTab(s).marketData;
    expect([v.asOfDay, v.nextUpdateDay]).toEqual([MARKET_SNAPSHOT_INTERVAL_DAYS, 2 * MARKET_SNAPSHOT_INTERVAL_DAYS]);
    expect(v.nextUpdateDateText).toBe(formatGameDate(2 * MARKET_SNAPSHOT_INTERVAL_DAYS));
  });
});
