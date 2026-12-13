// THE CODE RUNNER, in-process (the isolation is the worker's; the browser check covers it). Pinned here:
// TS, TSX (JSX against the SDK), CommonJS JSCAD and replicad files compile and declare their graphs; a file
// imports only the SDK and the importers; a file's own code nodes are rewritten relative to the opened
// document; the bounds refuse an oversized graph; runs are cached by content hash + inputs and an edited
// file runs again; lockDown takes the network globals away for good.
//
// Run:  cd packages/domain/document && node --import tsx --test code/runner.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { runCodeSource, compileCode, compileChecked, factorySource, runCompiled, CODE_LIMITS, type CodeFactory } from "./runner.js";
import { createCodeRun } from "./run.js";
import { lockDown } from "./lockdown.js";
import { evaluateGraphWithCode } from "../graph/evaluate.js";
import { createOpRegistry } from "../graph/registry.js";
import { expandCode, makeCodeNode, createCodeResolver } from "../graph/code.js";

const BLINKER = `
import { circuit, board, component, net, footprints as fp } from "commandagi/design";
export const params = { resistor: { default: "330" } };
export default ({ resistor }: { resistor: string }) =>
  circuit("Blinker", () => {
    board({ width: 30, height: 20 });
    const j1 = component({ ref: "J1", footprint: fp.pinHeader(2), at: [5, 8.73] });
    const r1 = component({ ref: "R1", value: resistor, footprint: fp.chip("0603", "R"), at: [14, 10] });
    const d1 = component({ ref: "D1", value: "red", footprint: fp.chip("0603", "LED"), at: [22, 10] });
    net("VIN", j1.pin(1), r1.pin(1));
    net("LED_A", r1.pin(2), d1.pin("A"));
    net("GND", d1.pin("K"), j1.pin(2));
  });
`;

const TSCIRCUIT = `
export default () => (
  <board width="20mm" height="12mm">
    <resistor name="R1" resistance="1k" footprint="0402" pcbX={-3} pcbY={0} />
    <led name="D1" footprint="0603" pcbX={3} pcbY={0} />
    <trace from=".R1 > .pin2" to=".D1 > .anode" />
  </board>
);
`;

test("a TS file declares a circuit, with its params' defaults and the node's inputs", () => {
  const out = runCodeSource({ path: "blinker.circuit.ts", source: BLINKER, inputs: { resistor: "470" } });
  assert.deepEqual(out.params, { resistor: { default: "330" } });
  assert.equal(out.graph.meta?.name, "Blinker");
  assert.equal(out.graph.nodes.part_R1!.inputs.value, "470");
  assert.equal(Object.values(out.graph.nodes).filter((n) => n.type === "eda.net").length, 3);
});

test("a TSX file compiles its JSX against the SDK: tscircuit tags declare the same circuit graph", () => {
  const out = runCodeSource({ path: "led.tsx", source: TSCIRCUIT, inputs: {} });
  assert.deepEqual(Object.keys(out.graph.nodes).sort(), ["Net-_R1-Pad2", "board", "part_D1", "part_R1"].map((k) => (k.startsWith("Net") ? "net_" + k : k)).sort());
  assert.match(compileCode("led.tsx", TSCIRCUIT), /commandagi\/jsx-runtime/);
});

test("CommonJS JSCAD and ESM replicad files declare parts", () => {
  const jscad = runCodeSource({
    path: "plate.js",
    source: `const { primitives, booleans } = require("@jscad/modeling");
      const main = ({ w }) => booleans.subtract(primitives.cuboid({ size: [w, 10, 2] }), primitives.cylinder({ radius: 1, height: 4 }));
      module.exports = { main, getParameterDefinitions: () => [{ name: "w", type: "float", initial: 30 }] };`,
    inputs: {},
  });
  assert.deepEqual(Object.values(jscad.graph.nodes).map((n) => [n.type, n.inputs.operation]), [["box", "new"], ["cylinder", "cut"]]);
  assert.deepEqual(jscad.graph.nodes.Box_1!.inputs.size, [30, 10, 2]);

  const rep = runCodeSource({
    path: "puck.ts",
    source: `import { drawCircle, makeCylinder } from "replicad";
      export default function main(_r: unknown, { h = 4 }: { h?: number }) { return drawCircle(10).sketchOnPlane("XY").extrude(h).cut(makeCylinder(2, h)); }`,
    inputs: { h: 6 },
  });
  assert.deepEqual(Object.values(rep.graph.nodes).map((n) => n.type), ["sketch", "extrude", "cylinder"]);
});

