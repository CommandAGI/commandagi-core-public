/**
 * A PORTABLE PNG CODEC — so an editor's engine works where there is no canvas.
 *
 * The browser decodes and encodes through `createImageBitmap` / `OffscreenCanvas`, which is right in a
 * browser and unavailable in the two places that also need to read a document: the api Worker (an
 * agent's inspection tools) and a headless eval Lambda. Both import an editor package for its
 * compositor; without a codec they can walk a layer stack and never see a pixel.
 *
 * Originally written for `app-photo`, then moved to `@commandagi/document` for `app-paint`, and now
 * here: nothing about a PNG bitstream is photo-specific, and nothing about it is DOCUMENT-specific
 * either — it is an image codec, and it belongs with the image layer it produces.
 *
 * ## Scope, stated rather than discovered
 *
 * Decodes every PNG the specification defines: greyscale, truecolour, palette, greyscale+alpha and
 * truecolour+alpha, at each bit depth the colour type allows (1, 2, 4, 8, 16), with a `tRNS` chunk,
 * sequential or Adam7 interlaced. A header outside that table is refused by name instead of returning
 * something plausible: a decoder that silently mishandles a variant produces a picture that is wrong
 * in a way nobody can see until it is exported. 16-bit samples keep their precision in a float
 * surface. Colour chunks (`gAMA`, `iCCP`, `sRGB`) are not applied; the samples are taken as written.
 *
 * Encoding writes RGBA8 non-interlaced with filter 0 on every row. Not because filtering is hard, but
 * because the adaptive filter heuristic is a compression tuning exercise and this codec exists for
 * CORRECTNESS in a headless context, not to beat the browser's encoder on size.
 */

import { unzlibSync, zlibSync } from "fflate";
import {
  createSurface,
  defaultDescriptor,
  setSample,
  type Sample,
  type Surface2D,
  type SurfaceDescriptor,
} from "../surface.js";

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function u32(view: DataView, at: number): number {
  return view.getUint32(at, false);
}

export function isPng(bytes: Uint8Array): boolean {
  return PNG_MAGIC.every((b, i) => bytes[i] === b);
}

