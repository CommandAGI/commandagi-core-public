/**
 * The GRAPH lens as a `Scene2D` — the unified knowledge graph: a glyph per node, a styled line per
 * edge, and a camera on the root group.
 *
 * This was the last lens off the substrate, and the thing that had kept it off was never the encoding.
 * Glyph shapes are paths, the store rings are `Stroke.dash`, the double ring is a second path and an
 * arrowhead is a triangle — all of it ordinary scene material. What was missing was that the picture
 * was not a function of the DOCUMENT: the coordinates lived in a force simulation's accumulated state,
 * so a compiled scene would have described a transient viewport rather than the graph.
 *
 * That is answered in `graph-layout.ts`, and the answer is that the simulation was already
 * deterministic — hash-seeded, clock-free, five constants of pure arithmetic — merely spread across an
 * animation loop. With it lifted out, the picture is a function of `(document, pins)`, where a pin is
 * either a coordinate the document remembered or a node the viewer dragged. Both arrive through the
 * same `spec.pins` door, which is what makes a headless thumbnail agree with what the user is looking
 * at instead of being a second, plausible arrangement of the same nodes.
 */

import { emptyScene, group, pathNode, type Scene2D, type SceneNode, type Stroke } from "@commandagi/2d-core/2d/scene";
import {
  pathFromEllipse,
  pathFromPolygon,
  pathFromRect,
  pathFromRoundRect,
  type Mat2D,
  type Path,
  type Vec2,
} from "@commandagi/2d-core/2d/geometry";
import { clipChars, label, mixPaint, paint, trianglePath } from "./internal.js";
import type { LensCompileInput, LensPalette } from "./contract.js";
import {
  DEFAULT_TICKS,
  layoutGraph,
  type LayoutPoint,
  type LayoutState,
} from "./graph-layout.js";

// ── the document shape, declared locally ──────────────────────────────────────────────────────────

/**
 * What this lens reads off a node.
 *
 * Deliberately NOT `GraphNodeView` from `@commandagi/core`: this package sits below the domain types,
 * and every field here is optional except the id because a lens must draw whatever a saved document
 * happens to contain. The taxonomy strings (`kind`, `store`, `modality`, `family`) stay OPEN, which is
 * the ontology's own rule — an unknown value falls back to a shape/style rather than being rejected.
 */
export interface GraphLensNode {
  id: string;
  label: string;
  kind: string;
  store?: string;
  modality?: string;
  activation?: number;
  confidence?: number;
  verification?: string;
  /** Present when this node is a compaction rollup standing for `count` others. */
  summaryCount?: number;
}

export interface GraphLensEdge {
  from: string;
  to: string;
  family: string;
  weight?: number;
  label?: string;
}

export interface GraphLensData {
  nodes: GraphLensNode[];
  edges: GraphLensEdge[];
}

// ── encoding tables ───────────────────────────────────────────────────────────────────────────────

export type Glyph = "circle" | "square" | "rounded" | "diamond" | "triangle" | "hexagon" | "pentagon";

/** Node KIND → shape. Reuses one small glyph vocabulary across the perception, cognition and artifact
 *  bands rather than growing a shape per kind, so the legend stays learnable. */
export const KIND_GLYPH: Record<string, Glyph> = {
  // perception
  object: "circle",
  "scene-element": "circle",
  action: "square",
  event: "diamond",
  // cognition
  entity: "circle",
  fact: "rounded",
  insight: "rounded",
  concept: "rounded",
  conclusion: "rounded",
  observation: "hexagon",
  preference: "pentagon",
  task: "triangle",
  // artifact (resources — embodiments/worlds/threads/files/snapshots/sites/dashboards/projects),
  // leaning on rounded-squares for "container/page" resources.
  project: "hexagon",
  thread: "rounded",
  world: "pentagon",
  embodiment: "square",
  computer: "square",
  robot: "triangle",
  camera: "diamond",
  file: "rounded",
  snapshot: "rounded",
  site: "rounded",
  dashboard: "rounded",
};

export function glyphFor(kind: string): Glyph {
  return KIND_GLYPH[kind] ?? "circle";
}

/** Modality → fill darkness (0 = panel, 1 = ink). A neutral ramp: visual/spatial read "heavier"
 *  (closer to pixels), abstract/semantic read "lighter" (closer to thought). */
export const MODALITY_SHADE: Record<string, number> = {
  visual: 0.9,
  spatial: 0.74,
  proprioceptive: 0.62,
  auditory: 0.5,
  temporal: 0.42,
  linguistic: 0.34,
  semantic: 0.28,
  affective: 0.22,
  abstract: 0.16,
};

