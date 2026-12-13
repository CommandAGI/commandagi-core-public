/**
 * A PORTABLE BASELINE JPEG DECODER — so an imported photograph is readable where there is no canvas.
 *
 * The browser decodes through `createImageBitmap`, which is right in a browser and unavailable in the
 * two places that also need to read a document: the api Worker (an agent's inspection tools) and a
 * headless eval Lambda. PNG has had a portable decoder here for a while. JPEG has not, and the gap was
 * not cosmetic — an imported photograph is a JPEG far more often than it is a PNG, so "the engine works
 * headlessly" was true of documents nobody had imported a photo into.
 *
 * ## Scope, stated rather than discovered
 *
 * Decodes BASELINE and EXTENDED SEQUENTIAL 8-bit Huffman JPEG (SOF0/SOF1), greyscale and YCbCr, any
 * chroma subsampling the sampling factors express, with restart intervals. That is what every camera,
 * every phone and every `canvas.toBlob("image/jpeg")` writes.
 *
 * It does NOT do progressive (SOF2), arithmetic coding, 12-bit, lossless, or CMYK — and it says which
 * one it met, by name, instead of returning something plausible. A decoder that silently mishandles a
 * progressive scan produces a picture that is wrong in a way nobody can see until it is exported.
 *
 * ## Why the IDCT is the separable float one
 *
 * Not the integer AAN approximation every fast decoder uses. This codec exists for CORRECTNESS in a
 * headless context — an agent measuring a histogram, an eval grading a render — and the AAN's error is
 * small but real, which would make a headless measurement disagree with the browser's by an amount
 * nobody could account for. Speed is what the browser path is for.
 */

import {
  createSurface,
  defaultDescriptor,
  setSample,
  type Sample,
  type Surface2D,
  type SurfaceDescriptor,
} from "../surface.js";

const ZIGZAG = new Int32Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13,
  6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45,
  38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

interface HuffmanTable {
  /** `codes[length]` maps a code of that bit length to its value — the DHT's BITS/HUFFVAL pair. */
  codes: Map<number, number>[];
}

interface Component {
  id: number;
  h: number;
  v: number;
  quantTable: number;
  dcTable: number;
  acTable: number;
  pred: number;
  /** This component's sample plane, at its own (possibly subsampled) resolution. */
  plane: Uint8ClampedArray;
  planeWidth: number;
  planeHeight: number;
}

function buildHuffman(bits: Uint8Array, values: Uint8Array): HuffmanTable {
  const codes: Map<number, number>[] = Array.from({ length: 17 }, () => new Map<number, number>());
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < bits[length - 1]!; i++) {
      codes[length]!.set(code, values[k]!);
      code++;
      k++;
    }
    code <<= 1;
  }
  return { codes };
}

/** A bit reader over the entropy-coded segment, honouring JPEG's 0xFF00 byte stuffing. */
class BitReader {
  private byte = 0;
  private bitsLeft = 0;

  constructor(
    private readonly data: Uint8Array,
    public at: number,
  ) {}

  readBit(): number {
    if (this.bitsLeft === 0) {
      if (this.at >= this.data.length) return 0;
      let b = this.data[this.at]!;
      if (b === 0xff) {
        const next = this.data[this.at + 1]!;
        if (next === 0x00) {
          this.at += 2; // a stuffed 0xFF
        } else {
          // A real marker inside the scan. Stop producing data bits rather than decoding the marker.
          return 0;
        }
      } else {
        this.at++;
      }
      this.byte = b;
      this.bitsLeft = 8;
    }
    this.bitsLeft--;
    return (this.byte >> this.bitsLeft) & 1;
  }

  receive(length: number): number {
    let v = 0;
    for (let i = 0; i < length; i++) v = (v << 1) | this.readBit();
    return v;
  }

  /** The signed value JPEG's "receive and extend" produces for a magnitude category. */
  receiveExtend(length: number): number {
    if (length === 0) return 0;
    const v = this.receive(length);
    return v < 1 << (length - 1) ? v - (1 << length) + 1 : v;
  }

