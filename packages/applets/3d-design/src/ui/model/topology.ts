// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { OccApi, ShapeHandle, FaceHandle, EdgeHandle, VertexHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";
import type { Id } from "@commandagi/3d-core/ids";
import type { TopoRef, TopoSignature } from "@commandagi/3d-core/types";

/**
 * Topology references survive rebuilds because OCC sub-shape indices are not
 * stable. Instead of storing an index, we store a geometric signature (center,
 * normal, area, length, direction) and re-match it against the freshly rebuilt
 * shape by nearest signature. This is the same approach mature parametric 3D
 * systems use to keep "fillet that edge" pointing at the right edge after the
 * model upstream of it changes. A pick that two entities match about equally
 * is refused, never re-targeted (see AMBIGUITY_ABS); a selector is the
 * reference that survives such an edit.
 */

export function faceSignature(occ: OccApi, face: FaceHandle): TopoSignature {
  return {
    point: occ.faceCenter(face),
    normal: occ.faceNormal(face),
    area: occ.faceArea(face),
  };
}

export function edgeSignature(occ: OccApi, edge: EdgeHandle): TopoSignature {
  const sig: TopoSignature = {
    point: occ.edgeMidpoint(edge),
    length: occ.edgeLength(edge),
  };
  try {
    const verts = occ.getVertices(edge);
    if (verts.length >= 2) {
      const a = occ.vertexPosition(verts[0]);
      const b = occ.vertexPosition(verts[verts.length - 1]);
      sig.dir = V.normalize(V.sub(b, a));
    }
  } catch {
    /* direction is optional */
  }
  return sig;
}

export function captureFaceRef(
  occ: OccApi,
  face: FaceHandle,
  feature?: Id,
  label?: string,
): TopoRef {
  return { kind: "face", signature: faceSignature(occ, face), feature, label };
}

export function captureEdgeRef(
  occ: OccApi,
  edge: EdgeHandle,
  feature?: Id,
  label?: string,
): TopoRef {
  return { kind: "edge", signature: edgeSignature(occ, edge), feature, label };
}

/**
 * A ref to every edge of every body of a rebuild, in the kernel's order: what "all edges" means to a fillet or a
 * chamfer. An edge is named once: the kernel's explorer lists it once for each face it bounds, so a box comes back
 * with 24 handles for its 12 edges and a ref list would carry each edge twice. Two bodies' edges are separate
 * entities, so the same geometry on two bodies stays two refs.
 */
export function allEdgeRefs(result: { occ: OccApi; bodies: readonly { shape: ShapeHandle }[] }): TopoRef[] {
  return result.bodies.flatMap((b) => {
    const seen = new Set<string>();
    const refs: TopoRef[] = [];
    for (const e of result.occ.getEdges(b.shape)) {
      const key = geometryKey(edgeSignature(result.occ, e));
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(captureEdgeRef(result.occ, e));
    }
    return refs;
  });
}

export const MATCH_THRESHOLD = 5.0; // generous; lower is a closer match

/**
 * A pick resolves to the nearest entity only when no other entity comes close to it. When the
 * runner-up scores within this margin of the best, the pick is ambiguous and is refused: choosing
 * one silently would round half of a split edge, or put a hole on the wrong face, after an upstream
 * edit. The margin is absolute (score units, about mm) or relative to the best score, whichever is
 * larger, so an exact match (score 0) is refused only when another entity is just as exact.
 */
export const AMBIGUITY_ABS = 0.1;
export const AMBIGUITY_REL = 0.25;

interface Ranked<H> {
  best: H | null;
  bestBody: ShapeHandle | null;
  bestScore: number;
  second: H | null;
  secondBody: ShapeHandle | null;
  secondScore: number;
}

/**
 * The kernel's explorer lists an edge once for each face it bounds, so one edge comes back as two handles with the same
 * geometry. `same` gives an entity's geometry as a key: a candidate with the best's key is that entity again, never a
 * runner-up (since 34c4d9c8f1 every pick of a shared edge tied with itself and was refused).
 */
function rank<H>(candidates: Iterable<[ShapeHandle, H]>, score: (h: H) => number, same: (h: H) => string): Ranked<H> {
  const r: Ranked<H> = { best: null, bestBody: null, bestScore: Infinity, second: null, secondBody: null, secondScore: Infinity };
  let bestKey: string | null = null;
  for (const [body, h] of candidates) {
    const s = score(h);
    if (s > r.secondScore) continue;
    const key = same(h);
    if (key === bestKey) continue;
    if (s < r.bestScore) {
      r.secondScore = r.bestScore;
      r.second = r.best;
      r.secondBody = r.bestBody;
      r.bestScore = s;
      r.best = h;
      r.bestBody = body;
      bestKey = key;
    } else if (s < r.secondScore) {
      r.secondScore = s;
      r.second = h;
      r.secondBody = body;
    }
  }
  return r;
}

