/**
 * EVERY GESTURE, ON BOTH FORMS OF A PDF. The screens call one function per gesture; on a `.pdf` it runs the engine's
 * operation on the current version and writes the file (`apply`), on a `.pdf.tsx` it edits the declaration with
 * `code.ts`'s helpers and writes the code (`editCode`), which then builds again. So a highlight, a reply, a moved page
 * or a filled field lands in the code file live, as in every other kind (docs/formats.md § a PDF in code).
 *
 * What a declaration cannot say (a certificate signature, a password, compression, recognised text) is not here: the
 * app offers those on a `.pdf` only, or as an export of the built file.
 */
import type { AnnotationInfo, Bookmark, Pdf, Point, Rect, Rgb } from "../document.ts";
import { openPdf } from "../document.ts";
import { annotate, deleteAnnotations, reply as replyTo, updateAnnotation, type AnnotationSpec, type ReviewState } from "../annotate.ts";
import { deletePages, insertBlankPage, insertPagesFrom, movePages, rotatePages } from "../organize.ts";
import { addFields, addRadioOptions, fillForm, moveField, removeFields, renameField, setFieldProperties, setTabOrder, type FieldProperties, type FieldValue, type NewField, type TabOrder } from "../forms.ts";
import { placeSignature, type SignatureMark } from "../fillsign.ts";
import { redact, type RedactionMark, type RedactOptions, type RedactionReport } from "../redact.ts";
import { attachFile, removeAttachments, setMetadata, setOutline, type MetadataChange } from "../structure.ts";
import { addImage, addText, deleteObjects, editText, replaceImage, transformObjects, type ObjectMove, type TextEdit, type TextReport } from "../objects.ts";
import { addBates, removePagination, setHeaderFooter, type Bates, type HeaderFooter } from "../pagination.ts";
import type { Style } from "../unicode.ts";
import {
  PAGE_SIZES,
  addMark,
  addRadioOptionsIn,
  addReply,
  insertPagesIn,
  orderFieldsIn,
  moveFieldIn,
  renameFieldIn,
  setFieldIn,
  markOfSpec,
  movePagesIn,
  removeMark,
  removePagesIn,
  rotatePagesIn,
  setBookmarksIn,
  setFill,
  setMetaIn,
  setBandIn,
  setBatesIn,
  updateMark,
  type PdfBookmark,
  type PdfDoc,
  type PdfMark,
  type PdfPage,
} from "../code.ts";
import type { PdfDocumentState } from "./usePdfDocument.ts";

export interface Edits {
  /** A `.pdf.tsx`: what a declaration says is all a gesture may change. */
  code: boolean;
  /** A picture or an attachment can be placed: on a `.pdf`, or beside the code (its file is written there and named). */
  files: boolean;
  annotate(page: number, spec: AnnotationSpec, label: string): Promise<void>;
  reply(id: string, text: string, author?: string): Promise<void>;
  /** Whether a comment holds a thread of replies (in code, a note's: `<reply>` is a note's child). */
  threads(id: string): boolean;
  /** Set a thread's review state (resolve is "Completed"): a reply that says the state. */
  review(id: string, state: ReviewState, author?: string): Promise<void>;
  remove(ids: string[], label: string): Promise<void>;
  setText(a: AnnotationInfo, text: string): Promise<void>;
  setColor(a: AnnotationInfo, color: Rgb): Promise<void>;
  move(a: AnnotationInfo, dx: number, dy: number): Promise<void>;
  movePages(pages: number[], to: number): Promise<void>;
  rotatePages(pages: number[], by: number): Promise<void>;
  deletePages(pages: number[]): Promise<void>;
  insertBlank(at: number, size: [number, number]): Promise<void>;
  /** Pages of another file (`ref`: its path from this document's folder), all of them or `pages` (0-based). */
  insertFrom(at: number, ref: string, bytes: Uint8Array, pages?: number[]): Promise<void>;
  fill(name: string, value: FieldValue): Promise<void>;
  addFields(fields: NewField[]): Promise<void>;
  removeFields(names: string[], fields: { name: string; page: number; rect: Rect }[]): Promise<void>;
  /** More buttons for a radio group the form has. */
  addRadioOptions(name: string, options: { value: string; page: number; rect: Rect }[]): Promise<void>;
  /** Move or resize a field's widget (a radio group's is one button) to `rect` on its page. */
  moveField(name: string, widget: number, rect: Rect): Promise<void>;
  renameField(from: string, to: string): Promise<void>;
  setField(name: string, props: FieldProperties): Promise<void>;
  /** A page's tab order: a rule, or the fields in order. In code, the order of the page's field marks. */
  tabOrder(page: number, order: TabOrder | string[]): Promise<void>;
  /** Attach a file (in code: written beside the code and named by `<attach src>`). */
  attach(name: string, bytes: Uint8Array): Promise<void>;
  removeAttachment(name: string): Promise<void>;
  sign(page: number, rect: Rect, mark: SignatureMark, author?: string): Promise<void>;
  redact(marks: RedactionMark[], opts: RedactOptions): Promise<RedactionReport | null>;
  outline(bookmarks: Bookmark[]): Promise<void>;
  metadata(meta: MetadataChange): Promise<void>;
  /** The page's own text and images (a `.pdf`; a declaration names pages, not their content). */
  content: {
    editText(page: number, id: string, change: TextEdit): Promise<TextReport | null>;
    move(page: number, moves: ObjectMove[]): Promise<void>;
    remove(page: number, ids: string[]): Promise<void>;
    replaceImage(page: number, id: string, image: { bytes: Uint8Array; type: "png" | "jpeg" }): Promise<void>;
    addText(page: number, rect: Rect, text: string, style: Style & { size?: number; color?: Rgb }): Promise<void>;
    addImage(page: number, rect: Rect, image: { bytes: Uint8Array; type: "png" | "jpeg" }): Promise<void>;
  } | null;
  /** Set the header and footer (null: remove them): `<header>` and `<footer>` in code. */
  headerFooter(spec: HeaderFooter | null): Promise<void>;
  /** Number the pages (null: remove the numbers): `<bates>` in code. */
  bates(spec: Bates | null): Promise<void>;
}

