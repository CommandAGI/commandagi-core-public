// BUILDINGS FILLED — what OSM's tags do not give, from two other sources, for the photoreal ground
// (docs/worlds-and-runs.md § the Matrix's photoreal ground; docs/research/matrix-photoreal.md § buildings filled).
//
// 1. Footprints OSM has not mapped, from Overture Maps' buildings theme (ODbL, with each source's own licence:
//    Esri Community Maps CC BY 4.0, Microsoft's ML footprints ODbL, Google Open Buildings CC BY 4.0). An Overture
//    building whose footprint is OSM's own is not added twice (it is OSM's, and the OSM answer holds it); one of
//    another source is added only where it overlaps no OSM footprint.
// 2. Heights and roofs no tag gives, measured from USGS 3DEP LiDAR: the returns over each footprint are fitted by each
//    roof shape (`fitRoof`), and the fit's top above the lowest ground returns round the footprint is the height. A
//    height so measured is OBSERVED and says it is LiDAR's; a roof shape chosen by the fit is DERIVED and names the fit.
//    Where the LiDAR gives nothing, a dataset's estimate (Microsoft's ML heights) is DERIVED, then the default is
//    SYNTHETIC, as before.
// 3. Over the HKSAR, heights from the Lands Department's Building dataset (./landsd-heights.ts), OBSERVED and naming
//    the block, read before the LiDAR (which has no survey there).
//
// Pure: WKB parsing, point-in-footprint sampling, least squares. Reading the files is the caller's (`LidarIo`).

import { MAX_ROOF_PITCH, minimumRectangle, osmBuildings, partFromTags, pointInRing, type OsmElement, roofHeightAt, roofPitch, roofPlanes, type BuildingPart, type RoofFace, type RoofShape, type Vec2 } from "./buildings.js";
import { fitRoofPlanes, type PlanesFit } from "./roof-planes.js";
import { DECK_DEPTH_M, DECK_MARGIN_M, deckMask, deckPart, decksOver, shareUnder, type BridgeDeck } from "./bridges.js";
import { LAS_CLASS, LidarUnavailable, eachLidarPoint, lidarSurveysFor, type LidarIo, type LidarPoint } from "./canopy.js";
import { LANDSD_BUILDINGS_SOURCE, USGS_LIDAR_SOURCE, latToMerc, lonToMerc, mercToLat, mercToLon, tileLonLatBounds, type GroundProvenance, type ProvenanceKind } from "./ground-sources.js";
import type { TileCoord } from "./terrain.js";
import { landsdHeights, type LandsdBlock, type LandsdCounts } from "./landsd-heights.js";

// ── Overture ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The credit of each dataset a footprint can come from, as Overture's attribution page names it (checked
 * 2026-11-03, docs.overturemaps.org/attribution). The viewer shows the credits of the footprints it draws.
 */
export const FOOTPRINT_CREDITS: Readonly<Record<string, { licence: string; credit: string }>> = Object.freeze({
  OpenStreetMap: { licence: "ODbL-1.0", credit: "© OpenStreetMap contributors" },
  "Esri Community Maps": { licence: "CC-BY-4.0", credit: "Esri Community Maps contributors (CC BY 4.0)" },
  "Microsoft ML Buildings": { licence: "ODbL-1.0", credit: "Global ML Building Footprints, licensed by Microsoft under the ODbL" },
  "Google Open Buildings": { licence: "CC-BY-4.0", credit: "Google Open Buildings (CC BY 4.0)" },
  // Two datasets whose rows state no licence (seen 2026-11-04 over Madrid, Salamanca, Shanghai and Seoul); the
  // attribution page gives each its CC BY 4.0 and its words.
  "Instituto Geográfico Nacional (España)": { licence: "CC-BY-4.0", credit: "Work derived from BTN 2024, ign.es (CC BY 4.0)" },
  "doi:10.5281/zenodo.8174931": {
    licence: "CC-BY-4.0",
    credit: "Qian Shi, et al. A First High-quality Vector Data of Buildings in East Asian Countries Based on a Comprehensive Large-scale Mapping Framework. Zenodo, 22 July 2023, doi:10.5281/zenodo.8174931 (CC BY 4.0)",
  },
});

/**
 * The Overture release the offline renders read (s3://overturemaps-us-west-2/release/<this>/theme=buildings/). The
 * worker's door reads the newest release the bucket lists (./overture-parquet.ts): Overture keeps a release 60 days,
 * and this one goes on 2026-12-21.
 */
export const OVERTURE_RELEASE = "2026-10-21.0";

/** The credit of the Overture theme itself: ODbL, and Overture's citation. */
export const OVERTURE_CREDIT = "Overture Maps Foundation, overturemaps.org (buildings theme, ODbL)";

/** One building as Overture's GeoParquet row is passed on (`matrix-overture.py`, ./overture-parquet.ts `overtureFeature`): the geometry as WKB. */
export interface OvertureFeature {
  id: string;
  wkb: string;
  height?: number;
  num_floors?: number;
  min_height?: number;
  roof_shape?: string;
  roof_height?: number;
  roof_direction?: number;
  roof_orientation?: string;
  subtype?: string;
  class?: string;
  has_parts?: boolean;
  sources: Array<{ property?: string; dataset?: string; license?: string; record_id?: string; confidence?: number }>;
}

export interface OvertureAnswer {
  release: string;
  features: OvertureFeature[];
}

/** The polygons of a WKB Polygon or MultiPolygon (either byte order, with or without Z): rings of [x, y]. */
export function wkbPolygons(bytes: Uint8Array): Vec2[][][] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const geometry = (): Vec2[][][] => {
    const le = dv.getUint8(at) === 1;
    const raw = dv.getUint32(at + 1, le);
    at += 5;
    const z = (raw & 0x80000000) !== 0 || Math.floor((raw & 0xffff) / 1000) === 1 || Math.floor((raw & 0xffff) / 1000) === 3;
    const type = (raw & 0xffff) % 1000;
    const dims = z ? 3 : 2;
    if (type === 3) {
      const rings: Vec2[][] = [];
      const nr = dv.getUint32(at, le);
      at += 4;
      for (let r = 0; r < nr; r++) {
        const np = dv.getUint32(at, le);
        at += 4;
        const ring: Vec2[] = [];
        for (let p = 0; p < np; p++) {
          ring.push([dv.getFloat64(at, le), dv.getFloat64(at + 8, le)]);
          at += 8 * dims;
        }
        rings.push(ring);
      }
      return [rings];
    }
    if (type === 6) {
      const n = dv.getUint32(at, le);
      at += 4;
      const out: Vec2[][][] = [];
      for (let i = 0; i < n; i++) out.push(...geometry());
      return out;
    }
    throw new Error(`WKB geometry type ${type}: not a polygon`);
  };
  return geometry();
}

function base64Bytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** An Overture source's dataset for a property ("" is the feature itself: its footprint). */
function sourceOf(f: OvertureFeature, property: string): { dataset: string; record: string } | null {
  const s = f.sources.find((x) => (x.property ?? "") === property);
  return s?.dataset ? { dataset: s.dataset, record: s.record_id ?? "" } : null;
}

/** OSM's id ("way/123", "relation/9") of an Overture record that is OSM's ("w123@4", "r9@2"), or null. */
export function osmIdOfRecord(record: string): string | null {
  const m = /^([wr])(\d+)(?:@\d+)?$/.exec(record);
  return m ? `${m[1] === "w" ? "way" : "relation"}/${m[2]}` : null;
}

