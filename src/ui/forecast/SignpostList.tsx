// SignpostList.tsx — 路标：同一时点的读数，在 AR 早、中、晚三组世界线里各是多少。
// 每个观测量一块：每组一行，写中位和四分位区间，旁边一条共享刻度的小区间条，三组拉没拉开一眼可见。

import type { SignpostKind } from './labels';
import type { SignpostData, Tri } from './types';
import { formatHours, formatNumber, formatPct } from '../format';
import { t as tr } from '../i18n/lang';

export function formatSignpost(kind: SignpostKind, v: number): string {
  switch (kind) {
    case 'days': return tr(`${Math.round(v)} 天`, `${Math.round(v)} days`);
    case 'hours': return formatHours(v);
    case 'oomPerYear': return tr(`${v.toFixed(2)} 量级/年`, `${v.toFixed(2)} OOM/year`);
    case 'gw': return `${formatNumber(v)} GW`;
    case 'share': return formatPct(v);
  }
}

/** 只写数，不写单位（区间的前半段用）。 */
function bare(kind: SignpostKind, v: number): string {
  return formatSignpost(kind, v).replace(/\s*(天|days|h|量级\/年|OOM\/year|GW)$/, '');
}

export function SignpostList({ data }: { data: SignpostData }) {
  return (
    <div class="signposts">
      {data.rows.map((row) => {
        const vals = row.values.filter((v): v is Tri => v !== null);
        if (!vals.length) return null;
        const useLog = row.kind === 'hours';
        const f = (v: number) => (useLog ? Math.log10(Math.max(v, 1e-9)) : v);
        const lo = Math.min(...vals.map((v) => f(v.lo)));
        const hi = Math.max(...vals.map((v) => f(v.hi)));
        const pos = (v: number) => (hi === lo ? 50 : ((f(v) - lo) / (hi - lo)) * 100);
        return (
          <section class="signpost" key={row.key} aria-label={row.label}>
            <h4 class="signpost__title">{row.label}</h4>
            {row.hint && <p class="signpost__hint">{row.hint}</p>}
            <dl class="signpost__groups">
              {data.groups.map((g, i) => {
                const v = row.values[i];
                if (!v) return null;
                return (
                  <div class={`signpost__row${i === 0 ? ' is-all' : ''}`}>
                    <dt class="signpost__group">
                      <span>{g.label}</span>
                      <span class="signpost__share num">{formatPct(g.share)}</span>
                    </dt>
                    <dd class="signpost__value num">
                      <strong>{formatSignpost(row.kind, v.mid)}</strong>
                      <span class="signpost__range">{bare(row.kind, v.lo)}–{bare(row.kind, v.hi)}</span>
                    </dd>
                    <dd class="signpost__strip" aria-hidden="true">
                      <span class="signpost__iqr" style={{ left: `${pos(v.lo)}%`, width: `${Math.max(1, pos(v.hi) - pos(v.lo))}%` }} />
                      <span class="signpost__mid" style={{ left: `${pos(v.mid)}%` }} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        );
      })}
      <p class="fineprint">{tr('粗体是中位数，后面是四分位区间（一半世界线落在其中）。', 'Bold is the median, followed by the interquartile range (half of worldlines fall inside). OOM = orders of magnitude. ')}
        {data.rows.some((r) => r.kind === 'hours') ? tr('时间跨度的小条用对数刻度。', 'The time horizon strips use a log scale.') : ''}</p>
    </div>
  );
}