  decodeHuffman(table: HuffmanTable): number {
    let code = 0;
    for (let length = 1; length <= 16; length++) {
      code = (code << 1) | this.readBit();
      const value = table.codes[length]!.get(code);
      if (value !== undefined) return value;
    }
    throw new Error("corrupt JPEG: no Huffman code matched in 16 bits");
  }

  /** Discard the partial byte — what a restart marker requires. */
  align(): void {
    this.bitsLeft = 0;
  }
}

/**
 * The separable float IDCT, from the DCT-III definition with precomputed cosines.
 *
 * Not the integer AAN butterfly every fast decoder uses. See the header: this codec's job is to agree
 * with the browser, and AAN's small-but-real error would put a headless measurement a few levels away
 * from the browser's with nothing to account for the difference.
 */
const COS = new Float32Array(64);
for (let x = 0; x < 8; x++) {
  for (let u = 0; u < 8; u++) COS[x * 8 + u] = Math.cos(((2 * x + 1) * u * Math.PI) / 16);
}
const CU = new Float32Array(8).fill(1);
CU[0] = Math.SQRT1_2;

function idct8x8(block: Float32Array, out: Uint8ClampedArray, stride: number, offset: number): void {
  const tmp = new Float32Array(64);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let u = 0; u < 8; u++) sum += CU[u]! * block[y * 8 + u]! * COS[x * 8 + u]!;
      tmp[y * 8 + x] = sum / 2;
    }
  }
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      let sum = 0;
      for (let v = 0; v < 8; v++) sum += CU[v]! * tmp[v * 8 + x]! * COS[y * 8 + v]!;
      out[offset + y * stride + x] = sum / 2 + 128;
    }
  }
}

export interface JpegImage {
  width: number;
  height: number;
  /** 1 (greyscale) or 3 (YCbCr, converted to RGB). CMYK is refused. */
  components: number;
  /** Interleaved 8-bit samples, `width * height * components`. */
  data: Uint8ClampedArray;
}

interface Frame {
  width: number;
  height: number;
  components: Component[];
  maxH: number;
  maxV: number;
}

