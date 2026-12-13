import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { importKicad } from "./kicad-import";
import { exportKicadPcb } from "./kicad-export";
import { boardParams, readParts } from "./circuit";
import { projectBoard } from "../lib/model/board-view";
import { child, head, serialize, node, atom, parse, childrenOf, strOf, type SList } from "../lib/core/sexpr";
import { reopenEda } from "./reopen.test-util";

import { literals } from "@commandagi/document/graph";
/** The board's KiCad text, read back through the importer: the one door KiCad text comes in by. */
const reread = (text: string) => projectBoard(importKicad({ pcbText: text }).graph);

const PCB = `(kicad_pcb (version 20240108) (generator pcbnew)
 (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (44 "Edge.Cuts" user))
 (gr_line (start 0 0) (end 20 0) (stroke (width 0.13) (type dash)) (layer "Edge.Cuts") (uuid edge) (future_flag yes))
 (gr_arc (start 20 0) (mid 21 1) (end 20 2) (stroke (width 0.17) (type default)) (layer "Edge.Cuts") (uuid arc))
 (gr_text "BOARD" (at 5 8 30) (layer "F.SilkS") (effects (font (size 1.4 1.1) (thickness 0.2) bold) (justify left)) (uuid legend))
 (footprint "Test:Package" (layer "F.Cu") (at 10 20 0) (uuid package)
  (property "Reference" "U1") (property "Value" "part")
  (fp_rect (start -2 -1) (end 2 1) (stroke (width 0.25) (type default)) (fill solid) (layer "F.SilkS") (uuid box))
  (fp_circle (center 3 0) (end 4 0) (stroke (width 0.12) (type default)) (fill none) (layer "F.SilkS") (uuid circle))
  (fp_text user "LOCAL" (at 1 2 15) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))) (uuid text)))
)`;

test("board and footprint graphic geometry is native and survives edits, movement and exchange extras", () => {
  const graph = importKicad({ pcbText: PCB }).graph;
  const board = boardParams(graph)!;
  const part = readParts(graph)[0]!;
  assert.ok(
    board.boardArtwork,
    "import must produce native graphics rather than only carried forms",
  );
  assert.ok(part.params.boardArtwork);
  assert.ok(!(board.foreign ?? []).some((f) => head(f)?.startsWith("gr_")));
  assert.ok(!(part.params.foreign ?? []).some((f) => head(f)?.startsWith("fp_")));
  const restored = reopenEda(graph);
  const native = boardParams(restored)!.boardArtwork!;
  native.graphics[0]!.points[1]!.x = 25;
  native.texts[0]!.text = "EDITED";
  const view = projectBoard(restored);
  view.setFootprintPlacement(part.node.id, 30, 40, 45);
  const rect = view.footprintGraphics().find((g) => g.id.endsWith("box"))!;
  assert.equal(rect.kind, "poly", "rotated rectangle must retain four corners");
  const s = Math.SQRT1_2;
  for (const [x, y] of [
    [-2, -1],
    [2, -1],
    [2, 1],
    [-2, 1],
  ])
    assert.ok(
      rect.points.some(
        (p) => Math.hypot(p.x - (30 + x! * s + y! * s), p.y - (40 - x! * s + y! * s)) < 1e-9,
      ),
    );
  assert.ok(view.texts().some((t) => t.text === "LOCAL" && Math.abs(t.rot - 60) < 1e-9));
  const text = exportKicadPcb(view.graph)!;
  const parsed = reread(text);
  assert.equal(parsed.graphics()[0]!.points[1]!.x, 25);
  assert.equal(parsed.texts()[0]!.text, "EDITED");
  assert.ok(text.includes("future_flag"));
  const legend = parse(text).items.find((n) => head(n) === "gr_text")!;
  const effects = child(legend, "effects")!;
  assert.ok(serialize(effects).includes("bold"));
  assert.ok(serialize(effects).includes("justify left"));
  const again = projectBoard(importKicad({ pcbText: text }).graph);
  assert.deepEqual(again.graphics(), view.graphics());
  assert.deepEqual(again.footprintGraphics(), view.footprintGraphics());
});

