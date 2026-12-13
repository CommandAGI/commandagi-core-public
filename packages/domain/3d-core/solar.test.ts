/**
 * SOLAR / SKY EVALS — every assertion below is anchored to something that exists OUTSIDE this file.
 *
 * The rule this suite is written under (`CLAUDE.md`, "no toy validation"): a test written from the
 * current output locks the bug in. So the anchors here are, in order of strength:
 *
 *   1. A published worked example — the NREL SPA's own test case (Reda & Andreas, NREL/TP-560-34302),
 *      which states zenith and azimuth to six decimals for a stated place and instant.
 *   2. Measured physical constants — the solar constant, the Rayleigh optical depth Bodhaine et al.
 *      published, the ASTM G173 reference irradiance, the AM1.5 definition.
 *   3. Closed forms this code does not contain — the thin-atmosphere limit L = E·τ·P, Meeus's
 *      sunrise hour-angle formula, the λ⁻⁴ law.
 *   4. Structural laws that must hold at EVERY latitude — due east at the equinox, the sun north of
 *      the zenith in the southern hemisphere.
 *
 * TOLERANCES ARE ARGUED, NEVER TUNED. Where a tolerance appears it is the published accuracy of the
 * algorithm being used (Meeus: 0.01° in solar longitude; Bird & Hulstrom: ~10% broadband), and the
 * comment says so. NO tolerance in this file was loosened to make a test pass. Two assertions DID fail
 * on the first run, and in both the CLAIM was wrong rather than the code — the refraction table's
 * argument convention, and "single scattering means no twilight". Both are rewritten in place as the
 * sharper statement the failure revealed, with the mistake recorded at the assertion, because a claim
 * that was wrong once is exactly what a later reader needs to know.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  ASTM_G173_ATMOSPHERE,
  ASTRONOMICAL_UNIT_M,
  DEFAULT_DELTA_T_S,
  SOLAR_CONSTANT_W_PER_M2,
  SUNRISE_ELEVATION_DEG,
  SUN_EFFECTIVE_TEMPERATURE_K,
  SUN_RADIUS_M,
  STANDARD_PRESSURE_PA,
  absoluteAirMass,
  aerosolOpticalDepth,
  airMass,
  airRefractivity,
  atmosphereScaleHeight,
  atmosphericRefractionDeg,
  clearSkyIrradiance,
  directNormalSpectrum,
  extraterrestrialIrradiance,
  extraterrestrialSpectrum,
  julianDay,
  rayleighCrossSection,
  rayleighOpticalDepth,
  rayleighPhase,
  rayleighScatteringCoefficient,
  skyRadianceSpectrum,
  solarPosition,
  solarPositionForGeoreference,
  sunriseSunset,
  type ClearSkyAtmosphere,
  type SolarObserver,
} from "./solar";
import {
  STEFAN_BOLTZMANN_W_PER_M2_K4,
  componentNuHz,
  totalPowerW,
  wavelengthNm,
  type Spectrum,
} from "./spectrum";

// ── The NREL SPA worked example ─────────────────────────────────────────────────────────────────────
//
// NREL/TP-560-34302 Appendix A / spa_tester.c: 17 October 2003, 12:30:30 local at UTC−7 (= 19:30:30 UT),
// 39.742476° N, 105.1786° W, 1830.14 m, 820 mbar, 11 °C, ΔT = 67 s. The paper publishes:
//   Julian Day  2452930.312847      Earth radius vector  0.9965422974 AU
//   right ascension 202.227408°     declination  −9.31434°
//   topocentric zenith  50.111622°  topocentric azimuth (east of north)  194.340241°

const SPA_INSTANT = new Date(Date.UTC(2003, 9, 17, 19, 30, 30));
const SPA_OBSERVER: SolarObserver = {
  latDeg: 39.742476,
  lonDeg: -105.1786,
  elevationM: 1830.14,
  pressurePa: 82_000,
  temperatureK: 11 + 273.15,
  deltaTSeconds: 67,
};

test("julian day reproduces the SPA's published value for its worked example", () => {
  // The SPA prints six decimals, so the published number itself is only good to ~0.09 s.
  assert.ok(Math.abs(julianDay(SPA_INSTANT) - 2_452_930.312847) < 1e-6);
});

test("solar position matches the NREL SPA worked example to Meeus's published accuracy", () => {
  const p = solarPosition(SPA_OBSERVER, SPA_INSTANT);

  // Meeus ch. 25 states ~0.01° in solar longitude; declination and right ascension inherit it directly.
  assert.ok(
    Math.abs(p.declinationDeg - -9.31434) < 0.01,
    `declination ${p.declinationDeg} vs SPA −9.31434`,
  );
  assert.ok(
    Math.abs(p.rightAscensionDeg - 202.227408) < 0.01,
    `right ascension ${p.rightAscensionDeg} vs SPA 202.227408`,
  );
  // The radius vector is a closed-form ellipse; Meeus quotes it to ~1e-5 AU.
  assert.ok(
    Math.abs(p.sunEarthDistanceAu - 0.9965422974) < 1e-5,
    `R ${p.sunEarthDistanceAu} vs SPA 0.9965422974`,
  );
  // Zenith carries the longitude error projected onto the horizon; azimuth carries it amplified by
  // roughly 1/cos(elevation), which at 39.9° is ~1.3× — hence 0.01 and 0.02, both derived from the
  // same published 0.01°, neither picked after seeing the answer.
  assert.ok(Math.abs(p.zenithDeg - 50.111622) < 0.01, `zenith ${p.zenithDeg} vs SPA 50.111622`);
  assert.ok(
    Math.abs(p.azimuthDeg - 194.340241) < 0.02,
    `azimuth ${p.azimuthDeg} vs SPA 194.340241`,
  );

  // The SPA's own refraction term for this case is 0.016332°; ours uses the identical formula, so
  // agreement here is a check on the pressure/temperature unit conversion, not on the physics.
  assert.ok(Math.abs(p.refractionDeg - 0.016332) < 1e-4);
  // Internal consistency the published table also fixes: zenith = 90 − apparent elevation.
  assert.ok(Math.abs(p.zenithDeg + p.elevationDeg - 90) < 1e-9);
});

test("the ENU direction is a unit vector consistent with the reported angles", () => {
  const p = solarPosition(SPA_OBSERVER, SPA_INSTANT);
  const [e, n, u] = p.directionEnu;
  assert.ok(Math.abs(Math.hypot(e, n, u) - 1) < 1e-12);
  assert.ok(Math.abs(Math.asin(u) * (180 / Math.PI) - p.elevationDeg) < 1e-9);
  // 194.34° is just west of south: the eastward component is negative, the northward component is too.
  assert.ok(e < 0 && n < 0);
});

test("the georeference entry point is the same computation, and refuses a frame it cannot answer in", () => {
  const p = solarPositionForGeoreference(
    {
      datum: "WGS84",
      frame: "ENU",
      origin: { latDeg: 39.742476, lonDeg: -105.1786, heightM: 1830.14 },
      heightDatum: "ellipsoidal",
      extentM: 1000,
    },
    SPA_INSTANT,
    { pressurePa: 82_000, temperatureK: 284.15, deltaTSeconds: 67 },
  );
  assert.ok(Math.abs(p.zenithDeg - 50.111622) < 0.01);
  assert.throws(
    () =>
      solarPositionForGeoreference(
        {
          datum: "WGS84",
          frame: "NED" as never,
          origin: { latDeg: 0, lonDeg: 0, heightM: 0 },
          heightDatum: "ellipsoidal",
          extentM: 1000,
        },
        SPA_INSTANT,
      ),
    /frame/,
  );
});

// ── Structural laws that must hold everywhere ───────────────────────────────────────────────────────

/** Nudge longitude until the reported hour angle equals `targetH`. Linear in longitude, so this is exact. */
function longitudeForHourAngle(latDeg: number, at: Date, targetH: number): number {
  let lon = 0;
  for (let i = 0; i < 6; i++) {
    const h = solarPosition({ latDeg, lonDeg: lon, elevationM: 0 }, at).hourAngleDeg;
    lon = ((((lon - (h - targetH) + 180) % 360) + 360) % 360) - 180;
  }
  return lon;
}

