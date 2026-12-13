/**
 * HIDDEN INFORMATION (Acrobat's and printcraft's Remove Hidden Information): what a file carries that a reader of its
 * pages does not see, listed before anything is removed, then removed in one rewrite so no earlier revision keeps it.
 *
 *   metadata       the Info dictionary and the XMP packets (the document's and any page's or object's)
 *   attachments    embedded files and file attachment comments
 *   comments       comments and markups, with their pop-ups and replies
 *   formFields     the form: each field's appearance is drawn into its page, the field is gone
 *   hiddenText     text drawn invisibly (render mode 3 or 7: an OCR layer is such text), or wholly off the page
 *   hiddenLayers   the layers that are off when the file opens: their content, then the layers
 *   bookmarks      the outline
 *   actions        links, the open action, additional actions and document JavaScript
 *   privateData    other applications' private data (/PieceInfo)
 *
 * And the words a redaction removed, where the file repeats them elsewhere (`repeatsOf`, `removeRepeats`): a metadata
 * field, a bookmark, an attachment (the entries of a ZIP such as a .docx included), a script, a form value, an XFA
 * form's packet or a comment that holds them is removed (a bookmark's children take its place; a form field keeps its
 * place, empty; the XFA packet goes whole, as it cannot be rewritten here).
 */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import type { Bookmark, Pdf } from "./document.ts";
import { editPdf, loadForEdit, idOf, type EditOptions } from "./edit.ts";
import { parseContent, writeContent, type Operand, type Operation } from "./content.ts";
import { writeOutline } from "./structure.ts";
import { dropGroups, hiddenGroups, passLayerContent } from "./layers.ts";

export const HIDDEN_CATEGORIES = ["metadata", "attachments", "comments", "formFields", "hiddenText", "hiddenLayers", "bookmarks", "actions", "privateData"] as const;
export type HiddenCategory = (typeof HIDDEN_CATEGORIES)[number];

export interface HiddenFound {
  category: HiddenCategory;
  count: number;
  /** What a person checks before removing: "Title: Contract for Ada Lovelace", an attachment's name … (at most 20). */
  items: string[];
}

const NOT_COMMENTS = new Set(["Link", "Widget", "Popup", "FileAttachment", "Redact", "PrinterMark", "TrapNet", "Watermark"]);
const str = (o: PDFObject | undefined): string | undefined => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : undefined);
const nameOf = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : undefined);
const bytesOf = (s: PDFStream): Uint8Array => {
  try {
    return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
  } catch {
    return new Uint8Array(0);
  }
};
const latin1 = new TextDecoder("latin1");

/** A name tree's leaves: [key, value]. */
function nameTree(doc: PDFDocument, node: PDFObject | undefined, depth = 0): [string, PDFObject][] {
  const d = node instanceof PDFRef ? doc.context.lookup(node) : node;
  if (!(d instanceof PDFDict) || depth > 32) return [];
  const out: [string, PDFObject][] = [];
  const names = d.lookup(PDFName.of("Names"));
  if (names instanceof PDFArray) for (let i = 0; i + 1 < names.size(); i += 2) out.push([str(names.lookup(i)) ?? "", names.get(i + 1)]);
  const kids = d.lookup(PDFName.of("Kids"));
  if (kids instanceof PDFArray) for (const k of kids.asArray()) out.push(...nameTree(doc, k, depth + 1));
  return out;
}

/** Keep the leaves of a name tree that `keep` says, in each node. */
function pruneNameTree(doc: PDFDocument, node: PDFObject | undefined, keep: (key: string, value: PDFObject) => boolean, depth = 0): void {
  const d = node instanceof PDFRef ? doc.context.lookup(node) : node;
  if (!(d instanceof PDFDict) || depth > 32) return;
  const names = d.lookup(PDFName.of("Names"));
  if (names instanceof PDFArray) {
    const next: PDFObject[] = [];
    for (let i = 0; i + 1 < names.size(); i += 2) if (keep(str(names.lookup(i)) ?? "", names.get(i + 1))) next.push(names.get(i), names.get(i + 1));
    d.set(PDFName.of("Names"), doc.context.obj(next as never));
  }
  const kids = d.lookup(PDFName.of("Kids"));
  if (kids instanceof PDFArray) for (const k of kids.asArray()) pruneNameTree(doc, k, keep, depth + 1);
}

const namesDict = (doc: PDFDocument) => {
  const n = doc.catalog.lookup(PDFName.of("Names"));
  return n instanceof PDFDict ? n : undefined;
};

/** Every annotation of every page: its page index, dict and ref. */
function annotations(doc: PDFDocument): { page: number; dict: PDFDict; ref: PDFObject }[] {
  const out: { page: number; dict: PDFDict; ref: PDFObject }[] = [];
  doc.getPages().forEach((p, page) => {
    const annots = p.node.lookup(PDFName.of("Annots"));
    if (annots instanceof PDFArray)
      for (const a of annots.asArray()) {
        const d = doc.context.lookup(a);
        if (d instanceof PDFDict) out.push({ page, dict: d, ref: a });
      }
  });
  return out;
}

