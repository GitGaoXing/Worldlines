// 推演模式的事件似然（src/forecast/events.ts）：没有事件项时逐位不变、发生了的事件把权重集中到日期附近、“截至某日未发生”、
// 寒冬结束的规则、模型一侧的事件日期与游戏信号面板同一口径、同步状态文件带上事件。
import { describe, expect, it } from 'vitest';
import { calibrate, DISTRIBUTION_BY_QUANTITY, nodeWeightsOf, type Observation } from '../src/forecast/calibrate';
import { runEnsemble, sampleEnsemble, simulateEnsemble, SWITCH_KEYS, type Ensemble } from '../src/forecast/ensemble';
import { EVENT_KIND_LABELS, eventLikelihood, eventLikelihoodBefore, modelEventDates } from '../src/forecast/events';
import { normCdf } from '../src/forecast/normal';
import {
  PUBLIC_EVENT_KINDS, PUBLIC_EVENT_LABELS, publicEventsOfWorld, publicMilestoneDate, type PublicEventKind,
} from '../src/forecast/signalPanel';
import { parseSyncState, predictiveQuantile, runSync, serializeSyncState, type SyncState } from '../src/forecast/sync';
import {
  decimalYear, EVENT_EPS, EVENT_TIMING, REAL_EVENT_KINDS, REAL_EVENTS, REALITY_SYNCED_THROUGH, RELEASE_LAG, validateRealEvent, type RealEvent,
  type RealEventKind,
} from '../src/data/observations';
import { STEPS_PER_YEAR, T0, type WorldParams } from '../src/data/priors';
import { createInitialState } from '../src/sim/state';
import { weightedQuantiles } from '../src/forecast/stats';
import { earlyArOverride } from './helpers/earlyAr';

const N = 300, SEED = 20270101, T_END_TEST = 2100;
// v1.6：用不开范式轴的世界线（model 'v1.5'）。这里测的是事件似然本身；开范式轴后到 2100 年几乎每条线都到 AR，
// “没有 AR 的世界线只剩 ε 倍”那一项就没有样本了。
const ens = runEnsemble(N, SEED, { tEnd: T_END_TEST, model: 'v1.5' });
const EPS = EVENT_EPS;

const ev = (kind: RealEventKind, date: string): RealEvent => ({ kind, date, label: `测试：${kind}`, source: '测试', note: '测试' });
const reading = (o: Partial<Observation> & Pick<Observation, 'id' | 'quantity' | 't' | 'value'>): Observation => ({
  distribution: DISTRIBUTION_BY_QUANTITY[o.quantity], role: 'reading', label: '测试读数', source: '测试', asOf: '2027-03', ...o,
});
const sameBits = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};
/** 只有 eventLikelihood 读的那几列的假 Ensemble：每种事件给一列日期（没给的种类全是 NaN = 没有发生）。 */
function fakeEnsemble(dates: Partial<Record<RealEventKind, number[]>>, n: number): Ensemble {
  const col = (k: RealEventKind) => Float64Array.from(dates[k] ?? new Array<number>(n).fill(NaN));
  return {
    n,
    milestones: { AR: col('AR'), AGI: col('AGI'), COG50: col('COG50') },
    switches: { winterOn: col('winterStart'), winterOff: col('winterEnd'), govOn: col('govStart') },
  } as unknown as Ensemble;
}
const R1 = reading({ id: 'h1', quantity: 'horizonHours', t: 2027.6, value: 150, ci95: [60, 400] });
const R2 = reading({ id: 'e1', quantity: 'eciFrontier', t: 2027.9, value: 185, ci95: [181, 189] });

