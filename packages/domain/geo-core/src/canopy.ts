// TREES FROM LIDAR — a canopy height model from USGS 3DEP point clouds, and the trees it holds, for the photoreal
// ground (docs/worlds-and-runs.md § the Matrix's photoreal ground).
//
// The points are 3DEP's (public domain, Entwine Point Tiles on AWS Open Data, in EPSG:3857). The canopy height is the
// highest non-ground, non-building, non-noise return in a cell minus the lowest ground return near it; a tree is a
// local maximum of that height at least `minTreeM` tall, found with a window that grows with the tree (taller trees
// have wider crowns). Each tree is DERIVED from observed points and says so: its position and height are measured,
// its crown radius is the allometric rule `crownRadiusM`, and a renderer draws its foliage, which is not observed.
//
// Pure: EPT key arithmetic, LAS record parsing, rasters and maxima. Decompressing LAZ is the caller's (laz-perf in
// the viewer): this module reads the decompressed point records.

import type { GroundProvenance } from "./ground-sources.js";
import { USGS_LIDAR_SOURCE, latToMerc, lonToMerc, mercToLat, mercToLon, tileMercatorBounds } from "./ground-sources.js";
import { LIDAR_SURVEY_ROWS } from "./lidar-surveys.js";

// ── Entwine Point Tiles ─────────────────────────────────────────────────────────────────────────────────────────

/** What `ept.json` says that this module uses. */
export interface EptInfo {
  /** The octree's cube: [minX, minY, minZ, maxX, maxY, maxZ], EPSG:3857 metres and metres of height. */
  bounds: [number, number, number, number, number, number];
  span: number;
  points: number;
  dataType: string;
}

export interface EptKey {
  d: number;
  x: number;
  y: number;
  z: number;
}

export function eptKeyText(k: EptKey): string {
  return `${k.d}-${k.x}-${k.y}-${k.z}`;
}

export function parseEptKey(s: string): EptKey {
  const [d, x, y, z] = s.split("-").map(Number);
  return { d: d!, x: x!, y: y!, z: z! };
}

/** A node's box: [minX, minY, minZ, maxX, maxY, maxZ]. */
export function eptNodeBounds(info: EptInfo, k: EptKey): [number, number, number, number, number, number] {
  const [x0, y0, z0, x1, y1, z1] = info.bounds;
  const s = 2 ** k.d;
  const w = (x1 - x0) / s, h = (y1 - y0) / s, t = (z1 - z0) / s;
  return [x0 + k.x * w, y0 + k.y * h, z0 + k.z * t, x0 + (k.x + 1) * w, y0 + (k.y + 1) * h, z0 + (k.z + 1) * t];
}

/** The spacing of points a node of depth `d` holds (m in EPSG:3857): the cube's width over the span, halved per depth. */
export function eptSpacing(info: EptInfo, d: number): number {
  return (info.bounds[3] - info.bounds[0]) / info.span / 2 ** d;
}

/** The shallowest depth whose points are at most `spacingM` apart (EPSG:3857 metres). */
export function eptDepthFor(info: EptInfo, spacingM: number): number {
  let d = 0;
  while (eptSpacing(info, d) > spacingM && d < 24) d++;
  return d;
}

function children(k: EptKey): EptKey[] {
  const out: EptKey[] = [];
  for (let i = 0; i < 8; i++) out.push({ d: k.d + 1, x: k.x * 2 + (i & 1), y: k.y * 2 + ((i >> 1) & 1), z: k.z * 2 + ((i >> 2) & 1) });
  return out;
}

/**
 * The nodes to read for a box [minX, minY, maxX, maxY] (EPSG:3857) down to `maxDepth`, from the hierarchy pages loaded
 * so far (`hierarchy`: key → point count, where −1 marks a node whose subtree is its own page). Returns the nodes with
 * points that meet the box, and the pages still to load before the answer is complete.
 */
export function eptNodesFor(
  info: EptInfo,
  hierarchy: ReadonlyMap<string, number>,
  box: [number, number, number, number],
  maxDepth: number,
): { nodes: string[]; pages: string[] } {
  const nodes: string[] = [], pages: string[] = [];
  const walk = (k: EptKey) => {
    if (k.d > maxDepth) return;
    const b = eptNodeBounds(info, k);
    if (b[3] < box[0] || b[0] > box[2] || b[4] < box[1] || b[1] > box[3]) return;
    const key = eptKeyText(k);
    const n = hierarchy.get(key);
    if (n === undefined) return;
    if (n === -1) {
      pages.push(key);
      return;
    }
    if (n > 0) nodes.push(key);
    for (const c of children(k)) walk(c);
  };
  walk({ d: 0, x: 0, y: 0, z: 0 });
  return { nodes, pages };
}

