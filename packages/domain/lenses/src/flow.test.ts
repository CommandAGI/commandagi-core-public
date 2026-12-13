// The flow lens as a scene. Positions are asserted against the SANKEY'S OWN definition — a node's
// column is one past its deepest source, its height is its magnitude at the column-wide scale, and a
// ribbon leaves the right edge of its source and arrives at the left edge of its target — restated here
// rather than read off the compiler.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import { compileFlowScene, flowLayers, flowLayout, flowNaturalHeight, parseFlow, NODE_W } from "./flow.js";
import { DEFAULT_LENS_PALETTE, type LensCompileInput } from "./contract.js";

const CHAIN = {
  nodes: ["a", "b", "c"],
  links: [
    { source: "a", target: "b", value: 3 },
    { source: "b", target: "c", value: 1 },
  ],
};

const W = 520;
const H = 300;
const input = (data: unknown, extra: Partial<LensCompileInput> = {}): LensCompileInput => ({
  data,
  extent: { width: W, height: H },
  palette: DEFAULT_LENS_PALETTE,
  ...extra,
});

const childrenOf = (n: SceneNode | undefined): SceneNode[] => (n?.kind === "group" ? n.children : []);
const find = (nodes: readonly SceneNode[], id: string) => nodes.find((n) => n.id === id);

test("every alias a saved document may use is still read", () => {
  const ids = (d: unknown) => parseFlow(d)!.nodes.map((n) => n.id);
  const links = (d: unknown) => parseFlow(d)!.links;

  // The link array itself is `links`, `edges` or `flows`…
  for (const key of ["links", "edges", "flows"]) {
    assert.deepEqual(links({ nodes: ["a", "b"], [key]: [{ source: "a", target: "b" }] }), [{ s: 0, t: 1, v: 1 }]);
  }
  // …its endpoints are source/from/s and target/to/t…
  assert.deepEqual(links({ nodes: ["a", "b"], links: [{ from: "a", to: "b" }] }), [{ s: 0, t: 1, v: 1 }]);
  assert.deepEqual(links({ nodes: ["a", "b"], links: [{ s: "a", t: "b" }] }), [{ s: 0, t: 1, v: 1 }]);
  // …its weight is value/weight/v…
  assert.equal(links({ nodes: ["a", "b"], links: [{ from: "a", to: "b", weight: 7 }] })[0]!.v, 7);
  assert.equal(links({ nodes: ["a", "b"], links: [{ from: "a", to: "b", v: 7 }] })[0]!.v, 7);
  // …and an endpoint may be a 0-BASED INDEX into `nodes` rather than an id.
  assert.deepEqual(links({ nodes: ["a", "b"], links: [{ source: 0, target: 1 }] }), [{ s: 0, t: 1, v: 1 }]);

  // Node objects carry `label` or `name`, and default to their id.
  assert.deepEqual(
    parseFlow({ nodes: [{ id: "a", label: "A" }, { id: "b", name: "B" }, { id: "c" }], links: [{ from: "a", to: "b" }, { from: "b", to: "c" }] })!.nodes,
    [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "c" }],
  );
  // `nodes` is optional: a node named only by a link is created on the spot, in first-mention order.
  assert.deepEqual(ids({ links: [{ from: "x", to: "y" }] }), ["x", "y"]);

  // A self-link is not a flow, a non-positive value falls back to 1, and no links at all is NULL —
  // which is different from an empty diagram, and the caller shows its own "no data" state.
  assert.equal(parseFlow({ nodes: ["a"], links: [{ from: "a", to: "a" }] }), null, "a self-link is not a flow");
  assert.deepEqual(links({ nodes: ["a", "b"], links: [{ from: "a", to: "a" }, { from: "a", to: "b" }] }), [
    { s: 0, t: 1, v: 1 },
  ]);
  assert.equal(links({ links: [{ from: "x", to: "y", value: -4 }] })[0]!.v, 1);
  assert.equal(parseFlow({ nodes: ["a"] }), null);
  assert.equal(parseFlow(null), null);
});

test("a node's column is one past its deepest source — the longest-path rule, restated", () => {
  assert.deepEqual(flowLayers(parseFlow(CHAIN)!).layer, [0, 1, 2]);
  // A diamond: d is reachable in one hop AND in two, and the LONGER path is the one that decides.
  const diamond = parseFlow({
    nodes: ["a", "b", "c", "d"],
    links: [
      { from: "a", to: "b" },
      { from: "b", to: "d" },
      { from: "a", to: "d" },
      { from: "a", to: "c" },
    ],
  })!;
  const layers = flowLayers(diamond);
  assert.deepEqual(layers.layer, [0, 1, 1, 2]);
  assert.deepEqual(layers.cols, [[0], [1, 2], [3]]);
  assert.equal(layers.maxLayer, 2);

  // A CYCLE terminates instead of relaxing forever. It is not rejected — a Sankey of a cycle is still
  // a picture — but it is bounded by the node count.
  const cyclic = parseFlow({ nodes: ["a", "b"], links: [{ from: "a", to: "b" }, { from: "b", to: "a" }] })!;
  const cl = flowLayers(cyclic);
  // The cap is `n + 1` relaxation passes, so the depth a cycle can reach is bounded by the work done,
  // not by the graph's real depth — it is finite and that is all it claims to be.
  assert.ok(Number.isFinite(cl.maxLayer));
  assert.ok(cl.maxLayer <= (cyclic.nodes.length + 1) * cyclic.links.length, `bounded: ${cl.maxLayer}`);
  assert.equal(cl.cols.reduce((a, c) => a + c.length, 0), 2, "and every node still gets exactly one column");
});

