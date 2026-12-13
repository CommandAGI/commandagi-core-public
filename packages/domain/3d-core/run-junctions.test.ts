import assert from "node:assert/strict";
import test from "node:test";
import { newDocument, addFeature } from "./document";
import { emptySketch } from "./sketch/types";
import { bindTraceEndpoint, realisedNets, unboundEndpoints } from "./binding";
import { padId, terminalPadsOf } from "./terminals";
import type { ThreeDDocument } from "./types";

function runs() {
  let doc = newDocument("junctions");
  doc.planes.front = {
    id: "front",
    name: "F.Cu",
    origin: [0, 0, 0],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
  };
  for (const [id, x] of [
    ["left", 0],
    ["right", 10],
    ["decoy", 10],
  ] as const) {
    const sketch = emptySketch();
    sketch.points.a = { id: "a", x, y: 0 };
    sketch.points.b = { id: "b", x: x + 10, y: 0 };
    sketch.pointOrder = ["a", "b"];
    doc = addFeature(doc, {
      id: `s_${id}`,
      name: id,
      type: "sketch",
      plane: { type: "datum", plane: "front" },
      sketch,
    });
    doc = addFeature(doc, {
      id,
      name: id,
      type: "pcbTrace",
      path: { sketch: `s_${id}`, points: ["a", "b"] },
      layer: { name: "F.Cu", plane: "front" },
      rule: "any",
      width: 0.2,
      conductor: { conductivitySPerM: 5.8e7, finishedThicknessMm: 0.035, dielectricEpsR: 4.4 },
      operation: "new",
    });
  }
  return doc;
}

test("a run junction binds a named path point and never the co-located alternative", () => {
  const doc = runs();
  assert.equal(realisedNets(doc).length, 3);
  const result = bindTraceEndpoint(doc, {
    trace: "left",
    point: "b",
    hit: { kind: "pad", pad: padId("right", "F.Cu", "a") },
  });
  assert.equal(result.kind, "bound");
  if (result.kind !== "bound") return;
  const net = realisedNets(result.doc).find((n) => n.conductors.includes("left"))!;
  assert.deepEqual(net.conductors, ["left", "right"]);
  assert.ok(!unboundEndpoints(result.doc).some((e) => e.trace === "right" && e.point === "a"));
  assert.ok(unboundEndpoints(result.doc).some((e) => e.trace === "decoy" && e.point === "a"));
  const reloaded = JSON.parse(JSON.stringify(result.doc)) as ThreeDDocument;
  assert.deepEqual(realisedNets(reloaded), realisedNets(result.doc));
  assert.deepEqual(
    terminalPadsOf(reloaded, reloaded.features.right!)?.map((p) => p.id),
    [padId("right", "F.Cu", "a"), padId("right", "F.Cu", "b")],
  );
});

test("deleted run point and wrong-layer contact cannot bind; dependency cycles refuse", () => {
  const doc = runs();
  for (const pad of [padId("right", "F.Cu", "missing"), padId("right", "B.Cu", "a")])
    assert.equal(
      bindTraceEndpoint(doc, { trace: "left", point: "b", hit: { kind: "pad", pad } }).kind,
      "refused",
    );
  const bound = bindTraceEndpoint(doc, {
    trace: "left",
    point: "b",
    hit: { kind: "pad", pad: padId("right", "F.Cu", "a") },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;
  assert.equal(
    bindTraceEndpoint(bound.doc, {
      trace: "right",
      point: "a",
      hit: { kind: "pad", pad: padId("left", "F.Cu", "b") },
    }).kind,
    "refused",
  );
});

test("removing the bound source point disconnects its junction and reopens the target endpoint", () => {
  const bound = bindTraceEndpoint(runs(), {
    trace: "left",
    point: "b",
    hit: { kind: "pad", pad: padId("right", "F.Cu", "a") },
  });
  assert.equal(bound.kind, "bound");
  if (bound.kind !== "bound") return;
  const left = bound.doc.features.left!;
  assert.ok(left.type === "pcbTrace");
  const doc = {
    ...bound.doc,
    features: { ...bound.doc.features, left: { ...left, path: { ...left.path, points: ["a"] } } },
  };
  const net = realisedNets(doc).find((n) => n.conductors.includes("left"))!;
  assert.deepEqual(net.conductors, ["left"]);
  assert.ok(unboundEndpoints(doc).some((e) => e.trace === "right" && e.point === "a"));
});
