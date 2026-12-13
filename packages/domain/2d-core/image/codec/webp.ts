/**
 * A PORTABLE LOSSLESS WEBP CODEC, so a WebP is the same bytes and the same pixels wherever it is made or read: the
 * editor, the api Worker, a headless eval. A browser's `canvas.toBlob("image/webp")` is lossy by default, exists only in
 * a browser, and differs between browsers.
 *
 * What it reads: the lossless bitstream (VP8L) in full, in the simple container (`RIFF/WEBP/VP8L`) and in the extended
 * one (`VP8X` with a `VP8L` chunk; ICC, EXIF and XMP chunks are skipped). The four transforms (predictor with its 14
 * modes, cross-colour, subtract-green, colour indexing with pixel bundling), the colour cache, the entropy image,
 * simple and normal prefix codes, and backward references with the 2D distance map.
 *
 * What it refuses, by name: lossy WebP (a `VP8 ` chunk, with or without `ALPH`) and animated WebP (`ANIM`/`ANMF`).
 *
 * What it writes: lossless only, in the simple container. The encoder picks colour indexing for a picture of few
 * colours, otherwise subtract-green and the predictor transform where they lower the estimated entropy, then LZ77
 * backward references and length-limited canonical prefix codes. It uses no colour cache and one prefix-code group.
 * Every choice is made with integer arithmetic on the pixels, so one picture gives one file.
 */

import { createSurface, defaultDescriptor, setSample, type Sample, type Surface2D, type SurfaceDescriptor } from "../surface.js";

const MAX_SIDE = 16383; // what libwebp reads and writes
const MAX_CODE_LENGTH = 15;
const LENGTH_CODES = 24;
const DISTANCE_CODES = 40;
const MAX_LENGTH = 4096;
// The largest distance the 40 distance codes hold, less the 120 codes of the 2D map.
const MAX_DISTANCE = (1 << 20) - 120;
const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

// The 2D distance map (specification § 5.2.2): distance codes 1..120 name a near pixel as (dx, dy) pairs.
const DISTANCE_MAP = [
  0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3, -1, 3, 3, 1, -3, 1, 2, 3, -2, 3, 3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1,
  3, 3, -3, 3, 2, 4, -2, 4, 4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0, 1, 5, -1, 5, 5, 1, -5, 1, 2, 5, -2, 5, 5, 2, -5, 2, 4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6, 6, 0,
  1, 6, -1, 6, 6, 1, -6, 1, 2, 6, -2, 6, 6, 2, -6, 2, 4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7, -1, 7, 5, 5, -5, 5, 7, 1, -7, 1, 4, 6, -4, 6, 6, 4, -6, 4,
  2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7, 7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5, 8, 0, 4, 7, -4, 7, 7, 4, -7, 4, 8, 1, 8, 2, 6, 6, -6, 6, 8, 3, 5, 7, -5, 7, 7, 5, -7, 5, 8, 4, 6, 7,
  -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
];

// (dy, dx + 7) to distance code, the inverse of DISTANCE_MAP; 0 where the map has no entry.
const PLANE_CODE = new Uint8Array(8 * 16);
for (let code = 0; code < 120; code++) PLANE_CODE[DISTANCE_MAP[code * 2 + 1]! * 16 + DISTANCE_MAP[code * 2]! + 7] = code + 1;

function fourcc(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
}

function u32le(bytes: Uint8Array, at: number): number {
  return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
}

export function isWebp(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && fourcc(bytes, 0) === "RIFF" && fourcc(bytes, 8) === "WEBP";
}

// ── pixel arithmetic ─────────────────────────────────────────────────────────────────────────────
// A pixel is one uint32, 0xAARRGGBB. Every operation is per channel, modulo 256.

function addPixels(a: number, b: number): number {
  return (((a & 0xff00ff00) + (b & 0xff00ff00)) & 0xff00ff00) | (((a & 0x00ff00ff) + (b & 0x00ff00ff)) & 0x00ff00ff);
}

function subPixels(a: number, b: number): number {
  // The constants fill the gaps between channels, so a borrow stops there instead of reaching the next channel.
  return ((0x00ff00ff + (a & 0xff00ff00) - (b & 0xff00ff00)) & 0xff00ff00) | ((0xff00ff00 + (a & 0x00ff00ff) - (b & 0x00ff00ff)) & 0x00ff00ff);
}

