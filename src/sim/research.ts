// research.ts — 玩家 Grok 相对前沿的位置（M2）；科技树（M3）。
//
// 【所有权】切片 state.grok。读：compute.metrics.trainFlops、world.reading（前沿 G 与软件效率）、world.params.r。
//
// 【公式】（PLAN「玩家的 Grok 与前沿」，与世界模型同一条能力公式，算力和软件效率换成玩家自己的）
//   G_p = G_p0 + log10(C_p / C_p0) + (ln S_p − ln S_p0) / ln10
//   d ln S_p / dt = r · d ln Q_p / dt + λ · (ln S − ln S_p)
// - G 与世界层同一量纲：相对 2027 年初前沿的有效算力量级。起点 G_p0 = −START.spacex.grokGapToFrontier（落后 1 个量级）。
// - C_p = 训练算力（compute.metrics.trainFlops），C_p0 = 开局时的训练算力（calibrateGrokBaseline 写入）。
// - ln S_p 起点 0（与世界层 ln S 起点相同）；ln S = world.reading.softwareOOM × ln10。
// - r = world.params.r（与世界层同一个研究回报，玩家看不到）；λ = balance.DIFFUSION_LAMBDA。
// - Q_p 是玩家的累计研究投入：d Q_p / dt 由研究支出（trySpend(spacex, 'research')，GROK_RESEARCH_PER_USD）和
//   实验算力决定，形式与世界层 dlnQ 相同（aL、aX 取 world.params）。实现者在本文件写出具体式子。
//
// 【M2 应有的行为】（实现者：research 包）
// - 每天更新 lnQp、lnSp、G；gap = G − world.reading.G（gapOOM 选择器已实现）。
// - 反超：G > 前沿 G 时 isFrontier = true，记 overtakeDay，写日志；tick 每周把 grok.G 作为 WorldExo.frontierG
//   传给世界层（世界层取 max）。这时玩家的研究速度就是世界的时间表。
// - 模型发布事件（'modelRelease'，events 排程）由 resolveResearchDecision 处理：例如“发布 / 再训一轮”。
// - 落后的代价（价格折扣）在 compute.ts 的服务收入里用 gapOOM。
// - M3：tree（科技树节点进度），研究速度 = 研发人力^α_L × 实验算力^α_X × Grok 放大倍数。

import { LN10 } from '../data/priors';
import { START } from '../data/start2027';
import type { Decision, DecisionDraft } from './events';
import type { ActionResult } from './actions';
import type { GameState, InitContext } from './state';

export interface GrokState {
  /** 能力等级，OOM（与世界层 G 同一量纲）。 */
  G: number;
  /** 起点能力等级 G_p0。 */
  G0: number;
  /** 软件效率，自然对数（起点 0）。 */
  lnSp: number;
  /** 累计研究投入，自然对数（起点 0）。 */
  lnQp: number;
  /** 起点训练算力 C_p0，FLOP/s。 */
  Cp0Flops: number;
  /** 研究支出目标，美元/年（M2：资本分配的 research 线决定，或单独设定）。 */
  researchUsdPerYear: number;
  isFrontier: boolean;
  overtakeDay: number | null;
  /** M3：科技树节点进度（节点 id → 已完成工作量）。M2 为空对象。 */
  tree: Record<string, number>;
}

export function initGrok(ctx: InitContext): GrokState {
  const G0 = ctx.reading.G - START.spacex.grokGapToFrontier.value;
  return { G: G0, G0, lnSp: 0, lnQp: 0, Cp0Flops: 0, researchUsdPerYear: 0, isFrontier: false, overtakeDay: null, tree: {} };
}

/** 开局时调用一次（在 compute.metrics 算好之后）：把当前训练算力定为 C_p0。 */
export function calibrateGrokBaseline(s: GameState): void {
  s.grok.Cp0Flops = s.compute.metrics.trainFlops;
}

// ============================================================================
// 纯查询
// ============================================================================

/** 玩家 Grok 相对前沿的差距，OOM（负数 = 落后）。 */
export function gapOOM(s: GameState): number {
  return s.grok.G - s.world.reading.G;
}

/** 由当前训练算力和软件效率算 G_p（不写状态）。训练算力为 0 时返回 G0 − 软件差（避免 log(0)）。 */
export function grokGFromInputs(g: GrokState, trainFlops: number): number {
  const cTerm = g.Cp0Flops > 0 && trainFlops > 0 ? Math.log10(trainFlops / g.Cp0Flops) : 0;
  return g.G0 + cTerm + g.lnSp / LN10;
}

/** 差距折算成“领先 / 落后 N 个月”：差距 ÷ 前沿每月的进步。前沿不动时返回 null。 */
export function gapMonths(s: GameState): number | null {
  const rate = s.world.reading.dGdtPerYear;
  if (!(rate > 1e-9)) return null;
  return (gapOOM(s) / rate) * 12;
}

// ============================================================================
// 每日步进与决策
// ============================================================================

/** 【STUB】每日 Grok 更新（tick 顺序 9）。现在什么都不做（G 保持起点值）。M2 应做的见文件头。 */
export function stepResearch(_s: GameState): void {
  // 实现者：研究投入、扩散、G_p、反超。
}

/**
 * 【STUB】模型发布的决策草稿（events.ts 按 MODEL_RELEASE_INTERVAL_DAYS 调用，再交给 events.openDecision）。
 * 实现者：选项要有真实的取舍（例如现在发布、还是再训一轮换更大的一步），body 里写当前与前沿的差距。
 */
export function makeModelReleaseDecision(_s: GameState): DecisionDraft {
  return {
    kind: 'modelRelease',
    title: 'Grok 新版本可以发布了',
    body: '新一版模型训练完成。',
    options: [{ id: 'release', label: '发布', detail: '把新版本推给用户。' }],
    defaultOptionId: 'release',
    ref: null,
  };
}

/** 【STUB】'modelRelease' 决策的处理。 */
export function resolveResearchDecision(_s: GameState, _d: Decision, _optionId: string): ActionResult {
  return { ok: true };
}
