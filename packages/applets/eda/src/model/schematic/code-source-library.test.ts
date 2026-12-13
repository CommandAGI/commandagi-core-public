// A SCHEMATIC IN CODE THAT NAMES LIBRARY PARTS, PLACES SEVERAL UNITS, MIRRORS, AND HOLDS A CODE PART — golden
// write-backs on a synthetic library (`__fixtures__/opamps.kicad_sym`: a dual op-amp whose rails are common to both
// units, and a small resistor). Each case edits the graph as the sheet does (the library panel's addLibraryPart, the
// symbol tool's placeSymbolUnit per unit, a drag of one unit, the wire tool), writes it back, and checks the smallest
// text change and the round trip: the file runs, its library is read, and it declares the edited sheet.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/schematic/code-source-library.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { readParts } from "../circuit";
import { addIdealPart, editPartValue, moveSheetSymbol, resolveIdealSymbols } from "./authoring";
import { addLibraryPart, assignLibraryFootprint, libraryBeside, resolveLibrarySymbols, writtenLibrary } from "./library-authoring";
import { createBoard, placeBoardPart } from "./board-authoring";
import { placeSymbolUnit } from "./commands";
import { pinPoint, readPlacements, sheetNets, sheetTopology } from "./sheet";
import { CODE_PART, LIBRARY, SYMBOLS, buffer, placementOf, withLibrary } from "./library.test-util";
import { partIndex } from "./bind";
import { emptySheet, sheetMeaning, writeBackSheet } from "./code-source";
import { openCodeDocument, writeBackCode, codeMeaning, evaluateCodeDocument, withFiles, type CodeDeps } from "../code-document";

const DIVIDER = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/eda/code/Divider.sch.tsx", import.meta.url), "utf8");
const PATH = "Buffer.sch.tsx";

const run = (text: string): OpGraph =>
  text.trim() ? withLibrary(resolveIdealSymbols(runCodeSource({ path: PATH, source: text, inputs: {} }).graph)) : emptySheet("Buffer");
function written(text: string, edit: (g: OpGraph) => OpGraph): string {
  const before = run(text);
  const after = edit(before);
  const r = writeBackSheet(text, before, after, "Buffer");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(sheetMeaning(run(r.text)), sheetMeaning(after), "the written file declares the edited sheet");
  return r.text;
}
const ok = (r: { kind: string; graph?: OpGraph }) => {
  if (r.kind !== "ok") assert.fail(JSON.stringify(r));
  return r.graph!;
};

/** A written element longer than a line has one attribute per line: read with each element on one line. */
const oneLine = (text: string) => text.replace(/\n\s*(?=[A-Za-z][\w-]*(?:=|\s|\/>|>)|\/>)/g, " ");

test("a library part from the drive is named by its ref and its library; its second unit is a <unit>; wires land on each unit's pins", () => {
  const text = written("", buffer);
  const flat = oneLine(text);
  assert.match(flat, /<part name="U1" symbol="opamps:OPAMP_DUAL" library="opamps.kicad_sym" value="OPAMP_DUAL" schX=\{50\.8\} schY=\{50\.8\} \/>/);
  assert.match(flat, /<part name="R1" symbol="opamps:R_Small" library="opamps.kicad_sym" value="R_Small" schX=\{76\.2\} schY=\{76\.2\} \/>/);
  assert.match(text, /<unit part="U1" unit=\{2\} schX=\{101\.6\} schY=\{50\.8\} \/>/);
  assert.match(text, /<trace from="\.R1 > \.pin1" to="\.U1 > \.pin1" \/>/);
  assert.doesNotMatch(text, /pins|at=|symbolArtwork/, "the file holds refs, no pin geometry and no body");
  // The run reads the library: U1's two units are two placements of one part, and the netlist is per part.
  const g = run(text);
  const u1 = readParts(g).find((p) => p.params.ref === "U1")!;
  assert.equal(u1.params.units, 2);
  assert.equal(u1.params.pins.length, 8);
  assert.deepEqual(readPlacements(g, partIndex(g)).filter((p) => p.part?.params.ref === "U1").map((p) => [p.node.label, p.params.unit]).sort(), [["U1A", 1], ["U1B", 2]]);
  const nets = sheetNets(sheetTopology(g, partIndex(g)));
  const joined = (a: string, b: string) => nets.some((n) => n.pins.some((p) => `${p.ref}.${p.number}` === a) && n.pins.some((p) => `${p.ref}.${p.number}` === b));
  assert.ok(joined("U1.1", "R1.1") && joined("R1.2", "U1.5"), "the wires bind unit A's output and unit B's input of one part");
});

