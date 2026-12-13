// THE GROUND UNDER A WALKER — the Matrix's streamed ground round a simulated person as the scene's fixed bodies
// (docs/fpv-walker.md decision 8, docs/worlds-and-runs.md § a walker's ground). The view draws the terrain tiles and the
// buildings it streams; a simulation collides with bodies. This turns what is drawn round a point into bodies, so a
// person standing on them looks as if standing on the drawn ground: the same frame (the document's ENU metres), the
// same vertical datum (the elevation's, placed by geodetic → ENU as each drawn vertex is), the same building seat
// (buildings.ts `seatParts`), no exaggeration.
//
//   terrain    heightfield blocks of 64 m (65 × 65 posts, 1 m apart) on one grid fixed in the document's frame, so a
//              post has one place and one height whichever patch holds it, and a block keeps its id across patches.
//              The patch is the 4 × 4 blocks round the block corner nearest the walker: 256 m a side.
//   buildings  each drawn part within the patch as a fixed mesh: its outline (and courtyards) extruded from its seat
//              plus `minHeightM` to its seat plus `wallHeightM`, closed by a flat cap. A walker needs walls to stop it
//              and a top not to fall into; the roof's shape above the eaves is never reached on foot.
//
// A post the sampler cannot answer (its tile not loaded yet) is not invented: its block is left out and the tile is
// named in `missing`. No flat stand-in. Pure: no DOM, no three.js, no network.

import { enuToGeodetic, geodeticToEnu, type GeoReference } from "./geodesy.js";
import { tileForGeodetic } from "./terrain.js";
import { tileKey } from "./terrain-stream.js";
import { extrudePolygon, type Point2 } from "./polygon.js";
import { pointInRing, type SeatedPart } from "./buildings.js";

export type { SeatedPart } from "./buildings.js";

/**
 * The patch's numbers.
 *
 * - `spacingM` 1: the drawn ground is a triangle per 7.5 m (a zoom-17 tile's 33 × 33 vertices over 241 m), sampled
 *   here at every metre, so the heightfield follows each drawn triangle and differs from it only along a crease
 *   between two of them: by the change of slope times a quarter metre at most (2.5 cm where the slope changes by
 *   one in ten). A foot is 25 cm long; a coarser post would round a kerb's slope off under it.
 * - `blockCells` 64: 65 × 65 posts a block (4,225 heights, 34 kB as float64), so a block whose tile has not come is
 *   left out alone and the rest stands.
 * - `halfM` 128: 4 × 4 blocks, 256 m a side. A walker at 1.6 m/s crosses 64 m of it in 40 s; the patch moves after
 *   `followM`.
 * - `followM` 64: a new patch is due when the walker is 64 m from the patch's centre along either axis (64 m from
 *   its edge). The new patch is centred on the block corner nearest the walker, at most 32 m away, so the walker
 *   walks 32 m or more before the next: no thrash at a block's edge.
 * - `dataEveryMs` 3,000: a patch is built again when finer ground or a buildings tile came for it, not more often.
 * - `tileZoom` 17: the zoom whose tiles a missing post names (the finest the view draws).
 */
export const GROUND_PATCH = Object.freeze({
  spacingM: 1,
  blockCells: 64,
  halfM: 128,
  followM: 64,
  dataEveryMs: 3_000,
  tileZoom: 17,
  /** The ground's friction and a wall's (the shipped floors' 1 and the platform's building bodies' 0.7). */
  groundFriction: 1,
  wallFriction: 0.7,
});

export type HeightSampler = (latDeg: number, lonDeg: number) => number | undefined;

/** A fixed body of the scene format (world/sim.js): a heightfield block or a building's mesh, metres, Z up. */
export interface GroundBody {
  id: string;
  type: "fixed";
  at: [number, number, number];
  friction: number;
  shape:
    | { type: "heightfield"; nx: number; ny: number; sx: number; sy: number; heights: number[] }
    | { type: "mesh"; vertices: number[]; indices: number[] };
}

