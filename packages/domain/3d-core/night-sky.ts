/**
 * THE NIGHT SKY — the moon, the stars, the planets, the natural sky's own light and the glow of a city's lights in the
 * air (docs/worlds-and-runs.md § the Matrix at night; docs/research/matrix-photoreal.md § the Matrix at night).
 *
 * Every position is from the place and the instant:
 * - **The moon**: Meeus's lunar series (Astronomical Algorithms, ch. 47: ELP-2000/82 truncated at 0.002°), made
 *   topocentric on the ellipsoid by its parallax (0.011° from JPL Horizons at worst over eleven nights, night-sky.test.ts); its phase from its elongation from the sun; its illuminance outside
 *   the air from Krisciunas and Schaefer (1991, PASP 103, 1033: m = −12.73 + 0.026|α| + 4·10⁻⁹ α⁴ for phase angle α),
 *   scaled by its distance. Its light is the sun's spectrum scaled (its slight reddening by the regolith is left out).
 * - **The stars**: a catalogue's J2000 places (the Yale Bright Star Catalogue, 5th ed., Hoffleit and Warren 1991, as NASA HEASARC
 *   serves it: `parseBsc5Tdat`), carried to the date by the annual precession of Meeus (21.1), an illuminance from the V
 *   magnitude (E = 10^(−0.4 (V + 13.99)) lx, Allen's Astrophysical Quantities) and a colour from B−V (Ballesteros 2012's
 *   temperature, a black body).
 * - **The planets** Venus, Mars, Jupiter and Saturn: Standish's Keplerian elements (JPL, "Approximate Positions of the
 *   Planets", valid 1800–2050), magnitudes H + 5 log₁₀(rΔ) with a linear phase term (Mallama and Hilton 2018's H).
 * - **The natural sky's light** (airglow, zodiacal light, faint stars): 21.8 V mag/arcsec² at the zenith of a dark site,
 *   brighter toward the horizon by van Rhijn's law for a 90 km airglow layer. Synthetic: a typical value, not this night's.
 * - **A city's glow**: Garstang's model (1986, PASP 98, 364): each source cell sends its lumens up with his emission
 *   function, the air (this module's atmosphere: Rayleigh and aerosol, exponential profiles) scatters it once toward the
 *   eye, and both paths are dimmed by the same air. Single scattering only.
 *
 * Pure: no DOM, no network. Degrees outside, radians inside; ENU unit vectors (east, north, up).
 */

import { apparentSiderealTimeDeg, atmosphericRefractionDeg, DEFAULT_DELTA_T_S, julianDay, miePhase, nutation, rayleighPhase, STANDARD_PRESSURE_PA, topocentricHorizontal } from "./solar";
import { cieXYZBar, xyzToLinearSrgb } from "./spectrum";
import type { Atmosphere } from "./atmosphere";
import { WGS84_MEAN_RADIUS_M } from "@commandagi/geo-core/wgs84";

const D = Math.PI / 180;
const sinD = (x: number) => Math.sin(x * D);
const cosD = (x: number) => Math.cos(x * D);
const wrap360 = (x: number) => ((x % 360) + 360) % 360;

export interface SkyObserver {
  latDeg: number;
  lonDeg: number;
  elevationM: number;
}

/** Greenwich mean sidereal time, degrees (Meeus 12.4; UT1 ≈ UTC). */
export function gmstDeg(jd: number): number {
  const T = (jd - 2451545.0) / 36525;
  return wrap360(280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T - (T * T * T) / 38710000);
}

/** The mean obliquity of the ecliptic, degrees (Meeus 22.2, first terms). */
export function obliquityDeg(jd: number): number {
  const T = (jd - 2451545.0) / 36525;
  return 23.439291 - 0.0130042 * T;
}

/** Right ascension and declination (degrees) → a unit vector in ENU at a place and an instant (no refraction). */
export function equatorialToEnu(raDeg: number, decDeg: number, latDeg: number, lonDeg: number, jd: number): [number, number, number] {
  const H = (gmstDeg(jd) + lonDeg - raDeg) * D;
  const lat = latDeg * D, dec = decDeg * D;
  const up = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H);
  const east = -Math.cos(dec) * Math.sin(H);
  const north = Math.cos(lat) * Math.sin(dec) - Math.sin(lat) * Math.cos(dec) * Math.cos(H);
  return [east, north, up];
}

/** An ENU direction lifted by the standard refraction of its elevation (none below the horizon's limit). */
export function refracted(dir: readonly number[]): [number, number, number] {
  const el = Math.asin(Math.max(-1, Math.min(1, dir[2]!))) / D;
  const r = atmosphericRefractionDeg(el, STANDARD_PRESSURE_PA, 288.15);
  if (!r) return [dir[0]!, dir[1]!, dir[2]!];
  const h = Math.hypot(dir[0]!, dir[1]!) || 1;
  const e2 = (el + r) * D;
  return [(dir[0]! / h) * Math.cos(e2), (dir[1]! / h) * Math.cos(e2), Math.sin(e2)];
}

