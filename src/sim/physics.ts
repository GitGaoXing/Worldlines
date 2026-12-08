/**
 * Physics module: pure functions in SI units, no dependencies.
 * Only universal / astronomical constants live here; engineering numbers
 * (learning rates, kg/m^2, W/kg, costs) come in as function arguments.
 */

// ---------------------------------------------------------------- constants

/** Solar constant at 1 AU, W/m^2 (PLAN.md 核心循环与资源模型, 关键公式). */
export const SOLAR_CONSTANT_W_M2 = 1361;
/** Stefan-Boltzmann constant, W/(m^2 K^4) (CODATA). */
export const STEFAN_BOLTZMANN = 5.670374419e-8;
/** Boltzmann constant, J/K (CODATA). */
export const BOLTZMANN = 1.380649e-23;
/** Solar luminosity, W (START_2027.md 物理与工程常数: 太阳光度, NASA; IAU nominal 3.828e26). */
export const SOLAR_LUMINOSITY_W = 3.828e26;
/** Astronomical unit, m (IAU 2012). */
export const AU_M = 1.495978707e11;
/** Speed of light in vacuum, m/s (CODATA, exact). */
export const SPEED_OF_LIGHT_M_S = 299_792_458;
/** Mercury mass, kg (START_2027.md 物理与工程常数: 水星, NASA). */
export const MERCURY_MASS_KG = 3.3e23;
/** Mercury semi-major axis, AU (START_2027.md 物理与工程常数: 水星, NASA). */
export const MERCURY_SEMI_MAJOR_AXIS_AU = 0.387;
/** Mercury escape velocity, m/s (4.25 km/s; START_2027.md 物理与工程常数: 水星, NASA). */
export const MERCURY_ESCAPE_VELOCITY_M_S = 4250;
/** Earth-Moon mean distance, m (IAU / NASA lunar fact sheet). */
export const EARTH_MOON_DISTANCE_M = 3.844e8;
/** 小行星带的代表半径，AU（M5 设计 6.1、6.3：主带中心约 2.7 AU；阶段四舰队的工作距离）。 */
export const ASTEROID_BELT_CENTER_AU = 2.7;
/** 小行星带总质量，kg（EPM2017：(4.008 ± 0.029)×10⁻⁴ 个地球质量，3σ；Pitjeva & Pitjev 2018，arXiv 1811.05191，摘要页核实；地球质量 5.9722×10²⁴ kg）。 */
export const ASTEROID_BELT_MASS_KG = 2.39e21;
/** 火星质量，kg（0.64169×10²⁴ kg；NASA NSSDC 火星数据页 https://nssdc.gsfc.nasa.gov/planetary/factsheet/marsfact.html，2025-05-19 更新，M5 R5 核实）。 */
export const MARS_MASS_KG = 6.4169e23;
/** 金星质量，kg（4.8673×10²⁴ kg；NASA NSSDC 金星数据页 https://nssdc.gsfc.nasa.gov/planetary/factsheet/venusfact.html，2024-01-11 更新，M5 R5 核实）。 */
export const VENUS_MASS_KG = 4.8673e24;
/** 火星逃逸速度，m/s（5.03 km/s；NASA NSSDC 火星数据页，M5 R5 核实）。 */
export const MARS_ESCAPE_VELOCITY_M_S = 5030;
/** 金星逃逸速度，m/s（10.36 km/s；NASA NSSDC 金星数据页，M5 R5 核实）。 */
export const VENUS_ESCAPE_VELOCITY_M_S = 10360;

// ------------------------------------------------------------------- power

/** Solar flux at a heliocentric distance, W/m^2. @param distanceAU distance from the Sun in AU. */
export function solarFluxWm2(distanceAU: number): number {
  return SOLAR_CONSTANT_W_M2 / (distanceAU * distanceAU);
}

/**
 * Electrical power from a solar array, W = A*S*eta/r^2.
 * @param panelAreaM2 panel area, m^2
 * @param efficiency conversion efficiency, 0..1
 * @param distanceAU distance from the Sun, AU
 */
export function solarPowerW(panelAreaM2: number, efficiency: number, distanceAU: number): number {
  return panelAreaM2 * efficiency * solarFluxWm2(distanceAU);
}

// -------------------------------------------------------------------- heat

/**
 * Heat a double-sided radiator plate can reject, W = 2*eps*sigma*T^4*A.
 * @param areaM2 area of ONE face, m^2
 * @param emissivity 0..1
 * @param tempK plate temperature, K
 */
export function radiatorCapacityW(areaM2: number, emissivity: number, tempK: number): number {
  return 2 * emissivity * STEFAN_BOLTZMANN * tempK ** 4 * areaM2;
}

/**
 * Plate temperature needed to reject a given power (inverse of radiatorCapacityW), K.
 * @param powerW heat to reject, W
 * @param areaM2 area of ONE face, m^2
 * @param emissivity 0..1
 */
