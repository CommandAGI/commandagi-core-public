// The graph lens as a scene. The encoding is the contract here — a glyph per kind, a dash per store, a
// line style per relation family, colour only for verification — so what is asserted is that every
// distinction the legend PROMISES a reader is actually distinguishable in the scene, plus the two
// things a compiler owes its caller: null for unreadable data, and a throw for an unreadable palette.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { Scene2D, SceneNode } from "@commandagi/2d-core/2d/scene";
import { pathBounds } from "@commandagi/2d-core/2d/geometry";
import {
  compileGraphScene,
  edgeStrokeStyle,
  glyphFor,
  glyphPath,
  nodeRadius,
  parseCamera,
  parseGraph,
  parsePins,
  shadeFor,
} from "./graph.js";
import { layoutGraph, positionsOf } from "./graph-layout.js";
import { DEFAULT_LENS_PALETTE, type LensCompileInput, type LensPalette } from "./contract.js";

const W = 600;
const H = 400;

/** Pinning every node is how a caller says "these are the coordinates" — and it is what makes a scene
 *  test assert about the DRAWING rather than about where a simulation happened to land. */
const pins = (at: Record<string, [number, number]>) => new Map(Object.entries(at).map(([k, v]) => [k, { x: v[0], y: v[1] }]));

const input = (data: unknown, extra: Partial<LensCompileInput> = {}): LensCompileInput => ({
  data,
  extent: { width: W, height: H },
  palette: DEFAULT_LENS_PALETTE,
  ...extra,
});

const TWO = {
  nodes: [
    { id: "a", store: "memory", kind: "fact", label: "alpha" },
    { id: "b", store: "memory", kind: "object", label: "beta" },
  ],
  edges: [{ id: "e", store: "memory", kind: "relates-to", family: "semantic", from: "a", to: "b" }],
};
const AT = pins({ a: [-100, 0], b: [100, 0] });

const childrenOf = (n: SceneNode | undefined): SceneNode[] => (n?.kind === "group" ? n.children : []);
const find = (nodes: readonly SceneNode[], id: string) => nodes.find((n) => n.id === id);
/** The camera group is the root; everything a test wants is one level under it. */
const layer = (scene: Scene2D, which: "edges" | "nodes") => childrenOf(find(childrenOf(scene.nodes[0]), which));
const all = (n: SceneNode): SceneNode[] => (n.kind === "group" ? [n, ...n.children.flatMap(all)] : [n]);

/** Where each glyph actually sits, read back out of its path — the drawing's own answer to "where is
 *  this node", rather than a coordinate the compiler was asked to echo. */
const glyphCentres = (scene: Scene2D) =>
  layer(scene, "nodes").map((n, i) => {
    const glyph = find(childrenOf(n), `node-${i}-glyph`)!;
    const b = pathBounds(glyph.kind === "path" ? glyph.path : { subpaths: [] })!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });

const compile = (data: unknown, extra: Partial<LensCompileInput> = {}) =>
  compileGraphScene(input(data, { spec: { pins: AT }, ...extra }))!;

test("unreadable data is null, which is not the same answer as an empty graph", () => {
  for (const bad of [null, undefined, 42, "graph", [], { edges: [] }, { nodes: "no" }]) {
    assert.equal(compileGraphScene(input(bad)), null, `${JSON.stringify(bad)} is unreadable`);
  }
  // An empty graph is a DOCUMENT, and a correct picture of it is an empty canvas.
  const empty = compileGraphScene(input({ nodes: [], edges: [] }));
  assert.ok(empty, "an empty graph still compiles");
  assert.deepEqual(layer(empty!, "nodes"), []);
  assert.deepEqual(layer(empty!, "edges"), []);
  // A degenerate box has nothing to draw into.
  assert.equal(compileGraphScene(input(TWO, { extent: { width: 0, height: H } })), null);
});

