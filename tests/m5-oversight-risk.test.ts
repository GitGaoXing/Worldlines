// M5-D5a：对齐风险（src/sim/oversight.ts 与 policy.ts 的监督一段）。设计补充 D5b 第 3 节与第 7 节「D5（对齐风险）」；拍板 QB-1…QB-5、QB-9、QB-10。
// 能力 c 与对齐 A、看不住的概率与看不住占比、滚动风险、事故的停工、临界决策、失控之后的状态、不变量、信息边界、默认策略。
// 只调 stepOversight（不走整个 tick）时研究不推进，Grok 的 G 不变，c 是常数——测积分与松弛用它；要走整个 tick 的（暂停、离线、默认策略的整合）
// 用一局真实推进到研发自动化之后的状态（抽样线种子 1，c ≥ 2.5）。
import { describe, expect, it } from 'vitest';
import {
  ALIGN_C_HALF_OOM, ALIGN_K0, ALIGN_K_PER_DOUBLING, ALIGN_MISS_BY_AUTONOMY, ALIGN_MISS_HALF_OOM, ALIGN_REVENUE_FLOOR_USD,
  ALIGN_RISK_GAIN, ALIGN_RISK_RELAX_PER_WEEK, ALIGN_SAFETY_SHARE_REF, ALIGN_TECH_K_MUL, ALIGNMENT_BRINK_REARM_RISK,
  ALIGNMENT_BRINK_RECALL_DEEPSPACE_AUTONOMY, ALIGNMENT_BRINK_RISK, ALIGNMENT_INCIDENT_RISK, ALIGNMENT_LOSS_RISK, DAYS_PER_WEEK, DAYS_PER_YEAR,
  DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY, INCIDENT_AUDIT_ALIGN_GAIN_OOM, INCIDENT_AUDIT_RISK_DROP, INCIDENT_SEVERITY_BY_AUTONOMY, INCIDENT_STALL_DAYS,
  NEURALINK_ALIGN_K_MULT, NEURALINK_START_LEVEL, POLICY_AR_RISK_EQ_MAX, POLICY_AR_RISK_EQ_RAISE_MARGIN, POLICY_SAFETY_RAISE_ON_INCIDENT,
  POLICY_SAFETY_REVENUE_SHARE, POLICY_SAFETY_REVENUE_SHARE_MAX, POLICY_SAFETY_USD_PER_YEAR, SYMBIOSIS_UNSUP_SHARE_MAX,
} from '../src/data/balance';
import { AMDAHL_AT_AR, sampleParams } from '../src/data/priors';
import { TECH_NODES, type TechFlag } from '../src/data/tech';
import { advanceOffline } from '../src/save/offline';
import { applyAction, type Action } from '../src/sim/actions';
import { openDecision } from '../src/sim/events';
import {
  DELEGATION_DOMAINS, alignmentCatchupPerYear, alignmentGapOOM, capabilityLeadOOM, capacityWithGovernance, checkOversightInvariants,
  domainExposure, domainSlots, domainStalled, exposureContributions, exposureShare, governedRevenuePerYear, jobsToGrokSlipFactor, jobsToGrokSlots,
  makeAlignmentBrinkDecision, makeAlignmentIncidentDecision, missProbability, neuralinkLevel, oversightCapacity, oversightUsage, pastResearchAutomation,
  researchAmplification, riskAfterWeeks, riskCapabilityFactor, riskEquilibrium, riskEquilibriumIf, safetyShareOfRevenue, staffCostFactor,
  stepOversight, weeksUntilRisk, type Autonomy, type DelegationDomain,
} from '../src/sim/oversight';
import { answerDefaultsPolicy, defaultPolicy } from '../src/sim/policy';
import { publicResearchParams } from '../src/sim/research';
import { createRng } from '../src/sim/rng';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import { recomputeTechEffects, techEffect } from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';
import { legacyLineOverride } from './helpers/earlyAr';

const json = (x: unknown): string => JSON.stringify(x);
const KEEP_PER_DAY = Math.exp(-ALIGN_RISK_RELAX_PER_WEEK / DAYS_PER_WEEK);
const ROUTINE: DelegationDomain[] = ['launchOps', 'production', 'buildout'];

/** 开局（参考世界线）并按默认选项答掉合并决策（不合并）。第 0 天不是世界层周步日，直接调 stepOversight 不会抽复发。 */
function started(seed = 3): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  applyAction(s, { type: 'answerDecision', decisionId: s.events.pending!.id, optionId: s.events.pending!.defaultOptionId });
  return s;
}

/** 把解锁这些标志的科技节点记成已完成。 */
function unlock(s: GameState, ...flags: TechFlag[]): void {
  for (const f of flags) {
    const n = TECH_NODES.find((x) => x.unlocks.includes(f));
    if (n && !s.tech.done.includes(n.id)) s.tech.done.push(n.id);
  }
  recomputeTechEffects(s);
  for (const f of flags) s.tech.flags[f] = true;
}

function delegate(s: GameState, autonomy: Autonomy, ...domains: DelegationDomain[]): void {
  for (const d of domains) expect(applyAction(s, { type: 'setDelegation', domain: d, autonomy }).ok, d).toBe(true);
}

/**
 * 把玩家的 Grok 推到研发自动化之后 dG 个量级（研发自动化在日志里公开，季度快照的前沿与玩家同高），c 与 A 的缓存对齐到这个 c，A 取 aOOM。
 * 只调 stepOversight 时 G 不被研究步覆盖，c 保持不变。dG = 3 时 c ≈ 3.5。
 */
function pastAR(s: GameState, dG = 3, aOOM = 0): number {
  if (!s.events.announced.includes('ms:AR')) s.events.announced.push('ms:AR');
  s.grok.G = publicResearchParams().G_AR + dG;
  s.markets.snapshot.G = s.grok.G;
  const c = capabilityLeadOOM(s);
  s.oversight.capabilityOOM = c;
  s.oversight.alignmentOOM = Math.min(aOOM, c);
  return c;
}

/** 收回全部委托与岗位。 */
function clearDelegations(s: GameState): void {
  for (const d of DELEGATION_DOMAINS) s.oversight.delegations[d] = { autonomy: 0, sinceDay: null, lastRunDay: null };
  s.oversight.jobsToGrok.share = 0;
}

