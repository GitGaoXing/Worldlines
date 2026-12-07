// M5 地基（F5）的骨架测试：存档 6 → 7（fixture）、在线 = 离线 = 重放（含新切片，阶段四）、新切片的 initX 不读世界线参数、
// 复制引擎的公开后验与暴力数值积分一致、一轮复制的账、按种的信号噪声倍数、新随机流、新切片的不变量（I-9 至 I-15）、
// 流速倍数与离线上限、揭晓后时间不能推进、新行动与新决策的桩、阶段四至六的门槛读数、信息边界（隐藏量只在两处读）。
// 一波各包在自己的测试文件里补具体行为。
//
// fixture（tests/fixtures/）由地基包生成，之后不要重新生成（记的是旧版本代码的结果）：
// - save-v6-phase4.json：M4 收尾时的代码（第 6 版，提交 a11cfce），参考世界线、种子 1、默认策略，跑到刚进入阶段四时存档
//   （生成脚本见 M5 F5 的交付）。

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BASE_DAYS_PER_MINUTE, DAYS_PER_WEEK, DAYS_PER_YEAR, DEFECT_BASE, FINAL_COMPUTE_W, FINAL_KARDASHEV, OFFLINE_MAX_BASE_MINUTES, OFFLINE_MAX_DAYS,
  PACE_SCALE_MAX, PACE_SCALE_MIN, PHASE_SPEED_FACTOR, REPL_CYCLE_LOG_SD, REPL_FIRST_CYCLE_MULT, REPL_OBS_CAP, REPL_POSTERIOR_T_MAX_YEARS,
  REPL_POSTERIOR_T_MIN_YEARS, REPL_YIELD, SYMBIOSIS_WINDOW_WEEKS, VERIFY_CYCLE_MULT, VERIFY_DEFECT_MULT, DEEPSPACE_CYCLE_MULT_BY_AUTONOMY,
  TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL,
} from '../src/data/balance';
import { PRIORS, type WorldParams } from '../src/data/priors';
import { TECH_BONUS_KEYS, TECH_EFFECT_KEYS, TECH_FLAGS, TECH_NODES } from '../src/data/tech';
import { applyAction, DECISION_HANDLERS, validateShape, type Action, type ActionLogEntry } from '../src/sim/actions';
import { initBelt, checkBeltInvariants } from '../src/sim/belt';
import { brainChipsWithinLimit, chipMaxTempK, checkBrainInvariants, deepSpaceComputeW, deepSpaceLeasedFlops, initBrain } from '../src/sim/brain';
import { isWorldStepDay } from '../src/sim/calendar';
import { M5_DECISION_KINDS, openDecision, stubDecisionDraft, type Decision } from '../src/sim/events';
import { checkInvariants, findJsonHazard } from '../src/sim/invariants';
import { checkRunInvariants, initRun, INSTRUMENT_IDS, PRESET_IDS } from '../src/sim/meta';
import {
  DELEGATION_DOMAINS, domainSlotsAt, domainUnavailableReason, emptyExposureWeeks, exposureWindowMean, recordExposureWeek,
} from '../src/sim/oversight';
import { daysForMinutes, daysPerMinute, minutesForDays } from '../src/sim/pacing';
import { phaseComplete, phaseThresholds } from '../src/sim/phases';
import { hohmannHalfPeriodDays, kardashevPowerW, shellRadiusAu, shellTempK } from '../src/sim/physics';
import { defaultPolicy } from '../src/sim/policy';
import { createStreams, deriveStreamSeed, gaussian, STREAM_IDS } from '../src/sim/random';
import {
  addPendingSeeds, checkReplicationInvariants, clearDefects, currentPosterior, cycleBaseDaysFromTeff, cycleDueToday, cyclePredictiveP, finishCycle,
  fleetPublicView, initReplication, knownMultOf, paceScaleFromPosterior, paramPosteriorP, priorGrid, removeFleetKg, replicationGrid, scaleDefects,
  replicationPosterior, startCycle, type CycleInputs, type CycleObs,
} from '../src/sim/replication';
import { Z95 } from '../src/sim/rng';
import { techCacheFor, techNode } from '../src/sim/tech';
import { makeSignalReading, questionKind, signalNoiseMultiplier, signalNoiseMultipliers, SIGNAL_KINDS, type ForecastQuestion, type SignalKind } from '../src/sim/signals';
import { cloneState, createInitialState, SCHEMA_VERSION, type GameState, type InitContext } from '../src/sim/state';
import { checkSwarmInvariants, initSwarm } from '../src/sim/swarm';
import { advance, replay, RunEndedError, stepDayInPlace } from '../src/sim/tick';
import { deserializeState, serializeState } from '../src/save/codec';
import { advanceOffline, offlineDaysPerMinute, offlineMaxDays } from '../src/save/offline';

type J = Record<string, any>;

const json = (x: unknown): string => JSON.stringify(x);
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

/** 答掉所有待决决策（默认选项）。 */
function answerAll(s: GameState): void {
  while (s.events.pending) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
}

function started(seed: number): GameState {
  const s = createInitialState(seed);
  answerAll(s);
  return s;
}

/** 旧状态 a 里的每个叶子在新状态 b 里原样存在；返回不同的路径（b 里新加的键不算）。 */
function carriedOverDiff(a: unknown, b: unknown, path = '', out: string[] = []): string[] {
  if (a !== null && typeof a === 'object' && !Array.isArray(a)) {
    if (b === null || typeof b !== 'object' || Array.isArray(b)) { out.push(path); return out; }
    for (const k of Object.keys(a as J)) carriedOverDiff((a as J)[k], (b as J)[k], path ? `${path}.${k}` : k, out);
    return out;
  }
  if (json(a) !== json(b)) out.push(path);
  return out;
}

// ============================================================================
// 存档 6 → 7
// ============================================================================