test("at an equinox the sun rises due east and sets due west AT EVERY LATITUDE", () => {
  // March equinox 2024, 03:06 UT (published). At that instant the declination is ~0.001°, so the
  // 6 h-before-noon sun must be on the horizon and exactly east, and this must hold in BOTH
  // hemispheres — a northern-hemisphere sign convention gets the southern rows wrong.
  const equinox = new Date(Date.UTC(2024, 2, 20, 3, 6, 0));
  for (const latDeg of [-60, -33.87, -10, 0, 23.44, 45, 60]) {
    for (const [targetH, expectedAzimuth] of [
      [-90, 90],
      [90, 270],
    ] as const) {
      const lonDeg = longitudeForHourAngle(latDeg, equinox, targetH);
      const p = solarPosition({ latDeg, lonDeg, elevationM: 0 }, equinox);
      assert.ok(
        Math.abs(p.hourAngleDeg - targetH) < 1e-6,
        `hour angle solve failed at ${latDeg}°: ${p.hourAngleDeg}`,
      );
      // The residual declination (0.0008° at this instant) lifts/lowers the horizon crossing by
      // δ/cos(lat), so the bound has to widen with latitude rather than be a flat number.
      assert.ok(
        Math.abs(p.trueElevationDeg) < 0.02 / Math.cos((latDeg * Math.PI) / 180),
        `true elevation at lat ${latDeg}, H=${targetH} was ${p.trueElevationDeg}`,
      );
      assert.ok(
        Math.abs(p.azimuthDeg - expectedAzimuth) < 0.05,
        `azimuth at lat ${latDeg}, H=${targetH} was ${p.azimuthDeg}, expected ${expectedAzimuth}`,
      );
    }
  }
});

test("MUST-FAIL CONTROL: in the southern hemisphere the sun transits NORTH of the zenith", () => {
  // A northern-hemisphere azimuth convention (or a sign slip in the atan2's cos H·sin φ term) puts
  // midday sun in the south everywhere and passes every zenith-angle test ever written.
  // Sydney, December solstice: elevation must be 90 − |φ − δ| = 90 − |−33.87 + 23.44| = 79.57°, and
  // the azimuth must be NORTH (0/360), not south.
  const sydney = { latDeg: -33.8688, lonDeg: 151.2093, elevationM: 0 };
  const day = sunriseSunset(sydney, new Date(Date.UTC(2024, 11, 21, 1, 0, 0)));
  assert.equal(day.kind, "rise-set");
  const noon = solarPosition(sydney, day.kind === "rise-set" ? day.transitUtc : new Date());
  assert.ok(Math.abs(noon.trueElevationDeg - 79.57) < 0.1, `elevation ${noon.trueElevationDeg}`);
  const fromNorth = Math.min(noon.azimuthDeg, 360 - noon.azimuthDeg);
  assert.ok(fromNorth < 2, `southern-hemisphere summer noon azimuth was ${noon.azimuthDeg}°`);

  // And the northern counterpart at the SAME instant, so the two cannot both be satisfied by a
  // constant offset: Tokyo's winter noon sun is due south.
  const tokyo = { latDeg: 35.6762, lonDeg: 139.6503, elevationM: 0 };
  const tokyoDay = sunriseSunset(tokyo, new Date(Date.UTC(2024, 11, 21, 1, 0, 0)));
  assert.equal(tokyoDay.kind, "rise-set");
  const tokyoNoon = solarPosition(
    tokyo,
    tokyoDay.kind === "rise-set" ? tokyoDay.transitUtc : new Date(),
  );
  assert.ok(Math.abs(tokyoNoon.azimuthDeg - 180) < 2, `Tokyo noon azimuth ${tokyoNoon.azimuthDeg}`);
});

