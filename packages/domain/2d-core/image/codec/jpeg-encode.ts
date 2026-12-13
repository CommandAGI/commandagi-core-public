/**
 * A PORTABLE BASELINE JPEG ENCODER, so an export is the same file wherever it is made: the editor's Export panel, the
 * api Worker's `paint_export` and `photo_export`, a headless eval. A browser's `canvas.toBlob("image/jpeg")` exists
 * only in a browser, and two encoders would give two files for one picture.
 *
 * What it writes: baseline sequential (SOF0), 8-bit, YCbCr 4:4:4 (no chroma subsampling), the standard Huffman tables
 * (ITU T.81 Annex K.3) and the standard quantization tables (Annex K.1) scaled by quality as libjpeg scales them.
 * JPEG has no alpha: a pixel that is not opaque is placed over `matte` (white unless given).
 *
 * The DCT is the separable float one, as in the decoder beside it: this codec is for the same answer everywhere, and
 * a picture is exported once.
 */

import type { Surface2D } from "../surface.js";

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37,
  44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

// Annex K.1, in natural (row) order.
const LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55,
  64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

// Annex K.3: BITS (how many codes of each length 1..16) and HUFFVAL.
const DC_LUMA_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_CHROMA_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_LUMA_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_LUMA_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15,
  0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43,
  0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78,
  0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2,
  0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3,
  0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];
const AC_CHROMA_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const AC_CHROMA_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23,
  0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a,
  0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77,
  0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
  0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

interface Codes {
  code: Uint16Array;
  size: Uint8Array;
}

/** The canonical codes of a BITS/HUFFVAL pair (Annex C). */
function codesOf(bits: readonly number[], values: readonly number[]): Codes {
  const code = new Uint16Array(256), size = new Uint8Array(256);
  let next = 0, k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < bits[length - 1]!; i++) {
      const v = values[k++]!;
      code[v] = next++;
      size[v] = length;
    }
    next <<= 1;
  }
  return { code, size };
}

const DC_LUMA = codesOf(DC_LUMA_BITS, DC_VALUES);
const DC_CHROMA = codesOf(DC_CHROMA_BITS, DC_VALUES);
const AC_LUMA = codesOf(AC_LUMA_BITS, AC_LUMA_VALUES);
const AC_CHROMA = codesOf(AC_CHROMA_BITS, AC_CHROMA_VALUES);

// cos((2x + 1) u π / 16) · c(u) / 2, for the separable forward DCT.
const COS = new Float64Array(64);
for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) COS[u * 8 + x] = (Math.cos(((2 * x + 1) * u * Math.PI) / 16) * (u === 0 ? Math.SQRT1_2 : 1)) / 2;

/** libjpeg's scaling of a standard table: quality 50 is the table, 100 is all ones. */
function scaledTable(base: readonly number[], quality: number): Uint8Array {
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  const scale = q < 50 ? 5000 / q : 200 - q * 2;
  return Uint8Array.from(base, (v) => Math.max(1, Math.min(255, Math.floor((v * scale + 50) / 100))));
}

class Bits {
  private out: number[] = [];
  private acc = 0;
  private n = 0;
  write(code: number, size: number) {
    this.acc = (this.acc << size) | code;
    this.n += size;
    while (this.n >= 8) {
      const b = (this.acc >>> (this.n - 8)) & 0xff;
      this.out.push(b);
      // A 0xFF in the entropy-coded data is followed by a zero byte, so it is not read as a marker.
      if (b === 0xff) this.out.push(0);
      this.n -= 8;
    }
    this.acc &= (1 << this.n) - 1;
  }
  /** Pad the last byte with ones (B.1.1.5). */
  end(): number[] {
    if (this.n > 0) this.write((1 << (8 - this.n)) - 1, 8 - this.n);
    return this.out;
  }
}

/** The number of bits of a coefficient's magnitude (its category). */
const category = (v: number) => {
  let a = v < 0 ? -v : v, n = 0;
  while (a) {
    n++;
    a >>= 1;
  }
  return n;
};

