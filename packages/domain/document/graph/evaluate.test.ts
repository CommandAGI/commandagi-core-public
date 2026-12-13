// EVALUATE — the op-graph rebuild every editor depends on. These tests pin the load-bearing invariants:
// correct topological order, cycles REPORTED (never a hang / stack overflow), each node in a diamond DAG
// evaluated exactly once, CONTENT-ADDRESSED memoization (the cascade stops where the DATA stops changing,
// and identical work in a different graph under different node ids hits the same entry), and a throwing
// node not crashing the whole evaluation.
//
// Run:  cd packages/domain/document && node --import tsx --test graph/evaluate.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluateGraph, type EvalCache } from "./evaluate.js";
import { createOpRegistry, type OpRegistry } from "./registry.js";
import { literals, wire, type GraphNode, type OpGraph } from "./types.js";
import { orderedValues } from "./variadic.js";

// A domain ctx that counts how many times each node's `evaluate` actually runs — the instrument that
// PROVES memoization skips unchanged nodes.
interface Ctx {
  counts: Map<string, number>;
}

function bump(ctx: Ctx, id: string): void {
  ctx.counts.set(id, (ctx.counts.get(id) ?? 0) + 1);
}

function testRegistry(): OpRegistry<Ctx> {
  const reg = createOpRegistry<Ctx>();
  // A source: no inputs, emits params.value.
  reg.register({
    type: "const",
    inputs: [],
    outputs: [{ id: "out", name: "out", type: "number" }],
    evaluate(node, _in, ctx) {
      bump(ctx, node.id);
      return { out: _in.value as number };
    },
  });
  // identity: passes its single input through.
  reg.register({
    type: "identity",
    inputs: [{ id: "in", name: "in", type: "number" }],
    outputs: [{ id: "out", name: "out", type: "number" }],
    evaluate(node, resolved, ctx) {
      bump(ctx, node.id);
      return { out: resolved.in };
    },
  });
  // add: sums two inputs (+ an optional bias param).
  reg.register({
    type: "add",
    inputs: [
      { id: "a", name: "a", type: "number" },
      { id: "b", name: "b", type: "number" },
    ],
    outputs: [{ id: "out", name: "out", type: "number" }],
    evaluate(node, resolved, ctx) {
      bump(ctx, node.id);
      const bias = (resolved.bias as number) ?? 0;
      return { out: (resolved.a as number) + (resolved.b as number) + bias };
    },
  });
  // sum: channels — sums the upstream outputs on its `xs` channels.
  reg.register({
    type: "sum",
    inputs: [],
    variadic: [{ id: "xs", name: "x", type: "number" }],
    outputs: [{ id: "out", name: "out", type: "number" }],
    evaluate(node, resolved, ctx) {
      bump(ctx, node.id);
      const xs = orderedValues(node, "xs", resolved) as number[];
      return { out: xs.reduce((a, b) => a + (b ?? 0), 0) };
    },
  });
  // boom: always throws.
  reg.register({
    type: "boom",
    inputs: [],
    outputs: [{ id: "out", name: "out", type: "number" }],
    evaluate(node, _in, ctx) {
      bump(ctx, node.id);
      throw new Error("kaboom");
    },
  });
  return reg;
}

type B = { node: string; port: string };
/** A node from its literal settings and its wires (a list of wires becomes channels `<port>.1…`). */
function node(
  id: string,
  type: string,
  literals: Record<string, unknown> = {},
  wires: Record<string, B | B[]> = {},
): GraphNode {
  const inputs: GraphNode["inputs"] = { ...literals };
  for (const [port, w] of Object.entries(wires)) {
    if (Array.isArray(w)) w.forEach((b, i) => (inputs[`${port}.${i + 1}`] = wire(b.node, b.port)));
    else inputs[port] = wire(w.node, w.port);
  }
  return { id, type, inputs };
}

