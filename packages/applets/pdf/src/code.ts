/**
 * A PDF IN CODE (`.pdf.tsx`, `.pdf.py`, `.pdf.rs`; the SDK's `<pdf>`, docs/formats.md § a PDF in code): build the
 * `.pdf` a declared document says, and edit the declared document the way the app's gestures do (the shared code
 * layer writes each edit back into the file: `writeBackDocument` in packages/domain/document/code/documents.ts).
 *
 * Building, in order: the pages (each page of its source by ref, with its rotation added; or a blank page), then the
 * redactions (they remove the sources' content under them), the form fields, the form values, the comments and
 * stamps, the signatures, then bookmarks, page labels, attachments and metadata, then the header, footer and Bates
 * numbers (page content over everything else); the file is written once more as a
 * whole at the end, so the built PDF carries no edit history.
 */
import { PDFDocument, degrees } from "@cantoo/pdf-lib";
import type { PdfDoc, PdfMark, PdfPage, PdfBookmark, PdfBand, PdfBates, PdfReply } from "commandagi/src/design/pdf";
import { openPdf, type Bookmark, type Pdf, type Point, type Rect, type Rgb } from "./document.ts";
import { edit } from "./edit.ts";
import { copyPagesInto, pageRefs, setPages } from "./organize.ts";
import { annotateMany, type AnnotationSpec } from "./annotate.ts";
import { addFields, fillForm, type NewField } from "./forms.ts";
import { placeSignature, type SignatureMark } from "./fillsign.ts";
import { redact } from "./redact.ts";
import { attachFile, setMetadata, setOutline, setPageLabels } from "./structure.ts";
import { reply as replyTo } from "./annotate.ts";

import { addBates, setHeaderFooter } from "./pagination.ts";

export type { PdfDoc, PdfMark, PdfPage, PdfBookmark, PdfBand, PdfBates, PdfReply };

export const PAGE_SIZES: Readonly<Record<string, [number, number]>> = {
  a3: [841.89, 1190.55],
  a4: [595.28, 841.89],
  a5: [419.53, 595.28],
  letter: [612, 792],
  legal: [612, 1008],
  tabloid: [792, 1224],
};

export interface BuildOptions {
  /** Read a ref (a `src`, an `image`) relative to the code file's folder: its bytes. */
  read(ref: string): Promise<Uint8Array>;
  /** The date written on marks that do not say theirs (default: now). */
  date?: Date;
  /** The built file's name, what a header's `{file}` says. */
  file?: string;
}

/** Which page of the built file each declared page became, and where each mark came from (for the app). */
export interface Built {
  pdf: Pdf;
  /** Per declared mark ("page:index"), the annotation id it became, when it is an annotation. */
  annotations: Record<string, string>;
}

const markDate = (m: PdfMark, opts: BuildOptions) => (typeof m.date === "string" ? new Date(m.date) : opts.date);
const mimeOf = (name: string) => (/\.png$/i.test(name) ? "png" : /\.jpe?g$/i.test(name) ? "jpeg" : null);