/** Each Overture building as parts (`partFromTags` on the tags its columns give), its footprint's dataset named. */
export function overtureBuildings(answer: OvertureAnswer): Array<{ part: BuildingPart; dataset: string; osmId: string | null }> {
  const out: Array<{ part: BuildingPart; dataset: string; osmId: string | null }> = [];
  for (const f of answer.features) {
    const src = sourceOf(f, "") ?? { dataset: "unknown", record: "" };
    const heightSrc = sourceOf(f, "/properties/height") ?? src;
    // Microsoft's heights are a model's estimates from imagery: kept as an estimate, never as a tagged height.
    const estimated = f.height !== undefined && heightSrc.dataset === "Microsoft ML Buildings";
    const tags: Record<string, string> = { building: f.class ?? f.subtype ?? "yes" };
    if (f.height !== undefined && !estimated) tags.height = String(f.height);
    if (f.num_floors !== undefined) tags["building:levels"] = String(f.num_floors);
    if (f.min_height !== undefined) tags.min_height = String(f.min_height);
    if (f.roof_shape) tags["roof:shape"] = f.roof_shape;
    if (f.roof_height !== undefined) tags["roof:height"] = String(f.roof_height);
    if (f.roof_direction !== undefined) tags["roof:direction"] = String(f.roof_direction);
    if (f.roof_orientation) tags["roof:orientation"] = f.roof_orientation;
    const polys = wkbPolygons(base64Bytes(f.wkb));
    polys.forEach((rings, i) => {
      const ll = rings.map((r) => {
        const q = r.map(([lon, lat]) => [lat, lon] as [number, number]);
        if (q.length > 1 && q[0]![0] === q.at(-1)![0] && q[0]![1] === q.at(-1)![1]) q.pop();
        return q;
      });
      if (!ll[0] || ll[0].length < 3) return;
      const part = partFromTags(`overture/${f.id}${polys.length > 1 ? `#${i}` : ""}`, ll[0], ll.slice(1).filter((h) => h.length >= 3), tags);
      part.provenance.footprintSource = `${src.dataset} (Overture ${answer.release}${src.record ? `, record ${src.record}` : ""})`;
      const credit = FOOTPRINT_CREDITS[src.dataset];
      // A dataset this table does not name keeps the licence its own row states, and Overture's credit.
      part.provenance.footprintLicence = credit?.licence ?? f.sources.find((x) => (x.property ?? "") === "")?.license ?? "ODbL-1.0";
      part.provenance.footprintCredit = credit?.credit ?? `${src.dataset}, through ${OVERTURE_CREDIT}`;
      if (estimated) part.heightEstimate = { m: f.height!, source: `${heightSrc.dataset} (Overture ${answer.release})` };
      out.push({ part, dataset: src.dataset, osmId: osmIdOfRecord(src.record) });
    });
  }
  return out;
}

/** Points spread over a footprint (a grid over its box, kept inside it): what the overlap of two footprints is counted on. */
function samplesIn(ring: Array<[number, number]>, n = 6): Array<[number, number]> {
  let s = Infinity, w = Infinity, no = -Infinity, e = -Infinity;
  for (const [la, lo] of ring) (s = Math.min(s, la)), (no = Math.max(no, la)), (w = Math.min(w, lo)), (e = Math.max(e, lo));
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const p: [number, number] = [s + ((i + 0.5) / n) * (no - s), w + ((j + 0.5) / n) * (e - w)];
      if (pointInRing(p, ring)) out.push(p);
    }
  if (!out.length) out.push([ring.reduce((a, q) => a + q[0], 0) / ring.length, ring.reduce((a, q) => a + q[1], 0) / ring.length]);
  return out;
}

/** The share of one footprint's samples that lie inside another's. */
export function overlapShare(a: Array<[number, number]>, b: Array<[number, number]>): number {
  const pts = samplesIn(a);
  return pts.filter((p) => pointInRing(p, b)).length / pts.length;
}

/** The share of either footprint's area over the other above which an Overture building is one OSM already has. */
export const DUPLICATE_SHARE = 0.25;

export interface MergeCounts {
  osm: number;
  /** Overture buildings whose footprint is OSM's own: not added (the OSM answer has them). */
  overtureFromOsm: number;
  /** Of those, the ones whose OSM way is not in the answer (deleted since, or outside the tiles read). */
  overtureFromOsmMissing: number;
  /** Footprints of other datasets added, by dataset. */
  added: Record<string, number>;
  /** Footprints of other datasets not added because an OSM footprint covers them. */
  overlapping: number;
  /** OSM parts with no height that took an estimate from Overture's copy of them. */
  estimatesAttached: number;
}

/**
 * OSM's parts with Overture's footprints of other datasets added where no OSM footprint overlaps them (by
 * `DUPLICATE_SHARE`, either way round), and with the height estimates Overture attaches to OSM's own footprints.
 */
export function mergeOverture(osm: BuildingPart[], overture: OvertureAnswer): { parts: BuildingPart[]; counts: MergeCounts } {
  const counts: MergeCounts = { osm: osm.length, overtureFromOsm: 0, overtureFromOsmMissing: 0, added: {}, overlapping: 0, estimatesAttached: 0 };
  const byId = new Map(osm.map((p) => [p.id, p]));
  // A coarse index of the OSM footprints, 0.001° cells (about 100 m).
  const index = new Map<string, BuildingPart[]>();
  const box = (r: Array<[number, number]>) => {
    let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
    for (const [la, lo] of r) (s = Math.min(s, la)), (n = Math.max(n, la)), (w = Math.min(w, lo)), (e = Math.max(e, lo));
    return [s, w, n, e] as const;
  };
  for (const p of osm) {
    const [s, w, n, e] = box(p.outline);
    for (let a = Math.floor(s * 1000); a <= Math.floor(n * 1000); a++)
      for (let b = Math.floor(w * 1000); b <= Math.floor(e * 1000); b++) {
        const k = `${a},${b}`;
        const l = index.get(k);
        if (l) l.push(p);
        else index.set(k, [p]);
      }
  }
  const out = [...osm];
  for (const { part, dataset, osmId } of overtureBuildings(overture)) {
    if (dataset === "OpenStreetMap") {
      counts.overtureFromOsm++;
      const own = osmId ? byId.get(osmId) ?? byId.get(`${osmId}#0`) : undefined;
      if (!own) counts.overtureFromOsmMissing++;
      else if (part.heightEstimate && own.provenance.height === "synthetic" && !own.heightEstimate) {
        own.heightEstimate = part.heightEstimate;
        counts.estimatesAttached++;
      }
      continue;
    }
    const [s, w, n, e] = box(part.outline);
    const near = new Set<BuildingPart>();
    for (let a = Math.floor(s * 1000); a <= Math.floor(n * 1000); a++)
      for (let b = Math.floor(w * 1000); b <= Math.floor(e * 1000); b++) for (const p of index.get(`${a},${b}`) ?? []) near.add(p);
    const dup = [...near].some((p) => overlapShare(part.outline, p.outline) >= DUPLICATE_SHARE || overlapShare(p.outline, part.outline) >= DUPLICATE_SHARE);
    if (dup) {
      counts.overlapping++;
      continue;
    }
    counts.added[dataset] = (counts.added[dataset] ?? 0) + 1;
    out.push(part);
  }
  return { parts: out, counts };
}

// ── LiDAR heights and roofs ─────────────────────────────────────────────────────────────────────────────────────

/** The returns over one footprint and the ground returns round it, in EPSG:3857 metres and metres of height. */
export interface FootprintReturns {
  roof: number[];
  ground: number[];
  /** Ground returns from `ringM` to three times as far: what a part among other parts (no ground beside it) stands on. */
  groundFar: number[];
  /** The roof returns the survey classes as building (6), where it does: then they alone are the roof. */
  building?: number[];
  /** First returns of pulses that went on to a later return, left out of `roof` (leaves over the roof). */
  split?: number;
  /** The heights of first returns over the footprint that are a bridge deck's (classed 17, or on a mapped deck): left out of `roof`. */
  over?: number[];
  /** The heights of ground returns inside the footprint: what a support under a deck stands on. */
  groundIn?: number[];
  /** Of a deck's own returns, those its survey classes bridge deck (17), [x, y, z, …]: then they alone are the deck. */
  deckClass?: number[];
}

/**
 * Sorts a survey's points into the footprints they fall on, one point at a time (a region's millions are never held):
 * a first return that is not ground, water or noise inside a footprint (and outside its courtyards) is a roof return; a
 * ground return within `ringM` ground metres outside it is the ground round it, and one within three times that the
 * ground further out.
 *
 * Vegetation never raises a roof. A pulse that gave more returns after its first passed through something it could
 * see through: a crown over the roof (or the roof's very edge). Its first return is not a roof return unless the survey
 * classes it building. The classes alone cannot say it: NoCal 2018 classes nothing above the ground (1), and
 * ARRA GoldenGate 2010 classes every roof over Bridgeway medium vegetation (4) (docs/research/matrix-photoreal.md
 * § heights and the street trees). Where a survey classes buildings (6), those returns alone are the roof.
 *
 * Nor does a bridge's deck: over a part, a return the survey classes bridge deck (17), or one on a mapped deck
 * (`onDeck(x, y, margin)`, EPSG:3857: with `DECK_MARGIN_M` round each deck, but none round a support's, whose own top
 * stands beside or over the deck), is the deck's (`over`), not the roof's. A deck's own part (`deck`) takes every
 * first return over it, and its class-17 returns apart.
 *
 * A roof keeps its first `ROOF_KEEP_ALL` returns, then one more a `ROOF_CELL_M` cell where none fell yet (and the
 * returns classed building apart): a dense survey over a downtown gave 2.8 million roof returns for one zoom-16 tile,
 * and the fill of 15 of downtown San Francisco's tiles ran out of a Worker's memory every time it was asked
 * (2026-11-26), so no building stood there. A house is measured from all of its returns as before; a tower's roof from
 * at least four a square metre. A deck's part keeps all of its returns.
 */
