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
  previewResearchSpend, selectResearchTab,
  type AutoResearchTierView, type GrokPositionView, type RepeatableRowView, type ResearchQueueItemView, type ResearchTabView, type TechNodeStatus,
  type TechNodeView,
} from '../../sim/selectors';
import { phaseName } from '../../sim/phases';
import { formatGameDate } from '../../sim/calendar';
import { formatBig, formatFlops, formatNumber, formatDuration, formatPct, formatSigned, formatUsd } from '../format';
import { ActionButton, ActionError, useAction } from './ActionButton';
import { DraftSlider, Hint } from './controls';
import { gameStore, useGame } from './session';
import { formatGrokGap, formatMonth, formatMonthRange } from './units';
import { ValueList, ValueRow } from './ValueRow';

/** 支出滑杆的上限：开局水平的这么多倍，或现在目标的这么多倍，取大的那个；步长 1 亿美元/年。 */
const SPEND_SLIDER_START_MULT = 10;
const SPEND_SLIDER_TARGET_MULT = 2;
const SPEND_SLIDER_STEP_USD = 1e8;
/** 两个速度差不到这个倍数时，用时只写一个数（不写区间）。 */
const ETA_SAME_RATIO = 1.02;
/** 预计用时超过这么多年就不写完工日期了（速度极低时日期没意义）。 */
const ETA_DATE_MAX_YEARS = 50;

const STATUS_LABELS: Readonly<Record<TechNodeStatus, string>> = {
  done: '已完成', researchable: '可研究', blocked: '暂不能研究', locked: '锁定', project: '项目承载', // blocked 可能是阶段不够或前置没完成，原因另起一行
};
const STATUS_TONES: Readonly<Record<TechNodeStatus, 'neutral' | 'accent' | 'warn' | 'cog' | 'phys'>> = {
  done: 'accent', researchable: 'cog', blocked: 'warn', locked: 'neutral', project: 'phys',
};
/** 解锁标志的中文说明（与 data/tech.ts 的 TECH_FLAGS 注释一致）。 */
const FLAG_LABELS: Readonly<Record<TechFlag, string>> = {
  dispatcher: '可以把业务域委托给 Grok（调度员）',
  autoResearch: '可以委托“自动研究”这个业务域',
  neuralinkL2: 'Neuralink 2 级：监督容量 +2 格、信号读数噪声减半',
  neuralinkL3: 'Neuralink 3 级：监督容量 ×10',
  physUnstructuredMarket: '可以把 Optimus 卖进非结构化体力市场（阶段二起生效）',
  padCapMultiDaily: '发射台年上限的“一天多次”档（还要环评扩容项目）',
  spaceGradeChips: 'Terafab 可以产空间级（耐辐射）芯片',
  neuralinkL4: 'Neuralink 4 级：监督容量与对齐跟进再升一档，监督卡变成实时数据流；是“人机共生”结局的前提之一',
  // M5（H5a 定稿）：阶段四至六的解锁
  beltSeeds: '可以向小行星带发射自复制种子（深空页签的“小行星带”）',
  powerBeaming: '可以把内侧（SPS）的电送去小行星带，让舰队不缺电',
  mercuryMining: '可以向水星发种子、开采水星，建戴森群（深空页签的“水星与戴森群”）',
  microFab: '小行星带可以建微型 Terafab 网络：就地造芯片，不再进口地球配套',
};

/** 自动研究各档的名字（与公司页签监督面板的档位同名）。 */
const AUTONOMY_NAMES: readonly string[] = ['不委托', '建议后执行', '常规自主', '完全自主'];
/** 天数写成“约 N 天”的上限；再长改写成月、年。 */
const DAYS_TEXT_MAX = 730;

function personYears(x: number): string {
  return `${formatNumber(x)} 人年`;
}

/** 按现在的速度要几天：“约 N 天”；不到一天、太长（改写月年）、做不完、速度为 0 各有说法。 */
function daysText(d: number | null): string {
  if (d === null) return '研究速度是 0，不会前进';
  if (d < 1) return '不到 1 天';
  if (d <= DAYS_TEXT_MAX) return `约 ${Math.round(d)} 天`;
  const y = d / DAYS_PER_YEAR;
  return y > ETA_DATE_MAX_YEARS ? `约 ${formatDuration(y)}，按现在的速度等于做不完` : `约 ${formatDuration(y)}`;
}

/** 一个数的量级话：小于 1,000 照写，再大写成“10 的 k 次方”（k 取最近的整数）。 */
function magnitudeText(x: number): string {
  if (!(x >= 1000)) return formatNumber(x);
  return `10 的 ${Math.round(Math.log10(x))} 次方`;
}

