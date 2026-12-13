import { describe, expect, it } from "vitest";
import { createOpRegistry, type OpGraph, type OpRegistry } from "@commandagi/document/graph";
import {
  setVariadicCount,
  variadicInputs,
  type VariadicPortSet,
} from "@commandagi/document/graph/variadic";
import { TRACKS_PORTS } from "@commandagi/app-video/graph";
import { opGraphToView } from "./adapters/opgraph";
import { connectedInputs } from "./editor/layout";
import { portIsWired, resolveResize, shrinkBlockers, variadicSetOf } from "./variadicPorts";

// ─────────────────────────────────────────────────────────────────────────────
// WHAT AN ORDERED INPUT SET LOOKS LIKE IN THE DOCK, AND WHAT IT REFUSES TO DO QUIETLY.
//
// Two things are under test and they are not the same thing:
//
//  1. The dock renders the ports the DOCUMENT says the node has. The count is a param; a reader of the
//     graph must be able to see it as rows, numbered, in order. The control here is a node whose type
//     declares NO variadic set — it must come out of the same projection byte-identical to its def's
//     own port list, because a domain that never asked for numbered ports must not acquire them.
//
//  2. A shrink over a wired port is REFUSED, and the refusal NAMES the ports. This is the load-bearing
//     rule: `setVariadicCount` throws by design and `{ detach: true }` is the deliberate opt-in, so the
//     UI's only honest move is to ask FIRST. `resolveResize` is that question, and the tests below pin
//     both directions — it must say "ask" when a wire is in the way and "apply" when one is not, since
//     a widget that asked either way would train people to click through it.
//
// The set under test is app-video's REAL `TRACKS_PORTS` declaration, not a lookalike: it is the one
// consumer today, and a test that re-declared it beside itself would only prove it agrees with itself.
// The registry around it is synthetic and deliberately unnamed after any domain — nothing in the dock
// is allowed to know what a "track" is.
// ─────────────────────────────────────────────────────────────────────────────

const STACK: VariadicPortSet = TRACKS_PORTS;

/** A second set, with a `min` above zero, so the bounds are exercised rather than assumed. */
const CHAIN: VariadicPortSet = {
  id: "chain",
  name: "Stage",
  type: "any",
  min: 1,
  max: 4,
  count: 2,
};

function registry(): OpRegistry<unknown> {
  const reg = createOpRegistry<unknown>();
  // A node with a fixed port AND an ordered set — so the test proves the two coexist in the right order.
  reg.register({
    type: "combine",
    inputs: [{ id: "base", name: "Base", type: "any" }],
    variadic: [STACK],
    outputs: [{ id: "out", name: "Out", type: "any" }],
    evaluate: () => ({ out: null }),
  });
  reg.register({
    type: "chainer",
    inputs: [],
    variadic: [CHAIN],
    outputs: [{ id: "out", name: "Out", type: "any" }],
    evaluate: () => ({ out: null }),
  });
  // THE CONTROL: no `variadic` at all.
  reg.register({
    type: "plain",
    inputs: [
      { id: "a", name: "A", type: "any" },
      { id: "b", name: "B", type: "any" },
    ],
    outputs: [{ id: "out", name: "Out", type: "any" }],
    evaluate: () => ({ out: null }),
  });
  reg.register({
    type: "src",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: "any" }],
    evaluate: () => ({ out: 1 }),
  });
  return reg;
}

/** A graph with one `combine` at `count` ports, wired from `sources` (1-based port → source node id). */
function graphWith(count: number, sources: Record<number, string> = {}): OpGraph {
  const bindings = Array.from({ length: count }, (_, i) =>
    sources[i + 1] ? { node: sources[i + 1]!, port: "out" } : null,
  );
  const nodes: OpGraph["nodes"] = {
    combine: {
      id: "combine",
      type: "combine",
      inputs: { base: null, ...variadicInputs(STACK, bindings) },
    },
    plain: { id: "plain", type: "plain", inputs: { a: null, b: null } },
  };
  for (const id of new Set(Object.values(sources))) {
    nodes[id] = { id, type: "src", inputs: {  } };
  }
  return { id: "g", nodes };
}

