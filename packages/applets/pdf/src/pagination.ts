/**
 * HEADERS, FOOTERS AND BATES NUMBERS (Acrobat's Header & Footer and Bates Numbering; printcraft's tool list): real
 * page content, marked as pagination artifacts (ISO 32000-2 §14.8.2.2: `/Artifact <</Type /Pagination /Subtype
 * /Header|/Footer|/Bates>> BDC … EMC`), so a reader knows they are not the page's text and they can be updated or
 * removed. Each is a content stream of its own appended to the page (after the page's content, which runs in a saved
 * state), so adding one is an incremental update that leaves the page's own streams as they were; the marked content
 * also holds the template it was drawn from (`/Template`), so the app can open it again to change it.
 *
 * Text: up to three slots each (left, centre, right), with tokens `{page}`, `{pages}`, `{date}`, `{file}` and, in a
 * Bates mark, `{bates}`; in any script (./unicode.ts). Positions are on the page as it is shown (its /Rotate and crop
 * box taken into account), the margins in points from the shown edges.
 *
 * A watermark and a background are the same kind of artifact with their own kinds (./watermark.ts), so this module's
 * page-content helpers are the one place that reads, adds and takes off such a stream: `contentRefs`, `kindOf`,
 * `shownFrame`, `appendStream` (after the page's content, or before it for a background), `stripStreams` and
 * `templateOf`.
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFDocument } from "@cantoo/pdf-lib";
import type { Pdf, Rgb } from "./document.ts";
import { editPdf, type EditOptions } from "./edit.ts";
import { pageRefs, parseRanges } from "./organize.ts";
import { Fonts, utf16, type Family, type Setter } from "./unicode.ts";

/** A header or footer (the shape `<header>` and `<footer>` have in a `.pdf.tsx`). */
export interface Band {
  left?: string;
  center?: string;
  right?: string;
  /** Points (default 8). */
  size?: number;
  color?: Rgb;
  family?: Family;
  /** Points from its edge of the shown page: the top for a header, the bottom for a footer (default 36). */
  margin?: number;
  /** Points from the left and right edges (default 72). */
  inset?: number;
  /** Which pages ("1-3, 8-"; default all). */
  pages?: string;
  /** What `{page}` says on the first page it is drawn on (default: each page's own number). */
  start?: number;
  /** What `{date}` says (default today, as 2026-10-07). */
  date?: string;
}

export interface HeaderFooter {
  header?: Band;
  footer?: Band;
  /** What `{file}` says. */
  file?: string;
}

export type BatesPosition = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

export interface Bates {
  prefix?: string;
  suffix?: string;
  /** The first number (default 1). */
  start?: number;
  /** Digits, padded with zeros (default 6). */
  digits?: number;
  position?: BatesPosition;
  size?: number;
  color?: Rgb;
  family?: Family;
  margin?: number;
  inset?: number;
}

type Slots = Pick<Band, "left" | "center" | "right">;

/**
 * A page-content artifact this app draws: the header and footer, the Bates numbers, and the watermark (over the
 * page's content) or the background (under it, ./watermark.ts). Each is its own content stream, marked as such, so
 * the app can find it again to update or remove it.
 */
export type ContentKind = "Header" | "Footer" | "Bates" | "Watermark" | "Background";
type Kind = ContentKind;
const n = (x: number) => (Math.round(x * 1000) / 1000).toString();

function streamText(s: PDFStream): string {
  return new TextDecoder("latin1").decode(s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents());
}

/** The page's content streams as refs (a single stream becomes a list of one). */
export function contentRefs(doc: PDFDocument, page: PDFDict): PDFRef[] {
  const c = page.get(PDFName.of("Contents"));
  if (c instanceof PDFRef) {
    const target = doc.context.lookup(c);
    if (target instanceof PDFArray) return target.asArray().filter((x): x is PDFRef => x instanceof PDFRef);
    return [c];
  }
  if (c instanceof PDFArray) return c.asArray().filter((x): x is PDFRef => x instanceof PDFRef);
  return [];
}

