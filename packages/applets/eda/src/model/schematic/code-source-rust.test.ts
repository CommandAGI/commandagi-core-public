// A SCHEMATIC IN RUST, EDITED WITH THE SHEET'S OWN GESTURES — golden rewrites of the shipped `Divider.sch.rs`
// (working/home+user-commandagi+examples/eda/code). Each case compiles the file the way the local host does (local-host/rust.mjs: cargo, the
// SDK crate, wasm32-unknown-unknown, offline), runs it with no imports and maps it with `syn` (the bundled source map
// module, sdk/rust/map) as the sandbox does (document/code/rust.ts), edits the graph the way the sheet does, writes the
// edit back, and checks two things: the new text is exactly the old text with the smallest change (comments and
// formatting kept), and the new text compiles and runs to the edited sheet (the round trip). The refusals are the
// named cases: a computed argument, a call in a loop, a call whose value is passed on, a library symbol.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/schematic/code-source-rust.test.ts
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { closeLanguages, repo, runCode, skipRust as skip } from "@commandagi/document/code/languages.test-util";
import { addIdealPart, editPartValue, moveSheetSymbol, resolveIdealSymbols } from "./authoring";
import { removeSheetComponent } from "./remove-component";
import { editSourceExcitation } from "./analysis";
import { sheetHost } from "./host";
import { pinPoint, placementParams, readPlacements } from "./sheet";
import { partIndex } from "./bind";
import { emptySheet, sheetMeaning, writeBackSheet } from "./code-source";
import { setPartField } from "../circuit";
import { CODE_PART, buffer, placementOf, withLibrary } from "./library.test-util";

after(closeLanguages);
const DIVIDER = readFileSync(repo("working/home+user-commandagi+examples/eda/code/Divider.sch.rs"), "utf8");

async function run(text: string): Promise<OpGraph> {
  if (!text.trim()) return emptySheet("Divider");
  return withLibrary(resolveIdealSymbols((await runCode("Divider.sch.rs", text)).graph));
}

/** Write `edit` back into `text`; the result must compile and run to the edited sheet. → the new text. */
async function written(text: string, edit: (g: OpGraph) => OpGraph): Promise<string> {
  const before = await run(text);
  const after = edit(before);
  const r = writeBackSheet(text, before, after, "Divider", "rs");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(sheetMeaning(await run(r.text)), sheetMeaning(after), "the written file declares the edited sheet");
  return r.text;
}
async function refused(text: string, edit: (g: OpGraph) => OpGraph): Promise<string> {
  const before = await run(text);
  const r = writeBackSheet(text, before, edit(before), "Divider", "rs");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function gestures(graph: OpGraph, pending: { part: string } | null = null) {
  const state = { graph };
  const host = sheetHost({ graph: () => state.graph, commit: (g) => void (state.graph = g), pendingSymbol: () => pending });
  return { host, state };
}
function pinAt(graph: OpGraph, ref: string, number: string) {
  const placement = readPlacements(graph, partIndex(graph)).find((p) => p.part?.params.ref === ref)!;
  return pinPoint(placement.pins.find((p) => p.number === number)!.sym!, placement.params);
}
const symbolOf = (graph: OpGraph, ref: string) => readPlacements(graph, partIndex(graph)).find((p) => p.part?.params.ref === ref)!.node.id;
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const placed = (kind: "R" | "C" | "GND", at: { x: number; y: number }) => (g: OpGraph) => {
  const added = addIdealPart(g, kind);
  const { host, state } = gestures(added.graph, { part: added.part });
  const r = host.placeSymbol(at);
  assert.equal(r.kind, "ok", JSON.stringify(r));
  return state.graph;
};
const rotate = (ref: string) => (g: OpGraph) => {
  const id = symbolOf(g, ref), p = placementParams(g.nodes[id]!);
  return moveSheetSymbol(g, id, p.at, (p.rot + 90) % 360);
};

test("the shipped Divider.sch.rs declares the same sheet as Divider.sch.tsx", { skip }, async () => {
  const tsx = readFileSync(repo("working/home+user-commandagi+examples/eda/code/Divider.sch.tsx"), "utf8");
  const fromJsx = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: tsx, inputs: {} }).graph);
  assert.equal(sheetMeaning(await run(DIVIDER)), sheetMeaning(fromJsx));
});

test("a drag rewrites the two position literals and nothing else (one method per line keeps its lines)", { skip }, async () => {
  const text = await written(DIVIDER, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 152.4, y: 76.2 }));
  assert.equal(text, replaced(DIVIDER, "            .sch_x(139.7)\n            .sch_y(88.9),", "            .sch_x(152.4)\n            .sch_y(76.2),"));
});