// ── LAS records ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface LasHeader {
  pointFormat: number;
  recordLength: number;
  count: number;
  scale: [number, number, number];
  offset: [number, number, number];
}

/** The parts of a LAS (or LAZ) file's public header block a point reader needs. */
export function readLasHeader(bytes: Uint8Array): LasHeader {
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "LASF") throw new Error("not a LAS file: no LASF signature");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minor = bytes[25]!;
  const legacy = dv.getUint32(107, true);
  const count = minor >= 4 && legacy === 0 ? Number(dv.getBigUint64(247, true)) : legacy;
  return {
    // The two high bits mark LAZ compression; the format is the rest.
    pointFormat: bytes[104]! & 0x3f,
    recordLength: dv.getUint16(105, true),
    count,
    scale: [dv.getFloat64(131, true), dv.getFloat64(139, true), dv.getFloat64(147, true)],
    offset: [dv.getFloat64(155, true), dv.getFloat64(163, true), dv.getFloat64(171, true)],
  };
}

/** One point: position (EPSG:3857 m, height m), ASPRS class, return number and number of returns. */
export interface LidarPoint {
  x: number;
  y: number;
  z: number;
  cls: number;
  ret: number;
  returns: number;
}

/** One decompressed point record. Formats 0–5 pack the returns in 3 bits; 6–10 in 4, with the class a byte later. */
export function readLasPoint(h: LasHeader, rec: Uint8Array): LidarPoint {
  const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  const x = dv.getInt32(0, true) * h.scale[0] + h.offset[0];
  const y = dv.getInt32(4, true) * h.scale[1] + h.offset[1];
  const z = dv.getInt32(8, true) * h.scale[2] + h.offset[2];
  const b = rec[14]!;
  if (h.pointFormat >= 6) return { x, y, z, ret: b & 0x0f, returns: b >> 4, cls: rec[16]! };
  return { x, y, z, ret: b & 0x07, returns: (b >> 3) & 0x07, cls: rec[15]! & 0x1f };
}

/** ASPRS classes: 2 ground, 6 building, 7 low noise, 9 water, 17 bridge deck, 18 high noise. */
export const LAS_CLASS = { ground: 2, building: 6, lowNoise: 7, water: 9, bridgeDeck: 17, highNoise: 18 } as const;

/**
 * The classes a crown's return can carry: never classified (0), unclassified (1), low, medium and high vegetation
 * (3–5), and overlap (12, a class before LAS 1.4). Every other class is something the survey named that is not a
 * tree: a building (6), water (9), a rail or a road (10, 11), a wire or a tower (13–16), a bridge deck (17), an
 * overhead structure (19), and the 3DEP specification's ignored ground, snow and temporal exclusion (20–22). CA
 * San Francisco 2023 classes the Golden Gate Bridge's deck 17: read as vegetation, it was crowns 60 m tall.
 */
export const CANOPY_CLASSES: ReadonlySet<number> = new Set([0, 1, 3, 4, 5, 12]);

// ── the canopy height model ─────────────────────────────────────────────────────────────────────────────────────

/** A raster over a box in EPSG:3857: `n × n` cells, rows from the north. */
export interface CanopyRaster {
  box: [number, number, number, number];
  n: number;
  /** Canopy height (m) above the ground, blurred 3 × 3 (what tops are found in); 0 where nothing stands. */
  chm: Float32Array;
  /** The same before the blur: what a tree's height is read from, so the blur does not lower a crown. */
  chmRaw: Float32Array;
  /** The ground (m), interpolated where no ground return fell. */
  ground: Float32Array;
  /** Cells with at least one point. */
  covered: number;
  points: number;
}

/**
 * The canopy height model of the points over `box`, at `n × n` cells. `excluded(x, y)` marks places whose points are
 * not vegetation whatever their class says (a building's footprint), so a roof is never a tree.
 */
export function canopyRaster(
  points: Iterable<LidarPoint>,
  box: [number, number, number, number],
  n: number,
  excluded: (x: number, y: number) => boolean = () => false,
): CanopyRaster {
  const grid = new CanopyGrid(box, n, excluded);
  for (const p of points) grid.add(p);
  return grid.finish();
}

