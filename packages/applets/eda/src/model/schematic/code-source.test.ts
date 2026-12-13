// A SCHEMATIC IN CODE, EDITED WITH THE SHEET'S OWN GESTURES — golden rewrites of the shipped `Divider.sch.tsx`
// (working/home+user-commandagi+examples/eda/code). Each case runs the file through the sandbox's runner (the SDK reads its JSX), edits the
// graph the way the sheet does (moveSheetSymbol, addIdealPart + the symbol tool, the wire tool, delete), writes the
// edit back, and checks two things: the new text is exactly the old text with the smallest change (comments and
// formatting kept), and the new text runs to the edited sheet (the round trip: the file says what the editor shows).
// The refusals are the named non-literal cases: a computed attribute, an element in a loop, a library symbol.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/schematic/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { readParts, setPartField } from "../circuit";
import { addIdealPart, editPartValue, moveSheetSymbol, simulateSheet, resolveIdealSymbols } from "./authoring";
import { removeSheetComponent } from "./remove-component";
import { editSourceExcitation } from "./analysis";
import { sheetHost } from "./host";
import { pinPoint, placementParams, readPlacements } from "./sheet";
import { partIndex } from "./bind";
import { adoptIds, emptySheet, sheetMeaning, writeBackSheet } from "./code-source";

const DIVIDER = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/eda/code/Divider.sch.tsx", import.meta.url), "utf8");
const PATH = "Divider.sch.tsx";

const run = (text: string): OpGraph =>
  text.trim() ? resolveIdealSymbols(runCodeSource({ path: PATH, source: text, inputs: {} }).graph) : emptySheet("Divider");

/** Write `edit` back into `text`; the result must run to the edited sheet. → the new text. */
function written(text: string, edit: (g: OpGraph) => OpGraph): string {
  const before = run(text);
  const after = edit(before);
  const r = writeBackSheet(text, before, after, "Divider");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(sheetMeaning(run(r.text)), sheetMeaning(after), "the written file declares the edited sheet");
  return r.text;
}
function refused(text: string, edit: (g: OpGraph) => OpGraph): string {
  const before = run(text);
  const r = writeBackSheet(text, before, edit(before), "Divider");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
/** The sheet's gestures over a graph, as the editor drives them. */
function gestures(graph: OpGraph, pending: { part: string } | null = null) {
  const state = { graph };
  const host = sheetHost({ graph: () => state.graph, commit: (g) => void (state.graph = g), pendingSymbol: () => pending });
  return { host, state };
}
/** Where pin `number` of `ref` is drawn. */
function pinAt(graph: OpGraph, ref: string, number: string) {
  const placement = readPlacements(graph, partIndex(graph)).find((p) => p.part?.params.ref === ref)!;
  return pinPoint(placement.pins.find((p) => p.number === number)!.sym!, placement.params);
}
const symbolOf = (graph: OpGraph, ref: string) => readPlacements(graph, partIndex(graph)).find((p) => p.part?.params.ref === ref)!.node.id;
/** The text with one replacement, which must be found exactly once. */
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}

test("the shipped divider runs to a wired sheet that simulates to V·R2/(R1+R2)", () => {
  const g = run(DIVIDER);
  assert.deepEqual(readParts(g).map((p) => p.params.ref), ["#PWR1", "R1", "R2", "V1"]);
  const out = simulateSheet(g).voltages.find((v) => v.name === "OUT")!;
  assert.ok(Math.abs(out.volts - (9 * 1.5) / (3 + 1.5)) < 1e-6, `OUT is ${out.volts} V`);
});

test("a drag rewrites the two position literals and nothing else (a multi-line element keeps its lines)", () => {
  const text = written(DIVIDER, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 152.4, y: 76.2 }));
  assert.equal(text, replaced(DIVIDER, "      schX={139.7}\n      schY={88.9}", "      schX={152.4}\n      schY={76.2}"));
});

test("a rotation adds schRotation where it was absent; a second one rewrites it", () => {
  const rotate = (g: OpGraph) => {
    const id = symbolOf(g, "R1"), p = placementParams(g.nodes[id]!);
    return moveSheetSymbol(g, id, p.at, (p.rot + 90) % 360);
  };
  const once = written(DIVIDER, rotate);
  assert.equal(once, replaced(DIVIDER, `resistance="3k" schX={114.3} schY={88.9} />`, `resistance="3k" schX={114.3} schY={88.9} schRotation={90} />`));
  assert.equal(written(once, rotate), replaced(once, "schRotation={90}", "schRotation={180}"));
});

