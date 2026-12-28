// priorAnswerer.ts — 先验答题者（M5 设计第 12 节，拍板 Q-7）：年终里程碑题的先验概率 P(里程碑 ≤ 截止 | 出题时还没发生)，
// 用推演模式的先验蒙特卡洛（与推演报告页同一组：REPORT_RUNS 条、种子 REPORT_SEED，同一个 sampleEnsemble / simulateEnsemble），
// 在推演 Worker 池里算（揭晓页调；主线程只抽参数、收里程碑列）。复制题与参数题的先验概率开题时模拟已经算好（refP.prior），不在这里。
//
// 条数与种子固定：同一道题在任何一局、任何设备上的先验概率都一样；先验答题者不看这一局的任何读数。
// 推进的终点只需晚于最晚的截止时刻（里程碑日期逐步确定，与终点无关），所以取 ⌈最晚截止⌉ + 1 年，比推演页的 2200 年省得多。

import { sampleEnsemble } from '../../forecast/ensemble';
import type { ForecastPool } from './pool';
import { REPORT_RUNS, REPORT_SEED } from './config';
import { askedWorldT } from '../meta/panelFreeze';

/** 先验答题者的世界线条数与种子（= 推演报告页的默认值）。 */
export const PRIOR_ANSWERER_RUNS = REPORT_RUNS;
export const PRIOR_ANSWERER_SEED = REPORT_SEED;
/** 推进终点比最晚的截止时刻多出的年数（保证截止那一步推进过）。 */
const TEND_MARGIN_YEARS = 1;
/** 比较里程碑日期与截止时刻的容差（与 signals.ts 结算年终题同一量级）。 */
const T_EPS = 1e-9;

export interface PriorQuestion {
  id: string;
  key: string;
  askedDay: number;
  deadlineT: number;
}

/**
 * 一道题的先验概率：ms 是这个里程碑在各条先验世界线上的日期（NaN = 推进到终点也没发生）。
 * 出题时已经发生（日期 < 出题那天的世界时刻）的线不计入分母；分母为 0 返回 null。纯函数。
 */
export function priorMilestoneP(ms: ArrayLike<number>, q: Pick<PriorQuestion, 'askedDay' | 'deadlineT'>): number | null {
  const tAsk = askedWorldT(q.askedDay);
  let num = 0, den = 0;
  for (let i = 0; i < ms.length; i++) {
    const at = ms[i];
    if (!Number.isNaN(at) && at < tAsk - T_EPS) continue;
    den++;
    if (!Number.isNaN(at) && at <= q.deadlineT + T_EPS) num++;
  }
  return den > 0 ? num / den : null;
}

/** 推进终点：⌈最晚截止⌉ + 1 年。 */
export function priorTEnd(questions: readonly Pick<PriorQuestion, 'deadlineT'>[]): number {
  let t = 0;
  for (const q of questions) if (q.deadlineT > t) t = q.deadlineT;
  return Math.ceil(t) + TEND_MARGIN_YEARS;
}

export interface PriorRefsOptions {
  runs?: number;
  seed?: number;
  onProgress?: (done: number, total: number) => void;
}

/**
 * 在推演 Worker 池里推进先验世界线，返回每道题的先验概率（qid → p | null）。没有题时不推进。
 * pool.run 被别的推演取消时（返回 null）抛错，由调用方显示“重试”。
 */
export async function computePriorRefs(
  questions: readonly PriorQuestion[], pool: ForecastPool, opts: PriorRefsOptions = {},
): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  if (questions.length === 0) return out;
  // v1.6：先验参照服务游戏揭晓页，照游戏的抽法不开范式轴（参数与缓存逐位同 v1.5.1）；M6 把游戏接入范式轴时一起换。
  const params = sampleEnsemble(opts.runs ?? PRIOR_ANSWERER_RUNS, opts.seed ?? PRIOR_ANSWERER_SEED, { model: 'v1.5' });
  const r = await pool.run(params, { simulate: { tEnd: priorTEnd(questions) }, analysis: false, onProgress: opts.onProgress });
  if (r === null) throw new Error('先验世界线的推演被取消了');
  const cols = r.ensemble.milestones as Readonly<Record<string, Float64Array | undefined>>;
  for (const q of questions) {
    const col = cols[q.key];
    out[q.id] = col === undefined ? null : priorMilestoneP(col, q);
  }
  return out;
}

/** 先验答题者的来源说明（存进侧缓存，换了条数或种子就作废）。 */
export function priorAnswererTag(runs = PRIOR_ANSWERER_RUNS, seed = PRIOR_ANSWERER_SEED): string {
  return `${runs}:${seed}`;
}
