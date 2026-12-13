/**
 * THE STREAMED GROUND of a georeferenced 3D document (docs/worlds-and-runs.md § the Matrix's ground, § the Matrix's
 * photoreal ground): the elevation tiles around the camera, each draped with its orthophoto, drawn under everything the
 * document holds. Which tiles is `selectTerrainTiles` (@commandagi/geo-core/terrain-stream, pure and tested there),
 * here down to zoom 17 near the camera.
 *
 * Elevation: zoom 10 to 15 from AWS Terrain Tiles, its terrarium PNG coded in decimetres by the door (`terrarium-dm`,
 * geo-core heights-code: 0.4 of the PNG's bytes, each height within 5 cm of it); zoom 16 and 17 from USGS 3DEP (the 1 m DEM where it
 * exists), its float32 TIFF coded in centimetres by the door (`3dep-cm`, geo-core heights-code), where 3DEP covers the tile (geo-core `dep3Covers`), else the zoom-15 terrarium tile cut to it. Imagery: USDA NAIP where it flies, a national programme where one is open, else EOX
 * Sentinel-2 cloudless 2016 (10 m), one photo per tile extent (512 px a side, 0.47 m a pixel at zoom 17), each carrying
 * its source and date. A drawn tile wears the photo whose pixels are about one screen pixel each and no finer than its
 * source's own (geo-core ground-photos.ts), and until that photo comes, the finest photo of an ancestor already held, cut
 * to its extent: the ground is never bare while a coarser photo is held. All from this page's origin, through one door (`/platform/v1/matrix/
 * ground/…`: the local host's cache, or the api worker's). A tile no photo of which, nor of any ancestor, has come is drawn grey, never with made-up colour; a zoom-16 or 17 tile whose 3DEP heights fail is not drawn,
 * and its zoom-15 ancestor stands in.
 *
 * Each tile is a grid placed by the real geodetic → ENU transform. It is a picture of the ground, not collider geometry:
 * the document's own heightfield bodies are what a simulation collides with. Tiles load coarse first, at most
 * the page's share at once (`pageFetchLimits`: six over HTTP/1.1, sixteen over HTTP/2 or 3); a tile still loading is drawn
 * as its nearest loaded ancestor, so the ground has no hole while it refines. The layer writes what it does on the host element as `data-terrain` (JSON), which a journey reads.
 *
 * Water (docs/worlds-and-runs.md § water): each drawn tile's water mask (geo-core water.ts: OSM's coastline and water
 * areas, cut by its piers, checked against the 3DEP shoreline) is OBSERVED; under it the tile is drawn at NOAA's mean sea
 * level and shaded as water: the orthophoto (and the sun glint baked into it) is replaced by the bay's own colour, and
 * the surface reflects the sky by Fresnel's law (the physical material's IOR 1.333) with the slopes of the wind's sea
 * (Cox–Munk at the document's `environment.bulkFlowMps`, the weather stream's): the waves a pixel can show are drawn
 * from the wind's spectrum, the rest is the microfacet roughness (`WAVES_GLSL`). The waves are SYNTHETIC.
 */
import * as THREE from "three";
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import { geodeticToEnu } from "@commandagi/geo-core/geodesy";
import { drawnHeightAt, tileForGeodetic, tileNorthWest, tileSampleAt, type TileCoord } from "@commandagi/geo-core/terrain";
import {
  DEP3_CM_SOURCE,
  DEP3_SOURCE,
  EOX_SOURCE,
  GROUND_SOURCES,
  OSM_WATER_SOURCE,
  TERRARIUM_DM_SOURCE,
  groundDoorPath,
  imageryDates,
  imageryFallback,
  DEP3_FROM_ZOOM,
  bathymetryCovers,
  dep3Covers,
  imageryFrame,
  imageryFramesSource,
  imageryProvenance,
  imagerySourceForTile,
  isNaip,
  tileLonLatBounds,
  type GroundProvenance,
  type GroundSource,
  type ImageryDates,
} from "@commandagi/geo-core/ground-sources";
import { KD_RGB, MUD_SRGB, breakingDepthM, waveHeightM } from "@commandagi/geo-core/water-surface";
import { tideStationIdAt, type TidePoint } from "@commandagi/geo-core/tide";
import { TIDE_WAIT_MS, fetchTide, type TideAnswer } from "./waterSources";
import { DEPTH_CAP_M, GRID, gridSample, type BedGrid } from "./waterJob";
import { WaterOffThread } from "./waterOffThread";
import { FLOOR_UNDER_M, seaFloorMask } from "@commandagi/geo-core/water";
import { maskCells, waterBodyColour, waterFeaturesTile, waterLevel, waterRoughness, waveProvenance, type WaterMask } from "@commandagi/geo-core/water";
import { decodeHeights } from "@commandagi/geo-core/heights-code";
import { PREFETCH_DEFAULTS, flightCamera, planPrefetch, type FlightPath, type PrefetchOptions } from "@commandagi/geo-core/region-prefetch";
import {
  STREAM_DEFAULTS,
  TERRARIUM_SOURCE,
  drawableTiles,
  frustumGroundPoints,
  selectTerrainTiles,
  tileCentre,
  tileKey,
  uncoveredPoints,
  type StreamCamera,
  type TileSelection,
} from "@commandagi/geo-core/terrain-stream";
import { ancestorAt, photoTileFor, photoUv, tileScreenPx } from "@commandagi/geo-core/ground-photos";
import { groundFetch, groundFetchLimits, groundLanes, groundPhoto, type FetchLimits } from "./groundConnections";
import { PHOTO_ALBEDO_GLSL } from "./groundMeter";
import { CORNERS, SIDES, cornerGains, seamGains, type Corner, type SeamTile, type Side } from "./groundSeams";
import { BAND_MM, type GroundContact } from "./groundContact";

/** Fetches of height tiles a walker's ground may have in flight past the view's own limit: its tiles go first. */
const WALKER_SLOTS = 4;
/** The finest zoom drawn: 3DEP's 1 m DEM and NAIP's 0.6 m imagery both reach it. */
export const VIEW_MAX_ZOOM = 17;

// With the buildings' and trees' 2 (./photorealGround), three slow requests at most: half of the page's six connections
// stay free for the ground when the camera moves on. With five, a leg of browser_matrix_ground waited 120 s for its
// ground while Overpass took 40 s to refuse each building tile (2026-11-03).
const MAX_WATER_INFLIGHT = 1;
/** A tile whose water is not known yet is drawn no lower than this (m): the sea's mean level on the terrain's datum. */
const UNKNOWN_WATER_FLOOR_M = 0;
/**
 * A features tile that did not come is asked again after 30, 60 and 120 s, and given up after `FEATURES_TRIES` asks
 * (its tiles keep their provisional water). Overpass refused Hong Kong's harbour tile (13/6693/3575) on all three
 * instances once (502, a 90 s timeout, 504) and answered the next ask: held as failed, the harbour stayed dry for the
 * rest of the ride (2026-11-07).
 */
const FEATURES_RETRY_MS = 30_000;
const FEATURES_TRIES = 4;
/**
 * An ask is let go after this long, and counts as one that did not come. The water lane is one request at a time:
 * a far open-sea tile outside our extract (10/836/448, south of Hong Kong) held it 190 s while Overpass answered, and
 * 189 nearer tiles waited for theirs (2026-11-07). The door goes on and keeps the answer, so the next ask finds it.
 */
const FEATURES_WAIT_MS = 30_000;
/**
 * What the page's thread does of the water in a selection: draws the tiles the water worker has finished (a mesh and a
 * texture each), and cuts the provisional masks of the sea floor, `WET_PER_SELECT` of them and no more than `WET_MS`
 * ms once one is done. The mask over Hong Kong's coastline (its islands, piers and seawalls) tests 65,536 cells against
 * thousands of segments, hundreds of milliseconds, and the parse of an OSM answer and CUDEM's blocks took as long: on
 * the page's thread they held the canvas and a save (2026-11-07). They are the worker's now (./waterJob.ts).
 */
const WET_PER_SELECT = 4;
const WET_MS = 6;
/** Tiles with the worker at once: the worker is one thread, and a tile waits at the page (with its provisional water) for its turn. */
const WET_INFLIGHT = 3;
const MAX_KEPT = 320;
/** Photos kept (a 512 px photo with its mipmaps is about 1.4 MB of the GPU's memory). */
const MAX_PHOTOS = 320;
/** A tile with no photo held asks first for the ancestor this many zooms above the one it wants, so it is dressed soon. */
const FIRST_PHOTO_ZOOMS_UP = 3;
/**
 * No photo coarser than this is asked: the coarsest imagery served (EOX's Sentinel-2, geo-core `ground-sources`) starts
 * here, and a zoom-7 ask was refused 400, so the zoom-10 tiles of a flight's arrival stayed grey (2026-11-26).
 */
const FIRST_PHOTO_MIN_ZOOM = 8;
/** Selected tiles this coarse ask their first photo before their heights come (the far ground and a flight's arrival). */
const FIRST_PHOTO_EARLY_MAX_ZOOM = 12;
const SELECT_EVERY_MS = 200;
/**
 * After a height tile lands, the next selection comes this soon: its slot is free and the tiles waiting for one start then.
 * At 200 ms a slot that a tile from the PoP's cache freed in 60 ms stood empty for the rest of the period (2026-11-13).
 */
const SELECT_SOON_MS = 48;
/** The plan of a flight's region is made this often, and prefetch never takes the last height slot from the view. */
const PREFETCH_EVERY_MS = 1000;
const PREFETCH_RESERVE = 1;
/** Height tiles of the region ahead in flight at once: a slow source (3DEP at zoom 16) kept all the view's slots, and a ship's ride asked none ahead (2026-11-07). */
const PREFETCH_HEIGHTS_AT_ONCE = 3;
const PREFETCH_PER_PLAN = 24;
/** A camera's velocity is read over this window; faster than `MOVING_MPS`, the region ahead of it is fetched. */
const MOTION_WINDOW_MS = 2000;
const MOVING_MPS = 3;
/** A drawn tile whose centre is this near the eye (m, flat) is "under the eye": a bare one there is a hole in the picture. */
const UNDER_EYE_M = 3000;
/** How far ahead of a moving camera (m): an aircraft's 40 s would be 10 km, a camera's glide to a ride far more. */
const AHEAD_MAX_M = 10000;
/** Photos of the region ahead in flight at once (of the page's six); the view's own take the rest. */
const PREFETCH_PHOTOS_AT_ONCE = 3;
/**
 * Under a captured place the ground is sunk this far in the depth test (m; docs/worlds-and-runs.md § the Matrix's
 * captured places): the capture's road lies on 3DEP's ground give or take half a metre, and at a grazing angle half a
 * metre is metres of depth. The ground is still drawn where no splat covers it, at its own place.
 */
export const CAPTURE_SINK_M = 1.5;
/** The most capture cells the ground sinks under (a uniform array: Bridgeway has 24). */
const MAX_SINK_CELLS = 128;

/** A tile's heights (m): `px` × `px` samples, rows from the north; `edge` when the first and last lie ON the tile's edges. */
export interface TileHeights {
  data: ArrayLike<number>;
  px: number;
  edge: boolean;
  source: string;
}

/** `grid`: the tile's elevations at the mesh's GRID×GRID vertices (m, rows from the north), kept for `heightAt`. */
type Tile = {
  state: "loading" | "ready" | "failed";
  mesh?: THREE.Mesh;
  grid?: Float32Array;
  /** How many times its grid has been drawn (its heights, then its water): a walker's ground is built again on a change. */
  drawnRev: number;
  /** The sea floor under it (m, the grid's points; a terrarium tile's own heights, before its water is drawn level). */
  bed?: Float32Array;
  source?: string;
  /** The photo tile it asks for now (`photoTileFor`), and the one it wears: that one, or an ancestor's while it comes. */
  wants?: string;
  wears?: string;
  /**
   * Where it lies in the worn photo (`photoUv`): the photo's texture is shared by every tile that wears it, and each
   * tile's material cuts its own extent out in the shader. A clone per tile marked the shared picture for upload again
   * (three's `Texture.copy`), and each re-dress re-sent 512 px and its mipmaps: the ride's median frame went from 16.7 to
   * 33 ms (2026-11-07).
   */
  cut?: { offset: [number, number]; scale: number };
  /** The view asked for it (the region ahead may have asked first); its water's colour has been read from its photo. */
  viewAsked?: boolean;
  bodyRead?: boolean;
  /** The heights, kept until the water is known (the mask reads them), then dropped. */
  heights?: TileHeights;
  /** Its water: the observed mask (`ready`), none, or the sea floor's until the observed one comes (`provisional`). */
  water?: "loading" | "provisional" | "ready" | "none" | "failed";
  seaFloorRead?: boolean;
  /** Its water is with the worker: the sea floor's mask, or the observed one (the heights are there and come back). */
  pending?: "provisional" | "observed";
  /** CUDEM's files over it, once their blocks are read (`bedReady`). */
  cudem?: { state: "loading" | "done"; files: number };
  mask?: WaterMask;
  maskTexture?: THREE.DataTexture;
  /**
   * The seams (./groundSeams): the land's colour along each side of the worn photo, read for `stripsOf` (the photo and
   * the water's state it was read with), and the gain at each corner the shader draws (south-west, south-east,
   * north-west, north-east), shared by every material the tile wears.
   */
  strips?: SeamTile["strips"];
  stripsOf?: string;
  gain: { value: THREE.Vector3[] };
  usedAt: number;
};

/** One photo, of one tile's extent: drawn tiles wear it or cuts of it. */
type Photo = {
  state: "loading" | "ready" | "failed";
  texture?: THREE.Texture;
  /** Whose photo it is and when it was taken (NAIP: the flight's day; EOX: 2016). */
  provenance?: GroundProvenance;
  /** Asked by the region ahead before the view asked for it; asked by the view; worn by a drawn tile. */
  ahead?: boolean;
  viewAsked?: boolean;
  worn?: boolean;
  usedAt: number;
};