export class FootprintSampler {
  readonly returns: FootprintReturns[];
  private readonly rings: Array<{ outer: Vec2[]; holes: Vec2[][]; box: [number, number, number, number]; ring: number; deck: boolean; support: boolean; cells: Cells }>;
  private readonly index = new Map<string, number[]>();
  private static readonly CELL = 64;

  private readonly onDeck: (x: number, y: number, margin: boolean) => boolean;

  constructor(parts: readonly BuildingPart[], readonly ringM = 4, onDeck: (x: number, y: number, margin: boolean) => boolean = () => false) {
    this.onDeck = onDeck;
    this.returns = parts.map(() => ({ roof: [], ground: [], groundFar: [] }));
    this.rings = parts.map((p, i) => {
      const scale = 1 / Math.cos((p.outline[0]![0] * Math.PI) / 180);
      const m = (r: Array<[number, number]>): Vec2[] => r.map(([la, lo]) => [lonToMerc(lo), latToMerc(la)]);
      const outer = m(p.outline);
      const ring = ringM * scale, far = 3 * ring;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of outer) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y));
      const box: [number, number, number, number] = [x0 - far, y0 - far, x1 + far, y1 + far];
      const C = FootprintSampler.CELL;
      for (let a = Math.floor(box[0] / C); a <= Math.floor(box[2] / C); a++)
        for (let b = Math.floor(box[1] / C); b <= Math.floor(box[3] / C); b++) {
          const k = `${a},${b}`;
          const l = this.index.get(k);
          if (l) l.push(i);
          else this.index.set(k, [i]);
        }
      return { outer, holes: p.holes.map(m), box, ring, deck: !!p.deck, support: !!p.bridgeSupport, cells: cellsOver([x0, y0, x1, y1], ROOF_CELL_M * scale) };
    });
  }

  add(p: LidarPoint): void {
    if (p.cls === LAS_CLASS.lowNoise || p.cls === LAS_CLASS.highNoise || p.cls === LAS_CLASS.water) return;
    const C = FootprintSampler.CELL;
    const list = this.index.get(`${Math.floor(p.x / C)},${Math.floor(p.y / C)}`);
    if (!list) return;
    const q: Vec2 = [p.x, p.y];
    for (const i of list) {
      const r = this.rings[i]!;
      if (p.x < r.box[0] || p.x > r.box[2] || p.y < r.box[1] || p.y > r.box[3]) continue;
      const inside = pointInRing(q, r.outer) && !r.holes.some((h) => pointInRing(q, h));
      if (p.cls === LAS_CLASS.ground) {
        if (inside) {
          (this.returns[i]!.groundIn ??= []).push(p.z);
          continue;
        }
        const d = ringDistance(q, r.outer);
        if (d <= r.ring) this.returns[i]!.ground.push(p.z);
        else if (d <= 3 * r.ring) this.returns[i]!.groundFar.push(p.z);
      } else if (inside && p.ret <= 1) {
        const got = this.returns[i]!;
        if (r.deck) {
          if (p.cls === LAS_CLASS.bridgeDeck) (got.deckClass ??= []).push(p.x, p.y, p.z);
          got.roof.push(p.x, p.y, p.z);
        } else if (p.cls === LAS_CLASS.bridgeDeck || this.onDeck(p.x, p.y, !r.support)) (got.over ??= []).push(p.z);
        else if (p.cls === LAS_CLASS.building) {
          if (take(r.cells, p.x, p.y, BUILDING_TAKEN) || (got.building?.length ?? 0) < 3 * ROOF_KEEP_ALL) (got.building ??= []).push(p.x, p.y, p.z);
          if (take(r.cells, p.x, p.y, ROOF_TAKEN) || got.roof.length < 3 * ROOF_KEEP_ALL) got.roof.push(p.x, p.y, p.z);
        } else if (p.returns > 1) got.split = (got.split ?? 0) + 1;
        else if (take(r.cells, p.x, p.y, ROOF_TAKEN) || got.roof.length < 3 * ROOF_KEEP_ALL) got.roof.push(p.x, p.y, p.z);
      }
    }
  }
}

/** The side of a roof's cell, ground metres: past `ROOF_KEEP_ALL`, one roof return a cell (`FootprintSampler`). */
export const ROOF_CELL_M = 0.5;
/** The roof returns a part keeps whatever cell they fall in: a house's, all of them. */
export const ROOF_KEEP_ALL = 2_000;
const ROOF_TAKEN = 1, BUILDING_TAKEN = 2;
/** A footprint's box cut into cells of `size` (EPSG:3857 m), each with what it has taken (a bit a kind). */
type Cells = { x0: number; y0: number; size: number; nx: number; ny: number; taken: Uint8Array };
function cellsOver(box: [number, number, number, number], size: number): Cells {
  const nx = Math.max(1, Math.ceil((box[2] - box[0]) / size) + 1), ny = Math.max(1, Math.ceil((box[3] - box[1]) / size) + 1);
  return { x0: box[0], y0: box[1], size, nx, ny, taken: new Uint8Array(nx * ny) };
}
/** Whether the cell under (x, y) had not taken a return of this kind yet; it has now. */
function take(c: Cells, x: number, y: number, kind: number): boolean {
  const i = Math.min(c.nx - 1, Math.max(0, Math.floor((x - c.x0) / c.size))), j = Math.min(c.ny - 1, Math.max(0, Math.floor((y - c.y0) / c.size)));
  const k = j * c.nx + i;
  if (c.taken[k]! & kind) return false;
  c.taken[k]! |= kind;
  return true;
}

function ringDistance(q: Vec2, ring: Vec2[]): number {
  let d = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j]!, b = ring[i]!;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    d = Math.min(d, Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy));
  }
  return d;
}

/** One roof model fitted to a footprint's returns. */
export interface RoofFit {
  shape: RoofShape;
  across: boolean;
  directionDeg: number | null;
  /** The eaves' and the top's heights (the survey's datum, m). */
  eaveZ: number;
  topZ: number;
  /** The rms of the inliers' distance to the model (m), and how many of the returns are inliers. */
  rmsM: number;
  inliers: number;
  n: number;
  /** The share of all the returns within `SUPPORT_M` of this model, and of the flat one: what chose it. */
  support: number;
  flatSupport: number;
}

/** Fewer returns than this over a footprint, and the LiDAR gives it no height. */
export const MIN_ROOF_RETURNS = 8;

/** A return within this distance of a model (m) supports it: about twice QL1's vertical accuracy on a roof. */
export const SUPPORT_M = 0.5;

/**
 * A sloped roof is chosen over a flat one only where its support beats the flat one's by this share, and it rises at
 * least `MIN_FIT_RISE_M`. Set on the 7 tagged roofs over the NoCal 2018 survey (docs/research/matrix-photoreal.md
 * § buildings filled).
 */
export const SLOPED_WINS = 0.15;
export const MIN_FIT_RISE_M = 0.8;
/**
 * A fitted roof is no steeper than `MAX_ROOF_PITCH` (./buildings.ts; the several-plane fit's own bound for a face), and
 * its returns lie within `MAX_ROOF_RMS_M` of it. A crown that covers a whole footprint fits a "roof" too: its side is a steep plane and
 * its top a level with metres of scatter. Mill Valley's houses under redwoods (16/10458/25314, NoCal 2018, which classes
 * nothing above the ground) stood 18 to 37 m tall with roofs rising 10 to 31 m over footprints 8 to 12 m wide, or flat
 * at an rms of 4 to 7 m (2026-11-24); the tallest roof that passes both bounds there is 14 m.
 */
export const MAX_ROOF_RMS_M = 1.5;
export { MAX_ROOF_PITCH, roofPitch, roofStands, standingRoof } from "./buildings.js";


const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : 0;
};

/**
 * The roof that best fits a footprint's returns (`footprint` and `points` in one planar frame of ground metres, the
 * points as x, y, z triples). Each candidate is `eave + rise · g(q)`, with g the shape of unit rise on the footprint
 * (`roofPlanes`), fitted by least squares with the outliers (a tree over the roof, a chimney, a return through a
 * skylight) trimmed at 3 robust σ (at least 0.4 m) in rounds. A `tagged` shape is the only candidate; else flat,
 * skillion (falling down the returns' own plane), gabled and hipped along and across, and pyramidal compete, and a
 * sloped one (the best supported) wins only by `SLOPED_WINS`. Null where the returns are too few, or most of them fit
 * no roof.
 */
