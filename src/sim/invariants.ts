// invariants.ts — 不变量检查（PLAN「校准、平衡与测试」）。tick 在 ctx.checkInvariants 为真时每天调用；测试默认打开。
//
//   1. 算力 ≤ min(发电, 散热, 芯片) × 每瓦算力：在轨每个批次、地面每个机房都检查。
//   2. 资金和质量不为负、都是有限数。
//   3. 质量守恒：造好的 = 待发射 + 入轨 + 发射损失；入轨 = 在轨 + 退化移除。
//   4. 市场收入不超过市场上限：六个市场逐个检查（收入 ≤ 需求 ≤ 上限），compute.serve 镜像的收入 ≤ 需求合计；
//      六个市场分到的服务算力合计不超过服务算力。
//   5. 日历：世界层周数 = floor(day / 7)；信誉在 0–100；阶段在 1–6。
//   6. 账目自洽：投资额度、市值不为负；增发压力系数和累计稀释在范围内；关联交易已罚的超额不多于实际超额；
//      芯片预留不超过库存；机房芯片不超过设计功率；算力的出租 + 现货 + 服务 + 训练 = 总有效功率。
//   7. 世界层和玩家 Grok 的状态量都是有限数（数值发散在这里就拦下，不让它流进存档和界面）。
//   8. （M3）对齐风险在 0–1、监督容量与占用不为负；科技进度与研究速度不为负；信号读数与预测题不超过上限、预测题的概率在 0–1。
//   9. （M4）新切片的钩子：optimus.checkOptimusInvariants、lunar.checkLunarInvariants（返回问题说明或 null）。钩子放在所属文件里，
//      实现包 C、D 填自己的条件，不用改这个文件；地基里是空的。
//  10. （M4-A）在轨：各壳层颗数之和 = 在轨颗数、每个壳层不超过容量 × 硬上限余量（I-8）、碎片指数有界、批次数 ≤ MAX_COHORTS、
//      累计剂量有限、空间级份额在 0–1、扣下的卫星与空间级备料不为负、出力系数在 (0, 1]、级联状态自洽。第 1 条的“metrics 与批次一致”
//      乘出力系数。
//      （M4-C，文件末尾）体力两类的收入 ≤ 销售能力、markets.phys 是 cats 的镜像、Robotaxi 不重复记账；岗位交给 Grok 的份额在 0–1。
// 违反时抛 InvariantError（消息说明哪一条、数值多少）。

import {
  CREDIBILITY_MAX, CREDIBILITY_MIN, DAYS_PER_WEEK, EQUITY_OVERHANG_FLOOR, FORECAST_QUESTION_CAP, RELATED_PARTY_LIMIT_USD_PER_YEAR, SIGNAL_LOG_CAP, TERAFAB_MAX_MODULES,
  KESSLER_DEBRIS_MAX, KESSLER_HARD_CAP_SLACK, MAX_COHORTS,
} from '../data/balance';
import { CAPEX_LINES } from './economy';
import { POOL_IDS, ENTITY_IDS } from './ids';
import { manifestKg, shellCapacity, SHELL_IDS, specEffectiveW } from './orbital';
import { siteEffectiveW } from './ground';
import { checkOptimusInvariants } from './optimus';
import { checkLunarInvariants } from './lunar';
import { companyFlowsPerYear, makeCompanyFlows } from './companies';
import type { GameState } from './state';

export class InvariantError extends Error {
  constructor(message: string) { super(`不变量被破坏：${message}`); this.name = 'InvariantError'; }
}

/** 相对容差（浮点累加误差）。 */
const REL_TOL = 1e-9;

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= REL_TOL * Math.max(1, Math.abs(a), Math.abs(b));
}

function nonNeg(name: string, x: number): void {
  if (!Number.isFinite(x) || x < 0) throw new InvariantError(`${name} = ${x}`);
}

function finite(name: string, x: number): void {
  if (!Number.isFinite(x)) throw new InvariantError(`${name} = ${x}`);
}