/** The engine's annotation spec for a declared mark (null: it is not an annotation). */
export async function specOfMark(m: PdfMark, read: (ref: string) => Promise<Uint8Array>, date?: Date): Promise<AnnotationSpec | null> {
  const common = {
    ...(typeof m.author === "string" ? { author: m.author } : {}),
    ...(typeof m.text === "string" && m.type !== "textbox" ? { contents: m.text } : {}),
    ...(Array.isArray(m.color) ? { color: m.color as Rgb } : {}),
    ...(typeof m.opacity === "number" ? { opacity: m.opacity } : {}),
    ...(date ? { date } : {}),
  };
  switch (m.type) {
    case "highlight":
    case "underline":
    case "strikeout":
    case "squiggly":
      return { type: m.type, rects: m.rects as Rect[], ...common };
    case "note":
      return { type: "note", at: m.at as Point, ...(typeof m.icon === "string" ? { icon: m.icon as "Comment" } : {}), ...(m.open === true ? { open: true } : {}), ...common };
    case "textbox":
      return {
        type: "freetext",
        rect: m.rect as Rect,
        text: m.text as string,
        ...(typeof m.size === "number" ? { fontSize: m.size } : {}),
        ...(Array.isArray(m.textColor) ? { textColor: m.textColor as Rgb } : {}),
        ...(m.border !== undefined ? { border: m.border as Rgb | null } : {}),
        ...(Array.isArray(m.fill) ? { fill: m.fill as Rgb } : {}),
        ...(typeof m.align === "string" ? { align: m.align as "left" } : {}),
        ...common,
      };
    case "ink":
      return { type: "ink", strokes: m.strokes as number[][], ...(typeof m.width === "number" ? { width: m.width } : {}), ...common };
    case "rectangle":
    case "ellipse":
      return { type: m.type === "rectangle" ? "square" : "circle", rect: m.rect as Rect, ...(typeof m.width === "number" ? { width: m.width } : {}), ...(Array.isArray(m.fill) ? { fill: m.fill as Rgb } : {}), ...common };
    case "line":
      return { type: "line", from: m.from as Point, to: m.to as Point, ...(typeof m.width === "number" ? { width: m.width } : {}), ...(typeof m.arrow === "string" ? { arrow: m.arrow as "end" } : {}), ...common };
    case "polygon":
    case "polyline":
      return { type: m.type, points: m.points as number[], ...(typeof m.width === "number" ? { width: m.width } : {}), ...(Array.isArray(m.fill) ? { fill: m.fill as Rgb } : {}), ...common };
    case "stamp": {
      let image: { bytes: Uint8Array; type: "png" | "jpeg" } | undefined;
      if (typeof m.image === "string") {
        const type = mimeOf(m.image);
        if (!type) throw new Error(`<stamp> image ${m.image} is a PNG or a JPEG`);
        image = { bytes: await read(m.image), type };
      }
      return { type: "stamp", rect: m.rect as Rect, ...(typeof m.name === "string" ? { name: m.name } : {}), ...(typeof m.label === "string" ? { label: m.label } : {}), ...(image ? { image } : {}), ...common };
    }
    default:
      return null;
  }
}

/** The declared mark for an annotation the app made (the inverse of `specOfMark`; images stay refs the app names). */
export function markOfSpec(spec: AnnotationSpec, extra: { image?: string } = {}): PdfMark {
  const common: Record<string, unknown> = {
    ...(spec.author !== undefined ? { author: spec.author } : {}),
    ...(spec.contents !== undefined && spec.type !== "freetext" ? { text: spec.contents } : {}),
    ...(spec.color ? { color: spec.color } : {}),
    ...(spec.opacity !== undefined ? { opacity: spec.opacity } : {}),
  };
  switch (spec.type) {
    case "highlight":
    case "underline":
    case "strikeout":
    case "squiggly": {
      const rects = spec.rects ?? [];
      return { type: spec.type, rects, ...common };
    }
    case "note":
      return { type: "note", at: spec.at, ...(spec.icon ? { icon: spec.icon } : {}), ...(spec.open ? { open: true } : {}), ...common };
    case "freetext":
      return { type: "textbox", rect: spec.rect, text: spec.text, ...(spec.fontSize ? { size: spec.fontSize } : {}), ...(spec.textColor ? { textColor: spec.textColor } : {}), ...(spec.border !== undefined ? { border: spec.border } : {}), ...(spec.fill ? { fill: spec.fill } : {}), ...(spec.align ? { align: spec.align } : {}), ...common };
    case "ink":
      return { type: "ink", strokes: spec.strokes, ...(spec.width ? { width: spec.width } : {}), ...common };
    case "square":
    case "circle":
      return { type: spec.type === "square" ? "rectangle" : "ellipse", rect: spec.rect, ...(spec.width ? { width: spec.width } : {}), ...(spec.fill ? { fill: spec.fill } : {}), ...common };
    case "line":
      return { type: "line", from: spec.from, to: spec.to, ...(spec.width ? { width: spec.width } : {}), ...(spec.arrow && spec.arrow !== "none" ? { arrow: spec.arrow } : {}), ...common };
    case "polygon":
    case "polyline":
      return { type: spec.type, points: spec.points, ...(spec.width ? { width: spec.width } : {}), ...(spec.type === "polygon" && spec.fill ? { fill: spec.fill } : {}), ...common };
    case "stamp":
      return { type: "stamp", rect: spec.rect, ...(spec.name ? { name: spec.name } : {}), ...(spec.label ? { label: spec.label } : {}), ...(extra.image ? { image: extra.image } : {}), ...common };
  }
}

