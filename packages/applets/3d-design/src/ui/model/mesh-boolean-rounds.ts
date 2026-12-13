/**
 * ROUNDS MADE AGAIN ON MESHES (`./mesh-boolean.ts`). A fillet, a chamfer or a shell after an edited step changes with
 * the edit: the edges it rounds move, grow or are new. The mesh booleans make it again on the body's mesh as the chain
 * has made it so far, the way the kernel does on the B-rep:
 *
 *   1. Each triangle knows the face it lies on. Every solid of a chain is an original of Manifold's when it is made
 *      (`tagSolid`): a classifier names its triangles' surfaces (a plane, a cylinder, a sphere …) and the feature that
 *      made them; a mesh made here writes its surfaces' ids into `faceID` (`taggedMesh`). Manifold's booleans keep each
 *      triangle's original, face id and transform in their runs.
 *   2. The body's faces are the connected triangles of one surface (a sliver of the floats joins its neighbour), and
 *      its edges the chains of mesh edges between two faces, split where a third face meets them (`Analysis`). Two
 *      planes meet in a line; a plane and a cylinder whose axis is its normal, in a circle or an arc.
 *   3. The round's query is answered on those edges with the selectors' tests (parallel, perpendicular, axis, radius,
 *      length, inBox, ofFace with its face tests, createdBy, any, not, farthest), each true, false or "cannot tell"
 *      (`Selection`).
 *   4. Each chosen edge is cut back by the rolling ball's contact lines (`section`): between two planes a prism of the
 *      corner the ball leaves, along the line; where a plane meets a cylinder along its axis the section between a line
 *      and a circle (`lineCircleSection`); between a plane and a cylinder square to it the plane section turned about
 *      the axis through the edge's own points (a torus for a fillet, a cone for a chamfer). All are exact up to the
 *      circles' facets. A convex edge's cutter is taken away, a concave edge's filler joined. An end stops on the third
 *      face (a plane, or a cylinder's solid), or meets the next chosen edge where it runs on tangent; two rounds meet in
 *      a mitre where the edge between their other faces turns their way, and where it turns the other way each runs on
 *      past the corner and what both make is kept, as the kernel does; three fillets of one radius at a convex corner of
 *      three planes leave a sphere, three chamfers at a square corner the facet through their contact lines' crossings.
 *   5. A shell offsets every face inward by its thickness (a cylinder's or a sphere's radius less it) and the opened
 *      faces outward past the body, each point where its faces' moved surfaces meet, turns the wall round a concave
 *      edge by an arc (`concaveCorner`), and takes that solid away (`shellOn`).
 *
 * Anything else throws: a pick (the query names no test), a test it cannot tell, a variable radius, an edge that is not
 * a line or a circle between such faces, a contact line off its face, a round along a face a join left in coplanar
 * pieces, a corner of another kind, a shell of another face or whose moved faces do not meet in a point. A throw makes
 * the body wait for its build (`./provisional.ts`): a draw is never a guess.
 */
import type { Feature, TopoQuery, TopoRef, TopoSignature, TopoTarget } from "@commandagi/3d-core/types";
import { AMBIGUITY_ABS, AMBIGUITY_REL, MATCH_THRESHOLD, scoreEdge } from "./topology";
import type { ManifoldModule, ManifoldSolid } from "./mesh-boolean";

type V3 = number[];
type P2 = [number, number];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const scale = (a: readonly number[], k: number): V3 => [a[0]! * k, a[1]! * k, a[2]! * k];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const len = (a: readonly number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
const unit = (a: readonly number[]): V3 => scale(a, 1 / (len(a) || 1));
const dot2 = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const add2 = (a: P2, b: P2, k = 1): P2 => [a[0] + k * b[0], a[1] + k * b[1]];
const unit2 = (a: P2): P2 => {
  const l = Math.hypot(a[0], a[1]) || 1;
  return [a[0] / l, a[1] / l];
};

/**
 * The feature a window's clip box names its faces by (`./mesh-boolean.ts` `local`): no feature's, and an edge on one is
 * no edge of the body.
 */
export const CLIP = "\u0000clip";

/**
 * The last build's edges outside a window's inner box: each segment between two of its face groups (the kernel's
 * faces), with the pair it lies between. A clipped piece of an edge runs on through them (`Selection.whole`).
 */
export interface OutsideEdges {
  segments: { a: V3; b: V3; pair: string }[];
  /** The window's inner boxes: a segment inside one may have changed, and is not read. */
  inner: readonly (readonly number[])[];
}

/** Every segment between two face groups of the last build's body (made once per body, read in any window). */
export function buildEdges(mesh: { positions: Float32Array; indices: Uint32Array; faceGroups?: { start: number; count: number }[] }): OutsideEdges["segments"] {
  const groupOf = new Int32Array(mesh.indices.length / 3).fill(-1);
  (mesh.faceGroups ?? []).forEach((g, gi) => {
    for (let t = g.start / 3; t < (g.start + g.count) / 3; t++) groupOf[t] = gi;
  });
  const p = (i: number): V3 => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!];
  const key = (q: V3) => q.map((x) => Math.round(x * 1e4)).join(",");
  const seen = new Map<string, { a: V3; b: V3; groups: Set<number> }>();
  for (let t = 0; t < groupOf.length; t++)
    for (let k = 0; k < 3; k++) {
      const a = p(mesh.indices[t * 3 + k]!), b = p(mesh.indices[t * 3 + ((k + 1) % 3)]!);
      const ka = key(a), kb = key(b), k2 = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      let s = seen.get(k2);
      if (!s) seen.set(k2, (s = { a, b, groups: new Set() }));
      s.groups.add(groupOf[t]!);
    }
  const segments: OutsideEdges["segments"] = [];
  for (const s of seen.values()) if (s.groups.size === 2) segments.push({ a: s.a, b: s.b, pair: [...s.groups].sort((x, y) => x - y).join("|") });
  return segments;
}

/** A round cannot be made again on the mesh: the body waits for its build. */
export class RoundRefused extends Error {}
const refuse = (why: string): never => {
  throw new RoundRefused(why);
};

/**
 * A surface a triangle lies on, in its tagged solid's frame. `exact`: its type and numbers are what the face is; false
 * for a facet of a face the page did not name (its type is not known). `feature`: the feature whose solid made it;
 * undefined where that is not known (the last build's body).
 */
export interface Surface {
  type: "plane" | "cylinder" | "sphere" | "cone" | "torus" | "other";
  exact: boolean;
  /** A plane: n·x = d, |n| = 1, in either sense. */
  n?: V3;
  d?: number;
  /** A cylinder, a cone or a torus: its axis through `p` along unit `a`; a cylinder's radius `r`. A sphere: centre `p`, radius `r`. */
  p?: V3;
  a?: V3;
  r?: number;
  feature?: string;
  /** A surface not named: the group of triangles it is one of (a face of the last build's body), else each its own. */
  group?: number;
}

/**
 * Every surface a chain's triangles name, by `faceID`. Its ids start high: a face Manifold makes itself (none of ours
 * should) takes a small id of its own, which names nothing here.
 */
export class SurfaceTable {
  static readonly BASE = 1 << 30;
  list: Surface[] = [];
  add(s: Surface): number {
    this.list.push(s);
    return SurfaceTable.BASE + this.list.length - 1;
  }
  get(id: number): Surface | undefined {
    return this.list[id - SurfaceTable.BASE];
  }
  clear(): void {
    this.list = [];
  }
}

/**
 * How the triangles of one original solid are named: by the surface of each of its face ids (a primitive, a prism, a
 * revolve: Manifold's own, kept in doubles; named on its own triangles when it is made, as a boolean's pieces of a face
 * keep its face id), or by the surface ids written into their `faceID` (a mesh made here).
 */
export type Original = { faces: Map<number, Surface> } | { tagged: true };

/** What the rounds read and make with: Manifold, the surface table, the originals, and the circles' segments. */
export interface RoundKit {
  wasm: ManifoldModule;
  table: SurfaceTable;
  /** Each original solid's naming, by its Manifold original id. */
  originals: Map<number, Original>;
  segmentsFor(r: number): number;
  /**
   * A round's cutters and fillers, each joined, by the round's fields and its edges (their points, the surfaces on
   * either side and the surfaces at their ends): a later round whose edges an edit did not change applies them again
   * without making them. And each body's reading, by its solid: a round's size edited reads its body once a drag.
   */
  rounds?: { cutters: Map<string, { cut: ManifoldSolid | null; fill: ManifoldSolid | null }>; analyses: Map<ManifoldSolid, Analysis> };
}

/** How many rounds' cutters and bodies' readings a kit keeps. */
const KEPT_ROUNDS = 32;
const KEPT_ANALYSES = 8;

/**
 * The box of each edge round `f` chooses on the whole of `solid`, as `roundOn` would: where its cutters act. Throws
 * where the round would wait (`RoundRefused`).
 */
export function roundEdgeBoxes(kit: RoundKit, solid: ManifoldSolid, f: Feature, alone: boolean): number[][] {
  const an = analysisOf(kit, solid);
  return selectedEdges(an, ((f as { edges?: TopoTarget[] }).edges ?? []), alone).map((e) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const v of e.verts) {
      const p = an.p(v);
      for (let c = 0; c < 3; c++) (b[c] = Math.min(b[c]!, p[c]!)), (b[c + 3] = Math.max(b[c + 3]!, p[c]!));
    }
    return b;
  });
}

/** Drop a kit's kept cutters and readings (`clear`). */
export function forgetRounds(kit: RoundKit): void {
  if (!kit.rounds) return;
  for (const c of kit.rounds.cutters.values()) for (const x of [c.cut, c.fill]) x?.delete();
  kit.rounds.cutters.clear();
  kit.rounds.analyses.clear();
}

function keptRounds(kit: RoundKit): NonNullable<RoundKit["rounds"]> {
  return (kit.rounds ??= { cutters: new Map(), analyses: new Map() });
}

/** `solid`'s reading, kept for the next round on the same solid. */
export function analysisOf(kit: RoundKit, solid: ManifoldSolid): Analysis {
  const kept = keptRounds(kit).analyses;
  let an = kept.get(solid);
  if (an) {
    kept.delete(solid);
    kept.set(solid, an);
    return an;
  }
  an = new Analysis(solid.getMesh() as Indexed, kit);
  kept.set(solid, an);
  while (kept.size > KEPT_ANALYSES) kept.delete(kept.keys().next().value!);
  return an;
}

/** What makes a round's cutters: its kind, size and naming, and every chosen edge as the body around it is. */
function cutterKey(an: Analysis, kind: string, size: number, id: string, chosen: readonly Edge[]): string {
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  const surf = (fi: number) => {
    const s = an.faces[fi]!.surf;
    return [s.type, s.exact, s.n?.map(r), s.d === undefined ? null : r(s.d), s.p?.map(r), s.a?.map(r), s.r === undefined ? null : r(s.r)];
  };
  return JSON.stringify([kind, size, id, chosen.map((e) => [e.closed, e.verts.map((v) => an.p(v).map(r)), surf(e.fa), surf(e.fb), [e.verts[0]!, e.verts[e.verts.length - 1]!].map((v) => an.vertFaces[v]!.map(surf))])]);
}

/** One triangle as a classifier reads it: its unit normal and its corners. */
export interface Tri {
  n: V3;
  v: [V3, V3, V3];
}
export type Classify = (t: Tri, index: number) => Surface;

/** The plane a triangle lies on. */
export const planeOf = (t: Tri, exact = true, feature?: string): Surface => ({ type: "plane", exact, n: t.n, d: dot(t.n, t.v[0]), feature });

/** A key that is the same for two surfaces that are one (within a micrometre). */
function surfaceKey(s: Surface): string {
  const q = (x: number, k = 1e5) => Math.round(x * k);
  const dir = (a: V3) => {
    const s = a[0]! < -1e-9 || (Math.abs(a[0]!) <= 1e-9 && (a[1]! < -1e-9 || (Math.abs(a[1]!) <= 1e-9 && a[2]! < 0))) ? -1 : 1;
    return [s, a.map((x) => q(x * s)).join(",")] as const;
  };
  switch (s.type) {
    case "plane": {
      const [sign, n] = dir(s.n!);
      return `p${s.exact ? 1 : 0}:${n}:${q(s.d! * sign, 1e3)}:${s.feature}`;
    }
    case "cylinder":
    case "cone":
    case "torus": {
      const [, a] = dir(s.a!);
      // The axis's point nearest the origin names the axis.
      const foot = sub(s.p!, scale(s.a!, dot(s.p!, s.a!)));
      return `${s.type}:${a}:${foot.map((x) => q(x, 1e3)).join(",")}:${q(s.r ?? 0, 1e3)}:${s.feature}`;
    }
    case "sphere":
      return `s:${s.p!.map((x) => q(x, 1e3)).join(",")}:${q(s.r!, 1e3)}:${s.feature}`;
    default:
      return `o:${s.feature}:${s.group ?? Math.random()}`;
  }
}

/** The triangles of Manifold's mesh, with their corners. */
interface Indexed {
  numProp: number;
  vertProperties: Float32Array;
  triVerts: Uint32Array;
  runIndex?: Uint32Array;
  runOriginalID?: Uint32Array;
  runTransform?: Float32Array;
  faceID?: Uint32Array;
}

/**
 * `raw` as an original solid whose triangles `classify` names, in `raw`'s frame; `raw` is deleted. Manifold keeps
 * the original's id, each triangle's face id and the transform after this in the runs of every boolean it is in.
 * (A mesh read back and made again would be rounded to floats: a face that met another exactly would no longer.)
 */
