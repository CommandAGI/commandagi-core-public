// THE GROUND AS A STREAM — which elevation tiles a world draws, and which it collides against.
//
// A georeferenced world has two kinds of ground, and they are kept apart on purpose:
//
//   RENDER TILES  many, cheap, any zoom from 10 to 15. Chosen by distance to each viewer camera and each robot, with
//                 more detail near the centre of a camera's view (OpenSkyFlight's quadtree, read in
//                 docs/research/x-bookmarks-harvest.md § what the Matrix should learn from it). A tile is removed only
//                 past a hysteresis band, so a camera that hovers at a threshold does not make tiles flicker.
//   PHYSICS TILES only the zoom-15 tiles a robot stands on. Each one must fit the tangent-plane frame it is placed in
//                 (the 1 mrad rule of `geodesy.ts` `assertPatchExtent`). Ground beyond one frame is a REGION with its
//                 own local frame; a robot that drives out of a frame is handed off to the next one.
//
// Pure: no DOM, no network, no clock. The viewer and the worker fetch and cache the tiles this module names, and they
// ask the source's daily budget (`SourceBudget`, ./source.ts) before each upstream fetch.

import {
  ecefToEnu,
  enuToEcef,
  enuToGeodetic,
  geodeticToEnu,
  tangentPlaneTilt,
  type Enu,
  type Geodetic,
  type GeoReference,
} from "./geodesy.js";
import {
  TERRARIUM_TILE_PX,
  terrariumTileUrl,
  tileExtentM,
  tileForGeodetic,
  tileNorthWest,
  type TileCoord,
} from "./terrain.js";

// ── tile addresses ────────────────────────────────────────────────────────────────────────────────────────────────

/** A tile's address as text, `z/x/y`: the key of every set and cache of tiles. */
export function tileKey(t: TileCoord): string {
  return `${t.z}/${t.x}/${t.y}`;
}

/** The tile a `z/x/y` key names, or null for text that is not one. */
export function parseTileKey(key: string): TileCoord | null {
  const m = /^(\d{1,2})\/(\d+)\/(\d+)$/.exec(key);
  if (!m) return null;
  const t = { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
  const n = 2 ** t.z;
  return t.x < n && t.y < n ? t : null;
}

export function tileParent(t: TileCoord): TileCoord {
  return { z: t.z - 1, x: Math.floor(t.x / 2), y: Math.floor(t.y / 2) };
}

export function tileChildren(t: TileCoord): TileCoord[] {
  const z = t.z + 1, x = t.x * 2, y = t.y * 2;
  return [
    { z, x, y },
    { z, x: x + 1, y },
    { z, x, y: y + 1 },
    { z, x: x + 1, y: y + 1 },
  ];
}

/** The geodetic centre of a tile (height 0). */
export function tileCentre(t: TileCoord): Geodetic {
  const nw = tileNorthWest(t);
  const se = tileNorthWest({ z: t.z, x: t.x + 1, y: t.y + 1 });
  // The Mercator midpoint, not the mean latitude: the tile's centre pixel is at the mean of its y, which is where
  // `tileForGeodetic` of the centre lands back in this tile.
  const mid = tileNorthWest({ z: t.z + 1, x: t.x * 2 + 1, y: t.y * 2 + 1 });
  return { latDeg: mid.latDeg, lonDeg: (nw.lonDeg + se.lonDeg) / 2, heightM: 0 };
}

/**
 * A tile's footprint in a frame: its corners' ENU box (metres) and the height of its ground in the frame, which is the
 * earth's drop at its corners plus the terrain's own height over the datum the heights are in (`groundM`, orthometric
 * for the Matrix). A frame stands at height 0 on that datum, so a camera or a robot on a summit at 783 m is 783 m from
 * a tile whose z leaves the terrain out: no tile there would ever be split near it.
 */
export interface TileRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  z: number;
}

const RECTS = new Map<string, TileRect>();

export function tileRect(t: TileCoord, origin: Geodetic, groundM = 0): TileRect {
  // The corners' ENU depend on the tile and the origin alone: kept, as the viewer asks the same rects every selection
  // (each tile's screen size, its distance), and four geodetic transforms a call were 3 % of a phone's main thread
  // while the camera moved (2026-11-13, docs/research/matrix-performance.md).
  const k = `${origin.latDeg},${origin.lonDeg},${origin.heightM}|${t.z}/${t.x}/${t.y}`;
  let base = RECTS.get(k);
  if (!base) {
    if (RECTS.size >= 16_384) RECTS.clear();
    RECTS.set(k, (base = enuRect(t, origin)));
  }
  return { minX: base.minX, maxX: base.maxX, minY: base.minY, maxY: base.maxY, z: base.z + groundM };
}

