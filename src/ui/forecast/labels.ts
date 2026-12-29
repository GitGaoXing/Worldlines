// labels.ts — 推演报告里的名称与一句话说明。中文措辞取自 WORLD_MODEL.md；英文在 i18n/en.ts，由下面的取名函数按当前语言选。
// 参数名称从 src/data/priors.ts 的 PRIORS 只读引用，这里只补符号写法。

import { CATS, PRIORS } from '../../data/priors';
import { QUANTITY_LABELS, type Observation, type ObservationQuantity } from '../../forecast/calibrate';
import { EVENT_KIND_LABELS } from '../../forecast/events';
import type { RealEvent, RealEventKind } from '../../data/observations';
import type { Tier } from '../charts/types';
import { getLang, t } from '../i18n/lang';
import {
  CAT_EN, EVENT_KINDS_EN, MILESTONES_EN, PARAMS_EN, QUANTITIES_EN, SENS_LABELS_EN, SIGNPOSTS_EN, SIGNPOST_GROUPS_EN, UNITS_EN, messageEn,
} from '../i18n/en';

export type MilestoneGroup = 'core' | 'work' | 'economy' | 'space' | 'category';

export interface MilestoneInfo {
  /** 完整中文名。 */
  name: string;
  /** 表格和小地方用的短名。 */
  short: string;
  /** 一句话说明。 */
  desc: string;
  /**
   * 决定这个里程碑的参数里证据最弱的一级。认知侧由 A–C 级参数决定，可以当情景分布读；
   * 依赖工业倍增和太空段的是 D 级，只是量级估计（PLAN.md「两种模式」证据分级）。
   */
  tier: Tier;
  group: MilestoneGroup;
  /** 认知类还是体力类（决定颜色）；不属于两者时省略。 */
  role?: 'cog' | 'phys';
}

const BASE: Record<string, MilestoneInfo> = {
  AR: { name: 'AI 研究自动化', short: '研发自动化', desc: 'AI 研究的全部任务可由 AI 完成', tier: 'C', group: 'core' },
  AGI: { name: '认知全能（AGI）', short: 'AGI', desc: '可远程完成的认知工作全部可由 AI 完成', tier: 'C', group: 'core' },
  ROB: { name: '通用机器人', short: '通用机器人', desc: '非结构化体力工作可由机器人完成', tier: 'C', group: 'core' },
  ASI: { name: '超级智能（ASI）', short: 'ASI', desc: '比 AGI 再多 3 个量级的有效算力', tier: 'C', group: 'core' },
  ROUTINE50: {
    name: '远程常规工作过半已替代', short: '常规工作过半', group: 'work', tier: 'C', role: 'cog',
    desc: '写代码、文书、数据分析、客服这类工作，一半以上已实际由 AI 在做；它不需要等 AGI',
  },
  COG50: {
    name: '全部认知工作过半已替代', short: '认知工作过半', group: 'work', tier: 'C', role: 'cog',
    desc: '四类认知工作按工资加权，一半以上已实际由 AI 在做；能做和在用之间隔着部署时滞和扩散（起步慢、后段快）',
  },
  COG90: {
    name: '认知工作九成已替代', short: '认知工作九成', group: 'work', tier: 'C', role: 'cog',
    desc: '四类认知工作按工资加权，九成已实际由 AI 在做',
  },
  PHYS50: {
    name: '体力工作过半已替代', short: '体力工作过半', group: 'work', tier: 'D', role: 'phys',
    desc: '两类体力工作按工资加权过半；卡在机器人数量上，取决于工业倍增时间（D 级）',
  },
  GWP10: { name: '世界产出年增速超过 10%', short: '增速 > 10%', desc: '今天约 3%；平滑后的年增速越过 10%', tier: 'C', group: 'economy' },
  GWP30: {
    name: '世界产出年增速超过 30%', short: '增速 > 30%', group: 'economy', tier: 'C',
    desc: '模型只算到这里；之后的数字没有接地面的能量和物料约束，不能引用',
  },
  ROBOT1B: {
    name: '通用机器人存量 10 亿台', short: '机器人 10 亿台', group: 'economy', tier: 'D', role: 'phys',
    desc: '起点约 12 万台；机器人开始造机器人之后的倍增速度是推测',
  },
  P1TW: { name: 'AI 用电超过 1 TW', short: 'AI 用电 1 TW', desc: '2026 年底约 35 GW；电力是尾部风险，不是中位瓶颈', tier: 'C', group: 'economy' },
  K1: {
    name: '卡尔达舍夫 K = 1', short: 'K = 1', group: 'space', tier: 'D',
    desc: '地面之外的功率达到 10¹⁶ W；只由太空工业倍增时间决定，是量级估计',
  },
  K2: {
    name: '卡尔达舍夫 K = 2', short: 'K = 2', group: 'space', tier: 'D',
    desc: '10²⁶ W，约为太阳输出的四分之一；量级估计',
  },
};