const EARTH_RADIUS_KM = 6378.14;
export const MEAN_MOON_DISTANCE_KM = 384_400;
/** The moon's radius, km (its angular radius is this over its distance). */
export const MOON_RADIUS_KM = 1737.4;
const AU_KM = 149_597_870.7;

export interface MoonPosition {
  /** Toward the moon from the eye, ENU, refraction included. */
  directionEnu: [number, number, number];
  elevationDeg: number;
  /** Elevation without refraction (airless: JPL Horizons' AIRLESS), degrees. */
  trueElevationDeg: number;
  azimuthDeg: number;
  /** Topocentric distance, km. */
  distanceKm: number;
  /** The angle sun–moon–eye, degrees (0 full, 180 new). */
  phaseAngleDeg: number;
  /** The lit fraction of its disc. */
  illuminatedFraction: number;
  /** Its illuminance on a surface facing it outside the air, lux. */
  illuminanceLux: number;
  angularRadiusDeg: number;
}

/**
 * The moon from a place and an instant: Meeus ch. 47's series (geocentric apparent ecliptic place and distance), to
 * equatorial, then topocentric on the ellipsoid (./solar.ts `topocentricHorizontal`: the moon's parallax is near 1°).
 * `sunDirEnu` (toward the sun) gives its phase, from the eye's own place: near new moon the parallax moves the phase.
 */
export function moonPosition(observer: SkyObserver, at: Date, sunDirEnu: readonly number[]): MoonPosition {
  const jd = julianDay(at);
  const { lonDeg: lam, latDeg: beta, distanceKm } = moonGeocentric(jd);
  const { nutationLongitudeDeg, obliquityDeg: eps } = nutation((jd + DEFAULT_DELTA_T_S / 86_400 - 2451545.0) / 36525);
  // Meeus 13.3 and 13.4: ecliptic to equatorial.
  const ra = wrap360(Math.atan2(sinD(lam) * cosD(eps) - Math.tan(beta * D) * sinD(eps), cosD(lam)) / D);
  const dec = Math.asin(sinD(beta) * cosD(eps) + cosD(beta) * sinD(eps) * sinD(lam)) / D;
  const h = topocentricHorizontal(observer, apparentSiderealTimeDeg(jd, nutationLongitudeDeg, eps), ra, dec, Math.asin(EARTH_RADIUS_KM / distanceKm) / D);
  const el = h.trueElevationDeg, az = h.azimuthDeg;
  const geo: [number, number, number] = [cosD(el) * sinD(az), cosD(el) * cosD(az), sinD(el)];
  const dir = refracted(geo);
  // The distance from the eye: the geocentric one less the eye's lift toward the moon.
  const dist = distanceKm - (EARTH_RADIUS_KM + observer.elevationM / 1000) * Math.max(0, geo[2]);
  const cosPsi = Math.max(-1, Math.min(1, geo[0] * sunDirEnu[0]! + geo[1] * sunDirEnu[1]! + geo[2] * sunDirEnu[2]!));
  const psi = Math.acos(cosPsi);
  const alpha = Math.atan2(AU_KM * Math.sin(psi), dist - AU_KM * Math.cos(psi)) / D;
  return {
    directionEnu: dir,
    elevationDeg: Math.asin(dir[2]) / D,
    trueElevationDeg: el,
    azimuthDeg: az,
    distanceKm: dist,
    phaseAngleDeg: alpha,
    illuminatedFraction: (1 + cosD(alpha)) / 2,
    illuminanceLux: moonIlluminanceLux(alpha, dist),
    angularRadiusDeg: Math.asin(MOON_RADIUS_KM / dist) / D,
  };
}

