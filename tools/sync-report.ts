// sync-report.ts — 每周现实同步的报告（PLAN.md「现实同步」，「上线前的验收」第 2 项）。
// 给定 READINGS、REAL_EVENTS（src/data/observations.ts）和上次的状态文件，输出加权前后的里程碑、有效样本量、每条读数的预测分位、
// 用了哪些事件，并把新读数和事件带来的移动和模型修订带来的移动分开。计算全在 src/forecast/sync.ts（纯函数），这里只读写文件、排版。
// 事件似然总是打开：截止日是 REALITY_SYNCED_THROUGH（早于推演起点时“截至该日未发生”不进似然，见 src/forecast/events.ts）。
// 默认与推演报告页同一组：5,000 条世界线、种子 20270101、推到 2200 年（config.ts 的 REPORT_RUNS、REPORT_SEED，priors.ts 的 T_END）。
//
// 用法：npm run sync:report -- [--n 条数] [--seed 种子] [--state 文件] [--write-state] [--out 文件]
//   --state：状态文件，默认 sync/state.json。--write-state：把本次结果写回状态文件（下次的“上次”）；有硬错误时不写。
//   --out：报告写到文件（默认打印到标准输出）。用时等提示打印到标准错误。
// 退出码：0 正常（只有警报也是 0）；1 硬错误（自检没过、本周后验退化、读数校验没过、状态文件读不了、参数不对）。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { QUANTITY_LABELS, type ObservationQuantity } from '../src/forecast/calibrate';
import { runEnsemble } from '../src/forecast/ensemble';
import {
  PIT_REVIEW_HI, PIT_REVIEW_LO, SELF_CHECK_TOL_YEARS, SYNC_MILESTONES, parseSyncState, readingCi95, runSync, serializeSyncState,
  type MilestoneStats, type Shift, type SyncResult, type SyncState,
} from '../src/forecast/sync';
import { EVENT_EPS, EVENT_TIMING, READINGS, REAL_EVENTS, REALITY_SYNCED_THROUGH, RELEASE_LAG } from '../src/data/observations';
import { EVENT_KIND_LABELS, type EventLikelihood } from '../src/forecast/events';
import { T0 } from '../src/data/priors';
import { MODEL_VERSION, T_END } from '../src/data/priors';
import { REPORT_RUNS, REPORT_SEED, modelFingerprint } from '../src/ui/forecast/config';
import { milestoneInfo } from '../src/ui/forecast/labels';
import {
  formatCount, formatIsoDate, formatNumber, formatPct, formatSigned, formatUsd, formatYearCompact, formatYearMonth,
} from '../src/ui/format';

const DEFAULT_STATE = fileURLToPath(new URL('../sync/state.json', import.meta.url));
/** 移动拆分显示几位小数（年）。 */
const SHIFT_DECIMALS = 2;

function die(msg: string): never {
  process.stderr.write(`${msg}\n`);
  process.exit(1);
}

interface Args { n: number; seed: number; state: string; writeState: boolean; out: string | null }

function parseArgs(argv: readonly string[]): Args {
  const a: Args = { n: REPORT_RUNS, seed: REPORT_SEED, state: DEFAULT_STATE, writeState: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(0, eq) : arg;
    const value = (): string => {
      const v = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (v === undefined || v === '') die(`参数 ${key} 缺值`);
      return v;
    };
    const int = (s: string): number => {
      const x = Number(s);
      if (!Number.isInteger(x)) die(`参数 ${key} 要整数，给的是 ${s}`);
      return x;
    };
    switch (key) {
      case '--n': a.n = int(value()); if (!(a.n > 0)) die('--n 要大于 0'); break;
      case '--seed': a.seed = int(value()); break;
      case '--state': a.state = resolve(value()); break;
      case '--write-state': a.writeState = true; break;
      case '--out': a.out = resolve(value()); break;
      default: die(`不认识的参数 ${arg}。用法：npm run sync:report -- [--n 条数] [--seed 种子] [--state 文件] [--write-state] [--out 文件]`);
    }
  }
  return a;
}

// ============================================================================
// 排版
// ============================================================================

const cell = (s: string): string => s.replace(/\|/g, '\\|');
const row = (cells: readonly string[]): string => `| ${cells.map(cell).join(' | ')} |`;
const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] =>
  [row(head), row(head.map(() => '---')), ...rows.map(row)];