export function shadeFor(modality?: string): number {
  if (!modality) return 0.2;
  return MODALITY_SHADE[modality] ?? 0.2;
}

export type EdgeLineStyle = "solid" | "dashed" | "dotted" | "thick" | "double" | "dashdot" | "longdash";

/** Relation FAMILY → line style. The families are the level the ontology reasons at, so the viewer
 *  styles by family and inherits every new relation kind for free. */
export const FAMILY_STYLE: Record<string, EdgeLineStyle> = {
  temporal: "solid",
  semantic: "dashed",
  compositional: "thick",
  grounding: "dotted",
  inferential: "double",
  spatial: "dashdot",
  interactive: "longdash",
  organizational: "thick",
  economic: "longdash",
  deontic: "dashdot",
  teleological: "dashed",
  dynamical: "double",
  other: "solid",
};

/** The families whose relations point: an edge in one of them gets an arrowhead at its target. */
export const DIRECTED_FAMILIES: ReadonlySet<string> = new Set([
  "temporal",
  "compositional",
  "inferential",
  "grounding",
  "interactive",
  "organizational",
  "economic",
  "deontic",
  "teleological",
  "dynamical",
]);

/** The stroke geometry of an edge style — width and dash, with no colour, because the colour is a
 *  function of the SELECTION and the style is a function of the family. */
export function edgeStrokeStyle(style: EdgeLineStyle): { width: number; dash?: number[] } {
  switch (style) {
    case "dashed":
      return { width: 1, dash: [6, 4] };
    case "dotted":
      return { width: 1, dash: [1.5, 3] };
    case "thick":
      return { width: 2.6 };
    case "dashdot":
      return { width: 1, dash: [5, 3, 1.5, 3] };
    case "longdash":
      return { width: 1.2, dash: [10, 5] };
    case "double":
    case "solid":
    default:
      return { width: 1.2 };
  }
}

/**
 * A node's radius: bigger means more salient.
 *
 * `activation` is a salience that may exceed 1, `confidence` is bounded at 1, so they are scaled
 * differently and the growth is capped either way — a node twenty times as active as its neighbours is
 * still a node, not a disc that swallows them.
 *
 * Exported because the HIT TEST has to agree with the drawing. A canvas that computes a radius one way
 * and tests a click another is how a pointer selects the node beside the one under it.
 */
export function nodeRadius(node: GraphLensNode): number {
  const base = 8;
  const act = node.activation ?? node.confidence ?? 0;
  const bump = Math.min(12, Math.max(0, act) * (node.activation != null ? 3 : 8));
  return base + bump;
}

/** The glyph as a path, centred on `(x, y)` with circumradius `r`. */
export function glyphPath(glyph: Glyph, x: number, y: number, r: number): Path {
  switch (glyph) {
    case "square":
      return pathFromRect({ x: x - r, y: y - r, width: r * 2, height: r * 2 });
    case "rounded":
      return pathFromRoundRect({ x: x - r, y: y - r, width: r * 2, height: r * 2 }, r * 0.45);
    case "diamond":
      return pathFromPolygon([
        { x, y: y - r },
        { x: x + r, y },
        { x, y: y + r },
        { x: x - r, y },
      ]);
    case "triangle":
      return pathFromPolygon([
        { x, y: y - r },
        { x: x + r * 0.92, y: y + r * 0.7 },
        { x: x - r * 0.92, y: y + r * 0.7 },
      ]);
    case "hexagon":
      return regularPolygon(x, y, r, 6);
    case "pentagon":
      return regularPolygon(x, y, r, 5);
    case "circle":
    default:
      return pathFromEllipse(x, y, r, r);
  }
}

/** Point-up, so a pentagon and a hexagon share an axis with the triangle. */
function regularPolygon(x: number, y: number, r: number, sides: number): Path {
  const points: Vec2[] = [];
  for (let i = 0; i < sides; i++) {
    const a = -Math.PI / 2 + (i / sides) * Math.PI * 2;
    points.push({ x: x + Math.cos(a) * r, y: y + Math.sin(a) * r });
  }
  return pathFromPolygon(points);
}

/** The one place colour is allowed on a node: an epistemic status the viewer must not have to read. */
function verificationToken(verification: string | undefined): keyof LensPalette | null {
  switch (verification) {
    case "corroborated":
      return "good";
    case "contested":
      return "warn";
    case "refuted":
      return "bad";
    default:
      return null;
  }
}

