/**
 * WOFF2 (W3C WOFF File Format 2.0) READ BACK INTO A PLAIN SFNT, which `parseSfnt` reads.
 *
 * A WOFF2 file is its tables in one Brotli stream, with `glyf` and `loca` re-encoded (the "transformed" glyf: separate
 * streams of contour counts, point counts, flags, packed coordinate triplets, composite records, boxes and
 * instructions; `loca` left out and rebuilt) and, optionally, `hmtx` with the side bearings left out (they are the
 * glyphs' xMin). This file undoes the transforms and lays the tables out again; the Brotli decoder is handed in
 * (`brotli`), because this package takes no third-party dependency: the 3D editor hands the `brotli` package's pure
 * decoder (browser, worker and Node alike). A font collection (`ttcf`) is refused by name.
 *
 * A rebuilt glyph is a valid TrueType glyph, not the bytes the font had before it was packed: its points are written
 * with 16-bit deltas and one flag each. Outlines, advances and every other table are the font's own.
 */

/** Brotli-decompress `data`, whose decompressed size is `size`. */
export type BrotliDecode = (data: Uint8Array, size: number) => Uint8Array;

const MAGIC_WOFF2 = 0x774f4632;
const MAGIC_TTCF = 0x74746366;

/** The table tags a WOFF2 directory names by index (its "known tags"), in their order. */
const KNOWN_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG",
  "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC",
  "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc",
  "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat",
  "Gloc", "Feat", "Sill",
];

const tagNumber = (tag: string) => [...tag].reduce((n, c) => n * 256 + c.charCodeAt(0), 0) >>> 0;

/** A big-endian cursor over a stream; reading past its end refuses the file by name. */
class Cursor {
  at = 0;
  private readonly view: DataView;
  constructor(readonly bytes: Uint8Array, readonly name: string) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private need(n: number) {
    if (this.at + n > this.bytes.length) throw new Error(`not a WOFF2 font: its ${this.name} ends early`);
  }
  u8() {
    this.need(1);
    return this.bytes[this.at++]!;
  }
  u16() {
    this.need(2);
    const v = this.view.getUint16(this.at);
    this.at += 2;
    return v;
  }
  i16() {
    this.need(2);
    const v = this.view.getInt16(this.at);
    this.at += 2;
    return v;
  }
  u32() {
    this.need(4);
    const v = this.view.getUint32(this.at);
    this.at += 4;
    return v;
  }
  take(n: number) {
    this.need(n);
    const out = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  /** UIntBase128: seven bits a byte, the high bit says more follow; at most five bytes, no leading zero byte. */
  base128() {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.u8();
      if (i === 0 && b === 0x80) throw new Error("not a WOFF2 font: a number starts with a zero byte");
      if (v & 0xfe000000) throw new Error("not a WOFF2 font: a number is more than 32 bits");
      v = (v << 7) | (b & 0x7f);
      if (!(b & 0x80)) return v >>> 0;
    }
    throw new Error("not a WOFF2 font: a number is longer than five bytes");
  }
  /** 255UInt16. */
  u255() {
    const code = this.u8();
    if (code === 253) return this.u16();
    if (code === 255) return this.u8() + 253;
    if (code === 254) return this.u8() + 506;
    return code;
  }
}

interface Entry {
  tag: string;
  origLength: number;
  /** The bytes it takes in the decompressed stream. */
  length: number;
  transformed: boolean;
}

/** A growable byte buffer for the rebuilt tables. */
class Out {
  private buf = new Uint8Array(1024);
  length = 0;
  private room(n: number) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }
  u8(v: number) {
    this.room(1);
    this.buf[this.length++] = v & 0xff;
  }
  u16(v: number) {
    this.room(2);
    this.buf[this.length++] = (v >> 8) & 0xff;
    this.buf[this.length++] = v & 0xff;
  }
  u32(v: number) {
    this.u16((v >>> 16) & 0xffff);
    this.u16(v & 0xffff);
  }
  bytes(b: Uint8Array) {
    this.room(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
  }
  pad4() {
    while (this.length % 4) this.u8(0);
  }
  done() {
    return this.buf.slice(0, this.length);
  }
}

