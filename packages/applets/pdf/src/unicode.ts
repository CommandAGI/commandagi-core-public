/**
 * TEXT IN EVERY SCRIPT. The 14 standard fonts hold Latin-1 only; text in any other script is written with the Noto
 * fonts (SIL Open Font License), embedded as subsets of the glyphs used (pdf-lib's subsetter, fontkit's shaping), with
 * a ToUnicode map so the words can be found, copied and read by other readers.
 *
 *   faces     Noto Sans and Serif (Latin, Greek, Cyrillic; regular and bold), Noto Sans Arabic, Hebrew and
 *             Devanagari (regular and bold), Noto Sans SC (Chinese and Japanese) and Noto Sans KR (Korean), regular
 *             and bold. Local assets: Node reads them from their packages, the browser from `<assets>/pdf/fonts/`.
 *   order     each line goes through the Unicode bidirectional algorithm (bidi-js): runs at an odd level are shaped
 *             right to left (fontkit joins Arabic and orders the glyphs), and the runs are placed in visual order.
 *   choice    a text the standard font can write stays in the standard font (smaller, and what it was before); any
 *             other text is set in Noto throughout, each character in the first face that has its glyph.
 */
import { StandardFonts, type PDFDocument, type PDFFont, type PDFRef } from "@cantoo/pdf-lib";
import { Encodings } from "@cantoo/pdf-lib/standard-fonts";
import fontkit from "@cantoo/fontkit";
import bidiFactory from "bidi-js";
import { FACE_NAMES, readFace, type Face } from "./fontfiles.ts";

export type { Face };

/** The family a person picks: the run's own font, or one of these. */
export type Family = "sans" | "serif" | "mono";
export interface Style {
  family?: Family;
  bold?: boolean;
  italic?: boolean;
}

const fkCache = new Map<Face, Promise<FkFont>>();

interface FkFont {
  hasGlyphForCodePoint(cp: number): boolean;
}

function fkFace(face: Face): Promise<FkFont> {
  let p = fkCache.get(face);
  if (!p) {
    p = readFace(face).then((b) => fontkit.create(b as never) as unknown as FkFont);
    fkCache.set(face, p);
    p.catch(() => fkCache.delete(face));
  }
  return p;
}

/** The faces worth trying for a character, best first (by its script; the rest by the family asked for). */
function candidates(ch: string, style: Style): Face[] {
  const b = style.bold ? "-bold" : "";
  const latin = (style.family === "serif" ? `serif${b}` : `sans${b}`) as Face;
  if (/\p{Script=Arabic}/u.test(ch)) return [`arabic${b}` as Face];
  if (/\p{Script=Hebrew}/u.test(ch)) return [`hebrew${b}` as Face];
  if (/\p{Script=Devanagari}/u.test(ch)) return [`devanagari${b}` as Face];
  if (/\p{Script=Hangul}/u.test(ch)) return [`korean${b}` as Face, "korean"];
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}　-〿＀-￯]/u.test(ch)) return [`cjk${b}` as Face, `korean${b}` as Face, "cjk", "korean"];
  return [latin, "sans", "cjk"];
}

const bidi = bidiFactory();
const STANDARD: Record<Family, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  mono: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};
export const standardOf = (s: Style): StandardFonts => STANDARD[s.family ?? "sans"][(s.bold ? 1 : 0) + (s.italic ? 2 : 0)]!;

/** One piece of a line in one font, in visual order: what `Tj` shows. */
export interface Piece {
  font: PDFFont;
  /** The resource name the setter gave the font. */
  name: string;
  text: string;
  /** Width in points at size 1. */
  width: number;
}

/** Text set in the fonts it needs, ready to draw (the fonts are embedded in the document being edited). */
export interface Setter {
  /** True: everything is in one standard font. */
  standard: boolean;
  /** The faces used ("Helvetica", "Noto Sans", "Noto Sans SC" …), for a person to read. */
  faces: string[];
  /** The fonts by the resource names `show` uses. */
  resources: Record<string, PDFRef>;
  width(text: string, size: number): number;
  /** Lines that fit `width` (words kept whole; a word wider than the line is broken; CJK breaks between characters). */
  wrap(text: string, size: number, width: number): string[];
  /** The line's pieces, in visual order. */
  pieces(line: string): Piece[];
  /** Operators that draw one line with its left end at (x, y) on the baseline; inside BT … ET. */
  show(line: string, size: number, x: number, y: number): string;
  /** "rtl" when the text's first strong character is right to left. */
  direction(text: string): "ltr" | "rtl";
}

