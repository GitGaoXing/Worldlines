// M4 实现包 G：科技树二期与阶段流速（设计 7.2、8.2–8.4；拍板 R-2、R-8、R-12）。
// 新效果键 / 标志都有读点（C 包还没合入的列在“C 包读”名单里，并断言了节点数值）；阶段四以后仍锁、阶段三解锁；节点效果数值与读点处的结果；
// unlocksProject 拦截与放行；预研不提前生效、进阶段时一次生效；可重复节点每级工作量与等级上限；界面与离线的阶段流速、离线跨阶段停；
// 现有调用方语义不变（默认策略不预研）；研究页签的新读数；存档往返与 4 → 5 迁移。

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALIGN_TECH_K_MUL, BASE_DAYS_PER_MINUTE, DAYS_PER_YEAR, FLEET_PHYS_SHARE_GAIN, GROK_RESEARCH_USD_PER_YEAR_START, LUNAR_CARGO_FLIGHTS_PER_DELIVERY,
  LUNAR_OPS_GAIN, LUNAR_RELAY_GAIN, OFFLINE_MAX_DAYS, OFFLINE_SPEED_MULTIPLIER, PAD_ANNUAL_CAP_MULTIDAILY, PAD_TURNAROUND_DAYS_MULTIDAILY,
  PAD_TURNAROUND_DAYS_REUSE, PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS, PHASE_SPEED_FACTOR, PROJECT_TEMPLATES,
  SHELL_DEFS, STARSHIP_MAX_FLIGHTS, TECH_REPEAT_FLIGHT_COST_MUL, TECH_REPEAT_WORK_GROWTH, TECH_SET, TECH_SET_M4, TECH_WORK_PY,
  type ProjectTemplateId,
} from '../src/data/balance';
import { START } from '../src/data/start2027';
import {
  TECH_BONUS_KEYS, TECH_EFFECT_KEYS, TECH_FLAGS, TECH_NODES,
  type TechBonusKey, type TechEffect, type TechEffectKey, type TechFlag, type TechNodeDef,
} from '../src/data/tech';
import { applyAction, type Action } from '../src/sim/actions';
import { padCapAt, padFaaCap, padTurnaroundDays, starshipFlightsPerYearCap } from '../src/sim/launch';
import { LUNAR_TELEOP_AUTONOMY, lunarAutonomy } from '../src/sim/lunar';
import { addCohort, currentSatTech, satSpec, shellCapacity, specEffectiveW, summarizeOrbital } from '../src/sim/orbital';
import { daysPerMinute } from '../src/sim/pacing';
import { answerDefaultsPolicy, defaultPolicy } from '../src/sim/policy';
import { selectResearchTab, type TechNodeView } from '../src/sim/selectors';
import { cloneState, createInitialState, type GameState } from '../src/sim/state';
import {
  activatePreResearch, recomputeTechEffects, researchLaborFromSpend, stepTech, techBonus, techEffect, techLevel, techNode, techNodeWork,
  techPreResearchable, techProjectLock, techResearchable, techResearchSpeed, techUnlocked,
} from '../src/sim/tech';
import { advance, stepDayInPlace } from '../src/sim/tick';
import { deserializeState, serializeState } from '../src/save/codec';
import { advanceOffline, offlineDaysFor, offlineDaysPerMinute } from '../src/save/offline';
import { createGameStore } from '../src/ui/game/store';

const MS_PER_MINUTE = 60_000;
const ITER = 'launchCostIteration';
const json = (x: unknown): string => JSON.stringify(x);

function node(id: string): TechNodeDef {
  const n = techNode(id);
  if (!n) throw new Error(`没有节点 ${id}`);
  return n;
}

/** 参考世界线开局，答掉开局决策。 */
function started(seed = 5): GameState {
  const s = createInitialState(seed, { worldLine: 'reference' });
  const d = s.events.pending!;
  applyAction(s, { type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId });
  return s;
}

/** 直接记成已完成（不走研究），重算缓存。 */
function markDone(s: GameState, ...ids: string[]): void {
  for (const id of ids) if (!s.tech.done.includes(id)) s.tech.done.push(id);
  recomputeTechEffects(s);
}

/** “一天做完队列里的全部”用的研究线的钱和实验算力倍数。 */
const FORCE_USD = 1e30, FORCE_FLOPS_MUL = 1e30;

/**
 * 先验 v1.3 起科技树的研究投入是 CES（公开参数 σ_R = 0.8 < 1）：只加钱（研发人力）时研究速度封顶在实验算力决定的值上，
 * 所以“一天做完”的档把实验算力（平滑训练算力）也临时放大 FORCE_FLOPS_MUL 倍，只在 fn 里生效，之后还原。
 */
function withForcedCompute<T>(s: GameState, fn: () => T): T {
  const f = s.grok.trainFlopsSmooth;
  s.grok.trainFlopsSmooth = f * FORCE_FLOPS_MUL;
  try { return fn(); } finally { s.grok.trainFlopsSmooth = f; }
}

/** 研究线的钱给到 usdPerYear（默认大到一天做完队列里的全部，同时放大实验算力，见上），只调一次 stepTech（不走整条 tick）。 */
function techDay(s: GameState, usdPerYear = FORCE_USD): void {
  s.grok.researchFundedPerYear = usdPerYear;
  if (usdPerYear === FORCE_USD) withForcedCompute(s, () => stepTech(s));
  else stepTech(s);
}

/** 阶段一门槛全部摆满：复飞、加注次数到门槛，在轨算力约为门槛的两倍（直接放一批卫星）。 */
function readyForPhase2(s: GameState): void {
  const st = s.launch.starship;
  st.maxShipReflights = PHASE1_SHIP_REFLIGHTS;
  st.refuelsDone = PHASE1_ORBITAL_REFUELS;
  const x = satSpec(s.orbital.design, currentSatTech(s));
  const count = Math.ceil((2 * PHASE1_ORBITAL_COMPUTE_W) / specEffectiveW(x));
  s.orbital.cumBuiltKg += count * x.massKg;
  s.launch.cum.deliveredKg.orbitalCompute += count * x.massKg;
  addCohort(s, count, { ...x });
  summarizeOrbital(s.orbital);
}

const techLogs = (s: GameState, part: string): string[] =>
  s.events.log.filter((e) => e.kind === 'tech' && e.text.includes(part)).map((e) => e.text);
