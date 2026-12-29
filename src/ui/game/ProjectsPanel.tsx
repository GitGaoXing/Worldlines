// ProjectsPanel.tsx — 公司页签的项目：在建项目（公开进度、超期天数、完工区间、花费、资金档位、承诺），
// 给项目定承诺日期（显示这个日期有多激进、兑现与逾期的后果），砍项目（二次确认），立项（模板、规模、供电方式、
// 预计费用与工期区间）。完工区间和预计数都是公开估计：真实工期是隐藏的。

import { useState } from 'preact/hooks';
import { Card, Disclosure, ProgressBar } from '../components/Basics';
import { SegmentedControl } from '../components/Segmented';
import { Slider } from '../components/Slider';
import { selectProjectTemplates, type CompanyTabView, type ProjectView } from '../../sim/selectors';
import { DAYS_PER_YEAR, type FundingLevel, type ProjectTemplateId } from '../../data/balance';
import { formatCount, formatNumber, formatPct, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { ActionButton, ActionError, useAction } from './ActionButton';
import { ConfirmAction, Hint } from './controls';
import { formatDays, formatMetric, formatMonth, formatMonthRange, formatProjectSize } from './units';
import { ValueList, ValueRow } from './ValueRow';
import { t as tr } from '../i18n/lang';
import { formatGameDate, phaseName } from '../i18n/simText';
import { previewCommitment, previewStartProject } from './previews';

/** 承诺日期滑杆的步长与最远范围（在公开区间上沿之后再留多少天），天。 */
const COMMIT_STEP_DAYS = 7;
const COMMIT_RANGE_PAST_HI_DAYS = 364;

/** 倍数 → 「0.84」「2.4」「876」「4.2 万」（人手占用、预算对现金的倍数；两位有效数字，上百取整）。 */
function formatMultiple(x: number): string {
  if (!Number.isFinite(x)) return '—';
  if (x >= 1e4) return tr(`${formatNumber(x / 1e4, 2)} 万`, formatCount(x));
  if (x >= 100) return formatNumber(Math.round(x));
  return formatNumber(x, 2);
}

function CommitOp({ p }: { p: ProjectView }) {
  const s = gameStore.state;
  const [due, setDue] = useState<number | null>(null);
  if (!s) return null;
  const minDue = previewCommitment(s, p.id, s.day)?.minDueDay ?? s.day;
  const maxDue = Math.max(minDue + COMMIT_STEP_DAYS, Math.ceil(p.eta.hi) + COMMIT_RANGE_PAST_HI_DAYS);
  const shown = due ?? Math.max(minDue, Math.round(p.eta.mid));
  const pv = previewCommitment(s, p.id, shown);
  if (!pv) return null;
  const posText = pv.position === 'early' ? tr('早于公开区间的下沿：很可能逾期', 'Earlier than the public range: very likely to slip') : pv.position === 'late' ? tr('晚于公开区间的上沿：稳妥，但几乎不提升估值', 'Later than the public range: safe, but barely lifts valuation') : tr('在公开区间之内', 'Within the public range');
  return (
    <Disclosure summary={tr('公开承诺完工日期', 'Publicly promise a completion date')}>
      <Slider label={tr('承诺在这天之前完工', 'Promise completion before')} value={shown} min={minDue} max={maxDue} step={COMMIT_STEP_DAYS} format={(d) => formatGameDate(d)}
        onInput={setDue} onChange={setDue} hint={tr(`公开估计的完工区间：${formatMonthRange(p.eta.lo, p.eta.hi)}（真实工期不公开）`, `Publicly estimated completion: ${formatMonthRange(p.eta.lo, p.eta.hi)} (the true duration is not public)`)} />
      <ValueList label={tr('承诺的后果', 'What the promise does')}>
        <ValueRow label={tr('激进程度', 'Aggressiveness')} text={formatPct(pv.aggressiveness)} detail={posText} tone={pv.position === 'early' ? 'warn' : 'default'} />
        <ValueRow label={tr('承诺期间估值', 'Valuation while promised')} text={`+${formatPct(pv.valuationBoostAdd, { decimals: 1 })}`} detail={tr('也加快招聘；到期或兑现为止', 'Also speeds up hiring; lasts until due or delivered')} />
        <ValueRow label={tr('按期兑现', 'Delivered on time')} text={tr(`信誉 +${formatNumber(pv.gainOnTime, 2)}`, `Credibility +${formatNumber(pv.gainOnTime, 2)}`)} tone="good" />
        <ValueRow label={tr('逾期', 'Late')} text={tr(`每月信誉 −${pv.lossPerMonth}`, `Credibility −${pv.lossPerMonth} a month`)} detail={tr(`最多扣 ${pv.lossMax}；砍掉有承诺的项目一次扣满`, `At most −${pv.lossMax}; canceling a promised project costs the full amount at once`)} tone="bad" />
      </ValueList>
      <ConfirmAction label={tr('公开承诺', 'Public promise')} variant="primary" disabled={pv.blocked !== null}
        question={tr(`确认公开承诺「${p.label}」在 ${formatGameDate(shown)} 前完工？每个项目只能承诺一次，不能撤回。`, `Publicly promise to finish “${p.label}” before ${formatGameDate(shown)}? Each project can be promised only once, and it cannot be taken back.`)}
        confirmLabel={tr('确认承诺', 'Confirm promise')} action={{ type: 'commitProject', projectId: p.id, dueDay: shown }} onDone={() => setDue(null)} />
    </Disclosure>
  );
}

function FundingOp({ p }: { p: ProjectView }) {
  const act = useAction();
  const opt = p.fundingOptions.find((o) => o.level === p.funding)!;
  return (
    <div class="ctl">
      <SegmentedControl label={tr(`「${p.label}」的资金档位`, `Funding level for “${p.label}”`)} value={String(p.funding)} size="sm"
        options={p.fundingOptions.map((o) => ({ value: String(o.level), label: o.label }))}
        onChange={(v) => act.run({ type: 'setProjectFunding', projectId: p.id, level: Number(v) as FundingLevel })} />
      <p class="fineprint">{tr(<>现在每天 {formatUsd(opt.dailyUsd)}（{formatUsd(opt.dailyUsd * DAYS_PER_YEAR / 12)}/月），进度 {formatNumber(opt.speed, 3)} 倍速。各档日费用：{p.fundingOptions.filter((o) => o.level > 0).map((o) => `${o.label} ${formatUsd(o.dailyUsd)}`).join(' · ')}。{p.moneySource}。</>, <>Now {formatUsd(opt.dailyUsd)} a day ({formatUsd(opt.dailyUsd * DAYS_PER_YEAR / 12)}/mo), progress at {formatNumber(opt.speed, 3)}× speed. Daily cost by level: {p.fundingOptions.filter((o) => o.level > 0).map((o) => `${o.label} ${formatUsd(o.dailyUsd)}`).join(' · ')}. {p.moneySource.charAt(0).toUpperCase() + p.moneySource.slice(1)}.</>)}</p>
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}

function ProjectCard({ p }: { p: ProjectView }) {
  const c = p.commitment;
  const s = gameStore.state;
  const overdue = p.overdueDays > 0;
  const progressText = overdue ? tr(`已超期 ${formatDays(p.overdueDays)}`, `Overdue by ${formatDays(p.overdueDays)}`) : formatPct(p.progress);
  return (
    <li class="project">
      <ProgressBar label={tr(`${p.label}（${p.unitLabel}）`, `${p.label} (${p.unitLabel})`)} value={p.progress} valueText={progressText} tone={overdue ? 'warn' : 'accent'} />
      <ValueList label={tr(`${p.label} 详情`, `${p.label} details`)}>
        <ValueRow label={tr('预计完工（公开估计）', 'Expected completion (public estimate)')} text={formatMonthRange(p.eta.lo, p.eta.hi)}
          detail={overdue ? tr(`计划 ${formatMonth(p.plannedEndDay)} 完工，已超期 ${formatDays(p.overdueDays)}；真实工期不公开`, `Planned for ${formatMonth(p.plannedEndDay)}, overdue by ${formatDays(p.overdueDays)}; the true duration is not public`) : tr(`计划工期 ${formatDays(p.plannedDays)}，到 ${formatMonth(p.plannedEndDay)}`, `Planned duration ${formatDays(p.plannedDays)}, until ${formatMonth(p.plannedEndDay)}`)}
          tone={overdue ? 'warn' : 'default'} />
        <ValueRow label={tr('已花 / 计划预算', 'Spent / planned budget')} text={`${formatUsd(p.spentUsd)} / ${formatUsd(p.costUsd)}`} detail={p.spentUsd > p.costUsd ? tr('已超支：拖期时按同样的日费用继续花', 'Over budget: delays keep costing the same per day') : undefined} />
        {p.stallText && <ValueRow label={tr('缺钱停工', 'Stopped for lack of cash')} text={tr('停工', 'Stopped')} detail={p.stallText} tone="bad" />}
        {c && (
          <ValueRow label={tr('公开承诺', 'Public promise')} text={formatGameDate(c.dueDay)}
            detail={c.status === 'pending' ? (s ? (c.dueDay >= s.day ? tr(`剩 ${formatDays(c.dueDay - s.day)} · 激进程度 ${formatPct(c.aggressiveness)}`, `${formatDays(c.dueDay - s.day)} left · aggressiveness ${formatPct(c.aggressiveness)}`) : '') : '') : c.status === 'met' ? tr('已兑现', 'Delivered') : tr(`已逾期 · 信誉累计 ${formatNumber(c.credibilityDelta, 2)}`, `Late · credibility so far ${formatNumber(c.credibilityDelta, 2)}`)}
            tone={c.status === 'missed' ? 'bad' : c.status === 'met' ? 'good' : c.dueDay < p.eta.hi ? 'warn' : 'default'} />
        )}
      </ValueList>
      <FundingOp p={p} />
      {p.canCommit && <CommitOp p={p} />}
      <ConfirmAction label={tr('砍掉项目', 'Cancel project')} variant="danger"
        question={tr(`确认砍掉「${p.label}」？已花 ${formatUsd(p.spentUsd)}，只能收回 ${formatUsd(p.cancelRecoveryUsd)}${c && c.status !== 'met' ? tr('；有公开承诺，信誉一次扣满', '; it was publicly promised, so the full credibility penalty applies at once') : ''}。不能撤回。`, `Cancel “${p.label}”? ${formatUsd(p.spentUsd)} has been spent and only ${formatUsd(p.cancelRecoveryUsd)} can be recovered${c && c.status !== 'met' ? tr('；有公开承诺，信誉一次扣满', '; it was publicly promised, so the full credibility penalty applies at once') : ''}. This cannot be undone.`)}
        confirmLabel={tr('确认砍掉', 'Confirm cancel')} action={{ type: 'cancelProject', projectId: p.id }} />
    </li>
  );
}

export function ProjectsCard({ v }: { v: CompanyTabView }) {
  const active = v.projects.filter((p) => p.status === 'active');
  const done = v.projects.filter((p) => p.status === 'done');
  return (
    <Card title={tr(`在建项目 · ${active.length} 个`, `Under way · ${active.length}`)} subtitle={tr('进度按计划工作量算，最多显示到 99%；完工区间是公开估计，过半之后才收窄。', 'Progress is measured against planned work and shows at most 99%. The completion range is a public estimate and only narrows after the halfway point.')} level={3}>
      {active.length === 0 ? <p class="fineprint">{tr('没有在建项目。', 'No projects under way.')}</p> : <ul class="project-list">{active.map((p) => <ProjectCard p={p} />)}</ul>}
      {done.length > 0 && (
        <Disclosure summary={tr(`已完工 · ${done.length} 个`, `Finished · ${done.length}`)}>
          <ValueList label={tr('已完工项目', 'Finished projects')}>
            {done.map((p) => <ValueRow label={p.label} text={formatMonth(p.eta.lo)} detail={tr(`花了 ${formatUsd(p.spentUsd)}`, `Cost ${formatUsd(p.spentUsd)}`)} tone="good" />)}
          </ValueList>
        </Disclosure>
      )}
    </Card>
  );
}

export function NewProjectCard() {
  const templates = useGame(selectProjectTemplates);
  const [tid, setTid] = useState<ProjectTemplateId>('groundDataCenter');
  const [size, setSize] = useState<number | null>(null);
  const [power, setPower] = useState<'grid' | 'self'>('self');
  const s = gameStore.state;
  if (!templates || !s) return null;
  const t = templates.find((x) => x.id === tid) ?? templates[0];
  const sz = t.sizeUnit ? (size ?? t.sizeDefault) : 1;
  const ps = t.needsPowerSource ? power : null;
  const pv = previewStartProject(s, t.id, sz, ps);
  return (
    <Card title={tr('立项', 'Start a project')} subtitle={tr('费用与工期都是公开估计：真实工期是隐藏的，拖期时按同样的日费用继续花。', 'Costs and durations are public estimates. True durations are hidden, and delays keep costing the same per day.')} level={3}>
      <label class="field">
        <span class="field__label">{tr('项目', 'Item')}</span>
        <select class="field__input" value={t.id} onChange={(e) => { setTid((e.currentTarget as HTMLSelectElement).value as ProjectTemplateId); setSize(null); }}>
          {templates.map((x) => <option value={x.id}>{x.label}{x.blocked ? tr(`（${x.blocked}）`, ` (${x.blocked})`) : ''}</option>)}
        </select>
      </label>
      <p class="fineprint">{t.note}</p>
      {t.minPhase !== null && <p class="fineprint">{tr(<>最低阶段：{phaseName(t.minPhase)}{t.techLock ? tr(`；还要先研究「${t.techLock}」（研究页签）`, `; also requires researching “${t.techLock}” (Research tab)`) : ''}。</>, <>Earliest phase: {phaseName(t.minPhase)}{t.techLock ? tr(`；还要先研究「${t.techLock}」（研究页签）`, `; also requires researching “${t.techLock}” (Research tab)`) : ''}.</>)}</p>}
      {t.sizeUnit && (
        <Slider label={tr('规模', 'Size')} value={sz} min={t.sizeMin} max={t.sizeMax} step={t.sizeStep} format={(x) => formatProjectSize(t.sizeUnit, x)}
          onInput={setSize} onChange={setSize} />
      )}
      {t.needsPowerSource && (
        <div class="ctl">
          <span class="field__label">{tr('供电方式', 'Power supply')}</span>
          <SegmentedControl label={tr('供电方式', 'Power supply')} value={power} onChange={setPower}
            options={[{ value: 'self', label: tr('自建电源', 'Self-built power') }, { value: 'grid', label: tr('并网', 'Grid connection') }]} />
        </div>
      )}
      <ValueList label={tr('立项预览', 'Project preview')}>
        <ValueRow label={tr('计划预算（正常档）', 'Planned budget (normal level)')} text={formatUsd(pv.costUsd)} detail={tr(`每天 ${formatUsd(pv.dailyUsd)}，${pv.moneySource}`, `${formatUsd(pv.dailyUsd)} a day, ${pv.moneySource}`)} />
        {pv.importPrice && pv.importPrice.mulEnd > 1 && (
          <ValueRow label={tr('进口价', 'Import price')} text={tr(`单价 ×${formatNumber(pv.importPrice.mulStart, 2)} → ×${formatNumber(pv.importPrice.mulEnd, 2)}`, `Unit price ×${formatNumber(pv.importPrice.mulStart, 2)} → ×${formatNumber(pv.importPrice.mulEnd, 2)}`)} tone="warn"
            detail={tr(`已立项的月壤产线合计 ${formatMetric(pv.importPrice.importedKgPerYear, 'kg/年')}（自复制长出来的不算），超过 ${formatMetric(pv.importPrice.freeKgPerYear, 'kg/年')} 以后从地球买得越多越贵；预算按这一段的平均价算`, `Regolith lines started so far total ${formatMetric(pv.importPrice.importedKgPerYear, 'kg/年')} (not counting self-replicated ones). Beyond ${formatMetric(pv.importPrice.freeKgPerYear, 'kg/年')}, buying more from Earth gets steadily dearer; the budget uses the average price over this step`)} />
        )}
        <ValueRow label={tr('计划工期', 'Planned duration')} text={formatDays(pv.plannedDays)} />
        <ValueRow label={tr('预计完工（公开估计）', 'Expected completion (public estimate)')} text={formatMonthRange(pv.etaLoDay, pv.etaHiDay)} detail={tr(`计划工期的 ${formatNumber(pv.etaFactorLo, 2)}–${formatNumber(pv.etaFactorHi, 2)} 倍`, `${formatNumber(pv.etaFactorLo, 2)}–${formatNumber(pv.etaFactorHi, 2)}× the planned duration`)} />
        <ValueRow label={tr('典型总花费', 'Typical total cost')} text={formatUsd(pv.typicalTotalUsd)} detail={tr('按拖期的中位数估', 'Estimated at the median delay')} />
        {pv.labour && (
          <ValueRow label={tr('人手占用', 'Labor load')} text={tr(`${formatMultiple(pv.labour.before)} → ${formatMultiple(pv.labour.after)} 倍`, `${formatMultiple(pv.labour.before)} → ${formatMultiple(pv.labour.after)}×`)}
            tone={pv.labour.after > pv.labour.limit ? 'bad' : pv.labour.after > 1 ? 'warn' : 'default'}
            detail={pv.labour.after > pv.labour.limit
              ? tr(`在建项目要的人手 ÷ 现有人手（人类员工加工厂里的 Optimus）；超过 ${formatMultiple(pv.labour.limit)} 倍不能立项`, `Labor needed by projects ÷ labor available (human staff plus Optimus in factories). Above ${formatMultiple(pv.labour.limit)}× nothing new can start`)
              : pv.labour.after > 1
                ? tr(`超过 1 倍时所有在建项目按约 ${formatPct(1 / pv.labour.after)} 的速度推进；这个项目自己占 ${formatMultiple(pv.labour.own)} 倍`, `Above 1×, all projects run at about ${formatPct(1 / pv.labour.after)} speed; this project alone takes ${formatMultiple(pv.labour.own)}×`)
                : tr(`在建项目要的人手 ÷ 现有人手（人类员工加工厂里的 Optimus）；不超过 1 倍不拖慢进度`, `Labor needed by projects ÷ labor available (human staff plus Optimus in factories). Up to 1× does not slow anything`)} />
        )}
        {pv.rectennaAreaKm2 !== null && <ValueRow label={tr('占地', 'Land use')} text={tr(`约 ${formatNumber(pv.rectennaAreaKm2)} km²`, `About ${formatNumber(pv.rectennaAreaKm2)} km²`)} detail={tr('按 1978 年参考系统的整流天线折算（规模是直流输出）', 'Scaled from the rectenna of the 1978 reference system (size is DC output)')} />}
      </ValueList>
      {!pv.blocked && pv.payer.costRatio > 1 && (
        <Hint>{tr(<>计划预算是 {pv.payer.label} 现在的现金加一年经营现金流的 {formatMultiple(pv.payer.costRatio)} 倍：钱不够时项目按付到的钱放慢，拖期照样花钱。</>, <>The planned budget is {formatMultiple(pv.payer.costRatio)}× {pv.payer.label}’s current cash plus one year of operating cash flow. When money is short the project slows to what is paid, and delays still cost money.</>)}</Hint>
      )}
      {pv.blocked && <Hint>{tr(<>现在不能立项：「{t.label}」{pv.blocked}。</>, <>Cannot start now: “{t.label}” {pv.blocked}.</>)}</Hint>}
      <ActionButton label={tr(`立项：${t.label}${t.sizeUnit ? ' ' + formatProjectSize(t.sizeUnit, sz) : ''}`, `Start: ${t.label}${t.sizeUnit ? ' ' + formatProjectSize(t.sizeUnit, sz) : ''}`)} disabled={pv.blocked !== null}
        action={{ type: 'startProject', template: t.id, size: sz, powerSource: ps }} onDone={() => setSize(null)} />
    </Card>
  );
}