// Meeus Table 47.A: multiples of D, M, M′, F; the sine coefficient of longitude (10⁻⁶ °) and the cosine one of the
// distance (10⁻³ km). Down to 0.002° in longitude.
const LR: readonly (readonly [number, number, number, number, number, number])[] = [
  [0, 0, 1, 0, 6288774, -20905355],
  [2, 0, -1, 0, 1274027, -3699111],
  [2, 0, 0, 0, 658314, -2955968],
  [0, 0, 2, 0, 213618, -569925],
  [0, 1, 0, 0, -185116, 48888],
  [0, 0, 0, 2, -114332, -3149],
  [2, 0, -2, 0, 58793, 246158],
  [2, -1, -1, 0, 57066, -152138],
  [2, 0, 1, 0, 53322, -170733],
  [2, -1, 0, 0, 45758, -204586],
  [0, 1, -1, 0, -40923, -129620],
  [1, 0, 0, 0, -34720, 108743],
  [0, 1, 1, 0, -30383, 104755],
  [2, 0, 0, -2, 15327, 10321],
  [0, 0, 1, 2, -12528, 0],
  [0, 0, 1, -2, 10980, 79661],
  [4, 0, -1, 0, 10675, -34782],
  [0, 0, 3, 0, 10034, -23210],
  [4, 0, -2, 0, 8548, -21636],
  [2, 1, -1, 0, -7888, 24208],
  [2, 1, 0, 0, -6766, 30824],
  [1, 0, -1, 0, -5163, -8379],
  [1, 1, 0, 0, 4987, -16675],
  [2, -1, 1, 0, 4036, -12831],
  [2, 0, 2, 0, 3994, -10445],
  [4, 0, 0, 0, 3861, -11650],
  [2, 0, -3, 0, 3665, 14403],
  [0, 1, -2, 0, -2689, -7003],
  [2, 0, -1, 2, -2602, 0],
  [2, -1, -2, 0, 2390, 10056],
  [1, 0, 1, 0, -2348, 6322],
  [2, -2, 0, 0, 2236, -9884],
];
// Meeus Table 47.B: multiples of D, M, M′, F and the sine coefficient of latitude (10⁻⁶ °). Down to 0.0017°.
const B: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 0, 1, 5128122],
  [0, 0, 1, 1, 280602],
  [0, 0, 1, -1, 277693],
  [2, 0, 0, -1, 173237],
  [2, 0, -1, 1, 55413],
  [2, 0, -1, -1, 46271],
  [2, 0, 0, 1, 32573],
  [0, 0, 2, 1, 17198],
  [2, 0, 1, -1, 9266],
  [0, 0, 2, -1, 8822],
  [2, -1, 0, -1, 8216],
  [2, 0, -2, -1, 4324],
  [2, 0, 1, 1, 4200],
  [2, 1, 0, -1, -3359],
  [2, -1, -1, 1, 2463],
  [2, -1, 0, 1, 2211],
  [2, -1, -1, -1, 2065],
  [0, 1, -1, -1, -1870],
  [4, 0, -1, -1, 1828],
  [0, 1, 0, 1, -1794],
];

/**
 * The moon's geocentric apparent ecliptic longitude and latitude (degrees, of the date) and distance from the Earth's
 * centre (km): Meeus ch. 47 (ELP-2000/82 to the terms above, with Venus's, Jupiter's and the flattening's additive
 * terms) and the nutation in longitude. Meeus's full series is good to 10″; the terms left out sum to under 0.03°.
 */
export function moonGeocentric(jd: number): { lonDeg: number; latDeg: number; distanceKm: number } {
  const T = (jd + DEFAULT_DELTA_T_S / 86_400 - 2451545.0) / 36525;
  const T2 = T * T, T3 = T2 * T, T4 = T3 * T;
  const Lp = wrap360(218.3164477 + 481267.88123421 * T - 0.0015786 * T2 + T3 / 538841 - T4 / 65194000);
  const Dm = wrap360(297.8501921 + 445267.1114034 * T - 0.0018819 * T2 + T3 / 545868 - T4 / 113065000);
  const M = wrap360(357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000);
  const Mp = wrap360(134.9633964 + 477198.8675055 * T + 0.0087414 * T2 + T3 / 69699 - T4 / 14712000);
  const F = wrap360(93.272095 + 483202.0175233 * T - 0.0036539 * T2 - T3 / 3526000 + T4 / 863310000);
  const A1 = 119.75 + 131.849 * T, A2 = 53.09 + 479264.29 * T, A3 = 313.45 + 481266.484 * T;
  // The Earth's orbit's eccentricity shrinks: a term with M is scaled by E, one with 2M by E².
  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  const e = (m: number) => (Math.abs(m) === 1 ? E : Math.abs(m) === 2 ? E * E : 1);
  let sl = 0, sr = 0, sb = 0;
  for (const [d, m, mp, f, l, r] of LR) {
    const arg = d * Dm + m * M + mp * Mp + f * F;
    sl += l * e(m) * sinD(arg);
    sr += r * e(m) * cosD(arg);
  }
  for (const [d, m, mp, f, b] of B) sb += b * e(m) * sinD(d * Dm + m * M + mp * Mp + f * F);
  sl += 3958 * sinD(A1) + 1962 * sinD(Lp - F) + 318 * sinD(A2);
  sb += -2235 * sinD(Lp) + 382 * sinD(A3) + 175 * sinD(A1 - F) + 175 * sinD(A1 + F) + 127 * sinD(Lp - Mp) - 115 * sinD(Lp + Mp);
  return { lonDeg: wrap360(Lp + sl / 1e6 + nutation(T).nutationLongitudeDeg), latDeg: sb / 1e6, distanceKm: 385_000.56 + sr / 1000 };
}

