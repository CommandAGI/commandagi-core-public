// The treemap lens as a scene. Tiles are asserted against the TREEMAP'S OWN definition — area is
// proportional to value, siblings exactly partition their parent's box, and a parent's value is what
// its children add up to — restated here rather than read off the compiler's output.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import {
  compileTreemapScene,
  fmtTreemapValue,
  nodeValue,
  parseTree,
  squarify,
  treemapHeight,
  treemapLayout,
} from "./treemap.js";
import { DEFAULT_LENS_PALETTE, type LensCompileInput } from "./contract.js";

const W = 480;
const H = treemapHeight(W);
const TREE = {
  name: "root",
  children: [
    { name: "alpha", value: 50 },
    { name: "beta", value: 30 },
    { name: "gamma", value: 20 },
  ],
};

const input = (data: unknown, extra: Partial<LensCompileInput> = {}): LensCompileInput => ({
  data,
  extent: { width: W, height: H },
  palette: DEFAULT_LENS_PALETTE,
  ...extra,
});

const childrenOf = (n: SceneNode | undefined): SceneNode[] => (n?.kind === "group" ? n.children : []);

test("every alias a saved document may use is still read", () => {
  // The magnitude is value/size/magnitude/weight/count…
  for (const key of ["value", "size", "magnitude", "weight", "count"]) {
    assert.equal(parseTree({ name: "n", [key]: 7 })!.value, 7);
  }
  // …the name is name/label/id, defaulting to the position…
  assert.equal(parseTree({ label: "L", value: 1 })!.name, "L");
  assert.equal(parseTree({ id: "I", value: 1 })!.name, "I");
  assert.equal(parseTree({ value: 1 })!.name, "0");
  // …and the nesting is children/items/nodes.
  for (const key of ["children", "items", "nodes"]) {
    assert.deepEqual(parseTree({ name: "r", [key]: [{ name: "c", value: 2 }] })!.children!.map((c) => c.name), ["c"]);
  }

  // A bare number is a leaf; a bare ARRAY at the top is an unnamed container of children.
  const bare = parseTree([3, 4])!;
  assert.equal(bare.name, "");
  assert.deepEqual(bare.children!.map((c) => [c.name, c.value]), [["0", 3], ["1", 4]]);

  // A negative magnitude has no area, so it is clamped rather than inverting a tile.
  assert.equal(parseTree({ name: "n", value: -5 })!.value, 0);
  assert.equal(parseTree({ name: "n", value: "nope" })!.value, 0);
  assert.equal(parseTree(null), null);
  assert.equal(parseTree([]), null);
});

test("a parent's magnitude is what its children add up to, not what it claims", () => {
  // A declared parent value never overrides the sum: the picture would stop being additive, and a tile
  // would no longer be the union of the tiles inside it.
  assert.equal(nodeValue({ name: "r", value: 999, children: [{ name: "a", value: 2 }, { name: "b", value: 3 }] }), 5);
  assert.equal(nodeValue({ name: "leaf", value: 4 }), 4);
  // …and it recurses, so a deep tree still totals.
  assert.equal(
    nodeValue({ name: "r", value: 0, children: [{ name: "a", value: 0, children: [{ name: "x", value: 6 }] }] }),
    6,
  );
});

test("squarify partitions the box EXACTLY, in proportion to value", () => {
  const values = [50, 30, 20];
  const rects = squarify(values, 0, 0, 200, 100);
  assert.equal(rects.length, 3);
  const boxArea = 200 * 100;
  const total = values.reduce((a, b) => a + b, 0);
  let covered = 0;
  for (const r of rects) {
    // Area is the value's share of the box — the treemap's entire claim, stated directly.
    assert.ok(Math.abs(r.w * r.h - (values[r.i]! / total) * boxArea) < 1e-6, `area ${r.i}`);
    assert.ok(r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.w <= 200 + 1e-9 && r.y + r.h <= 100 + 1e-9, "inside");
    covered += r.w * r.h;
  }
  assert.ok(Math.abs(covered - boxArea) < 1e-6, "and the tiles leave no gap");

  // Tiles come out near-square, which is the point of squarifying rather than slicing.
  for (const r of rects) assert.ok(Math.max(r.w / r.h, r.h / r.w) < 4, `aspect ${r.i}: ${r.w}×${r.h}`);
  const sliced = [{ x: 0, w: (50 / 100) * 200 }];
  assert.ok(sliced[0]!.w / 100 > 0.9, "a naive slice would be a 100-tall sliver, which is what we avoid");

  // Degenerate inputs: nothing to lay out, and no box to lay it out in.
  assert.deepEqual(squarify([], 0, 0, 100, 100), []);
  assert.deepEqual(squarify([0, 0], 0, 0, 100, 100), []);
  assert.deepEqual(squarify([1], 0, 0, 0, 100), []);
  // A zero-value sibling gets no tile at all rather than a degenerate one.
  assert.deepEqual(squarify([1, 0], 0, 0, 100, 100).map((r) => r.i), [0]);
});