const startProject = (template: ProjectTemplateId, size = 1): Action => ({ type: 'startProject', template, size, powerSource: null });

// ---- 读点扫描：src 下每个 .ts / .tsx 文件，去掉注释行与行尾注释，找 techEffect / techBonus / techUnlocked 以字面量键调用的位置
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...tsFiles(p));
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}
const SOURCES = tsFiles(SRC).map((f) => ({
  file: relative(SRC, f).split('\\').join('/'),
  lines: readFileSync(f, 'utf8').split('\n').map((l) => (/^\s*\*/.test(l) ? '' : l.replace(/\/\/.*$/, ''))),
}));
function readersOf(fn: 'techEffect' | 'techBonus' | 'techUnlocked', key: string): string[] {
  // M5 I5a：第一个参数允许带类型断言（brain.ts 的 techBonus(s as GameState, 'chipTempGainK')；阶段六节点解锁后才进下面的检查）
  const re = new RegExp(`\\b${fn}\\(\\s*\\w+(?:\\s+as\\s+\\w+)?\\s*,\\s*'${key}'\\s*\\)`);
  const out: string[] = [];
  for (const f of SOURCES) f.lines.forEach((l, i) => { if (re.test(l)) out.push(`${f.file}:${i + 1}`); });
  return out;
}

// M4 修复 G8 在表末加了 optimusUnitCost、lunarDoubling 两个键（由带 approach 的可重复节点给，读点见 tests/m4-fix-g8.test.ts），不算 M4 新键
const M4_EFFECT_KEYS = TECH_EFFECT_KEYS.slice(TECH_EFFECT_KEYS.indexOf('satRadHardening'), TECH_EFFECT_KEYS.indexOf('optimusUnitCost'));
const M4_BONUS_KEYS = ['satRadiatorTempGainK'] as const;
const M4_FLAGS = ['physUnstructuredMarket', 'padCapMultiDaily', 'spaceGradeChips'] as const;
/**
 * 读点在 C 包（optimus.ts / markets.ts / companies.ts，都只在阶段 ≥ 2 生效）的键与标志 → 给它的节点。C 已合入主干、本工作树里还没有；
 * 合并后这些键有了读点，照样满足下面的检查。
 */
const C_READS: Readonly<Record<string, string>> = {
  physSaleableShare: 'fleetPhysicalAI', optimusLineCap: 'millionLine', optimusRecallRate: 'optimusReliability',
  optimusLabor: 'factoryDuty', cybercabLineCap: 'cybercabMass', physUnstructuredMarket: 'dexterousHand',
};

describe('新效果键与标志的去处', () => {
  it('M4 新增的效果键、加成键、标志：src 里有读点，或在“C 包读”名单里', () => {
    expect(M4_EFFECT_KEYS).toHaveLength(13);
    for (const k of M4_EFFECT_KEYS) expect(readersOf('techEffect', k).length > 0 || k in C_READS, k).toBe(true);
    for (const k of M4_BONUS_KEYS) expect(readersOf('techBonus', k).length, k).toBeGreaterThan(0);
    for (const k of M4_FLAGS) expect(readersOf('techUnlocked', k).length > 0 || k in C_READS, k).toBe(true);
    // G 包自己的读点：研究人力单价在 sim/tech.researchLaborFromSpend 里读
    expect(readersOf('techEffect', 'researcherCost').some((r) => r.startsWith('sim/tech.ts:'))).toBe(true);
  });

  it('没锁定的节点给的每个键都有去处；M4 新键除 satRadHardening 外都有节点给；C 包名单里的键由名单上的节点给', () => {
    const unlocked = TECH_NODES.filter((n) => !n.locked);
    for (const n of unlocked) {
      for (const e of n.effects) {
        const fn = e.mul !== undefined ? 'techEffect' : 'techBonus';
        expect(readersOf(fn, e.key).length > 0 || e.key in C_READS, `${n.id} → ${e.key}`).toBe(true);
      }
      for (const f of n.unlocks) expect(readersOf('techUnlocked', f).length > 0 || f in C_READS, `${n.id} → ${f}`).toBe(true);
    }
    const given = new Set<string>(unlocked.flatMap((n) => [...n.effects.map((e) => e.key as string), ...n.unlocks]));
    for (const k of [...M4_EFFECT_KEYS, ...M4_BONUS_KEYS, ...M4_FLAGS]) expect(given.has(k), k).toBe(k !== 'satRadHardening');
    for (const [k, id] of Object.entries(C_READS)) {
      const n = node(id);
      expect(n.effects.some((e) => e.key === k) || (n.unlocks as readonly string[]).includes(k), `${id} → ${k}`).toBe(true);
    }
  });
});

