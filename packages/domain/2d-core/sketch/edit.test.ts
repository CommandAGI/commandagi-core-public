import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch } from "./model.js";
import { closedRegions, profileEdgePolyline } from "./regions.js";
import {
  addCircleTo,
  circleGridSketch,
  deleteEntity,
  inferAxisConstraint,
  insertArc,
  insertCircle,
  insertEllipse,
  insertLine,
  insertNurbs,
  insertPoint,
  insertSlot,
  nearestPoint,
  nearestSegment,
  newSketchId,
  rectangleSketch,
} from "./edit.js";
import { closestOnSegment, sketchSnapCandidates, snapToGrid } from "./snap.js";

test("ids have the document's shape and do not repeat", () => {
  const ids = new Set(Array.from({ length: 2000 }, () => newSketchId("pt")));
  assert.equal(ids.size, 2000);
  for (const id of ids) assert.match(id, /^pt_[0-9a-z]{10}$/);
});

test("a slot is ONE closed region whose area is the stadium's: 2rL + πr²", () => {
  const s = emptySketch();
  insertSlot(s, { x: 0, y: 0 }, { x: 10, y: 0 }, 2);
  const regions = closedRegions(s);
  assert.equal(regions.length, 1);
  const poly = regions[0]!.outer.flatMap((e) => profileEdgePolyline(e));
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    area += p.x * q.y - q.x * p.y;
  }
  const want = 2 * 2 * 10 + Math.PI * 4;
  assert.ok(Math.abs(Math.abs(area / 2) - want) / want < 0.01, `area ${Math.abs(area / 2)} vs ${want}`);
});

test("deleting a point deletes its segments and every constraint that named either", () => {
  const s = emptySketch();
  const a = insertPoint(s, 0, 0);
  const b = insertPoint(s, 1, 0);
  const l = insertLine(s, a, b);
  s.constraints.h = { id: "h", kind: "horizontal", entities: [l] };
  s.constraintOrder.push("h");
  deleteEntity(s, a);
  assert.deepEqual(s.segmentOrder, []);
  assert.deepEqual(s.constraintOrder, []);
  assert.deepEqual(Object.keys(s.constraints), []);
  assert.deepEqual(s.pointOrder, [b]);
});

test("hit-testing: nearest point and segment within tolerance, an ellipse by its true closest point", () => {
  const s = emptySketch();
  const a = insertPoint(s, 0, 0);
  insertLine(s, a, insertPoint(s, 10, 0));
  const c = insertCircle(s, insertPoint(s, 0, 20), 5);
  assert.equal(nearestPoint(s, 0.3, 0.2, 1), a);
  assert.equal(nearestPoint(s, 5, 5, 1), null);
  assert.equal(nearestSegment(s, 0, 25.4, 1), c, "radially 0.4 off the circle");
  const e = emptySketch();
  const el = insertEllipse(e, insertPoint(e, 0, 0), 10, 1, 0); // flat: a = 10, b = 1
  // (6, 1.5) is 0.7 from the curve at (6, 0.8); the radial crossing is farther.
  assert.equal(nearestSegment(e, 6, 1.5, 0.75), el);
  assert.equal(nearestSegment(e, 6, 1.5, 0.6), null);
});

test("an arc drawn with insertArc is pickable, and a NURBS with a bad knot vector is refused", () => {
  const s = emptySketch();
  const arc = insertArc(s, insertPoint(s, 0, 0), insertPoint(s, 3, 0), insertPoint(s, 0, 3), 3);
  assert.equal(nearestSegment(s, 2.2, 2.2, 0.2), arc);
  const t = emptySketch();
  const ids = [insertPoint(t, 0, 0), insertPoint(t, 1, 1), insertPoint(t, 2, 0)];
  assert.throws(() => insertNurbs(t, ids, { degree: 5 }), /invalid NURBS/);
});

test("a near-horizontal line suggests horizontal, a near-vertical one vertical, a diagonal nothing", () => {
  const s = emptySketch();
  const h = insertLine(s, insertPoint(s, 0, 0), insertPoint(s, 10, 0.3));
  const v = insertLine(s, insertPoint(s, 0, 0), insertPoint(s, -0.2, 10));
  const d = insertLine(s, insertPoint(s, 0, 0), insertPoint(s, 5, 5));
  assert.equal(inferAxisConstraint(s, h), "horizontal");
  assert.equal(inferAxisConstraint(s, v), "vertical");
  assert.equal(inferAxisConstraint(s, d), null);
  s.constraints.x = { id: "x", kind: "horizontal", entities: [h] };
  s.constraintOrder.push("x");
  assert.equal(inferAxisConstraint(s, h), null, "never suggested twice");
});

test("ready-made sketches: a centred rectangle is one region, a grid of circles one per centre", () => {
  const r = rectangleSketch(4, 2);
  assert.deepEqual(
    r.pointOrder.map((id) => [r.points[id]!.x, r.points[id]!.y, r.points[id]!.fixed]),
    [
      [-2, -1, true],
      [2, -1, true],
      [2, 1, true],
      [-2, 1, true],
    ],
  );
  assert.equal(closedRegions(r).length, 1);
  const g = circleGridSketch(
    [
      [0, 0],
      [10, 0],
    ],
    1,
  );
  addCircleTo(g, 20, 0, 1);
  assert.equal(closedRegions(g).length, 3);
});

test("snapping: clamped foot on a segment, grid nodes, and the dragged point is not its own target", () => {
  assert.deepEqual(closestOnSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 }), { x: 5, y: 0 });
  assert.deepEqual(closestOnSegment({ x: -4, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 }), { x: 0, y: 0 });
  assert.deepEqual(snapToGrid({ x: 2.4, y: -2.6 }, 1), { x: 2, y: -3 });
  assert.throws(() => snapToGrid({ x: 0, y: 0 }, 0), /positive grid size/);
  const s = emptySketch();
  const a = insertPoint(s, 0, 0);
  const b = insertPoint(s, 4, 0);
  const c = insertPoint(s, 4, 4);
  insertLine(s, a, b);
  insertLine(s, b, c);
  const all = sketchSnapCandidates(s, { points: true, midpoints: true });
  assert.deepEqual(
    all.map((k) => [k.kind, k.at.x, k.at.y]),
    [
      ["endpoint", 0, 0],
      ["endpoint", 4, 0],
      ["endpoint", 4, 4],
      ["midpoint", 2, 0],
      ["midpoint", 4, 2],
    ],
  );
  const dragging = sketchSnapCandidates(s, { points: true, midpoints: true, exclude: c });
  assert.deepEqual(
    dragging.map((k) => [k.kind, k.at.x, k.at.y]),
    [
      ["endpoint", 0, 0],
      ["endpoint", 4, 0],
      ["midpoint", 2, 0],
    ],
    "neither c nor the midpoint that follows it",
  );
});
