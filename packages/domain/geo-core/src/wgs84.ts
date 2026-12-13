/**
 * **WGS84, and the shapes on it.** One datum, exact constants, and the small amount of spherical
 * trigonometry every other module in this package needs.
 *
 * ## One datum, named
 *
 * There is exactly one {@link Datum} value and it is `"WGS84"`. That is not laziness — it is the
 * refusal this module exists for. A geo substrate that accepts an open datum string has to answer
 * "what does it mean to compare a point in NAD83 with a point in WGS84" at every call site, and the
 * answer everybody actually ships is "compare the numbers and hope". Adding a second datum is a
 * decision with a transform attached, not a config value; when one arrives it arrives with
 * `transformDatum()` beside it and every comparison routed through it.
 *
 * ## Distances are METRES, because a unit is a number
 *
 * Every length here is a plain number of metres, which is `@commandagi/units`' own base — `m = 1`.
 * This package does not import that one: a value already denominated in the SI base needs no
 * conversion, and importing a table of constants to multiply by 1 would be a dependency that buys
 * nothing. What it does buy is stated in the field names (`radiusM`, `altM`, `distanceM`), so a
 * caller reaching for `km` writes `radiusM: 40 * km` with units imported at ITS call site, exactly
 * as that package intends.
 *
 * ## The ellipsoid numbers agree with `sim-core/geodesy.ts`, and are asserted against the source
 *
 * `packages/domain/sim-core/geodesy.ts` carries the same defining constants for the physics path (ECEF/ENU,
 * normal gravity). They are DEFINING constants of the WGS84 standard (NIMA TR8350.2), not values
 * derived from either package, so both stating them is duplication of a published fact rather than
 * of a derivation — and `wgs84.test.ts` asserts them against the standard rather than against
 * sim-core's output, per the repo's "a test written from current output locks the bug in" rule.
 *
 * This module deliberately does NOT reimplement ECEF/ENU. That is sim-core's, it depends on a
 * choice of tangent-plane origin that only a simulation makes, and a second copy would drift.
 */

// ─── The datum ───────────────────────────────────────────────────────────────

/** The one geodetic datum this substrate speaks. See the module header for why it is closed. */
export type Datum = "WGS84";

/** The datum every coordinate in this package is in, stated as a value for records that carry it. */
export const DATUM: Datum = "WGS84";

/** The EPSG code for WGS84 geographic 2D coordinates, for records that must name a CRS on the wire. */
export const WGS84_CRS = "EPSG:4326" as const;

/** Semi-major axis `a`, metres. A DEFINING constant of WGS84. */
export const WGS84_SEMI_MAJOR_AXIS_M = 6378137.0;

/** Reciprocal flattening `1/f`. A DEFINING constant of WGS84. */
export const WGS84_INVERSE_FLATTENING = 298.257223563;

/** Flattening `f`, derived from the defining reciprocal. */
export const WGS84_FLATTENING = 1 / WGS84_INVERSE_FLATTENING;

/** Semi-minor axis `b = a(1 − f)`, metres. */
export const WGS84_SEMI_MINOR_AXIS_M = WGS84_SEMI_MAJOR_AXIS_M * (1 - WGS84_FLATTENING);

/**
 * The mean radius `R₁ = (2a + b)/3`, metres — the IUGG arithmetic mean.
 *
 * This is the radius {@link greatCircleDistanceM} uses, and naming it is the point: a spherical
 * distance on an ellipsoid is an APPROXIMATION, its error is a function of which radius you picked,
 * and a package that hard-codes 6371000 with no name has hidden both facts.
 */
export const WGS84_MEAN_RADIUS_M =
  (2 * WGS84_SEMI_MAJOR_AXIS_M + WGS84_SEMI_MINOR_AXIS_M) / 3;

/**
 * The worst-case relative error of a great-circle distance computed on {@link WGS84_MEAN_RADIUS_M}
 * versus the geodesic on the ellipsoid: about 0.3%. Reported by
 * {@link greatCircleDistanceM}'s callers rather than assumed away.
 */