test("declination reaches ±the obliquity at the solstices and zero at the equinoxes", () => {
  const at = (y: number, m: number, d: number, h: number) =>
    solarPosition({ latDeg: 0, lonDeg: 0, elevationM: 0 }, new Date(Date.UTC(y, m, d, h)))
      .declinationDeg;
  // The obliquity in 2024 is 23.4366°; the solstice declination equals it by definition.
  assert.ok(Math.abs(at(2024, 5, 20, 21) - 23.4366) < 0.01);
  assert.ok(Math.abs(at(2024, 11, 21, 9) + 23.4366) < 0.01);
  // Published equinox instants (2024): 20 March 03:06 UT and 22 September 12:44 UT.
  assert.ok(Math.abs(at(2024, 2, 20, 3)) < 0.02);
  assert.ok(Math.abs(at(2024, 8, 22, 13)) < 0.02);
});

test("the equation of time reaches its published extremes on the published dates", () => {
  // Published (any modern almanac): about +16m33s in the first days of November and about −14m15s in
  // mid February, with zeros near 15 April, 13 June, 1 September and 25 December. The extremes shift
  // by up to ~15 s across the leap cycle, so the assertions bracket rather than pin them.
  let min = { v: Infinity, day: 0 };
  let max = { v: -Infinity, day: 0 };
  for (let d = 0; d < 366; d++) {
    const at = new Date(Date.UTC(2024, 0, 1, 12) + d * 86_400_000);
    const v = solarPosition({ latDeg: 0, lonDeg: 0, elevationM: 0 }, at).equationOfTimeMin;
    if (v < min.v) min = { v, day: d };
    if (v > max.v) max = { v, day: d };
  }
  const iso = (day: number) =>
    new Date(Date.UTC(2024, 0, 1) + day * 86_400_000).toISOString().slice(5, 10);
  assert.ok(max.v > 16 && max.v < 17, `November maximum was ${max.v} min`);
  assert.ok(min.v < -13.8 && min.v > -14.6, `February minimum was ${min.v} min`);
  assert.ok(
    ["10-30", "10-31", "11-01", "11-02", "11-03", "11-04"].includes(iso(max.day)),
    iso(max.day),
  );
  assert.ok(
    ["02-08", "02-09", "02-10", "02-11", "02-12", "02-13"].includes(iso(min.day)),
    iso(min.day),
  );
});

// ── Distance and the extraterrestrial beam ──────────────────────────────────────────────────────────

test("perihelion and aphelion land on the published dates and distances", () => {
  let near = { r: Infinity, day: 0 };
  let far = { r: -Infinity, day: 0 };
  for (let d = 0; d < 366; d++) {
    const at = new Date(Date.UTC(2024, 0, 1) + d * 86_400_000);
    const r = solarPosition({ latDeg: 0, lonDeg: 0, elevationM: 0 }, at).sunEarthDistanceAu;
    if (r < near.r) near = { r, day: d };
    if (r > far.r) far = { r, day: d };
  }
  // 2024 perihelion 3 January, 0.98330 AU; aphelion 5 July, 1.01671 AU (published).
  assert.ok(Math.abs(near.r - 0.9833) < 5e-5, `perihelion distance ${near.r}`);
  assert.ok(Math.abs(far.r - 1.01671) < 5e-5, `aphelion distance ${far.r}`);
  assert.ok(near.day >= 1 && near.day <= 5, `perihelion on day ${near.day} of 2024`);
  assert.ok(far.day >= 183 && far.day <= 188, `aphelion on day ${far.day} of 2024`);

  // The whole ±3.3% annual irradiance swing follows, and it peaks in the northern winter — the
  // standard proof that seasons are tilt and not distance.
  const bright = extraterrestrialIrradiance(near.r);
  const dim = extraterrestrialIrradiance(far.r);
  assert.ok(Math.abs(bright / SOLAR_CONSTANT_W_PER_M2 - 1.0343) < 0.001);
  assert.ok(Math.abs(dim / SOLAR_CONSTANT_W_PER_M2 - 0.9674) < 0.001);
});

test("the solar constant, the Sun's radius and its effective temperature are one consistent set", () => {
  // Three independently measured numbers: 1361 W/m² (Kopp & Lean, TIM), 6.957e8 m and 5772 K (IAU
  // 2015 B3). Stefan–Boltzmann and the inverse-square law have to tie them together, and this fails
  // if any one of them is transcribed wrong.
  const surfaceExitance = STEFAN_BOLTZMANN_W_PER_M2_K4 * SUN_EFFECTIVE_TEMPERATURE_K ** 4;
  const atOneAu = surfaceExitance * (SUN_RADIUS_M / ASTRONOMICAL_UNIT_M) ** 2;
  assert.ok(
    Math.abs(atOneAu / SOLAR_CONSTANT_W_PER_M2 - 1) < 0.001,
    `blackbody sun gives ${atOneAu} W/m² at 1 AU`,
  );
  assert.equal(extraterrestrialIrradiance(1), SOLAR_CONSTANT_W_PER_M2);
});

