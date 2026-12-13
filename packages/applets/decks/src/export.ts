/**
 * DECK RENDERING AND EXPORT — one scene in, every surface out, and a report every time.
 *
 * The browser stage, the standalone HTML export, a thumbnail and the eval Lambda's PDF/PPTX writers
 * all start here: compile the slide (`./scene.ts`), hand the `Scene2D` to a `@commandagi/2d-core`
 * backend, and return what the backend says it could not do. One renderer, so every surface draws the
 * same slide and every degradation is reported.
 *
 * ## Pictures of every format sit in the scene
 *
 * The SVG backend embeds a PNG by encoding its pixels. A JPEG, WebP, GIF or SVG picture, and one at a URL, has no
 * decoder here, so the scene's `ImageRef` carries an `href` that the backend emits verbatim as an `<image>` at the
 * picture's own z-position: bytes the deck holds become a data URI of the file as it is (never re-encoded), and a
 * URL or an unread path stays a reference, which the report names (`image-referenced-not-embedded`).
 */

import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import { decodePng, isJpeg, isPng } from "@commandagi/2d-core/image";
import { rectOfSize, type Surface2D } from "@commandagi/2d-core/image";
import {
  FINAL_POLICY,
  emptyReport,
  mergeReport,
  type Degradation,
  type RenderPolicy,
  type RenderReport,
  type RenderRequest,
  type ResourceResolver,
} from "@commandagi/2d-core/2d/runtime";
import type { ImageRef, Scene2D } from "@commandagi/2d-core/2d/scene";
import { sceneDigest } from "@commandagi/2d-core/2d/scene";
import type { FontMetricsProvider } from "@commandagi/2d-core/text";
import { compileSlideScene, primaryFamily } from "./scene";
import type { CompiledSlide } from "./scene";
import { resolveDeck, docParams } from "./document";
import {
  DECK_NODE,
  type DeckGraph,
  type DeckImageParams,
  type ResolvedSlide,
} from "./types";

import { literals } from "@commandagi/document/graph";
/** Encoded bytes for one image element, keyed by its node id — what the container loaded. */
export type ImageBytes = Record<string, {
  bytes: Uint8Array;
  mime?: string;
  /** A PNG of the picture, for a format that holds an SVG beside a fallback (a PowerPoint). */
  png?: Uint8Array;
}>;

export interface RenderOptions {
  policy?: RenderPolicy;
  metrics?: FontMetricsProvider;
  /** Encoded bytes for image elements, by element id (a deck in code names its images by `src`). */
  images?: ImageBytes;
  /** Hide one element — a text box being edited in place. */
  skipId?: string;
  /** Pretty-print the SVG. Off produces one line, which is what a data URI wants. */
  pretty?: boolean;
}

export interface SlideRender {
  slide: ResolvedSlide;
  scene: Scene2D;
  svg: string;
  report: RenderReport;
}

// ── resources ─────────────────────────────────────────────────────────────────────────────────────

const DATA_URL = /^data:([^;,]*)(;base64)?,/i;

/** Decode what we can hold as pixels: a PNG data URL, or PNG bytes the container carried. */
function surfaceFor(src: string, bytes: Uint8Array | undefined): Surface2D | null {
  if (bytes) return isPng(bytes) ? decodePng(bytes) : null;
  const decoded = dataUrlBytes(src);
  return decoded && isPng(decoded) ? decodePng(decoded) : null;
}

function dataUrlBytes(src: string): Uint8Array | null {
  const m = src.match(DATA_URL);
  return m && m[2] ? base64ToBytes(src.slice(src.indexOf(",") + 1)) : null;
}

const startsWith = (b: Uint8Array, text: string, at = 0): boolean => [...text].every((c, i) => b[at + i] === c.charCodeAt(0));

