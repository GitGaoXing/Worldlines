// events.ts — 推演模式的事件似然（PLAN.md「现实同步」的第二条渠道“事件”，「上线前的验收」第 3 项）。
// 纯函数：没有 DOM、Date.now()、Math.random()；同一输入逐位相同的输出。事件数据与观测模型的参数在 data/observations.ts
// （REAL_EVENTS、EVENT_EPS、EVENT_TIMING），这里只有推断。
//
// 事件的定义与游戏信号面板相同（signalPanel.ts 的 PUBLIC_EVENT_KINDS：寒冬开始与结束、监管减速开始、AR、AGI、认知工作过半）。
// 模型一侧的日期直接读 Ensemble 记下的 step 时刻，不重推方程（modelEventDates）：
//   寒冬开始 / 结束 = switches.winterOn / winterOff（世界层 inWinter 的跳变；寒冬只在 AR 之前生效，到 AR 提前结束），
//   监管减速开始 = switches.govOn（govUntil 第一次被设上），AR、AGI、COG50 = 里程碑列。监管减速的结束不用，与信号面板相同。
//
// 观测模型：现实记下的日期 = 模型里的日期 + lag + N(0, σ²)（EVENT_TIMING，按种类），另有 ε（EVENT_EPS）的概率两边对不上。
// 每种事件给每条世界线一个因子，各种相乘：
//   现实说在 d 发生了：ε + (1 − ε)·exp(−½((t_w + lag − d)/σ)²)；模型里没有这件事的世界线是 ε。
//   现实说截至 A 还没发生（不在 REAL_EVENTS 里，或日期晚于 A）：ε + (1 − 2ε)·Φ((t_w + lag − A)/σ)，即同一个时间误差下“到 A 还没公开”
//     的概率；模型里没有这件事的世界线是 1 − ε。
//     不用硬截断（t_w > A 记 1 − ε，否则 ε）：判定定不了那么准的日期。硬截断会先把 A 之前几周就有这件事的世界线压到 ε，等现实在 A
//     之后几天宣布了，同一批世界线又被上面的高斯核恢复，权重来回跳。σ → 0 时两种写法相同。
//   A 早于推演起点 T0 时“截至 A 未发生”不进似然：对所有世界线都一样（模型的世界从 T0 起），起点之前的现实已经由起点数据用过
//     （与 ANCHORS 不进似然同一个道理）。这时一项都没有，lik 为 null，calibrate 的 base 给 null，结果与没有事件逐位相同。
//   寒冬结束只在现实里寒冬已经开始时才算（没开始的寒冬谈不上结束，也就没有“截至 A 未结束”）。
// 与读数合起来：事件似然当 calibrate() 的 base 传进去，后验 ∝ 事件似然 × 读数似然（calibrate.ts 不改）。事件与读数之间不建相关；
//   AR 的“截至该日未发生”与 AL4+ 读数在靠近 AR 时有部分重叠，AR 的 σ 取得宽（0.5 年），重叠不大。

import { EVENT_EPS, EVENT_TIMING, REAL_EVENT_KINDS, decimalYear, validateRealEvent, type EventTiming, type RealEvent, type RealEventKind } from '../data/observations';
import { T0 } from '../data/priors';
import type { Ensemble } from './ensemble';
import { normCdf } from './normal';

/** 事件的中文名：与信号面板的 PUBLIC_EVENT_LABELS 相同（测试核对）。界面和同步报告用。 */
export const EVENT_KIND_LABELS: Readonly<Record<RealEventKind, string>> = {
  winterStart: '投资寒冬开始', winterEnd: '投资寒冬结束', govStart: '监管减速开始', AR: '研发自动化', AGI: '通用人工智能', COG50: '认知工作过半由 AI 完成',
};

