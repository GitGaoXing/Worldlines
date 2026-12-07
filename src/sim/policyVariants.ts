// policyVariants.ts — 四个策略变体（M5 验收①“四个结局都能用指定种子复现”；设计 14.1，设计补充 B 3.8；包 I5b）。
//
// 每个变体都是 Policy（与 policy.defaultPolicy 同签名），写成“默认策略 + 旋钮 / 覆盖少数行动”，不复制默认策略：
//   dyson      戴森      = 默认策略本身（默认策略不研究 neuralinkL4，设计 14.1；M5 I5b 第 0 条）。
//   symbiosis  人机共生  = 默认策略 + 旋钮（B 3.8 的 cautious）：Neuralink 优先（neuralinkL2…L4 排研究队列首位，阶段三预研 L3）、
//                         自动研究 ≤ 1 档、岗位不交给 Grok、四个业务域不委托（默认策略本来就不委托）、安全研究起步 1%（出事翻倍到 4%）、
//                         深空 ≤ 2 档；另加设计 14.1 的“委托 ≤ 容量 × 0.8”，与选档时看不住占比 ≤ 共生线 × POLICY_SYMBIOSIS_EXPOSURE_MARGIN
//                         （稳态预算 10%）。QB-10 定标后深空 2 档单项 13.5% 放不进预算，阶段四至六实际用 1 档——这就是共生的代价。
//   runaway    失控      = 默认策略，覆盖监督一段（B 3.8 的 aggressive）：开放的业务域全部委托到 3 档、岗位全交、治理与安全预算 0、
//                         对齐事故与临界都答“继续”。
//   sidekick   配角      = 默认策略，覆盖算力分配与研究支出（设计 10.4 的 passive）：不训练、算力全部出租（出租 100%）、研究支出 0
//                         （研究页签滑杆的下限）。
// 只读公开量：变体自己读的只有待决决策、监督卡上的委托与预算、科技解锁、算力分配与研究支出（玩家自己的设置），不读 T、世界线参数、
// 隐藏的轮次结束日；其余都经默认策略（它本身只读公开量）。
//
// 【旋钮要整局设】共生变体的“Neuralink 优先”在研究队列里，研究队列在委托了自动研究以后由调度员（dispatcher，DOMAIN_POLICIES）代做，
// 不经过玩家的策略调用。所以 symbiosisPolicy 只在自己被调用时设旋钮是不够的：要让变体对“自己做”和“委托”两种情形都生效，
// 整局在 withVariant(id, …) 里跑（tools/endings.ts、tests/m5-endings.test.ts 这样做）。其余三个变体的旋钮为空，不受影响。
//
// 纯函数：不改状态（返回行动，由 tick.advance 应用），不抽随机数。

import {
  POLICY_SYMBIOSIS_AR_MAX_AUTONOMY, POLICY_SYMBIOSIS_CAPACITY_HEADROOM, POLICY_SYMBIOSIS_DEEPSPACE_AUTONOMY, POLICY_SYMBIOSIS_EXPOSURE_MARGIN,
  POLICY_SYMBIOSIS_SAFETY_REVENUE_SHARE, SYMBIOSIS_UNSUP_SHARE_MAX,
} from '../data/balance';
import type { Action } from './actions';
import type { EndingKind } from './meta';
import { DELEGATION_DOMAINS, MAX_AUTONOMY, domainUnavailableReason, jobsToGrokAllowed } from './oversight';
import { defaultPolicy, withPolicyKnobs, type Policy, type PolicyKnobs } from './policy';
import type { GameState } from './state';
import { techUnlocked } from './tech';

export const VARIANT_IDS = ['dyson', 'symbiosis', 'runaway', 'sidekick'] as const;
export type VariantId = (typeof VARIANT_IDS)[number];

export interface PolicyVariant {
  id: VariantId;
  /** 这个变体要走到的结局（tools/endings 的退出码按它判）。 */
  target: EndingKind;
  /** 界面 / 报告用的中文名。 */
  label: string;
  /** 整局要设的旋钮（withVariant 设；调度员代做的域也读它们）。空 = 默认策略的旋钮。 */
  knobs: Readonly<Partial<PolicyKnobs>>;
  policy: Policy;
}

/** 共生变体的旋钮（见文件头；常数在 balance.ts 的「M5-I」一节）。 */
const SYMBIOSIS_KNOBS: Readonly<Partial<PolicyKnobs>> = {
  neuralinkFirst: true,
  autoResearchMaxAutonomy: POLICY_SYMBIOSIS_AR_MAX_AUTONOMY,
  jobsToGrokMax: 0,
  safetyRevenueShare: POLICY_SYMBIOSIS_SAFETY_REVENUE_SHARE,
  capacityHeadroom: POLICY_SYMBIOSIS_CAPACITY_HEADROOM,
  exposureMax: SYMBIOSIS_UNSUP_SHARE_MAX * POLICY_SYMBIOSIS_EXPOSURE_MARGIN,
  deepSpaceAutonomy: POLICY_SYMBIOSIS_DEEPSPACE_AUTONOMY,
};

