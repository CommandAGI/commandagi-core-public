/**
 * CONSTRUCTION GEOMETRY: each method of a construction plane, axis and point against a place worked out by hand, and
 * the refusals that keep a plane from landing near where it might be.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { addFeature, newDocument } from "./document";
import { resolveConstruction, resolveDatumPlanes } from "./datum-planes";
import { midplane, planesMeet, planeThroughLines, planeThroughPoints, tangentPlane, threePlanesMeet, type Plane } from "./construction";
import { placeDatumAxis, placeDatumPlane, placeDatumPoint, type ConstructionReader } from "./construction-features";
import type { Feature, ThreeDDocument, TopoRef, Vec3 } from "./types";

const near = (a: readonly number[], b: readonly number[], what: string) =>
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) < 1e-9, `${what}: got [${a.join(", ")}], want [${b.join(", ")}]`));
const XY: Plane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
const XZ: Plane = { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] };
const YZ: Plane = { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };

test("a midplane of two parallel planes is halfway; of two that meet, it halves their angle", () => {
  const top = { ...XY, origin: [0, 0, 30] as Vec3 };
  near(midplane(XY, top).origin, [0, 0, 15], "between z = 0 and z = 30");
  const m = midplane(XZ, YZ);
  near(m.normal, [Math.SQRT1_2, Math.SQRT1_2, 0], "the bisector of XZ and YZ");
});

test("three points, two edges and three planes place what they must, and refuse what does not exist", () => {
  const p = planeThroughPoints([0, 0, 5], [10, 0, 5], [0, 10, 5]);
  near(p.normal, [0, 0, 1], "three points at z = 5");
  near(p.xAxis, [1, 0, 0], "x from the first point to the second");
  assert.throws(() => planeThroughPoints([0, 0, 0], [1, 1, 1], [2, 2, 2]), /lie on one line/);
  near(planeThroughLines({ origin: [0, 0, 3], dir: [1, 0, 0] }, { origin: [0, 4, 3], dir: [1, 0, 0] }).normal, [0, 0, 1], "two parallel edges at z = 3");
  assert.throws(() => planeThroughLines({ origin: [0, 0, 0], dir: [1, 0, 0] }, { origin: [0, 0, 5], dir: [0, 1, 0] }), /skew/);
  near(threePlanesMeet({ ...XY, origin: [0, 0, 7] }, { ...XZ, origin: [0, 2, 0] }, { ...YZ, origin: [3, 0, 0] }), [3, 2, 7], "the corner of three planes");
  assert.throws(() => planesMeet(XY, { ...XY, origin: [0, 0, 1] }), /parallel/);
});

test("a tangent plane touches a cylinder at the angle asked, from the base plane's normal", () => {
  const cyl = { kind: "revolved" as const, axis: { origin: [0, 0, 0] as Vec3, dir: [0, 0, 1] as Vec3 }, radius: 10 };
  // The base XZ's normal is +Y: at 0 the plane touches at (0, 10, z); a quarter turn about +Z takes it to (-10, 0, z).
  near(tangentPlane(cyl, XZ, 0).origin, [0, 10, 0], "at 0");
  near(tangentPlane(cyl, XZ, Math.PI / 2).origin, [-10, 0, 0], "a quarter turn on");
});

/** A reader of a 40 × 20 × 10 block's top edges and a Ø12 boss on it, as the rebuild's reader reads the bodies. */
const block: ConstructionReader = {
  datum: (id) => ({ plane_xy: XY, plane_xz: XZ, plane_yz: YZ } as Record<string, Plane>)[id] ?? null,
  axis: () => null,
  point: () => null,
  vertex: (ref) => ref.signature.point,
  edge: (ref) => {
    const [x, y, z] = ref.signature.point;
    if (ref.label === "rim") return { circle: { center: [20, 10, 10], normal: [0, 0, 1], radius: 6 }, at: () => ({ point: [26, 10, 10], tangent: [0, 1, 0] }) };
    const dir = ref.signature.dir!;
    return { line: { origin: [x, y, z], dir }, at: (t) => ({ point: [x + (t - 0.5) * 40 * dir[0], y + (t - 0.5) * 40 * dir[1], z], tangent: dir }) };
  },
  face: (ref) => (ref.label === "boss" ? { round: { kind: "revolved", axis: { origin: [20, 10, 0], dir: [0, 0, 1] }, radius: 6 } } : { plane: { origin: ref.signature.point, normal: ref.signature.normal!, xAxis: [1, 0, 0] } }),
};
const edge = (point: Vec3, dir: Vec3, label?: string): TopoRef => ({ kind: "edge", signature: { point, dir, length: 40 }, ...(label ? { label } : {}) });
const corner = (point: Vec3): TopoRef => ({ kind: "vertex", signature: { point } });
const base = { name: "P", offset: 0 } as const;