/** One packed point's delta (the spec's triplet encoding), its bytes read from `glyphs`. */
function triplet(flag: number, glyphs: Cursor): [number, number] {
  const f = flag & 0x7f;
  const sign = (bit: number, v: number) => (bit & 1 ? v : -v);
  if (f < 10) return [0, sign(f, ((f & 14) << 7) + glyphs.u8())];
  if (f < 20) return [sign(f, (((f - 10) & 14) << 7) + glyphs.u8()), 0];
  if (f < 84) {
    const b0 = f - 20;
    const b1 = glyphs.u8();
    return [sign(f, 1 + (b0 & 0x30) + (b1 >> 4)), sign(f >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f))];
  }
  if (f < 120) {
    const b0 = f - 84;
    const d0 = glyphs.u8();
    const d1 = glyphs.u8();
    return [sign(f, 1 + (Math.floor(b0 / 12) << 8) + d0), sign(f >> 1, 1 + (((b0 % 12) >> 2) << 8) + d1)];
  }
  if (f < 124) {
    const d0 = glyphs.u8();
    const b2 = glyphs.u8();
    const d2 = glyphs.u8();
    return [sign(f, (d0 << 4) + (b2 >> 4)), sign(f >> 1, ((b2 & 0x0f) << 8) + d2)];
  }
  const d0 = glyphs.u8();
  const d1 = glyphs.u8();
  const d2 = glyphs.u8();
  const d3 = glyphs.u8();
  return [sign(f, (d0 << 8) + d1), sign(f >> 1, (d2 << 8) + d3)];
}

