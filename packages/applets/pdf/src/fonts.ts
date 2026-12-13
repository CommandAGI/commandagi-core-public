/**
 * WHERE EACH GLYPH OF A FONT GOES (ISO 32000-2 §9.2.4, §9.6, §9.7): how a shown string splits into character codes,
 * each code's advance width, and the glyphs' height above and below the baseline. Redaction finds the glyphs under a
 * mark with this. A font whose codes or widths cannot be read here says so (`exact: false`), and redaction then
 * removes a whole string that may reach a mark rather than guess where its glyphs are.
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFStream, decodePDFRawStream, type PDFContext } from "@cantoo/pdf-lib";
import { Encodings, Font as StandardFont } from "@cantoo/pdf-lib/standard-fonts";

export interface FontMetrics {
  /** Split a string's bytes into codes: [code, byte length]. */
  codes(bytes: Uint8Array): [number, number][];
  /** A code's advance in text space units per unit of font size (glyph width / 1000 for most fonts). */
  width(code: number): number;
  /** Lowest and highest extent of the glyphs, per unit of font size. */
  descent: number;
  ascent: number;
  /** Widths and codes are known; false: positions are estimates. */
  exact: boolean;
  /** Vertical writing (Identity-V and the like): advances go down. */
  vertical: boolean;
  /** A Type 3 font's FontMatrix (glyph space to text space); null for the others. */
  matrix: number[] | null;
}

const STANDARD = new Set(["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique", "Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique", "Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic", "Symbol", "ZapfDingbats"]);
const ALIASES: Record<string, string> = { Arial: "Helvetica", "Arial,Bold": "Helvetica-Bold", "Arial,Italic": "Helvetica-Oblique", "Arial,BoldItalic": "Helvetica-BoldOblique", TimesNewRoman: "Times-Roman", "TimesNewRoman,Bold": "Times-Bold", "TimesNewRoman,Italic": "Times-Italic", CourierNew: "Courier", "CourierNew,Bold": "Courier-Bold" };

/** WinAnsi code → glyph name (from pdf-lib's encoding, inverted). */
const WIN_ANSI: Map<number, string> = (() => {
  const m = new Map<number, string>();
  const enc = Encodings.WinAnsi as unknown as { unicodeMappings: Record<number, [number, string]> };
  for (const [code, name] of Object.values(enc.unicodeMappings)) if (!m.has(code)) m.set(code, name);
  return m;
})();
/** StandardEncoding differs from WinAnsi in the printable ASCII range only at two quotes. */
const standardName = (code: number) => (code === 0x27 ? "quoteright" : code === 0x60 ? "quoteleft" : code < 128 ? WIN_ANSI.get(code) : undefined);

function nums(a: unknown): number[] | null {
  return a instanceof PDFArray ? a.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : null;
}

function descriptorExtent(d: PDFDict | undefined, matrixScale = 0.001): { ascent: number; descent: number } {
  const fd = d?.lookup(PDFName.of("FontDescriptor"));
  let ascent = 0.95, descent = -0.25;
  if (fd instanceof PDFDict) {
    const a = (fd.lookup(PDFName.of("Ascent")) as PDFNumber | undefined)?.asNumber();
    const de = (fd.lookup(PDFName.of("Descent")) as PDFNumber | undefined)?.asNumber();
    const bbox = nums(fd.lookup(PDFName.of("FontBBox")));
    if (a) ascent = a * matrixScale;
    else if (bbox) ascent = bbox[3]! * matrixScale;
    if (de) descent = de * matrixScale;
    else if (bbox) descent = bbox[1]! * matrixScale;
  }
  // Accents and descenders can pass the stated metrics a little: a margin, so a glyph near a mark counts as under it.
  return { ascent: Math.max(ascent, 0.7) + 0.05, descent: Math.min(descent, -0.15) - 0.05 };
}

/** The codespace ranges of an embedded CMap: byte lengths with their low and high bounds. */
function codespace(stream: PDFStream): { len: number; lo: number; hi: number }[] {
  const text = new TextDecoder("latin1").decode(stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents());
  const out: { len: number; lo: number; hi: number }[] = [];
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g))
    for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) out.push({ len: m[1]!.length / 2, lo: parseInt(m[1]!, 16), hi: parseInt(m[2]!, 16) });
  return out;
}