function enuRect(t: TileCoord, origin: Geodetic): TileRect {
  const nw = tileNorthWest(t);
  const se = tileNorthWest({ z: t.z, x: t.x + 1, y: t.y + 1 });
  const corners = [
    [nw.latDeg, nw.lonDeg],
    [nw.latDeg, se.lonDeg],
    [se.latDeg, nw.lonDeg],
    [se.latDeg, se.lonDeg],
  ].map(([latDeg, lonDeg]) => geodeticToEnu({ latDeg: latDeg!, lonDeg: lonDeg!, heightM: 0 }, origin));
  return {
    minX: Math.min(...corners.map((c) => c[0])),
    maxX: Math.max(...corners.map((c) => c[0])),
    minY: Math.min(...corners.map((c) => c[1])),
    maxY: Math.max(...corners.map((c) => c[1])),
    z: corners.reduce((s, c) => s + c[2], 0) / 4,
  };
}

function horizontalDistance(p: Enu, r: TileRect): number {
  const dx = Math.max(r.minX - p[0], 0, p[0] - r.maxX);
  const dy = Math.max(r.minY - p[1], 0, p[1] - r.maxY);
  return Math.hypot(dx, dy);
}

// ── the source and its budget ─────────────────────────────────────────────────────────────────────────────────────

/** An elevation tile source: where its tiles are, which zooms it has, and what its terms ask of us. */
export interface TerrainSource {
  id: string;
  name: string;
  url(t: TileCoord): string;
  minZoom: number;
  maxZoom: number;
  tilePx: number;
  /** The words a page that draws these tiles shows. The terms ask for them. */
  attribution: string;
  /** What the terms allow, as read (docs/research/x-bookmarks-harvest.md). */
  terms: string;
}

/**
 * AWS Terrain Tiles (`elevation-tiles-prod`, the Mapzen terrarium encoding). Zoom 15 is the finest the set publishes.
 * The set is on the AWS Registry of Open Data: no key, no fee, and its data sources ask for attribution, which
 * `attribution` holds (the joerd attribution page lists them). Caching and serving tiles to many viewers is how the
 * set is meant to be used; a daily budget per source still guards the upstream (`SourceBudget`, ./source.ts).
 */
export const TERRARIUM_SOURCE: TerrainSource = Object.freeze({
  id: "terrarium",
  name: "AWS Terrain Tiles (terrarium)",
  url: terrariumTileUrl,
  minZoom: 0,
  maxZoom: 15,
  tilePx: TERRARIUM_TILE_PX,
  attribution:
    "Terrain: Mapzen terrain tiles on AWS Open Data (SRTM, USGS NED, ETOPO1, GMTED, and the sources listed at github.com/tilezen/joerd/blob/master/docs/attribution.md)",
  terms:
    "AWS Registry of Open Data, key-less and free; attribution to the data sources is required; caching is allowed",
});

// ── render tiles: the quadtree ────────────────────────────────────────────────────────────────────────────────────

/** A viewer's camera in the world's frame: position (m, ENU), unit view direction, vertical field of view, aspect. */
export interface StreamCamera {
  position: Enu;
  forward: Enu;
  fovRad: number;
  aspect: number;
}

export interface StreamOptions {
  /** The coarsest zoom drawn: every tile within `rangeM` of a camera is at least this fine. */
  minZoom: number;
  /** The finest zoom drawn. */
  maxZoom: number;
  /** How far from a camera's ground point ground is drawn (m). The viewer's far plane matches it. */
  rangeM: number;
  /**
   * How far past `rangeM` a root is already selected (m), so it has loaded before it comes into view. A camera that
   * flies toward the edge of the drawn ground meets tiles that were fetched while they were still out of sight.
   */
  prefetchM: number;
  /** How far from a robot ground is drawn (m). */
  robotRangeM: number;
  /** A tile is split when `detail · weight · its width / its distance` exceeds 1. */
  detail: number;
  /** The weight at the centre of a camera's view; 1 at the frustum's edge, `outsideWeight` outside it. */
  centreWeight: number;
  outsideWeight: number;
  /** The detail near a robot, weighted 1. */
  robotDetail: number;
  /**
   * The band a tile must cross before it changes: a split tile merges only when its score falls below `1/hysteresis`,
   * and a root leaves only past its range times `hysteresis`.
   */
  hysteresis: number;
  /**
   * The most tiles one selection holds. The highest-scoring tile at any zoom splits next (the nearest ground first),
   * and splits stop when the next would pass it.
   */
  maxTiles: number;
}

