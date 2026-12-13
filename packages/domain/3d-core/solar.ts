/**
 * THE SUN AND THE SKY — where the light outdoors comes from, DERIVED from where and when the world is.
 *
 * ── WHY NOBODY TYPES A SUN DIRECTION ────────────────────────────────────────────────────────────────
 *
 * This module exists to make one field impossible: `sunDirection: [x, y, z]`. A georeferenced document
 * already says WHERE it is (`ThreeDEnvironment.georeference`) and can say WHEN it is
 * (`ThreeDEnvironment.solar.instantUtc`); a place and an instant determine the sun completely, to four
 * decimal places, by an algorithm anyone can check. A typed sun direction is a second source of truth
 * for a derivable fact, and a derived fact that is typed is a fact that can be wrong.
 *
 * That is not a new law here — it is exactly the argument `sim/geodesy.ts` makes for gravity, and this
 * module is the same law applied to the other thing a location determines. `[0, 0, -9.81]` is a
 * fallback wearing the costume of a constant, and so is a hand-placed sun at 45°.
 *
 * ── WHICH ALGORITHM, AND HOW ACCURATE ───────────────────────────────────────────────────────────────
 *
 * Solar position is Meeus, *Astronomical Algorithms* 2nd ed. — ch. 25 (low-accuracy solar coordinates),
 * ch. 12 (sidereal time), ch. 13 (equatorial → horizontal), ch. 40 (parallax), plus the Bennett
 * refraction form the NREL SPA uses (Reda & Andreas, NREL/TP-560-34302, eq. 42). This is the algorithm
 * behind the NOAA Solar Calculator; Meeus states the solar longitude is good to about **0.01°**.
 *
 * NOT the full NREL SPA, which is a factor of ten better (±0.0003° over ±2000 years) and is roughly
 * 250 rows of VSOP87 and nutation coefficients. The honest reason is that transcribing 250 published
 * coefficients is a transcription-error surface with no cheap test — a single wrong digit produces a
 * plausible answer a fraction of a degree off, which is the shape of wrong this codebase keeps finding
 * (see the Sellmeier pole guard in `model/optical.ts`). Meeus's twelve coefficients can be read and
 * checked. 0.01° is 36 arcsec, ~1/50th of the sun's own diameter; shadows, irradiance and sky colour
 * cannot tell the difference, and anything that could (a heliostat, an eclipse) needs the real SPA and
 * should say so rather than trust this.
 *
 * MEASURED against the SPA's own published worked example (2003-10-17 19:30:30 UT, 39.742476°N,
 * 105.1786°W, 1830.14 m, 820 mbar, 11 °C, ΔT = 67 s): this module returns zenith 50.11256° against the
 * SPA's 50.111622° and azimuth 194.33469° against 194.340241° — 3.4 and 20 arcsec. `solar.test.ts`
 * asserts that, and the tolerances there are Meeus's published accuracy, not a number tuned to pass.
 *
 * ── WHAT IT CANNOT TELL YOU ─────────────────────────────────────────────────────────────────────────
 *
 * - **Refraction below about 5° elevation is not predictable.** The Bennett form is a fit to a standard
 *   atmosphere; the real horizon refraction swings by tenths of a degree with the low-level temperature
 *   profile, which is why the sun visibly deforms at sunset. Sunrise/sunset times from any algorithm
 *   are good to ~1 minute at mid latitudes and much worse near the poles, and no tolerance here can fix
 *   that because the input is unknowable.
 * - **The horizon is the ellipsoid's, not the terrain's.** {@link sunriseSunset} answers "when does the
 *   sun cross −0.8333°", not "when does it clear that ridge". Terrain occlusion is a scene question and
 *   belongs to the optics solver's shadow ray, not here.
 * - **UT1 ≈ UTC.** A JS `Date` carries no leap seconds and no ΔUT1; the residual is under 0.9 s, i.e.
 *   0.004° of hour angle.
 *
 * ── THE ATMOSPHERE, AND WHY THE SPECTRUM IS NOT A SCALAR ────────────────────────────────────────────
 *
 * Everything below the top of the atmosphere is returned as a {@link Spectrum}, not a number, because
 * the one thing an outdoor light model has to get right is that the atmosphere is a *frequency-selective*
 * filter. Rayleigh scattering goes as λ⁻⁴ (ν⁴), so at the zenith the sky is blue and through 38 air
 * masses the same coefficient makes the setting sun red. Those are not two effects to be tuned
 * separately; they are one coefficient seen from two directions, and a model carrying a single
 * representative wavelength can produce at most one of them. `solar.test.ts` makes that the must-fail
 * control.
 *
 * The Rayleigh coefficient here is computed, not tabulated: the full scattering cross-section
 * 24π³(n²−1)²/(λ⁴N²(n²+2)²)·F_king with Peck & Reeder's refractivity for air and Bodhaine's King
 * factor. It reproduces Bodhaine et al. (1999) sea-level optical depth at 550 nm — 0.09691 against
 * their published 0.0973 — and its 440/680 ratio is 5.92 rather than the naive (680/440)⁴ = 5.70,
 * because n disperses too.
 *
 * ── WHAT A SPECTRUM'S WATTS MEAN IN THIS MODULE ─────────────────────────────────────────────────────
 *
 * `SpectralComponent.powerW` is a total power in watts (see `model/spectrum.ts` on why not a density).
 * The functions here return spectra of a *field* quantity, so each one names the unit its watts carry:
 * {@link extraterrestrialSpectrum} and {@link directNormalSpectrum} carry **W/m²** (irradiance through
 * an aperture normal to the beam, area 1 m² unless `areaM2` says otherwise) and
 * {@link skyRadianceSpectrum} carries **W·m⁻²·sr⁻¹**. That is stated per function rather than encoded
 * in the type because a wrapper type would have to be unwrapped at every call into the spectrum
 * helpers, and the helpers are the reason the type is shared.
 *
 * ── WHY NOT PREETHAM OR HOSEK–WILKIE FOR THE SKY ────────────────────────────────────────────────────
 *
 * Both are excellent and both are the wrong shape here: they are analytic fits whose OUTPUT is CIE xyY
 * — a chromaticity and a luminance. Going from xyY back to a spectral distribution is ill-posed (an
 * infinity of spectra share a chromaticity), so a Preetham sky cannot answer "how much 1064 nm is
 * coming from that direction", which is the sort of question this subsystem exists for, and it cannot
 * express λ⁻⁴ at all — the λ⁻⁴ is baked into the fit's coefficients and cannot be got back out.
 *
 * So the sky here is **single-scattering radiative transfer** through a two-component exponential
 * atmosphere (Nishita et al., SIGGRAPH 1993; the formulation and the Rayleigh/Mie split follow Bruneton
 * & Neyret, EG 2008), integrated per frequency. Its honest limit is in its name: **single** scattering.
 * Measured against the Bird & Hulstrom broadband model at the same geometry it delivers 70% of the
 * clear-sky diffuse horizontal irradiance — the missing 30% is second-and-higher-order scattering plus
 * the ground-reflected term, and it is missing in a known direction rather than unknown.
 *
 * The same limit sets where twilight stops. CIVIL twilight is genuinely first-order and does appear:
 * with the sun 5° down the zenith is 120× dimmer than at 10° up but not dark, because the top of the
 * atmosphere is still in sunlight (the horizon dips 9° at 80 km). Below about −9°, though, the entire
 * modelled column is in the planet's shadow and this returns exactly ZERO, where the real sky stays
 * measurably lit through nautical and astronomical twilight on multiply-scattered light — and gets its
 * blue from the ozone Chappuis band, which is not modelled here either.
 *
 * Pure: no three.js, no store, no DOM. SI throughout — metres, kelvin, pascals, watts, radians for the
 * internal trigonometry and DEGREES on every exported astronomical angle (degrees are what almanacs,
 * the SPA and every published anchor use, and converting at the boundary is how the anchors stay
 * checkable).
 */

import type { GeoReference } from "@commandagi/geo-core/geodesy";
import {
  blackbodySpectrum,
  frequencyHz,
  totalPowerW,
  wavelengthNm,
  type Spectrum,
} from "./spectrum";