test("each importer reads its framework's common core and refuses the rest by name", () => {
  const run = (path: string, source: string) => runCodeSource({ path, source, inputs: {} });
  // JSCAD: rounded primitives, hulls and scaling are refused by name.
  const jscad = (body: string) => run("p.js", `const { primitives, transforms, hulls } = require("@jscad/modeling");\nmodule.exports = { main: () => ${body} };`);
  assert.throws(() => jscad("primitives.roundedCuboid({ size: [10, 10, 2], roundRadius: 1 })"), /primitives\.roundedCuboid is not read/);
  assert.throws(() => jscad("primitives.roundedCylinder({ radius: 2, height: 4, roundRadius: 1 })"), /primitives\.roundedCylinder is not read/);
  assert.throws(() => jscad("hulls.hull(primitives.cuboid({ size: [1, 1, 1] }), primitives.cuboid({ size: [2, 2, 2] }))"), /hulls\.hull is not read/);
  assert.throws(() => jscad("hulls.hullChain(primitives.cuboid({ size: [1, 1, 1] }), primitives.cuboid({ size: [2, 2, 2] }))"), /hulls\.hullChain is not read/);
  assert.throws(() => jscad("transforms.scale([2, 2, 2], primitives.cuboid({ size: [1, 1, 1] }))"), /transforms\.scale is not read/);
  // replicad: edge and face finders, shells and lofts need a kernel's topology, so they are refused by name.
  const replicad = (body: string) => run("p.ts", `import * as r from "replicad";\nexport default () => ${body};`);
  assert.throws(() => replicad("new r.EdgeFinder()"), /replicad EdgeFinder is not read/);
  assert.throws(() => replicad("new r.FaceFinder()"), /replicad FaceFinder is not read/);
  assert.throws(() => replicad("r.makeBox([0, 0, 0], [10, 10, 10]).shell()"), /replicad shell \(declare it with commandagi\/design shell\(\)\) is not read/);
  assert.throws(() => replicad('r.drawCircle(2).sketchOnPlane("XY").loftWith(r.drawCircle(4).sketchOnPlane("XY", 10))'), /replicad Sketch\.loftWith is not read/);
  // tscircuit: a chip's custom footprint and a board's autorouter are refused by name; its <trace>s become nets and no
  // copper is routed (a routed run would be an eda.conductor).
  const tscircuit = (body: string, board = "") => run("b.tsx", `export default () => (<board width="20mm" height="12mm"${board}>${body}</board>);`);
  const pad = '<smtpad shape="rect" width="1mm" height="1mm" pcbX={0} pcbY={0} portHints={["pin1"]} />';
  assert.throws(() => tscircuit(`<chip name="U1" footprint={<footprint>${pad}</footprint>} />`), /U1: a custom footprint \(<footprint> drawn in the file\) is not read by this importer/);
  assert.throws(() => tscircuit(`<chip name="U1" footprint="soic8"><footprint>${pad}</footprint></chip>`), /U1: a custom footprint \(<footprint> drawn in the file\) is not read by this importer/);
  assert.throws(() => tscircuit(`<resistor name="R1" resistance="1k" footprint="0402" />`, ' autorouter="autorouter"'), /<board name="">: prop autorouter is not read by this importer/);
  const traced = tscircuit(`<resistor name="R1" resistance="1k" footprint="0402" />\n<resistor name="R2" resistance="1k" footprint="0402" />\n<trace from=".R1 > .pin2" to=".R2 > .pin1" />`);
  const types = Object.values(traced.graph.nodes).map((n) => n.type);
  assert.deepEqual(types.filter((t) => t === "eda.net").length, 1, "the trace is a net");
  assert.ok(!types.some((t) => t === "eda.conductor"), "no copper is routed");
});

