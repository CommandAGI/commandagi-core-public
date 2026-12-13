import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertGeoPoint,
  assertRing,
  bboxAround,
  bboxContains,
  bboxCrossesAntimeridian,
  bboxOf,
  GeoRangeError,
  greatCircleDistanceM,
  greatCircleInterpolator,
  initialBearingDeg,
  interpolateGreatCircle,
  normalizeLon,
  ringContains,
  WGS84_FLATTENING,
  WGS84_INVERSE_FLATTENING,
  WGS84_MEAN_RADIUS_M,
  WGS84_MIN_RADIUS_OF_CURVATURE_M,
  WGS84_SEMI_MAJOR_AXIS_M,
  WGS84_SEMI_MINOR_AXIS_M,
} from "./wgs84.js";

// The defining constants are asserted against the PUBLISHED standard (NIMA TR8350.2 / EPSG:7030),
// not against anything this package or sim-core computed. A test written from current output would
// lock in whatever typo produced it.
test("WGS84 defining constants match the published standard", () => {
  assert.equal(WGS84_SEMI_MAJOR_AXIS_M, 6378137.0);
  assert.equal(WGS84_INVERSE_FLATTENING, 298.257223563);
  // b = 6356752.314245 m, the published derived value, to sub-micrometre agreement.
  assert.ok(Math.abs(WGS84_SEMI_MINOR_AXIS_M - 6356752.314245) < 1e-6, `b = ${WGS84_SEMI_MINOR_AXIS_M}`);
  assert.ok(Math.abs(WGS84_FLATTENING - 0.0033528106647474805) < 1e-15);
  // IUGG mean radius R₁ = 6371008.7714 m.
  assert.ok(Math.abs(WGS84_MEAN_RADIUS_M - 6371008.7714) < 1e-3, `R1 = ${WGS84_MEAN_RADIUS_M}`);
});

test("greatCircleDistanceM reproduces published distances within the stated 0.3%", () => {
  // JFK (40.6398 N, 73.7789 W) → LHR (51.4775 N, 0.4614 W). The published great-circle distance is
  // 5555 km (Wikipedia / airport-pair references), not a number this package produced.
  const jfk = { lat: 40.6398, lon: -73.7789 };
  const lhr = { lat: 51.4775, lon: -0.4614 };
  const d = greatCircleDistanceM(jfk, lhr) / 1000;
  assert.ok(Math.abs(d - 5555) / 5555 < 0.003, `got ${d.toFixed(1)} km, expected ≈5555 km`);

  // One degree of latitude at the equator is ~111.2 km on the mean sphere.
  const oneDeg = greatCircleDistanceM({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }) / 1000;
  assert.ok(Math.abs(oneDeg - 111.195) < 0.01, `got ${oneDeg}`);

  // Antipodes: half the mean circumference.
  const anti = greatCircleDistanceM({ lat: 0, lon: 0 }, { lat: 0, lon: 180 });
  assert.ok(Math.abs(anti - Math.PI * WGS84_MEAN_RADIUS_M) < 1e-6);
});

test("initialBearingDeg: due north is 0, due east from the equator is 90", () => {
  assert.equal(initialBearingDeg({ lat: 0, lon: 0 }, { lat: 10, lon: 0 }), 0);
  assert.ok(Math.abs(initialBearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 10 }) - 90) < 1e-9);
  assert.ok(Math.abs(initialBearingDeg({ lat: 0, lon: 0 }, { lat: -10, lon: 0 }) - 180) < 1e-9);
});

test("assertGeoPoint throws rather than clamping — a transposed pair is a bug, not a coordinate", () => {
  assert.throws(() => assertGeoPoint({ lat: 91, lon: 0 }), GeoRangeError);
  assert.throws(() => assertGeoPoint({ lat: 0, lon: 181 }), GeoRangeError);
  assert.throws(() => assertGeoPoint({ lat: NaN, lon: 0 }), GeoRangeError);
  // A transposition is caught only when it pushes lat out of range — Oslo (59.91 N, 10.75 E)
  // transposed is lat 10.75 / lon 59.91, and BOTH are legal points. Stating that limit here rather
  // than claiming a detection this function does not have.
  assert.doesNotThrow(() => assertGeoPoint({ lat: 10.75, lon: 59.91 }));
  assert.doesNotThrow(() => assertGeoPoint({ lat: 59.91, lon: 10.75 }));
});

