/**
 * TYPE 3 GLYPHS (ISO 32000-2 §9.6.4): each glyph is a content stream of its own (a CharProc), named through the
 * font's /Encoding. Its extent is what it says with d1 (a bounding box), or, with d0, what its paths and pictures
 * cover. Redaction reads it so a glyph that draws beyond its advance (a swash, a picture glyph) is removed when its ink
 * reaches a mark, not only when its advance box does.
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFStream, decodePDFRawStream, type PDFContext } from "@cantoo/pdf-lib";
import type { Rect } from "./document.ts";
import { parseContent } from "./content.ts";

type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const at = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** The glyph's box in glyph space, from its procedure. */
function procBox(bytes: Uint8Array): Rect | null {
  const ops = parseContent(bytes);
  const num = (o: { t: string; v?: unknown } | undefined) => (o?.t === "num" ? (o.v as number) : 0);
  const first = ops[0];
  if (first?.op === "d1" && first.args.length >= 6) {
    const [, , x0, y0, x1, y1] = first.args.map(num) as [number, number, number, number, number, number];
    return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  }
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const stack: M[] = [];
  const pts: [number, number][] = [];
  for (const o of ops) {
    const a = o.args.map(num);
    switch (o.op) {
      case "q":
        stack.push(ctm);
        break;
      case "Q":
        ctm = stack.pop() ?? ctm;
        break;
      case "cm":
        ctm = mul(a as M, ctm);
        break;
      case "m":
      case "l":
        pts.push(at(ctm, a[0]!, a[1]!));
        break;
      case "c":
        pts.push(at(ctm, a[0]!, a[1]!), at(ctm, a[2]!, a[3]!), at(ctm, a[4]!, a[5]!));
        break;
      case "v":
      case "y":
        pts.push(at(ctm, a[0]!, a[1]!), at(ctm, a[2]!, a[3]!));
        break;
      case "re":
        pts.push(at(ctm, a[0]!, a[1]!), at(ctm, a[0]! + a[2]!, a[1]! + a[3]!), at(ctm, a[0]!, a[1]! + a[3]!), at(ctm, a[0]! + a[2]!, a[1]!));
        break;
      case "Do":
      case "BI":
        // A picture fills the unit square of its matrix.
        pts.push(at(ctm, 0, 0), at(ctm, 1, 0), at(ctm, 0, 1), at(ctm, 1, 1));
        break;
    }
  }
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * For a Type 3 font: each code's glyph box in text space per unit of font size (FontMatrix applied), or null when its
 * procedure draws nothing or the font has no procedure for it. Null for a font that is not Type 3.
 */
export function type3Boxes(context: PDFContext, font: PDFDict): ((code: number) => Rect | null) | null {
  if ((font.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() !== "Type3") return null;
  const fm = font.lookup(PDFName.of("FontMatrix"));
  const matrix = (fm instanceof PDFArray ? fm.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : [0.001, 0, 0, 0.001, 0, 0]) as M;
  const procs = font.lookup(PDFName.of("CharProcs"));
  // Code → glyph name: /Differences over no base (a Type 3 font's encoding has only its differences).
  const names = new Map<number, string>();
  const enc = font.lookup(PDFName.of("Encoding"));
  const diffs = enc instanceof PDFDict ? enc.lookup(PDFName.of("Differences")) : undefined;
  if (diffs instanceof PDFArray) {
    let code = 0;
    for (const d of diffs.asArray()) {
      if (d instanceof PDFNumber) code = d.asNumber();
      else if (d instanceof PDFName) names.set(code++, d.decodeText());
    }
  }
  const cache = new Map<number, Rect | null>();
  return (code) => {
    if (cache.has(code)) return cache.get(code)!;
    let box: Rect | null = null;
    const name = names.get(code);
    const proc = name && procs instanceof PDFDict ? context.lookup(procs.get(PDFName.of(name))) : undefined;
    if (proc instanceof PDFStream) {
      try {
        const g = procBox(proc instanceof PDFRawStream ? decodePDFRawStream(proc).decode() : proc.getContents());
        if (g) {
          const c = [at(matrix, g[0], g[1]), at(matrix, g[2], g[1]), at(matrix, g[0], g[3]), at(matrix, g[2], g[3])];
          box = [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))];
        }
      } catch {
        box = null;
      }
    }
    cache.set(code, box);
    return box;
  };
}
