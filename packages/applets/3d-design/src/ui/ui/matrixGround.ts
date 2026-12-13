/**
 * THE MATRIX'S GROUND UNDER A WALKER, from what this page streams (docs/fpv-walker.md decision 8, docs/worlds-and-runs.md
 * § a walker's ground): the drawn terrain round a point (./terrainLayer `groundFor`) and the drawn buildings with their
 * seats (./photorealGround `buildingsIn`), made into the scene's fixed bodies by geo-core's `groundPatch`. Walk mode
 * gives them to its session as `ground { id: MATRIX_GROUND_ID, bodies }`, which replaces the set while the session
 * runs. Computed on the page from tiles the page holds: nothing is asked of a server but the tiles the view already
 * fetches, and those under the walker are asked for at the finest zoom whatever the camera looks at.
 */
import { GROUND_PATCH, groundPatch, groundPatchDue, patchBox, patchCentre, type GroundBody, type PatchHeld } from "@commandagi/geo-core/ground-patch";
import { pointInRing, type SeatedPart } from "@commandagi/geo-core/buildings";
import { enuToGeodetic, geodeticToEnu, type GeoReference } from "@commandagi/geo-core/geodesy";
import { sha256Parts } from "@commandagi/world/sha256.js";
import type { PhotorealGround } from "./photorealGround";
import type { TerrainLayer } from "./terrainLayer";

/** The id of the set of bodies the patch is, in a session's `ground` command. */
export const MATRIX_GROUND_ID = "matrix-ground";
/** Buildings tiles are read this far past the patch (m): a part listed by the tile next door still meets the patch. */
const BUILDINGS_MARGIN_M = 64;
/**
 * A building whose footprint holds the walker, or comes this near it (m), is left out of the patch until the walker is
 * out of it: a building that came after the walker stood there would hold it inside its walls (the ghost passes through
 * people, not walls). Half a body's width and a step.
 */
const INSIDE_MARGIN_M = 0.6;
/** How often a patch that can be stood on is built again as finer ground or buildings come under it (ms). */
const REFINE_EVERY_MS = 1000;

export interface MatrixGroundSource {
  geo: GeoReference;
  terrain: TerrainLayer;
  /** The buildings, or null where the document draws none: then only the terrain is ground. */
  photoreal: PhotorealGround | null;
}

export interface MatrixGroundPatch {
  /** The set's id in the session: walk mode sends `ground { id, bodies }`. */
  id: typeof MATRIX_GROUND_ID;
  /** The scene's fixed bodies: the terrain's blocks that every post of which is held, and the buildings. */
  bodies: GroundBody[];
  /**
   * Every block of the patch is built: the walker can stand on it (the world plays). Its ground is the ground drawn
   * there, coarser where the flight left it so (`fine`), and its buildings join as their tiles come (`buildings`).
   */
  ready: boolean;
  /** Every post is from the finest ground that will come (zoom 17, or what is drawn where that failed). */
  fine: boolean;
  /**
   * Every buildings tile of the patch has come (or failed): no building will join it. A tile whose file has come stands
   * as its footprints while its meshes are built (./photorealGround `footprints`): the walker collides with it already.
   */
  buildings: boolean;
  /** What it waits for: zoom-17 height tiles (still coarser, or not held at all) and zoom-16 buildings tiles (`z/x/y`). */
  missing: { terrain: string[]; buildings: string[] };
  /** The buildings left out because the walker stands in them (their parts' ids): each joins once it is out. */
  around: string[];
  /** The SHA-256 of the patch's description (geo-core `groundPatch`): equal keys, equal patches. */
  key: string;
  centre: [number, number];
  /** What it was built from: each tile and the state it was in. */
  revision: string;
  skipped: Array<{ part: string; reason: string }>;
}

function sha256Hex(s: string): string {
  return sha256Parts().update(new TextEncoder().encode(s)).hex();
}

