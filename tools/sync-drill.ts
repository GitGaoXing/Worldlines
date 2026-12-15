// sync-drill.ts — 回测演练（PLAN.md「现实同步」→「上线前的验收」→ 回测演练）：检验每周现实同步这套做法本身是否校准。
// 世界线从 2019 年初起跑，按时间顺序喂入 2019–2026 年的真实读数（METR 时间跨度、Epoch 能力指数两条前沿纪录序列，分开算），
// 每条读数用更早的读数加权，算它的预测分位；判定分位是否大致均匀。计算全在 src/forecast/drill.ts（纯函数），数据在 src/data/drill2019.ts，
// 这里只排版。默认 5,000 条世界线、种子 20190101（DRILL_RUNS、DRILL_SEED；判定只对默认设定有效）。
// v1.5.1：观测模型带发布滞后（RELEASE_LAG，起点换成世界线的起点 lines.t0，即 2019.0），判定和退出码按它；另列一份只用 D₀ 的结果对照（β 的先验是按 2026 年底的证据定的）。
//
// 用法：npm run sync:drill -- [--n 条数] [--seed 种子] [--out 文件] [--json 文件]
//   --out：报告写到文件（默认打印到标准输出）。--json：另存一份 JSON（每条读数的分位、判定）。用时打印到标准错误。
// 退出码：两条序列都通过为 0；任何一条不通过为 1（同 npm run backtest 只看观测检验）；参数不对也是 1。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  DRILL_CRITERIA, DRILL_DATA_VINTAGE, DRILL_RUNS, DRILL_SEED, DRILL_SERIES, METR_UNRELIABLE_ABOVE_H, type DrillReading,
} from '../src/data/drill2019';
import { ECI_POINTS_PER_DOUBLING, READING_ERROR_CORRELATION, RELEASE_LAG } from '../src/data/observations';
import { ESS_WARN_FRACTION, releaseLagD0Only } from '../src/forecast/calibrate';
import { runDrillSeries, simulateDrillLines, type DrillSeriesResult } from '../src/forecast/drill';
import { PIT_REVIEW_HI, PIT_REVIEW_LO } from '../src/forecast/sync';
import { formatCount, formatPct } from '../src/ui/format';

function die(msg: string): never {
  process.stderr.write(`${msg}\n`);
  process.exit(1);
}

interface Args { n: number; seed: number; out: string | null; json: string | null }