test("topological order: upstream before downstream", () => {
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 1 }),
      b: node("b", "identity", {}, { in: { node: "a", port: "out" } }),
      c: node("c", "identity", {}, { in: { node: "b", port: "out" } }),
    },
  };
  const { order, outputs, errors } = evaluateGraph(graph, testRegistry(), { counts: new Map() });
  assert.deepEqual(errors, {});
  assert.ok(order.indexOf("a") < order.indexOf("b"), "a before b");
  assert.ok(order.indexOf("b") < order.indexOf("c"), "b before c");
  assert.equal(outputs.c!.out, 1);
});

test("cycle is REPORTED (never hangs / stack-overflows)", () => {
  // a → b → a. Both must be flagged "cycle"; evaluation returns promptly.
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "identity", {}, { in: { node: "b", port: "out" } }),
      b: node("b", "identity", {}, { in: { node: "a", port: "out" } }),
    },
  };
  const { errors, order } = evaluateGraph(graph, testRegistry(), { counts: new Map() });
  assert.equal(errors.a, "cycle");
  assert.equal(errors.b, "cycle");
  assert.deepEqual(order, [], "no node is orderable in a pure cycle");
});

test("a longer cycle downstream of a valid head is still reported, head still evaluates", () => {
  // src → x → y → x (x,y cyclic). src evaluates; x,y are cycles.
  const graph: OpGraph = {
    id: "g",
    nodes: {
      src: node("src", "const", { value: 5 }),
      x: node("x", "add", {}, { a: { node: "src", port: "out" }, b: { node: "y", port: "out" } }),
      y: node("y", "identity", {}, { in: { node: "x", port: "out" } }),
    },
  };
  const { errors, outputs, order } = evaluateGraph(graph, testRegistry(), { counts: new Map() });
  assert.equal(order.includes("src"), true);
  assert.equal(outputs.src!.out, 5);
  assert.equal(errors.x, "cycle");
  assert.equal(errors.y, "cycle");
});

test("diamond DAG evaluates each node EXACTLY once", () => {
  //   a → b ─┐
  //   a → c ─┴→ d (add)
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 10 }),
      b: node("b", "identity", {}, { in: { node: "a", port: "out" } }),
      c: node("c", "identity", {}, { in: { node: "a", port: "out" } }),
      d: node("d", "add", {}, { a: { node: "b", port: "out" }, b: { node: "c", port: "out" } }),
    },
  };
  const ctx: Ctx = { counts: new Map() };
  const { outputs } = evaluateGraph(graph, testRegistry(), ctx);
  assert.equal(outputs.d!.out, 20);
  assert.equal(ctx.counts.get("a"), 1, "shared upstream `a` evaluated once, not once per path");
  assert.equal(ctx.counts.get("b"), 1);
  assert.equal(ctx.counts.get("c"), 1);
  assert.equal(ctx.counts.get("d"), 1);
});

test("memo: dirtying a node whose OUTPUT is unchanged does NOT cascade (content addressing)", () => {
  // This test previously asserted the opposite, and the opposite was the defect. `c` is an `identity`
  // node: changing its params changes what it is COMPUTED FROM but not what it PRODUCES. Under the old
  // address-chained memo, `d` keyed on `c`'s STRUCTURAL hash, so it recomputed for an input that had
  // not moved — and every node below `d` with it. Keying on the CONTENT of `c`'s outputs stops the
  // cascade exactly where the data stops changing.
  const reg = testRegistry();
  const cache: EvalCache = new Map();
  const ctx: Ctx = { counts: new Map() };
  const base: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 10 }),
      // `tag` is inert to `identity` but makes b and c DISTINCT computations, so they do not collapse
      // into one cache entry (see the dedup test below) and the cascade is what is under test here.
      b: node("b", "identity", { tag: "b" }, { in: { node: "a", port: "out" } }),
      c: node("c", "identity", { tag: "c" }, { in: { node: "a", port: "out" } }),
      d: node("d", "add", {}, { a: { node: "b", port: "out" }, b: { node: "c", port: "out" } }),
    },
  };
  evaluateGraph(base, reg, ctx, { cache });
  assert.equal(ctx.counts.get("d"), 1);

  const dirtied: OpGraph = {
    ...base,
    nodes: { ...base.nodes, c: { ...base.nodes.c!, inputs: { ...base.nodes.c!.inputs, tag: "c", tweak: 1 } } },
  };
  const { outputs } = evaluateGraph(dirtied, reg, ctx, { cache });

  assert.equal(ctx.counts.get("a"), 1, "root `a` unchanged → memo HIT");
  assert.equal(ctx.counts.get("b"), 1, "sibling `b` unchanged → memo HIT");
  assert.equal(ctx.counts.get("c"), 2, "`c`'s own params changed → `c` itself recomputes");
  assert.equal(
    ctx.counts.get("d"),
    1,
    "`c` produced the SAME output, so `d` keys identically and is NOT re-run",
  );
  assert.equal(outputs.d!.out, 20);
});