test("a footprint text box is carried, turns with its part and survives the round trip", () => {
  const textbox = `(fp_text_box "MULTILINE\\nLABEL" (at -3 -3) (size 8 4) (start -3 -3) (stroke (width 0.2) (type default))
   (fill none) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.2) bold) (justify left top)) (uuid textbox))`;
  const { graph } = importKicad({ pcbText: PCB.replace("(fp_text user \"LOCAL\"", `${textbox}\n  (fp_text user "LOCAL"`) });
  const part = readParts(graph)[0]!;
  const carried = (part.params.foreign ?? []).find((f) => head(f) === "fp_text_box") as SList | undefined;
  assert.ok(carried, "the import carries a form with no native model, never drops it");
  const view = projectBoard(graph);
  view.setFootprintPlacement(part.node.id, 30, 40, 45);
  const turned = exportKicadPcb(view.graph)!;
  const turnedBox = childrenOf(parse(turned).items.find((n) => head(n) === "footprint") as SList, "fp_text_box")[0]!;
  assert.ok(serialize(turnedBox).includes("(at -3 -3)"), "the carried form stays in the footprint's frame");
  const rereadBox = readParts(importKicad({ pcbText: turned }).graph)[0]!.params.foreign!.find((f) => head(f) === "fp_text_box")!;
  assert.equal(serialize(rereadBox), serialize(carried!), "the round trip changes nothing a view edit does not");
});

/**
 * Graphic primitives the raw KiCad text states, counted from its own forms: no importer involved. An
 * aligned dimension draws three lines: the dimension line and its two extension lines.
 */
function primitiveCounts(text: string): { board: number; footprint: number } {
  const kinds = ["line", "arc", "circle", "rect", "poly"];
  const root = parse(text) as SList;
  const dimensions = childrenOf(root, "dimension").filter(
    (d) => strOf(child(d, "type")?.items[1]) === "aligned",
  ).length;
  const board =
    root.items.filter((n) => kinds.some((k) => head(n) === `gr_${k}`)).length + 3 * dimensions;
  const footprint = childrenOf(root, "footprint")
    .flatMap((fp) => fp.items)
    .filter((n) => kinds.some((k) => head(n) === `fp_${k}`)).length;
  return { board, footprint };
}

test("the real board projects the same primitive counts after native save and export", () => {
  const pcbText = readFileSync(
    new URL("./__fixtures__/interf_u.kicad_pcb", import.meta.url),
    "utf8",
  );
  const stated = primitiveCounts(pcbText);
  const graph = reopenEda(importKicad({ pcbText }).graph);
  const view = projectBoard(graph);
  assert.equal(view.graphics().length, stated.board);
  assert.equal(view.footprintGraphics().length, stated.footprint);
  assert.ok(view.footprintGraphics().length > 50);
  assert.deepEqual(primitiveCounts(exportKicadPcb(graph)!), stated);
});

test("old container graphics normalize only at decode and conflicting representations refuse", () => {
  const graph = importKicad({ pcbText: PCB }).graph;
  const params = graph.nodes.board!.inputs;
  const forms = parse(PCB).items.filter((n) => head(n)?.startsWith("gr_"));
  params.foreign = structuredClone(forms);
  assert.throws(() => reopenEda(graph), /both native board artwork/);
  delete params.boardArtwork;
  assert.throws(() => projectBoard(graph), /unnormalized/);
  assert.throws(() => exportKicadPcb(graph), /unnormalized/);
  const normalized = reopenEda(graph);
  assert.equal(boardParams(normalized)!.boardArtwork!.graphics.length, 2);
  assert.equal((boardParams(normalized)!.foreign ?? []).length, 0);
  assert.equal(
    projectBoard(normalized)
      .texts()
      .filter((t) => t.text === "BOARD").length,
    1,
  );
  assert.deepEqual(
    reopenEda(normalized),
    normalized,
    "normalization is idempotent",
  );
});

test("the PCB editor's line and text gestures save native values in the document", () => {
  const graph = importKicad({ pcbText: PCB }).graph;
  const editor = projectBoard(graph);
  editor.addGraphicLine(
    [
      { x: 2, y: 3 },
      { x: 4, y: 5 },
    ],
    0.2,
    "F.SilkS",
  );
  editor.addGraphicText("AUTHORED", { x: 6, y: 7 }, "F.SilkS", 1.3, 0.2);
  const saved = reopenEda(editor.graph);
  const artwork = boardParams(saved)!.boardArtwork!;
  assert.ok(
    artwork.graphics.some((g) => g.kind === "line" && g.layer === "F.SilkS" && g.points[0].x === 2),
  );
  assert.ok(artwork.texts.some((t) => t.text === "AUTHORED" && t.at.x === 6));
  assert.equal(
    projectBoard(saved)
      .texts()
      .filter((t) => t.text === "AUTHORED").length,
    1,
  );
});

