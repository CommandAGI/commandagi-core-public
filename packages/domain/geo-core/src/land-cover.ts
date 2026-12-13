// SYNTHETIC TREES FROM LAND COVER — where neither a LiDAR survey nor a canopy height model gives trees, OpenStreetMap's
// woods, forests, orchards and parks do (docs/worlds-and-runs.md § the Matrix's photoreal ground, § trees outside 3DEP).
//
// What is observed is only that a wood stands there (a mapper drew its outline). Every tree in it is SYNTHETIC: a jittered
// grid of the class's spacing, each tree's place and height drawn from a hash of the tile and the cell, so the same tile
// always shows the same trees, inside the outline and outside the buildings' footprints. The class sets the spacing and
// the mean height; a tree's height varies ±25 % about it. Nothing here says what species or how tall: the picture is a
// forest, and it is marked as one made up.
//
// Pure: the Overpass answer's polygons, the placement and the provenance. The read is the caller's.

import type { GroundProvenance } from "./ground-sources.js";
import { OSM_LANDCOVER_SOURCE, latToMerc, lonToMerc, mercToLat, mercToLon } from "./ground-sources.js";
import { crownRadiusM, type CrownShape, type Tree, type TreeAnswer, type TreeAsk, type TreeFallback } from "./canopy.js";

export type LandCoverClass = "forest" | "orchard" | "park" | "scrub";

/** Each class's tree spacing and mean height (m). Rules for a picture, not measurements. */
export const LAND_COVER_TREES: Readonly<Record<LandCoverClass, { spacingM: number; heightM: number }>> = Object.freeze({
  forest: { spacingM: 6, heightM: 14 },
  orchard: { spacingM: 5, heightM: 4 },
  park: { spacingM: 18, heightM: 9 },
  // Shrubs of natural=scrub and natural=heath: drawn by the mapped layer (./mapped-trees.ts), never by the wood fallback.
  scrub: { spacingM: 3, heightM: 1.2 },
});

/** Genera of palms a mapper may tag (`genus=*`, or the first word of `species=*`): a palm's crown is a tuft on a bare trunk. */
const PALM_GENERA = new Set(["phoenix", "washingtonia", "cocos", "trachycarpus", "roystonea", "syagrus", "livistona", "butia", "chamaerops", "arecaceae", "archontophoenix", "howea", "sabal", "areca", "elaeis", "borassus", "cycas"]);

/**
 * The crown shape the tags of a wood, a park or one tree name, or null when they name none: a palm genus, a leaf type
 * (`needleleaved` is a conifer, `broadleaved` a broadleaf) or the older `wood=coniferous|deciduous`. Tag values, not words.
 */
export function crownShapeOfTags(tags: Record<string, string> | undefined): CrownShape | null {
  if (!tags) return null;
  const genus = (tags.genus ?? tags.species ?? "").trim().split(/\s+/)[0]?.toLowerCase();
  if (genus && PALM_GENERA.has(genus)) return "palm";
  if (tags.leaf_type === "needleleaved" || tags.wood === "coniferous") return "conifer";
  if (tags.leaf_type === "broadleaved" || tags.wood === "deciduous") return "broadleaf";
  return null;
}

type LatLon = [number, number];

export interface LandCoverArea {
  class: LandCoverClass;
  id: string;
  /** Outer rings and holes, [lat, lon] each. A point is inside when it is inside an odd number of rings. */
  rings: LatLon[][];
  /** The shape the area's tags name; `round` where they name none (the class's own: scrub is `shrub`, an orchard `broadleaf`). */
  shape: CrownShape;
}

interface GeomWay {
  geometry?: Array<{ lat: number; lon: number }>;
  role?: string;
}

export interface LandCoverElement {
  type: string;
  id: number;
  tags?: Record<string, string>;
  lat?: number;
  lon?: number;
  geometry?: GeomWay["geometry"];
  members?: Array<GeomWay & { type?: string }>;
}

function classOf(tags: Record<string, string> | undefined): LandCoverClass | null {
  if (!tags) return null;
  if (tags.natural === "wood" || tags.landuse === "forest") return "forest";
  if (tags.landuse === "orchard") return "orchard";
  if (tags.leisure === "park") return "park";
  if (tags.natural === "scrub" || tags.natural === "heath") return "scrub";
  return null;
}

const shapeOfArea = (cls: LandCoverClass, tags: Record<string, string> | undefined): CrownShape =>
  cls === "scrub" ? "shrub" : (crownShapeOfTags(tags) ?? (cls === "orchard" ? "broadleaf" : "round"));

const key = (p: LatLon) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;