/** The moon's illuminance outside the air (lux): Krisciunas and Schaefer's magnitude at phase angle α, at its distance. */
export function moonIlluminanceLux(phaseAngleDeg: number, distanceKm = MEAN_MOON_DISTANCE_KM): number {
  const a = Math.abs(phaseAngleDeg);
  // Their I* in foot-candles, 10.764 lux each.
  return 10 ** (-0.4 * (3.84 + 0.026 * a + 4e-9 * a ** 4)) * 10.764 * (MEAN_MOON_DISTANCE_KM / distanceKm) ** 2;
}

/**
 * Paints the moon's disc into a sky picture (skyEquirect's layout, linear sRGB, Y in the picture's unit per cd/m² ×
 * `unit`): its lit part by the sun's direction (Lommel–Seeliger shading), its flux the moon's illuminance through the
 * air (`transmittance`, linear sRGB) and its colour the sun's (`colour`, linear sRGB of unit luminance).
 */
export function paintMoon(sky: Float32Array, width: number, height: number, moon: MoonPosition, sunDirEnu: readonly number[], transmittance: readonly number[], colour: readonly number[], unit: number): number {
  const d = moon.directionEnu;
  if (d[2] < -0.02) return 0;
  const r = moon.angularRadiusDeg * D;
  // A basis on the sky at the moon: e1 level, e2 up the sky.
  const h = Math.hypot(d[0], d[1]) || 1;
  const e1 = [-d[1] / h, d[0] / h, 0];
  const e2 = [d[1] * e1[2]! - d[2] * e1[1]!, d[2] * e1[0]! - d[0] * e1[2]!, d[0] * e1[1]! - d[1] * e1[0]!];
  const pix: Array<[number, number]> = [];
  let sum = 0;
  const el0 = Math.asin(d[2]), az0 = Math.atan2(d[1], d[0]);
  const jr = Math.ceil(((r * 1.5) / Math.PI) * height) + 1;
  const j0 = Math.floor((el0 / Math.PI + 0.5) * height);
  for (let j = j0 - jr; j <= j0 + jr; j++) {
    if (j < 0 || j >= height) continue;
    const el = ((j + 0.5) / height - 0.5) * Math.PI;
    const ir = Math.ceil(jr / Math.max(0.05, Math.cos(el))) + 1;
    const i0 = Math.floor(((Math.PI - az0) / (2 * Math.PI)) * width);
    for (let ii = i0 - ir; ii <= i0 + ir; ii++) {
      const i = ((ii % width) + width) % width;
      const a = Math.PI - (2 * Math.PI * (i + 0.5)) / width;
      const v = [Math.cos(el) * Math.cos(a), Math.cos(el) * Math.sin(a), Math.sin(el)];
      const u = (v[0]! * e1[0]! + v[1]! * e1[1]!) / r, w = (v[0]! * e2[0]! + v[1]! * e2[1]! + v[2]! * e2[2]!) / r;
      const q = 1 - u * u - w * w;
      if (q <= 0) continue;
      const z = Math.sqrt(q);
      // The surface normal there, facing the eye; lit where it faces the sun.
      const nrm = [u * e1[0]! + w * e2[0]! - z * d[0], u * e1[1]! + w * e2[1]! - z * d[1], u * e1[2]! + w * e2[2]! - z * d[2]];
      const mu0 = nrm[0]! * sunDirEnu[0]! + nrm[1]! * sunDirEnu[1]! + nrm[2]! * sunDirEnu[2]!;
      if (mu0 <= 0) continue;
      const s = mu0 / (mu0 + z);
      const omega = ((2 * Math.PI) / width) * (Math.PI / height) * Math.cos(el);
      pix.push([(j * width + i) * 3, s]);
      sum += s * omega;
    }
  }
  if (!sum) return 0;
  // Radiance so that the disc's lit pixels carry the moon's illuminance (lux = cd/m² × sr).
  const k = (moon.illuminanceLux / sum) * unit;
  for (const [o, s] of pix) for (let c = 0; c < 3; c++) sky[o + c]! += k * s * colour[c]! * transmittance[c]!;
  return pix.length;
}

// ── the stars ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CatalogueStar {
  /** J2000 right ascension and declination, degrees. */
  raDeg: number;
  decDeg: number;
  v: number;
  bv: number;
  /** Its Harvard Revised (HR) number, the catalogue's own id. */
  hr?: number;
}

/**
 * The Yale Bright Star Catalogue as NASA HEASARC's table `bsc5p` gives it (a TDAT file: its `line[1]` names the
 * fields of each `|`-separated row) → stars with a J2000 place and a V magnitude.
 */
