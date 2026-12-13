/**
 * FACES AND EDGES CHOSEN BY WHAT THEY ARE (docs/formats.md § choosing faces and edges).
 *
 * A pick (`TopoRef`, `./topology.ts`) names one face or edge by where it was: the nearest signature wins. A selector
 * (`TopoSelector`) states a test, and every face or edge of the bodies that passes it is chosen: "every vertical
 * edge", "the edges of the top face", "the rims the hole made". This module answers a selector against the bodies as
 * they stand when the feature runs, so the choice follows the model through every rebuild with nothing captured.
 *
 * The answer is in the kernel's own order (bodies as given, then `getFaces` / `getEdges` of each), so one document
 * always chooses the same entities. A test that does not apply to the kind chosen is refused by name. A selector that
 * chooses nothing is an error of the feature, which says what it asked for.
 */
import type { OccApi, ShapeHandle, FaceHandle, EdgeHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";
import type { Id } from "@commandagi/3d-core/ids";
import type { TopoQuery, TopoRange, TopoSelector } from "@commandagi/3d-core/types";

/** The bodies immediately before a feature ran, and immediately after: what "made by" is read from. */
export interface FeatureSnapshot {
  before: ShapeHandle[];
  after: ShapeHandle[];
}

export interface SelectContext {
  occ: OccApi;
  /** The bodies the feature acts on, as they stand now. */
  bodies: ShapeHandle[];
  /** The snapshot of a feature that has run in this rebuild, or null (it has not run, or is not in the document). */
  snapshot(feature: Id): FeatureSnapshot | null;
  /** A body's faces, when the caller holds them already (its answer names faces by their handles). */
  facesOf?(body: ShapeHandle): FaceHandle[];
  /** A point of a placed body taken back to where the body was built, where its snapshots were taken. */
  unplace?(body: ShapeHandle, p: Vec3): Vec3;
}

/** Two directions are along one line within this (the sine of about 0.06°), a millimetre in a metre. */
const ALONG = 1e-3;
/** A point is on a surface within this. @unit mm */
const ON = 1e-5;

const unit = (v: Vec3, what: string): Vec3 => {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite) || V.len(v) < 1e-12)
    throw new Error(`${what} is a direction: three numbers, not all zero`);
  return V.normalize(v);
};
const parallel = (a: Vec3, b: Vec3) => V.len(V.cross(a, b)) <= ALONG;
const inRange = (value: number | undefined, r: TopoRange) =>
  value !== undefined && (r.min === undefined || value >= r.min - 1e-9) && (r.max === undefined || value <= r.max + 1e-9);

const FACE_ONLY = ["normal", "area", "at"] as const;
const EDGE_ONLY = ["parallel", "perpendicular", "length", "ofFace"] as const;
const FACE_GEOMETRY = new Set(["plane", "cylinder", "cone", "sphere", "torus", "spline", "other"]);
const EDGE_GEOMETRY = new Set(["line", "circle", "arc", "ellipse", "spline", "other"]);
const KNOWN = new Set(["normal", "parallel", "perpendicular", "axis", "geometry", "length", "radius", "area", "ofFace", "createdBy", "at", "inBox", "farthest", "any", "not"]);
const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** Refuses a query that asks an edge's question of a face or the reverse, or holds a field no test reads. */
function check(kind: "face" | "edge", q: TopoQuery, where: string): void {
  if (!q || typeof q !== "object" || Array.isArray(q)) throw new Error(`${where} is a query: an object of tests`);
  for (const k of Object.keys(q)) if (!KNOWN.has(k)) throw new Error(`${where}: "${k}" is not a test (${[...KNOWN].join(", ")})`);
  const wrong = (kind === "face" ? EDGE_ONLY : FACE_ONLY).filter((k) => (q as Record<string, unknown>)[k] !== undefined);
  if (wrong.length)
    throw new Error(
      `${where}: ${wrong.map((k) => `"${k}"`).join(", ")} ${wrong.length > 1 ? "test" : "tests"} ${kind === "face" ? "an edge" : "a face"}, and this chooses ${kind}s` +
        (kind === "edge" && (wrong as readonly string[]).includes("normal") ? " (the edges of the faces that face a direction are ofFace: { normal })" : ""),
    );
  for (const k of ["length", "radius", "area"] as const) {
    const r = q[k] as unknown;
    if (r === undefined) continue;
    const ok = !!r && typeof r === "object" && !Array.isArray(r) && Object.keys(r).every((e) => (e === "min" || e === "max") && Number.isFinite((r as Record<string, unknown>)[e]));
    if (!ok) throw new Error(`${where}: "${k}" is a range { min?, max? }${k === "area" ? " (mm²)" : " (mm)"}, not ${JSON.stringify(r)}`);
  }
  if (q.at !== undefined && !isVec(q.at)) throw new Error(`${where}: "at" is a point: three numbers`);
  if (q.inBox !== undefined && !(q.inBox && isVec(q.inBox.min) && isVec(q.inBox.max))) throw new Error(`${where}: "inBox" is { min: [x, y, z], max: [x, y, z] }`);
  if (q.geometry !== undefined && !(kind === "face" ? FACE_GEOMETRY : EDGE_GEOMETRY).has(q.geometry))
    throw new Error(`${where}: a ${kind}'s geometry is one of ${[...(kind === "face" ? FACE_GEOMETRY : EDGE_GEOMETRY)].join(", ")}, not "${q.geometry}"`);
  for (const sub of q.any ?? []) check(kind, sub, `${where}.any`);
  if (q.any !== undefined && (!Array.isArray(q.any) || q.any.length === 0)) throw new Error(`${where}.any lists at least one query`);
  if (q.not !== undefined) check(kind, q.not, `${where}.not`);
  if (q.ofFace !== undefined) check("face", q.ofFace, `${where}.ofFace`);
}

