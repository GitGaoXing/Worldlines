// PersonalPanel.tsx — 个人面板：按自己的任务构成看“多少比例的任务已由 AI 或机器人在做”随时间的分布，以及该盯的读数。
// 只描述模型里的任务替代，不告诉任何人该做什么。

import { useEffect, useState } from 'preact/hooks';
import type { PersonalView } from '../../forecast/personal';
import { CATS, T0 } from '../../data/priors';
import { BandChart } from '../charts/BandChart';
import { IntervalChart } from '../charts/IntervalChart';
import { Slider } from '../components/Slider';
import { ChartState } from '../charts/ChartState';
import { formatPct, formatYearCompact, formatYearMonth } from '../format';
import { MIX_PRESETS } from './config';
import { bandPoints, milestoneRow } from './liveAdapter';

interface Props {
  mix: Record<string, number>;
  onChange: (mix: Record<string, number>) => void;
  view: PersonalView | null;
  pending: boolean;
  weighted: boolean;
  /** 年份轴（与报告主图一致）。 */
  domain: [number, number];
  horizonLabel: string;
}

/** 滑杆的取值范围（相对权重，显示时归一化成百分比）。 */
const MIX_MAX = 100;

function normalized(mix: Record<string, number>): number[] {
  const v = CATS.map((c) => Math.max(0, mix[c.key] ?? 0));
  const s = v.reduce((a, b) => a + b, 0);
  return s > 0 ? v.map((x) => x / s) : v;
}

/** 把一组相对权重换成整数百分比（最大余数法，和为 100）。 */
export function toPercents(weights: Record<string, number>): Record<string, number> {
  const n = normalized(weights).map((x) => x * 100);
  const fl = n.map(Math.floor);
  let rest = 100 - fl.reduce((a, b) => a + b, 0);
  const order = n.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (rest <= 0) break; fl[i]++; rest--; }
  return Object.fromEntries(CATS.map((c, i) => [c.key, fl[i]]));
}

export function PersonalPanel({ mix, onChange, view: viewProp, pending, weighted, domain: domainProp, horizonLabel }: Props) {
  // 防御：汇总没回来、热更新中途、或结果形状不对时都只显示占位，不抛错。
  const view = viewProp && viewProp.t && viewProp.t.length > 0 && Array.isArray(viewProp.thresholds) && Array.isArray(viewProp.categories) ? viewProp : null;
  const domain: [number, number] = Array.isArray(domainProp) && Number.isFinite(domainProp[0]) && Number.isFinite(domainProp[1]) && domainProp[1] > domainProp[0]
    ? domainProp
    : [T0, view ? view.t[view.t.length - 1] : T0 + 1];
  const [draft, setDraft] = useState(mix);
  useEffect(() => setDraft(mix), [mix]);
  const share = normalized(draft);
  const total = CATS.reduce((a, c) => a + (draft[c.key] ?? 0), 0);

  const pickPreset = (w: Record<string, number>) => onChange(toPercents(w));

  return (
    <div class="personal">
      <p class="body-text">
        按你自己的工作里六类任务各占多少来设。滑杆是相对分量，下面的百分比是归一化之后的构成。
        结果说的是：在模型的世界线里，这样一份工作有多少比例的任务已经实际由 AI 或机器人在做。
      </p>
      <div class="preset-row" role="group" aria-label="示例构成">
        {MIX_PRESETS.map((p) => (
          <button type="button" class="btn btn--secondary btn--sm" key={p.id} onClick={() => pickPreset(p.weights)}>{p.label}</button>
        ))}
      </div>
      <p class="fineprint">示例只是举例的构成，不是任何职业的统计数据；“全体平均”按模型里六类工作的工资份额。</p>
      <div class="stack stack--tight">
        {CATS.map((c, j) => (
          <Slider
            key={c.key}
            label={c.label}
            value={draft[c.key] ?? 0} min={0} max={MIX_MAX} step={1}
            format={() => formatPct(share[j])}
            onInput={(v) => setDraft({ ...draft, [c.key]: v })}
            onChange={(v) => {
              const next = { ...draft, [c.key]: v };
              if (CATS.some((k) => (next[k.key] ?? 0) > 0)) onChange(next);
            }}
          />
        ))}
      </div>
      {total <= 0 && <p class="notice notice--warn">六类都是 0：至少给一类一点分量。</p>}

      <h3 class="subhead">你的任务有多少已被替代</h3>
      {weighted && <p class="fineprint">已按“观测更新”里生效的读数加权。</p>}
      {!view ? (
        <ChartState loading={pending} height={220} emptyText="推演完成后显示" />
      ) : (
        <div aria-busy={pending || undefined} class={pending ? 'is-stale' : undefined}>
          <dl class="thresholds">
            {view.thresholds.map((th) => (
              <div class="threshold" key={th.level}>
                <dt>{formatPct(th.level)} 的任务</dt>
                <dd class="num">
                  <strong>{Number.isFinite(th.dates.p50) ? formatYearMonth(th.dates.p50) : `${horizonLabel}之后`}</strong>
                  <span class="threshold__band">
                    八成世界线在 {Number.isFinite(th.dates.p10) ? formatYearCompact(th.dates.p10) : '之后'}–{Number.isFinite(th.dates.p90) ? formatYearCompact(th.dates.p90) : '之后'}
                  </span>
                  {th.notReached >= 0.005 && <span class="threshold__note">{formatPct(th.notReached)} 的世界线到 {horizonLabel}仍未达到</span>}
                </dd>
              </div>
            ))}
          </dl>
          <BandChart
            title="你的任务构成：AI 能做的份额与已替代的份额"
            domain={domain}
            series={[
              { key: 'capable', label: 'AI 能做', role: 'cog', points: bandPoints(view.t, view.capable, domain[1]) },
              { key: 'displaced', label: '已替代', role: 'accent', points: bandPoints(view.t, view.displaced, domain[1]) },
            ]}
          />
          <h3 class="subhead">各类任务过半已替代的年份</h3>
          <IntervalChart
            title="各类任务过半已替代的年份"
            rows={view.categories.filter((c) => c.weight > 0).map((c) => {
              const j = CATS.findIndex((k) => k.key === c.key);
              const row = milestoneRow(j >= 0 ? `C${j}` : c.key, c.half);
              return { ...row, label: `${c.label} · 占 ${formatPct(c.weight)}` };
            })}
            domain={domain} horizonLabel={horizonLabel}
          />
          <h3 class="subhead">该盯的读数</h3>
          <ol class="watch-list">
            {view.signposts.map((s) => (
              <li key={s.id}>
                <strong>{s.title}</strong>
                <p>{s.why}</p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
