// CUDEM — NOAA NCEI's Continuously Updated Digital Elevation Model, 1/9 arc-second bathymetric-topographic tiles: the
// bed of the bay under the water (docs/worlds-and-runs.md § water). Public domain (NOAA NCEI: a US government work;
// the dataset's metadata, checked 2026-11-03, asks for the credit in `CUDEM_SOURCE`). Heights are metres on NAVD88, the
// datum of 3DEP and of the tide predictions here, negative under the water.
//
// A tile is a 0.25° × 0.25° GeoTIFF of 8112 × 8112 float32 (213 MB), tiled 512 × 512, Deflate with the floating-point
// predictor (TIFF predictor 3): too big to fetch whole, so a reader asks for the blocks a place needs, by byte range.
// The bytes arrive through an injected `RangeSource` (a fetch, a disk cache), and the inflate is injected (zlib in Node,
// DecompressionStream in a worker): this file has no network and no dependency.

import type { GroundProvenance } from "./ground-sources.js";
import { readTiffTags } from "./tiff.js";

export const CUDEM_BASE = "https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/NCEI_ninth_Topobathy_2014_8483";
/** The index of every file in the dataset, one URL a line. */
export const CUDEM_LIST_URL = `${CUDEM_BASE}/urllist8483.txt`;

export const CUDEM_SOURCE = Object.freeze({
  name: "NOAA NCEI Continuously Updated Digital Elevation Model (CUDEM), 1/9 arc-second",
  licence: "public-domain",
  attribution: "Bathymetry: NOAA NCEI CUDEM",
});

/** The grid cell a tile covers, by its north-west corner: file names count quarter degrees (`n38x00_w122x50`). */
export function cudemTileName(latDeg: number, lonDeg: number): string {
  const north = Math.ceil(latDeg * 4 - 1e-9) / 4;
  const west = Math.floor(lonDeg * 4 + 1e-9) / 4;
  const q = (v: number) => {
    const a = Math.abs(v), whole = Math.floor(a + 1e-9), frac = Math.round((a - whole) * 100);
    return `${whole}x${String(frac).padStart(2, "0")}`;
  };
  return `n${q(north)}_${west < 0 ? "w" : "e"}${q(west)}`;
}

/** The file that covers a place, from the dataset's index (null when no file does: CUDEM stops at the coast it surveyed). */
export function cudemFileFor(list: string, latDeg: number, lonDeg: number): string | null {
  const name = `ncei19_${cudemTileName(latDeg, lonDeg)}_`;
  const hits = list.split(/\s+/).filter((u) => u.includes(name) && u.endsWith(".tif"));
  // Newest release when two cover one cell (the file name ends with its year).
  hits.sort();
  return hits.at(-1) ?? null;
}

export function cudemProvenance(file: string): GroundProvenance {
  const year = /_(\d{4})v\d+\.tif$/.exec(file)?.[1];
  return {
    kind: "observed",
    source: CUDEM_SOURCE.name,
    licence: CUDEM_SOURCE.licence,
    attribution: CUDEM_SOURCE.attribution,
    ...(year ? { date: year } : {}),
    method: `bathymetry and topography of ${file.split("/").pop()}, metres on NAVD88`,
  };
}

export interface RangeSource {
  /** `length` bytes of `url` from `start` (fewer at the end of the file). */
  range(url: string, start: number, length: number): Promise<Uint8Array>;
  /** A zlib stream inflated. */
  inflate(bytes: Uint8Array): Uint8Array | Promise<Uint8Array>;
}

const HEADER_BYTES = 262_144;
const TAG = { width: 256, height: 257, bits: 258, compression: 259, predictor: 317, tileW: 322, tileH: 323, tileOffsets: 324, tileCounts: 325, format: 339, noData: 42113, scale: 33550, tiepoint: 33922 };

/** One CUDEM file, read by the blocks a place needs. */
export class CudemTile {
  private readonly blocks = new Map<number, Float32Array>();
  readonly url: string;
  private readonly src: RangeSource;
  readonly width: number;
  readonly height: number;
  private readonly tw: number;
  private readonly th: number;
  private readonly offsets: number[];
  private readonly counts: number[];
  /** The north-west corner of the first pixel and the pixel size (degrees). */
  readonly west: number;
  readonly north: number;
  readonly dx: number;
  readonly dy: number;
  private readonly noData: number;

  // Plain fields, not parameter properties: Node's type stripping (how the host reads this package) erases types and nothing else.
  private constructor(url: string, src: RangeSource, size: [number, number], block: [number, number], blocks: [number[], number[]], corner: [number, number], pixel: [number, number], noData: number) {
    this.url = url;
    this.src = src;
    [this.width, this.height] = size;
    [this.tw, this.th] = block;
    [this.offsets, this.counts] = blocks;
    [this.west, this.north] = corner;
    [this.dx, this.dy] = pixel;
    this.noData = noData;
  }

