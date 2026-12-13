// The Matrix viewer's water work that does not need the page: an OSM answer parsed, CUDEM's blocks read and decoded,
// a tile's mask cut from its features, and the depth under it (docs/worlds-and-runs.md § water). The page's thread
// held 130 to 620 ms for one tile of this in a ride (2026-11-07); it now goes to one worker (./waterWorker.ts,
// dist-apps/3d/water.js) asked through ./waterOffThread.ts. Where no worker can start (headless, tests) the same
// `WaterEngine` runs in place, so there is one implementation, and its answer is the same either way.
//
// This file takes no DOM, no three.js and no layer state: the page sends what a tile's water reads, and the arrays go
// as transfers.

import type { CudemTile } from "@commandagi/geo-core/cudem";
import { bathymetryCovers } from "@commandagi/geo-core/ground-sources";
import { tileNorthWest, type TileCoord } from "@commandagi/geo-core/terrain";
import { osmFeatures, waterMask, type MaskHeights, type WaterFeatures, type WaterMask } from "@commandagi/geo-core/water";
import { floorMeasured } from "@commandagi/geo-core/water-surface";
import { CudemBed } from "./waterSources";

/** Vertices per tile edge of the terrain's grids: a 33×33 grid, plus a skirt that hides the seams between zooms. */
export const GRID = 33;
/** The depth's samples a tile side: the terrain tiles' sea floor is tens of metres a sample. */
export const DEPTH_GRID = 32;
/** Where CUDEM's cells (11 m) are finer than the terrain tiles' floor: the depth's samples a tile side. */
export const DEPTH_GRID_CUDEM = 128;
/** The depth the mask texture's green channel holds at 255 (m): under it the bed's light is gone (exp(−2·1.65·4) < 2·10⁻⁶). */
export const DEPTH_CAP_M = 4;
/** Features and CUDEM files held, the latest of each; the page keeps the same count of features. */
const FEATURES_HELD = 64;
const CUDEM_HELD = 256;

/** A tile's grid (GRID × GRID, rows from the north) at a place, bilinear; a place outside the tile reads its edge. */
export function gridSample(grid: Float32Array, t: TileCoord, latDeg: number, lonDeg: number): number {
  const nw = tileNorthWest(t), se = tileNorthWest({ z: t.z, x: t.x + 1, y: t.y + 1 });
  const u = ((lonDeg - nw.lonDeg) / (se.lonDeg - nw.lonDeg)) * (GRID - 1);
  const mercY = ((1 - Math.log(Math.tan(Math.PI / 4 + (latDeg * Math.PI) / 360)) / Math.PI) / 2) * 2 ** t.z;
  const v = (mercY - t.y) * (GRID - 1);
  const i = Math.min(GRID - 2, Math.max(0, Math.floor(u))), j = Math.min(GRID - 2, Math.max(0, Math.floor(v)));
  const fu = Math.min(1, Math.max(0, u - i)), fv = Math.min(1, Math.max(0, v - j));
  const at = (a: number, b: number) => grid[b * GRID + a]!;
  return (at(i, j) * (1 - fu) + at(i + 1, j) * fu) * (1 - fv) + (at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu) * fv;
}

/** The terrain tiles' sea floor over a tile: one tile's grid (its own, or its nearest ancestor's that holds one). */
export interface BedGrid {
  tile: TileCoord;
  grid: Float32Array;
}

/**
 * The water's depth (m) over a tile, the surface over the bed, on a `n` × `n` grid (rows from the north). The bed is
 * CUDEM's where its blocks are held, else the terrain tiles' sea floor. Infinity (the deep water's colour) where no
 * floor is held, and over all the tile where the terrain tiles hold no sea floor there (geo-core `bathymetryCovers`)
 * or the floor under its water is not measured (geo-core `floorMeasured`).
 */
function depths(t: TileCoord, files: ReadonlyArray<CudemTile>, bed: BedGrid | null, levelM: number, n: number, mask: WaterMask): Float32Array {
  const out = new Float32Array(n * n).fill(Infinity);
  const terrarium = bed && bathymetryCovers(t) ? (la: number, lo: number) => gridSample(bed.grid, bed.tile, la, lo) : null;
  if (!terrarium && !files.length) return out;
  const sample = (la: number, lo: number): number => {
    for (const f of files) {
      const h = f.at(la, lo);
      if (Number.isFinite(h)) return h;
    }
    return terrarium ? terrarium(la, lo) : NaN;
  };
  const floor: number[] = [];
  const nw = tileNorthWest(t), se = tileNorthWest({ z: t.z, x: t.x + 1, y: t.y + 1 });
  for (let j = 0; j < n; j++) {
    const yMerc = t.y + (j + 0.5) / n;
    const latDeg = (Math.atan(Math.sinh(Math.PI * (1 - (2 * yMerc) / 2 ** t.z))) * 180) / Math.PI;
    for (let i = 0; i < n; i++) {
      const bedM = sample(latDeg, nw.lonDeg + ((se.lonDeg - nw.lonDeg) * (i + 0.5)) / n);
      if (Number.isFinite(bedM)) out[j * n + i] = Math.max(0, levelM - bedM);
      if (mask.mask[Math.floor(((j + 0.5) * mask.n) / n) * mask.n + Math.floor(((i + 0.5) * mask.n) / n)]) floor.push(bedM);
    }
  }
  return floorMeasured(floor, levelM) ? out : out.fill(Infinity);
}

/**
 * The mask texture's texels of a tile with water (two bytes a cell, rows from the north). Red: the mask. Green: the
 * depth over `DEPTH_CAP_M`, the shader's Beer-Lambert (geo-core water-surface `depthColour`). The depth is the tide's
 * surface over CUDEM's bed where it is held, else the terrain tiles' sea floor, read on a coarser grid. No floor held:
 * the deepest, the bay's own colour.
 */
