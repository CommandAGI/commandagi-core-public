// What the editor reads through the browser's payload kernel when a value cannot be known: it says
// "unknown", never a plausible 0 or a silently chosen neighbour (docs/research/cad-kernels.md,
// 2026-10-14 § CommandAGI's weaknesses). The observations below are the wire format the 3D service
// sends; nothing of ours is faked.
import test from "node:test";
import assert from "node:assert/strict";
import type { BodyObservation, DocumentObservation, EdgeObservation, Vec3 } from "@commandagi/3d-core/observation";
import type { TopoRef } from "@commandagi/3d-core/types";
import { payloadKernel } from "../kernel/occ/payload";
import { findInterferences, massProperties, modelStats } from "./measure";
import { resolveEdge, resolveEdgesAcross, type AmbiguousRef } from "./topology";

function line(index: number, a: Vec3, b: Vec3, vertices: [number, number]): EdgeObservation {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as Vec3;
  const length = Math.hypot(...d);
  return {
    index,
    midpoint: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    length,
    polyline: [...a, ...b],
    curve: { type: "line", start: a, end: b, direction: d.map((x) => x / length) as Vec3 },
    vertices,
  };
}

/** A body with the given straight edges; its mass is a 10 mm cube's unless `volume` says otherwise. */
function body(id: string, segments: [Vec3, Vec3][], volume: number = 1000): BodyObservation {
  const vertices = segments.flatMap(([a, b], i) => [
    { index: 2 * i, position: a },
    { index: 2 * i + 1, position: b },
  ]);
  return {
    id,
    featureIds: [id],
    bounds: { min: [0, 0, 0], max: [10, 10, 10] },
    mass: { volume, surfaceArea: 600, centerOfMass: [5, 5, 5], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
    faces: [],
    edges: segments.map(([a, b], i) => line(i, a, b, [2 * i, 2 * i + 1])),
    vertices,
  };
}

function observe(...bodies: BodyObservation[]): DocumentObservation {
  return { documentId: "doc", digest: "d", bodies, errors: {}, rebuildMs: 0 };
}

const TOP_EDGES: [Vec3, Vec3][] = [
  [[0, 0, 10], [10, 0, 10]],
  [[10, 0, 10], [10, 10, 10]],
  [[10, 10, 10], [0, 10, 10]],
  [[0, 10, 10], [0, 0, 10]],
];

test("a body whose volume the kernel could not measure has an unknown volume and mass, not 0", () => {
  // JSON carries a NaN volume as null; the panel used to show 0 mm³ and 0 g for it.
  const { occ, bodyHandles } = payloadKernel(observe(body("ok", TOP_EDGES), body("broken", TOP_EDGES, null as never)));
  const [ok, broken] = [bodyHandles[0]!, bodyHandles[1]!];

  assert.equal(massProperties(occ, ok).volume, 1000);
  assert.deepEqual(massProperties(occ, ok).unmeasured, []);
  const p = massProperties(occ, broken);
  assert.equal(p.volume, null);
  assert.deepEqual(p.unmeasured.map((u) => u.what), ["volume"]);

  const stats = modelStats(occ, [ok, broken]);
  assert.equal(stats.totalVolume, null, "a total missing one body is not a total");
  assert.equal(stats.unmeasuredBodies, 1);
  assert.equal(modelStats(occ, [ok]).totalVolume, 1000);
});

test("an interference check the kernel cannot make is reported as unchecked, not as clear", () => {
  // The browser's payload kernel refuses `intersect`; that refusal used to read as "no interference".
  const { occ, bodyHandles } = payloadKernel(observe(body("a", TOP_EDGES), body("b", TOP_EDGES)));
  const found = findInterferences(occ, [
    { id: "a", shape: bodyHandles[0]! },
    { id: "b", shape: bodyHandles[1]! },
  ]);
  assert.deepEqual(found, [{ a: "a", b: "b", volume: null }]);
});

test("an edge pick that two edges match equally is refused, not re-targeted to one of them", () => {
  // The pick was the whole front top edge, 10 mm long. An upstream slot then split it into two equal
  // halves; each half is as near as the other, and a fillet must not round whichever came first.
  const pick: TopoRef = {
    kind: "edge",
    signature: { point: [5, 0, 10], length: 10, dir: [1, 0, 0] },
  };
  const split = body("split", [
    [[0, 0, 10], [4, 0, 10]],
    [[6, 0, 10], [10, 0, 10]],
    ...TOP_EDGES.slice(1),
  ]);
  const { occ, bodyHandles } = payloadKernel(observe(split));
  const shape = bodyHandles[0]!;

  assert.equal(resolveEdge(occ, shape, pick), null);
  const refused: AmbiguousRef[] = [];
  assert.equal(resolveEdgesAcross(occ, [shape], [pick], refused).size, 0);
  assert.equal(refused.length, 1);
  assert.ok(refused[0]!.secondScore - refused[0]!.bestScore < 1e-9);
});

test("an exact edge pick still resolves beside its neighbours, and a moved edge with no rival follows it", () => {
  const { occ, bodyHandles } = payloadKernel(observe(body("box", TOP_EDGES)));
  const shape = bodyHandles[0]!;
  const front: TopoRef = { kind: "edge", signature: { point: [5, 0, 10], length: 10, dir: [1, 0, 0] } };
  const e = resolveEdge(occ, shape, front);
  assert.deepEqual(occ.edgeMidpoint(e!), [5, 0, 10]);

  // The box grew 1 mm in z: the front edge moved; no other edge is near, so the pick follows it.
  const taller = payloadKernel(observe(body("box", TOP_EDGES.map(([a, b]) => [[a[0], a[1], 11], [b[0], b[1], 11]] as [Vec3, Vec3]))));
  const moved = resolveEdge(taller.occ, taller.bodyHandles[0]!, front);
  assert.deepEqual(taller.occ.edgeMidpoint(moved!), [5, 0, 11]);
});