test("parsing stays as permissive as the renderer it replaces", () => {
  // Everything but the id is optional, because a saved `.vizx` may carry any subset.
  const bare = parseGraph({ nodes: [{ id: "x" }], edges: [{ from: "x", to: "y" }] })!;
  assert.deepEqual(bare.nodes[0], {
    id: "x",
    label: "x",
    kind: "",
    store: undefined,
    modality: undefined,
    activation: undefined,
    confidence: undefined,
    verification: undefined,
    summaryCount: undefined,
  });
  // A label defaults to the id; an unknown kind and an unknown family are VALID, per the ontology's
  // open-string rule, and fall back to a circle and a solid line rather than being rejected.
  assert.equal(glyphFor("a-kind-invented-tomorrow"), "circle");
  assert.equal(parseGraph({ nodes: [], edges: [{ from: "a", to: "b" }] })!.edges[0]!.family, "other");

  // Verification lives on the node in the reliability contract and inside `assurance` in the older
  // shape. Both are in saved documents, so both are read.
  const older = parseGraph({ nodes: [{ id: "x", assurance: { verification: "contested", confidence: 0.5 } }] })!;
  assert.equal(older.nodes[0]!.verification, "contested");
  assert.equal(older.nodes[0]!.confidence, 0.5);
  assert.equal(parseGraph({ nodes: [{ id: "x", verification: "refuted" }] })!.nodes[0]!.verification, "refuted");

  // Junk entries are dropped rather than taking the whole view down with them, and a duplicate id is
  // one node — the renderer's position map always collapsed it.
  const messy = parseGraph({
    nodes: [{ id: "a" }, null, "a string", { label: "no id" }, { id: "a", label: "dupe" }],
    edges: [{ from: "a" }, { to: "a" }, null, { from: "a", to: "a" }],
  })!;
  assert.deepEqual(messy.nodes.map((n) => n.id), ["a"]);
  assert.deepEqual(messy.edges, [{ from: "a", to: "a", family: "other", weight: undefined, label: undefined }]);

  // A view with no `edges` key at all is a legitimate isolated neighbourhood; the renderer threw on it.
  assert.deepEqual(parseGraph({ nodes: [{ id: "a" }] })!.edges, []);
});

test("a node's KIND picks its glyph and its MODALITY picks its fill — two independent channels", () => {
  // The legend promises a reader that shape means kind. Every glyph in the vocabulary must therefore be
  // a geometrically distinct path, not two names for the same circle.
  const shapes = new Set(
    (["circle", "square", "rounded", "diamond", "triangle", "hexagon", "pentagon"] as const).map((gl) =>
      JSON.stringify(glyphPath(gl, 0, 0, 10)),
    ),
  );
  assert.equal(shapes.size, 7, "seven glyphs, seven distinct paths");
  assert.equal(glyphFor("action"), "square");
  assert.equal(glyphFor("event"), "diamond");
  assert.equal(glyphFor("task"), "triangle");

  // Fill darkness is a ramp over modality: visual reads heaviest (closest to pixels), abstract lightest.
  assert.ok(shadeFor("visual") > shadeFor("semantic"));
  assert.ok(shadeFor("semantic") > shadeFor("abstract"));
  assert.equal(shadeFor(undefined), shadeFor("a-modality-invented-tomorrow"), "unknown falls to neutral");

  const scene = compile({
    nodes: [
      { id: "a", kind: "fact", modality: "visual", label: "a" },
      { id: "b", kind: "fact", modality: "abstract", label: "b" },
    ],
    edges: [],
  }, { spec: { pins: pins({ a: [0, 0], b: [50, 0] }) } });
  const fills = layer(scene, "nodes").map((n) => {
    const glyph = find(childrenOf(n), `${n.id}-glyph`);
    return glyph?.kind === "path" ? JSON.stringify(glyph.fill) : null;
  });
  assert.notEqual(fills[0], fills[1], "two modalities are two shades");
});

test("a node's STORE picks its ring, and every store is distinguishable from every other", () => {
  const stores = ["memory", "perception", "action", "artifact", "dataflow"];
  const scene = compile({
    nodes: stores.map((store, i) => ({ id: store, store, kind: "fact", label: store })),
    edges: [],
  }, { spec: { pins: pins(Object.fromEntries(stores.map((s, i) => [s, [i * 60, 0] as [number, number]]))) } });

  const rings = layer(scene, "nodes").map((n) => {
    const parts = childrenOf(n);
    const glyph = find(parts, `${n.id}-glyph`);
    const stroke = glyph?.kind === "path" ? glyph.stroke : undefined;
    // The action store's second, concentric outline is the "double ring".
    const second = parts.some((p) => p.id.endsWith("-ring2"));
    return { dash: stroke?.dash, width: stroke?.width, second };
  });
  const [memory, perception, action, artifact, dataflow] = rings;
  assert.equal(memory!.dash, undefined, "memory is a solid ring");
  assert.deepEqual(perception!.dash, [3, 3], "perception is finely dashed");
  assert.deepEqual(artifact!.dash, [1.5, 2.5], "artifact is dotted…");
  assert.ok(artifact!.width! > perception!.width!, "…and thicker, so it reads as a resource frame");
  assert.deepEqual(dataflow!.dash, [6, 3], "dataflow is long-dashed — a wire");
  assert.equal(action!.second, true, "action is a double ring");
  assert.equal(memory!.second, false);
  assert.equal(new Set(rings.map((r) => `${r.dash}|${r.second}`)).size, 5, "all five stores are distinct");
});