// ── Constants ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Total solar irradiance at 1 AU, W/m² — the "solar constant". Kopp & Lean (2011), 1360.8 ± 0.5 W/m²,
 * which replaced the long-quoted 1366 after the TIM radiometer's stray-light correction. Rounded to
 * 1361, the figure the CODATA-era literature and the SPA-adjacent solar-energy standards now use.
 */
export const SOLAR_CONSTANT_W_PER_M2 = 1361;

/**
 * The Sun's effective (blackbody) temperature, K — IAU 2015 Resolution B3 nominal value, derived from
 * the nominal solar luminosity and radius. NOT a free parameter: with {@link SUN_RADIUS_M} and
 * {@link ASTRONOMICAL_UNIT_M} it reproduces {@link SOLAR_CONSTANT_W_PER_M2} through Stefan–Boltzmann
 * to 0.03%, and `solar.test.ts` asserts exactly that — three independently measured numbers agreeing
 * is what makes the blackbody a model of the Sun rather than a curve shape.
 */
export const SUN_EFFECTIVE_TEMPERATURE_K = 5772;

/** Astronomical unit, m. Exact by IAU 2012 definition. */
export const ASTRONOMICAL_UNIT_M = 1.495_978_707e11;

/** Nominal solar radius, m — IAU 2015 Resolution B3. */
export const SUN_RADIUS_M = 6.957e8;

/** Apparent angular RADIUS of the solar disc at 1 AU, degrees. The value the SPA uses for sunrise. */
export const SUN_ANGULAR_RADIUS_DEG = 0.26667;

/**
 * The elevation the sun's CENTRE crosses at "sunrise", degrees: −(disc radius + 0.5667° of standard
 * horizon refraction) = −0.8333. A convention, not a measurement — see the header on why the real
 * number is not knowable.
 */
export const SUNRISE_ELEVATION_DEG = -(SUN_ANGULAR_RADIUS_DEG + 0.5667);

/** Standard sea-level pressure, Pa. */
export const STANDARD_PRESSURE_PA = 101_325;

/**
 * ΔT = TT − UT1 in seconds, the default when a document does not say.
 *
 * ΔT is measured, not predicted — it is the accumulated difference between atomic time and the Earth's
 * actual rotation, and it has hovered near 69 s since the mid-2010s. It enters only the Sun's ecliptic
 * position, never the hour angle (which is a function of UT), so the Sun moves 0.041°/hour of ΔT: being
 * wrong by 100 s costs 0.0011° of position, forty times below this module's own accuracy. It is exposed
 * anyway because the published SPA example specifies ΔT = 67 s and an anchor you cannot reproduce
 * exactly is not an anchor.
 */
export const DEFAULT_DELTA_T_S = 69;

const DEG = Math.PI / 180;
const sinD = (deg: number) => Math.sin(deg * DEG);
const cosD = (deg: number) => Math.cos(deg * DEG);
const tanD = (deg: number) => Math.tan(deg * DEG);

/** Wrap to [0, 360). */
function norm360(deg: number): number {
  const r = deg % 360;
  return r < 0 ? r + 360 : r;
}

/** Wrap to (−180, 180] — the range an hour angle has to live in for east/west to mean anything. */
function norm180(deg: number): number {
  const r = norm360(deg);
  return r > 180 ? r - 360 : r;
}

// ── Time ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Julian Day from a UTC instant.
 *
 * The Unix epoch is JD 2440587.5 exactly, and a JS `Date` is a count of milliseconds from it with leap
 * seconds excluded — which is the same UT1 ≈ UTC approximation every solar-position algorithm makes, so
 * the conversion is a single addition rather than the calendar arithmetic of Meeus ch. 7. Verified
 * against the SPA's published JD for its worked example (2452930.312847).
 */
export function julianDay(at: Date): number {
  const ms = at.getTime();
  if (!Number.isFinite(ms)) throw new Error("julianDay: not a valid Date");
  return ms / 86_400_000 + 2_440_587.5;
}

/** The inverse of {@link julianDay}. */
export function dateFromJulianDay(jd: number): Date {
  return new Date((jd - 2_440_587.5) * 86_400_000);
}

// ── Solar position ──────────────────────────────────────────────────────────────────────────────────

/** Where and under what air the observer is. Pressure and temperature only affect refraction. */
export interface SolarObserver {
  latDeg: number;
  /** Positive EAST, per the geodetic convention `sim/geodesy.ts` uses. */
  lonDeg: number;
  /** Height above the WGS84 ellipsoid, m. Enters through the parallax term only (~9 arcsec at most). */
  elevationM: number;
  /** Ambient pressure, Pa. Default {@link STANDARD_PRESSURE_PA}. Scales refraction linearly. */
  pressurePa?: number;
  /** Ambient temperature, K. Default 288.15. Refraction goes as 1/T. */
  temperatureK?: number;
  /** ΔT = TT − UT1, s. Default {@link DEFAULT_DELTA_T_S}. */
  deltaTSeconds?: number;
}

/**
 * Everything a georeferenced instant determines about the sun. Every angle in DEGREES.
 *
 * Two elevations are reported and they are not interchangeable: {@link trueElevationDeg} is where the
 * sun geometrically IS (the one to use for anything that integrates a path, because refraction bends
 * the ray without moving the source) and {@link elevationDeg} is where it APPEARS, refraction included
 * (the one to use for a horizon, a shadow, or a rendered sky). At the horizon they differ by more than
 * the sun's own diameter.
 */
export interface SolarPosition {
  julianDay: number;
  /** Earth–Sun distance in AU. The whole ±3.3% annual irradiance swing lives in this number. */
  sunEarthDistanceAu: number;
  /** Geocentric apparent declination, degrees. ±23.44 at the solstices. */
  declinationDeg: number;
  /** Geocentric apparent right ascension, degrees in [0, 360). */
  rightAscensionDeg: number;
  /** Topocentric local hour angle, degrees in (−180, 180]. Negative = morning, 0 = local apparent noon. */
  hourAngleDeg: number;
  /** Topocentric elevation WITHOUT refraction, degrees. */
  trueElevationDeg: number;
  /** Atmospheric refraction added to the true elevation, degrees. Zero once the sun has set. */
  refractionDeg: number;
  /** Apparent (refracted) elevation, degrees. */
  elevationDeg: number;
  /** Apparent zenith angle, degrees = 90 − {@link elevationDeg}. */
  zenithDeg: number;
  /** Azimuth measured EASTWARD FROM NORTH, degrees in [0, 360). South = 180, west = 270. */
  azimuthDeg: number;
  /**
   * Equation of time, minutes — apparent solar time minus mean solar time. Reaches about +16.4 min in
   * early November and −14.2 min in mid February; the sign convention is the one that makes a sundial
   * READ AHEAD of the clock when this is positive.
   */
  equationOfTimeMin: number;
  /**
   * Unit vector TOWARD the sun in the world's ENU frame — [east, north, up], the frame
   * `sim/geodesy.ts` defines and the engine runs in. Built from the APPARENT elevation, because that is
   * the direction light arrives from.
   */
  directionEnu: [number, number, number];
}

/**
 * The sun, from a place and an instant.
 *
 * Meeus's low-accuracy solar coordinates (ch. 25) reduced to the horizon through mean sidereal time
 * (ch. 12.4) with the equation of the equinoxes, the topocentric parallax of ch. 40, and the SPA's
 * refraction. See the module header for the measured agreement with the SPA's published example and
 * for what this cannot tell you.
 */