/** 待决与排队的决策里某一种的个数。 */
function decisionsOf(s: GameState, kind: string): number {
  return (s.events.pending?.kind === kind ? 1 : 0) + s.events.queue.filter((d) => d.kind === kind).length;
}

/**
 * 一局真实推进到研发自动化之后、c ≥ minC 的状态（抽样线种子 1 的 v1.3.1 世界线，默认策略；c ≥ 2.5 约在第 500 天，≥ 3.5 约在第 650 天）。
 * v1.4 下种子 1 自己的门槛是 4.02（2031 年才公开），所以钉回 v1.3.1 下的那条（真 G_AR 1.26，helpers/earlyAr 的 legacyLineOverride）。按门槛缓存，
 * 每次给克隆。返回前收回全部委托、岗位，风险清零，A 归 0（Δ = c）。
 */
const realCache = new Map<number, GameState>();
function realPastAR(minC = 2.5): GameState {
  let base = realCache.get(minC);
  if (base === undefined) {
    const s = createInitialState(1, { worldLine: 'sampled', paramsOverride: legacyLineOverride(1) });
    while (s.oversight.capabilityOOM < minC) {
      expect(s.day).toBeLessThan(8 * DAYS_PER_YEAR);   // 只是防死循环（先验 v1.3 下抽样线种子 1 到 c = 3.5 要四年多）
      expect(advance(s, 28, { policy: defaultPolicy }).stoppedBy).toBe('days');
    }
    realCache.set(minC, s);
    base = s;
  }
  const s = cloneState(base);
  clearDelegations(s);
  unlock(s, 'dispatcher', 'autoResearch');
  s.oversight.risk = 0;
  s.oversight.incidentArmed = true;
  s.oversight.brinkArmed = true;
  s.oversight.alignmentOOM = 0;
  return s;
}

// ============================================================================
describe('能力与对齐（D5b 3.2.2）', () => {
  it('capabilityLeadOOM：研发自动化公开之前恒为 0（A、Δ 也是）；公开之后等于 log10(m_full / 333)，每天的缓存与它相同', () => {
    const s = createInitialState(1, { worldLine: 'reference' });
    expect(capabilityLeadOOM(s)).toBe(0);
    while (!pastResearchAutomation(s)) {
      expect(s.day).toBeLessThan(10 * DAYS_PER_YEAR);   // 只是防死循环（v1.4 参考线研发自动化 2033 年初才公开；v1.3.1 是 2030 年初）
      expect(advance(s, 28, { policy: defaultPolicy }).stoppedBy).toBe('days');
      if (pastResearchAutomation(s)) break;
      expect(s.oversight.capabilityOOM).toBe(0);
      expect(s.oversight.alignmentOOM).toBe(0);
      expect(s.oversight.capabilityGrowthOOMPerYear).toBe(0);
      expect(alignmentGapOOM(s)).toBe(0);
    }
    // 公开之后 m_full 还可能一时不过 333（玩家落后、或被季度快照的前沿夹住）：那时 c = 0；等它越过
    while (capabilityLeadOOM(s) === 0) {
      expect(researchAmplification(s)).toBeLessThanOrEqual(AMDAHL_AT_AR);
      expect(s.day).toBeLessThan(12 * DAYS_PER_YEAR);   // 同上，只是防死循环
      advance(s, 28, { policy: defaultPolicy });
    }
    const c = capabilityLeadOOM(s);
    expect(c).toBe(Math.log10(researchAmplification(s) / AMDAHL_AT_AR));
    expect(c).toBeGreaterThan(0);
    expect(s.oversight.capabilityOOM).toBe(c);
    expect(s.oversight.alignmentOOM).toBeGreaterThan(0);
    expect(s.oversight.alignmentOOM).toBeLessThanOrEqual(c);
    // 正好在研发自动化那一点：m_full = 333，c = 0
    const t = started();
    t.events.announced.push('ms:AR');
    t.grok.G = publicResearchParams().G_AR;
    t.markets.snapshot.G = t.grok.G;
    expect(capabilityLeadOOM(t)).toBe(0);
  });

  it('alignmentCatchupPerYear：e = 0 时 = K0 / (1 + c/8)；1 + e/参照 每翻一倍 kEff 加 K0 × ALIGN_K_PER_DOUBLING；Neuralink 3 级 ×1.5、4 级 ×2；安全节点乘 k', () => {
    const s = started();
    expect(techEffect(s, 'safetyResearch')).toBe(1);
    expect(neuralinkLevel(s)).toBe(NEURALINK_START_LEVEL);
    expect(NEURALINK_ALIGN_K_MULT[NEURALINK_START_LEVEL]).toBe(1);
    for (const c of [0, 2, 8, 16]) expect(alignmentCatchupPerYear(s, c, 0)).toBeCloseTo(ALIGN_K0 / (1 + c / ALIGN_C_HALF_OOM), 14);
    const rev = Math.max(governedRevenuePerYear(s), ALIGN_REVENUE_FLOOR_USD);
    const usd = (x: number): number => ALIGN_SAFETY_SHARE_REF * rev * (x - 1);   // 1 + e / 参照 = x
    for (const c of [0, 4]) {
      const step = (ALIGN_K0 * ALIGN_K_PER_DOUBLING) / (1 + c / ALIGN_C_HALF_OOM);
      expect(alignmentCatchupPerYear(s, c, usd(2)) - alignmentCatchupPerYear(s, c, 0)).toBeCloseTo(step, 12);
      expect(alignmentCatchupPerYear(s, c, usd(4)) - alignmentCatchupPerYear(s, c, usd(2))).toBeCloseTo(step, 12);
      expect(alignmentCatchupPerYear(s, c, usd(16)) - alignmentCatchupPerYear(s, c, usd(8))).toBeCloseTo(step, 12);
    }
    expect(safetyShareOfRevenue(s, 1e9)).toBeCloseTo(1e9 / rev, 15);
    // 营收低于下限时按下限算强度
    const small = cloneState(s);
    small.finance.revenue.smoothPerYear.spacex = 1e9;
    expect(safetyShareOfRevenue(small, 1e8)).toBe(1e8 / ALIGN_REVENUE_FLOOR_USD);
    // Neuralink
    const k0 = alignmentCatchupPerYear(s, 3, 1e9);
    const nl = cloneState(s);
    nl.companies.neuralink.level = 3;
    expect(alignmentCatchupPerYear(nl, 3, 1e9) / k0).toBeCloseTo(1.5, 14);
    nl.companies.neuralink.level = 4;
    expect(alignmentCatchupPerYear(nl, 3, 1e9) / k0).toBeCloseTo(2, 14);
    // 安全节点：都乘 k，不再动 r*（alignmentRiskRate 为 1）
    const nodes = cloneState(s);
    nodes.tech.done.push('evals', 'redTeam', 'interpretability', 'autoResearchAudit', 'scalableOversight');
    recomputeTechEffects(nodes);
    const mul = ALIGN_TECH_K_MUL.redTeam * ALIGN_TECH_K_MUL.interpretability * ALIGN_TECH_K_MUL.autoResearchAudit * ALIGN_TECH_K_MUL.scalableOversight;
    expect(techEffect(nodes, 'safetyResearch')).toBeCloseTo(mul, 14);
    expect(techEffect(nodes, 'alignmentRiskRate')).toBe(1);
    expect(alignmentCatchupPerYear(nodes, 3, 1e9) / k0).toBeCloseTo(mul, 14);
  });

  it('对齐 A：c 不变时按 e^(−kt) 逼近、不越过 c；c 回落时 A 被夹到 c', () => {
    const s = started();
    const c = pastAR(s, 3, 0);
    expect(c).toBeGreaterThan(2);
    s.oversight.safetyUsdPerYear = 2e9;
    stepOversight(s);
    const k = alignmentCatchupPerYear(s, c);
    expect(s.oversight.safetyFundedPerYear).toBeCloseTo(2e9, 3);
    let A = s.oversight.alignmentOOM;
    expect(A).toBeCloseTo(c * (1 - Math.exp(-k / DAYS_PER_YEAR)), 12);
    for (let n = 2; n <= DAYS_PER_YEAR; n++) {
      stepOversight(s);
      expect(s.oversight.capabilityOOM).toBe(c);
      expect(s.oversight.alignmentOOM).toBeGreaterThan(A);
      expect(s.oversight.alignmentOOM).toBeLessThan(c);
      A = s.oversight.alignmentOOM;
    }
    expect(A).toBeCloseTo(c * (1 - Math.exp(-k)), 10);
    expect(alignmentGapOOM(s)).toBeCloseTo(c * Math.exp(-k), 10);
    // A 追上之后 c 回落：A 当天被夹到新的 c，Δ = 0
    s.oversight.alignmentOOM = c;
    s.grok.G -= 1;
    s.markets.snapshot.G = s.grok.G;
    const c2 = capabilityLeadOOM(s);
    expect(c2).toBeLessThan(c);
    stepOversight(s);
    expect(s.oversight.capabilityOOM).toBe(c2);
    expect(s.oversight.alignmentOOM).toBe(c2);
    expect(alignmentGapOOM(s)).toBe(0);
  });
});

