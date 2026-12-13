/**
 * THE CANVAS2D BACKEND — real glyphs, real anti-aliasing, and the SAME layout plan as everything else.
 *
 * The context is an interface, not `CanvasRenderingContext2D`, so this one file serves the browser AND
 * `@napi-rs/canvas` in a Lambda. That is the direct fix for `app-video/src/textDraw.ts`, whose own
 * header says the browser and headless copies "must be kept in lock-step" by hand: there is now one
 * copy, and the thing it draws is a `TextLayoutPlan` that neither side computed for itself.
 *
 * Text is drawn GLYPH BY GLYPH at the plan's positions rather than by handing a string to `fillText`
 * and letting the platform lay it out. That costs a little speed and buys the only thing that matters
 * here: a line breaks in the same place, and every glyph sits at the same x, in Chrome, in Safari, in
 * a Lambda and in a PDF.
 */

import { BLEND_MODES, type BlendMode } from "../../color/blend.js";
import { formatCssRgba, type Rgba } from "../../color/css.js";
import { COLOR_SPACES } from "../../color/space.js";
import { scaleRect } from "../../image/region.js";
import { surfaceFromBytes, surfaceToBytes, withExtent, type Surface2D } from "../../image/surface.js";
import { cssFontString } from "../../text/metrics.js";
import { clusterSpans, runIsReshapedByPlatform } from "../../text/clusters.js";
import {
  multiply,
  scaling,
  translation,
  type Mat2D,
  type Path,
  type Rect,
} from "../geometry.js";
import { fitRect } from "../scene.js";
import type {
  Effect,
  ImageRef,
  Paint,
  Scene2D,
  SceneFit,
  SceneNode,
  SceneText,
  Stroke,
} from "../scene.js";
import {
  emptyReport,
  type Backend,
  type BackendCapabilities,
  type Degradation,
  type RenderRequest,
  type RenderResult,
  type ResourceResolver,
} from "../runtime.js";
import { sceneDigest } from "../scene.js";

/** The subset of Canvas2D this backend uses — satisfied by the DOM and by `@napi-rs/canvas`. */
export interface Canvas2DContext {
  canvas: { width: number; height: number };
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  closePath(): void;
  clip(rule?: "nonzero" | "evenodd"): void;
  fill(rule?: "nonzero" | "evenodd"): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  /** Both overloads: the 5-arg destination-only form, and the 9-arg form that takes a SOURCE rect —
   *  which is how `crop` is expressed on a canvas. A host that implements only the short form gets a
   *  named degradation rather than a silently uncropped image. */
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(
    image: unknown,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  rect?(x: number, y: number, w: number, h: number): void;
  imageSmoothingEnabled?: boolean;
  imageSmoothingQuality?: string;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradientLike;
  createPattern(image: unknown, repetition: string): CanvasPatternLike | null;
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
  measureText(text: string): { width: number };
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  globalAlpha: number;
  globalCompositeOperation: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  setLineDash(segments: number[]): void;
  lineDashOffset: number;
  filter?: string;
}

export interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}
export interface CanvasPatternLike {
  setTransform?(m: unknown): void;
}

/** How the backend gets a drawable image from an `ImageRef`. Supplied by the host (DOM or napi). */
export interface CanvasImageSource {
  /** A drawable (an `HTMLCanvasElement`, `ImageBitmap`, or napi `Image`) for a surface. */
  drawable(ref: ImageRef, surface: Surface2D): unknown | null;
}

/**
 * THE DOM `CanvasImageSource` — a surface's bytes on an offscreen canvas.
 *
 * Every browser caller of this backend needs exactly this bridge and there is nothing app-specific
 * about it, so it lives with the contract it satisfies. It was written twice (once inside
 * `@commandagi/app-draw`'s `ui/render.ts`, unexported, and once copied into `app-3d-design`'s paint mode
 * BECAUSE it was unexported) and stubbed to `() => null` at four more call sites — which does not mean
 * "no images here", it means an image node silently reports `asset-undrawable` and vanishes.
 *
 * Drawables are CACHED per source, because the alternative is re-uploading the same pixels on every
 * frame of an editor viewport. Keyed by content digest when the ref carries one (two nodes referencing
 * one asset share the upload); otherwise by the surface object, weakly, so a scratch surface that goes
 * out of scope takes its canvas with it.
 *
 * Returns null outside a DOM. That is not a fallback — a Lambda has no `document`, and the caller
 * there passes `@napi-rs/canvas`'s own image source instead.
 */
