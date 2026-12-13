// A SCHEMATIC IN PYTHON, EDITED WITH THE SHEET'S OWN GESTURES — golden rewrites of the shipped `Divider.sch.py`
// (working/home+user-commandagi+examples/eda/code). Each case runs the file under Pyodide (the interpreter the sandbox runs it with, and the
// one that computes its source map with Python's `ast`), edits the graph the way the sheet does, writes the edit back,
// and checks two things: the new text is exactly the old text with the smallest change (comments and formatting kept),
// and the new text runs to the edited sheet (the round trip). The refusals are the named cases: a computed keyword,
// a call in a loop, a call inside an expression, a library symbol.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/schematic/code-source-python.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { addIdealPart, editPartValue, moveSheetSymbol, resolveIdealSymbols } from "./authoring";
import { removeSheetComponent } from "./remove-component";
import { editSourceExcitation } from "./analysis";
import { sheetHost } from "./host";
import { pinPoint, placementParams, readPlacements } from "./sheet";
import { partIndex } from "./bind";
import { emptySheet, sheetMeaning, writeBackSheet } from "./code-source";
import { setPartField } from "../circuit";
import { CODE_PART, buffer, placementOf, withLibrary } from "./library.test-util";

const repo = (rel: string) => fileURLToPath(new URL(`../../../../../../${rel}`, import.meta.url));
const DIVIDER = readFileSync(repo("working/home+user-commandagi+examples/eda/code/Divider.sch.py"), "utf8");
const PYODIDE = repo("packages/domain/document/node_modules/pyodide/pyodide.mjs");
const skip = !existsSync(PYODIDE) ? "Pyodide is not installed (pnpm install)" : !existsSync(repo("sdk/python/commandagi/design/schematic.py")) && "needs the sdk/python submodule";

interface Py {
  runPython(code: string, opts?: { globals?: unknown }): unknown;
  toPy(v: unknown): { get(k: string): unknown; destroy(): void };
  FS: { mkdirTree(p: string): void; writeFile(p: string, text: string): void };
}
let pyodide: Promise<Py> | null = null;
/** Pyodide with the Python SDK's design package, as the sandbox loads it. */
function python(): Promise<Py> {
  pyodide ??= (async () => {
    const { loadPyodide } = (await import(pathToFileURL(PYODIDE).href)) as { loadPyodide(o?: object): Promise<Py> };
    const py = await loadPyodide();
    py.FS.mkdirTree("/sdk/commandagi/design");
    for (const name of readdirSync(repo("sdk/python/commandagi/design")).filter((n) => n.endsWith(".py")))
      py.FS.writeFile(`/sdk/commandagi/design/${name}`, readFileSync(repo(`sdk/python/commandagi/design/${name}`), "utf8"));
    for (const name of ["__init__.py", "_generated.py"]) py.FS.writeFile(`/sdk/commandagi/${name}`, readFileSync(repo(`sdk/python/commandagi/${name}`), "utf8"));
    py.runPython("import sys\nsys.path.insert(0, '/sdk')");
    return py;
  })();
  return pyodide;
}

async function run(text: string): Promise<OpGraph> {
  if (!text.trim()) return emptySheet("Divider");
  const py = await python();
  const globals = py.toPy({ __source: text, __path: "Divider.sch.py" });
  py.runPython("import json\nfrom commandagi.design import run_module\n__out = json.dumps(run_module(__source, __path, {}))", { globals });
  const out = JSON.parse(String(globals.get("__out"))) as { graph: OpGraph };
  globals.destroy();
  return withLibrary(resolveIdealSymbols(out.graph));
}

/** Write `edit` back into `text`; the result must run to the edited sheet. → the new text. */
async function written(text: string, edit: (g: OpGraph) => OpGraph): Promise<string> {
  const before = await run(text);
  const after = edit(before);
  const r = writeBackSheet(text, before, after, "Divider", "py");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(sheetMeaning(await run(r.text)), sheetMeaning(after), "the written file declares the edited sheet");
  return r.text;
}
async function refused(text: string, edit: (g: OpGraph) => OpGraph): Promise<string> {
  const before = await run(text);
  const r = writeBackSheet(text, before, edit(before), "Divider", "py");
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

test("the shipped Divider.sch.py declares the same sheet as Divider.sch.tsx", { skip }, async () => {
  const tsx = readFileSync(repo("working/home+user-commandagi+examples/eda/code/Divider.sch.tsx"), "utf8");
  const fromJsx = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: tsx, inputs: {} }).graph);
  assert.equal(sheetMeaning(await run(DIVIDER)), sheetMeaning(fromJsx));
});