test("normalizeLon wraps into (-180, 180]", () => {
  assert.equal(normalizeLon(190), -170);
  assert.equal(normalizeLon(-190), 170);
  assert.equal(normalizeLon(180), 180);
  assert.equal(normalizeLon(-180), 180);
  assert.equal(normalizeLon(360), 0);
  assert.equal(normalizeLon(0), 0);
});

test("interpolateGreatCircle: endpoints exact, midpoint equidistant", () => {
  const a = { lat: 0, lon: 0 };
  const b = { lat: 0, lon: 90 };
  const mid = interpolateGreatCircle(a, b, 0.5);
  assert.ok(Math.abs(mid.lon - 45) < 1e-9, `lon ${mid.lon}`);
  assert.ok(Math.abs(mid.lat) < 1e-9);
  const da = greatCircleDistanceM(a, mid);
  const db = greatCircleDistanceM(mid, b);
  assert.ok(Math.abs(da - db) < 1e-6);
  const start = interpolateGreatCircle(a, b, 0);
  assert.ok(greatCircleDistanceM(start, a) < 1e-6);
});

// The vertex identity for a great circle, derived from spherical trigonometry rather than from this
// code: a great circle through two points at the SAME latitude φ, separated by Δλ of longitude, bows
// poleward, and its highest point sits at tan(φ_max) = tan(φ) / cos(Δλ/2). For φ = 45° and Δλ = 90°
// that is atan(1 / cos 45°) = 54.735610317245346°, and the rhumb line a naive lat/lon lerp would draw
// stays flat at 45°. The two differ by 9.7° of latitude, so this test tells a great circle from a
// straight line rather than merely from a typo.
test("greatCircleInterpolator bows poleward by the vertex identity, not along a rhumb line", () => {
  const a = { lat: 45, lon: 0 };
  const b = { lat: 45, lon: 90 };
  const along = greatCircleInterpolator(a, b);
  const mid = along(0.5);
  const expected = (Math.atan(Math.tan((45 * Math.PI) / 180) / Math.cos((45 * Math.PI) / 180)) * 180) / Math.PI;
  assert.ok(Math.abs(expected - 54.735610317245346) < 1e-12, `identity ${expected}`);
  assert.ok(Math.abs(mid.lat - expected) < 1e-9, `lat ${mid.lat}`);
  assert.ok(Math.abs(mid.lon - 45) < 1e-9, `lon ${mid.lon}`);
});

// The closure form and the one-shot form are the SAME arc — the optimisation must not be a second
// implementation. Checked over a dense sweep, on a pair that is neither on the equator nor on a
// meridian, so a hoisting mistake in either coordinate would show.
test("greatCircleInterpolator agrees with interpolateGreatCircle at every sample", () => {
  const a = { lat: 51.478, lon: -0.0015 }; // Greenwich
  const b = { lat: -33.8568, lon: 151.2153 }; // Sydney
  const along = greatCircleInterpolator(a, b);
  for (let i = 0; i <= 64; i++) {
    const t = i / 64;
    const one = interpolateGreatCircle(a, b, t);
    const many = along(t);
    assert.ok(Math.abs(one.lat - many.lat) < 1e-12, `lat at t=${t}`);
    assert.ok(Math.abs(one.lon - many.lon) < 1e-12, `lon at t=${t}`);
  }
  // Samples are equally spaced in arc length: consecutive gaps agree to a millimetre over 17 000 km.
  const total = greatCircleDistanceM(a, b);
  for (let i = 0; i < 8; i++) {
    const step = greatCircleDistanceM(along(i / 8), along((i + 1) / 8));
    assert.ok(Math.abs(step - total / 8) < 1e-3, `segment ${i} = ${step}`);
  }
});