/** Engine bookmarks (0-based pages) as the code says them (1-based). */
export function toCodeBookmarks(bs: Bookmark[]): PdfBookmark[] {
  return bs.map((b) => ({
    title: b.title,
    ...(b.page !== null ? { page: b.page + 1 } : {}),
    ...(typeof b.top === "number" ? { top: Math.round(b.top) } : {}),
    ...(b.open ? { open: true } : {}),
    ...(b.bold ? { bold: true } : {}),
    ...(b.italic ? { italic: true } : {}),
    ...(b.color ? { color: b.color } : {}),
    ...(b.url ? { url: b.url } : {}),
    ...(b.children.length ? { children: toCodeBookmarks(b.children) } : {}),
  }));
}

/** A declared mark moved by (dx, dy) points. */
function moved(m: PdfMark, dx: number, dy: number): Partial<PdfMark> {
  const pt = (p: unknown) => [(p as Point)[0] + dx, (p as Point)[1] + dy];
  const rect = (r: unknown) => {
    const [x0, y0, x1, y1] = r as Rect;
    return [x0 + dx, y0 + dy, x1 + dx, y1 + dy];
  };
  const xy = (a: unknown) => (a as number[]).map((v, i) => v + (i % 2 ? dy : dx));
  const out: Partial<PdfMark> = {};
  if (Array.isArray(m.rect)) out.rect = rect(m.rect);
  if (Array.isArray(m.at)) out.at = pt(m.at);
  if (Array.isArray(m.rects)) out.rects = (m.rects as Rect[]).map(rect);
  if (Array.isArray(m.from)) out.from = pt(m.from);
  if (Array.isArray(m.to)) out.to = pt(m.to);
  if (Array.isArray(m.points)) out.points = xy(m.points);
  // A signature's strokes are in its rect's own space; an ink mark's are page space.
  if (Array.isArray(m.strokes) && m.type === "ink") out.strokes = (m.strokes as number[][]).map(xy);
  return out;
}

/** The named blank size closest to `size` (the code says "a4"), or its points. */
function blankPage([w, h]: [number, number]): PdfPage {
  for (const [name, [pw, ph]] of Object.entries(PAGE_SIZES)) if (Math.abs(pw - w) < 1 && Math.abs(ph - h) < 1) return { size: name };
  return { width: Math.round(w), height: Math.round(h) };
}

