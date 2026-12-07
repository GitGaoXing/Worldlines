// invariants.ts — 不变量检查（PLAN「校准、平衡与测试」）。tick 在 ctx.checkInvariants 为真时每天调用；测试默认打开。
//
//   1. 算力 ≤ min(发电, 散热, 芯片) × 每瓦算力：在轨每个批次、地面每个机房都检查。
//   2. 资金和质量不为负、都是有限数。
//   3. 质量守恒：造好的 = 待发射 + 入轨 + 发射损失；入轨 = 在轨 + 退化移除。M4-K 起按来源拆成两条链（I-3，设计第 12 节）：
//      地球链 入轨 = 在轨的地球部分（地球整星 + 月面装配卫星里的套件）+ 物料仓里的套件 + 地球侧移除；
//      月球链 lunar.cum.launchedKg = 在轨的月面部分 + 物料仓里的月面物料 + 月球侧移除 + 物料仓丢弃。
//      M4-L：SPS 套件和计算套件走同一条清单、同一个物料仓（造好的、待发射、物料仓里的套件都已含 SPS 套件）；在轨一项再加 SPS 的地球部分
//      （发射机电子件）与月面部分（太阳阵、散热板、结构），两侧的移除也含 SPS 的老化。
//   4. 市场收入不超过市场上限：六个市场逐个检查（收入 ≤ 需求 ≤ 上限），compute.serve 镜像的收入 ≤ 需求合计；
//      六个市场分到的服务算力合计不超过服务算力。
//   5. 日历：世界层周数 = floor(day / 7)；信誉在 0–100；阶段在 1–6。
//   6. 账目自洽：投资额度、市值不为负；增发压力系数和累计稀释在范围内；关联交易已罚的超额不多于实际超额；
//      芯片预留不超过库存；机房芯片不超过设计功率；算力的出租 + 现货 + 服务 + 训练 = 总有效功率。
//   7. 世界层和玩家 Grok 的状态量都是有限数（数值发散在这里就拦下，不让它流进存档和界面）。
//   8. （M3）对齐风险在 0–1、监督容量与占用不为负；科技进度与研究速度不为负；信号读数与预测题不超过上限、预测题的概率在 0–1。
//   9. （M4）切片的钩子：optimus.checkOptimusInvariants、lunar.checkLunarInvariants（返回问题说明或 null）。钩子放在所属文件里，
//      条件由各切片自己填（已填），这个文件只调用。
//  10. （M4-A）在轨：各壳层颗数之和 = 在轨颗数、每个壳层不超过容量 × 硬上限余量（I-8）、碎片指数有界、批次数 ≤ MAX_COHORTS、
//      累计剂量有限、空间级份额在 0–1、扣下的卫星与空间级备料不为负、出力系数在 (0, 1]、级联状态自洽。第 1 条的“metrics 与批次一致”
//      乘出力系数。
//      （M4-C，文件末尾）体力两类的收入 ≤ 销售能力、markets.phys 是 cats 的镜像、Robotaxi 不重复记账；岗位交给 Grok 的份额在 0–1。
//      （M4-F，文件末尾）第 1 条扩到回传带宽：可卖的在轨算力 ≤ 在轨算力、≤ 回传带宽 ÷ 每 FLOP 比特数；卖出的在轨算力 ≤ 可卖；
//      backhaulLimited 与数值自洽；阶段一这几项都是 0、不封顶。
//  11. （M4-K）物料仓与计算套件的账（物料、丢弃量非负；在仓的都是套件；等发射的地球部分 = 质量；物料仓够在途与在仓的套件装配——
//      造套件时预订，所以套件到轨当天装完、不积压；在轨批次都不是套件，地球整星的地球部分 = 整星质量，月面装配卫星的地球部分在
//      0 和整星质量之间）；I-5 跨切片 optimus.stock.lunar = lunar.optimusOnMoon（tick 结束时；阶段三之前两边都是 0）；
//      I-6 单日增长上限（参照在 orbital.growth，阶段 ≥ 2）：在轨发电 x_t ≤ x_{t−1} + 当天入轨的发电（发电只经入轨增加，没有余量）；
//      月壤三条产线按类 x_t ≤ (x_{t−1} + 当天完工的同类产线) × 2^(1/自复制翻倍天数)（R-25：完工当天自复制就在跑）；
//      Optimus 年产 x_t ≤ max(x_{t−1} × (1 + MAX_DAILY_GROWTH), 各产线爬坡值之和)，爬坡值之和 ≤ 铭牌产能。
//      M4-L：在轨发电含 SPS 的太阳阵发电，当天装配上的 SPS 进白名单（sps.addSpsBatch 记 growth.pendingAddedW）。
//  12. （M4-L）SPS（钩子 sps.checkSpsInvariants）：发电非负且等于在轨批次合计；波束 ≤ 发电 × 空间段效率；整流天线直流 ≤ min(波束 ×
//      地面段效率, 整流天线容量)；送到地面 ≤ 直流 × 并网效率且 = 自用 + 售出；售出 ≤ 需求上限；收入 = 售出 × 价格；在轨 + 在途 + 在仓
//      ≤ GEO 容量；SPS 不在算力批次里，清单与物料仓里的 SPS 都是套件；阶段三之前停在初值。
//  13. （M5 地基，设计第 18 节；钩子在所属文件里，各包补条件）I-9 舰队的质量与缺陷只经 replication.ts 的改写接口变（stamp 对账）；
//      I-10 每轮已知修正各项 ≥ 1、积一致、至少一天，观测的天数 ≥ 1；I-15 观测条数 = 两支舰队完成轮数之和（不超过上限时）
//      （replication.checkReplicationInvariants）。I-11 截获 ≤ 太阳光度、覆盖率在 0–1、计算 ≤ 截获 / 利用；I-12 水星质量账与上限
//      （swarm.checkSwarmInvariants、brain.checkBrainInvariants）。I-13 52 周窗口：格数、每格与均值在 0–1、周首那天（窗口刚写完一整周）
//      最差一年 ≥ 窗口均值（本文件）。I-14 揭晓就有结局、旁观 ⇔ 失控、承包商 ⇔ 配角（meta.checkRunInvariants）。
//      各新切片的列表都有上限（DEEPSPACE_SHIPMENTS_MAX、BRAIN_LAYERS_MAX、PRESET_STEPS_MAX、SIDEKICK_WARNED_MAX、REPL_OBS_CAP）。
// 违反时抛 InvariantError（消息说明哪一条、数值多少）。

