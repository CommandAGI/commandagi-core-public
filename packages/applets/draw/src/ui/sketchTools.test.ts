// The sketch gestures. Expected entities come from what each gesture MEANS (a rectangle is four lines
// sharing four corners, each constrained to its axis; an arc's end lies on the circle its start sets),
// never from a first run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch, insertLine, insertPoint, sketchProblems, type Sketch } from "@commandagi/2d-core/sketch";
import { entityAt, movePoint, pickAt, sketchClick, sketchFinish, sketchPreview, type SketchGesture } from "./sketchTools.js";

const at = (x: number, y: number) => ({ id: null, at: { x, y } });
const lines = (s: Sketch) => s.segmentOrder.filter((id) => s.segments[id]?.type === "line");

test("a line chain shares its endpoints, infers axes, and closes on its first point", () => {
  let s = emptySketch();
  let g: SketchGesture | null = null;
  const click = (x: number, y: number) => {
    const step = sketchClick(s, g, "line", pickAt(s, { x, y }, 0.5));
    if (step.sketch) s = step.sketch;
    g = step.gesture;
    return step;
  };
  assert.equal(click(0, 0).sketch, null, "the first click only starts the chain");
  click(10, 0.1); // nearly horizontal
  click(10.1, 8); // nearly vertical
  click(3, 6); // neither
  const closing = click(0.1, 0.1); // onto the first point
  assert.equal(closing.gesture, null, "clicking the first point closes and ends the chain");
  assert.equal(lines(s).length, 4);
  assert.equal(s.pointOrder.length, 4, "four corners, each shared by two lines");
  const kinds = s.constraintOrder.map((id) => s.constraints[id]!.kind);
  assert.deepEqual(kinds, ["horizontal", "vertical"], "only the two lines near an axis were constrained");
  assert.deepEqual(sketchProblems(s), []);
});

test("a rectangle is four lines on four shared corners, each held to its axis", () => {
  const s0 = emptySketch();
  const first = sketchClick(s0, null, "rect", at(0, 0));
  const step = sketchClick(s0, first.gesture, "rect", at(40, 25));
  const s = step.sketch!;
  assert.equal(lines(s).length, 4);
  assert.equal(s.pointOrder.length, 4);
  assert.deepEqual(
    s.constraintOrder.map((id) => s.constraints[id]!.kind),
    ["horizontal", "vertical", "horizontal", "vertical"],
  );
  const xs = s.pointOrder.map((id) => [s.points[id]!.x, s.points[id]!.y]);
  assert.deepEqual(xs, [[0, 0], [40, 0], [40, 25], [0, 25]]);
  assert.equal(sketchClick(s0, first.gesture, "rect", at(0, 25)).sketch, null, "a zero-width rectangle is refused");
});

test("picking an existing point reuses it: the new line starts at the old corner", () => {
  const s = emptySketch();
  const a = insertPoint(s, 0, 0);
  const b = insertPoint(s, 10, 0);
  insertLine(s, a, b);
  const start = sketchClick(s, null, "line", pickAt(s, { x: 10.2, y: 0.1 }, 0.5));
  const step = sketchClick(s, start.gesture, "line", pickAt(s, { x: 10, y: 10 }, 0.5));
  const made = step.sketch!;
  const newLine = made.segments[step.created.find((id) => made.segments[id])!]!;
  assert.equal(newLine.type === "line" && newLine.a, b, "the snapped corner, not a copy of it");
  assert.equal(made.pointOrder.length, 3);
});

test("a circle takes its radius from the second click; its centre is a construction point", () => {
  const s0 = emptySketch();
  const g = sketchClick(s0, null, "circle", at(5, 5)).gesture;
  const s = sketchClick(s0, g, "circle", at(8, 9)).sketch!;
  const c = s.segments[s.segmentOrder[0]!]!;
  assert.ok(c.type === "circle" && c.radius === 5, "3-4-5");
  assert.equal(s.points[(c as { center: string }).center]!.construction, true);
});

test("an arc's end is projected onto the circle its start set", () => {
  const s0 = emptySketch();
  let g = sketchClick(s0, null, "arc", at(0, 0)).gesture;
  g = sketchClick(s0, g, "arc", at(10, 0)).gesture;
  const s = sketchClick(s0, g, "arc", at(0, 3)).sketch!;
  const arc = s.segments[s.segmentOrder[0]!]!;
  assert.equal(arc.type, "arc");
  const end = s.points[(arc as { end: string }).end]!;
  assert.ok(Math.abs(end.x) < 1e-9 && Math.abs(end.y - 10) < 1e-9, `end at (${end.x}, ${end.y})`);
});

test("a spline collects points and commits on finish; a line chain just stops", () => {
  let s = emptySketch();
  let g: SketchGesture | null = null;
  for (const [x, y] of [[0, 0], [5, 5], [10, 0]] as const) g = sketchClick(s, g, "spline", at(x, y)).gesture;
  const done = sketchFinish(s, g);
  s = done.sketch!;
  const sp = s.segments[s.segmentOrder[0]!]!;
  assert.ok(sp.type === "spline" && sp.points.length === 3);
  assert.equal(sketchFinish(s, { tool: "line", picks: [at(0, 0)] }).sketch, null);
});

test("previews are graphics' samples of the curve the click would make", () => {
  const circle = sketchPreview({ tool: "circle", picks: [at(0, 0)] }, { x: 3, y: 4 })[0]!;
  assert.equal(circle.length, 49, "48 chords, closed — the one sampling");
  for (const p of circle) assert.ok(Math.abs(Math.hypot(p.x, p.y) - 5) < 1e-9);
  const rect = sketchPreview({ tool: "rect", picks: [at(0, 0)] }, { x: 2, y: 3 })[0]!;
  assert.equal(rect.length, 5);
  assert.deepEqual(sketchPreview(null, { x: 0, y: 0 }), []);
});

test("selection prefers a point over the segment it sits on, and a drag seed moves only that point", () => {
  const s = emptySketch();
  const a = insertPoint(s, 0, 0);
  const b = insertPoint(s, 10, 0);
  const l = insertLine(s, a, b);
  assert.equal(entityAt(s, { x: 0.1, y: 0 }, 0.5), a);
  assert.equal(entityAt(s, { x: 5, y: 0.2 }, 0.5), l);
  const moved = movePoint(s, b, { x: 20, y: 1 });
  assert.equal(moved.points[b]!.x, 20);
  assert.equal(s.points[b]!.x, 10, "the input is not mutated");
});