describe('M5 地基：存档 6 → 7（fixture：参考线种子 1，刚进入阶段四）', () => {
  const v6Text = fixture('save-v6-phase4.json');
  const v6 = JSON.parse(v6Text) as { schema: number; state: J };

  it('读成第 7 版：旧字段原样（科技缓存的旧键值不变）、新切片取初值、监督与随机流补齐；键的顺序与新开局相同；不变量成立，再跑 364 天全程成立', () => {
    expect(SCHEMA_VERSION).toBe(7);
    expect(v6.schema).toBe(6);
    expect(v6.state.phase.current).toBe(4);
    const r = deserializeState(v6Text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.migratedFrom).toBe(6);
    const m = r.state;
    expect(m.schema).toBe(7);
    expect(findJsonHazard(m)).toBeNull();
    // ① 存档里有的字段原样（版本号除外）
    // M5 D5a：安全节点的效果从 alignmentRiskRate 挪到 safetyResearch（对齐追赶速度 k），迁移按当前节点表重算科技缓存，这两个键跟着变
    expect(carriedOverDiff(v6.state, JSON.parse(json(m)))).toEqual(['schema', 'tech.effects.alignmentRiskRate', 'tech.effects.safetyResearch']);
    // ② 新切片 = 当前代码的初值（initX 不读参数；run 是空 loadout 的第 1 局）
    expect(m.replication).toEqual(initReplication());
    expect(m.replication.post).toBeNull();
    expect(m.replication.paceScale).toBe(paceScaleFromPosterior(priorGrid().summary));
    expect(m.belt).toEqual(initBelt());
    expect(m.swarm).toEqual(initSwarm());
    expect(m.brain).toEqual(initBrain());
    expect(m.run).toEqual(initRun());
    expect(m.rng.replication).toBe(deriveStreamSeed(1, 'replication'));
    const o = m.oversight;
    expect(o.delegations.deepSpace).toEqual({ autonomy: 0, sinceDay: null, lastRunDay: null });
    expect([o.alignmentOOM, o.capabilityOOM, o.capabilityGrowthOOMPerYear, o.exposureShare, o.worstYearShare, o.brinkArmed, o.stallUntilDay])
      .toEqual([0, 0, 0, 0, 0, true, {}]);
    expect(o.exposureWeeks).toEqual(emptyExposureWeeks());
    // 科技缓存：新键齐全（旧键的值见 ①）
    expect(Object.keys(m.tech.effects).sort()).toEqual([...TECH_EFFECT_KEYS].sort());
    expect(Object.keys(m.tech.bonuses).sort()).toEqual([...TECH_BONUS_KEYS].sort());
    expect(Object.keys(m.tech.flags).sort()).toEqual([...TECH_FLAGS].sort());
    // 问题的 kind 不写，读作里程碑题
    for (const q of m.signals.questions as ForecastQuestion[]) {
      expect('kind' in q).toBe(false);
      expect(questionKind(q)).toBe('milestone');
    }
    // 形状：顶层与新字段的键、顺序与新开局相同
    const fresh = createInitialState(1, { worldLine: 'reference' });
    expect(Object.keys(m)).toEqual(Object.keys(fresh));
    expect(Object.keys(m.oversight).sort()).toEqual(Object.keys(fresh.oversight).sort());
    expect(Object.keys(m.oversight.delegations)).toEqual([...DELEGATION_DOMAINS]);
    expect(Object.keys(m.rng)).toEqual([...STREAM_IDS]);
    checkInvariants(m);
    // 再存再读：不再迁移，逐位相同
    const again = deserializeState(serializeState(m));
    expect(again.ok && again.migratedFrom === null && json(again.state) === json(m)).toBe(true);
    const day0 = m.day;
    const res = advance(m, DAYS_PER_YEAR, { policy: defaultPolicy, ctx: { checkInvariants: true } });
    expect(res.stoppedBy).toBe('days');
    expect(m.day).toBe(day0 + DAYS_PER_YEAR);
    expect(m.phase.current).toBe(4);
    expect(findJsonHazard(m)).toBeNull();
  });
});

// ============================================================================
// 在线 = 离线 = 重放（阶段四，含新切片）
// ============================================================================

describe('M5 地基：阶段四的在线、离线、重放逐位相同（含新切片）', () => {
  const load = (): GameState => {
    const r = deserializeState(fixture('save-v6-phase4.json'));
    if (!r.ok) throw new Error(r.error);
    answerAll(r.state);
    return r.state;
  };

  it('离线推进（阶段四按 paceScale 折算、上限 = 3 个基础分钟 × paceScale）与在线逐日跑到同一时刻 JSON 全等，与重放也全等', () => {
    const base = load();
    expect(base.phase.current).toBe(4);
    const pace = base.replication.paceScale;
    const max = offlineMaxDays(base);
    expect(max).toBe(Math.round(daysForMinutes(OFFLINE_MAX_BASE_MINUTES, 4, pace)));
    expect(max).toBeGreaterThan(Math.round(daysForMinutes(OFFLINE_MAX_BASE_MINUTES, 4)));
    const off = cloneState(base), on = cloneState(base);
    const ms = ((max + 0.5) / daysPerMinute(4, 1, pace)) * 60_000;
    const log: ActionLogEntry[] = [];
    let total = 0;
    // 几轮“离线到下一个决策 → 两边按默认选项答掉”，直到补够一次上限的天数
    for (let round = 0; round < 12 && total < max; round++) {
      const rep = advanceOffline(off, ms);
      expect(rep.daysPerMinute).toBe(offlineDaysPerMinute(4, pace));
      expect([rep.maxDays, rep.daysRequested]).toEqual([max, max]);
      let n = 0;
      while (n < rep.daysRequested) {
        const r = advance(on, 1);
        if (r.daysStepped === 0) break;
        n += r.daysStepped;
      }
      expect(n).toBe(rep.daysStepped);
      expect(json(on)).toBe(json(off));
      total += rep.daysStepped;
      while (off.events.pending) {
        const a = { type: 'answerDecision', decisionId: off.events.pending.id, optionId: off.events.pending.defaultOptionId } as const;
        log.push({ day: off.day, action: a });
        expect(applyAction(off, a).ok).toBe(true);
        expect(applyAction(on, a).ok).toBe(true);
      }
    }
    expect(total).toBeGreaterThanOrEqual(max);
    // 重放到同一天（replay 不执行最后那天的行动：补上当天答掉的决策）
    const re = replay(base, log, off.day);
    for (const e of log) if (e.day === off.day) expect(applyAction(re, e.action).ok).toBe(true);
    expect(json(re)).toBe(json(off));
  });

  it('默认策略在线跑 200 天（记行动日志），按日志重放到同一天 JSON 全等；新切片在地基里停在初值（看不住占比的窗口照常记）', () => {
    const base = load();
    const s = cloneState(base);
    const log: ActionLogEntry[] = [];
    expect(advance(s, 200, { policy: defaultPolicy, log }).daysStepped).toBe(200);
    expect(json(replay(base, log, s.day))).toBe(json(s));
    // run.sidekick.lastSnapDay 由 D5c 的配角计数维护（记最近一次见到的季度快照日），不再停在初值
    expect([s.replication, s.belt, s.swarm, s.brain, { ...s.run, sidekick: { ...s.run.sidekick, lastSnapDay: base.run.sidekick.lastSnapDay } }])
      .toEqual([base.replication, base.belt, base.swarm, base.brain, base.run]);
    expect(s.rng.replication).toBe(base.rng.replication);
  });
});

// ============================================================================
// initX、随机流
// ============================================================================