const round = (n: number) => Math.round(n * 1e5);
const edgeKey = (occ: OccApi, e: EdgeHandle) => {
  const m = occ.edgeMidpoint(e);
  return `${round(m[0])},${round(m[1])},${round(m[2])},${round(occ.edgeLength(e))}`;
};

/** One rebuild's answers about one body, computed once however many tests ask. */
class BodyView {
  private faceList: FaceHandle[] | null = null;
  private edgeList: EdgeHandle[] | null = null;
  private readonly made = new Map<Id, Set<FaceHandle>>();
  private readonly edgesOf = new Map<FaceHandle, Set<string>>();
  constructor(
    readonly ctx: SelectContext,
    readonly body: ShapeHandle,
  ) {}
  get faces(): FaceHandle[] {
    return (this.faceList ??= this.ctx.facesOf?.(this.body) ?? this.ctx.occ.getFaces(this.body));
  }
  get edges(): EdgeHandle[] {
    return (this.edgeList ??= this.ctx.occ.getEdges(this.body));
  }
  /** The keys of the edges that bound a face (an edge reached through a face is another handle of the same edge). */
  boundary(face: FaceHandle): Set<string> {
    let keys = this.edgesOf.get(face);
    if (!keys) this.edgesOf.set(face, (keys = new Set(this.ctx.occ.getEdges(face).map((e) => edgeKey(this.ctx.occ, e)))));
    return keys;
  }
  /** The faces of this body that `feature` made: on the bodies after it ran, not on the bodies before. */
  madeBy(feature: Id, where: string): Set<FaceHandle> {
    let set = this.made.get(feature);
    if (set) return set;
    const snap = this.ctx.snapshot(feature);
    if (!snap) throw new Error(`${where}: createdBy names "${feature}", which has not run before this feature (it is not a feature of the document, it failed, or it comes later)`);
    const { occ } = this.ctx;
    set = new Set();
    for (const face of this.faces) {
      const p = this.ctx.unplace?.(this.body, occ.pointOnFace(face)) ?? occ.pointOnFace(face);
      const on = (shapes: ShapeHandle[]) => shapes.some((s) => occ.distanceToBoundary(s, p) <= ON);
      if (on(snap.after) && !on(snap.before)) set.add(face);
    }
    this.made.set(feature, set);
    return set;
  }
}

/**
 * Which feature made each face of a body, by the face's index among `getFaces(body)`: the last of `features` whose
 * run put the face on the bodies (`createdBy`'s reading, `BodyView.madeBy`), or undefined where none did. A semantic
 * diff names a face across two rebuilds by it (docs/engineering.md § what changed between two versions).
 */
export function faceOrigins(ctx: SelectContext, body: ShapeHandle, features: readonly Id[]): (Id | undefined)[] {
  const view = new BodyView(ctx, body);
  const out: (Id | undefined)[] = view.faces.map(() => undefined);
  for (const feature of [...features].reverse()) {
    if (!ctx.snapshot(feature)) continue;
    const made = view.madeBy(feature, "origins");
    view.faces.forEach((face, i) => {
      if (out[i] === undefined && made.has(face)) out[i] = feature;
    });
    if (out.every((f) => f !== undefined)) break;
  }
  return out;
}