function fieldOf(m: PdfMark, page: number): NewField {
  const base = { name: m.name as string, ...(m.required === true ? { required: true } : {}), ...(m.readOnly === true ? { readOnly: true } : {}), ...(typeof m.tooltip === "string" ? { tooltip: m.tooltip } : {}) };
  const dflt = typeof m.default === "string" ? { default: m.default } : {};
  switch (m.kind) {
    case "text":
      return { type: "text", page, rect: m.rect as Rect, ...base, ...dflt, ...(typeof m.value === "string" ? { value: m.value } : {}), ...(m.multiline === true ? { multiline: true } : {}), ...(typeof m.maxLength === "number" ? { maxLength: m.maxLength } : {}), ...(typeof m.size === "number" ? { fontSize: m.size } : {}) };
    case "checkbox":
      return { type: "checkbox", page, rect: m.rect as Rect, ...base, ...(m.checked === true ? { checked: true } : {}) };
    case "radio":
      return { type: "radio", ...base, ...dflt, options: (m.options as string[]).map((value, i) => ({ value, page, rect: (m.rects as Rect[])[i]! })), ...(typeof m.value === "string" ? { value: m.value } : {}) };
    case "dropdown":
    case "list":
      return { type: m.kind, page, rect: m.rect as Rect, ...base, ...dflt, options: (m.options as string[]) ?? [], ...(typeof m.value === "string" ? { value: m.value } : {}), ...(m.editable === true ? { editable: true } : {}) };
    case "signature":
      return { type: "signature", page, rect: m.rect as Rect, name: m.name as string, ...(m.readOnly === true ? { readOnly: true } : {}), ...(typeof m.tooltip === "string" ? { tooltip: m.tooltip } : {}) };
    default:
      throw new Error(`<field> kind ${String(m.kind)} is not one this app makes`);
  }
}

function bookmarksOf(bs: PdfBookmark[]): Bookmark[] {
  return bs.map((b) => ({
    title: b.title,
    page: typeof b.page === "number" ? b.page - 1 : null,
    ...(typeof b.top === "number" ? { top: b.top } : {}),
    children: bookmarksOf(b.children ?? []),
    ...(b.open ? { open: true } : {}),
    ...(b.bold ? { bold: true } : {}),
    ...(b.italic ? { italic: true } : {}),
    ...(b.color ? { color: b.color } : {}),
    ...(b.url ? { url: b.url } : {}),
  }));
}