describe('没有事件项时与只用读数逐位相同', () => {
  it('现实同步到的日期早于推演起点、没有现实事件：一项都没有，lik 为 null', () => {
    for (const asOf of ['2026-12-12', '2026-12-31']) {
      const r = eventLikelihood(ens, [], asOf);
      expect(r.lik).toBeNull();
      expect(r.terms).toEqual([]);
      expect(r.censorBeforeStart).toBe(true);
      const withEv = calibrate(ens, [R1, R2], r.lik), without = calibrate(ens, [R1, R2]);
      expect(sameBits(withEv.weights, without.weights)).toBe(true);
      expect(sameBits(withEv.logLik, without.logLik)).toBe(true);
    }
  });

  it('现在的数据：REAL_EVENTS 都通过校验；没有现实事件、截止日又早于起点时没有事件项', () => {
    for (const x of REAL_EVENTS) expect(validateRealEvent(x, REALITY_SYNCED_THROUGH), `${x.kind} ${x.date}`).toEqual([]);
    const r = eventLikelihood(ens, REAL_EVENTS, REALITY_SYNCED_THROUGH);
    expect(r.skipped).toEqual([]);
    if (REAL_EVENTS.length === 0 && decimalYear(REALITY_SYNCED_THROUGH) < T0) expect(r.lik).toBeNull();
  });

  it('同步：事件打开但截止日早于起点时，本周后验与不打开逐位相同', () => {
    const ctx = { modelVersion: 'v-test', modelFingerprint: 'v-test-0', syncedThrough: '2026-12-12', seed: SEED };
    const off = runSync(ens, [], null, ctx), on = runSync(ens, [], null, { ...ctx, events: [] });
    expect(on.now).toEqual(off.now);
    expect(on.events.now?.lik).toBeNull();
    const { eventLikelihood: stored, ...rest } = on.nextState;
    expect(stored).toEqual({ asOf: '2026-12-12', events: [] });
    expect(rest).toEqual(off.nextState);
  });
});

describe('发生了的事件', () => {
  it('观测模型：日期正好对上的因子是 1，没有这件事的世界线是 ε；按 (t + lag − d)/σ 的高斯核', () => {
    const d = '2031-06-01', dt = decimalYear(d), { lagYears: lag, sigmaYears: s } = EVENT_TIMING.AR;
    const e = fakeEnsemble({ AR: [dt - lag, dt - lag + s, NaN, dt - lag + 5 * s] }, 4);
    const r = eventLikelihood(e, [ev('AR', d)], '2031-07-01');
    expect(r.terms.find((t) => t.kind === 'AR')).toMatchObject({ type: 'happened', date: d });
    const L = r.lik!;
    // 其余种类在这四条上都没有发生：“截至该日未发生”各是 1 − ε，四条相同，比值只剩 AR 这一项
    expect(L[2] / L[0]).toBeCloseTo(EPS, 12);
    expect(L[1] / L[0]).toBeCloseTo(EPS + (1 - EPS) * Math.exp(-0.5), 12);
    expect(L[3] / L[0]).toBeCloseTo(EPS + (1 - EPS) * Math.exp(-12.5), 12);
  });

  it('真实的世界线：AR 发生在 d，权重集中到 AR 在 d 附近的世界线；没有 AR 的只剩 ε 倍', () => {
    const ar = ens.milestones.AR;
    const prior = weightedQuantiles(ar, null, [0.5])[0];
    const d = '2030-07-01', dt = decimalYear(d), s = EVENT_TIMING.AR.sigmaYears;
    expect(Math.abs(prior - dt)).toBeGreaterThan(0.5);   // d 不在先验中位上，移动看得出来
    const asOf = '2030-08-01';
    const r = eventLikelihood(ens, [ev('AR', d)], asOf);
    const w = calibrate(ens, [], r.lik).weights;
    let near = 0, nearPrior = 0, none = 0, nonePrior = 0;
    for (let i = 0; i < N; i++) {
      if (Math.abs(ar[i] - dt) < 2 * s) { near += w[i]; nearPrior += 1 / N; }
      if (ar[i] !== ar[i] || ar[i] > dt + 4 * s) { none += w[i]; nonePrior += 1 / N; }
    }
    expect(near).toBeGreaterThan(0.9);
    expect(near).toBeGreaterThan(3 * nearPrior);
    expect(nonePrior).toBeGreaterThan(0.3);
    expect(none).toBeLessThan(0.1 * nonePrior);
    expect(Math.abs(weightedQuantiles(ar, w, [0.5])[0] - dt)).toBeLessThan(0.25);
    // 逐条：与“截至该日 AR 未发生”相比，其余各项相同，只差 AR 这一项。没有 AR 的世界线正好是 ε/(1 − ε)
    const L0 = eventLikelihood(ens, [], asOf).lik!, L1 = r.lik!;
    let noAr = 0;
    for (let i = 0; i < N; i++) if (ar[i] !== ar[i]) { expect(L1[i] / L0[i]).toBeCloseTo(EPS / (1 - EPS), 12); noAr++; }
    expect(noAr).toBeGreaterThan(0);
  });
});

