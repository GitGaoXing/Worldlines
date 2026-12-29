// sync-watch.ts — 每周现实同步的“哪里更新了”：取 Singularity Index 的几条序列，和上次比，打印中文 Markdown。
// 只是线索：读数要去原始来源核实，这个工具不写 READINGS。比较在 src/forecast/watch.ts（纯函数），这里只联网、读写文件、排版。
//
// 用法：npm run sync:watch -- [--state 文件] [--write-state] [--out 文件] [--input 本地 JSON]
//   --state：状态文件，默认 sync/watch.json。--write-state：把本次看到的最新点写回去。
//   --out：报告写到文件（默认打印到标准输出）。--input：用本地的接口返回代替联网。
// 退出码：0 正常（单条序列有问题也是 0）；1 参数不对、状态文件读不了；2 没取到数据（不写状态，本周手动查）。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Agent, get, type AgentOptions } from 'node:https';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SINGULARITY_INDEX_API, WATCHLIST, type WatchItem } from '../src/data/watchlist';
import { QUANTITY_LABELS } from '../src/forecast/calibrate';
import {
  compareWatch, parseSeriesResponse, parseWatchState, serializeWatchState,
  type Problem, type SeriesDiff, type WatchResult, type WatchState, type Yoy,
} from '../src/forecast/watch';

const DEFAULT_STATE = fileURLToPath(new URL('../sync/watch.json', import.meta.url));
const TIMEOUT_MS = 30_000;
/** 数值显示的有效数字。 */
const DIGITS = 5;

function die(msg: string, code = 1): never {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
}

interface Args { state: string; writeState: boolean; out: string | null; input: string | null }

function parseArgs(argv: readonly string[]): Args {
  const a: Args = { state: DEFAULT_STATE, writeState: false, out: null, input: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(0, eq) : arg;
    const value = (): string => {
      const v = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (v === undefined || v === '') die(`参数 ${key} 缺值`);
      return v;
    };
    switch (key) {
      case '--state': a.state = resolve(value()); break;
      case '--write-state': a.writeState = true; break;
      case '--out': a.out = resolve(value()); break;
      case '--input': a.input = resolve(value()); break;
      default: die(`不认识的参数 ${arg}。用法：npm run sync:watch -- [--state 文件] [--write-state] [--out 文件] [--input 文件]`);
    }
  }
  return a;
}

// ============================================================================
// 联网
// ============================================================================

/** proxyEnv（Node ≥ 22.21）让请求按 HTTPS_PROXY、NO_PROXY 走代理；没设代理就直连，更旧的 Node 忽略它。 */
const agent = new Agent({ proxyEnv: process.env } as AgentOptions);

function httpGet(url: string): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = get(url, { agent, signal: AbortSignal.timeout(TIMEOUT_MS) }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', fail);
    });
    req.on('error', fail);
  });
}

/** 取清单里的序列。有 id 不认识时接口整批返回 404，这时逐条取，取不到的在解析时记成缺失。 */
async function fetchSeries(ids: readonly string[]): Promise<unknown> {
  const url = (list: readonly string[]): string => `${SINGULARITY_INDEX_API}?id=${list.map(encodeURIComponent).join(',')}`;
  const batch = await httpGet(url(ids));
  if (batch.status === 200) return JSON.parse(batch.body);
  if (batch.status !== 404) throw new Error(`HTTP ${batch.status}`);
  const series: unknown[] = [];
  for (const id of ids) {
    const one = await httpGet(url([id]));
    if (one.status === 404) continue;
    if (one.status !== 200) throw new Error(`HTTP ${one.status}（${id}）`);
    series.push(...((JSON.parse(one.body) as { series?: unknown[] }).series ?? []));
  }
  return { series };
}

// ============================================================================
// 排版
// ============================================================================

const cell = (s: string): string => s.replace(/\|/g, '\\|');
const row = (cells: readonly string[]): string => `| ${cells.map(cell).join(' | ')} |`;

const num = (x: number): string => String(Number(x.toPrecision(DIGITS)));
const signed = (x: number, decimals: number): string => `${x >= 0 ? '+' : ''}${x.toFixed(decimals)}`;
const fmtPct = (x: number): string => `${signed(x * 100, 1)}%`;
const fmtYoy = (y: Yoy | null): string => (!y ? '—' : y.kind === 'pp' ? `${signed(y.change, 1)} 个百分点` : fmtPct(y.change));

