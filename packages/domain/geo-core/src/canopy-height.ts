// TREES FROM A CANOPY HEIGHT MODEL — where no USGS 3DEP LiDAR survey has points (outside the United States, and the
// parts of it not flown), Meta and WRI's High Resolution Canopy Height Maps give the trees (docs/worlds-and-runs.md
// § the Matrix's photoreal ground, § trees outside 3DEP).
//
// The dataset is a machine-learning model's estimate of canopy height from Maxar imagery, calibrated on aerial and
// GEDI LiDAR (CC BY 4.0, https://registry.opendata.aws/dataforgood-fb-forests/). It is NOT a measurement, so the trees
// found in it are DERIVED from an estimate, and say so. One GeoTIFF a zoom-9 tile (a Web-Mercator tile 78 km wide) of
// 65 536 × 65 536 8-bit pixels (1.19 m), deflate-compressed with horizontal differencing, ONE ROW A STRIP: a place's rows
// are one contiguous byte range of the file, so a tile reads about 150 KB and not the file's 21 MB.
//
// Pure: the TIFF's directory, the rows, the raster and the trees. The range reads are the caller's (`ChmIo`).

import type { GroundProvenance } from "./ground-sources.js";
import { CANOPY_HEIGHT_SOURCE, mercToLat, mercToLon } from "./ground-sources.js";
import { smooth3, detectTrees, type CanopyRaster, type TreeAnswer, type TreeAsk, type TreeFallback } from "./canopy.js";

const MERC_HALF = 20037508.342789244;
/** The zoom of the dataset's files. */
export const CHM_ZOOM = 9;
/** A model height above this is not a height (255 is the dataset's fill): the pixel has no tree. */
export const CHM_MAX_M = 100;
/** The canopy raster of a tile: cells a side (a zoom-16 tile is exactly 512 of the model's pixels). */
export const CHM_CELLS = 512;
/** The shortest canopy counted as a tree (m), as the LiDAR's. */
export const CHM_MIN_TREE_M = 3;

export interface ChmIo {
  /**
   * Bytes [start, start + length) of the zoom-9 tile's GeoTIFF (`chm/<quadkey>.tif`), or null where the dataset has no
   * such file (no land, no data). It throws on any other failure, so a failed read is never taken for "no trees".
   */
  range(quadkey: string, start: number, length: number): Promise<Uint8Array | null>;
  /**
   * The bytes of `metadata/<quadkey>.geojson` (polygons with `acq_date`) as they come, or null where there is none. It
   * is never parsed whole: Hong Kong's is 61 MB of pixel-traced outlines, and parsed it took 160 MB of heap, past a
   * Worker's 128 MB (every harbour trees tile ended `exceededMemory`, 2026-11-08). `chmDateGrid` reads it as it streams.
   */
  metadata(quadkey: string): Promise<ChmBytes | null>;
  /** Where the date grids are kept (the platform's R2, a host's disk): one read of the metadata a zoom-9 file. */
  dates?: ChmDateStore;
  /** The zlib inflate of one strip; the default is the platform's `DecompressionStream`. */
  inflate?(bytes: Uint8Array): Promise<Uint8Array>;
}

export type ChmBytes = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | Uint8Array;

export interface ChmDateStore {
  get(quadkey: string): Promise<string | null>;
  put(quadkey: string, text: string): Promise<void>;
}

/** The quadkey of the zoom-9 tile that holds a tile of zoom 9 or finer. */
export function chmQuadkey(t: { z: number; x: number; y: number }): string {
  if (t.z < CHM_ZOOM) throw new Error(`a canopy height tile is zoom ${CHM_ZOOM}; zoom ${t.z} is coarser`);
  const x = Math.floor(t.x / 2 ** (t.z - CHM_ZOOM)), y = Math.floor(t.y / 2 ** (t.z - CHM_ZOOM));
  let q = "";
  for (let i = CHM_ZOOM - 1; i >= 0; i--) q += ((x >> i) & 1) + 2 * ((y >> i) & 1);
  return q;
}

