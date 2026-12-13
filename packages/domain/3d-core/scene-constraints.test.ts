import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument, addFeature } from "./document";
import { emptySketch } from "./sketch/types";
import { deserializeDocument, serializeDocument } from "./io";
import {
  captureSceneMeshTarget,
  resolveSceneTarget,
  solveSceneConstraints,
  type SceneConstraintSpec,
} from "./scene-constraints";
import type { MeshBodyFeature, ThreeDDocument } from "./types";

function meshDoc(): ThreeDDocument {
  const source: MeshBodyFeature = {
    id: "source",
    name: "Authored triangle",
    type: "meshBody",
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
    indices: [0, 1, 2],
  };
  return addFeature(newDocument("same-part constraints"), source);
}

test("a same-part mesh vertex distance drives its authored source coordinate and survives ZIP reload", () => {
  let doc = meshDoc();
  const a = captureSceneMeshTarget(doc, "source", [0]);
  const b = captureSceneMeshTarget(doc, "source", [1]);
  doc = {
    ...doc,
    sceneConstraints: {
      version: 1,
      variables: [{ featureId: "source", field: "positions.3", min: 1, max: 20 }],
      constraints: [{ id: "spacing", kind: "distance", a, b, value: 4, tolerance: 1e-4 }],
    },
  };
  const before = JSON.stringify(doc);
  const out = solveSceneConstraints(doc);
  assert.equal(out.status, "satisfied", JSON.stringify(out));
  assert.equal(JSON.stringify(doc), before, "solver must not mutate caller source");
  const restored = deserializeDocument(serializeDocument(out.doc));
  const p = resolveSceneTarget(restored, b).point;
  assert.ok(Math.abs(p[0] - 4) < 1e-4, `source vertex x=${p[0]}`);
  assert.deepEqual(restored.sceneConstraints, doc.sceneConstraints);
});

test("a mesh source topology change refuses the persisted reference instead of selecting another vertex", () => {
  const doc = meshDoc();
  const ref = captureSceneMeshTarget(doc, "source", [1, 2]);
  const changed = {
    ...doc,
    features: { ...doc.features, source: { ...doc.features.source, indices: [0, 2, 1] } },
  } as ThreeDDocument;
  assert.throws(() => resolveSceneTarget(changed, ref), /topology/i);
  assert.throws(() => resolveSceneTarget({ ...doc, features: {} }, ref), /missing/i);
});

test("inconsistent constraints keep all authored coordinates and return actual residuals", () => {
  let doc = meshDoc();
  const a = captureSceneMeshTarget(doc, "source", [0]),
    b = captureSceneMeshTarget(doc, "source", [1]);
  doc = {
    ...doc,
    sceneConstraints: {
      version: 1,
      variables: [{ featureId: "source", field: "positions.3", min: 1, max: 20 }],
      constraints: [4, 8].map((value) => ({
        id: `distance-${value}`,
        kind: "distance",
        a,
        b,
        value,
        tolerance: 1e-4,
      })),
    },
  };
  const out = solveSceneConstraints(doc);
  assert.equal(out.status, "unsatisfied");
  assert.equal(out.doc, doc);
  assert.equal(out.residuals.length, 2);
  assert.ok(out.residuals.some((r) => !r.satisfied));
});

test("two points on different planes in the same part solve in world coordinates", () => {
  let doc = newDocument("cross-plane");
  for (const [id, plane, x, y] of [
    ["a", "plane_xy", 0, 0],
    ["b", "plane_xz", 9, 0],
  ] as const) {
    const sketch = emptySketch();
    sketch.points.p = { id: "p", x, y };
    sketch.pointOrder = ["p"];
    doc = addFeature(doc, {
      id,
      name: id,
      type: "sketch",
      plane: { type: "datum", plane },
      sketch,
    });
  }
  const spec: SceneConstraintSpec = {
    version: 1,
    variables: [{ featureId: "b", field: "sketch.points.p.x", min: 0, max: 20 }],
    constraints: [
      {
        id: "d",
        kind: "distance",
        a: { kind: "sketchPoint", feature: "a", point: "p" },
        b: { kind: "sketchPoint", feature: "b", point: "p" },
        value: 3,
        tolerance: 1e-4,
      },
    ],
  };
  doc = { ...doc, sceneConstraints: spec };
  const out = solveSceneConstraints(doc);
  assert.equal(out.status, "satisfied");
  assert.ok(Math.abs(resolveSceneTarget(out.doc, spec.constraints[0]!.b).point[0] - 3) < 1e-4);
});