export function maskTexels(t: TileCoord, mask: WaterMask, levelM: number, files: ReadonlyArray<CudemTile>, bed: BedGrid | null): Uint8Array {
  const grid = files.length ? DEPTH_GRID_CUDEM : DEPTH_GRID;
  const depth = depths(t, files, bed, levelM, grid, mask);
  const rg = new Uint8Array(mask.n * mask.n * 2);
  for (let j = 0; j < mask.n; j++)
    for (let i = 0; i < mask.n; i++) {
      const c = j * mask.n + i;
      rg[c * 2] = mask.mask[c]! * 255;
      rg[c * 2 + 1] = Math.round((255 * Math.min(DEPTH_CAP_M, depth[Math.floor((j * grid) / mask.n) * grid + Math.floor((i * grid) / mask.n)]!)) / DEPTH_CAP_M);
    }
  return rg;
}

/** What a tile's wetting reads. `featuresKey`: the observed mask is cut from those features; else `mask` (the provisional one) is given. */
export interface WetAsk {
  t: TileCoord;
  levelM: number;
  /** Cells a side of the observed mask. */
  n: number;
  featuresKey?: string;
  mask?: WaterMask;
  /** The tile's heights, for the observed mask; they come back in the answer. */
  heights?: MaskHeights;
  bed: BedGrid | null;
  /** The CUDEM files read for this tile (`cudem` ask), if any. */
  cudemKey?: string;
}

export type WaterAsk =
  | { id: number; features: string; bytes: ArrayBuffer }
  | { id: number; cudem: string; box: [south: number, west: number, north: number, east: number] }
  | { id: number; wet: WetAsk };

/** An ask before the page numbers it. */
export type WaterRequest = WaterAsk extends infer A ? (A extends unknown ? Omit<A, "id"> : never) : never;

export type WaterAnswer ={ id: number } & (
  | { error: string; heights?: ArrayLike<number> }
  | { held: true }
  | { files: number; blocks: number }
  | { mask: WaterMask | null; rg: Uint8Array | null; heights?: ArrayLike<number> }
);

/** A tile's wetting: the observed mask from held features (or the given provisional one) and its texels. */
export function wetTile(ask: WetAsk, features: WaterFeatures | null, files: ReadonlyArray<CudemTile>): { mask: WaterMask | null; rg: Uint8Array | null } {
  let mask = ask.mask ?? null;
  if (!mask) {
    mask = waterMask(features!, ask.t, { n: ask.n, heights: ask.heights, levelM: ask.levelM });
    if (!mask.counts.water) return { mask: null, rg: null };
  }
  return { mask, rg: maskTexels(ask.t, mask, ask.levelM, files, ask.bed) };
}

/** Each distinct buffer once: a transfer list may not name one twice. */
const buffersOf = (arrays: Array<ArrayBufferView | undefined | null>): ArrayBuffer[] => [
  ...new Set(arrays.filter((a): a is ArrayBufferView => !!a && a.buffer instanceof ArrayBuffer).map((a) => a.buffer as ArrayBuffer)),
];

/** The worker's state and its answers; the page runs the same class in place where no worker starts. */
export class WaterEngine {
  private readonly features = new Map<string, WaterFeatures>();
  private readonly files = new Map<string, CudemTile[]>();
  private readonly bed: CudemBed;
  constructor(doFetch?: typeof fetch) {
    this.bed = new CudemBed(doFetch);
  }

  async handle(ask: WaterAsk): Promise<{ answer: WaterAnswer; transfer: ArrayBuffer[] }> {
    try {
      if ("features" in ask) {
        this.features.set(ask.features, osmFeatures(JSON.parse(new TextDecoder().decode(ask.bytes))));
        if (this.features.size > FEATURES_HELD) this.features.delete(this.features.keys().next().value!);
        return { answer: { id: ask.id, held: true }, transfer: [] };
      }
      if ("cudem" in ask) {
        const [south, west, north, east] = ask.box;
        const tiles = await this.bed.load(south, west, north, east);
        this.files.set(ask.cudem, tiles);
        if (this.files.size > CUDEM_HELD) this.files.delete(this.files.keys().next().value!);
        return { answer: { id: ask.id, files: tiles.length, blocks: this.bed.blocks }, transfer: [] };
      }
      const w = ask.wet;
      const features = w.featuresKey ? this.features.get(w.featuresKey) : null;
      const data = w.heights?.data;
      // The heights go back with the refusal: the page draws the tile's mesh from them and asks again.
      if (w.featuresKey && !features) return { answer: { id: ask.id, error: "features not held", ...(data ? { heights: data } : {}) }, transfer: buffersOf([data && ArrayBuffer.isView(data) ? (data as ArrayBufferView) : null]) };
      const done = wetTile(w, features ?? null, (w.cudemKey && this.files.get(w.cudemKey)) || []);
      const answer: WaterAnswer = { id: ask.id, ...done, ...(data ? { heights: data } : {}) };
      return { answer, transfer: buffersOf([done.mask?.mask, done.rg, data && ArrayBuffer.isView(data) ? (data as ArrayBufferView) : null]) };
    } catch (e) {
      return { answer: { id: ask.id, error: e instanceof Error ? e.message : String(e) }, transfer: [] };
    }
  }
}

/** The arrays of an ask that go as transfers: the mask, the heights and the features' bytes. */
export function askTransfer(ask: WaterRequest): ArrayBuffer[] {
  if ("features" in ask) return [ask.bytes];
  if ("wet" in ask) {
    const data = ask.wet.heights?.data;
    return buffersOf([ask.wet.mask?.mask, data && ArrayBuffer.isView(data) ? (data as ArrayBufferView) : null]);
  }
  return [];
}