/**
 * The canopy model built one point at a time, so a tile's millions of points are never held at once: `add` each
 * decompressed point, then `finish`. The exclusion is asked once per cell.
 */
export class CanopyGrid {
  private readonly top: Float32Array;
  private readonly ground: Float32Array;
  private readonly mask: Int8Array;
  private readonly cw: number;
  private readonly ch: number;
  private count = 0;

  readonly box: [number, number, number, number];
  readonly n: number;
  private readonly excluded: (x: number, y: number) => boolean;

  // Fields, not parameter properties: Node's own type stripping reads this file in the local host.
  constructor(box: [number, number, number, number], n: number, excluded: (x: number, y: number) => boolean = () => false) {
    this.box = box;
    this.n = n;
    this.excluded = excluded;
    this.top = new Float32Array(n * n).fill(-Infinity);
    this.ground = new Float32Array(n * n).fill(Infinity);
    this.mask = new Int8Array(n * n).fill(-1);
    this.cw = (box[2] - box[0]) / n;
    this.ch = (box[3] - box[1]) / n;
  }

  add(p: LidarPoint): void {
    const { n, box } = this;
    const i = Math.floor((p.x - box[0]) / this.cw), j = Math.floor((box[3] - p.y) / this.ch);
    if (i < 0 || j < 0 || i >= n || j >= n) return;
    if (p.cls === LAS_CLASS.lowNoise || p.cls === LAS_CLASS.highNoise) return;
    this.count++;
    const c = j * n + i;
    if (p.cls === LAS_CLASS.ground) {
      if (p.z < this.ground[c]!) this.ground[c] = p.z;
      return;
    }
    if (!CANOPY_CLASSES.has(p.cls)) return;
    if (this.mask[c] === -1) this.mask[c] = this.excluded(box[0] + (i + 0.5) * this.cw, box[3] - (j + 0.5) * this.ch) ? 1 : 0;
    if (this.mask[c] === 1) return;
    if (p.z > this.top[c]!) this.top[c] = p.z;
  }

  finish(): CanopyRaster {
    const { n, top, ground } = this;
    let covered = 0;
    for (let c = 0; c < n * n; c++) if (Number.isFinite(top[c]!) || Number.isFinite(ground[c]!)) covered++;
    fillGaps(ground, n);
    const chm = new Float32Array(n * n);
    for (let c = 0; c < n * n; c++) {
      const h = Number.isFinite(top[c]!) && Number.isFinite(ground[c]!) ? top[c]! - ground[c]! : 0;
      chm[c] = h > 0 ? h : 0;
    }
    return { box: this.box, n, chm: smooth3(chm, n), chmRaw: chm, ground, covered, points: this.count };
  }
}

/** Fill cells with no value (Infinity) from their filled neighbours, ring by ring. A raster with no value stays so. */
function fillGaps(r: Float32Array, n: number): void {
  for (let pass = 0; pass < n; pass++) {
    let changed = false;
    const next = r.slice();
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const c = j * n + i;
        if (Number.isFinite(r[c]!)) continue;
        let s = 0, k = 0;
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++) {
            const a = i + di, b = j + dj;
            if (a < 0 || b < 0 || a >= n || b >= n) continue;
            const v = r[b * n + a]!;
            if (Number.isFinite(v)) (s += v), k++;
          }
        if (k) (next[c] = s / k), (changed = true);
      }
    r.set(next);
    if (!changed) break;
  }
}

/** A 3 × 3 binomial blur: one return poking through a crown is not its own tree. */
export function smooth3(r: Float32Array, n: number): Float32Array {
  const out = new Float32Array(n * n);
  const W = [1, 2, 1];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let s = 0, w = 0;
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const a = i + di, b = j + dj;
          if (a < 0 || b < 0 || a >= n || b >= n) continue;
          const k = W[di + 1]! * W[dj + 1]!;
          s += r[b * n + a]! * k;
          w += k;
        }
      out[j * n + i] = s / w;
    }
  return out;
}

// ── trees ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Tree {
  /** EPSG:3857 metres. */
  x: number;
  y: number;
  /** The ground under the tree (m, the point cloud's heights). */
  groundZ: number;
  heightM: number;
  crownRadiusM: number;
  /** `crownFill` at the top: 0–1. */
  fill: number;
  /** The crown's shape where a source says it (a mapped leaf type, genus or scrub); else the tile's land cover gives it. */
  shape?: CrownShape;
  /** What the tree is, where its source says (a mapped tree is observed, a made-up one synthetic); else the tile's source does. */
  origin?: TreeOrigin;
}

