// tools/check-leak.ts — M4-M 验收（R-21）：只用界面（selectors）给出的数，世界页签的市场与前沿读数能把隐藏参数反推到多准，
// 与同一局信号面板的 80% 区间宽度比。
//
// 做法：默认策略在抽样世界线上跑 N 局（默认种子 1–32；M5 收尾前是 1–8，见下面“种子数”），到阶段二后 --after 天（默认 364）。开局和之后每周（第 7k+1 天）记下
// selectWorldTab 给的六个市场（上限、能卖进去的、可卖份额）、前沿卡（差距、服务定价系数）、市场数据的日期，以及玩家自己的量
// （grok.G、阶段、科技倍数、召回折扣：都是玩家自己的，界面上看得到，直接给攻击者）。前沿 G = 玩家 G − 差距。
// 每个游戏年末（第 364k+1 天，当季信号读数已生成）算一次信号面板的后验：forecast/signalPanel.signalPosteriorSamples（与游戏里的面板
// 同一套 SMC、同一份输入——季度读数加日志里公开的世界线事件，sim/selectors.signalPanelInput），按粒子权重取 G_AGI 等参数的分位数。
// （合并包 S 时调度方改：原来把 signalPanel.ts 复制到系统临时目录、补导出再加载，S 改了 runSmc 的签名，改成直接用导出函数。）
//
// 攻击者知道全部代码与公开常数，只看界面数。三种视图：精确 = 视图里的浮点数；舍入 = formatUsd / formatPct 显示的字解析回数；
// 修前 = 同样的攻击喂世界层的真值（M4-M 之前界面上的数逐日精确等于它们），作对照。精确与舍入按市场数据的日期分组（一季一组，组内取中位）。
//   G_AGI —— 回归：c_w,j = 门槛 + (可卖份额 − 门槛) ÷ min(1, 能卖进去的 ÷ 上限)，x_j = (logit c_w,j − logit can0_j)/(logit .95 − logit can0_j)，
//            1/x_j = G_AGI/G + off_j/G，认知四类加权最小二乘（推演侧复核 invert.mts 的做法；共同冲击在这里约掉）；
//            前沿：G_j = 前沿 G ÷ x_j，G_AGI = G_j − off_j，四类取中位。
//            两种各取“最近一季”与“到此为止全部”的中位，共四种估计。
//   tauDep —— 按世界层的式子从 done0 逐周推进 aHat（目标 c_w 与前沿 G 在观测点之间按 logit / 线性插值），三种拟合：
//            比值：aHat_j / aHat_1 = (上限_j/w_j) ÷ (上限_1/w_1)（世界产出与价格约掉；复核的 fitTau）；
//            水平：结构化体力的 aHat 在头几年停在 done0（目标在覆盖率下限以下），(上限_j/w_j) ÷ (它的上限/w) × done0 就是 aHat_j 的绝对值；
//            产出：同一个锚给出世界产出（÷ 劳动份额、价格比例、服务定价系数），ln 产出 − 3%/年 = lnYa，lnYa 以 tauDep 为时滞追 lnMult
//                  （M4-M 新找到的口子：快照里体力 aHat 不动，世界产出原样漏出）。
//            部署加速用前沿 G 与四种 G_AGI 估计的中位。
// 判据：第 1–3 年末，G_AGI 与 tauDep 各取误差中位最小的那种攻击（精确视图），误差中位 ≥ 面板 80% 区间宽度中位的 1/4
// （复核的判据：市场页签不比面板尖 4 倍以上）。
// v1.5：认知四类的部署改成 Bass 形 dâ/dt = [θ + (1 − θ)·min(1, â/c)]·(c − â)/τ（world.ts，CATS 的 bass），θ（depTheta）是新的隐藏参数。
// θ 进攻击清单，理由与它进信号面板的潜变量相同：市场页签的上限、可卖份额（经 aHat）、世界产出（经 lnMult）和公开每瓦算力（eff 的增速
// ∝ 1 + aCog）都随认知类在用份额走，θ 决定它的走法；攻击者知道代码，推 aHat 时必须用同一个式子，否则 tauDep 的攻击本身就设错了
// （偏弱，检验会假过）。所以上面三种 tauDep 拟合与下面每瓦算力的拟合都改成连同 θ 一起拟合（θ 取 [0.005, 1] 的对数网格加细化），
// θ 按 log10 误差与面板 θ 的 80% 区间宽度（log10）比，同一判据（≤ 4 倍），进退出码。4 倍阈值不变。
// 种子数（M5 收尾，用户 2026-12-07 定）：默认 32 个种子。判据“面板宽 ÷ 误差中位 ≤ 4”在攻击与面板一样准时的期望约 3.8（80% 宽
// 2×1.2816σ ÷ 误差中位 0.6745σ），8 个种子的误差中位相对抖动约 40%，边界上近乎掷硬币；LKF 之后“推进速度”κ 第 3 年末在种子 1–8 上
// 是 4.2 倍、种子 9–16 上 1.7 倍、1–32 上 2.9 倍。判据 4 倍不变；改种子数是看到 8 个种子的结果之后定的，PROGRESS 里照实写了。
// 研究页签（修复包 G5，调度方 R-33；J 的攻击 m4j/leak/research_leak.mts，进退出码）：研究速度 = L0·e^{CES(ln(L/L0), ln X)}·m(G_p)·监管倍数
// （tech.techResearchSpeed；先验 v1.3 起是在 2027 年初归一的 CES，world.researchCesIndexLn，替代弹性取公开参数的 σ_R = 0.8；
// M5 I5c 之前这里按柯布-道格拉斯 L0·(L/L0)^α_L·X^α_X 拟合，式子与游戏不符）。每个观测日记研究页签的研究速度、研发人力、监管倍数、
// 训练算力倍数 X、支出预览两档（selectors.previewResearchSpend：现在的目标支出与两倍），以及玩家自己的 G_p 和日志里研发自动化公开了没有。
//   α_L —— 最近一个观测日的预览：ln(速度之比) = CES(ln(L2/L0), ln X) − CES(ln(L1/L0), ln X)，给定 α_X 时对 α_L 单调，二分解出；
//   G_AR、a_R0、α_X —— 研发自动化公开之前、不在监管减速期的观测日，y = ln(速度 ÷ L0) = CES(ln(L/L0), ln X; α_L(α_X), α_X) + ln m(G_p)，
//            m = 1/(1 − σ(logit a_R0 + (logit 0.997 − logit a_R0)·G_p / G_AR))（研发自动化之前的式子）：(a_R0, G_AR, α_X) 网格加细化
//            （α_X 取先验截断范围，柯布-道格拉斯时的闭式回归换成网格）。a_R0 的网格取先验的取值范围，G_AR 取 [门槛下限, 25]。
// 与同一局面板后验里这四个参数的 80% 区间宽度比，同一判据（≤ 4 倍）。进退出码的是 G_AR、a_R0、α_L：a_R0、α_L 是面板参数，
// G_AR 由面板参数 v、a_R0 与撞墙决定（v1.4：max(下限, (logit 0.997 − logit a_R0)/v)·stall；v1.3.1 是 H_AR、H0、κ；面板的研发自动化日期跟着它）；α_X 不是面板参数，只报告。另报“先验中位”这个零信息的估计，
// 作对照：攻击误差与它一样大，说明界面没有给出先验以外的东西。
// 小行星带一轮之内的隐藏 T（M5 A5，进退出码）：同一个刚进阶段四的状态（tests/fixtures/save-v6-phase4.json，参考线种子 1）换世界线的 Tsp
// （都 ≥ Tfloor），小行星带走一遍等配套 → 开轮 → 送电 → 进行中（中途改送电与配比），逐日比全部界面视图（selectAllViews）、小行星带公开视图
// 与事件（日志、待决与排队的决策）：任何一个变体的第一轮结束之前必须逐字相同（结束那天起有了观测、后验更新，视图本来就该不同）。
// 每瓦算力（M5 P5，复核 J 2.3；调度方 W-22 改成读公开读数，进退出码）：W-22 之前建造页逐日显示世界前沿的每瓦算力 H100 × 10^eff
// （芯片能效 ÷ 玩家自己的科技倍数），eff 的周增量 = gEff0·(1 + aCog)·slow·dt（world.ts），认知自动化份额 aCog 的走势由此漏出（P5 实测
// 比面板尖 5–11 倍）。W-22 起游戏里的这个量 = signals.fpwPublic（起点 H100 与历次季度读数的累计最大值，读数带 2% 对数噪声），只在出读数的
// 第二天变。攻击（攻击者知道式子，给定 (G_AGI, tauDep) 按世界层的式子从 done0 推认知四类的 aHat，目标 = sig(l0 + (logit .95 − l0)·G/G_j)，
// G 用前沿卡的前沿 G 插值）：
//   水平拟合（W-22 的判据）：第 91q+1 天的公开值 y = log10(值 ÷ H100) ≈ eff(13q) = gEff0 · Σ_{m<13q} (1 + aCog_m)·dt，gEff0 闭式（无截距
//     最小二乘），残差平方和对 (G_AGI, tauDep) 网格加细化求最小。精确 = 浮点数（判据）；舍入 = 三位有效数字；读数 = 直接用最新一组读数
//     （面板似然里就是它们，只报告）。监管减速公开之后的点不用（slow 未知）。
//   修前（只报告，作 W-22 前后对照）：同样的攻击喂逐日真值 H100 × 10^eff：周增量拟合（P5 的原攻击）；盯三位有效数字何时跳变（某周显示从 u
//     跳到 v，就知道真值在这一步跨过了 u、v 之间的各条舍入边界：记 (这一步的中点, 边界值)，再做水平拟合）。
//   盯跳变（W-22 之后）：公开值只在出读数的第二天变，跳变的日子不带信息（报告读数日之外的跳变数，应为 0，进退出码），跳变给出的就是舍入后的季度值。
// 与同一局面板的 G_AGI、tauDep 80% 区间宽度比，同一判据（≤ 4 倍）；gEff0 不是面板参数，只报告。
// 监督与对齐风险（M5 D5a，进退出码）：换掉隐藏参数、打乱世界层读数，监督读数、决策草稿、默认策略的监督行动、一周推进逐位相同（见文末）。
// 推进速度（M5 J5，W-22；复核 J 2.3 与 M4-M 遗留第 2 条点名的“前沿推进速度”快照冲击，进退出码）：状态栏的“差距折合月数” = 差距 ÷ 快照的推进速度 × 12
// （research.gapMonths），差距也在界面上，所以快照的推进速度（对数冲击 0.2）逐季精确可得；前沿 G（前沿卡）、前沿的算力进步与软件效率进步（研究页的
// 算力差距、软件差距，加玩家自己的训练算力倍数与软件效率；各 0.07 个量级的冲击）同样可得（记录时与快照逐项核对，反解式子写错就抛错）。再加上公开的
// 季度读数里的时间跨度 H 与翻倍天数（面板似然用的同一组），攻击 H = H0·10^(κG)：
//   水平：log10 H_i 对读数当天的前沿 G（同一天的快照 G + 推进速度 × 一周：快照在第 91q − 1 天、世界层那天走步之前取，读数在第 91q 天）最小二乘，
//         斜率 κ，截距 log10 H0；
//   比值：κ_i = log10 2 × 365 ÷ (翻倍天数_i × 推进速度)，推进速度取窗口两端快照的几何平均，κ 取中位，H0 = 10^中位(log10 H_i − κ·G_i)；
//   差分：同比值，推进速度换成窗口两端快照 G 之差 ÷ 0.25 年。
//   gS0：世界层起点的软件进步 = gS0·m_L0^α_L（起点研究速度 = 历史速度 × 起点的 AI 助力，m_L0 = 1/(1 − a_R0)）。软件效率进步对时间过原点回归
//         （“一年斜率”：第一年的点；“二次”：全部点的二次式取一次项），除以先验中位的 m_L0^α_L 得 gS0。乘积本身（gS0eff）另与面板后验里
//         同一个派生量的 80% 区间比，只报告。
// 用电冲击（M5 J5，W-22，进退出码）：全球 AI 用电（快照，对数冲击 0.15）= 建造页现货算力上限 ÷ 3%（compute.spotCapW；SPS 售电上限也读它）；电力封顶
// （快照里不加冲击的布尔量）从现货单价在季度交界处的 ×1.3 跳变读出（compute.spotBaseUsdPerWYear；建地面站时并网排队的日志也写），这里直接取快照的值；
// 前沿算力进步 − 公开每瓦算力的 eff = log10(AI 用电 ÷ 35 GW)（世界层 lnC = LN10·eff + lnP），是第二条用电读数（0.07 个量级的冲击）。按世界层的式子
// 逐周推 lnP、lnB（ψ 饱和、寒冬、认知自动化抬高投资、晶圆厂上限、电力建设封顶；gEff = LN10·gEff0·(1 + aCog)，gEff0 由公开每瓦算力过原点回归，aCog 用
// 快照反推的认知四类已交给 AI 的份额，gKinf 取先验中位，寒冬取日志里的公开事件，监管减速公开之后的季度不用），损失 = 用电读数的对数残差平方 ÷ 冲击方差
// + 封顶与否每错一季罚 10，(gK0, ψmax, b0, gB) 四维对数网格加四轮细化求最小。三种：合并两条读数、只用快照用电、只用算力进步 − 每瓦算力。
// 两节的判据同上：第 1–3 年末，κ、H0、gS0、gK0、ψmax、b0、gB 各取误差中位最小的那种攻击（精确视图；κ 按绝对值，其余按 log10 之比），误差中位 ≥ 面板
// 80% 区间宽度中位的 1/4。另报“先验中位”这个零信息的估计作对照。
// 阶段四至六的流速倍数（M5 J5，任务书对 W-22“推进速度”的另一种读法，进退出码）：同一个阶段四状态换隐藏的 Tsp，默认策略逐日推进，每天核对
// paceScale = paceScaleFromPosterior(replicationPosterior(已完成轮次的观测))、缓存的公开后验 = 同一个函数的值（轮次观测只有起止日与已知倍数）。
// 现实时间的流速、董事会与发布决策的间隔都只读 paceScale（pacing.ts、events.ts），这一条过了，节奏就不带公开后验以外的东西。
// 全过退出码 0，否则 1。
// 用法：npx tsx tools/check-leak.ts [局数 8] [起始种子 1] [--after 天数] [--json 文件]
//
// 推演结果是情景分布，不是预测；这里只量信息边界，不涉及任何投资判断。

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  GROK_RESEARCH_USD_PER_YEAR_START, MARKET_SALEABLE_FLOOR, MARKET_SHOCK_FRONTIER_SD_OOM, MARKET_SHOCK_POWER_SD, SIGNAL_DOUBLING_DAYS_CAP,
  SIGNAL_PANEL_INTERVAL, SPOT_MARKET_SHARE_OF_WORLD_AI_POWER, SPOT_SCARCITY_BASE, SPOT_SCARCITY_POWERCAP_FACTOR, SPOT_WINTER_FACTOR,
} from '../src/data/balance';
import {
  AHAT_MAX, AR_SHARE_AT_AR, CATS, COG_COMPUTE_BOOST, DEPLOY_SPEEDUP_EXTRA, DEPLOY_SPEEDUP_SLOPE, FAB_CAP_OOM, G_THRESHOLD_FLOOR, GWP_BASE_GROWTH,
  LOGIT95, MEDIAN, P0_GW, PRIORS, PSI0, sampleParams, W_PER_GW, WINTER_COMPUTE_FACTOR, Y0_USD, type WorldParams,
} from '../src/data/priors';
import { DAYS_PER_YEAR as DD_DAYS_PER_YEAR } from '../src/forecast/montecarlo';
import { START } from '../src/data/start2027';
import { deserializeState } from '../src/save/codec';
import { signalPosteriorSamples, type PublicWorldEvent } from '../src/forecast/signalPanel';
import { frontierFlopsPerWattFromEff } from '../src/forecast/calibrate';
import { weightedQuantiles } from '../src/forecast/stats';
import { applyAction, type Action } from '../src/sim/actions';
import { BELT_POWER_W_PER_KG, beltPublicView, filmWPerKgBelt } from '../src/sim/belt';
import { worldChipFlopsPerJ } from '../src/sim/chips';
import { marketCalibration } from '../src/sim/markets';
import { recallMarketCapFactor } from '../src/sim/optimus';
import {
  DELEGATION_DOMAINS, alignmentCatchupPerYear, alignmentGapOOM, capabilityLeadOOM, domainUnavailableReason, exposureContributions, exposureShare,
  makeAlignmentBrinkDecision, makeAlignmentIncidentDecision, oversightCapacity, oversightUsage, researchAmplification, riskAfterWeeks,
  riskEquilibrium, riskEquilibriumIf, safetyShareOfRevenue, stepOversight, weeksUntilRisk,
} from '../src/sim/oversight';
import { defaultPolicy } from '../src/sim/policy';
import { addPendingSeeds, currentPosterior, paceScaleFromPosterior, priorGrid, replicationPosterior } from '../src/sim/replication';
import { lnSpAbs, startGapParts } from '../src/sim/research';
import { createRng } from '../src/sim/rng';
import {
  previewResearchSpend, selectAllViews, selectBuildTab, selectResearchTab, selectStatusBar, selectWorldTab, signalPanelInput,
} from '../src/sim/selectors';
import type { SignalReading } from '../src/sim/signals';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { recomputeTechEffects, techEffect } from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';
import { researchCesIndexLn, researchCesRho } from '../src/sim/world';
import { formatNumber, formatPct, formatUsd } from '../src/ui/format';

