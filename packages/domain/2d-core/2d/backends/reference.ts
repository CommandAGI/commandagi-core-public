/**
 * THE REFERENCE BACKEND — deterministic, DOM-free, and honest about what it cannot draw.
 *
 * This is the backend the api Worker, the eval Lambdas and every test use, and the one a
 * `determinism: "required"` policy resolves to. Identical inputs give identical bytes on every
 * machine: no canvas, no GPU, no installed fonts.
 *
 * What it does exactly: path filling with 4x-in-Y supersampled, analytic-in-X coverage; nonzero and
 * even-odd fill rules; solid, linear, radial and conic gradients sampled per pixel; patterns; stroking
 * via real outline expansion (`strokeToPath`), so caps, joins, miter limits and dashes are geometry
 * rather than an approximation; images with bilinear sampling under an affine transform; group
 * isolation, clipping, masking, blend modes and opacity; blur and drop-shadow.
 *
 * Text: it draws REAL GLYPH OUTLINES, filled with the same coverage rasterizer as every other path,
 * whenever the layout plan's faces carry outlines — which they do exactly when the plan was laid out
 * against a parsed font file (`text/fontFile.ts`) rather than the built-in AFM metrics. When they do
 * not, it falls back to a filled box at each glyph's exact position and advance, and says so by name.
 *
 * ## Why `capabilities.glyphOutlines` is `true` and the per-render truth lives in the REPORT
 *
 * A capability is a property of the BACKEND, and it is consulted before a scene exists — `select()`
 * takes a request and a policy, never a document. "Are outlines available" is not a property of this
 * backend at all: it is a property of the FACES A PARTICULAR PLAN USES, and two renders through the
 * same backend can legitimately answer differently. So the capability states what the backend can do
 * (draw real glyph shapes, given outlines), and the report states what actually happened on this
 * render (`glyph-outlines-unavailable`, naming how many glyphs fell back and for which faces). Leaving
 * the capability hardcoded `false` would have been a lie the moment the first font was registered, and
 * moving the per-render fact onto the capability would have made the capability un-cacheable and
 * unusable for selection.
 */

