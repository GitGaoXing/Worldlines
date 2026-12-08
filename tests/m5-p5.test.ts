// M5 P5：信号面板的三项修补（调度方 Q-15、复核 J 的 S16）。
//   1. 外部输入时间线：世界层每一步喂进去的 extraComputeRel、frontierG 记进读数（signals.exo），面板粒子按它推进，真参数逐位复现游戏。
//   2. publicWeeks：公开事件宣布时登记周数，面板读登记值；旧的还原写法留作迁移与对照，两者逐条相同。
//   3. 每瓦算力读数（H100 × 10^eff，不含玩家的科技倍数）：自己的随机流抽噪声，已有读数逐位不变；进面板似然。
//      游戏里的世界芯片能效只读这些读数的累计最大值 signals.fpwPublic（调度方 W-22），不逐日读 world.state.eff。
//   4. 存档：新字段进开局状态与 6 → 7 迁移；第 7 版开发存档读档补齐；读档之前的周没有时间线，面板按纯世界线推并标明。
import { describe, expect, it } from 'vitest';
import { cloneState, createInitialState } from '../src/sim/state';
import type { GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { createStreams, deriveStreamSeed } from '../src/sim/random';
import {
  ALL_SIGNAL_KINDS, decodeExo, encodeExoWeek, EXO_WEEK_CHARS, exoWeeks, makeSignalReading, signalNoiseMultipliers, SIGNAL_KINDS,
  signalTruthNow, trueSignalValues, type SignalReading, type SignalValues,
} from '../src/sim/signals';
import { reconstructPublicWeeks, reconstructPublicWorldEvents, signalPanelInput } from '../src/sim/selectors';
import { worldChipFlopsPerJ } from '../src/sim/chips';
import { modelSignalValues, publicEventsOfWorld, readingsToObservations, signalPosterior } from '../src/forecast/signalPanel';
import { frontierFlopsPerWattFromEff } from '../src/forecast/calibrate';
import { deserializeState, serializeState } from '../src/save/codec';
import { START } from '../src/data/start2027';
import { legacyLineOverride } from './helpers/earlyAr';

const H100 = START.engineering.chipEfficiencyH100.value;

/**
 * 默认策略玩一局（抽样世界线），记下每组读数那天的真值（与 stepSignals 同口径）。
 * v1.4：世界线钉回 v1.3.1 下的那条（helpers/earlyAr 的 legacyLineOverride）。这些测试按种子挑了“几年里公开事件够多”的线
 * （种子 7 四年里有寒冬、监管、AR、AGI……），v1.4 下同一种子的 AR 门槛变了，事件就不够了；测的是面板复现游戏的机制，与先验无关。
 */
function play(seed: number, days: number): { s: GameState; truths: { day: number; v: SignalValues }[] } {
  const s = createInitialState(seed, { worldLine: 'sampled', paramsOverride: legacyLineOverride(seed) });
  const c0 = signalTruthNow(s);
  let prev = { t: c0.t, horizonHours: c0.horizonHours, robotProductionPerYear: c0.robotProductionPerYear };
  const truths: { day: number; v: SignalValues }[] = [];
  while (s.day < days) {
    const n = s.signals.readings.length;
    const r = advance(s, 1, { policy: defaultPolicy });
    if (r.stoppedBy !== 'days') throw new Error(`停在 ${r.stoppedBy}`);
    if (s.signals.readings.length > n) {
      const cur = signalTruthNow(s);
      truths.push({ day: s.day - 1, v: trueSignalValues(cur, prev) });
      prev = { t: cur.t, horizonHours: cur.horizonHours, robotProductionPerYear: cur.robotProductionPerYear };
    }
  }
  return { s, truths };
}

const KINDS_MODELED = ALL_SIGNAL_KINDS.filter((k) => k !== 'computeRentUsdPerWYear');

describe('M5 P5：外部输入时间线', () => {
  it('编码：每周 22 个字符，逐位可还原（null ↔ NaN、−0）；长度不对或字符损坏时报错', () => {
    const a = encodeExoWeek(1.5e-3, null) + encodeExoWeek(0, 3.25) + encodeExoWeek(1 / 3, -0) + encodeExoWeek(5e-324, 1e300);
    expect(a.length).toBe(4 * EXO_WEEK_CHARS);
    expect(exoWeeks(a)).toBe(4);
    const d = decodeExo(a)!;
    expect(d.extraComputeRel).toEqual([1.5e-3, 0, 1 / 3, 5e-324]);
    expect(d.frontierG).toEqual([null, 3.25, -0, 1e300]);
    expect(Object.is(d.frontierG[2], -0)).toBe(true);
    expect(exoWeeks(a.slice(1))).toBe(-1);
    expect(decodeExo(a.slice(1))).toBeNull();
    expect(decodeExo('*' + a.slice(1))).toBeNull();
    expect(decodeExo('')).toEqual({ extraComputeRel: [], frontierG: [] });
  });

  it('一局默认策略：每组读数带这一季 13 周的时间线，加上待记的正好是世界层走过的周数；真参数的粒子按时间线逐位复现游戏的真值与公开事件，纯世界线复现不了',
    { timeout: 60_000 }, () => {
      const { s, truths } = play(7, 4 * 364 + 1);
      const rd = s.signals.readings;
      expect(rd.length).toBe(16);
      expect(truths.map((t) => t.day)).toEqual(rd.map((r) => r.day));
      expect(rd.every((r) => r.exo !== undefined && exoWeeks(r.exo) === 13)).toBe(true);
      expect(rd.reduce((a, r) => a + exoWeeks(r.exo!), 0) + exoWeeks(s.signals.exoPending)).toBe(s.world.steps);
      // 玩家的在轨算力确实进了世界层（否则这条检验没有意义）
      expect(rd.some((r) => decodeExo(r.exo!)!.extraComputeRel.some((x) => x > 0))).toBe(true);

      const inp = signalPanelInput(s), p = s.world.params;
      const exo = modelSignalValues(p, inp.readings, true), pure = modelSignalValues(p, inp.readings, false);
      expect(exo.map((x) => x.day)).toEqual(rd.map((r) => r.day));
      let pureDiff = 0;
      for (let i = 0; i < rd.length; i++) {
        for (const k of KINDS_MODELED) {
          expect(exo[i].values[k], `${rd[i].day} ${k}`).toBe(truths[i].v[k]);
          if (!Object.is(pure[i].values[k], truths[i].v[k])) pureDiff++;
        }
      }
      expect(pureDiff).toBeGreaterThan(0);
      // 公开事件（顺序不同：游戏按种类、粒子按发生先后）逐条相同；纯世界线的周会错开
      const byKind = (a: readonly { kind: string; week: number }[]): string[] => a.map((e) => `${e.kind}@${e.week}`).sort();
      expect(inp.events.length).toBeGreaterThan(3);
      expect(byKind(publicEventsOfWorld(p, s.world.steps, inp.readings))).toEqual(byKind(inp.events));
    });

  it('增量缓存：带时间线的读数逐季度追加，与从头算逐位相同；改了某一段时间线就从头算', { timeout: 120_000 }, () => {
    const { s } = play(7, 5 * 91 + 1);
    const rd = signalPanelInput(s).readings;
    expect(rd.length).toBe(5);
    // 粒子数与每季度的移动轮数取小（只为省时间；缓存键含这两样，“增量 = 从头算”与粒子数、轮数无关）
    const opts = { candidates: 40, tuning: { movesMax: 8, movesTemperMax: 8 } };
    signalPosterior(3, rd.slice(0, 3), null, opts);
    const inc = signalPosterior(3, rd.slice(0, 5), null, opts);
    const fresh = signalPosterior(3, rd.slice(0, 5), null, { ...opts, noCache: true });
    expect(inc).toEqual(fresh);
    expect(inc.exoMissingWeeks).toBe(0);
    const changed = rd.slice(0, 5).map((r, i) => (i === 1 ? { ...r, exo: rd[2].exo } : r));
    expect(signalPosterior(3, changed, null, opts)).toEqual(signalPosterior(3, changed, null, { ...opts, noCache: true }));
  });
});

describe('M5 P5：公开事件的登记周数', () => {
  it('宣布时登记的周数与还原函数逐条相同；面板的公开事件与 P5 之前的还原写法逐条相同（寒冬始末、监管、里程碑）', { timeout: 60_000 }, () => {
    const seen = new Set<string>();
    for (const [seed, days] of [[7, 4 * 364], [24, 6 * 364], [43, 2 * 364]] as const) {
      const { s } = play(seed, days);
      const reg = s.events.publicWeeks;
      expect(Object.keys(reg).length, String(seed)).toBeGreaterThan(0);
      expect(reg, String(seed)).toEqual(reconstructPublicWeeks(s));
      expect(signalPanelInput(s).events, String(seed)).toEqual(reconstructPublicWorldEvents(s));
      for (const k of Object.keys(reg)) seen.add(k);
    }
    for (const k of ['winter', 'winterEnd', 'gov', 'ms:AR', 'ms:AGI', 'ms:COG50']) expect(seen.has(k), k).toBe(true);
  });
});

describe('M5 P5：每瓦算力读数', () => {
  it('真值 = H100 × 10^eff；建造页去掉科技倍数的世界能效 = 公开读数的累计最大值（起点 H100）；自己的随机流抽噪声，已有 6 种读数与 signals 流逐位不变', () => {
    const s = createInitialState(3);
    expect(worldChipFlopsPerJ(s)).toBe(H100);
    advance(s, 200, { policy: defaultPolicy });
    const cur = signalTruthNow(s);
    expect(cur.frontierFlopsPerWatt).toBe(frontierFlopsPerWattFromEff(s.world.state.eff));
    const reads = s.signals.readings.map((r) => r.values.frontierFlopsPerWatt!);
    expect(reads.length).toBe(2);
    expect(worldChipFlopsPerJ(s)).toBe(s.signals.fpwPublic);
    expect(s.signals.fpwPublic).toBe(Math.max(H100, ...reads));
    expect(s.signals.fpwPublic).not.toBe(cur.frontierFlopsPerWatt);
    const truth = trueSignalValues(cur, { t: cur.t - 0.25, horizonHours: cur.horizonHours * 0.8, robotProductionPerYear: cur.robotProductionPerYear * 0.9 });
    expect(truth.frontierFlopsPerWatt).toBe(cur.frontierFlopsPerWatt);
    const old = { ...truth } as SignalValues;
    delete old.frontierFlopsPerWatt;
    const ra = createStreams(11), rb = createStreams(11);
    const mult = signalNoiseMultipliers(s);
    const a = makeSignalReading(ra, 200, cur.t, truth, mult), b = makeSignalReading(rb, 200, cur.t, old, mult);
    for (const k of SIGNAL_KINDS) {
      expect(a.values[k], k).toBe(b.values[k]);
      expect(a.logSd[k], k).toBe(b.logSd[k]);
    }
    expect(b.values.frontierFlopsPerWatt).toBeUndefined();
    expect(a.values.frontierFlopsPerWatt).toBeGreaterThan(0);
    expect(a.values.frontierFlopsPerWatt).not.toBe(truth.frontierFlopsPerWatt);
    expect(ra.signals).toBe(rb.signals);
    expect(rb.signalsFpw).toBe(deriveStreamSeed(11, 'signalsFpw'));
    expect(ra.signalsFpw).not.toBe(rb.signalsFpw);
    for (const id of Object.keys(ra) as (keyof typeof ra)[]) if (id !== 'signalsFpw') expect(ra[id], id).toBe(rb[id]);
  });

  it('进面板似然：每组读数多一条观测；旧读数没有它时静默跳过（不记在 skipped）', () => {
    const { s } = play(7, 2 * 91 + 1);
    const rd = s.signals.readings;
    expect(readingsToObservations(rd).length).toBe(2 * 7);
    expect(readingsToObservations(rd).filter((o) => o.quantity === 'frontierFlopsPerWatt').map((o) => o.value))
      .toEqual(rd.map((r) => r.values.frontierFlopsPerWatt));
    const old: SignalReading[] = rd.map((r) => {
      const values = { ...r.values }, logSd = { ...r.logSd };
      delete values.frontierFlopsPerWatt; delete logSd.frontierFlopsPerWatt;
      return { day: r.day, t: r.t, values, logSd };
    });
    expect(readingsToObservations(old).length).toBe(2 * 6);
  });

  it('游戏只读公开读数（W-22）：世界能效只在出读数的第二天变；改隐藏的 world.state.eff，一天之后除它以外整个状态逐位不变', { timeout: 60_000 }, () => {
    const s = createInitialState(5, { worldLine: 'sampled' });
    let last = worldChipFlopsPerJ(s), changes = 0;
    while (s.day < 2 * 364 + 1) {
      const n = s.signals.readings.length;
      advance(s, 1, { policy: defaultPolicy });
      const v = worldChipFlopsPerJ(s);
      if (v !== last) {
        changes++;
        expect(s.signals.readings.length, String(s.day)).toBe(n + 1);   // 这一天出了读数，值 = 起点与历次读数的累计最大值
        expect(v).toBe(Math.max(H100, ...s.signals.readings.map((r) => r.values.frontierFlopsPerWatt!)));
      }
      last = v;
    }
    expect(changes).toBeGreaterThanOrEqual(6);
    // 第 729 天：不是季度边界、不是世界步、不取市场快照
    expect([s.day % 91, s.day % 7]).toEqual([1, 1]);
    const a = cloneState(s), b = cloneState(s);
    b.world.state.eff += 0.5;
    advance(a, 1, { policy: defaultPolicy });
    advance(b, 1, { policy: defaultPolicy });
    const strip = (x: GameState): unknown => { const o = JSON.parse(serializeState(x)) as { state: { world: { state: { eff?: number } } } }; delete o.state.world.state.eff; return o; };
    expect(b.chips.flopsPerJ).toBe(a.chips.flopsPerJ);
    expect(strip(b)).toEqual(strip(a));
  });
});

describe('M5 P5：存档', () => {
  it('新存档往返逐位相同（读数的时间线与每瓦算力、待记的时间线、登记周数），之后推进也逐位相同', { timeout: 60_000 }, () => {
    const { s } = play(7, 1000);
    expect(s.signals.exoPending.length).toBeGreaterThan(0);
    const text = serializeState(s);
    const r = deserializeState(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(serializeState(r.state)).toBe(text);
    advance(s, 200, { policy: defaultPolicy });
    advance(r.state, 200, { policy: defaultPolicy });
    expect(serializeState(r.state)).toBe(serializeState(s));
  });

  it('第 7 版开发存档（P5 之前出的，缺新字段）：读档补齐，登记周数 = 还原值 = 原来登记的，公开每瓦算力取读档时的真值；能接着推进；面板对读档之前的周按纯世界线推并标明',
    { timeout: 120_000 }, () => {
      const { s } = play(7, 1000);
      const env = JSON.parse(serializeState(s)) as { schema: number; state: Record<string, any> };
      expect(env.schema).toBe(7);
      const st = env.state;
      delete st.rng.signalsFpw;
      delete st.events.publicWeeks;
      delete st.signals.exoPending;
      delete st.signals.fpwPublic;
      for (const r of st.signals.readings) { delete r.exo; delete r.values.frontierFlopsPerWatt; delete r.logSd.frontierFlopsPerWatt; }
      const r = deserializeState(JSON.stringify(env));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const g = r.state;
      expect(Object.keys(s.events.publicWeeks).length).toBeGreaterThan(3);
      expect(g.events.publicWeeks).toEqual(s.events.publicWeeks);
      expect(g.signals.exoPending).toBe('');
      expect(g.rng.signalsFpw).toBe(deriveStreamSeed(7, 'signalsFpw'));
      expect(g.signals.fpwPublic).toBe(frontierFlopsPerWattFromEff(s.world.state.eff));
      const stepsAtLoad = g.world.steps, nOld = g.signals.readings.length;
      // 读档补的正好是这几样：与在内存里照样补的那一局逐位相同，之后推进也相同。（与没存过档的那一局不再相同：W-22 起游戏读公开
      // 每瓦算力，它的噪声流从读档起重新开始，芯片能效、在轨算力跟着变，世界层的外部输入也就不同。）
      const h = cloneState(s);
      h.rng.signalsFpw = deriveStreamSeed(7, 'signalsFpw');
      h.signals.exoPending = '';
      h.signals.fpwPublic = frontierFlopsPerWattFromEff(s.world.state.eff);
      for (const x of h.signals.readings) { delete x.exo; delete x.values.frontierFlopsPerWatt; delete x.logSd.frontierFlopsPerWatt; }
      const plain = (x: GameState): unknown => JSON.parse(serializeState(x));
      expect(plain(g)).toEqual(plain(h));
      expect(advance(g, 182, { policy: defaultPolicy }).stoppedBy).toBe('days');
      advance(h, 182, { policy: defaultPolicy });
      expect(plain(g)).toEqual(plain(h));
      expect(g.signals.readings.length).toBe(nOld + 2);
      for (let i = nOld; i < g.signals.readings.length; i++) {
        const a = g.signals.readings[i];
        expect(a.values.frontierFlopsPerWatt).toBeGreaterThan(0);
        expect(a.exo).toBeDefined();
      }
      expect(g.signals.readings[nOld].exo!.length).toBeLessThan(13 * EXO_WEEK_CHARS);
      expect(g.signals.readings[nOld + 1].exo!.length).toBe(13 * EXO_WEEK_CHARS);

      const inp = signalPanelInput(g);
      const cheap = { candidates: 16, tuning: { movesMax: 4, movesTemperMax: 4 } };   // 只看 exoMissingWeeks，粒子与轮数取小省时间
      const res = signalPosterior(5, inp.readings, inp.events, cheap);
      expect(res.exoMissingWeeks).toBe(stepsAtLoad);
      const full = signalPanelInput(s);
      expect(signalPosterior(5, full.readings, full.events, cheap).exoMissingWeeks).toBe(0);
    });
});
