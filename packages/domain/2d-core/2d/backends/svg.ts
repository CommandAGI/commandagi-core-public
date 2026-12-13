/**
 * THE SVG BACKEND — vector out, with the same layout plan going in.
 *
 * It is the backend for anything that must stay vector: an SVG export, an `<img>`-able thumbnail that
 * scales, and (via the same emitted geometry) the PDF and PPTX writers, which consume `Scene2D`
 * directly rather than re-interpreting a domain document.
 *
 * Text is emitted as a `<text>` with an EXPLICIT per-glyph `x` list, so the viewer's shaper cannot
 * re-lay-out the line. That is the difference between "SVG text" and "SVG text that matches the
 * editor": a viewer with a different font still gets the glyphs at our positions, and the report says
 * the face was substituted. `textAsOutlines` converts instead, trading editability for exactness —
 * and the report names which trade was taken, never claiming both.
 *
 * `textAsOutlines` works when the layout plan's faces carry outlines, which they do exactly when the
 * plan was laid out against a parsed font file (`text/fontFile.ts`). One filled `<path>` per glyph run,
 * reported as `text-outlined` (info). When a face has no registered outlines the request is REFUSED by
 * name and the run stays a `<text>`, because emitting boxes that claim to be glyphs is the one thing
 * this backend has always refused to do.
 */

import { BLEND_MODES } from "../../color/blend.js";
import { formatCssRgba, formatHex6 } from "../../color/css.js";
import { scaleRect } from "../../image/region.js";
import { encodePng } from "../../image/codec/png.js";
import type { Surface2D } from "../../image/surface.js";
import { strokeToPath, transformPath, translation, type Mat2D, type Path, type Rect } from "../geometry.js";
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
import { sceneDigest } from "../scene.js";
import { glyphOutlinesFor } from "../../text/fontFile.js";
import { clusterSpans, runIsReshapedByPlatform } from "../../text/clusters.js";
import {
  emptyReport,
  type Backend,
  type BackendCapabilities,
  type Degradation,
  type RenderRequest,
  type RenderResult,
  type ResourceResolver,
} from "../runtime.js";

export const SVG_CAPABILITIES: BackendCapabilities = {
  id: "commandagi/svg",
  version: "1",
  primitives: ["path", "image", "text", "group", "renderable"],
  blendModes: [...BLEND_MODES],
  colorSpaces: ["srgb"],
  sampleFormats: [],
  text: "layout-plan",
  // The default output delegates glyph rendering to the viewer; `textAsOutlines` converts instead, and
  // whether a given plan's faces CAN be converted is a fact about that plan, reported per render.
  glyphOutlines: true,
  effects: ["blur", "drop-shadow"],
  maxDimension: Number.MAX_SAFE_INTEGER,
  tiling: false,
  deterministic: true,
  preservesVector: true,
  preservesEditability: true,
  requires: [],
};

export interface SvgBackendOptions {
  /** Convert text to filled outlines: exact appearance, no selectable text. Reported either way. */
  textAsOutlines?: boolean;
  /**
   * Convert only the runs a `<text>` cannot draw as the plan shaped them: a right-to-left run, or one whose clusters
   * are not one character to one glyph — when the run's face has registered outlines. SVG starts a new text chunk at
   * every absolute `x`, and a viewer neither joins nor reorders across chunks, so Arabic set as positioned characters
   * shows each letter isolated. The rest stays selectable `<text>`. Reported as `text-outlined`.
   */
  outlineShapedText?: boolean;
  /** Embed referenced images as data URIs. Off means the SVG references them and may not be portable. */
  embedImages?: boolean;
  /** Pretty-print with newlines. Off produces one line, which is what a data URI wants. */
  pretty?: boolean;
  /**
   * Emit only the CONTENT, with no root `<svg>` element.
   *
   * For a caller that owns the root itself — an editor whose pointer handlers live on its own `<svg>`,
   * a page that inlines several scenes. Without it the only way to get a fragment is to slice the
   * string this backend just produced, which is what EDA was doing.
   */
  fragment?: boolean;
  /**
   * Override the root's width/height UNITS. Absent means: derive from the scene's own `unit`.
   *
   * A `Scene2D` already carries the fact (`unit: "mm-pcb"` for a board plot), and a unitless root is a
   * fab plot that prints at whatever the viewer assumes — so this backend now says `mm` when the scene
   * says millimetres, rather than making every caller re-tag two attributes afterwards.
   */
  rootUnit?: string;
}