export function domImageSource(): CanvasImageSource {
  const byDigest = new Map<string, unknown>();
  const bySurface = new WeakMap<Surface2D, unknown>();
  return {
    drawable(ref, surface) {
      if (typeof document === "undefined") return null;
      const key = ref.digest;
      const hit = key != null ? byDigest.get(key) : bySurface.get(surface);
      if (hit !== undefined) return hit;

      const { width, height } = surface.descriptor.extent;
      const off = document.createElement("canvas");
      off.width = Math.max(1, width);
      off.height = Math.max(1, height);
      const octx = off.getContext("2d");
      if (!octx) return null;
      octx.putImageData(
        new ImageData(surfaceToBytes(surface), Math.max(1, width), Math.max(1, height)),
        0,
        0,
      );
      if (key != null) byDigest.set(key, off);
      else bySurface.set(surface, off);
      return off;
    },
  };
}

export const CANVAS2D_CAPABILITIES: BackendCapabilities = {
  id: "commandagi/canvas2d",
  version: "1",
  primitives: ["path", "image", "text", "group", "renderable"],
  // Canvas2D's `globalCompositeOperation` implements all sixteen W3C blend modes by their CSS names.
  blendModes: [...BLEND_MODES],
  colorSpaces: ["srgb"],
  sampleFormats: ["rgba8"],
  text: "layout-plan",
  glyphOutlines: true,
  effects: ["blur", "drop-shadow"],
  maxDimension: 16384,
  tiling: false,
  // Font rasterization and AA differ between platforms and even between GPU and CPU paths on one
  // platform. Declaring this false is what routes a `determinism: "required"` render elsewhere.
  deterministic: false,
  preservesVector: false,
  preservesEditability: false,
  requires: ["canvas2d"],
};

export interface Canvas2DBackendOptions {
  ctx: Canvas2DContext;
  images: CanvasImageSource;
  /** Extra families appended to every font request, matching the metrics provider's chain. */
  fallbackFamilies?: string[];
  /**
   * Read the finished frame back into a `Surface2D` (default true).
   *
   * Turn it OFF when the caller composites the canvas itself — a video preview drawing onto a canvas
   * it already owns, an editor viewport. `getImageData` on a GPU-backed canvas is a full frame's
   * GPU→CPU transfer plus an 8-million-element decode, on every frame, for bytes nobody reads. The
   * report says which happened, so a caller that expected a surface and got none can see why.
   */
  readback?: boolean;
}

export function canvas2dBackend(options: Canvas2DBackendOptions): Backend {
  return {
    capabilities: CANVAS2D_CAPABILITIES,
    render(scene, request, resolver) {
      return renderSceneToCanvas(scene, request, resolver, options);
    },
  };
}

interface Ctx {
  c: Canvas2DContext;
  options: Canvas2DBackendOptions;
  resolver: ResourceResolver;
  degradations: Degradation[];
  assets: Set<string>;
  fonts: Map<string, import("../../text/types.js").FontIdentity>;
  request: RenderRequest;
  toDevice: Mat2D;
}

export function renderSceneToCanvas(
  scene: Scene2D,
  request: RenderRequest,
  resolver: ResourceResolver,
  options: Canvas2DBackendOptions,
): RenderResult {
  const started = typeof performance !== "undefined" ? performance.now() : Date.now();
  const outRect = scaleRect(request.region, request.scale);
  const width = Math.max(0, outRect.x1 - outRect.x0);
  const height = Math.max(0, outRect.y1 - outRect.y0);
  const descriptor = withExtent(request.target, width, height);
  const report = emptyReport(
    CANVAS2D_CAPABILITIES.id,
    CANVAS2D_CAPABILITIES.version,
    request,
    sceneDigest(scene),
  );
  report.descriptor = descriptor;
  report.deterministic = false;

  const c = options.ctx;
  const ctx: Ctx = {
    c,
    options,
    resolver,
    degradations: report.degradations,
    assets: new Set(),
    fonts: new Map(),
    request,
    toDevice: multiply(scaling(request.scale), translation(-request.region.x0, -request.region.y0)),
  };

  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, width, height);
  applyMatrix(c, ctx.toDevice, true);
  if (scene.background) {
    c.save();
    setFill(ctx, scene.background);
    const r = request.region;
    c.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    c.restore();
  }
  for (const node of scene.nodes) drawNode(node, ctx);
  c.restore();

  let surface: Surface2D | undefined;
  if (options.readback === false) {
    report.degradations.push({
      code: "readback-skipped",
      detail: "the caller composites this canvas itself; no Surface2D was produced",
      severity: "info",
    });
  } else {
    const image = c.getImageData(0, 0, Math.max(1, width), Math.max(1, height));
    surface = surfaceFromBytes(image.data, Math.max(1, width), Math.max(1, height), descriptor);
  }

  report.assets = [...ctx.assets];
  report.fonts = [...ctx.fonts.values()];
  report.timings.totalMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
  return { surface, report };
}