export interface TerrainStats {
  source: string;
  attribution: string;
  selected: number;
  /** How many robots the selection drew fine ground around. */
  robots: number;
  drawn: number;
  loaded: number;
  loading: number;
  failed: number;
  fetched: number;
  /** Every ground point the camera sees is under a drawn tile. */
  covered: boolean;
  /** And under a drawn tile that wears a photo (its own or an ancestor's): the view has no grey ground. */
  dressed: boolean;
  finestZoom: number;
  /** Drawn tiles by the source of their heights. */
  elevation: Record<string, number>;
  /**
   * Drawn tiles: `draped` wear the photo they ask for; `pending` wait for it, `coarser` of them wearing an ancestor's
   * photo meanwhile and `bare` none; `failed` asked for one that failed. `photoZooms` counts the worn photos by how many
   * zooms coarser than the tile they are (0: its own extent).
   */
  imagery: {
    source: string;
    /** The credit of every imagery source a drawn tile wears, each once. */
    attribution: string;
    draped: number;
    pending: number;
    failed: number;
    coarser: number;
    bare: number;
    /** The keys of drawn tiles that wear no photo and whose centre is within `UNDER_EYE_M` of the eye (flat distance): the bare ground a rider sees. */
    bareUnderEye: string[];
    photos: number;
    photoZooms: Record<string, number>;
    /** Drawn tiles with their imagery, by source and date (and, for a source that dates no tile, the day it published it). */
    by: { source: string; licence: string; attribution: string; date?: string; published?: string; tiles: number }[];
    /** When the drawn imagery was taken, and whether the view mixes dates (geo-core `imageryDates`). */
    dates: ImageryDates;
  };
  /** The seams (./groundSeams): drawn tiles whose sides were read, and those whose gain moved more than 2 %. */
  seams: { matched: number; adjusted: number };
  /** Since the ground was placed: the longest frame, the frames over 100 ms, and the longest one tile's water took (and whose). */
  stalls: { longestFrameMs: number; over100ms: number; waterLongestMs: number; waterLongestKind: string };
  /** Drawn tiles with water, its share of their cells, its surface and its waves, each with where it came from. */
  water: {
    /** Tiles drawn with their sea floor's provisional water (geo-core `seaFloorMask`) until OSM's mask comes. */
    provisional: number;
    tiles: number;
    pending: number;
    /** What the pending tiles wait for: their features tile (`features`), or their turn to be wetted, it held (`wetting`). */
    waiting: { features: number; wetting: number };
    /** The features tiles: asked, held (null answers too), waiting out a pause after a failure, in flight (which, for how long). */
    features: { asked: number; held: number; retrying: number; inflight: number; asking: { key: string; forS: number } | null };
    /** The ground's lanes of the page's connections (./groundConnections): running in each, and waiting. */
    lanes: ReturnType<typeof groundLanes>;
    failed: number;
    share: number;
    levelM: number;
    level: string;
    /** The tide behind the level: its source and station, the instant it is for, when the door fetched it, or why it is mean sea level. */
    tide: { state: "none" | "pending" | "ready" | "failed" | "mean-sea-level"; source: string; instant: string | null; fetchedAt: string | null };
    /** The bed the depth reads: tiles whose depths came from CUDEM, the blocks read, and the rest from the terrain tiles' sea floor. */
    bed: { cudemTiles: number; cudemBlocks: number; cudemFailed: number };
    mask: string;
    windMps: number;
    windFrom: string;
    roughness: number;
    /** The wind sea's peak wavelength (m): the drawn waves run from 1.7 times it down to a tenth. */
    peakWavelengthM: number;
    waves: string;
    bodySrgb: [number, number, number] | null;
  };
  /** The camera's place in the world's frame (m) and its height above the origin's ellipsoid. */
  camera: [number, number, number];
  /** The camera's vertical field of view, its aspect and the way it looks (east, north, up): what a frame shows. */
  view: { vfovDeg: number; aspect: number; forward: [number, number, number] } | null;
  frameMs: { mean: number; p95: number; samples: number };
  /**
   * The region ahead of a flight (`setFlight`) or of a moving camera (a ride, a fly-to): tiles asked ahead of the camera
   * and how many each source was asked, and the selections that held a tile not yet loaded (`waitedSelections` of
   * `selections`): a frame that waits on a fetch. Whether the prefetch asks for what the view then loads: of the height
   * tiles and photos the view asked for, how many the prefetch had asked first (`heightsAhead` of `viewHeights`,
   * `photosAhead` of `viewPhotos`), and the photos it asked that no drawn tile has worn (`photosUnworn` of `photos`).
   */
  prefetch: {
    flying: boolean;
    moving: boolean;
    requested: number;
    bySource: Record<string, number>;
    ready: number;
    selections: number;
    waitedSelections: number;
    viewHeights: number;
    heightsAhead: number;
    viewPhotos: number;
    photosAhead: number;
    photos: number;
    photosUnworn: number;
    plans: { plans: number; named: number; leftOverPlan: number; noSlot: number };
  };
}

