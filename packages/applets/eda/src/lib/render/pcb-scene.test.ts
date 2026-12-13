/**
 * The PCB projection, checked against the ELECTRICAL facts it must not lose and against the geometry
 * a fab plot depends on — not against its own output.
 *
 * The board below is hand-built from KiCad s-expressions, so every coordinate asserted here comes from
 * the file, not from a previous run of this compiler. The two things most worth locking down are the
 * ones the two deleted renderers each got to decide privately: a pad's outline and a layer's colour.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { importedBoard } from "../../model/kicad-raw.test-util";
import { compilePcbScene, layerPaintOrder, padPath, plotPcbScene } from "./pcb-scene";
import { layerColor } from "../../model/layer-color";
import { PcbHitIndex } from "./pcb-hit";
import { hitTestFill } from "@commandagi/2d-core/2d/geometry";
import { walkScene, type SceneNode } from "@commandagi/2d-core/2d/scene";

const BOARD = `
(kicad_pcb (version 20221018) (generator test)
  (general (thickness 1.6))
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
    (37 "F.SilkS" user)
  )
  (net 0 "")
  (net 1 "VCC")
  (net 2 "GND")
  (gr_line (start 0 0) (end 40 0) (layer "Edge.Cuts") (width 0.05) (tstamp e1))
  (gr_line (start 40 0) (end 40 30) (layer "Edge.Cuts") (width 0.05) (tstamp e2))
  (gr_line (start 40 30) (end 0 30) (layer "Edge.Cuts") (width 0.05) (tstamp e3))
  (gr_line (start 0 30) (end 0 0) (layer "Edge.Cuts") (width 0.05) (tstamp e4))
  (segment (start 5 5) (end 25 5) (width 0.25) (layer "F.Cu") (net 1) (tstamp t1))
  (segment (start 5 20) (end 25 20) (width 0.4) (layer "B.Cu") (net 2) (tstamp t2))
  (via (at 30 10) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1) (tstamp v1))
  (gr_text "REF" (at 20 25 0) (layer "F.SilkS") (tstamp x1)
    (effects (font (size 1.5 1.5) (thickness 0.15))))
  (footprint "lib:R_0805" (layer "F.Cu") (tstamp f1) (at 10 10 0)
    (property "Reference" "R1" (at 0 0 0) (layer "F.SilkS") (tstamp p1)
      (effects (font (size 1 1) (thickness 0.15))))
    (fp_text value "10k" (at 0 2 0) (layer "F.Fab") (tstamp p2)
      (effects (font (size 1 1) (thickness 0.15))))
    (pad "1" smd roundrect (at -1 0) (size 1.2 1.4) (layers "F.Cu" "F.Paste" "F.Mask")
      (roundrect_rratio 0.25) (net 1 "VCC") (tstamp pa1))
    (pad "2" smd rect (at 1 0) (size 1.2 1.4) (layers "F.Cu" "F.Paste" "F.Mask")
      (net 2 "GND") (tstamp pa2))
  )
)
`;

const doc = () => importedBoard(BOARD);
const ALL = new Set(["F.Cu", "B.Cu", "Edge.Cuts", "F.SilkS", "F.Fab", "F.Paste", "F.Mask"]);

const nodesOf = (scene: { nodes: SceneNode[] }, groupId: string): SceneNode[] => {
  const g = scene.nodes.find((n) => n.id === groupId);
  return g && g.kind === "group" ? g.children : [];
};

// ── the layer table ───────────────────────────────────────────────────────────────────────────────

test("layer colours are KiCad's, and the copper stack draws back to front", () => {
  // These are pcbnew's default dark-theme values, quoted from KiCad — the point of the test is that
  // they come from OUTSIDE this file, and that there is now only one table to compare against.
  assert.equal(layerColor("F.Cu"), "#C83434");
  assert.equal(layerColor("B.Cu"), "#4D7FC4");
  assert.equal(layerColor("Edge.Cuts"), "#D0D000");
  assert.equal(layerColor("Nonsense.Layer"), "#888888");
  assert.ok(layerPaintOrder("B.Cu") < layerPaintOrder("F.Cu"), "back copper is drawn under front copper");
  assert.ok(layerPaintOrder("F.Cu") < layerPaintOrder("F.SilkS"), "silkscreen sits over copper");
});

// ── pad geometry ──────────────────────────────────────────────────────────────────────────────────

test("a pad outline is the shape the file declares, centred on its own origin", () => {
  // A 1.2 x 1.4 rect pad spans -0.6..0.6 by -0.7..0.7 in its own frame.
  const rect = padPath({ shape: "rect", size: { w: 1.2, h: 1.4 } });
  assert.ok(hitTestFill(rect, { x: 0.55, y: 0.65 }), "inside the rectangle");
  assert.ok(!hitTestFill(rect, { x: 0.65, y: 0 }), "outside the rectangle");

  // A roundrect at ratio 0.25 has a corner radius of 0.25 * min(1.2, 1.4) = 0.3, so its corner is
  // CUT — which the deleted `pointInPad` did not know: it treated every non-circular pad as a full
  // rectangle, so a click in the clipped corner picked a pad that is not there.
  const round = padPath({ shape: "roundrect", size: { w: 1.2, h: 1.4 }, roundrectRatio: 0.25 });
  assert.ok(hitTestFill(round, { x: 0, y: 0 }), "inside the roundrect");
  assert.ok(!hitTestFill(round, { x: 0.59, y: 0.69 }), "the clipped corner is NOT inside");
  assert.ok(hitTestFill(rect, { x: 0.59, y: 0.69 }), "the same corner IS inside a plain rect");
});

// ── the scene ─────────────────────────────────────────────────────────────────────────────────────

test("every track, via and pad on a visible layer reaches the scene", () => {
  const { scene } = compilePcbScene(doc(), { visibleLayers: ALL });
  assert.equal(nodesOf(scene, "tracks").length, 2);
  assert.equal(nodesOf(scene, "vias").length, 1);
  assert.equal(nodesOf(scene, "pads").length, 2);
  // A board is millimetres, and a plot that does not know that prints at the wrong size.
  assert.equal(scene.unit, "mm-pcb");
});

// A RUN'S RULE SHAPES ITS COPPER: the 2D view draws each leg as the `route` op lays it under the run's rule, as the 3D
// board does. A 45 run whose leg is neither straight nor diagonal is drawn as a straight leg and a 45° leg.
test("a 45 run is drawn with 45° legs; the same run at any is drawn as its points", () => {
  const vertices = (rule: "45" | "any") => {
    const board = doc();
    const id = board.addRun([{ x: 5, y: 10 }, { x: 15, y: 14 }], 0.25, "F.Cu", 1, [], rule);
    const uuid = board.tracks().find((t) => t.node === id)!.uuid;
    const node = nodesOf(compilePcbScene(board, { visibleLayers: ALL }).scene, "tracks").find((n) => n.source?.node === uuid)!;
    assert.equal(node.kind, "path");
    const [sub] = node.kind === "path" ? node.path.subpaths : [];
    return [sub!.start, ...sub!.segments.map((s) => s.to)].map((p) => [p.x, p.y]);
  };
  const at45 = vertices("45");
  // x-first, the bias the 3D board's lowering uses: along x by the excess, then the diagonal.
  assert.deepEqual(at45, [[5, 10], [11, 10], [15, 14]]);
  for (let i = 1; i < at45.length; i++) {
    const angle = (Math.atan2(at45[i]![1]! - at45[i - 1]![1]!, at45[i]![0]! - at45[i - 1]![0]!) * 180) / Math.PI;
    assert.equal(Math.abs(angle % 45), 0, `leg ${i} is at ${angle}°`);
  }
  assert.deepEqual(vertices("any"), [[5, 10], [15, 14]]);
});

test("layer visibility is honoured — hiding back copper drops only the back track", () => {
  const { scene } = compilePcbScene(doc(), { visibleLayers: new Set(["F.Cu", "Edge.Cuts"]) });
  assert.equal(nodesOf(scene, "tracks").length, 1);
});

test("selecting a net dims every other net rather than hiding it", () => {
  const { scene } = compilePcbScene(doc(), { visibleLayers: ALL, selectedNet: 1 });
  const tracks = nodesOf(scene, "tracks");
  // Tracks are emitted back-copper first (layerPaintOrder), so the GND track on B.Cu comes first. It is DIMMED
  // rather than hidden — the engineer still has to see what is in the way.
  assert.deepEqual(
    tracks.map((t) => t.opacity),
    [0.12, 1],
  );
});

test("the scene bounds are the board plus its margin, in millimetres", () => {
  const { scene } = compilePcbScene(doc(), { visibleLayers: ALL, margin: 2 });
  // Edge.Cuts spans 0..40 by 0..30; the margin is 2 mm on every side.
  assert.deepEqual(scene.bounds, { x: -2, y: -2, width: 44, height: 34 });
});

test("silkscreen text goes through the shared layout engine, not a renderer's own font call", () => {
  const { scene } = compilePcbScene(doc(), { visibleLayers: ALL });
  let text = 0;
  for (const { node } of walkScene(scene.nodes))
    if (node.kind === "text") {
      text++;
      assert.equal(node.layout.shaper.id, "commandagi/graphics-text");
      assert.equal(node.layout.block.runs[0]!.style.font.family, "monospace");
    }
  assert.ok(text > 0, "expected the board's text to be in the scene");
});

test("text below the zoom floor is DROPPED and said so, never silently omitted", () => {
  const { degradations } = compilePcbScene(doc(), { visibleLayers: ALL, cullTextBelow: 10 });
  const d = degradations.find((x) => x.code === "text-culled-for-zoom");
  assert.ok(d, "expected a text-culled-for-zoom degradation");
  assert.equal(d!.severity, "dropped");
});

// ── the plot ──────────────────────────────────────────────────────────────────────────────────────

test("the SVG plot is the same scene through a vector backend", () => {
  const { svg, report } = plotPcbScene(doc(), {
    visibleLayers: ALL,
    background: "#1B1B1B",
    margin: 2,
  });
  assert.ok(svg.startsWith("<svg"), "expected an SVG document");
  // The viewBox is the board box in millimetres — the same bounds the compiler stated.
  assert.ok(svg.includes('viewBox="-2 -2 44 34"'), svg.slice(0, 200));
  assert.equal(report.backend, "commandagi/svg");
  assert.equal(report.deterministic, true);
});

// ── picking ───────────────────────────────────────────────────────────────────────────────────────

test("a via wins over the pad and track it sits among", () => {
  const index = new PcbHitIndex(doc());
  const hit = index.hit({ x: 30, y: 10 }, 0.1, ALL);
  assert.equal(hit?.kind, "via");
  assert.equal(hit?.net, 1);
});

test("a track is picked along its width, and not beyond it plus the tolerance", () => {
  const index = new PcbHitIndex(doc());
  // The F.Cu track runs y = 5 at 0.25 mm wide, so its edge is at y = 5.125.
  assert.equal(index.hit({ x: 15, y: 5.1 }, 0, ALL)?.kind, "track");
  assert.equal(index.hit({ x: 15, y: 5.3 }, 0, ALL), null);
  assert.equal(index.hit({ x: 15, y: 5.3 }, 0.3, ALL)?.kind, "track");
});

test("a track on a hidden layer is not pickable", () => {
  const index = new PcbHitIndex(doc());
  assert.equal(index.hit({ x: 15, y: 20 }, 0.1, new Set(["F.Cu"])), null);
  assert.equal(index.hit({ x: 15, y: 20 }, 0.1, new Set(["B.Cu"]))?.kind, "track");
});

test("a pad is picked by its real outline, and reports the net it is on", () => {
  const index = new PcbHitIndex(doc());
  // Footprint at (10, 10); pad 2 sits at local (1, 0) => (11, 10).
  const hit = index.hit({ x: 11, y: 10 }, 0, ALL);
  assert.equal(hit?.kind, "pad");
  assert.equal(hit?.net, 2);
  assert.match(hit!.label, /GND/);
});

test("snapping finds the nearest pad centre, via or track end within tolerance", () => {
  const index = new PcbHitIndex(doc());
  assert.deepEqual(index.snap({ x: 30.2, y: 10.1 }, 1), { x: 30, y: 10, net: 1, kind: "via" });
  // A track end at (25, 5) on F.Cu; asking for B.Cu must not find it.
  assert.equal(index.snap({ x: 25.1, y: 5 }, 1, "F.Cu")?.kind, "end");
  assert.equal(index.snap({ x: 25.1, y: 5 }, 1, "B.Cu"), null);
  assert.equal(index.snap({ x: 0, y: 0 }, 0.5), null);
});
