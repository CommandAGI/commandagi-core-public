// THE SILKSCREEN PASS AND THE CHECK (docs/eda-layout.md § silkscreen): the pass moves each reference text — and a value
// text on a silkscreen layer — off copper, off silkscreen, off another text and onto the board; the check names exactly
// what the pass would move and clears once it has; and the pass's reach is the 6 mm band around a part, on a 0.25 mm
// grid, with a reference also turned a quarter when no upright place fits.
//
// KiCad's silk checks refereed this rule before it was a check of ours: on one placement of the benchmark KiCad reported
// 59 silk warnings while our `check layout` said nothing (2026-10-22), so a board our checks passed could still be one
// KiCad refused.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/layout/silk.test.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { buildCircuit, type EdaPartParams } from "../../model/circuit";
import { openCodeDocument, writeBackCode } from "../../model/code-document";
import { edaOperation } from "../../operations";
import { DocumentBoard } from "../model/board-view";
import { placeReferences, textFaults } from "./silk";

const GRID = { x0: 6, y0: 6, dx: 3.2, dy: 2.6, nx: 9, ny: 8, width: 40, height: 30 };
const points = Array.from({ length: GRID.nx * GRID.ny }, (_, i) => ({
  x: Math.round((GRID.x0 + (i % GRID.nx) * GRID.dx) * 1e4) / 1e4,
  y: Math.round((GRID.y0 + Math.floor(i / GRID.nx) * GRID.dy) * 1e4) / 1e4,
}));
const SCH = `export default () => (\n  <group name="Crowd">\n${points
  .map((_, i) => `    <resistor name="R${i + 1}" resistance="1k" schX={10} schY={10} />`)
  .join("\n")}\n  </group>\n);\n`;
const SOURCE = `export default () => (
  <board schematic="Crowd.sch.tsx" width={${GRID.width}} height={${GRID.height}} core={1.5} copper={0.035}>
${points.map((p, i) => `    <component name="R${i + 1}" footprint="smd-0805" pcbX={${p.x}} pcbY={${p.y}} />`).join("\n")}
  </board>
);
`;
const crowdDeps = { read: async (p: string) => (p === "Crowd.sch.tsx" ? SCH : null), run: async (p: string, text: string, inputs: Record<string, unknown> = {}) => runCodeSource({ path: p, source: text, inputs }).graph as OpGraph };

test("a reference in a crowd moves wherever a free place exists within 6 mm, and only where none exists does it stay", async () => {
  const doc = await openCodeDocument("Crowd.pcb.tsx", SOURCE, crowdDeps);
  const before = new Set(textFaults(doc.graph).map((f) => f.ref));
  assert.equal(before.size, 63, "most of the 72 references are over a neighbour's pads before the pass");
  const placed = placeReferences(doc.graph);
  // These fifteen have no free place within 6 mm of their part, between the rows or beside them: they stay, named.
  // With two references kept 0.5 mm apart (TEXT_GAP: "C3 R11", not "C3R11"), R58 and R68 find no place either: their
  // neighbours' texts moved beside them in the first pass, and the second pass has nowhere left for them.
  assert.deepEqual(placed.stuck, ["R21", "R22", "R23", "R24", "R25", "R30", "R31", "R32", "R33", "R34", "R39", "R40", "R41", "R42", "R43", "R58", "R68"]);
  // R20 and R29 have a free place that none of the rings' eight places a ring samples: the band's search takes it.
  assert.deepEqual(placed.moved.map((m) => m.ref).filter((r) => r === "R20" || r === "R29"), ["R20", "R29"]);
  // Every reference still at fault is one the pass said it could not move; every one it moved is clean.
  assert.deepEqual([...new Set(textFaults(placed.graph).map((f) => f.ref))].sort(), [...placed.stuck].sort());
});

/**
 * A board 3.45 mm wide with a chip on it, a slot between two connectors: an upright reference of four characters
 * (3.55 mm wide) fits nowhere on it, and the same text turned a quarter (1.15 mm across, 3.55 mm along) fits above or
 * below the chip. The microfab axis node's C14 and R10 are this shape of a failure: a reference no upright place
 * takes.
 */
