/**
 * FONT SUBSETTING FOR COMPRESS. An embedded TrueType font (FontFile2) that is not a subset keeps only the glyphs the
 * file draws with it: the other glyphs are emptied (their outlines removed, their numbers kept), so every code and
 * glyph number in the file still means what it meant and no content stream changes. Tables a PDF reader does not
 * use (layout, kerning, digital signatures of the font) are dropped. The font is then named as a subset ("ABCDEF+").
 *
 * The glyphs a font draws are read from every content stream that uses it: the pages, form XObjects, annotation
 * appearances. Left whole: a font the form's default resources hold (a person may type new text in a field), a font
 * whose codes do not map to glyphs here (a non-Identity CMap, a simple font without a Unicode or symbol cmap), and
 * CFF and Type 1 programs.
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { Encodings } from "@cantoo/pdf-lib/standard-fonts";
import { parseContent, type Operand } from "./content.ts";
import { fontMetrics } from "./fonts.ts";
import { pageRefs } from "./organize.ts";

const bytesOf = (s: PDFStream) => (s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents());

/** Every code each font dictionary is drawn with, across the document. */
function codesByFont(doc: PDFDocument): Map<PDFDict, Set<number>> {
  const out = new Map<PDFDict, Set<number>>();
  const seen = new Set<PDFStream>();
  const visit = (stream: PDFStream, resources: PDFDict | undefined, depth: number) => {
    if (seen.has(stream) || depth > 10) return;
    seen.add(stream);
    let ops;
    try {
      ops = parseContent(bytesOf(stream));
    } catch {
      return;
    }
    const fonts = resources?.lookup(PDFName.of("Font"));
    const xobjects = resources?.lookup(PDFName.of("XObject"));
    let font: PDFDict | undefined;
    for (const o of ops) {
      if (o.op === "Tf") {
        const name = o.args[0]?.t === "name" ? o.args[0].v : "";
        const d = fonts instanceof PDFDict ? fonts.lookup(PDFName.of(name)) : undefined;
        font = d instanceof PDFDict ? d : undefined;
      } else if ((o.op === "Tj" || o.op === "TJ" || o.op === "'" || o.op === '"') && font) {
        let set = out.get(font);
        if (!set) out.set(font, (set = new Set()));
        const m = fontMetrics(doc.context, font);
        const els: Operand[] = o.op === "TJ" ? ((o.args[0] as { v: Operand[] } | undefined)?.v ?? []) : [o.args[o.args.length - 1]!];
        for (const e of els) if (e.t === "str") for (const [c] of m.codes(e.v)) set.add(c);
      } else if (o.op === "Do") {
        const name = o.args[0]?.t === "name" ? o.args[0].v : "";
        const x = xobjects instanceof PDFDict ? xobjects.lookup(PDFName.of(name)) : undefined;
        if (x instanceof PDFStream && (x.dict.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() === "Form") visit(x, (x.dict.lookup(PDFName.of("Resources")) as PDFDict | undefined) ?? resources, depth + 1);
      }
    }
  };
  const visitPatterns = (resources: PDFDict | undefined) => {
    const pats = resources?.lookup(PDFName.of("Pattern"));
    if (pats instanceof PDFDict) for (const [, v] of pats.entries()) {
      const pat = doc.context.lookup(v);
      if (pat instanceof PDFStream) visit(pat, (pat.dict.lookup(PDFName.of("Resources")) as PDFDict | undefined) ?? resources, 1);
    }
  };
  for (const ref of pageRefs(doc)) {
    const page = doc.context.lookup(ref) as PDFDict;
    visitPatterns(page.lookup(PDFName.of("Resources")) as PDFDict | undefined);
    const res = page.lookup(PDFName.of("Resources")) as PDFDict | undefined;
    const c = page.lookup(PDFName.of("Contents"));
    // A page's streams are one content stream split in parts: a font set in one part is in force in the next.
    const parts = c instanceof PDFArray ? c.asArray().map((x) => doc.context.lookup(x)) : [c];
    const streams = parts.filter((s): s is PDFStream => s instanceof PDFStream);
    if (streams.length > 1) {
      const all = streams.map(bytesOf);
      const joined = new Uint8Array(all.reduce((n, b) => n + b.length + 1, 0));
      let at = 0;
      for (const b of all) {
        joined.set(b, at);
        joined[at + b.length] = 10;
        at += b.length + 1;
      }
      visit(doc.context.flateStream(joined), res, 0);
    } else if (streams[0]) visit(streams[0], res, 0);
    const annots = page.lookup(PDFName.of("Annots"));
    if (annots instanceof PDFArray)
      for (const a of annots.asArray()) {
        const ad = doc.context.lookup(a);
        const ap = ad instanceof PDFDict ? ad.lookup(PDFName.of("AP")) : undefined;
        if (!(ap instanceof PDFDict)) continue;
        for (const [, v] of ap.entries()) {
          const x = doc.context.lookup(v);
          const states = x instanceof PDFStream ? [x] : x instanceof PDFDict ? [...x.entries()].map(([, s]) => doc.context.lookup(s)).filter((s): s is PDFStream => s instanceof PDFStream) : [];
          for (const s of states) visit(s, s.dict.lookup(PDFName.of("Resources")) as PDFDict | undefined, 1);
        }
      }
  }
  return out;
}

// ── TrueType tables ──────────────────────────────────────────────────────────────────────────────────────────────

interface Tables {
  get(tag: string): Uint8Array | undefined;
  tags: string[];
}

function readTables(font: Uint8Array): Tables | null {
  const v = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const version = v.getUint32(0);
  if (version !== 0x00010000 && version !== 0x74727565) return null;
  const count = v.getUint16(4);
  const map = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(font[at]!, font[at + 1]!, font[at + 2]!, font[at + 3]!);
    const off = v.getUint32(at + 8), len = v.getUint32(at + 12);
    if (off + len > font.length) return null;
    map.set(tag, font.subarray(off, off + len));
  }
  return { get: (t) => map.get(t), tags: [...map.keys()] };
}

