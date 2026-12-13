// DRAW ⇄ THE STAGE GRAPH — a drawing as bundles, representations and taps.
//
// Draw already IS an op-graph: `./graph` answers "what does this document DRAW?". The stage graph
// (`@commandagi/document/stage`) is the other half, and it answers a different question — "what
// THINGS are in here, how is each of them described, which description is live, and what leaves the
// document?". A drawing is genuinely that shape, and this module is the mapping, verified against the
// Draw registry rather than assumed.
//
// ── WHY A DRAWING IS ON THE MEDIA LADDER AT ALL ─────────────────────────────────────────────────────
//
// Because of its PAGES. A drawing holds an ordered page list, each page backed by its own terminal
// `composite` node (`graph/document.ts`), and a deck played in order is a work with several instants —
// which is what the media ladder's `frame` rung means. A single-page drawing is the degenerate case: a
// timed work with one instant. Nothing about this mapping requires an animation model, and this module
// does not invent one: as of today Draw has no keyframes, no timeline and no per-page duration, so the
// only temporal fact it carries is HOW MANY instants there are, and that is the only temporal fact stated
// here. (If a real timeline arrives, it arrives at the `shot` rung, beside a page's placement.)
//
//   document        → BUNDLE MEMBER at `composition`. Totals and settings: the default page size, how many
//                     pages, how many layers, how many nodes.
//   layer (`group`) → BUNDLE MEMBER at `sequence`. An ordered arrangement that composites as one; its
//                     opacity, blend and visibility GOVERN its children. Its own finer description is the
//                     stratum sampled — `frame`·`raster`.
//   page            → BUNDLE MEMBER at `shot` (its placement: index, size, background) with a `frame`·
//                     `raster` description of the very same page: its composited scene.
//   shape / stroke  → BUNDLE MEMBER at `shot`, described `planar` when the node's value is vector and
//   / image / fill    `raster` when it is pixels. That is not a taxonomy this module invented — it is read
//                     off the node's OWN output port type in `drawRegistry`, so a new op is classified by
//                     the registry that defines it and never by a list here that can fall behind.
//   viewport/export → `output` TAPS. What leaves the document.
//
// WHAT IS REFUSED, recorded rather than approximated:
//
//   • **NO SOLVER, AND THEREFORE NO COUPLING.** A `solver` stage names a dynamics family the runtime
//     STEPS, carrying state between steps. Rasterizing a drawing is a pure function of the document with
//     no state between evaluations, so a "render" stage would be a permanently unrunnable stage whose only
//     effect is to mislabel evaluation as integration. A drawing's compiled plan has ZERO stages, and that
//     is the honest state rather than a gap.
//   • **NO FOLD.** A `container` given `maxSteps` re-evaluates its subgraph once per iteration at COMPILE
//     time. Pages are not iterations of one subgraph — they are different subgraphs, each with its own
//     composite — so a fold would be the wrong shape even before the step ceilings are considered.
//   • **PROXY RESOLUTION IS A BUDGET, NOT A RUNG.** Rasterizing at half DPI is the same description more
//     cheaply, and `resolution` selects by level: see the MEDIA ladder's own note. The `resolution` node
//     below carries a sample budget instead, so what does not fit stays vector — which is exactly what a
//     drawing app does when it cannot afford to rasterize everything.
//
// ── THE TWO GATES, WHICH ARE TWO DIFFERENT QUESTIONS ────────────────────────────────────────────────
//
//   1. WHAT RUNS — an ASK, and a well-definedness test on it. Which description a consumer needs is not a
//      cost question: a canvas editor wants the vector artwork (it drags handles) and an exporter wants
//      the pixels, and neither is the cheap version of the other. So the MODE is stated (`request`), and
//      the one thing the DOCUMENT can settle about it is settled in the open — a graph-scope `code` node
//      derives the extent from the wire, and a second one refuses to call it a raster when the document
//      has no instants to rasterize. A `choose` node takes the case name; the branch it passes over is
//      GATED, and the decision lands in `StagePlan.routing` where a view can say why.
//   2. WHAT IS PRODUCED — an AFFORDABILITY, per member. Inside the raster branch the `resolution` node
//      carries the stated sample budget, so pages route finest-first until it is spent and the rest stay
//      vector. Absent a stated budget there is no ceiling, exactly as the substrate's own `budget` is
//      optional: a document that states no ceiling has none.
//
// PURE: evaluates nothing, rasterizes nothing, decodes nothing. An `OpGraph` in, an `OpGraph` out.

