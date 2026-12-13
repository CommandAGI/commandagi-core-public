// A BOARD IN PYTHON AND IN RUST, EDITED WITH THE BOARD VIEW'S OWN GESTURES — golden rewrites of the shipped
// `Divider.pcb.py` and `Divider.pcb.rs` (working/home+user-commandagi+examples/eda/code) through the one write-back the TSX uses. Each case runs
// the file as the sandbox does (Pyodide; the local host's Rust compile), joins it onto the shipped `Divider.sch.tsx` as
// the editor does, edits the board, writes the edit back in the file's language, and checks the new text is the old one
// with the smallest change and that it runs to the edited board (the round trip). The refusal is the named case: a
// computed attribute.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/board-code-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { DocumentBoard } from "../lib/model/board-view";
import type { RoutingRule } from "@commandagi/2d-core/geometry/route";
import { endContacts } from "../lib/model/board-operations";
import { constraintModel } from "../lib/layout/constraints";
import { routeLayout, type LayoutRouteOptions } from "../lib/layout/route";
import { resolveIdealSymbols } from "./schematic/authoring";
import { boardMeaningKey, joinBoardCode, writeBackBoard } from "./board-code";

const route = (doc: DocumentBoard, options: LayoutRouteOptions = {}) => routeLayout(doc, constraintModel(doc.graph), options);

after(closeLanguages);

const SCH = readFileSync(repo("working/home+user-commandagi+examples/eda/code/Divider.sch.tsx"), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);
const SCHEMATIC = "Divider.sch.tsx";
/** R1 to R2 across a column of parts (R3 to R6) that stands from edge to edge: on the front no track passes. */
const CROSS_SHEET = resolveIdealSymbols(
  runCodeSource({
    path: "Cross.sch.tsx",
    source: `export default () => (<group name="Cross">${[1, 2, 3, 4, 5, 6].map((n) => `<resistor name="R${n}" resistance="1k" schX={${n * 25.4}} schY={50.8} />`).join("")}<trace from=".R1 > .pin2" to=".R2 > .pin1" /></group>);`,
    inputs: {},
  }).graph,
);

// The board view edits the joined circuit (`joinBoardCode`), which keeps the schematic's meta, not the board run's
// `meta.sourceMap`: a Python or Rust board's write-back has no map until the join carries it.

