/**
 * THE DRAWING'S PARAMETERIZED OPERATIONS: what each takes (an options type, the one declaration of its parameters;
 * scripts/workbench/schemas.mjs writes `operate.schemas.json` from these types) and the edit it makes.
 *
 * Pure: no DOM, no React, no polygon kernel of its own. The kernel and the evaluated graph come from where an
 * operation runs (`DrawOperationContext`): the editor gives its store and its evaluation, the api Worker the drawing
 * it loaded. `operations.ts` declares them; docs/operations-and-tools.md § draw.
 */
import type { GeometryOperatorRegistry } from "@commandagi/2d-core/geometry";
import { INSTANCE_REF_KEY, appendChannel, connectedBindings, isWire, literals, mergeSubGraph, type PackageRef } from "@commandagi/document/graph";
import { newNodeId, setLiterals } from "@commandagi/document/graph/mutate";
import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";
import { NODE_ASSET_PARAM } from "@commandagi/document/package";
import { compositeId, listPages, type Bounds, type Draw2DValue, type DrawEvalResult, type RasterValue } from "./graph/index.js";
import { drawingName, fromFolderOf, isLink, linkNode, linkOf, linkRef } from "./graph/link.js";
import type { SubPath, Vec2 } from "./types.js";
import { addLayer, addShape, moveChildTo, nodeBoundsOf, pageSize, parentOf, removeSubtree, replaceNode, snapshotParams, transformSubtree, translateAff } from "./ui/graphdoc.js";
import { cutShapes, cutStroke, offsetPath, placedSubpaths, simplifyPath, splitPieces, type HitShape, type PathShape } from "./ui/pathops.js";
import type { Ring } from "@commandagi/2d-core/geometry/values";

/** Offset Path: a new path the distance out from a shape's outline, placed behind it (Illustrator's Offset Path). */
export interface OffsetPathOptions {
  /**
   * The shape whose outline is offset.
   * @pick node
   */
  node: string;
  /**
   * How far the new path is from the outline. A negative distance goes inside.
   * @unit px
   * @default 10
   */
  distance: number;
  /**
   * How the new path turns at a corner.
   * @default "round"
   */
  join: "round" | "miter";
}

/** Simplify: the path with fewer anchors, on nearly the same outline. */
export interface SimplifyOptions {
  /**
   * The path to simplify.
   * @pick node
   */
  node: string;
  /**
   * How far the simplified outline may be from the path. Absent: 0.4% of the path's diagonal.
   * @unit px
   * @exclusiveMinimum 0
   */
  tolerance?: number;
}

/** Distribute: equal gaps between three or more objects along one axis. */
export interface DistributeOptions {
  /**
   * The objects to space out.
   * @pick node
   * @minItems 3
   */
  nodes: string[];
  /**
   * Along which axis.
   * @default "horizontal"
   */
  axis: "horizontal" | "vertical";
  /**
   * The gap between neighbours, from the first object on. Absent: the first and the last object stay, and the gaps
   * between them are equal.
   * @unit px
   */
  gap?: number;
}

/** Align: objects brought to one edge or centre line of the box around them, or of the artboard. */
export interface AlignOptions {
  /**
   * The objects to align.
   * @pick node
   * @minItems 1
   */
  nodes: string[];
  /**
   * The edge or centre line the objects are brought to.
   * @default "left"
   */
  edge: "left" | "centerH" | "right" | "top" | "middleV" | "bottom";
  /**
   * What they align to: the box around the objects, or the artboard. One object alone aligns to its artboard.
   * @default "selection"
   */
  to: "selection" | "artboard";
}

/**
 * Insert drawing: another drawing's first artboard on the artboard shown, in a new layer named after the file. A copy
 * holds each layer of the inserted drawing as a group; a link holds one `<link>` that names the file.
 */
export interface InsertDrawingOptions {
  /**
   * The drawing to insert: a `.draw.tsx` file, named by its path from this drawing's folder.
   * @pick drawing
   */
  drawing: string;
  /**
   * Copy: its shapes become shapes of this drawing, and a later change of the file does not show here. Link: this
   * drawing names the file and shows it as the file is each time this drawing is opened.
   * @default "copy"
   */
  mode: "copy" | "link";
}

