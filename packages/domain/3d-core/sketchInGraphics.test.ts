/**
 * S5: A 3D DOCUMENT'S SKETCH IS A GRAPHICS SKETCH, FIELD FOR FIELD.
 *
 * The sketch document moved into `@commandagi/2d-core/sketch` on 2026-09-11 on the promise that its
 * field names were unchanged — no format bump, no migration. This holds that promise against REAL
 * documents rather than against a sketch this test invents: the seed `.3d.tsx` files shipped to users'
 * Drives, between them carrying every stored segment kind that occurs in the wild (line, arc, circle,
 * ellipse, ellipseArc, spline).
 *
 * For each: the code runs to its document; every sketch is handed to graphics AS a graphics `Sketch` and is
 * well-formed by graphics' own structural rules; graphics' `solveSketch` over the real PlaneGCS
 * resolves every entity it is given; and the untouched document is written to the SAME graph the committed
 * file declares, which this code did not produce.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { sketchProblems, solveSketch, type Sketch as Sketch2D } from "@commandagi/2d-core/sketch";
import type { GcsApiImpl } from "@commandagi/gcs-core";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { runCodeSource } from "@commandagi/document/code/runner";
import { threeDFromGraph, threeDToGraph } from "./graph-body";
import type { SketchFeature } from "./types";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SEEDS = [
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Cable duct.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Harness rail.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Antenna dish.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Mast clamp.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Camera cowl.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Motor bracket.3d.tsx",
];
/** What a seed file's code declares: its graph without where each node was written, and the document. */
function seed(rel: string) {
  const run = runCodeSource({ path: rel.split("/").pop()!, source: readFileSync(join(REPO, rel), "utf8"), inputs: {} }).graph;
  const nodes = Object.fromEntries(Object.entries(run.nodes).map(([id, { meta: _m, ...n }]) => [id, n]));
  const { source: _s, sources: _ss, ...meta } = (run.meta ?? {}) as Record<string, unknown>;
  const graph = { ...run, nodes, meta };
  return { graph, doc: threeDFromGraph(graph) };
}

/** The real PlaneGCS (`@commandagi/gcs-core`), 497 KB, booting in tens of milliseconds. */
const realSolver = createNodePlaneGcs;

test("seed sketches pass through graphics' types and are written to the same graph", async () => {
  const gcs = await realSolver();
  const kinds = new Set<string>();
  let sketches = 0;
  for (const rel of SEEDS) {
    // No fallback: a missing seed is a failure, not a skipped case — a green tick over zero files is
    // the "not examined" this repo's guards keep getting caught by.
    const { graph, doc } = seed(rel);
    for (const feature of Object.values(doc.features)) {
      if (!feature || feature.type !== "sketch") continue;
      const sketch: Sketch2D = (feature as SketchFeature).sketch;
      sketches++;
      for (const s of Object.values(sketch.segments)) kinds.add(s.type);
      assert.deepEqual(sketchProblems(sketch), [], `${rel} ${feature.id}`);

      const copy: Sketch2D = JSON.parse(JSON.stringify(sketch));
      const res = solveSketch(copy, gcs);
      assert.deepEqual(res.unresolved, [], `${rel} ${feature.id}: every entity reaches the solver`);
    }
    assert.deepEqual(threeDFromGraph(threeDToGraph(doc)), threeDFromGraph(graph), `${rel}: the document is written to another graph than the committed file declares`);
  }
  assert.ok(sketches >= 10, `examined ${sketches} sketches`);
  assert.deepEqual([...kinds].sort(), ["arc", "circle", "ellipse", "ellipseArc", "line", "spline"]);
});

test("a DRIVEN dimension survives the graph round trip and is never solved", async () => {
  const gcs = await realSolver();
  const { doc } = seed(SEEDS[5]!);
  const feature = Object.values(doc.features).find((f) => f?.type === "sketch") as SketchFeature;
  const sketch = feature.sketch;
  const line = Object.values(sketch.segments).find((s) => s.type === "line")!;
  if (line.type !== "line") throw new Error("seed changed: Motor bracket's sketch has no line");
  const a = sketch.points[line.a]!;
  const b = sketch.points[line.b]!;
  // The seed holds BOTH ends fixed, which would make "the driven dimension did not move anything" true
  // of any constraint at all. Free one end so the solver COULD move it — the control below proves it.
  delete b.fixed;
  const before = Math.hypot(b.x - a.x, b.y - a.y);
  // A reference distance that DISAGREES with the geometry: if it were solved, the points would move.
  sketch.constraints.drv = { id: "drv", kind: "distance", entities: [line.a, line.b], value: before + 25, reference: true };
  sketch.constraintOrder.push("drv");

  const reloaded = threeDFromGraph(threeDToGraph(doc));
  const rs = (reloaded.features[feature.id] as SketchFeature).sketch;
  assert.equal(rs.constraints.drv!.reference, true);
  const res = solveSketch(rs, gcs);
  assert.deepEqual(res.driven, ["drv"]);
  const a2 = rs.points[line.a]!;
  const b2 = rs.points[line.b]!;
  assert.ok(Math.abs(Math.hypot(b2.x - a2.x, b2.y - a2.y) - before) < 1e-9, "a driven dimension moved the geometry");

  // The must-fail control: the SAME constraint, driving, does move it.
  const driving: Sketch2D = JSON.parse(JSON.stringify(rs));
  driving.constraints.drv!.reference = false;
  solveSketch(driving, gcs);
  const a3 = driving.points[line.a]!;
  const b3 = driving.points[line.b]!;
  assert.ok(Math.abs(Math.hypot(b3.x - a3.x, b3.y - a3.y) - (before + 25)) < 1e-6, "the driving control did not drive");
});
