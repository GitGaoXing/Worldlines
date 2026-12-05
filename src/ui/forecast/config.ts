// config.ts — 推演报告页的界面设置：跑多少条、种子、终点选项、个人面板的示例构成。
// 这些是界面上的选择，不是模型参数；模型的数一律从 src/data 读。

import { CATS, MODEL_PROTOTYPE, MODEL_VERSION, PRIORS, T_END } from '../../data/priors';

/** 世界线条数（PLAN.md「两种模式」：推演默认跑 2,000 条）。 */
export const REPORT_RUNS = 2000;
/** 种子，与命令行 npm run forecast 的默认值相同。 */
export const REPORT_SEED = 20270101;
/** 终点选项（小数年）。主要里程碑大多在 2060–2100 年前定下来；太空段要推到 2200 年。 */
export const HORIZONS: readonly number[] = [2060, 2100, T_END];
export const DEFAULT_HORIZON = 2100;
/** 完成到这个比例时先出一版预览（从第 0 段起连续完成的前缀）。 */
export const PREVIEW_FRACTIONS: readonly number[] = [0.25];

/** 模型版本的说法。 */
export const MODEL_LABEL = `世界模型 ${MODEL_VERSION}（src/sim/world.ts，对应原型 ${MODEL_PROTOTYPE}）`;

/** 模型版本加先验表与六类工作设定的指纹（FNV-1a 32 位）：版本或数字一变，缓存就作废。 */
export function modelFingerprint(): string {
  const s = JSON.stringify([PRIORS, CATS]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${MODEL_VERSION}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** 个人面板的示例构成（按 CATS 的键，数值是相对权重）。只是举例，不是任何职业的统计数据。 */
export interface MixPreset { id: string; label: string; weights: Record<string, number> }

export const MIX_PRESETS: readonly MixPreset[] = [
  { id: 'average', label: '全体平均（按工资份额）', weights: Object.fromEntries(CATS.map((c) => [c.key, c.w])) },
  { id: 'office', label: '示例：远程知识工作', weights: { remoteRoutine: 50, remoteLongHorizon: 40, inPersonRelational: 10 } },
  { id: 'clinical', label: '示例：持证的现场服务', weights: { inPersonRelational: 40, licensedAccountable: 35, physUnstructured: 25 } },
  { id: 'factory', label: '示例：工厂与仓储', weights: { physStructured: 65, physUnstructured: 20, remoteRoutine: 15 } },
];
