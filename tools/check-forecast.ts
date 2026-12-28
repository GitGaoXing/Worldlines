// check-forecast.ts — M0 验收：移植版在 N=5000、种子 20270101 下的报告与 prototype/forecast_v1.json 逐键比较。
// 打印里程碑对照表；任何一处不同都以非零状态退出。用法：npm run check:forecast [-- --ar-threshold horizon --model v1.4 --proto 文件]
//   --ar-threshold horizon --proto 文件：v1.4 的旧式对照——AR 门槛用 v1.3.1 的式子，与给定的 v1.3.1 原型 JSON 逐键比较。
//   --model v1.4 --proto 文件：v1.5 的旧式对照——v1.4 的先验（θ = 1）与清单，与给定的 v1.4 原型 JSON 逐键比较。
//   --model v1.5 --proto 文件：v1.6 的旧式对照——不开范式轴，与给定的 v1.5.1 原型 JSON 逐键比较。默认 v1.6。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PRIOR_MODELS, type PriorModel } from '../src/data/priors';
import { FORECAST_MILESTONES, runForecast, toPrototypeJson, type ForecastJson } from '../src/forecast/montecarlo';

const N = 5000, SEED = 20270101;
const args = process.argv.slice(2);
const flag = (name: string): string | null => { const i = args.indexOf(name); return i < 0 ? null : (args[i + 1] ?? null); };
const arThreshold = flag('--ar-threshold') === 'horizon' ? 'horizon' : 'share';
const modelFlag = flag('--model');
if (modelFlag !== null && !PRIOR_MODELS.includes(modelFlag as PriorModel)) throw new Error(`--model 只认 ${PRIOR_MODELS.join(' / ')}`);
const model = (modelFlag as PriorModel | null) ?? 'v1.6';
const protoArg = flag('--proto');
const protoPath = protoArg ?? fileURLToPath(new URL('../prototype/forecast_v1.json', import.meta.url));
const proto = JSON.parse(readFileSync(protoPath, 'utf8')) as ForecastJson;

const t0 = performance.now();
const port = JSON.parse(JSON.stringify(toPrototypeJson(runForecast({ n: N, seed: SEED, arThreshold, model })))) as ForecastJson;
const secs = (performance.now() - t0) / 1000;

const diffs: string[] = [];
function cmp(a: unknown, b: unknown, path: string): void {
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.join('\u0000') !== kb.join('\u0000')) diffs.push(`${path}: 键不同（原型 [${ka.join(', ')}]，移植 [${kb.join(', ')}]）`);
    for (const k of new Set([...ka, ...kb])) cmp((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
  } else if (!Object.is(a, b)) {
    diffs.push(`${path}: 原型 ${JSON.stringify(a)}，移植 ${JSON.stringify(b)}`);
  }
}
cmp(proto, port, '$');

const f = (x: number | undefined): string => (x === undefined ? '—' : x.toFixed(1)).padStart(7);
console.log(`N=${N} seed=${SEED}  移植版用时 ${secs.toFixed(1)} s`);
console.log('里程碑       p10 原型/移植      p25 原型/移植      p50 原型/移植      p75 原型/移植      p90 原型/移植    到达 原型/移植');
for (const k of FORECAST_MILESTONES) {
  const a = proto.milestones[k], b = port.milestones[k];
  const cols = (['p10', 'p25', 'p50', 'p75', 'p90'] as const).map((q) => `${f(a?.[q])}/${f(b?.[q]).trim().padEnd(7)}${a?.[q] === b?.[q] ? ' ' : '*'}`);
  console.log(k.padEnd(10), cols.join('  '), `  ${a?.reached}/${b?.reached}${a?.reached === b?.reached ? '' : ' *'}`);
}

if (diffs.length) {
  console.log(`\n${diffs.length} 处不同：`);
  for (const d of diffs) console.log('  ' + d);
  process.exit(1);
}
console.log(`\n与 ${protoArg ?? 'prototype/forecast_v1.json'} 逐键比较（AR 门槛 ${arThreshold}，先验 ${arThreshold === 'horizon' ? 'v1.4' : model}）：0 处不同。`);