export function chmFileUrl(quadkey: string, kind: "chm" | "metadata" = "chm"): string {
  if (!/^[0-3]{9}$/.test(quadkey)) throw new Error(`not a canopy height tile: ${quadkey}`);
  return `https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/${kind}/${quadkey}.${kind === "chm" ? "tif" : "geojson"}`;
}

// ── the BigTIFF directory ───────────────────────────────────────────────────────────────────────────────────────

export interface ChmLayout {
  width: number;
  height: number;
  predictor: number;
  /** Where the strip offset and byte count arrays are (8-byte entries), and the first strip's offset when the arrays hold one entry. */
  offsetsAt: number;
  countsAt: number;
}

/** The directory of a canopy height file from its first bytes (BigTIFF, little-endian, one band of bytes, deflate, a row a strip). */
export function readChmLayout(head: Uint8Array): ChmLayout | { need: number } {
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.length < 16 || head[0] !== 0x49 || head[1] !== 0x49 || dv.getUint16(2, true) !== 43) throw new Error("not a little-endian BigTIFF");
  const ifd = Number(dv.getBigUint64(8, true));
  if (head.length < ifd + 8) return { need: ifd + 8 };
  const count = Number(dv.getBigUint64(ifd, true));
  const end = ifd + 8 + count * 20;
  if (head.length < end) return { need: end };
  const tags = new Map<number, { type: number; count: number; value: number }>();
  for (let i = 0; i < count; i++) {
    const at = ifd + 8 + i * 20;
    const type = dv.getUint16(at + 2, true);
    const value = type === 3 ? dv.getUint16(at + 12, true) : Number(dv.getBigUint64(at + 12, true));
    tags.set(dv.getUint16(at, true), { type, count: Number(dv.getBigUint64(at + 4, true)), value });
  }
  const v = (tag: number, fallback?: number): number => {
    const t = tags.get(tag);
    if (t) return t.value;
    if (fallback !== undefined) return fallback;
    throw new Error(`the canopy height file has no TIFF tag ${tag}`);
  };
  const width = v(256), height = v(257);
  if (v(258) !== 8 || v(277, 1) !== 1 || v(339, 1) !== 1) throw new Error("the canopy height file is not one band of unsigned bytes");
  if (v(259) !== 8 && v(259) !== 32946) throw new Error(`the canopy height file's compression ${v(259)} is not deflate`);
  if (v(278, height) !== 1) throw new Error("the canopy height file does not hold a row a strip");
  const predictor = v(317, 1);
  if (predictor !== 1 && predictor !== 2) throw new Error(`the canopy height file's predictor ${predictor} is unknown`);
  if (tags.get(273)?.count !== height || tags.get(279)?.count !== height) throw new Error("the canopy height file's strips are not one a row");
  return { width, height, predictor, offsetsAt: v(273), countsAt: v(279) };
}

const u64s = (b: Uint8Array): number[] => {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return Array.from({ length: b.length >> 3 }, (_, i) => Number(dv.getBigUint64(i * 8, true)));
};

async function inflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The canopy heights (m) of rows [row0, row1) and columns [col0, col1) of a zoom-9 tile's file, rows from the north.
 * Null where the dataset has no file for the tile.
 */