test("parameter bindings and sketch solver ownership cannot be bypassed by a scene variable", () => {
  let doc = meshDoc();
  const a = captureSceneMeshTarget(doc, "source", [0]),
    b = captureSceneMeshTarget(doc, "source", [1]);
  doc = {
    ...doc,
    sceneConstraints: {
      version: 1,
      variables: [{ featureId: "source", field: "positions.3", min: 1, max: 20 }],
      constraints: [{ id: "d", kind: "distance", a, b, value: 4, tolerance: 1e-4 }],
    },
    parameters: {
      width: { name: "width", value: 10, bindings: [{ target: "source", field: "positions.3" }] },
    },
  } as ThreeDDocument;
  const out = solveSceneConstraints(doc);
  assert.equal(out.status, "refused");
  assert.equal(out.doc, doc);
  assert.match(out.error ?? "", /owned|binding/i);
});

test("one whole-route midpoint and side target follow the authored run across unequal segments", async () => {
  const { captureSceneRouteTarget } = await import("./scene-constraints");
  assert.equal(typeof captureSceneRouteTarget, "function");
  let doc = newDocument("whole route");
  const sketch = emptySketch();
  for (const [id, x, y] of [
    ["a", 0, 0],
    ["b", 2, 0],
    ["c", 2, 8],
  ] as const) {
    sketch.points[id] = { id, x, y };
    sketch.pointOrder.push(id);
  }
  doc = addFeature(doc, {
    id: "sketch",
    name: "Run",
    type: "sketch",
    plane: { type: "datum", plane: "plane_xy" },
    sketch,
  });
  doc = addFeature(doc, {
    id: "trace",
    name: "Trace",
    type: "pcbTrace",
    path: { sketch: "sketch", points: ["a", "b", "c"] },
    layer: { name: "F.Cu", plane: "plane_xy" },
    rule: "any",
    width: 2,
    conductor: { conductivitySPerM: 5.8e7, finishedThicknessMm: 0.035, dielectricEpsR: 4.4 },
    operation: "new",
  });
  const mid = captureSceneRouteTarget(doc, "trace", "midpoint");
  const left = captureSceneRouteTarget(doc, "trace", "edgeLeft");
  assert.deepEqual(resolveSceneTarget(doc, mid).point, [2, 3, 0]);
  assert.deepEqual(resolveSceneTarget(doc, left).point, [1, 3, 0]);
  const reload = deserializeDocument(serializeDocument(doc));
  assert.deepEqual(resolveSceneTarget(reload, left).point, [1, 3, 0]);
  const changed = structuredClone(doc);
  if (changed.features.trace?.type === "pcbTrace") changed.features.trace.path.points.reverse();
  assert.throws(() => resolveSceneTarget(changed, mid), /topology/i);
});

test("fixed, pinned and already-constrained sketch coordinates refuse a second writer", () => {
  for (const owner of ["fixed", "pin", "constraint"] as const) {
    let doc = newDocument(owner);
    const sketch = emptySketch();
    sketch.points.a = { id: "a", x: 0, y: 0 };
    sketch.points.b = { id: "b", x: 10, y: 0 };
    sketch.pointOrder = ["a", "b"];
    if (owner === "fixed") sketch.points.b.fixed = true;
    if (owner === "pin")
      sketch.points.b.pin = { target: { kind: "body", feature: "missing" }, anchor: "center" };
    if (owner === "constraint") {
      sketch.constraints.c = { id: "c", kind: "distance", entities: ["a", "b"], value: 10 };
      sketch.constraintOrder = ["c"];
    }
    doc = addFeature(doc, {
      id: "s",
      name: "s",
      type: "sketch",
      plane: { type: "datum", plane: "plane_xy" },
      sketch,
    });
    doc.sceneConstraints = {
      version: 1,
      variables: [{ featureId: "s", field: "sketch.points.b.x", min: 0, max: 20 }],
      constraints: [
        {
          id: "d",
          kind: "distance",
          a: { kind: "sketchPoint", feature: "s", point: "a" },
          b: { kind: "sketchPoint", feature: "s", point: "b" },
          value: 3,
          tolerance: 1e-4,
        },
      ],
    };
    const out = solveSceneConstraints(doc);
    assert.equal(out.status, "refused", owner);
    assert.equal(out.doc, doc);
    assert.match(out.error ?? "", /owned/i);
  }
});

test("an actual geometry callback failure preserves input and never accepts a partial candidate", () => {
  let doc = meshDoc();
  doc.sceneConstraints = {
    version: 1,
    variables: [{ featureId: "source", field: "positions.3", min: 1, max: 20 }],
    constraints: [
      {
        id: "d",
        kind: "distance",
        a: captureSceneMeshTarget(doc, "source", [0]),
        b: captureSceneMeshTarget(doc, "source", [1]),
        value: 4,
        tolerance: 1e-4,
      },
    ],
  };
  const before = JSON.stringify(doc);
  let calls = 0;
  const out = solveSceneConstraints(
    doc,
    (trial) => {
      calls++;
      if (trial.features.source?.type !== "meshBody" || trial.features.source.positions[3] !== 10)
        throw new Error("real rebuild admission refused");
      return trial;
    },
    7,
  );
  assert.equal(out.status, "unsatisfied");
  assert.equal(out.doc, doc);
  assert.equal(JSON.stringify(doc), before);
  assert.ok(calls <= 7);
});