test("a file imports the SDK, the importers and the files it was given by relative path; console output is kept", () => {
  assert.throws(() => runCodeSource({ path: "a.ts", source: `import fs from "node:fs"; export default fs;`, inputs: {} }), /imports commandagi\/design, @jscad\/modeling, replicad and files by relative path/);
  assert.throws(() => runCodeSource({ path: "a.ts", source: `import x from "./b"; export default x;`, inputs: {} }), /imports \.\/b \(b\), which this run was not given/);
  const logs: string[] = [];
  runCodeSource({ path: "a.ts", source: `import { graph, node } from "commandagi/design"; console.log("hi", { n: 1 }); export default graph("G", () => node("x"));`, inputs: {} }, logs);
  assert.deepEqual(logs, ['hi {"n":1}']);
});

test("a file's code nodes are rewritten relative to the opened document", () => {
  const out = runCodeSource({
    path: "parts/wheel.ts",
    source: `import { assembly, instance } from "commandagi/design"; export default assembly("Cart", () => [instance("tire.ts"), instance("../hub.ts")]);`,
    inputs: {},
  });
  assert.deepEqual(Object.values(out.graph.nodes).map((n) => n.inputs.source), ["parts/tire.ts", "hub.ts"]);
});

test("the bounds refuse a graph with too many nodes", () => {
  const src = `import { graph, node } from "commandagi/design"; export default graph("G", () => { for (let i = 0; i <= ${CODE_LIMITS.maxNodes}; i++) node("x"); });`;
  assert.throws(() => runCodeSource({ path: "big.ts", source: src, inputs: {} }), new RegExp(`declared ${CODE_LIMITS.maxNodes + 1} nodes`));
});

test("runs are cached by content hash + inputs; an edited file runs again", async () => {
  const files: Record<string, string> = { "double.ts": `import { graph, node } from "commandagi/design"; export default ({ x = 1 }) => graph("D", () => node("add", { a: x, b: x }));` };
  let executed = 0;
  const run = createCodeRun({
    read: async (p) => files[p] ?? null,
    execute: async (input) => (executed++, runCodeSource(input)),
  });
  const reg = createOpRegistry();
  reg.register({ type: "add", inputs: [], outputs: [{ id: "out", name: "Out", type: "number" }], evaluate: (_n, i) => ({ out: Number(i.a) + Number(i.b) }) });
  const g = { id: "g", nodes: { c: makeCodeNode("c", "double.ts", { x: 4 }) }, outputs: ["c"] };
  assert.equal((await evaluateGraphWithCode(g, reg, undefined, run)).outputs.c!.out, 8);
  assert.equal((await evaluateGraphWithCode(g, reg, undefined, run)).outputs.c!.out, 8);
  assert.equal(executed, 1, "same text, same inputs: one run");
  files["double.ts"] = files["double.ts"]!.replace("a: x, b: x", "a: x, b: 10");
  assert.equal((await evaluateGraphWithCode(g, reg, undefined, run)).outputs.c!.out, 14);
  assert.equal(executed, 2);
  const missing = await run("nope.ts", {});
  assert.match(missing.error!, /nope\.ts cannot be read/);
  assert.match((await run("notes.md", {})).error!, /runs a \.ts, \.tsx, \.js, \.jsx, \.py or \.rs file/);
});

test("expansion of a run file merges the circuit it declares", async () => {
  const run = createCodeRun({ read: async () => BLINKER, execute: async (i) => runCodeSource(i) });
  const resolver = createCodeResolver();
  resolver.set("blinker.ts", {}, await run("blinker.ts", {}));
  const ex = expandCode({ id: "eda:host", nodes: { code: makeCodeNode("code", "blinker.ts") } }, resolver);
  assert.deepEqual(ex.errors, {});
  assert.ok(ex.graph.nodes["code/part_R1"]);
  assert.deepEqual(ex.terminals, { code: ["code/board"] });
});