/** Build the PDF a declared document says. */
export async function buildPdf(doc: PdfDoc, opts: BuildOptions): Promise<Built> {
  if (!doc.pages?.length) throw new Error("a PDF in code has at least one <page>");
  const out = await PDFDocument.create({ updateMetadata: false });
  const sources = new Map<string, PDFDocument>();
  const refs = [];
  for (const [i, p] of doc.pages.entries()) {
    if (p.src) {
      let src = sources.get(p.src);
      if (!src) {
        const bytes = await opts.read(p.src);
        src = await PDFDocument.load(bytes, { updateMetadata: false });
        pageRefs(src);
        sources.set(p.src, src);
      }
      const count = src.getPageCount();
      if (!p.n || p.n < 1 || p.n > count) throw new RangeError(`page ${i + 1}: ${p.src} has ${count} pages, not a page ${p.n}`);
      const [ref] = await copyPagesInto(out, src, [p.n - 1]);
      refs.push(ref!);
    } else {
      const size = p.size ? PAGE_SIZES[p.size] : p.width && p.height ? ([p.width, p.height] as [number, number]) : null;
      if (!size) throw new Error(`page ${i + 1} is a page of a PDF (src and n) or a blank page (size, or width and height)`);
      refs.push(out.addPage(size).ref);
    }
  }
  setPages(out, refs);
  doc.pages.forEach((p, i) => {
    if (p.rotate) {
      const page = out.getPage(i);
      page.setRotation(degrees((((page.getRotation().angle + p.rotate) % 360) + 360) % 360));
    }
  });
  let pdf = await openPdf(await out.save({ useObjectStreams: true, updateFieldAppearances: false }));
  const marks = doc.pages.flatMap((p, page) => (p.marks ?? []).map((m, index) => ({ page, index, m })));

  const redactions = marks.filter((x) => x.m.type === "redact");
  if (redactions.length) {
    // One fill and overlay per redaction pass: the first mark's (a file that needs several says them alike).
    const first = redactions[0]!.m;
    pdf = (await redact(pdf, redactions.map((x) => ({ page: x.page, rect: x.m.rect as Rect })), { ...(first.fill !== undefined ? { fill: first.fill as Rgb | null } : {}), ...(typeof first.overlay === "string" ? { overlayText: first.overlay } : {}) })).pdf;
  }
  const fields = marks.filter((x) => x.m.type === "field");
  if (fields.length) pdf = await addFields(pdf, fields.map((x) => fieldOf(x.m, x.page)));
  if (doc.fill?.length) pdf = await fillForm(pdf, Object.fromEntries(doc.fill.map((f) => [f.name, f.value])));

  const annotations: Record<string, string> = {};
  const specs: [number, AnnotationSpec, string, PdfMark][] = [];
  for (const x of marks) {
    const spec = await specOfMark(x.m, opts.read, markDate(x.m, opts));
    if (spec) specs.push([x.page, spec, `${x.page}:${x.index}`, x.m]);
  }
  if (specs.length) {
    const r = await annotateMany(pdf, specs.map(([page, spec]) => [page, spec]));
    pdf = r.pdf;
    for (const [i, [, , key, m]] of specs.entries()) {
      annotations[key] = r.ids[i]!;
      for (const rep of m.replies ?? []) pdf = (await replyTo(pdf, r.ids[i]!, rep.text, { ...(rep.author ? { author: rep.author } : {}), ...(rep.state ? { state: rep.state } : {}), ...(rep.date ? { date: new Date(rep.date) } : opts.date ? { date: opts.date } : {}) })).pdf;
    }
  }
  for (const x of marks.filter((y) => y.m.type === "signature")) {
    const m = x.m;
    let mark: SignatureMark;
    if (typeof m.typed === "string") mark = { kind: "typed", text: m.typed, ...(typeof m.style === "string" ? { style: m.style as "script" } : {}), ...(Array.isArray(m.color) ? { color: m.color as Rgb } : {}) };
    else if (typeof m.image === "string") {
      const type = mimeOf(m.image);
      if (!type) throw new Error(`<signature> image ${m.image} is a PNG or a JPEG`);
      mark = { kind: "image", bytes: await opts.read(m.image), type };
    } else mark = { kind: "drawn", strokes: m.strokes as number[][], ...(typeof m.width === "number" ? { width: m.width } : {}), ...(Array.isArray(m.color) ? { color: m.color as Rgb } : {}) };
    const r = await placeSignature(pdf, x.page, m.rect as Rect, mark, { ...(typeof m.author === "string" ? { author: m.author } : {}) });
    pdf = r.pdf;
    if (r.id) annotations[`${x.page}:${x.index}`] = r.id;
  }
  if (doc.bookmarks?.length) pdf = await setOutline(pdf, bookmarksOf(doc.bookmarks));
  if (doc.labels?.length) pdf = await setPageLabels(pdf, doc.labels.map((l) => ({ from: l.from - 1, ...(l.style ? { style: l.style } : {}), ...(l.prefix ? { prefix: l.prefix } : {}), ...(l.start ? { start: l.start } : {}) })));
  for (const a of doc.attachments ?? []) pdf = await attachFile(pdf, { name: a.name ?? a.src.split("/").pop()!, bytes: await opts.read(a.src), ...(a.mimeType ? { mimeType: a.mimeType } : {}), ...(a.description ? { description: a.description } : {}) });
  const meta = { ...(doc.title !== undefined ? { title: doc.title } : {}), ...(doc.author !== undefined ? { author: doc.author } : {}), ...(doc.subject !== undefined ? { subject: doc.subject } : {}), ...(doc.keywords !== undefined ? { keywords: doc.keywords } : {}), ...(doc.creator !== undefined ? { creator: doc.creator } : {}) };
  if (Object.keys(meta).length) pdf = await setMetadata(pdf, meta);
  if (doc.header || doc.footer) pdf = await setHeaderFooter(pdf, { ...(doc.header ? { header: doc.header } : {}), ...(doc.footer ? { footer: doc.footer } : {}), ...(opts.file ? { file: opts.file } : {}) });
  if (doc.bates) pdf = (await addBates(pdf, doc.bates)).pdf;
  // One whole file, no history of the steps above.
  pdf = await edit(pdf, () => {}, { mode: "rewrite" });
  return { pdf, annotations };
}

