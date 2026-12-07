// OversightPanel.tsx — 公司页签里的「调度员与监督」卡：各业务域委托给 Grok 的自主程度（0–3 档，占几格监督容量）、
// 治理与安全研究预算、当前容量/占用/无人看管、对齐风险、自动研究限速。融资与决策事件永远归玩家。
// 只读 selectOversight / selectResearchThrottle / previewDelegation / previewOversightBudget / previewResearchThrottle；
// 改动只走 setDelegation / setOversightBudget / setResearchThrottle。
// 档位的好处：自动研究的档位决定越过研发自动化以后拿到多少提速（按数量级的份额，界面从视图里读，不写死）；其余业务域三档做的事
// 一样，只差占格和出事的后果——“岗位交给 Grok、人力成本下降”不是业务域，在机器人页签单独设置。

import { Card, Disclosure, ProgressBar } from '../components/Basics';
import { formatGameDate } from '../../sim/calendar';
import {
  previewDelegation, previewExposureIf, selectDeepSpaceBadge, selectOversightDeep, type OversightDeepView, type RiskBand,previewOversightBudget, previewResearchThrottle, selectOversight, selectResearchThrottle,
  type AutoResearchEffectView, type DelegationDomainView, type OversightView, type ResearchThrottleView,
} from '../../sim/selectors';
import type { Autonomy } from '../../sim/oversight';
import { formatBig, formatNumber, formatPct, formatSigned, formatUsd } from '../format';
import { ActionError, useAction } from './ActionButton';
import { DraftSlider, Hint } from './controls';
import { formatSlots } from './StatusBar';
import { gameStore, useGame } from './session';
import { ValueList, ValueRow } from './ValueRow';

const AUTONOMY_LEVELS: readonly Autonomy[] = [0, 1, 2, 3];
const AUTONOMY_NAMES: Readonly<Record<Autonomy, string>> = { 0: '不委托', 1: '建议后执行', 2: '常规自主', 3: '完全自主' };
/** 业务域各档的说明（自动研究另见 RESEARCH_DETAIL）。三档做的事一样，差别只在占格和出事的后果。 */
const AUTONOMY_DETAIL: Readonly<Record<Autonomy, string>> = {
  0: '这一块你自己管。',
  1: '调度员替你做这块的日常操作（眼下也直接执行）；有人复核，出事时损失约减半。',
  2: '调度员替你做这块的日常操作。',
  3: '调度员完全放手做这块的日常操作，占格最多；出事时损失更大。',
};
/** “自动研究”各档的说明；拿到多少提速另起一行（researchShareText）。 */
const RESEARCH_DETAIL: Readonly<Record<Autonomy, string>> = {
  0: '研究队列你自己排。',
  1: '调度员替你排研究队列（眼下也直接执行）；有人复核，出事时损失约减半。',
  2: '调度员替你排研究队列。',
  3: '调度员完全放手排研究队列，占格最多；出事时损失更大。',
};
/** 自动研究以外的业务域：档位没有额外的好处（“岗位交给 Grok”在机器人页签另设）。 */
const OTHER_DOMAINS_NOTE = '自动研究以外的业务域，三档做的事一样，档位越高只是占格越多；“岗位交给 Grok”（省人力成本、少拖期）在机器人页签单独设置。';

/** 自动研究的档位换到多少提速（各档的份额来自视图，与模拟层同一组常数）。 */
function researchShareText(r: AutoResearchEffectView): string {
  const shares = AUTONOMY_LEVELS.filter((a) => a > 0).map((a) => `${AUTONOMY_NAMES[a]} ${formatPct(r.shareByAutonomy[a])}`).join('、');
  return `越过研发自动化以后多出的提速按档位拿：${shares}（按数量级算），不委托拿不到；限速再按比例收回。`
    + (r.pastResearchAutomation ? '档位下面是按现在的限速研究快几倍。' : '还没越过，委托与否研究速度都一样。');
}
/** 预算滑杆的刻度数：最大值 = 刻度数 × 一格预算的步长（界面呈现用，不是游戏性常数）。 */
const BUDGET_SLIDER_STEPS = 50;
/** 限速滑杆：0–100%，步长 5%（界面呈现用）。 */
const THROTTLE_SLIDER_MAX = 100;
const THROTTLE_SLIDER_STEP = 5;