/** 戴森：默认策略本身。 */
export const dysonPolicy: Policy = defaultPolicy;

/** 人机共生：在共生旋钮下跑默认策略（整局要在 withVariant('symbiosis', …) 里跑，见文件头）。 */
export const symbiosisPolicy: Policy = (s) => withPolicyKnobs(SYMBIOSIS_KNOBS, () => defaultPolicy(s));

/** 对齐事故与临界决策（失控变体答“继续”）。 */
const ALIGNMENT_DECISIONS: readonly string[] = ['alignmentIncident', 'alignmentBrink'];
/** 失控变体接管的行动种类（默认策略发的这几种丢掉，换成变体自己的）。 */
const RUNAWAY_OWNED: readonly Action['type'][] = ['setOversightBudget', 'setDelegation', 'setJobsToGrok'];

/**
 * 失控（设计补充 B 3.8 的 aggressive；设计 14.1）：默认策略的日常经营照旧，监督一段换成——开放的业务域（解锁了调度员，自动研究另要
 * 解锁自动研究；domainUnavailableReason 为空）全部委托到 MAX_AUTONOMY、岗位能交就全交、治理与安全研究的预算降到 0、对齐事故与临界都
 * 答“继续”（没有这个选项时照默认策略）。委托出去的域由调度员按同一套规则代做。
 */
export const runawayPolicy: Policy = (s0) => {
  const s = s0 as GameState;
  const d = s.events.pending;
  const mine = d !== null && ALIGNMENT_DECISIONS.includes(d.kind) && d.options.some((x) => x.id === 'continue');
  const out: Action[] = [];
  if (mine) out.push({ type: 'answerDecision', decisionId: d.id, optionId: 'continue' });
  for (const a of defaultPolicy(s)) {
    if (RUNAWAY_OWNED.includes(a.type)) continue;
    if (mine && a.type === 'answerDecision' && a.decisionId === d.id) continue;
    out.push(a);
  }
  const o = s.oversight;
  if (o.governanceUsdPerYear > 0 || o.safetyUsdPerYear > 0) out.push({ type: 'setOversightBudget', governanceUsdPerYear: 0, safetyUsdPerYear: 0 });
  if (techUnlocked(s, 'dispatcher')) {
    for (const dm of DELEGATION_DOMAINS) {
      if (dm === 'autoResearch' && !techUnlocked(s, 'autoResearch')) continue;
      if (domainUnavailableReason(s, dm) !== null || o.delegations[dm].autonomy === MAX_AUTONOMY) continue;
      out.push({ type: 'setDelegation', domain: dm, autonomy: MAX_AUTONOMY });
    }
  }
  if (o.jobsToGrok.share < 1 && jobsToGrokAllowed(s)) out.push({ type: 'setJobsToGrok', share: 1 });
  return out;
};

/** 配角变体接管的行动种类。 */
const SIDEKICK_OWNED: readonly Action['type'][] = ['setComputeAllocation', 'setResearchSpend'];

/**
 * 配角（设计 10.4 的 passive；设计 14.1）：默认策略的日常经营照旧，只是从第一天起不训练、算力全部出租（出租 100%、服务 0、训练 0），
 * 研究支出 0（研究页签滑杆的下限）。玩家的 Grok 只剩扩散带来的追赶，差距一路落到 −3 以下，连续 20 个季度就是配角。
 */
export const sidekickPolicy: Policy = (s0) => {
  const s = s0 as GameState;
  const out = defaultPolicy(s).filter((a) => !SIDEKICK_OWNED.includes(a.type));
  const al = s.compute.alloc;
  if (al.lease !== 1 || al.serve !== 0 || al.train !== 0) out.push({ type: 'setComputeAllocation', lease: 1, serve: 0, train: 0 });
  if (s.grok.researchUsdPerYear !== 0) out.push({ type: 'setResearchSpend', usdPerYear: 0 });
  return out;
};

export const POLICY_VARIANTS: Readonly<Record<VariantId, PolicyVariant>> = {
  dyson: { id: 'dyson', target: 'dyson', label: '戴森（默认策略）', knobs: {}, policy: dysonPolicy },
  symbiosis: { id: 'symbiosis', target: 'symbiosis', label: '人机共生（谨慎）', knobs: SYMBIOSIS_KNOBS, policy: symbiosisPolicy },
  runaway: { id: 'runaway', target: 'runaway', label: '失控（激进）', knobs: {}, policy: runawayPolicy },
  sidekick: { id: 'sidekick', target: 'sidekick', label: '配角（消极）', knobs: {}, policy: sidekickPolicy },
};

/** 在变体 id 的旋钮下跑 f（整局：调度员代做的域也读到这组旋钮；跑完还原，抛错也还原）。 */
export function withVariant<T>(id: VariantId, f: () => T): T {
  return withPolicyKnobs(POLICY_VARIANTS[id].knobs, f);
}