describe("the rows a node renders for a count", () => {
  it("draws the fixed ports, then the set expanded and NUMBERED in order", () => {
    const view = opGraphToView(graphWith(3), registry());
    const node = view.nodes.find((n) => n.id === "combine")!;

    expect(node.inputs.map((s) => s.id)).toEqual(["base", "tracks.1", "tracks.2", "tracks.3"]);
    // The number is carried structurally, not spelled into the label — the renderer draws it as the
    // row's index, which is what makes "each input port has a clear number" true on screen.
    expect(node.inputs.map((s) => s.ordinal)).toEqual([undefined, 1, 2, 3]);
    expect(node.inputs.map((s) => s.set)).toEqual([undefined, "tracks", "tracks", "tracks"]);
    expect(node.inputs.slice(1).map((s) => s.name)).toEqual([STACK.name, STACK.name, STACK.name]);
    expect(node.inputs.slice(1).every((s) => s.type === STACK.type)).toBe(true);
  });

  it("follows the count: fewer ports, fewer rows — and none at zero", () => {
    const rows = (n: number) =>
      opGraphToView(graphWith(n), registry())
        .nodes.find((x) => x.id === "combine")!
        .inputs.map((s) => s.id);
    expect(rows(0)).toEqual(["base"]);
    expect(rows(1)).toEqual(["base", "tracks.1"]);
    expect(rows(5)).toEqual(["base", "tracks.1", "tracks.2", "tracks.3", "tracks.4", "tracks.5"]);
  });

  it("publishes the set with the document's count and the DECLARATION's bounds", () => {
    const node = opGraphToView(graphWith(2), registry()).nodes.find((n) => n.id === "combine")!;
    const set = variadicSetOf(node, "tracks")!;
    expect(set).toMatchObject({ id: "tracks", name: STACK.name, count: 2, min: 0 });
    expect(set.ports).toEqual(["tracks.1", "tracks.2"]);
    // A set that declares a floor and a ceiling reports them, so the picker cannot offer an illegal count.
    const chained = opGraphToView(
      { id: "g", nodes: { c: { id: "c", type: "chainer", inputs: { "chain.1": null, "chain.2": null } } } },
      registry(),
    ).nodes[0]!;
    expect(variadicSetOf(chained, "chain")).toMatchObject({ count: 2, min: 1, max: 4 });
  });

  // MUST-FAIL CONTROL: a node type that declares no set is untouched by any of this.
  it("leaves a node with no ordered set exactly as its def declares it", () => {
    const node = opGraphToView(graphWith(3), registry()).nodes.find((n) => n.id === "plain")!;
    expect(node.variadic).toBeUndefined();
    expect(node.inputs.map((s) => s.id)).toEqual(["a", "b"]);
    expect(node.inputs.every((s) => s.ordinal === undefined && s.set === undefined)).toBe(true);
  });
});