export function fitRoof(
  footprint: Vec2[],
  points: number[],
  tagged?: { shape: RoofShape; across: boolean; directionDeg: number | null },
  slopedWins = SLOPED_WINS,
): RoofFit | null {
  const n = points.length / 3;
  if (n < MIN_ROOF_RETURNS) return null;
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(points[i * 3]!), ys.push(points[i * 3 + 1]!), zs.push(points[i * 3 + 2]!);

  const robust = (g: number[] | null) => {
    let keep = zs.map(() => true);
    let e = median(zs), r = 0, res: number[] = [];
    for (let round = 0; round < 8; round++) {
      let s1 = 0, sg = 0, sgg = 0, sz = 0, sgz = 0;
      for (let i = 0; i < n; i++) {
        if (!keep[i]) continue;
        const gi = g ? g[i]! : 0;
        s1++, (sg += gi), (sgg += gi * gi), (sz += zs[i]!), (sgz += gi * zs[i]!);
      }
      if (s1 < 3) return null;
      const det = s1 * sgg - sg * sg;
      if (g && Math.abs(det) > 1e-9) (r = (s1 * sgz - sg * sz) / det), (e = (sz - r * sg) / s1);
      else (r = 0), (e = sz / s1);
      res = zs.map((z, i) => z - (e + r * (g ? g[i]! : 0)));
      const sigma = 1.4826 * median(res.filter((_, i) => keep[i]).map(Math.abs));
      const thr = Math.max(0.4, 3 * sigma);
      const next = res.map((v) => Math.abs(v) <= thr);
      if (next.every((v, i) => v === keep[i])) break;
      keep = next;
    }
    const inl = res.filter((_, i) => keep[i]);
    return {
      e,
      r,
      inliers: inl.length,
      rms: Math.sqrt(inl.reduce((a, v) => a + v * v, 0) / Math.max(1, inl.length)),
      support: res.filter((v) => Math.abs(v) <= SUPPORT_M).length / n,
    };
  };

  const unit = (shape: RoofShape, across: boolean, directionDeg: number | null) => {
    const planes = roofPlanes(shape, footprint, 1, { across, directionDeg });
    return xs.map((x, i) => roofHeightAt(planes, [x, ys[i]!], 1));
  };
  const flat = robust(null)!;
  if (!flat) return null;
  const asFit = (shape: RoofShape, across: boolean, directionDeg: number | null, f: NonNullable<ReturnType<typeof robust>>): RoofFit => ({
    shape,
    across,
    directionDeg,
    eaveZ: f.e,
    topZ: f.e + f.r,
    rmsM: f.rms,
    inliers: f.inliers,
    n,
    support: f.support,
    flatSupport: flat.support,
  });

  // The returns' own plane: the fall a skillion takes.
  let fallDeg: number | null = null;
  {
    const cx = xs.reduce((a, v) => a + v, 0) / n, cy = ys.reduce((a, v) => a + v, 0) / n;
    let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0;
    const zm = zs.reduce((a, v) => a + v, 0) / n;
    for (let i = 0; i < n; i++) {
      const dx = xs[i]! - cx, dy = ys[i]! - cy, dz = zs[i]! - zm;
      (sxx += dx * dx), (sxy += dx * dy), (syy += dy * dy), (sxz += dx * dz), (syz += dy * dz);
    }
    const det = sxx * syy - sxy * sxy;
    if (Math.abs(det) > 1e-9) {
      const b = (syy * sxz - sxy * syz) / det, c = (sxx * syz - sxy * sxz) / det;
      if (Math.hypot(b, c) > 1e-6) fallDeg = (Math.atan2(-b, -c) * 180) / Math.PI;
    }
    // A shed roof falls square to a wall: within 25° of one of the footprint's four axes, it takes that axis.
    if (fallDeg !== null) {
      const r = minimumRectangle(footprint);
      const axes = [r.along, r.across].flatMap((v): Vec2[] => [v, [-v[0], -v[1]]]).map((v) => (Math.atan2(v[0]!, v[1]!) * 180) / Math.PI);
      const off = (a: number) => Math.abs(((a - fallDeg! + 540) % 360) - 180);
      const near = axes.sort((a, b) => off(a) - off(b))[0]!;
      if (off(near) <= 25) fallDeg = near;
    }
  }

  const candidates: Array<[RoofShape, boolean, number | null]> = tagged
    ? [[tagged.shape, tagged.across, tagged.shape === "skillion" ? tagged.directionDeg ?? fallDeg : tagged.directionDeg]]
    : [
        ["gabled", false, null],
        ["gabled", true, null],
        ["hipped", false, null],
        ["hipped", true, null],
        ["pyramidal", false, null],
        ...(fallDeg !== null ? ([["skillion", false, fallDeg]] as Array<[RoofShape, boolean, number | null]>) : []),
      ];
  const level = flat.inliers * 2 >= n && flat.rms <= MAX_ROOF_RMS_M;
  if (tagged?.shape === "flat") return level ? asFit("flat", false, null, flat) : null;
  let best: RoofFit | null = null;
  for (const [shape, across, dir] of candidates) {
    const f = robust(unit(shape, across, dir));
    if (!f || f.r <= 0) continue;
    // Steeper than a roof, or scattered about it: a crown's side, not this footprint's roof.
    if (roofPitch(shape, footprint, f.r, { across, directionDeg: dir }) > MAX_ROOF_PITCH || f.rms > MAX_ROOF_RMS_M) continue;
    const fit = asFit(shape, across, dir, f);
    if (!best || fit.support > best.support) best = fit;
  }
  if (tagged) return best && best.inliers * 2 >= n ? best : null;
  const sloped = best && best.topZ - best.eaveZ >= MIN_FIT_RISE_M && best.support > (1 + slopedWins) * flat.support ? best : null;
  if (sloped) return sloped.inliers * 2 >= n ? sloped : null;
  return level ? asFit("flat", false, null, flat) : null;
}

/**
 * The several-plane fit is drawn as its faces only where its support beats the one-shape fit's by this much (a share
 * of the returns), and a shape the faces read as is drawn as that shape where its own fit comes within
 * `SHAPE_SLACK` of the faces. Set on Sausalito's tagged roofs (docs/research/matrix-photoreal.md § roofs of several
 * planes).
 */
export const FACES_WIN = 0.08;
export const SHAPE_SLACK = 0.05;

/** The roof chosen for a footprint's returns: one shape, or several faces, with what decided it. */
export interface RoofChoice {
  fit: RoofFit;
  /** The faces drawn, in the returns' frame, where the several-plane fit was chosen. */
  faces: RoofFace[] | null;
  /** The several-plane fit, where one was made. */
  planes: PlanesFit | null;
  /** The best one-shape fit (`fitRoof`), what the planes are measured against. */
  single: RoofFit | null;
  rule: string;
}

/**
 * The roof of a footprint's untagged returns: the planes they lie on (`fitRoofPlanes`), then the simplest roof that
 * draws them. Where the faces read as one of the five shapes and that shape's own fit is within `SHAPE_SLACK` of them,
 * that shape (its ridge on the footprint's rectangle); else the faces, where they beat the best one-shape fit by
 * `FACES_WIN`; else the one-shape fit (`fitRoof`), as before. Null where no roof fits.
 */