// ============================================================================
describe('看不住（D5b 3.2.3）', () => {
  it('missProbability：Δ = 半数点时为 ALIGN_MISS_BY_AUTONOMY[档] × 0.5；0 档为 0；深空取光延迟下限', () => {
    for (const a of [1, 2, 3]) {
      expect(missProbability(ALIGN_MISS_HALF_OOM, a, 'launchOps')).toBe(ALIGN_MISS_BY_AUTONOMY[a] * 0.5);
      expect(missProbability(ALIGN_MISS_HALF_OOM, a, 'jobs')).toBe(ALIGN_MISS_BY_AUTONOMY[a] * 0.5);
      // 逻辑斯蒂的读法：Δ = 0.5 → 约 1%，2.0 → 约 91%（完全自主）
      expect(missProbability(0.5, 3, 'production')).toBeCloseTo(1 / 101, 12);
      expect(missProbability(2, 3, 'production')).toBeCloseTo(1 / (1 + 0.1), 12);
      // 深空：Δ 小时就是光延迟下限；Δ 大时取逻辑斯蒂
      expect(missProbability(0, a, 'deepSpace')).toBe(DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY[a]);
      expect(missProbability(0, a, 'buildout')).toBeLessThan(DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY[a]);
    }
    expect(missProbability(3, 3, 'deepSpace')).toBe(missProbability(3, 3, 'launchOps'));
    expect(missProbability(3, 3, 'deepSpace')).toBeGreaterThan(DEEPSPACE_LIGHT_DELAY_MISS_BY_AUTONOMY[3]);
    for (const d of ['launchOps', 'deepSpace', 'jobs'] as const) expect(missProbability(5, 0, d)).toBe(0);
    expect(missProbability(100, 3, 'launchOps')).toBe(1);
  });

  it('看不住占比：没有委托为 0；只委托一个权重 1 的域、miss = 1、开放 7 份权重时为 1/7（阶段一 6 份，阶段四起 10 份）', () => {
    const s = started();
    stepDayInPlace(s);
    expect(s.oversight.exposureShare).toBe(0);
    expect(exposureShare(s)).toBe(0);
    unlock(s, 'dispatcher');
    s.oversight.capabilityOOM = 100;   // Δ = 100：完全自主的 miss = 1（只读缓存的读数，不走 step）
    s.oversight.alignmentOOM = 0;
    delegate(s, 3, 'launchOps');
    expect(oversightUsage(s)).toBeLessThanOrEqual(s.oversight.capacitySlots);
    expect(domainExposure(s, 'launchOps')).toBe(1);
    expect(exposureShare(s)).toBeCloseTo(1 / 6, 15);   // 阶段一：自动研究 2 + 三个开放的域 + 岗位 1
    s.phase.current = 2;
    expect(exposureShare(s)).toBeCloseTo(1 / 7, 15);
    s.phase.current = 4;
    expect(exposureShare(s)).toBeCloseTo(1 / 10, 15);
  });

  it('覆盖：容量不够时 u = (1 − cov) + cov × miss；自动研究乘限速，岗位按“常规自主”乘份额；没委托为 0', () => {
    const s = started();
    unlock(s, 'dispatcher', 'autoResearch');
    s.oversight.capabilityOOM = 1;
    s.oversight.alignmentOOM = 0;
    delegate(s, 3, ...ROUTINE);
    delegate(s, 2, 'autoResearch');
    s.oversight.researchThrottle = 0.5;
    s.oversight.jobsToGrok.share = 0.5;
    const cap = oversightCapacity(s), used = oversightUsage(s);
    expect(used).toBeGreaterThan(cap);
    const cov = cap / used;
    const gap = 1;
    expect(domainExposure(s, 'launchOps')).toBeCloseTo((1 - cov) + cov * missProbability(gap, 3, 'launchOps'), 14);
    expect(domainExposure(s, 'autoResearch')).toBeCloseTo(0.5 * ((1 - cov) + cov * missProbability(gap, 2, 'autoResearch')), 14);
    expect(domainExposure(s, 'jobs')).toBeCloseTo(0.5 * ((1 - cov) + cov * missProbability(gap, 2, 'jobs')), 14);
    expect(domainExposure(s, 'computeAlloc')).toBe(0);
    const want = (3 * domainExposure(s, 'launchOps') + 2 * domainExposure(s, 'autoResearch') + domainExposure(s, 'jobs')) / 6;
    expect(exposureShare(s)).toBeCloseTo(want, 14);
  });
});

