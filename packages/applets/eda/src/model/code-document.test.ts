// A circuit in code as the circuit editor opens it: a `.pcb.tsx` finds its schematic (the one it names, else the one of
// its name beside it), and an edit is written into the file that says it (the board's into the board, the schematic's
// into the schematic).
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/code-document.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeLanguages, runCode, skipPython } from "@commandagi/document/code/languages.test-util";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import { createBoard, placeBoardPart, assignFootprint } from "./schematic/board-authoring";
import { moveSheetSymbol } from "./schematic/authoring";
import { readPlacements } from "./schematic/sheet";
import { partIndex } from "./schematic/bind";
import { codeSession } from "@commandagi/document/code/session";
import { codeBlockView, mergeCodeBlockView, wire, type OpGraph } from "@commandagi/document/graph";
import { circuitSession, codeMeaning, evaluateCodeDocument, openCodeDocument, withFiles, writeBackCode, type CodeDeps } from "./code-document";
import { connectPins, nameNet } from "./schematic/commands";
import { readParts } from "./circuit";
import { constraintModel, setConstraint } from "../lib/layout/constraints";
import { boardDesignRules } from "../lib/layout/checks";
import { DocumentBoard } from "../lib/model/board-view";
import { withNetKindRule } from "../lib/layout/net-kind-class";
import { netClassRowsOf, withNetClassRows } from "../lib/layout/setup-classes";
import { projectNetClasses } from "../lib/layout/project-classes";
import { outlineOf } from "../lib/layout/geometry";

after(closeLanguages);

const dir = new URL("../../../../../working/home+user-commandagi+examples/eda/code/", import.meta.url);
const SCH = readFileSync(new URL("Divider.sch.tsx", dir), "utf8");
const PCB = readFileSync(new URL("Divider.pcb.tsx", dir), "utf8");

function folder(files: Record<string, string>): CodeDeps & { files: Record<string, string> } {
  return {
    files,
    read: async (path) => files[path] ?? null,
    run: async (path, text) => runCodeSource({ path, source: text, inputs: {} }).graph,
  };
}
const PCB_PY = readFileSync(new URL("Divider.pcb.py", dir), "utf8");
const SCH_PY = readFileSync(new URL("Divider.sch.py", dir), "utf8");
/** A folder whose files run in their own language, as the sandbox runs them (Python under Pyodide). */
function languages(files: Record<string, string>): CodeDeps & { files: Record<string, string> } {
  return { ...folder(files), run: async (path, text) => (await runCode(path, text)).graph };
}
const symbolOf =(g: Parameters<typeof partIndex>[0], ref: string) => readPlacements(g, partIndex(g)).find((p) => p.part?.params.ref === ref)!.node.id;

test("a code part is the schematic's: a board file that declares <code> is refused by name", async () => {
  const board = `export default () => (<board schematic="Divider.sch.tsx" width={40} height={30}><code name="part" source="part.circuit.ts" /></board>);`;
  await assert.rejects(
    openCodeDocument("Divider.pcb.tsx", board, folder({ "Divider.pcb.tsx": board, "Divider.sch.tsx": SCH })),
    /<code> is not read on a board/,
    "a board says where its copper is; a part declared by code is the schematic's",
  );
});

test("an empty board finds the schematic of its name beside it, and its first edit names it", async () => {
  const deps = folder({ "Divider.sch.tsx": SCH, "Divider.pcb.tsx": "" });
  const doc = await openCodeDocument("Divider.pcb.tsx", "", deps);
  assert.deepEqual(doc.files.map((s) => s.path), ["Divider.pcb.tsx", "Divider.sch.tsx"]);
  const next = placeBoardPart(assignFootprint(createBoard(doc.graph, 40, 30, 1.5, 0.035), "R1", "smd-0805"), "R1", 10, 10, 0, "top");
  const r = writeBackCode(doc, next);
  assert.equal(r.kind, "ok");
  if (r.kind !== "ok") return;
  assert.deepEqual(r.writes.map((w) => w.path), ["Divider.pcb.tsx"], "a board edit writes the board file only");
  assert.match(r.writes[0]!.text, /<board schematic="Divider.sch.tsx" width=\{40\} height=\{30\} core=\{1\.5\} copper=\{0\.035\}>\n {4}<component name="R1" footprint="smd-0805" pcbX=\{10\} pcbY=\{10\} refAt=\{\[0, -1\.7\]\} \/>/);
  const again = await evaluateCodeDocument(withFiles(doc, r.writes), deps);
  assert.equal(codeMeaning("pcb", again.graph), codeMeaning("pcb", next), "the written files declare the edited circuit");
  await assert.rejects(openCodeDocument("Other.pcb.tsx", "", deps), /names no schematic yet, and there is no Other\.sch\.tsx/);
});