export function chooseRoof(footprint: Vec2[], points: number[], dataset: string, slopedWins = SLOPED_WINS): RoofChoice | null {
  const single = fitRoof(footprint, points, undefined, slopedWins);
  const planes = points.length / 3 >= MIN_ROOF_RETURNS ? fitRoofPlanes(footprint, points, SUPPORT_M) : null;
  const pc = (v: number) => `${Math.round(v * 100)} %`;
  const singleRule = (f: RoofFit) =>
    `LiDAR fit (${dataset}): ${f.shape}${f.across ? " across" : ""} over ${f.n} returns, rms ${f.rmsM.toFixed(2)} m, ` +
    `${pc(f.support)} of the returns within ${SUPPORT_M} m of it, against ${pc(f.flatSupport)} of a flat roof`;
  const planesNote = (p: PlanesFit) => `${p.planes.length} plane${p.planes.length > 1 ? "s" : ""} by RANSAC (${p.reading}), read as ${p.shape}`;
  if (!planes || planes.planes.length < 1) return single ? { fit: single, faces: null, planes, single, rule: singleRule(single) } : null;
  // The shape the planes read as, fitted alone (along and across for a ridge).
  const asShape = (["gabled", "hipped"].includes(planes.shape) ? [false, true] : [false])
    .map((across) => fitRoof(footprint, points, { shape: planes.shape, across, directionDeg: null }))
    .filter((f): f is RoofFit => !!f)
    .sort((a, b) => b.support - a.support)[0];
  if (asShape && asShape.support >= planes.support - SHAPE_SLACK && (planes.shape === "flat" || asShape.topZ - asShape.eaveZ >= 0.3)) {
    return { fit: asShape, faces: null, planes, single, rule: `${singleRule(asShape)}; the shape from ${planesNote(planes)} (${pc(planes.support)} within ${SUPPORT_M} m)` };
  }
  // Faces that step higher than the steepest roof across the footprint's short side are not one building's roof: a
  // crown's patches over a house read as levels.
  const span = 2 * minimumRectangle(footprint).halfWidth;
  if (planes.planes.length >= 2 && planes.support >= (single?.support ?? 0) + FACES_WIN && planes.inliers * 2 >= planes.n && planes.topZ - planes.eaveZ <= MAX_ROOF_PITCH * span) {
    const fit: RoofFit = {
      shape: planes.shape,
      across: false,
      directionDeg: null,
      eaveZ: planes.eaveZ,
      topZ: planes.topZ,
      rmsM: planes.rmsM,
      inliers: planes.inliers,
      n: planes.n,
      support: planes.support,
      flatSupport: single?.flatSupport ?? 0,
    };
    const rule =
      `LiDAR fit (${dataset}): ${planesNote(planes)}, drawn as their regions; over ${planes.n} returns, rms ${planes.rmsM.toFixed(2)} m, ` +
      `${pc(planes.support)} of the returns within ${SUPPORT_M} m of it, against ${single ? `${pc(single.support)} of the best one shape (${single.shape})` : "no one shape that fits"}`;
    return { fit, faces: planes.faces, planes, single, rule };
  }
  return single ? { fit: single, faces: null, planes, single, rule: `${singleRule(single)}; ${planesNote(planes)} drew no better (${pc(planes.support)})` } : null;
}

/** What the LiDAR said of one part, for the counts and the tests. */
export interface LidarMeasure {
  id: string;
  roofReturns: number;
  groundReturns: number;
  groundZ: number | null;
  fit: RoofFit | null;
  /** How an untagged roof was chosen (the planes, the one-shape fit), where it was fitted. */
  choice?: RoofChoice | null;
  /** Why no height was taken, where none was. */
  why?: string;
}

/** The lowest ground round a footprint: the 5th percentile of its ring's ground returns (one stray low return is not it). */
export function groundOf(ground: number[]): number | null {
  if (ground.length < 3) return null;
  const s = [...ground].sort((a, b) => a - b);
  return s[Math.floor(0.05 * (s.length - 1))]!;
}

/**
 * A part with its height (where no tag gives one) and its roof (where no tag gives one) from its returns. A tagged
 * height is kept, and a fitted roof's rise is taken out of it; a tagged shape is fitted alone, for its rise.
 */
export function measurePart(
  part: BuildingPart,
  returns: FootprintReturns,
  dataset: string,
  slopedWins = SLOPED_WINS,
  { planes = true }: { planes?: boolean } = {},
): { part: BuildingPart; measure: LidarMeasure } {
  const near = returns.ground.length >= 3;
  const ground = near ? returns.ground : returns.groundFar;
  const groundZ = groundOf(ground);
  if (part.bridgeSupport && part.provenance.height !== "observed") return measureSupport(part, returns, dataset);
  // Where the survey classes buildings, its building returns alone are the roof (FootprintSampler).
  const classed = (returns.building?.length ?? 0) / 3 >= MIN_ROOF_RETURNS;
  const roof = classed ? returns.building! : returns.roof;
  const measure: LidarMeasure = { id: part.id, roofReturns: roof.length / 3, groundReturns: ground.length, groundZ, fit: null };
  if (groundZ === null) return { part, measure: { ...measure, why: "under 3 ground returns round it" } };
  // A planar frame in ground metres about the footprint's first corner.
  const lat0 = part.outline[0]![0], k = Math.cos((lat0 * Math.PI) / 180);
  const mx0 = lonToMerc(part.outline[0]![1]), my0 = latToMerc(lat0);
  const fp: Vec2[] = part.outline.map(([la, lo]) => [(lonToMerc(lo) - mx0) * k, (latToMerc(la) - my0) * k]);
  const pts = roof.map((v, i) => (i % 3 === 0 ? (v - mx0) * k : i % 3 === 1 ? (v - my0) * k : v));
  const roofTagged = part.provenance.roof === "observed";
  const choice = roofTagged
    ? null
    : planes
      ? chooseRoof(fp, pts, dataset, slopedWins)
      : (() => {
          const f = fitRoof(fp, pts, undefined, slopedWins);
          return f ? { fit: f, faces: null, planes: null, single: f, rule: "" } : null;
        })();
  const fit = roofTagged ? fitRoof(fp, pts, { shape: part.roofShape, across: part.roofAcross, directionDeg: part.roofDirectionDeg }, slopedWins) : choice?.fit ?? null;
  measure.fit = fit;
  measure.choice = choice;
  if (!fit) return { part, measure: { ...measure, why: measure.roofReturns < MIN_ROOF_RETURNS ? `under ${MIN_ROOF_RETURNS} roof returns` : "most returns fit no roof" } };
  const top = fit.topZ - groundZ;
  if (top < 2 || top > 250) return { part, measure: { ...measure, why: `a top ${top.toFixed(1)} m over the ground is not a building's` } };
  // A tagged height holds the roof: a fitted rise taller than it is something over the building (a bridge's arch).
  if (part.provenance.height === "observed" && fit.topZ - fit.eaveZ > part.wallHeightM + part.roofHeightM - part.minHeightM)
    return { part, measure: { ...measure, why: `a fitted rise of ${(fit.topZ - fit.eaveZ).toFixed(1)} m over a tagged height of ${(part.wallHeightM + part.roofHeightM).toFixed(1)} m` } };
  const next: BuildingPart = { ...part, provenance: { ...part.provenance } };
  if (!roofTagged) {
    next.roofShape = fit.shape;
    next.roofAcross = fit.across;
    next.roofDirectionDeg = fit.directionDeg;
    next.provenance.roof = "derived";
    next.provenance.roofRule =
      choice?.rule ||
      `LiDAR fit (${dataset}): ${fit.shape}${fit.across ? " across" : ""} over ${fit.n} returns, rms ${fit.rmsM.toFixed(2)} m, ` +
        `${Math.round(fit.support * 100)} % of the returns within ${SUPPORT_M} m of it, against ${Math.round(fit.flatSupport * 100)} % of a flat roof`;
    if (choice?.faces) next.roofFaces = { frame: fp, faces: choice.faces };
    else delete next.roofFaces;
  }
  // A roof of faces keeps its rise even where it reads flat (a stepped flat roof): its faces span it.
  const rise = fit.shape === "flat" && !next.roofFaces ? 0 : fit.topZ - fit.eaveZ;
  next.roofHeightM = rise;
  if (part.provenance.height === "observed") {
    // A tagged height stands; the measured roof sits inside it.
    next.wallHeightM = Math.max(part.minHeightM + 0.5, part.wallHeightM + part.roofHeightM - rise);
  } else {
    next.wallHeightM = Math.max(part.minHeightM + 0.5, top - rise);
    // Its top is where the survey saw it: measured from this ground, it stands on it (`standing`).
    next.groundM = groundZ;
    next.provenance.height = "observed";
    next.provenance.heightRule =
      `LiDAR (${USGS_LIDAR_SOURCE.attribution}, ${dataset}): the fitted roof's top ${fit.topZ.toFixed(2)} m less the ground ` +
      `${groundZ.toFixed(2)} m (5th percentile of ${ground.length} ground returns ${near ? "beside it" : "further out: none beside it"}), ` +
      `${fit.inliers} of ${fit.n} ${classed ? "returns classed building" : "first returns"} within ${fit.rmsM.toFixed(2)} m rms` +
      (!classed && returns.split ? `; ${returns.split} first returns of pulses that went on through (leaves) left out` : "");
  }
  return { part: next, measure };
}

/**
 * A bridge's support (`bridge:support`) with no height tag. It stands on the ground under it (the median of its
 * ground returns inside, else of those round it). Its top is flat (a pier, a pylon or an abutment holds a deck up):
 * the flat level its own returns fit, the deck's left out (OBSERVED); else, where the deck covers it and it shows no
 * top of its own, the deck's underside: the median of the deck's returns over it (`over`) less `DECK_DEPTH_M`, an
 * assumed depth (DERIVED). Before this rule the deck's returns were the support's roof, fitted by any shape: Fort
 * Point's pylons S1 and S2 took skillions 68 to 75 m high, their tops 78 to 95 m up, over a deck 61 to 67 m up.
 */