/** The media type of encoded picture bytes: what they are, else the type the container gave. */
function mimeOf(bytes: Uint8Array, given?: string): string {
  if (isPng(bytes)) return "image/png";
  if (isJpeg(bytes)) return "image/jpeg";
  if (startsWith(bytes, "GIF8")) return "image/gif";
  if (startsWith(bytes, "RIFF") && startsWith(bytes, "WEBP", 8)) return "image/webp";
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return given || "application/octet-stream";
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * The scene's reference for every image element of a slide (and its master), and the pixels of the PNGs among them.
 *
 * A picture whose pixels we hold (PNG) is drawn from them. Any other picture gets an `href`: a data URI of its own
 * bytes, else its `src` as written. Either way it stays a `SceneImage` at its own z-position.
 */
function resolveImages(
  slide: ResolvedSlide,
  images: ImageBytes | undefined,
): { refs: Record<string, ImageRef>; surfaces: Record<string, Surface2D> } {
  const refs: Record<string, ImageRef> = {};
  const surfaces: Record<string, Surface2D> = {};
  for (const e of [...slide.masterElements, ...slide.elements]) {
    if (e.type !== DECK_NODE.image) continue;
    const p = e.params as DeckImageParams;
    const held = images?.[e.id];
    const surface = surfaceFor(p.src, held?.bytes);
    if (surface) {
      surfaces[e.id] = surface;
      refs[e.id] = { id: e.id, width: surface.descriptor.extent.width, height: surface.descriptor.extent.height };
      continue;
    }
    const bytes = held?.bytes ?? dataUrlBytes(p.src);
    if (bytes) refs[e.id] = { id: e.id, href: `data:${mimeOf(bytes, held?.mime)};base64,${bytesToBase64(bytes)}` };
    else if (p.src) refs[e.id] = { id: e.id, href: p.src };
  }
  return { refs, surfaces };
}

/**
 * Every image element's ENCODED bytes, keyed by NODE id — the container's assets plus every inline
 * `data:` URL, decoded once.
 *
 * Keyed by node id rather than by source string on purpose: that is the key the scene's `ImageRef`
 * carries (see {@link imageRefsFor}), so a backend's lookup and the scene's reference are the same
 * name. Two decks embedding the same photograph are two entries, which is correct — they are two
 * elements, and one of them may be replaced.
 */
export function collectImageBytes(graph: DeckGraph, containerAssets?: ImageBytes): ImageBytes {
  const out: ImageBytes = { ...(containerAssets ?? {}) };
  for (const slide of resolveDeck(graph)) {
    for (const e of [...slide.masterElements, ...slide.elements]) {
      if (e.type !== DECK_NODE.image || out[e.id]) continue;
      const src = (e.params as DeckImageParams).src ?? "";
      const m = src.match(DATA_URL);
      if (!m || !m[2]) continue;
      const bytes = base64ToBytes(src.slice(src.indexOf(",") + 1));
      if (bytes) out[e.id] = { bytes, ...(m[1] ? { mime: m[1] } : {}) };
    }
  }
  return out;
}

/**
 * An `ImageRef` per image element, keyed and identified by NODE id.
 *
 * A backend that resolves images itself (the PDF writer embeds the original encoded bytes rather
 * than re-encoding decoded pixels) passes this to the compiler so every image node in the scene is
 * addressed the same way {@link collectImageBytes} keys its bytes.
 */
export function imageRefsFor(graph: DeckGraph): Record<string, ImageRef> {
  const refs: Record<string, ImageRef> = {};
  for (const slide of resolveDeck(graph)) {
    for (const e of [...slide.masterElements, ...slide.elements]) {
      if (e.type === DECK_NODE.image) refs[e.id] = { id: e.id };
    }
  }
  return refs;
}

export function surfaceResolver(surfaces: Record<string, Surface2D>): ResourceResolver {
  return { image: (ref) => surfaces[ref.id] ?? null };
}

// ── one slide ─────────────────────────────────────────────────────────────────────────────────────

function requestFor(slide: ResolvedSlide, policy: RenderPolicy): RenderRequest {
  const { width, height } = slide.size;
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
    policy,
  };
}