test("a drag rewrites the two position literals and nothing else (one keyword per line keeps its lines)", { skip }, async () => {
  const text = await written(DIVIDER, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 152.4, y: 76.2 }));
  assert.equal(text, replaced(DIVIDER, "        sch_x=139.7,\n        sch_y=88.9,", "        sch_x=152.4,\n        sch_y=76.2,"));
});

test("a rotation adds sch_rotation (inline, or on a line of its own with the file's trailing comma); a second one rewrites it", { skip }, async () => {
  const rotate = (ref: string) => (g: OpGraph) => {
    const id = symbolOf(g, ref), p = placementParams(g.nodes[id]!);
    return moveSheetSymbol(g, id, p.at, (p.rot + 90) % 360);
  };
  const once = await written(DIVIDER, rotate("R1"));
  assert.equal(once, replaced(DIVIDER, `resistance="3k", sch_x=114.3, sch_y=88.9)`, `resistance="3k", sch_x=114.3, sch_y=88.9, sch_rotation=90)`));
  assert.equal(await written(once, rotate("R1")), replaced(once, "sch_rotation=90", "sch_rotation=180"));
  assert.equal(await written(DIVIDER, rotate("R2")), replaced(DIVIDER, "        sch_y=88.9,\n", "        sch_y=88.9,\n        sch_rotation=90,\n"));
});

test("a value typed in the sheet keeps the string's quotes; an excitation is a dict literal", { skip }, async () => {
  assert.equal(await written(DIVIDER, (g) => editPartValue(g, "R2", "6k")), replaced(DIVIDER, `resistance="1.5k"`, `resistance="6k"`));
  assert.equal(
    await written(DIVIDER, (g) => editSourceExcitation(g, "V1", { acMagnitude: 1, acPhase: 0 })),
    replaced(DIVIDER, `sch_x=114.3, sch_y=114.3),\n`, `sch_x=114.3, sch_y=114.3, excitation={"acMagnitude": 1, "acPhase": 0}),\n`),
  );
});

test("a new part is one call after the last part, and its name is imported where the file imports the others", { skip }, async () => {
  const text = await written(DIVIDER, placed("C", { x: 165.1, y: 88.9 }));
  let expected = replaced(DIVIDER, `    ground("#PWR1", sch_x=139.7, sch_y=114.3),\n`, `    ground("#PWR1", sch_x=139.7, sch_y=114.3),\n    capacitor("C1", capacitance="100n", sch_x=165.1, sch_y=88.9),\n`);
  expected = replaced(expected, "import ground, group,", "import capacitor, ground, group,");
  assert.equal(text, expected);
});

// A file may call the schematic through another name (`from … import resistor as r`): a drag rewrites the literals and
// nothing else, and a new part is added beside the aliases without renaming them.
test("a file that imports the schematic under other names is edited through them", { skip }, async () => {
  const line = DIVIDER.split("\n").find((l) => l.startsWith("from commandagi.design.schematic import "))!;
  const names = line.slice("from commandagi.design.schematic import ".length).split(",").map((n) => n.trim());
  const alias = (n: string) => `z_${n}`;
  const imports = `from commandagi.design.schematic import ${names.map((n) => `${n} as ${alias(n)}`).join(", ")}`;
  const body = DIVIDER.slice(DIVIDER.indexOf(line) + line.length).replace(new RegExp(`(?<![\\w.])(${names.join("|")})\\(`, "g"), (_all, n: string) => `${alias(n)}(`);
  const ALIASED = `${DIVIDER.slice(0, DIVIDER.indexOf(line))}${imports}${body}`;
  const moved = await written(ALIASED, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 152.4, y: 76.2 }));
  assert.equal(moved, replaced(ALIASED, "        sch_x=139.7,\n        sch_y=88.9,", "        sch_x=152.4,\n        sch_y=76.2,"));
  const added = await written(moved, placed("C", { x: 165.1, y: 88.9 }));
  assert.match(added, /\nfrom commandagi\.design\.schematic import capacitor, ground as z_ground, group as z_group,/, added);
  assert.match(added, /capacitor\("C1", capacitance="100n", sch_x=165\.1, sch_y=88\.9\)/, added);
});