export function checkInvariants(s: GameState): void {
  // 2. 资金
  for (const p of POOL_IDS) nonNeg(`现金池 ${p}`, s.finance.pools[p]);
  for (const e of ENTITY_IDS) nonNeg(`${e} 债务`, s.finance.entities[e].debtUsd);
  if (s.finance.merged && (s.finance.pools.tesla !== 0 || s.finance.pools.spacex !== 0)) throw new InvariantError('合并后 Tesla/SpaceX 现金池应为 0');

  // 6. 投资额度、市值、增发压力、关联交易
  const bd = s.finance.budget;
  for (const l of CAPEX_LINES) nonNeg(`投资线 ${l} 的额度`, bd.bucket[l]);
  nonNeg('共享额度', bd.shared);
  for (const e of ENTITY_IDS) {
    const en = s.finance.entities[e];
    nonNeg(`${e} 市值`, en.marketCapUsd);
    if (!(en.overhang >= EQUITY_OVERHANG_FLOOR && en.overhang <= 1)) throw new InvariantError(`${e} 增发压力系数 = ${en.overhang}`);
    if (!(en.dilution >= 0 && en.dilution < 1)) throw new InvariantError(`${e} 累计稀释 = ${en.dilution}`);
  }
  const rp = s.finance.relatedParty;
  nonNeg('关联交易年度累计', rp.yearUsd); nonNeg('关联交易已罚的超额', rp.finedExcessUsd);
  if (rp.finedExcessUsd > Math.max(0, rp.yearUsd - RELATED_PARTY_LIMIT_USD_PER_YEAR) * (1 + REL_TOL) + 1e-6) {
    throw new InvariantError(`关联交易已罚的超额 ${rp.finedExcessUsd} 多于实际超额（年度累计 ${rp.yearUsd}）`);
  }

  // 1 + 2. 地面
  for (const x of s.ground.sites) {
    nonNeg(`机房 ${x.id} 芯片`, x.chipW); nonNeg(`机房 ${x.id} 电网`, x.gridW); nonNeg(`机房 ${x.id} 自建电源`, x.selfPowerW);
    nonNeg(`机房 ${x.id} 待接通的自建电源`, x.pendingSelfPowerW); nonNeg(`机房 ${x.id} 排队中的并网`, x.queuedGridW);
    nonNeg('自建电源储备', s.ground.spareSelfPowerW); nonNeg('自建电源储备（在路上）', s.ground.sparePendingSelfPowerW);
    if (x.chipW > x.capacityW * (1 + REL_TOL) + 1e-6) throw new InvariantError(`机房 ${x.id} 芯片 ${x.chipW} 超过设计功率 ${x.capacityW}`);
    if (x.gridW + x.selfPowerW > x.capacityW * (1 + REL_TOL) + 1e-6) {
      throw new InvariantError(`机房 ${x.id} 接通的供电 ${x.gridW + x.selfPowerW} 超过设计功率 ${x.capacityW}（多余的自建电源应退回储备）`);
    }
    const cap = Math.min(x.gridW + x.selfPowerW, x.chipW);
    if (siteEffectiveW(x) > cap * (1 + REL_TOL)) throw new InvariantError(`机房 ${x.id} 有效功率超过 min(供电, 芯片)`);
  }
  const gm = s.ground.metrics;
  if (gm.flops > gm.effectiveW * maxSiteEff(s) * (1 + REL_TOL) + 1e-6) throw new InvariantError('地面算力超过有效功率 × 能效');

  // 1 + 2. 在轨
  let effSum = 0, massSum = 0;
  for (const k of s.orbital.cohorts) {
    const x = k.spec;
    nonNeg(`批次 ${k.id} 数量`, k.count);
    for (const v of [x.massKg, x.panelKg, x.radiatorKg, x.computeKg, x.busKg, x.powerW, x.heatW, x.chipW, x.flopsPerJ]) nonNeg(`批次 ${k.id} 规格`, v);
    const e = specEffectiveW(x);
    if (e > Math.min(x.powerW, x.heatW, x.chipW) * (1 + REL_TOL)) throw new InvariantError(`批次 ${k.id} 有效功率超过 min(发电, 散热, 芯片)`);
    effSum += k.count * e; massSum += k.count * x.massKg;
  }
  const om = s.orbital.metrics;
  if (om.effectiveW > Math.min(om.powerW, om.heatW, om.chipW) * (1 + REL_TOL) + 1e-6) throw new InvariantError('在轨有效功率超过 min(发电, 散热, 芯片)');
  // M4-A：metrics.effectiveW 乘了出力系数（太阳风暴安全模式时 < 1，平时恰好是 1）
  if (!near(om.effectiveW, effSum * om.availability) && s.day > 0) throw new InvariantError(`在轨 metrics 与批次不一致：${om.effectiveW} vs ${effSum} × ${om.availability}`);

  // 3. 质量守恒
  const L = s.launch.cum;
  nonNeg('入轨质量', L.deliveredKg.orbitalCompute); nonNeg('发射损失', L.lostKg.orbitalCompute);
  const mk = manifestKg(s.orbital);
  nonNeg('待发射质量', mk);
  if (!near(s.orbital.cumBuiltKg, mk + L.deliveredKg.orbitalCompute + L.lostKg.orbitalCompute)) {
    throw new InvariantError(`造星质量 ${s.orbital.cumBuiltKg} ≠ 待发射 ${mk} + 入轨 ${L.deliveredKg.orbitalCompute} + 损失 ${L.lostKg.orbitalCompute}`);
  }
  if (!near(L.deliveredKg.orbitalCompute, massSum + s.orbital.cumRemovedKg)) {
    throw new InvariantError(`入轨质量 ${L.deliveredKg.orbitalCompute} ≠ 在轨 ${massSum} + 移除 ${s.orbital.cumRemovedKg}`);
  }
  nonNeg('芯片库存', s.chips.inventoryW);
  const rs = s.chips.reserved;
  nonNeg('芯片预留（地面）', rs.ground); nonNeg('芯片预留（在轨）', rs.orbital);
  if (rs.ground + rs.orbital > s.chips.inventoryW * (1 + REL_TOL) + 1e-6) throw new InvariantError(`芯片预留 ${rs.ground + rs.orbital} 超过库存 ${s.chips.inventoryW}`);
  nonNeg('等装星的芯片', s.orbital.stagedChipW);
  for (const m of s.orbital.manifest) nonNeg('待发射卫星数', m.count);
  const sh = s.launch.starship;
  if (!(sh.pads >= 1)) throw new InvariantError(`发射台数 = ${sh.pads}`);
  nonNeg('飞船复飞纪录', sh.maxShipReflights); nonNeg('在轨加注次数', sh.refuelsDone);
  const sl = s.companies.starlink;
  nonNeg('Starlink 用户', sl.subscribers); nonNeg('Starlink 卫星', sl.satellites); nonNeg('Starlink V3', sl.v3Satellites);
  if (!(sl.arpuUsdPerMonth > 0) || !Number.isFinite(sl.arpuUsdPerMonth)) throw new InvariantError(`Starlink 每户月均收入 = ${sl.arpuUsdPerMonth}`);

  // 6. 算力三分
  const cm = s.compute.metrics;
  nonNeg('算力合计', cm.totalW); nonNeg('合同出租', cm.leasedW); nonNeg('现货出租', cm.spotW); nonNeg('服务算力', cm.serveW); nonNeg('训练算力', cm.trainW);
  if (!near(cm.leasedW + cm.spotW + cm.serveW + cm.trainW, cm.totalW)) {
    throw new InvariantError(`算力分配不守恒：出租 ${cm.leasedW} + 现货 ${cm.spotW} + 服务 ${cm.serveW} + 训练 ${cm.trainW} ≠ 合计 ${cm.totalW}`);
  }

  // 7. 世界层与玩家 Grok 的状态量有限
  const w = s.world.state;
  finite('世界层 lnC', w.lnC); finite('世界层 lnP', w.lnP); finite('世界层 eff', w.eff); finite('世界层 lnQ', w.lnQ);
  finite('世界层 lnLh', w.lnLh); finite('世界层 lnY', w.lnY);
  const gk = s.grok;
  finite('Grok G', gk.G); finite('Grok 已发布 G', gk.Grel); finite('Grok lnSp', gk.lnSp); finite('Grok lnQp', gk.lnQp);
  nonNeg('Grok 训练算力（平滑）', gk.trainFlopsSmooth);

  // 4. 市场
  const sv = s.compute.serve;
  if (sv.revenuePerYear > sv.marketCapPerYear * (1 + REL_TOL) + 1e-6) throw new InvariantError(`服务收入 ${sv.revenuePerYear} 超过市场上限 ${sv.marketCapPerYear}`);
  let marketServeFlops = 0;
  for (const m of s.markets.cats) {
    nonNeg(`市场 ${m.key} 上限`, m.capPerYear); nonNeg(`市场 ${m.key} 收入`, m.revenuePerYear);
    nonNeg(`市场 ${m.key} 需求`, m.demandPerYear); nonNeg(`市场 ${m.key} 服务算力`, m.serveFlops);
    if (!(m.playerShare >= 0 && m.playerShare <= 1)) throw new InvariantError(`市场 ${m.key} 可卖份额 = ${m.playerShare}`);
    if (m.revenuePerYear > m.capPerYear * (1 + REL_TOL) + 1e-6) throw new InvariantError(`市场 ${m.key} 收入 ${m.revenuePerYear} 超过上限 ${m.capPerYear}`);
    if (m.revenuePerYear > m.demandPerYear * (1 + REL_TOL) + 1e-6) throw new InvariantError(`市场 ${m.key} 收入 ${m.revenuePerYear} 超过需求 ${m.demandPerYear}`);
    marketServeFlops += m.serveFlops;
  }
  if (marketServeFlops > s.compute.metrics.serveFlops * (1 + REL_TOL) + 1e-6) {
    throw new InvariantError(`六个市场的服务算力合计 ${marketServeFlops} 超过服务算力 ${s.compute.metrics.serveFlops}`);
  }

  // 8. 监督、科技、信号
  const ov = s.oversight;
  if (!(ov.risk >= 0 && ov.risk <= 1)) throw new InvariantError(`对齐风险 = ${ov.risk}`);
  nonNeg('监督容量', ov.capacitySlots); nonNeg('监督占用', ov.usedSlots); nonNeg('无人看管的占用', ov.unsupervisedSlots);
  if (!(ov.researchThrottle >= 0 && ov.researchThrottle <= 1)) throw new InvariantError(`自动研究限速 = ${ov.researchThrottle}`);
  const tc = s.tech;
  nonNeg('研发人力', tc.laborPersonYearsPerYear); nonNeg('研究速度', tc.speedPerYear);
  for (const id in tc.progress) nonNeg(`研究节点 ${id} 的进度`, tc.progress[id]);
  const sg = s.signals;
  if (sg.readings.length > SIGNAL_LOG_CAP) throw new InvariantError(`信号读数 ${sg.readings.length} 组，超过上限 ${SIGNAL_LOG_CAP}`);
  if (sg.questions.length > FORECAST_QUESTION_CAP) throw new InvariantError(`预测题 ${sg.questions.length} 道，超过上限 ${FORECAST_QUESTION_CAP}`);
  for (const q of sg.questions) if (q.p !== null && !(q.p >= 0 && q.p <= 1)) throw new InvariantError(`预测题 ${q.id} 的概率 = ${q.p}`);

  // 5. 日历与范围
  if (!Number.isInteger(s.day) || s.day < 0) throw new InvariantError(`day = ${s.day}`);
  if (s.world.steps !== Math.floor(s.day / DAYS_PER_WEEK)) throw new InvariantError(`世界层周数 ${s.world.steps} ≠ floor(${s.day} / 7)`);
  const c = s.projects.credibility;
  if (!(c >= CREDIBILITY_MIN && c <= CREDIBILITY_MAX)) throw new InvariantError(`信誉 = ${c}`);
  if (!(s.phase.current >= 1 && s.phase.current <= 6)) throw new InvariantError(`阶段 = ${s.phase.current}`);

  // 9. M4 新切片（钩子在所属文件里）
  const op = checkOptimusInvariants(s);
  if (op !== null) throw new InvariantError(`Optimus：${op}`);
  const ln = checkLunarInvariants(s);
  if (ln !== null) throw new InvariantError(`月面：${ln}`);

  // M4-B：芯片分级。标准级 + 空间级 = 库存（chips.takeGrade / addToInventory 以库存为准重算另一级，容差只防累加误差）；
  // 空间级不超过库存；每个模块的良率、爬坡进度在 0–1，模块数有上限。
  const gr = s.chips.grade;
  nonNeg('标准级芯片库存', gr.standard); nonNeg('空间级芯片库存', gr.space);
  if (!near(gr.standard + gr.space, s.chips.inventoryW)) throw new InvariantError(`芯片分级 ${gr.standard} + ${gr.space} ≠ 库存 ${s.chips.inventoryW}`);
  if (s.chips.modules.length > TERAFAB_MAX_MODULES + 1) throw new InvariantError(`Terafab 模块 ${s.chips.modules.length} 个，超过上限`);
  for (const m of s.chips.modules) {
    if (!(m.yieldFactor >= 0 && m.yieldFactor <= 1 + REL_TOL)) throw new InvariantError(`Terafab 模块 ${m.id} 的良率 = ${m.yieldFactor}`);
    if (!(m.rampProgress >= -REL_TOL && m.rampProgress <= 1 + REL_TOL)) throw new InvariantError(`Terafab 模块 ${m.id} 的爬坡进度 = ${m.rampProgress}`);
    nonNeg(`Terafab 模块 ${m.id} 的产能`, m.capacityWPerYear);
  }

  // 10. （M4-A）在轨：壳层颗数与硬上限（I-8）、批次上限、剂量与空间级份额、扣下的卫星、出力系数、级联状态
  const ob = s.orbital;
  let shellSats = 0;
  for (const id of SHELL_IDS) {
    const sh = ob.shells[id];
    nonNeg(`壳层 ${id} 颗数`, sh.sats);
    shellSats += sh.sats;
    const hardCap = shellCapacity(s, id) * KESSLER_HARD_CAP_SLACK;
    if (sh.sats > hardCap * (1 + REL_TOL) + 1e-6) throw new InvariantError(`壳层 ${id} 在轨 ${sh.sats} 颗，超过硬上限 ${hardCap}`);
    if (!(sh.debrisIndex >= 0 && sh.debrisIndex <= KESSLER_DEBRIS_MAX)) throw new InvariantError(`壳层 ${id} 碎片指数 = ${sh.debrisIndex}`);
  }
  if (!near(shellSats, om.satellites)) throw new InvariantError(`各壳层颗数之和 ${shellSats} ≠ 在轨颗数 ${om.satellites}`);
  if (ob.cohorts.length > MAX_COHORTS) throw new InvariantError(`在轨批次 ${ob.cohorts.length} 个，超过上限 ${MAX_COHORTS}`);
  for (const k of ob.cohorts) {
    finite(`批次 ${k.id} 累计超额剂量`, k.cumDoseRad);
    nonNeg(`批次 ${k.id} 年剂量`, k.spec.radiationRadPerYear);
    if (!(k.spec.spaceGradeShare >= 0 && k.spec.spaceGradeShare <= 1)) throw new InvariantError(`批次 ${k.id} 空间级份额 = ${k.spec.spaceGradeShare}`);
    if (k.shell !== k.spec.shell) throw new InvariantError(`批次 ${k.id} 的壳层 ${k.shell} 与规格的壳层 ${k.spec.shell} 不一致`);
  }
  for (const m of ob.held) nonNeg('扣下的卫星数', m.count);
  nonNeg('备料里的空间级芯片', ob.stagedSpaceChipW);
  if (ob.stagedSpaceChipW > ob.stagedChipW * (1 + REL_TOL) + 1e-6) throw new InvariantError(`备料里的空间级芯片 ${ob.stagedSpaceChipW} 多于备料 ${ob.stagedChipW}`);
  nonNeg('月球来源的移除质量', ob.cumRemovedMoonKg);
  if (!(om.availability > 0 && om.availability <= 1)) throw new InvariantError(`在轨出力系数 = ${om.availability}`);
  const kz = ob.kessler;
  nonNeg('级联损失率', kz.lossRatePerYear);
  if (kz.cascadeActive !== (kz.shell !== null)) throw new InvariantError(`级联状态不一致：进行中 = ${kz.cascadeActive}，壳层 = ${kz.shell}`);

  // M4-C：体力两类（第 4 条扩到体力市场）与“岗位交给 Grok”
  checkPhysMarketsM4C(s);
  const jg = s.oversight.jobsToGrok;
  if (!(jg.share >= 0 && jg.share <= 1)) throw new InvariantError(`岗位交给 Grok 的份额 = ${jg.share}`);
  if (!Number.isInteger(jg.appliedDay) || jg.appliedDay < -1) throw new InvariantError(`岗位交给 Grok 的生效日 = ${jg.appliedDay}`);
}