import {
  stage,
  stageGraph,
  type BundleMember,
  type GroupParams,
  type ReprKind,
} from "@commandagi/document/stage";
import { type GraphNode, type OpGraph } from "@commandagi/document/graph";
import { drawRegistry } from "./graph/ops.js";
import { compositeId, drawMeta, listPages, type DrawPage } from "./graph/document.js";
import { PORT_RASTER, PORT_VECTOR } from "./graph/values.js";

import { literals, connectedBindings, upstreamIds } from "@commandagi/document/graph";
// ── Ids ──────────────────────────────────────────────────────────────────────────────────────────────

/** Member ids must be writable by every other node, so the producers' own character rule applies. */
const ID_SAFE = /[^A-Za-z0-9_.:/-]+/g;

function slug(raw: string, fallback: string): string {
  const s = raw.replace(ID_SAFE, "_").replace(/^[^A-Za-z0-9]+/, "");
  return s || fallback;
}

/** Sanitize, then de-duplicate WITHIN A KIND — two nodes named alike must not become one member. */
function mintId(kind: string, raw: string, fallback: string, taken: Set<string>): string {
  const base = slug(raw, fallback);
  let out = base;
  for (let n = 2; taken.has(`${kind}:${out}`); n++) out = `${base}_${n}`;
  taken.add(`${kind}:${out}`);
  return `${kind}:${out}`;
}

// ── The bundle ───────────────────────────────────────────────────────────────────────────────────────

/** The visibility groups this module puts members in — what a layers panel toggles. */
export const DRAW_LAYERS = {
  document: "media:document",
  page: "media:page",
  layer: "media:layer",
  element: "media:element",
} as const;

/** The members a drawing puts on the wire, plus what the bridge could and could not describe. */
export interface DrawBundle {
  members: BundleMember[];
  /** The document member's id. */
  documentId: string;
  /** Member ids carrying a `frame`·`raster` description — the things that composite to an instant. */
  sampled: string[];
  /**
   * Node ids reachable from NO page. They are in the document and they reach no output, which is a real
   * state a reader should be able to see; nothing is invented to give them a home.
   */
  detached: string[];
  /** Node types the Draw registry does not define, so no description of them could be honest. */
  undescribed: string[];
  /** The pages, in order — the instants this work has. */
  pages: DrawPage[];
}

/** Node types that are the STRUCTURE of the graph rather than content placed in it. */
const COMPOSITE_TYPE = "composite";
const GROUP_TYPE = "group";

/**
 * How the Draw registry itself describes a node's output, mapped to a representation kind.
 *
 * Read from the registry rather than from a list here, because the registry is the thing that decides:
 * `vector2d` out is bézier geometry on a named layer (`planar`), `raster2d` out is a sampled lattice
 * (`raster`). A node type the registry does not define gets NO kind, and this module records that instead
 * of guessing — a member described wrongly is worse than a member left out and named.
 */
function kindOfNode(type: string): ReprKind | null {
  const out = drawRegistry.get(type)?.outputs[0]?.type;
  if (out === PORT_VECTOR) return "planar";
  if (out === PORT_RASTER) return "raster";
  return null;
}

/** Every node reachable from a composite through its input bindings — the content of ONE page. */
function reachableFrom(graph: OpGraph, rootId: string): Set<string> {
  const seen = new Set<string>();
  const walk = (id: string): void => {
    const node = graph.nodes[id];
    if (!node || seen.has(id)) return;
    seen.add(id);
    for (const up of upstreamIds(node)) walk(up);
  };
  for (const up of upstreamIds(graph.nodes[rootId])) walk(up);
  return seen;
}

