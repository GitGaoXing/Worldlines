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
import { MIX_PRESETS, presetLabel } from './config';
import { bandPoints, milestoneRow } from './liveAdapter';
import { catLabel } from './labels';
import { signpostsEn } from './personalEn';
import { t as tr } from '../i18n/lang';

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
        {tr(
          '按你自己的工作里六类任务各占多少来设。滑杆是相对分量，下面的百分比是归一化之后的构成。'
            + '结果说的是：在模型的世界线里，这样一份工作有多少比例的任务已经实际由 AI 或机器人在做。',
          'Set how much of your own work falls into each of the six kinds. Sliders are relative weights; the percentages show the mix after normalizing. '
            + 'The result says what share of the tasks in such a job is actually being done by AI or robots in the model’s worldlines.',
        )}
      </p>
      <div class="preset-row" role="group" aria-label={tr('示例构成', 'Example mixes')}>
        {MIX_PRESETS.map((p) => (
          <button type="button" class="btn btn--secondary btn--sm" key={p.id} onClick={() => pickPreset(p.weights)}>{presetLabel(p)}</button>
        ))}
      </div>
      <p class="fineprint">{tr('示例只是举例的构成，不是任何职业的统计数据；“全体平均”按模型里六类工作的工资份额。', 'The examples are illustrations, not statistics about any occupation. “Average of all work” uses the model’s wage shares of the six kinds.')}</p>
      <div class="stack stack--tight">
        {CATS.map((c, j) => (
          <Slider
            key={c.key}
            label={catLabel(c)}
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
      {total <= 0 && <p class="notice notice--warn">{tr('六类都是 0：至少给一类一点分量。', 'All six are 0. Give at least one of them some weight.')}</p>}

      <h3 class="subhead">{tr('你的任务有多少已被替代', 'How much of your work is displaced')}</h3>
      {weighted && <p class="fineprint">{tr('已按“观测更新”里生效的读数加权。', 'Weighted by the readings active under “Updating on observations”.')}</p>}
      {!view ? (
        <ChartState loading={pending} height={220} emptyText={tr('推演完成后显示', 'Shown once the forecast finishes')} />
      ) : (
        <div aria-busy={pending || undefined} class={pending ? 'is-stale' : undefined}>
          <dl class="thresholds">
            {view.thresholds.map((th) => (
              <div class="threshold" key={th.level}>
                <dt>{tr(`${formatPct(th.level)} 的任务`, `${formatPct(th.level)} of tasks`)}</dt>
                <dd class="num">
                  <strong>{Number.isFinite(th.dates.p50) ? formatYearMonth(th.dates.p50) : tr(`${horizonLabel}之后`, `After ${horizonLabel}`)}</strong>
                  <span class="threshold__band">
                    {tr('八成世界线在 ', '80% of worldlines: ')}{Number.isFinite(th.dates.p10) ? formatYearCompact(th.dates.p10) : tr('之后', 'later')}{tr('–', ' – ')}{Number.isFinite(th.dates.p90) ? formatYearCompact(th.dates.p90) : tr('之后', 'later')}
                  </span>
                  {th.notReached >= 0.005 && <span class="threshold__note">{tr(`${formatPct(th.notReached)} 的世界线到 ${horizonLabel}仍未达到`, `Not reached by ${horizonLabel} in ${formatPct(th.notReached)} of worldlines`)}</span>}
                </dd>
              </div>
            ))}
          </dl>
          <BandChart
            title={tr('你的任务构成：AI 能做的份额与已替代的份额', 'Your mix: share AI can do and share displaced')}
            domain={domain}
            series={[
              { key: 'capable', label: tr('AI 能做', 'AI can do'), role: 'cog', points: bandPoints(view.t, view.capable, domain[1]) },
              { key: 'displaced', label: tr('已替代', 'Displaced'), role: 'accent', points: bandPoints(view.t, view.displaced, domain[1]) },
            ]}
          />
          <h3 class="subhead">{tr('各类任务过半已替代的年份', 'When half of each kind of task is displaced')}</h3>
          <IntervalChart
            title={tr('各类任务过半已替代的年份', 'When half of each kind of task is displaced')}
            rows={view.categories.filter((c) => c.weight > 0).map((c) => {
              const j = CATS.findIndex((k) => k.key === c.key);
              const row = milestoneRow(j >= 0 ? `C${j}` : c.key, c.half);
              return { ...row, label: `${catLabel(c)} · ${tr('占 ', '')}${formatPct(c.weight)}` };
            })}
            domain={domain} horizonLabel={horizonLabel}
          />
          <h3 class="subhead">{tr('该盯的读数', 'Readings to watch')}</h3>
          <ol class="watch-list">
            {tr(view.signposts, signpostsEn(view)).map((s) => (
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