describe('M5 地基：新切片的初值与随机流', () => {
  it('新切片的 initX 不读 ctx.params、不抽随机数；换种子、换世界线、换参数，初值都一样', () => {
    const s = createInitialState(7, { worldLine: 'sampled' });
    const trap = new Proxy({} as WorldParams, {
      get: (_t, k) => { throw new Error(`initX 读了 ctx.params.${String(k)}`); },
      has: (_t, k) => { throw new Error(`initX 查了 ctx.params 里有没有 ${String(k)}`); },
      ownKeys: () => { throw new Error('initX 枚举了 ctx.params'); },
    });
    const rng = { ...s.rng };
    const ctx: InitContext = { rng, params: trap, reading: s.world.reading };
    expect(initReplication(ctx)).toEqual(s.replication);
    expect(initBelt(ctx)).toEqual(s.belt);
    expect(initSwarm(ctx)).toEqual(s.swarm);
    expect(initBrain(ctx)).toEqual(s.brain);
    expect(rng).toEqual(s.rng);
    const a = createInitialState(8, { worldLine: 'reference', paramsOverride: { Tsp: 0.1, Tfloor: 0.03 } });
    const b = createInitialState(9, { worldLine: 'reference', paramsOverride: { Tsp: 2, Tfloor: 0.5 } });
    for (const x of [a, b]) expect([x.replication, x.belt, x.swarm, x.brain, x.run]).toEqual([s.replication, s.belt, s.swarm, s.brain, s.run]);
  });

  it('开局的 run：只留已知的预案与仪器（去重、保持顺序），第几局与局 id 照传；不给就是空 loadout 的第 1 局', () => {
    expect(createInitialState(1).run).toEqual(initRun());
    const s = createInitialState(1, {
      loadout: { presets: ['earlyPower', 'nope' as never, 'earlyPower', 'boardMandate'], instruments: ['marketIntel'], start: 'std2027' },
      runId: 'r-1', runIndex: 3,
    });
    expect(s.run.loadout).toEqual({ presets: ['earlyPower', 'boardMandate'], instruments: ['marketIntel'], start: 'std2027' });
    expect([s.run.id, s.run.index, s.run.over, s.run.ending, s.run.mode]).toEqual(['r-1', 3, false, null, 'normal']);
    expect(PRESET_IDS.length).toBe(5);
    expect(INSTRUMENT_IDS.length).toBe(2);
    expect(checkRunInvariants(s)).toBeNull();
  });

  it('新随机流只往后加（replication），第 6 版的 18 条流顺序与种子不变；阶段四以前没人抽它；抽它不动别的流', () => {
    const v6 = [
      'world', 'projects', 'launch', 'grid', 'signals', 'events', 'market', 'merger', 'release', 'lease', 'grokBonus', 'eta', 'tech', 'oversight',
      'orbit', 'optimus', 'lunar', 'marketShock',
    ];
    expect(STREAM_IDS.slice(0, v6.length)).toEqual(v6);
    expect(STREAM_IDS.slice(v6.length)).toEqual(['replication', 'signalsFpw']); // M5 P5：signalsFpw（每瓦算力读数的噪声）接在后面
    const r = createStreams(99);
    for (const id of STREAM_IDS) expect(r[id], id).toBe(deriveStreamSeed(99, id));
    for (const id of v6) expect(r.replication, id).not.toBe(r[id as keyof typeof r]);
    const before = { ...r };
    gaussian(r, 'replication');
    for (const id of v6) expect(r[id as keyof typeof r], id).toBe(before[id as keyof typeof before]);
    expect(r.replication).not.toBe(before.replication);
    const s = started(3);
    expect(advance(s, 500, { policy: defaultPolicy }).daysStepped).toBe(500);
    expect(s.phase.current).toBeLessThan(4);
    expect(s.rng.replication).toBe(deriveStreamSeed(3, 'replication'));
  });
});

// ============================================================================
// 公开后验
// ============================================================================

/** 独立的 Φ：erf 的泰勒级数（只在 |x| ≲ 4 上用；级数项最大约 100，抵消损失两三位）。 */
function erfTaylor(x: number): number {
  let term = x, sum = x;
  const x2 = x * x;
  for (let n = 1; n < 400; n++) {
    term *= -x2 / n;
    const add = term / (2 * n + 1);
    sum += add;
    if (Math.abs(add) < 1e-18 * Math.abs(sum)) break;
  }
  return (2 / Math.sqrt(Math.PI)) * sum;
}
const phiTaylor = (x: number): number => 0.5 * (1 + erfTaylor(x / Math.SQRT2));

/** 暴力积分：定义域上 40 万格，先验按 CDF 之差（Φ 用泰勒级数），似然在格中点逐条观测求和。 */
const BRUTE_N = 400_000;
const bruteU0 = Math.log(REPL_POSTERIOR_T_MIN_YEARS), bruteU1 = Math.log(REPL_POSTERIOR_T_MAX_YEARS);
const bruteH = (bruteU1 - bruteU0) / BRUTE_N;
let brutePrior: Float64Array | null = null;
function bruteprior(): Float64Array {
  if (brutePrior !== null) return brutePrior;
  const shape = (key: string): { lnMed: number; sd: number } => {
    const p = PRIORS.find((x) => x.key === key)!;
    if (p.kind !== 'lognormal') throw new Error(key);
    return { lnMed: Math.log(p.median), sd: Math.log(p.p95 / p.p5) / (2 * Z95) };
  };
  const sp = shape('Tsp'), fl = shape('Tfloor');
  const F = new Float64Array(BRUTE_N + 1);
  for (let i = 0; i <= BRUTE_N; i++) {
    const u = bruteU0 + i * bruteH;
    F[i] = phiTaylor((u - sp.lnMed) / sp.sd) * phiTaylor((u - fl.lnMed) / fl.sd);
  }
  const mass = new Float64Array(BRUTE_N);
  for (let i = 0; i < BRUTE_N; i++) mass[i] = F[i + 1] - F[i];
  brutePrior = mass;
  return mass;
}

interface BruteResult { medianDays: number; lo80Days: number; hi80Days: number; meanLn: number; sdLn: number; cdfU: (u: number) => number }

function brutePosterior(obs: readonly CycleObs[]): BruteResult {
  const prior = bruteprior();
  const ys = obs.map((o) => Math.log(o.days / o.knownMult));
  const g = (u: number): number => Math.log(cycleBaseDaysFromTeff(Math.exp(u)));
  const ll = new Float64Array(BRUTE_N);
  let top = -Infinity;
  for (let k = 0; k < BRUTE_N; k++) {
    const gu = g(bruteU0 + (k + 0.5) * bruteH);
    let q = 0;
    for (const y of ys) q += (y - gu) * (y - gu);
    ll[k] = -q / (2 * REPL_CYCLE_LOG_SD * REPL_CYCLE_LOG_SD);
    if (ll[k] > top) top = ll[k];
  }
  const w = new Float64Array(BRUTE_N);
  let z = 0;
  for (let k = 0; k < BRUTE_N; k++) { w[k] = prior[k] * Math.exp(ll[k] - top); z += w[k]; }
  const cum = new Float64Array(BRUTE_N + 1);
  for (let k = 0; k < BRUTE_N; k++) cum[k + 1] = cum[k] + w[k] / z;
  const qU = (p: number): number => {
    let lo = 0, hi = BRUTE_N;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= p) lo = mid; else hi = mid; }
    const f = w[lo] / z;
    return bruteU0 + bruteH * (lo + (f > 0 ? (p - cum[lo]) / f : 0.5));
  };
  const days = (p: number): number => cycleBaseDaysFromTeff(Math.exp(qU(p)));
  let mean = 0;
  for (let k = 0; k < BRUTE_N; k++) mean += (w[k] / z) * g(bruteU0 + (k + 0.5) * bruteH);
  let v = 0;
  for (let k = 0; k < BRUTE_N; k++) { const d = g(bruteU0 + (k + 0.5) * bruteH) - mean; v += (w[k] / z) * d * d; }
  const cdfU = (u: number): number => {
    const x = (u - bruteU0) / bruteH;
    if (x <= 0) return 0;
    if (x >= BRUTE_N) return 1;
    const k = Math.floor(x);
    return cum[k] + (x - k) * (w[k] / z);
  };
  return { medianDays: days(0.5), lo80Days: days(0.1), hi80Days: days(0.9), meanLn: mean, sdLn: Math.sqrt(v), cdfU };
}

/** 合成观测：T_eff = tYears，已知修正轮流取，噪声用固定的伪随机序列（测试里可以用 Math.sin）。 */
function synthObs(n: number, tYears: number, salt = 0): CycleObs[] {
  const ks = [6, 3, 1.6 * 1.1, 1, 2 * 1.3, 1.1];
  const out: CycleObs[] = [];
  for (let i = 0; i < n; i++) {
    const zz = Math.sin(12.9898 * (i + 1) + 78.233 * salt) * 1.7;
    const K = ks[i % ks.length];
    out.push({ fleet: i % 2 === 0 ? 'belt' : 'mercury', n: i + 1, startDay: 100 * i, days: Math.max(1, Math.round(cycleBaseDaysFromTeff(tYears) * K * Math.exp(REPL_CYCLE_LOG_SD * zz))), knownMult: K });
  }
  return out;
}