test("two IDENTICAL nodes in the SAME graph collapse to one evaluation", () => {
  // Discovered by an earlier version of the test above, which made its two branches identical and was
  // surprised when only one ran. Under id-keying they were two entries doing the same work; under
  // content addressing they are one. Worth pinning: it is the intra-graph face of cross-graph sharing.
  const reg = testRegistry();
  const ctx: Ctx = { counts: new Map() };
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 10 }),
      b: node("b", "identity", {}, { in: { node: "a", port: "out" } }),
      c: node("c", "identity", {}, { in: { node: "a", port: "out" } }),
      d: node("d", "add", {}, { a: { node: "b", port: "out" }, b: { node: "c", port: "out" } }),
    },
  };
  const res = evaluateGraph(graph, reg, ctx, { cache: new Map() });
  const ran = (ctx.counts.get("b") ?? 0) + (ctx.counts.get("c") ?? 0);
  assert.equal(ran, 1, "b and c are the same computation — it runs once");
  assert.equal(res.outputs.b!.out, 10, "both still report the right value");
  assert.equal(res.outputs.c!.out, 10);
  assert.equal(res.contentHashes.b, res.contentHashes.c);
  assert.equal(res.outputs.d!.out, 20, "and the consumer of both is unaffected");
});

test("memo: a dirtied node whose output DOES change still recomputes its descendants", () => {
  // The necessary counterpart to the test above — the cascade must still happen when the data really
  // moves, or "no cascade" would just be a broken cache.
  const reg = testRegistry();
  const cache: EvalCache = new Map();
  const ctx: Ctx = { counts: new Map() };
  const base: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 10 }),
      b: node("b", "identity", {}, { in: { node: "a", port: "out" } }),
      d: node("d", "add", {}, { a: { node: "b", port: "out" }, b: { node: "b", port: "out" } }),
    },
  };
  evaluateGraph(base, reg, ctx, { cache });
  const changed: OpGraph = {
    ...base,
    nodes: { ...base.nodes, a: { ...base.nodes.a!, inputs: { value: 11 } } },
  };
  const { outputs } = evaluateGraph(changed, reg, ctx, { cache });
  assert.equal(ctx.counts.get("a"), 2, "`a`'s value changed → recomputed");
  assert.equal(ctx.counts.get("b"), 2, "`b`'s input content changed → recomputed");
  assert.equal(ctx.counts.get("d"), 2, "`d`'s input content changed → recomputed");
  assert.equal(outputs.d!.out, 22);
});