export function tagSolid(kit: RoundKit, raw: ManifoldSolid, classify: Classify): ManifoldSolid {
  const o = raw.asOriginal();
  raw.delete();
  const m = o.getMesh() as Indexed;
  const faces = new Map<number, Surface>();
  for (let t = 0; t < m.triVerts.length / 3; t++) {
    const id = m.faceID?.[t] ?? -1;
    if (faces.has(id)) continue;
    const v = [0, 1, 2].map((k) => {
      const i = m.triVerts[t * 3 + k]! * m.numProp;
      return [m.vertProperties[i]!, m.vertProperties[i + 1]!, m.vertProperties[i + 2]!];
    }) as [V3, V3, V3];
    faces.set(id, classify({ n: unit(cross(sub(v[1], v[0]), sub(v[2], v[0]))), v }, t));
  }
  kit.originals.set(o.originalID(), { faces });
  return o;
}

/** A closed mesh made here as an original solid, each triangle's surface id in `ids`. */
export function taggedMesh(kit: RoundKit, verts: Float32Array, tris: Uint32Array, ids: Uint32Array): ManifoldSolid {
  const id = kit.wasm.Manifold.reserveIDs(1);
  kit.originals.set(id, { tagged: true });
  return kit.wasm.Manifold.ofMesh(new kit.wasm.Mesh({ numProp: 3, vertProperties: verts, triVerts: tris, faceID: ids, runIndex: new Uint32Array([0, tris.length]), runOriginalID: new Uint32Array([id]) }));
}

/** A solid whose faces are all planes (a box). */
export const planesOf = (feature: string): Classify => (t) => planeOf(t, true, feature);

/** A solid turned about the axis through `p` along `a`: its ends are planes, its side a cylinder, else a cone. */
export const axialOf = (p: V3, a: V3, side: "cylinder" | "cone", feature: string): Classify => (t) => {
  if (Math.abs(dot(t.n, a)) > 1 - 1e-6) return planeOf(t, true, feature);
  if (side === "cone") return { type: "cone", exact: true, p, a, feature };
  const r = len(sub(sub(t.v[0], p), scale(a, dot(sub(t.v[0], p), a))));
  return { type: "cylinder", exact: true, p, a, r, feature };
};

/** A sphere about `p`. */
export const sphereOf = (p: V3, r: number, feature: string): Classify => () => ({ type: "sphere", exact: true, p, r, feature });

/**
 * A revolve about z (its frame's axis): a facet across the axis is a plane, a facet whose corners are one distance
 * from the axis a cylinder; any other is a cone, a torus or another surface of revolution, not named.
 */
export const revolvedOf = (feature: string): Classify => (t) => {
  if (Math.abs(t.n[2]!) > 1 - 1e-6) return planeOf(t, true, feature);
  const rs = t.v.map((v) => Math.hypot(v[0]!, v[1]!));
  if (Math.abs(t.n[2]!) < 1e-6 && Math.max(...rs) - Math.min(...rs) < 1e-4) return { type: "cylinder", exact: true, p: [0, 0, 0], a: [0, 0, 1], r: rs[0]!, feature };
  return { type: "other", exact: false, feature };
};

/** What one side of a prism's loop is: a line, or an arc about `c` of radius `r`. */
export type Side = null | { c: P2; r: number };

/**
 * A prism along z (its plane's frame) of loops whose sides are known (`sides`, by the two points of a side): its caps
 * are planes, a line's side a plane, an arc's a cylinder. A side not found (a drafted prism, an outline) is a facet.
 */
export function prismOf(sides: ReadonlyMap<string, Side> | null, feature: string): Classify {
  return (t) => {
    if (Math.abs(t.n[2]!) > 1 - 1e-6) return planeOf(t, true, feature);
    if (sides) {
      const keys = [...new Set(t.v.map((v) => pointKey([v[0]!, v[1]!])))];
      if (keys.length === 2) {
        const side = sides.get(pairKey(keys[0]!, keys[1]!));
        if (side === null) return planeOf(t, true, feature);
        if (side) return { type: "cylinder", exact: true, p: [side.c[0], side.c[1], 0], a: [0, 0, 1], r: side.r, feature };
      }
    }
    return planeOf(t, false, feature);
  };
}
export const pointKey = (p: readonly number[]) => `${Math.round(p[0]! * 1e4)},${Math.round(p[1]! * 1e4)}`;
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// ------------------------------------------------------------------------------------------------------------------
// The body's faces and edges.

interface Face {
  surf: Surface;
  tris: number[];
  area: number;
  centre: V3;
}

type Geom =
  | { type: "line"; p0: V3; p1: V3; d: V3 }
  | { type: "circle" | "arc"; c: V3; a: V3; r: number; u: V3; v: V3; sweep: number; plane: number; cyl: number }
  | { type: "unknown" };

interface Edge {
  /** The two faces, by index. */
  fa: number;
  fb: number;
  /** Its mesh points in order along it; a closed edge does not repeat its first. */
  verts: number[];
  closed: boolean;
  geom: Geom;
  /** A triangle of each face along it (for its side and its normal), and their mesh edge, as `ta` winds it. */
  ta: number;
  tb: number;
  ha: [number, number];
}

class Analysis {
  readonly pos: Float64Array;
  readonly tri: Uint32Array;
  readonly nT: number;
  readonly nV: number;
  readonly normal: Float64Array;
  readonly faceOf: Int32Array;
  readonly faces: Face[] = [];
  readonly vertFaces: number[][];
  readonly edges: Edge[] = [];
  readonly diag: number;

  constructor(m: Indexed, kit: RoundKit) {
    const nV = m.vertProperties.length / m.numProp;
    this.nV = nV;
    this.pos = new Float64Array(nV * 3);
    for (let v = 0; v < nV; v++) for (let c = 0; c < 3; c++) this.pos[v * 3 + c] = m.vertProperties[v * m.numProp + c]!;
    this.tri = m.triVerts;
    this.nT = m.triVerts.length / 3;
    this.normal = new Float64Array(this.nT * 3);
    for (let t = 0; t < this.nT; t++) {
      const n = unit(cross(sub(this.p(this.tri[t * 3 + 1]!), this.p(this.tri[t * 3]!)), sub(this.p(this.tri[t * 3 + 2]!), this.p(this.tri[t * 3]!))));
      this.normal.set(n, t * 3);
    }
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < nV; v++) for (let c = 0; c < 3; c++) (lo[c] = Math.min(lo[c]!, this.pos[v * 3 + c]!)), (hi[c] = Math.max(hi[c]!, this.pos[v * 3 + c]!));
    this.diag = len(sub(hi, lo));

    // Each triangle's surface in the world: its original's surface of its face id, under its run's transform.
    const runs = m.runIndex && m.runOriginalID ? m.runIndex : null;
    const surfKey = new Map<string, number>();
    const canonical = new Map<string, number>();
    const surfs: Surface[] = [];
    const surfOf = new Int32Array(this.nT);
    let run = 0;
    for (let t = 0; t < this.nT; t++) {
      if (runs) while (run + 1 < runs.length && t * 3 >= runs[run + 1]!) run++;
      const id = m.faceID ? m.faceID[t]! : -1;
      const key = `${id}:${runs ? run : 0}`;
      let s = surfKey.get(key);
      if (s === undefined) {
        const original = runs ? kit.originals.get(m.runOriginalID![run]!) : undefined;
        // A lone original's mesh has no transforms: its own frame.
        const transform = runs && m.runTransform && m.runTransform.length >= run * 12 + 12 ? m.runTransform.subarray(run * 12, run * 12 + 12) : null;
        const local = !original ? undefined : "tagged" in original ? kit.table.get(id) : original.faces.get(id);
        const world: Surface = local ? moved(local, transform) : { type: "other", exact: false };
        // One surface of one feature, named twice (a cutter's end on the face it stops on), is one.
        const same = surfaceKey(world);
        s = canonical.get(same);
        if (s === undefined) canonical.set(same, (s = surfs.length)), surfs.push(world);
        surfKey.set(key, s);
      }
      surfOf[t] = s;
    }

    // The halfedges and their twins.
    const twin = new Map<number, number>();
    const hk = (a: number, b: number) => a * nV + b;
    for (let t = 0; t < this.nT; t++) for (let k = 0; k < 3; k++) twin.set(hk(this.tri[t * 3 + k]!, this.tri[t * 3 + ((k + 1) % 3)]!), t);
    const across = (t: number, k: number) => twin.get(hk(this.tri[t * 3 + ((k + 1) % 3)]!, this.tri[t * 3 + k]!));

    // Faces: the triangles of one surface joined across their edges.
    this.faceOf = new Int32Array(this.nT).fill(-1);
    for (let t0 = 0; t0 < this.nT; t0++) {
      if (this.faceOf[t0]! >= 0) continue;
      const f = this.faces.length;
      const face: Face = { surf: surfs[surfOf[t0]!]!, tris: [], area: 0, centre: [0, 0, 0] };
      this.faces.push(face);
      const stack = [t0];
      this.faceOf[t0] = f;
      while (stack.length) {
        const t = stack.pop()!;
        face.tris.push(t);
        for (let k = 0; k < 3; k++) {
          const u = across(t, k);
          if (u !== undefined && this.faceOf[u]! < 0 && surfOf[u] === surfOf[t0]) {
            this.faceOf[u] = f;
            stack.push(u);
          }
        }
      }
      let cx = 0, cy = 0, cz = 0;
      for (const t of face.tris) {
        const [a, b, c] = [0, 1, 2].map((k) => this.p(this.tri[t * 3 + k]!));
        const area = len(cross(sub(b!, a!), sub(c!, a!))) / 2;
        face.area += area;
        cx += (area * (a![0]! + b![0]! + c![0]!)) / 3;
        cy += (area * (a![1]! + b![1]! + c![1]!)) / 3;
        cz += (area * (a![2]! + b![2]! + c![2]!)) / 3;
      }
      face.centre = [cx / (face.area || 1), cy / (face.area || 1), cz / (face.area || 1)];
    }

    // A sliver (a face of a few square micrometres, where a cutter's face met a body's face it lies on within the
    // floats) is no face: it joins the face it shares the longest edge with.
    for (let pass = 0; pass < 4; pass++) {
      let joined = false;
      this.faces.forEach((face, f) => {
        if (!face.tris.length || face.area >= SLIVER_MM2) return;
        const shared = new Map<number, number>();
        for (const t of face.tris)
          for (let k = 0; k < 3; k++) {
            const u = across(t, k), g = u === undefined ? f : this.faceOf[u]!;
            if (g !== f) shared.set(g, (shared.get(g) ?? 0) + len(sub(this.p(this.tri[t * 3 + k]!), this.p(this.tri[t * 3 + ((k + 1) % 3)]!))));
          }
        if (!shared.size) return;
        const into = [...shared].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
        const to = this.faces[into]!;
        const area = to.area + face.area;
        to.centre = scale(add(scale(to.centre, to.area), scale(face.centre, face.area)), 1 / (area || 1));
        to.area = area;
        for (const t of face.tris) (this.faceOf[t] = into), to.tris.push(t);
        face.tris = [];
        face.area = 0;
        joined = true;
      });
      if (!joined) break;
    }
    const kept = this.faces.map((x, i) => (x.tris.length ? i : -1)).filter((i) => i >= 0);
    const renumber = new Map(kept.map((old, i) => [old, i]));
    const faces = kept.map((i) => this.faces[i]!);
    this.faces.length = 0;
    this.faces.push(...faces);
    for (let t = 0; t < this.nT; t++) this.faceOf[t] = renumber.get(this.faceOf[t]!)!;

    // Each point's faces.
    const vf: Set<number>[] = Array.from({ length: nV }, () => new Set());
    for (let t = 0; t < this.nT; t++) for (let k = 0; k < 3; k++) vf[this.tri[t * 3 + k]!]!.add(this.faceOf[t]!);
    this.vertFaces = vf.map((s) => [...s]);