/** Each field dict of the form (terminal fields and their parents), once. */
function fieldDicts(doc: PDFDocument): PDFDict[] {
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  const out: PDFDict[] = [];
  const seen = new Set<PDFDict>();
  const visit = (o: PDFObject, depth: number) => {
    const d = o instanceof PDFRef ? doc.context.lookup(o) : o;
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 32) return;
    seen.add(d);
    out.push(d);
    const kids = d.lookup(PDFName.of("Kids"));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) visit(k, depth + 1);
  };
  const fields = acro instanceof PDFDict ? acro.lookup(PDFName.of("Fields")) : undefined;
  if (fields instanceof PDFArray) for (const f of fields.asArray()) visit(f, 0);
  return out;
}

/** The JavaScript of an action dictionary and the actions it chains (/Next). */
function scriptOf(doc: PDFDocument, a: PDFObject | undefined, depth = 0): string[] {
  const d = a instanceof PDFRef ? doc.context.lookup(a) : a;
  if (!(d instanceof PDFDict) || depth > 16) return [];
  const out: string[] = [];
  if (nameOf(d.lookup(PDFName.of("S"))) === "JavaScript") {
    const js = d.lookup(PDFName.of("JS"));
    out.push(js instanceof PDFStream ? latin1.decode(bytesOf(js)) : (str(js) ?? ""));
  }
  const next = d.lookup(PDFName.of("Next"));
  for (const n of next instanceof PDFArray ? next.asArray() : next ? [next] : []) out.push(...scriptOf(doc, n, depth + 1));
  return out;
}

type M = [number, number, number, number, number, number];
type Box = { x: number; y: number; width: number; height: number };
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const nums = (args: Operand[]) => args.map((a) => (a.t === "num" ? a.v : NaN));

/**
 * Whether a show operation's words lie wholly outside `box` (the page's crop box), judged from a box larger than any
 * glyphs can be: each byte one em wide (a two-byte code then two), one em above the baseline and one below, plus the
 * spacing and the TJ adjustments. So a word that may reach the page is never called hidden.
 */
function offPage(o: Operation, tm: M, ctm: M, st: { size: number; tc: number; tw: number; th: number; rise: number }, box: Box): boolean {
  const strs: Uint8Array[] = [];
  let adjust = 0;
  const visit = (a: Operand) => (a.t === "str" ? strs.push(a.v) : a.t === "arr" ? a.v.forEach((x) => (x.t === "str" ? strs.push(x.v) : x.t === "num" && (adjust += Math.abs(x.v)))) : undefined);
  o.args.forEach(visit);
  const n = strs.reduce((k, b) => k + b.length, 0);
  const em = Math.abs(st.size) || 1;
  const w = (n * em + n * (Math.abs(st.tc) + Math.abs(st.tw)) + (adjust / 1000) * em) * Math.max(1, Math.abs(st.th));
  const m = mul(tm, ctm);
  const pts = [[-em, -em + st.rise], [w + em, -em + st.rise], [-em, em + st.rise], [w + em, em + st.rise]].map(([x, y]) => [x! * m[0] + y! * m[2] + m[4], x! * m[1] + y! * m[3] + m[5]] as const);
  const [x0, y0, x1, y1] = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
  if (![x0, y0, x1, y1].every(Number.isFinite)) return false;
  return x1 < box.x || x0 > box.x + box.width || y1 < box.y || y0 > box.y + box.height;
}

/**
 * Text shown with render mode 3 or 7, per page (and the forms it draws), and text a page draws wholly outside its
 * crop box (in the page's own content, where where it lands is known): how many show operations.
 */
