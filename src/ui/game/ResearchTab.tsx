// ResearchTab.tsx — 研究页签：顶部的研究进度（按时间写）、研究速度与支出（滑杆拖动时预览研发人年与研究速度）、研究队列（增删排序）、
// 向物理极限收敛的可重复节点（M4 修复 G8）、自动研究各档的速度与每级天数、科技树（九个分支，节点状态、证据等级、工作量与预计用时）、
// Grok 相对前沿的位置。
//
// 用时区间来自两个速度：现在实际花到的钱算出的速度，和研究线拿满目标支出时的速度（研究线额度或现金不够时两者不同）。
// 这是按现在的能力外推，不是承诺：Grok 变强、支出变化、监管减速都会改变它。
// G8（设计 M5_DESIGN_B 4.6 的研究页部分）：顶部不写放大倍数，写时间——研究速度、下一级约几天、树上剩几个节点约几天；
// 放大倍数收进“详细”，用研究速度 ÷ 研发人力这一句量级话（界面上已有的两个数之比，不加新信息）。

import { Card, Disclosure, ProgressBar } from '../components/Basics';
import { Chip, Tag } from '../components/Tag';
import { DAYS_PER_YEAR } from '../../data/balance';
import type { TechFlag } from '../../data/tech';
import {
  selectResearchTab, type AutoResearchTierView, type GrokPositionView, type RepeatableRowView, type ResearchQueueItemView, type ResearchTabView, type TechNodeStatus, type TechNodeView,
} from '../../sim/selectors';
import { formatBig, formatFlops, formatNumber, formatDuration, formatPct, formatSigned, formatUsd } from '../format';
import { ActionButton, ActionError, useAction } from './ActionButton';
import { DraftSlider, Hint } from './controls';
import { gameStore, useGame } from './session';
import { formatGrokGap, formatMonth, formatMonthRange } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { getLang, t as tr, tList as trList } from '../i18n/lang';
import { formatGameDate, phaseName } from '../i18n/simText';
import { previewResearchSpend } from './previews';

/** 支出滑杆的上限：开局水平的这么多倍，或现在目标的这么多倍，取大的那个；步长 1 亿美元/年。 */
const SPEND_SLIDER_START_MULT = 10;
const SPEND_SLIDER_TARGET_MULT = 2;
const SPEND_SLIDER_STEP_USD = 1e8;
/** 两个速度差不到这个倍数时，用时只写一个数（不写区间）。 */
const ETA_SAME_RATIO = 1.02;
/** 预计用时超过这么多年就不写完工日期了（速度极低时日期没意义）。 */
const ETA_DATE_MAX_YEARS = 50;

const STATUS_LABELS: Readonly<Record<TechNodeStatus, string>> = {
  get done() { return tr('已完成', 'Done'); }, get researchable() { return tr('可研究', 'Available'); }, get blocked() { return tr('暂不能研究', 'Not available yet'); }, get locked() { return tr('锁定', 'Locked'); }, get project() { return tr('项目承载', 'Needs a project'); }, // blocked 可能是阶段不够或前置没完成，原因另起一行
};
const STATUS_TONES: Readonly<Record<TechNodeStatus, 'neutral' | 'accent' | 'warn' | 'cog' | 'phys'>> = {
  done: 'accent', researchable: 'cog', blocked: 'warn', locked: 'neutral', project: 'phys',
};
/** 解锁标志的中文说明（与 data/tech.ts 的 TECH_FLAGS 注释一致）。 */
const FLAG_LABELS: Readonly<Record<TechFlag, string>> = {
  get dispatcher() { return tr('可以把业务域委托给 Grok（调度员）', 'Business areas can be delegated to Grok (the dispatcher)'); },
  get autoResearch() { return tr('可以委托“自动研究”这个业务域', 'The “Automated research” business area can be delegated'); },
  get neuralinkL2() { return tr('Neuralink 2 级：监督容量 +2 格、信号读数噪声减半', 'Neuralink level 2: +2 slots of oversight capacity, signal readings half as noisy'); },
  get neuralinkL3() { return tr('Neuralink 3 级：监督容量 ×10', 'Neuralink level 3: oversight capacity ×10'); },
  get physUnstructuredMarket() { return tr('可以把 Optimus 卖进非结构化体力市场（阶段二起生效）', 'Optimus can be sold into the unstructured physical work market (from phase two)'); },
  get padCapMultiDaily() { return tr('发射台年上限的“一天多次”档（还要环评扩容项目）', '“Several flights a day” tier for the yearly pad limit (also needs the environmental expansion project)'); },
  get spaceGradeChips() { return tr('Terafab 可以产空间级（耐辐射）芯片', 'Terafab can make space-grade (radiation-hardened) chips'); },
  get neuralinkL4() { return tr('Neuralink 4 级：监督容量与对齐跟进再升一档，监督卡变成实时数据流；是“人机共生”结局的前提之一', 'Neuralink level 4: another step up in oversight capacity and alignment catch-up, and the oversight card becomes a live data feed. One of the requirements for the “Human–machine symbiosis” ending'); },
  // M5（H5a 定稿）：阶段四至六的解锁
  get beltSeeds() { return tr('可以向小行星带发射自复制种子（深空页签的“小行星带”）', 'Self-replicating seeds can be launched to the asteroid belt (“Asteroid belt” in the Deep space tab)'); },
  get powerBeaming() { return tr('可以把内侧（SPS）的电送去小行星带，让舰队不缺电', 'Inner-system (SPS) power can be beamed to the asteroid belt so the fleet does not run short'); },
  get mercuryMining() { return tr('可以向水星发种子、开采水星，建戴森群（深空页签的“水星与戴森群”）', 'Seeds can be sent to Mercury to mine it and build a Dyson swarm (“Mercury and the Dyson swarm” in the Deep space tab)'); },
  get microFab() { return tr('小行星带可以建微型 Terafab 网络：就地造芯片，不再进口地球配套', 'The asteroid belt can build a micro-Terafab network and make chips locally, ending imports of parts from Earth'); },
};

