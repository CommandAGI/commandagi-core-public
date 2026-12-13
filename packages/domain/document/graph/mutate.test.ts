// MUTATE + THE DECLARED SHAPE — the pure, immutable graph edits every editor's undo/redo relies on, and
// the document round-trip. Invariants pinned here: every mutator returns a NEW graph and NEVER touches
// its input, a port holds ONE wire (connect replaces), a wired port keeps its literal and gets it back
// when unwired, removeNode cuts dangling wires, and graphToDocument→graphFromDocument is identity.
//
// Run:  cd packages/domain/document && node --import tsx --test graph/mutate.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addNode,
  connect,
  createGraph,
  disconnect,
  moveNode,
  newNodeId,
  removeNode,
  setDisabled,
  setLiterals,
  setOutput,
} from "./mutate.js";
import { graphFromDocument, graphToDocument } from "../package/nodes.js";
import { literals, wire, wireOf, type GraphNode, type OpGraph } from "./types.js";

function n(id: string, inputs: GraphNode["inputs"] = {}): GraphNode {
  return { id, type: "x", inputs };
}

/** Assert a mutator did not mutate its input graph, by deep-comparing to a structural clone taken before. */
function assertUnchanged(before: OpGraph, snapshot: OpGraph): void {
  assert.deepEqual(before, snapshot, "input graph must be untouched (immutability)");
}

test("newNodeId is prefixed by type and unique", () => {
  const a = newNodeId("blur");
  const b = newNodeId("blur");
  assert.match(a, /^blur_[0-9a-z]{10}$/);
  assert.notEqual(a, b);
  // A generative node's type names a model (`gen:<modelId>`). An id has no colon — a wire names `node:port` — so the
  // node the add menu makes must still be a node a code file can declare.
  assert.match(newNodeId("gen:text-to-image.flux-schnell"), /^gen_text_to_image_flux_schnell_[0-9a-z]{10}$/);
  assert.equal(newNodeId("gen:").includes(":"), false);
});

test("addNode is pure + immutable and inserts the node", () => {
  const g = createGraph("g");
  const snap = structuredClone(g);
  const g2 = addNode(g, n("a"));
  assertUnchanged(g, snap);
  assert.equal(g.nodes.a, undefined, "original still empty");
  assert.deepEqual(g2.nodes.a, n("a"));
  assert.notEqual(g2, g);
});

test("addNode with an existing id replaces it", () => {
  const g = addNode(createGraph("g"), n("a", { v: 1 }));
  const g2 = addNode(g, n("a", { v: 2 }));
  assert.equal(g2.nodes.a!.inputs.v, 2);
  assert.equal(g.nodes.a!.inputs.v, 1, "original unchanged");
});

test("removeNode CUTS wires to it (the port falls back to its kept literal) and drops it from outputs", () => {
  let g = createGraph("g");
  g = addNode(g, n("a"));
  g = addNode(g, n("b", { in: wire("a", "out") }));
  g = addNode(g, n("x"));
  g = addNode(g, n("c", { "xs.1": wire("a", "out"), "xs.2": wire("x", "out"), size: wire("a", "out", 4) }));
  g = setOutput(g, "a", true);
  g = setOutput(g, "c", true);
  const snap = structuredClone(g);

  const g2 = removeNode(g, "a");
  assertUnchanged(g, snap);

  assert.equal(g2.nodes.a, undefined, "node removed");
  assert.equal(g2.nodes.b!.inputs.in, null, "a wire to the removed node → empty port");
  assert.equal(g2.nodes.c!.inputs["xs.1"], null, "a channel keeps its place, empty");
  assert.deepEqual(g2.nodes.c!.inputs["xs.2"], wire("x", "out"), "other channels untouched");
  assert.equal(g2.nodes.c!.inputs.size, 4, "a wired setting gets its literal back");
  assert.deepEqual(g2.outputs, ["c"], "removed node dropped from outputs");
});

test("removeNode leaves untouched nodes referentially identical (no needless copies)", () => {
  let g = createGraph("g");
  g = addNode(g, n("a"));
  g = addNode(g, n("keep"));
  const g2 = removeNode(g, "a");
  assert.equal(g2.nodes.keep, g.nodes.keep);
});

