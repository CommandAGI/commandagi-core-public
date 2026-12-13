// THE TREES OSM MAPS — single trees (`natural=tree`), rows of trees (`natural=tree_row`) and scrub or heath
// (`natural=scrub|heath`), from the same land-cover tile as the woods (docs/worlds-and-runs.md § the Matrix's photoreal
// ground, § trees outside 3DEP).
//
// What is OBSERVED: a mapper put a tree at a place. Its position is that node's; its height and crown are the tags'
// (`height`, `diameter_crown`) where the node has them, else the class default of its shape, and the tile's provenance says
// so. What is SYNTHETIC: the trees along a mapped row (the line is observed, the spacing is not: `ROW_SPACING_M`) and the
// shrubs in a scrub's outline (`landCoverTrees`, class scrub). The LiDAR's floor is 3 m and a canopy model's pixel is
// larger than a shrub, so these fill what the main source cannot see; `treesForTile` adds them only where no tree stands.
//
// Pure: the Overpass answer, the placement, the provenance. The read is the caller's.

import type { GroundProvenance } from "./ground-sources.js";
import { OSM_LANDCOVER_SOURCE, latToMerc, lonToMerc, mercToLat, mercToLon } from "./ground-sources.js";
import { crownRadiusM, type CrownShape, type MappedTrees, type Tree, type TreeAsk } from "./canopy.js";
import { crownShapeOfTags, inside, landCoverAreas, landCoverTrees, type LandCoverElement } from "./land-cover.js";

/** A row's trees stand this far apart (ground metres): a street tree's usual spacing. Nobody recorded it. */
export const ROW_SPACING_M = 8;

/** The height (m) of a mapped tree that tags none, by the shape its tags name. A rule for a picture, not a measurement. */
export const MAPPED_TREE_HEIGHT_M: Readonly<Record<CrownShape, number>> = Object.freeze({ round: 8, broadleaf: 9, conifer: 12, palm: 10, shrub: 1.2 });

/** A metre value of a tag ("12", "12 m", "12.5"), or null: a machine value, not free text. */
function metres(v: string | undefined): number | null {
  if (v === undefined) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:m)?\s*$/.exec(v);
  return m ? Number(m[1]) : null;
}

/** One mapped tree, or null when the box excludes it. `shape` is the shape the enclosing land cover gives where the node's tags name none. */
function treeAt(lat: number, lon: number, tags: Record<string, string> | undefined, shape: CrownShape, origin: "observed" | "synthetic"): Tree {
  const own = crownShapeOfTags(tags) ?? shape;
  const tagged = metres(tags?.height);
  const h = tagged ?? MAPPED_TREE_HEIGHT_M[own];
  const crown = metres(tags?.diameter_crown);
  return {
    x: lonToMerc(lon), y: latToMerc(lat), groundZ: 0,
    heightM: h,
    crownRadiusM: crown !== null ? Math.max(0.5, crown / 2) : crownRadiusM(h),
    fill: 1, shape: own, origin,
  };
}

/** Points every `spacingM` ground metres along a polyline of [lat, lon] (EPSG:3857 scaled by `mercatorScale`), the first half a step in. */
export function alongLine(line: ReadonlyArray<{ lat: number; lon: number }>, spacingM: number, mercatorScale: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const step = spacingM * mercatorScale;
  let carry = step / 2;
  for (let i = 1; i < line.length; i++) {
    const ax = lonToMerc(line[i - 1]!.lon), ay = latToMerc(line[i - 1]!.lat), bx = lonToMerc(line[i]!.lon), by = latToMerc(line[i]!.lat);
    const len = Math.hypot(bx - ax, by - ay);
    for (; carry <= len; carry += step) out.push([mercToLat(ay + ((by - ay) * carry) / len), mercToLon(ax + ((bx - ax) * carry) / len)]);
    carry -= len;
  }
  return out;
}