test("every method of a construction plane, on a block's edges and corners", () => {
  const front = edge([20, 0, 10], [1, 0, 0]), back = edge([20, 20, 10], [1, 0, 0]);
  const at = (f: object) => placeDatumPlane({ id: "p", type: "datumPlane", base: "plane_xy", ...base, ...f } as never, block);
  near(at({ method: "twoEdges", edge: front, edge2: back }).origin, [20, 0, 10], "through the top's two long edges");
  near(at({ method: "twoEdges", edge: front, edge2: back, offset: 2 }).origin, [20, 0, 12], "and 2 mm above");
  near(at({ method: "threePoints", point: { type: "vertex", ref: corner([0, 0, 10]) }, point2: { type: "at", at: [40, 0, 0] }, point3: { type: "vertex", ref: corner([0, 20, 10]) } }).normal, unitOf([10, 0, 40]), "a slanted plane through three corners");
  near(at({ method: "alongPath", edge: front, along: 0.25 }).origin, [10, 0, 10], "a quarter along the front edge");
  near(at({ method: "alongPath", edge: front, along: 0.25 }).normal, [1, 0, 0], "at right angles to it");
  near(at({ method: "perpendicular", edge: front }).normal, [0, -1, 0], "through the front edge, upright to XY");
  near(at({ method: "axisPoint", axis: { type: "datumAxis", axis: "Z" }, point: { type: "at", at: [5, 5, 0] } }).normal, unitOf([-1, 1, 0]), "through Z and (5, 5)");
  near(at({ method: "tangent", face: { kind: "face", label: "boss", signature: { point: [26, 10, 5] } }, base: "plane_yz" }).origin, [26, 10, 0], "touching the boss on its +X side");
  near(at({ method: "midplane", base2: "plane_xz" }).normal, unitOf([0, 1, 1]), "between XY and XZ");
  assert.throws(() => at({ method: "twoEdges", edge: front }), /second edge is not given/);
  assert.throws(() => at({ method: "tangent", face: { kind: "face", signature: { point: [0, 0, 10], normal: [0, 0, 1] } } }), /not a cylinder/);
});

test("every method of a construction axis and point", () => {
  const ax = (f: object) => placeDatumAxis({ id: "a", name: "A", type: "datumAxis", ...f } as never, block);
  const boss = { kind: "face" as const, label: "boss", signature: { point: [26, 10, 5] as Vec3 } };
  near(ax({ method: "cylinder", face: boss }).origin, [20, 10, 0], "the boss's axis");
  near(ax({ method: "twoPlanes", plane: { type: "datum", plane: "plane_xz" }, plane2: { type: "datum", plane: "plane_yz" } }).dir, [0, 0, -1], "where XZ meets YZ (along XZ × YZ)");
  near(ax({ method: "twoPoints", point: { type: "at", at: [0, 0, 0] }, point2: { type: "at", at: [0, 0, 9] } }).dir, [0, 0, 1], "through two points");
  near(ax({ method: "edge", edge: edge([20, 0, 10], [1, 0, 0]) }).dir, [1, 0, 0], "along an edge");
  const top = { kind: "face" as const, signature: { point: [20, 10, 10] as Vec3, normal: [0, 0, 1] as Vec3 } };
  near(ax({ method: "perpendicular", face: top, point: { type: "at", at: [3, 4, 50] } }).origin, [3, 4, 10], "upright to the top through (3, 4)");
  const pt = (f: object) => placeDatumPoint({ id: "q", name: "Q", type: "datumPoint", ...f } as never, block);
  near(pt({ method: "center", edge: edge([26, 10, 10], [0, 1, 0], "rim") }), [20, 10, 10], "the rim's centre");
  near(pt({ method: "edgePlane", edge: edge([20, 0, 10], [1, 0, 0]), plane: { type: "datum", plane: "plane_yz" } }), [0, 0, 10], "where the front edge meets YZ");
  near(pt({ method: "vertex", point: { type: "vertex", ref: corner([40, 20, 10]) } }), [40, 20, 10], "at a corner");
});

test("the document alone places what reads only planes and points, and leaves what reads edges to the rebuild", () => {
  let doc: ThreeDDocument = newDocument("construct");
  const add = (f: object) => (doc = addFeature(doc, { name: "x", ...f } as Feature));
  add({ id: "pa", type: "datumPoint", method: "vertex", point: { type: "at", at: [0, 0, 6] } });
  add({ id: "pb", type: "datumPoint", method: "threePlanes", plane: { type: "datum", plane: "plane_xy" }, plane2: { type: "datum", plane: "plane_xz" }, plane3: { type: "datum", plane: "plane_yz" } });
  add({ id: "tri", type: "datumPlane", method: "threePoints", base: "plane_xy", offset: 0, point: { type: "datum", point: "pa" }, point2: { type: "at", at: [6, 0, 0] }, point3: { type: "at", at: [0, 6, 0] } });
  add({ id: "on", type: "datumPlane", base: "tri", offset: 1 });
  add({ id: "edgy", type: "datumPlane", method: "twoEdges", base: "plane_xy", offset: 0, edge: edge([0, 0, 0], [1, 0, 0]), edge2: edge([0, 5, 0], [1, 0, 0]) });
  const { planes, points } = resolveConstruction(doc);
  near(points.get("pb")!, [0, 0, 0], "XY, XZ and YZ meet at the origin");
  near(planes.get("tri")!.normal, unitOf([1, 1, 1]), "the plane through (0,0,6), (6,0,0), (0,6,0)");
  near(planes.get("on")!.origin, [0, 0, 6].map((v, i) => v + unitOf([1, 1, 1])[i]!), "an offset of it follows it");
  assert.equal(resolveDatumPlanes(doc).has("edgy"), false, "a plane through edges waits for the bodies");
});

function unitOf(v: Vec3): Vec3 {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
}
