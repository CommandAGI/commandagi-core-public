/**
 * The deck's PDF backend, over `Scene2D` and `TextLayoutPlan`.
 *
 * ## What changed, and why the output is now EXACT rather than "about right"
 *
 * v1 handed this file a `DeckRenderPlan` of styled runs and let it decide, with its own greedy
 * wrapper, where every line broke. The browser decided differently. So the PDF and the editor showed
 * the same deck with different line breaks and nothing said so.
 *
 * Now the deck compiles to a `Scene2D` whose text nodes carry a `TextLayoutPlan`, and this file draws
 * the glyphs the plan already placed. That is not merely consistent — for this backend it is EXACT,
 * and for a stated reason: the plan is laid out by `builtinMetricsProvider()`, whose numbers ARE the
 * Adobe base-14 AFM tables, and the faces below are those same base-14 fonts. pdf-lib advancing
 * Helvetica and the layout engine advancing Helvetica are the same table. So a run drawn at the
 * plan's `(x, baseline)` lands where the plan says, glyph for glyph, with no per-glyph positioning
 * and a PDF that still has selectable words in it.
 *
 * ## The honest limits, every one of them reported
 *
 *   • An SVG, a WebP or a GIF picture is embedded as a PNG at the size it is drawn (`picture-rasterized`).
 *   • pdf-lib 1.x has no gradient fill: a gradient is flattened to its midpoint colour
 *     (`gradient-flattened`).
 *   • A face that is not base-14 was ALREADY substituted at layout time; the plan says which, and the
 *     report repeats it (`font-substituted`).
 *   • A run set in a script face (`fonts.ts`: Arabic, which base-14 cannot hold) is drawn from that face's outlines at
 *     the plan's glyph positions, so it joins and reads right to left as in the editor; it is not selectable text
 *     (`text-outlined`).
 *   • A `deck.embed` references another document this Lambda cannot fetch (`renderable-unresolved`).
 *   • Hyperlink runs are drawn but carry no PDF link annotation (`link-annotation-dropped`).
 *   • A slide transition has no expression on a page (`transition-dropped`).
 */
import {
  PDFDocument,
  StandardFonts,
  clip,
  degrees,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  type PDFFont,
  type PDFPage,
  type RGB,
} from "pdf-lib";
import { isPng, rectOfSize } from "@commandagi/2d-core/image";
import {
  applyPoint,
  decompose,
  transformPath,
  translation,
  type Mat2D,
  type Rect,
} from "@commandagi/2d-core/2d/geometry";
import { pathData } from "@commandagi/2d-core/2d/backends/svg";
import type {
  Paint,
  SceneImage,
  SceneNode,
  ScenePath,
  SceneText,
} from "@commandagi/2d-core/2d/scene";
import {
  emptyReport,
  type Degradation,
  type RenderReport,
  type RenderRequest,
} from "@commandagi/2d-core/2d/runtime";
import { FINAL_POLICY } from "@commandagi/2d-core/2d/runtime";
import { sceneDigest } from "@commandagi/2d-core/2d/scene";
import type { Rgba } from "@commandagi/2d-core/color";
import { clusterSpans, glyphOutlinesFor, type GlyphRun } from "@commandagi/2d-core/text";
import { compileDeck, type CompiledSlide } from "./scene";
import { loadScriptFaces } from "./fonts";
import { collectImageBytes, imageRefsFor, type ImageBytes } from "./export";
import type { DeckGraph } from "./types";
import { docParams } from "./document";
import { exportPictures, type Rasterise } from "./raster";

// ── units ─────────────────────────────────────────────────────────────────────────────────────────
/** A deck is authored in CSS px at 96 DPI; a PDF point is 1/72 in. */
export const PT_PER_PX = 72 / 96;
export const pxToPt = (px: number): number => px * PT_PER_PX;

const IDENTITY: Mat2D = [1, 0, 0, 1, 0, 0];

