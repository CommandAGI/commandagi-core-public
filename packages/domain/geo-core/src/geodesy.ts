// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): WGS84 geodesy: ECEF, ENU tangent planes, gravity by latitude and height.
// WGS84 GEODESY — the datum a georeferenced world stands on, and where its gravity comes from.
//
// WHY THIS EXISTS. `gravity: [0, 0, -9.81]` is a fallback wearing the costume of a constant. It is not
// the gravity anywhere: it is ~0.03 % low at the equator, ~0.2 % high at the pole, and it does not
// change with altitude at all. For a world that claims to be a digital twin of a REAL place, the
// gravity is a derivable property of WHERE THAT PLACE IS — so a georeferenced document derives it,
// and only a deliberately non-terrestrial scene (a lunar rover, a zero-g rig) states it outright.
//
//   ── THE FRAME QUESTION, ANSWERED ONCE ────────────────────────────────────────────────────────────
//   The solver does NOT run in planet-centred coordinates, and this is not a shortcut. Rapier's
//   internals are f32. At Earth radius (6.378e6 m) an f32 holds ~0.5 m of resolution, so a 1 mm
//   contact tolerance is nine orders of magnitude below the representable step and every stack,
//   joint and friction cone would be pure noise. A planetary world therefore runs in a LOCAL
//   TANGENT-PLANE (ENU) frame anchored at a geodetic origin, and the ellipsoid is present as the
//   DATUM that frame is defined against — not as a 6371 km mesh.
//
//   That is the standard choice in flight simulation, robotics (ROS `map`/`utm`) and geodesy itself,
//   and it costs exactly one thing, which is measurable and therefore boundable: over a patch of
//   extent d the plumb line tilts by ~d/R. {@link tangentPlaneTilt} computes it and
//   {@link assertPatchExtent} refuses a patch that exceeds a stated tolerance, so the limit fails
//   loudly instead of quietly becoming wrong at the edges.
//   ─────────────────────────────────────────────────────────────────────────────────────────────────
//
// UNITS. **Everything in this module is SI — metres, radians, m/s².** Mixing SI with the engine's
// millimetres is the single likeliest bug here, so the boundary is drawn at this file: nothing inside
// it knows what a millimetre is.
//
// This header used to say "`world.ts` scales SI gravity ×1000", and it does not. `world.ts:375` reads
// `const gravitySI = [...this.environment.gravityMps2]` and hands that through UNCONVERTED to
// `RigidWorld`, which passes it straight to `new RAPIER.World({x, y, z})` (`rigid.ts:534-535`) — Rapier
// works in metres, so SI in is correct there and a ×1000 would have been a hundred-g world. The kernels
// that DO work in millimetres each convert for themselves, at their own step (`fluid.ts:344`), which is
// the honest arrangement and not the one the sentence described. Two files carried that sentence, and
// they are the two files whoever next touches gravity is most likely to read.
//
// VALIDATION. Every formula below is from a published standard (NIMA TR8350.2, "Department of Defense
// World Geodetic System 1984"), and `geodesy.test.ts` checks each against values that standard
// PUBLISHES rather than against this code's own output — the equatorial and polar normal gravity, the
// free-air gradient in mGal/m, the semi-minor axis, the flattening of a known ECEF point. That is the
// distinction `CLAUDE.md` draws between a test and a lock-in: these numbers exist independently of
// this file and disagreeing with them is a defect, not a difference of opinion.

/** A geodetic position on a datum: latitude/longitude in DEGREES, height above the ellipsoid in METRES. */
export interface Geodetic {
  latDeg: number;
  lonDeg: number;
  /** Height above the ELLIPSOID (not above the geoid / mean sea level — see {@link ellipsoidalVsOrthometric}). */
  heightM: number;
}