/** Export: the drawing's artboards as PNG, WebP, SVG or PDF files, written beside the drawing. */
export interface ExportOptions {
  /**
   * The file format. A WebP is lossless: the same pixels as the PNG, in a smaller file. A PDF is vector, with its text
   * selectable.
   * @default "png"
   */
  format: "png" | "webp" | "svg" | "pdf";
  /**
   * Which artboards: one (`page`), or each one (a file each; a PDF's pages).
   * @default "current"
   */
  artboards: "current" | "all";
  /**
   * The artboard to export, counted from 1 as the status bar counts.
   * @integer
   * @minimum 1
   * @default 1
   * @showIf {"artboards": "current"}
   */
  page: number;
  /**
   * Pixels per document pixel of a PNG or a WebP.
   * @exclusiveMinimum 0
   * @maximum 8
   * @default 1
   * @showIf {"format": ["png", "webp"]}
   */
  scale: number;
}

/** What an operation needs from where it runs: the editor (its store and history) or the Worker (the loaded file). */
export interface DrawOperationContext {
  /** The drawing now. */
  graph(): OpGraph;
  /** The evaluated drawing of one artboard (its composite node). */
  evaluate(compositeId: string): DrawEvalResult;
  /** The polygon kernel (the host installs it: Draw does not depend on clipper). */
  geometry: GeometryOperatorRegistry;
  /** Replace the drawing as one step of its history, then select `select`. */
  commit(graph: OpGraph, select?: readonly string[]): void;
  /** The selected nodes (the editor's; none in the Worker). */
  selection(): readonly string[];
  /** The index of the artboard shown (0 in the Worker). */
  activePage(): number;
  /** Write the export files (a download in the editor; the Worker returns them). */
  exportPages(options: ExportOptions): unknown;
  /** Another drawing, read: the graph its code declares and the pixels its images name (by its own node ids). */
  openDrawing(ref: PackageRef): Promise<{ graph: OpGraph; rasters?: Record<string, RasterValue> }>;
  /** A layer was inserted: the editor makes it the active layer and holds the pixels of its images (by node id). */
  placed?(layer: string, rasters: Record<string, RasterValue>): void;
}

/** Coordinates written into the code file: two decimals are finer than a screen pixel at any zoom we offer. */
export const round2 = (v: number) => Math.round(v * 100) / 100;
export const roundPt = (p: Vec2): Vec2 => ({ x: round2(p.x), y: round2(p.y) });
export function roundSubpath(sp: SubPath): SubPath {
  return {
    start: roundPt(sp.start),
    segs: sp.segs.map((g) => ({ ...(g.c1 ? { c1: roundPt(g.c1) } : {}), ...(g.c2 ? { c2: roundPt(g.c2) } : {}), to: roundPt(g.to) })),
    closed: !!sp.closed,
  };
}

/** The paint of a node, to carry over when it becomes a path (Convert to path, the eraser, Pathfinder, Offset Path). */
export function paintParams(n: GraphNode): Record<string, unknown> {
  const p = literals(n);
  const out: Record<string, unknown> = { fill: p.fill ?? "none" };
  for (const k of ["strokeColor", "strokeWidth", "opacity"]) if (p[k] !== undefined && p[k] !== null) out[k] = p[k];
  // A path draws a stroke by default; a shape that drew none must say so, or its path gains one.
  const stroked = typeof p.strokeColor === "string" && !!p.strokeColor && typeof p.strokeWidth === "number" && p.strokeWidth > 0;
  if (n.type !== "path" && !stroked) out.strokeWidth = 0;
  return out;
}

/** A node's evaluated shapes, for the path operations. */
export function shapesOf(res: DrawEvalResult, graph: OpGraph, id: string): PathShape[] {
  const n = graph.nodes[id];
  if (!n) return [];
  if (n.type === "group") return connectedBindings(n, "children").flatMap((b) => shapesOf(res, graph, b.node));
  const v = res.outputs[id]?.out as Draw2DValue | undefined;
  return v && v.kind === "vector" ? v.shapes.filter((s) => !s.text) : [];
}

/** The shapes the eraser cuts: each becomes paths. Text, images and links are left whole. */
const ERASABLE = new Set(["rect", "ellipse", "polygon", "path"]);

export interface EraseResult {
  graph: OpGraph;
  changed: boolean;
  /** Compounds the eraser crossed and left whole: they hold a shape it cannot cut (text, an image, a link). */
  refused: string[];
}

/**
 * The eraser: `cut` (the region its stroke sweeps, page coordinates) taken out of the objects `ids`. A filled shape
 * loses the region, and each piece left is its own path. A shape with a stroke and no fill is cut along its line, and
 * each piece of the line is its own path. Every piece keeps the shape's fill, stroke and opacity, in its place in the
 * stacking order. A compound stays live: the region is cut out of each of its shapes, which draws the same result
 * (a difference distributes over unite, minus, intersect and exclude), and it goes only when nothing of it is left.
 */