test("lockDown takes the network, storage and thread globals away, and they stay away", () => {
  class Base {}
  Object.assign(Base.prototype, { fetch: () => "net", WebSocket: class {} });
  const scope = Object.assign(Object.create(Base.prototype), { XMLHttpRequest: class {}, indexedDB: {}, postMessage: () => "kept" });
  const blocked = lockDown(scope);
  assert.deepEqual(blocked.sort(), ["WebSocket", "XMLHttpRequest", "fetch", "indexedDB"]);
  assert.equal(scope.fetch, undefined);
  assert.equal(Object.getPrototypeOf(scope).fetch, undefined);
  assert.throws(() => Object.defineProperty(Object.getPrototypeOf(scope), "fetch", { value: () => 1 }), /Cannot redefine/);
  assert.throws(() => Object.defineProperty(scope, "XMLHttpRequest", { value: class {} }), /Cannot redefine/);
  assert.equal(scope.postMessage(), "kept");
});

test("a host that holds the isolation compiles the factory itself: the same declaration as an in-process run", () => {
  const input = { path: "blinker.circuit.ts", source: BLINKER, inputs: { resistor: "1k" } };
  const factory = (0, eval)(factorySource(compileChecked(input.path, input.source))) as CodeFactory;
  const hosted = runCompiled(input, factory);
  assert.deepEqual(hosted.graph, runCodeSource(input).graph);
  assert.deepEqual(hosted.params, { resistor: { default: "330" } });
});

test("a code run remembers each file's declared parameters (the ports of its block)", async () => {
  let current = BLINKER;
  const run = createCodeRun({ read: async () => current, execute: async (input) => runCodeSource(input) });
  assert.equal(run.paramsOf("blinker.circuit.ts"), undefined, "not before it has run");
  await run("blinker.circuit.ts", { resistor: "470" });
  assert.deepEqual(run.paramsOf("blinker.circuit.ts"), { resistor: { default: "330" } });
  // A file that then fails declares nothing new: its block keeps the ports of its last run.
  current = "export default (";
  const failed = await run("blinker.circuit.ts", { resistor: "470" });
  assert.ok(failed.error, "the run failed");
  assert.deepEqual(run.paramsOf("blinker.circuit.ts"), { resistor: { default: "330" } }, "a failed run does not empty the ports");
});

test("what a node holds that is not a node names its elements: a note in a loop says it ran several times", () => {
  const source = `export default () => (
  <song name="Loop">
    <track name="Keys">
      <instrument preset="grandPiano" />
      <clip name="Keys 1">
        <note pitch="C4" start={0} />
        {[0, 1, 2].map((i) => <note pitch={64 + i} start={i + 1} />)}
      </clip>
    </track>
  </song>
);
`;
  const out = runCodeSource({ path: "Loop.mus.tsx", source, inputs: {} });
  const clip = out.graph.nodes["clip_Keys_1"]!;
  type Src = { tag: string; line: number; evaluations: number; props: Record<string, { literal: boolean; expr?: string }> };
  const sources = clip.meta?.sources as Record<string, Src>;
  assert.equal(sources["note:clip_Keys_1_n1"]!.line, 6);
  assert.equal(sources["note:clip_Keys_1_n1"]!.evaluations, 1);
  assert.equal(sources["note:clip_Keys_1_n3"]!.evaluations, 3, "the mapped note ran three times");
  assert.equal(sources["note:clip_Keys_1_n3"]!.props.pitch!.expr, "64 + i");
  assert.equal((clip.meta?.source as Src).tag, "clip");
});

test("a helper that puts its elements into a list it is handed declares each once (its numbers are not probed)", () => {
  // A building library's shape: `beam(parts, id, length)` pushes a box into `parts`; the file shows the list.
  const lib = `export function beam(parts: unknown[], id: string, length: number) {
  parts.push(<box id={id} name={id} center={[length / 2, 0, 0]} size={[length, 100, 200]} operation="new" />);
  return id;
}
export const column = (id: string, height: number) => <box id={id} name={id} center={[0, 0, height / 2]} size={[300, 300, height]} operation="new" />;`;
  const main = `import { beam, column } from "./lib.tsx";
const parts: unknown[] = [];
beam(parts, "b1", 7500);
beam(parts, "b2", 6000);
export default () => <part name="Frame">{parts}{column("c1", 9000)}</part>;`;
  const r = runCodeSource({ path: "frame.3d.tsx", source: main, inputs: {}, files: { "lib.tsx": lib } });
  assert.deepEqual(Object.keys(r.graph.nodes).filter((k) => /^[bc]\d$/.test(k)).sort(), ["b1", "b2", "c1"]);
});