  static async open(url: string, src: RangeSource): Promise<CudemTile> {
    const head = await src.range(url, 0, HEADER_BYTES);
    const { tags } = readTiffTags(head);
    const n = (t: number, d?: number): number => {
      const v = tags.get(t);
      if (Array.isArray(v) && v.length) return v[0]!;
      if (d === undefined) throw new Error(`CUDEM ${url}: TIFF lacks tag ${t}`);
      return d;
    };
    const list = (t: number): number[] => {
      const v = tags.get(t);
      return Array.isArray(v) ? v : [];
    };
    if (n(TAG.compression) !== 8) throw new Error(`CUDEM ${url}: compression ${n(TAG.compression)}, Deflate (8) expected`);
    if (n(TAG.predictor, 1) !== 3) throw new Error(`CUDEM ${url}: predictor ${n(TAG.predictor, 1)}, the floating-point predictor (3) expected`);
    if (n(TAG.bits) !== 32 || n(TAG.format, 1) !== 3) throw new Error(`CUDEM ${url}: not float32`);
    const scale = list(TAG.scale), tie = list(TAG.tiepoint);
    if (scale.length < 2 || tie.length < 6) throw new Error(`CUDEM ${url}: no georeferencing`);
    const nd = tags.get(TAG.noData);
    return new CudemTile(url, src, [n(TAG.width), n(TAG.height)], [n(TAG.tileW), n(TAG.tileH)], [list(TAG.tileOffsets), list(TAG.tileCounts)], [tie[3]!, tie[4]!], [scale[0]!, scale[1]!], typeof nd === "string" && nd.trim() ? Number(nd) : -9999);
  }

  /** The north-west pixel of a place (fractional), in this file's grid. */
  private pixel(latDeg: number, lonDeg: number): [number, number] {
    return [(lonDeg - this.west) / this.dx, (this.north - latDeg) / this.dy];
  }

  covers(latDeg: number, lonDeg: number): boolean {
    const [x, y] = this.pixel(latDeg, lonDeg);
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  /** Reads and decodes the blocks that a box of places touches (fetched four at a time). */
  async load(south: number, west: number, north: number, east: number): Promise<number> {
    const [x0, y1] = this.pixel(south, west), [x1, y0] = this.pixel(north, east);
    const across = Math.ceil(this.width / this.tw);
    const bx0 = Math.max(0, Math.floor(x0 / this.tw)), bx1 = Math.min(across - 1, Math.floor(x1 / this.tw));
    const by0 = Math.max(0, Math.floor(y0 / this.th)), by1 = Math.min(Math.ceil(this.height / this.th) - 1, Math.floor(y1 / this.th));
    const want: number[] = [];
    for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) if (!this.blocks.has(by * across + bx)) want.push(by * across + bx);
    let k = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (k < want.length) {
          const b = want[k++]!;
          this.blocks.set(b, await this.decode(b));
        }
      }),
    );
    return want.length;
  }

  private async decode(block: number): Promise<Float32Array> {
    const off = this.offsets[block], cnt = this.counts[block];
    if (off === undefined || !cnt) return new Float32Array(this.tw * this.th).fill(NaN);
    const raw = await this.src.inflate(await this.src.range(this.url, off, cnt));
    return unpredictFloat32(raw, this.tw, this.th, this.noData);
  }

  /** The height (m, NAVD88) at a place, NaN where its block is not loaded, outside the file, or where CUDEM has no data. */
  at(latDeg: number, lonDeg: number): number {
    const [px, py] = this.pixel(latDeg, lonDeg);
    const x = Math.floor(px), y = Math.floor(py);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return NaN;
    const across = Math.ceil(this.width / this.tw);
    const b = this.blocks.get(Math.floor(y / this.th) * across + Math.floor(x / this.tw));
    return b ? b[(y % this.th) * this.tw + (x % this.tw)]! : NaN;
  }
}

/**
 * A block with TIFF's floating-point predictor (technical note 3, Adobe 2003) undone: each row is summed byte by byte
 * across the row, and its bytes are laid out as four planes, most significant first, of one byte per sample.
 */
export function unpredictFloat32(rows: Uint8Array, width: number, height: number, noData: number): Float32Array {
  const out = new Float32Array(width * height);
  const rowBytes = width * 4;
  if (rows.length < rowBytes * height) throw new Error(`a float block of ${rows.length} bytes, ${rowBytes * height} expected`);
  const word = new DataView(new ArrayBuffer(4));
  for (let r = 0; r < height; r++) {
    const o = r * rowBytes;
    for (let i = 1; i < rowBytes; i++) rows[o + i] = (rows[o + i]! + rows[o + i - 1]!) & 255;
    for (let j = 0; j < width; j++) {
      word.setUint8(0, rows[o + j]!);
      word.setUint8(1, rows[o + width + j]!);
      word.setUint8(2, rows[o + 2 * width + j]!);
      word.setUint8(3, rows[o + 3 * width + j]!);
      const v = word.getFloat32(0, false);
      out[r * width + j] = v === noData || !Number.isFinite(v) || v < -1e30 ? NaN : v;
    }
  }
  return out;
}