// ============================================================================
describe('风险（D5b 3.2.4）', () => {
  it('r* 不变时 r 按 e^(−δt) 逼近；投影与“几周后到”是同一条闭式；收回委托后只往 0 回落', () => {
    const s = started();
    unlock(s, 'dispatcher');
    delegate(s, 3, ...ROUTINE);   // 研发自动化之前：6 格占用、4 格容量
    stepOversight(s);
    const rs = riskEquilibrium(s);
    expect(rs).toBeGreaterThan(0);
    expect(rs).toBeCloseTo(ALIGN_RISK_GAIN * s.oversight.exposureShare * riskCapabilityFactor(0), 15);
    for (let n = 2; n <= 70; n++) stepOversight(s);
    expect(s.oversight.risk).toBeCloseTo(rs * (1 - Math.pow(KEEP_PER_DAY, 70)), 13);
    expect(s.oversight.risk).toBeCloseTo(rs * (1 - Math.exp(-ALIGN_RISK_RELAX_PER_WEEK * 10)), 13);
    const r = s.oversight.risk;
    expect(riskAfterWeeks(s, 10)).toBeCloseTo(rs + (r - rs) * Math.exp(-0.4), 14);
    const level = (r + rs) / 2;
    expect(weeksUntilRisk(s, level)).toBeCloseTo(Math.log((rs - r) / (rs - level)) / ALIGN_RISK_RELAX_PER_WEEK, 12);
    expect(weeksUntilRisk(s, rs)).toBeNull();
    expect(weeksUntilRisk(s, r / 2)).toBe(0);
    // 收回：r* = 0，每周 ×e^(−δ)
    delegate(s, 0, ...ROUTINE);
    for (let n = 0; n < DAYS_PER_WEEK; n++) stepOversight(s);
    expect(riskEquilibrium(s)).toBe(0);
    expect(s.oversight.risk).toBeCloseTo(r * Math.exp(-ALIGN_RISK_RELAX_PER_WEEK), 14);
    expect(s.oversight.peakRisk).toBe(r);
  });

  it('研发自动化之前 r* ≤ 0.75 到不了临界；c ≥ 2 时能力系数为 1，事故线 0.5 正好对应看不住 20%', () => {
    expect(riskCapabilityFactor(0)).toBeCloseTo(0.3, 15);
    expect(riskCapabilityFactor(1)).toBeCloseTo(0.65, 15);
    expect(riskCapabilityFactor(2)).toBe(1);
    expect(riskCapabilityFactor(12)).toBe(1);
    expect(ALIGN_RISK_GAIN * 1 * riskCapabilityFactor(0)).toBeLessThan(ALIGNMENT_BRINK_RISK);
    expect(ALIGN_RISK_GAIN * SYMBIOSIS_UNSUP_SHARE_MAX * riskCapabilityFactor(2)).toBeCloseTo(ALIGNMENT_INCIDENT_RISK, 15);
    // 阶段一开放的四个域全部完全自主、容量远不够：两年里风险到不了临界，也不失控
    const s = started(6);
    unlock(s, 'dispatcher', 'autoResearch');
    delegate(s, 3, 'launchOps', 'production', 'buildout', 'autoResearch');
    for (let d = 0; d < 2 * DAYS_PER_YEAR; d++) {
      expect(advance(s, 1, { policy: answerDefaultsPolicy }).stoppedBy).toBe('days');
      expect(pastResearchAutomation(s)).toBe(false);
      expect(riskEquilibrium(s)).toBeLessThanOrEqual(ALIGN_RISK_GAIN * riskCapabilityFactor(0) + 1e-15);
      expect(checkOversightInvariants(s)).toBeNull();
    }
    expect(s.oversight.exposureShare).toBeGreaterThan(0);
    expect(s.oversight.peakRisk).toBeLessThan(ALIGNMENT_BRINK_RISK);
    expect(s.oversight.lostControl).toBe(false);
    expect(s.events.log.some((e) => e.kind === 'oversight' && e.text.includes('临界'))).toBe(false);
  });
});

