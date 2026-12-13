/**
 * THE SKY AND THE AIR IN FRONT OF THE GROUND — a precomputed, spectral, multiple-scattering atmosphere
 * (docs/worlds-and-runs.md § the Matrix's sky; docs/research/matrix-photoreal.md § sky, measured).
 *
 * ── WHAT IT IS ──────────────────────────────────────────────────────────────────────────────────────
 *
 * Hillaire's model ("A Scalable and Production Ready Sky and Atmosphere Rendering Technique", EGSR 2020)
 * with Bruneton's spectral data ("Precomputed Atmospheric Scattering", EG 2008, and its 2017 demo):
 *
 * - **Three constituents.** Air (Rayleigh, λ⁻⁴ from `solar.ts`'s computed cross-section, scale height
 *   from the surface temperature so β·H is the column optical depth exactly), aerosol (Mie: the Ångström
 *   law from τ500 and α, a single-scattering albedo, Cornette–Shanks phase, 1.2 km scale height) and
 *   ozone (absorption only, Serdyuchenko's cross-sections, a tent profile from 10 to 40 km peaking at 25 km,
 *   scaled to the column in Dobson units). Ozone is what keeps a low-sun sky blue overhead: its Chappuis
 *   band takes orange out of the long sun paths that light the upper sky.
 * - **Spectral.** 10 nm bins from Bruneton's tables (ASTM G-173's extraterrestrial irradiance, the
 *   ozone cross-section), merged into bands of `bandNm`; colour comes from integrating each band against
 *   the CIE 1931 observer (`spectrum.ts`), never from three "RGB wavelengths".
 * - **Precomputed.** A transmittance table (the three density columns from any height and direction to
 *   the top: geometry only, so it serves every band) and Hillaire's multiple-scattering table Ψ(h, μs):
 *   the isotropic radiance of every order past the first, as the geometric series L₂/(1 − f_ms). With
 *   it the sky delivers the diffuse light a single-scattering sky misses (`solar.ts` says 30 % of it).
 * - **One integral for the sky and the haze.** {@link scatterAlong} marches a view ray: to the top of
 *   the air it is the sky's radiance; stopped at a distance it is the aerial perspective in front of a
 *   surface there (what the air adds, and what it lets through). The viewer and the offline render
 *   take both from it, so the ground's brightness through the haze is not a separate knob.
 *
 * ── WHAT IT IS NOT ──────────────────────────────────────────────────────────────────────────────────
 *
 * - **Clear sky only.** No cloud, fog bank or marine layer here: `clouds.ts` draws the hour's cover over its picture.
 * - **Under a sun below 9° its radiance carries a fit to a photo** ({@link LOW_SUN_SKY_FIT}), not physics: the model
 *   alone is `skyFit: null`.
 * - **Horizontally uniform.** One column everywhere: the same aerosol over the bay and over the ridge,
 *   one exponential profile (a real marine boundary layer is a lid at a few hundred metres).
 * - **Multiple scattering is Hillaire's approximation**: isotropic past the first order, from a sphere
 *   around each point rather than along the path. He reports it within a few percent of a path tracer
 *   for Earth-like air; with heavy aerosol it errs low.
 * - **The ground is a Lambert plane at sea level of one albedo** (it lights the air from below in the
 *   multiple-scattering table, and is what a ray that hits it sees, with the sun only).
 * - **No refraction** of the view or sun rays, and the sun is a point for its transmittance.
 *
 * Pure: no three.js, no DOM. Metres, radians inside, unit vectors in the world's ENU frame.
 */

import { WGS84_MEAN_RADIUS_M } from "@commandagi/geo-core/wgs84";
import {
  STANDARD_PRESSURE_PA,
  aerosolOpticalDepth,
  atmosphereScaleHeight,
  miePhase,
  rayleighPhase,
  rayleighScatteringCoefficient,
} from "./solar";
import { LUMINOUS_EFFICACY_LM_PER_W, cieXYZBar, xyzToLinearSrgb } from "./spectrum";
import type { EnvironmentSolar } from "./environment";

// ── Data (Bruneton's demo, atmosphere/demo/demo.cc, BSD-3; values as published there) ─────────────

/** First 10 nm bin's lower edge, nm. Bin k covers [360 + 10k, 370 + 10k). */
const BIN_LO_NM = 360;
const BIN_NM = 10;
/**
 * Extraterrestrial solar irradiance, W·m⁻²·nm⁻¹: ASTM G-173's ETR column averaged over each 10 nm bin
 * (Bruneton's `kSolarIrradiance`).
 */
const SOLAR_IRRADIANCE_10NM = [
  1.11776, 1.14259, 1.01249, 1.14716, 1.72765, 1.73054, 1.6887, 1.61253, 1.91198, 2.03474, 2.02042,
  2.02212, 1.93377, 1.95809, 1.91686, 1.8298, 1.8685, 1.8931, 1.85149, 1.8504, 1.8341, 1.8345, 1.8147,
  1.78158, 1.7533, 1.6965, 1.68194, 1.64654, 1.6048, 1.52143, 1.55622, 1.5113, 1.474, 1.4482, 1.41018,
  1.36775, 1.34188, 1.31429, 1.28303, 1.26758, 1.2367, 1.2082, 1.18737, 1.14683, 1.12362, 1.1058,
  1.07124, 1.04992,
];
/**
 * Ozone absorption cross-section, m², at 233 K: Serdyuchenko et al. (2014, IUP Bremen), averaged over
 * each 10 nm bin (Bruneton's `kOzoneCrossSection`). The Chappuis band peaks at 600 nm.
 */
