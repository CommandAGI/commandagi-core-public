/**
 * ORGANIZE PAGES: reorder, rotate, delete, insert a blank page, insert pages from another file, extract, split
 * (by ranges, every N pages, or top-level bookmarks) and combine files.
 *
 * Before the page tree is restructured, each page gets its inherited attributes (/Resources, /MediaBox, /CropBox,
 * /Rotate, ISO 32000-2 §7.7.3.4) as its own, then the tree is one flat /Pages node. Removing pages rewrites the
 * file, and every reference to a removed page elsewhere (a bookmark, a link, a named destination, a form field's
 * widget) is cut, so nothing of a removed page stays in the file.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, degrees, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { openPdf, type Bookmark, type Pdf } from "./document.ts";
import { edit, loadForEdit, collectGarbage, type EditOptions } from "./edit.ts";
import { writeOutline } from "./structure.ts";
import { requireRight } from "./protect.ts";

const INHERITABLE = ["Resources", "MediaBox", "CropBox", "Rotate"];

/** The page leaves in order, each with its inherited attributes made its own. */
export function pageRefs(doc: PDFDocument): PDFRef[] {
  const out: PDFRef[] = [];
  const visit = (ref: PDFRef, inherited: Map<string, PDFObject>) => {
    const node = doc.context.lookup(ref);
    if (!(node instanceof PDFDict)) return;
    const type = (node.lookup(PDFName.of("Type")) as PDFName | undefined)?.decodeText();
    const kids = node.lookup(PDFName.of("Kids"));
    if (type === "Pages" || (type !== "Page" && kids instanceof PDFArray)) {
      const next = new Map(inherited);
      for (const k of INHERITABLE) {
        const v = node.get(PDFName.of(k));
        if (v !== undefined) next.set(k, v);
      }
      if (kids instanceof PDFArray) for (const kid of kids.asArray()) if (kid instanceof PDFRef) visit(kid, next);
      return;
    }
    for (const [k, v] of inherited) if (node.get(PDFName.of(k)) === undefined) node.set(PDFName.of(k), v);
    out.push(ref);
  };
  visit(doc.catalog.get(PDFName.of("Pages")) as PDFRef, new Map());
  return out;
}

/** Make the page tree one flat node holding `refs`, in that order. */
export function setPages(doc: PDFDocument, refs: PDFRef[]): void {
  const rootRef = doc.catalog.get(PDFName.of("Pages")) as PDFRef;
  const root = doc.context.lookup(rootRef) as PDFDict;
  for (const k of INHERITABLE) root.delete(PDFName.of(k));
  root.set(PDFName.of("Kids"), doc.context.obj(refs));
  root.set(PDFName.of("Count"), PDFNumber.of(refs.length));
  for (const r of refs) (doc.context.lookup(r) as PDFDict).set(PDFName.of("Parent"), rootRef);
  // pdf-lib's own page list is read again from the tree.
  (doc as unknown as { pageCache: { invalidate(): void } }).pageCache.invalidate();
}

function checkIndices(indices: number[], count: number): void {
  for (const i of indices) if (!Number.isInteger(i) || i < 0 || i >= count) throw new RangeError(`page ${i + 1} is not in this document (it has ${count})`);
}

/** Put the pages in a new order: `order` lists every page once (0-based), in the order they are to be. */
export async function reorderPages(pdf: Pdf, order: number[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const refs = pageRefs(doc);
      checkIndices(order, refs.length);
      if (order.length !== refs.length || new Set(order).size !== refs.length) throw new Error(`a new order lists each of the ${refs.length} pages once`);
      setPages(doc, order.map((i) => refs[i]!));
    },
    { needs: "documentAssembly", ...opts },
  );
}