export function svgBackend(options: SvgBackendOptions = {}): Backend {
  return {
    capabilities: SVG_CAPABILITIES,
    render(scene, request, resolver) {
      return renderSceneToSvg(scene, request, resolver, options);
    },
  };
}

interface Ctx {
  out: string[];
  defs: string[];
  resolver: ResourceResolver;
  degradations: Degradation[];
  assets: Set<string>;
  fonts: Map<string, import("../../text/types.js").FontIdentity>;
  options: SvgBackendOptions;
  idSeq: number;
  pretty: boolean;
}

export function renderSceneToSvg(
  scene: Scene2D,
  request: RenderRequest,
  resolver: ResourceResolver,
  options: SvgBackendOptions = {},
): RenderResult {
  const started = typeof performance !== "undefined" ? performance.now() : Date.now();
  const outRect = scaleRect(request.region, request.scale);
  const width = Math.max(0, outRect.x1 - outRect.x0);
  const height = Math.max(0, outRect.y1 - outRect.y0);
  const report = emptyReport(SVG_CAPABILITIES.id, SVG_CAPABILITIES.version, request, sceneDigest(scene));

  const ctx: Ctx = {
    out: [],
    defs: [],
    resolver,
    degradations: report.degradations,
    assets: new Set(),
    fonts: new Map(),
    options,
    idSeq: 0,
    pretty: options.pretty ?? true,
  };

  if (scene.background) {
    const fill = paintRef(ctx, scene.background);
    if (fill)
      ctx.out.push(
        `<rect x="${request.region.x0}" y="${request.region.y0}" width="${request.region.x1 - request.region.x0}" height="${request.region.y1 - request.region.y0}" fill="${fill}"/>`,
      );
  }
  for (const node of scene.nodes) emitNode(node, ctx);

  const nl = ctx.pretty ? "\n" : "";
  const viewBox = `${request.region.x0} ${request.region.y0} ${request.region.x1 - request.region.x0} ${request.region.y1 - request.region.y0}`;
  const defs = ctx.defs.length ? `<defs>${nl}${ctx.defs.join(nl)}${nl}</defs>${nl}` : "";
  const body = defs + ctx.out.join(nl);
  const unit = options.rootUnit ?? rootUnitFor(scene.unit);
  const vector = options.fragment
    ? body
    : `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
      `width="${width}${unit}" height="${height}${unit}" viewBox="${viewBox}">${nl}` +
      body +
      `${nl}</svg>`;

  report.assets = [...ctx.assets];
  report.fonts = [...ctx.fonts.values()];
  report.timings.totalMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
  return { vector, report };
}

function emitNode(node: SceneNode, ctx: Ctx): void {
  if (node.visible === false) return;
  const attrs: string[] = [];
  if (node.transform) {
    const m = node.transform;
    attrs.push(`transform="matrix(${m.join(" ")})"`);
  }
  if (node.opacity != null && node.opacity < 1) attrs.push(`opacity="${round(node.opacity)}"`);
  if (node.blend && node.blend !== "normal") attrs.push(`style="mix-blend-mode:${node.blend}"`);
  if (node.erase)
    ctx.degradations.push({
      code: "erase-unsupported",
      detail: "SVG has no destination-out primitive; the node is drawn normally",
      severity: "approximation",
      nodeId: node.id,
    });
  if (node.label) attrs.push(`aria-label="${escapeAttr(node.label)}"`);
  if (node.role) attrs.push(`role="${escapeAttr(node.role)}"`);

  if (node.clip) {
    const id = `clip${ctx.idSeq++}`;
    ctx.defs.push(
      `<clipPath id="${id}" clipPathUnits="userSpaceOnUse">` +
        `<path d="${pathData(node.clip)}" clip-rule="${node.clipRule ?? "nonzero"}"/></clipPath>`,
    );
    attrs.push(`clip-path="url(#${id})"`);
  }
  if (node.mask) {
    const id = `mask${ctx.idSeq++}`;
    const inner: Ctx = { ...ctx, out: [] };
    emitNode(node.mask, inner);
    ctx.defs.push(
      `<mask id="${id}" maskUnits="userSpaceOnUse" style="mask-type:${node.maskType === "alpha" ? "alpha" : "luminance"}">${inner.out.join("")}</mask>`,
    );
    attrs.push(`mask="url(#${id})"`);
  }
  const filterId = emitFilter(node.effects ?? [], ctx, node.id);
  if (filterId) attrs.push(`filter="url(#${filterId})"`);

  const open = attrs.length ? ` ${attrs.join(" ")}` : "";
  switch (node.kind) {
    case "group": {
      ctx.out.push(`<g${open}>`);
      for (const child of node.children) emitNode(child, ctx);
      ctx.out.push("</g>");
      return;
    }
    case "path": {
      const d = pathData(node.path);
      const fill = node.fill && node.fill.kind !== "none" ? paintRef(ctx, node.fill) : "none";
      const parts = [`d="${d}"`, `fill="${fill ?? "none"}"`];
      if (node.fillRule === "evenodd") parts.push(`fill-rule="evenodd"`);
      if (node.stroke && node.stroke.paint.kind !== "none" && node.stroke.width > 0)
        parts.push(...strokeAttrs(ctx, node.stroke, node.id));
      ctx.out.push(`<path${open} ${parts.join(" ")}/>`);
      return;
    }
    case "image": {
      emitImage(ctx, node.image, node.rect, open, node.id, undefined, node.crop, node.fit, node.sampling);
      return;
    }
    case "text":
      emitText(ctx, node, open);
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
      if ("descriptor" in resolved) {
        emitImage(
          ctx,
          { id: node.ref.locator, digest: node.ref.digest },
          node.rect,
          open,
          node.id,
          resolved as Surface2D,
          node.crop,
          node.fit,
        );
        return;
      }
      const sub = resolved as Scene2D;
      // A crop is the part of the referenced scene that is fitted, in the scene's own units; the rest stays out.
      const src = node.crop ?? sub.bounds;
      // The SAME fitRect the other two backends call. SVG has `preserveAspectRatio`, which would do
      // this natively for an <image> — but not for an instanced scene, and not for `none`, and a
      // second implementation of the same four words is exactly what this substrate exists to prevent.
      const place = fitRect(src, node.rect, node.fit);
      const sx = src.width > 0 ? place.rect.width / src.width : 1;
      const sy = src.height > 0 ? place.rect.height / src.height : 1;
      const fitClip = place.clipToDest ? ` clip-path="url(#${rectClip(ctx, node.rect)})"` : "";
      const cropClip = node.crop ? ` clip-path="url(#${rectClip(ctx, place.rect)})"` : "";
      ctx.out.push(
        `<g${open}${fitClip}><g${cropClip}><g transform="translate(${round(place.rect.x)} ${round(place.rect.y)}) scale(${round(sx)} ${round(sy)}) translate(${round(-src.x)} ${round(-src.y)})">`,
      );
      for (const child of sub.nodes) emitNode(child, ctx);
      ctx.out.push("</g></g></g>");
      return;
    }
  }
}

export function pathData(path: Path): string {
  const parts: string[] = [];
  for (const sp of path.subpaths) {
    parts.push(`M${round(sp.start.x)} ${round(sp.start.y)}`);
    for (const seg of sp.segments) {
      if (seg.c1 && seg.c2)
        parts.push(
          `C${round(seg.c1.x)} ${round(seg.c1.y)} ${round(seg.c2.x)} ${round(seg.c2.y)} ${round(seg.to.x)} ${round(seg.to.y)}`,
        );
      else parts.push(`L${round(seg.to.x)} ${round(seg.to.y)}`);
    }
    if (sp.closed) parts.push("Z");
  }
  return parts.join(" ");
}

function strokeAttrs(ctx: Ctx, stroke: Stroke, nodeId: string): string[] {
  const out = [
    `stroke="${paintRef(ctx, stroke.paint) ?? "none"}"`,
    `stroke-width="${round(stroke.width)}"`,
  ];
  if (stroke.cap) out.push(`stroke-linecap="${stroke.cap}"`);
  if (stroke.join) out.push(`stroke-linejoin="${stroke.join}"`);
  if (stroke.miterLimit != null) out.push(`stroke-miterlimit="${round(stroke.miterLimit)}"`);
  if (stroke.dash?.length) out.push(`stroke-dasharray="${stroke.dash.map(round).join(" ")}"`);
  if (stroke.dashOffset) out.push(`stroke-dashoffset="${round(stroke.dashOffset)}"`);
  if (stroke.align && stroke.align !== "center")
    ctx.degradations.push({
      code: "stroke-alignment-approximated",
      detail: `SVG strokes are centred; "${stroke.align}" alignment is approximated`,
      severity: "approximation",
      nodeId,
    });
  return out;
}

function paintRef(ctx: Ctx, paint: Paint): string | null {
  switch (paint.kind) {
    case "none":
      return null;
    case "solid":
      return paint.color[3] >= 1 ? `#${formatHex6(paint.color)}` : formatCssRgba(paint.color);
    case "linear": {
      const id = `grad${ctx.idSeq++}`;
      const stops = paint.stops
        .map(
          (s) =>
            `<stop offset="${round(s.offset)}" stop-color="#${formatHex6(s.color)}" stop-opacity="${round(s.color[3])}"/>`,
        )
        .join("");
      const t = paint.transform ? ` gradientTransform="matrix(${paint.transform.join(" ")})"` : "";
      ctx.defs.push(
        `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round(paint.from.x)}" y1="${round(paint.from.y)}" x2="${round(paint.to.x)}" y2="${round(paint.to.y)}" spreadMethod="${paint.spread ?? "pad"}"${t}>${stops}</linearGradient>`,
      );
      return `url(#${id})`;
    }
    case "radial": {
      const id = `grad${ctx.idSeq++}`;
      const f = paint.focal ?? paint.center;
      const stops = paint.stops
        .map(
          (s) =>
            `<stop offset="${round(s.offset)}" stop-color="#${formatHex6(s.color)}" stop-opacity="${round(s.color[3])}"/>`,
        )
        .join("");
      const t = paint.transform ? ` gradientTransform="matrix(${paint.transform.join(" ")})"` : "";
      ctx.defs.push(
        `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round(paint.center.x)}" cy="${round(paint.center.y)}" r="${round(paint.radius)}" fx="${round(f.x)}" fy="${round(f.y)}" spreadMethod="${paint.spread ?? "pad"}"${t}>${stops}</radialGradient>`,
      );
      return `url(#${id})`;
    }
    case "conic": {
      // SVG 1.1 has no conic gradient. Report and fall back rather than emitting something that
      // renders as a plain radial with no explanation.
      ctx.degradations.push({
        code: "gradient-kind-approximated",
        detail: "SVG has no conic gradient; it is emitted as a radial gradient",
        severity: "approximation",
      });
      return paintRef(ctx, {
        kind: "radial",
        center: paint.center,
        radius: 1,
        stops: paint.stops,
        transform: paint.transform,
      });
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
      const id = `pat${ctx.idSeq++}`;
      const href = dataUri(surface);
      const w = surface.descriptor.extent.width;
      const h = surface.descriptor.extent.height;
      const t = paint.transform ? ` patternTransform="matrix(${paint.transform.join(" ")})"` : "";
      ctx.defs.push(
        `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${w}" height="${h}"${t}><image href="${href}" width="${w}" height="${h}"/></pattern>`,
      );
      return `url(#${id})`;
    }
  }
}