function average2(a: number, b: number): number {
  return ((((a ^ b) & 0xfefefefe) >>> 1) + (a & b)) | 0;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function select(left: number, top: number, topLeft: number): number {
  // Manhattan distance of the gradient estimate (left + top - topLeft) to each neighbour; the nearer one wins.
  const toLeft =
    Math.abs((top >>> 24) - (topLeft >>> 24)) +
    Math.abs(((top >> 16) & 0xff) - ((topLeft >> 16) & 0xff)) +
    Math.abs(((top >> 8) & 0xff) - ((topLeft >> 8) & 0xff)) +
    Math.abs((top & 0xff) - (topLeft & 0xff));
  const toTop =
    Math.abs((left >>> 24) - (topLeft >>> 24)) +
    Math.abs(((left >> 16) & 0xff) - ((topLeft >> 16) & 0xff)) +
    Math.abs(((left >> 8) & 0xff) - ((topLeft >> 8) & 0xff)) +
    Math.abs((left & 0xff) - (topLeft & 0xff));
  return toLeft < toTop ? left : top;
}

function clampAddSubtractFull(a: number, b: number, c: number): number {
  return (
    (clamp255((a >>> 24) + (b >>> 24) - (c >>> 24)) << 24) |
    (clamp255(((a >> 16) & 0xff) + ((b >> 16) & 0xff) - ((c >> 16) & 0xff)) << 16) |
    (clamp255(((a >> 8) & 0xff) + ((b >> 8) & 0xff) - ((c >> 8) & 0xff)) << 8) |
    clamp255((a & 0xff) + (b & 0xff) - (c & 0xff))
  );
}

/** One channel of mode 13. The half difference rounds toward zero, as C integer division does. */
function addHalfDifference(a: number, b: number): number {
  return clamp255(a + (((a - b) / 2) | 0));
}

function clampAddSubtractHalf(a: number, b: number): number {
  return (
    (addHalfDifference(a >>> 24, b >>> 24) << 24) |
    (addHalfDifference((a >> 16) & 0xff, (b >> 16) & 0xff) << 16) |
    (addHalfDifference((a >> 8) & 0xff, (b >> 8) & 0xff) << 8) |
    addHalfDifference(a & 0xff, b & 0xff)
  );
}

/**
 * The predicted value of pixel `i` in `mode`, from its left, top, top-left and top-right neighbours. Valid only off the
 * first row and the first column. The top-right of a row's last pixel is the first pixel of that row, which is what
 * `i - width + 1` reads.
 */
function predict(mode: number, d: Uint32Array, i: number, width: number): number {
  switch (mode) {
    case 1:
      return d[i - 1]!;
    case 2:
      return d[i - width]!;
    case 3:
      return d[i - width + 1]!;
    case 4:
      return d[i - width - 1]!;
    case 5:
      return average2(average2(d[i - 1]!, d[i - width + 1]!), d[i - width]!);
    case 6:
      return average2(d[i - 1]!, d[i - width - 1]!);
    case 7:
      return average2(d[i - 1]!, d[i - width]!);
    case 8:
      return average2(d[i - width - 1]!, d[i - width]!);
    case 9:
      return average2(d[i - width]!, d[i - width + 1]!);
    case 10:
      return average2(average2(d[i - 1]!, d[i - width - 1]!), average2(d[i - width]!, d[i - width + 1]!));
    case 11:
      return select(d[i - 1]!, d[i - width]!, d[i - width - 1]!);
    case 12:
      return clampAddSubtractFull(d[i - 1]!, d[i - width]!, d[i - width - 1]!);
    case 13:
      return clampAddSubtractHalf(average2(d[i - 1]!, d[i - width]!), d[i - width - 1]!);
    default:
      // Mode 0, and the two unassigned values of the 4-bit field, predict opaque black.
      return 0xff000000;
  }
}

/** The sign-extended product of two bytes, scaled as the cross-colour transform scales it. */
function colorDelta(t: number, c: number): number {
  return (((t << 24) >> 24) * ((c << 24) >> 24)) >> 5;
}

/** Split a length or a distance into its prefix symbol and extra bits (specification § 5.2.2). */
function prefixOf(value: number): { symbol: number; extraBits: number; extra: number } {
  const v = value - 1;
  if (v < 4) return { symbol: v, extraBits: 0, extra: 0 };
  const high = 31 - Math.clz32(v);
  const extraBits = high - 1;
  return { symbol: 2 * high + ((v >> extraBits) & 1), extraBits, extra: v & ((1 << extraBits) - 1) };
}

// ── decoder ──────────────────────────────────────────────────────────────────────────────────────

class BitReader {
  /** In bits from the start of `bytes`. */
  pos = 0;
  constructor(private readonly bytes: Uint8Array) {}

  /** The next `n` bits (at most 24) without consuming them. Bits past the end read as zero; `check` finds that. */
  peek(n: number): number {
    const b = this.bytes;
    const p = this.pos >> 3;
    const word = ((b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> (this.pos & 7)) & ((1 << n) - 1);
    return word;
  }

  read(n: number): number {
    const v = this.peek(n);
    this.pos += n;
    return v;
  }

  check(): void {
    if (this.pos > this.bytes.length * 8) throw new Error("webp: the lossless bitstream is truncated");
  }
}

const ROOT_BITS = 8;

/** A canonical prefix code, read least significant bit first. */
class PrefixCode {
  /** The only symbol of a one-symbol code, which takes no bits; otherwise -1. */
  private single = -1;
  /** `length << 16 | symbol` for every ROOT_BITS-bit window that starts with a code of at most ROOT_BITS; else 0. */
  private readonly root = new Int32Array(1 << ROOT_BITS);
  private readonly count = new Uint16Array(MAX_CODE_LENGTH + 1);
  private readonly sorted: Uint16Array;

  constructor(lengths: Uint8Array) {
    let used = 0;
    let last = 0;
    for (let s = 0; s < lengths.length; s++) {
      const length = lengths[s]!;
      if (length) {
        this.count[length]!++;
        used++;
        last = s;
      }
    }
    this.sorted = new Uint16Array(used);
    if (used === 0) throw new Error("webp: a prefix code has no symbols");
    if (used === 1) {
      this.single = last;
      return;
    }
    const offset = new Uint16Array(MAX_CODE_LENGTH + 2);
    const next = new Uint32Array(MAX_CODE_LENGTH + 2);
    let space = 1;
    let code = 0;
    for (let length = 1; length <= MAX_CODE_LENGTH; length++) {
      space = space * 2 - this.count[length]!;
      if (space < 0) throw new Error("webp: a prefix code is over-subscribed");
      offset[length + 1] = offset[length]! + this.count[length]!;
      next[length] = code;
      code = (code + this.count[length]!) << 1;
    }
    if (space !== 0) throw new Error("webp: a prefix code is incomplete");
    for (let s = 0; s < lengths.length; s++) {
      const length = lengths[s]!;
      if (!length) continue;
      this.sorted[offset[length]!++] = s;
      if (length > ROOT_BITS) continue;
      let c = next[length]!++;
      let reversed = 0;
      for (let k = 0; k < length; k++, c >>= 1) reversed = (reversed << 1) | (c & 1);
      for (let at = reversed; at < 1 << ROOT_BITS; at += 1 << length) this.root[at] = (length << 16) | s;
    }
  }

  read(bits: BitReader): number {
    if (this.single >= 0) return this.single;
    const entry = this.root[bits.peek(ROOT_BITS)]!;
    if (entry) {
      bits.pos += entry >> 16;
      return entry & 0xffff;
    }
    // A code longer than the root table: walk the canonical code one bit at a time.
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length <= MAX_CODE_LENGTH; length++) {
      code |= bits.read(1);
      const count = this.count[length]!;
      if (code - count < first) return this.sorted[index + (code - first)]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error("webp: a prefix code that is not in its table");
  }
}

function readPrefixCode(bits: BitReader, alphabet: number): PrefixCode {
  const lengths = new Uint8Array(alphabet);
  if (bits.read(1)) {
    // Simple: one or two symbols, each below 256.
    const two = bits.read(1);
    lengths[bits.read(bits.read(1) ? 8 : 1)] = 1;
    if (two) lengths[bits.read(8)] = 1;
    return new PrefixCode(lengths);
  }
  const codeLengthLengths = new Uint8Array(19);
  const n = 4 + bits.read(4);
  for (let i = 0; i < n; i++) codeLengthLengths[CODE_LENGTH_ORDER[i]!] = bits.read(3);
  const codeLengthCode = new PrefixCode(codeLengthLengths);
  // A count of code-length symbols to read, when the tail of the alphabet is unused.
  let tokens = alphabet;
  if (bits.read(1)) {
    tokens = 2 + bits.read(2 + 2 * bits.read(3));
    if (tokens > alphabet) throw new Error("webp: a prefix code declares more lengths than its alphabet");
  }
  let symbol = 0;
  let previous = 8;
  while (symbol < alphabet && tokens-- > 0) {
    const token = codeLengthCode.read(bits);
    if (token < 16) {
      lengths[symbol++] = token;
      if (token) previous = token;
      continue;
    }
    // 16 repeats the last length that was not zero; 17 and 18 write runs of zero.
    const repeat = token === 16 ? 3 + bits.read(2) : token === 17 ? 3 + bits.read(3) : 11 + bits.read(7);
    if (symbol + repeat > alphabet) throw new Error("webp: a run of code lengths passes the end of its alphabet");
    if (token === 16) lengths.fill(previous, symbol, symbol + repeat);
    symbol += repeat;
  }
  bits.check();
  return new PrefixCode(lengths);
}

interface CodeGroup {
  green: PrefixCode;
  red: PrefixCode;
  blue: PrefixCode;
  alpha: PrefixCode;
  distance: PrefixCode;
}

function readLengthOrDistance(bits: BitReader, symbol: number): number {
  if (symbol < 4) return symbol + 1;
  const extraBits = (symbol - 2) >> 1;
  return ((2 + (symbol & 1)) << extraBits) + bits.read(extraBits) + 1;
}

/**
 * Read one entropy-coded image. The picture itself (`main`) may carry an entropy image that gives each block of pixels
 * its own group of prefix codes; the images inside transforms have one group.
 */
function readImage(bits: BitReader, width: number, height: number, main: boolean): Uint32Array {
  let cacheBits = 0;
  if (bits.read(1)) {
    cacheBits = bits.read(4);
    if (cacheBits < 1 || cacheBits > 11) throw new Error(`webp: a colour cache of ${cacheBits} bits is not valid`);
  }
  let groupBits = 0;
  let groupWidth = 0;
  let groupOf: Uint32Array | null = null;
  let groupCount = 1;
  if (main && bits.read(1)) {
    groupBits = bits.read(3) + 2;
    groupWidth = (width + (1 << groupBits) - 1) >> groupBits;
    groupOf = readImage(bits, groupWidth, (height + (1 << groupBits) - 1) >> groupBits, false);
    for (let i = 0; i < groupOf.length; i++) {
      groupOf[i] = (groupOf[i]! >> 8) & 0xffff;
      if (groupOf[i]! >= groupCount) groupCount = groupOf[i]! + 1;
    }
  }
  const groups: CodeGroup[] = [];
  for (let g = 0; g < groupCount; g++) {
    groups.push({
      green: readPrefixCode(bits, 256 + LENGTH_CODES + (cacheBits ? 1 << cacheBits : 0)),
      red: readPrefixCode(bits, 256),
      blue: readPrefixCode(bits, 256),
      alpha: readPrefixCode(bits, 256),
      distance: readPrefixCode(bits, DISTANCE_CODES),
    });
  }

  const total = width * height;
  const out = new Uint32Array(total);
  const cache = cacheBits ? new Uint32Array(1 << cacheBits) : null;
  const cacheShift = 32 - cacheBits;
  let group = groups[0]!;
  let at = 0;
  let x = 0;
  let y = 0;
  while (at < total) {
    if (groupOf) group = groups[groupOf[(y >> groupBits) * groupWidth + (x >> groupBits)]!]!;
    const symbol = group.green.read(bits);
    if (symbol < 256) {
      const red = group.red.read(bits);
      const blue = group.blue.read(bits);
      const alpha = group.alpha.read(bits);
      const pixel = ((alpha << 24) | (red << 16) | (symbol << 8) | blue) >>> 0;
      out[at++] = pixel;
      if (cache) cache[Math.imul(pixel, 0x1e35a7bd) >>> cacheShift] = pixel;
      if (++x === width) {
        x = 0;
        y++;
        // A file cut short reads zeros for ever; one check a row stops it early.
        bits.check();
      }
    } else if (symbol < 256 + LENGTH_CODES) {
      const length = readLengthOrDistance(bits, symbol - 256);
      const code = readLengthOrDistance(bits, group.distance.read(bits));
      let distance = code - 120;
      if (code <= 120) {
        distance = DISTANCE_MAP[(code - 1) * 2]! + DISTANCE_MAP[(code - 1) * 2 + 1]! * width;
        if (distance < 1) distance = 1;
      }
      if (distance > at) throw new Error("webp: a backward reference starts before the first pixel");
      if (at + length > total) throw new Error("webp: a backward reference runs past the last pixel");
      for (let k = 0; k < length; k++, at++) {
        const pixel = out[at - distance]!;
        out[at] = pixel;
        if (cache) cache[Math.imul(pixel, 0x1e35a7bd) >>> cacheShift] = pixel;
      }
      x += length;
      while (x >= width) {
        x -= width;
        y++;
      }
      bits.check();
    } else {
      const index = symbol - 256 - LENGTH_CODES;
      // The cache needs no update: this pixel is already in the slot it would be written to.
      out[at++] = cache![index]!;
      if (++x === width) {
        x = 0;
        y++;
      }
    }
  }
  bits.check();
  return out;
}

type Transform =
  | { kind: "predictor"; width: number; bits: number; data: Uint32Array }
  | { kind: "cross-colour"; width: number; bits: number; data: Uint32Array }
  | { kind: "subtract-green" }
  | { kind: "colour-indexing"; width: number; bits: number; palette: Uint32Array };

function undoPredictor(d: Uint32Array, width: number, height: number, bits: number, modes: Uint32Array): void {
  const modesWidth = (width + (1 << bits) - 1) >> bits;
  d[0] = addPixels(d[0]!, 0xff000000);
  for (let x = 1; x < width; x++) d[x] = addPixels(d[x]!, d[x - 1]!);
  for (let y = 1; y < height; y++) {
    const row = y * width;
    d[row] = addPixels(d[row]!, d[row - width]!);
    const modeRow = (y >> bits) * modesWidth;
    for (let x = 1; x < width; x++) {
      const mode = (modes[modeRow + (x >> bits)]! >> 8) & 0xf;
      d[row + x] = addPixels(d[row + x]!, predict(mode, d, row + x, width));
    }
  }
}

function undoCrossColour(d: Uint32Array, width: number, height: number, bits: number, data: Uint32Array): void {
  const dataWidth = (width + (1 << bits) - 1) >> bits;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const m = data[(y >> bits) * dataWidth + (x >> bits)]!;
      const p = d[y * width + x]!;
      const green = (p >> 8) & 0xff;
      const red = (((p >> 16) & 0xff) + colorDelta(m & 0xff, green)) & 0xff;
      const blue = ((p & 0xff) + colorDelta((m >> 8) & 0xff, green) + colorDelta((m >> 16) & 0xff, red)) & 0xff;
      d[y * width + x] = (p & 0xff00ff00) | (red << 16) | blue;
    }
  }
}