/** How a renderer draws a crown. `round` is the one ellipsoid every crown was: no leaf type or genus is known. */
export type CrownShape = "round" | "conifer" | "broadleaf" | "palm" | "shrub";

/**
 * Whether one tree is measured, derived or made up. `derived`: found in measured returns or a model's estimate, its
 * foliage drawn. `observed`: a mapper recorded this tree where it stands (its height only where the map tags one).
 * `synthetic`: made up (a wood's fill, a scrub's shrubs, the trees along a mapped row, whose spacing nobody recorded).
 */
export type TreeOrigin = "derived" | "observed" | "synthetic";

/** A crown's radius (m) from a tree's height: a linear allometry, kept between 1.5 and 9 m. A rule, not a measurement. */
export function crownRadiusM(heightM: number): number {
  return Math.min(9, Math.max(1.5, 0.8 + 0.13 * heightM));
}

export interface TreeOptions {
  /** The shortest canopy counted as a tree (m); lower is shrub. */
  minTreeM: number;
  /** EPSG:3857 metres per ground metre at the place (1/cos φ): a window in ground metres is this many cells wider. */
  mercatorScale: number;
}

/**
 * The trees of a canopy model: each cell at least `minTreeM` tall that is the highest within a window of its crown's
 * radius (in ground metres). Ties keep the first cell in raster order.
 */
export function detectTrees(r: CanopyRaster, options: Partial<TreeOptions> = {}): Tree[] {
  const o: TreeOptions = { minTreeM: 3, mercatorScale: 1, ...options };
  const { n, chm, ground, box } = r;
  const cw = (box[2] - box[0]) / n;
  const groundCell = cw / o.mercatorScale;
  const trees: Tree[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const h = chm[j * n + i]!;
      if (h < o.minTreeM) continue;
      const rad = Math.max(1, Math.round((crownRadiusM(h) * 0.75) / groundCell));
      let top = true;
      for (let dj = -rad; dj <= rad && top; dj++)
        for (let di = -rad; di <= rad; di++) {
          if (!di && !dj) continue;
          if (di * di + dj * dj > rad * rad) continue;
          const a = i + di, b = j + dj;
          if (a < 0 || b < 0 || a >= n || b >= n) continue;
          const v = chm[b * n + a]!;
          if (v > h || (v === h && b * n + a < j * n + i)) {
            top = false;
            break;
          }
        }
      if (!top) continue;
      // The height is the highest unblurred cell at the top: the blur finds the top, it does not measure it.
      let raw = 0;
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const a = i + di, b = j + dj;
          if (a >= 0 && b >= 0 && a < n && b < n) raw = Math.max(raw, r.chmRaw[b * n + a]!);
        }
      trees.push({
        x: box[0] + (i + 0.5) * cw,
        y: box[3] - (j + 0.5) * cw,
        groundZ: ground[j * n + i]!,
        heightM: raw,
        crownRadiusM: crownRadiusM(raw),
        fill: crownFill(r, i, j, raw, groundCell),
      });
    }
  return trees;
}

/**
 * The share of the cells near a top whose unblurred canopy reaches half its height: what the returns say about a
 * crown's width. A crown fills its top (a redwood's narrow spire fills most of a disc of half its crown radius); a mast,
 * a pole or a cable is returns in one cell or one line of cells, and fills a few per cent. Cells outside the raster
 * are not counted.
 */
export function crownFill(r: CanopyRaster, i: number, j: number, heightM: number, groundCellM: number): number {
  const { n, chmRaw } = r;
  const rad = Math.max(1.5, (0.5 * crownRadiusM(heightM)) / groundCellM);
  const R = Math.ceil(rad);
  let inside = 0, high = 0;
  for (let dj = -R; dj <= R; dj++)
    for (let di = -R; di <= R; di++) {
      if ((!di && !dj) || di * di + dj * dj > rad * rad) continue;
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= n || b >= n) continue;
      inside++;
      if (chmRaw[b * n + a]! >= 0.5 * heightM) high++;
    }
  return inside ? high / inside : 0;
}

/** The provenance of trees found in a survey's points: derived, with the rule, and the survey's year where its name gives one. */
export function treeProvenance(dataset: string, cellM: number): GroundProvenance {
  const year = surveyYear(dataset);
  return {
    kind: "derived",
    source: `${USGS_LIDAR_SOURCE.name}: ${dataset}`,
    licence: USGS_LIDAR_SOURCE.licence,
    attribution: USGS_LIDAR_SOURCE.attribution,
    ...(year ? { date: String(year) } : {}),
    method:
      `local maxima of a canopy height model (highest vegetation return − lowest ground return, ${cellM.toFixed(1)} m cells, ` +
      `3 × 3 blur), at least 3 m tall; crown radius by the allometric rule 0.8 + 0.13·h (1.5–9 m), not measured`,
  };
}