// ── edits of the declared document, as the app's gestures make them ─────────────────────────────────────────────
// Each returns a new document; the shared code layer writes it into the file (the smallest change to the code).

const clone = (d: PdfDoc): PdfDoc => structuredClone(d);

export function addMark(doc: PdfDoc, page: number, mark: PdfMark): PdfDoc {
  const d = clone(doc);
  const p = d.pages[page];
  if (!p) throw new RangeError(`page ${page + 1} is not in this document`);
  p.marks = [...(p.marks ?? []), mark];
  return d;
}
export function updateMark(doc: PdfDoc, page: number, index: number, patch: Partial<PdfMark>): PdfDoc {
  const d = clone(doc);
  const m = d.pages[page]?.marks?.[index];
  if (!m) throw new RangeError(`page ${page + 1} has no mark ${index + 1}`);
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete m[k];
  else m[k] = v;
  return d;
}
export function removeMark(doc: PdfDoc, page: number, index: number): PdfDoc {
  const d = clone(doc);
  const p = d.pages[page];
  if (!p?.marks?.[index]) throw new RangeError(`page ${page + 1} has no mark ${index + 1}`);
  p.marks.splice(index, 1);
  if (!p.marks.length) delete p.marks;
  return d;
}
export function addReply(doc: PdfDoc, page: number, index: number, reply: PdfReply): PdfDoc {
  const d = clone(doc);
  const m = d.pages[page]?.marks?.[index];
  if (m?.type !== "note") throw new Error("a reply goes in a note's thread");
  m.replies = [...(m.replies ?? []), reply];
  return d;
}
/** Move pages (0-based) so they stand before the page now at `to`; bookmarks and labels keep pointing at the same pages. */
export function movePagesIn(doc: PdfDoc, pages: number[], to: number): PdfDoc {
  const d = clone(doc);
  const moving = [...new Set(pages)].sort((a, b) => a - b);
  const rest = d.pages.map((_, i) => i).filter((i) => !moving.includes(i));
  const at = rest.filter((i) => i < to).length;
  const order = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  d.pages = order.map((i) => d.pages[i]!);
  remapPages(d, (n) => order.indexOf(n - 1) + 1);
  return d;
}
export function removePagesIn(doc: PdfDoc, pages: number[]): PdfDoc {
  const d = clone(doc);
  const drop = new Set(pages);
  if (drop.size >= d.pages.length) throw new Error("a document keeps at least one page");
  const kept = d.pages.map((_, i) => i).filter((i) => !drop.has(i));
  d.pages = kept.map((i) => d.pages[i]!);
  remapPages(d, (n) => (drop.has(n - 1) ? null : kept.indexOf(n - 1) + 1));
  return d;
}
export function insertPagesIn(doc: PdfDoc, at: number, pages: PdfPage[]): PdfDoc {
  const d = clone(doc);
  d.pages.splice(at, 0, ...pages);
  remapPages(d, (n) => (n - 1 >= at ? n + pages.length : n));
  return d;
}
export function rotatePagesIn(doc: PdfDoc, pages: number[], by: number): PdfDoc {
  const d = clone(doc);
  for (const i of pages) {
    const p = d.pages[i];
    if (!p) continue;
    const r = ((((p.rotate ?? 0) + by) % 360) + 360) % 360;
    if (r) p.rotate = r;
    else delete p.rotate;
  }
  return d;
}
/** Bookmarks and labels follow their pages (`map` gives the new 1-based number, or null when the page went). */
function remapPages(d: PdfDoc, map: (n: number) => number | null): void {
  const visit = (bs: PdfBookmark[]) => {
    for (const b of bs) {
      if (typeof b.page === "number") {
        const n = map(b.page);
        if (n === null) delete b.page;
        else b.page = n;
      }
      if (b.children) visit(b.children);
    }
  };
  if (d.bookmarks) visit(d.bookmarks);
  if (d.labels) {
    d.labels = d.labels.flatMap((l) => {
      const n = map(l.from);
      return n === null ? [] : [{ ...l, from: n }];
    });
    if (!d.labels.length) delete d.labels;
    else d.labels.sort((a, b) => a.from - b.from);
  }
}
export function setFill(doc: PdfDoc, name: string, value: string | boolean | string[] | null): PdfDoc {
  const d = clone(doc);
  const rest = (d.fill ?? []).filter((f) => f.name !== name);
  d.fill = value === null ? rest : [...rest, { name, value }];
  if (!d.fill.length) delete d.fill;
  return d;
}
export function setBookmarksIn(doc: PdfDoc, bookmarks: PdfBookmark[]): PdfDoc {
  const d = clone(doc);
  if (bookmarks.length) d.bookmarks = bookmarks;
  else delete d.bookmarks;
  return d;
}
/** Set (or, with null, remove) the `<header>`, `<footer>` or `<bates>` element. */
export function setBandIn(doc: PdfDoc, which: "header" | "footer", band: PdfBand | null): PdfDoc {
  const d = clone(doc);
  if (band) d[which] = band;
  else delete d[which];
  return d;
}
export function setBatesIn(doc: PdfDoc, bates: PdfBates | null): PdfDoc {
  const d = clone(doc);
  if (bates) d.bates = bates;
  else delete d.bates;
  return d;
}
export function setMetaIn(doc: PdfDoc, meta: Partial<Pick<PdfDoc, "title" | "author" | "subject" | "keywords" | "creator">>): PdfDoc {
  const d = clone(doc);
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined || v === "") delete (d as unknown as Record<string, unknown>)[k];
    else (d as unknown as Record<string, unknown>)[k] = v;
  }
  return d;
}