test("a schematic edit made with the board open is written into the .sch.tsx; an outside change to either file is read", async () => {
  // The one session loop over the circuit's two files, as the editor runs it. The host's watch is the folder's: it
  // names the paths of each change, and the circuit asks for both of its files (`paths`).
  const deps = folder({ "Divider.sch.tsx": SCH, "Divider.pcb.tsx": PCB });
  const written: string[] = [];
  const outside: OpGraph[] = [];
  let changed: (path: string) => void = () => {};
  let watched: readonly string[] = [];
  let shown: OpGraph | null = null;
  const session = codeSession({
    ...circuitSession("Divider.pcb.tsx", {
      ...deps,
      write: async (path, text) => void (written.push(path), (deps.files[path] = text)),
      watchFile: (onChange, paths) => (
        (watched = paths?.() ?? []),
        (changed = (path) => {
          if ((paths?.() ?? []).includes(path)) onChange();
        }),
        () => {}
      ),
    }),
    shown: () => shown,
    onOutside: (x) => void outside.push(x.graph),
  });
  shown = await session.open();
  const next = moveSheetSymbol(shown, symbolOf(shown, "R1"), { x: 114.3, y: 76.2 });
  shown = next;
  session.write(next);
  await session.settled();
  assert.deepEqual(written, ["Divider.sch.tsx"], "a schematic edit writes the schematic file only");
  assert.equal(deps.files["Divider.sch.tsx"], SCH.replace(`name="R1" resistance="3k" schX={114.3} schY={88.9}`, `name="R1" resistance="3k" schX={114.3} schY={76.2}`));
  session.watch();
  assert.deepEqual(watched, ["Divider.pcb.tsx", "Divider.sch.tsx"], "the watch names the board and the schematic");
  changed("Divider.sch.tsx");
  await session.settled();
  assert.equal(outside.length, 0, "its own write is not read back as a change from elsewhere");
  deps.files["Divider.sch.tsx"] = SCH;
  changed("Divider.sch.tsx");
  await session.settled();
  assert.equal(outside.length, 1, "a change to the schematic is read with the board");
  // The board file itself is the circuit's other half.
  deps.files["Divider.pcb.tsx"] = PCB.replace("export default () => (", "// moved on the disk\nexport default () => (");
  changed("Divider.pcb.tsx");
  await session.settled();
  assert.equal(outside.length, 2, "a change to the board is read too");
  // A file that is not the circuit's is not: the watch names its files, not the folder's every file.
  deps.files["Someone elses board.pcb.tsx"] = "";
  changed("Someone elses board.pcb.tsx");
  await session.settled();
  assert.equal(outside.length, 2, "a change to another file is not the circuit's");
});

test("a change from elsewhere to a code part's file reaches the sheet: every file the circuit is made of is watched", async () => {
  const BLINKER = readFileSync(new URL("Blinker.sch.tsx", dir), "utf8");
  const PART = readFileSync(new URL("blinker.circuit.ts", dir), "utf8");
  const deps = folder({ "Blinker.sch.tsx": BLINKER, "blinker.circuit.ts": PART });
  const outside: OpGraph[] = [];
  let changed: () => void = () => {};
  let watched: readonly string[] = [];
  let shown: OpGraph | null = null;
  const session = codeSession({
    ...circuitSession("Blinker.sch.tsx", { ...deps, write: async () => {}, watchFile: (onChange, paths) => ((watched = paths?.() ?? []), (changed = onChange), () => {}) }),
    shown: () => shown,
    onOutside: (x) => void outside.push(x.graph),
  });
  shown = await session.open();
  session.watch();
  assert.deepEqual([...watched].sort(), ["Blinker.sch.tsx", "blinker.circuit.ts"], "the schematic and the file its code part names are watched");
  // An agent moves D1 in the code part's file: the sheet must show what that file says, not only a change to the
  // file the circuit was opened from.
  const moved = PART.replace("at: [width / 2 + 5, 10]", "at: [width / 2 + 9, 10]");
  assert.notEqual(moved, PART);
  deps.files["blinker.circuit.ts"] = moved;
  changed();
  await session.settled();
  assert.equal(outside.length, 1, "a change to the code part's file is read");
  const expected = (await openCodeDocument("Blinker.sch.tsx", BLINKER, folder({ "Blinker.sch.tsx": BLINKER, "blinker.circuit.ts": moved }))).graph;
  assert.equal(codeMeaning("pcb", outside[0]!), codeMeaning("pcb", expected), "the sheet and the board say what the changed file declares");
});

