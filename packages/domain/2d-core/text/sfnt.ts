/**
 * THE SFNT CONTAINER — the table directory every OpenType/TrueType font is wrapped in.
 *
 * Everything above this file (cmap, glyf, CFF, hmtx, kern, GPOS) is a table INSIDE this container, and
 * every one of them is found the same way: a four-byte tag, an offset and a length. Parsing that once,
 * here, is what keeps `truetype.ts` and `cff.ts` from each growing their own half-correct copy of it —
 * which is the same failure mode the rest of this package exists to undo.
 *
 * ## Scope, stated rather than discovered
 *
 * Reads the two sfnt flavours a font file actually comes in — `0x00010000` (TrueType outlines, plus
 * Apple's `true`) and `OTTO` (CFF outlines) — and `ttcf` font COLLECTIONS, where several faces share
 * one pool of tables and the only difference is which table directory you start from.
 *
 * It does NOT read WOFF or WOFF2, and says so by name. Both are the same sfnt tables under a different
 * wrapper: WOFF per-table zlib, WOFF2 a Brotli stream over a re-encoded glyf. Neither is hard, and
 * neither is in this synchronous parser. {@link woffToSfnt} gives their sfnt: a WOFF inflated by the web's own
 * DecompressionStream, a WOFF2 decoded by a Brotli decoder its caller hands in (this package has no dependency) and its
 * glyf rebuilt (`./woff2.ts`).
 *
 * Two more shapes are refused here rather than three layers up, because the table directory is where
 * they are visible: a CFF2 VARIABLE font (charstrings that blend over an `fvar` axis space), and an
 * Apple BITMAP-ONLY font, which carries `bdat`/`bloc`/`bhed` and no outline table at all. Both used to
 * surface as a confusing "no 'head' table" or "no 'CFF ' table"; measured against the 788 faces
 * installed on one machine, they are 10 of them.
 *
 * ## Why the checksums are computed but not enforced
 *
 * `tableChecksum` is here because the test fixture writes real ones and asserts they verify — that is
 * how the fixture proves it is a genuine font rather than something only this parser accepts. Loading
 * does not enforce them: a font with a stale checksum is overwhelmingly a font whose checksums were
 * never updated by whatever last touched it, not a corrupt one, and refusing to draw it would be a
 * refusal nobody could act on.
 */

import { woff2ToSfnt, type BrotliDecode } from "./woff2.js";

/** A big-endian cursor. Every offset in an sfnt is absolute into the file, so this reads absolutely. */
export class Reader {
  readonly view: DataView;
  readonly bytes: Uint8Array;
  private at = 0;

  constructor(bytes: Uint8Array, start = 0) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = start;
  }

  get position(): number {
    return this.at;
  }

  seek(to: number): this {
    this.at = to;
    return this;
  }

  skip(n: number): this {
    this.at += n;
    return this;
  }

  get remaining(): number {
    return this.bytes.length - this.at;
  }

  u8(): number {
    const v = this.view.getUint8(this.at);
    this.at += 1;
    return v;
  }

  i8(): number {
    const v = this.view.getInt8(this.at);
    this.at += 1;
    return v;
  }

  u16(): number {
    const v = this.view.getUint16(this.at, false);
    this.at += 2;
    return v;
  }

  i16(): number {
    const v = this.view.getInt16(this.at, false);
    this.at += 2;
    return v;
  }

  u32(): number {
    const v = this.view.getUint32(this.at, false);
    this.at += 4;
    return v;
  }

  i32(): number {
    const v = this.view.getInt32(this.at, false);
    this.at += 4;
    return v;
  }

  /** F2Dot14 — the fixed-point format every component transform and every variation axis uses. */
  f2dot14(): number {
    return this.i16() / 16384;
  }

  tag(): string {
    const t =
      String.fromCharCode(this.view.getUint8(this.at)) +
      String.fromCharCode(this.view.getUint8(this.at + 1)) +
      String.fromCharCode(this.view.getUint8(this.at + 2)) +
      String.fromCharCode(this.view.getUint8(this.at + 3));
    this.at += 4;
    return t;
  }
}

export interface SfntTableRecord {
  tag: string;
  checkSum: number;
  offset: number;
  length: number;
}

/** `head`, in font units. Everything a renderer needs; the date and bbox fields are carried for reports. */
export interface HeadTable {
  unitsPerEm: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  macStyle: number;
  /** 0 = `loca` holds uint16 half-offsets, 1 = uint32 offsets. Getting this wrong reads garbage. */
  indexToLocFormat: number;
  flags: number;
  fontRevision: number;
}