export function radiatorTempK(powerW: number, areaM2: number, emissivity: number): number {
  return (powerW / (2 * emissivity * STEFAN_BOLTZMANN * areaM2)) ** 0.25;
}

/**
 * Equilibrium temperature of a flat plate facing the Sun: absorbs on one face,
 * radiates from both, T = (alpha*S / (2*eps*sigma*r^2))^(1/4), K.
 * @param distanceAU distance from the Sun, AU
 * @param absorptivity solar absorptivity alpha, 0..1
 * @param emissivity thermal emissivity eps, 0..1
 */
export function plateEquilibriumTempK(distanceAU: number, absorptivity: number, emissivity: number): number {
  return ((absorptivity * solarFluxWm2(distanceAU)) / (2 * emissivity * STEFAN_BOLTZMANN)) ** 0.25;
}

// ----------------------------------------------------------------- compute

/** Which of the three limits is the bottleneck. */
export type Constraint = 'power' | 'heat' | 'chips';

/**
 * Compute throughput, FLOP/s = min(solarW, radiatorW, chipW) * flopsPerJoule.
 * @param solarW available electrical power, W
 * @param radiatorW heat rejection capacity, W
 * @param chipW installed chip rated power, W
 * @param flopsPerJoule chip efficiency, FLOP/J
 */
export function computeFlops(solarW: number, radiatorW: number, chipW: number, flopsPerJoule: number): number {
  return Math.min(solarW, radiatorW, chipW) * flopsPerJoule;
}

/**
 * Name the binding (smallest) constraint. Tie-break: on equal values the
 * priority is 'power' > 'heat' > 'chips' (the first of that list wins).
 */
export function bindingConstraint(solarW: number, radiatorW: number, chipW: number): Constraint {
  const m = Math.min(solarW, radiatorW, chipW);
  if (solarW === m) return 'power';
  if (radiatorW === m) return 'heat';
  return 'chips';
}

// ------------------------------------------------------------------- costs

/** Wright's law exponent b = -log2(1 - LR). @param learningRate cost drop per doubling, 0..1 */
export function wrightExponent(learningRate: number): number {
  return -Math.log2(1 - learningRate);
}

/**
 * Wright's law unit cost c(n) = c1 * n^(-b).
 * @param firstUnitCost cost of unit 1 (any currency)
 * @param cumulativeUnits cumulative production n (>= 1)
 * @param learningRate cost drop per doubling, 0..1
 */
export function wrightCost(firstUnitCost: number, cumulativeUnits: number, learningRate: number): number {
  return firstUnitCost * cumulativeUnits ** -wrightExponent(learningRate);
}

/** Inputs of {@link launchCostPerKg}; all costs per flight in USD. */
export interface LaunchCostParams {
  /** Vehicle price, USD. */
  vehicleCost: number;
  /** Number of flights the vehicle flies (N >= 1). */
  reuses: number;
  /** Refurbishment cost per flight, USD. */
  refurbCost: number;
  /** Propellant cost per flight, USD. */
  propellantCost: number;
  /** Operations cost per flight, USD. */
  opsCost: number;
  /** Payload per flight, kg. */
  payloadKg: number;
}

/** Cost to orbit, USD/kg = (vehicle/N + refurb + propellant + ops) / payload. */
export function launchCostPerKg(p: LaunchCostParams): number {
  return (p.vehicleCost / p.reuses + p.refurbCost + p.propellantCost + p.opsCost) / p.payloadKg;
}

/** Inputs of {@link orbitalComputeCostPerW}. */
export interface OrbitalComputeCostParams {
  /** Chip cost, USD per W of rated power. */
  chipCostPerW: number;
  /** Satellite bus (panels, radiators, structure) cost, USD per W. */
  busCostPerW: number;
  /** Launch cost, USD/kg. */
  launchCostPerKg: number;
  /** Whole-satellite specific power, W/kg. */
  specificPowerWPerKg: number;
}

/** Orbital compute cost, USD/W = chip + bus + launch / specific power. */
export function orbitalComputeCostPerW(p: OrbitalComputeCostParams): number {
  return p.chipCostPerW + p.busCostPerW + p.launchCostPerKg / p.specificPowerWPerKg;
}

// -------------------------------------------------------------- Kardashev

/** Kardashev index K = (log10 P - 6) / 10. @param powerW power, W */
export function kardashev(powerW: number): number {
  return (Math.log10(powerW) - 6) / 10;
}

/** Inverse of {@link kardashev}: power in W for index K. */
export function kardashevPowerW(k: number): number {
  return 10 ** (10 * k + 6);
}

// ------------------------------------------------------------- information

/** Landauer limit, J per erased bit = k_B*T*ln2. @param tempK temperature, K */
export function landauerJPerBit(tempK: number): number {
  return BOLTZMANN * tempK * Math.LN2;
}

// ------------------------------------------------------------------- Dyson

/** Area of a spherical shell, m^2 = 4*pi*r^2. @param distanceAU shell radius, AU */
export function shellAreaM2(distanceAU: number): number {
  const r = distanceAU * AU_M;
  return 4 * Math.PI * r * r;
}