// ---- M4-C ----
const M4C_FLOWS = makeCompanyFlows();

/**
 * 体力两类：收入 ≤ 销售能力（上限与需求已在第 4 条查过）。阶段一体力市场没有收入、markets.phys 停在全零（Robotaxi 由 companies 记）；
 * 阶段二起 Robotaxi 只由体力市场记账（companies 那边为 0），phys 写过以后与 cats 逐位相同（cats 为准，phys 是镜像；
 * 跨进阶段二的那一天 stepMarkets 还按阶段一跑，镜像第二天才有值，所以按“写过没有”判断）。两条合起来保证 'robotaxi' 不会两边都记。
 */
function checkPhysMarketsM4C(s: GameState): void {
  const p2 = s.phase.current >= 2;
  for (const m of s.markets.cats) {
    if (m.key !== 'physStructured' && m.key !== 'physUnstructured') continue;
    const ph = s.markets.phys[m.key];
    nonNeg(`体力市场 ${m.key} 销售能力`, ph.salesUsdPerYear);
    if (!p2 && (m.revenuePerYear !== 0 || ph.capUsdPerYear !== 0 || ph.salesUsdPerYear !== 0 || ph.revenueUsdPerYear !== 0)) {
      throw new InvariantError(`阶段一体力市场 ${m.key} 应没有收入、镜像停在全零：收入 ${m.revenuePerYear}，镜像上限 ${ph.capUsdPerYear}`);
    }
    const written = ph.capUsdPerYear !== 0 || ph.salesUsdPerYear !== 0 || ph.revenueUsdPerYear !== 0;
    if (written && (ph.capUsdPerYear !== m.capPerYear || ph.revenueUsdPerYear !== m.revenuePerYear)) {
      throw new InvariantError(`体力市场 ${m.key} 的镜像与 cats 不一致：上限 ${ph.capUsdPerYear} / ${m.capPerYear}，收入 ${ph.revenueUsdPerYear} / ${m.revenuePerYear}`);
    }
    if (m.revenuePerYear > ph.salesUsdPerYear * (1 + REL_TOL) + 1e-6) throw new InvariantError(`体力市场 ${m.key} 收入 ${m.revenuePerYear} 超过销售能力 ${ph.salesUsdPerYear}`);
  }
  if (p2 && companyFlowsPerYear(s, M4C_FLOWS).teslaRobotaxi !== 0) throw new InvariantError('阶段二起 Robotaxi 应只经结构化体力市场记账');
}