test("memo is CONTENT-addressed: identical work in a DIFFERENT graph, under different node ids, HITS", () => {
  // The other half of dropping id-keying. Two graphs that share no node id at all, doing byte-identical
  // work, must share cache entries — this is what makes bulk in-memory document generation affordable.
  const reg = testRegistry();
  const cache: EvalCache = new Map();
  const ctx: Ctx = { counts: new Map() };
  const g1: OpGraph = {
    id: "one",
    nodes: {
      src1: node("src1", "const", { value: 7 }),
      mid1: node("mid1", "identity", {}, { in: { node: "src1", port: "out" } }),
    },
  };
  const g2: OpGraph = {
    id: "two",
    nodes: {
      alpha: node("alpha", "const", { value: 7 }),
      beta: node("beta", "identity", {}, { in: { node: "alpha", port: "out" } }),
    },
  };
  const r1 = evaluateGraph(g1, reg, ctx, { cache });
  const r2 = evaluateGraph(g2, reg, ctx, { cache });

  assert.equal(ctx.counts.get("src1"), 1);
  assert.equal(ctx.counts.get("mid1"), 1);
  assert.equal(
    ctx.counts.get("alpha"),
    undefined,
    "the second graph's source never ran — it hit the first graph's entry",
  );
  assert.equal(ctx.counts.get("beta"), undefined, "and neither did its downstream");
  assert.equal(r2.outputs.beta!.out, 7, "the hit still produces the right value");
  assert.equal(
    r1.contentHashes.mid1,
    r2.contentHashes.beta,
    "identical values have identical content identity regardless of node id",
  );
});

test("an UNHASHABLE output degrades that node to structural identity and never serves a false hit", () => {
  // A node emitting a live handle (a function here) cannot be content-identified. It must still
  // evaluate correctly, must publish no contentHash, and must not let a downstream node believe its
  // input is unchanged when the opaque value could have mutated in place.
  const reg = testRegistry();
  reg.register({
    type: "opaque",
    inputs: [{ id: "in", name: "in", type: "number" }],
    outputs: [{ id: "out", name: "out", type: "any" }],
    evaluate(node, resolved, ctx) {
      bump(ctx, node.id);
      return { out: () => resolved.in };
    },
  });
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 1 }),
      h: node("h", "opaque", {}, { in: { node: "a", port: "out" } }),
    },
  };
  const ctx: Ctx = { counts: new Map() };
  const res = evaluateGraph(graph, reg, ctx, { cache: new Map() });
  assert.equal(typeof res.outputs.h!.out, "function", "the opaque value still flows through");
  assert.equal(res.contentHashes.h, undefined, "no content identity is claimed for it");
  assert.equal(res.contentHashes.a !== undefined, true, "its hashable neighbour still gets one");
});

test("OpDef.hashOutputs lets a domain supply identity for a value the generic hasher refuses", () => {
  // The escape hatch: a big/opaque value the domain already identifies. Two nodes producing distinct
  // opaque values with the SAME declared digest must be treated as the same value.
  const reg = testRegistry();
  reg.register({
    type: "mesh",
    inputs: [],
    outputs: [{ id: "out", name: "out", type: "any" }],
    hashOutputs: (_out, node) => String(node.inputs.digest),
    evaluate(node, inputs, ctx) {
      bump(ctx, node.id);
      return { out: { handle: () => inputs.digest } };
    },
  });
  const cache: EvalCache = new Map();
  const ctx: Ctx = { counts: new Map() };
  const g: OpGraph = { id: "g", nodes: { m: node("m", "mesh", { digest: "sha-1" }) } };
  const r1 = evaluateGraph(g, reg, ctx, { cache });
  assert.equal(r1.contentHashes.m !== undefined, true, "the declared digest gives it identity");

  const g2: OpGraph = { id: "g2", nodes: { other: node("other", "mesh", { digest: "sha-1" }) } };
  const r2 = evaluateGraph(g2, reg, ctx, { cache });
  assert.equal(ctx.counts.get("other"), undefined, "same declared digest + params → memo HIT");
  assert.equal(r1.contentHashes.m, r2.contentHashes.other);
});