/** A support's top fitted with a larger rms than this (m) is not a top: its returns are its sides. */
export const SUPPORT_TOP_RMS_M = 1.5;

export function measureSupport(part: BuildingPart, returns: FootprintReturns, dataset: string): { part: BuildingPart; measure: LidarMeasure } {
  const inside = (returns.groundIn?.length ?? 0) >= 3;
  // Round it, the median: a pier at the water's edge has the beach on one side, and stands on neither its lowest nor its highest.
  const ring = returns.ground.length >= 3 ? returns.ground : returns.groundFar;
  const groundZ = inside ? median(returns.groundIn!) : ring.length >= 3 ? median(ring) : null;
  const groundRule = `${groundZ?.toFixed(2)} m (the median of ${inside ? `${returns.groundIn!.length} ground returns under it` : `${ring.length} ground returns round it`})`;
  const over = returns.over ?? [];
  const measure: LidarMeasure = { id: part.id, roofReturns: returns.roof.length / 3, groundReturns: inside ? returns.groundIn!.length : returns.ground.length, groundZ, fit: null };
  if (groundZ === null) return { part, measure: { ...measure, why: "a support with under 3 ground returns under or round it" } };
  const lat0 = part.outline[0]![0], k = Math.cos((lat0 * Math.PI) / 180);
  const mx0 = lonToMerc(part.outline[0]![1]), my0 = latToMerc(lat0);
  const fp: Vec2[] = part.outline.map(([la, lo]) => [(lonToMerc(lo) - mx0) * k, (latToMerc(la) - my0) * k]);
  // Its sides and the ground seen past it give returns at every height under its top: the top is the highest tenth.
  const zs = returns.roof.filter((_, i) => i % 3 === 2).sort((a, b) => a - b);
  const cut = zs[Math.floor(zs.length * 0.9)] ?? Infinity;
  const pts: number[] = [];
  for (let i = 0; i < returns.roof.length; i += 3)
    if (returns.roof[i + 2]! >= cut) pts.push((returns.roof[i]! - mx0) * k, (returns.roof[i + 1]! - my0) * k, returns.roof[i + 2]!);
  const flat = fitRoof(fp, pts, { shape: "flat", across: false, directionDeg: null });
  const fit = flat && flat.rmsM <= SUPPORT_TOP_RMS_M ? flat : null;
  measure.fit = fit;
  let topZ: number, rule: string, kind: ProvenanceKind;
  if (fit) {
    topZ = fit.topZ;
    kind = "observed";
    rule = `its flat top, fitted to ${fit.inliers} of the highest tenth (${fit.n}) of its ${zs.length} first returns within ${fit.rmsM.toFixed(2)} m rms${over.length ? ` (${over.length} returns of the deck over it left out)` : ""}, ${topZ.toFixed(2)} m`;
  } else if (over.length >= MIN_ROOF_RETURNS) {
    topZ = median(over) - DECK_DEPTH_M;
    kind = "derived";
    rule = `up to its deck: the median of ${over.length} deck returns over it ${(topZ + DECK_DEPTH_M).toFixed(2)} m, less an assumed deck depth of ${DECK_DEPTH_M} m`;
  } else return { part, measure: { ...measure, why: `a support with under ${MIN_ROOF_RETURNS} returns of its own or of a deck over it` } };
  const height = topZ - groundZ;
  if (height < 2) return { part, measure: { ...measure, why: `a support whose top is ${height.toFixed(1)} m over its ground` } };
  const next: BuildingPart = {
    ...part,
    groundM: groundZ,
    minHeightM: 0,
    wallHeightM: height,
    roofHeightM: 0,
    roofShape: part.provenance.roof === "observed" ? part.roofShape : "flat",
    provenance: {
      ...part.provenance,
      height: kind,
      heightRule: `a bridge support (bridge:support=${part.bridgeSupport}; ${USGS_LIDAR_SOURCE.attribution}, ${dataset}): ${rule}, over the ground ${groundRule}`,
      ...(part.provenance.roof === "observed" ? {} : { roof: "derived" as const, roofRule: "flat: a support holds a deck" }),
    },
  };
  return { part: next, measure };
}

/** A building whose footprint is at least this share under a mapped deck (with `DECK_MARGIN_M`) is not measured. */
export const UNDER_DECK_SHARE = 0.5;

/** Fewer deck returns than this over a deck's outline, and it is not drawn: no survey saw it. */
export const MIN_DECK_RETURNS = 20;
/** A deck less than this over the ground round it (m) is at grade: the terrain draws it. */
export const DECK_CLEARANCE_M = 2.5;

/**
 * A deck's height from its own returns: those its survey classes bridge deck (17) where there are enough, else every
 * first return over it. A plane is fitted to them, robustly (within 2 m of their median, then within 0.5 m of the
 * first plane: a car, a lamp, a cable or a tower stands above the deck, a return through a gap below it). The deck's
 * surface is that plane (a skillion where it slopes), its underside `DECK_DEPTH_M` under its lowest corner (assumed).
 * Null, with why, where it has too few returns or stands at grade.
 */
export function measureDeck(part: BuildingPart, returns: FootprintReturns, dataset: string): { part: BuildingPart | null; measure: LidarMeasure } {
  const classed = (returns.deckClass?.length ?? 0) / 3 >= MIN_DECK_RETURNS;
  const pts = classed ? returns.deckClass! : returns.roof;
  const groundZ = groundOf(returns.ground.length >= 3 ? returns.ground : returns.groundFar);
  const measure: LidarMeasure = { id: part.id, roofReturns: pts.length / 3, groundReturns: returns.ground.length, groundZ, fit: null };
  if (pts.length / 3 < MIN_DECK_RETURNS) return { part: null, measure: { ...measure, why: `a deck with under ${MIN_DECK_RETURNS} returns` } };
  const lat0 = part.outline[0]![0], k = Math.cos((lat0 * Math.PI) / 180);
  const mx0 = lonToMerc(part.outline[0]![1]), my0 = latToMerc(lat0);
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  for (let i = 0; i < pts.length; i += 3) xs.push((pts[i]! - mx0) * k), ys.push((pts[i + 1]! - my0) * k), zs.push(pts[i + 2]!);
  const z0 = median(zs);
  let keep = zs.map((z) => Math.abs(z - z0) <= 2);
  let plane = fitPlane(xs, ys, zs, keep);
  if (plane) {
    const p = plane;
    keep = zs.map((z, i) => Math.abs(z - (p[0] + p[1] * xs[i]! + p[2] * ys[i]!)) <= 0.5);
    plane = fitPlane(xs, ys, zs, keep) ?? plane;
  }
  const inliers = keep.filter(Boolean).length;
  if (!plane || inliers < MIN_DECK_RETURNS) return { part: null, measure: { ...measure, why: `a deck whose returns fit no plane (${inliers} within 0.5 m)` } };
  const [a, b, c] = plane;
  const fp = part.outline.map(([la, lo]) => [(lonToMerc(lo) - mx0) * k, (latToMerc(la) - my0) * k] as const);
  const corner = fp.map(([x, y]) => a + b * x + c * y);
  const low = Math.min(...corner), high = Math.max(...corner);
  if (groundZ !== null && low - groundZ < DECK_CLEARANCE_M) return { part: null, measure: { ...measure, why: `a deck at grade (${(low - groundZ).toFixed(1)} m over the ground round it)` } };
  let rms = 0;
  zs.forEach((z, i) => keep[i] && (rms += (z - (a + b * xs[i]! + c * ys[i]!)) ** 2));
  rms = Math.sqrt(rms / inliers);
  const rise = high - low;
  const sloped = rise > 0.2;
  const next: BuildingPart = {
    ...part,
    groundM: low - DECK_DEPTH_M,
    minHeightM: 0,
    wallHeightM: DECK_DEPTH_M,
    roofHeightM: sloped ? rise : 0,
    roofShape: sloped ? "skillion" : "flat",
    // The plane falls along −(b, c): its compass bearing.
    roofDirectionDeg: sloped ? ((Math.atan2(-b, -c) * 180) / Math.PI + 360) % 360 : null,
    provenance: {
      ...part.provenance,
      height: "observed",
      roof: "derived",
      heightRule:
        `LiDAR (${USGS_LIDAR_SOURCE.attribution}, ${dataset}): the deck's surface, a plane through ${inliers} of ${pts.length / 3} ` +
        `${classed ? "returns classed bridge deck (17)" : "first returns over it"} (rms ${rms.toFixed(2)} m), ${low.toFixed(2)} to ${high.toFixed(2)} m; ` +
        `its underside ${DECK_DEPTH_M} m under it (approximated: the depth is assumed)`,
      roofRule: `the deck's fitted plane${sloped ? `, falling ${rise.toFixed(2)} m across it` : ", level"}`,
    },
  };
  return { part: next, measure };
}

