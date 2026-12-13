import { test } from "node:test";
import assert from "node:assert/strict";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { insertConstraint } from "./edit";
import { insertPolygonShape, insertSlotShape } from "./shapes";
import { solveSketch } from "./solver";

// On the real PlaneGCS: what each shape leaves free is exactly its size, place and turn, and dimensioning those makes
// it fully defined without moving it.

test("a slot leaves two centres and a radius free (5), and five dimensions define it where it is", async () => {
  const gcs = await createNodePlaneGcs();
  const s = emptySketch();
  const slot = insertSlotShape(s, [10, 5], [40, 5], 4);
  let r = solveSketch(s, gcs);
  assert.equal(r.status, "under");
  assert.equal(s.dof, 5, JSON.stringify({ redundant: r.redundant, conflicting: r.conflicting, c: s.constraintOrder.map((id) => s.constraints[id]!.kind) }));
  const [ca, cb] = slot.centres;
  s.points[ca]!.fixed = true;
  insertConstraint(s, "horizontal", [slot.centreline]);
  insertConstraint(s, "distance", [ca, cb], 30);
  insertConstraint(s, "diameter", [slot.arcs[0]], 8);
  r = solveSketch(s, gcs);
  assert.equal(r.status, "ok");
  assert.equal(s.dof, 0);
  assert.ok(Math.abs(s.points[cb]!.x - 40) < 1e-6 && Math.abs(s.points[cb]!.y - 5) < 1e-6, "nothing moved");
});

for (const mode of ["inscribed", "circumscribed", "edge"] as const) {
  test(`a ${mode} hexagon is regular, leaves a centre, a size and a turn free (4), and stays put when defined`, async () => {
    const gcs = await createNodePlaneGcs();
    const s = emptySketch();
    const poly = insertPolygonShape(s, [0, 0], [10, 0], 6, mode)!;
    const sides = poly.sides.map((id) => {
      const l = s.segments[id] as { a: string; b: string };
      const a = s.points[l.a]!;
      const b = s.points[l.b]!;
      return Math.hypot(b.x - a.x, b.y - a.y);
    });
    for (const len of sides) assert.ok(Math.abs(len - sides[0]!) < 1e-9, "equal sides as drawn");
    let r = solveSketch(s, gcs);
    assert.equal(r.status, "under");
    assert.equal(s.dof, 4);
    s.points[poly.centre]!.fixed = true;
    insertConstraint(s, "diameter", [poly.circle], (s.segments[poly.circle] as { radius: number }).radius * 2);
    const v1 = poly.vertices[1]!;
    const before = { ...s.points[v1]! };
    // The turn: the first side's direction, held by an angle to a fixed construction line along x.
    const ox = s.points[poly.centre]!;
    s.points.x1 = { id: "x1", x: ox.x + 1, y: ox.y, fixed: true };
    s.pointOrder.push("x1");
    s.segments.ax = { id: "ax", type: "line", a: poly.centre, b: "x1", construction: true };
    s.segmentOrder.push("ax");
    const l0 = s.segments[poly.sides[0]!] as { a: string; b: string };
    const a = s.points[l0.a]!;
    const b = s.points[l0.b]!;
    insertConstraint(s, "angle", ["ax", poly.sides[0]!], Math.atan2(b.y - a.y, b.x - a.x));
    r = solveSketch(s, gcs);
    assert.equal(r.status, "ok", JSON.stringify(r.conflicting));
    assert.equal(s.dof, 0);
    assert.ok(Math.hypot(s.points[v1]!.x - before.x, s.points[v1]!.y - before.y) < 1e-6, `nothing moved: ${JSON.stringify([before, s.points[v1], s.points[poly.vertices[0]!]])}`);
  });
}