const YEAR = 364;
const QUARTER = 91;
const DT = 1 / 52;
const COG = CATS.map((c, j) => (c.phys ? -1 : j)).filter((j) => j >= 0);
const N_COG = COG.length;
if (COG.some((j, i) => j !== i)) throw new Error('check-leak.ts 假定认知类排在 CATS 前面');
const PHYS_S = CATS.findIndex((c) => c.key === 'physStructured');
const PHYS_U = CATS.findIndex((c) => c.key === 'physUnstructured');
const LABOR = START.world.laborShare.value;
const logit = (p: number): number => Math.log(p / (1 - p));
const sig = (x: number): number => 1 / (1 + Math.exp(-x));
/** 插值用的 logit：先夹在 (0, 1) 内（快的世界里目标会舍入成 1，同 markets.safeLogit）。 */
const clampLogit = (p: number): number => logit(Math.min(1 - 1e-12, Math.max(1e-12, p)));
const L0 = CATS.map((c) => logit(c.can0));
// 产出攻击要 lnMult（CES）：替代弹性 σ_Y 是隐藏参数，攻击者取先验中位（头几年 lnMult 的变化对它几乎不敏感）。
const REF = sampleParams(createRng(1), MEDIAN as Partial<WorldParams>);
const RHO_Y = (REF.sigma - 1) / REF.sigma;
const W_COG = CATS.reduce((a, c) => a + (c.phys ? 0 : c.w), 0), W_PHYS = CATS.reduce((a, c) => a + (c.phys ? c.w : 0), 0);

// ---------------------------------------------------------------------------
// 信号面板：G_AGI 等参数的加权分位数（与游戏里的面板同一套 SMC、同一份输入）
// ---------------------------------------------------------------------------

type PanelQ = Record<string, [number, number, number]>;
type PanelFn = (seed: number, readings: readonly SignalReading[], events: readonly PublicWorldEvent[] | null, keys: readonly string[]) => PanelQ;

/**
 * （J5）派生量：起点的软件进步 gS0·m_L0^α_L（OOM/年；推进速度一节的攻击直接量的是它）。面板不显示它，这里按同一组粒子与权重取分位数，只作对照。
 */
const SW_FACTOR = (p: Pick<WorldParams, 'aR0' | 'aL'>): number => Math.pow(1 / (1 - p.aR0), p.aL);
const DERIVED: Readonly<Record<string, (p: WorldParams) => number>> = { gS0eff: (p) => p.gS0 * SW_FACTOR(p) };

/** 面板后验里 keys 各参数的 [10%, 中位, 90%]（布尔参数按 0 / 1；DERIVED 里的键按派生式）。 */
const panelPosterior: PanelFn = (seed, readings, events, keys) => {
  const { params, weights } = signalPosteriorSamples(seed, readings, events);
  const qs = [SIGNAL_PANEL_INTERVAL[0], 0.5, SIGNAL_PANEL_INTERVAL[1]];
  const out: PanelQ = {};
  for (const k of keys) {
    const d = DERIVED[k];
    const vals = params.map((p) => { if (d) return d(p); const v = p[k as keyof WorldParams]; return typeof v === 'boolean' ? (v ? 1 : 0) : (v as number); });
    const q = weightedQuantiles(vals, weights, qs);
    out[k] = [q[0], q[1], q[2]];
  }
  return out;
};

// ---------------------------------------------------------------------------
// 界面数的舍入（formatUsd / formatPct 的字解析回数）
// ---------------------------------------------------------------------------

function parseUsd(text: string): number {
  let s = text.replace('美元', '').trim();
  let mult = 1;
  if (s.endsWith('万亿')) { mult = 1e12; s = s.slice(0, -2); }
  else if (s.endsWith('亿')) { mult = 1e8; s = s.slice(0, -1); }
  else if (s.endsWith('万')) { mult = 1e4; s = s.slice(0, -1); }
  s = s.trim().replace(/,/g, '').replace('−', '-');
  const m = /^(-?[\d.]+)([kMGTPE]?)$/.exec(s);
  const k: Record<string, number> = { '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };
  if (m) return Number(m[1]) * k[m[2]] * mult;
  return Number(s.replace('e−', 'e-')) * mult;
}

function parsePct(text: string): number | null {
  if (text.startsWith('<') || text.startsWith('>')) return null;
  return Number(text.replace('%', '').replace('−', '-')) / 100;
}

function parseNum(text: string): number {
  return Number(text.replace(/,/g, '').replace(/−/g, '-'));
}

// ---------------------------------------------------------------------------
// 记录
// ---------------------------------------------------------------------------

interface Mk { cap: number; demand: number; share: number | null }
interface Row {
  day: number;
  /** 市场数据的日期（季度快照的 asOfDay，界面上写着）。 */
  asOf: number;
  phase: number;
  /** 体力类上限里玩家自己的科技倍数、Optimus 召回折扣（阶段二起才乘）。 */
  techPhys: number;
  recall: number;
  /** 前沿卡的服务定价系数（玩家自己的已发布版本相对前沿）。 */
  pf: number;
  markets: Mk[];
  frontierG: number;
  /** 研究支出预览：现在的目标支出与两倍时的研发人力、研究速度（研究页签与监督面板显示）；支出为 0 时 null。 */
  rs: { L1: number; S1: number; L2: number; S2: number } | null;
  /**
   * 研究页签：研究速度（有效人年/年）、研发人力（人年/年）、监管倍数、训练算力倍数 X（都显示在研究页签上）；玩家自己的 G_p；
   * 日志里研发自动化公开了没有（events.announced 的 'ms:AR'）。研究速度为 0 时 null。
   */
  res: { S: number; L: number; reg: number; x: number; G: number; arPublic: boolean } | null;
  /**
   * （M5 P5，W-22）世界前沿的每瓦算力，FLOP/J：fpw = 游戏里的公开值（建造页的芯片能效 ÷ 玩家自己的科技倍数 = signals.fpwPublic）；
   * fpwTrue = 真值 H100 × 10^eff（W-22 之前建造页逐日显示的就是它，修前对照用）；fpwRead = 最新一组读数里的每瓦算力（没有为 null）。
   * govPublic：日志里监管减速公开了没有。
   */
  fpw: number;
  fpwTrue: number;
  fpwRead: number | null;
  govPublic: boolean;
  /**
   * （J5）界面上反解出的快照量：前沿推进速度 OOM/年（12 × 差距 ÷ 状态栏的差距折合月数；折不出时 null）、前沿算力进步与软件效率进步 OOM
   * （研究页的算力差距、软件差距加玩家自己的量）、全球 AI 用电 GW（建造页现货上限 ÷ 3%）、电力封顶（建造页的现货单价 ÷ 机群能效折价 ÷ 数据中心
   * 全成本 ÷ 1.75 ÷ 寒冬系数 = 1.3 或 1；训练算力为 0、折价算不出时 null）。寒冬：日志里公开在进行中。
   */
  snapRate: number | null;
  snapHw: number;
  snapSw: number;
  snapPowGW: number;
  snapBinds: boolean | null;
  winterPublic: boolean;
  truth: { capTarget: number[]; aHat: number[]; G: number; gwp: number };
}
interface Run {
  seed: number;
  truth: { G_AGI: number; tauDep: number; depTheta: number; aL: number; G_AR: number; aR0: number; aX: number; gEff0: number };
  /** （J5）推进速度与用电两节要的隐藏参数真值（gS0eff 是派生量）。 */
  params: Record<string, number>;
  phase2Day: number | null;
  days: number;
  rows: Row[];
  /** （J5）季度读数里的时间跨度与翻倍天数（公开读数，面板似然用的同一组）。 */
  reads: HRead[];
  panel: { year: number; q: PanelQ }[];
  secs: number;
}

/** 记录时核对：界面反解的快照量与快照本身一致（只查反解式子写没写错；攻击只用界面数）。 */
function checkSnap(s: GameState, rate: number | null, hw: number, sw: number, powGW: number, binds: boolean | null): void {
  const snap = s.markets.snapshot;
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
  const bad: string[] = [];
  if (rate !== null && !near(rate, snap.dGdtPerYear)) bad.push(`推进速度 ${rate} ≠ ${snap.dGdtPerYear}`);
  if (!near(hw, snap.hardwareOOM)) bad.push(`算力进步 ${hw} ≠ ${snap.hardwareOOM}`);
  if (!near(sw, snap.softwareOOM)) bad.push(`软件进步 ${sw} ≠ ${snap.softwareOOM}`);
  if (!near(powGW, snap.aiPowerGW)) bad.push(`AI 用电 ${powGW} ≠ ${snap.aiPowerGW}`);
  if (binds !== null && binds !== snap.powerCapBinds) bad.push(`电力封顶 ${binds} ≠ ${snap.powerCapBinds}`);
  if (bad.length > 0) throw new Error(`第 ${s.day} 天界面反解与快照不符：${bad.join('；')}`);
}

function record(s: GameState): Row {
  const v = selectWorldTab(s);
  const rd = s.world.reading;
  const usd = s.grok.researchUsdPerYear;
  let rs: Row['rs'] = null;
  if (usd > 0) {
    const p1 = previewResearchSpend(s, usd), p2 = previewResearchSpend(s, 2 * usd);
    if (p1.speedPerYear > 0 && p2.speedPerYear > 0) rs = { L1: p1.laborPersonYearsPerYear, S1: p1.speedPerYear, L2: p2.laborPersonYearsPerYear, S2: p2.speedPerYear };
  }
  const rt = selectResearchTab(s);
  const res: Row['res'] = rt.speedPerYear > 0
    ? { S: rt.speedPerYear, L: rt.laborPersonYearsPerYear, reg: rt.regulatoryFactor, x: rt.grok.trainComputeMultiple, G: s.grok.G, arPublic: s.events.announced.includes('ms:AR') }
    : null;
  // （J5）快照量的反解：差距与折合月数（状态栏）、算力差距与软件差距（研究页前沿卡）、现货上限（建造页）
  const sb = selectStatusBar(s), fr = v.frontier;
  const snapRate = sb.grokGapMonths !== null && sb.grokGapMonths !== 0 ? (12 * sb.grokGapOOM) / sb.grokGapMonths : null;
  const snapHw = Math.log10(fr.trainComputeMultiple) - fr.computeGapOOM - startGapParts().compute;
  const snapSw = lnSpAbs(s.grok) / Math.LN10 - fr.softwareGapOOM;
  const bt = selectBuildTab(s), cv = bt.compute;
  const snapPowGW = cv.spotCapW / (SPOT_MARKET_SHARE_OF_WORLD_AI_POWER * W_PER_GW);
  const ann = s.events.announced;
  const winterPublic = ann.includes('winter') && !ann.includes('winterEnd');
  // 现货单价 = 全成本 × 1.75 × (封顶 1.3) × (寒冬 0.6) × min(1, 机群平均能效 ÷ 当代芯片能效)；机群平均能效 = 训练算力 ÷ 训练功率（compute.ts）
  const rel = cv.trainW > 0 && bt.chips.flopsPerJ > 0 ? cv.trainFlops / cv.trainW / bt.chips.flopsPerJ : NaN;
  const kSpot = cv.spotUsdPerWYear / (rel < 1 ? rel : 1)
    / (START.world.dataCenterTcoPerWattYear.value * SPOT_SCARCITY_BASE * (winterPublic ? SPOT_WINTER_FACTOR : 1));
  const snapBinds = Number.isFinite(kSpot) && kSpot > 0 ? Math.abs(kSpot - SPOT_SCARCITY_POWERCAP_FACTOR) < Math.abs(kSpot - 1) : null;
  checkSnap(s, snapRate, snapHw, snapSw, snapPowGW, snapBinds);
  return {
    day: s.day, asOf: v.marketData.asOfDay, phase: s.phase.current,
    techPhys: techEffect(s, 'physSaleableShare'), recall: recallMarketCapFactor(s), pf: v.frontier.servePriceFactor,
    markets: v.markets.map((m) => ({ cap: m.capPerYear, demand: m.demandPerYear, share: m.saleableShare })),
    frontierG: s.grok.G - v.frontier.gapOOM, rs, res,
    fpw: worldChipFlopsPerJ(s), fpwTrue: frontierFlopsPerWattFromEff(s.world.state.eff),
    fpwRead: s.signals.readings.at(-1)?.values.frontierFlopsPerWatt ?? null, govPublic: ann.includes('gov'),
    snapRate, snapHw, snapSw, snapPowGW, snapBinds, winterPublic,
    truth: { capTarget: rd.capTarget.slice(), aHat: rd.aHat.slice(), G: rd.G, gwp: rd.gwpUsdPerYear },
  };
}

function playGame(seed: number, after: number, maxDays: number, panel: PanelFn): Run {
  const t0 = performance.now();
  const s = createInitialState(seed, { worldLine: 'sampled' });
  const rows: Row[] = [record(s)];
  const pq: { year: number; q: PanelQ }[] = [];
  let phase2Day: number | null = null;
  while (s.day < maxDays) {
    const r = advance(s, 1, { policy: defaultPolicy });
    if (r.stoppedBy !== 'days') { console.error(`种子 ${seed} 停在第 ${s.day} 天：${r.stoppedBy}`); break; }
    if (phase2Day === null && s.phase.current >= 2) phase2Day = s.day;
    if (s.day % 7 === 1) rows.push(record(s));
    if (s.day % YEAR === 1 && s.day > 1 && s.day <= 3 * YEAR + 1 && s.signals.readings.length > 0) {
      const inp = signalPanelInput(s);   // 季度读数 + 日志里公开的世界线事件（游戏里的面板用的同一份输入）
      pq.push({ year: (s.day - 1) / YEAR, q: panel(inp.seed, inp.readings, inp.events, PANEL_KEYS) });
    }
    if (phase2Day !== null && s.day > phase2Day + after) break;
  }
  const wp = s.world.params;
  const reads: HRead[] = s.signals.readings
    .filter((r) => r.day <= 3 * YEAR + 1)
    .map((r) => ({ day: r.day, H: r.values.horizonHours, DD: r.values.horizonDoublingDays }));
  const params: Record<string, number> = {};
  for (const k of [...PACE_KEYS, ...POWER_KEYS]) params[k] = DERIVED[k] ? DERIVED[k](wp) : (wp[k as keyof WorldParams] as number);
  return {
    seed, truth: { G_AGI: wp.G_AGI, tauDep: wp.tauDep, depTheta: wp.depTheta, aL: wp.aL, G_AR: wp.G_AR, aR0: wp.aR0, aX: wp.aX, gEff0: wp.gEff0 }, params, phase2Day, days: s.day, rows,
    reads, panel: pq, secs: (performance.now() - t0) / 1000,
  };
}

// ---------------------------------------------------------------------------
// 攻击者手里的数
// ---------------------------------------------------------------------------

/** 一个观测点：认知四类的 c_w、六类 aHat 的绝对值（水平、产出）、aHat_j / aHat_1（比值）、前沿 G、世界产出。 */
interface Obs { cw: (number | null)[]; aAbs: (number | null)[]; aRatio: (number | null)[]; G: number; gwp: number | null }
type View = 'exact' | 'rounded' | 'truth';
/** time：观测的日子（修前 = 那天；快照 = 市场数据的日期）；m：读数里 aHat 已经松弛的次数（世界步数 + 1）。 */
interface Point { time: number; m: number; o: Obs }

const okShare = (x: number): number | null => (x > 0 && x < 1 ? x : null);

function observe(row: Row, view: View): Obs {
  if (view === 'truth') {
    const t = row.truth;
    return {
      cw: t.capTarget.slice(0, N_COG), aAbs: t.aHat.slice(), aRatio: t.aHat.slice(0, N_COG).map((a) => a / t.aHat[1]), G: t.G, gwp: t.gwp,
    };
  }
  const ms = view === 'exact' ? row.markets : row.markets.map((m) => ({
    cap: parseUsd(formatUsd(m.cap)), demand: parseUsd(formatUsd(m.demand)), share: m.share === null ? null : parsePct(formatPct(m.share)),
  }));
  // 体力类上限去掉玩家自己的科技倍数与召回折扣（markets.physCapPerYear；阶段一不乘）
  const capPerW = (j: number): number => {
    let f = 1;
    if (CATS[j].phys && row.phase >= 2) f = row.techPhys * (j === PHYS_U ? row.recall : 1);
    return f > 0 ? ms[j].cap / f / CATS[j].w : NaN;
  };
  const anchor = capPerW(PHYS_S) / CATS[PHYS_S].done0;            // = 快照世界产出 × 劳动份额 × 价格
  const base = capPerW(1);
  const F = MARKET_SALEABLE_FLOOR;
  const cw: (number | null)[] = [], aRatio: (number | null)[] = [];
  for (let j = 0; j < N_COG; j++) {
    const m = ms[j];
    if (m.cap > 0 && m.demand > 0 && m.share !== null && m.share > F) cw.push(okShare(F + (m.share - F) / Math.min(1, m.demand / m.cap)));
    else cw.push(null);
    aRatio.push(base > 0 && m.cap > 0 ? capPerW(j) / base : null);
  }
  const aAbs = CATS.map((_c, j) => (anchor > 0 ? okShare(capPerW(j) / anchor) : null));
  const gwp = anchor > 0 && row.pf > 0 ? anchor / (LABOR * marketCalibration().priceShare * row.pf) : null;
  return { cw, aAbs, aRatio, G: row.frontierG, gwp };
}

function median(a: readonly number[]): number {
  const b = a.filter(Number.isFinite).sort((x, y) => x - y);
  return b.length ? b[Math.floor(b.length / 2)] : NaN;
}

function medianOrNull(a: readonly (number | null)[]): number | null {
  const v = median(a.filter((x): x is number => x !== null));
  return Number.isFinite(v) ? v : null;
}

function medianObs(os: readonly Obs[]): Obs {
  const col = (f: (o: Obs) => (number | null)[], n: number): (number | null)[] => Array.from({ length: n }, (_x, j) => medianOrNull(os.map((o) => f(o)[j])));
  return {
    cw: col((o) => o.cw, N_COG), aAbs: col((o) => o.aAbs, CATS.length), aRatio: col((o) => o.aRatio, N_COG),
    G: median(os.map((o) => o.G)), gwp: medianOrNull(os.map((o) => o.gwp)),
  };
}

/** 到第 end 天为止攻击者手里的观测点（快照视图一季一组）。 */
function points(run: Run, view: View, end: number): Point[] {
  const rows = run.rows.filter((r) => r.day <= end);
  if (view === 'truth') return rows.map((r) => ({ time: r.day, m: Math.floor(r.day / 7) + 1, o: observe(r, 'truth') }));
  const groups = new Map<number, Obs[]>();
  for (const r of rows) {
    const g = groups.get(r.asOf);
    if (g) g.push(observe(r, view)); else groups.set(r.asOf, [observe(r, view)]);
  }
  // 快照在季度最后一天的 tick 8 按当时的读数取（世界层那天的一步还没走）：数据日期 D 对应松弛 max(1, ⌈D/7⌉) 次
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([asOf, os]) => ({ time: asOf, m: Math.max(1, Math.ceil(asOf / 7)), o: medianObs(os) }));
}