    // Edges: the mesh edges between two faces, by the pair, in chains split where a third face meets them.
    const pairs = new Map<string, { a: number; b: number; segs: [number, number, number, number][] }>();
    for (let t = 0; t < this.nT; t++)
      for (let k = 0; k < 3; k++) {
        const u = across(t, k);
        if (u === undefined) refuse("the body's mesh is not closed");
        if (this.faceOf[t] === this.faceOf[u!] || t > u!) continue;
        const fa = Math.min(this.faceOf[t]!, this.faceOf[u!]!), fb = Math.max(this.faceOf[t]!, this.faceOf[u!]!);
        const key = `${fa}|${fb}`;
        let g = pairs.get(key);
        if (!g) pairs.set(key, (g = { a: fa, b: fb, segs: [] }));
        const a = this.tri[t * 3 + k]!, b = this.tri[t * 3 + ((k + 1) % 3)]!;
        // The mesh edge as the triangle of the first face winds it.
        g.segs.push(this.faceOf[t] === fa ? [a, b, t, u!] : [b, a, u!, t]);
      }
    for (const g of pairs.values()) this.chains(g.a, g.b, g.segs);
  }

  p(v: number): V3 {
    return [this.pos[v * 3]!, this.pos[v * 3 + 1]!, this.pos[v * 3 + 2]!];
  }
  n(t: number): V3 {
    return [this.normal[t * 3]!, this.normal[t * 3 + 1]!, this.normal[t * 3 + 2]!];
  }

  /** The chains of one pair of faces' mesh edges, each an edge. */
  private chains(fa: number, fb: number, segs: [number, number, number, number][]) {
    const next = new Map<number, { to: number; seg: number }[]>();
    segs.forEach(([a, b], i) => {
      next.set(a, [...(next.get(a) ?? []), { to: b, seg: i }]);
      next.set(b, [...(next.get(b) ?? []), { to: a, seg: i }]);
    });
    const corner = (v: number) => (next.get(v)?.length ?? 0) !== 2 || this.vertFaces[v]!.length > 2;
    const used = new Set<number>();
    const walk = (start: number, closedOk: boolean) => {
      for (const first of next.get(start) ?? []) {
        if (used.has(first.seg)) continue;
        const verts = [start];
        let at = first;
        let closed = false;
        for (;;) {
          used.add(at.seg);
          if (at.to === start && closedOk) {
            closed = true;
            break;
          }
          verts.push(at.to);
          if (corner(at.to)) break;
          const on = next.get(at.to)!.find((x) => !used.has(x.seg));
          if (!on) break;
          at = on;
        }
        const seg = segs[first.seg]!;
        // A chain of no length (two points of one place, where a cutter met a face within the floats) is no edge.
        if (!closed && verts.slice(1).every((x) => len(sub(this.p(x), this.p(verts[0]!))) < 1e-5)) continue;
        this.edges.push({ fa, fb, verts, closed, geom: { type: "unknown" }, ta: seg[2], tb: seg[3], ha: [seg[0], seg[1]] });
        this.edges[this.edges.length - 1]!.geom = this.geomOf(this.edges[this.edges.length - 1]!);
      }
    };
    for (const v of next.keys()) if (corner(v)) walk(v, false);
    for (const v of next.keys()) walk(v, true);
  }

  /** What an edge is, from its two faces' surfaces, checked on its points. */
  private geomOf(e: Edge): Geom {
    const A = this.faces[e.fa]!.surf, B = this.faces[e.fb]!.surf;
    const pts = e.verts.map((v) => this.p(v));
    if (!A.exact || !B.exact) return { type: "unknown" };
    const line = (): Geom => {
      const p0 = pts[0]!, p1 = pts[pts.length - 1]!;
      const d = unit(sub(p1, p0));
      if (e.closed || len(sub(p1, p0)) < 1e-6 || pts.some((q) => len(cross(sub(q, p0), d)) > 1e-3)) return { type: "unknown" };
      return { type: "line", p0, p1, d };
    };
    const axial = (s: Surface) => s.type === "cylinder" || s.type === "cone" || s.type === "torus";
    if (A.type === "plane" && B.type === "plane") return line();
    // A plane along a cylinder's axis, or two cylinders of parallel axes, meet in lines.
    const [pl, ax] = A.type === "plane" ? [A, B] : B.type === "plane" ? [B, A] : [null, null];
    if (pl && ax?.type === "cylinder" && Math.abs(dot(pl.n!, ax.a!)) < 1e-6) return line();
    if (A.type === "cylinder" && B.type === "cylinder" && len(cross(A.a!, B.a!)) < 1e-6 && len(cross(sub(A.p!, B.p!), A.a!)) > 1e-6) return line();
    // A plane square to an axial surface's axis, two coaxial surfaces, or a sphere and a plane meet in circles.
    let axis: { p: V3; a: V3 } | null = null;
    if (pl && ax && axial(ax) && Math.abs(dot(pl.n!, ax.a!)) > 1 - 1e-6) axis = { p: ax.p!, a: unit(ax.a!) };
    else if (axial(A) && axial(B) && len(cross(A.a!, B.a!)) < 1e-6 && len(cross(sub(A.p!, B.p!), A.a!)) < 1e-4) axis = { p: A.p!, a: unit(A.a!) };
    else if (pl && ax?.type === "sphere") axis = { p: ax.p!, a: unit(pl.n!) };
    // Two named surfaces that meet along a straight chain (a round's faces where one runs on tangent into the next)
    // meet in a line.
    if (!axis) return line();
    const a = axis.a;
    // Only a plane and a cylinder are a circle the rounds below cut; the others are named for the selectors.
    const pc = !!pl && ax?.type === "cylinder" && Math.abs(dot(pl.n!, ax.a!)) > 1 - 1e-6;
    const c = add(axis.p, scale(a, dot(sub(pts[0]!, axis.p), a)));
    const r = pc ? ax!.r! : len(sub(pts[Math.floor(pts.length / 2)]!, c));
    // Where a round's cutter meets another solid's facets, the points lie on the facets: within their sagitta. So do an
    // open chain's ends, where a plane (a window's clip) crossed a facet.
    const off = pc ? 2e-3 : 1e-2;
    const last = pts.length - 1;
    if (r < 1e-6 || pts.some((q, i) => {
      const o = !e.closed && (i === 0 || i === last) ? 1e-2 : off;
      return Math.abs(len(sub(q, c)) - r) > o + 1e-5 * r || Math.abs(dot(sub(q, c), a)) > o;
    })) return { type: "unknown" };
    const [pi, ci] = pc ? (A === pl ? [e.fa, e.fb] : [e.fb, e.fa]) : [-1, -1];
    const u = unit(sub(pts[0]!, c));
    let v = cross(a, u);
    const ang = (q: V3) => {
      const w = sub(q, c);
      const x = Math.atan2(dot(w, v), dot(w, u));
      return x < 0 ? x + 2 * Math.PI : x;
    };
    // The circle runs the way its points go.
    if (pts.length > 1 && ang(pts[1]!) > Math.PI) v = scale(v, -1);
    if (e.closed) return { type: "circle", c, a, r, u, v, sweep: 2 * Math.PI, plane: pi, cyl: ci };
    return { type: "arc", c, a, r, u, v, sweep: ang(pts[pts.length - 1]!), plane: pi, cyl: ci };
  }

  /**
   * Along each face of an edge, square to the edge and away from it, at its mesh edge `ha`: a triangle lies left of
   * its edges as it winds them, so the first face runs to n × (b − a) and the second, winding them b to a, to the other.
   */
  inFace(e: Edge): { a: V3; b: V3; at: V3 } {
    const [p, q] = [this.p(e.ha[0]), this.p(e.ha[1])];
    const along = unit(sub(q, p));
    return { a: unit(cross(this.n(e.ta), along)), b: unit(cross(this.n(e.tb), scale(along, -1))), at: p };
  }

  /** Whether an open edge ends on a window's clip face: it is a piece of a longer one. */
  clipped(e: Edge): boolean {
    if (e.closed) return false;
    const onClip = (v: number) => this.vertFaces[v]!.some((f) => this.faces[f]!.surf.feature === CLIP);
    return onClip(e.verts[0]!) || onClip(e.verts[e.verts.length - 1]!);
  }

  /** Whether an edge is convex (its faces' material between them): the first face's normal faces away from the second. */
  convex(e: Edge): boolean {
    return dot(this.n(e.ta), this.inFace(e).b) < 0;
  }

  /** How far `q` is from a face's triangles. */
  distanceToFace(f: number, q: V3): number {
    let best = Infinity;
    for (const g of this.coplanar(f))
      for (const t of this.faces[g]!.tris) best = Math.min(best, pointTriangle(q, this.p(this.tri[t * 3]!), this.p(this.tri[t * 3 + 1]!), this.p(this.tri[t * 3 + 2]!)));
    return best;
  }

  /**
   * A face with the faces of its plane joined to it across edges of no turn (a join's coplanar tops: one plane a ball
   * rolls on; the kernel keeps them faces of their own).
   */
  coplanar(f: number): number[] {
    if (!this.flatGroups) {
      const same = (A: Surface, B: Surface) => A.type === "plane" && B.type === "plane" && A.exact && B.exact && Math.abs(Math.abs(dot(A.n!, B.n!)) - 1) < 1e-9 && Math.abs(A.d! * Math.sign(dot(A.n!, B.n!)) - B.d!) < 1e-4;
      const root = this.faces.map((_, i) => i);
      const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
      for (const e of this.edges) if (same(this.faces[e.fa]!.surf, this.faces[e.fb]!.surf)) root[find(e.fa)] = find(e.fb);
      this.flatGroups = this.faces.map((_, i) => find(i));
    }
    const g = this.flatGroups[f]!;
    return this.faces.flatMap((_, i) => (this.flatGroups![i] === g ? [i] : []));
  }
  private flatGroups: number[] | null = null;
}

/** A surface under a column-major 3 × 4 (a rigid move; another changes nothing it names that it keeps). */
function moved(s: Surface, m: Float32Array | null): Surface {
  if (!m) return s;
  const pt = (p: V3): V3 => [0, 1, 2].map((r) => m[r]! * p[0]! + m[3 + r]! * p[1]! + m[6 + r]! * p[2]! + m[9 + r]!);
  const dir = (d: V3): V3 => unit([0, 1, 2].map((r) => m[r]! * d[0]! + m[3 + r]! * d[1]! + m[6 + r]! * d[2]!));
  // A scale is not a move of the surface: its numbers no longer name it.
  const cols = [0, 3, 6].map((k) => Math.hypot(m[k]!, m[k + 1]!, m[k + 2]!));
  if (cols.some((c) => Math.abs(c - 1) > 1e-6)) return { type: s.type, exact: false, feature: s.feature };
  switch (s.type) {
    case "plane": {
      const n = dir(s.n!);
      return { ...s, n, d: dot(n, pt(scale(s.n!, s.d!))) };
    }
    case "cylinder":
    case "cone":
    case "torus":
      return { ...s, p: pt(s.p!), a: dir(s.a!) };
    case "sphere":
      return { ...s, p: pt(s.p!) };
    default:
      return s;
  }
}

function pointTriangle(p: V3, a: V3, b: V3, c: V3): number {
  // Ericson, Real-Time Collision Detection 5.1.5: the closest point on a triangle.
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return len(ap);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return len(bp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return len(sub(p, add(a, scale(ab, d1 / (d1 - d3)))));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return len(cp);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return len(sub(p, add(a, scale(ac, d2 / (d2 - d6)))));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return len(sub(p, add(b, scale(sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))))));
  const denom = 1 / (va + vb + vc);
  return len(sub(p, add(a, add(scale(ab, vb * denom), scale(ac, vc * denom)))));
}

// ------------------------------------------------------------------------------------------------------------------
// The selectors' tests on the mesh's faces and edges: true, false, or undefined where the mesh cannot tell.

type Tri3 = boolean | undefined;
const and3 = (xs: Tri3[]): Tri3 => (xs.some((x) => x === false) ? false : xs.some((x) => x === undefined) ? undefined : true);
const or3 = (xs: Tri3[]): Tri3 => (xs.some((x) => x === true) ? true : xs.some((x) => x === undefined) ? undefined : false);
const not3 = (x: Tri3): Tri3 => (x === undefined ? undefined : !x);
/** Within `tol` of a range's end the mesh cannot tell which side it is on. */
function inRange3(value: number, r: { min?: number; max?: number }, tol: number): Tri3 {
  const out = (r.min !== undefined && value < r.min - tol) || (r.max !== undefined && value > r.max + tol);
  if (out) return false;
  const near = (r.min !== undefined && Math.abs(value - r.min) <= tol) || (r.max !== undefined && Math.abs(value - r.max) <= tol);
  return near ? undefined : true;
}
function inBox3(p: V3, box: { min: number[]; max: number[] }, tol: number): Tri3 {
  return and3([0, 1, 2].flatMap((c) => [inRange3(p[c]!, { min: box.min[c], max: box.max[c] }, tol)]));
}
/** Two unit directions along one line, as the selectors read it (`./select.ts`: the sine of 1e-3). */
const along = (a: V3, b: V3): Tri3 => {
  const s = len(cross(a, b));
  return Math.abs(s - 1e-3) < 1e-4 ? undefined : s <= 1e-3;
};

class Selection {
  private faceCache = new Map<TopoQuery, Tri3[]>();
  private clipped: { faces: Set<number>; verts: Set<number> } | null = null;
  /**
   * `alone`: the round acts on this body only, so a test that compares with every body's (farthest, at) reads it alone.
   * `windowed`: the body is clipped to a window: a face or an edge the clip cut is only a piece of the kernel's, so a
   * test of its whole (its length, its midpoint, its area or centre, farthest) cannot be told on it.
   */
  constructor(readonly an: Analysis, readonly alone: boolean, readonly windowed = false, readonly beyond: (() => OutsideEdges) | null = null) {}

  /**
   * A clipped line piece's whole edge: the piece, run on at each clipped end through the last build's edge on the same
   * line between the same faces outside the window's inner box (where nothing changed), or null where it does not go on.
   */
  whole(e: Edge): [V3, V3] | null {
    const g = e.geom;
    if (g.type !== "line" || !this.beyond) return null;
    const { segments, inner } = this.beyond();
    const outside = (q: V3) => inner.every((b) => [0, 1, 2].some((c) => q[c]! < b[c]! || q[c]! > b[c + 3]!));
    const segs = segments.filter((s) => [s.a, s.b].every((p) => len(cross(sub(p, g.p0), g.d)) < 1e-3) && outside(scale(add(s.a, s.b), 0.5)));
    let lo = 0, hi = len(sub(g.p1, g.p0));
    const cut = this.cut().verts;
    const ends = [cut.has(e.verts[0]!), cut.has(e.verts[e.verts.length - 1]!)];
    let pair: string | null = null;
    for (let grew = true; grew; ) {
      grew = false;
      for (const s of segs) {
        const ta = dot(sub(s.a, g.p0), g.d), tb = dot(sub(s.b, g.p0), g.d);
        const s0 = Math.min(ta, tb), s1 = Math.max(ta, tb);
        if (pair !== null && s.pair !== pair) continue;
        if (ends[0] && s1 >= lo - 1e-3 && s0 < lo - 1e-6) (lo = s0), (grew = true), (pair ??= s.pair);
        if (ends[1] && s0 <= hi + 1e-3 && s1 > hi + 1e-6) (hi = s1), (grew = true), (pair ??= s.pair);
      }
    }
    if (pair === null) return null;
    return [add(g.p0, scale(g.d, lo)), add(g.p0, scale(g.d, hi))];
  }

