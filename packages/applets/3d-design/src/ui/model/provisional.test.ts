// An edit drawn before its build (./provisional.ts): a delete or a move of a body nothing else reads is drawn from the
// last build at once, every other body keeping its arrays (so the viewport keeps its view); any other edit waits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument } from "@commandagi/3d-core/document";
import { removeFeature } from "@commandagi/3d-core/document";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { provisionalResult as draw } from "./provisional";
import { instancedMeshBody, placementMatrix } from "./mesh-instance";
import type { RebuildResult } from "./rebuild";

/** The result a provisional draw draws, or null. */
const provisionalResult = (before: ThreeDDocument, after: ThreeDDocument, result: RebuildResult) => draw(before, after, result)?.result ?? null;

const box = (id: string, center: [number, number, number]): Feature => ({ id, type: "box", name: id, center, size: [100, 100, 100], operation: "new" }) as unknown as Feature;
const placed = (id: string, position: [number, number, number]): Feature =>
  ({ id, type: "externalPart", name: id, fileName: "desk.glb", importer: "glb", placement: { position, quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" }) as unknown as Feature;

const file = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]) };

/** A document of boxes and placements, and a build of it as the page holds one (meshes, mesh bodies). */
function office(): { doc: ThreeDDocument; result: RebuildResult } {
  const doc = newDocument("Office");
  const features = [box("floor", [0, 0, -100]), box("ceiling", [0, 0, 2700]), box("wall", [5000, 0, 1350]), placed("desk-1", [100, 0, 0]), placed("desk-2", [2000, 0, 0])];
  const withAll = { ...doc, features: Object.fromEntries(features.map((f) => [f.id, f])) } as ThreeDDocument;
  const tri = (z: number) => ({ positions: new Float32Array([0, 0, z, 1, 0, z, 0, 1, z]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) });
  const meshes = ["floor", "ceiling", "wall"].map((id, i) => ({ id, shape: i, mesh: tri(i * 100), featureIds: [id] }));
  const meshBodies = ["desk-1", "desk-2"].map((id) => {
    const f = withAll.features[id] as Extract<Feature, { type: "externalPart" }>;
    return instancedMeshBody({ id: `mesh_${id}`, featureId: id, indices: new Uint32Array([0, 1, 2]), uv: new Float32Array(6) }, { ...file, matrix: placementMatrix(f.placement.position, f.placement.quaternion, 1) });
  });
  const result = { doc: withAll, bodies: meshes.map((m) => ({ id: m.id, shape: m.shape, featureIds: m.featureIds })), meshes, meshBodies, extras: [], placed: [], errors: {}, sketches: new Map(), results: new Map() } as unknown as RebuildResult;
  return { doc: withAll, result };
}

test("a delete of a body nothing reads is drawn at once: that body gone, every other body's arrays the same", () => {
  const { doc, result } = office();
  const after = removeFeature(doc, "ceiling");
  const drawn = provisionalResult(doc, after, result);
  assert.ok(drawn, "drawn before its build");
  assert.deepEqual(drawn.meshes.map((m) => m.id), ["floor", "wall"]);
  assert.equal(drawn.meshes[0], result.meshes[0], "the floor's triangles are the ones drawn (its view is kept)");
  assert.equal(drawn.meshBodies[0], result.meshBodies[0]);
  assert.equal(drawn.doc.features, after.features);
  const desk = provisionalResult(doc, removeFeature(doc, "desk-2"), result)!;
  assert.deepEqual(desk.meshBodies.map((m) => m.id), ["mesh_desk-1"]);
  assert.equal(desk.meshes[1], result.meshes[1]);
});

test("a move of a placed model is its new matrix over the same arrays; a box's move moves its triangles", () => {
  const { doc, result } = office();
  const desk = doc.features["desk-2"] as Extract<Feature, { type: "externalPart" }>;
  const moved = { ...doc, features: { ...doc.features, "desk-2": { ...desk, placement: { ...desk.placement, position: [2000, 3000, 0] } } as Feature } };
  const drawn = provisionalResult(doc, moved, result)!;
  const body = drawn.meshBodies.find((m) => m.id === "mesh_desk-2")!;
  assert.equal(body.instance!.positions, file.positions, "the file's arrays, not a copy");
  assert.deepEqual([body.instance!.matrix[12], body.instance!.matrix[13], body.instance!.matrix[14]], [2000, 3000, 0]);
  assert.deepEqual(Array.from(body.positions.slice(0, 3)), [2000, 3000, 0], "its vertices where it stands now");
  assert.equal(drawn.meshBodies[0], result.meshBodies[0], "the other placement is as it was");
  const wall = doc.features.wall!;
  const shifted = provisionalResult(doc, { ...doc, features: { ...doc.features, wall: { ...wall, center: [5000, 250, 1350] } as Feature } }, result)!;
  const m = shifted.meshes.find((x) => x.id === "wall")!;
  assert.deepEqual(Array.from(m.mesh.positions.slice(0, 3)), [0, 250, 200]);
  assert.equal(m.mesh.indices, result.meshes[2]!.mesh.indices);
});

