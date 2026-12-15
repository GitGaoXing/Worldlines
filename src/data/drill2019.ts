/**
 * 回测演练的数据（PLAN.md「现实同步」→「上线前的验收」→ 回测演练）：两条前沿纪录序列、判定标准、运行设定。
 * 这个文件只放数据和两个换算小函数；演练的计算在 src/forecast/drill.ts，命令行在 tools/sync-drill.ts（npm run sync:drill）。
 *
 * 做法：世界线从 2019 年初起跑（回测的起点与 2019 先验），按时间顺序喂入 2019–2026 年的真实读数；每条读数用 t 严格更早的读数加权，
 *   算它在模型预测分布里的分位（PIT），看分位是否大致均匀。检验的是每周现实同步这套做法本身（观测模型、误差链、加权）是否校准。
 *
 * 来源：都是 2026-12-14 从发布者那里下载的原始文件，逐项读过（opened = true），没有用转述的数：
 *   - METR 时间跨度 TH1.1 逐模型结果（METR_TH11_YAML，https://metr.org/time-horizons/ 上有链接）。文件里的单位是分钟，这里存原值、换成小时用。
 *     区间是 95%（METR TH1.1 的说明，METR_TH11_POST）。
 *   - Epoch 能力指数 ECI 分数表（EPOCH_ECI_CSV，页面写“Updated Dec. 14, 2026”）。区间是 90% 可信区间（Epoch 的方法页，2026-11-04 起
 *     是贝叶斯模型，EPOCH_ECI_METHOD），这里按 1.96/1.645 把两侧半宽放大，换成仓库的 95% 口径（ci90ToCi95）。
 * 前沿纪录（frontier record）：读数严格高于发布日期严格更早的所有模型（同一序列、同一任务集；第一款模型算纪录）。同一天发布的互相不比，
 *   可能都被标成纪录；演练里同一天的只留最高的一条（forecast/drill.ts 的 prepareDrillSeries）。下面只列纪录，不列别的模型。
 * 版本：两条序列都是发布者现在公布的数，已按后来的方法重算过，不是当年首发的数（METR：2026-01-29 换 TH1.1、2026-03-03 修正正则化之后的值；
 *   Epoch：2026-11-04 改成贝叶斯模型，整段历史重拟合）。报告里注明这一点（PLAN.md 的判定标准）。
 * 每条读数是一个 Observation（role = 'reading'，version = 任务集或数据版本），外加模型名、发布者、发布日期、数据版本日期和是否打开过原文。
 *   t 与 asOf 都是发布者给的发布日期（与 observations.ts 的起点锚同一口径），vintage 是数据版本（下载日）。
 */

import type { Observation } from '../forecast/calibrate';
import { decimalYear } from './observations';

// ============================================================================
// 来源
// ============================================================================

const METR_TH11_YAML = 'https://metr.org/assets/benchmark_results_1_1.yaml';
const METR_TH11_POST = 'https://metr.org/blog/2026-01-29-time-horizon-1-1/';
const EPOCH_ECI_CSV = 'https://epoch.ai/data/eci_scores.csv';
const EPOCH_ECI_METHOD = 'https://epoch.ai/data/eci-documentation/methodology';

/** 两份原始文件的下载日，也就是这两条序列的数据版本。 */
export const DRILL_DATA_VINTAGE = '2026-12-14';

/** 两条序列的口径版本（Observation.version）：误差链按“观测量 + 版本”分。 */
export const METR_SUITE = 'TH1.1';
export const ECI_VERSION = `ECI@${DRILL_DATA_VINTAGE}`;

// ============================================================================
// 换算
// ============================================================================

/** METR 文件里的时间跨度是分钟。 */
export const MINUTES_PER_HOUR = 60;
/** 标准正态的 95% 与 97.5% 分位数：90% 区间的半宽 = 1.645 σ，95% 区间的半宽 = 1.96 σ（Z975 与 calibrate.ts 的相同，这里另写一份）。 */
export const Z95 = 1.6448536269514722;
export const Z975_DRILL = 1.959963984540054;

