/**
 * SCENE2D — the backend-independent visual result.
 *
 * The layer the whole refactor turns on. A domain document says what the AUTHOR made; a `Scene2D` says
 * what it LOOKS like, with no reference to a drawing API. Draw's op-graph, Photo's stack, Paint's
 * stroke chains, a deck slide, a video overlay, an EDA projection and a 3D decal source all compile to
 * this, and every backend consumes it.
 *
 * Two rules keep it from becoming a union of everything:
 *
 * 1. A scene is an EXECUTION VALUE, not a persisted document. Nothing round-trips through it, so it
 *    never has to carry a field only to preserve it.
 * 2. A field belongs here only if MORE THAN ONE domain sets it and MORE THAN ONE backend reads it.
 *    Anything else belongs in the domain's compiler output as an effect or a renderable reference.
 */

import type { BlendMode } from "../color/blend.js";
import type { Rgba } from "../color/css.js";
import { digest } from "../digest.js";
import type { TextLayoutPlan } from "../text/types.js";
import {
  pathBounds,
  transformRect,
  unionRects,
  type FillRule,
  type LineCap,
  type LineJoin,
  type Mat2D,
  type Path,
  type Rect,
  type Vec2,
} from "./geometry.js";

// ── paint ─────────────────────────────────────────────────────────────────────────────────────────

export interface GradientStop {
  offset: number;
  color: Rgba;
}

export type GradientSpread = "pad" | "repeat" | "reflect";

/** A reference to pixels the runtime resolves — never the pixels themselves, so a scene stays cheap. */
export interface ImageRef {
  /** How the runtime finds it: an asset id, a drive locator, a node id. Opaque to this package. */
  id: string;
  /** Content digest, when known. Participates in cache identity. */
  digest?: string;
  /** Intrinsic size, when known. */
  width?: number;
  height?: number;
  /**
   * A URL or data URI a VECTOR backend can emit verbatim, without decoding the bytes.
   *
   * The case this exists for: an SVG or HTML export of a slide that references `https://…/photo.jpg`.
   * A raster backend must decode those bytes to composite them, and this package decodes PNG only — so
   * without an `href` the only honest options were to drop the image or to place it outside the scene
   * and report the z-order cost. A vector backend has a third: hand the reference straight through,
   * which is both cheaper and more faithful than a re-encode would have been.
   *
   * A RASTER backend still needs real pixels and will report `image-not-decodable` when all it has is
   * an href. That asymmetry is the honest one: SVG genuinely can express this and a compositor cannot.
   */
  href?: string;
}

export type Paint =
  | { kind: "none" }
  | { kind: "solid"; color: Rgba }
  | {
      kind: "linear";
      from: Vec2;
      to: Vec2;
      stops: GradientStop[];
      spread?: GradientSpread;
      transform?: Mat2D;
    }
  | {
      kind: "radial";
      center: Vec2;
      radius: number;
      /** The focal point for a "conical" radial (SVG's fx/fy). Defaults to `center`. */
      focal?: Vec2;
      stops: GradientStop[];
      spread?: GradientSpread;
      transform?: Mat2D;
    }
  | { kind: "conic"; center: Vec2; startAngle: number; stops: GradientStop[]; transform?: Mat2D }
  | {
      kind: "pattern";
      image: ImageRef;
      transform?: Mat2D;
      repeat?: "repeat" | "repeat-x" | "repeat-y" | "no-repeat";
      opacity?: number;
    };

export const NO_PAINT: Paint = { kind: "none" };
export const solid = (color: Rgba): Paint => ({ kind: "solid", color });

export interface Stroke {
  paint: Paint;
  width: number;
  cap?: LineCap;
  join?: LineJoin;
  miterLimit?: number;
  dash?: number[];
  dashOffset?: number;
  /** Where the stroke sits relative to the path. `center` is what every 2D API does natively; the other
   *  two are expressed by offsetting the path, and a backend that cannot must report it. */
  align?: "center" | "inside" | "outside";
}

// ── effects ───────────────────────────────────────────────────────────────────────────────────────

export type Effect =
  /** `radius` is a STANDARD DEVIATION (SVG `stdDeviation`, CSS `blur(<length>)`), not a kernel
   *  half-width — so a scene blur and the same blur in a browser are the same blur. */
  | { kind: "blur"; radius: number }
  | { kind: "drop-shadow"; dx: number; dy: number; blur: number; color: Rgba; spread?: number }
  | { kind: "inner-shadow"; dx: number; dy: number; blur: number; color: Rgba }
  | {
      /** A SEMANTIC OPERATOR from `../operators` — the seam where an exact CPU filter, a WebGPU kernel
       *  and a learned remote model are three implementations of one authored intent. */
      kind: "operator";
      operator: string;
      params: Record<string, unknown>;
      /** When the author pinned a materialized result, its asset — reopening must not re-run a
       *  nondeterministic model. */
      materialized?: ImageRef;
    };