const OZONE_CROSS_SECTION_10NM = [
  1.18e-27, 2.182e-28, 2.818e-28, 6.636e-28, 1.527e-27, 2.763e-27, 5.52e-27, 8.451e-27, 1.582e-26,
  2.316e-26, 3.669e-26, 4.924e-26, 7.752e-26, 9.016e-26, 1.48e-25, 1.602e-25, 2.139e-25, 2.755e-25,
  3.091e-25, 3.5e-25, 4.266e-25, 4.672e-25, 4.398e-25, 4.701e-25, 5.019e-25, 4.305e-25, 3.74e-25,
  3.215e-25, 2.662e-25, 2.238e-25, 1.852e-25, 1.473e-25, 1.209e-25, 9.423e-26, 7.455e-26, 6.566e-26,
  5.105e-26, 4.15e-26, 4.228e-26, 3.237e-26, 2.451e-26, 2.801e-26, 2.534e-26, 1.624e-26, 1.465e-26,
  2.078e-26, 1.383e-26, 7.105e-27,
];
/** Molecules per m² in one Dobson unit. */
export const DOBSON_UNIT_PER_M2 = 2.687e20;
/** The ozone tent: zero below 10 km and above 40 km, its peak at 25 km (its integral is 15 km × peak). */
const OZONE_PEAK_M = 25_000;
const OZONE_HALF_WIDTH_M = 15_000;
/** Top of the modelled air, m above the ground shell. */
const TOP_M = 100_000;
/** The shell the air is wrapped on: the planet's mean radius, with the ground at sea level. */
const RADIUS_M = WGS84_MEAN_RADIUS_M;

// ── The air's state ─────────────────────────────────────────────────────────────────────────────────

/** What the air column holds at a place and hour: the inputs a weather or aerosol record gives. */
export interface AirColumn {
  /** Pressure at sea level, Pa: the air's column density. */
  seaLevelPressurePa: number;
  /** Surface air temperature, K: the air's scale height. */
  temperatureK: number;
  /** Total column ozone, Dobson units (1 DU = 2.687e20 molecules/m²). Global mean about 300. */
  ozoneDu: number;
  /** Aerosol optical depth at 500 nm, the whole column. 0.02 pristine, 0.1 a clear coast, 0.5 smog. */
  aerosolOpticalDepth500: number;
  /** Ångström exponent: about 1.3 for continental haze, 0.5 for sea salt. */
  angstromAlpha: number;
  /** The ground's albedo, for the light it sends back into the air. */
  groundAlbedo: number;
  /** The aerosol's single-scattering albedo (what it scatters of what it removes). */
  aerosolSingleScatteringAlbedo: number;
  /** The aerosol's phase asymmetry g (Cornette–Shanks). */
  aerosolAsymmetry: number;
  /** The aerosol's scale height, m. */
  aerosolScaleHeightM: number;
}

/**
 * The ASTM G-173 reference column (τ500 0.084, α 1.14, 340 DU), the defaults `solar.ts` uses (ω₀ 0.9,
 * g 0.76, 1.2 km) and a ground albedo of 0.2: what a place with no record of its air is given, and says so.
 */
export const STANDARD_AIR_COLUMN: Readonly<AirColumn> = Object.freeze({
  seaLevelPressurePa: STANDARD_PRESSURE_PA,
  temperatureK: 288.15,
  ozoneDu: 340,
  aerosolOpticalDepth500: 0.084,
  angstromAlpha: 1.14,
  groundAlbedo: 0.2,
  aerosolSingleScatteringAlbedo: 0.9,
  aerosolAsymmetry: 0.76,
  aerosolScaleHeightM: 1200,
});

/**
 * The Ångström exponent from optical depths at two wavelengths (a reanalysis gives 550 and 840 nm,
 * a sun photometer 440 and 870 nm): α = −ln(τ₁/τ₂) / ln(λ₁/λ₂).
 */
export function angstromFrom(tau1: number, nm1: number, tau2: number, nm2: number): number {
  if (!(tau1 > 0 && tau2 > 0)) throw new Error(`angstromFrom: optical depths ${tau1}, ${tau2} must be positive`);
  return -Math.log(tau1 / tau2) / Math.log(nm1 / nm2);
}

/** τ500 from a depth at another wavelength and α. */
export function aerosolDepth500(tau: number, nm: number, alpha: number): number {
  return tau * Math.pow(nm / 500, alpha);
}

// ── The precomputed atmosphere ─────────────────────────────────────────────────────────────────────

export interface AtmosphereOptions {
  /** Band width, nm (a multiple of 10). Default 20. */
  bandNm?: number;
  /** Visible range, nm. Default 380–780. */
  loNm?: number;
  hiNm?: number;
  /** Transmittance table: heights × directions. Default 64 × 128. */
  transmittanceSize?: [number, number];
  /** Multiple-scattering table: heights × sun zeniths. Default 32 × 32. */
  scatteringSize?: [number, number];
  /** Directions per multiple-scattering sample (a Fibonacci sphere). Default 64. */
  scatteringDirections?: number;
  /** March steps per direction. Default 20. */
  scatteringSteps?: number;
  /** false leaves Ψ at zero: single scattering only (the control a test compares against). */
  multipleScattering?: boolean;
  /** The low-sun correction of the sky's radiance. Default {@link LOW_SUN_SKY_FIT}; null is the model alone (what a fit is made against). */
  skyFit?: SkyFit | null;
}

