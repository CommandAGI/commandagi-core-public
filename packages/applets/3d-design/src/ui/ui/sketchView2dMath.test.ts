/**
 * The 2D sketch view's logic: framing, the screen ↔ sketch mapping, and — the part the 3D viewport has
 * to agree with — what a click picks and how the selection is drawn.
 *
 * Positions are checked against the geometry the test builds (a 40 x 20 plate), not against output this
 * code produced earlier.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch, insertCircle, insertLine, insertPoint } from "@commandagi/2d-core/sketch";
import type { ScenePath, SceneGroup, SceneNode } from "@commandagi/2d-core/2d/scene";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import {
  buildSketchViewScene,
  fitSketchView,
  panBy,
  pickSketchEntity,
  screenToSketch,
  sketchViewStyle,
  zoomAbout,
} from "./sketchView2dMath";

const size = { width: 800, height: 600 };

/**
 * Sketch → screen, written here from the camera's DEFINITION (zoom px per unit about (cx, cy), sketch Y
 * up, screen Y down) rather than imported, so the view code is checked against something it did not
 * produce.
 */
const sketchToScreen = (
  v: { zoom: number; cx: number; cy: number },
  sz: { width: number; height: number },
  x: number,
  y: number,
) => ({ x: sz.width / 2 + (x - v.cx) * v.zoom, y: sz.height / 2 - (y - v.cy) * v.zoom });
const style = sketchViewStyle({ accent: [1, 0, 0, 1] });

function plate(): { s: Sketch; corners: string[]; bottom: string; hole: string } {
  const s = emptySketch() as Sketch;
  const corners = [
    insertPoint(s, 0, 0, "p0"),
    insertPoint(s, 40, 0, "p1"),
    insertPoint(s, 40, 20, "p2"),
    insertPoint(s, 0, 20, "p3"),
  ];
  const lines = corners.map((a, i) => insertLine(s, a, corners[(i + 1) % 4]!, `l${i}`));
  const hole = insertCircle(s, insertPoint(s, 30, 10, "c"), 5, "hole");
  s.constraints.w = { id: "w", kind: "distance", entities: ["p0", "p1"], value: 40 };
  s.constraintOrder.push("w");
  return { s, corners, bottom: lines[0]!, hole };
}

const walk = (nodes: SceneNode[], out: SceneNode[] = []): SceneNode[] => {
  for (const n of nodes) {
    out.push(n);
    if (n.kind === "group") walk((n as SceneGroup).children, out);
  }
  return out;
};

test("fit frames the whole plate inside the padding, centred", () => {
  const { s } = plate();
  const v = fitSketchView(s, size, 32);
  assert.ok(Math.abs(v.cx - 20) < 1e-9 && Math.abs(v.cy - 10) < 1e-9, `centre (${v.cx}, ${v.cy})`);
  // The 40-wide plate is the binding dimension: 736 px across.
  assert.ok(Math.abs(v.zoom - 736 / 40) < 1e-9, `zoom ${v.zoom}`);
  for (const [x, y] of [
    [0, 0],
    [40, 20],
  ] as const) {
    const p = sketchToScreen(v, size, x, y);
    assert.ok(
      p.x >= 32 - 1e-9 && p.x <= 768 + 1e-9 && p.y >= 32 - 1e-9 && p.y <= 568 + 1e-9,
      `(${x},${y}) → ${p.x},${p.y}`,
    );
  }
  // Sketch Y is up: the top edge (y = 20) is drawn ABOVE the bottom edge.
  assert.ok(sketchToScreen(v, size, 0, 20).y < sketchToScreen(v, size, 0, 0).y);
});

test("screen ↔ sketch round-trips; zoom keeps the point under the cursor; pan moves by screen pixels", () => {
  const v = { zoom: 7, cx: 3, cy: -2 };
  const p = screenToSketch(v, size, 123, 456);
  const back = sketchToScreen(v, size, p.x, p.y);
  assert.ok(Math.abs(back.x - 123) < 1e-9 && Math.abs(back.y - 456) < 1e-9);
  const z = zoomAbout(v, size, 2.5, 123, 456);
  const still = screenToSketch(z, size, 123, 456);
  assert.ok(Math.abs(still.x - p.x) < 1e-9 && Math.abs(still.y - p.y) < 1e-9);
  const moved = panBy(v, 70, 0);
  assert.ok(
    Math.abs(moved.cx - (3 - 10)) < 1e-9,
    "dragging right by 70 px at 7 px/mm moves the camera 10 mm left",
  );
});