test("a synthetic root gives its whole box to its children; a named root keeps a tile", () => {
  const bare = treemapLayout(parseTree([3, 1])!, 100, 100)!;
  assert.equal(bare.length, 2, "no tile for the container that was never in the document");
  assert.ok(Math.abs(bare.reduce((a, t) => a + t.w * t.h, 0) - 10000) < 1e-6);

  const named = treemapLayout(parseTree(TREE)!, 100, 100)!;
  assert.equal(named[0]!.name, "root");
  assert.deepEqual([named[0]!.x, named[0]!.y, named[0]!.w, named[0]!.h], [0, 0, 100, 100]);
  assert.equal(named[0]!.leaf, false);
  // Children are inset under a header, so the parent's own name has somewhere to sit.
  assert.deepEqual(named.slice(1).map((t) => t.name), ["alpha", "beta", "gamma"]);
  for (const t of named.slice(1)) assert.ok(t.y >= 14, "below the header");
});

test("a tree with no magnitude is unreadable data, not an empty treemap", () => {
  assert.equal(treemapLayout(parseTree({ name: "r", value: 0 })!, W, H), null);
  assert.equal(treemapLayout(parseTree([0, 0])!, W, H), null);
  assert.equal(compileTreemapScene(input({ name: "r", value: 0 })), null);
  assert.equal(compileTreemapScene(input(TREE, { extent: { width: 0, height: H } })), null);
  assert.equal(compileTreemapScene(input(TREE, { extent: { width: W, height: 0 } })), null);
  // A single leaf is a legitimate treemap: one tile, the whole box.
  const one = treemapLayout(parseTree({ name: "only", value: 1 })!, 100, 50)!;
  assert.deepEqual([one.length, one[0]!.w, one[0]!.h], [1, 100, 50]);
});

test("depth is the encoding, and its opacity is a LEGAL alpha at every depth", () => {
  const deep = {
    name: "r",
    children: [{ name: "a", children: [{ name: "b", children: [{ name: "c", value: 1 }] }] }],
  };
  const scene = compileTreemapScene({
    data: deep,
    extent: { width: 400, height: 400 },
    palette: DEFAULT_LENS_PALETTE,
  })!;
  const alphas = scene.nodes.map((g) => {
    const tile = childrenOf(g)[0]!;
    return tile.kind === "path" && tile.fill?.kind === "solid" ? tile.fill.color[3] : NaN;
  });
  assert.ok(alphas.length >= 3);
  for (let i = 1; i < alphas.length; i++) assert.ok(alphas[i]! >= alphas[i - 1]!, "deeper is more inked");
  // The renderer could reach 1.03 and let SVG clamp it silently; a scene is never handed one.
  for (const a of alphas) assert.ok(a > 0 && a <= 1, `${a}`);
  const marked = compileTreemapScene({
    data: deep,
    extent: { width: 400, height: 400 },
    palette: DEFAULT_LENS_PALETTE,
    interaction: { highlighted: [0, 1, 2, 3] },
  })!;
  for (const g of marked.nodes) {
    const tile = childrenOf(g)[0]!;
    if (tile.kind === "path" && tile.fill?.kind === "solid") assert.ok(tile.fill.color[3]! <= 1);
  }
});