/**
 * The pages of a document, including any `composite` node the page metadata does not mention.
 *
 * `listPages` synthesizes a single default page for a graph whose `meta.pages` is absent, which is the
 * right answer for a single-page document and the wrong one for a multi-page graph that lost its
 * metadata. A composite node IS a page whether or not anything wrote it down.
 */
function pagesOf(graph: OpGraph): DrawPage[] {
  const pages = listPages(graph).filter((p) => !!graph.nodes[p.compositeId]);
  const known = new Set(pages.map((p) => p.compositeId));
  const meta = drawMeta(graph);
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== COMPOSITE_TYPE || known.has(node.id)) continue;
    pages.push({
      id: `page_${node.id}`,
      name: node.label ?? node.id,
      width: meta.width,
      height: meta.height,
      ...(typeof literals(node).background === "string" ? { background: literals(node).background } : {}),
      compositeId: node.id,
    });
  }
  if (pages.length === 0 && graph.nodes[compositeId(graph)]) {
    pages.push({
      id: "page_0",
      name: "Page 1",
      width: meta.width,
      height: meta.height,
      compositeId: compositeId(graph),
    });
  }
  return pages;
}

/**
 * Every member of a drawing, with every description the document actually supports.
 *
 * A page gets TWO descriptions of ONE thing: its placement in the run (`shot`·`state`) and its composited
 * scene (`frame`·`raster`). So does a layer: its compositing settings (`sequence`·`state`) and the stratum
 * sampled. The sampled one is declared FIRST, so an unrouted bundle reports what PRODUCING this document
 * would cost — which is the number the routing decision is made from. Declaring costs nothing: a
 * representation is a description, and only a `resolution` node makes one live.
 */