test("moving, rotating and mirroring one unit rewrites that unit's element and nothing else", () => {
  const text = written("", buffer);
  const moved = written(text, (g) => moveSheetSymbol(g, placementOf(g, "U1", 2).node.id, { x: 114.3, y: 50.8 }));
  assert.equal(moved, text.replace("unit={2} schX={101.6}", "unit={2} schX={114.3}"));
  const turned = written(moved, (g) => moveSheetSymbol(g, placementOf(g, "U1", 2).node.id, { x: 114.3, y: 50.8 }, 180));
  assert.equal(turned, moved.replace("schX={114.3} schY={50.8} />", "schX={114.3} schY={50.8} schRotation={180} />"));
  // The mirror is the sheet's own gesture (`moveSheetSymbol`), not a hand-edited graph: a mirror read from a file is
  // written back, and a symbol the sheet mirrored must be written back the same way.
  const tips = (g: OpGraph) => {
    const p = placementOf(g, "U1", 1);
    return p.pins.filter((pin) => pin.sym).map((pin) => pinPoint(pin.sym!, p.params));
  };
  const unmirrored = tips(run(turned));
  const mirrored = written(turned, (g) => moveSheetSymbol(g, placementOf(g, "U1", 1).node.id, { x: 50.8, y: 50.8 }, 0, "x"));
  assert.equal(oneLine(mirrored), oneLine(turned).replace('value="OPAMP_DUAL" schX={50.8} schY={50.8} />', 'value="OPAMP_DUAL" schX={50.8} schY={50.8} schMirror="x" />'));
  // The gesture moves every pin of the unit, and the wire bound to one follows it (the net is the binding, not the point).
  assert.notDeepEqual(tips(run(mirrored)), unmirrored);
  assert.equal(placementOf(run(mirrored), "U1", 1).params.mirror, "x");
  const flipped = moveSheetSymbol(run(mirrored), placementOf(run(mirrored), "U1", 1).node.id, { x: 50.8, y: 50.8 }, 0, "y");
  assert.equal(placementOf(flipped, "U1", 1).params.mirror, "y");
  // Turning the mirror off writes the attribute away, leaving the file as it was before the mirror.
  const plain = written(mirrored, (g) => moveSheetSymbol(g, placementOf(g, "U1", 1).node.id, { x: 50.8, y: 50.8 }, 0, ""));
  assert.equal(oneLine(plain), oneLine(turned));
  // A value typed in the sheet is the part's `value`.
  assert.match(oneLine(written(mirrored, (g) => editPartValue(g, "R1", "4k7"))), /symbol="opamps:R_Small" library="opamps.kicad_sym" value="4k7"/);
});

test("a unit's De Morgan body style is written into its element and read back", () => {
  const text = written("", buffer);
  /** The graph edit the placement command makes: one unit of U1 shown in another body style. */
  const inStyle = (g: OpGraph, unit: number, style: number) => {
    const p = placementOf(g, "U1", unit);
    return { ...g, nodes: { ...g.nodes, [p.node.id]: { ...p.node, inputs: { ...p.node.inputs, style } } } };
  };
  // A further unit's element carries the style it shows (`<unit … schStyle={2}>`), and only the change is written.
  const styled = written(text, (g) => inStyle(g, 2, 2));
  assert.equal(oneLine(styled), oneLine(text).replace("unit={2} schX={101.6} schY={50.8} />", "unit={2} schX={101.6} schY={50.8} schStyle={2} />"));
  assert.equal(placementOf(run(styled), "U1", 2).params.style, 2, "the run reads the style the file says");
  // Unit 1 is the part's own element: its style is written there, beside its place on the sheet.
  assert.match(oneLine(written(text, (g) => inStyle(g, 1, 2))), /value="OPAMP_DUAL" schX=\{50\.8\} schY=\{50\.8\} schStyle=\{2\} \/>/);
  // Style 1 is the format's default: taking the style back writes the attribute away, as the mirror does.
  assert.equal(oneLine(written(styled, (g) => inStyle(g, 2, 1))), oneLine(text));
  // A file that states the style is declared with it, unchanged by a write-back that edits nothing else.
  assert.equal(written(styled, (g) => g), styled);
});

