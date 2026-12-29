// check-pr.ts — 一个 PR 能不能不经用户就合并，由程序判定，不靠 agent 自己读规则。
// 用法：npm run check:pr [-- --base origin/main --sync]
//   默认：查提交信息、泄露和新依赖，再按改动的文件说明“谁来定”（用户，还是检查全过就行）。
//   --sync：另按 SYNC.md 第 7 节查同步 PR 的自动合并条件。标题以“现实同步”开头的 PR，CI 会加这一项。
// 退出码：0 都过；1 有一条不过；2 参数或仓库状态不对，没查成。
// 测试、类型检查、构建和 check:forecast 由 .github/workflows/check.yml 另跑，这里不重复。
// 环境变量 PRIVATE_WORDS（可选，逗号分隔）：公开仓库里不许出现的词。只在仓库的 Secret 里写，不写进代码；报错时不打印是哪个词。

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSync } from 'vite';

export interface Change { status: string; path: string }
export interface Commit { sha: string; message: string }
export interface AddedLine { path: string; line: number; text: string }

const OBSERVATIONS = 'src/data/observations.ts';
const REPORT = /^sync\/\d{4}-\d{2}-\d{2}\.md$/;
/** 同步 PR 里 observations.ts 只许动这几个声明（SYNC.md 第 7 节）。 */
const SYNC_DECLARATIONS: readonly string[] = ['READINGS', 'REAL_EVENTS', 'REALITY_SYNCED_THROUGH'];

/** 要用户点头的文件，以及为什么。先匹配到的算。 */
const OWNER: readonly (readonly [RegExp, string])[] = [
  [/^src\/data\/balance\.ts$/, '游戏节奏'],
  [/^(src\/data\/(priors|start2027)\.ts|src\/sim\/(world|physics)\.ts|prototype\/)/, '世界模型：方程、先验、起点'],
  [/^src\/forecast\/(calibrate|events)\.ts$/, '观测模型'],
  [/^(PLAN|WORLD_MODEL|START_2027|SYNC|CLAUDE)\.md$/, '设计与规则文件'],
  [/^(package\.json|package-lock\.json|\.npmrc)$/, '依赖与脚本'],
  [/^(\.github\/|tools\/check-|tests\/check-pr)/, '检查本身'],
];

const LEAKS: readonly (readonly [RegExp, string])[] = [
  [/\/Users\/[A-Za-z][\w.-]+/, '本机路径'],
  [/[A-Za-z]:\\+Users\\+[\w.-]+/, '本机路径'],
  [/\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/, '内网地址'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '密钥'],
  [/\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,})/, '密钥'],
  [/\b[\w.+-]+@(?:gmail|outlook|hotmail|icloud|qq|163|126|proton(?:mail)?)\.(?:com|me)\b/i, '私人邮箱'],
];

const han = (s: string): number => (s.match(/\p{Script=Han}/gu) ?? []).length;

/** 提交信息要用英文。标题里不许有汉字；正文可以引用几个，例如界面上的字。 */
export function checkMessages(commits: readonly Commit[]): string[] {
  const out: string[] = [];
  for (const c of commits) {
    const [subject = '', ...rest] = c.message.trim().split('\n');
    const body = rest.join('\n');
    if (han(subject) > 0) out.push(`提交 ${c.sha.slice(0, 7)} 的标题不是英文：${subject}`);
    else if (han(body) > 20 && han(body) > body.length * 0.1) out.push(`提交 ${c.sha.slice(0, 7)} 的正文不是英文`);
  }
  return out;
}

export function checkLeaks(lines: readonly AddedLine[], privateWords: readonly string[] = []): string[] {
  const words = privateWords.map((w) => w.trim().toLowerCase()).filter((w) => w.length > 1);
  const out: string[] = [];
  for (const l of lines) {
    for (const [re, what] of LEAKS) if (re.test(l.text)) out.push(`${l.path}:${l.line} 疑似${what}`);
    const low = l.text.toLowerCase();
    if (words.some((w) => low.includes(w))) out.push(`${l.path}:${l.line} 出现不许公开的词`);
  }
  return [...new Set(out)];
}

/** 加了哪些新依赖。CLAUDE.md 硬规则 10：先问用户。 */
export function newDependencies(before: string, after: string): string[] {
  const deps = (s: string): string[] => {
    const p = JSON.parse(s) as Record<string, Record<string, string> | undefined>;
    return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((k) => Object.keys(p[k] ?? {}));
  };
  const old = new Set(deps(before));
  return deps(after).filter((d) => !old.has(d));
}