/** The tables a PDF reader draws a TrueType font with (ISO 32000-2 §9.9), and a few small ones it may consult. */
const KEEP = new Set(["head", "hhea", "hmtx", "loca", "maxp", "glyf", "cvt ", "fpgm", "prep", "cmap", "name", "OS/2", "post", "gasp", "vhea", "vmtx"]);

function checksum(b: Uint8Array): number {
  const padded = new Uint8Array((b.length + 3) & ~3);
  padded.set(b);
  const v = new DataView(padded.buffer);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + v.getUint32(i)) >>> 0;
  return sum;
}

function writeFont(tables: Map<string, Uint8Array>): Uint8Array {
  const tags = [...tables.keys()].sort();
  const n = tags.length;
  let size = 12 + n * 16;
  for (const t of tags) size += (tables.get(t)!.length + 3) & ~3;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x00010000);
  v.setUint16(4, n);
  const es = Math.floor(Math.log2(n));
  v.setUint16(6, 2 ** es * 16);
  v.setUint16(8, es);
  v.setUint16(10, n * 16 - 2 ** es * 16);
  let off = 12 + n * 16;
  let headAt = -1;
  tags.forEach((t, i) => {
    const data = tables.get(t)!;
    const at = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[at + k] = t.charCodeAt(k);
    if (t === "head") {
      // checkSumAdjustment is 0 while the checksums are taken.
      data.set([0, 0, 0, 0], 8);
      headAt = off;
    }
    v.setUint32(at + 4, checksum(data));
    v.setUint32(at + 8, off);
    v.setUint32(at + 12, data.length);
    out.set(data, off);
    off += (data.length + 3) & ~3;
  });
  if (headAt >= 0) v.setUint32(headAt + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}