export const STREAM_DEFAULTS: Readonly<StreamOptions> = Object.freeze({
  minZoom: 10,
  maxZoom: 15,
  rangeM: 40_000,
  prefetchM: 12_000,
  robotRangeM: 2_000,
  detail: 2,
  centreWeight: 1.6,
  outsideWeight: 0.5,
  robotDetail: 3,
  hysteresis: 1.25,
  maxTiles: 192,
});

/** One selection: the leaf tiles to draw (coarse first, then by score), and what the next selection's hysteresis reads. */
export interface TileSelection {
  tiles: TileCoord[];
  /** Keys of the tiles that were split (their children or descendants are in `tiles`). */
  refined: Set<string>;
  /** Keys of the minZoom tiles the selection started from. */
  roots: Set<string>;
}

function unit(v: Enu): Enu {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

/** How much one agent wants this tile split: above 1, split it. */
function cameraScore(c: StreamCamera, r: TileRect, o: StreamOptions): number {
  const width = Math.max(r.maxX - r.minX, r.maxY - r.minY);
  const d = Math.max(1, Math.hypot(horizontalDistance(c.position, r), c.position[2] - r.z));
  const centre: Enu = [(r.minX + r.maxX) / 2 - c.position[0], (r.minY + r.maxY) / 2 - c.position[1], r.z - c.position[2]];
  const cosA = dotV(unit(centre), unit(c.forward));
  const half = Math.atan(Math.tan(c.fovRad / 2) * Math.max(1, c.aspect));
  // 1 at the frustum's edge, rising to centreWeight on the view axis; outsideWeight behind and beside the view. The
  // tile that holds the camera has a centre in any direction, so a near tile is never starved by its angle.
  const edge = Math.cos(half);
  const along = cosA >= edge ? 1 + (o.centreWeight - 1) * ((cosA - edge) / (1 - edge || 1)) : o.outsideWeight;
  return (o.detail * along * width) / d;
}

function robotScore(p: Enu, r: TileRect, o: StreamOptions): number {
  const width = Math.max(r.maxX - r.minX, r.maxY - r.minY);
  const across = horizontalDistance(p, r);
  // A robot asks for detail only around itself: past its range, the cameras decide.
  if (across > o.robotRangeM) return 0;
  const d = Math.max(1, Math.hypot(across, p[2] - r.z));
  return (o.robotDetail * width) / d;
}

function dotV(a: Enu, b: Enu): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** The minZoom tiles within `rangeM` of an ENU point's ground point. */
function rootsNear(origin: Geodetic, p: Enu, rangeM: number, z: number): TileCoord[] {
  const g = enuToGeodetic([p[0], p[1], 0], origin);
  const dLat = (rangeM / 111_320) * 1.01;
  const dLon = dLat / Math.max(0.01, Math.cos((g.latDeg * Math.PI) / 180));
  const a = tileForGeodetic({ latDeg: Math.min(85, g.latDeg + dLat), lonDeg: g.lonDeg - dLon, heightM: 0 }, z);
  const b = tileForGeodetic({ latDeg: Math.max(-85, g.latDeg - dLat), lonDeg: g.lonDeg + dLon, heightM: 0 }, z);
  const out: TileCoord[] = [];
  for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++) out.push({ z, x, y });
  return out;
}