export const SPHERICAL_DISTANCE_RELATIVE_ERROR = 0.003;

/**
 * The **smallest radius of curvature anywhere on the ellipsoid** — the meridian radius at the
 * equator, `M(0) = a(1 − e²) = b²/a` — 6 335 439 m.
 *
 * It is here for one job: {@link bboxAround}. A box that must CONTAIN a metric circle has to divide
 * by the smallest radius the surface ever curves at, because dividing by a mean radius produces a
 * box that is right on average and too small at the equator, which is exactly where a "no results"
 * answer looks like an empty region rather than a bug. `M(0)` is a published derived quantity of
 * WGS84, not a value tuned here, and `wgs84.test.ts` asserts it against the published 6 335 439 m.
 */
export const WGS84_MIN_RADIUS_OF_CURVATURE_M =
  (WGS84_SEMI_MINOR_AXIS_M * WGS84_SEMI_MINOR_AXIS_M) / WGS84_SEMI_MAJOR_AXIS_M;

// ─── Points ──────────────────────────────────────────────────────────────────

/**
 * A point on the datum. Longitude and latitude in DEGREES, altitude in metres above the ellipsoid.
 *
 * Degrees, not radians, because every source on the wire — AIS, ADS-B, GeoJSON, a phone's GPS, a
 * statistical table's centroid — publishes degrees, and a substrate whose storage format differs
 * from every input format converts at every boundary and eventually forgets at one of them.
 *
 * `altM` is ELLIPSOIDAL height when present. A source publishing orthometric height (height above
 * mean sea level — what a barometric altimeter and most survey data give) must convert or leave this
 * absent; the two differ by up to ~100 m and nothing downstream can tell them apart from the number.
 */
export interface GeoPoint {
  readonly lon: number;
  readonly lat: number;
  readonly altM?: number;
}

/** Thrown when a coordinate is not a point on the datum. Loud, with the offending value named. */
export class GeoRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeoRangeError";
  }
}

/**
 * THROW unless `p` is a well-formed point.
 *
 * There is no clamping variant and there will not be one. A latitude of 91 is a bug in whoever
 * produced it — a transposed lon/lat pair, a degrees/radians mix-up, a parse that read a column
 * wrong — and clamping it to 90 turns a detectable bug into a vessel parked at the north pole.
 */
export function assertGeoPoint(p: GeoPoint, what = "point"): void {
  if (!Number.isFinite(p.lon)) throw new GeoRangeError(`${what}: lon is not finite (${p.lon})`);
  if (!Number.isFinite(p.lat)) throw new GeoRangeError(`${what}: lat is not finite (${p.lat})`);
  if (p.lat < -90 || p.lat > 90) throw new GeoRangeError(`${what}: lat ${p.lat} is outside [-90, 90]`);
  if (p.lon < -180 || p.lon > 180) {
    throw new GeoRangeError(`${what}: lon ${p.lon} is outside [-180, 180]; normalizeLon first if that is intended`);
  }
  if (p.altM !== undefined && !Number.isFinite(p.altM)) {
    throw new GeoRangeError(`${what}: altM is not finite (${p.altM})`);
  }
}