/** What a backend will actually draw: the glyphs the plan placed, not the block's source text. */
const rendered = (n: SceneNode): string =>
  n.kind !== "text"
    ? ""
    : n.layout.lines
        .map((l) => l.runs.map((r) => r.glyphs.map((g) => String.fromCodePoint(g.codepoint)).join("")).join(""))
        .join("");

test("a tile's name is ellipsized by MEASUREMENT, not by counting characters", () => {
  // The renderer estimated the fit as `floor(width / 6)` characters — a fixed 6px per glyph, which is
  // wrong in both directions for a proportional face. The layout engine measures real advances.
  const nameOf = (glyph: string) => {
    const data = { name: "x", children: [{ name: glyph.repeat(400), value: 1 }] };
    const scene = compileTreemapScene(input(data))!;
    // The child's tile is the second group; the first is the named root's own.
    const text = childrenOf(scene.nodes[1]).find((n) => n.kind === "text")!;
    assert.equal(text.kind, "text");
    const tile = treemapLayout(parseTree(data)!, W, H)![1]!;
    return { text, maxWidth: tile.w - 8 };
  };

  const wide = nameOf("a");
  const plan = wide.text.kind === "text" ? wide.text.layout : null!;
  assert.ok(rendered(wide.text).endsWith("…"), `truncated: ${JSON.stringify(rendered(wide.text))}`);
  assert.ok(plan.width <= wide.maxWidth + 1e-6, `${plan.width} fits ${wide.maxWidth}`);
  assert.ok(plan.width > wide.maxWidth * 0.9, "and it uses the room it has rather than stopping early");
  assert.ok(plan.digest.length > 0, "a real TextLayoutPlan, not a string and a font");
  assert.equal(plan.lines.length, 1, "one line — it is a tile label, not a paragraph");

  // Narrow glyphs get MORE of the name than wide ones at the same width, which a character count
  // cannot express and is the whole reason to measure.
  const narrow = rendered(nameOf("i").text).length;
  const broad = rendered(nameOf("W").text).length;
  assert.ok(narrow > broad, `${narrow} narrow glyphs vs ${broad} wide ones in the same tile`);
});

test("a tile too small for a name does not get one", () => {
  const many = { name: "r", children: Array.from({ length: 400 }, (_, i) => ({ name: `n${i}`, value: 1 })) };
  const scene = compileTreemapScene(input(many))!;
  const tiles = treemapLayout(parseTree(many)!, W, H)!;
  const labelled = scene.nodes.filter((g) => childrenOf(g).some((n) => n.kind === "text")).length;
  assert.equal(labelled, tiles.filter((t) => t.w > 44 && t.h > 16).length);
  assert.ok(labelled < tiles.length, "and most of them are too small to name");
});

test("hover and highlight are INPUTS: the same tiles, different values", () => {
  const plain = compileTreemapScene(input(TREE))!;
  const hovered = compileTreemapScene(input(TREE, { interaction: { hover: 1 } }))!;
  const alphaOf = (s: typeof plain, i: number) => {
    const tile = childrenOf(s.nodes[i])[0]!;
    return tile.kind === "path" && tile.fill?.kind === "solid" ? tile.fill.color[3] : NaN;
  };
  assert.ok(alphaOf(hovered, 1) > alphaOf(plain, 1), "the hovered tile lifts");
  assert.equal(alphaOf(hovered, 2), alphaOf(plain, 2), "and nothing else moves");
  assert.equal(plain.nodes.length, hovered.nodes.length);
  assert.equal(alphaOf(compileTreemapScene(input(TREE, { interaction: { highlighted: [2] } }))!, 2), alphaOf(hovered, 1));
});

test("magnitudes read the way a composition readout should", () => {
  assert.equal(fmtTreemapValue(1_500_000_000), "1.5B");
  assert.equal(fmtTreemapValue(2_400_000), "2.4M");
  assert.equal(fmtTreemapValue(1234), "1.2k");
  assert.equal(fmtTreemapValue(12), "12", "a count is not 12.00");
  assert.equal(fmtTreemapValue(1.5), "1.50");
});

test("an unreadable palette token THROWS instead of drawing the wrong colour", () => {
  assert.throws(
    () => compileTreemapScene(input(TREE, { palette: { ...DEFAULT_LENS_PALETTE, textStrong: "var(--x)" } })),
    /textStrong/,
  );
});