test("a wire drawn between two pins is a trace() after the last trace and netlabel", { skip }, async () => {
  const text = await written(DIVIDER, (g) => {
    const { host, state } = gestures(g);
    assert.equal(host.connect(pinAt(g, "R2", "2"), pinAt(g, "V1", "2")).kind, "ok");
    return state.graph;
  });
  assert.equal(text, replaced(DIVIDER, `    netlabel("OUT", ".R1 > .pin2"),\n`, `    netlabel("OUT", ".R1 > .pin2"),\n    trace(".R2 > .pin2", ".V1 > .pin2"),\n`));
});

test("deleting a wire removes its line; deleting a part removes its call and the traces it held", { skip }, async () => {
  const unwired = await written(DIVIDER, (g) => {
    const wire = Object.values(g.nodes).find((n) => n.type === "sch.wire" && JSON.stringify(n.inputs).includes("sym_R2_1") && JSON.stringify(n.inputs).includes("PWR1"))!;
    const { host, state } = gestures(g);
    assert.equal(host.remove(wire.id).kind, "ok");
    return state.graph;
  });
  assert.equal(unwired, replaced(DIVIDER, `    trace(".R2 > .pin2", ".#PWR1 > .pin1"),\n`, ""));
  let expected = replaced(DIVIDER, `    resistor(\n        "R2",\n        resistance="1.5k",\n        sch_x=139.7,\n        sch_y=88.9,\n    ),\n`, "");
  expected = replaced(expected, `    trace(".R1 > .pin2", ".R2 > .pin1"),\n`, "");
  expected = replaced(expected, `    trace(".R2 > .pin2", ".#PWR1 > .pin1"),\n`, "");
  assert.equal(await written(DIVIDER, (g) => removeSheetComponent(g, "R2")), expected);
});

test("an empty file becomes a schematic on its first edit; a group emptied by a removal takes the next call", { skip }, async () => {
  let text = await written("", placed("R", { x: 127, y: 101.6 }));
  assert.equal(
    text,
    [
      "# Divider: a schematic in code. The circuit editor writes each edit to this file; edit it here as well.",
      "from commandagi.design.schematic import group, resistor",
      "",
      // A group holds elements: each on a line of its own, as a person lists them.
      "result = group(",
      `    "Divider",`,
      `    resistor("R1", resistance="1k", sch_x=127, sch_y=101.6),`,
      ")",
      "",
    ].join("\n"),
  );
  text = await written(text, (g) => removeSheetComponent(g, "R1"));
  // The group closes on one line again: taking back the first part gives the call back as it was.
  assert.match(text, /\nresult = group\("Divider"\)\n$/);
  text = await written(text, placed("GND", { x: 152.4, y: 101.6 }));
  assert.match(text, /import ground, group, resistor\n\nresult = group\(\n {4}"Divider",\n {4}ground\("#PWR1", sch_x=152\.4, sch_y=101\.6\),\n\)\n$/);
});

test("refused, by name: a computed keyword, a call in a loop, a call inside an expression, a library symbol", { skip }, async () => {
  const computed = replaced(DIVIDER, "        sch_x=139.7,", "        sch_x=114.3 + 25.4,");
  assert.equal(await refused(computed, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 152.4, y: 88.9 })), "R2's sch_x is computed by `114.3 + 25.4` in line 16; change it in the code");
  assert.match(await written(computed, (g) => moveSheetSymbol(g, symbolOf(g, "R2"), { x: 139.7, y: 76.2 })), /sch_y=76\.2,/);

  const looped = replaced(DIVIDER, `    ground("#PWR1", sch_x=139.7, sch_y=114.3),\n`, `    ground("#PWR1", sch_x=139.7, sch_y=114.3),\n    *[capacitor("C%d" % i, capacitance="1u", sch_x=152.4 + 12.7 * i, sch_y=63.5) for i in (1, 2)],\n`).replace("import ground,", "import capacitor, ground,");
  assert.match(await refused(looped, (g) => editPartValue(g, "C1", "2u")), /^C1 comes from the capacitor\(…\) in line 20, which runs 2 times \(a loop\)/);

  const inExpression = replaced(DIVIDER, `    ground("#PWR1", sch_x=139.7, sch_y=114.3),\n`, `    *[ground("#PWR1", sch_x=139.7, sch_y=114.3)],\n`);
  assert.match(await refused(inExpression, (g) => removeSheetComponent(g, "PWR1")), /^#PWR1 is written inside an expression in line 19/);
  assert.match(
    await written(inExpression, (g) => moveSheetSymbol(g, symbolOf(g, "#PWR1"), { x: 165.1, y: 114.3 })),
    /\*\[ground\("#PWR1", sch_x=165\.1, sch_y=114\.3\)\]/,
    "its keywords are still written",
  );

  const library = (g: OpGraph) => {
    const added = addIdealPart(g, "R");
    const node = added.graph.nodes[added.part]!;
    return { ...added.graph, nodes: { ...added.graph.nodes, [added.part]: { ...node, inputs: { ...node.inputs, symbol: "Device:R" } } } };
  };
  assert.match(await refused(DIVIDER, library), /^R3 is the library symbol Device:R/);
  const stale = await run(DIVIDER);
  const r = writeBackSheet(DIVIDER + "\n", stale, moveSheetSymbol(stale, symbolOf(stale, "R1"), { x: 0, y: 0 }), "Divider", "py");
  assert.deepEqual(r, { kind: "refused", reason: "the file changed since it ran; wait for it to run again", said: { key: "changedSinceRun" } });
});