const NAMES = FACE_NAMES;
const n = (x: number) => (Math.round(x * 1000) / 1000).toString();
const fmt = n;

/** Whether the standard fonts (WinAnsi) write this text, without a substitute glyph. */
export function standardWrites(text: string): boolean {
  for (const ch of text.replace(/\r?\n/g, "")) if (!Encodings.WinAnsi.canEncodeUnicodeCodePoint(ch.codePointAt(0)!)) return false;
  return true;
}

/**
 * The fonts one edit draws with, embedded in its document once each: the standard fonts, and the Noto faces as
 * subsets (pdf-lib subsets at write time, to the glyphs every setter of this edit used).
 */
export class Fonts {
  private doc: PDFDocument;
  private std = new Map<StandardFonts, Promise<PDFFont>>();
  private faces = new Map<Face, Promise<PDFFont>>();
  constructor(doc: PDFDocument) {
    this.doc = doc;
  }
  get(name: StandardFonts): Promise<PDFFont> {
    let f = this.std.get(name);
    if (!f) this.std.set(name, (f = this.doc.embedFont(name)));
    return f;
  }
  face(face: Face): Promise<PDFFont> {
    let f = this.faces.get(face);
    if (!f) {
      this.doc.registerFontkit(fontkit as never);
      this.faces.set(face, (f = readFace(face).then((b) => this.doc.embedFont(b, { subset: true }))));
    }
    return f;
  }
  /**
   * One font that writes all of `text` (a form field's appearance holds one font): a standard font when it can, else
   * the first Noto face that has every glyph; refused by name when no one face has them all.
   */
  async single(text: string, style: Style = {}): Promise<PDFFont> {
    if (standardWrites(text)) return this.get(standardOf(style));
    const chars = [...new Set([...text.replace(/[\p{White_Space}\p{Cf}]/gu, "")])];
    const b = style.bold ? "-bold" : "";
    const order = [...new Set([...chars.flatMap((c) => candidates(c, style).slice(0, 1)), `sans${b}`, `cjk${b}`, `korean${b}`, "sans", "cjk", "korean"] as Face[])];
    for (const face of order) {
      const fk = await fkFace(face);
      if (chars.every((c) => fk.hasGlyphForCodePoint(c.codePointAt(0)!))) return this.face(face);
    }
    throw new Error(`"${text.slice(0, 40)}" mixes scripts no one font this app ships holds; a form field is drawn in one font`);
  }
  /**
   * A setter for these texts in this style, every font they need embedded. `prefix` names the fonts in the resources
   * (`/<prefix>0`, `/<prefix>1` …) so they do not collide with names already there.
   */
  async typeset(texts: string[], style: Style = {}, prefix = "U"): Promise<Setter> {
    const all = texts.join("\n");
    if (standardWrites(all)) return standardSetter(await this.get(standardOf(style)), `${prefix}0`, NAMES_STD(standardOf(style)));
    // The face of each character: the first candidate that has its glyph.
    const faceOf = new Map<string, Face>();
    for (const ch of new Set([...all.replace(/[\r\n]/g, "")])) {
      let found: Face | null = null;
      for (const face of candidates(ch, style)) {
        if ((await fkFace(face)).hasGlyphForCodePoint(ch.codePointAt(0)!)) {
          found = face;
          break;
        }
      }
      if (!found) {
        // A space, a joiner or a mark the faces lack draws nothing; any other character cannot be written.
        if (/[\p{White_Space}\p{Cf}\p{Mn}]/u.test(ch)) continue;
        throw new Error(`no font this app ships has the character "${ch}" (U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`);
      }
      faceOf.set(ch, found);
    }
    const fonts = new Map<Face, Embedded>();
    for (const face of new Set(faceOf.values())) {
      const fk = await fkFace(face);
      const covers = new Set([...faceOf.keys()].filter((ch) => fk.hasGlyphForCodePoint(ch.codePointAt(0)!)));
      fonts.set(face, { font: await this.face(face), name: `${prefix}${fonts.size}`, covers });
    }
    const latin = (style.family === "serif" ? (style.bold ? "serif-bold" : "serif") : style.bold ? "sans-bold" : "sans") as Face;
    return unicodeSetter(fonts, faceOf, latin);
  }
}

/** One setter, for an edit that draws one text. */
export const typesetter = (doc: PDFDocument, texts: string[], style: Style = {}, prefix = "U"): Promise<Setter> => new Fonts(doc).typeset(texts, style, prefix);

const NAMES_STD = (f: StandardFonts) => String(f).replace(/-/g, " ");

