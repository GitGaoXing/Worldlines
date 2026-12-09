// backtest.ts — 回测命令行：世界层从 2019-01-01 起跑，推到 2026 年底，和实际值比。
// 用法：npm run backtest -- [条数=2000] [种子=20190101] [--json 输出文件] [--ar-threshold horizon] [--model v1.4]
//   --ar-threshold horizon：AR 门槛用 v1.3.1 的旧式 log10(H_AR/H0)/κ（v1.4 的对照）；其余检验与 v1.3.1 逐位相同，另多出“2027 年前没到 AR”一行。
//   --model v1.4：v1.4 的先验（v 0.95，0.58–1.47；θ = 1；v1.5 的对照），全部检验与 v1.4 逐位相同。
// 指标分四类分别打印（src/forecast/backtest.ts 的 INDICATOR_CLASSES）：观测检验、自洽性检验、参考、待 M2。
// 退出码：只有观测检验（observed）的指标落在模型 80% 区间外才返回 1。自洽性检验（与 2027 起点设定比）照样判定并单独汇总，
// 不通过不改退出码，但会在输出和 JSON 里列出。

import { writeFileSync } from 'node:fs';
import {
  ACTUAL_2026, FALCON_2019, FALCON_2026, PRIOR_2019_KEPT, PRIOR_2019_REPLACED, priors2019For, SENSITIVITY_2019, STANDALONE_SEED_SALT,
  STARLINK_BACKTEST, STARLINK_SUBSCRIBERS_TABLE, START_2019, type BacktestDatum,
} from '../src/data/backtest2019';
import { PRIOR_MODELS, PRIORS, type PriorModel, type PriorSpec } from '../src/data/priors';
import {
  anyObservedMiss, backtestModel, evaluateIndicators, falconCostInputs, falconMidDraw, INDICATOR_CLASSES, INDICATORS, judge, quantileOf, runBacktest,
  sensitivitySetup, starlinkByCountPointForecast, starlinkByCountSample, starlinkCapacityIndexAt, starlinkCapacityPointForecast,
  starlinkCapacitySample, starlinkCapacitySetups, START_2019_WORLD, summarizeClass,
  type Indicator, type IndicatorResult, type Verdict,
} from '../src/forecast/backtest';

const args = process.argv.slice(2);
const flag = (name: string): string | true | null => { const i = args.indexOf(name); return i < 0 ? null : (args[i + 1] ?? true); };
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && (args[i - 1] === '--json' || args[i - 1] === '--ar-threshold' || args[i - 1] === '--model')));
const N = +(pos[0] || 2000), seed = +(pos[1] || 20190101);
const arThreshold = flag('--ar-threshold') === 'horizon' ? 'horizon' : 'share';
const modelFlag = flag('--model');
if (modelFlag !== null && !PRIOR_MODELS.includes(modelFlag as PriorModel)) throw new Error(`--model 只认 ${PRIOR_MODELS.join(' / ')}`);
const model = backtestModel({ arThreshold, model: (modelFlag as PriorModel | null) ?? undefined });
const PRIORS_2019 = priors2019For(model);

// ---------------------------------------------------------------------------
// 格式
// ---------------------------------------------------------------------------

const sig3 = (x: number): string => (Math.abs(x) >= 100 ? x.toFixed(0) : +x.toPrecision(3) + '');
function fmt(x: number, unit: string): string {
  if (!Number.isFinite(x)) return '—';
  switch (unit) {
    case 'h':
      if (x < 1 / 60) return sig3(x * 3600) + ' 秒';
      if (x < 1) return sig3(x * 60) + ' 分钟';
      return sig3(x) + ' 小时';
    case 'OOM': return x.toFixed(2) + ' OOM';
    case 'USD/yr': return sig3(x / 1e8) + ' 亿美元';
    case 'USD/kg': return sig3(x) + ' 美元/kg';
    case 'GW': return sig3(x) + ' GW';
    case 'GW/yr': return sig3(x) + ' GW/年';
    case '份额': return (x * 100 < 1 ? +(x * 100).toPrecision(2) : +(x * 100).toFixed(1)) + '%';
    case '×': return x.toFixed(2) + ' 倍';
    case 'count': return sig3(x / 1e4) + ' 万';
    case 'count/yr': return sig3(x) + ' 台/年';
    case 'nat/yr': return x.toFixed(2) + '/年';
    case '× 2027 值': return '2027 年值 × ' + +x.toPrecision(3);
    case '是否': return x === 1 ? '是' : x === 0 ? '否' : (x * 100).toFixed(1) + '%';
    default: return sig3(x) + ' ' + unit;
  }
}
const range = (d: BacktestDatum): string => (d.range ? `（${fmt(d.range[0], d.unit)}–${fmt(d.range[1], d.unit)}）` : '');
const pct = (x: number): string => (x * 100).toFixed(0) + '%';