/** A rect clipPath in `defs`, returning its id. What `cover` and an oversize `none` need. */
function rectClip(ctx: Ctx, r: Rect): string {
  const id = `fit${ctx.idSeq++}`;
  ctx.defs.push(
    `<clipPath id="${id}" clipPathUnits="userSpaceOnUse">` +
      `<rect x="${round(r.x)}" y="${round(r.y)}" width="${round(r.width)}" height="${round(r.height)}"/></clipPath>`,
  );
  return id;
}

/**
 * `image-rendering` for a sampling request.
 *
 * SVG can express "do not interpolate" exactly and nothing else: `optimizeQuality` is a HINT, and no
 * viewer is required to implement a box filter. So `nearest` is honoured and `box` is reported as the
 * approximation it is, rather than emitted and assumed.
 */
function samplingAttr(
  ctx: Ctx,
  sampling: "auto" | "nearest" | "bilinear" | "box" | undefined,
  nodeId: string,
): string {
  switch (sampling) {
    case "nearest":
      return ` image-rendering="pixelated"`;
    case "box":
      ctx.degradations.push({
        code: "sampling-approximated",
        detail: "SVG has no box filter; emitted with image-rendering:optimizeQuality",
        severity: "approximation",
        nodeId,
      });
      return ` image-rendering="optimizeQuality"`;
    case "bilinear":
      return ` image-rendering="optimizeQuality"`;
    default:
      return "";
  }
}

