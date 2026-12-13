// CODE-DECLARED CIRCUITS (docs/wave-h.md §3), against the shipped examples in examples/eda/code: a schematic
// whose one element is a code part opens as the circuit its file declares (the SDK's `circuit()` in
// `blinker.circuit.ts`, tscircuit JSX in `indicator.tsx`); an edit to a declared part is written into that file, or
// refused naming the file when the file cannot say it.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/code-parts.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { runCodeSource } from "@commandagi/document/code/runner";
import { readNets, readParts } from "./circuit";
import { expandCircuitCode, sourceBeside, writeDeclared } from "./code-parts";
import { openCodeDocument, writeBackCode, type CodeDeps } from "./code-document";
import { createCodeRun } from "@commandagi/document/code";
import { addIdealPart, moveSheetSymbol } from "./schematic/authoring";
import { closeLanguages, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { addCodePart } from "./code-parts";
import { emptySheet, writeBackSheet } from "./schematic/code-source";
import type { OpGraph } from "@commandagi/document/graph";

after(closeLanguages);

const dir = fileURLToPath(new URL("../../../../../working/home+user-commandagi+examples/eda/code/", import.meta.url));
const read = (p: string) => readFile(path.join(dir, p), "utf8").catch(() => null);
const deps: CodeDeps = { read, run: async (p, source, inputs) => runCodeSource({ path: p, source, inputs: inputs ?? {} }).graph };
const open = async (name: string) => openCodeDocument(name, (await read(name))!, deps);

for (const [file, source] of [
  ["Blinker.sch.tsx", "blinker.circuit.ts"],
  ["Indicator.sch.tsx", "indicator.tsx"],
] as const) {
  test(`${file}: ${source} declares four parts on three nets and a board`, async () => {
    const doc = await open(file);
    const parts = readParts(doc.graph);
    assert.deepEqual(parts.map((p) => p.params.ref).sort(), ["C1", "D1", "J1", "R1"]);
    assert.equal(readNets(doc.graph).length, 3);
    assert.equal(Object.values(doc.graph.nodes).filter((n) => n.type === "eda.board").length, 1);
    assert.ok(Object.values(doc.graph.nodes).every((n) => n.type === "code" || n.meta?.code), "every declared node is marked as the file's");
    assert.deepEqual(doc.files.map((f) => f.path), [file, source], "the code part's file is one of the document's files");
  });
}

test("an edit to a declared part is written into its file; one the file cannot say is refused with the reason", async () => {
  // A circuit whose one node runs the shipped schematic in code: a drag of its R2 rewrites R2's literals there.
  const run = createCodeRun({ read, execute: async (input) => runCodeSource(input) });
  const sch = { id: "eda:board", meta: { domain: "eda", name: "Board" }, nodes: { divider: { id: "divider", type: "code", label: "Divider.sch.tsx", inputs: { source: "Divider.sch.tsx" } } } };
  const { doc, pristine } = await expandCircuitCode(sch, run);
  const text = (await read("Divider.sch.tsx"))!;
  const texts = new Map([["Divider.sch.tsx", text]]);
  assert.deepEqual(writeDeclared(doc, pristine!, texts), { kind: "ok", writes: [] }, "the circuit as opened writes nothing");
  const moved = moveSheetSymbol(doc, "divider/sym_R2_1", { x: 152.4, y: 88.9 });
  const w = writeDeclared(moved, pristine!, texts);
  assert.equal(w.kind, "ok");
  assert.deepEqual(w.kind === "ok" && w.writes.map((x) => [x.source, x.text]), [["Divider.sch.tsx", text.replace("      schX={139.7}", "      schX={152.4}")]]);
  assert.equal(sourceBeside("boards/Blinker.sch.tsx", "blinker.circuit.ts"), "boards/blinker.circuit.ts");

  assert.equal(writeDeclared(doc, pristine!, texts).kind, "ok");
});

// THE SDK'S CALL FORM: `component({ … })` takes an edit as an element does, each literal where it is written.
const edited = (g: OpGraph, ref: string, inputs: Record<string, unknown>): OpGraph => {
  const n = Object.values(g.nodes).find((x) => x.inputs.ref === ref)!;
  return { ...g, nodes: { ...g.nodes, [n.id]: { ...n, inputs: { ...n.inputs, ...inputs } } } };
};
test("blinker.circuit.ts: a component's value and place change only those literals; a computed one is refused by name and line", async () => {
  const blinker = await open("Blinker.sch.tsx");
  const text = (await read("blinker.circuit.ts"))!;
  const write = (g: OpGraph) => writeBackCode(blinker, g);
  const red = write(edited(blinker.graph, "D1", { value: "green" }));
  if (red.kind !== "ok") assert.fail(red.reason);
  assert.deepEqual(red.writes.map((w) => [w.path, w.text]), [["blinker.circuit.ts", text.replace(`value: "red"`, `value: "green"`)]]);

  const at = (blinker.graph.nodes["blinker/part_J1"]!.inputs.placement ?? {}) as Record<string, unknown>;
  const moved = write(edited(blinker.graph, "J1", { placement: { ...at, y: 9.5 } }));
  if (moved.kind !== "ok") assert.fail(moved.reason);
  assert.deepEqual(moved.writes.map((w) => w.text), [text.replace("at: [4, 8.73]", "at: [4, 9.5]")]);

  // R1's y is a literal in a list whose x is computed: the literal alone is written.
  const r1 = (blinker.graph.nodes["blinker/part_R1"]!.inputs.placement ?? {}) as Record<string, unknown>;
  const down = write(edited(blinker.graph, "R1", { placement: { ...r1, y: 11 } }));
  if (down.kind !== "ok") assert.fail(down.reason);
  assert.deepEqual(down.writes.map((w) => w.text), [text.replace("at: [width / 2 - 3, 10]", "at: [width / 2 - 3, 11]")]);

  assert.deepEqual(write(edited(blinker.graph, "R1", { value: "1k" })), {
    kind: "refused",
    reason: "blinker.circuit.ts: R1's value is computed by `resistor` in line 18; change it in the code",
    source: "blinker.circuit.ts",
  });
  assert.deepEqual(write(edited(blinker.graph, "R1", { placement: { ...r1, x: 3 } })), {
    kind: "refused",
    reason: "blinker.circuit.ts: R1's at[0] is computed by `width / 2 - 3` in line 18; change it in the code",
    source: "blinker.circuit.ts",
  });
  // What has no key of the call is refused by name, and the file's nets and board are its code.
  const board = blinker.graph.nodes["blinker/board"]!;
  const r = write({ ...blinker.graph, nodes: { ...blinker.graph.nodes, [board.id]: { ...board, inputs: { ...board.inputs, thicknessMm: 1.2 } } } });
  assert.equal(r.kind, "refused");
  assert.match(r.kind === "refused" ? r.reason : "", /^blinker\.circuit\.ts: Board's thicknessMm has no key of the board call in line 16; change it in the code$/);
});

test("a call in a loop, or with a spread, is refused by name; a call's key after the spread is written", async () => {
  const source = (body: string) => `import { board, circuit, component, footprints as fp } from "commandagi/design";
const shared = { footprint: fp.chip("0603", "R") };
export default circuit("Loop", () => {
  board({ width: 20, height: 10 });
${body}
});
`;
  const open2 = async (body: string) => {
    const text = source(body);
    const files: Record<string, string> = { "Loop.sch.tsx": `export default () => <group name="Loop"><code name="loop" source="loop.circuit.ts" /></group>;\n`, "loop.circuit.ts": text };
    const r = (p: string) => Promise.resolve(files[p] ?? null);
    const d: CodeDeps = { read: r, run: async (p, t, inputs) => runCodeSource({ path: p, source: t, inputs: inputs ?? {} }).graph };
    return { doc: await openCodeDocument("Loop.sch.tsx", files["Loop.sch.tsx"]!, d), text };
  };
  const looped = await open2(`  for (const ref of ["R1", "R2"]) component({ ref, value: "1k", ...shared });`);
  const r = writeBackCode(looped.doc, edited(looped.doc.graph, "R1", { value: "2k" }));
  assert.equal(r.kind, "refused");
  assert.match(r.kind === "refused" ? r.reason : "", /R1 comes from the component\(…\) in line 5, which runs 2 times/);

  const spread = await open2(`  component({ ...shared, ref: "R1", value: "1k" });\n  component({ ref: "R2", value: "1k", ...shared });`);
  const after = writeBackCode(spread.doc, edited(spread.doc.graph, "R1", { value: "2k" }));
  if (after.kind !== "ok") assert.fail(after.reason);
  assert.ok(after.writes[0]!.text.includes(`component({ ...shared, ref: "R1", value: "2k" })`));
  const before = writeBackCode(spread.doc, edited(spread.doc.graph, "R2", { value: "2k" }));
  assert.equal(before.kind, "refused");
  assert.match(before.kind === "refused" ? before.reason : "", /R2's value is computed by `\.\.\.shared` in line 6/);
});

// A CIRCUIT OF CALLS TAKES PARTS: a resistor the editor adds is a `component` after the file's last call, named by its
// reference, and a part removed takes its call and its pins out of the nets that name them.
const CIRCUIT_TS = `import { board, circuit, component, footprints as fp, net } from "commandagi/design";

export default circuit("Filter", () => {
  board({ width: 20, height: 10 });
  const r1 = component({ ref: "R1", value: "1k", footprint: fp.chip("0603", "R"), at: [5, 5] });
  const c1 = component({ ref: "C1", value: "100n", footprint: fp.chip("0603", "C"), at: [10, 5] });

  net("OUT", r1.pin(2), c1.pin(1));
});
`;
const CIRCUIT_PY = `from commandagi.design import board, circuit, component, footprints as fp, net


def main():
    def body():
        board(width=20, height=10)
        r1 = component("R1", fp.chip("0603", "R"), value="1k", at=(5, 5))
        c1 = component("C1", fp.chip("0603", "C"), value="100n", at=(10, 5))
        net("OUT", r1.pin(2), c1.pin(1))
    return circuit("Filter", body)
`;
for (const [name, text, skip, added, gone] of [
  ["Filter.sch.tsx", CIRCUIT_TS, false, `  const r2 = component({ ref: "R2", value: "1k", footprint: fp.chip("0603", "R"), symbol: "Ideal:R" });\n`, `net("OUT", c1.pin(1))`],
  ["Filter.sch.py", CIRCUIT_PY, skipPython, `        r2 = component("R2", fp.chip("0603", "R"), value="1k", symbol="Ideal:R")\n`, `net("OUT", c1.pin(1))`],
] as const) {
  test(`${name}: a resistor added is a new call, and a part removed takes its call and its net pin; each reopened`, { skip }, async () => {
    const files = new Map<string, string>([[name, text]]);
    const d: CodeDeps = { read: async (p) => files.get(p) ?? null, run: async (p, t, inputs) => (await runCode(p, t, inputs ?? {})).graph };
    const reopen = async (t: string) => openCodeDocument(name, t, d);
    const doc = await reopen(text);
    assert.deepEqual(readParts(doc.graph).map((p) => p.params.ref).sort(), ["C1", "R1"]);

    const add = writeBackCode(doc, addIdealPart(doc.graph, "R").graph.nodes.R2 ? addIdealPart(doc.graph, "R").graph : doc.graph);
    if (add.kind !== "ok") assert.fail(add.reason);
    const grown = add.writes[0]!.text;
    assert.ok(grown.includes(added), grown);
    const parts = readParts((await reopen(grown)).graph);
    assert.deepEqual(parts.map((p) => [p.params.ref, p.params.value]).sort(), [["C1", "100n"], ["R1", "1k"], ["R2", "1k"]]);

    const part = Object.values(doc.graph.nodes).find((n) => n.inputs.ref === "R1")!;
    const { [part.id]: _r1, ...nodes } = doc.graph.nodes;
    const gone1 = writeBackCode(doc, { ...doc.graph, nodes });
    if (gone1.kind !== "ok") assert.fail(gone1.reason);
    const shrunk = gone1.writes[0]!.text;
    assert.ok(shrunk.includes(gone) && !shrunk.includes("R1"), shrunk);
    const left = await reopen(shrunk);
    assert.deepEqual(readParts(left.graph).map((p) => p.params.ref), ["C1"]);

    // A voltage source has no footprint of the SDK to name: refused by name.
    const v = writeBackCode(doc, addIdealPart(doc.graph, "V").graph);
    assert.equal(v.kind === "refused" ? v.reason : "written", "V1 has no footprint of the SDK's to write; write it in the code");
  });
}

// A code part in Python or Rust: the file's run maps its calls, and the map stays with the code part when what the
// file declares is merged into the circuit, so an edit there is written into the file in its language.
for (const [source, skip, literal, line] of [
  ["Divider.sch.py", skipPython, ["        sch_x=139.7,", "        sch_x=152.4,"], 16],
  ["Divider.sch.rs", skipRust, ["            .sch_x(139.7)", "            .sch_x(152.4)"], 15],
] as const) {
  test(`a code part in ${source.endsWith(".py") ? "Python" : "Rust"} (${source}): an edit to a part it declares is written into its file`, { skip }, async () => {
    const run = createCodeRun({ read, execute: (input) => runCode(input.path, input.source, input.inputs) });
    const empty = { id: "eda:board", meta: { domain: "eda", name: "Board" }, nodes: {} };
    const { graph: sch, code } = addCodePart(empty, source);
    const { doc, pristine, errors } = await expandCircuitCode(sch, run);
    assert.deepEqual(errors, {});
    const text = (await read(source))!;
    const texts = new Map([[source, text]]);
    assert.deepEqual(writeDeclared(doc, pristine!, texts), { kind: "ok", writes: [] }, "the circuit as opened writes nothing");

    const moved = writeDeclared(moveSheetSymbol(doc, `${code}/sym_R2_1`, { x: 152.4, y: 88.9 }), pristine!, texts);
    assert.deepEqual(moved, { kind: "ok", writes: [{ source, text: text.replace(literal[0], literal[1]) }] }, "a drag rewrites one literal of the file");
    // The written file declares the moved part.
    const again = await runCode(source, moved.kind === "ok" ? moved.writes[0]!.text : "");
    assert.ok(JSON.stringify(again.graph.nodes.sym_R2_1).includes("152.4"), "R2's symbol is where it was dragged");

    // A computed attribute is refused with the file's name and line, as in the file opened itself.
    const computed = text.replace(literal[0], literal[0].replace("139.7", "114.3 + 25.4"));
    const computedRun = createCodeRun({ read: async () => computed, execute: (input) => runCode(input.path, input.source, input.inputs) });
    const c = await expandCircuitCode(sch, computedRun);
    const refused = writeDeclared(moveSheetSymbol(c.doc, `${code}/sym_R2_1`, { x: 152.4, y: 88.9 }), c.pristine!, new Map([[source, computed]]));
    assert.equal(refused.kind, "refused");
    assert.equal(refused.kind === "refused" ? refused.reason : "", `${source}: R2's sch_x is computed by \`114.3 + 25.4\` in line ${line}; change it in the code`);
  });
}

// SUPPRESSING A CODE PART is the schematic's own edit (the graph dock's mute): its file says `suppressed`, a suppressed
// part is not run and declares nothing, and unsuppressing it writes the file back as it was.
test("Blinker.sch.tsx: suppressing its code part writes suppressed into the schematic; reopened, the part declares nothing; unsuppressed, the file is as it was", async () => {
  const text = (await read("Blinker.sch.tsx"))!;
  const doc = await open("Blinker.sch.tsx");
  const muted = (g: OpGraph, disabled: boolean): OpGraph => ({ ...g, nodes: { ...g.nodes, blinker: { ...g.nodes.blinker!, disabled } } });
  const off = writeBackCode(doc, muted(doc.graph, true));
  if (off.kind !== "ok") assert.fail(off.reason);
  assert.deepEqual(off.writes.map((w) => w.path), ["Blinker.sch.tsx"], "only the schematic changes; the part's file is not touched");
  const suppressed = off.writes[0]!.text;
  assert.equal(suppressed, text.replace(`inputs={{ resistor: "330" }} />`, `inputs={{ resistor: "330" }} suppressed />`));
  const reopened = await openCodeDocument("Blinker.sch.tsx", suppressed, deps);
  assert.equal(reopened.graph.nodes.blinker!.disabled, true);
  assert.deepEqual(readParts(reopened.graph), [], "a suppressed part declares nothing");
  const on = writeBackCode(reopened, muted(reopened.graph, false));
  if (on.kind !== "ok") assert.fail(on.reason);
  assert.deepEqual(on.writes.map((w) => [w.path, w.text]), [["Blinker.sch.tsx", text]]);
  const again = await openCodeDocument("Blinker.sch.tsx", text, deps);
  assert.deepEqual(readParts(again.graph).map((p) => p.params.ref).sort(), ["C1", "D1", "J1", "R1"], "unsuppressed, it declares its parts again");
});

for (const [lang, skip, said] of [
  ["py", skipPython, "suppressed=True"],
  ["rs", skipRust, `.attr("suppressed", true)`],
] as const) {
  test(`a schematic in ${lang === "py" ? "Python" : "Rust"} says a suppressed code part (${said}), and runs back to it`, { skip }, async () => {
    const name = `Blinker.sch.${lang}`;
    const { graph } = addCodePart({ id: "s", nodes: {} }, "blinker.circuit.ts");
    const muted = (g: OpGraph, disabled: boolean): OpGraph => ({ ...g, nodes: { ...g.nodes, blinker: { ...g.nodes.blinker!, disabled } } });
    const blank = writeBackSheet("", emptySheet("Blinker"), muted(graph, true), "Blinker", lang);
    if (blank.kind !== "ok") assert.fail(blank.reason);
    assert.ok(blank.text.includes(said), blank.text);
    const ran = (await runCode(name, blank.text)).graph;
    assert.equal(ran.nodes.blinker!.disabled, true);
    const on = writeBackSheet(blank.text, ran, muted(ran, false), "Blinker", lang);
    if (on.kind !== "ok") assert.fail(on.reason);
    assert.ok(!on.text.includes("suppressed"), on.text);
    assert.equal((await runCode(name, on.text)).graph.nodes.blinker!.disabled, undefined);
  });
}