/** Ways joined end to end into closed rings (a multipolygon's outline is often many ways); an open remainder is dropped. */
export function joinRings(ways: readonly LatLon[][]): LatLon[][] {
  const left = ways.filter((w) => w.length >= 2).map((w) => [...w]);
  const rings: LatLon[][] = [];
  while (left.length) {
    let chain = left.pop()!;
    for (let grew = true; grew && key(chain[0]!) !== key(chain.at(-1)!); ) {
      grew = false;
      for (let i = 0; i < left.length; i++) {
        const w = left[i]!;
        const head = key(chain[0]!), tail = key(chain.at(-1)!);
        if (key(w[0]!) === tail) chain = [...chain, ...w.slice(1)];
        else if (key(w.at(-1)!) === tail) chain = [...chain, ...[...w].reverse().slice(1)];
        else if (key(w.at(-1)!) === head) chain = [...w, ...chain.slice(1)];
        else if (key(w[0]!) === head) chain = [...[...w].reverse(), ...chain.slice(1)];
        else continue;
        left.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (chain.length >= 4 && key(chain[0]!) === key(chain.at(-1)!)) rings.push(chain);
  }
  return rings;
}

/** The woods, forests, orchards and parks of an Overpass answer made with `out geom` (ground-sources `landCoverQuery`). */
export function landCoverAreas(answer: { elements?: LandCoverElement[] }): LandCoverArea[] {
  const out: LandCoverArea[] = [];
  const ll = (g: NonNullable<GeomWay["geometry"]>): LatLon[] => g.map((p) => [p.lat, p.lon]);
  for (const e of answer.elements ?? []) {
    const cls = classOf(e.tags);
    if (!cls) continue;
    if (e.type === "way" && e.geometry && e.geometry.length >= 4) {
      const ring = ll(e.geometry);
      if (key(ring[0]!) === key(ring.at(-1)!)) out.push({ class: cls, id: `way/${e.id}`, rings: [ring], shape: shapeOfArea(cls, e.tags) });
    } else if (e.type === "relation" && e.members) {
      const part = (role: string) => joinRings(e.members!.filter((m) => m.type === "way" && (m.role || "outer") === role && m.geometry).map((m) => ll(m.geometry!)));
      const rings = [...part("outer"), ...part("inner")];
      if (rings.length) out.push({ class: cls, id: `relation/${e.id}`, rings, shape: shapeOfArea(cls, e.tags) });
    }
  }
  return out;
}

export function inside(rings: readonly LatLon[][], lat: number, lon: number): boolean {
  let odd = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [yi, xi] = ring[i]!, [yj, xj] = ring[j]!;
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) odd = !odd;
    }
  return odd;
}

