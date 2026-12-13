/**
 * The deck's PPTX backend, over `Scene2D` and `TextLayoutPlan`.
 *
 * ## THE TRADE, stated once and never claimed both ways
 *
 * PowerPoint is not a renderer we hand pixels to; it is an application that RE-LAYS-OUT what it
 * opens. So a PPTX export can have exactly one of two things, never both:
 *
 *   `native-editable`  real PowerPoint text boxes and shapes, editable in PowerPoint — and PowerPoint
 *                      decides where the lines break, with ITS metrics for the face the file names.
 *   `outlines`         the plan's glyphs converted to filled paths: the appearance is exact and the
 *                      text is no longer text.
 *
 * This backend ships `native-editable`, and it does one thing to shrink the drift instead of hiding
 * it: it FREEZES the layout plan's line breaks into explicit line breaks, so PowerPoint has nothing
 * left to re-break. That has its own cost, and the cost is named — a person editing the text
 * afterwards finds hard breaks where they expect flowing text (`text-lines-frozen`). What remains is
 * intra-line drift wherever the requested face differs from the face the plan measured, and the
 * report names that face pair per element (`font-substituted`).
 *
 * `outlines` is REFUSED rather than faked: `@commandagi/2d-core` has no glyph outline source, so
 * "outlined text" here would be boxes claiming to be glyphs. The report says `refused`, which is the
 * same stance the SVG backend takes for the same reason.
 *
 * ## Where each fact comes from
 *
 * Geometry, paint and typography come from the SCENE — this file re-interprets nothing. The one thing
 * it also reads from the RESOLVED SLIDE is a shape's KIND, because "make this a real PowerPoint
 * ellipse" is a semantic question a `Path` of Béziers can no longer answer, and answering it is the
 * whole difference between an editable deck and a picture of one.
 */
import PptxGenJS from "pptxgenjs";
import { formatHex6 } from "@commandagi/2d-core/color";
import type { Rgba } from "@commandagi/2d-core/color";
import type { Paint, SceneNode, SceneText } from "@commandagi/2d-core/2d/scene";
import { sceneDigest } from "@commandagi/2d-core/2d/scene";
import {
  FINAL_POLICY,
  emptyReport,
  type Degradation,
  type RenderReport,
  type RenderRequest,
} from "@commandagi/2d-core/2d/runtime";
import { rectOfSize } from "@commandagi/2d-core/image";
import { clusterSpans } from "@commandagi/2d-core/text";
import { compileDeck, type CompiledSlide } from "./scene";
import { collectImageBytes, imageRefsFor, type ImageBytes } from "./export";
import { exportPictures, type Rasterise } from "./raster";
import type { DeckGraph } from "./types";
import { docParams } from "./document";
import {
  DECK_NODE,
  type DeckImageParams,
  type DeckShapeParams,
  type ResolvedElement,
} from "./types";

/** A deck is authored in CSS px at 96 DPI; pptxgenjs places shapes in inches. */
export const pxToIn = (px: number): number => px / 96;
/** CSS px → points, which is what both office formats size text in. */
export const fontPxToPt = (px: number): number => Math.round(((px * 72) / 96) * 100) / 100;

const pptTransparency = (alpha: number): number => Math.round((1 - alpha) * 100);
const hex = (c: Rgba): string => formatHex6(c);

// ── paint ─────────────────────────────────────────────────────────────────────────────────────────

interface Flat {
  hex: string;
  alpha: number;
}