import { blendRgb, type BlendMode } from "../../color/blend.js";
import type { Rgba } from "../../color/css.js";
import { luma } from "../../color/srgb.js";
import {
  intersectRect,
  isEmptyRect,
  rectOfSize,
  scaleRect,
  type PixelRect,
} from "../../image/region.js";
import { blurSurface, compositeSurface, fillSurface, type ResampleFilter } from "../../image/ops.js";
import {
  createSurface,
  getSample,
  setSample,
  withExtent,
  type Sample,
  type Surface2D,
  type SurfaceDescriptor,
} from "../../image/surface.js";
import { BLEND_MODES } from "../../color/blend.js";
import { COLOR_SPACES } from "../../color/space.js";
import { SAMPLE_FORMATS } from "../../image/surface.js";
import { makePaintSampler, type PaintSampler } from "../paint.js";
import {
  applyPoint,
  flattenPath,
  invert,
  multiply,
  pathFromRect,
  strokeToPath,
  transformPath,
  translation,
  scaling,
  type Mat2D,
  type Path,
  type FillRule,
  type Vec2,
} from "../geometry.js";
import {
  fitRect,
  type Effect,
  type ImageRef,
  type Paint,
  type Scene2D,
  type SceneFit,
  type SceneNode,
  type SceneText,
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
import { glyphOutlinesFor } from "../../text/fontFile.js";

const SUBSAMPLES = 4;

export const REFERENCE_CAPABILITIES: BackendCapabilities = {
  id: "commandagi/reference-cpu",
  version: "1",
  primitives: ["path", "image", "text", "group", "renderable"],
  blendModes: [...BLEND_MODES],
  colorSpaces: [...COLOR_SPACES],
  sampleFormats: [...SAMPLE_FORMATS],
  text: "layout-plan",
  // The backend CAN draw real glyph shapes; whether a given plan's faces carry outlines is a fact
  // about that plan, and it is reported per render as `glyph-outlines-unavailable`. See the header.
  glyphOutlines: true,
  effects: ["blur", "drop-shadow"],
  maxDimension: 32768,
  tiling: true,
  deterministic: true,
  preservesVector: false,
  preservesEditability: false,
  requires: [],
};

interface Ctx {
  surface: Surface2D;
  descriptor: SurfaceDescriptor;
  /** scene space -> output pixel space. */
  toDevice: Mat2D;
  resolver: ResourceResolver;
  degradations: Degradation[];
  assets: Set<string>;
  fonts: Map<string, import("../../text/types.js").FontIdentity>;
  request: RenderRequest;
  /** How many nodes `auto` sampling resolved to each filter. Summarised once per render, not per
   *  node: a document with three hundred placed images would otherwise emit three hundred identical
   *  info rows into a report that is serialized, digested and read by people. */
  autoSampling: Map<ResampleFilter, number>;
}

export function referenceBackend(): Backend {
  return {
    capabilities: REFERENCE_CAPABILITIES,
    render(scene, request, resolver) {
      return renderSceneToSurface(scene, request, resolver);
    },
  };
}

export function renderSceneToSurface(
  scene: Scene2D,
  request: RenderRequest,
  resolver: ResourceResolver,
): RenderResult {
  return renderSceneInternal(scene, request, resolver, null);
}

/**
 * Draw a scene ONTO an existing surface, rather than into a fresh one.
 *
 * This is what a shape-level `destination-out` needs: an eraser stroke erases THE BACKDROP, so it can
 * only mean anything if the backdrop is already in the target. It is also how a tiled renderer draws
 * into a tile it already owns. The surface's extent must match what `request` implies.
 */
export function renderSceneOnto(
  target: Surface2D,
  scene: Scene2D,
  request: RenderRequest,
  resolver: ResourceResolver,
): RenderResult {
  return renderSceneInternal(scene, request, resolver, target);
}

function renderSceneInternal(
  scene: Scene2D,
  request: RenderRequest,
  resolver: ResourceResolver,
  into: Surface2D | null,
): RenderResult {
  const started = typeof performance !== "undefined" ? performance.now() : Date.now();
  const region = request.region;
  const outRect = scaleRect(region, request.scale);
  const descriptor = withExtent(
    request.target,
    Math.max(0, outRect.x1 - outRect.x0),
    Math.max(0, outRect.y1 - outRect.y0),
  );
  const report = emptyReport(
    REFERENCE_CAPABILITIES.id,
    REFERENCE_CAPABILITIES.version,
    request,
    sceneDigest(scene),
  );
  report.descriptor = descriptor;

  const surface = into ?? createSurface(descriptor);
  const ctx: Ctx = {
    surface,
    descriptor: into ? into.descriptor : descriptor,
    toDevice: multiply(scaling(request.scale), translation(-region.x0, -region.y0)),
    resolver,
    degradations: report.degradations,
    assets: new Set(),
    fonts: new Map(),
    request,
    autoSampling: new Map(),
  };

  if (scene.background) {
    const bg = paintSampler(scene.background, ctx);
    if (bg) fillWithSampler(surface, rectOfSize(descriptor.extent.width, descriptor.extent.height), bg, null, "normal", 1, false);
  }
  for (const node of scene.nodes) drawNode(node, ctx, ctx.toDevice, surface);

  // `SceneImage.sampling: "auto"` promises the backend REPORTS what it chose. Once per filter, with
  // the count, rather than once per node.
  for (const [filter, count] of ctx.autoSampling) {
    report.degradations.push({
      code: "sampling-chosen",
      detail: `auto -> ${filter} for ${count} image(s)`,
      severity: "info",
    });
  }

  report.assets = [...ctx.assets];
  report.fonts = [...ctx.fonts.values()];
  report.timings.totalMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
  report.timings.rasterMs = report.timings.totalMs;
  return { surface, report };
}

// ── node drawing ──────────────────────────────────────────────────────────────────────────────────

function drawNode(node: SceneNode, ctx: Ctx, parent: Mat2D, target: Surface2D): void {
  if (node.visible === false) return;
  const world = node.transform ? multiply(parent, node.transform) : parent;
  const opacity = node.opacity ?? 1;
  if (opacity <= 0) return;
  const blend: BlendMode = node.blend ?? "normal";
  const hasEffects = (node.effects?.length ?? 0) > 0;
  const needsLayer =
    hasEffects ||
    !!node.mask ||
    node.erase === true ||
    blend !== "normal" ||
    opacity < 1 ||
    (node.kind === "group" && node.isolate === true);

  if (!needsLayer) {
    drawContent(node, ctx, world, target);
    return;
  }

  // Isolate: draw into a fresh layer, then composite it whole. This is what makes a group's blend mode
  // and opacity mean what the author expects, rather than applying per child.
  const layer = createSurface(ctx.descriptor);
  drawContent(node, ctx, world, layer);
  let composed = layer;
  for (const effect of node.effects ?? []) composed = applyEffect(composed, effect, ctx);

  const mask = node.mask ? renderMask(node.mask, ctx, world, node.maskType ?? "luminance") : null;
  compositeSurface(target, composed, {
    mode: blend,
    opacity,
    mask,
    op: node.erase ? "destination-out" : "source-over",
  });
}

function drawContent(node: SceneNode, ctx: Ctx, world: Mat2D, target: Surface2D): void {
  const clip = node.clip ? coverageOf(transformPath(world, node.clip), ctx, node.clipRule ?? "nonzero") : null;
  switch (node.kind) {
    case "group":
      for (const child of node.children) {
        if (!clip) {
          drawNode(child, ctx, world, target);
          continue;
        }
        const layer = createSurface(ctx.descriptor);
        drawNode(child, ctx, world, layer);
        applyCoverage(layer, clip);
        compositeSurface(target, layer, { mode: "normal", opacity: 1 });
      }
      return;
    case "path": {
      const world_ = transformPath(world, node.path);
      if (node.fill && node.fill.kind !== "none") {
        const cov = coverageOf(world_, ctx, node.fillRule ?? "nonzero");
        if (clip) multiplyCoverage(cov, clip);
        paintCoverage(target, cov, node.fill, ctx);
      }
      if (node.stroke && node.stroke.paint.kind !== "none" && node.stroke.width > 0) {
        const outline = strokeToPath(world_, {
          width: node.stroke.width * scaleOf(world),
          cap: node.stroke.cap,
          join: node.stroke.join,
          miterLimit: node.stroke.miterLimit,
          dash: node.stroke.dash?.map((d) => d * scaleOf(world)),
          dashOffset: (node.stroke.dashOffset ?? 0) * scaleOf(world),
        });
        if (node.stroke.align && node.stroke.align !== "center") {
          ctx.degradations.push({
            code: "stroke-alignment-approximated",
            detail: `"${node.stroke.align}" stroke alignment is drawn centred`,
            severity: "approximation",
            nodeId: node.id,
          });
        }
        const cov = coverageOf(outline, ctx, "nonzero");
        if (clip) multiplyCoverage(cov, clip);
        paintCoverage(target, cov, node.stroke.paint, ctx);
      }
      return;
    }
    case "image": {
      drawImage(node.image, node.rect, node.crop, world, ctx, target, clip, node.id, undefined, node.fit, node.sampling);
      return;
    }
    case "text":
      drawText(node, ctx, world, target, clip);
      return;
    case "renderable": {
      const resolved = ctx.resolver.renderable?.(node.ref) ?? null;
      if (!resolved) {
        ctx.degradations.push({
          code: "renderable-unresolved",
          detail: `${node.ref.locator}${node.ref.view ? `#${node.ref.view}` : ""} could not be resolved`,
          severity: "dropped",
          nodeId: node.id,
        });
        return;
      }
      if (node.ref.digest) ctx.assets.add(node.ref.digest);
      if (isSurface(resolved)) {
        drawImage(
          { id: node.ref.locator, digest: node.ref.digest, width: resolved.descriptor.extent.width, height: resolved.descriptor.extent.height },
          node.rect,
          node.crop,
          world,
          ctx,
          target,
          clip,
          node.id,
          resolved,
          node.fit,
        );
        return;
      }
      // A referenced SCENE draws inline, mapped from its own bounds into the placement rect — which is
      // what keeps it vector all the way down instead of flattening on insertion.
      // A crop is the part of the referenced scene that is fitted, in the scene's own units; the rest stays out.
      const src = node.crop ?? resolved.bounds;
      // `fit` decides WHERE those bounds land. A deck instancing a 16:9 artboard into a 4:3
      // placeholder means `contain`, and drawing it stretched is a different picture from the one the
      // document describes.
      const place = fitRect(src, node.rect, node.fit);
      const sx = src.width > 0 ? place.rect.width / src.width : 1;
      const sy = src.height > 0 ? place.rect.height / src.height : 1;
      const inner = multiply(
        world,
        multiply(translation(place.rect.x, place.rect.y), multiply(scaling(sx, sy), translation(-src.x, -src.y))),
      );
      // `cover` and an oversize `none` leave the placement rect by definition, so the rect becomes a
      // clip. Composed with any inherited clip rather than replacing it.
      let inner_clip = clip;
      for (const r of [place.clipToDest ? node.rect : null, node.crop ? place.rect : null]) {
        if (!r) continue;
        const cov = coverageOf(transformPath(world, pathFromRect(r)), ctx, "nonzero");
        if (inner_clip) multiplyCoverage(cov, inner_clip);
        inner_clip = cov;
      }
      // The referenced document's own BACKGROUND is part of it. An artboard with a coloured background
      // and no shapes is a legitimate document, and dropping the background renders it as nothing. It
      // paints the FITTED rect, not the placement rect — the letterbox belongs to the consumer, not to
      // the referenced document.
      if (resolved.background && resolved.background.kind !== "none") {
        const sampler = paintSampler(resolved.background, ctx);
        if (sampler) {
          // `world` is ALREADY scene -> device (see drawText); multiplying `ctx.toDevice` in again
          // applied it twice and was invisible only at scale 1 from the origin.
          const bgPath = transformPath(world, pathFromRect(place.rect));
          const bgCov = coverageOf(bgPath, ctx, "nonzero");
          if (inner_clip) multiplyCoverage(bgCov, inner_clip);
          fillWithSampler(target, bgCov.rect, sampler, bgCov, "normal", 1, false);
        }
      }
      for (const child of resolved.nodes) {
        if (!inner_clip) {
          drawNode(child, ctx, inner, target);
          continue;
        }
        const layer = createSurface(ctx.descriptor);
        drawNode(child, ctx, inner, layer);
        applyCoverage(layer, inner_clip);
        compositeSurface(target, layer, { mode: "normal", opacity: 1 });
      }
      return;
    }
  }
}

function isSurface(v: Scene2D | Surface2D): v is Surface2D {
  return (v as Surface2D).descriptor !== undefined;
}

function scaleOf(m: Mat2D): number {
  return Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));
}

