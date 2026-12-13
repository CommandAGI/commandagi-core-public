// The chord lens as a scene. Geometry is asserted against the CHORD'S OWN definition — a node's arc is
// its share of the circle less the inter-group padding, and every ribbon foot lands on the inner ring —
// restated here from that rule rather than read off what the compiler emitted.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { rectOfSize, defaultDescriptor, withExtent, getSample } from "@commandagi/2d-core/image";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";
import { renderSceneToSurface } from "@commandagi/2d-core/2d/backends/reference";
import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import { chordLayout, chordRadius, compileChordScene, parseChord } from "./chord.js";
import { DEFAULT_LENS_PALETTE, type LensCompileInput } from "./contract.js";

const EXTENT = { width: 400, height: 400 };
const input = (data: unknown, extra: Partial<LensCompileInput> = {}): LensCompileInput => ({
  data,
  extent: EXTENT,
  palette: DEFAULT_LENS_PALETTE,
  ...extra,
});

/** A 3×3 flow with deliberately unequal row sums, so a proportional arc is distinguishable from an
 *  equal one — which an all-ones matrix could not tell apart. */
const M3 = [
  [0, 3, 1],
  [2, 0, 0],
  [1, 1, 0],
];

const childrenOf = (n: SceneNode | undefined): SceneNode[] => (n?.kind === "group" ? n.children : []);
const find = (nodes: readonly SceneNode[], id: string) => nodes.find((n) => n.id === id);

test("every alias a saved document may use is still read", () => {
  // This compiler REPLACES the renderer that accepted these, so narrowing what it reads would break
  // stored `.vizx` files rather than refactor them.
  assert.deepEqual(parseChord({ matrix: [[1]], labels: ["a"] }), { labels: ["a"], matrix: [[1]] });
  assert.deepEqual(parseChord({ values: [[1]], nodes: ["a"] }), { labels: ["a"], matrix: [[1]] });
  assert.deepEqual(parseChord({ flow: [[1]], names: ["a"] }), { labels: ["a"], matrix: [[1]] });

  // Labels may be objects carrying a `label`, and a missing name is its 1-based position.
  assert.deepEqual(parseChord({ matrix: [[0, 1], [1, 0]], labels: [{ label: "x" }] })!.labels, ["x", "2"]);
  assert.deepEqual(parseChord({ matrix: [[0, 1], [1, 0]] })!.labels, ["1", "2"]);

  // A flow cannot be negative and a non-number is not a flow: both become zero. (The square is sized
  // by the ROW count, so a 2-row grid is read as 2×2 whatever the rows' own lengths are.)
  assert.deepEqual(parseChord({ matrix: [[-5, "x"], [1, 2]] })!.matrix, [[0, 0], [1, 2]]);
  // A short row is padded to the square the lens promises.
  assert.deepEqual(parseChord({ matrix: [[1], [1]] })!.matrix, [[1, 0], [1, 0]]);

  // Unreadable data is NULL, not an empty chart — the caller shows its own "no data" state.
  assert.equal(parseChord(null), null);
  assert.equal(parseChord({ matrix: [] }), null);
  assert.equal(parseChord({ matrix: [1, 2] }), null, "rows must be arrays");
});

test("an arc is the node's share of the circle, less the padding — the layout's own definition", () => {
  const groups = chordLayout(M3)!;
  const rowSums = M3.map((r) => r.reduce((a, b) => a + b, 0));
  const total = rowSums.reduce((a, b) => a + b, 0);
  assert.deepEqual(rowSums, [4, 2, 2]);

  // Restated from the rule, not from the output: n gaps of `pad` are removed, the rest is shared out in
  // proportion, and the first arc starts at twelve o'clock.
  const pad = Math.min(0.06, (Math.PI * 2) / (3 * 8));
  const usable = Math.PI * 2 - pad * 3;
  let expectStart = -Math.PI / 2;
  groups.forEach((g, i) => {
    const span = (rowSums[i]! / total) * usable;
    assert.ok(Math.abs(g.start - expectStart) < 1e-12, `start ${i}`);
    assert.ok(Math.abs(g.end - g.start - span) < 1e-12, `span ${i}`);
    expectStart = g.end + pad;
  });
  // The arcs plus the gaps are exactly one turn.
  assert.ok(Math.abs(groups[2]!.end + pad - (-Math.PI / 2 + Math.PI * 2)) < 1e-12);

  // Sub-boundaries partition a node's arc in proportion to where its flow goes.
  const g0 = groups[0]!;
  assert.equal(g0.sub.length, 4);
  assert.ok(Math.abs(g0.sub[0]! - g0.start) < 1e-12);
  assert.ok(Math.abs(g0.sub[3]! - g0.end) < 1e-12);
  assert.ok(Math.abs(g0.sub[2]! - g0.sub[1]! - (g0.end - g0.start) * (3 / 4)) < 1e-12, "3 of 4 goes to node 1");
});

