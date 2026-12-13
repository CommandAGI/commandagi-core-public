import { test } from "node:test";
import assert from "node:assert/strict";
import { addFeature, newDocument } from "./document";
import { emptySketch } from "./sketch/types";
import { traceConductorPlan } from "./conductor";
import { terminalPadsOf } from "./terminals";
import { buildTraceSolid } from "./conductor-build";
import type { PcbTraceFeature } from "./types";

function fixture() {
  const sketch = emptySketch();
  for (const [id, x, y] of [
    ["a", 5, 0],
    ["m", 0, 5],
    ["b", -5, 0],
  ] as const) {
    sketch.points[id] = { id, x, y };
    sketch.pointOrder.push(id);
  }
  let doc = newDocument("arc");
  doc.planes.p = { id: "p", name: "F.Cu", origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  doc = addFeature(doc, {
    id: "s",
    name: "s",
    type: "sketch",
    plane: { type: "datum", plane: "p" },
    sketch,
  } as never);
  doc = addFeature(doc, {
    id: "arc",
    name: "arc",
    type: "pcbTrace",
    centreline: "arc-through-three-points",
    path: { sketch: "s", points: ["a", "m", "b"] },
    layer: { name: "F.Cu", plane: "p" },
    rule: "any",
    width: 0.2,
    conductor: { conductivitySPerM: 5.8e7, finishedThicknessMm: 0.035, dielectricEpsR: 4.4 },
    operation: "new",
  } as never);
  return { doc, feature: doc.features.arc as PcbTraceFeature };
}

test("production arc plan preserves middle contact, analytic length and builds curved copper", () => {
  const { doc, feature } = fixture();
  const terminals = terminalPadsOf(doc, feature);
  assert.equal(terminals?.length, 3);
  assert.deepEqual(terminals?.[1]?.at, [0, 5]);
  const plan = traceConductorPlan(doc, feature);
  assert.ok(!("kind" in plan), JSON.stringify(plan));
  if ("kind" in plan) throw new Error(JSON.stringify(plan));
  assert.ok(Math.abs(plan.lengthMm - 5 * Math.PI) < 1e-12);
  assert.equal(plan.centrelines[0]!.segments.length, 2);
  assert.deepEqual(plan.centrelines[0]!.segments[0]!.to, { x: 0, y: 5 });
  const calls: string[] = [];
  buildTraceSolid(
    {
      makeSurfacePatch: (_s, outer) => {
        calls.push("patch");
        assert.ok(outer.length > 10);
        return 1;
      },
      thicken: (_s, a, b) => {
        calls.push("thicken");
        assert.equal(Math.abs(a - b), 0.035);
        return 2;
      },
      makeCylinder: () => 3,
      cut: () => 4,
      fuse: () => 5,
    },
    plan,
  );
  assert.deepEqual(calls, ["patch", "thicken"]);
  // Same authored points as a routed polyline are shorter: this control kills accidental chord substitution.
  const chord = traceConductorPlan(doc, { ...feature, centreline: undefined });
  assert.ok(!("kind" in chord));
  if (!("kind" in chord)) assert.ok(chord.lengthMm < plan.lengthMm - 1);
});

test("arc plan refuses conflicting rule, broken path, wrong count and degeneracy", () => {
  const { doc, feature } = fixture();
  for (const candidate of [
    { ...feature, rule: "45" as const },
    { ...feature, bias: "x-first" as const },
    { ...feature, path: { ...feature.path, breakAfter: ["m"] } },
    { ...feature, path: { ...feature.path, points: ["a", "b"] } },
  ]) {
    assert.equal((traceConductorPlan(doc, candidate) as { kind: string }).kind, "refuse");
  }
  const sketch = doc.features.s;
  if (sketch?.type !== "sketch") throw new Error("missing sketch");
  sketch.sketch.points.m!.y = 0;
  assert.equal((traceConductorPlan(doc, feature) as { code: string }).code, "arc-degenerate");
});