/** The least-squares plane z = a + b·x + c·y through the kept points, or null where they do not hold one. */
function fitPlane(xs: number[], ys: number[], zs: number[], keep: boolean[]): [number, number, number] | null {
  let n = 0, sx = 0, sy = 0, sz = 0;
  for (let i = 0; i < zs.length; i++) if (keep[i]) (n++, (sx += xs[i]!), (sy += ys[i]!), (sz += zs[i]!));
  if (n < 3) return null;
  const mx = sx / n, my = sy / n, mz = sz / n;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (let i = 0; i < zs.length; i++) {
    if (!keep[i]) continue;
    const dx = xs[i]! - mx, dy = ys[i]! - my, dz = zs[i]! - mz;
    (xx += dx * dx), (xy += dx * dy), (yy += dy * dy), (xz += dx * dz), (yz += dy * dz);
  }
  const det = xx * yy - xy * xy;
  // Returns along one line hold no slope across it: the deck is drawn level.
  if (det < 1e-6 * Math.max(1, xx * yy)) return [mz, 0, 0];
  const b = (xz * yy - yz * xy) / det, c = (yz * xx - xz * xy) / det;
  return [mz - b * mx - c * my, b, c];
}

/**
 * Where neither a tag, the levels nor the LiDAR gave a height, a dataset's estimate (DERIVED, named); else the part
 * keeps its synthetic default.
 */
export function withEstimate(part: BuildingPart): BuildingPart {
  if (part.provenance.height !== "synthetic" || !part.heightEstimate) return part;
  const wall = Math.max(part.minHeightM + 0.5, part.heightEstimate.m - part.roofHeightM);
  return {
    ...part,
    wallHeightM: wall,
    provenance: { ...part.provenance, height: "derived", heightRule: `an estimate of ${part.heightEstimate.source}: ${part.heightEstimate.m.toFixed(1)} m` },
  };
}

export interface LidarBuildings {
  parts: BuildingPart[];
  dataset: string | null;
  depth: number;
  nodes: number;
  lazBytes: number;
  measures: LidarMeasure[];
}

/**
 * The parts with what the LiDAR over them says (`measurePart` each, then `withEstimate`), read from the dataset that
 * covers their middle at `spacingM` ground metres between points. Parts whose height and roof are both tagged are
 * passed through unread.
 */
export async function lidarBuildings(
  io: LidarIo,
  parts: BuildingPart[],
  { spacingM = 1, ringM = 4, decks = [], drawDecks = decks }: { spacingM?: number; ringM?: number; decks?: readonly BridgeDeck[]; drawDecks?: readonly BridgeDeck[] } = {},
): Promise<LidarBuildings> {
  // Every part learns the decks over it (its roof's orthophoto there is theirs), measured or not.
  const covered = (p: BuildingPart): BuildingPart => {
    const over = decks.length ? decksOver(decks, p.outline).map((d) => d.ring) : [];
    return over.length ? { ...p, decksOver: over } : p;
  };
  const decksAsParts = drawDecks.map(deckPart);
  const onDeckLatLon = deckMask(decks, DECK_MARGIN_M);
  // A building mostly under a deck is not measured: the LiDAR saw the bridge over it (a support is: it reaches the deck).
  const measures: LidarMeasure[] = [];
  const todo = parts
    .map((p, i) => [p, i] as const)
    .filter(([p]) => p.provenance.height !== "observed" || p.provenance.roof !== "observed")
    .filter(([p]) => {
      if (p.bridgeSupport || !decks.length) return true;
      const share = shareUnder(p.outline, onDeckLatLon);
      if (share < UNDER_DECK_SHARE) return true;
      measures.push({ id: p.id, roofReturns: 0, groundReturns: 0, groundZ: null, fit: null, why: `under a bridge deck (${Math.round(share * 100)} % of it): its returns are the bridge's` });
      return false;
    });
  const none = { dataset: null, depth: 0, nodes: 0, lazBytes: 0, measures };
  if (!todo.length && !decksAsParts.length) return { parts: parts.map(withEstimate).map(covered), ...none };
  const onDeckBare = deckMask(decks);
  const onDeck = (x: number, y: number, margin: boolean) => (margin ? onDeckLatLon : onDeckBare)(mercToLat(y), mercToLon(x));
  const got = await lidarReturns(io, [...todo.map(([p]) => p), ...decksAsParts], { spacingM, ringM, onDeck });
  if (!got.dataset) return { parts: parts.map(withEstimate).map(covered), ...none };
  const out = [...parts];
  todo.forEach(([p, i], k) => {
    const m = measurePart(p, got.returns[k]!, got.dataset!);
    out[i] = m.part;
    measures.push(m.measure);
  });
  // A deck no survey saw is not drawn.
  const drawn: BuildingPart[] = [];
  decksAsParts.forEach((p, k) => {
    const m = measureDeck(p, got.returns[todo.length + k]!, got.dataset!);
    if (m.part) drawn.push(m.part);
    measures.push(m.measure);
  });
  return { parts: [...out.map(withEstimate).map(covered), ...drawn], dataset: got.dataset, depth: got.depth, nodes: got.nodes, lazBytes: got.lazBytes, measures };
}

/**
 * The returns over each part and round it (`FootprintSampler`), from the newest survey over their middle that holds
 * points over their box, at `spacingM` ground metres between points; `dataset` null where none does.
 */
export async function lidarReturns(
  io: LidarIo,
  todoParts: readonly BuildingPart[],
  { spacingM = 1, ringM = 4, onDeck }: { spacingM?: number; ringM?: number; onDeck?: (x: number, y: number, margin: boolean) => boolean } = {},
): Promise<{ returns: FootprintReturns[]; dataset: string | null; depth: number; nodes: number; lazBytes: number }> {
  const todo = todoParts.map((p) => [p] as const);
  if (!todo.length) return { returns: [], dataset: null, depth: 0, nodes: 0, lazBytes: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [p] of todo)
    for (const [la, lo] of p.outline) {
      const x = lonToMerc(lo), y = latToMerc(la);
      (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y));
    }
  const lat = todo[0]![0].outline[0]![0];
  const scale = 1 / Math.cos((lat * Math.PI) / 180);
  const pad = ringM * scale + 1;
  const box: [number, number, number, number] = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  const sampler = new FootprintSampler(todo.map(([p]) => p), ringM, onDeck);
  // The newest survey over the middle that holds points over the box; one the bucket lacks or cannot read is passed over.
  const centre = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] as const;
  let dataset: string | null = null;
  let read = { depth: 0, nodes: 0, lazBytes: 0 };
  for (const survey of lidarSurveysFor(mercToLat(centre[1]), mercToLon(centre[0])).slice(0, 3)) {
    const got = await eachLidarPoint(io, survey.name, box, spacingM * scale, (p) => sampler.add(p)).catch((e) => {
      if (e instanceof LidarUnavailable) return null;
      throw e;
    });
    if (got && got.nodes) {
      dataset = survey.name;
      read = got;
      break;
    }
  }
  return { returns: sampler.returns, dataset, ...read };
}

// ── a region's OSM answers ──────────────────────────────────────────────────────────────────────────────────────

/** The box [west, south, east, north] of the parts' outlines, or null for no parts: an empty set has no box. */
export function footprintsBox(parts: readonly BuildingPart[]): [number, number, number, number] | null {
  if (!parts.length) return null;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const p of parts) for (const [la, lo] of p.outline) (w = Math.min(w, lo)), (e = Math.max(e, lo)), (s = Math.min(s, la)), (n = Math.max(n, la));
  return [w, s, e, n];
}

/** One OSM buildings tile as a reader got it: its Overpass answer, or the error that kept it. */
export interface OsmTileRead {
  tile: string;
  answer: { elements?: OsmElement[] } | null;
  error?: string;
}

/**
 * The parts of a region's OSM tiles, and which tiles were not read. A tile Overpass refused is "buildings unavailable"
 * there, never an empty tile: `unavailable` names the tiles and the first error, and is null only when every tile was
 * read.
 */
