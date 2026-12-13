/**
 * SURFACES, CONSTRUCTION GEOMETRY AND TAPPED HOLES on the real kernel (OCCT 8 through occt-wasm, PlaneGCS): each
 * built from a document as `<extrude surface>`, `<datumPlane method>`, `<datumAxis>`, `<hole style="tapped">` write
 * it, and measured against a number worked out by hand.
 *
 * Run: cd packages/applets/3d-design && node --import tsx --test src/ui/model/surfaces-construction.test.ts
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import type { Feature, ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { OccApiImpl } from "../kernel/occ/impl";
import { loadOcct } from "../../../eval/src/occ";
import { rebuild, type RebuildResult } from "./rebuild";
import { replaceFace } from "./surfaces";

let kernel: { occ: OccApiImpl; gcs: Awaited<ReturnType<typeof createNodePlaneGcs>> };
before(async () => {
  const [gcs, occt] = await Promise.all([createNodePlaneGcs(), loadOcct()]);
  kernel = { occ: new OccApiImpl(occt), gcs };
});

const close = (got: number, want: number, what: string, tol = 1e-3) => assert.ok(Math.abs(got - want) <= tol * Math.max(1, Math.abs(want)), `${what}: got ${got}, want ${want}`);

function doc(...features: object[]): ThreeDDocument {
  let d = newDocument("surfaces");
  for (const f of features) d = addFeature(d, { name: (f as { id: string }).id, ...f } as Feature);
  return d;
}
function build(d: ThreeDDocument): RebuildResult {
  const r = rebuild(d, kernel as never);
  assert.deepEqual(r.errors, {}, "every feature builds");
  return r;
}
const body = (r: RebuildResult, id: string) => r.bodies.find((b) => b.id === id)!.shape;
const area = (r: RebuildResult, id: string) => kernel.occ.getSurfaceArea(body(r, id));
const volume = (r: RebuildResult, id: string) => kernel.occ.getVolume(body(r, id));

/** A sketch of points and segments on a plane, unconstrained: the solve leaves it where it is drawn. */
function sketch(id: string, plane: object, points: Record<string, [number, number]>, segments: object[]) {
  return {
    id,
    type: "sketch",
    plane,
    sketch: {
      points: Object.fromEntries(Object.entries(points).map(([pid, [x, y]]) => [pid, { id: pid, x, y }])),
      segments: Object.fromEntries(segments.map((s) => [(s as { id: string }).id, s])),
      constraints: {},
      pointOrder: Object.keys(points),
      segmentOrder: segments.map((s) => (s as { id: string }).id),
      constraintOrder: [],
    },
  };
}
const XY = { type: "datum", plane: "plane_xy" };
const XZ = { type: "datum", plane: "plane_xz" };
/** An open L of two lines on XZ: 30 along x, then 20 up. */
const ell = sketch("ell", XZ, { a: [0, 0], b: [30, 0], c: [30, 20] }, [{ id: "l1", type: "line", a: "a", b: "b" }, { id: "l2", type: "line", a: "b", b: "c" }]);
const square = (id: string, plane: object, s: number) =>
  sketch(id, plane, { a: [-s, -s], b: [s, -s], c: [s, s], d: [-s, s] }, ["ab", "bc", "cd", "da"].map((k) => ({ id: k, type: "line", a: k[0], b: k[1] })));
const disc = (id: string, plane: object, r: number) => sketch(id, plane, { o: [0, 0] }, [{ id: "c", type: "circle", center: "o", radius: r }]);

test("a surface extrude of an open chain is its walls alone: 50 mm of edge × 10 mm, no inside", () => {
  const r = build(doc(ell, { id: "skin", type: "extrude", profile: { sketch: "ell" }, distance: 10, surface: true, operation: "new" }));
  close(area(r, "skin"), 50 * 10, "the L's two walls");
  assert.equal(kernel.occ.getSolids(body(r, "skin")).length, 0, "a surface has no inside: no solid");
});