/** 模型一侧这种事件的日期列（小数年，step 的时刻；NaN = 到终点没有发生）。返回 Ensemble 里的列本身，不复制。 */
export function modelEventDates(e: Ensemble, kind: RealEventKind): Float64Array {
  switch (kind) {
    case 'winterStart': return e.switches.winterOn;
    case 'winterEnd': return e.switches.winterOff;
    case 'govStart': return e.switches.govOn;
    default: return e.milestones[kind];
  }
}

/** 进了似然的一项。 */
export interface EventTerm {
  kind: RealEventKind;
  /** happened：现实在 date 发生了；notHappened：截至 date 还没发生。 */
  type: 'happened' | 'notHappened';
  /** 'YYYY-MM-DD'：happened 是事件的日期，notHappened 是截止日。PIT 的条件权重里截止日是读数的时刻，这时为空串。 */
  date: string;
  /** 小数年。 */
  t: number;
}

export interface EventLikelihood {
  /** 现实同步到的日期（'YYYY-MM-DD'）与它的小数年。 */
  asOf: string;
  asOfT: number;
  /** “截至该日未发生”用的截止时刻（小数年）：平常就是 asOfT，读数分位的条件权重里是 min(读数时刻, asOfT)。 */
  censorT: number;
  /** 每条世界线的事件似然（各项之积，都 > 0）；一项都没有时为 null（calibrate 的 base 给 null，与没有事件逐位相同）。 */
  lik: Float64Array | null;
  terms: EventTerm[];
  /** 没进似然的事件及原因（校验没过、同种重复、寒冬结束却没有寒冬开始）。 */
  skipped: { kind: string; date: string; reason: string }[];
  /** 截止时刻早于推演起点：“截至该日未发生”没进似然。 */
  censorBeforeStart: boolean;
}

export interface EventLikelihoodOptions {
  /** 换一个 ε（默认 EVENT_EPS）。 */
  eps?: number;
  /** 换一组时间误差（默认 EVENT_TIMING）。 */
  timing?: Readonly<Record<RealEventKind, EventTiming>>;
}

/** 一种事件在一组事件里的计划：发生了（带日期）或者截至截止时刻没发生；寒冬结束在寒冬没开始时不算。 */
interface PlannedKind { kind: RealEventKind; happened: { date: string; t: number } | null }

/**
 * 校验并去重：每种至多一件（数组里靠前的那件），寒冬结束要有更早的寒冬开始。
 * 校验没过（或寒冬结束早于开始）的那一种记为“不知道”：不进似然，也不当成“截至该日未发生”（现实说它发生了，只是记录有错）。
 */
function screen(events: readonly RealEvent[], asOf: string): {
  ok: Map<RealEventKind, { date: string; t: number }>; unknown: Set<string>; skipped: EventLikelihood['skipped'];
} {
  const ok = new Map<RealEventKind, { date: string; t: number }>();
  const unknown = new Set<string>();
  const skipped: EventLikelihood['skipped'] = [];
  for (const ev of events) {
    const errs = validateRealEvent(ev, asOf);
    if (errs.length) {
      skipped.push({ kind: String(ev.kind), date: String(ev.date), reason: `校验没过：${errs.join('；')}` });
      unknown.add(String(ev.kind));
      continue;
    }
    if (ok.has(ev.kind)) { skipped.push({ kind: ev.kind, date: ev.date, reason: '同一种事件已经有一件（一条世界线上每种至多一次），只用前面那件' }); continue; }
    ok.set(ev.kind, { date: ev.date, t: decimalYear(ev.date) });
  }
  const end = ok.get('winterEnd');
  if (end) {
    const start = ok.get('winterStart');
    if (!start) skipped.push({ kind: 'winterEnd', date: end.date, reason: '寒冬结束只在寒冬开始也在现实事件里时才算' });
    else if (end.t < start.t) { skipped.push({ kind: 'winterEnd', date: end.date, reason: '寒冬结束早于寒冬开始' }); unknown.add('winterEnd'); }
    if (!start || end.t < start.t) ok.delete('winterEnd');
  }
  return { ok, unknown, skipped };
}

