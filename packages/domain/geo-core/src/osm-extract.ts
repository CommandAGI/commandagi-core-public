// OUR OSM EXTRACT, TILED — what the Overpass API would answer for one tile of an OSM source, made from OSM data read
// out of a Geofabrik PBF (scripts/workbench/matrix-osm-extract.mjs reads the file; docs/worlds-and-runs.md § the
// Matrix's photoreal ground, "OSM from our own extract"). The door serves these tiles in place of Overpass's, so every
// reader of an answer (`osmBuildings`, `osmFeatures`, `landCoverAreas`) reads them unchanged.
//
// Each filter here is the Overpass QL of ./ground-sources.ts (`buildingsQuery`, `featuresQuery`, `landCoverQuery`)
// written as a test of tags, and each answer has the shape that QL's output gives: `out body;>;out skel qt;` (the
// matched elements with their tags, then the nodes and member ways they reach, without tags, a way printed twice
// where it is both) or `out geom` (each element with its whole geometry). Overpass's `(bbox)` on a way is a segment
// that meets the box; on a relation, a member that does. Pure: no file, no network.

import type { TileCoord } from "./terrain.js";
import {
  OSM_BUILDINGS_SOURCE,
  OSM_FEATURES_SOURCE,
  OSM_LANDCOVER_SOURCE,
  STRUCTURES_ZOOM,
  featuresBox,
  osmAnswerProvenance,
  tileLonLatBounds,
  type GroundSource,
} from "./ground-sources.js";

export type Tags = Record<string, string>;
export interface OsmWay {
  id: number;
  refs: number[];
  tags?: Tags;
}
export interface OsmMember {
  type: "node" | "way" | "relation";
  ref: number;
  role: string;
}
export interface OsmRelation {
  id: number;
  members: OsmMember[];
  tags?: Tags;
}
/** The OSM data of a region: node positions [lat, lon], the tagged nodes' tags, the ways and relations kept. */
export interface OsmData {
  coord(id: number): readonly [number, number] | undefined;
  nodeTags: Map<number, Tags>;
  ways: Map<number, OsmWay>;
  relations: Map<number, OsmRelation>;
}

/** [west, south, east, north] in degrees. */
export type Box = [number, number, number, number];

// ── the filters: the Overpass QL of ground-sources.ts as tag tests ──────────────────────────────────────────────

const has = (t: Tags | undefined, k: string) => t?.[k] !== undefined;
const isIn = (t: Tags | undefined, k: string, values: readonly string[]) => t?.[k] !== undefined && values.includes(t[k]!);

const building = (t?: Tags) => has(t, "building") || has(t, "building:part");
const waterArea = (t?: Tags) =>
  t?.natural === "water" || t?.waterway === "riverbank" || isIn(t, "landuse", ["reservoir", "basin"]);
const landCover = (t?: Tags) => t?.natural === "wood" || isIn(t, "landuse", ["forest", "orchard"]) || t?.leisure === "park" || isIn(t, "natural", ["scrub", "heath"]);

type Kind = "node" | "way" | "relation";

/** Whether an element is one `source`'s query at zoom `z` selects (before its box). */
export function osmMatches(source: GroundSource, z: number, kind: Kind, tags: Tags | undefined): boolean {
  if (!tags) return false;
  if (source.id === OSM_BUILDINGS_SOURCE.id) return kind === "way" ? building(tags) : kind === "relation" && building(tags) && tags.type === "multipolygon";
  if (source.id === OSM_LANDCOVER_SOURCE.id) {
    if (kind === "node") return tags.natural === "tree";
    if (kind === "way") return landCover(tags) || tags.natural === "tree_row";
    return landCover(tags) && tags.type === "multipolygon";
  }
  if (source.id === OSM_FEATURES_SOURCE.id) {
    const structures = z >= STRUCTURES_ZOOM;
    if (kind === "relation") return waterArea(tags);
    if (kind === "way")
      return (
        tags.natural === "coastline" || waterArea(tags) || isIn(tags, "man_made", ["pier", "breakwater", "groyne"]) ||
        (structures && (isIn(tags, "man_made", ["mast", "tower", "crane", "bridge"]) || isIn(tags, "power", ["line", "minor_line"]) || has(tags, "aerialway") || has(tags, "bridge")))
      );
    return structures && (isIn(tags, "man_made", ["mast", "tower", "communications_tower", "flagpole", "chimney", "crane"]) || tags.power === "tower");
  }
  return false;
}

