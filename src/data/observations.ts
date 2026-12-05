// observations.ts — 现实读数（以及明确标注的假设读数），给 calibrate.ts 用。
// 只放数据和输入校验，不放推断逻辑。数字取自 START_2027.md、WORLD_MODEL.md 和 PROGRESS.md「数据上的发现」，每项带日期与来源。
//
// 三类：
// - ANCHORS：2027-01-01 之前的读数。模型的起点（H0、P0、prod0 …）已经用过它们，所以只列出、永远不进入似然。
// - READINGS：起点之后的现实读数，按季度追加（目前还没有）。
// - HYPOTHETICAL_READINGS：报告里“如果…”按钮用的假设读数，不是现实。

// 只从 calibrate.ts 引类型（编译后抹去），避免运行时的循环依赖；calibrate.ts 从这里引值。
import type { Observation, ObservationQuantity } from '../forecast/calibrate';
import { T0, T_END } from './priors';

/** 可观测量的列表（类型定义和说明见 calibrate.ts 的 ObservationQuantity）。 */
export const OBSERVATION_QUANTITIES: readonly ObservationQuantity[] = [
  'horizonHours', 'horizonDoublingDays', 'aiPowerGW', 'cogShareInUse', 'researchSpeedup', 'robotShipmentsPerYear', 'labRevenueUSDPerYear',
];

/** 各量的误差分布：正的读数用 lognormal，份额用 normal。 */
export const DISTRIBUTION_BY_QUANTITY: Readonly<Record<ObservationQuantity, 'lognormal' | 'normal'>> = {
  horizonHours: 'lognormal', horizonDoublingDays: 'lognormal', aiPowerGW: 'lognormal', cogShareInUse: 'normal',
  researchSpeedup: 'lognormal', robotShipmentsPerYear: 'lognormal', labRevenueUSDPerYear: 'lognormal',
};

/** 月份天数（平年）。只用于把日期换成小数年。 */
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** 'YYYY-MM-DD' / 'YYYY-MM' / 'YYYY' → 小数年（当天 0 点；只给月份时取当月 1 日，只给年份时取 1 月 1 日）。 */
export function decimalYear(iso: string): number {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(iso);
  if (!m) throw new Error(`日期格式不对：${iso}`);
  const y = Number(m[1]), mo = m[2] ? Number(m[2]) : 1, d = m[3] ? Number(m[3]) : 1;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  let doy = d - 1;
  for (let i = 0; i < mo - 1; i++) doy += MONTH_DAYS[i] + (i === 1 && leap ? 1 : 0);
  return y + doy / (leap ? 366 : 365);
}

// ============================================================================
// 来源
// ============================================================================

const METR_Q4_2026 = 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/';
const METR_RD_ASSESSMENT = 'https://metr.org/anthropic-ai-rd-acceleration-assessment-oct-2026.pdf';
const EPOCH_DC = 'https://epoch.ai/data/data-centers';
const ANTHROPIC_RR_SRC = 'https://247wallst.com/investing/2026/11/11/anthropic-says-its-revenue-run-rate-jumped-to-an-81-billion-run-rate/';
const OPENAI_RR_SRC = 'https://www.thestar.com.my/tech/tech-news/2026/09/29/openai039s-annual-recurring-revenue-nears-70-billion-axios-reports';
const COUNTERPOINT_HUMANOID = 'https://counterpointresearch.com/en/insights/global-humanoid-robot-shipments-soar-nearly-300-percent-yoy-in-h1-2026';

// ============================================================================
// 起点锚（2027 年之前，不进入似然）
// ============================================================================