import {
  CREDIBILITY_MAX, CREDIBILITY_MIN, DAYS_PER_WEEK, EQUITY_OVERHANG_FLOOR, FORECAST_QUESTION_CAP, RELATED_PARTY_LIMIT_USD_PER_YEAR, SIGNAL_LOG_CAP, TERAFAB_MAX_MODULES,
  KESSLER_DEBRIS_MAX, KESSLER_HARD_CAP_SLACK, MAX_COHORTS,
  LUNAR_PHASE, MAX_DAILY_GROWTH,
  BACKHAUL_BITS_PER_FLOP, SYMBIOSIS_WINDOW_WEEKS,
} from '../data/balance';
import { CAPEX_LINES } from './economy';
import { POOL_IDS, ENTITY_IDS } from './ids';
import { depotKitsKg, kitMaterialNeed, manifestKg, shellCapacity, SHELL_IDS, specEffectiveW } from './orbital';
import { techEffect } from './tech';
import { siteEffectiveW } from './ground';
import { checkOptimusInvariants } from './optimus';
import { checkLunarInvariants, lunarPlantDailyGrowthMax } from './lunar';
import { checkSpsInvariants, spsMassSplitKg, SPS_ETA_GRID } from './sps';
import { companyFlowsPerYear, makeCompanyFlows } from './companies';
import { checkReplicationInvariants } from './replication';
import { checkBeltInvariants } from './belt';
import { checkSwarmInvariants } from './swarm';
import { checkBrainInvariants, deepSpaceComputeW, deepSpaceFlops } from './brain';
import { checkRunInvariants } from './meta';
import { exposureWindowMean } from './oversight';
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