/**
 * Choose the render tiles for a set of cameras and robots, in the frame of `origin`.
 *
 * Roots are the minZoom tiles within `rangeM + prefetchM` of a camera (or `robotRangeM` of a robot). Then the tile
 * with the highest score, at any zoom, is split into its four children while its score passes its threshold, until
 * no tile passes or the next split would pass `maxTiles`. The score is width over distance, so one budget goes to the
 * nearest ground's finest zoom first and the far ground takes coarser zooms with what remains. A tile split in `previous` stays split until its score falls below `1/hysteresis`, and a
 * root of `previous` stays until it is its range times `hysteresis` away: small motions change nothing.
 *
 * The leaves cover every root completely and never overlap (a quadtree's leaves), so ground drawn from them has no
 * holes and no doubled tiles.
 *
 * `groundM` is the terrain's height over the frame's datum at a tile (the finest loaded ground's, where one is loaded):
 * the cameras' and the robots' heights are on that datum, so the distance to a tile is to its ground, not to the datum.
 */
export function selectTerrainTiles(
  origin: Geodetic,
  cameras: StreamCamera[],
  robots: Enu[],
  previous: TileSelection | null,
  options: Partial<StreamOptions> = {},
  groundM: (t: TileCoord) => number | undefined = () => undefined,
): TileSelection {
  const o: StreamOptions = { ...STREAM_DEFAULTS, ...options };
  const rects = new Map<string, TileRect>();
  const rectOf = (t: TileCoord) => {
    const k = tileKey(t);
    let r = rects.get(k);
    if (!r) rects.set(k, (r = tileRect(t, origin, groundM(t) ?? 0)));
    return r;
  };

  const roots = new Map<string, TileCoord>();
  const consider = (p: Enu, range: number) => {
    for (const t of rootsNear(origin, p, range * o.hysteresis, o.minZoom)) {
      const k = tileKey(t);
      if (roots.has(k)) continue;
      const d = horizontalDistance(p, rectOf(t));
      if (d <= range || (previous?.roots.has(k) && d <= range * o.hysteresis)) roots.set(k, t);
    }
  };
  for (const c of cameras) consider(c.position, o.rangeM + o.prefetchM);
  for (const p of robots) consider(p, o.robotRangeM);

  const score = (t: TileCoord) => {
    const r = rectOf(t);
    let s = 0;
    for (const c of cameras) s = Math.max(s, cameraScore(c, r, o));
    for (const p of robots) s = Math.max(s, robotScore(p, r, o));
    return s;
  };

  // One budget across every zoom, spent where the score is highest: the score is width over distance, so the tiles
  // near a camera reach the finest zoom first and far tiles split with what remains.
  const open = new Map<string, { t: TileCoord; s: number }>();
  const offer = (t: TileCoord) => {
    if (t.z >= o.maxZoom) return;
    const s = score(t);
    if (s > (previous?.refined.has(tileKey(t)) ? 1 / o.hysteresis : 1)) open.set(tileKey(t), { t, s });
  };
  const leaves = new Map<string, TileCoord>();
  for (const [k, t] of roots) (leaves.set(k, t), offer(t));
  const refined = new Set<string>();
  while (open.size && leaves.size + 3 <= o.maxTiles) {
    let best: { t: TileCoord; s: number } | null = null;
    // Ties go to the coarser tile, then the key, so the choice does not depend on the order tiles were offered.
    for (const c of open.values())
      if (!best || c.s > best.s || (c.s === best.s && (c.t.z < best.t.z || (c.t.z === best.t.z && tileKey(c.t) < tileKey(best.t))))) best = c;
    const k = tileKey(best!.t);
    open.delete(k);
    leaves.delete(k);
    refined.add(k);
    for (const child of tileChildren(best!.t)) (leaves.set(tileKey(child), child), offer(child));
  }

  const scores = new Map([...leaves].map(([k, t]) => [k, score(t)]));
  const tiles = [...leaves.values()].sort((a, b) => a.z - b.z || scores.get(tileKey(b))! - scores.get(tileKey(a))!);
  return { tiles, refined, roots: new Set(roots.keys()) };
}

/**
 * The tiles to draw while some of the selection is still loading: each selected tile if it is loaded, else its
 * nearest loaded ancestor, else its loaded descendants. A tile whose ancestor is drawn is not drawn too, so the set
 * never overlaps. Loading the coarse tiles first (the selection's order) is what makes the ancestor fallback cover the
 * ground at once.
 */
