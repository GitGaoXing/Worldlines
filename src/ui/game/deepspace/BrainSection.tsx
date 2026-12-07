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
          <Slider key={i} label={`第 ${i + 1} 层设计温度`} value={Math.min(t, hi)} min={LAYER_TEMP_MIN_K} max={Math.max(hi, LAYER_TEMP_MIN_K + LAYER_TEMP_STEP_K)}
            step={LAYER_TEMP_STEP_K} format={(x) => `${Math.round(x)} K`} onInput={(x) => setAt(i, x)} onChange={(x) => setAt(i, x)}
            hint={i === 0 ? `不能超过芯片最高温度 ${limit} K` : undefined} />
        );
      })}
      <div class="ds-layers__btns">
        <button type="button" class="btn btn--secondary btn--sm" disabled={temps.length >= v.layersMax}
          onClick={() => setTemps(normalizeLayerTemps([...temps, Math.max(LAYER_TEMP_MIN_K, temps[temps.length - 1] - 50)], limit))}>加一层</button>
        <button type="button" class="btn btn--secondary btn--sm" disabled={temps.length <= 1} onClick={() => setTemps(temps.slice(0, -1))}>去掉最外层</button>
        <button type="button" class="btn btn--primary btn--sm" onClick={() => { act.run({ type: 'setLayerPlan', tempsK: temps }); }}>确定规划</button>
      </div>
      <p class="fineprint">层温越低理论比特率越高，但每一层要的物质也越多；最多 {v.layersMax} 层，从内到外逐层降温。改规划会让已建的层跟着调整。</p>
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
      <p class="fineprint">水星舰队现有 {formatMass(v.recyclableKg)}。把一部分拆进计算层：换来材料，但舰队缩小、以后长得慢。</p>
      <SegmentedControl size="sm" label="回收多少" value={pct} onChange={setPct} options={RECYCLE_SHARES.map((p) => ({ value: p, label: `${p}%` }))} />
      <ConfirmAction label={`回收 ${pct}%（${formatMass(kg)}）`} question={`把水星舰队的 ${formatMass(kg)} 拆进计算层？舰队会缩小，这一步不能撤回。`}
        confirmLabel="确认回收" action={() => (kg > 0 ? { type: 'recycleFleet', kg } : null)} disabled={kg <= 0} />
    </div>
  );
}

export function BrainSection({ v, mercury, phase }: { v: BrainView; mercury: SwarmPublicView; phase: number }) {
  const m = v.metrics;
  const g = v.gate;
  return (
    <div class="ds-body">
      {!v.open && <Hint tone="info">计算层要到阶段六才开始建；现在可以先看看它长什么样，规划等阶段六入口会弹出来问。</Hint>}
      <ProgressBar label="终局门槛：经过计算层的功率" value={g.progress} valueText={`${formatPower(g.computeW)} / ${formatPower(g.targetW)}`} />
      <ValueList label="套娃脑">
        <ValueRow label="第 1 层的温度" text={g.chipsWithinLimit ? '在芯片最高温度之内' : v.layers.length === 0 ? '还没有层' : '超过芯片最高温度'}
          tone={v.layers.length === 0 ? 'muted' : g.chipsWithinLimit ? 'good' : 'bad'} detail={`芯片最高工作温度 ${Math.round(v.chipMaxTempK)} K（终局还要求第 1 层不超过它）`} />
        <ValueRow label="利用的功率" text={formatPower(m.harnessedW)} detail={`卡尔达舍夫指数 ${formatNumber(m.kCompute, 3)}`} />
        <ValueRow label="比特率" text={formatBps(m.bitsPerS)} detail={`离兰道尔极限 ${formatNumber(m.landauerEff, 3)} 倍`} />
        <ValueRow label="分给经营的算力" text={formatPower(m.opsW)} />
      </ValueList>
      {v.layers.length > 0 ? (
        <ul class="ds-layerlist">
          {v.layers.map((l, i) => (
            <li class="ds-layer">
              <div class="ds-layer__head"><strong>第 {i + 1} 层</strong><span class="num">{Math.round(l.tempK)} K · {formatNumber(l.radiusAu, 3)} AU</span></div>
              <ProgressBar label="建成进度" value={l.progress} valueText={`${formatPct(l.progress)} · ${formatMass(l.massKg)}`} />
            </li>
          ))}
        </ul>
      ) : (
        <p class="fineprint">还没有建成的层。{v.planTempsK === null ? '阶段六入口会让你选一个规划（快 / 均衡 / 冷），也可以在下面自己定。' : '规划已定，材料到了就开始建。'}</p>
      )}
      <Disclosure summary="层规划：层数与各层温度"><LayerPlanEditor key={String(v.planTempsK)} v={v} /></Disclosure>
      <Disclosure summary="回收水星舰队"><RecycleBlock v={v} /></Disclosure>
      <Disclosure summary="物质来源">
        <ValueList label="物质">
          <ValueRow label="水星已采" text={formatPct(mercury.minedShareOfMercury, { decimals: 1 })} detail={`物质倍数 ×${formatNumber(mercury.matterMult, 3)}（≥ 1，越大舰队越慢）`} />
          <ValueRow label="第二来源" text={v.second.source === null ? '没开' : MATTER_SOURCE_NAMES[v.second.source]}
            detail={v.second.source === null ? (v.matterSourceAsked ? '已经问过，这次选了不开' : '冷方案物质不够时会弹出决策：开火星或金星') : '开采期的舰队按固定的物流倍数变慢'} />
        </ValueList>
        <p class="fineprint">第二来源开了以后，水星枯竭倍数不再往上爬，代价是固定变慢。{phase < 6 ? '阶段六才会弹出这个决策。' : ''}</p>
      </Disclosure>
    </div>
  );
}