export function parseBsc5Tdat(text: string): CatalogueStar[] {
  const fields = /^line\[1\]\s*=\s*(.+)$/m.exec(text)?.[1]?.trim().split(/\s+/);
  if (!fields) throw new Error("parseBsc5Tdat: no line[1] field list");
  const [ra, dec, v, bv, hr] = ["ra", "dec", "vmag", "bv_color", "hr"].map((f) => fields.indexOf(f));
  const out: CatalogueStar[] = [];
  const data = text.slice(text.indexOf("<DATA>") + 6);
  for (const line of data.split("\n")) {
    const p = line.split("|");
    if (p.length < fields.length) continue;
    const r = Number.parseFloat(p[ra!]!), d = Number.parseFloat(p[dec!]!), m = Number.parseFloat(p[v!]!), c = Number.parseFloat(p[bv!]!);
    if (![r, d, m].every(Number.isFinite)) continue;
    const id = hr! >= 0 ? Number.parseInt(p[hr!]!, 10) : NaN;
    out.push({ raDeg: r, decDeg: d, v: m, bv: Number.isFinite(c) ? c : 0.6, ...(Number.isFinite(id) ? { hr: id } : {}) });
  }
  return out;
}

/**
 * The precession from J2000 to a date as a rotation (row-major 3×3) of equatorial unit vectors (x toward RA 0, z toward
 * the north pole): Meeus 21.2–21.4's ζ, z and θ, with T the Julian centuries from J2000 (UT for TT: 69 s is nothing
 * here). A rotation, so the viewer can turn every star at once on the GPU (`equatorialJ2000ToEnuMatrix`).
 */
export function precessionMatrix(jd: number): number[] {
  const T = (jd - 2451545.0) / 36525;
  const zeta = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T ** 3) / 3600;
  const z = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T ** 3) / 3600;
  const theta = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T ** 3) / 3600;
  // Rz(z) · Ry(θ) · Rz(ζ), where Rz turns RA up and Ry tips the pole toward RA 0.
  const rz = (a: number) => [cosD(a), -sinD(a), 0, sinD(a), cosD(a), 0, 0, 0, 1];
  const ry = [cosD(theta), 0, -sinD(theta), 0, 1, 0, sinD(theta), 0, cosD(theta)];
  return mul3(rz(z), mul3(ry, rz(zeta)));
}

function mul3(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!);
  return out;
}

/** A J2000 place carried to a date by the precession (`precessionMatrix`): within 0.001° of Meeus's example 21.b. */
export function precess(raDeg: number, decDeg: number, jd: number): [number, number] {
  const P = precessionMatrix(jd);
  const v = [cosD(decDeg) * cosD(raDeg), cosD(decDeg) * sinD(raDeg), sinD(decDeg)];
  const x = P[0]! * v[0]! + P[1]! * v[1]! + P[2]! * v[2]!, y = P[3]! * v[0]! + P[4]! * v[1]! + P[5]! * v[2]!, w = P[6]! * v[0]! + P[7]! * v[1]! + P[8]! * v[2]!;
  return [wrap360(Math.atan2(y, x) / D), Math.asin(Math.max(-1, Math.min(1, w))) / D];
}

/**
 * The rotation (row-major 3×3) that takes a J2000 equatorial unit vector to ENU (east, north, up) at a place and an
 * instant: the precession to the date, then the hour angle by mean sidereal time and the latitude, as
 * `equatorialToEnu` turns one place. No refraction. The viewer gives it to the star shader as one uniform.
 */
export function equatorialJ2000ToEnuMatrix(observer: SkyObserver, at: Date): number[] {
  const jd = julianDay(at);
  const lst = gmstDeg(jd) + observer.lonDeg, lat = observer.latDeg;
  // Equatorial of the date → x toward the meridian, y east, z the pole; then to east, north, up.
  const spin = [cosD(lst), sinD(lst), 0, -sinD(lst), cosD(lst), 0, 0, 0, 1];
  const toEnu = [0, 1, 0, -sinD(lat), 0, cosD(lat), cosD(lat), 0, sinD(lat)];
  return mul3(toEnu, mul3(spin, precessionMatrix(jd)));
}

/** A star's illuminance outside the air, lux, from its V magnitude (Allen: V = 0 gives 2.54 µlx). */
export const starIlluminanceLux = (v: number) => 10 ** (-0.4 * (v + 13.99));

/** A black body's colour in linear sRGB, normalised to luminance 1. */
export function blackbodyLinearSrgb(temperatureK: number): [number, number, number] {
  let X = 0, Y = 0, Z = 0;
  for (let nm = 380; nm <= 780; nm += 5) {
    const l = nm * 1e-9;
    const b = 1 / (l ** 5 * (Math.exp(0.014387769 / (l * temperatureK)) - 1));
    const [x, y, z] = cieXYZBar(nm);
    X += b * x; Y += b * y; Z += b * z;
  }
  const rgb = xyzToLinearSrgb([X / Y, 1, Z / Y]);
  return [Math.max(0, rgb[0]), Math.max(0, rgb[1]), Math.max(0, rgb[2])];
}

/** A star's temperature from B−V (Ballesteros 2012). */
export const bvTemperatureK = (bv: number) => 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));

