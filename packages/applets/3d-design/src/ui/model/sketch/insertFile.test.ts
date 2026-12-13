import { test } from "node:test";
import assert from "node:assert/strict";
import { closedRegions, sketchProblems, sketchToDxf } from "@commandagi/2d-core/sketch";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { insertLine, insertPoint } from "./edit";
import { insertDrawingIntoSketch } from "./insert-file";

// A drawing merges into a sketch that already holds geometry: no id meets one it had, the merged sketch is
// well formed, and the drawing lands where it was asked to.

test("an SVG's outline joins a sketch beside what it held, centred where asked, with no unit said", () => {
  const s = emptySketch();
  insertLine(s, insertPoint(s, 0, 0, "pt_a"), insertPoint(s, 5, 0, "pt_b"), "seg_a");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48"><rect x="0" y="0" width="96" height="48"/></svg>`;
  const { added, note } = insertDrawingIntoSketch(s, svg, "svg", [100, 50]);
  assert.equal(added, 4);
  assert.deepEqual(sketchProblems(s), []);
  assert.equal(s.segmentOrder.length, 5);
  assert.match(note ?? "", /no unit/);
  const xs = s.pointOrder.slice(2).map((id) => s.points[id]!.x);
  // 96 px is 25.4 mm, centred on x = 100.
  assert.ok(Math.abs(Math.min(...xs) - (100 - 12.7)) < 1e-9 && Math.abs(Math.max(...xs) - (100 + 12.7)) < 1e-9);
  assert.equal(closedRegions(s).length, 1);
});

test("a DXF inserted twice is two drawings, not one", () => {
  const src = emptySketch();
  const a = insertPoint(src, 0, 0), b = insertPoint(src, 10, 0), c = insertPoint(src, 0, 10);
  insertLine(src, a, b); insertLine(src, b, c); insertLine(src, c, a);
  const { dxf } = sketchToDxf(src);
  const s = emptySketch();
  assert.deepEqual(insertDrawingIntoSketch(s, dxf, "dxf"), { added: 3, note: null });
  insertDrawingIntoSketch(s, dxf, "dxf", [50, 0]);
  assert.equal(new Set(s.segmentOrder).size, 6);
  assert.equal(s.pointOrder.length, 6);
  assert.deepEqual(sketchProblems(s), []);
});