test("a matrix of all zeros has no circle to divide, and says so instead of dividing by zero", () => {
  assert.equal(chordLayout([[0, 0], [0, 0]]), null);
  assert.equal(compileChordScene(input({ matrix: [[0, 0], [0, 0]] })), null);
  // A single node with a self-flow still has a circle: it owns the whole ring.
  const one = chordLayout([[5]])!;
  assert.ok(one[0]!.end > one[0]!.start);
});

test("every ribbon foot lands on the inner ring, and both directions share ONE closed region", () => {
  const scene = compileChordScene(input({ matrix: M3 }))!;
  const R = chordRadius(EXTENT.width, EXTENT.height);
  const inner = R - 9; // ring width, from the lens's own geometry
  const ribbons = childrenOf(find(scene.nodes, "ribbons"));
  // 0↔1 and 0↔2 and 1↔2 all carry flow; a self-flow (the zero diagonal) never gets one.
  assert.deepEqual(ribbons.map((n) => n.id), ["ribbon-0-1", "ribbon-0-2", "ribbon-1-2"]);

  for (const r of ribbons) {
    assert.equal(r.kind, "path");
    if (r.kind !== "path") continue;
    const sp = r.path.subpaths[0]!;
    assert.equal(sp.closed, true, "a ribbon is one region, not two arcs and a gap");
    const pts = [sp.start, ...sp.segments.map((s) => s.to)];
    // Every ON-PATH point is either on the inner ring or is the closing return to the start.
    for (const p of pts) {
      const d = Math.hypot(p.x - EXTENT.width / 2, p.y - EXTENT.height / 2);
      assert.ok(d <= inner + 1e-6, `a ribbon left the ring: ${d} > ${inner}`);
    }
    const first = pts[0]!;
    assert.ok(Math.abs(Math.hypot(first.x - 200, first.y - 200) - inner) < 1e-9, "it starts ON the ring");
  }
});

test("a self-flow gets arc thickness and no ribbon, which is the encoding the lens documents", () => {
  const scene = compileChordScene(input({ matrix: [[5, 0], [0, 5]] }))!;
  assert.equal(find(scene.nodes, "ribbons"), undefined, "no pair exchanges anything");
  assert.equal(childrenOf(find(scene.nodes, "arcs")).length, 2);
});

test("an arc sweeps exactly its group's angles, at the ring's mid-radius", () => {
  const scene = compileChordScene(input({ matrix: M3 }))!;
  const groups = chordLayout(M3)!;
  const arcR = chordRadius(EXTENT.width, EXTENT.height) - 9 / 2;
  const arcs = childrenOf(find(scene.nodes, "arcs"));
  arcs.forEach((n, i) => {
    assert.equal(n.kind, "path");
    if (n.kind !== "path") return;
    const sp = n.path.subpaths[0]!;
    const g = groups[i]!;
    const want = (a: number) => ({ x: 200 + Math.cos(a) * arcR, y: 200 + Math.sin(a) * arcR });
    const start = want(g.start);
    const end = want(g.end);
    assert.ok(Math.abs(sp.start.x - start.x) < 1e-9 && Math.abs(sp.start.y - start.y) < 1e-9);
    const last = sp.segments[sp.segments.length - 1]!.to;
    assert.ok(Math.abs(last.x - end.x) < 1e-6 && Math.abs(last.y - end.y) < 1e-6);
    assert.equal(sp.closed, undefined, "an arc is a stroke, not a wedge");
    // The cubic approximation is split at quarter turns or better, which is the accuracy bound.
    const quarters = Math.max(1, Math.ceil((g.end - g.start) / (Math.PI / 2)));
    assert.equal(sp.segments.length, quarters);
  });
});

test("hover and highlight are INPUTS: a thumbnail and a hovered chord differ by a value", () => {
  const plain = compileChordScene(input({ matrix: M3 }))!;
  const hovered = compileChordScene(input({ matrix: M3 }, { interaction: { hover: 0 } }))!;
  const opacityOf = (scene: typeof plain, id: string) =>
    childrenOf(find(scene.nodes, "ribbons")).find((n) => n.id === id)?.opacity;

  // Node 0's ribbons stay lit; the one between 1 and 2 dims. Same node ids, same paths, one value.
  assert.equal(opacityOf(plain, "ribbon-1-2"), 0.24);
  assert.equal(opacityOf(hovered, "ribbon-1-2"), 0.05);
  assert.equal(opacityOf(hovered, "ribbon-0-1"), 0.24);
  assert.deepEqual(
    childrenOf(find(plain.nodes, "ribbons")).map((n) => n.id),
    childrenOf(find(hovered.nodes, "ribbons")).map((n) => n.id),
    "hover adds no nodes and removes none",
  );

  // An annotation highlight is the same mechanism, and it emphasises rather than merely lighting.
  const marked = compileChordScene(input({ matrix: M3 }, { interaction: { highlighted: [2] } }))!;
  assert.equal(opacityOf(marked, "ribbon-0-2"), 0.4);
  assert.equal(opacityOf(marked, "ribbon-0-1"), 0.08, "an unmarked ribbon recedes when something is marked");
});