test("hashOutputs returning null states POSITIVELY that there is no content identity", () => {
  const reg = testRegistry();
  reg.register({
    type: "unidentified",
    inputs: [],
    outputs: [{ id: "out", name: "out", type: "number" }],
    hashOutputs: () => null,
    evaluate(node, _in, ctx) {
      bump(ctx, node.id);
      return { out: 1 };
    },
  });
  const g: OpGraph = { id: "g", nodes: { u: node("u", "unidentified") } };
  const res = evaluateGraph(g, reg, { counts: new Map() });
  assert.equal(
    res.contentHashes.u,
    undefined,
    "null suppresses the generic attempt even though `{out:1}` is trivially hashable",
  );
});

test("a re-run with NO changes is a total memo hit (nothing recomputes)", () => {
  const reg = testRegistry();
  const cache: EvalCache = new Map();
  const ctx: Ctx = { counts: new Map() };
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 1 }),
      b: node("b", "identity", {}, { in: { node: "a", port: "out" } }),
    },
  };
  evaluateGraph(graph, reg, ctx, { cache });
  evaluateGraph(graph, reg, ctx, { cache });
  assert.equal(ctx.counts.get("a"), 1);
  assert.equal(ctx.counts.get("b"), 1);
});

test("an error in one node does NOT crash the whole eval; other nodes still produce outputs", () => {
  const graph: OpGraph = {
    id: "g",
    nodes: {
      ok: node("ok", "const", { value: 7 }),
      bad: node("bad", "boom"),
      down: node("down", "identity", {}, { in: { node: "bad", port: "out" } }),
    },
  };
  const ctx: Ctx = { counts: new Map() };
  let result!: ReturnType<typeof evaluateGraph>;
  assert.doesNotThrow(() => {
    result = evaluateGraph(graph, testRegistry(), ctx);
  });
  assert.equal(result.outputs.ok!.out, 7, "healthy node still evaluated");
  assert.equal(result.errors.bad!, "kaboom", "throwing node's message is captured, not propagated");
  // Downstream of the failed node resolves its input to undefined but still runs (no crash).
  assert.equal(result.outputs.down!.out, undefined);
});

test("unknown op type is reported, not thrown", () => {
  const graph: OpGraph = { id: "g", nodes: { x: node("x", "does-not-exist") } };
  const { errors } = evaluateGraph(graph, testRegistry(), { counts: new Map() });
  assert.match(errors.x!, /unknown op type/);
});

test("disabled node is excluded from order and outputs; downstream sees undefined", () => {
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: { ...node("a", "const", { value: 3 }), disabled: true },
      b: node("b", "identity", {}, { in: { node: "a", port: "out" } }),
    },
  };
  const { order, outputs } = evaluateGraph(graph, testRegistry(), { counts: new Map() });
  assert.equal(order.includes("a"), false, "disabled node not in order");
  assert.equal(outputs.a, undefined, "disabled node produces no outputs");
  assert.equal(outputs.b!.out, undefined, "downstream input resolves to undefined");
});

test("channels resolve to their upstream outputs, in order", () => {
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 2 }),
      b: node("b", "const", { value: 40 }),
      s: node(
        "s",
        "sum",
        {},
        {
          xs: [
            { node: "a", port: "out" },
            { node: "b", port: "out" },
          ],
        },
      ),
    },
  };
  const { outputs } = evaluateGraph(graph, testRegistry(), { counts: new Map() });
  assert.equal(outputs.s!.out, 42);
});