test("a parameter's change is the change of the fields it binds", () => {
  const { doc, result } = office();
  const sized = { ...doc, parameters: { w: { name: "w", value: 100, bindings: [{ target: "wall", field: "center.1" }] } } as never };
  // The parameter moves the wall: drawn as the move of its triangles.
  const drawn = draw(sized, { ...sized, parameters: { w: { name: "w", value: 350, bindings: [{ target: "wall", field: "center.1" }] } } as never }, result)!;
  assert.deepEqual(drawn.drawn, [{ id: "wall", featureIds: ["wall"], how: "moved" }]);
  // A parameter that binds nothing changes nothing the build makes: the last build is drawn as it is.
  const loose = { ...doc, parameters: { k: { name: "k", value: 1 } } as never };
  assert.deepEqual(draw(loose, { ...loose, parameters: { k: { name: "k", value: 2 } } as never }, result)?.drawn, []);
});

test("any other edit waits for its build", () => {
  const { doc, result } = office();
  // A feature added.
  assert.equal(provisionalResult(doc, { ...doc, features: { ...doc.features, more: box("more", [0, 0, 0]) } }, result), null);
  // A box resized, not moved.
  const wall = doc.features.wall!;
  assert.equal(provisionalResult(doc, { ...doc, features: { ...doc.features, wall: { ...wall, size: [1, 1, 1] } as Feature } }, result), null);
  // A body another feature reads: a cut names the ceiling.
  const cut = { id: "hole", type: "box", name: "hole", center: [0, 0, 2700], size: [10, 10, 500], operation: "cut", consumes: ["ceiling"] } as unknown as Feature;
  const withCut = { ...doc, features: { ...doc.features, hole: cut } };
  assert.equal(provisionalResult(withCut, removeFeature(withCut, "ceiling"), result), null);
  // A boolean that names no operand reads every body before it.
  const implicit = { ...doc, features: { ...doc.features, hole: { ...cut, consumes: undefined } as Feature } };
  assert.equal(provisionalResult(implicit, removeFeature(implicit, "wall"), result), null);
  // A parameter that drives a code part's inputs changed: what the code makes is not known here.
  const coded = { ...doc, parameters: { w: { name: "w", value: 2, bindings: [{ target: "wall", field: "inputs.w" }] } } as never };
  assert.equal(provisionalResult(coded, { ...coded, parameters: { w: { name: "w", value: 3, bindings: [{ target: "wall", field: "inputs.w" }] } } as never }, result), null);
  // A non-uniform scale of a placed model.
  const desk = doc.features["desk-1"] as Extract<Feature, { type: "externalPart" }>;
  assert.equal(provisionalResult(doc, { ...doc, features: { ...doc.features, "desk-1": { ...desk, placement: { ...desk.placement, scaleXYZ: [1, 2, 1] } } as Feature } }, result), null);
  // The same document is its build.
  assert.equal(provisionalResult(doc, doc, result), result);
});

test("behind its gate, an extrude's distance is drawn by a scale along its sketch's normal; off, it waits", () => {
  const extrude = { id: "plate", type: "extrude", name: "plate", profile: { sketch: "s" }, distance: 10, operation: "new" } as unknown as Feature;
  const sketch = { id: "s", type: "sketch", name: "s", plane: { type: "datum", plane: "XY" }, sketch: { points: {}, pointOrder: [], segments: {}, segmentOrder: [] } } as unknown as Feature;
  const doc = { ...newDocument("Plate"), features: { s: sketch, plate: extrude } } as ThreeDDocument;
  // A plate of 0..10 in z over a sketch on z = 5 facing +z: its top rises, its base stays on the plane.
  const mesh = { positions: new Float32Array([0, 0, 5, 1, 0, 5, 0, 1, 15]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 0]), indices: new Uint32Array([0, 1, 2]) };
  const frame = { origin: [0, 0, 5], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
  const result = {
    doc, bodies: [{ id: "plate", shape: 0, featureIds: ["plate"] }], meshes: [{ id: "plate", shape: 0, mesh, featureIds: ["plate"] }], meshBodies: [], extras: [], placed: [], errors: {},
    sketches: new Map([["s", { feature: "s", mount: { kind: "plane", frame } }]]), results: new Map(),
  } as unknown as RebuildResult;
  const deeper = { ...doc, features: { ...doc.features, plate: { ...extrude, distance: 25 } as Feature } };
  assert.equal(draw(doc, deeper, result), null, "off by default");
  const drawn = draw(doc, deeper, result, { predict: true })!;
  assert.deepEqual(drawn.drawn, [{ id: "plate", featureIds: ["plate"], how: "predicted" }]);
  assert.deepEqual(Array.from(drawn.result.meshes[0]!.mesh.positions), [0, 0, 5, 1, 0, 5, 0, 1, 30]);
  assert.deepEqual(Array.from(drawn.result.meshes[0]!.mesh.normals), [0, 0, 1, 0, 0, 1, 1, 0, 0], "a side's normal stays across the scale");
  // A draft, or a feature reading the plate, waits for the build.
  assert.equal(draw({ ...doc, features: { ...doc.features, plate: { ...extrude, draftAngle: 0.1 } as Feature } }, { ...deeper, features: { ...deeper.features, plate: { ...extrude, distance: 25, draftAngle: 0.1 } as Feature } }, result, { predict: true }), null);
  const fillet = { id: "round", type: "fillet", name: "round", radius: 1, edges: [], consumes: ["plate"] } as unknown as Feature;
  assert.equal(draw({ ...doc, features: { ...doc.features, round: fillet } }, { ...deeper, features: { ...deeper.features, round: fillet } }, result, { predict: true }), null);
});