/** C0–C5：六类工作各自过半已替代，名称取自 CATS。 */
const CATEGORY_MS: Record<string, MilestoneInfo> = Object.fromEntries(
  CATS.map((c, i) => [
    `C${i}`,
    {
      name: `${c.label}过半已替代`,
      short: c.label,
      desc: `${c.label}工作一半以上已实际由${c.phys ? '机器人' : ' AI '}在做（工资份额 ${Math.round(c.w * 100)}%）`,
      tier: c.phys ? 'D' : 'C',
      group: 'category',
      role: c.phys ? 'phys' : 'cog',
    } satisfies MilestoneInfo,
  ]),
);

export const MILESTONES: Record<string, MilestoneInfo> = { ...BASE, ...CATEGORY_MS };

export function milestoneInfo(key: string): MilestoneInfo {
  const zh = MILESTONES[key] ?? { name: key, short: key, desc: '', tier: 'C', group: 'core' };
  return getLang() === 'en' ? { ...zh, ...MILESTONES_EN[key] } : zh;
}

/**
 * 参数的符号写法（报告里放在中文名下方）。键可以比先验表多或少（例如 tauK 正被 psiMax 取代）：
 * 查不到的键直接显示键名；名称、单位、证据等级一律从 PRIORS 读。
 */
const PARAM_SYMBOLS: Record<string, string> = {
  H0: 'H₀', kappa: 'κ', H_AR: 'H_AR', v: 'v', lamAL: 'λ_AL', stall: '撞墙', dAGI: 'Δ_AGI', dROB: 'Δ_ROB', dASI: 'Δ_ASI',
  gS0: 'g_S0', aL: 'α_L', aX: 'α_X', sigR: 'σ_R', aR0: 'a_R0', nu: 'ν', Smax: 'S_max',
  gK0: 'g_K0', gKinf: 'g_K∞', tauK: 'τ_K', psiMax: 'ψ_max', gEff0: 'g_η', effMax: 'η_max', b0: 'b₀', gB: 'γ_b',
  tauDep: 'τ', depTheta: 'θ', Tind: 'T_ind', Tfloor: 'T_floor', gRob: 'γ_rob', prod0: '机器人年产量', sigma: 'σ_Y', Tsp: 'T_sp',
  winter: '寒冬', winterStart: '寒冬开始', winterLen: '寒冬时长', gov: '监管', govLen: '监管时长',
};

export interface ParamInfo {
  label: string;
  symbol: string;
  tier: Tier | null;
  unit: string;
}

const PRIOR_BY_KEY = new Map(PRIORS.map((p) => [p.key as string, p]));

export function paramInfo(key: string): ParamInfo {
  const p = PRIOR_BY_KEY.get(key);
  const en = getLang() === 'en' ? PARAMS_EN[key] : undefined;
  return {
    label: en?.label ?? p?.label ?? key,
    symbol: en?.symbol ?? PARAM_SYMBOLS[key] ?? key,
    tier: p?.tier ?? null,
    unit: unitText(p?.unit ?? ''),
  };
}

