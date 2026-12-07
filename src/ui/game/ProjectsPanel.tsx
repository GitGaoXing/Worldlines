// ProjectsPanel.tsx — 公司页签的项目：在建项目（公开进度、超期天数、完工区间、花费、资金档位、承诺），
// 给项目定承诺日期（显示这个日期有多激进、兑现与逾期的后果），砍项目（二次确认），立项（模板、规模、供电方式、
// 预计费用与工期区间）。完工区间和预计数都是公开估计：真实工期是隐藏的。

import { useState } from 'preact/hooks';
import { Card, Disclosure, ProgressBar } from '../components/Basics';
import { SegmentedControl } from '../components/Segmented';
import { Slider } from '../components/Slider';
import {
  previewCommitment, previewStartProject, selectProjectTemplates, type CompanyTabView, type ProjectView,
} from '../../sim/selectors';
import { DAYS_PER_YEAR, type FundingLevel, type ProjectTemplateId } from '../../data/balance';
import { formatGameDate } from '../../sim/calendar';
import { phaseName } from '../../sim/phases';
import { formatNumber, formatPct, formatUsd } from '../format';
import { gameStore, useGame } from './session';
import { ActionButton, ActionError, useAction } from './ActionButton';
import { ConfirmAction, Hint } from './controls';
import { formatDays, formatMetric, formatMonth, formatMonthRange, formatProjectSize } from './units';
import { ValueList, ValueRow } from './ValueRow';

/** 承诺日期滑杆的步长与最远范围（在公开区间上沿之后再留多少天），天。 */
const COMMIT_STEP_DAYS = 7;
const COMMIT_RANGE_PAST_HI_DAYS = 364;

/** 倍数 → 「0.84」「2.4」「876」「4.2 万」（人手占用、预算对现金的倍数；两位有效数字，上百取整）。 */
function formatMultiple(x: number): string {
  if (!Number.isFinite(x)) return '—';
  if (x >= 1e4) return `${formatNumber(x / 1e4, 2)} 万`;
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
  const posText = pv.position === 'early' ? '早于公开区间的下沿：很可能逾期' : pv.position === 'late' ? '晚于公开区间的上沿：稳妥，但几乎不提升估值' : '在公开区间之内';
  return (
    <Disclosure summary="公开承诺完工日期">
      <Slider label="承诺在这天之前完工" value={shown} min={minDue} max={maxDue} step={COMMIT_STEP_DAYS} format={(d) => formatGameDate(d)}
        onInput={setDue} onChange={setDue} hint={`公开估计的完工区间：${formatMonthRange(p.eta.lo, p.eta.hi)}（真实工期不公开）`} />
      <ValueList label="承诺的后果">
        <ValueRow label="激进程度" text={formatPct(pv.aggressiveness)} detail={posText} tone={pv.position === 'early' ? 'warn' : 'default'} />
        <ValueRow label="承诺期间估值" text={`+${formatPct(pv.valuationBoostAdd, { decimals: 1 })}`} detail="也加快招聘；到期或兑现为止" />
        <ValueRow label="按期兑现" text={`信誉 +${formatNumber(pv.gainOnTime, 2)}`} tone="good" />
        <ValueRow label="逾期" text={`每月信誉 −${pv.lossPerMonth}`} detail={`最多扣 ${pv.lossMax}；砍掉有承诺的项目一次扣满`} tone="bad" />
      </ValueList>
      <ConfirmAction label="公开承诺" variant="primary" disabled={pv.blocked !== null}
        question={`确认公开承诺「${p.label}」在 ${formatGameDate(shown)} 前完工？每个项目只能承诺一次，不能撤回。`}
        confirmLabel="确认承诺" action={{ type: 'commitProject', projectId: p.id, dueDay: shown }} onDone={() => setDue(null)} />
    </Disclosure>
  );
}