// ── the planets ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Standish's elements at J2000 and their rates a century: a (AU), e, I, L, ϖ, Ω (degrees). */
const PLANETS: Record<string, { el: number[]; rate: number[]; H: number; phase: number }> = {
  venus: { el: [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255], rate: [0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418], H: -4.38, phase: 0.0136 },
  earth: { el: [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0], rate: [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0], H: 0, phase: 0 },
  mars: { el: [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891], rate: [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343], H: -1.6, phase: 0.016 },
  jupiter: { el: [5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909], rate: [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106], H: -9.4, phase: 0.005 },
  saturn: { el: [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448], rate: [-0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794], H: -8.9, phase: 0.044 },
};

function heliocentric(name: string, T: number): [number, number, number] {
  const p = PLANETS[name]!;
  const [a, e, I, L, w, O] = p.el.map((x, i) => x + p.rate[i]! * T) as [number, number, number, number, number, number];
  const M = wrap360(L - w + 180) - 180;
  const om = w - O;
  let E = M + (e / D) * sinD(M);
  for (let k = 0; k < 6; k++) E -= (E - (e / D) * sinD(E) - M) / (1 - e * cosD(E));
  const x = a * (cosD(E) - e), y = a * Math.sqrt(1 - e * e) * sinD(E);
  const co = cosD(om), so = sinD(om), cO = cosD(O), sO = sinD(O), cI = cosD(I), sI = sinD(I);
  return [
    (co * cO - so * sO * cI) * x + (-so * cO - co * sO * cI) * y,
    (co * sO + so * cO * cI) * x + (-so * sO + co * cO * cI) * y,
    so * sI * x + co * sI * y,
  ];
}

export interface SkyPoint {
  name: string;
  directionEnu: [number, number, number];
  v: number;
  /** Linear sRGB of unit luminance. */
  colour: [number, number, number];
}

/**
 * A planet's geocentric place at a Julian day: right ascension and declination of the date (degrees; J2000's carried by
 * the annual precession, no light time or aberration), its distances from the sun (r) and the Earth (Δ) in AU, and its
 * phase angle (degrees).
 */
export function planetEquatorial(name: "venus" | "mars" | "jupiter" | "saturn", jd: number): { raDeg: number; decDeg: number; r: number; delta: number; phaseDeg: number } {
  const T = (jd - 2451545.0) / 36525;
  const earth = heliocentric("earth", T);
  const eps = obliquityDeg(2451545.0) * D;
  const h = heliocentric(name, T);
  const g = [h[0] - earth[0], h[1] - earth[1], h[2] - earth[2]];
  const delta = Math.hypot(g[0]!, g[1]!, g[2]!), r = Math.hypot(...h);
  const xq = g[0]!, yq = Math.cos(eps) * g[1]! - Math.sin(eps) * g[2]!, zq = Math.sin(eps) * g[1]! + Math.cos(eps) * g[2]!;
  const [ra, dec] = precess(wrap360(Math.atan2(yq, xq) / D), Math.asin(zq / delta) / D, jd);
  const re = Math.hypot(...earth);
  const phaseDeg = Math.acos(Math.max(-1, Math.min(1, (r * r + delta * delta - re * re) / (2 * r * delta)))) / D;
  return { raDeg: ra, decDeg: dec, r, delta, phaseDeg };
}

/** The bright planets at an instant: direction (refracted), V magnitude, colour (their reflected sunlight's, a little warmer for Mars). */
export function planetsAt(observer: SkyObserver, at: Date): SkyPoint[] {
  const jd = julianDay(at);
  return (["venus", "mars", "jupiter", "saturn"] as const).map((name) => {
    const q = planetEquatorial(name, jd), p = PLANETS[name]!;
    return { name, directionEnu: refracted(equatorialToEnu(q.raDeg, q.decDeg, observer.latDeg, observer.lonDeg, jd)), v: p.H + 5 * Math.log10(q.r * q.delta) + p.phase * q.phaseDeg, colour: blackbodyLinearSrgb(name === "mars" ? 4200 : 5600) };
  });
}

/** The catalogue's stars at an instant, brighter than `vMax`: direction (refracted), V and colour. */
export function starsAt(stars: readonly CatalogueStar[], observer: SkyObserver, at: Date, vMax = 6.5): SkyPoint[] {
  const jd = julianDay(at);
  const out: SkyPoint[] = [];
  const colours = new Map<number, [number, number, number]>();
  for (const s of stars) {
    if (s.v > vMax) continue;
    const [ra, dec] = precess(s.raDeg, s.decDeg, jd);
    const dir = equatorialToEnu(ra, dec, observer.latDeg, observer.lonDeg, jd);
    if (dir[2] < -0.05) continue;
    const key = Math.round(s.bv * 20);
    if (!colours.has(key)) colours.set(key, blackbodyLinearSrgb(bvTemperatureK(key / 20)));
    out.push({ name: "", directionEnu: refracted(dir), v: s.v, colour: colours.get(key)! });
  }
  return out;
}