/** The font with every glyph not in `keep` emptied (glyph numbers kept); null when it is not a TrueType program read here. */
export function emptyUnusedGlyphs(font: Uint8Array, keep: Set<number>): Uint8Array | null {
  const t = readTables(font);
  const head = t?.get("head"), loca = t?.get("loca"), glyf = t?.get("glyf"), maxp = t?.get("maxp");
  if (!t || !head || !loca || !glyf || !maxp) return null;
  const long = new DataView(head.buffer, head.byteOffset).getInt16(50) === 1;
  const count = new DataView(maxp.buffer, maxp.byteOffset).getUint16(4);
  const lv = new DataView(loca.buffer, loca.byteOffset, loca.byteLength);
  const off = (g: number) => (long ? lv.getUint32(g * 4) : lv.getUint16(g * 2) * 2);
  const gv = new DataView(glyf.buffer, glyf.byteOffset, glyf.byteLength);
  // Composite glyphs bring their parts.
  const want = new Set([0, ...[...keep].filter((g) => g < count)]);
  const stack = [...want];
  while (stack.length) {
    const g = stack.pop()!;
    const a = off(g), b = off(g + 1);
    if (b - a < 10 || gv.getInt16(a) >= 0) continue;
    let p = a + 10;
    for (;;) {
      const flags = gv.getUint16(p), part = gv.getUint16(p + 2);
      if (!want.has(part) && part < count) (want.add(part), stack.push(part));
      p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
      if (!(flags & 0x20)) break;
    }
  }
  const pieces: Uint8Array[] = [];
  const offsets: number[] = [0];
  let total = 0;
  for (let g = 0; g < count; g++) {
    if (want.has(g)) {
      const data = glyf.subarray(off(g), off(g + 1));
      const pad = (data.length + 3) & ~3;
      const copy = new Uint8Array(pad);
      copy.set(data);
      pieces.push(copy);
      total += pad;
    }
    offsets.push(total);
  }
  const newGlyf = new Uint8Array(total);
  let at = 0;
  for (const p of pieces) (newGlyf.set(p, at), (at += p.length));
  const newLoca = new Uint8Array(offsets.length * 4);
  const nl = new DataView(newLoca.buffer);
  offsets.forEach((o, i) => nl.setUint32(i * 4, o));
  const newHead = head.slice();
  new DataView(newHead.buffer).setInt16(50, 1);
  const tables = new Map<string, Uint8Array>();
  for (const tag of t.tags) if (KEEP.has(tag)) tables.set(tag, t.get(tag)!.slice());
  // Glyph names are not used by a PDF reader: the post table keeps its header only (version 3).
  const post = tables.get("post");
  if (post && post.length > 32) {
    const p3 = post.slice(0, 32);
    new DataView(p3.buffer).setUint32(0, 0x00030000);
    tables.set("post", p3);
  }
  tables.set("glyf", newGlyf);
  tables.set("loca", newLoca);
  tables.set("head", newHead);
  return writeFont(tables);
}