function emitImage(
  ctx: Ctx,
  ref: ImageRef,
  rect: Rect,
  open: string,
  nodeId: string,
  preloaded?: Surface2D,
  crop?: Rect,
  fit?: SceneFit,
  sampling?: "auto" | "nearest" | "bilinear" | "box",
): void {
  // An `href` is emitted VERBATIM. That is the whole point of it: a remote JPEG or a data URI this
  // package has no decoder for is still perfectly expressible in SVG, and re-encoding a decoded copy
  // would be both lossier and larger than passing the reference through.
  if (!preloaded && ref.href) {
    if (ref.digest) ctx.assets.add(ref.digest);
    // No decoded samples means no intrinsic size, so `fitRect` has nothing to work from. SVG's OWN
    // `preserveAspectRatio` does, though — the viewer knows the size once it has fetched the href —
    // so this is the one place the native attribute is the right answer rather than a second
    // implementation. `none` and `fill` are the same thing; the other two map exactly.
    const par = PRESERVE_ASPECT[fit ?? "fill"];
    if (fit === "none") {
      ctx.degradations.push({
        code: "fit-approximated",
        detail: `"none" needs the image's intrinsic size, which a referenced (undecoded) image does not provide; drawn as "contain"`,
        severity: "approximation",
        nodeId,
      });
    }
    ctx.out.push(
      `<image${open} href="${escapeAttr(ref.href)}" x="${round(rect.x)}" y="${round(rect.y)}" width="${round(rect.width)}" height="${round(rect.height)}" preserveAspectRatio="${par}"${samplingAttr(ctx, sampling, nodeId)}/>`,
    );
    if (!ref.href.startsWith("data:")) {
      ctx.degradations.push({
        code: "image-referenced-not-embedded",
        detail: `${ref.id} is referenced by URL, so this SVG is not self-contained`,
        severity: "info",
        nodeId,
      });
    }
    return;
  }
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
  const sw = surface.descriptor.extent.width;
  const sh = surface.descriptor.extent.height;
  const src = crop ?? { x: 0, y: 0, width: sw, height: sh };
  // The SHARED fitRect, not `preserveAspectRatio` — the samples are decoded here, so this backend can
  // and must land the image exactly where the other two do.
  const place = fitRect(src, rect, fit);
  if (place.rect.width <= 0 || place.rect.height <= 0) return;

  // `crop` is expressed by drawing the WHOLE image, scaled so the crop window lands on `place.rect`,
  // behind a clip of that window. SVG has no source-rect on `<image>`.
  const k = crop ? { x: sw / src.width, y: sh / src.height } : { x: 1, y: 1 };
  const full = {
    x: place.rect.x - (src.x / src.width) * place.rect.width,
    y: place.rect.y - (src.y / src.height) * place.rect.height,
    width: place.rect.width * k.x,
    height: place.rect.height * k.y,
  };
  const clipRect = place.clipToDest ? rect : crop ? place.rect : null;
  const clipAttr = clipRect ? ` clip-path="url(#${rectClip(ctx, clipRect)})"` : "";
  ctx.out.push(
    `<image${open}${clipAttr} href="${dataUri(surface)}" x="${round(full.x)}" y="${round(full.y)}" width="${round(full.width)}" height="${round(full.height)}" preserveAspectRatio="none"${samplingAttr(ctx, sampling, nodeId)}/>`,
  );
}