export async function readChmWindow(io: ChmIo, quadkey: string, window: { row0: number; row1: number; col0: number; col1: number }): Promise<{ w: number; h: number; data: Uint8Array } | null> {
  let head = await io.range(quadkey, 0, 4096);
  if (!head) return null;
  let layout = readChmLayout(head);
  if ("need" in layout) {
    head = await io.range(quadkey, 0, layout.need);
    if (!head) return null;
    layout = readChmLayout(head);
    if ("need" in layout) throw new Error("the canopy height file's directory is longer than it says");
  }
  const { row0, row1, col0, col1 } = window;
  const rows = row1 - row0, w = col1 - col0;
  if (row0 < 0 || col0 < 0 || row1 > layout.height || col1 > layout.width || rows <= 0 || w <= 0) throw new Error("the window is outside the canopy height file");
  const read = async (at: number): Promise<number[]> => {
    const b = await io.range(quadkey, at + row0 * 8, rows * 8);
    if (!b || b.length < rows * 8) throw new Error("the canopy height file ended inside its strip table");
    return u64s(b.subarray(0, rows * 8));
  };
  const [offsets, counts] = [await read(layout.offsetsAt), await read(layout.countsAt)];
  const start = Math.min(...offsets), stop = Math.max(...offsets.map((o, i) => o + counts[i]!));
  if (stop - start > 64 * 1024 * 1024) throw new Error("the canopy height rows are larger than expected");
  const bytes = await io.range(quadkey, start, stop - start);
  if (!bytes || bytes.length < stop - start) throw new Error("the canopy height file ended inside its rows");
  const inflate = io.inflate ?? inflateZlib;
  const data = new Uint8Array(w * rows);
  for (let r = 0; r < rows; r++) {
    const row = await inflate(bytes.subarray(offsets[r]! - start, offsets[r]! - start + counts[r]!));
    if (row.length < layout.width) throw new Error("a canopy height row is shorter than the file is wide");
    if (layout.predictor === 2) for (let c = 1; c < col1; c++) row[c] = (row[c]! + row[c - 1]!) & 255;
    data.set(row.subarray(col0, col1), r * w);
  }
  return { w, h: rows, data };
}

// ── the tile's canopy raster ────────────────────────────────────────────────────────────────────────────────────

/**
 * The canopy raster of a tile's box from the model, `CHM_CELLS` a side, or null where the dataset has no file. A cell's
 * height is the model's pixel at its centre; a height the dataset fills (above `CHM_MAX_M`) is no canopy, and so is one
 * under a building's footprint. The ground is not in the model: it is 0, and the viewer stands trees on the drawn terrain.
 */
export async function chmRaster(io: ChmIo, ask: TreeAsk): Promise<{ raster: CanopyRaster; quadkey: string } | null> {
  const { tile, box } = ask;
  const quadkey = chmQuadkey(tile);
  const qx = Math.floor(tile.x / 2 ** (tile.z - CHM_ZOOM)), qy = Math.floor(tile.y / 2 ** (tile.z - CHM_ZOOM));
  const width = (2 * MERC_HALF) / 2 ** CHM_ZOOM;
  const x0 = -MERC_HALF + qx * width, yTop = MERC_HALF - qy * width;
  const px = width / 65536;
  const col0 = Math.max(0, Math.floor((box[0] - x0) / px)), col1 = Math.min(65536, Math.ceil((box[2] - x0) / px));
  const row0 = Math.max(0, Math.floor((yTop - box[3]) / px)), row1 = Math.min(65536, Math.ceil((yTop - box[1]) / px));
  const win = await readChmWindow(io, quadkey, { row0, row1, col0, col1 });
  if (!win) return null;
  const n = CHM_CELLS;
  const cw = (box[2] - box[0]) / n, ch = (box[3] - box[1]) / n;
  const raw = new Float32Array(n * n);
  let points = 0, covered = 0;
  for (let j = 0; j < n; j++) {
    const row = Math.min(win.h - 1, Math.max(0, Math.floor((yTop - (box[3] - (j + 0.5) * ch)) / px) - row0));
    for (let i = 0; i < n; i++) {
      const col = Math.min(win.w - 1, Math.max(0, Math.floor((box[0] + (i + 0.5) * cw - x0) / px) - col0));
      const v = win.data[row * win.w + col]!;
      points++;
      if (v <= CHM_MAX_M) covered++;
      if (v > CHM_MAX_M || v < CHM_MIN_TREE_M) continue;
      // The footprint test is asked only of cells tall enough to be a tree: most of a tile is not.
      if (ask.excluded(mercToLat(box[3] - (j + 0.5) * ch), mercToLon(box[0] + (i + 0.5) * cw))) continue;
      raw[j * n + i] = v;
    }
  }
  return { quadkey, raster: { box, n, chm: smooth3(raw, n), chmRaw: raw, ground: new Float32Array(n * n), covered, points } };
}

// ── the imagery's dates ─────────────────────────────────────────────────────────────────────────────────────────