/** The mapped trees of a tile: nodes first, then rows, then scrub (so a tree stands before a shrub is asked for its place). */
export function mappedTrees(answer: { elements?: LandCoverElement[] }, ask: TreeAsk): { trees: Tree[]; shapeAt: (lat: number, lon: number) => CrownShape | null } {
  const areas = landCoverAreas(answer);
  const shaped = areas.filter((a) => a.class !== "scrub" && a.shape !== "round");
  const shapeAt = (lat: number, lon: number): CrownShape | null => shaped.find((a) => inside(a.rings, lat, lon))?.shape ?? null;
  const [x0, y0, x1, y1] = ask.box;
  const here = (t: Tree) => t.x >= x0 && t.x <= x1 && t.y >= y0 && t.y <= y1 && !ask.excluded(mercToLat(t.y), mercToLon(t.x));
  const trees: Tree[] = [];
  const els = answer.elements ?? [];
  for (const e of els)
    if (e.type === "node" && e.tags?.natural === "tree" && e.lat !== undefined && e.lon !== undefined) {
      const t = treeAt(e.lat, e.lon, e.tags, shapeAt(e.lat, e.lon) ?? "round", "observed");
      if (here(t)) trees.push(t);
    }
  for (const e of els)
    if (e.type === "way" && e.tags?.natural === "tree_row" && e.geometry) {
      for (const [la, lo] of alongLine(e.geometry, ROW_SPACING_M, ask.mercatorScale)) {
        const t = treeAt(la, lo, e.tags, shapeAt(la, lo) ?? "round", "synthetic");
        if (here(t)) trees.push(t);
      }
    }
  trees.push(...landCoverTrees(areas.filter((a) => a.class === "scrub"), ask));
  return { trees, shapeAt };
}

/** The provenance of the mapped layer: observed trees and made-up rows and shrubs, both said; the day OSM was read is the date. */
export function mappedProvenance(day: string): GroundProvenance {
  return {
    kind: "observed",
    source: OSM_LANDCOVER_SOURCE.name,
    licence: OSM_LANDCOVER_SOURCE.licence,
    attribution: OSM_LANDCOVER_SOURCE.attribution,
    date: day,
    method:
      "OBSERVED: single trees OpenStreetMap maps (natural=tree), at the mapped place; height and crown width from the node's tags where it " +
      "has them, else a rule by shape (round 8 m, broadleaf 9, conifer 12, palm 10). SYNTHETIC: the trees along a mapped natural=tree_row " +
      `(every ${ROW_SPACING_M} m, the line is observed and the spacing is not) and the shrubs in natural=scrub and natural=heath outlines ` +
      "(in clumps over a 3 m grid, about three cells in five, 0.5 to 2.3 m tall, the small ones the most). Each tree's own origin is its tuple's last field. Crown shapes come from leaf_type, wood and genus tags " +
      "(round where none is mapped).",
  };
}

/**
 * Whether a stored trees tile's made-up shrubs stand as this code places them: a tile with none does; one with some
 * does where its mapped layer's method is the one written now. A door makes a tile that does not again (the shrubs of
 * a tile stored before the clumps stood one a cell, in rows).
 */
export function shrubsCurrent(tile: { trees?: ReadonlyArray<ReadonlyArray<unknown>>; mapped?: { provenance?: { method?: string } | null } | null } | null): boolean {
  if (!tile?.trees?.some((t) => t[5] === "shrub" && t[6] === "synthetic")) return true;
  return tile.mapped?.provenance?.method === mappedProvenance("").method;
}

/** OSM's mapped trees as `treesForTile`'s `mapped` layer. `read(tile)` is the land-cover tile's Overpass answer (null where none); `day` the UTC day it was read. */
export function mappedTreesSource(read: (tile: TreeAsk["tile"]) => Promise<{ elements?: LandCoverElement[] } | null>, day: string): MappedTrees {
  return {
    async trees(ask) {
      const answer = await read(ask.tile);
      if (!answer) return null;
      const got = mappedTrees(answer, ask);
      return { trees: got.trees, shapeAt: got.shapeAt, provenance: mappedProvenance(day) };
    },
  };
}