/** METR 2026-11-20：前沿 50% 时间跨度 40 小时，95% 区间 13–2,645 小时。 */
export const METR_HORIZON_H = 40;
export const METR_HORIZON_CI95: readonly [number, number] = [13, 2645];
/** METR 2026-11-20：TH1.1 + TH2 合并任务集拟合的翻倍时间 110 天（63–150 天）。 */
export const METR_DOUBLING_POOLED_DAYS = 110;
export const METR_DOUBLING_POOLED_CI95: readonly [number, number] = [63, 150];
/** 同一页：TH2 可验证子集 1.65 个月 ≈ 50 天（24–121 天）。 */
export const METR_DOUBLING_TH2_DAYS = 50;
export const METR_DOUBLING_TH2_CI95: readonly [number, number] = [24, 121];
/** 全球 AI 数据中心 IT 功率约 35 GW（推算值）。 */
export const AI_POWER_GW_2026 = 35;
/** 头部实验室年化收入：Anthropic 约 810 亿美元（2026-10-31），OpenAI 接近 700 亿（2026-09）。 */
export const ANTHROPIC_RUN_RATE_USD = 81e9;
export const OPENAI_RUN_RATE_USD = 70e9;
/** 收入代理的起点：两家合计。WORLD_MODEL.md 写“约 1,500 亿美元”对应起点的认知工作已替代份额（priors.ts startCogShare()；v0 权重下 2.9%，v1 约 2.45%）。 */
export const LAB_REVENUE_START_USD = ANTHROPIC_RUN_RATE_USD + OPENAI_RUN_RATE_USD;
/** Counterpoint：2026 年人形机器人全年出货预计超过 5 万台（上半年超过 2.2 万台）。 */
export const HUMANOID_SHIPMENTS_2026 = 50e3;
/** METR 2026-11 对 Anthropic 的评估：内部能力进展约为此前的 2 倍，可信范围 1.3–3 倍。 */
export const RD_SPEEDUP_2026 = 2;
export const RD_SPEEDUP_CI95: readonly [number, number] = [1.3, 3];

export const ANCHORS: readonly Observation[] = [
  {
    id: 'metr-horizon-2026-11', quantity: 'horizonHours', t: decimalYear('2026-11-20'),
    value: METR_HORIZON_H, ci95: METR_HORIZON_CI95, distribution: 'lognormal', role: 'anchor',
    label: '前沿模型 50% 时间跨度（GPT-6 Astra 40 h，Opus 5.5 39 h）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: '模型起点 H0 的先验中位就是这个读数',
  },
  {
    id: 'metr-doubling-pooled-2026-11', quantity: 'horizonDoublingDays', t: decimalYear('2026-11-20'),
    value: METR_DOUBLING_POOLED_DAYS, ci95: METR_DOUBLING_POOLED_CI95, distribution: 'lognormal', role: 'anchor',
    label: '时间跨度翻倍时间（TH1.1 + TH2 合并任务集）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: '页面没有写拟合的起止年份，所以没有 tStart',
  },
  {
    id: 'metr-doubling-th2-2026-11', quantity: 'horizonDoublingDays', t: decimalYear('2026-11-20'),
    value: METR_DOUBLING_TH2_DAYS, ci95: METR_DOUBLING_TH2_CI95, distribution: 'lognormal', role: 'anchor',
    label: '时间跨度翻倍时间（TH2 可验证子集，1.65 个月）', source: METR_Q4_2026, asOf: '2026-11-20',
    note: 'METR 说可能与近期加速一致，也可能有别的解释；数据表没收这个读数',
  },
  {
    id: 'ai-power-2026-12', quantity: 'aiPowerGW', t: decimalYear('2026-12'),
    value: AI_POWER_GW_2026, distribution: 'lognormal', role: 'anchor',
    label: '全球 AI 数据中心 IT 功率', source: EPOCH_DC, asOf: '2026-12',
    note: '推算值：Epoch 跟踪的 101 个站点合计 16.3 GW，按其 46% 覆盖率推算；来源没给区间',
  },
  {
    id: 'lab-revenue-2026', quantity: 'labRevenueUSDPerYear', t: decimalYear('2026-10-31'),
    value: LAB_REVENUE_START_USD, distribution: 'lognormal', role: 'anchor',
    label: 'OpenAI 与 Anthropic 年化收入合计', source: `${ANTHROPIC_RR_SRC} ; ${OPENAI_RR_SRC}`, asOf: '2026-10-31',
    note: 'Anthropic 810 亿（2026-10-31）+ OpenAI 约 700 亿（2026-09），两家日期不同。也是收入代理的标定点：起点的认知工作已替代份额（startCogShare()）对应这个数',
  },
  {
    id: 'humanoid-shipments-2026', quantity: 'robotShipmentsPerYear', t: decimalYear('2026-07'),
    value: HUMANOID_SHIPMENTS_2026, distribution: 'lognormal', role: 'anchor',
    label: '人形机器人 2026 年全年出货（预计，下限）', source: COUNTERPOINT_HUMANOID, asOf: '2026',
    note: '“全年预计超过 5 万台”，上半年超过 2.2 万台。人形机器人口径，比模型的“通用机器人年产量”窄（先验中位 8 万台/年）；t 取年中',
  },
  {
    id: 'rd-speedup-2026-11', quantity: 'researchSpeedup', t: decimalYear('2026-11'),
    value: RD_SPEEDUP_2026, ci95: RD_SPEEDUP_CI95, distribution: 'lognormal', role: 'anchor',
    label: '实验室内部研发提速倍数（METR 对 Anthropic 的评估）', source: METR_RD_ASSESSMENT, asOf: '2026-11',
    note: '评估的是内部能力进展的速度；模型的 mL^aL 是研究投入里劳动一项的放大，口径不完全相同。同月公开模型的能力指数斜率只有此前的 1.1 倍',
  },
];