/** The transformed `glyf` rebuilt: the table, its `loca`, and each glyph's xMin (for a transformed `hmtx`). */
function rebuildGlyf(data: Uint8Array): { glyf: Uint8Array; loca: Uint8Array; xMins: number[]; numGlyphs: number } {
  const h = new Cursor(data, "glyf header");
  h.u16(); // reserved
  const optionFlags = h.u16();
  const numGlyphs = h.u16();
  const indexFormat = h.u16();
  const sizes = Array.from({ length: 7 }, () => h.u32());
  let at = h.at;
  const stream = (i: number, name: string) => {
    const s = new Cursor(data.subarray(at, at + sizes[i]!), name);
    if (at + sizes[i]! > data.length) throw new Error(`not a WOFF2 font: its glyf ${name} stream runs past the table`);
    at += sizes[i]!;
    return s;
  };
  const nContours = stream(0, "contour count");
  const nPoints = stream(1, "point count");
  const flags = stream(2, "flag");
  const glyphs = stream(3, "glyph");
  const composites = stream(4, "composite");
  const bboxes = stream(5, "box");
  const instructions = stream(6, "instruction");
  void optionFlags; // bit 0: an overlap bitmap follows; overlaps change no outline here
  const bitmapLength = 4 * Math.floor((numGlyphs + 31) / 32);
  const bboxBitmap = bboxes.take(bitmapLength);
  const hasBox = (g: number) => !!(bboxBitmap[g >> 3]! & (0x80 >> (g & 7)));

  const out = new Out();
  const offsets: number[] = [];
  const xMins: number[] = [];
  for (let g = 0; g < numGlyphs; g++) {
    offsets.push(out.length);
    const count = nContours.i16();
    if (count === 0) {
      if (hasBox(g)) throw new Error(`not a WOFF2 font: empty glyph ${g} has a box`);
      xMins.push(0);
      continue;
    }
    if (count === -1) {
      // A composite: its records are copied as they are; its box must be stored.
      if (!hasBox(g)) throw new Error(`not a WOFF2 font: composite glyph ${g} has no box`);
      const box = [bboxes.i16(), bboxes.i16(), bboxes.i16(), bboxes.i16()];
      const start = composites.at;
      let more = true;
      let withInstructions = false;
      while (more) {
        const f = composites.u16();
        composites.u16(); // glyph index
        composites.take(f & 0x0001 ? 4 : 2);
        if (f & 0x0008) composites.take(2);
        else if (f & 0x0040) composites.take(4);
        else if (f & 0x0080) composites.take(8);
        if (f & 0x0100) withInstructions = true;
        more = !!(f & 0x0020);
      }
      const records = composites.bytes.subarray(start, composites.at);
      out.u16(0xffff);
      for (const v of box) out.u16(v & 0xffff);
      out.bytes(records);
      if (withInstructions) {
        const n = glyphs.u255();
        out.u16(n);
        out.bytes(instructions.take(n));
      }
      xMins.push(box[0]!);
      out.pad4();
      continue;
    }
    if (count < 0) throw new Error(`not a WOFF2 font: glyph ${g} has ${count} contours`);
    const ends: number[] = [];
    let total = 0;
    for (let c = 0; c < count; c++) {
      total += nPoints.u255();
      ends.push(total - 1);
    }
    const xs: number[] = [];
    const ys: number[] = [];
    const on: boolean[] = [];
    let x = 0;
    let y = 0;
    for (let p = 0; p < total; p++) {
      const flag = flags.u8();
      const [dx, dy] = triplet(flag, glyphs);
      x += dx;
      y += dy;
      xs.push(x);
      ys.push(y);
      on.push(!(flag & 0x80));
    }
    const instructionLength = glyphs.u255();
    const box = hasBox(g)
      ? [bboxes.i16(), bboxes.i16(), bboxes.i16(), bboxes.i16()]
      : [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    out.u16(count);
    for (const v of box) out.u16(v & 0xffff);
    for (const e of ends) out.u16(e);
    out.u16(instructionLength);
    out.bytes(instructions.take(instructionLength));
    // One flag a point (on curve or not), and every delta a 16-bit number: TrueType's plainest form.
    for (const o of on) out.u8(o ? 1 : 0);
    let px = 0;
    for (const v of xs) {
      out.u16((v - px) & 0xffff);
      px = v;
    }
    let py = 0;
    for (const v of ys) {
      out.u16((v - py) & 0xffff);
      py = v;
    }
    xMins.push(box[0]!);
    out.pad4();
  }
  offsets.push(out.length);
  const glyf = out.done();
  const loca = new Out();
  for (const o of offsets) {
    if (indexFormat) loca.u32(o);
    else loca.u16(o / 2);
  }
  return { glyf, loca: loca.done(), xMins, numGlyphs };
}

/** A transformed `hmtx` rebuilt: the side bearings it left out are the glyphs' xMin. */
function rebuildHmtx(data: Uint8Array, numGlyphs: number, numberOfHMetrics: number, xMins: readonly number[]): Uint8Array {
  const c = new Cursor(data, "hmtx");
  const flags = c.u8();
  const advances = Array.from({ length: numberOfHMetrics }, () => c.u16());
  const lsbs = Array.from({ length: numberOfHMetrics }, (_, g) => (flags & 1 ? xMins[g]! : c.i16()));
  const tail = Array.from({ length: numGlyphs - numberOfHMetrics }, (_, i) => (flags & 2 ? xMins[numberOfHMetrics + i]! : c.i16()));
  const out = new Out();
  advances.forEach((a, g) => {
    out.u16(a);
    out.u16(lsbs[g]! & 0xffff);
  });
  for (const l of tail) out.u16(l & 0xffff);
  return out.done();
}

/** A table's checksum: its 32-bit words summed. */
function checksum(b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < b.length; i += 4) sum = (sum + (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0))) >>> 0;
  return sum;
}