function faceRadius(occ: OccApi, face: FaceHandle): number | undefined {
  const g = occ.getFaceGeometryData(face);
  return g.type === "cylinder" || g.type === "sphere" ? g.radius : undefined;
}
function faceAxis(occ: OccApi, face: FaceHandle): Vec3 | undefined {
  const g = occ.getFaceGeometryData(face);
  return g.type === "cylinder" || g.type === "cone" || g.type === "torus" ? g.axisDirection : undefined;
}
const inBox = (p: Vec3, box: { min: Vec3; max: Vec3 }) => p.every((c, i) => c >= box.min[i]! - 1e-9 && c <= box.max[i]! + 1e-9);

function faceType(occ: OccApi, face: FaceHandle): string {
  const t = String(occ.getFaceType(face));
  return t === "bezier" ? "spline" : FACE_GEOMETRY.has(t) ? t : "other";
}
function edgeType(occ: OccApi, edge: EdgeHandle): string {
  const t = String(occ.getEdgeType(edge));
  return t === "bezier" ? "spline" : EDGE_GEOMETRY.has(t) ? t : "other";
}

const nearCache = new WeakMap<SelectContext, number>();
/** How near a face passes to a point for `at` to hold: 0.1 % of the diagonal of the bodies chosen from (1 µm at least). */
function nearTo(ctx: SelectContext): number {
  let near = nearCache.get(ctx);
  if (near === undefined) {
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const b of ctx.bodies) {
      const box = ctx.occ.getBoundingBox(b);
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i]!, box.min[i]!);
        hi[i] = Math.max(hi[i]!, box.max[i]!);
      }
    }
    near = Math.max(1e-3, 1e-3 * (ctx.bodies.length ? V.dist(lo, hi) : 0));
    nearCache.set(ctx, near);
  }
  return near;
}

function faceHolds(view: BodyView, face: FaceHandle, q: TopoQuery, where: string): boolean {
  const { occ } = view.ctx;
  if (q.geometry !== undefined && faceType(occ, face) !== q.geometry) return false;
  if (q.normal !== undefined) {
    if (faceType(occ, face) !== "plane") return false;
    const want = unit(q.normal, `${where}.normal`);
    const n = V.normalize(occ.faceNormal(face));
    if (!parallel(n, want) || V.dot(n, want) < 0) return false;
  }
  if (q.axis !== undefined) {
    const a = faceAxis(occ, face);
    if (!a || !parallel(V.normalize(a), unit(q.axis, `${where}.axis`))) return false;
  }
  if (q.radius !== undefined && !inRange(faceRadius(occ, face), q.radius)) return false;
  if (q.area !== undefined && !inRange(occ.faceArea(face), q.area)) return false;
  if (q.inBox !== undefined && !inBox(occ.faceCenter(face), q.inBox)) return false;
  if (q.at !== undefined && !(occ.distanceToBoundary(face, q.at) <= nearTo(view.ctx))) return false;
  if (q.createdBy !== undefined && !view.madeBy(q.createdBy, where).has(face)) return false;
  if (q.any !== undefined && !q.any.some((sub) => faceHolds(view, face, sub, where))) return false;
  if (q.not !== undefined && faceHolds(view, face, q.not, where)) return false;
  return true;
}

function edgeHolds(view: BodyView, edge: EdgeHandle, q: TopoQuery, where: string): boolean {
  const { occ } = view.ctx;
  const type = edgeType(occ, edge);
  if (q.geometry !== undefined && type !== q.geometry) return false;
  if (q.parallel !== undefined || q.perpendicular !== undefined) {
    if (type !== "line") return false;
    const g = occ.getEdgeGeometryData(edge);
    const dir = V.normalize((g as { direction: Vec3 }).direction);
    if (q.parallel !== undefined && !parallel(dir, unit(q.parallel, `${where}.parallel`))) return false;
    if (q.perpendicular !== undefined && Math.abs(V.dot(dir, unit(q.perpendicular, `${where}.perpendicular`))) > ALONG) return false;
  }
  if (q.axis !== undefined || q.radius !== undefined) {
    if (type !== "circle" && type !== "arc") return false;
    const g = occ.getEdgeGeometryData(edge) as { normal: Vec3; radius: number };
    if (q.axis !== undefined && !parallel(V.normalize(g.normal), unit(q.axis, `${where}.axis`))) return false;
    if (q.radius !== undefined && !inRange(g.radius, q.radius)) return false;
  }
  if (q.length !== undefined && !inRange(occ.edgeLength(edge), q.length)) return false;
  if (q.inBox !== undefined && !inBox(occ.edgeMidpoint(edge), q.inBox)) return false;
  if (q.ofFace !== undefined || q.createdBy !== undefined) {
    const key = edgeKey(occ, edge);
    if (q.ofFace !== undefined && !chosenFaces(view, q.ofFace, `${where}.ofFace`).some((f) => view.boundary(f).has(key))) return false;
    if (q.createdBy !== undefined && ![...view.madeBy(q.createdBy, where)].some((f) => view.boundary(f).has(key))) return false;
  }
  if (q.any !== undefined && !q.any.some((sub) => edgeHolds(view, edge, sub, where))) return false;
  if (q.not !== undefined && edgeHolds(view, edge, q.not, where)) return false;
  return true;
}