/**
 * THE FRAME IS PART OF THE TYPE, not just of the parameter name.
 *
 * `Ecef` and `Enu` were both `[number, number, number]` — literally the same type — so
 * `ecefToEnu(someEnu, origin)` compiled, and the only thing standing between an earth-centred position
 * (magnitude ~6.37e6 m, pointing at the planet's centre) and a local offset (metres from a site) was
 * that somebody read the parameter name. The two are not near-misses: mixing them puts a body six
 * thousand kilometres from where it belongs, and the arithmetic downstream does not complain.
 *
 * The brand is a PHANTOM property with a distinct literal type on each side. Two consequences, both
 * deliberate:
 *
 *   • it is OPTIONAL, so a fresh tuple literal `[x, y, z]` is still assignable to either — every
 *     construction site in this file and every caller keeps working, and nothing has to route through
 *     a wrapper function;
 *   • the two literal types are DISJOINT, so an `Enu` is not assignable to an `Ecef` and vice versa —
 *     `"enu" | undefined` does not satisfy `"ecef" | undefined`. That is the whole check.
 *
 * Nothing ever writes the property, so this costs exactly zero bytes and zero instructions at runtime.
 * `graphics` brands a 2D point the other way — a real `__space` field written on every point and read
 * back nowhere — which pays for the safety twice and collects once.
 */
declare const FRAME: unique symbol;

/** An earth-centred, earth-fixed cartesian position, metres. */
export type Ecef = [number, number, number] & { readonly [FRAME]?: "ecef" };

/** A local east/north/up offset from a georeferenced origin, metres. This is the frame the solver runs in. */
export type Enu = [number, number, number] & { readonly [FRAME]?: "enu" };

/**
 * A reference ellipsoid, by its DEFINING parameters. Everything else is derived, so a datum can never
 * hold a semi-minor axis that disagrees with its own flattening.
 */
export interface Ellipsoid {
  name: string;
  /** Semi-major axis (m). */
  a: number;
  /** Flattening, f = (a−b)/a. */
  f: number;
  /** Geocentric gravitational constant GM (m³/s²), including the atmosphere. */
  gm: number;
  /** Angular velocity of rotation (rad/s). */
  omega: number;
}

/**
 * WGS84 — the datum GPS reports in, which is what makes it the right default: every real capture that
 * could ever land in a world document arrives already expressed in it.
 *
 * These four are the DEFINING parameters of the standard. `b`, `e²` and the normal gravity constants
 * are all derived below rather than transcribed, because a transcribed derived value is a second
 * source of truth that can drift from the first.
 *
 * THEY ALSO EXIST IN `@commandagi/geo-core`, and that is not a fork. `check-geo-substrate` flags a
 * loose ellipsoid parameter because the failure it hunts is an UNNAMED one — a `6_378_137` inlined
 * into an expression, which is what `terrain.ts` carried in three places until it was pointed at this
 * object. These are the transcribed defining constants of NIMA TR8350.2, named, cited, and asserted
 * against the standard by this package's own tests. Two transcriptions of a standard that each check
 * themselves against it cannot drift the way two derivations can; and sim-core sits beside geo-core
 * rather than above it, so reaching for it here would make the physics substrate depend on the
 * geospatial one for four numbers.
 */
// @geo-substrate-ok: the four DEFINING constants of NIMA TR8350.2, transcribed once, cited, and asserted against the standard — sim-core is geo-core's peer, not its consumer
export const WGS84: Ellipsoid = {
  name: "WGS84",
  a: 6_378_137.0,
  f: 1 / 298.257223563,
  gm: 3.986004418e14,
  omega: 7.292115e-5,
};

/** Semi-minor axis (m), b = a(1−f). */
export function semiMinorAxis(el: Ellipsoid = WGS84): number {
  return el.a * (1 - el.f);
}

/** First eccentricity squared, e² = f(2−f). */
export function eccentricitySquared(el: Ellipsoid = WGS84): number {
  return el.f * (2 - el.f);
}

/** Second eccentricity squared, e′² = e²/(1−e²). */
export function secondEccentricitySquared(el: Ellipsoid = WGS84): number {
  const e2 = eccentricitySquared(el);
  return e2 / (1 - e2);
}

/**
 * The dimensionless ratio m = ω²a²b/GM — centrifugal to gravitational at the equator. It appears in
 * both the normal-gravity constants and the altitude correction, so it is derived once.
 */
