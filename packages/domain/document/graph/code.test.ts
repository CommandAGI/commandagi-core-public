// CODE NODES — a part of the graph authored as a source file. Pinned here: the `code` op is in every
// registry; evaluation reports a file it has not run instead of guessing; a run's subgraph is evaluated with
// the same registry and the node outputs its terminal; the file's content hash and the node's inputs key
// the memo (an unchanged file with unchanged inputs is not run twice, an edited file re-evaluates); a wired
// input reaches the file; nested code nodes resolve; expansion merges a file's nodes under the code node's
// id and collapse drops them again, refusing a save that edited one.
//
// Run:  cd packages/domain/document && node --import tsx --test graph/code.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CODE_OP,
  codeBlockView,
  codeParamPorts,
  pruneCodeInputs,
  codeEditMessage,
  collapseCode,
  createCodeResolver,
  expandCode,
  expandGraphWithCode,
  hasCodeNodes,
  isCodeDerived,
  makeCodeNode,
  mergeCodeBlockView,
  resolveCodePath,
  type CodeEntry,
} from "./code.js";
import { evaluateGraph, evaluateGraphWithCode, type EvalCache } from "./evaluate.js";
import { createOpRegistry, type OpRegistry } from "./registry.js";
import { wire, type GraphNode, type OpGraph } from "./types.js";

const n = (id: string, type: string, inputs: GraphNode["inputs"] = {}): GraphNode => ({ id, type, inputs });

function mathRegistry(counter?: { evals: number }): OpRegistry {
  const reg = createOpRegistry();
  reg.register({
    type: "num",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: "number" }],
    evaluate: (_n, i) => {
      if (counter) counter.evals++;
      return { out: Number(i.value ?? 0) };
    },
  });
  reg.register({
    type: "add",
    inputs: [
      { id: "a", name: "A", type: "number" },
      { id: "b", name: "B", type: "number" },
    ],
    outputs: [{ id: "out", name: "Out", type: "number" }],
    evaluate: (_n, i) => {
      if (counter) counter.evals++;
      return { out: Number(i.a ?? 0) + Number(i.b ?? 0) };
    },
  });
  return reg;
}

/** What a file `double.ts` declares when run with { x }: num(x) + num(x). */
function doubleGraph(x: number): OpGraph {
  return {
    id: "double",
    nodes: {
      a: n("a", "num", { value: x }),
      sum: n("sum", "add", { a: wire("a", "out"), b: wire("a", "out") }),
    },
    outputs: ["sum"],
  };
}

function fakeFiles(files: Record<string, (inputs: Record<string, unknown>) => OpGraph>, hashes: Record<string, string> = {}) {
  const runs: string[] = [];
  const run = async (source: string, inputs: Record<string, unknown>): Promise<CodeEntry> => {
    runs.push(source + " " + JSON.stringify(inputs));
    const f = files[source];
    if (!f) return { hash: "", error: `${source} does not exist` };
    return { hash: hashes[source] ?? "h-" + source, graph: f(inputs) };
  };
  return { run, runs };
}

test("the code op is in every registry", () => {
  assert.equal(createOpRegistry().get(CODE_OP)?.type, CODE_OP);
});

test("evaluation reports a file it has not run, and never guesses its output", () => {
  const g: OpGraph = { id: "g", nodes: { c: makeCodeNode("c", "double.ts", { x: 2 }) }, outputs: ["c"] };
  const res = evaluateGraph(g, mathRegistry(), undefined);
  assert.match(res.errors.c!, /double\.ts has not been run/);
  assert.deepEqual(res.codeRequests, [{ node: "c", source: "double.ts", inputs: { x: 2 } }]);
  assert.equal(res.outputs.c, undefined);
});

test("a run's subgraph is evaluated with the same registry and the node outputs its terminal", async () => {
  const { run } = fakeFiles({ "double.ts": (i) => doubleGraph(Number(i.x)) });
  const g: OpGraph = {
    id: "g",
    nodes: {
      c: makeCodeNode("c", "double.ts", { x: 21 }),
      plus: n("plus", "add", { a: wire("c", "out"), b: 0.5 }),
    },
    outputs: ["plus"],
  };
  const res = await evaluateGraphWithCode(g, mathRegistry(), undefined, run);
  assert.deepEqual(res.errors, {});
  assert.equal(res.outputs.c!.out, 42);
  assert.equal(res.outputs.c!.sum, 42, "every terminal is an output port named by its id");
  assert.equal(res.outputs.plus!.out, 42.5);
});

test("a wired input reaches the file; the file is run once per distinct input", async () => {
  const { run, runs } = fakeFiles({ "double.ts": (i) => doubleGraph(Number(i.x)) });
  const g: OpGraph = {
    id: "g",
    nodes: {
      k: n("k", "num", { value: 5 }),
      c: makeCodeNode("c", "double.ts", { x: wire("k", "out") }),
      d: makeCodeNode("d", "double.ts", { x: 5 }),
    },
    outputs: ["c", "d"],
  };
  const res = await evaluateGraphWithCode(g, mathRegistry(), undefined, run);
  assert.equal(res.outputs.c!.out, 10);
  assert.equal(res.outputs.d!.out, 10);
  assert.deepEqual(runs, ['double.ts {"x":5}']);
});