export class TerrainLayer {
  readonly group = new THREE.Group();
  private tiles = new Map<string, Tile>();
  private selection: TileSelection | null = null;
  private drawn = new Set<string>();
  private inflight = 0;
  private imageryInflight = 0;
  private readonly photos = new Map<string, Photo>();
  /** The camera's recent places (page ms, ENU m): its velocity, which the region ahead of a moving camera follows. */
  private readonly motion: Array<{ ms: number; p: [number, number, number] }> = [];
  private moving = false;
  private readonly asked = { viewHeights: 0, heightsAhead: 0, viewPhotos: 0, photosAhead: 0, photos: 0 };
  private readonly aheadHeights = new Set<string>();
  /** What the plans of the region ahead came to: plans made, tiles they named, tiles left past the plan's size, and names that found no free slot. */
  private readonly plans = { plans: 0, named: 0, leftOverPlan: 0, noSlot: 0 };
  private fetched = 0;
  private lastSelect = -Infinity;
  /** A height tile landed since the last selection (`SELECT_SOON_MS`). */
  private landed = false;
  private lastFrame = 0;
  private frames: number[] = [];
  private covered = false;
  private dressed = false;
  private robots = 0;
  private disposed = false;
  private waterInflight = 0;
  /** The features tile being fetched, and since when (ms, the page's clock). */
  private waterAsking: { key: string; since: number } | null = null;
  private flight: { path: FlightPath; startMs: number; options?: Partial<PrefetchOptions> } | null = null;
  private lastPlan = -Infinity;
  private readonly prefetched = new Set<string>();
  private readonly prefetchSpent: Record<string, number> = {};
  private selections = 0;
  private waited = 0;
  /** Features tiles asked for, and those that have come (null: they could not be read). */
  private readonly featuresAsked = new Set<string>();
  private readonly featuresHeld = new Map<string, boolean>();
  /** Features tiles that did not come: how many asks failed, and when the next one may be made (`FEATURES_RETRY_MS`). */
  private readonly featuresRetry = new Map<string, { tries: number; at: number }>();
  private wetBudget = 0;
  private wetUntil = 0;
  /** The mask, depth and parse work is with the worker; the page only draws what it sends back, `WET_MS` of each selection. */
  private readonly water = new WaterOffThread();
  private wetsInflight = 0;
  private readonly landing: Array<() => void> = [];
  private readonly bodies: Array<[number, number, number]> = [];
  private wind = { speedMps: 0, from: "no wind given: a calm sea" };
  /** Shared by every tile with water: the sea's roughness, colour and time move all of them at once. */
  private readonly waterUniforms = {
    waterRoughness: { value: waterRoughness(0) },
    waterWind: { value: new THREE.Vector2(1, 0) },
    waterPeakK: { value: wavePeakK(0) },
    waterBody: { value: new THREE.Color().setRGB(0.04, 0.07, 0.08) },
    waterShallow: { value: new THREE.Color().setRGB(MUD_SRGB[0] / 255, MUD_SRGB[1] / 255, MUD_SRGB[2] / 255, THREE.SRGBColorSpace) },
    /** Beer-Lambert's attenuation per channel (1/m): geo-core water-surface `KD_RGB`. */
    waterKd: { value: new THREE.Vector3(KD_RGB[0], KD_RGB[1], KD_RGB[2]) },
    waterTime: { value: 0 },
    /** The depth (m) under which the wind's waves break and the swash runs: geo-core water-surface `breakingDepthM`. */
    waterBreakM: { value: breakingDepthM(waveHeightM(0)) },
  };
  /** The hour's tide: asked once, from the door; tiles are not wetted until it has answered or `TIDE_WAIT_MS` has passed. */
  private tide: { state: "none" | "pending" | "ready" | "failed"; instantMs: number; deadline: number; answer: TideAnswer | null } = { state: "none", instantMs: 0, deadline: 0, answer: null };
  private cudemStats = { tiles: 0, failed: 0, blocks: 0 };
  private cudemInflight = 0;
  /** The cells the ground sinks under (world mm: min x, min y, max x, max y) and how far: one set for every tile. */
  private readonly sinkUniforms = {
    sinkCells: { value: Array.from({ length: MAX_SINK_CELLS }, () => new THREE.Vector4()) },
    sinkCount: { value: 0 },
    sinkMm: { value: CAPTURE_SINK_M * 1000 },
    contactMap: { value: new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType) as THREE.Texture },
    contactBox: { value: new THREE.Vector4(0, 0, 1, 1) },
    contactOn: { value: 0 },
  };
  private readonly material = skirtsFaceOut(
    new THREE.MeshStandardMaterial({
      color: 0x8a8f78,
      roughness: 0.95,
      metalness: 0,
      // Behind the document's own heightfield bodies where both are drawn: the collider geometry is the one to see.
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
      // The ground is seen from above, so both faces are drawn; a skirt only from outside (`skirtsFaceOut`).
      side: THREE.DoubleSide,
    }),
    "ground-bare",
  );

  constructor(
    readonly geo: GeoReference,
    private readonly host: HTMLElement,
    private readonly fetchTile: (t: TileCoord) => Promise<TileHeights> = fetchTileHeights,
    private readonly fetchImagery: ((t: TileCoord) => Promise<THREE.Texture>) | null = fetchImageryTexture,
    private readonly fetchFeatures: ((t: TileCoord) => Promise<ArrayBuffer>) | null = fetchFeaturesTile,
    /** Height tiles and photos in flight at once: the page's share of connections (./groundConnections `pageFetchLimits`). */
    private readonly limits: FetchLimits = groundFetchLimits,
  ) {
    this.group.name = "terrain-stream";
    this.group.renderOrder = -1;
    sinkable(this.material, this.sinkUniforms);
  }

  /**
   * The cells of captured places (world mm: [min x, min y, max x, max y]) under which the ground steps down by
   * `CAPTURE_SINK_M` in the depth test, as the buildings and trees step aside there: a grazing view sees the capture's
   * road, not the orthophoto's. Every tile's material shares the cells.
   */
  setSink(cells: ReadonlyArray<readonly [number, number, number, number]>): void {
    const n = Math.min(cells.length, MAX_SINK_CELLS);
    cells.slice(0, n).forEach((c, i) => this.sinkUniforms.sinkCells.value[i]!.set(c[0], c[1], c[2], c[3]));
    this.sinkUniforms.sinkCount.value = n;
  }

  /**
   * The design's ground contact (./groundContact), or null: the ground's heights are draped to it in the vertex shader,
   * on every tile at once. Its height and distance are half floats (mm): 2 mm steps at 4 m, 16 mm at the band's 30 m.
   */
  setContact(c: GroundContact | null): void {
    const u = this.sinkUniforms;
    u.contactMap.value.dispose();
    u.contactOn.value = c ? 1 : 0;
    this.host.dataset.groundContact = c ? JSON.stringify({ cells: c.nx * c.ny, cellMm: Math.round(c.cell), contactCells: c.dist.filter((d) => d === 0).length }) : "none";
    if (!c) {
      u.contactMap.value = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
      return;
    }
    const px = new Uint16Array(c.nx * c.ny * 4);
    const half = THREE.DataUtils.toHalfFloat;
    for (let k = 0; k < c.nx * c.ny; k++) {
      const near = Number.isFinite(c.dist[k]!);
      px[k * 4] = half(near ? c.z[k]! : 0);
      px[k * 4 + 1] = half(near ? c.dist[k]! : BAND_MM);
      px[k * 4 + 2] = half(near ? 1 : 0);
      px[k * 4 + 3] = half(1);
    }
    const map = new THREE.DataTexture(px, c.nx, c.ny, THREE.RGBAFormat, THREE.HalfFloatType);
    Object.assign(map, { magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, needsUpdate: true });
    u.contactMap.value = map;
    u.contactBox.value.set(c.x0, c.y0, c.x0 + c.nx * c.cell, c.y0 + c.ny * c.cell);
  }

  /**
   * The wind over the water (m/s, at 10 m; `toward` the way the air moves, ENU) and where it came from: the sea's
   * slopes follow it (Cox–Munk), and its waves run downwind at the wind's peak wavelength. The document's
   * `environment.bulkFlowMps`, which the weather stream writes.
   */
  setWind(speedMps: number, from: string, toward: readonly [number, number] = [1, 0]): void {
    this.wind = { speedMps: Math.max(0, speedMps), from };
    this.waterUniforms.waterRoughness.value = waterRoughness(this.wind.speedMps);
    this.waterUniforms.waterPeakK.value = wavePeakK(this.wind.speedMps);
    this.waterUniforms.waterBreakM.value = breakingDepthM(waveHeightM(this.wind.speedMps));
    const n = Math.hypot(toward[0], toward[1]);
    if (n > 0) this.waterUniforms.waterWind.value.set(toward[0] / n, toward[1] / n);
  }

  /**
   * Fly a path: the region ahead of it is fetched before the camera comes (`planPrefetch`, geo-core/region-prefetch). The
   * path's clock starts at `startMs`, the clock `update` is given. `null` stops prefetching.
   */
  setFlight(path: FlightPath | null, startMs: number, options?: Partial<PrefetchOptions>): void {
    this.flight = path && path.length ? { path, startMs, options } : null;
    this.lastPlan = -Infinity;
  }

  /** The far plane the camera needs to see all of the drawn ground (mm). */
  farMm(): number {
    return (STREAM_DEFAULTS.rangeM + STREAM_DEFAULTS.prefetchM) * 1000;
  }

  /**
   * Once a frame: choose tiles (throttled), start loads, swap what is drawn, and time the frame. `robots` are where the
   * simulation's robots stand (ENU, m): the selection draws fine ground around each one as well as around the camera.
   */
  update(camera: THREE.PerspectiveCamera, now: number, robots: ReadonlyArray<readonly [number, number, number]> = []): void {
    if (this.lastFrame) {
      const dt = now - this.lastFrame;
      this.frames.push(dt);
      if (this.frames.length > 240) this.frames.shift();
      this.stalls.longestFrameMs = Math.max(this.stalls.longestFrameMs, Math.round(dt));
      if (dt > 100) this.stalls.over100ms++;
    }
    this.lastFrame = now;
    this.waterUniforms.waterTime.value = now / 1000;
    if (now - this.lastSelect < (this.landed ? SELECT_SOON_MS : SELECT_EVERY_MS)) return;
    this.lastSelect = now;
    this.landed = false;
    const cam = streamCamera(camera);
    this.robots = robots.length;
    this.selection = selectTerrainTiles(this.geo.origin, [cam], robots.map((r) => [r[0], r[1], r[2]]), this.selection, { maxZoom: VIEW_MAX_ZOOM, maxTiles: 224 }, (t) => {
      // The cameras' and the robots' heights are over the datum; the distance to a tile is to its ground.
      const c = tileCentre(t);
      return this.heightAt(c.latDeg, c.lonDeg, 0);
    });
    this.selections++;
    if (this.selection.tiles.some((t) => this.tiles.get(tileKey(t))?.state !== "ready")) this.waited++;
    for (const t of this.selection.tiles) {
      // A tile's ancestors load before it, so a fine tile is never the only thing between the camera and a hole.
      for (let a = t; a.z >= STREAM_DEFAULTS.minZoom; a = { z: a.z - 1, x: a.x >> 1, y: a.y >> 1 }) this.request(a, now, false);
    }
    const ready = (k: string) => this.tiles.get(k)?.state === "ready";
    const draw = drawableTiles(this.selection.tiles, ready, [...this.tiles.keys()].filter(ready));
    const next = new Set(draw.map(tileKey));
    for (const k of this.drawn) {
      const mesh = this.tiles.get(k)?.mesh;
      if (mesh && !next.has(k)) this.group.remove(mesh);
    }
    const viewPx = this.host.clientHeight || 800;
    this.wetBudget = WET_PER_SELECT;
    this.wetUntil = performance.now() + WET_MS;
    this.land();
    const onScreen = new Map<string, number>();
    for (const t of draw) {
      const k = tileKey(t);
      const tile = this.tiles.get(k)!;
      tile.usedAt = now;
      if (!this.drawn.has(k) && tile.mesh) this.group.add(tile.mesh);
      const c = tileCentre(t);
      const px = tileScreenPx(t, cam, viewPx, this.geo.origin, this.heightAt(c.latDeg, c.lonDeg, 0) ?? 0);
      onScreen.set(k, px);
      tile.wants = tileKey(photoTileFor(t, px));
    }
    this.drawn = next;
    // Photos: first one for every tile that wears none (an ancestor a few zooms up the one it wants: a dressed ground
    // soon), then the one each tile wants, in the selection's order (coarse first, then the nearest).
    for (const t of draw) {
      const tile = this.tiles.get(tileKey(t))!;
      if (!tile.wants || this.bestPhoto(t, tile.wants)) continue;
      const want = keyTile(tile.wants);
      this.requestPhoto(ancestorAt(want, Math.min(want.z, Math.max(FIRST_PHOTO_MIN_ZOOM, want.z - FIRST_PHOTO_ZOOMS_UP))), now, false);
    }
    // A coarse selected tile whose heights are still coming asks its first photo now, so the ground is dressed as it is
    // drawn: asked only once drawn, the last of a flight's arrival came 4.5 s after the view opened (2026-11-26).
    for (const t of this.selection.tiles) {
      if (t.z > FIRST_PHOTO_EARLY_MAX_ZOOM || next.has(tileKey(t))) continue;
      const first = ancestorAt(t, Math.min(t.z, Math.max(FIRST_PHOTO_MIN_ZOOM, t.z - FIRST_PHOTO_ZOOMS_UP)));
      if (!this.bestPhoto(t, tileKey(first))) this.requestPhoto(first, now, false);
    }
    // The photo each tile wants, the largest on screen first: the ground near the eye shows the most pixels, and in
    // the selection's order (coarse first) it came last, so the ship's ride drew its near headland in a grandparent's
    // photo (152 of 224 tiles in an ancestor's, 2026-11-07).
    for (const t of [...draw].sort((a, b) => onScreen.get(tileKey(b))! - onScreen.get(tileKey(a))!)) {
      const tile = this.tiles.get(tileKey(t))!;
      this.wet(t, tile);
      if (tile.wants) this.requestPhoto(keyTile(tile.wants), now, false);
      this.wear(t, tile, now);
    }
    this.seams(draw);
    this.track(cam, now);
    this.prefetch(now, viewPx);
    const seen = frustumGroundPoints(cam, STREAM_DEFAULTS.rangeM, 9);
    this.covered = uncoveredPoints(this.geo.origin, seen, draw).length === 0;
    this.dressed = this.covered && uncoveredPoints(this.geo.origin, seen, draw.filter((t) => this.tiles.get(tileKey(t))?.wears)).length === 0;
    this.evict();
    const stats = this.stats(cam);
    this.host.dataset.terrain = JSON.stringify(stats);
    this.drawnImagery = { by: stats.imagery.by, mixed: stats.imagery.dates.mixed };
  }

  /**
   * The camera's velocity over the last two seconds. A camera that moves faster than walking (a ride, a fly-to, a
   * person's free flight) has a path ahead: where it is now, and where it will be at that velocity.
   */
  private track(cam: StreamCamera, now: number): void {
    this.motion.push({ ms: now, p: [cam.position[0], cam.position[1], cam.position[2]] });
    while (this.motion.length > 2 && now - this.motion[0]!.ms > MOTION_WINDOW_MS) this.motion.shift();
    const first = this.motion[0]!, dt = (now - first.ms) / 1000;
    const v = dt > 0.4 ? cam.position.map((c, i) => (c - first.p[i]!) / dt) : [0, 0, 0];
    const speed = Math.hypot(v[0]!, v[1]!, v[2]!);
    this.moving = speed > MOVING_MPS;
    const lookS = Math.min(PREFETCH_DEFAULTS.lookaheadS, AHEAD_MAX_M / Math.max(speed, 1e-3));
    this.ahead = this.moving
      ? {
          path: [0, lookS].map((tS) => ({ tS, position: cam.position.map((c, i) => c + v[i]! * tS) as [number, number, number], forward: cam.forward })),
          startMs: now,
          options: { lookaheadS: lookS, stepS: Math.max(0.5, lookS / 12), fovRad: cam.fovRad, aspect: cam.aspect, stream: { maxZoom: VIEW_MAX_ZOOM, maxTiles: 224 } },
        }
      : null;
  }
  private ahead: { path: FlightPath; startMs: number; options?: Partial<PrefetchOptions> } | null = null;

  /**
   * Once a second on a flight or while the camera moves: fetch the height tiles of the region ahead, and the photos the
   * view will want there (each predicted camera's own `photoTileFor`), with the view's own slots kept free.
   */
  private prefetch(now: number, viewPx: number): void {
    const run = this.flight ?? this.ahead;
    if (!run || now - this.lastPlan < PREFETCH_EVERY_MS) return;
    this.lastPlan = now;
    const nowS = (now - run.startMs) / 1000;
    const options = { ...run.options, maxPerPlan: PREFETCH_PER_PLAN };
    // Two plans, because the two things are asked on different terms. The heights' plan names the tiles not yet held: a
    // tile that is held and waits for its photo took the plan's 24 places every second (1,392 of 1,392 names in an
    // aircraft's ride, 4 asked: 2026-11-07), and the far tiles were never named. The photos' plan names the tiles whose
    // photo is not asked yet, soonest first.
    const plan = planPrefetch({ origin: this.geo.origin, path: run.path, nowS, have: (k) => this.tiles.has(k), spent: (s) => this.prefetchSpent[s] ?? 0, options });
    this.plans.plans++;
    this.plans.named += plan.requests.length;
    this.plans.leftOverPlan += plan.left.overPlan;
    for (const r of plan.requests) {
      if (this.inflight >= this.limits.heights - PREFETCH_RESERVE || this.aheadHeightsLoading() >= PREFETCH_HEIGHTS_AT_ONCE) this.plans.noSlot++;
      else if (this.request(r.tile, now, true)) {
        this.prefetched.add(r.key);
        for (const s of r.sources) this.prefetchSpent[s] = (this.prefetchSpent[s] ?? 0) + 1;
      }
    }
    const dressing = planPrefetch({
      origin: this.geo.origin,
      path: run.path,
      nowS,
      have: (k) => this.photos.has(this.aheadPhoto(k, run, nowS, viewPx)),
      spent: () => 0,
      options: { ...options, sourceShare: 1 },
    });
    for (const r of dressing.requests) {
      // A few of the photo slots are the region ahead's: the view's own photos, slow ones included, held all of them.
      if (this.aheadPhotosLoading() >= PREFETCH_PHOTOS_AT_ONCE || this.imageryInflight >= this.limits.photos) break;
      this.requestPhoto(keyTile(this.aheadPhoto(r.key, run, r.needByS, viewPx)), now, true);
    }
  }

  private aheadHeightsLoading(): number {
    let n = 0;
    for (const t of this.tiles.values()) if (!t.viewAsked && t.state === "loading") n++;
    return n;
  }

  private aheadPhotosLoading(): number {
    let n = 0;
    for (const p of this.photos.values()) if (p.ahead && p.state === "loading") n++;
    return n;
  }

  /** The photo a tile will want when a predicted camera of the run reaches it (its key). */
  private aheadPhoto(key: string, run: { path: FlightPath; options?: Partial<PrefetchOptions> }, tS: number, viewPx: number): string {
    const t = keyTile(key), c = tileCentre(t);
    const cam = flightCamera(run.path, tS, { ...PREFETCH_DEFAULTS, ...run.options });
    return tileKey(photoTileFor(t, tileScreenPx(t, cam, viewPx, this.geo.origin, this.heightAt(c.latDeg, c.lonDeg, 0) ?? 0)));
  }

  private flatM(key: string, cam: StreamCamera): number {
    const c = geodeticToEnu(tileCentre(keyTile(key)), this.geo.origin);
    return Math.hypot(c[0] - cam.position[0], c[1] - cam.position[1]);
  }

  stats(cam?: StreamCamera): TerrainStats {
    const states = [...this.tiles.values()];
    const sorted = [...this.frames].sort((a, b) => a - b);
    const drawn = [...this.drawn].map((k) => this.tiles.get(k)!).filter(Boolean);
    const elevation: Record<string, number> = {};
    for (const t of drawn) if (t.source) elevation[t.source] = (elevation[t.source] ?? 0) + 1;
    const worn = drawn.flatMap((t) => {
      const p = t.wears ? this.photos.get(t.wears) : undefined;
      return p?.provenance ? [p.provenance] : [];
    });
    const photoZooms: Record<string, number> = {};
    for (const [k, t] of [...this.drawn].map((k) => [k, this.tiles.get(k)] as const))
      if (t?.wears) photoZooms[keyTile(k).z - keyTile(t.wears).z] = (photoZooms[keyTile(k).z - keyTile(t.wears).z] ?? 0) + 1;
    const wanted = (t: Tile) => (t.wants ? this.photos.get(t.wants)?.state : undefined);
    const unworn = [...this.photos.values()].filter((p) => p.ahead && !p.worn).length;
    return {
      source: TERRARIUM_SOURCE.id,
      attribution: `${TERRARIUM_SOURCE.attribution}; ${DEP3_SOURCE.attribution}`,
      selected: this.selection?.tiles.length ?? 0,
      robots: this.robots,
      drawn: this.drawn.size,
      loaded: states.filter((t) => t.state === "ready").length,
      loading: this.inflight,
      failed: states.filter((t) => t.state === "failed").length,
      fetched: this.fetched,
      covered: this.covered,
      dressed: this.dressed,
      finestZoom: Math.max(0, ...[...this.drawn].map((k) => Number(k.split("/")[0]))),
      elevation,
      imagery: {
        // What is worn, and nothing before a photo comes: a default name here once read as a request to NAIP over Hong Kong.
        source: [...new Set(worn.map((p) => p.source))].join("; "),
        attribution: [...new Set(worn.map((p) => p.attribution))].join("; "),
        by: imageryBy(worn),
        dates: imageryDates(worn),
        draped: drawn.filter((t) => wanted(t) === "ready" && t.wears === t.wants).length,
        pending: drawn.filter((t) => wanted(t) !== "failed" && !(wanted(t) === "ready" && t.wears === t.wants)).length,
        failed: drawn.filter((t) => wanted(t) === "failed").length,
        coarser: drawn.filter((t) => t.wears && t.wears !== t.wants).length,
        bare: drawn.filter((t) => !t.wears).length,
        bareUnderEye: cam ? [...this.drawn].filter((k) => !this.tiles.get(k)?.wears && this.flatM(k, cam) < UNDER_EYE_M).slice(0, 12) : [],
        photos: this.photos.size,
        photoZooms,
      },
      seams: this.seamStats,
      stalls: { ...this.stalls },
      water: this.waterStats(drawn, [...this.drawn]),
      camera: cam ? [round(cam.position[0]), round(cam.position[1]), round(cam.position[2])] : [0, 0, 0],
      view: cam ? { vfovDeg: round((cam.fovRad * 180) / Math.PI, 3), aspect: round(cam.aspect, 4), forward: cam.forward.map((v) => round(v, 4)) as [number, number, number] } : null,
      prefetch: {
        flying: this.flight !== null,
        moving: this.moving,
        requested: this.prefetched.size,
        bySource: { ...this.prefetchSpent },
        ready: [...this.prefetched].filter((k) => this.tiles.get(k)?.state === "ready").length,
        selections: this.selections,
        waitedSelections: this.waited,
        ...this.asked,
        photosUnworn: unworn,
        plans: { ...this.plans },
      },
      frameMs: {
        mean: sorted.length ? round(sorted.reduce((s, v) => s + v, 0) / sorted.length, 2) : 0,
        p95: sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!, 2) : 0,
        samples: sorted.length,
      },
    };
  }

  /**
   * The ground's height (m, orthometric: above the geoid, NAVD 88 in the United States, as both tile sources give it) at a place, from the finest loaded tile that holds it, or undefined
   * where no tile at least `minZoom` fine is loaded. What the live tracks hold an aircraft above (./trackLayer), and
   * what a building and a tree stand on (./photorealGround).
   */
  heightAt(latDeg: number, lonDeg: number, minZoom = STREAM_DEFAULTS.minZoom): number | undefined {
    return this.gridAt(latDeg, lonDeg, minZoom, (tile) => tile.grid);
  }

  /** The zoom of the ground drawn at a place now (the selection's tile there), or undefined where none is drawn. */
  drawnZoomAt(latDeg: number, lonDeg: number): number | undefined {
    for (let z = VIEW_MAX_ZOOM; z >= STREAM_DEFAULTS.minZoom; z--) if (this.drawn.has(tileKey(tileForGeodetic({ latDeg, lonDeg, heightM: 0 }, z)))) return z;
    return undefined;
  }

  /**
   * The sea floor under tile `t`, as one sampler of one grid: its own (a terrarium tile's) or its nearest ancestor's
   * that holds one, found once. A provisional mask and a depth tint read it 5,120 times a tile; through the finest-first
   * search of every zoom (a key and a lookup each) one tile's water took 550 to 620 ms of a frame in a ride
   * (2026-11-07). Null: no floor is held over the tile yet.
   */
  private bedGrid(t: TileCoord): BedGrid | null {
    for (let z = Math.min(t.z, VIEW_MAX_ZOOM); z >= STREAM_DEFAULTS.minZoom; z--) {
      const a = ancestorAt(t, z);
      const grid = this.tiles.get(tileKey(a))?.bed;
      if (grid) return { tile: a, grid };
    }
    return null;
  }

  private gridAt(latDeg: number, lonDeg: number, minZoom: number, pick: (tile: Tile) => Float32Array | undefined): number | undefined {
    for (let z = VIEW_MAX_ZOOM; z >= minZoom; z--) {
      const t = tileForGeodetic({ latDeg, lonDeg, heightM: 0 }, z);
      const held = this.tiles.get(tileKey(t));
      const grid = held ? pick(held) : undefined;
      // On the triangle the tile is drawn with: what stands on the ground stands on the drawn ground.
      if (grid) return drawnHeightAt(grid, GRID, t, latDeg, lonDeg);
    }
    return undefined;
  }

  /**
   * The ground a walker stands on over a box (degrees; ./matrixGround): `sample` answers a place from the tile drawn
   * there (geo-core `drawnHeightAt`, on the triangle it is drawn with), else from the finest tile held over it: the
   * ground the flight showed, so a walk starts on what is drawn and is not held for the finest tiles (115 to 178 s at
   * a cold place, 2026-11-26). Undefined only where no tile over the place is held. `fine` lists the zoom-17 tiles of
   * the box whose answer is final (the zoom-17 tile itself, or its finest held ancestor where it and every tile between
   * failed); `coarse` the others, whose answer sharpens as their tiles come. `revision` changes when a tile over the box
   * comes, fails or is drawn again (its water), so the walker's patch is built again on the finer ground under it.
   * Every zoom-17 tile of the box not held is asked for, with its ancestors, before the view's own asks (`WALKER_SLOTS`
   * more fetches at once): a walker's ground does not wait on the camera's selection.
   */
  groundFor(south: number, west: number, north: number, east: number, now = performance.now()): { sample: (latDeg: number, lonDeg: number) => number | undefined; revision: string; fine: string[]; coarse: string[] } {
    const z = VIEW_MAX_ZOOM;
    const a = tileForGeodetic({ latDeg: north, lonDeg: west, heightM: 0 }, z), b = tileForGeodetic({ latDeg: south, lonDeg: east, heightM: 0 }, z);
    const parts: string[] = [], fine: string[] = [], coarse: string[] = [];
    for (let x = a.x; x <= b.x; x++)
      for (let y = a.y; y <= b.y; y++) {
        const t = { z, x, y }, by = this.answering(t);
        parts.push(`${tileKey(t)}>${by ? `${tileKey(by.tile)}#${by.held.drawnRev}` : "-"}`);
        (by?.fine ? fine : coarse).push(tileKey(t));
        for (let c = t; c.z >= STREAM_DEFAULTS.minZoom; c = { z: c.z - 1, x: c.x >> 1, y: c.y >> 1 }) this.request(c, now, false, WALKER_SLOTS);
      }
    // One tile's lookup is reused while the places stay in it: a patch's 66,049 posts lie in four to nine tiles.
    let at: { x: number; y: number; by: ReturnType<TerrainLayer["answering"]> } | null = null;
    const sample = (latDeg: number, lonDeg: number) => {
      const t = tileForGeodetic({ latDeg, lonDeg, heightM: 0 }, z);
      if (!at || at.x !== t.x || at.y !== t.y) at = { x: t.x, y: t.y, by: this.answering(t) };
      return at.by ? drawnHeightAt(at.by.held.grid!, GRID, at.by.tile, latDeg, lonDeg) : undefined;
    };
    return { sample, revision: parts.join(" "), fine, coarse };
  }

  /**
   * The tile that answers for `t` (a zoom-17 tile): the one drawn over it (itself or an ancestor), else the finest held
   * one; null where none over it is held. `fine`: no finer tile of its chain can still come (each finer one failed).
   */
  private answering(t: TileCoord): { tile: TileCoord; held: Tile; fine: boolean } | null {
    let finest: { tile: TileCoord; held: Tile; fine: boolean } | null = null, pending = false;
    for (let a = t; a.z >= STREAM_DEFAULTS.minZoom; a = { z: a.z - 1, x: a.x >> 1, y: a.y >> 1 }) {
      const k = tileKey(a), held = this.tiles.get(k);
      if (held?.state === "ready" && held.grid) {
        const answer = { tile: a, held, fine: !pending };
        if (this.drawn.has(k)) return answer;
        finest ??= answer;
      } else if (held?.state !== "failed") pending = true;
    }
    return finest;
  }

  /**
   * True when this call started the tile's fetch. `ahead`: the region ahead asks it. The view's first ask of each tile is
   * counted, and whether the region ahead had asked it first.
   */
  private request(t: TileCoord, now: number, ahead: boolean, extra = 0): boolean {
    const k = tileKey(t);
    const have = this.tiles.get(k);
    if (!ahead && !have?.viewAsked) {
      if (have || this.inflight < this.limits.heights) this.asked.viewHeights++;
      if (have && this.aheadHeights.has(k)) this.asked.heightsAhead++;
      if (have) have.viewAsked = true;
    }
    if (have) {
      have.usedAt = now;
      return false;
    }
    if (this.inflight >= this.limits.heights + extra) return false;
    const tile: Tile = { state: "loading", usedAt: now, viewAsked: !ahead, drawnRev: 0, gain: { value: [0, 1, 2, 3].map(() => new THREE.Vector3(1, 1, 1)) } };
    if (ahead) this.aheadHeights.add(k);
    this.tiles.set(k, tile);
    this.inflight++;
    this.fetched++;
    this.fetchTile(t)
      .then((heights) => {
        if (this.disposed) return;
        // Until its water is known a tile is not drawn under the sea's mean level: the terrain tiles hold the
        // bathymetry, and a tile over the Golden Gate's strait came into a turning view as a pit 70 m deep, its far
        // side a pale wall standing on the bay (the Presidio's clip, 2026-11-24). `drawWater` draws it again as it is,
        // wet or dry.
        tile.mesh = tileMesh(t, heights, this.geo, this.material, undefined, this.fetchFeatures ? UNKNOWN_WATER_FLOOR_M : undefined);
        if (this.emission) this.dress(t, tile);
        tile.grid = sampleGrid(heights);
        tile.drawnRev++;
        // 3DEP is hydro-flattened (its water is one height); the terrain tiles hold the bathymetry.
        if (heights.source !== DEP3_SOURCE.id) tile.bed = tile.grid.slice();
        tile.source = heights.source;
        tile.heights = this.fetchFeatures ? heights : undefined;
        tile.state = "ready";
      })
      .catch(() => {
        tile.state = "failed";
      })
      .finally(() => {
        this.inflight--;
        this.landed = true;
      });
    return true;
  }

  /**
   * Start a photo's fetch (true when this call started it). `ahead`: the region ahead asks it. The view's first ask of
   * each photo is counted, and whether the region ahead had asked it first.
   */
  private requestPhoto(p: TileCoord, now: number, ahead: boolean): boolean {
    const k = tileKey(p);
    const have = this.photos.get(k);
    if (!ahead && have && !have.viewAsked) {
      have.viewAsked = true;
      this.asked.viewPhotos++;
      if (have.ahead) this.asked.photosAhead++;
    }
    if (have) {
      have.usedAt = now;
      return false;
    }
    if (!this.fetchImagery || this.imageryInflight >= this.limits.photos) return false;
    const photo: Photo = { state: "loading", usedAt: now, ahead, viewAsked: !ahead };
    if (ahead) this.asked.photos++;
    else this.asked.viewPhotos++;
    this.photos.set(k, photo);
    this.imageryInflight++;
    this.fetchImagery(p)
      .then((texture) => {
        if (this.disposed) return texture.dispose();
        texture.anisotropy = this.anisotropy;
        photo.texture = texture;
        photo.provenance = texture.userData.provenance as GroundProvenance | undefined;
        photo.state = "ready";
      })
      .catch(() => {
        photo.state = "failed";
      })
      .finally(() => {
        this.imageryInflight--;
      });
    return true;
  }

  /** The finest held photo a tile can wear: the one it wants, else the nearest ancestor's (its key), or undefined. */
  private bestPhoto(t: TileCoord, wants: string): string | undefined {
    for (let z = keyTile(wants).z; z >= 0; z--) {
      const k = tileKey(ancestorAt(t, z));
      if (this.photos.get(k)?.state === "ready") return k;
    }
    return undefined;
  }

  /** Dress a drawn tile in the finest photo held for it, cut to its extent. */
  private wear(t: TileCoord, tile: Tile, now: number): void {
    if (!tile.mesh || !tile.wants) return;
    const best = this.bestPhoto(t, tile.wants);
    if (best) {
      const photo = this.photos.get(best)!;
      photo.usedAt = now;
      photo.worn = true;
    }
    if (best && best !== tile.wears) {
      tile.cut = photoUv(t, keyTile(best));
      tile.wears = best;
      this.dress(t, tile);
      this.learnBody(tile);
    }
  }

  /**
   * The seams between photos (./groundSeams): read the land's colour along the sides of the tiles whose photo or water
   * changed (`STRIPS_MS` of each selection: each is a draw of the photo into 16 × 16 and a read back), then give every
   * drawn tile its gains, matched to its neighbours of other flights.
   */
  private seams(draw: TileCoord[]): void {
    const until = performance.now() + STRIPS_MS;
    const drawn = new Set(draw.map(tileKey));
    const seamTiles: SeamTile[] = [];
    for (const t of draw) {
      const k = tileKey(t), tile = this.tiles.get(k)!;
      // Only once the water is known: the glint on the bay is not a flight's colour.
      const settled = !this.fetchFeatures || tile.water === "ready" || tile.water === "none" || tile.water === "failed";
      const of = `${tile.wears}|${tile.water}`;
      if (settled && tile.wears && tile.stripsOf !== of && performance.now() < until) {
        tile.stripsOf = of;
        tile.strips = this.readStrips(tile) ?? undefined;
      }
      const flight = tile.wears ? this.photos.get(tile.wears)?.provenance : undefined;
      if (tile.strips && flight) seamTiles.push({ key: k, flight: `${flight.source}@${flight.date ?? ""}`, strips: tile.strips });
    }
    const gains = seamGains(seamTiles, (k, side) => drawnAt(drawn, keyTile(k), SIDE_POINT[side]));
    this.seamStats = { matched: seamTiles.length, adjusted: [...gains.values()].filter((g) => g.some((c) => Math.abs(c - 1) > 0.02)).length };
    for (const t of draw) {
      const k = tileKey(t), tile = this.tiles.get(k)!;
      const corners = cornerGains(k, gains, (key, corner) => CORNER_POINTS[corner].map((pt) => drawnAt(drawn, keyTile(key), pt)).filter((x): x is string => !!x));
      corners.forEach((c, i) => tile.gain.value[i]!.set(c[0], c[1], c[2]));
    }
  }
  private seamStats = { matched: 0, adjusted: 0 };
  private stripCanvas: OffscreenCanvas | null = null;

  /** The mean linear colour of the land along each side of a tile's worn photo (16 samples a side), or null. */
  private readStrips(tile: Tile): SeamTile["strips"] | null {
    const photo = this.wornTexture(tile);
    const image = photo?.image as ImageBitmap | undefined;
    if (!image || !tile.cut || typeof OffscreenCanvas === "undefined") return null;
    const N = 16;
    this.stripCanvas ??= new OffscreenCanvas(N, N);
    const g = this.stripCanvas.getContext("2d", { willReadFrequently: true });
    if (!g) return null;
    const { offset, scale: s } = tile.cut;
    g.clearRect(0, 0, N, N);
    g.drawImage(image, offset[0] * image.width, offset[1] * image.height, s * image.width, s * image.height, 0, 0, N, N);
    const px = g.getImageData(0, 0, N, N).data;
    // The photo's rows run from the south (it was decoded flipped); the mask's from the north.
    const mask = tile.mask;
    const land = (col: number, rowFromSouth: number) => {
      if (!mask) return true;
      const mi = Math.min(mask.n - 1, Math.floor(((col + 0.5) / N) * mask.n));
      const mj = Math.min(mask.n - 1, Math.floor(((N - 1 - rowFromSouth + 0.5) / N) * mask.n));
      return !mask.mask[mj * mask.n + mi];
    };
    const strip = (cells: Array<[number, number]>) => {
      const sum = [0, 0, 0];
      let n = 0;
      for (const [c, r] of cells) {
        if (!land(c, r)) continue;
        const i = (r * N + c) * 4;
        for (let k = 0; k < 3; k++) sum[k]! += SRGB_TO_LINEAR[px[i + k]!]!;
        n++;
      }
      return n ? { rgb: sum.map((v) => v / n) as [number, number, number], land: n } : undefined;
    };
    const line = (f: (i: number) => [number, number]) => Array.from({ length: N }, (_, i) => f(i));
    const out: SeamTile["strips"] = {};
    const sides: Record<Side, Array<[number, number]>> = { s: line((i) => [i, 0]), n: line((i) => [i, N - 1]), w: line((i) => [0, i]), e: line((i) => [N - 1, i]) };
    for (const side of SIDES) {
      const st = strip(sides[side]);
      if (st) out[side] = st;
    }
    return out;
  }

  /** The photo a tile wears now (its texture, shared), or null. */
  private wornTexture(tile: Tile): THREE.Texture | null {
    return (tile.wears ? this.photos.get(tile.wears)?.texture : undefined) ?? null;
  }


  /** The drawn imagery by source and date, as of the last selection, and whether it mixes dates. */
  private drawnImagery: { by: TerrainStats["imagery"]["by"]; mixed: boolean } = { by: [], mixed: false };

  /**
   * The imagery the drawn ground wears, by source and date, with the logos a source's terms ask for on the map face (the
   * Lands Department's). The status bar shows each credit wherever the imagery is drawn (EOX's CC BY: "visible wherever
   * the imagery is shown, on screenshots and video too"; the others ask for it): ./MatrixStatusBar.tsx.
   */
  imageryCredits(): { by: TerrainStats["imagery"]["by"]; mixed: boolean; logos: string[] } {
    const by = this.drawn.size ? this.drawnImagery.by : [];
    return { by, mixed: this.drawnImagery.mixed, logos: [...new Set(by.flatMap((r) => GROUND_SOURCES.find((g) => g.name === r.source)?.logo ?? []))] };
  }

  /** The photo the drawn tile at a place wears now (its source, licence and date), or undefined: none drawn there, or bare. */
  imageryAt(latDeg: number, lonDeg: number): GroundProvenance | undefined {
    for (let z = VIEW_MAX_ZOOM; z >= STREAM_DEFAULTS.minZoom; z--) {
      const k = tileKey(tileForGeodetic({ latDeg, lonDeg, heightM: 0 }, z));
      if (!this.drawn.has(k)) continue;
      const wears = this.tiles.get(k)?.wears;
      return wears ? this.photos.get(wears)?.provenance : undefined;
    }
    return undefined;
  }

  /**
   * The finest photo held over a tile (its own extent's or an ancestor's): its texture (shared: the caller never disposes
   * it) and pixels, and the tile's place in them (`offset`, `scale`, a uv transform; rows from the south).
   * What a building tile's roofs wear and its trees' crowns are coloured from, with no second request. Undefined while
   * no photo over it is held.
   */
  photoOver(t: TileCoord): { texture: THREE.Texture; image: ImageBitmap; offset: [number, number]; scale: number } | undefined {
    const best = this.bestPhoto(t, tileKey(t));
    const photo = best ? this.photos.get(best) : undefined;
    if (!best || !photo?.texture) return undefined;
    const { offset, scale } = photoUv(t, keyTile(best));
    return { texture: photo.texture, image: photo.texture.image as ImageBitmap, offset, scale };
  }

  /**
   * Compile the ground's shader programs (bare, photo, water) before a tile needs them, in `scene` as it is lit, without
   * waiting on the GPU (three's `compileAsync`, the browser's parallel shader compile where the GPU has it). The first
   * tile with water compiled the physical material's program inside its frame: the longest frames of a ride, 550 to
   * 620 ms, were in the provisional water's first draw (2026-11-07).
   */
  warmMaterials(renderer: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene): Promise<void> {
    const pixel = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    pixel.colorSpace = THREE.SRGBColorSpace;
    pixel.needsUpdate = true;
    const mask = new THREE.DataTexture(new Uint8Array([255, 0]), 1, 1, THREE.RGFormat, THREE.UnsignedByteType);
    mask.needsUpdate = true;
    const gain = { value: [0, 1, 2, 3].map(() => new THREE.Vector3(1, 1, 1)) };
    const materials = [
      this.material,
      sinkable(groundMaterial(pixel, null, null, this.waterUniforms, gain), this.sinkUniforms),
      sinkable(groundMaterial(pixel, null, mask, this.waterUniforms, gain), this.sinkUniforms),
    ];
    const group = new THREE.Group();
    const geometry = new THREE.PlaneGeometry(1, 1);
    for (const m of materials) {
      const mesh = new THREE.Mesh(geometry, m);
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    const done = () => {
      geometry.dispose();
      for (const m of materials.slice(1)) m.dispose();
      pixel.dispose();
      mask.dispose();
    };
    return renderer.compileAsync(group, camera, scene).then(done, done);
  }

  /** Set by the viewer from its renderer: the GPU's most anisotropic filtering (the ground is mostly seen at a slant). */
  anisotropy = 16;

  /**
   * Find a drawn tile's water: its features tile (`waterFeaturesTile`, shared by the tiles under it), the mask over
   * the tile with its own heights, and, where there is water, the surface at mean sea level and the water material.
   * One features tile is fetched at a time (`MAX_WATER_INFLIGHT`), in its own lane, the nearest tiles' first;
   * once one is held, the tiles under it are wetted, `WET_PER_SELECT` a selection. Until it is held, a tile wears the
   * provisional mask of its sea floor (geo-core `seaFloorMask`), so the orthophoto's water (NAIP's baked-in sun glint)
   * is never drawn while Overpass is slow: on the ship's ride it answered two features tiles in four minutes, and the
   * bay drew as white bands (2026-11-07).
   */
  private wet(t: TileCoord, tile: Tile): void {
    if (!this.fetchFeatures || !tile.mesh || !tile.heights || (tile.water && tile.water !== "provisional")) return;
    const ft = waterFeaturesTile(t);
    const fk = tileKey(ft);
    if (this.featuresHeld.has(fk)) {
      // A sea floor mask on its way to the worker comes first: the observed one must not be overdrawn by it.
      if (tile.pending || !this.mayAsk() || !this.bedReady(t, tile)) return;
      this.wetObserved(t, tile, fk);
      return;
    }
    // Once a tile, when the sea floor under it is held: a tile with none under the sea read again each selection, and
    // the nearest land (Sausalito's) took the budget from the bay behind it (11 of 122 tiles, 2026-11-07).
    if (!tile.water && !tile.seaFloorRead && this.mayWet() && this.wetsInflight < WET_INFLIGHT) {
      const bed = this.bedGrid(t);
      if (bed) {
        this.wetBudget--;
        tile.seaFloorRead = true;
        this.timedWet("provisional", () => this.floodProvisional(t, tile, bed));
      }
    }
    if (this.waterInflight >= MAX_WATER_INFLIGHT) return;
    const retry = this.featuresRetry.get(fk);
    if (this.featuresAsked.has(fk) && (!retry || performance.now() < retry.at)) return;
    this.featuresAsked.add(fk);
    this.waterInflight++;
    this.waterAsking = { key: fk, since: performance.now() };
    this.fetchFeatures(ft)
      // The worker parses the answer and holds the features (./waterJob.ts); the page holds only that it has them.
      .then((bytes) => this.water.ask({ features: fk, bytes }))
      .then((a) => {
        if ("error" in a) throw new Error(a.error);
        return true;
      })
      .then(
        (held): boolean | undefined => held,
        () => {
          const tries = (this.featuresRetry.get(fk)?.tries ?? 0) + 1;
          if (tries >= FEATURES_TRIES) return false;
          this.featuresRetry.set(fk, { tries, at: performance.now() + FEATURES_RETRY_MS * 2 ** (tries - 1) });
          return undefined;
        },
      )
      .then((held) => {
        // Not come yet: asked again once its pause is over (the tiles under it keep their provisional water meanwhile).
        if (held === undefined) return;
        this.featuresRetry.delete(fk);
        this.featuresHeld.set(fk, held);
        // The features of the 64 latest tiles are kept (the worker keeps the same count): a coarse tile's are megabytes, and the door caches the rest.
        if (this.featuresHeld.size > 64) {
          const old = this.featuresHeld.keys().next().value!;
          this.featuresHeld.delete(old);
          this.featuresAsked.delete(old);
        }
      })
      .finally(() => {
        this.waterInflight--;
        this.waterAsking = null;
      });
  }

  /**
   * Whether the bed under a tile's water is held: CUDEM's blocks over a United States tile of zoom 14 and finer (coarser
   * tiles read the terrain tiles' sea floor; a block is 512 cells, 5.6 km). The read starts here, two tiles at a time, and
   * the tile waits (wearing its provisional water) until it is done; a read that fails leaves the terrain tiles' floor.
   */
  private bedReady(t: TileCoord, tile: Tile): boolean {
    if (t.z < CUDEM_MIN_ZOOM || !bathymetryCovers(t)) return true;
    if (tile.cudem) return tile.cudem.state === "done";
    if (this.cudemInflight >= CUDEM_AT_ONCE) return false;
    this.cudemInflight++;
    tile.cudem = { state: "loading", files: 0 };
    const [west, south, east, north] = tileLonLatBounds(t);
    this.water.ask({ cudem: tileKey(t), box: [south, west, north, east] }).then(
      (a) => {
        if (!("files" in a)) throw new Error("error" in a ? a.error : "no answer");
        tile.cudem = { state: "done", files: a.files };
        this.cudemStats.blocks = a.blocks;
        if (a.files) this.cudemStats.tiles++;
      },
      () => {
        tile.cudem = { state: "done", files: 0 };
        this.cudemStats.failed++;
      },
    ).finally(() => this.cudemInflight--);
    return false;
  }

  /** The surface is the tide's: no tile is drawn at a level the tide will change (the heights are dropped once wetted). */
  private mayAsk(): boolean {
    if (this.tide.state === "pending" && performance.now() < this.tide.deadline) return false;
    return this.wetsInflight < WET_INFLIGHT;
  }

  /** One more sea floor mask may be cut on the page this selection: the first always, the rest within `WET_MS`. */
  private mayWet(): boolean {
    if (this.tide.state === "pending" && performance.now() < this.tide.deadline) return false;
    return this.wetBudget === WET_PER_SELECT || (this.wetBudget > 0 && performance.now() < this.wetUntil);
  }

  /** Run the page's part of one tile's wetting, timed for the stats. */
  private timedWet(kind: "provisional" | "observed", run: () => void): void {
    const t0 = performance.now();
    try {
      run();
    } finally {
      const took = performance.now() - t0;
      if (took > this.stalls.waterLongestMs) Object.assign(this.stalls, { waterLongestMs: Math.round(took), waterLongestKind: kind });
    }
  }
  /** Since the ground was placed: its longest frame, the frames over 100 ms, and the longest one tile's water took. */
  private readonly stalls = { longestFrameMs: 0, over100ms: 0, waterLongestMs: 0, waterLongestKind: "" };

  /** Draw the tiles the worker has finished: the first of a selection always, the rest within `WET_MS`. */
  private land(): void {
    const until = performance.now() + WET_MS;
    while (this.landing.length) {
      this.landing.shift()!();
      if (performance.now() >= until) break;
    }
  }

  /** A tile's water from its features (`false`: they could not be read): the worker cuts the mask and the depth, the page draws them. */
  private wetObserved(t: TileCoord, tile: Tile, fk: string): void {
    const heights = tile.heights!;
    tile.heights = undefined;
    // Features that could not be read leave the provisional water drawn, if the tile has any.
    if (!this.featuresHeld.get(fk)) return void (tile.water = "failed");
    const level = this.levelAt(t);
    // The mask's cells a side by the tile's zoom (geo-core `maskCells`): the door simplifies each features tile to them.
    const n = maskCells(t.z);
    // The heights go to the worker and come back (the page draws the tile's mesh from them); a view of a larger buffer is copied first.
    const d = heights.data;
    const data = ArrayBuffer.isView(d) && (d.byteOffset !== 0 || d.byteLength !== d.buffer.byteLength) ? Float32Array.from(d as unknown as ArrayLike<number>) : d;
    tile.pending = "observed";
    tile.water = "loading";
    this.wetsInflight++;
    this.water
      .ask({ wet: { t, levelM: level, n, featuresKey: fk, heights: { ...heights, data }, bed: this.bedGrid(t), cudemKey: tile.cudem?.files ? tileKey(t) : undefined } })
      .then(
        (a) => {
          const back = "heights" in a && a.heights ? { ...heights, data: a.heights } : heights;
          if ("error" in a && a.error === "features not held" && "heights" in a) {
            // The worker lost the features (it restarted): asked again, and this tile waits for them with its heights.
            this.featuresHeld.delete(fk);
            this.featuresAsked.delete(fk);
            tile.heights = back;
            tile.water = undefined;
            tile.pending = undefined;
            return;
          }
          this.landing.push(() => {
            tile.pending = undefined;
            if (this.disposed || this.tiles.get(tileKey(t)) !== tile || !tile.mesh) return;
            if (!("mask" in a)) return void (tile.water = "failed");
            this.timedWet("observed", () => {
              this.drawWater(t, tile, back, a.mask, level, a.rg);
              tile.water = a.mask ? "ready" : "none";
            });
          });
        },
        () => {
          tile.pending = undefined;
          tile.water = "failed";
        },
      )
      .finally(() => this.wetsInflight--);
  }

  /** The provisional water of a tile whose features have not come: its sea floor under mean sea level. */
  private floodProvisional(t: TileCoord, tile: Tile, bed: BedGrid): void {
    const level = this.levelAt(t);
    const mask = seaFloorMask(t, 64, level, (latDeg, lonDeg) => gridSample(bed.grid, bed.tile, latDeg, lonDeg), {
      kind: "derived",
      source: "AWS Terrain Tiles (terrarium): the sea floor under mean sea level",
      licence: "open data",
      attribution: TERRARIUM_SOURCE.attribution,
      method: `provisional until OSM's mask: water where the floor lies ${FLOOR_UNDER_M} m or more under the sea's mean level`,
    });
    if (!mask.counts.water) return;
    tile.pending = "provisional";
    this.wetsInflight++;
    this.water
      .ask({ wet: { t, levelM: level, n: mask.n, mask, bed, cudemKey: tile.cudem?.files ? tileKey(t) : undefined } })
      .then(
        (a) => {
          this.landing.push(() => {
            tile.pending = undefined;
            // The observed mask cannot have come first (it waits for this one), but the tile may have gone.
            if (this.disposed || this.tiles.get(tileKey(t)) !== tile || !tile.mesh || !tile.heights || tile.water || !("mask" in a) || !a.mask) return;
            this.timedWet("provisional", () => {
              this.drawWater(t, tile, tile.heights!, a.mask, level, a.rg);
              tile.water = "provisional";
            });
          });
        },
        () => {
          tile.pending = undefined;
        },
      )
      .finally(() => this.wetsInflight--);
  }

  private levelAt(t: TileCoord): number {
    const centre = tileCentre(t);
    return this.levelOf(centre.latDeg, centre.lonDeg).heightM;
  }

  /** The water's surface at the scene's origin (m above the datum): the hour's tide, else mean sea level. */
  waterLevelAtOrigin(): number {
    return this.levelOf(this.geo.origin.latDeg, this.geo.origin.lonDeg).heightM;
  }

  /** The water's surface at a place: the hour's predicted tide where its station's points are held, else mean sea level (`waterLevel` says which). */
  private levelOf(latDeg: number, lonDeg: number) {
    const a = this.tide.answer;
    const mine = a && a.source.stationId === tideStationIdAt(latDeg, lonDeg);
    return waterLevel(latDeg, lonDeg, mine ? { points: a.points as TidePoint[], instantMs: this.tide.instantMs } : undefined);
  }

  /**
   * Ask for the tide at an instant (unix ms): the predicted height at the origin's nearest station (NOAA CO-OPS in the
   * United States, the Hong Kong Observatory in Victoria Harbour), through the platform's water door. Tiles are wetted
   * once it has answered, or after `TIDE_WAIT_MS` at mean sea level, labelled so. Asked once: a tile's surface is
   * drawn at the level it was wetted at.
   */
  setTide(instantMs: number): void {
    if (this.tide.state !== "none" || !Number.isFinite(instantMs)) return;
    this.tide = { state: "pending", instantMs, deadline: performance.now() + TIDE_WAIT_MS, answer: null };
    const { latDeg, lonDeg } = this.geo.origin;
    fetchTide(latDeg, lonDeg, instantMs).then(
      (answer) => {
        if (this.disposed) return;
        // Past the wait, tiles have been drawn at mean sea level: the tide stays the unused answer, and the stats say so.
        this.tide = { ...this.tide, state: "ready", answer: performance.now() < this.tide.deadline ? answer : null };
      },
      () => {
        if (!this.disposed) this.tide = { ...this.tide, state: "failed" };
      },
    );
  }

  /** Draw a tile's surface with its water (or none: dry ground again), and the material that shows it. */
  private drawWater(t: TileCoord, tile: Tile, heights: TileHeights, mask: WaterMask | null, level: number, rg: Uint8Array | null): void {
    if (!tile.mesh) return;
    const wet = mask ? { mask, levelM: level, inland: waterIsInland(heights, mask, level) } : undefined;
    // The surface at mean sea level over the water: the bed under it (3DEP's flattened water, its bathymetry) is not seen.
    const before = tile.mesh.geometry, beforeSkirt = skirtOf(tile.mesh);
    const next = tileMesh(t, heights, this.geo, tile.mesh.material as THREE.Material, wet);
    tile.mesh.geometry = next.geometry;
    const nextSkirt = skirtOf(next);
    if (beforeSkirt) tile.mesh.remove(beforeSkirt), beforeSkirt.geometry.dispose();
    if (nextSkirt) tile.mesh.add(nextSkirt);
    before.dispose();
    tile.grid = sampleGrid(heights, wet);
    tile.drawnRev++;
    tile.maskTexture?.dispose();
    tile.maskTexture = undefined;
    tile.mask = mask ?? undefined;
    if (mask && rg) {
      // The texels are the worker's (./waterJob.ts `maskTexels`): red the mask, green the depth over `DEPTH_CAP_M`.
      const tex = new THREE.DataTexture(rg, mask.n, mask.n, THREE.RGFormat, THREE.UnsignedByteType);
      // The mask's rows run from the north, the uv's v from the south.
      tex.flipY = false;
      tex.magFilter = tex.minFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      tile.maskTexture = tex;
    }
    this.dress(t, tile);
    if (mask) this.learnBody(tile);
  }

  /**
   * What else a dressed tile's material carries, chained after its own (./photorealGround: the night's lights from
   * orbit, ./nightLayer). While it is set a tile is dressed as soon as its mesh is made, photo or not: a city is lit
   * before its daytime picture comes (over Hong Kong 175 bare tiles drew no light at all, 2026-11-07).
   */
  emission: (<M extends THREE.Material>(m: M, t: TileCoord) => M) | null = null;

  /** A tile's material from what it has: its orthophoto, its water, both or neither. */
  private dress(t: TileCoord, tile: Tile): void {
    if (!tile.mesh) return;
    const before = tile.mesh.material as THREE.Material;
    const photo = this.wornTexture(tile);
    if (!photo && !tile.maskTexture && !this.emission) return;
    const lit = <M extends THREE.Material>(m: M) => (this.emission ? this.emission(m, t) : m);
    tile.mesh.material = lit(sinkable(groundMaterial(photo, tile.cut ?? null, tile.maskTexture ?? null, this.waterUniforms, tile.gain), this.sinkUniforms));
    const skirt = skirtOf(tile.mesh);
    if (skirt) skirt.material = tile.mesh.material;
    if (before !== this.material) before.dispose();
  }

  /**
   * The bay's colour: the median of each wet tile's water in its photo (glint and white caps left out), read once a
   * tile, from a cut of 128 px or more.
   */
  private learnBody(tile: Tile): void {
    const photo = this.wornTexture(tile);
    if (!tile.mask || !photo || !tile.cut || tile.bodyRead) return;
    const image = photo.image as ImageBitmap | undefined;
    if (!image || typeof OffscreenCanvas === "undefined") return;
    // The cut of the photo the tile wears: the texture's rows run from the south, as its offset's v does.
    const { offset, scale: s } = tile.cut, w = Math.round(image.width * s), h = Math.round(image.height * s);
    if (w < 128) return;
    tile.bodyRead = true;
    // Read small: the colour is a median, and reading the whole cut back (up to 512 × 512) held a frame.
    const rw = Math.min(w, BODY_READ_PX), rh = Math.min(h, BODY_READ_PX);
    const canvas = new OffscreenCanvas(rw, rh);
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) return;
    g.drawImage(image, offset[0] * image.width, offset[1] * image.height, w, h, 0, 0, rw, rh);
    // The texture was decoded flipped (its rows from the south): turn the mask's rows to match.
    const flipped = { ...tile.mask, mask: flipRows(tile.mask.mask, tile.mask.n) };
    const c = waterBodyColour(g.getImageData(0, 0, rw, rh).data, rw, rh, flipped);
    if (!c) return;
    this.bodies.push(c);
    const med = (k: number) => this.bodies.map((b) => b[k]!).sort((a, b) => a - b)[this.bodies.length >> 1]! / 255;
    this.waterUniforms.waterBody.value.setRGB(med(0), med(1), med(2), THREE.SRGBColorSpace);
  }

  private waterStats(drawn: Tile[], keys: string[]): TerrainStats["water"] {
    const wet = drawn.filter((t) => t.water === "ready");
    const cells = wet.reduce((s, t) => s + t.mask!.n * t.mask!.n, 0);
    const water = wet.reduce((s, t) => s + t.mask!.counts.water, 0);
    const level = this.levelOf(this.geo.origin.latDeg, this.geo.origin.lonDeg);
    const tideNow = this.tide;
    const tideSource = tideNow.answer ? `${tideNow.answer.source.source === "coops" ? "NOAA CO-OPS" : "Hong Kong Observatory"} ${tideNow.answer.source.stationId} ${tideNow.answer.source.stationName}` : level.provenance.source;
    const c =this.waterUniforms.waterBody.value.clone().convertLinearToSRGB();
    const isPending = (t: Tile | undefined) => !!t && (t.water === "loading" || t.water === "provisional" || (!t.water && !!t.heights));
    const pending = keys.filter((k) => isPending(this.tiles.get(k)));
    const held = pending.filter((k) => this.featuresHeld.has(tileKey(waterFeaturesTile(keyTile(k))))).length;
    return {
      tiles: wet.length,
      // Pending: the observed mask has not come (a provisional tile wears its sea floor's meanwhile).
      pending: pending.length,
      waiting: { features: pending.length - held, wetting: held },
      features: {
        asked: this.featuresAsked.size,
        held: this.featuresHeld.size,
        retrying: this.featuresRetry.size,
        inflight: this.waterInflight,
        asking: this.waterAsking && { key: this.waterAsking.key, forS: round((performance.now() - this.waterAsking.since) / 1000, 1) },
      },
      lanes: groundLanes(),
      provisional: drawn.filter((t) => t.water === "provisional").length,
      failed: drawn.filter((t) => t.water === "failed").length,
      share: cells ? round(water / cells, 3) : 0,
      levelM: level.heightM,
      level: level.provenance.method ?? level.provenance.source,
      tide: {
        state: tideNow.answer ? "ready" : tideNow.state === "pending" || tideNow.state === "failed" ? tideNow.state : "mean-sea-level",
        source: tideSource,
        instant: tideNow.state === "none" ? null : new Date(tideNow.instantMs).toISOString(),
        fetchedAt: tideNow.answer?.fetchedAt ?? null,
      },
      bed: { cudemTiles: this.cudemStats.tiles, cudemBlocks: this.cudemStats.blocks, cudemFailed: this.cudemStats.failed },
      mask: wet[0]?.mask?.provenance.method ?? "OSM coastline, water areas and piers; 3DEP shoreline",
      windMps: round(this.wind.speedMps, 1),
      windFrom: this.wind.from,
      roughness: round(this.waterUniforms.waterRoughness.value, 3),
      peakWavelengthM: round((2 * Math.PI) / this.waterUniforms.waterPeakK.value, 1),
      waves: waveProvenance(this.wind.speedMps, this.wind.from).method!,
      bodySrgb: this.bodies.length ? [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)] : null,
    };
  }

  private evict(): void {
    if (this.tiles.size > MAX_KEPT) {
      const old = [...this.tiles.entries()]
        .filter(([k, t]) => !this.drawn.has(k) && t.state !== "loading" && t.water !== "loading")
        .sort((a, b) => a[1].usedAt - b[1].usedAt)
        .slice(0, this.tiles.size - MAX_KEPT);
      for (const [k, t] of old) disposeTile(t, this.material), this.tiles.delete(k);
    }
    if (this.photos.size > MAX_PHOTOS) {
      // A photo a drawn tile wears is kept; its pixels outlive it anyway while a tile's cut of them is drawn.
      const worn = new Set([...this.drawn].map((k) => this.tiles.get(k)?.wears));
      const old = [...this.photos.entries()]
        .filter(([k, p]) => p.state !== "loading" && !worn.has(k))
        .sort((a, b) => a[1].usedAt - b[1].usedAt)
        .slice(0, this.photos.size - MAX_PHOTOS);
      for (const [k, p] of old) p.texture?.dispose(), this.photos.delete(k);
    }
    if (this.aheadHeights.size > 4 * MAX_KEPT) this.aheadHeights.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.water.dispose();
    for (const t of this.tiles.values()) disposeTile(t, this.material);
    this.tiles.clear();
    for (const p of this.photos.values()) p.texture?.dispose();
    this.photos.clear();
    this.sinkUniforms.contactMap.value.dispose();
    this.material.dispose();
    this.group.clear();
    delete this.host.dataset.terrain;
  }
}