// ── coverage rasterization ────────────────────────────────────────────────────────────────────────

interface Coverage {
  data: Float32Array;
  rect: PixelRect;
}

/**
 * Rasterize a path (already in DEVICE space) into a coverage buffer over its clipped bounding box.
 *
 * 4 sub-scanlines per pixel row, with exact analytic coverage along x. That gives a soft ~1px edge
 * that matches a browser closely enough that a parity test on shape area passes, without the cost of
 * a full analytic rasterizer.
 */
function coverageOf(path: Path, ctx: Ctx, rule: FillRule): Coverage {
  const { width, height } = ctx.descriptor.extent;
  const polys = flattenPath(path, 0.2);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const poly of polys)
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  const bounds = intersectRect(rectOfSize(width, height), {
    x0: Math.floor(minX) - 1,
    y0: Math.floor(minY) - 1,
    x1: Math.ceil(maxX) + 1,
    y1: Math.ceil(maxY) + 1,
  });
  if (isEmptyRect(bounds) || !polys.length) return { data: new Float32Array(0), rect: bounds };

  const w = bounds.x1 - bounds.x0;
  const h = bounds.y1 - bounds.y0;
  const data = new Float32Array(w * h);

  interface Edge {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    dir: number;
  }
  const edges: Edge[] = [];
  for (const poly of polys) {
    const pts = poly.slice();
    if (pts.length > 1) {
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      if (first.x !== last.x || first.y !== last.y) pts.push(first);
    }
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (a.y === b.y) continue;
      edges.push(a.y < b.y ? { x0: a.x, y0: a.y, x1: b.x, y1: b.y, dir: 1 } : { x0: b.x, y0: b.y, x1: a.x, y1: a.y, dir: -1 });
    }
  }
  if (!edges.length) return { data, rect: bounds };

  const crossings: Array<{ x: number; dir: number }> = [];
  const step = 1 / SUBSAMPLES;
  const weight = 1 / SUBSAMPLES;
  for (let row = 0; row < h; row++) {
    const yBase = bounds.y0 + row;
    for (let s = 0; s < SUBSAMPLES; s++) {
      const y = yBase + (s + 0.5) * step;
      crossings.length = 0;
      for (const e of edges) {
        if (y < e.y0 || y >= e.y1) continue;
        const t = (y - e.y0) / (e.y1 - e.y0);
        crossings.push({ x: e.x0 + (e.x1 - e.x0) * t, dir: e.dir });
      }
      if (crossings.length < 2) continue;
      crossings.sort((a, b) => a.x - b.x);
      let winding = 0;
      for (let i = 0; i + 1 < crossings.length; i++) {
        winding += crossings[i]!.dir;
        const inside = rule === "evenodd" ? (i + 1) % 2 === 1 : winding !== 0;
        if (!inside) continue;
        addSpan(data, w, row, crossings[i]!.x - bounds.x0, crossings[i + 1]!.x - bounds.x0, weight);
      }
    }
  }
  return { data, rect: bounds };
}