test("cache is bounded by cacheLimit with LRU eviction (not by the current graph's node set)", () => {
  // The old cache was keyed by node id and evicted anything absent from the graph just evaluated, so
  // its bound was "this graph". Content addressing REMOVES that bound deliberately — an entry from
  // another graph is exactly the entry we want to reuse — so the bound becomes a stated policy and the
  // eviction is LRU over the whole keyspace.
  const reg = testRegistry();
  const cache: EvalCache = new Map();
  const g1: OpGraph = {
    id: "g",
    nodes: { a: node("a", "const", { value: 1 }), b: node("b", "const", { value: 2 }) },
  };
  evaluateGraph(g1, reg, { counts: new Map() }, { cache });
  assert.equal(cache.size, 2);

  // `b` vanishes from the graph — and its entry SURVIVES, because another graph may still want it.
  const g2: OpGraph = { id: "g", nodes: { a: node("a", "const", { value: 1 }) } };
  evaluateGraph(g2, reg, { counts: new Map() }, { cache });
  assert.equal(cache.size, 2, "a vanished node's work is retained for reuse, not evicted");

  // Under a limit, the least-recently-used entry goes and the live one stays.
  evaluateGraph(g2, reg, { counts: new Map() }, { cache, cacheLimit: 1 });
  assert.equal(cache.size, 1, "trimmed to the limit");
  const ctx: Ctx = { counts: new Map() };
  evaluateGraph(g2, reg, ctx, { cache, cacheLimit: 1 });
  assert.equal(ctx.counts.get("a"), undefined, "the entry that survived is the one still in use");
});

test("a node touched this pass is never evicted, even below the limit", () => {
  const reg = testRegistry();
  const cache: EvalCache = new Map();
  const graph: OpGraph = {
    id: "g",
    nodes: {
      a: node("a", "const", { value: 1 }),
      b: node("b", "const", { value: 2 }),
      c: node("c", "const", { value: 3 }),
    },
  };
  const ctx: Ctx = { counts: new Map() };
  evaluateGraph(graph, reg, ctx, { cache, cacheLimit: 1 });
  assert.equal(cache.size, 3, "the live set cannot be evicted below itself");
  evaluateGraph(graph, reg, ctx, { cache, cacheLimit: 1 });
  assert.equal(ctx.counts.get("a"), 1, "so the next pass is still a total memo hit");
  assert.equal(ctx.counts.get("b"), 1);
  assert.equal(ctx.counts.get("c"), 1);
});

test("demanded targets evaluate only their dependency closure, preserve memoization and leave the graph intact", () => {
  const graph: OpGraph = {
    id: "demand",
    nodes: {
      source: node("source", "const", { value: 5 }),
      wanted: node("wanted", "identity", {}, { in: { node: "source", port: "out" } }),
      unused: node("unused", "boom"),
      downstream: node("downstream", "identity", {}, { in: { node: "wanted", port: "out" } }),
    },
    outputs: ["downstream"],
  };
  const before = structuredClone(graph);
  const ctx = { counts: new Map<string, number>() },
    cache: EvalCache = new Map();
  const first = evaluateGraph(graph, testRegistry(), ctx, { targetNodeIds: ["wanted"], cache });
  assert.equal(first.outputs.wanted!.out, 5);
  assert.deepEqual(first.errors, {});
  assert.deepEqual([...ctx.counts.keys()], ["source", "wanted"]);
  assert.deepEqual(graph, before);
  const second = evaluateGraph(graph, testRegistry(), ctx, { targetNodeIds: ["wanted"], cache });
  assert.equal(second.outputs.wanted!.out, 5);
  assert.equal(ctx.counts.get("source"), 1);
  const all = evaluateGraph(graph, testRegistry(), ctx);
  assert.equal(all.errors.unused, "kaboom", "default evaluation still includes all authored nodes");
  assert.equal(all.outputs.downstream!.out, 5);
});

test("demand distinguishes no targets from missing targets and retains reachable cycle refusal", () => {
  const graph: OpGraph = {
    id: "cycles",
    nodes: {
      a: node("a", "identity", {}, { in: { node: "b", port: "out" } }),
      b: node("b", "identity", {}, { in: { node: "a", port: "out" } }),
      other: node("other", "boom"),
    },
    outputs: ["a"],
  };
  const ctx = { counts: new Map<string, number>() };
  const empty = evaluateGraph(graph, testRegistry(), ctx, { targetNodeIds: [] });
  assert.deepEqual(empty.errors, {});
  assert.deepEqual(empty.outputs, {});
  const missing = evaluateGraph(graph, testRegistry(), ctx, { targetNodeIds: ["absent"] });
  assert.match(missing.errors.absent!, /target.*missing|missing.*target/i);
  const cycle = evaluateGraph(graph, testRegistry(), ctx, { targetNodeIds: ["a"] });
  assert.deepEqual(cycle.errors, { a: "cycle", b: "cycle" });
  assert.equal(ctx.counts.size, 0);
});