function decodeLossless(chunk: Uint8Array): { width: number; height: number; argb: Uint32Array } {
  if (chunk[0] !== 0x2f) throw new Error("webp: the VP8L chunk does not start with its signature");
  const bits = new BitReader(chunk);
  bits.pos = 8;
  const width = bits.read(14) + 1;
  const height = bits.read(14) + 1;
  bits.read(1); // alpha_is_used: a hint; the alpha channel is in the bitstream either way
  const version = bits.read(3);
  if (version !== 0) throw new Error(`webp: lossless bitstream version ${version} is not decoded here`);

  const transforms: Transform[] = [];
  let codedWidth = width;
  while (bits.read(1)) {
    const type = bits.read(2);
    const kind = (["predictor", "cross-colour", "subtract-green", "colour-indexing"] as const)[type]!;
    if (transforms.some((t) => t.kind === kind)) throw new Error(`webp: the ${kind} transform appears twice`);
    if (kind === "subtract-green") transforms.push({ kind });
    else if (kind === "colour-indexing") {
      const size = bits.read(8) + 1;
      const palette = readImage(bits, size, 1, false);
      for (let i = 1; i < size; i++) palette[i] = addPixels(palette[i]!, palette[i - 1]!);
      // Indexes of a small palette are packed several to a pixel, so the coded image is narrower.
      const bundle = size <= 2 ? 3 : size <= 4 ? 2 : size <= 16 ? 1 : 0;
      transforms.push({ kind, width: codedWidth, bits: bundle, palette });
      codedWidth = (codedWidth + (1 << bundle) - 1) >> bundle;
    } else {
      const blockBits = bits.read(3) + 2;
      const data = readImage(bits, (codedWidth + (1 << blockBits) - 1) >> blockBits, (height + (1 << blockBits) - 1) >> blockBits, false);
      transforms.push({ kind, width: codedWidth, bits: blockBits, data });
    }
  }

  let argb = readImage(bits, codedWidth, height, true);
  // The encoder applied the transforms in the order they are written, so they are undone last first.
  for (let t = transforms.length - 1; t >= 0; t--) {
    const transform = transforms[t]!;
    if (transform.kind === "subtract-green") {
      for (let i = 0; i < argb.length; i++) {
        const p = argb[i]!;
        const green = (p >> 8) & 0xff;
        argb[i] = addPixels(p, (green << 16) | green);
      }
    } else if (transform.kind === "predictor") undoPredictor(argb, transform.width, height, transform.bits, transform.data);
    else if (transform.kind === "cross-colour") undoCrossColour(argb, transform.width, height, transform.bits, transform.data);
    else {
      const { palette, bits: bundle } = transform;
      const out = new Uint32Array(transform.width * height);
      const packedWidth = (transform.width + (1 << bundle) - 1) >> bundle;
      const indexBits = 8 >> bundle;
      const mask = (1 << indexBits) - 1;
      const perPixel = (1 << bundle) - 1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < transform.width; x++) {
          const packed = (argb[y * packedWidth + (x >> bundle)]! >> 8) & 0xff;
          const index = (packed >> (indexBits * (x & perPixel))) & mask;
          // An index past the palette is transparent black (specification § 4.4).
          out[y * transform.width + x] = index < palette.length ? palette[index]! : 0;
        }
      }
      argb = out;
    }
  }
  return { width, height, argb };
}

