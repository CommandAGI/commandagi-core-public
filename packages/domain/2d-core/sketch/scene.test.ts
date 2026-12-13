import { test } from "node:test";
import assert from "node:assert/strict";
import { enclosingPixelRect } from "../2d/geometry.js";
import { DRAFT_POLICY, type ResourceResolver } from "../2d/runtime.js";
import type { SceneGroup, ScenePath } from "../2d/scene.js";
import { renderSceneToSurface } from "../2d/backends/reference.js";
import { renderSceneToSvg } from "../2d/backends/svg.js";
import { defaultDescriptor, withExtent, type Surface2D } from "../image/surface.js";
import { emptySketch, type Sketch } from "./model.js";
import { insertArc, insertCircle, insertLine, insertPoint } from "./edit.js";
import { formatSketchDimension, sketchDimensionLabel, sketchSegmentSamples, sketchToScene2D } from "./scene.js";

/**
 * A sketch drawn as a Scene2D and RENDERED — through the deterministic CPU backend (pixels checked
 * where the geometry is and where it is not) and the SVG backend (a path per segment, construction
 * dashed) — plus the sampling rules the 3D viewport now shares, checked against closed-form geometry.
 */

const noResolver: ResourceResolver = { image: () => null };
const request = (scene: { bounds: { x: number; y: number; width: number; height: number } }, scale: number) => ({
  region: enclosingPixelRect(scene.bounds),
  scale,
  target: withExtent(defaultDescriptor(0, 0), 0, 0),
  policy: DRAFT_POLICY,
});
const alphaAt = (s: Surface2D, x: number, y: number): number => s.data[(y * s.descriptor.extent.width + x) * 4 + 3]!;

function bracket(): Sketch {
  // A 40 x 20 plate with a construction diagonal, a hole of radius 5 and a dimension on the width.
  const s = emptySketch();
  const ids = [insertPoint(s, 0, 0), insertPoint(s, 40, 0), insertPoint(s, 40, 20), insertPoint(s, 0, 20)];
  ids.forEach((a, i) => insertLine(s, a, ids[(i + 1) % 4]!));
  const diag = insertLine(s, ids[0]!, ids[2]!);
  s.segments[diag]!.construction = true;
  insertCircle(s, insertPoint(s, 30, 10), 5);
  s.constraints.w = { id: "w", kind: "distance", entities: [ids[0]!, ids[1]!], value: 40 };
  s.constraints.h = { id: "h", kind: "horizontal", entities: [s.segmentOrder[0]!] };
  s.constraints.r = { id: "r", kind: "distance", entities: [ids[1]!, ids[2]!], value: 20, reference: true };
  s.constraintOrder.push("w", "h", "r");
  return s;
}

test("sampling is the viewport's: 48 chords round a circle, 24 on an arc's start radius, on the curve", () => {
  const s = emptySketch();
  const c = insertCircle(s, insertPoint(s, 1, 2), 3);
  const circle = sketchSegmentSamples(s, c);
  assert.equal(circle.length, 49);
  for (const p of circle) assert.ok(Math.abs(Math.hypot(p.x - 1, p.y - 2) - 3) < 1e-12);
  const arc = insertArc(s, insertPoint(s, 0, 0), insertPoint(s, 4, 0), insertPoint(s, 0, 4), 4);
  const pts = sketchSegmentSamples(s, arc);
  assert.equal(pts.length, 25);
  assert.ok(Math.abs(pts[24]!.x) < 1e-12 && Math.abs(pts[24]!.y - 4) < 1e-12, "ends at the end point");
  // A drag override moves what the segment is drawn through, without touching the sketch.
  const l = insertLine(s, insertPoint(s, 0, 0), insertPoint(s, 1, 0));
  const b = (s.segments[l] as { b: string }).b;
  assert.deepEqual(sketchSegmentSamples(s, l, { id: b, at: { x: 5, y: 5 } })[1], { x: 5, y: 5 });
  assert.equal(s.points[b]!.x, 1);
});