/** `fit` in SVG's own vocabulary — used only where this backend cannot compute the placement itself. */
const PRESERVE_ASPECT: Record<SceneFit, string> = {
  fill: "none",
  contain: "xMidYMid meet",
  cover: "xMidYMid slice",
  none: "xMidYMid meet",
};

function dataUri(surface: Surface2D): string {
  const png = encodePng(surface);
  return `data:image/png;base64,${base64(png)}`;
}

function base64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  // eslint-disable-next-line no-undef
  return btoa(binary);
}

function emitText(ctx: Ctx, node: SceneText, open: string): void {
  for (const f of node.layout.fonts) ctx.fonts.set(`${f.resolved ?? f.family}/${f.digest ?? ""}`, f);
  for (const s of node.layout.substitutions)
    ctx.degradations.push({
      code: "font-substituted",
      detail: `"${s.requested}" is not available; laid out with "${s.used}"`,
      severity: "substitution",
      nodeId: node.id,
    });

  // Outlining is decided PER RUN, because a plan may legitimately mix a face that has outlines with a
  // fallback face that does not. Deciding it once for the node would either refuse a conversion that
  // was possible for most of the text or claim one that was not possible for some of it.
  const outlinedRuns: string[] = [];
  let reshapedRuns = 0;
  const unoutlinedFaces = new Set<string>();
  let outlinedGlyphs = 0;

  const parts: string[] = [`<text${open} xml:space="preserve">`];
  for (const line of node.layout.lines) {
    for (const run of line.runs) {
      const family = run.font.resolved ?? run.font.family;
      const color = run.style.color ?? (node.fill?.kind === "solid" ? node.fill.color : ([0, 0, 0, 1] as const));
      // BY CLUSTER, not by glyph. `<text>` cannot name a glyph id without embedding the face, so it
      // carries CHARACTERS — and one codepoint per glyph silently dropped everything a ligature had
      // absorbed. A per-cluster `x` list still pins every cluster where the plan put it; the platform
      // only chooses glyphs INSIDE a cluster.
      const spans = clusterSpans(run, node.layout.plainText);
      const reshaped = runIsReshapedByPlatform(run, node.layout.plainText);
      // One x per CHARACTER, since SVG assigns the list positionally: the cluster's first character
      // takes the cluster's x and the rest are left for the platform to place within it.
      const xs = spans.map((s) => round(node.origin.x + s.x)).join(" ");
      const text = spans.map((s) => s.text).join("");
      if (!text) continue;
      const shaped = ctx.options.outlineShapedText && (run.direction === "rtl" || reshaped);
      if (ctx.options.textAsOutlines || shaped) {
        const outlines = glyphOutlinesFor(run.font);
        if (outlines) {
          const d = outlineRunPath(run, node.origin, outlines);
          if (d) {
            const fillOpacity = (color as readonly number[])[3]! < 1 ? ` fill-opacity="${round((color as readonly number[])[3]!)}"` : "";
            outlinedRuns.push(
              `<path d="${d}" fill="#${formatHex6(color as [number, number, number, number])}"${fillOpacity}/>`,
            );
          }
          outlinedGlyphs += run.glyphs.length;
          continue;
        }
        if (ctx.options.textAsOutlines) unoutlinedFaces.add(family);
      }
      if (reshaped) reshapedRuns += 1;
      const style = [
        `font-family="${escapeAttr(cssFamily(family))}"`,
        `font-size="${round(run.style.sizePx)}"`,
        `font-weight="${run.font.weight}"`,
        run.font.style !== "normal" ? `font-style="${run.font.style}"` : "",
        `fill="#${formatHex6(color as [number, number, number, number])}"`,
        (color as readonly number[])[3]! < 1 ? `fill-opacity="${round((color as readonly number[])[3]!)}"` : "",
        run.style.underline ? `text-decoration="underline"` : "",
        run.direction === "rtl" ? `direction="rtl"` : "",
      ]
        .filter(Boolean)
        .join(" ");
      parts.push(
        `<tspan x="${xs}" y="${round(node.origin.y + run.baseline)}" ${style}>${escapeText(text)}</tspan>`,
      );
    }
  }
  parts.push("</text>");

  if (reshapedRuns) {
    ctx.degradations.push({
      code: "text-reshaped-by-platform",
      detail:
        `${reshapedRuns} run(s) contain clusters this format cannot address by glyph id, so their ` +
        `characters are emitted at the plan's cluster positions and the viewer's shaper picks the glyphs`,
      severity: "approximation",
      nodeId: node.id,
    });
  }

  const hasText = parts.length > 2;
  if (outlinedGlyphs > 0) {
    ctx.degradations.push({
      code: "text-outlined",
      detail: `${outlinedGlyphs} glyph(s) were converted to filled outlines: appearance is preserved, the text is no longer selectable`,
      severity: "info",
      nodeId: node.id,
    });
  }
  if (unoutlinedFaces.size) {
    // Refuse BY NAME rather than emitting boxes that claim to be glyphs. The run is still emitted as
    // real `<text>`, so the picture is not lost — only the conversion the caller asked for.
    ctx.degradations.push({
      code: "glyph-outlines-unavailable",
      detail: `textAsOutlines was requested but no glyph outlines are registered for ${[...unoutlinedFaces].map((f) => `"${f}"`).join(", ")}; those runs are emitted as <text>`,
      severity: "refused",
      nodeId: node.id,
    });
  }
  if (hasText) {
    ctx.degradations.push({
      code: "font-rendering-delegated",
      detail:
        "glyph positions come from the layout plan; the VIEWER rasterizes them, so glyph shapes depend on the fonts it has",
      severity: "info",
      nodeId: node.id,
    });
  }

  if (outlinedRuns.length) ctx.out.push(`<g${open}>${outlinedRuns.join("")}</g>`);
  if (hasText) ctx.out.push(parts.join(""));
}