test("a schematic opens with the board of its name; a board made from a schematic alone is a new .pcb.tsx beside it", async () => {
  const paired = await openCodeDocument("Divider.sch.tsx", SCH, folder({ "Divider.sch.tsx": SCH, "Divider.pcb.tsx": PCB }));
  assert.deepEqual(paired.files.map((f) => f.path), ["Divider.pcb.tsx", "Divider.sch.tsx"], "the circuit is its two files, the board first");
  const deps = folder({ "Divider.sch.tsx": SCH });
  const doc = await openCodeDocument("Divider.sch.tsx", SCH, deps);
  assert.equal(doc.kind, "sch");
  const next = placeBoardPart(assignFootprint(createBoard(doc.graph, 40, 30, 1.5, 0.035), "R1", "smd-0805"), "R1", 10, 10, 0, "top");
  const r = writeBackCode(doc, next);
  assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
  if (r.kind !== "ok") return;
  assert.deepEqual(r.writes.map((w) => w.path), ["Divider.pcb.tsx"], "the schematic does not change");
  assert.match(r.writes[0]!.text, /<board schematic="Divider.sch.tsx" width=\{40\} height=\{30\} core=\{1\.5\} copper=\{0\.035\}>/);
  const again = await evaluateCodeDocument(withFiles(doc, r.writes), deps);
  assert.deepEqual(again.files.map((f) => f.path), ["Divider.pcb.tsx", "Divider.sch.tsx"]);
  assert.equal(codeMeaning("pcb", again.graph), codeMeaning("pcb", next), "the files declare the circuit with its board");
});

test("a Python board is a circuit: it opens joined onto the schematic it names, and that schematic opens with it", { skip: skipPython }, async () => {
  const files = { "Divider.sch.tsx": SCH, "Divider.pcb.py": PCB_PY };
  const board = await openCodeDocument("Divider.pcb.py", PCB_PY, languages(files));
  assert.equal(board.kind, "pcb");
  assert.deepEqual(board.files.map((f) => f.path), ["Divider.pcb.py", "Divider.sch.tsx"]);
  const sch = await openCodeDocument("Divider.sch.tsx", SCH, languages(files));
  assert.deepEqual(sch.files.map((f) => f.path), ["Divider.pcb.py", "Divider.sch.tsx"], "the board of its name, in Python, is found by the name it gives");
  assert.equal(codeMeaning("pcb", sch.graph), codeMeaning("pcb", board.graph));
});

test("a board made from a Python schematic is a new .pcb.py beside it, in Python", { skip: skipPython }, async () => {
  const deps = languages({ "Divider.sch.py": SCH_PY });
  const doc = await openCodeDocument("Divider.sch.py", SCH_PY, deps);
  const next = placeBoardPart(assignFootprint(createBoard(doc.graph, 40, 30, 1.5, 0.035), "R1", "smd-0805"), "R1", 10, 10, 0, "top");
  const r = writeBackCode(doc, next);
  assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
  if (r.kind !== "ok") return;
  assert.deepEqual(r.writes.map((w) => w.path), ["Divider.pcb.py"], "the schematic does not change");
  assert.match(r.writes[0]!.text, /^from commandagi\.design\.pcb import /m);
  assert.match(r.writes[0]!.text, /schematic="Divider\.sch\.py"/);
  const again = await evaluateCodeDocument(withFiles(doc, r.writes), deps);
  assert.deepEqual(again.files.map((f) => f.path), ["Divider.pcb.py", "Divider.sch.py"]);
  assert.equal(codeMeaning("pcb", again.graph), codeMeaning("pcb", next), "the files declare the circuit with its board");
});