/** An entity's geometry as a key: its signature to a nanometre. */
function geometryKey(sig: TopoSignature): string {
  return JSON.stringify(sig, (_, v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v));
}

function ambiguous(r: Ranked<unknown>): boolean {
  return r.secondScore < MATCH_THRESHOLD && r.secondScore - r.bestScore < Math.max(AMBIGUITY_ABS, AMBIGUITY_REL * r.bestScore);
}

function* entities<H>(bodies: ShapeHandle[], of: (body: ShapeHandle) => H[]): Iterable<[ShapeHandle, H]> {
  for (const body of bodies) for (const h of of(body)) yield [body, h];
}

/** A pick that two entities match about equally: what a rebuild refuses, with both scores and both entities to say why. */
export interface AmbiguousRef {
  ref: TopoRef;
  bestScore: number;
  secondScore: number;
  /** The two that match it, with the body each is on. */
  matches: { body: ShapeHandle; entity: unknown }[];
}

const unitOf = (v: Vec3) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? ([v[0] / l, v[1] / l, v[2] / l] as Vec3) : v;
};
/** How far a point is from a box (0 inside it): a bound below its distance to anything in the box. */
function toBox(p: Vec3, box: { min: Vec3; max: Vec3 }): number {
  let d2 = 0;
  for (let i = 0; i < 3; i++) {
    const o = Math.max(box.min[i] - p[i], 0, p[i] - box.max[i]);
    d2 += o * o;
  }
  return Math.sqrt(d2);
}

/**
 * How well a face matches a face pick. Where: the nearer of its centre and the face itself, so a point anywhere on the
 * face names it as well as its centre does (a ring's centre is not on it). Which way: the outward sense counts, so of
 * two touching faces (a plate's bottom on a base's top) the one that faces the pick's normal wins. Size: the area.
 */
function scoreFace(occ: OccApi, a: TopoSignature, face: FaceHandle, b: TopoSignature): number {
  let s = V.dist(a.point, b.point);
  if (s > 1e-9 && toBox(a.point, occ.getBoundingBox(face)) < Math.min(s, MATCH_THRESHOLD)) {
    // The page's kernel-less observation has no exact distance to a face: there the centre's distance stands.
    try {
      s = Math.min(s, occ.distanceToBoundary(face, a.point));
    } catch {
      /* an observation: no b-rep to measure */
    }
  }
  if (a.normal && b.normal) s += (1 - V.dot(unitOf(a.normal), unitOf(b.normal))) * 10;
  if (a.area != null && b.area != null) {
    const denom = Math.max(a.area, b.area, 1e-6);
    s += (Math.abs(a.area - b.area) / denom) * 5;
  }
  return s;
}

export function scoreEdge(a: TopoSignature, b: TopoSignature): number {
  let s = V.dist(a.point, b.point);
  if (a.length != null && b.length != null) {
    const denom = Math.max(a.length, b.length, 1e-6);
    s += (Math.abs(a.length - b.length) / denom) * 3;
  }
  if (a.dir && b.dir) s += (1 - Math.abs(V.dot(a.dir, b.dir))) * 2;
  return s;
}

/** Find the face on `shape` best matching `ref`. Returns null if no good match, or if two match about equally. */
export function resolveFace(occ: OccApi, shape: ShapeHandle, ref: TopoRef): FaceHandle | null {
  const r = rank(entities([shape], (b) => occ.getFaces(b)), (f) => scoreFace(occ, ref.signature, f, faceSignature(occ, f)), (f) => geometryKey(faceSignature(occ, f)));
  return r.bestScore < MATCH_THRESHOLD && !ambiguous(r) ? r.best : null;
}

/** {@link resolveFace} as the face's place in `occ.getFaces(shape)`: what an observation names a face by. */
export function resolveFaceIndex(occ: OccApi, shape: ShapeHandle, ref: TopoRef): number | null {
  const faces = occ.getFaces(shape);
  const r = rank(
    faces.map((_, i) => [shape, i] as [ShapeHandle, number]),
    (i) => scoreFace(occ, ref.signature, faces[i]!, faceSignature(occ, faces[i]!)),
    (i) => geometryKey(faceSignature(occ, faces[i]!)),
  );
  return r.best !== null && r.bestScore < MATCH_THRESHOLD && !ambiguous(r) ? r.best : null;
}

export function resolveEdge(occ: OccApi, shape: ShapeHandle, ref: TopoRef): EdgeHandle | null {
  const r = rank(entities([shape], (b) => occ.getEdges(b)), (e) => scoreEdge(ref.signature, edgeSignature(occ, e)), (e) => geometryKey(edgeSignature(occ, e)));
  return r.bestScore < MATCH_THRESHOLD && !ambiguous(r) ? r.best : null;
}

