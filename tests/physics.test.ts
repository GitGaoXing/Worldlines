import { describe, expect, it } from 'vitest';
import {
  AU_M,
  EARTH_MOON_DISTANCE_M,
  MERCURY_MASS_KG,
  MERCURY_SEMI_MAJOR_AXIS_AU,
  SOLAR_LUMINOSITY_W,
  bindingConstraint,
  computeFlops,
  doublings,
  kardashev,
  kardashevPowerW,
  landauerJPerBit,
  launchCostPerKg,
  lightDelaySeconds,
  orbitalComputeCostPerW,
  plateEquilibriumTempK,
  radiatorCapacityW,
  radiatorTempK,
  shellAreaM2,
  solarFluxWm2,
  solarPowerW,
  swarmMassKg,
  wrightCost,
  wrightExponent,
} from '../src/sim/physics';

/** Assert relative error below `rel`. */
function near(actual: number, expected: number, rel: number): void {
  expect(Math.abs(actual - expected) / Math.abs(expected)).toBeLessThan(rel);
}

describe('solar', () => {
  it('power = A*S*eta/r^2', () => {
    near(solarPowerW(100, 0.2, 1), 27220, 1e-12);
    near(solarPowerW(100, 0.2, 2), 6805, 1e-12);
  });
  it('flux at 2.7 AU is 1/7.29 of 1 AU', () => {
    near(solarFluxWm2(2.7) / solarFluxWm2(1), 1 / 7.29, 1e-12);
  });
  it('flux at Mercury ~ 9,087 W/m2 (doc quotes 9,083)', () => {
    near(solarFluxWm2(MERCURY_SEMI_MAJOR_AXIS_AU), 9087, 1e-3);
    // doc value 9,083 is within 0.05% of the computed one
    near(solarFluxWm2(MERCURY_SEMI_MAJOR_AXIS_AU), 9083, 1e-3);
  });
});

describe('radiator', () => {
  it('300 K and 350 K, eps 0.9, double-sided, per m2', () => {
    near(radiatorCapacityW(1, 0.9, 300), 826.7, 1e-3);
    near(radiatorCapacityW(1, 0.9, 350), 1531.5, 1e-3);
  });
  it('AI1 satellite: 160 m2 shedding 175 kW and 210 kW', () => {
    near(radiatorTempK(175e3, 160, 0.9), 321.8, 1e-3);
    near(radiatorTempK(210e3, 160, 0.9), 336.8, 1e-3);
  });
  it('inverse round-trips', () => {
    near(radiatorTempK(radiatorCapacityW(37, 0.85, 311), 37, 0.85), 311, 1e-12);
  });
});

describe('compute', () => {
  it('picks the minimum', () => {
    expect(computeFlops(5, 3, 7, 10)).toBe(30);
    expect(computeFlops(2, 3, 7, 10)).toBe(20);
    expect(computeFlops(5, 6, 4, 10)).toBe(40);
  });
  it('names the binding constraint', () => {
    expect(bindingConstraint(1, 2, 3)).toBe('power');
    expect(bindingConstraint(2, 1, 3)).toBe('heat');
    expect(bindingConstraint(3, 2, 1)).toBe('chips');
  });
  it('tie-break: power > heat > chips', () => {
    expect(bindingConstraint(1, 1, 1)).toBe('power');
    expect(bindingConstraint(1, 1, 5)).toBe('power');
    expect(bindingConstraint(5, 1, 1)).toBe('heat');
    expect(bindingConstraint(1, 5, 1)).toBe('power');
  });
});

describe('Wright law', () => {
  it('LR 20% -> b = 0.3219', () => {
    near(wrightExponent(0.2), 0.3219, 1e-4);
  });
  it('doubling cumulative output cuts cost by exactly LR', () => {
    for (const lr of [0.06, 0.2, 0.21, 0.27]) {
      near(wrightCost(100, 2000, lr) / wrightCost(100, 1000, lr), 1 - lr, 1e-12);
    }
    expect(wrightCost(100, 1, 0.2)).toBe(100);
  });
});