// ── the form, as Prepare a form edits it in code ────────────────────────────────────────────────────────────────

/** Where the code declares a field: its page and its place among the page's marks. */
export function fieldMarkOf(doc: PdfDoc, name: string): { page: number; index: number; mark: PdfMark } | null {
  for (const [page, p] of doc.pages.entries()) {
    const index = (p.marks ?? []).findIndex((m) => m.type === "field" && m.name === name);
    if (index >= 0) return { page, index, mark: p.marks![index]! };
  }
  return null;
}

/** Rename a declared field; its `<fill>` follows it. */
export function renameFieldIn(doc: PdfDoc, from: string, to: string): PdfDoc {
  const at = fieldMarkOf(doc, from);
  if (!at) throw new Error(`the code declares no field named ${from}`);
  if (fieldMarkOf(doc, to)) throw new Error(`the code already declares a field named ${to}`);
  const d = updateMark(doc, at.page, at.index, { name: to });
  if (d.fill) d.fill = d.fill.map((f) => (f.name === from ? { ...f, name: to } : f));
  return d;
}

/** Move or resize one widget of a declared field: a radio group's rect in its rects, else the field's own rect. */
export function moveFieldIn(doc: PdfDoc, name: string, widget: number, rect: Rect): PdfDoc {
  const at = fieldMarkOf(doc, name);
  if (!at) throw new Error(`the code declares no field named ${name}`);
  if (at.mark.kind === "radio") {
    const rects = [...(at.mark.rects as Rect[])];
    if (!rects[widget]) throw new RangeError(`radio group ${name} has ${rects.length} button(s), not button ${widget}`);
    rects[widget] = rect;
    return updateMark(doc, at.page, at.index, { rects });
  }
  if (widget !== 0) throw new RangeError(`${name} has one box`);
  return updateMark(doc, at.page, at.index, { rect });
}