// ============================================================================
// 起点之后的现实读数（按季度追加；目前没有）
// ============================================================================

export const READINGS: readonly Observation[] = [];

// ============================================================================
// 假设读数（“如果…”按钮）
// ============================================================================

/** 2027 年全年的窗口。 */
const Y2027: readonly [number, number] = [2027, 2028];
/** 200 天这个假设没有来源区间：沿用 110 天读数的相对区间（63/110、150/110）。 */
const HYP_SLOW_DAYS = 200;
const pooledRel: readonly [number, number] = [METR_DOUBLING_POOLED_CI95[0] / METR_DOUBLING_POOLED_DAYS, METR_DOUBLING_POOLED_CI95[1] / METR_DOUBLING_POOLED_DAYS];

export const HYPOTHETICAL_READINGS: readonly Observation[] = [
  {
    id: 'hyp-doubling-2027-110', quantity: 'horizonDoublingDays', tStart: Y2027[0], t: Y2027[1],
    value: METR_DOUBLING_POOLED_DAYS, ci95: METR_DOUBLING_POOLED_CI95, distribution: 'lognormal', role: 'hypothetical',
    label: '假设：2027 年全年的翻倍时间是 110 天（保持 2026-11 合并任务集的速度）', source: '假设读数，区间沿用 METR 2026-11-20', asOf: '假设',
  },
  {
    id: 'hyp-doubling-2027-50', quantity: 'horizonDoublingDays', tStart: Y2027[0], t: Y2027[1],
    value: METR_DOUBLING_TH2_DAYS, ci95: METR_DOUBLING_TH2_CI95, distribution: 'lognormal', role: 'hypothetical',
    label: '假设：2027 年全年的翻倍时间是 50 天（TH2 子集的速度）', source: '假设读数，区间沿用 METR 2026-11-20', asOf: '假设',
  },
  {
    id: 'hyp-doubling-2027-200', quantity: 'horizonDoublingDays', tStart: Y2027[0], t: Y2027[1],
    value: HYP_SLOW_DAYS, ci95: [HYP_SLOW_DAYS * pooledRel[0], HYP_SLOW_DAYS * pooledRel[1]], distribution: 'lognormal', role: 'hypothetical',
    label: '假设：2027 年全年的翻倍时间是 200 天（回到 2019 年以来的长期平均附近）', source: '假设读数，区间按 110 天读数的相对宽度', asOf: '假设',
  },
];

// ============================================================================
// 用户输入的读数：校验
// ============================================================================

export interface ReadingInput {
  quantity: string;
  value: number;
  /** 读数所指的时刻（小数年）；窗口类是终点。 */
  t: number;
  tStart?: number;
  ci95?: readonly [number, number];
  logSd?: number;
  sd?: number;
  label?: string;
  source?: string;
  asOf?: string;
}