export function drawBundle(graph: OpGraph): DrawBundle {
  const meta = drawMeta(graph);
  const pages = pagesOf(graph);
  const members: BundleMember[] = [];
  const sampled: string[] = [];
  const detached: string[] = [];
  const undescribed: string[] = [];
  const taken = new Set<string>();

  /** Which page owns each content node, and at what size it would be sampled. First page wins. */
  const owner = new Map<string, DrawPage>();
  const content = new Map<string, GraphNode>();
  for (const page of pages) {
    for (const id of reachableFrom(graph, page.compositeId)) {
      const node = graph.nodes[id]!;
      if (node.type === COMPOSITE_TYPE) continue;
      if (!owner.has(id)) owner.set(id, page);
      content.set(id, node);
    }
  }
  for (const node of Object.values(graph.nodes)) {
    if (node.type === COMPOSITE_TYPE || content.has(node.id)) continue;
    detached.push(node.id);
    content.set(node.id, node);
  }

  const layerCount = [...content.values()].filter((n) => n.type === GROUP_TYPE).length;

  // ── The document itself ──────────────────────────────────────────────────────────────────────────
  const documentId = mintId("document", graph.id, "document", taken);
  members.push({
    id: documentId,
    name: typeof meta.title === "string" ? meta.title : graph.id,
    layer: DRAW_LAYERS.document,
    representations: [
      {
        level: "composition",
        kind: "state",
        source: "drawing",
        cost: 1,
        params: {
          width: meta.width,
          height: meta.height,
          ...(meta.background ? { background: meta.background } : {}),
          pages: pages.length,
          layers: layerCount,
          nodes: Object.keys(graph.nodes).length,
        },
      },
    ],
  });

  // ── Pages — the instants this work has ───────────────────────────────────────────────────────────
  for (const [index, page] of pages.entries()) {
    const id = mintId("page", page.compositeId, `page_${index}`, taken);
    const layers = connectedBindings(graph.nodes[page.compositeId], "layers").map((b) => b.node);
    sampled.push(id);
    members.push({
      id,
      name: page.name,
      layer: DRAW_LAYERS.page,
      representations: [
        {
          level: "frame",
          kind: "raster",
          // The page's pixels come from evaluating the composite node this document already holds — the
          // representation names it rather than carrying an external key, because a page's scene is
          // DERIVED from the document and never acquired alongside it.
          feature: page.compositeId,
          source: "composite",
          cost: Math.max(1, Math.round(page.width * page.height)),
          params: {
            lattice: "pixels",
            width: page.width,
            height: page.height,
            layers: layers.length,
          },
        },
        {
          level: "shot",
          kind: "state",
          source: "drawing",
          cost: 1,
          params: {
            index,
            composite: page.compositeId,
            width: page.width,
            height: page.height,
            ...(page.background ? { background: page.background } : {}),
            layers,
          },
        },
      ],
    });
  }

  // ── Layers and elements ──────────────────────────────────────────────────────────────────────────
  for (const [nodeId, node] of content) {
    const page = owner.get(nodeId);
    const kind = kindOfNode(node.type);
    if (!kind) {
      undescribed.push(nodeId);
      continue;
    }
    if (node.type === GROUP_TYPE) {
      const id = mintId("layer", nodeId, "layer", taken);
      const children = connectedBindings(node, "children").map((b) => b.node);
      const w = page?.width ?? meta.width;
      const h = page?.height ?? meta.height;
      sampled.push(id);
      members.push({
        id,
        name: typeof literals(node).name === "string" ? literals(node).name : (node.label ?? nodeId),
        layer: DRAW_LAYERS.layer,
        representations: [
          {
            level: "frame",
            kind: "raster",
            feature: nodeId,
            source: "group",
            cost: Math.max(1, Math.round(w * h)),
            params: { lattice: "pixels", width: w, height: h, children: children.length },
          },
          {
            level: "sequence",
            kind: "state",
            source: "drawing",
            cost: Math.max(1, children.length),
            params: {
              op: node.type,
              opacity: literals(node).opacity ?? 1,
              blend: literals(node).blend ?? "source-over",
              visible: literals(node).visible ?? true,
              locked: literals(node).locked ?? false,
              children: children.length,
              ...(page ? { page: page.compositeId } : { detached: true }),
            },
          },
        ],
      });
      continue;
    }
    const id = mintId("element", nodeId, "element", taken);
    const w = page?.width ?? meta.width;
    const h = page?.height ?? meta.height;
    members.push({
      id,
      name: node.label ?? nodeId,
      layer: DRAW_LAYERS.element,
      representations: [
        {
          // ONE placed piece of content, described the way its own op describes it: `planar` when the node
          // emits vector geometry, `raster` when it emits pixels. The RUNG is the same either way — what
          // changes is the FORM, which is exactly the axis `kind` is for.
          level: "shot",
          kind,
          feature: nodeId,
          source: "drawing",
          // A vector op is one placed piece; a raster op already owns a lattice, and its lattice is the
          // page it sits on. Costs are in the kind's own unit, which is what makes a budget comparable.
          cost: kind === "raster" ? Math.max(1, Math.round(w * h)) : 1,
          params: {
            op: node.type,
            ...(page ? { page: page.compositeId } : { detached: true }),
            ...(kind === "raster" ? { lattice: "pixels", width: w, height: h } : {}),
          },
        },
      ],
    });
  }

  return { members, documentId, sampled, detached, undescribed, pages };
}

// ── The graph ────────────────────────────────────────────────────────────────────────────────────────

/** Stable node ids. Fixed rather than generated, so a saved reference to a view survives a rebuild. */
export const DRAW_NODES = {
  members: "draw_members",
  extent: "draw_extent",
  mode: "draw_mode",
  artwork: "draw_artwork",
  raster: "draw_raster",
  pick: "draw_pick",
  viewport: "draw_viewport",
  export: "draw_export",
} as const;

/** The names the two `code` nodes publish under, and the two case names the chooser accepts. */
export const DRAW_SIGNALS = { extent: "extent", mode: "mode" } as const;
export const DRAW_MODE = { artwork: "artwork", raster: "raster" } as const;
export type DrawMode = (typeof DRAW_MODE)[keyof typeof DRAW_MODE];