function priorText(s: PriorSpec): string {
  switch (s.kind) {
    case 'asymLog10': return `中位 ${+s.median.toPrecision(3)} ${s.unit}，log10 标准差 下 ${s.scaleLo} / 上 ${s.scaleHi}`;
    case 'normal': return `正态 ${s.mean}（90%: ${s.p5}–${s.p95}）${s.unit}`;
    case 'lognormal': return `对数正态 中位 ${s.median}（90%: ${s.p5}–${s.p95}）${s.unit}`;
    case 'uniform': return `均匀 ${s.min}–${s.max} ${s.unit}`;
    case 'switchUniform': return `${pct(s.prob)} 概率取 ${s.min}–${s.max}`;
    case 'bernoulli': return `概率 ${pct(s.prob)}`;
    case 'fixed': return `固定 ${s.value}`;
  }
}

function verdictText(ind: Indicator, v: Verdict): string {
  if (ind.shareTest && v.share !== undefined) {
    const line = `通过线 ≥ ${pct(ind.shareTest.minShare)}`;
    return v.inside ? `通过（与实际一致的世界线占 ${(v.share * 100).toFixed(1)}%，${line}）` : `不通过：与实际一致的世界线只占 ${(v.share * 100).toFixed(1)}%（${line}）`;
  }
  if (v.inside) return `在 80% 区间内（实际值位于模型分布的 ${pct(v.rank)} 分位）`;
  const where = v.side === 'below' ? '低于 p10' : '高于 p90';
  const by = ind.logSpace ? `，是端点的 ${+v.ratio.toPrecision(2)} 倍` : '';
  const gap = `差 ${v.gap > 0 ? '+' : '−'}${fmt(Math.abs(v.gap), ind.unit)}`;
  const overlap = v.rangeOverlaps === null ? '' : v.rangeOverlaps ? '；实际值自己的区间与模型区间有重叠' : '；实际值自己的区间也在模型区间外';
  return `区间外：实际值${where}，${gap}${by}，位于模型分布的 ${(v.rank * 100).toFixed(1)}% 分位${overlap}`;
}

// ---------------------------------------------------------------------------
// 主运行
// ---------------------------------------------------------------------------

const t0 = performance.now();
const run = runBacktest({ n: N, seed, arThreshold, model });
const results = evaluateIndicators(run);

console.log(`回测：世界层从 ${START_2019_WORLD.label} 起跑到 2026 年底　N=${N}　种子=${seed}${arThreshold === 'horizon' ? '　AR 门槛：v1.3.1 旧式（对照）' : model === 'v1.4' ? '　先验：v1.4（对照）' : ''}`);
console.log('这是情景检验，不是预测；不构成任何投资建议。\n');

console.log('== 2019 年初的起点 ==');
for (const d of Object.values(START_2019) as BacktestDatum[]) {
  console.log(`  ${d.label}：${fmt(d.value, d.unit)}${range(d)}　[${d.asOf}] ${d.source}`);
}
console.log('\n== 2019 先验（只换起点相关项；其余与 2027 的 PRIORS 相同）==');
for (const s of PRIORS_2019) {
  const r = PRIOR_2019_REPLACED[s.key];
  if (!r) continue;
  const old = PRIORS.find((x) => x.key === s.key)!;
  console.log(`  ${s.key.padEnd(11)} ${priorText(s)}　（2027：${priorText(old)}）`);
}
console.log('  有意照搬 2027 的起点相关项：' + Object.keys(PRIOR_2019_KEPT).join('、') + '（理由见 src/data/backtest2019.ts）');