test("a surface revolve, sweep and loft; a loft thickened is a solid of its area × thickness", () => {
  const rev = build(doc(sketch("rim", XZ, { a: [10, 0], b: [10, 20] }, [{ id: "l", type: "line", a: "a", b: "b" }]), { id: "tube", type: "revolve", profile: { sketch: "rim" }, axis: { type: "datumAxis", axis: "Z" }, angle: Math.PI * 2, surface: true, operation: "new" }));
  close(area(rev, "tube"), 2 * Math.PI * 10 * 20, "a cylinder's wall, r 10, h 20");
  const top = { id: "top", type: "datumPlane", base: "plane_xy", offset: 30 };
  const walls = build(doc(square("low", XY, 10), top, square("high", { type: "datum", plane: "top" }, 10), { id: "skin", type: "loft", profiles: [{ sketch: "low" }, { sketch: "high" }], ruled: true, surface: true, operation: "new" }));
  close(area(walls, "skin"), 4 * 20 * 30, "four walls 20 × 30, no caps");
  // A frustum's skin, r 10 at z = 0 to r 5 at z = 30: π (r1 + r2) × slant height.
  const loft = doc(disc("low", XY, 10), top, disc("high", { type: "datum", plane: "top" }, 5), { id: "skin", type: "loft", profiles: [{ sketch: "low" }, { sketch: "high" }], ruled: true, surface: true, operation: "new" });
  const skin = Math.PI * 15 * Math.hypot(5, 30);
  close(area(build(loft), "skin"), skin, "the frustum's skin");
  const thick = build({ ...loft, features: { ...loft.features, thick: { id: "thick", name: "thick", type: "thicken", bodies: ["skin"], distance: 1 } as Feature } });
  close(volume(thick, "skin"), skin * 1, "the skin thickened 1 mm (to within its curvature)", 0.08);
  const swept = build(doc(disc("ring", XY, 2), sketch("path", XZ, { a: [0, 0], b: [0, 40] }, [{ id: "l", type: "line", a: "a", b: "b" }]), { id: "hose", type: "sweep", profile: { sketch: "ring" }, path: { sketch: "path" }, surface: true, operation: "new" }));
  close(area(swept, "hose"), 2 * Math.PI * 2 * 40, "a hose's wall, r 2, 40 long");
});

test("trim keeps one side of a plane; extend grows an open edge; offset and stitch make bodies of their own", () => {
  const wall = sketch("wall", XZ, { a: [0, 0], b: [40, 0] }, [{ id: "l", type: "line", a: "a", b: "b" }]);
  const strip = { id: "strip", type: "extrude", profile: { sketch: "wall" }, distance: 10, surface: true, operation: "new" };
  const cut = { id: "cutter", type: "datumPlane", base: "plane_yz", offset: 15 };
  const trimmed = build(doc(wall, strip, cut, { id: "trim", type: "trimSurface", body: "strip", tool: { type: "datum", plane: "cutter" }, keepFront: true }));
  close(area(trimmed, "strip"), 25 * 10, "x from 15 to 40 kept");
  // The strip's edge at x = 40 (the line from (40,0,0) along -y … the extrude runs along XZ's normal).
  const built = build(doc(wall, strip));
  const ends = kernel.occ.getEdges(body(built, "strip")).filter((e) => Math.abs(kernel.occ.edgeMidpoint(e)[0] - 40) < 1e-6);
  assert.equal(ends.length, 1, "one edge at x = 40");
  const sig = { point: kernel.occ.edgeMidpoint(ends[0]!), length: kernel.occ.edgeLength(ends[0]!) };
  const grown = build(doc(wall, strip, { id: "grow", type: "extendSurface", edges: [{ kind: "edge", signature: sig }], distance: 5 }));
  close(area(grown, "strip"), 45 * 10, "5 mm more along x");
  const off = build(doc(wall, strip, { id: "off", type: "offsetSurface", body: "strip", distance: 3 }));
  close(area(off, "off"), 40 * 10, "the offset copy");
  const box = kernel.occ.getBoundingBox(body(off, "off"));
  close(Math.abs(box.min[2] - kernel.occ.getBoundingBox(body(off, "strip")).min[2]), 3, "3 mm off along its normal");
  // A second strip standing on the first one's edge along y = 0.
  const floor = sketch("floor", XY, { a: [0, 0], b: [40, 0] }, [{ id: "l", type: "line", a: "a", b: "b" }]);
  const stitched = build(doc(wall, strip, floor, { id: "deck", type: "extrude", profile: { sketch: "floor" }, distance: 10, surface: true, operation: "new" }, { id: "join", type: "stitch", bodies: ["strip", "deck"] }));
  assert.equal(stitched.bodies.length, 1, "the two surfaces are one body");
  close(area(stitched, "join"), 2 * 40 * 10, "both strips in it");
});