export function solarPosition(observer: SolarObserver, at: Date): SolarPosition {
  const { latDeg, lonDeg, elevationM } = observer;
  if (!Number.isFinite(latDeg) || Math.abs(latDeg) > 90) {
    throw new Error(`solarPosition: latitude ${latDeg} is not a latitude`);
  }
  if (!Number.isFinite(lonDeg) || Math.abs(lonDeg) > 180) {
    throw new Error(`solarPosition: longitude ${lonDeg} is not a longitude`);
  }
  if (!Number.isFinite(elevationM)) {
    throw new Error(`solarPosition: elevation ${elevationM} is not a height in metres`);
  }
  const pressurePa = observer.pressurePa ?? STANDARD_PRESSURE_PA;
  const temperatureK = observer.temperatureK ?? 288.15;
  if (!(pressurePa >= 0)) throw new Error(`solarPosition: pressure ${pressurePa} Pa is negative`);
  if (!(temperatureK > 0)) {
    throw new Error(`solarPosition: temperature ${temperatureK} K is not above absolute zero`);
  }
  const deltaT = observer.deltaTSeconds ?? DEFAULT_DELTA_T_S;

  const jd = julianDay(at);
  // Ephemeris time for the Sun's own motion; UT for anything the Earth's rotation drives.
  const jde = jd + deltaT / 86_400;
  const T = (jde - 2_451_545) / 36_525;

  // Meeus 25.2–25.5: geometric mean longitude, mean anomaly, orbital eccentricity, equation of centre.
  const L0 = 280.46646 + 36_000.76983 * T + 0.0003032 * T * T;
  const M = 357.52911 + 35_999.05029 * T - 0.0001537 * T * T;
  const ecc = 0.016708634 - 0.000042037 * T - 0.0000001267 * T * T;
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * sinD(M) +
    (0.019993 - 0.000101 * T) * sinD(2 * M) +
    0.000289 * sinD(3 * M);
  const trueLongitude = L0 + C;
  const trueAnomaly = M + C;
  // Meeus 25.5: the radius vector, an ellipse in closed form rather than a series.
  const distanceAu = (1.000001018 * (1 - ecc * ecc)) / (1 + ecc * cosD(trueAnomaly));

  const { omegaDeg: omega, nutationLongitudeDeg, obliquityDeg: obliquity } = nutation(T);
  // Apparent longitude = true + nutation + aberration (−20.5″ ≈ −0.00569°).
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * sinD(omega);

  const rightAscension = norm360(
    Math.atan2(cosD(obliquity) * sinD(apparentLongitude), cosD(apparentLongitude)) / DEG,
  );
  const declination = Math.asin(sinD(obliquity) * sinD(apparentLongitude)) / DEG;

  const gast = apparentSiderealTimeDeg(jd, nutationLongitudeDeg, obliquity);
  const equationOfEquinoxes = nutationLongitudeDeg * cosD(obliquity);

  // Meeus 40.6: topocentric correction. The Earth is not a point, and at 8.79″ this matters about as
  // much as the algorithm's own error — cheap enough to include rather than argue about.
  const parallaxDeg = 8.794 / 3600 / distanceAu;
  const { hourAngleDeg: topoHourAngle, trueElevationDeg: trueElevation, azimuthDeg: azimuth } = topocentricHorizontal(
    { latDeg, lonDeg, elevationM },
    gast,
    rightAscension,
    declination,
    parallaxDeg,
  );

  const refraction = atmosphericRefractionDeg(trueElevation, pressurePa, temperatureK);
  const elevation = trueElevation + refraction;

  // Equation of time, Meeus 28.3 in its NOAA arrangement: four minutes of clock per degree of sky.
  const equationOfTimeMin = 4 * norm180(L0 - 0.0057183 - rightAscension + equationOfEquinoxes);

  return {
    julianDay: jd,
    sunEarthDistanceAu: distanceAu,
    declinationDeg: declination,
    rightAscensionDeg: rightAscension,
    hourAngleDeg: topoHourAngle,
    trueElevationDeg: trueElevation,
    refractionDeg: refraction,
    elevationDeg: elevation,
    zenithDeg: 90 - elevation,
    azimuthDeg: azimuth,
    equationOfTimeMin,
    directionEnu: [
      cosD(elevation) * sinD(azimuth),
      cosD(elevation) * cosD(azimuth),
      sinD(elevation),
    ],
  };
}

/**
 * The nutation and the obliquity at T (Julian centuries of TT from J2000). Ω is the longitude of the Moon's ascending
 * node, the dominant 18.6-year term; the nutation in longitude is Meeus's truncated −17.20″·sin Ω, good to about 1″,
 * which is what makes the 0.00478 constant in the sun's apparent longitude the same physics rather than a fudge; the
 * mean obliquity is Meeus 22.2, and the true one adds the nutation in obliquity's +9.20″·cos Ω.
 */
export function nutation(T: number): { omegaDeg: number; nutationLongitudeDeg: number; obliquityDeg: number } {
  const omegaDeg = 125.04 - 1934.136 * T;
  const meanObliquity = 23.439291111111 - (46.815 * T + 0.00059 * T * T - 0.001813 * T * T * T) / 3600;
  return { omegaDeg, nutationLongitudeDeg: -0.0047778 * sinD(omegaDeg), obliquityDeg: meanObliquity + 0.00256 * cosD(omegaDeg) };
}

/**
 * Greenwich apparent sidereal time, degrees in [0, 360): Meeus 12.4's mean sidereal time from UT, plus the
 * equation of the equinoxes (the nutation in longitude projected on the equator). The sun, the moon and the
 * stars (./moon.ts, ./stars.ts) are reduced to the horizon through this one function.
 */
export function apparentSiderealTimeDeg(jd: number, nutationLongitudeDeg: number, obliquityDeg: number): number {
  const Tu = (jd - 2_451_545) / 36_525;
  const gmst = 280.46061837 + 360.98564736629 * (jd - 2_451_545) + 0.000387933 * Tu * Tu - (Tu * Tu * Tu) / 38_710_000;
  return norm360(norm360(gmst) + nutationLongitudeDeg * cosD(obliquityDeg));
}

/**
 * A body's place in the observer's sky from its geocentric apparent right ascension and declination: Meeus 40.6's
 * topocentric correction (the observer stands on the ellipsoid, not at the Earth's centre: 8.8″ for the sun, up to
 * 1° for the moon), then Meeus 13.5 to the horizon. No refraction: the elevation is the airless one. Azimuth east of
 * north, degrees in [0, 360); hour angle in (−180, 180].
 */
export function topocentricHorizontal(
  observer: { latDeg: number; lonDeg: number; elevationM: number },
  apparentSiderealDeg: number,
  rightAscensionDeg: number,
  declinationDeg: number,
  parallaxDeg: number,
): { hourAngleDeg: number; trueElevationDeg: number; azimuthDeg: number; rightAscensionDeg: number; declinationDeg: number } {
  const { latDeg, elevationM } = observer;
  const hourAngle = norm180(apparentSiderealDeg + observer.lonDeg - rightAscensionDeg);
  const u = Math.atan(0.99664719 * tanD(latDeg));
  const rhoSinPhi = 0.99664719 * Math.sin(u) + (elevationM / 6_378_140) * sinD(latDeg);
  const rhoCosPhi = Math.cos(u) + (elevationM / 6_378_140) * cosD(latDeg);
  const denom = cosD(declinationDeg) - rhoCosPhi * sinD(parallaxDeg) * cosD(hourAngle);
  const deltaAlpha = Math.atan2(-rhoCosPhi * sinD(parallaxDeg) * sinD(hourAngle), denom) / DEG;
  const topoDeclination = Math.atan2((sinD(declinationDeg) - rhoSinPhi * sinD(parallaxDeg)) * cosD(deltaAlpha), denom) / DEG;
  const topoHourAngle = hourAngle - deltaAlpha;
  const trueElevation = Math.asin(sinD(latDeg) * sinD(topoDeclination) + cosD(latDeg) * cosD(topoDeclination) * cosD(topoHourAngle)) / DEG;
  // Meeus 13.5 gives the astronomers' azimuth (west of south); +180 puts it east of north, which is
  // the compass convention every published almanac and the SPA report in.
  const azimuth = norm360(Math.atan2(sinD(topoHourAngle), cosD(topoHourAngle) * sinD(latDeg) - tanD(topoDeclination) * cosD(latDeg)) / DEG + 180);
  return { hourAngleDeg: topoHourAngle, trueElevationDeg: trueElevation, azimuthDeg: azimuth, rightAscensionDeg: norm360(rightAscensionDeg + deltaAlpha), declinationDeg: topoDeclination };
}