test("unplacing a unit removes its <unit>; a part from a library chosen on this computer is refused, naming why", () => {
  const text = written("", buffer);
  const g0 = run(text);
  // The wire on unit B's pin goes with it, as the sheet removes a placement's wires.
  const unplaced = written(text, (g) => {
    const id = placementOf(g, "U1", 2).node.id;
    const nodes = { ...g.nodes };
    delete nodes[id];
    for (const n of Object.values(nodes)) if (JSON.stringify(n.inputs).includes(`"${id}"`)) delete nodes[n.id];
    return { ...g, nodes };
  });
  assert.doesNotMatch(unplaced, /<unit /);
  assert.ok(unplaced.length < text.length);
  const local = addLibraryPart(g0, SYMBOLS.get("R_Small")!, "opamps");
  const r = writeBackSheet(text, g0, local.graph, "Buffer");
  assert.equal(r.kind, "refused");
  assert.match(r.kind === "refused" ? r.reason : "", /^R2 is the library symbol opamps:R_Small from a library that is not a file in the drive/);
});

test("a library chosen on this computer is written beside the circuit and named by its path", async () => {
  // The library panel's own rule: the file keeps its name, because a library's nickname is its file's name.
  const chosen = writtenLibrary("opamps.kicad_sym");
  assert.deepEqual(chosen, { library: "opamps.kicad_sym", path: "opamps.kicad_sym" });
  assert.throws(() => writtenLibrary("R_0805.kicad_mod"), /is not a \.kicad_sym file/);
  assert.throws(() => writtenLibrary("a:b.kicad_sym"), /names no library/);
  assert.throws(() => writtenLibrary(".kicad_sym"), /names no library/);
  // What the panel writes beside the circuit: the file when there is none, nothing when the same file is there, and
  // a refusal (never an overwrite) when a file of that name holds another library.
  const wrote: string[] = [];
  const beside = (there: Record<string, string>) =>
    libraryBeside({
      fileName: "/somewhere/else/opamps.kicad_sym",
      text: LIBRARY,
      read: async (path) => there[path] ?? null,
      write: async (path) => void wrote.push(path),
    });
  const besideFiles: Record<string, string> = {};
  assert.deepEqual(await beside(besideFiles), { exists: false, library: "opamps.kicad_sym", path: "opamps.kicad_sym" });
  assert.deepEqual(wrote, ["opamps.kicad_sym"], "the library was written beside the circuit");
  assert.deepEqual(await beside({ "opamps.kicad_sym": LIBRARY }), { exists: false, library: "opamps.kicad_sym", path: "opamps.kicad_sym" });
  assert.deepEqual(wrote, ["opamps.kicad_sym"], "a file of the name with the same text is not written again");
  assert.deepEqual(await beside({ "opamps.kicad_sym": "(kicad_symbol_lib (symbol \"OTHER\"))" }), { exists: true, path: "opamps.kicad_sym" });
  assert.deepEqual(wrote, ["opamps.kicad_sym"], "a file of the name with other text is never overwritten");
  // What the panel does after writing the file: a part added from it names the library by that path, so the file
  // says `<part library>` and the run reads the symbol's pins from beside the circuit (no copy in the file).
  const files: Record<string, string> = { [PATH]: "", [chosen.path]: LIBRARY };
  const g0 = emptySheet("Buffer");
  const added = addLibraryPart(g0, SYMBOLS.get("R_Small")!, "opamps", 1, chosen.path);
  const r = writeBackSheet("", g0, added.graph, "Buffer");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.match(oneLine(r.text), /<part name="R1" symbol="opamps:R_Small" library="opamps\.kicad_sym"/);
  const deps: CodeDeps = { read: async (p) => files[p] ?? null, run: async (path, source, inputs) => runCodeSource({ path, source, inputs: inputs ?? {} }).graph };
  const doc = await openCodeDocument(PATH, r.text, deps);
  const r1 = readParts(doc.graph).find((p) => p.params.ref === "R1")!;
  assert.equal(r1.params.library, "opamps.kicad_sym");
  assert.deepEqual(r1.params.pins.map((p) => p.number), SYMBOLS.get("R_Small")!.pins.map((p) => p.number), "the pins are the written library's");
  // The written file is the one the run read: a different library beside the circuit would be another circuit.
  delete files[chosen.path];
  await assert.rejects(openCodeDocument(PATH, r.text, deps), /cannot be read/);
});