/** 自动研究各档的名字（与公司页签监督面板的档位同名）。 */
const AUTONOMY_NAMES: readonly string[] = trList(['不委托', '建议后执行', '常规自主', '完全自主'], ['Not delegated', 'Act after advising', 'Routine autonomy', 'Full autonomy']);
/** 天数写成“约 N 天”的上限；再长改写成月、年。 */
const DAYS_TEXT_MAX = 730;

function personYears(x: number): string {
  return tr(`${formatNumber(x)} 人年`, `${formatNumber(x)} person-years`);
}

/** 按现在的速度要几天：“约 N 天”；不到一天、太长（改写月年）、做不完、速度为 0 各有说法。 */
function daysText(d: number | null): string {
  if (d === null) return tr('研究速度是 0，不会前进', 'research speed is 0, so no progress');
  if (d < 1) return tr('不到 1 天', 'less than 1 day');
  if (d <= DAYS_TEXT_MAX) return tr(`约 ${Math.round(d)} 天`, `about ${Math.round(d)} days`);
  const y = d / DAYS_PER_YEAR;
  return y > ETA_DATE_MAX_YEARS ? tr(`约 ${formatDuration(y)}，按现在的速度等于做不完`, `about ${formatDuration(y)}, which at this speed means never`) : tr(`约 ${formatDuration(y)}`, `about ${formatDuration(y)}`);
}

/** 一个数的量级话：小于 1,000 照写，再大写成“10 的 k 次方”（k 取最近的整数）。 */
function magnitudeText(x: number): string {
  if (!(x >= 1000)) return formatNumber(x);
  return tr(`10 的 ${Math.round(Math.log10(x))} 次方`, `10^${Math.round(Math.log10(x))}`);
}

/** 量级话接量词：数字和量词之间空一格（“500 名”），“10 的 k 次方”后面直接接（“10 的 8 次方名”）。 */
function magnitudeWith(x: number, unit: string): string {
  const m = magnitudeText(x);
  if (getLang() === 'en') return m;
  return /\d$/.test(m) ? `${m} ${unit}` : `${m}${unit}`;
}

/** 可重复节点的量按单位写（芯片能效与建造页同写法：每瓦每秒的算力）。 */
function repeatValueText(unit: string, x: number): string {
  if (unit === 'FLOP/J') return `${formatFlops(x)}/W`;
  if (unit === '美元/台') return tr(`${formatUsd(x)}/台`, `${formatUsd(x)} each`);
  if (unit === '天') return tr(`${formatNumber(x)} 天`, `${formatNumber(x)} days`);
  return `${formatNumber(x)} ${unit}`;
}

/** 做完这些工作量要多久：两个速度给出的区间（速度为 0 时说明排着也不前进）。 */
function etaText(work: number, v: ResearchTabView): string {
  if (!(work > 0)) return tr('马上完成', 'finishing right away');
  const fast = Math.max(v.speedPerYear, v.speedAtTargetPerYear);
  const slow = Math.min(v.speedPerYear, v.speedAtTargetPerYear);
  if (!(fast > 0)) return tr('研究速度是 0，排着也不会前进', 'research speed is 0, so queueing it does nothing');
  const lo = work / fast, hi = slow > 0 ? work / slow : Infinity;
  if (lo > ETA_DATE_MAX_YEARS) return tr(`约 ${formatDuration(lo)}，按现在的速度等于做不完`, `about ${formatDuration(lo)}, which at this speed means never`);
  const dayLo = v.day + lo * DAYS_PER_YEAR;
  if (!Number.isFinite(hi) || hi > ETA_DATE_MAX_YEARS) return tr(`最快约 ${formatDuration(lo)}（${formatMonth(dayLo)}），支出跟不上就要久得多`, `about ${formatDuration(lo)} at best (${formatMonth(dayLo)}), much longer if spending falls short`);
  if (hi <= lo * ETA_SAME_RATIO) return tr(`约 ${formatDuration(lo)}（${formatMonth(dayLo)}）`, `about ${formatDuration(lo)} (${formatMonth(dayLo)})`);
  return tr(`约 ${formatDuration(lo)} – ${formatDuration(hi)}（${formatMonthRange(dayLo, v.day + hi * DAYS_PER_YEAR)}）`, `about ${formatDuration(lo)} to ${formatDuration(hi)} (${formatMonthRange(dayLo, v.day + hi * DAYS_PER_YEAR)})`);
}

// ---------------------------------------------------------------------------
// 顶部：研究进度（按时间写）
// ---------------------------------------------------------------------------

