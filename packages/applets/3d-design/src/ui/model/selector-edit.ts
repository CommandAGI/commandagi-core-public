/**
 * A SELECTOR AS A PERSON READS AND EDITS IT (docs/formats.md § a 3D document as it is built: faces and edges are
 * picked or chosen).
 *
 * The editor's selector editor shows a feature's query in words, changes one test at a time, counts what the query
 * chooses on the bodies the feature acts on, and turns a pick into a query that chooses the picked face or edge. The
 * words here are data (a test and its value); the panel puts them through the resolver. Edits return a new query and
 * never change the one given: the store commits it, and the code file's write-back writes it.
 */
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";
import type { Id } from "@commandagi/3d-core/ids";
import { isTopoSelector, type TopoQuery, type TopoRange, type TopoRef, type TopoSelector, type TopoTarget } from "@commandagi/3d-core/types";
import { selectEdges, selectFaces, type FeatureSnapshot } from "./select";
import { resolveEdgesAcross, resolveFacesAcross } from "./topology";

export type QueryTest = Exclude<keyof TopoQuery, never>;

/** The tests a person can add to a query of each kind, in the order the editor lists them. */
export const QUERY_TESTS: Record<"face" | "edge", readonly QueryTest[]> = {
  face: ["geometry", "normal", "axis", "radius", "area", "at", "inBox", "farthest", "createdBy", "not", "any"],
  edge: ["geometry", "parallel", "perpendicular", "axis", "radius", "length", "ofFace", "inBox", "farthest", "createdBy", "not", "any"],
};
export const FACE_GEOMETRIES = ["plane", "cylinder", "cone", "sphere", "torus", "spline", "other"] as const;
export const EDGE_GEOMETRIES = ["line", "circle", "arc", "ellipse", "spline", "other"] as const;
const DIRECTION_TESTS = new Set<QueryTest>(["normal", "parallel", "perpendicular", "axis", "farthest"]);
const RANGE_TESTS = new Set<QueryTest>(["radius", "area", "length"]);

/** What a value of a test is, for the control that edits it. */
export function testShape(test: QueryTest): "direction" | "range" | "point" | "box" | "geometry" | "feature" | "query" | "queries" {
  if (DIRECTION_TESTS.has(test)) return "direction";
  if (RANGE_TESTS.has(test)) return "range";
  if (test === "at") return "point";
  if (test === "inBox") return "box";
  if (test === "geometry") return "geometry";
  if (test === "createdBy") return "feature";
  if (test === "any") return "queries";
  return "query";
}

/** One test of a query in words: the test, its value as text (no language in it), and its own tests for a nested query. */
export interface QueryWord {
  test: QueryTest;
  /** A direction (`+Z`, `(0.6, 0, 0.8)`), a range (`≥ 2`, `2 – 5`), a point, a box, a kind of surface or curve, a feature id. */
  value: string;
  nested?: QueryWord[][];
}

const num = (n: number) => String(Number(n.toFixed(4)));
const AXES: [Vec3, string][] = [
  [[1, 0, 0], "+X"], [[-1, 0, 0], "-X"], [[0, 1, 0], "+Y"], [[0, -1, 0], "-Y"], [[0, 0, 1], "+Z"], [[0, 0, -1], "-Z"],
];

/** A direction as text: `+Z` for an axis (any length), else its three numbers. */
export function directionText(v: Vec3): string {
  const l = Math.hypot(...v);
  if (l > 0) for (const [a, name] of AXES) if (Math.abs(V.dot(v, a) / l - 1) < 1e-9) return name;
  return `(${v.map(num).join(", ")})`;
}
export const pointText = (p: Vec3) => `(${p.map(num).join(", ")})`;
export function rangeText(r: TopoRange): string {
  if (r.min !== undefined && r.max !== undefined) return r.min === r.max ? num(r.min) : `${num(r.min)} – ${num(r.max)}`;
  if (r.min !== undefined) return `≥ ${num(r.min)}`;
  if (r.max !== undefined) return `≤ ${num(r.max)}`;
  return "any";
}

