// CHANNELS — a variable list of ports, the one way many upstreams come into a node.
//
// What is asserted here: a port holds ONE wire; the channel number is recoverable from the port id; the
// port list is part of the node (its count is its channel keys); an empty channel is written down;
// resizing cannot silently destroy a wire; "+ Channel" and "×" are the two edits. Every central claim has
// a must-fail control.
//
// Run:  cd packages/domain/document && node --import tsx --test graph/variadic.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { addNode, createGraph, removeNode } from "./mutate.js";
import { graphFromDocument, graphToDocument } from "../package/nodes.js";
import { evaluateGraph } from "./evaluate.js";
import { createOpRegistry } from "./registry.js";
import { wire, type GraphNode, type OpGraph } from "./types.js";
import {
  MAX_VARIADIC_PORTS,
  addChannel,
  appendChannel,
  channelValues,
  connectVariadic,
  connectedBindings,
  disconnectVariadic,
  expandedInputs,
  insertVariadicPort,
  moveVariadicBinding,
  orderedBindings,
  orderedValues,
  parseVariadicPortId,
  removeVariadicPort,
  setVariadicBindings,
  setVariadicCount,
  variadicCount,
  variadicDefaultInputs,
  variadicInputs,
  variadicPortId,
  variadicPorts,
  variadicShrinkBlockers,
  type VariadicPortSet,
} from "./variadic.js";

/** A layer stack. Three channels on a fresh node. */
const LAYERS: VariadicPortSet = {
  id: "layers",
  name: "Layer",
  type: "raster2d",
  min: 1,
  max: 8,
  count: 3,
};

function n(id: string, inputs: GraphNode["inputs"] = {}): GraphNode {
  return { id, type: "x", inputs };
}

/** A graph with a `stack` node carrying LAYERS at its default count, plus `a`/`b`/`c` upstreams. */
function stackGraph(): OpGraph {
  let g = createGraph("g");
  for (const id of ["a", "b", "c"]) g = addNode(g, n(id));
  return addNode(g, n("stack", variadicDefaultInputs([LAYERS])));
}

test("every channel's INDEX is recoverable from its id alone", () => {
  assert.equal(variadicPortId("layers", 2), "layers.2");
  assert.deepEqual(parseVariadicPortId("layers.2"), { set: "layers", index: 2 });
  assert.deepEqual(parseVariadicPortId("fx.gain.3"), { set: "fx.gain", index: 3 });
  // MUST-FAIL CONTROL: an ordinary port id is not a channel.
  assert.equal(parseVariadicPortId("tracks"), null);
  assert.equal(parseVariadicPortId("layers."), null);
  assert.equal(parseVariadicPortId("layers.0"), null, "channels are 1-based");
  assert.equal(parseVariadicPortId("layers.02"), null, "one written form per position");
  assert.equal(parseVariadicPortId("layers.x"), null);
  assert.equal(parseVariadicPortId(`layers.${MAX_VARIADIC_PORTS + 1}`), null);
});

test("channels are MATERIALIZED and the count IS the node's channel keys", () => {
  let g = stackGraph();
  g = connectVariadic(g, "a", "out", "stack", LAYERS, 1);
  g = connectVariadic(g, "c", "out", "stack", LAYERS, 3);

  assert.deepEqual(Object.keys(g.nodes.stack!.inputs), ["layers.1", "layers.2", "layers.3"]);
  assert.equal(g.nodes.stack!.inputs["layers.2"], null, "the empty middle channel is written down");
  assert.deepEqual(orderedBindings(g.nodes.stack!, LAYERS), [
    { node: "a", port: "out" },
    null,
    { node: "c", port: "out" },
  ]);
  assert.deepEqual(connectedBindings(g.nodes.stack!, "layers").map((b) => b.node), ["a", "c"]);
  assert.equal(variadicCount(g.nodes.stack!, LAYERS), 3);
  assert.deepEqual(graphFromDocument(graphToDocument(g, "nodegraph")), g, "the whole shape survives a round-trip");

  const def = { inputs: [{ id: "mask", name: "Mask", type: "raster2d" as const }], variadic: [LAYERS] };
  assert.deepEqual(
    expandedInputs(def, g.nodes.stack!).map((p) => [p.id, p.name]),
    [
      ["mask", "Mask"],
      ["layers.1", "Layer 1"],
      ["layers.2", "Layer 2"],
      ["layers.3", "Layer 3"],
    ],
  );
});

test("a channel numbered past the ceiling is an ERROR at the read", () => {
  assert.throws(
    () => variadicCount(n("stack", { [`layers.${MAX_VARIADIC_PORTS + 1}`]: null }), LAYERS),
    /past the ceiling/,
  );
  // MUST-FAIL CONTROL: no channel keys is simply zero channels; a gap is an empty channel.
  assert.equal(variadicCount(n("stack"), LAYERS), 0);
  assert.equal(variadicCount(n("stack", { "layers.2": null, "layersX.9": null }), LAYERS), 2);
});