  /** Whether a face or an edge reaches the clip box's faces (only in a window). */
  private cut(): { faces: Set<number>; verts: Set<number> } {
    if (this.clipped) return this.clipped;
    const faces = new Set<number>(), verts = new Set<number>();
    if (this.windowed) {
      this.an.faces.forEach((f, i) => {
        if (f.surf.feature !== CLIP) return;
        for (const t of f.tris) for (let k = 0; k < 3; k++) verts.add(this.an.tri[t * 3 + k]!);
      });
      this.an.faces.forEach((f, i) => {
        if (f.surf.feature !== CLIP && f.tris.some((t) => [0, 1, 2].some((k) => verts.has(this.an.tri[t * 3 + k]!)))) faces.add(i);
      });
    }
    return (this.clipped = { faces, verts });
  }
  faceCut(f: number): boolean {
    return this.cut().faces.has(f);
  }
  edgeCut(e: Edge): boolean {
    return !e.closed && (this.cut().verts.has(e.verts[0]!) || this.cut().verts.has(e.verts[e.verts.length - 1]!));
  }

  /** The geometry the selectors name a face by. */
  private faceType(f: number): string | undefined {
    const s = this.an.faces[f]!.surf;
    return s.exact ? s.type : undefined;
  }

  face(f: number, q: TopoQuery): Tri3 {
    const an = this.an, face = an.faces[f]!, s = face.surf;
    const tests: Tri3[] = [];
    const tol = 1e-3 * Math.max(1, an.diag);
    if (q.geometry !== undefined) tests.push(this.faceType(f) === undefined ? undefined : this.faceType(f) === q.geometry);
    if (q.normal !== undefined) {
      const want = unit(q.normal);
      const n = an.n(face.tris[0]!);
      if (s.type === "plane" && s.exact) tests.push(along(n, want) === undefined ? undefined : !!along(n, want) && dot(n, want) > 0);
      // A facet whose plane is not known is a plane of that normal only if its triangles all face so.
      else tests.push(face.tris.every((t) => dot(an.n(t), want) > 1 - 1e-6) && !s.exact ? undefined : false);
    }
    if (q.axis !== undefined) tests.push(s.exact && s.type === "cylinder" ? along(unit(s.a!), unit(q.axis)) : s.exact && (s.type === "plane" || s.type === "sphere") ? false : undefined);
    if (q.radius !== undefined) tests.push(s.exact && (s.type === "cylinder" || s.type === "sphere") ? inRange3(s.r!, q.radius, 1e-4) : s.exact && s.type === "plane" ? false : undefined);
    const whole = !this.faceCut(f);
    if (q.area !== undefined) tests.push(whole ? inRange3(face.area, q.area, 2e-3 * face.area + 1e-6) : undefined);
    if (q.inBox !== undefined) tests.push(whole ? inBox3(face.centre, q.inBox, s.type === "plane" && s.exact ? 1e-6 : 0.02) : undefined);
    if (q.at !== undefined && (!this.alone || this.windowed)) tests.push(undefined);
    else if (q.at !== undefined) {
      const near = Math.max(1e-3, 1e-3 * an.diag), d = an.distanceToFace(f, q.at);
      tests.push(d <= near * 0.5 ? true : d > near + 0.01 ? false : undefined);
    }
    if (q.createdBy !== undefined) tests.push(s.feature === undefined ? undefined : s.feature === q.createdBy);
    if (q.any !== undefined) tests.push(or3(q.any.map((x) => this.face(f, x))));
    if (q.not !== undefined) tests.push(not3(this.face(f, q.not)));
    void tol;
    return and3(tests);
  }

  /** The faces a face query chooses, `farthest` among this body's. */
  faces(q: TopoQuery): Tri3[] {
    let hit = this.faceCache.get(q);
    if (hit) return hit;
    hit = this.an.faces.map((_, f) => this.face(f, q));
    if (q.farthest !== undefined) {
      if (!this.alone || this.windowed || hit.some((x) => x === undefined)) hit = hit.map(() => undefined);
      else {
        const dir = unit(q.farthest);
        const along = hit.map((x, f) => (x ? dot(this.an.faces[f]!.centre, dir) : -Infinity));
        const top = Math.max(...along);
        hit = hit.map((x, f) => (!x ? false : along[f]! >= top - 1e-6 ? true : along[f]! >= top - 0.02 ? undefined : false));
      }
    }
    this.faceCache.set(q, hit);
    return hit;
  }

  edge(e: Edge, q: TopoQuery): Tri3 {
    const g = e.geom;
    const tests: Tri3[] = [];
    const type = g.type === "unknown" ? undefined : g.type;
    if (q.geometry !== undefined) tests.push(type === undefined ? undefined : type === q.geometry);
    if (q.parallel !== undefined || q.perpendicular !== undefined) {
      if (g.type === "line") {
        if (q.parallel !== undefined) tests.push(along(g.d, unit(q.parallel)));
        if (q.perpendicular !== undefined) {
          const c = Math.abs(dot(g.d, unit(q.perpendicular)));
          tests.push(Math.abs(c - 1e-3) < 1e-4 ? undefined : c <= 1e-3);
        }
      } else if (type !== undefined) tests.push(false);
      else {
        // An edge the mesh does not name may be several of the kernel's; none of them is a line along (or square to)
        // a direction no piece of it runs along (or square to).
        const dirs = e.verts.slice(1).map((v, i) => unit(sub(this.an.p(v), this.an.p(e.verts[i]!))));
        if (q.parallel !== undefined) tests.push(dirs.every((d) => len(cross(d, unit(q.parallel!))) > 2e-3) ? false : undefined);
        if (q.perpendicular !== undefined) tests.push(dirs.every((d) => Math.abs(dot(d, unit(q.perpendicular!))) > 2e-3) ? false : undefined);
      }
    }
    if (q.axis !== undefined || q.radius !== undefined) {
      if (g.type === "circle" || g.type === "arc") {
        if (q.axis !== undefined) tests.push(along(g.a, unit(q.axis)));
        if (q.radius !== undefined) tests.push(inRange3(g.r, q.radius, 1e-4));
      } else tests.push(type === undefined ? undefined : false);
    }
    const piece = this.edgeCut(e);
    if (q.length !== undefined && piece) {
      // A line's whole length where the last build's edge continues it; else at least the piece here, which tells a
      // length past a maximum, or one at least a minimum.
      const w = g.type === "line" ? this.whole(e) : null;
      const l = w ? len(sub(w[1], w[0])) : g.type === "line" ? len(sub(g.p1, g.p0)) : g.type === "arc" ? g.r * g.sweep : 0;
      const r = q.length;
      tests.push(w ? inRange3(l, r, 1e-4 + 1e-5 * l) : r.max !== undefined && l > r.max + 1e-4 ? false : r.max === undefined && r.min !== undefined && l >= r.min + 1e-4 ? true : undefined);
    } else if (q.length !== undefined) {
      const l = g.type === "line" ? len(sub(g.p1, g.p0)) : g.type === "circle" || g.type === "arc" ? g.r * g.sweep : undefined;
      tests.push(l === undefined ? undefined : inRange3(l, q.length, 1e-4 + 1e-5 * l));
    }
    if (q.inBox !== undefined && piece) {
      // The kernel's edge runs on past the clip: along its line to where the last build's edge ends (`whole`), or
      // round its circle (its midpoint where its seam is: every point of it in the box or none).
      const b = q.inBox;
      if (g.type === "line") {
        const w = this.whole(e);
        tests.push(w ? inBox3(scale(add(w[0], w[1]), 0.5), b, 1e-5) : [0, 1, 2].some((c) => Math.abs(g.d[c]!) < 1e-9 && (g.p0[c]! < b.min[c]! - 1e-4 || g.p0[c]! > b.max[c]! + 1e-4)) ? false : undefined);
      } else if (g.type === "arc") {
        const ins = Array.from({ length: 16 }, (_, i) => inBox3(add(g.c, add(scale(g.u, g.r * Math.cos((i * Math.PI) / 8)), scale(g.v, g.r * Math.sin((i * Math.PI) / 8)))), b, 1e-4));
        tests.push(ins.every((x) => x === true) ? true : ins.every((x) => x === false) ? false : undefined);
      } else tests.push(undefined);
    }
    else if (q.inBox !== undefined) {
      if (g.type === "line") tests.push(inBox3(scale(add(g.p0, g.p1), 0.5), q.inBox, 1e-5));
      else if (g.type === "arc") tests.push(inBox3(add(g.c, add(scale(g.u, g.r * Math.cos(g.sweep / 2)), scale(g.v, g.r * Math.sin(g.sweep / 2)))), q.inBox, 1e-4));
      else if (g.type === "circle") {
        // A closed circle's midpoint is where its seam is, which the mesh does not know: every point of it in the box
        // or none.
        const pts = Array.from({ length: 16 }, (_, i) => add(g.c, add(scale(g.u, g.r * Math.cos((i * Math.PI) / 8)), scale(g.v, g.r * Math.sin((i * Math.PI) / 8)))));
        const ins = pts.map((p) => inBox3(p, q.inBox!, 1e-4));
        tests.push(ins.every((x) => x === true) ? true : ins.every((x) => x === false) ? false : undefined);
      } else {
        // Every point in the box puts every piece's midpoint in it; a chain whose box misses it puts none there.
        const pts = e.verts.map((v) => this.an.p(v));
        const ins = pts.map((p) => inBox3(p, q.inBox!, 1e-4));
        const lo = [0, 1, 2].map((c) => Math.min(...pts.map((p) => p[c]!))), hi = [0, 1, 2].map((c) => Math.max(...pts.map((p) => p[c]!)));
        const misses = [0, 1, 2].some((c) => hi[c]! < q.inBox!.min[c]! - 1e-4 || lo[c]! > q.inBox!.max[c]! + 1e-4);
        tests.push(ins.every((x) => x === true) ? true : misses ? false : undefined);
      }
    }
    if (q.ofFace !== undefined) {
      const chosen = this.faces(q.ofFace);
      tests.push(or3([chosen[e.fa], chosen[e.fb]]));
    }
    if (q.createdBy !== undefined) {
      const by = [e.fa, e.fb].map((f) => this.an.faces[f]!.surf.feature);
      tests.push(or3(by.map((x) => (x === undefined ? undefined : x === q.createdBy))));
    }
    if (q.any !== undefined) tests.push(or3(q.any.map((x) => this.edge(e, x))));
    if (q.not !== undefined) tests.push(not3(this.edge(e, q.not)));
    return and3(tests);
  }

  /** Where `farthest` reads an edge: its midpoint along `dir`; a whole circle square to `dir`, any of its points. */
  edgeAlong(e: Edge, dir: V3): number | undefined {
    const g = e.geom;
    if (g.type === "line") return dot(scale(add(g.p0, g.p1), 0.5), dir);
    if (g.type === "arc") return dot(add(g.c, add(scale(g.u, g.r * Math.cos(g.sweep / 2)), scale(g.v, g.r * Math.sin(g.sweep / 2)))), dir);
    if (g.type === "circle" && Math.abs(dot(g.a, dir)) > 1 - 1e-9) return dot(g.c, dir);
    return undefined;
  }
}

/**
 * The edge a pick names (`TopoRef`), found on the mesh as the kernel finds it on its shape (`./topology.ts`
 * `resolveEdgesAcross`): the edge whose midpoint, length and chord match the pick's signature best, scored as the kernel
 * scores them (`scoreEdge`), refused where none is near enough or two match about equally. A whole circle has no
 * midpoint of its own (the kernel's is at its seam): its distance is the pick's from the circle. Refused where the round
 * acts on other bodies too (the kernel ranks their edges together) or in a window (the edge may lie outside it).
 */
