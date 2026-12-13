/**
 * THE DECK'S ONE-SHOT OPERATIONS, as data and as the functions that perform them (docs/operations-and-tools.md).
 *
 * The options types below are the one declaration of what each operation takes: scripts/workbench/schemas.mjs
 * generates `deck-operations.schemas.json` from them, and the op panel, the agent tool and the Worker's handler all
 * read that (`./operations.ts`). Pure: no React, no DOM. PowerPoint and PDF are made by `./export-pptx.ts` and
 * `./export-pdf.ts`, loaded only when asked for (they carry pptxgenjs and pdf-lib).
 */
import { addElement, deckSize, docParams, makeElement } from "./document";
import { exportDeckHtml, exportSlidesSvg, type ImageBytes } from "./export";
import { loadScriptFaces } from "./fonts";
import type { Rasterise } from "./raster";
import { DECK_NODE, type DeckBox, type DeckGraph, type DeckImageParams, type ObjectFit } from "./types";

/** The file an export makes. */
export type DeckExportFormat = "pptx" | "pdf" | "html" | "svg";

export interface DeckExportOptions {
  /**
   * The file made: an editable PowerPoint, a vector PDF with selectable text, one HTML page, or one SVG for each slide.
   * @default "pptx"
   */
  format: DeckExportFormat;
}

export interface DeckInsertImageOptions {
  /**
   * The picture: a file by its path from the deck's folder, an http(s) URL or a data: URL.
   * @pick image
   * @pattern \S
   */
  src: string;
  /**
   * The slide it goes on, counted from 1.
   * @pick slide
   * @integer
   * @minimum 1
   */
  slide: number;
  /**
   * The left edge of its box on the slide. Absent: the box is centred.
   * @unit px
   */
  x?: number;
  /**
   * The top edge of its box on the slide. Absent: the box is centred.
   * @unit px
   */
  y?: number;
  /**
   * The width of its box.
   * @unit px
   * @exclusiveMinimum 0
   */
  width?: number;
  /**
   * The height of its box.
   * @unit px
   * @exclusiveMinimum 0
   */
  height?: number;
  /**
   * How the picture fills its box.
   * @default "contain"
   */
  fit: ObjectFit;
  /** Words that say what the picture shows, for a reader that cannot see it. */
  alt?: string;
}

/** A made file, ready to download or to return. */
export interface DeckFile {
  name: string;
  contentType: string;
  bytes: Uint8Array;
  slides: number;
  /** What the format could not carry (a gradient flattened, a transition dropped), by code. */
  degradations: string[];
  /** A format that makes one file for each slide (SVG): the files, in slide order. `name` and `bytes` are the first's. */
  parts?: DeckFilePart[];
}

export interface DeckFilePart {
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

/** The files an export made: its parts, else itself. */
export const deckFileParts = (file: DeckFile): DeckFilePart[] => file.parts ?? [file];

const CONTENT_TYPE: Record<DeckExportFormat, string> = {
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
  html: "text/html",
  svg: "image/svg+xml",
};

/**
 * The deck as a file of the given format. `images` are the encoded bytes of the files its images name (by element
 * id), where the caller can read them; an image with no bytes is linked or left out, and the file's losses say so.
 */
export async function exportDeckFile(graph: DeckGraph, format: DeckExportFormat, stem = docParams(graph).name || "Deck", images?: ImageBytes, rasterise?: Rasterise): Promise<DeckFile> {
  const name = `${stem}.${format}`;
  if (format === "svg") {
    await loadScriptFaces();
    const slides = exportSlidesSvg(graph, { stem, ...(images ? { images } : {}) });
    const parts = slides.map((s) => ({ name: s.name, contentType: CONTENT_TYPE.svg, bytes: new TextEncoder().encode(s.svg) }));
    const first = parts[0];
    if (!first) throw new Error("the deck has no slide to export");
    return { name: first.name, contentType: CONTENT_TYPE.svg, bytes: first.bytes, slides: slides.length, degradations: slides.flatMap((s) => s.report.degradations.map((d) => d.code)), parts };
  }
  if (format === "html") {
    await loadScriptFaces();
    const out = exportDeckHtml(graph, images ? { images } : {});
    return { name, contentType: CONTENT_TYPE.html, bytes: new TextEncoder().encode(out.html), slides: out.slides, degradations: out.report.degradations.map((d) => d.code) };
  }
  const opts = { ...(images ? { images } : {}), ...(rasterise ? { rasterise } : {}) };
  const out = format === "pdf" ? await (await import("./export-pdf")).exportDeckPdf(graph, opts) : await (await import("./export-pptx")).exportDeckPptx(graph, opts);
  return { name, contentType: CONTENT_TYPE[format], bytes: out.bytes, slides: out.slides, degradations: out.report.degradations.map((d) => d.code) };
}

/** The box an inserted image takes: the given edges and size, else the default image size centred on the slide. */
export function imageBox(graph: DeckGraph, o: Pick<DeckInsertImageOptions, "x" | "y" | "width" | "height">): DeckBox {
  const base = (makeElement(DECK_NODE.image) as DeckImageParams).box as DeckBox;
  const size = deckSize(graph);
  const w = o.width ?? base.w;
  const h = o.height ?? base.h;
  return { x: o.x ?? Math.round((size.width - w) / 2), y: o.y ?? Math.round((size.height - h) / 2), w, h };
}

/** The deck with the image on the owner (a slide, or the master), and the new element's id. */
export function insertImage(graph: DeckGraph, ownerId: string, o: DeckInsertImageOptions): { graph: DeckGraph; elementId: string } {
  const base = makeElement(DECK_NODE.image) as DeckImageParams;
  const params: DeckImageParams = { ...base, src: o.src.trim(), fit: o.fit, box: imageBox(graph, o), ...(o.alt ? { alt: o.alt } : {}) };
  return addElement(graph, ownerId, DECK_NODE.image, params);
}