// ── parsing ───────────────────────────────────────────────────────────────────────────────────────

const str = (v: unknown): string | undefined => (v == null ? undefined : String(v));
const num = (v: unknown): number | undefined => {
  if (v == null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Read a `GraphView` — or anything shaped enough like one to draw.
 *
 * As permissive as the renderer this replaces, which took a validated `GraphView` and then defended
 * against almost every field being absent anyway: an unknown `kind` falls back to a circle, an unknown
 * `family` to a solid line, a missing `modality` to the neutral shade. `.vizx` documents
 * already exist, so the only things that make this return null are the ones that would have thrown:
 * data that is not an object, or a `nodes` that is not an array.
 *
 * Null is NOT the empty graph. A caller that gets null shows its own "cannot read this" state; a caller
 * that gets `{ nodes: [], edges: [] }` draws an empty canvas, which is a correct picture of nothing.
 */
export function parseGraph(data: unknown): GraphLensData | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const rawNodes = d.nodes;
  if (!Array.isArray(rawNodes)) return null;
  // A view with no edges at all is a legitimate document (an isolated neighbourhood), and the renderer
  // would have thrown on it. Reading it as empty is strictly more forgiving and cannot lose a picture.
  const rawEdges = Array.isArray(d.edges) ? d.edges : [];

  const nodes: GraphLensNode[] = [];
  const seen = new Set<string>();
  for (const raw of rawNodes) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const id = str(o.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const assurance = (o.assurance ?? {}) as Record<string, unknown>;
    const summary = (o.summary ?? {}) as Record<string, unknown>;
    nodes.push({
      id,
      label: str(o.label) ?? id,
      kind: str(o.kind) ?? "",
      store: str(o.store),
      modality: str(o.modality),
      activation: num(o.activation),
      confidence: num(assurance.confidence),
      // `verification` is on the node in the reliability contract and inside `assurance` in the older
      // shape. Both are live in saved documents, so both are read.
      verification: str(o.verification ?? assurance.verification),
      summaryCount: num(summary.count),
    });
  }

  const edges: GraphLensEdge[] = [];
  for (const raw of rawEdges) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const from = str(o.from);
    const to = str(o.to);
    if (!from || !to) continue;
    edges.push({
      from,
      to,
      family: str(o.family) ?? "other",
      weight: num(o.weight),
      label: str(o.label),
    });
  }

  return { nodes, edges };
}

// ── the layout inputs a caller may supply through `spec` ──────────────────────────────────────────

/** A camera, in the same three numbers the canvas kept: world → screen is `scale * p + (x, y)`. */
export interface GraphCamera {
  x: number;
  y: number;
  scale: number;
}

const asPoint = (v: unknown): LayoutPoint | null => {
  if (Array.isArray(v)) {
    const x = num(v[0]);
    const y = num(v[1]);
    return x != null && y != null ? { x, y } : null;
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const x = num(o.x);
    const y = num(o.y);
    return x != null && y != null ? { x, y } : null;
  }
  return null;
};

/**
 * The pins, out of `spec.pins`.
 *
 * A `Map` and a plain record are both accepted for one reason each: a document serialises a record, and
 * the live canvas hands over a `Map` it already has, sixty times a second, and should not have to
 * rebuild it as an object first.
 */
export function parsePins(raw: unknown): Map<string, LayoutPoint> | undefined {
  if (raw instanceof Map) {
    const out = new Map<string, LayoutPoint>();
    for (const [k, v] of raw) {
      const p = asPoint(v);
      if (p) out.set(String(k), p);
    }
    return out.size ? out : undefined;
  }
  if (!raw || typeof raw !== "object") return undefined;
  const out = new Map<string, LayoutPoint>();
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const p = asPoint(v);
    if (p) out.set(k, p);
  }
  return out.size ? out : undefined;
}

export function parseCamera(raw: unknown): GraphCamera {
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    const scale = num(o.scale);
    return { x: num(o.x) ?? 0, y: num(o.y) ?? 0, scale: scale != null && scale > 0 ? scale : 1 };
  }
  return { x: 0, y: 0, scale: 1 };
}

/** Where every node sits: the pinned coordinates, plus a settled layout for whatever is left. */
export function graphPositions(parsed: GraphLensData, spec?: Record<string, unknown>): LayoutState {
  const ticks = num(spec?.ticks) ?? DEFAULT_TICKS;
  return layoutGraph(parsed, { ticks, pinned: parsePins(spec?.pins) });
}