test("untrim fills the openings in a face", () => {
  const o = kernel.occ;
  const outer = o.makePolygon([[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0]]);
  const hole = o.makeCircleWire([10, 10, 0], [0, 0, 1], 4);
  const face = o.makeFaceWithHoles(outer, [hole]);
  close(o.getSurfaceArea(face), 400 - Math.PI * 16, "the face with its hole", 1e-4);
  close(o.getSurfaceArea(o.untrimFaces!(face)), 400, "untrimmed", 1e-6);
});

test("construction planes, axes and points through a block's edges and a boss's round face", () => {
  const block = { id: "block", type: "box", center: [0, 0, 5], size: [40, 20, 10], operation: "new" };
  const boss = { id: "boss", type: "cylinder", center: [0, 0, 10], axis: [0, 0, 1], radius: 6, height: 8, operation: "add" };
  const built = build(doc(block, boss));
  const edgeAt = (p: Vec3) => {
    const e = kernel.occ.getEdges(body(built, "block")).find((x) => kernel.occ.edgeMidpoint(x).every((v, i) => Math.abs(v - p[i]!) < 1e-6))!;
    assert.ok(e, `an edge at ${p}`);
    return { kind: "edge", signature: { point: kernel.occ.edgeMidpoint(e), length: kernel.occ.edgeLength(e) } };
  };
  const wall = kernel.occ.getFaces(body(built, "block")).find((f) => String(kernel.occ.getFaceType(f)) === "cylinder")!;
  const bossFace = { kind: "face", signature: { point: kernel.occ.faceCenter(wall), normal: kernel.occ.faceNormal(wall), area: kernel.occ.faceArea(wall) } };
  const r = build(doc(
    block,
    boss,
    { id: "slant", type: "datumPlane", method: "twoEdges", base: "plane_xy", offset: 0, edge: edgeAt([0, -10, 10]), edge2: edgeAt([0, 10, 0]) },
    { id: "tan", type: "datumPlane", method: "tangent", base: "plane_xz", offset: 0, face: bossFace },
    { id: "along", type: "datumPlane", method: "alongPath", base: "plane_xy", offset: 0, edge: edgeAt([0, -10, 10]), along: 0.25 },
    { id: "spin", type: "datumAxis", method: "cylinder", face: bossFace },
    { id: "mid", type: "datumPoint", method: "edgePlane", edge: edgeAt([0, -10, 10]), plane: { type: "datum", plane: "plane_yz" } },
    // The tangent plane's x runs along the boss's axis: (4, 0) is 4 mm up it, z = 14.
    { id: "on", type: "sketch", plane: { type: "datum", plane: "tan" }, sketch: sketch("x", XY, { o: [4, 0] }, [{ id: "c", type: "circle", center: "o", radius: 2 }]).sketch },
    { id: "cut", type: "extrude", profile: { sketch: "on" }, distance: 3, reverse: true, operation: "cut" },
  ));
  // The front-top edge (y = -10, z = 10) and the back-bottom one (y = 10, z = 0), both along x: n ∝ x × (0, 20, -10).
  const n = r.datums.slant!.normal;
  close(Math.abs(n[0]), 0, "n has no x part", 1e-9);
  close(Math.abs(n[2] / n[1]), 2, "it slopes 1 in 2", 1e-9);
  close(r.datums.tan!.origin[1], 6, "touches the boss at y = 6 (XZ's normal is +y)");
  close(Math.abs(r.datums.along!.origin[0]), 10, "a quarter along the 40 mm edge");
  assert.deepEqual(r.datums.along!.normal.map((v) => Math.abs(Math.round(v))), [1, 0, 0], "at right angles to it");
  const curveOf = (id: string) => r.extras.find((e): e is Extract<typeof e, { kind: "curve" }> => e.kind === "curve" && e.featureId === id)!;
  const spin = curveOf("spin");
  assert.ok(spin, "the axis is drawn");
  close(Math.abs(spin.positions[0]!) + Math.abs(spin.positions[1]!) + Math.abs(spin.positions[3]!) + Math.abs(spin.positions[4]!), 0, "along the boss's axis x = y = 0", 1e-6);
  const mid = curveOf("mid");
  assert.deepEqual([...mid.positions.slice(-3)].map((v) => Math.round(v * 1e6) / 1e6), [0, -10, 10], "where the front edge meets YZ");
  // The disc (r 2 at z = 14) cut from y = 6 to y = 3, against the boss's wall y = √(36 − x²).
  let cut = 0;
  const N = 400;
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const x = -2 + (4 * (i + 0.5)) / N, z = -2 + (4 * (j + 0.5)) / N;
      if (x * x + z * z <= 4) cut += (Math.sqrt(36 - x * x) - 3) * (4 / N) * (4 / N);
    }
  close(volume(r, "block"), 40 * 20 * 10 + Math.PI * 36 * 8 - cut, "the sketch on the tangent plane cut into the boss", 2e-3);
});
test("a revolve and a circular pattern turn about a construction axis", () => {
  const r = build(doc(
    { id: "two", type: "datumAxis", method: "twoPoints", point: { type: "at", at: [50, 0, 0] }, point2: { type: "at", at: [50, 0, 10] } },
    sketch("prof", XZ, { a: [55, 0], b: [60, 0], c: [60, 10], d: [55, 10] }, ["ab", "bc", "cd", "da"].map((k) => ({ id: k, type: "line", a: k[0], b: k[1] }))),
    { id: "ring", type: "revolve", profile: { sketch: "prof" }, axis: { type: "datum", axis: "two" }, angle: Math.PI * 2, operation: "new" },
  ));
  close(volume(r, "ring"), Math.PI * (100 - 25) * 10, "a ring about x = 50: r 5 to 10, 10 high");
});