test("the extraterrestrial spectrum integrates to the solar constant, and a window carries only its share", () => {
  const full = extraterrestrialSpectrum(1, { loNm: 1, hiNm: 1e7, bands: 256 });
  assert.ok(Math.abs(totalPowerW(full) / SOLAR_CONSTANT_W_PER_M2 - 1) < 0.002);

  // Narrowing the window must REMOVE power, not redistribute it — a normaliser that rescaled to the
  // sampled window would silently report 1361 W/m² of visible light.
  const visible = extraterrestrialSpectrum(1, { loNm: 380, hiNm: 780, bands: 64 });
  const fraction = totalPowerW(visible) / SOLAR_CONSTANT_W_PER_M2;
  assert.ok(fraction > 0.4 && fraction < 0.5, `visible fraction ${fraction}`);

  // Inverse square, exactly.
  assert.ok(
    Math.abs(
      totalPowerW(extraterrestrialSpectrum(2, { bands: 32 })) * 4 -
        totalPowerW(extraterrestrialSpectrum(1, { bands: 32 })),
    ) < 1e-9,
  );
  assert.throws(() => extraterrestrialSpectrum(1, { loNm: 800, hiNm: 400 }), /window/);
});

// ── Air mass ────────────────────────────────────────────────────────────────────────────────────────

test("air mass reproduces its three defining points", () => {
  // Kasten & Young 1989. AM1.5 is DEFINED as sec z = 1.5, i.e. z = 48.1897°; the fit's job is to
  // agree there while not diverging at the horizon the way sec z does.
  assert.ok(Math.abs(airMass(0) - 1) < 1e-3, `AM(0) = ${airMass(0)}`);
  assert.ok(Math.abs(airMass(48.1897) - 1.5) < 5e-3, `AM(48.19) = ${airMass(48.1897)}`);
  assert.ok(Math.abs(airMass(90) - 37.92) < 0.05, `AM(90) = ${airMass(90)}`);
  // At 60° sec z = 2 exactly and the refracted path is barely shorter.
  assert.ok(Math.abs(airMass(60) - 2) < 0.01);
  // At 85° sec z = 11.47 and the true path is 10.3 — the point of using the fit at all.
  assert.ok(airMass(85) < 10.5 && airMass(85) > 10.1);

  // Pressure scaling is what makes mountain sun fierce: 820 mbar is 19% less air overhead.
  assert.ok(Math.abs(absoluteAirMass(0, 82_000) / airMass(0) - 0.8093) < 1e-3);

  assert.throws(() => airMass(91), /below the horizon/);
  assert.throws(() => airMass(-1), /negative/);
});

// ── Refraction ──────────────────────────────────────────────────────────────────────────────────────

test("refraction reproduces the published refraction TABLE, at the argument it is defined on", () => {
  // THIS TEST FAILED FIRST, and the claim was wrong rather than the code — worth recording, because
  // the mistake is the standard one. The published "34 arcmin at the horizon" is the refraction at
  // APPARENT altitude zero; Sæmundsson's formula (which the SPA uses, and which this implements) takes
  // the TRUE altitude, and returns 28.6′ there. Both are correct and they are answers to different
  // questions. The invariant that ties them together is the FIXED POINT: the true elevation whose
  // apparent elevation is zero must sit at −34′, which is the published number, and finding it tests
  // the argument convention that was got wrong.
  let lo = -2;
  let hi = 0;
  for (let i = 0; i < 80; i++) {
    const m = 0.5 * (lo + hi);
    if (m + atmosphericRefractionDeg(m, STANDARD_PRESSURE_PA, 288.15) < 0) lo = m;
    else hi = m;
  }
  const horizonTrue = 0.5 * (lo + hi);
  assert.ok(
    Math.abs(horizonTrue * 60 + 34) < 0.5,
    `sun appears on the horizon when it is truly at ${horizonTrue * 60}′, expected −34′`,
  );
  // The rest of the published refraction table, in arcminutes: 5.3′ at 10°, 2.6′ at 20°, 58″ at 45°.
  // The residual (a few percent at 20–45°) is the fit's own, plus the tables' 10 °C against our 15 °C.
  assert.ok(Math.abs(atmosphericRefractionDeg(10, STANDARD_PRESSURE_PA, 288.15) * 60 - 5.3) < 0.1);
  assert.ok(Math.abs(atmosphericRefractionDeg(20, STANDARD_PRESSURE_PA, 288.15) * 60 - 2.6) < 0.15);
  assert.ok(Math.abs(atmosphericRefractionDeg(45, STANDARD_PRESSURE_PA, 288.15) * 3600 - 58) < 3);
  // Linear in pressure, inverse in absolute temperature.
  assert.ok(
    Math.abs(
      atmosphericRefractionDeg(10, 50_000, 288.15) / atmosphericRefractionDeg(10, 100_000, 288.15) -
        0.5,
    ) < 1e-9,
  );
  // Below the sunrise threshold there is no sun to refract, and the fit diverges there.
  assert.equal(
    atmosphericRefractionDeg(SUNRISE_ELEVATION_DEG - 0.001, STANDARD_PRESSURE_PA, 288.15),
    0,
  );
});

// ── Sunrise / sunset ────────────────────────────────────────────────────────────────────────────────