/** Add `weight` coverage over the half-open x span, with exact partial coverage at both ends. */
function addSpan(data: Float32Array, width: number, row: number, xa: number, xb: number, weight: number): void {
  let x0 = xa;
  let x1 = xb;
  if (x1 <= x0) return;
  if (x1 <= 0 || x0 >= width) return;
  if (x0 < 0) x0 = 0;
  if (x1 > width) x1 = width;
  const base = row * width;
  const i0 = Math.floor(x0);
  const i1 = Math.floor(x1 - 1e-9);
  if (i0 === i1) {
    data[base + i0] = (data[base + i0] ?? 0) + (x1 - x0) * weight;
    return;
  }
  data[base + i0] = (data[base + i0] ?? 0) + (i0 + 1 - x0) * weight;
  for (let i = i0 + 1; i < i1; i++) data[base + i] = (data[base + i] ?? 0) + weight;
  data[base + i1] = (data[base + i1] ?? 0) + (x1 - i1) * weight;
}

function multiplyCoverage(target: Coverage, by: Coverage): void {
  const w = target.rect.x1 - target.rect.x0;
  for (let y = target.rect.y0; y < target.rect.y1; y++)
    for (let x = target.rect.x0; x < target.rect.x1; x++) {
      const i = (y - target.rect.y0) * w + (x - target.rect.x0);
      target.data[i] = (target.data[i] ?? 0) * coverageAt(by, x, y);
    }
}

