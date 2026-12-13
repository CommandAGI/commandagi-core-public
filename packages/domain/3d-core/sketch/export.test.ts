/**
 * Every shipped sketch, exported: DXF writes ONE entity per segment and drops nothing; SVG draws one path
 * per segment and the backend refuses nothing. Driven over the real seed 3D documents in code (between them
 * every stored segment kind), so a segment kind the writers cannot express fails here rather than in a
 * user's laser cutter.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCodeSource } from "@commandagi/document/code/runner";
import { threeDFromGraph } from "../graph-body";
import type { SketchFeature } from "../types";
import { sketchDxf, sketchSvg } from "./export";
import { pinnedPointIds } from "./pins";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const SEEDS = [
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Cable duct.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Harness rail.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Antenna dish.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Mast clamp.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Camera cowl.3d.tsx",
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Motor bracket.3d.tsx",
];

test("every seed sketch exports to DXF (exact and polyline) and SVG with nothing dropped", () => {
  let sketches = 0;
  const kinds = new Set<string>();
  const entityTypes = new Set<string>();
  for (const rel of SEEDS) {
    const doc = threeDFromGraph(runCodeSource({ path: rel.split("/").pop()!, source: readFileSync(join(REPO, rel), "utf8"), inputs: {} }).graph);
    for (const feature of Object.values(doc.features)) {
      if (!feature || feature.type !== "sketch") continue;
      const sketch = (feature as SketchFeature).sketch;
      if (sketch.segmentOrder.length === 0) continue;
      sketches++;
      const where = `${rel} ${feature.id}`;
      for (const id of sketch.segmentOrder) kinds.add(sketch.segments[id]!.type);

      for (const curves of ["exact", "polyline"] as const) {
        const dxf = sketchDxf(sketch, { curves });
        assert.equal(
          dxf.segments,
          sketch.segmentOrder.length,
          `${where} (${curves}): one entity per segment`,
        );
        assert.deepEqual(
          dxf.degradations.filter((d) => d.severity === "dropped" || d.severity === "refused"),
          [],
          `${where} (${curves}): nothing dropped`,
        );
        const lines = dxf.text.split("\r\n");
        // Every entity names its segment, in order, through XDATA.
        const ids = lines.flatMap((v, i) => (lines[i - 1] === "1000" && i % 2 === 1 ? [v] : []));
        assert.deepEqual(ids, sketch.segmentOrder, `${where} (${curves}): XDATA ids`);
        if (curves === "exact") {
          const ents = lines.flatMap((v, i) => (lines[i - 1] === "0" && i % 2 === 1 ? [v] : []));
          for (const e of ents) entityTypes.add(e);
        }
      }

      const svg = sketchSvg(sketch);
      assert.equal(
        svg.segments,
        sketch.segmentOrder.length,
        `${where}: one drawn path per segment`,
      );
      assert.match(
        svg.text,
        /^<svg [^>]*width="[\d.]+mm"/,
        `${where}: the SVG is sized in millimetres`,
      );
      assert.equal(
        svg.text.match(/<path\b/g)?.length ?? 0,
        sketch.segmentOrder.length + pinnedPointIds(sketch).size,
        `${where}: paths`,
      );
      assert.deepEqual(
        svg.degradations.filter((d) => d.severity === "dropped" || d.severity === "refused"),
        [],
        `${where}: the SVG drops nothing`,
      );
    }
  }
  assert.ok(sketches >= 6, `exported ${sketches} sketches`);
  for (const k of ["line", "arc", "circle", "ellipse", "ellipseArc", "spline"])
    assert.ok(kinds.has(k), `the corpus has a ${k}`);
  for (const e of ["LINE", "ARC", "CIRCLE", "ELLIPSE", "SPLINE"])
    assert.ok(entityTypes.has(e), `the corpus writes a ${e}`);
});
