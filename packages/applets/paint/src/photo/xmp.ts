/**
 * A PHOTO'S RATING AND ITS PICK, IN THE PHOTO'S OWN FILE — the XMP packet a PNG (an `iTXt` chunk, keyword
 * `XML:com.adobe.xmp`), a JPEG (an APP1 segment) or a WebP (an `XMP ` RIFF chunk) carries, the place every photo tool
 * reads and writes `xmp:Rating`. No sidecar and no catalog: the stars go where the picture goes. The XMP rule for a
 * rejected photo is the rating -1. XMP has no pick field; a pick is the photo's `xmp:Label` word "Pick" — the standard
 * field for the user's own word about a photo (`docs/creative-apps.md` § paint and photo). Other formats have no XMP
 * place here and are not rated.
 *
 * PURE: bytes in, bytes or a number out. Every other chunk and segment is kept as it was, byte for byte.
 */

export const RATEABLE = /\.(png|jpe?g|webp)$/i;

const XMP_KEYWORD = "XML:com.adobe.xmp";
const JPEG_XMP = "http://ns.adobe.com/xap/1.0/\0";
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PICK = "Pick";
const utf8 = new TextEncoder();
const text = new TextDecoder();

/** The rating a photo's XMP says (-1 rejected, 0..5 stars), or null when it says none. */
export function readRating(bytes: Uint8Array, name: string): number | null {
  const packet = readPacket(bytes, name);
  const m = packet && /xmp:Rating\s*=\s*["'](-?\d+)["']|<xmp:Rating>\s*(-?\d+)\s*<\/xmp:Rating>/.exec(packet);
  return m ? Number(m[1] ?? m[2]) : null;
}

/** The photo with `rating` (-1..5) in its XMP: the packet it had, with the rating changed or added. */
export function writeRating(bytes: Uint8Array, name: string, rating: number): Uint8Array {
  if (!Number.isInteger(rating) || rating < -1 || rating > 5) throw new Error(`a rating is -1 (rejected) or 0..5 stars, not ${rating}`);
  return withPacket(bytes, name, withRating(readPacket(bytes, name), rating));
}

/** Whether the photo's XMP label says "Pick" — the word this app writes for a pick (XMP has no pick field). */
export function readPick(bytes: Uint8Array, name: string): boolean {
  const packet = readPacket(bytes, name);
  return !!packet && /xmp:Label\s*=\s*["']Pick["']|<xmp:Label>\s*Pick\s*<\/xmp:Label>/.test(packet);
}

/** The photo with its pick set (`xmp:Label "Pick"`) or cleared (the label removed when it is `Pick`; another label is
 *  left alone). Clearing a photo with no packet keeps every byte. */
export function writePick(bytes: Uint8Array, name: string, pick: boolean): Uint8Array {
  const packet = readPacket(bytes, name);
  if (!pick && !readPick(bytes, name)) return bytes;
  return withPacket(bytes, name, withLabel(packet, pick ? PICK : null));
}

/** The photo's bytes with `packet` in the XMP place its format has. */
function withPacket(bytes: Uint8Array, name: string, packet: string): Uint8Array {
  if (/\.png$/i.test(name)) return pngWithPacket(bytes, packet);
  if (/\.jpe?g$/i.test(name)) return jpegWithPacket(bytes, packet);
  if (/\.webp$/i.test(name)) return webpWithPacket(bytes, packet);
  throw new Error(`${name}: only a PNG, a JPEG or a WebP carries XMP here`);
}

function withRating(packet: string | null, rating: number): string {
  if (!packet) return newPacket(`xmp:Rating="${rating}"`);
  if (/xmp:Rating\s*=\s*["']-?\d+["']/.test(packet)) return packet.replace(/xmp:Rating\s*=\s*["']-?\d+["']/, `xmp:Rating="${rating}"`);
  if (/<xmp:Rating>/.test(packet)) return packet.replace(/<xmp:Rating>\s*-?\d+\s*<\/xmp:Rating>/, `<xmp:Rating>${rating}</xmp:Rating>`);
  return addAttribute(packet, `xmp:Rating="${rating}"`);
}

/** The packet with `xmp:Label` set to `label`, or with this app's `Pick` word removed when `label` is null. Another
 *  label is kept: the pick only ever writes or removes `Pick`. */
function withLabel(packet: string | null, label: string | null): string {
  if (!packet) return newPacket(`xmp:Label="${label}"`);
  if (label === null) {
    if (/xmp:Label\s*=\s*["']Pick["']/.test(packet)) return packet.replace(/\s+xmp:Label\s*=\s*["']Pick["']/, "");
    if (/<xmp:Label>\s*Pick\s*<\/xmp:Label>/.test(packet)) return packet.replace(/<xmp:Label>\s*Pick\s*<\/xmp:Label>/, "");
    return packet;
  }
  if (/xmp:Label\s*=\s*["'][^"']*["']/.test(packet)) return packet.replace(/xmp:Label\s*=\s*["'][^"']*["']/, `xmp:Label="${label}"`);
  if (/<xmp:Label>/.test(packet)) return packet.replace(/<xmp:Label>\s*[^<]*\s*<\/xmp:Label>/, `<xmp:Label>${label}</xmp:Label>`);
  return addAttribute(packet, `xmp:Label="${label}"`);
}

function newPacket(property: string): string {
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" ${property}/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
}

function addAttribute(packet: string, property: string): string {
  const ns = /xmlns:xmp\s*=/.test(packet) ? "" : ` xmlns:xmp="http://ns.adobe.com/xap/1.0/"`;
  return packet.replace(/<rdf:Description\b/, `<rdf:Description${ns} ${property}`);
}

// ── PNG ──────────────────────────────────────────────────────────────────────────────────────────

interface Chunk {
  type: string;
  start: number;
  end: number;
  data: Uint8Array;
}

function pngChunks(bytes: Uint8Array): Chunk[] {
  if (!PNG_SIGNATURE.every((b, i) => bytes[i] === b)) throw new Error("not a PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Chunk[] = [];
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const end = at + 12 + length;
    out.push({ type, start: at, end, data: bytes.subarray(at + 8, at + 8 + length) });
    at = end;
    if (type === "IEND") break;
  }
  return out;
}

function isXmpChunk(c: Chunk): boolean {
  return c.type === "iTXt" && text.decode(c.data.subarray(0, XMP_KEYWORD.length + 1)) === `${XMP_KEYWORD}\0`;
}

function pngPacket(bytes: Uint8Array): string | null {
  const c = pngChunks(bytes).find(isXmpChunk);
  if (!c) return null;
  // keyword \0, compression flag, method, language \0, translated keyword \0, text (uncompressed here).
  let at = XMP_KEYWORD.length + 1;
  if (c.data[at] !== 0) return null;
  at += 2;
  at = c.data.indexOf(0, at) + 1;
  at = c.data.indexOf(0, at) + 1;
  return text.decode(c.data.subarray(at));
}

function pngWithPacket(bytes: Uint8Array, packet: string): Uint8Array {
  const chunks = pngChunks(bytes);
  const body = utf8.encode(packet);
  const data = new Uint8Array(XMP_KEYWORD.length + 5 + body.length);
  data.set(utf8.encode(XMP_KEYWORD));
  data.set(body, XMP_KEYWORD.length + 5);
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(utf8.encode("iTXt"), 4);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  // The packet goes where it was, or just after IHDR: a reader finds it before the pixels.
  const old = chunks.find(isXmpChunk);
  const at = old ?? chunks[0]!;
  const before = bytes.subarray(0, old ? old.start : at.end);
  const after = bytes.subarray(old ? old.end : at.end);
  const out = new Uint8Array(before.length + chunk.length + after.length);
  out.set(before);
  out.set(chunk, before.length);
  out.set(after, before.length + chunk.length);
  return out;
}

let table: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of bytes) c = table[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ── JPEG ─────────────────────────────────────────────────────────────────────────────────────────

interface Segment {
  marker: number;
  start: number;
  end: number;
}

/** The segments before the image data (SOS), each with its marker. */
function jpegSegments(bytes: Uint8Array): Segment[] {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("not a JPEG");
  const out: Segment[] = [];
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; ) {
    const marker = bytes[at + 1]!;
    if (marker === 0xda) break;
    const end = at + 2 + ((bytes[at + 2]! << 8) | bytes[at + 3]!);
    out.push({ marker, start: at, end });
    at = end;
  }
  return out;
}

function isXmpSegment(bytes: Uint8Array, s: Segment): boolean {
  return s.marker === 0xe1 && text.decode(bytes.subarray(s.start + 4, s.start + 4 + JPEG_XMP.length)) === JPEG_XMP;
}

function jpegPacket(bytes: Uint8Array): string | null {
  const s = jpegSegments(bytes).find((x) => isXmpSegment(bytes, x));
  return s ? text.decode(bytes.subarray(s.start + 4 + JPEG_XMP.length, s.end)) : null;
}

function jpegWithPacket(bytes: Uint8Array, packet: string): Uint8Array {
  const segments = jpegSegments(bytes);
  const body = utf8.encode(JPEG_XMP + packet);
  if (body.length + 2 > 0xffff) throw new Error("the XMP packet is larger than one JPEG segment");
  const seg = new Uint8Array(4 + body.length);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg[2] = (body.length + 2) >> 8;
  seg[3] = (body.length + 2) & 0xff;
  seg.set(body, 4);
  // Where the packet was, or after the JFIF/EXIF headers at the top of the file.
  const old = segments.find((x) => isXmpSegment(bytes, x));
  const lead = segments.filter((x) => x.marker === 0xe0 || x.marker === 0xe1).at(-1);
  const cut = old ? old.start : lead ? lead.end : 2;
  const resume = old ? old.end : cut;
  const out = new Uint8Array(bytes.length - (resume - cut) + seg.length);
  out.set(bytes.subarray(0, cut));
  out.set(seg, cut);
  out.set(bytes.subarray(resume), cut + seg.length);
  return out;
}

// ── WebP ─────────────────────────────────────────────────────────────────────────────────────────

interface RiffChunk {
  fourcc: string;
  start: number;
  end: number;
  data: Uint8Array;
}

function webpChunks(bytes: Uint8Array): RiffChunk[] {
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF" || String.fromCharCode(...bytes.subarray(8, 12)) !== "WEBP") throw new Error("not a WebP");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: RiffChunk[] = [];
  for (let at = 12; at + 8 <= bytes.length; ) {
    const fourcc = String.fromCharCode(...bytes.subarray(at, at + 4));
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size & 1);
    out.push({ fourcc, start: at, end, data: bytes.subarray(at + 8, at + 8 + size) });
    at = end;
  }
  return out;
}

function isXmpRiffChunk(c: RiffChunk): boolean {
  return c.fourcc === "XMP ";
}

function webpPacket(bytes: Uint8Array): string | null {
  const c = webpChunks(bytes).find(isXmpRiffChunk);
  return c ? text.decode(c.data) : null;
}

/** The canvas a simple-format WebP's bit stream names: its width and height, to make the extended header. */
function webpCanvas(chunks: readonly RiffChunk[]): { width: number; height: number; alpha: boolean } | null {
  const vp8x = chunks.find((c) => c.fourcc === "VP8X");
  if (vp8x) {
    const d = vp8x.data;
    return { width: 1 + (d[4]! | (d[5]! << 8) | (d[6]! << 16)), height: 1 + (d[7]! | (d[8]! << 8) | (d[9]! << 16)), alpha: !!(d[0]! & 0x10) };
  }
  const vp8 = chunks.find((c) => c.fourcc === "VP8 ");
  if (vp8) {
    const d = vp8.data;
    if (d[3] !== 0x9d || d[4] !== 0x01 || d[5] !== 0x2a) return null;
    return { width: (d[6]! | (d[7]! << 8)) & 0x3fff, height: (d[8]! | (d[9]! << 8)) & 0x3fff, alpha: !!chunks.find((c) => c.fourcc === "ALPH") };
  }
  const vp8l = chunks.find((c) => c.fourcc === "VP8L");
  if (vp8l) {
    const d = vp8l.data;
    if (d[0] !== 0x2f) return null;
    const bits = (d[1]! | (d[2]! << 8) | (d[3]! << 16) | (d[4]! << 24)) >>> 0;
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff), alpha: !!((bits >>> 28) & 1) };
  }
  return null;
}

/** A `VP8X` chunk for a simple-format file that gains XMP: the XMP flag is set and the canvas is the bit stream's. */
function webpExtendedHead(width: number, height: number, alpha: boolean, withXmp: boolean): Uint8Array {
  const chunk = new Uint8Array(18); // fourcc + size + 10 bytes
  chunk.set(utf8.encode("VP8X"), 0);
  new DataView(chunk.buffer).setUint32(4, 10, true);
  chunk[8] = (alpha ? 0x10 : 0) | (withXmp ? 0x04 : 0);
  const w = width - 1, h = height - 1;
  chunk[12] = w & 0xff;
  chunk[13] = (w >> 8) & 0xff;
  chunk[14] = (w >> 16) & 0xff;
  chunk[15] = h & 0xff;
  chunk[16] = (h >> 8) & 0xff;
  chunk[17] = (h >> 16) & 0xff;
  return chunk;
}

function webpWithPacket(bytes: Uint8Array, packet: string): Uint8Array {
  const chunks = webpChunks(bytes);
  const body = utf8.encode(packet);
  const pad = body.length & 1; // a RIFF chunk is padded to an even length
  const chunk = new Uint8Array(8 + body.length + pad);
  chunk.set(utf8.encode("XMP "), 0);
  new DataView(chunk.buffer).setUint32(4, body.length, true);
  chunk.set(body, 8);
  const old = chunks.find(isXmpRiffChunk);
  const riff = (out: Uint8Array): Uint8Array => {
    new DataView(out.buffer).setUint32(4, out.length - 8, true);
    return out;
  };
  if (old) {
    const out = new Uint8Array(bytes.length - (old.end - old.start) + chunk.length);
    out.set(bytes.subarray(0, old.start));
    out.set(chunk, old.start);
    out.set(bytes.subarray(old.end), old.start + chunk.length);
    return riff(out);
  }
  // A simple-format file becomes the extended format: `VP8X` comes first, its XMP flag set, and the packet follows it.
  const head = chunks[0];
  const canvas = head?.fourcc === "VP8X" ? null : webpCanvas(chunks);
  if (head?.fourcc !== "VP8X" && !canvas) throw new Error("not a WebP: its bit stream names no canvas");
  const at = canvas ? 12 : head!.end;
  const made = canvas ? webpExtendedHead(canvas.width, canvas.height, canvas.alpha, true) : new Uint8Array(0);
  const out = new Uint8Array(bytes.length + made.length + chunk.length);
  out.set(bytes.subarray(0, at));
  out.set(made, at);
  out.set(chunk, at + made.length);
  out.set(bytes.subarray(at), at + made.length + chunk.length);
  if (!canvas) out[at + 8] = out[at + 8]! | 0x04; // the header says the packet is there
  return riff(out);
}

function readPacket(bytes: Uint8Array, name: string): string | null {
  if (/\.png$/i.test(name)) return pngPacket(bytes);
  if (/\.jpe?g$/i.test(name)) return jpegPacket(bytes);
  if (/\.webp$/i.test(name)) return webpPacket(bytes);
  return null;
}