test("VERIFICATION is the only colour on a node, and it is on the ring", () => {
  const tinted = (verification: string | undefined) => {
    const scene = compile({ nodes: [{ id: "a", kind: "fact", label: "a", verification }], edges: [] }, {
      spec: { pins: pins({ a: [0, 0] }) },
    });
    const glyph = find(childrenOf(layer(scene, "nodes")[0]!), "node-0-glyph");
    return glyph?.kind === "path" ? JSON.stringify(glyph.stroke?.paint) : null;
  };
  const neutral = tinted(undefined);
  assert.equal(tinted("unverified"), neutral, "an unverified node is not tinted");
  assert.notEqual(tinted("corroborated"), neutral);
  assert.notEqual(tinted("contested"), neutral);
  assert.notEqual(tinted("refuted"), neutral);
  assert.equal(new Set([tinted("corroborated"), tinted("contested"), tinted("refuted")]).size, 3);
});

test("a relation FAMILY picks its line style, and the directed families get an arrowhead", () => {
  // Every style the legend lists must be visibly different: a dash pattern, a width, or both.
  const styles = (["solid", "dashed", "dotted", "thick", "dashdot", "longdash"] as const).map(edgeStrokeStyle);
  assert.equal(new Set(styles.map((s) => JSON.stringify(s))).size, 6);
  // "double" is not a dash — it is a second, parallel rail, so its stroke matches "solid" by design.
  assert.deepEqual(edgeStrokeStyle("double"), edgeStrokeStyle("solid"));

  const edge = (family: string) => {
    const scene = compile({
      nodes: [{ id: "a", kind: "fact", label: "a" }, { id: "b", kind: "fact", label: "b" }],
      edges: [{ from: "a", to: "b", family }],
    });
    return childrenOf(layer(scene, "edges")[0]).map((c) => c.id);
  };
  assert.deepEqual(edge("inferential").filter((id) => id.endsWith("-rail")), ["edge-0-rail"], "double = two rails");
  assert.deepEqual(edge("semantic").filter((id) => id.endsWith("-rail")), [], "a dashed family has one line");
  // Semantic and spatial relations are symmetric; the rest point.
  assert.ok(edge("temporal").includes("edge-0-arrow"));
  assert.ok(edge("compositional").includes("edge-0-arrow"));
  assert.ok(!edge("semantic").includes("edge-0-arrow"));
  assert.ok(!edge("spatial").includes("edge-0-arrow"));
});

test("an edge stops at the glyph OUTLINE, so an arrowhead lands on it rather than under it", () => {
  const scene = compile(TWO);
  const line = find(childrenOf(layer(scene, "edges")[0]), "edge-0-line");
  assert.equal(line?.kind, "path");
  const sub = line!.kind === "path" ? line!.path.subpaths[0]! : null;
  const r = nodeRadius({ id: "a", label: "a", kind: "fact" });
  // The pinned nodes are 200px apart on the x axis, so the line runs from −100+r to 100−r exactly.
  assert.ok(Math.abs(sub!.start.x - (-100 + r)) < 1e-9, `starts at the outline: ${sub!.start.x}`);
  assert.ok(Math.abs((sub!.segments[0]!.to as { x: number }).x - (100 - r)) < 1e-9);
});

test("an edge naming a node the view does not contain draws nothing", () => {
  const scene = compile({
    nodes: [{ id: "a", kind: "fact", label: "a" }],
    edges: [{ from: "a", to: "ghost", family: "semantic" }],
  }, { spec: { pins: pins({ a: [0, 0] }) } });
  assert.deepEqual(layer(scene, "edges"), [], "a slice is cut somewhere; that is not an error");
  assert.equal(layer(scene, "nodes").length, 1);
});