// ── nodes ─────────────────────────────────────────────────────────────────────────────────────────

/** Where a node came from, so a hit test can answer "which document node is this". */
export interface SceneProvenance {
  /** The document that produced it — a locator, or absent for the document being compiled. */
  document?: string;
  /** The node/element id inside that document. */
  node?: string;
  /** The domain that compiled it: `draw`, `photo`, `deck`, `eda`, ... */
  domain?: string;
}

export interface SceneNodeBase {
  /** Stable across recompiles of the same source — this is what makes selection and caching work. */
  id: string;
  source?: SceneProvenance;
  transform?: Mat2D;
  opacity?: number;
  blend?: BlendMode;
  /** `destination-out` at scene level: an eraser. Kept separate from `blend` because it is not one. */
  erase?: boolean;
  visible?: boolean;
  /** Clip path, in this node's LOCAL space (before `transform`). */
  clip?: Path;
  clipRule?: FillRule;
  /** A mask subtree. `maskType` decides whether its luminance or its alpha is the coverage. */
  mask?: SceneNode;
  maskType?: "luminance" | "alpha";
  effects?: Effect[];
  /** Exact bounds when the compiler can state them; `boundsApproximate` when it cannot. A backend that
   *  needs exact bounds and gets an approximation must report it rather than pretend. */
  bounds?: Rect;
  boundsApproximate?: boolean;
  /** Accessible name, carried to SVG `<title>`, PDF structure and PPTX alt text. */
  label?: string;
  role?: string;
}

export interface SceneGroup extends SceneNodeBase {
  kind: "group";
  /** Ordered back to front. */
  children: SceneNode[];
  /** Composite the children into their own buffer before applying blend/opacity/effects. Required for a
   *  group blend mode to mean what the author expects. */
  isolate?: boolean;
}

export interface ScenePath extends SceneNodeBase {
  kind: "path";
  path: Path;
  fill?: Paint;
  fillRule?: FillRule;
  stroke?: Stroke;
}

/**
 * How a source's intrinsic box maps into a node's placement `rect`. Same four words as CSS
 * `object-fit`, same meanings, and deliberately so — every authoring app already speaks them.
 *
 *   fill     stretch to the rect exactly; aspect ratio is not preserved. THE DEFAULT.
 *   contain  scale uniformly until the whole source fits inside the rect; centred, may letterbox.
 *   cover    scale uniformly until the source covers the rect; centred, overflow is CLIPPED.
 *   none     draw at intrinsic size; centred, and clipped if it is larger than the rect.
 */
export type SceneFit = "fill" | "contain" | "cover" | "none";

export interface SceneImage extends SceneNodeBase {
  kind: "image";
  image: ImageRef;
  /** Destination rect in local space. */
  rect: Rect;
  /** Source-space crop, in the image's own pixels. */
  crop?: Rect;
  fit?: SceneFit;
  /** How to sample when scaled. `auto` lets the backend choose and report what it chose. */
  sampling?: "auto" | "nearest" | "bilinear" | "box";
}

export interface SceneText extends SceneNodeBase {
  kind: "text";
  /** THE canonical layout — never a string plus a font. A backend rasterizes these glyphs where the
   *  plan puts them, or it declares that it does its own layout and reports the drift. */
  layout: TextLayoutPlan;
  /** Origin of the layout's block coordinate space, in this node's local space. */
  origin: Vec2;
  /** Fill for glyphs whose style has no colour of its own. */
  fill?: Paint;
  stroke?: Stroke;
}

/**
 * A LIVE REFERENCE to another document's rendered result.
 *
 * This is what makes cross-app composition real: a deck slide instances a drawing's artboard, a video
 * track animates the same artboard, a 3D material uses it as a decal, an EDA report instances a
 * schematic projection — and none of them COPIES it. The source stays editable; changing it
 * invalidates the render without rewriting a single consumer.
 */
export interface RenderableRef {
  /** How to find the source document. A drive path, a URL, a package-relative locator. */
  locator: string;
  /** Content digest of the source document. Part of the consumer's cache key — this is the whole
   *  mechanism by which "the source changed" propagates. */
  digest?: string;
  fileKind?: string;
  /** Which artboard / page / slide / view inside the source. */
  view?: string;
  /** What the consumer wants back. `auto` lets the runtime pick and REPORT what it picked. */
  representation?: "vector" | "raster" | "auto";
  /** Parameter overrides applied to the source before rendering (a template instanced with new text). */
  overrides?: Record<string, unknown>;
}

