/**
 * OCR: a scanned page gets an invisible text layer, so its words can be found, selected and copied. Each page is
 * drawn at `dpi` (default 300), read by Tesseract (tesseract.js, in a worker) and each word is written as invisible
 * text (render mode 3) that covers the word's box: a Type 0 font with Identity-H codes and a ToUnicode map, so any
 * script Tesseract reads is written as itself. The font is not embedded: invisible text draws no glyph.
 *
 * Tesseract and its English model are local: the browser loads them from this app's folder (`pdf/tesseract/`), Node
 * from the package folders. No language data is fetched from the network.
 */
import { PDFArray, PDFDict, PDFName, PDFString, type PDFRef, type PDFDocument } from "@cantoo/pdf-lib";
import type { Pdf, Rect } from "./document.ts";
import { editPdf, type EditOptions } from "./edit.ts";
import { createCanvas, encodeCanvas } from "./raster.ts";

export interface OcrWord {
  text: string;
  /** Page space. */
  rect: Rect;
  confidence: number;
}

/** Recognize the text of scanned pages (the Scan & OCR operation's parameters). */
export interface RecognizeParams {
  /** Which pages, 1-based ("1-3, 5"). Empty: every page. @default "" */
  pages: string;
  /** Leave pages that already have text. @default true */
  skipPagesWithText: boolean;
}

export interface OcrPage {
  page: number;
  words: OcrWord[];
  /** Mean word confidence, 0..100. */
  confidence: number;
  /** The page had text already and was left as it was. */
  skipped?: boolean;
}

export interface OcrOptions extends EditOptions {
  pages?: number[];
  dpi?: number;
  /** Tesseract language codes ("eng"; others need their model in the language folder). */
  lang?: string;
  /** Leave pages that already have text (default true). */
  skipPagesWithText?: boolean;
  /** Where the browser finds `pdf/tesseract/` (default: the pdf.js assets folder). */
  assets?: string;
}

const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined";

interface Worker {
  recognize(image: unknown, opts?: unknown, output?: unknown): Promise<{ data: { blocks: { paragraphs: { lines: { words: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] }[] | null } }>;
  terminate(): Promise<unknown>;
}

async function createWorker(lang: string, assets?: string): Promise<Worker> {
  if (isNode) {
    const { createRequire } = await import("node:module");
    const path = await import("node:path");
    const require = createRequire(import.meta.url);
    const T = require("tesseract.js") as { createWorker: (l: string, oem: number, o: unknown) => Promise<Worker> };
    const langPath = path.join(path.dirname(require.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int");
    return T.createWorker(lang, 1, { langPath, cacheMethod: "none", gzip: true });
  }
  const base = (assets ?? (process.env.NEXT_PUBLIC_EDITOR_WASM_BASE as string | undefined) ?? "").replace(/\/$/, "");
  if (!base) throw new Error("OCR has no Tesseract: the app's assets folder is not known");
  // The browser build: the package's main is its Node build (fs, worker_threads), which a browser bundle cannot load.
  const T = (await import(/* browser */ "tesseract.js/dist/tesseract.esm.min.js" as string)) as unknown as { createWorker: (l: string, oem: number, o: unknown) => Promise<Worker>; default?: { createWorker: (l: string, oem: number, o: unknown) => Promise<Worker> } };
  const create = T.createWorker ?? T.default!.createWorker;
  return create(lang, 1, { workerPath: `${base}/pdf/tesseract/worker.min.js`, corePath: `${base}/pdf/tesseract/core`, langPath: `${base}/pdf/tesseract/lang`, workerBlobURL: false, cacheMethod: "none", gzip: true });
}

/** Read the words of pages (without writing anything). */
export async function recognize(pdf: Pdf, opts: OcrOptions = {}): Promise<OcrPage[]> {
  const dpi = opts.dpi ?? 300;
  const worker = await createWorker(opts.lang ?? "eng", opts.assets);
  const out: OcrPage[] = [];
  try {
    for (const page of opts.pages ?? [...Array(pdf.pageCount).keys()]) {
      if (opts.skipPagesWithText !== false && (await pdf.pageText(page)).trim().length > 20) {
        out.push({ page, words: [], confidence: 0, skipped: true });
        continue;
      }
      const canvas = await createCanvas(1, 1);
      const viewport = await pdf.render(page, canvas, { scale: dpi / 72, background: "rgb(255,255,255)", annotations: false });
      const png = await encodeCanvas(canvas, "png");
      const r = await worker.recognize(isNode ? Buffer.from(png) : new Blob([png as BlobPart], { type: "image/png" }), {}, { blocks: true });
      const words: OcrWord[] = [];
      for (const b of r.data.blocks ?? [])
        for (const p of b.paragraphs)
          for (const l of p.lines)
            for (const w of l.words) {
              if (!w.text.trim()) continue;
              const [ax, ay] = viewport.convertToPdfPoint(w.bbox.x0, w.bbox.y1) as [number, number];
              const [bx, by] = viewport.convertToPdfPoint(w.bbox.x1, w.bbox.y0) as [number, number];
              words.push({ text: w.text.trim(), rect: [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)], confidence: w.confidence });
            }
      out.push({ page, words, confidence: words.length ? words.reduce((s, w) => s + w.confidence, 0) / words.length : 0 });
    }
  } finally {
    await worker.terminate();
  }
  return out;
}

/** The invisible text font: Type 0, Identity-H, codes are UTF-16 code units, ToUnicode maps them back. */
function ocrFont(doc: PDFDocument): PDFRef {
  const ranges: string[] = [];
  for (let hi = 0; hi < 256; hi++) {
    const h = hi.toString(16).padStart(2, "0").toUpperCase();
    ranges.push(`<${h}00> <${h}FF> <${h}00>`);
  }
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    ...Array.from({ length: 3 }, (_, i) => [`${i < 2 ? 100 : 56} beginbfrange`, ...ranges.slice(i * 100, i * 100 + 100), "endbfrange"]).flat(),
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
  const toUnicode = doc.context.register(doc.context.flateStream(cmap));
  const descriptor = doc.context.register(doc.context.obj({ Type: "FontDescriptor", FontName: "OCRText", Flags: 4, FontBBox: [0, -200, 500, 800], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80 }));
  // CIDSystemInfo's Registry and Ordering are strings, not names.
  const cid = doc.context.register(doc.context.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: "OCRText", CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 }, FontDescriptor: descriptor, DW: 500, CIDToGIDMap: "Identity" }));
  return doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type0", BaseFont: "OCRText", Encoding: "Identity-H", DescendantFonts: [cid], ToUnicode: toUnicode }));
}