test("a tapped hole is drilled at its tap drill and records its thread; a cosmetic one is drawn by two rings", () => {
  const top = { kind: "face", signature: { point: [0, 0, 10], normal: [0, 0, 1], area: 800 } };
  const r = build(doc(
    { id: "block", type: "box", center: [0, 0, 5], size: [40, 20, 10], operation: "new" },
    { id: "tap", type: "hole", face: top, positions: [[0, 0, 10]], diameter: 6, depth: 8, through: false, style: "tapped", thread: "M6", threadDepth: 6 },
  ));
  close(volume(r, "block"), 8000 - Math.PI * 2.5 * 2.5 * 8, "a Ø5 tap drill, 8 deep", 1e-4);
  assert.deepEqual(r.holes[0]!.thread, { callout: "M6x1", major: 6, length: 6, kind: "cosmetic" });
  assert.equal(r.extras.filter((e) => e.kind === "curve" && e.featureId === "tap").length, 2, "a ring at the mouth and one 6 mm in");
  const unc = build(doc(
    { id: "block", type: "box", center: [0, 0, 5], size: [40, 20, 10], operation: "new" },
    { id: "tap", type: "hole", face: top, positions: [[0, 0, 10]], diameter: 6, depth: 8, through: true, style: "tapped", thread: "1/4-20" },
  ));
  assert.deepEqual(unc.holes[0]!.thread, { callout: "1/4-20 UNC", major: 6.35, kind: "cosmetic" });
});

test("stitching a surface that closes a volume makes a solid", () => {
  const half = sketch("half", XZ, { o: [0, 0], s: [0, -10], e: [0, 10] }, [{ id: "a", type: "arc", center: "o", start: "s", end: "e", radius: 10 }]);
  const r = build(doc(half, { id: "ball", type: "revolve", profile: { sketch: "half" }, axis: { type: "datumAxis", axis: "Z" }, angle: Math.PI * 2, surface: true, operation: "new" }, { id: "solid", type: "stitch", bodies: ["ball"] }));
  assert.equal(kernel.occ.getSolids(body(r, "solid")).length, 1, "one solid");
  close(volume(r, "solid"), (4 / 3) * Math.PI * 1000, "a sphere of r 10");
});

