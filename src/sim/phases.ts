// phases.ts — 阶段门槛判定（PLAN「六个阶段」）。门槛只看玩家自己造出来的东西，不看世界层的里程碑。
//
// 【所有权】切片 state.phase。已接入阶段一 → 二、二 → 三、三 → 四的判定（M4 地基）；M5 地基接入阶段四 → 五、五 → 六与阶段六的终局门槛
// （调度方 Q-2 的口径），读各模块的门槛函数（地基里都是桩，返回“未达到”，所以阶段四以后不会推进，阶段一至三逐位不变）：
//   阶段四：belt.beltSpacePowerW ≥ PHASE4_SPACE_POWER_W（装机发电：在轨 + SPS + 月面 + 小行星带薄膜）、belt.beltFabDone（就地造芯片）、
//           belt.beltImportFreeDays ≥ PHASE4_IMPORT_FREE_DAYS（91 天没动用地球配套）。
//   阶段五：swarm.swarmCapturedW ≥ PHASE5_CAPTURED_W（截获的太阳功率）。
//   阶段六（终局）：brain.brainComputeW ≥ FINAL_COMPUTE_W（经过计算层的功率）且 brain.brainChipsWithinLimit（第 1 层不超过芯片最高温度）。
//   阶段六的门槛达成不再进下一阶段（MAX_PHASE）；终局由 meta.stepEndings（槽 11b）读 phaseComplete 判结局（D5）。
// 读：launch.starship（复飞、加注）、orbital.metrics（在轨有效功率）、optimus.perYear（Optimus 年产）、
//     lunar.moonMassShare / playerSpacePowerW（阶段三：新增在轨质量来自月球的比例、太空功率）。
// 阶段二、三的判定已读真实的 optimus.perYear 和月面的量（M4-C、M4-D 起由 optimus.ts、lunar.ts 维护）。

import {
  PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS, PHASE2_OPTIMUS_PER_YEAR, PHASE2_ORBITAL_COMPUTE_W,
  PHASE3_MOON_MASS_SHARE, PHASE3_SPACE_POWER_W, PHASE4_SPACE_POWER_W, PHASE4_IMPORT_FREE_DAYS, PHASE5_CAPTURED_W, FINAL_COMPUTE_W,
} from '../data/balance';
import { beltFabDone, beltImportFreeDays, beltSpacePowerW } from './belt';
import { swarmCapturedW } from './swarm';
import { brainChipsWithinLimit, brainComputeW } from './brain';
import { logEvent } from './events';
import { moonMassShare, playerSpacePowerW } from './lunar';
import { activatePreResearch } from './tech';
import type { GameState, InitContext } from './state';

export const PHASE_LABELS = ['', '地球', '近地轨道', '地月空间', '小行星带', '水星与戴森群', '套娃脑'] as const;
export const MAX_PHASE = 6;
/** 门槛已经接入判定的最后一个阶段（M5 地基起是阶段六：阶段六的门槛是终局，达成后不再推进，由结局判定接手）。 */
export const LAST_JUDGED_PHASE = 6;

const PHASE_NUMERALS = ['', '一', '二', '三', '四', '五', '六'];

/** “阶段二”这样的叫法（状态栏和事件日志共用）。 */
export function phaseName(n: number): string {
  return `阶段${PHASE_NUMERALS[n] ?? n}`;
}

export interface PhaseState {
  /** 当前阶段，1–6。 */
  current: number;
  /** 进入各阶段的游戏日，下标 1–6；未到为 -1（下标 0 不用）。 */
  enteredDay: number[];
}

export function initPhases(_ctx: InitContext): PhaseState {
  return { current: 1, enteredDay: [-1, 0, -1, -1, -1, -1, -1] };
}

/** 一项门槛条件的进度（UI 的进度条）。 */
export interface ThresholdItem {
  key: string;
  label: string;
  value: number;
  target: number;
  unit: string;
  done: boolean;
}