/** A part's outline in the document's frame and its box, once a part and frame: the follower asks every frame. */
const footprints = new WeakMap<object, { origin: GeoReference["origin"]; ring: number[][]; box: [number, number, number, number] }>();
function footprint(geo: GeoReference, part: SeatedPart["part"]) {
  const had = footprints.get(part);
  if (had && had.origin === geo.origin) return had;
  const ring = part.outline.map(([lat, lon]) => geodeticToEnu({ latDeg: lat, lonDeg: lon, heightM: 0 }, geo.origin));
  const xs = ring.map((q) => q[0]!), ys = ring.map((q) => q[1]!);
  const f = { origin: geo.origin, ring, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as [number, number, number, number] };
  footprints.set(part, f);
  return f;
}

/** Whether a building's footprint holds the point `p` (the document's ENU m), or comes within `margin` of it. */
export function footprintHolds(geo: GeoReference, part: SeatedPart["part"], p: readonly number[], margin = INSIDE_MARGIN_M): boolean {
  const { ring, box } = footprint(geo, part);
  if (p[0]! < box[0] - margin || p[0]! > box[2] + margin || p[1]! < box[1] - margin || p[1]! > box[3] + margin) return false;
  // pointInRing reads [lat, lon]-ordered pairs: [y, x] here.
  if (pointInRing([p[1]!, p[0]!], ring.map((q) => [q[1]!, q[0]!]))) return true;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!, dx = b[0]! - a[0]!, dy = b[1]! - a[1]!;
    const t = Math.max(0, Math.min(1, ((p[0]! - a[0]!) * dx + (p[1]! - a[1]!) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(p[0]! - a[0]! - t * dx, p[1]! - a[1]! - t * dy) < margin) return true;
  }
  return false;
}

/** How far outside every footprint a spawn stands (m), and how far it looks for such a place. */
const STAND_CLEAR_M = 1;
const STAND_SEARCH_M = 80;

/**
 * Where a walker asked to stand at `p` (ENU m) stands instead when a building drawn there holds it: the nearest place
 * `STAND_CLEAR_M` outside every footprint near it (rings of half a metre, 32 ways round). Null when no building holds
 * `p` (it stands there), or when no free place is within `STAND_SEARCH_M` (it stands there too: its building is left
 * out of its patch until it walks out, `inputs`).
 */
export function freeSpot(geo: GeoReference, photoreal: Pick<PhotorealGround, "buildingsIn">, p: readonly number[]): [number, number] | null {
  const box = patchBox(geo, [p[0]!, p[1]!], STAND_SEARCH_M + STAND_CLEAR_M);
  const parts = photoreal.buildingsIn(box.south, box.west, box.north, box.east).parts.map((s) => s.part);
  const held = (q: readonly number[]) => parts.some((part) => footprintHolds(geo, part, q, STAND_CLEAR_M));
  if (!parts.some((part) => footprintHolds(geo, part, p))) return null;
  for (let r = 0.5; r <= STAND_SEARCH_M; r += 0.5)
    for (let k = 0; k < 32; k++) {
      const a = (k / 32) * 2 * Math.PI, q: [number, number] = [p[0]! + r * Math.cos(a), p[1]! + r * Math.sin(a)];
      if (!held(q)) return q;
    }
  return null;
}

/** Which tile answers the ground under the walker (its revision): it changes when a finer tile is drawn there. */
function underFeet(src: MatrixGroundSource, walker: readonly number[]): string {
  const g = enuToGeodetic([walker[0]!, walker[1]!, 0], src.geo.origin), e = 1e-5;
  return src.terrain.groundFor(g.latDeg - e, g.lonDeg - e, g.latDeg + e, g.lonDeg + e).revision;
}

/**
 * The tiles a patch round `centre` reads, and their states: what changes when finer ground or a buildings tile comes,
 * or when the walker (at `walker`) steps out of a building left out round it.
 */
function inputs(src: MatrixGroundSource, centre: readonly [number, number], walker?: readonly number[]) {
  const box = patchBox(src.geo, centre, GROUND_PATCH.halfM);
  const ground = src.terrain.groundFor(box.south, box.west, box.north, box.east);
  const wide = patchBox(src.geo, centre, GROUND_PATCH.halfM, BUILDINGS_MARGIN_M);
  const all = src.photoreal?.buildingsIn(wide.south, wide.west, wide.north, wide.east) ?? { parts: [], tiles: [] };
  const around = walker ? all.parts.filter((s) => footprintHolds(src.geo, s.part, walker)).map((s) => s.part.id) : [];
  const parts = around.length ? all.parts.filter((s) => !around.includes(s.part.id)) : all.parts;
  const revision = `${ground.revision} | ${all.tiles.map((t) => `${t.key}:${t.state}`).join(" ")} | ${around.join(" ")}`;
  return { ground, buildings: { parts, tiles: all.tiles }, around, revision };
}

/**
 * The ground round a point (the document's ENU metres): the fixed bodies of the patch centred on the block corner
 * nearest it. `walker`: where the walker stands, when it is not the point itself (a building round it is left out).
 */
export function matrixGroundPatch(src: MatrixGroundSource, centre: readonly number[], walker: readonly number[] = centre): MatrixGroundPatch {
  const c = patchCentre(centre);
  const { ground, buildings, around, revision } = inputs(src, c, walker);
  const p = groundPatch({ geo: src.geo, centre: c, sample: ground.sample, buildings: buildings.parts, revision });
  const waiting = buildings.tiles.filter((t) => t.state === "loading" || t.state === "absent").map((t) => t.key);
  return {
    id: MATRIX_GROUND_ID,
    bodies: p.bodies,
    ready: p.ready,
    fine: p.ready && ground.coarse.length === 0,
    buildings: waiting.length === 0,
    missing: { terrain: [...new Set([...p.missing, ...ground.coarse])].sort(), buildings: waiting },
    around,
    key: sha256Hex(p.description),
    centre: p.centre,
    revision,
    skipped: p.skipped,
  };
}

/**
 * A walker's ground as it walks: `follow` once a tick of the walk gives the patch to send when one is due (geo-core
 * `groundPatchDue`: the first, one 64 m from the last centre, or one whose tiles have changed: at once while the patch
 * is still coarse or lacks buildings, else every 3 s at most) and differs from the last one sent, else null.
 */
export class MatrixGroundFollower {
  private held: (PatchHeld & { key: string; standable: boolean; under: string }) | null = null;
  private readonly src: () => MatrixGroundSource | null;
  constructor(src: () => MatrixGroundSource | null) {
    this.src = src;
  }

  follow(walker: readonly number[], nowMs: number): MatrixGroundPatch | null {
    const src = this.src();
    if (!src) return null;
    const revision = this.held ? inputs(src, this.held.centre, walker).revision : "";
    const due = groundPatchDue(this.held, walker, revision, nowMs);
    if (!due) return null;
    // A patch that can be stood on sharpens at most once a `REFINE_EVERY_MS`: each is a megabyte the session builds
    // again, and the zoom-17 and buildings tiles of a cold place come one by one in the first seconds of a walk.
    // The ground under the walker's own feet is never left behind what is drawn there: that is given at once.
    const under = underFeet(src, walker);
    if (due === "data" && this.held?.standable && nowMs - this.held.builtMs < REFINE_EVERY_MS && under === this.held.under) return null;
    const patch = matrixGroundPatch(src, walker);
    const same = patch.key === this.held?.key;
    // `ready` for the rule is whole: fine and with its buildings, so what sharpens it is sent as it comes.
    this.held = { centre: patch.centre, revision: patch.revision, builtMs: nowMs, ready: patch.ready && patch.fine && patch.buildings, standable: patch.ready, under, key: patch.key };
    return same ? null : patch;
  }

  /** The patch last sent: its key, where it is and whether it was whole. */
  get last(): { key: string; centre: readonly [number, number]; ready: boolean } | null {
    return this.held && { key: this.held.key, centre: this.held.centre, ready: this.held.ready };
  }
}
