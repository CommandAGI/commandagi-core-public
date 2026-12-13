// GRAPH INPUTS + INSTANCE — a parametric asset is a graph with inputs, and using it in another graph is
// a node whose ports are those inputs. Invariants pinned here: an input node's value flows over ordinary
// wires; evaluating "with inputs" reshapes the result and invalidates only what it should; the built-in
// `input` op is in every registry; a wired setting takes effect; mergeSubGraph keeps the sub's inputs as
// host inputs with the chosen values; evaluateInstance drives the sub's inputs from the node's ports —
// literals and wires alike.
//
// Run:  cd packages/domain/document && node --import tsx --test graph/inputs.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  GRAPH_INPUT_OP,
  graphInputs,
  makeGraphInput,
  setGraphInputValue,
  upsertGraphInput,
  withInputValues,
} from "./inputs.js";
import {
  collectInstanceRefs,
  evaluateInstance,
  instanceRef,
  makeInstanceNode,
  mergeSubGraph,
  packageRefKey,
  prepareInstances,
  type InstanceResolver,
  type ResolvedInstance,
} from "./instance.js";
import { evaluateGraph } from "./evaluate.js";
import { createOpRegistry, type OpRegistry } from "./registry.js";
import { literalOf, wire, wireOf, type GraphNode, type OpGraph } from "./types.js";

function n(id: string, type: string, inputs: GraphNode["inputs"] = {}): GraphNode {
  return { id, type, inputs };
}

function rectRegistry<T = unknown>(onEval?: () => void): OpRegistry<T> {
  const reg = createOpRegistry<T>();
  reg.register({
    type: "rect",
    inputs: [],
    inputSpec: { w: { type: "number", default: 1 }, h: { type: "number", default: 1 } },
    outputs: [{ id: "out", name: "out", type: "number" }],
    evaluate: (_node, inputs) => {
      onEval?.();
      return { out: (inputs.w as number) * ((inputs.h as number) ?? 1) };
    },
  });
  return reg;
}

/** A parametric asset: `width` drives the rect's `w`. */
function asset(): OpGraph {
  return {
    id: "sub",
    nodes: {
      width: makeGraphInput("width", 5, { unit: "mm", min: 0, max: 100 }),
      shape: n("shape", "rect", { w: wire("width", "value", 1), h: 2 }),
    },
    outputs: ["shape"],
  };
}

test("the built-in input op is in every registry, and a graph's inputs are its input nodes", () => {
  const reg = createOpRegistry();
  assert.equal(reg.get(GRAPH_INPUT_OP)?.type, "input");
  assert.deepEqual(graphInputs(asset()), [{ name: "width", value: 5, unit: "mm", min: 0, max: 100 }]);
  assert.deepEqual(graphInputs({ id: "g", nodes: {} }), []);
});

test("an input's value flows over an ordinary wire; a wired setting ignores its literal", () => {
  const r = evaluateGraph(asset(), rectRegistry(), undefined);
  assert.equal(r.outputs.shape!.out, 10, "width 5 × h 2 (the kept literal w=1 is ignored)");
});

test("evaluating WITH inputs reshapes the result and re-runs only the changed node", () => {
  let evals = 0;
  const reg = rectRegistry(() => evals++);
  const cache = new Map();
  assert.equal(evaluateGraph(asset(), reg, undefined, { cache }).outputs.shape!.out, 10);
  evaluateGraph(asset(), reg, undefined, { cache });
  assert.equal(evals, 1, "unchanged → memo hit");
  const r = evaluateGraph(asset(), reg, undefined, { cache, inputs: { width: 7, nope: 1 } });
  assert.equal(r.outputs.shape!.out, 14);
  assert.equal(evals, 2, "one re-evaluate");
  // Changing only the KEPT literal of a wired port changes nothing.
  const g = asset();
  const kept: OpGraph = { ...g, nodes: { ...g.nodes, shape: n("shape", "rect", { w: wire("width", "value", 99), h: 2 }) } };
  evaluateGraph(kept, reg, undefined, { cache });
  assert.equal(evals, 2, "a wired port's literal is not in its hash");
});

