// phases.ts — 阶段门槛判定（PLAN「六个阶段」）。门槛只看玩家自己造出来的东西，不看世界层的里程碑。
//
// 【所有权】切片 state.phase。已接入阶段一 → 二、二 → 三、三 → 四的判定（M4 地基）；阶段四以后的门槛在 M5 补（数值已在 balance）。
// 读：launch.starship（复飞、加注）、orbital.metrics（在轨有效功率）、optimus.perYear（Optimus 年产）、
//     lunar.moonMassShare / playerSpacePowerW（阶段三：新增在轨质量来自月球的比例、太空功率）。
// M4 地基里 optimus.perYear 和月面的量还是桩（停在初值），所以阶段二、三的判定接上了但不会因它们达标（实现包 C、D 接上后生效）。

import {
  PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS, PHASE2_OPTIMUS_PER_YEAR, PHASE2_ORBITAL_COMPUTE_W,
  PHASE3_MOON_MASS_SHARE, PHASE3_SPACE_POWER_W,
} from '../data/balance';
import { logEvent } from './events';
import { moonMassShare, playerSpacePowerW } from './lunar';
import { activatePreResearch } from './tech';
import type { GameState, InitContext } from './state';

export const PHASE_LABELS = ['', '地球', '近地轨道', '地月空间', '小行星带', '水星与戴森群', '套娃脑'] as const;
export const MAX_PHASE = 6;
/** 门槛已经接入判定的最后一个阶段（阶段一 → 二到三 → 四）。之后的阶段照常显示门槛进度（如果有），但还不会推进（M5 接入）。 */
export const LAST_JUDGED_PHASE = 3;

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
    default: return [];
  }
}

/** 当前阶段的门槛是否全部达成。阶段四以后（M5 起）暂不判定。 */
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