export interface SceneRenderable extends SceneNodeBase {
  kind: "renderable";
  ref: RenderableRef;
  rect: Rect;
  fit?: SceneFit;
  crop?: Rect;
}

export type SceneNode = SceneGroup | ScenePath | SceneImage | SceneText | SceneRenderable;

// ── the scene ─────────────────────────────────────────────────────────────────────────────────────

/** What one unit of scene space MEANS. A PDF exporter must know; a canvas does not care. */
export type SceneUnit = "px" | "pt" | "mm" | "in" | "slide" | "uv" | "mil" | "mm-pcb";

export interface Scene2D {
  /** The artboard / page / frame bounds, in scene units. */
  bounds: Rect;
  background?: Paint;
  /** Ordered back to front. */
  nodes: SceneNode[];
  unit?: SceneUnit;
  /** Dots per inch for `px` scenes, so a print export knows the physical size. */
  dpi?: number;
  /** Where this scene came from, for reports and for round-tripping selection back to a document. */
  source?: SceneProvenance;
}

export const emptyScene = (bounds: Rect): Scene2D => ({ bounds, nodes: [] });

// ── bounds ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The bounds of a node in its PARENT's space. Uses a declared `bounds` when the compiler set one,
 * otherwise derives it — and marks the result approximate exactly when it is (a blur or shadow grows
 * the ink beyond the geometry; a renderable reference's true extent needs the source document).
 */
export function nodeBounds(node: SceneNode): { rect: Rect | null; approximate: boolean } {
  let rect: Rect | null = node.bounds ?? null;
  let approximate = node.boundsApproximate ?? false;

  if (!rect) {
    switch (node.kind) {
      case "group": {
        let acc: Rect | null = null;
        for (const child of node.children) {
          const b = nodeBounds(child);
          if (b.approximate) approximate = true;
          acc = unionRects(acc, b.rect);
        }
        rect = acc;
        break;
      }
      case "path": {
        rect = pathBounds(node.path);
        if (rect && node.stroke && node.stroke.width > 0) {
          const half = node.stroke.width / 2;
          rect = {
            x: rect.x - half,
            y: rect.y - half,
            width: rect.width + node.stroke.width,
            height: rect.height + node.stroke.width,
          };
          // A miter join can extend past half the stroke width; without solving the joins this is a
          // lower bound, so say so instead of claiming exactness.
          if ((node.stroke.join ?? "miter") === "miter") approximate = true;
        }
        break;
      }
      case "image":
      case "renderable":
        rect = node.rect;
        if (node.kind === "renderable") approximate = true;
        break;
      case "text":
        rect = {
          x: node.origin.x,
          y: node.origin.y,
          width: node.layout.width,
          height: node.layout.height,
        };
        // Glyph ink can exceed the line box (a descender, an accent); the layout is exact, the INK is
        // not, and only a real rasterizer knows.
        approximate = true;
        break;
    }
  }

  if (rect && node.clip) {
    const clip = pathBounds(node.clip);
    if (clip) {
      const x = Math.max(rect.x, clip.x);
      const y = Math.max(rect.y, clip.y);
      const w = Math.min(rect.x + rect.width, clip.x + clip.width) - x;
      const h = Math.min(rect.y + rect.height, clip.y + clip.height) - y;
      rect = w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
    }
  }
  if (rect) {
    for (const effect of node.effects ?? []) {
      switch (effect.kind) {
        case "blur":
          rect = grow(rect, effect.radius * 3);
          approximate = true;
          break;
        case "drop-shadow":
          rect = unionRects(rect, grow(offset(rect, effect.dx, effect.dy), effect.blur * 3 + (effect.spread ?? 0)))!;
          approximate = true;
          break;
        case "inner-shadow":
          break;
        case "operator":
          // A learned or remote operator's extent is not knowable without running it.
          approximate = true;
          break;
      }
    }
  }
  if (rect && node.transform) rect = transformRect(node.transform, rect);
  return { rect, approximate };
}

const grow = (r: Rect, n: number): Rect => ({
  x: r.x - n,
  y: r.y - n,
  width: r.width + 2 * n,
  height: r.height + 2 * n,
});
const offset = (r: Rect, dx: number, dy: number): Rect => ({ ...r, x: r.x + dx, y: r.y + dy });

export function sceneBounds(scene: Scene2D): { rect: Rect | null; approximate: boolean } {
  let acc: Rect | null = null;
  let approximate = false;
  for (const node of scene.nodes) {
    const b = nodeBounds(node);
    if (b.approximate) approximate = true;
    acc = unionRects(acc, b.rect);
  }
  return { rect: acc, approximate };
}

// ── traversal ─────────────────────────────────────────────────────────────────────────────────────

/** Depth-first, back to front, with the accumulated transform. The one walk every backend does. */
export function* walkScene(
  nodes: readonly SceneNode[],
  parent: Mat2D = [1, 0, 0, 1, 0, 0],
): Generator<{ node: SceneNode; worldTransform: Mat2D; depth: number }> {
  yield* walk(nodes, parent, 0);
}

function* walk(
  nodes: readonly SceneNode[],
  parent: Mat2D,
  depth: number,
): Generator<{ node: SceneNode; worldTransform: Mat2D; depth: number }> {
  for (const node of nodes) {
    if (node.visible === false) continue;
    const world = node.transform ? multiplyMat(parent, node.transform) : parent;
    yield { node, worldTransform: world, depth };
    if (node.kind === "group") yield* walk(node.children, world, depth + 1);
  }
}

function multiplyMat(a: Mat2D, b: Mat2D): Mat2D {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/**
 * EVERY dependency a scene carries — THE walk that answers "what must be resolved before this scene can
 * be drawn, and what enters its identity". `planDependencies` (./composition.ts) calls exactly this
 * for a `scene` plan node, so a plan and a bare scene can never disagree about what a scene depends on.
 * There was a second, private copy of this walk inside `planDependencies`, and the two disagreed in both
 * directions: that one missed `effects` and a text node's paints, this one missed masks.
 *
 * Three rules, each one a bug that was found here:
 *
 *  - TOTAL over every dependency-bearing field: `effects` (a materialized operator result is an ASSET;
 *    an unmaterialized one is an IMPLEMENTATION the resolver picks at run time), `mask` (a whole
 *    subtree, drawn from the same vocabulary and able to reference the same assets), a text node's own
 *    paints as well as its faces, group children, and the scene background.
 *  - HIDDEN NODES COUNT. This is deliberately NOT `walkScene`, which is the DRAWING walk and skips
 *    `visible === false`. The consumer here is cache identity, where the two errors are not symmetric:
 *    naming a dependency that will not be drawn costs recomputation, while missing one serves pixels
 *    that no longer describe the document, forever, with no symptom (`planDependencyDigests` states the
 *    same preference in the same words).
 *  - REFERENCES, never pixels. Everything returned is a reference the caller resolves.
 */
export function sceneDependencies(scene: Scene2D): {
  images: ImageRef[];
  renderables: RenderableRef[];
  /** Operator effects that will RUN — i.e. not materialized. Their implementation is chosen by policy
   *  at run time and is part of the render's identity, so a caller keying a cache has to ask with the
   *  same parameters the render will use. A materialized effect is not here: it appears in `images`,
   *  because the pinned asset's digest IS its identity and no implementation will be selected. */
  operators: Array<{ operator: string; params: Record<string, unknown> }>;
  fonts: string[];
} {
  const images: ImageRef[] = [];
  const renderables: RenderableRef[] = [];
  const operators: Array<{ operator: string; params: Record<string, unknown> }> = [];
  const fonts = new Set<string>();
  const visitPaint = (p: Paint | undefined): void => {
    if (p?.kind === "pattern") images.push(p.image);
  };
  const visit = (node: SceneNode): void => {
    for (const effect of node.effects ?? []) {
      if (effect.kind !== "operator") continue;
      if (effect.materialized) images.push(effect.materialized);
      else operators.push({ operator: effect.operator, params: effect.params });
    }
    // A mask is a scene subtree with its own assets, effects and text. Dropping it meant a photo used
    // as a luminance mask contributed nothing to the key.
    if (node.mask) visit(node.mask);
    switch (node.kind) {
      case "group":
        for (const child of node.children) visit(child);
        break;
      case "path":
        visitPaint(node.fill);
        visitPaint(node.stroke?.paint);
        break;
      case "image":
        images.push(node.image);
        break;
      case "renderable":
        renderables.push(node.ref);
        break;
      case "text":
        for (const f of node.layout.fonts) fonts.add(`${f.resolved ?? f.family}#${f.digest ?? ""}`);
        visitPaint(node.fill);
        visitPaint(node.stroke?.paint);
        break;
    }
  };
  for (const node of scene.nodes) visit(node);
  visitPaint(scene.background);
  return { images, renderables, operators, fonts: [...fonts] };
}

/**
 * The scene's content digest.
 *
 * A text node contributes its layout's DIGEST rather than its glyph array — otherwise a page of text
 * makes the scene digest cost as much as the layout itself, on every frame.
 */
export function sceneDigest(scene: Scene2D): string {
  return digest({
    bounds: scene.bounds,
    background: scene.background,
    unit: scene.unit,
    dpi: scene.dpi,
    nodes: scene.nodes.map(nodeDigestInput),
  });
}

function nodeDigestInput(node: SceneNode): unknown {
  const base = {
    id: node.id,
    transform: node.transform,
    opacity: node.opacity,
    blend: node.blend,
    erase: node.erase,
    visible: node.visible,
    clip: node.clip,
    clipRule: node.clipRule,
    maskType: node.maskType,
    mask: node.mask ? nodeDigestInput(node.mask) : undefined,
    effects: node.effects,
  };
  switch (node.kind) {
    case "group":
      return { ...base, kind: "group", isolate: node.isolate, children: node.children.map(nodeDigestInput) };
    case "path":
      return { ...base, kind: "path", path: node.path, fill: node.fill, fillRule: node.fillRule, stroke: node.stroke };
    case "image":
      return { ...base, kind: "image", image: node.image, rect: node.rect, crop: node.crop, fit: node.fit, sampling: node.sampling };
    case "renderable":
      return { ...base, kind: "renderable", ref: node.ref, rect: node.rect, fit: node.fit, crop: node.crop };
    case "text":
      return { ...base, kind: "text", layout: node.layout.digest, origin: node.origin, fill: node.fill, stroke: node.stroke };
  }
}

// ── builders ──────────────────────────────────────────────────────────────────────────────────────

export function group(id: string, children: SceneNode[], props: Partial<SceneGroup> = {}): SceneGroup {
  return { kind: "group", id, children, ...props };
}

export function pathNode(id: string, path: Path, props: Partial<ScenePath> = {}): ScenePath {
  return { kind: "path", id, path, ...props };
}

export function imageNode(id: string, image: ImageRef, rect: Rect, props: Partial<SceneImage> = {}): SceneImage {
  return { kind: "image", id, image, rect, ...props };
}

export function textNode(
  id: string,
  layout: TextLayoutPlan,
  origin: Vec2,
  props: Partial<SceneText> = {},
): SceneText {
  return { kind: "text", id, layout, origin, ...props };
}

export function renderableNode(
  id: string,
  ref: RenderableRef,
  rect: Rect,
  props: Partial<SceneRenderable> = {},
): SceneRenderable {
  return { kind: "renderable", id, ref, rect, ...props };
}

// ── fit ───────────────────────────────────────────────────────────────────────────────────────────

/** Where a source lands, and whether the placement rect has to clip it. */
export interface FitPlacement {
  /** The rect the source's FULL extent maps onto — the same space `dest` is in. */
  rect: Rect;
  /** True when the mapped rect leaves `dest`, so the backend must clip to `dest` to honour the fit. */
  clipToDest: boolean;
}

/**
 * Map a source's intrinsic box into a placement rect under a {@link SceneFit}.
 *
 * ONE implementation, shared by every backend and by both node kinds that carry `fit` — a
 * `SceneImage` and a `SceneRenderable` differ in where the source comes from, never in how it is
 * placed. Pure rect arithmetic: no sampling, no clipping, no drawing. A backend calls this, draws
 * into `rect`, and intersects its clip with `dest` when `clipToDest` says so.
 *
 * A source with no positive extent (an unloaded image, an empty referenced scene) has nothing to
 * preserve the aspect ratio OF, so it degenerates to `fill` rather than dividing by zero.
 */
export function fitRect(
  source: { width: number; height: number },
  dest: Rect,
  fit: SceneFit = "fill",
): FitPlacement {
  if (!(source.width > 0) || !(source.height > 0) || fit === "fill") {
    return { rect: dest, clipToDest: false };
  }
  const sx = dest.width / source.width;
  const sy = dest.height / source.height;
  let scale: number;
  switch (fit) {
    case "contain":
      scale = Math.min(sx, sy);
      break;
    case "cover":
      scale = Math.max(sx, sy);
      break;
    case "none":
      scale = 1;
      break;
  }
  const width = source.width * scale;
  const height = source.height * scale;
  return {
    rect: {
      x: dest.x + (dest.width - width) / 2,
      y: dest.y + (dest.height - height) / 2,
      width,
      height,
    },
    // Floating-point equality is the wrong test here: `contain` can land a hair over the rect through
    // rounding alone. A sub-thousandth overhang is the same picture and clipping it costs a mask.
    clipToDest: width > dest.width + 1e-3 || height > dest.height + 1e-3,
  };
}