/** The lossless bitstream of a WebP file, or a refusal that names the variant. */
function losslessChunk(bytes: Uint8Array): Uint8Array {
  if (!isWebp(bytes)) throw new Error("not a WebP");
  const lossy = "lossy WebP (VP8) is not decoded here";
  const animated = "animated WebP (ANIM/ANMF) is not decoded here";
  for (let at = 12; at + 8 <= bytes.length; ) {
    const type = fourcc(bytes, at);
    const size = u32le(bytes, at + 4);
    const body = bytes.subarray(at + 8, at + 8 + size);
    if (type === "VP8L") return body;
    if (type === "VP8 " || type === "ALPH") throw new Error(lossy);
    if (type === "ANIM" || type === "ANMF") throw new Error(animated);
    if (type === "VP8X" && body[0]! & 0x02) throw new Error(animated);
    // Chunks are padded to an even size. ICCP, EXIF, XMP and unknown chunks are skipped.
    at += 8 + size + (size & 1);
  }
  throw new Error("webp: the file has no image chunk");
}

/**
 * Decode a lossless WebP into a {@link Surface2D}. Throws, by name, on lossy and animated files.
 *
 * Colour under a fully transparent pixel is kept as the file has it, as `decodePng` keeps it.
 */
export function decodeWebp(bytes: Uint8Array, descriptor?: SurfaceDescriptor): Surface2D {
  const { width, height, argb } = decodeLossless(losslessChunk(bytes));
  const base = descriptor ?? defaultDescriptor(width, height);
  const out = createSurface({ ...base, extent: { width, height } });
  const px: Sample = [0, 0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = argb[y * width + x]!;
      px[0] = ((p >> 16) & 0xff) / 255;
      px[1] = ((p >> 8) & 0xff) / 255;
      px[2] = (p & 0xff) / 255;
      px[3] = (p >>> 24) / 255;
      setSample(out, x, y, px);
    }
  }
  return out;
}