test("sunrise agrees with Meeus's closed-form hour angle, which this code does not contain", () => {
  // cos H₀ = (sin h₀ − sin φ sin δ) / (cos φ cos δ)  — Meeus 15.1. The bisection finds the crossing
  // numerically; this checks it against the algebra, evaluated with the declination AT the crossing.
  for (const [latDeg, lonDeg] of [
    [39.742476, -105.1786],
    [-33.8688, 151.2093],
    [51.5, -0.13],
    [0, 0],
  ] as const) {
    for (const month of [0, 3, 6, 9]) {
      const day = sunriseSunset(
        { latDeg, lonDeg, elevationM: 0 },
        new Date(Date.UTC(2024, month, 15, 12)),
      );
      assert.equal(day.kind, "rise-set");
      if (day.kind !== "rise-set") continue;
      const p = solarPosition({ latDeg, lonDeg, elevationM: 0 }, day.sunriseUtc);
      const cosH0 =
        (Math.sin((SUNRISE_ELEVATION_DEG * Math.PI) / 180) -
          Math.sin((latDeg * Math.PI) / 180) * Math.sin((p.declinationDeg * Math.PI) / 180)) /
        (Math.cos((latDeg * Math.PI) / 180) * Math.cos((p.declinationDeg * Math.PI) / 180));
      const h0 = (Math.acos(cosH0) * 180) / Math.PI;
      // The only difference between the two is the topocentric parallax (≤ 0.0025°) the closed form
      // omits; near the horizon that maps to a few thousandths of a degree of hour angle.
      assert.ok(
        Math.abs(-p.hourAngleDeg - h0) < 0.02,
        `lat ${latDeg} month ${month}: bisection H=${p.hourAngleDeg}, closed form −${h0}`,
      );
      assert.ok(day.sunriseUtc < day.transitUtc && day.transitUtc < day.sunsetUtc);
    }
  }
});

test("the equator's day is 12 h plus the refraction allowance, all year — not 12 h", () => {
  // A widely published fact and a genuinely surprising one: because "sunrise" is defined at −0.8333°
  // rather than 0°, the equatorial day is about 12 h 07 min every day of the year. An implementation
  // that solved for elevation = 0 would return 12 h 00 m and pass every other test here.
  for (const month of [0, 2, 5, 8, 11]) {
    const day = sunriseSunset(
      { latDeg: 0, lonDeg: 0, elevationM: 0 },
      new Date(Date.UTC(2024, month, 15, 12)),
    );
    assert.equal(day.kind, "rise-set");
    if (day.kind !== "rise-set") continue;
    const minutes = day.dayLengthS / 60;
    assert.ok(
      minutes > 12 * 60 + 6 && minutes < 12 * 60 + 9,
      `equatorial day length ${minutes} min`,
    );
  }
});

test("the polar summer has no sunset and the polar winter has no sunrise", () => {
  const arctic = { latDeg: 80, lonDeg: 0, elevationM: 0 };
  assert.equal(sunriseSunset(arctic, new Date(Date.UTC(2024, 5, 21, 12))).kind, "polar-day");
  assert.equal(sunriseSunset(arctic, new Date(Date.UTC(2024, 11, 21, 12))).kind, "polar-night");
  // And the mirror, at the same instants, in the other hemisphere.
  const antarctic = { latDeg: -80, lonDeg: 0, elevationM: 0 };
  assert.equal(sunriseSunset(antarctic, new Date(Date.UTC(2024, 5, 21, 12))).kind, "polar-night");
  assert.equal(sunriseSunset(antarctic, new Date(Date.UTC(2024, 11, 21, 12))).kind, "polar-day");
});

// ── Rayleigh scattering: the λ⁻⁴ law ────────────────────────────────────────────────────────────────

test("Rayleigh optical depth reproduces Bodhaine et al. (1999)", () => {
  // Bodhaine, Wood, Dutton & Slusser, J. Atmos. Oceanic Technol. 16, 1854 (1999) publish a sea-level
  // Rayleigh optical depth of 0.0973 at 550 nm for 1013.25 mb, and a cross-section of ~4.5e-27 cm².
  const tau550 = rayleighOpticalDepth(550);
  assert.ok(Math.abs(tau550 - 0.0973) / 0.0973 < 0.01, `τ_R(550) = ${tau550}`);
  const sigmaCm2 = rayleighCrossSection(550) * 1e4;
  assert.ok(Math.abs(sigmaCm2 - 4.5e-27) / 4.5e-27 < 0.05, `σ(550) = ${sigmaCm2} cm²`);
  // Published values at the window edges: ~0.3576 at 400 nm, ~0.0360 at 700 nm.
  assert.ok(Math.abs(rayleighOpticalDepth(400) - 0.3576) / 0.3576 < 0.02);
  assert.ok(Math.abs(rayleighOpticalDepth(700) - 0.036) / 0.036 < 0.02);
  // Linear in pressure, because the pressure IS the column density.
  assert.ok(
    Math.abs(rayleighOpticalDepth(550, 50_000) / tau550 - 50_000 / STANDARD_PRESSURE_PA) < 1e-12,
  );
});

test("the scattering law is λ⁻⁴ made STEEPER by the dispersion of air", () => {
  // A model with a fixed refractive index gives exactly (680/440)⁴ = 5.7046. The real ratio is larger,
  // because n itself rises toward the blue; measured here at 5.92. Asserting the LAW (steeper than
  // λ⁻⁴, by a few percent) rather than the number is what makes this a physics test.
  const ratio = rayleighOpticalDepth(440) / rayleighOpticalDepth(680);
  const naive = (680 / 440) ** 4;
  assert.ok(ratio > naive, `ratio ${ratio} should exceed the fixed-index λ⁻⁴ value ${naive}`);
  assert.ok(
    ratio / naive < 1.08,
    `dispersion should add a few percent, not ${(ratio / naive - 1) * 100}%`,
  );

  // And the exponent itself, measured across the visible, is close to −4 and slightly below it.
  const exponent =
    Math.log(rayleighOpticalDepth(400) / rayleighOpticalDepth(700)) / Math.log(700 / 400);
  assert.ok(exponent > 4 && exponent < 4.3, `fitted exponent ${exponent}`);
});