/**
 * Adds points of light (stars, planets) to a sky picture, each its illuminance through the air (`transmittance(dir)`,
 * linear sRGB) spread over the pixel it falls in (the picture's radiance × the pixel's solid angle = its lux).
 */
export function paintPoints(sky: Float32Array, width: number, height: number, points: readonly SkyPoint[], transmittance: (dir: readonly number[]) => readonly number[], unit: number): number {
  let n = 0;
  for (const p of points) {
    const d = p.directionEnu;
    if (d[2] <= 0) continue;
    const el = Math.asin(d[2]), az = Math.atan2(d[1], d[0]);
    const j = Math.min(height - 1, Math.floor((el / Math.PI + 0.5) * height));
    const i = ((Math.floor(((Math.PI - az) / (2 * Math.PI)) * width) % width) + width) % width;
    const omega = ((2 * Math.PI) / width) * (Math.PI / height) * Math.cos(((j + 0.5) / height - 0.5) * Math.PI);
    const L = (starIlluminanceLux(p.v) / omega) * unit;
    const t = transmittance(d);
    const o = (j * width + i) * 3;
    for (let c = 0; c < 3; c++) sky[o + c]! += L * p.colour[c]! * t[c]!;
    n++;
  }
  return n;
}

// ── the natural sky's own light ─────────────────────────────────────────────────────────────────────────────────

/** The natural night sky at a dark site's zenith, V mag/arcsec² (typical of solar minimum to mean activity): synthetic. */
export const NATURAL_SKY_ZENITH_MAG = 21.8;
/** Luminance of a surface brightness in V mag/arcsec², cd/m² (10.8 × 10⁴ × 10^(−0.4 m)). */
export const magArcsec2ToCdM2 = (m: number) => 1.08e5 * 10 ** (-0.4 * m);

/** The natural sky's luminance in a direction (cd/m²): its zenith value × van Rhijn's factor for a layer 90 km up. */
export function naturalSkyLuminance(elevationRad: number, zenithMag = NATURAL_SKY_ZENITH_MAG): number {
  const z = Math.PI / 2 - Math.max(0, elevationRad);
  const k = 6371 / (6371 + 90);
  return magArcsec2ToCdM2(zenithMag) / Math.sqrt(1 - k * k * Math.sin(z) ** 2);
}

// ── a city's glow ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A cell of light on the ground: its place in the eye's ENU frame (m; the frame's origin at sea level under the eye, so a
 * point's height above sea level is z + (x² + y²)/2R), its lumens and their colour (linear sRGB, luminance 1).
 */
export interface GlowSource {
  x: number;
  y: number;
  z: number;
  lumens: number;
  colour: readonly number[];
}

/** Garstang's city: a share F of the light goes straight up, the rest down onto ground of reflectance G. */
export const GARSTANG = Object.freeze({ F: 0.15, G: 0.15 });

/**
 * Garstang's emission function: a source's intensity (cd per lumen) at zenith angle ψ in the upper hemisphere:
 * (2G(1 − F) cos ψ + 0.554 F ψ⁴) / 2π. Its integral over the hemisphere is G(1 − F) + F.
 */
export function garstangIntensity(psi: number, F = GARSTANG.F, G = GARSTANG.G): number {
  if (psi > Math.PI / 2) return 0;
  return (2 * G * (1 - F) * Math.cos(psi) + 0.554 * F * psi ** 4) / (2 * Math.PI);
}

/** The air's coefficients at three wavelengths standing for linear sRGB's channels (612, 549, 465 nm), at sea level. */
export function glowAir(atm: Atmosphere): { betaR: number[]; betaMs: number[]; betaMe: number[]; HR: number; HM: number; g: number } {
  const at = (arr: Float64Array, nm: number) => {
    let k = 0;
    while (k < atm.bands - 2 && atm.nm[k + 1]! < nm) k++;
    const f = Math.max(0, Math.min(1, (nm - atm.nm[k]!) / (atm.nm[k + 1]! - atm.nm[k]!)));
    return arr[k]! * (1 - f) + arr[k + 1]! * f;
  };
  const nms = [612, 549, 465];
  return { betaR: nms.map((n) => at(atm.betaR, n)), betaMs: nms.map((n) => at(atm.betaMs, n)), betaMe: nms.map((n) => at(atm.betaMe, n)), HR: atm.scaleHeightR, HM: atm.column.aerosolScaleHeightM, g: atm.column.aerosolAsymmetry };
}

const EARTH_R_M = WGS84_MEAN_RADIUS_M;
const heightOf = (x: number, y: number, z: number) => Math.max(0, z + (x * x + y * y) / (2 * EARTH_R_M));