/**
 * Render ONE slide to SVG, through the compiler and the shared SVG backend.
 *
 * This is the single entry point the browser stage, the HTML export and every thumbnail path take.
 * `compiled` is accepted directly so a caller that already has the scene (the editor, which
 * recompiles on every keystroke) does not compile it twice.
 */
export function renderSlide(slide: ResolvedSlide, options: RenderOptions = {}): SlideRender {
  const policy = options.policy ?? FINAL_POLICY;
  const { refs, surfaces } = resolveImages(slide, options.images);
  const compiled: CompiledSlide = compileSlideScene(slide, {
    ...(options.metrics ? { metrics: options.metrics } : {}),
    ...(options.skipId ? { skipId: options.skipId } : {}),
    images: refs,
  });
  return renderCompiled(compiled, surfaces, policy, options.pretty ?? false);
}

function renderCompiled(
  compiled: CompiledSlide,
  surfaces: Record<string, Surface2D>,
  policy: RenderPolicy,
  pretty: boolean,
): SlideRender {
  const request = requestFor(compiled.slide, policy);
  const { vector, report } = renderSceneToSvg(compiled.scene, request, surfaceResolver(surfaces), {
    embedImages: true,
    // Arabic is set in a script face whose outlines are registered (`fonts.ts`): drawn as those outlines, it joins
    // and reads right to left in every viewer, exactly as the PDF draws it.
    outlineShapedText: true,
    pretty,
  });
  report.degradations.unshift(...compiled.degradations);
  if (compiled.slide.transition.kind !== "none") {
    report.degradations.push({
      code: "transition-dropped",
      detail: `slide transition "${compiled.slide.transition.kind}" has no expression in a static document`,
      severity: "dropped",
      nodeId: compiled.slide.id,
    });
  }
  return {
    slide: compiled.slide,
    scene: compiled.scene,
    svg: vector ?? "",
    report,
  };
}

// ── the whole deck, one SVG per slide ──────────────────────────────────────────────────────────────

export interface SlideSvg {
  /** The slide's number, from 1. */
  slide: number;
  /** A file name that sorts in slide order: `<stem>-01.svg`. */
  name: string;
  svg: string;
  report: RenderReport;
}

/**
 * Every slide as a standalone SVG document, in the scene's own stacking order. A picture is embedded as a data URI of
 * its file (PNG, JPEG, WebP, GIF or SVG, never re-encoded), or referenced by its URL when the deck holds no bytes.
 * A hidden slide is left out unless `skipHidden` is false.
 */
export function exportSlidesSvg(graph: DeckGraph, options: RenderOptions & { stem?: string; skipHidden?: boolean } = {}): SlideSvg[] {
  const stem = options.stem ?? (docParams(graph).name || "Deck");
  const out: SlideSvg[] = [];
  for (const slide of resolveDeck(graph)) {
    if (slide.hidden && options.skipHidden !== false) continue;
    const rendered = renderSlide(slide, options);
    const n = slide.index + 1;
    out.push({ slide: n, name: `${stem}-${String(n).padStart(2, "0")}.svg`, svg: rendered.svg, report: rendered.report });
  }
  return out;
}

// ── the whole deck, as standalone HTML ────────────────────────────────────────────────────────────

export interface DeckHtmlOptions extends RenderOptions {
  /** Skip slides marked hidden. Default true; skipping is REPORTED either way. */
  skipHidden?: boolean;
  /** Emit speaker notes as a hidden `<aside>` so a presenter tool can read them. Default true. */
  includeNotes?: boolean;
}