function pickedEdge(an: Analysis, ref: TopoRef, alone: boolean, windowed: boolean): Edge {
  const sig = ref?.signature;
  if (ref?.kind !== "edge" || !sig?.point) refuse("a pick that is not an edge's");
  if (!alone) refuse("a picked edge among the edges of more bodies than this one");
  if (windowed) refuse("a picked edge in a window");
  const signatureOf = (e: Edge): TopoSignature | null => {
    const g = e.geom;
    if (g.type === "line") return { point: scale(add(g.p0, g.p1), 0.5) as [number, number, number], length: Math.hypot(...sub(g.p1, g.p0)), dir: unit(sub(g.p1, g.p0)) as [number, number, number] };
    if (g.type === "arc") {
      const at = (t: number) => add(g.c, add(scale(g.u, g.r * Math.cos(t)), scale(g.v, g.r * Math.sin(t))));
      return { point: at(g.sweep / 2) as [number, number, number], length: g.r * g.sweep, dir: unit(sub(at(g.sweep), at(0))) as [number, number, number] };
    }
    if (g.type === "circle") {
      // The point on the circle nearest the pick's.
      const w = sub(sig!.point, g.c), inPlane = sub(w, scale(g.a, dot(w, g.a))), l = Math.hypot(...inPlane);
      const point = l > 1e-12 ? add(g.c, scale(inPlane, g.r / l)) : add(g.c, scale(g.u, g.r));
      return { point: point as [number, number, number], length: 2 * Math.PI * g.r };
    }
    return null;
  };
  const scored: { e: Edge; score: number }[] = [];
  for (const e of an.edges) {
    const A = an.faces[e.fa]!.surf, B = an.faces[e.fb]!.surf;
    if (A.feature === CLIP || B.feature === CLIP) continue;
    const mine = signatureOf(e);
    if (!mine) {
      // An edge the mesh cannot say the kernel's signature of, near the pick: it may be the one.
      if (Math.min(...e.verts.map((v) => Math.hypot(...sub(an.p(v), sig!.point)))) < MATCH_THRESHOLD) refuse("a picked edge near an edge that is not a line or a circle");
      continue;
    }
    // A closed edge has no chord: the kernel's direction of it is not a direction.
    const theirs = mine.dir ? sig! : { ...sig!, dir: undefined };
    scored.push({ e, score: scoreEdge(theirs, mine) });
  }
  scored.sort((x, y) => x.score - y.score);
  const [best, second] = scored;
  if (!best || best.score >= MATCH_THRESHOLD) refuse("a picked edge the mesh has no edge near");
  if (second && second.score < MATCH_THRESHOLD && second.score - best!.score < Math.max(AMBIGUITY_ABS, AMBIGUITY_REL * best!.score)) refuse("a picked edge two edges of the mesh match about equally");
  return best!.e;
}

/** The edges `targets` choose on the body, or a refusal where one is a pick or a test the mesh cannot tell. */
function selectedEdges(an: Analysis, targets: readonly TopoTarget[], alone: boolean, windowed = false, beyond: (() => OutsideEdges) | null = null): Edge[] {
  const sel = new Selection(an, alone, windowed, beyond);
  const out = new Set<Edge>();
  for (const t of targets) {
    const q = (t as { select?: TopoQuery }).select;
    if (!q) {
      out.add(pickedEdge(an, t as TopoRef, alone, windowed));
      continue;
    }
    const chosen: Edge[] = [];
    for (const e of an.edges) {
      // Two faces of one plane (a join's coplanar tops) meet in no edge a round can take: the kernel's fillet fails on
      // such an edge, so it is not one its query chose.
      const A = an.faces[e.fa]!.surf, B = an.faces[e.fb]!.surf;
      if (A.feature === CLIP || B.feature === CLIP) continue;
      if (A.type === "plane" && B.type === "plane" && A.exact && B.exact && Math.abs(Math.abs(dot(A.n!, B.n!)) - 1) < 1e-9 && Math.abs(A.d! * Math.sign(dot(A.n!, B.n!)) - B.d!) < 1e-4) continue;
      const holds = sel.edge(e, q!);
      if (holds === undefined) refuse(`cannot tell whether an edge is ${JSON.stringify(q)}`);
      if (holds) chosen.push(e);
    }
    if (q!.farthest !== undefined && chosen.length > 1) {
      // `farthest` ranks the edges chosen on every body the round acts on: this body's alone only when it is the one.
      if (!alone || windowed) refuse("farthest among the edges of more bodies than this one");
      const dir = unit(q!.farthest);
      const along = chosen.map((e) => sel.edgeAlong(e, dir));
      if (along.some((x) => x === undefined)) refuse("cannot tell how far an edge is along farthest's direction");
      const top = Math.max(...(along as number[]));
      if (along.some((x) => x! < top - 1e-6 && x! > top - 1e-3)) refuse("two edges nearly level along farthest's direction");
      chosen.splice(0, chosen.length, ...chosen.filter((_, i) => along[i]! >= top - 1e-6));
    }
    for (const e of chosen) out.add(e);
  }
  // In a window a round may act only outside it.
  if (!out.size && !windowed) refuse("the round's query chooses no edge of the mesh");
  // A round along a face the join left in coplanar pieces (an L's two tops) was found off the kernel's at a corner of
  // those pieces (0.44 mm): it waits.
  for (const e of out) if (an.coplanar(e.fa).length > 1 || an.coplanar(e.fb).length > 1) refuse("a round along a face a join left in coplanar pieces");
  return [...out];
}

/** The faces `targets` choose on the body. */
function selectedFaces(an: Analysis, targets: readonly TopoTarget[], alone: boolean): number[] {
  const sel = new Selection(an, alone);
  const out = new Set<number>();
  for (const t of targets) {
    const q = (t as { select?: TopoQuery }).select;
    if (!q) refuse("a picked face is found on the kernel's shape");
    sel.faces(q!).forEach((x, f) => {
      if (x === undefined) refuse(`cannot tell whether a face is ${JSON.stringify(q)}`);
      if (x) out.add(f);
    });
  }
  if (!out.size) refuse("the shell's query chooses no face of the mesh");
  return [...out];
}

// ------------------------------------------------------------------------------------------------------------------
// A round's cutters and fillers.

/** A face smaller than this (mm²) is a sliver of the floats, not a face. */
const SLIVER_MM2 = 1e-5;
/** How far a cutter reaches past the faces it leaves (mm): enough that no face of it lies on the body's. */
const PAD = 0.01;
/** How far a contact line may lie off its face (mm): a plane's within the mesh's floats, a cylinder's within its facets. */
const ON_PLANE = 2e-3;
const ON_CURVE = 1.2e-2;

interface Section {
  /** The section's points; `round[i]`: the side from point i to i + 1 is the round's own face. */
  pts: P2[];
  round: boolean[];
  convex: boolean;
  /** The contact points on the first and second face. */
  t1: P2;
  t2: P2;
  /** A fillet's ball centre. */
  centre?: P2;
  /** How far the section reaches from the edge. */
  reach: number;
}

/**
 * The section of a round at an edge point `E` in a plane square to the edge: `e1`, `e2` the directions along each
 * face away from the edge, `n1`, `n2` their outward normals. Convex: the material is the wedge between `e1` and `e2`
 * (the section is cut away); concave: the void is (the section is joined). A fillet's section is the wedge's corner
 * outside the ball of radius `r` tangent to both faces; a chamfer's the triangle cut `d` along each face.
 */
function section(E: P2, e1: P2, e2: P2, n1: P2, n2: P2, round: { fillet: number } | { chamfer: number }, sagitta: number): Section {
  const c = dot2(e1, e2);
  const alpha = Math.acos(Math.max(-1, Math.min(1, c)));
  if (alpha < (10 * Math.PI) / 180 || alpha > (170 * Math.PI) / 180) refuse("an edge whose faces meet nearly flat or nearly folded");
  const convex = dot2(n1, e2) < 0;
  if (convex !== dot2(n2, e1) < 0) refuse("an edge whose faces' normals disagree");
  // Square to each face, away from the wedge.
  const o1 = unit2(add2(add2([0, 0], e1, c), e2, -1)), o2 = unit2(add2(add2([0, 0], e2, c), e1, -1));
  const corner = add2(E, unit2(add2(o1, o2)), PAD * Math.SQRT2);
  if ("fillet" in round) {
    const r = round.fillet;
    const k = r / Math.tan(alpha / 2);
    const t1 = add2(E, e1, k), t2 = add2(E, e2, k);
    const centre = add2(t1, o1, -r);
    const a1 = Math.atan2(t1[1] - centre[1], t1[0] - centre[0]);
    let a2 = Math.atan2(t2[1] - centre[1], t2[0] - centre[0]);
    // The arc faces the edge: it is the short way between the contacts, π − α.
    let sweep = a1 - a2;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - sagitta / r)))));
    const arc: P2[] = [];
    for (let i = 1; i < steps; i++) arc.push([centre[0] + r * Math.cos(a2 + (sweep * i) / steps), centre[1] + r * Math.sin(a2 + (sweep * i) / steps)]);
    void a2;
    const pts: P2[] = [t1, add2(t1, o1, PAD), corner, add2(t2, o2, PAD), t2, ...arc];
    return { pts, round: pts.map((_, i) => i >= 4), convex, t1, t2, centre, reach: k + PAD * 2 };
  }
  const d = round.chamfer;
  const t1 = add2(E, e1, d), t2 = add2(E, e2, d);
  // The bevel's face runs on past each contact, out of the body, so it crosses each face rather than touching it.
  const along = unit2(add2(t1, t2, -1));
  const x1 = add2(t1, along, PAD), x2 = add2(t2, along, -PAD);
  const pts: P2[] = [x1, corner, x2];
  return { pts, round: [false, false, true], convex, t1, t2, reach: d + PAD * 2 };
}

/**
 * A closed mesh swept through stations: ring `j`'s point `i` is `at(i, j)`; consecutive rings are joined side by side,
 * and the ends capped unless `closed`. Each side's triangles take `sideId[i]`, the first and last caps `capIds`.
 */
function swept(kit: RoundKit, poly: readonly P2[], stations: number, at: (i: number, j: number) => V3, closed: boolean, sideId: readonly number[], capIds: readonly [number, number]): ManifoldSolid {
  const w = kit.wasm;
  const n = poly.length;
  // The section counter-clockwise, as the caps' triangulation reads it.
  const ccw = poly.reduce((s, p, i) => s + p[0] * poly[(i + 1) % n]![1] - poly[(i + 1) % n]![0] * p[1], 0) > 0;
  const order = ccw ? [...Array(n).keys()] : [...Array(n).keys()].reverse();
  const verts = new Float32Array(n * stations * 3);
  for (let j = 0; j < stations; j++) for (let i = 0; i < n; i++) verts.set(at(order[i]!, j), (j * n + i) * 3);
  const tris: number[] = [], ids: number[] = [];
  const rings = closed ? stations : stations - 1;
  for (let j = 0; j < rings; j++) {
    const j2 = (j + 1) % stations;
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n;
      const id = sideId[ccw ? order[i]! : order[i2]!]!;
      tris.push(j * n + i, j2 * n + i2, j * n + i2, j * n + i, j2 * n + i, j2 * n + i2);
      ids.push(id, id);
    }
  }
  if (!closed) {
    const loop = [order.map((i) => poly[i]!)];
    for (const [a, b, c] of w.triangulate(loop)) tris.push(a, b, c), ids.push(capIds[0]);
    const last = (stations - 1) * n;
    for (const [a, b, c] of w.triangulate(loop)) tris.push(last + a, last + c, last + b), ids.push(capIds[1]);
  }
  // The winding was chosen for one sense of the sweep; the other turns it inside out.
  let vol = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t]!, tris[t + 1]!, tris[t + 2]!].map((k) => [verts[k * 3]!, verts[k * 3 + 1]!, verts[k * 3 + 2]!]);
    vol += dot(a!, cross(b!, c!));
  }
  if (vol < 0) for (let t = 0; t < tris.length; t += 3) [tris[t + 1], tris[t + 2]] = [tris[t + 2]!, tris[t + 1]!];
  const solid = taggedMesh(kit, verts, new Uint32Array(tris), new Uint32Array(ids));
  if (solid.isEmpty()) refuse("a round's cutter is not a closed solid");
  return solid;
}

interface Corner {
  v: number;
  edges: Edge[];
}

/** The sense of an edge leaving its point `v` (its first or last). */
function tangentOut(an: Analysis, e: Edge, v: number): V3 {
  const g = e.geom;
  const first = e.verts[0] === v;
  if (g.type === "line") return first ? scale(g.d, -1) : g.d;
  if (g.type === "arc" || g.type === "circle") {
    const w = sub(an.p(v), g.c);
    const r = unit(sub(w, scale(g.a, dot(w, g.a))));
    // Along the arc's sweep: from u toward v.
    const t = unit(cross(cross(g.u, g.v), r));
    return first ? scale(t, -1) : t;
  }
  return refuse("an edge that is not a line or a circle");
}

/**
 * How a chosen edge ends at its point `v`: on another chosen edge that runs on tangent (cut square there), or on the
 * one face that meets it there: a plane (cut on that plane: past it where the void lies beyond, else on it) or a
 * cylinder (cut by the cylinder's solid). Two chosen edges whose other faces meet in an edge that turns the other way
 * are a rolled corner: each is cut square at the corner, and both run on past it, where the kernel keeps what both make.
 * Three chosen edges at a corner of three planes are a sphere's corner (three chamfers': a facet).
 */
type End =
  | { tangent: true }
  | { plane: V3; offset: number; voidBeyond: boolean; face: Surface }
  | { cylinder: Surface; voidBeyond: boolean; boss: boolean };

/** Where two rounds meet at point `v` and the edge between their other faces turns the other way. */
interface Rolled {
  v: number;
  edges: Edge[];
}