test("a rotation chains .sch_rotation (inline, or on a line of its own); a second one rewrites it", { skip }, async () => {
  const once = await written(DIVIDER, rotate("R1"));
  assert.equal(once, replaced(DIVIDER, `resistance("3k").sch_x(114.3).sch_y(88.9),`, `resistance("3k").sch_x(114.3).sch_y(88.9).attr("schRotation", 90),`));
  assert.equal(await written(once, rotate("R1")), replaced(once, '.attr("schRotation", 90)', '.attr("schRotation", 180)'));
  assert.equal(await written(DIVIDER, rotate("R2")), replaced(DIVIDER, "            .sch_y(88.9),\n", "            .sch_y(88.9)\n            .attr(\"schRotation\", 90),\n"));
});

test("a circuit's check() and accept() are kept in the graph's meta with their calls; the sheet's edits leave them as written", { skip }, async () => {
  const last = `        netlabel("OUT", ".R1 > .pin2"),\n`;
  const declared = `        check().id("erc").kind("erc"),\n        accept().id("probe").check("erc").rule("unconnected_pin").refs(["R2"]).reason("a probe point"),\n`;
  const checked = replaced(DIVIDER, last, last + declared);
  const g = await run(checked);
  const meta = g.meta as { checks: { id: string; source: { tag: string; line: number } }[]; accepted: { id: string; refs: string[]; source: { tag: string; line: number } }[] };
  const lineOf = (text: string) => checked.split("\n").findIndex((l) => l.includes(text)) + 1;
  assert.deepEqual([meta.checks[0]!.id, meta.checks[0]!.source.tag, meta.checks[0]!.source.line], ["erc", "check", lineOf("check().id")]);
  assert.deepEqual([meta.accepted[0]!.refs, meta.accepted[0]!.source.tag, meta.accepted[0]!.source.line], [["R2"], "accept", lineOf("accept().id")]);
  const moved = await written(checked, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 152.4, y: 76.2 }));
  assert.equal(moved, replaced(checked, "            .sch_x(139.7)\n            .sch_y(88.9),", "            .sch_x(152.4)\n            .sch_y(76.2),"));
  assert.deepEqual((await run(moved)).meta?.accepted, (await run(checked)).meta?.accepted, "the accept is the same after the edit");
});

test("a value typed in the sheet keeps the string's quotes; an excitation is JSON text in a raw string", { skip }, async () => {
  assert.equal(await written(DIVIDER, (g) => editPartValue(g, "R2", "6k")), replaced(DIVIDER, `.resistance("1.5k")`, `.resistance("6k")`));
  assert.equal(
    await written(DIVIDER, (g) => editSourceExcitation(g, "V1", { acMagnitude: 1, acPhase: 0 })),
    replaced(DIVIDER, `.sch_x(114.3).sch_y(114.3),\n`, `.sch_x(114.3).sch_y(114.3).attr("excitation", json(r#"{"acMagnitude":1,"acPhase":0}"#)),\n`),
  );
});

test("a new part is one item after the last part, and its name is imported where the file imports the others", { skip }, async () => {
  const add = placed("C", { x: 165.1, y: 88.9 });
  const line = `        ground("#PWR1").sch_x(139.7).sch_y(114.3),\n`;
  const part = `        capacitor("C1").attr("capacitance", "100n").sch_x(165.1).sch_y(88.9),\n`;
  assert.equal(await written(DIVIDER, add), replaced(DIVIDER, line, line + part), "a glob import needs no new name");
  const named = replaced(DIVIDER, "use commandagi::design::schematic::*;", "use commandagi::design::schematic::{ground, group, json, netlabel, resistor, trace, voltagesource, El, SchematicAttrs};");
  let expected = replaced(named, line, line + part);
  expected = replaced(expected, "{ground, group,", "{capacitor, ground, group,");
  assert.equal(await written(named, add), expected);
});

test("a wire drawn between two pins is a trace() after the last trace and netlabel", { skip }, async () => {
  const text = await written(DIVIDER, (g) => {
    const { host, state } = gestures(g);
    assert.equal(host.connect(pinAt(g, "R2", "2"), pinAt(g, "V1", "2")).kind, "ok");
    return state.graph;
  });
  assert.equal(text, replaced(DIVIDER, `        netlabel("OUT", ".R1 > .pin2"),\n`, `        netlabel("OUT", ".R1 > .pin2"),\n        trace(".R2 > .pin2", ".V1 > .pin2"),\n`));
});