test("a field inside an object-valued port is driven by its input node's `drives` (a dot path, no wire)", () => {
  // A synth's `spec.transpose` is inside the `spec` object, so no wire can take it: its input node names it.
  const reg = createOpRegistry<undefined>();
  reg.register({
    type: "synth",
    inputs: [],
    inputSpec: { spec: { type: "json", default: { wave: "sawtooth", transpose: 0 } } },
    outputs: [{ id: "audio", name: "audio", type: "any" }],
    evaluate: (_node, inputs) => ({ audio: inputs.spec }),
  });
  const g: OpGraph = {
    id: "song",
    nodes: {
      shift: { ...makeGraphInput("shift", -12), inputs: { value: -12, drives: [{ target: "synth", field: "spec.transpose" }] } },
      synth: n("synth", "synth", { spec: { wave: "square", transpose: 0 } }),
    },
    outputs: ["synth"],
  };
  assert.deepEqual(evaluateGraph(g, reg, undefined).outputs.synth!.audio, { wave: "square", transpose: -12 }, "the driven field and the rest of the object");
  assert.deepEqual(g.nodes.synth!.inputs.spec, { wave: "square", transpose: 0 }, "the graph is not changed");
  // A changed input re-runs the target, even with the cache; and an array field is driven by its index.
  let evals = 0;
  const counted = createOpRegistry<undefined>();
  counted.register({ ...reg.get("synth")!, evaluate: (_n, inputs) => (evals++, { audio: inputs.spec }) });
  const cache = new Map();
  evaluateGraph(g, counted, undefined, { cache, inputs: { shift: -5 } });
  assert.equal((evaluateGraph(g, counted, undefined, { cache, inputs: { shift: -5 } }).outputs.synth!.audio as { transpose: number }).transpose, -5);
  assert.equal(evals, 1, "an unchanged drive is a memo hit");
  assert.equal((evaluateGraph(g, counted, undefined, { cache, inputs: { shift: 3 } }).outputs.synth!.audio as { transpose: number }).transpose, 3);
  assert.equal(evals, 2, "a changed drive re-runs its target");
  const size: OpGraph = {
    id: "box",
    nodes: {
      depth: { ...makeGraphInput("depth", 6), inputs: { value: 6, drives: [{ target: "box", field: "spec.size.2" }] } },
      box: n("box", "synth", { spec: { size: [80, 60, 0] } }),
    },
    outputs: ["box"],
  };
  assert.deepEqual(evaluateGraph(size, reg, undefined).outputs.box!.audio, { size: [80, 60, 6] });
  // A drive to a field its target has no port for is reported on the target, not guessed.
  const bad: OpGraph = {
    id: "bad",
    nodes: { d: { ...makeGraphInput("d", 1), inputs: { value: 1, drives: [{ target: "synth", field: "spec.nope" }] } }, synth: n("synth", "synth", { spec: { wave: "square" } }) },
    outputs: ["synth"],
  };
  assert.match(evaluateGraph(bad, reg, undefined).errors.synth ?? "", /d drives "spec\.nope", and "spec" has no "nope"/);
});

test("a drive to a missing node is reported on its input; two inputs on one field are refused", () => {
  const reg = createOpRegistry<undefined>();
  reg.register({ type: "synth", inputs: [], inputSpec: { spec: { type: "json", default: {} } }, outputs: [{ id: "audio", name: "audio", type: "any" }], evaluate: (_n, i) => ({ audio: i.spec }) });
  // The node a drive names may be gone (deleted, or a name typed by hand): say so instead of doing nothing.
  const ghost: OpGraph = {
    id: "g",
    nodes: {
      shift: { ...makeGraphInput("shift", 3), inputs: { value: 3, drives: [{ target: "ghost", field: "spec.transpose" }] } },
      synth: n("synth", "synth", { spec: { transpose: 0 } }),
    },
    outputs: ["synth"],
  };
  const g = evaluateGraph(ghost, reg, undefined);
  assert.match(g.errors.shift ?? "", /drives a field of "ghost", and this graph has no node "ghost"/);
  assert.deepEqual(g.outputs.synth!.audio, { transpose: 0 }, "the rest of the graph still evaluates");
  // Two inputs on ONE field are the one-wire rule broken inside an object: the target produces nothing.
  const twice: OpGraph = {
    id: "g",
    nodes: {
      a: { ...makeGraphInput("a", 1), inputs: { value: 1, drives: [{ target: "synth", field: "spec.transpose" }] } },
      b: { ...makeGraphInput("b", 2), inputs: { value: 2, drives: [{ target: "synth", field: "spec.transpose" }] } },
      synth: n("synth", "synth", { spec: { transpose: 0 } }),
    },
    outputs: ["synth"],
  };
  const t = evaluateGraph(twice, reg, undefined);
  assert.match(t.errors.synth ?? "", /inputs "a" and "b" both drive "spec\.transpose"; a field holds one drive/);
  assert.equal(t.outputs.synth, undefined, "the target is not guessed from two drivers");
});