describe('截至某日未发生', () => {
  it('A = 2030：AR 远早于 2030 的世界线是 ε 倍，正好在 A 上的约一半，远晚于 A 或没有 AR 的不受影响', () => {
    const A = '2030-01-01', At = decimalYear(A), s = EVENT_TIMING.AR.sigmaYears, lag = EVENT_TIMING.AR.lagYears;
    const e = fakeEnsemble({ AR: [At - 8 * s - lag, At - lag, At + 8 * s - lag, NaN] }, 4);
    const r = eventLikelihood(e, [], A);
    expect(r.terms.map((t) => `${t.kind}:${t.type}`)).toEqual(['winterStart:notHappened', 'govStart:notHappened', 'AR:notHappened', 'AGI:notHappened', 'COG50:notHappened']);
    const L = r.lik!;
    expect(L[0] / L[3]).toBeCloseTo(EPS / (1 - EPS), 12);
    expect(L[1] / L[3]).toBeCloseTo((EPS + (1 - 2 * EPS) * 0.5) / (1 - EPS), 12);
    expect(L[2] / L[3]).toBeCloseTo((EPS + (1 - 2 * EPS) * normCdf(8)) / (1 - EPS), 12);
  });

  it('真实的世界线：A = 2030，AR 早于 2029 的世界线合计只剩约 ε 的分量', () => {
    const ar = ens.milestones.AR;
    const w = calibrate(ens, [], eventLikelihood(ens, [], '2030-01-01').lik).weights;
    let early = 0, earlyPrior = 0;
    for (let i = 0; i < N; i++) if (ar[i] < 2029) { early += w[i]; earlyPrior += 1 / N; }
    expect(earlyPrior).toBeGreaterThan(0.05);
    expect(early).toBeLessThan(3 * EPS);
  });
});

describe('寒冬结束', () => {
  it('现实事件里没有寒冬开始：寒冬结束不算（不进似然，也没有“截至该日未结束”），结果与没有它逐位相同', () => {
    const asOf = '2029-06-01';
    const r = eventLikelihood(ens, [ev('winterEnd', '2028-06-01')], asOf);
    expect(r.terms.some((t) => t.kind === 'winterEnd')).toBe(false);
    expect(r.skipped).toEqual([{ kind: 'winterEnd', date: '2028-06-01', reason: '寒冬结束只在寒冬开始也在现实事件里时才算' }]);
    expect(sameBits(r.lik!, eventLikelihood(ens, [], asOf).lik!)).toBe(true);
  });

  it('寒冬开始了、还没结束：寒冬结束按“截至该日未发生”算；两件都有时都按发生算', () => {
    const only = eventLikelihood(ens, [ev('winterStart', '2028-01-15')], '2029-06-01');
    expect(only.terms.filter((t) => t.kind.startsWith('winter')).map((t) => `${t.kind}:${t.type}`)).toEqual(['winterStart:happened', 'winterEnd:notHappened']);
    const both = eventLikelihood(ens, [ev('winterStart', '2028-01-15'), ev('winterEnd', '2029-03-01')], '2029-06-01');
    expect(both.terms.filter((t) => t.kind.startsWith('winter')).map((t) => `${t.kind}:${t.type}`)).toEqual(['winterStart:happened', 'winterEnd:happened']);
  });

  it('校验：早于推演起点、晚于截止日、同种重复的事件不进似然', () => {
    expect(validateRealEvent(ev('AR', '2026-12-20'), '2027-03-01').join()).toMatch('早于推演起点');
    expect(validateRealEvent(ev('AR', '2027-04-01'), '2027-03-01').join()).toMatch('晚于现实同步到的日期');
    expect(validateRealEvent(ev('AR', '2027-02-30'), '2027-03-01').join()).toMatch('YYYY-MM-DD');
    const r = eventLikelihood(ens, [ev('govStart', '2027-02-01'), ev('govStart', '2027-02-10')], '2027-03-01');
    expect(r.skipped.map((s) => s.date)).toEqual(['2027-02-10']);
    expect(r.terms.find((t) => t.kind === 'govStart')).toMatchObject({ type: 'happened', date: '2027-02-01' });
    // 校验没过的种类既不当发生也不当未发生
    const bad = eventLikelihood(ens, [{ ...ev('AGI', '2027-02-01'), source: '' }], '2027-03-01');
    expect(bad.terms.some((t) => t.kind === 'AGI')).toBe(false);
  });
});