/** Cells a side of a zoom-9 file's date grid: one a zoom-16 tile, its date the one at the tile's centre. */
export const CHM_DATE_CELLS = 128;

/** The `acq_date` at each cell's centre of a zoom-9 file (row-major from the north-west): 0 none, else 1 + its index in `dates`. */
export interface ChmDates {
  quadkey: string;
  n: number;
  dates: string[];
  cells: number[];
}

/** The zoom-9 file's Web-Mercator box: west, north, and its width. */
function quadBox(quadkey: string): { x0: number; yTop: number; width: number } {
  let x = 0, y = 0;
  for (const d of quadkey) (x = 2 * x + (Number(d) & 1)), (y = 2 * y + (Number(d) >> 1));
  const width = (2 * MERC_HALF) / 2 ** CHM_ZOOM;
  return { x0: -MERC_HALF + x * width, yTop: MERC_HALF - y * width, width };
}

const latToMercY = (lat: number) => MERC_HALF * (Math.log(Math.tan(Math.PI / 4 + (Math.max(-85.06, Math.min(85.06, lat)) * Math.PI) / 360)) / Math.PI);

async function* chunksOf(body: ChmBytes): AsyncIterable<Uint8Array> {
  if (body instanceof Uint8Array) {
    yield body;
    return;
  }
  if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
  }
  yield* body as AsyncIterable<Uint8Array>;
}

/**
 * The date grid of a zoom-9 file from its metadata GeoJSON, read as it streams: the bytes are scanned once by the
 * format's grammar (strings, brackets, numbers), each feature's rings are cut along the grid's rows of cell centres as
 * they pass (even-odd, so holes and a MultiPolygon's parts count), and the feature's cells take its `acq_date` when it
 * closes. Only one feature's row crossings are held, never the text or a parsed polygon. The first feature that holds
 * a cell's centre dates it, as a lookup of the place in the file's order would.
 */