test("connect wires ONE edge per port (replacing any wire there) and keeps the port's literal", () => {
  let g = addNode(addNode(createGraph("g"), n("a")), n("b", { radius: 3 }));
  const snap = structuredClone(g);
  const g2 = connect(g, "a", "out", "b", "in");
  assertUnchanged(g, snap);
  assert.deepEqual(g2.nodes.b!.inputs.in, wire("a", "out"));
  const g3 = connect(addNode(g2, n("c")), "c", "out", "b", "in");
  assert.deepEqual(wireOf(g3.nodes.b, "in"), { node: "c", port: "out" }, "a second connect replaces");
  const g4 = connect(g3, "a", "out", "b", "radius");
  assert.deepEqual(g4.nodes.b!.inputs.radius, wire("a", "out", 3), "a setting can take a wire; its literal is kept");
  assert.equal(literals(g4.nodes.b).radius, 3);
});

test("connect is a no-op when an endpoint is missing", () => {
  const g = addNode(createGraph("g"), n("a"));
  assert.equal(connect(g, "a", "out", "ghost", "in"), g);
  assert.equal(connect(g, "ghost", "out", "a", "in"), g);
});

test("disconnect gives the port back its literal (or empties it); `from` narrows it", () => {
  let g = createGraph("g");
  for (const id of ["a", "b"]) g = addNode(g, n(id));
  g = addNode(g, n("solo", { radius: 2 }));
  g = connect(g, "a", "out", "solo", "in");
  g = connect(g, "a", "out", "solo", "radius");
  const snap = structuredClone(g);

  const cleared = disconnect(g, "solo", "in");
  assertUnchanged(g, snap);
  assert.equal(cleared.nodes.solo!.inputs.in, null);
  assert.equal(disconnect(g, "solo", "radius").nodes.solo!.inputs.radius, 2);
  assert.equal(disconnect(g, "solo", "in", { node: "b" }), g, "a wire from elsewhere is left alone");
});

test("setLiterals writes literals immutably; a wired port keeps its wire", () => {
  let g = addNode(createGraph("g"), n("a", { keep: 1, over: 1 }));
  g = addNode(g, n("up"));
  g = connect(g, "up", "out", "a", "keep");
  const snap = structuredClone(g);
  const g2 = setLiterals(g, "a", { over: 2, add: 3, keep: 9 });
  assertUnchanged(g, snap);
  assert.deepEqual(g2.nodes.a!.inputs, { keep: wire("up", "out", 9), over: 2, add: 3 });
});

test("moveNode / setDisabled / setOutput are immutable + correct", () => {
  const g = addNode(createGraph("g"), n("a"));
  const snap = structuredClone(g);
  assert.equal(moveNode(g, "a", 5, 6).nodes.a!.meta!.x, 5);
  assert.equal(setDisabled(g, "a", true).nodes.a!.disabled, true);
  assert.deepEqual(setOutput(g, "a", true).outputs, ["a"]);
  assert.deepEqual(setOutput(setOutput(g, "a", true), "a", false).outputs, []);
  assertUnchanged(g, snap);
});

test("graphToDocument → graphFromDocument is identity", () => {
  let g = createGraph("doc-1", { name: "My Graph", domain: "draw" });
  g = addNode(g, n("a", { value: 3 }));
  g = addNode(g, n("b", { in: wire("a", "out") }));
  g = setOutput(g, "b", true);

  const document = graphToDocument(g, "nodegraph").document;
  assert.equal(document.format, "commandagi-document");
  assert.equal(document.kind, "nodegraph", "one document shape: the graph is the body");
  assert.deepEqual(graphFromDocument(document), g, "round-trip is deep-equal");
});

test("graphFromDocument rejects a body that is not a graph", () => {
  const back = graphFromDocument({ format: "commandagi-document", kind: "nodegraph", body: { id: "x", nodes: {} } });
  assert.deepEqual(back.nodes, {});
  assert.throws(() => graphFromDocument({ hello: "world" } as never), /body is not an op-graph/);
  assert.throws(
    () => graphFromDocument({ format: "op-graph", kind: "nodegraph", graph: { id: "x", nodes: {} } } as never),
    /body is not an op-graph/,
    "the old envelope is not read",
  );
});