test("exchange extras cannot override native geometry in render, export or decode", () => {
  const graph = importKicad({ pcbText: PCB }).graph;
  boardParams(graph)!.boardArtwork!.graphics[0]!.exchangeExtras!.push(
    node("start", atom(99), atom(99)),
  );
  assert.throws(() => projectBoard(graph), /hides native artwork fields/);
  assert.throws(() => exportKicadPcb(graph), /hides native artwork fields/);
  assert.throws(() => reopenEda(graph), /hides native artwork fields/);
});

test("a second nested font cannot smuggle old sizes past native text authority", () => {
  const graph = importKicad({ pcbText: PCB }).graph;
  boardParams(graph)!.boardArtwork!.texts[0]!.exchangeExtras!.push(
    node("effects", node("font"), node("font", node("size", atom(99), atom(99)))),
  );
  assert.throws(() => exportKicadPcb(graph), /hides native artwork fields/);
  assert.throws(() => reopenEda(graph), /hides native artwork fields/);
});

test("footprint reference and value legends bind to the part instead of copying stale strings", () => {
  const pcbText = PCB.replace(
    '(property "Reference" "U1")',
    `(property "Reference" "U1")
  (fp_text reference "U1" (at 0 0) (layer "F.SilkS") (effects (font (size 1 1))))
  (fp_text value "part" (at 0 2) (layer "F.SilkS") (effects (font (size 1 1))))`,
  );
  const graph = importKicad({ pcbText }).graph;
  const part = readParts(graph)[0]!;
  const params = graph.nodes[part.node.id]!.inputs;
  params.ref = "U7";
  params.value = "NEW VALUE";
  const reference = part.params.boardArtwork!.texts.find((t) => t.field === "reference")!;
  assert.ok(reference);
  assert.equal(reference.text, undefined, "the old reference is not a second native authority");
  const view = projectBoard(graph);
  assert.ok(view.texts().some((t) => t.kind === "reference" && t.text === "U7"));
  assert.ok(view.texts().some((t) => t.kind === "value" && t.text === "NEW VALUE"));
  const exported = reread(exportKicadPcb(graph)!);
  assert.ok(exported.texts().some((t) => t.kind === "reference" && t.text === "U7"));
  assert.ok(exported.texts().some((t) => t.kind === "value" && t.text === "NEW VALUE"));
});

test("invalid native geometry and conflicting field text refuse before producing an exchange document", () => {
  const graph = importKicad({ pcbText: PCB }).graph;
  boardParams(graph)!.boardArtwork!.graphics[0]!.points[0].x = Number.NaN;
  assert.throws(() => exportKicadPcb(graph), /invalid native graphic geometry/);
  const clean = importKicad({ pcbText: PCB }).graph;
  Object.assign(readParts(clean)[0]!.params.boardArtwork!.texts[0]!, {
    field: "reference",
    text: "STALE",
  });
  assert.throws(() => projectBoard(clean), /invalid native text or field authority/);
});

test("a text exchange tag is not accepted as a native geometric primitive", () => {
  const graph = importKicad({ pcbText: PCB }).graph;
  Object.assign(boardParams(graph)!.boardArtwork!.graphics[0]!, { kind: "text" });
  assert.throws(() => exportKicadPcb(graph), /invalid native graphic geometry/);
  assert.throws(
    () => reopenEda(graph),
    /invalid native graphic geometry/,
  );
});

const DIMENSION = `(dimension (type aligned) (layer "Dwgs.User") (uuid "dim") (pts (xy 0 0) (xy 3 4)) (height 2)
  (gr_text "5.0000 mm" (at 0 0 0) (layer "Dwgs.User") (effects (font (size 1.2 1.2) (thickness 0.18))))
  (format (prefix "") (suffix "") (units 3) (units_format 1) (precision 4))
  (style (thickness 0.18) (arrow_length 1.27) (text_position_mode 0) (extension_height 0.58642) (extension_offset 0) keep_text_aligned))`;