test("the memo keys on the file's content hash plus the inputs", async () => {
  const counter = { evals: 0 };
  const reg = mathRegistry(counter);
  const cache: EvalCache = new Map();
  const g: OpGraph = { id: "g", nodes: { c: makeCodeNode("c", "double.ts", { x: 3 }) }, outputs: ["c"] };
  const resolver = createCodeResolver();
  resolver.set("double.ts", { x: 3 }, { hash: "v1", graph: doubleGraph(3) });
  evaluateGraph(g, reg, undefined, { cache, code: resolver });
  const first = counter.evals;
  evaluateGraph(g, reg, undefined, { cache, code: resolver });
  assert.equal(counter.evals, first, "same file, same inputs: nothing re-evaluates");

  // The file was edited: a new hash and a new subgraph. The node must not serve the old memo.
  resolver.set("double.ts", { x: 3 }, { hash: "v2", graph: { ...doubleGraph(3), nodes: { ...doubleGraph(3).nodes, a: n("a", "num", { value: 4 }) } } });
  const res = evaluateGraph(g, reg, undefined, { cache, code: resolver });
  assert.equal(res.outputs.c!.out, 8);
});

test("a failed run is the node's error", async () => {
  const { run } = fakeFiles({});
  const g: OpGraph = { id: "g", nodes: { c: makeCodeNode("c", "missing.ts") }, outputs: ["c"] };
  const res = await evaluateGraphWithCode(g, mathRegistry(), undefined, run);
  assert.match(res.errors.c!, /missing\.ts does not exist/);
});

test("a file may declare code nodes of its own", async () => {
  const { run } = fakeFiles({
    "outer.ts": () => ({
      id: "outer",
      nodes: {
        inner: makeCodeNode("inner", "double.ts", { x: 4 }),
        plus: n("plus", "add", { a: wire("inner", "out"), b: 1 }),
      },
      outputs: ["plus"],
    }),
    "double.ts": (i) => doubleGraph(Number(i.x)),
  });
  const g: OpGraph = { id: "g", nodes: { c: makeCodeNode("c", "outer.ts") }, outputs: ["c"] };
  const res = await evaluateGraphWithCode(g, mathRegistry(), undefined, run);
  assert.deepEqual(res.errors, {});
  assert.equal(res.outputs.c!.out, 9);
});

test("expansion merges a file's nodes under the code node's id; collapse drops them and refuses edits", () => {
  const resolver = createCodeResolver();
  resolver.set("double.ts", { x: 2 }, { hash: "h", graph: doubleGraph(2) });
  const g: OpGraph = {
    id: "g",
    nodes: {
      c: makeCodeNode("c", "double.ts", { x: 2 }),
      host: n("host", "add", { a: wire("c/a", "out"), b: 1 }),
    },
  };
  const ex = expandCode(g, resolver);
  assert.deepEqual(ex.errors, {});
  assert.deepEqual(ex.terminals, { c: ["c/sum"] });
  assert.deepEqual(ex.graph.nodes["c/sum"]!.inputs.a, { wire: { node: "c/a", port: "out" } });
  assert.ok(isCodeDerived(ex.graph.nodes["c/a"]));
  assert.equal(evaluateGraph(ex.graph, mathRegistry(), undefined).outputs.host!.out, 3, "a host wire to a declared node resolves");

  const saved = collapseCode(ex.graph, ex.graph);
  assert.deepEqual(Object.keys(saved.graph.nodes).sort(), ["c", "host"]);
  assert.deepEqual(saved.refused, []);

  // Layout is not a change; a changed input is.
  const moved = { ...ex.graph, nodes: { ...ex.graph.nodes, "c/a": { ...ex.graph.nodes["c/a"]!, meta: { ...ex.graph.nodes["c/a"]!.meta, x: 40 } } } };
  assert.deepEqual(collapseCode(moved, ex.graph).refused, []);
  const edited = { ...ex.graph, nodes: { ...ex.graph.nodes, "c/a": { ...ex.graph.nodes["c/a"]!, inputs: { value: 7 } } } };
  const refused = collapseCode(edited, ex.graph).refused;
  assert.deepEqual(refused, [{ node: "c/a", code: "c", source: "double.ts" }]);
  assert.match(codeEditMessage(refused), /declared by double\.ts/);
});

