// A BOARD IN CODE, EDITED WITH THE BOARD VIEW'S OWN GESTURES — golden rewrites of the shipped `Divider.pcb.tsx`
// (working/home+user-commandagi+examples/eda/code). Each case runs the file through the sandbox's runner and joins it onto the shipped
// `Divider.sch.tsx`, edits the circuit the way the editor does (the board view's edits on the document, through
// `DocumentBoard`; the placement panel's `createBoard` / `assignFootprint` / `placeBoardPart`), writes
// the edit back, and checks two things: the new text is exactly the old text with the smallest change (comments and
// formatting kept), and the new text runs to the edited board (the round trip). DRC runs on what the file declares.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/board-code.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { openCodeDocument, writeBackCode } from "./code-document";
import { withFootprintReferenceRotation } from "./board-graphics";
import { readParts } from "./circuit";
import { DocumentBoard, projectBoard } from "../lib/model/board-view";
import { runDrc } from "../lib/engine/drc";
import { constraintModel } from "../lib/layout/constraints";
import { routeLayout, type LayoutRouteOptions } from "../lib/layout/route";
import { assignFootprint, createBoard, placeBoardPart } from "./schematic/board-authoring";
import { moveSheetSymbol, resolveIdealSymbols } from "./schematic/authoring";
import { readPlacements } from "./schematic/sheet";
import { partIndex } from "./schematic/bind";
import { writeBackSheet } from "./schematic/code-source";
import { assignLibraryFootprint, writtenFootprint } from "./schematic/library-authoring";
import { blankCircuit, CONDUCTOR_NODE_TYPE, masksOf } from "./circuit";
import { adoptBoardIds, boardMeaningKey, circuitHalf, emptyBoard, joinBoardCode, writeBackBoard } from "./board-code";
import { endContacts } from "../lib/model/board-operations";
import { ROUTE_ANGLES, routingRuleOf } from "../ui/render/pcb-render";
import { ROUTING_RULES, type RoutingRule } from "@commandagi/2d-core/geometry/route";

const route = (doc: DocumentBoard, options: LayoutRouteOptions = {}) => routeLayout(doc, constraintModel(doc.graph), options);

const dir = new URL("../../../../../working/home+user-commandagi+examples/eda/code/", import.meta.url);
const SCH = readFileSync(new URL("Divider.sch.tsx", dir), "utf8");
const PCB = readFileSync(new URL("Divider.pcb.tsx", dir), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);
const OPTS = { schematic: "Divider.sch.tsx", name: "Divider" };

const run = (text: string, files: ReadonlyMap<string, string> = new Map()): OpGraph =>
  joinBoardCode(SHEET, text.trim() ? runCodeSource({ path: "Divider.pcb.tsx", source: text, inputs: {} }).graph : emptyBoard("Divider", OPTS.schematic), OPTS.schematic, files);