/**
 * 只向外辐射的整壳（或部分壳）的平衡温度，K：T = (L / (4π r² ε σ))^¼（M5 设计 8.1：吸收的阳光全部从外表面辐射；与覆盖份额无关）。
 * @param distanceAU 壳的半径，AU
 * @param emissivity 外表面发射率 ε，0..1
 */
export function shellTempK(distanceAU: number, emissivity: number): number {
  const r = distanceAU * AU_M;
  return (SOLAR_LUMINOSITY_W / (4 * Math.PI * r * r * emissivity * STEFAN_BOLTZMANN)) ** 0.25;
}

/** {@link shellTempK} 的反函数：平衡温度为 tempK 的壳的半径，AU = √(L / (4π ε σ T⁴)) / AU。 */
export function shellRadiusAu(tempK: number, emissivity: number): number {
  return Math.sqrt(SOLAR_LUMINOSITY_W / (4 * Math.PI * emissivity * STEFAN_BOLTZMANN * tempK ** 4)) / AU_M;
}

/** 单面辐射掉 powerW 所需的面积，m² = P / (ε σ T⁴)（M5 设计 8.1：计算层第 1 层的辐射面积）。 */
export function radiatingAreaM2(powerW: number, tempK: number, emissivity: number): number {
  return powerW / (emissivity * STEFAN_BOLTZMANN * tempK ** 4);
}

/**
 * Mass of a swarm covering part of a shell, kg.
 * @param coverageFraction fraction of the shell covered, 0..1
 * @param distanceAU shell radius, AU
 * @param arealDensityKgM2 collector areal density, kg/m^2
 */
export function swarmMassKg(coverageFraction: number, distanceAU: number, arealDensityKgM2: number): number {
  return coverageFraction * shellAreaM2(distanceAU) * arealDensityKgM2;
}

// -------------------------------------------------------------------- misc

/** Number of doublings from `from` to `to` = log2(to/from). */
export function doublings(from: number, to: number): number {
  return Math.log2(to / from);
}

/** One-way light travel time, s. @param distanceM distance, m */
export function lightDelaySeconds(distanceM: number): number {
  return distanceM / SPEED_OF_LIGHT_M_S;
}

// --------------------------------------------------------------- transfers

/**
 * 两条共面圆轨道之间霍曼转移的飞行时间（转移椭圆周期的一半），年 = 0.5 × ((a1 + a2) / 2)^1.5（开普勒第三定律，半长轴用 AU、周期用恒星年；
 * 忽略行星质量）。1 AU → 2.7 AU 约 1.26 年（M5 设计 6.1）。
 */
export function hohmannHalfPeriodYears(a1Au: number, a2Au: number): number {
  return 0.5 * ((a1Au + a2Au) / 2) ** 1.5;
}

/**
 * 同上，换成天：年数 × daysPerYear。游戏日历一年 364 天（balance.DAYS_PER_YEAR），本文件不依赖 balance，所以由调用方传进来
 * （1 → 2.7 AU 在 364 天的日历上约 458 天）。
 */
export function hohmannHalfPeriodDays(a1Au: number, a2Au: number, daysPerYear: number): number {
  return hohmannHalfPeriodYears(a1Au, a2Au) * daysPerYear;
}

// -------------------------------------------------------------------- Moon

/** 地月往返光行时，s：2 × 384,400 km / c ≈ 2.565 s（M4 设计 6.4：月面遥操作的时延下限）。 */
export const LUNAR_ROUND_TRIP_S = 2 * lightDelaySeconds(EARTH_MOON_DISTANCE_M);

/** 朔望月（月面一个昼夜），天：29.530588（NASA lunar fact sheet）。赤道一带昼、夜各约 14.77 天（M4 设计 6.5）。 */
export const LUNAR_SYNODIC_PERIOD_DAYS = 29.530588;

// --------------------------------------------------------------------- GEO

/** 地球引力常数 GM，m³/s²：0.39860 × 10⁶ km³/s²（NASA Earth fact sheet，https://nssdc.gsfc.nasa.gov/planetary/factsheet/earthfact.html）。 */
export const EARTH_GM_M3_S2 = 3.986e14;
/** 恒星日（地球自转一周），s：23.9345 h（NASA Earth fact sheet，同上）。 */
export const SIDEREAL_DAY_S = 23.9345 * 3600;
/** 地球静止轨道半径，m：r = (GM · (T / 2π)²)^(1/3)，T 为恒星日（约 42,164 km）。M4-L：SPS 放在这里。 */
export const GEO_RADIUS_M = Math.cbrt(EARTH_GM_M3_S2 * (SIDEREAL_DAY_S / (2 * Math.PI)) ** 2);
/** 地球静止轨道一圈的长度，m（约 264,900 km；M4-L：GEO 槽位数 = 圆周 / SPS 间距）。 */
export const GEO_RING_CIRCUMFERENCE_M = 2 * Math.PI * GEO_RADIUS_M;
