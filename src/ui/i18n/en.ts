// en.ts — 按键查的英文名称。中文正本在 labels.ts、config.ts、data/priors.ts、forecast/calibrate.ts、forecast/events.ts。
// 加了新的键而这里没有英文时 tests/i18n.test.ts 会失败。

import { CATS } from '../../data/priors';

export const CAT_EN: Record<string, string> = {
  remoteRoutine: 'Remote routine cognitive',
  remoteLongHorizon: 'Remote long-horizon cognitive',
  inPersonRelational: 'In-person and relational',
  licensedAccountable: 'Licensed and accountable',
  physStructured: 'Structured physical',
  physUnstructured: 'Unstructured physical',
};

export interface MilestoneEn { name: string; short: string; desc: string }

export const MILESTONES_EN: Record<string, MilestoneEn> = {
  AR: { name: 'AI research automation', short: 'AI R&D automated', desc: 'AI can do every task in AI research' },
  AGI: { name: 'Full cognitive ability (AGI)', short: 'AGI', desc: 'AI can do all cognitive work that can be done remotely' },
  ROB: { name: 'General-purpose robots', short: 'General robots', desc: 'Robots can do unstructured physical work' },
  ASI: { name: 'Superintelligence (ASI)', short: 'ASI', desc: '3 more orders of magnitude of effective compute than AGI' },
  ROUTINE50: {
    name: 'Half of remote routine work displaced', short: 'Routine work, half',
    desc: 'More than half of work such as coding, paperwork, data analysis and customer support is actually being done by AI. This does not have to wait for AGI',
  },
  COG50: {
    name: 'Half of all cognitive work displaced', short: 'Cognitive work, half',
    desc: 'More than half of the four kinds of cognitive work, weighted by wages, is actually being done by AI. Between “can do” and “in use” lie deployment lag and diffusion (slow start, faster later)',
  },
  COG90: {
    name: '90% of cognitive work displaced', short: 'Cognitive work, 90%',
    desc: '90% of the four kinds of cognitive work, weighted by wages, is actually being done by AI',
  },
  PHYS50: {
    name: 'Half of physical work displaced', short: 'Physical work, half',
    desc: 'More than half of the two kinds of physical work, weighted by wages. Limited by the number of robots, and so by the industrial doubling time (tier D)',
  },
  GWP10: { name: 'World output growing faster than 10% a year', short: 'Growth > 10%', desc: 'About 3% today; the smoothed annual growth rate passes 10%' },
  GWP30: {
    name: 'World output growing faster than 30% a year', short: 'Growth > 30%',
    desc: 'The model stops here. Numbers beyond this ignore the energy and material limits on the ground and should not be quoted',
  },
  ROBOT1B: {
    name: '1 billion general-purpose robots', short: '1 billion robots',
    desc: 'Starts from about 120,000. How fast the stock doubles once robots build robots is speculation',
  },
  P1TW: { name: 'AI power use above 1 TW', short: 'AI power 1 TW', desc: 'About 35 GW at the end of 2026. Power is a tail risk, not the median bottleneck' },
  K1: {
    name: 'Kardashev K = 1', short: 'K = 1',
    desc: 'Power used beyond the ground reaches 10¹⁶ W. Set only by the doubling time of space industry; an order-of-magnitude estimate',
  },
  K2: { name: 'Kardashev K = 2', short: 'K = 2', desc: '10²⁶ W, about a quarter of the Sun’s output; an order-of-magnitude estimate' },
  ...Object.fromEntries(CATS.map((c, i) => {
    const name = CAT_EN[c.key] ?? c.key;
    return [`C${i}`, {
      name: `${name}: half displaced`, short: name,
      desc: `More than half of this work is actually being done by ${c.phys ? 'robots' : 'AI'} (wage share ${Math.round(c.w * 100)}%)`,
    }];
  })),
};