// ── encoder ──────────────────────────────────────────────────────────────────────────────────────

class BitWriter {
  private bytes = new Uint8Array(1 << 12);
  private length = 0;
  private hold = 0;
  private held = 0;

  /** Append the low `n` bits of `value` (n at most 24), least significant first. */
  write(value: number, n: number): void {
    this.hold |= value << this.held;
    this.held += n;
    while (this.held >= 8) {
      if (this.length === this.bytes.length) {
        const grown = new Uint8Array(this.bytes.length * 2);
        grown.set(this.bytes);
        this.bytes = grown;
      }
      this.bytes[this.length++] = this.hold & 0xff;
      this.hold >>>= 8;
      this.held -= 8;
    }
  }

  end(): Uint8Array {
    if (this.held) this.write(0, 8 - this.held);
    return this.bytes.subarray(0, this.length);
  }
}

/**
 * Code lengths of an optimal prefix code for `histogram`, none longer than `limit`. When the optimal tree is too
 * deep, the rarest counts are raised and the tree is built again, which is how libwebp limits its codes.
 * A tie between equal counts goes to the lower symbol, so the lengths depend on the histogram only.
 */
function codeLengths(histogram: Uint32Array, limit: number): Uint8Array {
  const lengths = new Uint8Array(histogram.length);
  const used: number[] = [];
  for (let s = 0; s < histogram.length; s++) if (histogram[s]) used.push(s);
  if (used.length === 0) return lengths;
  if (used.length === 1) {
    lengths[used[0]!] = 1;
    return lengths;
  }
  const n = used.length;
  const weight = new Float64Array(2 * n - 1);
  const parent = new Int32Array(2 * n - 1);
  const depth = new Uint16Array(2 * n - 1);
  for (let floor = 1; ; floor *= 2) {
    const leaves = used.map((s) => ({ s, w: Math.max(histogram[s]!, floor) })).sort((a, b) => a.w - b.w || a.s - b.s);
    for (let i = 0; i < n; i++) weight[i] = leaves[i]!.w;
    // Two queues: the sorted leaves, and the inner nodes, which are made in rising weight.
    let leaf = 0;
    let inner = n;
    for (let made = n; made < 2 * n - 1; made++) {
      let sum = 0;
      for (let k = 0; k < 2; k++) {
        const pick = leaf < n && (inner >= made || weight[leaf]! <= weight[inner]!) ? leaf++ : inner++;
        sum += weight[pick]!;
        parent[pick] = made;
      }
      weight[made] = sum;
    }
    depth[2 * n - 2] = 0;
    let deepest = 0;
    for (let i = 2 * n - 3; i >= 0; i--) {
      depth[i] = depth[parent[i]!]! + 1;
      if (depth[i]! > deepest) deepest = depth[i]!;
    }
    if (deepest <= limit) {
      for (let i = 0; i < n; i++) lengths[leaves[i]!.s] = depth[i]!;
      return lengths;
    }
  }
}

interface WriteCode {
  /** The code of each symbol, already bit-reversed for a least-significant-first stream. */
  code: Uint16Array;
  /** Bits to write for each symbol: its length, or 0 for every symbol of a one-symbol code. */
  size: Uint8Array;
  lengths: Uint8Array;
}