/** Whether any OSM source at any zoom wants an element with these tags: what a reader of the PBF keeps. */
export function osmWanted(kind: Kind, tags: Tags | undefined): boolean {
  return [OSM_BUILDINGS_SOURCE, OSM_FEATURES_SOURCE, OSM_LANDCOVER_SOURCE].some((s) => osmMatches(s, STRUCTURES_ZOOM, kind, tags));
}

/** The box a source's query reads for a tile: the tile, or for the features the tile and `FEATURES_MARGIN` past it. */
export function osmQueryBox(source: GroundSource, t: TileCoord): Box {
  return source.id === OSM_FEATURES_SOURCE.id ? featuresBox(t) : tileLonLatBounds(t);
}

// ── the tiles a region publishes ────────────────────────────────────────────────────────────────────────────────

/** The zooms of each source's tiles in an extract: what the viewer and the door ask for. */
export const OSM_EXTRACT_ZOOMS: Readonly<Record<string, readonly number[]>> = Object.freeze({
  [OSM_BUILDINGS_SOURCE.id]: [16],
  [OSM_LANDCOVER_SOURCE.id]: [16],
  // The viewer's water reads zooms 10 to 14 (water.ts `waterFeaturesTile`); a trees tile reads 16.
  [OSM_FEATURES_SOURCE.id]: [10, 11, 12, 13, 14, 16],
});

function tileRange(box: Box, z: number): { x0: number; x1: number; y0: number; y1: number } {
  const n = 2 ** z;
  const x = (lon: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const y = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)));
  };
  return { x0: x(box[0]), x1: x(box[2]), y0: y(box[3]), y1: y(box[1]) };
}

/**
 * The features zooms a region's far box holds: the water of the far ground. A drawn tile of zoom 10 to 12 reads a
 * zoom-10 features tile, 13 reads 11 and 14 reads 12 (water.ts `waterFeaturesTile`); the finer ones are near the eye.
 * Outside the bay-area box Overpass did not answer the Golden Gate ride's zoom-10 tiles offshore in 120 s, and 84 drawn
 * tiles never knew their water (2026-11-09).
 */
export const OSM_EXTRACT_FAR_ZOOMS: readonly number[] = Object.freeze([10, 11, 12]);

/**
 * Every tile of every OSM source that meets `box`, at the source's extract zooms, and, with `farBox`, the features
 * tiles of `OSM_EXTRACT_FAR_ZOOMS` that meet it: a ride's far ground, at a cost of hundreds of tiles, not the hundred
 * thousand zoom-16 tiles a box that wide holds.
 */
export function osmExtractTiles(box: Box, farBox?: Box): Array<{ source: GroundSource; tile: TileCoord }> {
  const out: Array<{ source: GroundSource; tile: TileCoord }> = [];
  const named = new Set<string>();
  const add = (source: GroundSource, b: Box, z: number) => {
    const r = tileRange(b, z);
    for (let x = r.x0; x <= r.x1; x++)
      for (let y = r.y0; y <= r.y1; y++) {
        const k = `${source.id}/${z}/${x}/${y}`;
        if (!named.has(k)) (named.add(k), out.push({ source, tile: { z, x, y } }));
      }
  };
  for (const source of [OSM_BUILDINGS_SOURCE, OSM_FEATURES_SOURCE, OSM_LANDCOVER_SOURCE]) for (const z of OSM_EXTRACT_ZOOMS[source.id]!) add(source, box, z);
  if (farBox) for (const z of OSM_EXTRACT_FAR_ZOOMS) add(OSM_FEATURES_SOURCE, farBox, z);
  return out;
}