/**
 * One glyph run as a single `d` string: every glyph's outline, translated to its own pen position.
 *
 * One path per RUN rather than per glyph, because a run shares a fill and SVG has no reason to repeat
 * it — and because a viewer that has to lay out ten thousand `<path>` elements for a page of text is
 * slower for no gain in fidelity.
 */
function outlineRunPath(
  run: import("../../text/types.js").GlyphRun,
  origin: { x: number; y: number },
  outlines: import("../../text/fontFile.js").GlyphOutlineSource,
): string {
  const parts: string[] = [];
  for (const g of run.glyphs) {
    if (g.glyphId < 0 || !outlines.has(g.glyphId)) continue;
    const glyph = outlines.path(g.glyphId, run.style.sizePx);
    if (!glyph.subpaths.length) continue;
    const m: Mat2D = translation(origin.x + g.x, origin.y + g.y);
    parts.push(pathData(transformPath(m, glyph)));
  }
  return parts.join(" ");
}

function emitFilter(effects: readonly Effect[], ctx: Ctx, nodeId: string): string | null {
  if (!effects.length) return null;
  const parts: string[] = [];
  for (const effect of effects) {
    switch (effect.kind) {
      case "blur":
        parts.push(`<feGaussianBlur stdDeviation="${round(effect.radius)}"/>`);
        break;
      case "drop-shadow":
        parts.push(
          `<feDropShadow dx="${round(effect.dx)}" dy="${round(effect.dy)}" stdDeviation="${round(effect.blur)}" flood-color="#${formatHex6(effect.color)}" flood-opacity="${round(effect.color[3])}"/>`,
        );
        break;
      default:
        ctx.degradations.push({
          code: "effect-unsupported",
          detail: `"${effect.kind}" has no SVG filter equivalent and was dropped`,
          severity: "dropped",
          nodeId,
        });
    }
  }
  if (!parts.length) return null;
  const id = `fx${ctx.idSeq++}`;
  ctx.defs.push(`<filter id="${id}" filterUnits="userSpaceOnUse">${parts.join("")}</filter>`);
  return id;
}

