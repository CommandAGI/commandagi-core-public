/**
 * THE DRAW SCENE COMPILER — the one place a Draw op-graph becomes something a renderer can draw.
 *
 * Draw used to have TWO renderers with two different fidelity envelopes over one document:
 *
 *   `graph/raster.ts`  a pure, DOM-free rasterizer: text was a filled BOX, gradients were sampled by
 *                      hand, patterns collapsed to nothing, rotation of a placed image was dropped.
 *   `graphRender.ts`   a browser Canvas2D renderer: real glyphs, real gradients, real patterns.
 *
 * So the same drawing looked one way in the editor and another way in the server eval that graded it,
 * and neither renderer could say which of the two you were looking at. Both are gone. This file
 * compiles the graph into a `Scene2D`, and every surface — the editor viewport, page thumbnails,
 * Present, PNG export, the eval Lambda, the agent's inspection tools — renders THAT, through a
 * `@commandagi/2d-core` backend that declares its capabilities and reports what it could not do.
 *
 * Text goes through the shared `layoutText`, so a line breaks in the same place everywhere. What a
 * particular backend can do with the resulting glyphs is a backend fact, and it is in the report.
 */

import { type GraphNode, type OpGraph } from "@commandagi/document/graph/types";
import { parseCssColor, parseCssGradient, type Rgba } from "@commandagi/2d-core/color";
import type { BlendMode } from "@commandagi/2d-core/color";
import { isBlendMode } from "@commandagi/2d-core/color";
import {
  fromTRS,
  type Mat2D,
  type Path,
  type Rect,
  type SubPath as GSubPath,
} from "@commandagi/2d-core/2d/geometry";
import {
  emptyScene,
  group as sceneGroup,
  imageNode,
  pathNode,
  textNode,
  type ImageRef,
  type Paint as ScenePaint,
  type Scene2D,
  type SceneNode,
  type Stroke as SceneStroke,
} from "@commandagi/2d-core/2d/scene";
import { layoutText, type FontMetricsProvider, type ParagraphStyle, type TextBlock } from "@commandagi/2d-core/text";
import type { Paint, StrokeStyle, SubPath } from "./types.js";
import type { Draw2DValue, RasterValue, ShapeText, VectorValue, VShape } from "./graph/values.js";
import { rasterHeight, rasterWidth } from "./graph/values.js";
import { layerNodeIds, nodeValue, pageBackgroundOf, pageSizeOf, type DrawEvalResult } from "./graph/document.js";

import { literals, connectedBindings } from "@commandagi/document/graph";
export interface CompileSceneOptions {
  /** Metrics provider for text layout. Omit for the deterministic built-in (AFM) provider. */
  metrics?: FontMetricsProvider;
  /** Hide one node — a text node being edited in place by the browser editor. */
  skipId?: string;
  /** Live pixels for raster-source nodes, keyed by node id, as `evaluateDrawGraph` was given them. */
  images?: Record<string, ImageRef>;
}

// ── paint and stroke ──────────────────────────────────────────────────────────────────────────────

const BLACK: Rgba = [0, 0, 0, 1];

/**
 * A Draw `Paint` becomes a graphics `Paint`.
 *
 * The gradient case is the one that changed behaviour: Draw's own colour parser understood hex and
 * nothing else, so `linear-gradient(...)`, `rgb()` and every CSS named colour resolved to opaque black
 * without a word. Now an unparseable stop makes the whole gradient fall back to its first parseable
 * colour AND that is visible in the scene, rather than being a black rectangle nobody can explain.
 */
export function toScenePaint(p: Paint | undefined, images?: Record<string, ImageRef>): ScenePaint {
  if (!p) return { kind: "none" };
  switch (p.kind) {
    case "none":
      return { kind: "none" };
    case "solid": {
      const c = parseCssColor(p.color);
      if (!c) {
        // A CSS gradient authored into a `color` field — legal in the deck/HTML world Draw imports from.
        const g = parseCssGradient(p.color);
        if (g) {
          return {
            kind: "linear",
            from: { x: 0, y: 0 },
            to: { x: Math.cos(g.angleTurns * Math.PI * 2), y: Math.sin(g.angleTurns * Math.PI * 2) },
            stops: g.stops,
          };
        }
        return { kind: "solid", color: BLACK };
      }
      const alpha = p.opacity != null ? c[3] * Math.max(0, Math.min(1, p.opacity)) : c[3];
      return { kind: "solid", color: [c[0], c[1], c[2], alpha] };
    }
    case "linear":
      return {
        kind: "linear",
        from: p.from,
        to: p.to,
        stops: p.stops.map((s) => ({ offset: s.offset, color: parseCssColor(s.color) ?? BLACK })),
      };
    case "radial":
      return {
        kind: "radial",
        center: p.center,
        radius: p.radius,
        stops: p.stops.map((s) => ({ offset: s.offset, color: parseCssColor(s.color) ?? BLACK })),
      };
    case "pattern": {
      const image = images?.[p.assetId] ?? { id: p.assetId };
      const scale = p.scale && p.scale > 0 ? p.scale : 1;
      return {
        kind: "pattern",
        image,
        repeat: "repeat",
        opacity: p.opacity,
        ...(scale !== 1 ? { transform: [scale, 0, 0, scale, 0, 0] as Mat2D } : {}),
      };
    }
  }
}