function disposeTile(t: Tile, shared: THREE.Material): void {
  t.mesh?.geometry.dispose();
  if (t.mesh) skirtOf(t.mesh)?.geometry.dispose();
  if (t.mesh && t.mesh.material !== shared) (t.mesh.material as THREE.Material).dispose();
  t.maskTexture?.dispose();
}

function flipRows(mask: Uint8Array, n: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let j = 0; j < n; j++) out.set(mask.subarray(j * n, (j + 1) * n), (n - 1 - j) * n);
  return out;
}

type SinkUniforms = {
  sinkCells: { value: THREE.Vector4[] };
  sinkCount: { value: number };
  sinkMm: { value: number };
  contactMap: { value: THREE.Texture };
  contactBox: { value: THREE.Vector4 };
  contactOn: { value: number };
};

/** The design's ground contact as the vertex shader reads it: the height to drape to, and how much (0: the natural ground). */
const CONTACT_DRAPE = /* glsl */ `
uniform sampler2D contactMap;
uniform vec4 contactBox;
uniform float contactOn;
float contactDrape(vec3 world, out float target) {
  target = world.z;
  if (contactOn < 0.5) return 0.0;
  vec2 uv = (world.xy - contactBox.xy) / (contactBox.zw - contactBox.xy);
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return 0.0;
  vec4 c = textureLod(contactMap, uv, 0.0);
  target = c.r;
  // Inside the contact the ground is the pavement's; round it an embankment of 1 in 3 back to the natural ground.
  return c.b * (1.0 - smoothstep(0.0, max(4000.0, 3.0 * abs(c.r - world.z)), c.g));
}
`;