describe('节点效果数值（设计 8.2、8.3 与调度方补的）', () => {
  const G4 = TECH_SET_M4, T = TECH_SET, E = START.engineering;
  const padRapidMul = node('padRapid').effects[0].mul!;
  const WANT: Record<string, { effects: TechEffect[]; unlocks?: string[]; unlocksProject?: ProjectTemplateId[] }> = {
    multiDailyLaunch: { effects: [{ key: 'padTurnaround', mul: PAD_TURNAROUND_DAYS_MULTIDAILY / (PAD_TURNAROUND_DAYS_REUSE * padRapidMul) }], unlocks: ['padCapMultiDaily'] },
    lunarMassDriver: { effects: [], unlocksProject: ['massDriver'] },
    deepSpaceTug: { effects: [{ key: 'cislunarMultiplier', mul: G4.cislunarMul }] },
    orbitalBackhaul: { effects: [{ key: 'starlinkCapacity', mul: T.backhaulCapacityMul }] },   // 设计 5.3（F 包若改口径，合并时再改）
    lunarRelay: { effects: [{ key: 'teleopProductivity', mul: LUNAR_RELAY_GAIN }, { key: 'starlinkCapacity', mul: G4.relayStarlinkMul }] },
    cybercabMass: { effects: [{ key: 'cybercabLineCap', mul: G4.cybercabLineCapMul }] },
    fleetPhysicalAI: { effects: [{ key: 'grokDiffusion', mul: 1 / T.lockedPlaceholderMul }, { key: 'physSaleableShare', mul: 1 + FLEET_PHYS_SHARE_GAIN }] },
    yieldRamp: { effects: [{ key: 'chipEfficiency', mul: T.chipYieldMul }, { key: 'terafabRamp', mul: G4.terafabRampMul }] },
    leadingEdgeNode: { effects: [{ key: 'chipEfficiency', mul: T.chipLeadingMul }, { key: 'terafabRamp', mul: G4.terafabRampMul }] },
    spaceChip: { effects: [{ key: 'satRadiatorTempGainK', add: T.spaceChipTempGainK }] },
    radHard: { effects: [{ key: 'satComputeWPerKg', mul: T.radHardComputeMul }], unlocks: ['spaceGradeChips'] },
    insituFab: { effects: [{ key: 'satComputeWPerKg', mul: G4.insituComputeMul }, { key: 'satBusCost', mul: G4.insituBusCostMul }] },
    dexterousHand: { effects: [], unlocks: ['physUnstructuredMarket'] },
    factoryDuty: { effects: [{ key: 'optimusLabor', mul: G4.optimusLaborMul }] },
    optimusReliability: { effects: [{ key: 'optimusRecallRate', mul: G4.optimusRecallMul }] },
    millionLine: { effects: [{ key: 'optimusLineCap', mul: G4.optimusLineCapMul }, { key: 'satBusCost', mul: T.millionLineBusCostMul }] },
    lunarOps: { effects: [{ key: 'lunarProductivity', mul: LUNAR_OPS_GAIN }] },
    deepFoundation: { effects: [], unlocksProject: ['launchSiteExpansion'] },
    lunarShelter: { effects: [], unlocksProject: ['lunarShelterTunnel'] },
    researchAgentFleet: { effects: [{ key: 'researcherCost', mul: G4.researcherCostMul }] },
    swarmCoordination: { effects: [{ key: 'shellCapacity', mul: G4.swarmShellCapacityMul }, { key: 'kesslerRisk', mul: G4.swarmKesslerMul }] },
    // M5 D5a（D5b 3.2.2、QB-3）：安全节点从“风险速率 ×0.8”改成“对齐追赶速度 k ×1.1”
    scalableOversight: { effects: [{ key: 'safetyResearch', mul: ALIGN_TECH_K_MUL.scalableOversight }, { key: 'oversightSlots', add: G4.scalableOversightSlots }] },
    perovskiteTandem: { effects: [{ key: 'satPanelWPerKg', mul: E.solarArrayMegaFlexForecast.value / E.solarArrayRosaArchitectureForecast.value }] },
  };

  it('逐个节点：效果键与数值、解锁标志、unlocksProject；只有三个节点带 unlocksProject', () => {
    for (const [id, w] of Object.entries(WANT)) {
      const n = node(id);
      expect(n.effects, id).toEqual(w.effects);
      expect([...n.unlocks], id).toEqual(w.unlocks ?? []);
      expect(n.unlocksProject === undefined ? undefined : [...n.unlocksProject], id).toEqual(w.unlocksProject);
    }
    expect(TECH_NODES.filter((n) => n.unlocksProject !== undefined).map((n) => n.id).sort()).toEqual(['deepFoundation', 'lunarMassDriver', 'lunarShelter']);
  });

  it('有现实锚点的两个数：一天多次发射的倍数 1.8 / 12 = 0.15；钙钛矿叠层 ×250/218（START 里 MegaFlex 预测 250、ROSA 架构预测 218、DOE 2035 目标 200）', () => {
    expect(node('multiDailyLaunch').effects[0].mul).toBeCloseTo(0.15, 12);
    expect(E.solarArrayMegaFlexForecast.value).toBe(250);
    expect(E.solarArrayRosaArchitectureForecast.value).toBe(218);
    expect(E.solarArrayDoe2035Target.value).toBe(200);
    expect(node('perovskiteTandem').effects[0].mul).toBeCloseTo(250 / 218, 12);
  });

  it('读点处：一天多次发射——周转约 1.8 天，做过环评扩容的台升到 200 次/年，没扩容的台不变', () => {
    const s = started();
    const st = s.launch.starship;
    st.reflightUnlocked = true; st.pads = 2; st.padAnnualCap = [2 * padFaaCap(0), padFaaCap(1)];
    markDone(s, 'shipReflight', 'orbitalRefuelNode', 'padRapid');
    const capBefore = starshipFlightsPerYearCap(s);
    expect(padCapAt(s, 0)).toBe(2 * padFaaCap(0));
    markDone(s, 'multiDailyLaunch');
    expect(padTurnaroundDays(s)).toBeCloseTo(PAD_TURNAROUND_DAYS_MULTIDAILY, 12);
    expect(DAYS_PER_YEAR / padTurnaroundDays(s)).toBeGreaterThan(PAD_ANNUAL_CAP_MULTIDAILY);   // 周转不再卡住一天多次档
    expect(padCapAt(s, 0)).toBe(PAD_ANNUAL_CAP_MULTIDAILY);
    expect(padCapAt(s, 1)).toBe(padFaaCap(1));
    expect(starshipFlightsPerYearCap(s)).toBeCloseTo(PAD_ANNUAL_CAP_MULTIDAILY + padFaaCap(1), 9);
    expect(starshipFlightsPerYearCap(s)).toBeGreaterThan(capBefore);
  });

  it('读点处：地月中继、研究员智能体群、群体轨道协调、就地制造、钙钛矿叠层、两次良率爬坡、可扩展监督、月面作业、深空拖船', () => {
    const s0 = started();
    s0.phase.current = 3;
    const s = cloneState(s0);
    markDone(s, 'lunarRelay', 'researchAgentFleet', 'swarmCoordination', 'radHard', 'insituFab', 'rosaFlex', 'thinFilmArray', 'perovskiteTandem',
      'yieldRamp', 'leadingEdgeNode', 'evals', 'interpretability', 'autoResearchAudit', 'scalableOversight', 'lunarOps', 'deepSpaceTug');
    expect(lunarAutonomy(s0)).toBe(Math.min(1, LUNAR_TELEOP_AUTONOMY));
    expect(lunarAutonomy(s)).toBe(Math.min(1, LUNAR_TELEOP_AUTONOMY * LUNAR_RELAY_GAIN));
    expect(techEffect(s, 'starlinkCapacity')).toBe(G4.relayStarlinkMul);
    expect(researchLaborFromSpend(1e9, s0)).toBe(researchLaborFromSpend(1e9));
    expect((researchLaborFromSpend(1e9, s) * G4.researcherCostMul) / researchLaborFromSpend(1e9)).toBeCloseTo(1, 12);
    expect(shellCapacity(s, 'sso')).toBe(SHELL_DEFS.sso.capacitySats * G4.swarmShellCapacityMul);
    expect(techEffect(s, 'kesslerRisk')).toBe(G4.swarmKesslerMul);
    const t0 = currentSatTech(s0), t1 = currentSatTech(s);
    expect(t1.computeWPerKg / t0.computeWPerKg).toBeCloseTo(T.radHardComputeMul * G4.insituComputeMul, 12);
    expect(techEffect(s, 'satBusCost')).toBe(G4.insituBusCostMul);
    expect(t1.panelWPerKg / t0.panelWPerKg).toBeCloseTo(node('rosaFlex').effects[0].mul! * (250 / 218) ** 2, 12);
    expect(techEffect(s, 'terafabRamp')).toBeCloseTo(G4.terafabRampMul ** 2, 12);
    expect(techBonus(s, 'oversightSlots')).toBe(T.evalsSlots + T.interpretabilitySlots + T.auditSlots + G4.scalableOversightSlots);
    expect(techEffect(s, 'lunarProductivity')).toBe(LUNAR_OPS_GAIN);
    stepDayInPlace(s0);
    stepDayInPlace(s);
    expect(s0.launch.cislunarMultiplier).toBe(LUNAR_CARGO_FLIGHTS_PER_DELIVERY);
    expect(s.launch.cislunarMultiplier).toBe(LUNAR_CARGO_FLIGHTS_PER_DELIVERY * G4.cislunarMul);
  });

  it('芯片耐温：节点给板温 +25 K，与散热板面密度 ×(330/355)⁴ 的单星散热能力相同（相对误差 < 1e-12）', () => {
    const a = started(), b = cloneState(a);
    const T0 = E.radiatorTempAi1.value, dT = T.spaceChipTempGainK;
    a.tech.effects.satRadiatorKgPerM2 = (T0 / (T0 + dT)) ** 4;
    markDone(b, 'spaceChip');
    expect(techBonus(b, 'satRadiatorTempGainK')).toBe(dT);
    expect(techEffect(b, 'satRadiatorKgPerM2')).toBe(1);
    const ha = satSpec(a.orbital.design, currentSatTech(a)).heatW, hb = satSpec(b.orbital.design, currentSatTech(b)).heatW;
    expect(Math.abs(hb / ha - 1)).toBeLessThan(1e-12);
    expect(currentSatTech(b).radiatorTempK).toBe(T0 + dT);
  });
});