/** True iff `p` is a well-formed point. The non-throwing question. */
export function isGeoPoint(p: GeoPoint): boolean {
  try {
    assertGeoPoint(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Wrap a longitude into `(-180, 180]`.
 *
 * This is a NORMALIZATION, not a repair: a source that legitimately publishes 190°E means 170°W, and
 * an accumulated heading that has crossed the antimeridian twice means what it means. It is separate
 * from {@link assertGeoPoint} precisely so that the wrap is something a caller chose.
 */
export function normalizeLon(lon: number): number {
  if (!Number.isFinite(lon)) throw new GeoRangeError(`lon is not finite (${lon})`);
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/**
 * Great-circle distance in metres, on {@link WGS84_MEAN_RADIUS_M}.
 *
 * Haversine, which is numerically well-behaved at short distances where the law of cosines loses
 * precision. Accurate to {@link SPHERICAL_DISTANCE_RELATIVE_ERROR} against the true geodesic; when a
 * caller needs better than that it needs Vincenty or Karney, and it needs to say so.
 */
export function greatCircleDistanceM(a: GeoPoint, b: GeoPoint): number {
  assertGeoPoint(a, "a");
  assertGeoPoint(b, "b");
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const dφ = (b.lat - a.lat) * RAD;
  const dλ = (b.lon - a.lon) * RAD;
  const h =
    Math.sin(dφ / 2) * Math.sin(dφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) * Math.sin(dλ / 2);
  return 2 * WGS84_MEAN_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from `a` to `b`, degrees clockwise from true north, in `[0, 360)`. */
export function initialBearingDeg(a: GeoPoint, b: GeoPoint): number {
  assertGeoPoint(a, "a");
  assertGeoPoint(b, "b");
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const dλ = (b.lon - a.lon) * RAD;
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return (Math.atan2(y, x) * DEG + 360) % 360;
}

/**
 * Interpolate along the great circle from `a` to `b` at fraction `t ∈ [0, 1]`.
 *
 * Used by {@link "./track"}'s interpolation, and NOT exposed there as a way to invent a position:
 * the track's interpolated answer is a distinct variant of its return type, so a caller can always
 * tell an interpolated position from an observed one.
 *
 * One sample. To draw a POLYLINE, take {@link greatCircleInterpolator} once and call it N times —
 * this function re-derives the whole arc on every call.
 */
export function interpolateGreatCircle(a: GeoPoint, b: GeoPoint, t: number): GeoPoint {
  return greatCircleInterpolator(a, b)(t);
}

/**
 * The great circle from `a` to `b`, as a function of `t ∈ [0, 1]`, with the arc solved ONCE.
 *
 * This is the shape a renderer actually needs. A great-circle arc reaches a display as a polyline of
 * 30–100 samples, and the per-sample form makes each of those samples re-assert both endpoints,
 * re-run a haversine and re-take eight trigonometric functions of two fixed coordinates — so an arc
 * costs O(segments) haversines to answer a question that has one answer. `d3-geo`'s `geoInterpolate`
 * has this signature for the same reason, and an applet that reaches for d3 to draw an arc while
 * computing its LENGTH here has two great-circle implementations under one map.
 *
 * The returned function still validates `t`, because the endpoints being fixed says nothing about
 * the caller's loop.
 */
const ANTIPODAL_TOLERANCE_RAD = 1e-6;

export function greatCircleInterpolator(a: GeoPoint, b: GeoPoint): (t: number) => GeoPoint {
  assertGeoPoint(a, "a");
  assertGeoPoint(b, "b");
  const d = greatCircleDistanceM(a, b) / WGS84_MEAN_RADIUS_M;
  if (d === 0) {
    const fixed: GeoPoint = { lon: a.lon, lat: a.lat };
    return (t) => {
      if (!Number.isFinite(t)) throw new GeoRangeError(`t is not finite (${t})`);
      return fixed;
    };
  }
  // Antipodal endpoints lie on INFINITELY many great circles, and the slerp below silently picks one
  // of them: `sin(d)` is 1.2e-16 rather than 0 at d = π, so the weights blow up to ~1e16 and the
  // answer is whichever circle the floating-point residue happens to name. A route the caller did
  // not choose is worse than no route.
  //
  // The threshold is on the ARC, not on `sin(d)`, because `asin` loses half its digits at 1: an
  // exactly-antipodal pair whose coordinates are not round numbers comes back as π − 3e-8 rather
  // than π, so a test for `sin(d) === 0` never fires. 1e-6 rad is 6.4 m of separation at the mean
  // radius — three orders of magnitude above that residue, and far below any pair a caller means.
  if (d > Math.PI - ANTIPODAL_TOLERANCE_RAD) {
    throw new GeoRangeError(
      `no unique great circle: (${a.lon}, ${a.lat}) and (${b.lon}, ${b.lat}) are antipodal`,
    );
  }
  const phi1 = a.lat * RAD;
  const lam1 = a.lon * RAD;
  const phi2 = b.lat * RAD;
  const lam2 = b.lon * RAD;
  const sd = Math.sin(d);
  const c1 = Math.cos(phi1);
  const s1 = Math.sin(phi1);
  const c2 = Math.cos(phi2);
  const s2 = Math.sin(phi2);
  const c1cl1 = c1 * Math.cos(lam1);
  const c1sl1 = c1 * Math.sin(lam1);
  const c2cl2 = c2 * Math.cos(lam2);
  const c2sl2 = c2 * Math.sin(lam2);
  return (t) => {
    if (!Number.isFinite(t)) throw new GeoRangeError(`t is not finite (${t})`);
    const A = Math.sin((1 - t) * d) / sd;
    const B = Math.sin(t * d) / sd;
    const x = A * c1cl1 + B * c2cl2;
    const y = A * c1sl1 + B * c2sl2;
    const z = A * s1 + B * s2;
    return {
      lat: Math.atan2(z, Math.hypot(x, y)) * DEG,
      lon: normalizeLon(Math.atan2(y, x) * DEG),
    };
  };
}

// ─── Extents ─────────────────────────────────────────────────────────────────

/**
 * An axis-aligned lon/lat box.
 *
 * `west > east` is legal and MEANS the box crosses the antimeridian — the only encoding that can
 * represent "the Bering Strait" without a second box, and the reason
 * {@link bboxContains} does not simply compare two numbers.
 */
export interface BoundingBox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

/** True when this box wraps across ±180 (`west > east`). */
export function bboxCrossesAntimeridian(b: BoundingBox): boolean {
  return b.west > b.east;
}

/** Is the point inside the box? Antimeridian-aware; edges are inclusive. */
export function bboxContains(b: BoundingBox, p: GeoPoint): boolean {
  assertGeoPoint(p);
  if (p.lat < b.south || p.lat > b.north) return false;
  return bboxCrossesAntimeridian(b)
    ? p.lon >= b.west || p.lon <= b.east
    : p.lon >= b.west && p.lon <= b.east;
}

/** The tightest box around a set of points. Throws on an empty set — an empty extent is not a box. */
export function bboxOf(points: readonly GeoPoint[]): BoundingBox {
  const first = points[0];
  if (!first) throw new GeoRangeError("bboxOf: no points; an empty set has no extent");
  let west = first.lon;
  let east = first.lon;
  let south = first.lat;
  let north = first.lat;
  for (const p of points) {
    assertGeoPoint(p);
    if (p.lon < west) west = p.lon;
    if (p.lon > east) east = p.lon;
    if (p.lat < south) south = p.lat;
    if (p.lat > north) north = p.lat;
  }
  return { west, south, east, north };
}

/**
 * The smallest lon/lat box that CONTAINS every point within `radiusM` of `center`.
 *
 * This is the query prefilter, and it is the one geo primitive that is written wrong more often
 * than it is written right. Every source that answers "what is near here" — a street-imagery
 * provider, an Overpass bbox, an AIS subscription, a USGS feed — takes a BOX, while every caller
 * has a RADIUS, and the conversion everybody reaches for is
 *
 * ```ts
 * const dLat = radiusM / 111_320;                       // ← wrong, and quietly
 * const dLon = radiusM / (111_320 * Math.cos(latRad));
 * ```
 *
 * 111 320 m is the length of a degree of LONGITUDE at the equator. A degree of LATITUDE there is
 * 110 574 m, so that first line under-covers by 0.67% at the equator — the box is smaller than the
 * circle it claims to contain, and the results it drops come back as a thinner region rather than
 * as an error. It also cannot express a box that crosses the antimeridian and cannot notice that it
 * has run past a pole, so a caller near either one gets a latitude of 91 or a longitude of 181 on
 * the wire.
 *
 * The version here is deliberately CONSERVATIVE rather than tight: the angular half-height is
 * `radiusM / M(0)` on {@link WGS84_MIN_RADIUS_OF_CURVATURE_M}, which is an upper bound on the
 * latitude change per metre travelled anywhere on the ellipsoid, and the half-width is the spherical
 * cap identity `Δλ = asin(sin δ / cos φ)` evaluated at the box's OWN extreme latitude rather than at
 * the centre — the parallel is shortest there, so the widest longitude offset is bounded. The
 * resulting box is up to ~1% larger than the tightest one. That is the correct direction for a
 * prefilter: a box slightly too large costs a few candidates that are then rejected by
 * {@link greatCircleDistanceM}, and a box slightly too small silently loses data.
 *
 * A circle that reaches a pole returns the full longitude range with the latitude clamped, because
 * that is what the region actually is — there is no "east of the north pole".
 */
export function bboxAround(center: GeoPoint, radiusM: number): BoundingBox {
  assertGeoPoint(center, "center");
  if (!Number.isFinite(radiusM) || radiusM < 0) {
    throw new GeoRangeError(
      `bboxAround: radiusM must be a finite, non-negative number (${radiusM})`,
    );
  }
  // An UPPER bound on the angular separation, in radians, of anything within `radiusM`.
  const delta = radiusM / WGS84_MIN_RADIUS_OF_CURVATURE_M;
  if (delta >= Math.PI / 2) return { west: -180, south: -90, east: 180, north: 90 };
  const south = center.lat - delta * DEG;
  const north = center.lat + delta * DEG;
  if (south <= -90 || north >= 90) {
    return { west: -180, south: Math.max(-90, south), east: 180, north: Math.min(90, north) };
  }
  // The parallel is shortest at whichever edge of the box is nearer a pole; bounding the longitude
  // offset there bounds it everywhere inside.
  const cosExtreme = Math.cos(Math.max(Math.abs(south), Math.abs(north)) * RAD);
  const sinDelta = Math.sin(delta);
  if (sinDelta >= cosExtreme) return { west: -180, south, east: 180, north };
  const dLon = Math.asin(sinDelta / cosExtreme) * DEG;
  if (dLon >= 180) return { west: -180, south, east: 180, north };
  const rawWest = center.lon - dLon;
  const rawEast = center.lon + dLon;
  return {
    west: rawWest < -180 ? rawWest + 360 : rawWest,
    south,
    east: rawEast > 180 ? rawEast - 360 : rawEast,
    north,
  };
}

/**
 * A closed linear ring in lon/lat, exterior only.
 *
 * The first and last vertex need not be repeated; {@link ringContains} closes it. A ring spanning
 * more than 180° of longitude is rejected by {@link assertRing}, because the planar point-in-polygon
 * test below cannot decide which way round the sphere such a ring goes and a substrate that guesses
 * would silently invert "inside" for exactly the polygons people draw over the Pacific.
 */
export type LinearRing = readonly GeoPoint[];

/** THROW unless `ring` is a usable exterior ring for the planar containment test. */
export function assertRing(ring: LinearRing, what = "ring"): void {
  if (ring.length < 3) throw new GeoRangeError(`${what}: needs at least 3 vertices, got ${ring.length}`);
  for (const p of ring) assertGeoPoint(p, `${what} vertex`);
  const box = bboxOf(ring);
  if (box.east - box.west > 180) {
    throw new GeoRangeError(
      `${what}: spans ${(box.east - box.west).toFixed(1)}° of longitude; split it at the antimeridian — planar containment cannot decide which side is inside`,
    );
  }
}

/** Even-odd point-in-ring, in lon/lat. Call {@link assertRing} first (or use `areaContains`). */
export function ringContains(ring: LinearRing, p: GeoPoint): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    const straddles = a.lat > p.lat !== b.lat > p.lat;
    if (!straddles) continue;
    const x = ((b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lon;
    if (p.lon < x) inside = !inside;
  }
  return inside;
}
