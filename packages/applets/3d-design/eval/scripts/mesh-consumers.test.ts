import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { evalThreeD } from "../src/eval.js";
import { observeThreeD } from "../src/observe.js";
import { materializeDoc } from "../src/materialize.js";
import { simSpecFromDoc } from "../src/sim.js";
function fixture() {
  let doc = addFeature(newDocument("Native mesh"), {
    id: "source",
    name: "Plane",
    type: "meshBody",
    positions: [0, 0, 0, 2, 0, 0, 0, 2, 0],
    indices: [0, 1, 2],
  });
  doc = addFeature(doc, {
    id: "move",
    name: "Move",
    type: "meshModifier",
    input: "source",
    modifier: { kind: "displace", distance: 3 },
  });
  return serializeDocument(doc);
}
function glbBounds(bytes: Buffer) {
  const len = bytes.readUInt32LE(12),
    json = JSON.parse(bytes.subarray(20, 20 + len).toString());
  const accessor = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
  return { min: accessor.min, max: accessor.max };
}
test("actual headless eval includes the native mesh and refuses to call its volume exact", async () => {
  const result = await evalThreeD(fixture());
  assert.equal(result.bodies, 1);
  assert.equal(result.meshTris, 1);
  assert.deepEqual(glbBounds(result.glb), { min: [0, 0, 3], max: [2, 2, 3] });
  assert.equal(result.measure.volume, null);
  assert.equal(result.measure.exact, false);
  assert.deepEqual(result.measure.boundingBox?.min, [0, 0, 3]);
});
test("actual observe and materialize viewers carry mesh triangles while native mesh stays outside OCC topology", async () => {
  const observed = await observeThreeD(fixture(), "test-digest");
  assert.equal(observed.meshTris, 1);
  assert.deepEqual(glbBounds(observed.glb), { min: [0, 0, 3], max: [2, 2, 3] });
  assert.equal(
    observed.observation.bodies.length,
    0,
    "native meshes are not invented B-rep face handles",
  );
  const materialized = await materializeDoc(fixture());
  assert.equal(materialized.meshTris, 1);
  assert.equal(materialized.bodies, 1);
  assert.deepEqual(glbBounds(materialized.glb), { min: [0, 0, 3], max: [2, 2, 3] });
});
test("the real simulation compiler sees the modified body rather than its consumed source", async () => {
  const result = await simSpecFromDoc(fixture());
  assert.equal(result.bodies, 1);
  assert.deepEqual(result.errors, {});
  // The scene body (metres) beside the floor.
  const center = (result.spec.bodies as { id: string; at: number[] }[]).find((b) => b.id !== "ground")!.at;
  assert.ok(Array.isArray(center));
  assert.ok(Math.abs(center[2]! - 0.003) < 1e-9);
});

test("mixed headless exports retain solid triangles and placed native geometry without reporting partial volume", async () => {
  const { deserializeDocument } = await import("@commandagi/3d-core/io");
  let doc = deserializeDocument(fixture());
  doc.bodyMeta.mesh_source = {
    transform: { position: [0, 0, 5], pivot: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
  };
  const placed = await simSpecFromDoc(serializeDocument(doc));
  const center = (placed.spec.bodies as { id: string; at: number[] }[]).find((b) => b.id !== "ground")!.at;
  assert.ok(Array.isArray(center));
  assert.ok(
    Math.abs(center[2]! - 0.008) < 1e-9,
    "headless launch must use the same placed mesh as the viewport",
  );
  doc = addFeature(doc, {
    id: "solid",
    name: "Box",
    type: "box",
    center: [0, 0, 0],
    size: [1, 1, 1],
    operation: "new",
  });
  const result = await evalThreeD(serializeDocument(doc));
  assert.equal(result.bodies, 2);
  assert.ok(result.meshTris > 1);
  assert.equal(result.measure.exact, false);
  assert.equal(result.measure.volume, null);
  assert.equal(glbBounds(result.glb).max[2], 8);
});

test("placed mesh overflow refuses before emitting invalid GLB bounds", async () => {
  const { deserializeDocument } = await import("@commandagi/3d-core/io");
  const doc = deserializeDocument(fixture());
  doc.bodyMeta.mesh_source = {
    transform: { position: [1e100, 0, 0], pivot: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
  };
  await assert.rejects(() => evalThreeD(serializeDocument(doc)), /finite|range|overflow/);
});

test("a failed real OCC measurement cannot report the other body's partial volume as exact", async () => {
  const { getKernel } = await import("../src/kernel.js");
  const kernel = await getKernel(),
    old = kernel.occ.getVolume;
  let doc = newDocument("Two solids");
  for (const [id, x] of [
    ["a", 0],
    ["b", 5],
  ] as const)
    doc = addFeature(doc, {
      id,
      name: id,
      type: "box",
      center: [x, 0, 0],
      size: [1, 1, 1],
      operation: "new",
    });
  let calls = 0;
  kernel.occ.getVolume = function (shape) {
    if (++calls === 1) throw new Error("measurement unavailable");
    return old.call(this, shape);
  };
  try {
    const result = await evalThreeD(serializeDocument(doc));
    assert.equal(result.bodies, 2);
    assert.ok(result.meshTris > 0);
    assert.equal(result.measure.exact, false);
    assert.equal(result.measure.volume, null);
    assert.equal(result.measure.boundingBox, null);
    assert.ok(Object.keys(result.errors).some((key) => key.startsWith("measure:")));
  } finally {
    kernel.occ.getVolume = old;
  }
});