/**
 * Atmospheric refraction, degrees — Bennett's (1982) formula in the arrangement the NREL SPA uses
 * (eq. 42), scaled by pressure and inverse temperature.
 *
 * Returns exactly zero once the sun's centre is below {@link SUNRISE_ELEVATION_DEG}: the fit diverges
 * as the argument of the tangent approaches zero, and a "refraction" of several degrees for a sun a
 * degree under the horizon is a number with no referent. That is a refusal, not a clamp — the sun has
 * set, and there is nothing to refract.
 */
export function atmosphericRefractionDeg(
  trueElevationDeg: number,
  pressurePa: number,
  temperatureK: number,
): number {
  if (trueElevationDeg < SUNRISE_ELEVATION_DEG) return 0;
  const pressureMbar = pressurePa / 100;
  const temperatureC = temperatureK - 273.15;
  return (
    (pressureMbar / 1010) *
    (283 / (273 + temperatureC)) *
    (1.02 / (60 * tanD(trueElevationDeg + 10.3 / (trueElevationDeg + 5.11))))
  );
}

/**
 * The sun for a georeferenced document — the entry point that makes the derivation the default.
 *
 * Takes the georeference's own origin and height datum straight through, so the sun a world sees is a
 * consequence of the same field its gravity is. Anything not determined by the location (the air the
 * refraction happens in) comes from the environment's own boundary conditions.
 */
export function solarPositionForGeoreference(
  geo: GeoReference,
  at: Date,
  air?: { pressurePa?: number; temperatureK?: number; deltaTSeconds?: number },
): SolarPosition {
  if (geo.datum !== "WGS84") {
    throw new Error(`solarPositionForGeoreference: unsupported datum "${geo.datum}"`);
  }
  if (geo.frame !== "ENU") {
    throw new Error(
      `solarPositionForGeoreference: unsupported frame "${geo.frame}" — the returned direction is ENU`,
    );
  }
  return solarPosition(
    {
      latDeg: geo.origin.latDeg,
      lonDeg: geo.origin.lonDeg,
      elevationM: geo.origin.heightM,
      ...(air?.pressurePa === undefined ? {} : { pressurePa: air.pressurePa }),
      ...(air?.temperatureK === undefined ? {} : { temperatureK: air.temperatureK }),
      ...(air?.deltaTSeconds === undefined ? {} : { deltaTSeconds: air.deltaTSeconds }),
    },
    at,
  );
}

// ── Sunrise, transit, sunset ────────────────────────────────────────────────────────────────────────

/**
 * The day's solar events. `kind` discriminates the three genuinely different answers, because a polar
 * summer does not have a late sunset — it has no sunset, and reporting one would be an invention.
 */
export type SolarDay =
  | { kind: "rise-set"; sunriseUtc: Date; transitUtc: Date; sunsetUtc: Date; dayLengthS: number }
  | { kind: "polar-day"; transitUtc: Date }
  | { kind: "polar-night"; transitUtc: Date };

/** The instant of solar transit (hour angle zero) nearest `at`. Converges in three Newton steps. */
function solarTransit(observer: SolarObserver, at: Date): Date {
  let t = at.getTime();
  for (let i = 0; i < 4; i++) {
    const h = solarPosition(observer, new Date(t)).hourAngleDeg;
    // The hour angle advances at one sidereal turn per day, 360.9856°.
    t -= (h / 360.9856) * 86_400_000;
  }
  return new Date(t);
}

/**
 * Sunrise, local solar noon and sunset for the solar day containing `at`.
 *
 * Anchored on TRANSIT rather than on a calendar midnight, so it needs no timezone and is well defined
 * at any longitude: find hour angle zero nearest `at`, then bisect the true (unrefracted) elevation
 * against {@link SUNRISE_ELEVATION_DEG} in each half-day. The −0.8333° threshold already contains the
 * standard refraction allowance, which is why bisecting the refracted elevation would double-count it.
 *
 * Accurate to about a second against the astronomy; the honest error bar is the ~1 minute of
 * unpredictable horizon refraction described in the module header.
 */
export function sunriseSunset(observer: SolarObserver, at: Date): SolarDay {
  const transit = solarTransit(observer, at);
  const elevationAt = (ms: number) => solarPosition(observer, new Date(ms)).trueElevationDeg;
  const noon = transit.getTime();
  const halfDayMs = 12 * 3600_000;

  if (elevationAt(noon) < SUNRISE_ELEVATION_DEG)
    return { kind: "polar-night", transitUtc: transit };
  if (
    elevationAt(noon - halfDayMs) >= SUNRISE_ELEVATION_DEG &&
    elevationAt(noon + halfDayMs) >= SUNRISE_ELEVATION_DEG
  ) {
    return { kind: "polar-day", transitUtc: transit };
  }

  const bisect = (lo: number, hi: number) => {
    let a = lo;
    let b = hi;
    for (let i = 0; i < 60; i++) {
      const m = 0.5 * (a + b);
      if (
        (elevationAt(a) - SUNRISE_ELEVATION_DEG) * (elevationAt(m) - SUNRISE_ELEVATION_DEG) <=
        0
      ) {
        b = m;
      } else {
        a = m;
      }
    }
    return 0.5 * (a + b);
  };
  const rise = bisect(noon - halfDayMs, noon);
  const set = bisect(noon + halfDayMs, noon);
  return {
    kind: "rise-set",
    sunriseUtc: new Date(rise),
    transitUtc: transit,
    sunsetUtc: new Date(set),
    dayLengthS: (set - rise) / 1000,
  };
}

// ── Air mass ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Relative optical air mass — Kasten & Young (1989), "Revised optical air mass tables and approximation
 * formula", Applied Optics 28, 4735:
 *
 *   m = 1 / (cos z + 0.50572·(96.07995 − z)^−1.6364),  z in degrees
 *
 * Not sec z, which diverges at the horizon and is already 10% wrong at 80°. This fit tracks the true
 * refracted path through a standard atmosphere: 1.0 at the zenith, 1.5 at z = 48.19° (which is the
 * DEFINITION of the AM1.5 reference spectrum), 37.92 at the horizon where sec z is infinite.
 *
 * Throws above the horizon crossing rather than extrapolating: past z = 90° there is no direct beam to
 * assign a path length to, and the fit's own base goes negative at 96.08° and returns NaN.
 */
export function airMass(zenithDeg: number): number {
  if (!Number.isFinite(zenithDeg)) throw new Error(`airMass: zenith ${zenithDeg} is not an angle`);
  if (zenithDeg < 0) throw new Error(`airMass: zenith ${zenithDeg}° is negative`);
  if (zenithDeg > 90) {
    throw new Error(
      `airMass: the sun is ${(zenithDeg - 90).toFixed(2)}° below the horizon — there is no direct ` +
        `beam path to assign an air mass to`,
    );
  }
  return 1 / (cosD(zenithDeg) + 0.50572 * Math.pow(96.07995 - zenithDeg, -1.6364));
}

/**
 * Absolute (pressure-corrected) air mass: the relative path scaled by how much atmosphere is actually
 * overhead. At 1830 m the pressure is ~820 mbar, so the column is 19% shorter — which is most of why
 * mountain sun is fierce.
 */
export function absoluteAirMass(zenithDeg: number, pressurePa: number): number {
  if (!(pressurePa > 0))
    throw new Error(`absoluteAirMass: pressure ${pressurePa} Pa is not positive`);
  return airMass(zenithDeg) * (pressurePa / STANDARD_PRESSURE_PA);
}

// ── Extraterrestrial irradiance ─────────────────────────────────────────────────────────────────────

/**
 * Irradiance on a plane normal to the beam at the top of the atmosphere, W/m².
 *
 * `E = S / R²` with R in AU — the inverse-square law applied to an orbit that is not a circle. Earth's
 * eccentricity is 0.0167, so R runs from 0.9833 AU at perihelion (about 3 January) to 1.0167 AU at
 * aphelion (about 4 July) and the irradiance swings **+3.4% / −3.3%** across the year. Northern
 * hemisphere winter is the bright half, which is worth stating because it is the standard proof that
 * seasons are axial tilt and not distance.
 */