/**
 * A correction of the model's sky (and of the air in front of the ground, which is the same integral) at a low sun,
 * fitted to photos: per view direction a gain and a spectral tilt, k(λ) = exp(g(u) + t(u)·(λ − 550 nm)/100 nm), with
 * g and t quadratics in u = clamp(view elevation, 0°, 30°)/30° (a ray below the horizon takes the horizon's). It acts
 * in full with the sun at or below `fullDeg` and not at all from `noneDeg` up, linearly between.
 */
export interface SkyFit {
  fullDeg: number;
  noneDeg: number;
  gain: readonly [number, number, number];
  tilt: readonly [number, number, number];
  /** The photos it was fitted to, and how (docs/research/matrix-photoreal.md § the low sun, fitted). */
  fittedTo: string;
}

/**
 * A fit to photo A1 (Chris Koerner, CC BY-SA 2.0: East Peak toward San
 * Francisco, the sun 1.7° up, 109° from the view): what the model's sky at a sun under 2° lacks against the photo is a
 * sky darker overhead than at the horizon and bluer above it. It is zero from A2's sun (8.9°), where the model already
 * matches its photo (§ sky, measured). A fit to one photo's camera, not a law of the air: the held-out photos A3 and A4
 * of the same evening are its test.
 */
export const LOW_SUN_SKY_FIT: Readonly<SkyFit> = Object.freeze({
  fullDeg: 1.7,
  noneDeg: 8.9,
  gain: Object.freeze([-0.204, -3.119, -0.516]) as unknown as readonly [number, number, number],
  tilt: Object.freeze([0.474, -2.508, 2.737]) as unknown as readonly [number, number, number],
  fittedTo: "A1 (Chris Koerner, CC BY-SA 2.0), 2017-01-16 01:03 UTC, East Peak",
});

/** How much of a fit acts at a sun elevation (radians): 1 at or below its `fullDeg`, 0 at or above its `noneDeg`. */
export function skyFitWeight(fit: Readonly<SkyFit> | null, sunElevationRad: number): number {
  if (!fit) return 0;
  const h = (sunElevationRad * 180) / Math.PI;
  return Math.min(1, Math.max(0, (fit.noneDeg - h) / (fit.noneDeg - fit.fullDeg)));
}

/** A fit's factor on the radiance of one band (its centre, nm) along a view whose up component is `viewZ`, at a weight. */
export function skyFitFactor(fit: Readonly<SkyFit>, weight: number, nm: number, viewZ: number): number {
  if (weight <= 0) return 1;
  const v = (Math.asin(Math.max(-1, Math.min(1, viewZ))) * 180) / Math.PI;
  const u = Math.min(30, Math.max(0, v)) / 30;
  const g = fit.gain[0] + fit.gain[1] * u + fit.gain[2] * u * u;
  const t = fit.tilt[0] + fit.tilt[1] * u + fit.tilt[2] * u * u;
  return Math.exp(weight * (g + (t * (nm - 550)) / 100));
}

export interface Atmosphere {
  readonly column: Readonly<AirColumn>;
  readonly bands: number;
  /** Each band's centre, nm. */
  readonly nm: Float64Array;
  /** Extraterrestrial irradiance in each band at 1 AU, W/m². */
  readonly solar: Float64Array;
  /** Each band's mean x̄, ȳ, z̄ (3 per band). */
  readonly xyzBar: Float64Array;
  /** Sea-level coefficients, m⁻¹: Rayleigh scattering, aerosol scattering and extinction; ozone absorption at its peak. */
  readonly betaR: Float64Array;
  readonly betaMs: Float64Array;
  readonly betaMe: Float64Array;
  readonly betaO: Float64Array;
  readonly scaleHeightR: number;
  readonly radiusM: number;
  readonly topM: number;
  /** Transmittance table: density columns (R, M, O; m) to the top. */
  readonly tSize: [number, number];
  readonly tColumns: Float32Array;
  /** Ψ per band (per unit of extraterrestrial irradiance), heights × sun zeniths. */
  readonly msSize: [number, number];
  readonly ms: Float32Array;
  /** The low-sun correction its radiance carries ({@link SkyFit}), or null: the model alone. */
  readonly skyFit: Readonly<SkyFit> | null;
}

/** Densities (relative to sea level) of air, aerosol and ozone (relative to its peak) at height h. */
function densities(atm: { scaleHeightR: number; column: Readonly<AirColumn> }, h: number, out: Float64Array): void {
  out[0] = Math.exp(-h / atm.scaleHeightR);
  out[1] = Math.exp(-h / atm.column.aerosolScaleHeightM);
  out[2] = Math.max(0, 1 - Math.abs(h - OZONE_PEAK_M) / OZONE_HALF_WIDTH_M);
}

/** Distance along a ray from radius r with cosine μ to the top of the air. */
function toTop(r: number, mu: number, top: number): number {
  const d = r * r * (mu * mu - 1) + top * top;
  return Math.max(0, -r * mu + Math.sqrt(Math.max(0, d)));
}

