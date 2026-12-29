// BrainSection.tsx — 深空页签的“套娃脑”一段（阶段六）：各层的温度、半径与建成进度，层规划（自定各层温度）、回收水星舰队、
// 物质来源与终局门槛。只读 selectDeepSpace().brain（brainPublicView + 门槛）；改动走 setLayerPlan / recycleFleet。

import { useState } from 'preact/hooks';
import { Disclosure, ProgressBar } from '../../components/Basics';
import { Slider } from '../../components/Slider';
import { SegmentedControl } from '../../components/Segmented';
import type { BrainView } from '../../../sim/selectors';
import type { SwarmPublicView } from '../../../sim/selectors';
import { formatNumber, formatPct, formatPower } from '../../format';
import { ActionError, useAction } from '../ActionButton';
import { ConfirmAction, Hint } from '../controls';
import { formatBps } from '../units';
import { ValueList, ValueRow } from '../ValueRow';
import { MATTER_SOURCE_NAMES, formatMass } from './text';
import { t as tr } from '../../i18n/lang';

/** 层温滑杆的下限与步长，K（界面呈现；第 1 层的上限是芯片最高温度）。 */
const LAYER_TEMP_MIN_K = 20;
const LAYER_TEMP_STEP_K = 5;
/** 相邻两层至少差几 K（行动要求逐层严格降低）。 */
const LAYER_TEMP_GAP_K = 1;

/** 把温度数组规整成合法规划：第 1 层 ≤ 上限、逐层严格降低、不低于下限。纯函数（测试用）。 */
export function normalizeLayerTemps(temps: readonly number[], limitK: number): number[] {
  const out: number[] = [];
  let prev = limitK + LAYER_TEMP_GAP_K;
  for (const t of temps) {
    const x = Math.max(LAYER_TEMP_MIN_K, Math.min(t, prev - LAYER_TEMP_GAP_K));
    if (x <= LAYER_TEMP_MIN_K && out.length > 0 && out[out.length - 1] <= LAYER_TEMP_MIN_K) break;
    out.push(x);
    prev = x;
  }
  return out.length > 0 ? out : [Math.min(limitK, LAYER_TEMP_MIN_K)];
}

