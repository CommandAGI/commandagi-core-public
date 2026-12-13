// A TILE'S HEIGHTS IN FEW BYTES — the Matrix's 3DEP tiles as the viewer reads them (docs/research/matrix-performance.md
// § 3DEP heights in centimetres). 3DEP's service answers float32 TIFF: 257 × 257 heights in about 255 KB, which LZW and
// deflate barely shrink (the mantissas' low bits are noise). This code holds the same heights rounded to a step (1 cm),
// each predicted from its west, north and north-west neighbours (the median edge detector of LOCO-I / JPEG-LS) and the
// error of the prediction written in an adaptive Golomb-Rice code: about 6 to 9 bits a height on East Peak's slopes,
// one bit on a hydro-flattened lake.
//
// The bound: every decoded height is within half a step of the source's float (0.5 cm at the 1 cm step), plus float32's
// own rounding of the decoded value (under 0.1 mm below 2,000 m). 3DEP's 1 m DEM states 10 cm RMSE at best (quality
// level 2 LiDAR), so the rounding is 20 times finer than what the data knows.
//
// The layout, little-endian:
//   0  "HCM1"            magic: this layout; a reader of another refuses it (the door's extension names it too)
//   4  u16 width, u16 height
//   8  f32 step           metres a unit; heights are round(h / step) units
//   12 the bit stream     row by row from the north-west, MSB first; each residual zigzagged, then Rice-coded with
//                         k from its context's running mean (LIMIT zeros then 32 raw bits escape a large one)
// Pure: no DOM, no network.
import { DEP_PX, TERRARIUM_STEP_M, dep3Heights } from "./ground-sources.js";
import { decodeTerrarium } from "./terrain.js";
import { readFloatTiff } from "./tiff.js";

/**
 * The door's `3dep-cm` file from a `3dep` TIFF (ground-sources `DEP3_CM_SOURCE`): its DEP_PX × DEP_PX heights coded.
 * Null when the TIFF holds no data (outside 3DEP's coverage): the door answers that no file is there.
 */
export function codeDep3Tiff(tiff: ArrayBuffer | Uint8Array): Uint8Array | null {
  return encodeHeights(dep3Heights(readFloatTiff(tiff)), DEP_PX, DEP_PX);
}

/**
 * The door's `terrarium-dm` file from a terrarium tile's decoded pixels (`rgba`: `px` × `px` RGBA, rows from the north,
 * as every PNG decoder gives them): its heights at a decimetre, each within 5 cm of the PNG's (ground-sources
 * `TERRARIUM_DM_SOURCE`). On East Peak's tiles, zoom 10 to 15, 0.4 of the PNG's bytes.
 */
export function codeTerrarium(rgba: Uint8Array, px: number): Uint8Array {
  return encodeHeights(decodeTerrarium(rgba, px), px, px, TERRARIUM_STEP_M)!;
}

const MAGIC = 0x314d4348; // "HCM1" little-endian
const HEADER = 12;
/** The unary part's longest run: past it the value is written raw in 32 bits (the first height, a cliff). */
const LIMIT = 24;
/** Contexts by the local activity |N − NW| + |W − NW| (in units), each with its own running mean. */
const CONTEXTS = 12;
/** A context's counts are halved when it has seen this many residuals: the mean follows the terrain. */
const RESET = 64;

/** The step heights are rounded to: 1 cm. */
export const HEIGHTS_STEP_M = 0.01;

const activity = (d: number): number => {
  // 0, 1, 2, 3–4, 5–8, 9–16 … in units: a log scale of the local slope.
  let c = 0;
  while (d > 0 && c < CONTEXTS - 1) {
    d >>= 1;
    c++;
  }
  return c;
};

const med = (w: number, n: number, nw: number): number => {
  if (nw >= Math.max(w, n)) return Math.min(w, n);
  if (nw <= Math.min(w, n)) return Math.max(w, n);
  return w + n - nw;
};

/**
 * `width` × `height` heights (m, rows from the north) as the code above, at `step` metres. Null when a height is not a
 * finite number (a tile outside 3DEP answers no-data): that is no tile, and the caller says so.
 */