/**
 * The ground's depth sunk under the capture cells: each fragment inside a cell writes the depth of the point `sinkMm`
 * below it, so a splat up to that far under the drawn ground still wins the depth test. Only the depth moves; the
 * colour stays where the ground is. Chained after the material's own shader changes (the water's).
 *
 * And its heights draped to a georeferenced design's ground contact (./groundContact, `TerrainLayer.setContact`): the
 * vertices move, so a design's level yard meets the ground round it and the photo stays on the ground.
 */
function sinkable<M extends THREE.Material>(m: M, u: SinkUniforms): M {
  const before = m.onBeforeCompile.bind(m);
  const key = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => `${key()}|sink`;
  m.onBeforeCompile = (shader, renderer) => {
    before(shader, renderer);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nuniform float sinkMm;\nvarying vec2 vSinkXY;\nvarying vec4 vSinkClip;\n${CONTACT_DRAPE}`)
      .replace(
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>
{ float drapeTo; float drapeW = contactDrape((modelMatrix * vec4(position, 1.0)).xyz, drapeTo); objectNormal = normalize(mix(objectNormal, vec3(0.0, 0.0, 1.0), drapeW)); }`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
{ vec4 drapeAt = modelMatrix * vec4(transformed, 1.0); float drapeTo; float drapeW = contactDrape(drapeAt.xyz, drapeTo); transformed.z += (drapeTo - drapeAt.z) * drapeW; }`,
      )
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
vec4 sinkWorld = modelMatrix * vec4(transformed, 1.0);
vSinkXY = sinkWorld.xy;
vSinkClip = projectionMatrix * viewMatrix * (sinkWorld - vec4(0.0, 0.0, sinkMm, 0.0));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform vec4 sinkCells[${MAX_SINK_CELLS}];\nuniform int sinkCount;\nvarying vec2 vSinkXY;\nvarying vec4 vSinkClip;`)
      .replace(
        "#include <dithering_fragment>",
        `#include <dithering_fragment>
bool sunk = false;
for (int i = 0; i < ${MAX_SINK_CELLS}; i++) {
  if (i >= sinkCount) break;
  vec4 c = sinkCells[i];
  if (vSinkXY.x >= c.x && vSinkXY.y >= c.y && vSinkXY.x <= c.z && vSinkXY.y <= c.w) { sunk = true; break; }
}
gl_FragDepth = sunk ? clamp(0.5 * vSinkClip.z / vSinkClip.w + 0.5, 0.0, 1.0) : gl_FragCoord.z;`,
      );
  };
  return m;
}

