/**
 * A PNG read at a smaller size, row by row, so a texture over the import's cap is never decoded whole.
 *
 * The image data is inflated as a stream (`DecompressionStream`), unfiltered one row at a time, and averaged into
 * blocks of `factor` × `factor` pixels; only one row of the source and one row of block sums are held. The result is
 * an 8-bit PNG with the source's channels (a palette image becomes RGB, or RGBA when it has transparency). The
 * smallest whole factor whose result fits the cap is used.
 *
 * Pure: no DOM. `DecompressionStream` and `CompressionStream` are in every browser and in Node 18 and later.
 */

export interface DownscaledPng {
  bytes: Uint8Array;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  /** Each side is divided by this. */
  factor: number;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && SIGNATURE.every((value, index) => bytes[index] === value);
}

interface Header {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  interlace: number;
  palette?: Uint8Array;
  transparency?: Uint8Array;
  data: Uint8Array[];
}

function readHeader(bytes: Uint8Array): Header {
  if (!isPng(bytes)) throw new Error("not a PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header: Partial<Header> & { data: Uint8Array[] } = { data: [] };
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (body.length !== length) throw new Error(`the ${type} chunk is cut short`);
    if (type === "IHDR") {
      header.width = view.getUint32(at + 8);
      header.height = view.getUint32(at + 12);
      header.depth = bytes[at + 16]!;
      header.colorType = bytes[at + 17]!;
      header.interlace = bytes[at + 20]!;
    } else if (type === "PLTE") header.palette = body;
    else if (type === "tRNS") header.transparency = body;
    else if (type === "IDAT") header.data.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (!header.width || !header.height || header.depth === undefined || header.colorType === undefined)
    throw new Error("it has no IHDR chunk");
  if (header.data.length === 0) throw new Error("it has no image data");
  return header as Header;
}

/** Samples per pixel as stored, by colour type (0 grey, 2 RGB, 3 palette, 4 grey + alpha, 6 RGBA). */
const STORED_SAMPLES: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function outputChannels(header: Header): number {
  if (header.colorType === 3) return header.transparency ? 4 : 3;
  return STORED_SAMPLES[header.colorType]!;
}

const OUTPUT_COLOR_TYPE: Record<number, number> = { 1: 0, 2: 4, 3: 2, 4: 6 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilter(filter: number, row: Uint8Array, previous: Uint8Array, bpp: number): void {
  const n = row.length;
  switch (filter) {
    case 0:
      return;
    case 1:
      for (let i = bpp; i < n; i++) row[i] = (row[i]! + row[i - bpp]!) & 0xff;
      return;
    case 2:
      for (let i = 0; i < n; i++) row[i] = (row[i]! + previous[i]!) & 0xff;
      return;
    case 3:
      for (let i = 0; i < n; i++) row[i] = (row[i]! + (((i >= bpp ? row[i - bpp]! : 0) + previous[i]!) >> 1)) & 0xff;
      return;
    case 4:
      for (let i = 0; i < n; i++)
        row[i] = (row[i]! + paeth(i >= bpp ? row[i - bpp]! : 0, previous[i]!, i >= bpp ? previous[i - bpp]! : 0)) & 0xff;
      return;
    default:
      throw new Error(`a row has filter type ${filter}, which PNG does not define`);
  }
}

let crcTable: Uint32Array | undefined;
function crc32(parts: Uint8Array[]): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const part of parts) for (let i = 0; i < part.length; i++) crc = crcTable[(crc ^ part[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  const name = new Uint8Array([...type].map((c) => c.charCodeAt(0)));
  out.set(name, 4);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32([name, body]));
  return out;
}

async function deflate(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The image data, inflated as a stream from the IDAT chunks where they lie. */
function inflated(data: Uint8Array[]): ReadableStream<Uint8Array> {
  let next = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < data.length) controller.enqueue(data[next++]!);
      else controller.close();
    },
  });
  return source.pipeThrough(new DecompressionStream("deflate") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
}