// ── geometry: Overpass's (bbox) ─────────────────────────────────────────────────────────────────────────────────

const inBox = (b: Box, lat: number, lon: number) => lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];

/** Whether the segment from a to b ([lat, lon]) meets the box (Liang–Barsky). */
function segmentMeets(b: Box, a: readonly [number, number], c: readonly [number, number]): boolean {
  let t0 = 0, t1 = 1;
  const dx = c[1] - a[1], dy = c[0] - a[0];
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  return clip(-dx, a[1] - b[0]) && clip(dx, b[2] - a[1]) && clip(-dy, a[0] - b[1]) && clip(dy, b[3] - a[0]);
}

function wayMeets(data: OsmData, w: OsmWay, b: Box): boolean {
  let prev: readonly [number, number] | undefined;
  for (const r of w.refs) {
    const p = data.coord(r);
    if (!p) { prev = undefined; continue; }
    if (inBox(b, p[0], p[1])) return true;
    if (prev && segmentMeets(b, prev, p)) return true;
    prev = p;
  }
  return false;
}

function relationMeets(data: OsmData, rel: OsmRelation, b: Box): boolean {
  for (const m of rel.members) {
    if (m.type === "node") {
      const p = data.coord(m.ref);
      if (p && inBox(b, p[0], p[1])) return true;
    } else if (m.type === "way") {
      const w = data.ways.get(m.ref);
      if (w && wayMeets(data, w, b)) return true;
    }
  }
  return false;
}

function boxOfRefs(data: OsmData, refs: readonly number[], into: Box): Box {
  for (const r of refs) {
    const p = data.coord(r);
    if (!p) continue;
    into[0] = Math.min(into[0], p[1]); into[2] = Math.max(into[2], p[1]);
    into[1] = Math.min(into[1], p[0]); into[3] = Math.max(into[3], p[0]);
  }
  return into;
}
const emptyBox = (): Box => [Infinity, Infinity, -Infinity, -Infinity];

// ── the tiler ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The grid an index buckets elements by: zoom-14 cells, about 2 km at 38°N. */
const INDEX_ZOOM = 14;

type Candidate = { kind: Kind; id: number };

/**
 * The extract's tiles. `date` is the OSM data's state (the PBF's replication timestamp, ISO), `extract` names the
 * Geofabrik file; both go into each tile's provenance with OSM's licence and credit.
 */
export class OsmTiler {
  private readonly index = new Map<string, Map<string, Candidate[]>>();
  constructor(private readonly data: OsmData, private readonly extract: string, private readonly date: string) {}

  /** The candidates of a source at a zoom, bucketed by zoom-14 cell: the elements its filter selects. */
  private cells(source: GroundSource, z: number): Map<string, Candidate[]> {
    const k = `${source.id}@${z >= STRUCTURES_ZOOM ? "fine" : "coarse"}`;
    let cells = this.index.get(k);
    if (cells) return cells;
    cells = new Map();
    const add = (c: Candidate, b: Box) => {
      if (!(b[0] <= b[2])) return;
      const r = tileRange(b, INDEX_ZOOM);
      for (let x = r.x0; x <= r.x1; x++)
        for (let y = r.y0; y <= r.y1; y++) {
          const key = `${x}/${y}`;
          (cells!.get(key) ?? cells!.set(key, []).get(key)!).push(c);
        }
    };
    const { data } = this;
    for (const [id, tags] of data.nodeTags)
      if (osmMatches(source, z, "node", tags)) {
        const p = data.coord(id);
        if (p) add({ kind: "node", id }, [p[1], p[0], p[1], p[0]]);
      }
    for (const w of data.ways.values()) if (osmMatches(source, z, "way", w.tags)) add({ kind: "way", id: w.id }, boxOfRefs(data, w.refs, emptyBox()));
    for (const rel of data.relations.values())
      if (osmMatches(source, z, "relation", rel.tags)) {
        const b = emptyBox();
        for (const m of rel.members) {
          if (m.type === "way") { const w = data.ways.get(m.ref); if (w) boxOfRefs(data, w.refs, b); }
          else if (m.type === "node") boxOfRefs(data, [m.ref], b);
        }
        add({ kind: "relation", id: rel.id }, b);
      }
    this.index.set(k, cells);
    return cells;
  }