/** A WOFF2 file's sfnt (see the top). `brotli` decompresses its table stream. */
export function woff2ToSfnt(bytes: Uint8Array, brotli: BrotliDecode): Uint8Array {
  const c = new Cursor(bytes, "header");
  if (c.u32() !== MAGIC_WOFF2) throw new Error("not a WOFF2 font: it does not start with wOF2");
  const flavor = c.u32();
  if (flavor === MAGIC_TTCF) throw new Error("unsupported WOFF2 font collection: give one face's file");
  c.u32(); // length
  const numTables = c.u16();
  c.u16(); // reserved
  c.u32(); // totalSfntSize
  const compressedSize = c.u32();
  c.take(24); // versions, metadata and private blocks: not font data
  const entries: Entry[] = [];
  for (let i = 0; i < numTables; i++) {
    const flags = c.u8();
    const tag = (flags & 0x3f) === 63 ? String.fromCharCode(...c.take(4)) : KNOWN_TAGS[flags & 0x3f]!;
    const version = flags >> 6;
    const origLength = c.base128();
    // glyf and loca are transformed unless their version is 3; every other table only when its version is not 0.
    const transformed = tag === "glyf" || tag === "loca" ? version !== 3 : version !== 0;
    const length = transformed ? c.base128() : origLength;
    entries.push({ tag, origLength, length, transformed });
  }
  const total = entries.reduce((n, e) => n + e.length, 0);
  const stream = brotli(c.take(compressedSize), total);
  if (stream.length < total) throw new Error(`not a WOFF2 font: its tables decompress to ${stream.length} bytes, not ${total}`);

  const raw = new Map<string, { entry: Entry; data: Uint8Array }>();
  let at = 0;
  for (const e of entries) {
    raw.set(e.tag, { entry: e, data: stream.subarray(at, at + e.length) });
    at += e.length;
  }
  const tables = new Map<string, Uint8Array>();
  let xMins: number[] = [];
  let numGlyphs = 0;
  const glyf = raw.get("glyf");
  if (glyf?.entry.transformed) {
    const rebuilt = rebuildGlyf(glyf.data);
    tables.set("glyf", rebuilt.glyf);
    tables.set("loca", rebuilt.loca);
    xMins = rebuilt.xMins;
    numGlyphs = rebuilt.numGlyphs;
  }
  for (const [tag, { entry, data }] of raw) {
    if (tables.has(tag)) continue;
    if (tag === "hmtx" && entry.transformed) {
      const hhea = raw.get("hhea")?.data;
      if (!hhea || !xMins.length) throw new Error("not a WOFF2 font: a transformed hmtx needs hhea and a transformed glyf");
      const numberOfHMetrics = new DataView(hhea.buffer, hhea.byteOffset, hhea.byteLength).getUint16(34);
      tables.set(tag, rebuildHmtx(data, numGlyphs, numberOfHMetrics, xMins));
      continue;
    }
    if (entry.transformed) throw new Error(`unsupported WOFF2 font: its ${tag.trim()} table has a transform this reader does not know`);
    tables.set(tag, data);
  }

  const tags = [...tables.keys()].sort((a, b) => tagNumber(a) - tagNumber(b));
  const n = tags.length;
  const pow = 2 ** Math.floor(Math.log2(Math.max(1, n)));
  const out = new Out();
  out.u32(flavor);
  out.u16(n);
  out.u16(pow * 16);
  out.u16(Math.log2(pow));
  out.u16(n * 16 - pow * 16);
  let offset = 12 + n * 16;
  for (const tag of tags) {
    const t = tables.get(tag)!;
    out.u32(tagNumber(tag));
    out.u32(checksum(t));
    out.u32(offset);
    out.u32(t.length);
    offset += (t.length + 3) & ~3;
  }
  for (const tag of tags) {
    out.bytes(tables.get(tag)!);
    out.pad4();
  }
  return out.done();
}