/** 参数名称；symbol 只在中文符号是汉字时才写。 */
export const PARAMS_EN: Record<string, { label: string; symbol?: string }> = {
  H0: { label: 'Time horizon at the start' },
  kappa: { label: 'Time horizon gained per order of magnitude of effective compute (both in OOM)' },
  H_AR: { label: 'Time horizon needed to automate AI research (unused since v1.4)' },
  v: { label: 'Research automation slope v' },
  lamAL: { label: 'Mapping of the AL4+ share λ_AL (observations only)' },
  stall: { label: 'Wall scenario: multiplier on the AR threshold', symbol: 'wall' },
  dAGI: { label: 'Gap from AR to AGI' },
  dROB: { label: 'Gap from AGI to general-purpose robots' },
  dASI: { label: 'Definition of ASI: orders of magnitude above AGI' },
  gS0: { label: 'Software efficiency progress without AI help' },
  aL: { label: 'Labor exponent in research input α_L' },
  aX: { label: 'Experiment-compute exponent in research input α_X' },
  sigR: { label: 'Elasticity of substitution between labor and experiment compute in research σ_R' },
  aR0: { label: 'Research tasks already automated at the start' },
  nu: { label: 'Number of AI researchers at AR' },
  Smax: { label: 'Room left for software efficiency' },
  gK0: { label: 'Growth of compute demand at the start' },
  gKinf: { label: 'Long-run growth of compute demand' },
  psiMax: { label: 'Cap on the replacement value of AI hardware as a share of world output (baseline)' },
  gEff0: { label: 'Progress in compute per watt' },
  effMax: { label: 'Room left for compute per watt' },
  b0: { label: 'AI power that can be added per year at the start' },
  gB: { label: 'Annual growth factor of power construction' },
  tauDep: { label: 'Deployment lag' },
  depTheta: { label: 'Share of spontaneous adoption in cognitive deployment θ' },
  Tind: { label: 'Industrial doubling time once the loop closes' },
  Tfloor: { label: 'Floor on the industrial doubling time' },
  gRob: { label: 'Annual growth factor of robot output before the loop closes' },
  prod0: { label: 'Annual output of general-purpose robots at the start', symbol: 'robots per year' },
  sigma: { label: 'Elasticity of substitution between cognitive and physical output' },
  Tsp: { label: 'Doubling time of space industry' },
  winter: { label: 'Investment winter (only before AR)', symbol: 'winter' },
  winterStart: { label: 'Start of the winter', symbol: 'winter start' },
  winterLen: { label: 'Length of the winter', symbol: 'winter length' },
  gov: { label: 'Regulatory slowdown close to AR', symbol: 'regulation' },
  govLen: { label: 'Length of the regulatory slowdown', symbol: 'regulation length' },
};

/** 单位（先验表和观测量里用到的中文单位）。查不到的原样显示（h、GW、OOM…）。 */
export const UNITS_EN: Record<string, string> = {
  '年': 'years', '天': 'days', '小时': 'hours', '分': 'points', '倍': '×', '份额': 'share', '开关': 'switch',
  'OOM/年': 'OOM/year', '×/年': '×/year', 'GW/年': 'GW/year', '台': 'units', '台/年': 'units/year', '美元/年': 'USD/year',
  '× 人类研究队伍': '× human research staff', '占世界年产出的比例': 'share of annual world output',
};

export const QUANTITIES_EN: Record<string, string> = {
  horizonHours: 'Time horizon',
  horizonDoublingDays: 'Time horizon doubling time',
  eciFrontier: 'Frontier capability index (Epoch ECI)',
  aiPowerGW: 'AI power use',
  cogShareInUse: 'Share of cognitive work displaced',
  researchSpeedup: 'Research speedup',
  robotShipmentsPerYear: 'General-purpose robots shipped per year',
  labRevenueUSDPerYear: 'Annualized revenue of the leading labs (OpenAI + Anthropic)',
  anthropicAL4Share: 'AL4+ share in Anthropic’s R&D automation index',
  anthropicAECI: 'Anthropic’s internal capability index (AECI)',
};

export const EVENT_KINDS_EN: Record<string, string> = {
  winterStart: 'Investment winter begins', winterEnd: 'Investment winter ends', govStart: 'Regulatory slowdown begins',
  AR: 'AI R&D automated', AGI: 'Artificial general intelligence', COG50: 'More than half of cognitive work done by AI',
};

export const SENS_LABELS_EN: Record<string, string> = { AR: 'AI R&D', COG50: 'Cognitive', ASI: 'ASI', PHYS50: 'Physical' };

export const SIGNPOSTS_EN: Record<string, { label: string; hint?: string }> = {
  dblDays2027: {
    label: 'Days for the time horizon to double during 2027',
    hint: 'The most telling one. Look at METR’s evaluation reports and at the METR measurements in the labs’ system cards (METR’s time horizon page is no longer actively updated since September 2026). The table assumes labs keep their current release pace; if they hold back their strongest models, the doubling time measured on public models will be longer',
  },
  h2027: {
    label: 'Time horizon at the end of 2027',
    hint: 'The table shows public models at an unchanged release pace. If labs hold models back, public readings will be lower (about 80% of the table by our default judgment); models inside the labs are about 50% higher',
  },
  h2028: { label: 'Time horizon at the end of 2028', hint: 'As above; if models are held back, public readings are about 70% of the table by our default judgment' },
  softOOM2027: { label: 'Software efficiency progress in 2027' },
  cog2028: { label: 'Share of cognitive work displaced at the start of 2028', hint: 'There are no direct statistics; revenue from AI services can serve as a proxy' },
  cog2030: { label: 'Share of cognitive work displaced at the start of 2030' },
  power2028: { label: 'AI power use at the start of 2028' },
  power2030: { label: 'AI power use at the start of 2030', hint: 'The three groups barely differ, so this is not a useful signpost before 2030' },
};

