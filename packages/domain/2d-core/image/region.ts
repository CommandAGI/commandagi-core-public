/**
 * PIXEL REGIONS — integer rectangles in surface space, and the tile arithmetic over them.
 *
 * The whole point of the region layer is that "render this document" is the WRONG request. The right
 * one is "render this region of this document at this scale", and every cache key, every dirty-mark and
 * every backend call carries one of these. A one-pixel edit in a gigapixel document must be able to
 * name the tiles it touched; without an integer region type it cannot.
 */

/** An integer, half-open rectangle: `x0 <= x < x1`, `y0 <= y < y1`. Empty when either extent is <= 0. */
export interface PixelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function rect(x0: number, y0: number, x1: number, y1: number): PixelRect {
  return { x0, y0, x1, y1 };
}

export function rectOfSize(width: number, height: number): PixelRect {
  return { x0: 0, y0: 0, x1: Math.max(0, Math.round(width)), y1: Math.max(0, Math.round(height)) };
}

export const rectWidth = (r: PixelRect): number => Math.max(0, r.x1 - r.x0);
export const rectHeight = (r: PixelRect): number => Math.max(0, r.y1 - r.y0);
export const rectArea = (r: PixelRect): number => rectWidth(r) * rectHeight(r);
export const isEmptyRect = (r: PixelRect): boolean => r.x1 <= r.x0 || r.y1 <= r.y0;

export const EMPTY_RECT: PixelRect = { x0: 0, y0: 0, x1: 0, y1: 0 };

export function intersectRect(a: PixelRect, b: PixelRect): PixelRect {
  const out = {
    x0: Math.max(a.x0, b.x0),
    y0: Math.max(a.y0, b.y0),
    x1: Math.min(a.x1, b.x1),
    y1: Math.min(a.y1, b.y1),
  };
  return isEmptyRect(out) ? EMPTY_RECT : out;
}

export function unionRect(a: PixelRect, b: PixelRect): PixelRect {
  if (isEmptyRect(a)) return b;
  if (isEmptyRect(b)) return a;
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

export function containsRect(outer: PixelRect, inner: PixelRect): boolean {
  if (isEmptyRect(inner)) return true;
  return (
    outer.x0 <= inner.x0 && outer.y0 <= inner.y0 && outer.x1 >= inner.x1 && outer.y1 >= inner.y1
  );
}

export function rectsEqual(a: PixelRect, b: PixelRect): boolean {
  if (isEmptyRect(a) && isEmptyRect(b)) return true;
  return a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;
}

/** Grow a rect by `n` pixels on every side — what a blur's region-of-interest analysis needs. */
export function inflateRect(r: PixelRect, n: number): PixelRect {
  if (isEmptyRect(r)) return EMPTY_RECT;
  return { x0: r.x0 - n, y0: r.y0 - n, x1: r.x1 + n, y1: r.y1 + n };
}

/** Scale a rect about the origin and round OUTWARD, so a scaled region never loses an edge pixel. */
export function scaleRect(r: PixelRect, scale: number): PixelRect {
  if (isEmptyRect(r)) return EMPTY_RECT;
  return {
    x0: Math.floor(r.x0 * scale),
    y0: Math.floor(r.y0 * scale),
    x1: Math.ceil(r.x1 * scale),
    y1: Math.ceil(r.y1 * scale),
  };
}

export function translateRect(r: PixelRect, dx: number, dy: number): PixelRect {
  if (isEmptyRect(r)) return EMPTY_RECT;
  return { x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy };
}

export function rectKey(r: PixelRect): string {
  return `${r.x0},${r.y0},${r.x1},${r.y1}`;
}

// ── tiles ────────────────────────────────────────────────────────────────────────────────────────

export interface TileIndex {
  tx: number;
  ty: number;
}

/** The tile coordinates covering `region` on a grid of `tileSize`. */
export function tilesCovering(region: PixelRect, tileSize: number): TileIndex[] {
  if (isEmptyRect(region) || tileSize <= 0) return [];
  const out: TileIndex[] = [];
  const tx0 = Math.floor(region.x0 / tileSize);
  const ty0 = Math.floor(region.y0 / tileSize);
  const tx1 = Math.floor((region.x1 - 1) / tileSize);
  const ty1 = Math.floor((region.y1 - 1) / tileSize);
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) out.push({ tx, ty });
  return out;
}

/** The pixel rect one tile covers (unclipped — intersect with the surface extent to clip). */
export function tileRect(t: TileIndex, tileSize: number): PixelRect {
  return {
    x0: t.tx * tileSize,
    y0: t.ty * tileSize,
    x1: (t.tx + 1) * tileSize,
    y1: (t.ty + 1) * tileSize,
  };
}

export const tileKey = (t: TileIndex): string => `${t.tx}:${t.ty}`;

/** Snap a region OUT to whole tiles — the region a tiled evaluator actually has to compute. */
export function alignToTiles(region: PixelRect, tileSize: number): PixelRect {
  if (isEmptyRect(region) || tileSize <= 0) return region;
  return {
    x0: Math.floor(region.x0 / tileSize) * tileSize,
    y0: Math.floor(region.y0 / tileSize) * tileSize,
    x1: Math.ceil(region.x1 / tileSize) * tileSize,
    y1: Math.ceil(region.y1 / tileSize) * tileSize,
  };
}

/**
 * A DIRTY SET — a bounded union of rects. Above `maxRects` it collapses to its bounding box rather than
 * growing without limit, because an unbounded dirty list is its own memory leak and a caller that needs
 * exactness has a tile grid for that. `collapsed` says which happened, so the render report can too.
 */
export class DirtyRegion {
  private rects: PixelRect[] = [];
  private bounds: PixelRect = EMPTY_RECT;
  collapsed = false;

  constructor(readonly maxRects = 32) {}

  add(r: PixelRect): void {
    if (isEmptyRect(r)) return;
    this.bounds = unionRect(this.bounds, r);
    if (this.collapsed) return;
    for (const existing of this.rects) if (containsRect(existing, r)) return;
    this.rects = this.rects.filter((existing) => !containsRect(r, existing));
    this.rects.push(r);
    if (this.rects.length > this.maxRects) {
      this.collapsed = true;
      this.rects = [this.bounds];
    }
  }

  /** The rects to recompute. One box when collapsed. */
  list(): PixelRect[] {
    return this.collapsed ? [this.bounds] : this.rects.slice();
  }

  boundingBox(): PixelRect {
    return this.bounds;
  }

  isEmpty(): boolean {
    return isEmptyRect(this.bounds);
  }

  clear(): void {
    this.rects = [];
    this.bounds = EMPTY_RECT;
    this.collapsed = false;
  }
}