function encodeBlock(bits: Bits, block: Float64Array, table: Uint8Array, dc: Codes, ac: Codes, pred: number, coef: Float64Array, zz: Int32Array): number {
  // Rows, then columns.
  for (let y = 0; y < 8; y++)
    for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let x = 0; x < 8; x++) s += block[y * 8 + x]! * COS[u * 8 + x]!;
      coef[y * 8 + u] = s;
    }
  for (let u = 0; u < 8; u++)
    for (let v = 0; v < 8; v++) {
      let s = 0;
      for (let y = 0; y < 8; y++) s += coef[y * 8 + u]! * COS[v * 8 + y]!;
      block[v * 8 + u] = s;
    }
  for (let i = 0; i < 64; i++) zz[i] = Math.round(block[ZIGZAG[i]!]! / table[ZIGZAG[i]!]!);

  const diff = zz[0]! - pred;
  const dcCat = category(diff);
  bits.write(dc.code[dcCat]!, dc.size[dcCat]!);
  // A negative value is written as its ones' complement in `category` bits (F.1.2.1).
  if (dcCat) bits.write(diff < 0 ? diff + (1 << dcCat) - 1 : diff, dcCat);

  let last = 63;
  while (last > 0 && zz[last] === 0) last--;
  let run = 0;
  for (let i = 1; i <= last; i++) {
    const v = zz[i]!;
    if (v === 0) {
      run++;
      continue;
    }
    for (; run > 15; run -= 16) bits.write(ac.code[0xf0]!, ac.size[0xf0]!);
    const cat = category(v);
    const symbol = (run << 4) | cat;
    bits.write(ac.code[symbol]!, ac.size[symbol]!);
    bits.write(v < 0 ? v + (1 << cat) - 1 : v, cat);
    run = 0;
  }
  if (last < 63) bits.write(ac.code[0]!, ac.size[0]!);
  return zz[0]!;
}

function segment(marker: number, body: readonly number[]): number[] {
  const n = body.length + 2;
  return [0xff, marker, n >> 8, n & 0xff, ...body];
}

export interface JpegEncodeOptions {
  /** 0.01 to 1, as a canvas takes it; 0.92 unless given. */
  quality?: number;
  /** What shows through a pixel that is not opaque, 0 to 1 per channel. White unless given. */
  matte?: readonly [number, number, number];
}

/** Encode any surface as a baseline JPEG (YCbCr 4:4:4). */
export function encodeJpeg(surface: Surface2D, { quality = 0.92, matte = [1, 1, 1] }: JpegEncodeOptions = {}): Uint8Array {
  const { width, height } = surface.descriptor.extent;
  if (width < 1 || height < 1 || width > 0xffff || height > 0xffff) throw new Error(`a JPEG is 1 to 65535 pixels on a side (${width} × ${height})`);
  const q = Math.max(1, Math.min(100, Math.round(quality * 100)));
  const tables = [scaledTable(LUMA_Q, q), scaledTable(CHROMA_Q, q)];
  const byte = surface.descriptor.sampleFormat === "rgba8";
  const premultiplied = surface.descriptor.alphaMode === "premultiplied";
  const data = surface.data;
  const unit = byte ? 1 / 255 : 1;
  const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

  const head = [
    0xff, 0xd8,
    ...segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), // JFIF 1.1, square pixels
    ...tables.flatMap((t, i) => segment(0xdb, [i, ...ZIGZAG.map((z) => t[z]!)])),
    ...segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]),
    ...segment(0xc4, [0x00, ...DC_LUMA_BITS, ...DC_VALUES]),
    ...segment(0xc4, [0x10, ...AC_LUMA_BITS, ...AC_LUMA_VALUES]),
    ...segment(0xc4, [0x01, ...DC_CHROMA_BITS, ...DC_VALUES]),
    ...segment(0xc4, [0x11, ...AC_CHROMA_BITS, ...AC_CHROMA_VALUES]),
    ...segment(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]),
  ];

  const bits = new Bits();
  const Y = new Float64Array(64), Cb = new Float64Array(64), Cr = new Float64Array(64);
  const coef = new Float64Array(64), zz = new Int32Array(64);
  let predY = 0, predCb = 0, predCr = 0;
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let y = 0; y < 8; y++) {
        // A block past the edge repeats the last row and column.
        const sy = Math.min(height - 1, by + y);
        for (let x = 0; x < 8; x++) {
          const o = (sy * width + Math.min(width - 1, bx + x)) * 4;
          const a = clamp(data[o + 3]! * unit);
          const over = (c: number, m: number) => clamp(premultiplied ? data[o + c]! * unit + m * (1 - a) : data[o + c]! * unit * a + m * (1 - a)) * 255;
          const r = over(0, matte[0]), g = over(1, matte[1]), b = over(2, matte[2]);
          const i = y * 8 + x;
          Y[i] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          Cb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          Cr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
      }
      predY = encodeBlock(bits, Y, tables[0]!, DC_LUMA, AC_LUMA, predY, coef, zz);
      predCb = encodeBlock(bits, Cb, tables[1]!, DC_CHROMA, AC_CHROMA, predCb, coef, zz);
      predCr = encodeBlock(bits, Cr, tables[1]!, DC_CHROMA, AC_CHROMA, predCr, coef, zz);
    }
  }
  const scan = bits.end();
  const out = new Uint8Array(head.length + scan.length + 2);
  out.set(head, 0);
  out.set(scan, head.length);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}
