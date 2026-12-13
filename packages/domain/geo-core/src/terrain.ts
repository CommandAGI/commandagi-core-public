// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): terrain heightfields sampled onto a local tangent plane.
// REAL ELEVATION — public DEM tiles into a heightfield the solver collides against.
//
// The Matrix is supposed to be a twin of the real world that ingest processes make more accurate over
// time (docs/architecture/platform/MATRIX.md). Its ground was a plane at z=0. This is the first ingest that makes
// the ground actually be somewhere: a georeferenced patch, real elevations, a `heightfield` collider
// (`sim/rigid.ts`) that a robot drives over.
//
//   ── WHAT IS REAL HERE AND WHAT IS NOT ────────────────────────────────────────────────────────────
//   REAL: the tile scheme, the pixel→elevation decode, the geodetic→ENU placement, the collider.
//   NOT MODELLED: the geoid. Terrarium elevations are ORTHOMETRIC (above mean sea level); the ENU
//   frame's heights are ELLIPSOIDAL. They differ by the geoid undulation, up to ~±100 m
//   (`geodesy.ts` `ellipsoidalVsOrthometric`). Within one patch that is a constant vertical offset and
//   physically harmless — everything shifts together and gravity changes by 3e-4 m/s² over 100 m — but
//   it is NOT harmless when two sources are mixed or when a simulated pose is exported as a real
//   coordinate. So the height datum travels with the data instead of being silently converted by a
//   geoid model we do not ship. Bundling a truncated EGM96 would be exactly the kind of substitution
//   this stack has spent its time removing.
//   ─────────────────────────────────────────────────────────────────────────────────────────────────
//
// THE SOURCE. AWS Terrain Tiles (`elevation-tiles-prod`), the Mapzen "terrarium" format: a public,
// key-less, globally complete DEM assembled from SRTM, NED, NRCAN, EU-DEM, GEBCO and others. It is
// served as 256×256 PNG tiles on the standard Web-Mercator slippy grid, with elevation packed into RGB:
//
//   elevation_metres = (R · 256 + G + B / 256) − 32768
//
// That encoding is why the format exists — 1/256 m of vertical resolution over the full ±32 km range in
// three bytes — and it is why this module decodes pixels rather than asking for a float raster.
//
// NO FALLBACK, deliberately. A tile that does not fetch, or decodes to nothing, throws. A world that
// silently reverts to a flat plane when the elevation service is down is the failure mode this whole
// change exists to remove: the flat plane looked exactly like a real world that happened to be flat.

import type { Geodetic } from "./geodesy.js";
import { WGS84, geodeticToEnu, type GeoReference } from "./geodesy.js";

/** Web-Mercator (EPSG:3857) tile coordinates on the standard slippy grid. */
export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

/** Terrarium tiles are 256×256. Not configurable — it is a property of the published tile set. */
export const TERRARIUM_TILE_PX = 256;

/** The elevation offset the terrarium encoding subtracts, in metres. */
const TERRARIUM_BIAS = 32768;

/**
 * The tile containing a geodetic position at zoom `z`.
 *
 * Web Mercator's y is the Gudermannian of latitude, not latitude — which is why this is
 * `asinh(tan φ)` and not a linear map. Getting that wrong shifts terrain north/south by kilometres at
 * mid-latitude while still looking like a plausible map, so the test checks it against tile indices
 * published for known landmarks.
 */
export function tileForGeodetic(p: Geodetic, z: number): TileCoord {
  const n = 2 ** z;
  const lat = (p.latDeg * Math.PI) / 180;
  const x = Math.floor(((p.lonDeg + 180) / 360) * n);
  const y = Math.floor(((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n);
  return { z, x: clampTile(x, n), y: clampTile(y, n) };
}

function clampTile(v: number, n: number): number {
  return Math.min(n - 1, Math.max(0, v));
}

/** The geodetic position of a tile's north-west corner (the inverse of {@link tileForGeodetic}). */
export function tileNorthWest(t: TileCoord): { latDeg: number; lonDeg: number } {
  const n = 2 ** t.z;
  return {
    lonDeg: (t.x / n) * 360 - 180,
    latDeg: (Math.atan(Math.sinh(Math.PI * (1 - (2 * t.y) / n))) * 180) / Math.PI,
  };
}

/**
 * The geodetic position of a PIXEL CENTRE within a tile.
 *
 * Pixel centres, not corners: a 256×256 tile samples elevation at the centre of each pixel, so using
 * the corner offsets the whole patch by half a pixel — about 60 m at zoom 10. Small enough to look
 * right and large enough to put a riverbank on the wrong side of a road.
 */
export function pixelGeodetic(
  t: TileCoord,
  px: number,
  py: number,
  tilePx = TERRARIUM_TILE_PX,
): { latDeg: number; lonDeg: number } {
  const n = 2 ** t.z * tilePx;
  const gx = t.x * tilePx + px + 0.5;
  const gy = t.y * tilePx + py + 0.5;
  return {
    lonDeg: (gx / n) * 360 - 180,
    latDeg: (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / n))) * 180) / Math.PI,
  };
}