test("extend continues a curved surface along itself: a half cylinder round and up, a lofted cone past its end", () => {
  const edgeWhere = (r: RebuildResult, id: string, test: (m: Vec3) => boolean) => {
    const e = kernel.occ.getEdges(body(r, id)).find((x) => test(kernel.occ.edgeMidpoint(x)))!;
    assert.ok(e, "the edge is there");
    return { kind: "edge", signature: { point: kernel.occ.edgeMidpoint(e), length: kernel.occ.edgeLength(e) } };
  };
  // A line at x = 10 from z = 0 to 20 (XZ's y is −z), turned half a turn about Z: a half cylinder r 10, 20 high.
  const wall = sketch("wall", XZ, { a: [10, 0], b: [10, -20] }, [{ id: "l", type: "line", a: "a", b: "b" }]);
  const half = { id: "half", type: "revolve", profile: { sketch: "wall" }, axis: { type: "datumAxis", axis: "Z" }, angle: Math.PI, surface: true, operation: "new" };
  const built = build(doc(wall, half));
  const before = area(built, "half");
  close(before, Math.PI * 10 * 20, "half a cylinder's wall");
  // Round: the straight edge where the half turn ends (at x = −10), 10 mm on round the cylinder.
  const round = build(doc(wall, half, { id: "on", type: "extendSurface", edges: [edgeWhere(built, "half", (m) => m[0] < -9.9 && Math.abs(m[1]) < 1e-6)], distance: 10 }));
  close(area(round, "half"), before + 10 * 20, "10 mm more of arc, 20 high");
  const box = kernel.occ.getBoundingBox(body(round, "half"));
  assert.ok(box.min[1] < -5, "it went on round the cylinder (past y = 0), not off along a tangent");
  // Up: the top half circle, 5 mm further up the cylinder.
  const up = build(doc(wall, half, { id: "on", type: "extendSurface", edges: [edgeWhere(built, "half", (m) => m[2] > 19.9)], distance: 5 }));
  close(area(up, "half"), before + Math.PI * 10 * 5, "5 mm more of height");
  // A frustum r 10 → r 5 over 30 (smooth loft of two circles), its top continued 10 mm along its slant: the cone goes on.
  const top = { id: "top", type: "datumPlane", base: "plane_xy", offset: 30 };
  const loftDoc = [disc("low", XY, 10), top, disc("high", { type: "datum", plane: "top" }, 5), { id: "skin", type: "loft", profiles: [{ sketch: "low" }, { sketch: "high" }], surface: true, operation: "new" }];
  const lofted = build(doc(...loftDoc));
  const slant = Math.hypot(5, 30);
  const longer = build(doc(...loftDoc, { id: "on", type: "extendSurface", edges: [edgeWhere(lofted, "skin", (m) => m[2] > 29.9)], distance: 10 }));
  const r2 = 5 - (10 * 5) / slant;
  close(area(longer, "skin") - area(lofted, "skin"), Math.PI * (5 + r2) * 10, "a cone's strip, 10 mm of slant past r 5", 2e-3);
  close(kernel.occ.getBoundingBox(body(longer, "skin")).max[2], 30 + (10 * 30) / slant, "it rises on along the slant", 2e-3);
});