function endOf(an: Analysis, e: Edge, v: number, chosen: readonly Edge[], corners: Map<number, Corner>, rolled: Map<number, Rolled>): End {
  const out = tangentOut(an, e, v);
  const others = chosen.filter((x) => x !== e && !x.closed && (x.verts[0] === v || x.verts[x.verts.length - 1] === v));
  if (others.length === 1 && dot(tangentOut(an, others[0]!, v), out) < -1 + 1e-6) return { tangent: true };
  if (others.length === 1) {
    const other = others[0]!;
    // Their common face: one face, or two of one plane.
    const same = (f: number, g: number) => f === g || an.coplanar(f).includes(g);
    const shared = [e.fa, e.fb].find((f) => same(f, other.fa) || same(f, other.fb));
    if (shared === undefined) return refuse("two rounds meet at a corner without a face in common");
    const b = e.fa === shared ? e.fb : e.fa, c = same(shared, other.fa) ? other.fb : other.fa;
    const between = an.edges.find((x) => ((x.fa === b && x.fb === c) || (x.fa === c && x.fb === b)) && (x.verts[0] === v || x.verts[x.verts.length - 1] === v));
    if (!between) return refuse("two rounds meet at a corner with no edge between their other faces");
    if (an.convex(other) !== an.convex(e)) refuse("two rounds of opposite turns meet at a corner");
    if (an.convex(between) !== an.convex(e)) {
      // The edges are cut square at the corner; past it each runs on, and what both make is kept (`roundOn`).
      const g = between.geom;
      if (g.type !== "line" || Math.abs(dot(g.d, out)) > 1e-6 || Math.abs(dot(g.d, tangentOut(an, other, v))) > 1e-6)
        refuse("a rolled corner whose edge is not a line square to both rounds");
      const r = rolled.get(v) ?? { v, edges: [] };
      if (!r.edges.includes(e)) r.edges.push(e);
      rolled.set(v, r);
      return { tangent: true };
    }
  }
  // The faces it ends on: two of one plane (a join's coplanar ends: the kernel keeps them two faces) are one plane.
  const third = an.vertFaces[v]!.filter((f) => f !== e.fa && f !== e.fb);
  const onePlane = third.every((f) => {
    const a = an.faces[f]!.surf, b = an.faces[third[0]!]!.surf;
    return a.type === "plane" && b.type === "plane" && a.exact && b.exact && Math.abs(Math.abs(dot(a.n!, b.n!)) - 1) < 1e-9 && Math.abs(a.d! * Math.sign(dot(a.n!, b.n!)) - b.d!) < 1e-4;
  });
  if (!third.length || (third.length > 1 && !onePlane)) refuse("a round ends where more than three faces meet");
  const f3 = third[0]!, s3 = an.faces[f3]!.surf;
  if (others.some((x) => !third.includes(x.fa) && !third.includes(x.fb))) refuse("a round meets another at a corner it does not share");
  if (others.length === 2) {
    const c = corners.get(v) ?? { v, edges: [] };
    if (!c.edges.includes(e)) c.edges.push(e);
    corners.set(v, c);
  } else if (others.length > 2) refuse("more than three rounds meet at a corner");
  // The third face's outward normal at the point: a triangle of it there.
  const n3 = an.n(an.faces[f3]!.tris.find((t) => [0, 1, 2].some((k) => an.tri[t * 3 + k] === v))!);
  if (Math.abs(dot(n3, out)) < 0.2) refuse("a round ends on a face nearly along it");
  const V = an.p(v);
  // `plane` faces the edge's inside; past the third face lies the void where its outward normal faces away from it.
  const s = -Math.sign(dot(n3, out));
  if (s3.exact && s3.type === "cylinder" && others.length === 0) {
    const w = sub(V, s3.p!);
    return { cylinder: s3, voidBeyond: s < 0, boss: dot(n3, sub(w, scale(s3.a!, dot(w, s3.a!)))) > 0 };
  }
  if (s3.type !== "plane" || !s3.exact) refuse("a round ends on a face that is not a plane or a cylinder");
  return { plane: scale(n3, s), offset: s * dot(n3, V), voidBeyond: s < 0, face: s3 };
}

/**
 * The section of a fillet at a line where a plane meets a cylinder along its axis, in the plane square to the line
 * (the edge at the origin): the plane through the origin with outward normal `nA`, the circle about `o` of radius `R`
 * with outward normal `nB` at the origin. The ball of radius `r` touches both: its centre is `r` off the line and
 * `R ± r` from `o`, on the material's side for a convex edge and the void's for a concave one. The section is the corner
 * it leaves: along the plane to its contact, round the ball to the circle, and along the circle back to the edge,
 * padded away from the corner.
 */
function lineCircleSection(nA: P2, o: P2, R: number, nB: P2, convex: boolean, r: number, sagitta: number): Section {
  const s = convex ? -1 : 1;
  const u: P2 = [-nA[1], nA[0]];
  const rE = unit2([-o[0], -o[1]]);
  const outward = Math.sign(dot2(nB, rE)) || 1;
  const k = Math.sign(s * outward) || 1;
  const rho = R + k * r;
  if (rho <= 0) refuse("a fillet larger than its cylinder");
  // The centre on the line offset by r: q(t) = s r nA + t u, |q − o| = ρ.
  const w: P2 = [s * r * nA[0] - o[0], s * r * nA[1] - o[1]];
  const bq = dot2(u, w), cq = dot2(w, w) - rho * rho, disc = bq * bq - cq;
  if (disc < 0) refuse("a fillet that does not reach both faces");
  const at = (t: number): P2 => [s * r * nA[0] + t * u[0], s * r * nA[1] + t * u[1]];
  const centre = [-bq + Math.sqrt(disc), -bq - Math.sqrt(disc)].map(at).reduce((a, b) => (Math.hypot(a[0], a[1]) <= Math.hypot(b[0], b[1]) ? a : b));
  const t1: P2 = [centre[0] - nA[0] * dot2(nA, centre), centre[1] - nA[1] * dot2(nA, centre)];
  const toC = unit2([centre[0] - o[0], centre[1] - o[1]]);
  const t2: P2 = [o[0] + R * toC[0], o[1] + R * toC[1]];
  const ang = (p: P2, c: P2) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  // The ball's arc from t2 to t1 that faces the edge: the short way.
  const a2 = ang(t2, centre);
  let sweep = ang(t1, centre) - a2;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - sagitta / r)))));
  const ball: P2[] = [];
  for (let i = 1; i < steps; i++) ball.push([centre[0] + r * Math.cos(a2 + (sweep * i) / steps), centre[1] + r * Math.sin(a2 + (sweep * i) / steps)]);
  // Away from the corner: out of the material for a cutter, into it for a filler.
  const away = convex ? 1 : -1;
  const nAt = (p: P2): P2 => {
    const d = unit2([p[0] - o[0], p[1] - o[1]]);
    return [d[0] * outward, d[1] * outward];
  };
  // Along the circle from the edge to t2, PAD off it, fine enough that no chord dips back to the circle.
  const aE = ang([0, 0], o);
  let turn = ang(t2, o) - aE;
  while (turn > Math.PI) turn -= 2 * Math.PI;
  while (turn < -Math.PI) turn += 2 * Math.PI;
  const off = R + away * outward * PAD;
  const n = Math.max(2, Math.ceil(Math.abs(turn) / (2 * Math.acos(Math.max(0, 1 - PAD / 4 / Math.max(off, PAD))))));
  const rim: P2[] = [];
  for (let i = 0; i <= n; i++) rim.push([o[0] + off * Math.cos(aE + (turn * i) / n), o[1] + off * Math.sin(aE + (turn * i) / n)]);
  const corner: P2 = add2(rim[0]!, nA, away * PAD);
  const pts: P2[] = [t1, add2(t1, nA, away * PAD), corner, ...rim, add2(t2, nAt(t2), away * PAD), t2, ...ball];
  const round = pts.map((_, i) => i >= pts.length - ball.length - 1);
  return { pts, round, convex, t1, t2, centre, reach: Math.hypot(t1[0], t1[1]) + Math.hypot(t2[0], t2[1]) + 2 * PAD };
}

/** The cutter (convex) or filler (concave) of one chosen edge, tagged as the round's faces. */
/** A chosen edge's cutter or filler, with its section's points at each end (a rolled corner turns them). */
interface Tool {
  solid: ManifoldSolid;
  convex: boolean;
  /** Its section run on past each end along the edge's line by `x`: what the kernel extends at a rolled corner. */
  beyond: [(x: number) => ManifoldSolid, (x: number) => ManifoldSolid] | null;
}