test("a code part is a <code> element: its inputs are an attribute, and what it declares is written into its own file", async () => {
  // The first edit of an empty file names a code part (a circuit written as code, `circuitToCode`).
  const r = writeBackSheet("", emptySheet("Buffer"), CODE_PART, "Buffer");
  assert.equal(r.kind, "ok");
  const text = r.kind === "ok" ? r.text : "";
  assert.match(text, /<code name="divider" source="Divider.sch.tsx" inputs=\{\{ scale: 2 \}\} \/>/);
  const files: Record<string, string> = { [PATH]: text, "Divider.sch.tsx": DIVIDER, "opamps.kicad_sym": LIBRARY };
  const deps: CodeDeps = { read: async (p) => files[p] ?? null, run: async (path, source, inputs) => runCodeSource({ path, source, inputs: inputs ?? {} }).graph };
  const doc = await openCodeDocument(PATH, text, deps);
  assert.deepEqual(doc.files.map((f) => f.path), [PATH, "Divider.sch.tsx"], "the code part's file is one of the document's");
  assert.ok(readParts(doc.graph).some((p) => p.node.id === "divider/R1"), "what the code part declares is merged under its id");
  // An edit to a declared part goes into the code part's file; the schematic's own file does not change.
  const edited = editPartValue(doc.graph, "divider/R1", "4k7");
  const w = writeBackCode(doc, edited);
  assert.equal(w.kind, "ok");
  if (w.kind !== "ok") return;
  assert.deepEqual(w.writes.map((x) => x.path), ["Divider.sch.tsx"]);
  assert.match(w.writes[0]!.text, /name="R1" resistance="4k7"/);
  const again = await evaluateCodeDocument(withFiles(doc, w.writes), deps);
  assert.equal(codeMeaning("sch", again.graph), codeMeaning("sch", edited), "the written files declare the edited circuit");
  // Its inputs are the <code>'s attribute; adding a part beside it writes the schematic's own file.
  const inputs = writeBackCode(doc, { ...doc.graph, nodes: { ...doc.graph.nodes, divider: { ...doc.graph.nodes.divider!, inputs: { source: "Divider.sch.tsx", scale: 3 } } } });
  assert.equal(inputs.kind === "ok" && inputs.writes[0]!.text, text.replace("inputs={{ scale: 2 }}", "inputs={{ scale: 3 }}"));
  const added = addIdealPart(doc.graph, "C");
  const own = writeBackCode(doc, ok(placeSymbolUnit(added.graph, { part: added.part, at: { x: 25.4, y: 25.4 } })));
  assert.equal(own.kind === "ok" && own.writes.map((x) => x.path).join(), PATH);
  // With no part to follow yet, the new part is the group's last child.
  assert.match(own.kind === "ok" ? own.writes[0]!.text : "", /<code name="divider" source="Divider.sch.tsx" inputs=\{\{ scale: 2 \}\} \/>\n {4}<capacitor name="C1" capacitance="100n" schX=\{25\.4\} schY=\{25\.4\} \/>/);
});