function hiddenTextPass(doc: PDFDocument, write: boolean): number {
  let total = 0;
  const seen = new Set<PDFObject>();
  const pass = (ops: Operation[], res: PDFDict | undefined, box?: Box): Operation[] | null => {
    let mode = 0;
    let ctm: M = [1, 0, 0, 1, 0, 0];
    let tm: M = [1, 0, 0, 1, 0, 0], tlm: M = [1, 0, 0, 1, 0, 0];
    // The text state: what a show draws with. `known`: the text matrix is where the last operator put it (a show moves
    // it by its words' width, which is not worked out here, so the next show's place is unknown until the next move).
    let st = { size: 0, tc: 0, tw: 0, th: 1, rise: 0, lead: 0 };
    let known = true;
    const stack: { mode: number; ctm: M; st: typeof st }[] = [];
    const out: Operation[] = [];
    let n = 0;
    const line = (tx: number, ty: number) => {
      tlm = mul([1, 0, 0, 1, tx, ty], tlm);
      tm = tlm;
      known = true;
    };
    for (const o of ops) {
      const a = nums(o.args);
      if (o.op === "q") stack.push({ mode, ctm, st: { ...st } });
      else if (o.op === "Q") ({ mode, ctm, st } = stack.pop() ?? { mode, ctm, st });
      else if (o.op === "cm" && a.length === 6 && a.every(Number.isFinite)) ctm = mul(a as M, ctm);
      else if (o.op === "Tr") mode = o.args[0]?.t === "num" ? o.args[0].v : mode;
      else if (o.op === "Tf") st.size = a[1] ?? st.size;
      else if (o.op === "Tc") st.tc = a[0] ?? st.tc;
      else if (o.op === "Tw") st.tw = a[0] ?? st.tw;
      else if (o.op === "Tz") st.th = (a[0] ?? 100) / 100;
      else if (o.op === "Ts") st.rise = a[0] ?? st.rise;
      else if (o.op === "TL") st.lead = a[0] ?? st.lead;
      else if (o.op === "BT") (tm = tlm = [1, 0, 0, 1, 0, 0]), (known = true);
      else if (o.op === "Tm" && a.length === 6 && a.every(Number.isFinite)) (tm = tlm = a as M), (known = true);
      else if (o.op === "Td" || o.op === "TD") {
        if (o.op === "TD") st.lead = -(a[1] ?? 0);
        line(a[0] ?? 0, a[1] ?? 0);
      } else if (o.op === "T*") line(0, -st.lead);
      if (o.op === "Tj" || o.op === "TJ" || o.op === "'" || o.op === '"') {
        if (o.op === '"') (st.tw = a[0] ?? st.tw), (st.tc = a[1] ?? st.tc);
        if (o.op === "'" || o.op === '"') line(0, -st.lead);
        const hidden = mode === 3 || mode === 7 || (!!box && known && offPage({ ...o, args: o.op === '"' ? o.args.slice(2) : o.args }, tm, ctm, st, box));
        known = false;
        if (hidden) {
          n++;
          // ' and " also move to the next line: that stays.
          if (o.op === '"') out.push({ op: "Tw", args: [o.args[0]!] }, { op: "Tc", args: [o.args[1]!] }, { op: "T*", args: [] });
          else if (o.op === "'") out.push({ op: "T*", args: [] });
          continue;
        }
      }
      out.push(o);
    }
    const xo = res?.lookup(PDFName.of("XObject"));
    if (xo instanceof PDFDict)
      for (const [, ref] of xo.entries()) {
        const x = doc.context.lookup(ref);
        if (!(x instanceof PDFStream) || seen.has(x) || nameOf(x.dict.lookup(PDFName.of("Subtype"))) !== "Form" || !(ref instanceof PDFRef)) continue;
        seen.add(x);
        const inner = pass(parseContent(bytesOf(x)), (x.dict.lookup(PDFName.of("Resources")) as PDFDict | undefined) ?? res);
        if (inner && write) {
          const dict = Object.fromEntries([...x.dict.entries()].filter(([k]) => !["Length", "Filter", "DecodeParms"].includes(k.decodeText())).map(([k, v]) => [k.decodeText(), v]));
          doc.context.assign(ref, doc.context.flateStream(writeContent(inner), dict as never));
        }
      }
    total += n;
    return n ? out : null;
  };
  for (const page of doc.getPages()) {
    const contents = page.node.lookup(PDFName.of("Contents"));
    const streams = contents instanceof PDFArray ? contents.asArray().map((c) => doc.context.lookup(c)) : contents ? [contents] : [];
    const parts = streams.filter((s): s is PDFStream => s instanceof PDFStream).map(bytesOf);
    const joined = new Uint8Array(parts.reduce((k, p) => k + p.length + 1, 0));
    let at = 0;
    for (const p of parts) {
      joined.set(p, at);
      joined[at + p.length] = 10;
      at += p.length + 1;
    }
    const crop = page.getCropBox();
    const next = pass(parseContent(joined), page.node.lookup(PDFName.of("Resources")) as PDFDict | undefined, { x: crop.x, y: crop.y, width: crop.width, height: crop.height });
    if (next && write) page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(writeContent(next))));
  }
  return total;
}

function outlineTitles(doc: PDFDocument): string[] {
  const out: string[] = [];
  const o = doc.catalog.lookup(PDFName.of("Outlines"));
  const walk = (first: PDFObject | undefined, depth: number) => {
    let cur = first;
    for (let guard = 0; cur && guard < 100_000 && depth < 64; guard++) {
      const d = cur instanceof PDFRef ? doc.context.lookup(cur) : cur;
      if (!(d instanceof PDFDict)) break;
      out.push(str(d.lookup(PDFName.of("Title"))) ?? "");
      walk(d.get(PDFName.of("First")), depth + 1);
      cur = d.get(PDFName.of("Next"));
    }
  };
  if (o instanceof PDFDict) walk(o.get(PDFName.of("First")), 0);
  return out;
}

/** The objects with /PieceInfo: the catalog, pages, and form XObjects. */
function pieceInfoHolders(doc: PDFDocument): PDFDict[] {
  const out: PDFDict[] = [];
  if (doc.catalog.has(PDFName.of("PieceInfo"))) out.push(doc.catalog);
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const d = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    if (d && d !== doc.catalog && d.has(PDFName.of("PieceInfo"))) out.push(d);
  }
  return out;
}