function resolveAcross<H>(
  bodies: ShapeHandle[],
  refs: TopoRef[],
  of: (body: ShapeHandle) => H[],
  score: (ref: TopoRef, h: H) => number,
  same: (h: H) => string,
  refused?: AmbiguousRef[],
): Map<ShapeHandle, H[]> {
  const out = new Map<ShapeHandle, H[]>();
  for (const ref of refs) {
    const r = rank(entities(bodies, of), (h) => score(ref, h), same);
    if (r.best == null || r.bestBody == null || !(r.bestScore < MATCH_THRESHOLD)) continue;
    if (ambiguous(r)) {
      refused?.push({ ref, bestScore: r.bestScore, secondScore: r.secondScore, matches: [{ body: r.bestBody, entity: r.best }, { body: r.secondBody!, entity: r.second }] });
      continue;
    }
    if (!out.has(r.bestBody)) out.set(r.bestBody, []);
    out.get(r.bestBody)!.push(r.best);
  }
  return out;
}

/**
 * Resolve a set of edge refs across several candidate bodies; returns matches grouped by body. A ref
 * that two edges match about equally is left out, and listed in `refused` when the caller passes one.
 */
export function resolveEdgesAcross(
  occ: OccApi,
  bodies: ShapeHandle[],
  refs: TopoRef[],
  refused?: AmbiguousRef[],
): Map<ShapeHandle, EdgeHandle[]> {
  return resolveAcross(bodies, refs, (b) => occ.getEdges(b), (ref, e) => scoreEdge(ref.signature, edgeSignature(occ, e)), (e) => geometryKey(edgeSignature(occ, e)), refused);
}

export function resolveFacesAcross(
  occ: OccApi,
  bodies: ShapeHandle[],
  refs: TopoRef[],
  refused?: AmbiguousRef[],
): Map<ShapeHandle, FaceHandle[]> {
  return resolveAcross(bodies, refs, (b) => occ.getFaces(b), (ref, f) => scoreFace(occ, ref.signature, f, faceSignature(occ, f)), (f) => geometryKey(faceSignature(occ, f)), refused);
}

/** Which body (by index) best contains the given face ref. */
export function bodyOfFaceRef(occ: OccApi, bodies: ShapeHandle[], ref: TopoRef): number {
  let bestIdx = -1;
  let bestScore = MATCH_THRESHOLD;
  bodies.forEach((body, idx) => {
    for (const f of occ.getFaces(body)) {
      const score = scoreFace(occ, ref.signature, f, faceSignature(occ, f));
      if (score < bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }
  });
  return bestIdx;
}

export function pointOnFaceRef(ref: TopoRef): Vec3 {
  return ref.signature.point;
}

// ============================================================================
// Vertices
// ============================================================================

/**
 * A vertex has no area, length or direction to disambiguate it — only where it is. So its signature
 * is its position and the match threshold has to be tighter than a face's, or "the corner nearest
 * the click" becomes "some corner of that solid" the moment two corners are within 5 mm of each
 * other (a 4 mm boss has four).
 */
const VERTEX_MATCH_THRESHOLD = 0.5; // mm

export function vertexSignature(occ: OccApi, vertex: VertexHandle): TopoSignature {
  return { point: occ.vertexPosition(vertex) };
}

export function captureVertexRef(
  occ: OccApi,
  vertex: VertexHandle,
  feature?: Id,
  label?: string,
): TopoRef {
  return { kind: "vertex", signature: vertexSignature(occ, vertex), feature, label };
}

/** Find the vertex on `shape` nearest `ref`. Returns null when nothing is close enough. */
export function resolveVertex(occ: OccApi, shape: ShapeHandle, ref: TopoRef): VertexHandle | null {
  let best: VertexHandle | null = null;
  let bestScore = VERTEX_MATCH_THRESHOLD;
  for (const v of occ.getVertices(shape)) {
    const score = V.dist(ref.signature.point, occ.vertexPosition(v));
    if (score < bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

/** The nearest vertex across several bodies, with the body it came from. */
export function resolveVertexAcross(
  occ: OccApi,
  bodies: ShapeHandle[],
  ref: TopoRef,
): { body: ShapeHandle; vertex: VertexHandle } | null {
  let best: { body: ShapeHandle; vertex: VertexHandle } | null = null;
  let bestScore = VERTEX_MATCH_THRESHOLD;
  for (const body of bodies) {
    for (const v of occ.getVertices(body)) {
      const score = V.dist(ref.signature.point, occ.vertexPosition(v));
      if (score < bestScore) {
        bestScore = score;
        best = { body, vertex: v };
      }
    }
  }
  return best;
}