// ── the scene ─────────────────────────────────────────────────────────────────────────────────────

const LABEL_PX = 11;
/** The renderer capped a label at 28 characters so one long id could not span the viewport. That is a
 *  content rule and it survives verbatim; it is not a width measurement. */
const LABEL_CHARS = 28;

/**
 * Compile the graph to a scene.
 *
 * `interaction.hover` is the SELECTED node's index — a graph's selection and a chart's hover are the
 * same input to a picture (one datum is emphasised and the rest recede), and keeping them one field
 * means a thumbnail and a selected graph differ by a value rather than a code path. Selecting a node
 * lights it, its incident edges and its one-hop neighbours, and dims everything else.
 * `interaction.highlighted` adds indices the caller's annotations marked.
 */
export function compileGraphScene(input: LensCompileInput): Scene2D | null {
  const parsed = parseGraph(input.data);
  if (!parsed) return null;
  const { width: w, height: h } = input.extent;
  if (!(w > 0) || !(h > 0)) return null;

  const pal = input.palette;
  const state = graphPositions(parsed, input.spec);
  const camera = parseCamera(input.spec?.camera);

  const selIndex = input.interaction?.hover ?? null;
  const selected = selIndex != null ? (parsed.nodes[selIndex]?.id ?? null) : null;
  const emphasised = new Set<string>();
  for (const i of input.interaction?.highlighted ?? []) {
    const n = parsed.nodes[i];
    if (n) emphasised.add(n.id);
  }

  // One-hop neighbourhood of the selection. Built only when there IS one, because with no selection
  // every node is lit and the adjacency answers nothing.
  const neighbours = new Set<string>();
  if (selected) {
    for (const e of parsed.edges) {
      if (e.from === selected) neighbours.add(e.to);
      if (e.to === selected) neighbours.add(e.from);
    }
  }
  const isLit = (id: string): boolean => !selected || id === selected || neighbours.has(id);

  const byId = new Map(parsed.nodes.map((n) => [n.id, n] as const));
  const scene = emptyScene({ x: 0, y: 0, width: w, height: h });

  // ── edges, drawn under the nodes ─────────────────────────────────────────────────────────────────
  const edgeNodes: SceneNode[] = [];
  parsed.edges.forEach((e, i) => {
    const a = state.index.get(e.from);
    const b = state.index.get(e.to);
    // An edge into a node the view does not contain has no line to draw. A neighbourhood slice is cut
    // somewhere, so this is ordinary, not an error.
    if (!a || !b) return;
    const style = FAMILY_STYLE[e.family] ?? "solid";
    const { width, dash } = edgeStrokeStyle(style);
    const lit = !selected || e.from === selected || e.to === selected;
    // Weight scales an edge's presence; an unweighted edge reads as moderately confident rather than
    // invisible, which is what the 0.6 default is for.
    const weight = e.weight ?? 0.6;
    const alpha = 0.25 + Math.min(0.6, Math.max(0, weight) * 0.6);
    const stroke: Stroke = {
      paint: paint(pal, lit ? "text" : "lineStrong"),
      width,
      ...(dash ? { dash } : {}),
    };

    // The line stops at each glyph's edge rather than at its centre, so an arrowhead lands on the
    // outline and a thick edge does not bleed out from under a node.
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const na = byId.get(e.from);
    const nb = byId.get(e.to);
    const ra = na ? nodeRadius(na) : 0;
    const rb = nb ? nodeRadius(nb) : 0;
    const p1 = { x: a.x + ux * ra, y: a.y + uy * ra };
    const p2 = { x: b.x - ux * rb, y: b.y - uy * rb };

    const parts: SceneNode[] = [
      pathNode(`edge-${i}-line`, { subpaths: [{ start: p1, segments: [{ to: p2 }] }] }, { stroke }),
    ];
    if (style === "double") {
      // A parallel line 1.6px to the left of the first: two rails, which is what "inferential" reads as.
      const ox = -uy * 1.6;
      const oy = ux * 1.6;
      parts.push(
        pathNode(
          `edge-${i}-rail`,
          { subpaths: [{ start: { x: p1.x + ox, y: p1.y + oy }, segments: [{ to: { x: p2.x + ox, y: p2.y + oy } }] }] },
          { stroke },
        ),
      );
    }
    if (DIRECTED_FAMILIES.has(e.family)) {
      const ah = 6;
      const ang = Math.atan2(uy, ux);
      parts.push(
        pathNode(
          `edge-${i}-arrow`,
          trianglePath(
            p2,
            { x: p2.x - ah * Math.cos(ang - 0.4), y: p2.y - ah * Math.sin(ang - 0.4) },
            { x: p2.x - ah * Math.cos(ang + 0.4), y: p2.y - ah * Math.sin(ang + 0.4) },
          ),
          { fill: paint(pal, lit ? "text" : "lineStrong") },
        ),
      );
    }
    edgeNodes.push(
      group(`edge-${i}`, parts, {
        opacity: lit ? alpha : 0.06,
        label: e.label ?? `${e.from} → ${e.to}`,
        source: { domain: "lens", node: `${e.from}→${e.to}` },
      }),
    );
  });

  // ── nodes ────────────────────────────────────────────────────────────────────────────────────────
  const glyphNodes: SceneNode[] = [];
  parsed.nodes.forEach((node, i) => {
    const p = state.index.get(node.id);
    if (!p) return;
    const r = nodeRadius(node);
    const glyph = glyphFor(node.kind);
    const lit = isLit(node.id);
    const isSelected = node.id === selected || emphasised.has(node.id);
    const tint = verificationToken(node.verification);
    const ringToken: keyof LensPalette = isSelected ? "accent" : (tint ?? "lineStrong");

    // The store ring: memory solid, perception finely dashed, artifact dotted-and-thick, dataflow
    // long-dashed, action a double ring. Four dash patterns and a second outline, all monochrome —
    // the ring says WHERE a node lives, and colour stays reserved for verification.
    let ringWidth: number;
    let ringDash: number[] | undefined;
    switch (node.store) {
      case "perception":
        ringWidth = isSelected ? 3 : 1.5;
        ringDash = [3, 3];
        break;
      case "artifact":
        ringWidth = isSelected ? 3.5 : 2.6;
        ringDash = [1.5, 2.5];
        break;
      case "dataflow":
        ringWidth = isSelected ? 3 : 1.6;
        ringDash = [6, 3];
        break;
      default:
        ringWidth = isSelected ? 3 : 1.5;
        ringDash = undefined;
    }
    const ring: Stroke = {
      paint: paint(pal, ringToken),
      width: ringWidth,
      ...(ringDash ? { dash: ringDash } : {}),
    };

    const parts: SceneNode[] = [
      pathNode(`node-${i}-glyph`, glyphPath(glyph, p.x, p.y, r), {
        fill: mixPaint(pal, "panel", "textStrong", shadeFor(node.modality)),
        stroke: ring,
      }),
    ];
    if (node.store === "action") {
      parts.push(pathNode(`node-${i}-ring2`, glyphPath(glyph, p.x, p.y, r + 3), { stroke: ring }));
    }
    if (node.summaryCount != null && node.summaryCount > 1) {
      // A compaction rollup carries a badge, so a summarized view never silently implies that the
      // nodes it stands for were deleted.
      parts.push(
        pathNode(`node-${i}-badge`, pathFromEllipse(p.x + r * 0.8, p.y - r * 0.8, 5, 5), {
          fill: paint(pal, "accent"),
          label: `${node.summaryCount}`,
        }),
      );
    }
    // With a selection on screen only the lit nodes and the larger ones keep their labels, which is what
    // keeps a three-hundred-node view legible instead of a wall of overlapping text.
    if (lit && (isSelected || !selected || r > 9)) {
      parts.push(
        label(
          `node-${i}-label`,
          clipChars(node.label, LABEL_CHARS),
          { x: p.x, y: p.y + r + 3 },
          "center",
          "top",
          paint(pal, "text"),
          { sizePx: LABEL_PX, weight: isSelected ? 600 : 400 },
          { opacity: 0.95 },
        ),
      );
    }
    glyphNodes.push(
      group(`node-${i}`, parts, {
        opacity: lit ? 1 : 0.18,
        label: node.label,
        source: { domain: "lens", node: node.id },
      }),
    );
  });

  // The camera is a transform on the root group, not something baked into every coordinate: a pan is
  // then six numbers changing rather than every path in the scene being rebuilt, and a hit test can
  // invert it.
  const view: Mat2D = [camera.scale, 0, 0, camera.scale, camera.x, camera.y];
  scene.nodes = [
    group(
      "camera",
      [group("edges", edgeNodes, { label: "relations" }), group("nodes", glyphNodes, { label: "nodes" })],
      { transform: view },
    ),
  ];
  scene.source = { domain: "lens", node: "graph" };
  return scene;
}
