// A TREES TILE, END TO END — what the api worker's door and the local host's door both make for
// `GET /matrix/ground/trees/<z>/<x>/<y>` (docs/worlds-and-runs.md § the Matrix's photoreal ground, § trees outside 3DEP).
//
// The same function runs in both, so a signed-out host and the platform answer alike: the OSM buildings over the tile
// and the bridges' decks of its features tile (./bridges.ts) are the mask a roof or a deck is not a tree under; the OSM
// features and the 3DEP heights over it are what explains a top that is no tree (water under it, a mast, a power line, a bridge); `treesForTile` reads the newest 3DEP LiDAR survey with
// points there, else Meta and WRI's canopy height model, else OSM's woods. Each source's files come through the caller's
// door (`file`), so each is cached and held to its daily budget there. Only the canopy height model is read by range
// request (`fetch`), counted by `takeChm`.

import { DEP3_SOURCE, OSM_BUILDINGS_SOURCE, OSM_FEATURES_SOURCE, OSM_LANDCOVER_SOURCE, TREES_SOURCE, USGS_LIDAR_SOURCE, dep3Covers, dep3Heights, tileLonLatBounds, type GroundSource } from "./ground-sources.js";
import { LidarUnavailable, treesForTile, type LidarIo, type TreesTile } from "./canopy.js";
import { canopyHeightFallback, chmFetchIo, type ChmDateStore } from "./canopy-height.js";
import type { LandCoverElement } from "./land-cover.js";
import { landCoverFallback } from "./land-cover.js";
import { mappedTreesSource } from "./mapped-trees.js";
import { osmBuildings, pointInRing } from "./buildings.js";
import { explainTop, osmFeatures, waterLevel, waterMask } from "./water.js";
import { deckMask } from "./bridges.js";
import { readFloatTiff } from "./tiff.js";

/** A file of a ground source through the caller's door. A failure throws an Error with the upstream's `upstream` status where it answered. */
export type GroundFileReader = (source: GroundSource, key: string) => Promise<ArrayBuffer | Uint8Array>;

export interface TreesContext {
  file: GroundFileReader;
  /** The LAZ decoder (laz-perf; the caller loads it). */
  decode: LidarIo["decode"];
  fetch: typeof fetch;
  /** One request of the canopy height budget: false when today's is spent. */
  takeChm: () => boolean | Promise<boolean>;
  /** Where the canopy model's date grids are kept (`ChmDateStore`): without one, each tile reads its file's metadata. */
  chmDates?: ChmDateStore;
  userAgent: string;
  /** The UTC day, the date of land-cover trees. */
  day: string;
}

const text = (b: ArrayBuffer | Uint8Array) => new TextDecoder().decode(b);

/** The LiDAR's files through a door; a file the bucket lacks (404, or 403 on a key it does not list) is `LidarUnavailable`: no data. */
export function lidarIoOf(file: GroundFileReader, decode: LidarIo["decode"]): LidarIo {
  const read = (dataset: string, f: string) =>
    file(USGS_LIDAR_SOURCE, `${dataset}/${f}`).catch((e: { upstream?: number; message: string }) => {
      throw e.upstream === 404 || e.upstream === 403 ? new LidarUnavailable(e.message) : e;
    });
  return {
    json: async (dataset, f) => JSON.parse(text(await read(dataset, f))),
    laz: async (dataset, f) => new Uint8Array(await read(dataset, f)),
    decode,
  };
}

/** What the door stores and serves for a trees tile. */
export type TreesBody = TreesTile & { source: string; attribution: string; buildingsMasked: boolean; mappedRead: boolean; waterMasked: boolean; structuresMasked: boolean };

export async function deriveTreesTile(ctx: TreesContext, key: string): Promise<TreesBody> {
  const [z, x, y] = key.split("/").map(Number) as [number, number, number];
  const buildings = await ctx.file(OSM_BUILDINGS_SOURCE, key).then((b) => osmBuildings(JSON.parse(text(b)))).catch(() => null);
  // The water and the structures: without them a mast in a marina reads as a tree, and the tile says so.
  const features = await ctx.file(OSM_FEATURES_SOURCE, key).then((b) => osmFeatures(JSON.parse(text(b)))).catch(() => null);
  // 3DEP's heights only where it has data: elsewhere it answers a tile of zeros, which the water mask read as ground at
  // sea level, all of it under the water's level (a trees tile at Le Mose, Piacenza dropped every top as water, 2026-11-07).
  const heights = dep3Covers({ z, x, y })
    ? await ctx
        .file(DEP3_SOURCE, key)
        .then((b) => ({ data: dep3Heights(readFloatTiff(b instanceof Uint8Array ? (b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) : b)), px: 257, edge: true, source: DEP3_SOURCE.id }))
        .catch(() => undefined)
    : undefined;
  const [w, s, e, n] = tileLonLatBounds({ z, x, y });
  const mask = features ? waterMask(features, { z, x, y }, { n: 256, heights, levelM: waterLevel((s + n) / 2, (w + e) / 2).heightM }) : null;
  // Each footprint with its box: a cell is tested against a ring only inside the ring's box.
  const footprints = (buildings ?? []).map((b) => {
    const lats = b.outline.map((p) => p[0]), lons = b.outline.map((p) => p[1]);
    return { ring: b.outline, s: Math.min(...lats), n: Math.max(...lats), w: Math.min(...lons), e: Math.max(...lons) };
  });
  // A bridge's deck is no crown: its returns are masked as a roof's are (./bridges.ts).
  const onDeck = deckMask(features?.decks ?? []);
  const excluded = (lat: number, lon: number) => onDeck(lat, lon) || footprints.some((f) => lat >= f.s && lat <= f.n && lon >= f.w && lon <= f.e && pointInRing([lat, lon], f.ring));
  // Where no survey has points: the canopy height model (a failed read throws: a tile is never stored for a network
  // error), then OSM's land cover (a read that fails throws too).
  // The land cover tile is read once for the wood fallback and for the mapped trees (single trees, rows, scrub), which
  // every tile gets. A tile whose land cover could not be read is a tile without the mapped trees, and says so
  // (`mappedRead`); a wood fallback that needs it throws, so a degraded tile is never stored as the answer.
  let landCover: Promise<{ elements?: LandCoverElement[] }> | undefined;
  const readLandCover = () => (landCover ??= ctx.file(OSM_LANDCOVER_SOURCE, key).then((b) => JSON.parse(text(b))));
  let mappedRead = true;
  const fallbacks = [
    canopyHeightFallback(chmFetchIo(ctx.fetch, ctx.takeChm, ctx.userAgent, undefined, ctx.chmDates)),
    landCoverFallback(readLandCover, ctx.day),
  ];
  const mapped = mappedTreesSource(() => readLandCover().catch(() => { mappedRead = false; return null; }), ctx.day);
  const tile = await treesForTile(lidarIoOf(ctx.file, ctx.decode), { z, x, y }, { excluded, explain: explainTop(features, mask), fallbacks, mapped });
  return {
    ...tile,
    source: TREES_SOURCE.id,
    attribution: [...new Set([tile.provenance?.attribution ?? TREES_SOURCE.attribution, tile.mapped?.provenance.attribution].filter(Boolean))].join("; "),
    // Without the land cover, OSM's single trees, rows and scrub are not in the tile.
    mappedRead,
    // Without the buildings, a roof may be read as a tree: the tile says so rather than hiding it.
    buildingsMasked: buildings !== null,
    // Without the features, a top over the bay or by a mast is judged by its returns alone.
    waterMasked: mask !== null,
    structuresMasked: features !== null,
  };
}
