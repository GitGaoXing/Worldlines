// CompanyTab.tsx — 公司页签。U0 只放只读概要（证明 selectCompanyTab 的数据通了）；
// 第二波在这里做：八家公司的经营数、现金流表、资本计划、融资与关联交易、在建项目与公开承诺。

import { Card, ProgressBar } from '../components/Basics';
import { selectCompanyTab } from '../../sim/selectors';
import { formatUsd } from '../format';
import { formatCredibility } from './units';
import { useGame } from './session';
import { ValueList, ValueRow } from './ValueRow';

export function CompanyTab() {
  const v = useGame(selectCompanyTab);
  if (!v) return null;
  const active = v.projects.filter((p) => p.status === 'active');
  return (
    <div class="tab-body">
      <Card title="集团概况" level={3}>
        <ValueList label="集团概况">
          <ValueRow label="上月净现金流（扣除投资）" text={formatUsd(v.operatingNetPrevMonth)} tone={v.operatingNetPrevMonth < 0 ? 'bad' : 'default'} />
          <ValueRow label="信誉" text={formatCredibility(v.credibility)} />
          <ValueRow label="合并" text={v.mergerStatus} />
        </ValueList>
      </Card>
      <Card title="各公司" level={3}>
        <ValueList label="各公司现金与市值">
          {v.entities.map((e) => (
            <ValueRow label={e.label} text={formatUsd(e.cashUsd)} detail={e.marketCapUsd > 0 ? `市值 ${formatUsd(e.marketCapUsd)}` : undefined} />
          ))}
        </ValueList>
      </Card>
      <Card title={`在建项目 · ${active.length} 个`} level={3}>
        {active.length === 0 ? <p class="fineprint">没有在建项目。</p> : active.map((p) => (
          <ProgressBar label={`${p.label}（${p.unitLabel}）`} value={p.progress} />
        ))}
      </Card>
      <p class="fineprint">资本计划、融资、开工与公开承诺的操作随第二波接入。</p>
    </div>
  );
}
