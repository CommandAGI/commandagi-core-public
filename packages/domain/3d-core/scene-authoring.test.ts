import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "./document";
import {
  sceneTargetOptions,
  captureSceneTargetOption,
  authorSceneConstraints,
} from "./scene-authoring";
import { resolveSceneTarget } from "./scene-constraints";
test("source selections capture authored edges and fingerprint only the selected identity", () => {
  const doc = addFeature(newDocument("selection"), {
    id: "m",
    name: "Mesh",
    type: "meshBody",
    positions: [0, 0, 0, 5, 0, 0, 0, 5, 0],
    indices: [0, 1, 2],
  });
  const options = sceneTargetOptions(doc, "m");
  assert.equal(options.filter((o) => o.kind === "vertex").length, 3);
  assert.equal(options.filter((o) => o.kind === "edge").length, 3);
  assert.ok(options.every((o) => !("topology" in o)));
  const ref = captureSceneTargetOption(doc, "m", "edge:0,1");
  assert.deepEqual(resolveSceneTarget(doc, ref).point, [2.5, 0, 0]);
  assert.throws(() => captureSceneTargetOption(doc, "m", "edge:0,3"), /missing|select/i);
  const spec = {
    version: 1 as const,
    variables: [{ featureId: "m", field: "positions.3", min: 1, max: 10 }],
    constraints: [
      {
        id: "d",
        kind: "distance" as const,
        a: captureSceneTargetOption(doc, "m", "vertex:0"),
        b: captureSceneTargetOption(doc, "m", "vertex:1"),
        value: 3,
        tolerance: 0.001,
      },
    ],
  };
  const authored = authorSceneConstraints(doc, spec);
  assert.deepEqual(authored.features, doc.features);
  assert.equal(doc.sceneConstraints, undefined);
  assert.throws(
    () =>
      authorSceneConstraints(doc, { ...spec, variables: [spec.variables[0]!, spec.variables[0]!] }),
    /unique/,
  );
});