/** The streams that are XMP packets (/Type /Metadata), with whether each is the document's own. */
function metadataStreams(doc: PDFDocument): { ref: PDFRef; own: boolean }[] {
  const own = doc.catalog.get(PDFName.of("Metadata"));
  const out: { ref: PDFRef; own: boolean }[] = [];
  for (const [ref, obj] of doc.context.enumerateIndirectObjects())
    if (obj instanceof PDFStream && nameOf(obj.dict.lookup(PDFName.of("Type"))) === "Metadata") out.push({ ref, own: own instanceof PDFRef && own.objectNumber === ref.objectNumber });
  return out;
}

/** A PDF date ("D:20261006000000Z") as a person reads it; other text as it is. */
function readable(v: string): string {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(v);
  return m ? `${m[1]}-${m[2] ?? "01"}-${m[3] ?? "01"} ${m[4] ?? "00"}:${m[5] ?? "00"}` : v;
}

const INFO_KEYS = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate", "Trapped"];

/** What each category would remove. */
export async function scanHidden(pdf: Pdf): Promise<HiddenFound[]> {
  const doc = await loadForEdit(pdf, false);
  const found: HiddenFound[] = [];
  const add = (category: HiddenCategory, count: number, items: string[]) => found.push({ category, count, items: items.slice(0, 20) });

  const info = doc.context.lookup(doc.context.trailerInfo.Info as PDFObject | undefined);
  const infoItems: string[] = [];
  if (info instanceof PDFDict) for (const [k, v] of info.entries()) infoItems.push(`${k.decodeText()}: ${readable(str(v) ?? nameOf(v) ?? "")}`.trim());
  const xmp = metadataStreams(doc);
  add("metadata", infoItems.length + xmp.length, [...infoItems.sort((a, b) => INFO_KEYS.indexOf(a.split(":")[0]!) - INFO_KEYS.indexOf(b.split(":")[0]!)), ...xmp.map((x) => (x.own ? "XMP" : `XMP (${idOf(x.ref)})`))]);

  const files = nameTree(doc, namesDict(doc)?.get(PDFName.of("EmbeddedFiles")));
  const fileAnnots = annotations(doc).filter((a) => nameOf(a.dict.lookup(PDFName.of("Subtype"))) === "FileAttachment");
  add("attachments", files.length + fileAnnots.length, [...files.map(([k]) => k), ...fileAnnots.map((a) => str((a.dict.lookup(PDFName.of("FS")) as PDFDict | undefined)?.lookup?.(PDFName.of("UF"))) ?? str(a.dict.lookup(PDFName.of("Contents"))) ?? `page ${a.page + 1}`)]);

  const comments = annotations(doc).filter((a) => !NOT_COMMENTS.has(nameOf(a.dict.lookup(PDFName.of("Subtype"))) ?? ""));
  add("comments", comments.length, comments.map((a) => `${nameOf(a.dict.lookup(PDFName.of("Subtype")))}, page ${a.page + 1}${str(a.dict.lookup(PDFName.of("Contents"))) ? `: ${str(a.dict.lookup(PDFName.of("Contents")))!.slice(0, 60)}` : ""}`));

  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  const terminal = acro instanceof PDFDict ? doc.getForm().getFields() : [];
  add("formFields", terminal.length, terminal.map((f) => f.getName()));

  add("hiddenText", hiddenTextPass(doc, false), []);

  const off = hiddenGroups(doc);
  add("hiddenLayers", off.length, off.map((g) => str((doc.context.lookup(g) as PDFDict | undefined)?.lookup(PDFName.of("Name"))) ?? idOf(g)));

  const titles = outlineTitles(doc);
  add("bookmarks", titles.length, titles);

  const actions: string[] = [];
  if (doc.catalog.has(PDFName.of("OpenAction"))) actions.push("OpenAction");
  if (doc.catalog.has(PDFName.of("AA"))) actions.push("AA");
  for (const [k] of nameTree(doc, namesDict(doc)?.get(PDFName.of("JavaScript")))) actions.push(`JavaScript: ${k}`);
  doc.getPages().forEach((p, i) => p.node.has(PDFName.of("AA")) && actions.push(`page ${i + 1} AA`));
  for (const a of annotations(doc)) {
    const sub = nameOf(a.dict.lookup(PDFName.of("Subtype")));
    if (sub === "Link") actions.push(`Link, page ${a.page + 1}`);
    else if (a.dict.has(PDFName.of("A")) || a.dict.has(PDFName.of("AA"))) actions.push(`${sub}, page ${a.page + 1}`);
  }
  for (const f of fieldDicts(doc)) if (f.has(PDFName.of("AA")) && !f.has(PDFName.of("Subtype"))) actions.push(`field ${str(f.lookup(PDFName.of("T"))) ?? ""}`);
  add("actions", actions.length, actions);

  const pieces = pieceInfoHolders(doc);
  add("privateData", pieces.length, pieces.map((d) => [...((d.lookup(PDFName.of("PieceInfo")) as PDFDict | undefined)?.keys() ?? [])].map((k) => k.decodeText()).join(", ")));
  return found;
}