// ---------------------------------------------------------------------------
// G_AGI
// ---------------------------------------------------------------------------

function progressX(o: Obs, j: number): number | null {
  const c = o.cw[j];
  if (c === null || !(c > 1e-9 && c < 1 - 1e-9)) return null;          // 舍入成 0 或 1 的份额不带信息
  const x = (logit(c) - L0[j]) / (LOGIT95 - L0[j]);
  return x > 1e-4 ? x : null;
}

/** 回归：1/x_j = G_AGI/G + off_j/G，加权最小二乘（复核 invert.mts）。 */
function regress(o: Obs): number {
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
  for (let j = 0; j < N_COG; j++) {
    const x = progressX(o, j);
    if (x === null) continue;
    const w = x * x, X = CATS[j].off, Y = 1 / x;
    sw += w; sx += w * X; sy += w * Y; sxx += w * X * X; sxy += w * X * Y; n++;
  }
  if (n < 2) return NaN;
  const det = sw * sxx - sx * sx;
  if (!(Math.abs(det) > 1e-12)) return NaN;
  const a = (sw * sxy - sx * sy) / det, c = (sy - a * sx) / sw;
  return a > 0 ? c / a : NaN;
}

/** 前沿：G_j = 前沿 G ÷ x_j，G_AGI = G_j − off_j，四类取中位。 */
function viaFrontier(o: Obs): number {
  const xs: number[] = [];
  for (let j = 0; j < N_COG; j++) {
    const x = progressX(o, j);
    if (x !== null && o.G > 0) xs.push(o.G / x - CATS[j].off);
  }
  return median(xs);
}

// ---------------------------------------------------------------------------
// tauDep
// ---------------------------------------------------------------------------

/** 观测点之间按 fwd 空间线性插值到松弛次数 0..K（两端取最近的值）。 */
function interp(ms: readonly number[], vals: readonly (number | null)[], K: number, fwd: (x: number) => number, inv: (y: number) => number): Float64Array {
  const xs: number[] = [], ys: number[] = [];
  vals.forEach((v, i) => { if (v !== null && Number.isFinite(v)) { xs.push(ms[i]); ys.push(fwd(v)); } });
  const out = new Float64Array(K + 1).fill(NaN);
  if (xs.length === 0) return out;
  let i = 0;
  for (let k = 0; k <= K; k++) {
    while (i + 1 < xs.length && xs[i + 1] <= k) i++;
    let y: number;
    if (k <= xs[0]) y = ys[0];
    else if (i + 1 >= xs.length) y = ys[xs.length - 1];
    else y = ys[i] + ((k - xs[i]) / (xs[i + 1] - xs[i])) * (ys[i + 1] - ys[i]);
    out[k] = inv(y);
  }
  return out;
}

interface Series { K: number; tgt: Float64Array[]; G: Float64Array; phys: Map<number, Float64Array> }

function buildSeries(pts: readonly Point[]): Series {
  const K = Math.max(...pts.map((p) => p.m));
  const ms = pts.map((p) => p.m);
  const id = (x: number): number => x;
  return {
    K,
    tgt: COG.map((j) => interp(ms, pts.map((p) => p.o.cw[j]), K, clampLogit, sig)),
    G: interp(ms, pts.map((p) => p.o.G), K, id, id),
    phys: new Map([PHYS_S, PHYS_U].map((j) => [j, interp(ms, pts.map((p) => p.o.aAbs[j]), K, clampLogit, sig)] as const)),
  };
}

/**
 * 世界层的部署一步（world.ts，v1.5）：bass 为真的类 dâ = (c − â)/(tauDep·lag/speed)·[θ + (1 − θ)·min(1, â/c)]·dt，否则（或 θ = 1）是 v1.4 的
 * 一阶追赶；封顶 AHAT_MAX，只升不降。运算顺序与 world.ts 相同。
 */
function deployStep(prev: number, tgt: number, tauJ: number, theta: number, bass: boolean): number {
  let nx: number;
  if (theta === 1 || !bass) nx = Math.min(AHAT_MAX, prev + ((tgt - prev) / tauJ) * DT);
  else { const x = tgt > 0 ? Math.min(1, prev / tgt) : 1; nx = Math.min(AHAT_MAX, prev + ((tgt - prev) / tauJ) * (theta + (1 - theta) * x) * DT); }
  return nx > prev ? nx : prev;
}

/** 世界层的 aHat 式子（world.ts）：a_k = deployStep(a_{k−1}, 目标_k, tauDep·lag_j / speed_k, θ)。 */
function simulateAHat(sr: Series, tau: number, theta: number, GAGI: number, a: Float64Array[]): void {
  for (let j = 0; j < N_COG; j++) a[j][0] = CATS[j].done0;
  for (let k = 1; k <= sr.K; k++) {
    const speed = 1 + DEPLOY_SPEEDUP_EXTRA * sig(DEPLOY_SPEEDUP_SLOPE * (sr.G[k] - GAGI));
    for (let j = 0; j < N_COG; j++) {
      const prev = a[j][k - 1], tgt = sr.tgt[j][k];
      if (!Number.isFinite(tgt)) { a[j][k] = prev; continue; }
      a[j][k] = deployStep(prev, tgt, (tau * CATS[j].lag) / speed, theta, CATS[j].bass);
    }
  }
}

function lnMultOf(a: readonly number[]): number {
  let xc = 0, xp = 0;
  for (let j = 0; j < CATS.length; j++) {
    if (CATS[j].phys) xp -= CATS[j].w * Math.log(1 - a[j]);
    else xc -= CATS[j].w * Math.log(1 - a[j]);
  }
  xc /= W_COG; xp /= W_PHYS;
  return Math.abs(RHO_Y) < 1e-6 ? W_COG * xc + W_PHYS * xp : Math.log(W_COG * Math.exp(RHO_Y * xc) + W_PHYS * Math.exp(RHO_Y * xp)) / RHO_Y;
}

type TauMode = '比值' | '水平' | '产出';
const T_KEYS: readonly TauMode[] = ['比值', '水平', '产出'];

function sse(pts: readonly Point[], sr: Series, tau: number, theta: number, GAGI: number, mode: TauMode, a: Float64Array[]): number {
  simulateAHat(sr, tau, theta, GAGI, a);
  let s = 0, n = 0;
  if (mode === '产出') {
    const lnYa = new Float64Array(sr.K + 1);
    const six = new Array<number>(CATS.length).fill(0);
    let lnMult0 = NaN;
    for (let k = 1; k <= sr.K; k++) {
      for (let j = 0; j < CATS.length; j++) {
        const v = j < N_COG ? a[j][k] : (sr.phys.get(j)?.[k] ?? NaN);
        six[j] = Number.isFinite(v) ? v : CATS[j].done0;
      }
      const lm = lnMultOf(six);
      if (k === 1) lnMult0 = lm;
      lnYa[k] = lnYa[k - 1] + (((lm - lnMult0) - lnYa[k - 1]) / tau) * DT;
    }
    for (const p of pts) {
      if (p.m < 2 || p.o.gwp === null) continue;
      const obs = Math.log(p.o.gwp / Y0_USD) - GWP_BASE_GROWTH * ((p.m - 2) / 52);
      const d = lnYa[p.m - 1] - obs;
      s += d * d; n++;
    }
    return n > 0 ? s / n : Infinity;
  }
  for (const p of pts) {
    for (let j = 0; j < N_COG; j++) {
      if (mode === '水平') {
        const v = p.o.aAbs[j];
        if (v !== null) { const d = logit(a[j][p.m]) - logit(v); s += d * d; n++; }
      } else if (j !== 1) {
        const v = p.o.aRatio[j];
        if (v !== null && v > 0) { const d = Math.log(a[j][p.m] / a[1][p.m]) - Math.log(v); s += d * d; n++; }
      }
    }
  }
  return n > 0 ? s / n : Infinity;
}

/** v1.5：θ 的搜索范围（对数网格；先验 90% 区间 0.02–0.25，封顶 1）。tauDep 的范围同 v1.4：0.3–30 年。 */
const TH_LO = 0.005, TH_HI = 1, TAU_LO = 0.3, TAU_HI = 30;

/** (tauDep, θ) 联合拟合（v1.5）：对数网格（tauDep 61 点、θ 17 点）加四轮 9 × 9 的局部细化（每轮步长缩到 1/4）。 */
function fitTau(pts: readonly Point[], GAGI: number, mode: TauMode): { tau: number; theta: number } {
  const sr = buildSeries(pts);
  const a = COG.map(() => new Float64Array(sr.K + 1));
  const f = (tau: number, th: number): number => sse(pts, sr, tau, th, GAGI, mode, a);
  let best = { tau: NaN, theta: NaN, v: Infinity };
  const search = (tLo: number, tHi: number, nt: number, hLo: number, hHi: number, nh: number): void => {
    for (let i = 0; i <= nt; i++) {
      const tau = tLo * Math.pow(tHi / tLo, i / nt);
      for (let h = 0; h <= nh; h++) {
        const theta = hLo * Math.pow(hHi / hLo, h / nh);
        const v = f(tau, theta);
        if (v < best.v) best = { tau, theta, v };
      }
    }
  };
  search(TAU_LO, TAU_HI, 60, TH_LO, TH_HI, 16);
  if (!Number.isFinite(best.tau)) return { tau: NaN, theta: NaN };
  let dt = Math.pow(TAU_HI / TAU_LO, 2 / 60), dh = Math.pow(TH_HI / TH_LO, 2 / 16);
  for (let it = 0; it < 4; it++) {
    search(Math.max(TAU_LO, best.tau / dt), Math.min(TAU_HI, best.tau * dt), 8, Math.max(TH_LO, best.theta / dh), Math.min(TH_HI, best.theta * dh), 8);
    dt = Math.pow(dt, 1 / 4); dh = Math.pow(dh, 1 / 4);
  }
  return { tau: best.tau, theta: best.theta };
}

// ---------------------------------------------------------------------------
// 一局一年的攻击
// ---------------------------------------------------------------------------

const G_KEYS = ['回归/季', '回归/全', '前沿/季', '前沿/全'] as const;
/** T：tauDep；Th：θ（v1.5，与 tauDep 同一次拟合）。 */
type Est = { G: Record<string, number>; T: Record<string, number>; Th: Record<string, number> };

function attack(run: Run, view: View, year: number): Est {
  const end = year * YEAR + 1;
  const pts = points(run, view, end);
  const recent = pts.map((p) => p.time > end - QUARTER);
  const reg = pts.map((p) => regress(p.o)), fr = pts.map((p) => viaFrontier(p.o));
  const G: Record<string, number> = {
    '回归/季': median(reg.filter((_x, i) => recent[i])), '回归/全': median(reg),
    '前沿/季': median(fr.filter((_x, i) => recent[i])), '前沿/全': median(fr),
  };
  const gHat = median(Object.values(G));
  const gUse = Number.isFinite(gHat) ? gHat : 5;
  const T: Record<string, number> = {}, Th: Record<string, number> = {};
  for (const k of T_KEYS) { const f = fitTau(pts, gUse, k); T[k] = f.tau; Th[k] = f.theta; }
  return { G, T, Th };
}