describe('阶段三解锁；阶段四至六由 M5 I5a 解锁', () => {
  // M5 地基（设计第 20 节）加了 microFab（阶段四）、hotChips（阶段六）；M5 I5a（W-1）把阶段 ≥ 4 的 13 个节点一起解锁
  const LATE = ['solarBackbone', 'reversibleCompute', 'swarmAssembly', 'selfReplication', 'regolithShield', 'planetaryMining',
    'recursiveImprovement', 'neuralinkL3', 'neuralinkL4', 'dropletRadiator', 'collectionFilm', 'microFab', 'hotChips'];

  it('13 个阶段 ≥ 4 的节点都不锁定；阶段三里只能预研阶段四的（前置做完时），阶段五、六的要等到前一阶段；到所属阶段才能按当前规则研究', () => {
    expect(TECH_NODES.filter((n) => n.phase >= 4).map((n) => n.id).sort()).toEqual([...LATE].sort());
    for (const n of TECH_NODES) expect(n.locked, n.id).toBe(false);
    const s = started();
    s.phase.current = 3;
    markDone(s, ...TECH_NODES.filter((n) => n.phase <= 3).map((n) => n.id));
    for (const id of LATE) {
      const n = node(id);
      expect(techResearchable(s, n), id).toBe(false);
      expect(techPreResearchable(s, n), id).toBe(n.phase === 4 && n.prereqs.every((p) => s.tech.done.includes(p)));
    }
    s.phase.current = 4;
    for (const id of LATE.filter((x) => node(x).phase === 4)) {
      expect(techResearchable(s, node(id)), id).toBe(node(id).prereqs.every((p) => s.tech.done.includes(p)));
    }
  });

  it('阶段三的节点：阶段三里前置做完就能研究；阶段二里可以预研、不能按当前阶段的规则研究', () => {
    const p3 = TECH_NODES.filter((n) => n.phase === 3);
    expect(p3.length).toBeGreaterThan(10);
    const s3 = started();
    s3.phase.current = 3;
    markDone(s3, ...TECH_NODES.filter((n) => n.phase <= 2).map((n) => n.id));
    for (const n of p3) expect(techResearchable(s3, n), n.id).toBe(n.prereqs.every((p) => s3.tech.done.includes(p)));
    expect(techResearchable(s3, node('deepSpaceTug'))).toBe(false);   // 前置月面质量投射器也在阶段三
    markDone(s3, 'lunarMassDriver');
    expect(techResearchable(s3, node('deepSpaceTug'))).toBe(true);
    const s2 = started();
    s2.phase.current = 2;
    markDone(s2, ...TECH_NODES.filter((n) => n.phase <= 2).map((n) => n.id));
    for (const n of p3) {
      expect(techResearchable(s2, n), n.id).toBe(false);
      expect(techPreResearchable(s2, n), n.id).toBe(n.prereqs.every((p) => s2.tech.done.includes(p)));
    }
  });
});