  /** The elements a source's query selects for a tile, in the order Overpass prints a union: nodes, ways, relations. */
  select(source: GroundSource, t: TileCoord): { nodes: number[]; ways: OsmWay[]; relations: OsmRelation[] } {
    const b = osmQueryBox(source, t);
    const cells = this.cells(source, t.z);
    const r = tileRange(b, INDEX_ZOOM);
    const seen = new Set<string>();
    const nodes: number[] = [], ways: OsmWay[] = [], relations: OsmRelation[] = [];
    for (let x = r.x0; x <= r.x1; x++)
      for (let y = r.y0; y <= r.y1; y++)
        for (const c of cells.get(`${x}/${y}`) ?? []) {
          const k = `${c.kind}/${c.id}`;
          if (seen.has(k)) continue;
          seen.add(k);
          if (c.kind === "node") {
            const p = this.data.coord(c.id)!;
            if (inBox(b, p[0], p[1])) nodes.push(c.id);
          } else if (c.kind === "way") {
            const w = this.data.ways.get(c.id)!;
            if (wayMeets(this.data, w, b)) ways.push(w);
          } else {
            const rel = this.data.relations.get(c.id)!;
            if (relationMeets(this.data, rel, b)) relations.push(rel);
          }
        }
    const byId = <T extends { id: number }>(a: T, c: T) => a.id - c.id;
    return { nodes: nodes.sort((a, c) => a - c), ways: ways.sort(byId), relations: relations.sort(byId) };
  }

  /** The tile as the Overpass API would answer the source's query, with our provenance. */
  answer(source: GroundSource, t: TileCoord): { version: number; generator: string; elements: unknown[]; provenance: unknown } {
    const sel = this.select(source, t);
    const elements = source.id === OSM_LANDCOVER_SOURCE.id ? this.geom(sel) : this.bodyAndSkel(sel);
    return {
      version: 0.6,
      generator: "CommandAGI OSM extract (scripts/workbench/matrix-osm-extract.mjs)",
      elements,
      provenance: osmAnswerProvenance(source, { answeredBy: "extract", extract: this.extract, date: this.date }),
    };
  }

  private node(id: number, tags?: Tags) {
    const p = this.data.coord(id);
    return p ? { type: "node", id, lat: p[0], lon: p[1], ...(tags ? { tags } : {}) } : null;
  }

  /** `out body;>;out skel qt;` */
  private bodyAndSkel(sel: ReturnType<OsmTiler["select"]>): unknown[] {
    const out: unknown[] = [];
    for (const id of sel.nodes) { const n = this.node(id, this.data.nodeTags.get(id)); if (n) out.push(n); }
    for (const w of sel.ways) out.push({ type: "way", id: w.id, nodes: w.refs, ...(w.tags ? { tags: w.tags } : {}) });
    for (const r of sel.relations) out.push({ type: "relation", id: r.id, members: r.members, ...(r.tags ? { tags: r.tags } : {}) });
    // `>`: the ways' nodes; the relations' member nodes, member ways and those ways' nodes.
    const downNodes = new Set<number>(), downWays = new Map<number, OsmWay>();
    for (const w of sel.ways) for (const n of w.refs) downNodes.add(n);
    for (const r of sel.relations)
      for (const m of r.members) {
        if (m.type === "node") downNodes.add(m.ref);
        else if (m.type === "way") {
          const w = this.data.ways.get(m.ref);
          if (!w) continue;
          downWays.set(w.id, w);
          for (const n of w.refs) downNodes.add(n);
        }
      }
    for (const id of [...downNodes].sort((a, c) => a - c)) { const n = this.node(id); if (n) out.push(n); }
    for (const w of [...downWays.values()].sort((a, c) => a.id - c.id)) out.push({ type: "way", id: w.id, nodes: w.refs });
    return out;
  }

