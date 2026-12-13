// A DRAWING AS A STAGE GRAPH, over a real Draw op-graph built with the real document helpers.
//
// These assert the claims the bridge makes: that a page is ONE thing described as a placement and as its
// composited pixels; that whether a node is `planar` or `raster` is read off the DRAW REGISTRY and not off
// a list here; that a document's temporal fact is its PAGE COUNT and nothing more (Draw has no timeline,
// and this module does not invent one); that the two gates are two different questions; and — the refusal
// that matters most — that a drawing's plan has no solver stages and no fold, because nothing here is
// integrated and pages are not iterations.

import assert from "node:assert/strict";
import { test } from "node:test";

import { CODE_OP, GRAPH_INPUT_OP, evaluateGraph, type OpGraph } from "@commandagi/document/graph";
import {
  STAGE_REGISTRY,
  indexOfScale,
  ladderNameOf,
  sameLadder,
  stagePlan,
  type StageSignal,
} from "@commandagi/document/stage";
import {
  addPage,
  appendGroup,
  appendLayer,
  createDrawGraph,
  ellipseParams,
  rectParams,
  textParams,
  COMPOSITE_ID,
} from "./graph/document.js";
import { drawRegistry } from "./graph/ops.js";
import { DRAW_LAYERS, DRAW_MODE, DRAW_NODES, drawBundle, drawStage } from "./stage-graph.js";

// ── The fixture: a two-page deck — a rect + an ellipse grouped as a layer, and a text run ────────────

const W = 800;
const H = 600;

function deck(): { graph: OpGraph; ids: Record<string, string>; secondComposite: string } {
  let graph = createDrawGraph({ width: W, height: H, id: "deck" });
  const rect = appendLayer(graph, "rect", rectParams(10, 10, 100, 80));
  graph = rect.graph;
  const ellipse = appendLayer(graph, "ellipse", ellipseParams(200, 200, 40, 40));
  graph = ellipse.graph;
  // A user-facing LAYER is a `group` node feeding the composite — the substrate's `sequence` rung.
  const group = appendGroup(graph, [rect.id, ellipse.id], {
    name: "Shapes",
    opacity: 0.5,
    blend: "multiply",
  });
  graph = group.graph;
  const text = appendLayer(graph, "text", textParams("Hello", 20, 400));
  graph = text.graph;
  const page2 = addPage(graph, { name: "Page 2", width: 400, height: 300 });
  graph = page2.graph;
  const image = appendLayer(
    graph,
    "image",
    { x: 0, y: 0, w: 400, h: 300 },
    undefined,
    page2.compositeId,
  );
  graph = image.graph;
  return {
    graph,
    ids: { rect: rect.id, ellipse: ellipse.id, group: group.id, text: text.id, image: image.id },
    secondComposite: page2.compositeId,
  };
}

/** The value a graph-scope `code` node published, read straight off its `value` port. */
function signalOf(graph: OpGraph, nodeId: string): Record<string, number> {
  const out = evaluateGraph(graph, STAGE_REGISTRY, {}).outputs[nodeId]?.value as
    | StageSignal
    | undefined;
  assert.ok(out, `${nodeId} published nothing`);
  return out!.value as unknown as Record<string, number>;
}

// ── What the document actually carries ───────────────────────────────────────────────────────────────

test("a page is ONE thing described as its placement AND as its pixels", () => {
  const { graph, secondComposite } = deck();
  const bundle = drawBundle(graph);
  const page = bundle.members.find((m) => m.id === `page:${COMPOSITE_ID}`);
  assert.ok(page, "the first page is not on the wire");
  assert.equal(page!.layer, DRAW_LAYERS.page);
  assert.deepEqual(
    page!.representations.map((r) => `${r.level}·${r.kind}`),
    ["frame·raster", "shot·state"],
    "the sampled description is declared first so an unrouted bundle reports what producing it costs",
  );

  // The pixels are DERIVED from the composite node this document already holds — named, not acquired.
  const raster = page!.representations[0]!;
  assert.equal(raster.feature, COMPOSITE_ID);
  assert.equal(
    raster.asset,
    undefined,
    "a page's scene comes from the document, never from a library key",
  );
  assert.equal(raster.cost, W * H);
  // `appendLayer` wires each node straight into the composite and `appendGroup` adds the group beside
  // them, so the first page's composite has four bindings — the count is READ, not assumed.
  assert.deepEqual(raster.params, { lattice: "pixels", width: W, height: H, layers: 4 });

  // Pages may differ in size, and the second one's own numbers are its own.
  const second = bundle.members.find((m) => m.id === `page:${secondComposite}`)!;
  assert.equal(second.representations[0]!.cost, 400 * 300);
  assert.equal((second.representations[1]!.params as { index: number }).index, 1);

  // A LAYER is a member at a COARSER rung: an ordered arrangement whose opacity and blend govern what
  // sits on it, with the stratum sampled as its finer description of itself.
  const layer = bundle.members.find((m) => m.layer === DRAW_LAYERS.layer)!;
  assert.equal(layer.name, "Shapes");
  assert.deepEqual(
    layer.representations.map((r) => `${r.level}·${r.kind}`),
    ["frame·raster", "sequence·state"],
  );
  assert.deepEqual(layer.representations[1]!.params, {
    op: "group",
    opacity: 0.5,
    blend: "multiply",
    visible: true,
    locked: false,
    children: 2,
    page: COMPOSITE_ID,
  });

  assert.ok(indexOfScale("composition") < indexOfScale("sequence"));
  assert.ok(indexOfScale("sequence") < indexOfScale("shot"));
  assert.ok(indexOfScale("shot") < indexOfScale("frame"));
});