/** A scene paint becomes a flat OOXML fill. pptxgenjs has no gradient fill, so a gradient is REPORTED. */
function flatten(
  paint: Paint | undefined,
  degradations: Degradation[],
  nodeId: string,
): Flat | null {
  if (!paint || paint.kind === "none") return null;
  if (paint.kind === "solid") return { hex: hex(paint.color), alpha: paint.color[3] };
  if (paint.kind === "linear" || paint.kind === "radial" || paint.kind === "conic") {
    if (!paint.stops.length) return null;
    const mid = paint.stops[Math.floor((paint.stops.length - 1) / 2)]!.color;
    degradations.push({
      code: "gradient-flattened",
      detail: "pptxgenjs has no gradient fill; the gradient was flattened to its midpoint colour",
      severity: "approximation",
      nodeId,
    });
    return { hex: hex(mid), alpha: mid[3] };
  }
  degradations.push({
    code: "pattern-unsupported",
    detail: "a pattern paint has no PPTX expression in this backend",
    severity: "dropped",
    nodeId,
  });
  return null;
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * The layout plan's LINES become pptxgenjs runs with explicit breaks.
 *
 * One run per `GlyphRun`, one `breakLine` per line boundary. That is what freezes our line breaks:
 * with `wrap: false` and a break at the end of every line, PowerPoint has no wrapping decision left
 * to make, so the deck opens looking like the editor. Styling stays per run, so bold, italic,
 * underline, colour, size and hyperlinks survive as real PowerPoint properties.
 */
function toPptxRuns(node: SceneText, degradations: Degradation[]): PptxGenJS.TextProps[] {
  const out: PptxGenJS.TextProps[] = [];
  const plan = node.layout;
  const baseColor = node.fill?.kind === "solid" ? node.fill.color : ([0, 0, 0, 1] as Rgba);

  plan.lines.forEach((line, li) => {
    const lastLine = li === plan.lines.length - 1;
    if (!line.runs.length) {
      out.push({ text: "", options: { breakLine: !lastLine } });
      return;
    }
    line.runs.forEach((run, ri) => {
      // BY CLUSTER — see the same note in export-pdf.ts. One codepoint per glyph loses every
      // character a ligature absorbed.
      const text = clusterSpans(run, plan.plainText)
        .map((s) => s.text)
        .join("");
      const color = run.style.color ?? baseColor;
      out.push({
        text,
        options: {
          bold: run.font.weight >= 600,
          italic: run.font.style !== "normal",
          ...(run.style.underline ? { underline: { style: "sng" as const } } : {}),
          ...(run.style.strikethrough ? { strike: "sngStrike" as const } : {}),
          color: hex(color),
          ...(color[3] < 1 ? { transparency: pptTransparency(color[3]) } : {}),
          fontSize: fontPxToPt(run.style.sizePx),
          fontFace: run.style.font.family,
          ...(run.style.link ? { hyperlink: { url: run.style.link } } : {}),
          breakLine: ri === line.runs.length - 1 && !lastLine,
        },
      });
    });
  });

  degradations.push({
    code: "text-lines-frozen",
    detail:
      `the layout plan's ${plan.lines.length} line break(s) were written as EXPLICIT breaks so PowerPoint ` +
      `cannot re-flow the text; the text stays native and editable, and a person editing it will find ` +
      `hard breaks where they expect flowing text`,
    severity: "approximation",
    nodeId: node.id,
  });
  for (const s of plan.substitutions) {
    degradations.push({
      code: "font-substituted",
      detail:
        `the plan measured this text with "${s.used}" but the PPTX asks PowerPoint for "${s.requested}"; ` +
        `glyph advances WILL differ within a line, which shifts centred and right-aligned text`,
      severity: "substitution",
      nodeId: node.id,
    });
  }
  if (plan.approximateAdvances > 0) {
    degradations.push({
      code: "advances-estimated",
      detail: `${plan.approximateAdvances} glyph advance(s) in this element were estimated rather than measured`,
      severity: "approximation",
      nodeId: node.id,
    });
  }
  return out.length ? out : [{ text: plan.plainText }];
}

// ── shape kinds ───────────────────────────────────────────────────────────────────────────────────

/**
 * The one fact this backend reads from the resolved slide rather than from the scene.
 *
 * `deck.shape`'s KIND is the difference between a real PowerPoint ellipse a person can restyle and a
 * frozen freeform. The scene has already turned it into Béziers, and recovering "ellipse" from four
 * arcs is guesswork; the resolved element still says it, so this asks.
 */
function shapeKindOf(
  elements: readonly ResolvedElement[],
  nodeId: string,
): DeckShapeParams["shape"] | null {
  const e = elements.find((x) => x.id === nodeId);
  if (!e || e.type !== DECK_NODE.shape) return null;
  return (e.params as DeckShapeParams).shape;
}

function elementOf(
  elements: readonly ResolvedElement[],
  nodeId: string,
): ResolvedElement | undefined {
  return elements.find((x) => x.id === nodeId);
}

// ── the walk ──────────────────────────────────────────────────────────────────────────────────────

interface Ctx {
  pptx: PptxGenJS;
  slide: PptxGenJS.Slide;
  elements: ResolvedElement[];
  degradations: Degradation[];
  images: ImageBytes;
  fontFace: string;
}

function geomOf(rect: { x: number; y: number; width: number; height: number }) {
  return {
    x: pxToIn(rect.x),
    y: pxToIn(rect.y),
    w: pxToIn(rect.width),
    h: pxToIn(rect.height),
  };
}

function emit(node: SceneNode, ctx: Ctx): void {
  if (node.visible === false) return;
  switch (node.kind) {
    case "group":
      for (const child of node.children) emit(child, ctx);
      return;
    case "path":
      emitShape(node, ctx);
      return;
    case "text":
      emitText(node, ctx);
      return;
    case "image":
      emitImage(node, ctx);
      return;
    case "renderable":
      ctx.degradations.push({
        code: "renderable-unresolved",
        detail: `${node.ref.locator}${node.ref.view ? `#${node.ref.view}` : ""} is a live reference to another document, which this exporter cannot fetch`,
        severity: "dropped",
        nodeId: node.id,
      });
      return;
  }
}

function emitShape(node: Extract<SceneNode, { kind: "path" }>, ctx: Ctx): void {
  const el = elementOf(ctx.elements, node.id);
  const kind = shapeKindOf(ctx.elements, node.id);
  if (!el || !kind) {
    ctx.degradations.push({
      code: "shape-unsupported",
      detail: `a path node with no native PowerPoint shape equivalent was dropped`,
      severity: "dropped",
      nodeId: node.id,
    });
    return;
  }
  const geom = geomOf({ x: el.box.x, y: el.box.y, width: el.box.w, height: el.box.h });
  const rotate = el.box.rotation || undefined;
  const fill = flatten(node.fill, ctx.degradations, node.id);
  const stroke = node.stroke ? flatten(node.stroke.paint, ctx.degradations, node.id) : null;

  if (kind === "line") {
    // A deck line's colour lives on its stroke paint (see the scene compiler); its width is in px.
    ctx.slide.addShape(ctx.pptx.ShapeType.line, {
      ...geom,
      line: {
        color: stroke?.hex ?? "000000",
        width: Math.max(1, (node.stroke?.width ?? 2) * 0.75),
      },
      rotate,
    });
    return;
  }
  const shapeType = {
    rect: ctx.pptx.ShapeType.rect,
    ellipse: ctx.pptx.ShapeType.ellipse,
    triangle: ctx.pptx.ShapeType.triangle,
  }[kind];
  const strokeWidthPx = node.stroke?.width ?? 0;
  ctx.slide.addShape(shapeType, {
    ...geom,
    fill: fill ? { color: fill.hex, transparency: pptTransparency(fill.alpha) } : { type: "none" },
    line:
      stroke && strokeWidthPx > 0
        ? {
            color: stroke.hex,
            width: strokeWidthPx * 0.75,
            transparency: pptTransparency(stroke.alpha),
          }
        : { type: "none" as const },
    rotate,
  });
  if ((el.params as DeckShapeParams).cornerRadius) {
    ctx.degradations.push({
      code: "corner-radius-dropped",
      detail:
        "PowerPoint's rounded rectangle uses its own adjust value; the authored corner radius was not carried",
      severity: "dropped",
      nodeId: node.id,
    });
  }
}

function emitText(node: SceneText, ctx: Ctx): void {
  const el = elementOf(ctx.elements, node.id);
  const block = node.layout.block;
  const geom = el
    ? geomOf({ x: el.box.x, y: el.box.y, width: el.box.w, height: el.box.h })
    : geomOf({
        x: node.origin.x,
        y: node.origin.y,
        width: block.width ?? node.layout.width,
        height: block.height ?? node.layout.height,
      });
  const align =
    block.align === "justify"
      ? "justify"
      : block.align === "start"
        ? "left"
        : block.align === "end"
          ? "right"
          : block.align;

  ctx.slide.addText(toPptxRuns(node, ctx.degradations), {
    ...geom,
    align: align as PptxGenJS.HAlign,
    valign: block.verticalAlign,
    fontFace: ctx.fontFace,
    rotate: el?.box.rotation || undefined,
    margin: 0,
    // The plan already broke the lines and they are written as explicit breaks; wrapping again is the
    // one thing that could undo that.
    wrap: false,
    autoFit: false,
  });
}

/**
 * An SVG picture as PowerPoint holds it: the SVG, and a PNG that older viewers show. pptxgenjs writes both but, in Node,
 * makes the PNG from a canvas it does not have (a broken-image icon). So the PNG is the one rasterized here, put in the
 * place of that preview before the file is written.
 */
function emitSvg(
  node: Extract<SceneNode, { kind: "image" }>,
  geom: ReturnType<typeof geomOf>,
  rotate: number | undefined,
  svg: Uint8Array,
  png: Uint8Array,
  ctx: Ctx,
): void {
  const media = (ctx.slide as unknown as { _relsMedia: { isSvgPng?: boolean; data?: string }[] })._relsMedia;
  const before = media.length;
  ctx.slide.addImage({
    data: `data:image/svg+xml;base64,${base64(svg)}`,
    ...geom,
    rotate,
    sizing: { type: node.fit === "cover" ? "cover" : "contain", w: geom.w, h: geom.h },
  });
  const preview = media.slice(before).find((m) => m.isSvgPng);
  if (!preview) {
    ctx.degradations.push({
      code: "svg-fallback-missing",
      detail: `the PNG fallback of SVG picture "${node.image.id}" could not be written; viewers without SVG show a broken-image icon`,
      severity: "approximation",
      nodeId: node.id,
    });
    return;
  }
  preview.isSvgPng = false;
  preview.data = `data:image/png;base64,${base64(png)}`;
}

function emitImage(node: Extract<SceneNode, { kind: "image" }>, ctx: Ctx): void {
  const el = elementOf(ctx.elements, node.id);
  const geom = geomOf(node.rect);
  const rotate = el?.box.rotation || undefined;
  const asset = ctx.images[node.image.id];
  if (asset) {
    const mime = asset.mime ?? "image/png";
    const b64 = base64(asset.bytes);
    if (mime === "image/svg+xml" && asset.png) {
      emitSvg(node, geom, rotate, asset.bytes, asset.png, ctx);
      return;
    }
    ctx.slide.addImage({
      data: `data:${mime};base64,${b64}`,
      ...geom,
      rotate,
      sizing: { type: node.fit === "cover" ? "cover" : "contain", w: geom.w, h: geom.h },
    });
    return;
  }
  const src = el ? ((el.params as DeckImageParams).src ?? "") : "";
  if (/^https?:\/\//i.test(src)) {
    // PowerPoint can fetch a linked picture itself; the file stays small and the picture is live.
    ctx.slide.addImage({ path: src, ...geom, rotate });
    ctx.degradations.push({
      code: "image-linked-not-embedded",
      detail: `image "${src}" is LINKED rather than embedded; it renders only where PowerPoint can reach that URL`,
      severity: "approximation",
      nodeId: node.id,
    });
    return;
  }
  ctx.degradations.push({
    code: "asset-unresolved",
    detail: `image "${node.image.id}" has no bytes and no reachable URL`,
    severity: "dropped",
    nodeId: node.id,
  });
}

// ── the pipeline ──────────────────────────────────────────────────────────────────────────────────

export type PptxTextMode = "native-editable" | "outlines";

export interface PptxExportOptions {
  /** Encoded bytes of the files the deck's images name, by element id. */
  images?: ImageBytes;
  /** Draws an SVG picture (the api worker has the share card's worker do it); default: in this process. */
  rasterise?: Rasterise;
  skipHidden?: boolean;
  /**
   * Which half of the trade to take. `native-editable` (the default) is the one that ships;
   * `outlines` is REFUSED, loudly, because there is no glyph outline source to do it honestly.
   */
  textMode?: PptxTextMode;
}

function requestFor(width: number, height: number): RenderRequest {
  return {
    region: rectOfSize(width, height),
    scale: 1,
    target: {
      sampleFormat: "rgba8",
      colorSpace: "srgb",
      alphaMode: "straight",
      storage: "cpu",
      extent: { width, height },
    },
    policy: FINAL_POLICY,
  };
}

/** Render compiled slides into a pptxgenjs presentation, and say what could not be done. */
export function slidesToPptx(
  compiled: CompiledSlide[],
  title: string | undefined,
  fontFace: string,
  options: PptxExportOptions = {},
): { pptx: PptxGenJS; report: RenderReport; slides: number } {
  const first = compiled[0];
  const size = first?.slide.size ?? { width: 1280, height: 720 };
  const report = emptyReport(
    "commandagi/deck-pptx",
    "2",
    requestFor(size.width, size.height),
    first ? sceneDigest(first.scene) : "empty",
  );

  if (options.textMode === "outlines") {
    report.degradations.push({
      code: "glyph-outlines-unavailable",
      detail:
        "outlined text was requested, but no glyph outline source is available; emitting boxes that " +
        "claim to be glyphs would be worse than refusing. Text is native and editable instead.",
      severity: "refused",
    });
  }

  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "DECKX", width: pxToIn(size.width), height: pxToIn(size.height) });
  pptx.layout = "DECKX";
  if (title) pptx.title = title;
  pptx.author = "CommandAGI";

  const skipHidden = options.skipHidden !== false;
  let emitted = 0;

  for (const c of compiled) {
    report.degradations.push(...c.degradations);
    if (c.slide.hidden && skipHidden) {
      report.degradations.push({
        code: "slide-hidden-skipped",
        detail: `slide ${c.slide.index + 1} is marked hidden and was not exported`,
        severity: "dropped",
        nodeId: c.slide.id,
      });
      continue;
    }
    const slide = pptx.addSlide();
    emitted++;
    if (c.slide.notes) slide.addNotes(c.slide.notes);
    if (c.slide.transition.kind !== "none") {
      // OOXML HAS slide transitions; pptxgenjs does not expose them. Reported rather than silently lost.
      report.degradations.push({
        code: "transition-dropped",
        detail: `slide transition "${c.slide.transition.kind}" is not expressible through pptxgenjs`,
        severity: "dropped",
        nodeId: c.slide.id,
      });
    }
    const bg = flatten(c.scene.background, report.degradations, c.slide.id);
    if (bg) slide.background = { color: bg.hex, transparency: pptTransparency(bg.alpha) };

    const ctx: Ctx = {
      pptx,
      slide,
      elements: [...c.slide.masterElements, ...c.slide.elements],
      degradations: report.degradations,
      images: options.images ?? {},
      fontFace,
    };
    for (const node of c.scene.nodes) emit(node, ctx);
  }

  return { pptx, report, slides: emitted };
}