/**
 * The air's optical depth (R, G, B) along a straight path of length r between heights a and b above sea level:
 * exponential profiles, so the mean density between two heights is H (e^(−a/H) − e^(−b/H)) / (b − a).
 */
function pathDepth(air: ReturnType<typeof glowAir>, a: number, b: number, r: number, out: number[]): void {
  const mean = (H: number) => (Math.abs(b - a) < 1 ? Math.exp(-a / H) : (H * (Math.exp(-a / H) - Math.exp(-b / H))) / (b - a));
  const dR = mean(air.HR), dM = mean(air.HM);
  for (let c = 0; c < 3; c++) out[c] = (air.betaR[c]! * dR + air.betaMe[c]! * dM) * r;
}

/**
 * The city's light scattered toward the eye along one view direction (single scattering), linear sRGB in cd/m², at
 * each distance in `stopsM` (ascending): the glow in the air in front of a surface there, and at the last stop the
 * sky's. The eye is `eyeAltM` above sea level at the frame's origin; heights include the Earth's curvature, the
 * geometry is the flat frame's.
 */
export function cityGlowAlong(air: ReturnType<typeof glowAir>, eyeAltM: number, dir: readonly number[], sources: readonly GlowSource[], stopsM: readonly number[], steps = 48): number[][] {
  const out: number[][] = stopsM.map(() => [0, 0, 0]);
  const tEnd = stopsM[stopsM.length - 1]!;
  const edges: number[] = [];
  for (let s = 1; s <= steps; s++) edges.push(tEnd * (s / steps) ** 2);
  for (const s of stopsM) edges.push(s);
  edges.sort((a, b) => a - b);
  const L = [0, 0, 0], tau = [0, 0, 0], d = [0, 0, 0];
  const hS = sources.map((s) => heightOf(s.x, s.y, s.z));
  let prev = 0, si = 0;
  for (const t1 of edges) {
    const dt = t1 - prev;
    if (dt > 1e-6) {
      const t = 0.5 * (prev + t1);
      const px = dir[0]! * t, py = dir[1]! * t, pz = eyeAltM + dir[2]! * t;
      const hP = heightOf(px, py, pz);
      const eR = Math.exp(-hP / air.HR), eM = Math.exp(-hP / air.HM);
      const sc = [0, 0, 0];
      for (let k = 0; k < sources.length; k++) {
        const s = sources[k]!;
        const dx = px - s.x, dy = py - s.y, dz = pz - s.z;
        if (dz <= 0) continue;
        const r2 = dx * dx + dy * dy + dz * dz, r = Math.sqrt(r2);
        const I = s.lumens * garstangIntensity(Math.acos(dz / r));
        if (I <= 0) continue;
        pathDepth(air, hS[k]!, hP, r, d);
        // Scattering angle: the light travels S → P, then on to the eye along −dir.
        const cosTh = -(dx * dir[0]! + dy * dir[1]! + dz * dir[2]!) / r;
        const pR = rayleighPhase(cosTh), pM = miePhase(cosTh, air.g);
        for (let c = 0; c < 3; c++) sc[c]! += ((I * Math.exp(-d[c]!)) / r2) * s.colour[c]! * (air.betaR[c]! * eR * pR + air.betaMs[c]! * eM * pM);
      }
      for (let c = 0; c < 3; c++) {
        const ext = air.betaR[c]! * eR + air.betaMe[c]! * eM;
        const seg = Math.exp(-ext * dt);
        L[c]! += Math.exp(-tau[c]!) * sc[c]! * (ext > 1e-12 ? (1 - seg) / ext : dt);
        tau[c]! += ext * dt;
      }
      prev = t1;
    }
    while (si < stopsM.length && stopsM[si]! <= prev + 1e-6) { out[si] = [L[0]!, L[1]!, L[2]!]; si++; }
  }
  return out;
}

/**
 * The upward illuminance from the sources on a level plane `heightM` above sea level at (x, y) of the eye's frame
 * (linear sRGB, lux): what lights a cloud layer's base from below, through the same air.
 */
export function upwardIlluminance(air: ReturnType<typeof glowAir>, sources: readonly GlowSource[], x: number, y: number, heightM: number): number[] {
  const E = [0, 0, 0], d = [0, 0, 0];
  for (const s of sources) {
    const hS = heightOf(s.x, s.y, s.z);
    const dz = heightM - hS;
    if (dz <= 0) continue;
    const dx = x - s.x, dy = y - s.y;
    const r2 = dx * dx + dy * dy + dz * dz, r = Math.sqrt(r2);
    const I = s.lumens * garstangIntensity(Math.acos(dz / r));
    pathDepth(air, hS, heightM, r, d);
    for (let c = 0; c < 3; c++) E[c]! += ((I * Math.exp(-d[c]!)) / r2) * (dz / r) * s.colour[c]!;
  }
  return E;
}