export type HiddenReport = Partial<Record<HiddenCategory, number>>;

/** Remove the chosen categories in one rewrite. */
export async function removeHidden(pdf: Pdf, categories: HiddenCategory[], opts: EditOptions = {}): Promise<{ pdf: Pdf; report: HiddenReport }> {
  const want = new Set(categories);
  const r = await editPdf(
    pdf,
    (doc) => {
      const report: HiddenReport = {};
      const count = (c: HiddenCategory, n: number) => (report[c] = (report[c] ?? 0) + n);
      // Comments first, so a removed comment's pop-up and replies go with it; then the rest.
      if (want.has("comments") || want.has("attachments") || want.has("actions")) {
        for (const p of doc.getPages()) {
          const annots = p.node.lookup(PDFName.of("Annots"));
          if (!(annots instanceof PDFArray)) continue;
          const dicts = annots.asArray().map((a) => ({ a, d: doc.context.lookup(a) }));
          const gone = new Set<PDFObject>();
          for (const { a, d } of dicts) {
            if (!(d instanceof PDFDict)) continue;
            const sub = nameOf(d.lookup(PDFName.of("Subtype"))) ?? "";
            if (want.has("comments") && !NOT_COMMENTS.has(sub)) (gone.add(a), count("comments", 1));
            else if (want.has("attachments") && sub === "FileAttachment") (gone.add(a), count("attachments", 1));
            else if (want.has("actions") && sub === "Link") (gone.add(a), count("actions", 1));
            else if (want.has("actions")) for (const k of ["A", "AA"]) if (d.has(PDFName.of(k))) (d.delete(PDFName.of(k)), count("actions", 1));
          }
          // A pop-up or a reply of a removed comment goes too.
          const refs = [...gone].filter((g): g is PDFRef => g instanceof PDFRef);
          const ofGone = (o: PDFObject | undefined) => o instanceof PDFRef && refs.some((g) => g.objectNumber === o.objectNumber);
          for (let changed = true; changed; ) {
            changed = false;
            for (const { a, d } of dicts)
              if (!gone.has(a) && d instanceof PDFDict && (ofGone(d.get(PDFName.of("Parent"))) || ofGone(d.get(PDFName.of("IRT"))))) {
                gone.add(a);
                if (a instanceof PDFRef) refs.push(a);
                changed = true;
              }
          }
          if (gone.size) p.node.set(PDFName.of("Annots"), doc.context.obj(dicts.filter(({ a }) => !gone.has(a)).map(({ a }) => a) as never));
        }
      }
      if (want.has("metadata")) {
        const info = doc.context.trailerInfo.Info;
        if (info) count("metadata", 1);
        delete (doc.context.trailerInfo as { Info?: unknown }).Info;
        for (const m of metadataStreams(doc)) {
          count("metadata", 1);
          doc.context.delete(m.ref);
        }
        doc.catalog.delete(PDFName.of("Metadata"));
        for (const [, obj] of doc.context.enumerateIndirectObjects()) {
          const d = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null;
          if (d?.has(PDFName.of("Metadata"))) d.delete(PDFName.of("Metadata"));
        }
      }
      if (want.has("attachments")) {
        const names = namesDict(doc);
        const files = nameTree(doc, names?.get(PDFName.of("EmbeddedFiles")));
        if (files.length) count("attachments", files.length);
        names?.delete(PDFName.of("EmbeddedFiles"));
        doc.catalog.delete(PDFName.of("AF"));
        for (const p of doc.getPages()) p.node.delete(PDFName.of("AF"));
      }
      if (want.has("formFields")) {
        const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
        if (acro instanceof PDFDict) {
          const form = doc.getForm();
          count("formFields", form.getFields().length);
          form.flatten({ updateFieldAppearances: false });
          doc.catalog.delete(PDFName.of("AcroForm"));
        }
      }
      if (want.has("hiddenText")) count("hiddenText", hiddenTextPass(doc, true));
      if (want.has("hiddenLayers")) {
        const off = hiddenGroups(doc);
        if (off.length) {
          passLayerContent(doc, off, { kind: "remove" });
          dropGroups(doc, off);
          count("hiddenLayers", off.length);
        }
      }
      if (want.has("bookmarks") && doc.catalog.has(PDFName.of("Outlines"))) {
        count("bookmarks", outlineTitles(doc).length);
        doc.catalog.delete(PDFName.of("Outlines"));
        if (nameOf(doc.catalog.lookup(PDFName.of("PageMode"))) === "UseOutlines") doc.catalog.delete(PDFName.of("PageMode"));
      }
      if (want.has("actions")) {
        for (const k of ["OpenAction", "AA"]) if (doc.catalog.has(PDFName.of(k))) (doc.catalog.delete(PDFName.of(k)), count("actions", 1));
        const names = namesDict(doc);
        const js = nameTree(doc, names?.get(PDFName.of("JavaScript")));
        if (js.length) (count("actions", js.length), names!.delete(PDFName.of("JavaScript")));
        for (const p of doc.getPages()) if (p.node.has(PDFName.of("AA"))) (p.node.delete(PDFName.of("AA")), count("actions", 1));
        for (const f of fieldDicts(doc)) if (f.has(PDFName.of("AA"))) (f.delete(PDFName.of("AA")), count("actions", 1));
      }
      if (want.has("privateData")) for (const d of pieceInfoHolders(doc)) (d.delete(PDFName.of("PieceInfo")), count("privateData", 1));
      return report;
    },
    { needs: "modifying", ...opts, mode: "rewrite", keepModified: want.has("metadata") || opts.keepModified },
  );
  return { pdf: r.pdf, report: r.result };
}