/** Decode a baseline JPEG to interleaved 8-bit samples. Throws, by name, on a variant it cannot read. */
export function decodeJpegRaw(bytes: Uint8Array): JpegImage {
  if (!isJpeg(bytes)) throw new Error("not a JPEG");

  const quant: Int32Array[] = [];
  const dcTables: HuffmanTable[] = [];
  const acTables: HuffmanTable[] = [];
  let frame: Frame | null = null;
  let restartInterval = 0;
  let adobeTransform = -1;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;

  while (at < bytes.length - 1) {
    if (bytes[at] !== 0xff) {
      at++;
      continue;
    }
    const marker = bytes[at + 1]!;
    at += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) break; // EOI
    if (at + 2 > bytes.length) break;
    const length = view.getUint16(at, false);
    const segment = bytes.subarray(at + 2, at + length);

    switch (marker) {
      case 0xdb: {
        let p = 0;
        while (p < segment.length) {
          const precision = segment[p]! >> 4;
          const id = segment[p]! & 15;
          p++;
          if (precision !== 0) throw new Error("unsupported 16-bit JPEG quantization table");
          const table = new Int32Array(64);
          for (let i = 0; i < 64; i++) table[ZIGZAG[i]!] = segment[p + i]!;
          p += 64;
          quant[id] = table;
        }
        break;
      }
      case 0xc4: {
        let p = 0;
        while (p < segment.length) {
          const kind = segment[p]! >> 4;
          const id = segment[p]! & 15;
          p++;
          const bits = segment.subarray(p, p + 16);
          p += 16;
          let count = 0;
          for (let i = 0; i < 16; i++) count += bits[i]!;
          const values = segment.subarray(p, p + count);
          p += count;
          const table = buildHuffman(bits, values);
          if (kind === 0) dcTables[id] = table;
          else acTables[id] = table;
        }
        break;
      }
      case 0xc0:
      case 0xc1: {
        const precision = segment[0]!;
        if (precision !== 8) {
          throw new Error(`unsupported JPEG sample precision ${precision} (only 8 is handled here)`);
        }
        const height = (segment[1]! << 8) | segment[2]!;
        const width = (segment[3]! << 8) | segment[4]!;
        const count = segment[5]!;
        const components: Component[] = [];
        let maxH = 1;
        let maxV = 1;
        for (let i = 0; i < count; i++) {
          const off = 6 + i * 3;
          const h = segment[off + 1]! >> 4;
          const v = segment[off + 1]! & 15;
          maxH = Math.max(maxH, h);
          maxV = Math.max(maxV, v);
          components.push({
            id: segment[off]!,
            h,
            v,
            quantTable: segment[off + 2]!,
            dcTable: 0,
            acTable: 0,
            pred: 0,
            plane: new Uint8ClampedArray(0),
            planeWidth: 0,
            planeHeight: 0,
          });
        }
        frame = { width, height, components, maxH, maxV };
        break;
      }
      case 0xc2:
        throw new Error("unsupported progressive JPEG (SOF2)");
      case 0xc3:
        throw new Error("unsupported lossless JPEG (SOF3)");
      case 0xc9:
      case 0xca:
      case 0xcb:
        throw new Error("unsupported arithmetic-coded JPEG");
      case 0xdd:
        restartInterval = (segment[0]! << 8) | segment[1]!;
        break;
      case 0xee:
        // APP14 "Adobe": its transform byte says whether three components are YCbCr or already RGB.
        if (segment.length >= 12 && segment[0] === 0x41 && segment[1] === 0x64) {
          adobeTransform = segment[11]!;
        }
        break;
      case 0xda: {
        if (!frame) throw new Error("corrupt JPEG: a scan before its frame header");
        const count = segment[0]!;
        const scan: Component[] = [];
        for (let i = 0; i < count; i++) {
          const id = segment[1 + i * 2]!;
          const tables = segment[2 + i * 2]!;
          const component = frame.components.find((c) => c.id === id);
          if (!component) {
            throw new Error(`corrupt JPEG: the scan names component ${id}, which the frame does not`);
          }
          component.dcTable = tables >> 4;
          component.acTable = tables & 15;
          scan.push(component);
        }
        const spectralStart = segment[1 + count * 2]!;
        const spectralEnd = segment[2 + count * 2]!;
        if (spectralStart !== 0 || spectralEnd !== 63) {
          throw new Error("unsupported JPEG spectral selection (a progressive or partial scan)");
        }
        at = decodeScan(bytes, at + length, frame, scan, quant, dcTables, acTables, restartInterval);
        continue;
      }
      default:
        break;
    }
    at += length;
  }

  if (!frame) throw new Error("JPEG has no frame header");
  return assemble(frame, adobeTransform);
}

