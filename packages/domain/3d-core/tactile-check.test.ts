// The `tactile` design check: a skin lies on a planar face of its body (docs/formats.md § tactile skins).
import { test } from "node:test";
import assert from "node:assert/strict";
import { newDocument } from "./document";
import { checkBodies, runDesignChecks, planChecks, type CheckGeometry } from "./design-checks";
import type { TactileSkin } from "./tactile-skins";
import type { ThreeDDocument } from "./types";

// A 20 × 20 × 10 mm block at the origin: its top face is z = 10 (400 mm²), facing +z.
const skin = (over: Partial<TactileSkin> = {}): TactileSkin => ({ id: "pad", body: "Block", at: [0, 0, 10], normal: [0, 0, 1], along: [1, 0, 0], rows: 4, cols: 4, pitch: 4, ...over });
const doc = (s: TactileSkin): ThreeDDocument => ({
  ...newDocument("Block"),
  features: { block: { id: "block", name: "Block", type: "box", center: [0, 0, 5], size: [20, 20, 10], operation: "new" } },
  bodyMeta: { block: { name: "Block" } },
  tactile: [s],
});
const geometry = (d: ThreeDDocument): CheckGeometry => ({
  bodies: checkBodies(d, [{ id: "block", featureIds: ["block"], volume: 4000, area: 1600, bounds: { min: [-10, -10, 0], max: [10, 10, 10] } }]),
  interference: null, holes: [], shafts: [], symmetry: [], stacks: [], edges: [],
  faces: [
    { body: "block", index: 0, type: "plane", center: [0, 0, 10], normal: [0, 0, 1], area: 400, perimeter: 80 },
    { body: "block", index: 1, type: "plane", center: [0, 0, 0], normal: [0, 0, -1], area: 400, perimeter: 80 },
  ],
});
const run = (s: TactileSkin) => {
  const d = doc(s);
  return runDesignChecks(d, geometry(d)).findings.filter((f) => f.kind === "tactile");
};

test("a document with a skin gets the tactile check without declaring it", () => {
  assert.ok(planChecks(doc(skin())).checks.some((c) => c.kind === "tactile"));
});

test("a skin on the top face passes; off the plane, facing away, too big, or on no body is refused", () => {
  assert.deepEqual(run(skin()), []);
  assert.deepEqual(run(skin({ at: [0, 0, 10.04] })), [], "within 0.05 mm of the face");
  assert.deepEqual(run(skin({ at: [0, 0, 11] })).map((f) => f.rule), ["taxel-off-face"]);
  assert.deepEqual(run(skin({ normal: [1, 0, 0], along: [0, 1, 0] })).map((f) => f.rule), ["taxel-off-face"]);
  assert.deepEqual(run(skin({ rows: 8, cols: 8 })).map((f) => f.rule), ["taxel-off-face"], "64 taxels of 16 mm² do not fit 400 mm²");
  assert.deepEqual(run(skin({ body: "Nothing" })).map((f) => f.rule), ["no-body"]);
  assert.equal(run(skin({ at: [0, 0, 11] }))[0]!.severity, "error");
});