describe('模型一侧的事件日期与游戏信号面板同一口径', () => {
  it('种类、顺序和中文名与 PUBLIC_EVENT_KINDS / PUBLIC_EVENT_LABELS 相同', () => {
    expect([...REAL_EVENT_KINDS]).toEqual([...PUBLIC_EVENT_KINDS]);
    for (const k of PUBLIC_EVENT_KINDS) expect(EVENT_KIND_LABELS[k as RealEventKind]).toBe(PUBLIC_EVENT_LABELS[k]);
  });

  /**
   * publicEventsOfWorld 按周序号记（第 w 周公开的是前 w 步世界层的结果）：
   * - 寒冬开始 / 结束看第 w 步本身的 inWinter，模型日期 = 第 w 步的时刻 T0 + w/52；
   * - 监管减速开始和里程碑在第 w 周公开的是第 w − 1 步的结果，模型日期 = publicMilestoneDate(w) = T0 + (w − 1)/52。
   * 到 lastWeek 都没公开的种类，模型一侧在同一段时间里也没有发生。
   */
  const gameDate = (kind: PublicEventKind, week: number): number =>
    (kind === 'winterStart' || kind === 'winterEnd' ? T0 + week / STEPS_PER_YEAR : publicMilestoneDate(week));

  const check = (params: readonly WorldParams[], tEnd: number): number => {
    const e = simulateEnsemble(params, { tEnd });
    const lastWeek = Math.round((tEnd - T0) * STEPS_PER_YEAR) - 2;
    let seen = 0;
    params.forEach((p, i) => {
      const game = new Map(publicEventsOfWorld(p, lastWeek).map((x) => [x.kind, x.week]));
      for (const kind of REAL_EVENT_KINDS) {
        const model = modelEventDates(e, kind)[i];
        const w = game.get(kind);
        if (w === undefined) expect(model <= gameDate(kind, lastWeek), `${i} ${kind}`).toBe(false);   // 没公开：模型里也没在那之前发生
        else { expect(model, `${i} ${kind}`).toBe(gameDate(kind, w)); seen++; }
      }
    });
    return seen;
  };

  it('六种事件两年内都发生的那条世界线（tests/m4-signals.test.ts 的种子 7）', () => {
    const p = createInitialState(7, {
      paramsOverride: earlyArOverride(7, { winter: true, winterStart: 2027.55, winterLen: 2.5, gov: true, govLen: 1.5, stall: 1 }),
    }).world.params;
    expect(check([p], 2030)).toBe(6);
    const e = simulateEnsemble([p], { tEnd: 2030 });
    // 寒冬到 AR 提前结束：AR 那一步仍在寒冬里，下一步结束
    expect(e.switches.winterOff[0]).toBe(e.milestones.AR[0] + 1 / STEPS_PER_YEAR);
  });

  it('按先验抽的世界线（含寒冬、监管减速打开的）', () => {
    const all = sampleEnsemble(400, 99);
    const pick = all.filter((p) => p.winter || p.gov).slice(0, 10).concat(all.filter((p) => !p.winter && !p.gov).slice(0, 2));
    expect(check(pick, 2045)).toBeGreaterThan(20);
    expect(SWITCH_KEYS.length).toBe(3);
  });
});

