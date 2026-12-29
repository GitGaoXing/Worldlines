// ProbTable.tsx — “到某年年底已经发生的概率”。真正的 <table>，格子按概率深浅着色，
// 首列固定，窄屏横向滚动。颜色只是辅助，数字始终写在格子里。

import type { ProbRow } from './types';
import { ChartState } from './ChartState';
import { formatPct } from '../format';
import { t as tr } from '../i18n/lang';

export interface ProbTableProps {
  years: number[];
  rows: ProbRow[];
  /** 表格标题（读屏会读）。 */
  caption: string;
  /** 首列表头。 */
  rowHeader?: string;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  loading?: boolean;
  emptyText?: string;
}

/** 格子底色：从表面色混到 --seq-strong，按概率线性。 */
function cellStyle(p: number | null) {
  if (p === null || !Number.isFinite(p)) return undefined;
  const pct = Math.round(Math.min(1, Math.max(0, p)) * 100);
  return { background: `color-mix(in oklab, var(--seq-strong) ${pct}%, var(--surface-1))` };
}

export function ProbTable({ years, rows, caption, rowHeader = tr('里程碑', 'Milestone'), selectedKey, onSelect, loading, emptyText }: ProbTableProps) {
  if (loading || rows.length === 0) return <ChartState loading={loading} emptyText={emptyText} height={200} />;
  return (
    <div class="prob-table-wrap" tabIndex={0} role="region" aria-label={caption}>
      <table class="prob-table num">
        <caption class="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" class="prob-table__rowhead">{rowHeader}</th>
            {years.map((y) => <th scope="col">{y}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} class={selectedKey === r.key ? 'is-selected' : undefined}>
              <th scope="row" class="prob-table__rowhead">
                {onSelect ? (
                  <button type="button" class="prob-table__select" aria-pressed={selectedKey === r.key} onClick={() => onSelect(r.key)}>
                    {r.label}
                  </button>
                ) : r.label}
                {r.sublabel && <span class="prob-table__sub">{r.sublabel}</span>}
              </th>
              {r.values.map((v) => (
                <td style={cellStyle(v)}>{v === null ? '—' : formatPct(v)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