test("Board Setup's net classes are the board's <netclass> elements: written into the .pcb.tsx, read back, no project file", async () => {
  const deps = folder({ "Divider.sch.tsx": SCH, "Divider.pcb.tsx": PCB });
  const doc = await openCodeDocument("Divider.pcb.tsx", PCB, deps);
  const needs = (name: string) => `${name} names no net`;
  // A Default class and a class of the output net, as the table holds them; the Default row names no net (it holds every other).
  const set = withNetClassRows(doc.graph, [
    { name: "Default", clearance: 0.15, width: 0.2, nets: [] },
    { name: "Output", width: 0.5, nets: ["OUT"] },
  ], needs);
  const r = writeBackCode(doc, set);
  assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
  if (r.kind !== "ok") return;
  assert.deepEqual(r.writes.map((w) => w.path), ["Divider.pcb.tsx"], "the classes are the board's: no .kicad_pro is written");
  const text = r.writes[0]!.text;
  assert.match(text, /<netclass name="Default" nets=\{\["\*"\]\} (width=\{0\.2\} clearance=\{0\.15\}|clearance=\{0\.15\} width=\{0\.2\}) \/>/);
  assert.match(text, /<netclass name="Output" nets=\{\["OUT"\]\} width=\{0\.5\} \/>/);
  const again = await openCodeDocument("Divider.pcb.tsx", text, folder({ ...deps.files, "Divider.pcb.tsx": text }));
  const model = constraintModel(again.graph);
  assert.equal(model.rules.get("OUT")!.width, 0.5, "the router reads the class from the file");
  assert.equal(boardDesignRules(again.graph)!.ruleForNet("OUT").trackWidth, 0.5, "and so does the DRC");
  // A class keeps what the table does not show; a rename moves it, a removed row leaves the board.
  const kinded = setConstraint(again.graph, { ...model.netClasses.find((c) => c.name === "Output")!, kind: "sensitive" });
  const renamed = withNetClassRows(kinded, [{ was: "Output", name: "Divider out", width: 0.4, nets: ["OUT"] }], needs);
  assert.deepEqual(constraintModel(renamed).netClasses.map((c) => [c.name, c.kind, c.width]), [["Divider out", "sensitive", 0.4]]);
  assert.throws(() => withNetClassRows(renamed, [{ name: "Loose", nets: [] }], needs), /Loose names no net/);
  assert.throws(() => withNetClassRows(renamed, [{ name: "Default", viaDiameter: 0.3, viaDrill: 0.3, nets: [] }], needs), /via drill must be smaller/);
});

test("Board Setup's table starts with Default: a board that states none shows KiCad's, and writes it only when saved", async () => {
  const doc = await openCodeDocument("Divider.pcb.tsx", PCB, folder({ "Divider.sch.tsx": SCH, "Divider.pcb.tsx": PCB }));
  const none = netClassRowsOf(doc.graph);
  assert.deepEqual(none.map((r) => [r.name, r.nets, r.width, r.was]), [["Default", ["*"], 0.25, undefined]], "Default first, not yet on the board");
  assert.equal(constraintModel(doc.graph).netClasses.length, 0, "reading the table writes nothing");
  const set = withNetClassRows(doc.graph, [...none, { name: "Output", width: 0.5, nets: ["OUT"] }], (n) => n);
  const rows = netClassRowsOf(set);
  assert.deepEqual(rows.map((r) => r.name), ["Default", "Output"]);
  assert.equal(rows.filter((r) => r.name === "Default").length, 1, "a board that has a Default class gets no second");
});