/** An edit in the board view: the board view's own edit on the document. */
const onBoard = (edit: (doc: DocumentBoard, fp: (ref: string) => string) => void) => (g: OpGraph) => {
  const doc = new DocumentBoard(g);
  edit(doc, (ref) => doc.footprints().find((f) => f.ref === ref)!.id);
  return doc.graph;
};
/** Write `edit` back into `text`; the result must run to the edited board. → the new text. */
function written(text: string, edit: (g: OpGraph) => OpGraph, files: ReadonlyMap<string, string> = new Map()): string {
  const before = run(text, files);
  const after = edit(before);
  const r = writeBackBoard(text, before, after, OPTS);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(boardMeaningKey(run(r.text, files)), boardMeaningKey(after), "the written file declares the edited board");
  return r.text;
}
function refused(text: string, edit: (g: OpGraph) => OpGraph): string {
  const before = run(text);
  const r = writeBackBoard(text, before, edit(before), OPTS);
  assert.equal(r.kind, "refused", r.kind === "ok" ? r.text : "");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const drc = (g: OpGraph) => runDrc(projectBoard(g)).map((v) => `${v.rule}: ${v.message}`);
/** The shipped board with no copper: its components only. */
const UNROUTED = PCB.replace(/\n\n {4}\{\/\*[\s\S]*?\n {2}<\/board>/, "\n  </board>");

/** A written element longer than a line has one attribute per line: read with each element on one line. */
const oneLine = (text: string) => text.replace(/\n\s*(?=[A-Za-z][\w-]*(?:=|\s|\/>|>)|\/>)/g, " ");

test("the shipped board joins onto its schematic, its copper lands on the pins it names, and DRC finds nothing", () => {
  const g = run(PCB);
  assert.deepEqual(drc(g), []);
  assert.match(UNROUTED, /pcbY=\{22\} \/>\n {2}<\/board>/);
  assert.ok(drc(run(UNROUTED)).some((v) => v.startsWith("unconnected")), "with no copper, DRC names the unconnected pins");
});

test("a drag rewrites the two position literals and nothing else; the traces still name the pins they land on", () => {
  const text = written(PCB, onBoard((doc, fp) => doc.setFootprintPos(fp("R2"), 27, 12)));
  // The document binds copper by its terminals, not by where it is drawn: a drag keeps each end's pin.
  assert.equal(text, replaced(PCB, `name="R2" footprint="smd-0805" pcbX={25} pcbY={10}`, `name="R2" footprint="smd-0805" pcbX={27} pcbY={12}`));
  // The copper now names pins it does not reach: DRC says so (it does not fail).
  const off = drc(run(text));
  assert.ok(off.some((v) => v.startsWith("unconnected")), off.join("\n"));
  // Undo: the drag back gives the file back.
  assert.equal(written(text, onBoard((doc, fp) => doc.setFootprintPos(fp("R2"), 25, 10))), PCB);
});

test("rotate adds pcbRotation; flip adds layer=\"bottom\"; each again rewrites it", () => {
  const unrouted = UNROUTED;
  const once = written(unrouted, onBoard((doc, fp) => doc.rotateFootprint(fp("R1"), 90)));
  assert.equal(once, replaced(unrouted, `name="R1" footprint="smd-0805" pcbX={10} pcbY={10} />`, `name="R1" footprint="smd-0805" pcbX={10} pcbY={10} pcbRotation={90} />`));
  const twice = written(once, onBoard((doc, fp) => doc.rotateFootprint(fp("R1"), 90)));
  assert.equal(twice, replaced(once, "pcbRotation={90}", "pcbRotation={180}"));
  const flipped = written(unrouted, onBoard((doc, fp) => doc.flipFootprint(fp("V1"))));
  assert.equal(flipped, replaced(unrouted, `name="V1" footprint="smd-0805" pcbX={10} pcbY={22} />`, `name="V1" footprint="smd-0805" pcbX={10} pcbY={22} layer="bottom" />`));
});

test("auto-route writes each new route as one trace after the components, bound to its pads; DRC passes on the file", () => {
  const text = written(UNROUTED, onBoard((doc) => assert.equal(route(doc).unrouted.length, 0)));
  const added = oneLine(text.slice(UNROUTED.indexOf("  </board>")));
  assert.equal(text.slice(0, UNROUTED.indexOf("  </board>")), UNROUTED.slice(0, UNROUTED.indexOf("  </board>")), "nothing before the new copper changed");
  const traces = added.match(/<trace [^\n]*\/>/g) ?? [];
  assert.ok(traces.length >= 3, added);
  for (const t of traces) assert.match(t, /^<trace layer="F\.Cu" width=\{0\.25\} points=\{\[\[/);
  // Every pad of the divider is the end of a trace that names it.
  for (const pin of [".R1 > .pin1", ".R1 > .pin2", ".R2 > .pin1", ".R2 > .pin2", ".V1 > .pin1", ".V1 > .pin2"]) assert.ok(added.includes(`"${pin}"`), `${pin} in\n${added}`);
  assert.deepEqual(drc(run(text)), []);
});

test("deleting a trace removes its lines; cutting a leg out of a chained trace rewrites it as two, by the conductor's id", () => {
  const firstTrace = (doc: DocumentBoard) => doc.tracks().find((t) => t.points[0]!.x === 9 && t.points[0]!.y === 22)!.id;
  const text = written(PCB, onBoard((doc) => assert.ok(doc.removeElement(firstTrace(doc)))));
  assert.equal(text, replaced(PCB, `    <trace layer="F.Cu" width={0.25} points={[[9, 22], [9, 10]]} from=".V1 > .pin1" to=".R1 > .pin1" />\n`, ""));
  // The board view cuts the run: the part before the leg keeps the run's id (its element), the part after is new.
  const middle = (doc: DocumentBoard) => doc.tracks().find((t) => t.points[0]!.x === 26 && t.points[0]!.y === 18)!.id;
  const cut = written(PCB, onBoard((doc) => assert.ok(doc.removeElement(middle(doc)))));
  let want = replaced(PCB, `points={[[26, 10], [26, 18], [11, 18], [11, 22]]}`, `points={[[26, 10], [26, 18]]}`);
  want = replaced(want, `\n      to=".V1 > .pin2"`, "");
  want = replaced(want, `    />\n  </board>`, `    />\n    <trace layer="F.Cu" width={0.25} points={[[11, 18], [11, 22]]} to=".V1 > .pin2" />\n  </board>`);
  assert.equal(cut, want);
  // Undo: the run whole again, under its id. The file is as it was.
  assert.equal(written(cut, () => run(PCB)), PCB);
});

test("copper that lost its conductor id keeps its element where one run holds exactly its surviving part", () => {
  const before = run(PCB);
  const middle = (doc: DocumentBoard) => doc.tracks().find((t) => t.points[0]!.x === 26 && t.points[0]!.y === 18)!.id;
  const cut = onBoard((doc) => assert.ok(doc.removeElement(middle(doc))))(before);
  // The board view drew the remaining prefix again: the copper is a new conductor, without the element's own id.
  const prefix = new DocumentBoard(cut).tracks().find((t) => t.points[0]!.x === 26 && t.points[0]!.y === 10)!.id;
  const redrawn = {
    ...cut,
    nodes: Object.fromEntries(Object.entries(cut.nodes).map(([id, n]) => (id === prefix ? ["cu_redrawn", { ...n, id: "cu_redrawn" }] : [id, n]))),
  };
  const r = writeBackBoard(PCB, before, redrawn, OPTS);
  if (r.kind !== "ok") assert.fail(r.reason);
  // The same rewrite as a cut the board view kept the id of: the element's points, its removed leg a new <trace>.
  let want = replaced(PCB, `points={[[26, 10], [26, 18], [11, 18], [11, 22]]}`, `points={[[26, 10], [26, 18]]}`);
  want = replaced(want, `\n      to=".V1 > .pin2"`, "");
  want = replaced(want, `    />\n  </board>`, `    />\n    <trace layer="F.Cu" width={0.25} points={[[11, 18], [11, 22]]} to=".V1 > .pin2" />\n  </board>`);
  assert.equal(r.text, want);
  assert.equal(boardMeaningKey(run(r.text)), boardMeaningKey(redrawn), "the written file declares the redrawn board");
});

test("a dragged trace end rewrites the trace's points in place; its ends keep their pins", () => {
  const second = (doc: DocumentBoard) => doc.tracks().find((t) => t.points[0]!.x === 11 && t.points[0]!.y === 10)!.id;
  const text = written(PCB, onBoard((doc) => doc.setTrackEndpoints(second(doc), [{ x: 11, y: 10 }, { x: 24, y: 10.5 }])));
  assert.equal(text, replaced(PCB, `points={[[11, 10], [24, 10]]}`, `points={[[11, 10], [24, 10.5]]}`));
});

test("an empty file becomes a board with the placement panel's first edits", () => {
  let text = "";
  text = written(text, (g) => createBoard(g, 40, 30, 1.5, 0.035));
  assert.equal(
    text,
    [
      "// Divider: a board in code. The circuit editor writes each edit to this file; edit it here as well.",
      "export default () => (",
      `  <board schematic="Divider.sch.tsx" width={40} height={30} core={1.5} copper={0.035} />`,
      ");",
      "",
    ].join("\n"),
  );
  text = written(text, (g) => placeBoardPart(assignFootprint(g, "R1", "smd-0805"), "R1", 10, 10, 0, "top"));
  text = written(text, (g) => placeBoardPart(assignFootprint(g, "V1", "axial-7.62"), "V1", 10, 22, 90, "bottom"));
  // A placed part carries its footprint's text positions, so a later silkscreen move changes one value in the code.
  assert.match(text, /\n {4}<component name="R1" footprint="smd-0805" pcbX=\{10\} pcbY=\{10\} refAt=\{\[0, -1\.7\]\} \/>\n {4}<component\n {6}name="V1"\n {6}footprint="axial-7\.62"\n {6}pcbX=\{10\}\n {6}pcbY=\{22\}\n {6}pcbRotation=\{90\}\n {6}layer="bottom"\n {6}refAt=\{\[0, 1\.9\]\}\n {6}refRot=\{180\}\n {4}\/>\n {2}<\/board>/);
});

test("a board that is only the blank layer table writes the table (else the file declares no board); an outline then says the board", () => {
  const blank = blankCircuit().nodes.board!;
  let text = written("", (g) => ({ ...g, outputs: [...(g.outputs ?? []), "board"], nodes: { ...g.nodes, board: structuredClone(blank) } }));
  assert.match(oneLine(text), /<board schematic="Divider\.sch\.tsx" layers=\{\[\{ ordinal: 0, name: "F\.Cu", type: "signal" \}/);
  text = written(text, (g) => createBoard({ ...g, nodes: Object.fromEntries(Object.entries(g.nodes).filter(([id]) => id !== "board")) }, 40, 30, 1.5, 0.035));
  assert.match(oneLine(text), /<board schematic="Divider\.sch\.tsx" width=\{40\} height=\{30\} core=\{1\.5\} copper=\{0\.035\}/);
});

test("what the file computes, or the vocabulary cannot say, is refused by name", () => {
  const computed = replaced(PCB, `name="R2" footprint="smd-0805" pcbX={25}`, `name="R2" footprint="smd-0805" pcbX={20 + 5}`);
  const line = computed.split("\n").findIndex((l) => l.includes("pcbX={20 + 5}")) + 1;
  assert.equal(refused(computed, onBoard((doc, fp) => doc.setFootprintPos(fp("R2"), 27, 10))), `R2's pcbX is computed by \`20 + 5\` in line ${line}; change it in the code`);
  const looped = UNROUTED.replace(/ {4}<component name="R1"[^\n]*\n {4}<component name="R2"[^\n]*\n/, `    {["R1", "R2"].map((r, i) => <component name={r} footprint="smd-0805" pcbX={10 + 15 * i} pcbY={10} />)}\n`);
  assert.match(refused(looped, onBoard((doc, fp) => doc.setFootprintPos(fp("R1"), 12, 10))), /R1 comes from the <component> in line \d+, which runs 2 times \(a loop\)/);
  const library = `(footprint "Lib_R" (version 20240108) (generator test) (layer "F.Cu") (attr smd)
  (pad "1" smd rect (at -1 0) (size 1.2 1.4) (layers "F.Cu" "F.Paste" "F.Mask"))
  (pad "2" smd rect (at 1 0) (size 1.2 1.4) (layers "F.Cu" "F.Paste" "F.Mask")))`;
  assert.match(refused(UNROUTED, (g) => assignLibraryFootprint(g, "R1", library)), /R1's footprint Lib_R is from a library that is not a folder in the drive; a board in code names one of the editor's land patterns \(smd-0805, axial-7\.62, header-2\.54\) or a library footprint/);
});

/** The board the board view drew again: every conductor under the view's own id and its points under fresh ids. */
function redrawn(g: OpGraph): OpGraph {
  const conductors = Object.values(g.nodes).filter((n) => n.type === CONDUCTOR_NODE_TYPE);
  const ids = new Map(conductors.map((n, i) => [n.id, `view_${i + 1}`]));
  const points = new Map(conductors.map((n) => [n.id, ((n.inputs.points ?? []) as { id?: string }[]).map((_, i) => `q${i}`)]));
  const nodes: OpGraph["nodes"] = {};
  for (const node of Object.values(g.nodes)) {
    if (node.type !== CONDUCTOR_NODE_TYPE) {
      nodes[node.id] = node;
      continue;
    }
    const id = ids.get(node.id)!;
    const pts = points.get(node.id)!;
    const terminals = ((node.inputs.terminals ?? []) as { run?: string; runPoint?: string }[]).map((t) =>
      typeof t.run === "string" ? { ...t, run: ids.get(t.run) ?? t.run, runPoint: points.get(t.run)?.[Number(String(t.runPoint).slice(1))] ?? t.runPoint } : t,
    );
    nodes[id] = { ...node, id, inputs: { ...node.inputs, points: ((node.inputs.points ?? []) as object[]).map((p, i) => ({ ...p, id: pts[i] })), terminals } };
  }
  return { ...g, nodes };
}

// A VIEW THAT DREW THE COPPER AGAIN mints its own conductor and point ids. An edit to some legs of a chained trace
// then holds no id the file knows; the legs that still match say which run the element is, and the trace is rewritten
// where it is instead of being refused.
test("an edit to some legs of a chained trace is written when the view drew the copper again", () => {
  const before = run(PCB);
  const doc = new DocumentBoard(redrawn(before));
  const leg = doc.tracks().find((t) => t.points[0]!.x === 26 && t.points[0]!.y === 18)!;
  doc.setTrackEndpoints(leg.id, [{ x: 26, y: 18 }, { x: 11, y: 17 }]);
  const r = writeBackBoard(PCB, before, doc.graph, OPTS);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(r.text, replaced(PCB, `points={[[26, 10], [26, 18], [11, 18], [11, 22]]}`, `points={[[26, 10], [26, 18], [11, 17], [11, 22]]}`));
  assert.equal(boardMeaningKey(run(r.text)), boardMeaningKey(doc.graph), "the written file declares the edited board");
  // The ends still land on their pins, and nothing else moved: DRC finds what the moved leg made.
  assert.deepEqual(drc(run(r.text)), []);
});

test("an IC mask layout is written as <masks>, and an edit of it rewrites that element", () => {
  const LAYOUT = { polygons: [{ layer: 1, datatype: 0, points: [[0, 0], [4, 0], [4, 2]] as [number, number][] }], unitUmPerDb: 0.001, libName: "Inverter" };
  const withMasks = (layout: typeof LAYOUT | null) => (g: OpGraph): OpGraph => {
    const nodes = { ...g.nodes };
    if (!layout) delete nodes["masks"];
    else nodes["masks"] = { id: "masks", type: "eda.masks", label: layout.libName ?? "Masks", inputs: layout as unknown as Record<string, unknown> };
    return { ...g, nodes };
  };
  const file = written(UNROUTED, withMasks(LAYOUT));
  const flat = oneLine(file);
  assert.match(flat, /<masks libName="Inverter" unitUmPerDb=\{0\.001\} polygons=/);
  assert.deepEqual(masksOf(run(file)), LAYOUT, "the file declares the circuit's mask layout");
  // The same layout written again is no edit: the file does not change.
  assert.equal(written(file, withMasks(LAYOUT)), file);
  // A second polygon: the one element is rewritten, and the rest of the file keeps its lines.
  const two = { ...LAYOUT, polygons: [...LAYOUT.polygons, { layer: 2, datatype: 0, points: [[1, 1], [2, 1], [2, 2]] as [number, number][] }] };
  const next = written(file, withMasks(two));
  assert.deepEqual(masksOf(run(next)), two);
  const rest = (t: string) => t.replace(/ {2}<masks[\s\S]*?\/>\n/, "");
  assert.equal(rest(next), rest(file));
  // Taken out, the element goes and the board is what it was before it.
  assert.equal(written(next, withMasks(null)), UNROUTED);
});

test("a schematic edit made with the board open is written into the schematic's file; a board edit changes nothing there", () => {
  const g = run(PCB);
  const dragged = onBoard((doc, fp) => doc.setFootprintPos(fp("R2"), 27, 12))(g);
  const none = writeBackSheet(SCH, SHEET, circuitHalf(dragged), "Divider");
  assert.deepEqual(none, { kind: "ok", text: SCH }, "a board edit does not touch the schematic");
  const symbol = readPlacements(g, partIndex(g)).find((p) => p.part?.params.ref === "R1")!.node.id;
  const moved = writeBackSheet(SCH, SHEET, circuitHalf(moveSheetSymbol(g, symbol, { x: 114.3, y: 76.2 })), "Divider");
  assert.equal(moved.kind === "ok" ? moved.text : moved.reason, replaced(SCH, `name="R1" resistance="3k" schX={114.3} schY={88.9}`, `name="R1" resistance="3k" schX={114.3} schY={76.2}`));
});

// THE REFERENCE TEXT'S TURN IS THE COMPONENT'S (`refRot`): the silkscreen pass turns a text it has no upright place
// for, and the turn must reach the code, or the file draws it back the library's way (docs/eda-layout.md § silkscreen).
// The footprint is a library's, so the turn may not be asked of its file either.
test("a reference text turned a quarter is written as the component's refRot, and read back turned", async () => {
  const fixture = fileURLToPath(new URL("../../../../../tests/workbench/fixtures/eda-pour/", import.meta.url));
  const fdeps = {
    read: async (p: string) => readFile(path.join(fixture, p), "utf8").catch(() => null),
    run: async (p: string, text: string, inputs: Record<string, unknown> = {}) => runCodeSource({ path: p, source: text, inputs }).graph as OpGraph,
  };
  const source = await readFile(path.join(fixture, "Qfn.pcb.tsx"), "utf8");
  const doc = await openCodeDocument("Qfn.pcb.tsx", source, fdeps);
  const reference = (g: OpGraph) => new DocumentBoard(g).texts().find((t) => t.kind === "reference")!;
  // The pass's own edit: the text drawn at `rot` on the board, where the library draws it upright (0).
  const turn = (g: OpGraph, rot: number): OpGraph => {
    const part = readParts(g).find((p) => p.params.ref === "U1")!;
    const inputs = withFootprintReferenceRotation(part.node.inputs as { foreign?: readonly unknown[] }, rot) as Record<string, unknown>;
    return { ...g, nodes: { ...g.nodes, [part.node.id]: { ...part.node, inputs } } };
  };
  const written = writeBackCode(doc, turn(doc.graph, 90));
  if (written.kind !== "ok") assert.fail(written.reason);
  assert.deepEqual(written.writes.map((w) => w.path), ["Qfn.pcb.tsx"], "the library file is not edited");
  const text = written.writes[0]!.text;
  assert.match(text, /<component name="U1" [^\n]*refRot=\{90\}/);
  const again = await openCodeDocument("Qfn.pcb.tsx", text, fdeps);
  assert.equal(((reference(again.graph).rot % 360) + 360) % 360, 90, "the file draws the text turned");
  // An edit elsewhere (a drag) keeps the turn: it is the component's, and its library is still not edited.
  const dragged = (() => {
    const part = readParts(again.graph).find((p) => p.params.ref === "U1")!;
    const placement = { ...part.params.placement!, x: part.params.placement!.x + 1 };
    return { ...again.graph, nodes: { ...again.graph.nodes, [part.node.id]: { ...part.node, inputs: { ...part.node.inputs, placement } } } };
  })();
  const moved2 = writeBackCode(again, dragged);
  if (moved2.kind !== "ok") assert.fail(moved2.reason);
  assert.match(moved2.writes[0]!.text, /<component name="U1" [^\n]*pcbX=\{11\} [^\n]*refRot=\{90\}/);
  // A part on the bottom turns as KiCad flips it: `refRot={90}` draws the text at 90 (the library's upright 0 flipped
  // to 180, turned back), and a text back at the library's angle is no `refRot` at all.
  const bottom = await openCodeDocument("Qfn.pcb.tsx", source.replace("pcbX={10} pcbY={10}", `pcbX={10} pcbY={10} layer="bottom" refRot={90}`), fdeps);
  assert.equal(((reference(bottom.graph).rot % 360) + 360) % 360, 90);
  const librarys = writeBackCode(bottom, turn(bottom.graph, 180));
  if (librarys.kind !== "ok") assert.fail(librarys.reason);
  assert.doesNotMatch(librarys.writes[0]!.text.match(/<component [^\n]*/)![0], /refRot/, "a bottom part's turn is mirrored once");
});

// A signal that must cross a column of parts standing from edge to edge: no track passes on the front.
const CROSS_SCH = `export default () => (
  <group name="Cross">
    <resistor name="R1" resistance="1k" schX={25.4} schY={50.8} />
    <resistor name="R2" resistance="1k" schX={101.6} schY={50.8} />
    <resistor name="R3" resistance="1k" schX={63.5} schY={25.4} />
    <resistor name="R4" resistance="1k" schX={63.5} schY={38.1} />
    <resistor name="R5" resistance="1k" schX={63.5} schY={50.8} />
    <resistor name="R6" resistance="1k" schX={63.5} schY={63.5} />
    <trace from=".R1 > .pin2" to=".R2 > .pin1" />
  </group>
);
`;
const CROSS_PCB = `export default () => (
  <board schematic="Cross.sch.tsx" width={20} height={8} core={1.5} copper={0.035}>
    <component name="R1" footprint="smd-0805" pcbX={4} pcbY={4} />
    <component name="R2" footprint="smd-0805" pcbX={16} pcbY={4} />
    <component name="R3" footprint="smd-0805" pcbX={10} pcbY={1} />
    <component name="R4" footprint="smd-0805" pcbX={10} pcbY={3} />
    <component name="R5" footprint="smd-0805" pcbX={10} pcbY={5} />
    <component name="R6" footprint="smd-0805" pcbX={10} pcbY={7} />
  </board>
);
`;

test("auto-route through vias writes each via and each layer's trace; a trace's end names the via it lands on; DRC passes on the file", () => {
  const sheet = resolveIdealSymbols(runCodeSource({ path: "Cross.sch.tsx", source: CROSS_SCH, inputs: {} }).graph);
  const opts = { schematic: "Cross.sch.tsx", name: "Cross" };
  const read = (text: string) => joinBoardCode(sheet, runCodeSource({ path: "Cross.pcb.tsx", source: text, inputs: {} }).graph, opts.schematic);
  const before = read(CROSS_PCB);

  const front = new DocumentBoard(before);
  const one = route(front, { layers: ["F.Cu"] });
  // Its two ends in either order: the router starts from whichever pad it can leave.
  assert.deepEqual([one.complete, one.unrouted.map((u) => [u.net !== "", ...[u.from, u.to].sort()])], [false, [[true, "R1.2", "R2.1"]]], "one layer: the connection is named, not made");
  assert.equal(front.graph, before, "and nothing is laid");

  const doc = new DocumentBoard(before);
  const result = route(doc);
  assert.deepEqual([result.connections, result.complete, result.vias], [1, true, 2]);
  const r = writeBackBoard(CROSS_PCB, before, doc.graph, opts);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(boardMeaningKey(read(r.text)), boardMeaningKey(doc.graph), "the written file declares the routed board");
  const added = oneLine(r.text.slice(CROSS_PCB.indexOf("  </board>")));
  const vias = [...added.matchAll(/<via name="([^"]+)" pcbX=\{[\d.]+\} pcbY=\{[\d.]+\} drill=\{0\.3\} diameter=\{0\.6\}/g)].map((m) => m[1]!);
  assert.equal(vias.length, 2, added);
  const traces = added.match(/<trace [^\n]*\/>/g) ?? [];
  assert.deepEqual(traces.map((t) => /layer="([^"]+)"/.exec(t)![1]), ["F.Cu", "B.Cu", "F.Cu"], added);
  const ends = traces.map((t) => [/from="([^"]+)"/.exec(t)![1], /to="([^"]+)"/.exec(t)![1]]);
  assert.deepEqual(ends, [[".R1 > .pin2", `.${vias[0]}`], [`.${vias[0]}`, `.${vias[1]}`], [`.${vias[1]}`, ".R2 > .pin1"]]);
  assert.deepEqual(drc(read(r.text)), []);
});

test("an arc corner is a leg, an <arc> and a leg in the file; undo takes each piece back and every file between runs", () => {
  // The editor's loop (`@commandagi/document/code/session`): each piece is written from the file's own run (adopted
  // to the edited ids), and Undo writes the circuit as it was before the piece.
  let text = UNROUTED;
  let declared = run(text);
  const shown: OpGraph[] = [declared];
  const step = (edit: (doc: DocumentBoard) => void) => {
    const doc = new DocumentBoard(shown.at(-1)!);
    edit(doc);
    const r = writeBackBoard(text, declared, doc.graph, OPTS);
    if (r.kind !== "ok") assert.fail(r.reason);
    text = r.text;
    declared = adoptBoardIds(run(text), doc.graph);
    assert.equal(boardMeaningKey(declared), boardMeaningKey(doc.graph), "the written file declares the edited board");
    shown.push(doc.graph);
  };
  const net = (doc: DocumentBoard) => doc.footprints().find((f) => f.ref === "R2")!.pads.find((p) => p.number === "2")!.net;
  const piece = (points: { x: number; y: number }[]) => (doc: DocumentBoard) => {
    const contacts = endContacts(doc, points, "F.Cu", net(doc));
    if (points.length === 3) doc.addArc([points[0]!, points[1]!, points[2]!], 0.25, "F.Cu", net(doc), contacts);
    else doc.addRun(points, 0.25, "F.Cu", net(doc), contacts);
  };
  // R2's pin 2 is at (26, 10): down 5 mm, a quarter circle of radius 2 mm, then right.
  const a = { x: 26, y: 10 }, b = { x: 26, y: 15 }, mid = { x: 28 - Math.SQRT2, y: 15 + Math.SQRT2 }, c = { x: 28, y: 17 }, d = { x: 33, y: 17 };
  step(piece([a, b]));
  step(piece([b, mid, c]));
  step(piece([c, d]));
  assert.match(text, /<arc\s/);
  // The last leg states nothing (the arc's `to` names its start), and it is on the arc's net all the same.
  const onNet = new DocumentBoard(declared).tracks().filter((t) => t.points.some((p) => p.x === 33));
  assert.equal(onNet.length, 1);
  assert.equal(onNet[0]!.net, net(new DocumentBoard(declared)));
  for (let i = 0; i < 3; i++) {
    shown.pop();
    const target = shown.at(-1)!;
    const r = writeBackBoard(text, declared, target, OPTS);
    if (r.kind !== "ok") assert.fail(r.reason);
    text = r.text;
    declared = adoptBoardIds(run(text), target);
    assert.equal(boardMeaningKey(declared), boardMeaningKey(target), `undo ${i + 1}: the file declares the board as it was`);
  }
  assert.equal(text, UNROUTED);
});

test("two runs that begin with the same leg from one pad mean one board in either order, and are written back", () => {
  // The hub, 2026-11-13: two runs of the router began with the same stub from a pad (93, 89.325 to 93, 89.25), and
  // `commandagi route` refused to write the board's code: the file read back held the two runs in the other order, so
  // its joints named the leg's two copies (`seg|…` and `seg|…#2`) the other way round ("another circuit").
  const net = (doc: DocumentBoard) => doc.footprints().find((f) => f.ref === "R2")!.pads.find((p) => p.number === "2")!.net;
  const a = { x: 26, y: 10 }, b = { x: 26, y: 10.5 };
  // As the router lays them: a branch out of the pad (its stub first), and a path into it (its stub last).
  const runs = [[a, b, { x: 26.5, y: 11 }], [{ x: 22, y: 10.5 }, b, a]];
  const laid = onBoard((doc) => {
    for (const points of runs) doc.addRun(points, 0.25, "F.Cu", net(doc), endContacts(doc, points, "F.Cu", net(doc)));
  })(run(UNROUTED));
  // The same board with the two runs read in the other order: conductors are read in the order of their ids.
  const [p, q] = Object.keys(laid.nodes).filter((id) => laid.nodes[id]!.type === CONDUCTOR_NODE_TYPE).slice(-2) as [string, string];
  const swapped = { ...laid, nodes: { ...laid.nodes, [p]: { ...laid.nodes[q]!, id: p }, [q]: { ...laid.nodes[p]!, id: q } } };
  assert.equal(boardMeaningKey(swapped), boardMeaningKey(laid), "which copy of the leg is read first means nothing");
  const text = written(UNROUTED, onBoard((doc) => {
    for (const points of runs) doc.addRun(points, 0.25, "F.Cu", net(doc), endContacts(doc, points, "F.Cu", net(doc)));
  }));
  assert.equal((text.match(/<trace\b/g) ?? []).length - (UNROUTED.match(/<trace\b/g) ?? []).length, 2, "both runs are in the file");
});

test("a net of 600 runs in a chain is laid run by run in seconds, each run on the pad's net", { timeout: 60_000 }, () => {
  // The hub, 2026-11-14: `commandagi route` lays each routed path as a run, and each run asks which net the copper it
  // lands on is (`conductorNets`). That walk scanned every conductor at every step, so the hub's 2,092 vias and their
  // runs took 300 s of a 680 s route. A chain is the walk's worst case: each run lands on the run before it.
  const net = (doc: DocumentBoard) => doc.footprints().find((f) => f.ref === "R2")!.pads.find((p) => p.number === "2")!.net;
  const laid = onBoard((doc) => {
    let at = { x: 26, y: 10 };
    for (let i = 0; i < 600; i++) {
      const next = { x: 26 + ((i + 1) % 2) * 0.5, y: 10 + (i + 1) * 0.05 };
      doc.addRun([at, next], 0.1, "F.Cu", net(doc), endContacts(doc, [at, next], "F.Cu", net(doc)));
      at = next;
    }
  })(run(UNROUTED));
  const doc = new DocumentBoard(laid);
  const chain = doc.tracks().filter((t) => t.widthMm === 0.1);
  assert.equal(chain.length, 600);
  assert.ok(chain.every((t) => t.net === net(doc)), "every run of the chain is on the pad's net");
});

// A RUN'S ROUTING RULE: the track tool keeps the angle it drew a run at (45, 90, any) as the run's rule, and the board
// file says it, `<trace … rule="45" />`. An edit to the run keeps it; a run of rule "any" leaves the attribute out.
test("the track tool's 45° run is written with rule=\"45\"; a drag of its end keeps the rule; rule any is said by no attribute", () => {
  const net = (doc: DocumentBoard) => doc.footprints().find((f) => f.ref === "R2")!.pads.find((p) => p.number === "2")!.net;
  // R2's pin 2 (26, 10) to V1's pin 2 (11, 22) at 45°: a diagonal leg, then a straight one (`routeSegments`).
  const points = [{ x: 26, y: 10 }, { x: 14, y: 22 }, { x: 11, y: 22 }];
  const drawn = written(UNROUTED, onBoard((doc) => doc.addRun(points, 0.25, "F.Cu", net(doc), endContacts(doc, points, "F.Cu", net(doc)), routingRuleOf("45"))));
  const added = oneLine(drawn.slice(UNROUTED.indexOf("  </board>")));
  assert.match(added, /<trace layer="F\.Cu" width=\{0\.25\} points=\{\[\[26, 10\], \[14, 22\], \[11, 22\]\]\} from="\.R2 > \.pin2" to="\.V1 > \.pin2" segmentUuids=\{\[[^\]]*\]\} rule="45" \/>/, "a new run carries its legs' exchange uuids, then its rule");
  const run45 = (text: string) => Object.values(run(text).nodes).find((n) => n.type === CONDUCTOR_NODE_TYPE && (n.inputs.points as unknown[]).length === 3)!;
  assert.equal(run45(drawn).inputs.rule, "45", "the file runs back to the run's rule");
  // Open it, drag its last point, write it back: the points change, the rule stays.
  const dragged = written(drawn, onBoard((doc) => {
    const leg = doc.tracks().find((t) => t.points[0]!.x === 14 && t.points[0]!.y === 22)!.id;
    doc.setTrackEndpoints(leg, [{ x: 14, y: 22 }, { x: 11, y: 22.5 }]);
  }));
  assert.equal(dragged, replaced(drawn, "[11, 22]]", "[11, 22.5]]"));
  assert.equal(run45(dragged).inputs.rule, "45");
  // The rule changed to "any" (the default) takes the attribute out; back to "45" writes it again.
  const setRule = (rule: string) => (g: OpGraph) => {
    const id = Object.values(g.nodes).find((n) => n.type === CONDUCTOR_NODE_TYPE && n.inputs.rule !== "any")?.id ?? Object.values(g.nodes).find((n) => n.type === CONDUCTOR_NODE_TYPE && (n.inputs.points as unknown[]).length === 3)!.id;
    return { ...g, nodes: { ...g.nodes, [id]: { ...g.nodes[id]!, inputs: { ...g.nodes[id]!.inputs, rule } } } };
  };
  const any = written(drawn, setRule("any"));
  assert.equal(any, drawn.replace(/\s*rule="45"/, ""));
  assert.equal(written(any, setRule("45")), drawn);
  // Each angle of the Track tool keeps a rule of the route op: a free run any angle, an arc corner's legs 90°.
  assert.deepEqual(ROUTE_ANGLES.map(routingRuleOf), ["90", "45", "any", "90"]);
  assert.ok(ROUTE_ANGLES.every((angle) => ROUTING_RULES.includes(routingRuleOf(angle))));
});

// A RULE CHANGED ON A DRAWN TRACE (the inspector's or the trace menu's icons): the run keeps its points, the file says
// the new rule, and "any" leaves the attribute out, so a change and its way back give the file back.
test("a trace's rule changed on the board is written as rule=, rewritten, and taken out at any", () => {
  const leg = (doc: DocumentBoard) => doc.tracks().find((t) => t.points[0].x === 11 && t.points[0].y === 10)!.id;
  const setRule = (rule: RoutingRule) => onBoard((doc) => doc.setRunRule(leg(doc), rule));
  const trace = `points={[[11, 10], [24, 10]]} from=".R1 > .pin2" to=".R2 > .pin1"`;
  const at45 = written(PCB, setRule("45"));
  assert.equal(at45, replaced(PCB, `${trace} />`, `${trace} rule="45" />`));
  const at90 = written(at45, setRule("90"));
  assert.equal(at90, replaced(at45, `rule="45"`, `rule="90"`));
  assert.equal(written(at90, setRule("any")), PCB);
  // The same rule again is no edit.
  assert.equal(written(at90, setRule("90")), at90);
});

// A FOOTPRINT CHOSEN ON THIS COMPUTER: it is written beside the circuit as `<stem>.pretty/<name>.kicad_mod`, so the
// board names it by its ref and folder, as one in the drive is named, and the file beside the code holds its pads.
test("a footprint file chosen on this computer is written beside the circuit, and the board names it by its ref", () => {
  const LIB = `(footprint "R_0805" (version 20240108) (generator test) (layer "F.Cu") (attr smd)
  (pad "1" smd rect (at -0.9 0) (size 1 1.4) (layers "F.Cu" "F.Paste" "F.Mask"))
  (pad "2" smd rect (at 0.9 0) (size 1 1.4) (layers "F.Cu" "F.Paste" "F.Mask")))`;
  const named = writtenFootprint("Divider", "R_0805.kicad_mod");
  assert.deepEqual(named, { footprint: "Divider:R_0805", library: "Divider.pretty", path: "Divider.pretty/R_0805.kicad_mod" });
  // The file is written beside the board (`Divider.pretty/R_0805.kicad_mod`); this is what the panel hands the editor.
  const files = new Map([[named.path, LIB]]);
  const once = written(
    UNROUTED,
    (g) => assignLibraryFootprint(g, readParts(g).find((p) => p.params.ref === "R1")!.node.id, LIB, named),
    files,
  );
  const line = `name="R1" footprint="Divider:R_0805" pcbX={10} pcbY={10} library="Divider.pretty"`;
  assert.equal(once, replaced(UNROUTED, `name="R1" footprint="smd-0805" pcbX={10} pcbY={10}`, line));
  // The board runs with the pads the file beside it holds.
  const r1 = readParts(run(once, files)).find((p) => p.params.ref === "R1")!;
  assert.deepEqual(r1.params.pins.map((p) => [p.number, p.pad?.size.w, p.pad?.size.h]), [["1", 1, 1.4], ["2", 1, 1.4]]);
  // The same footprint again is no edit: the file says what the part already has.
  assert.equal(written(once, (g) => assignLibraryFootprint(g, readParts(g).find((p) => p.params.ref === "R1")!.node.id, LIB, named), files), once);
  // A name is a name: a file that is not a `.kicad_mod`, or one whose name holds a path, is refused by name.
  assert.match((() => { try { writtenFootprint("Divider", "R_0805.txt"); return ""; } catch (e) { return String(e); } })(), /is not a \.kicad_mod file/);
  assert.match((() => { try { writtenFootprint("Divider", "a:b.kicad_mod"); return ""; } catch (e) { return String(e); } })(), /names no footprint/);
});

test("a via written by hand on a board whose schematic owns the nets has the net of the pad it is plated into", () => {
  // R1's pin 2 is OUT, at (11, 10). The via is written in the file and says which pad it is plated into; the board
  // takes its net from that pad (`terminalConductorNets`), as a via the router lays does from its runs.
  const text = replaced(
    UNROUTED,
    `name="V1" footprint="smd-0805" pcbX={10} pcbY={22} />`,
    `name="V1" footprint="smd-0805" pcbX={10} pcbY={22} />
    <via name="VOUT" pcbX={11} pcbY={10} drill={0.3} diameter={0.6} layers={["F.Cu", "B.Cu"]} pads={[".R1 > .pin2"]} />`,
  );
  const board = new DocumentBoard(run(text));
  const [via] = board.vias();
  assert.ok(via, "the file's via is on the board");
  const out = board.footprints().find((f) => f.ref === "R1")!.pads.find((p) => p.number === "2")!.net;
  assert.equal(via.net, out, "the via is on the net of the pad it is plated into");
  assert.equal(board.netName(via.net), "OUT");
});

test("a trace a local helper returns is not removed: the file still runs, and the refusal names the element", () => {
  const trace = '<trace layer="F.Cu" width={0.25} points={[[11, 10], [24, 10]]} from=".R1 > .pin2" to=".R2 > .pin1" />';
  const text = `const Trace = () => ${trace};\n${replaced(PCB, trace, "<Trace />")}`;
  const reason = refused(text, onBoard((doc) => assert.ok(doc.removeElement(doc.tracks().find((t) => t.points[0]!.x === 11 && t.points[0]!.y === 10)!.id))));
  assert.match(reason, /<trace> in line 1/);
});