/** Move `pages` (0-based) so they stand, in their order, before the page now at `to` (pageCount: at the end). */
export async function movePages(pdf: Pdf, pages: number[], to: number, opts: EditOptions = {}): Promise<Pdf> {
  const count = pdf.pageCount;
  checkIndices(pages, count);
  const moving = [...new Set(pages)].sort((a, b) => a - b);
  const rest = [...Array(count).keys()].filter((i) => !moving.includes(i));
  const at = rest.filter((i) => i < to).length;
  return reorderPages(pdf, [...rest.slice(0, at), ...moving, ...rest.slice(at)], opts);
}

/** Turn pages by `by` degrees clockwise (a multiple of 90), added to their rotation. */
export async function rotatePages(pdf: Pdf, pages: number[], by: number, opts: EditOptions = {}): Promise<Pdf> {
  if (by % 90) throw new Error("pages turn by a multiple of 90 degrees");
  return edit(
    pdf,
    (doc) => {
      const refs = pageRefs(doc);
      checkIndices(pages, refs.length);
      for (const i of pages) {
        const node = doc.context.lookup(refs[i]!) as PDFDict;
        const now = (node.lookup(PDFName.of("Rotate")) as PDFNumber | undefined)?.asNumber() ?? 0;
        node.set(PDFName.of("Rotate"), PDFNumber.of((((now + by) % 360) + 360) % 360));
      }
    },
    { needs: "documentAssembly", ...opts },
  );
}

/** Replace every reference to `gone` objects outside them with null, and drop form fields whose widgets all went. */
function cutReferences(doc: PDFDocument, gone: Set<number>): void {
  const fix = (o: PDFObject | undefined, seen: Set<PDFObject>): void => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFDict || o instanceof PDFStream) {
      const d = o instanceof PDFStream ? o.dict : o;
      for (const [k, v] of d.entries()) {
        if (v instanceof PDFRef && gone.has(v.objectNumber)) {
          // A page's /Parent and an annotation's /P to a removed page: the reference goes; a widget's link to it too.
          d.set(k, PDFNull);
        } else fix(v instanceof PDFRef ? undefined : v, seen);
      }
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) {
        const v = o.get(i);
        if (v instanceof PDFRef && gone.has(v.objectNumber)) o.set(i, PDFNull);
        else fix(v instanceof PDFRef ? undefined : v, seen);
      }
    }
  };
  const seen = new Set<PDFObject>();
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) if (!gone.has(ref.objectNumber)) fix(obj, seen);
  // Arrays of refs that held a removed page or widget (Kids, Fields, Annots) lose the nulls.
  const compact = (a: PDFArray) => {
    for (let i = a.size() - 1; i >= 0; i--) if (a.get(i) === PDFNull) a.remove(i);
  };
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (acro instanceof PDFDict) {
    const prune = (arr: PDFArray) => {
      compact(arr);
      for (let i = arr.size() - 1; i >= 0; i--) {
        const r = arr.get(i);
        const f = r instanceof PDFRef ? doc.context.lookup(r) : undefined;
        const kids = f instanceof PDFDict ? f.lookup(PDFName.of("Kids")) : undefined;
        if (kids instanceof PDFArray) {
          const had = kids.size();
          prune(kids);
          if (had && !kids.size()) arr.remove(i);
        }
      }
    };
    const fields = acro.lookup(PDFName.of("Fields"));
    if (fields instanceof PDFArray) prune(fields);
  }
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict) {
      for (const key of ["Annots", "Kids"]) {
        const a = obj.lookup(PDFName.of(key));
        if (a instanceof PDFArray) compact(a);
      }
    }
  }
}