test("the refractivity fit refuses the region where it is fiction", () => {
  // Peck & Reeder is an interpolation of measurements over 185–1700 nm with poles at 86 and 160 nm.
  // `model/optical.ts` already paid for the lesson that a guard on the exact singularity is not a
  // guard on the invalid region — outside the data the fit returns finite, plausible nonsense.
  assert.ok(airRefractivity(550) > 2.7e-4 && airRefractivity(550) < 2.8e-4);
  assert.throws(() => airRefractivity(150), /185/);
  assert.throws(() => airRefractivity(2000), /1700/);
});

test("the derived scale height makes the column integral and the volume coefficient the SAME model", () => {
  // H = RT/(Mg). The usual rendering-paper 8000 m is a pressure scale height at an upper-troposphere
  // temperature and leaves β·H 5% short of τ, so a ray-marched sky and an air-mass beam disagree about
  // how much atmosphere exists. With this H they agree to floating point, which is what lets the two
  // be cross-checked below instead of merely coexisting.
  const H = atmosphereScaleHeight(288.15);
  assert.ok(Math.abs(H - 8436) < 2, `scale height ${H} m`);
  for (const nm of [400, 550, 700]) {
    const beta = rayleighScatteringCoefficient(nm, STANDARD_PRESSURE_PA, 288.15);
    assert.ok(Math.abs((beta * H) / rayleighOpticalDepth(nm) - 1) < 1e-12, `β·H ≠ τ at ${nm} nm`);
  }
  assert.ok(atmosphereScaleHeight(288.15) < atmosphereScaleHeight(300));
});

test("the aerosol law is Ångström, pinned at 500 nm", () => {
  assert.ok(Math.abs(aerosolOpticalDepth(500, 0.084, 1.14) - 0.084) < 1e-12);
  // τ(λ)/τ(500) = (λ/500)^−α, by construction.
  assert.ok(Math.abs(aerosolOpticalDepth(1000, 0.084, 1.14) / 0.084 - Math.pow(2, -1.14)) < 1e-12);
  // α = 0 is grey scattering — the maritime/cloud limit.
  assert.ok(Math.abs(aerosolOpticalDepth(1000, 0.1, 0) - 0.1) < 1e-12);
});

// ── Broadband clear sky ─────────────────────────────────────────────────────────────────────────────

test("Bird & Hulstrom reproduces the ASTM G173 reference direct-normal irradiance", () => {
  // ASTM G173-03 defines the AM1.5 reference spectra; its direct-normal-plus-circumsolar spectrum
  // integrates to 900.1 W/m² under exactly the atmosphere in ASTM_G173_ATMOSPHERE at z = 48.19°.
  // Bird's stated accuracy against the rigorous line-by-line codes is ~10%; part of the residual here
  // is that the ASTM figure includes a circumsolar aureole Bird has no term for.
  const r = clearSkyIrradiance(48.1897, 1, ASTM_G173_ATMOSPHERE);
  assert.ok(
    Math.abs(r.directNormalWPerM2 - 900.1) / 900.1 < 0.05,
    `Bird DNI ${r.directNormalWPerM2} vs ASTM G173 900.1`,
  );
  for (const t of Object.values(r.transmittances)) assert.ok(t > 0 && t <= 1);
  assert.ok(r.globalHorizontalWPerM2 > r.directNormalWPerM2 * Math.cos((48.1897 * Math.PI) / 180));
  assert.ok(
    Math.abs(
      r.globalHorizontalWPerM2 -
        (r.directNormalWPerM2 * Math.cos((48.1897 * Math.PI) / 180) + r.diffuseHorizontalWPerM2),
    ) < 1e-9,
  );
});

test("clear-sky irradiance falls monotonically as the sun descends, and rises with altitude", () => {
  let previous = Infinity;
  for (const z of [0, 20, 40, 60, 75, 85]) {
    const dni = clearSkyIrradiance(z, 1).directNormalWPerM2;
    assert.ok(dni < previous, `DNI at z=${z} was ${dni}, not below ${previous}`);
    previous = dni;
  }
  // Denver's 820 mbar against sea level, sun overhead: thinner column, stronger beam.
  const denver: ClearSkyAtmosphere = { ...ASTM_G173_ATMOSPHERE, pressurePa: 82_000 };
  assert.ok(
    clearSkyIrradiance(0, 1, denver).directNormalWPerM2 >
      clearSkyIrradiance(0, 1).directNormalWPerM2,
  );
});

// ── The spectral beam, and the reddening ────────────────────────────────────────────────────────────

/** The component of `s` whose wavelength is nearest `nm`, and its power. */
function powerNear(s: Spectrum, nm: number): number {
  let best = s.components[0]!;
  let bestGap = Infinity;
  for (const c of s.components) {
    const gap = Math.abs(wavelengthNm(componentNuHz(c)) - nm);
    if (gap < bestGap) {
      bestGap = gap;
      best = c;
    }
  }
  return best.powerW;
}

/** Blue/red power ratio of `s` divided by the same ratio in `reference` — 1 means "unchanged colour". */
function blueRedEnhancement(s: Spectrum, reference: Spectrum): number {
  return (
    powerNear(s, 440) / powerNear(s, 680) / (powerNear(reference, 440) / powerNear(reference, 680))
  );
}

test("the spectral direct beam agrees with the broadband model it does not share a formula with", () => {
  // Rayleigh and aerosol extinction are computed here per frequency and integrated; Bird fits the same
  // two processes with broadband closed forms. The molecular absorption factor IS shared (Bird's, grey
  // — see directNormalSpectrum's doc), so what this compares is the two treatments of scattering.
  for (const z of [0, 30, 48.1897, 70]) {
    const spectral = totalPowerW(directNormalSpectrum(z, 1, ASTM_G173_ATMOSPHERE, { bands: 96 }));
    const broadband = clearSkyIrradiance(z, 1, ASTM_G173_ATMOSPHERE).directNormalWPerM2;
    assert.ok(
      Math.abs(spectral / broadband - 1) < 0.08,
      `z=${z}: spectral ${spectral} vs Bird ${broadband}`,
    );
  }
});