test("planar vs raster is read off the DRAW REGISTRY, never off a list in this module", () => {
  // The claim that keeps this bridge from falling behind the editor: a node's FORM is whatever its own
  // `OpDef` says it emits. Add an op to the registry and it is classified by the registry that defines it.
  const { graph, ids } = deck();
  const bundle = drawBundle(graph);
  const kindOf = (nodeId: string): string =>
    bundle.members.find((m) => m.id === `element:${nodeId}`)!.representations[0]!.kind;
  assert.equal(kindOf(ids.rect!), "planar", "a rect emits vector2d");
  assert.equal(kindOf(ids.text!), "planar", "so does a text run");
  assert.equal(kindOf(ids.image!), "raster", "an image emits raster2d");

  // …and it agrees with the registry, checked for EVERY op rather than for the three above.
  for (const def of drawRegistry.list()) {
    // The graph's own inputs, and code nodes (what their file declares), carry whatever they are given.
    if (def.type === GRAPH_INPUT_OP || def.type === CODE_OP) continue;
    const out = def.outputs[0]?.type;
    assert.ok(out === "vector2d" || out === "raster2d", `${def.type} emits ${String(out)}`);
  }

  // MUST-FAIL CONTROL: a node type the registry does not define gets NO description and is REPORTED.
  // Guessing one would be the single dishonest move available here.
  const alien: OpGraph = {
    ...graph,
    nodes: {
      ...graph.nodes,
      alien_0: { id: "alien_0", type: "not-an-op", inputs: {} },
    },
  };
  const report = drawStage(alien).report;
  assert.deepEqual(report.undescribed, ["alien_0"]);
  assert.deepEqual(
    report.detached,
    ["alien_0"],
    "and it reaches no page, which is also said out loud",
  );
  assert.equal(
    drawBundle(alien).members.some((m) => m.id.includes("alien")),
    false,
    "an undescribed node must not appear on the wire with an invented description",
  );
});

// ── Time as extent ───────────────────────────────────────────────────────────────────────────────────

test("a drawing's only temporal fact is its PAGE COUNT, derived in the document", () => {
  // Draw has no keyframes and no timeline as of today, so the media ladder's `frame` rung is reached
  // through PAGES: a deck played in order is a work with several instants, a single drawing is one. This
  // is the honest reading of "draw supports animation", and nothing here invents more than that.
  const { graph } = deck();
  const staged = drawStage(graph);
  const extent = signalOf(staged.graph, DRAW_NODES.extent);
  assert.equal(extent.frames, 2, "two pages — two instants");
  assert.equal(
    extent.samples,
    W * H + 400 * 300,
    "summed PER PAGE, so different sizes stay honest",
  );
  // Two derivations, and this is the test that makes them unable to drift apart.
  assert.equal(staged.report.frames, extent.frames);
  assert.equal(staged.report.samples, extent.samples);

  // A single-page document is the degenerate one-instant case, and says so rather than saying "no time".
  const single = drawStage(createDrawGraph({ width: 10, height: 10, id: "one" }));
  assert.equal(single.report.frames, 1);
  assert.equal(single.report.samples, 100);
});

// ── The two gates ────────────────────────────────────────────────────────────────────────────────────