/** Remove pages and everything that only they held. A rewrite. */
export function removePagesFrom(doc: PDFDocument, pages: number[]): void {
  const refs = pageRefs(doc);
  checkIndices(pages, refs.length);
  if (new Set(pages).size >= refs.length) throw new Error("a document keeps at least one page");
  const drop = new Set(pages);
  const gone = new Set<number>();
  for (const [i, r] of refs.entries()) {
    if (!drop.has(i)) continue;
    gone.add(r.objectNumber);
    const annots = (doc.context.lookup(r) as PDFDict).lookup(PDFName.of("Annots"));
    if (annots instanceof PDFArray) for (const a of annots.asArray()) if (a instanceof PDFRef) gone.add(a.objectNumber);
  }
  setPages(doc, refs.filter((_, i) => !drop.has(i)));
  cutReferences(doc, gone);
  for (const n of gone) doc.context.delete(PDFRef.of(n));
  collectGarbage(doc);
}

export async function deletePages(pdf: Pdf, pages: number[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(pdf, (doc) => removePagesFrom(doc, pages), { needs: "documentAssembly", ...opts, mode: "rewrite" });
}

/** Insert a blank page before `at` (pageCount: at the end), `size` in points (default: the size of the page before it). */
export async function insertBlankPage(pdf: Pdf, at: number, size?: [number, number], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const refs = pageRefs(doc);
      if (at < 0 || at > refs.length) throw new RangeError(`a page goes before page 1 to ${refs.length + 1}`);
      const near = doc.getPages()[Math.max(0, Math.min(at, refs.length) - 1)];
      const page = doc.addPage(size ?? (near ? [near.getWidth(), near.getHeight()] : [612, 792]));
      setPages(doc, [...refs.slice(0, at), page.ref, ...refs.slice(at)]);
    },
    { needs: "documentAssembly", ...opts },
  );
}

/** Copy pages of `source` into `doc` (its form fields join this document's form). Returns their refs. */
export async function copyPagesInto(doc: PDFDocument, source: PDFDocument, indices: number[]): Promise<PDFRef[]> {
  const copied = await doc.copyPages(source, indices);
  const refs = copied.map((p) => p.ref);
  // Widgets came with their pages; their fields join this document's AcroForm (same-named fields stay separate fields).
  const roots = new Set<PDFRef>();
  for (const p of copied) {
    const annots = p.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (const a of annots.asArray()) {
      if (!(a instanceof PDFRef)) continue;
      let d = doc.context.lookup(a), ref: PDFRef = a;
      if (!(d instanceof PDFDict) || (d.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() !== "Widget") continue;
      while (d instanceof PDFDict && d.get(PDFName.of("Parent")) instanceof PDFRef) {
        ref = d.get(PDFName.of("Parent")) as PDFRef;
        d = doc.context.lookup(ref);
      }
      roots.add(ref);
    }
  }
  if (roots.size) {
    let acro = doc.catalog.lookup(PDFName.of("AcroForm"));
    if (!(acro instanceof PDFDict)) {
      acro = doc.context.obj({ Fields: [] });
      doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(acro as PDFDict));
    }
    let fields = (acro as PDFDict).lookup(PDFName.of("Fields"));
    if (!(fields instanceof PDFArray)) (acro as PDFDict).set(PDFName.of("Fields"), (fields = doc.context.obj([])));
    for (const r of roots) (fields as PDFArray).push(r);
    const srcAcro = source.catalog.lookup(PDFName.of("AcroForm"));
    if (srcAcro instanceof PDFDict && !(acro as PDFDict).get(PDFName.of("DA")) && srcAcro.get(PDFName.of("DA"))) (acro as PDFDict).set(PDFName.of("DA"), srcAcro.get(PDFName.of("DA"))!);
  }
  return refs;
}

/** Insert pages of another file (all, or `pages` of it) before `at`. */
export async function insertPagesFrom(pdf: Pdf, at: number, other: Pdf, pages?: number[], opts: EditOptions = {}): Promise<Pdf> {
  await requireRight(other, "owner");
  const source = await loadForEdit(other, false);
  return edit(
    pdf,
    async (doc) => {
      const refs = pageRefs(doc);
      if (at < 0 || at > refs.length) throw new RangeError(`pages go before page 1 to ${refs.length + 1}`);
      const indices = pages ?? [...Array(other.pageCount).keys()];
      checkIndices(indices, other.pageCount);
      pageRefs(source);
      const added = await copyPagesInto(doc, source, indices);
      setPages(doc, [...refs.slice(0, at), ...added, ...refs.slice(at)]);
    },
    { needs: "documentAssembly", ...opts },
  );
}

