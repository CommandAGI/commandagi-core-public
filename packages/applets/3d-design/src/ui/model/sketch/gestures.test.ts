import { test } from "node:test";
import assert from "node:assert/strict";
import { closedRegions, sketchProblems } from "@commandagi/2d-core/sketch";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { sketchGesture } from "./gestures";
import { solveSketch } from "./solver";

const make = (tool: string, mode: string | undefined, pts: [number, number][], values = {}) => {
  const s = emptySketch();
  const g = sketchGesture(tool, mode)!;
  assert.equal(g.clicks, pts.length, `${tool} ${mode} takes ${g.clicks} clicks`);
  assert.equal(g.make(s, pts, values), true, `${tool} ${mode} made a shape`);
  assert.deepEqual(sketchProblems(s), []);
  return s;
};

test("every slot kind is one closed profile that the solver keeps where it was drawn", async () => {
  const gcs = await createNodePlaneGcs();
  const cases: [string, [number, number][]][] = [
    ["overall", [[0, 0], [40, 0], [20, 5]]],
    ["centerPoint", [[20, 0], [35, 0], [20, 5]]],
    ["threePointArc", [[30, 0], [0, 30], [-30, 0], [0, 35]]],
    ["centerPointArc", [[0, 0], [30, 0], [-30, 0], [0, 35]]],
  ];
  for (const [mode, pts] of cases) {
    const s = make("slot", mode, pts);
    assert.equal(closedRegions(s).length, 1, `${mode}: one closed region`);
    const before = JSON.stringify(s.points);
    const r = solveSketch(s, gcs);
    assert.notEqual(r.status, "inconsistent", mode);
    assert.deepEqual(r.conflicting, [], mode);
    assert.deepEqual(r.redundant, [], `${mode}: nothing said twice`);
    assert.equal(r.dof, mode.endsWith("Arc") ? 6 : 5, `${mode}: the slot's own freedoms`);
    for (const [id, p] of Object.entries(JSON.parse(before) as Record<string, { x: number; y: number }>)) {
      assert.ok(Math.hypot(s.points[id]!.x - p.x, s.points[id]!.y - p.y) < 1e-6, `${mode}: ${id} stayed`);
    }
  }
});

test("the overall slot's tips are where they were clicked; the arc slot's width is the distance off the centre arc", () => {
  const s = make("slot", "overall", [[0, 0], [40, 0], [20, 5]]);
  const xs = Object.values(s.points).map((p) => p.x);
  assert.equal(Math.min(...xs), 5, "a centre is the radius in from the tip");
  const arc = make("slot", "centerPointArc", [[0, 0], [30, 0], [-30, 0], [0, 35]]);
  const radii = Object.values(arc.segments).flatMap((g) => (g.type === "arc" ? [Math.round(g.radius * 1e6) / 1e6] : []));
  assert.deepEqual([...new Set(radii)].sort((a, b) => a - b), [5, 25, 35]);
});

test("an elliptical arc runs counter-clockwise from its start to its end, its ends on the ellipse", () => {
  const s = make("ellipse", "arc", [[0, 0], [20, 0], [0, 10], [20, 0], [-20, 0]]);
  const arc = Object.values(s.segments).find((g) => g.type === "ellipseArc") as { start: string; end: string; minorRadius: number };
  assert.equal(arc.minorRadius, 10);
  assert.ok(Math.abs(s.points[arc.start]!.x - 20) < 1e-9 && Math.abs(s.points[arc.end]!.x + 20) < 1e-9);
});

test("a conic is a rational quadratic through its ends with the tool's rho", () => {
  const s = make("conic", undefined, [[0, 0], [20, 0], [10, 10]], { rho: 0.3 });
  const g = Object.values(s.segments)[0] as { nurbs: { degree: number; weights: number[] } };
  assert.equal(g.nurbs.degree, 2);
  assert.ok(Math.abs(g.nurbs.weights[1]! - 0.3 / 0.7) < 1e-12);
});