  /** `out geom`: each way with its points and bounds; each relation with its members' points. */
  private geom(sel: ReturnType<OsmTiler["select"]>): unknown[] {
    const points = (refs: number[]) => {
      const g: Array<{ lat: number; lon: number }> = [];
      for (const r of refs) { const p = this.data.coord(r); if (!p) return null; g.push({ lat: p[0], lon: p[1] }); }
      return g;
    };
    const bounds = (b: Box) => ({ minlat: b[1], minlon: b[0], maxlat: b[3], maxlon: b[2] });
    const out: unknown[] = [];
    for (const id of sel.nodes) { const n = this.node(id, this.data.nodeTags.get(id)); if (n) out.push(n); }
    for (const w of sel.ways) {
      const g = points(w.refs);
      if (g) out.push({ type: "way", id: w.id, bounds: bounds(boxOfRefs(this.data, w.refs, emptyBox())), nodes: w.refs, geometry: g, ...(w.tags ? { tags: w.tags } : {}) });
    }
    for (const r of sel.relations) {
      const b = emptyBox();
      const members = r.members.map((m) => {
        if (m.type === "way") {
          const w = this.data.ways.get(m.ref);
          const g = w && points(w.refs);
          if (w && g) boxOfRefs(this.data, w.refs, b);
          return g ? { ...m, geometry: g } : { ...m };
        }
        if (m.type === "node") {
          const p = this.data.coord(m.ref);
          if (p) boxOfRefs(this.data, [m.ref], b);
          return p ? { ...m, lat: p[0], lon: p[1] } : { ...m };
        }
        return { ...m };
      });
      out.push({ type: "relation", id: r.id, bounds: bounds(b), members, ...(r.tags ? { tags: r.tags } : {}) });
    }
    return out;
  }
}

/**
 * Whether a query box lies inside an extract's coverage (Geofabrik's `.poly` rings, [lon, lat]): its corners and
 * points along its edges all inside. A tile whose box leaves the extract is not published, so the door asks
 * Overpass for it, which has the whole planet.
 */
export function boxInsideRings(b: Box, rings: ReadonlyArray<ReadonlyArray<readonly [number, number]>>): boolean {
  const inside = (lon: number, lat: number) => {
    let n = 0;
    for (const ring of rings) {
      let c = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) c = !c;
      }
      if (c) n++;
    }
    return n % 2 === 1;
  };
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const lon = b[0] + (b[2] - b[0]) * f, lat = b[1] + (b[3] - b[1]) * f;
    if (!inside(lon, b[1]) || !inside(lon, b[3]) || !inside(b[0], lat) || !inside(b[2], lat)) return false;
  }
  return true;
}

/** The rings of a Geofabrik `.poly` file (osmosis polygon format): sections of "lon lat" lines; a `!` section is a hole. */
export function parsePoly(text: string): Array<Array<[number, number]>> {
  const rings: Array<Array<[number, number]>> = [];
  let ring: Array<[number, number]> | null = null;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines.slice(1)) {
    if (line === "END") { if (ring) rings.push(ring); ring = null; continue; }
    if (!ring) { ring = []; continue; }
    const [lon, lat] = line.split(/\s+/).map(Number);
    if (Number.isFinite(lon) && Number.isFinite(lat)) ring.push([lon!, lat!]);
  }
  return rings;
}