export function drawableTiles(selected: TileCoord[], loaded: (key: string) => boolean, loadedKeys: Iterable<string> = []): TileCoord[] {
  const out = new Map<string, TileCoord>();
  const descendants = [...loadedKeys].map(parseTileKey).filter((t): t is TileCoord => !!t);
  for (const t of selected) {
    if (loaded(tileKey(t))) {
      out.set(tileKey(t), t);
      continue;
    }
    let a: TileCoord | null = t;
    while (a && a.z > 0 && !loaded(tileKey(a))) a = tileParent(a);
    if (a && loaded(tileKey(a))) {
      out.set(tileKey(a), a);
      continue;
    }
    for (const d of descendants) if (d.z > t.z && isWithin(d, t)) out.set(tileKey(d), d);
  }
  return [...out.values()].filter((t) => {
    for (let a = t; a.z > 0; ) {
      a = tileParent(a);
      if (out.has(tileKey(a))) return false;
    }
    return true;
  });
}

/** Whether tile `t` lies inside tile `outer` (or is it). */
export function isWithin(t: TileCoord, outer: TileCoord): boolean {
  if (t.z < outer.z) return false;
  const s = 2 ** (t.z - outer.z);
  return Math.floor(t.x / s) === outer.x && Math.floor(t.y / s) === outer.y;
}

/**
 * Points of the ground a camera sees: rays through an n×n grid of its view that meet the plane z = `groundZ` within
 * `rangeM`. Rays that point above the horizon see sky, not ground, and give no point.
 */
export function frustumGroundPoints(c: StreamCamera, rangeM: number, n = 9, groundZ = 0): Enu[] {
  const f = unit(c.forward);
  const right = unit(crossV(f, [0, 0, 1]));
  const up = crossV(right, f);
  const ty = Math.tan(c.fovRad / 2), tx = ty * c.aspect;
  const out: Enu[] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const u = (i / (n - 1)) * 2 - 1, v = (j / (n - 1)) * 2 - 1;
      const d: Enu = [
        f[0] + u * tx * right[0] + v * ty * up[0],
        f[1] + u * tx * right[1] + v * ty * up[1],
        f[2] + u * tx * right[2] + v * ty * up[2],
      ];
      if (d[2] >= 0) continue;
      const s = (groundZ - c.position[2]) / d[2];
      if (s <= 0) continue;
      const p: Enu = [c.position[0] + s * d[0], c.position[1] + s * d[1], groundZ];
      if (Math.hypot(p[0] - c.position[0], p[1] - c.position[1]) <= rangeM) out.push(p);
    }
  return out;
}

function crossV(a: Enu, b: Enu): Enu {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** The ground points that no tile of `tiles` holds (empty: the ground has no hole there). */
export function uncoveredPoints(origin: Geodetic, points: Enu[], tiles: TileCoord[]): Enu[] {
  const keys = new Set(tiles.map(tileKey));
  const zooms = [...new Set(tiles.map((t) => t.z))];
  return points.filter((p) => {
    const g = enuToGeodetic(p, origin);
    return !zooms.some((z) => keys.has(tileKey(tileForGeodetic(g, z))));
  });
}

// ── physics tiles and region frames ───────────────────────────────────────────────────────────────────────────────

/** The zoom physics heightfields are built at: the finest the source publishes (about 4 m a sample at 38°N). */
export const PHYSICS_ZOOM = 15;

/** The tile under `p` at `zoom`, and each neighbour whose footprint comes within `marginM` of it. */
export function tilesNear(p: Geodetic, zoom: number, marginM: number): TileCoord[] {
  const at = tileForGeodetic(p, zoom);
  const here = geodeticToEnu({ ...p, heightM: 0 }, p);
  const out: TileCoord[] = [];
  const n = 2 ** zoom;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      const t = { z: zoom, x: (at.x + dx + n) % n, y: at.y + dy };
      if (t.y < 0 || t.y >= n) continue;
      if (horizontalDistance(here, tileRect(t, p)) <= marginM) out.push(t);
    }
  return out;
}

/** How far from a frame's origin a tile can reach (m): its centre's distance plus its half-diagonal. */
export function tileReachM(origin: Geodetic, t: TileCoord): number {
  const c = geodeticToEnu(tileCentre(t), origin);
  return Math.hypot(c[0], c[1]) + tileExtentM(t);
}

/** Whether a tile can be placed in a frame: it reaches no farther than the frame's extent, where the tilt is in tolerance. */
export function tileFitsFrame(geo: GeoReference, t: TileCoord, toleranceRad = 1e-3): boolean {
  const reach = tileReachM(geo.origin, t);
  return reach <= geo.extentM && tangentPlaneTilt(geo.origin, reach) <= toleranceRad;
}