/** 量级话接量词：数字和量词之间空一格（“500 名”），“10 的 k 次方”后面直接接（“10 的 8 次方名”）。 */
function magnitudeWith(x: number, unit: string): string {
  const m = magnitudeText(x);
  return /\d$/.test(m) ? `${m} ${unit}` : `${m}${unit}`;
}

/** 可重复节点的量按单位写（芯片能效与建造页同写法：每瓦每秒的算力）。 */
function repeatValueText(unit: string, x: number): string {
  if (unit === 'FLOP/J') return `${formatFlops(x)}/W`;
  if (unit === '美元/台') return `${formatUsd(x)}/台`;
  if (unit === '天') return `${formatNumber(x)} 天`;
  return `${formatNumber(x)} ${unit}`;
}

/** 做完这些工作量要多久：两个速度给出的区间（速度为 0 时说明排着也不前进）。 */
function etaText(work: number, v: ResearchTabView): string {
  if (!(work > 0)) return '马上完成';
  const fast = Math.max(v.speedPerYear, v.speedAtTargetPerYear);
  const slow = Math.min(v.speedPerYear, v.speedAtTargetPerYear);
  if (!(fast > 0)) return '研究速度是 0，排着也不会前进';
  const lo = work / fast, hi = slow > 0 ? work / slow : Infinity;
  if (lo > ETA_DATE_MAX_YEARS) return `约 ${formatDuration(lo)}，按现在的速度等于做不完`;
  const dayLo = v.day + lo * DAYS_PER_YEAR;
  if (!Number.isFinite(hi) || hi > ETA_DATE_MAX_YEARS) return `最快约 ${formatDuration(lo)}（${formatMonth(dayLo)}），支出跟不上就要久得多`;
  if (hi <= lo * ETA_SAME_RATIO) return `约 ${formatDuration(lo)}（${formatMonth(dayLo)}）`;
  return `约 ${formatDuration(lo)} – ${formatDuration(hi)}（${formatMonthRange(dayLo, v.day + hi * DAYS_PER_YEAR)}）`;
}

// ---------------------------------------------------------------------------
// 顶部：研究进度（按时间写）
// ---------------------------------------------------------------------------

function ProgressCard({ v }: { v: ResearchTabView }) {
  return (
    <Card title="研究进度" subtitle="按现在的研究速度估：Grok 变强、支出变化、监管减速都会改变它。" level={3}>
      <ValueList label="研究进度">
        <ValueRow label="研究速度" text={`${formatNumber(v.speedPerYear)} 有效人年/年`}
          detail={v.speedAtTargetPerYear > v.speedPerYear * ETA_SAME_RATIO ? `研究线拿满目标支出可到 ${formatNumber(v.speedAtTargetPerYear)}` : '一个有效人年 = 一名人类研究员干一年的研究量'} />
        <ValueRow label="下一级" text={v.nextLevel !== null ? daysText(v.nextLevel.days) : '没有能做的'}
          detail={v.nextLevel !== null ? `「${v.nextLevel.label}」：可重复节点里最近的一级，单独做` : '可重复节点还没开放，见下面的「向物理极限」'} />
        <ValueRow label="树上还剩" text={v.treeLeftNodes > 0 ? `${v.treeLeftNodes} 个节点 · ${daysText(v.treeLeftDays)}` : '这个阶段的做完了'}
          detail={v.treeLeftNodes > 0 ? `${phaseName(v.phase)}能研究的普通节点，按现在的速度连着做` : '剩下的研究量给可重复节点，或者预研下一阶段'} />
      </ValueList>
      <Disclosure summary="详细">
        <p class="fineprint">
          研究速度相当于约 {magnitudeWith(v.speedPerYear, '名')}人类研究员全年工作
          {v.perResearcherMultiple !== null
            ? `：研发人力 ${personYears(v.laborPersonYearsPerYear)}/年，每人折合约 ${magnitudeWith(v.perResearcherMultiple, '名')}（Grok 的研发放大倍数、实验算力和人多了的边际递减合在一起）。`
            : '。'}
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
          {r.queueIndex !== null && <Chip tone="cog">队列第 {r.queueIndex + 1} 位</Chip>}
          <Chip tone={r.level > 0 ? 'accent' : 'neutral'}>{r.level > 0 ? `第 ${r.level} 级` : '没开始'}</Chip>
        </span>
      </div>
      <p class="tech__meta">{r.quantity}：{repeatValueText(r.unit, r.current)} → 极限 {repeatValueText(r.unit, r.limit)}</p>
      <ProgressBar label={`${r.label} 已走完的差距`} value={r.atLimit ? 1 : r.gapClosedShare}
        valueText={r.atLimit ? '已到极限' : `已走完差距的 ${formatPct(r.gapClosedShare)}`} tone="cog" />
      {r.atLimit
        ? <p class="tech__why">别的进步已经到了或越过这个极限，这个节点现在不起作用。</p>
        : <p class="tech__meta">下一级：{repeatValueText(r.unit, r.current)} → {repeatValueText(r.unit, r.next)}，{r.days === null ? '研究速度是 0，不会前进' : `单独做${daysText(r.days)}`}</p>}
      <p class="fineprint">极限的出处：{r.limitSource}。每级把剩下的差距缩小 {formatPct(r.gapClose)}，下一级的工作量翻倍。</p>
      {r.reason !== null && <p class="tech__why">{r.reason}</p>}
      {canAdd && (
        <ActionButton label="加入队列" variant="secondary" size="sm" ariaLabel={`把${r.label}加入研究队列`}
          action={{ type: 'setResearchQueue', queue: [...v.queueIds, r.id] }} />
      )}
    </li>
  );
}