const n = (x: number) => (Math.round(x * 100) / 100).toString();
const hex16 = (s: string) => [...s].flatMap((ch) => { const out: string[] = []; for (let i = 0; i < ch.length; i++) out.push(ch.charCodeAt(i).toString(16).padStart(4, "0")); return out; }).join("");

/** OCR pages and write each word as invisible text over it. Returns the new version and what was read. */
export async function ocr(pdf: Pdf, opts: OcrOptions = {}): Promise<{ pdf: Pdf; pages: OcrPage[] }> {
  const pages = await recognize(pdf, opts);
  if (!pages.some((p) => p.words.length)) return { pdf, pages };
  const { pdf: out } = await editPdf(
    pdf,
    (doc) => {
      const font = ocrFont(doc);
      for (const p of pages) {
        if (!p.words.length) continue;
        const page = doc.getPages()[p.page]!;
        let resources = page.node.lookup(PDFName.of("Resources"));
        if (!(resources instanceof PDFDict)) page.node.set(PDFName.of("Resources"), (resources = doc.context.obj({})));
        let fonts = (resources as PDFDict).lookup(PDFName.of("Font"));
        if (!(fonts instanceof PDFDict)) (resources as PDFDict).set(PDFName.of("Font"), (fonts = doc.context.obj({})));
        let name = "OCR1";
        for (let i = 1; (fonts as PDFDict).get(PDFName.of(name)); i++) name = `OCR${i + 1}`;
        (fonts as PDFDict).set(PDFName.of(name), font);
        const ops = ["q", "BT", "3 Tr"];
        for (const w of p.words) {
          const [x0, y0, x1, y1] = w.rect;
          const size = Math.max(1, y1 - y0);
          const units = [...w.text].reduce((s, ch) => s + ch.length, 0);
          const tz = (100 * (x1 - x0)) / Math.max(0.01, units * 0.5 * size);
          ops.push(`/${name} ${n(size)} Tf ${n(tz)} Tz 1 0 0 1 ${n(x0)} ${n(y0 + 0.2 * size)} Tm <${hex16(w.text)}> Tj`);
        }
        ops.push("ET", "Q");
        // The page's own content runs in a saved state first, so the text layer is in default user space.
        const before = doc.context.register(doc.context.stream("q\n"));
        const after = doc.context.register(doc.context.flateStream(`\nQ\n${ops.join("\n")}\n`));
        const contents = page.node.get(PDFName.of("Contents"));
        const list = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
        page.node.set(PDFName.of("Contents"), doc.context.obj([before, ...list, after]));
      }
    },
    { needs: "modifying", ...opts },
  );
  return { pdf: out, pages };
}