console.log('\n== 指标：实际值 vs 模型 p10 / p50 / p90 ==');
for (const { cls, title, explain } of INDICATOR_CLASSES) {
  const rs = results.filter((r) => r.indicator.kind === cls);
  if (!rs.length) continue;
  console.log(`\n---- ${title} ----\n  ${explain}`);
  for (const r of rs) {
    const ind = r.indicator;
    const mark = r.verdict ? (r.verdict.inside ? '　✓' : '　✗') : '';
    console.log(`\n${ind.label}${mark}`);
    console.log(`  实际值：${fmt(ind.actual.value, ind.unit)}${range(ind.actual)}　[${ind.actual.asOf}] ${ind.actual.source}`);
    if (!r.verdict) { console.log(`  模型值：无。${ind.note}`); continue; }
    const v = r.verdict;
    if (ind.shareTest && v.share !== undefined) console.log(`  模型：与实际一致的世界线占 ${(v.share * 100).toFixed(1)}%（份额检验，不用 80% 区间）`);
    else console.log(`  模型：${fmt(v.p10, ind.unit)} / ${fmt(v.p50, ind.unit)} / ${fmt(v.p90, ind.unit)}${ind.derived ? `　（${ind.derived}）` : ''}`);
    console.log(`  判定：${verdictText(ind, v)}`);
    console.log(`  口径：${ind.note}`);
  }
}

// ---- 汇总：观测检验决定退出码；自洽性检验单独汇总，不通过的逐条列出
const obsSum = summarizeClass(results, 'observed'), conSum = summarizeClass(results, 'consistency');
const failList = (fs: IndicatorResult[]): string => (fs.length ? '；不通过：' + fs.map((r) => r.indicator.label).join('、') : '');
const summaryLines = [
  `观测检验 ${obsSum.passed}/${obsSum.judged} 通过${failList(obsSum.failed)}（决定退出码）`,
  `自洽性检验 ${conSum.passed}/${conSum.judged} 通过${failList(conSum.failed)}（不改退出码）`,
];
console.log('\n== 汇总 ==');
for (const l of summaryLines) console.log('  ' + l);

// ---- 诊断：G 拆成硬件和软件，电力是否封顶
const q3 = (f: (r: (typeof run.lines)[number]) => number, d = 2): string =>
  [0.1, 0.5, 0.9].map((q) => quantileOf(run.lines.map(f), q).toFixed(d)).join(' / ');
console.log('\n== 诊断（p10 / p50 / p90）==');
console.log(`  有效算力 G（2019→2026 年底）：${q3((l) => l.atEnd.G)} OOM　其中硬件 ${q3((l) => l.atEnd.hardwareOOM)}，软件 ${q3((l) => l.atEnd.softwareOOM)}`);
console.log(`  AI 用电增长：${q3((l) => Math.log10(l.atEnd.aiPowerGW / START_2019_WORLD.p0GW))} OOM　（实际约 ${Math.log10(35 / START_2019_WORLD.p0GW).toFixed(2)}）`);
console.log(`  2026 年底那一周电力封顶的世界线占比：${pct(run.lines.filter((l) => l.atEnd.powerCapBinds).length / N)}`);
console.log(`  κ：${q3((l) => l.p.kappa)}　起点时间跨度：${q3((l) => l.p.H0 * 3600, 1)} 秒　G_AR：${q3((l) => l.p.G_AR, 1)} OOM　v：${q3((l) => l.p.v)}`);
{
  // v1.4：2027 年前已到 AR 的世界线占比，以及只按“没到 AR”筛选后 v 的分布（看这条观测对 v 的约束有多强）
  const notAR = run.lines.filter((l) => !l.arReached);
  const vq = (ls: typeof run.lines): string => [0.1, 0.5, 0.9].map((q) => quantileOf(ls.map((l) => l.p.v), q).toFixed(2)).join(' / ');
  console.log(`  2027 年前已到 AR 的世界线：${((1 - notAR.length / N) * 100).toFixed(1)}%　v（全部）${vq(run.lines)}　v（只看没到 AR 的）${notAR.length ? vq(notAR) : '—'}`);
}