describe('M5 地基：复制引擎的公开后验', () => {
  const rel = (a: number, b: number): number => Math.abs(a - b) / Math.abs(b);
  const cases: Array<[string, CycleObs[]]> = [
    ['n = 0（先验，截在定义域上）', []],
    ['n = 1', synthObs(1, 0.4, 1)],
    ['n = 4', synthObs(4, 0.25, 2)],
    ['n = 9', synthObs(9, 1.2, 3)],
    ['n = 50', synthObs(50, 0.6, 4)],
    ['n = 4，似然中心在定义域下方', [6, 3, 2, 1].map((K, i): CycleObs => ({ fleet: 'belt', n: i + 1, startDay: 0, days: 1, knownMult: K }))],
    ['n = 3，似然中心在定义域上方', [1, 1.1, 1.6].map((K, i): CycleObs => ({ fleet: 'mercury', n: i + 1, startDay: 0, days: Math.round(4000 * K), knownMult: K }))],
  ];
  for (const [name, obs] of cases) {
    it(`与暴力数值积分（40 万格、独立的 Φ）一致，相对误差 < 1e-6：${name}`, () => {
      const p = replicationPosterior(obs);
      const b = brutePosterior(obs);
      expect(p.n).toBe(obs.length);
      for (const k of ['medianDays', 'lo80Days', 'hi80Days', 'meanLn', 'sdLn'] as const) expect(rel(p[k], b[k]), k).toBeLessThan(1e-6);
      expect(p.lo80Days).toBeLessThan(p.medianDays);
      expect(p.medianDays).toBeLessThan(p.hi80Days);
      // 参数题的后验概率（网格 CDF）与暴力 CDF 一致
      const gp = replicationGrid(obs);
      for (const t of [0.05, 0.2, 0.5, 1, 3]) expect(Math.abs(paramPosteriorP(gp, t) - b.cdfU(Math.log(t))), `T < ${t}`).toBeLessThan(1e-6);
    }, 30_000);
  }

  it('先验中位约 0.54 年（设计 15.4），开局的 paceScale 是它换算的值；摘要的预测概率与网格的精确值相近；观测顺序不影响后验', () => {
    const prior = priorGrid().summary;
    expect(prior.medianDays / DAYS_PER_YEAR).toBeCloseTo(0.541, 2);
    const s = createInitialState(1);
    expect(s.replication.paceScale).toBe(paceScaleFromPosterior(prior));
    expect(s.replication.paceScale).toBeGreaterThan(1.05);
    expect(s.replication.paceScale).toBeLessThan(1.12);
    expect(currentPosterior(s)).toEqual(prior);
    const obs = synthObs(9, 0.3, 5);
    const gp = replicationGrid(obs);
    for (const X of [40, 120, 400]) expect(Math.abs(cyclePredictiveP(gp, 2, X) - cyclePredictiveP(gp.summary, 2, X)), `X = ${X}`).toBeLessThan(0.02);
    expect(cyclePredictiveP(gp, 2, 0.5)).toBe(0);
    const rev = obs.slice().reverse();
    expect(replicationPosterior(rev).medianDays).toBeCloseTo(replicationPosterior(obs).medianDays, 9);
    // paceScale 夹在 [MIN, MAX]
    expect(paceScaleFromPosterior({ ...prior, medianDays: 1 })).toBe(PACE_SCALE_MIN);
    expect(paceScaleFromPosterior({ ...prior, medianDays: 1e6 })).toBe(PACE_SCALE_MAX);
  });
});

// ============================================================================
// 一轮复制的账
// ============================================================================

describe('M5 地基：复制引擎一轮的账', () => {
  const inputs: CycleInputs = { autonomy: 0, powerFactor: 1, heatMult: 1, matterMult: 1, vitaminsKg: 5 };

  it('开一轮：并入种子、锁定设置与已知修正（每项 ≥ 1）、恰好抽一个高斯；结束：新工厂、缺陷、观测、后验与 paceScale；不变量全程成立', () => {
    const s = createInitialState(5, { worldLine: 'reference' });
    const f = s.belt.fleet;
    expect(startCycle(s, f, 'belt', inputs)).toBeNull(); // 没有工厂：不开、不抽
    expect(s.rng.replication).toBe(deriveStreamSeed(5, 'replication'));
    addPendingSeeds(f, 1000);
    addPendingSeeds(f, -3);
    expect(f.pendingKg).toBe(1000);
    s.day = 2000;
    const rng = { ...s.rng };
    const z = gaussian(rng, 'replication');
    const c = startCycle(s, f, 'belt', inputs)!;
    expect(c).not.toBeNull();
    expect(s.rng).toEqual(rng); // 恰好一个高斯，别的流不动
    expect(c.parts).toEqual({ autonomy: DEEPSPACE_CYCLE_MULT_BY_AUTONOMY[0], verify: VERIFY_CYCLE_MULT[0], power: 1, site: REPL_FIRST_CYCLE_MULT, heat: 1, matter: 1 });
    expect(c.knownMult).toBe(knownMultOf(c.parts));
    const tDays = Math.max(s.world.params.Tsp, s.world.params.Tfloor) * DAYS_PER_YEAR;
    expect(c.endDay - c.startDay).toBe(Math.max(1, Math.round(tDays * c.knownMult * Math.exp(REPL_CYCLE_LOG_SD * z))));
    expect([f.fleetKg, f.pendingKg, f.siteFresh, c.inputKg, c.vitaminsKg, c.n]).toEqual([1000, 0, false, 1000, 5, 1]);
    expect(checkReplicationInvariants(s)).toBeNull();
    expect(startCycle(s, f, 'belt', inputs)).toBeNull(); // 已在跑
    // 公开视图不含结束日
    expect(json(fleetPublicView(s, f))).not.toContain('endDay');
    expect(fleetPublicView(s, f).cycle!.elapsedDays).toBe(0);
    // 到期前不结束
    s.day = c.endDay - 1;
    expect(cycleDueToday(s, f)).toBe(false);
    s.day = c.endDay;
    expect(cycleDueToday(s, f)).toBe(true);
    const r = finishCycle(s, f, 'belt')!;
    const eps = DEFECT_BASE * VERIFY_DEFECT_MULT[0] * 1 * 1;
    expect(r.newKg).toBe(1000 * 1 * REPL_YIELD);
    expect(r.productInputKg).toBe(0);
    expect(r.defectAdded).toBe(eps);
    expect(f.fleetKg).toBe(1000 + r.newKg);
    expect(f.defectShare).toBeCloseTo((eps * r.newKg) / (1000 + r.newKg), 15);
    expect(r.obs).toEqual({ fleet: 'belt', n: 1, startDay: 2000, days: c.endDay - c.startDay, knownMult: c.knownMult });
    expect(s.replication.obs).toEqual([r.obs]);
    expect(s.replication.post).toEqual(replicationPosterior([r.obs]));
    expect(s.replication.paceScale).toBe(paceScaleFromPosterior(s.replication.post!));
    expect([f.cycle, f.cyclesDone]).toEqual([null, 1]);
    expect(checkReplicationInvariants(s)).toBeNull();
    expect(finishCycle(s, f, 'belt')).toBeNull();
    // 第二轮：半复制、全检、送电系数 0.5、自主档 2；带缺陷的产出打折
    f.share = 0.5;
    f.verify = 2;
    addPendingSeeds(f, 500);
    const K0 = f.fleetKg, d0 = f.defectShare;
    const c2 = startCycle(s, f, 'belt', { ...inputs, autonomy: 2, powerFactor: 0.5 })!;
    expect(f.fleetKg).toBe(K0 + 500);
    expect(f.defectShare).toBeCloseTo((d0 * K0) / (K0 + 500), 15);
    expect(c2.parts.site).toBe(1);
    expect(c2.parts.verify).toBe(VERIFY_CYCLE_MULT[2]);
    expect(c2.parts.autonomy).toBe(DEEPSPACE_CYCLE_MULT_BY_AUTONOMY[2]);
    expect(c2.parts.power).toBeGreaterThan(1);
    for (const v of Object.values(c2.parts)) expect(v).toBeGreaterThanOrEqual(1);
    s.day = c2.endDay;
    const K1 = f.fleetKg, d1 = f.defectShare;
    const r2 = finishCycle(s, f, 'belt', 0.8)!;
    // 新账（W-13）：坏工厂也复制，newKg 是全部后代 K·s·Y·om；产品只来自好工厂 K(1 − d)·om·(1 − s)
    expect(r2.newKg).toBeCloseTo(K1 * 0.5 * REPL_YIELD * 0.8, 9);
    expect(r2.productInputKg).toBeCloseTo(K1 * (1 - d1) * 0.8 * 0.5, 9);
    expect(r2.defectAdded).toBeCloseTo(DEFECT_BASE * VERIFY_DEFECT_MULT[2] * (1 + 2 * d1) * 0.5, 15);
    expect(s.replication.obs.length).toBe(2);
    expect(checkReplicationInvariants(s)).toBeNull();
    // 清除缺陷与回收
    const k2 = f.fleetKg, d2 = f.defectShare;
    const lost = clearDefects(s, f);
    expect(lost).toBe(k2 * d2);
    expect([f.fleetKg, f.defectShare]).toEqual([k2 - lost, 0]);
    expect(removeFleetKg(s, f, 100)).toBe(100);
    expect(removeFleetKg(s, f, 1e12)).toBe(k2 - lost - 100);
    expect(removeFleetKg(s, f, 5)).toBe(0);
    expect(f.fleetKg).toBe(0);
    expect(checkReplicationInvariants(s)).toBeNull(); // （s.day 是手拨的，整体不变量里的日历一项对不上，只查复制引擎）
  });

  it('观测最多 REPL_OBS_CAP 条（丢最旧的），I-15 按上限比', () => {
    const s = createInitialState(6, { worldLine: 'reference' });
    const f = s.swarm.fleet;
    addPendingSeeds(f, 10);
    for (let i = 0; i < REPL_OBS_CAP + 3; i++) {
      const c = startCycle(s, f, 'mercury', inputs)!;
      s.day = c.endDay;
      finishCycle(s, f, 'mercury');
    }
    expect(s.replication.obs.length).toBe(REPL_OBS_CAP);
    expect(s.replication.obs[0].n).toBe(4);
    expect(checkReplicationInvariants(s)).toBeNull();
  });
});

