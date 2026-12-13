/**
 * A PDF COMPOSED FROM A LAID-OUT PAGE: pages of text runs, rectangles, lines and pictures, each at the place a layout
 * measured. An app that lays its pages out itself (the docs editor's sheets) writes them here, so the PDF breaks
 * where the app does and nowhere else.
 *
 * Text is drawn in Noto fonts (SIL Open Font License 1.1: embedding is allowed), each embedded as a subset of the glyphs
 * the document uses, with a ToUnicode map, so the file looks the same in any reader and its words can be found and
 * copied. Sans, serif and monospace have regular, bold and (monospace: slanted) italic faces; a character the face lacks
 * is set in the Noto face of its script (Arabic, Hebrew, Devanagari, Chinese and Japanese, Korean), else in Noto Sans.
 * A character no face has is drawn as "?". The standard fonts are not used.
 *
 * A link is a real PDF link annotation over its box (a URI action), so a reader can click it in the exported file.
 *
 * Units are PDF points, measured from the page's top left (the layout's own direction); this module turns them over.
 * Its own entry (`@commandagi/app-pdf/compose`), so an app that composes does not load the PDF reader.
 */
import { PDFDocument, PDFString, degrees, rgb, type PDFFont, type PDFImage, type PDFPage } from "@cantoo/pdf-lib";
import fontkit from "@cantoo/fontkit";
import { readFace, type Face as FontFace } from "./fontfiles";

export type Rgb = [number, number, number];
export type Face = "sans" | "serif" | "mono";

export type ComposeItem =
  /** A run of text on one line; `y` is its baseline. */
  | { kind: "text"; x: number; y: number; size: number; text: string; face: Face; bold?: boolean; italic?: boolean; color?: Rgb }
  | { kind: "rect"; x: number; y: number; w: number; h: number; fill?: Rgb; stroke?: Rgb; lineWidth?: number; ellipse?: boolean }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; color: Rgb; width: number }
  /** PNG or JPEG bytes. */
  | { kind: "image"; x: number; y: number; w: number; h: number; bytes: Uint8Array }
  /** An absolute URI (http, https, mailto) the box opens: a real link annotation, invisible over its box. */
  | { kind: "link"; x: number; y: number; w: number; h: number; url: string };

export interface ComposePage {
  width: number;
  height: number;
  items: ComposeItem[];
}

const color = (c: Rgb | undefined) => (c ? rgb(c[0], c[1], c[2]) : undefined);

interface Glyphs {
  hasGlyphForCodePoint(cp: number): boolean;
}
const glyphCache = new Map<FontFace, Promise<Glyphs>>();
const glyphsOf = (face: FontFace): Promise<Glyphs> => {
  let p = glyphCache.get(face);
  if (!p) glyphCache.set(face, (p = readFace(face).then((b) => fontkit.create(b as never) as unknown as Glyphs)));
  return p;
};

/** The face of the item's own family, weight and slant (monospace has no italic file: it is slanted when drawn). */
function ownFace(face: Face, bold: boolean, italic: boolean): FontFace {
  if (face === "mono") return bold ? "mono-bold" : "mono";
  return `${face}${bold ? "-bold" : ""}${italic ? "-italic" : ""}` as FontFace;
}

/** The faces worth trying for a character, best first: the item's own, then its script's, then Noto Sans. */
function candidates(ch: string, own: FontFace, bold: boolean): FontFace[] {
  const b = bold ? "-bold" : "";
  const script: FontFace[] = /\p{Script=Arabic}/u.test(ch) ? [`arabic${b}` as FontFace]
    : /\p{Script=Hebrew}/u.test(ch) ? [`hebrew${b}` as FontFace]
    : /\p{Script=Devanagari}/u.test(ch) ? [`devanagari${b}` as FontFace]
    : /\p{Script=Hangul}/u.test(ch) ? [`korean${b}` as FontFace]
    : [`cjk${b}` as FontFace, `korean${b}` as FontFace];
  return [own, ...script, `sans${b}` as FontFace];
}

/** The text as runs, each in the first face that has its characters (a space or a mark stays with the run before it). */
async function runsOf(text: string, own: FontFace, bold: boolean): Promise<{ face: FontFace; text: string }[]> {
  const runs: { face: FontFace; text: string }[] = [];
  for (const ch of text.replace(/\t/g, " ")) {
    let found: FontFace | null = null;
    const last = runs[runs.length - 1];
    if (last && /[\p{White_Space}\p{Mn}\p{Cf}]/u.test(ch)) found = last.face;
    else
      for (const face of candidates(ch, own, bold))
        if ((await glyphsOf(face)).hasGlyphForCodePoint(ch.codePointAt(0)!)) {
          found = face;
          break;
        }
    const face = found ?? own;
    const piece = found ? ch : "?";
    if (last && last.face === face) last.text += piece;
    else runs.push({ face, text: piece });
  }
  return runs;
}