// ---- 敏感度
// 不依赖世界线的两项（入轨成本、Starlink）在各行里结果相同，不放进这张表；它们自己的敏感度见下一节。
const counted = INDICATORS.filter((i) => i.kind !== 'pending' && !i.sample);
console.log('\n== 敏感度：换一个合理的起点选择，判定怎么变 ==');
console.log('  每格：模型 p50（实际值在模型分布里的分位）✓ = 在 80% 区间内，✗ = 区间外；同一种子。');
const head = ['选择'.padEnd(36), ...counted.map((i) => i.id.padStart(16))].join('');
console.log('  ' + head);
const cell = (r: IndicatorResult): string => {
  const v = r.verdict!;
  if (r.indicator.shareTest && v.share !== undefined) return `${(v.share * 100).toFixed(1)}%${v.inside ? '✓' : '✗'}`.padStart(16);
  return `${fmt(v.p50, r.indicator.unit).replace(' OOM', '').replace(' 亿美元', '亿').replace(' 小时', 'h').replace(' 倍', '×')}(${(v.rank * 100).toFixed(0)}%)${v.inside ? '✓' : '✗'}`.padStart(16);
};
const sensRows: { id: string; label: string; results: IndicatorResult[] }[] = [{ id: 'base', label: '主运行', results }];
for (const alt of SENSITIVITY_2019) {
  const { priors, start } = sensitivitySetup(alt, model);
  sensRows.push({ id: alt.id, label: alt.label, results: evaluateIndicators(runBacktest({ n: N, seed, priors, start, arThreshold, model }), counted) });
}
for (const row of sensRows) {
  const rs = row.results.filter((r) => r.verdict);
  console.log('  ' + row.label.padEnd(36 - Math.max(0, [...row.label].filter((c) => c.charCodeAt(0) > 255).length)) + rs.map(cell).join(''));
}
console.log('\n  各选择的理由：');
for (const alt of SENSITIVITY_2019) console.log(`  - ${alt.label}：${alt.why}`);

// ---- 游戏层的两项：输入拆分、点估计、Starlink 截止日敏感度
console.log('\n== 游戏层的两项（不依赖世界线）==');
{
  const mid = falconMidDraw(), ci = falconCostInputs(mid);
  const mUsd = (x: number): string => sig3(x / 1e6) + ' 百万美元';
  const parts = {
    amort: ci.vehicleCostUsd / ci.reuses, refurb: ci.refurbFraction * ci.vehicleCostUsd,
    oneOff: ci.propellantUsdPerFlight, pad: (ci.padFixedUsdPerYear * ci.pads) / ci.flightsPerYear,
  };
  const total = parts.amort + parts.refurb + parts.oneOff + parts.pad;
  console.log('  入轨成本：输入取区间中点时的每次飞行拆分');
  console.log(`    总成本 T ${mUsd(FALCON_2019.listPrice.value * (1 - mid.grossMargin))}；可复用部分摊销 V/N ${mUsd(parts.amort)}（N = ${mid.reuses.toFixed(1)}）；`
    + `翻修 ${mUsd(parts.refurb)}；二级 + 推进剂 ${mUsd(parts.oneOff)}；发射台分摊 ${mUsd(parts.pad)}（${ci.flightsPerYear} 次/年）`);
  console.log(`    合计 ${mUsd(total)} ÷ ${ci.payloadKg} kg = ${fmt(total / ci.payloadKg, 'USD/kg')}；实际值（第三方估计）${fmt(ACTUAL_2026.launchCostPerKg.value, 'USD/kg')}${range(ACTUAL_2026.launchCostPerKg)}；`
    + `挂牌价 ${fmt(ACTUAL_2026.falconListPricePerKg2026.value, 'USD/kg')}（对照，不比）`);
  console.log(`    区间输入：毛利率 ${FALCON_2019.grossMargin.lo}–${FALCON_2019.grossMargin.hi}，翻修比例 ${FALCON_2019.refurbFraction.lo}–${FALCON_2019.refurbFraction.hi}，`
    + `推进剂 ${FALCON_2019.propellant.lo / 1e3}–${FALCON_2019.propellant.hi / 1e3} 千美元，N ${FALCON_2026.reuses.lo}–${FALCON_2026.reuses.hi}，`
    + `2026 年次数 ${FALCON_2026.flightsPerYear.lo}–${FALCON_2026.flightsPerYear.hi}（来源与理由见 src/data/backtest2019.ts）`);

  const actualS = ACTUAL_2026.starlinkSubscribers.value;
  const kText = (k: number | null): string => (k === null ? '无上限' : k < 1 ? k.toExponential(3) : k.toFixed(0));
  console.log('  Starlink（上限按容量）：主方法与预先定好的敏感性（只有主方法进入判定；其余只列结果）：');
  for (const st of starlinkCapacitySetups()) {
    const p = starlinkCapacityPointForecast(st);
    const v = judge(starlinkCapacitySample(N, seed ^ STANDALONE_SEED_SALT.starlink, st), actualS);
    console.log(`    ${st.label}${st.id === 'main' ? '（主判定）' : ''}${st.inSample ? '【样本内】' : ''}：截止 ${st.cutoff}，${p.fit.pairs} 个点对，r ${p.fit.r.toFixed(2)}/年，`
      + `k ${kText(p.fit.k)}（户/容量单位）；从 ${p.fit.tLast.toFixed(3)} 的 ${fmt(p.fit.nLast, 'count')} 外推；点估计 ${fmt(p.value, 'count')}；`
      + `p10 / p50 / p90 ${fmt(v.p10, 'count')} / ${fmt(v.p50, 'count')} / ${fmt(v.p90, 'count')}；实际值在 ${(v.rank * 100).toFixed(0)}% 分位 ${v.inside ? '✓' : '✗'}`);
  }
  const cIdx = starlinkCapacityIndexAt;
  console.log(`    容量指数 C（V1 等效在运行卫星）：2023.0 ${cIdx(2023.0).toFixed(0)}，2025.0 ${cIdx(2025.0).toFixed(0)}，2026.0 ${cIdx(2026.0).toFixed(0)}，2026.75 ${cIdx(2026.75).toFixed(0)}；`
    + `每单位 C 的订户：2022.958 ${(1.0e6 / cIdx(2022.958)).toFixed(0)}，2026.75 ${(actualS / cIdx(2026.75)).toFixed(0)}`);
  const pf = starlinkByCountPointForecast(), f = pf.fit;
  console.log(`  Starlink（按颗数，上一轮的主方法，已被取代）：截止 ${STARLINK_BACKTEST.cutoff}，${f.points} 个点；r = ${f.r.toFixed(3)}/年，K = ${f.K === null ? '无上限' : fmt(f.K, 'count')}，`
    + `每颗在运行卫星 ${f.subsPerSatellite === null ? '—' : f.subsPerSatellite.toFixed(0)} 户；点估计 ${fmt(pf.value, 'count')}`);
  console.log('    按颗数的截止日敏感度（上一轮预先定好的，保留）：');
  for (const c of [STARLINK_BACKTEST.cutoff, ...STARLINK_BACKTEST.sensitivityCutoffs].sort((x, y) => x - y)) {
    const used = STARLINK_SUBSCRIBERS_TABLE.filter((q) => q.t < c).length;
    if (used < 3) { console.log(`      截止 ${c}：只有 ${used} 个点，不够拟合`); continue; }
    const p = starlinkByCountPointForecast(c);
    const v = judge(starlinkByCountSample(N, seed ^ STANDALONE_SEED_SALT.starlink, c), actualS);
    console.log(`      截止 ${c}：${used} 点，点估计 ${fmt(p.value, 'count')}；p10 / p50 / p90 ${fmt(v.p10, 'count')} / ${fmt(v.p50, 'count')} / ${fmt(v.p90, 'count')}；`
      + `实际值在 ${(v.rank * 100).toFixed(0)}% 分位 ${v.inside ? '✓' : '✗'}`);
  }
}