// ---------------------------------------------------------------------------
// 研究页签（修复包 G5，R-33）：研究速度、研发人力、支出预览 → α_L、G_AR、a_R0、α_X（J 的 research_leak.mts）
// ---------------------------------------------------------------------------

const R_KEYS = ['G_AR', 'aR0', 'aL', 'aX'] as const;
type RKey = (typeof R_KEYS)[number];
/** 进退出码的三个（见文件头）；α_X 只报告。 */
const R_JUDGED: readonly RKey[] = ['G_AR', 'aR0', 'aL'];
const RES_L0 = GROK_RESEARCH_USD_PER_YEAR_START / START.engineering.researcherCostPerYear.value;   // 同 tech.startLabor
const LOGIT_AR = logit(AR_SHARE_AT_AR);
const priorOf = (k: string): (typeof PRIORS)[number] => { const p = PRIORS.find((x) => x.key === k); if (!p) throw new Error(`没有 ${k} 的先验`); return p; };
const AR0_PRIOR = priorOf('aR0'), AX_PRIOR = priorOf('aX');
if (AR0_PRIOR.kind !== 'uniform' || AX_PRIOR.kind !== 'normal') throw new Error('check-leak.ts 假定 a_R0 的先验是均匀分布、α_X 的是截断正态');
const AR0_LO = AR0_PRIOR.min, AR0_HI = AR0_PRIOR.max, AX_LO = AX_PRIOR.clampLo, AX_HI = AX_PRIOR.clampHi;
const G_AR_HI = 25;
/** 零信息的对照：先验中位那条世界线的四个参数（G_AR 由中位的 v、a_R0 按 v1.4 的式子推出，撞墙取 1；v1.3.1 是由 H_AR、H0、κ 推出）。 */
const R_PRIOR_MEDIAN: Record<RKey, number> = { G_AR: REF.G_AR, aR0: REF.aR0, aL: REF.aL, aX: REF.aX };

type RFit = Record<RKey, number> & { n: number };

// M5 I5c：拟合式换成游戏里实际用的 CES（tech.techResearchSpeed：L0·e^{CES(ln(L/L0), ln X)}·m·监管倍数，world.researchCesIndexLn，
// 两个投入都以 2027 年初为 1）。替代弹性取公开参数的 σ_R（先验中位，攻击者知道代码与公开常数）；α_L、α_X 是候选值。
const RES_RHO = researchCesRho(REF);
const RES_P: WorldParams = { ...REF };   // 只换 aL、aX 的可变副本（热循环里不分配）
const resCesLn = (aL: number, aX: number, lnL: number, lnX: number): number => {
  if (RES_RHO === 0) return aL * lnL + aX * lnX;   // σ_R = 1：柯布-道格拉斯原式
  RES_P.aL = aL; RES_P.aX = aX;
  return researchCesIndexLn(RES_P, RES_RHO, lnL, lnX);
};
/** 支出预览解 α_L 的区间（先验截断范围之外再放宽一倍，免得截在边上）。 */
const AL_LO = 0.01, AL_HI = 1.8;

/**
 * 给定 α_X，从一档支出预览解 α_L：ln(S2/S1) = CES(ln(L2/L0), ln X) − CES(ln(L1/L0), ln X)（同一天，X 与 m 约掉）。
 * 这个差对 α_L 单调增（∂CES/∂lnL = (α_L+α_X)·w_L，两个因子都随 α_L 增），二分。解不在 [AL_LO, AL_HI] 里时 NaN。
 */
function solveAL(aX: number, lnS: number, lnL1: number, lnL2: number, lnX: number): number {
  const f = (aL: number): number => resCesLn(aL, aX, lnL2, lnX) - resCesLn(aL, aX, lnL1, lnX) - lnS;
  let lo = AL_LO, hi = AL_HI;
  if (!(f(lo) <= 0 && f(hi) >= 0)) return NaN;
  for (let i = 0; i < 60; i++) { const mid = 0.5 * (lo + hi); if (f(mid) < 0) lo = mid; else hi = mid; }
  return 0.5 * (lo + hi);
}

/** 到 rows 末尾为止的研究页签攻击；rounded = 研究速度、人力、X 按界面的 formatNumber 三位有效数字。点不够时 null。 */
function researchFit(rows: readonly Row[], rounded: boolean): RFit | null {
  const q = (x: number): number => (rounded ? parseNum(formatNumber(x)) : x);
  let pv: { lnS: number; lnL1: number; lnL2: number; lnX: number } | null = null;   // 最近一个观测日的支出预览
  for (let i = rows.length - 1; i >= 0 && pv === null; i--) {
    const r = rows[i].rs, v = rows[i].res;
    if (!r || !v) continue;
    const S1 = q(r.S1), S2 = q(r.S2), L1 = q(r.L1), L2 = q(r.L2), x = q(v.x);
    if (S1 > 0 && S2 > 0 && L1 > 0 && L2 > L1 && x > 0) pv = { lnS: Math.log(S2 / S1), lnL1: Math.log(L1 / RES_L0), lnL2: Math.log(L2 / RES_L0), lnX: Math.log(x) };
  }
  if (pv === null) return null;
  const PV = pv;
  const ys: number[] = [], lls: number[] = [], lx: number[] = [], gs: number[] = [];
  for (const r of rows) {
    const v = r.res;
    if (v === null || v.arPublic || v.reg < 1) continue;
    const S = q(v.S), L = q(v.L), x = q(v.x);
    if (!(S > 0 && L > 0 && x > 0)) continue;
    ys.push(Math.log(S / RES_L0)); lls.push(Math.log(L / RES_L0)); lx.push(Math.log(x)); gs.push(v.G);
  }
  const n = ys.length;
  if (n < 8) return null;
  // y = CES(ln(L/L0), ln X; α_L(α_X), α_X) + ln m(G_p; a_R0, G_AR)。α_X 一维网格，α_L 由预览按 α_X 解出；(a_R0, G_AR) 网格同前。
  const rr = new Float64Array(n);
  let best = { sse: Infinity, aR0: NaN, G_AR: NaN, aX: NaN, aL: NaN };
  const search = (aLo: number, aHi: number, gLo: number, gHi: number, nn: number, xLo: number, xHi: number, nx: number): void => {
    const cs: { aX: number; aL: number; c: Float64Array }[] = [];
    for (let h = 0; h <= nx; h++) {
      const aX = xLo + ((xHi - xLo) * h) / nx, aL = solveAL(aX, PV.lnS, PV.lnL1, PV.lnL2, PV.lnX);
      if (!Number.isFinite(aL)) continue;
      const c = new Float64Array(n);
      for (let k = 0; k < n; k++) c[k] = ys[k] - resCesLn(aL, aX, lls[k], lx[k]);   // y − CES
      cs.push({ aX, aL, c });
    }
    for (let i = 0; i <= nn; i++) {
      const aR0 = aLo + ((aHi - aLo) * i) / nn, a = logit(aR0);
      for (let j = 0; j <= nn; j++) {
        const GAR = gLo + ((gHi - gLo) * j) / nn;
        for (let k = 0; k < n; k++) rr[k] = Math.log(1 - sig(a + ((LOGIT_AR - a) * gs[k]) / GAR));   // −ln m
        for (const { aX, aL, c } of cs) {
          let e2 = 0;
          for (let k = 0; k < n; k++) { const e = c[k] + rr[k]; e2 += e * e; }
          if (e2 < best.sse) best = { sse: e2, aR0, G_AR: GAR, aX, aL };
        }
      }
    }
  };
  search(AR0_LO, AR0_HI, G_THRESHOLD_FLOOR, G_AR_HI, 120, AX_LO, AX_HI, 40);
  if (!Number.isFinite(best.sse)) return null;
  for (let it = 0; it < 4; it++) {
    const da = (((AR0_HI - AR0_LO) / 120) * 4) / Math.pow(4, it), dg = (((G_AR_HI - G_THRESHOLD_FLOOR) / 120) * 4) / Math.pow(4, it);
    const dx = (((AX_HI - AX_LO) / 40) * 4) / Math.pow(4, it);
    search(Math.max(AR0_LO, best.aR0 - da), Math.min(AR0_HI, best.aR0 + da), Math.max(G_THRESHOLD_FLOOR, best.G_AR - dg), Math.min(G_AR_HI, best.G_AR + dg), 60,
      Math.max(AX_LO, best.aX - dx), Math.min(AX_HI, best.aX + dx), 16);
  }
  return { G_AR: best.G_AR, aR0: best.aR0, aL: best.aL, aX: best.aX, n };
}

// ---------------------------------------------------------------------------
// 每瓦算力（M5 P5，复核 J 2.3）：eff 的周增量 = gEff0·(1 + aCog)·slow·dt → G_AGI、tauDep（gEff0 只报告）
// ---------------------------------------------------------------------------

const H100_FLOPS_PER_J = START.engineering.chipEfficiencyH100.value;
const W_COG_SHARE = COG.map((j) => CATS[j].w / W_COG);
const FPW_G_HI = 20, FPW_TAU_LO = 0.3, FPW_TAU_HI = 30;

/** 三位有效数字（formatFlops 的位数）。 */
const round3 = (x: number): number => Number(x.toPrecision(3));
/** 三位有效数字里 r 的下一个值（r 本身是三位有效数字）。 */
function next3(r: number): number {
  const step = Math.pow(10, Math.floor(Math.log10(r)) - 2);
  return round3((Math.round(r / step) + 1) * step);
}
const effOf = (fpw: number): number => Math.log10(fpw / H100_FLOPS_PER_J);

/** （修前）可用的世界步 m（第 m 步的 eff 增量，m = 前一个观测日的世界步数）与 ln 增量：逐日真值的相邻两周之差。 */
function fpwIncData(run: Run, end: number): { steps: number[]; lnD: number[] } {
  const rows = run.rows.filter((r) => r.day <= end && r.day % 7 === 1);
  const steps: number[] = [], lnD: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    if (b.day - a.day !== 7 || a.govPublic || b.govPublic) continue;
    const d = effOf(b.fpwTrue) - effOf(a.fpwTrue);
    if (!(d > 0)) continue;
    steps.push((a.day - 1) / 7); lnD.push(Math.log(d));
  }
  return { steps, lnD };
}

/** 水平拟合的点：x = 世界步数（可以是半步），y = eff = log10(每瓦算力 ÷ H100)。 */
interface LevelPt { x: number; y: number }
type FpwSource = 'public' | 'publicRounded' | 'read' | 'tickOld' | 'tickNew';
const FPW_SOURCES: FpwSource[] = ['public', 'publicRounded', 'read', 'tickOld', 'tickNew'];
const FPW_SOURCE_NAMES: Record<FpwSource, string> = {
  public: '公开值·精确（判据）', publicRounded: '公开值·舍入', read: '读数本身', tickOld: '修前·盯跳变', tickNew: '公开值·盯跳变',
};

/** 到第 end 天为止某一来源的水平点；另报三位有效数字的跳变次数与其中不在出读数第二天的次数（公开值应为 0）。 */
function fpwLevelData(run: Run, src: FpwSource, end: number): { pts: LevelPt[]; offTicks: number; ticks: number } {
  const weekly = run.rows.filter((r) => r.day <= end && r.day % 7 === 1);
  const pts: LevelPt[] = [];
  let offTicks = 0, ticks = 0;
  if (src === 'public' || src === 'publicRounded' || src === 'read') {
    for (const r of weekly) {
      if (r.day <= 1 || (r.day - 1) % QUARTER !== 0 || r.govPublic) continue;
      const v = src === 'read' ? r.fpwRead : src === 'public' ? r.fpw : round3(r.fpw);
      if (v === null || !(v > 0)) continue;
      pts.push({ x: (r.day - 1) / 7, y: effOf(v) });
    }
    return { pts, offTicks, ticks };
  }
  for (let i = 1; i < weekly.length; i++) {
    const a = weekly[i - 1], b = weekly[i];
    if (b.day - a.day !== 7) continue;
    const u = round3(src === 'tickOld' ? a.fpwTrue : a.fpw), v = round3(src === 'tickOld' ? b.fpwTrue : b.fpw);
    if (v === u) continue;
    ticks++;
    if (src === 'tickNew') {
      // 公开值只在出读数的第二天（第 91q+1 天）变；跳变那天的显示就是舍入后的季度值，知道它对应第 13q 步
      if ((b.day - 1) % QUARTER !== 0) offTicks++;
      else if (!b.govPublic) pts.push({ x: (b.day - 1) / 7, y: effOf(v) });
      continue;
    }
    if (a.govPublic || b.govPublic || v < u) continue;
    // 相邻两个观测日之间恰好一个世界步：真值在这一步跨过了 u、v 之间的每条舍入边界，记 (半步, 边界)
    let r = u;
    for (let guard = 0; r < v && guard < 1000; guard++) {
      const nx = next3(r);
      pts.push({ x: (a.day - 1) / 7 + 0.5, y: effOf((r + nx) / 2) });
      r = nx;
    }
  }
  return { pts, offTicks, ticks };
}

/** 按世界层的式子推认知四类的 aHat：out[k] = 第 k 次松弛之后的 aCog（第 m 步用 k = m + 1）。G[k] 是第 k 次松弛用的前沿 G。 */
function simulateACog(G: Float64Array, K: number, tau: number, theta: number, GAGI: number, a: Float64Array, Gj: Float64Array, out: Float64Array): void {
  for (let j = 0; j < N_COG; j++) { a[j] = CATS[j].done0; Gj[j] = Math.max(G_THRESHOLD_FLOOR, GAGI + CATS[j].off); }
  out[0] = NaN;
  for (let k = 1; k <= K; k++) {
    const g = G[k];
    const speed = 1 + DEPLOY_SPEEDUP_EXTRA * sig(DEPLOY_SPEEDUP_SLOPE * (g - GAGI));
    let ac = 0;
    for (let j = 0; j < N_COG; j++) {
      const tgt = sig(L0[j] + (LOGIT95 - L0[j]) * (g / Gj[j]));
      a[j] = deployStep(a[j], tgt, (tau * CATS[j].lag) / speed, theta, CATS[j].bass);   // v1.5：Bass 形（θ 与 tauDep 一起拟合）
      ac += W_COG_SHARE[j] * a[j];
    }
    out[k] = ac;
  }
}

type FpwFit = { G_AGI: number; tauDep: number; theta: number; gEff0: number; n: number };

/** 前沿 G 的逐步序列（第 0..K 次松弛；超出观测的部分取最后一个）；没有前沿 G 时 null。 */
function frontierSeries(run: Run, view: View, end: number, K: number): Float64Array | null {
  const sr = buildSeries(points(run, view, end));
  const G = new Float64Array(K + 1);
  for (let k = 0; k <= K; k++) G[k] = sr.G[Math.min(k, sr.K)];
  return G.every(Number.isFinite) ? G : null;
}

/** v1.5：每瓦算力拟合里 θ 的粗网格点数（[TH_LO, TH_HI] 的对数网格）与细化时每维的格数。 */
const FPW_TH_N = 8, FPW_REFINE_N = 8;

/**
 * (G_AGI, tauDep, θ) 网格加四轮细化（v1.5 加 θ 一维）；tryAt 返回残差平方和与那一点的 ln gEff0。粗网格：θ 取 9 个对数点，每个 θ 上
 * (G_AGI, tauDep) 41 × 41；细化：三维 9 × 9 × 9 的局部网格，每轮步长缩到 1/4。
 */
