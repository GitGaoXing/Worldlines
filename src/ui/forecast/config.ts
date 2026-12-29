// config.ts — 推演报告页的界面设置：跑多少条、种子、终点选项、个人面板的示例构成。
// 这些是界面上的选择，不是模型参数；模型的数一律从 src/data 读。

import { t } from '../i18n/lang';
import { PRESETS_EN } from '../i18n/en';
import { CATS, MODEL_PROTOTYPE, MODEL_VERSION, PRIORS, T_END } from '../../data/priors';

/**
 * 世界线条数。以准确为先（2026-12-06 拍板：手机上“2,000 条 5 秒”不是硬指标，多几秒可以）：取 5,000 条，与命令行
 * npm run forecast 的默认值、check:forecast 和 WORLD_MODEL.md 的结果同一组（5,000 条、种子 20270101、推到 2200 年），报告页显示的
 * 就是文档里的数。代价：同一终点下推进时间是 2,000 条的 2.5 倍；连同默认终点改成 2200 年，约为之前默认（2,000 条、2100 年）的 3 倍，
 * 轨迹约 62 MB。PLAN.md「两种模式」还写着 2,000 条，待改设计文档。
 */
export const REPORT_RUNS = 5000;
/** 种子，与命令行 npm run forecast 的默认值相同。 */
export const REPORT_SEED = 20270101;
/** 终点选项（小数年）。主要里程碑大多在 2060–2100 年前定下来；太空段要推到 2200 年。 */
export const HORIZONS: readonly number[] = [2060, 2100, T_END];
/**
 * 默认推到 2200 年（原型的终点）：太空段的 K = 2 在 2100 年时还有约四分之一的世界线没到，推到 2200 年只剩约 6%；多数世界线到 K = 2
 * 就提前结束，所以比推到 2100 年只多约两成时间。之前存过设置的，沿用存下的终点。
 */
export const DEFAULT_HORIZON = T_END;
/**
 * 完成到这些比例时先出预览（从第 0 段起连续完成的前缀）。第一版 500 条，和改成 5,000 条之前的预览一样快；第二版 2,000 条，
 * 相当于之前的完整结果；然后是完整的 5,000 条。
 */
export const PREVIEW_FRACTIONS: readonly number[] = [0.1, 0.4];

/** 模型版本的说法。 */
export const modelLabel = (): string => t(
  `世界模型 ${MODEL_VERSION}（src/sim/world.ts，对应原型 ${MODEL_PROTOTYPE}）`,
  `World model ${MODEL_VERSION} (src/sim/world.ts, matching the prototype ${MODEL_PROTOTYPE})`,
);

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

export const presetLabel = (p: MixPreset): string => t(p.label, PRESETS_EN[p.id] ?? p.label);