export function fontMetrics(context: PDFContext, font: PDFDict | undefined): FontMetrics {
  const unknown: FontMetrics = { codes: (b) => [...b].map((c) => [c, 1] as [number, number]), width: () => 1, descent: -0.3, ascent: 1.0, exact: false, vertical: false, matrix: null };
  if (!font) return unknown;
  const subtype = (font.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText();
  if (subtype === "Type0") {
    const enc = font.lookup(PDFName.of("Encoding"));
    const desc = (font.lookup(PDFName.of("DescendantFonts")) as PDFArray | undefined)?.lookup(0);
    const cid = desc instanceof PDFDict ? desc : undefined;
    const dw = (cid?.lookup(PDFName.of("DW")) as PDFNumber | undefined)?.asNumber() ?? 1000;
    const widths = new Map<number, number>();
    const w = cid?.lookup(PDFName.of("W"));
    if (w instanceof PDFArray) {
      const a = w.asArray().map((x) => context.lookup(x));
      for (let i = 0; i < a.length; ) {
        const first = (a[i] as PDFNumber).asNumber();
        const next = a[i + 1];
        if (next instanceof PDFArray) {
          next.asArray().forEach((x, k) => widths.set(first + k, (context.lookup(x) as PDFNumber).asNumber()));
          i += 2;
        } else {
          const last = (next as PDFNumber).asNumber(), width = (a[i + 2] as PDFNumber).asNumber();
          for (let c = first; c <= last; c++) widths.set(c, width);
          i += 3;
        }
      }
    }
    const ext = descriptorExtent(cid);
    const encName = enc instanceof PDFName ? enc.decodeText() : null;
    let ranges: { len: number; lo: number; hi: number }[] | null = null;
    let identity = false;
    if (encName === "Identity-H" || encName === "Identity-V") identity = true;
    else if (enc instanceof PDFStream) ranges = codespace(enc);
    // A CID is the code only under Identity; otherwise widths by CID would need the CMap's mapping too.
    const exact = identity && !!cid;
    const codes = (b: Uint8Array): [number, number][] => {
      if (identity || !ranges?.length) {
        const out: [number, number][] = [];
        for (let i = 0; i + 1 < b.length; i += 2) out.push([(b[i]! << 8) | b[i + 1]!, 2]);
        if (b.length % 2) out.push([b[b.length - 1]!, 1]);
        return out;
      }
      const out: [number, number][] = [];
      for (let i = 0; i < b.length; ) {
        let taken = 0;
        for (let len = 1; len <= 4 && !taken; len++) {
          if (i + len > b.length) break;
          let v = 0;
          for (let k = 0; k < len; k++) v = (v << 8) | b[i + k]!;
          if (ranges.some((r) => r.len === len && v >= r.lo && v <= r.hi)) {
            out.push([v, len]);
            taken = len;
          }
        }
        if (!taken) {
          out.push([b[i]!, 1]);
          taken = 1;
        }
        i += taken;
      }
      return out;
    };
    return { codes, width: (c) => (widths.get(c) ?? dw) / 1000, ...ext, exact, vertical: encName === "Identity-V" || (enc instanceof PDFStream && /\/WMode\s+1/.test(new TextDecoder("latin1").decode(enc instanceof PDFRawStream ? decodePDFRawStream(enc).decode() : new Uint8Array()))), matrix: null };
  }
  const single = (b: Uint8Array): [number, number][] => [...b].map((c) => [c, 1] as [number, number]);
  if (subtype === "Type3") {
    const m = nums(font.lookup(PDFName.of("FontMatrix"))) ?? [0.001, 0, 0, 0.001, 0, 0];
    const first = (font.lookup(PDFName.of("FirstChar")) as PDFNumber | undefined)?.asNumber() ?? 0;
    const ws = nums(font.lookup(PDFName.of("Widths"))) ?? [];
    const bbox = nums(font.lookup(PDFName.of("FontBBox"))) ?? [0, -250, 1000, 1000];
    const sy = m[3] || m[0] || 0.001;
    return { codes: single, width: (c) => (ws[c - first] ?? 0) * m[0]!, ascent: bbox[3]! * sy + 0.05, descent: bbox[1]! * sy - 0.05, exact: ws.length > 0, vertical: false, matrix: m };
  }
  const first = (font.lookup(PDFName.of("FirstChar")) as PDFNumber | undefined)?.asNumber() ?? 0;
  const ws = nums(font.lookup(PDFName.of("Widths")));
  const ext = descriptorExtent(font);
  if (ws) {
    const fd = font.lookup(PDFName.of("FontDescriptor"));
    const missing = fd instanceof PDFDict ? ((fd.lookup(PDFName.of("MissingWidth")) as PDFNumber | undefined)?.asNumber() ?? 0) : 0;
    return { codes: single, width: (c) => (ws[c - first] ?? missing) / 1000, ...ext, exact: true, vertical: false, matrix: null };
  }
  // A standard 14 font without /Widths: the widths of its AFM, by glyph name through its encoding.
  const base = (font.lookup(PDFName.of("BaseFont")) as PDFName | undefined)?.decodeText().replace(/^[A-Z]{6}\+/, "") ?? "";
  const std = STANDARD.has(base) ? base : ALIASES[base];
  if (!std) return { ...unknown, ...ext };
  const afm = StandardFont.load(std as never);
  const enc = font.lookup(PDFName.of("Encoding"));
  const encName = enc instanceof PDFName ? enc.decodeText() : enc instanceof PDFDict ? (enc.lookup(PDFName.of("BaseEncoding")) as PDFName | undefined)?.decodeText() : undefined;
  const differences = new Map<number, string>();
  const diff = enc instanceof PDFDict ? enc.lookup(PDFName.of("Differences")) : undefined;
  if (diff instanceof PDFArray) {
    let code = 0;
    for (const x of diff.asArray()) {
      if (x instanceof PDFNumber) code = x.asNumber();
      else if (x instanceof PDFName) differences.set(code++, x.decodeText());
    }
  }
  const nameOf = (c: number) => differences.get(c) ?? (std === "Symbol" || std === "ZapfDingbats" ? undefined : encName === "WinAnsiEncoding" ? WIN_ANSI.get(c) : standardName(c));
  const builtIn = new Map<number, number>();
  if (std === "Symbol" || std === "ZapfDingbats") {
    const e = Encodings[std] as unknown as { unicodeMappings: Record<number, [number, string]> };
    for (const [code, name] of Object.values(e.unicodeMappings)) builtIn.set(code, (afm.getWidthOfGlyph(name) as number | undefined) ?? 0);
  }
  return {
    codes: single,
    width: (c) => {
      const name = nameOf(c);
      const w = name ? afm.getWidthOfGlyph(name) : builtIn.get(c);
      return (typeof w === "number" ? w : 0) / 1000;
    },
    ascent: ((afm.Ascender as number | undefined) ?? 750) / 1000 + 0.05,
    descent: ((afm.Descender as number | undefined) ?? -250) / 1000 - 0.05,
    exact: true,
    vertical: false,
    matrix: null,
  };
}