/** Of `chosen`, the ones whose centre is farthest along `dir` (several, when they are level). */
function farthest<T>(chosen: T[], centre: (t: T) => Vec3, dir: Vec3): T[] {
  if (chosen.length < 2) return chosen;
  const along = chosen.map((t) => V.dot(centre(t), dir));
  const top = Math.max(...along);
  return chosen.filter((_, i) => along[i]! >= top - 1e-6);
}

const faceQueryCache = new WeakMap<BodyView, Map<TopoQuery, FaceHandle[]>>();
/** The faces of one body a face query chooses. `farthest` here is among this body's faces. */
function chosenFaces(view: BodyView, q: TopoQuery, where: string): FaceHandle[] {
  let cache = faceQueryCache.get(view);
  if (!cache) faceQueryCache.set(view, (cache = new Map()));
  let hit = cache.get(q);
  if (!hit) {
    hit = view.faces.filter((f) => faceHolds(view, f, q, where));
    if (q.farthest !== undefined) hit = farthest(hit, (f) => view.ctx.occ.faceCenter(f), unit(q.farthest, `${where}.farthest`));
    cache.set(q, hit);
  }
  return hit;
}

function choose<H extends FaceHandle | EdgeHandle>(
  ctx: SelectContext,
  selector: TopoSelector,
  kind: "face" | "edge",
  where: string,
): Map<ShapeHandle, H[]> {
  if (selector.kind !== kind) throw new Error(`${where} chooses ${selector.kind}s, and this field takes ${kind}s`);
  const q = selector.select;
  check(kind, q, where);
  const all: { body: ShapeHandle; entity: H }[] = [];
  for (const body of ctx.bodies) {
    const view = new BodyView(ctx, body);
    const list = (kind === "face" ? view.faces : view.edges) as unknown as H[];
    for (const entity of list) {
      const holds = kind === "face" ? faceHolds(view, entity as never, q, where) : edgeHolds(view, entity as never, q, where);
      if (holds) all.push({ body, entity });
    }
  }
  const kept =
    q.farthest === undefined
      ? all
      : farthest(all, (t) => (kind === "face" ? ctx.occ.faceCenter(t.entity as never) : ctx.occ.edgeMidpoint(t.entity as never)), unit(q.farthest, `${where}.farthest`));
  const out = new Map<ShapeHandle, H[]>();
  for (const { body, entity } of kept) {
    if (!out.has(body)) out.set(body, []);
    out.get(body)!.push(entity);
  }
  return out;
}

/** The faces a selector chooses, grouped by body. Empty when nothing passes. */
export function selectFaces(ctx: SelectContext, selector: TopoSelector, where = "the selector"): Map<ShapeHandle, FaceHandle[]> {
  return choose<FaceHandle>(ctx, selector, "face", where);
}

/** The edges a selector chooses, grouped by body. Empty when nothing passes. */
export function selectEdges(ctx: SelectContext, selector: TopoSelector, where = "the selector"): Map<ShapeHandle, EdgeHandle[]> {
  return choose<EdgeHandle>(ctx, selector, "edge", where);
}

/** Refuses a query that is not a query of `kind`, by name: the check every chooser of faces or edges runs first. */
export function checkQuery(kind: "face" | "edge", q: TopoQuery, where: string): void {
  check(kind, q, where);
}

/** A query in a few words, for the sentence that says a selector chose nothing. */
export function describeQuery(q: TopoQuery): string {
  return JSON.stringify(q);
}