test("the layout panel's kind chips put a net in ONE class per kind, written into the board, not a class per net", async () => {
  const deps = folder({ "Divider.sch.tsx": SCH, "Divider.pcb.tsx": PCB });
  const doc = await openCodeDocument("Divider.pcb.tsx", PCB, deps);
  const classes = (g: typeof doc.graph) => constraintModel(g).netClasses.map((c) => [c.name, c.kind, c.nets] as const);
  let g = withNetKindRule(doc.graph, "OUT", { kind: "sensitive" });
  g = withNetKindRule(g, "IN", { kind: "sensitive" });
  g = withNetKindRule(g, "GND", { kind: "noisy" });
  assert.deepEqual(classes(g), [["Sensitive", "sensitive", ["OUT", "IN"]], ["Noisy", "noisy", ["GND"]]], "two nets of a kind share one class");
  // The class's criticality is the kind's; a net that changes kind leaves the old class, which goes with its last net.
  g = withNetKindRule(g, "OUT", { criticality: 0.9 });
  assert.equal(constraintModel(g).netClasses.find((c) => c.name === "Sensitive")!.criticality, 0.9);
  g = withNetKindRule(g, "GND", { kind: "sensitive" });
  assert.deepEqual(classes(g), [["Sensitive", "sensitive", ["OUT", "IN", "GND"]]]);
  g = withNetKindRule(g, "IN", { kind: "signal" });
  assert.deepEqual(classes(g), [["Sensitive", "sensitive", ["OUT", "GND"]]], "back to a plain signal: in no class");
  const r = writeBackCode(doc, g);
  assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
  if (r.kind !== "ok") return;
  assert.equal((r.writes[0]!.text.match(/<netclass\b/g) ?? []).length, 1, "one element in the file");
  assert.match(r.writes[0]!.text, /<netclass name="Sensitive" kind="sensitive" nets=\{\["OUT", "GND"\]\} criticality=\{0\.9\} \/>/);
});

test("an end of copper that names a pad it does not reach is a broken end: where the board draws it, as DRC says it", async () => {
  const open = async (pcb: string) => new DocumentBoard((await openCodeDocument("Divider.pcb.tsx", pcb, folder({ "Divider.sch.tsx": SCH, "Divider.pcb.tsx": pcb }))).graph);
  assert.deepEqual((await open(PCB)).brokenEnds(), [], "the board as written: every end lands on the pad it names");
  // An agent moves V1 in the code: the traces still name V1's pins but no longer reach them.
  const moved = PCB.replace(/(<component name="V1"[^>]*pcbX=\{)10(\})/, "$110 + 15$2");
  assert.notEqual(moved, PCB);
  const broken = (await open(moved)).brokenEnds();
  assert.equal(broken.length, 2, "both traces that name V1's pins");
  assert.ok(broken.every((b) => b.names.startsWith("V1/")) && broken.every((b) => b.layer === "F.Cu"), JSON.stringify(broken));
  assert.deepEqual(broken.map((b) => [b.at.x, b.at.y]).sort((a, b) => a[0]! - b[0]!), [[9, 22], [11, 22]], "the ends are drawn where the copper stopped");
});

test("a KiCad project's net classes are read as the board's <netclass> at the import", () => {
  const pro = JSON.stringify({
    board: { design_settings: { rules: { min_clearance: 0.18 } } },
    net_settings: {
      classes: [{ name: "Default", clearance: 0.1, track_width: 0.2 }, { name: "Power", track_width: 0.6, nets: ["VBUS"] }, { name: "Spare" }],
      netclass_assignments: { GND: "Power" },
      netclass_patterns: [{ netclass: "Power", pattern: "V*" }, { netclass: "Power", pattern: "/sub/*/x" }],
    },
  });
  const { classes, unread } = projectNetClasses(pro);
  assert.deepEqual(classes.map((c) => [c.name, c.nets, c.width, c.clearance]), [
    ["Default", ["*"], 0.2, 0.18],
    ["Power", ["GND", "V*", "VBUS"], 0.6, undefined],
  ]);
  assert.equal(unread.length, 2, unread.join("; "));
});

test("a board file over a code part that declares board(): the circuit has one board, the file's, with its constraints", async () => {
  const blinker = (name: string) => readFileSync(new URL(name, dir), "utf8");
  const pcb = `export default () => (\n  <board schematic="Blinker.sch.tsx" width={50} height={25}>\n    <netclass name="Default" nets={["*"]} clearance={0.15} />\n  </board>\n);\n`;
  const deps = folder({ "Blinker.sch.tsx": blinker("Blinker.sch.tsx"), "blinker.circuit.ts": blinker("blinker.circuit.ts"), "Blinker.pcb.tsx": pcb });
  const doc = await openCodeDocument("Blinker.pcb.tsx", pcb, deps);
  const boards = Object.values(doc.graph.nodes).filter((n) => n.type === "eda.board");
  assert.equal(boards.length, 1, "the part's board() is replaced by the file's");
  const model = constraintModel(doc.graph);
  assert.deepEqual([model.netClasses.map((c) => c.name), model.defaultRule?.clearance], [["Default"], 0.15]);
  assert.deepEqual(outlineOf(doc.graph), { minX: 0, minY: 0, maxX: 50, maxY: 25 });
});