test("+ Channel appends an empty channel; appendChannel adds and wires one", () => {
  let g = stackGraph();
  g = addChannel(g, "stack", LAYERS);
  assert.equal(variadicCount(g.nodes.stack!, LAYERS), 4);
  assert.equal(g.nodes.stack!.inputs["layers.4"], null);
  g = appendChannel(g, "b", "out", "stack", "layers");
  assert.deepEqual(g.nodes.stack!.inputs["layers.5"], wire("b", "out"));
});

test("appendChannel on an EMPTY set adds channel 1, wired — the drop on + Channel", () => {
  const set: VariadicPortSet = { id: "in", name: "Channel", type: "any", min: 0, max: 1, count: 0 };
  let g: OpGraph = {
    id: "g",
    nodes: { mix: { id: "mix", type: "mixer", inputs: {} }, a: { id: "a", type: "src", inputs: {} } },
  };
  assert.equal(variadicCount(g.nodes.mix!, set), 0);
  g = appendChannel(g, "a", "out", "mix", set);
  assert.deepEqual(g.nodes.mix!.inputs, { "in.1": wire("a", "out") });
  assert.throws(() => appendChannel(g, "a", "out", "mix", set), /maximum of 1/);
});

test("SHRINK removes the HIGHEST channels and never renumbers the survivors", () => {
  let g = stackGraph();
  g = connectVariadic(g, "a", "out", "stack", LAYERS, 1);
  g = connectVariadic(g, "b", "out", "stack", LAYERS, 2);

  const shrunk = setVariadicCount(g, "stack", LAYERS, 2);
  assert.deepEqual(Object.keys(shrunk.nodes.stack!.inputs), ["layers.1", "layers.2"]);
  assert.deepEqual(orderedBindings(shrunk.nodes.stack!, LAYERS).map((b) => b?.node ?? null), ["a", "b"]);
  assert.equal(variadicCount(g.nodes.stack!, LAYERS), 3, "the input is untouched");
  assert.equal(setVariadicCount(shrunk, "stack", LAYERS, 3).nodes.stack!.inputs["layers.3"], null);
});

test("SHRINK over a WIRED channel is REFUSED, and names every channel it would have cut", () => {
  let g = stackGraph();
  g = connectVariadic(g, "a", "out", "stack", LAYERS, 1);
  g = connectVariadic(g, "b", "out", "stack", LAYERS, 3);

  assert.deepEqual(variadicShrinkBlockers(g.nodes.stack!, LAYERS, 2), ["layers.3"]);
  assert.deepEqual(variadicShrinkBlockers(g.nodes.stack!, LAYERS, 1), ["layers.3"], "empty channels block nothing");
  assert.throws(() => setVariadicCount(g, "stack", LAYERS, 2), /would disconnect layers\.3/);
  const detached = setVariadicCount(g, "stack", LAYERS, 2, { detach: true });
  assert.deepEqual(orderedBindings(detached.nodes.stack!, LAYERS).map((b) => b?.node ?? null), ["a", null]);
  // MUST-FAIL CONTROL: a shrink that cuts nothing is not guarded.
  assert.equal(variadicCount(setVariadicCount(stackGraph(), "stack", LAYERS, 1).nodes.stack!, LAYERS), 1);
});

test("the declared bounds are enforced on the WRITE", () => {
  const g = stackGraph();
  assert.throws(() => setVariadicCount(g, "stack", LAYERS, 0), /outside the range set "layers" declares \(1…8\)/);
  assert.throws(() => setVariadicCount(g, "stack", LAYERS, 9), /outside the range/);
  assert.throws(() => setVariadicCount(g, "stack", LAYERS, 2.5), /outside the range/);
  assert.throws(() => setVariadicCount(g, "ghost", LAYERS, 2), /no node "ghost"/);
  assert.equal(variadicCount(setVariadicCount(g, "stack", LAYERS, 8).nodes.stack!, LAYERS), 8);
});

test("× (remove a channel) renumbers on purpose; insert is its mirror", () => {
  let g = stackGraph();
  g = connectVariadic(g, "a", "out", "stack", LAYERS, 1);
  g = connectVariadic(g, "b", "out", "stack", LAYERS, 2);
  g = connectVariadic(g, "c", "out", "stack", LAYERS, 3);

  assert.throws(() => removeVariadicPort(g, "stack", LAYERS, 2), /carries a wire/);
  const cut = removeVariadicPort(g, "stack", LAYERS, 2, { detach: true });
  assert.deepEqual(orderedBindings(cut.nodes.stack!, LAYERS).map((b) => b!.node), ["a", "c"]);
  assert.equal(variadicCount(cut.nodes.stack!, LAYERS), 2);

  const grown = insertVariadicPort(cut, "stack", LAYERS, 1);
  assert.deepEqual(orderedBindings(grown.nodes.stack!, LAYERS).map((b) => b?.node ?? null), [null, "a", "c"]);
  assert.throws(() => insertVariadicPort(grown, "stack", LAYERS, 5), /insertable positions are 1…4/);
});