export function gravityRatioM(el: Ellipsoid = WGS84): number {
  const b = semiMinorAxis(el);
  return (el.omega ** 2 * el.a ** 2 * b) / el.gm;
}

const DEG = Math.PI / 180;

/**
 * Somigliana's auxiliary functions of the second eccentricity, q₀ and q₀′ (TR8350.2 eq. 4-1).
 *
 * The naive forms — q₀ = ½[(1+3/e′²)·arctan e′ − 3/e′] and q₀′ = 3(1+1/e′²)(1 − arctan e′/e′) − 1 —
 * CANCEL: both are differences of quantities near 36.5 whose result is near 2.7e-3, so roughly four
 * significant figures are lost. **Measured, at WGS84's eccentricity that is not fatal** — f64 has 16
 * digits, 12 survive, and the two routes agree to 1.3e-12 m/s², far inside the 3.5e-11 that separates
 * either from the standard's ten published digits. Saying otherwise would be overstating the case, so:
 * the series is not a bug fix.
 *
 * It is used because the accuracy must not DEPEND on that margin. The cancellation gets worse as the
 * body gets rounder (e′ → 0 drives both differences to zero while the terms stay near 3/e′), so the
 * naive form degrades exactly where a caller would least expect it — a nearly spherical moon or a
 * deliberately spherical test datum, where q₀ collapses to noise and normal gravity comes out NaN or
 * wildly wrong. `geodesy.test.ts` demonstrates that on an f = 1e-8 ellipsoid. The series expansions
 * below are the same functions with the cancellation done algebraically instead of numerically, and
 * they are uniformly accurate:
 *
 *   q₀  = e′³·Σ_{k≥0} (−1)^k · 2(k+1) / ((2k+3)(2k+5)) · e′^{2k}
 *   q₀′ = e′²·Σ_{k≥0} (−1)^k · 6       / ((2k+3)(2k+5)) · e′^{2k}
 *
 * e′² ≈ 6.7e-3, so each term is ~150× smaller than the last and about a dozen reach f64 precision.
 */
function somiglianaQ(el: Ellipsoid): { q0: number; q0p: number } {
  const ep2 = secondEccentricitySquared(el);
  const ep = Math.sqrt(ep2);
  let q0 = 0;
  let q0p = 0;
  let power = 1; // e′^{2k}
  for (let k = 0; k < 40; k++) {
    const denom = (2 * k + 3) * (2 * k + 5);
    const sign = k % 2 === 0 ? 1 : -1;
    q0 += (sign * 2 * (k + 1) * power) / denom;
    q0p += (sign * 6 * power) / denom;
    power *= ep2;
  }
  return { q0: q0 * ep ** 3, q0p: q0p * ep2 };
}

/**
 * NORMAL GRAVITY AT THE EQUATOR (m/s²), from the closed form in the WGS84 standard rather than the
 * published rounded value, so it stays consistent with whatever ellipsoid is passed in:
 *
 *   γ_e = GM/(a·b) · (1 − m − (m·e′·q₀′)/(6·q₀))
 *
 * For WGS84 it returns 9.7803253359 m/s², which is the value the standard publishes — and that
 * agreement is the test (`geodesy.test.ts`), not an assumption.
 */
export function normalGravityEquator(el: Ellipsoid = WGS84): number {
  const b = semiMinorAxis(el);
  const ep = Math.sqrt(secondEccentricitySquared(el));
  const m = gravityRatioM(el);
  const { q0, q0p } = somiglianaQ(el);
  return (el.gm / (el.a * b)) * (1 - m - (m * ep * q0p) / (6 * q0));
}

/**
 * NORMAL GRAVITY AT THE POLE (m/s²):
 *
 *   γ_p = GM/a² · (1 + (m·e′·q₀′)/(3·q₀))
 *
 * For WGS84: 9.8321849379.
 */
export function normalGravityPole(el: Ellipsoid = WGS84): number {
  const ep = Math.sqrt(secondEccentricitySquared(el));
  const m = gravityRatioM(el);
  const { q0, q0p } = somiglianaQ(el);
  return (el.gm / el.a ** 2) * (1 + (m * ep * q0p) / (3 * q0));
}