// ============================================================================
describe('事故（D5b 3.3.2）', () => {
  /** c ≈ 3.5、A = 0 的状态：发射排程 1 档、生产配置 3 档、自动研究 1 档。 */
  function incidentState(): GameState {
    const s = started(5);
    unlock(s, 'dispatcher', 'autoResearch');
    pastAR(s, 3, 0);
    delegate(s, 1, 'launchOps');
    delegate(s, 3, 'production');
    delegate(s, 1, 'autoResearch');
    return s;
  }

  it('出事的一方按贡献 W_d × u_d 抽（固定种子下的频率检验）；没有看不住的部分就不出事', () => {
    const s = incidentState();
    const parts = exposureContributions(s);
    expect(parts.map((p) => p.who)).toEqual(['launchOps', 'production', 'autoResearch']);
    const total = parts.reduce((a, p) => a + p.weight, 0);
    const N = 3000;
    const count: Record<string, number> = {};
    for (let i = 0; i < N; i++) {
      s.oversight.risk = 0.6;
      s.oversight.alignmentOOM = 0;   // 直接调 stepOversight 时 A 每次都往 c 追一天：复位，贡献保持不变
      s.oversight.incidentArmed = true;
      s.oversight.stallUntilDay = {};
      s.events.pending = null;
      s.events.queue = [];
      const before = s.oversight.incidents;
      stepOversight(s);
      expect(s.oversight.incidents).toBe(before + 1);
      const ref = s.events.pending!.ref!;
      count[ref] = (count[ref] ?? 0) + 1;
    }
    for (const p of parts) {
      const q = p.weight / total, f = (count[p.who] ?? 0) / N;
      expect(Math.abs(f - q), p.who).toBeLessThan(4 * Math.sqrt((q * (1 - q)) / N));
    }
    // 收回全部：风险再高也不出事
    const t = incidentState();
    clearDelegations(t);
    t.oversight.risk = 0.7;
    stepOversight(t);
    expect(t.oversight.exposureShare).toBe(0);
    expect(t.oversight.incidents).toBe(0);
    expect(t.events.pending).toBeNull();
  });

  it('错发指令让出事的一方停工 ceil(14 × 严重度) 天（到期日是整数）：停工期间占格 0、看不住 0；正文写停工；审计让 A 追上 0.3 个量级、不越过 c', () => {
    const s = incidentState();
    let found = false;
    for (let i = 0; i < 50 && !found; i++) {
      s.oversight.risk = 0.6;
      s.oversight.incidentArmed = true;
      s.oversight.stallUntilDay = {};
      s.events.pending = null;
      s.events.queue = [];
      stepOversight(s);
      found = s.events.pending!.title.includes('错发指令');
    }
    expect(found).toBe(true);
    const d = s.events.pending!;
    const dom = d.ref as DelegationDomain;
    const sev = INCIDENT_SEVERITY_BY_AUTONOMY[s.oversight.delegations[dom].autonomy] * (s.oversight.risk / ALIGNMENT_INCIDENT_RISK);
    const days = Math.ceil(INCIDENT_STALL_DAYS.misdirect * sev);
    expect(s.oversight.stallUntilDay[dom]).toBe(s.day + 1 + days);
    expect(Number.isInteger(s.oversight.stallUntilDay[dom])).toBe(true);
    expect(d.body).toContain(`停工 ${days} 天`);
    expect(d.body).toContain('看不住占比');
    expect(domainStalled(s, dom)).toBe(true);
    expect(domainSlots(s, dom)).toBe(0);
    expect(domainExposure(s, dom)).toBe(0);
    expect(exposureContributions(s).some((p) => p.who === dom)).toBe(false);
    const back = cloneState(s);
    back.day = s.oversight.stallUntilDay[dom]!;
    expect(domainStalled(back, dom)).toBe(false);
    expect(domainSlots(back, dom)).toBeGreaterThan(0);
    // 审计：风险 −10%，A += 0.3（不越过 c）
    const a = cloneState(s);
    const A0 = a.oversight.alignmentOOM, r0 = a.oversight.risk;
    expect(applyAction(a, { type: 'answerDecision', decisionId: d.id, optionId: 'expand' }).ok).toBe(true);
    expect(a.oversight.alignmentOOM).toBeCloseTo(A0 + INCIDENT_AUDIT_ALIGN_GAIN_OOM, 14);
    expect(a.oversight.risk).toBeCloseTo(r0 - INCIDENT_AUDIT_RISK_DROP, 14);
    const b = cloneState(s);
    b.oversight.alignmentOOM = b.oversight.capabilityOOM - 0.1;
    expect(applyAction(b, { type: 'answerDecision', decisionId: d.id, optionId: 'expand' }).ok).toBe(true);
    expect(b.oversight.alignmentOOM).toBe(b.oversight.capabilityOOM);
  });

  it('岗位停工：交还人工——不占格、不看不住，人力成本与 slip 的倍数回到 1；到期恢复', () => {
    const s = started();
    s.oversight.jobsToGrok.share = 0.5;
    s.oversight.capabilityOOM = 2;
    expect(staffCostFactor(s)).toBeLessThan(1);
    expect(jobsToGrokSlipFactor(s)).toBeLessThan(1);
    expect(jobsToGrokSlots(s)).toBeGreaterThan(0);
    expect(domainExposure(s, 'jobs')).toBeGreaterThan(0);
    s.oversight.stallUntilDay.jobs = s.day + 10;
    expect(staffCostFactor(s)).toBe(1);
    expect(jobsToGrokSlipFactor(s)).toBe(1);
    expect(jobsToGrokSlots(s)).toBe(0);
    expect(oversightUsage(s)).toBe(0);
    expect(domainExposure(s, 'jobs')).toBe(0);
    s.day += 10;
    expect(staffCostFactor(s)).toBeLessThan(1);
    expect(jobsToGrokSlots(s)).toBeGreaterThan(0);
  });
});