/** A new file of `pages` (in that order) of this one, keeping its bookmarks, form, metadata and everything else they use. */
export async function extractPages(pdf: Pdf, pages: number[]): Promise<Pdf> {
  // An extract is a new file written without protection: from a protected file it needs the permissions password.
  await requireRight(pdf, "owner");
  checkIndices(pages, pdf.pageCount);
  const keep = [...new Set(pages)];
  const doc = await loadForEdit(pdf, false);
  const refs = pageRefs(doc);
  const drop = refs.map((_, i) => i).filter((i) => !keep.includes(i));
  if (drop.length) removePagesFrom(doc, drop);
  const after = pageRefs(doc);
  const order = keep.map((i) => i - drop.filter((d) => d < i).length);
  setPages(doc, order.map((i) => after[i]!));
  delete (doc.context.trailerInfo as { Encrypt?: unknown }).Encrypt;
  collectGarbage(doc);
  return openPdf(await doc.save({ useObjectStreams: true, updateFieldAppearances: false }));
}

/** Page ranges like "1-3, 5, 8-" (1-based, inclusive) as 0-based page lists. */
export function parseRanges(text: string, count: number): number[][] {
  return text.split(",").map((part) => {
    const m = /^\s*(\d*)\s*(?:(-)\s*(\d*))?\s*$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new Error(`"${part.trim()}" is not a page range (write 1-3, 5, 8-)`);
    const from = m[1] ? Number(m[1]) : 1, to = m[2] ? (m[3] ? Number(m[3]) : count) : from;
    if (from < 1 || to > count || from > to) throw new RangeError(`pages ${from}-${to} are not in this document (it has ${count})`);
    return [...Array(to - from + 1).keys()].map((i) => from - 1 + i);
  });
}

export type SplitBy = { ranges: string } | { every: number } | { bookmarks: true };

/** Split a PDF into new files, written beside it (the Split operation's parameters). */
export interface SplitParams {
  /** How the pages are grouped into files. @default "every" */
  by: "every" | "ranges" | "bookmarks";
  /** Pages in each file. @integer @minimum 1 @default 1 @showIf {"by": "every"} */
  every?: number;
  /** One file per range, 1-based: "1-3, 4-9". @default "" @showIf {"by": "ranges"} */
  ranges?: string;
}

/** The engine's SplitBy of the operation's parameters. */
export function splitByOf(p: SplitParams): SplitBy {
  if (p.by === "ranges") return { ranges: p.ranges ?? "" };
  if (p.by === "bookmarks") return { bookmarks: true };
  return { every: p.every ?? 1 };
}

/** Split into files: by ranges ("1-3, 4-9"), every N pages, or at each top-level bookmark. */
export async function splitPdf(pdf: Pdf, by: SplitBy): Promise<{ name: string; pages: number[]; pdf: Pdf }[]> {
  const count = pdf.pageCount;
  let groups: { name: string; pages: number[] }[];
  if ("ranges" in by) groups = parseRanges(by.ranges, count).map((p) => ({ name: `${p[0]! + 1}-${p[p.length - 1]! + 1}`, pages: p }));
  else if ("every" in by) {
    if (!Number.isInteger(by.every) || by.every < 1) throw new Error("split every N pages: N is a whole number from 1");
    groups = [];
    for (let i = 0; i < count; i += by.every) groups.push({ name: `${i + 1}-${Math.min(count, i + by.every)}`, pages: [...Array(Math.min(by.every, count - i)).keys()].map((k) => i + k) });
  } else {
    const marks = (await pdf.outline()).filter((b) => b.page !== null).sort((a, b) => a.page! - b.page!);
    if (!marks.length) throw new Error("the document has no bookmarks to split at");
    groups = [];
    if (marks[0]!.page! > 0) groups.push({ name: "front", pages: [...Array(marks[0]!.page!).keys()] });
    marks.forEach((m, i) => {
      const end = i + 1 < marks.length ? marks[i + 1]!.page! : count;
      if (end > m.page!) groups.push({ name: m.title, pages: [...Array(end - m.page!).keys()].map((k) => m.page! + k) });
    });
  }
  const out = [];
  for (const g of groups) out.push({ ...g, pdf: await extractPages(pdf, g.pages) });
  return out;
}