/**
 * NORMAL GRAVITY on the ellipsoid surface at geodetic latitude φ — Somigliana's closed formula
 * (TR8350.2 eq. 4-1):
 *
 *   γ(φ) = γ_e · (1 + k·sin²φ) / √(1 − e²·sin²φ),    k = (b·γ_p)/(a·γ_e) − 1
 *
 * Exact at both poles and the equator by construction, and within a milligal of the full series
 * everywhere between. This is the number a georeferenced world's gravity magnitude comes from.
 */
export function normalGravity(latDeg: number, el: Ellipsoid = WGS84): number {
  const ge = normalGravityEquator(el);
  const gp = normalGravityPole(el);
  const b = semiMinorAxis(el);
  const e2 = eccentricitySquared(el);
  const k = (b * gp) / (el.a * ge) - 1;
  const s2 = Math.sin(latDeg * DEG) ** 2;
  return (ge * (1 + k * s2)) / Math.sqrt(1 - e2 * s2);
}

/**
 * NORMAL GRAVITY AT ALTITUDE (m/s²) — the second-order height correction (TR8350.2 eq. 4-3):
 *
 *   γ_h = γ · [ 1 − (2/a)(1 + f + m − 2f·sin²φ)·h + (3/a²)·h² ]
 *
 * The linear coefficient is the FREE-AIR GRADIENT, ≈ 3.086e-6 s⁻² (0.3086 mGal/m) — a number
 * published independently of this formula, which is why the test asserts against it. Valid to
 * sub-milligal for the altitudes a simulated world occupies; it is a Taylor expansion, so it is not
 * an orbital gravity model and does not pretend to be.
 */
export function normalGravityAtHeight(
  latDeg: number,
  heightM: number,
  el: Ellipsoid = WGS84,
): number {
  const g = normalGravity(latDeg, el);
  const m = gravityRatioM(el);
  const s2 = Math.sin(latDeg * DEG) ** 2;
  const c1 = (2 / el.a) * (1 + el.f + m - 2 * el.f * s2);
  return g * (1 - c1 * heightM + (3 / el.a ** 2) * heightM ** 2);
}

/** Radius of curvature in the prime vertical (m), N = a/√(1−e²sin²φ). */
export function primeVerticalRadius(latDeg: number, el: Ellipsoid = WGS84): number {
  const e2 = eccentricitySquared(el);
  return el.a / Math.sqrt(1 - e2 * Math.sin(latDeg * DEG) ** 2);
}

/** Geodetic → ECEF. Exact (no iteration): the forward direction is closed-form. */
export function geodeticToEcef(p: Geodetic, el: Ellipsoid = WGS84): Ecef {
  const e2 = eccentricitySquared(el);
  const lat = p.latDeg * DEG;
  const lon = p.lonDeg * DEG;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const n = el.a / Math.sqrt(1 - e2 * sinLat ** 2);
  return [
    (n + p.heightM) * cosLat * Math.cos(lon),
    (n + p.heightM) * cosLat * Math.sin(lon),
    (n * (1 - e2) + p.heightM) * sinLat,
  ];
}

/**
 * ECEF → geodetic, by Heikkinen's exact closed-form solution of Ferrari's quartic.
 *
 * Closed-form rather than the usual Bowring iteration on purpose: an iteration's accuracy depends on
 * its stopping rule, and a georeference that silently loses a millimetre per round trip is the sort of
 * thing that shows up much later as terrain that does not line up with the capture that produced it.
 * This inverts the forward transform to within floating-point noise at every latitude.
 */