const LANGUAGES = [
  { lang: "py" as const, file: "Divider.pcb.py", skip: skipPython },
  { lang: "rs" as const, file: "Divider.pcb.rs", skip: skipRust },
];

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/eda/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const PCB = skip ? "" : readFileSync(path, "utf8");
  const OPTS = { schematic: SCHEMATIC, name: "Divider", language: lang };
  /** The board's run's map, by the joined graph it was read with (the joined graph's meta is the schematic's). */
  const maps = new WeakMap<OpGraph, unknown>();
  const run = async (text: string): Promise<OpGraph> => {
    const board = (await runCode(file, text)).graph;
    const g = joinBoardCode(SHEET, board, SCHEMATIC);
    maps.set(g, board.meta?.sourceMap);
    return g;
  };
  const onBoard = (edit: (doc: DocumentBoard, fp: (ref: string) => string) => void) => (g: OpGraph) => {
    const doc = new DocumentBoard(g);
    edit(doc, (ref) => doc.footprints().find((f) => f.ref === ref)!.id);
    return doc.graph;
  };
  const written = async (text: string, edit: (g: OpGraph) => OpGraph): Promise<string> => {
    const before = await run(text);
    const next = edit(before);
    const r = writeBackBoard(text, before, next, { ...OPTS, map: maps.get(before) });
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(boardMeaningKey(await run(r.text)), boardMeaningKey(next), "the written file declares the edited board");
    return r.text;
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const attr = (name: string, v: string) => (lang === "py" ? `${name}=${v}` : `.${name}(${v})`);
  const sep = lang === "py" ? ", " : "";
  /** The shipped board with no copper and no `trace` imported: its components only. */
  // The comment above the copper says `trace's from`: the strip keys on the calls, not the word.
  const unrouted = (text: string) =>
    lang === "py"
      ? text.replace(/\n\n {4}# The supply[\s\S]*?\n {4}\),\n(?= {4}schematic=)/, "\n").replace("board, component, trace", "board, component")
      : text.replace(/\n\n {8}\/\/ The supply[\s\S]*?(?=\n {4}\])/, "").replace(/, trace(?=[,}])/, "");

  test(`${file}: the track tool's 45° run is written with its rule, and a drag of its end keeps it`, { skip }, async () => {
    const bare = unrouted(PCB);
    const points = [{ x: 26, y: 10 }, { x: 14, y: 22 }, { x: 11, y: 22 }];
    const net = (doc: DocumentBoard) => doc.footprints().find((f) => f.ref === "R2")!.pads.find((p) => p.number === "2")!.net;
    const drawn = await written(bare, onBoard((doc) => doc.addRun(points, 0.25, "F.Cu", net(doc), endContacts(doc, points, "F.Cu", net(doc)), "45")));
    // A new Rust element sets each attribute by name (no trace of the file wrote it as a method yet).
    const rule = lang === "py" ? 'rule="45"' : '.attr("rule", "45")';
    assert.ok(drawn.includes(rule), drawn);
    const dragged = await written(drawn, onBoard((doc) => {
      const leg = doc.tracks().find((t) => t.points[0]!.x === 14 && t.points[0]!.y === 22)!.id;
      doc.setTrackEndpoints(leg, [{ x: 14, y: 22 }, { x: 11, y: 22.5 }]);
    }));
    // The points literal is rewritten (a Rust list of mixed numbers is written as floats); the rule stays.
    assert.match(dragged, /\[11(\.0)?, 22\.5\]\]/);
    assert.ok(dragged.includes(rule), dragged);
    assert.equal(dragged.split("\n").length, drawn.split("\n").length);
  });

  test(`${file}: a trace's rule changed on the board is written, rewritten, and taken out at any`, { skip }, async () => {
    const setRule = (rule: RoutingRule) =>
      onBoard((doc) => doc.setRunRule(doc.tracks().find((t) => t.points[0].x === 11 && t.points[0].y === 10)!.id, rule));
    const at45 = await written(PCB, setRule("45"));
    // Rust has no rule method on a trace: the attribute is set by name.
    const said = (rule: string) => (lang === "py" ? `rule="${rule}"` : `.attr("rule", "${rule}")`);
    assert.ok(at45.includes(said("45")), at45);
    assert.equal(at45.split("\n").length, PCB.split("\n").length, "the rule is said on the trace's own line");
    const at90 = await written(at45, setRule("90"));
    assert.equal(at90, replaced(at45, said("45"), said("90")));
    assert.equal(await written(at90, setRule("any")), PCB);
  });

  test(`${file}: a drag rewrites the two position literals and nothing else`, { skip }, async () => {
    const text = await written(PCB, onBoard((doc, fp) => doc.setFootprintPos(fp("R2"), 27, 12)));
    assert.equal(text, replaced(PCB, `${attr("pcb_x", "25")}${sep}${attr("pcb_y", "10")}`, `${attr("pcb_x", "27")}${sep}${attr("pcb_y", "12")}`));
    assert.equal(await written(text, onBoard((doc, fp) => doc.setFootprintPos(fp("R2"), 25, 10))), PCB, "the drag back gives the file back");
  });

  test(`${file}: rotate adds pcb_rotation to the component; again rewrites it`, { skip }, async () => {
    const once = await written(PCB, onBoard((doc, fp) => doc.rotateFootprint(fp("R1"), 90)));
    assert.match(once, lang === "py" ? /name="R1", footprint="smd-0805", pcb_x=10, pcb_y=10, pcb_rotation=90\)/ : /\.pcb_x\(10\)\.pcb_y\(10\)\.attr\("pcbRotation", 90\)/);
    // No component of the file writes `pcbRotation` as a method, so the engine sets it by name (and rewrites it in place).
    const rotation = (v: number) => (lang === "py" ? `pcb_rotation=${v}` : `.attr("pcbRotation", ${v})`);
    assert.equal(await written(once, onBoard((doc, fp) => doc.rotateFootprint(fp("R1"), 90))), replaced(once, rotation(90), rotation(180)));
  });

  test(`${file}: auto-route on a board with no copper writes new traces and imports trace`, { skip }, async () => {
    const bare = unrouted(PCB);
    assert.ok(!/\btrace\(/.test(bare), bare);
    const text = await written(bare, onBoard((doc) => assert.equal(route(doc).unrouted.length, 0)));
    // Python names each tag it imports; the Rust twin imports the module's every tag (`pcb::*`), so it adds no `use`.
    if (lang === "py") assert.match(text, /from commandagi\.design\.pcb import board, component, trace\n/);
    else assert.equal(text.split("use commandagi::design::pcb::*;").length, 2, text);
    assert.ok((text.match(/\btrace\(/g) ?? []).length >= 3, text);
  });

  test(`${file}: deleting a trace removes its lines`, { skip }, async () => {
    const first = (doc: DocumentBoard) => doc.tracks().find((t) => t.points[0]!.x === 9 && t.points[0]!.y === 22)!.id;
    const text = await written(PCB, onBoard((doc) => assert.ok(doc.removeElement(first(doc)))));
    assert.ok(!text.includes(".V1 > .pin1"), text);
    assert.equal(text.split("\n").length, PCB.split("\n").length - 1, "one line goes");
  });

  test(`${file}: a computed position is refused by name`, { skip }, async () => {
    const computed = replaced(PCB, attr("pcb_x", "25"), attr("pcb_x", "20 + 5"));
    const line = computed.split("\n").findIndex((l) => l.includes("20 + 5")) + 1;
    const before = await run(computed);
    const r = writeBackBoard(computed, before, onBoard((doc, fp) => doc.setFootprintPos(fp("R2"), 27, 10))(before), { ...OPTS, map: maps.get(before) });
    assert.equal(r.kind, "refused");
    assert.equal(r.kind === "refused" ? r.reason : "", `R2's pcb_x is computed by \`20 + 5\` in line ${line}; change it in the code`);
  });

  test(`a board in ${lang}: auto-route through vias writes each via and each layer's trace, and the file runs to the routed board`, { skip: noToolchain }, async () => {
    const name = `Cross.pcb.${lang}`;
    const parts = [["R1", 4, 4], ["R2", 16, 4], ["R3", 10, 1], ["R4", 10, 3], ["R5", 10, 5], ["R6", 10, 7]] as const;
    const text =
      lang === "py"
        ? `from commandagi.design.pcb import board, component\n\nresult = board(\n${parts.map(([ref, x, y]) => `    component(name="${ref}", footprint="smd-0805", pcb_x=${x}, pcb_y=${y}),\n`).join("")}    schematic="Cross.sch.tsx",\n    width=20,\n    height=8,\n    core=1.5,\n    copper=0.035,\n)\n`
        : `use commandagi::design::pcb::*;\n\nfn document() -> El {\n    board([\n${parts.map(([ref, x, y]) => `        component().name("${ref}").footprint("smd-0805").pcb_x(${x}).pcb_y(${y}),\n`).join("")}    ])\n    .schematic("Cross.sch.tsx")\n    .width(20)\n    .height(8)\n    .core(1.5)\n    .copper(0.035)\n}\n`;
    const read = async (source: string) => {
      const board = (await runCode(name, source)).graph;
      return { graph: joinBoardCode(CROSS_SHEET, board, "Cross.sch.tsx"), map: board.meta?.sourceMap };
    };
    const before = await read(text);
    const doc = new DocumentBoard(before.graph);
    const result = route(doc);
    assert.deepEqual([result.connections, result.complete, result.vias], [1, true, 2]);
    const r = writeBackBoard(text, before.graph, doc.graph, { schematic: "Cross.sch.tsx", name: "Cross", language: lang, map: before.map });
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(boardMeaningKey((await read(r.text)).graph), boardMeaningKey(doc.graph), "the written file declares the routed board");
    assert.equal((r.text.match(/\bvia\(/g) ?? []).length, 2, r.text);
    assert.equal((r.text.match(/"B\.Cu"/g) ?? []).length, 1, r.text);
  });
}