// ============================================================================
// 不变量
// ============================================================================

describe('M5 地基：新切片的不变量（I-9 至 I-15）', () => {
  const fresh = (): GameState => createInitialState(2);

  it('新开局与默认策略玩 400 天全程成立', () => {
    const s = started(2);
    checkInvariants(s);
    expect(advance(s, 400, { policy: defaultPolicy, ctx: { checkInvariants: true } }).daysStepped).toBe(400);
  });

  it('改坏一处就报：I-9 舰队绕过改写接口、I-10 已知修正 < 1、I-11 截获超过太阳光度、I-12 水星质量账、I-13 窗口、I-14 揭晓无结局、I-15 观测条数', () => {
    let s = fresh();
    s.belt.fleet.fleetKg = 5;
    expect(checkReplicationInvariants(s)).toContain('I-9');
    expect(() => checkInvariants(s)).toThrow(/I-9/);

    s = fresh();
    addPendingSeeds(s.belt.fleet, 10);
    const c = startCycle(s, s.belt.fleet, 'belt', { autonomy: 3, powerFactor: 1, heatMult: 1, matterMult: 1, vitaminsKg: 0 })!;
    c.parts.heat = 0.9;
    expect(checkReplicationInvariants(s)).toContain('I-10');

    s = fresh();
    s.replication.obs.push({ fleet: 'belt', n: 1, startDay: 0, days: 3, knownMult: 1 });
    expect(checkReplicationInvariants(s)).toContain('I-15');

    s = fresh();
    s.swarm.metrics.capturedW = 1e30;
    expect(checkSwarmInvariants(s)).toContain('I-11');
    s = fresh();
    s.swarm.minedKg = 10;
    expect(checkSwarmInvariants(s)).toContain('I-12');
    s.swarm.ledger.productKg = 10;
    expect(checkSwarmInvariants(s)).toBeNull();

    s = fresh();
    s.brain.metrics.computeW = 5;
    expect(checkBrainInvariants(s)).toContain('I-11');

    s = fresh();
    s.oversight.exposureWeeks.pop();
    expect(() => checkInvariants(s)).toThrow(/I-13/);

    s = fresh();
    s.run.over = true;
    expect(checkRunInvariants(s)).toContain('I-14');
    s.run.ending = { kind: 'dyson', day: s.day, phase: 6, kCompute: 2, reason: '测试' };
    expect(checkRunInvariants(s)).toBeNull();
    s.run.mode = 'spectator';
    expect(checkRunInvariants(s)).toContain('I-14');

    s = fresh();
    s.belt.split.local = 0.5;
    expect(checkBeltInvariants(s)).toContain('份额之和');
    s = fresh();
    s.brain.layers = [1, 2, 3, 4, 5].map(() => ({ tempK: 300, radiusAu: 1, areaM2: 1, massKg: 1 }));
    expect(checkBrainInvariants(s)).toContain('超过上限');
  });

  it('看不住占比的 52 周窗口：每天按 share / 7 记进本周格、周首清零，世界层周步那天更新最差一年；隔 52 周回到同一格', () => {
    const s = createInitialState(2);
    expect(s.oversight.exposureWeeks.length).toBe(SYMBIOSIS_WINDOW_WEEKS);
    const w0 = 10 * DAYS_PER_WEEK;
    for (let d = w0; d < w0 + DAYS_PER_WEEK; d++) {
      s.day = d;
      recordExposureWeek(s, 0.5);
      if (d < w0 + DAYS_PER_WEEK - 1) expect(isWorldStepDay(d)).toBe(false);
    }
    expect(isWorldStepDay(w0 + DAYS_PER_WEEK - 1)).toBe(true);
    expect(s.oversight.exposureWeeks[10]).toBeCloseTo(0.5, 15);
    expect(s.oversight.exposureShare).toBe(0.5);
    expect(exposureWindowMean(s)).toBeCloseTo(0.5 / SYMBIOSIS_WINDOW_WEEKS, 15);
    expect(s.oversight.worstYearShare).toBe(exposureWindowMean(s));
    // 52 周后同一格：周首清零
    s.day = w0 + SYMBIOSIS_WINDOW_WEEKS * DAYS_PER_WEEK;
    recordExposureWeek(s, 0);
    expect(s.oversight.exposureWeeks[10]).toBe(0);
    expect(s.oversight.worstYearShare).toBeCloseTo(0.5 / SYMBIOSIS_WINDOW_WEEKS, 15); // 最差一年不回落
    // 超出 [0, 1] 的输入夹住
    recordExposureWeek(s, 7);
    expect(s.oversight.exposureShare).toBe(1);
  });
});

// ============================================================================
// 信号：按种的噪声倍数
// ============================================================================

