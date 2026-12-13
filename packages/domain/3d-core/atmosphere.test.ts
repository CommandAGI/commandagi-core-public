/**
 * The physical sky (atmosphere.ts), held to things outside it: the hydrostatic column optical depths
 * solar.ts derives independently, the ozone column a Dobson count defines, the extraterrestrial
 * illuminance, Krochmann and Seidl's clear-sky diffuse illuminance, and the sky's colour laws (blue
 * away from a low sun, warm toward it, and ozone's part in the first). Each multiple-scattering claim
 * has a single-scattering control that must fail it.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  DOBSON_UNIT_PER_M2,
  LOW_SUN_SKY_FIT,
  STANDARD_AIR_COLUMN,
  angstromFrom,
  aerosolDepth500,
  bandsToXyz,
  buildAtmosphere,
  scatterAlong,
  skyIlluminanceXyz,
  skyFitWeight,
  skyRadiance,
  sunIrradiance,
} from "./atmosphere";
import { aerosolOpticalDepth, rayleighOpticalDepth } from "./solar";

const dir = (azDeg: number, elDeg: number): number[] => {
  const a = (azDeg * Math.PI) / 180, e = (elDeg * Math.PI) / 180;
  return [Math.cos(e) * Math.sin(a), Math.cos(e) * Math.cos(a), Math.sin(e)];
};
const chroma = ([X, Y, Z]: [number, number, number]) => [X / (X + Y + Z), Y / (X + Y + Z)] as const;

// The model alone: its physics is what these hold to things outside it. The low-sun fit has its own tests below.
const atm = buildAtmosphere({}, { skyFit: null });
const single = buildAtmosphere({}, { multipleScattering: false, skyFit: null });

test("the vertical beam is the three column optical depths: hydrostatic Rayleigh, Ångström aerosol, the Dobson count of ozone", () => {
  // 10 nm bands so each band is one bin of the tables; the bin [600, 610) nm holds the Chappuis peak.
  const fine = buildAtmosphere({}, { bandNm: 10, multipleScattering: false });
  const E = sunIrradiance(fine, 0, [0, 0, 1]);
  for (const nm of [405, 455, 555, 605, 705]) {
    const b = fine.nm.findIndex((c) => c === nm);
    assert.ok(b >= 0, `${nm} nm is a band centre`);
    const tauO = OZONE_AT[nm]! * STANDARD_AIR_COLUMN.ozoneDu * DOBSON_UNIT_PER_M2;
    const tau = rayleighOpticalDepth(nm) + aerosolOpticalDepth(nm, STANDARD_AIR_COLUMN.aerosolOpticalDepth500, STANDARD_AIR_COLUMN.angstromAlpha) + tauO;
    const T = E[b]! / fine.solar[b]!;
    // The table integrates the profiles numerically; 0.3 % is its quadrature, not a fit.
    assert.ok(Math.abs(T / Math.exp(-tau) - 1) < 3e-3, `${nm} nm: T ${T.toFixed(5)} against exp(−${tau.toFixed(5)}) = ${Math.exp(-tau).toFixed(5)}`);
  }
});

// Serdyuchenko et al.'s 233 K cross-sections (Bruneton's 10 nm averages) at the bins above, m².
const OZONE_AT: Record<number, number> = { 405: 1.527e-27, 455: 2.316e-26, 555: 3.5e-25, 605: 5.019e-25, 705: 7.455e-26 };

test("the sun above the air delivers the extraterrestrial illuminance (about 133 klx, the visible part of it here)", () => {
  const top = bandsToXyz(atm, atm.solar)[1];
  // Darula, Kittler & Gueymard (2005) give 133.8 klx for the whole spectrum; 380–780 nm holds all but a fraction of a percent of it.
  assert.ok(Math.abs(top / 133_800 - 1) < 0.02, `${top.toFixed(0)} lx`);
});

test("multiple scattering gives the clear sky's diffuse illuminance; single scattering falls short of it", () => {
  // Krochmann & Seidl (1974), the clear-sky diffuse illuminance on level ground: 0.8 + 15.5·√(sin γ) klx.
  for (const el of [30, 60]) {
    const want = 800 + 15_500 * Math.sqrt(Math.sin((el * Math.PI) / 180));
    const got = skyIlluminanceXyz(atm, 0, dir(180, el), 12)[1];
    const one = skyIlluminanceXyz(single, 0, dir(180, el), 12)[1];
    assert.ok(Math.abs(got / want - 1) < 0.1, `sun ${el}°: ${got.toFixed(0)} lx against ${want.toFixed(0)}`);
    assert.ok(one / want < 0.8, `the control: single scattering gives ${one.toFixed(0)} lx, ${((one / want) * 100).toFixed(0)} % of it`);
  }
});

test("at a low sun the sky away from it is blue, toward it warm; ozone is what keeps the high sky blue", () => {
  const sun = dir(240, 1.7);
  const D65x = 0.3127;
  const away = chroma(bandsToXyz(atm, skyRadiance(atm, 786, dir(133, 10), sun)));
  const toward = chroma(bandsToXyz(atm, skyRadiance(atm, 786, dir(240, 3), sun)));
  assert.ok(away[0] < D65x, `away x ${away[0].toFixed(3)}`);
  assert.ok(toward[0] > 0.4, `toward x ${toward[0].toFixed(3)}`);
  const noOzone = buildAtmosphere({ ozoneDu: 0 }, { skyFit: null });
  const zenith = (a: typeof atm) => chroma(bandsToXyz(a, skyRadiance(a, 0, [0, 0, 1], dir(240, 1.7))))[0];
  // The Hulburt effect: without ozone's Chappuis band the twilight zenith turns grey-yellow.
  assert.ok(zenith(atm) + 0.01 < zenith(noOzone), `zenith x ${zenith(atm).toFixed(3)} with ozone, ${zenith(noOzone).toFixed(3)} without`);
});

test("the aerial perspective along a ray grows toward the sky it ends in", () => {
  const sun = dir(200, 25);
  const view = dir(90, 4);
  const stops = [0, 1_000, 10_000, 100_000, 1e7];
  const r = scatterAlong(atm, 500, view, sun, stops);
  const B = atm.bands, n = stops.length;
  const lum = (s: number) => bandsToXyz(atm, r.radiance, n, s)[1];
  for (let s = 1; s < n; s++) {
    assert.ok(lum(s) > lum(s - 1), `in-scatter grows with distance (${s})`);
    for (let b = 0; b < B; b++) assert.ok(r.transmittance[b * n + s]! < r.transmittance[b * n + s - 1]!);
  }
  assert.equal(lum(0), 0);
  // The last stop is past the top of the air: it is the sky in that direction.
  const sky = bandsToXyz(atm, skyRadiance(atm, 500, view, sun))[1];
  assert.ok(Math.abs(lum(n - 1) / sky - 1) < 0.02, `${lum(n - 1).toFixed(0)} against the sky's ${sky.toFixed(0)} cd/m²`);
});

test("a reanalysis's two optical depths give the Ångström exponent and the 500 nm depth", () => {
  const alpha = angstromFrom(0.11, 550, 0.07, 840);
  assert.ok(Math.abs(alpha - Math.log(0.11 / 0.07) / Math.log(840 / 550)) < 1e-12);
  assert.ok(Math.abs(aerosolOpticalDepth(550, aerosolDepth500(0.11, 550, alpha), alpha) - 0.11) < 1e-12);
});

test("the low-sun fit acts only under a low sun: none from A2's 8.9°, all of it at A1's 1.7°, and the same in the sky and the haze", () => {
  const fitted = buildAtmosphere();
  assert.equal(fitted.skyFit, LOW_SUN_SKY_FIT, "the default atmosphere carries the fit");
  assert.equal(skyFitWeight(LOW_SUN_SKY_FIT, (1.7 * Math.PI) / 180), 1);
  assert.ok(skyFitWeight(LOW_SUN_SKY_FIT, (8.9 * Math.PI) / 180) < 1e-12);
  assert.ok(Math.abs(skyFitWeight(LOW_SUN_SKY_FIT, (5.3 * Math.PI) / 180) - 0.5) < 1e-9);
  // Above 8.9° the fitted atmosphere is the model, to the bit, in the sky and along a ray stopped at a surface.
  for (const el of [9, 30, 66]) {
    const sun = dir(240, el), view = dir(133, 12);
    assert.deepEqual(skyRadiance(fitted, 786, view, sun), skyRadiance(atm, 786, view, sun), `sky at a sun ${el}° up`);
    assert.deepEqual(scatterAlong(fitted, 786, dir(133, -3), sun, [5_000]).radiance, scatterAlong(atm, 786, dir(133, -3), sun, [5_000]).radiance);
  }
  // At 1.7° it changes the radiance, and never the transmittance (it corrects light, not the air's depth).
  const sun = dir(242, 1.7);
  const a = scatterAlong(fitted, 786, dir(133, -2), sun, [20_000]), b = scatterAlong(atm, 786, dir(133, -2), sun, [20_000]);
  assert.notDeepEqual(a.radiance, b.radiance);
  assert.deepEqual(a.transmittance, b.transmittance);
});