// Antipodal points lie on infinitely many great circles. Returning one of them is a route the caller
// never chose, so this refuses instead — and the refusal must survive `sin(π)` being 1.2e-16, not 0.
test("greatCircleInterpolator refuses antipodal endpoints rather than picking a circle", () => {
  assert.throws(() => greatCircleInterpolator({ lat: 10, lon: 20 }, { lat: -10, lon: -160 }), GeoRangeError);
  assert.throws(() => interpolateGreatCircle({ lat: 0, lon: 0 }, { lat: 0, lon: 180 }, 0.5), GeoRangeError);
  // A hundredth of a degree short of antipodal — about 1.1 km — is still a well-defined arc, so the
  // guard costs nothing a caller would notice.
  const near = greatCircleInterpolator({ lat: 10, lon: 20 }, { lat: -10.01, lon: -160 });
  assert.ok(Number.isFinite(near(0.5).lat));
});

test("a bbox with west > east crosses the antimeridian, and contains points on both sides", () => {
  const bering = { west: 170, south: 50, east: -170, north: 70 };
  assert.equal(bboxCrossesAntimeridian(bering), true);
  assert.equal(bboxContains(bering, { lat: 60, lon: 175 }), true);
  assert.equal(bboxContains(bering, { lat: 60, lon: -175 }), true);
  assert.equal(bboxContains(bering, { lat: 60, lon: 0 }), false);
  assert.equal(bboxContains(bering, { lat: 40, lon: 175 }), false);

  const normal = { west: -10, south: 40, east: 10, north: 50 };
  assert.equal(bboxCrossesAntimeridian(normal), false);
  assert.equal(bboxContains(normal, { lat: 45, lon: 0 }), true);
  assert.equal(bboxContains(normal, { lat: 45, lon: 20 }), false);
});

test("bboxOf throws on an empty set — an empty extent is not a box", () => {
  assert.throws(() => bboxOf([]), GeoRangeError);
  assert.deepEqual(bboxOf([{ lat: 1, lon: 2 }, { lat: -3, lon: 4 }]), {
    west: 2,
    south: -3,
    east: 4,
    north: 1,
  });
});

test("ringContains, and assertRing refuses a ring the planar test cannot decide", () => {
  const square = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 10 },
    { lat: 10, lon: 10 },
    { lat: 10, lon: 0 },
  ];
  assertRing(square);
  assert.equal(ringContains(square, { lat: 5, lon: 5 }), true);
  assert.equal(ringContains(square, { lat: 15, lon: 5 }), false);

  const tooWide = [
    { lat: 0, lon: -170 },
    { lat: 0, lon: 170 },
    { lat: 10, lon: 0 },
  ];
  assert.throws(() => assertRing(tooWide), GeoRangeError);
  assert.throws(() => assertRing([{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }]), GeoRangeError);
});

// ─── bboxAround ──────────────────────────────────────────────────────────────
//
// Anchored on the PUBLISHED lengths of a degree on WGS84 (the standard table of
// meridian/parallel arc lengths derived from a and 1/f), never on what this function returns:
//
//   1° of latitude  at the equator = 110 574 m
//   1° of longitude at the equator = 111 320 m
//   1° of longitude at 60° N       =  55 800 m
//
// Each assertion is DIRECTIONAL. `>= 1` is the containment guarantee — a point exactly one degree
// away at that published distance must be inside the box. The paired upper bound is what stops the
// guarantee being met by returning the whole planet.

test("the minimum radius of curvature is the published M(0)", () => {
  // Meridian radius of curvature at the equator, M(0) = a(1 − e²) = b²/a = 6 335 439 m.
  assert.ok(
    Math.abs(WGS84_MIN_RADIUS_OF_CURVATURE_M - 6335439) < 1,
    `M(0) = ${WGS84_MIN_RADIUS_OF_CURVATURE_M}`,
  );
  assert.ok(WGS84_MIN_RADIUS_OF_CURVATURE_M < WGS84_MEAN_RADIUS_M);
});