// ── a tile's trees, end to end ──────────────────────────────────────────────────────────────────────────────────

/**
 * The year a survey's name gives: the last four-digit year in it (`USGS_LPC_CA_NoCal_Wildfires_B5b_QL1_2018`), else the
 * fiscal-year code the USGS ends newer names with (`AZ_Mohave_1_D23` is 2023), else 0 (undated, so the oldest).
 */
export function surveyYear(name: string): number {
  const years = [...name.matchAll(/(?:^|_)((?:19|20)\d\d)(?=_|$)/g)];
  if (years.length) return Number(years.at(-1)![1]);
  const code = /_[A-Z](\d\d)$/.exec(name);
  return code ? 2000 + Number(code[1]) : 0;
}

export interface LidarSurvey {
  name: string;
  /** From the name (`surveyYear`); 0 where it gives none. */
  year: number;
}

function inRingLonLat(ring: readonly number[], lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i]!, yi = ring[i + 1]!, xj = ring[j]!, yj = ring[j + 1]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The USGS 3DEP LiDAR surveys whose footprint holds a place, newest first (the same year: by name, so the answer is
 * stable). The footprints are every work unit of the bucket (./lidar-surveys.ts, simplified to about 2 km), so a place
 * at a survey's edge may be named a survey that has no points there: `treesForTile` goes on to the next.
 */
export function lidarSurveysFor(latDeg: number, lonDeg: number): LidarSurvey[] {
  const out: LidarSurvey[] = [];
  for (const [name, [w, s, e, n], rings] of LIDAR_SURVEY_ROWS) {
    if (lonDeg < w || lonDeg > e || latDeg < s || latDeg > n) continue;
    if (rings.some((r) => inRingLonLat(r, lonDeg, latDeg))) out.push({ name, year: surveyYear(name) });
  }
  return out.sort((a, b) => b.year - a.year || (a.name < b.name ? 1 : -1));
}

/** A survey or file the bucket does not hold or the door cannot read (HTTP 404, points that are not LAZ): the next source is tried. */
export class LidarUnavailable extends Error {}

/** The I/O a tile's trees need, given by the caller: a dataset's files (cached by the door), and a LAZ decoder. */
export interface LidarIo {
  /** `ept.json` or `ept-hierarchy/<key>.json` of the dataset, parsed. */
  json(dataset: string, file: string): Promise<unknown>;
  /** `ept-data/<key>.laz` of the dataset. */
  laz(dataset: string, file: string): Promise<Uint8Array>;
  /** Each decompressed point record of a LAZ file, in order. */
  decode(laz: Uint8Array, each: (record: Uint8Array) => void): void;
}

/** Where a tile's trees came from: the LiDAR, a canopy height model, or the land cover; null where none gave any. */
export type TreeSourceId = "usgs-lidar" | "canopy-height" | "land-cover";

/** [lat, lon, ground (m), height (m), crown radius (m), crown shape, origin] */
export type TreeTuple = [number, number, number, number, number, CrownShape, TreeOrigin];

/** One tile's trees, with where they came from. */
export interface TreesTile {
  tile: { z: number; x: number; y: number };
  /** The survey the trees were found in, or null when no survey's points gave them. */
  dataset: string | null;
  /** Which source the trees are from. Every tree of a tile has this tile's source, date and kind (`provenance.kind`: derived or synthetic). */
  treeSource: TreeSourceId | null;
  provenance: GroundProvenance | null;
  /** The surveys over the tile that were passed over, newest first, and why (the bucket lacks them, or they hold no points there). */
  passedOver: Array<{ survey: string; why: string }>;
  cellM: number;
  depth: number;
  nodes: number;
  points: number;
  lazBytes: number;
  trees: TreeTuple[];
  /**
   * The trees OSM maps (single trees, rows, scrub: ./mapped-trees.ts) that the tile gained beyond its main source's, with
   * their own provenance (ODbL, credited): null when none were asked or none stood there.
   */
  mapped: { provenance: GroundProvenance; observed: number; synthetic: number } | null;
  /** Tops found in the canopy model and not drawn, by why (`notATree`): their returns or a mapped thing explain them. */
  dropped: Record<string, number>;
}