describe('M5 地基：按种的信号噪声倍数', () => {
  it('仪器的倍数（地基恒为 1）乘进去后，按种的表与共用倍数逐位相同；读数与随机流逐位相同', () => {
    const s = started(4);
    const m = signalNoiseMultiplier(s);
    const per = signalNoiseMultipliers(s);
    for (const k of SIGNAL_KINDS) expect(per[k], k).toBe(m);
    const truth = {} as Record<SignalKind, number>;
    SIGNAL_KINDS.forEach((k, i) => { truth[k] = 1.5 + i; });
    const a = createStreams(11), b = createStreams(11);
    const ra = makeSignalReading(a, 10, 2027.1, truth, m);
    const rb = makeSignalReading(b, 10, 2027.1, truth, per);
    expect(json(rb)).toBe(json(ra));
    expect(b).toEqual(a);
  });
});

// ============================================================================
// 流速、离线、揭晓
// ============================================================================

describe('M5 地基：流速倍数、离线上限、揭晓', () => {
  it('paceScale 只在阶段四以后乘；不传时与 M4 逐位相同', () => {
    for (let p = 1; p <= 6; p++) {
      const pf = PHASE_SPEED_FACTOR[p - 1];
      expect(daysPerMinute(p, 1, 1), `阶段 ${p}`).toBe(daysPerMinute(p));
      expect(daysPerMinute(p, 2, 2.5), `阶段 ${p}`).toBe(BASE_DAYS_PER_MINUTE * 2 * pf * (p >= 4 ? 2.5 : 1));
      expect(minutesForDays(100, p, 2.5)).toBe(100 / daysPerMinute(p, 1, 2.5));
      expect(daysForMinutes(3, p, 2.5)).toBe(3 * daysPerMinute(p, 1, 2.5));
    }
  });

  it('离线上限 = 3 个基础分钟：阶段一、二 91 天，阶段三 182 天，阶段四以后乘 paceScale', () => {
    const s = createInitialState(1);
    const at = (phase: number, pace = s.replication.paceScale): number => {
      s.phase.current = phase;
      s.replication.paceScale = pace;
      return offlineMaxDays(s);
    };
    expect(at(1)).toBe(OFFLINE_MAX_DAYS);
    expect(at(2)).toBe(OFFLINE_MAX_DAYS);
    expect(at(3)).toBe(182);
    expect(at(4, 1)).toBe(273);
    expect(at(4, 2)).toBe(546);
    expect(at(6, 4)).toBe(Math.round(OFFLINE_MAX_BASE_MINUTES * BASE_DAYS_PER_MINUTE * PHASE_SPEED_FACTOR[5] * 4));
    expect(offlineDaysPerMinute(3, 4)).toBe(offlineDaysPerMinute(3));
    expect(offlineDaysPerMinute(4, 2)).toBe(daysPerMinute(4) * 2);
  });

  it('揭晓之后：advance 返回 ended、一天都不推进；stepDayInPlace 抛 RunEndedError；离线不推进、不退还', () => {
    const s = started(2);
    s.run.ending = { kind: 'sidekick', day: s.day, phase: 1, kCompute: 0, reason: '测试' };
    s.run.over = true;
    const day = s.day;
    expect(advance(s, 30, { policy: defaultPolicy })).toEqual({ daysStepped: 0, stoppedBy: 'ended' });
    expect(() => stepDayInPlace(s)).toThrow(RunEndedError);
    const rep = advanceOffline(s, 3_600_000);
    expect([rep.stoppedBy, rep.daysStepped, rep.leftoverMs]).toEqual(['ended', 0, 0]);
    expect(s.day).toBe(day);
  });
});

// ============================================================================
// 行动、决策、门槛、委托
// ============================================================================

describe('M5 地基：新行动、新决策、阶段四至六的门槛、深空作业的委托', () => {
  const actions: Action[] = [
    { type: 'launchBeltSeeds', kg: 1000, route: 'hohmann' },
    { type: 'orderVitamins', kg: 10, route: 'fast' },
    { type: 'setFleetPlan', fleet: 'belt', share: 0.5, verify: 1 },
    { type: 'setFleetPlan', fleet: 'mercury', share: 0.7, verify: 2 },
    { type: 'setBeltSplit', fab: 0.2, local: 0.3, inner: 0.2, chips: 0.1, mercurySeeds: 0.2 },
    { type: 'setBeamPower', w: 1e9 },
    { type: 'launchMercurySeeds', kg: 1000, from: 'inner' },
    { type: 'setSwarmSplit', collectors: 0.5, compute: 0.5, layers: 0 },
    { type: 'setStormPolicy', policy: 'ride' },
    { type: 'setLayerPlan', tempsK: [1200, 600, 300] },
    { type: 'recycleFleet', kg: 100 },
    { type: 'endRun' },
  ];

  it('形状校验：合法的通过，不合法的拒绝', () => {
    for (const a of actions) expect(validateShape(a), a.type).toBeNull();
    const bad: unknown[] = [
      { type: 'launchBeltSeeds', kg: 0, route: 'hohmann' },
      { type: 'orderVitamins', kg: 5, route: 'warp' },
      { type: 'setFleetPlan', fleet: 'moon', share: 0.5, verify: 1 },
      { type: 'setFleetPlan', fleet: 'belt', share: 1.5, verify: 1 },
      { type: 'setFleetPlan', fleet: 'belt', share: 0.5, verify: 3 },
      { type: 'setBeltSplit', fab: 0.2, local: 0.3, inner: 0.2, chips: 0.1, mercurySeeds: 0.1 },
      { type: 'setBeamPower', w: -1 },
      { type: 'launchMercurySeeds', kg: 10, from: 'moon' },
      { type: 'setSwarmSplit', collectors: 0.5, compute: 0.4, layers: 0 },
      { type: 'setStormPolicy', policy: 'pray' },
      { type: 'setLayerPlan', tempsK: [300, 600] },
      { type: 'setLayerPlan', tempsK: [1000, 800, 600, 400, 200] },
      { type: 'setLayerPlan', tempsK: [] },
      { type: 'recycleFleet', kg: -5 },
    ];
    for (const a of bad) expect(validateShape(a)?.ok, json(a)).toBe(false);
  });

  // 一波各包实现了自己的行动之后，调度方合入时把它加进这张表（行为由各包自己的测试管）。
  // setFleetPlan 按舰队分：'setFleetPlan:belt'（A5）、'setFleetPlan:mercury'（B5）。
  const IMPLEMENTED_M5_ACTIONS = new Set<string>([
    'setLayerPlan', 'recycleFleet', 'endRun',
    'launchBeltSeeds', 'orderVitamins', 'setFleetPlan:belt', 'setBeltSplit', 'setBeamPower',
    'launchMercurySeeds', 'setFleetPlan:mercury', 'setSwarmSplit', 'setStormPolicy',
  ]);
  const actionKey = (a: Action): string => (a.type === 'setFleetPlan' ? `setFleetPlan:${a.fleet}` : a.type);
  it('还没实现的新行动一律 unsupported，状态与行动计数都不变', () => {
    const s = started(2);
    const before = json(s);
    for (const a of actions) {
      if (IMPLEMENTED_M5_ACTIONS.has(actionKey(a))) continue;
      const r = applyAction(s, a);
      expect(r.ok ? 'ok' : r.code, a.type).toBe('unsupported');
    }
    expect(json(s)).toBe(before);
  });

  it('新决策种类都已注册；桩决策打开后可以照常回答（不改别的状态，时间不被卡住）', () => {
    expect(M5_DECISION_KINDS.length).toBe(10);
    const s = started(2);
    for (const kind of M5_DECISION_KINDS) {
      expect(DECISION_HANDLERS[kind], kind).toBeTypeOf('function');
      if (kind === 'alignmentBrink') continue;   // M5 D5a 已实装（选项 recallAll / recallTop2 / continue，tests/m5-oversight-risk.test.ts 测）
      const id = openDecision(s, stubDecisionDraft(kind));
      const before = json({ ...s, events: null, stats: null });
      const r = applyAction(s, { type: 'answerDecision', decisionId: id, optionId: 'ok' });
      expect(r.ok, kind).toBe(true);
      expect(s.events.pending).toBeNull();
      expect(json({ ...s, events: null, stats: null })).toBe(before);
      const d: Decision = { ...stubDecisionDraft(kind), id: 'x', openedDay: s.day };
      expect(DECISION_HANDLERS[kind](s, d, 'ok'), kind).toEqual({ ok: true });
    }
    expect(advance(s, 7).stoppedBy).toBe('days');
  });

  it('阶段四至六的门槛：读数接好了，地基里都是“未达到”；阶段六的计算功率门槛 = 卡尔达舍夫 2.0', () => {
    const s = createInitialState(1);
    const keys: Record<number, string[]> = { 4: ['spaceW', 'microFab', 'importFree'], 5: ['capturedW'], 6: ['computeW', 'chipTemp'] };
    for (const p of [4, 5, 6]) {
      s.phase.current = p;
      expect(phaseThresholds(s).map((t) => t.key), `阶段 ${p}`).toEqual(keys[p]);
      expect(phaseComplete(s), `阶段 ${p}`).toBe(false);
    }
    expect(FINAL_COMPUTE_W).toBe(kardashevPowerW(FINAL_KARDASHEV));
    expect(brainChipsWithinLimit(s)).toBe(false);
    expect(chipMaxTempK(s)).toBeGreaterThan(0);
    expect(deepSpaceComputeW(s)).toBe(0);
    expect(deepSpaceLeasedFlops(s)).toBe(0);
  });

  it('“深空作业”阶段四起开放；占用 = 基准格数 × 负荷倍数（地基里舰队为空，倍数 1）', () => {
    const s = createInitialState(1);
    expect(DELEGATION_DOMAINS[DELEGATION_DOMAINS.length - 1]).toBe('deepSpace');
    expect(domainUnavailableReason(s, 'deepSpace')).toContain('阶段四');
    s.phase.current = 4;
    expect(domainUnavailableReason(s, 'deepSpace')).toBeNull();
    for (const a of [1, 2, 3]) expect(domainSlotsAt(s, 'deepSpace', a)).toBe(domainSlotsAt(s, 'launchOps', a));
  });

  it('物理：壳的温度与半径互为反函数；霍曼转移 1 → 2.7 AU 约 1.26 年', () => {
    for (const r of [0.39, 1, 2.7]) expect(shellRadiusAu(shellTempK(r, 0.9), 0.9)).toBeCloseTo(r, 12);
    expect(hohmannHalfPeriodDays(1, 2.7, DAYS_PER_YEAR) / DAYS_PER_YEAR).toBeCloseTo(1.258, 3);
  });
});