export function toSceneStroke(
  s: StrokeStyle | undefined,
  images?: Record<string, ImageRef>,
): SceneStroke | undefined {
  if (!s || s.paint.kind === "none") return undefined;
  return {
    paint: toScenePaint(s.paint, images),
    width: s.width,
    cap: s.cap,
    join: s.join,
    dash: s.dash,
  };
}

function toGeometrySubPath(sp: SubPath): GSubPath {
  return {
    start: sp.start,
    // Omitted rather than set to `undefined`, so this and `fromGeometrySubPath` are exact inverses and
    // a test can say so with a deep-equal instead of a hand-written comparison.
    ...(sp.closed ? { closed: true } : {}),
    segments: sp.segs.map((seg) => ({
      to: seg.to,
      ...(seg.c1 ? { c1: seg.c1 } : {}),
      ...(seg.c2 ? { c2: seg.c2 } : {}),
    })),
  };
}

export function toScenePath(shape: VShape): Path {
  return { subpaths: shape.subpaths.map(toGeometrySubPath) };
}

/**
 * The inverse: a substrate `SubPath` as Draw's document shape.
 *
 * The two differ only in the name of one field (`segs` vs `segments`) — Draw's is the SERIALIZED name,
 * held by every drawing, which is the whole reason it has not simply been renamed to match. So the
 * conversion is here, next to its inverse, rather than open-coded at each importer: `ui/loader.ts`
 * needs it for SVG import, and anything else that builds Draw geometry from the substrate will too.
 */
export function fromGeometrySubPath(sp: GSubPath): SubPath {
  return {
    start: sp.start,
    ...(sp.closed ? { closed: true } : {}),
    segs: sp.segments.map((seg) => ({
      to: seg.to,
      ...(seg.c1 ? { c1: seg.c1 } : {}),
      ...(seg.c2 ? { c2: seg.c2 } : {}),
    })),
  };
}