/** Distance to the ground, or −1 when the ray misses it. */
function toGround(r: number, mu: number, radius: number): number {
  if (mu >= 0) return -1;
  const d = r * r * (mu * mu - 1) + radius * radius;
  if (d < 0) return -1;
  return Math.max(0, -r * mu - Math.sqrt(d));
}

/** The cosine of the horizon (the ground's tangent) seen from radius r. */
function horizonMu(r: number, radius: number): number {
  return -Math.sqrt(Math.max(0, 1 - (radius / r) ** 2));
}

/** Build the atmosphere of a column: its bands, its coefficients and both tables. */
export function buildAtmosphere(column: Partial<AirColumn> = {}, opts: AtmosphereOptions = {}): Atmosphere {
  const col: AirColumn = { ...STANDARD_AIR_COLUMN, ...column };
  for (const [k, v] of Object.entries(col)) {
    if (!Number.isFinite(v) || v < 0) throw new Error(`buildAtmosphere: ${k} = ${v} is not a non-negative number`);
  }
  const bandNm = opts.bandNm ?? 20;
  if (!(bandNm >= BIN_NM && bandNm % BIN_NM === 0)) throw new Error(`buildAtmosphere: bandNm ${bandNm} is not a multiple of ${BIN_NM}`);
  const lo = opts.loNm ?? 380;
  const hi = opts.hiNm ?? 780;
  const per = bandNm / BIN_NM;
  const first = Math.round((lo - BIN_LO_NM) / BIN_NM);
  const bands = Math.floor((hi - lo) / bandNm);
  if (first < 0 || first + bands * per > SOLAR_IRRADIANCE_10NM.length || bands < 1) {
    throw new Error(`buildAtmosphere: ${lo}–${hi} nm is outside the tables (360–830 nm)`);
  }
  const nm = new Float64Array(bands);
  const solar = new Float64Array(bands);
  const xyzBar = new Float64Array(bands * 3);
  const betaR = new Float64Array(bands);
  const betaMs = new Float64Array(bands);
  const betaMe = new Float64Array(bands);
  const betaO = new Float64Array(bands);
  const scaleHeightR = atmosphereScaleHeight(col.temperatureK);
  const ozonePeak = (col.ozoneDu * DOBSON_UNIT_PER_M2) / OZONE_HALF_WIDTH_M; // molecules/m³
  for (let b = 0; b < bands; b++) {
    let s = 0, o = 0, r = 0;
    const bar = [0, 0, 0];
    for (let k = 0; k < per; k++) {
      const bin = first + b * per + k;
      const centre = BIN_LO_NM + BIN_NM * bin + BIN_NM / 2;
      s += SOLAR_IRRADIANCE_10NM[bin]! * BIN_NM;
      o += OZONE_CROSS_SECTION_10NM[bin]! / per;
      r += rayleighScatteringCoefficient(centre, col.seaLevelPressurePa, col.temperatureK) / per;
      const c = cieXYZBar(centre);
      for (let i = 0; i < 3; i++) bar[i]! += c[i]! / per;
    }
    nm[b] = lo + bandNm * (b + 0.5);
    solar[b] = s;
    xyzBar.set(bar, b * 3);
    betaR[b] = r;
    const ext = aerosolOpticalDepth(nm[b]!, col.aerosolOpticalDepth500, col.angstromAlpha) / col.aerosolScaleHeightM;
    betaMe[b] = ext;
    betaMs[b] = ext * Math.min(1, col.aerosolSingleScatteringAlbedo);
    betaO[b] = ozonePeak * o;
  }
  const tSize = opts.transmittanceSize ?? [64, 128];
  const msSize = opts.scatteringSize ?? [32, 32];
  const atm: Atmosphere = {
    column: Object.freeze(col), bands, nm, solar, xyzBar, betaR, betaMs, betaMe, betaO, scaleHeightR,
    radiusM: RADIUS_M, topM: TOP_M,
    tSize, tColumns: new Float32Array(tSize[0] * tSize[1] * 3),
    msSize, ms: new Float32Array(msSize[0] * msSize[1] * bands),
    skyFit: opts.skyFit === undefined ? LOW_SUN_SKY_FIT : opts.skyFit,
  };
  fillTransmittance(atm);
  if (opts.multipleScattering !== false) fillMultipleScattering(atm, opts.scatteringDirections ?? 64, opts.scatteringSteps ?? 20);
  return atm;
}

function fillTransmittance(atm: Atmosphere): void {
  const [nh, nu] = atm.tSize;
  const R = atm.radiusM, Rt = R + atm.topM;
  const d = new Float64Array(3);
  const steps = 256;
  for (let j = 0; j < nh; j++) {
    const h = atm.topM * (j / (nh - 1)) ** 2;
    const r = R + h;
    const muH = horizonMu(r, R);
    for (let i = 0; i < nu; i++) {
      const mu = muH + (1 - muH) * (i / (nu - 1)) ** 2;
      const L = toTop(r, mu, Rt);
      const dt = L / steps;
      let cR = 0, cM = 0, cO = 0;
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) * dt;
        const hp = Math.sqrt(r * r + t * t + 2 * r * mu * t) - R;
        densities(atm, hp, d);
        cR += d[0]! * dt; cM += d[1]! * dt; cO += d[2]! * dt;
      }
      const o = (j * nu + i) * 3;
      atm.tColumns[o] = cR; atm.tColumns[o + 1] = cM; atm.tColumns[o + 2] = cO;
    }
  }
}

