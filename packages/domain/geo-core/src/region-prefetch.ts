// THE REGION AHEAD OF A FLIGHT — which ground tiles to fetch before the camera arrives (docs/worlds-and-runs.md § the
// Matrix's region prefetch).
//
// A flight is a path of timed positions (a recorded track, an aircraft's plan, a scripted camera). The prefetch runs the
// viewer's own selection (`selectTerrainTiles`) at the camera's predicted place for each step of the next `lookaheadS`
// seconds and names every tile (with its ancestors, which load first) that is not held yet, in the order the camera
// will need them. It is bounded three ways: at most `maxPerPlan` tiles a plan, at most `sourceShare` of each source's
// daily limit a day (its elevation and its imagery both count), and none for a tile whose source is already spent.
//
// Pure: no DOM, no network, no clock. The viewer (terrainLayer.ts) fetches what the plan names through the same doors as
// any tile, and the door's own daily budget still refuses what is spent.

import { geodeticToEnu, type Enu, type Geodetic } from "./geodesy.js";
import { BUILDINGS_AHEAD_M, BUILDINGS_ROUND_M, BUILDINGS_SOURCE, BUILDINGS_ZOOM, DAILY_LIMITS, DEP3_FROM_ZOOM, DEP3_SOURCE, OSM_FEATURES_SOURCE, dep3Covers, imageryFramesSource, imagerySourceForTile, tileLonLatBounds, type GroundSource } from "./ground-sources.js";
import { waterFeaturesTile } from "./water.js";
import {
  STREAM_DEFAULTS,
  TERRARIUM_SOURCE,
  selectTerrainTiles,
  tileCentre,
  tileKey,
  tileParent,
  type StreamCamera,
  type StreamOptions,
  type TileSelection,
} from "./terrain-stream.js";
import { tileForGeodetic, type TileCoord } from "./terrain.js";

/** One timed place on a flight: seconds on the flight's clock, and ENU metres in the world's frame. */
export interface FlightSample {
  tS: number;
  position: Enu;
  /** Where the camera looks at this sample (unit ENU), when that is not along its travel (a chase or an orbit view). */
  forward?: Enu;
}

/** Samples in time order; the camera looks along its direction of travel (a stop keeps the last heading). */
export type FlightPath = readonly FlightSample[];

export interface PrefetchOptions {
  /** How far ahead of `nowS` the plan looks (s). */
  lookaheadS: number;
  /** The step between predicted cameras (s). */
  stepS: number;
  /** The most tiles one plan names. */
  maxPerPlan: number;
  /** The share of a source's daily limit prefetch may use in a day (0 to 1). */
  sourceShare: number;
  fovRad: number;
  aspect: number;
  /** The selection's options: the viewer's, so the plan names the tiles the viewer will ask. */
  stream: Partial<StreamOptions>;
}

export const PREFETCH_DEFAULTS: Readonly<PrefetchOptions> = Object.freeze({
  lookaheadS: 40,
  stepS: 2,
  maxPerPlan: 24,
  sourceShare: 0.05,
  fovRad: (60 * Math.PI) / 180,
  aspect: 16 / 9,
  stream: Object.freeze({ maxZoom: 17, maxTiles: 224 }),
});

export interface PrefetchRequest {
  tile: TileCoord;
  key: string;
  /** The flight second at which the camera's selection first holds this tile (or a descendant of it). */
  needByS: number;
  /** The sources this tile asks of: its elevation and its imagery. */
  sources: string[];
}

export interface PrefetchPlan {
  /** In the order to fetch: soonest needed first, a parent before its child. */
  requests: PrefetchRequest[];
  /** Tiles the plan left out, by the reason. */
  left: { overPlan: number; sourceSpent: number };
}