test("dimensions are written where the viewport writes them, formatted to two decimals", () => {
  assert.equal(formatSketchDimension(12.3456), "12.35");
  assert.equal(formatSketchDimension(40), "40");
  const s = bracket();
  assert.deepEqual(sketchDimensionLabel(s, s.constraints.w!), { at: { x: 20, y: 0 }, text: "40" });
  assert.equal(sketchDimensionLabel(s, s.constraints.h!), null, "a geometric kind has no value");
});

test("the scene carries every segment, construction dashed, a glyph per geometric constraint and every dimension", () => {
  const s = bracket();
  const { scene, degradations } = sketchToScene2D(s);
  assert.deepEqual(degradations, []);
  const [geometry, , glyphs, dims] = scene.nodes as SceneGroup[];
  assert.equal(geometry!.children.length, s.segmentOrder.length);
  const diag = geometry!.children[4] as ScenePath;
  assert.ok(diag.stroke?.dash && diag.stroke.dash.length > 0, "construction is dashed");
  assert.equal((geometry!.children[0] as ScenePath).stroke?.dash, undefined, "profile is not");
  assert.equal(glyphs!.children.length, 1);
  assert.deepEqual(
    dims!.children.map((n) => n.label),
    ["40", "(20)"],
    "a reference dimension is written in parentheses",
  );
  // Y is flipped into scene space: the plate's top edge (sketch y = 20) is at scene y = -20.
  assert.ok(scene.bounds.y <= -20 && scene.bounds.y + scene.bounds.height >= 0);
});

test("rendered on the CPU backend: ink on the plate's edge and on the hole, none in open space", () => {
  const { scene } = sketchToScene2D(bracket(), { glyphs: false, dimensions: false, strokeWidth: 1 });
  const scale = 4;
  const { surface, report } = renderSceneToSurface(scene, request(scene, scale), noResolver);
  assert.ok(surface);
  const region = enclosingPixelRect(scene.bounds);
  const at = (x: number, y: number) => alphaAt(surface!, Math.round((x - region.x0) * scale), Math.round((-y - region.y0) * scale));
  assert.ok(at(20, 0) > 0.5, "the bottom edge is drawn");
  assert.ok(at(35, 10) > 0.5, "the hole's rightmost point is drawn");
  assert.equal(at(10, 15), 0, "inside the plate, away from every line, is empty");
  assert.deepEqual(report.degradations.filter((d) => d.severity === "refused" || d.severity === "dropped"), []);
});

test("exported through the SVG backend: one path per segment, the dash kept, the labels as text", () => {
  const s = bracket();
  const { scene } = sketchToScene2D(s);
  const { vector, report } = renderSceneToSvg(scene, request(scene, 1), noResolver);
  assert.ok(vector);
  assert.equal(vector!.match(/<path\b/g)?.length, s.segmentOrder.length);
  assert.match(vector!, /stroke-dasharray/);
  assert.deepEqual(report.degradations.filter((d) => d.severity === "refused" || d.severity === "dropped"), []);
});

test("what the scene cannot hold is named, not silently skipped", () => {
  const s = bracket();
  s.segments.ghost = { id: "ghost", type: "line", a: "nowhere", b: s.pointOrder[0]! };
  s.segmentOrder.push("ghost");
  s.constraints.lost = { id: "lost", kind: "distance", entities: ["nowhere", "gone"], value: 3 };
  s.constraintOrder.push("lost");
  const { scene, degradations } = sketchToScene2D(s);
  assert.deepEqual(
    degradations.map((d) => [d.code, d.nodeId, d.severity]),
    [
      ["sketch-segment-unresolved", "ghost", "dropped"],
      ["sketch-dimension-unplaced", "lost", "dropped"],
    ],
  );
  assert.equal((scene.nodes[0] as SceneGroup).children.length, s.segmentOrder.length - 1);
});