/** The density columns from height h toward cosine μ to the top, into `out`; false when the ground is in the way. */
export function columnsToTop(atm: Atmosphere, h: number, mu: number, out: Float64Array): boolean {
  const R = atm.radiusM;
  const hh = Math.min(atm.topM, Math.max(0, h));
  const r = R + hh;
  const muH = horizonMu(r, R);
  if (mu < muH) return false;
  const [nh, nu] = atm.tSize;
  const fv = Math.sqrt(hh / atm.topM) * (nh - 1);
  const fu = Math.sqrt(Math.max(0, (mu - muH) / (1 - muH))) * (nu - 1);
  const j0 = Math.min(nh - 2, Math.floor(fv)), i0 = Math.min(nu - 2, Math.floor(fu));
  const wv = fv - j0, wu = fu - i0;
  const T = atm.tColumns;
  for (let c = 0; c < 3; c++) {
    const a = T[(j0 * nu + i0) * 3 + c]!, b = T[(j0 * nu + i0 + 1) * 3 + c]!;
    const e = T[((j0 + 1) * nu + i0) * 3 + c]!, f = T[((j0 + 1) * nu + i0 + 1) * 3 + c]!;
    out[c] = (a * (1 - wu) + b * wu) * (1 - wv) + (e * (1 - wu) + f * wu) * wv;
  }
  return true;
}

/** Per-band transmittance of the sun's beam to height h at sun cosine μs (0 in the planet's shadow). */
function sunTransmittanceInto(atm: Atmosphere, h: number, mus: number, cols: Float64Array, out: Float64Array): void {
  if (!columnsToTop(atm, h, mus, cols)) { out.fill(0); return; }
  for (let b = 0; b < atm.bands; b++) {
    out[b] = Math.exp(-(atm.betaR[b]! * cols[0]! + atm.betaMe[b]! * cols[1]! + atm.betaO[b]! * cols[2]!));
  }
}

function fillMultipleScattering(atm: Atmosphere, D: number, S: number): void {
  const [nh, nm] = atm.msSize;
  const B = atm.bands, R = atm.radiusM, Rt = R + atm.topM;
  const dirs = fibonacciSphere(D);
  const cols = new Float64Array(3), d = new Float64Array(3);
  const tsun = new Float64Array(B), tv = new Float64Array(B), L2 = new Float64Array(B), F = new Float64Array(B);
  const albedo = atm.column.groundAlbedo;
  for (let j = 0; j < nh; j++) {
    const h0 = atm.topM * (j / (nh - 1)) ** 2;
    const r0 = R + h0;
    for (let i = 0; i < nm; i++) {
      const mus = -1 + (2 * i) / (nm - 1);
      const sx = Math.sqrt(Math.max(0, 1 - mus * mus)), sz = mus;
      L2.fill(0); F.fill(0);
      for (let k = 0; k < D; k++) {
        const dx = dirs[3 * k]!, dy = dirs[3 * k + 1]!, dz = dirs[3 * k + 2]!;
        const g = toGround(r0, dz, R);
        const tMax = g >= 0 ? g : toTop(r0, dz, Rt);
        tv.fill(1);
        let prev = 0;
        for (let s = 1; s <= S; s++) {
          const t1 = tMax * (s / S) ** 2;
          const dt = t1 - prev;
          const t = 0.5 * (prev + t1);
          prev = t1;
          const px = dx * t, py = dy * t, pz = r0 + dz * t;
          const rp = Math.hypot(px, py, pz);
          const hp = rp - R;
          densities(atm, hp, d);
          sunTransmittanceInto(atm, hp, (px * sx + pz * sz) / rp, cols, tsun);
          for (let b = 0; b < B; b++) {
            const ss = atm.betaR[b]! * d[0]! + atm.betaMs[b]! * d[1]!;
            const st = atm.betaR[b]! * d[0]! + atm.betaMe[b]! * d[1]! + atm.betaO[b]! * d[2]!;
            const seg = Math.exp(-st * dt);
            const integ = st > 1e-12 ? (1 - seg) / st : dt;
            L2[b]! += (tv[b]! * ss * tsun[b]! * integ) / (4 * Math.PI);
            F[b]! += tv[b]! * ss * integ;
            tv[b]! *= seg;
          }
        }
        if (g >= 0) {
          const px = dx * g, py = dy * g, pz = r0 + dz * g;
          const rp = Math.hypot(px, py, pz);
          const mug = (px * sx + pz * sz) / rp;
          if (mug > 0) {
            sunTransmittanceInto(atm, 0, mug, cols, tsun);
            for (let b = 0; b < B; b++) L2[b]! += (tv[b]! * tsun[b]! * mug * albedo) / Math.PI;
          }
        }
      }
      for (let b = 0; b < B; b++) atm.ms[(j * nm + i) * B + b] = L2[b]! / D / (1 - F[b]! / D);
    }
  }
}

function fibonacciSphere(n: number): Float64Array {
  const out = new Float64Array(n * 3);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * (i + 0.5)) / n;
    const rr = Math.sqrt(1 - z * z);
    out[3 * i] = Math.cos(golden * i) * rr;
    out[3 * i + 1] = Math.sin(golden * i) * rr;
    out[3 * i + 2] = z;
  }
  return out;
}

