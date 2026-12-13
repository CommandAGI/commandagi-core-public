import { test } from "node:test";
import assert from "node:assert/strict";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { insertLine, insertPoint } from "./edit";
import { solveSketch } from "./solver";
import { circumcentre, insertCenterRectangle, insertTangentArc, insertThreePointCircle, insertThreePointRectangle } from "./variants";

// On the real PlaneGCS: each variant leaves exactly its shape's own freedom, and solving moves nothing it drew.

const snapshot = (s: ReturnType<typeof emptySketch>) => JSON.stringify(s.pointOrder.map((id) => [Math.round(s.points[id]!.x * 1e6), Math.round(s.points[id]!.y * 1e6)]));

test("a centre rectangle leaves its centre, width and height free", async () => {
  const s = emptySketch();
  insertCenterRectangle(s, [5, 5], [25, 15]);
  const before = snapshot(s);
  solveSketch(s, await createNodePlaneGcs());
  assert.equal(s.dof, 4);
  assert.equal(snapshot(s), before);
});

test("a 3-point rectangle at an angle leaves a corner, a turn and two sizes free, and stays square", async () => {
  const s = emptySketch();
  insertThreePointRectangle(s, [0, 0], [30, 10], [0, 40]);
  const before = snapshot(s);
  solveSketch(s, await createNodePlaneGcs());
  assert.equal(s.dof, 5);
  assert.equal(snapshot(s), before);
});

test("three points: the circle through them", () => {
  const s = emptySketch();
  assert.deepEqual(circumcentre([0, 0], [10, 0], [0, 10]), [5, 5]);
  assert.ok(insertThreePointCircle(s, [0, 0], [10, 0], [0, 10]));
  assert.equal(insertThreePointCircle(s, [0, 0], [1, 1], [2, 2]), null);
});

for (const [name, end] of [["left", [20, 10]], ["right", [20, -10]]] as const) {
  test(`a tangent arc turning ${name} leaves the line smoothly and keeps its place when solved`, async () => {
    const s = emptySketch();
    const a = insertPoint(s, 0, 0, undefined, true);
    const b = insertPoint(s, 10, 0, undefined, true);
    const line = insertLine(s, a, b);
    const made = insertTangentArc(s, line, b, [end[0], end[1]]);
    assert.ok(made);
    const before = snapshot(s);
    const r = solveSketch(s, await createNodePlaneGcs());
    assert.notEqual(r.status, "inconsistent");
    assert.equal(snapshot(s), before);
    // The centre lies straight above or below the line's end: the arc leaves along the line.
    const arc = s.segments[made.arc] as { center: string };
    assert.ok(Math.abs(s.points[arc.center]!.x - 10) < 1e-9);
  });
}

test("AutoConstrain once: a level line is held horizontal, two points in one place coincident, nothing twice", async () => {
  const { autoConstrainSketch } = await import("./auto");
  const s = emptySketch();
  const a = insertPoint(s, 0, 0);
  const b = insertPoint(s, 10, 0.01);
  const c = insertPoint(s, 10, 0.01);
  const d = insertPoint(s, 10.2, 8);
  insertLine(s, a, b);
  insertLine(s, c, d);
  assert.equal(autoConstrainSketch(s), 3);
  assert.deepEqual(s.constraintOrder.map((id) => s.constraints[id]!.kind).sort(), ["coincident", "horizontal", "vertical"]);
  assert.equal(autoConstrainSketch(s), 0);
});