/** Which page-content artifact a stream of ours holds, or null for the page's own content. */
export function kindOf(doc: PDFDocument, ref: PDFRef): Kind | "wrap-open" | "wrap-close" | null {
  const s = doc.context.lookup(ref);
  if (!(s instanceof PDFStream)) return null;
  const text = streamText(s).trim();
  if (text === "q") return "wrap-open";
  if (text === "Q") return "wrap-close";
  const m = /^\/Artifact\s*<<\s*\/Type\s*\/Pagination\s*\/Subtype\s*\/(Header|Footer|Bates|Watermark|Background)\b/.exec(text);
  return m ? (m[1] as Kind) : null;
}

/** The shown page: its size, and the matrix from shown coordinates (origin at its lower-left) to the page's own. */
export function shownFrame(page: PDFDict): { w: number; h: number; m: number[] } {
  const box = (page.lookup(PDFName.of("CropBox")) ?? page.lookup(PDFName.of("MediaBox"))) as PDFArray | undefined;
  const [x0, y0, x1, y1] = box ? box.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : [0, 0, 612, 792];
  const rot = ((((page.lookup(PDFName.of("Rotate")) as PDFNumber | undefined)?.asNumber() ?? 0) % 360) + 360) % 360;
  const pw = x1! - x0!, ph = y1! - y0!;
  if (rot === 90) return { w: ph, h: pw, m: [0, 1, -1, 0, x1!, y0!] };
  if (rot === 180) return { w: pw, h: ph, m: [-1, 0, 0, -1, x1!, y1!] };
  if (rot === 270) return { w: ph, h: pw, m: [0, -1, 1, 0, x0!, y1!] };
  return { w: pw, h: ph, m: [1, 0, 0, 1, x0!, y0!] };
}

/** Take our streams of these kinds off each page (and the saved-state pair around the page's content when none stays). */
export function stripStreams(doc: PDFDocument, pages: PDFDict[], kinds: Kind[]): number {
  let removed = 0;
  for (const page of pages) {
    const refs = contentRefs(doc, page);
    const kinds0 = refs.map((r) => kindOf(doc, r));
    const keep = refs.filter((_, i) => !kinds.includes(kinds0[i] as Kind));
    removed += refs.length - keep.length;
    if (keep.length === refs.length) continue;
    const ours = keep.map((r) => kindOf(doc, r));
    let list = keep;
    if (!ours.some((k) => k === "Header" || k === "Footer" || k === "Bates" || k === "Watermark" || k === "Background")) list = keep.filter((_, i) => !(i === 0 && ours[0] === "wrap-open") && !(ours[i] === "wrap-close" && i === keep.length - 1));
    page.set(PDFName.of("Contents"), list.length === 1 ? list[0]! : doc.context.obj(list));
    const resources = page.lookup(PDFName.of("Resources")) as PDFDict | undefined;
    const fonts = resources?.lookup(PDFName.of("Font"));
    const own = kinds.map(prefixOf);
    if (fonts instanceof PDFDict) for (const k of fonts.keys()) if (own.some((prefix) => k.decodeText().startsWith(prefix))) fonts.delete(k);
    // The ext-graphics states and XObjects our streams named (a watermark's alpha and picture).
    for (const cat of ["ExtGState", "XObject"] as const) {
      const dict = resources?.lookup(PDFName.of(cat));
      if (dict instanceof PDFDict) for (const k of dict.keys()) if (own.some((prefix) => k.decodeText().startsWith(prefix))) dict.delete(k);
    }
  }
  return removed;
}
const prefixOf = (k: Kind) => (k === "Bates" ? "PgBates" : `Pg${k}`);
/** The names a stream of this kind gives its resources (`PgWatermark0`, `PgWatermarkGS0` …), so it can be found again. */
export const kindPrefix = prefixOf;