/** 90% 区间 → 95% 区间：中心不动，两侧半宽各乘 1.96/1.645（正态误差，ECI 用；不对称的区间两侧分别放大）。 */
export function ci90ToCi95(value: number, ci90: readonly [number, number]): [number, number] {
  const k = Z975_DRILL / Z95;
  return [value - (value - ci90[0]) * k, value + (ci90[1] - value) * k];
}

/**
 * 没有区间的读数（ECI 的两个刻度锚）借相邻两条纪录的 90% 半宽：下侧半宽取两者下侧的平均，上侧取上侧的平均（ECI 是线性刻度，按分数借）。
 */
export function neighbourCi90(value: number, prev: DrillEciRow, next: DrillEciRow): [number, number] {
  if (!prev.ci90 || !next.ci90) throw new Error('neighbourCi90：相邻的纪录也没有区间');
  const lo = ((prev.value - prev.ci90[0]) + (next.value - next.ci90[0])) / 2;
  const hi = ((prev.ci90[1] - prev.value) + (next.ci90[1] - next.value)) / 2;
  return [value - lo, value + hi];
}

// ============================================================================
// 一条读数
// ============================================================================

/** 回测演练的一条读数：Observation 外加出处。 */
export interface DrillReading extends Observation {
  /** 模型名（发布者数据表里的写法）。 */
  model: string;
  developer: string;
  /** 发布者给的发布日期 YYYY-MM-DD（t、asOf 都由它来）。 */
  releaseDate: string;
  /** 数据版本（下载日）：发布者现行的、重算过的版本。 */
  vintage: string;
  /** 原始文件是否打开过、逐项读过。 */
  opened: boolean;
  /** 发布者给的原始区间与置信水平（ci95 由它换算）；没有区间时为 null，ci95 的来历见 note。 */
  ciSource: { level: 0.9 | 0.95; lo: number; hi: number } | null;
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-|-$/g, '');

// ============================================================================
// METR 时间跨度：TH1.1 任务集的前沿纪录
// ============================================================================

/** METR 说 16 小时以上的读数用现有任务集测不准（https://metr.org/time-horizons/，2026-05-08 起的说明）。演练照用，只在报告里标出。 */
export const METR_UNRELIABLE_ABOVE_H = 16;

interface MetrRow {
  /** METR yaml 里的键。 */
  key: string;
  model: string;
  developer: string;
  releaseDate: string;
  /** 50% 时间跨度，分钟（yaml 的 p50_horizon_length.estimate）。 */
  minutes: number;
  /** 95% 区间，分钟（ci_low、ci_high）。 */
  ciMinutes: readonly [number, number];
  /** yaml 里这一项的 benchmark_name：TH1.1 文件里最早三款仍是 TH1.0 的估计（METR 没有重估，在同一个文件里拼接）。 */
  benchmark: 'METR-Horizon-v1.0' | 'METR-Horizon-v1.1';
  role: 'anchor' | 'reading';
  note?: string;
}

