/**
 * ONE VERSION OF A PDF, READ. `openPdf(bytes)` gives a `Pdf`: the bytes of one version and everything a person sees in
 * it (pages, text, outline, attachments, layers, metadata, labels, form fields, annotations, signatures), read through
 * pdf.js. A `Pdf` never changes: every edit (./edit.ts and the operation modules) takes one and gives a new one, so an
 * undo is the previous `Pdf` and a redo the next (./session.ts).
 *
 * Coordinates are PDF user space of the page, in points (1/72 inch): x right and y up from the lower-left corner of
 * the page's MediaBox, before the page's /Rotate. A rect is [x0, y0, x1, y1] with x0 < x1 and y0 < y1.
 */
import { openPdfJs, pdfjs, PasswordError, type PdfJsDocument, type PdfJsPage } from "./pdfjs.ts";

export { PasswordError };
export type Rect = [number, number, number, number];
export type Point = [number, number];
/** An RGB colour, each channel 0..1. */
export type Rgb = [number, number, number];

export interface PageInfo {
  /** 0-based. */
  index: number;
  /** The MediaBox's width and height in points, before rotation. */
  width: number;
  height: number;
  /** The MediaBox's lower-left corner (most files: 0, 0). */
  origin: Point;
  /** The page's /Rotate: 0, 90, 180 or 270, clockwise. */
  rotate: number;
  /** The page label ("iv", "A-3"), or the 1-based number when the file has none. */
  label: string;
}

export interface TextItem {
  str: string;
  /** The item's baseline start in page space, and its advance (width) and font height in points. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The text's direction in page space (radians, 0 = left to right). */
  angle: number;
  fontName: string;
  hasEOL: boolean;
}

export interface SearchHit {
  page: number;
  /** One rect per text item the match covers, in page space. */
  rects: Rect[];
  /** The text around the match. */
  context: string;
}

export interface Bookmark {
  title: string;
  /** The 0-based page it opens, or null (a link elsewhere, a named action). */
  page: number | null;
  /** Where on the page it points (the destination's top, when it says), in page space. */
  top?: number | null;
  children: Bookmark[];
  /** Shown open in a bookmarks panel. */
  open?: boolean;
  bold?: boolean;
  italic?: boolean;
  color?: Rgb;
  url?: string;
}

export interface Attachment {
  name: string;
  description?: string;
  bytes: Uint8Array;
}

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
}

export interface Metadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  created?: string;
  modified?: string;
  pdfVersion?: string;
  /** The file has an XMP packet (/Metadata). */
  xmp: boolean;
}

export type FieldType = "text" | "checkbox" | "radio" | "dropdown" | "list" | "button" | "signature";
export interface FieldInfo {
  name: string;
  type: FieldType;
  /** Text: the text; checkbox: true/false; radio and dropdown: the chosen option; list: the chosen options. */
  value: string | boolean | string[] | null;
  options?: string[];
  /** Each widget of the field: its page and rect; a radio button's or checkbox's own option (its on state). */
  widgets: { page: number; rect: Rect; option?: string }[];
  readOnly: boolean;
  required: boolean;
  multiline?: boolean;
  maxLength?: number;
  /** What a viewer shows on hover (/TU). */
  tooltip?: string;
  /** The value a reset of the form gives (/DV). */
  default?: string | string[];
}

export interface AnnotationInfo {
  /** The annotation's object ("12R"): how edits name it. */
  id: string;
  page: number;
  /** PDF subtype: Highlight, Underline, StrikeOut, Squiggly, Text, FreeText, Ink, Square, Circle, Line, Polygon, PolyLine, Stamp, Link, Widget … */
  subtype: string;
  rect: Rect;
  contents: string;
  author: string;
  modified: string | null;
  color: Rgb | null;
  /** The annotation this replies to (a sticky note's thread). */
  inReplyTo: string | null;
  /** A reply that sets its thread's review state (/State): "Completed" (resolved), "Accepted", "Rejected" … */
  state?: string;
  /** Highlight and the other text marks: the quads they cover, 8 numbers each. */
  quadPoints?: number[];
  /** Ink: the strokes, each [x, y, x, y …]. */
  inkLists?: number[][];
  /** Line: [x1, y1, x2, y2]. */
  line?: number[];
  /** Polygon and polyline: [x, y, x, y …]. */
  vertices?: number[];
  /** Stamp: its name (/Name), e.g. "Approved". */
  name?: string;
  /** Link: where it goes. */
  url?: string;
  dest?: number | null;
}