describe('unlocksProject（立项前要先研究的节点）', () => {
  const GATED: Partial<Record<ProjectTemplateId, string>> = { launchSiteExpansion: 'deepFoundation', massDriver: 'lunarMassDriver', lunarShelterTunnel: 'lunarShelter' };

  it('只有三个模板要节点；其余模板（含月面基地、三条月壤产线、月面电源与储能）不要', () => {
    const s = started();
    for (const t of Object.keys(PROJECT_TEMPLATES) as ProjectTemplateId[]) expect(techProjectLock(s, t)?.id ?? null, t).toBe(GATED[t] ?? null);
  });

  it('拦截与放行：环评扩容（阶段二）、质量投射器与月面掩体（阶段三）；阶段不够时先报阶段；不要节点的月面模板阶段三开局就能立项', () => {
    const s = started();
    const r1 = applyAction(s, startProject('launchSiteExpansion'));
    expect(r1).toMatchObject({ ok: false, code: 'blocked' });
    if (!r1.ok) expect(r1.message).toContain('阶段二');
    s.phase.current = 2;
    expect(applyAction(s, startProject('launchSiteExpansion'))).toMatchObject({ ok: false, code: 'blocked', message: '要先研究「深基坑与场地平整」' });
    markDone(s, 'continuousBoring', 'deepFoundation');
    expect(applyAction(s, startProject('launchSiteExpansion'))).toEqual({ ok: true });

    const m = started();
    m.phase.current = 3; m.phase.enteredDay[2] = 0; m.phase.enteredDay[3] = 0;
    expect(applyAction(m, startProject('massDriver', 2))).toMatchObject({ ok: false, code: 'blocked', message: '要先研究「月面质量投射器」' });
    expect(applyAction(m, startProject('lunarShelterTunnel', 1e5))).toMatchObject({ ok: false, code: 'blocked', message: '要先研究「月面掩体」' });
    expect(applyAction(m, startProject('regolithSolarPlant', 2e6))).toEqual({ ok: true });
    markDone(m, 'lunarMassDriver', 'continuousBoring', 'deepFoundation', 'lunarShelter');
    expect(applyAction(m, startProject('massDriver', 2))).toEqual({ ok: true });
    expect(applyAction(m, startProject('lunarShelterTunnel', 1e5))).toEqual({ ok: true });
  });
});

describe('预研（R-8 C）', () => {
  const QUEUE = ['padRapid', 'deepFoundation', 'autoResearch'];

  it('下一阶段的节点可以排队、投研究量；做完进 preResearched，效果、标志、unlocksProject 都不提前生效', () => {
    const s = started();
    markDone(s, 'shipReflight', 'continuousBoring', 'grokDispatcher');
    const turn = padTurnaroundDays(s);
    for (const id of QUEUE) {
      expect(techResearchable(s, node(id)), id).toBe(false);      // 当前阶段的规则（默认策略读它）不变
      expect(techPreResearchable(s, node(id)), id).toBe(true);
    }
    expect(applyAction(s, { type: 'setResearchQueue', queue: QUEUE }).ok).toBe(true);
    techDay(s);
    expect(s.tech.preResearched).toEqual(QUEUE);
    expect(s.tech.done).toEqual(['shipReflight', 'continuousBoring', 'grokDispatcher']);
    expect(s.tech.queue).toEqual([]);
    expect(s.tech.progress).toEqual({});
    expect(techEffect(s, 'padTurnaround')).toBe(1);
    expect(padTurnaroundDays(s)).toBe(turn);
    expect(techUnlocked(s, 'autoResearch')).toBe(false);
    expect(techProjectLock(s, 'launchSiteExpansion')?.id).toBe('deepFoundation');
    expect(techLogs(s, '预研完成')).toEqual([
      '预研完成：SpaceX 发射「发射台快速周转」，到阶段二生效',
      '预研完成：Boring 挖掘「深基坑与场地平整」，到阶段二生效',
      '预研完成：Grok 智能「自动研究」，到阶段二生效',
    ]);
    // 已预研完的不能再排；再晚一个阶段的不能排、不能投；前置可以是已预研的
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['padRapid'] })).toMatchObject({ ok: false, code: 'blocked' });
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['lunarShelter'] })).toMatchObject({ ok: false, code: 'blocked' });
    expect(techPreResearchable(s, node('lunarShelter'))).toBe(false);
    markDone(s, 'orbitalRefuelNode');
    expect(techPreResearchable(s, node('multiDailyLaunch'))).toBe(true);
    // 整条 tick 再跑半年：阶段没到，一直不生效
    advance(s, 182, { policy: answerDefaultsPolicy });
    expect(s.phase.current).toBe(1);
    expect(s.tech.preResearched).toEqual(QUEUE);
    expect(techEffect(s, 'padTurnaround')).toBe(1);
    expect(techUnlocked(s, 'autoResearch')).toBe(false);
  });

  it('进入新阶段的那一天一次生效：按完成顺序并进 done、重算一次缓存、记一条日志；之后不再重复', () => {
    const s = started();
    markDone(s, 'shipReflight', 'continuousBoring', 'grokDispatcher');
    applyAction(s, { type: 'setResearchQueue', queue: QUEUE });
    techDay(s);
    readyForPhase2(s);
    stepDayInPlace(s);
    expect(s.phase.current).toBe(2);
    expect(s.tech.preResearched).toEqual([]);
    expect(s.tech.done).toEqual(['shipReflight', 'continuousBoring', 'grokDispatcher', ...QUEUE]);
    expect(techEffect(s, 'padTurnaround')).toBe(node('padRapid').effects[0].mul);
    expect(techUnlocked(s, 'autoResearch')).toBe(true);
    expect(techProjectLock(s, 'launchSiteExpansion')).toBeNull();
    expect(applyAction(s, startProject('launchSiteExpansion'))).toEqual({ ok: true });
    const want = ['阶段二：预研的节点生效——「发射台快速周转」、「深基坑与场地平整」、「自动研究」'];
    expect(techLogs(s, '预研的节点生效')).toEqual(want);
    advance(s, 30, { policy: answerDefaultsPolicy });
    expect(techLogs(s, '预研的节点生效')).toEqual(want);
    expect(s.tech.done.filter((id) => id === 'padRapid')).toHaveLength(1);
  });

  it('直接改阶段（不经 stepPhases）时 stepTech 开头兜底生效；预研完成的节点不算 unlocksProject 的“已完成”', () => {
    const s = started();
    s.phase.current = 2;
    markDone(s, 'continuousBoring', 'deepFoundation');
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['lunarShelter'] }).ok).toBe(true);
    s.tech.progress.lunarShelter = techNodeWork(s, node('lunarShelter'));   // G8：阶段三的节点工作量 × TECH_PHASE_WORK_MULT[3]
    techDay(s, GROK_RESEARCH_USD_PER_YEAR_START);
    expect(s.tech.preResearched).toEqual(['lunarShelter']);
    expect(techProjectLock(s, 'lunarShelterTunnel')?.id).toBe('lunarShelter');
    s.phase.current = 3;
    expect(applyAction(s, startProject('lunarShelterTunnel', 1e5))).toMatchObject({ ok: false, code: 'blocked', message: '要先研究「月面掩体」' });
    techDay(s, GROK_RESEARCH_USD_PER_YEAR_START);
    expect(s.tech.preResearched).toEqual([]);
    expect(s.tech.done).toContain('lunarShelter');
    expect(applyAction(s, startProject('lunarShelterTunnel', 1e5))).toEqual({ ok: true });
  });
});