function applyMatrix(c: Canvas2DContext, m: Mat2D, absolute = false): void {
  if (absolute) c.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
  else c.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
}

function drawNode(node: SceneNode, ctx: Ctx): void {
  if (node.visible === false) return;
  const c = ctx.c;
  c.save();
  if (node.transform) applyMatrix(c, node.transform);
  if (node.opacity != null) c.globalAlpha *= Math.max(0, Math.min(1, node.opacity));
  if (node.erase) c.globalCompositeOperation = "destination-out";
  else if (node.blend && node.blend !== "normal") c.globalCompositeOperation = node.blend;
  if (node.clip) {
    tracePath(c, node.clip);
    c.clip(node.clipRule ?? "nonzero");
  }
  if (node.mask) {
    // Canvas2D has no mask primitive; expressing one needs an offscreen composite the host must
    // provide. Report rather than silently drawing the node unmasked.
    ctx.degradations.push({
      code: "mask-unsupported",
      detail: "Canvas2D has no mask primitive; the node is drawn without its mask",
      severity: "approximation",
      nodeId: node.id,
    });
  }
  for (const effect of node.effects ?? []) applyFilter(ctx, effect, node.id);

  switch (node.kind) {
    case "group":
      for (const child of node.children) drawNode(child, ctx);
      break;
    case "path": {
      if (node.fill && node.fill.kind !== "none") {
        tracePath(c, node.path);
        setFill(ctx, node.fill);
        c.fill(node.fillRule ?? "nonzero");
      }
      if (node.stroke && node.stroke.paint.kind !== "none" && node.stroke.width > 0) {
        tracePath(c, node.path);
        setStroke(ctx, node.stroke, node.id);
        c.stroke();
      }
      break;
    }
    case "image":
      drawImage(ctx, node.image, node.rect, node.id, undefined, node.crop, node.fit, node.sampling);
      break;
    case "text":
      drawText(ctx, node);
      break;
    case "renderable": {
      const resolved = ctx.resolver.renderable?.(node.ref) ?? null;
      if (!resolved) {
        ctx.degradations.push({
          code: "renderable-unresolved",
          detail: `${node.ref.locator}${node.ref.view ? `#${node.ref.view}` : ""} could not be resolved`,
          severity: "dropped",
          nodeId: node.id,
        });
        break;
      }
      if (node.ref.digest) ctx.assets.add(node.ref.digest);
      if ("descriptor" in resolved) {
        drawImage(
          ctx,
          { id: node.ref.locator, digest: node.ref.digest },
          node.rect,
          node.id,
          resolved as Surface2D,
          node.crop,
          node.fit,
        );
        break;
      }
      const sub = resolved as Scene2D;
      // A crop is the part of the referenced scene that is fitted, in the scene's own units; the rest stays out.
      const src = node.crop ?? sub.bounds;
      // `fit` decides WHERE the referenced bounds land in the placement rect. The reference backend
      // does the same arithmetic through the same function — two renderers agreeing by construction,
      // not by two people reading the same paragraph.
      const place = fitRect(src, node.rect, node.fit);
      const sx = src.width > 0 ? place.rect.width / src.width : 1;
      const sy = src.height > 0 ? place.rect.height / src.height : 1;
      c.save();
      if (place.clipToDest) {
        clipToRect(c, node.rect);
      }
      if (node.crop) clipToRect(c, place.rect);
      applyMatrix(c, translation(place.rect.x, place.rect.y));
      applyMatrix(c, scaling(sx, sy));
      applyMatrix(c, translation(-src.x, -src.y));
      for (const child of sub.nodes) drawNode(child, ctx);
      c.restore();
      break;
    }
  }
  c.restore();
}