// ============================================================================
// 科技树（设计第 20 节）
// ============================================================================

describe('M5 地基：科技树的挪位与新节点（第 20 节）', () => {
  const n = (id: string) => techNode(id)!;

  it('挪位、前置、标志与新键照表；新节点 microFab、hotChips；阶段四以后的节点仍锁定（解锁归调度方定）', () => {
    const want: Array<[string, number, string[], string[]]> = [
      ['selfReplication', 4, ['lunarOps'], ['beltSeeds']],
      ['solarBackbone', 4, ['lunarRelay'], ['powerBeaming']],
      ['swarmAssembly', 5, ['lunarOps'], []],
      ['regolithShield', 4, ['lunarShelter'], []],
      ['dropletRadiator', 5, ['filmRadiator'], []],
      ['collectionFilm', 5, ['perovskiteTandem', 'dropletRadiator'], []],
      ['planetaryMining', 5, ['regolithShield'], ['mercuryMining']],
      ['microFab', 4, ['insituFab', 'selfReplication'], ['microFab']],
      ['hotChips', 6, ['reversibleCompute'], []],
    ];
    for (const [id, phase, prereqs, unlocks] of want) {
      expect([n(id).phase, [...n(id).prereqs], [...n(id).unlocks], n(id).locked], id).toEqual([phase, prereqs, unlocks, false]);   // M5 I5a（W-1）解锁
    }
    const keyOf = (id: string): string[] => n(id).effects.map((e) => e.key);
    expect(keyOf('swarmAssembly')).toEqual(['swarmCoordination']);
    expect(keyOf('regolithShield')).toEqual(['replicationDefect']);
    expect(keyOf('dropletRadiator')).toEqual(['mercuryHeat']);
    expect(keyOf('collectionFilm')).toEqual(['filmWPerKg']);
    expect(keyOf('reversibleCompute')).toEqual(['chipEfficiency', 'landauerEfficiency']);
    expect(keyOf('recursiveImprovement')).toEqual(['grokDiffusion']);
    expect(keyOf('hotChips')).toEqual(['chipTempGainK']);
    expect(n('microFab').branch).toBe('terafab');
    expect(n('hotChips').branch).toBe('terafab');
  });

  // 一波各包把自己的效果改成设计值之后，调度方合入时把它加进这张表；其余仍是中性值。
  const M5_DESIGN_EFFECTS: Partial<Record<string, number>> = { landauerEfficiency: 10, replicationDefect: 0.5, filmWPerKg: 1.3, swarmCoordination: 1.25, mercuryHeat: 1 / 1.3 };
  it('阶段四以后的节点全做完：新键是设计值或中性值、chipTempGainK = +100 K、四个新标志为真', () => {
    const late = TECH_NODES.filter((x) => x.phase >= 4).map((x) => x.id);
    const c = techCacheFor(late, {});
    for (const k of ['swarmCoordination', 'replicationDefect', 'mercuryHeat', 'filmWPerKg', 'landauerEfficiency'] as const) expect(c.effects[k], k).toBe(M5_DESIGN_EFFECTS[k] ?? 1);
    expect(c.effects.grokDiffusion).toBe(TECH_RECURSIVE_IMPROVEMENT_DIFFUSION_MUL);   // M5 I5a 填了设计值 ×1.5
    expect(c.bonuses.chipTempGainK).toBe(100);
    for (const f of ['beltSeeds', 'powerBeaming', 'mercuryMining', 'microFab'] as const) expect(c.flags[f], f).toBe(true);
    const s = createInitialState(1);
    s.tech.bonuses.chipTempGainK = 100;
    expect(chipMaxTempK(s)).toBe(createInitialState(1).tech.bonuses.chipTempGainK + 100 + chipMaxTempK(createInitialState(1)));
  });
});

// ============================================================================
// 信息边界（设计第 17 节）
// ============================================================================

describe('M5 地基：信息边界', () => {
  const simDir = new URL('../src/sim/', import.meta.url);
  const read = (name: string): string => readFileSync(new URL(name, simDir), 'utf8');

  it('src/sim 里只有 world.ts 与 replication.ts 读 Tsp / Tfloor', () => {
    const hits = readdirSync(simDir).filter((f) => f.endsWith('.ts') && /\b(Tsp|Tfloor)\b/.test(read(f))).sort();
    expect(hits).toEqual(['replication.ts', 'world.ts']);
  });

  it('默认策略与选择器不读进行中一轮的结束日（只经 fleetPublicView）', () => {
    for (const f of readdirSync(simDir).filter((x) => /^policy.*\.ts$/.test(x) || x === 'selectors.ts')) {
      const src = read(f);
      expect(/\bcycle\??\.endDay\b/.test(src), f).toBe(false);
      expect(/\bfleet\??\.cycle\b/.test(src), f).toBe(false);
    }
  });
});

