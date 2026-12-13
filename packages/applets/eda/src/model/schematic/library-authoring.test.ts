import test from "node:test";
import assert from "node:assert/strict";
import { blankCircuit, readNets, readParts } from "../circuit";
import { readSymbolLibrary, addLibraryPart, assignLibraryFootprint } from "./library-authoring";
import { placeSymbolUnit } from "./commands";
import { drawnPins } from "./scene";
import { partIndex } from "./bind";
import { readFileSync } from "node:fs";
import { importKicad } from "../kicad-import";
import { exportKicadMod } from "../kicad-export";
import { head, serialize } from "../../lib/core/sexpr";

const library = `(kicad_symbol_lib (version 20231120)
  (symbol "R" (property "Reference" "R") (property "Value" "1k")
    (symbol "R_0_1" (rectangle (start -2.54 -1.27) (end 2.54 1.27) (fill (type none))))
    (symbol "R_1_1"
      (pin passive line (at -5.08 0 0) (length 2.54) (name "~") (number "1"))
      (pin passive line (at 5.08 0 180) (length 2.54) (name "~") (number "2"))))
  (symbol "R_2k" (extends "R") (property "Value" "2k")))`;
const footprint = `(footprint "R_0805" (layer "F.Cu") (attr smd)
  (fp_rect (start -1.8 -1) (end 1.8 1) (stroke (width .12) (type default)) (fill none) (layer "F.SilkS"))
  (pad "2" smd rect (at 1 0) (size 1.2 1.4) (layers "F.Cu" "F.Paste" "F.Mask"))
  (pad "1" smd rect (at -1 0) (size 1.2 1.4) (layers "F.Cu" "F.Paste" "F.Mask")))`;

test("an imported board's footprint library preserves its pin functions when reopened", () => {
  const pcbText = readFileSync(new URL("../__fixtures__/interf_u.kicad_pcb", import.meta.url), "utf8");
  const { graph } = importKicad({ pcbText });
  const functions = (p: ReturnType<typeof readParts>[number]) => p.params.pins.flatMap(pin =>
    (pin.pad?.foreign ?? []).filter(form => head(form) === "pinfunction").map(form => [pin.number, serialize(form)]),
  );
  const part = readParts(graph).find(p => functions(p).length)!;
  assert.ok(part, "the KiCad fixture has a connector with named pin functions");
  const reopened = assignLibraryFootprint(graph, part.node.id, exportKicadMod(part.params));
  assert.deepEqual(functions(readParts(reopened).find(p => p.node.id === part.node.id)!), functions(part));
  assert.deepEqual(readNets(reopened), readNets(graph), "reading a library does not change circuit connectivity");
});

test("real KiCad library pins retain connection points and inherited artwork through native placement", () => {
  const symbols = readSymbolLibrary(library);
  let { graph, part } = addLibraryPart(blankCircuit(), symbols.get("R_2k")!, "Device");
  const placed = placeSymbolUnit(graph, { part, at: { x: 12.7, y: 12.7 } });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  graph = placed.graph;
  const pins = drawnPins(graph, partIndex(graph));
  assert.equal(pins.length, 2);
  assert.ok(Math.abs(pins[0]!.tip.x - 7.62) < 1e-9);
  assert.ok(Math.abs(pins[1]!.tip.x - 17.78) < 1e-9);
  assert.equal(readParts(graph)[0]!.params.value, "2k");
  assert.ok(readParts(graph)[0]!.params.symbolArtwork!.length);
  const bound = assignLibraryFootprint(graph, part, footprint);
  const physical = readParts(bound)[0]!;
  assert.deepEqual(
    physical.params.pins.map((p) => p.id),
    readParts(graph)[0]!.params.pins.map((p) => p.id),
  );
  assert.equal(physical.params.pins[0]!.pad!.at.x, -1);
  assert.equal(physical.params.pins[1]!.pad!.at.x, 1);
  assert.equal(physical.params.placement, undefined);
  assert.ok(physical.params.boardArtwork!.graphics.length);
  assert.throws(
    () => assignLibraryFootprint(bound, part, footprint.replace('(pad "2"', '(pad "3"')),
    /no matching symbol pin/,
  );
});

test("a part whose body is drawn and whose library is not a file in the drive writes a library holding the drawing", async () => {
  const { circuitToCode } = await import("../circuit-code");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  // Chosen on this computer: the browser gives a file's name, not its path, so the part names no library file.
  const added = addLibraryPart(blankCircuit(), readSymbolLibrary(library).get("R")!, "Device");
  const placed = placeSymbolUnit(added.graph, { part: added.part, at: { x: 12.7, y: 12.7 } });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  const run = async (path: string, source: string) => runCodeSource({ path: path.split("/").pop()!, source, inputs: {} }).graph;
  const written = await circuitToCode(placed.graph, "R", { read: async () => null, run });
  assert.equal(written.kind, "ok", written.kind === "refused" ? written.reason : "");
  if (written.kind !== "ok") return;
  const lib = written.files.find((f) => f.path === "R.kicad_sym");
  assert.ok(lib, "the drawn body is written into the circuit's own library");
  // The library's rectangle comes back as the four corners of one polyline, in the symbol's own millimetres, and the
  // part now names the file: the written files run again to the same circuit (circuitToCode compared them by meaning).
  assert.match(lib.text, /\(symbol "R_0_1"\s+\(polyline \(pts \(xy -2\.54 -1\.27\) \(xy 2\.54 -1\.27\) \(xy 2\.54 1\.27\) \(xy -2\.54 1\.27\) \(xy -2\.54 -1\.27\)\) \(stroke \(width 0\.15\) \(type default\)\) \(fill \(type none\)\)\)/);
  assert.match(written.files.find((f) => f.path.endsWith(".sch.tsx"))!.text, /library="R\.kicad_sym"/);
});

test("library errors refuse ambiguous electrical identity and cyclic inheritance", () => {
  assert.throws(
    () =>
      readSymbolLibrary('(kicad_symbol_lib (symbol "A" (extends "B")) (symbol "B" (extends "A")))'),
    /cycle/,
  );
  const duplicated = readSymbolLibrary(library.replace('(number "2")', '(number "1")'));
  assert.throws(
    () => addLibraryPart(blankCircuit(), duplicated.get("R")!, "Device"),
    /Ambiguous symbol pin/,
  );
});

test("symbol extraction from a library text resolves inherited units through the same symbol parser", async () => {
  const { extractSymbolDef } = await import("../../ui/lib/libs/sym-index");
  const { parseSymbolLib } = await import("../../ui/lib/libs/sym-lib");
  const extracted = extractSymbolDef(library, "R_2k");
  assert.ok(extracted);
  const symbol = parseSymbolLib(extracted).get("R_2k")!;
  assert.equal(symbol.pins.length, 2);
  assert.equal(symbol.pins[0]!.unit, 1);
  assert.equal(symbol.pins[0]!.at.x, -2.54);
  assert.equal(symbol.pins[0]!.rot, 180);
  assert.equal(symbol.graphics.length, 1);
});