test("a demanded target also evaluates the input that drives it", () => {
  const reg = createOpRegistry<undefined>();
  reg.register({ type: "synth", inputs: [], inputSpec: { spec: { type: "json", default: {} } }, outputs: [{ id: "audio", name: "audio", type: "any" }], evaluate: (_n, i) => ({ audio: i.spec }) });
  const g: OpGraph = {
    id: "g",
    nodes: {
      shift: { ...makeGraphInput("shift", 4), inputs: { value: 4, drives: [{ target: "synth", field: "spec.gain" }] } },
      synth: n("synth", "synth", { spec: { gain: 0.5 } }),
    },
    outputs: ["synth"],
  };
  const r = evaluateGraph(g, reg, undefined, { targetNodeIds: ["synth"] });
  assert.deepEqual(r.outputs.synth!.audio, { gain: 4 });
  assert.deepEqual(r.order.slice(-1), ["synth"], "the target still comes last");
});

test("upsert / set / withInputValues are immutable", () => {
  let g: OpGraph = { id: "g", nodes: {} };
  g = upsertGraphInput(g, "w", 3);
  assert.equal(literalOf(g.nodes.w, "value"), 3);
  const g2 = setGraphInputValue(g, "w", 7);
  assert.equal(literalOf(g2.nodes.w, "value"), 7);
  assert.equal(literalOf(g.nodes.w, "value"), 3, "input untouched");
  assert.equal(setGraphInputValue(g, "nope", 1), g, "absent input → same graph");
  assert.equal(withInputValues(g, undefined), g);
  assert.throws(() => upsertGraphInput({ id: "g", nodes: { x: n("x", "rect") } }, "x", 1), /already a rect node/);
});

test("mergeSubGraph clones nodes under fresh ids, re-points wires, keeps inputs with the chosen values", () => {
  const host: OpGraph = { id: "host", nodes: { hostNode: n("hostNode", "canvas") }, outputs: ["hostNode"] };
  const { graph, rootNodeIds } = mergeSubGraph(host, asset(), { values: { width: 12 }, namespace: "inst1" });
  assert.ok(graph.nodes.hostNode);
  assert.ok(graph.nodes["inst1__shape"]);
  assert.equal(graph.nodes.shape, undefined, "original sub id not leaked");
  assert.deepEqual(wireOf(graph.nodes["inst1__shape"], "w"), { node: "inst1__width", port: "value" });
  assert.equal(literalOf(graph.nodes["inst1__width"], "value"), 12, "value applied to the cloned input");
  assert.deepEqual(rootNodeIds, ["inst1__shape"]);
  assert.equal(host.nodes["inst1__shape"], undefined, "host input not mutated");

  const r = evaluateGraph({ ...graph, outputs: rootNodeIds }, rectRegistry(), undefined);
  assert.equal(r.outputs["inst1__shape"]!.out, 24, "the merged input drives the merged node");
});

test("packageRefKey is stable + discriminates ref kinds", () => {
  assert.equal(packageRefKey({ assetPath: "a/b" }), "asset:a/b");
  assert.equal(packageRefKey({ path: "f1" }), "file:f1");
  assert.notEqual(packageRefKey({ assetPath: "x" }), packageRefKey({ path: "x" }));
});

test("an instance node holds its ref and the sub's inputs as ports", () => {
  const node = makeInstanceNode("draw.instance", { path: "sub1" }, { width: 3 }, { x: 10 });
  assert.equal(instanceRef(node)!.path, "sub1");
  assert.equal(node.inputs.width, 3);
  assert.equal(node.inputs.x, 10);
  const refs = collectInstanceRefs({ id: "g", nodes: { plain: n("plain", "rect"), inst: node } });
  assert.deepEqual(refs.map((r) => r.path), ["sub1"]);
});