export interface HheaTable {
  ascender: number;
  descender: number;
  lineGap: number;
  advanceWidthMax: number;
  /** How many entries `hmtx` holds before it degenerates into a left-side-bearing-only array. */
  numberOfHMetrics: number;
}

export interface Os2Table {
  version: number;
  usWeightClass: number;
  usWidthClass: number;
  fsSelection: number;
  sTypoAscender: number;
  sTypoDescender: number;
  sTypoLineGap: number;
  usWinAscent: number;
  usWinDescent: number;
  /** Present from version 2. `null` means the face does not publish it and a caller must derive. */
  sxHeight: number | null;
  sCapHeight: number | null;
}

export interface NameRecord {
  platformId: number;
  encodingId: number;
  languageId: number;
  nameId: number;
  value: string;
}

/** The sfnt flavour, as the file itself declares it. */
export type SfntFlavour = "truetype" | "cff";

export interface SfntFont {
  bytes: Uint8Array;
  flavour: SfntFlavour;
  sfntVersion: number;
  tables: Map<string, SfntTableRecord>;
  head: HeadTable;
  hhea: HheaTable;
  numGlyphs: number;
  os2: Os2Table | null;
  names: NameRecord[];
  /** Which face of a `ttcf` collection this is; 0 for a plain font file. */
  faceIndex: number;
  /** How many faces the file holds — 1 for a plain font file. */
  faceCount: number;
}

const MAGIC_TTCF = 0x74746366; // 'ttcf'
const MAGIC_WOFF = 0x774f4646; // 'wOFF'
const MAGIC_WOFF2 = 0x774f4632; // 'wOF2'
const MAGIC_OTTO = 0x4f54544f; // 'OTTO'
const MAGIC_TRUE = 0x74727565; // 'true' (Apple)
const MAGIC_TYP1 = 0x74797031; // 'typ1' (Apple PostScript sfnt)

/** zlib (RFC 1950) inflated: the web's own DecompressionStream, in a browser, a worker and Node alike. */
async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * A WOFF (1.0) or WOFF2 file's sfnt, laid out again as a plain font file that {@link parseSfnt} reads: a WOFF's tables
 * inflated where they were compressed, a WOFF2's Brotli stream decoded by `brotli` (this package takes no dependency
 * to decode it: the caller hands one) and its transforms undone (`./woff2.ts`). A file that is neither comes back as it
 * is; a WOFF2 with no `brotli` is refused by name.
 */
export async function woffToSfnt(
  bytes: Uint8Array,
  { inflate = inflateZlib, brotli }: { inflate?: (data: Uint8Array) => Promise<Uint8Array>; brotli?: BrotliDecode } = {},
): Promise<Uint8Array> {
  if (bytes.length < 44) return bytes;
  const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = head.getUint32(0);
  if (magic === MAGIC_WOFF2) {
    if (!brotli) throw new Error("unsupported WOFF2 font: it is a Brotli stream, and no Brotli decoder was given to read it");
    return woff2ToSfnt(bytes, brotli);
  }
  if (magic !== MAGIC_WOFF) return bytes;
  const flavor = head.getUint32(4);
  const numTables = head.getUint16(12);
  if (44 + numTables * 20 > bytes.length) throw new Error("not a WOFF font: its table directory runs past the file");
  const tables: { tag: number; checksum: number; data: Uint8Array }[] = [];
  for (let i = 0; i < numTables; i++) {
    const at = 44 + i * 20;
    const tag = head.getUint32(at);
    const offset = head.getUint32(at + 4);
    const compLength = head.getUint32(at + 8);
    const origLength = head.getUint32(at + 12);
    const checksum = head.getUint32(at + 16);
    if (offset + compLength > bytes.length) throw new Error(`not a WOFF font: table ${i} runs past the file`);
    const stored = bytes.subarray(offset, offset + compLength);
    const data = compLength < origLength ? await inflate(stored) : stored;
    if (data.length !== origLength) throw new Error(`not a WOFF font: table ${i} inflates to ${data.length} bytes, not ${origLength}`);
    tables.push({ tag, checksum, data });
  }
  tables.sort((a, b) => a.tag - b.tag);
  const pad = (n: number) => (n + 3) & ~3;
  let size = 12 + numTables * 16;
  for (const t of tables) size += pad(t.data.length);
  const out = new Uint8Array(size);
  const w = new DataView(out.buffer);
  const pow = 2 ** Math.floor(Math.log2(Math.max(1, numTables)));
  w.setUint32(0, flavor);
  w.setUint16(4, numTables);
  w.setUint16(6, pow * 16);
  w.setUint16(8, Math.log2(pow));
  w.setUint16(10, numTables * 16 - pow * 16);
  let at = 12 + numTables * 16;
  tables.forEach((t, i) => {
    const rec = 12 + i * 16;
    w.setUint32(rec, t.tag);
    w.setUint32(rec + 4, t.checksum);
    w.setUint32(rec + 8, at);
    w.setUint32(rec + 12, t.data.length);
    out.set(t.data, at);
    at += pad(t.data.length);
  });
  return out;
}