const METR_ROWS: readonly MetrRow[] = [
  {
    key: 'gpt2', model: 'GPT-2', developer: 'OpenAI', releaseDate: '2019-02-14', minutes: 0.053778, ciMinutes: [0.009994, 0.141825],
    benchmark: 'METR-Horizon-v1.0', role: 'anchor',
    note: '起点锚：2019 先验的 H0 就是用 GPT-2 定的（backtest2019.ts 的 START_2019.frontierHorizon，METR 论文的 2 秒），不算读数',
  },
  { key: 'davinci_002', model: 'davinci-002 (GPT-3)', developer: 'OpenAI', releaseDate: '2020-05-28', minutes: 0.144057, ciMinutes: [0.093319, 0.221209], benchmark: 'METR-Horizon-v1.0', role: 'reading' },
  { key: 'gpt_3_5_turbo_instruct', model: 'gpt-3.5-turbo-instruct', developer: 'OpenAI', releaseDate: '2022-03-15', minutes: 0.599247, ciMinutes: [0.255148, 1.115905], benchmark: 'METR-Horizon-v1.0', role: 'reading' },
  { key: 'gpt_4', model: 'GPT-4 0314', developer: 'OpenAI', releaseDate: '2023-03-14', minutes: 3.987428, ciMinutes: [1.93292, 7.995283], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  {
    key: 'gpt_4_1106_inspect', model: 'GPT-4 1106', developer: 'OpenAI', releaseDate: '2023-11-06', minutes: 4.044959, ciMinutes: [1.866859, 8.443226], benchmark: 'METR-Horizon-v1.1', role: 'reading',
    note: '比 GPT-4 0314（3.99 分钟）只高 1.4%，远在区间之内，但按定义仍是纪录',
  },
  { key: 'gpt_4o_inspect', model: 'GPT-4o', developer: 'OpenAI', releaseDate: '2024-05-13', minutes: 6.991195, ciMinutes: [4.001482, 12.905741], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'claude_3_5_sonnet_20240620_inspect', model: 'Claude 3.5 Sonnet (Old)', developer: 'Anthropic', releaseDate: '2024-06-20', minutes: 11.395377, ciMinutes: [5.489734, 22.384214], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'o1_preview', model: 'o1-preview', developer: 'OpenAI', releaseDate: '2024-09-12', minutes: 20.326586, ciMinutes: [11.716193, 33.379877], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  {
    key: 'claude_3_5_sonnet_20241022_inspect', model: 'Claude 3.5 Sonnet (New)', developer: 'Anthropic', releaseDate: '2024-10-22', minutes: 20.522872, ciMinutes: [10.144026, 40.82028], benchmark: 'METR-Horizon-v1.1', role: 'reading',
    note: '比 o1-preview（20.33 分钟）只高 1%，远在区间之内，但按定义仍是纪录',
  },
  { key: 'o1_inspect', model: 'o1', developer: 'OpenAI', releaseDate: '2024-12-05', minutes: 38.831588, ciMinutes: [21.164512, 64.95249], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'claude_3_7_sonnet_inspect', model: 'Claude 3.7 Sonnet', developer: 'Anthropic', releaseDate: '2025-02-24', minutes: 60.388937, ciMinutes: [33.006168, 104.226017], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'o3_inspect', model: 'o3', developer: 'OpenAI', releaseDate: '2025-04-16', minutes: 119.732634, ciMinutes: [74.615398, 190.943818], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'gpt_5_2025_08_07_inspect', model: 'GPT-5', developer: 'OpenAI', releaseDate: '2025-08-07', minutes: 203.012577, ciMinutes: [112.641357, 405.551565], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'gemini_3_pro', model: 'Gemini 3 Pro', developer: 'Google DeepMind', releaseDate: '2025-11-18', minutes: 224.325884, ciMinutes: [139.565157, 379.235434], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'claude_opus_4_5_inspect', model: 'Claude Opus 4.5', developer: 'Anthropic', releaseDate: '2025-11-24', minutes: 292.994594, ciMinutes: [161.717714, 623.704698], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'gpt_5_2', model: 'GPT-5.2', developer: 'OpenAI', releaseDate: '2025-12-11', minutes: 352.249302, ciMinutes: [198.067494, 815.177445], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  { key: 'claude_opus_4_6_inspect', model: 'Claude Opus 4.6', developer: 'Anthropic', releaseDate: '2026-02-05', minutes: 718.80683, ciMinutes: [316.685725, 3633.786163], benchmark: 'METR-Horizon-v1.1', role: 'reading' },
  {
    key: 'claude_mythos_preview_early_inspect', model: 'Claude Mythos Preview (early)', developer: 'Anthropic', releaseDate: '2026-04-07',
    minutes: 1044.780145, ciMinutes: [508.876789, 3304.261235], benchmark: 'METR-Horizon-v1.1', role: 'reading',
    note: `17.4 小时，在 METR 说测不准的 ${METR_UNRELIABLE_ABOVE_H} 小时以上；照用，报告里标出（METR 自己拟合翻倍时间时剔除了中心值超过 16 小时的点）`,
  },
];

function metrReading(r: MetrRow): DrillReading {
  const h = (m: number): number => m / MINUTES_PER_HOUR;
  const base = r.benchmark === 'METR-Horizon-v1.0' ? 'TH1.1 文件里仍是 TH1.0 的估计（METR 没有重估这款）' : 'TH1.1 的估计';
  return {
    id: `drill-metr-${slug(r.key)}`, quantity: 'horizonHours', t: decimalYear(r.releaseDate), value: h(r.minutes),
    ci95: [h(r.ciMinutes[0]), h(r.ciMinutes[1])], distribution: 'lognormal', version: METR_SUITE, role: r.role,
    label: `METR 50% 时间跨度：${r.model}（${r.developer}）`, source: METR_TH11_YAML, asOf: r.releaseDate,
    note: `yaml 键 ${r.key}，${r.minutes} 分钟（95% 区间 ${r.ciMinutes[0]}–${r.ciMinutes[1]}，区间口径见 ${METR_TH11_POST}）；${base}`
      + `；METR 自己的 is_sota 也是 true${r.note ? `；${r.note}` : ''}`,
    model: r.model, developer: r.developer, releaseDate: r.releaseDate, vintage: DRILL_DATA_VINTAGE, opened: true,
    ciSource: { level: 0.95, lo: h(r.ciMinutes[0]), hi: h(r.ciMinutes[1]) },
  };
}

/** METR TH1.1 的前沿纪录（含起点锚 GPT-2），按发布日期排。 */
export const METR_TH11_RECORDS: readonly DrillReading[] = METR_ROWS.map(metrReading);

// ============================================================================
// Epoch 能力指数：前沿纪录
// ============================================================================

/** ECI 的一行原始数据（neighbourCi90 也用）。 */
export interface DrillEciRow {
  model: string;
  developer: string;
  releaseDate: string;
  /** ECI，分。 */
  value: number;
  /** 90% 可信区间（eci_ci_low、eci_ci_high）；两个刻度锚没有，为 null。 */
  ci90: readonly [number, number] | null;
  role: 'anchor' | 'reading';
  note?: string;
}

const eciRow = (model: string, developer: string, releaseDate: string, value: number, ci90: readonly [number, number] | null,
  role: 'anchor' | 'reading' = 'reading', note?: string): DrillEciRow => ({ model, developer, releaseDate, value, ci90, role, note });

const SAME_DAY = '同一天发布的几款都被标成纪录（同一天的互相不比），演练里只留最高的一条';
const LLAMA_NOTE = 'CSV 里最早的一批模型（2023-02-24 之前没有任何模型），是“序列第一条”造成的纪录，不代表当天真正的前沿';

// 两个刻度锚（Claude 3.5 Sonnet = 130、GPT-5 = 150）的相邻纪录：区间借它们的（neighbourCi90）。
const GPT_4O_MAY_2024 = eciRow('GPT-4o (May 2024)', 'OpenAI', '2024-05-13', 128.12, [125.42, 130.61]);
const O1_MINI = eciRow('o1-mini', 'OpenAI', '2024-09-12', 135.31, [133.14, 137.29], 'reading', SAME_DAY);
const O3_PRO = eciRow('o3-pro', 'OpenAI', '2025-06-10', 147.41, [145.55, 149.26]);
const GPT_5_PRO = eciRow('GPT-5 Pro', 'OpenAI', '2025-10-07', 151.4, [149.51, 153.42]);

const SCALE_ANCHOR_NOTE = (prev: DrillEciRow, next: DrillEciRow): string =>
  `ECI 的刻度锚（Claude 3.5 Sonnet = 130、GPT-5 = 150 是定义），表里没有区间；按相邻两条纪录（${prev.model}、${next.model}）90% 区间两侧半宽的平均借一个`;

const ECI_ROWS: readonly DrillEciRow[] = [
  eciRow('LLaMA-65B', 'Meta AI', '2023-02-24', 102.01, [93.9, 109.1], 'anchor',
    `${LLAMA_NOTE}。演练用它做 ECI 换算的锚（ECI(t) = ECI(锚) + 每次翻倍的分数 × log2(H(t)/H(锚))），不算读数`),
  eciRow('LLaMA-33B', 'Meta AI', '2023-02-24', 97.03, [87.77, 104.89], 'reading', `${LLAMA_NOTE}；${SAME_DAY}`),
  eciRow('LLaMA-13B', 'Meta AI', '2023-02-24', 86.06, [74.79, 96.09], 'reading', `${LLAMA_NOTE}；${SAME_DAY}`),
  eciRow('LLaMA-7B', 'Meta AI', '2023-02-24', 78.35, [65.12, 89.84], 'reading', `${LLAMA_NOTE}；${SAME_DAY}`),
  eciRow('GPT-4 (Mar 2023)', 'OpenAI', '2023-03-14', 121.58, [117.85, 124.9]),
  eciRow('GPT-4 Turbo (Nov 2023)', 'OpenAI', '2024-01-25', 124.84, [121.62, 127.74], 'reading', `发布日期按 Epoch 表里的 2024-01-25；${SAME_DAY}`),
  eciRow('Claude 3 Opus', 'Anthropic', '2024-02-29', 125.69, [122.76, 128.31], 'reading', SAME_DAY),
  eciRow('GPT-4 Turbo (Apr 2024)', 'OpenAI', '2024-04-09', 125.91, [122.89, 128.53]),
  GPT_4O_MAY_2024,
  eciRow('Claude 3.5 Sonnet', 'Anthropic', '2024-06-20', 130, null, 'reading', SCALE_ANCHOR_NOTE(GPT_4O_MAY_2024, O1_MINI)),
  O1_MINI,
  eciRow('o1-preview', 'OpenAI', '2024-09-12', 133.51, [131.09, 135.81], 'reading', SAME_DAY),
  eciRow('o1', 'OpenAI', '2024-12-17', 141.23, [139.57, 142.81]),
  eciRow('Gemini 2.5 Pro (Mar 2025)', 'Google DeepMind', '2025-03-31', 144.03, [142.13, 145.99]),
  eciRow('o3', 'OpenAI', '2025-04-16', 147.03, [145.59, 148.49], 'reading', SAME_DAY),
  eciRow('o4-mini', 'OpenAI', '2025-04-16', 145.3, [143.77, 146.82], 'reading', SAME_DAY),
  O3_PRO,
  eciRow('GPT-5', 'OpenAI', '2025-08-07', 150, null, 'reading', SCALE_ANCHOR_NOTE(O3_PRO, GPT_5_PRO)),
  GPT_5_PRO,
  eciRow('Gemini 3 Pro', 'Google DeepMind', '2025-11-18', 152.99, [151.4, 154.8]),
  eciRow('GPT-5.2 Pro', 'OpenAI', '2025-12-11', 157.34, [155.13, 159.72], 'reading', SAME_DAY),
  eciRow('GPT-5.2', 'OpenAI', '2025-12-11', 154.49, [152.93, 156.21], 'reading', SAME_DAY),
  eciRow('GPT-5.4 Pro', 'OpenAI', '2026-03-05', 160.17, [157.84, 162.75], 'reading', SAME_DAY),
  eciRow('GPT-5.4', 'OpenAI', '2026-03-05', 157.75, [156.04, 159.68], 'reading', SAME_DAY),
  eciRow('GPT-5.5 Pro', 'OpenAI', '2026-04-23', 162.65, [160.05, 165.63]),
  eciRow('Claude Fable 5', 'Anthropic', '2026-06-09', 163.76, [161.51, 166.37]),
  eciRow('Claude Opus 5', 'Anthropic', '2026-07-24', 164.16, [161.92, 166.81]),
  eciRow('Claude Fable 5.1', 'Anthropic', '2026-09-01', 166.37, [163.97, 169.13]),
  eciRow('GPT-6 Astra', 'OpenAI', '2026-09-03', 168.5, [165.84, 171.53]),
  eciRow('Claude Fable 5.2', 'Anthropic', '2026-11-09', 172.35, [169.23, 175.91]),
];

/** 刻度锚借的区间：ECI_ROWS 里 ci90 为 null 的两条，各自的相邻纪录。 */
const SCALE_ANCHOR_NEIGHBOURS: Readonly<Record<string, readonly [DrillEciRow, DrillEciRow]>> = {
  'Claude 3.5 Sonnet': [GPT_4O_MAY_2024, O1_MINI],
  'GPT-5': [O3_PRO, GPT_5_PRO],
};

function eciReading(r: DrillEciRow): DrillReading {
  let ci90 = r.ci90;
  if (!ci90) {
    const nb = SCALE_ANCHOR_NEIGHBOURS[r.model];
    if (!nb) throw new Error(`ECI 读数 ${r.model} 没有区间，也没有登记相邻纪录`);
    ci90 = neighbourCi90(r.value, nb[0], nb[1]);
  }
  return {
    id: `drill-eci-${slug(r.model)}`, quantity: 'eciFrontier', t: decimalYear(r.releaseDate), value: r.value,
    ci95: ci90ToCi95(r.value, ci90), distribution: 'normal', version: ECI_VERSION, role: r.role,
    label: `Epoch 能力指数：${r.model}（${r.developer}）`, source: EPOCH_ECI_CSV, asOf: r.releaseDate,
    note: `${r.ci90 ? `90% 可信区间 ${r.ci90[0]}–${r.ci90[1]}（口径见 ${EPOCH_ECI_METHOD}），按 1.96/1.645 换成 95%` : '没有区间'}`
      + `${r.note ? `；${r.note}` : ''}`,
    model: r.model, developer: r.developer, releaseDate: r.releaseDate, vintage: DRILL_DATA_VINTAGE, opened: true,
    ciSource: r.ci90 ? { level: 0.9, lo: r.ci90[0], hi: r.ci90[1] } : null,
  };
}

/** Epoch ECI 的前沿纪录（含换算锚 LLaMA-65B 和同一天的几款 LLaMA），按发布日期排，同一天的按分数从高到低。 */
export const ECI_RECORDS: readonly DrillReading[] = ECI_ROWS.map(eciReading);

// ============================================================================
// 两条序列
// ============================================================================

export interface DrillSeriesSpec {
  id: 'metr' | 'eci';
  label: string;
  quantity: 'horizonHours' | 'eciFrontier';
  version: string;
  records: readonly DrillReading[];
  /**
   * 模型读数怎么来：
   * - horizon：时间跨度本身，H(t)。
   * - eciAnchored：ECI(t) = ECI(t_a) + 每次翻倍的分数 × log2(H(t)/H(t_a))，t_a 是这条序列唯一的锚（合并同一天之后 role = anchor 的那条）。
   *   推演用的换算锚在 2026-11 的 ECI_FRONTIER_START 上，放进 2023 年会把后来的事实泄进去，所以演练改锚在序列的第一条纪录上。
   */
  mapping: 'horizon' | 'eciAnchored';
}

export const DRILL_SERIES: readonly DrillSeriesSpec[] = [
  { id: 'metr', label: 'METR 时间跨度（TH1.1 任务集）的前沿纪录', quantity: 'horizonHours', version: METR_SUITE, records: METR_TH11_RECORDS, mapping: 'horizon' },
  { id: 'eci', label: 'Epoch 能力指数（ECI）的前沿纪录', quantity: 'eciFrontier', version: ECI_VERSION, records: ECI_RECORDS, mapping: 'eciAnchored' },
];

// ============================================================================
// 判定标准与运行设定（2026-12-14 定，第一次运行之前写死；不为了通过而改）
// ============================================================================

/**
 * 判定（PLAN.md「现实同步」→「上线前的验收」→ 回测演练）。每条序列的分位个数记作 n，两条都要满足：
 *   与均匀分布的 KS 距离 D < ksCoef/√n（5% 水平的渐近临界值）；
 *   落在 80% 区间之外（分位 < 0.1 或 > 0.9，forecast/sync.ts 的 PIT_REVIEW_LO / PIT_REVIEW_HI）的条数 ≤ Binomial(n, outsideProb) 的
 *   outsideQuantile 分位（满足 P(X ≤ k) ≥ outsideQuantile 的最小 k）。
 * 读数之间相关，两个检验偏宽松，结果照列。没过就触发一次世界模型审核，不调参数、不换种子、不改判定。
 */
export const DRILL_CRITERIA = {
  ksCoef: 1.36,
  outsideProb: 0.2,
  outsideQuantile: 0.95,
  decided: '2026-12-14',
} as const;

/** 世界线条数：与推演报告页同一组的 5,000 条（准确优先，PLAN.md）；不为了通过而改。 */
export const DRILL_RUNS = 5000;
/** 种子：与 npm run backtest 的默认种子相同（tools/backtest.ts），所以前 2,000 条与回测的 2,000 条是同一组参数。 */
export const DRILL_SEED = 20190101;
