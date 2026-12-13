/**
 * TILED SURFACES and MIP PYRAMIDS — how a gigapixel document stops being an allocation.
 *
 * A whole-frame `Float32Array` is fine at 2000x1500 (48 MB) and catastrophic at 20000x15000 (4.8 GB),
 * which is an ordinary scanned negative. The fix is not a bigger buffer: it is that a surface may be
 * SPARSE. A `TiledSurface` allocates a tile the first time something writes to it and never allocates
 * one nothing has touched, so an empty layer over a huge canvas costs nothing at all.
 *
 * A tile is itself a `Surface2D` with the parent's descriptor and the tile's extent, so every operator
 * in `./ops.ts` works on a tile with no special case — that is the whole reason tiles are surfaces
 * rather than a private buffer type.
 */

import {
  createSurface,
  getSample,
  setSample,
  withExtent,
  type Sample,
  type Surface2D,
  type SurfaceDescriptor,
} from "./surface.js";
import { blitSurface, resampleSurface } from "./ops.js";
import {
  intersectRect,
  isEmptyRect,
  rectOfSize,
  tileKey,
  tileRect,
  tilesCovering,
  type PixelRect,
  type TileIndex,
} from "./region.js";

export const DEFAULT_TILE_SIZE = 256;

/** A sparse, tile-backed surface. Reads outside an allocated tile are transparent, not an error. */
export class TiledSurface {
  readonly descriptor: SurfaceDescriptor;
  readonly tileSize: number;
  private readonly tiles = new Map<string, Surface2D>();

  constructor(descriptor: SurfaceDescriptor) {
    this.tileSize = descriptor.tileSize ?? DEFAULT_TILE_SIZE;
    this.descriptor = { ...descriptor, tileSize: this.tileSize };
  }

  /** The tiles that currently hold samples — what a "how much memory is this" question actually needs. */
  allocatedTiles(): TileIndex[] {
    return [...this.tiles.keys()].map((k) => {
      const [tx, ty] = k.split(":");
      return { tx: Number(tx), ty: Number(ty) };
    });
  }

  byteLength(): number {
    let n = 0;
    for (const t of this.tiles.values()) n += t.data.byteLength;
    return n;
  }

  extentRect(): PixelRect {
    return rectOfSize(this.descriptor.extent.width, this.descriptor.extent.height);
  }

  /** An existing tile, or null. Never allocates — the read path. */
  tile(t: TileIndex): Surface2D | null {
    return this.tiles.get(tileKey(t)) ?? null;
  }

  /** An existing tile, allocating a transparent one first if needed — the write path. */
  ensureTile(t: TileIndex): Surface2D {
    const key = tileKey(t);
    const existing = this.tiles.get(key);
    if (existing) return existing;
    const created = createSurface(withExtent(this.descriptor, this.tileSize, this.tileSize));
    this.tiles.set(key, created);
    return created;
  }

  /** Drop a tile's storage. The eviction primitive a bounded cache needs. */
  dropTile(t: TileIndex): void {
    this.tiles.delete(tileKey(t));
  }

  clear(): void {
    this.tiles.clear();
  }

  getSample(x: number, y: number, out: Sample = [0, 0, 0, 0]): Sample {
    const t = { tx: Math.floor(x / this.tileSize), ty: Math.floor(y / this.tileSize) };
    const tile = this.tile(t);
    if (!tile) {
      out[0] = out[1] = out[2] = out[3] = 0;
      return out;
    }
    return getSample(tile, x - t.tx * this.tileSize, y - t.ty * this.tileSize, out);
  }

  setSample(x: number, y: number, c: Sample): void {
    const t = { tx: Math.floor(x / this.tileSize), ty: Math.floor(y / this.tileSize) };
    setSample(this.ensureTile(t), x - t.tx * this.tileSize, y - t.ty * this.tileSize, c);
  }

  /** Read a region out as one contiguous surface — what a backend hands to a display. */
  readRegion(region: PixelRect): Surface2D {
    const w = Math.max(0, region.x1 - region.x0);
    const h = Math.max(0, region.y1 - region.y0);
    const out = createSurface(withExtent(this.descriptor, w, h));
    for (const t of tilesCovering(region, this.tileSize)) {
      const tile = this.tile(t);
      if (!tile) continue;
      const tr = tileRect(t, this.tileSize);
      const overlap = intersectRect(tr, region);
      if (isEmptyRect(overlap)) continue;
      const c: Sample = [0, 0, 0, 0];
      for (let y = overlap.y0; y < overlap.y1; y++)
        for (let x = overlap.x0; x < overlap.x1; x++) {
          getSample(tile, x - tr.x0, y - tr.y0, c);
          setSample(out, x - region.x0, y - region.y0, c);
        }
    }
    return out;
  }

  /** Write a contiguous surface back into the tile grid at `region`'s origin (allocating as it goes). */
  writeRegion(region: PixelRect, src: Surface2D): void {
    for (const t of tilesCovering(region, this.tileSize)) {
      const tr = tileRect(t, this.tileSize);
      const overlap = intersectRect(tr, region);
      if (isEmptyRect(overlap)) continue;
      const tile = this.ensureTile(t);
      const c: Sample = [0, 0, 0, 0];
      for (let y = overlap.y0; y < overlap.y1; y++)
        for (let x = overlap.x0; x < overlap.x1; x++) {
          getSample(src, x - region.x0, y - region.y0, c);
          setSample(tile, x - tr.x0, y - tr.y0, c);
        }
    }
  }
}

/**
 * A MIP PYRAMID over a surface — level 0 is the original, each level is half the previous, box-filtered.
 *
 * What it buys is that a fit-to-window preview of a 100-megapixel document reads level 5 and touches
 * 100k pixels, and a scrub across a zoomed-out timeline never allocates a full-resolution intermediate.
 */
export class MipPyramid {
  readonly levels: Surface2D[] = [];

  constructor(base: Surface2D, maxLevels = 12) {
    this.levels.push(base);
    let cur = base;
    while (
      this.levels.length < maxLevels &&
      (cur.descriptor.extent.width > 1 || cur.descriptor.extent.height > 1)
    ) {
      const w = Math.max(1, Math.floor(cur.descriptor.extent.width / 2));
      const h = Math.max(1, Math.floor(cur.descriptor.extent.height / 2));
      cur = resampleSurface(cur, w, h, "box");
      this.levels.push(cur);
    }
  }

  /** The coarsest level whose extent is still at least `scale` of the base — the level to sample from. */
  levelForScale(scale: number): number {
    if (!(scale > 0)) return 0;
    const level = Math.floor(-Math.log2(Math.min(1, scale)));
    return Math.max(0, Math.min(this.levels.length - 1, level));
  }

  at(level: number): Surface2D {
    return this.levels[Math.max(0, Math.min(this.levels.length - 1, Math.round(level)))]!;
  }

  /** Sample the pyramid at `scale`, then resample the chosen level to the exact requested extent. */
  sample(scale: number, width: number, height: number): Surface2D {
    const src = this.at(this.levelForScale(scale));
    if (src.descriptor.extent.width === width && src.descriptor.extent.height === height) {
      const out = createSurface(withExtent(src.descriptor, width, height));
      blitSurface(out, src, 0, 0);
      return out;
    }
    return resampleSurface(src, width, height, "bilinear");
  }

  byteLength(): number {
    return this.levels.reduce((n, l) => n + l.data.byteLength, 0);
  }
}