function DomainRow({ d }: { d: DelegationDomainView }) {
  const act = useAction();
  const s = gameStore.state;
  const locked = d.lockedReason !== null;
  const r = d.research;
  const previews = AUTONOMY_LEVELS.map((a) => (s ? previewDelegation(s, d.domain, a) : null));
  return (
    <li class="deleg">
      <div class="deleg__head">
        <span class="deleg__name">{d.label}</span>
        <span class="deleg__now num">{d.autonomy === 0 ? '自己管' : `${AUTONOMY_NAMES[d.autonomy]} · 占 ${formatSlots(d.slots)} 格`}</span>
      </div>
      <div class="deleg__opts" role="group" aria-label={`${d.label}的自主程度`}>
        {AUTONOMY_LEVELS.map((a, i) => {
          const pv = previews[i];
          const over = pv !== null && a !== d.autonomy && pv.overCapacity && a > d.autonomy;
          return (
            <button type="button" class={`deleg__opt${a === d.autonomy ? ' is-on' : ''}${over ? ' is-over' : ''}`} aria-pressed={a === d.autonomy}
              disabled={locked && a > 0}
              onClick={() => { if (a !== d.autonomy) act.run({ type: 'setDelegation', domain: d.domain, autonomy: a }); }}>
              <span class="deleg__opt-name">{AUTONOMY_NAMES[a]}</span>
              <span class="deleg__opt-slots num">{formatSlots(d.slotsByAutonomy[a])} 格</span>
              {r !== null && r.pastResearchAutomation && <span class="deleg__opt-slots num">研究 ×{formatBig(r.boostByAutonomy[a], 2)}</span>}
            </button>
          );
        })}
      </div>
      {locked && d.autonomy > 0
        ? <p class="fineprint">{d.lockedReason}。现在的委托不做事、只占格，点“不委托”收回。</p>
        : <p class="fineprint">{(r !== null ? RESEARCH_DETAIL : AUTONOMY_DETAIL)[d.autonomy]}</p>}
      {r !== null && !locked && <p class="fineprint">{researchShareText(r)}</p>}
      {d.lockedReason && d.autonomy === 0 && <p class="fineprint">{d.lockedReason}。</p>}
      {s && !locked && d.autonomy < 3 && (() => {
        const dx = previewExposureIf(s, d.domain, 3) - previewExposureIf(s, d.domain, d.autonomy);
        return Math.abs(dx) >= 0.0005
          ? <p class="fineprint">委托到“{AUTONOMY_NAMES[3]}”会让看不住占比 {formatSigned(dx * 100, 1)} 个百分点。</p>
          : null;
      })()}
      {d.lastRunDay !== null && d.autonomy > 0 &&<p class="fineprint">调度员最近一次代做：{formatGameDate(d.lastRunDay)}。</p>}
      {previews.some((p, i) => p !== null && p.overCapacity && AUTONOMY_LEVELS[i] > d.autonomy) && (
        <p class="fineprint deleg__warn">标橙的档位会让占用超出监督容量，超出的部分无人看管，对齐风险会上升。</p>
      )}
      {act.error && <ActionError message={act.error} />}
    </li>
  );
}

function CapacityBlock({ v }: { v: OversightView }) {
  const tone = v.level === 'ok' ? 'accent' : 'warn';
  return (
    <div class="ctl">
      <ProgressBar label="监督占用" value={v.capacity > 0 ? v.used / v.capacity : v.used > 0 ? 1 : 0}
        valueText={`${formatSlots(v.used)} / ${formatSlots(v.capacity)} 格`} tone={tone} />
      <ValueList label="监督容量与对齐风险">
        <ValueRow label="容量构成" text={`创始人 ${formatSlots(v.founderSlots)} + 治理团队 ${formatSlots(v.governanceSlots)}${v.otherSlots > 0.05 ? ` + Neuralink 与科技 ${formatSlots(v.otherSlots)}` : ""}${v.neuralinkMult > 1 ? ` · 再 ×${v.neuralinkMult}` : ""}`} />
        <ValueRow label="无人看管的占用" text={`${formatSlots(v.unsupervised)} 格`} tone={v.unsupervised > 0 ? 'warn' : 'default'} />
        <ValueRow label="对齐风险" text={formatPct(v.risk)} tone={v.level === 'danger' ? 'bad' : v.risk > 0 ? 'warn' : 'default'}
          detail={`峰值 ${formatPct(v.peakRisk)} · 到 ${formatPct(v.incidentRisk)} 开始出对齐事故`} />
        <ValueRow label="已发生的对齐事故" text={`${v.incidents} 次`} tone={v.incidents > 0 ? 'bad' : 'default'} />
      </ValueList>
      {v.lostControl && <Hint>风险到了顶，已经失控。</Hint>}
      {!v.lostControl && v.used > v.capacity && <Hint>占用超过了监督容量：超出的部分无人看管，对齐风险每周都在涨。收回一些委托，或加治理预算。</Hint>}
    </div>
  );
}