/** The template a stream of ours holds (`/Template`), or null. */
export function templateOf(doc: PDFDocument, ref: PDFRef): unknown | null {
  const s = doc.context.lookup(ref);
  if (!(s instanceof PDFStream)) return null;
  const m = /\/Template\s*<FEFF([0-9A-Fa-f]*)>/.exec(streamText(s));
  let json = "";
  for (let i = 0; m && i + 3 < m[1]!.length; i += 4) json += String.fromCharCode(parseInt(m[1]!.slice(i, i + 4), 16));
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

/** What a page-content stream needs in the page's resources: fonts, an ext-graphics state, pictures, by resource name. */
export interface StreamResources {
  fonts?: Record<string, PDFRef>;
  extGState?: Record<string, PDFRef>;
  xObject?: Record<string, PDFRef>;
}

/**
 * Add a content stream to a page. `after`: after the page's own content, which runs in a saved state (once) so our
 * stream draws over it (a header, a watermark). `before`: under the page's own content (a background).
 */
export function appendStream(doc: PDFDocument, page: PDFDict, content: string, resources: StreamResources = {}, at: "before" | "after" = "after"): void {
  let refs = contentRefs(doc, page);
  const k = refs.map((r) => kindOf(doc, r));
  if (at === "after" && k[0] !== "wrap-open") {
    // Our streams go after the closing Q, so a wrap is the first stream and a Q after the page's own.
    const lastOwn = k.reduce((at, kind, i) => (kind === null ? i : at), -1);
    refs = [doc.context.register(doc.context.stream("q\n")), ...refs.slice(0, lastOwn + 1), doc.context.register(doc.context.stream("Q\n")), ...refs.slice(lastOwn + 1)];
  }
  const ours = doc.context.register(doc.context.flateStream(content));
  if (at === "before") refs.unshift(ours);
  else refs.push(ours);
  page.set(PDFName.of("Contents"), refs.length === 1 ? refs[0]! : doc.context.obj(refs));
  // The page's own resources, with a dictionary of its own per category (nothing is added to one other pages share).
  const res = page.lookup(PDFName.of("Resources")) as PDFDict | undefined;
  const copy = doc.context.obj({}) as PDFDict;
  if (res) for (const [key, v] of res.entries()) copy.set(key, v);
  for (const [cat, added] of [["Font", resources.fonts], ["ExtGState", resources.extGState], ["XObject", resources.xObject]] as const) {
    if (!added) continue;
    const entries = Object.entries(added);
    if (!entries.length) continue;
    const dict = doc.context.obj({}) as PDFDict;
    const old = res?.lookup(PDFName.of(cat));
    if (old instanceof PDFDict) for (const [key, v] of old.entries()) dict.set(key, v);
    for (const [name, ref] of entries) dict.set(PDFName.of(name), ref);
    copy.set(PDFName.of(cat), dict);
  }
  page.set(PDFName.of("Resources"), copy);
}

/** Append a pagination stream to a page; the page's own content first runs in a saved state (once). */
function append(doc: PDFDocument, page: PDFDict, content: string, fonts: Record<string, PDFRef>): void {
  appendStream(doc, page, content, { fonts });
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(page|pages|date|file|bates)\}/g, (_, k: string) => values[k] ?? "");
}