test("a library or symbol that is not there, and a pin on no placed unit, are errors that name them", () => {
  const sheet = (body: string) => `export default () => (\n  <group name="B">\n${body}\n  </group>\n);\n`;
  const resolve = (text: string, libs = new Map([["opamps.kicad_sym", SYMBOLS]])) =>
    resolveLibrarySymbols(runCodeSource({ path: PATH, source: text, inputs: {} }).graph, libs);
  const u1 = `    <part name="U1" symbol="opamps:OPAMP_DUAL" library="opamps.kicad_sym" schX={50.8} schY={50.8} />`;
  assert.throws(() => resolve(sheet(u1), new Map()), /U1: its library opamps.kicad_sym cannot be read/);
  assert.throws(() => resolve(sheet(u1.replace("OPAMP_DUAL", "NOPE"))), /opamps.kicad_sym has no symbol NOPE/);
  assert.throws(() => resolve(sheet(`${u1}\n    <netlabel net="OUT" connection=".U1 > .pin7" />`)), /U1's pin 7 is on unit 2, which is not placed/);
  assert.throws(() => resolve(sheet(`${u1}\n    <unit part="U1" unit={3} schX={0} schY={0} />`)), /units 1 to 2, not unit 3/);
  // A pin common to both units lands on the lowest unit placed.
  const g = resolve(sheet(`${u1}\n    <unit part="U1" unit={2} schX={101.6} schY={50.8} />\n    <netlabel net="VCC" connection=".U1 > .pin8" />`));
  assert.equal((g.nodes.lbl_VCC!.inputs.on as { wire: { node: string } }).wire.node, "sym_U1_1");
});

test("on a board in code, a part whose footprint and place a code part declares is that file's: its move is refused, naming it", async () => {
  const BLINKER = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/eda/code/blinker.circuit.ts", import.meta.url), "utf8");
  const sch = `export default () => (\n  <group name="Blinker">\n    <code name="blinker" source="blinker.circuit.ts" inputs={{ resistor: "330" }} />\n  </group>\n);\n`;
  const files: Record<string, string> = { "Blinker.sch.tsx": sch, "blinker.circuit.ts": BLINKER, "Blinker.pcb.tsx": "" };
  const deps: CodeDeps = { read: async (p) => files[p] ?? null, run: async (path, source, inputs) => runCodeSource({ path, source, inputs: inputs ?? {} }).graph };
  const doc = await openCodeDocument("Blinker.pcb.tsx", "", deps);
  assert.ok(readParts(doc.graph).some((p) => p.params.ref === "R1" && p.params.placement), "the code part places R1 on its board");
  const r = writeBackCode(doc, placeBoardPart(doc.graph, "blinker/part_R1", 9, 9, 0, "top"));
  assert.equal(r.kind, "refused");
  assert.equal(r.kind === "refused" && r.reason, "R1's footprint and place on the board are declared by blinker.circuit.ts; edit them there");
});

test("a board in code names a library footprint by its ref and its .pretty folder; its pads are the library's", async () => {
  const MOD = readFileSync(new URL("../__fixtures__/footprints.pretty/R_0805.kicad_mod", import.meta.url), "utf8");
  const files: Record<string, string> = { "Divider.sch.tsx": DIVIDER, "Divider.pcb.tsx": "", "footprints.pretty/R_0805.kicad_mod": MOD };
  const deps: CodeDeps = { read: async (p) => files[p] ?? null, run: async (path, source, inputs) => runCodeSource({ path, source, inputs: inputs ?? {} }).graph };
  const doc = await openCodeDocument("Divider.pcb.tsx", "", deps);
  const named = { footprint: "footprints:R_0805", library: "footprints.pretty" };
  const next = placeBoardPart(assignLibraryFootprint(createBoard(doc.graph, 40, 30, 1.5, 0.035), "R1", MOD, named), "R1", 10, 10, 0, "top");
  const w = writeBackCode(doc, next);
  if (w.kind !== "ok") assert.fail(w.reason);
  assert.match(w.writes[0]!.text, /<component\s+name="R1"\s+footprint="footprints:R_0805"\s+library="footprints.pretty"\s+pcbX=\{10\}\s+pcbY=\{10\}\s+refAt=\{\[0, -1\.65\]\}\s+\/>/);
  assert.doesNotMatch(w.writes[0]!.text, /pad|0\.9125/, "the file holds the ref, not the pads");
  const again = await evaluateCodeDocument(withFiles(doc, w.writes), deps);
  assert.equal(codeMeaning("pcb", again.graph), codeMeaning("pcb", next), "the board's run reads the pads from the library");
  assert.equal(readParts(again.graph).find((p) => p.params.ref === "R1")!.params.pins[0]!.pad!.at.x, -0.9125);
  const moved = writeBackCode(again, placeBoardPart(again.graph, "R1", 12.5, 10, 0, "top"));
  assert.equal(moved.kind === "ok" && moved.writes[0]!.text, w.writes[0]!.text.replace("pcbX={10}", "pcbX={12.5}"));
  delete files["footprints.pretty/R_0805.kicad_mod"];
  await assert.rejects(evaluateCodeDocument(withFiles(doc, w.writes), deps), /R1: its footprint footprints:R_0805 is read from footprints.pretty\/R_0805.kicad_mod, which cannot be read/);
});