export async function chmDateGrid(quadkey: string, body: ChmBytes): Promise<ChmDates> {
  const n = CHM_DATE_CELLS;
  const { x0, yTop, width } = quadBox(quadkey);
  const cell = width / n;
  const rowOf = (lat: number) => (yTop - latToMercY(lat)) / cell - 0.5;
  const colOf = (lon: number) => ((lon / 180) * MERC_HALF - x0) / cell - 0.5;
  const cells = new Array<number>(n * n).fill(0);
  const dates: string[] = [];
  const stack: number[] = [];
  let inString = false, escaped = false, str = "", pending: string | null = null, key: string | null = null;
  let featuresDepth = -1, featureDepth = -1, coordDepth = -1;
  // A number is read digit by digit, with no string made (61 MB of coordinates made 50 MB of heap as strings).
  let inNum = false, neg = false, mant = 0, scale = 0, frac = false, inExp = false, expNeg = false, exp = 0;
  const pos: number[] = [];
  let ring: number[] = [], date: string | null = null;
  let crossings: number[][] = [];
  const ringDone = () => {
    const m = ring.length / 2;
    for (let k = 0; k < m; k++) {
      const a = (k + 1) % m;
      const r1 = rowOf(ring[2 * k + 1]!), r2 = rowOf(ring[2 * a + 1]!);
      if (r1 === r2) continue;
      const c1 = colOf(ring[2 * k]!), c2 = colOf(ring[2 * a]!);
      const lo = Math.min(r1, r2), hi = Math.max(r1, r2);
      for (let j = Math.max(0, Math.ceil(lo)); j < Math.min(n, Math.ceil(hi)); j++) (crossings[j] ??= []).push(c1 + ((j - r1) / (r2 - r1)) * (c2 - c1));
    }
    ring = [];
  };
  const featureDone = () => {
    if (date) {
      let d = dates.indexOf(date);
      if (d < 0) d = dates.push(date) - 1;
      crossings.forEach((xs, j) => {
        if (!xs) return;
        xs.sort((p, q) => p - q);
        for (let k = 0; k + 1 < xs.length; k += 2)
          for (let i = Math.max(0, Math.ceil(xs[k]!)); i < Math.min(n, Math.ceil(xs[k + 1]!)); i++) if (!cells[j * n + i]) cells[j * n + i] = d + 1;
      });
    }
    crossings = [];
    date = null;
  };
  const numberDone = () => {
    const v = mant * 10 ** ((inExp ? (expNeg ? -exp : exp) : 0) - scale);
    pos.push(neg ? -v : v);
    inNum = neg = frac = inExp = expNeg = false;
    mant = scale = exp = 0;
  };
  const numberByte = (ch: number) => {
    if (!inNum) inNum = true;
    if (ch >= 0x30 && ch <= 0x39) {
      if (inExp) exp = exp * 10 + (ch - 0x30);
      else {
        mant = mant * 10 + (ch - 0x30);
        if (frac) scale++;
      }
    } else if (ch === 0x2e) frac = true;
    else if (ch === 0x45 || ch === 0x65) inExp = true;
    else if (ch === 0x2d) {
      if (inExp) expNeg = true;
      else neg = true;
    }
  };
  const isNumberByte = (ch: number) => (ch >= 0x30 && ch <= 0x39) || ch === 0x2d || ch === 0x2b || ch === 0x2e || ch === 0x45 || ch === 0x65;
  for await (const chunk of chunksOf(body)) {
    for (let p = 0; p < chunk.length; p++) {
      const ch = chunk[p]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === 0x5c) escaped = true;
        else if (ch === 0x22) {
          inString = false;
          if (key === "acq_date") date = str;
          pending = key === null || key === undefined ? str : null;
          key = null;
        } else if (str.length < 64) str += String.fromCharCode(ch);
        continue;
      }
      if (inNum && !isNumberByte(ch)) numberDone();
      switch (ch) {
        case 0x22: // a string: a key when a colon follows, else the value of the key before it
          inString = true;
          str = "";
          break;
        case 0x3a: // the colon: the string before it is the key of the next value
          key = pending;
          pending = null;
          break;
        case 0x7b: // {
          stack.push(1);
          if (featuresDepth >= 0 && stack.length === featuresDepth + 1) featureDepth = stack.length;
          key = pending = null;
          break;
        case 0x5b: // [
          stack.push(2);
          if (key === "features") featuresDepth = stack.length;
          if (key === "coordinates") coordDepth = stack.length;
          key = pending = null;
          break;
        case 0x5d: // ]
          if (coordDepth >= 0 && stack.length >= coordDepth) {
            if (pos.length >= 2) ring.push(pos[0]!, pos[1]!);
            else if (ring.length >= 6) ringDone();
            else ring = [];
            pos.length = 0;
            if (stack.length === coordDepth) coordDepth = -1;
          }
          if (stack.length === featuresDepth) featuresDepth = -1;
          stack.pop();
          break;
        case 0x7d: // }
          if (stack.length === featureDepth) (featureDone(), (featureDepth = -1));
          stack.pop();
          key = pending = null;
          break;
        case 0x2c: // ,
          pending = null;
          break;
        default:
          if (coordDepth >= 0 && isNumberByte(ch)) numberByte(ch);
      }
    }
  }
  return { quadkey, n, dates, cells };
}

/** The date of the cell that holds a place (Web-Mercator metres) in a zoom-9 file's grid, or null. */
export function chmDateAt(grid: ChmDates, mx: number, my: number): string | null {
  const { x0, yTop, width } = quadBox(grid.quadkey);
  const i = Math.floor(((mx - x0) / width) * grid.n), j = Math.floor(((yTop - my) / width) * grid.n);
  if (i < 0 || j < 0 || i >= grid.n || j >= grid.n) return null;
  const d = grid.cells[j * grid.n + i]!;
  return d ? grid.dates[d - 1]! : null;
}

/** The grids being built, by the store they go to (the io itself when it has none), then by quadkey: one read a file. */
const building = new WeakMap<object, Map<string, Promise<ChmDates | null>>>();