test("GATE ONE decides what RUNS: the mode is an ASK, and the branch it passes over is switched off", () => {
  const { graph } = deck();
  const artwork = drawStage(graph);
  assert.equal(artwork.report.request, DRAW_MODE.artwork, "an open drawing is its vector document");
  assert.equal(artwork.report.sampleBudget, undefined, "no ceiling is stated, so none is invented");

  const plan = stagePlan(artwork.graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  const decision = plan.routing.find((r) => r.node === DRAW_NODES.pick)!;
  assert.equal(decision.picked, DRAW_MODE.artwork);
  assert.deepEqual(decision.off, [DRAW_NODES.raster], "the routing it did not take does not run");
  const tap = plan.outputs.find((o) => o.id === DRAW_NODES.viewport)!;
  assert.ok(
    tap.members
      .filter((m) => m.id.startsWith("page:"))
      .every((m) => m.representation.level === "shot"),
    "artwork mode routes a page to its placement; nothing was rasterized",
  );

  // Ask for the pixels and the SAME graph shape takes the other branch. Nothing moved but the ask.
  const rastered = drawStage(graph, { request: DRAW_MODE.raster });
  const rplan = stagePlan(rastered.graph, {});
  assert.equal(rastered.report.mode, DRAW_MODE.raster);
  assert.equal(rplan.routing.find((r) => r.node === DRAW_NODES.pick)!.picked, DRAW_MODE.raster);
  assert.deepEqual(
    rplan.outputs
      .find((o) => o.id === DRAW_NODES.viewport)!
      .members.filter((m) => m.id.startsWith("page:"))
      .map((m) => m.representation.level),
    ["frame", "frame"],
  );
});

test("a RASTER of a document with no instant to rasterize is refused, visibly", () => {
  // The one thing about the ask that the DOCUMENT rather than the caller can settle, and the reason the
  // extent node is load-bearing rather than decorative. A graph with no composite has no page, so there is
  // no instant; calling that a raster would put an export tap's name on an empty claim.
  const empty: OpGraph = { id: "empty", nodes: {}, meta: { width: W, height: H } };
  const staged = drawStage(empty, { request: DRAW_MODE.raster });
  assert.equal(staged.report.frames, 0);
  assert.equal(staged.report.request, DRAW_MODE.raster);
  assert.equal(staged.report.mode, DRAW_MODE.artwork);
  assert.equal(
    stagePlan(staged.graph, {}).routing.find((r) => r.node === DRAW_NODES.pick)!.picked,
    DRAW_MODE.artwork,
  );

  // MUST-FAIL CONTROL: the same ask of a document that HAS a page is honoured. If this stopped passing,
  // the check above would have quietly become "never rasterize".
  assert.equal(
    drawStage(deck().graph, { request: DRAW_MODE.raster }).report.mode,
    DRAW_MODE.raster,
  );
});

test("GATE TWO decides what is PRODUCED: a per-member budget is what a proxy actually is", () => {
  // A DIFFERENT question from gate one, and the two disagree here: the raster was asked for and granted,
  // and inside it the stated ceiling still demotes what does not fit. Room for the first page and not the
  // second — the second stays vector, per member, reported.
  const { graph, secondComposite } = deck();
  const staged = drawStage(graph, { request: DRAW_MODE.raster, sampleBudget: W * H + 1000 });
  const plan = stagePlan(staged.graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.equal(plan.routing.find((r) => r.node === DRAW_NODES.pick)!.picked, DRAW_MODE.raster);
  const pages = plan.outputs
    .find((o) => o.id === DRAW_NODES.viewport)!
    .members.filter((m) => m.id.startsWith("page:"));
  assert.deepEqual(
    pages.map((m) => `${m.id}·${m.representation.level}`),
    [`page:${COMPOSITE_ID}·frame`, `page:${secondComposite}·shot`],
  );
});

// ── The refusals ─────────────────────────────────────────────────────────────────────────────────────

test("a drawing's plan has ZERO solver stages, ZERO couplings and ZERO loops", () => {
  // A `solver` stage names a dynamics family the runtime STEPS. Rasterizing is a pure function of the
  // document. And pages are not iterations of one subgraph — they are different subgraphs, each with its
  // own composite — so a fold would be the wrong shape even before the substrate's step ceilings.
  for (const request of [DRAW_MODE.artwork, DRAW_MODE.raster]) {
    const { graph } = drawStage(deck().graph, { request });
    const plan = stagePlan(graph, {});
    assert.deepEqual(plan.stages, [], "a drawing integrates nothing");
    assert.deepEqual(plan.couplings, []);
    assert.deepEqual(plan.loops, [], "pages are not iterations");
    const types = new Set(Object.values(graph.nodes).map((n) => n.type));
    for (const forbidden of ["solver", "couple", "source", "container"]) {
      assert.equal(types.has(forbidden), false, `a drawing must not emit a \`${forbidden}\` node`);
    }
  }
});

test("every rung a drawing uses is on the media ladder, and none of it is comparable to anything else", () => {
  const { bundle } = drawStage(deck().graph);
  const levels = [
    ...new Set(bundle.members.flatMap((m) => m.representations.map((r) => r.level))),
  ].sort();
  assert.deepEqual(levels, ["composition", "frame", "sequence", "shot"]);
  for (const a of levels) {
    assert.equal(ladderNameOf(a), "media");
    for (const b of levels) assert.ok(sameLadder(a, b), `${a} and ${b} must be comparable`);
    assert.equal(sameLadder(a, "organ"), false);
    assert.equal(sameLadder(a, "component"), false);
    assert.equal(sameLadder(a, "household"), false);
  }

  // A drawing's vector artwork uses the SAME `planar` kind a PCB copper layer does — bézier paths on a
  // named layer — so this domain needed no kind of its own for it. Only the sampled lattice was new.
  const kinds = new Set(bundle.members.flatMap((m) => m.representations.map((r) => r.kind)));
  assert.deepEqual([...kinds].sort(), ["planar", "raster", "state"]);
});