/** Draw one band of slots on a page (in its shown frame): the operators, marked as one pagination artifact. */
function band(kind: Kind, texts: Slots, setter: Setter, frame: { w: number; h: number; m: number[] }, at: "top" | "bottom", style: { size: number; color: Rgb; margin: number; inset: number }, template: unknown): string {
  const { size, color, margin, inset } = style;
  const y = at === "top" ? frame.h - margin - size * 0.8 : margin;
  const parts: string[] = [];
  for (const slot of ["left", "center", "right"] as const) {
    const text = texts[slot];
    if (!text) continue;
    const w = setter.width(text, size);
    const x = slot === "left" ? inset : slot === "right" ? frame.w - inset - w : (frame.w - w) / 2;
    parts.push(setter.show(text, size, x, y));
  }
  if (!parts.length) return "";
  return [`/Artifact <</Type /Pagination /Subtype /${kind} /Template ${utf16(JSON.stringify(template))}>> BDC`, "q", `${frame.m.map(n).join(" ")} cm`, `${n(color[0])} ${n(color[1])} ${n(color[2])} rg`, "BT", ...parts, "ET", "Q", "EMC"].join("\n");
}

const today = () => new Date().toISOString().slice(0, 10);
// Acrobat's defaults: 8 points, half an inch from the top or bottom, an inch from the sides.
const styleOf = (b: Band | Bates) => ({ size: b.size ?? 8, color: b.color ?? ([0, 0, 0] as Rgb), margin: b.margin ?? 36, inset: b.inset ?? 72 });

/**
 * Add (or, when the file has them, replace) the header and footer. `spec.header` and `spec.footer` say what each
 * slot holds; a slot left out is empty.
 */