async function shrink(header: Header, factor: number): Promise<Uint8Array> {
  const { width, height, depth, colorType } = header;
  const stored = STORED_SAMPLES[colorType]!;
  const channels = outputChannels(header);
  const bitsPerPixel = stored * depth;
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const outWidth = Math.ceil(width / factor);
  const outHeight = Math.ceil(height / factor);
  const outRow = outWidth * channels + 1;
  const raw = new Uint8Array(outHeight * outRow);
  const sums = new Float64Array(outWidth * channels);
  const maxSample = (1 << Math.min(depth, 8)) - 1;
  const palette = header.palette;
  const alpha = header.transparency;

  let row = new Uint8Array(rowBytes);
  let previous = new Uint8Array(rowBytes);
  let filter = -1;
  let filled = 0;
  let y = 0;
  let rowsInBand = 0;

  const sample = (line: Uint8Array, index: number): number => {
    if (depth === 8) return line[index]!;
    if (depth === 16) return line[index * 2]!;
    const bit = index * depth;
    return (line[bit >> 3]! >> (8 - depth - (bit & 7))) & maxSample;
  };

  const addRow = (line: Uint8Array): void => {
    for (let x = 0; x < width; x++) {
      const base = Math.floor(x / factor) * channels;
      if (colorType === 3) {
        const index = sample(line, x);
        sums[base] = sums[base]! + (palette?.[index * 3] ?? 0);
        sums[base + 1] = sums[base + 1]! + (palette?.[index * 3 + 1] ?? 0);
        sums[base + 2] = sums[base + 2]! + (palette?.[index * 3 + 2] ?? 0);
        if (channels === 4) sums[base + 3] = sums[base + 3]! + (alpha && index < alpha.length ? alpha[index]! : 255);
      } else {
        for (let c = 0; c < stored; c++) {
          const value = sample(line, x * stored + c);
          sums[base + c] = sums[base + c]! + (depth < 8 ? Math.round((value * 255) / maxSample) : value);
        }
      }
    }
  };

  const emitBand = (): void => {
    const out = Math.floor((y - 1) / factor);
    const at = out * outRow;
    raw[at] = 0;
    for (let ox = 0; ox < outWidth; ox++) {
      const columns = Math.min(factor, width - ox * factor);
      const count = columns * rowsInBand;
      for (let c = 0; c < channels; c++) {
        raw[at + 1 + ox * channels + c] = Math.round(sums[ox * channels + c]! / count);
      }
    }
    sums.fill(0);
    rowsInBand = 0;
  };

  const reader = inflated(header.data).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (let i = 0; i < value.length && y < height; ) {
      if (filter < 0) {
        filter = value[i++]!;
        continue;
      }
      const take = Math.min(rowBytes - filled, value.length - i);
      row.set(value.subarray(i, i + take), filled);
      filled += take;
      i += take;
      if (filled < rowBytes) continue;
      unfilter(filter, row, previous, bpp);
      addRow(row);
      rowsInBand++;
      y++;
      if (y % factor === 0 || y === height) emitBand();
      [row, previous] = [previous, row];
      filter = -1;
      filled = 0;
    }
  }
  if (y < height) throw new Error(`its image data ends after ${y} of ${height} rows`);

  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, outWidth);
  view.setUint32(4, outHeight);
  ihdr[8] = 8;
  ihdr[9] = OUTPUT_COLOR_TYPE[channels]!;
  const idat = await deflate(raw);
  const parts = [new Uint8Array(SIGNATURE), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * Read `bytes` (a PNG) at the largest size whose file fits `maxBytes`: each side divided by the smallest whole factor
 * that fits. Throws, saying why, for a PNG this cannot read row by row (an interlaced one, an unknown colour type).
 */
export async function downscalePng(bytes: Uint8Array, maxBytes: number): Promise<DownscaledPng> {
  const header = readHeader(bytes);
  if (header.interlace !== 0) throw new Error("it is interlaced");
  if (!(header.colorType in STORED_SAMPLES)) throw new Error(`its colour type ${header.colorType} is not one PNG defines`);
  if (header.colorType === 3 && !header.palette) throw new Error("it names a palette it does not hold");
  const channels = outputChannels(header);
  // Start from the factor whose raw pixels fit the cap; a file that still does not fit takes the next factor.
  let factor = 2;
  while (Math.ceil(header.width / factor) * Math.ceil(header.height / factor) * channels > maxBytes) factor++;
  for (;;) {
    const out = await shrink(header, factor);
    if (out.length <= maxBytes || (factor >= header.width && factor >= header.height))
      return {
        bytes: out,
        width: Math.ceil(header.width / factor),
        height: Math.ceil(header.height / factor),
        sourceWidth: header.width,
        sourceHeight: header.height,
        factor,
      };
    factor++;
  }
}