function standardSetter(font: PDFFont, name: string, label: string): Setter {
  const width = (text: string, size: number) => font.widthOfTextAtSize(text, size);
  return {
    standard: true,
    faces: [label],
    resources: { [name]: font.ref },
    width,
    wrap: (text, size, w) => wrapWith(text, (s) => width(s, size), w),
    pieces: (line) => [{ font, name, text: line, width: width(line, 1) }],
    show: (line, size, x, y) => (line ? `/${name} ${n(size)} Tf 1 0 0 1 ${n(x)} ${n(y)} Tm ${font.encodeText(line).toString()} Tj` : ""),
    direction: () => "ltr",
  };
}

interface Embedded {
  font: PDFFont;
  name: string;
  /** The characters of the text this face has glyphs for. */
  covers: Set<string>;
}

function unicodeSetter(fonts: Map<Face, Embedded>, faceOf: Map<string, Face>, latin: Face): Setter {
  const fallback = fonts.get(latin) ?? [...fonts.values()][0]!;
  const pieces = (line: string): Piece[] => {
    if (!line) return [];
    const { levels } = bidi.getEmbeddingLevels(line, "auto");
    const chars = [...line];
    // Runs of one level and one font, in logical order; neutrals keep the font before them.
    const runs: { level: number; f: Embedded; text: string }[] = [];
    let at = 0;
    let prevFont: Embedded | null = null;
    for (const ch of chars) {
      const level = levels[at]!;
      // A space, a digit or a punctuation mark stays in the font in use when that font has it.
      const neutral = /[\p{White_Space}\p{P}\p{N}\p{S}]/u.test(ch);
      const own = faceOf.get(ch);
      const f: Embedded = prevFont && (neutral || !own) && (prevFont.covers.has(ch) || !own) ? prevFont : own ? fonts.get(own)! : (prevFont ?? fallback);
      const last = runs[runs.length - 1];
      if (last && last.level === level && last.f === f) last.text += ch;
      else runs.push({ level, f, text: ch });
      prevFont = f;
      at += ch.length;
    }
    // Rule L2 of the bidirectional algorithm over runs: from the highest level down to the lowest odd one, reverse
    // each sequence of runs at that level or higher.
    const max = Math.max(...runs.map((r) => r.level));
    const minOdd = Math.min(...runs.map((r) => r.level).filter((l) => l % 2 === 1), Infinity);
    for (let lvl = max; lvl >= minOdd && lvl > 0; lvl--) {
      for (let i = 0; i < runs.length; ) {
        if (runs[i]!.level < lvl) {
          i++;
          continue;
        }
        let j = i;
        while (j < runs.length && runs[j]!.level >= lvl) j++;
        runs.splice(i, j - i, ...runs.slice(i, j).reverse());
        i = j;
      }
    }
    return runs.map((r) => {
      let text = r.text;
      // fontkit orders an Arabic or Hebrew run itself; a right-to-left run of neutrals is reversed (and mirrored) here.
      if (r.level % 2 === 1 && !/[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(text)) text = [...text].reverse().map((c) => bidi.getMirroredCharacter(c) ?? c).join("");
      return { font: r.f.font, name: r.f.name, text, width: r.f.font.widthOfTextAtSize(text, 1) };
    });
  };
  const width = (text: string, size: number) => pieces(text).reduce((s, p) => s + p.width, 0) * size;
  return {
    standard: false,
    faces: [...fonts.keys()].map((f) => NAMES[f]),
    resources: Object.fromEntries([...fonts.values()].map((f) => [f.name, f.font.ref])),
    width,
    wrap: (text, size, w) => wrapWith(text, (s) => width(s, size), w),
    pieces,
    show: (line, size, x, y) => {
      const out: string[] = [];
      let cx = x;
      for (const p of pieces(line)) {
        const at = `/${p.name} ${fmt(size)} Tf 1 0 0 1 ${fmt(cx)} ${fmt(y)} Tm`;
        // Shaping maps characters to glyphs many to many (an Arabic letter drawn as a dotless form and a dot another
        // letter shares; an Indic vowel sign drawn before its consonant): the words are said beside the glyphs. Right
        // to left, each cluster says its own letters where it is drawn, so a reader puts them in order as it does
        // the glyphs; left to right, the piece says its words once.
        const clusters = RIGHT_TO_LEFT.test(p.text) ? clustersOf(p.font, p.text) : null;
        if (clusters) out.push(`${at} ${clusters.map((c) => `/Span <</ActualText ${utf16(c.text)}>> BDC <${c.hex}> Tj EMC`).join(" ")}`);
        else if (REORDERED.test(p.text)) out.push(`/Span <</ActualText ${utf16(p.text)}>> BDC ${at} ${hexOf(p.font, p.text)} Tj EMC`);
        else out.push(`${at} ${hexOf(p.font, p.text)} Tj`);
        cx += p.width * size;
      }
      return out.join("\n");
    },
    direction: (text) => (bidi.getEmbeddingLevels(text, "auto").paragraphs[0]?.level ?? 0) % 2 ? "rtl" : "ltr",
  };
}

const hexOf = (font: PDFFont, text: string) => font.encodeText(text).toString();
const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Hebrew}]/u;
const REORDERED = /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}]/u;
interface FkGlyph {
  id: number;
  codePoints: number[];
}
interface Embedder {
  font: { layout(text: string, features?: unknown): { glyphs: FkGlyph[]; direction: string }; getGlyph(id: number, cps?: number[]): FkGlyph };
  fontFeatures?: unknown;
  subset: { includeGlyph(g: FkGlyph): number };
  glyphs: FkGlyph[];
  glyphIdMap: Map<number, number>;
  glyphCache: { invalidate(): void };
}

