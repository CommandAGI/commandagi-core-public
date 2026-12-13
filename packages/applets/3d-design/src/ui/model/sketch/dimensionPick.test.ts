import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { acceptsPick, dimensionFor, dimensionPicksComplete, type DimensionPick } from "./dimension-pick";

function sketch() {
  const s = emptySketch();
  const pt = (id: string, x: number, y: number) => {
    s.points[id] = { id, x, y };
    s.pointOrder.push(id);
  };
  pt("o", 0, 0);
  pt("p", 30, 20);
  pt("q", 30, 0);
  pt("c", 10, 10);
  s.segments.slant = { id: "slant", type: "line", a: "o", b: "p" };
  s.segments.base = { id: "base", type: "line", a: "o", b: "q" };
  s.segments.hole = { id: "hole", type: "circle", center: "c", radius: 3 };
  s.segmentOrder.push("slant", "base", "hole");
  return s;
}
const P = (id: string): DimensionPick => ({ kind: "point", id });
const S = (id: string): DimensionPick => ({ kind: "segment", id });

test("two points: the label's place says horizontal, vertical or aligned", () => {
  const s = sketch();
  assert.deepEqual(dimensionFor(s, [P("o"), P("p")], [15, 40]), { kind: "horizontalDistance", entities: ["o", "p"] });
  assert.deepEqual(dimensionFor(s, [P("o"), P("p")], [45, 10]), { kind: "verticalDistance", entities: ["o", "p"] });
  // Square off the line from o to p (direction 30,20): along (-20, 30) from the middle.
  assert.deepEqual(dimensionFor(s, [P("o"), P("p")], [15 - 20, 10 + 30]), { kind: "distance", entities: ["o", "p"] });
  // Points on one horizontal: only a horizontal distance means anything, wherever it is placed.
  assert.equal(dimensionFor(s, [P("o"), P("q")], [40, 1])!.kind, "horizontalDistance");
});

test("one entity: a line's length (or extent), a circle's diameter; two lines an angle; a circle stands for its centre", () => {
  const s = sketch();
  assert.deepEqual(dimensionFor(s, [S("base")], [15, -5]), { kind: "horizontalDistance", entities: ["o", "q"] });
  assert.deepEqual(dimensionFor(s, [S("hole")], [20, 20]), { kind: "diameter", entities: ["hole"] });
  assert.deepEqual(dimensionFor(s, [S("slant"), S("base")], [20, 5]), { kind: "angle", entities: ["slant", "base"] });
  assert.deepEqual(dimensionFor(s, [P("o"), S("hole")], [5, 30]), { kind: "horizontalDistance", entities: ["o", "c"] });
  assert.equal(dimensionFor(s, [P("o")], [5, 5]), null, "a lone point is no dimension");
});

test("which picks complete a dimension, and which may follow which", () => {
  const s = sketch();
  assert.equal(dimensionPicksComplete(s, [S("hole")]), true);
  assert.equal(dimensionPicksComplete(s, [S("base")]), false, "a line may still meet a second line");
  assert.equal(dimensionPicksComplete(s, [P("o")]), false);
  assert.equal(acceptsPick(s, [S("base")], S("slant")), true);
  assert.equal(acceptsPick(s, [S("base")], P("p")), true, "a point off a line: its distance from it");
  assert.equal(acceptsPick(s, [S("base")], P("q")), false, "a line's own end is no distance from it");
  assert.equal(acceptsPick(s, [P("o")], S("hole")), true);
  assert.equal(acceptsPick(s, [P("o")], P("o")), false);
});

test("a point and a line: the point's distance square to the line; an arc and one of its ends: the arc's length", () => {
  const s = sketch();
  pt2(s, "as", 20, 0);
  pt2(s, "ae", 10, 10);
  s.segments.bend = { id: "bend", type: "arc", center: "c", start: "as", end: "ae", radius: 10 };
  s.segmentOrder.push("bend");
  assert.deepEqual(dimensionFor(s, [P("p"), S("base")], [30, 10]), { kind: "pointLineDistance", entities: ["p", "base"] });
  assert.deepEqual(dimensionFor(s, [S("base"), P("p")], [30, 10]), { kind: "pointLineDistance", entities: ["p", "base"] });
  assert.equal(dimensionPicksComplete(s, [S("bend")]), false, "an arc may still take one of its ends");
  assert.deepEqual(dimensionFor(s, [S("bend")], [25, 25]), { kind: "radius", entities: ["bend"] });
  assert.equal(acceptsPick(s, [S("bend")], P("ae")), true);
  assert.deepEqual(dimensionFor(s, [S("bend"), P("ae")], [25, 25]), { kind: "arcLength", entities: ["bend"] });
});

function pt2(s: ReturnType<typeof sketch>, id: string, x: number, y: number) {
  s.points[id] = { id, x, y };
  s.pointOrder.push(id);
}

test("the tool's other kinds: ordinates from a datum, a line's angle to the x axis, a chamfer's distance", () => {
  const s = sketch();
  // Ordinate: the datum, then a point; above or below the point its x, beside it its y. Stored point first.
  assert.equal(acceptsPick(s, [], P("o"), "ordinate"), true);
  assert.equal(acceptsPick(s, [P("o")], P("o"), "ordinate"), false, "a point is not its own datum");
  assert.equal(acceptsPick(s, [P("o")], S("base"), "ordinate"), false, "a line stands for no one point");
  assert.equal(dimensionPicksComplete(s, [P("o")], "ordinate"), false);
  assert.equal(dimensionPicksComplete(s, [P("o"), P("p")], "ordinate"), true);
  assert.deepEqual(dimensionFor(s, [P("o"), P("p")], [30, -5], "ordinate"), { kind: "ordinateX", entities: ["p", "o"] });
  assert.deepEqual(dimensionFor(s, [P("o"), P("p")], [45, 20], "ordinate"), { kind: "ordinateY", entities: ["p", "o"] });
  assert.deepEqual(dimensionFor(s, [P("o"), S("hole")], [10, -5], "ordinate"), { kind: "ordinateX", entities: ["c", "o"] }, "a circle stands for its centre");
  // Angle to axis: one line, complete at once.
  assert.equal(acceptsPick(s, [], P("o"), "angleToAxis"), false);
  assert.equal(dimensionPicksComplete(s, [S("slant")], "angleToAxis"), true);
  assert.deepEqual(dimensionFor(s, [S("slant")], [0, 0], "angleToAxis"), { kind: "axisAngle", entities: ["slant"] });
  // Chamfer: a line, then a line that joins it.
  assert.equal(acceptsPick(s, [S("slant")], S("base"), "chamfer"), true, "slant and base meet at o");
  assert.equal(acceptsPick(s, [S("slant")], S("hole"), "chamfer"), false);
  assert.deepEqual(dimensionFor(s, [S("slant"), S("base")], [0, 0], "chamfer"), { kind: "chamferDistance", entities: ["slant", "base"] });
});