/**
 * The smallest crown fill a tree has (`crownFill`). Measured 2026-11-03 on the NoCal 2018 survey (docs/research/
 * matrix-photoreal.md § water, measured): in Muir Woods' tile it keeps 1 244 of 1 248 tops; in Sausalito's marina the
 * tops under it include a 170 m return in one cell.
 */
export const MIN_CROWN_FILL = 0.3;

/**
 * Why a top found in the canopy model is not a tree, or null for a tree. `explain(lat, lon, tree)` names a mapped
 * thing that accounts for the returns there (water under them, a mast, a power line, a bridge); failing that, a top
 * whose returns do not fill a crown (`MIN_CROWN_FILL`) is a thin thing standing, not a tree.
 */
export function notATree(
  t: Tree,
  latDeg: number,
  lonDeg: number,
  explain?: (latDeg: number, lonDeg: number, tree: Tree) => string | null,
  minFill = MIN_CROWN_FILL,
): string | null {
  return explain?.(latDeg, lonDeg, t) ?? (t.fill < minFill ? "thin returns" : null);
}

/** What a source other than the LiDAR is asked: the tile, its box, and the footprints it must not put a tree on. */
export interface TreeAsk {
  tile: { z: number; x: number; y: number };
  /** EPSG:3857 [minX, minY, maxX, maxY]. */
  box: [number, number, number, number];
  /** EPSG:3857 metres per ground metre at the tile. */
  mercatorScale: number;
  excluded: (latDeg: number, lonDeg: number) => boolean;
}

/** The trees a source other than the LiDAR gave, with what they are (derived from a model's estimate, or synthetic). */
export interface TreeAnswer {
  trees: Tree[];
  provenance: GroundProvenance;
}

/**
 * What OSM maps about trees, asked of every tile whatever its main source (./mapped-trees.ts): single trees, rows and
 * scrub the LiDAR's 3 m floor and a model's resolution miss, and the crown shapes the land cover names. Its trees are
 * added where no tree stands already.
 */
export interface MappedTrees {
  /** The tile's mapped trees (each with its own origin), or null where the map has none; throws when it could not be read. */
  trees(ask: TreeAsk): Promise<{ trees: Tree[]; provenance: GroundProvenance; shapeAt: (latDeg: number, lonDeg: number) => CrownShape | null } | null>;
}

/** A source of trees for where the LiDAR has none: the canopy height model first, the land cover after (`treesForTile`). */
export interface TreeFallback {
  id: Exclude<TreeSourceId, "usgs-lidar">;
  /** The tile's trees, or null when this source has none to give there (no data, no wood). It throws when it could not be read. */
  trees(ask: TreeAsk): Promise<TreeAnswer | null>;
}

/** Where trees stand (ground metres), to ask whether a mapped tree or shrub falls inside the crown of one placed before it. */
function occupancy(placed: ReadonlyArray<TreeTuple>, scale: number) {
  const CELL = 10;
  const cells = new Map<string, Array<[number, number, number]>>();
  const add = (x: number, y: number, r: number) => {
    const k = `${Math.floor(x / CELL)}:${Math.floor(y / CELL)}`;
    (cells.get(k) ?? cells.set(k, []).get(k)!).push([x, y, r]);
  };
  for (const t of placed) add(lonToMerc(t[1]) / scale, latToMerc(t[0]) / scale, t[4]);
  return {
    add,
    covers(x: number, y: number): boolean {
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++)
          for (const [tx, ty, r] of cells.get(`${cx + i}:${cy + j}`) ?? []) if (Math.hypot(tx - x, ty - y) < r) return true;
      return false;
    },
  };
}

/**
 * The trees of a tile. The surveys whose footprint holds the tile are tried newest first (at most three): the first
 * with points over the tile gives the trees (derived from measured returns). Where no survey has points, or the bucket
 * lacks them, each `fallbacks` entry is asked in order, and the first with trees gives them, marked by its own
 * provenance (a canopy height model's estimate is derived; land-cover trees are synthetic). A tile no source gives
 * trees for has none and says so (`treeSource: null`): no tree is made up where no source said one stands. An error
 * that is not "no data" (a budget, a network failure) is thrown, so a degraded tile is never stored as the answer.
 *
 * The LiDAR is read down to the depth whose points are `spacingM` apart (ground metres) and rasterised at `n` cells a
 * side. `excluded(lat, lon)` is a building's footprint; `explain` names what a top that is not a tree is (`notATree`).
 */