test("names are dropped past the point where a ring can hold them", () => {
  const big = Array.from({ length: 41 }, (_, i) => Array.from({ length: 41 }, (_, j) => (i === j ? 0 : 1)));
  assert.equal(find(compileChordScene(input({ matrix: big }))!.nodes, "labels"), undefined);
  const small = Array.from({ length: 40 }, (_, i) => Array.from({ length: 40 }, (_, j) => (i === j ? 0 : 1)));
  assert.equal(childrenOf(find(compileChordScene(input({ matrix: small }))!.nodes, "labels")).length, 40);
});

test("a name is laid out by the ONE text engine and anchored away from the ring", () => {
  const scene = compileChordScene(input({ matrix: M3, labels: ["alpha", "beta", "gamma"] }))!;
  const labels = childrenOf(find(scene.nodes, "labels"));
  const groups = chordLayout(M3)!;
  const R = chordRadius(EXTENT.width, EXTENT.height);
  labels.forEach((n, i) => {
    assert.equal(n.kind, "text");
    if (n.kind !== "text") return;
    assert.ok(n.layout.digest.length > 0, "a real TextLayoutPlan, with an identity");
    const mid = (groups[i]!.start + groups[i]!.end) / 2;
    const anchor = { x: 200 + Math.cos(mid) * (R + 6), y: 200 + Math.sin(mid) * (R + 6) };
    // On the right of the circle the name reads outward from the anchor; on the left it ends there.
    if (Math.cos(mid) >= 0) assert.ok(Math.abs(n.origin.x - anchor.x) < 1e-9);
    else assert.ok(Math.abs(n.origin.x + n.layout.width - anchor.x) < 1e-9);
    // And it is vertically CENTRED on the anchor: the ink box straddles it.
    const first = n.layout.lines[0]!;
    const inkTop = n.origin.y + first.baseline - first.ascent;
    const inkBottom = n.origin.y + first.baseline + first.descent;
    assert.ok(inkTop < anchor.y && inkBottom > anchor.y, `${inkTop} .. ${inkBottom} does not straddle ${anchor.y}`);
    assert.ok(Math.abs((inkTop + inkBottom) / 2 - anchor.y) < 1e-9, "centred, not merely overlapping");
  });
});

test("a long name is clipped to a length the ring can hold", () => {
  const scene = compileChordScene(input({ matrix: [[0, 1], [1, 0]], labels: ["a-very-long-region-name", "b"] }))!;
  const first = childrenOf(find(scene.nodes, "labels"))[0]!;
  assert.equal(first.kind === "text" ? first.layout.plainText : "", "a-very-long-r…");
});

test("a box with no area returns null rather than a scene with an inverted ring", () => {
  assert.equal(compileChordScene(input({ matrix: M3 }, { extent: { width: 0, height: 400 } })), null);
  assert.equal(compileChordScene(input({ matrix: M3 }, { extent: { width: 400, height: 0 } })), null);
  // A box too small for the 46px label gutter still draws: the radius is floored, deliberately, rather
  // than inverting through zero.
  assert.ok(compileChordScene(input({ matrix: M3 }, { extent: { width: 40, height: 40 } })));
});

test("an unreadable palette token THROWS instead of drawing the wrong colour", () => {
  assert.throws(
    () => compileChordScene(input({ matrix: M3 }, { palette: { ...DEFAULT_LENS_PALETTE, accent: "var(--nope)" } })),
    /accent/,
  );
});

test("ONE description, two backends — the thumbnail path and the export path", () => {
  const scene = compileChordScene(input({ matrix: M3, labels: ["alpha", "beta", "gamma"] }))!;

  const { surface, report } = renderSceneToSurface(
    scene,
    {
      region: rectOfSize(EXTENT.width, EXTENT.height),
      scale: 1,
      target: withExtent(defaultDescriptor(0, 0), 0, 0),
      policy: DRAFT_POLICY,
    },
    { image: () => null },
  );
  assert.equal(surface!.descriptor.extent.width, EXTENT.width);
  assert.ok(report.deterministic, "a thumbnail that differs between runs is not a thumbnail");
  let inked = 0;
  for (let x = 0; x < EXTENT.width; x++)
    for (let y = 0; y < EXTENT.height; y++) if (getSample(surface!, x, y, [0, 0, 0, 0])[3]! > 0.5) inked++;
  assert.ok(inked > 1000, `the ring drew something (${inked} covered pixels)`);

  const { vector } = renderSceneToSvg(
    scene,
    {
      region: rectOfSize(EXTENT.width, EXTENT.height),
      scale: 1,
      target: withExtent(defaultDescriptor(0, 0), 0, 0),
      policy: DRAFT_POLICY,
    },
    { image: () => null },
  );
  assert.match(vector!, /<svg/);
  assert.match(vector!, /<path/, "the arcs and ribbons are vector, not a rasterized image");
  assert.match(vector!, /<text/, "and the names are real text an export can select");
  assert.match(vector!, /alpha/, "with the actual label content in it");
});
