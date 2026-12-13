import { wireOf } from "@commandagi/document/graph";
import { describe, expect, it } from "vitest";
import {
  createOpRegistry,
  evaluateGraph,
  type OpGraph,
  type OpRegistry,
} from "@commandagi/document/graph";
import {
  graphAtPath,
  inferContainment,
  innerGraphOf,
  mutateAtPath,
  wrapSelection,
} from "./containment";

import { literals } from "@commandagi/document/graph";
// ─────────────────────────────────────────────────────────────────────────────
// WRAPPING IS ONLY WORTH HAVING IF IT IS SEMANTICS-PRESERVING, so that is what is tested — not that
// the resulting graph has the right shape, but that the DOCUMENT STILL EVALUATES TO THE SAME NUMBER.
// A shape assertion would pass for a wrap that merged two upstreams or dropped a crossing; only
// running the thing catches that.
//
// The domain below is synthetic ARITHMETIC, deliberately, and it is the second thing under test. The
// stage domain is where containment landed, but nothing in `containment.ts` is allowed to know that:
// if the transform is really domain-neutral then a registry of adders and scalers that happens to
// honour the same boundary contract must get the same behaviour for free. It does, and this file is
// the evidence — nothing here is called "container", "inlet" or "outlet", and the descriptor is
// DERIVED from port topology rather than declared.
// ─────────────────────────────────────────────────────────────────────────────

interface Ctx {
  /** what a nested graph's entry node republishes — set only by the holder, for its own subgraph. */
  boundary?: { in: unknown; aux: unknown };
}

const NUM = "num";
const TAG = "tag";
const COLOR = "color";
const REPORT = "report";

function emptyInner(): OpGraph {
  return {
    id: "sub",
    nodes: {
      entry_0: { id: "entry_0", type: "entry", inputs: {  }, meta: { x: 0, y: 0 } },
      exit_0: {
        id: "exit_0",
        type: "exit",
        inputs: { in: { wire: { node: "entry_0", port: "out" } } },
        meta: { x: 240, y: 0 },
      },
    },
  };
}

function makeRegistry(): OpRegistry<Ctx> {
  const r = createOpRegistry<Ctx>();

  r.register({
    type: "num",
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: NUM }],
    defaultInputs: () => ({ value: 0 }),
    evaluate: (node, inputs) => ({ out: Number(inputs.value ?? 0) }),
  });
  r.register({
    type: "label",
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: TAG }],
    defaultInputs: () => ({ text: "T" }),
    evaluate: (node, inputs) => ({ out: String(inputs.text ?? "") }),
  });
  r.register({
    type: "hue",
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: COLOR }],
    defaultInputs: () => ({}),
    evaluate: () => ({ out: "#333" }),
  });
  r.register({
    type: "scale",
    category: "op",
    inputs: [{ id: "in", name: "In", type: NUM }],
    outputs: [{ id: "out", name: "Out", type: NUM }],
    defaultInputs: () => ({ k: 1 }),
    evaluate: (node, resolved) => ({ out: Number(resolved.in ?? 0) * Number(resolved.k ?? 1) }),
  });
  r.register({
    type: "add",
    category: "op",
    inputs: [
      { id: "a", name: "A", type: NUM },
      { id: "b", name: "B", type: NUM },
    ],
    outputs: [{ id: "out", name: "Out", type: NUM }],
    defaultInputs: () => ({}),
    evaluate: (_n, resolved) => ({ out: Number(resolved.a ?? 0) + Number(resolved.b ?? 0) }),
  });
  r.register({
    type: "stamp",
    category: "op",
    inputs: [
      { id: "in", name: "In", type: NUM },
      { id: "tag", name: "Tag", type: TAG },
    ],
    outputs: [{ id: "out", name: "Out", type: NUM }],
    defaultInputs: () => ({}),
    evaluate: (_n, resolved) => ({
      out: Number(resolved.in ?? 0) * (resolved.tag === "T" ? 10 : 1),
    }),
  });
  r.register({
    type: "paint",
    category: "op",
    inputs: [
      { id: "in", name: "In", type: NUM },
      { id: "color", name: "Color", type: COLOR },
    ],
    outputs: [{ id: "out", name: "Out", type: NUM }],
    defaultInputs: () => ({}),
    evaluate: (_n, resolved) => ({ out: Number(resolved.in ?? 0) }),
  });
  r.register({
    type: "sink",
    category: "output",
    inputs: [{ id: "in", name: "In", type: NUM }],
    outputs: [{ id: "seen", name: "Seen", type: NUM }],
    defaultInputs: () => ({}),
    evaluate: (_n, resolved) => ({ seen: resolved.in }),
  });

  // ── The three boundary-contract types, in ONE category, exactly as a domain that nests declares them.
  r.register({
    type: "box",
    category: "structure",
    inputs: [
      { id: "in", name: "In", type: NUM },
      { id: "aux", name: "Aux", type: TAG },
    ],
    outputs: [
      { id: "out", name: "Out", type: NUM },
      { id: "plan", name: "Plan", type: REPORT },
    ],
    defaultInputs: () => ({ graph: emptyInner() }),
    evaluate: (node, resolved, ctx) => {
      const sub = resolved.graph as OpGraph;
      const exits = Object.values(sub.nodes).filter((n) => n.type === "exit");
      if (exits.length !== 1)
        throw new Error(`a box needs exactly one exit, found ${exits.length}`);
      const inner = evaluateGraph<Ctx>(sub, r, {
        ...ctx,
        boundary: { in: resolved.in, aux: resolved.aux },
      });
      const failed = Object.entries(inner.errors);
      if (failed.length) throw new Error(failed.map(([id, m]) => `${id}: ${m}`).join("; "));
      return {
        out: inner.outputs[exits[0]!.id]?.out,
        plan: { nodes: Object.keys(sub.nodes).length },
      };
    },
  });
  r.register({
    type: "entry",
    category: "structure",
    inputs: [],
    outputs: [
      { id: "out", name: "Out", type: NUM },
      { id: "aux", name: "Aux", type: TAG },
    ],
    defaultInputs: () => ({}),
    evaluate: (_n, _resolved, ctx) => {
      if (!ctx.boundary) throw new Error("an entry only means something inside a box");
      return { out: ctx.boundary.in, aux: ctx.boundary.aux };
    },
  });
  r.register({
    type: "exit",
    category: "structure",
    inputs: [{ id: "in", name: "In", type: NUM }],
    outputs: [{ id: "out", name: "Out", type: NUM }],
    defaultInputs: () => ({}),
    evaluate: (_n, resolved) => ({ out: resolved.in }),
  });

  return r;
}