test("a wire or a label that binds a part a code part declares is refused, naming the file that declares it", async () => {
  const divider = readFileSync(new URL("Divider.sch.tsx", dir), "utf8");
  const sch = `export default () => (\n  <group name="B">\n    <resistor name="R9" resistance="1k" schX={12.7} schY={12.7} />\n    <code name="divider" source="Divider.sch.tsx" />\n  </group>\n);\n`;
  const deps = folder({ "B.sch.tsx": sch, "Divider.sch.tsx": divider });
  const doc = await openCodeDocument("B.sch.tsx", sch, deps);
  const pin = (ref: string) => ({ kind: "terminal" as const, ref: { holder: symbolOf(doc.graph, ref), terminal: "p1" } });
  // The sheet draws the gesture: both pins resolve, and R2 is a part the code part's file declares.
  const drawn = connectPins(doc.graph, pin("R9"), pin("R2"));
  if (drawn.kind !== "ok") assert.fail(drawn.detail);
  const refused = writeBackCode(doc, drawn.graph);
  assert.equal(refused.kind, "refused");
  assert.equal(refused.kind === "refused" && refused.reason, "the wire joins R2, which Divider.sch.tsx declares: no selector names a declared part from outside its file");
  assert.equal(refused.kind === "refused" && refused.source, "B.sch.tsx", "the refusal is on the file the edit was made in");
  const labeled = nameNet(doc.graph, pin("R2"), "OUT");
  if (labeled.kind !== "ok") assert.fail(labeled.detail);
  const refusedLabel = writeBackCode(doc, labeled.graph);
  assert.equal(refusedLabel.kind === "refused" && refusedLabel.reason, "the label OUT is on R2, which Divider.sch.tsx declares: no selector names a declared part from outside its file");
});

test("a <code> in a board file is not read: a code part is the schematic's", async () => {
  const board = `export default () => (\n  <board schematic="Divider.sch.tsx" width={40} height={30}>\n    <code name="divider" source="Divider.sch.tsx" />\n  </board>\n);\n`;
  await assert.rejects(openCodeDocument("Divider.pcb.tsx", board, folder({ "Divider.sch.tsx": SCH, "Divider.pcb.tsx": board })), /<code> is not read on a board/);
});

test("a code part's port set in the graph dock is written on its <code>; the board the part declares stays the part's", async () => {
  const blinker = (name: string) => readFileSync(new URL(name, dir), "utf8");
  const deps = folder({ "Blinker.sch.tsx": blinker("Blinker.sch.tsx"), "blinker.circuit.ts": blinker("blinker.circuit.ts") });
  const doc = await openCodeDocument("Blinker.sch.tsx", deps.files["Blinker.sch.tsx"]!, deps);
  const view = codeBlockView(doc.graph);
  const port = { ...view, nodes: { ...view.nodes, blinker: { ...view.nodes.blinker!, inputs: { ...view.nodes.blinker!.inputs, width: 44 } } } };
  const r = writeBackCode(doc, mergeCodeBlockView(doc.graph, port));
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.deepEqual(r.writes.map((w) => w.path), ["Blinker.sch.tsx"], "no board file: the board is blinker.circuit.ts's");
  assert.match(r.writes[0]!.text, /<code name="blinker" source="blinker.circuit.ts" inputs=\{\{ resistor: "330", width: 44 \}\} \/>/);
});

test("a wire to a code part's parameter is refused in the sheet's view, naming the file and the port", async () => {
  const blinker = (name: string) => readFileSync(new URL(name, dir), "utf8");
  const deps = folder({ "Blinker.sch.tsx": blinker("Blinker.sch.tsx"), "blinker.circuit.ts": blinker("blinker.circuit.ts") });
  const doc = await openCodeDocument("Blinker.sch.tsx", deps.files["Blinker.sch.tsx"]!, deps);
  const view = codeBlockView(doc.graph);
  const wired = { ...view, nodes: { ...view.nodes, blinker: { ...view.nodes.blinker!, inputs: { ...view.nodes.blinker!.inputs, resistor: wire("blinker", "out") } } } };
  const r = writeBackCode(doc, mergeCodeBlockView(doc.graph, wired));
  assert.equal(r.kind, "refused", "a wire is not written into the code file");
  assert.equal(r.kind === "refused" ? r.reason : "", "blinker.circuit.ts: inputs resistor are wired; this view needs them as values");
});