export function eraseWith(geometry: GeometryOperatorRegistry, graph: OpGraph, res: DrawEvalResult, ids: readonly string[], cut: readonly Ring[]): EraseResult {
  let g = graph;
  let changed = false;
  const refused: string[] = [];
  /** `id` replaced by one path per piece, the first in its place and the others just above it. */
  const replaceByPieces = (id: string, pieces: SubPath[][]) => {
    const n = g.nodes[id]!;
    if (!pieces.length) {
      g = removeSubtree(g, id);
      return;
    }
    const swapped = replaceNode(g, id, "path", { ...paintParams(n), subpaths: pieces[0]!.map(roundSubpath) });
    if (!swapped) return;
    g = swapped.graph;
    const parent = parentOf(g, swapped.id);
    for (const piece of pieces.slice(1)) {
      if (!parent) break;
      const order = connectedBindings(g.nodes[parent], "children").map((b) => b.node).reverse();
      const added = addShape(g, parent, "path", { ...paintParams(n), subpaths: piece.map(roundSubpath) }, { x: 60, y: 60 });
      g = moveChildTo(added.graph, parent, "children", added.id, order.indexOf(swapped.id));
    }
  };
  /** The shapes a compound is made of, through its nested compounds and groups; null when one cannot be cut. */
  const operands = (id: string): string[] | null => {
    const n = g.nodes[id];
    if (!n) return [];
    if (ERASABLE.has(n.type)) return [id];
    if (n.type !== "compound" && n.type !== "group") return null;
    const out: string[] = [];
    for (const b of connectedBindings(n, "children")) {
      const sub = operands(b.node);
      if (!sub) return null;
      out.push(...sub);
    }
    return out;
  };
  for (const id of ids) {
    const n = g.nodes[id];
    if (!n) continue;
    if (n.type === "compound") {
      const left = cutShapes(geometry, shapesOf(res, g, id), cut);
      if (!left) continue;
      if (!left.length) {
        g = removeSubtree(g, id);
        changed = true;
        continue;
      }
      const parts = operands(id);
      if (!parts) {
        refused.push(id);
        continue;
      }
      // Inside a compound each shape stays one operand: its pieces are one path, so the operation keeps its order.
      for (const part of parts) {
        const rest = cutShapes(geometry, shapesOf(res, g, part), cut);
        if (!rest) continue;
        changed = true;
        if (!rest.length) g = removeSubtree(g, part);
        else g = replaceNode(g, part, "path", { ...paintParams(g.nodes[part]!), subpaths: rest.map(roundSubpath) })?.graph ?? g;
      }
      continue;
    }
    if (!ERASABLE.has(n.type)) continue;
    const shapes = shapesOf(res, g, id) as HitShape[];
    if (shapes.some((s) => !!s.fill && s.fill.kind !== "none")) {
      const left = cutShapes(geometry, shapes, cut);
      if (!left) continue;
      changed = true;
      replaceByPieces(id, left.length ? splitPieces(left) : []);
    } else if (shapes.some((s) => !!s.stroke && s.stroke.paint.kind !== "none" && s.stroke.width > 0)) {
      const left = cutStroke(shapes, cut);
      if (!left) continue;
      changed = true;
      replaceByPieces(id, left.map((sp) => [sp]));
    }
  }
  return { graph: g, changed, refused };
}

/** The artboard (composite node) a node is drawn on. */
export function artboardOf(graph: OpGraph, id: string): string | null {
  const seen = new Set<string>();
  for (let at: string | null = id; at && !seen.has(at); at = parentOf(graph, at)) {
    seen.add(at);
    if (graph.nodes[at]?.type === "composite") return at;
  }
  return null;
}

function evaluatedFor(ctx: DrawOperationContext, id: string): DrawEvalResult {
  const g = ctx.graph();
  const comp = artboardOf(g, id);
  if (!g.nodes[id] || !comp) throw new Error(`no object ${id} on an artboard`);
  return ctx.evaluate(comp);
}