test("an aligned dimension is native: it imports, renders its measured length and exports to KiCad", () => {
  const pcb = PCB.replace(/\)$/, `${DIMENSION})`);
  const graph = importKicad({ pcbText: pcb }).graph;
  const dims = boardParams(graph)!.boardArtwork!.dimensions!;
  assert.equal(dims.length, 1);
  assert.deepEqual(dims[0]!.points, [{ x: 0, y: 0 }, { x: 3, y: 4 }]);
  assert.equal(dims[0]!.height, 2);
  assert.equal(dims[0]!.widthMm, 0.18);
  assert.equal(dims[0]!.textSize, 1.2);
  assert.ok(!(boardParams(graph)!.foreign ?? []).some((f) => head(f) === "dimension"));
  assert.ok(projectBoard(graph).texts().some((t) => t.text === "5.0000 mm"));
  // The length is derived from the points, so moving a point changes the text with no second edit.
  const moved = projectBoard(structuredClone(graph));
  const edited = structuredClone(boardParams(moved.graph)!.boardArtwork!);
  edited.dimensions![0]!.points = [{ x: 0, y: 0 }, { x: 6, y: 8 }];
  moved.graph.nodes.board!.inputs.boardArtwork = edited;
  moved.setGraph(moved.graph);
  assert.ok(moved.texts().some((t) => t.text === "10.0000 mm"));
  const text = exportKicadPcb(graph)!;
  const form = parse(text).items.find((n) => head(n) === "dimension") as SList;
  const flat = (n: SList) => serialize(n).replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
  assert.equal(flat(child(form, "pts")!), "(pts (xy 0 0) (xy 3 4))");
  assert.ok(flat(child(form, "style")!).includes("(thickness 0.18)"));
  assert.deepEqual(boardParams(importKicad({ pcbText: text }).graph)!.boardArtwork!.dimensions, dims);
});

test("a dimension the PCB editor adds saves natively, and an unnormalized stored one converts on read", () => {
  const board = projectBoard(importKicad({ pcbText: PCB }).graph);
  const id = board.addDimension({ x: 1, y: 1 }, { x: 1, y: 4 }, "Dwgs.User");
  assert.ok(board.texts().some((t) => t.id === `${id}#text` && t.text === "3.0000 mm"));
  assert.ok(board.removeElement(`${id}#text`), "any piece of a dimension removes it");
  assert.equal(boardParams(board.graph)!.boardArtwork!.dimensions!.length, 0);
  const stored = importKicad({ pcbText: PCB }).graph;
  stored.nodes.board!.inputs.foreign = [parse(DIMENSION) as SList];
  assert.throws(() => projectBoard(stored), /unnormalized dimension/);
  const read = reopenEda(stored);
  assert.equal(boardParams(read)!.boardArtwork!.dimensions!.length, 1);
  assert.equal((boardParams(read)!.foreign ?? []).length, 0);
});

// OptoTap (VoronDesign/Voron-Tap, GPL-3.0): the photosensor's U1 footprint, as KiCad 7+ writes a solder-mask
// polygon whose outline mixes `(arc …)` segments with straight joins. Both boards were refused as an
// "invalid native graphic geometry" (an empty polygon).
for (const version of ["v1", "v2"]) {
  test(`OptoTap ${version}: a polygon with arc segments keeps its arcs through import, the view and export`, () => {
    const text = readFileSync(
      new URL(`../../../../../tests/workbench/fixtures/kicad/optotap-${version}-polygon-arcs.kicad_pcb`, import.meta.url),
      "utf8",
    );
    const graph = importKicad({ pcbText: text }).graph;
    const part = readParts(graph)[0]!;
    const polys = (root: SList) =>
      (root.items.find((n) => head(n) === "footprint") as SList).items.filter((n) => head(n) === "fp_poly") as SList[];
    const segments = (f: SList) => child(f, "pts")!.items.slice(1) as SList[];
    const arcPolys = polys(parse(text)).filter((f) => segments(f).some((i) => head(i) === "arc"));
    assert.ok(arcPolys.length > 0);
    const native = part.params.boardArtwork!.graphics.filter((g) => g.kind === "poly" && g.arcStarts);
    assert.equal(native.length, arcPolys.length);

    // Each arc is its start, mid and end, in the source's order.
    const first = native[0]!;
    const items = segments(arcPolys[0]!);
    assert.equal(first.arcStarts!.length, items.filter((i) => head(i) === "arc").length);
    assert.equal(first.points.length, items.reduce((n, i) => n + (head(i) === "arc" ? 3 : 1), 0));
    const arcPoint = (item: SList, name: string) => ({
      x: Number(strOf(child(item, name)!.items[1] as never)),
      y: Number(strOf(child(item, name)!.items[2] as never)),
    });
    const a0 = items.find((i) => head(i) === "arc")!;
    const s0 = first.arcStarts![0]!;
    assert.deepEqual(first.points.slice(s0, s0 + 3), ["start", "mid", "end"].map((k) => arcPoint(a0, k)));

    // The view walks each arc into chords, so DRC and the renderer see one closed outline.
    const drawn = projectBoard(graph).footprintGraphics().filter((g) => g.kind === "poly" && g.id.endsWith(first.id));
    assert.equal(drawn.length, 1);
    assert.ok(drawn[0]!.points.length > first.points.length);
    assert.ok(drawn[0]!.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));

    // The exchange writes back the arcs it read, and keeps the straight polygons straight.
    const written = polys(parse(exportKicadPcb(graph)!));
    const arcsOf = (forms: SList[]) =>
      forms.flatMap((f) => segments(f).filter((i) => head(i) === "arc").map((a) => ["start", "mid", "end"].map((k) => arcPoint(a, k))));
    assert.deepEqual(arcsOf(written), arcsOf(arcPolys));
    const straight = (forms: SList[]) => forms.filter((f) => segments(f).every((i) => head(i) === "xy")).length;
    assert.equal(straight(written), straight(polys(parse(text))));
  });
}