export async function treesForTile(
  io: LidarIo,
  tile: { z: number; x: number; y: number },
  {
    spacingM = 1.8,
    n = 320,
    excluded = () => false,
    explain,
    minFill = MIN_CROWN_FILL,
    fallbacks = [],
    mapped,
  }: {
    spacingM?: number;
    n?: number;
    excluded?: (latDeg: number, lonDeg: number) => boolean;
    explain?: (latDeg: number, lonDeg: number, tree: Tree) => string | null;
    minFill?: number;
    fallbacks?: readonly TreeFallback[];
    mapped?: MappedTrees;
  } = {},
): Promise<TreesTile> {
  const box = tileMercatorBounds(tile);
  const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
  const lat = mercToLat(cy);
  const scale = 1 / Math.cos((lat * Math.PI) / 180);
  const cellM = (box[2] - box[0]) / n / scale;
  const out: TreesTile = { tile, dataset: null, treeSource: null, provenance: null, passedOver: [], cellM, depth: 0, nodes: 0, points: 0, lazBytes: 0, trees: [], mapped: null, dropped: {} };
  const ask: TreeAsk = { tile, box, mercatorScale: scale, excluded };
  // The map is read once, before the main source: its crown shapes mark the trees the main source finds.
  const map = mapped ? await mapped.trees(ask) : null;
  const keep = (found: Tree[], origin: TreeOrigin) => {
    for (const t of found) {
      const la = mercToLat(t.y), lo = mercToLon(t.x);
      const why = notATree(t, la, lo, explain, minFill);
      if (why) out.dropped[why] = (out.dropped[why] ?? 0) + 1;
      else out.trees.push([round(la, 7), round(lo, 7), round(t.groundZ, 2), round(t.heightM, 2), round(t.crownRadiusM, 2), t.shape ?? map?.shapeAt(la, lo) ?? "round", t.origin ?? origin]);
    }
  };
  /** The mapped trees that stand where no tree does (a mapped tree the LiDAR found is the LiDAR's, with the map's shape). */
  const addMapped = () => {
    if (!map) return;
    const free = occupancy(out.trees, scale);
    let observed = 0, synthetic = 0;
    for (const t of map.trees) {
      if (free.covers(t.x / scale, t.y / scale)) continue;
      const before = out.trees.length;
      keep([t], "synthetic");
      if (out.trees.length === before) continue;
      free.add(t.x / scale, t.y / scale, t.crownRadiusM);
      if (t.origin === "observed") observed++;
      else synthetic++;
    }
    if (observed + synthetic) out.mapped = { provenance: map.provenance, observed, synthetic };
  };
  for (const survey of lidarSurveysFor(lat, mercToLon(cx)).slice(0, 3)) {
    const grid = new CanopyGrid(box, n, (x, y) => excluded(mercToLat(y), mercToLon(x)));
    let read: { depth: number; nodes: number; lazBytes: number };
    try {
      read = await eachLidarPoint(io, survey.name, box, spacingM * scale, (p) => grid.add(p));
    } catch (e) {
      if (!(e instanceof LidarUnavailable)) throw e;
      out.passedOver.push({ survey: survey.name, why: e.message });
      continue;
    }
    const raster = grid.finish();
    if (!raster.points) {
      out.passedOver.push({ survey: survey.name, why: "no points over the tile" });
      continue;
    }
    Object.assign(out, { dataset: survey.name, treeSource: "usgs-lidar", provenance: treeProvenance(survey.name, cellM), points: raster.points, ...read });
    keep(detectTrees(raster, { mercatorScale: scale }), "derived");
    addMapped();
    return out;
  }
  for (const f of fallbacks) {
    const got = await f.trees(ask);
    if (!got) continue;
    Object.assign(out, { treeSource: f.id, provenance: got.provenance });
    keep(got.trees, got.provenance.kind === "synthetic" ? "synthetic" : "derived");
    break;
  }
  addMapped();
  return out;
}

/**
 * laz-perf's module, as a caller loads it (the worker its WebAssembly build, the host Node's): the one dependency the
 * LiDAR reads have that this package does not.
 */
export interface LazPerf {
  HEAPU8: Uint8Array;
  _malloc(n: number): number;
  _free(p: number): void;
  LASZip: new () => { open(p: number, n: number): void; getPoint(p: number): void; getCount(): number; getPointLength(): number; delete(): void };
}

