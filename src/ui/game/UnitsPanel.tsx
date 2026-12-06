// UnitsPanel.tsx — 公司页签的八个经营单元：每个一张小卡（关键经营数），Starlink、Tesla（Cybercab）、Optimus 可以设扩张目标。

import { useState } from 'preact/hooks';
import { Card } from '../components/Basics';
import type { CompanyTabView, UnitTargetView, UnitView } from '../../sim/selectors';
import { formatMetric } from './units';
import { ActionButton } from './ActionButton';
import { ValueList, ValueRow } from './ValueRow';

function TargetOp({ t }: { t: UnitTargetView }) {
  const [text, setText] = useState('');
  const parsed = Number(text.replace(/[,\s]/g, ''));
  const valid = text.trim() !== '' && Number.isFinite(parsed) && parsed >= 0;
  return (
    <div class="target-op">
      <ValueList label={t.label}>
        <ValueRow label={t.label} text={t.value === null ? '未设（维持）' : formatMetric(t.value, t.unit)}
          detail={t.capacity !== null ? `产能上限 ${formatMetric(t.capacity, t.unit)}` : undefined} />
      </ValueList>
      <div class="inline-form">
        <label class="field">
          <span class="field__label">新目标（{t.unit}）</span>
          <input class="field__input num" inputMode="numeric" value={text} placeholder={String(Math.round(t.current))}
            onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <ActionButton label="设定" size="sm" variant="secondary" disabled={!valid}
          action={() => (valid ? { type: 'setUnitTarget', target: t.target, value: parsed } : null)} onDone={() => setText('')} />
      </div>
      <p class="fineprint">{t.effect}</p>
    </div>
  );
}

function UnitCard({ u }: { u: UnitView }) {
  return (
    <li class="unit">
      <div class="unit__head"><span class="unit__name">{u.label}</span><span class="unit__entity">{u.entityLabel}</span></div>
      <ValueList label={`${u.label} 经营数`}>
        {u.metrics.map((m) => <ValueRow label={m.label} value={m.value} unit={m.unit} />)}
      </ValueList>
      {u.target && <TargetOp t={u.target} />}
    </li>
  );
}

export function UnitsCard({ v }: { v: CompanyTabView }) {
  return (
    <Card title="经营单元" subtitle="八家公司的关键数；三项可以设扩张目标。" level={3}>
      <ul class="unit-list">{v.units.map((u) => <UnitCard u={u} />)}</ul>
    </Card>
  );
}