describe('可重复节点（R-8 D）：发射降本迭代', () => {
  /** 阶段二、发射降本迭代的前置都已完成。 */
  function phase2Iter(): GameState {
    const s = started();
    s.phase.current = 2;
    markDone(s, 'shipReflight', 'orbitalRefuelNode', 'catchRefurb', 'fullReuseCost');
    return s;
  }

  it('等级上限由 START 推出：总的入轨成本倍数不能把每次飞行压到推进剂成本以下（5 级）', () => {
    const n = node(ITER), E = START.engineering, V = START.spacex.starshipVehicleCost.value;
    expect([n.repeatable, n.phase, n.workPersonYears]).toEqual([true, 2, TECH_WORK_PY.M]);
    const prop = E.launchCostPropellantFloor.value * START.spacex.starshipPayloadTarget.value;
    const floor = prop / (V / STARSHIP_MAX_FLIGHTS + E.launchRefurbishFraction.value * V + prop);
    let others = 1;
    for (const x of TECH_NODES) if (!x.locked && !x.repeatable) for (const e of x.effects) if (e.key === 'flightCost') others *= e.mul!;
    const max = n.maxLevel!;
    expect(max).toBe(5);
    expect(others * TECH_REPEAT_FLIGHT_COST_MUL ** max).toBeGreaterThanOrEqual(floor);
    expect(others * TECH_REPEAT_FLIGHT_COST_MUL ** (max + 1)).toBeLessThan(floor);
    expect(n.detail).toContain(`最多 ${max} 级`);
  });

  it('第 k 级的工作量 = 基准 × 倍数^(k−1)；techLevel 读 levels', () => {
    const s = phase2Iter(), n = node(ITER);
    expect(techLevel(s, n)).toBe(0);
    expect(techNodeWork(s, n)).toBe(n.workPersonYears);
    s.tech.done.push(ITER);
    for (let k = 1; k <= n.maxLevel!; k++) {
      s.tech.levels[ITER] = k;
      expect(techLevel(s, n)).toBe(k);
      expect(techNodeWork(s, n), `第 ${k + 1} 级`).toBe(n.workPersonYears * TECH_REPEAT_WORK_GROWTH ** k);
    }
  });

  it('研究量够多时一天连做几级、到上限为止：效果每级乘一次，做满后移出队列，不能再排', () => {
    const s = phase2Iter(), n = node(ITER);
    const flight0 = techEffect(s, 'flightCost');
    expect(applyAction(s, { type: 'setResearchQueue', queue: [ITER] }).ok).toBe(true);
    let total = 0;
    for (let k = 0; k < n.maxLevel!; k++) total += n.workPersonYears * TECH_REPEAT_WORK_GROWTH ** k;
    expect(withForcedCompute(s, () => techResearchSpeed(s, researchLaborFromSpend(FORCE_USD, s))) / DAYS_PER_YEAR).toBeGreaterThan(total);
    techDay(s);
    expect(s.tech.levels[ITER]).toBe(n.maxLevel);
    expect(s.tech.done.filter((id) => id === ITER)).toHaveLength(1);
    expect(s.tech.queue).toEqual([]);
    expect(s.tech.progress[ITER]).toBeUndefined();
    expect(techEffect(s, 'flightCost')).toBeCloseTo(flight0 * TECH_REPEAT_FLIGHT_COST_MUL ** n.maxLevel!, 12);
    expect(techLogs(s, '发射降本迭代')).toEqual([1, 2, 3, 4, 5].map((k) => `科技完成：SpaceX 发射「发射降本迭代」第 ${k} 级`));
    expect(techPreResearchable(s, n)).toBe(false);
    expect(applyAction(s, { type: 'setResearchQueue', queue: [ITER] })).toMatchObject({ ok: false, code: 'blocked', message: '“发射降本迭代”已经做到最高的第 5 级' });
  });

  it('研究量不够时：做完一级仍留在队列里，当天余下的研究量记到下一级（工作量翻倍）', () => {
    const s = phase2Iter(), n = node(ITER);
    const flight0 = techEffect(s, 'flightCost');
    applyAction(s, { type: 'setResearchQueue', queue: [ITER] });
    s.tech.progress[ITER] = n.workPersonYears;   // 第一级只差 0
    techDay(s, GROK_RESEARCH_USD_PER_YEAR_START);
    expect(s.tech.levels[ITER]).toBe(1);
    expect(s.tech.queue).toEqual([ITER]);
    expect(techNodeWork(s, n)).toBe(TECH_REPEAT_WORK_GROWTH * n.workPersonYears);
    expect(s.tech.progress[ITER]).toBeGreaterThan(0);
    expect(s.tech.progress[ITER]).toBe(s.tech.speedPerYear / DAYS_PER_YEAR);
    expect(techEffect(s, 'flightCost')).toBeCloseTo(flight0 * TECH_REPEAT_FLIGHT_COST_MUL, 12);
  });

  it('预研只做第一级：阶段一预研完的迭代节点到阶段二生效后，才能接着排下一级', () => {
    const s = started();
    markDone(s, 'shipReflight', 'orbitalRefuelNode', 'catchRefurb');
    expect(applyAction(s, { type: 'setResearchQueue', queue: ['fullReuseCost', ITER] }).ok).toBe(true);
    techDay(s);
    expect(s.tech.preResearched).toEqual(['fullReuseCost', ITER]);
    expect(s.tech.levels[ITER]).toBe(1);
    expect(s.tech.queue).toEqual([]);
    expect(applyAction(s, { type: 'setResearchQueue', queue: [ITER] })).toMatchObject({ ok: false, code: 'blocked' });
    const flight1 = techEffect(s, 'flightCost');
    s.phase.current = 2;
    activatePreResearch(s);
    expect(s.tech.done.slice(-2)).toEqual(['fullReuseCost', ITER]);
    expect(techEffect(s, 'flightCost')).toBeCloseTo(flight1 * node('fullReuseCost').effects[0].mul! * TECH_REPEAT_FLIGHT_COST_MUL, 12);
    expect(techPreResearchable(s, node(ITER))).toBe(true);
    expect(applyAction(s, { type: 'setResearchQueue', queue: [ITER] }).ok).toBe(true);
    expect(techNodeWork(s, node(ITER))).toBe(TECH_REPEAT_WORK_GROWTH * node(ITER).workPersonYears);
  });

  // M4 修复 G8：这两条分支改用更远的、有出处的极限（LISA-T 阵列 378.5 W/kg、碳-碳热管 1.45 kg/m²）各加一个向极限收敛的可重复节点
  // （带 approach，见 tests/m4-fix-g8.test.ts）；M4 语义的“每级乘一次”迭代节点仍然只有发射降本这一个
  it('M4 语义的迭代节点只有发射降本：太阳翼一个节点就越过 DOE 2035 目标；散热板做完表里的节点正好到潜力值', () => {
    const s = started(), E = START.engineering;
    expect(currentSatTech(s).panelWPerKg).toBeLessThan(E.solarArrayDoe2035Target.value);
    markDone(s, 'rosaFlex');
    expect(currentSatTech(s).panelWPerKg).toBeGreaterThan(E.solarArrayDoe2035Target.value);
    markDone(s, 'heatPipePanel', 'filmRadiator');
    expect(currentSatTech(s).radiatorKgPerM2).toBeCloseTo(E.radiatorArealDensityPotential.value, 12);
    expect(TECH_NODES.filter((n) => n.repeatable && n.approach === undefined).map((n) => n.id)).toEqual([ITER]);
  });
});

