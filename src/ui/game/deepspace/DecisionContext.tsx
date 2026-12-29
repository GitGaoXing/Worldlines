// DecisionContext.tsx — 决策弹层正文下面的“现在的数”：M5 新增的各种决策（前沿预警、配套订单、缺陷、群内碰撞、层规划、物质来源、
// 对齐临界）正文由模拟层写，这里把相关的公开读数列在下面，免得玩家要先关弹层去翻页签。只读公开视图。

import type { DecisionKind } from '../../../sim/events';
import { selectDeepSpace, selectFrontierWarning, selectOversightDeep } from '../../../sim/selectors';
import { formatNumber, formatPct, formatPower } from '../../format';
import { useGame } from '../session';
import { ValueList, ValueRow } from '../ValueRow';
import { frontierWarningText, formatDaySpan, formatMass } from './text';
import { t as tr } from '../../i18n/lang';

function FrontierWarningContext() {
  const v = useGame(selectFrontierWarning);
  if (!v) return null;
  const t = frontierWarningText(v);
  return (
    <div class="dctx">
      <div class="fw-split" role="group" aria-label={tr('差距拆成算力与软件', 'The gap split into compute and software')}>
        <div class={`fw-split__cell${v.computeGapOOM < 0 ? ' is-bad' : ''}`}>
          <span class="fw-split__label">{tr('训练算力', 'Training compute')}</span>
          <span class="fw-split__value num">{t.computeText}</span>
        </div>
        <div class={`fw-split__cell${v.softwareGapOOM < 0 ? ' is-bad' : ''}`}>
          <span class="fw-split__label">{tr('软件效率', 'Software efficiency')}</span>
          <span class="fw-split__value num">{t.softwareText}</span>
        </div>
      </div>
      <p class="fw-streak">{t.streakText}</p>
      <p class="fineprint">{t.advice}{v.leaseShare > 0 ? tr(` 现在出租的算力占 ${formatPct(v.leaseShare)}。`, ` Compute rented out now: ${formatPct(v.leaseShare)}.`) : tr(' 现在没有出租的算力可收。', ' No compute is rented out now, so there is none to take back.')}</p>
    </div>
  );
}

function BeltContext({ kind }: { kind: 'vitaminOrder' | 'defectRunaway' }) {
  const v = useGame(selectDeepSpace);
  if (!v) return null;
  const b = v.belt;
  if (kind === 'defectRunaway') {
    return (
      <ValueList label={tr('小行星带的缺陷', 'Defects in the asteroid belt')}>
        <ValueRow label={tr('带缺陷的工厂', 'Defective factories')} text={formatPct(b.defect.share, { decimals: 1 })} tone="bad" detail={tr(`警戒线 ${formatPct(b.defect.alarm)} · 失控线 ${formatPct(b.defect.runaway)}`, `Alert line ${formatPct(b.defect.alarm)} · runaway line ${formatPct(b.defect.runaway)}`)} />
        <ValueRow label={tr('现在的产出', 'Output now')} text={`×${formatNumber(b.defect.outputMult, 2)}`} detail={tr('缺陷拖低的产出倍数', 'Output multiplier after defects')} />
        <ValueRow label={tr('舰队', 'Fleet')} text={formatMass(b.fleet.fleetKg)} />
      </ValueList>
    );
  }
  const p = b.vitamins.plan;
  return (
    <ValueList label={tr('配套的账', 'Accounting for Earth parts')}>
      <ValueRow label={tr('库存加在途', 'Stock plus on the way')} text={formatMass(p.haveKg)} />
      <ValueRow label={tr(`未来 ${Math.round(p.horizonDays)} 天要用`, `Needed over the next ${Math.round(p.horizonDays)} days`)} text={`${formatMass(p.needMedianKg)} – ${formatMass(p.needHiKg)}`} detail={tr('中位 – 80% 上沿', 'Median – top of the 80% interval')} />
      <ValueRow label={tr('基准用时的公开后验', 'Public posterior for the base length')} text={formatDaySpan(b.posterior.lo80Days, b.posterior.hi80Days)} detail={tr(`已观测 ${b.posterior.n} 轮`, `${b.posterior.n} cycles observed`)} />
      <ValueRow label={tr('拖船排期', 'Tug backlog')} text={tr(`${Math.round(b.tug.backlogDays)} 天`, `${Math.round(b.tug.backlogDays)} days`)} detail={tr(`上限 ${b.tug.backlogMaxDays} 天`, `Limit ${b.tug.backlogMaxDays} days`)} />
    </ValueList>
  );
}