export async function setHeaderFooter(pdf: Pdf, spec: HeaderFooter, opts: EditOptions = {}): Promise<Pdf> {
  const has = (b?: Band) => !!b && [b.left, b.center, b.right].some((x) => x?.trim());
  if (!has(spec.header) && !has(spec.footer)) throw new Error("a header or footer has text in at least one slot");
  return (
    await editPdf(
      pdf,
      async (doc) => {
        const pages = pageRefs(doc).map((r) => doc.context.lookup(r) as PDFDict);
        stripStreams(doc, pages, ["Header", "Footer"]);
        const fonts = new Fonts(doc);
        for (const [kind, b, at] of [["Header", spec.header, "top"], ["Footer", spec.footer, "bottom"]] as const) {
          if (!b || !has(b)) continue;
          const which = b.pages?.trim() ? [...new Set(parseRanges(b.pages, pages.length).flat())].sort((x, y) => x - y) : pages.map((_, i) => i);
          const texts = (i: number): Slots => {
            const values = { page: String(b.start !== undefined ? b.start + which.indexOf(i) : i + 1), pages: String(pages.length), date: b.date ?? today(), file: spec.file ?? "" };
            return { left: b.left ? fill(b.left, values) : "", center: b.center ? fill(b.center, values) : "", right: b.right ? fill(b.right, values) : "" };
          };
          const setter = await fonts.typeset(which.flatMap((i) => Object.values(texts(i)).filter((x): x is string => !!x)), { family: b.family ?? "sans" }, prefixOf(kind));
          for (const i of which) {
            const content = band(kind, texts(i), setter, shownFrame(pages[i]!), at, styleOf(b), { [kind.toLowerCase()]: b, ...(spec.file ? { file: spec.file } : {}) });
            if (content) append(doc, pages[i]!, content, setter.resources);
          }
        }
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

/** Take the header and footer (or the Bates numbers) this app drew off every page. */
export async function removePagination(pdf: Pdf, what: "header-footer" | "bates", opts: EditOptions = {}): Promise<Pdf> {
  return (
    await editPdf(
      pdf,
      (doc) => {
        const removed = stripStreams(doc, pageRefs(doc).map((r) => doc.context.lookup(r) as PDFDict), what === "bates" ? ["Bates"] : ["Header", "Footer"]);
        if (!removed) throw new Error(what === "bates" ? "the document has no Bates numbers to remove" : "the document has no header or footer to remove");
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

/** The template of the header and footer, or of the Bates numbers, the file holds (the first page's), or null. */
export async function paginationOf(pdf: Pdf, what: "header-footer" | "bates"): Promise<HeaderFooter | Bates | null> {
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const doc = await PDFDocument.load(pdf.bytes, { updateMetadata: false, ...(pdf.password !== undefined ? { password: pdf.password } : {}), ignoreEncryption: pdf.password === undefined });
  const found: Record<string, unknown> = {};
  for (const ref of pageRefs(doc)) {
    for (const r of contentRefs(doc, doc.context.lookup(ref) as PDFDict)) {
      const k = kindOf(doc, r);
      if (!(what === "bates" ? k === "Bates" : k === "Header" || k === "Footer") || found[k as string]) continue;
      found[k as string] = templateOf(doc, r) ?? {};
    }
  }
  if (what === "bates") return (found.Bates as Bates | undefined) ?? null;
  if (!found.Header && !found.Footer) return null;
  return { ...(found.Header as HeaderFooter | undefined), ...(found.Footer as HeaderFooter | undefined) };
}

const batesText = (spec: Bates, k: number) => `${spec.prefix ?? ""}${String(k).padStart(spec.digits ?? 6, "0")}${spec.suffix ?? ""}`;

/** Bates-number every page of one file from `spec.start`; → the file and the next number. */
export async function addBates(pdf: Pdf, spec: Bates, opts: EditOptions = {}): Promise<{ pdf: Pdf; next: number }> {
  const start = spec.start ?? 1;
  if (!Number.isInteger(start) || start < 0) throw new Error("a Bates number starts at a whole number");
  const digits = spec.digits ?? 6;
  if (!Number.isInteger(digits) || digits < 1 || digits > 15) throw new Error("a Bates number has 1 to 15 digits");
  const position = spec.position ?? "bottom-right";
  const [at, slot] = position.split("-") as ["top" | "bottom", "left" | "center" | "right"];
  const r = await editPdf(
    pdf,
    async (doc) => {
      const pages = pageRefs(doc).map((ref) => doc.context.lookup(ref) as PDFDict);
      stripStreams(doc, pages, ["Bates"]);
      const texts = pages.map((_, i) => batesText(spec, start + i));
      const setter = await new Fonts(doc).typeset(texts, { family: spec.family ?? "sans" }, prefixOf("Bates"));
      pages.forEach((page, i) => {
        const content = band("Bates", { [slot]: texts[i] }, setter, shownFrame(page), at, styleOf(spec), { ...spec, start });
        append(doc, page, content, setter.resources);
      });
      return start + pages.length;
    },
    { needs: "modifying", ...opts },
  );
  return { pdf: r.pdf, next: r.result };
}

/** Bates-number several files in order, the numbers running on from one file to the next. */
export async function batesFiles(pdfs: Pdf[], spec: Bates, opts: EditOptions = {}): Promise<{ pdfs: Pdf[]; next: number }> {
  let next = spec.start ?? 1;
  const out: Pdf[] = [];
  for (const pdf of pdfs) {
    const r = await addBates(pdf, { ...spec, start: next }, opts);
    out.push(r.pdf);
    next = r.next;
  }
  return { pdfs: out, next };
}

// ── the operations' parameters (declarations.ts; `declarations.schemas.json` is generated from these types) ──────────

/**
 * Header & footer as its op panel asks for it: three slots each and one style for both bands. A slot may hold the
 * tokens `{page}`, `{pages}`, `{date}` and `{file}`.
 */
export interface HeaderFooterParams {
  /**
   * The header's left slot.
   * @default ""
   */
  headerLeft: string;
  /**
   * The header's centre slot.
   * @default ""
   */
  headerCenter: string;
  /**
   * The header's right slot.
   * @default ""
   */
  headerRight: string;
  /**
   * The footer's left slot.
   * @default ""
   */
  footerLeft: string;
  /**
   * The footer's centre slot.
   * @default ""
   */
  footerCenter: string;
  /**
   * The footer's right slot.
   * @default ""
   */
  footerRight: string;
  /**
   * The size of the text.
   * @unit pt
   * @minimum 4
   * @maximum 72
   * @step 0.5
   * @default 8
   */
  size: number;
  /**
   * How far the header is from the top of the shown page, and the footer from its bottom.
   * @unit pt
   * @minimum 0
   * @maximum 300
   * @default 36
   */
  margin: number;
  /**
   * How far the left and right slots are from the sides.
   * @unit pt
   * @minimum 0
   * @maximum 300
   * @default 72
   */
  inset: number;
  /**
   * Which pages, counted from 1 ("1-3, 8-"). Empty: every page.
   * @default ""
   */
  pages: string;
}

const BAND_SLOTS = ["Left", "Center", "Right"] as const;

/** The engine's spec of the panel's values (`file`: what `{file}` says), or null when no slot has text. */
export function headerFooterOf(p: HeaderFooterParams, file?: string): HeaderFooter | null {
  const band = (which: "header" | "footer"): Band | undefined => {
    const slots = Object.fromEntries(BAND_SLOTS.filter((s) => p[`${which}${s}`]?.trim()).map((s) => [s.toLowerCase(), p[`${which}${s}`]]));
    if (!Object.keys(slots).length) return undefined;
    return { ...slots, ...(p.size !== 8 ? { size: p.size } : {}), ...(p.margin !== 36 ? { margin: p.margin } : {}), ...(p.inset !== 72 ? { inset: p.inset } : {}), ...(p.pages.trim() ? { pages: p.pages.trim() } : {}) };
  };
  const header = band("header"), footer = band("footer");
  if (!header && !footer) return null;
  return { ...(header ? { header } : {}), ...(footer ? { footer } : {}), ...(file ? { file } : {}) };
}

/** What the panel opens on for a file that has a header or footer (the style is the footer's, else the header's). */
export function headerFooterParams(hf: HeaderFooter): Partial<HeaderFooterParams> {
  const out: Partial<HeaderFooterParams> = {};
  for (const which of ["header", "footer"] as const) for (const s of BAND_SLOTS) out[`${which}${s}`] = hf[which]?.[s.toLowerCase() as "left" | "center" | "right"] ?? "";
  const b = hf.footer ?? hf.header ?? {};
  if (b.size) out.size = b.size;
  if (b.margin !== undefined) out.margin = b.margin;
  if (b.inset !== undefined) out.inset = b.inset;
  if (b.pages) out.pages = b.pages;
  return out;
}

/** Bates numbering as its op panel asks for it. */
export interface BatesParams {
  /**
   * Text before the number.
   * @default ""
   */
  prefix: string;
  /**
   * Text after the number.
   * @default ""
   */
  suffix: string;
  /**
   * The number of the first page.
   * @integer
   * @minimum 0
   * @default 1
   */
  start: number;
  /**
   * How many digits a number has, padded with zeros.
   * @integer
   * @minimum 1
   * @maximum 15
   * @default 6
   */
  digits: number;
  /**
   * Where on the page.
   * @default "bottom-right"
   */
  position: BatesPosition;
  /**
   * More PDF files of the folder, numbered on after this one in this order. Each is written in its place.
   * @pick pdf
   */
  files?: string[];
}

export function batesOf(p: BatesParams): Bates {
  return { ...(p.prefix ? { prefix: p.prefix } : {}), ...(p.suffix ? { suffix: p.suffix } : {}), start: p.start, digits: p.digits, position: p.position };
}

/** What the panel opens on for a file that has Bates numbers. */
export function batesParams(b: Bates): Partial<BatesParams> {
  return { prefix: b.prefix ?? "", suffix: b.suffix ?? "", ...(b.start !== undefined ? { start: b.start } : {}), ...(b.digits !== undefined ? { digits: b.digits } : {}), ...(b.position ? { position: b.position } : {}) };
}

/** The number a page gets: "CAGI000012". */
export const batesNumber = (p: Pick<Bates, "prefix" | "suffix" | "digits">, k: number): string => batesText(p, k);