describe('阶段流速：界面与离线（设计 7.2，R-12）', () => {
  it('离线折算用离线开始时所在阶段的基础流速；阶段一与 M3 相同；OFFLINE_SPEED_MULTIPLIER 仍是 1', () => {
    expect(OFFLINE_SPEED_MULTIPLIER).toBe(1);
    for (let p = 1; p <= 6; p++) expect(offlineDaysPerMinute(p), `阶段 ${p}`).toBe(daysPerMinute(p));
    expect(offlineDaysPerMinute()).toBe(BASE_DAYS_PER_MINUTE);
    expect(offlineDaysFor(90_000)).toBe(1.5 * BASE_DAYS_PER_MINUTE);
    expect(offlineDaysFor(MS_PER_MINUTE, 3)).toBe(BASE_DAYS_PER_MINUTE * PHASE_SPEED_FACTOR[2]);
    const s = started();
    s.phase.current = 3;
    const r = advanceOffline(s, MS_PER_MINUTE);
    expect(r.phaseAtStart).toBe(3);
    expect(r.daysPerMinute).toBe(BASE_DAYS_PER_MINUTE * PHASE_SPEED_FACTOR[2]);
    expect(r.daysOwed).toBe(r.daysPerMinute);
    expect(r.daysRequested).toBe(Math.floor(r.daysPerMinute));
    expect(r.phaseNote).toBeNull();
  });

  it('界面的游戏循环：每毫秒的游戏日 = pacing.daysPerMinute(阶段, 倍速, paceScale) / 60,000（阶段四起乘 paceScale，M5 H5b 合入时补上）', () => {
    const store = createGameStore();
    const s = started();
    s.phase.current = 4;
    s.replication.paceScale = 1;
    store.loadState(s);
    store.setSpeed(4);
    expect(store.daysPerMs()).toBe(daysPerMinute(4, 4) / MS_PER_MINUTE);
    expect(store.daysPerMs()).toBeCloseTo((BASE_DAYS_PER_MINUTE * 4 * PHASE_SPEED_FACTOR[3]) / MS_PER_MINUTE, 15);
    // 流速倍数：阶段四起游戏循环与推演、离线推进一样乘它（原来漏乘，真机上阶段四至六最多慢 PACE_SCALE_MAX 倍）
    const s3 = started();
    s3.phase.current = 4;
    s3.replication.paceScale = 3;
    store.loadState(s3);
    store.setSpeed(4);
    expect(store.daysPerMs()).toBe(daysPerMinute(4, 4, 3) / MS_PER_MINUTE);
    expect(store.daysPerMs()).toBeCloseTo((3 * BASE_DAYS_PER_MINUTE * 4 * PHASE_SPEED_FACTOR[3]) / MS_PER_MINUTE, 15);
    // 阶段三及以前不乘
    const s2 = started();
    s2.phase.current = 3;
    s2.replication.paceScale = 3;
    store.loadState(s2);
    store.setSpeed(4);
    expect(store.daysPerMs()).toBe(daysPerMinute(3, 4) / MS_PER_MINUTE);
  });

  it('跨进下一阶段就停：stoppedBy = phase，剩下的时间按开始时的流速换回现实毫秒，报告写一句；与在线逐日跑到同一天逐位相同', () => {
    const s = started();
    readyForPhase2(s);
    const online = cloneState(s);
    const r = advanceOffline(s, 60 * MS_PER_MINUTE);
    expect([r.stoppedBy, r.daysStepped, r.capped, r.daysRequested]).toEqual(['phase', 1, true, OFFLINE_MAX_DAYS]);
    expect(s.phase.current).toBe(2);
    expect(r.phaseNote).toBe('跨入阶段二，流速变了，剩下的时间留到下次。');
    expect(r.leftoverMs).toBeCloseTo(((OFFLINE_MAX_DAYS - 1) / BASE_DAYS_PER_MINUTE) * MS_PER_MINUTE, 6);
    stepDayInPlace(online);
    expect(json(s)).toBe(json(online));
    // 没到上限时：退回的毫秒 + 走掉的那一天折成的毫秒 = 离线的毫秒
    const s2 = started();
    readyForPhase2(s2);
    const r2 = advanceOffline(s2, 2 * MS_PER_MINUTE);
    expect([r2.stoppedBy, r2.daysStepped, r2.capped]).toEqual(['phase', 1, false]);
    expect(r2.leftoverMs + (r2.daysStepped / r2.daysPerMinute) * MS_PER_MINUTE).toBeCloseTo(2 * MS_PER_MINUTE, 6);
  });
});