function multiply(a: Mat2D, b: Mat2D): Mat2D {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

const toRgb = (c: Rgba): RGB => rgb(clamp01(c[0]), clamp01(c[1]), clamp01(c[2]));
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

// ── fonts ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The base-14 PostScript name the LAYOUT used → the pdf-lib standard font of the same name.
 *
 * This mapping is what makes the output exact: the layout's advances and this font's advances come
 * from the same published AFM table. A name that is not base-14 cannot happen — `base14Name` in
 * `@commandagi/2d-core/text` only ever emits these twelve — so an unknown one is a real bug and
 * throwing beats silently drawing in Helvetica.
 */
const STANDARD: Record<string, StandardFonts> = {
  Helvetica: StandardFonts.Helvetica,
  "Helvetica-Bold": StandardFonts.HelveticaBold,
  "Helvetica-Oblique": StandardFonts.HelveticaOblique,
  "Helvetica-BoldOblique": StandardFonts.HelveticaBoldOblique,
  "Times-Roman": StandardFonts.TimesRoman,
  "Times-Bold": StandardFonts.TimesRomanBold,
  "Times-Italic": StandardFonts.TimesRomanItalic,
  "Times-BoldItalic": StandardFonts.TimesRomanBoldItalic,
  Courier: StandardFonts.Courier,
  "Courier-Bold": StandardFonts.CourierBold,
  "Courier-Oblique": StandardFonts.CourierOblique,
  "Courier-BoldOblique": StandardFonts.CourierBoldOblique,
  Symbol: StandardFonts.Symbol,
  ZapfDingbats: StandardFonts.ZapfDingbats,
};

/** Check whether a pdf-lib StandardFont can encode a string without throwing. */
function canEncode(font: PDFFont, text: string): boolean {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Common Unicode symbols that map cleanly onto ZapfDingbats glyphs when WinAnsi and Symbol lack them. */
const DINGBAT_ALIAS: Record<string, string> = {
  "\u2705": "\u2714", // ✅ -> ✔
  "\u2611": "\u2714", // ☑ -> ✔
  "\u274c": "\u2715", // ❌ -> ✕
  "\u274e": "\u2715", // ❎ -> ✕
};

class FontCache {
  private readonly loaded = new Map<string, PDFFont>();
  constructor(private readonly pdf: PDFDocument) {}
  async get(psName: string): Promise<PDFFont> {
    const hit = this.loaded.get(psName);
    if (hit) return hit;
    const std = STANDARD[psName];
    if (!std) {
      throw new Error(
        `the layout plan resolved a face to "${psName}", which is not one of the 14 standard PDF ` +
          `fonts. The metrics provider and this backend must agree or the PDF's glyph positions are a guess.`,
      );
    }
    const font = await this.pdf.embedFont(std);
    this.loaded.set(psName, font);
    return font;
  }
}

// ── paint ─────────────────────────────────────────────────────────────────────────────────────────

interface Fill {
  color: RGB;
  opacity: number;
}

/** A scene paint becomes a flat PDF fill. A gradient has no pdf-lib expression, so it is REPORTED. */
function toFill(
  paint: Paint | undefined,
  degradations: Degradation[],
  nodeId: string,
): Fill | null {
  if (!paint || paint.kind === "none") return null;
  if (paint.kind === "solid") return { color: toRgb(paint.color), opacity: paint.color[3] };
  if (paint.kind === "linear" || paint.kind === "radial" || paint.kind === "conic") {
    const stops = paint.stops;
    if (!stops.length) return null;
    // The midpoint stop, not the first: "the first stop" is the v1 behaviour that made a two-tone
    // background render as its lighter half.
    const mid = stops[Math.floor((stops.length - 1) / 2)]!.color;
    degradations.push({
      code: "gradient-flattened",
      detail: `pdf-lib has no gradient fill; the gradient was flattened to its midpoint colour`,
      severity: "approximation",
      nodeId,
    });
    return { color: toRgb(mid), opacity: mid[3] };
  }
  degradations.push({
    code: "pattern-unsupported",
    detail: "a pattern paint has no PDF expression in this backend",
    severity: "dropped",
    nodeId,
  });
  return null;
}

// ── the walk ──────────────────────────────────────────────────────────────────────────────────────

interface Ctx {
  pdf: PDFDocument;
  page: PDFPage;
  pageH: number;
  fonts: FontCache;
  degradations: Degradation[];
  images: Record<string, { bytes: Uint8Array; mime?: string }>;
  usedFonts: Set<string>;
  assets: Set<string>;
}

/** Scene point (slide px, y-down) → PDF point (pt, y-up). */
const toPdf = (ctx: Ctx, x: number, y: number): { x: number; y: number } => ({
  x: pxToPt(x),
  y: ctx.pageH - pxToPt(y),
});

async function drawNode(node: SceneNode, parent: Mat2D, ctx: Ctx): Promise<void> {
  if (node.visible === false) return;
  const world = node.transform ? multiply(parent, node.transform) : parent;
  if (node.opacity != null && node.opacity < 1) {
    ctx.degradations.push({
      code: "group-opacity-approximated",
      detail: `node opacity ${node.opacity} is applied per primitive rather than to an isolated group`,
      severity: "approximation",
      nodeId: node.id,
    });
  }
  switch (node.kind) {
    case "group":
      for (const child of node.children) await drawNode(child, world, ctx);
      return;
    case "path":
      drawPath(node, world, ctx);
      return;
    case "text":
      await drawText(node, world, ctx);
      return;
    case "image":
      await drawImage(node, world, ctx);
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

function drawPath(node: ScenePath, world: Mat2D, ctx: Ctx): void {
  // Bake the transform into the geometry: exact, and it avoids pdf-lib's own rotate-about-origin
  // semantics entirely.
  const path = world === IDENTITY ? node.path : transformPath(world, node.path);
  const d = pathData(path);
  if (!d) return;
  const fill = toFill(node.fill, ctx.degradations, node.id);
  const stroke = node.stroke ? toFill(node.stroke.paint, ctx.degradations, node.id) : null;
  const opacityScale = node.opacity ?? 1;
  ctx.page.drawSvgPath(d, {
    x: 0,
    y: ctx.pageH,
    scale: PT_PER_PX,
    ...(fill ? { color: fill.color, opacity: fill.opacity * opacityScale } : { opacity: 0 }),
    ...(stroke && node.stroke
      ? {
          borderColor: stroke.color,
          borderWidth: pxToPt(node.stroke.width),
          borderOpacity: stroke.opacity * opacityScale,
        }
      : {}),
  });
}

async function drawText(node: SceneText, world: Mat2D, ctx: Ctx): Promise<void> {
  const plan = node.layout;
  for (const s of plan.substitutions) {
    ctx.degradations.push({
      code: "font-substituted",
      detail: `"${s.requested}" is not a standard PDF face; laid out AND drawn with "${s.used}"`,
      severity: "substitution",
      nodeId: node.id,
    });
  }
  if (plan.missingCodepoints.length) {
    ctx.degradations.push({
      code: "codepoints-missing",
      detail: `${plan.missingCodepoints.length} codepoint(s) have no glyph in the resolved faces: ${plan.missingCodepoints
        .slice(0, 8)
        .map((c) => `U+${c.toString(16).toUpperCase()}`)
        .join(", ")}`,
      severity: "dropped",
      nodeId: node.id,
    });
  }

  const { rotationDeg } = transformParts(world);
  const baseFill = node.fill?.kind === "solid" ? node.fill.color : ([0, 0, 0, 1] as Rgba);
  const opacityScale = node.opacity ?? 1;

  for (const line of plan.lines) {
    for (const run of line.runs) {
      await drawRun(run, node, world, rotationDeg, baseFill, opacityScale, ctx);
    }
  }
}

/** A run in a face with registered outlines: each glyph's outline at its place in the plan, one path for the run. */
function drawRunOutlines(
  run: GlyphRun,
  node: SceneText,
  world: Mat2D,
  outlines: NonNullable<ReturnType<typeof glyphOutlinesFor>>,
  color: Rgba,
  ctx: Ctx,
): void {
  const parts: string[] = [];
  for (const g of run.glyphs) {
    if (g.glyphId < 0 || !outlines.has(g.glyphId)) continue;
    const glyph = outlines.path(g.glyphId, run.style.sizePx);
    if (!glyph.subpaths.length) continue;
    parts.push(pathData(transformPath(multiply(world, translation(node.origin.x + g.x, node.origin.y + g.y)), glyph)));
  }
  if (!parts.length) return;
  ctx.page.drawSvgPath(parts.join(" "), { x: 0, y: ctx.pageH, scale: PT_PER_PX, color: toRgb(color), opacity: color[3] });
  ctx.degradations.push({
    code: "text-outlined",
    detail: `${run.glyphs.length} glyph(s) in "${run.font.resolved ?? run.font.family}" were drawn as outlines: they read as on the slide, and are not selectable text`,
    severity: "info",
    nodeId: node.id,
  });
}

async function drawRun(
  run: GlyphRun,
  node: SceneText,
  world: Mat2D,
  rotationDeg: number,
  baseFill: Rgba,
  opacityScale: number,
  ctx: Ctx,
): Promise<void> {
  // BY CLUSTER. A glyph's `codepoint` is only the FIRST codepoint of its cluster, so joining one per
  // glyph silently dropped every character shaping had absorbed — a `fi` ligature exported as `f`,
  // while the deterministic backend (which draws glyph ids) drew both. Same defect, same fix, in every
  // target that draws CHARACTERS rather than glyph ids.
  const spans = clusterSpans(run, node.layout.plainText);
  const text = spans.map((s) => s.text).join("");
  if (!text.trim()) return;
  const rawColor = run.style.color ?? baseFill;
  const color: Rgba = [rawColor[0], rawColor[1], rawColor[2], clamp01(rawColor[3] * opacityScale)];
  const outlines = glyphOutlinesFor(run.font);
  if (outlines) {
    drawRunOutlines(run, node, world, outlines, color, ctx);
    return;
  }
  const psName = run.font.resolved ?? run.font.family;
  const font = await ctx.fonts.get(psName);
  ctx.usedFonts.add(psName);

  const sizePt = pxToPt(run.style.sizePx);
  const drawAt = (segment: string, localX: number, useFont: PDFFont, sizeScale = 1, dyPx = 0) => {
    const world_ = applyPoint(world, { x: node.origin.x + localX, y: node.origin.y + run.baseline + dyPx });
    const pt = toPdf(ctx, world_.x, world_.y);
    ctx.page.drawText(segment, {
      x: pt.x,
      y: pt.y,
      size: sizePt * sizeScale,
      font: useFont,
      color: toRgb(color),
      opacity: color[3],
      ...(rotationDeg ? { rotate: degrees(-rotationDeg) } : {}),
    });
  };

  // Fast path: entire run is WinAnsi-encodable in the resolved standard font.
  if (canEncode(font, text)) {
    drawAt(text, run.x, font);
  } else {
    // Split at cluster boundaries so a single non-WinAnsi symbol (→, ≥, √, −, ✓…) uses Symbol or
    // ZapfDingbats at its exact laid-out glyph x rather than dropping the entire text run.
    let symFont: PDFFont | undefined;
    let zapfFont: PDFFont | undefined;
    let buf = "";
    let bufX = run.x;
    const flush = () => {
      if (buf) drawAt(buf, bufX, font);
      buf = "";
    };
    for (const sp of spans) {
      const gx = sp.x;
      if (canEncode(font, sp.text)) {
        if (!buf) bufX = gx;
        buf += sp.text;
        continue;
      }
      flush();
      const ch = sp.text;
      symFont ??= await ctx.fonts.get("Symbol");
      if (canEncode(symFont, ch)) {
        ctx.usedFonts.add("Symbol");
        drawAt(ch, gx, symFont);
        continue;
      }
      zapfFont ??= await ctx.fonts.get("ZapfDingbats");
      const ding = DINGBAT_ALIAS[ch] ?? ch;
      if (canEncode(zapfFont, ding)) {
        ctx.usedFonts.add("ZapfDingbats");
        drawAt(ding, gx, zapfFont);
        continue;
      }
      // Subscript (₀–₉) & superscript (⁰–⁹) digits: render the ASCII digit at 68% size with baseline shift.
      const subIdx = "₀₁₂₃₄₅₆₇₈₉".indexOf(ch);
      const supIdx = "⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(ch);
      if (subIdx >= 0 || supIdx >= 0) {
        const digit = String(subIdx >= 0 ? subIdx : supIdx);
        const shiftPx = subIdx >= 0 ? run.style.sizePx * 0.22 : -run.style.sizePx * 0.34;
        drawAt(digit, gx, font, 0.68, shiftPx);
        continue;
      }
      ctx.degradations.push({
        code: "text-unencodable",
        detail: `a glyph could not be encoded in the standard PDF fonts and was dropped: "${ch.slice(0, 8)}"`,
        severity: "dropped",
        nodeId: node.id,
      });
    }
    flush();
  }

  const startWorld = applyPoint(world, { x: node.origin.x + run.x, y: node.origin.y + run.baseline });
  const { x, y } = toPdf(ctx, startWorld.x, startWorld.y);

  if (run.style.underline || run.style.strikethrough) {
    const dy = run.style.underline
      ? pxToPt(run.style.sizePx * 0.12)
      : -pxToPt(run.style.sizePx * 0.3);
    ctx.page.drawLine({
      start: { x, y: y - dy },
      end: { x: x + pxToPt(run.width), y: y - dy },
      thickness: Math.max(0.5, sizePt / 16),
      color: toRgb(color),
    });
  }
  if (run.style.link) {
    ctx.degradations.push({
      code: "link-annotation-dropped",
      detail: `the run linking to ${run.style.link} is drawn but carries no PDF link annotation`,
      severity: "dropped",
      nodeId: node.id,
    });
  }
}

async function drawImage(node: SceneImage, world: Mat2D, ctx: Ctx): Promise<void> {
  const asset = ctx.images[node.image.id];
  const bytes = asset?.bytes;
  if (!bytes) {
    ctx.degradations.push({
      code: "asset-unresolved",
      detail: `image "${node.image.id}" has no bytes available to this exporter`,
      severity: "dropped",
      nodeId: node.id,
    });
    return;
  }
  const png = isPng(bytes);
  let embedded;
  try {
    embedded = png ? await ctx.pdf.embedPng(bytes) : await ctx.pdf.embedJpg(bytes);
  } catch {
    ctx.degradations.push({
      code: "image-decode-failed",
      detail: `image "${node.image.id}" is neither a PNG nor a JPEG this exporter can embed`,
      severity: "dropped",
      nodeId: node.id,
    });
    return;
  }
  ctx.assets.add(node.image.digest ?? node.image.id);

  const rect: Rect = node.rect;
  const fit = node.fit ?? "contain";
  const scale =
    fit === "contain"
      ? Math.min(rect.width / embedded.width, rect.height / embedded.height)
      : fit === "cover"
        ? Math.max(rect.width / embedded.width, rect.height / embedded.height)
        : 1;
  const dw = fit === "fill" ? rect.width : embedded.width * scale;
  const dh = fit === "fill" ? rect.height : embedded.height * scale;
  // The BOTTOM-left of the drawn image in slide space — pdf-lib places (and rotates about) that corner.
  const local = {
    x: rect.x + (rect.width - dw) / 2,
    y: rect.y + (rect.height - dh) / 2 + dh,
  };
  const w = applyPoint(world, local);
  const { x, y } = toPdf(ctx, w.x, w.y);
  const { rotationDeg } = transformParts(world);

  const needsClip = (fit === "cover" || fit === "none") && (dw > rect.width + 0.5 || dh > rect.height + 0.5) && !rotationDeg;
  if (needsClip) {
    const clipOrigin = applyPoint(world, { x: rect.x, y: rect.y + rect.height });
    const cp = toPdf(ctx, clipOrigin.x, clipOrigin.y);
    ctx.page.pushOperators(
      pushGraphicsState(),
      rectangle(cp.x, cp.y, pxToPt(rect.width), pxToPt(rect.height)),
      clip(),
      endPath(),
    );
  }
  ctx.page.drawImage(embedded, {
    x,
    y,
    width: pxToPt(dw),
    height: pxToPt(dh),
    ...(node.opacity != null && node.opacity < 1 ? { opacity: node.opacity } : {}),
    ...(rotationDeg ? { rotate: degrees(-rotationDeg) } : {}),
  });
  if (needsClip) ctx.page.pushOperators(popGraphicsState());
}

/** The rotation a world matrix applies, in degrees clockwise in slide space. */
function transformParts(m: Mat2D): { rotationDeg: number } {
  if (m[1] === 0 && m[2] === 0) return { rotationDeg: 0 };
  return { rotationDeg: (decompose(m).rotation * 180) / Math.PI };
}

// ── the pipeline ──────────────────────────────────────────────────────────────────────────────────

export interface PdfExportOptions {
  /** Encoded image bytes, keyed by element node id. */
  images?: Record<string, { bytes: Uint8Array; mime?: string }>;
  /** Skip hidden slides. Default true; the skip is reported either way. */
  skipHidden?: boolean;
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

/** Render compiled slides into a pdf-lib document, and say what could not be done. */
export async function slidesToPdf(
  compiled: CompiledSlide[],
  title: string | undefined,
  options: PdfExportOptions = {},
): Promise<{ pdf: PDFDocument; report: RenderReport; pages: number }> {
  const pdf = await PDFDocument.create();
  if (title) pdf.setTitle(title);
  pdf.setProducer("CommandAGI decks");

  const first = compiled[0];
  const size = first?.slide.size ?? { width: 1280, height: 720 };
  const report = emptyReport(
    "commandagi/deck-pdf",
    "2",
    requestFor(size.width, size.height),
    first ? sceneDigest(first.scene) : "empty",
  );
  const fonts = new FontCache(pdf);
  const skipHidden = options.skipHidden !== false;
  let pages = 0;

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
    if (c.slide.transition.kind !== "none") {
      report.degradations.push({
        code: "transition-dropped",
        detail: `slide transition "${c.slide.transition.kind}" has no expression on a PDF page`,
        severity: "dropped",
        nodeId: c.slide.id,
      });
    }
    const pageW = pxToPt(c.slide.size.width);
    const pageH = pxToPt(c.slide.size.height);
    const page = pdf.addPage([pageW, pageH]);
    pages++;

    const ctx: Ctx = {
      pdf,
      page,
      pageH,
      fonts,
      degradations: report.degradations,
      images: options.images ?? {},
      usedFonts: new Set(),
      assets: new Set(),
    };

    const bg = toFill(c.scene.background, report.degradations, c.slide.id);
    if (bg) {
      page.drawRectangle({
        x: 0,
        y: 0,
        width: pageW,
        height: pageH,
        color: bg.color,
        opacity: bg.opacity,
      });
    }
    for (const node of c.scene.nodes) await drawNode(node, IDENTITY, ctx);

    for (const f of ctx.usedFonts)
      if (!report.fonts.some((x) => x.resolved === f))
        report.fonts.push({
          family: f,
          resolved: f,
          weight: 400,
          style: "normal",
          source: "builtin-metrics",
        });
    for (const a of ctx.assets) if (!report.assets.includes(a)) report.assets.push(a);
  }

  return { pdf, report, pages };
}

/** Full pipeline: the deck a `.deck.tsx` declares (its op graph) → PDF bytes. */
export async function exportDeckPdf(
  graph: DeckGraph,
  options: {
    /** Encoded bytes of the files the deck's images name, by element id. */ images?: ImageBytes;
    /** Draws an SVG picture (the api worker has the share card's worker do it); default: in this process. */ rasterise?: Rasterise;
  } = {},
): Promise<{ bytes: Uint8Array; slides: number; report: RenderReport }> {
  // Bytes keyed by NODE id (every inline `data:` URL), and a matching ImageRef per node, so the scene's
  // `image.id` and this backend's lookup are the same key.
  const held = collectImageBytes(graph, options.images);
  // Before the layout, so Arabic is shaped in the face the PDF then draws (`fonts.ts` says what happens without it).
  await loadScriptFaces();
  const compiled = compileDeck(graph, { images: imageRefsFor(graph) });
  // A PDF holds a PNG or a JPEG: an SVG, a WebP and a GIF go in as PNG at the size they are drawn.
  const pictures = await exportPictures(compiled, held, {}, options.rasterise);
  const { pdf, report, pages } = await slidesToPdf(compiled, docParams(graph).name, {
    images: pictures.images,
  });
  for (const [id, format] of Object.entries(pictures.converted))
    report.degradations.push({
      code: "picture-rasterized",
      detail: `the ${format.toUpperCase()} picture is a PNG in the PDF (a PDF holds PNG and JPEG pictures)`,
      severity: "approximation",
      nodeId: id,
    });
  const bytes = await pdf.save();
  return { bytes, slides: pages, report };
}