export interface SignatureInfo {
  field: string;
  page: number | null;
  rect: Rect | null;
  /** The field is filled (signed). An empty signature field is a place to sign. */
  signed: boolean;
  name?: string;
  reason?: string;
  location?: string;
  signedAt?: string;
  subFilter?: string;
}

/** Why a password opened the file: the open (user) password, the permissions (owner) password, or none needed. */
export type OpenedWith = "none" | "user" | "owner";

export interface OpenOptions {
  password?: string;
}

/**
 * One version of a PDF. Cheap to keep many: pdf.js parses lazily and a version is dropped with `close()` (the session
 * closes the ones it forgets).
 */
export class Pdf {
  readonly bytes: Uint8Array;
  readonly password: string | undefined;
  readonly js: PdfJsDocument;
  constructor(bytes: Uint8Array, js: PdfJsDocument, password: string | undefined) {
    this.bytes = bytes;
    this.js = js;
    this.password = password;
  }

  get pageCount(): number {
    return this.js.numPages;
  }

  /** The pdf.js page (0-based index): for a viewer's own canvas and text layer. */
  page(index: number): Promise<PdfJsPage> {
    if (!Number.isInteger(index) || index < 0 || index >= this.pageCount) throw new RangeError(`page ${index + 1} is not in this document (it has ${this.pageCount})`);
    return this.js.getPage(index + 1);
  }

  /** The file is encrypted (it has /Encrypt). */
  get encrypted(): boolean {
    return /\/Encrypt\s/.test(tail(this.bytes));
  }

  async pages(): Promise<PageInfo[]> {
    const labels = await this.js.getPageLabels();
    const out: PageInfo[] = [];
    for (let i = 0; i < this.pageCount; i++) {
      const p = await this.js.getPage(i + 1);
      const [x0, y0, x1, y1] = p.view as Rect;
      out.push({ index: i, width: x1 - x0, height: y1 - y0, origin: [x0, y0], rotate: ((p.rotate % 360) + 360) % 360, label: labels?.[i] ?? String(i + 1) });
    }
    return out;
  }

  /**
   * Draw a page into a canvas at `scale` (1 = 72 dpi). `rotate` adds a view rotation to the page's own. Annotations
   * are drawn with their appearances, form fields with their values. `layers` turns optional content groups on or
   * off by id. Returns the viewport (its `convertToViewportPoint` maps page space to canvas pixels).
   */
  async render(index: number, canvas: HTMLCanvasElement | OffscreenCanvas | { getContext(kind: "2d"): unknown; width: number; height: number }, opts: { scale?: number; rotate?: number; annotations?: boolean; layers?: Record<string, boolean>; background?: string } = {}) {
    const p = await this.page(index);
    const viewport = p.getViewport({ scale: opts.scale ?? 1, rotation: (p.rotate + (opts.rotate ?? 0)) % 360 });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    let optionalContentConfigPromise: Promise<unknown> | undefined;
    if (opts.layers) {
      const config = await this.js.getOptionalContentConfig();
      for (const [id, on] of Object.entries(opts.layers)) config.setVisibility(id, on);
      optionalContentConfigPromise = Promise.resolve(config);
    }
    await p.render({
      canvasContext: (canvas as HTMLCanvasElement).getContext("2d") as CanvasRenderingContext2D,
      canvas: canvas as HTMLCanvasElement,
      viewport,
      // ENABLE draws every annotation's appearance, form fields with their values included (ENABLE_FORMS leaves the
      // fields to an HTML layer, so a picture of a filled form would show it empty).
      annotationMode: opts.annotations === false ? pdfjs.AnnotationMode.DISABLE : pdfjs.AnnotationMode.ENABLE,
      ...(optionalContentConfigPromise ? { optionalContentConfigPromise: optionalContentConfigPromise as never } : {}),
      ...(opts.background ? { background: opts.background } : {}),
    }).promise;
    return viewport;
  }

  /** The page's text, each run with its place in page space. */
  async text(index: number): Promise<TextItem[]> {
    const p = await this.page(index);
    const content = await p.getTextContent();
    const out: TextItem[] = [];
    for (const it of content.items as { str?: string; transform: number[]; width: number; height: number; fontName: string; hasEOL: boolean }[]) {
      if (typeof it.str !== "string") continue;
      const [a, b, , , e, f] = it.transform as [number, number, number, number, number, number];
      out.push({ str: it.str, x: e, y: f, width: it.width, height: it.height || Math.hypot(a, b), angle: Math.atan2(b, a), fontName: it.fontName, hasEOL: it.hasEOL });
    }
    return out;
  }

