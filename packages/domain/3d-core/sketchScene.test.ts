/**
 * S10: A SHIPPED SKETCH, DRAWN AS A 2D SCENE AND EXPORTED — WITH NOTHING DROPPED.
 *
 * `sketchToScene2D` (graphics) is the one place a sketch becomes a drawing outside the 3D viewport, and
 * the viewport now lifts the SAME samples (`sketchSegmentSamples`) onto its plane. This drives it over
 * the real seed `.3d.tsx` documents rather than a sketch this test invents — between them every stored
 * segment kind — and holds three things per sketch:
 *
 *   - every segment becomes exactly one path node that names it, and the builder drops nothing
 *     (a `dropped` degradation on a shipped document is a drawing that is missing geometry);
 *   - every dimensional constraint is written, and every geometric one gets a glyph;
 *   - the scene renders through the SVG backend with one `<path` per segment and a RenderReport that
 *     refuses nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { sketchToScene2D } from "@commandagi/2d-core/sketch";
import { enclosingPixelRect } from "@commandagi/2d-core/2d/geometry";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";
import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import type { SceneGroup, SceneNode } from "@commandagi/2d-core/2d/scene";
import { defaultDescriptor, withExtent } from "@commandagi/2d-core/image";
import { runCodeSource } from "@commandagi/document/code/runner";
import { threeDFromGraph } from "./graph-body";
import { pinnedPointIds } from "./sketch/pins";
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

const groupNamed = (nodes: SceneNode[], id: string): SceneGroup => {
  const g = nodes.find((n) => n.id === id);
  assert.ok(g && g.kind === "group", `scene has a "${id}" group`);
  return g as SceneGroup;
};

test("every seed sketch draws as a Scene2D with one path per segment, and exports to SVG refusing nothing", () => {
  let sketches = 0;
  let segments = 0;
  let dims = 0;
  const kinds = new Set<string>();
  for (const rel of SEEDS) {
    const doc = threeDFromGraph(runCodeSource({ path: rel.split("/").pop()!, source: readFileSync(join(REPO, rel), "utf8"), inputs: {} }).graph);
    for (const feature of Object.values(doc.features)) {
      if (!feature || feature.type !== "sketch") continue;
      const sketch = (feature as SketchFeature).sketch;
      if (sketch.segmentOrder.length === 0) continue;
      sketches++;
      const { scene, degradations } = sketchToScene2D(sketch, { markPoints: pinnedPointIds(sketch) });
      const where = `${rel} ${feature.id}`;
      assert.deepEqual(
        degradations.filter((d) => d.severity === "dropped"),
        [],
        `${where}: nothing in a shipped sketch is dropped from its drawing`,
      );

      const geometry = groupNamed(scene.nodes, "geometry");
      assert.deepEqual(
        geometry.children.map((n) => n.source?.node),
        sketch.segmentOrder,
        `${where}: one path per segment, in order, each naming its segment`,
      );
      for (const id of sketch.segmentOrder) kinds.add(sketch.segments[id]!.type);
      segments += sketch.segmentOrder.length;

      const dimensional = sketch.constraintOrder.filter((c) => sketch.constraints[c]?.value != null);
      const geometric = sketch.constraintOrder.filter((c) => sketch.constraints[c]?.value == null);
      assert.equal(groupNamed(scene.nodes, "dimensions").children.length, dimensional.length, `${where}: dimensions`);
      assert.equal(groupNamed(scene.nodes, "glyphs").children.length, geometric.length, `${where}: glyphs`);
      dims += dimensional.length;

      const region = enclosingPixelRect(scene.bounds);
      const { vector, report } = renderSceneToSvg(
        scene,
        { region, scale: 1, target: withExtent(defaultDescriptor(0, 0), 0, 0), policy: DRAFT_POLICY },
        { image: () => null },
      );
      assert.ok(vector, `${where}: the SVG backend produced a document`);
      assert.equal(vector!.match(/<path\b/g)?.length ?? 0, sketch.segmentOrder.length + pinnedPointIds(sketch).size, `${where}: paths`);
      assert.deepEqual(
        report.degradations.filter((d) => d.severity === "refused" || d.severity === "dropped"),
        [],
        `${where}: the export refuses and drops nothing`,
      );
    }
  }
  // No fallback: a missing seed or an empty corpus is a failure, not a pass over zero sketches.
  assert.ok(sketches >= 6, `drew ${sketches} sketches`);
  assert.ok(segments > 0 && dims >= 0);
  for (const k of ["line", "arc", "circle", "ellipse", "ellipseArc", "spline"]) assert.ok(kinds.has(k), `the corpus draws a ${k}`);
});