function LayerPlanEditor({ v }: { v: BrainView }) {
  const limit = Math.floor(v.chipMaxTempK);
  const [temps, setTemps] = useState<number[]>(() => normalizeLayerTemps(v.planTempsK ?? [limit], limit));
  const act = useAction();
  const setAt = (i: number, t: number) => setTemps(normalizeLayerTemps(temps.map((x, j) => (j === i ? t : x)), limit));
  return (
    <div class="ctl ds-layers">
      {temps.map((t, i) => {
        const hi = i === 0 ? limit : temps[i - 1] - LAYER_TEMP_GAP_K;
        return (
          <Slider key={i} label={tr(`第 ${i + 1} 层设计温度`, `Design temperature of layer ${i + 1}`)} value={Math.min(t, hi)} min={LAYER_TEMP_MIN_K} max={Math.max(hi, LAYER_TEMP_MIN_K + LAYER_TEMP_STEP_K)}
            step={LAYER_TEMP_STEP_K} format={(x) => `${Math.round(x)} K`} onInput={(x) => setAt(i, x)} onChange={(x) => setAt(i, x)}
            hint={i === 0 ? tr(`不能超过芯片最高温度 ${limit} K`, `Cannot exceed the chips’ maximum of ${limit} K`) : undefined} />
        );
      })}
      <div class="ds-layers__btns">
        <button type="button" class="btn btn--secondary btn--sm" disabled={temps.length >= v.layersMax}
          onClick={() => setTemps(normalizeLayerTemps([...temps, Math.max(LAYER_TEMP_MIN_K, temps[temps.length - 1] - 50)], limit))}>{tr('加一层', 'Add a layer')}</button>
        <button type="button" class="btn btn--secondary btn--sm" disabled={temps.length <= 1} onClick={() => setTemps(temps.slice(0, -1))}>{tr('去掉最外层', 'Remove the outermost')}</button>
        <button type="button" class="btn btn--primary btn--sm" onClick={() => { act.run({ type: 'setLayerPlan', tempsK: temps }); }}>{tr('确定规划', 'Set plan')}</button>
      </div>
      <p class="fineprint">{tr(<>层温越低理论比特率越高，但每一层要的物质也越多；最多 {v.layersMax} 层，从内到外逐层降温。改规划会让已建的层跟着调整。</>, <>Cooler layers have a higher theoretical bit rate but need more matter. At most {v.layersMax} layers, cooling from the inside out. Changing the plan makes existing layers adjust.</>)}</p>
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}

const RECYCLE_SHARES = ['10', '25', '50', '100'] as const;

function RecycleBlock({ v }: { v: BrainView }) {
  const [pct, setPct] = useState<string>('25');
  const kg = Math.floor((v.recyclableKg * Number(pct)) / 100);
  return (
    <div class="ctl">
      <p class="fineprint">{tr(<>水星舰队现有 {formatMass(v.recyclableKg)}。把一部分拆进计算层：换来材料，但舰队缩小、以后长得慢。</>, <>The Mercury fleet now holds {formatMass(v.recyclableKg)}. Part of it can be broken down into compute layers: you gain material, but the fleet shrinks and grows more slowly afterward.</>)}</p>
      <SegmentedControl size="sm" label={tr('回收多少', 'How much to recycle')} value={pct} onChange={setPct} options={RECYCLE_SHARES.map((p) => ({ value: p, label: `${p}%` }))} />
      <ConfirmAction label={tr(`回收 ${pct}%（${formatMass(kg)}）`, `Recycle ${pct}% (${formatMass(kg)})`)} question={tr(`把水星舰队的 ${formatMass(kg)} 拆进计算层？舰队会缩小，这一步不能撤回。`, `Break ${formatMass(kg)} of the Mercury fleet down into compute layers? The fleet will shrink, and this cannot be undone.`)}
        confirmLabel={tr('确认回收', 'Confirm recycling')} action={() => (kg > 0 ? { type: 'recycleFleet', kg } : null)} disabled={kg <= 0} />
    </div>
  );
}

export function BrainSection({ v, mercury, phase }: { v: BrainView; mercury: SwarmPublicView; phase: number }) {
  const m = v.metrics;
  const g = v.gate;
  return (
    <div class="ds-body">
      {!v.open && <Hint tone="info">{tr('计算层要到阶段六才开始建；现在可以先看看它长什么样，规划等阶段六入口会弹出来问。', 'Compute layers are built from phase six. You can look at them now; the plan is asked for when phase six begins.')}</Hint>}
      <ProgressBar label={tr('终局门槛：经过计算层的功率', 'Final threshold: power through the compute layers')} value={g.progress} valueText={`${formatPower(g.computeW)} / ${formatPower(g.targetW)}`} />
      <ValueList label={tr('套娃脑', 'Matrioshka brain')}>
        <ValueRow label={tr('第 1 层的温度', 'Temperature of layer 1')} text={g.chipsWithinLimit ? tr('在芯片最高温度之内', 'Within the chips’ maximum temperature') : v.layers.length === 0 ? tr('还没有层', 'No layers yet') : tr('超过芯片最高温度', 'Above the chips’ maximum temperature')}
          tone={v.layers.length === 0 ? 'muted' : g.chipsWithinLimit ? 'good' : 'bad'} detail={tr(`芯片最高工作温度 ${Math.round(v.chipMaxTempK)} K（终局还要求第 1 层不超过它）`, `Maximum chip operating temperature ${Math.round(v.chipMaxTempK)} K (the ending also requires layer 1 not to exceed it)`)} />
        <ValueRow label={tr('利用的功率', 'Power in use')} text={formatPower(m.harnessedW)} detail={tr(`卡尔达舍夫指数 ${formatNumber(m.kCompute, 3)}`, `Kardashev index ${formatNumber(m.kCompute, 3)}`)} />
        <ValueRow label={tr('比特率', 'Bit rate')} text={formatBps(m.bitsPerS)} detail={tr(`离兰道尔极限 ${formatNumber(m.landauerEff, 3)} 倍`, `${formatNumber(m.landauerEff, 3)}× the Landauer limit`)} />
        <ValueRow label={tr('分给经营的算力', 'Compute given to operations')} text={formatPower(m.opsW)} />
      </ValueList>
      {v.layers.length > 0 ? (
        <ul class="ds-layerlist">
          {v.layers.map((l, i) => (
            <li class="ds-layer">
              <div class="ds-layer__head"><strong>{tr(<>第 {i + 1} 层</>, <>Layer {i + 1}</>)}</strong><span class="num">{Math.round(l.tempK)} K · {formatNumber(l.radiusAu, 3)} AU</span></div>
              <ProgressBar label={tr('建成进度', 'Built')} value={l.progress} valueText={`${formatPct(l.progress)} · ${formatMass(l.massKg)}`} />
            </li>
          ))}
        </ul>
      ) : (
        <p class="fineprint">{tr(<>还没有建成的层。{v.planTempsK === null ? tr('阶段六入口会让你选一个规划（快 / 均衡 / 冷），也可以在下面自己定。', 'When phase six begins you choose a plan (fast / balanced / cold), or set your own below.') : tr('规划已定，材料到了就开始建。', 'The plan is set; building starts when material arrives.')}</>, <>No layers built yet. {v.planTempsK === null ? tr('阶段六入口会让你选一个规划（快 / 均衡 / 冷），也可以在下面自己定。', 'When phase six begins you choose a plan (fast / balanced / cold), or set your own below.') : tr('规划已定，材料到了就开始建。', 'The plan is set; building starts when material arrives.')}</>)}</p>
      )}
      <Disclosure summary={tr('层规划：层数与各层温度', 'Layer plan: number of layers and temperatures')}><LayerPlanEditor key={String(v.planTempsK)} v={v} /></Disclosure>
      <Disclosure summary={tr('回收水星舰队', 'Recycle the Mercury fleet')}><RecycleBlock v={v} /></Disclosure>
      <Disclosure summary={tr('物质来源', 'Sources of matter')}>
        <ValueList label={tr('物质', 'Matter')}>
          <ValueRow label={tr('水星已采', 'Mercury mined')} text={formatPct(mercury.minedShareOfMercury, { decimals: 1 })} detail={tr(`物质倍数 ×${formatNumber(mercury.matterMult, 3)}（≥ 1，越大舰队越慢）`, `Matter multiplier ×${formatNumber(mercury.matterMult, 3)} (≥ 1; larger means a slower fleet)`)} />
          <ValueRow label={tr('第二来源', 'Second source')} text={v.second.source === null ? tr('没开', 'Not open') : MATTER_SOURCE_NAMES[v.second.source]}
            detail={v.second.source === null ? (v.matterSourceAsked ? tr('已经问过，这次选了不开', 'Already asked; you chose not to open one') : tr('冷方案物质不够时会弹出决策：开火星或金星', 'If the cold plan runs short of matter, a decision appears: open Mars or Venus')) : tr('开采期的舰队按固定的物流倍数变慢', 'While mining there, the fleet is slowed by a fixed logistics multiplier')} />
        </ValueList>
        <p class="fineprint">{tr(<>第二来源开了以后，水星枯竭倍数不再往上爬，代价是固定变慢。{phase < 6 ? tr('阶段六才会弹出这个决策。', 'This decision only appears in phase six.') : ''}</>, <>Once a second source is open, the Mercury depletion multiplier stops rising, at the price of a fixed slowdown. {phase < 6 ? tr('阶段六才会弹出这个决策。', 'This decision only appears in phase six.') : ''}</>)}</p>
      </Disclosure>
    </div>
  );
}