test("replace face: a block's top replaced by a slanted surface; a box with no lid untrimmed as one opening; a tube trimmed by a cylinder and its saddle filled", () => {
  // A 40 × 20 × 10 block; a sheet over it from z = 14 at x = −30 to z = 18 at x = 30 (a surface extrude of a line on XZ).
  const block = { id: "block", type: "box", center: [0, 0, 5], size: [40, 20, 10], operation: "new" };
  const sheet = sketch("sheet", XZ, { a: [-30, -14], b: [30, -18] }, [{ id: "l", type: "line", a: "a", b: "b" }]);
  const lid = { id: "lid", type: "extrude", profile: { sketch: "sheet" }, distance: 40, symmetric: true, surface: true, operation: "new" };
  const top = { kind: "face", signature: { point: [0, 0, 10], normal: [0, 0, 1], area: 800 } };
  const r = build(doc(block, sheet, lid, { id: "swap", type: "replaceFace", face: top, surface: "lid" }));
  // Under the sheet z = 16 + x / 15 over x from −20 to 20: the mean height is 16, so 40 × 20 × 16.
  close(volume(r, "block"), 40 * 20 * 16, "the block grown to the sheet");
  close(kernel.occ.getBoundingBox(body(r, "block")).max[2], 16 + 20 / 15, "its high side under the sheet");
  // Cut back: a sheet through the block at z = 6.
  const low = sketch("low", XZ, { a: [-30, -6], b: [30, -6] }, [{ id: "l", type: "line", a: "a", b: "b" }]);
  const cut = build(doc(block, low, { ...lid, profile: { sketch: "low" } }, { id: "swap", type: "replaceFace", face: top, surface: "lid" }));
  close(volume(cut, "block"), 40 * 20 * 6, "the block cut back to z = 6");
  // A bored block's top replaced: the bore runs on up to the sheet, open (the sheet is not kept across it).
  const bored = build(doc(block, { id: "bore", type: "hole", face: top, positions: [[0, 0, 10]], diameter: 5, depth: 10, through: true, style: "simple" }, sheet, lid, { id: "swap", type: "replaceFace", face: { kind: "face", signature: { point: [15, 0, 10], normal: [0, 0, 1], area: 800 - Math.PI * 6.25 } }, surface: "lid" }));
  close(volume(bored, "block"), (40 * 20 - Math.PI * 6.25) * 16, "the block grown to the sheet, its bore open all the way", 2e-3);
  // A box with no lid: the four walls of a 20 × 20 square's surface extrude, 10 high, and a floor; its rim filled.
  const walls = { id: "walls", type: "extrude", profile: { sketch: "sq" }, distance: 10, surface: true, operation: "new" };
  const open = build(doc(square("sq", XY, 10), walls));
  const rim = kernel.occ.getEdges(body(open, "walls")).find((e) => kernel.occ.edgeMidpoint(e)[2] > 9.99)!;
  const sig = { point: kernel.occ.edgeMidpoint(rim), length: kernel.occ.edgeLength(rim) };
  const lidded = build(doc(square("sq", XY, 10), walls, { id: "fill", type: "untrimSurface", body: "walls", edges: [{ kind: "edge", signature: sig }] }));
  close(area(lidded, "walls"), 4 * 20 * 10 + 400, "the four walls and the lid across them");
  // A tube r 5 along Z, trimmed by a cylinder r 20 about X (its top a saddle), and the saddle filled. The drum, a circle
  // extruded, has its surface's normal pointing in: the side kept is inside it.
  const ring = disc("ring", XY, 5);
  const tube = { id: "tube", type: "extrude", profile: { sketch: "ring" }, distance: 40, surface: true, operation: "new" };
  const drum = sketch("drum", { type: "datum", plane: "plane_yz" }, { o: [0, 0] }, [{ id: "c", type: "circle", center: "o", radius: 20 }]);
  const roll = { id: "roll", type: "extrude", profile: { sketch: "drum" }, distance: 30, symmetric: true, surface: true, operation: "new" };
  const trimmed = build(doc(ring, tube, drum, roll, { id: "cut", type: "trimSurface", body: "tube", toolBody: "roll", keepFront: true }));
  const tb = kernel.occ.getBoundingBox(body(trimmed, "tube"));
  close(tb.max[2], 20, "the tube ends where it meets the drum, at its highest z = 20 (at y = 0)");
  assert.ok(tb.max[2] - Math.sqrt(400 - 25) > 0.1, "a saddle: lower at y = ±5");
  const top2 = kernel.occ.getEdges(body(trimmed, "tube")).find((e) => kernel.occ.edgeMidpoint(e)[2] > 15)!;
  const filled = build(doc(ring, tube, drum, roll, { id: "cut", type: "trimSurface", body: "tube", toolBody: "roll", keepFront: true },
    { id: "fill", type: "untrimSurface", body: "tube", edges: [{ kind: "edge", signature: { point: kernel.occ.edgeMidpoint(top2), length: kernel.occ.edgeLength(top2) } }] }));
  assert.ok(area(filled, "tube") > area(trimmed, "tube") + Math.PI * 25 * 0.99, "the saddle is closed by a face at least as big as the tube's section");
});

test("replace face on a turned rod with a bore: its walls are split at their seams, and the bore stays open", () => {
  const o = kernel.occ;
  const sheet = o.extrude(o.translate(o.makeLineEdge([-5, 0, -15], [-10, 0, 15]), [0, -20, 0]), [0, 1, 0], 40);
  let rod = o.revolve(o.makeFace(o.makePolygon([[0, 0, 0], [20, 0, 0], [20, 0, 10], [0, 0, 10]])), [0, 0, 0], [-1, 0, 0], Math.PI * 2);
  rod = o.cut(rod, o.makeCylinder([25, 0, 0], [-1, 0, 0], 2.5, 40));
  const before = o.getVolume(rod);
  const end = o.getFaces(rod).find((f) => Math.abs(o.faceCenter(f)[0]) < 1e-6 && String(o.getFaceType(f)) === "plane")!;
  // The sheet x = −7.5 − z / 6: on average 7.5 past the end, over the annulus r 2.5 to 10.
  close(o.getVolume(replaceFace(o, rod, end, sheet)) - before, Math.PI * (100 - 6.25) * 7.5, "the rod grown 7.5 on average", 1e-6);
});