/**
 * The ground resolution of a tile pixel in metres — Web Mercator's scale factor, which is
 * `cos(latitude)` and therefore NOT constant over a tile.
 *
 * Published for the caller because it is what decides whether a zoom level is worth ingesting: at zoom
 * 10 a pixel is ~120 m at 40°N, which is terrain for a vehicle and useless for a walking robot.
 */
export function metresPerPixel(latDeg: number, z: number, tilePx = TERRARIUM_TILE_PX): number {
  const EQUATOR = 2 * Math.PI * WGS84.a;
  return (EQUATOR * Math.cos((latDeg * Math.PI) / 180)) / (2 ** z * tilePx);
}

/**
 * Decode terrarium RGB(A) pixels into elevations in METRES.
 *
 * `rgba` is row-major from the tile's TOP-LEFT (north-west) corner, 4 bytes per pixel — the layout every
 * PNG decoder produces. The returned array keeps that order; {@link terrainPatch} is what flips it into
 * the south-west-origin order a heightfield wants, so the flip lives in exactly one place.
 */
export function decodeTerrarium(rgba: Uint8Array, tilePx = TERRARIUM_TILE_PX): Float64Array {
  const expected = tilePx * tilePx * 4;
  if (rgba.length !== expected) {
    throw new Error(
      `terrarium tile must be ${tilePx}×${tilePx} RGBA (${expected} bytes), got ${rgba.length} — ` +
        `a partially decoded tile must not become terrain`,
    );
  }
  const out = new Float64Array(tilePx * tilePx);
  for (let i = 0; i < out.length; i++) {
    const r = rgba[i * 4]!;
    const g = rgba[i * 4 + 1]!;
    const b = rgba[i * 4 + 2]!;
    out[i] = r * 256 + g + b / 256 - TERRARIUM_BIAS;
  }
  return out;
}

/** A terrain patch ready to become a `heightfield` collider body, in the world's local ENU frame (mm). */
export interface TerrainPatch {
  /** Samples along +x (east). */
  nx: number;
  /** Samples along +y (north). */
  ny: number;
  /** Elevation (mm) per sample RELATIVE TO {@link datumZmm}, row-major from the south-west corner. */
  heights: Float32Array;
  /** Patch extent along x/y (mm). */
  sizeX: number;
  sizeY: number;
  /** The patch centre in the world's ENU frame (mm) — the collider body's `center`. */
  center: [number, number, number];
  /** The reference elevation the heights are relative to (mm in the ENU frame). */
  datumZmm: number;
  /** Provenance, so a world can say where its ground came from and in which vertical datum. */
  source: {
    tile: TileCoord;
    /** Which vertical datum the elevations are in. Terrarium is orthometric; the ENU frame is not. */
    heightDatum: "orthometric";
    /** Ground resolution at the patch centre (m/px) — the honest limit on what this terrain can show. */
    metresPerPixel: number;
    /** Elevation range in metres, for a sanity read on whether the tile is plausible. */
    minM: number;
    maxM: number;
  };
}

/**
 * Turn a decoded tile into a georeferenced terrain patch in a world's local frame.
 *
 * Every sample is placed by the real geodetic→ENU transform rather than by assuming a tile is a
 * rectangle of constant metres-per-pixel: Web Mercator stretches with latitude, so a tile IS a
 * trapezoid on the ground, and treating it as a square skews terrain by the tile's own aspect error
 * (~1.5 % over one tile at 45°, and a hard 30 % at 60°). The heightfield grid it becomes is regular, so
 * the extents are taken from the transformed corners — which is the projection error being measured and
 * absorbed once, instead of ignored.
 *
 * `stride` subsamples the tile (a 256² tile is 65k samples; a robot patch rarely needs more than 64²).
 */
