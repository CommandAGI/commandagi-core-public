// A FLOAT RASTER FROM A TIFF — what the 3DEP elevation service sends (`format=tiff&pixelType=F32&compression=None`).
//
// Only what that service sends is read: a classic (not Big) TIFF, either byte order, one sample per pixel, 32-bit
// IEEE floats, uncompressed or LZW (no predictor), in strips or tiles. The service pads a tiled image to whole
// 128-pixel tiles, so an LZW tile of 257 × 257 samples is about 250 kB where an uncompressed one is 590 kB. Anything else is refused by name, never guessed at: a misread raster
// is a plausible-looking wrong ground. Pure: bytes in, numbers out.

export interface FloatRaster {
  width: number;
  height: number;
  /** Row-major from the top-left (north-west) pixel. A no-data sample is NaN. */
  data: Float32Array;
}

const TAG = {
  width: 256,
  height: 257,
  bitsPerSample: 258,
  compression: 259,
  stripOffsets: 273,
  samplesPerPixel: 277,
  rowsPerStrip: 278,
  stripByteCounts: 279,
  tileWidth: 322,
  tileLength: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  sampleFormat: 339,
  gdalNoData: 42113,
} as const;

/** A TIFF's first image file directory: byte order and tags (numbers, or text for ASCII tags). */
export function readTiffTags(u8: Uint8Array): { le: boolean; tags: Map<number, number[] | string> } {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const order = String.fromCharCode(u8[0]!, u8[1]!);
  if (order !== "II" && order !== "MM") throw new Error("not a TIFF: no byte-order mark");
  const le = order === "II";
  const magic = dv.getUint16(2, le);
  if (magic === 43) throw new Error("a BigTIFF: this reader reads classic TIFF only");
  if (magic !== 42) throw new Error(`not a TIFF: magic ${magic}`);
  const ifd = dv.getUint32(4, le);
  if (ifd + 2 > u8.byteLength) throw new Error(`TIFF directory at ${ifd} lies past the ${u8.byteLength} bytes read`);
  const n = dv.getUint16(ifd, le);
  const tags = new Map<number, number[] | string>();
  const SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    const tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le);
    const size = (SIZE[type] ?? 1) * count;
    const at = size <= 4 ? e + 8 : dv.getUint32(e + 8, le);
    if (at + size > u8.byteLength) throw new Error(`TIFF tag ${tag} lies past the ${u8.byteLength} bytes read`);
    if (type === 2) {
      tags.set(tag, String.fromCharCode(...u8.subarray(at, at + count)).replace(/\0+$/, ""));
      continue;
    }
    const vals: number[] = [];
    for (let k = 0; k < count; k++) {
      const p = at + k * (SIZE[type] ?? 1);
      vals.push(
        type === 3 ? dv.getUint16(p, le)
        : type === 4 ? dv.getUint32(p, le)
        : type === 11 ? dv.getFloat32(p, le)
        : type === 12 ? dv.getFloat64(p, le)
        : type === 8 ? dv.getInt16(p, le)
        : type === 9 ? dv.getInt32(p, le)
        : u8[p]!,
      );
    }
    tags.set(tag, vals);
  }
  return { le, tags };
}

export function readFloatTiff(bytes: ArrayBuffer | Uint8Array): FloatRaster {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const { le, tags } = readTiffTags(u8);
  const num = (t: number, d?: number): number => {
    const v = tags.get(t);
    if (Array.isArray(v) && v.length) return v[0]!;
    if (d === undefined) throw new Error(`TIFF lacks tag ${t}`);
    return d;
  };
  const list = (t: number): number[] => {
    const v = tags.get(t);
    return Array.isArray(v) ? v : [];
  };
  const width = num(TAG.width), height = num(TAG.height);
  const compression = num(TAG.compression, 1);
  if (compression !== 1 && compression !== 5) throw new Error(`a TIFF compressed by scheme ${compression}: ask for compression=None or LZW`);
  if (num(317, 1) !== 1) throw new Error(`a TIFF with predictor ${num(317)}: only predictor 1 (none) is read`);
  if (num(TAG.samplesPerPixel, 1) !== 1) throw new Error("a TIFF of more than one sample a pixel");
  if (num(TAG.bitsPerSample) !== 32 || num(TAG.sampleFormat, 1) !== 3) throw new Error("not a float32 TIFF");
  const noDataText = tags.get(TAG.gdalNoData);
  const noData = typeof noDataText === "string" && noDataText.trim() ? Number(noDataText) : NaN;
  const data = new Float32Array(width * height);
  // Each strip or tile as its own bytes (decompressed when LZW), read through `view`.
  let view = dv;
  const block = (off: number, count: number): number => {
    if (compression === 1) {
      view = dv;
      return off;
    }
    const raw = lzwDecode(u8.subarray(off, off + count));
    view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    return 0;
  };
  const put = (x: number, y: number, p: number) => {
    if (p + 4 > view.byteLength) return;
    const v = view.getFloat32(p, le);
    data[y * width + x] = v === noData || v < -1e30 || !Number.isFinite(v) ? NaN : v;
  };
  if (tags.has(TAG.tileOffsets)) {
    const tw = num(TAG.tileWidth), th = num(TAG.tileLength), offsets = list(TAG.tileOffsets), counts = list(TAG.tileByteCounts);
    const across = Math.ceil(width / tw);
    offsets.forEach((o, i) => {
      const off = block(o, counts[i] ?? 0);
      const tx = (i % across) * tw, ty = Math.floor(i / across) * th;
      for (let y = 0; y < th && ty + y < height; y++)
        for (let x = 0; x < tw && tx + x < width; x++) put(tx + x, ty + y, off + (y * tw + x) * 4);
    });
  } else {
    const offsets = list(TAG.stripOffsets), counts = list(TAG.stripByteCounts), rows = num(TAG.rowsPerStrip, height);
    offsets.forEach((o, s) => {
      const off = block(o, counts[s] ?? 0);
      for (let y = 0; y < rows && s * rows + y < height; y++)
        for (let x = 0; x < width; x++) put(x, s * rows + y, off + (y * width + x) * 4);
    });
  }
  return { width, height, data };
}