/** The decoder of a loaded laz-perf: each record of a LAZ file is given to `each` as a view into the heap, valid until the next. */
export function lazDecoderOf(lp: LazPerf): LidarIo["decode"] {
  return (laz, each) => {
    const at = lp._malloc(laz.length);
    lp.HEAPU8.set(laz, at);
    const file = new lp.LASZip();
    let point = 0;
    try {
      file.open(at, laz.length);
      const len = file.getPointLength(), n = file.getCount();
      point = lp._malloc(len);
      for (let i = 0; i < n; i++) {
        file.getPoint(point);
        each(lp.HEAPU8.subarray(point, point + len));
      }
    } finally {
      if (point) lp._free(point);
      file.delete();
      lp._free(at);
    }
  };
}

/**
 * The most points one read takes: past it the read goes a depth up (each depth up about a quarter of the points). San
 * Francisco's survey holds 33 points a square metre at the depth of 1 m spacing, about 10 million under one downtown
 * zoom-16 tile's buildings: decoded and sorted in a Worker, that tile took a minute of CPU and ran out of memory at
 * every ask (2026-11-26). A depth up it holds 9 a square metre, enough for a roof's fit and a canopy's raster; a ramp's
 * narrow deck piece, which has 40 to 180 returns at the full depth, falls under its 20 there and is not drawn. So the
 * cap is over the reads that fill today (6.6 million at the busiest stored tile beside them): it changes only the
 * tiles that never filled.
 */
export const LIDAR_POINTS_MAX = 7_000_000;

/**
 * Every point of a dataset's nodes that meet `box` (EPSG:3857), read down to the depth whose points are `spacing`
 * EPSG:3857 metres apart (or the deepest under `maxPoints`), given to `each` in node order. What the trees and the
 * buildings' heights read.
 */
export async function eachLidarPoint(
  io: LidarIo,
  dataset: string,
  box: [number, number, number, number],
  spacing: number,
  each: (p: LidarPoint) => void,
  maxPoints = LIDAR_POINTS_MAX,
): Promise<{ depth: number; nodes: number; lazBytes: number }> {
  const info = (await io.json(dataset, "ept.json")) as EptInfo;
  if (info.dataType !== "laszip") throw new LidarUnavailable(`${dataset}: points are ${info.dataType}, not laszip`);
  let depth = eptDepthFor(info, spacing);
  const hierarchy = new Map<string, number>();
  let pages = ["0-0-0-0"];
  let plan = { nodes: [] as string[], pages: [] as string[] };
  for (let guard = 0; pages.length && guard < 16; guard++) {
    for (const p of pages) {
      hierarchy.delete(p);
      const page = (await io.json(dataset, `ept-hierarchy/${p}.json`)) as Record<string, number>;
      for (const [k, v] of Object.entries(page)) if (!(k === p && v === -1)) hierarchy.set(k, v);
    }
    plan = eptNodesFor(info, hierarchy, box, depth);
    pages = plan.pages;
  }
  const points = (nodes: readonly string[]) => nodes.reduce((n, k) => n + Math.max(0, hierarchy.get(k) ?? 0), 0);
  while (depth > 0 && points(plan.nodes) > maxPoints) plan = eptNodesFor(info, hierarchy, box, --depth);
  let lazBytes = 0;
  // Fetched six at a time (a tile is tens of nodes), decoded one at a time, in order, as each arrives.
  const pending: Array<Promise<Uint8Array> | null> = plan.nodes.map(() => null);
  const start = (i: number) => {
    if (i >= plan.nodes.length || pending[i]) return;
    const file = io.laz(dataset, `ept-data/${plan.nodes[i]}.laz`);
    // A file that fails while an earlier one is awaited (or after an earlier one ended the read) has no one awaiting
    // it yet: its rejection is taken here, and the loop below still throws it when it reaches the file. Unhandled, it
    // stopped the host (laz-perf rethrows every unhandled rejection of its process).
    file.catch(() => {});
    pending[i] = file;
  };
  for (let i = 0; i < Math.min(6, plan.nodes.length); i++) start(i);
  for (let i = 0; i < plan.nodes.length; i++) {
    const laz = await pending[i]!;
    pending[i] = null;
    start(i + 6);
    lazBytes += laz.length;
    const h = readLasHeader(laz);
    io.decode(laz, (rec) => each(readLasPoint(h, rec)));
  }
  return { depth, nodes: plan.nodes.length, lazBytes };
}

function round(v: number, d: number): number {
  const k = 10 ** d;
  return Math.round(v * k) / k;
}