function edgeTool(kit: RoundKit, an: Analysis, e: Edge, round: { fillet: number } | { chamfer: number }, feature: string, chosen: readonly Edge[], corners: Map<number, Corner>, rolled: Map<number, Rolled>): Tool {
  const g = e.geom;
  const sag = 0.005;
  const roundSurf = (s: Surface) => kit.table.add(s);
  const padId = kit.table.add({ type: "other", exact: false, feature });
  /**
   * A cut end's cap: where it stops on the third face (nothing beyond to pad into), it lies on that face, and is that
   * face where the body keeps it; else it lies in the void or in the material, and is no face.
   */
  const capOf = (end: End, convex: boolean): number => ("plane" in end && !(convex && end.voidBeyond) ? kit.table.add({ ...end.face }) : padId);
  if (g.type === "line") {
    const sA = an.faces[e.fa]!.surf, sB = an.faces[e.fb]!.surf;
    const planes = sA.type === "plane" && sA.exact && sB.type === "plane" && sB.exact;
    const cylFace = planes ? -1 : sA.type === "plane" && sA.exact && sB.type === "cylinder" && sB.exact ? e.fb : sB.type === "plane" && sB.exact && sA.type === "cylinder" && sA.exact ? e.fa : -1;
    if (!planes && cylFace < 0) refuse("a line edge that is not between two planes or a plane and a cylinder");
    if (cylFace >= 0 && !("fillet" in round)) refuse("a chamfer where a plane meets a cylinder");
    const nA = an.n(e.ta), nB = an.n(e.tb);
    const inFace = an.inFace(e);
    // Square to the edge's line itself (the facet's own edge runs along it within the floats).
    const eA = unit(sub(inFace.a, scale(g.d, dot(inFace.a, g.d)))), eB = unit(sub(inFace.b, scale(g.d, dot(inFace.b, g.d))));
    const by = cross(g.d, eA);
    const to2 = (x: V3): P2 => [dot(x, eA), dot(x, by)];
    let sec: Section;
    if (planes) sec = section([0, 0], to2(eA), to2(eB), to2(nA), to2(nB), round, sag);
    else {
      // The plane's normal from its triangle; the cylinder's at the edge from its axis, outward as its triangle faces.
      const cyl = an.faces[cylFace]!.surf, planeT = cylFace === e.fb ? e.ta : e.tb, cylT = cylFace === e.fb ? e.tb : e.ta;
      const w = sub(g.p0, cyl.p!), radial = unit(sub(w, scale(cyl.a!, dot(w, cyl.a!))));
      const nCyl = scale(radial, Math.sign(dot(an.n(cylT), radial)) || 1);
      sec = lineCircleSection(unit2(to2(an.n(planeT))), to2(scale(radial, -cyl.r!)), cyl.r!, unit2(to2(nCyl)), an.convex(e), (round as { fillet: number }).fillet, sag);
      // `t1` lies on the plane, `t2` on the cylinder: in the order of the edge's faces for the contact check below.
      if (cylFace === e.fa) sec = { ...sec, t1: sec.t2, t2: sec.t1 };
    }
    const L = len(sub(g.p1, g.p0));
    // The contact lines lie on their faces along the edge.
    const tol = (f: number) => (an.faces[f]!.surf.type === "plane" ? ON_PLANE : ON_CURVE);
    // A piece a window's clip cut is checked away from the clip, where its faces are whole.
    for (const t of an.clipped(e) ? [0.5] : [0.02, 0.5, 0.98]) {
      const E3 = add(g.p0, scale(g.d, t * L));
      const at = (q: P2) => add(E3, add(scale(eA, q[0]), scale(by, q[1])));
      if (an.distanceToFace(e.fa, at(sec.t1)) > tol(e.fa) || an.distanceToFace(e.fb, at(sec.t2)) > tol(e.fb)) refuse("a round's contact line runs off its face");
    }
    const ends = [endOf(an, e, e.verts[0]!, chosen, corners, rolled), endOf(an, e, e.verts[e.verts.length - 1]!, chosen, corners, rolled)];
    const ballAxis = sec.centre ? add(g.p0, add(scale(eA, sec.centre[0]), scale(by, sec.centre[1]))) : null;
    const rId = "fillet" in round ? roundSurf({ type: "cylinder", exact: true, p: ballAxis!, a: g.d, r: round.fillet, feature }) : -1;
    const sideId = sec.round.map((r) => (r ? ("fillet" in round ? rId : -2) : padId));
    // A chamfer's face is one plane: its id from the section's contact side.
    if ("chamfer" in round) {
      const T1 = add(g.p0, add(scale(eA, sec.t1[0]), scale(by, sec.t1[1]))), T2 = add(g.p0, add(scale(eA, sec.t2[0]), scale(by, sec.t2[1])));
      const n = unit(cross(sub(T2, T1), g.d));
      const id = roundSurf({ type: "plane", exact: true, n, d: dot(n, T1), feature });
      sideId.forEach((x, i) => x === -2 && (sideId[i] = id));
    }
    // Each section point's place along the edge where its end stops: square at a tangent end, on a plane's, and past a
    // cylinder by the section's reach (that cylinder's solid stops it below).
    const along = (q: P2, end: 0 | 1): number => {
      const x = add(g.p0, add(scale(eA, q[0]), scale(by, q[1])));
      const which = ends[end]!;
      if ("tangent" in which) return end === 0 ? 0 : L;
      if ("cylinder" in which) return end === 0 ? -(4 * sec.reach + 1) : L + 4 * sec.reach + 1;
      // The kept side is plane·y ≥ offset; a cutter whose void lies beyond reaches PAD past it.
      const pad = sec.convex && which.voidBeyond ? PAD : 0;
      return (which.offset - pad - dot(which.plane, x)) / dot(which.plane, g.d);
    };
    const ring = (j: 0 | 1) => sec.pts.map((q) => add(g.p0, add(add(scale(eA, q[0]), scale(by, q[1])), scale(g.d, along(q, j)))));
    const rings: [V3[], V3[]] = [ring(0), ring(1)];
    let solid = swept(kit, sec.pts, 2, (i, j) => rings[j as 0 | 1][i]!, false, sideId, [capOf(ends[0]!, sec.convex), capOf(ends[1]!, sec.convex)]);
    for (const which of ends) if ("cylinder" in which) solid = endOnCylinder(kit, solid, which, sec.convex, add(g.p0, scale(g.d, L / 2)), L + 8 * sec.reach + 4);
    const beyond = (j: 0 | 1) => (x: number) => swept(kit, sec.pts, 2, (i, k) => add(rings[j][i]!, scale(g.d, k * x * (j === 0 ? -1 : 1))), false, sideId, [padId, padId]);
    return { solid, convex: sec.convex, beyond: [beyond(0), beyond(1)] };
  }
  if (g.type === "circle" || g.type === "arc") {
    if (g.plane < 0) refuse("a circle that is not between a plane and a cylinder");
    // In the half-plane through the axis: ρ from the axis, z along it, the edge at (r, 0).
    const planeT = g.plane === e.fa ? e.ta : e.tb, cylT = g.plane === e.fa ? e.tb : e.ta;
    const radialAt = (q: V3) => {
      const w = sub(q, g.c);
      return unit(sub(w, scale(g.a, dot(w, g.a))));
    };
    const inFace = an.inFace(e);
    const radial = radialAt(inFace.at);
    const [inPlane, inCyl] = g.plane === e.fa ? [inFace.a, inFace.b] : [inFace.b, inFace.a];
    const ePlane: P2 = [Math.sign(dot(inPlane, radial)) || 1, 0];
    const eCyl: P2 = [0, Math.sign(dot(inCyl, g.a)) || 1];
    const nPlane: P2 = [0, Math.sign(dot(an.n(planeT), g.a))];
    const nCyl: P2 = [Math.sign(dot(an.n(cylT), radial)) || 1, 0];
    const planeFirst = g.plane === e.fa;
    const sec = planeFirst ? section([g.r, 0], ePlane, eCyl, nPlane, nCyl, round, sag) : section([g.r, 0], eCyl, ePlane, nCyl, nPlane, round, sag);
    if (sec.pts.some((p) => p[0] < 1e-6)) refuse("a round's section crosses its circle's axis");
    const point = (q: P2, theta: number) => add(g.c, add(scale(add(scale(g.u, Math.cos(theta)), scale(g.v, Math.sin(theta))), q[0]), scale(g.a, q[1])));
    const [tP, tC] = planeFirst ? [sec.t1, sec.t2] : [sec.t2, sec.t1];
    for (const f of g.type === "circle" ? [0, 0.25, 0.5, 0.75] : an.clipped(e) ? [0.5] : [0.02, 0.5, 0.98]) {
      const theta = f * g.sweep;
      if (an.distanceToFace(g.plane, point(tP, theta)) > ON_PLANE || an.distanceToFace(g.cyl, point(tC, theta)) > ON_CURVE) refuse("a round's contact line runs off its face");
    }
    const rId = kit.table.add(
      "fillet" in round
        ? { type: "torus", exact: true, p: g.c, a: g.a, feature }
        : (() => {
            // A chamfer of a circle is a cone, or a plane where its section's face is square to the axis.
            const dz = tP[1] - tC[1], dr = tP[0] - tC[0];
            return Math.abs(dr) < 1e-9 ? { type: "cylinder" as const, exact: true, p: g.c, a: g.a, r: tP[0], feature } : Math.abs(dz) < 1e-9 ? { type: "plane" as const, exact: true, n: g.a, d: dot(g.a, g.c) + tP[1], feature } : { type: "cone" as const, exact: true, p: g.c, a: g.a, feature };
          })(),
    );
    const sideId = sec.round.map((r) => (r ? rId : padId));
    // The cutter turns through the edge's own points: its contact ring lies on the cylinder's facets, not across them
    // (a ring of its own would leave the facets' slivers standing).
    const angles = e.verts.map((v) => {
      const w = sub(an.p(v), g.c);
      const x = Math.atan2(dot(w, g.v), dot(w, g.u));
      return x < -1e-9 ? x + 2 * Math.PI : Math.max(0, x);
    });
    if (angles.some((x, i) => i > 0 && x <= angles[i - 1]!)) refuse("a circle's points do not run round it in order");
    if (g.type === "circle") {
      const solid = swept(kit, sec.pts, angles.length, (i, j) => point(sec.pts[i]!, angles[j]!), true, sideId, [padId, padId]);
      return { solid, convex: sec.convex, beyond: null };
    }
    angles[angles.length - 1] = g.sweep;
    // An arc: its ends square at a tangent end, else each section point's circle stopped on the third face's plane.
    const ends = [endOf(an, e, e.verts[0]!, chosen, corners, rolled), endOf(an, e, e.verts[e.verts.length - 1]!, chosen, corners, rolled)] as const;
    if (ends.some((x) => "cylinder" in x)) refuse("an arc's round that ends on a cylinder");
    const endAngle = (q: P2, end: 0 | 1): number => {
      const nominal = end === 0 ? 0 : g.sweep;
      const which = ends[end];
      if (!("plane" in which)) return nominal;
      const target = which.offset - (sec.convex && which.voidBeyond ? PAD : 0);
      // plane · point(q, θ) = A cos θ + B sin θ + C.
      const A = q[0] * dot(which.plane, g.u), B = q[0] * dot(which.plane, g.v), C = dot(which.plane, add(g.c, scale(g.a, q[1])));
      const R = Math.hypot(A, B), D = target - C;
      if (R < 1e-9 || Math.abs(D) > R) refuse("an arc's round does not reach the face it ends on");
      const phi = Math.atan2(B, A), half = Math.acos(D / R);
      const near = (x: number) => x - 2 * Math.PI * Math.round((x - nominal) / (2 * Math.PI));
      const roots = [near(phi + half), near(phi - half)];
      return Math.abs(roots[0]! - nominal) < Math.abs(roots[1]! - nominal) ? roots[0]! : roots[1]!;
    };
    const from = sec.pts.map((q) => endAngle(q, 0)), to = sec.pts.map((q) => endAngle(q, 1));
    const widest = Math.max(...sec.pts.map((_, i) => to[i]! - from[i]!));
    if (sec.pts.some((_, i) => to[i]! - from[i]! <= 0) || widest >= 2 * Math.PI - 1e-6) refuse("an arc's round reaches round its circle");
    // Between its ends each point turns through the edge's own points, kept inside its own ends.
    const n = angles.length;
    const at = (i: number, j: number) => point(sec.pts[i]!, j === 0 ? from[i]! : j === n - 1 ? to[i]! : Math.min(to[i]!, Math.max(from[i]!, angles[j]!)));
    const solid = swept(kit, sec.pts, n, at, false, sideId, [capOf(ends[0], sec.convex), capOf(ends[1], sec.convex)]);
    return { solid, convex: sec.convex, beyond: null };
  }
  return refuse("an edge that is not a line between planes or a circle between a plane and a cylinder");
}

/**
 * A cutter or filler `tool` that ran past its end into the cylinder `end.cylinder`, stopped on it: what of it lies in
 * the material beyond (inside a boss, or outside a bore) is taken off. A cutter with the void beyond keeps its reach (it
 * cuts the void). `centre`, `span`: a point of the tool's edge and a length past the tool, for the cylinder's solid.
 */
function endOnCylinder(kit: RoundKit, tool: ManifoldSolid, end: { cylinder: Surface; voidBeyond: boolean; boss: boolean }, convex: boolean, centre: V3, span: number): ManifoldSolid {
  if (end.voidBeyond && convex) return tool;
  const c = end.cylinder, a = unit(c.a!), w = sub(centre, c.p!);
  const raw = kit.wasm.Manifold.cylinder(2 * span, c.r!, c.r!, kit.segmentsFor(c.r!), false);
  const placed = raw.transform(frameOn(a, add(c.p!, scale(a, dot(w, a) - span))));
  raw.delete();
  try {
    // A filler with the void beyond stops on the cylinder too: it keeps to the side of the material it fills.
    const inside = end.voidBeyond ? end.boss : !end.boss;
    return inside ? tool.intersect(placed) : tool.subtract(placed);
  } finally {
    placed.delete();
    tool.delete();
  }
}

/** A column-major 4 × 4 that takes +z to unit `d` and the origin to `at`. */
function frameOn(d: V3, at: V3): number[] {
  const helper = Math.abs(d[2]!) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit(cross(helper, d));
  const v = cross(d, u);
  return [u[0]!, u[1]!, u[2]!, 0, v[0]!, v[1]!, v[2]!, 0, d[0]!, d[1]!, d[2]!, 0, at[0]!, at[1]!, at[2]!, 1];
}

/**
 * What three chamfers of distance `d` leave at a corner of three square planes: the facet through the point on each
 * face where its two chamfers' contact lines cross (`d` along each of its two edges from the corner), with everything
 * beyond it cut off. `into`: each corner edge's sense from the corner into the edge.
 */
function chamferCorner(kit: RoundKit, V: V3, ns: V3[], into: V3[], d: number): ManifoldSolid {
  const crossings = ([[0, 1], [1, 2], [0, 2]] as const).map(([i, j]) => add(V, scale(add(into[i]!, into[j]!), d)));
  return kit.wasm.Manifold.hull([add(V, scale(add(add(ns[0]!, ns[1]!), ns[2]!), 2 * d + PAD)), ...crossings]);
}

/** The corner a ball of radius `r` leaves where three planes meet (their outward normals `ns`), at point `V`. */
function sphereCorner(kit: RoundKit, V: V3, ns: V3[], r: number, feature: string): ManifoldSolid {
  const M = kit.wasm.Manifold;
  // The ball's centre: r inside each plane.
  const solve = (rhs: number[]): V3 => {
    const [a, b, c] = ns as [V3, V3, V3];
    const det = dot(a, cross(b, c));
    if (Math.abs(det) < 1e-6) refuse("a corner whose planes do not meet in a point");
    return scale(add(add(scale(cross(b, c), rhs[0]!), scale(cross(c, a), rhs[1]!)), scale(cross(a, b), rhs[2]!)), 1 / det);
  };
  const c = add(V, solve([-r, -r, -r]));
  const hi = r + PAD;
  const pts: V3[] = [];
  for (let i = 0; i < 8; i++) pts.push(add(c, solve([i & 1 ? hi : 0, i & 2 ? hi : 0, i & 4 ? hi : 0])));
  const block = M.hull(pts);
  const ball = tagSolid(kit, M.sphere(r, kit.segmentsFor(r)), sphereOf([0, 0, 0], r, feature));
  const placed = ball.translate(c);
  ball.delete();
  try {
    return block.subtract(placed);
  } finally {
    block.delete();
    placed.delete();
  }
}

/** The body `solid` with fillet or chamfer `f` made again on it; `solid` is kept. */
export function roundOn(kit: RoundKit, solid: ManifoldSolid, f: Feature, alone: boolean, windowed = false, beyond: (() => OutsideEdges) | null = null): ManifoldSolid {
  const g = f as unknown as { type: string; id: string; edges?: TopoTarget[]; radius?: number; radius2?: number; distance?: number; distance2?: number };
  if (g.type === "fillet" && g.radius2 !== undefined && Math.abs(g.radius2 - g.radius!) > 1e-9) refuse("a variable fillet");
  if (g.type === "chamfer" && g.distance2 !== undefined && g.distance2 !== g.distance) refuse("a chamfer of two distances");
  const size = g.type === "fillet" ? g.radius! : g.distance!;
  if (!(size > 0)) refuse("a round of no size");
  const round = g.type === "fillet" ? { fillet: size } : { chamfer: size };
  const an = analysisOf(kit, solid);
  const chosen = selectedEdges(an, g.edges ?? [], alone, windowed, beyond);
  if (!chosen.length) return solid.translate([0, 0, 0]);
  const kept = keptRounds(kit).cutters;
  const key = cutterKey(an, g.type, size, g.id, chosen);
  const was = kept.get(key);
  if (was) {
    kept.delete(key);
    kept.set(key, was);
    let out = solid.translate([0, 0, 0]);
    for (const [tool, op] of [[was.cut, "subtract"], [was.fill, "add"]] as const) {
      if (!tool) continue;
      const next = op === "subtract" ? out.subtract(tool) : out.add(tool);
      out.delete();
      out = next;
    }
    return out;
  }
  const corners = new Map<number, Corner>();
  const rolled = new Map<number, Rolled>();
  const tools = new Map<Edge, Tool>();
  const cut: ManifoldSolid[] = [], fill: ManifoldSolid[] = [];
  const M = kit.wasm.Manifold;
  try {
    for (const e of chosen) {
      const t = edgeTool(kit, an, e, round, g.id, chosen, corners, rolled);
      tools.set(e, t);
      (t.convex ? cut : fill).push(t.solid);
    }
    for (const r of rolled.values()) {
      // The kernel runs both rounds on past the corner, each square to its own edge, and keeps what both make: the
      // two meet in a mitre over the corner (a block's foot: two fillers; an L's inner corner: two cutters).
      if (r.edges.length !== 2) refuse("a rolled corner of one round");
      const reach = (e: Edge) => tools.get(e)!.beyond?.[e.verts[0] === r.v ? 0 : 1] ?? refuse("a rolled corner of a round that is not along a line");
      const x = 2 * size + 4 * PAD;
      const one = reach(r.edges[0]!)(x), two = reach(r.edges[1]!)(x);
      try {
        (an.convex(r.edges[0]!) ? cut : fill).push(one.intersect(two));
      } finally {
        one.delete();
        two.delete();
      }
    }
    for (const c of corners.values()) {
      if (c.edges.length !== 3) continue;
      if (c.edges.some((e) => !an.convex(e))) refuse("three rounds at a corner that is not convex");
      const ns = an.vertFaces[c.v]!.map((fi) => an.n(an.faces[fi]!.tris.find((t) => [0, 1, 2].some((k) => an.tri[t * 3 + k] === c.v))!));
      if (ns.length !== 3 || c.edges.some((e) => e.geom.type !== "line")) refuse("a corner of three rounds that is not three planes");
      if ("fillet" in round) cut.push(sphereCorner(kit, an.p(c.v), ns, size, g.id));
      else {
        // Three chamfers' cutters meet in a point; the kernel cuts the corner by the facet through their contact lines'
        // crossings (the point alone was 0.30 mm off a broken block's corners). Square corners only.
        if (ns.some((x, i) => ns.some((y, j) => i < j && Math.abs(dot(x, y)) > 1e-6))) refuse("three chamfers at a corner that is not square");
        cut.push(chamferCorner(kit, an.p(c.v), ns, c.edges.map((e) => scale(tangentOut(an, e, c.v), -1)), size));
      }
    }
    let out = solid.translate([0, 0, 0]);
    const joinedCut = cut.length ? M.union(cut) : null, joinedFill = fill.length ? M.union(fill) : null;
    if (joinedCut) {
      const next = out.subtract(joinedCut);
      out.delete();
      out = next;
    }
    if (joinedFill) {
      const next = out.add(joinedFill);
      out.delete();
      out = next;
    }
    kept.set(key, { cut: joinedCut, fill: joinedFill });
    while (kept.size > KEPT_ROUNDS) {
      const [k, v] = kept.entries().next().value!;
      v.cut?.delete();
      v.fill?.delete();
      kept.delete(k);
    }
    return out;
  } finally {
    for (const s of [...cut, ...fill]) s.delete();
  }
}