/** The camera at flight second `tS`: linear between samples, held at the ends, looking along the travel (or the sample's stated `forward`). */
export function flightCamera(path: FlightPath, tS: number, o: Pick<PrefetchOptions, "fovRad" | "aspect"> = PREFETCH_DEFAULTS): StreamCamera {
  if (!path.length) throw new Error("a flight has no samples");
  let i = 0;
  while (i < path.length - 2 && path[i + 1]!.tS <= tS) i++;
  const a = path[i]!, b = path[Math.min(i + 1, path.length - 1)]!;
  const f = b.tS > a.tS ? Math.min(1, Math.max(0, (tS - a.tS) / (b.tS - a.tS))) : 0;
  const position: Enu = [
    a.position[0] + (b.position[0] - a.position[0]) * f,
    a.position[1] + (b.position[1] - a.position[1]) * f,
    a.position[2] + (b.position[2] - a.position[2]) * f,
  ];
  let d = [b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]] as const;
  let n = Math.hypot(d[0], d[1], d[2]);
  if (n < 1e-9 && i > 0) {
    const p = path[i - 1]!;
    d = [a.position[0] - p.position[0], a.position[1] - p.position[1], a.position[2] - p.position[2]];
    n = Math.hypot(d[0], d[1], d[2]);
  }
  const forward: Enu = a.forward ?? (n < 1e-9 ? [0, 1, 0] : [d[0] / n, d[1] / n, d[2] / n]);
  return { position, forward, fovRad: o.fovRad, aspect: o.aspect };
}

/** The sources a tile asks of: 3DEP from zoom 16 where it covers the tile, else terrarium, and the imagery source of its place. */
export function tileSources(t: TileCoord): string[] {
  return [t.z >= DEP3_FROM_ZOOM && dep3Covers(t) ? DEP3_SOURCE.id : TERRARIUM_SOURCE.id, imagerySourceForTile(t).id];
}

/**
 * The tiles to fetch for the next `lookaheadS` seconds of a flight at `nowS`.
 * `have(key)` says a tile is held or on its way; `spent(source)` is how many requests of the source today's prefetch
 * has already made (the caller counts what it fetched).
 */
export function planPrefetch(input: {
  origin: Geodetic;
  path: FlightPath;
  nowS: number;
  have: (key: string) => boolean;
  spent: (source: string) => number;
  options?: Partial<PrefetchOptions>;
}): PrefetchPlan {
  const o: PrefetchOptions = { ...PREFETCH_DEFAULTS, ...input.options };
  const minZoom = o.stream.minZoom ?? STREAM_DEFAULTS.minZoom;
  const need = new Map<string, PrefetchRequest>();
  let previous: TileSelection | null = null;
  for (let t = input.nowS + o.stepS; t <= input.nowS + o.lookaheadS + 1e-9; t += o.stepS) {
    const cam = flightCamera(input.path, t, o);
    previous = selectTerrainTiles(input.origin, [cam], [], previous, { ...STREAM_DEFAULTS, ...o.stream });
    for (const leaf of previous.tiles)
      for (let a = leaf; a.z >= minZoom; a = tileParent(a)) {
        const key = tileKey(a);
        if (need.has(key) || input.have(key)) continue;
        need.set(key, { tile: a, key, needByS: t, sources: tileSources(a) });
      }
  }
  // A parent is needed no later than its child (the child's walk reached it first), so sorting by time then zoom puts
  // every parent before its children.
  const all = [...need.values()].sort((a, b) => a.needByS - b.needByS || a.tile.z - b.tile.z || (a.key < b.key ? -1 : 1));
  const taken = new Map<string, number>();
  const named = new Set<string>();
  const left = { overPlan: 0, sourceSpent: 0 };
  const requests: PrefetchRequest[] = [];
  for (const r of all) {
    // A tile whose parent was left out is left out too, so no fine tile waits on a coarse one that never comes.
    const parent = r.tile.z > minZoom ? tileKey(tileParent(r.tile)) : null;
    if (parent && !input.have(parent) && !named.has(parent)) { left.overPlan++; continue; }
    if (requests.length >= o.maxPerPlan) { left.overPlan++; continue; }
    const spentOut = r.sources.some((s) => {
      const limit = DAILY_LIMITS[s];
      if (limit === undefined || !Number.isFinite(limit)) return false;
      return input.spent(s) + (taken.get(s) ?? 0) + 1 > Math.floor(limit * o.sourceShare);
    });
    if (spentOut) { left.sourceSpent++; continue; }
    for (const s of r.sources) taken.set(s, (taken.get(s) ?? 0) + 1);
    named.add(r.key);
    requests.push(r);
  }
  return { requests, left };
}