test("SELECTION lights the node, its incident edges and its one-hop neighbours, and dims the rest", () => {
  const data = {
    nodes: ["a", "b", "c"].map((id) => ({ id, kind: "fact", label: id, store: "memory" })),
    edges: [{ from: "a", to: "b", family: "semantic" }, { from: "b", to: "c", family: "semantic" }],
  };
  const at = { spec: { pins: pins({ a: [-100, 0], b: [0, 0], c: [100, 0] }) } };
  const none = compile(data, at);
  // With nothing selected every node is fully lit — a thumbnail is the no-selection frame.
  assert.deepEqual(layer(none, "nodes").map((n) => n.opacity), [1, 1, 1]);

  const sel = compile(data, { ...at, interaction: { hover: 0 } });
  const [a, b, c] = layer(sel, "nodes");
  assert.equal(a!.opacity, 1, "the selection is lit");
  assert.equal(b!.opacity, 1, "so is its one-hop neighbour");
  assert.ok(c!.opacity! < 0.2, "and everything else recedes");
  // Incident edges keep their weight-derived opacity; the far edge is dimmed to near nothing.
  const [ab, bc] = layer(sel, "edges");
  assert.ok(ab!.opacity! > bc!.opacity!);
  assert.equal(bc!.opacity, 0.06);
  // The selected node is drawn heavier — a thicker ring in the accent, not a colour change.
  const ringOf = (n: SceneNode) => {
    const glyph = find(childrenOf(n), `${n.id}-glyph`);
    return glyph?.kind === "path" ? glyph.stroke : undefined;
  };
  assert.ok(ringOf(a!)!.width > ringOf(c!)!.width);
  assert.notDeepEqual(ringOf(a!)!.paint, ringOf(c!)!.paint);

  // An out-of-range hover selects nothing rather than throwing.
  assert.deepEqual(compile(data, { ...at, interaction: { hover: 99 } }).nodes, none.nodes);
});

test("labels thin out under a selection, and are capped at 28 characters", () => {
  const long = "a-node-label-far-longer-than-the-cap-allows";
  const scene = compile({ nodes: [{ id: "a", kind: "fact", label: long }], edges: [] }, {
    spec: { pins: pins({ a: [0, 0] }) },
  });
  const text = find(childrenOf(layer(scene, "nodes")[0]!), "node-0-label");
  assert.equal(text?.kind, "text");
  // The cap is a CONTENT rule (27 characters plus an ellipsis), the same on every backend — not a pixel
  // measurement, which would put a different number of words on a thumbnail than on a screen.
  const drawn = text!.kind === "text" ? text!.layout.plainText : "";
  assert.equal(drawn, long.slice(0, 27) + "…");

  // The rule, restated: with NO selection every node is named; with one, only the selection itself and
  // the SALIENT members of its neighbourhood are — which is what keeps a three-hundred-node view from
  // becoming a wall of overlapping text the moment someone clicks.
  const at = { spec: { pins: pins({ a: [0, 0], b: [80, 0] }) } };
  const labelled = (s: Scene2D, i: number) => childrenOf(layer(s, "nodes")[i]!).some((n) => n.kind === "text");
  const two = (bump: number | undefined, joined: boolean) => ({
    nodes: [{ id: "a", kind: "fact", label: "a" }, { id: "b", kind: "fact", label: "b", activation: bump }],
    edges: joined ? [{ from: "a", to: "b", family: "semantic" }] : [],
  });

  assert.equal(labelled(compile(two(undefined, true), at), 1), true, "with no selection every node is named");
  // Selected `a`: `b` is its neighbour, so it is lit — but an ordinary-sized neighbour still drops its
  // label, and a salient one keeps it. `r > 9` is the threshold, and activation is what buys it.
  assert.ok(nodeRadius({ id: "b", label: "b", kind: "fact" }) <= 9);
  assert.ok(nodeRadius({ id: "b", label: "b", kind: "fact", activation: 3 }) > 9);
  const sel = { ...at, interaction: { hover: 0 } };
  assert.equal(labelled(compile(two(undefined, true), sel), 0), true, "the selection is always named");
  assert.equal(labelled(compile(two(undefined, true), sel), 1), false, "a small neighbour is not");
  assert.equal(labelled(compile(two(3, true), sel), 1), true, "a salient neighbour is");
  // A node that is not in the neighbourhood at all is never named, however salient it is.
  assert.equal(labelled(compile(two(3, false), sel), 1), false);
});

test("a compaction rollup carries a badge, so a summarized view never implies deletion", () => {
  const badged = (summary: unknown) => {
    const scene = compile({ nodes: [{ id: "a", kind: "fact", label: "a", summary }], edges: [] }, {
      spec: { pins: pins({ a: [0, 0] }) },
    });
    return childrenOf(layer(scene, "nodes")[0]!).some((n) => n.id === "node-0-badge");
  };
  assert.equal(badged({ count: 12 }), true);
  assert.equal(badged({ count: 1 }), false, "a node standing only for itself is not a rollup");
  assert.equal(badged(undefined), false);
});