function decodeScan(
  bytes: Uint8Array,
  start: number,
  frame: Frame,
  scan: Component[],
  quant: Int32Array[],
  dcTables: HuffmanTable[],
  acTables: HuffmanTable[],
  restartInterval: number,
): number {
  const mcusPerLine = Math.ceil(frame.width / (8 * frame.maxH));
  const mcusPerColumn = Math.ceil(frame.height / (8 * frame.maxV));

  for (const c of frame.components) {
    if (c.plane.length) continue;
    c.planeWidth = mcusPerLine * c.h * 8;
    c.planeHeight = mcusPerColumn * c.v * 8;
    c.plane = new Uint8ClampedArray(c.planeWidth * c.planeHeight);
    c.pred = 0;
  }

  const reader = new BitReader(bytes, start);
  const block = new Float32Array(64);
  const total = mcusPerLine * mcusPerColumn;
  let sinceRestart = 0;

  for (let mcu = 0; mcu < total; mcu++) {
    if (restartInterval && sinceRestart === restartInterval) {
      reader.align();
      // Skip the RSTn marker and reset the DC predictors — the whole point of a restart interval.
      while (reader.at < bytes.length - 1) {
        const next = bytes[reader.at + 1]!;
        if (bytes[reader.at] === 0xff && next >= 0xd0 && next <= 0xd7) {
          reader.at += 2;
          break;
        }
        reader.at++;
      }
      for (const c of scan) c.pred = 0;
      sinceRestart = 0;
    }
    sinceRestart++;

    const mcuRow = Math.floor(mcu / mcusPerLine);
    const mcuCol = mcu % mcusPerLine;
    for (const c of scan) {
      const q = quant[c.quantTable];
      if (!q) {
        throw new Error(
          `corrupt JPEG: a component uses undefined quantization table ${c.quantTable}`,
        );
      }
      const dc = dcTables[c.dcTable];
      const ac = acTables[c.acTable];
      if (!dc || !ac) throw new Error("corrupt JPEG: the scan uses an undefined Huffman table");
      for (let v = 0; v < c.v; v++) {
        for (let h = 0; h < c.h; h++) {
          block.fill(0);
          // DC: a difference from the previous block of this component.
          const category = reader.decodeHuffman(dc);
          c.pred += reader.receiveExtend(category);
          block[0] = c.pred * q[0]!;
          // AC: a run of zeros plus a magnitude category, in zigzag order.
          let k = 1;
          while (k < 64) {
            const rs = reader.decodeHuffman(ac);
            const run = rs >> 4;
            const size = rs & 15;
            if (size === 0) {
              if (run !== 15) break; // end of block
              k += 16; // a run of sixteen zeros
              continue;
            }
            k += run;
            if (k > 63) break;
            block[ZIGZAG[k]!] = reader.receiveExtend(size) * q[ZIGZAG[k]!]!;
            k++;
          }
          const bx = (mcuCol * c.h + h) * 8;
          const by = (mcuRow * c.v + v) * 8;
          idct8x8(block, c.plane, c.planeWidth, by * c.planeWidth + bx);
        }
      }
    }
  }

  // The scan ends wherever its entropy data does: scan forward to the next real marker.
  let p = Math.max(reader.at, start);
  while (p < bytes.length - 1) {
    const next = bytes[p + 1]!;
    if (bytes[p] === 0xff && next !== 0x00 && !(next >= 0xd0 && next <= 0xd7)) break;
    p++;
  }
  return p;
}

function assemble(frame: Frame, adobeTransform: number): JpegImage {
  const { width, height, components, maxH, maxV } = frame;
  const n = components.length;
  if (n !== 1 && n !== 3) {
    throw new Error(
      `unsupported JPEG with ${n} components (only greyscale and YCbCr are handled here)`,
    );
  }
  const out = new Uint8ClampedArray(width * height * n);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const di = (y * width + x) * n;
      for (let ci = 0; ci < n; ci++) {
        const c = components[ci]!;
        // Nearest-neighbour chroma upsampling: the sampling factors say how many luma samples share
        // one chroma sample, and this is what the spec's own reference decoder does.
        const sx = Math.min(c.planeWidth - 1, Math.floor((x * c.h) / maxH));
        const sy = Math.min(c.planeHeight - 1, Math.floor((y * c.v) / maxV));
        out[di + ci] = c.plane[sy * c.planeWidth + sx]!;
      }
    }
  }

  // Three components are YCbCr unless an Adobe APP14 marker says transform 0 (already RGB).
  if (n === 3 && adobeTransform !== 0) {
    for (let i = 0; i < out.length; i += 3) {
      const luma = out[i]!;
      const cb = out[i + 1]! - 128;
      const cr = out[i + 2]! - 128;
      out[i] = luma + 1.402 * cr;
      out[i + 1] = luma - 0.344136 * cb - 0.714136 * cr;
      out[i + 2] = luma + 1.772 * cb;
    }
  }

  return { width, height, components: n, data: out };
}

/**
 * Decode a JPEG into a {@link Surface2D}. Alpha is opaque: JPEG has no alpha channel, and inventing one
 * from a colour key is a guess this codec does not make.
 */
export function decodeJpeg(bytes: Uint8Array, descriptor?: SurfaceDescriptor): Surface2D {
  const img = decodeJpegRaw(bytes);
  const base = descriptor ?? defaultDescriptor(img.width, img.height);
  const out = createSurface({ ...base, extent: { width: img.width, height: img.height } });
  const px: Sample = [0, 0, 0, 1];
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * img.components;
      if (img.components === 1) {
        px[0] = img.data[i]! / 255;
        px[1] = px[0];
        px[2] = px[0];
      } else {
        px[0] = img.data[i]! / 255;
        px[1] = img.data[i + 1]! / 255;
        px[2] = img.data[i + 2]! / 255;
      }
      setSample(out, x, y, px);
    }
  }
  return out;
}