function FundingOp({ p }: { p: ProjectView }) {
  const act = useAction();
  const opt = p.fundingOptions.find((o) => o.level === p.funding)!;
  return (
    <div class="ctl">
      <SegmentedControl label={`「${p.label}」的资金档位`} value={String(p.funding)} size="sm"
        options={p.fundingOptions.map((o) => ({ value: String(o.level), label: o.label }))}
        onChange={(v) => act.run({ type: 'setProjectFunding', projectId: p.id, level: Number(v) as FundingLevel })} />
      <p class="fineprint">
        现在每天 {formatUsd(opt.dailyUsd)}（{formatUsd(opt.dailyUsd * DAYS_PER_YEAR / 12)}/月），进度 {formatNumber(opt.speed, 3)} 倍速。
        各档日费用：{p.fundingOptions.filter((o) => o.level > 0).map((o) => `${o.label} ${formatUsd(o.dailyUsd)}`).join(' · ')}。{p.moneySource}。
      </p>
      {act.error && <ActionError message={act.error} />}
    </div>
  );
}

function ProjectCard({ p }: { p: ProjectView }) {
  const c = p.commitment;
  const s = gameStore.state;
  const overdue = p.overdueDays > 0;
  const progressText = overdue ? `已超期 ${formatDays(p.overdueDays)}` : formatPct(p.progress);
  return (
    <li class="project">
      <ProgressBar label={`${p.label}（${p.unitLabel}）`} value={p.progress} valueText={progressText} tone={overdue ? 'warn' : 'accent'} />
      <ValueList label={`${p.label} 详情`}>
        <ValueRow label="预计完工（公开估计）" text={formatMonthRange(p.eta.lo, p.eta.hi)}
          detail={overdue ? `计划 ${formatMonth(p.plannedEndDay)} 完工，已超期 ${formatDays(p.overdueDays)}；真实工期不公开` : `计划工期 ${formatDays(p.plannedDays)}，到 ${formatMonth(p.plannedEndDay)}`}
          tone={overdue ? 'warn' : 'default'} />
        <ValueRow label="已花 / 计划预算" text={`${formatUsd(p.spentUsd)} / ${formatUsd(p.costUsd)}`} detail={p.spentUsd > p.costUsd ? '已超支：拖期时按同样的日费用继续花' : undefined} />
        {p.stallText && <ValueRow label="缺钱停工" text="停工" detail={p.stallText} tone="bad" />}
        {c && (
          <ValueRow label="公开承诺" text={formatGameDate(c.dueDay)}
            detail={c.status === 'pending' ? (s ? (c.dueDay >= s.day ? `剩 ${formatDays(c.dueDay - s.day)} · 激进程度 ${formatPct(c.aggressiveness)}` : '') : '') : c.status === 'met' ? '已兑现' : `已逾期 · 信誉累计 ${formatNumber(c.credibilityDelta, 2)}`}
            tone={c.status === 'missed' ? 'bad' : c.status === 'met' ? 'good' : c.dueDay < p.eta.hi ? 'warn' : 'default'} />
        )}
      </ValueList>
      <FundingOp p={p} />
      {p.canCommit && <CommitOp p={p} />}
      <ConfirmAction label="砍掉项目" variant="danger"
        question={`确认砍掉「${p.label}」？已花 ${formatUsd(p.spentUsd)}，只能收回 ${formatUsd(p.cancelRecoveryUsd)}${c && c.status !== 'met' ? '；有公开承诺，信誉一次扣满' : ''}。不能撤回。`}
        confirmLabel="确认砍掉" action={{ type: 'cancelProject', projectId: p.id }} />
    </li>
  );
}

