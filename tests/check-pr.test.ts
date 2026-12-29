import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  addedLines, blockingAlerts, changedDeclarations, checkLeaks, checkMessages, checkSyncScope, newDependencies, ownerReasons, type Change,
} from '../tools/check-pr';

const now = readFileSync(new URL('../src/data/observations.ts', import.meta.url), 'utf8');
const synced = now.replace(/(REALITY_SYNCED_THROUGH[^=]*=\s*)'[\d-]+'/, "$1'2027-01-11'");
const edit = (from: string, to: string): string => { const s = synced.replace(from, to); if (s === synced) throw new Error(`没改到：${from}`); return s; };
const files: Change[] = [
  { status: 'M', path: 'src/data/observations.ts' }, { status: 'M', path: 'sync/state.json' }, { status: 'A', path: 'sync/2027-01-11.md' },
];

describe('同步 PR 的范围（SYNC.md 第 7 节）', () => {
  it('只动读数、事件、同步日期、注释和新来源网址，放行', () => {
    expect(checkSyncScope(files, now, synced)).toEqual([]);
    const s = edit('export const READINGS: readonly Observation[] = [', "const NEW_SRC = 'https://example.org/a';\n// 说明\nexport const READINGS: readonly Observation[] = [{ id: 'x' } as unknown as Observation, ");
    expect(checkSyncScope(files, now, s)).toEqual([]);
  });
  it('动了锚点或观测模型，不放行', () => {
    expect(changedDeclarations(now, edit('export const METR_HORIZON_H = 40;', 'export const METR_HORIZON_H = 41;'))).toEqual(['METR_HORIZON_H']);
    expect(checkSyncScope(files, now, `${synced}\nexport const EXTRA = 1;\n`).join()).toContain('EXTRA');
  });
  it('多改一个文件、缺日报、改旧日报、日期倒退，都不放行', () => {
    expect(checkSyncScope([...files, { status: 'M', path: 'src/data/priors.ts' }], now, synced).join()).toContain('priors.ts');
    expect(checkSyncScope(files.slice(0, 2), now, synced).join()).toContain('没有本次的日报');
    expect(checkSyncScope([...files, { status: 'M', path: 'sync/2027-01-04.md' }], now, synced).join()).toContain('已有的日报');
    expect(checkSyncScope(files, synced, now).join()).toContain('早于');
  });
});

describe('警报', () => {
  const page = (s: string): string => `# 报告\n\n## 警报\n\n${s}\n\n## 里程碑\n\n- 别的\n`;
  it('“无”和运行环境变化放行，其他都拦', () => {
    expect(blockingAlerts(page('无'))).toEqual([]);
    expect(blockingAlerts(page('- 摘要变了。运行环境也变了（node v22 → node v24），多半是数学函数末几位的差别，不是模型改动'))).toEqual([]);
    expect(blockingAlerts(page('- 摘要变了。运行环境没变（node v22），要查清楚'))).toHaveLength(1);
    expect(blockingAlerts(page('- 有效样本量 3%'))).toHaveLength(1);
    expect(blockingAlerts('# 报告')).toHaveLength(1);
  });
});

describe('提交信息、泄露、谁来定', () => {
  it('提交标题要英文，正文可以引用几个汉字', () => {
    expect(checkMessages([{ sha: 'a'.repeat(40), message: 'Add a check\n\nTexts are written as t(\'中文\', \'English\').' }])).toEqual([]);
    expect(checkMessages([{ sha: 'a'.repeat(40), message: '合并 main' }])).toHaveLength(1);
    expect(checkMessages([{ sha: 'a'.repeat(40), message: `Fix\n\n${'改了很多东西'.repeat(5)}` }])).toHaveLength(1);
  });
  it('本机路径、内网地址、密钥、私人邮箱和私有词会报，且不打印词本身', () => {
    const line = (text: string) => [{ path: 'a.md', line: 3, text }];
    for (const t of [['', 'Users', 'someone', 'x'].join('/'), ['C:', 'Users', 'someone'].join('\\'), [10, 1, 2, 3].join('.'), `ghp_${'a'.repeat(36)}`, ['someone', 'gmail.com'].join('@')]) {
      expect(checkLeaks(line(`看 ${t} 这里`)), t).toHaveLength(1);
    }
    const out = checkLeaks(line('in AcmeCorp we'), ['acmecorp']);
    expect(out).toHaveLength(1);
    expect(out.join().toLowerCase()).not.toContain('acmecorp');
    expect(checkLeaks(line('版本 1.10.2.3，https://github.com/x/y'), ['', ' '])).toEqual([]);
  });
  it('新增行的行号，以及以 ++ 开头的内容不当成文件名', () => {
    expect(addedLines('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,0 +5,2 @@\n+one\n+++ two\n')).toEqual([
      { path: 'x', line: 5, text: 'one' }, { path: 'x', line: 6, text: '++ two' },
    ]);
  });
  it('动先验、节奏、规则或检查本身要用户点头，改界面不用', () => {
    expect(ownerReasons([{ status: 'M', path: 'src/ui/forecast/config.ts' }])).toEqual([]);
    for (const path of ['src/data/priors.ts', 'src/data/balance.ts', 'SYNC.md', '.github/workflows/check.yml', 'tools/check-leak.ts', 'package.json']) {
      expect(ownerReasons([{ status: 'M', path }]), path).toHaveLength(1);
    }
    expect(newDependencies('{"dependencies":{"a":"1"}}', '{"dependencies":{"a":"2"},"devDependencies":{"b":"1"}}')).toEqual(['b']);
  });
});