function tracePath(c: Canvas2DContext, path: Path): void {
  c.beginPath();
  for (const sp of path.subpaths) {
    c.moveTo(sp.start.x, sp.start.y);
    for (const seg of sp.segments) {
      if (seg.c1 && seg.c2) c.bezierCurveTo(seg.c1.x, seg.c1.y, seg.c2.x, seg.c2.y, seg.to.x, seg.to.y);
      else c.lineTo(seg.to.x, seg.to.y);
    }
    if (sp.closed) c.closePath();
  }
}

function paintStyle(ctx: Ctx, paint: Paint): unknown {
  const c = ctx.c;
  switch (paint.kind) {
    case "none":
      return null;
    case "solid":
      return formatCssRgba(paint.color);
    case "linear": {
      const g = c.createLinearGradient(paint.from.x, paint.from.y, paint.to.x, paint.to.y);
      for (const s of paint.stops) g.addColorStop(clamp01(s.offset), formatCssRgba(s.color));
      if (paint.spread && paint.spread !== "pad")
        ctx.degradations.push({
          code: "gradient-spread-unsupported",
          detail: `Canvas2D gradients only pad; "${paint.spread}" is drawn as pad`,
          severity: "approximation",
        });
      return g;
    }
    case "radial": {
      const f = paint.focal ?? paint.center;
      const g = c.createRadialGradient(f.x, f.y, 0, paint.center.x, paint.center.y, Math.max(0.01, paint.radius));
      for (const s of paint.stops) g.addColorStop(clamp01(s.offset), formatCssRgba(s.color));
      return g;
    }
    case "conic": {
      // Canvas2D has `createConicGradient` only in newer browsers and not in napi-rs. Rather than
      // branch on a feature we cannot see from here, report and approximate with a radial.
      ctx.degradations.push({
        code: "gradient-kind-approximated",
        detail: "a conic gradient is drawn as a radial gradient",
        severity: "approximation",
      });
      const g = c.createRadialGradient(paint.center.x, paint.center.y, 0, paint.center.x, paint.center.y, 1);
      for (const s of paint.stops) g.addColorStop(clamp01(s.offset), formatCssRgba(s.color));
      return g;
    }
    case "pattern": {
      const surface = ctx.resolver.image(paint.image);
      if (!surface) {
        ctx.degradations.push({
          code: "asset-unresolved",
          detail: `pattern image ${paint.image.id} could not be resolved`,
          severity: "dropped",
        });
        return null;
      }
      if (paint.image.digest) ctx.assets.add(paint.image.digest);
      const drawable = ctx.options.images.drawable(paint.image, surface);
      if (!drawable) return null;
      return c.createPattern(drawable, paint.repeat ?? "repeat");
    }
  }
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function setFill(ctx: Ctx, paint: Paint): void {
  const style = paintStyle(ctx, paint);
  if (style != null) ctx.c.fillStyle = style;
}

function setStroke(ctx: Ctx, stroke: Stroke, nodeId: string): void {
  const c = ctx.c;
  const style = paintStyle(ctx, stroke.paint);
  if (style != null) c.strokeStyle = style;
  c.lineWidth = stroke.width;
  c.lineCap = stroke.cap ?? "butt";
  c.lineJoin = stroke.join ?? "miter";
  c.miterLimit = stroke.miterLimit ?? 4;
  c.setLineDash(stroke.dash ?? []);
  c.lineDashOffset = stroke.dashOffset ?? 0;
  if (stroke.align && stroke.align !== "center")
    ctx.degradations.push({
      code: "stroke-alignment-approximated",
      detail: `Canvas2D strokes are centred; "${stroke.align}" alignment is approximated`,
      severity: "approximation",
      nodeId,
    });
}

/**
 * Clip subsequent drawing to a rect.
 *
 * Uses `rect()` when the host has it and falls back to the four line segments every Canvas2D has, so
 * a minimal host context (a test double, a reduced napi shim) still clips rather than silently
 * skipping the clip and letting a `cover` image bleed past its placeholder.
 */
function clipToRect(c: Canvas2DContext, r: Rect): void {
  c.beginPath();
  if (c.rect) c.rect(r.x, r.y, r.width, r.height);
  else {
    c.moveTo(r.x, r.y);
    c.lineTo(r.x + r.width, r.y);
    c.lineTo(r.x + r.width, r.y + r.height);
    c.lineTo(r.x, r.y + r.height);
    c.closePath();
  }
  c.clip();
}

function drawImage(
  ctx: Ctx,
  ref: ImageRef,
  rect: Rect,
  nodeId: string,
  preloaded?: Surface2D,
  crop?: Rect,
  fit?: SceneFit,
  sampling?: "auto" | "nearest" | "bilinear" | "box",
): void {
  const surface = preloaded ?? ctx.resolver.image(ref);
  if (!surface) {
    ctx.degradations.push({
      code: "asset-unresolved",
      detail: `image ${ref.id} could not be resolved`,
      severity: "dropped",
      nodeId,
    });
    return;
  }
  if (ref.digest) ctx.assets.add(ref.digest);
  const drawable = ctx.options.images.drawable(ref, surface);
  if (!drawable) {
    ctx.degradations.push({
      code: "asset-undrawable",
      detail: `image ${ref.id} resolved but the host produced no drawable`,
      severity: "dropped",
      nodeId,
    });
    return;
  }
  const c = ctx.c;
  const sw = surface.descriptor.extent.width;
  const sh = surface.descriptor.extent.height;
  const src = crop ?? { x: 0, y: 0, width: sw, height: sh };
  const place = fitRect(src, rect, fit);
  if (place.rect.width <= 0 || place.rect.height <= 0) return;

  c.save();
  if (place.clipToDest) clipToRect(c, rect);

  // Sampling. A canvas exposes a BOOLEAN plus a quality hint, not a filter name, so only `nearest` is
  // expressible exactly; `box` is asked for as high-quality smoothing and REPORTED as the
  // approximation it is rather than passed off as the filter that was requested.
  // No manual save/restore of the smoothing attributes: the HTML canvas DRAWING STATE includes
  // `imageSmoothingEnabled` and `imageSmoothingQuality`, so the `save()` above already covers them —
  // and reading-then-writing them by hand would assign `undefined` back onto a host shim that does
  // not implement them, which on a real canvas means "smoothing off, permanently".
  switch (sampling) {
    case "nearest":
      c.imageSmoothingEnabled = false;
      break;
    case "box":
      c.imageSmoothingEnabled = true;
      c.imageSmoothingQuality = "high";
      ctx.degradations.push({
        code: "sampling-approximated",
        detail: "Canvas2D has no box filter; drawn with high-quality smoothing",
        severity: "approximation",
        nodeId,
      });
      break;
    case "bilinear":
      c.imageSmoothingEnabled = true;
      break;
    default:
      break;
  }

  if (crop) {
    c.drawImage(
      drawable,
      src.x,
      src.y,
      src.width,
      src.height,
      place.rect.x,
      place.rect.y,
      place.rect.width,
      place.rect.height,
    );
  } else {
    c.drawImage(drawable, place.rect.x, place.rect.y, place.rect.width, place.rect.height);
  }

  c.restore();
}

/**
 * Draw a `TextLayoutPlan`, glyph by glyph, at the plan's own positions.
 *
 * `textAlign` and `textBaseline` are pinned to `left`/`alphabetic` and every glyph is drawn at its
 * own x — the platform is never asked to align, wrap or position anything. That is the entire point:
 * whatever this canvas is, the text lands where the plan says.
 */
function drawText(ctx: Ctx, node: SceneText): void {
  const c = ctx.c;
  for (const f of node.layout.fonts) ctx.fonts.set(`${f.resolved ?? f.family}/${f.digest ?? ""}`, f);
  for (const s of node.layout.substitutions)
    ctx.degradations.push({
      code: "font-substituted",
      detail: `"${s.requested}" is not available; laid out with "${s.used}"`,
      severity: "substitution",
      nodeId: node.id,
    });

  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  let reshaped = 0;
  const chain = ctx.options.fallbackFamilies ?? [];
  for (const line of node.layout.lines) {
    for (const run of line.runs) {
      const family = [run.font.resolved ?? run.font.family, ...chain].filter(Boolean).join(", ");
      c.font = cssFontString({ ...run.font, resolved: family }, run.style.sizePx);
      const color = run.style.color ?? (node.fill?.kind === "solid" ? node.fill.color : ([0, 0, 0, 1] as Rgba));
      c.fillStyle = formatCssRgba(color);
      // A text node's STROKE is drawn per glyph too, under the same plan positions. Drawing only the
      // fill and saying nothing is how an outlined title silently loses its outline in one renderer.
      const stroke = node.stroke && node.stroke.paint.kind !== "none" ? node.stroke : null;
      if (stroke) {
        const strokeStyle = paintStyle(ctx, stroke.paint);
        if (strokeStyle != null) c.strokeStyle = strokeStyle;
        c.lineWidth = stroke.width;
        c.lineJoin = stroke.join ?? "round";
        c.miterLimit = stroke.miterLimit ?? 4;
      }
      // BY CLUSTER, not by glyph: this canvas cannot draw a glyph id, so it draws the cluster's
      // CHARACTERS at the position the plan put the cluster. Drawing one codepoint per glyph dropped
      // every character a ligature had absorbed — the `i` of `fi` was simply never painted, while the
      // deterministic backend, which draws glyph ids, painted both.
      const spans = clusterSpans(run, node.layout.plainText);
      if (runIsReshapedByPlatform(run, node.layout.plainText)) reshaped += 1;
      for (const span of spans) {
        const ch = span.text;
        if (!ch.trim()) continue;
        const gx = node.origin.x + span.x;
        const gy = node.origin.y + span.y;
        // Stroke UNDER the fill, so a heavy outline does not eat into the glyph — what every title
        // renderer wants and what the deleted video text renderer did by hand.
        if (stroke) c.strokeText(ch, gx, gy);
        c.fillText(ch, gx, gy);
      }
      void 0;
      if (run.style.underline || run.style.strikethrough) {
        const y =
          node.origin.y +
          run.baseline +
          (run.style.underline ? run.style.sizePx * 0.1 : -run.style.sizePx * 0.25);
        c.fillRect(node.origin.x + run.x, y, run.width, Math.max(0.5, run.style.sizePx * 0.05));
      }
    }
  }
  if (reshaped) {
    // A degradation that is not reported is a lie. From here the PLATFORM's shaper decides which
    // glyphs a cluster becomes, and two shapers agreeing is a hope rather than a guarantee — the plan
    // still owns the line breaks, the faces and where each cluster sits.
    ctx.degradations.push({
      code: "text-reshaped-by-platform",
      detail:
        `${reshaped} run(s) contain clusters this canvas cannot address by glyph id, so their ` +
        `characters are handed to the platform's own shaper at the plan's cluster positions`,
      severity: "approximation",
      nodeId: node.id,
    });
  }
}

function applyFilter(ctx: Ctx, effect: Effect, nodeId: string): void {
  const c = ctx.c;
  switch (effect.kind) {
    case "blur":
      if (typeof c.filter === "string") c.filter = `blur(${effect.radius}px)`;
      else
        ctx.degradations.push({
          code: "effect-unsupported",
          detail: "this canvas has no filter support; the blur is not applied",
          severity: "dropped",
          nodeId,
        });
      return;
    case "drop-shadow":
      if (typeof c.filter === "string")
        c.filter = `drop-shadow(${effect.dx}px ${effect.dy}px ${effect.blur}px ${formatCssRgba(effect.color)})`;
      else
        ctx.degradations.push({
          code: "effect-unsupported",
          detail: "this canvas has no filter support; the drop shadow is not applied",
          severity: "dropped",
          nodeId,
        });
      return;
    default:
      ctx.degradations.push({
        code: "effect-unsupported",
        detail: `"${effect.kind}" is not implemented by the Canvas2D backend`,
        severity: "dropped",
        nodeId,
      });
  }
}

/** The blend mode a Canvas2D `globalCompositeOperation` needs for a scene blend mode. Identity for all
 *  sixteen W3C names, which is why this exists as a documented fact rather than a mapping table. */
export function canvasCompositeOperation(mode: BlendMode): string {
  return mode === "normal" ? "source-over" : mode;
}
