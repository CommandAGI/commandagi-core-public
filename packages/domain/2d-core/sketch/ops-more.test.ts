import { test } from "node:test";
import assert from "node:assert/strict";
import { evalNurbs } from "../geometry/curves/nurbs.js";
import { emptySketch, sketchProblems, type Sketch } from "./model.js";
import { closedRegions } from "./regions.js";
import { insertArc, insertCircle, insertLine, insertPoint } from "./edit.js";
import { breakAtCrossings, divideSegment, insertBlendCurve, insertConic, scaleEntities } from "./ops.js";

const P = (s: Sketch, x: number, y: number) => insertPoint(s, x, y);
const L = (s: Sketch, a: [number, number], b: [number, number]) => insertLine(s, P(s, ...a), P(s, ...b));
const lengthOf = (s: Sketch, id: string) => {
  const g = s.segments[id];
  if (g?.type !== "line") return NaN;
  return Math.hypot(s.points[g.b]!.x - s.points[g.a]!.x, s.points[g.b]!.y - s.points[g.a]!.y);
};

test("break: a line crossed twice becomes three pieces end to end; a circle crossed by a line becomes two arcs", () => {
  const s = emptySketch();
  const base = L(s, [0, 0], [30, 0]);
  L(s, [10, -5], [10, 5]);
  L(s, [20, -5], [20, 5]);
  const pieces = breakAtCrossings(s, base);
  assert.equal(pieces.length, 3);
  assert.deepEqual(pieces.map((id) => Math.round(lengthOf(s, id) * 1e6) / 1e6), [10, 10, 10]);
  const c = emptySketch();
  const ring = insertCircle(c, P(c, 0, 0), 10);
  L(c, [-20, 0], [20, 0]);
  const arcs = breakAtCrossings(c, ring);
  assert.equal(arcs.length, 2);
  assert.ok(arcs.every((id) => c.segments[id]?.type === "arc"));
  assert.deepEqual(sketchProblems(c), []);
});

test("divide: a line into four equal lines, an arc into three, a circle into six arcs", () => {
  const s = emptySketch();
  const line = L(s, [0, 0], [40, 0]);
  const parts = divideSegment(s, line, 4);
  assert.deepEqual(parts.map((id) => Math.round(lengthOf(s, id) * 1e6) / 1e6), [10, 10, 10, 10]);
  const arcSketch = emptySketch();
  const arc = insertArc(arcSketch, P(arcSketch, 0, 0), P(arcSketch, 10, 0), P(arcSketch, -10, 0), 10);
  const thirds = divideSegment(arcSketch, arc, 3);
  assert.equal(thirds.length, 3);
  const ends = thirds.map((id) => {
    const g = arcSketch.segments[id] as { end: string };
    const p = arcSketch.points[g.end]!;
    return Math.round((Math.atan2(p.y, p.x) * 180) / Math.PI);
  });
  assert.deepEqual(ends, [60, 120, 180]);
  const c = emptySketch();
  assert.equal(divideSegment(c, insertCircle(c, P(c, 0, 0), 5), 6).length, 6);
  assert.deepEqual(sketchProblems(c), []);
  assert.equal(closedRegions(c).length, 1, "six arcs still close one region");
});

test("scale: the geometry and the dimensions wholly within it scale; a copy leaves the original", () => {
  const s = emptySketch();
  const a = P(s, 10, 10);
  const b = P(s, 30, 10);
  const l = insertLine(s, a, b);
  const d = "d";
  s.constraints[d] = { id: d, kind: "distance", entities: [a, b], value: 20 };
  s.constraintOrder.push(d);
  const ring = insertCircle(s, P(s, 20, 20), 4);
  scaleEntities(s, [l, ring], 2, { x: 0, y: 0 });
  assert.deepEqual([s.points[a]!.x, s.points[b]!.x], [20, 60]);
  assert.equal(s.constraints[d]!.value, 40);
  assert.equal((s.segments[ring] as { radius: number }).radius, 8);
  const before = s.segmentOrder.length;
  scaleEntities(s, [l], 0.5, { x: 0, y: 0 }, true);
  assert.equal(s.segmentOrder.length, before + 1);
  assert.equal(s.points[a]!.x, 20, "the original stays");
});

test("blend: a cubic from one line's end to another's, tangent to both, sharing their end points", () => {
  const s = emptySketch();
  const p0 = P(s, 0, 0);
  const e0 = P(s, 10, 0);
  const l0 = insertLine(s, p0, e0);
  const p1 = P(s, 30, 20);
  const e1 = P(s, 30, 10);
  const l1 = insertLine(s, p1, e1);
  const blend = insertBlendCurve(s, { segment: l0, point: e0 }, { segment: l1, point: e1 })!;
  const g = s.segments[blend] as { type: string; points: string[]; nurbs: { degree: number } };
  assert.equal(g.type, "spline");
  assert.equal(g.nurbs.degree, 3);
  assert.equal(g.points[0], e0);
  assert.equal(g.points[3], e1);
  // The first handle continues the first line (+x); the last continues the second (-y).
  assert.ok(Math.abs(s.points[g.points[1]!]!.y) < 1e-9 && s.points[g.points[1]!]!.x > 10);
  assert.ok(Math.abs(s.points[g.points[2]!]!.x - 30) < 1e-9 && s.points[g.points[2]!]!.y < 10);
  assert.deepEqual(sketchProblems(s), []);
  assert.equal(insertBlendCurve(s, { segment: l0, point: p1 }, { segment: l1, point: e1 }), null, "a point not on the curve is no end");
  // Each handle is a construction line held parallel to the line it leaves.
  const held = Object.values(s.constraints).filter((c) => c.kind === "parallel");
  assert.equal(held.length, 2);
  assert.ok(held.every((c) => c.entities.includes(l0) || c.entities.includes(l1)));
});

test("conic: rho sets where the curve crosses the line from the chord's middle to the apex", () => {
  const s = emptySketch();
  for (const rho of [0.3, 0.5, 0.8]) {
    const id = insertConic(s, { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 10, y: 10 }, rho)!;
    const g = s.segments[id] as { points: string[]; nurbs: Parameters<typeof evalNurbs>[1] };
    const poles = g.points.map((p) => ({ x: s.points[p]!.x, y: s.points[p]!.y }));
    const mid = evalNurbs(poles, g.nurbs, 0.5);
    assert.ok(Math.abs(mid.x - 10) < 1e-9 && Math.abs(mid.y - 10 * rho) < 1e-9, `rho ${rho}: ${mid.x}, ${mid.y}`);
  }
  assert.equal(insertConic(s, { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 10, y: 0 }, 0.5), null, "an apex on the chord is no conic");
  assert.deepEqual(Object.values(s.constraints).map((c) => [c.kind, c.value]), [["conicRho", 0.3], ["conicRho", 0.5], ["conicRho", 0.8]], "rho held as a dimension");
  assert.deepEqual(sketchProblems(s), []);
});

test("a distance-and-angle chamfer: 45° off a square corner cuts both lines equally, 30° cuts the second shorter", async () => {
  const { chamferSecondDistance } = await import("./ops.js");
  const s = emptySketch();
  const v = P(s, 0, 0);
  insertLine(s, v, P(s, 20, 0));
  insertLine(s, v, P(s, 0, 20));
  assert.ok(Math.abs(chamferSecondDistance(s, v, 5, Math.PI / 4)! - 5) < 1e-9);
  assert.ok(Math.abs(chamferSecondDistance(s, v, 5, Math.PI / 6)! - 5 * Math.tan(Math.PI / 6)) < 1e-9);
});