test("deleting a wire removes its line; deleting a part removes its item and the traces it held", { skip }, async () => {
  const unwired = await written(DIVIDER, (g) => {
    const wire = Object.values(g.nodes).find((n) => n.type === "sch.wire" && JSON.stringify(n.inputs).includes("sym_R2_1") && JSON.stringify(n.inputs).includes("PWR1"))!;
    const { host, state } = gestures(g);
    assert.equal(host.remove(wire.id).kind, "ok");
    return state.graph;
  });
  assert.equal(unwired, replaced(DIVIDER, `        trace(".R2 > .pin2", ".#PWR1 > .pin1"),\n`, ""));
  let expected = replaced(DIVIDER, `        resistor("R2")\n            .resistance("1.5k")\n            .sch_x(139.7)\n            .sch_y(88.9),\n`, "");
  expected = replaced(expected, `        trace(".R1 > .pin2", ".R2 > .pin1"),\n`, "");
  expected = replaced(expected, `        trace(".R2 > .pin2", ".#PWR1 > .pin1"),\n`, "");
  assert.equal(await written(DIVIDER, (g) => removeSheetComponent(g, "R2")), expected);
});

test("an empty file becomes a schematic on its first edit; an emptied array takes the next element", { skip }, async () => {
  let text = await written("", placed("R", { x: 127, y: 101.6 }));
  assert.equal(
    text,
    [
      "// Divider: a schematic in code. The circuit editor writes each edit to this file; edit it here as well.",
      "use commandagi::design::schematic::*;",
      "",
      "fn document() -> El {",
      // A group holds elements: each on a line of its own, as a person lists them.
      `    group("Divider", [`,
      `        resistor("R1").attr("resistance", "1k").attr("schX", 127).attr("schY", 101.6),`,
      `    ])`,
      "}",
      "",
    ].join("\n"),
  );
  text = await written(text, (g) => removeSheetComponent(g, "R1"));
  assert.match(text, /group\("Divider", \[\]\)\n\}\n$/);
  text = await written(text, placed("GND", { x: 152.4, y: 101.6 }));
  assert.match(text, /group\("Divider", \[\n {8}ground\("#PWR1"\)\.attr\("schX", 152\.4\)\.attr\("schY", 101\.6\),\n {4}\]\)\n\}\n$/);
});

test("refused, by name: a computed argument, a call in a loop, a call whose value is passed on, a library symbol", { skip }, async () => {
  const computed = replaced(DIVIDER, "            .sch_x(139.7)", "            .sch_x(114.3 + 25.4)");
  assert.equal(await refused(computed, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 152.4, y: 88.9 })), "R2's sch_x is computed by `114.3 + 25.4` in line 15; change it in the code");
  assert.match(await written(computed, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 139.7, y: 76.2 })), /\.sch_y\(76\.2\),/);

  const ground = `        ground("#PWR1").sch_x(139.7).sch_y(114.3),\n`;
  const looped = replaced(DIVIDER, ground, `${ground}        fragment((1..=2).map(|i| capacitor(format!("C{i}")).capacitance("1u").sch_x(152.4 + 12.7 * i as f64).sch_y(63.5))),\n`);
  assert.match(await refused(looped, (g) => editPartValue(g, "C1", "2u")), /^C1 comes from the capacitor\(…\) in line 18, which runs 2 times \(a loop\)/);
  // The array around the loop is still the editor's: a new part goes after the last part written as an item.
  assert.match(await written(looped, placed("R", { x: 190.5, y: 101.6 })), /ground\("#PWR1"\)\.sch_x\(139\.7\)\.sch_y\(114\.3\),\n {8}resistor\("R3"\)/);

  const passedOn = replaced(replaced(DIVIDER, ground, "        ground,\n"), "fn document() -> El {\n", `fn document() -> El {\n    let ground = ground("#PWR1").sch_x(139.7).sch_y(114.3);\n`);
  assert.match(await refused(passedOn, (g) => removeSheetComponent(g, "PWR1")), /^#PWR1 is written inside an expression in line 9/);
  assert.match(
    await written(passedOn, (g) => moveSheetSymbol(g, symbolOf(g, "#PWR1"), { x: 165.1, y: 114.3 })),
    /let ground = ground\("#PWR1"\)\.sch_x\(165\.1\)\.sch_y\(114\.3\);/,
    "its arguments are still written",
  );
  assert.match(await refused(passedOn, rotate("#PWR1")), /^#PWR1's sch_rotation may come from ground\(…\), whose value the code passes on in line 9/);

  const library = (g: OpGraph) => {
    const added = addIdealPart(g, "R");
    const node = added.graph.nodes[added.part]!;
    return { ...added.graph, nodes: { ...added.graph.nodes, [added.part]: { ...node, inputs: { ...node.inputs, symbol: "Device:R" } } } };
  };
  assert.match(await refused(DIVIDER, library), /^R3 is the library symbol Device:R/);
  const stale = await run(DIVIDER);
  const r = writeBackSheet(DIVIDER + "\n", stale, moveSheetSymbol(stale, symbolOf(stale, "R1"), { x: 0, y: 0 }), "Divider", "rs");
  assert.deepEqual(r, { kind: "refused", reason: "the file changed since it ran; wait for it to run again", said: { key: "changedSinceRun" } });
});