function writeCodeOf(histogram: Uint32Array, limit: number): WriteCode {
  const lengths = codeLengths(histogram, limit);
  const code = new Uint16Array(lengths.length);
  const size = new Uint8Array(lengths.length);
  let used = 0;
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) used++;
  // A code of one symbol is read without consuming a bit.
  if (used < 2) return { code, size, lengths };
  let next = 0;
  for (let length = 1; length <= limit; length++) {
    for (let s = 0; s < lengths.length; s++) {
      if (lengths[s] !== length) continue;
      let c = next++;
      let reversed = 0;
      for (let k = 0; k < length; k++, c >>= 1) reversed = (reversed << 1) | (c & 1);
      code[s] = reversed;
      size[s] = length;
    }
    next <<= 1;
  }
  return { code, size, lengths };
}

/** Write the code lengths of one prefix code, as a simple code where it fits and a normal one otherwise. */
function writePrefixCode(bits: BitWriter, lengths: Uint8Array): void {
  const used: number[] = [];
  for (let s = 0; s < lengths.length && used.length < 3; s++) if (lengths[s]) used.push(s);
  // An unused code is still written; one symbol, 0, costs the least.
  if (used.length === 0) used.push(0);
  if (used.length <= 2 && used[used.length - 1]! < 256) {
    bits.write(1, 1);
    bits.write(used.length - 1, 1);
    if (used[0]! < 2) {
      bits.write(0, 1);
      bits.write(used[0]!, 1);
    } else {
      bits.write(1, 1);
      bits.write(used[0]!, 8);
    }
    if (used.length === 2) bits.write(used[1]!, 8);
    return;
  }

  // Normal: the lengths, run-length coded, then prefix coded themselves with lengths of at most 7.
  const tokens: number[] = [];
  const extras: number[] = [];
  const emit = (token: number, extra = 0): void => {
    tokens.push(token);
    extras.push(extra);
  };
  for (let i = 0; i < lengths.length; ) {
    const value = lengths[i]!;
    let run = 1;
    while (i + run < lengths.length && lengths[i + run] === value) run++;
    i += run;
    if (value === 0) {
      while (run > 0) {
        if (run < 3) {
          emit(0);
          run--;
        } else if (run < 11) {
          emit(17, run - 3);
          run = 0;
        } else {
          const r = Math.min(run, 138);
          emit(18, r - 11);
          run -= r;
        }
      }
    } else {
      // 16 repeats the last length that was not zero, so the value itself goes first.
      emit(value);
      run--;
      while (run > 0) {
        if (run < 3) {
          emit(value);
          run--;
        } else {
          const r = Math.min(run, 6);
          emit(16, r - 3);
          run -= r;
        }
      }
    }
  }
  const histogram = new Uint32Array(19);
  for (const token of tokens) histogram[token]!++;
  const lengthCode = writeCodeOf(histogram, 7);
  bits.write(0, 1);
  let count = 19;
  while (count > 4 && lengthCode.lengths[CODE_LENGTH_ORDER[count - 1]!] === 0) count--;
  bits.write(count - 4, 4);
  for (let i = 0; i < count; i++) bits.write(lengthCode.lengths[CODE_LENGTH_ORDER[i]!]!, 3);
  bits.write(0, 1); // every length of the alphabet follows
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    bits.write(lengthCode.code[token]!, lengthCode.size[token]!);
    if (token === 16) bits.write(extras[i]!, 2);
    else if (token === 17) bits.write(extras[i]!, 3);
    else if (token === 18) bits.write(extras[i]!, 7);
  }
}

/** The distance code of a backward reference: a code of the 2D map when the pixel is near, else distance + 120. */
function distanceCode(distance: number, width: number): number {
  const dy = Math.floor(distance / width);
  const dx = distance - dy * width;
  let code = 0;
  if (dx <= 8 && dy < 8) code = PLANE_CODE[dy * 16 + dx + 7]!;
  else if (dx > width - 8 && dy < 7) code = PLANE_CODE[(dy + 1) * 16 + (dx - width) + 7]!;
  if (code) {
    // A narrow image maps several codes to one distance; keep the code only when it reads back as this distance.
    const back = DISTANCE_MAP[(code - 1) * 2]! + DISTANCE_MAP[(code - 1) * 2 + 1]! * width;
    if (back === distance) return code;
  }
  return distance + 120;
}

const CHAIN_LIMIT = 16;

/**
 * Write one entropy-coded image: LZ77 over the pixels with a hash chain, then one group of prefix codes.
 * The pixel one to the left and the pixel one row up are tried first; they are the cheapest distances to code.
 */
