// CompanyTab.tsx — 公司页签：各公司的钱与合并状态、现金流表、资本计划、融资与关联交易、在建项目与公开承诺、立项、
// 八个经营单元。只读 selectCompanyTab 等选择器，只通过 dispatch 改状态。各块的实现见 FinancePanel / ProjectsPanel / UnitsPanel。

import { selectCompanyTab } from '../../sim/selectors';
import { useGame } from './session';
import { CapitalPlanCard, CashFlowCard, EntitiesCard, FinancingCard } from './FinancePanel';
import { NewProjectCard, ProjectsCard } from './ProjectsPanel';
import { UnitsCard } from './UnitsPanel';
import { OversightCard } from './OversightPanel';

export function CompanyTab() {
  const v = useGame(selectCompanyTab);
  if (!v) return null;
  return (
    <div class="tab-body">
      <EntitiesCard v={v} />
      <ProjectsCard v={v} />
      <NewProjectCard />
      <CapitalPlanCard v={v} />
      <FinancingCard v={v} />
      <CashFlowCard v={v} />
      <UnitsCard v={v} />
      <OversightCard />
      <p class="fineprint">数都是这局游戏里的情景，不是预测，也不构成投资建议。</p>
    </div>
  );
}