test("a node's magnitude is the larger of what flows in and what flows out", () => {
  // a emits 3; b takes 3 in and passes 1 on, so b is 3 wide, not 1; c takes 1.
  assert.deepEqual(flowLayers(parseFlow(CHAIN)!).val, [3, 3, 1]);
});

test("every column shares ONE vertical scale, which is what makes two bars comparable", () => {
  const parsed = parseFlow({
    nodes: ["a", "b", "c"],
    links: [
      { from: "a", to: "c", value: 3 },
      { from: "b", to: "c", value: 1 },
    ],
  })!;
  const layers = flowLayers(parsed);
  const placed = flowLayout(parsed, layers, W, H)!;
  const [a, b, c] = placed.boxes.map((x) => x!);
  assert.ok(a && b && c);
  // Heights are in proportion to value, ACROSS columns as well as within one.
  assert.ok(Math.abs(a.h / b.h - 3) < 1e-9, `${a.h} / ${b.h}`);
  assert.ok(Math.abs(c.h - (a.h + b.h)) < 1e-9, "c receives everything a and b send");
  // The column that fills the box is the one that set the scale: 4 units + one 12px gap == the plot.
  assert.ok(Math.abs(a.h + b.h + 12 - (H - 20)) < 1e-9, "the fullest column exactly fills the box");
  // Each column is centred vertically in the plot area.
  assert.ok(Math.abs((a.y + (b.y + b.h)) / 2 - H / 2) < 1e-9);
  assert.ok(Math.abs(c.y + c.h / 2 - H / 2) < 1e-9);
});

test("columns are evenly spaced, and a single column is centred rather than pinned left", () => {
  const parsed = parseFlow(CHAIN)!;
  const layers = flowLayers(parsed);
  const placed = flowLayout(parsed, layers, W, H)!;
  // Restated from the rule: 4px of padding each side, the last column's LEFT edge one node-width in.
  const span = W - 4 - 4 - NODE_W;
  [0, 1, 2].forEach((i) => assert.ok(Math.abs(placed.boxes[i]!.x - (4 + (i / 2) * span)) < 1e-9, `x${i}`));

  // Two nodes with a single link between them still span the box; a diagram with only ONE column would
  // otherwise divide by a zero depth.
  const single = parseFlow({ nodes: ["a", "b"], links: [{ from: "a", to: "b" }] })!;
  const oneCol = flowLayout(single, { layer: [0, 0], cols: [[0, 1]], val: [1, 1], maxLayer: 0 }, W, H)!;
  assert.ok(Math.abs(oneCol.boxes[0]!.x - (W - NODE_W) / 2) < 1e-9, "centred, not at x=0");
});

test("a ribbon leaves its source's right edge and arrives at its target's left edge", () => {
  const parsed = parseFlow(CHAIN)!;
  const placed = flowLayout(parsed, flowLayers(parsed), W, H)!;
  placed.ribbons.forEach((r) => {
    assert.ok(Math.abs(r.x1 - (placed.boxes[r.s]!.x + NODE_W)) < 1e-9);
    assert.ok(Math.abs(r.x2 - placed.boxes[r.t]!.x) < 1e-9);
    // The ribbon's thickness is its value at the same scale as the bars it joins.
    assert.ok(r.y1 >= placed.boxes[r.s]!.y - 1e-9 && r.y1 <= placed.boxes[r.s]!.y + placed.boxes[r.s]!.h + 1e-9);
  });
  // Two links out of one node stack rather than overlap: the second starts where the first ended.
  const fan = parseFlow({ nodes: ["a", "b", "c"], links: [{ from: "a", to: "b", value: 2 }, { from: "a", to: "c", value: 1 }] })!;
  const fp = flowLayout(fan, flowLayers(fan), W, H)!;
  const [r1, r2] = fp.ribbons;
  assert.ok(r1 && r2);
  assert.ok(Math.abs(r2.y1 - (r1.y1 + r1.th / 2 + r2.th / 2)) < 1e-9, "stacked, edge to edge");
  assert.ok(Math.abs(r1.th / r2.th - 2) < 1e-9, "and thickness is the value");
});