function fieldMark(f: NewField): { page: number; mark: PdfMark } {
  const base: PdfMark = { type: "field", kind: f.type, name: f.name };
  if (f.type === "radio") return { page: f.options[0]!.page, mark: { ...base, rects: f.options.map((o) => o.rect), options: f.options.map((o) => o.value), ...(f.value ? { value: f.value } : {}), ...(f.required ? { required: true } : {}) } };
  const rest: Record<string, unknown> = { rect: f.rect };
  if (f.type === "text") Object.assign(rest, f.multiline ? { multiline: true } : {}, f.value ? { value: f.value } : {});
  if (f.type === "checkbox" && f.checked) rest.checked = true;
  if (f.type === "dropdown" || f.type === "list") Object.assign(rest, { options: f.options });
  if ("required" in f && f.required) rest.required = true;
  if (f.readOnly) rest.readOnly = true;
  if (f.tooltip) rest.tooltip = f.tooltip;
  if ("default" in f && f.default) rest.default = f.default;
  return { page: f.page, mark: { ...base, ...rest } };
}

/** Where a gesture writes a file the code names (a picture, an attachment), beside the code file. */
export interface SiblingFiles {
  write(path: string, bytes: Uint8Array, type: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

/** A free name beside the code: "Contract signature.png", then "Contract signature 2.png" … */
async function freeName(files: SiblingFiles, stem: string, ext: string): Promise<string> {
  for (let i = 1; ; i++) {
    const name = `${stem}${i > 1 ? ` ${i}` : ""}.${ext}`;
    if (!(await files.exists(name))) return name;
  }
}

/** Numbers to a tenth of a point: what a person reads in the code (a pointer is not finer than that). */
function tidy<T>(v: T): T {
  if (typeof v === "number") return (Math.round(v * 10) / 10) as T;
  if (Array.isArray(v)) return v.map(tidy) as T;
  if (v && typeof v === "object" && !(v instanceof Uint8Array)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)])) as T;
  return v;
}