describe('同步：状态文件带上事件', () => {
  const CTX = { modelVersion: 'v-test', modelFingerprint: 'v-test-00000000', syncedThrough: '2027-09-01', seed: SEED };
  const EVENTS = [ev('govStart', '2027-06-01')];
  const roundTrip = (s: SyncState): SyncState => parseSyncState(JSON.parse(serializeSyncState(s)));

  it('往返不变；下次用上次的事件和截止日重算，自检通过', () => {
    const first = runSync(ens, [R1, R2], null, { ...CTX, events: EVENTS });
    expect(first.hardError).toBe(false);
    expect(first.events.now!.terms.map((t) => `${t.kind}:${t.type}`)).toEqual([
      'winterStart:notHappened', 'govStart:happened', 'AR:notHappened', 'AGI:notHappened', 'COG50:notHappened',
    ]);
    const prev = roundTrip(first.nextState);
    expect(serializeSyncState(prev)).toBe(serializeSyncState(first.nextState));
    expect(prev.eventLikelihood).toEqual({ asOf: '2027-09-01', events: EVENTS });
    // 本周：截止日往后挪了一周、又多一件事件
    const second = runSync(ens, [R1, R2], prev, { ...CTX, syncedThrough: '2027-09-08', events: [...EVENTS, ev('winterStart', '2027-09-05')] });
    expect(second.hardError).toBe(false);
    expect(second.selfCheck.ran).toBe(true);
    expect(second.selfCheck.mismatches).toEqual([]);
    expect(second.previous!.events).toEqual({ asOf: '2027-09-01', count: 1 });
    expect(second.events.old!.terms.length).toBe(first.events.now!.terms.length);
    expect(second.events.now!.terms.find((t) => t.kind === 'winterEnd')?.type).toBe('notHappened');
    expect(second.alerts.filter((a) => a.kind === 'eventChanged' || a.kind === 'eventRemoved')).toEqual([]);
    // 事件变了、没了：提醒，不是硬错误
    const third = runSync(ens, [R1, R2], prev, { ...CTX, syncedThrough: '2027-09-08', events: [{ ...EVENTS[0], date: '2027-05-01' }] });
    expect(third.alerts.some((a) => a.kind === 'eventChanged' && !a.hard)).toBe(true);
    const fourth = runSync(ens, [R1, R2], prev, { ...CTX, syncedThrough: '2027-09-08', events: [] });
    expect(fourth.alerts.some((a) => a.kind === 'eventRemoved' && !a.hard)).toBe(true);
  });

  it('旧格式（schema 1，没有事件）照读，按“没有事件项”重算，自检通过', () => {
    const legacy = runSync(ens, [R1], null, { ...CTX, syncedThrough: '2026-12-12' }).nextState;
    const old: SyncState = roundTrip({ ...legacy, schemaVersion: 1 });
    expect(old.eventLikelihood).toBeUndefined();
    const r = runSync(ens, [R1], old, { ...CTX, syncedThrough: '2026-12-19', events: [] });
    expect(r.previous!.events).toBeNull();
    expect(r.selfCheck.ran).toBe(true);
    expect(r.selfCheck.mismatches).toEqual([]);
    expect(r.hardError).toBe(false);
    expect(() => parseSyncState({ ...JSON.parse(serializeSyncState(r.nextState)), schemaVersion: 1 })).toThrow();   // schema 1 不该有事件
  });

  it('事件校验没过是硬错误，不进任何计算', () => {
    const r = runSync(ens, [], null, { ...CTX, events: [ev('AR', '2027-12-01')] });   // 晚于截止日
    expect(r.hardError).toBe(true);
    expect(r.alerts.some((a) => a.kind === 'invalidEvent' && a.hard)).toBe(true);
    expect(r.nextState.eventLikelihood!.events).toEqual([]);
  });

  it('读数分位的条件权重：日期严格早于读数的事件，加上截至读数时刻未发生', () => {
    const asOf = '2028-06-01', events = [ev('govStart', '2027-08-01')];
    // 两条不同的量：不在同一条误差链上，分位不以链为条件（链的条件分位另有测试）
    const early = reading({ id: 'e-early', quantity: 'eciFrontier', t: 2027.5, value: 178, ci95: [174, 182] });
    const late = reading({ id: 'h-late', quantity: 'horizonHours', t: 2028.2, value: 400, ci95: [150, 1100] });
    const r = runSync(ens, [early, late], null, { ...CTX, syncedThrough: asOf, events });
    const cases: [Observation, Observation[]][] = [[early, []], [late, [early]]];
    for (const [obs, earlier] of cases) {
      const base = eventLikelihoodBefore(ens, events, obs.t, asOf);
      const c = calibrate(ens, earlier, base.lik);
      // 两条都是公开能力读数：分位对 (世界线, β 节点) 一起加权（发布滞后，v1.5.1）
      const want = predictiveQuantile(ens, obs, c.weights, null, RELEASE_LAG, nodeWeightsOf(c, RELEASE_LAG));
      expect(r.rows.find((x) => x.obs.id === obs.id)!.pit).toBe(want.pit);
    }
    // 读数在事件之前：监管减速按“截至读数时刻未发生”；之后：按发生了
    expect(eventLikelihoodBefore(ens, events, early.t, asOf).terms.find((t) => t.kind === 'govStart')).toMatchObject({ type: 'notHappened', t: early.t });
    expect(eventLikelihoodBefore(ens, events, late.t, asOf).terms.find((t) => t.kind === 'govStart')?.type).toBe('happened');
  });
});