type WaterUniforms = {
  waterRoughness: { value: number };
  waterWind: { value: THREE.Vector2 };
  waterPeakK: { value: number };
  waterBody: { value: THREE.Color };
  waterShallow: { value: THREE.Color };
  waterKd: { value: THREE.Vector3 };
  waterTime: { value: number };
  waterBreakM: { value: number };
};

/**
 * The wavenumber (rad/m) of a wind sea's peak: Pierson–Moskowitz's fully developed sea, ωp = 0.877·g/U₁₀ and deep water's
 * k = ω²/g (20 m waves at 5 m/s). A calm (under 0.5 m/s) is taken as 0.5 m/s: its waves are under a pixel at any range.
 */
function wavePeakK(windMps: number): number {
  const g = 9.81, w = (0.877 * g) / Math.max(0.5, windMps);
  return (w * w) / g;
}

/**
 * The waves a pixel can show (GLSL). Sixteen deep-water waves round the downwind direction, from 0.6 to 100 times the peak
 * wavenumber (at 5 m/s: 33 m down to 0.2 m, so an eye 60 m up sees the chop and one 1 km up the swell; with ten waves
 * to 11 times the peak the Presidio's bay from 60 m was a smooth sheet, 2026-11-24), each carrying 4 % of Cox–Munk's slope variance (σ² = roughness⁴; less at and below the peak): a slope
 * spectrum flat per wavenumber band, as a wind sea's saturation range is. A wave shorter than about two pixels fades
 * out and its variance goes back to the microfacet roughness, so the surface keeps Cox–Munk's slopes at every range and
 * the far sea is the sky's Fresnel reflection with the sun's glint spread by the wind. SYNTHETIC: the spectrum's shape
 * is the wind's, the phases are drawn.
 */