const registry = makeRegistry();
const containment = inferContainment(registry)!;

/** ids are handed out deterministically so an assertion can name the node the wrap created. */
function counterIds(): (type: string) => string {
  let n = 0;
  return (type) => `${type}_w${n++}`;
}

/**
 * The chain under test:
 *   c(3) ─┐                                 t("T") ─┐
 *          s1 = ×2 ── st = ×10 ── s2 = ×5 ── sink   │
 *   with `st` reading the tag, so the selection has TWO crossings of two different types.
 * Evaluates to 3·2·10·5 = 300.
 */
function chain(): OpGraph {
  return {
    id: "doc",
    nodes: {
      c: { id: "c", type: "num", inputs: { value: 3,  }, meta: { x: 0, y: 0 } },
      t: { id: "t", type: "label", inputs: { text: "T",  }, meta: { x: 0, y: 120 } },
      s1: {
        id: "s1",
        type: "scale",
        inputs: { k: 2, in: { wire: { node: "c", port: "out" } } },
        meta: { x: 200, y: 0 },
      },
      st: {
        id: "st",
        type: "stamp",
        inputs: { in: { wire: { node: "s1", port: "out" } }, tag: { wire: { node: "t", port: "out" } } },
        meta: { x: 400, y: 0 },
      },
      s2: {
        id: "s2",
        type: "scale",
        inputs: { k: 5, in: { wire: { node: "st", port: "out" } } },
        meta: { x: 600, y: 0 },
      },
      sink: {
        id: "sink",
        type: "sink",
        inputs: { in: { wire: { node: "s2", port: "out" } } },
        meta: { x: 800, y: 0 },
      },
    },
    outputs: ["s2"],
    meta: { domain: "arith" },
  };
}

function evalDoc(graph: OpGraph) {
  return evaluateGraph<Ctx>(graph, registry, {});
}

