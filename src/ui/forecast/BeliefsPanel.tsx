// BeliefsPanel.tsx — “我的信念”：几个最要紧的先验做成滑杆，松手后用改过的先验重跑；与默认先验对比头条里程碑。

import { useEffect, useState } from 'preact/hooks';
import { Slider } from '../components/Slider';
import { Tag } from '../components/Tag';
import { formatDuration, formatHours, formatNumber, formatPct, formatSigned, formatYearCompact } from '../format';
import type { BeliefSpec, Beliefs } from './beliefs';
import { milestoneInfo, paramInfo, unitText } from './labels';
import { t as tr } from '../i18n/lang';

/** 按先验表的单位写数值。 */
export function formatBelief(spec: BeliefSpec, v: number): string {
  if (spec.kind === 'probability') return formatPct(v);
  if (spec.unit === 'h') return formatHours(v);
  if (spec.unit === '年') return formatDuration(v);
  const u = spec.unit && spec.unit !== '—' ? ` ${unitText(spec.unit)}` : '';
  return `${formatNumber(v, 2)}${u}`;
}

interface Props {
  specs: BeliefSpec[];
  beliefs: Beliefs;
  onChange: (b: Beliefs) => void;
  running: boolean;
  baseline: Record<string, number[]> | null;
  mine: Record<string, number[]> | null;
  shiftKeys: string[];
}

export function BeliefsPanel({ specs, beliefs, onChange, running, baseline, mine, shiftKeys }: Props) {
  // 拖动时只改显示；松手（change）才提交、触发重跑。
  const [draft, setDraft] = useState<Beliefs>(beliefs);
  useEffect(() => setDraft(beliefs), [beliefs]);
  const changed = Object.keys(beliefs).length > 0;
  const continuous = specs.filter((s) => s.kind !== 'probability');
  const switches = specs.filter((s) => s.kind === 'probability');

  const slider = (s: BeliefSpec) => {
    const v = draft[s.key] ?? s.defaultValue;
    const isDefault = beliefs[s.key] === undefined;
    const { label, symbol: sym } = paramInfo(s.key);
    const what = s.kind === 'logCenter' ? tr('中位', 'median') : tr('均值', 'mean');
    return (
      <div class="belief" key={s.key}>
        <Slider
          label={s.kind === 'probability' ? tr(`${label}的概率`, `Probability: ${label}`) : tr(`${label}（${what}）`, `${label} (${what})`)}
          value={s.toSlider(v)} min={s.sliderMin} max={s.sliderMax} step={s.sliderStep}
          format={(x) => formatBelief(s, s.fromSlider(x))}
          endLabels={[formatBelief(s, s.min), formatBelief(s, s.max)]}
          onInput={(x) => setDraft({ ...draft, [s.key]: s.fromSlider(x) })}
          onChange={(x) => onChange({ ...beliefs, [s.key]: s.fromSlider(x) })}
          disabled={false}
        />
        <p class="belief__meta">
          {s.tier && <Tag tier={s.tier} />}
          <span class="num">{sym} · {tr('默认', 'default')} {formatBelief(s, s.defaultValue)}</span>
          {!isDefault && <span class="chip chip--accent">{tr('已改', 'changed')}</span>}
        </p>
      </div>
    );
  };

  return (
    <div class="beliefs">
      <p class="body-text">
        {tr(
          '拖动滑杆改的是先验的中心（对数正态改中位、正态改均值，区间宽度不变）或情景开关的概率，松手后用同一个种子重跑。'
            + '随机数流不变，所以世界线前后一一对应，差别只来自你改的那几项。滑杆两端是默认先验的 90% 区间。',
          'A slider moves the center of a prior (the median of a lognormal, the mean of a normal; the width stays the same) or the probability of a scenario switch. When you let go, the forecast reruns with the same seed. '
            + 'The random numbers do not change, so worldlines match one to one and any difference comes only from what you changed. The ends of a slider are the 90% interval of the default prior.',
        )}
      </p>
      <div class="stack">{continuous.map(slider)}</div>
      {switches.length > 0 && (
        <>
          <h3 class="subhead">{tr('情景开关', 'Scenario switches')}</h3>
          <div class="stack">{switches.map(slider)}</div>
        </>
      )}
      <div class="row-wrap">
        <button type="button" class="btn btn--secondary" disabled={!changed} onClick={() => onChange({})}>{tr('恢复默认先验', 'Restore default priors')}</button>
        {running && <span class="meta" role="status">{tr('正在重算…', 'Recomputing…')}</span>}
      </div>
      <ShiftTable baseline={baseline} mine={mine} keys={shiftKeys} changed={changed} />
    </div>
  );
}

function ShiftTable({ baseline, mine, keys, changed }: { baseline: Record<string, number[]> | null; mine: Record<string, number[]> | null; keys: string[]; changed: boolean }) {
  if (!changed) return <p class="fineprint">{tr('现在用的是默认先验。改动滑杆后，这里对比默认先验和你的先验下的中位年份。', 'The default priors are in use. Move a slider to compare the median dates under the default priors and yours here.')}</p>;
  const cell = (v: number | undefined) => (v === undefined ? '…' : Number.isFinite(v) ? formatYearCompact(v) : tr('之后', 'later'));
  return (
    <div class="table-wrap" tabIndex={0} role="region" aria-label={tr('默认先验与你的先验下的中位年份', 'Median dates under the default priors and yours')}>
      <table class="data-table num">
        <thead>
          <tr>
            <th scope="col">{tr('里程碑', 'Milestone')}</th><th scope="col">{tr('默认先验', 'Default')}</th>
            <th scope="col">{tr('你的先验', 'Yours')}</th><th scope="col">{tr('变化', 'Change')}</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => {
            const a = baseline?.[k]?.[1], b = mine?.[k]?.[1];
            const d = a !== undefined && b !== undefined && Number.isFinite(a) && Number.isFinite(b) ? b - a : NaN;
            return (
              <tr key={k}>
                <th scope="row">{milestoneInfo(k).short}</th>
                <td>{cell(a)}</td>
                <td>{cell(b)}</td>
                <td>{Number.isFinite(d) ? tr(`${formatSigned(d, 1)} 年`, `${formatSigned(d, 1)} yr`) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p class="fineprint table-note">{tr('中位年份，不含观测更新。“…”表示默认先验的对照推演还在跑。', 'Median dates, without observations. “…” means the comparison run with default priors is still going.')}</p>
    </div>
  );
}