// ── the platform's prefetch: the orthophotos around a camera or along a track ──────────────────────────────────

/** A place to look from: a camera, or one point of a track. Its height is over the frame's datum (sea level). */
export interface PrefetchPlace {
  latDeg: number;
  lonDeg: number;
  heightM: number;
  /** Where it looks (degrees clockwise from north). Without one, a lone camera looks all around (four views). */
  headingDeg?: number;
}

/** One file the prefetch asks of a door: an imagery tile or its catalog entry. */
export interface PrefetchFile {
  source: GroundSource;
  key: string;
}

/** The most places one prefetch reads, and the most files it names (a Worker request holds about a thousand subrequests). */
export const PREFETCH_PLACES = 24;
export const PREFETCH_FILES = 400;
/**
 * The building tiles a prefetch names: those a viewer at each place draws (geo-core's `BUILDINGS_ROUND_M` round it and
 * `BUILDINGS_AHEAD_M` ahead of it, the 3D viewer's own reach), at most this many, nearest the first places first. A ride
 * over Victoria Harbour draws about 220 (2026-11-07); a ride's path of places names more, its first minutes first.
 */
export const PREFETCH_BUILDING_TILES = 400;
/**
 * The building tiles a door fills at once, beside the photos. A cold tile of Hong Kong takes the platform 1.2 to 2.1 s,
 * most of it waiting on its sources (our extract, Overture's, the Lands Department's blocks), so 4 at a time filled a
 * ride's 220 tiles in about 90 s.
 */
export const PREFETCH_BUILDING_POOL = 8;
/**
 * The features tiles a prefetch names (water and structures, `waterFeaturesTile` of each tile the view selects), nearest
 * the places first. The viewer asks them one at a time and lets each go after 30 s; a zoom-10 tile is 5 MB and one not
 * in our extract asks Overpass. A Golden Gate ship ride's view reads about 30.
 */
export const PREFETCH_FEATURE_TILES = 96;
/** Features tiles a door reads at once: two, as the public Overpass instances give one address two slots. */
export const PREFETCH_FEATURES_POOL = 2;
/** Half the angle round a place's heading that its view ahead takes in (a 60° view, and the viewer's 15° margin). */
const AHEAD_HALF_RAD = (45 * Math.PI) / 180;
/** The ground within this of the eye is in a looking-down view, and a tile not in the cone goes after those that are. */
const UNDER_EYE_M = 300;
const OUT_OF_VIEW_M = 100_000;

/**
 * The imagery files a viewer at these places will ask for: the viewer's own selection (`selectTerrainTiles`, with its
 * zoom and tile budget) at each place, every leaf and its ancestors, and for each tile its place's imagery source and
 * that source's catalog entry. Coarse tiles come first (the viewer draws a parent before its children), at most
 * `maxFiles`. A track's points look along the track unless they state a heading. The features tiles those tiles' water
 * reads (`features`) come nearest the places first (the finest first where several hold a place), those of the first
 * places before the later ones'.
 */