function slotBoard(width = 3.45): OpGraph {
  const chip: EdaPartParams = {
    ref: "R101",
    footprint: "Test:Part",
    placement: { x: width / 2, y: 6, rot: 0, side: "top" },
    boardArtwork: {
      graphics: [],
      texts: [{ id: "reference", kind: "reference", field: "reference", at: { x: width / 2, y: 6 }, rot: 0, layer: "F.SilkS", size: 1, sizeX: 1, thickness: 0.15 }],
    },
    pins: [
      { id: "1", number: "1", pad: { type: "smd", shape: "rect", at: { x: -1, y: 0 }, size: { w: 1.2, h: 1.4 }, layers: ["F.Cu"] } },
      { id: "2", number: "2", pad: { type: "smd", shape: "rect", at: { x: 1, y: 0 }, size: { w: 1.2, h: 1.4 }, layers: ["F.Cu"] } },
    ],
  };
  return buildCircuit({
    id: "slot",
    parts: [chip],
    nets: [],
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: width, y: 12 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
}

test("a reference no upright place in the band takes is turned a quarter, and the board says the turn", () => {
  const placed = placeReferences(slotBoard());
  // R101's text is over its own pads; nothing upright fits the 3.45 mm slot, and a turned one does.
  const r101 = placed.moved.find((m) => m.ref === "R101");
  assert.ok(r101, `R101's reference moved: ${JSON.stringify(placed.moved)}`);
  assert.equal(r101.rot, 90, "it is turned a quarter from its footprint's upright text");
  assert.deepEqual(placed.stuck, []);
  assert.deepEqual(textFaults(placed.graph), []);
  // The text is the component's, in its footprint's frame, as its place is, and the board's code says the turn then.
  const node = Object.values(placed.graph.nodes).find((n) => n.label === "R101")!;
  const ref = (node.inputs as { boardArtwork?: { texts: { field?: string; rot: number }[] } }).boardArtwork!.texts.find((t) => t.field === "reference")!;
  assert.equal(((ref.rot % 360) + 360) % 360, 90);
  // The same part on a board wide enough for the text upright: it moves, and nothing turns it.
  const roomy = placeReferences(slotBoard(8)).moved.find((m) => m.ref === "R101");
  assert.ok(roomy);
  assert.equal(roomy.rot, undefined, "a place the upright text takes is taken unturned");
});

const FIXTURE = fileURLToPath(new URL("../../../../../../tests/workbench/fixtures/eda-pour/", import.meta.url));
const BOARD = path.join(FIXTURE, "Qfn.pcb.tsx");

// The fixture's QFN footprint draws no silkscreen of its own; these four lines are one, so a reference can be over a
// footprint's silk as KiCad's `silk_overlap` reads it.
const SILK = [
  [-3, -2, 2, -2],
  [2, -2, 2, 2],
  [2, 2, -3, 2],
  [-3, 2, -3, -2],
]
  .map(([x0, y0, x1, y1]) => `  (fp_line (start ${x0} ${y0}) (end ${x1} ${y1}) (stroke (width 0.05) (type solid)) (layer "F.SilkS"))`)
  .join("\n");

/** The fixture's files, its QFN footprint's library carrying a silkscreen outline. */
async function deps() {
  const mod = (await readFile(path.join(FIXTURE, "lib/qfn.pretty/EP_Pins.kicad_mod"), "utf8")).replace(/(\n  \(fp_rect )/, `\n${SILK}$1`);
  return {
    read: async (p: string) => (p.endsWith("EP_Pins.kicad_mod") ? mod : readFile(path.join(FIXTURE, p), "utf8").catch(() => null)),
    run: async (p: string, text: string, inputs: Record<string, unknown> = {}) => runCodeSource({ path: p, source: text, inputs }).graph as OpGraph,
  };
}

/** The fixture's board as the editor opens it, with `refAt` on U1 when asked. */
async function open(refAt?: string) {
  const source = (await readFile(BOARD, "utf8")).replace('pcbX={10} pcbY={10}', `pcbX={10} pcbY={10}${refAt === undefined ? "" : ` refAt={${refAt}}`}`);
  return openCodeDocument("Qfn.pcb.tsx", source, await deps());
}

type Checks = { pass: boolean; checks: { check: string; severity: string; pass: boolean; count: number; findings: { message: string; ref?: string }[] }[] };

/** A board's checks, as `pcb_check_layout` answers them: the operation the board view, the MCP tool and the SDK call. */
function checked(graph: OpGraph): Checks {
  const board = new DocumentBoard(graph);
  const ctx = { edit: <R>(_label: string, change: (b: DocumentBoard) => R) => change(board), read: <R>(look: (b: DocumentBoard) => R) => look(board) };
  return edaOperation("checkLayout")!.run({}, ctx as never) as Checks;
}
const silkOf = (c: Checks) => c.checks.find((x) => x.check === "silkscreen")!;

test("a reference text over a pad, over a footprint's silkscreen, or off the board is named by the silkscreen check", async () => {
  const messages = async (refAt: string) => silkOf(checked((await open(refAt)).graph)).findings.map((f) => f.message);
  // Over the exposed pad (3.7 mm of copper at the footprint's centre).
  // At its centre it is on the part's body too: under the part once it is placed (2026-11-08).
  assert.deepEqual(await messages("[0, 0]"), ["U1's reference text is over a pad", "U1's reference text is on a part's body"]);
  // Over its own footprint's silkscreen outline (the line at y = -2.0 in the footprint's frame), clear of the pad.
  // The outline is the courtyard's edge too, so the text over it is on the body as well.
  assert.deepEqual(await messages("[0, -2.6]"), ["U1's reference text is over silkscreen", "U1's reference text is on a part's body"]);
  // Off the board: the part near the top edge, its reference text hanging over it.
  const edged = (await openCodeDocument("Qfn.pcb.tsx", (await readFile(BOARD, "utf8")).replace("pcbX={10} pcbY={10}", "pcbX={10} pcbY={3}"), await deps())).graph;
  assert.deepEqual(silkOf(checked(edged)).findings.map((f) => f.message), ["U1's reference text is off the board"]);
  // A finding is a warning that names the part; the library's own place breaks no rule.
  const clean = silkOf(checked((await open()).graph));
  assert.deepEqual([clean.severity, clean.pass, clean.count], ["warning", true, 0]);
});

test("the pass that moves references clears the check, and the board's code says the new place", async () => {
  const doc = await open("[0, -2.6]");
  const board = new DocumentBoard(doc.graph);
  const ctx = { edit: <R>(_label: string, change: (b: DocumentBoard) => R) => change(board), read: <R>(look: (b: DocumentBoard) => R) => look(board) };
  assert.equal(silkOf(checked(board.graph)).pass, false, "the code's place is over the footprint's silkscreen");
  const placed = edaOperation("placeGroup")!.run({ parts: ["U1"] }, ctx as never) as { placed: { ref: string }[] };
  assert.deepEqual(placed.placed.map((p) => p.ref), ["U1"]);
  assert.equal(silkOf(checked(board.graph)).pass, true, "the pass found a free place by the part");

  const written = writeBackCode(doc, board.graph);
  if (written.kind !== "ok") assert.fail(written.reason);
  const text = written.writes[0]!.text;
  const component = text.split("\n").find((l) => l.includes('<component name="U1"'))!;
  assert.ok(component.includes("refAt={["), `the new place is the component's refAt: ${component.trim()}`);
  assert.ok(!component.includes("[0, -2"), "the old place is gone");
  assert.equal(silkOf(checked((await openCodeDocument("Qfn.pcb.tsx", text, await deps())).graph)).pass, true, "read back from its code, the board passes");
});

// A value text is read where KiCad's silkscreen checks read one: on a silkscreen layer. Our libraries keep it on
// `F.Fab`, which those checks do not read; one brought in from a KiCad project whose owner moved it to the silkscreen is
// over copper as a reference is, and before this the pass and the check left it there.
const VALUE_AT = (layer: string, at: string, hide: string) => `  (fp_text value "EP_Pins" (at ${at}) (layer "${layer}")${hide} (effects (font (size 0.8 0.8) (thickness 0.12))))`;

/** The fixture's board as the editor opens it, its QFN's value text on `layer` at `at`, the component's `valueAt` given. */
async function withValue(layer: string, at: string, valueAt?: string, board?: string) {
  const lib = (await readFile(path.join(FIXTURE, "lib/qfn.pretty/EP_Pins.kicad_mod"), "utf8"))
    .replace(/(\n  \(fp_rect )/, `\n${SILK}$1`)
    .replace(/  \(fp_text value [^\n]*\n/, `\n${VALUE_AT(layer, at, layer === "F.Fab" ? " (hide yes)" : "")}\n`);
  const source = (board ?? (await readFile(BOARD, "utf8"))).replace("pcbX={10} pcbY={10}", `pcbX={10} pcbY={10}${valueAt === undefined ? "" : ` valueAt={${valueAt}}`}`);
  const d = await deps();
  return { doc: await openCodeDocument("Qfn.pcb.tsx", source, { read: async (p: string) => (p.endsWith("EP_Pins.kicad_mod") ? lib : d.read(p)), run: d.run }) };
}

test("a value text on a silkscreen layer is named over copper and moved, and the code says valueAt", async () => {
  // The value on F.SilkS at the footprint's centre: over the QFN's exposed pad, and over its own silk outline.
  const { doc } = await withValue("F.SilkS", "0 0");
  assert.deepEqual(silkOf(checked(doc.graph)).findings.map((f) => f.message), ["U1's value text is over a pad", "U1's value text is over silkscreen", "U1's value text is on a part's body"]);

  const board = new DocumentBoard(doc.graph);
  const ctx = { edit: <R>(_label: string, change: (b: DocumentBoard) => R) => change(board), read: <R>(look: (b: DocumentBoard) => R) => look(board) };
  const placed = edaOperation("placeGroup")!.run({ parts: ["U1"] }, ctx as never) as { placed: { ref: string }[] };
  assert.deepEqual(placed.placed.map((p) => p.ref), ["U1"]);
  assert.equal(silkOf(checked(board.graph)).pass, true, "the pass found a free place for the value");

  const written = writeBackCode(doc, board.graph);
  if (written.kind !== "ok") assert.fail(written.reason);
  const text = written.writes[0]!.text;
  assert.match(text, /<component name="U1" [^\n]*valueAt=\{\[[-\d.]+, [-\d.]+\]\}/, "the new place is the component's valueAt");
  const again = await withValue("F.SilkS", "0 0", undefined, text);
  assert.deepEqual(silkOf(checked(again.doc.graph)).findings, [], "read back from its code, the board passes");
});

test("a value text on F.Fab is not read: our libraries keep it there, and KiCad's silkscreen checks do not read it", async () => {
  const { doc } = await withValue("F.Fab", "0 0");
  assert.deepEqual(silkOf(checked(doc.graph)).findings, []);
});

// A second QFN whose footprint's drawings reach past its courtyard (a latch, a lever), as a board before the placer
// has room for both: the courtyard gap between them is clean and the drawings still meet.
const SECOND = '<part name="U2" symbol="qfn:EP_PINS" library="lib/qfn.kicad_sym" schX={70} schY={50.8} />';
const OVERHANG = [
  [-5, -2, 3.5, -2],
  [-5, 2, 3.5, 2],
  [-5, -2, -5, 2],
  [3.5, -2, 3.5, 2],
].map(([x0, y0, x1, y1]) => `  (fp_line (start ${x0} ${y0}) (end ${x1} ${y1}) (stroke (width 0.05) (type solid)) (layer "F.SilkS"))`).join("\n");

/** The fixture's board with a second part (the schematic gives it too), its drawings `at` mm from U1's. */
async function pair(at: number) {
  const sch = (await readFile(path.join(FIXTURE, "Qfn.sch.tsx"), "utf8")).replace('<netlabel net="A" connection=".U1 > .pin1" />', `${SECOND}\n    <netlabel net="A" connection=".U1 > .pin1" />`);
  const lib = (await readFile(path.join(FIXTURE, "lib/qfn.pretty/EP_Pins.kicad_mod"), "utf8")).replace(/(\n  \(fp_rect )/, `\n${SILK}\n${OVERHANG}$1`);
  const board = (await readFile(BOARD, "utf8")).replace('width={20} height={20}', 'width={40} height={20}').replace('<component name="U1" footprint="qfn:EP_Pins" library="lib/qfn.pretty" pcbX={10} pcbY={10} />', `<component name="U1" footprint="qfn:EP_Pins" library="lib/qfn.pretty" pcbX={10} pcbY={10} />\n    <component name="U2" footprint="qfn:EP_Pins" library="lib/qfn.pretty" pcbX={${at}} pcbY={10} />`);
  const d = await deps();
  return (await openCodeDocument("Qfn.pcb.tsx", board, { read: async (p: string) => (p.endsWith("EP_Pins.kicad_mod") ? lib : p.endsWith("Qfn.sch.tsx") ? sch : d.read(p)), run: d.run })).graph;
}

test("two parts' silkscreen drawings over each other are named by the silkscreen check", async () => {
  // U1's drawings run from x = 5 to 13.5, U2's from 13 to 21.5: they meet over 0.5 mm, and the courtyards keep 2.6 mm.
  const near = checked(await pair(18));
  assert.deepEqual(silkOf(near).findings.map((f) => f.message), ["U1's silkscreen is over U2's"]);
  assert.equal(near.checks.find((c) => c.check === "courtyard")!.pass, true, "the courtyards are apart");
  // Far enough that neither drawing reaches the other: the same board says nothing.
  assert.deepEqual(silkOf(checked(await pair(22))).findings, []);
});