test("a graph editor sees each code node as one block; its edits merge back over the declared nodes", async () => {
  const { run, runs } = fakeFiles({ "double.ts": (i) => doubleGraph(Number(i.x)) });
  const g: OpGraph = { id: "g", nodes: { c: makeCodeNode("c", "double.ts", { x: 2 }), k: n("k", "num", { value: 1 }) } };
  const ex = await expandGraphWithCode(g, run);
  assert.deepEqual(runs, ['double.ts {"x":2}']);
  assert.deepEqual(Object.keys(ex.graph.nodes).sort(), ["c", "c/a", "c/sum", "k"]);
  assert.ok(hasCodeNodes(g));

  const view = codeBlockView(ex.graph);
  assert.deepEqual(Object.keys(view.nodes).sort(), ["c", "k"], "one opaque block");
  const moved = mergeCodeBlockView(ex.graph, { ...view, nodes: { ...view.nodes, k: n("k", "num", { value: 5 }) } });
  assert.deepEqual(Object.keys(moved.nodes).sort(), ["c", "c/a", "c/sum", "k"]);
  assert.equal(moved.nodes.k!.inputs.value, 5);
  const { c: _c, ...rest } = view.nodes;
  assert.deepEqual(Object.keys(mergeCodeBlockView(ex.graph, { ...view, nodes: rest }).nodes), ["k"], "deleting the block deletes what it declared");
});

test("expansion asks for runs it does not have and refuses wired inputs", () => {
  const g: OpGraph = {
    id: "g",
    nodes: {
      k: n("k", "num", { value: 1 }),
      c: makeCodeNode("c", "double.ts", { x: 2 }),
      w: makeCodeNode("w", "double.ts", { x: wire("k", "out") }),
    },
  };
  const ex = expandCode(g, createCodeResolver());
  assert.deepEqual(ex.requests, [{ node: "c", source: "double.ts", inputs: { x: 2 } }]);
  assert.match(ex.errors.w!, /inputs x are wired/);
});

test("a file's own code nodes resolve against its folder, relative to the opened document", () => {
  assert.equal(resolveCodePath("blinker.tsx", "led.ts"), "led.ts");
  assert.equal(resolveCodePath("parts/wheel.ts", "tire.ts"), "parts/tire.ts");
  assert.equal(resolveCodePath("parts/wheel.ts", "../hub.ts"), "hub.ts");
  assert.equal(resolveCodePath("../shared/a.ts", "../b.ts"), "../b.ts");
  assert.throws(() => resolveCodePath("a.ts", "/x.ts"), /relative to the document/);
});

test("a file's declared parameters are its block's ports: typed by their defaults, in the file's order, never `source`", () => {
  const ports = codeParamPorts({
    width: { default: 40, unit: "mm", min: 20, max: 80, label: "Width" },
    lid: { default: true },
    name: { default: "Box" },
    holes: { default: [1, 2] },
    source: { default: "x.ts" },
  });
  assert.deepEqual(ports.map((p) => [p.id, p.type, p.default]), [
    ["width", "number", 40],
    ["lid", "boolean", true],
    ["name", "string", "Box"],
    ["holes", "any", [1, 2]],
  ]);
  assert.deepEqual(ports[0], { id: "width", type: "number", default: 40, label: "Width", unit: "mm", min: 20, max: 80 });
  assert.deepEqual(codeParamPorts(undefined), []);
  // The resolver remembers what a file declared on its last run, whatever inputs it ran with.
  const resolver = createCodeResolver();
  assert.equal(resolver.paramsOf?.("box.ts"), undefined);
  resolver.set("box.ts", { width: 50 }, { hash: "h", graph: { id: "g", nodes: {} }, params: { width: { default: 40 } } });
  assert.deepEqual(resolver.paramsOf?.("box.ts"), { width: { default: 40 } });
});

test("a parameter its file stopped declaring is not an input: its left-over value is not passed, and leaves the node on its next edit", () => {
  const node = makeCodeNode("c", "double.ts", { x: 2, width: 300 });
  assert.deepEqual(
    pruneCodeInputs(node, ["width"]),
    { ...node, inputs: { source: "double.ts", x: 2 } },
    "the file stopped declaring `width`, so the value it kept on the node is removed",
  );
  assert.equal(pruneCodeInputs(node, ["gauge"]), node, "an input the file never called a parameter is kept");
  assert.equal(pruneCodeInputs(node, undefined), node, "before anything is known, nothing is dropped");

  // The resolver tells a dropped PARAMETER apart from an input the file never declared as one.
  const resolver = createCodeResolver();
  resolver.set("double.ts", { x: 2 }, { hash: "h1", graph: doubleGraph(2), params: { x: { default: 1 }, width: { default: 40 } } });
  assert.deepEqual(resolver.droppedParamsOf?.("double.ts"), []);
  resolver.set("double.ts", { x: 2 }, { hash: "h2", graph: doubleGraph(2), params: { x: { default: 1 } } });
  assert.deepEqual(resolver.droppedParamsOf?.("double.ts"), ["width"], "the file no longer declares `width`");

  // Evaluation asks for the run a fresh node would ask for: the stale value is not part of the key, and the
  // entry already keyed without it is used.
  const g: OpGraph = { id: "g", nodes: { c: node }, outputs: ["c"] };
  const res = evaluateGraph(g, mathRegistry(), undefined, { code: resolver });
  assert.deepEqual(res.errors, {}, "the run keyed without `width` is found");
  assert.equal(res.outputs.c!.out, 4);
  assert.deepEqual(res.codeRequests, []);
  assert.deepEqual(expandCode(g, resolver).requests, [], "expansion asks for the same pruned inputs");
});