/**
 * A run's glyphs in clusters (a letter and the marks drawn with it), each with the letters it draws, in the order
 * drawn; the glyphs are taken into the font's subset. fontkit makes one glyph object per glyph number and keeps the
 * letters of its first use, so the run is laid out here with a glyph object for each use. Null: not a subset font.
 */
function clustersOf(font: PDFFont, text: string): { text: string; hex: string }[] | null {
  const emb = (font as unknown as { embedder?: Embedder }).embedder;
  if (!emb?.font?.layout || !emb.subset || !emb.glyphIdMap) return null;
  const fk = emb.font;
  const shared = fk.getGlyph;
  fk.getGlyph = function (this: unknown, id: number, cps: number[] = []) {
    return Object.create(shared.call(this, id, cps) as object, { codePoints: { value: [...cps], enumerable: true } }) as FkGlyph;
  };
  let run;
  try {
    run = fk.layout(text, emb.fontFeatures);
  } finally {
    delete (fk as { getGlyph?: unknown }).getGlyph;
    if (fk.getGlyph !== shared) fk.getGlyph = shared;
  }
  const rtl = run.direction === "rtl";
  const clusters: { glyphs: FkGlyph[]; text: string }[] = [];
  for (const g of rtl ? [...run.glyphs].reverse() : run.glyphs) {
    if (g.codePoints.length || !clusters.length) clusters.push({ glyphs: [g], text: String.fromCodePoint(...g.codePoints) });
    else clusters[clusters.length - 1]!.glyphs.push(g);
  }
  const drawn = rtl ? clusters.reverse().map((c) => ({ ...c, glyphs: c.glyphs.reverse() })) : clusters;
  const out = drawn.map((c) => ({
    text: c.text,
    hex: c.glyphs
      .map((g) => {
        const id = emb.subset.includeGlyph(g);
        emb.glyphs[id - 1] = g;
        emb.glyphIdMap.set(g.id, id);
        return id.toString(16).padStart(4, "0");
      })
      .join(""),
  }));
  emb.glyphCache.invalidate();
  return out;
}

/** A text string as UTF-16BE with its byte order mark, in hex (ISO 32000-2 §7.9.2.2). */
export function utf16(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return `<${hex}>`;
}

/**
 * Break text into lines no wider than `max` by `measure` (the first line `first`: a paragraph's indent): words whole
 * where they fit; ideographs break anywhere.
 */
export function wrapWith(text: string, measure: (s: string) => number, max: number, first = max): string[] {
  const lines: string[] = [];
  const limit = () => (lines.length ? max : first);
  for (const para of text.split(/\r?\n/)) {
    // Tokens: a run of spaces, a word, or one ideograph (CJK has no spaces between words).
    const tokens = para.match(/\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]+/gu) ?? [""];
    let line = "";
    for (const tok of tokens) {
      const next = line + tok;
      if (line.trim() && measure(next.trimEnd()) > limit()) {
        lines.push(line.trimEnd());
        line = tok.trimStart();
      } else line = next;
      // A word wider than the line: broken where it must be.
      while (measure(line) > limit() && [...line].length > 1) {
        const cs = [...line];
        let k = cs.length - 1;
        while (k > 1 && measure(cs.slice(0, k).join("")) > limit()) k--;
        lines.push(cs.slice(0, k).join(""));
        line = cs.slice(k).join("");
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