function coverageAt(c: Coverage, x: number, y: number): number {
  if (x < c.rect.x0 || y < c.rect.y0 || x >= c.rect.x1 || y >= c.rect.y1) return 0;
  const w = c.rect.x1 - c.rect.x0;
  const v = c.data[(y - c.rect.y0) * w + (x - c.rect.x0)] ?? 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Scale a surface's alpha by a coverage buffer — what a clip path does to an isolated layer. */
function applyCoverage(surface: Surface2D, coverage: Coverage): void {
  const { width, height } = surface.descriptor.extent;
  const c: Sample = [0, 0, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const k = coverageAt(coverage, x, y);
      if (k >= 1) continue;
      getSample(surface, x, y, c);
      if (c[3] === 0) continue;
      setSample(surface, x, y, [c[0], c[1], c[2], c[3] * k]);
    }
}

type Sampler = PaintSampler;

function paintCoverage(target: Surface2D, coverage: Coverage, paint: Paint, ctx: Ctx): void {
  const sampler = paintSampler(paint, ctx);
  if (!sampler) return;
  fillWithSampler(target, coverage.rect, sampler, coverage, "normal", 1, false);
}

function fillWithSampler(
  target: Surface2D,
  rect: PixelRect,
  sampler: Sampler,
  coverage: Coverage | null,
  mode: BlendMode,
  opacity: number,
  erase: boolean,
): void {
  const clipped = intersectRect(rect, rectOfSize(target.descriptor.extent.width, target.descriptor.extent.height));
  if (isEmptyRect(clipped)) return;
  const src: Sample = [0, 0, 0, 0];
  const dst: Sample = [0, 0, 0, 0];
  for (let y = clipped.y0; y < clipped.y1; y++)
    for (let x = clipped.x0; x < clipped.x1; x++) {
      const k = coverage ? coverageAt(coverage, x, y) : 1;
      if (k <= 0) continue;
      if (!sampler(x, y, src)) continue;
      const as = src[3] * k * opacity;
      if (as <= 0) continue;
      getSample(target, x, y, dst);
      if (erase) {
        setSample(target, x, y, [dst[0], dst[1], dst[2], dst[3] * (1 - as)]);
        continue;
      }
      const ab = dst[3];
      const blended = ab > 0 && mode !== "normal"
        ? blendRgb(mode, [dst[0], dst[1], dst[2]], [src[0], src[1], src[2]])
        : ([src[0], src[1], src[2]] as [number, number, number]);
      const mixed: [number, number, number] = [
        (1 - ab) * src[0] + ab * blended[0],
        (1 - ab) * src[1] + ab * blended[1],
        (1 - ab) * src[2] + ab * blended[2],
      ];
      const ao = as + ab * (1 - as);
      if (ao <= 0) {
        setSample(target, x, y, [0, 0, 0, 0]);
        continue;
      }
      setSample(target, x, y, [
        (as * mixed[0] + ab * dst[0] * (1 - as)) / ao,
        (as * mixed[1] + ab * dst[1] * (1 - as)) / ao,
        (as * mixed[2] + ab * dst[2] * (1 - as)) / ao,
        ao > 1 ? 1 : ao,
      ]);
    }
}

/** A per-device-pixel colour source for a paint, from the ONE shared sampler (`../paint.ts`). */
function paintSampler(paint: Paint, ctx: Ctx): Sampler | null {
  return makePaintSampler(paint, {
    deviceToPaint: invert(ctx.toDevice),
    resolveImage: (ref) => ctx.resolver.image(ref),
    onUnresolved: (ref) =>
      ctx.degradations.push({
        code: "asset-unresolved",
        detail: `paint image ${ref.id} could not be resolved`,
        severity: "dropped",
      }),
    onAsset: (d) => ctx.assets.add(d),
  });
}

// ── images ────────────────────────────────────────────────────────────────────────────────────────

function drawImage(
  ref: ImageRef,
  rect: { x: number; y: number; width: number; height: number },
  crop: { x: number; y: number; width: number; height: number } | undefined,
  world: Mat2D,
  ctx: Ctx,
  target: Surface2D,
  clip: Coverage | null,
  nodeId: string,
  preloaded?: Surface2D,
  fit?: SceneFit,
  sampling?: "auto" | "nearest" | "bilinear" | "box",
): void {
  const source = preloaded ?? ctx.resolver.image(ref);
  if (!source) {
    // An `href`-only image is expressible in SVG and NOT in a compositor: this backend needs real
    // samples and has a PNG decoder only. Named separately from a missing asset because the fix is
    // different — decode it, or render this scene with a vector backend.
    ctx.degradations.push(
      ref.href
        ? {
            code: "image-not-decodable",
            detail: `${ref.id} is available only as a reference (${ref.href.slice(0, 64)}); a raster backend needs decoded samples`,
            severity: "dropped",
            nodeId,
          }
        : {
            code: "asset-unresolved",
            detail: `image ${ref.id} could not be resolved`,
            severity: "dropped",
            nodeId,
          },
    );
    return;
  }
  if (ref.digest) ctx.assets.add(ref.digest);
  const sw = source.descriptor.extent.width;
  const sh = source.descriptor.extent.height;
  if (!sw || !sh || rect.width <= 0 || rect.height <= 0) return;
  const src = crop ?? { x: 0, y: 0, width: sw, height: sh };
  // `fit` decides where the source's box lands inside `rect`; `fill` (the default) is the identity.
  const place = fitRect(src, rect, fit);
  if (place.rect.width <= 0 || place.rect.height <= 0) return;

  // The destination quad in device space; sample by inverse-mapping each covered pixel.
  // `world` is ALREADY scene -> device: `drawNode` starts from `ctx.toDevice` and composes each node's
  // transform onto it. Multiplying `ctx.toDevice` in a second time here applied it TWICE — invisible
  // at scale 1 from the origin, where the transform is identity, and wrong everywhere else.
  const deviceQuad = transformPath(world, pathFromRect(place.rect));
  const cov = coverageOf(deviceQuad, ctx, "nonzero");
  // `cover`, and a `none` larger than the rect, overflow by definition. The placement rect is the clip.
  if (place.clipToDest) {
    multiplyCoverage(cov, coverageOf(transformPath(world, pathFromRect(rect)), ctx, "nonzero"));
  }
  if (clip) multiplyCoverage(cov, clip);
  const toImage = invert(world);
  if (!toImage) return;
  const kx = src.width / place.rect.width;
  const ky = src.height / place.rect.height;

  // How many SOURCE pixels one DEVICE pixel spans, along each source axis. Both device axes
  // contribute under rotation, which is why this is a sum of absolute derivatives rather than a
  // single ratio. It is constant for an affine transform, so it is computed once.
  const o = applyPoint(toImage, { x: 0.5, y: 0.5 });
  const dxPix = applyPoint(toImage, { x: 1.5, y: 0.5 });
  const dyPix = applyPoint(toImage, { x: 0.5, y: 1.5 });
  const footX = (Math.abs(dxPix.x - o.x) + Math.abs(dyPix.x - o.x)) * kx;
  const footY = (Math.abs(dxPix.y - o.y) + Math.abs(dyPix.y - o.y)) * ky;

  // `auto` CHOOSES, and the choice is reported rather than assumed. Bilinear point-samples once per
  // output pixel, so past ~2x minification it skips source pixels entirely and aliases; a box filter
  // averages the footprint. Same threshold `resampleSurface` uses, deliberately — one rule, two
  // call sites.
  const filter: ResampleFilter =
    sampling && sampling !== "auto" ? sampling : footX > 2 || footY > 2 ? "box" : "bilinear";
  if (!sampling || sampling === "auto") {
    ctx.autoSampling.set(filter, (ctx.autoSampling.get(filter) ?? 0) + 1);
  }

  const sample: Sampler = (x, y, out) => {
    const p = applyPoint(toImage, { x: x + 0.5, y: y + 0.5 });
    const ix = src.x + (p.x - place.rect.x) * kx;
    const iy = src.y + (p.y - place.rect.y) * ky;
    switch (filter) {
      case "nearest":
        nearest(source, ix, iy, out);
        break;
      case "box":
        box(source, ix, iy, footX, footY, out);
        break;
      case "bilinear":
        bilinear(source, ix - 0.5, iy - 0.5, out);
        break;
    }
    return true;
  };
  fillWithSampler(target, cov.rect, sample, cov, "normal", 1, false);
}

/** The source texel a point lands in. Nothing is invented — what mask and index data need. */
function nearest(s: Surface2D, x: number, y: number, out: Sample): void {
  const w = s.descriptor.extent.width;
  const h = s.descriptor.extent.height;
  getSample(
    s,
    Math.min(w - 1, Math.max(0, Math.floor(x))),
    Math.min(h - 1, Math.max(0, Math.floor(y))),
    out,
  );
}

/**
 * Area average over the source footprint of ONE device pixel — the minification filter.
 *
 * The footprint is clamped to at least one texel on each axis so this degrades to `nearest` rather
 * than to an empty sum when it is called on a magnification (which `auto` never does, but an explicit
 * `sampling: "box"` may).
 */
function box(s: Surface2D, cx: number, cy: number, fx: number, fy: number, out: Sample): void {
  const w = s.descriptor.extent.width;
  const h = s.descriptor.extent.height;
  const hx = Math.max(0.5, fx / 2);
  const hy = Math.max(0.5, fy / 2);
  const x0 = Math.max(0, Math.floor(cx - hx));
  const x1 = Math.min(w - 1, Math.ceil(cx + hx) - 1);
  const y0 = Math.max(0, Math.floor(cy - hy));
  const y1 = Math.min(h - 1, Math.ceil(cy + hy) - 1);
  out[0] = out[1] = out[2] = out[3] = 0;
  if (x1 < x0 || y1 < y0) return;
  const p: Sample = [0, 0, 0, 0];
  let n = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      getSample(s, x, y, p);
      out[0]! += p[0]!;
      out[1]! += p[1]!;
      out[2]! += p[2]!;
      out[3]! += p[3]!;
      n++;
    }
  out[0]! /= n;
  out[1]! /= n;
  out[2]! /= n;
  out[3]! /= n;
}