export function terrainPatch(opts: {
  tile: TileCoord;
  /** Elevations in metres, row-major from the tile's north-west corner ({@link decodeTerrarium}). */
  elevationsM: Float64Array;
  geo: GeoReference;
  tilePx?: number;
  stride?: number;
}): TerrainPatch {
  const tilePx = opts.tilePx ?? TERRARIUM_TILE_PX;
  const stride = Math.max(1, Math.floor(opts.stride ?? 1));
  if (opts.elevationsM.length !== tilePx * tilePx) {
    throw new Error(
      `terrainPatch: ${opts.elevationsM.length} elevations for a ${tilePx}×${tilePx} tile — ` +
        `the decode and the tile size disagree`,
    );
  }

  // Sample indices actually taken, so the patch is a regular grid of exactly these. The far edge is
  // always included even when the stride does not land on it: dropping it leaves a seam between
  // adjacent tiles, and a seam in terrain is a hole a robot falls into.
  //
  // Because the far edge is forced in, any stride yields at least 2 samples per axis — so there is no
  // "too few samples" guard here. There was one; it could not be made to fail, and a check that cannot
  // fail is a green tick that means "not examined" (`docs/operations/ENGINEERING_LESSONS.md`).
  const picks: number[] = [];
  for (let p = 0; p < tilePx; p += stride) picks.push(p);
  if (picks[picks.length - 1] !== tilePx - 1) picks.push(tilePx - 1);
  const n = picks.length;

  // Place the four corners in the local frame; the patch's extent and centre come from those, so the
  // Mercator trapezoid is resolved into a rectangle once, here, with the error stated rather than
  // silently distributed through every sample.
  const cornerEnu = (px: number, py: number) => {
    const g = pixelGeodetic(opts.tile, px, py, tilePx);
    return geodeticToEnu({ ...g, heightM: 0 }, opts.geo.origin);
  };
  const nw = cornerEnu(0, 0);
  const ne = cornerEnu(tilePx - 1, 0);
  const sw = cornerEnu(0, tilePx - 1);
  const se = cornerEnu(tilePx - 1, tilePx - 1);

  // Metres, then millimetres. North and south edges differ in length under Mercator; the mean is the
  // rectangle that best fits the trapezoid, and `source.metresPerPixel` records the resolution this
  // implies so a consumer can see what it is being given.
  const widthM =
    (Math.hypot(ne[0] - nw[0], ne[1] - nw[1]) + Math.hypot(se[0] - sw[0], se[1] - sw[1])) / 2;
  const heightM =
    (Math.hypot(nw[0] - sw[0], nw[1] - sw[1]) + Math.hypot(ne[0] - se[0], ne[1] - se[1])) / 2;
  const centerX = ((nw[0] + ne[0] + sw[0] + se[0]) / 4) * 1000;
  const centerY = ((nw[1] + ne[1] + sw[1] + se[1]) / 4) * 1000;

  // Elevations, flipped from the tile's north-west origin to the heightfield's south-west origin. This
  // is the ONE place that flip happens.
  let minM = Infinity;
  let maxM = -Infinity;
  const raw = new Float64Array(n * n);
  for (let iy = 0; iy < n; iy++) {
    // Tile rows run north→south; heightfield rows run south→north.
    const py = picks[n - 1 - iy]!;
    for (let ix = 0; ix < n; ix++) {
      const px = picks[ix]!;
      const e = opts.elevationsM[py * tilePx + px]!;
      raw[iy * n + ix] = e;
      if (e < minM) minM = e;
      if (e > maxM) maxM = e;
    }
  }
  if (!Number.isFinite(minM)) {
    throw new Error("terrainPatch: the tile decoded to no finite elevations");
  }

  // The patch datum is its mean elevation, and the heights are relative to it — see the heightfield
  // shape's docs for why (an absolute elevation in mm exceeds what an f32 can resolve to a millimetre).
  let sum = 0;
  for (let i = 0; i < raw.length; i++) sum += raw[i]!;
  const datumM = sum / raw.length;
  const heights = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) heights[i] = (raw[i]! - datumM) * 1000;

  const centre = pixelGeodetic(opts.tile, tilePx / 2, tilePx / 2, tilePx);
  return {
    nx: n,
    ny: n,
    heights,
    sizeX: widthM * 1000,
    sizeY: heightM * 1000,
    center: [centerX, centerY, datumM * 1000],
    datumZmm: datumM * 1000,
    source: {
      tile: opts.tile,
      heightDatum: "orthometric",
      metresPerPixel: metresPerPixel(centre.latDeg, opts.tile.z, tilePx) * stride,
      minM,
      maxM,
    },
  };
}