/** 按改动的文件说明哪些要用户点头。空的就是检查全过即可。 */
export function ownerReasons(changes: readonly Change[]): string[] {
  const by = new Map<string, string[]>();
  for (const c of changes) {
    const why = OWNER.find(([re]) => re.test(c.path))?.[1];
    if (why) by.set(why, [...(by.get(why) ?? []), c.path]);
  }
  return [...by].map(([why, files]) => `${why}：${files.join('、')}`);
}

/** 每条顶层语句的结构，按名字存。位置和注释不算，所以只改注释、排版的看不出差别。 */
function declarations(source: string): Map<string, string> {
  const { program, errors } = parseSync('observations.ts', source);
  if (errors.length > 0) throw new Error(`${OBSERVATIONS} 解析不了：${errors[0]?.message}`);
  const out = new Map<string, string>();
  for (const s of program.body as unknown as Record<string, any>[]) {
    const d = s.declaration ?? s;
    const name: string = d.declarations?.[0]?.id?.name ?? d.id?.name ?? `${s.type} ${s.source?.value ?? ''}`;
    const shape = JSON.stringify(s, (k, v) => (k === 'start' || k === 'end' || k === 'range' || k === 'loc' ? undefined : typeof v === 'bigint' ? String(v) : v));
    out.set(name, (out.get(name) ?? '') + shape);
  }
  return out;
}

/** 新加的来源网址常量（const X = 'https://…'）是读数的一部分，允许。 */
const isSourceUrl = (shape: string): boolean => /^\{"type":"VariableDeclaration"/.test(shape) && /"init":\{"type":"Literal","value":"https:\/\/[^"]*","raw":"[^"]*(?:\\.[^"]*)*"\}/.test(shape);

/** observations.ts 里除了读数、事件和同步日期，还动了哪些声明。 */
export function changedDeclarations(before: string, after: string): string[] {
  const a = declarations(before), b = declarations(after);
  const out: string[] = [];
  for (const name of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(name) === b.get(name) || SYNC_DECLARATIONS.includes(name)) continue;
    if (!a.has(name) && isSourceUrl(b.get(name)!)) continue;
    out.push(name);
  }
  return out;
}

/** SYNC.md 第 7 节第 4 条里跟改动范围有关的条件。 */
export function checkSyncScope(changes: readonly Change[], before: string, after: string): string[] {
  const out: string[] = [];
  for (const c of changes) {
    if (c.path === OBSERVATIONS || c.path === 'sync/state.json' || c.path === 'sync/watch.json') {
      if (c.status !== 'M' && !(c.path === 'sync/watch.json' && c.status === 'A')) out.push(`${c.path} 不该新建、删除或改名`);
    } else if (REPORT.test(c.path)) {
      if (c.status !== 'A') out.push(`改了已有的日报 ${c.path}`);
    } else out.push(`同步 PR 不该改 ${c.path}`);
  }
  if (!changes.some((c) => c.status === 'A' && REPORT.test(c.path))) out.push('没有本次的日报 sync/YYYY-MM-DD.md');
  if (!changes.some((c) => c.path === 'sync/state.json')) out.push('sync/state.json 没更新');
  for (const n of changedDeclarations(before, after)) out.push(`${OBSERVATIONS} 改了 ${n}，算模型修订，要另开 PR`);
  const day = (s: string): string => /REALITY_SYNCED_THROUGH[^=]*=\s*'(\d{4}-\d{2}-\d{2})'/.exec(s)?.[1] ?? '';
  if (!day(after) || day(after) < day(before)) out.push(`同步日期 ${day(after) || '（读不到）'} 早于 main 上的 ${day(before)}`);
  if (!changes.some((c) => c.path === `sync/${day(after)}.md`)) out.push(`没有与同步日期同一天的日报 sync/${day(after)}.md`);
  return out;
}

