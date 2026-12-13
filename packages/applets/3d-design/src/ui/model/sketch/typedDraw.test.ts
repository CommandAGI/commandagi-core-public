import { test } from "node:test";
import assert from "node:assert/strict";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { insertConstraint, insertLine, insertPoint } from "./edit";
import { insertSlotShape } from "./shapes";
import { solveSketch } from "./solver";
import { typedAxis, typedDimensions, typedEnd } from "./typed-draw";

test("the typed sizes place the second point, on the side the cursor is", () => {
  assert.deepEqual(typedEnd("rectangle", [10, 10], [0, 30], { width: 60, height: 40 }), [-50, 50]);
  assert.deepEqual(typedEnd("rectangle", [0, 0], [5, -3], { width: 60 }), [60, -3], "an untyped height follows the cursor");
  const c = typedEnd("circle", [0, 0], [0, 7], { diameter: 12 });
  assert.ok(Math.abs(c[0]) < 1e-12 && Math.abs(c[1] - 6) < 1e-12);
  const l = typedEnd("line", [1, 1], [50, 50], { length: 10, angle: Math.PI / 2 });
  assert.ok(Math.abs(l[0] - 1) < 1e-12 && Math.abs(l[1] - 11) < 1e-12);
});

test("a typed rectangle is held by a positive width and height that keep it where it was drawn", async () => {
  const s = emptySketch();
  // As rectClick draws a rectangle from (10,10) to the typed corner (-50,50): bottom side first, then the right one.
  const ids = [insertPoint(s, 10, 10), insertPoint(s, -50, 10), insertPoint(s, -50, 50), insertPoint(s, 10, 50)];
  const added = ids.map((p, i) => insertLine(s, p, ids[(i + 1) % 4]!));
  insertConstraint(s, "horizontal", [added[0]!]);
  insertConstraint(s, "vertical", [added[1]!]);
  insertConstraint(s, "horizontal", [added[2]!]);
  insertConstraint(s, "vertical", [added[3]!]);
  const dims = typedDimensions("rectangle", s, added, { width: 60, height: 40 });
  assert.deepEqual(dims.map((d) => [d.kind, d.value]), [["horizontalDistance", 60], ["verticalDistance", 40]]);
  for (const d of dims) insertConstraint(s, d.kind, d.entities, d.value);
  s.points[ids[0]!]!.fixed = true;
  const r = solveSketch(s, await createNodePlaneGcs());
  assert.equal(r.status, "ok");
  assert.equal(s.dof, 0);
  assert.deepEqual([s.points[ids[2]!]!.x, s.points[ids[2]!]!.y].map((v) => Math.round(v * 1e6) / 1e6), [-50, 50]);
});

test("a typed slot is held by its centre distance and its width", () => {
  const s = emptySketch();
  const before = new Set(s.segmentOrder);
  insertSlotShape(s, [0, 0], [30, 0], 4);
  const added = s.segmentOrder.filter((id) => !before.has(id));
  const dims = typedDimensions("slot", s, added, { length: 30, width: 8 });
  assert.deepEqual(dims.map((d) => [d.kind, d.value]), [["distance", 30], ["diameter", 8]]);
});

test("a typed angle of 0° or 180° is horizontal, 90° vertical, any other a value only", () => {
  assert.equal(typedAxis(0), "horizontal");
  assert.equal(typedAxis(Math.PI), "horizontal");
  assert.equal(typedAxis(-Math.PI / 2), "vertical");
  assert.equal(typedAxis(0.3), null);
});
