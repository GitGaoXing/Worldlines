// spsRate.ts — SPS 年建造量滑杆的刻度：几百 MW 到几 TW 跨了四个数量级，线性滑杆拖不准，所以按对数分档。
// 位置 0 = 不造；位置 1…N = 1 GW/年起、每 PER_DECADE 档涨 10 倍，再吸附到整数件套件（moduleW 的整数倍，由选择器给）。
// 这是界面的刻度，不是游戏性常数；真正生效的数以 setSpsBuildRate 的校验为准。

/** 滑杆最大位置（约 8.9 TW/年，够到几 TW/年的量级）。 */
export const SPS_RATE_MAX_POS = 80;
/** 位置 1 对应的年建造量，W/年。 */
const SPS_RATE_MIN_W = 1e9;
/** 每涨 10 倍用几档。 */
const SPS_RATE_POS_PER_DECADE = 20;

/** 位置 → 年建造量（W/年）：吸附到 moduleW 的整数倍，至少一件。 */
export function spsRateAtPos(pos: number, moduleW: number): number {
  if (!(pos >= 1)) return 0;
  const raw = SPS_RATE_MIN_W * Math.pow(10, (Math.min(SPS_RATE_MAX_POS, Math.round(pos)) - 1) / SPS_RATE_POS_PER_DECADE);
  return Math.max(1, Math.round(raw / moduleW)) * moduleW;
}

/** 年建造量（W/年）→ 最近的位置；0 → 0，超出刻度的夹到两端。 */
export function spsPosOfRate(wPerYear: number): number {
  if (!(wPerYear > 0)) return 0;
  const p = 1 + SPS_RATE_POS_PER_DECADE * Math.log10(wPerYear / SPS_RATE_MIN_W);
  return Math.min(SPS_RATE_MAX_POS, Math.max(1, Math.round(p)));
}