test("a polygon segment that is not xy, pt or arc is refused by its token", () => {
  const text = `(kicad_pcb (version 20221018) (generator pcbnew) (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (44 "Edge.Cuts" user))
 (gr_poly (pts (xy 0 0) (bezier (xy 1 0) (xy 2 1)) (xy 3 3)) (layer "F.SilkS") (width 0.1) (fill none) (tstamp aa)))`;
  assert.throws(() => importKicad({ pcbText: text }), /\(bezier …\)/);
});

// OptoTap v1's two mounting holes are `(footprint "" locked …)`: KiCad allows an empty footprint name.
test("a footprint with an empty name exports with its empty name, and no name is invented", () => {
  const text = `(kicad_pcb (version 20221018) (generator pcbnew) (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
 (footprint "" locked (layer "F.Cu") (tstamp 11111111-1111-1111-1111-111111111111) (at 10 12)
  (attr board_only exclude_from_pos_files exclude_from_bom)
  (fp_text reference "REF**" (at 0 -3) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))) (tstamp 22222222-2222-2222-2222-222222222222))
  (pad "" thru_hole circle (at 0 0) (size 3.2 3.2) (drill 2.2) (layers "*.Cu" "*.Mask") (tstamp 33333333-3333-3333-3333-333333333333))))`;
  const graph = importKicad({ pcbText: text }).graph;
  const out = exportKicadPcb(graph)!;
  const fps = childrenOf(parse(out) as SList, "footprint");
  assert.equal(fps.length, 1);
  assert.equal(strOf(fps[0]!.items[1] as never), "");
  assert.equal(serialize(parse(exportKicadPcb(importKicad({ pcbText: out }).graph)!)), serialize(parse(out)));
});

const LOCKED_BOARD = (word: string) => `(kicad_pcb (version 20221018) (generator pcbnew) (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
 (footprint "MountingHole:MountingHole_3.2mm" ${word} (layer "F.Cu") (tstamp 11111111-1111-1111-1111-111111111111) (at 10 12)
  (fp_text reference "H1" (at 0 -3) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))) (tstamp 22222222-2222-2222-2222-222222222222))
  (pad "" thru_hole circle (at 0 0) (size 3.2 3.2) (drill 2.2) (layers "*.Cu" "*.Mask") (tstamp 33333333-3333-3333-3333-333333333333)))
 (footprint "MountingHole:MountingHole_3.2mm" (layer "F.Cu") (tstamp 44444444-4444-4444-4444-444444444444) (at 30 12)
  (fp_text reference "H2" (at 0 -3) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))) (tstamp 55555555-5555-5555-5555-555555555555))
  (pad "" thru_hole circle (at 0 0) (size 3.2 3.2) (drill 2.2) (layers "*.Cu" "*.Mask") (tstamp 66666666-6666-6666-6666-666666666666))))`;

// The bare word is KiCad 7's, `(locked yes)` KiCad 9's. A footprint that was locked is locked on export, and only it.
for (const word of ["locked", "(locked yes)"]) {
  test(`a locked footprint (${word}) is still locked when exported, and an unlocked one is not`, () => {
    const out = exportKicadPcb(importKicad({ pcbText: LOCKED_BOARD(word) }).graph)!;
    const isLocked = (ref: string) =>
      childrenOf(parse(out) as SList, "footprint")
        .find((f) => serialize(f).includes(`"${ref}"`))!
        .items.some((x) => !("items" in x) && x.v === "locked");
    assert.equal(isLocked("H1"), true);
    assert.equal(isLocked("H2"), false);
    assert.equal(serialize(parse(exportKicadPcb(importKicad({ pcbText: out }).graph)!)), serialize(parse(out)));
  });
}