/** Undo one row's PNG filter, in place, given the already-reconstructed previous row. */
function unfilter(filter: number, row: Uint8Array, prev: Uint8Array, bpp: number): void {
  switch (filter) {
    case 0:
      return;
    case 1:
      for (let i = bpp; i < row.length; i++) row[i] = (row[i]! + row[i - bpp]!) & 0xff;
      return;
    case 2:
      for (let i = 0; i < row.length; i++) row[i] = (row[i]! + prev[i]!) & 0xff;
      return;
    case 3:
      for (let i = 0; i < row.length; i++) {
        const left = i >= bpp ? row[i - bpp]! : 0;
        row[i] = (row[i]! + ((left + prev[i]!) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (let i = 0; i < row.length; i++) {
        const a = i >= bpp ? row[i - bpp]! : 0;
        const b = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        // Paeth: pick whichever of left/up/up-left the linear estimate is closest to.
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        row[i] = (row[i]! + pred) & 0xff;
      }
      return;
    default:
      throw new Error(`unsupported PNG row filter ${filter}`);
  }
}

/** The depths each colour type may have (PNG specification, table 11.1). */
const DEPTHS: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

// Adam7: where each of the seven passes starts and how far apart its pixels are.
const ADAM7_X0 = [0, 4, 0, 2, 0, 1, 0];
const ADAM7_Y0 = [0, 0, 4, 0, 2, 0, 1];
const ADAM7_DX = [8, 8, 4, 4, 2, 2, 1];
const ADAM7_DY = [8, 8, 8, 4, 4, 2, 2];

/**
 * Decode a PNG into a {@link Surface2D}. Throws, by name, on a variant it does not handle.
 *
 * `descriptor` chooses what the decoded pixels land in — an `rgba8` surface for a thumbnail, the float
 * default for an editing surface. The descriptor decides what the samples become, which is the whole
 * reason storage is a request rather than a property of the decoder.
 */
export function decodePng(bytes: Uint8Array, descriptor?: SurfaceDescriptor): Surface2D {
  if (!isPng(bytes)) throw new Error("not a PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];

  while (at < bytes.length) {
    const len = u32(view, at);
    const type = String.fromCharCode(
      bytes[at + 4]!,
      bytes[at + 5]!,
      bytes[at + 6]!,
      bytes[at + 7]!,
    );
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = u32(view, at + 8);
      height = u32(view, at + 12);
      depth = bytes[at + 16]!;
      colorType = bytes[at + 17]!;
      interlace = bytes[at + 20]!;
      const depths = DEPTHS[colorType];
      if (!depths) throw new Error(`unsupported PNG color type ${colorType}`);
      if (!depths.includes(depth))
        throw new Error(`unsupported PNG bit depth ${depth} for color type ${colorType}`);
      if (interlace > 1) throw new Error(`unsupported PNG interlace method ${interlace}`);
    } else if (type === "PLTE") {
      palette = body;
    } else if (type === "tRNS") {
      trns = body;
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    at += 12 + len;
  }
  if (!width || !height) throw new Error("PNG has no IHDR");
  if (colorType === 3 && !palette) throw new Error("palette PNG has no PLTE chunk");

  let compressed: Uint8Array;
  if (idat.length === 1) compressed = idat[0]!;
  else {
    const total = idat.reduce((n, c) => n + c.length, 0);
    compressed = new Uint8Array(total);
    let o = 0;
    for (const c of idat) {
      compressed.set(c, o);
      o += c.length;
    }
  }
  // ZLIB, not raw deflate — PNG's IDAT stream is a zlib datastream (RFC 1950), and `inflateSync` reads
  // the header bytes as deflate and dies with "unexpected EOF" on every PNG this codec did not itself
  // write. See the matching note on `encodePng`.
  const raw = unzlibSync(compressed);

  const channels = colorType === 0 || colorType === 3 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4;
  const pixelBits = channels * depth;
  // A filter reaches back one whole pixel, and one byte when a pixel is smaller than a byte.
  const filterStep = Math.max(1, pixelBits >> 3);

  // A sequential image is one pass over every pixel; Adam7 is seven smaller images, each filtered on
  // its own. A pass with no pixels has no rows and no filter bytes.
  const passes: Array<{ x0: number; y0: number; dx: number; dy: number; w: number; h: number }> = [];
  if (interlace === 0) passes.push({ x0: 0, y0: 0, dx: 1, dy: 1, w: width, h: height });
  else {
    for (let p = 0; p < 7; p++) {
      const w = Math.ceil((width - ADAM7_X0[p]!) / ADAM7_DX[p]!);
      const h = Math.ceil((height - ADAM7_Y0[p]!) / ADAM7_DY[p]!);
      if (w > 0 && h > 0)
        passes.push({ x0: ADAM7_X0[p]!, y0: ADAM7_Y0[p]!, dx: ADAM7_DX[p]!, dy: ADAM7_DY[p]!, w, h });
    }
  }

  // A raster shorter than IHDR declares decodes to BLACK ROWS unless it is checked here, which is the
  // worst available outcome: `raw.slice()` past the end yields a short row, `row[si]` is `undefined`,
  // `undefined / 255` is `NaN`, and `setSample` writes `NaN * 255` into a Uint8ClampedArray — which
  // clamps to 0. So the image is wrong, silently, and looks deliberate. A truncated DOWNLOAD usually
  // truncates the zlib stream and `unzlibSync` throws first; the case that reaches here is a
  // well-formed zlib stream encoding fewer scanlines than the header claims.
  const expected = passes.reduce((n, p) => n + (((p.w * pixelBits + 7) >> 3) + 1) * p.h, 0);
  if (raw.length < expected) {
    throw new Error(
      `png: IDAT decodes to ${raw.length} bytes, but ${width}x${height} at ${channels} channel(s) of ${depth} bit(s) needs ${expected} — the raster is truncated`,
    );
  }

  const base = descriptor ?? defaultDescriptor(width, height);
  const out = createSurface({ ...base, extent: { width, height } });
  const px: Sample = [0, 0, 0, 0];
  const max = (1 << depth) - 1;
  const wide = depth === 16;
  const paletteSize = palette ? Math.floor(palette.length / 3) : 0;
  // `tRNS` for greyscale and truecolour names ONE colour that is fully transparent, as 16-bit samples.
  const key =
    trns && colorType === 0 && trns.length >= 2
      ? [(trns[0]! << 8) | trns[1]!]
      : trns && colorType === 2 && trns.length >= 6
        ? [(trns[0]! << 8) | trns[1]!, (trns[2]! << 8) | trns[3]!, (trns[4]! << 8) | trns[5]!]
        : null;
  const s: [number, number, number, number] = [0, 0, 0, 0];
  let src = 0;
  for (const pass of passes) {
    const stride = (pass.w * pixelBits + 7) >> 3;
    let prev = new Uint8Array(stride);
    for (let j = 0; j < pass.h; j++) {
      const filter = raw[src]!;
      src += 1;
      const row = raw.slice(src, src + stride);
      src += stride;
      unfilter(filter, row, prev, filterStep);
      const y = pass.y0 + j * pass.dy;
      for (let i = 0; i < pass.w; i++) {
        for (let c = 0; c < channels; c++) {
          if (wide) {
            const o = (i * channels + c) * 2;
            s[c] = (row[o]! << 8) | row[o + 1]!;
          } else if (depth === 8) {
            s[c] = row[i * channels + c]!;
          } else {
            // Samples smaller than a byte are packed from the high bit down.
            const bit = i * depth;
            s[c] = (row[bit >> 3]! >> (8 - depth - (bit & 7))) & max;
          }
        }
        switch (colorType) {
          case 0:
            px[0] = px[1] = px[2] = s[0] / max;
            px[3] = key && s[0] === key[0] ? 0 : 1;
            break;
          case 2:
            px[0] = s[0] / max;
            px[1] = s[1] / max;
            px[2] = s[2] / max;
            px[3] = key && s[0] === key[0] && s[1] === key[1] && s[2] === key[2] ? 0 : 1;
            break;
          case 3: {
            const index = s[0];
            if (index >= paletteSize)
              throw new Error(`png: palette index ${index} is outside the ${paletteSize}-entry PLTE`);
            px[0] = palette![index * 3]! / 255;
            px[1] = palette![index * 3 + 1]! / 255;
            px[2] = palette![index * 3 + 2]! / 255;
            px[3] = trns && index < trns.length ? trns[index]! / 255 : 1;
            break;
          }
          case 4:
            px[0] = px[1] = px[2] = s[0] / max;
            px[3] = s[1] / max;
            break;
          default:
            px[0] = s[0] / max;
            px[1] = s[1] / max;
            px[2] = s[2] / max;
            px[3] = s[3] / max;
        }
        setSample(out, pass.x0 + i * pass.dx, y, px);
      }
      prev = row;
    }
  }
  return out;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)), false);
  return out;
}

/** Encode any surface as an RGBA8 PNG. This is where a float pipeline finally becomes bytes. */
export function encodePng(surface: Surface2D): Uint8Array {
  const { width, height } = surface.descriptor.extent;
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  const byte = surface.descriptor.sampleFormat === "rgba8";
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none — see the header note
    for (let i = 0; i < stride; i++) {
      const v = surface.data[y * stride + i]!;
      raw[y * (stride + 1) + 1 + i] = byte ? v : Math.round((v < 0 ? 0 : v > 1 ? 1 : v) * 255);
    }
  }
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour + alpha
  // `zlibSync`, for the same reason `decodePng` uses `unzlibSync`: a bare deflate stream here produces a
  // file that no conformant decoder will open ("IDAT: incorrect header check").
  const idat = zlibSync(raw, { level: 6 });
  const parts = [
    new Uint8Array(PNG_MAGIC),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