test("a click picks the sketch's own ids: a corner point over the lines through it, a line mid-span, a dimension by its label", () => {
  const { s, bottom } = plate();
  const v = fitSketchView(s, size);
  const built = buildSketchViewScene(s, v, size, new Set(), style);
  const at = (x: number, y: number) => sketchToScreen(v, size, x, y);

  const corner = at(40, 0);
  assert.deepEqual(pickSketchEntity(s, built, v, size, corner.x + 2, corner.y - 2), {
    id: "p1",
    kind: "point",
  });
  const mid = at(10, 0);
  assert.deepEqual(pickSketchEntity(s, built, v, size, mid.x, mid.y + 3), {
    id: bottom,
    kind: "segment",
  });
  const holeEdge = at(35, 10);
  assert.deepEqual(pickSketchEntity(s, built, v, size, holeEdge.x, holeEdge.y), {
    id: "hole",
    kind: "segment",
  });

  const label = built.labels.find((l) => l.id === "w");
  assert.ok(label, "the dimension's label is pickable");
  const c = at(label!.box.x + label!.box.width / 2, label!.box.y + label!.box.height / 2);
  // The distance label sits between p0 and p1 — on the bottom line — and still picks the CONSTRAINT.
  assert.deepEqual(pickSketchEntity(s, built, v, size, c.x, c.y), { id: "w", kind: "constraint" });

  const empty = at(20, 60);
  assert.equal(pickSketchEntity(s, built, v, size, empty.x, empty.y), null);
});

test("touch gets a wider pick radius than a mouse", () => {
  const { s, bottom } = plate();
  const v = fitSketchView(s, size);
  const built = buildSketchViewScene(s, v, size, new Set(), style);
  const mid = sketchToScreen(v, size, 10, 0);
  assert.equal(pickSketchEntity(s, built, v, size, mid.x, mid.y + 20, "mouse"), null);
  assert.deepEqual(pickSketchEntity(s, built, v, size, mid.x, mid.y + 20, "touch"), {
    id: bottom,
    kind: "segment",
  });
});

test("the selection is drawn: the selected line in the selection colour at twice the width, its label backed", () => {
  const { s, bottom } = plate();
  const v = fitSketchView(s, size);
  const plain = walk(buildSketchViewScene(s, v, size, new Set(), style).scene.nodes);
  const sel = walk(
    buildSketchViewScene(s, v, size, new Set([bottom, "p2", "w"]), style).scene.nodes,
  );
  const seg = (nodes: SceneNode[]) => nodes.find((n) => n.id === `seg:${bottom}`) as ScenePath;
  assert.equal(seg(sel).stroke!.width, seg(plain).stroke!.width * 2);
  assert.deepEqual(seg(sel).stroke!.paint, { kind: "solid", color: [1, 0, 0, 1] });
  assert.notDeepEqual(seg(plain).stroke!.paint, seg(sel).stroke!.paint);
  const handle = sel.find((n) => n.id === "handle:p2") as ScenePath;
  assert.deepEqual(handle.fill, { kind: "solid", color: [1, 0, 0, 1] });
  assert.ok(
    sel.some((n) => n.id === "sel:dim:w"),
    "the selected dimension's label is backed",
  );
  assert.ok(!plain.some((n) => n.id.startsWith("sel:")));
  // Every point has a handle, and every handle names its point.
  const handles = sel.filter((n) => n.id.startsWith("handle:"));
  assert.deepEqual(handles.map((n) => n.source?.node).sort(), [...s.pointOrder].sort());
});

test("the view transform is the camera: the plate's corner lands where sketchToScreen says", () => {
  const { s } = plate();
  const v = { zoom: 10, cx: 5, cy: 5 };
  const { scene } = buildSketchViewScene(s, v, size, new Set(), style);
  const view = scene.nodes[0] as SceneGroup;
  const [a, b, c, d, e, f] = view.transform!;
  // Scene space is (x, -y); apply the group matrix to the corner (40, 0) → scene (40, -0).
  const sx = a * 40 + c * -0 + e;
  const sy = b * 40 + d * -0 + f;
  const want = sketchToScreen(v, size, 40, 0);
  assert.ok(Math.abs(sx - want.x) < 1e-9 && Math.abs(sy - want.y) < 1e-9);
});