/** Add buttons to a declared radio group (the code holds a group on one page: one rect per option). */
export function addRadioOptionsIn(doc: PdfDoc, name: string, page: number, options: { value: string; rect: Rect }[]): PdfDoc {
  const at = fieldMarkOf(doc, name);
  if (!at || at.mark.kind !== "radio") throw new Error(`the code declares no radio group named ${name}`);
  if (at.page !== page) throw new Error(`radio group ${name} is on page ${at.page + 1}: in code a group's buttons are on one page`);
  return updateMark(doc, at.page, at.index, { options: [...(at.mark.options as string[]), ...options.map((o) => o.value)], rects: [...(at.mark.rects as Rect[]), ...options.map((o) => o.rect)] });
}

/** Set a declared field's properties; `undefined`, false and "" remove one (the code says only what is so). */
export function setFieldIn(doc: PdfDoc, name: string, props: { required?: boolean; readOnly?: boolean; tooltip?: string; default?: string | string[]; options?: string[]; multiline?: boolean; maxLength?: number }): PdfDoc {
  const at = fieldMarkOf(doc, name);
  if (!at) throw new Error(`the code declares no field named ${name}`);
  const patch: Partial<PdfMark> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    patch[k] = v === false || v === "" || v === 0 || (Array.isArray(v) && !v.length && k === "default") ? undefined : v;
  }
  return updateMark(doc, at.page, at.index, patch);
}

/** Put a page's field marks in this order (the tab order of the built page); other marks keep their places. */
export function orderFieldsIn(doc: PdfDoc, page: number, names: string[]): PdfDoc {
  const d = clone(doc);
  const p = d.pages[page];
  if (!p?.marks) return d;
  const slots = p.marks.map((m, i) => (m.type === "field" ? i : -1)).filter((i) => i >= 0);
  const fields = slots.map((i) => p.marks![i]!);
  const rank = (m: PdfMark) => {
    const i = names.indexOf(m.name as string);
    return i < 0 ? names.length : i;
  };
  const sorted = fields.map((m, i) => ({ m, i })).sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i).map((x) => x.m);
  slots.forEach((slot, i) => (p.marks![slot] = sorted[i]!));
  return d;
}