/**
 * TIFF's LZW (TIFF 6.0 § 13): MSB-first codes of 9 to 12 bits, 256 clears the table, 257 ends the strip, and the code
 * width grows one code early (at 511, 1023 and 2047), as every TIFF writer does. The table is flat (each code's prefix
 * code, last byte, first byte and length) and a code's bytes are written straight into the output, back to front: a
 * table of byte arrays and an output of numbers made the decode of the 3DEP tiles 6 % of a phone's main thread while the
 * Matrix's camera moved (2026-11-13, docs/research/matrix-performance.md).
 */
export function lzwDecode(input: Uint8Array): Uint8Array {
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), length = new Int32Array(4096);
  for (let i = 0; i < 256; i++) (prefix[i] = -1), (suffix[i] = i), (first[i] = i), (length[i] = 1);
  let out = new Uint8Array(Math.max(1024, input.length * 4)), n = 0;
  const room = (need: number) => {
    if (n + need <= out.length) return;
    let size = out.length * 2;
    while (size < n + need) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(out.subarray(0, n));
    out = grown;
  };
  const bits = input.length * 8;
  let bitPos = 0, width = 9, next = 258, prev = -1;
  for (;;) {
    // A code that runs past the input ends the strip, as an end code would.
    if (bitPos + width > bits) break;
    const at = bitPos >> 3;
    const word = (input[at]! << 16) | ((input[at + 1] ?? 0) << 8) | (input[at + 2] ?? 0);
    const code = (word >> (24 - (bitPos & 7) - width)) & ((1 << width) - 1);
    bitPos += width;
    if (code === 257) break;
    if (code === 256) {
      (next = 258), (width = 9), (prev = -1);
      continue;
    }
    let firstByte: number;
    if (code < next) {
      const len = length[code]!;
      room(len);
      for (let c = code, k = n + len - 1; k >= n; k--) (out[k] = suffix[c]!), (c = prefix[c]!);
      n += len;
      firstByte = first[code]!;
    } else if (prev >= 0 && code === next) {
      const len = length[prev]! + 1;
      room(len);
      for (let c = prev, k = n + len - 2; k >= n; k--) (out[k] = suffix[c]!), (c = prefix[c]!);
      firstByte = first[prev]!;
      out[n + len - 1] = firstByte;
      n += len;
    } else throw new Error(`LZW: code ${code} past the table (${next})`);
    if (prev >= 0 && next < 4096) {
      (prefix[next] = prev), (suffix[next] = firstByte), (first[next] = first[prev]!), (length[next] = length[prev]! + 1);
      next++;
    }
    prev = code;
    if (next + 1 >= 1 << width && width < 12) width++;
  }
  return out.slice(0, n);
}

/** A float32 TIFF of `raster`, uncompressed, one strip: what a test (and a cache built here) writes. */
export function writeFloatTiff(raster: FloatRaster): Uint8Array {
  const entries: [number, number, number, number][] = [
    [TAG.width, 4, 1, raster.width],
    [TAG.height, 4, 1, raster.height],
    [TAG.bitsPerSample, 3, 1, 32],
    [TAG.compression, 3, 1, 1],
    [262, 3, 1, 1],
    [TAG.stripOffsets, 4, 1, 0],
    [TAG.samplesPerPixel, 3, 1, 1],
    [TAG.rowsPerStrip, 4, 1, raster.height],
    [TAG.stripByteCounts, 4, 1, raster.width * raster.height * 4],
    [TAG.sampleFormat, 3, 1, 3],
  ];
  const ifdAt = 8, dataAt = ifdAt + 2 + entries.length * 12 + 4;
  entries[5]![3] = dataAt;
  const out = new Uint8Array(dataAt + raster.data.length * 4);
  const dv = new DataView(out.buffer);
  out[0] = out[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifdAt, true);
  dv.setUint16(ifdAt, entries.length, true);
  entries.forEach(([tag, type, count, value], i) => {
    const e = ifdAt + 2 + i * 12;
    dv.setUint16(e, tag, true);
    dv.setUint16(e + 2, type, true);
    dv.setUint32(e + 4, count, true);
    if (type === 3) dv.setUint16(e + 8, value, true);
    else dv.setUint32(e + 8, value, true);
  });
  raster.data.forEach((v, i) => dv.setFloat32(dataAt + i * 4, v, true));
  return out;
}
