// A drawing sheet drawn from an observation and its meshes. Two kinds of input:
//   boxes built here (a plate with a block behind it): what is visible and what is hidden is known by hand;
//   a plate the real kernel rebuilt (fixtures/drawing-plate.json, written by the 3D service's
//   scripts/drawing-fixture.ts): holes, a counterbore, curved edges and their tessellation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { newDocument } from "./document";
import { sheetDxf, sheetFile, sheetPdf, sheetSvg } from "./drawing-output";
import { dropRepeatedSegments, fitScale, ISO_SCALES, projectView, renderSheet, textCorners, viewBasis, type SheetMesh, type SheetScene } from "./drawing-render";
import type { SurfaceFinish } from "./annotations";
import type { DrawingSheet, DrawingViewSpec } from "./drawing-sheet";
import { withMass } from "./engineering";
import type { BodyObservation, DocumentObservation, HoleObservation } from "./observation";
import type { ThreeDDocument } from "./types";

type V3 = [number, number, number];

/** A box as a rebuild observes and meshes it: 8 vertices, 12 edges between 6 faces, 12 triangles. */
function box(id: string, feature: string, min: V3, max: V3): { body: BodyObservation; mesh: SheetMesh } {
  const v: V3[] = [];
  for (const z of [min[2], max[2]]) for (const y of [min[1], max[1]]) for (const x of [min[0], max[0]]) v.push([x, y, z]);
  // Vertex i has bit 0 for x, bit 1 for y, bit 2 for z. An edge joins two vertices that differ in one bit.
  const pairs: [number, number][] = [];
  for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) if (!(a & bit)) pairs.push([a, a | bit]);
  const faces = [0, 1, 2].flatMap((axis) => [0, 1].map((side) => ({ axis, side })));
  const size = sub(max, min);
  const body: BodyObservation = {
    id,
    featureIds: [feature],
    bounds: { min, max },
    mass: { volume: size[0] * size[1] * size[2], surfaceArea: 2 * (size[0] * size[1] + size[1] * size[2] + size[0] * size[2]), centerOfMass: mid(min, max), inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
    vertices: v.map((position, index) => ({ index, position })),
    edges: pairs.map(([a, b], index) => ({ index, midpoint: mid(v[a]!, v[b]!), length: Math.hypot(...sub(v[b]!, v[a]!)), type: "line", polyline: [...v[a]!, ...v[b]!], vertices: [a, b] })),
    faces: faces.map(({ axis, side }, index) => ({
      index,
      center: mid(min, max).map((c, k) => (k === axis ? (side ? max[k]! : min[k]!) : c)) as V3,
      normal: [0, 1, 2].map((k) => (k === axis ? (side ? 1 : -1) : 0)) as V3,
      area: 1,
      type: "plane",
      edges: pairs.flatMap(([a, b], e) => (((a >> axis) & 1) === side && ((b >> axis) & 1) === side ? [e] : [])),
    })),
  };
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  return { body, mesh: { id, positions: v.flat(), indices: quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]) } };
}
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const observed = (...bodies: BodyObservation[]): DocumentObservation => ({ documentId: "d", digest: "", bodies, errors: {}, rebuildMs: 0 });
const lengthOf = (lines: { points: [number, number][] }[]) => lines.reduce((sum, l) => sum + l.points.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - l.points[i]![0], p[1] - l.points[i]![1]), 0), 0);

// A 60 × 40 × 6 plate, and a 20 × 20 × 10 block under it. The views are Z up, as the viewport's: the front view
// stands on the −Y side, the top view looks down from +Z.
const plate = box("body_0", "plate", [0, 0, 0], [60, 40, 6]);
const block = box("body_1", "block", [20, 10, -10], [40, 30, 0]);
const sheet = (over: Partial<DrawingSheet> = {}): DrawingSheet => ({ id: "sheet1", size: "A3", scale: 1, projection: "first-angle", views: [{ id: "front", view: "front" }, { id: "top", view: "top" }, { id: "right", view: "right" }], hiddenLines: true, holeCallouts: true, overallDimensions: true, ...over });
const doc = (over: Partial<ThreeDDocument> = {}): ThreeDDocument => ({ ...newDocument("Deck plate"), ...over });

test("a view draws what the viewer sees solid and what a body hides dashed", () => {
  const bodies = [plate.body, block.body], meshes = [plate.mesh, block.mesh];
  const top = projectView(bodies, meshes, viewBasis("top"), true);
  // From above: the plate's top outline, and its bottom outline under it (an edge under an outline is drawn where
  // the outline is). Hidden: the block under the plate (its two faces that face the viewer; its four edges along
  // the view are points).
  assert.ok(Math.abs(lengthOf(top.lines.filter((l) => !l.hidden)) - 200) < 1e-6);
  assert.ok(Math.abs(lengthOf(top.lines.filter((l) => l.hidden)) - 80) < 1e-6);
  assert.deepEqual([top.min, top.max], [[0, 0], [60, 40]]);
  // From the front (the −Y side, +Z up): the plate's edge 60 × 6 and the block 20 × 10 under it, each with its far
  // face under its near one. Where the block meets the plate, two far edges have a near face on each side (the
  // plate's far edge along the block, 20 mm, and the block's far edge along the plate, 20 mm). A piece is hidden or
  // not as a whole, so a length is true to one piece (a 300th of the view's diagonal).
  const front = projectView(bodies, meshes, viewBasis("front"), true);
  // The plate's bottom outline and the block's top edges share 60.1 mm of one line, drawn at its own ends by each
  // curve: the merged view draws the shared stretch once, so the total is the old double count less it.
  assert.ok(Math.abs(lengthOf(front.lines) - 191.86206896551724) < 1e-6);
  assert.ok(Math.abs(lengthOf(front.lines.filter((l) => l.hidden)) - 20) < 0.5);
  // A line drawn under another is drawn once: no segment has the same two ends as another (a DXF holds none twice).
  for (const view of [top, front]) {
    const keys = view.lines.flatMap((l) => l.points.slice(1).map((p, i) => [l.points[i]!, p].map((q) => q.map((c) => c.toFixed(4)).join()).sort().join("|")));
    assert.equal(new Set(keys).size, keys.length);
  }
  assert.deepEqual([front.min, front.max], [[0, -10], [60, 6]]);
  // Hidden lines left out when the sheet says so.
  assert.equal(projectView(bodies, meshes, viewBasis("top"), false).lines.some((l) => l.hidden), false);
});