export function osmPartsOf(reads: readonly OsmTileRead[]): { parts: BuildingPart[]; unavailable: { tiles: string[]; of: number; reason: string } | null } {
  const parts: BuildingPart[] = [];
  const failed = reads.filter((r) => !r.answer);
  for (const r of reads) if (r.answer) parts.push(...osmBuildings(r.answer));
  const unique = [...new Map(parts.map((p) => [p.id, p])).values()];
  return {
    parts: unique,
    unavailable: failed.length
      ? { tiles: failed.map((r) => r.tile), of: reads.length, reason: `buildings unavailable: ${failed.length} of ${reads.length} OSM tiles not read (${failed[0]!.error ?? "no answer"})` }
      : null,
  };
}

// ── a tile of buildings, filled ─────────────────────────────────────────────────────────────────────────────────

/** One credit a tile's footprints and heights ask for, with how many of its parts carry it. */
export interface BuildingCredit {
  dataset: string;
  licence: string;
  credit: string;
  parts: number;
}

/** Where each part's footprint, height and roof came from, counted. */
export function buildingCounts(parts: readonly BuildingPart[]) {
  const tally = (m: Record<string, number>, k: string) => ((m[k] = (m[k] ?? 0) + 1), m);
  const heightOf = (r: string) =>
    r.startsWith("LiDAR") ? "lidar" : r.startsWith("Lands Department") ? "landsd" : r === "height tag" ? "tag" : r.startsWith("building:levels") ? "levels" : r.startsWith("an estimate") ? "estimate" : r.startsWith("a bridge support") ? "support" : "default";
  return {
    footprints: parts.reduce((m, p) => tally(m, footprintDataset(p)), {} as Record<string, number>),
    heights: parts.reduce((m, p) => tally(m, heightOf(p.provenance.heightRule)), {} as Record<string, number>),
    roofs: parts.reduce((m, p) => tally(m, `${p.roofShape} ${p.provenance.roof}`), {} as Record<string, number>),
    holes: parts.filter((p) => p.holes.length).length,
    /** Roofs drawn as the faces of several planes (`roofFaces`), not as one shape. */
    roofsOfFaces: parts.filter((p) => p.roofFaces).length,
    /** Bridge decks drawn as parts, the parts under a mapped deck (their roofs there are not textured), and the supports raised to their deck. */
    decks: parts.filter((p) => p.deck).length,
    underDecks: parts.filter((p) => p.decksOver).length,
    supportsToDeck: parts.filter((p) => p.provenance.heightRule.startsWith("a bridge support")).length,
  };
}

/** The dataset a part's footprint is from: OSM's own, or the one Overture names. */
export function footprintDataset(p: BuildingPart): string {
  return p.id.startsWith("overture/") ? p.provenance.footprintSource.split(" (")[0]! : p.id.startsWith("landsd/") ? LANDSD_BUILDINGS_SOURCE.name : "OpenStreetMap";
}

/** What the door's `buildings` source serves for one tile (`BUILDINGS_SOURCE`). */
export interface BuildingsTile {
  tile: TileCoord;
  /** The parts whose first corner lies in the tile (so a part on a seam is drawn once), filled. */
  parts: BuildingPart[];
  /** The Overture release merged in, or null where no extract of the tile is published (OSM's footprints alone). */
  overture: string | null;
  /** The LiDAR survey read, or null where none covers the tile (the heights are then the tags' and the defaults'). */
  lidar: { dataset: string; nodes: number; lazBytes: number } | null;
  /** Over the HKSAR: what the Lands Department's blocks gave the parts (`landsdHeights`); null where it was not read. */
  landsd: LandsdCounts | null;
  counts: ReturnType<typeof buildingCounts> & { overtureFromOsm: number; overlapping: number; estimatesAttached: number; notMeasured: Record<string, number> };
  /** Every credit the parts ask for: the database's ODbL notice first, then each footprint dataset's and the LiDAR's. */
  credits: BuildingCredit[];
  provenance: GroundProvenance;
}

/**
 * One tile's buildings filled: OSM's parts (the tile's Overpass answer), Overture's footprints of other datasets where
 * OSM has none (the tile's published extract, or null), then `lidarBuildings` over the parts whose first corner is in
 * the tile. Over the HKSAR the Lands Department's blocks (`landsd`, read for the tile's box) give the heights first
 * (`landsdHeights`, matched over every part read, so a tower another tile's part matches is not added here). Every
 * part keeps its footprint's source, licence and credit; the tile lists the credits.
 */
export async function buildingsForTile(
  io: LidarIo,
  tile: TileCoord,
  osm: BuildingPart[],
  overture: OvertureAnswer | null,
  decks: readonly BridgeDeck[] = [],
  landsd: { blocks: readonly LandsdBlock[]; withoutHeights: number } | null = null,
): Promise<BuildingsTile> {
  const merged = overture ? mergeOverture(osm, overture) : null;
  const [w, s, e, n] = tileLonLatBounds(tile);
  const inTile = ([la, lo]: [number, number]) => lo >= w && lo < e && la > s && la <= n;
  const hk = landsd ? landsdHeights(merged?.parts ?? osm, landsd.blocks, landsd.withoutHeights) : null;
  const here = [...(hk?.parts ?? merged?.parts ?? osm).filter((p) => inTile(p.outline[0]!)).flatMap((p) => [p, ...(hk?.towers.get(p.id) ?? [])]), ...(hk?.only.filter((p) => inTile(p.outline[0]!)) ?? [])];
  // Every deck over the tile masks the returns; the decks whose first corner is in it are drawn here, once.
  const drawDecks = decks.filter((d) => inTile(d.ring[0]!));
  const lidar = here.length || drawDecks.length ? await lidarBuildings(io, here, { decks, drawDecks }) : null;
  const parts = lidar?.parts ?? here.map(withEstimate);
  const notMeasured: Record<string, number> = {};
  for (const m of lidar?.measures ?? []) {
    const why = m.why?.replace(/[\d.]+/g, "#");
    if (why) notMeasured[why] = (notMeasured[why] ?? 0) + 1;
  }
  const credits = new Map<string, BuildingCredit>();
  const credit = (dataset: string, licence: string, text: string) => {
    const c = credits.get(text) ?? { dataset, licence, credit: text, parts: 0 };
    c.parts++;
    credits.set(text, c);
  };
  for (const p of parts) {
    credit(footprintDataset(p), p.provenance.footprintLicence, p.provenance.footprintCredit);
    if (lidar?.dataset && p.provenance.heightRule.startsWith("LiDAR")) credit(lidar.dataset, USGS_LIDAR_SOURCE.licence, USGS_LIDAR_SOURCE.attribution);
    if (p.provenance.heightRule.startsWith("Lands Department") && p.provenance.footprintCredit !== LANDSD_BUILDINGS_SOURCE.attribution)
      credit(LANDSD_BUILDINGS_SOURCE.name, LANDSD_BUILDINGS_SOURCE.licence, LANDSD_BUILDINGS_SOURCE.attribution);
  }
  const list = [...credits.values()].sort((a, b) => b.parts - a.parts);
  const fromOverture = parts.some((p) => p.id.startsWith("overture/"));
  // A derived database of OSM's (and of Overture's ODbL theme): its notice leads, whatever the footprints are.
  const odbl = `© OpenStreetMap contributors${fromOverture ? `; ${OVERTURE_CREDIT}` : ""}. A database under the Open Database License (ODbL 1.0)`;
  return {
    tile,
    parts,
    overture: overture?.release ?? null,
    lidar: lidar?.dataset ? { dataset: lidar.dataset, nodes: lidar.nodes, lazBytes: lidar.lazBytes } : null,
    landsd: hk?.counts ?? null,
    counts: {
      ...buildingCounts(parts),
      overtureFromOsm: merged?.counts.overtureFromOsm ?? 0,
      overlapping: merged?.counts.overlapping ?? 0,
      estimatesAttached: merged?.counts.estimatesAttached ?? 0,
      notMeasured,
    },
    credits: [{ dataset: "database", licence: "ODbL-1.0", credit: odbl, parts: parts.length }, ...list],
    provenance: {
      kind: "derived",
      source: `Buildings filled: OpenStreetMap${overture ? `, Overture Maps ${overture.release}` : ""}${hk ? `, ${LANDSD_BUILDINGS_SOURCE.name}` : ""}${lidar?.dataset ? `, USGS 3DEP LiDAR ${lidar.dataset}` : ""}`,
      licence: "ODbL-1.0",
      attribution: [odbl, ...list.map((c) => c.credit)].join("; "),
      method:
        "OSM's parts; Overture's footprints of other datasets where no OSM footprint overlaps (mergeOverture); over the HKSAR, heights from the Lands Department's blocks and its towers on podiums as parts (landsdHeights); heights and roofs fitted to the LiDAR's returns where no tag gives them (lidarBuildings); each part's provenance says which",
    },
  };
}