export function extraterrestrialIrradiance(sunEarthDistanceAu: number): number {
  if (!(sunEarthDistanceAu > 0)) {
    throw new Error(
      `extraterrestrialIrradiance: distance ${sunEarthDistanceAu} AU is not positive`,
    );
  }
  return SOLAR_CONSTANT_W_PER_M2 / (sunEarthDistanceAu * sunEarthDistanceAu);
}

/** How finely a spectral solar quantity is sampled, and over what window. */
export interface SolarSpectrumOptions {
  /** Number of log-spaced frequency bands. Default 48. */
  bands?: number;
  /** Short-wavelength edge of the sampled window, vacuum nm. Default 280 (below it nothing reaches). */
  loNm?: number;
  /** Long-wavelength edge, vacuum nm. Default 4000. */
  hiNm?: number;
  /** Receiving area, m². Default 1, which makes each component's watts numerically W/m². */
  areaM2?: number;
}

/**
 * The solar spectrum at the top of the atmosphere: a {@link SUN_EFFECTIVE_TEMPERATURE_K} blackbody,
 * scaled so that the FULL Planck integral equals {@link extraterrestrialIrradiance}. Component watts
 * are W/m² for the default 1 m² aperture (see the header).
 *
 * The normalisation is against the whole Planck curve, not the sampled window, so narrowing `loNm`/
 * `hiNm` narrows what you get rather than silently redistributing the missing power into the band you
 * asked for — a window carries exactly its own share of 1361 W/m².
 *
 * The honest limit: the real solar spectrum is a 5772 K blackbody only to first order. It is depressed
 * in the UV by photospheric absorption, carries thousands of Fraunhofer lines, and has a chromosphere
 * that a blackbody has no concept of. Measured here: the fraction of this curve lying in the 0.3–3 µm
 * window is 0.946 against the 0.9662 that Bird & Hulstrom fitted to the real spectrum — a 2% shape
 * error, which is the size of the claim this function should be trusted with. Band-resolved work in the
 * UV needs a measured spectrum (ASTM G173, SMARTS), not this.
 */
export function extraterrestrialSpectrum(
  sunEarthDistanceAu: number,
  opts: SolarSpectrumOptions = {},
): Spectrum {
  const irradiance = extraterrestrialIrradiance(sunEarthDistanceAu);
  const bands = Math.max(1, Math.floor(opts.bands ?? 48));
  const loNm = opts.loNm ?? 280;
  const hiNm = opts.hiNm ?? 4000;
  const areaM2 = opts.areaM2 ?? 1;
  if (!(hiNm > loNm)) {
    throw new Error(`extraterrestrialSpectrum: window ${loNm}–${hiNm} nm is empty or inverted`);
  }
  // One square metre of a blackbody SURFACE, used only as a shape: the ratio below cancels the area
  // and the Stefan-Boltzmann magnitude, leaving the fraction of solar power in each band.
  const full = blackbodySpectrum(SUN_EFFECTIVE_TEMPERATURE_K, 1);
  const fullPower = totalPowerW(full);
  const window = blackbodySpectrum(SUN_EFFECTIVE_TEMPERATURE_K, 1, {
    bands,
    nuLoHz: frequencyHz(hiNm),
    nuHiHz: frequencyHz(loNm),
  });
  const scale = (irradiance * areaM2) / fullPower;
  return { components: window.components.map((c) => ({ ...c, powerW: c.powerW * scale })) };
}

// ── Rayleigh scattering — the λ⁻⁴ law, computed rather than tabulated ────────────────────────────────

/** Molar mass of dry air, kg/mol. */
const MOLAR_MASS_AIR = 28.9595e-3;
const AVOGADRO = 6.022_140_76e23;
const BOLTZMANN = 1.380_649e-23;
const GAS_CONSTANT = 8.314_462_618_153_24;
const STANDARD_GRAVITY = 9.806_65;
/** Molecular number density of air at 15 °C and 101325 Pa, m⁻³ — the state Peck & Reeder's fit is for. */
const N_STANDARD = 2.546_899e25;

/**
 * Refractivity (n − 1) of standard dry air at a vacuum wavelength — Peck & Reeder (1972), "Dispersion
 * of air", JOSA 62, 958, for 15 °C and 101325 Pa:
 *
 *   (n−1)·10⁸ = 8060.51 + 2480990/(132.274 − σ²) + 17455.7/(39.32957 − σ²),   σ = 1/λ in µm⁻¹
 *
 * Exported because it is the thing that makes the sky's colour slightly steeper than λ⁻⁴: n itself
 * disperses, so the scattering ratio between 440 and 680 nm is 5.92 rather than the naive 5.70.
 */
export function airRefractivity(vacuumNm: number): number {
  if (!(vacuumNm > 0)) throw new Error(`airRefractivity: ${vacuumNm} nm is not a wavelength`);
  const sigma = 1000 / vacuumNm; // µm⁻¹
  const s2 = sigma * sigma;
  // The two poles sit at σ² = 132.274 (86.3 nm) and 39.32957 (159.5 nm), deep in the vacuum UV. The
  // fit is an interpolation of measurements between roughly 185 nm and 1.7 µm and is fiction outside
  // that — refusing is the lesson `model/optical.ts` already paid for with its Sellmeier pole.
  if (vacuumNm < 185 || vacuumNm > 1700) {
    throw new Error(
      `airRefractivity: ${vacuumNm} nm is outside Peck & Reeder's measured range 185–1700 nm; ` +
        `the fit extrapolates to a plausible-looking wrong number and has poles at 86 and 160 nm`,
    );
  }
  return (8060.51 + 2_480_990 / (132.274 - s2) + 17_455.7 / (39.32957 - s2)) * 1e-8;
}

/**
 * King correction factor for the depolarisation of air — Bodhaine et al. (1999), "On Rayleigh optical
 * depth calculations", J. Atmos. Oceanic Technol. 16, 1854, composed from the per-species factors
 * weighted by dry-air composition. About 1.048 in the visible; ignoring it makes every Rayleigh number
 * 5% low.
 */
export function kingCorrectionFactor(vacuumNm: number): number {
  const s2 = (1000 / vacuumNm) ** 2;
  const fN2 = 1.034 + 3.17e-4 * s2;
  const fO2 = 1.096 + 1.385e-3 * s2 + 1.448e-4 * s2 * s2;
  const fAr = 1.0;
  const fCO2 = 1.15;
  const xN2 = 0.78084;
  const xO2 = 0.20946;
  const xAr = 0.00934;
  const xCO2 = 0.00036;
  return (xN2 * fN2 + xO2 * fO2 + xAr * fAr + xCO2 * fCO2) / (xN2 + xO2 + xAr + xCO2);
}

/**
 * Rayleigh scattering cross-section of one air molecule, m² — the λ⁻⁴ law in its full form:
 *
 *   σ(λ) = 24π³ (n²−1)² / (λ⁴ N² (n²+2)²) · F_king(λ)
 *
 * This is the single most important function in the module. It is why the sky is blue and why the sun
 * at the horizon is red, and those are the SAME statement seen from two directions — a model that
 * evaluates the atmosphere at one representative wavelength can express at most one of them. At 550 nm
 * it returns 4.51e-31 m² (4.5e-27 cm²), the handbook value.
 */
export function rayleighCrossSection(vacuumNm: number): number {
  const n = 1 + airRefractivity(vacuumNm);
  const n2 = n * n;
  const lambdaM = vacuumNm * 1e-9;
  return (
    ((24 * Math.PI ** 3 * (n2 - 1) ** 2) / (lambdaM ** 4 * N_STANDARD ** 2 * (n2 + 2) ** 2)) *
    kingCorrectionFactor(vacuumNm)
  );
}

