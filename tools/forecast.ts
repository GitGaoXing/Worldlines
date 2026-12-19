// forecast.ts — 无头推演命令行。输出与 prototype/world_v1.mjs 的命令行逐行相同。
// 用法：npm run forecast -- [条数=5000] [种子=20270101] [--json 输出文件] [--trace] [--no-energy-cap] [--ar-threshold horizon] [--model v1.4]
//   --no-energy-cap：所有世界线关掉工业复制的能源封顶（v1.3.1 的对照，同原型命令行），输出与 v1.3 相同（研究提速两行除外）。
//   --ar-threshold horizon：AR 门槛用 v1.3.1 的旧式 log10(H_AR/H0)/κ（v1.4 的对照，同原型命令行），输出与 v1.3.1 逐位相同。
//   --model v1.4：v1.4 的先验（v 0.95，0.58–1.47；θ = 1）与条件推演、敏感度清单（v1.5 的对照，同原型命令行），输出与 v1.4 逐位相同。
//   --model v1.5：不开 v1.6 的范式轴（v1.6 的对照，同原型命令行），输出与 v1.5.1 逐位相同。默认 v1.6。

import { writeFileSync } from 'node:fs';
import { medianFor, paradigmFor, PRIOR_MODELS, priorsFor, sampleParams, type ArThresholdMode, type PriorModel } from '../src/data/priors';
import { createRng } from '../src/sim/rng';
import { runWorldLine } from '../src/sim/world';
import { BY_YEAR_MILESTONES, BY_YEAR_YEARS, FORECAST_MILESTONES, runForecast, toPrototypeJson, type Tri } from '../src/forecast/montecarlo';

const args = process.argv.slice(2);
const flag = (name: string): string | true | null => { const i = args.indexOf(name); return i < 0 ? null : (args[i + 1] ?? true); };
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && (args[i - 1] === '--json' || args[i - 1] === '--ar-threshold' || args[i - 1] === '--model')));
const N = +(pos[0] || 5000), seed = +(pos[1] || 20270101);
const noEnergyCap = args.includes('--no-energy-cap');
const arThreshold: ArThresholdMode = flag('--ar-threshold') === 'horizon' ? 'horizon' : 'share';
const modelFlag = flag('--model');
if (modelFlag !== null && !PRIOR_MODELS.includes(modelFlag as PriorModel)) throw new Error(`--model 只认 ${PRIOR_MODELS.join(' / ')}`);
const model: PriorModel = arThreshold === 'horizon' ? 'v1.4' : ((modelFlag as PriorModel | null) ?? 'v1.6');

if (flag('--trace')) {
  // v1.6：参考线的范式轴取 medianFor 的约定（没有泊松到达，起点追赶取中位）；抽样路径同 runForecast（over 里给了的键不覆盖）
  const par = paradigmFor(model) ? 'derive' : undefined;
  const { ms, rec } = runWorldLine(sampleParams(createRng(1), medianFor(model), priorsFor(model), undefined, undefined, arThreshold, undefined, par), { record: true, noEnergyCap });
  console.log('参考世界线（全部先验取中位数）');
  console.table(rec!.filter((r) => r.t <= 2045));
  console.log(Object.fromEntries(Object.entries(ms).filter(([k]) => /^[A-Z]+\d*[A-Z]*$/.test(k) && !/^[GSPA]20/.test(k)).map(([k, v]) => [k, +(v as number).toFixed(1)])));
  process.exit(0);
}

const t0 = performance.now();
const rep = runForecast({ n: N, seed, noEnergyCap, arThreshold, model });
const elapsed = (performance.now() - t0) / 1000;
const d = rep.details;
const q3s = (v: Tri): string => v.map((x) => x.toFixed(1)).join(' / ');

console.log(`N=${N} seed=${seed}`);
console.log('milestone   p10     p25     p50     p75     p90   | reached');
for (const k of FORECAST_MILESTONES) {
  const { q, reached } = d.milestonesRaw[k];
  console.log(k.padEnd(10), q.map((x) => x.toFixed(1).padStart(7)).join(' '), ' |', (reached * 100).toFixed(0) + '%');
}
console.log('\nP(到该年年底):', BY_YEAR_YEARS.join('   '));
for (const k of BY_YEAR_MILESTONES) {
  console.log(k.padEnd(10), d.byYearRaw[k].map((f) => (f * 100).toFixed(0).padStart(5) + '%').join(' '));
}