export function editsOf(doc: PdfDocumentState, files?: SiblingFiles, stem = "Document"): Edits {
  const code = doc.isCode;
  /** Write a picture or an attachment beside the code; → its ref (a path from the code's folder). */
  const beside = async (bytes: Uint8Array, base: string, ext: string, type: string) => {
    if (!files) throw new Error("this place cannot write a file beside the code, so the code cannot name a picture or an attachment here");
    const name = await freeName(files, base, ext);
    await files.write(name, bytes, type);
    return name;
  };
  const now = (): PdfDoc => {
    if (!doc.codeDoc) throw new Error("the code declares no document yet");
    return doc.codeDoc;
  };
  const write = async (next: PdfDoc) => {
    await doc.editCode(next);
  };
  const run = async (label: string, op: (pdf: Pdf) => Promise<Pdf | { pdf: Pdf }>) => {
    await doc.apply(label, op);
  };
  const markOf = (id: string) => {
    const m = doc.markOf(id);
    if (!m) throw new Error(`${id} is not a mark the code declares`);
    return m;
  };

  return {
    code,
    files: !code || !!files,
    async annotate(page, spec, label) {
      if (code) {
        const image = spec.type === "stamp" && spec.image ? await beside(spec.image.bytes, `${stem} ${(spec.label ?? spec.name ?? "image").toLowerCase()}`, spec.image.type === "png" ? "png" : "jpg", `image/${spec.image.type}`) : undefined;
        const { image: _bytes, ...rest } = spec as AnnotationSpec & { image?: unknown };
        return write(addMark(now(), page, tidy(markOfSpec((spec.type === "stamp" ? rest : spec) as AnnotationSpec, image ? { image } : {}))));
      }
      await run(label, (pdf) => annotate(pdf, page, spec));
    },
    async reply(id, text, author) {
      if (code) {
        const m = markOf(id);
        return write(addReply(now(), m.page, m.index, { text, ...(author ? { author } : {}) }));
      }
      await run("Reply", (pdf) => replyTo(pdf, id, text, author ? { author } : {}));
    },
    threads(id) {
      if (!code) return true;
      const m = doc.markOf(id);
      return !!m && doc.codeDoc?.pages[m.page]?.marks?.[m.index]?.type === "note";
    },
    async review(id, state, author) {
      // The reply's text is what a viewer that reads no review state shows.
      const text = state === "Completed" ? "Resolved" : state === "None" ? "Reopened" : state;
      if (code) {
        const m = markOf(id);
        return write(addReply(now(), m.page, m.index, { text, state, ...(author ? { author } : {}) }));
      }
      await run(state === "Completed" ? "Resolve" : "Review", (pdf) => replyTo(pdf, id, text, { state, ...(author ? { author } : {}) }));
    },
    async remove(ids, label) {
      if (code) {
        // Later marks first, so the earlier indexes stay right.
        const marks = ids.map((id) => doc.markOf(id)).filter((m): m is { page: number; index: number } => !!m).sort((a, b) => b.page - a.page || b.index - a.index);
        let d = now();
        for (const m of marks) d = removeMark(d, m.page, m.index);
        return write(d);
      }
      await run(label, (pdf) => deleteAnnotations(pdf, ids));
    },
    async setText(a, text) {
      if (code) {
        const m = markOf(a.id);
        return write(updateMark(now(), m.page, m.index, { text }));
      }
      await run("Edit comment", (pdf) => updateAnnotation(pdf, a.id, { contents: text }));
    },
    async setColor(a, color) {
      if (code) {
        const m = markOf(a.id);
        return write(updateMark(now(), m.page, m.index, { color }));
      }
      await run("Colour", (pdf) => updateAnnotation(pdf, a.id, { color }));
    },
    async move(a, dx, dy) {
      if (code) {
        const m = markOf(a.id);
        const mark = now().pages[m.page]?.marks?.[m.index];
        if (!mark) return;
        return write(updateMark(now(), m.page, m.index, tidy(moved(mark, dx, dy))));
      }
      const [x0, y0, x1, y1] = a.rect;
      await run("Move comment", (pdf) => updateAnnotation(pdf, a.id, { rect: [x0 + dx, y0 + dy, x1 + dx, y1 + dy] }));
    },
    async movePages(pages, to) {
      if (code) return write(movePagesIn(now(), pages, to));
      await run("Move pages", (pdf) => movePages(pdf, pages, to));
    },
    async rotatePages(pages, by) {
      if (code) return write(rotatePagesIn(now(), pages, by));
      await run(by > 0 ? "Rotate pages clockwise" : "Rotate pages counterclockwise", (pdf) => rotatePages(pdf, pages, by));
    },
    async deletePages(pages) {
      if (code) return write(removePagesIn(now(), pages));
      await run("Delete pages", (pdf) => deletePages(pdf, pages));
    },
    async insertBlank(at, size) {
      if (code) return write(insertPagesIn(now(), at, [blankPage(size)]));
      await run("Insert blank page", (pdf) => insertBlankPage(pdf, at, size));
    },
    async insertFrom(at, ref, bytes, pages) {
      const other = await openPdf(bytes);
      const which = pages ?? [...Array(other.pageCount).keys()];
      try {
        if (code) return await write(insertPagesIn(now(), at, which.map((n) => ({ src: ref, n: n + 1 }))));
        await run("Insert pages", (pdf) => insertPagesFrom(pdf, at, other, which));
      } finally {
        void other.close();
      }
    },
    async fill(name, value) {
      if (code) return write(setFill(now(), name, value));
      await run("Fill form", (pdf) => fillForm(pdf, { [name]: value }));
    },
    async addFields(fields) {
      if (code) {
        let d = now();
        for (const f of fields) {
          const { page, mark } = fieldMark(f);
          d = addMark(d, page, tidy(mark));
        }
        return write(d);
      }
      await run("Add form field", (pdf) => addFields(pdf, fields));
    },
    async removeFields(names) {
      if (code) {
        let d = now();
        // The field marks, last first.
        const found: { page: number; index: number }[] = [];
        d.pages.forEach((p, page) => p.marks?.forEach((m, index) => m.type === "field" && names.includes(m.name as string) && found.push({ page, index })));
        for (const m of found.sort((a, b) => b.page - a.page || b.index - a.index)) d = removeMark(d, m.page, m.index);
        return write(d);
      }
      await run("Remove form field", (pdf) => removeFields(pdf, names));
    },
    async addRadioOptions(name, options) {
      if (code) {
        const page = options[0]?.page ?? 0;
        return write(addRadioOptionsIn(now(), name, page, options.map((o) => ({ value: o.value, rect: tidy(o.rect) }))));
      }
      await run("Add radio button", (pdf) => addRadioOptions(pdf, name, options));
    },
    async moveField(name, widget, rect) {
      if (code) return write(moveFieldIn(now(), name, widget, tidy(rect)));
      await run("Move form field", (pdf) => moveField(pdf, name, widget, rect));
    },
    async renameField(from, to) {
      if (code) return write(renameFieldIn(now(), from, to.trim()));
      await run("Rename field", (pdf) => renameField(pdf, from, to));
    },
    async setField(name, props) {
      if (code) return write(setFieldIn(now(), name, props));
      await run("Field properties", (pdf) => setFieldProperties(pdf, name, props));
    },
    async tabOrder(page, order) {
      if (code) {
        if (!Array.isArray(order)) throw new Error("in code the tab order is the order of the page's fields");
        return write(orderFieldsIn(now(), page, order));
      }
      await run("Tab order", (pdf) => setTabOrder(pdf, page, order));
    },
    async attach(name, bytes) {
      if (code) {
        const ext = /\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1] ?? "bin";
        const src = await beside(bytes, name.replace(/\.[A-Za-z0-9]{1,8}$/, ""), ext, "application/octet-stream");
        const d = structuredClone(now());
        d.attachments = [...(d.attachments ?? []), { src, ...(src !== name ? { name } : {}) }];
        return write(d);
      }
      await run("Attach file", (pdf) => attachFile(pdf, { name, bytes }));
    },
    async removeAttachment(name) {
      if (code) {
        const d = structuredClone(now());
        d.attachments = (d.attachments ?? []).filter((a) => (a.name ?? a.src.split("/").pop()) !== name);
        if (!d.attachments.length) delete d.attachments;
        return write(d);
      }
      await run("Remove attachment", (pdf) => removeAttachments(pdf, [name]));
    },
    async sign(page, rect, mark, author) {
      if (code) {
        const m: PdfMark =
          mark.kind === "typed"
            ? { type: "signature", rect, typed: mark.text, ...(mark.style ? { style: mark.style } : {}) }
            : mark.kind === "image"
              ? { type: "signature", rect, image: await beside(mark.bytes, `${stem} signature`, mark.type === "png" ? "png" : "jpg", `image/${mark.type}`) }
              : { type: "signature", rect, strokes: mark.strokes };
        if (author) m.author = author;
        return write(addMark(now(), page, tidy(m)));
      }
      await run("Sign", (pdf) => placeSignature(pdf, page, rect, mark, author ? { author } : {}));
    },
    async redact(marks, opts) {
      if (code) {
        let d = now();
        for (const m of marks) d = addMark(d, m.page, { type: "redact", rect: tidy(m.rect), ...(opts.fill !== undefined ? { fill: opts.fill } : {}), ...(opts.overlayText ? { overlay: opts.overlayText } : {}) });
        await write(d);
        return null;
      }
      const r = await doc.apply("Redact", (pdf) => redact(pdf, marks, opts));
      return r?.report ?? null;
    },
    async outline(bookmarks) {
      if (code) return write(setBookmarksIn(now(), toCodeBookmarks(bookmarks)));
      await run("Bookmarks", (pdf) => setOutline(pdf, bookmarks));
    },
    content: code
      ? null
      : {
          async editText(page, id, change) {
            const r = await doc.apply("Edit text", (pdf) => editText(pdf, page, id, change));
            return r?.report ?? null;
          },
          move: (page, moves) => run("Move", (pdf) => transformObjects(pdf, page, moves)),
          remove: (page, ids) => run("Delete", (pdf) => deleteObjects(pdf, page, ids)),
          replaceImage: (page, id, image) => run("Replace image", (pdf) => replaceImage(pdf, page, id, image)),
          addText: (page, rect, text, style) => run("Add text", (pdf) => addText(pdf, page, rect, text, style)),
          addImage: (page, rect, image) => run("Add image", (pdf) => addImage(pdf, page, rect, image)),
        },
    async headerFooter(spec) {
      if (code) {
        let d = setBandIn(now(), "header", spec?.header ?? null);
        d = setBandIn(d, "footer", spec?.footer ?? null);
        return write(d);
      }
      await run(spec ? "Header & footer" : "Remove header & footer", (pdf) => (spec ? setHeaderFooter(pdf, spec) : removePagination(pdf, "header-footer")));
    },
    async bates(spec) {
      if (code) return write(setBatesIn(now(), spec));
      await run(spec ? "Bates numbering" : "Remove Bates numbers", async (pdf) => (spec ? (await addBates(pdf, spec)).pdf : removePagination(pdf, "bates")));
    },
    async metadata(meta) {
      if (code) {
        const { title, author, subject, keywords, creator } = meta;
        return write(setMetaIn(now(), { title, author, subject, keywords, creator }));
      }
      await run("Properties", (pdf) => setMetadata(pdf, meta));
    },
  };
}