export const SIGNPOST_GROUPS_EN: Record<string, string> = {
  '全部': 'All worldlines',
  'AR ≤ 2029': 'AR by the end of 2029',
  'AR 2030–2032': 'AR in 2030–2032',
  'AR ≥ 2033': 'AR in 2033 or later',
};

export const PRESETS_EN: Record<string, string> = {
  average: 'Average of all work (by wage share)',
  office: 'Example: remote knowledge work',
  clinical: 'Example: licensed in-person service',
  factory: 'Example: factory and warehouse',
};

/**
 * 模型代码（observations.ts 的校验、calibrate.ts 与 events.ts 的跳过原因）给出的中文说明 → 英文。
 * 那边的文字是命令行报告也在用的正本，所以在这里按句式对照；对不上的给一句通用说明并附原文。
 */
const MESSAGES_EN: readonly [RegExp, string][] = [
  [/^不认识的观测量“(.*)”.*$/, 'Unknown quantity “$1”'],
  [/^读数必须是有限的数$/, 'The reading must be a finite number'],
  [/^这个量的读数必须大于 0$/, 'The reading must be greater than 0'],
  [/^份额必须在 0 和 1 之间$/, 'The share must be between 0% and 100%'],
  [/^能力指数必须大于 0$/, 'The capability index must be greater than 0'],
  [/^时刻必须是有限的小数年$/, 'The date is not valid'],
  [/^读数早于推演起点.*$/, 'The reading is dated before the start of the forecast (2027-01-01). The model’s starting point already uses such readings, so it cannot be used as an update'],
  [/^读数晚于世界线记录的终点 (.*)$/, 'The reading is dated after the worldlines end ($1)'],
  [/^翻倍时间需要窗口起点.*$/, 'A doubling time needs a window start date'],
  [/^窗口起点必须是有限的小数年$/, 'The window start date is not valid'],
  [/^窗口起点早于推演起点.*$/, 'The window starts before the start of the forecast (2027-01-01)'],
  [/^窗口起点必须早于终点$/, 'The window must start before it ends'],
  [/^不确定度要给且只给一种.*$/, 'Give exactly one kind of uncertainty: a 95% interval or a standard deviation'],
  [/^95% 区间的下限必须小于上限$/, 'The lower end of the 95% interval must be below the upper end'],
  [/^读数必须落在自己的 95% 区间里$/, 'The reading must lie inside its own 95% interval'],
  [/^这个量的 95% 区间下限必须大于 0$/, 'The lower end of the 95% interval must be greater than 0'],
  [/^份额的 95% 区间必须在 0 和 1 之间$/, 'The 95% interval of the share must be between 0% and 100%'],
  [/^读数不能正好等于区间端点.*$/, 'The reading cannot equal an end of its interval (that would mean no uncertainty on that side)'],
  [/^对数标准差只用于.*$/, 'A log standard deviation is only for positive readings and must be greater than 0'],
  [/^标准差只用于.*$/, 'A standard deviation is only for shares and the capability index and must be greater than 0'],
  [/^logit 标准差只用于.*$/, 'A logit standard deviation is only for the AL4+ share and must be greater than 0'],
  [/^只有前沿能力读数.*$/, 'Only frontier capability readings distinguish public from internal'],
  [/^frontier 只能是.*$/, 'The frontier must be public or internal'],
  [/^(Anthropic 内部能力指数（AECI）|AECI )还没有登记锚点.*$/, 'No anchor has been registered yet for Anthropic’s internal capability index (AECI)'],
  [/^收入读数只用最新一条.*$/, 'only the latest revenue reading counts (they share the drift in revenue per share, so older ones add no independent information)'],
  [/^与 (\S+) 是同一信息.*$/, 'same information as $1 (same quantity, version, frontier and date); only the first one counts'],
  [/^起点锚：.*$/, 'the model’s starting point already uses it'],
  [/^早于推演起点 2027-01-01$/, 'dated before the start of the forecast (2027-01-01)'],
  [/^早于世界线记录的起点 (.*)$/, 'dated before the worldlines begin ($1)'],
  [/^晚于世界线记录的终点$/, 'dated after the worldlines end'],
  [/^AL4\+ 读数的指数版本.*$/, 'this AL4+ reading uses a different index version from the anchor'],
  [/^AECI 读数的方法版本.*$/, 'this AECI reading uses a different method version from the anchor'],
  [/^校验没过：.*$/, 'the event record did not pass validation'],
  [/^同一种事件已经有一件.*$/, 'an event of this kind is already recorded; only the first one counts'],
  [/^寒冬结束只在.*$/, 'the end of a winter only counts once its start is recorded too'],
  [/^寒冬结束早于寒冬开始$/, 'the winter ends before it begins'],
];

export function messageEn(zh: string): string {
  for (const [re, en] of MESSAGES_EN) if (re.test(zh)) return zh.replace(re, en);
  return /\p{Script=Han}/u.test(zh) ? `details available in Chinese only: ${zh}` : zh;
}