console.log('\nAR → ASI 间隔（年）p10/p50/p90:', q3s(d.arToAsi));
console.log('  r·aL > 1:', q3s(d.arToAsiExplosive), '   r·aL ≤ 1:', q3s(d.arToAsiNonExplosive));
console.log('AGI → COG50 间隔（年）p10/p50/p90:', q3s(d.agiToCog50));
console.log('r·aL > 1 的世界线占比: %s%%', (d.explosiveShare * 100).toFixed(0));
console.log('r p10/p50/p90:', q3s(d.r), '  G_AR:', q3s(d.G_AR), '  AR 时研究提速倍数:', q3s(d.mAR));
console.log('起点软件研究提速倍数 p10/p50/p90:', d.startSpeedup.map((x) => x.toFixed(2)).join(' / '));
console.log('2027 年认知在用份额增量（百分点）p10/p50/p90:', d.cogInc2027pp.map((x) => x.toFixed(2)).join(' / '),
  '  θ p10/p50/p90:', d.depTheta.map((x) => x.toFixed(3)).join(' / '));

console.log('\n路标（p25 / p50 / p75）');
for (const [name, row] of Object.entries(rep.signposts)) {
  console.log(`  [${name}，${(row.share * 100).toFixed(0)}%] 2027 年翻倍天数 ${row.dblDays2027.join(' / ')}；2027 年底跨度 ${row.h2027.join(' / ')} h；2028 年底 ${row.h2028.join(' / ')} h；2027 年软件进步 ${row.softOOM2027.join(' / ')} OOM；2028 年初 AI 用电 ${row.power2028.join(' / ')} GW；2030 年初 ${row.power2030.join(' / ')} GW；认知已替代份额 2028 年初 ${row.cog2028.join(' / ')}，2030 年初 ${row.cog2030.join(' / ')}`);
}

console.log('\n路标分组表（2027 年的读数 → 占世界线 / AR 在 2030 年前的概率 / AR 中位 / COG50 中位）');
for (const [name, [share, pAR, arMed, cogMed]] of Object.entries(d.signpostTableRaw)) {
  const ys = (x: number): string => (x === Infinity ? '之后' : x.toFixed(2));
  console.log(`  ${name}：占 ${(share * 100).toFixed(1)}%；AR<2030 ${(pAR * 100).toFixed(1)}%；AR 中位 ${ys(arMed)}；COG50 中位 ${ys(cogMed)}`);
}

console.log('\nASI 之前电力约束生效的时间占比 p25/p50/p75: %s；占比超过一半的世界线: %s%%', d.capShare.map((x) => x.toFixed(2)).join(' / '), (d.capShareOverHalf * 100).toFixed(0));
console.log('电力约束造成的推迟（年，前 %d 条）AR p50/p90: %s / %s；ASI p50/p90: %s / %s', d.powerDelayRuns, d.delayAR[0].toFixed(2), d.delayAR[1].toFixed(2), d.delayASI[0].toFixed(2), d.delayASI[1].toFixed(2));
console.log('AI 用电 2030 年初 p10/p50/p90: %s GW；2035 年初: %s GW', q3s(d.aiPower2030), q3s(d.aiPower2035));

console.log('\n条件推演的中位数（各 1500 条）      AR      AGI     COG50   ASI');
for (const [name, row] of Object.entries(rep.conditional)) {
  console.log(name.padEnd(28), Object.values(row).map((x) => String(x).padStart(7)).join(' '));
}

for (const [target, s] of Object.entries(d.sensitivityRaw)) {
  console.log(`\n与 ${target} 日期的 Spearman 秩相关: ` + s.slice(0, 8).map(([k, v]) => `${k} ${v.toFixed(2)}`).join('  '));
}

const jsonPath = flag('--json');
if (typeof jsonPath === 'string') {
  const { milestonesRaw: _m, byYearRaw: _b, sensitivityRaw: _s, signpostTableRaw: _t, ...summary } = d;
  writeFileSync(jsonPath, JSON.stringify({ ...toPrototypeJson(rep), details: summary }, null, 1));
  console.log('\n已写出 ' + jsonPath);
}
console.error(`（用时 ${elapsed.toFixed(1)} s）`);