test("a library part, its second unit, a mirror and a code part are written in the file's own words", { skip }, async () => {
  const graph = (g: OpGraph) => {
    const b = buffer(g);
    return { ...b, nodes: { ...b.nodes, ...CODE_PART.nodes } };
  };
  const text = await written("", graph);
  // A call longer than a line has one argument per line: read flat, it is the same call.
  const flat = text.replace(/\(\s+/g, "(").replace(/,\s*\)/g, ")").replace(/,\s*\n\s*/g, ", ");
  assert.match(flat, /part\("U1", symbol="opamps:OPAMP_DUAL", library="opamps.kicad_sym", value="OPAMP_DUAL", sch_x=50\.8, sch_y=50\.8\)/);
  assert.match(flat, /unit\("U1", 2, sch_x=101\.6, sch_y=50\.8\)/);
  assert.match(flat, /code\("divider", source="Divider.sch.tsx", inputs=\{"scale": 2\}\)/);
  assert.match(text, /from commandagi\.design\.schematic import [^\n]*\bcode\b[^\n]*\bpart\b[^\n]*\bunit\b/);
  // Moving the second unit rewrites its own call; mirroring the first writes the part's.
  const moved = await written(text, (g) => moveSheetSymbol(g, placementOf(g, "U1", 2).node.id, { x: 114.3, y: 50.8 }));
  assert.ok(moved.includes('unit("U1", 2, sch_x=114.3'), moved);
  assert.equal(moved.length, text.length);
  const mirrored = await written(moved, (g) => {
    const id = placementOf(g, "U1", 1).node.id;
    return { ...g, nodes: { ...g.nodes, [id]: { ...g.nodes[id]!, inputs: { ...g.nodes[id]!.inputs, mirror: "x" } } } };
  });
  assert.match(mirrored, /sch_mirror="x"/);
  // The De Morgan body style is the SDK's own keyword, on the unit that shows it.
  const styled = await written(mirrored, (g) => {
    const id = placementOf(g, "U1", 2).node.id;
    return { ...g, nodes: { ...g.nodes, [id]: { ...g.nodes[id]!, inputs: { ...g.nodes[id]!.inputs, style: 2 } } } };
  });
  assert.match(styled, /unit\("U1", 2, [^)]*sch_style=2/);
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
      "        sch_y=88.9,\n    ),\n",
      "        sch_y=88.9,\n" +
        '        suppliers=[{"name": "LCSC", "sku": "C17621", "currency": "USD", "priceBreaks": [{"quantity": 100, "unitPrice": 0.0012}], "source": "s", "date": "2026-10-23"}],\n' +
        '        datasheet="https://example.com/r.pdf",\n        compliance={"rohs": "compliant"},\n        shipping={"origin": "unknown"},\n    ),\n',
    ),
  );
});

test("a part's steady draw set in the sheet is the SDK's draw argument", { skip }, async () => {
  const text = await written(DIVIDER, (g) => setPartField(g, "R2", "Draw", "120 mA"));
  assert.ok(text.includes('draw="120 mA"'), text);
});