test("a value typed in the sheet keeps the attribute's quotes", () => {
  const text = written(DIVIDER, (g) => editPartValue(g, "R2", "6k"));
  assert.equal(text, replaced(DIVIDER, `resistance="1.5k"`, `resistance="6k"`));
});

test("a source's excitation is an object literal attribute", () => {
  const text = written(DIVIDER, (g) => editSourceExcitation(g, "V1", { acMagnitude: 1, acPhase: 0 }));
  assert.equal(text, replaced(DIVIDER, `voltage="9" schX={114.3} schY={114.3} />`, `voltage="9" schX={114.3} schY={114.3} excitation={{ acMagnitude: 1, acPhase: 0 }} />`));
});

test("adding a part and placing it with the symbol tool writes one element after the last part", () => {
  const text = written(DIVIDER, (g) => {
    const added = addIdealPart(g, "C");
    const { host, state } = gestures(added.graph, { part: added.part });
    const r = host.placeSymbol({ x: 165.1, y: 88.9 });
    assert.equal(r.kind, "ok", JSON.stringify(r));
    return state.graph;
  });
  assert.equal(
    text,
    replaced(DIVIDER, `    <ground name="#PWR1" schX={139.7} schY={114.3} />\n`, `    <ground name="#PWR1" schX={139.7} schY={114.3} />\n    <capacitor name="C1" capacitance="100n" schX={165.1} schY={88.9} />\n`),
  );
});

test("a wire drawn between two pins is a <trace> after the last trace and netlabel", () => {
  const text = written(DIVIDER, (g) => {
    const { host, state } = gestures(g);
    const r = host.connect(pinAt(g, "R2", "2"), pinAt(g, "V1", "2"));
    assert.equal(r.kind, "ok", JSON.stringify(r));
    return state.graph;
  });
  assert.equal(
    text,
    replaced(DIVIDER, `    <netlabel net="OUT" connection=".R1 > .pin2" />\n`, `    <netlabel net="OUT" connection=".R1 > .pin2" />\n    <trace from=".R2 > .pin2" to=".V1 > .pin2" />\n`),
  );
});

test("deleting a wire removes its line; deleting a part removes its element and the traces it held", () => {
  const unwired = written(DIVIDER, (g) => {
    const wire = Object.values(g.nodes).find((n) => n.type === "sch.wire" && JSON.stringify(n.inputs).includes("sym_R2_1") && JSON.stringify(n.inputs).includes("PWR1"))!;
    const { host, state } = gestures(g);
    assert.equal(host.remove(wire.id).kind, "ok");
    return state.graph;
  });
  assert.equal(unwired, replaced(DIVIDER, `    <trace from=".R2 > .pin2" to=".#PWR1 > .pin1" />\n`, ""));

  const without = written(DIVIDER, (g) => removeSheetComponent(g, "R2"));
  let expected = replaced(DIVIDER, `    <resistor\n      name="R2"\n      resistance="1.5k"\n      schX={139.7}\n      schY={88.9}\n    />\n`, "");
  expected = replaced(expected, `    <trace from=".R1 > .pin2" to=".R2 > .pin1" />\n`, "");
  expected = replaced(expected, `    <trace from=".R2 > .pin2" to=".#PWR1 > .pin1" />\n`, "");
  assert.equal(without, expected);
});

test("an empty file becomes a schematic on its first edit, and each later edit lands in it", () => {
  let text = written("", (g) => {
    const added = addIdealPart(g, "R");
    const { host, state } = gestures(added.graph, { part: added.part });
    assert.equal(host.placeSymbol({ x: 127, y: 101.6 }).kind, "ok");
    return state.graph;
  });
  assert.match(text, /^\/\/ Divider: a schematic in code/);
  assert.match(text, /\n  <group name="Divider">\n    <resistor name="R1" resistance="1k" schX=\{127\} schY=\{101\.6\} \/>\n  <\/group>\n/);
  text = written(text, (g) => {
    const added = addIdealPart(g, "GND");
    const { host, state } = gestures(added.graph, { part: added.part });
    assert.equal(host.placeSymbol({ x: 152.4, y: 101.6 }).kind, "ok");
    const wire = host.connect(pinAt(state.graph, "R1", "2"), pinAt(state.graph, "#PWR1", "1"));
    assert.equal(wire.kind, "ok", JSON.stringify(wire));
    return state.graph;
  });
  assert.match(text, /<ground name="#PWR1" schX=\{152\.4\} schY=\{101\.6\} \/>\n    <trace from="\.#PWR1 > \.pin1" to="\.R1 > \.pin2" \/>\n  <\/group>/);
});