// ---- 这个检验能说明什么
console.log('\n== 这个检验能说明什么、不能说明什么 ==');
console.log(`- 结果：${summaryLines.join('；')}。`);
console.log('- 部分是样本内检验。κ 是用 METR 2019 年以来的时间跨度翻倍时间反推的；g_S0（软件效率）来自 Epoch 覆盖 2012–2023 年的研究；');
console.log('  g_η（每瓦算力）和 2027 年的 g_K0 也来自覆盖这段时期的 Epoch 趋势。时间跨度这一项能过，很大程度上是因为 κ 本来就是照它定的。');
{
  // 数字从数据项里读，不写死（先验改了这句话跟着变）。
  const aR = ACTUAL_2026.researchAutomation2027, sp = ACTUAL_2026.researchSpeedup2027, cog = ACTUAL_2026.cognitiveInUse2027;
  console.log(`- 2027 年的几项“实际值”不是观测：a_R0 的 ${aR.range ? `${aR.range[0]}–${aR.range[1]}` : aR.value}、研究提速 ${sp.value} 倍、`
    + `认知类在用份额（约 ${(cog.value * 100).toFixed(2)}%）都是 2027 起点的先验或设定值。`);
}
console.log('  这几项检验的是“从 2019 起跑能不能到达 2027 年预测的起点”，即两套起点设定是否自洽，所以单列为自洽性检验，不决定退出码。');
// 未解决的问题：认知类在用份额（数字从本次运行和敏感度里读，不写死）
const aCogRes = results.find((r) => r.indicator.id === 'aCog2027');
if (aCogRes?.verdict) {
  const v = aCogRes.verdict, u = aCogRes.indicator.unit;
  const sensCell = (id: string): string => {
    const r = sensRows.find((x) => x.id === id)?.results.find((x) => x.indicator.id === 'aCog2027')?.verdict;
    return r ? `中位 ${fmt(r.p50, u)}，${r.inside ? '通过' : '不通过'}` : '—';
  };
  console.log(`- 未解决的问题：从 2019 起跑，模型给出的 2027 年初认知类已在用份额中位约 ${fmt(v.p50, u)}（80% 区间 ${fmt(v.p10, u)}–${fmt(v.p90, u)}），`
    + `而 2027 起点假设的是 ${+(aCogRes.indicator.actual.value * 100).toPrecision(3)}%${v.inside ? '' : '，在区间外'}。两头都是设定值，不是统计。`);
  console.log(`  结果对 2019 年的起点份额非常敏感：起点份额取 2027 年值的 1/10（主运行）${v.inside ? '通过' : '不通过'}，取 1/30 时${sensCell('shareLow')}，取 1/3 时${sensCell('shareHigh')}；`);
  console.log('  而 2019 年的起点份额是判断，没有数据支撑。可能的解读有三种：部署方程对弱模型年代太快；2019 年的起点份额取高了；');
  console.log('  或者今天的在用份额被低估了（它按头部实验室收入锚定，并假设 AI 售价约为所替代工资的七分之一）。');
  console.log('  这里不为了通过而改任何数、先验或起点假设。');
}
console.log('- v1.4 起多了一条观测检验“2027 年前没到 AR”：2019–2026 年没有越过 AR 是真实观测，它约束研究自动化斜率 v 和 2019 年的 a_R0。');
console.log('  v 的先验从 ChatGPT 之后（GPT-4，2023-03）起算、不借用本回测，所以这一条是样本外的；判定（占比 ≥ 10%）在第一次运行之前写死。');
console.log('- 2019–2026 年没有越过任何里程碑（AR、AGI、机器人闭环），所以这个检验碰不到模型最关键的部分：AR 之后的反馈、起飞速度、');
console.log('  六类工作的大规模替代、机器人、世界产出和太空段。它只检验“AR 之前”的算力、软件和部署的走法。');
console.log('- 只有一段历史。80% 区间本来就允许每个指标有 20% 的机会落在外面，而且这些指标彼此相关（都依赖算力增长），');
console.log('  一次落在外面不能单独证明先验错了；反过来，全部落在里面也不能证明先验对了。');
console.log('- 剩余空间类参数（S_max 软件、η_max 每瓦算力）是从起点量的，回测照搬了 2027 的值，相当于 2019 年起跑时剩余空间少算了约');
console.log('  8 年的进步（软件约 4 个量级、能效约 1 个量级）。这让模型在回测里略偏慢；方向已知，大小在本回测期内不大。');
console.log('- 入轨成本与 Starlink 两项（M2）用游戏层的纯函数，不依赖世界线。入轨成本的“实际值”是第三方估计，归参考类，不计入任何汇总；');
console.log('  Starlink 订户是观测，归观测检验、计入退出码。它的参数只用 2023.0 之前的点定（样本外），但函数的形式（逻辑斯谛、上限随容量缩放、分代权重）');
console.log('  是看过全部历史（包括上一轮按颗数不通过）之后选的，而且外推时代入了实际的卫星数，所以它检验的是“给定实际容量，需求方程的参数能不能从早期数据定出来”。');