/**
 * The program that derives this document's EXTENT — read off the WIRE, not handed over as a constant.
 *
 * `frames` is how many instants the work has, which for a drawing is its page count: a deck played in
 * order is several instants and a single drawing is one. `samples` sums what producing every page would
 * cost, PER PAGE, so a document whose pages differ in size gets the right number rather than a plausible
 * one. Both come from the members on the wire, so adding a page changes them here, in the document.
 */
const EXTENT_PROGRAM = [
  "# The document's own extent. `frames` is how many instants this work has (its pages); `samples` is",
  "# what producing all of them costs. Summed per page, so pages of different sizes stay honest.",
  "let instants = filter(members, m -> m.layer == params.pageLayer);",
  "{ frames: count(instants), samples: sum(map(instants, m -> m.cost)) }",
].join("\n");

/**
 * The program that turns the ASK into a case name.
 *
 * The mode is a request — which description a consumer needs is not something arithmetic decides. The one
 * thing the DOCUMENT can decide about it is whether the request is well defined, and that is decided here,
 * in the open: a document with no instants has nothing to rasterize, and calling that a raster would put
 * an export tap's name on an empty claim. The refusal is visible — the chooser's decision, and the case
 * that made it, land in `StagePlan.routing`.
 */
const MODE_PROGRAM = [
  "# Which description this document is being asked for — and a refusal to call it a raster when there is",
  "# no instant in it to rasterize.",
  `params.request == "${DRAW_MODE.raster}" && signals.${DRAW_SIGNALS.extent}.frames > 0`,
  `  ? "${DRAW_MODE.raster}"`,
  `  : "${DRAW_MODE.artwork}"`,
].join("\n");

/** What the bridge described, what it deferred, and what it refused to invent. */
export interface DrawStageReport {
  /** Members on the wire, by the visibility group they were put in. */
  counts: Record<string, number>;
  /** Representation kinds actually present, `level·kind` → count. The honest inventory of the document. */
  representations: Record<string, number>;
  /** Instants this work has (its pages), and what producing all of them costs in samples. */
  frames: number;
  samples: number;
  /** The ceiling the document states, if it states one. ABSENT = no ceiling, never an invented one. */
  sampleBudget?: number;
  /** What was ASKED for, and what the graph's chooser actually took. They differ exactly when a raster was
   *  asked of a document with no instant to rasterize. */
  request: DrawMode;
  mode: DrawMode;
  /** Node ids reaching no page — in the document, reaching no output, and said so rather than hidden. */
  detached: string[];
  /** Node types the Draw registry does not define; no description of them could have been honest. */
  undescribed: string[];
}