test("the CAMERA is a transform on the root group, not baked into every coordinate", () => {
  const far = compileGraphScene(input(TWO, { spec: { pins: AT, camera: { x: 30, y: -12, scale: 2 } } }))!;
  assert.deepEqual(far.nodes[0]!.transform, [2, 0, 0, 2, 30, -12]);
  // Panning changes six numbers and NOTHING else — every path below is identical, which is what makes a
  // pan cheap and lets a hit test invert one matrix rather than search transformed geometry.
  const home = compile(TWO);
  const strip = (s: Scene2D) => JSON.stringify(all(s.nodes[0]!).map((n) => (n.kind === "path" ? n.path : n.kind)));
  assert.equal(strip(far), strip(home));
  assert.deepEqual(parseCamera(undefined), { x: 0, y: 0, scale: 1 });
  assert.deepEqual(parseCamera({ x: 1, y: 2, scale: 0 }), { x: 1, y: 2, scale: 1 }, "a zero scale is not a camera");
});

test("pins arrive as a Map or as a record, and the scene honours them exactly", () => {
  assert.deepEqual(parsePins({ a: [1, 2], b: { x: 3, y: 4 } }), new Map([["a", { x: 1, y: 2 }], ["b", { x: 3, y: 4 }]]));
  assert.equal(parsePins({ a: ["x", "y"] }), undefined, "a pin that is not a point is not a pin");
  assert.equal(parsePins(undefined), undefined);
  assert.deepEqual(parsePins(new Map([["a", { x: 9, y: 9 }]])), new Map([["a", { x: 9, y: 9 }]]));

  // With every node pinned the picture is fully determined by the document + the pins, which is the
  // property the whole migration rests on: the same coordinates, headlessly, as on screen.
  assert.deepEqual(glyphCentres(compile(TWO)), [{ x: -100, y: 0 }, { x: 100, y: 0 }]);
});

test("with no pins the scene uses the settled layout — the headless path", () => {
  const scene = compileGraphScene(input(TWO))!;
  const settled = positionsOf(layoutGraph(parseGraph(TWO)!));
  assert.deepEqual(glyphCentres(scene), [settled.get("a"), settled.get("b")]);
  // …and a second compile of the same document lands in exactly the same place, which is the whole
  // claim: a thumbnail rendered on a worker and the canvas a viewer is looking at are one picture.
  assert.equal(JSON.stringify(compileGraphScene(input(TWO))), JSON.stringify(scene));
  // A different `ticks` is a different but equally reproducible picture.
  assert.notEqual(JSON.stringify(compileGraphScene(input(TWO, { spec: { ticks: 5 } }))), JSON.stringify(scene));
  assert.equal(
    JSON.stringify(compileGraphScene(input(TWO, { spec: { ticks: 5 } }))),
    JSON.stringify(compileGraphScene(input(TWO, { spec: { ticks: 5 } }))),
  );
});

test("an unreadable palette token THROWS rather than painting a colour nobody chose", () => {
  const broken = { ...DEFAULT_LENS_PALETTE, lineStrong: "not-a-colour" } as LensPalette;
  assert.throws(() => compileGraphScene(input(TWO, { spec: { pins: AT }, palette: broken })), /lineStrong/);
  // A MISSING token fails the same way an unreadable one does, and only for a graph that uses it — a
  // palette is data from a caller, and a hole in it is not a licence to pick a colour. `warn` is the
  // useful case: `LensPalette` requires it, but the type is a contract with JavaScript callers too.
  const noWarn = { ...DEFAULT_LENS_PALETTE, warn: undefined } as unknown as LensPalette;
  assert.ok(compileGraphScene(input(TWO, { spec: { pins: AT }, palette: noWarn })));
  const contested = { nodes: [{ id: "a", kind: "fact", label: "a", verification: "contested" }], edges: [] };
  assert.throws(
    () => compileGraphScene(input(contested, { spec: { pins: pins({ a: [0, 0] }) }, palette: noWarn })),
    /warn/,
  );
});

test("every scene node id is unique, which is what selection and caching key on", () => {
  const scene = compile({
    nodes: [
      { id: "a", kind: "fact", label: "a", store: "action", summary: { count: 3 } },
      { id: "b", kind: "object", label: "b", store: "perception" },
    ],
    edges: [{ from: "a", to: "b", family: "inferential" }, { from: "b", to: "a", family: "temporal" }],
  }, { spec: { pins: pins({ a: [-60, 0], b: [60, 0] }) } });
  const ids = all(scene.nodes[0]!).map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, ids.join(", "));
  // Two nodes whose document ids collide as scene ids would silently merge, so the scene is indexed by
  // POSITION and carries the document id as provenance instead.
  assert.deepEqual(layer(scene, "nodes").map((n) => n.source?.node), ["a", "b"]);
});