// ============================================================================
describe('临界（D5b 3.3.3）', () => {
  /** c ≈ 3.5、A = 0、三个常规域完全自主（看不住占比约 1/2，r* ≈ 1.25）、风险 0.79、事故不武装。 */
  function brinkState(): GameState {
    const s = started(5);
    unlock(s, 'dispatcher');
    pastAR(s, 3, 0);
    delegate(s, 3, ...ROUTINE);
    s.oversight.risk = 0.79;
    s.oversight.incidentArmed = false;
    return s;
  }

  it('风险到 0.8 开一次（之后不再开）；0.6 以下重新武装，再到 0.8 再开一次；正文写 r、r* 与几周后失控', () => {
    const s = brinkState();
    expect(riskEquilibrium(s)).toBeGreaterThan(1);
    let opened = -1;
    for (let i = 0; i < 400 && !s.oversight.lostControl; i++) {
      s.oversight.alignmentOOM = 0;   // A 复位，r* 保持不变
      stepOversight(s);
      if (opened < 0 && decisionsOf(s, 'alignmentBrink') > 0) {
        opened = i;
        expect(s.oversight.risk).toBeGreaterThanOrEqual(ALIGNMENT_BRINK_RISK);
        expect(s.oversight.brinkArmed).toBe(false);
        const d = s.events.pending!;
        expect(d.kind).toBe('alignmentBrink');
        expect(d.defaultOptionId).toBe('recallAll');
        expect(d.options.map((o) => o.id)).toEqual(['recallAll', 'recallTop2', 'continue']);
        const wk = Math.max(1, Math.ceil(weeksUntilRisk(s, ALIGNMENT_LOSS_RISK)!));
        expect(d.body).toContain(`对齐风险到了 ${Math.round(s.oversight.risk * 100)}%`);
        expect(d.body).toContain(`约 ${wk} 周后失控`);
        expect(d.body).toContain('100% 以上');
      }
    }
    expect(opened).toBeGreaterThanOrEqual(0);
    expect(decisionsOf(s, 'alignmentBrink')).toBe(1);   // 只开一次（直接调 stepOversight，待决不挡；一直涨到失控也不再开）
    expect(s.oversight.lostControl).toBe(true);
    // 0.6 以下重新武装（另起一份没失控的）
    const t = brinkState();
    for (let i = 0; i < 40 && decisionsOf(t, 'alignmentBrink') === 0; i++) stepOversight(t);
    expect(decisionsOf(t, 'alignmentBrink')).toBe(1);
    expect(t.oversight.brinkArmed).toBe(false);
    t.oversight.risk = 0.61;
    stepOversight(t);
    expect(t.oversight.brinkArmed).toBe(false);
    t.oversight.risk = ALIGNMENT_BRINK_REARM_RISK - 0.01;
    stepOversight(t);
    expect(t.oversight.brinkArmed).toBe(true);
    t.oversight.risk = 0.79;
    for (let i = 0; i < 40 && decisionsOf(t, 'alignmentBrink') < 2; i++) stepOversight(t);
    expect(decisionsOf(t, 'alignmentBrink')).toBe(2);
  });

  it('暂停型：待决的临界挡住时间；离线推进停在临界，回来时还没失控', () => {
    const s = realPastAR();
    expect(s.oversight.capabilityOOM).toBeGreaterThanOrEqual(2.5);
    delegate(s, 3, ...ROUTINE);
    s.oversight.risk = 0.799;
    s.oversight.incidentArmed = false;
    const off = cloneState(s);
    // 在线：advance 不带策略，遇到决策停下；到临界之后时间不再走
    for (let k = 0; k < 10 && s.events.pending?.kind !== 'alignmentBrink'; k++) {
      if (s.events.pending !== null) applyAction(s, { type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId });
      advance(s, 30);
    }
    expect(s.events.pending?.kind).toBe('alignmentBrink');
    const day = s.day;
    expect(advance(s, 30)).toMatchObject({ daysStepped: 0, stoppedBy: 'decision' });
    expect(s.day).toBe(day);
    expect(s.oversight.lostControl).toBe(false);
    // 离线：同样停在临界（离线不带策略，决策留给玩家）
    const rep = advanceOffline(off, 30 * 60 * 1000);
    expect(rep.stoppedBy).toBe('decision');
    expect(off.events.pending?.kind).toBe('alignmentBrink');
    expect(rep.pendingDecisionId).toBe(off.events.pending!.id);
    expect(off.oversight.lostControl).toBe(false);
  });

  it('全面收回：所有业务域 autonomy = 0、岗位收回，深空作业只降到 1 档（光延迟）；只收回两项：贡献最大的两项；继续：不动', () => {
    const s = started();
    s.phase.current = 4;
    unlock(s, 'dispatcher', 'autoResearch');
    s.oversight.capabilityOOM = 3;
    s.oversight.alignmentOOM = 0;
    for (const d of DELEGATION_DOMAINS) s.oversight.delegations[d] = { autonomy: 3, sinceDay: 0, lastRunDay: null };
    s.oversight.jobsToGrok.share = 1;
    const ask = (t: GameState, optionId: string): void => {
      const id = openDecision(t, makeAlignmentBrinkDecision(t));
      expect(applyAction(t, { type: 'answerDecision', decisionId: id, optionId }).ok, optionId).toBe(true);
      expect(t.events.pending).toBeNull();
    };
    const all = cloneState(s);
    ask(all, 'recallAll');
    for (const d of DELEGATION_DOMAINS) {
      expect(all.oversight.delegations[d].autonomy, d).toBe(d === 'deepSpace' ? ALIGNMENT_BRINK_RECALL_DEEPSPACE_AUTONOMY : 0);
    }
    expect(all.oversight.jobsToGrok.share).toBe(0);
    expect(exposureShare(all)).toBeLessThan(exposureShare(s));
    const top = exposureContributions(s).sort((a, b) => b.weight - a.weight).slice(0, 2).map((p) => p.who);
    expect(top).toContain('deepSpace');
    const two = cloneState(s);
    ask(two, 'recallTop2');
    for (const d of DELEGATION_DOMAINS) {
      const want = !top.includes(d) ? 3 : d === 'deepSpace' ? ALIGNMENT_BRINK_RECALL_DEEPSPACE_AUTONOMY : 0;
      expect(two.oversight.delegations[d].autonomy, d).toBe(want);
    }
    expect(two.oversight.jobsToGrok.share).toBe(top.includes('jobsToGrok') ? 0 : 1);
    const keep = cloneState(s);
    ask(keep, 'continue');
    expect(keep.oversight.delegations).toEqual(s.oversight.delegations);
    expect(keep.oversight.jobsToGrok.share).toBe(1);
  });
});

// ============================================================================
describe('失控（D5b 3.3.4）', () => {
  it('风险到 100% 置失控（粘住）；之后照常算 c、A、看不住占比与风险（删掉提前返回的回归），但不再开事故与临界决策', () => {
    const s = started(5);
    unlock(s, 'dispatcher');
    const c = pastAR(s, 3, 0);
    delegate(s, 3, ...ROUTINE);
    s.oversight.risk = 1 - 1e-4;
    stepOversight(s);
    const o = s.oversight;
    expect(o.lostControl).toBe(true);
    expect(o.lostControlDay).toBe(s.day);
    expect(o.risk).toBe(1);
    expect(s.events.pending).toBeNull();
    expect(s.events.log.some((e) => e.kind === 'oversight' && e.text.includes('失控'))).toBe(true);
    // 之后：事故武装着、风险 100%、看不住占比 > 0，也不开决策；A 照常追 c，窗口照常记
    o.incidentArmed = true;
    o.brinkArmed = true;
    const A0 = o.alignmentOOM, inc = o.incidents;
    for (let i = 0; i < 30; i++) { s.day++; stepOversight(s); }
    expect(o.incidents).toBe(inc);
    expect(s.events.pending).toBeNull();
    expect(s.events.queue.length).toBe(0);
    expect(o.capabilityOOM).toBe(c);
    expect(o.alignmentOOM).toBeGreaterThan(A0);
    expect(o.exposureShare).toBeGreaterThan(0.4);
    expect(o.exposureWeeks.some((w) => w > 0)).toBe(true);
    // 收回之后风险照常回落，标志不变
    clearDelegations(s);
    for (let i = 0; i < 14; i++) { s.day++; stepOversight(s); }
    expect(o.risk).toBeLessThan(1);
    expect(o.risk).toBeCloseTo(Math.exp(-2 * ALIGN_RISK_RELAX_PER_WEEK), 12);
    expect(o.lostControl).toBe(true);
    expect(checkOversightInvariants(s, true)).toBeNull();
  });
});