/** A simple TrueType font's code → glyph through its (3,0) symbol or (3,1)/(1,0) cmap and its encoding. */
function simpleGlyphs(font: Uint8Array, dict: PDFDict, codes: Set<number>): Set<number> | null {
  const t = readTables(font);
  const cmap = t?.get("cmap");
  if (!cmap) return null;
  const v = new DataView(cmap.buffer, cmap.byteOffset, cmap.byteLength);
  const subtables = new Map<string, number>();
  for (let i = 0; i < v.getUint16(2); i++) subtables.set(`${v.getUint16(4 + i * 8)},${v.getUint16(6 + i * 8)}`, v.getUint32(8 + i * 8));
  const lookup = (off: number, c: number): number | null => {
    const format = v.getUint16(off);
    if (format === 0) return c < 256 ? cmap[off + 6 + c]! : 0;
    if (format === 4) {
      const segX2 = v.getUint16(off + 6);
      const ends = off + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
      for (let s = 0; s < segX2 / 2; s++) {
        if (c > v.getUint16(ends + s * 2)) continue;
        const start = v.getUint16(starts + s * 2);
        if (c < start) return 0;
        const ro = v.getUint16(ranges + s * 2);
        if (!ro) return (c + v.getInt16(deltas + s * 2)) & 0xffff;
        const g = v.getUint16(ranges + s * 2 + ro + (c - start) * 2);
        return g ? (g + v.getInt16(deltas + s * 2)) & 0xffff : 0;
      }
      return 0;
    }
    if (format === 6) {
      const first = v.getUint16(off + 6), n = v.getUint16(off + 8);
      return c >= first && c < first + n ? v.getUint16(off + 10 + (c - first) * 2) : 0;
    }
    return null;
  };
  const out = new Set<number>();
  const sym = subtables.get("3,0");
  const uni = subtables.get("3,1") ?? subtables.get("0,3");
  const mac = subtables.get("1,0");
  const enc = dict.lookup(PDFName.of("Encoding"));
  const diffs = new Map<number, string>();
  const d = enc instanceof PDFDict ? enc.lookup(PDFName.of("Differences")) : undefined;
  if (d instanceof PDFArray) {
    let code = 0;
    for (const x of d.asArray()) {
      if (x instanceof PDFNumber) code = x.asNumber();
      else if (x instanceof PDFName) diffs.set(code++, x.decodeText());
    }
  }
  const byName = new Map<string, number>();
  for (const [u, [, name]] of Object.entries((Encodings.WinAnsi as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings)) if (!byName.has(name)) byName.set(name, Number(u));
  const winAnsi = new Map<number, number>();
  for (const [u, [code]] of Object.entries((Encodings.WinAnsi as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings)) if (!winAnsi.has(code)) winAnsi.set(code, Number(u));
  for (const c of codes) {
    let g: number | null = null;
    if (sym !== undefined) g = lookup(sym, 0xf000 + c) || lookup(sym, c);
    else if (uni !== undefined) {
      const name = diffs.get(c);
      const u = name ? byName.get(name) : winAnsi.get(c);
      g = u === undefined ? null : lookup(uni, u);
    } else if (mac !== undefined && !diffs.size) g = lookup(mac, c);
    if (g === null) return null;
    out.add(g);
  }
  return out;
}

const tag = () => Array.from({ length: 6 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");

/** Subset every whole TrueType font the document embeds; → how many, and the bytes their programs lost. */
export function subsetFonts(doc: PDFDocument): { fonts: number; saved: number } {
  const used = codesByFont(doc);
  const formFonts = new Set<PDFObject>();
  const dr = (doc.catalog.lookup(PDFName.of("AcroForm")) as PDFDict | undefined)?.lookup(PDFName.of("DR"));
  const drFonts = dr instanceof PDFDict ? dr.lookup(PDFName.of("Font")) : undefined;
  if (drFonts instanceof PDFDict) for (const [, v] of drFonts.entries()) formFonts.add(doc.context.lookup(v)!);
  // Per font program: the glyphs every font dictionary that draws with it needs (null: one of them cannot say).
  const programs = new Map<number, { ref: PDFRef; glyphs: Set<number> | null; dicts: PDFDict[]; fd: PDFDict }>();
  for (const [font, codes] of used) {
    const subtype = (font.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText();
    const desc = subtype === "Type0" ? ((font.lookup(PDFName.of("DescendantFonts")) as PDFArray | undefined)?.lookup(0) as PDFDict | undefined) : font;
    const fd = desc?.lookup(PDFName.of("FontDescriptor"));
    const ref = fd instanceof PDFDict ? fd.get(PDFName.of("FontFile2")) : undefined;
    if (!(ref instanceof PDFRef) || !(fd instanceof PDFDict) || !desc) continue;
    const file = doc.context.lookup(ref);
    if (!(file instanceof PDFStream)) continue;
    let glyphs: Set<number> | null = null;
    if (formFonts.has(font) || /^[A-Z]{6}\+/.test((font.lookup(PDFName.of("BaseFont")) as PDFName | undefined)?.decodeText() ?? "")) glyphs = null;
    else if (subtype === "Type0") {
      const enc = (font.lookup(PDFName.of("Encoding")) as PDFName | undefined)?.decodeText();
      if ((enc === "Identity-H" || enc === "Identity-V") && (desc.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() === "CIDFontType2") {
        const map = desc.lookup(PDFName.of("CIDToGIDMap"));
        const b = map instanceof PDFStream ? bytesOf(map) : null;
        glyphs = new Set([...codes].map((c) => (!b ? c : c * 2 + 1 < b.length ? (b[c * 2]! << 8) | b[c * 2 + 1]! : 0)));
      }
    } else if (subtype === "TrueType") glyphs = simpleGlyphs(bytesOf(file), font, codes);
    const entry = programs.get(ref.objectNumber) ?? { ref, glyphs: new Set<number>(), dicts: [], fd };
    entry.glyphs = entry.glyphs && glyphs ? new Set([...entry.glyphs, ...glyphs]) : null;
    entry.dicts.push(font, ...(desc !== font ? [desc] : []));
    programs.set(ref.objectNumber, entry);
  }
  let fonts = 0, saved = 0;
  for (const { ref, glyphs, dicts, fd } of programs.values()) {
    if (!glyphs) continue;
    const file = doc.context.lookup(ref) as PDFStream;
    const program = bytesOf(file);
    const small = emptyUnusedGlyphs(program, glyphs);
    if (!small) continue;
    const z = doc.context.flateStream(small, { Length1: small.length } as never);
    const was = file instanceof PDFRawStream ? file.contents.length : program.length;
    if (z.contents.length >= was) continue;
    saved += was - z.contents.length;
    doc.context.assign(ref, z);
    // A subset is named with a tag of six capitals (ISO 32000-2 §9.9.2), in each place the name is said.
    const t = tag();
    for (const d of [...dicts, fd]) {
      const key = d === fd ? "FontName" : "BaseFont";
      const name = (d.lookup(PDFName.of(key)) as PDFName | undefined)?.decodeText();
      if (name && !/^[A-Z]{6}\+/.test(name)) d.set(PDFName.of(key), PDFName.of(`${t}+${name}`));
    }
    fonts++;
  }
  return { fonts, saved };
}
