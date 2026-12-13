import assert from "node:assert/strict";
import test from "node:test";

import type { Frame, Vec3 } from "../../kernel/geom";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import type { Sketch, SketchProjection } from "@commandagi/3d-core/sketch/types";
import { resolveSketchProjections } from "./projections";
import { SketchPinError } from "./external";
import { insertConstraint } from "./edit";

/**
 * One body with two edges: a straight line along X, and a circle of radius 3 parallel to the sketch
 * plane. `holeAt` moves the circle so a test can assert the projection FOLLOWS it — the whole point.
 */
function kernel(holeAt: Vec3 = [5, 10, 5], lineFrom: Vec3 = [0, 0, 0], lineTo: Vec3 = [10, 0, 0]) {
  const LINE = 1;
  const CIRCLE = 2;
  return {
    getEdges: () => [LINE, CIRCLE],
    edgeMidpoint: (h: number) =>
      h === LINE
        ? ([
            (lineFrom[0] + lineTo[0]) / 2,
            (lineFrom[1] + lineTo[1]) / 2,
            (lineFrom[2] + lineTo[2]) / 2,
          ] as Vec3)
        : ([holeAt[0] + 3, holeAt[1], holeAt[2]] as Vec3),
    edgeLength: (h: number) =>
      h === LINE
        ? Math.hypot(lineTo[0] - lineFrom[0], lineTo[1] - lineFrom[1], lineTo[2] - lineFrom[2])
        : 2 * Math.PI * 3,
    getVertices: () => [],
    vertexPosition: () => [0, 0, 0] as Vec3,
    getEdgeGeometryData: (h: number) =>
      h === LINE
        ? { type: "line", start: lineFrom, end: lineTo }
        : { type: "circle", center: holeAt, normal: [0, 0, 1] as Vec3, radius: 3 },
    discretizeEdge: (h: number) => (h === LINE ? [lineFrom, lineTo] : [holeAt]),
  } as never;
}

const XY: Frame = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
const BODIES = [{ shape: 1, featureIds: ["feat_box"] }];

/** A sketch carrying one projection of the circular edge. */
function sketchProjecting(ref: SketchProjection["ref"]): Sketch {
  const sketch = emptySketch();
  const projection: SketchProjection = { id: "proj1", ref, feature: "feat_box" };
  sketch.projections = { proj1: projection };
  sketch.projectionOrder = ["proj1"];
  return sketch;
}

const circleRef = (center: Vec3 = [8, 10, 5]): SketchProjection["ref"] => ({
  kind: "edge",
  signature: { point: center, length: 2 * Math.PI * 3 },
});
const lineRef = (): SketchProjection["ref"] => ({
  kind: "edge",
  signature: { point: [5, 0, 0], length: 10 },
});

const centerOf = (s: Sketch) => {
  const c = Object.values(s.segments)[0]! as { center: string };
  const p = s.points[c.center]!;
  return [p.x, p.y];
};

test("a projected circle FOLLOWS its hole instead of freezing where it was", () => {
  const sketch = sketchProjecting(circleRef());
  resolveSketchProjections(sketch, XY, kernel([5, 10, 5]), BODIES);

  assert.equal(Object.values(sketch.segments)[0]!.type, "circle");
  assert.deepEqual(centerOf(sketch), [5, 10], "projected where the hole is");

  // THE DEFECT THIS EXISTS TO REMOVE: move the hole (a parameter tweak — 2 mm along each axis) and
  // re-resolve. The old one-shot projector produced geometry frozen at [5, 10] permanently, and
  // `fixed: true` meant the user could not even drag it back.
  resolveSketchProjections(sketch, XY, kernel([7, 12, 5]), BODIES);
  assert.deepEqual(centerOf(sketch), [7, 12], "and it moved with the hole");
  assert.equal(
    Object.keys(sketch.segments).length,
    1,
    "regeneration REPLACES its output; it does not accumulate a copy per rebuild",
  );
});

test("a body that moves beyond topology-reference range loses its projection LOUDLY", () => {
  // The limitation is inherited from `TopoRef` signature matching, not introduced here: an edge has no
  // lineage of its own, so it can only be named by where it is and how long it is. What must never
  // happen is a silent rebind to a different edge — geometry that looks right and is not.
  const sketch = sketchProjecting(circleRef());
  resolveSketchProjections(sketch, XY, kernel([5, 10, 5]), BODIES);
  assert.deepEqual(centerOf(sketch), [5, 10], "control: it resolved before the move");

  assert.throws(
    () => resolveSketchProjections(sketch, XY, kernel([400, 400, 5]), BODIES),
    SketchPinError,
    "a hole moved 500 mm is not 'the nearest edge', it is lost",
  );
});

test("generated ids are stable, so a constraint on projected geometry survives a rebuild", () => {
  const sketch = sketchProjecting(circleRef());
  resolveSketchProjections(sketch, XY, kernel([5, 10, 5]), BODIES);
  const circleId = sketch.segmentOrder[0]!;

  // Dimension the projected circle. This is the whole reason projected geometry exists; if the ids
  // churned, this constraint would point at nothing on the very next rebuild.
  const constraintId = insertConstraint(sketch, "radius", [circleId], 3);

  resolveSketchProjections(sketch, XY, kernel([7, 12, 5]), BODIES);
  assert.equal(sketch.segmentOrder[0], circleId, "the same entity id after regeneration");
  assert.ok(sketch.segments[circleId], "and the entity still exists");
  assert.deepEqual(
    sketch.constraints[constraintId]?.entities,
    [circleId],
    "so the constraint still names something real",
  );
});

test("generated geometry is owned: dropping the projection drops exactly its entities", () => {
  const sketch = sketchProjecting(circleRef());
  // Something the USER drew, which must survive untouched.
  sketch.points["mine"] = { id: "mine", x: 1, y: 2 };
  sketch.pointOrder.push("mine");

  resolveSketchProjections(sketch, XY, kernel(), BODIES);
  assert.ok(sketch.pointOrder.length > 1, "control: the projection produced something");

  sketch.projections = {};
  sketch.projectionOrder = [];
  resolveSketchProjections(sketch, XY, kernel(), BODIES);

  assert.deepEqual(sketch.pointOrder, ["mine"], "only the authored point is left");
  assert.deepEqual(sketch.segmentOrder, [], "and none of the generated segments");
  assert.deepEqual(sketch.points["mine"], { id: "mine", x: 1, y: 2 }, "untouched, not regenerated");
});

test("a projection whose edge is gone fails loudly rather than holding a stale copy", () => {
  const sketch = sketchProjecting({
    kind: "edge",
    signature: { point: [900, 900, 900], length: 4 },
  });
  assert.throws(
    () => resolveSketchProjections(sketch, XY, kernel(), BODIES),
    SketchPinError,
    "holding the last copy is the exact defect this replaces",
  );
});

test("a straight edge projects as a line, and every generated point is model-placed", () => {
  const sketch = sketchProjecting(lineRef());
  resolveSketchProjections(sketch, XY, kernel(), BODIES);
  const seg = Object.values(sketch.segments)[0]! as { type: string; a: string; b: string };
  assert.equal(seg.type, "line");
  const a = sketch.points[seg.a]!;
  const b = sketch.points[seg.b]!;
  assert.deepEqual([a.x, a.y], [0, 0]);
  assert.deepEqual([b.x, b.y], [10, 0]);
  for (const p of [a, b]) {
    assert.equal(p.fixed, true, "the solver may not move it");
    assert.equal(p.from, "proj1", "and it is identifiable as generated");
  }
});