// ============================================================================
describe('不变量', () => {
  it('checkOversightInvariants：正常推进全程为 null；A > c、占比越界、风险越界、失控标志被清除或不一致、停工日不是整数时报错', () => {
    const s = started(6);
    unlock(s, 'dispatcher');
    delegate(s, 3, ...ROUTINE);
    let prev = false;
    for (let d = 0; d < DAYS_PER_YEAR; d++) {
      advance(s, 1, { policy: answerDefaultsPolicy });
      expect(checkOversightInvariants(s, prev)).toBeNull();
      prev = s.oversight.lostControl;
    }
    const bad = (f: (t: GameState) => void, prevLost = false): string | null => {
      const t = cloneState(s);
      f(t);
      return checkOversightInvariants(t, prevLost);
    };
    expect(bad((t) => { t.oversight.capabilityOOM = 1; t.oversight.alignmentOOM = 1.5; })).toContain('对齐 A');
    expect(bad((t) => { t.oversight.alignmentOOM = -0.1; })).toContain('对齐 A');
    expect(bad((t) => { t.oversight.exposureShare = 1.2; })).toContain('看不住占比');
    expect(bad((t) => { t.oversight.worstYearShare = -0.1; })).toContain('最差 52 周');
    expect(bad((t) => { t.oversight.risk = 1.01; })).toContain('对齐风险');
    expect(bad(() => undefined, true)).toContain('失控标志被清除');
    expect(bad((t) => { t.oversight.lostControl = true; })).toContain('失控日');
    expect(bad((t) => { t.oversight.peakRisk = 1; })).toContain('没有失控标志');
    expect(bad((t) => { t.oversight.stallUntilDay.launchOps = 10.5; })).toContain('整数');
  });
});

// ============================================================================
describe('信息边界（D5b 3.5）', () => {
  it('换隐藏的世界线参数（G_AR、a_R0、α 等），公开量相同：c、k、Δ、看不住占比、r*、投影、决策文字与一周的 stepOversight 逐位相同', () => {
    const s = started(3);
    unlock(s, 'dispatcher', 'autoResearch');
    pastAR(s, 3, 0.5);
    delegate(s, 3, 'launchOps');
    delegate(s, 2, 'production');
    delegate(s, 1, 'autoResearch');
    s.oversight.jobsToGrok.share = 0.5;
    s.oversight.safetyUsdPerYear = 1e9;
    s.oversight.risk = 0.6;
    const look = (t: GameState): string => json({
      c: capabilityLeadOOM(t), k: alignmentCatchupPerYear(t), gap: alignmentGapOOM(t), x: exposureShare(t), rs: riskEquilibrium(t),
      r26: riskAfterWeeks(t, 26), w: [weeksUntilRisk(t, 0.5), weeksUntilRisk(t, 0.8), weeksUntilRisk(t, 1)], parts: exposureContributions(t),
      brink: makeAlignmentBrinkDecision(t), inc: makeAlignmentIncidentDecision(t),
    });
    const run = (t: GameState): string => {
      const a = look(t);
      for (let i = 0; i < 7; i++) { t.day++; stepOversight(t); }
      return a + look(t) + json(t.oversight) + json(t.events.pending) + json(t.events.queue) + json(t.events.log.slice(-10));
    };
    const base = run(cloneState(s));
    for (let k = 1; k <= 3; k++) {
      const t = cloneState(s);
      t.world.params = sampleParams(createRng(1000 + k));
      expect(t.world.params.G_AR).not.toBe(s.world.params.G_AR);
      expect(run(t)).toBe(base);
    }
  });
});