export function ecefToGeodetic(p: Ecef, el: Ellipsoid = WGS84): Geodetic {
  const [x, y, z] = p;
  const a = el.a;
  const b = semiMinorAxis(el);
  const e2 = eccentricitySquared(el);
  const ep2 = secondEccentricitySquared(el);
  const r = Math.hypot(x, y);

  // On the spin axis the longitude is undefined and Heikkinen's r0 term degenerates; the answer is
  // exact and trivial there, so it is taken directly rather than approached numerically.
  if (r < 1e-9) {
    return {
      latDeg: z >= 0 ? 90 : -90,
      lonDeg: 0,
      heightM: Math.abs(z) - b,
    };
  }

  const F = 54 * b ** 2 * z ** 2;
  const G = r ** 2 + (1 - e2) * z ** 2 - e2 * (a ** 2 - b ** 2);
  const c = (e2 ** 2 * F * r ** 2) / G ** 3;
  const s = Math.cbrt(1 + c + Math.sqrt(c ** 2 + 2 * c));
  const P = F / (3 * (s + 1 / s + 1) ** 2 * G ** 2);
  const Q = Math.sqrt(1 + 2 * e2 ** 2 * P);
  const r0 =
    -(P * e2 * r) / (1 + Q) +
    Math.sqrt(
      Math.max(
        0,
        (a ** 2 / 2) * (1 + 1 / Q) - (P * (1 - e2) * z ** 2) / (Q * (1 + Q)) - (P * r ** 2) / 2,
      ),
    );
  const U = Math.hypot(r - e2 * r0, z);
  const V = Math.sqrt((r - e2 * r0) ** 2 + (1 - e2) * z ** 2);
  const z0 = (b ** 2 * z) / (a * V);
  return {
    latDeg: Math.atan((z + ep2 * z0) / r) / DEG,
    lonDeg: Math.atan2(y, x) / DEG,
    heightM: U * (1 - b ** 2 / (a * V)),
  };
}

/**
 * The local east/north/up basis at a geodetic position, as ECEF unit row vectors.
 *
 * `up` is the ELLIPSOID NORMAL, which is what makes this the frame normal gravity is defined in:
 * normal gravity is by construction perpendicular to the ellipsoid, so in this basis gravity at the
 * origin is exactly `[0, 0, −γ]` with no horizontal component to model.
 */
export function enuBasis(latDeg: number, lonDeg: number): { east: Ecef; north: Ecef; up: Ecef } {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  const sLat = Math.sin(lat);
  const cLat = Math.cos(lat);
  const sLon = Math.sin(lon);
  const cLon = Math.cos(lon);
  return {
    east: [-sLon, cLon, 0],
    north: [-sLat * cLon, -sLat * sLon, cLat],
    up: [cLat * cLon, cLat * sLon, sLat],
  };
}

function dot(a: Ecef, b: Ecef): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** ECEF → local ENU offset from `origin` (metres). */
export function ecefToEnu(p: Ecef, origin: Geodetic, el: Ellipsoid = WGS84): Enu {
  const o = geodeticToEcef(origin, el);
  const d: Ecef = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  const { east, north, up } = enuBasis(origin.latDeg, origin.lonDeg);
  return [dot(d, east), dot(d, north), dot(d, up)];
}

/** Local ENU offset from `origin` → ECEF (the inverse of {@link ecefToEnu}). */
export function enuToEcef(p: Enu, origin: Geodetic, el: Ellipsoid = WGS84): Ecef {
  const o = geodeticToEcef(origin, el);
  const { east, north, up } = enuBasis(origin.latDeg, origin.lonDeg);
  return [
    o[0] + p[0] * east[0] + p[1] * north[0] + p[2] * up[0],
    o[1] + p[0] * east[1] + p[1] * north[1] + p[2] * up[1],
    o[2] + p[0] * east[2] + p[1] * north[2] + p[2] * up[2],
  ];
}

/** Geodetic → local ENU offset from `origin`, the transform an ingest applies to real-world coordinates. */
export function geodeticToEnu(p: Geodetic, origin: Geodetic, el: Ellipsoid = WGS84): Enu {
  return ecefToEnu(geodeticToEcef(p, el), origin, el);
}

/** Local ENU offset from `origin` → geodetic, the transform that turns a simulated pose back into a place. */
export function enuToGeodetic(p: Enu, origin: Geodetic, el: Ellipsoid = WGS84): Geodetic {
  return ecefToGeodetic(enuToEcef(p, origin, el), el);
}