function writeImage(bits: BitWriter, argb: Uint32Array, width: number, main: boolean): void {
  const total = argb.length;
  // One token per entry: a literal pixel (length 0), or a copy of `length` pixels from `value` (a distance code).
  const tokenLength = new Uint16Array(total);
  const tokenValue = new Uint32Array(total);
  let tokens = 0;

  // About two buckets a pixel: a walk down a chain is a cache miss a step, so the chains are kept short.
  const hashBits = Math.max(8, Math.min(20, 33 - Math.clz32(total)));
  const head = new Int32Array(1 << hashBits).fill(-1);
  const chain = new Int32Array(total);
  const hashAt = (i: number): number =>
    ((Math.imul(argb[i]!, 0x9e3779b1) + Math.imul(argb[i + 1]!, 0x85ebca6b) + Math.imul(argb[i + 2]!, 0xc2b2ae35)) >>> (32 - hashBits));
  const insert = (i: number): void => {
    if (i + 2 >= total) return;
    const h = hashAt(i);
    chain[i] = head[h]!;
    head[h] = i;
  };
  const matchLength = (from: number, at: number, max: number): number => {
    let n = 0;
    while (n < max && argb[from + n] === argb[at + n]) n++;
    return n;
  };

  for (let at = 0; at < total; ) {
    const max = Math.min(MAX_LENGTH, total - at);
    let best = 0;
    let bestDistance = 0;
    if (max >= 3) {
      if (at >= 1) {
        best = matchLength(at - 1, at, max);
        bestDistance = 1;
      }
      if (best < max && at >= width && width > 1) {
        const n = matchLength(at - width, at, max);
        if (n > best) {
          best = n;
          bestDistance = width;
        }
      }
      if (best < max && at + 2 < total) {
        let candidate = head[hashAt(at)]!;
        for (let tries = CHAIN_LIMIT; candidate >= 0 && tries > 0 && at - candidate <= MAX_DISTANCE; tries--) {
          if (argb[candidate + best] === argb[at + best]) {
            const n = matchLength(candidate, at, max);
            if (n > best) {
              best = n;
              bestDistance = at - candidate;
              if (n === max) break;
            }
          }
          candidate = chain[candidate]!;
        }
      }
    }
    // A copy of three pixels from far away costs more than the three pixels.
    if (best >= 4 || (best === 3 && bestDistance <= 512)) {
      tokenLength[tokens] = best;
      tokenValue[tokens++] = distanceCode(bestDistance, width);
      for (let k = 0; k < best; k++) insert(at + k);
      at += best;
    } else {
      tokenValue[tokens++] = argb[at]!;
      insert(at);
      at++;
    }
  }

  const green = new Uint32Array(256 + LENGTH_CODES);
  const red = new Uint32Array(256);
  const blue = new Uint32Array(256);
  const alpha = new Uint32Array(256);
  const distance = new Uint32Array(DISTANCE_CODES);
  for (let t = 0; t < tokens; t++) {
    const value = tokenValue[t]!;
    if (tokenLength[t]) {
      green[256 + prefixOf(tokenLength[t]!).symbol]!++;
      distance[prefixOf(value).symbol]!++;
    } else {
      green[(value >> 8) & 0xff]!++;
      red[(value >> 16) & 0xff]!++;
      blue[value & 0xff]!++;
      alpha[value >>> 24]!++;
    }
  }
  const codes = [green, red, blue, alpha, distance].map((h) => writeCodeOf(h, MAX_CODE_LENGTH));
  const [greenCode, redCode, blueCode, alphaCode, distanceCodes] = codes as [WriteCode, WriteCode, WriteCode, WriteCode, WriteCode];

  bits.write(0, 1); // no colour cache
  if (main) bits.write(0, 1); // no entropy image: one group of codes
  for (const code of codes) writePrefixCode(bits, code.lengths);
  for (let t = 0; t < tokens; t++) {
    const value = tokenValue[t]!;
    if (tokenLength[t]) {
      const length = prefixOf(tokenLength[t]!);
      bits.write(greenCode.code[256 + length.symbol]!, greenCode.size[256 + length.symbol]!);
      bits.write(length.extra, length.extraBits);
      const far = prefixOf(value);
      bits.write(distanceCodes.code[far.symbol]!, distanceCodes.size[far.symbol]!);
      bits.write(far.extra, far.extraBits);
    } else {
      const g = (value >> 8) & 0xff;
      const r = (value >> 16) & 0xff;
      const b = value & 0xff;
      const a = value >>> 24;
      bits.write(greenCode.code[g]!, greenCode.size[g]!);
      bits.write(redCode.code[r]!, redCode.size[r]!);
      bits.write(blueCode.code[b]!, blueCode.size[b]!);
      bits.write(alphaCode.code[a]!, alphaCode.size[a]!);
    }
  }
}

/** The colours of a picture in rising order, or null when there are more than 256. */
function paletteOf(argb: Uint32Array): Uint32Array | null {
  const seen = new Set<number>();
  let last = -1;
  for (let i = 0; i < argb.length; i++) {
    const p = argb[i]!;
    if (p === last) continue;
    last = p;
    if (!seen.has(p)) {
      seen.add(p);
      if (seen.size > 256) return null;
    }
  }
  return Uint32Array.from(seen).sort();
}

/** The Shannon size, in bits, of the four channels of `argb` coded each with its own ideal code. */
function entropyBits(argb: Uint32Array): number {
  const histogram = new Uint32Array(4 * 256);
  for (let i = 0; i < argb.length; i++) {
    const p = argb[i]!;
    histogram[p & 0xff]!++;
    histogram[256 + ((p >> 8) & 0xff)]!++;
    histogram[512 + ((p >> 16) & 0xff)]!++;
    histogram[768 + (p >>> 24)]!++;
  }
  let bits = 0;
  for (let i = 0; i < histogram.length; i++) {
    const count = histogram[i]!;
    if (count) bits -= count * Math.log2(count / argb.length);
  }
  return bits;
}

const PREDICTOR_BITS = 4;
// The cost of a residual byte: its distance from zero, as a signed value.
const RESIDUAL_COST = Uint8Array.from({ length: 256 }, (_, v) => (v < 128 ? v : 256 - v));

/**
 * The predictor transform, forward: the mode of each block (as the transform's own image) and the residuals.
 * A block takes the mode whose residuals are smallest in sum.
 */