test("prepareInstances loads refs (deduped, recursive, cycle-guarded) into a sync resolver", async () => {
  const sub2: OpGraph = { id: "sub2", nodes: { back: makeInstanceNode("i", { path: "sub1" }) } };
  const sub1: OpGraph = { id: "sub1", nodes: { fwd: makeInstanceNode("i", { path: "sub2" }) } };
  const host: OpGraph = {
    id: "host",
    nodes: { a: makeInstanceNode("i", { path: "sub1" }), b: makeInstanceNode("i", { path: "sub1" }) },
  };
  const loads: string[] = [];
  const load = async (ref: { path?: string }): Promise<ResolvedInstance | undefined> => {
    loads.push(ref.path!);
    return { graph: ref.path === "sub1" ? sub1 : sub2 };
  };
  const resolver = await prepareInstances(host, load);
  assert.deepEqual(loads.sort(), ["sub1", "sub2"]);
  assert.equal(resolver.get({ path: "sub1" })!.graph.id, "sub1");
  assert.equal(resolver.get({ path: "missing" }), undefined);
});

test("prepareInstances cache reuses successful loads; failed loads are retried", async () => {
  const sub: OpGraph = { id: "sub", nodes: {} };
  let loads = 0;
  const host: OpGraph = { id: "host", nodes: { i: makeInstanceNode("i", { path: "sub" }) } };
  const cache = new Map();
  const load = async (): Promise<ResolvedInstance | undefined> => (loads++, { graph: sub });
  await prepareInstances(host, load, { cache });
  await prepareInstances(host, load, { cache });
  assert.equal(loads, 1, "cached ref not re-fetched");
  cache.delete(packageRefKey({ path: "sub" }));
  await prepareInstances(host, load, { cache });
  assert.equal(loads, 2);

  let attempt = 0;
  const flaky = async (): Promise<ResolvedInstance | undefined> =>
    ++attempt === 1 ? undefined : { graph: { id: "ok", nodes: {} } };
  const cache2 = new Map();
  assert.equal((await prepareInstances(host, flaky, { cache: cache2 })).get({ path: "sub" }), undefined);
  assert.equal((await prepareInstances(host, flaky, { cache: cache2 })).get({ path: "sub" })!.graph.id, "ok");
});

interface InstCtx {
  resolver: InstanceResolver<InstCtx>;
  registry: OpRegistry<InstCtx>;
}

test("evaluateInstance: the node's ports ARE the sub-graph's inputs — literal or wired", () => {
  const reg = rectRegistry<InstCtx>();
  reg.register({
    type: "instance",
    inputs: [],
    outputs: [{ id: "out", name: "out", type: "number" }],
    evaluate: (node, inputs, ctx) =>
      evaluateInstance(node, inputs, { resolver: ctx.resolver, registry: ctx.registry, ctx, outputPort: "out" }),
  });
  reg.register({
    type: "const",
    inputs: [],
    outputs: [{ id: "out", name: "out", type: "number" }],
    evaluate: (_node, inputs) => ({ out: inputs.v }),
  });
  const resolver: InstanceResolver<InstCtx> = {
    get: (ref) => (ref.path === "sub" ? { graph: asset() } : undefined),
  };
  const ctx: InstCtx = { resolver, registry: reg };
  const host: OpGraph = {
    id: "host",
    nodes: {
      i: makeInstanceNode("instance", { path: "sub" }, { width: 40 }),
      k: n("k", "const", { v: 3 }),
      j: { ...makeInstanceNode("instance", { path: "sub" }), id: "j" },
      none: makeInstanceNode("instance", { path: "nope" }),
    },
    outputs: ["i"],
  };
  host.nodes.j!.inputs.width = wire("k", "out");
  const res = evaluateGraph(host, reg, ctx);
  assert.equal(res.outputs.i!.out, 80, "a literal port drives the sub's input");
  assert.equal(res.outputs.j!.out, 6, "a wired port drives it too");
  assert.equal(res.outputs.none!.out, undefined, "unresolved ref → undefined, no throw");
});