/** A region: a tile of the region zoom and the local frame its physics is placed in. */
export interface RegionFrame {
  key: string;
  tile: TileCoord;
  geo: GeoReference;
}

export interface RegionOptions {
  physicsZoom: number;
  /** How near a robot a neighbouring physics tile is loaded (m): a robot at a tile's edge stands on both. */
  marginM: number;
  toleranceRad: number;
}

export const REGION_DEFAULTS: Readonly<RegionOptions> = Object.freeze({
  physicsZoom: PHYSICS_ZOOM,
  marginM: 100,
  toleranceRad: 1e-3,
});

/**
 * The extent a region frame claims: the region tile's half-diagonal, plus one physics tile's full diagonal and the
 * margin. A robot anywhere in the region tile then has every physics tile near it inside the frame.
 */
function regionExtentM(region: TileCoord, physicsZoom: number, marginM: number): number {
  const physics = tileForGeodetic(tileCentre(region), physicsZoom);
  return tileExtentM(region) + 2 * tileExtentM(physics) + marginM;
}

/** The coarsest region zoom at `p` whose frame stays inside the tolerance. */
export function regionZoom(p: Geodetic, options: Partial<RegionOptions> = {}): number {
  const o = { ...REGION_DEFAULTS, ...options };
  for (let z = 0; z <= o.physicsZoom; z++) {
    const t = tileForGeodetic(p, z);
    if (tangentPlaneTilt(tileCentre(t), regionExtentM(t, o.physicsZoom, o.marginM)) <= o.toleranceRad) return z;
  }
  throw new Error(`no region zoom up to ${o.physicsZoom} keeps a frame at ${p.latDeg}°, ${p.lonDeg}° within ${o.toleranceRad} rad`);
}

/** The region that holds `p`, with its frame: origin at the region tile's centre, ENU, the terrain's orthometric heights. */
export function regionFrameAt(p: Geodetic, options: Partial<RegionOptions> = {}): RegionFrame {
  const o = { ...REGION_DEFAULTS, ...options };
  const tile = tileForGeodetic(p, regionZoom(p, o));
  return {
    key: tileKey(tile),
    tile,
    geo: {
      datum: "WGS84",
      origin: tileCentre(tile),
      frame: "ENU",
      heightDatum: "orthometric",
      extentM: regionExtentM(tile, o.physicsZoom, o.marginM),
    },
  };
}

/**
 * The frame a robot at `p` simulates in. It keeps `current` while every physics tile near it fits that frame, and
 * moves to the region that holds it only when one does not. The frame's margin is the hysteresis: a robot that
 * crosses a region's edge and comes back does not change frames twice.
 */
export function frameHandoff(
  current: RegionFrame | null,
  p: Geodetic,
  options: Partial<RegionOptions> = {},
): { frame: RegionFrame; changed: boolean } {
  const o = { ...REGION_DEFAULTS, ...options };
  if (current && tilesNear(p, o.physicsZoom, o.marginM).every((t) => tileFitsFrame(current.geo, t, o.toleranceRad)))
    return { frame: current, changed: false };
  const frame = regionFrameAt(p, o);
  return { frame, changed: frame.key !== current?.key };
}

/**
 * The frame a world placed at `p` gets: ENU at `p`, the terrain's orthometric heights, and the widest extent whose
 * tilt stays inside the tolerance (about 6.4 km at 1 mrad). What a person's "stand the world here" writes.
 */
export function frameAt(p: Geodetic, toleranceRad = 1e-3): GeoReference {
  const origin = { latDeg: p.latDeg, lonDeg: p.lonDeg, heightM: 0 };
  let lo = 0, hi = 50_000;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (tangentPlaneTilt(origin, mid) <= toleranceRad) lo = mid;
    else hi = mid;
  }
  return { datum: "WGS84", origin, frame: "ENU", heightDatum: "orthometric", extentM: Math.floor(lo) };
}

/** A position in one frame (ENU, m) as the same place in another frame. Exact: it goes through ECEF, not a 2D shift. */
export function reframe(p: Enu, from: Geodetic, to: Geodetic): Enu {
  return ecefToEnu(enuToEcef(p, from), to);
}
