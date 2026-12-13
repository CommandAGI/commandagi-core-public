// A drawing view removes hidden lines (impl.ts projectTo2D over OCCT 8's HLRBRep): a hole drilled down through a plate,
// seen from the front, is two dashed lines inside the plate's outline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { VIEW_FRAMES, type StandardView } from "@commandagi/3d-core/drawing-render";
import { getKernel } from "../src/kernel.js";

test("a plate with a vertical hole, seen from the front, draws the hole's walls hidden and the plate visible", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const plate = occ.cut(occ.makeBox([0, 0, 5], [40, 20, 10]), occ.makeCylinder([0, 0, -1], [0, 0, 1], 3, 12));
    // The front view: the viewer on the −Y side; up is +Z.
    const view = occ.projectTo2D(plate, VIEW_FRAMES.front.toViewer, VIEW_FRAMES.front.up);
    const hidden = view.edges.filter((e) => e.type === "hidden");
    const shown = view.edges.filter((e) => e.type !== "hidden");
    // The hole's walls, and the plate's back edges behind its front ones.
    const walls = hidden.filter((e) => e.points.every(([x]) => Math.abs(Math.abs(x) - 3) < 1e-6));
    assert.equal(walls.length, 2, `the hole's two walls are hidden lines at |x| = 3 (${hidden.length} hidden edges)`);
    assert.ok(!shown.some((e) => e.points.every(([x]) => Math.abs(Math.abs(x) - 3) < 1e-6)), "no visible line at the hole");
    const xs = shown.flatMap((e) => e.points.map((p) => p[0])), ys = shown.flatMap((e) => e.points.map((p) => p[1]));
    assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v) => Math.round(v * 1e6) / 1e6), [-20, 20, 0, 10]);
  });
});

// One table of views for the viewport, the editor's export, the service's /drawing and the sheets (3d-core
// drawing-render.ts VIEW_FRAMES): the kernel's projection of each standard view sees the side the viewport's view of that name
// sees. The part is not symmetric: a 40 × 20 × 10 base with a 5 × 5 post 30 tall on its corner at x 0, y 0
// (3d-core's drawing-render.test.ts draws it too).
test("an asymmetric part in each standard view: the post is where the viewport shows it", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const part = occ.fuse(occ.makeBox([20, 10, 5], [40, 20, 10]), occ.makeBox([2.5, 2.5, 15], [5, 5, 30]));
    const r = (x: number) => Math.round(x * 1e6) / 1e6;
    const project = (view: StandardView) => occ.projectTo2D(part, VIEW_FRAMES[view].toViewer, VIEW_FRAMES[view].up);
    /** The view's box, and where its highest visible line is across it (the post's top, in a side view). */
    const seen = (view: StandardView) => {
      const v = project(view);
      const pts = v.edges.filter((e) => e.type !== "hidden").flatMap((e) => e.points);
      const high = Math.max(...pts.map((p) => p[1]));
      const across = pts.filter((p) => Math.abs(p[1] - high) < 1e-6).map((p) => p[0]);
      return { box: [v.boundingBox.min.map(r), v.boundingBox.max.map(r)], highest: [r(Math.min(...across)), r(Math.max(...across))] };
    };
    // Front: the viewer on −Y, +X right, +Z up: the post on the left. Right: the viewer on +X, +Y right: the post
    // (y 0 … 5) on the left. Left and back see it on the right.
    assert.deepEqual(seen("front"), { box: [[0, 0], [40, 30]], highest: [0, 5] });
    assert.deepEqual(seen("right"), { box: [[0, 0], [20, 30]], highest: [0, 5] });
    assert.deepEqual(seen("left"), { box: [[-20, 0], [0, 30]], highest: [-5, 0] });
    assert.deepEqual(seen("back"), { box: [[-40, 0], [0, 30]], highest: [-5, 0] });
    // Top: the viewer above, +X right, +Y up: the post's square in the lower left corner (its edge x = 5, y 0 … 5).
    assert.deepEqual(seen("top").box, [[0, 0], [40, 20]]);
    assert.ok(project("top").edges.some((e) => e.type !== "hidden" && e.points.every(([x, y]) => Math.abs(x - 5) < 1e-6 && y <= 5 + 1e-6)), "the post's edge at x = 5, low in y");
  });
});