/**
 * GRAVITY AT A POINT IN THE LOCAL FRAME (m/s², ENU components) — the position-dependent field, not a
 * constant.
 *
 * Derived rather than approximated: the offset is carried back to a geodetic position, normal gravity
 * is evaluated at ITS latitude and height, the direction is that point's own ellipsoid normal, and
 * the result is expressed in the ORIGIN's basis. So this captures both effects a flat `-9.81` throws
 * away — the plumb line tilting toward the origin as you move away from it, and the magnitude falling
 * off with altitude.
 *
 * A rigid solver takes ONE world gravity vector, so a run uses {@link uniformGravityEnu} (this
 * function at the origin) and {@link tangentPlaneTilt} states what that costs at the patch edge. This
 * function is what makes that statement a measurement instead of a hand-wave, and it is also what a
 * per-body gravity field would consume if a world ever needs one.
 */
export function gravityEnu(origin: Geodetic, offset: Enu = [0, 0, 0], el: Ellipsoid = WGS84): Enu {
  const at = enuToGeodetic(offset, origin, el);
  const g = normalGravityAtHeight(at.latDeg, at.heightM, el);
  // The local plumb direction is that point's ellipsoid normal, re-expressed in the origin's basis.
  const upThere = enuBasis(at.latDeg, at.lonDeg).up;
  const o = enuBasis(origin.latDeg, origin.lonDeg);
  return [-g * dot(upThere, o.east), -g * dot(upThere, o.north), -g * dot(upThere, o.up)];
}

/**
 * The single gravity vector a georeferenced world hands the solver: normal gravity at the origin, in
 * the origin's own ENU frame. Exactly `[0, 0, −γ]` — the horizontal components are zero by the
 * definition of normal gravity, and asserting that is one of the tests.
 */
export function uniformGravityEnu(origin: Geodetic, el: Ellipsoid = WGS84): Enu {
  return gravityEnu(origin, [0, 0, 0], el);
}

/**
 * THE COST OF THE TANGENT PLANE, in radians: how far the true plumb line at `extentM` from the origin
 * has rotated away from the origin's vertical.
 *
 * Measured by evaluating the field, not by the d/R rule of thumb — so it stays correct if the datum
 * changes and it accounts for latitude. Reported so a caller can decide, and enforced by
 * {@link assertPatchExtent} so nobody has to remember to.
 */
export function tangentPlaneTilt(origin: Geodetic, extentM: number, el: Ellipsoid = WGS84): number {
  // North is the worse direction: the meridian radius of curvature is smaller than the prime vertical
  // one everywhere except the poles, so the plumb line turns faster along it. Taking the max of the
  // two keeps this an upper bound rather than a direction-dependent number.
  const worst = [
    gravityEnu(origin, [extentM, 0, 0], el),
    gravityEnu(origin, [0, extentM, 0], el),
  ].map((g) => {
    const mag = Math.hypot(g[0], g[1], g[2]);
    // The angle between this gravity vector and the origin's straight-down.
    return Math.acos(Math.min(1, Math.max(-1, -g[2] / mag)));
  });
  return Math.max(...worst);
}

/**
 * Refuse a patch whose tangent-plane error exceeds `toleranceRad`.
 *
 * This is the loud failure the frame decision needs. Without it, a world georeferenced at one point
 * and populated with terrain 200 km away would run with gravity pointing 1.8° off vertical at the far
 * edge — everything would still simulate, nothing would report anything, and a robot would drift
 * downhill on flat ground for reasons no log could explain. The default tolerance, 1 mrad, is the
 * angle at which a 1 m/s² lateral bias reaches 1 mm/s² — about the point at which it stops being
 * lost in solver noise. It corresponds to a patch radius of roughly 6.4 km.
 */
export function assertPatchExtent(
  origin: Geodetic,
  extentM: number,
  toleranceRad = 1e-3,
  el: Ellipsoid = WGS84,
): void {
  const tilt = tangentPlaneTilt(origin, extentM, el);
  if (tilt > toleranceRad) {
    throw new Error(
      `georeferenced patch extends ${(extentM / 1000).toFixed(1)} km from its origin, where the ` +
        `plumb line has tilted ${(tilt * 1000).toFixed(2)} mrad from the local vertical — past the ` +
        `${(toleranceRad * 1000).toFixed(2)} mrad tolerance. A tangent-plane frame cannot represent ` +
        `this; split the world into patches with their own origins, each anchored near its own content.`,
    );
  }
}