  /** pdf.js's own text content of a page, for its TextLayer (a selectable, searchable layer over the canvas). */
  async textContent(index: number) {
    return (await this.page(index)).getTextContent({ includeMarkedContent: true });
  }

  /** The text of one page as lines (the reading order pdf.js gives). */
  async pageText(index: number): Promise<string> {
    return (await this.text(index)).map((t) => t.str + (t.hasEOL ? "\n" : "")).join("");
  }

  /**
   * Find `query` in every page (or `pages`). Whitespace in the query matches any run of whitespace; a match may span
   * text items. Each hit gives the rects of the items it covers, cut to the matched characters.
   */
  async search(query: string, opts: { caseSensitive?: boolean; wholeWord?: boolean; pages?: number[] } = {}): Promise<SearchHit[]> {
    const q = query.trim();
    if (!q) return [];
    const esc = q.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
    const re = new RegExp(opts.wholeWord ? `\\b${esc}\\b` : esc, opts.caseSensitive ? "g" : "gi");
    const hits: SearchHit[] = [];
    for (const page of opts.pages ?? [...Array(this.pageCount).keys()]) {
      const items = await this.text(page);
      let all = "";
      const spans: { item: TextItem; start: number; end: number }[] = [];
      for (const item of items) {
        spans.push({ item, start: all.length, end: all.length + item.str.length });
        all += item.str + (item.hasEOL ? "\n" : "");
      }
      for (const m of all.matchAll(re)) {
        const s = m.index ?? 0, e = s + m[0].length;
        const rects: Rect[] = [];
        for (const sp of spans) {
          if (sp.end <= s || sp.start >= e || !sp.item.str.length) continue;
          const a = Math.max(s, sp.start) - sp.start, b = Math.min(e, sp.end) - sp.start;
          const per = sp.item.width / sp.item.str.length;
          const { x, y, height, angle } = sp.item;
          const c = Math.cos(angle), si = Math.sin(angle);
          const x0 = x + c * per * a, y0 = y + si * per * a, x1 = x + c * per * b, y1 = y + si * per * b;
          const dx = -si * height, dy = c * height;
          const xs = [x0, x1, x0 + dx, x1 + dx], ys = [y0 - 0.2 * dy, y1 - 0.2 * dy, y0 + dy, y1 + dy];
          rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
        }
        hits.push({ page, rects, context: all.slice(Math.max(0, s - 40), Math.min(all.length, e + 40)).replace(/\s+/g, " ") });
      }
    }
    return hits;
  }

  async outline(): Promise<Bookmark[]> {
    const raw = (await this.js.getOutline()) ?? [];
    const visit = async (items: typeof raw): Promise<Bookmark[]> => {
      const out: Bookmark[] = [];
      for (const it of items) {
        const { page, top } = await this.destination(it.dest);
        const color = it.color && (it.color[0] || it.color[1] || it.color[2]) ? ([it.color[0]! / 255, it.color[1]! / 255, it.color[2]! / 255] as Rgb) : undefined;
        out.push({
          title: it.title,
          page,
          ...(top !== undefined ? { top } : {}),
          children: await visit(it.items ?? []),
          ...(typeof it.count === "number" && it.count > 0 ? { open: true } : {}),
          ...(it.bold ? { bold: true } : {}),
          ...(it.italic ? { italic: true } : {}),
          ...(color ? { color } : {}),
          ...(it.url ? { url: it.url } : {}),
        });
      }
      return out;
    };
    return visit(raw);
  }

  /** A destination (a name or an explicit array) as a 0-based page and the top it scrolls to. */
  async destination(dest: unknown): Promise<{ page: number | null; top?: number | null }> {
    try {
      const explicit = typeof dest === "string" ? await this.js.getDestination(dest) : (dest as unknown[] | null);
      if (!Array.isArray(explicit) || !explicit.length) return { page: null };
      const target = explicit[0];
      const page = typeof target === "number" ? target : await this.js.getPageIndex(target as never);
      const kind = (explicit[1] as { name?: string } | undefined)?.name;
      const top = kind === "XYZ" ? (explicit[3] as number | null) : kind === "FitH" || kind === "FitBH" ? (explicit[2] as number | null) : undefined;
      return { page, ...(top !== undefined ? { top } : {}) };
    } catch {
      return { page: null };
    }
  }