/**
 * Rayleigh optical depth of the whole vertical column above a point at `pressurePa`.
 *
 *   τ(λ) = σ(λ) · N_column,   N_column = P·N_A / (M_air · g)
 *
 * The column density comes from hydrostatic balance — the pressure IS the weight of the air overhead,
 * so no atmospheric profile is needed and none is assumed. At sea level and 550 nm this gives 0.09691
 * against Bodhaine et al.'s published 0.0973, a 0.4% agreement that `solar.test.ts` asserts.
 */
export function rayleighOpticalDepth(vacuumNm: number, pressurePa = STANDARD_PRESSURE_PA): number {
  if (!(pressurePa >= 0)) {
    throw new Error(`rayleighOpticalDepth: pressure ${pressurePa} Pa is negative`);
  }
  return (
    (rayleighCrossSection(vacuumNm) * pressurePa * AVOGADRO) / (MOLAR_MASS_AIR * STANDARD_GRAVITY)
  );
}

/** Rayleigh volume scattering coefficient at a point, m⁻¹ — σ(λ) times the local number density P/kT. */
export function rayleighScatteringCoefficient(
  vacuumNm: number,
  pressurePa = STANDARD_PRESSURE_PA,
  temperatureK = 288.15,
): number {
  if (!(temperatureK > 0)) {
    throw new Error(`rayleighScatteringCoefficient: temperature ${temperatureK} K is not positive`);
  }
  return rayleighCrossSection(vacuumNm) * (pressurePa / (BOLTZMANN * temperatureK));
}

/**
 * The scale height an exponential atmosphere must have for the two formulations to be the same model:
 * H = RT/(M·g), the density scale height of an isothermal ideal gas at the surface temperature.
 *
 * NOT the ~8000 m usually quoted in atmospheric-rendering papers. That figure is a pressure scale
 * height at an upper-troposphere temperature, and using it makes β_sea·H fall 5% short of the column
 * optical depth τ — so the ray-marched sky and the air-mass DNI silently disagree about how much
 * atmosphere there is. With H derived here, β_sea·H = τ EXACTLY (`solar.test.ts` asserts it to
 * floating-point), which is what lets the two mechanisms be cross-checked against each other instead of
 * merely coexisting.
 */
export function atmosphereScaleHeight(temperatureK = 288.15): number {
  if (!(temperatureK > 0)) {
    throw new Error(`atmosphereScaleHeight: temperature ${temperatureK} K is not positive`);
  }
  return (GAS_CONSTANT * temperatureK) / (MOLAR_MASS_AIR * STANDARD_GRAVITY);
}

/**
 * Aerosol optical depth by the Ångström law, τ_a(λ) = β·λ^−α with λ in µm.
 *
 * Parameterised by the 500 nm depth because that is what sun photometers report (AERONET) and what the
 * reference spectra specify. α is the size distribution's fingerprint: ~1.3 for continental haze, ~0.5
 * for maritime aerosol whose particles are large enough to scatter almost greyly, ~0 for cloud.
 */
export function aerosolOpticalDepth(
  vacuumNm: number,
  aerosolOpticalDepth500: number,
  angstromAlpha: number,
): number {
  if (!(aerosolOpticalDepth500 >= 0)) {
    throw new Error(`aerosolOpticalDepth: τ500 = ${aerosolOpticalDepth500} is negative`);
  }
  const beta = aerosolOpticalDepth500 * Math.pow(0.5, angstromAlpha);
  return beta * Math.pow(vacuumNm / 1000, -angstromAlpha);
}

// ── The clear-sky atmosphere ────────────────────────────────────────────────────────────────────────

/**
 * The columnar state of a cloudless atmosphere. Pressure and temperature deliberately live on
 * {@link ThreeDEnvironment} and are passed in rather than duplicated here — what is genuinely new is
 * the stuff a thermodynamic boundary condition has no field for.
 */
export interface ClearSkyAtmosphere {
  /** Pressure at the observer, Pa — the weight of the air overhead, so it IS the column density. */
  pressurePa: number;
  /** Surface air temperature, K — sets the scale height and the refraction. */
  temperatureK: number;
  /** Total column ozone in atm-cm (Dobson/1000). Global mean ~0.34; tropics ~0.26, poles ~0.45. */
  ozoneColumnCm: number;
  /** Precipitable water vapour, cm. ~1.4 in a temperate mean, 0.2 in a desert winter, 5+ in the tropics. */
  precipitableWaterCm: number;
  /** Aerosol optical depth at 500 nm. 0.084 is the ASTM reference; 0.02 is pristine, 0.5 is smog. */
  aerosolOpticalDepth500: number;
  /** Ångström exponent α. */
  angstromAlpha: number;
  /** Ground albedo, used only for the ground↔sky multiple reflection in the diffuse term. */
  groundAlbedo: number;
}

/**
 * The ASTM G173-03 reference atmosphere — the conditions the AM1.5 reference spectra are defined at,
 * which makes it the one clear-sky state with a published irradiance to check against. US Standard
 * Atmosphere, τ500 = 0.084, α = 1.14, 1.42 cm water, 0.34 atm-cm ozone, albedo 0.2.
 */
export const ASTM_G173_ATMOSPHERE: Readonly<ClearSkyAtmosphere> = Object.freeze({
  pressurePa: STANDARD_PRESSURE_PA,
  temperatureK: 288.15,
  ozoneColumnCm: 0.34,
  precipitableWaterCm: 1.42,
  aerosolOpticalDepth500: 0.084,
  angstromAlpha: 1.14,
  groundAlbedo: 0.2,
});

/** The broadband transmittances Bird & Hulstrom's model multiplies, exposed because they are the model. */
export interface ClearSkyTransmittances {
  rayleigh: number;
  ozone: number;
  mixedGases: number;
  water: number;
  aerosol: number;
  /** Aerosol ABSORPTANCE-only transmittance, used by the diffuse term. */
  aerosolAbsorption: number;
}

export interface ClearSkyIrradiance {
  /** Direct normal irradiance, W/m². */
  directNormalWPerM2: number;
  /** Diffuse horizontal irradiance (sky, no beam), W/m². */
  diffuseHorizontalWPerM2: number;
  /** Global horizontal irradiance, W/m² = DNI·cos z + DHI. */
  globalHorizontalWPerM2: number;
  transmittances: ClearSkyTransmittances;
}

/**
 * Broadband clear-sky irradiance — Bird & Hulstrom (1981), "A Simplified Clear Sky Model for Direct and
 * Diffuse Insolation on Horizontal Surfaces", SERI/TR-642-761.
 *
 * Five broadband transmittances (Rayleigh, ozone, uniformly mixed gases, water vapour, aerosol) fitted
 * against the rigorous SOLTRAN/BRITE line-by-line codes, plus a diffuse term with a ground↔sky
 * multiple-reflection loop. Bird reports agreement with the rigorous codes within about 10%; it is the
 * model pvlib ships and is the standard cheap answer.
 *
 * MEASURED here against the one published number it can be checked against: at the ASTM G173 geometry
 * and atmosphere it returns 881 W/m² direct normal against the reference spectrum's integrated 900.1
 * W/m², 2.1% low — and part of that gap is that the ASTM figure includes the circumsolar aureole this
 * model has no term for.
 *
 * Bird's leading 0.9662 factor is the fraction of the solar constant lying inside the 0.3–3 µm window
 * his transmittances describe; it is kept as published rather than recomputed, so this function stays
 * the cited model rather than a variant of it.
 */