export function offsetPathOf(ctx: DrawOperationContext, p: OffsetPathOptions): { id: string } {
  const g0 = ctx.graph();
  const node = g0.nodes[p.node];
  const shapes = node ? shapesOf(evaluatedFor(ctx, p.node), g0, p.node) : [];
  if (!node || !shapes.length) throw new Error(`${p.node} is not a shape`);
  const subs = offsetPath(ctx.geometry, shapes, p.distance, p.join);
  const parent = parentOf(g0, p.node);
  if (!parent) throw new Error(`${p.node} is in no layer`);
  if (!subs.length) throw new Error(`an offset of ${p.distance} leaves nothing of ${p.node}`);
  const order = connectedBindings(g0.nodes[parent], "children").map((b) => b.node).reverse();
  const added = addShape(g0, parent, "path", { ...paintParams(node), subpaths: subs.map(roundSubpath) }, { x: 60, y: 60 });
  ctx.commit(moveChildTo(added.graph, parent, "children", added.id, order.indexOf(p.node) + 1), [added.id]);
  return { id: added.id };
}

export function simplifyOf(ctx: DrawOperationContext, p: SimplifyOptions): { id: string; anchors: number } {
  const g = ctx.graph();
  const node = g.nodes[p.node];
  if (!node || node.type !== "path") throw new Error(`${p.node} is not a path`);
  const res = evaluatedFor(ctx, p.node);
  const subs = shapesOf(res, g, p.node).flatMap(placedSubpaths);
  const b = nodeBoundsOf(res, g, p.node);
  const tolerance = p.tolerance ?? Math.max(0.5, (b ? Math.hypot(b.w, b.h) : 100) * 0.004);
  const out = simplifyPath(subs, tolerance);
  if (!out.length) throw new Error(`simplifying ${p.node} leaves nothing`);
  ctx.commit(setLiterals(g, p.node, { subpaths: out.map(roundSubpath), rotation: undefined }), [p.node]);
  return { id: p.node, anchors: out.reduce((n, sp) => n + sp.segs.length + (sp.closed ? 0 : 1), 0) };
}

export function distributeOf(ctx: DrawOperationContext, p: DistributeOptions): { moved: number } {
  const g0 = ctx.graph();
  const h = p.axis === "horizontal";
  const boxes = p.nodes
    .map((id) => ({ id, box: g0.nodes[id] ? nodeBoundsOf(evaluatedFor(ctx, id), g0, id) : null }))
    .filter((x): x is { id: string; box: Bounds } => !!x.box)
    .sort((a, b) => (h ? a.box.x - b.box.x : a.box.y - b.box.y));
  if (boxes.length < 3) throw new Error("Distribute needs three or more objects with a size");
  const lo = (b: Bounds) => (h ? b.x : b.y), len = (b: Bounds) => (h ? b.w : b.h);
  const first = boxes[0]!.box, last = boxes[boxes.length - 1]!.box;
  const gap = p.gap ?? (lo(last) + len(last) - lo(first) - boxes.reduce((t, x) => t + len(x.box), 0)) / (boxes.length - 1);
  // A given gap moves every object after the first; equal gaps keep the last where it is.
  const moving = p.gap === undefined ? boxes.slice(1, -1) : boxes.slice(1);
  let g = g0;
  let at = lo(first) + len(first) + gap;
  let moved = 0;
  for (const { id, box } of moving) {
    const d = round2(at - lo(box));
    if (d) {
      g = transformSubtree(g, id, h ? translateAff(d, 0) : translateAff(0, d), snapshotParams(g, id));
      moved++;
    }
    at += len(box) + gap;
  }
  ctx.commit(g, p.nodes);
  return { moved };
}

export function alignOf(ctx: DrawOperationContext, p: AlignOptions): { moved: number } {
  const g0 = ctx.graph();
  const boxes = p.nodes
    .map((id) => ({ id, box: g0.nodes[id] ? nodeBoundsOf(evaluatedFor(ctx, id), g0, id) : null }))
    .filter((x): x is { id: string; box: Bounds } => !!x.box);
  if (!boxes.length) throw new Error("Align needs an object with a size");
  const x0 = Math.min(...boxes.map((b) => b.box.x)), y0 = Math.min(...boxes.map((b) => b.box.y));
  const around: Bounds = { x: x0, y: y0, w: Math.max(...boxes.map((b) => b.box.x + b.box.w)) - x0, h: Math.max(...boxes.map((b) => b.box.y + b.box.h)) - y0 };
  let g = g0;
  let moved = 0;
  for (const { id, box } of boxes) {
    const board = pageSize(g0, artboardOf(g0, id)!);
    const to = boxes.length === 1 || p.to === "artboard" ? { x: 0, y: 0, w: board.w, h: board.h } : around;
    const dx = round2(p.edge === "left" ? to.x - box.x : p.edge === "right" ? to.x + to.w - (box.x + box.w) : p.edge === "centerH" ? to.x + to.w / 2 - (box.x + box.w / 2) : 0);
    const dy = round2(p.edge === "top" ? to.y - box.y : p.edge === "bottom" ? to.y + to.h - (box.y + box.h) : p.edge === "middleV" ? to.y + to.h / 2 - (box.y + box.h / 2) : 0);
    if (!dx && !dy) continue;
    g = transformSubtree(g, id, translateAff(dx, dy), snapshotParams(g, id));
    moved++;
  }
  ctx.commit(g, p.nodes);
  return { moved };
}