/**
 * The CSS length unit for a scene's own unit.
 *
 * A unitless root means "the viewer decides", which for a document that knows it is in millimetres —
 * a PCB plot, a print layout — is a picture that comes out at the wrong physical size.
 */
function rootUnitFor(unit: Scene2D["unit"]): string {
  switch (unit) {
    case "mm":
    case "mm-pcb":
      return "mm";
    case "in":
      return "in";
    case "pt":
      return "pt";
    case "px":
      return "px";
    default:
      // `slide`, `uv`, `mil` and an absent unit have no CSS equivalent; unitless is the honest answer.
      return "";
  }
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Convert a stroked path to an outline — for a target with no native stroke (PPTX freeforms). */
export function outlineStroke(path: Path, stroke: Stroke): Path {
  return strokeToPath(path, {
    width: stroke.width,
    cap: stroke.cap,
    join: stroke.join,
    miterLimit: stroke.miterLimit,
    dash: stroke.dash,
    dashOffset: stroke.dashOffset,
  });
}

/**
 * A face name as the family list a browser can draw it with. The built-in metrics resolve a font to a base-14
 * PostScript name ("Helvetica-Bold"), which no browser knows as a family: it fell back to its default serif and drew
 * the glyphs at Helvetica's advances. The base-14 face is its family's metric twin (Liberation Sans for Helvetica);
 * the weight and style are their own attributes.
 */
const BASE14_CSS: Record<string, string> = {
  Helvetica: 'Helvetica, Arial, "Liberation Sans", "DejaVu Sans", sans-serif',
  Times: '"Times New Roman", Times, "Liberation Serif", "DejaVu Serif", serif',
  Courier: '"Courier New", Courier, "Liberation Mono", "DejaVu Sans Mono", monospace',
};
export function cssFamily(face: string): string {
  const base = /^(Helvetica|Times|Courier)(?:-|$)/.exec(face)?.[1];
  return base ? BASE14_CSS[base]! : face;
}