const BAND_NAMES: Readonly<Record<RiskBand, string>> = { green: '安全区', yellow: '关注区', orange: '事故区', red: '临界区' };
const BAND_HELP: Readonly<Record<RiskBand, string>> = {
  green: '风险低，照常运转。',
  yellow: '风险在爬，还没到出事故的线；该收的委托现在收最便宜。',
  orange: '已过事故线：对齐事故会按概率发生，每一起都要你拍板。',
  red: '已过临界线：再往上会触发“对齐临界”的决策，到 100% 即失控。',
};

function weeksText(w: number | null, never: string): string {
  if (w === null) return never;
  if (w <= 0) return '已经过了';
  return w < 104 ? `约 ${Math.ceil(w)} 周` : `约 ${formatNumber(w / 52, 1)} 年`;
}

/** 风险条：填充 = 风险，两条刻度 = 事故线与临界线；颜色随区间。 */
function RiskBar({ o }: { o: OversightDeepView }) {
  const pct = (x: number) => `${Math.max(0, Math.min(1, x)) * 100}%`;
  return (
    <div class={`risk risk--${o.band}`}>
      <div class="risk__label">
        <span>对齐风险 <b class="num">{formatPct(o.risk)}</b> · {BAND_NAMES[o.band]}</span>
        <span class="num">半年后约 {formatPct(o.riskInHalfYear)}</span>
      </div>
      <div class="risk__bar" role="img" aria-label={`对齐风险 ${formatPct(o.risk)}，事故线 ${formatPct(o.incidentRisk)}，临界线 ${formatPct(o.brinkRisk)}`}>
        <div class="risk__fill" style={{ width: pct(o.risk) }} />
        <div class="risk__tick" style={{ left: pct(o.incidentRisk) }} />
        <div class="risk__tick" style={{ left: pct(o.brinkRisk) }} />
      </div>
      <p class="risk__line">{BAND_HELP[o.band]}</p>
    </div>
  );
}

/**
 * Neuralink 4 级「纯数据流」：把各业务域看不住的份额画成实时的条，按对风险的贡献排序。
 * 取舍：不另造一套操作，只是读数更密、更直观（谁在拖风险一眼看见）；操作仍在上面的委托按钮里。
 * 4 级以前这块折叠成一张贡献表，不实时刷新感。
 */