describe("inferContainment — derived from port topology, never from a type name", () => {
  it("finds the holder by the one thing that is structurally true of it: it starts life holding a graph", () => {
    expect(containment.type).toBe("box");
    expect(containment.graphParam).toBe("graph");
  });

  it("splits the holder's category-mates into a source boundary and a sink boundary", () => {
    expect(containment.entryType).toBe("entry");
    expect(containment.exitType).toBe("exit");
  });

  it("pairs boundary ports by VALUE TYPE, so a boundary can never quietly convert what crosses it", () => {
    expect(containment.entries).toEqual([
      { outerPort: "in", innerPort: "out", type: NUM },
      { outerPort: "aux", innerPort: "aux", type: TAG },
    ]);
    expect(containment.exit).toEqual({ outerPort: "out", innerPort: "in", type: NUM });
  });

  it("says nothing at all about a registry with no nesting, rather than guessing", () => {
    const flat = createOpRegistry<Ctx>();
    flat.register({
      type: "num",
      inputs: [],
      outputs: [{ id: "out", name: "Out", type: NUM }],
      defaultInputs: () => ({ value: 1 }),
      evaluate: () => ({ out: 1 }),
    });
    expect(inferContainment(flat)).toBeNull();
  });
});

describe("wrapSelection — the document must mean the same thing afterwards", () => {
  it("evaluates to exactly what it did before the wrap", () => {
    const before = chain();
    const beforeValue = evalDoc(before).outputs.sink?.seen;
    expect(beforeValue).toBe(300);

    const after = wrapSelection(before, ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });
    const result = evalDoc(after);

    expect(result.errors).toEqual({});
    expect(result.outputs.sink?.seen).toBe(300);
  });

  it("leaves the graph it was given untouched — a refused or accepted wrap is a pure transform", () => {
    const before = chain();
    const snapshot = JSON.stringify(before);
    wrapSelection(before, ["s1", "st", "s2"], { containment, registry, newId: counterIds() });
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("moves the selected nodes INSIDE, keeping their ids and params exactly", () => {
    const after = wrapSelection(chain(), ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });

    expect(Object.keys(after.nodes).sort()).toEqual(["box_w2", "c", "sink", "t"]);
    const inner = innerGraphOf(after.nodes.box_w2)!.graph;
    expect(Object.keys(inner.nodes).sort()).toEqual(["entry_w0", "exit_w1", "s1", "s2", "st"]);
    expect(literals(inner.nodes.s1/*!*/)).toEqual({ k: 2 });
    expect(literals(inner.nodes.s2/*!*/)).toEqual({ k: 5 });
  });

  it("rewires each crossing onto the boundary port of ITS OWN type", () => {
    const after = wrapSelection(chain(), ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });
    const box = after.nodes.box_w2!;
    const inner = innerGraphOf(box)!.graph;

    // Outside: the former upstreams now feed the holder, one per type.
    expect(wireOf(box, "in")).toEqual({ node: "c", port: "out" });
    expect(wireOf(box, "aux")).toEqual({ node: "t", port: "out" });
    // Inside: what used to read them now reads the entry's matching port.
    expect(wireOf(inner.nodes.s1!, "in")).toEqual({ node: "entry_w0", port: "out" });
    expect(wireOf(inner.nodes.st!, "tag")).toEqual({ node: "entry_w0", port: "aux" });
    // Wires that never crossed are untouched.
    expect(wireOf(inner.nodes.st!, "in")).toEqual({ node: "s1", port: "out" });
    expect(wireOf(inner.nodes.s2!, "in")).toEqual({ node: "st", port: "out" });
    // The exit reads the one producer the outside was reading, and the outside now reads the holder.
    expect(wireOf(inner.nodes.exit_w1!, "in")).toEqual({ node: "s2", port: "out" });
    expect(wireOf(after.nodes.sink!, "in")).toEqual({ node: "box_w2", port: "out" });
  });

  it("re-points a document output tap at the holder, because the tap is outside too", () => {
    const after = wrapSelection(chain(), ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });
    expect(after.outputs).toEqual(["box_w2"]);
  });

  it("carries the document's domain tag inside, so a nested graph is the same kind of document", () => {
    const after = wrapSelection(chain(), ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });
    expect(innerGraphOf(after.nodes.box_w2)!.graph.meta?.domain).toBe("arith");
  });

  it("preserves the value even when nothing outside reads the selection at all", () => {
    // `sink` and the output tap both go away: the wrapped tail is then read by no one, and the wrap
    // still has to produce a legal subgraph (something must leave it) without changing anything.
    const base = chain();
    const { sink: _unread, ...nodes } = base.nodes;
    const g: OpGraph = { id: base.id, nodes, meta: base.meta };
    const before = evalDoc(g).outputs.s2?.out;
    expect(before).toBe(300);

    const after = wrapSelection(g, ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });
    const result = evalDoc(after);
    expect(result.errors).toEqual({});
    expect(result.outputs.box_w2?.out).toBe(300);
  });

  it("wraps a single node without inventing anything", () => {
    const after = wrapSelection(chain(), ["s2"], { containment, registry, newId: counterIds() });
    const result = evalDoc(after);
    expect(result.errors).toEqual({});
    expect(result.outputs.sink?.seen).toBe(300);
  });
});