test("MUST-FAIL CONTROL: one Rayleigh coefficient makes the zenith sky BLUE and the horizon sun RED", () => {
  // This is the control the whole design exists for. An implementation that evaluates the atmosphere
  // at a single representative wavelength — or that stores an RGB triple — can be tuned to produce a
  // blue sky OR a red sunset, but not both from the same number, because they are opposite signs of
  // the same λ⁻⁴ dependence: what is scattered OUT of the beam is what is scattered INTO the sky.
  const top = extraterrestrialSpectrum(1, { bands: 24, loNm: 360, hiNm: 830 });

  // (a) The transmitted beam reddens, monotonically, as the path lengthens.
  let previous = Infinity;
  for (const z of [0, 30, 60, 80, 88, 90]) {
    const beam = directNormalSpectrum(z, 1, ASTM_G173_ATMOSPHERE, {
      bands: 24,
      loNm: 360,
      hiNm: 830,
    });
    const enhancement = blueRedEnhancement(beam, top);
    assert.ok(
      enhancement < previous,
      `beam blue/red at z=${z} was ${enhancement}, not below ${previous}`,
    );
    previous = enhancement;
  }
  // At the horizon the blue is gone: 38 air masses of Rayleigh alone is e^−9.2 at 440 nm.
  assert.ok(previous < 0.01, `horizon beam blue/red enhancement was ${previous}, expected < 0.01`);

  // (b) The zenith sky, from the SAME rayleighOpticalDepth, is strongly blue.
  const sunEnu: [number, number, number] = [0, -Math.SQRT1_2, Math.SQRT1_2]; // 45° elevation, due south
  const zenith = skyRadianceSpectrum([0, 0, 1], sunEnu, ASTM_G173_ATMOSPHERE, 1, {
    bands: 24,
    loNm: 360,
    hiNm: 830,
  });
  const skyEnhancement = blueRedEnhancement(zenith, top);
  assert.ok(
    skyEnhancement > 2,
    `zenith sky blue/red enhancement was ${skyEnhancement}, expected > 2`,
  );

  // (c) The two are the same mechanism: their product is bounded well below what either alone implies.
  // A model that hard-coded "sky = blue, sunset = red" as two independent tints has no reason for this
  // to hold, and no reason for (a)'s monotonicity either.
  assert.ok(skyEnhancement * previous < 1);
});

test("in the optically thin limit the ray march reduces to the closed form L = E·τ·P", () => {
  // Single scattering with negligible extinction has an exact answer: every photon scattered once,
  // nothing absorbed, so the radiance is the incident irradiance times the column optical depth times
  // the phase function. That is a closed form this integrator does not contain, evaluated by scaling
  // the atmosphere to 1e-4 of its density (via the pressure, which is what sets the column).
  const thin: ClearSkyAtmosphere = {
    ...ASTM_G173_ATMOSPHERE,
    pressurePa: STANDARD_PRESSURE_PA * 1e-4,
    aerosolOpticalDepth500: 0,
  };
  // Sun overhead, looking up: scattering angle 180°, P = 3/(16π)·2.
  const s = skyRadianceSpectrum([0, 0, 1], [0, 0, 1], thin, 1, {
    bands: 16,
    loNm: 380,
    hiNm: 780,
    viewSamples: 256,
    sunSamples: 64,
  });
  const top = extraterrestrialSpectrum(1, { bands: 16, loNm: 380, hiNm: 780 });
  const phase = rayleighPhase(-1);
  for (let i = 0; i < s.components.length; i++) {
    const nm = wavelengthNm(componentNuHz(s.components[i]!));
    const closed = top.components[i]!.powerW * rayleighOpticalDepth(nm, thin.pressurePa) * phase;
    assert.ok(
      Math.abs(s.components[i]!.powerW / closed - 1) < 2e-3,
      `${nm.toFixed(0)} nm: marched ${s.components[i]!.powerW}, closed form ${closed}`,
    );
  }
});

test("in the thin limit the sky's colour IS the optical-depth ratio, exactly", () => {
  // The same limit, read spectrally: with no extinction the enhancement of blue over red must equal
  // τ(blue)/τ(red) to whatever precision the quadrature has. This is the sharpest available statement
  // that the λ⁻⁴ law is carried structurally rather than approximated.
  const thin: ClearSkyAtmosphere = {
    ...ASTM_G173_ATMOSPHERE,
    pressurePa: STANDARD_PRESSURE_PA * 1e-4,
    aerosolOpticalDepth500: 0,
  };
  const s = skyRadianceSpectrum([0, 0, 1], [0, 0, 1], thin, 1, {
    bands: 24,
    loNm: 360,
    hiNm: 830,
    viewSamples: 256,
    sunSamples: 64,
  });
  const top = extraterrestrialSpectrum(1, { bands: 24, loNm: 360, hiNm: 830 });
  // Use the component wavelengths themselves, so the comparison is not blurred by band midpoints.
  let blue = s.components[0]!;
  let red = s.components[0]!;
  for (const c of s.components) {
    if (
      Math.abs(wavelengthNm(componentNuHz(c)) - 440) <
      Math.abs(wavelengthNm(componentNuHz(blue)) - 440)
    )
      blue = c;
    if (
      Math.abs(wavelengthNm(componentNuHz(c)) - 680) <
      Math.abs(wavelengthNm(componentNuHz(red)) - 680)
    )
      red = c;
  }
  const iBlue = s.components.indexOf(blue);
  const iRed = s.components.indexOf(red);
  const enhancement =
    blue.powerW / red.powerW / (top.components[iBlue]!.powerW / top.components[iRed]!.powerW);
  const tauRatio =
    rayleighOpticalDepth(wavelengthNm(componentNuHz(blue)), thin.pressurePa) /
    rayleighOpticalDepth(wavelengthNm(componentNuHz(red)), thin.pressurePa);
  assert.ok(Math.abs(enhancement / tauRatio - 1) < 2e-3, `${enhancement} vs τ ratio ${tauRatio}`);
});

