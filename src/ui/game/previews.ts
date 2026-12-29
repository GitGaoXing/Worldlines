// previews.ts — 界面直接调用的预览（不经过 useGame），结果里的文字按当前语言显示。组件从这里导入，不直接从 sim/selectors 导入。

import * as selectors from '../../sim/selectors';
import { localized } from '../i18n/simText';

export const previewEquity = localized(selectors.previewEquity);
export const previewDebt = localized(selectors.previewDebt);
export const previewRelatedParty = localized(selectors.previewRelatedParty);
export const previewStartProject = localized(selectors.previewStartProject);
export const previewCommitment = localized(selectors.previewCommitment);
export const previewLaunchPlan = localized(selectors.previewLaunchPlan);
export const previewSatDesign = localized(selectors.previewSatDesign);
export const previewSpsBuild = localized(selectors.previewSpsBuild);
export const previewChipOrder = localized(selectors.previewChipOrder);
export const previewComputeAlloc = localized(selectors.previewComputeAlloc);
export const previewDelegation = localized(selectors.previewDelegation);
export const previewOversightBudget = localized(selectors.previewOversightBudget);
export const previewResearchSpend = localized(selectors.previewResearchSpend);
export const previewResearchThrottle = localized(selectors.previewResearchThrottle);
export const previewJobsToGrok = localized(selectors.previewJobsToGrok);
export const previewBeltShipment = localized(selectors.previewBeltShipment);