function bilinear(s: Surface2D, x: number, y: number, out: Sample): void {
  const w = s.descriptor.extent.width;
  const h = s.descriptor.extent.height;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const p: Sample = [0, 0, 0, 0];
  out[0] = out[1] = out[2] = out[3] = 0;
  for (const [ox, oy, weight] of [
    [0, 0, (1 - fx) * (1 - fy)],
    [1, 0, fx * (1 - fy)],
    [0, 1, (1 - fx) * fy],
    [1, 1, fx * fy],
  ] as const) {
    const ix = Math.min(w - 1, Math.max(0, x0 + ox));
    const iy = Math.min(h - 1, Math.max(0, y0 + oy));
    getSample(s, ix, iy, p);
    out[0] += p[0] * weight;
    out[1] += p[1] * weight;
    out[2] += p[2] * weight;
    out[3] += p[3] * weight;
  }
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────────

function drawText(node: SceneText, ctx: Ctx, world: Mat2D, target: Surface2D, clip: Coverage | null): void {
  for (const f of node.layout.fonts) ctx.fonts.set(`${f.resolved ?? f.family}/${f.digest ?? ""}`, f);
  if (node.layout.substitutions.length) {
    for (const s of node.layout.substitutions)
      ctx.degradations.push({
        code: "font-substituted",
        detail: `"${s.requested}" is not available; laid out with "${s.used}"`,
        severity: "substitution",
        nodeId: node.id,
      });
  }
  if (node.layout.approximateAdvances > 0) {
    ctx.degradations.push({
      code: "advances-estimated",
      detail: `${node.layout.approximateAdvances} glyph advances were estimated rather than measured`,
      severity: "approximation",
      nodeId: node.id,
    });
  }
  if (node.layout.missingCodepoints.length) {
    ctx.degradations.push({
      code: "glyphs-missing",
      detail: `no face in the chain has ${node.layout.missingCodepoints.length} codepoint(s)`,
      severity: "dropped",
      nodeId: node.id,
    });
  }
  // `world` is ALREADY scene-space -> device space: `drawNode` starts from `ctx.toDevice` and composes
  // each node's transform onto it, which is why `drawContent`'s path case transforms by `world` alone.
  // The previous `multiply(ctx.toDevice, world)` here applied the device transform TWICE; it was
  // invisible because every test renders at scale 1 from the origin, where that transform is identity.
  // The same double application is still present in `drawImage`, which is outside this change.
  const local = world;
  // How many glyphs had to fall back to a box, and which faces they belonged to. Counted rather than
  // asserted: a plan can legitimately mix a face with outlines and a fallback face without them, and
  // "some of this text is boxes" is a different fact from "all of it is".
  let boxedGlyphs = 0;
  const boxedFaces = new Set<string>();
  for (const line of node.layout.lines) {
    for (const run of line.runs) {
      const outlines = glyphOutlinesFor(run.font);
      const color = run.style.color ?? (node.fill?.kind === "solid" ? node.fill.color : ([0, 0, 0, 1] as Rgba));
      const sampler = paintSampler({ kind: "solid", color }, ctx);
      if (!sampler) continue;
      const strokePaint =
        node.stroke && node.stroke.paint.kind !== "none" && node.stroke.width > 0 ? node.stroke : null;
      const strokeSampler = strokePaint ? paintSampler(strokePaint.paint, ctx) : null;
      for (const g of run.glyphs) {
        if (isTextWhitespace(g.codepoint)) continue;
        const pen = translation(node.origin.x + g.x, node.origin.y + g.y);
        const outline =
          outlines && g.glyphId >= 0 && outlines.has(g.glyphId)
            ? outlines.path(g.glyphId, run.style.sizePx)
            : null;
        if (outline) {
          if (!outline.subpaths.length) continue; // a present-but-blank glyph draws nothing
          const world_ = transformPath(multiply(local, pen), outline);
          const cov = coverageOf(world_, ctx, "nonzero");
          if (clip) multiplyCoverage(cov, clip);
          fillWithSampler(target, cov.rect, sampler, cov, "normal", 1, false);
          if (strokePaint && strokeSampler) {
            // Now that a glyph is a real path, an outlined title is real outline expansion rather
            // than a silently dropped stroke.
            const expanded = strokeToPath(world_, {
              width: strokePaint.width * scaleOf(world),
              cap: strokePaint.cap,
              join: strokePaint.join,
              miterLimit: strokePaint.miterLimit,
            });
            const scov = coverageOf(expanded, ctx, "nonzero");
            if (clip) multiplyCoverage(scov, clip);
            fillWithSampler(target, scov.rect, strokeSampler, scov, "normal", 1, false);
          }
          continue;
        }
        boxedGlyphs++;
        boxedFaces.add(run.font.resolved ?? run.font.family);
        if (g.advance <= 0) continue;
        // A box the height of the face's x-height, sitting on the baseline: the closest honest stand-in
        // for a glyph when the outline is unavailable.
        const boxHeight = run.style.sizePx * 0.52;
        const box = pathFromRect({
          x: node.origin.x + g.x + g.advance * 0.08,
          y: node.origin.y + g.y - boxHeight,
          width: Math.max(0.5, g.advance * 0.84),
          height: boxHeight,
        });
        const cov = coverageOf(transformPath(local, box), ctx, "nonzero");
        if (clip) multiplyCoverage(cov, clip);
        fillWithSampler(target, cov.rect, sampler, cov, "normal", 1, false);
      }
      if (run.style.underline || run.style.strikethrough) {
        const yOffset = run.style.underline ? run.style.sizePx * 0.1 : -run.style.sizePx * 0.25;
        const rule = pathFromRect({
          x: node.origin.x + run.x,
          y: node.origin.y + run.baseline + yOffset,
          width: run.width,
          height: Math.max(0.5, run.style.sizePx * 0.05),
        });
        const cov = coverageOf(transformPath(local, rule), ctx, "nonzero");
        if (clip) multiplyCoverage(cov, clip);
        fillWithSampler(target, cov.rect, sampler, cov, "normal", 1, false);
      }
    }
  }

  // THE named limit, emitted only when it actually bit. A plan whose faces carry outlines gets real
  // glyphs and no degradation; one that does not says exactly how many glyphs and which faces.
  if (boxedGlyphs > 0) {
    ctx.degradations.push({
      code: "glyph-outlines-unavailable",
      detail:
        `no glyph outlines are registered for ${[...boxedFaces].map((f) => `"${f}"`).join(", ")}; ` +
        `${boxedGlyphs} glyph(s) are drawn as filled boxes at the layout plan's exact positions and advances`,
      severity: "approximation",
      nodeId: node.id,
    });
  }
}

/** Whitespace draws nothing, outline or not — a space with a real outline is still an empty contour. */
function isTextWhitespace(codepoint: number): boolean {
  return codepoint === 0x20 || codepoint === 0x09 || codepoint === 0x0a || codepoint === 0x0d;
}

// ── effects ───────────────────────────────────────────────────────────────────────────────────────

function applyEffect(surface: Surface2D, effect: Effect, ctx: Ctx): Surface2D {
  switch (effect.kind) {
    case "blur":
      return blurSurface(surface, effect.radius * ctx.request.scale, 3);
    case "drop-shadow": {
      const shadow = createSurface(ctx.descriptor);
      const src: Sample = [0, 0, 0, 0];
      const { width, height } = ctx.descriptor.extent;
      const dx = Math.round(effect.dx * ctx.request.scale);
      const dy = Math.round(effect.dy * ctx.request.scale);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          getSample(surface, x - dx, y - dy, src);
          if (src[3] <= 0) continue;
          setSample(shadow, x, y, [effect.color[0], effect.color[1], effect.color[2], src[3] * effect.color[3]]);
        }
      const blurred = effect.blur > 0 ? blurSurface(shadow, effect.blur * ctx.request.scale, 3) : shadow;
      compositeSurface(blurred, surface, { mode: "normal", opacity: 1 });
      return blurred;
    }
    case "inner-shadow": {
      ctx.degradations.push({
        code: "effect-unsupported",
        detail: "inner-shadow is not implemented by the reference backend",
        severity: "dropped",
      });
      return surface;
    }
    case "operator": {
      if (effect.materialized) {
        const pinned = ctx.resolver.image(effect.materialized);
        if (pinned) {
          const out = createSurface(ctx.descriptor);
          compositeSurface(out, pinned, { mode: "normal", opacity: 1 });
          if (effect.materialized.digest) ctx.assets.add(effect.materialized.digest);
          return out;
        }
        // A pinned result that will not resolve is a broken reference to REPORT, never a licence to
        // re-derive one. Falling through here would let a render re-run a model — the same second
        // door `executePlan` had.
        ctx.degradations.push({
          code: "operator-materialized-unresolved",
          detail: `"${effect.operator}" is pinned to ${effect.materialized.id}, which could not be resolved; it was NOT regenerated`,
          severity: "dropped",
        });
        return surface;
      }
      const decision = ctx.resolver.resolveOperator?.(
        effect.operator,
        effect.params,
        surface.descriptor,
        ctx.request.policy,
      );
      if (!decision || decision.kind === "refuse") {
        ctx.degradations.push({
          code: decision?.code ?? "operator-unavailable",
          detail:
            decision?.detail ?? `no implementation of "${effect.operator}" is available under this policy`,
          severity: ctx.request.policy.allowApproximation ? "dropped" : "refused",
        });
        return surface;
      }
      return decision.run(surface, {
        origin: { x: ctx.request.region.x0, y: ctx.request.region.y0 },
        scale: ctx.request.scale,
      });
    }
  }
}

/** Render a mask subtree to a greyscale coverage surface (luminance or alpha, as declared). */
function renderMask(
  mask: SceneNode,
  ctx: Ctx,
  world: Mat2D,
  maskType: "luminance" | "alpha",
): Surface2D {
  const layer = createSurface(ctx.descriptor);
  drawNode(mask, ctx, world, layer);
  const out = createSurface(ctx.descriptor);
  const c: Sample = [0, 0, 0, 0];
  const { width, height } = ctx.descriptor.extent;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      getSample(layer, x, y, c);
      const v = maskType === "alpha" ? c[3] : luma(c[0], c[1], c[2]) * c[3];
      setSample(out, x, y, [v, v, v, 1]);
    }
  return out;
}