const WAVES_GLSL = `
const float WAVE_K[16] = float[16](0.6, 0.85, 1.0, 1.3, 1.8, 2.6, 3.7, 5.3, 7.5, 11.0, 16.0, 23.0, 33.0, 48.0, 70.0, 100.0);
const float WAVE_ANGLE[16] = float[16](-0.5, 0.35, -0.15, 0.6, -0.7, 0.2, 0.9, -0.4, 0.1, -1.0, 0.55, -0.8, 0.3, -0.25, 1.1, -0.6);
const float WAVE_WEIGHT[16] = float[16](0.3, 0.7, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0);
const float WAVE_PHASE[16] = float[16](0.0, 2.1, 4.4, 1.3, 5.7, 3.2, 0.8, 4.9, 2.6, 5.1, 1.9, 3.7, 0.4, 5.4, 2.9, 4.2);
vec2 waveSlope;
float waveVariance;
void seaWaves(vec2 xyM, float footM) {
  footM = max(footM, 1e-4);
  float sigma2 = waterRoughness * waterRoughness * waterRoughness * waterRoughness;
  waveSlope = vec2(0.0);
  waveVariance = 0.0;
  for (int i = 0; i < 16; i++) {
    float k = waterPeakK * WAVE_K[i];
    float c = cos(WAVE_ANGLE[i]), s = sin(WAVE_ANGLE[i]);
    vec2 dir = vec2(waterWind.x * c - waterWind.y * s, waterWind.x * s + waterWind.y * c);
    float shown = 1.0 - smoothstep(0.6, 2.0, k * footM);
    float variance = 0.04 * sigma2 * WAVE_WEIGHT[i];
    float phase = dot(dir, xyM) * k - sqrt(9.81 * k) * waterTime + WAVE_PHASE[i];
    // h = a·cos(phase): the normal's horizontal part, −∇h, is a·k·sin(phase)·dir, and its variance (a·k)²/2.
    waveSlope += shown * sqrt(2.0 * variance) * sin(phase) * dir;
    waveVariance += shown * variance;
  }
}
// The lace of foam: a value noise over the water's metres (geo-core water-surface lace() is the offline render's).
float laceHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float laceNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(laceHash(i), laceHash(i + vec2(1.0, 0.0)), f.x), mix(laceHash(i + vec2(0.0, 1.0)), laceHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// The foam at a depth (0 to 1; geo-core water-surface foamAt()): full at the waterline, none at the breaking depth,
// broken up by the lace. The swash runs up and back: the waterline's depth moves by a third of the breaking depth, each
// 20 m of shore in its own time, and the lace drifts. A pixel wider than the lace's cells takes its mean.
float seaFoam(vec2 xyM, float depthM, float breakM, float footM) {
  float run = 0.35 * breakM * sin(waterTime * 0.9 + 6.2832 * laceNoise(xyM / 23.0));
  float edge = pow(clamp(1.0 - max(depthM + run, 0.0) / breakM, 0.0, 1.0), 1.5);
  float fine = 0.6 * laceNoise(xyM / 1.7 + vec2(0.0, waterTime * 0.15)) + 0.4 * laceNoise(xyM / 0.45 - vec2(waterTime * 0.2, 0.0));
  float laceV = mix(fine, 0.5, smoothstep(0.4, 1.7, footM));
  return clamp(edge * (0.45 + 0.9 * laceV) - 0.1 * (1.0 - edge), 0.0, 1.0);
}
`;

/**
 * The ground's material, with water over a mask: the physical material at the water's IOR (1.333: Fresnel's
 * reflectance, 2 % straight down and nearly all at a grazing angle, of the sky the scene's environment holds and of the
 * sun), the bay's colour in place of the orthophoto, the wind's roughness, and synthetic ripples in the normal. Land
 * keeps the orthophoto at roughness 0.97, where the IOR's specular is lost in the roughness.
 */
function groundMaterial(map: THREE.Texture | null, cut: { offset: [number, number]; scale: number } | null, mask: THREE.DataTexture | null, u: WaterUniforms, gain: { value: THREE.Vector3[] }): THREE.Material {
  const m = new THREE.MeshPhysicalMaterial({
    map,
    color: map ? 0xffffff : 0x8a8f78,
    roughness: 0.97,
    metalness: 0,
    ior: 1.333,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
    side: THREE.DoubleSide,
  });
  // The tile's extent in the shared photo (`photoUv`): uv' = uv · scale + offset, after the map's own transform.
  const photoCut = { value: new THREE.Vector3(cut?.offset[0] ?? 0, cut?.offset[1] ?? 0, cut?.scale ?? 1) };
  const cutUv = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, { photoCut, photoGain: gain });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform vec3 photoCut;\nvarying vec2 vTileUv;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvTileUv = uv;\n#ifdef USE_MAP\nvMapUv = vMapUv * photoCut.z + photoCut.xy;\n#endif");
    // The seams' gain (./groundSeams), from the tile's corners across it, on the photo's land only (the water's own
    // colour is the bay's). GROUND_WETNESS is the water's mask where the tile has water.
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 photoGain[4];\nvarying vec2 vTileUv;\n#ifndef GROUND_WETNESS\n#define GROUND_WETNESS 0.0\n#endif")
      .replace("#include <color_fragment>", `#include <color_fragment>\n#ifdef USE_MAP\n${PHOTO_TO_ALBEDO}\n#endif`);
  };
  if (!mask) {
    m.onBeforeCompile = cutUv;
    return skirtsFaceOut(m, "ground-photo");
  }
  m.onBeforeCompile = (shader) => {
    cutUv(shader);
    Object.assign(shader.uniforms, u, { waterMask: { value: mask } });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vWaterUv;\nvarying vec2 vWaterXY;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvWaterUv = uv;\nvWaterXY = (modelMatrix * vec4(position, 1.0)).xy;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform sampler2D waterMask;
uniform float waterRoughness;
uniform vec2 waterWind;
uniform float waterPeakK;
uniform vec3 waterBody;
uniform vec3 waterShallow;
uniform vec3 waterKd;
uniform float waterTime;
uniform float waterBreakM;
varying vec2 vWaterUv;
varying vec2 vWaterXY;
float wetness;
float foam;
#define GROUND_WETNESS wetness
${WAVES_GLSL}`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
// The mask's rows run north to south; the uv's v runs south to north.
vec2 wet = texture2D(waterMask, vec2(vWaterUv.x, 1.0 - vWaterUv.y)).rg;
wetness = wet.r;
// Green is the depth (m) over ${DEPTH_CAP_M}: Beer-Lambert per channel, the bed's light crossing the water down and up.
vec3 bedLight = exp(-2.0 * waterKd * wet.g * ${DEPTH_CAP_M.toFixed(1)});
diffuseColor.rgb = mix(diffuseColor.rgb, waterBody * (1.0 - bedLight) + waterShallow * bedLight, wetness);
// The shore's foam (SYNTHETIC: where the wind's waves break over the held bed; a tile with no bed held is the deepest
// everywhere and has none): white, and rough, over the water's colour.
foam = wetness * seaFoam(vWaterXY * 0.001, wet.g * ${DEPTH_CAP_M.toFixed(1)}, waterBreakM, length(fwidth(vWaterXY)) * 0.001);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82), foam);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
// Outside any branch: the waves' fade reads the screen's derivatives. The footprint is the view position's, which is
// the surface a pixel covers at any tilt: the world's x and y barely move across a skirt seen edge on, and the waves
// drawn at full strength there lined the sea along every tile's edge (2026-11-07). A skirt wears the waves' mean (the
// whole roughness, no wave): the ground's polygon offset pushes a surface seen at a grazing angle back further than a
// skirt seen face on, so slivers of the next tile's skirt show along a tile's edge, and with one wave's sharp normal
// they mirrored the bright horizon in a thin dotted line across the harbour (the ride's answer frame, 2026-11-07).
float waveFootM = length(fwidth(vViewPosition)) * 0.001;
seaWaves(vWaterXY * 0.001, vSkirt > 0.5 ? 1e3 : waveFootM);
float sigma2Left = max(waterRoughness * waterRoughness * waterRoughness * waterRoughness - waveVariance, 0.003);
roughnessFactor = mix(mix(roughnessFactor, sqrt(sqrt(sigma2Left)), wetness), 1.0, foam);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
// The wind's waves (seaWaves, above), in world Z-up, turned into the view's frame.
vec3 waved = normalize((viewMatrix * vec4(normalize(vec3(waveSlope, 1.0)), 0.0)).xyz);
normal = normalize(mix(normal, waved, wetness * (1.0 - foam)));`,
      );
  };
  return skirtsFaceOut(m, "ground-water");
}