/** 单位的写法（先验表和观测量的单位是中文）。 */
export const unitText = (unit: string): string => t(unit, UNITS_EN[unit] ?? unit);
/** 六类工作的名称。 */
export const catLabel = (c: { key: string; label: string }): string => t(c.label, CAT_EN[c.key] ?? c.label);
export const quantityLabel = (q: ObservationQuantity): string => t(QUANTITY_LABELS[q].label, QUANTITIES_EN[q]);
export const eventKindLabel = (k: RealEventKind): string => t(EVENT_KIND_LABELS[k] ?? k, EVENT_KINDS_EN[k] ?? k);
/** 读数和现实事件自己的说明：英文写在数据的 labelEn 里，没写时显示中文。 */
export const sourceLabel = (x: Observation | RealEvent): string => t(x.label, x.labelEn ?? x.label);
/** 模型代码给出的校验错误和跳过原因。 */
export const messageText = (zh: string): string => t(zh, messageEn(zh));

/** 报告页头条的四个里程碑。 */
export const HEADLINE_KEYS = ['AR', 'AGI', 'ROB', 'ASI'];
/** 主图里的里程碑（按中位年份排序后显示）。 */
export const MAIN_KEYS = ['ROUTINE50', 'AR', 'AGI', 'COG50', 'ROB', 'GWP10', 'ASI', 'P1TW', 'ROBOT1B', 'COG90', 'GWP30', 'PHYS50'];
export const SPACE_KEYS = ['K1', 'K2'];
export const CATEGORY_KEYS = ['C0', 'C1', 'C2', 'C3', 'C4', 'C5'];
/** 敏感度目标的顺序。 */
export const SENS_ORDER = ['AR', 'COG50', 'ASI', 'PHYS50'];
/** 敏感度切换按钮上的短名（窄屏放得下四个）。 */
export const SENS_LABELS: Record<string, string> = { AR: '研发自动化', COG50: '认知过半', ASI: 'ASI', PHYS50: '体力过半' };

export const sensLabel = (key: string): string => t(SENS_LABELS, SENS_LABELS_EN)[key] ?? milestoneInfo(key).short;

/** 路标观测量的名称与读数类型。 */
export type SignpostKind = 'days' | 'hours' | 'oomPerYear' | 'gw' | 'share';

export const SIGNPOST_OBSERVABLES: { key: string; label: string; kind: SignpostKind; hint?: string }[] = [
  {
    key: 'dblDays2027', label: '2027 年内时间跨度的翻倍天数', kind: 'days',
    hint: '最有分辨力：看 METR 的评估报告和实验室系统卡里的 METR 测量（METR 时间跨度页 2026-09 起不再主动更新）。表里是实验室发布节奏不变时的数；实验室扣着最强的模型不发时，公开模型测出的翻倍天数会更长',
  },
  {
    key: 'h2027', label: '2027 年底的时间跨度', kind: 'hours',
    hint: '表里是发布节奏不变时公开模型的水平。实验室扣着不发时，公开读数会更低（按默认判断约为表值的八成）；实验室内部的模型约高一半',
  },
  { key: 'h2028', label: '2028 年底的时间跨度', kind: 'hours', hint: '同上；扣着不发时公开读数按默认判断约为表值的七成' },
  { key: 'softOOM2027', label: '2027 年的软件效率进步', kind: 'oomPerYear' },
  { key: 'cog2028', label: '2028 年初认知工作已替代份额', kind: 'share', hint: '没有直接统计，可以用 AI 服务收入代理' },
  { key: 'cog2030', label: '2030 年初认知工作已替代份额', kind: 'share' },
  { key: 'power2028', label: '2028 年初 AI 用电', kind: 'gw' },
  { key: 'power2030', label: '2030 年初 AI 用电', kind: 'gw', hint: '三组差别不大，2030 年前不适合当路标' },
];

/** 路标分组的读法（键与推演输出一致）。 */
export const SIGNPOST_GROUP_LABELS: Record<string, string> = {
  '全部': '全部世界线',
  'AR ≤ 2029': 'AR 在 2029 年底前',
  'AR 2030–2032': 'AR 在 2030–2032 年',
  'AR ≥ 2033': 'AR 在 2033 年及以后',
};

export const signpostText = (o: { key: string; label: string; hint?: string }): { label: string; hint?: string } =>
  t({ label: o.label, hint: o.hint }, SIGNPOSTS_EN[o.key] ?? { label: o.label, hint: o.hint });
export const signpostGroupLabel = (g: string): string => t(SIGNPOST_GROUP_LABELS, SIGNPOST_GROUPS_EN)[g] ?? g;