/** The graph AND the account of what it described — the two things a caller usually wants together. */
export function drawStage(
  graph: OpGraph,
  opts: {
    /** WHICH DESCRIPTION is being asked for. `"artwork"` (the default) is the vector document a canvas
     *  edits; `"raster"` is the pixels an exporter writes. An ask, not a quality. */
    request?: DrawMode;
    /** The sample ceiling this document affords, in pixels. ABSENT = no ceiling, exactly as the
     *  substrate's own `budget` is absent. Only meaningful inside the raster branch. */
    sampleBudget?: number;
  } = {},
): {
  graph: OpGraph;
  report: DrawStageReport;
  bundle: DrawBundle;
} {
  const bundle = drawBundle(graph);
  const meta = drawMeta(graph);
  const nodes: GraphNode[] = [];

  nodes.push(
    stage.group(
      { members: bundle.members } satisfies GroupParams,
      [],
      "Document members",
      DRAW_NODES.members,
    ),
  );

  // The SAME arithmetic the `extent` node performs in the document, and a test asserts they agree — a
  // second derivation that could drift is worth having only because a test makes drifting impossible.
  const frames = bundle.pages.length;
  const samples = bundle.members
    .filter((m) => m.layer === DRAW_LAYERS.page)
    .reduce((n, m) => n + (m.representations[0]?.cost ?? 0), 0);
  // Artwork, by default: an open drawing is its vector document, and rasterizing is a thing somebody asks
  // for. Nothing is invented for the ceiling — a document that states none has none.
  const request = opts.request ?? DRAW_MODE.artwork;
  const mode = request === DRAW_MODE.raster && frames > 0 ? DRAW_MODE.raster : DRAW_MODE.artwork;

  nodes.push(
    stage.expr(
      {
        scope: "graph",
        name: DRAW_SIGNALS.extent,
        code: EXTENT_PROGRAM,
        constants: { pageLayer: DRAW_LAYERS.page },
      },
      [DRAW_NODES.members],
      {},
      "Extent (pages × samples)",
      DRAW_NODES.extent,
    ),
  );
  nodes.push(
    stage.expr(
      {
        scope: "graph",
        name: DRAW_SIGNALS.mode,
        code: MODE_PROGRAM,
        constants: { request },
      },
      [DRAW_NODES.extent],
      { signals: [DRAW_NODES.extent] },
      "Mode (the ask, checked)",
      DRAW_NODES.mode,
    ),
  );

  // ── The two alternatives: ONE document, routed two ways ──────────────────────────────────────────
  //
  // `at-most` and not `exact`, because these route the WHOLE bundle and a layer has no description at
  // `shot` — "the finest description no finer than this" is the right answer for it, and it is a declared
  // selection whose result is reported per member rather than a silent fallback.
  nodes.push(
    stage.resolution(
      { level: "shot", policy: "at-most" },
      [DRAW_NODES.mode],
      "Artwork (vector)",
      DRAW_NODES.artwork,
    ),
  );
  nodes.push(
    stage.resolution(
      // The SECOND gate: within the branch that runs, the stated budget decides which members are worth
      // sampling. What does not fit stays vector — which is what a drawing app does when it cannot
      // rasterize everything, and is why "half DPI" is a budget here rather than a rung of its own.
      {
        level: "frame",
        policy: "at-most",
        ...(opts.sampleBudget !== undefined ? { budget: opts.sampleBudget } : {}),
      },
      [DRAW_NODES.mode],
      "Raster (samples)",
      DRAW_NODES.raster,
    ),
  );
  nodes.push(
    stage.choose(
      {
        cases: [
          {
            name: DRAW_MODE.artwork,
            node: DRAW_NODES.artwork,
            label: "Artwork — the vector document",
          },
          { name: DRAW_MODE.raster, node: DRAW_NODES.raster, label: "Raster — the pixels" },
        ],
        signal: DRAW_SIGNALS.mode,
      },
      { signal: [DRAW_NODES.mode] },
      "Mode",
      DRAW_NODES.pick,
    ),
  );

  nodes.push(stage.output({ role: "viewport" }, [DRAW_NODES.pick], "Canvas", DRAW_NODES.viewport));
  // What LEAVES the document. Both taps read the CHOOSER rather than the raster branch directly: a tap
  // wired straight to the expensive routing would keep it alive through every gating decision, and the
  // chooser would then be a node that decides nothing.
  nodes.push(stage.output({ role: "export" }, [DRAW_NODES.pick], "Export", DRAW_NODES.export));

  const counts: Record<string, number> = {};
  const representations: Record<string, number> = {};
  for (const m of bundle.members) {
    const layer = m.layer ?? "(none)";
    counts[layer] = (counts[layer] ?? 0) + 1;
    for (const r of m.representations) {
      const key = `${r.level}·${r.kind}`;
      representations[key] = (representations[key] ?? 0) + 1;
    }
  }

  return {
    graph: stageGraph(`stage:draw:${graph.id}`, nodes, {
      media: {
        ladder: "media",
        frames,
        samples,
        ...(opts.sampleBudget !== undefined ? { sampleBudget: opts.sampleBudget } : {}),
        request,
        mode,
      },
    }),
    report: {
      counts,
      representations,
      frames,
      samples,
      ...(opts.sampleBudget !== undefined ? { sampleBudget: opts.sampleBudget } : {}),
      request,
      mode,
      detached: [...bundle.detached],
      undescribed: [...new Set(bundle.undescribed)],
    },
    bundle,
  };
}

/** The stage graph a drawing IS. */
export function drawStageGraph(
  graph: OpGraph,
  opts: { request?: DrawMode; sampleBudget?: number } = {},
): OpGraph {
  return drawStage(graph, opts).graph;
}