test("bboxAround reproduces the published length of a degree at the equator", () => {
  // 110 574 m due north of the equator IS one degree of latitude — the published figure, rounded to
  // the metre, so agreement to 1e-5° (≈1.1 m) is as tight as the anchor itself allows.
  const lat = bboxAround({ lon: 0, lat: 0 }, 110_574);
  assert.ok(Math.abs(lat.north - 1) < 1e-5, `north ${lat.north} ≠ the published 1° = 110 574 m`);
  assert.equal(lat.south, -lat.north);
  // The containment direction, at a radius unambiguously past that published degree.
  assert.ok(bboxAround({ lon: 0, lat: 0 }, 110_575).north >= 1);

  // 111 320 m due east of (0,0) IS one degree of longitude. The box must reach it, and — because a
  // degree of longitude is LONGER than a degree of latitude — must overshoot in latitude by 0.67%,
  // which is precisely the error the divisor this replaces made in the other direction.
  const lon = bboxAround({ lon: 0, lat: 0 }, 111_320);
  assert.ok(lon.east >= 1, `east ${lon.east} does not reach the 1° it claims to contain`);
  assert.ok(lon.east < 1.02, `east ${lon.east} — a containing box, not the whole planet`);
});

test("bboxAround widens with latitude, by the published parallel length at 60°", () => {
  // 1° of longitude at 60° N is 55 800 m — half the equatorial figure, because the parallel is.
  const b = bboxAround({ lon: 0, lat: 60 }, 55_800);
  assert.ok(b.east >= 1, `east ${b.east} does not reach 1° at 60° N`);
  assert.ok(b.east < 1.06, `east ${b.east}`);
  // The same radius at the equator spans only half as much longitude.
  const eq = bboxAround({ lon: 0, lat: 0 }, 55_800);
  assert.ok(eq.east < 0.55, `east ${eq.east} at the equator should be ~0.5°`);
});

test("bboxAround is CONSERVATIVE where the flat-earth 111_320 divisor is not", () => {
  // The formula this replaces — `dLat = radiusM / 111_320` — divides the latitude half-height by
  // the length of a degree of LONGITUDE. At the equator that under-covers by 0.67%: the point it
  // fails to include is a real point at exactly the stated radius, and the miss is silent.
  const flatEarthNorth = 110_574 / 111_320; // 0.99330°, for a point that is at 1.00000°
  assert.ok(flatEarthNorth < 0.994, `the control must fail: ${flatEarthNorth}`);
  const north = bboxAround({ lon: 0, lat: 0 }, 110_574).north;
  assert.ok(north - flatEarthNorth > 0.006, `${north} vs ${flatEarthNorth}`);
  assert.ok(Math.abs(north - 1) < 1e-5, `north ${north}`);
});

test("bboxAround crosses the antimeridian rather than emitting a longitude of 181", () => {
  const b = bboxAround({ lon: 179.5, lat: 0 }, 111_320);
  assert.equal(bboxCrossesAntimeridian(b), true);
  assert.ok(b.east > -180 && b.east < 0, `east ${b.east}`);
  assert.ok(b.west > 0 && b.west <= 180, `west ${b.west}`);
  assert.equal(bboxContains(b, { lon: -179.8, lat: 0 }), true);
  assert.equal(bboxContains(b, { lon: 179.6, lat: 0 }), true);
  assert.equal(bboxContains(b, { lon: 0, lat: 0 }), false);
});

test("a circle that reaches a pole is the whole parallel, not a box with a latitude of 91", () => {
  const b = bboxAround({ lon: 12, lat: 89.9 }, 50_000);
  assert.equal(b.north, 90);
  assert.equal(b.west, -180);
  assert.equal(b.east, 180);
  assert.equal(bboxContains(b, { lon: -170, lat: 89.95 }), true);
});

