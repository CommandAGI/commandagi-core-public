import { test } from "node:test";
import assert from "node:assert/strict";
import { treatCorners } from "../geometry/corner.js";
import { circleAsNurbs } from "../geometry/curves/nurbs.js";
import { ellipseFrame, ellipsePoint } from "../geometry/curves/ellipse.js";
import { emptySketch, type Sketch, type SketchSegment } from "./model.js";
import { closedRegions } from "./regions.js";
import { insertArc, insertCircle, insertLine, insertNurbs, insertPoint } from "./edit.js";
import {
  chamferCorner,
  circularPatternEntities,
  extendSegment,
  filletCorner,
  mirrorAboutLine,
  mirrorEntities,
  moveEntities,
  offsetEntities,
  patternEntities,
  splitSegmentAt,
  toggleConstruction,
  trimSegment,
} from "./ops.js";

/**
 * The sketch operations against geometry whose answer is known without this code: where two lines
 * cross, where a line meets a circle or an ellipse, what a mirrored point is. Three tests pin the
 * defects typing the port exposed (a mirrored NURBS lost its weights; a linear pattern, or an extend,
 * in any sketch that contained an ellipse threw) — each fails on the untyped original.
 */

const near = (a: number, b: number, what: string, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${what}: ${a} vs ${b}`);
const pt = (s: Sketch, id: string) => s.points[id]!;
const segs = (s: Sketch) => s.segmentOrder.map((id) => s.segments[id]!);
const P = (s: Sketch, x: number, y: number) => insertPoint(s, x, y);
function lineEnds(s: Sketch, seg: SketchSegment): [number, number, number, number] {
  assert.equal(seg.type, "line");
  const l = seg as Extract<SketchSegment, { type: "line" }>;
  return [pt(s, l.a).x, pt(s, l.a).y, pt(s, l.b).x, pt(s, l.b).y];
}

test("trim removes the piece of a line between the two crossings that bracket the click", () => {
  const s = emptySketch();
  const target = insertLine(s, P(s, 0, 0), P(s, 10, 0));
  insertLine(s, P(s, 3, -1), P(s, 3, 1));
  insertLine(s, P(s, 7, -1), P(s, 7, 1));
  trimSegment(s, target, { x: 5, y: 0 });
  const kept = segs(s).filter((g) => g.type === "line" && pt(s, (g as { a: string }).a).y === 0 && pt(s, (g as { b: string }).b).y === 0);
  assert.equal(kept.length, 2);
  assert.deepEqual(lineEnds(s, kept[0]!), [0, 0, 3, 0]);
  assert.deepEqual(lineEnds(s, kept[1]!), [7, 0, 10, 0]);
});

test("trimming a circle crossed twice keeps the complementary arc, ending on the crossings", () => {
  const s = emptySketch();
  const c = insertCircle(s, P(s, 0, 0), 5);
  insertLine(s, P(s, -10, 3), P(s, 10, 3)); // crosses at (±4, 3)
  trimSegment(s, c, { x: 0, y: 5 }); // click on the top cap
  const arc = segs(s).find((g) => g.type === "arc") as Extract<SketchSegment, { type: "arc" }>;
  assert.ok(arc, "the circle became an arc");
  // The kept arc runs CCW from the right crossing's complement: from (-4,3) around the bottom to (4,3).
  near(pt(s, arc.start).x, -4, "start x");
  near(pt(s, arc.start).y, 3, "start y");
  near(pt(s, arc.end).x, 4, "end x");
  near(pt(s, arc.end).y, 3, "end y");
});

test("extend reaches a circle, and — new with the typed port — an ellipse", () => {
  const s = emptySketch();
  const l = insertLine(s, P(s, 0, 0), P(s, 1, 0));
  insertCircle(s, P(s, 10, 0), 2); // near side at x = 8
  extendSegment(s, l, { x: 1, y: 0 });
  near(pt(s, (s.segments[l] as { b: string }).b).x, 8, "extended to the circle");

  const e = emptySketch();
  const le = insertLine(e, P(e, 0, 0), P(e, 1, 0));
  const c = P(e, 10, 0);
  const f = P(e, 14, 0); // a = 5, b = 3 → near vertex at x = 5
  e.segments.el = { id: "el", type: "ellipse", center: c, focus: f, minorRadius: 3 };
  e.segmentOrder.push("el");
  extendSegment(e, le, { x: 1, y: 0 });
  near(pt(e, (e.segments[le] as { b: string }).b).x, 5, "extended to the ellipse's near vertex");
});

test("split puts a new point at the projection of the click and shares it between the halves", () => {
  const s = emptySketch();
  const l = insertLine(s, P(s, 0, 0), P(s, 10, 0));
  splitSegmentAt(s, l, { x: 4, y: 2 });
  const [a, b] = segs(s);
  assert.deepEqual(lineEnds(s, a!), [0, 0, 4, 0]);
  assert.deepEqual(lineEnds(s, b!), [4, 0, 10, 0]);
  assert.equal((a as { b: string }).b, (b as { a: string }).a, "one shared point");
});

test("offset moves a line along its left normal and grows a circle", () => {
  const s = emptySketch();
  const l = insertLine(s, P(s, 0, 0), P(s, 10, 0));
  const c = insertCircle(s, P(s, 0, 0), 2);
  offsetEntities(s, [l, c], 3);
  const [, , off, circ] = segs(s);
  assert.deepEqual(lineEnds(s, off!), [0, 3, 10, 3]);
  assert.equal((circ as { radius: number }).radius, 5);
});

test("mirroring keeps a NURBS exact and mirrors an ellipse (the untyped copier dropped both)", () => {
  const s = emptySketch();
  const { poles, nurbs } = circleAsNurbs({ x: 5, y: 5 }, 1);
  const sp = insertNurbs(s, poles.map((p) => P(s, p.x, p.y)), nurbs);
  s.segments.el = { id: "el", type: "ellipse", center: P(s, 5, 0), focus: P(s, 7, 0), minorRadius: 1 };
  s.segmentOrder.push("el");
  mirrorEntities(s, [sp, "el"], "y");
  const copies = segs(s).slice(2);
  assert.equal(copies.length, 2);
  const spline = copies[0] as Extract<SketchSegment, { type: "spline" }>;
  assert.deepEqual(spline.nurbs, nurbs, "degree, knots and weights ride along");
  assert.equal(pt(s, spline.points[0]!).x, -poles[0]!.x);
  const el = copies[1] as Extract<SketchSegment, { type: "ellipse" }>;
  assert.equal(el.type, "ellipse");
  assert.deepEqual([pt(s, el.center).x, pt(s, el.focus).x], [-5, -7]);
});

test("mirror about a line reflects in place, and reflects an arc into an arc with the CCW convention", () => {
  const s = emptySketch();
  const axis = insertLine(s, P(s, 0, -10), P(s, 0, 10));
  const q = P(s, 3, 4);
  mirrorAboutLine(s, [q], axis, false);
  assert.deepEqual([pt(s, q).x, pt(s, q).y], [-3, 4]);
  const arc = insertArc(s, P(s, 5, 0), P(s, 6, 0), P(s, 5, 1), 1); // quarter, CCW from +x to +y
  mirrorAboutLine(s, [arc], axis, true);
  const m = segs(s).at(-1) as Extract<SketchSegment, { type: "arc" }>;
  // Reflected, the sweep runs from +y round to −x: start (−5, 1), end (−6, 0).
  assert.deepEqual([pt(s, m.start).x, pt(s, m.start).y, pt(s, m.end).x, pt(s, m.end).y], [-5, 1, -6, 0]);
});

test("patterning an ellipse copies it (the untyped weld threw on a segment with no points)", () => {
  const s = emptySketch();
  s.segments.el = { id: "el", type: "ellipse", center: P(s, 0, 0), focus: P(s, 2, 0), minorRadius: 1 };
  s.segmentOrder.push("el");
  patternEntities(s, ["el"], 10, 0, 3, 1);
  const centres = segs(s).map((g) => pt(s, (g as { center: string }).center).x);
  assert.deepEqual(centres, [0, 10, 20]);
});

test("a patterned closed square stays closed: each copy's corners are welded", () => {
  const s = emptySketch();
  const ids = [P(s, 0, 0), P(s, 1, 0), P(s, 1, 1), P(s, 0, 1)];
  const lines = ids.map((a, i) => insertLine(s, a, ids[(i + 1) % 4]!));
  patternEntities(s, lines, 5, 0, 2, 1);
  assert.equal(closedRegions(s).length, 2);
  assert.equal(s.pointOrder.length, 8, "four welded corners per square");
});

test("move translates in place or copies; a circular pattern of 4 lands a copy every quarter turn", () => {
  const s = emptySketch();
  const q = P(s, 1, 0);
  moveEntities(s, [q], 2, 3, false);
  assert.deepEqual([pt(s, q).x, pt(s, q).y], [3, 3]);
  const t = emptySketch();
  const r = P(t, 1, 0);
  circularPatternEntities(t, [r], { x: 0, y: 0 }, 4);
  // `+ 0` folds the -0 a rounded -1e-16 produces into 0; deepEqual tells them apart.
  const r9 = (v: number) => Math.round(v * 1e9) / 1e9 + 0;
  const got = t.pointOrder.slice(1).map((id) => [r9(pt(t, id).x), r9(pt(t, id).y)]);
  assert.deepEqual(got, [
    [0, 1],
    [-1, 0],
    [0, -1],
  ]);
});

test("a sketch fillet IS cornerTreatment's fillet: same tangent points, same centre", () => {
  const s = emptySketch();
  const a = P(s, 0, 0);
  const v = P(s, 10, 0);
  const b = P(s, 10, 8);
  insertLine(s, a, v);
  insertLine(s, v, b);
  const arcId = filletCorner(s, v, 2)!;
  assert.ok(arcId);
  const arc = s.segments[arcId] as Extract<SketchSegment, { type: "arc" }>;
  const chain = treatCorners(
    {
      closed: false,
      segments: [
        { kind: "line", from: { x: 0, y: 0 }, to: { x: 10, y: 0 } },
        { kind: "line", from: { x: 10, y: 0 }, to: { x: 10, y: 8 } },
      ],
    },
    { mode: "fillet", size: 2 },
  );
  assert.equal(chain.kind, "chain");
  if (chain.kind !== "chain") return;
  const ref = chain.chain.segments[1]!;
  assert.equal(ref.kind, "arc");
  if (ref.kind !== "arc") return;
  // A left turn: the arc runs CCW from the tangent point on the first line to the one on the second.
  assert.deepEqual([pt(s, arc.start).x, pt(s, arc.start).y], [ref.from.x, ref.from.y]);
  assert.deepEqual([pt(s, arc.end).x, pt(s, arc.end).y], [ref.to.x, ref.to.y]);
  assert.deepEqual([pt(s, arc.center).x, pt(s, arc.center).y], [ref.center.x, ref.center.y]);
  near(ref.center.x, 8, "centre x");
  near(ref.center.y, 2, "centre y");
});

test("a fillet that does not fit, and a straight 'corner', are refused rather than clamped", () => {
  const s = emptySketch();
  const v = P(s, 1, 0);
  insertLine(s, P(s, 0, 0), v);
  insertLine(s, v, P(s, 1, 5));
  assert.equal(filletCorner(s, v, 2), null, "a radius-2 fillet needs 2 of a 1-long line");
  const t = emptySketch();
  const w = P(t, 5, 0);
  insertLine(t, P(t, 0, 0), w);
  insertLine(t, w, P(t, 10, 0));
  assert.equal(filletCorner(t, w, 1), null, "collinear");
});

test("an asymmetric chamfer cuts each line back by its own distance", () => {
  const s = emptySketch();
  const v = P(s, 10, 0);
  insertLine(s, P(s, 0, 0), v);
  insertLine(s, v, P(s, 10, 8));
  const id = chamferCorner(s, v, 2, 3)!;
  assert.deepEqual(lineEnds(s, s.segments[id]!), [8, 0, 10, 3]);
});

test("the construction toggle flips a mixed selection to the majority's opposite", () => {
  const s = emptySketch();
  const l1 = insertLine(s, P(s, 0, 0), P(s, 1, 0));
  const l2 = insertLine(s, P(s, 0, 1), P(s, 1, 1));
  const l3 = insertLine(s, P(s, 0, 2), P(s, 1, 2));
  s.segments[l1]!.construction = true;
  toggleConstruction(s, [l1, l2, l3]);
  assert.deepEqual([l1, l2, l3].map((id) => !!s.segments[id]!.construction), [true, true, true]);
});

test("trim of an ellipse cuts at the EXACT crossing, on the curve", () => {
  const s = emptySketch();
  const c = P(s, 0, 0);
  const f = P(s, 4, 0); // a = 5, b = 3
  s.segments.el = { id: "el", type: "ellipse", center: c, focus: f, minorRadius: 3 };
  s.segmentOrder.push("el");
  insertLine(s, P(s, 2, -10), P(s, 2, 10));
  trimSegment(s, "el", { x: 5, y: 0 }); // remove the right cap
  const arc = segs(s).find((g) => g.type === "ellipseArc") as Extract<SketchSegment, { type: "ellipseArc" }>;
  assert.ok(arc);
  const frame = ellipseFrame({ x: 0, y: 0 }, { x: 4, y: 0 }, 3);
  void ellipsePoint;
  for (const id of [arc.start, arc.end]) {
    const p = pt(s, id);
    near(p.x, 2, "on the cutting line");
    near((p.x / frame.a) ** 2 + (p.y / frame.b) ** 2, 1, "on the ellipse", 1e-9);
  }
});

test("a fillet holds its radius and its tangency; a corner that was held keeps its constraints on a virtual sharp", () => {
  const s = emptySketch();
  const a = P(s, 0, 0);
  const v = P(s, 10, 0);
  const b = P(s, 10, 8);
  const l1 = insertLine(s, a, v);
  const l2 = insertLine(s, v, b);
  s.constraints.h = { id: "h", kind: "horizontal", entities: [l1] };
  s.constraints.at = { id: "at", kind: "distance", entities: [a, v], value: 10 };
  s.constraintOrder.push("h", "at");
  const arcId = filletCorner(s, v, 2)!;
  const kinds = s.constraintOrder.map((id) => s.constraints[id]!);
  assert.deepEqual(kinds.filter((k) => k.kind === "perpendicular").map((k) => k.entities[0]), [l1, l2], "each line square to a radius to its end");
  assert.deepEqual(kinds.find((k) => k.kind === "radius")!.entities.concat(String(kinds.find((k) => k.kind === "radius")!.value)), [arcId, "2"]);
  // The horizontal and the distance moved to the construction side and the sharp corner, which stays at (10, 0).
  const sharp = s.pointOrder.find((id) => s.points[id]!.construction)!;
  assert.deepEqual([s.points[sharp]!.x, s.points[sharp]!.y], [10, 0]);
  assert.deepEqual(s.constraints.at!.entities, [a, sharp]);
  const side = s.constraints.h!.entities[0]!;
  assert.ok(side !== l1 && (s.segments[side] as { construction?: boolean }).construction, "the horizontal is on the old side, as construction");
  assert.equal(kinds.filter((k) => k.kind === "pointOnLine").length, 2, "each cut line lies along its old side");
});