describe('launch cost', () => {
  // Payload 1000 kg; vehicle $500/kg of payload = $500,000; refurb+ops $2/kg;
  // propellant $8/kg. Matches two of the three START_2027.md anchors.
  // The third anchor ("currently ~ $1,000/kg at 6 flights a year") needs a
  // flight-rate-dependent fixed-cost term that the economy module will add in
  // a later milestone; it is deliberately not modelled here.
  const base = {
    vehicleCost: 500_000,
    refurbCost: 1_000,
    opsCost: 1_000,
    propellantCost: 8_000,
    payloadKg: 1_000,
  };
  it('10 reuses -> $60/kg', () => {
    near(launchCostPerKg({ ...base, reuses: 10 }), 60, 1e-12);
  });
  it('100 reuses -> $15/kg', () => {
    near(launchCostPerKg({ ...base, reuses: 100 }), 15, 1e-12);
  });
});

describe('orbital compute cost', () => {
  const launchTerm = (perKg: number) =>
    orbitalComputeCostPerW({ chipCostPerW: 0, busCostPerW: 0, launchCostPerKg: perKg, specificPowerWPerKg: 60 });
  it('launch amortisation at 60 W/kg', () => {
    near(launchTerm(1000), 16.7, 3e-3);
    near(launchTerm(200), 3.33, 2e-3);
    near(launchTerm(60), 1.0, 1e-12);
  });
  it('adds chip and bus terms', () => {
    near(
      orbitalComputeCostPerW({ chipCostPerW: 2, busCostPerW: 3, launchCostPerKg: 60, specificPowerWPerKg: 60 }),
      6,
      1e-12,
    );
  });
});

describe('Kardashev', () => {
  it('quoted values', () => {
    near(kardashev(19e12), 0.728, 1e-3);
    near(kardashev(1e16), 1.0, 1e-12);
    near(kardashev(1e26), 2.0, 1e-12);
    near(kardashev(SOLAR_LUMINOSITY_W), 2.058, 1e-3);
  });
  it('inverse round-trips', () => {
    near(kardashevPowerW(1), 1e16, 1e-12);
    near(kardashevPowerW(2), 1e26, 1e-12);
    near(kardashevPowerW(kardashev(19e12)), 19e12, 1e-12);
    near(kardashevPowerW(kardashev(SOLAR_LUMINOSITY_W)), SOLAR_LUMINOSITY_W, 1e-12);
  });
});

describe('plate equilibrium', () => {
  it('alpha 1, eps 0.9', () => {
    near(plateEquilibriumTempK(0.387, 1, 0.9), 546, 2e-3);
    near(plateEquilibriumTempK(0.387, 1, 0.9), 550, 1e-2); // doc "about 550 K"
    near(plateEquilibriumTempK(1, 1, 0.9), 340, 2e-3);
  });
});

describe('Dyson numbers', () => {
  it('shell area at 1 AU is 4*pi*AU^2', () => {
    near(shellAreaM2(1), 4 * Math.PI * AU_M * AU_M, 1e-12);
  });
  it('10% at 0.387 AU, 1 kg/m2 ~ 4.2e21 kg ~ 1.3% of Mercury', () => {
    const m = swarmMassKg(0.1, 0.387, 1);
    near(m, 4.2e21, 5e-3);
    near(m / MERCURY_MASS_KG, 0.013, 2e-2);
  });
  it('full shell at 1 AU, 1 kg/m2 ~ 2.8e23 kg', () => {
    near(swarmMassKg(1, 1, 1), 2.8e23, 5e-3);
  });
  it('doublings from 1e16 W to 3.828e25 W ~ 31.8', () => {
    near(doublings(1e16, 3.828e25), 31.8, 2e-3);
  });
});

describe('misc', () => {
  it('Earth-Moon light delay ~ 1.28 s', () => {
    near(lightDelaySeconds(EARTH_MOON_DISTANCE_M), 1.28, 4e-3);
  });
  it('Landauer at 300 K = 2.87e-21 J', () => {
    near(landauerJPerBit(300), 2.87e-21, 1e-3);
  });
});
