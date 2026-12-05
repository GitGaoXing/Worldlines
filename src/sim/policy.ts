// policy.ts — 默认策略：纯函数 (state) → Action[]。推演模式、离线推进和自动玩家共用（PLAN「技术方案」）。
//
// tick.advance 在每 POLICY_INTERVAL_DAYS 天和每次有待决决策时调用策略，把返回的行动依次 applyAction，
// 成功的记进回放日志。策略只能读状态，不能改（返回行动，由 advance 应用）。
//
// 【M2 应有的行为】（实现者：policy 包，最后做，依赖其他包）
// - 回答决策：合并（按参考世界线的节奏选）、董事会、租约（2029 年中到期时续约还是收回自用）、发射异常。
// - “优先补当前瓶颈”（bottleneck.analyzeBottleneck）：资金紧 → 发债/增发、减项目档位；电力紧 → 自建电源或上轨道；
//   芯片紧 → 加订单、Terafab 立项；发射紧 → 复飞、加注、发射台；在轨算力的单星约束 → 调质量配比。
// - 按公开计划推进：Starship 复飞 → 在轨加注 → 卫星产线 → 发射计划把运力给算力卫星。
// - 不做承诺（推演模式），或按“计划 × 拖期中位”承诺（自动玩家，测信誉系统）。
// - 节奏验收：参考世界线上阶段一用时落在 45–55 分钟（约 3.75–4.6 年）。tools/simulate.ts 打印。

import type { Action } from './actions';
import type { GameState } from './state';

export type Policy = (s: Readonly<GameState>) => Action[];

/** 【STUB】默认策略：只回答待决决策（选默认选项），其余什么都不做。 */
export const defaultPolicy: Policy = (s) => {
  const d = s.events.pending;
  if (d !== null) return [{ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId }];
  return [];
};

/** 什么都不做的策略（测试“决策阻塞时间”用）。 */
export const idlePolicy: Policy = () => [];