export function prefetchAround(places: readonly PrefetchPlace[], maxFiles = PREFETCH_FILES): { files: PrefetchFile[]; buildings: PrefetchFile[]; features: PrefetchFile[]; tiles: number; left: number } {
  const at = places.slice(0, PREFETCH_PLACES);
  if (!at.length) return { files: [], buildings: [], features: [], tiles: 0, left: 0 };
  const origin: Geodetic = { latDeg: at[0]!.latDeg, lonDeg: at[0]!.lonDeg, heightM: 0 };
  const enu = at.map((p): Enu => {
    const e = geodeticToEnu({ latDeg: p.latDeg, lonDeg: p.lonDeg, heightM: 0 }, origin);
    return [e[0], e[1], p.heightM];
  });
  const tiles = new Map<string, TileCoord>();
  const minZoom = STREAM_DEFAULTS.minZoom;
  // A building tile's rank: its distance from the nearest place that draws it, the later places 250 m a place behind.
  const buildings = new Map<string, { t: TileCoord; rank: number }>();
  // A features tile's rank: the distance from a place to its nearest point, the later places 250 m a place behind.
  const features = new Map<string, { t: TileCoord; rank: number }>();
  const featureRank = (t: TileCoord, i: number) => {
    const [w, s, e, n] = tileLonLatBounds(t);
    const p = at[i]!;
    const c = geodeticToEnu({ latDeg: Math.min(n, Math.max(s, p.latDeg)), lonDeg: Math.min(e, Math.max(w, p.lonDeg)), heightM: 0 }, origin);
    return Math.hypot(c[0] - enu[i]![0], c[1] - enu[i]![1]) + 250 * i;
  };
  const reach = BUILDINGS_AHEAD_M;
  enu.forEach((position, i) => {
    const stated = at[i]!.headingDeg;
    // Along the track: towards the next point, and from the one before at its end.
    const [a, b] = i < enu.length - 1 ? [position, enu[i + 1]!] : [enu[i - 1] ?? position, position];
    const travel = enu.length > 1 && Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6 ? Math.atan2(b[0] - a[0], b[1] - a[1]) : null;
    const headings = stated !== undefined ? [(stated * Math.PI) / 180] : travel !== null ? [travel] : [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
    const here = tileForGeodetic({ latDeg: at[i]!.latDeg, lonDeg: at[i]!.lonDeg, heightM: 0 }, BUILDINGS_ZOOM);
    const span = Math.ceil(reach / ((40_075_016 * Math.cos((at[i]!.latDeg * Math.PI) / 180)) / 2 ** BUILDINGS_ZOOM));
    for (let x = here.x - span; x <= here.x + span; x++)
      for (let y = here.y - span; y <= here.y + span; y++) {
        const t: TileCoord = { z: BUILDINGS_ZOOM, x, y };
        const c = geodeticToEnu(tileCentre(t), origin);
        const dx = c[0] - position[0], dy = c[1] - position[1];
        const d = Math.hypot(dx, dy);
        const inCone = headings.length < 4 && headings.some((h) => Math.abs(((Math.atan2(dx, dy) - h + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) <= AHEAD_HALF_RAD);
        if (d > BUILDINGS_ROUND_M && !(inCone && d <= reach)) continue;
        // The tiles the camera sees stand first: in the view's cone, or under it (a camera sees the ground at its feet
        // at a pitch), before those round it that it does not see, as the viewer asks them (photorealGround `OUT_OF_VIEW_M`).
        const seen = headings.length === 4 || inCone || d <= UNDER_EYE_M;
        const rank = d + 250 * i + (seen ? 0 : OUT_OF_VIEW_M);
        const had = buildings.get(tileKey(t));
        if (!had || had.rank > rank) buildings.set(tileKey(t), { t, rank });
      }
    for (const h of headings) {
      // A little down from level, as a chase camera looks.
      const pitch = -0.2;
      const forward: Enu = [Math.sin(h) * Math.cos(pitch), Math.cos(h) * Math.cos(pitch), Math.sin(pitch)];
      const camera: StreamCamera = { position, forward, fovRad: PREFETCH_DEFAULTS.fovRad, aspect: PREFETCH_DEFAULTS.aspect };
      const sel = selectTerrainTiles(origin, [camera], [], null, { ...STREAM_DEFAULTS, ...PREFETCH_DEFAULTS.stream });
      for (const leaf of sel.tiles)
        for (let t = leaf; t.z >= minZoom; t = tileParent(t)) {
          tiles.set(tileKey(t), t);
          const ft = waterFeaturesTile(t);
          const fk = tileKey(ft);
          const had = features.get(fk);
          if (had && had.rank <= 250 * i) continue;
          const rank = featureRank(ft, i);
          if (!had || had.rank > rank) features.set(fk, { t: ft, rank });
        }
    }
  });
  const files: PrefetchFile[] = [];
  for (const t of [...tiles.values()].sort((p, q) => p.z - q.z || p.x - q.x || p.y - q.y)) {
    const source = imagerySourceForTile(t);
    const frames = imageryFramesSource(source);
    if (frames) files.push({ source: frames, key: tileKey(t) });
    files.push({ source, key: tileKey(t) });
  }
  const nearest = [...buildings.values()].sort((p, q) => p.rank - q.rank).slice(0, PREFETCH_BUILDING_TILES);
  return {
    files: files.slice(0, maxFiles),
    buildings: nearest.map(({ t }) => ({ source: BUILDINGS_SOURCE, key: tileKey(t) })),
    features: [...features.values()].sort((p, q) => p.rank - q.rank || q.t.z - p.t.z).slice(0, PREFETCH_FEATURE_TILES).map(({ t }) => ({ source: OSM_FEATURES_SOURCE, key: tileKey(t) })),
    tiles: tiles.size,
    left: Math.max(0, files.length - maxFiles),
  };
}

/** A prefetch request's places, checked (`{ at: [{ latDeg, lonDeg, heightM, headingDeg? }] }`), or why it is not one. */
export function prefetchPlaces(body: unknown): PrefetchPlace[] | string {
  const at = (body as { at?: unknown } | null)?.at;
  if (!Array.isArray(at) || at.length === 0) return "at: one or more places { latDeg, lonDeg, heightM, headingDeg? }";
  if (at.length > PREFETCH_PLACES) return `at: at most ${PREFETCH_PLACES} places`;
  const out: PrefetchPlace[] = [];
  for (const p of at as Record<string, unknown>[]) {
    const { latDeg, lonDeg, heightM, headingDeg } = p ?? {};
    if (typeof latDeg !== "number" || typeof lonDeg !== "number" || typeof heightM !== "number" || !(Math.abs(latDeg) <= 85 && Math.abs(lonDeg) <= 180 && heightM >= -500 && heightM <= 100_000))
      return "each place: latDeg in [-85, 85], lonDeg in [-180, 180], heightM in [-500, 100000]";
    if (headingDeg !== undefined && (typeof headingDeg !== "number" || !Number.isFinite(headingDeg))) return "headingDeg: a number of degrees";
    out.push({ latDeg, lonDeg, heightM, ...(headingDeg !== undefined ? { headingDeg } : {}) });
  }
  return out;
}

/**
 * Fetch the files `n` at a time through a door's `get` (cache, else upstream), counting how each answered. With `until`
 * (a time on `clock`), no file starts after it: those are `notStarted`, and the next prefetch names them again.
 */
export async function runPrefetch(
  files: readonly PrefetchFile[],
  get: (f: PrefetchFile) => Promise<{ ok: boolean; cache?: string }>,
  n = 6,
  until = Infinity,
  clock: () => number = Date.now,
): Promise<{ files: number; cached: number; fetched: number; failed: number; notStarted: number }> {
  const counts = { files: files.length, cached: 0, fetched: 0, failed: 0, notStarted: 0 };
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, files.length) }, async () => {
      while (i < files.length && clock() < until) {
        const got = await get(files[i++]!).catch((): { ok: boolean; cache?: string } => ({ ok: false }));
        if (!got.ok) counts.failed++;
        else if (got.cache === "MISS") counts.fetched++;
        else counts.cached++;
      }
    }),
  );
  counts.notStarted = files.length - i;
  return counts;
}