export function encodeHeights(data: ArrayLike<number>, width: number, height: number, step = HEIGHTS_STEP_M): Uint8Array | null {
  if (data.length < width * height) throw new Error(`${width} × ${height} heights need ${width * height} values, not ${data.length}`);
  const units = new Int32Array(width * height);
  for (let i = 0; i < units.length; i++) {
    const v = data[i]!;
    if (!Number.isFinite(v)) return null;
    const u = Math.round(v / step);
    if (Math.abs(u) > 0x3fffffff) throw new Error(`a height of ${v} m does not fit the code at ${step} m a unit`);
    units[i] = u;
  }
  // The worst case: every residual escaped, LIMIT + 1 + 32 bits each.
  const out = new Uint8Array(HEADER + Math.ceil(((LIMIT + 33) * units.length) / 8) + 8);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint16(4, width, true);
  dv.setUint16(6, height, true);
  dv.setFloat32(8, step, true);
  let pos = HEADER, acc = 0, nbits = 0;
  const put = (value: number, bits: number) => {
    // bits ≤ 24 per call keeps acc within 32 bits.
    acc = (acc << bits) | (value & ((1 << bits) - 1));
    nbits += bits;
    while (nbits >= 8) {
      nbits -= 8;
      out[pos++] = (acc >>> nbits) & 0xff;
    }
    acc &= (1 << nbits) - 1;
  };
  const A = new Float64Array(CONTEXTS).fill(4), N = new Float64Array(CONTEXTS).fill(1);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = predict(units, width, x, y, i), c = context;
      const e = units[i]! - p;
      const m = e >= 0 ? 2 * e : -2 * e - 1;
      let k = 0;
      while (N[c]! * 2 ** k < A[c]!) k++;
      const q = Math.floor(m / 2 ** k);
      if (q < LIMIT) {
        for (let z = q; z > 0; ) {
          const n = Math.min(z, 24);
          put(0, n);
          z -= n;
        }
        put(1, 1);
        if (k > 0) {
          const r = m - q * 2 ** k;
          if (k > 24) {
            put(Math.floor(r / 2 ** 24), k - 24);
            put(r % 2 ** 24, 24);
          } else put(r, k);
        }
      } else {
        put(0, LIMIT);
        put(1, 1);
        put(Math.floor(m / 2 ** 16), 16);
        put(m % 2 ** 16, 16);
      }
      A[c]! += Math.abs(e);
      N[c]! += 1;
      if (N[c]! >= RESET) {
        A[c] = A[c]! / 2;
        N[c] = N[c]! / 2;
      }
    }
  if (nbits > 0) put(0, 8 - nbits);
  return out.slice(0, pos);
}

/** The context of the last `predict`: kept in the module, so a prediction allocates nothing (65,000 a tile). */
let context = 0;

/** The prediction of height `i` from the heights before it (west, north, north-west); its context in `context`. */
function predict(u: Int32Array, width: number, x: number, y: number, i: number): number {
  context = 0;
  if (y === 0) return x === 0 ? 0 : u[i - 1]!;
  const n = u[i - width]!;
  if (x === 0) return n;
  const w = u[i - 1]!, nw = u[i - width - 1]!;
  context = activity(Math.abs(n - nw) + Math.abs(w - nw));
  return med(w, n, nw);
}

/** A code `encodeHeights` wrote: its width, height, step and heights (m, rows from the north). */
export function decodeHeights(bytes: ArrayBuffer | Uint8Array): { width: number; height: number; step: number; data: Float32Array } {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < HEADER) throw new Error("not a heights code: too short");
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error("not a heights code (HCM1)");
  const width = dv.getUint16(4, true), height = dv.getUint16(6, true), step = dv.getFloat32(8, true);
  const units = new Int32Array(width * height);
  const data = new Float32Array(width * height);
  let pos = HEADER, acc = 0, nbits = 0;
  const end = u8.length;
  const fill = () => {
    while (nbits <= 24) {
      acc = ((acc << 8) | (pos < end ? u8[pos]! : 0)) >>> 0;
      if (pos >= end + 4) throw new Error("a heights code ends early");
      pos++;
      nbits += 8;
    }
  };
  const take = (bits: number): number => {
    // bits ≤ 24
    if (nbits < bits) fill();
    nbits -= bits;
    const v = (acc >>> nbits) & ((1 << bits) - 1);
    acc &= nbits === 0 ? 0 : (1 << nbits) - 1;
    return v;
  };
  const zeros = (): number => {
    let q = 0;
    for (;;) {
      if (nbits === 0) fill();
      if (acc === 0) {
        // Every buffered bit is a zero.
        q += nbits;
        nbits = 0;
        if (q > LIMIT) throw new Error("a heights code is corrupt");
        continue;
      }
      const lead = nbits - (32 - Math.clz32(acc));
      q += lead;
      nbits -= lead + 1;
      acc &= nbits === 0 ? 0 : (1 << nbits) - 1;
      return q;
    }
  };
  const A = new Float64Array(CONTEXTS).fill(4), N = new Float64Array(CONTEXTS).fill(1);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = predict(units, width, x, y, i), c = context;
      let k = 0;
      while (N[c]! * 2 ** k < A[c]!) k++;
      const q = zeros();
      let m: number;
      if (q < LIMIT) {
        let r = 0;
        if (k > 24) r = take(k - 24) * 2 ** 24 + take(24);
        else if (k > 0) r = take(k);
        m = q * 2 ** k + r;
      } else if (q === LIMIT) m = take(16) * 2 ** 16 + take(16);
      else throw new Error("a heights code is corrupt");
      const e = m % 2 === 0 ? m / 2 : -(m + 1) / 2;
      const v = p + e;
      units[i] = v;
      data[i] = v * step;
      A[c]! += Math.abs(e);
      N[c]! += 1;
      if (N[c]! >= RESET) {
        A[c] = A[c]! / 2;
        N[c] = N[c]! / 2;
      }
    }
  return { width, height, step, data };
}