test("REORDERING moves a channel (wire and literal alike) and destroys nothing", () => {
  let g = stackGraph();
  g = connectVariadic(g, "a", "out", "stack", LAYERS, 1);
  g = connectVariadic(g, "b", "out", "stack", LAYERS, 2);
  g = connectVariadic(g, "c", "out", "stack", LAYERS, 3);

  const moved = moveVariadicBinding(g, "stack", LAYERS, 3, 1);
  assert.deepEqual(orderedBindings(moved.nodes.stack!, LAYERS).map((b) => b!.node), ["c", "a", "b"]);
  assert.equal(moveVariadicBinding(g, "stack", LAYERS, 2, 2), g, "a no-op move returns the same graph");
  assert.throws(() => moveVariadicBinding(g, "stack", LAYERS, 1, 4), /its channels are 1…3/);
});

test("a wire never silently creates the channel it lands on", () => {
  const g = stackGraph();
  assert.throws(() => connectVariadic(g, "a", "out", "stack", LAYERS, 4), /channel 4 does not exist/);
  assert.throws(() => connectVariadic(g, "ghost", "out", "stack", LAYERS, 1), /no upstream node "ghost"/);
  let wired = connectVariadic(g, "a", "out", "stack", LAYERS, 2);
  wired = disconnectVariadic(wired, "stack", LAYERS, 2);
  assert.equal(wired.nodes.stack!.inputs["layers.2"], null);
  assert.equal(variadicCount(wired.nodes.stack!, LAYERS), 3);
});

test("removing an UPSTREAM node leaves a HOLE, not a shift", () => {
  let g = stackGraph();
  g = connectVariadic(g, "a", "out", "stack", LAYERS, 1);
  g = connectVariadic(g, "b", "out", "stack", LAYERS, 2);
  g = connectVariadic(g, "c", "out", "stack", LAYERS, 3);
  const pruned = removeNode(g, "b");
  assert.deepEqual(orderedBindings(pruned.nodes.stack!, LAYERS).map((b) => b?.node ?? null), ["a", null, "c"]);
});

test("setVariadicBindings writes the whole set at once, and is bounded by the declaration", () => {
  const g = stackGraph();
  const written = setVariadicBindings(g, "stack", LAYERS, [
    { node: "c", port: "out" },
    null,
    { node: "a", port: "out" },
    { node: "b", port: "out" },
  ]);
  assert.equal(variadicCount(written.nodes.stack!, LAYERS), 4);
  assert.deepEqual(orderedBindings(written.nodes.stack!, LAYERS).map((b) => b?.node ?? null), ["c", null, "a", "b"]);
  assert.throws(() => setVariadicBindings(g, "stack", LAYERS, []), /the set declares 1…8/);
});

test("evaluation reads channels IN ORDER, empty ones included; a channel may hold a literal", () => {
  const reg = createOpRegistry<null>();
  reg.register({
    type: "src",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: "any" }],
    evaluate: (_node, inputs) => ({ out: inputs.v }),
  });
  reg.register({
    type: "stack",
    inputs: [],
    variadic: [LAYERS],
    outputs: [
      { id: "out", name: "Out", type: "any" },
      { id: "filled", name: "Filled", type: "any" },
    ],
    evaluate: (node, inputs) => ({
      out: orderedValues(node, LAYERS, inputs),
      filled: channelValues(node, LAYERS, inputs),
    }),
  });

  let g = createGraph("g");
  g = addNode(g, { id: "a", type: "src", inputs: { v: "A" } });
  g = addNode(g, { id: "b", type: "src", inputs: { v: "B" } });
  g = addNode(g, { id: "stack", type: "stack", inputs: variadicDefaultInputs([LAYERS]) });
  g = connectVariadic(g, "b", "out", "stack", LAYERS, 1);
  g = connectVariadic(g, "a", "out", "stack", LAYERS, 3);

  const out = evaluateGraph(g, reg, null).outputs.stack!;
  assert.deepEqual(out.out, ["B", undefined, "A"]);
  assert.deepEqual(out.filled, ["B", "A"]);

  const swapped = moveVariadicBinding(g, "stack", LAYERS, 3, 1);
  assert.deepEqual(evaluateGraph(swapped, reg, null).outputs.stack!.out, ["A", "B", undefined]);

  const cache = new Map();
  evaluateGraph(g, reg, null, { cache });
  const grown = setVariadicCount(g, "stack", LAYERS, 4);
  assert.deepEqual(evaluateGraph(grown, reg, null, { cache }).outputs.stack!.out, ["B", undefined, "A", undefined]);

  const literal = { ...g, nodes: { ...g.nodes, stack: { ...g.nodes.stack!, inputs: { ...g.nodes.stack!.inputs, "layers.2": "L" } } } };
  assert.deepEqual(evaluateGraph(literal, reg, null).outputs.stack!.out, ["B", "L", "A"]);
});

test("variadicPorts / variadicInputs agree on ids, so an editor and a document cannot drift", () => {
  const ports = variadicPorts(LAYERS, 3).map((p) => p.id);
  const inputs = Object.keys(variadicInputs(LAYERS, [null, null, null]));
  assert.deepEqual(ports, inputs);
  assert.deepEqual(ports, ["layers.1", "layers.2", "layers.3"]);
  assert.deepEqual(variadicPorts(LAYERS, 0), []);
});