/** A zoom-9 file's date grid: the store's, else built from the metadata as it streams (once, however many tiles ask) and stored. */
export async function chmDates(io: ChmIo, quadkey: string): Promise<ChmDates | null> {
  const holder = io.dates ?? io;
  let running = building.get(holder);
  if (!running) building.set(holder, (running = new Map()));
  const got = running.get(quadkey);
  if (got) return got;
  const made = (async () => {
    const kept = await io.dates?.get(quadkey).catch(() => null);
    if (kept) return JSON.parse(kept) as ChmDates;
    const body = await io.metadata(quadkey);
    if (!body) return null;
    const grid = await chmDateGrid(quadkey, body);
    await io.dates?.put(quadkey, JSON.stringify(grid)).catch(() => undefined);
    return grid;
  })().finally(() => running.delete(quadkey));
  running.set(quadkey, made);
  return made;
}

/** The provenance of trees found in the model: derived from an estimate, with the rule, the credit and the imagery's date where the dataset gives it. */
export function chmProvenance(date: string | null): GroundProvenance {
  return {
    kind: "derived",
    source: CANOPY_HEIGHT_SOURCE.name,
    licence: CANOPY_HEIGHT_SOURCE.licence,
    attribution: CANOPY_HEIGHT_SOURCE.attribution,
    ...(date ? { date } : {}),
    method:
      `local maxima of a machine-learning ESTIMATE of canopy height (1.19 m pixels, from Maxar imagery${date ? ` of ${date}` : ""}, not measured), ` +
      `3 × 3 blur, at least ${CHM_MIN_TREE_M} m tall; crown radius by the allometric rule 0.8 + 0.13·h (1.5–9 m); the trees' places and heights are the model's`,
  };
}

/** The canopy height model as a source of trees for `treesForTile`: derived from an estimate. */
export function canopyHeightFallback(io: ChmIo): TreeFallback {
  return {
    id: "canopy-height",
    async trees(ask: TreeAsk): Promise<TreeAnswer | null> {
      const got = await chmRaster(io, ask);
      if (!got) return null;
      // A metadata file that cannot be read leaves the date unknown; the trees still stand.
      const grid = await chmDates(io, got.quadkey).catch(() => null);
      const date = grid ? chmDateAt(grid, (ask.box[0] + ask.box[2]) / 2, (ask.box[1] + ask.box[3]) / 2) : null;
      // The model has the tile: its answer stands, trees or none (a place it shows no canopy has none).
      return { trees: detectTrees(got.raster, { mercatorScale: ask.mercatorScale, minTreeM: CHM_MIN_TREE_M }), provenance: chmProvenance(date) };
    },
  };
}

/**
 * The dataset's files by HTTP range request, for a caller with a `fetch` and a daily budget (the api worker, the local
 * host). A file the bucket lacks (404, or 403 on a key not listed) is null; a refused budget or any other failure throws.
 * Each request counts once against the budget; the directory and the rows of a tile are about five.
 */
export function chmFetchIo(doFetch: typeof fetch, take: () => boolean | Promise<boolean>, userAgent: string, inflate?: ChmIo["inflate"], dates?: ChmDateStore): ChmIo {
  const get = async (url: string, headers: Record<string, string> = {}): Promise<Response | null> => {
    if (!(await take())) throw new Error(`the daily budget of ${CANOPY_HEIGHT_SOURCE.id} is spent`);
    const res = await doFetch(url, { headers: { "user-agent": userAgent, ...headers } });
    if (res.status === 404 || res.status === 403) return null;
    if (!res.ok) throw new Error(`${CANOPY_HEIGHT_SOURCE.id} ${url.split("/").slice(-2).join("/")}: upstream HTTP ${res.status}`);
    return res;
  };
  return {
    async range(quadkey, start, length) {
      const res = await get(chmFileUrl(quadkey), { range: `bytes=${start}-${start + length - 1}` });
      if (!res) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      // A server that ignores the range answers the whole file: take the part asked for.
      return res.status === 200 && bytes.length > length ? bytes.subarray(start, start + length) : bytes;
    },
    async metadata(quadkey) {
      const res = await get(chmFileUrl(quadkey, "metadata"));
      return res ? (res.body ?? new Uint8Array(await res.arrayBuffer())) : null;
    },
    ...(inflate ? { inflate } : {}),
    ...(dates ? { dates } : {}),
  };
}