/** （M4-K）have 比 want 少（超出容差）。 */
function short(have: number, want: number): boolean {
  return have < want * (1 - REL_TOL) - 1e-6;
}

/** （M4-K）x 超过上限 cap（超出容差）。 */
function over(x: number, cap: number): boolean {
  return x > cap * (1 + REL_TOL) + 1e-6;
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
  // 地面算力 = Σ 机房有效功率 × 该机房能效（上面是只看最高能效的上界，放得宽；这里是等式，s.day = 0 的初值之后成立）
  if (s.day > 0) {
    let gf = 0;
    for (const x of s.ground.sites) gf += siteEffectiveW(x) * x.flopsPerJ;
    if (!near(gm.flops, gf)) throw new InvariantError(`地面算力读数 ${gm.flops} ≠ Σ 机房有效功率 × 能效 ${gf}`);
  }

  // 1 + 2. 在轨
  // M4-K：在轨质量按来源拆成地球部分（earthSum）与月面部分（moonSum），给第 3 组的两条链用
  let effSum = 0, earthSum = 0, moonSum = 0, powSum = 0, flopSum = 0;
  for (const k of s.orbital.cohorts) {
    const x = k.spec;
    nonNeg(`批次 ${k.id} 数量`, k.count);
    for (const v of [x.massKg, x.panelKg, x.radiatorKg, x.computeKg, x.busKg, x.powerW, x.heatW, x.chipW, x.flopsPerJ]) nonNeg(`批次 ${k.id} 规格`, v);
    const e = specEffectiveW(x);
    if (e > Math.min(x.powerW, x.heatW, x.chipW) * (1 + REL_TOL)) throw new InvariantError(`批次 ${k.id} 有效功率超过 min(发电, 散热, 芯片)`);
    effSum += k.count * e;
    powSum += k.count * x.powerW;
    flopSum += k.count * e * x.flopsPerJ;
    if (x.kit) throw new InvariantError(`批次 ${k.id} 是没装配的计算套件，不该在轨`);
    if (k.source === 'earth') {
      if (x.earthKg !== x.massKg) throw new InvariantError(`地球来源批次 ${k.id} 的地球部分 ${x.earthKg} kg ≠ 整星质量 ${x.massKg} kg`);
      earthSum += k.count * x.massKg;
    } else {
      if (!(x.earthKg > 0 && x.earthKg <= x.massKg)) throw new InvariantError(`月球来源批次 ${k.id} 的地球部分 ${x.earthKg} kg 不在 (0, 整星质量 ${x.massKg} kg] 里`);
      earthSum += k.count * x.earthKg;
      moonSum += k.count * (x.massKg - x.earthKg);
    }
  }
  const om = s.orbital.metrics;
  if (om.effectiveW > Math.min(om.powerW, om.heatW, om.chipW) * (1 + REL_TOL) + 1e-6) throw new InvariantError('在轨有效功率超过 min(发电, 散热, 芯片)');
  // M4-A：metrics.effectiveW 乘了出力系数（太阳风暴安全模式时 < 1，平时恰好是 1）
  if (!near(om.effectiveW, effSum * om.availability) && s.day > 0) throw new InvariantError(`在轨 metrics 与批次不一致：${om.effectiveW} vs ${effSum} × ${om.availability}`);
  // 在轨发电 = 批次合计；在轨算力 = 批次合计 × 出力系数（两项都是 summarizeOrbital 的求和，浮点顺序相同）
  if (s.day > 0) {
    if (!near(om.powerW, powSum)) throw new InvariantError(`在轨发电读数 ${om.powerW} ≠ 批次合计 ${powSum}`);
    if (!near(om.flops, flopSum * om.availability)) throw new InvariantError(`在轨算力读数 ${om.flops} ≠ 批次合计 ${flopSum} × ${om.availability}`);
  }

  // 3. 质量守恒（M4-K：I-3 按来源拆成两条链）
  const L = s.launch.cum;
  nonNeg('入轨质量', L.deliveredKg.orbitalCompute); nonNeg('发射损失', L.lostKg.orbitalCompute);
  const mk = manifestKg(s.orbital);
  nonNeg('待发射质量', mk);
  // 地球链：造好的（整星 + 计算套件）= 待发射 + 入轨 + 发射损失；入轨 = 在轨的地球部分 + 物料仓里的套件 + 地球侧移除
  if (!near(s.orbital.cumBuiltKg, mk + L.deliveredKg.orbitalCompute + L.lostKg.orbitalCompute)) {
    throw new InvariantError(`造星质量 ${s.orbital.cumBuiltKg} ≠ 待发射 ${mk} + 入轨 ${L.deliveredKg.orbitalCompute} + 损失 ${L.lostKg.orbitalCompute}`);
  }
  const kitKg = depotKitsKg(s.orbital);
  // M4-L：在轨 SPS 的地球部分、月面部分（阶段三之前没有 SPS，两项都是 0，加 0 不改变结果）
  const spsKg = spsMassSplitKg(s.orbital);
  if (!near(L.deliveredKg.orbitalCompute, earthSum + spsKg.earthKg + kitKg + s.orbital.cumRemovedKg)) {
    throw new InvariantError(`入轨质量 ${L.deliveredKg.orbitalCompute} ≠ 在轨（地球部分）${earthSum} + SPS（地球部分）${spsKg.earthKg} + 物料仓里的套件 ${kitKg} + 移除 ${s.orbital.cumRemovedKg}`);
  }
  // 月球链：投射上轨道的月面物料 = 在轨的月面部分 + 物料仓里的月面物料 + 月球侧移除 + 物料仓丢弃
  const dp = s.orbital.depot;
  const depotKg = dp.panelKg + dp.radiatorKg + dp.structureKg;
  if (!near(s.lunar.cum.launchedKg, moonSum + spsKg.moonKg + depotKg + s.orbital.cumRemovedMoonKg + dp.scrappedKg)) {
    throw new InvariantError(`月球链不平：投射上轨道 ${s.lunar.cum.launchedKg} kg ≠ 在轨（月面部分）${moonSum} + SPS（月面部分）${spsKg.moonKg} + 物料仓 ${depotKg} + 移除 ${s.orbital.cumRemovedMoonKg} + 丢弃 ${dp.scrappedKg}`);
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
  // 算力合计 ≤ 地面 + 在轨（summarizeCompute 里两者是同一次求和，tick 检查点上是等式）。只查上界：直接推进在轨模块的单元测试里
  // compute 没跟着重算（落后于在轨，偏小），等式在那里不成立；上界抓得住“合计被改大”（J 的 ×2 两例），改小的靠 5 与第 4 条的分配守恒。
  // M5 I5a（W-2）：阶段四起加上深空算力（brain.deepSpaceComputeW，按当代芯片能效折 FLOP/s）
  const deepW = deepSpaceComputeW(s);
  if (cm.totalW > (s.ground.metrics.effectiveW + s.orbital.metrics.effectiveW + deepW) * (1 + REL_TOL) + 1e-6
    || cm.totalFlops > (s.ground.metrics.flops + s.orbital.metrics.flops + deepSpaceFlops(s, deepW)) * (1 + REL_TOL) + 1e-6) {
    throw new InvariantError(`算力合计 ${cm.totalW} W / ${cm.totalFlops} FLOP/s 超过 地面 + 在轨 + 深空`);
  }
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
  // 12. （M4-L）SPS（钩子在 sps.ts）
  const sp = checkSpsInvariants(s);
  if (sp !== null) throw new InvariantError(`SPS：${sp}`);
  // SPS 读数的两个补充（钩子没查）：在轨 SPS 质量读数 = 批次合计；送到地面 + 弃掉的 = 整流天线直流 × 并网效率（弃掉的非负由钩子查）
  const spm = s.orbital.sps.metrics;
  if (!near(spm.massKg, spsKg.earthKg + spsKg.moonKg)) throw new InvariantError(`SPS 质量读数 ${spm.massKg} kg ≠ 批次合计 ${spsKg.earthKg + spsKg.moonKg} kg`);
  if (!near(spm.deliveredW + spm.curtailedW, spm.rectennaDcW * SPS_ETA_GRID)) {
    throw new InvariantError(`SPS 送到地面 ${spm.deliveredW} + 弃掉 ${spm.curtailedW} W ≠ 直流 ${spm.rectennaDcW} W × 并网效率`);
  }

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

  // 11. （M4-K）物料仓与计算套件
  nonNeg('物料仓的太阳翼物料', dp.panelKg); nonNeg('物料仓的散热板物料', dp.radiatorKg); nonNeg('物料仓的结构物料', dp.structureKg);
  nonNeg('物料仓丢弃的物料', dp.scrappedKg);
  let anyKit = dp.kits.length > 0;
  for (const m of dp.kits) {
    nonNeg('物料仓里等装配的套件数', m.count);
    if (!m.spec.kit) throw new InvariantError('物料仓的套件清单里有不是计算套件的规格');
    if (m.spec.earthKg !== m.spec.massKg) throw new InvariantError(`物料仓里套件的地球部分 ${m.spec.earthKg} kg ≠ 套件质量 ${m.spec.massKg} kg`);
  }
  // 等发射的（整星或套件）都是地球造的：地球部分 = 质量
  for (const m of ob.manifest) {
    if (m.spec.earthKg !== m.spec.massKg) throw new InvariantError(`待发射的地球部分 ${m.spec.earthKg} kg ≠ 质量 ${m.spec.massKg} kg`);
    if (m.spec.kit) anyKit = true;
  }
  for (const m of ob.held) {
    if (m.spec.earthKg !== m.spec.massKg) throw new InvariantError(`扣下的地球部分 ${m.spec.earthKg} kg ≠ 质量 ${m.spec.massKg} kg`);
    if (m.spec.kit) anyKit = true;
  }
  // 预订：在途（manifest、held）与在仓的套件要的月面物料都在仓里（造套件时预订，上限不丢预订的部分），所以套件到轨当天就能装上，
  // 物料仓里不会积压套件。没有套件时（阶段一、二）不用算。
  if (anyKit) {
    const need = kitMaterialNeed(ob);
    if (short(dp.panelKg, need.panel) || short(dp.radiatorKg, need.radiator) || short(dp.structureKg, need.structure)) {
      throw new InvariantError(`物料仓不够在途与在仓的套件装配：太阳翼 ${dp.panelKg} / ${need.panel}、散热板 ${dp.radiatorKg} / ${need.radiator}、结构 ${dp.structureKg} / ${need.structure} kg`);
    }
  }

  // I-5 跨切片：月面 Optimus 的镜像（lunar 在 6b 照 optimus.stock.lunar 抄；阶段三之前两边都是 0）
  if (s.optimus.stock.lunar !== s.lunar.optimusOnMoon) {
    throw new InvariantError(`I-5：optimus.stock.lunar = ${s.optimus.stock.lunar} ≠ lunar.optimusOnMoon = ${s.lunar.optimusOnMoon}`);
  }

  // I-6 单日增长上限（参照在 orbital.growth，阶段 ≥ 2 每天在 stepOrbital 末尾记）。只比相邻两天的两次记录
  // （阶段二的第一天、读档后的第一天没有“昨天”，不比）。三项都核“昨天 + 当天的一次性来源”，不再留 5% 的泛余量。
  // 活性（记录没停）不在这里查：读档后、测试里手摆状态时本来就没有“昨天”，这里不能把缺记录当错；改由 tests/m4-invariants.test.ts 的“活性”一例
  // 断言整局跑下来每天都有相邻两天的记录。
  const g = ob.growth, ya = g.prev, td = g.cur;
  if (ya.day >= 0 && td.day === ya.day + 1) {
    const up = 1 + MAX_DAILY_GROWTH;
    // 在轨发电：只经 addCohort / addSpsBatch 入轨增加（合并按颗数加权守恒，退化只减），所以 x_t ≤ x_{t−1} + 当天入轨的发电
    if (over(td.powerW, ya.powerW + g.addedW)) {
      throw new InvariantError(`I-6：在轨发电一天从 ${ya.powerW} W 涨到 ${td.powerW} W（当天入轨 ${g.addedW} W），超过 昨天 + 入轨`);
    }
    // 月壤三条产线：按类核 x_t ≤ (x_{t−1} + 当天完工的同类产线) × 2^(1/翻倍天数)。lunar.ts 先兑现完工、再让三条线按同一倍数自复制，
    // 刚投产的产能当天就跟着长，所以倍数乘在“昨天 + 当天完工”上（R-25）。倍数用自复制的物理上限（月面当天检查用同一个数），不是 5%。
    // 完工量按类从 projects.completedToday 自己数（一类的完工不放宽另外两类），并与月面记下的合计 lunar.today.plantsAddedKgPerYear 对账。
    plantAddsToday(s);
    const a = PLANT_ADD, addSum = a.panel + a.radiator + a.structure;
    if (!near(addSum, s.lunar.today.plantsAddedKgPerYear)) {
      throw new InvariantError(`I-6：当天完工的月壤产线按项目数是 ${addSum} kg/年，月面记下的是 ${s.lunar.today.plantsAddedKgPerYear} kg/年`);
    }
    const upP = lunarPlantDailyGrowthMax(s);   // M4 修复 G8：月面倍增迭代让倍增变快，上限跟着当天的倍增天数
    if (over(td.panelKgPerYear, (ya.panelKgPerYear + a.panel) * upP) || over(td.radiatorKgPerYear, (ya.radiatorKgPerYear + a.radiator) * upP)
      || over(td.structureKgPerYear, (ya.structureKgPerYear + a.structure) * upP)) {
      throw new InvariantError(`I-6：月壤产线一天从 ${ya.panelKgPerYear} / ${ya.radiatorKgPerYear} / ${ya.structureKgPerYear} 涨到 `
        + `${td.panelKgPerYear} / ${td.radiatorKgPerYear} / ${td.structureKgPerYear} kg/年（当天完工 ${a.panel} / ${a.radiator} / ${a.structure} kg/年），`
        + `超过 (昨天 + 完工) × ${upP}`);
    }
    // Optimus 年产：产线投产、召回结束、科技提高单线上限都是一次性跃升；实际年产不超过各线爬坡值之和（付不起钱、缺芯片只会更少），
    // 爬坡值之和不超过铭牌产能（Σ 产线满产产能 × optimusLineCap）
    let plate = 0, ramp = 0;
    for (const l of s.optimus.lines) { plate += l.capacityPerYear; ramp += l.perYear; }
    plate *= techEffect(s, 'optimusLineCap');
    if (over(ramp, plate)) throw new InvariantError(`I-6：Optimus 各线爬坡值之和 ${ramp} 超过铭牌产能 ${plate}`);
    if (over(td.optimusPerYear, Math.max(ya.optimusPerYear * up, ramp))) {
      throw new InvariantError(`I-6：Optimus 年产一天从 ${ya.optimusPerYear} 涨到 ${td.optimusPerYear} 台/年，超过 ×${up} 与各线爬坡值之和 ${ramp}（铭牌产能 ${plate}）`);
    }
  }

  // M4-C：体力两类（第 4 条扩到体力市场）与“岗位交给 Grok”
  checkPhysMarketsM4C(s);
  const jg = s.oversight.jobsToGrok;
  if (!(jg.share >= 0 && jg.share <= 1)) throw new InvariantError(`岗位交给 Grok 的份额 = ${jg.share}`);
  if (!Number.isInteger(jg.appliedDay) || jg.appliedDay < -1) throw new InvariantError(`岗位交给 Grok 的生效日 = ${jg.appliedDay}`);

  // M4-F：回传带宽（第 1 条的扩展）
  checkBackhaulM4F(s);

  // 13. M5 地基：新切片的钩子与 I-13
  const re = checkReplicationInvariants(s);
  if (re !== null) throw new InvariantError(`复制引擎：${re}`);
  const bl = checkBeltInvariants(s);
  if (bl !== null) throw new InvariantError(`小行星带：${bl}`);
  const sw = checkSwarmInvariants(s);
  if (sw !== null) throw new InvariantError(`水星与戴森群：${sw}`);
  const br = checkBrainInvariants(s);
  if (br !== null) throw new InvariantError(`套娃脑：${br}`);
  const rn = checkRunInvariants(s);
  if (rn !== null) throw new InvariantError(`这一局：${rn}`);
  checkExposureWindowM5(s);
}

/** I-13（M5 地基）：52 周窗口。每格是一周的看不住占比均值（周内按天累加 share / 7，允许累加误差）。 */
function checkExposureWindowM5(s: GameState): void {
  const o = s.oversight, w = o.exposureWeeks, top = 1 + 1e-12;
  if (w.length !== SYMBIOSIS_WINDOW_WEEKS) throw new InvariantError(`I-13：看不住占比的窗口 ${w.length} 格，应为 ${SYMBIOSIS_WINDOW_WEEKS}`);
  for (let i = 0; i < w.length; i++) if (!(w[i] >= 0 && w[i] <= top)) throw new InvariantError(`I-13：窗口第 ${i} 格 = ${w[i]}`);
  if (!(o.exposureShare >= 0 && o.exposureShare <= 1)) throw new InvariantError(`I-13：当天的看不住占比 = ${o.exposureShare}`);
  if (!(o.worstYearShare >= 0 && o.worstYearShare <= 1)) throw new InvariantError(`I-13：最差一年的看不住占比 = ${o.worstYearShare}`);
  // 周首（上一天是世界层周步那天）：窗口刚写完一整周，最差一年不小于现在的窗口均值（recordExposureWeek 在周末重新求和、取最大）
  if (s.day > 0 && s.day % DAYS_PER_WEEK === 0) {
    const m = exposureWindowMean(s);
    if (m > o.worstYearShare + 1e-12) throw new InvariantError(`I-13：窗口均值 ${m} 大于最差一年 ${o.worstYearShare}`);
  }
  for (const k of Object.keys(o.stallUntilDay)) {
    const v = o.stallUntilDay[k as keyof typeof o.stallUntilDay];
    if (!(typeof v === 'number' && Number.isInteger(v))) throw new InvariantError(`事故停工 ${k} 到第 ${v} 天`);
  }
}

// ---- I-6：当天完工的月壤产线（按类） ----
/** 当天完工的三类月壤产线，kg/年（plantAddsToday 写；模块级对象，不分配内存）。 */
const PLANT_ADD = { panel: 0, radiator: 0, structure: 0 };

/** 按类数当天完工的月壤产线项目（projects.completedToday；同 lunar.applyCompletions，阶段三起才兑现），写进 PLANT_ADD。 */
function plantAddsToday(s: GameState): void {
  const a = PLANT_ADD;
  a.panel = 0; a.radiator = 0; a.structure = 0;
  if (s.phase.current < LUNAR_PHASE) return;
  const ids = s.projects.completedToday, list = s.projects.list;
  for (let k = 0; k < ids.length; k++) {
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      if (p.id !== ids[k]) continue;
      if (p.template === 'regolithSolarPlant') a.panel += p.size;
      else if (p.template === 'regolithRadiatorPlant') a.radiator += p.size;
      else if (p.template === 'regolithStructurePlant') a.structure += p.size;
      break;
    }
  }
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

// ---- M4-F ----
/**
 * 回传带宽（I-1 扩展，设计第 12 节）：可卖的在轨算力 ≤ 在轨算力、≤ 回传带宽 ÷ BACKHAUL_BITS_PER_FLOP；卖出的在轨算力 ≤ 可卖的
 * （地面不受限，所以卖出合计 ≤ 可卖的在轨 + 地面）。backhaulLimited 与数值自洽：封顶时在轨算力确实没法全卖、卖出功率（租约 + 现货 +
 * 服务）= 可卖功率；没封顶时卖出功率 ≤ 可卖功率。阶段一不维护：回传带宽、可卖、卖出都是 0，不封顶。跨进阶段二的那一天
 * （s.day = enteredDay[2]，这一天的步进还按阶段一跑）只查前三条。compute 与在轨的读数要是同一次步进里算的（tick 的检查点就是）。
 */
function checkBackhaulM4F(s: GameState): void {
  const om = s.orbital.metrics, c = s.compute, cm = c.metrics, gm = s.ground.metrics;
  nonNeg('回传带宽', om.backhaulBps); nonNeg('可卖的在轨算力', om.sellableFlops); nonNeg('卖出的在轨算力', c.soldFlops);
  if (om.sellableFlops > om.flops * (1 + REL_TOL) + 1e-6) throw new InvariantError(`可卖的在轨算力 ${om.sellableFlops} 超过在轨算力 ${om.flops}`);
  const byLink = om.backhaulBps / BACKHAUL_BITS_PER_FLOP;
  if (om.sellableFlops > byLink * (1 + REL_TOL) + 1e-6) throw new InvariantError(`可卖的在轨算力 ${om.sellableFlops} 超过回传带宽允许的 ${byLink}`);
  if (c.soldFlops > om.sellableFlops * (1 + REL_TOL) + 1e-6) throw new InvariantError(`卖出的在轨算力 ${c.soldFlops} 超过可卖的 ${om.sellableFlops}`);
  if (s.phase.current < 2) {
    if (om.backhaulBps !== 0 || om.sellableFlops !== 0 || c.soldFlops !== 0 || c.backhaulLimited) {
      throw new InvariantError(`阶段一回传带宽不起作用：带宽 ${om.backhaulBps}、可卖 ${om.sellableFlops}、卖出 ${c.soldFlops}、封顶 ${c.backhaulLimited}`);
    }
    return;
  }
  if (s.phase.enteredDay[2] === s.day) return;
  const soldW = cm.leasedW + cm.spotW + cm.serveW;
  const capped = om.sellableFlops < om.flops;
  const sellW = gm.effectiveW + (capped ? om.effectiveW * (om.sellableFlops / om.flops) : om.effectiveW) + deepSpaceComputeW(s);
  if (c.backhaulLimited) {
    if (!capped || !near(soldW, sellW)) throw new InvariantError(`回传封顶标志与数值不符：卖出 ${soldW} W，可卖 ${sellW} W，在轨算力全可卖 = ${!capped}`);
  } else if (soldW > sellW * (1 + REL_TOL) + 1e-6) {
    throw new InvariantError(`卖出功率 ${soldW} 超过回传带宽允许的 ${sellW}，却没有标记封顶`);
  }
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