test("a wire that names a part a code part declares is refused; one between the schematic's own parts is written", async () => {
  const blinker = (name: string) => readFileSync(new URL(name, dir), "utf8");
  const sch = SCH.replace("</group>", `  <code name="blinker" source="blinker.circuit.ts" inputs={{ resistor: "330" }} />\n  </group>`);
  const deps = folder({ "Divider.sch.tsx": sch, "blinker.circuit.ts": blinker("blinker.circuit.ts") });
  const doc = await openCodeDocument("Divider.sch.tsx", sch, deps);
  const declared = Object.values(doc.graph.nodes).find((n) => (n.meta as Record<string, unknown> | undefined)?.code === "blinker" && n.inputs.ref === "C1")!;
  const pin = (declared.inputs.pins as { id: string }[])[0]!.id;
  // A wire from the sheet's own V1 to C1, which blinker.circuit.ts declares: no selector names a part across files.
  const cross = { ...doc.graph, nodes: { ...doc.graph.nodes, w_cross: { id: "w_cross", type: "sch.wire", label: "Wire", inputs: { "ends.1": wire("sym_V1_1", "p1"), "ends.2": wire(declared.id, pin) } } } };
  const r = writeBackCode(doc, cross);
  assert.equal(r.kind, "refused", "the wire is not written into either file");
  if (r.kind === "refused") assert.equal(r.source, "Divider.sch.tsx");
  // The same wire between two parts this schematic holds is written into its file.
  const own = { ...doc.graph, nodes: { ...doc.graph.nodes, w_own: { id: "w_own", type: "sch.wire", label: "Wire", inputs: { "ends.1": wire("sym_V1_1", "p1"), "ends.2": wire("sym_R2_1", "p2") } } } };
  const ok = writeBackCode(doc, own);
  assert.equal(ok.kind, "ok", ok.kind === "refused" ? ok.reason : "");
  if (ok.kind === "ok") {
    assert.deepEqual(ok.writes.map((w) => w.path), ["Divider.sch.tsx"]);
    assert.match(ok.writes[0]!.text, /<trace from="\.R2 > \.pin2" to="\.V1 > \.pin1" \/>/);
  }
  // And the file itself cannot say it: a <trace> naming a part another file declares fails at the run.
  const handed = sch.replace(`  <code name="blinker"`, `  <trace from=".V1 > .pos" to=".C1 > .pin1" />\n  <code name="blinker"`);
  await assert.rejects(openCodeDocument("Divider.sch.tsx", handed, deps), /C1/, "the schematic's run refuses a selector for a part it does not declare");
});

test("a code part's board facts are its file's: the board view's edit of a placement or a footprint is refused, naming the file", async () => {
  const blinker = (name: string) => readFileSync(new URL(name, dir), "utf8");
  const pcb = `export default () => (\n  <board schematic="Blinker.sch.tsx" width={50} height={25}>\n  </board>\n);\n`;
  const doc = await openCodeDocument("Blinker.pcb.tsx", pcb, folder({ "Blinker.sch.tsx": blinker("Blinker.sch.tsx"), "blinker.circuit.ts": blinker("blinker.circuit.ts"), "Blinker.pcb.tsx": pcb }));
  const board = new DocumentBoard(doc.graph);
  const r1 = board.footprints().find((f) => f.ref === "R1")!;
  board.moveFootprint(r1.id, 5, 5);
  const moved = writeBackCode(doc, board.graph);
  assert.equal(moved.kind, "refused", "a placement the code declares is not written into the board file");
  assert.equal(moved.kind === "refused" ? moved.reason : "", "R1's footprint and place on the board are declared by blinker.circuit.ts; edit them there");
  assert.equal(moved.kind === "refused" ? moved.source : "", "blinker.circuit.ts");
  const swapped = assignFootprint(doc.graph, r1.id, "smd-0805");
  const footprint = writeBackCode(doc, swapped);
  assert.equal(footprint.kind, "refused", "a footprint the code declares is not written into the board file");
  assert.equal(footprint.kind === "refused" ? footprint.source : "", "blinker.circuit.ts");
});