function applyPredictor(source: Uint32Array, width: number, height: number): { modes: Uint32Array; residuals: Uint32Array } {
  const size = 1 << PREDICTOR_BITS;
  const modesWidth = (width + size - 1) >> PREDICTOR_BITS;
  const modesHeight = (height + size - 1) >> PREDICTOR_BITS;
  const modes = new Uint32Array(modesWidth * modesHeight);
  for (let by = 0; by < modesHeight; by++) {
    for (let bx = 0; bx < modesWidth; bx++) {
      // The first row and the first column have fixed predictors, so they do not vote.
      const x0 = Math.max(1, bx << PREDICTOR_BITS);
      const y0 = Math.max(1, by << PREDICTOR_BITS);
      const x1 = Math.min(width, (bx + 1) << PREDICTOR_BITS);
      const y1 = Math.min(height, (by + 1) << PREDICTOR_BITS);
      let best = 0;
      let bestCost = Infinity;
      for (let mode = 0; mode < 14; mode++) {
        let cost = 0;
        for (let y = y0; y < y1 && cost < bestCost; y++) {
          for (let x = x0, i = y * width + x0; x < x1; x++, i++) {
            const r = subPixels(source[i]!, predict(mode, source, i, width));
            cost += RESIDUAL_COST[r & 0xff]! + RESIDUAL_COST[(r >> 8) & 0xff]! + RESIDUAL_COST[(r >> 16) & 0xff]! + RESIDUAL_COST[r >>> 24]!;
          }
        }
        if (cost < bestCost) {
          bestCost = cost;
          best = mode;
        }
      }
      modes[by * modesWidth + bx] = (0xff000000 | (best << 8)) >>> 0;
    }
  }
  const residuals = new Uint32Array(source.length);
  residuals[0] = subPixels(source[0]!, 0xff000000);
  for (let x = 1; x < width; x++) residuals[x] = subPixels(source[x]!, source[x - 1]!);
  for (let y = 1; y < height; y++) {
    const row = y * width;
    residuals[row] = subPixels(source[row]!, source[row - width]!);
    const modeRow = (y >> PREDICTOR_BITS) * modesWidth;
    for (let x = 1; x < width; x++) {
      const mode = (modes[modeRow + (x >> PREDICTOR_BITS)]! >> 8) & 0xf;
      residuals[row + x] = subPixels(source[row + x]!, predict(mode, source, row + x, width));
    }
  }
  return { modes, residuals };
}

/**
 * Encode any surface as a lossless WebP. The samples are written as the surface holds them, 8 bits a channel, as
 * `encodePng` writes them; colour under a fully transparent pixel is kept.
 */
export function encodeWebp(surface: Surface2D): Uint8Array {
  const { width, height } = surface.descriptor.extent;
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw new Error(`a WebP is 1 to ${MAX_SIDE} pixels on a side (${width} × ${height})`);
  const byte = surface.descriptor.sampleFormat === "rgba8";
  const data = surface.data;
  const sample = (i: number): number => {
    const v = data[i]!;
    return byte ? v : Math.round((v < 0 ? 0 : v > 1 ? 1 : v) * 255);
  };
  let argb: Uint32Array = new Uint32Array(width * height);
  let opaque = true;
  for (let i = 0; i < argb.length; i++) {
    const a = sample(i * 4 + 3);
    if (a !== 255) opaque = false;
    argb[i] = ((a << 24) | (sample(i * 4) << 16) | (sample(i * 4 + 1) << 8) | sample(i * 4 + 2)) >>> 0;
  }

  const bits = new BitWriter();
  bits.write(0x2f, 8);
  bits.write(width - 1, 14);
  bits.write(height - 1, 14);
  bits.write(opaque ? 0 : 1, 1); // alpha_is_used
  bits.write(0, 3); // version

  let codedWidth = width;
  const palette = paletteOf(argb);
  // A colour table costs about a pixel a colour, so it pays only when most pixels repeat a colour.
  if (palette && palette.length * 2 <= argb.length) {
    bits.write(1, 1);
    bits.write(3, 2);
    bits.write(palette.length - 1, 8);
    const deltas = new Uint32Array(palette.length);
    for (let i = 0; i < palette.length; i++) deltas[i] = i ? subPixels(palette[i]!, palette[i - 1]!) : palette[i]!;
    writeImage(bits, deltas, palette.length, false);

    const indexOf = new Map<number, number>();
    palette.forEach((colour, index) => indexOf.set(colour, index));
    const bundle = palette.length <= 2 ? 3 : palette.length <= 4 ? 2 : palette.length <= 16 ? 1 : 0;
    const indexBits = 8 >> bundle;
    codedWidth = (width + (1 << bundle) - 1) >> bundle;
    // Each coded pixel holds its indexes in green, lowest x in the lowest bits; alpha stays opaque.
    const packed = new Uint32Array(codedWidth * height).fill(0xff000000);
    let last = -1;
    let lastIndex = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = argb[y * width + x]!;
        if (p !== last) {
          last = p;
          lastIndex = indexOf.get(p)!;
        }
        packed[y * codedWidth + (x >> bundle)]! |= lastIndex << (8 + indexBits * (x & ((1 << bundle) - 1)));
      }
    }
    argb = packed;
  } else {
    // Each transform is kept only when it lowers the estimated size of what follows.
    const plain = entropyBits(argb);
    const subtracted = new Uint32Array(argb.length);
    for (let i = 0; i < argb.length; i++) {
      const p = argb[i]!;
      const green = (p >> 8) & 0xff;
      subtracted[i] = subPixels(p, (green << 16) | green);
    }
    let size = plain;
    const withoutGreen = entropyBits(subtracted);
    if (withoutGreen < plain) {
      size = withoutGreen;
      argb = subtracted;
      bits.write(1, 1);
      bits.write(2, 2);
    }
    const { modes, residuals } = applyPredictor(argb, width, height);
    // The mode image is extra: about a byte a block, and its codes.
    if (entropyBits(residuals) + modes.length * 8 + 64 < size) {
      bits.write(1, 1);
      bits.write(0, 2);
      bits.write(PREDICTOR_BITS - 2, 3);
      writeImage(bits, modes, (width + (1 << PREDICTOR_BITS) - 1) >> PREDICTOR_BITS, false);
      argb = residuals;
    }
  }
  bits.write(0, 1); // no more transforms
  writeImage(bits, argb, codedWidth, true);

  const stream = bits.end();
  const padded = stream.length + (stream.length & 1);
  const out = new Uint8Array(20 + padded);
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 12 + padded, true);
  out.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c], 8); // WEBP VP8L
  view.setUint32(16, stream.length, true);
  out.set(stream, 20);
  return out;
}