function msInto(atm: Atmosphere, h: number, mus: number, out: Float64Array): void {
  const [nh, nm] = atm.msSize;
  const B = atm.bands;
  const fv = Math.sqrt(Math.min(1, Math.max(0, h / atm.topM))) * (nh - 1);
  const fu = ((Math.max(-1, Math.min(1, mus)) + 1) / 2) * (nm - 1);
  const j0 = Math.min(nh - 2, Math.floor(fv)), i0 = Math.min(nm - 2, Math.floor(fu));
  const wv = fv - j0, wu = fu - i0;
  const a = (j0 * nm + i0) * B, b2 = (j0 * nm + i0 + 1) * B, c = ((j0 + 1) * nm + i0) * B, e = ((j0 + 1) * nm + i0 + 1) * B;
  const M = atm.ms;
  for (let b = 0; b < B; b++) {
    out[b] = (M[a + b]! * (1 - wu) + M[b2 + b]! * wu) * (1 - wv) + (M[c + b]! * (1 - wu) + M[e + b]! * wu) * wv;
  }
}

// ── Rays through the air ───────────────────────────────────────────────────────────────────────────

export interface ScatterOptions {
  /** March steps to the farthest stop (quadratic: dense near the eye). Default 40. */
  steps?: number;
  /** Sun–Earth distance, AU (the irradiance scales as 1/d²). Default 1. */
  sunEarthDistanceAu?: number;
  /** A ray that meets the ground sees it (Lambert at the column's albedo, lit by the sun). Default true. */
  ground?: boolean;
}

/** What the air does along one ray, at each stop: radiance added (W·m⁻²·sr⁻¹ per band) and transmittance per band. */
export interface ScatterResult {
  /** The stops actually reached, m (a stop past the ground or the top is clamped there). */
  distancesM: Float64Array;
  /** bands × stops: in-scattered radiance between the eye and the stop. */
  radiance: Float64Array;
  /** bands × stops: the transmittance from the eye to the stop. */
  transmittance: Float64Array;
  /** Distance to the ground along the ray, or −1. */
  groundM: number;
}

/**
 * March one ray from an eye `eyeAltM` above sea level in direction `view` (unit ENU) with the sun at
 * `sun` (unit ENU). With `stopsM` (ascending) it records the aerial perspective at each distance; with
 * none it marches to the top of the air or the ground, and the single result is the sky (plus the lit
 * ground and the air in front of it, when the ray meets the ground and `ground` is on).
 */
export function scatterAlong(
  atm: Atmosphere,
  eyeAltM: number,
  view: readonly number[],
  sun: readonly number[],
  stopsM: ArrayLike<number> | null = null,
  opts: ScatterOptions = {},
): ScatterResult {
  const B = atm.bands, R = atm.radiusM, Rt = R + atm.topM;
  const r0 = R + Math.max(0, Math.min(atm.topM - 1, eyeAltM));
  const [vx, vy, vz] = view as [number, number, number];
  const [sx, sy, sz] = sun as [number, number, number];
  const g = toGround(r0, vz, R);
  const tMax = g >= 0 ? g : toTop(r0, vz, Rt);
  const stops = stopsM ? Float64Array.from(stopsM, (s) => Math.min(Math.max(0, s), tMax)) : Float64Array.of(tMax);
  const tEnd = stops[stops.length - 1] ?? tMax;
  const steps = Math.max(4, opts.steps ?? 40);
  const edges: number[] = [];
  for (let s = 1; s <= steps; s++) edges.push(tEnd * (s / steps) ** 2);
  for (const s of stops) edges.push(s);
  edges.sort((a, b) => a - b);
  const nu = vx * sx + vy * sy + vz * sz;
  const pR = rayleighPhase(nu), pM = miePhase(nu, atm.column.aerosolAsymmetry);
  const cols = new Float64Array(3), d = new Float64Array(3);
  const tsun = new Float64Array(B), psi = new Float64Array(B), T = new Float64Array(B).fill(1), L = new Float64Array(B);
  const outL = new Float64Array(B * stops.length), outT = new Float64Array(B * stops.length);
  let prev = 0, si = 0;
  const record = () => {
    while (si < stops.length && stops[si]! <= prev + 1e-6) {
      for (let b = 0; b < B; b++) { outL[b * stops.length + si] = L[b]!; outT[b * stops.length + si] = T[b]!; }
      si++;
    }
  };
  record();
  for (const t1 of edges) {
    const dt = t1 - prev;
    if (dt <= 1e-9) continue;
    const t = 0.5 * (prev + t1);
    prev = t1;
    const px = vx * t, py = vy * t, pz = r0 + vz * t;
    const rp = Math.hypot(px, py, pz);
    const hp = rp - R;
    densities(atm, hp, d);
    const mus = (px * sx + py * sy + pz * sz) / rp;
    sunTransmittanceInto(atm, hp, mus, cols, tsun);
    msInto(atm, hp, mus, psi);
    for (let b = 0; b < B; b++) {
      const sR = atm.betaR[b]! * d[0]!, sM = atm.betaMs[b]! * d[1]!;
      const st = sR + atm.betaMe[b]! * d[1]! + atm.betaO[b]! * d[2]!;
      const S = tsun[b]! * (sR * pR + sM * pM) + (sR + sM) * psi[b]!;
      const seg = Math.exp(-st * dt);
      L[b]! += T[b]! * S * (st > 1e-12 ? (1 - seg) / st : dt);
      T[b]! *= seg;
    }
    record();
  }
  record();
  const k = 1 / (opts.sunEarthDistanceAu ?? 1) ** 2;
  if (!stopsM && g >= 0 && opts.ground !== false) {
    const px = vx * g, py = vy * g, pz = r0 + vz * g;
    const mug = (px * sx + py * sy + pz * sz) / Math.hypot(px, py, pz);
    if (mug > 0) {
      sunTransmittanceInto(atm, 0, mug, cols, tsun);
      for (let b = 0; b < B; b++) outL[b] = outL[b]! + (outT[b]! * tsun[b]! * mug * atm.column.groundAlbedo) / Math.PI;
    }
  }
  const fitWeight = skyFitWeight(atm.skyFit, Math.asin(Math.max(-1, Math.min(1, sz))));
  for (let b = 0; b < B; b++) {
    const kb = atm.solar[b]! * k * (atm.skyFit ? skyFitFactor(atm.skyFit, fitWeight, atm.nm[b]!, vz) : 1);
    for (let s = 0; s < stops.length; s++) outL[b * stops.length + s]! *= kb;
  }
  return { distancesM: stops, radiance: outL, transmittance: outT, groundM: g };
}