export interface DeckExport {
  html: string;
  report: RenderReport;
  slides: number;
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string): string => escapeHtml(s).replace(/"/g, "&quot;");

/**
 * A self-contained HTML deck — one `<section>` per slide, each holding the slide's compiled SVG.
 *
 * It renders the same scene the editor shows, so the two cannot disagree.
 */
export function exportDeckHtml(graph: DeckGraph, options: DeckHtmlOptions = {}): DeckExport {
  const doc = docParams(graph);
  const slides = resolveDeck(graph);
  const skipHidden = options.skipHidden !== false;
  const policy = options.policy ?? FINAL_POLICY;

  const sections: string[] = [];
  const scenes: Scene2D[] = [];
  let report: RenderReport | null = null;
  let emitted = 0;

  for (const slide of slides) {
    const rendered = renderSlide(slide, { ...options, policy });
    scenes.push(rendered.scene);
    if (!report) {
      report = emptyReport(
        "commandagi/deck-html",
        "1",
        requestFor(slide, policy),
        sceneDigest(rendered.scene),
      );
    }
    mergeReport(report, rendered.report);
    if (slide.hidden && skipHidden) {
      report.degradations.push({
        code: "slide-hidden-skipped",
        detail: `slide ${slide.index + 1} is marked hidden and was not exported`,
        severity: "dropped",
        nodeId: slide.id,
      });
      continue;
    }
    emitted++;
    const notes =
      options.includeNotes !== false && slide.notes
        ? `<aside class="notes" hidden>${escapeHtml(slide.notes)}</aside>`
        : "";
    sections.push(
      `<section class="slide" data-slide-id="${escapeAttr(slide.id)}" ` +
        `style="width:${doc.width}px;height:${doc.height}px;">${rendered.svg}${notes}</section>`,
    );
  }

  if (!report) {
    report = emptyReport(
      "commandagi/deck-html",
      "1",
      {
        region: rectOfSize(doc.width, doc.height),
        scale: 1,
        target: {
          sampleFormat: "rgba8",
          colorSpace: "srgb",
          alphaMode: "straight",
          storage: "cpu",
          extent: { width: doc.width, height: doc.height },
        },
        policy,
      },
      "empty",
    );
  }

  const family = primaryFamily(slides[0]?.theme.fontFamily, "system-ui");
  const html =
    `<!doctype html>\n<html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(doc.name)}</title>\n<style>` +
    `body{margin:0;background:#111;font-family:${escapeHtml(family)},system-ui,sans-serif;}` +
    `.slide{position:relative;margin:0 auto 24px;overflow:hidden;background:#fff;page-break-after:always;}` +
    `.slide>svg{position:absolute;inset:0;}` +
    `@media print{body{background:#fff;}.slide{margin:0;}}` +
    `</style></head>\n<body>\n${sections.join("\n")}\n</body></html>\n`;

  void scenes;
  return { html, report, slides: emitted };
}

// ── images that are files ─────────────────────────────────────────────────────────────────────────

/**
 * True when an image's `src` names a file by a ref: a path from the deck's folder, or the address of a file on another
 * drive (`cloud://…`, `local://…`, docs/addresses.md), as the library writes it. Not a URL of any other scheme.
 */
export function isFileRef(src: string): boolean {
  if (/^(cloud|local|browser|share):\/\/./.test(src)) return true;
  return !!src && !/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith("/") && !src.startsWith("#");
}

/** Every image element whose `src` is a file ref: what a host that can read the deck's folder loads the bytes of. */
export function fileImages(graph: DeckGraph): { id: string; src: string }[] {
  const out: { id: string; src: string }[] = [];
  const seen = new Set<string>();
  for (const slide of resolveDeck(graph))
    for (const e of [...slide.masterElements, ...slide.elements]) {
      if (e.type !== DECK_NODE.image || seen.has(e.id)) continue;
      seen.add(e.id);
      const src = ((e.params as DeckImageParams).src ?? "").trim();
      if (isFileRef(src)) out.push({ id: e.id, src });
    }
  return out;
}

const IMAGE_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };
const extension = (name: string) => (name.split(".").pop() ?? "").toLowerCase();

/** The file names the image picker lists. */
export const isImageName = (name: string): boolean => extension(name) in IMAGE_MIME;
/** The media type of an image file, by its name. */
export const imageMime = (name: string): string | undefined => IMAGE_MIME[extension(name)];