/** A number in [0, 1) from three integers: the same inputs, the same number, on every machine. */
export function hash01(a: number, b: number, c: number): number {
  let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Scrub stands in clumps, not in a grid: a cell holds a shrub only where a field of this many cells a side (a value
 * noise of the cells' hashes) is over `gap`, so about two cells in five are bare ground in patches; a shrub stands
 * anywhere in its cell and up to `reach` of a cell into the next; its height is the class's times `size[0]` to
 * `size[1]`, small ones the most (the hash squared), and its crown's width against its height varies by `width`.
 * SYNTHETIC, by eye: one shrub in every cell at a jittered place, all within a quarter of one height, read as rows of
 * one blob on the Presidio's dunes (2026-11-24).
 */
export const SCRUB_CLUMPS = { cells: 4, gap: 0.42, reach: 0.3, size: [0.45, 1.9], width: [0.75, 1.35] } as const;

/** The clump field at a cell (0 to 1): the cells' hashes on a lattice `SCRUB_CLUMPS.cells` wide, smoothed between. */
export function scrubClump(seed: number, gx: number, gy: number): number {
  const n = SCRUB_CLUMPS.cells, x = gx / n, y = gy / n, x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const h = (i: number, j: number) => hash01(seed ^ 0x1b873593, i, j);
  return (h(x0, y0) * (1 - sx) + h(x0 + 1, y0) * sx) * (1 - sy) + (h(x0, y0 + 1) * (1 - sx) + h(x0 + 1, y0 + 1) * sx) * sy;
}

/**
 * The synthetic trees of a tile in the areas that meet it. A tree stands at a hashed place in each grid cell of the
 * class's spacing (EPSG:3857 metres, scaled to ground metres), kept when the place is inside the area and clear of the
 * buildings. A cell of one class holds one tree, whichever area of the class reaches it first. Scrub is in clumps
 * (`SCRUB_CLUMPS`).
 */
export function landCoverTrees(areas: readonly LandCoverArea[], ask: TreeAsk): Tree[] {
  const { box, mercatorScale, tile } = ask;
  const trees: Tree[] = [];
  const taken = new Set<string>();
  const seed = (tile.x * 73856093) ^ (tile.y * 19349663) ^ tile.z;
  for (const area of areas) {
    const rule = LAND_COVER_TREES[area.class];
    const step = rule.spacingM * mercatorScale;
    // The area's box in EPSG:3857, to start the grid at the area's own corner and skip the rest of the tile.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const ring of area.rings) for (const [la, lo] of ring) (x0 = Math.min(x0, lonToMerc(lo))), (x1 = Math.max(x1, lonToMerc(lo))), (y0 = Math.min(y0, latToMerc(la))), (y1 = Math.max(y1, latToMerc(la)));
    const gx0 = Math.floor(Math.max(x0, box[0]) / step), gx1 = Math.ceil(Math.min(x1, box[2]) / step);
    const gy0 = Math.floor(Math.max(y0, box[1]) / step), gy1 = Math.ceil(Math.min(y1, box[3]) / step);
    for (let gx = gx0; gx < gx1; gx++)
      for (let gy = gy0; gy < gy1; gy++) {
        // The cell's grid is global (not the area's), so two areas of one class never double a tree on a shared edge.
        const cell = `${area.class}:${gx}:${gy}`;
        if (taken.has(cell)) continue;
        const scrub = area.class === "scrub";
        // The clump field is of the cells themselves (no tile's seed): a clump crosses a tile's edge whole.
        if (scrub && scrubClump(0, gx, gy) < SCRUB_CLUMPS.gap) continue;
        const [lo0, span] = scrub ? [-SCRUB_CLUMPS.reach, 1 + 2 * SCRUB_CLUMPS.reach] : [0.15, 0.7];
        const x = (gx + lo0 + span * hash01(seed, gx, gy)) * step, y = (gy + lo0 + span * hash01(seed ^ 0x5bd1e995, gx, gy)) * step;
        if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
        const la = mercToLat(y), lo = mercToLon(x);
        if (!inside(area.rings, la, lo) || ask.excluded(la, lo)) continue;
        taken.add(cell);
        const u = hash01(seed ^ 0x27d4eb2f, gx, gy);
        const h = rule.heightM * (scrub ? SCRUB_CLUMPS.size[0] + (SCRUB_CLUMPS.size[1] - SCRUB_CLUMPS.size[0]) * u * u : 0.75 + 0.5 * u);
        const heightM = Math.round(h * 10) / 10;
        const wide = SCRUB_CLUMPS.width[0] + (SCRUB_CLUMPS.width[1] - SCRUB_CLUMPS.width[0]) * hash01(seed ^ 0x165667b1, gx, gy);
        trees.push({ x, y, groundZ: 0, heightM, crownRadiusM: scrub ? Math.round((0.5 + 0.5 * heightM) * wide * 100) / 100 : crownRadiusM(h), fill: 1, shape: area.shape, origin: "synthetic" });
      }
  }
  return trees;
}

/** The provenance of land-cover trees: synthetic, in a mapped wood; the day OSM was read is the date. */
export function landCoverProvenance(day: string): GroundProvenance {
  return {
    kind: "synthetic",
    source: OSM_LANDCOVER_SOURCE.name,
    licence: OSM_LANDCOVER_SOURCE.licence,
    attribution: OSM_LANDCOVER_SOURCE.attribution,
    date: day,
    method:
      "trees made up inside OpenStreetMap's mapped woods, forests, orchards and parks: a hashed place in each cell of the class's spacing " +
      "(forest 6 m, orchard 5 m, park 18 m), heights about the class's mean (14, 4 and 9 m) ±25 %, crown radius by the allometric rule, " +
      "crown shape from the area's leaf type or genus tag (round where it has none); " +
      "only the wood's outline is observed",
  };
}

/**
 * OSM's land cover as a source of trees for `treesForTile`: synthetic. `read(tile)` gives the Overpass answer for the
 * tile (`landCoverQuery`), or null where Overpass has none; `day` is the UTC day it was read.
 */
export function landCoverFallback(read: (tile: TreeAsk["tile"]) => Promise<{ elements?: LandCoverElement[] } | null>, day: string): TreeFallback {
  return {
    id: "land-cover",
    async trees(ask) {
      const answer = await read(ask.tile);
      if (!answer) return null;
      const areas = landCoverAreas(answer).filter((a) => a.class !== "scrub");
      if (!areas.length) return null;
      const result: TreeAnswer = { trees: landCoverTrees(areas, ask), provenance: landCoverProvenance(day) };
      return result;
    },
  };
}
