// M5 LKF：季度市场快照的前沿三项与 AI 用电进信号面板的似然（check:leak“推进速度”：拿快照表格做回归的玩家比面板尖 8.9 倍）。
//   1. 游戏在每个季度边界把新快照记成 MarketSnapObs（快照值 + 仪器倍数 + 当时的冲击方差），随下一组读数进面板（signals.snaps）。
//   2. 面板：给定粒子，快照值精确反解出标准化冲击 z；似然是精确的高斯 AR(1)。真参数的粒子在快照那一周的真值与游戏的 world.reading
//      逐位相同，反解出的 z 等于游戏的 markets.shock（装了市场情报仪器也一样）。
//   3. syntheticReadings 用游戏的同一段冲击代码造快照；增量 = 从头算；没有 snaps 的旧读数不加这一项；存档往返与旧存档补字段。
import { describe, expect, it } from 'vitest';
import { createInitialState, type GameState, type WorldReading } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { createStreams } from '../src/sim/random';
import { advanceMarketShock, initialMarketShock, SNAP_OBS_SHOCK_INDEX, type MarketSnapObs } from '../src/sim/markets';
import { signalPanelInput } from '../src/sim/selectors';
import type { SignalReading } from '../src/sim/signals';
import { modelSnapshotValues, signalPosterior, syntheticReadings } from '../src/forecast/signalPanel';
import { sampleEnsemble } from '../src/forecast/ensemble';
import { deserializeState, serializeState } from '../src/save/codec';
import { INSTRUMENT_NOISE_FACTOR, MARKET_SNAPSHOT_INTERVAL_DAYS } from '../src/data/balance';

type SnapField = keyof typeof SNAP_OBS_SHOCK_INDEX;

/** 默认策略玩一局，记下每份快照取的那一周的 world.reading（第 91q − 1 天开头）和取完之后的冲击状态。 */
function play(seed: number, days: number, instruments: ('marketIntel')[] = []): {
  s: GameState; truth: Map<number, WorldReading>; shock: Map<number, number[]>;
} {
  const s = createInitialState(seed, { worldLine: 'sampled', loadout: { instruments } });
  const truth = new Map<number, WorldReading>([[0, structuredClone(s.world.reading)]]);
  const shock = new Map<number, number[]>([[0, s.markets.shock.slice()]]);
  while (s.day < days) {
    if ((s.day + 1) % MARKET_SNAPSHOT_INTERVAL_DAYS === 0) truth.set(s.day + 1, structuredClone(s.world.reading));
    const r = advance(s, 1, { policy: defaultPolicy });
    if (r.stoppedBy !== 'days') throw new Error(`停在 ${r.stoppedBy}`);
    const d = s.markets.snapshot.asOfDay;
    if (!shock.has(d)) shock.set(d, s.markets.shock.slice());
  }
  return { s, truth, shock };
}

const allSnaps = (rd: readonly SignalReading[]): MarketSnapObs[] => rd.flatMap((r) => r.snaps ?? []);

describe('M5 LKF：游戏记下的快照', () => {
  it('第一组读数带开局与第 91 天两份，之后每组一份；值、倍数、方差就是那天的快照与冲击方差', { timeout: 60_000 }, () => {
    const { s } = play(7, 3 * 91 + 1);
    const rd = s.signals.readings;
    expect(rd.map((r) => (r.snaps ?? []).map((x) => x.day))).toEqual([[0, 91], [182], [273]]);
    expect(s.signals.snapPending).toEqual([]);
    const last = rd[2].snaps![0], snap = s.markets.snapshot;
    expect(snap.asOfDay).toBe(273);
    expect([last.hardwareOOM, last.softwareOOM, last.dGdtPerYear, last.aiPowerGW]).toEqual([snap.hardwareOOM, snap.softwareOOM, snap.dGdtPerYear, snap.aiPowerGW]);
    expect(last.shockMult).toBe(1);
    // 开局：前沿两项与用电从 0 起（方差 0），推进速度取平稳分布（方差 1）
    const first = rd[0].snaps![0];
    expect([first.varHw, first.varSw, first.varRate, first.varPower]).toEqual([0, 0, 1, 0]);
    expect(s.markets.shockVar[SNAP_OBS_SHOCK_INDEX.hardwareOOM]).toBe(last.varHw);
    // 面板输入原样带上（深拷贝）
    const inp = signalPanelInput(s);
    expect(allSnaps(inp.readings)).toEqual(allSnaps(rd));
    expect(inp.readings[2].snaps![0]).not.toBe(last);
  });
});