/** A drawing named in a parameter, as a reference: an address (a library part) or a path from this drawing's folder. */
export function drawingRef(drawing: string): PackageRef {
  return { ...linkRef(drawing), name: drawingName(drawing) };
}

/**
 * A node copied from the drawing at `from`, as a node of this drawing. Its image file, and the drawing a link in it
 * names, are named from this drawing's folder (the copy names them from its own), and it is no element of this file
 * yet (the place it had in its own file says nothing here).
 */
function adopted(node: GraphNode, from: string | undefined): GraphNode {
  const asset = literals(node)[NODE_ASSET_PARAM] as { kind?: string; $file?: string } | undefined;
  const linked = isLink(node) ? linkOf(node).ref : undefined;
  const inputs =
    from && asset?.kind === "file" && asset.$file
      ? { ...node.inputs, [NODE_ASSET_PARAM]: { ...asset, $file: fromFolderOf(from, asset.$file) } }
      : from && linked?.path
        ? { ...node.inputs, [INSTANCE_REF_KEY]: { ...linked, path: fromFolderOf(from, linked.path) } }
        : node.inputs;
  const { source: _source, sources: _sources, ...meta } = (node.meta ?? {}) as Record<string, unknown>;
  const { meta: _meta, ...rest } = node;
  return { ...rest, inputs, ...(Object.keys(meta).length ? { meta } : {}) };
}

export async function insertDrawingOf(ctx: DrawOperationContext, p: InsertDrawingOptions): Promise<{ layer: string; groups?: number; link?: string }> {
  const ref = drawingRef(p.drawing);
  // A link reads the file too: a link to a file that is not a drawing is refused here, not shown empty later.
  const sub = await ctx.openDrawing(ref);
  const g0 = ctx.graph();
  const comp = listPages(g0)[ctx.activePage()]?.compositeId;
  if (!comp) throw new Error("the drawing has no artboard");
  if (p.mode === "link") {
    const made = addLayer(g0, comp, ref.name ?? p.drawing);
    const node = linkNode(newNodeId("link"), p.drawing);
    const g = appendChannel({ ...made.graph, nodes: { ...made.graph.nodes, [node.id]: node } }, node.id, "out", made.id, "children");
    ctx.commit(g, [node.id]);
    ctx.placed?.(made.id, {});
    return { layer: made.id, link: node.id };
  }
  const board = sub.graph.nodes[compositeId(sub.graph)];
  const layers = board ? connectedBindings(board, "layers").map((b) => b.node) : [];
  // Only what the inserted artboard's layers hold: its composite (the page itself) and its other artboards stay out.
  const held = new Set<string>();
  const hold = (id: string) => {
    const n = sub.graph.nodes[id];
    if (!n || held.has(id)) return;
    held.add(id);
    for (const v of Object.values(n.inputs)) if (isWire(v)) hold(v.wire.node);
  };
  layers.forEach(hold);
  if (!held.size) throw new Error(`${p.drawing} has nothing to insert`);
  const ns = newNodeId("ins");
  const part: OpGraph = { ...sub.graph, nodes: Object.fromEntries([...held].map((id) => [id, sub.graph.nodes[id]!])), outputs: layers };
  const merged = mergeSubGraph(g0, part, { namespace: ns });
  const nodes = { ...merged.graph.nodes };
  for (const id of held) nodes[`${ns}__${id}`] = adopted(nodes[`${ns}__${id}`]!, ref.path);
  const layer = addLayer({ ...merged.graph, nodes }, comp, ref.name ?? p.drawing);
  let g = layer.graph;
  for (const id of merged.rootNodeIds) g = appendChannel(g, id, "out", layer.id, "children");
  ctx.commit(g, [layer.id]);
  ctx.placed?.(layer.id, Object.fromEntries(Object.entries(sub.rasters ?? {}).filter(([id]) => held.has(id)).map(([id, rv]) => [`${ns}__${id}`, rv])));
  return { layer: layer.id, groups: layers.length };
}
