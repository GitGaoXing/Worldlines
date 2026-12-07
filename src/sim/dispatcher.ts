// dispatcher.ts — 调度员：每日步进的第 0 步，替已委托的业务域做日常操作（PLAN「人机融合 · 监督容量」「科技树 · Grok 智能 → 调度员」）。
// M3 实现包 D。
//
// 【它做什么】stepDayInPlace 在 stepEvents 之前调用 stepDispatcher(s)：对每个已委托（oversight.delegations[d].autonomy > 0）、
// 而且今天到了询问日（s.day % DISPATCHER_INTERVAL_DAYS === 0，与默认策略的询问日相同）的业务域 d，调 policy.ts 的
// DOMAIN_POLICIES[d](s) 拿到行动，只保留 oversight.DOMAIN_ACTION_TYPES[d] 里列的行动类型，逐个 applyAction；被拒绝的行动忽略
// （和 tick.advance 对日常操作的处理一样），然后 oversight.markDelegationRun(s, d)。域按 DELEGATION_DOMAINS 的顺序处理，
// 每个域在前一个域的行动生效之后的状态上计算——等价于玩家在这一天开始时按同样的顺序手动执行这些域的日常操作。
// 默认策略（自动玩家）跳过已委托的域，所以同一件事不会做两遍。
//
// 【为什么放在步进里】这一步是确定性的（策略是纯函数、行动的结果只取决于状态），所以：
// - 离线推进、在线游戏、重放走的是同一个 stepDayInPlace，结果逐位相同；
// - 调度员发出的行动不进回放日志（ActionLogEntry）：重放时第 0 步会再算一遍、得到同样的行动。界面和自动玩家的日志只记玩家自己的行动。
// - 自主程度（1–3）不影响这里做不做：“建议后执行”在 M3 也直接执行（设计决定）。它影响监督容量的占用和事故后果（oversight.ts）；
//   “自动研究”域还决定越过研发自动化以后拿到多少研究提速（research.effectiveResearchMultiplier），那不在这里。
//   “算力分配”域要到阶段二才开放委托（oversight.domainUnavailableReason；M4-F）；阶段一就委托了的旧存档照常占格、照常轮到，阶段一它的规则不生效。
//
// 【所有权】不拥有切片。读 oversight.delegations；写只通过 applyAction（各模块的行动处理）和 oversight.markDelegationRun。
// 决策事件和融资永远归玩家：DOMAIN_ACTION_TYPES 里没有 answerDecision、answerForecast、融资与关联交易，这里会把它们丢掉。
// 没有任何域被委托时（开局、M2 存档）什么都不做——对每个域只读一次 autonomy，不分配内存。
// （M5，D5c）旁观模式（run.mode = 'spectator'，失控结局之后）：所有业务域由调度员代做（强制自主档 3 的效果），玩家的行动被拒，时间照走，直到玩家 endRun。
// 【不许碰】tick.ts 的顺序表。

import { DISPATCHER_INTERVAL_DAYS } from '../data/balance';
import { applyAction, applyActionUngated } from './actions';
import { markSpectatorDay } from './meta';
import { DELEGATION_DOMAINS, DOMAIN_ACTION_TYPES, markDelegationRun } from './oversight';
import { DOMAIN_POLICIES } from './policy';
import type { GameState } from './state';

/** 旁观模式的第 0 步：每个业务域（不看委托档）到询问日就按域策略代做；行动走 applyActionUngated（玩家的行动在闸门外被拒）。 */
function stepSpectatorDomains(s: GameState): void {
  if (s.day % DISPATCHER_INTERVAL_DAYS === 0) {
    const dl = s.oversight.delegations;
    for (const d of DELEGATION_DOMAINS) {
      const allowed = DOMAIN_ACTION_TYPES[d];
      for (const a of DOMAIN_POLICIES[d](s)) {
        if (!allowed.includes(a.type)) continue;
        applyActionUngated(s, a);
      }
      if (dl[d].autonomy > 0) markDelegationRun(s, d);
    }
  }
  markSpectatorDay(s);   // I-14 检查的记号：之后当天不应再有行动被执行
}

/** 第 0 步：替已委托的业务域做日常操作（见文件头）。 */
export function stepDispatcher(s: GameState): void {
  // （M5，D5c）旁观模式（失控之后，设计 10.3）：Grok 不再听指挥，所有业务域不论委托档都由调度员按 DOMAIN_POLICIES 代做（等于强制自主档 3）。
  if (s.run.mode === 'spectator') { stepSpectatorDomains(s); return; }
  const dl = s.oversight.delegations;
  let any = false;
  for (let i = 0; i < DELEGATION_DOMAINS.length; i++) if (dl[DELEGATION_DOMAINS[i]].autonomy > 0) { any = true; break; }
  if (!any || s.day % DISPATCHER_INTERVAL_DAYS !== 0) return;
  for (const d of DELEGATION_DOMAINS) {
    if (dl[d].autonomy <= 0) continue;
    const allowed = DOMAIN_ACTION_TYPES[d];
    for (const a of DOMAIN_POLICIES[d](s)) {
      if (!allowed.includes(a.type)) continue;
      applyAction(s, a);
    }
    markDelegationRun(s, d);
  }
}