  async attachments(): Promise<Attachment[]> {
    const raw = (await this.js.getAttachments()) as Record<string, { filename: string; content: Uint8Array; description?: string }> | null;
    return Object.values(raw ?? {}).map((a) => ({ name: a.filename, bytes: a.content, ...(a.description ? { description: a.description } : {}) }));
  }

  async layers(): Promise<Layer[]> {
    const config = await this.js.getOptionalContentConfig();
    const out: Layer[] = [];
    // A group's own state (isVisible takes an /OC value: a group's ref or a membership dictionary, not a group).
    for (const [id, group] of config as unknown as Iterable<[string, { name: string; visible: boolean }]>) out.push({ id, name: group.name ?? id, visible: group.visible });
    return out;
  }

  async metadata(): Promise<Metadata> {
    const m = (await this.js.getMetadata()) as { info: Record<string, unknown>; metadata: unknown };
    const info = m.info ?? {};
    const s = (k: string) => (typeof info[k] === "string" && info[k] ? (info[k] as string) : undefined);
    const date = (k: string) => {
      const v = s(k);
      if (!v) return undefined;
      const d = pdfjs.PDFDateString.toDateObject(v);
      return d ? d.toISOString() : v;
    };
    const out: Metadata = { xmp: !!m.metadata };
    for (const [k, key] of [["Title", "title"], ["Author", "author"], ["Subject", "subject"], ["Keywords", "keywords"], ["Creator", "creator"], ["Producer", "producer"]] as const) {
      const v = s(k);
      if (v) out[key] = v;
    }
    const created = date("CreationDate"), modified = date("ModDate");
    if (created) out.created = created;
    if (modified) out.modified = modified;
    if (s("PDFFormatVersion")) out.pdfVersion = s("PDFFormatVersion");
    return out;
  }

  /** The page labels, one per page, or null when the file has none. */
  pageLabels(): Promise<string[] | null> {
    return this.js.getPageLabels();
  }

  /** The form's fields with their values (read with pdf-lib, which reads /Opt and /V as the form says them). */
  async fields(): Promise<FieldInfo[]> {
    const lib = await import("@cantoo/pdf-lib");
    const doc = await lib.PDFDocument.load(this.bytes, { updateMetadata: false, ...(this.password !== undefined ? { password: this.password } : { ignoreEncryption: true }) });
    if (!(doc.catalog.lookup(lib.PDFName.of("AcroForm")) instanceof lib.PDFDict)) return [];
    const pages = doc.getPages();
    const pageOf = (ref: unknown, widgetRef: unknown) => {
      const byP = pages.findIndex((p) => p.ref === ref || (ref instanceof lib.PDFRef && p.ref.objectNumber === ref.objectNumber));
      if (byP >= 0) return byP;
      return pages.findIndex((p) => {
        const annots = p.node.lookup(lib.PDFName.of("Annots"));
        return annots instanceof lib.PDFArray && annots.asArray().some((a) => a instanceof lib.PDFRef && widgetRef instanceof lib.PDFRef && a.objectNumber === widgetRef.objectNumber);
      });
    };
    return doc.getForm().getFields().map((f) => {
      let type: FieldType = "button";
      let value: FieldInfo["value"] = null;
      let options: string[] | undefined;
      if (f instanceof lib.PDFTextField) {
        type = "text";
        value = f.getText() ?? "";
      } else if (f instanceof lib.PDFCheckBox) {
        type = "checkbox";
        value = f.isChecked();
      } else if (f instanceof lib.PDFRadioGroup) {
        type = "radio";
        value = f.getSelected() ?? null;
        options = f.getOptions();
      } else if (f instanceof lib.PDFDropdown) {
        type = "dropdown";
        value = f.getSelected()[0] ?? "";
        options = f.getOptions();
      } else if (f instanceof lib.PDFOptionList) {
        type = "list";
        value = f.getSelected();
        options = f.getOptions();
      } else if (f instanceof lib.PDFSignature) type = "signature";
      const widgets = f.acroField.getWidgets().map((w, i) => {
        const r = w.getRectangle();
        // A radio group with /Opt names its buttons' states by index; the option is its /Opt entry.
        const on = type === "radio" ? options?.[i] : type === "checkbox" ? w.getOnValue()?.decodeText() : undefined;
        return { page: pageOf(w.P(), doc.context.getObjectRef(w.dict)), rect: [r.x, r.y, r.x + r.width, r.y + r.height] as Rect, ...(on ? { option: on } : {}) };
      });
      const text = f instanceof lib.PDFTextField ? f : null;
      const str = (o: unknown) => (o instanceof lib.PDFString || o instanceof lib.PDFHexString ? o.decodeText() : o instanceof lib.PDFName ? o.decodeText() : undefined);
      const tu = str(f.acroField.dict.lookup(lib.PDFName.of("TU")));
      const dvRaw = f.acroField.getInheritableAttribute(lib.PDFName.of("DV"));
      let dv = dvRaw instanceof lib.PDFArray ? dvRaw.asArray().map(str).filter((x): x is string => x !== undefined) : str(dvRaw);
      if (type === "radio" && typeof dv === "string") {
        const i = f.acroField.getWidgets().findIndex((w) => w.getOnValue()?.decodeText() === dv);
        dv = i >= 0 ? options?.[i] : undefined;
      }
      if (dv === "Off") dv = undefined;
      return {
        name: f.getName(),
        type,
        value,
        ...(options ? { options } : {}),
        widgets,
        readOnly: f.isReadOnly(),
        required: f.isRequired(),
        ...(text?.isMultiline() ? { multiline: true } : {}),
        ...(text?.getMaxLength() ? { maxLength: text.getMaxLength()! } : {}),
        ...(tu ? { tooltip: tu } : {}),
        ...(dv !== undefined && dv !== "" ? { default: dv } : {}),
      };
    });
  }

