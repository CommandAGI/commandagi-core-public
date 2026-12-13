/**
 * THE PAGE'S OWN TEXT AND IMAGES, EDITED IN PLACE (what Acrobat's Edit PDF does; printcraft's content and edit design
 * notes: a content stream read into operations, a text run found by the state it was drawn in, the stream written
 * back). Not comments on top: the words and pictures the page itself draws.
 *
 *   read      `pageObjects(pdf, page)`: the text blocks (paragraphs of lines; a line is the strings drawn on one
 *             baseline) and the images (XObjects and inline images) the page's content draws, each with its box in
 *             page space and an id ("t3", "i0") that names it in the same version.
 *   text      `editText` writes a block's words again: in the block's own font when that font has a glyph for every
 *             character (a subset font: the glyphs the document already draws with it), else in a Noto face that has
 *             them, and the report says which. A block of several lines is reflowed within its width.
 *   move      `transformObjects` maps a block or an image from its box to another (move, or resize).
 *   delete    `deleteObjects`; `replaceImage` draws another picture in an image's box; `addImage`, `addText` add
 *             page content.
 *
 * A block's strings are taken out where they are drawn and a kerning number of the same width stands in each place,
 * so the text after it on the line keeps its position; the block is drawn again after the text object that held it,
 * in the coordinate system it had. An edit is an incremental update of the page's content stream, so undo is the
 * previous version, byte for byte. Text in a form XObject or an annotation is not reached; vertical text and Type 3
 * fonts are read but not edited (`editable: false`).
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFContext, type PDFDocument } from "@cantoo/pdf-lib";
import { Encodings } from "@cantoo/pdf-lib/standard-fonts";
import type { Pdf, Rect, Rgb } from "./document.ts";
import { editPdf, loadForEdit, type EditOptions } from "./edit.ts";
import { N, S, op, parseContent, writeContent, type Operand, type Operation } from "./content.ts";
import { fontMetrics, type FontMetrics } from "./fonts.ts";
import { pageRefs } from "./organize.ts";
import { Fonts, wrapWith, type Family, type Setter, type Style } from "./unicode.ts";

export type Align = "left" | "center" | "right";

export interface TextLine {
  text: string;
  rect: Rect;
}

export interface TextBlock {
  kind: "text";
  id: string;
  text: string;
  rect: Rect;
  lines: TextLine[];
  /** The font most of its characters are in: its name without a subset tag, and what kind of face it is. */
  font: { name: string; serif: boolean; mono: boolean; bold: boolean; italic: boolean };
  /** In points, as drawn on the page. */
  size: number;
  color: Rgb | null;
  align: Align;
  /** Its strings are horizontal and in a font whose codes and widths are read here. */
  editable: boolean;
}

export interface ImageObject {
  kind: "image";
  id: string;
  rect: Rect;
  /** Pixels. */
  width: number;
  height: number;
  inline: boolean;
}

export type PageObject = TextBlock | ImageObject;

export interface TextEdit {
  text?: string;
  /** Points. */
  size?: number;
  color?: Rgb;
  /** "own": the block's font (the default); or a family the standard fonts (or Noto) write. */
  family?: "own" | Family;
  bold?: boolean;
  italic?: boolean;
  align?: Align;
  /** A rule under each line, in the text's colour. */
  underline?: boolean;
  /** Points added after each character (the text state's Tc). The block's own font only. */
  charSpacing?: number;
  /** Horizontal scale in percent, 100 as the block is drawn. The block's own font only. */
  hScale?: number;
}

export interface TextReport {
  /** The font the words were written in. */
  font: string;
  /** True when the block's own font lacks a glyph the words need, so another font was embedded. */
  substituted: boolean;
}

// ── geometry ─────────────────────────────────────────────────────────────────────────────────────────────────────

type M = [number, number, number, number, number, number];
const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function inverse(m: M): M | null {
  const d = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(d) < 1e-12) return null;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
const boxOf = (pts: [number, number][]): Rect => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const transformBox = (m: M, r: Rect): Rect => boxOf([apply(m, r[0], r[1]), apply(m, r[2], r[1]), apply(m, r[0], r[3]), apply(m, r[2], r[3])]);
const union = (a: Rect, b: Rect): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const numOf = (o: Operand | undefined) => (o && o.t === "num" ? o.v : 0);
const nameOf = (o: Operand | undefined) => (o && o.t === "name" ? o.v : "");
const mOp = (m: M) => op("cm", ...m.map((v) => N(v)));
/** The page-space map from one box to another. */
const boxToBox = (a: Rect, b: Rect): M => {
  const sx = (b[2] - b[0]) / Math.max(a[2] - a[0], 1e-6), sy = (b[3] - b[1]) / Math.max(a[3] - a[1], 1e-6);
  return [sx, 0, 0, sy, b[0] - a[0] * sx, b[1] - a[1] * sy];
};
const r1 = (v: number) => Math.round(v * 100) / 100;
const tidyRect = (r: Rect): Rect => [r1(r[0]), r1(r[1]), r1(r[2]), r1(r[3])];

// ── what a font's codes say ──────────────────────────────────────────────────────────────────────────────────────

function streamBytes(s: PDFStream): Uint8Array {
  return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
}

/** A ToUnicode CMap: code → text (bfchar and bfrange, ISO 32000-2 §9.10.3). */
function toUnicodeMap(stream: PDFStream): Map<number, string> {
  const text = new TextDecoder("latin1").decode(streamBytes(stream));
  const out = new Map<number, string>();
  const utf16 = (hex: string) => {
    let s = "";
    for (let i = 0; i + 3 < hex.length + 0; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    if (hex.length % 4 === 2) s += String.fromCharCode(parseInt(hex.slice(-2), 16));
    return s;
  };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) out.set(parseInt(m[1]!, 16), utf16(m[2]!));
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1]!, 16), hi = parseInt(m[2]!, 16);
      if (hi - lo > 65535) continue;
      if (m[3]!.startsWith("[")) {
        const items = [...m[3]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1]!);
        items.forEach((h, k) => out.set(lo + k, utf16(h)));
      } else {
        const base = m[3]!.slice(1, -1);
        const head = base.slice(0, -4), last = parseInt(base.slice(-4) || "0", 16);
        for (let c = lo; c <= hi; c++) out.set(c, utf16(head + (last + c - lo).toString(16).padStart(4, "0")));
      }
    }
  }
  return out;
}