test("the scene draws one cubic per ribbon, symmetric about the midpoint", () => {
  const scene = compileFlowScene(input(CHAIN))!;
  const ribbons = childrenOf(find(scene.nodes, "ribbons"));
  assert.equal(ribbons.length, 2);
  for (const r of ribbons) {
    assert.equal(r.kind, "path");
    if (r.kind !== "path") continue;
    const sp = r.path.subpaths[0]!;
    assert.equal(sp.segments.length, 1, "one cubic, not a flattened polyline");
    const seg = sp.segments[0]!;
    const mid = (sp.start.x + seg.to.x) / 2;
    // Both handles sit on the vertical midline, which is what gives the S its horizontal tangents.
    assert.ok(Math.abs(seg.c1!.x - mid) < 1e-9 && Math.abs(seg.c2!.x - mid) < 1e-9);
    assert.ok(Math.abs(seg.c1!.y - sp.start.y) < 1e-9, "it leaves the source horizontally");
    assert.ok(Math.abs(seg.c2!.y - seg.to.y) < 1e-9, "and arrives horizontally");
  }
});

test("hover and highlight are INPUTS: the same nodes, different values", () => {
  const plain = compileFlowScene(input(CHAIN))!;
  const hovered = compileFlowScene(input(CHAIN, { interaction: { hover: 0 } }))!;
  const alphaOf = (s: typeof plain, id: string) => {
    const n = childrenOf(find(s.nodes, "ribbons")).find((x) => x.id === id)!;
    return n.kind === "path" && n.stroke?.paint.kind === "solid" ? n.stroke.paint.color[3] : null;
  };
  assert.equal(alphaOf(plain, "ribbon-1"), 0.18);
  assert.equal(alphaOf(hovered, "ribbon-0"), 0.18, "a → b touches the hovered node");
  assert.equal(alphaOf(hovered, "ribbon-1"), 0.05, "b → c does not");
  assert.equal(alphaOf(compileFlowScene(input(CHAIN, { interaction: { highlighted: [2] } }))!, "ribbon-1"), 0.45);

  // The node group dims as a whole, so its bar and its name never disagree.
  const nodeOpacity = (s: typeof plain, i: number) => childrenOf(find(s.nodes, "nodes")).find((n) => n.id === `node-${i}`)?.opacity;
  assert.equal(nodeOpacity(plain, 2), 1);
  assert.equal(nodeOpacity(hovered, 2), 0.4);
  assert.deepEqual(
    childrenOf(find(plain.nodes, "nodes")).map((n) => n.id),
    childrenOf(find(hovered.nodes, "nodes")).map((n) => n.id),
  );
});

test("a name reads outward from its bar, and goes through the ONE text engine", () => {
  const scene = compileFlowScene(input(CHAIN))!;
  const parsed = parseFlow(CHAIN)!;
  const placed = flowLayout(parsed, flowLayers(parsed), W, H)!;
  childrenOf(find(scene.nodes, "nodes")).forEach((g, i) => {
    const name = childrenOf(g).find((n) => n.kind === "text")!;
    assert.equal(name.kind, "text");
    if (name.kind !== "text") return;
    assert.ok(name.layout.digest.length > 0, "a real TextLayoutPlan");
    const b = placed.boxes[i]!;
    // Left of centre the name starts to the bar's right; right of centre it ENDS to the bar's left, so
    // it can never run off the edge of the box.
    if (b.x < W / 2) assert.ok(Math.abs(name.origin.x - (b.x + NODE_W + 4)) < 1e-9);
    else assert.ok(Math.abs(name.origin.x + name.layout.width - (b.x - 4)) < 1e-9);
    const first = name.layout.lines[0]!;
    const centre = name.origin.y + first.baseline + (first.descent - first.ascent) / 2;
    assert.ok(Math.abs(centre - (b.y + b.h / 2)) < 1e-9, "centred on the bar");
  });
});

test("the natural height grows with the busiest column and stops at a phone-sized bound", () => {
  const two = flowLayers(parseFlow(CHAIN)!);
  assert.equal(flowNaturalHeight(two), Math.max(200, Math.min(80 + 1 * 46, 460)));
  const wide = parseFlow({
    nodes: Array.from({ length: 12 }, (_, i) => `n${i}`),
    links: Array.from({ length: 11 }, (_, i) => ({ from: "n0", to: `n${i + 1}` })),
  })!;
  assert.equal(flowNaturalHeight(flowLayers(wide)), 460, "bounded, so a long fan cannot run off a phone");
});

test("a box too small to place anything in returns null rather than negative bars", () => {
  const parsed = parseFlow(CHAIN)!;
  const layers = flowLayers(parsed);
  assert.equal(flowLayout(parsed, layers, W, 20), null, "no room between the 10px paddings");
  assert.equal(flowLayout(parsed, layers, 12, H), null, "narrower than one node");
  assert.equal(compileFlowScene(input(CHAIN, { extent: { width: W, height: 0 } })), null);
});

test("an unreadable palette token THROWS instead of drawing the wrong colour", () => {
  assert.throws(
    () => compileFlowScene(input(CHAIN, { palette: { ...DEFAULT_LENS_PALETTE, textSoft: "rgb(" } })),
    /textSoft/,
  );
});