const pendingNote = (d: SeriesDiff): string =>
  (d.pending.length ? `（另有未定的点，不算：${d.pending.map((p) => `${p.date} ${num(p.value)} ${p.status}`).join('、')}）` : '');

function latestCell(d: SeriesDiff): string {
  let s = `${d.latest.date}：${num(d.latest.value)} ${d.unit}`;
  if (d.added.length > 1) s += `（新增 ${d.added.length} 个点：${d.added.map((p) => `${p.date} ${num(p.value)}`).join('、')}）`;
  return s + pendingNote(d);
}

function previousCell(d: SeriesDiff): string {
  if (!d.previous) return '首次';
  const s = `${d.previous.date}：${num(d.previous.value)}`;
  if (!d.revised) return s;
  return d.revised.to === null ? `${s}（这个点现在没有了）` : `${s}（已修订为 ${num(d.revised.to)}）`;
}

export function render(r: WatchResult, items: readonly WatchItem[] = WATCHLIST): string {
  const item = (id: string): WatchItem => items.find((x) => x.id === id)!;
  const L: string[] = ['# 哪里更新了', '', '来自 Singularity Index 的线索，不是读数：录入前到原始来源核实。', '', '## 有更新的', ''];
  if (r.updated.length === 0) L.push('没有更新。');
  else {
    const head = ['指标', '最新', '上次记的', '同比', '对应的量', '原始来源', '该做什么'];
    L.push(row(head), row(head.map(() => '---')));
    for (const d of r.updated) {
      const w = item(d.id);
      L.push(row([w.label, latestCell(d), previousCell(d), fmtYoy(d.yoy), w.quantity ? QUANTITY_LABELS[w.quantity].label : '—', w.primary, w.use]));
    }
  }
  L.push('', '## 没更新的', '');
  L.push(r.unchanged.length ? r.unchanged.map((d) => `${item(d.id).label}（${d.latest.date}）${pendingNote(d)}`).join('；') : '无');
  L.push('', '## 寒冬线索', '');
  const verdict = r.winter.flag === null ? '数据不够，判不了' : r.winter.flag ? '**连续两个季度同比下降**' : '没有连续两个季度同比下降';
  const quarters = r.winter.quarters.map((q) => `${q.date} 同比 ${q.yoy === null ? '—' : fmtPct(q.yoy)}`).join('，');
  L.push(`${verdict}${quarters ? `：${quarters}` : ''}。（四家的全部资本开支，不只 AI，仅是线索。）`);
  L.push('', '## 没取到或有问题的', '');
  if (r.problems.length === 0) L.push('无');
  for (const p of r.problems) L.push(`- ${item(p.id).label}（${p.id}）：${p.text}。`);
  L.push('');
  return L.join('\n');
}

/** 整批没取到时的报告。 */
export function renderFailure(why: string, problems: readonly Problem[] = []): string {
  return ['# 哪里更新了', '', `**没取到，本周改为手动查**（清单和原始来源在 src/data/watchlist.ts）。原因：${why}`,
    ...problems.map((p) => `- ${p.id}：${p.text}。`), ''].join('\n');
}

// ============================================================================
// 主程序
// ============================================================================

function emit(md: string, out: string | null): void {
  if (!out) {
    process.stdout.write(md);
    return;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, md);
  process.stderr.write(`报告写到 ${out}\n`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let previous: WatchState | null = null;
  if (existsSync(args.state)) {
    try {
      previous = parseWatchState(readFileSync(args.state, 'utf8'));
    } catch (err) {
      die(`状态文件 ${args.state} 读不了：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const ids = WATCHLIST.map((w) => w.id);
  let result: WatchResult;
  try {
    const raw: unknown = args.input ? JSON.parse(readFileSync(args.input, 'utf8')) : await fetchSeries(ids);
    const parsed = parseSeriesResponse(raw, ids);
    if (parsed.series.size === 0) {
      emit(renderFailure('清单里没有一条能用', parsed.problems), args.out);
      process.exitCode = 2;
      return;
    }
    result = compareWatch(parsed, previous, ids);
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    emit(renderFailure(e.name === 'AbortError' ? `超过 ${TIMEOUT_MS / 1000} 秒没有回应` : e.message), args.out);
    process.exitCode = 2;
    return;
  }

  emit(render(result), args.out);
  if (args.writeState) {
    mkdirSync(dirname(args.state), { recursive: true });
    writeFileSync(args.state, serializeWatchState(result.nextState));
    process.stderr.write(`状态写到 ${args.state}\n`);
  }
}

// 直接运行时才执行（测试或别的脚本可以只引 render）。
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