test("the single-scattering sky recovers most, and knowably not all, of Bird's diffuse irradiance", () => {
  // Integrating this sky over the hemisphere with a cosine weight IS the diffuse horizontal
  // irradiance, so it can be compared with a completely different published model of the same
  // quantity. It must come out LOW and by a stated amount: single scattering omits the second and
  // higher orders and the ground-reflected term, which for a clear sky is roughly a third.
  const sunZenith = 48.1897;
  const sunElevation = ((90 - sunZenith) * Math.PI) / 180;
  const sun: [number, number, number] = [0, -Math.cos(sunElevation), Math.sin(sunElevation)];
  const nTheta = 12;
  const nPhi = 24;
  let dhi = 0;
  for (let i = 0; i < nTheta; i++) {
    const theta = ((i + 0.5) / nTheta) * (Math.PI / 2);
    for (let j = 0; j < nPhi; j++) {
      const phi = ((j + 0.5) / nPhi) * 2 * Math.PI;
      const view: [number, number, number] = [
        Math.sin(theta) * Math.sin(phi),
        Math.sin(theta) * Math.cos(phi),
        Math.cos(theta),
      ];
      const radiance = totalPowerW(
        skyRadianceSpectrum(view, sun, ASTM_G173_ATMOSPHERE, 1, {
          bands: 16,
          loNm: 300,
          hiNm: 1600,
          viewSamples: 24,
          sunSamples: 8,
        }),
      );
      dhi +=
        radiance *
        Math.cos(theta) *
        Math.sin(theta) *
        (Math.PI / 2 / nTheta) *
        ((2 * Math.PI) / nPhi);
    }
  }
  const bird = clearSkyIrradiance(sunZenith, 1, ASTM_G173_ATMOSPHERE).diffuseHorizontalWPerM2;
  const ratio = dhi / bird;
  assert.ok(
    ratio > 0.4 && ratio < 1.0,
    `single-scatter DHI ${dhi} W/m² is ${ratio}× Bird's ${bird}`,
  );
});

test("the sky brightens with the sun and goes dark when the sun sets", () => {
  const up: [number, number, number] = [0, 0, 1];
  const at = (elevationDeg: number) => {
    const e = (elevationDeg * Math.PI) / 180;
    return totalPowerW(
      skyRadianceSpectrum(up, [0, -Math.cos(e), Math.sin(e)], ASTM_G173_ATMOSPHERE, 1, {
        bands: 12,
        viewSamples: 32,
        sunSamples: 12,
      }),
    );
  };
  assert.ok(at(10) < at(30));
  assert.ok(at(30) < at(60));

  // THIS ASSERTION ALSO FAILED FIRST, and again the claim was wrong. "Single scattering means no
  // twilight" is too strong: the horizon dips 9° at the 80 km top of the atmosphere, so with the sun
  // 5° down the upper column is still in sunlight and scatters — civil twilight IS a first-order
  // effect and the model produces it, 120× dimmer than daylight rather than absent.
  assert.ok(at(-5) > 0, "civil twilight is first-order and must not be zero");
  assert.ok(at(-5) < at(10) / 50, `sun 5° down gave ${at(-5)} against ${at(10)} at 10° up`);

  // What IS absent, and what this pins so the limit cannot quietly change: below about −9° the whole
  // modelled column is in the planet's shadow and this returns EXACTLY zero, where the real sky stays
  // lit through nautical and astronomical twilight on multiply-scattered light. The zero is the
  // model's stated boundary, not a result.
  assert.equal(at(-12), 0);
  assert.equal(at(-18), 0);

  // The sky is not the sun: zenith radiance is orders of magnitude below the beam's irradiance.
  assert.ok(at(45) < clearSkyIrradiance(45, 1).directNormalWPerM2);
});

test("the sky model refuses the questions it cannot answer", () => {
  assert.throws(
    () => skyRadianceSpectrum([0, 0, -1], [0, 0, 1], ASTM_G173_ATMOSPHERE),
    /below the local horizon/,
  );
  assert.throws(() => skyRadianceSpectrum([0, 0, 0], [0, 0, 1], ASTM_G173_ATMOSPHERE), /non-zero/);
});

// ── Input validation ────────────────────────────────────────────────────────────────────────────────

test("bad inputs fail loudly rather than returning a plausible sun", () => {
  const at = new Date(Date.UTC(2024, 5, 21, 12));
  assert.throws(() => solarPosition({ latDeg: 95, lonDeg: 0, elevationM: 0 }, at), /latitude/);
  assert.throws(() => solarPosition({ latDeg: 0, lonDeg: 200, elevationM: 0 }, at), /longitude/);
  assert.throws(() => solarPosition({ latDeg: 0, lonDeg: 0, elevationM: NaN }, at), /height/);
  assert.throws(
    () => solarPosition({ latDeg: 0, lonDeg: 0, elevationM: 0, temperatureK: 0 }, at),
    /absolute zero/,
  );
  assert.throws(
    () => solarPosition({ latDeg: 0, lonDeg: 0, elevationM: 0 }, new Date(NaN)),
    /Date/,
  );
  assert.throws(() => extraterrestrialIrradiance(0), /positive/);
  assert.equal(DEFAULT_DELTA_T_S, 69);
});