test("bboxAround refuses a bad radius and a bad centre", () => {
  assert.throws(() => bboxAround({ lon: 0, lat: 0 }, -1), GeoRangeError);
  assert.throws(() => bboxAround({ lon: 0, lat: 0 }, NaN), GeoRangeError);
  assert.throws(() => bboxAround({ lon: 0, lat: 91 }, 100), GeoRangeError);
  // A zero radius is a point, not an error.
  assert.deepEqual(bboxAround({ lon: 5, lat: 6 }, 0), { west: 5, south: 6, east: 5, north: 6 });
});

// ─── THE EARTH-SCALE COUNTEREXAMPLE ──────────────────────────────────────────
//
// These three tests decide an architecture question that was open in
// `.old/docs/records/questions/2026-08-30-the-earth-should-be-a-continually-updating-3dx-and-worldview-should-switch-worlds.md`:
// can Worldview's Earth BE one continually-updated 3D world document?
//
// They live here, in the datum's own test file, because the answer is a DERIVATION OVER THE PUBLISHED
// CONSTANTS above and not an opinion about either package. `geo-core` imports nothing from `sim-core`
// and still must not — the tangent-plane tolerance is QUOTED from `sim-core/geodesy.ts` by reading its
// source as text, so that if that package ever changes the number, this test goes red instead of
// quietly computing from a stale one.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `./geodesy.ts` (moved from sim-core into this package), read as text. */
function simCoreGeodesySource(): string {
  return readFileSync(fileURLToPath(new URL("./geodesy.ts", import.meta.url)), "utf8");
}

/**
 * The tangent-plane tolerance a georeferenced world is allowed, radians.
 *
 * `assertPatchExtent(origin, extentM, toleranceRad = 1e-3)`. Its own doc gives the physical meaning:
 * 1 mrad is "the angle at which a 1 m/s² lateral bias reaches 1 mm/s²".
 */
const PATCH_TOLERANCE_RAD = 1e-3;