/**
 * ELLIPSOIDAL vs ORTHOMETRIC HEIGHT — named so the difference is impossible to ignore.
 *
 * Every height in this module is above the ELLIPSOID, because that is what the transforms are defined
 * against and what a GPS fix natively reports. Most published elevation data (SRTM, and the terrain
 * tiles the Matrix ingests) is ORTHOMETRIC — above the GEOID, i.e. mean sea level — and the two differ
 * by the geoid undulation N, which reaches −106 m near India and +85 m near Iceland:
 *
 *   h (ellipsoidal) = H (orthometric) + N (geoid undulation)
 *
 * Applying an orthometric elevation as an ellipsoidal height therefore misplaces terrain vertically by
 * up to ~100 m. For a single self-consistent patch that is a constant offset and physically harmless
 * (everything in the patch shifts together, and gravity changes by 3e-4 m/s² over 100 m). It is NOT
 * harmless when two sources are mixed, or when a simulated pose is exported back as a real-world
 * coordinate.
 *
 * There is no EGM96/EGM2008 geoid model here — that is a 2 MB+ coefficient set and shipping a
 * truncated one would be exactly the kind of silent substitution this stack has been removing. So the
 * height CONVENTION is carried explicitly instead, and a consumer that mixes conventions can say so.
 */
export type HeightDatum = "ellipsoidal" | "orthometric";

export function ellipsoidalVsOrthometric(): string {
  return "h_ellipsoidal = H_orthometric + N_geoid; no geoid model is bundled, so the convention travels with the data";
}

/**
 * A GEOREFERENCE — what ties a local simulated frame to a real place on a real datum.
 *
 * This is the whole content of "the world is somewhere". A document carrying one has a derivable
 * gravity, can place real captured geometry, and can report a simulated pose back as a coordinate
 * somebody could walk to. A document without one is a scene in an abstract box, which is a legitimate
 * thing to be — most designs are — and is exactly why this is optional rather than defaulted.
 */
export interface GeoReference {
  /** The datum. `WGS84` is the only one implemented; a named datum that is not it must be rejected. */
  datum: "WGS84";
  /** The geodetic point local (0,0,0) sits at. */
  origin: Geodetic;
  /**
   * The local axis convention. `ENU` = +x east, +y north, +z up, which matches this engine's Z-up
   * world and ROS's `map` frame. Named rather than assumed because NED is equally standard in
   * aerospace and mistaking one for the other flips two axes silently.
   */
  frame: "ENU";
  /** Which vertical datum the heights in this world are expressed against ({@link HeightDatum}). */
  heightDatum: HeightDatum;
  /**
   * The radius (m) of the region this frame is claimed valid over. `assertPatchExtent` enforces it,
   * and it is a declaration rather than a derivation because only the author knows how far the world
   * is meant to extend.
   */
  extentM: number;
}

/** Validate a georeference and return the gravity vector (m/s², ENU) it implies. Throws if the patch is too big. */
export function georeferencedGravity(geo: GeoReference, el: Ellipsoid = WGS84): Enu {
  if (geo.datum !== "WGS84") {
    throw new Error(`unsupported datum "${geo.datum}" — only WGS84 is implemented`);
  }
  if (geo.frame !== "ENU") {
    throw new Error(`unsupported local frame "${geo.frame}" — only ENU is implemented`);
  }
  if (!Number.isFinite(geo.origin.latDeg) || Math.abs(geo.origin.latDeg) > 90) {
    throw new Error(`georeference latitude ${geo.origin.latDeg} is not a latitude`);
  }
  if (!Number.isFinite(geo.origin.lonDeg) || Math.abs(geo.origin.lonDeg) > 180) {
    throw new Error(`georeference longitude ${geo.origin.lonDeg} is not a longitude`);
  }
  assertPatchExtent(geo.origin, geo.extentM, 1e-3, el);
  return uniformGravityEnu(geo.origin, el);
}