function maxSiteEff(s: GameState): number {
  let m = 0;
  for (const x of s.ground.sites) if (x.flopsPerJ > m) m = x.flopsPerJ;
  return m;
}

/**
 * 存档安全检查（测试用，较慢）：只允许 null、有限数、字符串、布尔、数组、普通对象；不允许 undefined 值、NaN、±Infinity、
 * 类实例。返回第一个问题的路径，没有问题返回 null。
 */
export function findJsonHazard(x: unknown, path = 'state'): string | null {
  if (x === null) return null;
  switch (typeof x) {
    case 'number': return Number.isFinite(x) ? null : `${path} = ${x}`;
    case 'string': case 'boolean': return null;
    case 'object': {
      if (Array.isArray(x)) {
        for (let i = 0; i < x.length; i++) { const r = findJsonHazard(x[i], `${path}[${i}]`); if (r) return r; }
        return null;
      }
      const proto = Object.getPrototypeOf(x);
      if (proto !== Object.prototype && proto !== null) return `${path} 不是普通对象`;
      for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
        if (v === undefined) return `${path}.${k} = undefined`;
        const r = findJsonHazard(v, `${path}.${k}`); if (r) return r;
      }
      return null;
    }
    default: return `${path} 的类型是 ${typeof x}`;
  }
}