/** The sky's spectral radiance in a direction, W·m⁻²·sr⁻¹ per band (the sun's disc not included). */
export function skyRadiance(atm: Atmosphere, eyeAltM: number, view: readonly number[], sun: readonly number[], opts: ScatterOptions = {}): Float64Array {
  return scatterAlong(atm, eyeAltM, view, sun, null, opts).radiance;
}

/** The sun's beam at the eye, W/m² per band on a surface facing it (0 when the ground hides it). */
export function sunIrradiance(atm: Atmosphere, eyeAltM: number, sun: readonly number[], sunEarthDistanceAu = 1): Float64Array {
  const cols = new Float64Array(3), out = new Float64Array(atm.bands);
  sunTransmittanceInto(atm, Math.max(0, eyeAltM), sun[2]!, cols, out);
  for (let b = 0; b < atm.bands; b++) out[b]! *= atm.solar[b]! / sunEarthDistanceAu ** 2;
  return out;
}

// ── Colour ─────────────────────────────────────────────────────────────────────────────────────────

/** CIE XYZ of a per-band radiance (or irradiance), photometric: Y in cd/m² (or lux). */
export function bandsToXyz(atm: Atmosphere, perBand: ArrayLike<number>, stride = 1, offset = 0): [number, number, number] {
  let X = 0, Y = 0, Z = 0;
  for (let b = 0; b < atm.bands; b++) {
    const v = perBand[b * stride + offset]!;
    X += v * atm.xyzBar[3 * b]!; Y += v * atm.xyzBar[3 * b + 1]!; Z += v * atm.xyzBar[3 * b + 2]!;
  }
  return [X * LUMINOUS_EFFICACY_LM_PER_W, Y * LUMINOUS_EFFICACY_LM_PER_W, Z * LUMINOUS_EFFICACY_LM_PER_W];
}

/** Linear sRGB (D65) of a per-band radiance, with Y in cd/m². */
export function bandsToLinearSrgb(atm: Atmosphere, perBand: ArrayLike<number>, stride = 1, offset = 0): [number, number, number] {
  return xyzToLinearSrgb(bandsToXyz(atm, perBand, stride, offset));
}

/**
 * A per-band transmittance as three linear-sRGB factors: each channel's transmittance of the light it
 * sees, weighted by that channel's (clipped) response to sunlight. An approximation (a surface's own
 * spectrum is not known to an RGB renderer), and the one every RGB renderer of a spectral sky makes.
 */
export function transmittanceToLinearSrgb(atm: Atmosphere, perBand: ArrayLike<number>, stride = 1, offset = 0): [number, number, number] {
  const num = [0, 0, 0], den = [0, 0, 0];
  for (let b = 0; b < atm.bands; b++) {
    const w = xyzToLinearSrgb([atm.xyzBar[3 * b]!, atm.xyzBar[3 * b + 1]!, atm.xyzBar[3 * b + 2]!]);
    for (let c = 0; c < 3; c++) {
      const wc = Math.max(0, w[c]!) * atm.solar[b]!;
      num[c]! += wc * perBand[b * stride + offset]!;
      den[c]! += wc;
    }
  }
  return [num[0]! / den[0]!, num[1]! / den[1]!, num[2]! / den[2]!];
}

// ── Pictures of the sky ────────────────────────────────────────────────────────────────────────────

/**
 * The sky as an equirectangular picture in linear sRGB, Y in cd/m², 3 floats a pixel, rows bottom-up:
 * row j looks at elevation ((j + ½)/h − ½)·π, column i at the ENU azimuth atan2(n, e) = π − 2π(i + ½)/w.
 * That is Blender's environment mapping (Cycles' `direction_to_equirectangular`) and the viewer's sky
 * shader's. Below the horizon it is the lit ground through the air.
 */