test("a sheet places its views by the projection method and gives each overall size once", () => {
  const scene = renderSheet({ sheet: sheet(), doc: doc(), observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  const at = Object.fromEntries(scene.views.map((v) => [v.id, v.at]));
  // First angle: the top view is below the front view, the right view on its left.
  assert.ok(at.top![1] < at.front![1] && Math.abs(at.top![0] - at.front![0]) < 1e-9);
  assert.ok(at.right![0] < at.front![0] && Math.abs(at.right![1] - at.front![1]) < 1e-9);
  const third = renderSheet({ sheet: sheet({ projection: "third-angle" }), doc: doc(), observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  const at3 = Object.fromEntries(third.views.map((v) => [v.id, v.at]));
  assert.ok(at3.top![1] > at3.front![1] && at3.right![0] > at3.front![0]);
  // Width and height (plate and block: 16) in the front view, the depth in the top view; the right view repeats none.
  assert.deepEqual(scene.dimensions.map((d) => [d.view, d.kind, d.value]), [["front", "overall", 60], ["front", "overall", 16], ["top", "overall", 40]]);
  assert.deepEqual(scene.warnings, []);
  // A sheet too small for its views says so; it does not shrink them.
  const small = renderSheet({ sheet: sheet({ size: "A4", scale: 4 }), doc: doc(), observation: observed(plate.body), meshes: [plate.mesh] });
  assert.match(small.warnings[0]!, /do not fit the A4 sheet: choose a smaller scale or a larger sheet/);
});

test("a dimension of the document follows the geometry it was put on", () => {
  // The dimension was put between two corners when the plate was 50 wide: its anchors hold where they were then.
  const dimension = { id: "width", type: "linearDimension" as const, a: { type: "topo" as const, ref: { feature: "plate", kind: "vertex" as const, signature: { point: [0, 0, 6] as V3 } } }, b: { type: "topo" as const, ref: { feature: "plate", kind: "vertex" as const, signature: { point: [50, 0, 6] as V3 } } } };
  const note = { id: "n1", type: "note" as const, text: "DEBURR ALL EDGES", anchor: { type: "point" as const, at: [0, 45, 6] as V3 } };
  const along = { id: "thickness", type: "linearDimension" as const, a: { type: "point" as const, at: [0, 0, 0] as V3 }, b: { type: "point" as const, at: [60, 40, 6] as V3 }, axis: "z" as const };
  const scene = renderSheet({ sheet: sheet({ overallDimensions: false }), doc: doc({ annotations: [dimension, note, along] }), observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  // The plate is 60 wide now: the dimension reads 60, in the two views its direction lies in (front and top). The z
  // dimension is in the views that hold z (front and right). The note is drawn once.
  assert.deepEqual(scene.dimensions.map((d) => [d.view, d.kind, d.of, d.text]), [
    ["front", "linear", "width", "60"],
    ["front", "note", "n1", "DEBURR ALL EDGES"],
    ["front", "linear", "thickness", "6"],
    ["top", "linear", "width", "60"],
    ["right", "linear", "thickness", "6"],
  ]);
  // A dimension that lies in no view of the sheet is named.
  const topOnly = renderSheet({ sheet: sheet({ views: [{ id: "top", view: "top" }] }), doc: doc({ annotations: [along] }), observation: observed(plate.body), meshes: [plate.mesh] });
  assert.deepEqual(topOnly.warnings, ["dimension thickness lies in none of the sheet's views"]);
});

test("a sheet writes each dimension's tolerance, boxes a basic one, and draws frames and datums in boxes with their standard", () => {
  const p = (at: V3) => ({ type: "point" as const, at });
  const annotations: ThreeDDocument["annotations"] = [
    { id: "width", type: "linearDimension", a: p([0, 0, 6]), b: p([60, 0, 6]), tolerance: { upper: 0.1, lower: -0.1 } },
    { id: "depth", type: "linearDimension", a: p([0, 0, 6]), b: p([0, 40, 6]), tolerance: { class: "h9" } },
    { id: "pitch", type: "linearDimension", a: p([10, 20, 6]), b: p([50, 20, 6]), tolerance: { basic: true } },
    { id: "A", type: "datumFeature", letter: "A", anchor: p([30, 0, 6]) },
    { id: "flat", type: "featureControlFrame", characteristic: "flatness", tolerance: 0.05, anchor: p([30, 40, 6]) },
    { id: "pos", type: "featureControlFrame", characteristic: "position", tolerance: 0.1, diameterZone: true, modifier: "M", datums: [{ letter: "A" }], anchor: p([10, 20, 6]) },
  ];
  const draw = (title?: DrawingSheet["title"]) => renderSheet({ sheet: sheet({ overallDimensions: false, views: [{ id: "top", view: "top" }], ...(title ? { title } : {}) }), doc: doc({ annotations }), observation: observed(plate.body), meshes: [plate.mesh] });
  const scene = draw();
  assert.deepEqual(scene.dimensions.map((d) => [d.kind, d.of, d.text]), [
    ["linear", "width", "60 ±0.1"],
    ["linear", "depth", "40 h9 (0/-0.062)"],
    ["linear", "pitch", "40"],
    ["datum", "A", "A"],
    ["frame", "flat", "⏥ | 0.05"],
    ["frame", "pos", "⌖ | Ø0.1 (M) | A"],
  ]);
  // Each frame cell (the symbol's too), the datum letter and the basic dimension's text sit in a box: a closed
  // rectangle (the flatness symbol is a closed parallelogram, which this leaves out).
  const square = (a: [number, number], b: [number, number], c: [number, number]) => Math.abs((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) < 1e-6;
  const boxes = scene.lines.filter((l) => l.view === "top" && l.points.length === 5 && Math.hypot(l.points[0]![0] - l.points[4]![0], l.points[0]![1] - l.points[4]![1]) < 1e-9 && square(l.points[0]!, l.points[1]!, l.points[2]!));
  assert.equal(boxes.length, 2 + 3 + 1 + 1, "flatness: 2 cells, position: 3, the datum, the basic dimension");
  // The symbols are drawn as lines (no font of the sheet has the glyphs), so no text holds them.
  assert.ok(!scene.texts.some((t) => /[⏥⌖]/.test(t.text)));
  assert.deepEqual(scene.warnings, ["the sheet draws geometric tolerance frames and names no standard: give title.standard (ISO 1101:2017, ASME Y14.5-2018)"]);
  const named = draw({ standard: "ISO 1101:2017" });
  assert.deepEqual([named.warnings, named.title.standard], [[], "ISO 1101:2017"]);
  assert.ok(sheetPdf(named).length > 0);
});

test("the title block is the document's own data; a field nobody declared stays empty", () => {
  const engineering = { partNumber: "CA-0001", material: "6061-T6", process: "cnc-milling" as const, finish: "anodize clear" };
  const d = doc({ bodyMeta: { plate: { engineering } } });
  const observation = withMass(d, observed(plate.body, block.body));
  const scene = renderSheet({ sheet: sheet({ bodies: ["plate"], scale: 0.5, title: { drawnBy: "JV", date: "2026-10-13", tolerance: "ISO 2768-mK" } }), doc: d, observation, meshes: [plate.mesh, block.mesh] });
  assert.deepEqual(scene.title, {
    title: "Deck plate", number: "CA-0001", revision: "", material: "6061-T6 (EN AW-6061 T6)", finish: "anodize clear", mass: "38.88 g", scale: "1:2", sheet: "A3", projection: "FIRST ANGLE",
    units: "mm", tolerance: "ISO 2768-mK", standard: "", drawnBy: "JV", checkedBy: "", date: "2026-10-13", company: "",
  });
  // The block names "CHECKED" and writes nothing under it: nobody checked this drawing.
  assert.ok(scene.texts.some((t) => t.text === "CHECKED") && scene.texts.filter((t) => t.kind === "value").every((t) => t.text !== ""));
  // With the block shown too, the bodies do not share one material and one has no mass: neither is written.
  const both = renderSheet({ sheet: sheet(), doc: d, observation, meshes: [plate.mesh, block.mesh] });
  assert.deepEqual([both.title.material, both.title.mass, both.title.number], ["", "", ""]);
});

test("a long title-block value is set smaller, or on two lines, so it stays in its cell", () => {
  // Router-001's Z plate: this finish, at 3 mm, ran over the MASS cell of its sheet (2026-11-04), and its DRAWN name over CHECKED.
  const finish = "waterjet cut, holes drilled and tapped to the drawing (±0.2 mm), deburred";
  const drawn = "Claude Code (claude-opus-5-5)";
  const d = doc({ bodyMeta: { plate: { engineering: { partNumber: "RT001-CP11", material: "6061-T6", process: "cnc-milling" as const, finish } } } });
  const scene = renderSheet({ sheet: sheet({ bodies: ["plate"], title: { drawnBy: drawn } }), doc: d, observation: withMass(d, observed(plate.body)), meshes: [plate.mesh] });
  const values = scene.texts.filter((t) => t.kind === "value");
  // The FINISH cell is 55 mm wide and DRAWN 45 mm; a character is taken as 0.7 of the text's height.
  const finishLines = values.filter((t) => finish.includes(t.text) && t.text.length > 20);
  assert.equal(finishLines.map((t) => t.text).join(" "), finish, "the finish is set whole, on two lines");
  assert.ok(finishLines.every((t) => t.height * 0.7 * t.text.length <= 55 - 1.5 && t.height >= 1.8), finishLines.map((t) => t.height).join());
  const name = values.find((t) => t.text === drawn)!;
  assert.ok(name.height * 0.7 * drawn.length <= 45 - 1.5 && name.height >= 1.8, `${name.height}`);
  assert.equal(values.find((t) => t.text === "RT001-CP11")!.height, 3, "a value that fits keeps its height");
});

test("a sheet is written as SVG, DXF and PDF", () => {
  const scene = renderSheet({ sheet: sheet(), doc: doc(), observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  const svg = sheetSvg(scene);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="420mm" height="297mm" viewBox="0 0 420 297">/);
  assert.match(svg, /<g class="hidden" [^>]*stroke-dasharray="3,1.5">/);
  assert.match(svg, /<text class="dimension" [^>]*>60<\/text>/);
  assert.match(svg, /<text class="value" [^>]*>FIRST ANGLE<\/text>/);
  const dxf = sheetDxf(scene).split("\n");
  // Group codes and values alternate; the layers carry the line kinds; the file ends as a DXF ends.
  assert.equal(dxf.length % 2, 1);
  assert.deepEqual(dxf.slice(-3), ["0", "EOF", ""]);
  for (const layer of ["VISIBLE", "HIDDEN", "DIMENSION", "FRAME", "TEXT"]) assert.ok(dxf.includes(layer), layer);
  assert.equal(dxf.filter((l) => l === "POLYLINE").length, scene.lines.filter((l) => l.kind !== "arrow").length);
  // The PDF's page is the sheet (A3 in points), and its cross-reference table points at its objects.
  const pdf = Buffer.from(sheetPdf(scene)).toString("latin1");
  assert.ok(pdf.startsWith("%PDF-1.4\n") && pdf.endsWith("%%EOF\n"));
  assert.match(pdf, /\/MediaBox \[0 0 1190.551 841.89\]/);
  const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
  assert.equal(pdf.slice(xref, xref + 4), "xref");
  const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n /gm)].map((m) => Number(m[1]));
  offsets.forEach((o, i) => assert.equal(pdf.slice(o, o + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  assert.equal(sheetFile(scene, "pdf").mime, "application/pdf");
  assert.throws(() => sheetFile(scene, "png" as never), { message: "a sheet is written as svg, dxf or pdf, not png" });
});

// The plate the kernel rebuilt (working/home+user-commandagi+examples/mechanical/code/Deck plate.3d.tsx): 60 × 40 × 6, a hole "M4 normal
// fit" through its centre with its counterbore, two more 40 apart, and a Ø12 boss 3 high.
test("holes are called out from the rebuilt geometry: count, diameter, through, counterbore, and the size a hole names", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/drawing-plate.json", import.meta.url), "utf8")) as { doc: ThreeDDocument; observation: DocumentObservation; meshes: SheetMesh[] };
  const scene = renderSheet({ sheet: fixture.doc.drawings![0]!, ...fixture });
  const holes = scene.dimensions.filter((d) => d.kind === "hole").sort((a, b) => a.text.localeCompare(b.text));
  assert.deepEqual(holes.map((h) => [h.view, h.count, h.value, h.text, h.of]), [
    ["top", 2, 4.5, "2× Ø4.5 THRU (M4 normal fit)", "hole2"],
    ["top", 1, 4.5, "Ø4.5 THRU CBORE Ø8 ↧4.4 (M4 normal fit)", "hole1"],
  ]);
  // The boss is a circle that faces the viewer too, with material under it: it is no hole.
  assert.ok(!scene.dimensions.some((d) => d.text.includes("Ø12")));
  // The front view sees the holes from the side: their walls are hidden lines. The boss's sides are silhouettes,
  // which are no edge of the solid: they come from the mesh.
  const front = scene.views.find((v) => v.id === "front")!;
  assert.ok(front.hidden >= 6 && front.visible >= 4, `${front.visible} visible, ${front.hidden} hidden`);
  // The boss is 12 wide about x = 0: at the sheet's scale of 2 its sides stand 12 mm either side of the view's centre.
  const sideOfBoss = (s: typeof scene, side = 1) => s.lines.some((l) => l.view === "front" && l.kind === "visible" && l.points.every((p) => Math.abs(p[0] - (front.at[0] + side * 12)) < 0.2));
  assert.ok(sideOfBoss(scene) && sideOfBoss(scene, -1));
  const noMesh = renderSheet({ sheet: fixture.doc.drawings![0]!, doc: fixture.doc, observation: fixture.observation, meshes: [] });
  assert.ok(!sideOfBoss(noMesh));
  assert.match(noMesh.warnings[0]!, /a body has no mesh/);
  assert.deepEqual(scene.dimensions.filter((d) => d.kind === "overall").map((d) => [d.view, d.value]), [["front", 60], ["front", 9], ["top", 40]]);
  // The document's own dimension between the two cut holes, and its note.
  assert.deepEqual(scene.dimensions.filter((d) => d.of === "spacing" || d.of === "deburr").map((d) => [d.view, d.text]), [["front", "40"], ["front", "BREAK SHARP EDGES 0.2"], ["top", "40"]]);
  assert.equal(scene.title.material, "6061-T6 (EN AW-6061 T6)");
  assert.deepEqual(scene.warnings, []);
});

const plateFixture = () => JSON.parse(readFileSync(new URL("./fixtures/drawing-plate.json", import.meta.url), "utf8")) as { doc: ThreeDDocument; observation: DocumentObservation; meshes: SheetMesh[] };
/** The plate's two holes run along z from its top face: a sheet of one front view calls neither out, and names both. */
const frontOnlyHoleWarnings = [
  "hole feature hole1 (Ø4.5 THRU CBORE Ø8 ↧4.4 (M4 normal fit) at [0, 0, 6]) is not called out: no view of this sheet looks along its axis (a top view would)",
  "hole feature hole2 (2 × Ø4.5 THRU (M4 normal fit) at [-20, 0, 6]) is not called out: no view of this sheet looks along its axis (a top view would)",
];
const onSheet = (over: Partial<DrawingSheet>): DrawingSheet => ({ id: "s", size: "A3", scale: 1, projection: "first-angle", views: [{ id: "front", view: "front" }, { id: "top", view: "top" }, { id: "right", view: "right" }], hiddenLines: true, holeCallouts: true, overallDimensions: true, ...over });
/** Every line and text of a view lies inside the frame and off the title block. */
function assertOnPaper(scene: SheetScene): void {
  const frame = { x0: 20, y0: 10, x1: scene.width - 10, y1: scene.height - 10 };
  const title = { x0: scene.width - 190, y0: 10, x1: scene.width - 10, y1: 55 };
  const check = (p: [number, number], what: string) => {
    assert.ok(p[0] >= frame.x0 - 1e-6 && p[0] <= frame.x1 + 1e-6 && p[1] >= frame.y0 - 1e-6 && p[1] <= frame.y1 + 1e-6, `${what} leaves the frame at ${p}`);
    assert.ok(!(p[0] > title.x0 && p[0] < title.x1 && p[1] > title.y0 && p[1] < title.y1), `${what} is on the title block at ${p}`);
  };
  for (const l of scene.lines.filter((l) => l.view))
    l.points.forEach((p, i) => {
      if (!i) return check(p, `a ${l.kind} line of ${l.view}`);
      const q = l.points[i - 1]!;
      for (let k = 1; k <= 10; k++) check([q[0] + ((p[0] - q[0]) * k) / 10, q[1] + ((p[1] - q[1]) * k) / 10], `a ${l.kind} line of ${l.view}`);
    });
  for (const t of scene.texts.filter((t) => t.view)) for (const c of textCorners(t)) check(c, `the text "${t.text}" of ${t.view}`);
}

test("a hole no standard view looks along says so, instead of leaving the table in silence", () => {
  const f = plateFixture();
  const sheet = f.doc.drawings![0]!;
  // A hole the top view looks down is called out, and the sheet says nothing: the common case stays quiet.
  assert.deepEqual(renderSheet({ sheet, ...f }).warnings, []);
  // The plate's 2× Ø4.5 drilled 30° off every view: no view looks along it, so its callout leaves the table. A shop
  // that read the sheet without a word would cut no such hole.
  const tilted = { ...f.observation, holes: f.observation.holes!.map((h) => (h.feature === "hole2" ? { ...h, axis: [0.3, 0.4, 0.866] as [number, number, number] } : h)) };
  const off = renderSheet({ sheet, doc: f.doc, observation: tilted, meshes: f.meshes });
  assert.deepEqual(off.warnings, ["hole feature hole2 (2 × Ø4.5 THRU (M4 normal fit) at [-20, 0, 6]) lies 30° off every standard view: no view of this sheet looks along it (a section along its axis would call it out)"]);
  assert.ok(!off.dimensions.some((d) => d.kind === "hole" && d.of === "hole2"));
  assert.ok(renderSheet({ sheet, doc: f.doc, observation: f.observation, meshes: f.meshes }).dimensions.some((d) => d.kind === "hole" && d.of === "hole2"));
  // A sheet of one iso view looks along no hole at all: it says that once, not once a hole.
  const iso = renderSheet({ sheet: { ...sheet, views: [{ id: "iso", view: "iso" }] }, doc: f.doc, observation: f.observation, meshes: f.meshes });
  assert.ok(iso.warnings.some((w) => w === "the sheet has no standard view (front, top, right, left, bottom or back), so the hole table calls no hole out: add the view that looks along a hole"));
  assert.ok(!iso.warnings.some((w) => w.startsWith("hole feature")), "one sentence for the sheet, not one a hole");
});

test("a section cuts the bodies with its plane: the cut face is hatched, the holes are gaps in it, the removed side is gone", () => {
  const f = plateFixture();
  const views: DrawingViewSpec[] = [{ id: "front", view: "front" }, { id: "top", view: "top" }, { id: "right", view: "right" }, { id: "a", view: "section", section: { point: [0, 0, 3], normal: [0, 1, 0] } }];
  const scene = renderSheet({ ...f, sheet: onSheet({ size: "A2", views }) });
  assert.deepEqual(scene.warnings, []);
  const a = scene.views.find((v) => v.id === "a")!;
  // The plane runs through the three holes; the boss (y 7 to 19) is on the removed side, so the section is the plate's
  // 60 × 6 only. The normal is +Y, so the viewer stands where the back view does, Z up.
  assert.equal(a.view, "section");
  assert.ok(Math.abs(a.width - 60) < 1e-6 && Math.abs(a.height - 6) < 1e-6, `${a.width} × ${a.height}`);
  assert.ok(scene.texts.some((t) => t.view === "a" && t.text === "SECTION A-A"));
  // The hatching covers the cut face: 60 × 6, less the two Ø4.5 holes and the counterbored one (Ø8 × 4.4, then Ø4.5).
  // Lines 3 mm apart cover an area with about area / 3 mm of line.
  const hatch = scene.lines.filter((l) => l.view === "a" && l.kind === "hatch");
  const area = 60 * 6 - 2 * 4.5 * 6 - (8 * 4.4 + 4.5 * 1.6);
  assert.ok(Math.abs(lengthOf(hatch) - area / 3) < 0.08 * (area / 3), `${lengthOf(hatch)} mm of hatching for ${area} mm²`);
  // No hatch line runs through a hole. On the sheet, x is the model's −x and y is z, about the view's centre (z = 3).
  const model = (p: [number, number]) => [a.at[0] - p[0], 3 + (p[1] - a.at[1])];
  for (const l of hatch)
    for (let k = 0; k <= 20; k++) {
      const [x, z] = model([l.points[0]![0] + ((l.points[1]![0] - l.points[0]![0]) * k) / 20, l.points[0]![1] + ((l.points[1]![1] - l.points[0]![1]) * k) / 20]);
      for (const hx of [-20, 20]) assert.ok(!(Math.abs(x! - hx) < 2.2 && z! > 0.05 && z! < 5.95), `hatching in the hole at x = ${hx}`);
      assert.ok(!(Math.abs(x!) < 3.95 && z! > 1.65 && z! < 5.95), "hatching in the counterbore");
    }
  // The cutting line is on each view that sees the plane edge on (top and right), its letter at both ends.
  assert.deepEqual(["front", "top", "right"].map((v) => scene.texts.filter((t) => t.view === v && t.text === "A").length), [0, 2, 2]);
  assertOnPaper(scene);
  // A section with no plane is left out, with the sentence the SDKs refuse it with. The front view is the only view
  // left, so the plate's holes run along no view of the sheet and it names each one.
  const none = renderSheet({ ...f, sheet: onSheet({ views: [{ id: "front", view: "front" }, { id: "a", view: "section" }] }) });
  assert.deepEqual(none.warnings, [
    "view a is a section view with no section: give its cutting plane (point and normal)",
    ...frontOnlyHoleWarnings,
  ]);
});

test("a section hatches each part on its own: adjacent parts at 45° and 135°, and a part inside another is no blank", () => {
  const views: DrawingViewSpec[] = [{ id: "front", view: "front" }, { id: "a", view: "section", section: { point: [0, 20, 0], normal: [0, 1, 0] } }];
  const draw = (...parts: { body: BodyObservation; mesh: SheetMesh }[]) => renderSheet({ sheet: onSheet({ size: "A2", views }), doc: doc(), observation: observed(...parts.map((p) => p.body)), meshes: parts.map((p) => p.mesh) });
  const hatchOf = (scene: SheetScene) => scene.lines.filter((l) => l.view === "a" && l.kind === "hatch");
  /** A hatch segment's direction: 45° has dx and dy of one sign, 135° of opposite signs (ISO 128-50). */
  const angleOf = (l: { points: [number, number][] }) => ((l.points[0]![0] - l.points[1]![0]) * (l.points[0]![1] - l.points[1]![1]) > 0 ? 45 : 135);
  /** A model point (x, z) on the sheet: the section's x is the model's −x, its y the model's z, about the view's centre. */
  const on = (view: { at: [number, number] }, [x, z]: [number, number], centre: [number, number]): [number, number] => [view.at[0] - (x - centre[0]), view.at[1] + (z - centre[1])];
  const near = (l: { points: [number, number][] }, p: [number, number]) => {
    const [x0, y0] = l.points[0]!, [x1, y1] = l.points[1]!;
    const t = Math.max(0, Math.min(1, ((p[0]! - x0) * (x1 - x0) + (p[1]! - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2)));
    return Math.hypot(p[0]! - (x0 + t * (x1 - x0)), p[1]! - (y0 + t * (y1 - y0)));
  };
  // A 60 × 40 × 6 plate with a 20 × 20 × 20 block standing on it: the plane y = 20 cuts both, side by side.
  const two = draw(box("body_0", "plate", [0, 0, 0], [60, 40, 6]), box("body_1", "block", [20, 10, 6], [40, 30, 26]));
  assert.deepEqual(two.warnings, []);
  const lines = hatchOf(two);
  // 60 × 6 + 20 × 20 = 760 mm² of cut face, about area / pitch of hatching: both parts are hatched.
  assert.ok(Math.abs(lengthOf(lines) - (60 * 6 + 20 * 20) / 3) < 0.08 * ((60 * 6 + 20 * 20) / 3), `${lengthOf(lines)} mm of hatching`);
  // The plate's hatching and the block's are square to each other: a shop reads two parts, not one.
  const a = two.views.find((v) => v.id === "a")!;
  /** The block on the sheet (model x 20–40, z 6–26), so a segment in it is the block's hatch. */
  const inBlock = (l: { points: [number, number][] }) => {
    const [x, y] = [(l.points[0]![0] + l.points[1]![0]) / 2, (l.points[0]![1] + l.points[1]![1]) / 2];
    return x > a.at[0] - 10 && x < a.at[0] + 10 && y > a.at[1] - 7 && y < a.at[1] + 13;
  };
  assert.ok(lines.some((l) => angleOf(l) === 45 && !inBlock(l)), "the plate is hatched at 45°");
  assert.ok(lines.some((l) => angleOf(l) === 135 && inBlock(l)), "the block is hatched at 135°");
  // A part inside another: one even–odd outline of both would leave the inner part blank, as if its material were a
  // cavity of the outer one. Each part is hatched, so every point of both is crossed.
  const nested = draw(box("body_0", "shell", [0, 0, 0], [60, 40, 20]), box("body_1", "core", [20, 10, 5], [40, 30, 15]));
  assert.deepEqual(nested.warnings, []);
  const nestedLines = hatchOf(nested);
  assert.ok(Math.abs(lengthOf(nestedLines) - (60 * 20 + 20 * 10) / 3) < 0.08 * ((60 * 20 + 20 * 10) / 3), `${lengthOf(nestedLines)} mm of hatching: the core is hatched too`);
  const n = nested.views.find((v) => v.id === "a")!;
  assert.ok(nestedLines.some((l) => near(l, on(n, [30, 10], [30, 10])) < 2), "the core's material is hatched");
});

test("a section whose plane cuts nothing, and a detail whose circle holds nothing, are named", () => {
  const f = plateFixture();
  // The plane y = 200 lies beyond the plate: nothing is cut, so the view would show the plate whole and no hatching.
  const miss: DrawingViewSpec[] = [{ id: "front", view: "front" }, { id: "a", view: "section", section: { point: [0, 200, 0], normal: [0, 1, 0] } }];
  const empty = renderSheet({ ...f, sheet: onSheet({ views: miss, holeCallouts: false }) });
  assert.deepEqual(empty.warnings, ["view a has no cut face: its cutting plane at [0, 200, 0] with normal [0, 1, 0] crosses no body the section can draw, so nothing is hatched: check its point and normal"]);
  assert.deepEqual(empty.views.map((v) => v.id), ["front", "a"]);
  // A detail whose circle lies in the plate's material, off every edge of its view, is empty too.
  const off: DrawingViewSpec[] = [{ id: "front", view: "front" }, { id: "b", view: "detail", detail: { of: "front", center: [0, 0, 3], radius: 1 } }];
  const gone = renderSheet({ ...f, sheet: onSheet({ views: off, holeCallouts: false }) });
  assert.deepEqual(gone.warnings, ["view b draws nothing: no edge of view front is within 1 mm of [0, 0, 3]: move its centre or enlarge its radius"]);
});

test("a detail enlarges a circle of another view, clipped to it, at twice its scale", () => {
  const f = plateFixture();
  const views: DrawingViewSpec[] = [{ id: "front", view: "front" }, { id: "top", view: "top" }, { id: "b", view: "detail", detail: { of: "top", center: [-25, 0, 6], radius: 6 } }];
  const scene = renderSheet({ ...f, sheet: onSheet({ views }) });
  assert.deepEqual(scene.warnings, []);
  const b = scene.views.find((v) => v.id === "b")!;
  assert.equal(b.scale, 2);
  assert.ok(scene.texts.some((t) => t.view === "b" && t.text === "DETAIL A (2:1)"));
  // Everything it draws is inside its circle (6 mm of the model, 12 on the sheet).
  const lines = scene.lines.filter((l) => l.view === "b");
  for (const l of lines) for (const p of l.points) assert.ok(Math.hypot(p[0] - b.at[0], p[1] - b.at[1]) < 12 + 1e-6);
  // The plate's left edge is 5 from the centre: a chord of 2·√(6² − 5²) = 6.63, 13.27 on the sheet, 10 left of the centre.
  const edge = lines.find((l) => l.kind === "visible" && l.points.every((p) => Math.abs(p[0] - (b.at[0] - 10)) < 1e-6));
  assert.ok(edge && Math.abs(lengthOf([edge]) - 4 * Math.sqrt(11)) < 1e-3, "the left edge, clipped");
  // The Ø4.5 hole 5 right of the centre: its rim at 2:1, and its centre lines.
  assert.ok(lines.some((l) => l.kind === "visible" && l.points.some((p) => Math.abs(Math.hypot(p[0] - (b.at[0] + 10), p[1] - b.at[1]) - 4.5) < 0.05)));
  assert.ok(lines.some((l) => l.kind === "center"));
  // The top view marks the region with a circle and the letter.
  assert.ok(scene.texts.some((t) => t.view === "top" && t.text === "A"));
  assert.ok(scene.lines.some((l) => l.view === "top" && l.kind === "thin"));
  assertOnPaper(scene);
  // A detail of a view the sheet does not have is left out, with the SDKs' sentence. The front view is the only view
  // left, so the plate's holes run along no view of the sheet and it names each one.
  const none = renderSheet({ ...f, sheet: onSheet({ views: [{ id: "front", view: "front" }, { id: "b", view: "detail", detail: { of: "side", center: [0, 0, 0], radius: 5 } }] }) });
  assert.deepEqual(none.warnings, ["view b is a detail of side, which is no view of this sheet", ...frontOnlyHoleWarnings]);
});

test("an angular dimension and a radial dimension picked on an edge are measured on the rebuilt geometry", () => {
  const f = plateFixture();
  const angle = { id: "corner", type: "angularDimension" as const, vertex: { type: "point" as const, at: [-30, -20, 6] as V3 }, a: { type: "point" as const, at: [30, -20, 6] as V3 }, b: { type: "point" as const, at: [0, 20, 6] as V3 } };
  // As the editor's annotations panel makes it: the boss's top rim picked when it was Ø10, its radius then as `value`.
  const rim = { id: "boss-dia", type: "radialDimension" as const, measure: "diameter" as const, center: { type: "topo" as const, ref: { feature: "boss", kind: "edge" as const, signature: { point: [-5, 13, 9] as V3, length: 31.4 } } }, value: 5 };
  const d = { ...f.doc, annotations: [angle, rim] };
  const scene = renderSheet({ ...f, doc: d, sheet: onSheet({}) });
  // Both lie in the XY plane: the top view shows them, the front and right views do not.
  assert.deepEqual(
    scene.dimensions.filter((x) => x.of === "corner" || x.of === "boss-dia").map((x) => [x.view, x.kind, Number(x.value!.toFixed(2)), x.text]),
    [["top", "angular", 53.13, "53.1°"], ["top", "radial", 12, "Ø12"]],
  );
  assert.deepEqual(scene.warnings, []);
  const front = renderSheet({ ...f, doc: d, sheet: onSheet({ views: [{ id: "front", view: "front" }] }) });
  assert.deepEqual(front.warnings, [...frontOnlyHoleWarnings, "dimension corner lies in none of the sheet's views", "dimension boss-dia lies in none of the sheet's views"]);
});

test("a surface finish is drawn as the ISO 1302 symbol on a leader, in one view", () => {
  const finish = (over: Partial<SurfaceFinish> = {}): SurfaceFinish => ({ id: "top-finish", type: "surfaceFinish", anchor: { type: "point", at: [30, 20, 6] }, roughness: 1.6, process: "milled", ...over });
  const scene = (ann: SurfaceFinish) => renderSheet({ sheet: sheet(), doc: doc({ annotations: [ann] }), observation: observed(plate.body), meshes: [plate.mesh] });
  const shown = scene(finish());
  // The finish is recorded once, and drawn in the first view that shows it, not as a bare note in every view.
  assert.deepEqual(shown.dimensions.filter((d) => d.of === "top-finish").map((d) => [d.view, d.kind, d.text]), [["front", "finish", "Ra 1.6 milled"]]);
  assert.deepEqual(shown.texts.filter((t) => t.text === "Ra 1.6" || t.text === "milled").map((t) => t.view), ["front", "front"]);
  assert.ok(!shown.texts.some((t) => t.kind === "note" && t.text === "Ra 1.6 milled"));
  assert.ok(shown.lines.some((l) => l.kind === "arrow" && l.view === "front"), "a leader with its arrow on the surface");
  // The basic symbol is the check; material removal required bars it closed; prohibited adds a circle over it.
  const drawn = (over: Partial<SurfaceFinish>) => scene(finish(over)).lines.filter((l) => l.view === "front" && l.kind === "dimension");
  const basic = drawn({});
  assert.equal(drawn({ requirement: "required" }).length, basic.length + 1);
  const prohibited = drawn({ requirement: "prohibited" });
  assert.equal(prohibited.length, basic.length + 1);
  assert.ok(prohibited.some((l) => l.points.length > 60) && !basic.some((l) => l.points.length > 60));
});

test("the views fit the sheet with everything they draw, and fitScale picks the largest ISO scale that fits", () => {
  // A 60 × 40 × 6 plate with an iso view on A4 at 1:1: the iso view goes right of the projections, and all of it is on the paper.
  const views: DrawingViewSpec[] = [{ id: "front", view: "front" }, { id: "top", view: "top" }, { id: "right", view: "right" }, { id: "iso", view: "iso" }];
  const small = renderSheet({ sheet: onSheet({ size: "A4", views }), doc: doc(), observation: observed(plate.body), meshes: [plate.mesh] });
  assert.deepEqual(small.warnings, []);
  assertOnPaper(small);
  const iso = small.views.find((v) => v.id === "iso")!, front = small.views.find((v) => v.id === "front")!;
  assert.ok(iso.at[0] > front.at[0] + front.width / 2);
  // The kernel's plate with its hole callouts and a section, on A4: the largest scale that fits; the next one up does not.
  const f = plateFixture();
  const input = { ...f, sheet: onSheet({ size: "A4", views: [...views, { id: "a", view: "section", section: { point: [0, 0, 3], normal: [0, 1, 0] } }] }) };
  const s = fitScale(input);
  assert.ok(ISO_SCALES.includes(s));
  const fitted = renderSheet({ ...input, sheet: { ...input.sheet, scale: s } });
  assert.deepEqual(fitted.warnings, []);
  assertOnPaper(fitted);
  const larger = ISO_SCALES[ISO_SCALES.indexOf(s) - 1]!;
  assert.match(renderSheet({ ...input, sheet: { ...input.sheet, scale: larger } }).warnings.join("\n"), /do not fit the A4 sheet/);
  // The audit's sheet (2026-10-15): the kernel's plate, front, top and iso on A4 at 1:1, with its hole table. The table
  // stands on the title block; the iso view goes above it, not off the paper, and 1:1 is the scale that fits.
  const audit = { ...f, sheet: onSheet({ size: "A4", views: [views[0]!, views[1]!, views[3]!] }) };
  const oneToOne = renderSheet(audit);
  assert.deepEqual(oneToOne.warnings, []);
  assertOnPaper(oneToOne);
  assert.equal(fitScale(audit), 1);
  // A view at its own scale keeps it.
  const own ={ ...input, sheet: { ...input.sheet, views: input.sheet.views.map((v) => (v.id === "iso" ? { ...v, scale: 0.5 } : v)) } };
  assert.equal(renderSheet({ ...own, sheet: { ...own.sheet, scale: fitScale(own) } }).views.find((v) => v.id === "iso")!.scale, 0.5);
});

// The golden sheet (fixtures/drawing-holes.3d.tsx, rebuilt on the kernel into drawing-holes.json): every callout comes
// from its hole feature (a pattern's copy too), a recess no feature made from its round edges (arcs, where another cut
// broke its rim; two opposed recesses as two rows), every hole is located from the datum corner, and the edge break is
// a note. UPDATE_GOLDEN=1 writes drawing-holes.svg again; look at it before you commit it.
test("golden: blind holes and a pattern's copy, a far-side counterbore, cut recesses and an edge break, located in a hole table", () => {
  const f = JSON.parse(readFileSync(new URL("./fixtures/drawing-holes.json", import.meta.url), "utf8")) as { doc: ThreeDDocument; observation: DocumentObservation; meshes: SheetMesh[] };
  const scene = renderSheet({ sheet: f.doc.drawings![0]!, ...f });
  assert.deepEqual(scene.warnings, []);
  assert.deepEqual(scene.dimensions.filter((d) => d.kind === "hole" || d.kind === "note").map((d) => [d.view, d.text, d.of]), [
    ["top", "2× Ø5 +0.01/0 ↧6", "seat"],
    ["top", "2× Ø4.5 THRU CBORE Ø8 ↧4 FAR SIDE", "cbore"],
    ["top", "Ø4 THRU CBORE Ø8 ↧3", undefined],
    ["top", "Ø8 ↧3 FAR SIDE", undefined],
    ["top", "Ø14 ↧1", undefined],
    ["top", "Ø10 ↧2 FAR SIDE", undefined],
    ["notes", "BREAK EDGES 0.3 × 45°", "edgebreak"],
  ]);
  // Each hole from the top view's lower left corner (the block runs −30 … 30 by −20 … 20). The web's bore and its
  // far-side pocket are two rows at one place.
  assert.deepEqual(scene.dimensions.filter((d) => d.kind === "location").map((d) => [d.text, d.at]), [
    ["H1", [12, 28]], ["H2", [24, 28]], ["H3", [48, 28]], ["H4", [48, 12]], ["H5", [24, 12]], ["H6", [24, 12]], ["H7", [36, 12]], ["H8", [12, 10]],
  ]);
  assert.ok(["HOLE", "H8", "Ø10 ↧2 FAR SIDE"].every((t) => scene.texts.some((x) => x.text === t)), "the hole table");
  const svg = sheetSvg(scene);
  const golden = new URL("./fixtures/drawing-holes.svg", import.meta.url);
  if (process.env.UPDATE_GOLDEN) writeFileSync(golden, svg);
  assert.equal(svg, readFileSync(golden, "utf8"), "the sheet changed: UPDATE_GOLDEN=1, then look at fixtures/drawing-holes.svg");
  // The DXF and PDF fonts have no depth symbol: they say it in words.
  assert.match(sheetDxf(scene), /CBORE %%c8 x 4 DEEP FAR SIDE/);
  // The broken rims of the two opposed pockets are arcs, and each rim makes half a turn or more: they are the holes'
  // rows above, not rounds, so the sheet calls no radius out.
  assert.ok(!scene.dimensions.some((d) => d.kind === "round"));
});

/** A 60 × 40 × 6 plate with its four plan corners rounded: an arc and a straight at each face, and four uprights. */
function roundedPlate(radius = 5): { body: BodyObservation; mesh: SheetMesh } {
  const hx = 30, hy = 20, top = 6;
  const corners: { c: [number, number]; start: number }[] = [
    { c: [hx - radius, hy - radius], start: 0 },
    { c: [-hx + radius, hy - radius], start: Math.PI / 2 },
    { c: [-hx + radius, -hy + radius], start: Math.PI },
    { c: [hx - radius, -hy + radius], start: (3 * Math.PI) / 2 },
  ];
  const on = (i: number, turn: number): [number, number] => [corners[i]!.c[0] + radius * Math.cos(turn), corners[i]!.c[1] + radius * Math.sin(turn)];
  const edges: BodyObservation["edges"] = [];
  const line = (a: V3, b: V3) => edges.push({ index: edges.length, midpoint: mid(a, b), length: Math.hypot(...sub(b, a)), type: "line", polyline: [...a, ...b] });
  for (const z of [0, top])
    for (let i = 0; i < 4; i++) {
      const next = (i + 1) % 4, turn = corners[i]!.start;
      const start = on(i, turn), end = on(i, turn + Math.PI / 2), after = on(next, corners[next]!.start);
      line([end[0], end[1], z], [after[0], after[1], z]);
      const polyline: number[] = [];
      for (let k = 0; k <= 6; k++) { const [x, y] = on(i, turn + (k / 6) * (Math.PI / 2)); polyline.push(x, y, z); }
      const middle = on(i, turn + Math.PI / 4);
      edges.push({
        index: edges.length, midpoint: [middle[0], middle[1], z], length: (Math.PI * radius) / 2, type: "arc", polyline,
        curve: { type: "arc", center: [corners[i]!.c[0], corners[i]!.c[1], z], normal: [0, 0, 1], radius, start: [start[0], start[1], z], end: [end[0], end[1], z], angle: Math.PI / 2 },
      });
    }
  for (let i = 0; i < 4; i++) { const [x, y] = on(i, corners[i]!.start + Math.PI / 2); line([x, y, 0], [x, y, top]); }
  // The plan's outline, as the mesh goes round it.
  const plan: [number, number][] = [];
  for (let i = 0; i < 4; i++) for (let k = 0; k < 6; k++) plan.push(on(i, corners[i]!.start + (k / 6) * (Math.PI / 2)));
  const P: number[] = [];
  for (const z of [0, top]) for (const [x, y] of plan) P.push(x, y, z);
  const n = plan.length, I: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = i, b = (i + 1) % n, c = n + i, d = n + ((i + 1) % n);
    I.push(a, b, d, a, d, c);
  }
  for (let i = 1; i + 1 < n; i++) I.push(0, i + 1, i, n, n + i, n + i + 1);
  const body: BodyObservation = {
    id: "body_0",
    featureIds: ["plate"],
    bounds: { min: [-hx, -hy, 0], max: [hx, hy, top] },
    mass: { volume: 1, surfaceArea: 1, centerOfMass: [0, 0, top / 2], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
    vertices: [],
    edges,
    faces: [
      { index: 0, center: [0, 0, top], normal: [0, 0, 1], area: 1, type: "plane" },
      { index: 1, center: [0, 0, 0], normal: [0, 0, -1], area: 1, type: "plane" },
    ],
  };
  return { body, mesh: { id: "body_0", positions: P, indices: I } };
}

test("a round is called out with its radius, once for its places, and a round no view shows says so", () => {
  const plate = roundedPlate(5);
  const top = renderSheet({ sheet: sheet({ views: [{ id: "top", view: "top" }] }), doc: doc(), observation: observed(plate.body), meshes: [plate.mesh] });
  // Four plan corners, each rounded R5: one callout, since the four are the same radius. The top face's arcs and the
  // bottom face's under them are one circle in this view, so they are one place each.
  assert.deepEqual(top.dimensions.filter((d) => d.kind === "round").map((d) => [d.view, d.value, d.text]), [["top", 5, "4× R5"]]);
  assert.deepEqual(top.warnings, []);
  // Its leader ends on an arc, with the arrow on the arc, and the text stands inside the view so the sheet still fits.
  const view = top.views.find((v) => v.id === "top")!;
  const corner = [30 - 5 + 5 * Math.SQRT1_2, 20 - 5 + 5 * Math.SQRT1_2];
  const leader = top.lines.filter((l) => l.view === "top" && l.kind === "dimension");
  assert.ok(leader.some((l) => Math.hypot(l.points[1]![0] - (view.at[0] + corner[0]!), l.points[1]![1] - (view.at[1] + corner[1]!)) < 1e-6), "a leader to the arc");
  assert.ok(top.lines.some((l) => l.kind === "arrow" && l.view === "top" && Math.hypot(l.points[0]![0] - (view.at[0] + corner[0]!), l.points[0]![1] - (view.at[1] + corner[1]!)) < 1e-6), "the arrow on the arc");
  const label = top.texts.find((t) => t.text === "4× R5")!;
  for (const c of textCorners(label))
    assert.ok(c[0] >= view.at[0] - view.width / 2 - 1e-6 && c[0] <= view.at[0] + view.width / 2 + 1e-6 && c[1] >= view.at[1] - view.height / 2 - 1e-6 && c[1] <= view.at[1] + view.height / 2 + 1e-6, `the radius leaves its view at ${c}`);
  // A sheet of the three standard views on A4: the rounds are called out in the top view alone (the front and right
  // views see them edge on), and the sheet still holds everything it draws on its paper.
  const three = renderSheet({ sheet: sheet({ size: "A4" }), doc: doc(), observation: observed(plate.body), meshes: [plate.mesh] });
  assert.deepEqual(three.warnings, []);
  assert.deepEqual(three.dimensions.filter((d) => d.kind === "round").map((d) => [d.view, d.text]), [["top", "4× R5"]]);
  assertOnPaper(three);
  // The same plate with a front view and no top view: no view looks along the rounds, so the shop would be told
  // nothing and cut four sharp corners. The sheet says so, and names the view that would show them.
  const front = renderSheet({ sheet: sheet({ views: [{ id: "front", view: "front" }] }), doc: doc(), observation: observed(plate.body), meshes: [plate.mesh] });
  assert.deepEqual(front.dimensions.filter((d) => d.kind === "round"), []);
  assert.deepEqual(front.warnings, ["round R5 on body_0: no view of the sheet shows it, so the sheet gives no radius for it (add a top view)"]);
  // A radius is a dimension: a view told to show no dimensions draws no round either, and the round is not lost silently
  // (it is a dimension the sheet's own setting leaves out, not one no view can show).
  const off = renderSheet({ sheet: sheet({ views: [{ id: "top", view: "top", dimensions: false }] }), doc: doc(), observation: observed(plate.body), meshes: [plate.mesh] });
  assert.deepEqual(off.dimensions.filter((d) => d.kind === "round"), []);
  assert.deepEqual(off.warnings, []);
});

test("a surface finish goes in a view that shows its face, and one no view shows says so", () => {
  // A picked face carries its outward normal: the plate's back face turns away from the front view, whose leader would
  // land on the front face's line. The top view sees the face edge on, so the finish is drawn there.
  const back = { id: "back-finish", type: "surfaceFinish" as const, anchor: { type: "topo" as const, ref: { feature: "plate", kind: "face" as const, signature: { point: [30, 40, 6] as V3, normal: [0, 1, 0] as V3 } } }, roughness: 0.8 };
  const three = renderSheet({ sheet: sheet(), doc: doc({ annotations: [back] }), observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  assert.deepEqual(three.dimensions.filter((d) => d.of === "back-finish").map((d) => [d.view, d.kind]), [["top", "finish"]]);
  assert.deepEqual(three.warnings, []);
  // The front face is seen by the front view, which is the sheet's first: that is where its finish goes.
  const frontFace = { ...back, id: "front-finish", anchor: { type: "topo" as const, ref: { feature: "plate", kind: "face" as const, signature: { point: [30, 0, 3] as V3, normal: [0, -1, 0] as V3 } } } };
  const seen = renderSheet({ sheet: sheet(), doc: doc({ annotations: [frontFace] }), observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  assert.deepEqual(seen.dimensions.filter((d) => d.of === "front-finish").map((d) => d.view), ["front"]);
  // A sheet of the front view alone shows the back face nowhere: the sheet says so instead of pointing the leader at
  // the front face, which a shop would polish.
  const alone = renderSheet({ sheet: sheet({ views: [{ id: "front", view: "front" }] }), doc: doc({ annotations: [back] }), observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  assert.deepEqual(alone.dimensions.filter((d) => d.of === "back-finish"), []);
  assert.ok(alone.warnings.includes("surface finish back-finish is on a face no view of the sheet shows: add the view that looks at it"), alone.warnings.join("\n"));
});

// A hole feature is tagged and tabled only in a view that looks along its axis. One at 45° to every standard view
// (a hole drilled into a chamfer, say) would be left off in silence and a shop would make the part without it, so
// the sheet names it in warnings with its size. Two holes of one feature are one warning: the feature is what is
// missing.
test("a hole at an angle to every standard view is named in warnings with its size, and no row or tag claims it", () => {
  const f = JSON.parse(readFileSync(new URL("./fixtures/drawing-holes.json", import.meta.url), "utf8")) as { doc: ThreeDDocument; observation: DocumentObservation; meshes: SheetMesh[] };
  const angled = (x: number): HoleObservation => ({ feature: "angled", body: f.observation.holes![0]!.body, centres: [[x, 10, 10]], axis: [Math.SQRT1_2, Math.SQRT1_2, 0], diameter: 6.6, through: true, style: "simple" });
  const one = renderSheet({ sheet: f.doc.drawings![0]!, doc: f.doc, observation: { ...f.observation, holes: [...f.observation.holes!, angled(0)] }, meshes: f.meshes });
  assert.deepEqual(one.warnings, ["hole feature angled (Ø6.6 THRU at [0, 10, 10]) lies 45° off every standard view: no view of this sheet looks along it (a section along its axis would call it out)"]);
  // The table is the golden one: the hole added no row, and its centre got no tag.
  assert.deepEqual(one.dimensions.filter((d) => d.kind === "location").map((d) => d.text), ["H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8"]);
  const twice = renderSheet({ sheet: f.doc.drawings![0]!, doc: f.doc, observation: { ...f.observation, holes: [...f.observation.holes!, angled(0), angled(20)] }, meshes: f.meshes });
  assert.deepEqual(twice.warnings, one.warnings, "one warning per feature, not one per hole");
});

// A section that looks along a hole's axis, with its cutting plane through the bore, sees the hole's mouth: it tags,
// locates and sizes the hole like a standard view does, so an angled hole is machined from the sheet. A plane that
// misses the bore draws no hole, so it calls nothing out; the warning stays and it names the hole's size. A hole
// along an axis the sheet draws no view of is a hole off the sheet: it is named too, with the view that would call it out.
test("a section along a hole's axis calls it out, and a hole no view looks along is named with its size", () => {
  const f = JSON.parse(readFileSync(new URL("./fixtures/drawing-holes.json", import.meta.url), "utf8")) as { doc: ThreeDDocument; observation: DocumentObservation; meshes: SheetMesh[] };
  const sheetOf = f.doc.drawings![0]!;
  const axis: V3 = [Math.SQRT1_2, 0, -Math.SQRT1_2];
  const angled = (over: Partial<HoleObservation> = {}): HoleObservation => ({ feature: "angled", body: f.observation.holes![0]!.body, centres: [[-18, 8, 12]], axis, diameter: 6.6, through: true, style: "simple", ...over });
  // The viewer stands on the face the hole opens on (opposite the axis, which points into the material).
  const section = (far = 0) => ({ id: "a", view: "section" as const, section: { point: [-18 + far * Math.SQRT1_2, 8, 12 - far * Math.SQRT1_2] as V3, normal: [-Math.SQRT1_2, 0, Math.SQRT1_2] as V3 } });
  const seen = renderSheet({ sheet: { ...sheetOf, views: [...sheetOf.views, section()] }, doc: f.doc, observation: { ...f.observation, holes: [...f.observation.holes!, angled()] }, meshes: f.meshes });
  assert.deepEqual(seen.warnings, []);
  assert.deepEqual(seen.dimensions.filter((d) => d.of === "angled" && d.kind === "hole").map((d) => [d.view, d.text]), [["a", "Ø6.6 THRU"]]);
  assert.deepEqual(seen.dimensions.filter((d) => d.of === "angled" && d.kind === "location").map((d) => d.view), ["a"]);
  assert.ok(seen.texts.some((t) => t.text === "SECTION A: Ø6.6 THRU"), "the row names the section it is located in");
  // A blind hole 5 deep: a plane 15 mm along the axis from its mouth meets solid material and draws no hole.
  const off = renderSheet({ sheet: { ...sheetOf, views: [...sheetOf.views, section(15)] }, doc: f.doc, observation: { ...f.observation, holes: [...f.observation.holes!, angled({ through: false, depth: 5 })] }, meshes: f.meshes });
  assert.deepEqual(off.warnings, ["hole feature angled (Ø6.6 ↧5 at [-18, 8, 12]) lies 45° off every standard view: no view of this sheet looks along it (a section along its axis would call it out)"]);
  // The golden sheet's holes run along z; a front view alone looks along neither z nor its entry faces.
  const front = renderSheet({ sheet: { ...sheetOf, views: [{ id: "front", view: "front" }] }, doc: f.doc, observation: f.observation, meshes: f.meshes });
  assert.deepEqual(front.warnings, [
    "hole feature seat (Ø5 +0.01/0 ↧6 at [-18, 8, 12]) is not called out: no view of this sheet looks along its axis (a top view would)",
    "hole feature cbore (2 × Ø4.5 THRU CBORE Ø8 ↧4 at [18, 8, 0]) is not called out: no view of this sheet looks along its axis (a bottom view would)",
  ]);
});

test("a sheet of some bodies names them as a check does and draws only the annotations on them", () => {
  // The plate is the "lower platen"; a stack-up dimension runs from the plate's front onto the block behind it.
  const d = doc({
    bodyMeta: { plate: { name: "lower platen", engineering: { partNumber: "PL-1" } } },
    annotations: [
      { id: "plateT", type: "linearDimension", a: { type: "point", at: [60, 40, 0] }, b: { type: "point", at: [60, 40, 6] }, axis: "z" },
      { id: "stack", type: "linearDimension", a: { type: "point", at: [40, 30, -10] }, b: { type: "point", at: [40, 30, 6] }, axis: "z" },
    ],
  });
  for (const bodies of [["lower platen"], ["PL-*"], ["body_0"], ["plate"]]) {
    const scene = renderSheet({ sheet: sheet({ bodies }), doc: d, observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
    assert.deepEqual(scene.warnings, [], bodies[0]);
    assert.deepEqual([...new Set(scene.dimensions.filter((x) => x.kind === "linear").map((x) => x.of))], ["plateT"], bodies[0]);
    assert.equal(scene.title.number, "PL-1");
  }
  const none = renderSheet({ sheet: sheet({ bodies: ["upper platen"] }), doc: d, observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  assert.match(none.warnings[0]!, /^no body is one of upper platen \(a body's id, name or part number, or a feature that made it\)/);
  // A sheet of every body draws both.
  const all = renderSheet({ sheet: sheet(), doc: d, observation: observed(plate.body, block.body), meshes: [plate.mesh, block.mesh] });
  assert.deepEqual([...new Set(all.dimensions.filter((x) => x.kind === "linear").map((x) => x.of))].sort(), ["plateT", "stack"]);
});

test("segments on one line that overlap are merged, whatever ends they were split at", () => {
  // The same edge can be split at different points by two curves (an outline and a silhouette): [0,10] and [5,15]
  // overlap on one line, and a DXF held the shared stretch twice. Merged, the line is one piece, and a hidden
  // piece is drawn only where no visible one covers it (docs/next.md § Drawings).
  const seg = (a: [number, number], b: [number, number], hidden = false) => ({ hidden, points: [a, b] as [number, number][] });
  const tol = 1e-6;
  // Two overlapping splits of one line, both ways round, and a disjoint piece of the same line.
  const merged = dropRepeatedSegments([seg([0, 0], [10, 0]), seg([5, 0], [15, 0]), seg([20, 0], [30, 0]), seg([40, 0], [50, 0])], tol);
  const flat = (ls: { points: [number, number][] }[]) => ls.flatMap((l) => l.points.slice(1).map((p, i) => [[l.points[i]!, p]]));
  assert.deepEqual(merged.map((l) => [l.hidden, l.points]), [
    [false, [[0, 0], [15, 0]]],
    [false, [[20, 0], [30, 0]]],
    [false, [[40, 0], [50, 0]]],
  ], "the shared stretch is drawn once, in either order, and the disjoint pieces stay");
  // A piece is hidden or not as a whole, so hidden pieces merge among themselves only: a hidden stretch that
  // overlaps a visible one is still drawn dashed (the view judged it hidden), but a hidden piece exactly equal to
  // a visible one is gone (a visible one wins).
  const cover = dropRepeatedSegments([seg([0, 0], [10, 0]), seg([5, 0], [15, 0], true)], tol);
  assert.deepEqual(cover.map((l) => [l.hidden, l.points]), [
    [false, [[0, 0], [10, 0]]],
    [true, [[5, 0], [15, 0]]],
  ], "the visible piece and the hidden piece each stay whole; only an exact duplicate is dropped");
  const dup = dropRepeatedSegments([seg([0, 0], [10, 0]), seg([0, 0], [10, 0], true)], tol);
  assert.deepEqual(dup.map((l) => [l.hidden, l.points]), [[false, [[0, 0], [10, 0]]]], "the same two ends hidden under a visible one is not drawn again");
  // The exact duplicate rule still holds: the same two ends twice is one line.
  assert.deepEqual(flat(dropRepeatedSegments([seg([1, 1], [2, 2]), seg([1, 1], [2, 2])], tol)).length, 1);
});

/** A plate with hole features a rebuild calls out: each group is one feature's centres, drilled from the top face. */
function tapped(plate: { body: BodyObservation; mesh: SheetMesh }, groups: { diameter: number; centres: V3[] }[]): DocumentObservation {
  return {
    ...observed(plate.body),
    holes: groups.map((g, i) => ({ feature: `taps${i}`, body: plate.body.id, centres: g.centres, axis: [0, 0, -1] as V3, diameter: g.diameter, through: true, style: "simple" as const })),
  };
}
/** A grid of hole centres on the plate's top face, in rows bottom up, as a pattern's copies are placed. */
const grid = (x0: number, y0: number, cols: number, rows: number, pitch: number): V3[] =>
  Array.from({ length: cols * rows }, (_, i) => [x0 + (i % cols) * pitch, y0 + Math.floor(i / cols) * pitch, 6] as V3);
/** The hole table as the paper shows it: the cells of the row whose tag is `tag`, left to right, in its own block. */
function rowOf(scene: SheetScene, tag: string): string[] {
  const cells = scene.texts.filter((t) => t.view === "holes");
  const at = cells.find((t) => t.text === tag)!;
  return cells.filter((t) => Math.abs(t.at[1] - at.at[1]) < 1e-9 && t.at[0] >= at.at[0] - 2 && t.at[0] < at.at[0] + 49).sort((a, b) => a.at[0] - b.at[0]).map((t) => t.text);
}

test("a hole table that breaks inside a group repeats its callout after the break", () => {
  // 64 equal holes: on A3 at 1:2 the table takes one block a third of the width and 45 rows, so the pattern runs over
  // two blocks on one sheet. The second block's first row carries its group's callout, or a shop could read no size
  // for H46 and the holes after it.
  const big = box("body_0", "plate", [0, 0, 0], [240, 240, 6]);
  const one = renderSheet({
    sheet: sheet({ size: "A3", scale: 0.5, views: [{ id: "top", view: "top" }], overallDimensions: false }),
    doc: doc(),
    observation: tapped(big, [{ diameter: 5, centres: grid(15, 15, 8, 8, 30) }]),
    meshes: [big.mesh],
  });
  assert.deepEqual(one.warnings, []);
  assert.equal(one.texts.filter((t) => t.view === "holes" && t.text === "Ø5 THRU").length, 2, "one callout per block");
  assert.equal(rowOf(one, "H46")[0], "H46");
  assert.match(rowOf(one, "H46").at(-1)!, /^Ø5 THRU$/, "the row after the break repeats the group's callout");
  assert.ok(!rowOf(one, "H45").some((c) => /THRU/.test(c)), "a row inside a group says its callout no more");

  // Two patterns of 20 holes: A4 at 1:2.5 holds 27 rows beside the views, so the rest of the second pattern goes on
  // sheet 2, which repeats the callout of the group it starts inside.
  const plate2 = box("body_0", "plate", [0, 0, 0], [200, 200, 6]);
  const pages = renderSheet({
    sheet: sheet({ size: "A4", scale: 0.4, views: [{ id: "top", view: "top" }], overallDimensions: false }),
    doc: doc(),
    observation: tapped(plate2, [{ diameter: 5, centres: grid(20, 20, 5, 4, 40) }, { diameter: 6, centres: grid(20, 40, 5, 4, 40) }]),
    meshes: [plate2.mesh],
  });
  assert.deepEqual(pages.warnings, []);
  assert.equal(pages.continued?.length, 1);
  const second = pages.continued![0]!;
  const firstTag = second.texts.filter((t) => t.view === "holes" && /^H\d+$/.test(t.text)).sort((a, b) => b.at[1] - a.at[1] || a.at[0] - b.at[0])[0]!;
  assert.equal(firstTag.text, "H28");
  assert.equal(rowOf(second, "H28").at(-1), "Ø5 THRU", "sheet 2 calls out the size of the holes listed on it");
});

test("a hole feature no view looks along is named, so the sheet does not lose it in silence", () => {
  const plate = box("body_0", "plate", [0, 0, 0], [60, 40, 6]);
  const one = (axis: V3, through = true) => [
    { feature: "taps", body: "body_0", centres: [[30, 20, 6] as V3], axis, diameter: 5, through, style: "simple" as const },
  ];
  const draw = (views: DrawingViewSpec[], holes: ReturnType<typeof one>, meshes: SheetMesh[] = [plate.mesh]) =>
    renderSheet({ sheet: sheet({ views, overallDimensions: false }), doc: doc(), observation: { ...observed(plate.body), holes }, meshes });
  const three: DrawingViewSpec[] = [{ id: "front", view: "front" }, { id: "top", view: "top" }, { id: "right", view: "right" }];
  // The top view looks down the hole: it is called out where it is and the sheet says nothing.
  assert.deepEqual(draw(three, one([0, 0, -1])).warnings, []);
  // A sheet of the front and right views only has no view looking down it: the hole table cannot locate it.
  const noTop = draw(three.slice(0, 1).concat(three[2]!), one([0, 0, -1]));
  assert.deepEqual(noTop.warnings, [
    "hole feature taps (Ø5 THRU at [30, 20, 6]) is not called out: no view of this sheet looks along its axis (a top view would)",
  ]);
  assert.deepEqual(noTop.dimensions.filter((d) => d.kind === "hole"), []);
  // A hole drilled at 45° is off every view of the sheet, so it is named once, for its feature (2 copies).
  const tilted = [{ ...one([0, Math.SQRT1_2, -Math.SQRT1_2])[0]!, centres: [[20, 20, 6], [40, 20, 6]] as V3[] }];
  assert.deepEqual(draw(three, tilted).warnings, [
    "hole feature taps (2 × Ø5 THRU at [20, 20, 6]) lies 45° off every standard view: no view of this sheet looks along it (a section along its axis would call it out)",
  ]);
  // A body with no mesh still gets its hole features called out (only a recess no feature made needs the mesh).
  const noMesh = draw(three, one([0, 0, -1]), []);
  assert.match(noMesh.warnings[0]!, /^a body has no mesh: .*a round recess no hole feature made is not called out$/);
  assert.deepEqual(noMesh.dimensions.filter((d) => d.kind === "hole").map((d) => d.text), ["Ø5 THRU"]);
  // The kernel's own plate (fixtures/drawing-plate.json): a sheet of its front and right views only loses both of its
  // hole features, and says so for each, from the rebuild rather than from a body built here.
  const f = plateFixture();
  const real = renderSheet({ sheet: onSheet({ views: [{ id: "front", view: "front" }, { id: "right", view: "right" }] }), ...f });
  assert.deepEqual(real.warnings, [
    "hole feature hole1 (Ø4.5 THRU CBORE Ø8 ↧4.4 (M4 normal fit) at [0, 0, 6]) is not called out: no view of this sheet looks along its axis (a top view would)",
    "hole feature hole2 (2 × Ø4.5 THRU (M4 normal fit) at [-20, 0, 6]) is not called out: no view of this sheet looks along its axis (a top view would)",
  ]);
});

test("a view that shows no dimensions still tags its holes, so every table row points at a mark", () => {
  const plate = box("body_0", "plate", [0, 0, 0], [60, 40, 6]);
  const holes = [{ feature: "taps", body: "body_0", centres: [[30, 20, 6], [10, 10, 6]] as V3[], axis: [0, 0, -1] as V3, diameter: 5, through: true, style: "simple" as const }];
  const scene = renderSheet({
    sheet: sheet({ views: [{ id: "front", view: "front" }, { id: "top", view: "top", dimensions: false }] }),
    doc: doc(),
    observation: { ...observed(plate.body), holes },
    meshes: [plate.mesh],
  });
  assert.deepEqual(scene.warnings, []);
  // The top view draws no dimension and no overall size, but its holes have their tags, their centre lines and the datum.
  assert.deepEqual(scene.dimensions.filter((d) => d.view === "top" && (d.kind === "overall" || d.kind === "linear")), []);
  assert.deepEqual(scene.texts.filter((t) => t.view === "top" && /^H\d+$/.test(t.text)).map((t) => t.text), ["H1", "H2"]);
  assert.ok(scene.texts.some((t) => t.view === "top" && t.text === "0,0"));
  assert.equal(scene.lines.filter((l) => l.view === "top" && l.kind === "center").length, 4);
  // Each tag the table lists is on the view the table says it is: H1 and H2 name the two holes.
  assert.deepEqual(scene.dimensions.filter((d) => d.kind === "location").map((d) => d.text), ["H1", "H2"]);
});

test("hole tags never overlap or cover a hole, and a pattern too tight for them says so", () => {
  const plate = box("body_0", "plate", [0, 0, 0], [120, 120, 6]);
  const drawn = (centres: V3[]) =>
    renderSheet({ sheet: sheet({ size: "A2", views: [{ id: "top", view: "top" }] }), doc: doc(), observation: tapped(plate, [{ diameter: 3, centres }]), meshes: [plate.mesh] });
  const overlap = (a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const boxOf = (t: SheetScene["texts"][number]) => {
    const c = textCorners(t);
    return { x0: Math.min(...c.map((p) => p[0])), x1: Math.max(...c.map((p) => p[0])), y0: Math.min(...c.map((p) => p[1])), y1: Math.max(...c.map((p) => p[1])) };
  };
  /** A hole's place on the sheet: the view stands at `at`, and its outline is the plate, 120 mm across at 1:1. */
  const holeBox = (scene: SheetScene, centre: V3) => {
    const view = scene.views.find((v) => v.id === "top")!;
    const x = view.at[0] - view.width / 2 + centre[0] * view.scale, y = view.at[1] - view.height / 2 + centre[1] * view.scale;
    return { x0: x - 1.5 * view.scale, x1: x + 1.5 * view.scale, y0: y - 1.5 * view.scale, y1: y + 1.5 * view.scale };
  };
  // 121 holes at 10 mm pitch: every tag has room beside its hole.
  const centres = grid(10, 10, 11, 11, 10);
  const roomy = drawn(centres);
  assert.deepEqual(roomy.warnings, []);
  const tags = roomy.texts.filter((t) => t.view === "top" && /^H\d+$/.test(t.text));
  assert.equal(tags.length, centres.length);
  const boxes = tags.map(boxOf);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(boxes[i]!, boxes[j]!), `tags ${tags[i]!.text} and ${tags[j]!.text} overlap`);
  for (const centre of centres) assert.ok(!boxes.some((b) => overlap(b, holeBox(roomy, centre))), `a tag covers the hole at ${centre}`);
  // 441 holes at 5 mm pitch leave no room for a tag beside each: the tag is drawn where it must be, and the sheet says
  // what it covers instead of drawing it silently.
  const tight = drawn(grid(10, 10, 21, 21, 5));
  assert.equal(tight.warnings.length, 1);
  assert.match(tight.warnings[0]!, /^hole tag H\d+ (covers a hole|and H\d+ overlap) on the top view: this scale leaves no room for a tag beside every hole$/);
});