export function clearSkyIrradiance(
  zenithDeg: number,
  sunEarthDistanceAu: number,
  atmosphere: ClearSkyAtmosphere = ASTM_G173_ATMOSPHERE,
): ClearSkyIrradiance {
  const m = airMass(zenithDeg);
  const mp = m * (atmosphere.pressurePa / STANDARD_PRESSURE_PA);
  const cosZ = cosD(zenithDeg);

  const rayleigh = Math.exp(-0.0903 * Math.pow(mp, 0.84) * (1 + mp - Math.pow(mp, 1.01)));
  const xO = atmosphere.ozoneColumnCm * m;
  const ozone =
    1 -
    0.1611 * xO * Math.pow(1 + 139.48 * xO, -0.3034) -
    (0.002715 * xO) / (1 + 0.044 * xO + 0.0003 * xO * xO);
  const mixedGases = Math.exp(-0.0127 * Math.pow(mp, 0.26));
  const xW = atmosphere.precipitableWaterCm * m;
  const water = 1 - (2.4959 * xW) / (Math.pow(1 + 79.034 * xW, 0.6828) + 6.385 * xW);
  // Bird's aerosol term is driven by the 380 and 500 nm depths; the 380 one comes from Ångström so the
  // atmosphere is described by one pair (τ500, α) rather than two loosely coupled depths.
  const tau380 = aerosolOpticalDepth(
    380,
    atmosphere.aerosolOpticalDepth500,
    atmosphere.angstromAlpha,
  );
  const tauA = 0.2758 * tau380 + 0.35 * atmosphere.aerosolOpticalDepth500;
  const aerosol = Math.exp(
    -Math.pow(tauA, 0.873) * (1 + tauA - Math.pow(tauA, 0.7088)) * Math.pow(m, 0.9108),
  );
  const aerosolAbsorption = 1 - 0.1 * (1 - m + Math.pow(m, 1.06)) * (1 - aerosol);
  const aerosolScattering = aerosol / aerosolAbsorption;
  const skyAlbedo = 0.0685 + (1 - 0.84) * (1 - aerosolScattering);

  const extra = extraterrestrialIrradiance(sunEarthDistanceAu);
  const dni = 0.9662 * extra * aerosol * water * mixedGases * ozone * rayleigh;
  const scattered =
    (extra *
      cosZ *
      0.79 *
      ozone *
      mixedGases *
      water *
      aerosolAbsorption *
      (0.5 * (1 - rayleigh) + 0.84 * (1 - aerosolScattering))) /
    (1 - m + Math.pow(m, 1.02));
  const ghi = (dni * cosZ + scattered) / (1 - atmosphere.groundAlbedo * skyAlbedo);

  return {
    directNormalWPerM2: dni,
    diffuseHorizontalWPerM2: ghi - dni * cosZ,
    globalHorizontalWPerM2: ghi,
    transmittances: { rayleigh, ozone, mixedGases, water, aerosol, aerosolAbsorption },
  };
}

/**
 * The DIRECT beam's spectrum at the ground, W/m² per component for a 1 m² normal aperture.
 *
 * Rayleigh and aerosol extinction are evaluated **at each component's own frequency** — that is what
 * makes this a spectral model and it is where the sunset comes from. Molecular absorption (ozone, water
 * vapour, uniformly mixed gases) is applied as Bird's broadband transmittance, which is to say GREY,
 * and that is a real limitation stated here rather than hidden:
 *
 * - In the VISIBLE the grey treatment is nearly right, because water and the mixed gases are almost
 *   transparent there and ozone's Chappuis band is a broad 2% dip rather than a line.
 * - In the NEAR INFRARED it is wrong in the way that matters: the real absorption is concentrated in
 *   the 0.94, 1.13, 1.38 and 1.87 µm water bands and the 0.76 µm oxygen A band, and this model spreads
 *   it uniformly. **It cannot tell you the transmission at a specific NIR line** — a 1064 nm laser
 *   propagation budget must not use it. A band-resolved answer needs SMARTS or Bird & Riordan's
 *   SPCTRAL2 with their 122-row absorption tables.
 *
 * With that composition the integrated total lands within a few percent of {@link clearSkyIrradiance},
 * which is a genuine cross-check: the spectral Rayleigh+aerosol integral and Bird's broadband fits to
 * the same two processes are independent formulations that have to agree.
 */
export function directNormalSpectrum(
  zenithDeg: number,
  sunEarthDistanceAu: number,
  atmosphere: ClearSkyAtmosphere = ASTM_G173_ATMOSPHERE,
  opts: SolarSpectrumOptions = {},
): Spectrum {
  const top = extraterrestrialSpectrum(sunEarthDistanceAu, opts);
  const m = airMass(zenithDeg);
  const { ozone, mixedGases, water } = clearSkyIrradiance(
    zenithDeg,
    sunEarthDistanceAu,
    atmosphere,
  ).transmittances;
  const grey = ozone * mixedGases * water;
  return {
    components: top.components.map((c) => {
      const nm = wavelengthNm(c.kind === "line" ? c.nuHz : 0.5 * (c.nuLoHz + c.nuHiHz));
      // Below ~290 nm the ozone Hartley band is optically thick — no solar UV-C reaches the ground at
      // all, and a smooth transmittance would report a beam that is not there.
      if (nm < 290) return { ...c, powerW: 0 };
      const tauR =
        nm > 1700
          ? 0 // Rayleigh is 300× weaker at 1.7 µm than at 550 nm; past the fit's range it is nothing.
          : rayleighOpticalDepth(nm, atmosphere.pressurePa);
      const tauA = aerosolOpticalDepth(
        nm,
        atmosphere.aerosolOpticalDepth500,
        atmosphere.angstromAlpha,
      );
      return { ...c, powerW: c.powerW * grey * Math.exp(-(tauR + tauA) * m) };
    }),
  };
}

// ── The sky ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Mean planetary radius, m — the shell the atmosphere is wrapped on.
 *
 * Not a geodetic datum and not a distance: it is the curvature of the SKY DOME this scattering model
 * integrates through, which is why it is a round mean rather than WGS84's ellipsoid. Reaching for
 * `@commandagi/geo-core` here would make a renderer's atmosphere depend on the geospatial substrate
 * for one number it does not use geodetically.
 */
// @geo-substrate-ok: the sky dome's curvature in an atmospheric scattering model, not a geodetic datum or a ground distance
const PLANET_RADIUS_M = 6_371_000;
/** Top of the modelled atmosphere, m. Above it the exponential density is under 1e-4 of surface. */
const ATMOSPHERE_TOP_M = 80_000;
/** Aerosol scale height, m — the standard 1.2 km, an order of magnitude below the gas scale height. */
const AEROSOL_SCALE_HEIGHT_M = 1200;
/** Aerosol single-scattering albedo. ~0.9 for continental haze: it absorbs about a tenth of what it removes. */
const AEROSOL_SINGLE_SCATTERING_ALBEDO = 0.9;
/** Henyey–Greenstein asymmetry for haze. 0.76 is strongly forward — which is why the sun has a halo. */
const AEROSOL_ASYMMETRY = 0.76;

type Vec3 = [number, number, number];

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Nearest positive intersection of a ray with a sphere centred at the origin, or null. */
function raySphere(origin: Vec3, dir: Vec3, radius: number): number | null {
  const b = 2 * dot3(origin, dir);
  const c = dot3(origin, origin) - radius * radius;
  const disc = b * b - 4 * c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t1 = (-b - s) / 2;
  const t2 = (-b + s) / 2;
  if (t2 < 0) return null;
  return t1 > 0 ? t1 : t2;
}

/** Rayleigh phase function, sr⁻¹: 3/(16π)(1+cos²Θ). Symmetric — it scatters as much back as forward. */
export function rayleighPhase(cosTheta: number): number {
  return (3 / (16 * Math.PI)) * (1 + cosTheta * cosTheta);
}

/**
 * Cornette–Shanks phase function, sr⁻¹ — the Henyey–Greenstein lobe corrected to reduce to Rayleigh's
 * shape as g → 0 (Cornette & Shanks, Applied Optics 31, 3152, 1992).
 */
export function miePhase(cosTheta: number, g = AEROSOL_ASYMMETRY): number {
  const g2 = g * g;
  return (
    (((3 * (1 - g2)) / (2 * (2 + g2))) * (1 + cosTheta * cosTheta)) /
    Math.pow(1 + g2 - 2 * g * cosTheta, 1.5) /
    (4 * Math.PI)
  );
}

export interface SkyOptions extends SolarSpectrumOptions {
  /** Samples along the view ray. Default 48. */
  viewSamples?: number;
  /** Samples along each sun ray. Default 16. */
  sunSamples?: number;
}