export function skyEquirect(atm: Atmosphere, eyeAltM: number, sun: readonly number[], width: number, height: number, opts: ScatterOptions = {}): Float32Array {
  const out = new Float32Array(width * height * 3);
  for (let j = 0; j < height; j++) {
    const el = ((j + 0.5) / height - 0.5) * Math.PI;
    const ce = Math.cos(el), se = Math.sin(el);
    for (let i = 0; i < width; i++) {
      const a = Math.PI - (2 * Math.PI * (i + 0.5)) / width;
      const rgb = bandsToLinearSrgb(atm, skyRadiance(atm, eyeAltM, [ce * Math.cos(a), ce * Math.sin(a), se], sun, opts));
      out.set(rgb, (j * width + i) * 3);
    }
  }
  return out;
}

/** Hemispherical illuminance from the sky on a horizontal surface at the eye, CIE XYZ with Y in lux (no sun beam). */
export function skyIlluminanceXyz(atm: Atmosphere, eyeAltM: number, sun: readonly number[], n = 24, opts: ScatterOptions = {}): [number, number, number] {
  const E = [0, 0, 0];
  const na = 2 * n;
  for (let j = 0; j < n; j++) {
    // Rings equal in sin²(elevation): cosθ·dω = ½·d(sin²e)·dφ, so every sample carries the same weight.
    const s2 = (j + 0.5) / n;
    const se = Math.sqrt(s2), ce = Math.sqrt(1 - s2);
    for (let i = 0; i < na; i++) {
      const a = (2 * Math.PI * (i + 0.5)) / na;
      const xyz = bandsToXyz(atm, skyRadiance(atm, eyeAltM, [ce * Math.cos(a), ce * Math.sin(a), se], sun, opts));
      for (let c = 0; c < 3; c++) E[c]! += xyz[c]!;
    }
  }
  const w = Math.PI / (n * na);
  return [E[0]! * w, E[1]! * w, E[2]! * w];
}

/**
 * The light falling on level ground at the eye — the sun's beam on it plus the sky — as CIE XYZ, lux:
 * what an incident-light meter reads and the illuminant an automatic white balance aims at.
 */
export function groundIlluminanceXyz(atm: Atmosphere, eyeAltM: number, sun: readonly number[], n = 16, opts: ScatterOptions = {}): [number, number, number] {
  const sky = skyIlluminanceXyz(atm, eyeAltM, sun, n, opts);
  const beam = bandsToXyz(atm, sunIrradiance(atm, eyeAltM, sun, opts.sunEarthDistanceAu ?? 1));
  const cos = Math.max(0, sun[2]!);
  return [sky[0] + beam[0] * cos, sky[1] + beam[1] * cos, sky[2] + beam[2] * cos];
}

// ── What a document says about its air, and the haze a rasteriser can draw ─────────────────────────

/**
 * The air column a document's `environment.solar` gives (its aerosol, Ångström exponent, ozone and ground
 * albedo; the rest standard), and which fields came from it: what the viewer builds its sky from.
 */
export function airColumnFromSolar(solar: Partial<EnvironmentSolar> | null | undefined): { column: Partial<AirColumn>; given: string[] } {
  const column: Partial<AirColumn> = {};
  const given: string[] = [];
  if (solar?.aerosolOpticalDepth500 != null) { column.aerosolOpticalDepth500 = solar.aerosolOpticalDepth500; given.push("aerosolOpticalDepth500"); }
  if (solar?.angstromAlpha != null) { column.angstromAlpha = solar.angstromAlpha; given.push("angstromAlpha"); }
  if (solar?.ozoneColumnCm != null) { column.ozoneDu = solar.ozoneColumnCm * 1000; given.push("ozoneColumnCm"); }
  if (solar?.groundAlbedo != null) { column.groundAlbedo = solar.groundAlbedo; given.push("groundAlbedo"); }
  return { column, given };
}

/** A homogeneous haze that matches the model along one ray at one distance. */
export interface HazeFit {
  /** Extinction, m⁻¹: the luminance-weighted transmittance at `distanceM` is exp(−β·d). */
  extinctionPerM: number;
  /** The radiance the haze tends to with distance (linear sRGB, cd/m²): in-scatter / (1 − T). */
  inscatterLinearSrgb: [number, number, number];
  /** The model's transmittance there (linear sRGB channels) and the distance it was fitted at, m. */
  transmittance: [number, number, number];
  distanceM: number;
}

/**
 * The aerial perspective of one ray as a homogeneous haze, L = L₀·T + L∞·(1 − T) with T = exp(−β·d): what
 * a rasteriser's exponential fog can draw. Exact for that ray at that distance; nearer and farther, and in
 * other directions, it is the fit's error (the offline render applies the model per pixel instead).
 */
export function hazeFit(atm: Atmosphere, eyeAltM: number, view: readonly number[], sun: readonly number[], distanceM: number, opts: ScatterOptions = {}): HazeFit {
  const r = scatterAlong(atm, eyeAltM, view, sun, [distanceM], opts);
  const d = r.distancesM[0]!;
  const T = transmittanceToLinearSrgb(atm, r.transmittance);
  const S = bandsToLinearSrgb(atm, r.radiance);
  const tLum = Math.max(1e-6, Math.min(1 - 1e-6, 0.2126 * T[0] + 0.7152 * T[1] + 0.0722 * T[2]));
  return {
    extinctionPerM: d > 0 ? -Math.log(tLum) / d : 0,
    inscatterLinearSrgb: [S[0] / (1 - tLum), S[1] / (1 - tLum), S[2] / (1 - tLum)],
    transmittance: T,
    distanceM: d,
  };
}