export interface GroundPatchInput {
  geo: GeoReference;
  /** Where the walker is (the document's ENU metres): the patch is centred on the block corner nearest it. */
  centre: readonly [number, number] | readonly [number, number, number];
  /** Half the patch's side (m); the blocks that meet the square are in it. */
  halfM?: number;
  /** The drawn ground's height (m, the elevation's datum) at a place, or undefined where its tile has not come. */
  sample: HeightSampler;
  /** The drawn buildings near it, each with the seat it was drawn on. */
  buildings: readonly SeatedPart[];
  /** What the patch was built from (the tiles and their states), folded into its description. */
  revision?: string;
  /** The ids' prefix: `<prefix>-t-<bx>-<by>` for a block, `<prefix>-b-<part>` for a building. */
  prefix?: string;
}

export interface GroundPatch {
  /** The patch's centre (a block corner, ENU m) and half its side. */
  centre: [number, number];
  halfM: number;
  bodies: GroundBody[];
  /** Every post answered: no block left out. */
  ready: boolean;
  /** The zoom-17 tiles (`z/x/y`) under the posts not answered, sorted. */
  missing: string[];
  blocks: { built: string[]; missing: string[] };
  /** The building bodies' ids and the parts' ids, in the same order. */
  buildings: Array<{ id: string; part: string }>;
  /** Parts not made into a body, with why (a folded outline, no height between its base and its eaves). */
  skipped: Array<{ part: string; reason: string }>;
  /** Courtyards that do not lie inside their outline: left solid. */
  holesFilled: number;
  posts: number;
  /** A canonical description of the patch (ids, counts, what it was built from): equal patches describe equal. */
  description: string;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const idPart = (n: number) => (n < 0 ? `m${-n}` : `${n}`);

/** The block corner nearest a point (ENU m): where a patch round it is centred. */
export function patchCentre(p: readonly number[], o: { spacingM?: number; blockCells?: number } = {}): [number, number] {
  const block = (o.blockCells ?? GROUND_PATCH.blockCells) * (o.spacingM ?? GROUND_PATCH.spacingM);
  // `+ 0`: a centre rounded from just west or south of the origin is 0, not -0.
  return [Math.round(p[0]! / block) * block + 0, Math.round(p[1]! / block) * block + 0];
}

/**
 * A body id for a building part: `<prefix>-b-` and its id made a body id (world/sim.js: lower case, digits and `-`,
 * 48 at most). OSM's and Overture's prefixes are shortened; an id still too long is its hash. The same part always
 * has the same id.
 */
export function buildingBodyId(prefix: string, partId: string): string {
  const slug = partId
    .toLowerCase()
    .replace(/^overture\//, "ov-")
    .replace(/^bridge\//, "br-")
    .replace(/(^|[/-])way\//g, "$1w-")
    .replace(/(^|[/-])relation\//g, "$1r-")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const head = `${prefix}-b-`;
  if (slug && head.length + slug.length <= 48) return head + slug;
  // FNV-1a, 64 bits as two 32-bit halves: stable, and 16 hex digits fit beside any prefix.
  let h1 = 0x811c9dc5, h2 = 0x050c5d1f;
  for (let i = 0; i < partId.length; i++) {
    const c = partId.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 16777619) ^ (h1 >>> 7);
  }
  return `${head}h${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/** The patch's box in degrees (south, west, north, east), with `marginM` round it: what a caller asks the tiles for. */
export function patchBox(geo: GeoReference, centre: readonly [number, number], halfM: number, marginM = 0): { south: number; west: number; north: number; east: number } {
  const r = halfM + marginM;
  const corners = [[-r, -r], [r, -r], [-r, r], [r, r]].map(([dx, dy]) => enuToGeodetic([centre[0] + dx!, centre[1] + dy!, 0], geo.origin));
  return {
    south: Math.min(...corners.map((c) => c.latDeg)),
    north: Math.max(...corners.map((c) => c.latDeg)),
    west: Math.min(...corners.map((c) => c.lonDeg)),
    east: Math.max(...corners.map((c) => c.lonDeg)),
  };
}

/** The fixed bodies of the ground round a walker: the terrain's blocks that every post of which is answered, and the buildings. */
export function groundPatch(input: GroundPatchInput): GroundPatch {
  const s = GROUND_PATCH.spacingM, cells = GROUND_PATCH.blockCells, block = s * cells;
  const halfM = input.halfM ?? GROUND_PATCH.halfM;
  const prefix = input.prefix ?? "mg";
  const centre = patchCentre(input.centre);
  const origin = input.geo.origin;
  const bx0 = Math.floor((centre[0] - halfM) / block), bx1 = Math.ceil((centre[0] + halfM) / block) - 1;
  const by0 = Math.floor((centre[1] - halfM) / block), by1 = Math.ceil((centre[1] + halfM) / block) - 1;

  // Every post once (a post on a block's edge is its neighbour's too): its height in the ENU frame, NaN unanswered.
  const nx = (bx1 - bx0 + 1) * cells + 1, ny = (by1 - by0 + 1) * cells + 1;
  const px0 = bx0 * cells, py0 = by0 * cells;
  const z = new Float64Array(nx * ny);
  const missing = new Set<string>();
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = (px0 + i) * s, y = (py0 + j) * s;
      // The post's place, and its drawn height there: its ENU z is that height less the frame's own height over the
      // ellipsoid there, as a drawn vertex is placed (geodetic → ENU). The drawn vertex lies up the place's normal, which
      // leans from the frame's up by its distance over the Earth's radius: 3 km from the origin and 100 m above the
      // frame it stands 4.7 cm off the post, a centimetre of height on a slope of one in five. Not corrected.
      const g = enuToGeodetic([x, y, 0], origin);
      const h = input.sample(g.latDeg, g.lonDeg);
      if (h === undefined || !Number.isFinite(h)) {
        z[j * nx + i] = NaN;
        missing.add(tileKey(tileForGeodetic(g, GROUND_PATCH.tileZoom)));
        continue;
      }
      z[j * nx + i] = h - g.heightM;
    }

  const bodies: GroundBody[] = [];
  const built: string[] = [], left: string[] = [];
  for (let by = by0; by <= by1; by++)
    for (let bx = bx0; bx <= bx1; bx++) {
      const id = `${prefix}-t-${idPart(bx)}-${idPart(by)}`;
      const heights: number[] = [];
      let whole = true;
      // Row-major from the south-west corner, x east along a row (world/sim.js heightfield).
      for (let j = 0; j <= cells && whole; j++)
        for (let i = 0; i <= cells; i++) {
          const v = z[((by - by0) * cells + j) * nx + (bx - bx0) * cells + i]!;
          if (Number.isNaN(v)) {
            whole = false;
            break;
          }
          heights.push(round3(v));
        }
      if (!whole) {
        left.push(id);
        continue;
      }
      built.push(id);
      bodies.push({
        id,
        type: "fixed",
        at: [(bx + 0.5) * block, (by + 0.5) * block, 0],
        friction: GROUND_PATCH.groundFriction,
        shape: { type: "heightfield", nx: cells + 1, ny: cells + 1, sx: block, sy: block, heights },
      });
    }

  // The buildings that meet the patch's square, each once (a part on two tiles' edge comes with both).
  const lo = [centre[0] - halfM, centre[1] - halfM], hi = [centre[0] + halfM, centre[1] + halfM];
  const seen = new Set<string>(), ids = new Set<string>();
  const buildings: GroundPatch["buildings"] = [], skipped: GroundPatch["skipped"] = [];
  let holesFilled = 0;
  const flat = (lat: number, lon: number): Point2 => {
    const q = geodeticToEnu({ latDeg: lat, lonDeg: lon, heightM: 0 }, origin);
    return [q[0], q[1]];
  };
  for (const { part, seatM } of input.buildings) {
    if (seen.has(part.id)) continue;
    seen.add(part.id);
    const outline = part.outline.map(([lat, lon]) => flat(lat, lon));
    const xs = outline.map((p) => p[0]), ys = outline.map((p) => p[1]);
    if (Math.max(...xs) < lo[0]! || Math.min(...xs) > hi[0]! || Math.max(...ys) < lo[1]! || Math.min(...ys) > hi[1]!) continue;
    // Its foot as the view draws it: the seat at its outline's first corner, placed by geodetic → ENU.
    const seatZ = geodeticToEnu({ latDeg: part.outline[0]![0], lonDeg: part.outline[0]![1], heightM: seatM }, origin)[2];
    const bottom = seatZ + part.minHeightM, top = seatZ + part.wallHeightM;
    if (!(top - bottom > 0)) {
      skipped.push({ part: part.id, reason: `no height between its base (${round3(part.minHeightM)} m) and its eaves (${round3(part.wallHeightM)} m)` });
      continue;
    }
    // Its own frame: centred on its outline's mean, from its base, so the mesh's numbers stay small.
    const cx = xs.reduce((a, b) => a + b, 0) / xs.length, cy = ys.reduce((a, b) => a + b, 0) / ys.length;
    const local = (p: Point2): Point2 => [p[0] - cx, p[1] - cy];
    const ring = outline.map(local);
    const holes: Point2[][] = [];
    for (const h of part.holes) {
      const hole = h.map(([lat, lon]) => local(flat(lat, lon)));
      if (hole.length >= 3 && hole.every((p) => pointInRing(p, ring))) holes.push(hole);
      else holesFilled++;
    }
    let mesh;
    try {
      mesh = extrudePolygon(ring, { baseZ: 0, height: top - bottom, holes });
    } catch (e) {
      skipped.push({ part: part.id, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    let id = buildingBodyId(prefix, part.id);
    for (let k = 2; ids.has(id); k++) id = `${buildingBodyId(prefix, part.id).slice(0, 44)}-${k}`;
    ids.add(id);
    buildings.push({ id, part: part.id });
    bodies.push({
      id,
      type: "fixed",
      at: [round3(cx), round3(cy), round3(bottom)],
      friction: GROUND_PATCH.wallFriction,
      shape: { type: "mesh", vertices: Array.from(mesh.vertices, round3), indices: Array.from(mesh.indices) },
    });
  }

  const missingTiles = [...missing].sort();
  const description = JSON.stringify({
    centre,
    halfM,
    spacingM: s,
    posts: nx * ny,
    blocks: built,
    blocksMissing: left,
    missing: missingTiles,
    buildings: buildings.map((b) => b.id),
    skipped: skipped.map((k) => k.part),
    holesFilled,
    revision: input.revision ?? null,
  });
  return {
    centre,
    halfM,
    bodies,
    ready: left.length === 0,
    missing: missingTiles,
    blocks: { built, missing: left },
    buildings,
    skipped,
    holesFilled,
    posts: nx * ny,
    description,
  };
}

/** What a built patch keeps for deciding the next one: where it is, what it was built from, and when. */
export interface PatchHeld {
  centre: readonly [number, number];
  revision: string;
  builtMs: number;
  /** Whether it held every block and every buildings tile it covers (false: it waits for some). */
  ready: boolean;
}

/**
 * Whether a new patch is due, and why: `first` (none yet), `edge` (the walker is `followM` from the patch's centre
 * along an axis: at once, whatever the last build's time), `data` (what the patch is built from has changed, finer
 * ground or a buildings tile: at once while the patch lacks some, else once `dataEveryMs` have passed since the last
 * build), else null.
 */
export function groundPatchDue(held: PatchHeld | null, walker: readonly number[], revision: string, nowMs: number): "first" | "edge" | "data" | null {
  if (!held) return "first";
  if (Math.max(Math.abs(walker[0]! - held.centre[0]), Math.abs(walker[1]! - held.centre[1])) > GROUND_PATCH.followM) return "edge";
  if (revision !== held.revision && (!held.ready || nowMs - held.builtMs >= GROUND_PATCH.dataEveryMs)) return "data";
  return null;
}