export function ProjectsCard({ v }: { v: CompanyTabView }) {
  const active = v.projects.filter((p) => p.status === 'active');
  const done = v.projects.filter((p) => p.status === 'done');
  return (
    <Card title={`在建项目 · ${active.length} 个`} subtitle="进度按计划工作量算，最多显示到 99%；完工区间是公开估计，过半之后才收窄。" level={3}>
      {active.length === 0 ? <p class="fineprint">没有在建项目。</p> : <ul class="project-list">{active.map((p) => <ProjectCard p={p} />)}</ul>}
      {done.length > 0 && (
        <Disclosure summary={`已完工 · ${done.length} 个`}>
          <ValueList label="已完工项目">
            {done.map((p) => <ValueRow label={p.label} text={formatMonth(p.eta.lo)} detail={`花了 ${formatUsd(p.spentUsd)}`} tone="good" />)}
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
    <Card title="立项" subtitle="费用与工期都是公开估计：真实工期是隐藏的，拖期时按同样的日费用继续花。" level={3}>
      <label class="field">
        <span class="field__label">项目</span>
        <select class="field__input" value={t.id} onChange={(e) => { setTid((e.currentTarget as HTMLSelectElement).value as ProjectTemplateId); setSize(null); }}>
          {templates.map((x) => <option value={x.id}>{x.label}{x.blocked ? `（${x.blocked}）` : ''}</option>)}
        </select>
      </label>
      <p class="fineprint">{t.note}</p>
      {t.minPhase !== null && <p class="fineprint">最低阶段：{phaseName(t.minPhase)}{t.techLock ? `；还要先研究「${t.techLock}」（研究页签）` : ''}。</p>}
      {t.sizeUnit && (
        <Slider label="规模" value={sz} min={t.sizeMin} max={t.sizeMax} step={t.sizeStep} format={(x) => formatProjectSize(t.sizeUnit, x)}
          onInput={setSize} onChange={setSize} />
      )}
      {t.needsPowerSource && (
        <div class="ctl">
          <span class="field__label">供电方式</span>
          <SegmentedControl label="供电方式" value={power} onChange={setPower}
            options={[{ value: 'self', label: '自建电源' }, { value: 'grid', label: '并网' }]} />
        </div>
      )}
      <ValueList label="立项预览">
        <ValueRow label="计划预算（正常档）" text={formatUsd(pv.costUsd)} detail={`每天 ${formatUsd(pv.dailyUsd)}，${pv.moneySource}`} />
        {pv.importPrice && pv.importPrice.mulEnd > 1 && (
          <ValueRow label="进口价" text={`单价 ×${formatNumber(pv.importPrice.mulStart, 2)} → ×${formatNumber(pv.importPrice.mulEnd, 2)}`} tone="warn"
            detail={`已立项的月壤产线合计 ${formatMetric(pv.importPrice.importedKgPerYear, 'kg/年')}（自复制长出来的不算），超过 ${formatMetric(pv.importPrice.freeKgPerYear, 'kg/年')} 以后从地球买得越多越贵；预算按这一段的平均价算`} />
        )}
        <ValueRow label="计划工期" text={formatDays(pv.plannedDays)} />
        <ValueRow label="预计完工（公开估计）" text={formatMonthRange(pv.etaLoDay, pv.etaHiDay)} detail={`计划工期的 ${formatNumber(pv.etaFactorLo, 2)}–${formatNumber(pv.etaFactorHi, 2)} 倍`} />
        <ValueRow label="典型总花费" text={formatUsd(pv.typicalTotalUsd)} detail="按拖期的中位数估" />
        {pv.labour && (
          <ValueRow label="人手占用" text={`${formatMultiple(pv.labour.before)} → ${formatMultiple(pv.labour.after)} 倍`}
            tone={pv.labour.after > pv.labour.limit ? 'bad' : pv.labour.after > 1 ? 'warn' : 'default'}
            detail={pv.labour.after > pv.labour.limit
              ? `在建项目要的人手 ÷ 现有人手（人类员工加工厂里的 Optimus）；超过 ${formatMultiple(pv.labour.limit)} 倍不能立项`
              : pv.labour.after > 1
                ? `超过 1 倍时所有在建项目按约 ${formatPct(1 / pv.labour.after)} 的速度推进；这个项目自己占 ${formatMultiple(pv.labour.own)} 倍`
                : `在建项目要的人手 ÷ 现有人手（人类员工加工厂里的 Optimus）；不超过 1 倍不拖慢进度`} />
        )}
        {pv.rectennaAreaKm2 !== null && <ValueRow label="占地" text={`约 ${formatNumber(pv.rectennaAreaKm2)} km²`} detail="按 1978 年参考系统的整流天线折算（规模是直流输出）" />}
      </ValueList>
      {!pv.blocked && pv.payer.costRatio > 1 && (
        <Hint>计划预算是 {pv.payer.label} 现在的现金加一年经营现金流的 {formatMultiple(pv.payer.costRatio)} 倍：钱不够时项目按付到的钱放慢，拖期照样花钱。</Hint>
      )}
      {pv.blocked && <Hint>现在不能立项：「{t.label}」{pv.blocked}。</Hint>}
      <ActionButton label={`立项：${t.label}${t.sizeUnit ? ' ' + formatProjectSize(t.sizeUnit, sz) : ''}`} disabled={pv.blocked !== null}
        action={{ type: 'startProject', template: t.id, size: sz, powerSource: ps }} onDone={() => setSize(null)} />
    </Card>
  );
}