/** Glyph name → text, from the encodings pdf-lib carries (and uniXXXX names). */
const NAME_TEXT: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const enc of [Encodings.WinAnsi, Encodings.Symbol, Encodings.ZapfDingbats] as unknown as { unicodeMappings: Record<number, [number, string]> }[])
    for (const [uni, [, name]] of Object.entries(enc.unicodeMappings)) if (!m.has(name)) m.set(name, String.fromCodePoint(Number(uni)));
  for (const [name, text] of Object.entries({ fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", quoteright: "’", quoteleft: "‘" })) m.set(name, text);
  return m;
})();
const WIN_ANSI_NAME: Map<number, string> = (() => {
  const m = new Map<number, string>();
  for (const [, [code, name]] of Object.entries((Encodings.WinAnsi as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings)) if (!m.has(code)) m.set(code, name);
  return m;
})();
const glyphText = (name: string) => NAME_TEXT.get(name) ?? (/^uni([0-9A-F]{4})$/i.test(name) ? String.fromCharCode(parseInt(name.slice(3), 16)) : /^u([0-9A-F]{4,6})$/i.test(name) ? String.fromCodePoint(parseInt(name.slice(1), 16)) : undefined);

/** Everything known about one font of the page. */
interface FontInfo {
  dict: PDFDict | undefined;
  metrics: FontMetrics;
  /** code → text. */
  text: Map<number, string>;
  name: string;
  serif: boolean;
  mono: boolean;
  bold: boolean;
  italic: boolean;
  type3: boolean;
  /** Bytes per code when the codes have one length (1 or 2). */
  bytes: number;
  /** Not subset: every code it maps has its glyph. */
  whole: boolean;
}

function fontInfo(context: PDFContext, dict: PDFDict | undefined): FontInfo {
  const metrics = fontMetrics(context, dict);
  const subtype = (dict?.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() ?? "";
  const rawName = ((dict?.lookup(PDFName.of("BaseFont")) as PDFName | undefined)?.decodeText() ?? "").replace(/-Identity-[HV]$/, "");
  const subset = /^[A-Z]{6}\+/.test(rawName);
  const name = rawName.replace(/^[A-Z]{6}\+/, "");
  const desc = subtype === "Type0" ? ((dict?.lookup(PDFName.of("DescendantFonts")) as PDFArray | undefined)?.lookup(0) as PDFDict | undefined) : dict;
  const fd = desc?.lookup(PDFName.of("FontDescriptor"));
  const flags = fd instanceof PDFDict ? ((fd.lookup(PDFName.of("Flags")) as PDFNumber | undefined)?.asNumber() ?? 0) : 0;
  const weight = fd instanceof PDFDict ? (fd.lookup(PDFName.of("FontWeight")) as PDFNumber | undefined)?.asNumber() : undefined;
  const angle = fd instanceof PDFDict ? ((fd.lookup(PDFName.of("ItalicAngle")) as PDFNumber | undefined)?.asNumber() ?? 0) : 0;
  const embedded = fd instanceof PDFDict && ["FontFile", "FontFile2", "FontFile3"].some((k) => fd.get(PDFName.of(k)));
  const text = new Map<number, string>();
  const tu = dict?.lookup(PDFName.of("ToUnicode"));
  if (tu instanceof PDFStream) for (const [k, v] of toUnicodeMap(tu)) text.set(k, v);
  if (subtype !== "Type0") {
    // A simple font's codes through its encoding and Differences, where ToUnicode does not say.
    const enc = dict?.lookup(PDFName.of("Encoding"));
    const diffs = new Map<number, string>();
    const d = enc instanceof PDFDict ? enc.lookup(PDFName.of("Differences")) : undefined;
    if (d instanceof PDFArray) {
      let code = 0;
      for (const x of d.asArray()) {
        if (x instanceof PDFNumber) code = x.asNumber();
        else if (x instanceof PDFName) diffs.set(code++, x.decodeText());
      }
    }
    for (let c = 0; c < 256; c++) {
      if (text.has(c)) continue;
      const g = diffs.get(c) ?? WIN_ANSI_NAME.get(c);
      const t = g ? glyphText(g) : undefined;
      if (t !== undefined && !(c < 32 && !diffs.has(c))) text.set(c, t);
    }
  }
  return {
    dict,
    metrics,
    text,
    name: name || "unnamed",
    serif: (flags & 2) !== 0 || /serif|times|roman|georgia|garamond|libertinus|pagella|palatino|minion|cambria|book|schoolbook|bodoni|caslon|baskerville|lmroman|cmr\d/i.test(name) && !/sans/i.test(name),
    mono: (flags & 1) !== 0 || /mono|courier|consol|typewriter|cmtt/i.test(name),
    bold: (weight !== undefined && weight >= 600) || /bold|semibold|black|heavy|demi/i.test(name),
    italic: angle !== 0 || /italic|oblique|slanted/i.test(name),
    type3: subtype === "Type3",
    bytes: subtype === "Type0" ? 2 : 1,
    whole: !subset && (embedded || !dict?.lookup(PDFName.of("FontDescriptor"))),
  };
}

// ── reading a content stream ─────────────────────────────────────────────────────────────────────────────────────

/** One string-showing operation and the state it was drawn in. */
interface Piece {
  op: number;
  /** The BT and ET that hold it. */
  bt: number;
  et: number;
  fontRes: string;
  font: FontInfo;
  size: number;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  ts: number;
  tr: number;
  /** The text matrix where its first glyph is drawn (after a ' or " moved to the next line). */
  tm: M;
  ctm: M;
  /** The operators that set the colours and the graphics state it was drawn with (written again when it moves). */
  state: Operation[];
  text: string;
  /** Its advance in text space (what a kerning number in its place must move). */
  advance: number;
  box: Rect;
  /** The baseline's start and end, in page space. */
  from: [number, number];
  to: [number, number];
  /** Its size in page space and whether it is upright (no rotation or skew). */
  pageSize: number;
  hScale: number;
  upright: boolean;
  /** The most common gap a TJ number makes between its words (thousandths of an em), when it has one. */
  gap: number | null;
  codes: number[];
  color: Rgb | null;
}

interface Image {
  op: number;
  ctm: M;
  rect: Rect;
  width: number;
  height: number;
  inline: boolean;
}

interface Read {
  ops: Operation[];
  pieces: Piece[];
  images: Image[];
  /** The CTM in force at each ET (where a moved or rewritten block is drawn again). */
  ctmAt: Map<number, M>;
}

const SHOW = new Set(["Tj", "TJ", "'", '"']);

function colorOf(opName: string, args: Operand[]): Rgb | null {
  const v = args.map(numOf);
  if (opName === "g") return [v[0]!, v[0]!, v[0]!];
  if (opName === "rg") return [v[0]!, v[1]!, v[2]!];
  if (opName === "k") return [(1 - v[0]!) * (1 - v[3]!), (1 - v[1]!) * (1 - v[3]!), (1 - v[2]!) * (1 - v[3]!)];
  if ((opName === "sc" || opName === "scn") && args.every((a) => a.t === "num")) return v.length === 1 ? [v[0]!, v[0]!, v[0]!] : v.length === 3 ? (v as Rgb) : v.length === 4 ? [(1 - v[0]!) * (1 - v[3]!), (1 - v[1]!) * (1 - v[3]!), (1 - v[2]!) * (1 - v[3]!)] : null;
  return null;
}

function readContent(context: PDFContext, ops: Operation[], resources: PDFDict | undefined): Read {
  const fonts = new Map<string, FontInfo>();
  const res = (cat: string) => {
    const d = resources?.lookup(PDFName.of(cat));
    return d instanceof PDFDict ? d : undefined;
  };
  const fontOf = (name: string): FontInfo => {
    let f = fonts.get(name);
    if (!f) {
      const d = res("Font")?.lookup(PDFName.of(name));
      fonts.set(name, (f = fontInfo(context, d instanceof PDFDict ? d : undefined)));
    }
    return f;
  };
  interface G {
    ctm: M;
    fontRes: string;
    size: number;
    tc: number;
    tw: number;
    th: number;
    tl: number;
    ts: number;
    tr: number;
    fill: Operation[];
    stroke: Operation[];
    gs: Operation[];
    color: Rgb | null;
  }
  let g: G = { ctm: ID, fontRes: "", size: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, tr: 0, fill: [], stroke: [], gs: [], color: [0, 0, 0] };
  const stack: G[] = [];
  let tm: M = ID, tlm: M = ID;
  let bt = -1;
  const pieces: Piece[] = [];
  const open: Piece[] = [];
  const images: Image[] = [];
  const ctmAt = new Map<number, M>();
  ops.forEach((o, i) => {
    const a = o.args;
    switch (o.op) {
      case "q":
        stack.push({ ...g, fill: [...g.fill], stroke: [...g.stroke], gs: [...g.gs] });
        break;
      case "Q":
        g = stack.pop() ?? g;
        break;
      case "cm":
        g.ctm = mul(a.map(numOf) as M, g.ctm);
        break;
      case "gs":
        g.gs.push(o);
        break;
      case "g":
      case "rg":
      case "k":
        g.fill = [o];
        g.color = colorOf(o.op, a);
        break;
      case "cs":
        g.fill = [o];
        g.color = null;
        break;
      case "sc":
      case "scn":
        g.fill = [...g.fill.filter((x) => x.op === "cs"), o];
        g.color = colorOf(o.op, a);
        break;
      case "G":
      case "RG":
      case "K":
        g.stroke = [o];
        break;
      case "CS":
        g.stroke = [o];
        break;
      case "SC":
      case "SCN":
        g.stroke = [...g.stroke.filter((x) => x.op === "CS"), o];
        break;
      case "BT":
        bt = i;
        tm = tlm = ID;
        break;
      case "ET":
        for (const p of open) p.et = i;
        open.length = 0;
        ctmAt.set(i, g.ctm);
        bt = -1;
        break;
      case "Tf":
        g.fontRes = nameOf(a[0]);
        g.size = numOf(a[1]);
        break;
      case "Tc":
        g.tc = numOf(a[0]);
        break;
      case "Tw":
        g.tw = numOf(a[0]);
        break;
      case "Tz":
        g.th = numOf(a[0]) / 100;
        break;
      case "TL":
        g.tl = numOf(a[0]);
        break;
      case "Ts":
        g.ts = numOf(a[0]);
        break;
      case "Tr":
        g.tr = numOf(a[0]);
        break;
      case "Td":
        tlm = mul([1, 0, 0, 1, numOf(a[0]), numOf(a[1])], tlm);
        tm = tlm;
        break;
      case "TD":
        g.tl = -numOf(a[1]);
        tlm = mul([1, 0, 0, 1, numOf(a[0]), numOf(a[1])], tlm);
        tm = tlm;
        break;
      case "Tm":
        tlm = tm = a.map(numOf) as M;
        break;
      case "T*":
        tlm = mul([1, 0, 0, 1, 0, -g.tl], tlm);
        tm = tlm;
        break;
      case "Do": {
        const name = nameOf(a[0]);
        const x = res("XObject")?.lookup(PDFName.of(name));
        if (x instanceof PDFStream && (x.dict.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() === "Image") {
          const w = (x.dict.lookup(PDFName.of("Width")) as PDFNumber | undefined)?.asNumber() ?? 0;
          const h = (x.dict.lookup(PDFName.of("Height")) as PDFNumber | undefined)?.asNumber() ?? 0;
          images.push({ op: i, ctm: g.ctm, rect: transformBox(g.ctm, [0, 0, 1, 1]), width: w, height: h, inline: false });
        }
        break;
      }
      case "BI": {
        const d = new Map((o.inline?.dict ?? []).map(([k, v]) => [k, v]));
        images.push({ op: i, ctm: g.ctm, rect: transformBox(g.ctm, [0, 0, 1, 1]), width: numOf(d.get("W") ?? d.get("Width")), height: numOf(d.get("H") ?? d.get("Height")), inline: true });
        break;
      }
    }
    if (!SHOW.has(o.op) || bt < 0) return;
    if (o.op === "'" || o.op === '"') {
      if (o.op === '"') {
        g.tw = numOf(a[0]);
        g.tc = numOf(a[1]);
      }
      tlm = mul([1, 0, 0, 1, 0, -g.tl], tlm);
      tm = tlm;
    }
    const font = fontOf(g.fontRes);
    const start = tm;
    const elements: Operand[] = o.op === "TJ" ? ((a[0] as { v: Operand[] } | undefined)?.v ?? []) : [a[a.length - 1]!];
    let text = "";
    let tx = 0;
    const codes: number[] = [];
    const gaps = new Map<number, number>();
    for (const e of elements) {
      if (e.t === "num") {
        tx += (-e.v / 1000) * g.size * g.th;
        // A gap of a fifth of an em or more reads as a space between words.
        if (e.v <= -180 && text && !text.endsWith(" ")) {
          text += " ";
          const k = Math.round(e.v);
          gaps.set(k, (gaps.get(k) ?? 0) + 1);
        }
      } else if (e.t === "str") {
        for (const [code, len] of font.metrics.codes(e.v)) {
          const w0 = font.metrics.width(code);
          tx += (w0 * g.size + g.tc + (len === 1 && code === 32 ? g.tw : 0)) * g.th;
          text += font.text.get(code) ?? (font.bytes === 1 && code === 32 ? " " : "�");
          codes.push(code);
        }
      }
    }
    tm = mul([1, 0, 0, 1, tx, 0], tm);
    const trm = mul(start, g.ctm);
    const box = transformBox(trm, [0, font.metrics.descent * g.size + g.ts, Math.max(tx, 0.01), font.metrics.ascent * g.size + g.ts]);
    const sm = mul([g.size * g.th, 0, 0, g.size, 0, g.ts], trm);
    const pageSize = Math.hypot(sm[2], sm[3]);
    const piece: Piece = {
      op: i,
      bt,
      et: -1,
      fontRes: g.fontRes,
      font,
      size: g.size,
      tc: g.tc,
      tw: g.tw,
      th: g.th,
      tl: g.tl,
      ts: g.ts,
      tr: g.tr,
      tm: start,
      ctm: g.ctm,
      state: [...g.gs, ...g.stroke, ...g.fill],
      text,
      advance: tx,
      box,
      from: apply(trm, 0, g.ts),
      to: apply(trm, tx, g.ts),
      pageSize,
      hScale: pageSize ? Math.hypot(sm[0], sm[1]) / pageSize : 1,
      upright: Math.abs(sm[1]) < 1e-6 * Math.abs(sm[0]) + 1e-9 && Math.abs(sm[2]) < 1e-6 * Math.abs(sm[3]) + 1e-9 && sm[0] > 0 && sm[3] > 0,
      gap: gaps.size ? [...gaps].sort((x, y) => y[1] - x[1])[0]![0] : null,
      codes,
      color: g.color,
    };
    pieces.push(piece);
    open.push(piece);
  });
  return { ops, pieces: pieces.filter((p) => p.et >= 0 && p.text.trim() !== ""), images, ctmAt };
}

// ── pieces → lines → blocks ──────────────────────────────────────────────────────────────────────────────────────

interface Line {
  pieces: Piece[];
  rect: Rect;
  text: string;
  left: number;
  right: number;
  baseline: number;
  size: number;
}
interface Block {
  lines: Line[];
  pieces: Piece[];
  rect: Rect;
  text: string;
  main: Piece;
  align: Align;
  leading: number;
  editable: boolean;
}

function linesOf(pieces: Piece[]): Line[] {
  const lines: Line[] = [];
  for (const p of pieces) {
    const last = lines[lines.length - 1];
    const prev = last?.pieces[last.pieces.length - 1];
    const sameLine = prev && p.upright && prev.upright && Math.abs(p.from[1] - prev.to[1]) < 0.3 * Math.max(p.pageSize, prev.pageSize) && p.from[0] >= prev.to[0] - 0.5 * p.pageSize && p.from[0] <= prev.to[0] + 3 * Math.max(p.pageSize, prev.pageSize);
    if (last && sameLine) {
      const gap = p.from[0] - prev!.to[0];
      last.text += (gap > 0.15 * p.pageSize && !last.text.endsWith(" ") && !p.text.startsWith(" ") ? " " : "") + p.text;
      last.pieces.push(p);
      last.rect = union(last.rect, p.box);
      last.right = p.to[0];
      last.size = Math.max(last.size, p.pageSize);
    } else lines.push({ pieces: [p], rect: p.box, text: p.text, left: p.from[0], right: p.to[0], baseline: p.from[1], size: p.pageSize });
  }
  for (const l of lines) l.text = l.text.trim();
  return lines;
}

/** Lines into paragraphs; `centre` is the page's middle (a line centred on it is centred text). */
function blocksOf(lines: Line[], centre: number): Block[] {
  const groups: Line[][] = [];
  for (const l of lines) {
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    let joins = false;
    if (g && prev && l.pieces[0]!.upright && prev.pieces[0]!.upright && Math.abs(l.size - prev.size) < 0.6) {
      const step = prev.baseline - l.baseline;
      const leading = g.length >= 2 ? g[g.length - 2]!.baseline - prev.baseline : null;
      const overlap = Math.min(l.right, prev.right) - Math.max(l.left, prev.left);
      const centred = Math.abs((l.left + l.right) / 2 - (prev.left + prev.right) / 2) < 1.5;
      // A line indented past the one before starts a paragraph of its own.
      const indented = l.left - prev.left > 0.5 * l.size;
      joins = step > 0.8 * l.size && step < 1.75 * l.size && (leading === null || Math.abs(step - leading) < 0.15 * l.size) && overlap > 0 && (centred || (!indented && Math.abs(l.left - prev.left) < 2.5 * l.size));
    }
    if (joins) g!.push(l);
    else groups.push([l]);
  }
  return groups.map((ls) => {
    const pieces = ls.flatMap((l) => l.pieces);
    // The font most characters are drawn in.
    const main = [...pieces].sort((a, b) => b.text.length - a.text.length)[0]!;
    const lefts = ls.map((l) => l.left), rights = ls.map((l) => l.right), mids = ls.map((l) => (l.left + l.right) / 2);
    const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    const onCentre = mids.every((x) => Math.abs(x - centre) < 1.5);
    const align: Align = onCentre ? "center" : ls.length < 2 ? "left" : spread(lefts.slice(1)) < 1 ? "left" : spread(rights) < 1 ? "right" : spread(mids) < 1.5 ? "center" : "left";
    return {
      lines: ls,
      pieces,
      rect: ls.map((l) => l.rect).reduce(union),
      text: flow(ls.map((l) => l.text)),
      main,
      align,
      leading: ls.length >= 2 ? (ls[0]!.baseline - ls[ls.length - 1]!.baseline) / (ls.length - 1) : main.pageSize * 1.2,
      editable: pieces.every((p) => p.upright && p.font.metrics.exact && !p.font.metrics.vertical && !p.font.type3),
    };
  });
}

/** A paragraph's lines as one text: a soft break is a space, and a word hyphenated at a line's end is whole again. */
function flow(lines: string[]): string {
  let out = "";
  for (const l of lines) {
    if (!out) out = l;
    else if (/\p{L}-$/u.test(out) && /^\p{Ll}/u.test(l)) out = out.slice(0, -1) + l;
    else out += ` ${l}`;
  }
  return out;
}

// ── the page, read ───────────────────────────────────────────────────────────────────────────────────────────────

interface PageModel {
  page: PDFDict;
  ref: PDFRef;
  resources: PDFDict | undefined;
  read: Read;
  blocks: Block[];
}

function pageContent(doc: PDFDocument, index: number): { page: PDFDict; ref: PDFRef; ops: Operation[]; resources: PDFDict | undefined } {
  const refs = pageRefs(doc);
  const ref = refs[index];
  if (!ref) throw new RangeError(`page ${index + 1} is not in this document (it has ${refs.length})`);
  const page = doc.context.lookup(ref) as PDFDict;
  const contents = page.lookup(PDFName.of("Contents"));
  const streams = contents instanceof PDFArray ? contents.asArray().map((c) => doc.context.lookup(c)) : contents ? [contents] : [];
  const parts = streams.filter((s): s is PDFStream => s instanceof PDFStream).map(streamBytes);
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) {
    joined.set(p, at);
    joined[at + p.length] = 10;
    at += p.length + 1;
  }
  return { page, ref, ops: parseContent(joined), resources: page.lookup(PDFName.of("Resources")) as PDFDict | undefined };
}

function modelOf(doc: PDFDocument, index: number): PageModel {
  const { page, ref, ops, resources } = pageContent(doc, index);
  const read = readContent(doc.context, ops, resources);
  const box = page.lookup(PDFName.of("CropBox")) ?? page.lookup(PDFName.of("MediaBox"));
  const xs = box instanceof PDFArray ? box.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : [0, 0, 612, 792];
  return { page, ref, resources, read, blocks: blocksOf(linesOf(read.pieces), ((xs[0] ?? 0) + (xs[2] ?? 612)) / 2) };
}

const objectsOf = (m: PageModel): PageObject[] => [
  ...m.blocks.map(
    (b, k): TextBlock => ({
      kind: "text",
      id: `t${k}`,
      text: b.text,
      rect: tidyRect(b.rect),
      lines: b.lines.map((l) => ({ text: l.text, rect: tidyRect(l.rect) })),
      font: { name: b.main.font.name, serif: b.main.font.serif, mono: b.main.font.mono, bold: b.main.font.bold, italic: b.main.font.italic },
      size: r1(b.main.pageSize),
      color: b.main.color,
      align: b.align,
      editable: b.editable,
    }),
  ),
  ...m.read.images.map((im, k): ImageObject => ({ kind: "image", id: `i${k}`, rect: tidyRect(im.rect), width: im.width, height: im.height, inline: im.inline })),
];

/** The text blocks and images page `index` (0-based) draws, in the order the page draws them. */
export async function pageObjects(pdf: Pdf, index: number): Promise<PageObject[]> {
  const doc = await loadForEdit(pdf, false);
  return objectsOf(modelOf(doc, index));
}

// ── writing ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The page's resources as a dictionary of its own (with its own Font and XObject dictionaries), so nothing is added to one other pages share. */
function ownResources(doc: PDFDocument, page: PDFDict): PDFDict {
  const res = page.lookup(PDFName.of("Resources")) as PDFDict | undefined;
  const copy = doc.context.obj({}) as PDFDict;
  if (res) for (const [k, v] of res.entries()) copy.set(k, v);
  for (const cat of ["Font", "XObject"]) {
    const sub = res?.lookup(PDFName.of(cat));
    const own = doc.context.obj({}) as PDFDict;
    if (sub instanceof PDFDict) for (const [k, v] of sub.entries()) own.set(k, v);
    copy.set(PDFName.of(cat), own);
  }
  page.set(PDFName.of("Resources"), copy);
  return copy;
}
function freeName(dict: PDFDict, base: string): string {
  let i = 0;
  while ([...dict.keys()].some((k) => k.decodeText().startsWith(`${base}${i}`))) i++;
  return `${base}${i}`;
}

/** Write the operations as the page's one content stream. */
function writePage(doc: PDFDocument, page: PDFDict, ops: Operation[]): void {
  page.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(writeContent(ops))));
}

/** The operations with some replaced (by index) and some inserted after an index. */
function rebuild(ops: Operation[], replace: Map<number, Operation[]>, after: Map<number, Operation[]>): Operation[] {
  const out: Operation[] = [];
  ops.forEach((o, i) => {
    out.push(...(replace.get(i) ?? [o]));
    out.push(...(after.get(i) ?? []));
  });
  return out;
}

/** What stands where a piece was: a kerning number of its width (so the line keeps its positions), and the state it set. */
function hole(p: Piece, o: Operation): Operation[] {
  const out: Operation[] = [];
  if (o.op === '"') out.push(op("Tw", o.args[0]!), op("Tc", o.args[1]!));
  if (o.op === "'" || o.op === '"') out.push(op("T*"));
  if (p.size * p.th !== 0) out.push(op("TJ", { t: "arr", v: [N(-(p.advance * 1000) / (p.size * p.th))] }));
  return out;
}

/** A piece drawn again on its own, in page space through `map`, at the place `ctmHere` is in force. */
function redraw(p: Piece, o: Operation, map: M, ctmHere: M): Operation[] {
  const inv = inverse(ctmHere);
  if (!inv) throw new Error("this text is drawn in a coordinate system that cannot be undone, so it cannot be moved");
  const shown = o.op === "TJ" || o.op === "Tj" ? o : op("Tj", o.args[o.args.length - 1]!);
  return [
    op("q"),
    mOp(mul(mul(p.ctm, map), inv)),
    ...p.state,
    op("BT"),
    op("Tf", { t: "name", v: p.fontRes, raw: p.fontRes }, N(p.size)),
    op("Tc", N(p.tc)),
    op("Tw", N(p.tw)),
    op("Tz", N(p.th * 100)),
    op("TL", N(p.tl)),
    op("Ts", N(p.ts)),
    op("Tr", N(p.tr)),
    op("Tm", ...p.tm.map((v) => N(v))),
    shown,
    op("ET"),
    op("Q"),
  ];
}

const findBlock = (m: PageModel, id: string) => {
  const b = /^t(\d+)$/.test(id) ? m.blocks[Number(id.slice(1))] : undefined;
  if (!b) throw new Error(`${id} is not a text block of this page`);
  return b;
};
const findImage = (m: PageModel, id: string) => {
  const im = /^i(\d+)$/.test(id) ? m.read.images[Number(id.slice(1))] : undefined;
  if (!im) throw new Error(`${id} is not an image of this page`);
  return im;
};

/** Every code each font draws anywhere in the document: the glyphs a subset font is sure to hold. */
/** How often each font draws each code anywhere in the document: a subset font surely holds those glyphs. */
function codesInUse(doc: PDFDocument): Map<PDFDict, Map<number, number>> {
  const out = new Map<PDFDict, Map<number, number>>();
  const visit = (ops: Operation[], resources: PDFDict | undefined, depth: number) => {
    const fonts = resources?.lookup(PDFName.of("Font"));
    let font: PDFDict | undefined;
    let metrics: FontMetrics | null = null;
    for (const o of ops) {
      if (o.op === "Tf") {
        const d = fonts instanceof PDFDict ? fonts.lookup(PDFName.of(nameOf(o.args[0]))) : undefined;
        font = d instanceof PDFDict ? d : undefined;
        metrics = font ? fontMetrics(doc.context, font) : null;
      } else if (SHOW.has(o.op) && font && metrics) {
        let counts = out.get(font);
        if (!counts) out.set(font, (counts = new Map()));
        const els = o.op === "TJ" ? ((o.args[0] as { v: Operand[] } | undefined)?.v ?? []) : [o.args[o.args.length - 1]!];
        for (const e of els) if (e.t === "str") for (const [c] of metrics.codes(e.v)) counts.set(c, (counts.get(c) ?? 0) + 1);
      } else if (o.op === "Do" && depth < 8) {
        const xo = resources?.lookup(PDFName.of("XObject"));
        const x = xo instanceof PDFDict ? xo.lookup(PDFName.of(nameOf(o.args[0]))) : undefined;
        if (x instanceof PDFStream && (x.dict.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() === "Form") {
          try {
            visit(parseContent(streamBytes(x)), (x.dict.lookup(PDFName.of("Resources")) as PDFDict | undefined) ?? resources, depth + 1);
          } catch {
            /* a form that does not parse adds no codes */
          }
        }
      }
    }
  };
  for (const [i] of pageRefs(doc).entries()) {
    try {
      const { ops, resources } = pageContent(doc, i);
      visit(ops, resources, 0);
    } catch {
      /* a page that does not parse adds no codes */
    }
  }
  return out;
}

/** How the block's own font writes `text`: per line, the TJ elements and the width; null when a glyph is missing. */
function ownEncoding(f: FontInfo, gap: number, used: Map<number, number> | undefined, preferred: Set<number>): ((line: string) => { els: Operand[]; width: number } | null) | null {
  if (!f.dict || f.type3 || f.metrics.vertical || !f.metrics.exact) return null;
  // text → code. Where several codes say the same text (a small capital and a lowercase letter), the block's own
  // code wins, then the code the document draws most.
  const byText = new Map<string, number>();
  const score = (c: number) => (preferred.has(c) ? 1e9 : 0) + (used?.get(c) ?? 0);
  for (const [code, t] of f.text) {
    const ok = f.whole || used?.has(code);
    if (!ok || !t) continue;
    const had = byText.get(t);
    if (had === undefined || score(code) > score(had)) byText.set(t, code);
  }
  const longest = Math.max(1, ...[...byText.keys()].map((t) => t.length));
  const hasSpace = byText.has(" ");
  return (line: string) => {
    const els: Operand[] = [];
    let bytes: number[] = [];
    let width = 0;
    const flush = () => {
      if (bytes.length) els.push(S(new Uint8Array(bytes), f.bytes === 2));
      bytes = [];
    };
    for (let i = 0; i < line.length; ) {
      if (line[i] === " " && !hasSpace) {
        flush();
        els.push(N(gap));
        width += -gap / 1000;
        i++;
        continue;
      }
      let code: number | undefined, take = 0;
      for (let len = Math.min(longest, line.length - i); len >= 1 && code === undefined; len--) {
        const c = byText.get(line.slice(i, i + len));
        if (c !== undefined) (code = c), (take = len);
      }
      if (code === undefined) return null;
      if (f.bytes === 2) bytes.push((code >> 8) & 255, code & 255);
      else bytes.push(code & 255);
      width += f.metrics.width(code);
      i += take;
    }
    flush();
    return { els, width };
  };
}

/**
 * Write a text block's words again (and its size, colour, font or alignment). → the new version and which font
 * wrote the words.
 */
export async function editText(pdf: Pdf, index: number, id: string, change: TextEdit, opts: EditOptions = {}): Promise<{ pdf: Pdf; report: TextReport }> {
  const r = await editPdf(
    pdf,
    async (doc) => {
      const m = modelOf(doc, index);
      const b = findBlock(m, id);
      if (!b.editable) throw new Error("this text is vertical, rotated or in a font whose glyph widths are not known here, so it is not edited in place");
      const main = b.main;
      const text = (change.text ?? b.text).replace(/\r\n?/g, "\n");
      const size = change.size ?? main.pageSize;
      const res = ownResources(doc, m.page);
      const fontDict = res.lookup(PDFName.of("Font")) as PDFDict;
      const family = change.family ?? "own";
      const style: Style = { family: family === "own" ? (main.font.mono ? "mono" : main.font.serif ? "serif" : "sans") : family, bold: change.bold ?? main.font.bold, italic: change.italic ?? main.font.italic };
      // The words in the block's own font when it has every glyph (and no other style was asked for).
      const sameStyle = family === "own" && (change.bold === undefined || change.bold === main.font.bold) && (change.italic === undefined || change.italic === main.font.italic);
      const own = sameStyle ? ownEncoding(main.font, main.gap ?? -250, codesInUse(doc).get(main.font.dict!), new Set(b.pieces.filter((p) => p.font === main.font).flatMap((p) => p.codes))) : null;
      const ownLines = own ? text.split("\n").map(own) : null;
      const useOwn = !!ownLines && ownLines.every((l) => l !== null);
      let setter: Setter | null = null;
      // Spacing between characters and a horizontal scale are read back from the block's own glyph widths, so a
      // block set in another face (a Noto face for glyphs the document's font lacks) keeps its own metrics.
      const spacing = change.charSpacing ?? 0;
      const scale = change.hScale !== undefined ? change.hScale / 100 : main.hScale;
      if (!useOwn && (spacing !== 0 || change.hScale !== undefined)) throw new Error("character spacing and horizontal scale are set in the block's own font; these words are drawn in another face");
      if (!useOwn) setter = await new Fonts(doc).typeset([text], style, freeName(fontDict, "Ed"));
      const measure = (s: string) => (useOwn ? (own!(s)?.width ?? [...s].length * 0.5) * size * scale + spacing * [...s].length : setter!.width(s, size));
      // Several lines are reflowed within the block's width; one line stays one line.
      const first = b.lines[0]!;
      const left = b.lines.length > 1 ? Math.min(...b.lines.slice(1).map((l) => l.left)) : first.left;
      const right = Math.max(...b.lines.map((l) => l.right));
      const indent = first.left - left;
      const lines = b.lines.length > 1 ? wrapWith(text, measure, right - left, right - left - Math.max(0, indent)) : text.split("\n");
      if (useOwn && lines.some((l) => own!(l) === null)) throw new Error("the words could not be set in the block's font");
      const rtl = setter?.direction(text) === "rtl";
      const align = change.align ?? (b.align === "left" && rtl ? "right" : b.align);
      const leading = b.lines.length > 1 ? b.leading : size * 1.2;
      // Out of the line where they were; then drawn again after the text object that held the block's last string.
      const replace = new Map<number, Operation[]>();
      for (const p of b.pieces) replace.set(p.op, hole(p, m.read.ops[p.op]!));
      const last = b.pieces.reduce((a, p) => (p.et > a.et ? p : a));
      const ctmHere = m.read.ctmAt.get(last.et) ?? ID;
      const inv = inverse(ctmHere);
      if (!inv) throw new Error("this text is drawn in a coordinate system that cannot be undone, so it cannot be edited");
      const color = change.color ?? main.color;
      const draw: Operation[] = [op("q"), mOp(inv), ...main.state.filter((o) => o.op === "gs"), ...(color ? [op("rg", N(color[0]), N(color[1]), N(color[2]))] : main.state.filter((o) => o.op !== "gs")), op("BT"), op("Tr", N(main.tr)), op("Tc", N(spacing)), op("Tw", N(0))];
      // A rule under the words is a filled bar in the text's colour, in page space after the text object ends.
      const rules: Operation[] = [];
      const thick = Math.max(0.4, size * 0.05);
      lines.forEach((line, k) => {
        const width = measure(line);
        const lineLeft = k === 0 ? first.left : left;
        const x = align === "center" ? (left + right) / 2 - width / 2 + (k === 0 ? indent / 2 : 0) : align === "right" ? right - width : lineLeft;
        const y = first.baseline - k * leading;
        if (useOwn) {
          const enc = own!(line)!;
          draw.push(op("Tf", { t: "name", v: main.fontRes, raw: main.fontRes }, N(size)), op("Tz", N(scale * 100)), op("Tm", N(1), N(0), N(0), N(1), N(x), N(y)), op("TJ", { t: "arr", v: enc.els }));
        } else draw.push(...parseContent(new TextEncoder().encode(`100 Tz ${setter!.show(line, size, x, y)}`)));
        if (change.underline) rules.push(op("re", N(x), N(y - size * 0.12), N(width), N(thick)), op("f"));
      });
      draw.push(op("ET"), ...rules, op("Q"));
      if (setter) for (const [name, ref] of Object.entries(setter.resources)) fontDict.set(PDFName.of(name), ref);
      writePage(doc, m.page, rebuild(m.read.ops, replace, new Map([[last.et, draw]])));
      return { font: useOwn ? main.font.name : setter!.faces.join(", "), substituted: !useOwn && family === "own" };
    },
    { needs: "modifying", ...opts },
  );
  return { pdf: r.pdf, report: r.result };
}

export interface ObjectMove {
  id: string;
  to: Rect;
  /** An image's quarter turns clockwise about its new box's centre (90, 180, 270, or -90 for a quarter back). */
  turn?: number;
  /** An image mirrored about its new box's centre: left-right, top-bottom, or both. */
  flip?: "x" | "y" | "both";
}

/** A rotation of quarter turns about a point, or a mirror about it, in page space. */
function aboutTurn(turns: number, [cx, cy]: [number, number]): M {
  const a = (-turns * Math.PI) / 180;
  const cos = Math.round(Math.cos(a) * 1e6) / 1e6, sin = Math.round(Math.sin(a) * 1e6) / 1e6;
  return [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
}
function aboutFlip(axis: "x" | "y" | "both", [cx, cy]: [number, number]): M {
  const x = axis === "x" || axis === "both", y = axis === "y" || axis === "both";
  return [x ? -1 : 1, 0, 0, y ? -1 : 1, x ? 2 * cx : 0, y ? 2 * cy : 0];
}

/** Move or resize text blocks and images, and turn or flip an image: each from its box to `to` (page space). */
export async function transformObjects(pdf: Pdf, index: number, moves: ObjectMove[], opts: EditOptions = {}): Promise<Pdf> {
  return (
    await editPdf(
      pdf,
      (doc) => {
        const m = modelOf(doc, index);
        const replace = new Map<number, Operation[]>();
        const after = new Map<number, Operation[]>();
        for (const { id, to, turn, flip } of moves) {
          if (!(to[2] > to[0] && to[3] > to[1])) throw new Error("an object's box has an area");
          if (id.startsWith("i")) {
            const im = findImage(m, id);
            const inv = inverse(im.ctm);
            if (!inv) throw new Error("this image cannot be moved");
            const centre: [number, number] = [(to[0] + to[2]) / 2, (to[1] + to[3]) / 2];
            // mul(a, b) applies a first: the box is mapped, then the picture is turned or mirrored in it.
            let map = boxToBox(im.rect, to);
            if (flip) map = mul(map, aboutFlip(flip, centre));
            if (turn) map = mul(map, aboutTurn(turn, centre));
            replace.set(im.op, [op("q"), mOp(mul(mul(im.ctm, map), inv)), m.read.ops[im.op]!, op("Q")]);
          } else {
            if (turn || flip) throw new Error("only an image turns or flips; text is written again with editText");
            const b = findBlock(m, id);
            const map = boxToBox(b.rect, to);
            const last = b.pieces.reduce((a, p) => (p.et > a.et ? p : a));
            const ctmHere = m.read.ctmAt.get(last.et) ?? ID;
            const drawn: Operation[] = [];
            for (const p of b.pieces) {
              const o = m.read.ops[p.op]!;
              replace.set(p.op, hole(p, o));
              drawn.push(...redraw(p, o, map, ctmHere));
            }
            after.set(last.et, [...(after.get(last.et) ?? []), ...drawn]);
          }
        }
        writePage(doc, m.page, rebuild(m.read.ops, replace, after));
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

/** Take text blocks and images out of the page. */
export async function deleteObjects(pdf: Pdf, index: number, ids: string[], opts: EditOptions = {}): Promise<Pdf> {
  return (
    await editPdf(
      pdf,
      (doc) => {
        const m = modelOf(doc, index);
        const replace = new Map<number, Operation[]>();
        for (const id of ids) {
          if (id.startsWith("i")) replace.set(findImage(m, id).op, []);
          else for (const p of findBlock(m, id).pieces) replace.set(p.op, hole(p, m.read.ops[p.op]!));
        }
        writePage(doc, m.page, rebuild(m.read.ops, replace, new Map()));
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

/** A picture's box in `box`, its proportions kept, centred. */
function fitted(box: Rect, w: number, h: number): Rect {
  const bw = box[2] - box[0], bh = box[3] - box[1];
  const s = Math.min(bw / w, bh / h);
  const x = box[0] + (bw - w * s) / 2, y = box[1] + (bh - h * s) / 2;
  return [x, y, x + w * s, y + h * s];
}

async function embedImage(doc: PDFDocument, image: { bytes: Uint8Array; type: "png" | "jpeg" }) {
  return image.type === "png" ? doc.embedPng(image.bytes) : doc.embedJpg(image.bytes);
}

/** Draw another picture in an image's place (fitted in its box, its proportions kept). */
export async function replaceImage(pdf: Pdf, index: number, id: string, image: { bytes: Uint8Array; type: "png" | "jpeg" }, opts: EditOptions = {}): Promise<Pdf> {
  return (
    await editPdf(
      pdf,
      async (doc) => {
        const m = modelOf(doc, index);
        const im = findImage(m, id);
        const inv = inverse(im.ctm);
        if (!inv) throw new Error("this image cannot be replaced");
        const img = await embedImage(doc, image);
        const xo = ownResources(doc, m.page).lookup(PDFName.of("XObject")) as PDFDict;
        const name = freeName(xo, "EdIm");
        xo.set(PDFName.of(name), img.ref);
        const [x0, y0, x1, y1] = fitted(im.rect, img.width, img.height);
        writePage(doc, m.page, rebuild(m.read.ops, new Map([[im.op, [op("q"), mOp(mul([x1 - x0, 0, 0, y1 - y0, x0, y0], inv)), op("Do", { t: "name", v: name, raw: name }), op("Q")]]]), new Map()));
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

/** Page content added over what the page draws: its content runs in a saved state first, so this is in page space. */
function appendToPage(doc: PDFDocument, page: PDFDict, ops: Operation[], added: Operation[]): void {
  writePage(doc, page, [op("q"), ...ops, op("Q"), ...added]);
}

/** Draw a picture on a page, in `rect` (its proportions kept), as the page's own content. */
export async function addImage(pdf: Pdf, index: number, rect: Rect, image: { bytes: Uint8Array; type: "png" | "jpeg" }, opts: EditOptions = {}): Promise<{ pdf: Pdf; id: string }> {
  const r = await editPdf(
    pdf,
    async (doc) => {
      const { page, ops } = pageContent(doc, index);
      const img = await embedImage(doc, image);
      const xo = ownResources(doc, page).lookup(PDFName.of("XObject")) as PDFDict;
      const name = freeName(xo, "EdIm");
      xo.set(PDFName.of(name), img.ref);
      const [x0, y0, x1, y1] = fitted(rect, img.width, img.height);
      appendToPage(doc, page, ops, [op("q"), op("cm", N(x1 - x0), N(0), N(0), N(y1 - y0), N(x0), N(y0)), op("Do", { t: "name", v: name, raw: name }), op("Q")]);
      return modelOf(doc, index).read.images.length - 1;
    },
    { needs: "modifying", ...opts },
  );
  return { pdf: r.pdf, id: `i${r.result}` };
}

/** Write text on a page as the page's own content: lines from the top-left of `rect`, wrapped to its width. */
export async function addText(pdf: Pdf, index: number, rect: Rect, text: string, style: Style & { size?: number; color?: Rgb; align?: Align } = {}, opts: EditOptions = {}): Promise<Pdf> {
  return (
    await editPdf(
      pdf,
      async (doc) => {
        const { page, ops } = pageContent(doc, index);
        const fontDict = ownResources(doc, page).lookup(PDFName.of("Font")) as PDFDict;
        const size = style.size ?? 12;
        const setter = await new Fonts(doc).typeset([text], style, freeName(fontDict, "Ed"));
        for (const [name, ref] of Object.entries(setter.resources)) fontDict.set(PDFName.of(name), ref);
        const width = rect[2] - rect[0];
        const lines = setter.wrap(text, size, width);
        const align = style.align ?? (setter.direction(text) === "rtl" ? "right" : "left");
        const c = style.color ?? [0, 0, 0];
        const parts = [`${c[0]} ${c[1]} ${c[2]} rg`, "BT"];
        lines.forEach((line, k) => {
          const w = setter.width(line, size);
          const x = align === "center" ? rect[0] + (width - w) / 2 : align === "right" ? rect[2] - w : rect[0];
          parts.push(setter.show(line, size, x, rect[3] - size * 0.9 - k * size * 1.2));
        });
        parts.push("ET");
        appendToPage(doc, page, ops, [op("q"), ...parseContent(new TextEncoder().encode(parts.join("\n"))), op("Q")]);
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