/**
 * The body `solid` hollowed by shell `f`: every face moved inward by the thickness (a plane along its normal, a
 * cylinder's or a sphere's radius less the thickness) and each opened face outward past the body, each point where its
 * faces' moved surfaces meet, and that solid taken away. Where two closed planes meet in a concave edge the kernel turns
 * the wall round the edge by an arc of radius t: the inner solid takes back the corner between the moved planes that is
 * t or more from the edge. Another face, a concave edge of a curved face, a point whose moved surfaces do not meet in
 * it, or an inner solid that turns a triangle over waits.
 */
export function shellOn(kit: RoundKit, solid: ManifoldSolid, f: Feature, alone: boolean): ManifoldSolid {
  const g = f as unknown as { id: string; faces: TopoTarget[]; thickness: number; outward?: boolean };
  if (g.outward) refuse("an outward shell");
  const t = g.thickness;
  if (!(t > 0)) refuse("a shell of no thickness");
  const an = new Analysis(solid.getMesh() as Indexed, kit);
  const open = new Set(selectedFaces(an, g.faces, alone));
  for (const face of an.faces) if (!face.surf.exact || !["plane", "cylinder", "sphere"].includes(face.surf.type)) refuse("a shell of a face that is not a plane, a cylinder or a sphere");
  // Each face's outward normal at a point: a plane's own, a cylinder's or a sphere's from its axis or centre, outward as
  // its triangles face.
  const sense = an.faces.map((face) => {
    const tri = face.tris[0]!, c = [0, 1, 2].map((k) => an.p(an.tri[tri * 3 + k]!)).reduce((a, b) => add(a, scale(b, 1 / 3)), [0, 0, 0]);
    return face.surf.type === "plane" ? 1 : Math.sign(dot(an.n(tri), radialOf(face.surf, c))) || 1;
  });
  const normalAt = (fi: number, p: V3): V3 => (an.faces[fi]!.surf.type === "plane" ? an.n(an.faces[fi]!.tris[0]!) : scale(radialOf(an.faces[fi]!.surf, p), sense[fi]!));
  an.faces.forEach((face, fi) => {
    if (face.surf.type !== "plane" && !open.has(fi) && sense[fi]! > 0 && face.surf.r! <= t) refuse("a shell thicker than a boss's radius");
  });
  const out = 2 * t + 1;
  const offsetOf = (fi: number) => (open.has(fi) ? out : -t);
  const verts = new Float32Array(an.nV * 3);
  for (let v = 0; v < an.nV; v++) {
    const p = an.p(v);
    // The surfaces through the point, each moved; its normals there, each once.
    const rows: V3[] = [], rhs: number[] = [];
    for (const fi of an.vertFaces[v]!) {
      const n = normalAt(fi, p);
      const k = rows.findIndex((r) => dot(r, n) > 1 - 1e-9);
      if (k >= 0) {
        if (Math.abs(rhs[k]! - offsetOf(fi)) > 1e-9) refuse("two faces of one normal at a point, moved apart");
        continue;
      }
      rows.push(n), rhs.push(offsetOf(fi));
    }
    if (rows.length > 3) refuse("a point where more than three faces meet");
    let delta: V3;
    if (rows.length === 1) delta = scale(rows[0]!, rhs[0]!);
    else if (rows.length === 2) {
      const [a, b] = rows as [V3, V3];
      const ab = dot(a, b), det = 1 - ab * ab;
      if (det < 1e-9) refuse("two faces at a point along one plane");
      delta = add(scale(a, (rhs[0]! - ab * rhs[1]!) / det), scale(b, (rhs[1]! - ab * rhs[0]!) / det));
    } else {
      const [a, b, c] = rows as [V3, V3, V3];
      const det = dot(a, cross(b, c));
      if (Math.abs(det) < 1e-6) refuse("three faces at a point that do not meet in one");
      delta = scale(add(add(scale(cross(b, c), rhs[0]!), scale(cross(c, a), rhs[1]!)), scale(cross(a, b), rhs[2]!)), 1 / det);
    }
    const q = add(p, delta);
    // The point is on each moved surface, not only on its tangent plane (a cylinder met at a slant would not be).
    for (const fi of an.vertFaces[v]!) if (movedDistance(an.faces[fi]!.surf, sense[fi]!, offsetOf(fi), q, an.p(v), normalAt(fi, p)) > 1e-4) refuse("a point whose moved faces do not meet in it");
    verts.set(q, v * 3);
  }
  // A triangle the offset turns over or folds: the inner solid crosses itself.
  for (let i = 0; i < an.nT; i++) {
    const q = [0, 1, 2].map((k) => [verts[an.tri[i * 3 + k]! * 3]!, verts[an.tri[i * 3 + k]! * 3 + 1]!, verts[an.tri[i * 3 + k]! * 3 + 2]!]);
    const n = cross(sub(q[1]!, q[0]!), sub(q[2]!, q[0]!));
    if (dot(n, an.n(i)) <= 1e-12) refuse("the shell's inner solid crosses itself");
  }
  const ids = new Uint32Array(an.nT);
  const surfOf = new Map<number, number>();
  for (let i = 0; i < an.nT; i++) {
    const fi = an.faceOf[i]!, s = an.faces[fi]!.surf;
    let id = surfOf.get(fi);
    if (id === undefined) {
      const q = [verts[an.tri[i * 3]! * 3]!, verts[an.tri[i * 3]! * 3 + 1]!, verts[an.tri[i * 3]! * 3 + 2]!];
      const moved: Surface = s.type === "plane" ? { type: "plane", exact: true, n: an.n(i), d: dot(an.n(i), q), feature: g.id } : { ...s, r: s.r! + sense[fi]! * offsetOf(fi), feature: g.id };
      surfOf.set(fi, (id = kit.table.add(moved)));
    }
    ids[i] = id;
  }
  let inner = taggedMesh(kit, verts, new Uint32Array(an.tri), ids);
  try {
    if (inner.isEmpty() || inner.status() !== "NoError") refuse("the shell's inner solid is not a solid");
    const corners: ManifoldSolid[] = [];
    try {
      for (const e of an.edges) if (!an.convex(e)) corners.push(concaveCorner(kit, an, e, t, out, open, g.id));
    } catch (err) {
      for (const c of corners) c.delete();
      throw err;
    }
    if (corners.length) {
      const all = kit.wasm.Manifold.union(corners);
      for (const c of corners) c.delete();
      const next = inner.add(all);
      all.delete();
      inner.delete();
      inner = next;
    }
    const result = solid.subtract(inner);
    // The inner solid lies inside the body but where it opens: the wall is t thick, so the shell keeps about the
    // closed faces' area times t. Far from that, the offset crossed itself somewhere the triangles did not show.
    const closedArea = an.faces.reduce((s, x, i) => s + (open.has(i) ? 0 : x.area), 0);
    const v = result.volume();
    if (!(v > 0.5 * closedArea * t && v < 1.5 * closedArea * t)) {
      result.delete();
      refuse("the shell's wall is not its thickness");
    }
    return result;
  } finally {
    inner.delete();
  }
}

/** The outward unit direction of a cylinder or a sphere at `p` (a plane has none of its own). */
function radialOf(s: Surface, p: V3): V3 {
  const w = sub(p, s.p!);
  return unit(s.type === "sphere" ? w : sub(w, scale(s.a!, dot(w, s.a!))));
}

/** How far `q` is from surface `s` moved by `by` along its outward normal (`sense`: +1 outward away from the axis). */
function movedDistance(s: Surface, sense: number, by: number, q: V3, p: V3, n: V3): number {
  if (s.type === "plane") return Math.abs(dot(n, sub(q, p)) - by);
  const w = sub(q, s.p!);
  const rho = s.type === "sphere" ? len(w) : len(sub(w, scale(s.a!, dot(w, s.a!))));
  return Math.abs(rho - (s.r! + sense * by));
}

/**
 * The corner the inner solid takes back at a concave edge `e` between two closed planes: between the edge and the two
 * planes moved in by `t` (where the moved planes' meeting left it square), what is t or more from the edge. It runs the
 * edge's length, each end on the third face there moved as that face is (in by `t`, or out past an opened one).
 */
function concaveCorner(kit: RoundKit, an: Analysis, e: Edge, t: number, out: number, open: ReadonlySet<number>, feature: string): ManifoldSolid {
  const g = e.geom;
  if (g.type !== "line" || an.faces[e.fa]!.surf.type !== "plane" || an.faces[e.fb]!.surf.type !== "plane") refuse("a shell's concave edge that is not a line between planes");
  if (open.has(e.fa) || open.has(e.fb)) refuse("an opened face meets the body in a concave edge");
  const { p0, p1, d } = g as { p0: V3; p1: V3; d: V3 };
  const n1 = an.n(e.ta), n2 = an.n(e.tb);
  // The section's corners: (n1·y, n2·y) at (0, 0), (−t, 0), (−t, −t), (0, −t), each square to the edge.
  const a11 = dot(n1, n1), a12 = dot(n1, n2), a22 = dot(n2, n2), det = a11 * a22 - a12 * a12;
  if (det < 1e-9) refuse("a concave edge whose planes are one");
  const corner = (c1: number, c2: number) => add(scale(n1, (c1 * a22 - c2 * a12) / det), scale(n2, (c2 * a11 - c1 * a12) / det));
  const x = unit(n1), y = cross(d, x);
  const sec = [corner(0, 0), corner(-t, 0), corner(-t, -t), corner(0, -t)].map((q): P2 => [dot(q, x), dot(q, y)]);
  // Each end on the third face there, moved as the shell moves it.
  const L = len(sub(p1, p0));
  const endAt = (vi: number) => (q: V3): number => {
    const third = an.vertFaces[vi]!.filter((fi) => fi !== e.fa && fi !== e.fb);
    if (third.length !== 1 || an.faces[third[0]!]!.surf.type !== "plane") refuse("a shell's concave edge that ends where more than three planes meet");
    const n3 = an.n(an.faces[third[0]!]!.tris[0]!);
    const level = dot(n3, an.p(vi)) + (open.has(third[0]!) ? out : -t);
    const k = dot(n3, d);
    if (Math.abs(k) < 0.2) refuse("a shell's concave edge that ends on a face nearly along it");
    return (level - dot(n3, q)) / k;
  };
  const ends = [endAt(e.verts[0]!), endAt(e.verts[e.verts.length - 1]!)];
  const place = (q: P2) => add(p0, add(scale(x, q[0]), scale(y, q[1])));
  const id = kit.table.add({ type: "other", exact: false, feature });
  const prism = swept(kit, sec, 2, (i, j) => {
    const q = place(sec[i]!);
    return add(q, scale(d, ends[j]!(q)));
  }, false, sec.map(() => id), [id, id]);
  // Less the edge's neighbourhood of radius t: the arc the wall turns by.
  const span = L + 4 * (t + out) + 2;
  const rod = tagSolid(kit, kit.wasm.Manifold.cylinder(2 * span, t, t, kit.segmentsFor(t), false), axialOf([0, 0, 0], [0, 0, 1], "cylinder", feature));
  const placed = rod.transform(frameOn(d, add(p0, scale(d, -span + L / 2))));
  rod.delete();
  try {
    return prism.subtract(placed);
  } finally {
    prism.delete();
    placed.delete();
  }
}

/** Whether a feature is a round the mesh booleans make again (`roundOn`, `shellOn`). */
export const ROUNDS: ReadonlySet<string> = new Set(["fillet", "chamfer", "shell"]);