function gridFit(tryAt: (GAGI: number, tau: number, theta: number) => { e: number; lg: number }): { G_AGI: number; tau: number; theta: number; lg: number } {
  let best = { e: Infinity, G_AGI: NaN, tau: NaN, theta: NaN, lg: NaN };
  const search = (gLo: number, gHi: number, tLo: number, tHi: number, m: number, hLo: number, hHi: number, nh: number): void => {
    for (let h = 0; h <= nh; h++) {
      const theta = nh === 0 ? hLo : hLo * Math.pow(hHi / hLo, h / nh);
      for (let i = 0; i <= m; i++) for (let j = 0; j <= m; j++) {
        const GAGI = gLo + ((gHi - gLo) * i) / m, tau = tLo * Math.pow(tHi / tLo, j / m);
        const r = tryAt(GAGI, tau, theta);
        if (r.e < best.e) best = { e: r.e, G_AGI: GAGI, tau, theta, lg: r.lg };
      }
    }
  };
  search(G_THRESHOLD_FLOOR, FPW_G_HI, FPW_TAU_LO, FPW_TAU_HI, 40, TH_LO, TH_HI, FPW_TH_N);
  let dg = ((FPW_G_HI - G_THRESHOLD_FLOOR) / 40) * 2, dt = Math.pow(FPW_TAU_HI / FPW_TAU_LO, 2 / 40), dh = Math.pow(TH_HI / TH_LO, 2 / FPW_TH_N);
  for (let it = 0; it < 4; it++) {
    search(Math.max(G_THRESHOLD_FLOOR, best.G_AGI - dg), Math.min(FPW_G_HI, best.G_AGI + dg), Math.max(FPW_TAU_LO, best.tau / dt), Math.min(FPW_TAU_HI, best.tau * dt), FPW_REFINE_N,
      Math.max(TH_LO, best.theta / dh), Math.min(TH_HI, best.theta * dh), FPW_REFINE_N);
    dg /= 4; dt = Math.pow(dt, 1 / 4); dh = Math.pow(dh, 1 / 4);
  }
  return best;
}

/** （修前）周增量拟合（P5 的原攻击）：ln 增量 − ln((1 + aCog)·dt) 的均值是 ln gEff0。点不够或没有前沿 G 时 null。 */
function fpwIncFit(run: Run, year: number): FpwFit | null {
  const end = year * YEAR + 1;
  const data = fpwIncData(run, end);
  const n = data.steps.length;
  if (n < 8) return null;
  const K = data.steps[n - 1] + 1;
  const G = frontierSeries(run, 'exact', end, K);
  if (!G) return null;
  const a = new Float64Array(N_COG), Gj = new Float64Array(N_COG), ac = new Float64Array(K + 1), r = new Float64Array(n);
  const best = gridFit((GAGI, tau, theta) => {
    simulateACog(G, K, tau, theta, GAGI, a, Gj, ac);
    let s1 = 0;
    for (let i = 0; i < n; i++) { r[i] = data.lnD[i] - Math.log((1 + ac[data.steps[i] + 1]) * DT); s1 += r[i]; }
    const lg = s1 / n;
    let e2 = 0;
    for (let i = 0; i < n; i++) e2 += (r[i] - lg) * (r[i] - lg);
    return { e: e2, lg };
  });
  return { G_AGI: best.G_AGI, tauDep: best.tau, theta: best.theta, gEff0: Math.exp(best.lg), n };
}

/** 水平拟合：y_i ≈ gEff0 · S(x_i)，S(n) = Σ_{m<n} (1 + aCog_{m+1})·dt（半步加一半）；gEff0 闭式。点不够或没有前沿 G 时 null。 */
function fpwLevelFit(run: Run, src: FpwSource, year: number): (FpwFit & { offTicks: number; ticks: number }) | null {
  const end = year * YEAR + 1;
  const { pts, offTicks, ticks } = fpwLevelData(run, src, end);
  const n = pts.length;
  if (n < 3) return null;
  const K = Math.ceil(Math.max(...pts.map((p) => p.x))) + 1;
  const G = frontierSeries(run, src === 'publicRounded' || src === 'tickNew' ? 'rounded' : 'exact', end, K);
  if (!G) return null;
  const a = new Float64Array(N_COG), Gj = new Float64Array(N_COG), ac = new Float64Array(K + 1), S = new Float64Array(K + 1), sx = new Float64Array(n);
  const best = gridFit((GAGI, tau, theta) => {
    simulateACog(G, K, tau, theta, GAGI, a, Gj, ac);
    S[0] = 0;
    for (let k = 1; k <= K; k++) S[k] = S[k - 1] + (1 + ac[k]) * DT;
    let sy = 0, ss = 0;
    for (let i = 0; i < n; i++) {
      const fl = Math.floor(pts[i].x), fr = pts[i].x - fl;
      sx[i] = S[fl] + (fr > 0 ? fr * (1 + ac[fl + 1]) * DT : 0);
      sy += sx[i] * pts[i].y; ss += sx[i] * sx[i];
    }
    const g = ss > 0 ? sy / ss : 0;
    let e2 = 0;
    for (let i = 0; i < n; i++) e2 += (pts[i].y - g * sx[i]) * (pts[i].y - g * sx[i]);
    return { e: e2, lg: Math.log(g) };
  });
  return { G_AGI: best.G_AGI, tauDep: best.tau, theta: best.theta, gEff0: Math.exp(best.lg), n, offTicks, ticks };
}

// ---------------------------------------------------------------------------
// 推进速度与用电冲击（M5 J5，W-22；复核 J 2.3、M4-M 遗留第 2 条）
// ---------------------------------------------------------------------------

const LN10 = Math.LN10;
/** 推进速度一节判的参数（gS0eff 是派生量，只报告）、用电一节判的参数。 */
const PACE_KEYS = ['kappa', 'H0', 'gS0', 'gS0eff'] as const;
const POWER_KEYS = ['gK0', 'psiMax', 'b0', 'gB'] as const;
type PowerKey = (typeof POWER_KEYS)[number];
/** 信号面板要取分位数的全部键。 */
const PANEL_KEYS: readonly string[] = ['G_AGI', 'tauDep', 'depTheta', ...R_KEYS, ...PACE_KEYS, ...POWER_KEYS];
/** 攻击者对 m_L0^α_L 的最好猜测：先验中位那条世界线的值。 */
const SW_FACTOR_REF = SW_FACTOR(REF);
/** 零信息的对照：先验中位那条世界线的值。 */
const PRIOR_MEDIAN_ALL: Record<string, number> = {
  kappa: REF.kappa, H0: REF.H0, gS0: REF.gS0, gS0eff: REF.gS0 * SW_FACTOR_REF, gK0: REF.gK0, psiMax: REF.psiMax, b0: REF.b0, gB: REF.gB,
};

/** 一季的快照读数（攻击者从界面反解；record 里与快照逐项核对过）。 */
export interface QSnap {
  /** 市场数据的日期（第 91q 天）；k = 快照对应的世界步数（快照在第 91q − 1 天 tick 8、世界层那天走步之前取：k = 13q − 1，开局 0）。 */
  asOf: number;
  k: number;
  /** 前沿 G、推进速度（OOM/年；折不出时 null）、前沿算力进步与软件效率进步（OOM）。 */
  G: number;
  rate: number | null;
  hw: number;
  sw: number;
  /** 全球 AI 用电，GW；电力封顶。 */
  powGW: number;
  /** 这一季的电力封顶（组内任一观测日算得出就有；都算不出时 null，不进损失）。 */
  binds: boolean | null;
  /** 公开每瓦算力的 eff = log10(值 ÷ H100)：第 91q + 1 天的值 = 第 91q 天那组读数，对应世界步数 k + 1。 */
  eff: number;
  /** 快照反推的认知四类已交给 AI 的份额（按权重平均；反推不出的类取 done0）。 */
  aCog: number;
  /** 日志里寒冬公开在进行中；监管减速已公开。 */
  winter: boolean;
  gov: boolean;
}
/** 一组季度读数里的时间跨度（小时）与翻倍天数（读数日 = 第 91q 天，世界步数 13q）。 */
export interface HRead { day: number; H: number; DD: number }

/** 到第 end 天为止每季一个快照读数（每组取市场数据日期之后的第一个观测日）。 */
function quarterSnaps(run: Run, end: number): QSnap[] {
  const first = new Map<number, Row>(), binds = new Map<number, boolean>();
  for (const r of run.rows) {
    if (r.day > end) break;
    if (!first.has(r.asOf)) first.set(r.asOf, r);
    if (r.snapBinds !== null && !binds.has(r.asOf)) binds.set(r.asOf, r.snapBinds);
  }
  return [...first.entries()].sort((a, b) => a[0] - b[0]).map(([asOf, r]) => {
    if (asOf % QUARTER !== 0) throw new Error(`市场数据日期 ${asOf} 不在季度边界上（check-leak 假定快照第 91q − 1 天取、记作第 91q 天）`);
    const o = observe(r, 'exact');
    let ac = 0;
    for (let j = 0; j < N_COG; j++) ac += W_COG_SHARE[j] * (o.aAbs[j] ?? CATS[j].done0);
    return {
      asOf, k: asOf === 0 ? 0 : (13 * asOf) / QUARTER - 1, G: r.frontierG, rate: r.snapRate, hw: r.snapHw, sw: r.snapSw, powGW: r.snapPowGW, binds: binds.get(asOf) ?? null,
      eff: effOf(r.fpw), aCog: ac, winter: r.winterPublic, gov: r.govPublic,
    };
  });
}

export type PaceMethod = '水平' | '比值' | '差分';
export const PACE_METHODS: readonly PaceMethod[] = ['水平', '比值', '差分'];

/** κ、H0：H = H0·10^(κG)，G 用快照（见文件头）。点不够时 null。 */
export function paceFit(snaps: readonly QSnap[], reads: readonly HRead[], method: PaceMethod): { kappa: number; H0: number } | null {
  const byAsOf = new Map(snaps.map((q) => [q.asOf, q] as const));
  const lh: number[] = [], gs: number[] = [], ks: number[] = [];
  const yrs = QUARTER / YEAR;
  for (const r of reads) {
    const q = byAsOf.get(r.day);
    if (!q || !(r.H > 0)) continue;
    const p = byAsOf.get(r.day - QUARTER);
    lh.push(Math.log10(r.H)); gs.push(q.G + (q.rate ?? 0) * DT);
    if (method === '水平' || !(r.DD > 0 && r.DD < SIGNAL_DOUBLING_DAYS_CAP)) continue;
    let rate = NaN;
    if (method === '比值') {
      if (q.rate !== null && q.rate > 0) rate = p && p.rate !== null && p.rate > 0 ? Math.sqrt(q.rate * p.rate) : q.rate;
    } else if (p) rate = (q.G - p.G) / yrs;
    if (rate > 0) ks.push((DD_DAYS_PER_YEAR * Math.log10(2)) / (r.DD * rate));
  }
  const n = lh.length;
  if (method === '水平') {
    if (n < 2) return null;
    const mg = gs.reduce((a, b) => a + b, 0) / n, mh = lh.reduce((a, b) => a + b, 0) / n;
    let sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sxx += (gs[i] - mg) ** 2; sxy += (gs[i] - mg) * (lh[i] - mh); }
    if (!(sxx > 1e-12)) return null;
    const kappa = sxy / sxx;
    return { kappa, H0: Math.pow(10, mh - kappa * mg) };
  }
  const kappa = median(ks);
  if (!Number.isFinite(kappa) || n === 0) return null;
  return { kappa, H0: Math.pow(10, median(lh.map((x, i) => x - kappa * gs[i]))) };
}

export type SwMethod = '一年斜率' | '二次';
export const SW_METHODS: readonly SwMethod[] = ['一年斜率', '二次'];

/** 起点的软件进步 gS0·m_L0^α_L（OOM/年）：软件效率进步对时间过原点回归（见文件头）。点不够时 null。 */
export function softwareFit(snaps: readonly QSnap[], method: SwMethod): number | null {
  const pts = snaps.filter((q) => q.k > 0 && (method === '二次' || q.k * DT <= 1 + 1e-9));
  if (method === '一年斜率') {
    if (pts.length < 1) return null;
    let sty = 0, stt = 0;
    for (const q of pts) { const t = q.k * DT; sty += t * q.sw; stt += t * t; }
    return sty / stt;
  }
  if (pts.length < 3) return null;
  let s2 = 0, s3 = 0, s4 = 0, y1 = 0, y2 = 0;
  for (const q of pts) { const t = q.k * DT; s2 += t * t; s3 += t ** 3; s4 += t ** 4; y1 += t * q.sw; y2 += t * t * q.sw; }
  const det = s2 * s4 - s3 * s3;
  return Math.abs(det) > 1e-15 ? (y1 * s4 - y2 * s3) / det : null;
}

/** 用电攻击的一组输入（逐周，k = 0..K）。 */
export interface PowerInputs {
  K: number;
  aCog: Float64Array;
  /** 每瓦算力的增速，nat/年 = LN10·gEff0·(1 + aCog)。 */
  gEff: Float64Array;
  winter: Uint8Array;
  obs: { k: number; lnPsnap: number; lnPhw: number; binds: boolean | null }[];
  gEff0: number;
}

/** 由季度快照读数（监管减速公开之前的）与逐周的公开寒冬拼出用电攻击的输入；点不够时 null。 */
export function powerInputs(snaps: readonly QSnap[], winterAt: (k: number) => boolean): PowerInputs | null {
  const use: QSnap[] = [];
  for (const q of snaps) { if (q.gov) break; use.push(q); }
  const pts = use.filter((q) => q.k > 0);
  if (pts.length < 2) return null;
  const K = use[use.length - 1].k + 1;
  const aCog = new Float64Array(K + 2);
  let i = 0;
  for (let k = 0; k <= K + 1; k++) {
    while (i + 1 < use.length && use[i + 1].k <= k) i++;
    const a = use[i], b = use[i + 1];
    aCog[k] = !b || k <= a.k ? a.aCog : a.aCog + ((k - a.k) / (b.k - a.k)) * (b.aCog - a.aCog);
  }
  const S = new Float64Array(K + 3);
  for (let k = 0; k <= K + 1; k++) S[k + 1] = S[k] + (1 + aCog[k]) * DT;
  let sy = 0, ss = 0;
  for (const q of pts) { const x = S[q.k + 1]; sy += x * q.eff; ss += x * x; }
  const gEff0 = ss > 0 ? sy / ss : 0;
  const gEff = new Float64Array(K + 2), winter = new Uint8Array(K + 2);
  for (let k = 0; k <= K + 1; k++) { gEff[k] = LN10 * gEff0 * (1 + aCog[k]); winter[k] = winterAt(k) ? 1 : 0; }
  const obs = pts.map((q) => ({
    k: q.k, lnPsnap: Math.log(q.powGW / P0_GW), lnPhw: LN10 * (q.hw - (q.eff - gEff0 * (1 + aCog[q.k]) * DT)), binds: q.binds,
  }));
  return { K, aCog, gEff, winter, obs, gEff0 };
}

/** 用哪几样：快照用电、算力进步 − 每瓦算力、电力封顶。 */
export interface PowerUse { snap: boolean; hw: boolean; binds?: boolean }
export type PowerTheta = Record<PowerKey, number>;
const GKINF_REF = REF.gKinf;
const SD_SNAP = MARKET_SHOCK_POWER_SD, SD_HW = MARKET_SHOCK_FRONTIER_SD_OOM * LN10;
const BIND_PENALTY = 10;