/** Canvas's composite-operation vocabulary, narrowed to what a scene node can express. */
function blendOf(mode: string | undefined): { blend?: BlendMode; erase?: boolean } {
  if (!mode || mode === "source-over" || mode === "normal") return {};
  if (mode === "destination-out") return { erase: true };
  if (isBlendMode(mode)) return { blend: mode };
  return {};
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * A `ShapeText` payload becomes a real `TextLayoutPlan`.
 *
 * Every field the payload carries — wrap width, leading, tracking, kerning, alignment, indents and
 * paragraph spacing — reaches the one layout. `w` absent means no wrapping.
 */
function paragraphOf(text: ShapeText): ParagraphStyle | undefined {
  const p: ParagraphStyle = {
    ...(text.indentLeft ? { indentLeft: text.indentLeft } : {}),
    ...(text.indentRight ? { indentRight: text.indentRight } : {}),
    ...(text.indentFirst ? { firstLineIndent: text.indentFirst } : {}),
    ...(text.spaceBefore ? { spaceBefore: text.spaceBefore } : {}),
    ...(text.spaceAfter ? { spaceAfter: text.spaceAfter } : {}),
  };
  return Object.keys(p).length ? p : undefined;
}

/** Auto leading, as a multiple of the size. */
export const AUTO_LEADING = 1.2;

export function textBlockOf(text: ShapeText, fill: Rgba): TextBlock {
  return {
    runs: [
      {
        text: text.value,
        style: {
          font: {
            family: text.family,
            weight: text.weight ?? 400,
            style: text.italic ? "italic" : "normal",
          },
          sizePx: text.size,
          // Leading is px between baselines; the layout takes it as a multiple of the size.
          // Auto leading is Illustrator's: 120% of the size (what Character shows for it).
          lineHeight: text.leading != null ? text.leading / text.size : AUTO_LEADING,
          ...(text.tracking ? { letterSpacing: (text.tracking * text.size) / 1000 } : {}),
          ...(text.kerning ? { kerning: text.kerning } : {}),
          color: fill,
        },
      },
    ],
    align: text.align ?? "left",
    direction: "auto",
    verticalAlign: "top",
    overflow: "visible",
    ...(text.w != null ? { width: text.w } : {}),
    ...(paragraphOf(text) ? { paragraph: paragraphOf(text) } : {}),
  };
}

// ── shapes -> scene nodes ─────────────────────────────────────────────────────────────────────────

let shapeSeq = 0;

export function shapeToNode(
  shape: VShape,
  idPrefix: string,
  options: CompileSceneOptions = {},
): SceneNode {
  let node = drawnNode(shape, idPrefix, options);
  // A clipping mask is in page coordinates, so it rides on a group with no transform of its own; one group per
  // region, innermost first, so a mask inside a mask clips by both.
  for (const region of shape.clip ?? [])
    node = sceneGroup(`${node.id}:clip`, [node], {
      clip: { subpaths: region.map((sp) => toGeometrySubPath({ ...sp, closed: true })) },
      clipRule: "nonzero",
      source: { domain: "draw", node: idPrefix },
    });
  return node;
}

function drawnNode(shape: VShape, idPrefix: string, options: CompileSceneOptions): SceneNode {
  const id = `${idPrefix}/${shapeSeq++}`;
  const transform = shape.transform ? fromTRS(shape.transform) : undefined;
  const { blend, erase } = blendOf(shape.blend);
  const base = {
    transform,
    opacity: shape.opacity,
    blend,
    erase,
    source: { domain: "draw", node: idPrefix },
  };

  if (shape.text) {
    const fill = shape.fill ? (paintColorOf(shape.fill) ?? [0.07, 0.07, 0.07, 1]) : [0.07, 0.07, 0.07, 1];
    const layout = layoutText(textBlockOf(shape.text, fill as Rgba), { provider: options.metrics });
    const origin = shape.subpaths[0]?.start ?? { x: 0, y: 0 };
    return textNode(id, layout, origin, {
      ...base,
      fill: { kind: "solid", color: fill as Rgba },
      label: shape.text.value,
      role: "text",
    });
  }

  return pathNode(id, toScenePath(shape), {
    ...base,
    fill: shape.fill ? toScenePaint(shape.fill, options.images) : undefined,
    stroke: toSceneStroke(shape.stroke, options.images),
  });
}

function paintColorOf(p: Paint): Rgba | null {
  if (p.kind === "solid") return parseCssColor(p.color);
  if ((p.kind === "linear" || p.kind === "radial") && p.stops.length)
    return parseCssColor(p.stops[0]!.color);
  return null;
}

/** A raster value becomes an image node placed over the document (honouring its own transform). */
export function rasterToNode(
  value: RasterValue,
  id: string,
  docWidth: number,
  docHeight: number,
  images?: Record<string, ImageRef>,
): SceneNode {
  const width = rasterWidth(value);
  const height = rasterHeight(value);
  const rect: Rect = { x: 0, y: 0, width: docWidth, height: docHeight };
  const { blend, erase } = blendOf(value.blend);
  const ref: ImageRef = images?.[id] ?? { id, width, height };
  return imageNode(id, ref, rect, {
    transform: value.transform ? fromTRS(value.transform) : undefined,
    blend,
    erase,
    source: { domain: "draw", node: id },
  });
}

/**
 * A vector value's scene nodes: the fragment a substrate builder already compiled when it carries one (a
 * `sketch` node's `sketchToScene2D` drawing, `./graph/sketch.ts`), else one node per shape. EVERY render
 * path goes through here — the page compiler below and the evaluator's raster coercion in
 * `./graph/context.ts` — so a sketch is drawn by graphics' one sketch renderer wherever it is drawn.
 */
export function vectorNodes(
  value: VectorValue,
  idPrefix: string,
  options: CompileSceneOptions = {},
): SceneNode[] {
  if (value.scene) return [value.scene];
  return value.shapes.map((shape) => shapeToNode(shape, idPrefix, options));
}

/** One evaluated value becomes scene nodes. */
export function valueToNodes(
  value: Draw2DValue,
  id: string,
  docWidth: number,
  docHeight: number,
  options: CompileSceneOptions = {},
): SceneNode[] {
  if (value.kind === "vector") return vectorNodes(value, id, options);
  return [rasterToNode(value, id, docWidth, docHeight, options.images)];
}

// ── the page compiler ─────────────────────────────────────────────────────────────────────────────

/**
 * Compile one page (a terminal `composite` node) into a `Scene2D`.
 *
 * The structure mirrors the document exactly: each top-level LAYER (a `group` feeding the composite) is
 * an isolated scene group carrying that layer's blend and opacity, so an eraser stroke's
 * `destination-out` and the layer's blend stay scoped to the layer — which is what the browser renderer
 * used a per-layer offscreen canvas for, expressed as data instead of as a canvas.
 */
export function compileScene(
  graph: OpGraph,
  res: DrawEvalResult,
  compId: string,
  options: CompileSceneOptions = {},
): Scene2D {
  const size = pageSizeOf(graph, compId);
  const scene = emptyScene({ x: 0, y: 0, width: size.w, height: size.h });
  scene.unit = "px";
  scene.source = { domain: "draw", document: graph.id, node: compId };

  const bg = pageBackgroundOf(graph, compId);
  if (bg && bg !== "none") {
    const color = parseCssColor(bg);
    if (color) scene.background = { kind: "solid", color };
  }

  for (const layerId of layerNodeIds(graph, compId)) {
    const node = graph.nodes[layerId];
    if (!node || node.disabled || literals(node).visible === false) continue;

    // A layer feeding the composite is USUALLY a `group` — that is what the editor creates — but the
    // authoring SDK and every agent tool can wire a shape straight in, and `appendLayer` does exactly
    // that. Both are legal documents, so both are compiled; treating only groups as layers is how a
    // whole class of programmatically-built drawing renders blank.
    const { blend, erase } = blendOf(
      typeof literals(node).blend === "string" ? (literals(node).blend as string) : undefined,
    );
    const opacity = typeof literals(node).opacity === "number" ? (literals(node).opacity as number) : 1;

    if (node.type === "group") {
      const children = groupChildren(graph, res, node, size, options);
      if (!children.length) continue;
      scene.nodes.push(
        sceneGroup(layerId, children, {
          opacity,
          blend,
          erase,
          isolate: true,
          label: node.label,
          source: { domain: "draw", node: layerId },
        }),
      );
      continue;
    }

    const value = nodeValue(res, layerId);
    if (!value) continue;
    const nodes = valueToNodes(value, layerId, size.w, size.h, options);
    if (!nodes.length) continue;
    // Still isolated: a bare layer's blend and opacity apply to the layer as a whole, exactly as a
    // group's do, and an eraser among its shapes must stay scoped to it.
    scene.nodes.push(
      sceneGroup(`${layerId}:layer`, nodes, {
        opacity,
        blend,
        erase,
        isolate: true,
        label: node.label,
        source: { domain: "draw", node: layerId },
      }),
    );
  }
  return scene;
}

function groupChildren(
  graph: OpGraph,
  res: DrawEvalResult,
  group: GraphNode,
  size: { w: number; h: number },
  options: CompileSceneOptions,
): SceneNode[] {
  const out: SceneNode[] = [];
  for (const b of connectedBindings(group, "children")) {
    const child = graph.nodes[b.node];
    if (!child || child.disabled || child.id === options.skipId) continue;
    if (child.type === "group") {
      if (literals(child).visible === false) continue;
      const nested = groupChildren(graph, res, child, size, options);
      if (!nested.length) continue;
      const { blend, erase } = blendOf(
        typeof literals(child).blend === "string" ? (literals(child).blend as string) : undefined,
      );
      out.push(
        sceneGroup(child.id, nested, {
          opacity: typeof literals(child).opacity === "number" ? (literals(child).opacity as number) : 1,
          blend,
          erase,
          isolate: true,
          label: child.label,
          source: { domain: "draw", node: child.id },
        }),
      );
      continue;
    }
    const value = nodeValue(res, child.id);
    if (!value) continue;
    const nodes = valueToNodes(value, child.id, size.w, size.h, options);
    // A shape's own opacity (Properties' Appearance) applies to it as a whole, fill and stroke together.
    const opacity = literals(child).opacity;
    if (typeof opacity === "number" && opacity < 1 && nodes.length)
      out.push(sceneGroup(`${child.id}:opacity`, nodes, { opacity: Math.max(0, opacity), isolate: true, source: { domain: "draw", node: child.id } }));
    else out.push(...nodes);
  }
  return out;
}