// ── the words a redaction removed, where the file repeats them ─────────────────────────────────────────────────

export type RepeatKind = "metadata" | "bookmarks" | "attachments" | "javascript" | "formValues" | "comments";
export interface Repeat {
  kind: RepeatKind;
  /** Where: "Title", a bookmark's title, an attachment's name, a field's name, "page 3". */
  where: string;
  /** The text that holds the words (cut to 120 characters). */
  text: string;
}

const holds = (s: string | undefined, phrases: string[]) => !!s && phrases.some((p) => s.toLowerCase().includes(p.toLowerCase()));
const cut = (s: string) => (s.length > 120 ? `${s.slice(0, 117)}…` : s);

/** The words of a phrase list worth looking for (a single letter or a space is not). */
const usable = (phrases: string[]) => [...new Set(phrases.map((p) => p.replace(/\s+/g, " ").trim()).filter((p) => p.length >= 3))];

/** A bookmark tree without the bookmarks whose titles hold the words (their children take their places). */
function prunedOutline(bs: Bookmark[], phrases: string[]): { tree: Bookmark[]; removed: number } {
  let removed = 0;
  const walk = (list: Bookmark[]): Bookmark[] =>
    list.flatMap((b) => {
      const kids = walk(b.children);
      if (holds(b.title, phrases)) {
        removed++;
        return kids;
      }
      return [{ ...b, children: kids }];
    });
  return { tree: walk(bs), removed };
}

/** Where the file repeats any of `phrases` outside its pages' content. */
export async function repeatsOf(pdf: Pdf, phrases: string[]): Promise<Repeat[]> {
  const words = usable(phrases);
  if (!words.length) return [];
  const doc = await loadForEdit(pdf, false);
  const zipped = await zippedHolding(doc, words);
  const out: Repeat[] = [];
  const info = doc.context.lookup(doc.context.trailerInfo.Info as PDFObject | undefined);
  if (info instanceof PDFDict) for (const [k, v] of info.entries()) if (holds(str(v), words)) out.push({ kind: "metadata", where: k.decodeText(), text: cut(str(v)!) });
  for (const m of metadataStreams(doc)) {
    const x = doc.context.lookup(m.ref) as PDFStream;
    const xml = new TextDecoder().decode(bytesOf(x));
    if (holds(xml, words)) out.push({ kind: "metadata", where: "XMP", text: cut(words.find((w) => xml.toLowerCase().includes(w.toLowerCase()))!) });
  }
  for (const t of outlineTitles(doc)) if (holds(t, words)) out.push({ kind: "bookmarks", where: t, text: cut(t) });
  for (const [k, v] of nameTree(doc, namesDict(doc)?.get(PDFName.of("EmbeddedFiles")))) {
    if (attachmentHolds(doc, k, v, words, zipped)) out.push({ kind: "attachments", where: k, text: cut(k) });
  }
  for (const [k, v] of nameTree(doc, namesDict(doc)?.get(PDFName.of("JavaScript")))) for (const js of scriptOf(doc, v)) if (holds(js, words)) out.push({ kind: "javascript", where: k, text: cut(js) });
  for (const a of [doc.catalog.get(PDFName.of("OpenAction"))]) for (const js of scriptOf(doc, a)) if (holds(js, words)) out.push({ kind: "javascript", where: "OpenAction", text: cut(js) });
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (acro instanceof PDFDict)
    for (const f of doc.getForm().getFields()) {
      const v = f.acroField.dict.lookup(PDFName.of("V"));
      const values = v instanceof PDFArray ? v.asArray().map((x) => str(x) ?? "") : [str(v) ?? nameOf(v) ?? ""];
      if (values.some((x) => holds(x, words))) out.push({ kind: "formValues", where: f.getName(), text: cut(values.join(", ")) });
    }
  // An XFA form's packets hold the fields' values in its dataset: the packet goes whole (its dataset is not rewritten).
  for (const x of xfaText(doc)) if (holds(x, words)) out.push({ kind: "formValues", where: "XFA packet", text: cut(x) });
  for (const a of annotations(doc)) {
    const sub = nameOf(a.dict.lookup(PDFName.of("Subtype"))) ?? "";
    if (sub === "Widget" || sub === "Popup") continue;
    const texts = ["Contents", "T", "Subj", "RC"].map((k) => str(a.dict.lookup(PDFName.of(k)))).filter((x): x is string => !!x);
    const hit = texts.find((x) => holds(x, words));
    if (hit) out.push({ kind: "comments", where: `${sub}, page ${a.page + 1}`, text: cut(hit) });
    for (const js of [...scriptOf(doc, a.dict.get(PDFName.of("A")))]) if (holds(js, words)) out.push({ kind: "javascript", where: `${sub}, page ${a.page + 1}`, text: cut(js) });
  }
  return out;
}