/** How many faces a file holds. 1 for a plain font, `numFonts` for a `ttcf` collection. */
export function sfntFaceCount(bytes: Uint8Array): number {
  const r = new Reader(bytes);
  return r.u32() === MAGIC_TTCF ? new Reader(bytes, 8).u32() : 1;
}

/**
 * Parse a font file's container and the tables every consumer needs before it can do anything else.
 *
 * Refusals are BY NAME, in the house style of `decodePng`/`decodeJpeg`: a parser that silently
 * mishandles a wrapper produces glyphs that are wrong in a way nobody sees until an export.
 */
export function parseSfnt(bytes: Uint8Array, faceIndex = 0): SfntFont {
  if (bytes.length < 12) throw new Error("not a font: fewer than 12 bytes");
  const head0 = new Reader(bytes);
  let version = head0.u32();

  if (version === MAGIC_WOFF)
    throw new Error(
      "unsupported WOFF font: the sfnt tables are zlib-compressed per table; pass it through woffToSfnt first",
    );
  if (version === MAGIC_WOFF2)
    throw new Error(
      "unsupported WOFF2 font: it is a Brotli stream over a re-encoded glyf, and this package takes no third-party dependency to read it",
    );

  let directoryAt = 0;
  let faceCount = 1;
  if (version === MAGIC_TTCF) {
    const r = new Reader(bytes, 4);
    r.u16(); // majorVersion
    r.u16(); // minorVersion
    faceCount = r.u32();
    if (faceIndex < 0 || faceIndex >= faceCount)
      throw new Error(`font collection has ${faceCount} face(s); face ${faceIndex} was requested`);
    r.seek(12 + 4 * faceIndex);
    directoryAt = r.u32();
    version = new Reader(bytes, directoryAt).u32();
  } else if (faceIndex !== 0) {
    throw new Error(`this is not a font collection; face ${faceIndex} was requested`);
  }

  if (version === MAGIC_TYP1)
    throw new Error("unsupported Apple 'typ1' sfnt (a wrapped PostScript Type 1 font)");
  const flavour: SfntFlavour =
    version === MAGIC_OTTO ? "cff"
    : version === 0x00010000 || version === MAGIC_TRUE ? "truetype"
    : (() => {
        throw new Error(
          `unsupported sfnt version 0x${version.toString(16).padStart(8, "0")} (expected 0x00010000, 'true' or 'OTTO')`,
        );
      })();

  const dir = new Reader(bytes, directoryAt + 4);
  const numTables = dir.u16();
  dir.skip(6); // searchRange, entrySelector, rangeShift — derivable, and no parser should trust them
  const tables = new Map<string, SfntTableRecord>();
  for (let i = 0; i < numTables; i++) {
    const tag = dir.tag();
    const checkSum = dir.u32();
    const offset = dir.u32();
    const length = dir.u32();
    if (offset + length > bytes.length)
      throw new Error(`corrupt font: table '${tag}' runs past the end of the file`);
    tables.set(tag, { tag, checkSum, offset, length });
  }

  if (!tables.has("head") && (tables.has("bhed") || tables.has("bdat") || tables.has("bloc")))
    throw new Error(
      "unsupported Apple bitmap-only font ('bdat'/'bloc' with 'bhed' in place of 'head'): it carries embedded bitmaps and no outlines at all",
    );
  if (tables.has("CFF2") && !tables.has("CFF ") && !tables.has("glyf"))
    throw new Error(
      "unsupported CFF2 (variable) font: its charstrings carry `blend` operators over an `fvar` axis space, which this package does not interpolate",
    );

  const head = readHead(bytes, required(tables, "head"));
  const hhea = readHhea(bytes, required(tables, "hhea"));
  const numGlyphs = readMaxpNumGlyphs(bytes, required(tables, "maxp"));
  const os2Record = tables.get("OS/2");
  const nameRecord = tables.get("name");

  return {
    bytes,
    flavour,
    sfntVersion: version,
    tables,
    head,
    hhea,
    numGlyphs,
    os2: os2Record ? readOs2(bytes, os2Record) : null,
    names: nameRecord ? readNames(bytes, nameRecord) : [],
    faceIndex,
    faceCount,
  };
}