test("a nested port (`spec.transpose`) drives one field of an object-valued port with a literal or a wire", () => {
  const reg = testRegistry();
  reg.register({
    type: "echo",
    inputs: [],
    outputs: [{ id: "out", name: "out", type: "any" }],
    evaluate: (_n, resolved) => ({ out: resolved.spec }),
  });
  const graph: OpGraph = {
    id: "nested",
    nodes: {
      t: node("t", "const", { value: 12 }),
      // The base object is a literal; a nested literal and a nested wire each change one field.
      echo: {
        id: "echo",
        type: "echo",
        inputs: {
          spec: { kind: "synth", transpose: 0, env: { attack: 0.01, release: 0.2 } },
          "spec.transpose": { wire: { node: "t", port: "out" }, value: 0 },
          "spec.env.release": 0.5,
        },
      },
    },
    outputs: ["echo"],
  };
  const ctx = { counts: new Map<string, number>() };
  const result = evaluateGraph(graph, reg, ctx);
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.outputs.echo!.out, {
    kind: "synth",
    transpose: 12,
    env: { attack: 0.01, release: 0.5 },
  });
  assert.deepEqual(graph.nodes.echo!.inputs.spec, {
    kind: "synth",
    transpose: 0,
    env: { attack: 0.01, release: 0.2 },
  }, "the authored object is not mutated by evaluating it");

  // The reader's view (`literals`) sees a nested literal as the field it names.
  const view = literals(graph.nodes.echo);
  assert.deepEqual(view.spec, { kind: "synth", transpose: 0, env: { attack: 0.01, release: 0.5 } },
    "a nested literal applies into its base object");
  assert.equal("spec.transpose" in view, false, "a nested port is not a key of its own in the reader's view");

  // The wire is an ordinary edge: the input's value flows through, and a changed input re-evaluates.
  const changed = evaluateGraph(
    { ...graph, nodes: { ...graph.nodes, t: { ...graph.nodes.t!, inputs: { value: -12 } } } },
    reg,
    { counts: new Map() },
  );
  assert.equal((changed.outputs.echo!.out as { transpose: number }).transpose, -12);
});

test("a nested port whose base holds no object creates it, and a forbidden path segment is refused", () => {
  const reg = testRegistry();
  reg.register({
    type: "echo",
    inputs: [],
    outputs: [{ id: "out", name: "out", type: "any" }],
    evaluate: (_n, resolved) => ({ out: resolved.spec }),
  });
  const graph = (port: string): OpGraph => ({
    id: "nested",
    nodes: { echo: { id: "echo", type: "echo", inputs: { [port]: 3 } } },
    outputs: ["echo"],
  });
  assert.deepEqual(evaluateGraph(graph("spec.transpose"), reg, { counts: new Map() }).outputs.echo!.out, {
    transpose: 3,
  });
  const refused = evaluateGraph(graph("spec.__proto__.x"), reg, { counts: new Map() });
  assert.match(refused.errors.echo!, /cannot be a field/);
});

test("self-dependencies are cycles in both demanded and default evaluation", () => {
  const graph: OpGraph = {
    id: "self",
    nodes: {
      self: node("self", "identity", {}, { in: { node: "self", port: "out" } }),
    },
    outputs: ["self"],
  };
  for (const opts of [undefined, { targetNodeIds: ["self"] }]) {
    const ctx = { counts: new Map<string, number>() };
    const result = evaluateGraph(graph, testRegistry(), ctx, opts);
    assert.deepEqual(result.errors, { self: "cycle" });
    assert.deepEqual(result.outputs, {});
    assert.equal(ctx.counts.size, 0);
  }
});