function RepeatablesCard({ v }: { v: ResearchTabView }) {
  return (
    <Card title="向物理极限" subtitle="可重复节点：每做一级，离物理极限的剩余差距缩小一截，下一级的工作量翻倍——一直有事做，但到不了底。没有等级上限，排在队列里会一级一级做下去。" level={3}>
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
    <ValueRow label={AUTONOMY_NAMES[t.autonomy] ?? `${t.autonomy} 档`} text={t.daysPerLevel !== null ? `每级${daysText(t.daysPerLevel)}` : '没有能做的级'}
      detail={`${t.current ? '现在这一档；' : ''}研究速度 ${formatNumber(t.speedPerYear)} 有效人年/年${pastAr && t.autonomy > 0 ? `，是不委托的 ${formatBig(t.boost, 2)} 倍` : ''}`}
      tone={t.current ? 'good' : 'default'} />
  );
}

function AutoResearchTiersCard({ v }: { v: ResearchTabView }) {
  if (v.autoResearchTiers.length === 0) return null;
  return (
    <Card title="自动研究各档" subtitle="委托“自动研究”到哪一档，可重复节点每级要几天（按现在的研究速度和下一级最近的那个节点估）。委托在公司页签的「调度员与监督」里调；档位越高占的监督格越多。" level={3}>
      <ValueList label="自动研究各档">
        {v.autoResearchTiers.map((t) => <TierRow key={t.autonomy} t={t} pastAr={v.pastResearchAutomation} />)}
      </ValueList>
      {!v.pastResearchAutomation && <p class="fineprint">还没越过研发自动化：委托不提速，各档一样。</p>}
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
    <Card title="研究投入" subtitle="研究速度由研发人力（花钱买）、实验算力、Grok 的研发放大倍数和监管减速共同决定。" level={3}>
      <ValueList label="研究投入">
        <ValueRow label="研发人力" text={`${formatNumber(v.laborPersonYearsPerYear)} 人年/年`} detail="按实际花到的研究支出折算" />
        <ValueRow label="研究支出" text={`${formatUsd(v.spendTargetUsdPerYear)}/年`}
          detail={`实际花到 ${formatUsd(v.spendFundedUsdPerYear)}/年；开局 ${formatUsd(v.spendStartUsdPerYear)}/年`} tone={v.underfunded ? 'warn' : 'default'} />
        {v.regulatoryFactor < 1 && <ValueRow label="监管减速" text={`× ${formatNumber(v.regulatoryFactor)}`} tone="warn" detail="临近研发自动化时的监管减速" />}
        {v.throttle < 1 && (v.autoResearchDelegated && v.pastResearchAutomation
          ? <ValueRow label="自动研究限速" text={formatPct(v.throttle)} tone="warn"
              detail="委托出去的自动研究多拿的提速按它收回；到公司页签的「调度员与监督」调" />
          : <ValueRow label="自动研究限速" text={formatPct(v.throttle)}
              detail={v.autoResearchDelegated ? '还没越过研发自动化，现在不影响研究速度' : '没委托自动研究，现在不影响研究速度'} />)}
      </ValueList>
      {v.underfunded && <Hint>研究线没拿满：资本计划给研究的额度或现金不够。到公司页签调投资线。</Hint>}
      <DraftSlider label="研究支出目标" value={v.spendTargetUsdPerYear} min={0} max={max} step={SPEND_SLIDER_STEP_USD}
        format={(x) => `${formatUsd(x)}/年`}
        toAction={(x) => ({ type: 'setResearchSpend', usdPerYear: x })}
        preview={(x) => {
          const pv = previewResearchSpend(s, x);
          return (
            <p class="fineprint">
              {personYears(pv.laborPersonYearsPerYear)}/年 → 研究速度 {formatNumber(pv.speedPerYear)} 有效人年/年
              {pv.speedRatio !== null && Math.abs(pv.speedRatio - 1) > 0.01 ? `（现在的 ${formatNumber(pv.speedRatio)} 倍）` : ''}。
              多花的钱买不来成比例的速度：人力对研究的贡献是幂次的。
            </p>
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
        {it.preResearch && <Chip tone="warn">预研</Chip>}
        {it.active && <Chip tone="cog">正在做</Chip>}
      </div>
      <ProgressBar value={pct} label={`${it.label} 进度`} valueText={`${personYears(it.progressPersonYears)} / ${personYears(it.workPersonYears)}`} tone={it.active ? 'cog' : 'accent'} />
      {it.preResearch && <p class="fineprint">预研：做完先存着，到所属阶段才生效。</p>}
      <p class="rq__eta">
        {it.blockedReason !== null
          ? `排不上：${it.blockedReason}`
          : it.workAheadPersonYears !== null && it.workAheadPersonYears > 0
            ? `等前面做完，连排队预计用时：${etaText(it.workAheadPersonYears + it.remainingPersonYears, v)}`
            : `预计用时：${etaText(it.remainingPersonYears, v)}`}
      </p>
      <div class="rq__btns">
        <button type="button" class="btn btn--secondary btn--sm" disabled={locked || i === 0} onClick={() => move(i - 1)} aria-label={`把${it.label}往前移`}>上移</button>
        <button type="button" class="btn btn--secondary btn--sm" disabled={locked || i === v.queueIds.length - 1} onClick={() => move(i + 1)} aria-label={`把${it.label}往后移`}>下移</button>
        <button type="button" class="btn btn--secondary btn--sm" disabled={locked} onClick={drop} aria-label={`把${it.label}移出队列`}>移出</button>
      </div>
      {act.error && <ActionError message={act.error} />}
    </li>
  );
}

/** 当前阶段的树做完、队列又空着时，研究支出只剩 Grok 自己的研究在用（research.ts）：照实说取舍，不替玩家下结论。 */
const TREE_DONE_SPEND = '队列空着的话，研究支出只养着 Grok 自己的研究：调低能省下现金，Grok 追前沿会慢一些。';

function QueueCard({ v }: { v: ResearchTabView }) {
  const locked = v.autoResearchDelegated;
  return (
    <Card title="研究队列" subtitle={`每天的研究量只给队列里第一个能做的节点，做完再给下一个。最多 ${v.queueMax} 项。`} level={3}
      actions={<Chip tone={v.queue.length > 0 || v.phaseTreeDone ? 'neutral' : 'warn'}>{v.queue.length} / {v.queueMax}</Chip>}>
      {locked && <Hint tone="info">“自动研究”已委托给 Grok：队列由它排，手动改会被它改回去。要自己排就到监督面板把自动研究收回来。</Hint>}
      {v.queue.length === 0 ? (
        <p class="fineprint">{v.phaseTreeDone
          ? `这个阶段的树做完了：可以排「向物理极限」里的可重复节点，或者预研下一阶段（进度照常累积，到那个阶段一起生效）。${TREE_DONE_SPEND}`
          : '队列是空的：研究量没处可去。到下面的科技树里挑节点加进来。'}</p>
      ) : (
        <ul class="rq-list">
          {v.queue.map((it, i) => <QueueRow key={it.id} v={v} it={it} i={i} locked={locked} />)}
        </ul>
      )}
      {v.queueIdle && v.queue.length > 0 && <Hint>{v.phaseTreeDone
        ? `这个阶段的树做完了；队列里的节点现在都开不了工（前置没完成，或者不止晚一个阶段），研究量先空转着。可以排「向物理极限」里的可重复节点。${TREE_DONE_SPEND}`
        : '队列里现在没有能做的节点（阶段不够或前置没完成）：研究量空转。把能做的节点排上来。'}</Hint>}
      <p class="fineprint">预计用时按现在的研究速度估：Grok 变强会更快，支出、限速或监管变化也会改变它。</p>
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
          {n.preResearched && <Chip tone="accent">预研完成</Chip>}
          {n.preResearchable && !n.preResearched && <Chip tone="warn">可预研</Chip>}
          <Chip tone={STATUS_TONES[n.status]}>{STATUS_LABELS[n.status]}</Chip>
        </span>
      </div>
      <p class="tech__detail">{n.detail}</p>
      {repeat && (
        <ProgressBar label={`${n.label} 当前这一级`} value={work > 0 ? n.progressPersonYears / work : 0}
          valueText={n.nextLevelWorkPersonYears === null ? `已到最高 ${n.maxLevel ?? n.level} 级` : `第 ${n.level + 1} 级：${personYears(Math.min(n.progressPersonYears, work))} / ${personYears(work)}`} tone="cog" />
      )}
      {repeat && <p class="tech__meta">已做 {n.level} 级{n.maxLevel !== null ? ` / 最多 ${n.maxLevel} 级` : ''}</p>}
      {done && !repeat ? (
        <p class="tech__meta">{n.doneDay !== null ? `${formatGameDate(n.doneDay)} 完成` : '已完成'}</p>
      ) : work > 0 && (n.nextLevelWorkPersonYears !== null || !repeat) ? (
        <p class="tech__meta">
          {repeat ? '下一级' : ''}工作量 {personYears(work)}{n.progressPersonYears > 0 ? `（已做 ${personYears(n.progressPersonYears)}）` : ''}
          {n.status !== 'locked' && ` · 单独做：${etaText(Math.max(0, work - n.progressPersonYears), v)}`}
        </p>
      ) : null}
      {!done && n.reason !== null && <p class="tech__why">{n.reason}</p>}
      {n.prereqs.length > 0 && (
        <p class="tech__pre">前置：{n.prereqs.map((p) => `${p.label}${p.done ? '（已完成）' : '（未完成）'}`).join('、')}</p>
      )}
      {n.unlocks.length > 0 && <p class="tech__unlock">解锁：{n.unlocks.map((f) => FLAG_LABELS[f]).join('；')}</p>}
      {n.queueIndex !== null ? (
        <p class="tech__meta">已在队列第 {n.queueIndex + 1} 位</p>
      ) : n.queueAdds.length > 0 ? (
        <ActionButton label={n.queueAdds.length > 1 ? `加入队列（连同 ${n.queueAdds.length - 1} 个前置）` : '加入队列'} variant="secondary" size="sm"
          ariaLabel={`把${n.label}加入研究队列`}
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
    <Card title="科技树" subtitle="九个分支。字母是证据等级：效果数值有多可靠。标“锁定”的节点现在还不能研究；其余的要到所属阶段才能研究（最多预研下一个阶段）。" level={3}
      actions={<Chip tone="neutral">{done} / {total}</Chip>}>
      {v.branches.map((b) => (
        <Disclosure key={b.branch} summary={`${b.label}　${b.done} / ${b.total}${b.researchable > 0 ? ` · 可研究 ${b.researchable}` : ''}`}>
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
    <Card title="Grok 相对前沿" subtitle="差距按有效算力的量级算（训练算力 × 软件效率）。前沿是季度市场数据（围绕趋势波动，每季度更新），折成月数按这一季前沿的推进速度换。" level={3}>
      <ValueList label="前沿位置">
        <ValueRow label="在训版本" text={formatGrokGap(g.gapOOM, g.gapMonths)}
          detail={`差距拆开：训练算力 ${formatSigned(g.computeGapOOM)} 个量级 · 软件效率 ${formatSigned(g.softwareGapOOM)} 个量级`}
          tone={g.isFrontier ? 'good' : g.gapOOM < 0 ? 'warn' : 'default'} />
        <ValueRow label="已发布版本" text={g.releasedBehindOOM > 0 ? `落后前沿 ${formatNumber(g.releasedBehindOOM)} 个量级` : '就是前沿'}
          detail={`服务价格是前沿价的 ${formatPct(g.servePriceFactor)}；上次发布 ${formatGameDate(g.lastReleaseDay)}`} />
        <ValueRow label="下次发布" text={g.releaseDueDay !== null ? formatGameDate(g.releaseDueDay) : '没有安排'}
          detail={g.releaseDueDay !== null ? `还有 ${formatDuration(Math.max(0, g.releaseDueDay - day) / DAYS_PER_YEAR)}` : '在公司页签安排训练与发布'} />
        <ValueRow label="训练算力" text={`开局的 ${formatNumber(g.trainComputeMultiple)} 倍`} detail={g.isFrontier ? '你在前沿：扩散追赶不再帮你' : '落后时有扩散追赶：别人的进展会帮你一点'} />
        {g.overtakeDay !== null && <ValueRow label="追上前沿" text={formatGameDate(g.overtakeDay)} tone="good" />}
      </ValueList>
      <p class="fineprint">前沿是世界层推出来的情景，不是预测。</p>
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