describe('M5 LKF：面板的快照似然', () => {
  it('真参数的粒子：快照那一周的真值与游戏的 world.reading 逐位相同，反解出的 z 等于游戏的冲击；开局的算力、软件、用电（方差 0）不进似然',
    { timeout: 60_000 }, () => {
      const { s, truth, shock } = play(7, 2 * 364 + 1);
      const inp = signalPanelInput(s);
      const vals = modelSnapshotValues(s.world.params, inp.readings, true);
      expect(vals.filter((v) => v.day === 0).map((v) => v.field)).toEqual(['dGdtPerYear']);
      expect(vals.length).toBe(1 + 4 * 8);
      for (const v of vals) {
        const rd = truth.get(v.day)!, z = shock.get(v.day)!;
        expect(v.truth, `${v.day} ${v.field}`).toBe(rd[v.field as SnapField]);
        expect(Math.abs(v.z - z[SNAP_OBS_SHOCK_INDEX[v.field]]), `${v.day} ${v.field}`).toBeLessThan(1e-9);
        expect(v.logLik).toBeLessThanOrEqual(0);
        expect(Number.isFinite(v.logLik)).toBe(true);
      }
      // 换一条世界线：快照的似然低得多
      const other = sampleEnsemble(1, 99)[0];
      const llTrue = vals.reduce((a, v) => a + v.logLik, 0);
      const llOther = modelSnapshotValues(other, inp.readings, true).reduce((a, v) => a + v.logLik, 0);
      expect(llOther).toBeLessThan(llTrue - 20);
    });

  it('装了市场情报仪器（冲击乘 0.5）：记下的倍数是 0.5（开局那份 1），反解出的 z 仍是游戏的冲击', { timeout: 60_000 }, () => {
    const { s, shock } = play(11, 364 + 1, ['marketIntel']);
    const sn = allSnaps(s.signals.readings);
    expect(sn.map((x) => x.shockMult)).toEqual([1, ...sn.slice(1).map(() => INSTRUMENT_NOISE_FACTOR)]);
    for (const v of modelSnapshotValues(s.world.params, signalPanelInput(s).readings, true)) {
      expect(Math.abs(v.z - shock.get(v.day)![SNAP_OBS_SHOCK_INDEX[v.field]]), `${v.day} ${v.field}`).toBeLessThan(1e-9);
    }
  });

  it('syntheticReadings：每组读数带同口径的快照，冲击是游戏的同一段代码（抽 \'marketShock\' 流），已有读数逐位不变', () => {
    const p = sampleEnsemble(3, 5)[2];
    const { readings } = syntheticReadings(p, 123, 8);
    expect(readings.map((r) => r.snaps!.map((x) => x.day))).toEqual([[0, 91], ...[2, 3, 4, 5, 6, 7, 8].map((q) => [q * 91])]);
    // 照着游戏的冲击过程重走一遍
    const streams = createStreams(123);
    const { shock, shockVar } = initialMarketShock(streams);
    const zs = new Map<number, number[]>([[0, shock.slice()]]);
    for (let q = 1; q <= 8; q++) { advanceMarketShock(shock, shockVar, streams); zs.set(q * 91, shock.slice()); }
    const vals = modelSnapshotValues(p, readings, false);
    expect(vals.length).toBe(1 + 4 * 8);
    for (const v of vals) expect(Math.abs(v.z - zs.get(v.day)![SNAP_OBS_SHOCK_INDEX[v.field]]), `${v.day} ${v.field}`).toBeLessThan(1e-9);
  });

  it('增量缓存：带快照的读数逐季度追加，与从头算逐位相同；改了一份快照就从头算', { timeout: 120_000 }, () => {
    const { s } = play(7, 5 * 91 + 1);
    const rd = signalPanelInput(s).readings;
    expect(rd.length).toBe(5);
    const opts = { candidates: 40, tuning: { movesMax: 8, movesTemperMax: 8 } };
    signalPosterior(3, rd.slice(0, 3), null, opts);
    const inc = signalPosterior(3, rd, null, opts);
    const fresh = signalPosterior(3, rd, null, { ...opts, noCache: true });
    expect(inc).toEqual(fresh);
    expect(inc.used.filter((id) => id.startsWith('snap-')).length).toBe(1 + 4 * 5);
    const changed = rd.map((r, i) => (i === 1 ? { ...r, snaps: r.snaps!.map((x) => ({ ...x, dGdtPerYear: x.dGdtPerYear * 1.01 })) } : r));
    const a = signalPosterior(3, changed, null, opts), b = signalPosterior(3, changed, null, { ...opts, noCache: true });
    expect(a).toEqual(b);
    expect(a).not.toEqual(fresh);
  });

  it('没有 snaps 的旧读数不加这一项；不合法的快照跳过并写明原因，不影响其余各项', { timeout: 60_000 }, () => {
    const { s } = play(7, 2 * 91 + 1);
    const rd = signalPanelInput(s).readings;
    const old = rd.map((r) => { const c = { ...r }; delete c.snaps; return c; });
    const opts = { candidates: 24, tuning: { movesMax: 4, movesTemperMax: 4 }, noCache: true };
    const a = signalPosterior(3, old, null, opts);
    expect(a.used.some((id) => id.startsWith('snap-'))).toBe(false);
    expect(a.skipped.some((x) => x.id.startsWith('snap-'))).toBe(false);
    const bad = rd.map((r, i) => (i === 1 ? { ...r, snaps: [{ ...r.snaps![0], shockMult: 0 }] } : r));
    const b = signalPosterior(3, bad, null, opts);
    expect(b.skipped.filter((x) => x.id.startsWith('snap-')).map((x) => x.id)).toEqual(['snap-182']);
    expect(b.used.filter((id) => id.startsWith('snap-')).length).toBe(1 + 4);
    const dup = rd.map((r, i) => (i === 1 ? { ...r, snaps: [rd[0].snaps![1]] } : r));
    expect(signalPosterior(3, dup, null, opts).skipped.map((x) => x.reason)).toContain('快照的数据日期重复或倒退');
  });
});