const yc = (v: number): string => (Number.isFinite(v) ? formatYearCompact(v) : '之后');

/** 平年各月天数（与 observations.ts 的 decimalYear 同一口径）。 */
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
/** 小数年 → 'YYYY-MM-DD'：decimalYear 的反函数（按当年的天数取整到日）。读数的时刻按日历日期显示，月份才不会因 ×12 的近似差一个月。 */
function isoDay(t: number): string {
  let y = Math.floor(t + 1e-9);
  const leapOf = (yy: number): boolean => (yy % 4 === 0 && yy % 100 !== 0) || yy % 400 === 0;
  let doy = Math.round((t - y) * (leapOf(y) ? 366 : 365));
  if (doy >= (leapOf(y) ? 366 : 365)) { y++; doy = 0; }
  let m = 0;
  for (; m < 11; m++) { const len = MONTH_DAYS[m] + (m === 1 && leapOf(y) ? 1 : 0); if (doy < len) break; doy -= len; }
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(doy + 1).padStart(2, '0')}`;
}
const fpShort = (version: string, fp: string): string => (fp.startsWith(`${version}-`) ? fp.slice(version.length + 1) : fp);

/** 观测量的数值：带单位。 */
function fmtValue(q: ObservationQuantity, x: number): string {
  const unit = QUANTITY_LABELS[q].unit;
  if (unit === '份额') return formatPct(x);
  if (q === 'labRevenueUSDPerYear') return `${formatUsd(x)}/年`;
  if (unit === '台/年') return `${formatCount(x)} 台/年`;
  return `${formatNumber(x)} ${unit}`;
}
/** 观测量的数值：区间里用，不带单位。 */
function fmtBare(q: ObservationQuantity, x: number): string {
  const unit = QUANTITY_LABELS[q].unit;
  if (unit === '份额') return formatPct(x);
  if (q === 'labRevenueUSDPerYear') return formatUsd(x, { unit: false });
  if (unit === '台/年') return formatCount(x);
  return formatNumber(x);
}

/** 分位：两端多给一位；落在 80% 区间之外的标出偏高、偏低。 */
function fmtPit(p: number): string {
  const s = p < 0.01 || p > 0.99 ? p.toFixed(3) : p.toFixed(2);
  return p > PIT_REVIEW_HI ? `${s} 偏高` : p < PIT_REVIEW_LO ? `${s} 偏低` : s;
}

/** 报告的 Markdown（简体中文）。 */
export function render(r: SyncResult): string {
  const horizon = `${Math.round(r.tEnd)} 年`;
  const msCell = (m: MilestoneStats | null | undefined): string => {
    if (!m) return '—';
    const mid = Number.isFinite(m.p50) ? formatYearMonth(m.p50) : `${horizon}之后`;
    let s = `${mid}（${yc(m.p10)}–${yc(m.p90)}）`;
    if (m.reached < 1) s += `，${horizon}前未到 ${formatPct(1 - m.reached)}`;
    return s;
  };
  const yrs = (x: number): string => (Number.isFinite(x) ? `${formatSigned(x, SHIFT_DECIMALS)} 年` : '—');
  const bare = (x: number): string => (Number.isFinite(x) ? formatSigned(x, SHIFT_DECIMALS) : '—');
  const shiftCell = (s: Shift | null, why: string): string => (s ? `${yrs(s.p50)}（${bare(s.p10)} / ${bare(s.p90)}）` : why);
  const name = (k: string): string => milestoneInfo(k).short;
  const L: string[] = [];

  // ---- 抬头
  L.push('# 现实同步报告', '');
  L.push(`模型 ${r.modelVersion}（指纹 ${fpShort(r.modelVersion, r.modelFingerprint)}）· 现实同步到 ${formatIsoDate(r.syncedThrough)} · `
    + `${formatCount(r.n)} 条世界线，种子 ${r.seed}，推到 ${horizon}${r.nextState.runtime ? `，运行环境 ${r.nextState.runtime}` : ''}`, '');
  const p = r.previous;
  if (!p) L.push('没有上次的状态文件，这是第一次。');
  else {
    let s = `上次：模型 ${p.modelVersion}（指纹 ${fpShort(p.modelVersion, p.modelFingerprint)}），现实同步到 ${formatIsoDate(p.syncedThrough)}，读数 ${p.readingCount} 条，`
      + (p.events ? `现实事件 ${p.events.count} 件（事件截至 ${formatIsoDate(p.events.asOf)}）` : '没有事件似然（那时还没接上）');
    if (p.runtime) s += `，运行环境 ${p.runtime}`;
    if (r.comparison === 'incomparable') s += `；那次是 ${formatCount(p.n)} 条世界线，种子 ${p.seed}，推到 ${Math.round(p.tEnd)} 年`;
    L.push(`${s}。`);
  }
  L.push('');

  // ---- 警报
  L.push('## 警报', '');
  const alerts = [...r.alerts.filter((a) => a.hard), ...r.alerts.filter((a) => !a.hard)];
  if (alerts.length === 0) L.push('无');
  for (const a of alerts) L.push(`- ${a.hard ? '**硬错误**：' : ''}${a.text}`);
  L.push('');

  // ---- 里程碑
  L.push('## 里程碑', '');
  L.push(...table(['里程碑', '先验', '上次', '本周模型、上次读数和事件', '本周'], SYNC_MILESTONES.map((k) => [
    name(k), msCell(r.prior.milestones[k]), msCell(r.last?.[k]), msCell(r.old?.milestones[k]), msCell(r.now.milestones[k]),
  ])));
  L.push('', '格子里是中位（p10–p90）。“上次”是上次存档的本周后验（旧模型、旧读数和事件）；“本周模型、上次读数和事件”是用上次的读数、'
    + '上次的事件和截止日在本周的模型上重算的。', '');

  // ---- 移动拆分
  L.push('## 移动拆分', '');
  if (!r.shifts) L.push(p ? '无（上次的读数在本周的模型上算不了，见警报）' : '无（没有上次的状态文件，这是第一次）');
  else {
    const why = '不可比';
    L.push(...table(['里程碑', '读数和事件带来', '修订带来', '合计'], SYNC_MILESTONES.map((k) => {
      const s = r.shifts![k];
      return [name(k), shiftCell(s.readings, why), shiftCell(s.revision, why), shiftCell(s.total, why)];
    })));
    L.push('', '中位的移动，括号里是 p10 / p90 的移动；正数是推迟。读数和事件带来 = 本周 − 本周模型、上次读数和事件（含新读数、新事件，'
      + '以及截止日往后挪带来的“又一段时间没发生”）；修订带来 = 本周模型、上次读数和事件 − 上次；合计是两者之和。');
    if (r.comparison === 'incomparable') L.push('', '修订带来的移动不可比（条数、种子或终点与上次不同）。');
    if (r.sameModel === false && p) L.push('', `模型版本 ${p.modelVersion} → ${r.modelVersion}：修订带来的移动就是这次修订的影响。`);
    if (r.selfCheck.ran && r.selfCheck.mismatches.length === 0) L.push('', `自检通过：模型版本没变，用上次的读数和事件重算的里程碑与上次存的一致（容差 ${SELF_CHECK_TOL_YEARS.toExponential(0)} 年）。`);
  }
  L.push('');

  // ---- 有效样本量
  L.push('## 有效样本量', '');
  const essRow = (label: string, ess: number, frac: number): string[] => [label, formatCount(Math.round(ess)), formatPct(frac, { decimals: 1 })];
  const essRows: string[][] = [essRow('先验（等权）', r.prior.ess, r.prior.essFraction)];
  if (p) essRows.push(essRow('上次（存档）', p.ess, p.essFraction));
  if (r.old) essRows.push(essRow('本周模型、上次读数和事件', r.old.ess, r.old.essFraction));
  essRows.push(essRow('本周', r.now.ess, r.now.essFraction));
  L.push(...table(['后验', '有效样本量', '占世界线'], essRows), '');

  // ---- 读数
  L.push('## 读数', '');
  if (r.rows.length === 0) L.push('无');
  else {
    L.push(...table(['id', '量', '时刻', '读数（95% 区间）', '模型中位（80% 区间）', '分位', '记录时的分位'], r.rows.map((x) => {
      const q = x.obs.quantity, ci = readingCi95(x.obs), pr = x.predicted;
      const when = x.obs.tStart !== undefined ? `${isoDay(x.obs.tStart)} 至 ${isoDay(x.obs.t)}` : isoDay(x.obs.t);
      const val = `${fmtValue(q, x.obs.value)}${ci ? `（${fmtBare(q, ci[0])}–${fmtBare(q, ci[1])}）` : ''}`;
      const model = pr ? `${fmtValue(q, pr[1])}（${fmtBare(q, pr[0])}–${fmtBare(q, pr[2])}）` : '—';
      const rec = x.recorded.pit === null ? '—'
        : `${fmtPit(x.recorded.pit)}（${x.isNew ? '本次' : `${x.recorded.modelVersion}，${x.recorded.syncedThrough}`}）`;
      return [x.obs.id, QUANTITY_LABELS[q].label, when, val, model, x.pit === null ? '—' : fmtPit(x.pit), rec];
    })));
    L.push('', `分位是读数在模型预测分布里的位置，只用读数时刻之前知道的信息加权：时刻更早的读数，日期更早的事件，以及其余事件“截至读数时刻`
      + `（不晚于现实同步到的日期）未发生”；低于 ${PIT_REVIEW_LO} 或高于 ${PIT_REVIEW_HI} 就落在 80% 区间之外。`
      + '同一误差链（同一观测量、同一口径版本）上第二条起，分位以链上更早的读数为条件。公开能力读数的分位对世界线和发布滞后 β 一起加权（见「发布滞后」）。'
      + '模型中位是模型读数本身（不含读数误差；收入含每份额收入漂移的中心）。“记录时的分位”是读数第一次出现时算的，审核触发看它。');
    const notes = r.rows.flatMap((x) => [
      ...(x.chain
        ? [`- ${x.obs.id}：与更早的 ${x.chain.earlier} 条读数在同一条误差链上（最近一条 ${x.chain.prevId}，误差相关系数 ${x.chain.r.toFixed(2)}），分位以它们为条件。`]
        : []),
      ...(x.droppedWeight > 0 ? [`- ${x.obs.id}：模型读数不合法的世界线占权重 ${formatPct(x.droppedWeight)}，已剔除，其余重新归一。`] : []),
      ...(!x.skipped && x.pit === null && x.pitNote ? [`- ${x.obs.id}：分位算不了，${x.pitNote}。`] : []),
    ]);
    if (notes.length) L.push('', ...notes);
  }
  L.push('');

  // ---- 发布滞后（v1.5.1）
  L.push('## 发布滞后', '');
  const lg = r.releaseLag, sp = lg.spec;
  L.push(`公开能力读数（时间跨度、翻倍时间、能力指数）对应世界线在 t − D(t) 的状态：D(t) = ${formatNumber(sp.d0Years)} + clamp(β·(t − ${T0.toFixed(1)}), `
    + `−${formatNumber(sp.maxCatchUpYears)}, ${formatNumber(sp.maxExtraYears)}) 年；β（滞后每年多出几年）在似然里对下面几个节点求和（observations.ts 的 RELEASE_LAG）。`
    + '内部读数（frontier: internal）不加滞后。', '');
  // 情形的文字只对 RELEASE_LAG 自己的节点：传进来的设定节点不同（数或个数对不上）就不写情形，免得配错
  const casesMatch = sp.betas.length === RELEASE_LAG.betas.length && sp.betas.every((b, k) => b === RELEASE_LAG.betas[k]);
  L.push(...table(['β', '情形', '先验', '本周后验'], sp.betas.map((b, k) => [
    formatNumber(b), casesMatch ? (RELEASE_LAG.cases[k] ?? '') : '', formatPct(sp.weights[k]), formatPct(lg.now[k]),
  ])));
  L.push('', lg.informative ? '后验是本周全部读数推断的发布滞后（对世界线加权求和）。只看公开读数，分不清“内部真的放慢”和“扣着不发”，两者怎么分主要由 β 的先验定；能分开它们的是内部读数。'
    : '本周没有随 β 变的读数，后验就是先验。');
  L.push('');

  // ---- 未进似然的读数
  L.push('## 未进似然的读数（及原因）', '');
  if (r.notInLikelihood.length === 0) L.push('无');
  for (const s of r.notInLikelihood) L.push(`- ${s.id}：${s.reason}`);
  L.push('');

  // ---- 事件
  L.push('## 事件', '');
  L.push(...renderEvents(r));
  L.push('');
  return L.join('\n');
}

/** 「事件」一节：本周用的现实事件、截止日和进了似然的各项；没进似然的事件及原因。 */
function renderEvents(r: SyncResult): string[] {
  const L: string[] = [];
  const ev = r.events.now;
  if (!ev) {
    L.push('没有打开事件似然（只有测试会这样）。');
    return L;
  }
  L.push(`现实事件截至 ${formatIsoDate(ev.asOf)}（现实同步到的日期）。现实事件 ${r.nextState.eventLikelihood?.events.length ?? 0} 件`
    + `${r.events.invalid.length ? `，另有 ${r.events.invalid.length} 件校验没过` : ''}。`);
  if (ev.censorBeforeStart) {
    L.push('', `这一天早于推演起点（${formatIsoDate(isoOfYear(T0))}）：“截至该日未发生”对所有世界线都一样，不进似然。`);
  }
  if (ev.terms.length === 0) L.push('', '没有进似然的事件项：权重与只用读数逐位相同。');
  else {
    L.push('', ...table(['事件', '现实', '滞后 / 标准差（年）'], ev.terms.map((t) => {
      const tm = EVENT_TIMING[t.kind];
      return [
        EVENT_KIND_LABELS[t.kind],
        t.type === 'happened' ? `${formatIsoDate(t.date)}发生` : `截至 ${formatIsoDate(t.date)} 未发生`,
        `${formatNumber(tm.lagYears)} / ${formatNumber(tm.sigmaYears)}`,
      ];
    })));
    L.push('', `现实记下的日期 = 模型里的日期 + 滞后 + 正态误差；ε = ${EVENT_EPS}（与模型对不上的世界线，权重最多压到 ε 倍）。`
      + '寒冬结束只在寒冬开始也发生了时才算。');
  }
  const skipped = [...r.events.invalid, ...ev.skipped];
  if (skipped.length) {
    L.push('', '没进似然的事件：');
    for (const s of skipped) L.push(`- ${s.kind}（${s.date}）：${s.reason}`);
  }
  const old: EventLikelihood | null = r.events.old;
  if (r.previous) {
    L.push('', r.previous.events
      ? `“本周模型、上次读数和事件”用的是上次存的 ${r.previous.events.count} 件事件，截至 ${formatIsoDate(r.previous.events.asOf)}（进似然 ${old ? old.terms.length : 0} 项）。`
      : '上次的状态文件没有事件似然（那时还没接上）：“本周模型、上次读数和事件”里没有事件项，与上次的算法相同。');
  }
  return L;
}

/** 小数年的年初 → 'YYYY-MM-DD'（只用于整年，例如推演起点）。 */
function isoOfYear(t: number): string {
  return `${Math.round(t)}-01-01`;
}

// ============================================================================
// 主程序
// ============================================================================

function main(): void {
  const args = parseArgs(process.argv.slice(2));

  let previous: SyncState | null = null;
  if (existsSync(args.state)) {
    try {
      previous = parseSyncState(JSON.parse(readFileSync(args.state, 'utf8')));
    } catch (err) {
      die(`状态文件 ${args.state} 读不了：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const t0 = performance.now();
  const ens = runEnsemble(args.n, args.seed, { tEnd: T_END });
  const t1 = performance.now();
  const result = runSync(ens, READINGS, previous, {
    modelVersion: MODEL_VERSION, modelFingerprint: modelFingerprint(), syncedThrough: REALITY_SYNCED_THROUGH, seed: args.seed, events: REAL_EVENTS,
    runtime: `node ${process.version}`,
  });
  const t2 = performance.now();
  process.stderr.write(`推演 ${formatCount(args.n)} 条世界线用时 ${((t1 - t0) / 1000).toFixed(1)} 秒，同步计算 ${((t2 - t1) / 1000).toFixed(1)} 秒\n`);

  const md = render(result);
  if (args.out) {
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, md);
    process.stderr.write(`报告写到 ${args.out}\n`);
  } else {
    process.stdout.write(md);
  }

  if (args.writeState) {
    if (result.hardError) process.stderr.write('有硬错误，没有写状态文件。\n');
    else {
      mkdirSync(dirname(args.state), { recursive: true });
      writeFileSync(args.state, serializeSyncState(result.nextState));
      process.stderr.write(`状态写到 ${args.state}\n`);
    }
  }

  process.exit(result.hardError ? 1 : 0);
}

// 直接运行时才执行（测试或别的脚本可以只引 render）。
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