describe('现有调用方语义不变', () => {
  it('默认策略不预研：整条 tick 跑 500 天，preResearched 一直是空的、队列里只有当前阶段的节点；当前阶段的节点两个判断相同', () => {
    // G8：阶段一的节点工作量 ×2，500 天只做完 3 个；跑到 650 天（还没到第一个可重复节点开放）
    const s = createInitialState(3);
    advance(s, 650, { policy: defaultPolicy });
    expect(s.tech.done.length).toBeGreaterThan(3);
    expect(s.tech.preResearched).toEqual([]);
    expect(s.tech.levels).toEqual({});
    for (const id of s.tech.queue) expect(node(id).phase, id).toBeLessThanOrEqual(s.phase.current);
    for (const n of TECH_NODES) if (n.phase <= s.phase.current && !n.repeatable) expect(techPreResearchable(s, n), n.id).toBe(techResearchable(s, n));
  });
});

describe('研究页签的读数（交给 H 显示）', () => {
  const view = (s: GameState, id: string): TechNodeView => selectResearchTab(s).branches.flatMap((b) => b.nodes).find((n) => n.id === id)!;

  it('预研：可以预研、已预研、队列项标记；可重复节点：级数、上限、下一级工作量、做满后的原因', () => {
    const s = started();
    markDone(s, 'shipReflight');
    expect(view(s, 'padRapid')).toMatchObject({ preResearchable: true, preResearched: false, level: 0, maxLevel: null, nextLevelWorkPersonYears: null, queueAdds: ['padRapid'] });
    applyAction(s, { type: 'setResearchQueue', queue: ['padRapid'] });
    expect(selectResearchTab(s).queue[0]).toMatchObject({ id: 'padRapid', preResearch: true, active: true, blockedReason: null });
    techDay(s);
    expect(view(s, 'padRapid')).toMatchObject({ preResearchable: false, preResearched: true, level: 1, queueBlocked: '已预研完成，到阶段二生效' });

    const p = started();
    p.phase.current = 2;
    markDone(p, 'shipReflight', 'orbitalRefuelNode', 'catchRefurb', 'fullReuseCost', ITER);
    p.tech.levels[ITER] = 2;
    expect(view(p, ITER)).toMatchObject({ level: 2, maxLevel: 5, nextLevelWorkPersonYears: TECH_REPEAT_WORK_GROWTH ** 2 * TECH_WORK_PY.M, queueAdds: [ITER], queueBlocked: null });
    p.tech.levels[ITER] = 5;
    expect(view(p, ITER)).toMatchObject({ level: 5, nextLevelWorkPersonYears: null, queueAdds: [], queueBlocked: '已做到最高的第 5 级' });
  });
});

describe('存档', () => {
  it('预研完成的节点、可重复节点的级数与下一级进度：存档往返逐位相同，读回后接着跑与不存档逐位相同', () => {
    const s = started();
    s.phase.current = 2;
    markDone(s, 'shipReflight', 'orbitalRefuelNode', 'catchRefurb', 'fullReuseCost', 'continuousBoring', 'deepFoundation');
    applyAction(s, { type: 'setResearchQueue', queue: ['lunarShelter', ITER] });
    s.tech.progress.lunarShelter = techNodeWork(s, node('lunarShelter'));   // G8：阶段三的节点工作量 × TECH_PHASE_WORK_MULT[3]
    s.tech.progress[ITER] = node(ITER).workPersonYears;
    techDay(s, GROK_RESEARCH_USD_PER_YEAR_START);
    expect(s.tech.preResearched).toEqual(['lunarShelter']);
    expect(s.tech.levels).toEqual({ [ITER]: 1 });
    expect(s.tech.progress[ITER]).toBeGreaterThan(0);
    const r = deserializeState(serializeState(s));
    if (!r.ok) throw new Error(r.error);
    expect(r.migratedFrom).toBeNull();
    expect(json(r.state)).toBe(json(s));
    const a = cloneState(s), b = r.state;
    advance(a, 60, { policy: answerDefaultsPolicy });
    advance(b, 60, { policy: answerDefaultsPolicy });
    expect(json(b)).toBe(json(a));
    expect(b.tech.preResearched).toEqual(['lunarShelter']);
  });

  it('第 4 版存档迁移：preResearched = []、levels = {}；缓存按当前节点表从 done 重算（阶段一节点的新效果与标志补上，旧键与旧缓存逐位相同）', () => {
    const env = JSON.parse(readFileSync(new URL('./fixtures/save-v4.json', import.meta.url), 'utf8')) as { schema: number; state: { tech: Record<string, unknown> } };
    expect(env.schema).toBe(4);
    const old = env.state.tech as { done: string[]; queue: string[]; effects: Record<string, number>; bonuses: Record<string, number>; flags: Record<string, boolean> };
    const oldEffects = { ...old.effects }, oldBonuses = { ...old.bonuses }, oldFlags = { ...old.flags };
    old.done.push('dexterousHand', 'factoryDuty');
    old.queue = old.queue.filter((id) => id !== 'dexterousHand' && id !== 'factoryDuty');
    const r = deserializeState(JSON.stringify(env));
    if (!r.ok) throw new Error(r.error);
    const t = r.state.tech;
    expect(t.preResearched).toEqual([]);
    expect(t.levels).toEqual({});
    expect(t.effects.optimusLabor).toBe(TECH_SET_M4.optimusLaborMul);
    expect(t.flags.physUnstructuredMarket).toBe(true);
    // M5 D5a：安全节点的效果从 alignmentRiskRate 挪到 safetyResearch（对齐追赶速度 k），这两个键按当前节点表重算，与旧缓存不同
    const movedByD5a = ['alignmentRiskRate', 'safetyResearch'];
    for (const k of Object.keys(oldEffects)) if (!movedByD5a.includes(k)) expect(t.effects[k as TechEffectKey], k).toBe(oldEffects[k]);
    for (const k of Object.keys(oldBonuses)) expect(t.bonuses[k as TechBonusKey], k).toBe(oldBonuses[k]);
    for (const k of Object.keys(oldFlags)) expect(t.flags[k as TechFlag], k).toBe(oldFlags[k]);
    expect(Object.keys(t.effects).sort()).toEqual([...TECH_EFFECT_KEYS].sort());
    expect(Object.keys(t.bonuses).sort()).toEqual([...TECH_BONUS_KEYS].sort());
    expect(Object.keys(t.flags).sort()).toEqual([...TECH_FLAGS].sort());
  });
});