/** An attachment's file stream, from its file specification. */
function attachedFile(doc: PDFDocument, spec: PDFObject): PDFStream | undefined {
  const d = spec instanceof PDFRef ? doc.context.lookup(spec) : spec;
  const ef = d instanceof PDFDict ? d.lookup(PDFName.of("EF")) : undefined;
  const file = ef instanceof PDFDict ? (ef.lookup(PDFName.of("UF")) ?? ef.lookup(PDFName.of("F"))) : undefined;
  return file instanceof PDFStream ? file : undefined;
}

function attachmentHolds(doc: PDFDocument, key: string, spec: PDFObject, words: string[], zipped: Set<string>): boolean {
  if (zipped.has(key)) return true;
  const d = spec instanceof PDFRef ? doc.context.lookup(spec) : spec;
  if (!(d instanceof PDFDict)) return holds(key, words);
  if ([key, str(d.lookup(PDFName.of("UF"))), str(d.lookup(PDFName.of("F"))), str(d.lookup(PDFName.of("Desc")))].some((x) => holds(x, words))) return true;
  const file = attachedFile(doc, spec);
  if (!file) return false;
  const bytes = bytesOf(file);
  // Text files in UTF-8 or Latin-1, and UTF-16; a ZIP's (a .docx's, an .xlsx's) text is read by `zippedHolding`.
  return holds(new TextDecoder().decode(bytes), words) || holds(latin1.decode(bytes), words) || holds(new TextDecoder("utf-16le").decode(bytes), words);
}

/** The parts of a ZIP read for words: an Office file's XML and the text files any archive carries. */
const TEXT_PART = /\.(xml|rels|txt|csv|tsv|json|html?|md|rtf|svg)$/i;
const ZIP_TEXT_LIMIT = 64 << 20;

/** The text parts of a ZIP (stored or deflated), each as UTF-8; [] when the bytes are not a ZIP this reads. */
export async function zipTexts(bytes: Uint8Array): Promise<string[]> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22 || v.getUint32(0, true) !== 0x04034b50) return [];
  // The end of central directory record: within the last 64 KiB (its comment) + 22 bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--)
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) return [];
  const count = v.getUint16(eocd + 10, true);
  let at = v.getUint32(eocd + 16, true);
  const out: string[] = [];
  let total = 0;
  for (let k = 0; k < count && at + 46 <= bytes.length && v.getUint32(at, true) === 0x02014b50; k++) {
    const method = v.getUint16(at + 10, true), size = v.getUint32(at + 20, true), full = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true), extraLen = v.getUint16(at + 30, true), commentLen = v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (!TEXT_PART.test(name) || (method !== 0 && method !== 8) || local + 30 > bytes.length || v.getUint32(local, true) !== 0x04034b50) continue;
    if ((total += full) > ZIP_TEXT_LIMIT) break;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    try {
      const data = method === 0 ? raw : new Uint8Array(await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
      out.push(new TextDecoder().decode(data));
    } catch {
      // A part that does not inflate is not read.
    }
  }
  return out;
}

/**
 * The attachments that are ZIPs (a .docx, an .xlsx, an .odt, a .zip) holding the words in a text part. In a word
 * processor's XML one phrase is often split over runs (`<w:t>Ada</w:t><w:t> Lovelace</w:t>`), so each part is also
 * read with its tags taken out.
 */
async function zippedHolding(doc: PDFDocument, words: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const [k, v] of nameTree(doc, namesDict(doc)?.get(PDFName.of("EmbeddedFiles")))) {
    const file = attachedFile(doc, v);
    if (!file) continue;
    for (const t of await zipTexts(bytesOf(file)))
      if (holds(t, words) || holds(t.replace(/<[^>]*>/g, ""), words)) {
        out.add(k);
        break;
      }
  }
  return out;
}

/** An XFA form's packets (name, stream pairs), whose template and dataset carry the form's fields and values. */
function xfaText(doc: PDFDocument): string[] {
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (!(acro instanceof PDFDict)) return [];
  const xfa = acro.lookup(PDFName.of("XFA"));
  const packets = xfa instanceof PDFArray ? Array.from({ length: xfa.size() }, (_, i) => xfa.lookup(i)).filter((_, i) => i % 2 === 1) : xfa ? [xfa] : [];
  return packets.filter((p): p is PDFStream | PDFString | PDFHexString => p instanceof PDFStream || p instanceof PDFString || p instanceof PDFHexString).map((p) => (p instanceof PDFStream ? new TextDecoder().decode(bytesOf(p)) : str(p)!));
}