function ProgressCard({ v }: { v: ResearchTabView }) {
  return (
    <Card title={tr('研究进度', 'Research progress')} subtitle={tr('按现在的研究速度估：Grok 变强、支出变化、监管减速都会改变它。', 'Estimated at the current research speed. A stronger Grok, changes in spending and regulatory slowdowns all shift it.')} level={3}>
      <ValueList label={tr('研究进度', 'Research progress')}>
        <ValueRow label={tr('研究速度', 'Research speed')} text={tr(`${formatNumber(v.speedPerYear)} 有效人年/年`, `${formatNumber(v.speedPerYear)} effective person-years/yr`)}
          detail={v.speedAtTargetPerYear > v.speedPerYear * ETA_SAME_RATIO ? tr(`研究线拿满目标支出可到 ${formatNumber(v.speedAtTargetPerYear)}`, `Could reach ${formatNumber(v.speedAtTargetPerYear)} if the research line got its full target`) : tr('一个有效人年 = 一名人类研究员干一年的研究量', 'One effective person-year = the research one human researcher does in a year')} />
        <ValueRow label={tr('下一级', 'Next level')} text={v.nextLevel !== null ? daysText(v.nextLevel.days) : tr('没有能做的', 'Nothing available')}
          detail={v.nextLevel !== null ? tr(`「${v.nextLevel.label}」：可重复节点里最近的一级，单独做`, `“${v.nextLevel.label}”: the nearest level among the repeatable nodes, done on its own`) : tr('可重复节点还没开放，见下面的「向物理极限」', 'Repeatable nodes are not open yet; see “Toward the physical limits” below')} />
        <ValueRow label={tr('树上还剩', 'Left in the tree')} text={v.treeLeftNodes > 0 ? tr(`${v.treeLeftNodes} 个节点 · ${daysText(v.treeLeftDays)}`, `${v.treeLeftNodes} nodes · ${daysText(v.treeLeftDays)}`) : tr('这个阶段的做完了', 'This phase is complete')}
          detail={v.treeLeftNodes > 0 ? tr(`${phaseName(v.phase)}能研究的普通节点，按现在的速度连着做`, `Ordinary nodes available in ${phaseName(v.phase)}, done back to back at the current speed`) : tr('剩下的研究量给可重复节点，或者预研下一阶段', 'Remaining research goes to repeatable nodes, or to early research for the next phase')} />
      </ValueList>
      <Disclosure summary={tr('详细', 'Details')}>
        <p class="fineprint">{tr(<>研究速度相当于约 {magnitudeWith(v.speedPerYear, '名')}人类研究员全年工作{v.perResearcherMultiple !== null
            ? tr(`：研发人力 ${personYears(v.laborPersonYearsPerYear)}/年，每人折合约 ${magnitudeWith(v.perResearcherMultiple, '名')}（Grok 的研发放大倍数、实验算力和人多了的边际递减合在一起）。`, `: ${personYears(v.laborPersonYearsPerYear)}/yr of research labor, each person counting for about ${magnitudeWith(v.perResearcherMultiple, '名')} (Grok’s research multiplier, experiment compute and diminishing returns to headcount combined).`)
            : tr('。', '.')}</>, <>Research runs at the pace of about {magnitudeWith(v.speedPerYear, '名')} human researchers working full time{v.perResearcherMultiple !== null
            ? tr(`：研发人力 ${personYears(v.laborPersonYearsPerYear)}/年，每人折合约 ${magnitudeWith(v.perResearcherMultiple, '名')}（Grok 的研发放大倍数、实验算力和人多了的边际递减合在一起）。`, `: ${personYears(v.laborPersonYearsPerYear)}/yr of research labor, each person counting for about ${magnitudeWith(v.perResearcherMultiple, '名')} (Grok’s research multiplier, experiment compute and diminishing returns to headcount combined).`)
            : tr('。', '.')}</>)}
        </p>
      </Disclosure>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 向物理极限：可重复节点（M4 修复 G8）
// ---------------------------------------------------------------------------

function RepeatableItem({ v, r }: { v: ResearchTabView; r: RepeatableRowView }) {
  const canAdd = r.queueIndex === null && r.reason === null && v.queueIds.length < v.queueMax;
  return (
    <li class={`tech tech--${r.reason === null ? 'researchable' : 'blocked'}`}>
      <div class="tech__head">
        <span class="tech__name">{r.label}</span>
        <span class="tech__chips">
          {r.queueIndex !== null && <Chip tone="cog">{tr(<>队列第 {r.queueIndex + 1} 位</>, <>No. {r.queueIndex + 1} in the queue</>)}</Chip>}
          <Chip tone={r.level > 0 ? 'accent' : 'neutral'}>{r.level > 0 ? tr(`第 ${r.level} 级`, `Level ${r.level}`) : tr('没开始', 'Not started')}</Chip>
        </span>
      </div>
      <p class="tech__meta">{tr(<>{r.quantity}：{repeatValueText(r.unit, r.current)} → 极限 {repeatValueText(r.unit, r.limit)}</>, <>{r.quantity}: {repeatValueText(r.unit, r.current)} → limit {repeatValueText(r.unit, r.limit)}</>)}</p>
      <ProgressBar label={tr(`${r.label} 已走完的差距`, `Gap closed on ${r.label}`)} value={r.atLimit ? 1 : r.gapClosedShare}
        valueText={r.atLimit ? tr('已到极限', 'At the limit') : tr(`已走完差距的 ${formatPct(r.gapClosedShare)}`, `${formatPct(r.gapClosedShare)} of the gap closed`)} tone="cog" />
      {r.atLimit
        ? <p class="tech__why">{tr('别的进步已经到了或越过这个极限，这个节点现在不起作用。', 'Other progress has already reached or passed this limit, so this node has no effect now.')}</p>
        : <p class="tech__meta">{tr(<>下一级：{repeatValueText(r.unit, r.current)} → {repeatValueText(r.unit, r.next)}，{r.days === null ? tr('研究速度是 0，不会前进', 'research speed is 0, so no progress') : tr(`单独做${daysText(r.days)}`, `on its own ${daysText(r.days)}`)}</>, <>Next level: {repeatValueText(r.unit, r.current)} → {repeatValueText(r.unit, r.next)}, {r.days === null ? tr('研究速度是 0，不会前进', 'research speed is 0, so no progress') : tr(`单独做${daysText(r.days)}`, `on its own ${daysText(r.days)}`)}</>)}</p>}
      <p class="fineprint">{tr(<>极限的出处：{r.limitSource}。每级把剩下的差距缩小 {formatPct(r.gapClose)}，下一级的工作量翻倍。</>, <>Source of the limit: {r.limitSource}. Each level closes {formatPct(r.gapClose)} of the remaining gap, and the next level takes twice the work.</>)}</p>
      {r.reason !== null && <p class="tech__why">{r.reason}</p>}
      {canAdd && (
        <ActionButton label={tr('加入队列', 'Add to queue')} variant="secondary" size="sm" ariaLabel={tr(`把${r.label}加入研究队列`, `Add ${r.label} to the research queue`)}
          action={{ type: 'setResearchQueue', queue: [...v.queueIds, r.id] }} />
      )}
    </li>
  );
}

function RepeatablesCard({ v }: { v: ResearchTabView }) {
  return (
    <Card title={tr('向物理极限', 'Toward the physical limits')} subtitle={tr('可重复节点：每做一级，离物理极限的剩余差距缩小一截，下一级的工作量翻倍——一直有事做，但到不了底。没有等级上限，排在队列里会一级一级做下去。', 'Repeatable nodes: each level closes part of the remaining gap to a physical limit, and the next level takes twice the work. There is always something to do, but never a finish. Levels have no cap, and a queued node continues level after level.')} level={3}>
      <ul class="tech-list">
        {v.repeatables.map((r) => <RepeatableItem key={r.id} v={v} r={r} />)}
      </ul>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 自动研究各档（M4 修复 G8：写成每级几天）
// ---------------------------------------------------------------------------

function TierRow({ t, pastAr }: { t: AutoResearchTierView; pastAr: boolean }) {
  return (
    <ValueRow label={AUTONOMY_NAMES[t.autonomy] ?? tr(`${t.autonomy} 档`, `Level ${t.autonomy}`)} text={t.daysPerLevel !== null ? tr(`每级${daysText(t.daysPerLevel)}`, `${daysText(t.daysPerLevel)} per level`) : tr('没有能做的级', 'No level available')}
      detail={tr(`${t.current ? tr('现在这一档；', 'Current level. ') : ''}研究速度 ${formatNumber(t.speedPerYear)} 有效人年/年${pastAr && t.autonomy > 0 ? tr(`，是不委托的 ${formatBig(t.boost, 2)} 倍`, `, ${formatBig(t.boost, 2)}× the speed without delegation`) : ''}`, `${t.current ? tr('现在这一档；', 'Current level. ') : ''}Research speed ${formatNumber(t.speedPerYear)} effective person-years/yr${pastAr && t.autonomy > 0 ? tr(`，是不委托的 ${formatBig(t.boost, 2)} 倍`, `, ${formatBig(t.boost, 2)}× the speed without delegation`) : ''}`)}
      tone={t.current ? 'good' : 'default'} />
  );
}

function AutoResearchTiersCard({ v }: { v: ResearchTabView }) {
  if (v.autoResearchTiers.length === 0) return null;
  return (
    <Card title={tr('自动研究各档', 'Automated research levels')} subtitle={tr('委托“自动研究”到哪一档，可重复节点每级要几天（按现在的研究速度和下一级最近的那个节点估）。委托在公司页签的「调度员与监督」里调；档位越高占的监督格越多。', 'How long each level of a repeatable node takes depending on how far “Automated research” is delegated (at the current research speed, for the node with the nearest next level). Set delegation under “Dispatcher and oversight” in the Company tab; higher levels take more oversight slots.')} level={3}>
      <ValueList label={tr('自动研究各档', 'Automated research levels')}>
        {v.autoResearchTiers.map((t) => <TierRow key={t.autonomy} t={t} pastAr={v.pastResearchAutomation} />)}
      </ValueList>
      {!v.pastResearchAutomation && <p class="fineprint">{tr('还没越过研发自动化：委托不提速，各档一样。', 'Not past automated R&D yet: delegation adds no speed and all levels are the same.')}</p>}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 研究速度与支出
// ---------------------------------------------------------------------------

function SpendCard({ v }: { v: ResearchTabView }) {
  const s = gameStore.state;
  if (!s) return null;
  const max = Math.max(v.spendStartUsdPerYear * SPEND_SLIDER_START_MULT, v.spendTargetUsdPerYear * SPEND_SLIDER_TARGET_MULT, SPEND_SLIDER_STEP_USD);
  return (
    <Card title={tr('研究投入', 'Research inputs')} subtitle={tr('研究速度由研发人力（花钱买）、实验算力、Grok 的研发放大倍数和监管减速共同决定。', 'Research speed depends on research labor (bought with money), experiment compute, Grok’s research multiplier and any regulatory slowdown.')} level={3}>
      <ValueList label={tr('研究投入', 'Research inputs')}>
        <ValueRow label={tr('研发人力', 'Research labor')} text={tr(`${formatNumber(v.laborPersonYearsPerYear)} 人年/年`, `${formatNumber(v.laborPersonYearsPerYear)} person-years/yr`)} detail={tr('按实际花到的研究支出折算', 'Converted from actual research spending')} />
        <ValueRow label={tr('研究支出', 'Research spending')} text={tr(`${formatUsd(v.spendTargetUsdPerYear)}/年`, `${formatUsd(v.spendTargetUsdPerYear)}/yr`)}
          detail={tr(`实际花到 ${formatUsd(v.spendFundedUsdPerYear)}/年；开局 ${formatUsd(v.spendStartUsdPerYear)}/年`, `Actually spending ${formatUsd(v.spendFundedUsdPerYear)}/yr; ${formatUsd(v.spendStartUsdPerYear)}/yr at the start`)} tone={v.underfunded ? 'warn' : 'default'} />
        {v.regulatoryFactor < 1 && <ValueRow label={tr('监管减速', 'Regulatory slowdown')} text={`× ${formatNumber(v.regulatoryFactor)}`} tone="warn" detail={tr('临近研发自动化时的监管减速', 'A regulatory slowdown as automated R&D approaches')} />}
        {v.throttle < 1 && (v.autoResearchDelegated && v.pastResearchAutomation
          ? <ValueRow label={tr('自动研究限速', 'Automated research throttle')} text={formatPct(v.throttle)} tone="warn"
              detail={tr('委托出去的自动研究多拿的提速按它收回；到公司页签的「调度员与监督」调', 'It takes back the extra speed of delegated automated research; adjust it under “Dispatcher and oversight” in the Company tab')} />
          : <ValueRow label={tr('自动研究限速', 'Automated research throttle')} text={formatPct(v.throttle)}
              detail={v.autoResearchDelegated ? tr('还没越过研发自动化，现在不影响研究速度', 'Not past automated R&D yet, so research speed is unaffected') : tr('没委托自动研究，现在不影响研究速度', 'Automated research is not delegated, so research speed is unaffected')} />)}
      </ValueList>
      {v.underfunded && <Hint>{tr('研究线没拿满：资本计划给研究的额度或现金不够。到公司页签调投资线。', 'The research line is not getting its full amount: the capital plan’s share or cash is too small. Adjust the investment lines in the Company tab.')}</Hint>}
      <DraftSlider label={tr('研究支出目标', 'Research spending target')} value={v.spendTargetUsdPerYear} min={0} max={max} step={SPEND_SLIDER_STEP_USD}
        format={(x) => tr(`${formatUsd(x)}/年`, `${formatUsd(x)}/yr`)}
        toAction={(x) => ({ type: 'setResearchSpend', usdPerYear: x })}
        preview={(x) => {
          const pv = previewResearchSpend(s, x);
          return (
            <p class="fineprint">
              {tr(<>{personYears(pv.laborPersonYearsPerYear)}/年 → 研究速度 {formatNumber(pv.speedPerYear)} 有效人年/年{pv.speedRatio !== null && Math.abs(pv.speedRatio - 1) > 0.01 ? tr(`（现在的 ${formatNumber(pv.speedRatio)} 倍）`, ` (${formatNumber(pv.speedRatio)}× the current speed)`) : ''}。多花的钱买不来成比例的速度：人力对研究的贡献是幂次的。</>, <>{personYears(pv.laborPersonYearsPerYear)}/yr → research speed {formatNumber(pv.speedPerYear)} effective person-years/yr{pv.speedRatio !== null && Math.abs(pv.speedRatio - 1) > 0.01 ? tr(`（现在的 ${formatNumber(pv.speedRatio)} 倍）`, ` (${formatNumber(pv.speedRatio)}× the current speed)`) : ''}. Extra money does not buy proportional speed: labor contributes as a power law.</>)}</p>
          );
        }} />
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 研究队列
// ---------------------------------------------------------------------------

function QueueRow({ v, it, i, locked }: { v: ResearchTabView; it: ResearchQueueItemView; i: number; locked: boolean }) {
  const act = useAction();
  const move = (to: number) => {
    const q = v.queueIds.slice();
    const [x] = q.splice(i, 1);
    q.splice(to, 0, x);
    act.run({ type: 'setResearchQueue', queue: q });
  };
  const drop = () => act.run({ type: 'setResearchQueue', queue: v.queueIds.filter((id) => id !== it.id) });
  const pct = it.workPersonYears > 0 ? it.progressPersonYears / it.workPersonYears : 0;
  return (
    <li class={`rq${it.active ? ' is-active' : ''}`}>
      <div class="rq__head">
        <span class="rq__pos num" aria-hidden="true">{i + 1}</span>
        <span class="rq__name">{it.label}<span class="rq__branch">{it.branchLabel}</span></span>
        {it.preResearch && <Chip tone="warn">{tr('预研', 'Early research')}</Chip>}
        {it.active && <Chip tone="cog">{tr('正在做', 'In progress')}</Chip>}
      </div>
      <ProgressBar value={pct} label={tr(`${it.label} 进度`, `${it.label} progress`)} valueText={tr(`${personYears(it.progressPersonYears)} / ${personYears(it.workPersonYears)}`, `${formatNumber(it.progressPersonYears)} / ${personYears(it.workPersonYears)}`)} tone={it.active ? 'cog' : 'accent'} />
      {it.preResearch && <p class="fineprint">{tr('预研：做完先存着，到所属阶段才生效。', 'Early research: finished now, it takes effect when its phase begins.')}</p>}
      <p class="rq__eta">
        {it.blockedReason !== null
          ? tr(`排不上：${it.blockedReason}`, `Cannot run: ${it.blockedReason}`)
          : it.workAheadPersonYears !== null && it.workAheadPersonYears > 0
            ? tr(`等前面做完，连排队预计用时：${etaText(it.workAheadPersonYears + it.remainingPersonYears, v)}`, `Waiting for earlier items; expected time including the queue: ${etaText(it.workAheadPersonYears + it.remainingPersonYears, v)}`)
            : tr(`预计用时：${etaText(it.remainingPersonYears, v)}`, `Expected time: ${etaText(it.remainingPersonYears, v)}`)}
      </p>
      <div class="rq__btns">
        <button type="button" class="btn btn--secondary btn--sm" disabled={locked || i === 0} onClick={() => move(i - 1)} aria-label={tr(`把${it.label}往前移`, `Move ${it.label} up`)}>{tr('上移', 'Up')}</button>
        <button type="button" class="btn btn--secondary btn--sm" disabled={locked || i === v.queueIds.length - 1} onClick={() => move(i + 1)} aria-label={tr(`把${it.label}往后移`, `Move ${it.label} down`)}>{tr('下移', 'Down')}</button>
        <button type="button" class="btn btn--secondary btn--sm" disabled={locked} onClick={drop} aria-label={tr(`把${it.label}移出队列`, `Remove ${it.label} from the queue`)}>{tr('移出', 'Remove')}</button>
      </div>
      {act.error && <ActionError message={act.error} />}
    </li>
  );
}

/** 当前阶段的树做完、队列又空着时，研究支出只剩 Grok 自己的研究在用（research.ts）：照实说取舍，不替玩家下结论。 */
const treeDoneSpend = (): string => tr('队列空着的话，研究支出只养着 Grok 自己的研究：调低能省下现金，Grok 追前沿会慢一些。', 'With an empty queue, research spending only supports Grok’s own research. Lowering it saves cash, but Grok chases the frontier more slowly.');

function QueueCard({ v }: { v: ResearchTabView }) {
  const locked = v.autoResearchDelegated;
  return (
    <Card title={tr('研究队列', 'Research queue')} subtitle={tr(`每天的研究量只给队列里第一个能做的节点，做完再给下一个。最多 ${v.queueMax} 项。`, `Each day’s research goes to the first item in the queue that can run, then to the next. At most ${v.queueMax} items.`)} level={3}
      actions={<Chip tone={v.queue.length > 0 || v.phaseTreeDone ? 'neutral' : 'warn'}>{v.queue.length} / {v.queueMax}</Chip>}>
      {locked && <Hint tone="info">{tr('“自动研究”已委托给 Grok：队列由它排，手动改会被它改回去。要自己排就到监督面板把自动研究收回来。', '“Automated research” is delegated to Grok, which orders the queue and will undo manual changes. To order it yourself, take automated research back in the oversight panel.')}</Hint>}
      {v.queue.length === 0 ? (
        <p class="fineprint">{v.phaseTreeDone
          ? tr(`这个阶段的树做完了：可以排「向物理极限」里的可重复节点，或者预研下一阶段（进度照常累积，到那个阶段一起生效）。${treeDoneSpend()}`, `The tree for this phase is complete. Queue repeatable nodes from “Toward the physical limits”, or research the next phase early (progress accumulates and takes effect when that phase begins). ${treeDoneSpend()}`)
          : tr('队列是空的：研究量没处可去。到下面的科技树里挑节点加进来。', 'The queue is empty, so research has nowhere to go. Pick nodes from the technology tree below.')}</p>
      ) : (
        <ul class="rq-list">
          {v.queue.map((it, i) => <QueueRow key={it.id} v={v} it={it} i={i} locked={locked} />)}
        </ul>
      )}
      {v.queueIdle && v.queue.length > 0 && <Hint>{v.phaseTreeDone
        ? tr(`这个阶段的树做完了；队列里的节点现在都开不了工（前置没完成，或者不止晚一个阶段），研究量先空转着。可以排「向物理极限」里的可重复节点。${treeDoneSpend()}`, `The tree for this phase is complete, and nothing in the queue can run now (missing prerequisites, or more than one phase ahead), so research is idle. Queue repeatable nodes from “Toward the physical limits”. ${treeDoneSpend()}`)
        : tr('队列里现在没有能做的节点（阶段不够或前置没完成）：研究量空转。把能做的节点排上来。', 'Nothing in the queue can run now (phase too early or missing prerequisites), so research is idle. Queue something that can.')}</Hint>}
      <p class="fineprint">{tr('预计用时按现在的研究速度估：Grok 变强会更快，支出、限速或监管变化也会改变它。', 'Expected times use the current research speed. A stronger Grok makes it faster; spending, throttle or regulation can also change it.')}</p>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 科技树
// ---------------------------------------------------------------------------

function TechNodeItem({ v, n }: { v: ResearchTabView; n: TechNodeView }) {
  const done = n.status === 'done';
  // 可重复节点：进度条分母是下一级的工作量（nextLevelWorkPersonYears），不是第一级的（G8：没有等级上限的也算）
  const repeat = n.repeatable;
  const work = n.nextLevelWorkPersonYears ?? n.workPersonYears;
  return (
    <li class={`tech tech--${n.status}`}>
      <div class="tech__head">
        <span class="tech__name">{n.label}<Tag tier={n.evidence} /></span>
        <span class="tech__chips">
          {n.preResearched && <Chip tone="accent">{tr('预研完成', 'Early research done')}</Chip>}
          {n.preResearchable && !n.preResearched && <Chip tone="warn">{tr('可预研', 'Early research possible')}</Chip>}
          <Chip tone={STATUS_TONES[n.status]}>{STATUS_LABELS[n.status]}</Chip>
        </span>
      </div>
      <p class="tech__detail">{n.detail}</p>
      {repeat && (
        <ProgressBar label={tr(`${n.label} 当前这一级`, `${n.label}, current level`)} value={work > 0 ? n.progressPersonYears / work : 0}
          valueText={n.nextLevelWorkPersonYears === null ? tr(`已到最高 ${n.maxLevel ?? n.level} 级`, `At the top level, ${n.maxLevel ?? n.level}`) : tr(`第 ${n.level + 1} 级：${personYears(Math.min(n.progressPersonYears, work))} / ${personYears(work)}`, `Level ${n.level + 1}: ${formatNumber(Math.min(n.progressPersonYears, work))} / ${personYears(work)}`)} tone="cog" />
      )}
      {repeat && <p class="tech__meta">{tr(<>已做 {n.level} 级{n.maxLevel !== null ? tr(` / 最多 ${n.maxLevel} 级`, ` / at most ${n.maxLevel}`) : ''}</>, <>{tr('', `${n.level} levels`)} done{n.maxLevel !== null ? tr(` / 最多 ${n.maxLevel} 级`, ` / at most ${n.maxLevel}`) : ''}</>)}</p>}
      {done && !repeat ? (
        <p class="tech__meta">{n.doneDay !== null ? tr(`${formatGameDate(n.doneDay)} 完成`, `Finished ${formatGameDate(n.doneDay)}`) : tr('已完成', 'Done')}</p>
      ) : work > 0 && (n.nextLevelWorkPersonYears !== null || !repeat) ? (
        <p class="tech__meta">
          {tr(<>{repeat ? tr('下一级', 'Next level') : ''}工作量 {personYears(work)}{n.progressPersonYears > 0 ? tr(`（已做 ${personYears(n.progressPersonYears)}）`, ` (${personYears(n.progressPersonYears)} done)`) : ''}{n.status !== 'locked' && tr(` · 单独做：${etaText(Math.max(0, work - n.progressPersonYears), v)}`, ` · on its own: ${etaText(Math.max(0, work - n.progressPersonYears), v)}`)}</>, <>{repeat ? tr('下一级', 'Next level') : ''}Work {personYears(work)}{n.progressPersonYears > 0 ? tr(`（已做 ${personYears(n.progressPersonYears)}）`, ` (${personYears(n.progressPersonYears)} done)`) : ''}{n.status !== 'locked' && tr(` · 单独做：${etaText(Math.max(0, work - n.progressPersonYears), v)}`, ` · on its own: ${etaText(Math.max(0, work - n.progressPersonYears), v)}`)}</>)}
        </p>
      ) : null}
      {!done && n.reason !== null && <p class="tech__why">{n.reason}</p>}
      {n.prereqs.length > 0 && (
        <p class="tech__pre">{tr(<>前置：{n.prereqs.map((p) => `${p.label}${p.done ? tr('（已完成）', ' (done)') : tr('（未完成）', ' (not done)')}`).join(tr('、', ', '))}</>, <>Requires: {n.prereqs.map((p) => `${p.label}${p.done ? tr('（已完成）', ' (done)') : tr('（未完成）', ' (not done)')}`).join(tr('、', ', '))}</>)}</p>
      )}
      {n.unlocks.length > 0 && <p class="tech__unlock">{tr(<>解锁：{n.unlocks.map((f) => FLAG_LABELS[f]).join(tr('；', '; '))}</>, <>Unlocks: {n.unlocks.map((f) => FLAG_LABELS[f]).join(tr('；', '; '))}</>)}</p>}
      {n.queueIndex !== null ? (
        <p class="tech__meta">{tr(<>已在队列第 {n.queueIndex + 1} 位</>, <>No. {n.queueIndex + 1} in the queue</>)}</p>
      ) : n.queueAdds.length > 0 ? (
        <ActionButton label={n.queueAdds.length > 1 ? tr(`加入队列（连同 ${n.queueAdds.length - 1} 个前置）`, `Add to queue (with ${n.queueAdds.length - 1} prerequisites)`) : tr('加入队列', 'Add to queue')} variant="secondary" size="sm"
          ariaLabel={tr(`把${n.label}加入研究队列`, `Add ${n.label} to the research queue`)}
          action={{ type: 'setResearchQueue', queue: [...v.queueIds, ...n.queueAdds] }} />
      ) : n.queueBlocked !== null && !done ? (
        <p class="tech__meta">{n.queueBlocked}</p>
      ) : null}
    </li>
  );
}

function TreeCard({ v }: { v: ResearchTabView }) {
  const done = v.branches.reduce((a, b) => a + b.done, 0);
  const total = v.branches.reduce((a, b) => a + b.total, 0);
  return (
    <Card title={tr('科技树', 'Technology tree')} subtitle={tr('九个分支。字母是证据等级：效果数值有多可靠。标“锁定”的节点现在还不能研究；其余的要到所属阶段才能研究（最多预研下一个阶段）。', 'Nine branches. The letter is the evidence tier: how reliable the effect size is. “Locked” nodes cannot be researched yet; the others open in their own phase (early research reaches at most one phase ahead).')} level={3}
      actions={<Chip tone="neutral">{done} / {total}</Chip>}>
      {v.branches.map((b) => (
        <Disclosure key={b.branch} summary={`${b.label}　${b.done} / ${b.total}${b.researchable > 0 ? tr(` · 可研究 ${b.researchable}`, ` · ${b.researchable} available`) : ''}`}>
          <ul class="tech-list">
            {b.nodes.map((n) => <TechNodeItem key={n.id} v={v} n={n} />)}
          </ul>
        </Disclosure>
      ))}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Grok 相对前沿
// ---------------------------------------------------------------------------

function GrokCard({ g, day }: { g: GrokPositionView; day: number }) {
  return (
    <Card title={tr('Grok 相对前沿', 'Grok vs the frontier')} subtitle={tr('差距按有效算力的量级算（训练算力 × 软件效率）。前沿是季度市场数据（围绕趋势波动，每季度更新），折成月数按这一季前沿的推进速度换。', 'The gap is counted in orders of magnitude of effective compute (training compute × software efficiency). The frontier comes from quarterly market data (it fluctuates around a trend and updates each quarter) and is converted to months at this quarter’s frontier pace.')} level={3}>
      <ValueList label={tr('前沿位置', 'Position relative to the frontier')}>
        <ValueRow label={tr('在训版本', 'Version in training')} text={formatGrokGap(g.gapOOM, g.gapMonths)}
          detail={tr(`差距拆开：训练算力 ${formatSigned(g.computeGapOOM)} 个量级 · 软件效率 ${formatSigned(g.softwareGapOOM)} 个量级`, `The gap: training compute ${formatSigned(g.computeGapOOM)} · software efficiency ${formatSigned(g.softwareGapOOM)} orders of magnitude`)}
          tone={g.isFrontier ? 'good' : g.gapOOM < 0 ? 'warn' : 'default'} />
        <ValueRow label={tr('已发布版本', 'Released version')} text={g.releasedBehindOOM > 0 ? tr(`落后前沿 ${formatNumber(g.releasedBehindOOM)} 个量级`, `${formatNumber(g.releasedBehindOOM)} orders of magnitude behind the frontier`) : tr('就是前沿', 'At the frontier')}
          detail={tr(`服务价格是前沿价的 ${formatPct(g.servePriceFactor)}；上次发布 ${formatGameDate(g.lastReleaseDay)}`, `Service price is ${formatPct(g.servePriceFactor)} of the frontier price; last release ${formatGameDate(g.lastReleaseDay)}`)} />
        <ValueRow label={tr('下次发布', 'Next release')} text={g.releaseDueDay !== null ? formatGameDate(g.releaseDueDay) : tr('没有安排', 'Nothing scheduled')}
          detail={g.releaseDueDay !== null ? tr(`还有 ${formatDuration(Math.max(0, g.releaseDueDay - day) / DAYS_PER_YEAR)}`, `${formatDuration(Math.max(0, g.releaseDueDay - day) / DAYS_PER_YEAR)} left`) : tr('在公司页签安排训练与发布', 'Schedule training and releases in the Company tab')} />
        <ValueRow label={tr('训练算力', 'Training compute')} text={tr(`开局的 ${formatNumber(g.trainComputeMultiple)} 倍`, `${formatNumber(g.trainComputeMultiple)}× the start`)} detail={g.isFrontier ? tr('你在前沿：扩散追赶不再帮你', 'You are at the frontier: diffusion no longer helps you catch up') : tr('落后时有扩散追赶：别人的进展会帮你一点', 'When behind, diffusion helps you catch up: other people’s progress rubs off a little')} />
        {g.overtakeDay !== null && <ValueRow label={tr('追上前沿', 'Catching the frontier')} text={formatGameDate(g.overtakeDay)} tone="good" />}
      </ValueList>
      <p class="fineprint">{tr('前沿是世界层推出来的情景，不是预测。', 'The frontier is a scenario produced by the world layer, not a forecast.')}</p>
    </Card>
  );
}

export function ResearchTab() {
  const v = useGame(selectResearchTab);
  if (!v) return null;
  return (
    <div class="tab-body">
      <ProgressCard v={v} />
      <SpendCard v={v} />
      <QueueCard v={v} />
      <RepeatablesCard v={v} />
      <AutoResearchTiersCard v={v} />
      <TreeCard v={v} />
      <GrokCard g={v.grok} day={v.day} />
    </div>
  );
}
