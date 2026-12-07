// DecisionContext.tsx — 决策弹层正文下面的“现在的数”：M5 新增的各种决策（前沿预警、配套订单、缺陷、群内碰撞、层规划、物质来源、
// 对齐临界）正文由模拟层写，这里把相关的公开读数列在下面，免得玩家要先关弹层去翻页签。只读公开视图。

import type { DecisionKind } from '../../../sim/events';
import { selectDeepSpace, selectFrontierWarning, selectOversightDeep } from '../../../sim/selectors';
import { formatNumber, formatPct, formatPower } from '../../format';
import { useGame } from '../session';
import { ValueList, ValueRow } from '../ValueRow';
import { frontierWarningText, formatDaySpan, formatMass } from './text';

function FrontierWarningContext() {
  const v = useGame(selectFrontierWarning);
  if (!v) return null;
  const t = frontierWarningText(v);
  return (
    <div class="dctx">
      <div class="fw-split" role="group" aria-label="差距拆成算力与软件">
        <div class={`fw-split__cell${v.computeGapOOM < 0 ? ' is-bad' : ''}`}>
          <span class="fw-split__label">训练算力</span>
          <span class="fw-split__value num">{t.computeText}</span>
        </div>
        <div class={`fw-split__cell${v.softwareGapOOM < 0 ? ' is-bad' : ''}`}>
          <span class="fw-split__label">软件效率</span>
          <span class="fw-split__value num">{t.softwareText}</span>
        </div>
      </div>
      <p class="fw-streak">{t.streakText}</p>
      <p class="fineprint">{t.advice}{v.leaseShare > 0 ? ` 现在出租的算力占 ${formatPct(v.leaseShare)}。` : ' 现在没有出租的算力可收。'}</p>
    </div>
  );
}

function BeltContext({ kind }: { kind: 'vitaminOrder' | 'defectRunaway' }) {
  const v = useGame(selectDeepSpace);
  if (!v) return null;
  const b = v.belt;
  if (kind === 'defectRunaway') {
    return (
      <ValueList label="小行星带的缺陷">
        <ValueRow label="带缺陷的工厂" text={formatPct(b.defect.share, { decimals: 1 })} tone="bad" detail={`警戒线 ${formatPct(b.defect.alarm)} · 失控线 ${formatPct(b.defect.runaway)}`} />
        <ValueRow label="现在的产出" text={`×${formatNumber(b.defect.outputMult, 2)}`} detail="缺陷拖低的产出倍数" />
        <ValueRow label="舰队" text={formatMass(b.fleet.fleetKg)} />
      </ValueList>
    );
  }
  const p = b.vitamins.plan;
  return (
    <ValueList label="配套的账">
      <ValueRow label="库存加在途" text={formatMass(p.haveKg)} />
      <ValueRow label={`未来 ${Math.round(p.horizonDays)} 天要用`} text={`${formatMass(p.needMedianKg)} – ${formatMass(p.needHiKg)}`} detail="中位 – 80% 上沿" />
      <ValueRow label="基准用时的公开后验" text={formatDaySpan(b.posterior.lo80Days, b.posterior.hi80Days)} detail={`已观测 ${b.posterior.n} 轮`} />
      <ValueRow label="拖船排期" text={`${Math.round(b.tug.backlogDays)} 天`} detail={`上限 ${b.tug.backlogMaxDays} 天`} />
    </ValueList>
  );
}

function SwarmContext({ kind }: { kind: 'swarmCollision' | 'layerPlan' | 'matterSource' }) {
  const v = useGame(selectDeepSpace);
  if (!v) return null;
  const m = v.mercury, br = v.brain;
  if (kind === 'swarmCollision') {
    return (
      <ValueList label="戴森群的碰撞">
        <ValueRow label="碰撞损失" text={`${formatPct(m.collisionLossPerYear, { decimals: 1 })}/年`} tone="bad" />
        <ValueRow label="Grok 协调" text={formatPct(m.coordination)} />
        <ValueRow label="截获功率" text={formatPower(m.capturedW)} detail={`门槛 ${formatPower(m.gateW)}`} />
      </ValueList>
    );
  }
  if (kind === 'layerPlan') {
    return (
      <ValueList label="计算层的前提">
        <ValueRow label="芯片最高工作温度" text={`${Math.round(br.chipMaxTempK)} K`} detail="第 1 层不能超过它" />
        <ValueRow label="层数上限" text={`${br.layersMax} 层`} />
        <ValueRow label="水星物质倍数" text={`×${formatNumber(m.matterMult, 3)}`} detail="越大舰队越慢；冷方案要的物质更多" />
      </ValueList>
    );
  }
  return (
    <ValueList label="水星的物质">
      <ValueRow label="水星已采" text={formatPct(m.minedShareOfMercury, { decimals: 1 })} detail={`可采上限 ${formatMass(m.minableKg)}，已采 ${formatMass(m.minedKg)}`} />
      <ValueRow label="物质倍数" text={`×${formatNumber(m.matterMult, 3)}`} tone="warn" />
    </ValueList>
  );
}

function BrinkContext() {
  const o = useGame(selectOversightDeep);
  if (!o) return null;
  const top = o.rows.filter((r) => r.shareOfExposure > 0).sort((a, b) => b.shareOfExposure - a.shareOfExposure).slice(0, 3);
  return (
    <ValueList label="对齐风险的现状">
      <ValueRow label="对齐风险" text={formatPct(o.risk)} tone="bad" detail={`均衡值 ${o.riskEquilibrium >= 1 ? '≥ 100%' : formatPct(o.riskEquilibrium)}（照现在的委托长期会到这里）`} />
      <ValueRow label="到失控还要" text={o.weeksToLoss === null ? '不会失控' : `约 ${Math.max(1, Math.ceil(o.weeksToLoss))} 周`}
        tone={o.weeksToLoss === null ? 'default' : 'bad'} detail="按现在的委托与容量，均衡值不变时" />
      <ValueRow label="看不住占比" text={formatPct(o.exposure, { decimals: 1 })} detail={top.map((r) => `${r.label} ${formatPct(r.shareOfExposure, { decimals: 1 })}`).join('、') || '没有委托'} />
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