describe('M5 LKF：存档', () => {
  it('新存档往返逐位相同（读数的 snaps、待记的 snapPending），之后推进也逐位相同；缺 snapPending 的第 7 版存档读档补空数组', { timeout: 60_000 }, () => {
    const { s } = play(7, 2 * 91 + 1);
    // 第一个季度里存档：开局那份快照还在 snapPending 里（第一组读数出来时才搬走）
    const t = createInitialState(7, { worldLine: 'sampled' });
    advance(t, 50, { policy: defaultPolicy });
    expect(t.signals.snapPending.map((x) => x.day)).toEqual([0]);
    const text = serializeState(t);
    const r = deserializeState(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(serializeState(r.state)).toBe(text);
    advance(t, 150, { policy: defaultPolicy });
    advance(r.state, 150, { policy: defaultPolicy });
    expect(serializeState(r.state)).toBe(serializeState(t));
    expect(allSnaps(t.signals.readings).map((x) => x.day)).toEqual([0, 91, 182]);

    const env = JSON.parse(serializeState(s)) as { schema: number; state: Record<string, any> };
    expect(env.schema).toBe(7);
    delete env.state.signals.snapPending;
    for (const x of env.state.signals.readings) delete x.snaps;
    const o = deserializeState(JSON.stringify(env));
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(o.state.signals.snapPending).toEqual([]);
    advance(o.state, 91, { policy: defaultPolicy });
    const rd = o.state.signals.readings;
    expect(rd[rd.length - 1].snaps!.map((x) => x.day)).toEqual([273]);
    expect(rd.slice(0, -1).every((x) => x.snaps === undefined)).toBe(true);
  });
});