test("a library part, its second unit, a mirror and a code part are written in the file's own words", { skip }, async () => {
  const graph = (g: OpGraph) => {
    const b = buffer(g);
    return { ...b, nodes: { ...b.nodes, ...CODE_PART.nodes } };
  };
  const text = await written("", graph);
  // A call longer than a line has one method per line: read flat, it is the same call.
  const flat = text.replace(/\n\s*\./g, ".");
  assert.match(flat, /part\("U1"\)\.attr\("symbol", "opamps:OPAMP_DUAL"\)\.attr\("library", "opamps.kicad_sym"\)\.attr\("value", "OPAMP_DUAL"\)\.attr\("schX", 50\.8\)\.attr\("schY", 50\.8\)/);
  assert.match(flat, /unit\("U1", 2\)\.attr\("schX", 101\.6\)\.attr\("schY", 50\.8\)/);
  assert.match(flat, /code\("divider"\)\.attr\("source", "Divider.sch.tsx"\)\.attr\("inputs", json\(r#"\{"scale":\s?2\}"#\)\)/);
  assert.match(text, /use commandagi::design::schematic::\*;/);
  // Moving the second unit rewrites its own call; mirroring the first writes the part's.
  const moved = await written(text, (g) => moveSheetSymbol(g, placementOf(g, "U1", 2).node.id, { x: 114.3, y: 50.8 }));
  assert.ok(moved.includes('unit("U1", 2).attr("schX", 114.3)'), moved);
  assert.equal(moved.length, text.length);
  const mirrored = await written(moved, (g) => {
    const id = placementOf(g, "U1", 1).node.id;
    return { ...g, nodes: { ...g.nodes, [id]: { ...g.nodes[id]!, inputs: { ...g.nodes[id]!.inputs, mirror: "x" } } } };
  });
  assert.match(mirrored, /\.attr\("schMirror", "x"\)/);
  // The De Morgan body style is written on the unit that shows it.
  const styled = await written(mirrored, (g) => {
    const id = placementOf(g, "U1", 2).node.id;
    return { ...g, nodes: { ...g.nodes, [id]: { ...g.nodes[id]!, inputs: { ...g.nodes[id]!.inputs, style: 2 } } } };
  });
  assert.match(styled, /unit\("U1", 2\)[^\n]*\.attr\("schStyle", 2\)/);
});

test("a part's logistics set in the editor are written by the same argument names the SDK reads (docs/formats.md § logistics)", { skip }, async () => {
  // The round trip (`written`) holds the fields: the file runs to a sheet whose R2 has every one of them.
  const fields: [string, string][] = [
    ["Datasheet", "https://example.com/r.pdf"],
    ["LCSC Part", "C17621"],
    ["LCSC Terms", '{"currency":"USD","priceBreaks":[[100,0.0012]],"source":"s","date":"2026-10-23"}'],
    ["RoHS", "compliant"],
    ["Country of Origin", "unknown"],
  ];
  const text = await written(DIVIDER, (g) => fields.reduce((h, [name, value]) => setPartField(h, "R2", name, value), g));
  assert.equal(
    text,
    replaced(
      DIVIDER,
      "            .sch_y(88.9),\n",
      "            .sch_y(88.9)\n" +
        '            .attr("suppliers", json(r#"[{"name":"LCSC","sku":"C17621","currency":"USD","priceBreaks":[{"quantity":100,"unitPrice":0.0012}],"source":"s","date":"2026-10-23"}]"#))\n' +
        '            .attr("datasheet", "https://example.com/r.pdf")\n            .attr("compliance", json(r#"{"rohs":"compliant"}"#))\n            .attr("shipping", json(r#"{"origin":"unknown"}"#)),\n',
    ),
  );
});

test("a part's steady draw set in the sheet is the SDK's draw argument", { skip }, async () => {
  const text = await written(DIVIDER, (g) => setPartField(g, "R2", "Draw", "120 mA"));
  assert.ok(text.includes('"120 mA"'), text);
});