/** The public URL of a terrarium tile. No key, no auth — which is why this source was chosen. */
export function terrariumTileUrl(t: TileCoord): string {
  return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${t.z}/${t.x}/${t.y}.png`;
}

/**
 * The half-diagonal ground extent of a tile, in metres — which is exactly what a
 * {@link GeoReference.extentM} must be for a world whose content is that tile.
 *
 * Half-DIAGONAL, not half-width: the corners are the farthest points from the origin, and they are the
 * ones the tangent-plane tolerance is about.
 */
export function tileExtentM(t: TileCoord, tilePx = TERRARIUM_TILE_PX): number {
  const centre = tileNorthWest({ ...t, x: t.x, y: t.y });
  const south = tileNorthWest({ ...t, y: t.y + 1 });
  const midLat = (centre.latDeg + south.latDeg) / 2;
  const w = metresPerPixel(midLat, t.z, tilePx) * tilePx;
  // Mercator's north-south stretch means the tile's ground height is not its ground width; taking the
  // width for both would understate the extent at high latitude, which is the direction that matters
  // because it would let an over-large patch through the guard.
  const hM = (Math.abs(centre.latDeg - south.latDeg) * Math.PI * WGS84.a) / 180;
  return Math.hypot(w, hM) / 2;
}

/**
 * The COARSEST tile zoom whose tile still fits inside a tangent-plane tolerance at this origin.
 *
 * This is the constraint that ties the two halves of this module together, and it was found by the
 * guard firing rather than by reasoning: a zoom-11 tile at 37.9°N is 15 km across, whose corners sit
 * 1.89 mrad off the local vertical — past the 1 mrad default — so `georeferencedGravity` refused it.
 * That refusal is correct, and the right response is not to widen the tolerance but to ingest smaller
 * tiles. Publishing the relationship means a caller never has to discover it by being rejected.
 *
 * Coarsest rather than finest because a coarser tile covers more ground per fetch; the caller that
 * wants detail asks for a higher zoom and gets a smaller patch.
 */
export function coarsestTileZoom(
  origin: Geodetic,
  toleranceRad = 1e-3,
  tilePx = TERRARIUM_TILE_PX,
): number {
  // The tilt is ~d/R, so the extent a tolerance allows is ~R·tolerance. Rather than invert the geodesy
  // analytically (which would duplicate `tangentPlaneTilt`'s job and could drift from it), walk the
  // zooms — there are only 16 that matter and each check is arithmetic.
  const allowed = WGS84.a * toleranceRad;
  for (let z = 0; z <= 16; z++) {
    if (tileExtentM(tileForGeodetic(origin, z), tilePx) <= allowed) return z;
  }
  throw new Error(
    `no tile zoom up to 16 fits a ${(toleranceRad * 1000).toFixed(2)} mrad tangent-plane tolerance ` +
      `at ${origin.latDeg}°, ${origin.lonDeg}° — the tolerance is too tight to ingest any terrain`,
  );
}

/** A tile's heights as the view holds them: `px` × `px` samples, rows from the north; `edge` when the first and last lie ON its edges. */
export interface TileSamples {
  data: ArrayLike<number>;
  px: number;
  edge: boolean;
}

/** A tile's height at (u, v) of it (0–1, v from the north): its nearest sample, the rule the view's grid is taken by. */
export function tileSampleAt(h: TileSamples, u: number, v: number): number {
  const { px } = h;
  const sx = h.edge ? Math.round(u * (px - 1)) : Math.min(px - 1, Math.floor(u * px));
  const sy = h.edge ? Math.round(v * (px - 1)) : Math.min(px - 1, Math.floor(v * px));
  return h.data[sy * px + sx]!;
}

/** A tile's `n` × `n` grid of heights from edge to edge (rows from the north): the vertices the view draws it with. */
export function tileGrid(h: TileSamples, n: number): Float32Array {
  const grid = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) grid[j * n + i] = tileSampleAt(h, i / (n - 1), j / (n - 1));
  return grid;
}

/**
 * The height of a drawn tile at a place: on the triangle of its `n` × `n` grid (rows from the north) that holds it, as
 * the view draws the tile (each cell split on its south-west to north-east diagonal), not bilinear. A place outside the
 * tile reads its edge. Lon and Mercator y are linear in the grid; over one cell (7.5 m at zoom 17) the tile's surface
 * in the ENU frame is that plane to well under a millimetre.
 */
export function drawnHeightAt(grid: ArrayLike<number>, n: number, t: TileCoord, latDeg: number, lonDeg: number): number {
  const nw = tileNorthWest(t), se = tileNorthWest({ z: t.z, x: t.x + 1, y: t.y + 1 });
  const u = ((lonDeg - nw.lonDeg) / (se.lonDeg - nw.lonDeg)) * (n - 1);
  const mercY = ((1 - Math.log(Math.tan(Math.PI / 4 + (latDeg * Math.PI) / 360)) / Math.PI) / 2) * 2 ** t.z;
  const v = (mercY - t.y) * (n - 1);
  const i = Math.min(n - 2, Math.max(0, Math.floor(u))), j = Math.min(n - 2, Math.max(0, Math.floor(v)));
  const fu = Math.min(1, Math.max(0, u - i)), fv = Math.min(1, Math.max(0, v - j));
  // a north-west, b north-east, c south-west, d south-east: the triangles a-c-b and b-c-d share the diagonal b-c.
  const a = grid[j * n + i]!, b = grid[j * n + i + 1]!, c = grid[(j + 1) * n + i]!, d = grid[(j + 1) * n + i + 1]!;
  return fu + fv <= 1 ? a + (b - a) * fu + (c - a) * fv : d + (c - d) * (1 - fu) + (b - d) * (1 - fv);
}