/**
 * Remove what repeats the words (see `repeatsOf`), in one rewrite. Bookmarks are rewritten from `outline` (the
 * caller's read of the current outline) so a removed bookmark's children take its place.
 */
export async function removeRepeats(pdf: Pdf, phrases: string[], opts: EditOptions = {}): Promise<{ pdf: Pdf; removed: number }> {
  const words = usable(phrases);
  const outline = await pdf.outline();
  const pruned = prunedOutline(outline, words);
  const zipped = await zippedHolding(await loadForEdit(pdf, false), words);
  const r = await editPdf(
    pdf,
    (doc) => {
      let removed = 0;
      const info = doc.context.lookup(doc.context.trailerInfo.Info as PDFObject | undefined);
      if (info instanceof PDFDict) for (const [k, v] of [...info.entries()]) if (holds(str(v), words)) (info.delete(k), removed++);
      for (const m of metadataStreams(doc)) {
        const x = doc.context.lookup(m.ref) as PDFStream;
        if (!holds(new TextDecoder().decode(bytesOf(x)), words)) continue;
        // The XMP packet goes whole: the Info dictionary keeps the fields that do not hold the words.
        doc.context.delete(m.ref);
        if (m.own) doc.catalog.delete(PDFName.of("Metadata"));
        removed++;
      }
      if (pruned.removed) {
        writeOutline(doc, pruned.tree);
        removed += pruned.removed;
      }
      const names = namesDict(doc);
      if (names) {
        pruneNameTree(doc, names.get(PDFName.of("EmbeddedFiles")), (k, v) => (attachmentHolds(doc, k, v, words, zipped) ? (removed++, false) : true));
        pruneNameTree(doc, names.get(PDFName.of("JavaScript")), (_k, v) => (scriptOf(doc, v).some((js) => holds(js, words)) ? (removed++, false) : true));
      }
      if (scriptOf(doc, doc.catalog.get(PDFName.of("OpenAction"))).some((js) => holds(js, words))) (doc.catalog.delete(PDFName.of("OpenAction")), removed++);
      const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
      if (acro instanceof PDFDict) {
        // An XFA form's values are in its packets: they go whole (an edit keeps them as they were).
        if (xfaText(doc).some((x) => holds(x, words))) (acro.delete(PDFName.of("XFA")), removed++);
        for (const f of doc.getForm().getFields()) {
          const d = f.acroField.dict;
          for (const k of ["V", "DV"]) {
            const v = d.lookup(PDFName.of(k));
            const values = v instanceof PDFArray ? v.asArray().map((x) => str(x) ?? "") : [str(v) ?? ""];
            if (!values.some((x) => holds(x, words))) continue;
            d.delete(PDFName.of(k));
            removed++;
            // The widgets' appearance showed the value: it is drawn again empty (or by the viewer, NeedAppearances).
            for (const w of f.acroField.getWidgets()) w.dict.delete(PDFName.of("AP"));
            acro.set(PDFName.of("NeedAppearances"), doc.context.obj(true));
          }
        }
      }
      for (const p of doc.getPages()) {
        const annots = p.node.lookup(PDFName.of("Annots"));
        if (!(annots instanceof PDFArray)) continue;
        const list = annots.asArray().map((a) => ({ a, d: doc.context.lookup(a) }));
        const gone = new Set<number>();
        for (const { a, d } of list) {
          if (!(d instanceof PDFDict) || !(a instanceof PDFRef)) continue;
          const sub = nameOf(d.lookup(PDFName.of("Subtype"))) ?? "";
          if (sub === "Widget" || sub === "Popup") continue;
          if (["Contents", "T", "Subj", "RC"].some((k) => holds(str(d.lookup(PDFName.of(k))), words)) || scriptOf(doc, d.get(PDFName.of("A"))).some((js) => holds(js, words))) {
            gone.add(a.objectNumber);
            removed++;
          }
        }
        if (!gone.size) continue;
        // Pop-ups and replies of a removed comment go with it.
        for (let changed = true; changed; ) {
          changed = false;
          for (const { a, d } of list) {
            if (!(d instanceof PDFDict) || !(a instanceof PDFRef) || gone.has(a.objectNumber)) continue;
            const parent = d.get(PDFName.of("Parent")) ?? d.get(PDFName.of("IRT"));
            if (parent instanceof PDFRef && gone.has(parent.objectNumber)) (gone.add(a.objectNumber), (changed = true));
          }
        }
        p.node.set(PDFName.of("Annots"), doc.context.obj(list.filter(({ a }) => !(a instanceof PDFRef && gone.has(a.objectNumber))).map(({ a }) => a) as never));
      }
      return removed;
    },
    { needs: "modifying", ...opts, mode: "rewrite" },
  );
  return { pdf: r.pdf, removed: r.result };
}

