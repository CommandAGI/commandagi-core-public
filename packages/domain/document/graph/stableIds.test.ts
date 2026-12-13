// Deterministic ids, on the property that makes them worth having: a graph normalised this way must
// still be the SAME GRAPH — same edges, same outputs, same domain meta pointing at the same nodes.
//
// The failure this guards against is specific and silent: rewriting only the `id` FIELDS (which is
// what a JSON-shaped normaliser does) leaves the node-map keys, the input bindings and the meta
// references pointing at ids that no longer exist. The document looks fine and renders empty.

import assert from "node:assert/strict";
import { test } from "node:test";
import { withStableNodeIds } from "./stableIds.js";
import { wire, wiresOf, type OpGraph } from "./types.js";
import { connectedBindings } from "./variadic.js";

function graph(): OpGraph {
  return {
    id: "doc_x9f2",
    nodes: {
      out_ab12: {
        id: "out_ab12",
        type: "composite",
        inputs: { "layers.1": wire("sh_77aa", "out"), "layers.2": wire("sh_31bc", "out") },
      },
      sh_77aa: { id: "sh_77aa", type: "rect", inputs: { x: 1 } },
      sh_31bc: { id: "sh_31bc", type: "ellipse", inputs: { mask: wire("sh_77aa", "out") } },
      orphan_z: { id: "orphan_z", type: "note", inputs: {} },
    },
    outputs: ["out_ab12"],
    meta: { pages: [{ id: "p1", compositeId: "out_ab12" }], selected: "sh_31bc" },
  };
}

test("every reference follows the rename — keys, bindings, outputs and domain meta", () => {
  const g = withStableNodeIds(graph(), "n", { metaIdKeys: ["pages", "selected"] });

  // Node-map KEYS are renamed, and each node's own `id` agrees with its key.
  for (const [key, node] of Object.entries(g.nodes)) assert.equal(node.id, key);
  assert.deepEqual(Object.keys(g.nodes).sort(), ["n1", "n2", "n3", "n4"]);

  // Outputs first, then inputs depth-first: the composite is n1.
  assert.deepEqual(g.outputs, ["n1"]);

  // Every binding points at a node that EXISTS — the assertion that catches a field-only rename.
  for (const node of Object.values(g.nodes))
    for (const { wire: b } of wiresOf(node)) assert.ok(g.nodes[b.node], `wire to a missing node ${b.node}`);

  // Domain meta follows too — a deck's slide list, a Draw page's compositeId.
  assert.equal((g.meta!.pages as Array<{ compositeId: string }>)[0]!.compositeId, "n1");
  assert.ok(g.nodes[g.meta!.selected as string]);
});

test("it is a pure renaming: structure, params and orphans survive", () => {
  const before = graph();
  const g = withStableNodeIds(before, "n", { metaIdKeys: ["pages", "selected"] });
  assert.equal(Object.keys(g.nodes).length, Object.keys(before.nodes).length, "an orphan is still a node");
  const rect = Object.values(g.nodes).find((n) => n.type === "rect")!;
  assert.deepEqual(rect.inputs, { x: 1 });
  // The composite still has two layer channels, in the same order.
  const layers = connectedBindings(g.nodes.n1!, "layers");
  assert.equal(layers.length, 2);
  assert.notEqual(layers[0]!.node, layers[1]!.node);
});

test("the same document normalises identically twice, and two documents that differ do not", () => {
  const a = JSON.stringify(withStableNodeIds(graph(), "n", { metaIdKeys: ["pages"] }));
  const b = JSON.stringify(withStableNodeIds(graph(), "n", { metaIdKeys: ["pages"] }));
  assert.equal(a, b);

  const changed = graph();
  changed.nodes.sh_77aa!.inputs = { x: 2 };
  assert.notEqual(a, JSON.stringify(withStableNodeIds(changed, "n", { metaIdKeys: ["pages"] })));
});