function StreamList({ o }: { o: OversightDeepView }) {
  const rows = [...o.rows].sort((a, b) => b.shareOfExposure - a.shareOfExposure);
  const top = rows.length > 0 ? Math.max(rows[0].shareOfExposure, 1e-9) : 1;
  return (
    <ul class="stream" aria-label="各业务域的看不住份额（实时）">
      {rows.map((r) => (
        <li class={`stream__row${r.shareOfExposure > 0 && r.shareOfExposure >= top * 0.5 ? ' is-hot' : ''}${r.slots === 0 ? ' is-off' : ''}`}>
          <span class="stream__name">{r.label}{r.stalled ? '（停工）' : ''}</span>
          <span class="stream__val num">{formatSlots(r.slots)} 格 · 看不住 {formatPct(r.shareOfExposure, { decimals: 1 })}</span>
          <div class="stream__bar"><div class="stream__fill" style={{ width: `${(r.shareOfExposure / top) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

/** 风险区间、能力与对齐的差距、半年投影、各域贡献。解锁调度员或已有风险时显示。 */
function RiskBlock() {
  const o = useGame(selectOversightDeep);
  const deep = useGame(selectDeepSpaceBadge);
  if (!o) return null;
  const l4 = o.neuralinkLevel >= 4;
  const sorted = [...o.rows].filter((r) => r.shareOfExposure > 0).sort((a, b) => b.shareOfExposure - a.shareOfExposure);
  return (
    <div class="ctl">
      <h4 class="op__title">对齐风险的走向</h4>
      <RiskBar o={o} />
      <ValueList label="风险从哪来">
        <ValueRow label="能力领先对齐" text={`${formatNumber(o.alignmentGapOOM, 1)} 个数量级`}
          detail={`能力比研发自动化高 ${formatNumber(o.capabilityOOM, 1)} 个数量级；对齐每年追 ${formatPct(o.catchupPerYear)}`} />
        <ValueRow label="看不住占比" text={formatPct(o.exposure, { decimals: 1 })} tone={o.exposure > o.symbiosisMax ? 'warn' : 'default'}
          detail={`共生要求不超过 ${formatPct(o.symbiosisMax)}；最差一年均值 ${formatPct(o.worstYearShare, { decimals: 1 })}`} />
        <ValueRow label="照现在长期会到" text={o.riskEquilibrium >= 1 ? '≥ 100%' : formatPct(o.riskEquilibrium)} tone={o.riskEquilibrium >= o.incidentRisk ? 'bad' : 'default'} detail="委托不变时的均衡值" />
        <ValueRow label="到事故线" text={weeksText(o.weeksToIncident, '到不了')} detail={`${formatPct(o.incidentRisk)}`} />
        <ValueRow label="到临界线" text={weeksText(o.weeksToBrink, '到不了')} detail={`${formatPct(o.brinkRisk)}`} />
        <ValueRow label="到失控" text={weeksText(o.weeksToLoss, '到不了')} tone={o.weeksToLoss !== null ? 'bad' : 'default'} />
      </ValueList>
      {deep && o.deepSpace.lockedReason === null && o.deepSpace.autonomy > 0 && (
        <p class="fineprint">深空作业占 {formatSlots(o.deepSpace.slots)} 格；深空舰队越大占格越多，委托档位在“深空”页签里调。</p>
      )}
      {l4 ? (
        <Disclosure summary="Neuralink 4 级：实时数据流" defaultOpen>
          <p class="fineprint">脑机接口直连后，每个业务域看不住的份额实时读出，条越长越拖风险；变橙的是占大头的几项。</p>
          <StreamList o={o} />
        </Disclosure>
      ) : (
        sorted.length > 0 && (
          <Disclosure summary={`各业务域的贡献（前 ${Math.min(3, sorted.length)} 项）`}>
            <ValueList label="看不住占比的构成">
              {sorted.slice(0, 3).map((r) => <ValueRow label={r.label} text={formatPct(r.shareOfExposure, { decimals: 1 })} detail={`占 ${formatSlots(r.slots)} 格`} />)}
            </ValueList>
          </Disclosure>
        )
      )}
    </div>
  );
}

function BudgetBlock({ v }: { v: OversightView }) {
  const max = BUDGET_SLIDER_STEPS * v.budgetStepUsd;
  const gMax = Math.max(max, v.governanceUsdPerYear), sMax = Math.max(max, v.safetyUsdPerYear);
  const fmt = (x: number) => `${formatUsd(x)}/年`;
  return (
    <div class="ctl">
      <h4 class="op__title">治理与安全研究预算</h4>
      <DraftSlider
        label="治理团队预算" value={v.governanceUsdPerYear} min={0} max={gMax} step={v.budgetStepUsd} format={fmt}
        toAction={(g) => ({ type: 'setOversightBudget', governanceUsdPerYear: g, safetyUsdPerYear: v.safetyUsdPerYear })}
        preview={(g) => {
          const pv = gameStore.state ? previewOversightBudget(gameStore.state, g, v.safetyUsdPerYear) : null;
          return pv && <p class="fineprint">监督容量约 {formatSlots(pv.capacityAfter)} 格（治理团队贡献 {formatSlots(pv.governanceSlotsAfter)} 格）；实际花到 {fmt(v.governanceFundedPerYear)}。</p>;
        }}
      />
      <DraftSlider
        label="安全研究预算" value={v.safetyUsdPerYear} min={0} max={sMax} step={v.budgetStepUsd} format={fmt}
        toAction={(sf) => ({ type: 'setOversightBudget', governanceUsdPerYear: v.governanceUsdPerYear, safetyUsdPerYear: sf })}
        preview={(sf) => {
          const pv = gameStore.state ? previewOversightBudget(gameStore.state, v.governanceUsdPerYear, sf) : null;
          return pv && <p class="fineprint">每周约压低对齐风险 {formatPct(pv.riskDecayPerWeek, { decimals: 2 })}；实际花到 {fmt(v.safetyFundedPerYear)}。</p>;
        }}
      />
      <p class="fineprint">预算是年化目标，按天从现金里花；现金不够时实际花到的会比目标少。</p>
    </div>
  );
}

/** 限速滑杆下的说明：限速只管委托出去的自动研究；现在不起作用的情形照实说。 */
function throttleHint(t: ResearchThrottleView): string {
  return '限速只管委托出去的自动研究：占的监督格按比例减少；越过研发自动化以后，委托拿到的那部分提速也按比例收回（按数量级算）。'
    + (!t.autoResearchDelegated ? '现在没委托，限速不起作用。' : !t.pastResearchAutomation ? '还没越过研发自动化，研究速度不受影响。' : '');
}

/**
 * 自动研究限速：慢一点，占的监督格少一点，风险也少一点（PLAN 把它写成监督容量的取舍，所以滑杆只放在这张卡里）。
 * 它只作用于委托出去的自动研究；“自动研究已解锁”或“现在就在限速”时显示（对齐事故的选项会替玩家设限速，要能调回来）。
 */
function ThrottleBlock({ t }: { t: ResearchThrottleView }) {
  const s = gameStore.state;
  if (!s) return null;
  const now = previewResearchThrottle(s, t.throttle);
  return (
    <div class="ctl">
      <DraftSlider
        label="自动研究限速" value={Math.round(t.throttle * 100)} min={0} max={THROTTLE_SLIDER_MAX} step={THROTTLE_SLIDER_STEP}
        format={(x) => (x >= THROTTLE_SLIDER_MAX ? '不限速' : `${x}%`)}
        toAction={(x) => ({ type: 'setResearchThrottle', throttle: Math.round(x) / 100 })}
        preview={(x) => {
          const pv = previewResearchThrottle(s, x / 100);
          return (
            <p class="fineprint">
              研究速度 {formatNumber(pv.speedPerYear)} 有效人年/年（现在 {formatNumber(now.speedPerYear)}） · 监督占用 {formatSlots(pv.usedSlots)} / {formatSlots(pv.capacitySlots)} 格
              {pv.autoResearchSlots > 0 ? `，其中自动研究占 ${formatSlots(pv.autoResearchSlots)} 格` : ''}。
              {pv.unsupervisedSlots > 0
                ? `有 ${formatSlots(pv.unsupervisedSlots)} 格无人看管：对齐风险每周 ${formatSigned(pv.riskNetPerWeek * 100)} 个百分点。`
                : '占用没超出容量，都看得住。'}
            </p>
          );
        }}
        hint={throttleHint(t)}
      />
      {!t.autoResearchUnlocked && <p class="fineprint">“自动研究”这个业务域还没解锁（在研究页签的 Grok 分支里研究）。</p>}
    </div>
  );
}

export function OversightCard() {
  const v = useGame(selectOversight);
  const t = useGame(selectResearchThrottle);
  if (!v) return null;
  return (
    <Card title="调度员与监督" subtitle="把日常业务交给 Grok 代做，每个委托的业务域占用监督容量；占用超出容量，对齐风险就会上升。" level={3}>
      <p class="fineprint">融资、关联交易、决策事件和年终预测题永远由你亲自决定，不能委托。</p>
      <CapacityBlock v={v} />
      {(v.dispatcherUnlocked || v.risk > 0) && <RiskBlock />}
      {v.dispatcherUnlocked && <p class="fineprint">{OTHER_DOMAINS_NOTE}</p>}
      <ul class="deleg-list" aria-label="业务域的委托">
        {v.domains.map((d) => <DomainRow d={d} />)}
      </ul>
      {t !== null && (t.autoResearchUnlocked || t.throttle < 1) && <ThrottleBlock t={t} />}
      <BudgetBlock v={v} />
    </Card>
  );
}