/**
 * One file of several, in order. The first file's catalog (metadata, form, viewer settings) is the base; the outline
 * is one bookmark per file (its `name`) holding that file's own bookmarks.
 */
export async function combinePdfs(files: { pdf: Pdf; name: string }[]): Promise<Pdf> {
  if (!files.length) throw new Error("combine needs at least one file");
  for (const f of files) await requireRight(f.pdf, "owner");
  const doc = await loadForEdit(files[0]!.pdf, false);
  const offsets: number[] = [0];
  let refs = pageRefs(doc);
  for (const f of files.slice(1)) {
    offsets.push(refs.length);
    const src = await loadForEdit(f.pdf, false);
    pageRefs(src);
    const added = await copyPagesInto(doc, src, [...Array(f.pdf.pageCount).keys()]);
    refs = [...refs, ...added];
  }
  setPages(doc, refs);
  const shift = (bs: Bookmark[], by: number): Bookmark[] => bs.map((b) => ({ ...b, page: b.page === null ? null : b.page + by, children: shift(b.children, by) }));
  const outline: Bookmark[] = [];
  for (const [i, f] of files.entries()) outline.push({ title: f.name, page: offsets[i]!, children: shift(await f.pdf.outline(), offsets[i]!) });
  writeOutline(doc, outline);
  delete (doc.context.trailerInfo as { Encrypt?: unknown }).Encrypt;
  collectGarbage(doc);
  return openPdf(await doc.save({ useObjectStreams: true, updateFieldAppearances: false }));
}

/** Create a PDF: blank pages, or one page per picture. It is written beside the document and opened. */
export interface CreateParams {
  /** What the new PDF is made from. @default "blank" */
  from: "blank" | "images";
  /** The size of a blank page. @default "letter" @showIf {"from": "blank"} */
  size?: "letter" | "a4";
  /** How many blank pages. @integer @minimum 1 @maximum 500 @default 1 @showIf {"from": "blank"} */
  count?: number;
  /** The pictures (PNG or JPEG), one page each, in this order. @pick image @showIf {"from": "images"} */
  images?: string[];
  /** The new file's name. Empty: "Untitled.pdf". @default "" */
  name: string;
}

const PAGE_SIZES = { letter: [612, 792], a4: [595.28, 841.89] } as const;

/** The bytes of a new PDF: `count` blank pages, or each picture on a page of its own size at 150 dpi, as a scan is. */
export async function createPdf(p: Pick<CreateParams, "from" | "size" | "count">, images: { name: string; bytes: Uint8Array }[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (p.from === "blank") for (let i = 0; i < Math.max(1, p.count ?? 1); i++) doc.addPage([...PAGE_SIZES[p.size ?? "letter"]] as [number, number]);
  else {
    if (!images.length) throw new Error("a PDF from images needs at least one picture");
    for (const im of images) {
      const img = /\.png$/i.test(im.name) ? await doc.embedPng(im.bytes) : await doc.embedJpg(im.bytes);
      const w = (img.width * 72) / 150, h = (img.height * 72) / 150;
      doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
    }
  }
  return doc.save();
}

export { degrees, type PDFPage };
