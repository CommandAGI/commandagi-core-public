/**
 * Projection tests.
 *
 * Anchored on things that are not this code: the round trip through the closed-form inverse, the
 * known geometry of an orthographic hemisphere (the antipode of the view centre is not visible; a
 * point 90° away sits exactly on the limb), and — the control that matters most — the antimeridian,
 * where a projection that forgets to wrap produces a picture that looks like a bug in the data.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { GeoPoint, ViewState } from "@commandagi/geo-core";
import { makeProjector, pathData, projectRing, projectorDegradations, worldWidthPx } from "./project.js";

const VIEWPORT = { width: 800, height: 600 };
const view = (lat: number, lon: number, zoom = 1): ViewState => ({
  center: { lat, lon },
  zoom,
  bearingDeg: 0,
  pitchDeg: 0,
});

const CASES: GeoPoint[] = [
  { lat: 0, lon: 0 },
  { lat: 51.5, lon: -0.12 },
  { lat: -33.87, lon: 151.21 },
  { lat: 64.15, lon: -21.94 },
  { lat: -77.84, lon: 166.69 },
];

test("both projections round-trip through their own inverse", () => {
  for (const id of ["equirectangular", "orthographic"] as const) {
    const proj = makeProjector(id, view(20, 10, 2), VIEWPORT);
    for (const p of CASES) {
      const s = proj.project(p);
      if (!s) continue; // the far hemisphere has no screen point; that case is its own test
      const back = proj.invert(s)!;
      assert.ok(back, `${id}: ${JSON.stringify(p)} projected but did not invert`);
      assert.ok(Math.abs(back.lat - p.lat) < 1e-6, `${id} lat ${back.lat} vs ${p.lat}`);
      assert.ok(Math.abs(back.lon - p.lon) < 1e-6, `${id} lon ${back.lon} vs ${p.lon}`);
    }
  }
});

test("control: orthographic REFUSES the far hemisphere rather than clamping it to the limb", () => {
  const proj = makeProjector("orthographic", view(0, 0, 2), VIEWPORT);
  // The antipode of the view centre.
  assert.equal(proj.project({ lat: 0, lon: 180 }), null);
  assert.equal(proj.project({ lat: -0.0, lon: 179 }), null);
  // …and the must-fail half: a clamping implementation would have returned a point ON the limb, which
  // is a real screen position 200 px from the centre. Assert that the visible point at exactly 90°
  // IS on the limb, so "returns null" cannot be passing for the trivial reason that nothing projects.
  const limb = proj.project({ lat: 0, lon: 90 })!;
  assert.ok(limb, "a point exactly 90° from the centre must be visible");
  const r = worldWidthPx(2) / (2 * Math.PI);
  assert.ok(Math.abs(Math.hypot(limb.x - 400, limb.y - 300) - r) < 1e-6);
});

test("orthographic: invert refuses a pixel outside the disc", () => {
  const proj = makeProjector("orthographic", view(0, 0, 1), VIEWPORT);
  assert.equal(proj.invert({ x: 0, y: 0 }), null);
  assert.ok(proj.invert({ x: 400, y: 300 }));
});

test("control: equirectangular takes the SHORT way round the antimeridian", () => {
  const proj = makeProjector("equirectangular", view(0, 179, 3), VIEWPORT);
  const pxPerDeg = worldWidthPx(3) / 360;
  const s = proj.project({ lat: 0, lon: -179 })!;
  // 179°E to 179°W is 2° eastward, not 358° westward.
  assert.ok(Math.abs(s.x - (400 + 2 * pxPerDeg)) < 1e-6, `x was ${s.x}`);
  // The must-fail control, stated as the number a non-wrapping implementation would produce.
  const naiveX = 400 + (-179 - 179) * pxPerDeg;
  assert.ok(Math.abs(s.x - naiveX) > 100, "the wrap is doing nothing");
});

test("control: a ring crossing 180° is SPLIT and the split is REPORTED", () => {
  const proj = makeProjector("equirectangular", view(0, 0, 2), VIEWPORT);
  const ring: GeoPoint[] = [
    { lat: 10, lon: 170 },
    { lat: 10, lon: 179 },
    { lat: 10, lon: -179 },
    { lat: 10, lon: -170 },
  ];
  const out = projectRing(proj, ring);
  assert.equal(out.subpaths.length, 2);
  assert.ok(out.notes.some((n) => n.code === "antimeridian-split"));
  // The control: the same ring shifted away from the seam produces ONE subpath and NO note, so the
  // split is caused by the seam and not by the splitting code firing on everything.
  const away = projectRing(
    proj,
    ring.map((p) => ({ lat: p.lat, lon: p.lon - 90 })),
  );
  assert.equal(away.subpaths.length, 1);
  assert.equal(away.notes.length, 0);
});

test("control: a coastline crossing the orthographic horizon is left OPEN and reported", () => {
  const proj = makeProjector("orthographic", view(0, 0, 2), VIEWPORT);
  const ring: GeoPoint[] = [
    { lat: 0, lon: -80 },
    { lat: 0, lon: -20 },
    { lat: 0, lon: 140 }, // behind the globe
    { lat: 0, lon: 20 },
    { lat: 0, lon: 80 },
  ];
  const out = projectRing(proj, ring);
  assert.ok(out.notes.some((n) => n.code === "limb-clip"));
  assert.ok(out.subpaths.length >= 2, "the ring must break at the limb rather than close on a chord");
  // A fully-visible ring produces no note, so the report is about this ring and not about the method.
  const visible = projectRing(proj, [
    { lat: 0, lon: -20 },
    { lat: 10, lon: 0 },
    { lat: 0, lon: 20 },
  ]);
  assert.equal(visible.notes.length, 0);
});

test("pathData is stable to a tenth of a pixel, which is what makes two renders byte-identical", () => {
  const proj = makeProjector("equirectangular", view(0, 0, 2), VIEWPORT);
  const ring: GeoPoint[] = [
    { lat: 0, lon: 0 },
    { lat: 1, lon: 1 },
  ];
  const a = pathData(projectRing(proj, ring).subpaths);
  const b = pathData(projectRing(proj, ring).subpaths);
  assert.equal(a, b);
  assert.match(a, /^M[\d.-]+ [\d.-]+L/);
});

test("control: a bearing or pitch this backend cannot apply is REPORTED, not ignored", () => {
  assert.deepEqual(projectorDegradations(view(0, 0)), []);
  const rotated = projectorDegradations({ ...view(0, 0), bearingDeg: 45 });
  assert.equal(rotated.length, 1);
  assert.equal(rotated[0]!.code, "bearing-not-applied");
  const pitched = projectorDegradations({ ...view(0, 0), pitchDeg: 30 });
  assert.equal(pitched[0]!.code, "pitch-not-applied");
});

test("zoom means the same size on both projections", () => {
  // `256 · 2^zoom` is the whole world's width. An equirectangular map spans it in longitude; an
  // orthographic globe's circumference is the same number, so a zoom step doubles both.
  for (let z = 0; z <= 6; z++) {
    const eq = makeProjector("equirectangular", view(0, 0, z), VIEWPORT);
    const ortho = makeProjector("orthographic", view(0, 0, z), VIEWPORT);
    const eqWorld = Math.abs(eq.project({ lat: 0, lon: 90 })!.x - eq.project({ lat: 0, lon: -90 })!.x);
    assert.ok(Math.abs(eqWorld - worldWidthPx(z) / 2) < 1e-6);
    const disc = ortho.outline;
    assert.equal(disc.kind, "disc");
    if (disc.kind === "disc") assert.ok(Math.abs(2 * Math.PI * disc.r - worldWidthPx(z)) < 1e-6);
  }
});

test("makeProjector refuses a degenerate viewport rather than dividing by zero later", () => {
  assert.throws(() => makeProjector("equirectangular", view(0, 0), { width: 0, height: 10 }), /positive/);
});