export type ValidationResult = { ok: true; observation: Observation } | { ok: false; errors: string[] };

const isQuantity = (q: string): q is ObservationQuantity => (OBSERVATION_QUANTITIES as readonly string[]).includes(q);

/**
 * 校验用户输入的一条读数，通过则补全成 Observation（role = 'reading'）。
 * tEnd：世界线记录的终点（读数不能晚于它）；默认 2200。
 */
export function validateReading(input: ReadingInput, tEnd: number = T_END): ValidationResult {
  const errors: string[] = [];
  if (!isQuantity(input.quantity)) {
    return { ok: false, errors: [`不认识的观测量“${input.quantity}”；可选：${OBSERVATION_QUANTITIES.join('、')}`] };
  }
  const q = input.quantity;
  const dist = DISTRIBUTION_BY_QUANTITY[q];
  const v = input.value;
  if (!Number.isFinite(v)) errors.push('读数必须是有限的数');
  else if (dist === 'lognormal' && !(v > 0)) errors.push('这个量的读数必须大于 0');
  else if (q === 'cogShareInUse' && !(v > 0 && v < 1)) errors.push('份额必须在 0 和 1 之间');
  if (!Number.isFinite(input.t)) errors.push('时刻必须是有限的小数年');
  else {
    if (input.t < T0) errors.push('读数早于推演起点（2027-01-01）：这类读数模型起点已经用过，只能作为起点锚，不进入似然');
    if (input.t > tEnd) errors.push(`读数晚于世界线记录的终点 ${tEnd}`);
  }
  if (q === 'horizonDoublingDays' && input.tStart === undefined) errors.push('翻倍时间需要窗口起点（tStart）');
  if (input.tStart !== undefined) {
    if (!Number.isFinite(input.tStart)) errors.push('窗口起点必须是有限的小数年');
    else {
      if (input.tStart < T0) errors.push('窗口起点早于推演起点（2027-01-01）');
      if (Number.isFinite(input.t) && !(input.tStart < input.t)) errors.push('窗口起点必须早于终点');
    }
  }
  const nUnc = (input.ci95 ? 1 : 0) + (input.logSd !== undefined ? 1 : 0) + (input.sd !== undefined ? 1 : 0);
  if (nUnc !== 1) errors.push('不确定度要给且只给一种：95% 区间、对数标准差（正的读数）或标准差（份额）');
  if (input.ci95) {
    const [lo, hi] = input.ci95;
    if (!(Number.isFinite(lo) && Number.isFinite(hi) && lo < hi)) errors.push('95% 区间的下限必须小于上限');
    else if (Number.isFinite(v) && !(lo <= v && v <= hi)) errors.push('读数必须落在自己的 95% 区间里');
    if (dist === 'lognormal' && !(lo > 0)) errors.push('这个量的 95% 区间下限必须大于 0');
    if (Number.isFinite(v) && (lo === v || hi === v)) errors.push('读数不能正好等于区间端点（那一侧的不确定度为 0）');
  }
  if (input.logSd !== undefined && (dist !== 'lognormal' || !(input.logSd > 0))) errors.push('对数标准差只用于正的读数，且必须大于 0');
  if (input.sd !== undefined && (dist !== 'normal' || !(input.sd > 0))) errors.push('标准差只用于份额类读数，且必须大于 0');
  if (errors.length) return { ok: false, errors };
  const obs: Observation = {
    id: `user-${q}-${input.tStart !== undefined ? `${input.tStart}-` : ''}${input.t}`,
    quantity: q, t: input.t, value: v, distribution: dist, role: 'reading',
    label: input.label ?? '用户输入的读数', source: input.source ?? '用户输入', asOf: input.asOf ?? '用户输入',
  };
  if (input.tStart !== undefined) obs.tStart = input.tStart;
  if (input.ci95) obs.ci95 = [input.ci95[0], input.ci95[1]];
  if (input.logSd !== undefined) obs.logSd = input.logSd;
  if (input.sd !== undefined) obs.sd = input.sd;
  return { ok: true, observation: obs };
}
