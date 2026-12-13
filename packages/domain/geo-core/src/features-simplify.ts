// A FEATURES TILE AT THE DETAIL ITS MASKS READ — the OSM water and piers a viewer's water mask is cut from, with every
// way simplified to an eighth of the finest mask cell that reads it (docs/research/matrix-performance.md § the
// features tiles simplified). A zoom-10 tile of the Bay holds 60,000 nodes (5.2 MB of Overpass JSON, 0.9 MB brotli);
// its finest reader is a zoom-12 tile's 64 × 64 mask, 120 m a cell, which cannot tell a node 2 m from its neighbour.
//
// The bound: Douglas–Peucker in Web Mercator (the mask's own plane), so every node dropped lies within the tolerance of
// the simplified line, and the simplified line is made of the original's nodes. A mask cell whose centre is farther than
// the tolerance (an eighth of a cell) from every original line keeps its side; only a cell the line passes within an
// eighth of a cell of its centre can change. A way's ends are kept (coastline ways join end to start by node id), and a
// ring keeps at least four nodes, so no way is lost. Tags, relations and tagged nodes are kept as they were.
// Pure: no DOM, no network.
import type { OsmElement } from "./buildings.js";
import { latToMerc, lonToMerc, tileMercatorBounds } from "./ground-sources.js";
import type { TileCoord } from "./terrain.js";
import { maskCells, waterFeaturesTile } from "./water.js";

/** A share of the finest reading mask cell: a node closer than this to the simplified line is dropped. */
export const SIMPLIFY_CELL_SHARE = 1 / 8;
/** The finest zoom a viewer draws (its terrain layer's): what a zoom-14 features tile is read for. */
const FINEST_ZOOM = 17;

/** The finest tile zoom whose water mask reads features tile zoom `z` (ground `waterFeaturesTile`). */
export function finestReader(z: number): number {
  let finest = z;
  for (let r = z; r <= FINEST_ZOOM; r++) if (waterFeaturesTile({ z: r, x: 0, y: 0 }).z === z) finest = r;
  return finest;
}

/** The tolerance a features tile `t` is simplified to, in Web Mercator metres (the mask's plane). */
export function simplifyTolerance(t: TileCoord): number {
  const r = finestReader(t.z);
  const [minX, , maxX] = tileMercatorBounds({ z: r, x: 0, y: 0 });
  return ((maxX - minX) / maskCells(r)) * SIMPLIFY_CELL_SHARE;
}

export interface SimplifiedAnswer {
  elements: OsmElement[];
  /** What was done: the tolerance in Web Mercator metres, the zoom and cells of the finest mask it is for, the nodes before and after. */
  simplified: { toleranceMercM: number; forZoom: number; cells: number; nodesBefore: number; nodesAfter: number };
  [k: string]: unknown;
}

/** An Overpass answer of features tile `t` (water and piers), each way simplified for the masks that read it. */
export function simplifyFeatures(answer: { elements?: OsmElement[]; [k: string]: unknown }, t: TileCoord): SimplifiedAnswer {
  const eps = simplifyTolerance(t);
  const els = answer.elements ?? [];
  const at = new Map<number, [number, number]>();
  for (const e of els) if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) at.set(e.id, [lonToMerc(e.lon), latToMerc(e.lat)]);
  const kept = new Set<number>();
  const ways = new Map<number, OsmElement>();
  for (const e of els) {
    if (e.type !== "way" || !e.nodes) continue;
    // A way that names a node the answer lacks is left whole: the reader drops it, as it would have.
    if (!e.nodes.every((n) => at.has(n))) {
      for (const n of e.nodes) kept.add(n);
      continue;
    }
    const nodes = simplifyWay(e.nodes, at, eps);
    for (const n of nodes) kept.add(n);
    ways.set(e.id, nodes.length === e.nodes.length ? e : { ...e, nodes });
  }
  let nodesBefore = 0;
  const elements: OsmElement[] = [];
  for (const e of els) {
    if (e.type === "node") {
      nodesBefore++;
      if (kept.has(e.id) || (e.tags && Object.keys(e.tags).length)) elements.push(e);
    } else elements.push(e.type === "way" ? (ways.get(e.id) ?? e) : e);
  }
  const r = finestReader(t.z);
  return {
    ...answer,
    elements,
    simplified: { toleranceMercM: eps, forZoom: r, cells: maskCells(r), nodesBefore, nodesAfter: elements.filter((e) => e.type === "node").length },
  };
}

/** A way's node ids, Douglas–Peucker to `eps` (Mercator m): its ends kept, a ring at least four nodes. */
function simplifyWay(ids: number[], at: Map<number, [number, number]>, eps: number): number[] {
  if (ids.length <= 3) return ids;
  const p = ids.map((n) => at.get(n)!);
  const keep = new Uint8Array(ids.length);
  const last = ids.length - 1;
  keep[0] = keep[last] = 1;
  if (ids[0] === ids[last]) {
    // A ring: split at the node farthest from its start, and keep the farthest from that chord on each side.
    let far = 1, d = -1;
    for (let i = 1; i < last; i++) {
      const di = Math.hypot(p[i]![0] - p[0]![0], p[i]![1] - p[0]![1]);
      if (di > d) (d = di), (far = i);
    }
    keep[far] = 1;
    for (const [a, b] of [[0, far], [far, last]] as const) {
      let k = -1, dk = -1;
      for (let i = a + 1; i < b; i++) {
        const di = segDistance(p[i]!, p[a]!, p[b]!);
        if (di > dk) (dk = di), (k = i);
      }
      if (k > 0) keep[k] = 1;
    }
  }
  const stack: [number, number][] = [];
  const marks = [...keep.keys()].filter((i) => keep[i]);
  for (let m = 0; m + 1 < marks.length; m++) stack.push([marks[m]!, marks[m + 1]!]);
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let k = -1, dk = eps;
    for (let i = a + 1; i < b; i++) {
      const di = segDistance(p[i]!, p[a]!, p[b]!);
      if (di > dk) (dk = di), (k = i);
    }
    if (k < 0) continue;
    keep[k] = 1;
    stack.push([a, k], [k, b]);
  }
  return ids.filter((_, i) => keep[i]);
}

/** The distance from `q` to the segment `a`–`b`. */
function segDistance(q: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const s = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2));
  return Math.hypot(q[0] - a[0] - s * dx, q[1] - a[1] - s * dy);
}