// ============================================================================
// W-13 DFX：坏工厂也复制；scaleDefects
// ============================================================================

describe('M5 DFX：缺陷引擎（坏工厂也复制、scaleDefects）', () => {
  const inputs: CycleInputs = { autonomy: 0, powerFactor: 1, heatMult: 1, matterMult: 1, vitaminsKg: 0 };

  /** 开好一轮、再把舰队的 d 改成 d0（连同 I-9 的 stamp；造状态）。返回 s 与舰队。 */
  function ready(K: number, d0: number, share: number, verify: 0 | 1 | 2): { s: ReturnType<typeof createInitialState>; f: ReturnType<typeof createInitialState>['belt']['fleet'] } {
    const s = createInitialState(5, { worldLine: 'reference' });
    const f = s.belt.fleet;
    addPendingSeeds(f, K);
    f.share = share;
    f.verify = verify;
    const c = startCycle(s, f, 'belt', inputs)!;
    f.defectShare = d0;
    f.stamp.defect = d0;
    s.day = c.endDay;
    return { s, f };
  }

  it('手算点一：K = 1000、d = 0.2、s = 1、不验证、om = 1', () => {
    const { s, f } = ready(1000, 0.2, 1, 0);
    const r = finishCycle(s, f, 'belt')!;
    const eps = 0.02 * 1 * (1 + 2 * 0.2) * 1; // 0.028
    expect(r.defectAdded).toBeCloseTo(eps, 15);
    expect(r.newKg).toBeCloseTo(1000, 9); // 好 800 + 坏 200
    expect(r.newDefectKg).toBeCloseTo(eps * 800 + 200, 9); // 222.4
    expect(r.productInputKg).toBe(0);
    expect(f.fleetKg).toBeCloseTo(2000, 9);
    expect(f.defectShare).toBeCloseTo((200 + 222.4) / 2000, 12); // 0.2112
    expect(checkReplicationInvariants(s)).toBeNull();
  });

  it('手算点二：K = 1000、d = 0.1、s = 0.7、抽检、om = 0.5：三样产出同乘 om', () => {
    const { s, f } = ready(1000, 0.1, 0.7, 1);
    const r = finishCycle(s, f, 'belt', 0.5)!;
    const eps = 0.02 * 0.3 * (1 + 2 * 0.1) * 0.7; // 0.00504
    const goodKids = 900 * 0.7 * 0.5, badKids = 100 * 0.7 * 0.5; // 315、35
    expect(r.newKg).toBeCloseTo(goodKids + badKids, 9);
    expect(r.newDefectKg).toBeCloseTo(eps * goodKids + badKids, 9);
    expect(r.productInputKg).toBeCloseTo(900 * 0.5 * 0.3, 9); // 只来自好工厂
    expect(f.fleetKg).toBeCloseTo(1350, 9);
    expect(f.defectShare).toBeCloseTo((100 + eps * goodKids + badKids) / 1350, 12);
    // om 对三样产出同比例：同一状态 om = 1 时各量恰好是它的 2 倍
    const t = ready(1000, 0.1, 0.7, 1);
    const q = finishCycle(t.s, t.f, 'belt', 1)!;
    expect(q.newKg).toBeCloseTo(2 * r.newKg, 9);
    expect(q.newDefectKg).toBeCloseTo(2 * r.newDefectKg, 9);
    expect(q.productInputKg).toBeCloseTo(2 * r.productInputKg, 9);
  });

  it('om 夹到 [0, 1]；d = 0 时没有坏工厂：newDefectKg = ε·newKg', () => {
    const { s, f } = ready(1000, 0, 1, 0);
    const r = finishCycle(s, f, 'belt', 7)!; // 夹到 1
    expect(r.newKg).toBeCloseTo(1000, 9);
    expect(r.newDefectKg).toBeCloseTo(0.02 * 1000, 9);
    const u = ready(1000, 0.3, 1, 0);
    const z = finishCycle(u.s, u.f, 'belt', -1)!; // 夹到 0：什么都不产
    expect([z.newKg, z.newDefectKg, z.productInputKg]).toEqual([0, 0, 0]);
    expect(u.f.defectShare).toBeCloseTo(0.3, 12);
  });

  /** s、验证档给定，一直复制，d 第一次 ≥ target 在第几轮（超过 maxN 或 K 溢出返回 -1）。 */
  function roundsTo(share: number, verify: 0 | 1 | 2, target: number, maxN = 1000): number {
    const s = createInitialState(5, { worldLine: 'reference' });
    const f = s.belt.fleet;
    addPendingSeeds(f, 1000);
    f.share = share;
    f.verify = verify;
    let last = 0;
    for (let n = 1; n <= maxN; n++) {
      const c = startCycle(s, f, 'belt', inputs);
      if (c === null) return -1;
      s.day = c.endDay;
      finishCycle(s, f, 'belt');
      if (f.defectShare < last - 1e-12) throw new Error('d 不该下降');
      last = f.defectShare;
      if (f.defectShare >= target) return n;
    }
    return -1;
  }

  it('s = 1 一直复制、不验证：d 单调上升，第 15 轮过警戒线 0.15、第 47 轮过泛滥线 0.5；抽检、全检慢得多', () => {
    expect(roundsTo(1, 0, 0.15)).toBe(15);
    expect(roundsTo(1, 0, 0.5)).toBe(47);
    expect(roundsTo(1, 1, 0.15)).toBe(48);
    expect(roundsTo(1, 2, 0.15)).toBe(284);
    expect(roundsTo(0.7, 0, 0.15)).toBe(25);
    expect(roundsTo(1, 1, 0.15)).toBeGreaterThan(3 * roundsTo(1, 0, 0.15));
    expect(roundsTo(1, 2, 0.15)).toBeGreaterThan(5 * roundsTo(1, 1, 0.15));
  });

  it('scaleDefects：d ← d × mult，K 不变（不丢质量），mult 夹到 [0, 1]，走 touch 过 I-9；与 clearDefects 的差别', () => {
    const { s, f } = ready(1000, 0.4, 1, 0);
    finishCycle(s, f, 'belt');
    const K = f.fleetKg, d = f.defectShare;
    const fixed = scaleDefects(s, f, 0.3);
    expect(f.fleetKg).toBe(K);
    expect(f.defectShare).toBeCloseTo(d * 0.3, 15);
    expect(fixed).toBeCloseTo(K * d * 0.7, 9);
    expect(checkReplicationInvariants(s)).toBeNull();
    expect(scaleDefects(s, f, 5)).toBe(0); // 夹到 1：不变
    expect(f.defectShare).toBeCloseTo(d * 0.3, 15);
    scaleDefects(s, f, -2); // 夹到 0：全修好，仍不丢质量
    expect([f.fleetKg, f.defectShare]).toEqual([K, 0]);
    expect(checkReplicationInvariants(s)).toBeNull();
    // 对照：清除丢 K·d
    const t = ready(1000, 0.4, 1, 0);
    finishCycle(t.s, t.f, 'belt');
    const K2 = t.f.fleetKg, d2 = t.f.defectShare;
    expect(clearDefects(t.s, t.f)).toBeCloseTo(K2 * d2, 9);
    expect(t.f.fleetKg).toBeCloseTo(K2 * (1 - d2), 9);
  });
});
