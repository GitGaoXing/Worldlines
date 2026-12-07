// OversightPanel.tsx — 公司页签里的「调度员与监督」卡：各业务域委托给 Grok 的自主程度（0–3 档，占几格监督容量）、
// 治理与安全研究预算、当前容量/占用/无人看管、对齐风险、自动研究限速。融资与决策事件永远归玩家。
// 只读 selectOversight / selectResearchThrottle / previewDelegation / previewOversightBudget / previewResearchThrottle；
// 改动只走 setDelegation / setOversightBudget / setResearchThrottle。
// 档位的好处：自动研究的档位决定越过研发自动化以后拿到多少提速（按数量级的份额，界面从视图里读，不写死）；其余业务域三档做的事
// 一样，只差占格和出事的后果——“岗位交给 Grok、人力成本下降”不是业务域，在机器人页签单独设置。

import { Card, ProgressBar } from '../components/Basics';
import { formatGameDate } from '../../sim/calendar';
import {
  previewDelegation, previewOversightBudget, previewResearchThrottle, selectOversight, selectResearchThrottle,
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
      {d.lastRunDay !== null && d.autonomy > 0 && <p class="fineprint">调度员最近一次代做：{formatGameDate(d.lastRunDay)}。</p>}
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
      {v.dispatcherUnlocked && <p class="fineprint">{OTHER_DOMAINS_NOTE}</p>}
      <ul class="deleg-list" aria-label="业务域的委托">
        {v.domains.map((d) => <DomainRow d={d} />)}
      </ul>
      {t !== null && (t.autoResearchUnlocked || t.throttle < 1) && <ThrottleBlock t={t} />}
      <BudgetBlock v={v} />
    </Card>
  );
}