describe("wrapSelection — what it refuses, rather than approximating", () => {
  const twoUpstreams = (): OpGraph => ({
    id: "doc",
    nodes: {
      a: { id: "a", type: "num", inputs: { value: 1,  }, meta: {} },
      b: { id: "b", type: "num", inputs: { value: 2,  }, meta: {} },
      sum: {
        id: "sum",
        type: "add",
        inputs: { a: { wire: { node: "a", port: "out" } }, b: { wire: { node: "b", port: "out" } } },
        meta: {},
      },
    },
  });

  it("refuses when two upstream ports would have to share one boundary port", () => {
    expect(() =>
      wrapSelection(twoUpstreams(), ["sum"], { containment, registry, newId: counterIds() }),
    ).toThrow(/2 different upstream ports/);
  });

  it("refuses when two of the selected nodes are read from outside", () => {
    const g = chain();
    g.nodes.extra = {
      id: "extra",
      type: "sink",
      inputs: { in: { wire: { node: "s1", port: "out" } } },
      meta: {},
    };
    expect(() =>
      wrapSelection(g, ["s1", "st", "s2"], { containment, registry, newId: counterIds() }),
    ).toThrow(/one exit/);
  });

  it("refuses a crossing whose type the boundary has no port for", () => {
    const g: OpGraph = {
      id: "doc",
      nodes: {
        c: { id: "c", type: "num", inputs: { value: 3,  }, meta: {} },
        h: { id: "h", type: "hue", inputs: {  }, meta: {} },
        p: {
          id: "p",
          type: "paint",
          inputs: { in: { wire: { node: "c", port: "out" } }, color: { wire: { node: "h", port: "out" } } },
          meta: {},
        },
      },
    };
    expect(() => wrapSelection(g, ["p"], { containment, registry, newId: counterIds() })).toThrow(
      /"color" port/,
    );
  });

  it("refuses to swallow the boundary of the graph it is standing in", () => {
    const g: OpGraph = { id: "sub", nodes: emptyInner().nodes };
    expect(() =>
      wrapSelection(g, ["entry_0"], { containment, registry, newId: counterIds() }),
    ).toThrow(/boundary/);
  });

  it("refuses an empty selection", () => {
    expect(() =>
      wrapSelection(chain(), [], { containment, registry, newId: counterIds() }),
    ).toThrow(/Select/);
  });
});

describe("paths — an edit at depth is an edit of the params above it", () => {
  it("reads the graph at a path and returns null when the path is broken", () => {
    const after = wrapSelection(chain(), ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });
    expect(Object.keys(graphAtPath(after, ["box_w2"])!.nodes).sort()).toEqual([
      "entry_w0",
      "exit_w1",
      "s1",
      "s2",
      "st",
    ]);
    expect(graphAtPath(after, ["nope"])).toBeNull();
    expect(graphAtPath(after, ["c"])).toBeNull();
  });

  it("applies an inner edit as an ordinary outer mutation, and the result still evaluates", () => {
    const after = wrapSelection(chain(), ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });
    const edited = mutateAtPath(after, ["box_w2"], (sub) => ({
      ...sub,
      nodes: { ...sub.nodes, s1: { ...sub.nodes.s1!, inputs: { ...sub.nodes.s1!.inputs, k: 4 } } },
    }));

    expect(evalDoc(edited).outputs.sink?.seen).toBe(600);
    // …and the untouched outer level is genuinely untouched.
    expect(edited.nodes.c).toEqual(after.nodes.c);
  });

  it("nests: wrapping INSIDE a wrap still evaluates to the same number", () => {
    const once = wrapSelection(chain(), ["s1", "st", "s2"], {
      containment,
      registry,
      newId: counterIds(),
    });
    const twice = mutateAtPath(once, ["box_w2"], (sub) =>
      wrapSelection(sub, ["st", "s2"], { containment, registry, newId: counterIds() }),
    );

    const result = evalDoc(twice);
    expect(result.errors).toEqual({});
    expect(result.outputs.sink?.seen).toBe(300);
    const depth2 = graphAtPath(twice, ["box_w2", "box_w2"]);
    expect(Object.keys(depth2!.nodes).sort()).toEqual(["entry_w0", "exit_w1", "s2", "st"]);
  });

  it("leaves the graph alone when the holder it was pointed at has gone", () => {
    const g = chain();
    expect(mutateAtPath(g, ["gone"], () => ({ id: "x", nodes: {} }))).toBe(g);
  });
});