function required(tables: Map<string, SfntTableRecord>, tag: string): SfntTableRecord {
  const t = tables.get(tag);
  if (!t) throw new Error(`corrupt font: no '${tag}' table`);
  return t;
}

/** The bytes of one table, as a subarray — no copy, because a glyf table can be megabytes. */
export function tableBytes(font: SfntFont, tag: string): Uint8Array | null {
  const t = font.tables.get(tag);
  return t ? font.bytes.subarray(t.offset, t.offset + t.length) : null;
}

function readHead(bytes: Uint8Array, rec: SfntTableRecord): HeadTable {
  if (rec.length < 54) throw new Error("corrupt font: 'head' is shorter than 54 bytes");
  const r = new Reader(bytes, rec.offset);
  r.u32(); // version
  const fontRevision = r.i32() / 65536;
  r.u32(); // checkSumAdjustment
  const magic = r.u32();
  if (magic !== 0x5f0f3cf5)
    throw new Error(`corrupt font: 'head' magic is 0x${magic.toString(16)}, not 0x5f0f3cf5`);
  const flags = r.u16();
  const unitsPerEm = r.u16();
  if (unitsPerEm < 16 || unitsPerEm > 16384)
    throw new Error(`corrupt font: unitsPerEm is ${unitsPerEm} (the spec allows 16..16384)`);
  r.skip(16); // created, modified
  const xMin = r.i16();
  const yMin = r.i16();
  const xMax = r.i16();
  const yMax = r.i16();
  const macStyle = r.u16();
  r.u16(); // lowestRecPPEM
  r.i16(); // fontDirectionHint
  const indexToLocFormat = r.i16();
  if (indexToLocFormat !== 0 && indexToLocFormat !== 1)
    throw new Error(`corrupt font: indexToLocFormat is ${indexToLocFormat}, not 0 or 1`);
  return { unitsPerEm, xMin, yMin, xMax, yMax, macStyle, indexToLocFormat, flags, fontRevision };
}

function readHhea(bytes: Uint8Array, rec: SfntTableRecord): HheaTable {
  if (rec.length < 36) throw new Error("corrupt font: 'hhea' is shorter than 36 bytes");
  const r = new Reader(bytes, rec.offset);
  r.u32(); // version
  const ascender = r.i16();
  const descender = r.i16();
  const lineGap = r.i16();
  const advanceWidthMax = r.u16();
  r.skip(20); // min/max side bearings, xMaxExtent, caret slope and offset, four reserved shorts
  const metricDataFormat = r.i16();
  if (metricDataFormat !== 0)
    throw new Error(`unsupported 'hhea' metricDataFormat ${metricDataFormat} (only 0 is defined)`);
  const numberOfHMetrics = r.u16();
  return { ascender, descender, lineGap, advanceWidthMax, numberOfHMetrics };
}

function readMaxpNumGlyphs(bytes: Uint8Array, rec: SfntTableRecord): number {
  if (rec.length < 6) throw new Error("corrupt font: 'maxp' is shorter than 6 bytes");
  return new Reader(bytes, rec.offset + 4).u16();
}

function readOs2(bytes: Uint8Array, rec: SfntTableRecord): Os2Table {
  const r = new Reader(bytes, rec.offset);
  const version = r.u16();
  r.i16(); // xAvgCharWidth
  const usWeightClass = r.u16();
  const usWidthClass = r.u16();
  r.skip(2 + 20 + 2 + 10 + 16 + 4); // fsType, sub/superscript + strikeout, sFamilyClass, panose, unicode ranges, achVendID
  const fsSelection = r.u16();
  r.skip(4); // usFirstCharIndex, usLastCharIndex
  const sTypoAscender = r.i16();
  const sTypoDescender = r.i16();
  const sTypoLineGap = r.i16();
  const usWinAscent = r.u16();
  const usWinDescent = r.u16();
  let sxHeight: number | null = null;
  let sCapHeight: number | null = null;
  // Version 2 added sxHeight/sCapHeight. Reading them from a version-0 table is reading the next
  // table's bytes, so the honest answer for an old face is "the face does not publish it".
  if (version >= 2 && rec.length >= 90) {
    r.skip(8); // ulCodePageRange1, ulCodePageRange2
    sxHeight = r.i16();
    sCapHeight = r.i16();
  }
  return {
    version,
    usWeightClass,
    usWidthClass,
    fsSelection,
    sTypoAscender,
    sTypoDescender,
    sTypoLineGap,
    usWinAscent,
    usWinDescent,
    sxHeight,
    sCapHeight,
  };
}