  /** The annotations of one page, or of every page. Widgets (form fields) are included with subtype "Widget". */
  async annotations(page?: number): Promise<AnnotationInfo[]> {
    const out: AnnotationInfo[] = [];
    for (const i of page === undefined ? [...Array(this.pageCount).keys()] : [page]) {
      const p = await this.page(i);
      for (const a of (await p.getAnnotations({ intent: "any" })) as Record<string, unknown>[]) {
        const color = a.color ? ([...(a.color as Uint8ClampedArray)].map((c) => c / 255) as Rgb) : null;
        const text = (o: unknown) => ((o as { str?: string } | undefined)?.str ?? "");
        const info: AnnotationInfo = {
          id: String(a.id),
          page: i,
          subtype: String(a.subtype),
          rect: a.rect as Rect,
          contents: text(a.contentsObj),
          author: text(a.titleObj),
          modified: (a.modificationDate as string | null) ?? null,
          color,
          inReplyTo: (a.inReplyTo as string | undefined) ?? null,
        };
        if (Array.isArray(a.quadPoints) || ArrayBuffer.isView(a.quadPoints)) info.quadPoints = [...(a.quadPoints as Float32Array)];
        if (Array.isArray(a.inkLists)) info.inkLists = (a.inkLists as Float32Array[]).map((l) => [...l]);
        if (Array.isArray(a.lineCoordinates) || ArrayBuffer.isView(a.lineCoordinates)) info.line = [...(a.lineCoordinates as Float32Array)];
        if (Array.isArray(a.vertices) || ArrayBuffer.isView(a.vertices)) info.vertices = [...(a.vertices as Float32Array)];
        if (typeof a.name === "string") info.name = a.name;
        if (typeof a.state === "string") info.state = a.state;
        if (typeof a.url === "string") info.url = a.url;
        if (a.dest !== undefined) info.dest = (await this.destination(a.dest)).page;
        out.push(info);
      }
    }
    return out;
  }

  /**
   * The signature fields: where they are and what the signature dictionary says. Whether a signature still covers the
   * file is `verifySignatures` (./certificate.ts), which reads the bytes.
   */
  async signatures(): Promise<SignatureInfo[]> {
    const { signatureFields } = await import("./certificate.ts");
    return signatureFields(this);
  }

  close(): Promise<void> {
    // pdf.js closes a document through its loading task.
    return (this.js as unknown as { loadingTask: { destroy(): Promise<void> } }).loadingTask.destroy();
  }
}

/** The last 4 KB of a file as text (the trailer). */
function tail(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 4096)));
}

/** Open a PDF's bytes. A protected file needs `password` (PasswordError says whether one was missing or wrong). */
export async function openPdf(bytes: Uint8Array | ArrayBuffer, opts: OpenOptions = {}): Promise<Pdf> {
  // A plain Uint8Array (pdf.js refuses Node's Buffer), owned by this version.
  const data = bytes instanceof Uint8Array && bytes.constructor === Uint8Array ? bytes : new Uint8Array(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const js = await openPdfJs(data, opts.password);
  return new Pdf(data, js, opts.password);
}
