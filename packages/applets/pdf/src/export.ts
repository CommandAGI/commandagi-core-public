/**
 * EXPORT: pages as PNG or JPEG images, the text, and a print-ready file (every comment and form field that prints
 * drawn into its page, the rest removed, so any printer or RIP prints what the screen shows).
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream, StandardFonts, type PDFDocument } from "@cantoo/pdf-lib";
import type { Pdf, Rect } from "./document.ts";
import { edit, type EditOptions } from "./edit.ts";
import { appearanceStreamOf } from "./annotate.ts";
import { encodeCanvas, renderPageCanvas } from "./raster.ts";

/** Export a PDF to new files beside it (the Export operation's parameters). */
export interface ExportParams {
  /** What the new files are: page images, the text, the PDF ready for print, or the PDF itself. @default "png" */
  format: "png" | "jpeg" | "text" | "print" | "pdf";
  /** Which pages, 1-based ("1-3, 5"). Empty: every page. @default "" */
  pages: string;
  /** The images' resolution. @unit dpi @minimum 36 @maximum 600 @step 12 @default 150 @showIf {"format": ["png", "jpeg"]} */
  dpi?: number;
}

export interface PageImage {
  page: number;
  bytes: Uint8Array;
  width: number;
  height: number;
  type: "png" | "jpeg";
}

export async function exportImages(pdf: Pdf, opts: { pages?: number[]; format?: "png" | "jpeg"; dpi?: number; quality?: number; annotations?: boolean } = {}): Promise<PageImage[]> {
  const out: PageImage[] = [];
  const type = opts.format ?? "png";
  for (const page of opts.pages ?? [...Array(pdf.pageCount).keys()]) {
    const canvas = await renderPageCanvas(pdf, page, { dpi: opts.dpi ?? 150, ...(opts.annotations !== undefined ? { annotations: opts.annotations } : {}) });
    out.push({ page, bytes: await encodeCanvas(canvas, type, opts.quality ?? 0.9), width: canvas.width, height: canvas.height, type });
  }
  return out;
}

/** The text of the pages, a form feed between pages (as pdftotext writes it). */
export async function exportText(pdf: Pdf, opts: { pages?: number[] } = {}): Promise<string> {
  const parts: string[] = [];
  for (const page of opts.pages ?? [...Array(pdf.pageCount).keys()]) parts.push(await pdf.pageText(page));
  return parts.join("\f");
}

const nums = (a: unknown) => (a instanceof PDFArray ? a.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : null);

/**
 * Draw annotations into their pages (ISO 32000-2 §12.5.5: the appearance's BBox, through its Matrix, mapped onto the
 * annotation's Rect) and remove them. `which` picks the annotations; widgets are left to the form.
 */
export function flattenAnnotationsIn(doc: PDFDocument, which: (dict: PDFDict, page: number) => "draw" | "remove" | "keep"): number {
  let drawn = 0;
  doc.getPages().forEach((page, index) => {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) return;
    const keep: unknown[] = [];
    const ops: string[] = [];
    let resources = page.node.lookup(PDFName.of("Resources"));
    for (const a of annots.asArray()) {
      const d = doc.context.lookup(a);
      if (!(d instanceof PDFDict)) continue;
      const what = which(d, index);
      if (what === "keep") {
        keep.push(a);
        continue;
      }
      if (what === "remove") continue;
      const ap = appearanceStreamOf(doc, d);
      const rect = nums(d.lookup(PDFName.of("Rect"))) as Rect | null;
      if (!ap || !rect) continue;
      const bbox = (nums(ap.dict.lookup(PDFName.of("BBox"))) ?? [0, 0, 1, 1]) as Rect;
      const m = nums(ap.dict.lookup(PDFName.of("Matrix"))) ?? [1, 0, 0, 1, 0, 0];
      const pts = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[0], bbox[3]], [bbox[2], bbox[3]]].map(([x, y]) => [m[0]! * x! + m[2]! * y! + m[4]!, m[1]! * x! + m[3]! * y! + m[5]!]);
      const tx0 = Math.min(...pts.map((p) => p[0]!)), ty0 = Math.min(...pts.map((p) => p[1]!)), tx1 = Math.max(...pts.map((p) => p[0]!)), ty1 = Math.max(...pts.map((p) => p[1]!));
      const r: Rect = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
      const sx = tx1 > tx0 ? (r[2] - r[0]) / (tx1 - tx0) : 1, sy = ty1 > ty0 ? (r[3] - r[1]) / (ty1 - ty0) : 1;
      if (!(resources instanceof PDFDict)) page.node.set(PDFName.of("Resources"), (resources = doc.context.obj({})));
      let xo = (resources as PDFDict).lookup(PDFName.of("XObject"));
      if (!(xo instanceof PDFDict)) (resources as PDFDict).set(PDFName.of("XObject"), (xo = doc.context.obj({})));
      let name = "";
      for (let i = 1; !name || (xo as PDFDict).get(PDFName.of(name)); i++) name = `Annot${i}`;
      // A form XObject needs /Subtype /Form; an appearance stream nearly always has it, some writers leave it out.
      if (ap instanceof PDFStream && !ap.dict.get(PDFName.of("Subtype"))) ap.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
      (xo as PDFDict).set(PDFName.of(name), doc.context.getObjectRef(ap) ?? doc.context.register(ap));
      ops.push(`q ${sx} 0 0 ${sy} ${r[0] - tx0 * sx} ${r[1] - ty0 * sy} cm /${name} Do Q`);
      drawn++;
    }
    if (ops.length) {
      const before = doc.context.register(doc.context.stream("q\n"));
      const after = doc.context.register(doc.context.flateStream(`\nQ\n${ops.join("\n")}\n`));
      const contents = page.node.get(PDFName.of("Contents"));
      const list = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
      page.node.set(PDFName.of("Contents"), doc.context.obj([before, ...list, after]));
    }
    if (keep.length !== annots.size()) page.node.set(PDFName.of("Annots"), doc.context.obj(keep as PDFRef[]));
  });
  return drawn;
}

/**
 * A print-ready version: the form flattened, each annotation that prints (/F Print, not Hidden) drawn into its page,
 * every other annotation (links, pop-ups, replies, hidden ones) removed. A rewrite.
 */
export async function printReady(pdf: Pdf, opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    async (doc) => {
      const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
      if (acro instanceof PDFDict && doc.getForm().getFields().length) {
        const form = doc.getForm();
        form.updateFieldAppearances(await doc.embedFont(StandardFonts.Helvetica));
        form.flatten({ updateFieldAppearances: false });
      }
      flattenAnnotationsIn(doc, (d) => {
        const sub = (d.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText();
        const f = (d.lookup(PDFName.of("F")) as PDFNumber | undefined)?.asNumber() ?? 0;
        if (sub === "Popup" || sub === "Link" || sub === "Widget" || d.get(PDFName.of("IRT"))) return "remove";
        return f & 4 && !(f & 2) ? "draw" : "remove";
      });
      doc.catalog.delete(PDFName.of("AcroForm"));
    },
    { ...opts, mode: "rewrite" },
  );
}