/** A direction, a point or three numbers written as text: `+Z`, `-x`, `0 0 1`, `(0, 0.5, 1)`. Null when it is none. */
export function parseVector(text: string): Vec3 | null {
  const t = text.trim();
  const axis = AXES.find(([, name]) => name.toLowerCase() === t.toLowerCase() || name.slice(1).toLowerCase() === t.toLowerCase());
  if (axis) return [...axis[0]] as Vec3;
  const parts = t.replace(/[()[\]]/g, " ").split(/[\s,;]+/).filter(Boolean).map(Number);
  return parts.length === 3 && parts.every(Number.isFinite) ? (parts as Vec3) : null;
}

/** The tests of a query in words, in the order the editor lists them (then any other test the query holds). */
export function queryWords(q: TopoQuery): QueryWord[] {
  const order = [...new Set<QueryTest>([...QUERY_TESTS.face, ...QUERY_TESTS.edge])];
  const out: QueryWord[] = [];
  for (const test of order) {
    const v = (q as Record<string, unknown>)[test];
    if (v === undefined) continue;
    switch (testShape(test)) {
      case "direction":
        out.push({ test, value: directionText(v as Vec3) });
        break;
      case "range":
        out.push({ test, value: rangeText(v as TopoRange) });
        break;
      case "point":
        out.push({ test, value: pointText(v as Vec3) });
        break;
      case "box":
        out.push({ test, value: `${pointText((v as { min: Vec3 }).min)} – ${pointText((v as { max: Vec3 }).max)}` });
        break;
      case "geometry":
      case "feature":
        out.push({ test, value: String(v) });
        break;
      case "query":
        out.push({ test, value: "", nested: [queryWords(v as TopoQuery)] });
        break;
      case "queries":
        out.push({ test, value: "", nested: (v as TopoQuery[]).map(queryWords) });
        break;
    }
  }
  return out;
}

/** The query with one test set to a value (undefined removes it). The query given is not changed. */
export function withTest(q: TopoQuery, test: QueryTest, value: unknown): TopoQuery {
  const next = { ...q } as Record<string, unknown>;
  if (value === undefined) delete next[test];
  else next[test] = value;
  return next as TopoQuery;
}

/**
 * What a newly added test starts as: an axis, a kind, an open range, a point or a box round the bodies' centre, the
 * feature before this one. The person then changes it; the count tells them what it chooses.
 */
export function defaultTestValue(kind: "face" | "edge", test: QueryTest, ctx: { centre?: Vec3; earlierFeature?: Id } = {}): unknown {
  const c = ctx.centre ?? [0, 0, 0];
  switch (testShape(test)) {
    case "direction":
      return [0, 0, 1];
    case "range":
      return { min: 0 };
    case "point":
      return [...c];
    case "box":
      return { min: c.map((x) => x - 10), max: c.map((x) => x + 10) };
    case "geometry":
      return kind === "face" ? "plane" : "line";
    case "feature":
      return ctx.earlierFeature ?? "";
    case "queries":
      // Two branches: one is the same as no `any`.
      return kind === "face" ? [{ normal: [0, 0, 1] }, { normal: [0, 0, -1] }] : [{ parallel: [0, 0, 1] }, { parallel: [1, 0, 0] }];
    default:
      return test === "ofFace" ? { normal: [0, 0, 1] } : { geometry: kind === "face" ? "cylinder" : "circle" };
  }
}

/** A feature's fields that hold faces or edges: each field with its targets (a single target is a list of one). */
export function targetFields(feature: Record<string, unknown>): { field: string; targets: TopoTarget[]; single: boolean }[] {
  const isTarget = (v: unknown): v is TopoTarget =>
    !!v && typeof v === "object" && ((v as TopoTarget).kind === "face" || (v as TopoTarget).kind === "edge") && ("select" in (v as object) || "signature" in (v as object));
  const out: { field: string; targets: TopoTarget[]; single: boolean }[] = [];
  for (const [field, v] of Object.entries(feature)) {
    if (field === "sketch" || field === "profile") continue;
    if (isTarget(v)) out.push({ field, targets: [v], single: true });
    else if (Array.isArray(v) && v.length && v.every(isTarget)) out.push({ field, targets: v, single: false });
  }
  return out;
}

/** The bodies a feature's targets are read on, and the snapshots `createdBy` reads, from one rebuild. */
export interface ChoiceBodies {
  occ: OccApi;
  /** The bodies as they stood when the feature ran (else the rebuild's final bodies, for a feature that failed). */
  bodies: ShapeHandle[];
  snapshots: ReadonlyMap<Id, FeatureSnapshot>;
}