function SwarmContext({ kind }: { kind: 'swarmCollision' | 'layerPlan' | 'matterSource' }) {
  const v = useGame(selectDeepSpace);
  if (!v) return null;
  const m = v.mercury, br = v.brain;
  if (kind === 'swarmCollision') {
    return (
      <ValueList label={tr('戴森群的碰撞', 'Dyson swarm collisions')}>
        <ValueRow label={tr('碰撞损失', 'Collision loss')} text={tr(`${formatPct(m.collisionLossPerYear, { decimals: 1 })}/年`, `${formatPct(m.collisionLossPerYear, { decimals: 1 })}/yr`)} tone="bad" />
        <ValueRow label={tr('Grok 协调', 'Coordination by Grok')} text={formatPct(m.coordination)} />
        <ValueRow label={tr('截获功率', 'Power captured')} text={formatPower(m.capturedW)} detail={tr(`门槛 ${formatPower(m.gateW)}`, `Threshold ${formatPower(m.gateW)}`)} />
      </ValueList>
    );
  }
  if (kind === 'layerPlan') {
    return (
      <ValueList label={tr('计算层的前提', 'Requirements for compute layers')}>
        <ValueRow label={tr('芯片最高工作温度', 'Maximum chip operating temperature')} text={`${Math.round(br.chipMaxTempK)} K`} detail={tr('第 1 层不能超过它', 'Layer 1 cannot exceed it')} />
        <ValueRow label={tr('层数上限', 'Maximum number of layers')} text={tr(`${br.layersMax} 层`, `${br.layersMax} layers`)} />
        <ValueRow label={tr('水星物质倍数', 'Mercury matter multiplier')} text={`×${formatNumber(m.matterMult, 3)}`} detail={tr('越大舰队越慢；冷方案要的物质更多', 'Larger means a slower fleet; the cold plan needs more matter')} />
      </ValueList>
    );
  }
  return (
    <ValueList label={tr('水星的物质', 'Matter on Mercury')}>
      <ValueRow label={tr('水星已采', 'Mercury mined')} text={formatPct(m.minedShareOfMercury, { decimals: 1 })} detail={tr(`可采上限 ${formatMass(m.minableKg)}，已采 ${formatMass(m.minedKg)}`, `Minable limit ${formatMass(m.minableKg)}, mined ${formatMass(m.minedKg)}`)} />
      <ValueRow label={tr('物质倍数', 'Matter multiplier')} text={`×${formatNumber(m.matterMult, 3)}`} tone="warn" />
    </ValueList>
  );
}

function BrinkContext() {
  const o = useGame(selectOversightDeep);
  if (!o) return null;
  const top = o.rows.filter((r) => r.shareOfExposure > 0).sort((a, b) => b.shareOfExposure - a.shareOfExposure).slice(0, 3);
  return (
    <ValueList label={tr('对齐风险的现状', 'Alignment risk now')}>
      <ValueRow label={tr('对齐风险', 'Alignment risk')} text={formatPct(o.risk)} tone="bad" detail={tr(`均衡值 ${o.riskEquilibrium >= 1 ? '≥ 100%' : formatPct(o.riskEquilibrium)}（照现在的委托长期会到这里）`, `Equilibrium ${o.riskEquilibrium >= 1 ? '≥ 100%' : formatPct(o.riskEquilibrium)} (where it ends up with today’s delegation)`)} />
      <ValueRow label={tr('到失控还要', 'Until loss of control')} text={o.weeksToLoss === null ? tr('不会失控', 'Control will not be lost') : tr(`约 ${Math.max(1, Math.ceil(o.weeksToLoss))} 周`, `about ${Math.max(1, Math.ceil(o.weeksToLoss))} weeks`)}
        tone={o.weeksToLoss === null ? 'default' : 'bad'} detail={tr('按现在的委托与容量，均衡值不变时', 'At today’s delegation and capacity, with an unchanged equilibrium')} />
      <ValueRow label={tr('看不住占比', 'Unsupervised share')} text={formatPct(o.exposure, { decimals: 1 })} detail={top.map((r) => `${r.label} ${formatPct(r.shareOfExposure, { decimals: 1 })}`).join(tr('、', ', ')) || tr('没有委托', 'Nothing delegated')} />
    </ValueList>
  );
}

const SWARM_KINDS: readonly DecisionKind[] = ['swarmCollision', 'layerPlan', 'matterSource'];

/** 决策正文下面的读数；没有对应读数的种类返回 null。 */
export function DecisionContext({ kind }: { kind: DecisionKind }) {
  if (kind === 'frontierWarning') return <FrontierWarningContext />;
  if (kind === 'vitaminOrder' || kind === 'defectRunaway') return <BeltContext kind={kind} />;
  if (SWARM_KINDS.includes(kind)) return <SwarmContext kind={kind as 'swarmCollision' | 'layerPlan' | 'matterSource'} />;
  if (kind === 'alignmentBrink') return <BrinkContext />;
  return null;
}