const round = (v: number, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

function keyTile(k: string): TileCoord {
  const [z, x, y] = k.split("/").map(Number);
  return { z: z!, x: x!, y: y! };
}

/** The three.js camera (mm, Z up) as the stream reads it (m, ENU). */
function streamCamera(camera: THREE.PerspectiveCamera): StreamCamera {
  const f = new THREE.Vector3();
  camera.getWorldDirection(f);
  const p = camera.position;
  return {
    position: [p.x / 1000, p.y / 1000, p.z / 1000],
    forward: [f.x, f.y, f.z],
    fovRad: (camera.fov * Math.PI) / 180,
    aspect: camera.aspect || 1,
  };
}

/**
 * A tile's heights from this page's origin: 3DEP from zoom 16 where it covers the tile, terrarium coarser; a tile finer
 * than terrarium's last zoom outside 3DEP takes that zoom's tile, cut to its extent (`cutHeights`).
 */
export async function fetchTileHeights(t: TileCoord): Promise<TileHeights> {
  if (t.z >= DEP3_FROM_ZOOM && dep3Covers(t)) {
    // In centimetres (geo-core heights-code: a fifth of the TIFF's bytes, each height within 0.5 cm of 3DEP's).
    // Outside 3DEP's coverage the door answers 404: that is no tile, and the coarser one stands in.
    const res = await groundFetch("heights", groundDoorPath(DEP3_CM_SOURCE, tileKey(t)));
    if (!res.ok) throw new Error(`3DEP ${tileKey(t)}: HTTP ${res.status}`);
    const { data, width } = decodeHeights(await res.arrayBuffer());
    return { data, px: width, edge: true, source: DEP3_SOURCE.id };
  }
  if (t.z > TERRARIUM_SOURCE.maxZoom) {
    const a = ancestorAt(t, TERRARIUM_SOURCE.maxZoom);
    const k = tileKey(a);
    let held = terrariumHeld.get(k);
    if (!held) {
      held = fetchTerrariumHeights(a);
      held.catch(() => terrariumHeld.delete(k));
      terrariumHeld.set(k, held);
      if (terrariumHeld.size > 32) terrariumHeld.delete(terrariumHeld.keys().next().value!);
    }
    return cutHeights(t, a, await held);
  }
  return fetchTerrariumHeights(t);
}

/** The zoom-15 terrarium tiles the finer tiles under them are being cut from: their children are asked together. */
const terrariumHeld = new Map<string, Promise<TileHeights>>();

/** Tile `t`'s heights cut from its ancestor `a`'s: `CUT_PX` samples a side ON its edges, bilinear between `a`'s samples. */
const CUT_PX = 65;
function cutHeights(t: TileCoord, a: TileCoord, h: TileHeights): TileHeights {
  const k = 2 ** (t.z - a.z), ox = t.x - a.x * k, oy = t.y - a.y * k;
  const at = (i: number, j: number) => h.data[Math.min(h.px - 1, Math.max(0, j)) * h.px + Math.min(h.px - 1, Math.max(0, i))]!;
  const data = new Float32Array(CUT_PX * CUT_PX);
  for (let j = 0; j < CUT_PX; j++)
    for (let i = 0; i < CUT_PX; i++) {
      // The place in `a`'s samples: an edge grid has a sample on each edge, a terrarium tile one at each pixel's centre.
      const u = (ox + i / (CUT_PX - 1)) / k, v = (oy + j / (CUT_PX - 1)) / k;
      const x = h.edge ? u * (h.px - 1) : u * h.px - 0.5, y = h.edge ? v * (h.px - 1) : v * h.px - 0.5;
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      data[j * CUT_PX + i] = (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
    }
  return { data, px: CUT_PX, edge: true, source: h.source };
}

async function fetchTerrariumHeights(t: TileCoord): Promise<TileHeights> {
  // The terrarium PNG coded in decimetres by the door (`terrarium-dm`, geo-core heights-code): 0.4 of its bytes, each
  // height within 5 cm of the PNG's.
  const res = await groundFetch("heights", groundDoorPath(TERRARIUM_DM_SOURCE, tileKey(t)));
  if (!res.ok) throw new Error(`tile ${tileKey(t)}: HTTP ${res.status}`);
  const h = decodeHeights(await res.arrayBuffer());
  return { data: h.data, px: h.width, edge: false, source: TERRARIUM_SOURCE.id };
}

/**
 * A tile's OSM features (water and structures) from this page's origin, in the `water` lane (./groundConnections: one
 * at a time, ahead of the photos): in the photos' lane they waited behind every slow photo, and the ship's ride drew 221
 * of 224 tiles before their water was known, NAIP's baked-in sun glint over the bay as white bands (2026-11-07).
 */
export async function fetchFeaturesTile(t: TileCoord): Promise<ArrayBuffer> {
  // Simplified by the door to an eighth of the finest mask cell that reads it (geo-core features-simplify): a zoom-10
  // tile of the Bay is a third of the bytes.
  const res = await groundFetch("water", groundDoorPath(OSM_WATER_SOURCE, tileKey(t)), AbortSignal.timeout(FEATURES_WAIT_MS));
  if (!res.ok) throw new Error(`features ${tileKey(t)}: HTTP ${res.status}`);
  // The bytes of Overpass's JSON: the water worker parses them (./waterJob.ts), not the page's thread.
  return res.arrayBuffer();
}

/** The imagery of drawn tiles counted by source and date. */
function imageryBy(worn: GroundProvenance[]): TerrainStats["imagery"]["by"] {
  const by = new Map<string, TerrainStats["imagery"]["by"][number]>();
  for (const p of worn) {
    const k = `${p.source}@${p.date ?? ""}@${p.published ?? ""}`;
    const row = by.get(k) ?? { source: p.source, licence: p.licence, attribution: p.attribution, ...(p.date ? { date: p.date } : {}), ...(p.published ? { published: p.published } : {}), tiles: 0 };
    row.tiles++;
    by.set(k, row);
  }
  return [...by.values()];
}

/**
 * A tile's orthophoto from this page's origin, as an sRGB texture carrying its provenance (`texture.userData.provenance`).
 * The source is the tile's place's (`imagerySourceForTile`: NAIP from the Planetary Computer, a national programme, else
 * EOX); when that source does not answer, its fallback (`imageryFallback`: The National Map's NAIP) is asked, with its own
 * catalog. A source whose catalog dates its tiles one by one is asked through the same door (NAIP's items or frames,
 * SWISSIMAGE's 1 km division); a NAIP catalog that holds no flight over the tile gives it to EOX. GSI's tile carries the
 * day GSI published it, which the door says in `X-Ground-Published`.
 */
export async function fetchImageryTexture(t: TileCoord): Promise<THREE.Texture> {
  const first = imagerySourceForTile(t);
  try {
    return await imageryTexture(t, first);
  } catch (e) {
    const fallback = imageryFallback(first);
    if (!fallback) throw e;
    return imageryTexture(t, fallback);
  }
}

async function imageryTexture(t: TileCoord, asked: GroundSource): Promise<THREE.Texture> {
  let source = asked;
  let frame: { date: string } | null | undefined;
  const frames = imageryFramesSource(source);
  // The catalog entry and the photo are asked at once: in turn, each photo took two round trips through the photos'
  // three connections. A tile the catalog puts outside NAIP asks EOX after (the open sea, a border).
  const asking = groundPhoto("photos", groundDoorPath(source, tileKey(t)));
  if (frames) {
    const res = await groundFetch("photos", groundDoorPath(frames, tileKey(t))).catch(() => null);
    // A catalog that does not answer leaves the date unknown, not the tile grey.
    if (res?.ok) {
      frame = imageryFrame(source, await res.json().catch(() => null));
      if (!frame && isNaip(source)) source = EOX_SOURCE;
    }
  }
  const res = source === asked ? await asking : (void asking.then((a) => a.image?.close(), () => null), await groundPhoto("photos", groundDoorPath(source, tileKey(t))));
  if (!res.ok || !res.image) throw new Error(`${source.id} ${tileKey(t)}: HTTP ${res.status}`);
  const day = res.headers.get("x-ground-published");
  const published = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined;
  // Decoded where it was asked (the ground worker), rows from the south.
  const texture = new THREE.Texture(res.image as unknown as HTMLImageElement);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.flipY = false;
  texture.needsUpdate = true;
  texture.userData.provenance = imageryProvenance(source, frame, published);
  return texture;
}

/** The sample of a heights grid at (u, v) in 0–1: nearest pixel centre, or nearest edge-aligned sample. */
const sampleAt = tileSampleAt;

/** Water whose ground stands this far over the sea's level (the median of a tile's water cells) is not the sea's (m). */
export const INLAND_OVER_M = 5;

/**
 * Whether a tile's water is a river's or a lake's, not the sea's: the ground under its water cells (their median)
 * stands `INLAND_OVER_M` over the sea's level. The sea's floor and a hydro-flattened bay are at or under it.
 */
export function waterIsInland(h: TileHeights, mask: Pick<WaterMask, "n" | "mask">, levelM: number): boolean {
  const n = mask.n, step = Math.max(1, Math.floor(n / 64)), found: number[] = [];
  for (let j = 0; j < n; j += step) for (let i = 0; i < n; i += step) if (mask.mask[j * n + i]) found.push(sampleAt(h, (i + 0.5) / n, (j + 0.5) / n));
  if (!found.length) return false;
  found.sort((p, q) => p - q);
  return found[found.length >> 1]! > levelM + INLAND_OVER_M;
}

/**
 * The surface over a place in a tile: the sea at its level where the mask says water, else the ground. A river's or a
 * lake's surface (`inland`) is the ground's own height there, which is what the elevation's survey measured. Drawn at
 * the sea's level, the Daiya at Nikko (540 m up) was a slot 540 m deep, and its far side a row of tall brown slabs
 * along the railway (2026-11-24, `docs/research/matrix-photoreal/round-4/nikko-river-before.jpg`).
 */
export type Wet = { mask: Pick<WaterMask, "n" | "mask">; levelM: number; inland?: boolean };
export function surfaceAt(h: TileHeights, u: number, v: number, wet?: Wet): number {
  if (wet && !wet.inland) {
    const n = wet.mask.n;
    if (wet.mask.mask[Math.min(n - 1, Math.floor(v * n)) * n + Math.min(n - 1, Math.floor(u * n))]) return wet.levelM;
  }
  return sampleAt(h, u, v);
}

/** A tile's elevations at the GRID×GRID points its mesh samples (the same rule as `tileMesh`). */
function sampleGrid(h: TileHeights, wet?: Wet): Float32Array {
  const grid = new Float32Array(GRID * GRID);
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) grid[j * GRID + i] = surfaceAt(h, i / (GRID - 1), j / (GRID - 1), wet);
  return grid;
}

/**
 * One tile as a GRID×GRID mesh from edge to edge (so neighbours at one zoom share their edge vertices), each vertex
 * placed by geodetic → ENU at its own elevation, with the texture coordinate of its place in the tile's orthophoto,
 * plus a skirt hanging below each edge that hides the cracks where a tile meets a coarser one. Positions are relative
 * to the tile's centre: a float32 vertex 30 km from the origin in mm would lose its millimetres.
 */
function tileMesh(t: TileCoord, heights: TileHeights, geo: GeoReference, material: THREE.Material, wet?: Wet, floorM?: number): THREE.Mesh {
  const nw = tileNorthWest(t), se = tileNorthWest({ z: t.z, x: t.x + 1, y: t.y + 1 });
  const centre = geodeticToEnu(tileCentre(t), geo.origin);
  const n = GRID;
  const positions: number[] = [];
  const uvs: number[] = [];
  const at = (i: number, j: number, drop = 0) => {
    const u = i / (n - 1), v = j / (n - 1);
    // Mercator y is linear in the tile, latitude is not: interpolate in y, then convert.
    const yMerc = t.y + v;
    const latDeg = (Math.atan(Math.sinh(Math.PI * (1 - (2 * yMerc) / 2 ** t.z))) * 180) / Math.PI;
    const lonDeg = nw.lonDeg + (se.lonDeg - nw.lonDeg) * u;
    // `floorM`: nothing is drawn under it (a tile whose water is not known yet: its sea floor is not shown).
    const s = surfaceAt(heights, u, v, wet);
    const e = (floorM === undefined ? s : Math.max(s, floorM)) - drop;
    const p = geodeticToEnu({ latDeg, lonDeg, heightM: e }, geo.origin);
    positions.push((p[0] - centre[0]) * 1000, (p[1] - centre[1]) * 1000, (p[2] - centre[2]) * 1000);
    // The orthophoto's rows run north → south too, and Web-Mercator y is linear in its pixels.
    uvs.push(u, 1 - v);
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) at(i, j);
  const indices: number[] = [];
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      // Rows run north → south, so this winding faces up.
      indices.push(a, c, b, b, c, d);
    }
  // The skirt: each edge's vertices again, dropped by a fraction of the tile's width, joined to the edge.
  const drop = (Math.abs(geodeticToEnu({ ...se, heightM: 0 }, geo.origin)[0] - geodeticToEnu({ ...nw, heightM: 0 }, geo.origin)[0]) || 1000) * 0.03;
  const edges: number[][] = [
    Array.from({ length: n }, (_, i) => i),
    Array.from({ length: n }, (_, i) => (n - 1) * n + i),
    Array.from({ length: n }, (_, j) => j * n),
    Array.from({ length: n }, (_, j) => j * n + n - 1),
  ];
  const skirt: number[] = [];
  /** Each skirt vertex and the edge vertex it hangs from. */
  const hangs: Array<[number, number]> = [];
  // Each skirt faces out of its tile, and is drawn only from outside (`skirtsFaceOut`): a crack shows a neighbour's
  // skirt from outside. The north and east edges run the other way round the tile.
  edges.forEach((edge, e) => {
    const base = positions.length / 3, outward = e === 1 || e === 2;
    for (const k of edge) at(k % n, Math.floor(k / n), drop);
    edge.forEach((k, s) => hangs.push([base + s, k]));
    for (let s = 0; s < n - 1; s++)
      if (outward) skirt.push(edge[s]!, base + s, edge[s + 1]!, edge[s + 1]!, base + s, base + s + 1);
      else skirt.push(edge[s]!, edge[s + 1]!, base + s, edge[s + 1]!, base + s + 1, base + s);
  });
  const position = new THREE.Float32BufferAttribute(positions, 3), uv = new THREE.Float32BufferAttribute(uvs, 2);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", position);
  geometry.setAttribute("uv", uv);
  // The surface's normals from its own triangles, and each skirt vertex lit as the edge it hangs from. With the skirt's
  // vertical triangles in the sum, every edge vertex leaned 45° outward and each tile was outlined by a dark line
  // (the ride's frames, 2026-11-07).
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const normal = geometry.getAttribute("normal") as THREE.BufferAttribute;
  for (const [s, e] of hangs) normal.setXYZ(s, normal.getX(e), normal.getY(e), normal.getZ(e));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(centre[0] * 1000, centre[1] * 1000, centre[2] * 1000);
  mesh.name = `terrain ${tileKey(t)}`;
  mesh.userData.terrainTile = tileKey(t);
  mesh.receiveShadow = true;
  mesh.castShadow = t.z >= 14;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  // The skirt is its own mesh on the same vertices, and casts no shadow: a skirt is tens of metres deep (3 % of a
  // tile's width), and under a low sun its shadow lay in long stripes across the neighbouring tiles (the bay at
  // Sausalito, browser_matrix_splats, 2026-11-03).
  const skirtGeometry = new THREE.BufferGeometry();
  skirtGeometry.setAttribute("position", position);
  skirtGeometry.setAttribute("uv", uv);
  skirtGeometry.setAttribute("normal", geometry.getAttribute("normal"));
  skirtGeometry.setAttribute("skirt", new THREE.Float32BufferAttribute(new Float32Array(positions.length / 3).fill(1), 1));
  skirtGeometry.setIndex(skirt);
  const skirtMesh = new THREE.Mesh(skirtGeometry, material);
  skirtMesh.name = SKIRT;
  // Nor does it take one: it is lit as the edge it hangs from, and its own tile stands over it.
  skirtMesh.receiveShadow = false;
  skirtMesh.castShadow = false;
  skirtMesh.matrixAutoUpdate = false;
  mesh.add(skirtMesh);
  return mesh;
}

const SKIRT = "terrain skirt";

/**
 * A ground material that draws a skirt only from outside its tile. A skirt's top row lies on its tile's edge, so it
 * shows along the edge wherever depth lets it; seen from behind on a double-sided material its normal turns down and it
 * draws unlit: the long dark lines along tile edges across the bay in the ship's ride (2026-11-07), on the edges whose
 * skirts faced the camera's way. A skirt vertex carries `skirt` = 1; the surface has no such attribute and reads 0.
 */
function skirtsFaceOut<M extends THREE.Material>(m: M, key: string): M {
  const before = m.onBeforeCompile.bind(m);
  m.customProgramCacheKey = () => key;
  m.onBeforeCompile = (shader, renderer) => {
    before(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float skirt;\nvarying float vSkirt;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvSkirt = skirt;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vSkirt;")
      .replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\nif (vSkirt > 0.5 && !gl_FrontFacing) discard;");
  };
  return m;
}
/** The bay's colour is read from at most this many pixels a side of a tile's photo. */
const BODY_READ_PX = 64;
/** CUDEM's blocks are read for tiles of this zoom and finer, two tiles at a time. */
const CUDEM_MIN_ZOOM = 14;
const CUDEM_AT_ONCE = 2;

/**
 * The photo's colour as the ground's albedo (./groundMeter `PHOTO_EXPOSURE`): the seams' gain on the land, then each
 * channel un-developed through three's ACES Filmic fit (y = (x(x + a) − b) / (x(cx + d) + e) solved for x, at three's
 * own 1/0.6 before it) at the picture value albedo 1 has under the light's exposure. The bay's colour is read from the
 * photos too, so it is un-developed with them.
 */
const PHOTO_TO_ALBEDO = `diffuseColor.rgb *= mix(mix(mix(photoGain[0], photoGain[1], vTileUv.x), mix(photoGain[2], photoGain[3], vTileUv.x), vTileUv.y), vec3(1.0), GROUND_WETNESS);
${PHOTO_ALBEDO_GLSL}`;

/**
 * Seams: the time (ms) a selection may spend reading tiles' sides (each a draw of the photo into 16 × 16 and a read
 * back). A count of 24 a selection held the page's thread over Hong Kong, where a warm cache brings many photos at
 * once: the canvas stopped drawing and a save never finished (2026-11-07).
 */
const STRIPS_MS = 4;
const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const EPS = 1e-6;
/** Where a side's neighbour is, in the tile's own units (x east, y south, from its north-west corner). */
const SIDE_POINT: Record<Side, [number, number]> = { n: [0.5, -EPS], s: [0.5, 1 + EPS], w: [-EPS, 0.5], e: [1 + EPS, 0.5] };
/** The four points round each corner (the tile's own among them). */
const CORNER_POINTS: Record<Corner, Array<[number, number]>> = Object.fromEntries(
  CORNERS.map((c) => {
    const x = c.endsWith("e") ? 1 : 0, y = c.startsWith("s") ? 1 : 0;
    return [c, [[x - EPS, y - EPS], [x + EPS, y - EPS], [x - EPS, y + EPS], [x + EPS, y + EPS]]];
  }),
) as Record<Corner, Array<[number, number]>>;

/** The drawn tile (its key) at a point given in tile `t`'s own units, or undefined. */
function drawnAt(drawn: ReadonlySet<string>, t: TileCoord, [u, v]: [number, number]): string | undefined {
  const x = t.x + u, y = t.y + v;
  for (let z = VIEW_MAX_ZOOM; z >= 0; z--) {
    const f = 2 ** (z - t.z);
    const k = `${z}/${Math.floor(x * f)}/${Math.floor(y * f)}`;
    if (drawn.has(k)) return k;
  }
  return undefined;
}
/** A tile's skirt mesh (`tileMesh`): it shares the tile's material and is replaced with its geometry. */
const skirtOf = (mesh: THREE.Mesh) => mesh.children.find((c) => c.name === SKIRT) as THREE.Mesh | undefined;