function readNames(bytes: Uint8Array, rec: SfntTableRecord): NameRecord[] {
  const r = new Reader(bytes, rec.offset);
  r.u16(); // format — 1 adds language tags, which change nothing we read
  const count = r.u16();
  const stringOffset = r.u16();
  const out: NameRecord[] = [];
  for (let i = 0; i < count; i++) {
    const platformId = r.u16();
    const encodingId = r.u16();
    const languageId = r.u16();
    const nameId = r.u16();
    const length = r.u16();
    const offset = r.u16();
    const at = rec.offset + stringOffset + offset;
    if (at + length > bytes.length) continue;
    const raw = bytes.subarray(at, at + length);
    out.push({ platformId, encodingId, languageId, nameId, value: decodeNameString(platformId, encodingId, raw) });
  }
  return out;
}

/**
 * Windows and Unicode name strings are UTF-16BE; Macintosh Roman is a single-byte encoding whose low
 * half is ASCII. We decode the ASCII half exactly and leave the accented upper half as U+FFFD rather
 * than shipping a 128-entry MacRoman table for a string used in a report.
 */
function decodeNameString(platformId: number, encodingId: number, raw: Uint8Array): string {
  const utf16 = platformId === 3 || platformId === 0 || (platformId === 2 && encodingId === 1);
  if (!utf16) {
    let s = "";
    for (let i = 0; i < raw.length; i++) {
      const b = raw[i]!;
      s += b < 0x80 ? String.fromCharCode(b) : "�";
    }
    return s;
  }
  let s = "";
  for (let i = 0; i + 1 < raw.length; i += 2) s += String.fromCharCode((raw[i]! << 8) | raw[i + 1]!);
  return s;
}

/** Name ids that matter, by the priority a font's own naming conventions give them. */
export const NAME_ID = {
  copyright: 0,
  family: 1,
  subfamily: 2,
  uniqueId: 3,
  fullName: 4,
  version: 5,
  postScriptName: 6,
  trademark: 7,
  manufacturer: 8,
  designer: 9,
  license: 13,
  typographicFamily: 16,
  typographicSubfamily: 17,
} as const;

/** The best available string for a name id: prefer Windows/English, then Unicode, then anything. */
export function fontName(font: SfntFont, nameId: number): string | null {
  const candidates = font.names.filter((n) => n.nameId === nameId && n.value.length > 0);
  if (!candidates.length) return null;
  return (
    candidates.find((n) => n.platformId === 3 && n.languageId === 0x0409)?.value ??
    candidates.find((n) => n.platformId === 3)?.value ??
    candidates.find((n) => n.platformId === 0)?.value ??
    candidates[0]!.value
  );
}

/**
 * The sfnt checksum of a byte range: uint32s, big-endian, summed mod 2^32, with the tail zero-padded
 * to a four-byte boundary. Written here because the test fixture writes REAL checksums and verifies
 * them against this function — bytes from the spec on one side, the parser on the other.
 */
export function tableChecksum(bytes: Uint8Array, offset: number, length: number): number {
  let sum = 0;
  const end = offset + length;
  for (let i = offset; i < end; i += 4) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const b3 = bytes[i + 3] ?? 0;
    sum = (sum + (((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3)) >>> 0;
  }
  return sum >>> 0;
}

/** Verify every table's stored checksum. `head` is excluded because its own value is self-referential. */
export function verifyChecksums(font: SfntFont): Array<{ tag: string; stored: number; computed: number }> {
  const bad: Array<{ tag: string; stored: number; computed: number }> = [];
  for (const rec of font.tables.values()) {
    if (rec.tag === "head") continue;
    const computed = tableChecksum(font.bytes, rec.offset, rec.length);
    if (computed !== rec.checkSum) bad.push({ tag: rec.tag, stored: rec.checkSum, computed });
  }
  return bad;
}