/**
 * Spectral radiance of the sky in a direction — W·m⁻²·sr⁻¹ per component (see the header on units).
 *
 * Single scattering through a two-component exponential atmosphere: march the view ray, and at each
 * point add the sunlight that reaches it (attenuated over the sun leg) scattered into the view
 * direction (by the Rayleigh or Mie phase function) and attenuated back over the view leg. Rayleigh
 * and aerosol extinction are evaluated per component, so the λ⁻⁴ law is carried structurally rather
 * than approximated: the geometry integral is computed ONCE (it is a density path length and knows
 * nothing about frequency) and each component multiplies it by its own β. That factorisation is why
 * this costs one march rather than one march per band, and it is why the blue of the zenith and the red
 * of the horizon come out of a single coefficient.
 *
 * `viewEnu` and `sunEnu` are unit vectors in the world's ENU frame — the same frame
 * {@link SolarPosition.directionEnu} is in. `atmosphere.pressurePa` is the pressure AT THE OBSERVER;
 * the exponential profile is anchored there, so altitude enters once, through the pressure.
 *
 * LIMITS, and they are not small:
 * - **Single scattering only.** Measured against Bird & Hulstrom at the AM1.5 geometry, integrating
 *   this over the hemisphere recovers 70% of the clear-sky diffuse horizontal irradiance; the other
 *   30% is higher-order scattering and the ground-reflected term.
 * - **No twilight.** Once the sun is below the horizon every first-order scattering point along a
 *   downward-looking sun ray is in the planet's shadow and this returns essentially zero, where the real
 *   sky stays lit for an hour. Twilight IS multiple scattering (plus the ozone Chappuis band that makes
 *   it blue rather than grey), and neither is here.
 * - **No ozone absorption**, so the deep-blue cast of a high clear sky is slightly under-saturated.
 * - **No ground.** Looking below the horizon returns the atmosphere in front of the terrain, not the
 *   terrain — occlusion is the renderer's job and the scene's, not this function's.
 */
export function skyRadianceSpectrum(
  viewEnu: Vec3,
  sunEnu: Vec3,
  atmosphere: ClearSkyAtmosphere = ASTM_G173_ATMOSPHERE,
  sunEarthDistanceAu = 1,
  opts: SkyOptions = {},
): Spectrum {
  const viewLen = Math.hypot(viewEnu[0], viewEnu[1], viewEnu[2]);
  const sunLen = Math.hypot(sunEnu[0], sunEnu[1], sunEnu[2]);
  if (!(viewLen > 0) || !(sunLen > 0)) {
    throw new Error("skyRadianceSpectrum: view and sun directions must be non-zero vectors");
  }
  const view: Vec3 = [viewEnu[0] / viewLen, viewEnu[1] / viewLen, viewEnu[2] / viewLen];
  const sun: Vec3 = [sunEnu[0] / sunLen, sunEnu[1] / sunLen, sunEnu[2] / sunLen];

  if (view[2] < 0) {
    throw new Error(
      "skyRadianceSpectrum: the view direction points below the local horizon, where the answer is " +
        "terrain rather than sky — this model has no ground and will not pretend to have one",
    );
  }
  const viewSamples = Math.max(2, Math.floor(opts.viewSamples ?? 48));
  const sunSamples = Math.max(2, Math.floor(opts.sunSamples ?? 16));

  const top = extraterrestrialSpectrum(sunEarthDistanceAu, {
    bands: opts.bands ?? 24,
    loNm: opts.loNm ?? 360,
    hiNm: opts.hiNm ?? 830,
    ...(opts.areaM2 === undefined ? {} : { areaM2: opts.areaM2 }),
  });

  const scaleHeightR = atmosphereScaleHeight(atmosphere.temperatureK);
  const scaleHeightM = AEROSOL_SCALE_HEIGHT_M;

  // Per-component sea-level coefficients. β_R·H_R equals the column optical depth exactly, by the
  // derivation in atmosphereScaleHeight; β_M·H_M is set the same way from the aerosol column depth.
  const nms = top.components.map((c) =>
    wavelengthNm(c.kind === "line" ? c.nuHz : 0.5 * (c.nuLoHz + c.nuHiHz)),
  );
  const betaR = nms.map((nm) =>
    rayleighScatteringCoefficient(nm, atmosphere.pressurePa, atmosphere.temperatureK),
  );
  // Ångström gives EXTINCTION, so the scattering coefficient is the single-scattering albedo's share
  // of it. Getting this backwards inflates the sky by 1/ω₀ and is invisible in any single test.
  const betaMExtinction = nms.map(
    (nm) =>
      aerosolOpticalDepth(nm, atmosphere.aerosolOpticalDepth500, atmosphere.angstromAlpha) /
      scaleHeightM,
  );
  const betaMScattering = betaMExtinction.map((b) => b * AEROSOL_SINGLE_SCATTERING_ALBEDO);

  // ENU sits on top of the planet: +up is the radial direction at the observer, who stands ON the
  // reference shell. Altitude enters through `pressurePa` (which scales β and therefore the whole
  // column) rather than through a second height knob that would double-count it.
  const origin: Vec3 = [0, 0, PLANET_RADIUS_M];
  const toGround = raySphere(origin, view, PLANET_RADIUS_M);
  const toTop = raySphere(origin, view, PLANET_RADIUS_M + ATMOSPHERE_TOP_M);
  if (toTop === null)
    throw new Error("skyRadianceSpectrum: the observer is outside the atmosphere");
  const tMax = toGround !== null && toGround > 1 ? toGround : toTop;

  const cosTheta = dot3(view, sun);
  const phaseR = rayleighPhase(cosTheta);
  const phaseM = miePhase(cosTheta);

  /** Density-weighted path lengths (Rayleigh, aerosol) along a ray — geometry only, no frequency. */
  const columns = (from: Vec3, dir: Vec3, length: number, samples: number): [number, number] => {
    const step = length / samples;
    let cR = 0;
    let cM = 0;
    for (let i = 0; i < samples; i++) {
      const t = (i + 0.5) * step;
      const h =
        Math.hypot(from[0] + dir[0] * t, from[1] + dir[1] * t, from[2] + dir[2] * t) -
        PLANET_RADIUS_M;
      cR += Math.exp(-h / scaleHeightR) * step;
      cM += Math.exp(-h / scaleHeightM) * step;
    }
    return [cR, cM];
  };

  const radiance = new Array<number>(top.components.length).fill(0);
  const step = tMax / viewSamples;
  for (let i = 0; i < viewSamples; i++) {
    const t = (i + 0.5) * step;
    const p: Vec3 = [origin[0] + view[0] * t, origin[1] + view[1] * t, origin[2] + view[2] * t];
    // Is this point in the planet's shadow? If so it scatters nothing and this is where twilight dies.
    if (raySphere(p, sun, PLANET_RADIUS_M) !== null) continue;
    const sunLength = raySphere(p, sun, PLANET_RADIUS_M + ATMOSPHERE_TOP_M);
    if (sunLength === null) continue;

    const h = Math.hypot(p[0], p[1], p[2]) - PLANET_RADIUS_M;
    const densityR = Math.exp(-h / scaleHeightR);
    const densityM = Math.exp(-h / scaleHeightM);
    const [viewR, viewM] = columns(
      origin,
      view,
      t,
      Math.max(4, Math.round((sunSamples * t) / tMax)),
    );
    const [sunR, sunM] = columns(p, sun, sunLength, sunSamples);

    for (let k = 0; k < radiance.length; k++) {
      const bR = betaR[k]!;
      // Extinction removes what the aerosol absorbs as well as what it scatters away.
      const opticalDepth = bR * (viewR + sunR) + betaMExtinction[k]! * (viewM + sunM);
      radiance[k]! +=
        (bR * densityR * phaseR + betaMScattering[k]! * densityM * phaseM) *
        Math.exp(-opticalDepth) *
        step *
        top.components[k]!.powerW;
    }
  }

  return {
    components: top.components.map((c, k) => ({ ...c, powerW: radiance[k]! })),
  };
}