/** 按世界层的式子逐周推 lnP、lnB（world.ts deriveWorld 的算力一段），返回损失（见文件头）。 */
export function powerLoss(inp: PowerInputs, th: PowerTheta, use: PowerUse): number {
  const lgB = Math.log(th.gB), cap = LN10 * FAB_CAP_OOM, den = th.psiMax - PSI0;
  let lnP = 0, lnB = Math.log(th.b0 / P0_GW), L = 0, oi = 0;
  const obs = inp.obs;
  for (let k = 0; k < inp.K; k++) {
    const w = inp.winter[k] === 1;
    let gC: number;
    if (w) gC = LN10 * GKINF_REF * WINTER_COMPUTE_FACTOR;
    else {
      const psi = PSI0 * Math.exp(lnP - GWP_BASE_GROWTH * k * DT);
      let head = den > 0 ? (th.psiMax - psi) / den : 0;
      head = head < 0 ? 0 : head > 1 ? 1 : head;
      gC = LN10 * (GKINF_REF + (th.gK0 - GKINF_REF) * head);
    }
    gC += LN10 * COG_COMPUTE_BOOST * inp.aCog[k];
    if (gC > cap) gC = cap;
    let gP = gC - inp.gEff[k];
    if (gP < 0) gP = 0;
    const gPmax = Math.exp(lnB - lnP);
    let bind = false;
    if (gP > gPmax) { gP = gPmax; bind = true; }
    while (oi < obs.length && obs[oi].k === k) {
      const o = obs[oi++];
      if (use.snap) L += (lnP - o.lnPsnap) ** 2 / (SD_SNAP * SD_SNAP);
      if (use.hw) L += (lnP - o.lnPhw) ** 2 / (SD_HW * SD_HW);
      if (use.binds !== false && o.binds !== null && bind !== o.binds) L += BIND_PENALTY;
    }
    lnB += (w ? 0 : lgB) * DT;
    lnP += gP * DT;
  }
  return L;
}

/** 网格的范围（对数均匀）：比先验的 90% 区间宽得多。 */
const POWER_LO: Record<PowerKey, number> = { gK0: 0.1, psiMax: 0.011, b0: 3, gB: 1.01 };
const POWER_HI: Record<PowerKey, number> = { gK0: 1.2, psiMax: 0.6, b0: 300, gB: 3 };
const POWER_GRID_N = 14;

const POWER_STARTS = 8;

/** 盒内的 Nelder–Mead（对数坐标；出盒的点投影回盒边）。 */
function nelderMead(f: (u: readonly number[]) => number, x0: readonly number[], step: readonly number[], lo: readonly number[], hi: readonly number[], iters: number): { x: number[]; v: number } {
  const n = x0.length;
  const clampU = (u: readonly number[]): number[] => u.map((x, i) => (x < lo[i] ? lo[i] : x > hi[i] ? hi[i] : x));
  const ev = (u: readonly number[]): { x: number[]; v: number } => { const x = clampU(u); return { x, v: f(x) }; };
  const simplex = [ev(x0)];
  for (let i = 0; i < n; i++) {
    const u = x0.slice();
    u[i] += x0[i] + step[i] <= hi[i] ? step[i] : -step[i];
    simplex.push(ev(u));
  }
  for (let it = 0; it < iters; it++) {
    simplex.sort((a, b) => a.v - b.v);
    const best = simplex[0], worst = simplex[n];
    if (Math.abs(worst.v - best.v) < 1e-10 * (1 + Math.abs(best.v)) && it > 20) break;
    const c = new Array<number>(n).fill(0);
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) c[i] += simplex[k].x[i] / n;
    const at = (t: number): { x: number[]; v: number } => ev(c.map((ci, i) => ci + t * (worst.x[i] - ci)));
    const r = at(-1);
    if (r.v < best.v) { const e = at(-2); simplex[n] = e.v < r.v ? e : r; continue; }
    if (r.v < simplex[n - 1].v) { simplex[n] = r; continue; }
    const k = r.v < worst.v ? at(-0.5) : at(0.5);
    if (k.v < Math.min(r.v, worst.v)) { simplex[n] = k; continue; }
    for (let j = 1; j <= n; j++) simplex[j] = ev(simplex[j].x.map((x, i) => best.x[i] + 0.5 * (x - best.x[i])));
  }
  simplex.sort((a, b) => a.v - b.v);
  return simplex[0];
}

/** (gK0, ψmax, b0, gB) 四维对数网格，再从网格上最好的 POWER_STARTS 个点各跑一次 Nelder–Mead（对数坐标）。 */
export function powerFit(inp: PowerInputs, use: PowerUse): PowerTheta & { loss: number } {
  const L = POWER_KEYS.map((k) => Math.log(POWER_LO[k])), H = POWER_KEYS.map((k) => Math.log(POWER_HI[k]));
  const st = L.map((l, i) => (H[i] - l) / (POWER_GRID_N - 1));
  const th: PowerTheta = { gK0: 0, psiMax: 0, b0: 0, gB: 0 };
  const f = (u: readonly number[]): number => {
    th.gK0 = Math.exp(u[0]); th.psiMax = Math.exp(u[1]); th.b0 = Math.exp(u[2]); th.gB = Math.exp(u[3]);
    return powerLoss(inp, th, use);
  };
  const top: { v: number; u: number[] }[] = [];
  const u = [0, 0, 0, 0];
  for (let a = 0; a < POWER_GRID_N; a++) for (let b = 0; b < POWER_GRID_N; b++) for (let c = 0; c < POWER_GRID_N; c++) for (let d = 0; d < POWER_GRID_N; d++) {
    u[0] = L[0] + st[0] * a; u[1] = L[1] + st[1] * b; u[2] = L[2] + st[2] * c; u[3] = L[3] + st[3] * d;
    const v = f(u);
    if (top.length < POWER_STARTS || v < top[top.length - 1].v) {
      top.push({ v, u: u.slice() });
      top.sort((x, y) => x.v - y.v);
      if (top.length > POWER_STARTS) top.pop();
    }
  }
  let best = { x: top[0].u, v: top[0].v };
  for (const t of top) {
    const r = nelderMead(f, t.u, st, L, H, 400);
    if (r.v < best.v) best = r;
  }
  return { gK0: Math.exp(best.x[0]), psiMax: Math.exp(best.x[1]), b0: Math.exp(best.x[2]), gB: Math.exp(best.x[3]), loss: best.v };
}

const POWER_USES: readonly [string, PowerUse][] = [
  ['合并', { snap: true, hw: true }], ['只快照', { snap: true, hw: false }], ['只算力进步', { snap: false, hw: true }], ['合并不看封顶', { snap: true, hw: true, binds: false }],
];
type Est2 = Record<string, Record<string, number | null>>;

/** 推进速度一节一局一年的估计：参数 → 方法 → 值。 */
function paceEstimates(run: Run, end: number): Est2 {
  const snaps = quarterSnaps(run, end);
  const reads = run.reads.filter((r) => r.day <= end);
  const out: Est2 = { kappa: {}, H0: {}, gS0: {}, gS0eff: {} };
  for (const m of PACE_METHODS) {
    const f = paceFit(snaps, reads, m);
    out.kappa[m] = f ? f.kappa : null; out.H0[m] = f ? f.H0 : null;
  }
  for (const m of SW_METHODS) {
    const g = softwareFit(snaps, m);
    out.gS0eff[m] = g; out.gS0[m] = g === null ? null : g / SW_FACTOR_REF;
  }
  return out;
}