test("refused, by name: a computed position, an element in a loop, a library symbol", () => {
  const computed = replaced(DIVIDER, "      schX={139.7}", "      schX={114.3 + 25.4}");
  assert.equal(refused(computed, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 152.4, y: 88.9 })), "R2's schX is computed by `114.3 + 25.4` in line 14; change it in the code");
  // The unchanged literal beside it is still writable.
  assert.match(written(computed, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 139.7, y: 76.2 })), /schY=\{76\.2\}/);

  const looped = replaced(
    DIVIDER,
    `    <ground name="#PWR1" schX={139.7} schY={114.3} />\n`,
    `    <ground name="#PWR1" schX={139.7} schY={114.3} />\n    {[1, 2].map((i) => <capacitor name={"C" + i} capacitance="1u" schX={152.4 + 12.7 * i} schY={63.5} />)}\n`,
  );
  assert.match(refused(looped, (g) => editPartValue(g, "C1", "2u")), /^C1 comes from the <capacitor> in line 18, which runs 2 times \(a loop\)/);

  const library = (g: OpGraph) => {
    const added = addIdealPart(g, "R");
    const node = added.graph.nodes[added.part]!;
    return { ...added.graph, nodes: { ...added.graph.nodes, [added.part]: { ...node, inputs: { ...node.inputs, symbol: "Device:R" } } } };
  };
  assert.match(refused(DIVIDER, library), /^R3 is the library symbol Device:R from a library that is not a file in the drive; a schematic in code names a library part.s .kicad_sym by its path/);
});

test("the file's run takes the edited graph's ids, so the view keeps its selection", () => {
  const before = run(DIVIDER);
  const added = addIdealPart(before, "GND");
  const { host, state } = gestures(added.graph, { part: added.part });
  assert.equal(host.placeSymbol({ x: 165.1, y: 114.3 }).kind, "ok");
  const r = writeBackSheet(DIVIDER, before, state.graph);
  assert.equal(r.kind, "ok");
  const evaluated = run(r.kind === "ok" ? r.text : "");
  assert.ok(!evaluated.nodes["#PWR1"], "the file's own id for #PWR1 differs (ids are slugs)");
  const adopted = adoptIds(evaluated, state.graph);
  assert.deepEqual(Object.keys(adopted.nodes).sort(), Object.keys(state.graph.nodes).sort());
  assert.equal(sheetMeaning(adopted), sheetMeaning(state.graph));
});

test("a part a local helper returns is not removed: the file still runs, and the refusal names the element", () => {
  const r1 = '<resistor name="R1" resistance="3k" schX={114.3} schY={88.9} />';
  const text = `const R1 = () => ${r1};\n${DIVIDER.replace(r1, "<R1 />")}`;
  assert.match(refused(text, (g) => removeSheetComponent(g, "R1")), /<resistor> in line 1/);
});

test("a part inside a helper's own wrapper is not removed from that helper, and the text of the helper stays", () => {
  const r1 = '<resistor name="R1" resistance="3k" schX={114.3} schY={88.9} />';
  const text = `const R1 = () => <>${r1}</>;\n${DIVIDER.replace(r1, "<R1 />")}`;
  assert.match(refused(text, (g) => removeSheetComponent(g, "R1")), /<resistor> in line 1, outside the element that holds it/);
});

test("a part's steady draw set in the sheet is the SDK's draw argument, so a system's <load> reads it (docs/eda-authoring.md § a part's engineering data)", () => {
  const text = written(DIVIDER, (g) => setPartField(g, "R2", "Draw", "120 mA"));
  assert.match(text, /name="R2"[^>]*\sdraw="120 mA"/);
  assert.ok(!text.includes("attrs"), text);
});