function plan(ok: ReadonlyMap<RealEventKind, { date: string; t: number }>, unknown: ReadonlySet<string>, before: number): PlannedKind[] {
  const out: PlannedKind[] = [];
  for (const kind of REAL_EVENT_KINDS) {
    if (unknown.has(kind)) continue;
    const h = ok.get(kind);
    const happened = h && h.t < before ? h : null;
    // 寒冬结束：现实里寒冬还没开始（或开始不早于这个时刻）就不算
    if (kind === 'winterEnd') { const s = ok.get('winterStart'); if (!s || !(s.t < before)) continue; }
    out.push({ kind, happened });
  }
  return out;
}

function build(
  e: Ensemble, events: readonly RealEvent[], asOf: string, before: number, censorT: number, censorDate: string, opts: EventLikelihoodOptions,
): EventLikelihood {
  const eps = opts.eps ?? EVENT_EPS;
  const timing = opts.timing ?? EVENT_TIMING;
  if (!(eps > 0 && eps < 0.5)) throw new Error(`事件似然的 ε 要在 (0, 0.5) 里（现在是 ${eps}）`);
  const asOfT = decimalYear(asOf);
  const { ok, unknown, skipped } = screen(events, asOf);
  const censorBeforeStart = censorT < T0;
  const terms: EventTerm[] = [];
  let lik: Float64Array | null = null;
  const n = e.n;
  for (const { kind, happened } of plan(ok, unknown, before)) {
    if (!happened && censorBeforeStart) continue;
    const { lagYears: lag, sigmaYears: sigma } = timing[kind];
    if (!(sigma > 0) || !Number.isFinite(lag)) throw new Error(`${kind} 的时间误差不对：标准差要大于 0，滞后要是有限的数`);
    const dates = modelEventDates(e, kind);
    if (!lik) lik = new Float64Array(n).fill(1);
    if (happened) {
      const d = happened.t;
      for (let i = 0; i < n; i++) {
        const tw = dates[i];
        if (tw !== tw) { lik[i] *= eps; continue; }
        const z = (tw + lag - d) / sigma;
        lik[i] *= eps + (1 - eps) * Math.exp(-0.5 * z * z);
      }
      terms.push({ kind, type: 'happened', date: happened.date, t: d });
    } else {
      for (let i = 0; i < n; i++) {
        const tw = dates[i];
        lik[i] *= tw !== tw ? 1 - eps : eps + (1 - 2 * eps) * normCdf((tw + lag - censorT) / sigma);
      }
      terms.push({ kind, type: 'notHappened', date: censorDate, t: censorT });
    }
  }
  return { asOf, asOfT, censorT, lik, terms, skipped, censorBeforeStart };
}

/**
 * 现实事件的似然：events 里的（校验通过、日期不晚于 asOf）算“在那天发生了”，其余种类算“截至 asOf 未发生”。
 * asOf 是现实同步到的日期（REALITY_SYNCED_THROUGH，'YYYY-MM-DD'）。
 */
export function eventLikelihood(e: Ensemble, events: readonly RealEvent[], asOf: string, opts: EventLikelihoodOptions = {}): EventLikelihood {
  const a = decimalYear(asOf);
  return build(e, events, asOf, Infinity, a, asOf, opts);
}

/**
 * 读数分位（forecast/sync.ts 的 PIT）的条件权重用的事件似然：时刻 t 之前知道的事件信息。日期严格早于 t 的事件算发生了，
 * 其余种类算“截至 min(t, asOf) 未发生”（截止时刻早于推演起点时不进似然，同 eventLikelihood）。
 */
export function eventLikelihoodBefore(
  e: Ensemble, events: readonly RealEvent[], t: number, asOf: string, opts: EventLikelihoodOptions = {},
): EventLikelihood {
  const a = decimalYear(asOf);
  return t < a ? build(e, events, asOf, t, t, '', opts) : build(e, events, asOf, t, a, asOf, opts);
}