function parseArgs(argv: readonly string[]): Args {
  const a: Args = { n: DRILL_RUNS, seed: DRILL_SEED, out: null, json: null };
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
      case '--out': a.out = resolve(value()); break;
      case '--json': a.json = resolve(value()); break;
      default: die(`不认识的参数 ${arg}。用法：npm run sync:drill -- [--n 条数] [--seed 种子] [--out 文件] [--json 文件]`);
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

const sig3 = (x: number): string => (Math.abs(x) >= 100 ? x.toFixed(0) : `${+x.toPrecision(3)}`);
/** 时间跨度：小时 → 秒 / 分钟 / 小时。 */
function fmtHours(h: number): string {
  if (!Number.isFinite(h)) return '—';
  if (h < 1 / 60) return `${sig3(h * 3600)} 秒`;
  if (h < 1) return `${sig3(h * 60)} 分钟`;
  return `${sig3(h)} 小时`;
}
const fmtEci = (x: number): string => (Number.isFinite(x) ? x.toFixed(1) : '—');
const fmtOf = (q: string): ((x: number) => string) => (q === 'horizonHours' ? fmtHours : fmtEci);
const fmtPit = (p: number): string => (p < 0.01 || p > 0.99 ? p.toFixed(4) : p.toFixed(3));
const yes = (b: boolean): string => (b ? '通过（PASS）' : '不通过（FAIL）');

function renderSeries(r: DrillSeriesResult<DrillReading>): string[] {
  const L: string[] = [];
  const s = r.spec, fmt = fmtOf(s.quantity), corr = READING_ERROR_CORRELATION[s.quantity];
  L.push(`## ${s.label}`, '');
  L.push(`口径版本 ${s.version}；误差链 τ = ${corr ? corr.tauYears : '—'} 年、独立的一份 f = ${corr ? corr.f : '—'}（observations.ts 的 READING_ERROR_CORRELATION，与每周同步相同）。`, '');
  for (const a of r.prepared.anchors) {
    L.push(`- 锚（不算读数）：${a.model}，${a.releaseDate}，${fmt(a.value)}。${a.note ?? ''}`);
  }
  for (const c of r.prepared.collapsed) {
    L.push(`- 同一天合并（${c.kept.releaseDate}）：留 ${c.kept.model}（${fmt(c.kept.value)}），丢 ${c.dropped.map((d) => `${d.model}（${fmt(d.value)}）`).join('、')}。`);
  }
  for (const b of r.prepared.beforeStart) L.push(`- 不晚于世界线起点，不进演练：${b.model}（${b.releaseDate}）。`);
  L.push('');
  L.push(...table(['日期', '模型', '读数（95% 区间）', '模型 p10 / p50 / p90', 'PIT', '80% 外', '有效样本'], r.rows.map((x) => {
    const o = x.obs, ci = o.ci95;
    const flags = [
      ...(s.quantity === 'horizonHours' && o.value > METR_UNRELIABLE_ABOVE_H ? [`高于 ${METR_UNRELIABLE_ABOVE_H} 小时`] : []),
      ...(o.ciSource === null ? ['区间借自相邻纪录'] : []),
    ];
    const pr = x.predicted;
    return [
      o.releaseDate, `${o.model}${flags.length ? `（${flags.join('，')}）` : ''}`,
      `${fmt(o.value)}${ci ? `（${fmt(ci[0])}–${fmt(ci[1])}）` : ''}`,
      pr ? `${fmt(pr[0])} / ${fmt(pr[1])} / ${fmt(pr[2])}` : '—',
      x.pit === null ? `—（${x.note ?? '算不了'}）` : fmtPit(x.pit),
      x.outside === null ? '—' : x.outside ? (x.pit! < PIT_REVIEW_LO ? '是，偏低' : '是，偏高') : '',
      `${formatCount(Math.round(x.ess))}（${formatPct(x.essFraction)}）`,
    ];
  })));
  L.push('');
  L.push('PIT 是读数在模型预测分布里的分位，只用日期更早的读数加权；误差链上第二条起以链上更早的读数为条件（同每周同步）。'
    + `低于 ${PIT_REVIEW_LO} 或高于 ${PIT_REVIEW_HI} 即落在 80% 区间之外。模型 p10 / p50 / p90 是模型读数本身（不加读数误差），有效样本是算这条分位用的权重的。`, '');
  const v = r.verdict;
  L.push(`- 分位个数 n = ${v.n}。`);
  L.push(`- KS 距离 D = ${v.ks.d.toFixed(3)}，界 ${DRILL_CRITERIA.ksCoef}/√${v.n} = ${v.ks.bound.toFixed(3)}：${v.ks.pass ? '通过' : '不通过'}。`);
  L.push(`- 落在 80% 区间之外 ${v.outside.count} 条，界 Binomial(${v.n}, ${DRILL_CRITERIA.outsideProb}) 的 ${DRILL_CRITERIA.outsideQuantile * 100}% 分位 = ${v.outside.bound} 条：`
    + `${v.outside.pass ? '通过' : '不通过'}。`);
  L.push(`- 判定：${yes(v.pass)}。`);
  L.push(`- 全部读数加权后的有效样本量 ${formatCount(Math.round(r.finalEss))} 条，占 ${formatPct(r.finalEssFraction)}`
    + `${r.lowFinalEss ? `，低于 ${formatPct(ESS_WARN_FRACTION)}：后面几条的分位由少数世界线决定，蒙特卡洛噪声大` : ''}。`
    + (r.lowEssFrom ? `算分位用的权重从 ${r.rows.find((x) => x.obs.id === r.lowEssFrom)?.obs.model ?? r.lowEssFrom} 起有效样本低于 ${formatPct(ESS_WARN_FRACTION)}，这以后的分位噪声大。` : ''));
  if (r.skipped.length) L.push(`- 似然跳过的读数（不该有）：${r.skipped.map((x) => `${x.id}（${x.reason}）`).join('；')}。`);
  if (r.betaPosterior) {
    L.push(`- 发布滞后 β 的后验（全部读数加权后；先验 ${betaList(r.releaseLag.weights)}）：${betaList(r.betaPosterior)}。`);
  }
  const lo = r.pits.filter((p) => p < 0.5).length;
  L.push(`- 分位列表（按日期）：${r.pits.map((p) => p.toFixed(3)).join('、')}。低于 0.5 的 ${lo} 条，高于等于 0.5 的 ${r.pits.length - lo} 条。`);
  L.push('');
  return L;
}

/** β 各节点的权重：“β −0.2 10%、0 25%、……”。 */
const betaList = (w: readonly number[]): string => RELEASE_LAG.betas.map((b, k) => `${b} ${formatPct(w[k])}`).join('、');

function render(
  results: DrillSeriesResult<DrillReading>[], d0Only: DrillSeriesResult<DrillReading>[], a: Args, simSeconds: number, tStart: number,
): string {
  const L: string[] = [];
  const isDefault = a.n === DRILL_RUNS && a.seed === DRILL_SEED;
  L.push('# 回测演练：2019 年起跑，按时间顺序喂入 2019–2026 年的真实读数', '');
  L.push(`世界线 ${formatCount(a.n)} 条，种子 ${a.seed}（与 npm run backtest 的默认种子相同），2019 先验（PRIORS_2019，v1.5），起点 2019-01-01，推到 2027-01-01。`
    + `${isDefault ? '' : `**不是默认设定（${formatCount(DRILL_RUNS)} 条、种子 ${DRILL_SEED}），只作对照，判定以默认设定为准。**`}`);
  L.push('检验的是每周现实同步这套做法本身（观测模型、误差链、加权）是否校准，不是预测；不构成任何投资建议。', '');
  L.push(`判定标准（${DRILL_CRITERIA.decided} 定，第一次运行之前写死，PLAN.md「现实同步」→「上线前的验收」）：两条序列分开算，每条的分位个数记作 n，`
    + `两条都要满足 KS 距离 < ${DRILL_CRITERIA.ksCoef}/√n，且落在 80% 区间之外的条数 ≤ Binomial(n, ${DRILL_CRITERIA.outsideProb}) 的 ${DRILL_CRITERIA.outsideQuantile * 100}% 分位。`
    + '读数之间相关，两个检验偏宽松，结果照列。没过就触发一次世界模型审核，不调参数、不换种子、不改判定。', '');
  L.push(`观测模型与每周同步相同，含发布滞后（v1.5.1，observations.ts 的 RELEASE_LAG）：公开纪录对应世界线在 t − D(t) 的状态，`
    + `D(t) = ${RELEASE_LAG.d0Years} + clamp(β·(t − ${tStart.toFixed(1)}), −${RELEASE_LAG.maxCatchUpYears}, ${RELEASE_LAG.maxExtraYears}) 年，β 取 ${RELEASE_LAG.betas.join(' / ')}，`
    + `先验权重 ${RELEASE_LAG.weights.map((w) => formatPct(w)).join(' / ')}，在似然里求和。β 的先验是按 2026 年底的证据定的，用到 2019 年起的读数不对题，`
    + '所以下面另列一份只用起点滞后 D₀ 的结果（不判定，只对照）。', '');
  L.push('## 总判定', '');
  L.push(...table(['序列', 'n', 'KS D（界）', '80% 外（界）', '最终有效样本', '判定'], results.map((r) => [
    r.spec.label, String(r.verdict.n), `${r.verdict.ks.d.toFixed(3)}（${r.verdict.ks.bound.toFixed(3)}）`,
    `${r.verdict.outside.count}（${r.verdict.outside.bound}）`, `${formatCount(Math.round(r.finalEss))}（${formatPct(r.finalEssFraction)}）`, yes(r.verdict.pass),
  ])));
  L.push('');
  L.push('## 对照：只用起点滞后 D₀（β 恒为 0）', '');
  L.push(...table(['序列', 'n', 'KS D（界）', '80% 外（界）', '最终有效样本', '判定'], d0Only.map((r) => [
    r.spec.label, String(r.verdict.n), `${r.verdict.ks.d.toFixed(3)}（${r.verdict.ks.bound.toFixed(3)}）`,
    `${r.verdict.outside.count}（${r.verdict.outside.bound}）`, `${formatCount(Math.round(r.finalEss))}（${formatPct(r.finalEssFraction)}）`, yes(r.verdict.pass),
  ])));
  L.push('');
  for (const r of d0Only) {
    const lo = r.rows.filter((x) => x.pit !== null && x.pit < PIT_REVIEW_LO).length, hi = r.rows.filter((x) => x.pit !== null && x.pit > PIT_REVIEW_HI).length;
    L.push(`- ${r.spec.label}：80% 区间之外偏低 ${lo} 条、偏高 ${hi} 条；分位 ${r.pits.map((p) => p.toFixed(3)).join('、')}。`);
  }
  L.push('');
  for (const r of results) L.push(...renderSeries(r));

  L.push('## 注意', '');
  L.push(`- 数据是两家现在公布的数，已按后来的方法重算过，不是当年首发的数（下载于 ${DRILL_DATA_VINTAGE}）：METR 是 2026-01-29 换 TH1.1、2026-03-03 修正正则化之后的值；`
    + 'Epoch 是 2026-11-04 改成贝叶斯模型、整段历史重拟合之后的值。当年同步时看到的数会不一样。');
  const above = results.flatMap((r) => r.rows.filter((x) => x.obs.quantity === 'horizonHours' && x.obs.value > METR_UNRELIABLE_ABOVE_H));
  if (above.length) {
    L.push(`- METR 说 ${METR_UNRELIABLE_ABOVE_H} 小时以上的读数用现有任务集测不准；${above.map((x) => `${x.obs.model} ${fmtHours(x.obs.value)}`).join('、')}在这之上，照用，表里标出。`);
  }
  L.push('- METR：起点锚 GPT-2 不算读数（2019 先验的 H0 就是用它定的）。TH1.1 文件里 GPT-2、davinci-002、gpt-3.5-turbo-instruct 仍是 TH1.0 的估计（METR 没有重估），'
    + '在同一个文件里拼接；别的任务集（TH1.0、TH2、两者合并）不拼进来。区间用 METR 给的 95% 区间。');
  L.push('- ECI：区间是 Epoch 的 90% 可信区间，按 1.96/1.645 把两侧半宽放大，换成同步用的 95% 口径。两个刻度锚（Claude 3.5 Sonnet = 130、GPT-5 = 150）没有区间，'
    + '借相邻两条纪录 90% 半宽的平均（两侧分别平均），再同样换成 95%。');
  L.push(`- ECI 的模型读数：ECI(t) = ECI(锚) + ${ECI_POINTS_PER_DOUBLING}·log2(H(t)/H(锚))，锚是序列第一条纪录 LLaMA-65B（2023-02-24），不是推演用的 2026-11 起点值`
    + '（那样会把后来的事实泄进 2023 年的读数）。每 5 分一次翻倍的斜率本身是用后来的数据定的（GPT-5 到 GPT-6 Astra 核对），是较轻的泄漏；锚点自己的误差不计。'
    + 'LLaMA-65B 是 Epoch 表里最早的一批模型（2023-02-24 之前没有任何模型），这个纪录是“序列第一条”造成的，不代表当天真正的前沿，锚点可能偏低。');
  L.push('- 不完全是样本外：2019 先验只换起点相关的项，结构性先验照搬 2027 年的，其中 κ 和 g_S0 本来就是参照 2019–2026 年这段历史定的'
    + '（WORLD_MODEL.md「校准与回测」），所以时间跨度这条序列有样本内的成分。');
  L.push('- 模型侧：时间跨度按周记录（第 k 周 = 第 k 次 step 的推导量，与推演网格同一口径），读数日期落在两周之间时在 log10 空间线性插值。'
    + '推演的网格 2027–2045 年是每季度一点，这里更密。');
  L.push('- 同一误差链上相隔很近的读数、同一批模型在两条序列里都出现：两条序列各自判定，没有合在一起算。', '');
  L.push(`（世界线推演用时 ${simSeconds.toFixed(1)} 秒）`, '');
  return L.join('\n');
}

// ============================================================================
// 主程序
// ============================================================================

function main(): void {
  const a = parseArgs(process.argv.slice(2));
  const t0 = performance.now();
  const lines = simulateDrillLines(a.n, a.seed);
  const t1 = performance.now();
  const results = DRILL_SERIES.map((spec) => runDrillSeries(lines, spec, RELEASE_LAG));
  const d0Only = DRILL_SERIES.map((spec) => runDrillSeries(lines, spec, releaseLagD0Only(RELEASE_LAG)));
  const t2 = performance.now();
  process.stderr.write(`推演 ${formatCount(a.n)} 条世界线用时 ${((t1 - t0) / 1000).toFixed(1)} 秒，演练计算 ${((t2 - t1) / 1000).toFixed(1)} 秒\n`);

  const md = render(results, d0Only, a, (t1 - t0) / 1000, lines.t0);
  if (a.out) {
    mkdirSync(dirname(a.out), { recursive: true });
    writeFileSync(a.out, md);
    process.stderr.write(`报告写到 ${a.out}\n`);
  } else process.stdout.write(md);

  if (a.json) {
    const out = {
      n: a.n, seed: a.seed, criteria: DRILL_CRITERIA, vintage: DRILL_DATA_VINTAGE, releaseLag: RELEASE_LAG,
      d0Only: d0Only.map((r) => ({ id: r.spec.id, verdict: r.verdict, pits: r.pits })),
      series: results.map((r) => ({
        id: r.spec.id, label: r.spec.label, version: r.spec.version, verdict: r.verdict, betaPosterior: r.betaPosterior,
        finalEss: r.finalEss, finalEssFraction: r.finalEssFraction, lowEssFrom: r.lowEssFrom,
        anchors: r.prepared.anchors.map((x) => x.id),
        collapsed: r.prepared.collapsed.map((c) => ({ kept: c.kept.id, dropped: c.dropped.map((d) => d.id) })),
        rows: r.rows.map((x) => ({
          id: x.obs.id, model: x.obs.model, releaseDate: x.obs.releaseDate, t: x.obs.t, value: x.obs.value, ci95: x.obs.ci95,
          pit: x.pit, outside: x.outside, predicted: x.predicted, ess: x.ess, conditionedOn: x.conditionedOn, chain: x.chain,
        })),
      })),
    };
    mkdirSync(dirname(a.json), { recursive: true });
    writeFileSync(a.json, `${JSON.stringify(out, null, 2)}\n`);
    process.stderr.write(`JSON 写到 ${a.json}\n`);
  }

  process.exit(results.every((r) => r.verdict.pass) ? 0 : 1);
}

main();