const elapsed = (performance.now() - t0) / 1000;
const jsonPath = flag('--json');
if (typeof jsonPath === 'string') {
  const pack = (rs: IndicatorResult[]): object[] => rs.map((r) => ({
    id: r.indicator.id, label: r.indicator.label, unit: r.indicator.unit, kind: r.indicator.kind,
    actual: r.indicator.actual.value, actualRange: r.indicator.actual.range ?? null, verdict: r.verdict,
  }));
  writeFileSync(jsonPath, JSON.stringify({
    N, seed, start: START_2019_WORLD,
    summary: {
      exitCode: anyObservedMiss(results) ? 1 : 0,
      observed: { passed: obsSum.passed, judged: obsSum.judged, failed: obsSum.failed.map((r) => r.indicator.id) },
      consistency: { passed: conSum.passed, judged: conSum.judged, failed: conSum.failed.map((r) => r.indicator.id) },
      lines: summaryLines,
    },
    indicators: pack(results),
    sensitivity: sensRows.map((s) => ({ id: s.id, label: s.label, indicators: pack(s.results) })),
  }, null, 1));
  console.log('\n已写出 ' + jsonPath);
}
console.error(`（用时 ${elapsed.toFixed(1)} s）`);
process.exitCode = anyObservedMiss(results) ? 1 : 0;