// ============================================================================
describe('默认策略（D5b 3.8）', () => {
  const budgetOf = (acts: Action[]): { governanceUsdPerYear: number; safetyUsdPerYear: number } | null => {
    const a = acts.find((x) => x.type === 'setOversightBudget');
    return a && a.type === 'setOversightBudget' ? a : null;
  };

  it('安全研究 = max(3×10⁸, 营收 × 0.25% × 2^事故数，到 4% 为止)；只往上补，高出现行预算一成以上才改', () => {
    const s = started();
    unlock(s, 'dispatcher');
    delegate(s, 1, 'launchOps');
    const rev = governedRevenuePerYear(s);
    expect(budgetOf(defaultPolicy(s))!.safetyUsdPerYear).toBe(Math.max(POLICY_SAFETY_USD_PER_YEAR, POLICY_SAFETY_REVENUE_SHARE * rev));
    const big = cloneState(s);
    big.finance.revenue.smoothPerYear.spacex = 1e12;
    expect(budgetOf(defaultPolicy(big))!.safetyUsdPerYear).toBeCloseTo(POLICY_SAFETY_REVENUE_SHARE * 1e12, 3);
    big.oversight.incidents = 2;
    const want2 = POLICY_SAFETY_REVENUE_SHARE * POLICY_SAFETY_RAISE_ON_INCIDENT ** 2 * 1e12;
    expect(budgetOf(defaultPolicy(big))!.safetyUsdPerYear).toBeCloseTo(want2, 3);
    big.oversight.incidents = 30;
    expect(budgetOf(defaultPolicy(big))!.safetyUsdPerYear).toBeCloseTo(POLICY_SAFETY_REVENUE_SHARE_MAX * 1e12, 3);
    // 只往上补：现行预算比目标高时不降；比目标低不到一成时不改
    const high = cloneState(big);
    high.oversight.incidents = 0;
    high.oversight.safetyUsdPerYear = 5e10;
    const hb = budgetOf(defaultPolicy(high));
    expect(hb === null ? 5e10 : hb.safetyUsdPerYear).toBe(5e10);
    const near = cloneState(big);
    near.oversight.incidents = 0;
    near.oversight.safetyUsdPerYear = (POLICY_SAFETY_REVENUE_SHARE * 1e12) / 1.05;
    const nb = budgetOf(defaultPolicy(near));
    expect(nb === null ? near.oversight.safetyUsdPerYear : nb.safetyUsdPerYear).toBe(near.oversight.safetyUsdPerYear);
  });

  it('自动研究选档：对齐落后、这一档下 r* > 0.45 时不委托（容量够也不）；对齐跟上时照容量选，选中的档 r* 在线内', () => {
    const lag = started();
    unlock(lag, 'dispatcher', 'autoResearch');
    pastAR(lag, 3, 0);   // Δ ≈ 3.5：1 档的 miss ≈ 0.6
    lag.finance.revenue.smoothPerYear.spacex = 1e12;   // 治理预算补得起
    const gov = capacityWithGovernance(lag, 1e11);
    expect(riskEquilibriumIf(lag, 1, 0, gov)).toBeGreaterThan(POLICY_AR_RISK_EQ_MAX);
    expect(defaultPolicy(lag).some((a) => a.type === 'setDelegation' && a.autonomy > 0)).toBe(false);
    // 已经委托着：降档到 0
    const held = cloneState(lag);
    held.oversight.delegations.autoResearch = { autonomy: 2, sinceDay: 0, lastRunDay: null };
    expect(defaultPolicy(held).find((a) => a.type === 'setDelegation')).toMatchObject({ domain: 'autoResearch', autonomy: 0 });
    // 对齐跟上（Δ = 0）：照容量选档，选中的档 r* ≤ 升档的线
    const ok = cloneState(lag);
    ok.oversight.alignmentOOM = ok.oversight.capabilityOOM;
    const act = defaultPolicy(ok).find((a) => a.type === 'setDelegation');
    expect(act).toBeDefined();
    if (act && act.type === 'setDelegation') {
      expect(act.autonomy).toBeGreaterThan(0);
      const t = cloneState(ok);
      for (const a of defaultPolicy(ok)) expect(applyAction(t, a).ok).toBe(true);
      expect(riskEquilibriumIf(t, act.autonomy, 0, capacityWithGovernance(t, t.oversight.governanceUsdPerYear)))
        .toBeLessThanOrEqual(POLICY_AR_RISK_EQ_MAX * (1 - POLICY_AR_RISK_EQ_RAISE_MARGIN));
    }
  });

  it('临界的回答是全面收回；事故付得起就审计', () => {
    const s = started();
    unlock(s, 'dispatcher');
    s.oversight.capabilityOOM = 3;
    delegate(s, 3, ...ROUTINE);
    const id = openDecision(s, makeAlignmentBrinkDecision(s));
    const acts = defaultPolicy(s);
    expect(acts[0]).toEqual({ type: 'answerDecision', decisionId: id, optionId: 'recallAll' });
    const t = started();
    unlock(t, 'dispatcher');
    delegate(t, 3, 'launchOps');
    const id2 = openDecision(t, makeAlignmentIncidentDecision(t, { kind: 'misdirect', domain: 'launchOps', lossUsd: 0, credibilityLoss: 0 }));
    expect(defaultPolicy(t)[0]).toEqual({ type: 'answerDecision', decisionId: id2, optionId: 'expand' });
  });

  it('整合：真实推进到研发自动化之后、四个开放的域全部完全自主——默认策略先审计、降档，风险不到临界，不失控；固执的玩家（事故照常、不改委托与预算）到临界时由默认策略全面收回，不失控；全程不变量成立、可复现', () => {
    // 默认策略：出事就审计（对齐 +0.3 个量级、治理补齐），自动研究按 r* 降档——风险过事故线，但到不了临界
    const d0 = realPastAR(3.5);
    delegate(d0, 3, 'launchOps', 'production', 'buildout', 'autoResearch');
    for (let d = 0; d < DAYS_PER_YEAR; d++) {
      expect(advance(d0, 1, { policy: defaultPolicy, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
      expect(checkOversightInvariants(d0, false)).toBeNull();
    }
    expect(d0.oversight.incidents).toBeGreaterThanOrEqual(1);
    expect(d0.oversight.peakRisk).toBeGreaterThanOrEqual(ALIGNMENT_INCIDENT_RISK);
    expect(d0.oversight.peakRisk).toBeLessThan(ALIGNMENT_BRINK_RISK);
    expect(d0.oversight.lostControl).toBe(false);
    // 固执的玩家：事故一律照常，委托、岗位、预算都不动；临界照默认策略全面收回
    const stubborn = (v: Readonly<GameState>): Action[] => {
      const p = v.events.pending;
      if (p !== null && p.kind === 'alignmentIncident') return [{ type: 'answerDecision', decisionId: p.id, optionId: 'continue' }];
      return defaultPolicy(v).filter((a) => a.type !== 'setDelegation' && a.type !== 'setJobsToGrok' && a.type !== 'setOversightBudget' && a.type !== 'setResearchThrottle');
    };
    const run = (): GameState => {
      const s = realPastAR(3.5);
      delegate(s, 3, 'launchOps', 'production', 'buildout', 'autoResearch');
      let prev = false;
      for (let d = 0; d < DAYS_PER_YEAR; d++) {
        expect(advance(s, 1, { policy: stubborn, ctx: { checkInvariants: true } }).stoppedBy).toBe('days');
        expect(checkOversightInvariants(s, prev)).toBeNull();
        prev = s.oversight.lostControl;
      }
      return s;
    };
    const s = run();
    const o = s.oversight;
    expect(o.incidents).toBeGreaterThanOrEqual(1);
    expect(o.peakRisk).toBeGreaterThanOrEqual(ALIGNMENT_BRINK_RISK);
    expect(o.lostControl).toBe(false);
    expect(s.events.log.some((e) => e.kind === 'oversight' && e.text.includes('全面收回'))).toBe(true);
    for (const d of ROUTINE) expect(o.delegations[d].autonomy, d).toBe(0);
    expect(o.risk).toBeLessThan(ALIGNMENT_BRINK_RISK);
    expect(json(run())).toBe(json(s));
  });
});