/** sync:report 的「警报」里不能放行的条目。只有运行环境变了那一条可以放行。 */
export function blockingAlerts(report: string): string[] {
  const at = report.indexOf('## 警报');
  if (at < 0) return ['sync:report 的输出里没有「警报」一节'];
  const lines = (report.slice(at + '## 警报'.length).split('\n## ')[0] ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return ['「警报」一节是空的'];
  return lines.filter((l) => l !== '无' && !/运行环境也变了（.+ → .+）/.test(l)).map((l) => `警报：${l.replace(/^- /, '')}`);
}

/** git diff -U0 的新增行。 */
export function addedLines(diff: string): AddedLine[] {
  const out: AddedLine[] = [];
  let path = '', line = 0, header = true;
  for (const t of diff.split('\n')) {
    if (t.startsWith('diff --git ')) header = true;
    else if (header && t.startsWith('+++ ')) path = t.slice(4).replace(/^b\//, '');
    else if (t.startsWith('@@ ')) { header = false; line = Number(/\+(\d+)/.exec(t)?.[1] ?? 0); }
    else if (!header && t.startsWith('+')) out.push({ path, line: line++, text: t.slice(1) });
  }
  return out;
}

// ---------------------------------------------------------------- 命令行

const git = (...a: string[]): string => execFileSync('git', ['-c', 'core.quotePath=false', ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });

/** 用 main 上的状态文件重算。用 PR 自己写过的状态文件，警报会因为已经存档而不再出现。 */
function reportAgainst(base: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'sync-'));
  try {
    const state = join(dir, 'state.json');
    writeFileSync(state, git('show', `${base}:sync/state.json`));
    const r = spawnSync('npm', ['run', '--silent', 'sync:report', '--', '--state', state], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) return [`sync:report 退出码 ${r.status}：${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`];
    return blockingAlerts(r.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function main(): void {
  const args = process.argv.slice(2);
  const i = args.indexOf('--base');
  const ref = i < 0 ? 'origin/main' : (args[i + 1] ?? '');
  const sync = args.includes('--sync');
  let main_: string, base: string;
  try {
    main_ = git('rev-parse', '--verify', `${ref}^{commit}`).trim();
    base = git('merge-base', main_, 'HEAD').trim();
  } catch { console.error(`找不到 ${ref} 或共同的起点。先 git fetch origin main（要完整历史）。`); process.exit(2); }

  const f = git('diff', '--name-status', '--no-renames', '-z', base, 'HEAD').split('\0').filter(Boolean);
  const changes: Change[] = [];
  for (let k = 0; k + 1 < f.length; k += 2) changes.push({ status: f[k]!, path: f[k + 1]! });
  if (changes.length === 0) { console.error('跟 main 没有差别，没有东西可查。'); process.exit(2); }
  const commits = git('log', '--format=%H%x1f%B%x1e', `${base}..HEAD`).split('\x1e').map((x) => x.trim()).filter(Boolean)
    .map((x) => { const [sha = '', message = ''] = x.split('\x1f'); return { sha, message }; });

  const bad = [
    ...checkMessages(commits),
    ...checkLeaks(addedLines(git('diff', '-U0', '--no-renames', base, 'HEAD')), (process.env.PRIVATE_WORDS ?? '').split(',')),
  ];
  const owner = ownerReasons(changes);
  if (changes.some((c) => c.path === 'package.json')) {
    const added = newDependencies(git('show', `${base}:package.json`), git('show', 'HEAD:package.json'));
    if (added.length > 0) owner.push(`新依赖：${added.join('、')}`);
  }
  if (sync) {
    if (base !== main_) bad.push('分支没有包含最新的 main');
    bad.push(...checkSyncScope(changes, git('show', `${base}:${OBSERVATIONS}`), git('show', `HEAD:${OBSERVATIONS}`)));
    bad.push(...reportAgainst(base));
  }

  console.log(`${changes.length} 个文件，${commits.length} 个提交，对照 ${ref}（${base.slice(0, 7)}）${sync ? '，按同步 PR 查' : ''}\n`);
  console.log(bad.length > 0 ? `不过：\n${bad.map((b) => `- ${b}`).join('\n')}` : '检查都过了。');
  if (sync) console.log(bad.length > 0 ? '\n谁来定：不满足 SYNC.md 第 7 节，不自动合并。' : '\n谁来定：范围和警报两项满足 SYNC.md 第 7 节。测试、类型检查和构建也过了就可以自动合并。');
  else console.log(owner.length > 0 ? `\n谁来定：要用户点头，因为动了\n${owner.map((o) => `- ${o}`).join('\n')}` : '\n谁来定：没动要用户点头的文件。能不能自动合并，以项目说明为准。');
  process.exit(bad.length > 0 ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