describe("a shrink that would cut a wire", () => {
  /** The editor's own view of which inputs are wired — the same function the canvas uses. */
  const wired = (graph: OpGraph) => connectedInputs(opGraphToView(graph, registry()), "combine");
  const setOf = (graph: OpGraph) =>
    variadicSetOf(
      opGraphToView(graph, registry()).nodes.find((n) => n.id === "combine")!,
      "tracks",
    )!;

  it("is BLOCKED, and names every port it would disconnect", () => {
    const graph = graphWith(4, { 2: "s2", 4: "s4" });
    const set = setOf(graph);
    const blockers = shrinkBlockers(set, 1, wired(graph));

    expect(blockers.map((b) => b.id)).toEqual(["tracks.2", "tracks.4"]);
    expect(blockers.map((b) => b.label)).toEqual(["Track 2", "Track 4"]);
    expect(resolveResize(set, 1, wired(graph))).toMatchObject({ kind: "ask", count: 1 });
  });

  it("counts only the ports the shrink REMOVES — the survivors keep their wires and their numbers", () => {
    const graph = graphWith(4, { 1: "s1", 4: "s4" });
    const set = setOf(graph);
    // Down to 3: port 4 goes (wired → ask); port 1 stays wired and stays port 1.
    expect(shrinkBlockers(set, 3, wired(graph)).map((b) => b.id)).toEqual(["tracks.4"]);
    // Down to 4 is not a shrink at all.
    expect(shrinkBlockers(set, 4, wired(graph))).toEqual([]);
  });

  // MUST-FAIL CONTROL: shrinking over EMPTY ports must not ask. A widget that asked either way would be
  // a dialog people learn to dismiss, and then the one that mattered would be dismissed too.
  it("is NOT blocked when the doomed ports are empty", () => {
    const graph = graphWith(4, { 1: "s1" });
    const set = setOf(graph);
    expect(shrinkBlockers(set, 1, wired(graph))).toEqual([]);
    expect(resolveResize(set, 1, wired(graph))).toEqual({ kind: "apply", count: 1 });
  });

  it("never asks about a GROW, and refuses a count the set does not admit", () => {
    const graph = graphWith(2, { 1: "s1", 2: "s2" });
    const set = setOf(graph);
    expect(resolveResize(set, 9, wired(graph))).toEqual({ kind: "apply", count: 9 });
    expect(resolveResize(set, -1, wired(graph)).kind).toBe("refuse");
    expect(resolveResize(set, 2.5, wired(graph)).kind).toBe("refuse");
    // A set with a floor refuses to go under it rather than clamping — the control should not have offered it.
    const chain = variadicSetOf(
      opGraphToView(
        { id: "g", nodes: { c: { id: "c", type: "chainer", inputs: {  } } } },
        registry(),
      ).nodes[0]!,
      "chain",
    )!;
    expect(resolveResize(chain, 0, new Set()).kind).toBe("refuse");
    expect(resolveResize(chain, 5, new Set()).kind).toBe("refuse");
  });

  it("knows whether ONE port is wired — the question `removePort` refuses on", () => {
    const graph = graphWith(3, { 2: "s2" });
    const set = setOf(graph);
    expect(portIsWired(set, 2, wired(graph))).toBe(true);
    expect(portIsWired(set, 1, wired(graph))).toBe(false);
  });
});

describe("`detach` happens only after the question was asked", () => {
  // The substrate is the authority here, so this asserts against IT rather than against the UI's
  // opinion of it: the same shrink the editor is about to perform throws without `detach`, and the
  // editor only ever passes `detach` on the confirm button of the sheet `resolveResize` opened.
  const graph = graphWith(3, { 3: "s3" });

  it("the shrink the UI would have to ask about is exactly the one that throws", () => {
    expect(() => setVariadicCount(graph, "combine", STACK, 2)).toThrowError(
      /would disconnect tracks\.3/,
    );
  });

  it("and it goes through once the caller has said so, taking the wire with it", () => {
    const next = setVariadicCount(graph, "combine", STACK, 2, { detach: true });
    const node = next.nodes.combine!;
    expect(Object.keys(node.inputs).filter((k) => k.startsWith("tracks."))).toEqual([
      "tracks.1",
      "tracks.2",
    ]);
    expect(node.inputs["tracks.3"]).toBeUndefined();
    // …and the view agrees: two numbered rows, no wire left pointing at a port that is gone.
    const view = opGraphToView(next, registry());
    const combine = view.nodes.find((n) => n.id === "combine")!;
    expect(combine.inputs.map((s) => s.id)).toEqual(["base", "tracks.1", "tracks.2"]);
    expect(view.edges.filter((e) => e.to.node === "combine")).toEqual([]);
  });

  // MUST-FAIL CONTROL: a shrink over empty ports needs no permission from anyone.
  it("an unwired shrink needs no `detach` at all", () => {
    const clean = graphWith(3);
    expect(() => setVariadicCount(clean, "combine", STACK, 1)).not.toThrow();
  });
});