/** Full pipeline: the deck a `.deck.tsx` declares (its op graph) → PPTX bytes. */
export async function exportDeckPptx(
  graph: DeckGraph,
  options: PptxExportOptions = {},
): Promise<{ bytes: Uint8Array; slides: number; report: RenderReport }> {
  const held = collectImageBytes(graph, options.images);
  const compiled = compileDeck(graph, { images: imageRefsFor(graph) });
  // PowerPoint holds an SVG (with a PNG fallback) and a GIF as they are. A WebP goes in as PNG.
  const pictures = await exportPictures(compiled, held, { svg: true, gif: true }, options.rasterise);
  const doc = docParams(graph);
  const fontFace = primaryFace(compiled[0]?.slide.theme.fontFamily);
  const { pptx, report, slides } = slidesToPptx(compiled, doc.name, fontFace, {
    ...options,
    images: pictures.images,
  });
  for (const [id, format] of Object.entries(pictures.converted))
    if (format === "webp")
      report.degradations.push({
        code: "picture-rasterized",
        detail: "the WebP picture is a PNG in the PowerPoint (Office before 2023 does not open WebP)",
        severity: "approximation",
        nodeId: id,
      });
  const bytes = (await pptx.write({ outputType: "uint8array" })) as Uint8Array;
  return { bytes, slides, report };
}

/** Bytes as base64, in a browser and in Node alike. */
function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The theme font's FIRST family, quotes stripped — the face the PPTX names. */
function primaryFace(stack: string | undefined): string {
  const first = (stack ?? "").split(",")[0] ?? "";
  return first.replace(/["']/g, "").trim() || "Arial";
}