/**
 * The pages as JSON, for a layout made in one place and composed in another (a headless browser lays the editor's
 * sheets out; Node writes the file). A picture's bytes travel as base64.
 */
export function pagesToJson(pages: readonly ComposePage[]): string {
  const base64 = (b: Uint8Array) => {
    let s = "";
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(s);
  };
  return JSON.stringify(pages, (_k, v) => (v instanceof Uint8Array ? { base64: base64(v) } : v));
}

/** The pages `pagesToJson` wrote. */
export function pagesFromJson(json: string): ComposePage[] {
  return JSON.parse(json, (_k, v) => (v && typeof v === "object" && typeof v.base64 === "string" && Object.keys(v).length === 1 ? Uint8Array.from(atob(v.base64), (c) => c.charCodeAt(0)) : v)) as ComposePage[];
}

/** The PDF of `pages`, with `title` in its information. */
export async function composePdf(pages: readonly ComposePage[], opts: { title?: string } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (opts.title) doc.setTitle(opts.title);
  doc.registerFontkit(fontkit as never);
  const fonts = new Map<FontFace, Promise<PDFFont>>();
  const fontOf = (face: FontFace): Promise<PDFFont> => {
    let f = fonts.get(face);
    if (!f) fonts.set(face, (f = readFace(face).then((bytes) => doc.embedFont(bytes, { subset: true }))));
    return f;
  };
  const images = new Map<Uint8Array, PDFImage>();
  const imageOf = async (bytes: Uint8Array) => {
    let img = images.get(bytes);
    if (!img) images.set(bytes, (img = bytes[0] === 0xff && bytes[1] === 0xd8 ? await doc.embedJpg(bytes) : await doc.embedPng(bytes)));
    return img;
  };
  for (const p of pages) {
    const page: PDFPage = doc.addPage([p.width, p.height]);
    const Y = (y: number) => p.height - y;
    for (const it of p.items) {
      switch (it.kind) {
        case "text": {
          const own = ownFace(it.face, !!it.bold, !!it.italic);
          // Monospace has no italic file: the regular face, slanted 12 degrees as an oblique.
          const slant = it.face === "mono" && it.italic ? degrees(12) : undefined;
          let x = it.x;
          for (const run of await runsOf(it.text, own, !!it.bold)) {
            if (!run.text.trim()) {
              x += (await fontOf(run.face)).widthOfTextAtSize(run.text, it.size);
              continue;
            }
            const font = await fontOf(run.face);
            page.drawText(run.text, { x, y: Y(it.y), size: it.size, font, color: color(it.color) ?? rgb(0, 0, 0), ...(slant ? { xSkew: slant } : {}) });
            x += font.widthOfTextAtSize(run.text, it.size);
          }
          break;
        }
        case "rect": {
          const style = { color: color(it.fill), borderColor: color(it.stroke), borderWidth: it.stroke ? (it.lineWidth ?? 1) : 0 };
          if (it.ellipse) page.drawEllipse({ x: it.x + it.w / 2, y: Y(it.y + it.h / 2), xScale: it.w / 2, yScale: it.h / 2, ...style });
          else page.drawRectangle({ x: it.x, y: Y(it.y + it.h), width: it.w, height: it.h, ...style });
          break;
        }
        case "line":
          page.drawLine({ start: { x: it.x1, y: Y(it.y1) }, end: { x: it.x2, y: Y(it.y2) }, thickness: it.width, color: color(it.color)! });
          break;
        case "image":
          page.drawImage(await imageOf(it.bytes), { x: it.x, y: Y(it.y + it.h), width: it.w, height: it.h });
          break;
        case "link": {
          // A /Link annotation with a URI action: what a reader makes clickable. No border and no contents, so the
          // page draws it: the text or picture under it stays as the layout drew it.
          const annot = doc.context.obj({
            Type: "Annot",
            Subtype: "Link",
            Rect: [it.x, Y(it.y + it.h), it.x + it.w, Y(it.y)],
            Border: [0, 0, 0],
            A: { Type: "Action", S: "URI", URI: PDFString.of(it.url) },
          });
          page.node.addAnnot(doc.context.register(annot));
          break;
        }
      }
    }
  }
  return doc.save();
}