/** 用电一节一局一年的估计。 */
function powerEstimates(run: Run, end: number): Est2 {
  const snaps = quarterSnaps(run, end);
  const wk = new Map<number, boolean>();
  for (const r of run.rows) if (r.day % 7 === 1) wk.set((r.day - 1) / 7, r.winterPublic);
  const inp = powerInputs(snaps, (k) => wk.get(k) ?? false);
  const out: Est2 = { gK0: {}, psiMax: {}, b0: {}, gB: {} };
  for (const [m, use] of POWER_USES) {
    const f = inp ? powerFit(inp, use) : null;
    for (const key of POWER_KEYS) out[key][m] = f ? f[key] : null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 主程序（J5 起包在 main() 里，测试可以 import 上面导出的拟合函数而不跑主程序；主体没有重新缩进）
// ---------------------------------------------------------------------------

function main(): void {
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const N = Number(pos[0] ?? 32), SEED0 = Number(pos[1] ?? 1), AFTER = Number(flag('--after') ?? 364), JSON_OUT = flag('--json');
const fmt = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : String(x));

const panel = panelPosterior;
const runs: Run[] = [];
for (let seed = SEED0; seed < SEED0 + N; seed++) {
  const run = playGame(seed, AFTER, 12 * YEAR, panel);
  runs.push(run);
  console.log(`种子 ${seed}：真 G_AGI ${fmt(run.truth.G_AGI)}、tauDep ${fmt(run.truth.tauDep)}、θ ${fmt(run.truth.depTheta, 3)}；阶段二第 ${run.phase2Day} 天，跑到第 ${run.days} 天，${run.rows.length} 个观测日，${fmt(run.secs, 1)} 秒`);
}

const VIEWS: View[] = ['exact', 'rounded', 'truth'];
const VIEW_NAMES: Record<View, string> = { exact: '精确', rounded: '舍入', truth: '修前' };
type Errs = Record<View, Record<string, number[]>>;
interface YearRes { gErr: Errs; tErr: Errs; hErr: Errs; gW: number[]; tW: number[]; hW: number[] }
const years: YearRes[] = [];
const perRun = runs.map((r) => ({ seed: r.seed, truth: r.truth, phase2Day: r.phase2Day, days: r.days, panel: r.panel, est: {} as Record<string, unknown> }));
for (let y = 1; y <= 3; y++) {
  const res: YearRes = { gErr: { exact: {}, rounded: {}, truth: {} }, tErr: { exact: {}, rounded: {}, truth: {} }, hErr: { exact: {}, rounded: {}, truth: {} }, gW: [], tW: [], hW: [] };
  for (const v of VIEWS) { for (const k of G_KEYS) res.gErr[v][k] = []; for (const k of T_KEYS) { res.tErr[v][k] = []; res.hErr[v][k] = []; } }
  console.log(`\n==== 第 ${y} 年末（每局：真值；面板 80% 区间；精确视图的估计）`);
  runs.forEach((run, ri) => {
    const pq = run.panel.find((p) => p.year === y);
    const gW = pq ? pq.q.G_AGI[2] - pq.q.G_AGI[0] : NaN, tW = pq ? Math.log10(pq.q.tauDep[2] / pq.q.tauDep[0]) : NaN;
    const hW = pq ? Math.log10(pq.q.depTheta[2] / pq.q.depTheta[0]) : NaN;
    res.gW.push(gW); res.tW.push(tW); res.hW.push(hW);
    let line = '';
    const est: Record<string, Est> = {};
    for (const v of VIEWS) {
      const e = attack(run, v, y);
      est[v] = e;
      for (const k of G_KEYS) res.gErr[v][k].push(e.G[k] - run.truth.G_AGI);
      for (const k of T_KEYS) { res.tErr[v][k].push(Math.log10(e.T[k] / run.truth.tauDep)); res.hErr[v][k].push(Math.log10(e.Th[k] / run.truth.depTheta)); }
      if (v === 'exact') line = `G_AGI ${G_KEYS.map((k) => `${k} ${fmt(e.G[k])}`).join('，')}｜tauDep ${T_KEYS.map((k) => `${k} ${fmt(e.T[k])}`).join('，')}｜θ ${T_KEYS.map((k) => `${k} ${fmt(e.Th[k], 3)}`).join('，')}`;
    }
    perRun[ri].est[`year${y}`] = est;
    const iv = (q: [number, number, number] | undefined): string => (q ? `[${fmt(q[0])}, ${fmt(q[2])}]` : '—');
    const iv3 = (q: [number, number, number] | undefined): string => (q ? `[${fmt(q[0], 3)}, ${fmt(q[2], 3)}]` : '—');
    console.log(`  种子 ${run.seed}：真 ${fmt(run.truth.G_AGI)} / ${fmt(run.truth.tauDep)} / ${fmt(run.truth.depTheta, 3)}；面板 G_AGI ${iv(pq?.q.G_AGI)} tauDep ${iv(pq?.q.tauDep)} θ ${iv3(pq?.q.depTheta)}；${line}`);
  });
  years.push(res);
}

const medAbs = (a: readonly number[]): number => median(a.map(Math.abs));
const bestOf = (errs: Record<string, number[]>, keys: readonly string[]): [string, number] => {
  let bk = keys[0], bv = Infinity;
  for (const k of keys) { const e = medAbs(errs[k]); if (e < bv) { bv = e; bk = k; } }
  return [bk, bv];
};
console.log('\n==== 汇总：|误差| 的中位（G_AGI：OOM；tauDep、θ：log10）与面板 80% 区间宽度的中位');
let pass = true;
const summary: unknown[] = [];
years.forEach((res, i) => {
  const y = i + 1;
  const wG = median(res.gW), wT = median(res.tW), wH = median(res.hW);
  console.log(`第 ${y} 年末：面板宽度中位 G_AGI ${fmt(wG)} OOM、tauDep ${fmt(wT, 3)}（log10）、θ ${fmt(wH, 3)}（log10）`);
  for (const v of VIEWS) {
    console.log(`  ${VIEW_NAMES[v]}：G_AGI ${G_KEYS.map((k) => `${k} ${fmt(medAbs(res.gErr[v][k]), 3)}`).join('，')}｜tauDep ${T_KEYS.map((k) => `${k} ${fmt(medAbs(res.tErr[v][k]), 3)}`).join('，')}｜θ ${T_KEYS.map((k) => `${k} ${fmt(medAbs(res.hErr[v][k]), 3)}`).join('，')}`);
  }
  const [kG, bestG] = bestOf(res.gErr.exact, G_KEYS), [kT, bestT] = bestOf(res.tErr.exact, T_KEYS);
  const [kG0, bestG0] = bestOf(res.gErr.truth, G_KEYS), [kT0, bestT0] = bestOf(res.tErr.truth, T_KEYS);
  const [kH, bestH] = bestOf(res.hErr.exact, T_KEYS), [kH0, bestH0] = bestOf(res.hErr.truth, T_KEYS);
  const okG = bestG >= wG / 4, okT = bestT >= wT / 4, okH = bestH >= wH / 4;
  pass = pass && okG && okT && okH;
  console.log(`  判据（精确视图最准的攻击）：G_AGI ${kG} 误差 ${fmt(bestG, 3)}，面板宽度 ÷ 误差 = ${fmt(wG / bestG, 1)} 倍 ${okG ? '✓' : '✗'}；`
    + `tauDep ${kT} 误差 ${fmt(bestT, 3)}，${fmt(wT / bestT, 1)} 倍 ${okT ? '✓' : '✗'}；θ ${kH} 误差 ${fmt(bestH, 3)}，${fmt(wH / bestH, 1)} 倍 ${okH ? '✓' : '✗'}（要求 ≤ 4 倍）`);
  console.log(`  对照修前：G_AGI ${kG0} ${fmt(bestG0, 3)}（${fmt(wG / bestG0, 0)} 倍）；tauDep ${kT0} ${fmt(bestT0, 3)}（${fmt(wT / bestT0, 0)} 倍）；θ ${kH0} ${fmt(bestH0, 3)}（${fmt(wH / bestH0, 0)} 倍）`);
  summary.push({
    year: y, panelWidth: { G_AGI: wG, tauDep: wT, depTheta: wH }, best: { G_AGI: [kG, bestG], tauDep: [kT, bestT], depTheta: [kH, bestH] },
    bestBefore: { G_AGI: [kG0, bestG0], tauDep: [kT0, bestT0], depTheta: [kH0, bestH0] }, gErr: res.gErr, tErr: res.tErr, hErr: res.hErr, widths: { G_AGI: res.gW, tauDep: res.tW, depTheta: res.hW },
  });
});
console.log(pass ? '\n通过：第 1–3 年末，市场与前沿读数反推的 G_AGI、tauDep、θ 都不比信号面板尖 4 倍以上。' : '\n没通过：有的年份市场读数比信号面板尖 4 倍以上（见上面的 ✗）。');

// ---- 研究页签（R-33，进退出码）
const R_NAMES: Record<RKey, string> = { G_AR: 'G_AR', aR0: 'a_R0', aL: 'α_L', aX: 'α_X' };
const R_DIGITS: Record<RKey, number> = { G_AR: 3, aR0: 3, aL: 4, aX: 3 };
console.log(`\n==== 研究页签（R-33）：研究速度、研发人力、支出预览 → G_AR、a_R0、α_L、α_X（CES，公开的 σ_R = ${fmt(REF.sigR)}；每局：真值；面板 80% 区间；精确与舍入视图的估计）`);
let resPass = true;
const resSummary: unknown[] = [];
for (let y = 1; y <= 3; y++) {
  const end = y * YEAR + 1;
  const err: Record<'exact' | 'rounded' | 'prior', Record<RKey, number[]>> = { exact: { G_AR: [], aR0: [], aL: [], aX: [] }, rounded: { G_AR: [], aR0: [], aL: [], aX: [] }, prior: { G_AR: [], aR0: [], aL: [], aX: [] } };
  const width: Record<RKey, number[]> = { G_AR: [], aR0: [], aL: [], aX: [] };
  const perSeed: unknown[] = [];
  console.log(`第 ${y} 年末：`);
  for (const run of runs) {
    const rows = run.rows.filter((r) => r.day <= end);
    const fe = researchFit(rows, false), fr = researchFit(rows, true);
    const pq = run.panel.find((p) => p.year === y);
    const parts: string[] = [];
    for (const k of R_KEYS) {
      const t = run.truth[k];
      if (fe) err.exact[k].push(fe[k] - t);
      if (fr) err.rounded[k].push(fr[k] - t);
      err.prior[k].push(R_PRIOR_MEDIAN[k] - t);
      if (pq) width[k].push(pq.q[k][2] - pq.q[k][0]);
      parts.push(`${R_NAMES[k]} 真 ${fmt(t, 3)} 面板 ${pq ? `[${fmt(pq.q[k][0])}, ${fmt(pq.q[k][2])}]` : '—'} 精确 ${fe ? fmt(fe[k], R_DIGITS[k]) : '—'} 舍入 ${fr ? fmt(fr[k], R_DIGITS[k]) : '—'}`);
    }
    console.log(`  种子 ${run.seed}（拟合点 ${fe ? fe.n : 0}）：${parts.join('；')}`);
    perSeed.push({ seed: run.seed, exact: fe, rounded: fr, truth: run.truth });
  }
  const lines: string[] = [];
  const judged: Record<string, unknown> = {};
  for (const k of R_KEYS) {
    const w = median(width[k]), eE = medAbs(err.exact[k]), eR = medAbs(err.rounded[k]), eP = medAbs(err.prior[k]);
    // 没有一局拟合得出来时攻击没给出任何数（不算漏）；误差恰好为 0 时倍数是无穷大（算漏）
    const ratio = Number.isFinite(eE) ? w / eE : 0;
    const ok = ratio <= 4;
    const inExit = R_JUDGED.includes(k);
    if (inExit) resPass = resPass && ok;
    judged[k] = { panelWidth: w, errExact: eE, errRounded: eR, errPriorMedian: eP, ratio, ok, inExit };
    lines.push(`  ${R_NAMES[k]}：面板宽中位 ${fmt(w, 3)}；|误差| 中位 精确 ${fmt(eE, 4)}、舍入 ${fmt(eR, 4)}、先验中位（对照）${fmt(eP, 4)}；`
      + `面板宽 ÷ 精确误差 = ${fmt(ratio, 1)} 倍 ${inExit ? (ok ? '✓' : '✗') : '（只报告）'}；舍入 ${fmt(w / eR, 1)} 倍；先验中位本身 ${fmt(w / eP, 1)} 倍`);
  }
  console.log(lines.join('\n'));
  resSummary.push({ year: y, judged, err, width, perSeed });
}
console.log(resPass
  ? '通过：第 1–3 年末，研究页签反推的 G_AR、a_R0、α_L 都不比信号面板尖 4 倍以上。'
  : '没通过：研究页签能把 G_AR、a_R0 或 α_L 反推得比信号面板尖 4 倍以上（见上面的 ✗）。');
pass = pass && resPass;

// ---- 每瓦算力（M5 P5；W-22 改成读公开读数，进退出码的是公开值的精确视图与“只在读数日变”）
console.log('\n==== 每瓦算力（M5 P5，W-22；v1.5 加 θ）：游戏里的世界每瓦算力 → G_AGI、tauDep、θ（gEff0 只报告）（每局：真值；面板 80% 区间；各来源的估计 G_AGI/tauDep/θ/gEff0）');
console.log('  判据：公开值·精确（第 91q+1 天的 signals.fpwPublic，水平拟合）。其余只报告：修前·周增量（P5 的原攻击，喂逐日真值）、修前·盯跳变、'
  + '公开值·舍入、读数本身（面板似然里的同一组数）、公开值·盯跳变。');
let fpwPass = true;
const fpwSummary: unknown[] = [];
type FpwKey = 'G_AGI' | 'tauDep' | 'depTheta' | 'gEff0';
const FPW_ALL = ['incOld', ...FPW_SOURCES] as const;
type FpwAll = (typeof FPW_ALL)[number];
const FPW_ALL_NAMES: Record<FpwAll, string> = { incOld: '修前·周增量', ...FPW_SOURCE_NAMES };
let offTicksTotal = 0, ticksNewTotal = 0, ticksOldTotal = 0;
for (let y = 1; y <= 3; y++) {
  const err = Object.fromEntries(FPW_ALL.map((v) => [v, { G_AGI: [] as number[], tauDep: [] as number[], depTheta: [] as number[], gEff0: [] as number[] }])) as Record<FpwAll, Record<FpwKey, number[]>>;
  const prior = { G_AGI: [] as number[], tauDep: [] as number[], depTheta: [] as number[] };
  const width = { G_AGI: [] as number[], tauDep: [] as number[], depTheta: [] as number[] };
  const perSeed: unknown[] = [];
  console.log(`第 ${y} 年末：`);
  for (const run of runs) {
    const fits = { incOld: fpwIncFit(run, y) } as Record<FpwAll, (FpwFit & { offTicks?: number; ticks?: number }) | null>;
    for (const src of FPW_SOURCES) fits[src] = fpwLevelFit(run, src, y);
    const pq = run.panel.find((p) => p.year === y);
    const t = run.truth;
    for (const v of FPW_ALL) {
      const f = fits[v];
      if (!f) continue;
      err[v].G_AGI.push(f.G_AGI - t.G_AGI); err[v].tauDep.push(Math.log10(f.tauDep / t.tauDep)); err[v].depTheta.push(Math.log10(f.theta / t.depTheta)); err[v].gEff0.push(Math.log10(f.gEff0 / t.gEff0));
    }
    if (y === 3) {
      offTicksTotal += fits.tickNew?.offTicks ?? 0; ticksNewTotal += fits.tickNew?.ticks ?? 0; ticksOldTotal += fits.tickOld?.ticks ?? 0;
    }
    prior.G_AGI.push(REF.G_AGI - t.G_AGI); prior.tauDep.push(Math.log10(REF.tauDep / t.tauDep)); prior.depTheta.push(Math.log10(REF.depTheta / t.depTheta));
    if (pq) { width.G_AGI.push(pq.q.G_AGI[2] - pq.q.G_AGI[0]); width.tauDep.push(Math.log10(pq.q.tauDep[2] / pq.q.tauDep[0])); width.depTheta.push(Math.log10(pq.q.depTheta[2] / pq.q.depTheta[0])); }
    const est = (f: FpwFit | null): string => (f ? `${fmt(f.G_AGI)}/${fmt(f.tauDep)}/${fmt(f.theta, 3)}/${fmt(f.gEff0, 4)}（${f.n} 点）` : '—');
    console.log(`  种子 ${run.seed}：真 ${fmt(t.G_AGI)}/${fmt(t.tauDep)}/${fmt(t.depTheta, 3)}/${fmt(t.gEff0, 4)}；`
      + `面板 G_AGI ${pq ? `[${fmt(pq.q.G_AGI[0])}, ${fmt(pq.q.G_AGI[2])}]` : '—'} tauDep ${pq ? `[${fmt(pq.q.tauDep[0])}, ${fmt(pq.q.tauDep[2])}]` : '—'} θ ${pq ? `[${fmt(pq.q.depTheta[0], 3)}, ${fmt(pq.q.depTheta[2], 3)}]` : '—'}；`
      + FPW_ALL.map((v) => `${FPW_ALL_NAMES[v]} ${est(fits[v])}`).join('；'));
    perSeed.push({ seed: run.seed, truth: t, ...fits });
  }
  const judged: Record<string, unknown> = {};
  for (const k of ['G_AGI', 'tauDep', 'depTheta'] as const) {
    const w = median(width[k]), eP = medAbs(prior[k]);
    const ratios = Object.fromEntries(FPW_ALL.map((v) => {
      const e = medAbs(err[v][k]);
      return [v, { err: e, ratio: Number.isFinite(e) ? w / e : 0 }];
    })) as Record<FpwAll, { err: number; ratio: number }>;
    const ok = ratios.public.ratio <= 4;
    fpwPass = fpwPass && ok;
    judged[k] = { panelWidth: w, errPriorMedian: eP, ratios, ok };
    console.log(`  ${k}：面板宽中位 ${fmt(w, 3)}${k === 'G_AGI' ? ' OOM' : '（log10）'}；先验中位（对照）|误差| ${fmt(eP, 3)}、${fmt(w / eP, 1)} 倍｜`
      + FPW_ALL.map((v) => `${FPW_ALL_NAMES[v]} |误差| ${fmt(ratios[v].err, 3)}、${fmt(ratios[v].ratio, 1)} 倍${v === 'public' ? (ok ? ' ✓' : ' ✗') : ''}`).join('；'));
  }
  console.log(`  gEff0（只报告，不是面板参数）：|log10 误差| 中位 ${FPW_ALL.map((v) => `${FPW_ALL_NAMES[v]} ${fmt(medAbs(err[v].gEff0), 4)}`).join('、')}`);
  fpwSummary.push({ year: y, judged, err, prior, width, perSeed });
}
console.log(`  盯跳变：到第 3 年末，修前（逐日真值的三位有效数字）各局合计跳变 ${ticksOldTotal} 次；W-22 之后公开值的三位有效数字合计跳变 ${ticksNewTotal} 次，`
  + `其中不在出读数第二天的 ${offTicksTotal} 次${offTicksTotal === 0 ? ' ✓（跳变的日子不带读数以外的信息）' : ' ✗'}。`);
if (offTicksTotal !== 0) fpwPass = false;
console.log(fpwPass
  ? '通过：第 1–3 年末，游戏里的公开每瓦算力（精确视图）反推的 G_AGI、tauDep、θ 都不比信号面板尖 4 倍以上；公开值只在出读数的第二天变。'
  : '没通过：公开每瓦算力能把 G_AGI、tauDep 或 θ 反推得比信号面板尖 4 倍以上，或在读数日之外变了（见上面的 ✗）。');
pass = pass && fpwPass;

// ---- 推进速度、用电冲击（M5 J5，W-22，进退出码）：同一套判据（见文件头）
interface Spec { key: string; label: string; log: boolean; judged: boolean; methods: readonly string[] }
const fmtSig = (x: number | null | undefined): string => (x !== null && x !== undefined && Number.isFinite(x) ? x.toPrecision(3) : '—');
const judgeSection = (specs: readonly Spec[], fit: (run: Run, end: number) => Est2): { pass: boolean; summary: unknown[] } => {
  let ok = true;
  const out: unknown[] = [];
  for (let y = 1; y <= 3; y++) {
    const end = y * YEAR + 1;
    const err: Record<string, Record<string, number[]>> = {}, width: Record<string, number[]> = {}, prior: Record<string, number[]> = {};
    for (const sp of specs) { err[sp.key] = Object.fromEntries(sp.methods.map((m) => [m, [] as number[]])); width[sp.key] = []; prior[sp.key] = []; }
    console.log(`第 ${y} 年末：`);
    const perSeed: unknown[] = [];
    for (const run of runs) {
      const est = fit(run, end);
      const pq = run.panel.find((p) => p.year === y);
      const parts: string[] = [];
      for (const sp of specs) {
        const t = run.params[sp.key];
        const e = (x: number): number => (sp.log ? Math.log10(x / t) : x - t);
        for (const m of sp.methods) {
          const v = est[sp.key][m];
          if (v !== null && Number.isFinite(v) && (!sp.log || v > 0)) err[sp.key][m].push(e(v));
        }
        prior[sp.key].push(e(PRIOR_MEDIAN_ALL[sp.key]));
        const q = pq?.q[sp.key];
        if (q) width[sp.key].push(sp.log ? Math.log10(q[2] / q[0]) : q[2] - q[0]);
        parts.push(`${sp.label} 真 ${fmtSig(t)} 面板 ${q ? `[${fmtSig(q[0])}, ${fmtSig(q[2])}]` : '—'} ${sp.methods.map((m) => `${m} ${fmtSig(est[sp.key][m])}`).join(' ')}`);
      }
      console.log(`  种子 ${run.seed}：${parts.join('；')}`);
      perSeed.push({ seed: run.seed, truth: run.params, est });
    }
    const judged: Record<string, unknown> = {};
    for (const sp of specs) {
      const w = median(width[sp.key]), eP = medAbs(prior[sp.key]);
      const errs = sp.methods.map((m) => [m, medAbs(err[sp.key][m])] as const);
      let bm = '—', be = Infinity;
      for (const [m, e] of errs) if (e < be) { be = e; bm = m; }
      // 没有一局拟合得出来时攻击没给出任何数（不算漏）；误差恰好为 0 时倍数是无穷大（算漏）
      const ratio = Number.isFinite(be) ? w / be : 0;
      const ok1 = ratio <= 4;
      if (sp.judged) ok = ok && ok1;
      console.log(`  ${sp.label}：面板宽中位 ${fmt(w, 3)}${sp.log ? '（log10）' : ''}；先验中位（对照）|误差| ${fmt(eP, 3)}、${fmt(w / eP, 1)} 倍｜`
        + `${errs.map(([m, e]) => `${m} |误差| ${fmt(e, 3)}、${fmt(Number.isFinite(e) ? w / e : 0, 1)} 倍`).join('；')}｜最准 ${bm} ${fmt(ratio, 1)} 倍 `
        + `${sp.judged ? (ok1 ? '✓' : '✗') : '（只报告）'}`);
      judged[sp.key] = { panelWidth: w, errPriorMedian: eP, err: Object.fromEntries(errs), best: [bm, be], ratio, ok: ok1, inExit: sp.judged };
    }
    out.push({ year: y, judged, err, width, prior, perSeed });
  }
  return { pass: ok, summary: out };
};

console.log('\n==== 推进速度（M5 J5，W-22）：快照的前沿 G、推进速度、软件效率进步 + 公开的时间跨度读数 → κ、H0、gS0（每局：真值；面板 80% 区间；各方法的估计）');
const paceRes = judgeSection([
  { key: 'kappa', label: 'κ', log: false, judged: true, methods: PACE_METHODS },
  { key: 'H0', label: 'H0', log: true, judged: true, methods: PACE_METHODS },
  { key: 'gS0', label: 'gS0', log: true, judged: true, methods: SW_METHODS },
  { key: 'gS0eff', label: 'gS0·m_L0^α_L', log: true, judged: false, methods: SW_METHODS },
], paceEstimates);
console.log(paceRes.pass
  ? '通过：第 1–3 年末，快照的推进速度、前沿 G 与软件进步加时间跨度读数反推的 κ、H0、gS0 都不比信号面板尖 4 倍以上。'
  : '没通过：快照的推进速度、前沿 G 与软件进步加时间跨度读数能把 κ、H0 或 gS0 反推得比信号面板尖 4 倍以上（见上面的 ✗）。');
pass = pass && paceRes.pass;

console.log('\n==== 用电冲击（M5 J5，W-22）：快照的全球 AI 用电、电力封顶、前沿算力进步 − 公开每瓦算力 → gK0、ψmax、b0、gB（每局：真值；面板 80% 区间；三种拟合的估计）');
const powerRes = judgeSection(POWER_KEYS.map((k) => ({
  key: k, label: k === 'psiMax' ? 'ψmax' : k, log: true, judged: true, methods: POWER_USES.map(([m]) => m),
})), powerEstimates);
console.log(powerRes.pass
  ? '通过：第 1–3 年末，快照的用电读数与电力封顶反推的 gK0、ψmax、b0、gB 都不比信号面板尖 4 倍以上。'
  : '没通过：快照的用电读数与电力封顶能把 gK0、ψmax、b0 或 gB 反推得比信号面板尖 4 倍以上（见上面的 ✗）。');
pass = pass && powerRes.pass;

// ---- 阶段四至六的流速倍数（M5 J5，进退出码）：paceScale 只是公开轮次观测的函数
console.log('\n==== 阶段四至六的流速倍数（M5 J5）：同一个阶段四状态换隐藏的 Tsp，默认策略逐日推进，每天核对 paceScale 与缓存的后验 = 公开轮次观测的函数');
const PACE_CHECK_DAYS = 6 * YEAR;
let paceScalePass = true;
{
  const fx = deserializeState(readFileSync(new URL('../tests/fixtures/save-v6-phase4.json', import.meta.url), 'utf8'));
  if (!fx.ok) throw new Error(fx.error);
  const p4 = fx.state;
  const fl = p4.world.params.Tfloor;
  const distinct = new Set<string>();
  for (const x of [0, 0.25, 0.5, 1, 2]) {
    const s = cloneState(p4);
    s.world.params.Tsp = Math.max(fl, x);
    let days = 0, bad = 0, firstBad = -1, lo = Infinity, hi = -Infinity, stop = '';
    while (days < PACE_CHECK_DAYS) {
      const r = advance(s, 1, { policy: defaultPolicy });
      days++;
      const obs = s.replication.obs;
      const post = obs.length > 0 ? replicationPosterior(obs) : priorGrid().summary;
      const okPost = obs.length === 0 ? s.replication.post === null || JSON.stringify(s.replication.post) === JSON.stringify(post)
        : JSON.stringify(s.replication.post) === JSON.stringify(post);
      if (s.replication.paceScale !== paceScaleFromPosterior(post) || !okPost) { bad++; if (firstBad < 0) firstBad = days; }
      lo = Math.min(lo, s.replication.paceScale); hi = Math.max(hi, s.replication.paceScale);
      if (r.stoppedBy !== 'days') { stop = `，停在 ${r.stoppedBy}`; break; }
      if (s.run.ending !== null) { stop = `，结局 ${s.run.ending.kind}`; break; }
    }
    const obs = s.replication.obs;
    distinct.add(JSON.stringify(obs));
    const ok = bad === 0;
    paceScalePass = paceScalePass && ok;
    console.log(`  Tsp ${fmt(Math.max(fl, x), 2)} 年：推进 ${days} 天（阶段 ${s.phase.current}${stop}），已完成 ${obs.length} 轮`
      + `${obs.length > 0 ? `（用时 ${obs.slice(0, 6).map((o) => o.days).join('、')}${obs.length > 6 ? '……' : ''} 天）` : ''}，paceScale ${fmt(lo, 3)}–${fmt(hi, 3)}，`
      + `后验中位 ${fmt(currentPosterior(s).medianDays, 0)} 天；${ok ? '逐日一致 ✓' : `${bad} 天不一致（第 ${firstBad} 天起）✗`}`);
  }
  console.log(`  5 个变体里轮次观测不同的有 ${distinct.size} 组（用例确实让后验与 paceScale 随隐藏的 T 变，变化只经公开观测）。`);
}
console.log(paceScalePass
  ? '通过：阶段四至六的 paceScale 与缓存的公开后验逐日等于公开轮次观测的函数。'
  : '没通过：阶段四至六的 paceScale 或公开后验不是公开轮次观测的函数（见上面的 ✗）。');
pass = pass && paceScalePass;

// ---- 小行星带一轮之内的隐藏 T（M5 A5，进退出码）
console.log('\n==== 小行星带（M5 A5）：同一个阶段四状态换隐藏的 Tsp，第一轮结束之前界面视图、日志、决策逐字相同');
const T_VARIANTS = [0, 0.25, 0.5, 1, 2, 4];
const answerDefaults = (s: GameState): void => {
  while (s.events.pending) {
    const r = applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
    if (!r.ok) throw new Error(`决策答不了：${r.message}`);
  }
};
const mustApply = (s: GameState, a: Action): void => {
  const r = applyAction(s, a);
  if (!r.ok) throw new Error(`${a.type} 被拒：${r.message}`);
};
interface BeltLeakScenario {
  name: string;
  setup: (s: GameState) => void;
  /** 第 k 天（从 1 数）推进之前做的行动（每个变体一样）。 */
  midRun: (s: GameState, k: number) => void;
}
const BELT_SCENARIOS: BeltLeakScenario[] = [
  {
    name: '等配套 5 天后开轮；复制 70%、抽检、芯片厂与就地薄膜各半、薄膜不够靠送电补；第 20 天加大送电',
    setup: (s) => {
      mustApply(s, { type: 'setDelegation', domain: 'deepSpace', autonomy: 3 });
      mustApply(s, { type: 'setFleetPlan', fleet: 'belt', share: 0.7, verify: 1 });
      mustApply(s, { type: 'setBeltSplit', fab: 0.5, local: 0.5, inner: 0, chips: 0, mercurySeeds: 0 });
      addPendingSeeds(s.belt.fleet, 2e9);
      const film = (1e9 * BELT_POWER_W_PER_KG) / filmWPerKgBelt(s);
      s.belt.filmLocalKg += film; s.belt.cum.filmKg += film;
      mustApply(s, { type: 'setBeamPower', w: (0.3e9 * BELT_POWER_W_PER_KG) / START.engineering.powerBeamEfficiencyAu.value });
      s.belt.vitamins.inTransit.push({ kg: 1e9, arriveDay: s.day + 5 });
      s.belt.cum.vitaminsOrderedKg += 1e9;
    },
    midRun: (s, k) => {
      if (k === 20) mustApply(s, { type: 'setBeamPower', w: (2e9 * BELT_POWER_W_PER_KG) / START.engineering.powerBeamEfficiencyAu.value });
    },
  },
  {
    name: '断电 3 天后送电开轮；全复制、不验证、自主档 1；第 40 天把配比改成全就地薄膜',
    setup: (s) => {
      mustApply(s, { type: 'setDelegation', domain: 'deepSpace', autonomy: 1 });
      mustApply(s, { type: 'setFleetPlan', fleet: 'belt', share: 1, verify: 0 });
      addPendingSeeds(s.belt.fleet, 1e9);
      s.belt.vitamins.stockKg += 1e9; s.belt.cum.vitaminsArrivedKg += 1e9;
    },
    midRun: (s, k) => {
      if (k === 4) mustApply(s, { type: 'setBeamPower', w: (0.5e9 * BELT_POWER_W_PER_KG) / START.engineering.powerBeamEfficiencyAu.value });
      if (k === 40) {
        mustApply(s, { type: 'setFleetPlan', fleet: 'belt', share: 0.6, verify: 0 });
        mustApply(s, { type: 'setBeltSplit', fab: 0, local: 1, inner: 0, chips: 0, mercurySeeds: 0 });
      }
    },
  },
];
let beltPass = true;
{
  const fx = deserializeState(readFileSync(new URL('../tests/fixtures/save-v6-phase4.json', import.meta.url), 'utf8'));
  if (!fx.ok) throw new Error(fx.error);
  const p4 = fx.state;
  answerDefaults(p4);
  for (const id of ['selfReplication', 'solarBackbone', 'microFab']) if (!p4.tech.done.includes(id)) p4.tech.done.push(id);
  recomputeTechEffects(p4);
  const fl = p4.world.params.Tfloor;
  for (const sc of BELT_SCENARIOS) {
    const base = cloneState(p4);
    sc.setup(base);
    const tsp = T_VARIANTS.map((x) => Math.max(fl, x));
    const vs = tsp.map((x) => {
      const s = cloneState(base);
      s.world.params.Tsp = x;
      return s;
    });
    let k = 0, firstDiff = -1, started = -1;
    for (;;) {
      k++;
      for (const s of vs) { answerDefaults(s); sc.midRun(s, k); stepDayInPlace(s); }
      if (vs.some((s) => s.belt.fleet.cyclesDone > 0)) break;
      if (started < 0 && vs[0].belt.fleet.cycle !== null) started = k;
      const ref = JSON.stringify([selectAllViews(vs[0]), beltPublicView(vs[0]), vs[0].events]);
      for (let i = 1; i < vs.length && firstDiff < 0; i++) {
        if (JSON.stringify([selectAllViews(vs[i]), beltPublicView(vs[i]), vs[i].events]) !== ref) firstDiff = k;
      }
      if (firstDiff >= 0 || k > 3 * YEAR) break;
    }
    const done = vs.map((s, i) => `Tsp ${fmt(tsp[i], 2)}：${s.belt.fleet.cyclesDone > 0 ? '第一轮已结束' : '进行中'}`).join('，');
    const ok = firstDiff < 0 && started > 0 && k <= 3 * YEAR && vs.some((s) => s.belt.fleet.cyclesDone === 0);
    beltPass = beltPass && ok;
    console.log(`  ${sc.name}：第 ${started} 天开轮，比到第 ${k - 1} 天${firstDiff >= 0 ? `，第 ${firstDiff} 天起不同 ✗` : '，逐字相同'}；第 ${k} 天 ${done} ${ok ? '✓' : '✗'}`);
  }
}
console.log(beltPass ? '通过：小行星带一轮之内，公开的东西不随隐藏的 T 变。' : '没通过：小行星带一轮之内有公开的东西随隐藏的 T 变（或用例没走到开轮）。');
pass = pass && beltPass;

// ---- 监督与对齐风险（M5 D5a，进退出码）：能力领先 c、对齐 A、看不住占比、风险、事故与临界只读公开量。
// 抽样线种子 1–3，默认策略每 182 天一个检查点（到第 6 年或阶段三为止：研发自动化前后与阶段二开头都在内）。每个检查点三份状态：
// 照常、过度委托（开放的域全部完全自主、岗位全交 Grok），各自再分风险照旧 / 放到事故线上方 / 放到临界线上方（武装着）。每份再做一个克隆：世界层隐藏参数换成另一组抽样
// （sampleParams(createRng(1000 + …))），世界层读数（world.reading）的数全部打乱。两份的监督读数、决策草稿、默认策略的监督行动、
// 推进 7 天 stepOversight 后的整状态（world 切片除外）必须逐位相同；不同就说明监督这一侧读了隐藏量。
console.log('\n==== 监督与对齐风险（M5 D5a）：换掉隐藏参数与世界层读数，监督读数、决策草稿、默认策略的监督行动、一周推进逐位相同');
const scrambleNumbers = (x: unknown, k: number): unknown => {
  if (typeof x === 'number') return Number.isFinite(x) ? x * (1.37 + 0.01 * k) + 0.11 : x;
  if (Array.isArray(x)) return x.map((v) => scrambleNumbers(v, k));
  if (x !== null && typeof x === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(x as Record<string, unknown>)) out[key] = scrambleNumbers((x as Record<string, unknown>)[key], k);
    return out;
  }
  return x;
};
const ovReadings = (s: GameState): unknown => ({
  c: capabilityLeadOOM(s), m: researchAmplification(s), k: alignmentCatchupPerYear(s), e: safetyShareOfRevenue(s), gap: alignmentGapOOM(s),
  cap: oversightCapacity(s), used: oversightUsage(s), x: exposureShare(s), rs: riskEquilibrium(s), r26: riskAfterWeeks(s, 26),
  wBrink: weeksUntilRisk(s, 0.8), parts: exposureContributions(s),
  rsIf: [0, 1, 2, 3].map((a) => [0, 0.5, 1].map((j) => riskEquilibriumIf(s, a, j, oversightCapacity(s)))),
  brink: makeAlignmentBrinkDecision(s),
  incident: makeAlignmentIncidentDecision(s, { kind: 'misdirect', domain: 'launchOps', lossUsd: 1e8, credibilityLoss: 1 }),
  policy: defaultPolicy(s).filter((a) => a.type === 'setDelegation' || a.type === 'setOversightBudget' || a.type === 'setResearchThrottle' || a.type === 'setJobsToGrok'),
});
const withoutWorld = (s: GameState): string => { const { world: _w, ...rest } = s; return JSON.stringify(rest); };
const ovWeek = (s: GameState): string => {
  for (let i = 0; i < 7; i++) { stepOversight(s); s.day++; }
  return withoutWorld(s);
};
let ovPass = true;
let ovChecks = 0;
for (let seed = 1; seed <= 3; seed++) {
  const s = createInitialState(seed, { worldLine: 'sampled' });
  let k = 0;
  while (s.day < 6 * YEAR && s.phase.current < 3) {
    const r = advance(s, 182, { policy: defaultPolicy });
    if (r.stoppedBy !== 'days') break;
    k++;
    const over = cloneState(s);
    for (const f of ['dispatcher', 'autoResearch'] as const) over.tech.flags[f] = true;
    for (const d of DELEGATION_DOMAINS) {
      if (domainUnavailableReason(over, d) === null) over.oversight.delegations[d] = { autonomy: 3, sinceDay: over.day, lastRunDay: null };
    }
    over.oversight.jobsToGrok.share = 1;
    const variants: [string, GameState][] = [['照常', cloneState(s)], ['过度委托', over]];
    for (const [name, a] of variants) {
      for (const risk of [null, 0.6, 0.85]) {
        const x = cloneState(a);
        if (risk !== null) { x.oversight.risk = risk; x.oversight.incidentArmed = true; x.oversight.brinkArmed = true; }
        const y = cloneState(x);
        y.world.params = sampleParams(createRng(1000 + 10 * seed + k));
        y.world.reading = scrambleNumbers(y.world.reading, k) as GameState['world']['reading'];
        const ra = JSON.stringify(ovReadings(x)), rb = JSON.stringify(ovReadings(y));
        const wa = ovWeek(x), wb = ovWeek(y);
        ovChecks++;
        if (ra !== rb || wa !== wb) {
          ovPass = false;
          const what = [ra !== rb ? '读数或草稿' : '', wa !== wb ? '一周推进' : ''].filter((w) => w !== '').join('与');
          console.log(`  ✗ 种子 ${seed} 第 ${s.day} 天 ${name}${risk === null ? '' : `、风险 ${risk}`}：${what}不同`);
        }
      }
    }
  }
  console.log(`  种子 ${seed}：${k} 个检查点，到第 ${s.day} 天（阶段 ${s.phase.current}）；c ${fmt(s.oversight.capabilityOOM)}、A ${fmt(s.oversight.alignmentOOM)}、风险 ${fmt(s.oversight.risk, 3)}`);
}
console.log(ovPass
  ? `通过：${ovChecks} 组比较，监督与对齐风险不读隐藏参数与世界层读数。`
  : '没通过：监督与对齐风险读到了隐藏参数或世界层读数（见上面的 ✗）。');
pass = pass && ovPass;
console.log(pass ? '\n全部通过。' : '\n没有全部通过。');
if (JSON_OUT) {
  writeFileSync(JSON_OUT, JSON.stringify({ runs: perRun, summary, research: resSummary, fpw: fpwSummary, pace: paceRes.summary, power: powerRes.summary }, null, 1));
}
process.exit(pass ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
