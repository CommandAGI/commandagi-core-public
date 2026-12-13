import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { captureSceneMeshTarget } from "@commandagi/3d-core/scene-constraints";
import { serializeDocument, deserializeDocument } from "@commandagi/3d-core/io";
import { optimizeThreeD } from "../src/optimize.js";
import { evalThreeD } from "../src/eval.js";
function fixture(distance = 4) {
  const doc = addFeature(newDocument("same-part scene solve"), {
    id: "mesh",
    name: "Source",
    type: "meshBody",
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
    indices: [0, 1, 2],
  });
  doc.sceneConstraints = {
    version: 1,
    variables: [{ featureId: "mesh", field: "positions.3", min: 0, max: 20 }],
    constraints: [
      {
        id: "spacing",
        kind: "distance",
        a: captureSceneMeshTarget(doc, "mesh", [0]),
        b: captureSceneMeshTarget(doc, "mesh", [1]),
        value: distance,
        tolerance: 1e-4,
      },
    ],
  };
  return serializeDocument(doc);
}
test("the actual headless optimizer and GLB consumer execute the same-part authored scene constraint", async () => {
  const result = await optimizeThreeD(fixture(), "scene");
  assert.equal(result.sceneStatus, "satisfied");
  const mesh = deserializeDocument(result.docText).features.mesh;
  assert.equal(mesh.type, "meshBody");
  assert.ok(Math.abs(mesh.positions[3] - 4) < 1e-4);
  const rendered = await evalThreeD(result.docText);
  const gltf = JSON.parse(rendered.glb.subarray(20, 20 + rendered.glb.readUInt32LE(12)).toString());
  const positions = gltf.accessors[gltf.meshes[0].primitives[0].attributes.POSITION];
  assert.ok(Math.abs(positions.max[0] - 4) < 1e-4);
  assert.equal(rendered.meshTris, 1);
});
test("a mathematically satisfied but degenerate source is refused by the actual rebuild before replacing bytes", async () => {
  const source = fixture(0);
  const result = await optimizeThreeD(source, "scene");
  assert.equal(result.sceneStatus, "refused");
  assert.equal(result.converged, false);
  assert.equal(result.docText, source);
});

// An existing optimizer request cannot silently become a different operation merely because the
// document also declares scene constraints on disjoint variables.
test("the actual evaluator selects an explicit solve mode for a document with two disjoint specs", async () => {
  const doc = deserializeDocument(fixture());
  doc.optimization = {
    params: [{ featureId: "mesh", field: "positions.7", label: "height", min: 1, max: 20 }],
    objectives: [
      {
        id: "height",
        kind: "expr",
        expr: "height",
        comparator: "eq",
        target: 3,
        weight: 1,
        tolerance: 0.01,
      },
    ],
  };
  const original = serializeDocument(doc);
  const optimized = await optimizeThreeD(original);
  const optimizedMesh = deserializeDocument(optimized.docText).features.mesh;
  assert.equal(optimizedMesh.type, "meshBody");
  assert.ok(Math.abs(optimizedMesh.positions[7] - 3) < 0.01);
  assert.equal(optimizedMesh.positions[3], 10);
  const scene = await optimizeThreeD(original, "scene");
  assert.equal(scene.sceneStatus, "satisfied");
  const sceneMesh = deserializeDocument(scene.docText).features.mesh;
  assert.equal(sceneMesh.type, "meshBody");
  assert.equal(sceneMesh.positions[7], 10);
  assert.ok(Math.abs(sceneMesh.positions[3] - 4) < 1e-4);
});

test("scene admission releases unrelated native solids while preserving existing kernel bodies", async () => {
  const { getKernel } = await import("../src/kernel.js");
  const kernel = await getKernel();
  const persistent = kernel.occ.makeBox([0, 0, 0], [2, 3, 4]);
  const baseline = kernel.occ.shapeCount();
  const doc = addFeature(deserializeDocument(fixture()), {
    id: "solid",
    name: "Unrelated solid",
    type: "box",
    center: [30, 0, 0],
    size: [10, 20, 30],
    operation: "new",
  });
  try {
    for (let i = 0; i < 3; i++) {
      const result = await optimizeThreeD(serializeDocument(doc), "scene");
      assert.equal(result.sceneStatus, "satisfied");
      assert.equal(kernel.occ.shapeCount(), baseline, "scene admission must release its native rebuild");
      assert.ok(Math.abs(kernel.occ.getVolume(persistent) - 24) < 1e-8);
    }
  } finally {
    kernel.occ.freeShape(persistent);
  }
});