/** 当前阶段的门槛进度。 */
export function phaseThresholds(s: GameState): ThresholdItem[] {
  const item = (key: string, label: string, value: number, target: number, unit: string): ThresholdItem =>
    ({ key, label, value, target, unit, done: value >= target });
  switch (s.phase.current) {
    case 1: return [
      item('reflights', '单船复飞次数', s.launch.starship.maxShipReflights, PHASE1_SHIP_REFLIGHTS, '次'),
      item('refuels', '在轨加注', s.launch.starship.refuelsDone, PHASE1_ORBITAL_REFUELS, '次'),
      item('orbitalW', '在轨算力', s.orbital.metrics.effectiveW, PHASE1_ORBITAL_COMPUTE_W, 'W'),
    ];
    case 2: return [
      item('orbitalW', '在轨算力', s.orbital.metrics.effectiveW, PHASE2_ORBITAL_COMPUTE_W, 'W'),
      item('optimus', 'Optimus 年产', s.optimus.perYear, PHASE2_OPTIMUS_PER_YEAR, '台/年'),
    ];
    case 3: return [
      item('moonShare', '新增在轨质量来自月球', moonMassShare(s), PHASE3_MOON_MASS_SHARE, '比例'),
      item('spaceW', '太空功率', playerSpacePowerW(s), PHASE3_SPACE_POWER_W, 'W'),
    ];
    // M5 地基：阶段四至六（Q-2）。布尔项按 0 / 1 显示，目标 1。
    case 4: return [
      item('spaceW', '太空功率', beltSpacePowerW(s), PHASE4_SPACE_POWER_W, 'W'),
      item('microFab', '就地造芯片', beltFabDone(s) ? 1 : 0, 1, '建成'),
      item('importFree', '不靠地球补给', beltImportFreeDays(s), PHASE4_IMPORT_FREE_DAYS, '天'),
    ];
    case 5: return [
      item('capturedW', '截获的太阳功率', swarmCapturedW(s), PHASE5_CAPTURED_W, 'W'),
    ];
    case 6: return [
      item('computeW', '经过计算层的功率', brainComputeW(s), FINAL_COMPUTE_W, 'W'),
      item('chipTemp', '芯片不超温', brainChipsWithinLimit(s) ? 1 : 0, 1, '达标'),
    ];
    default: return [];
  }
}

/** 当前阶段的门槛是否全部达成（阶段六 = 终局门槛）。 */
export function phaseComplete(s: GameState): boolean {
  // 热路径：每天调用，不分配内存（与 phaseThresholds 的条件保持一致）。
  switch (s.phase.current) {
    case 1: {
      const st = s.launch.starship;
      return st.maxShipReflights >= PHASE1_SHIP_REFLIGHTS && st.refuelsDone >= PHASE1_ORBITAL_REFUELS
        && s.orbital.metrics.effectiveW >= PHASE1_ORBITAL_COMPUTE_W;
    }
    case 2:
      return s.orbital.metrics.effectiveW >= PHASE2_ORBITAL_COMPUTE_W && s.optimus.perYear >= PHASE2_OPTIMUS_PER_YEAR;
    case 3:
      return moonMassShare(s) >= PHASE3_MOON_MASS_SHARE && playerSpacePowerW(s) >= PHASE3_SPACE_POWER_W;
    case 4:
      return beltSpacePowerW(s) >= PHASE4_SPACE_POWER_W && beltFabDone(s) && beltImportFreeDays(s) >= PHASE4_IMPORT_FREE_DAYS;
    case 5:
      return swarmCapturedW(s) >= PHASE5_CAPTURED_W;
    case 6:
      return brainComputeW(s) >= FINAL_COMPUTE_W && brainChipsWithinLimit(s);
    default:
      return false;
  }
}

/** 每日判定（tick 顺序 11）。达成即进入下一阶段，进入日 = 下一天。 */
export function stepPhases(s: GameState): void {
  if (!phaseComplete(s)) return;
  const next = s.phase.current + 1;
  if (next > MAX_PHASE) return;
  s.phase.current = next;
  s.phase.enteredDay[next] = s.day + 1;
  logEvent(s, 'phase', `进入${phaseName(next)}：${PHASE_LABELS[next]}`, 'good');
  activatePreResearch(s);   // M4-G：预研的节点到了所属阶段，生效并重算一次科技缓存（调度方 R-8 C）
}

/** 某阶段的用时，天；未结束返回 null。 */
export function phaseDurationDays(s: GameState, phase: number): number | null {
  const a = s.phase.enteredDay[phase], b = s.phase.enteredDay[phase + 1];
  return a >= 0 && b !== undefined && b >= 0 ? b - a : null;
}