/** The bodies feature `id` read its faces and edges on, from a rebuild's result. */
export function choiceBodies(result: { occ: OccApi; bodies: readonly { shape: ShapeHandle }[]; snapshots?: ReadonlyMap<Id, FeatureSnapshot> }, id: Id): ChoiceBodies {
  const snapshots = result.snapshots ?? new Map();
  return { occ: result.occ, bodies: snapshots.get(id)?.before ?? result.bodies.map((b) => b.shape), snapshots };
}

/** How many faces or edges one target chooses on those bodies, or why it cannot be read (the query's own error). */
export function chosenCount(at: ChoiceBodies, target: TopoTarget): { count: number } | { error: string } {
  try {
    if (isTopoSelector(target)) {
      const ctx = { occ: at.occ, bodies: at.bodies, snapshot: (f: Id) => at.snapshots.get(f) ?? null };
      const found = target.kind === "face" ? selectFaces(ctx, target) : selectEdges(ctx, target);
      return { count: [...found.values()].reduce((n, l) => n + l.length, 0) };
    }
    const found = target.kind === "face" ? resolveFacesAcross(at.occ, at.bodies, [target]) : resolveEdgesAcross(at.occ, at.bodies, [target]);
    return { count: [...found.values()].reduce((n, l) => n + l.length, 0) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

const near = (r: number): TopoRange => ({ min: Number((r - 1e-3).toFixed(4)), max: Number((r + 1e-3).toFixed(4)) });
const rounded = (v: Vec3): Vec3 => V.normalize(v).map((x) => (Math.abs(x) < 1e-9 ? 0 : Number(x.toFixed(6)))) as Vec3;

/**
 * A query that chooses what a pick names, read off the face or edge the pick finds on those bodies: a flat face by the
 * way it faces and as the farthest that way; a round face by its axis and radius, and as the farthest along its axis;
 * a straight edge by its direction and where its middle is; a circle by its axis and radius. It may choose more than
 * the pick did (every edge of that kind): the editor shows how many, and the person adds a test. Null when the pick
 * finds nothing.
 */
export function queryFromPick(at: ChoiceBodies, pick: TopoRef): TopoSelector | null {
  const { occ } = at;
  if (pick.kind === "face") {
    const found = [...resolveFacesAcross(occ, at.bodies, [pick]).values()].flat()[0];
    if (found === undefined) return null;
    const g = occ.getFaceGeometryData(found);
    const centre = occ.faceCenter(found);
    if (g.type === "plane") {
      const n = rounded(occ.faceNormal(found));
      return { kind: "face", select: { normal: n, farthest: n } };
    }
    if (g.type === "cylinder" || g.type === "cone") {
      const axis = rounded(g.axisDirection);
      return { kind: "face", select: { geometry: g.type, axis, ...(g.type === "cylinder" ? { radius: near(g.radius) } : {}), at: centre.map((x) => Number(x.toFixed(4))) as Vec3 } };
    }
    return { kind: "face", select: { geometry: g.type === "sphere" || g.type === "torus" || g.type === "spline" ? g.type : "other", at: occ.pointOnFace(found).map((x) => Number(x.toFixed(4))) as Vec3 } };
  }
  if (pick.kind !== "edge") return null;
  const found = [...resolveEdgesAcross(occ, at.bodies, [pick]).values()].flat()[0];
  if (found === undefined) return null;
  const g = occ.getEdgeGeometryData(found);
  const mid = occ.edgeMidpoint(found);
  const box = { min: mid.map((x) => Number((x - 0.01).toFixed(4))) as Vec3, max: mid.map((x) => Number((x + 0.01).toFixed(4))) as Vec3 };
  if (g.type === "line") return { kind: "edge", select: { parallel: rounded((g as { direction: Vec3 }).direction), inBox: box } };
  if (g.type === "circle" || g.type === "arc") {
    const c = g as { normal: Vec3; radius: number };
    return { kind: "edge", select: { geometry: g.type, axis: rounded(c.normal), radius: near(c.radius), inBox: box } };
  }
  return { kind: "edge", select: { inBox: box } };
}