test("the quoted tangent-plane tolerance is still what sim-core declares — otherwise the derivation below is stale", () => {
  const src = simCoreGeodesySource();
  assert.match(src, /export function assertPatchExtent\(/);
  assert.match(src, /toleranceRad = 1e-3/, "sim-core changed its patch tolerance; the Earth-scale derivation must be redone");
  // And the failure it produces is the one this derivation is about: SPLIT INTO PATCHES.
  assert.match(src, /split the world into patches with their own origins/);
});

test("a tangent-plane patch is ~6.4 km at that tolerance — which is what the Matrix is one of", () => {
  // The plumb line tilts by about d / R over an extent d, so the extent at which it reaches the
  // tolerance is tolerance × R. Derived from THIS package's constants, not from sim-core's output.
  const extentM = PATCH_TOLERANCE_RAD * WGS84_MEAN_RADIUS_M;
  assert.ok(extentM > 6_300 && extentM < 6_500, `patch extent ${extentM} m is not the ~6.4 km MATRIX.md §0 records`);
  // Cross-checked against the sphere the great-circle formula actually uses: two points that far
  // apart really are that far apart, so the number above is a distance and not a unit slip.
  const d = greatCircleDistanceM({ lat: 0, lon: 0 }, { lat: extentM / WGS84_MEAN_RADIUS_M / (Math.PI / 180), lon: 0 });
  assert.ok(Math.abs(d - extentM) < 1, `great-circle disagreed with the patch extent by ${d - extentM} m`);
});

test("A PLANET IS ~4 MILLION PATCHES, AND THE COUNT DOES NOT DEPEND ON WHICH PLANET", () => {
  // Sphere area 4πR², patch area at most π(tol·R)². The R cancels:
  //
  //     patches ≥ 4πR² / π(tol·R)² = 4 / tol²
  //
  // and discs do not tile, so this is a LOWER bound. At 1 mrad that is 4 × 10⁶ tangent-plane frames
  // for Earth — and, because R cancelled, exactly 4 × 10⁶ for the Moon, for Mars, and for any other
  // body. This is the counterexample that decides the question, and it decides it more sharply than
  // the open note expected: the note said "a picker over worlds that each load as one blob works for
  // a moon and fails for Earth". It does not work for a moon either. The failure is not about size.
  const patchesPerBody = 4 / PATCH_TOLERANCE_RAD ** 2;
  assert.equal(patchesPerBody, 4_000_000);

  // MUST-FAIL CONTROL, and it is the whole point of stating the identity rather than a number: if the
  // count DID depend on the body's radius, a smaller body would need fewer patches and "one document
  // per world" could still be rescued for moons. Compute it independently for two radii three orders
  // of magnitude apart and assert they are equal.
  const patchesFor = (radiusM: number): number =>
    (4 * Math.PI * radiusM ** 2) / (Math.PI * (PATCH_TOLERANCE_RAD * radiusM) ** 2);
  const MOON_MEAN_RADIUS_M = 1_737_400; // IAU/NASA published value.
  const ASTEROID_RADIUS_M = 6_371; // A body the size of ONE Earth patch.
  assert.ok(Math.abs(patchesFor(WGS84_MEAN_RADIUS_M) - patchesPerBody) < 1e-6);
  assert.ok(Math.abs(patchesFor(MOON_MEAN_RADIUS_M) - patchesPerBody) < 1e-6);
  assert.ok(Math.abs(patchesFor(ASTEROID_RADIUS_M) - patchesPerBody) < 1e-6);

  // A 3D document carries ONE `GeoReference` — one origin, one ENU frame, one declared `extentM`
  // (`sim-core/geodesy.ts`'s `GeoReference`). So a body is at least four million such documents, and
  // "the Earth IS a continually-updating 3D document" is not a thing that can be true of one document.
  const src = simCoreGeodesySource();
  assert.match(src, /export interface GeoReference/);
  // Exactly one origin and one extent on it — a plural would change the conclusion, so it is checked.
  // Matched on the field's NAME PREFIX rather than its exact spelling: a first attempt asserted
  // `origin:` and survived a mutant that added `origin2?: Geodetic`, which is precisely the change
  // that would falsify this test's conclusion. Counting every declared field whose name begins
  // `origin`/`extent` is what closes that hole.
  const geoRef = src.slice(src.indexOf("export interface GeoReference"));
  const body = geoRef.slice(0, geoRef.indexOf("\n}"));
  assert.deepEqual(body.match(/^\s*(origin\w*)[?]?:/gm)?.map((m) => m.trim()), ["origin:"]);
  assert.deepEqual(body.match(/^\s*(extent\w*)[?]?:/gm)?.map((m) => m.trim()), ["extentM:"]);
});

test("a 3D document is code, and the large files it names are read one path at a time", async () => {
  // A ZIP container read the whole archive or nothing. A 3D document is its code plus data files named by
  // relative path, so a reader fetches exactly the paths the graph names — and nothing it does not. That is
  // what lets a planet's patches stay separate files.
  const dataUrl = new URL("../../../../packages/domain/3d-core/data-files.ts", import.meta.url);
  const { readDataFiles } = await import(dataUrl.href);
  const asset = new Uint8Array(4096).fill(73);
  // The graph a `Planet.3d.tsx` declares: a node's large port names its data file.
  const graph = {
    id: "planet",
    nodes: {
      patch_a: {
        id: "patch_a",
        type: "meshBody",
        inputs: { positions: { $file: "Planet.assets/patch-a.f64", encoding: "f64le", len: 512 } },
      },
    },
  };
  const reads: string[] = [];
  const loaded = await readDataFiles(graph.nodes, async (path: string) => {
    reads.push(path);
    return path === "Planet.assets/patch-a.f64" ? asset : null;
  });
  assert.deepEqual(reads, ["Planet.assets/patch-a.f64"], "only the referenced path is read");
  assert.deepEqual(loaded.files["Planet.assets/patch-a.f64"], asset);
  assert.deepEqual(loaded.missing, []);
});
