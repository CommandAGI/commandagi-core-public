// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): polygon triangulation and extrusion of footprints.
import { bridgeHoles, pointInRing, triangulate as triangulateRing } from "./buildings.js";
// POLYGON EXTRUSION — a footprint plus a height becomes a closed triangle mesh.
//
// This exists because a building is the case where the tempting shortcut is exactly wrong. A convex hull
// over a footprint fills every courtyard, turns an L-shaped block into a solid wedge and closes the gap
// between two wings — so a robot could not drive through a passage that is really there, and the world
// would look right in every screenshot. That is the same class of substitution as the ball collider
// (docs/architecture/platform/SIMULATION_RUNS.md §6): a correct answer to a different question.
//
// So the footprint is triangulated properly, by EAR CLIPPING. A building is static, and Rapier supports an
// exact `trimesh` on a fixed body, so there is no reason to approximate at all.
//
// Ear clipping is O(n²) worst case, which is the right trade here: footprints are tens of vertices, and
// the alternatives (monotone decomposition, Delaunay) are far more code for a term that never dominates.
// It handles arbitrary SIMPLE polygons, including deeply concave ones.
//
// IT DOES NOT DETECT SELF-INTERSECTION, and that was worth finding out by trying rather than assuming. A
// symmetric bow-tie is caught incidentally — its lobes cancel to zero signed area — but an ASYMMETRIC one
// triangulates "successfully" into two folded triangles and reports no error. A folded collider is worse
// than no collider: it has an inside-out region a body can fall into and never leave. So simplicity is
// checked EXPLICITLY up front ({@link isSimplePolygon}), which for footprints of tens of vertices costs a
// few hundred segment comparisons. Holes (courtyards) are cut by bridging each to the footprint, the ring the drawn
// roofs are triangulated from (buildings.ts `bridgeHoles`), after each ring is checked simple and each hole inside.

/** A 2D point in the world's local frame, millimetres. */
export type Point2 = [number, number];

/** Twice the signed area of a polygon (the shoelace sum). Positive when counter-clockwise. */
export function signedArea2(polygon: readonly Point2[]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum;
}

/** The polygon's area, in its units squared. Absolute, so winding does not change it. */
export function polygonArea(polygon: readonly Point2[]): number {
  return Math.abs(signedArea2(polygon)) / 2;
}

/** Do closed segments p1→p2 and p3→p4 properly cross (sharing an endpoint does not count)? */
function segmentsCross(p1: Point2, p2: Point2, p3: Point2, p4: Point2): boolean {
  const d = (a: Point2, b: Point2, c: Point2) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  // Strict straddle on both sides — the only case that is unambiguously a crossing. Collinear overlap is
  // deliberately NOT treated as a crossing here: an OSM way can repeat a vertex or double back on a wall
  // without the footprint being folded, and refusing those would reject real buildings.
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

/**
 * Is this a SIMPLE polygon — no two non-adjacent edges crossing?
 *
 * Checked explicitly because ear clipping cannot tell: it happily produces folded triangles for a
 * self-intersecting ring (measured — see the module header). O(n²) over footprint-sized inputs.
 */
export function isSimplePolygon(polygon: readonly Point2[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a1 = polygon[i]!;
    const a2 = polygon[(i + 1) % n]!;
    for (let j = i + 1; j < n; j++) {
      // Skip adjacent edges (and the wrap-around pair), which legitimately share an endpoint.
      if (j === i || (j + 1) % n === i || (i + 1) % n === j) continue;
      if (segmentsCross(a1, a2, polygon[j]!, polygon[(j + 1) % n]!)) return false;
    }
  }
  return true;
}

function cross(o: Point2, a: Point2, b: Point2): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/** Is `p` inside triangle abc (inclusive of the edges)? */
function inTriangle(a: Point2, b: Point2, c: Point2, p: Point2): boolean {
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/**
 * Triangulate a simple polygon by ear clipping. Returns index triples into `polygon`.
 *
 * Refuses rather than approximating:
 *   • fewer than 3 vertices — not a polygon;
 *   • zero area (all points collinear or coincident) — a degenerate footprint, which OSM does contain;
 *   • a polygon it cannot fully triangulate, which in practice means self-intersecting. Emitting the
 *     partial fan would produce a mesh with folded faces, and a folded collider is worse than none: it
 *     has an inside-out region a body can fall into and never leave.
 */
export function triangulate(polygon: readonly Point2[]): [number, number, number][] {
  if (polygon.length < 3) {
    throw new Error(`triangulate: ${polygon.length} vertices is not a polygon`);
  }
  const area2 = signedArea2(polygon);
  if (Math.abs(area2) < 1e-9) {
    throw new Error(
      "triangulate: the polygon has zero area — its vertices are collinear or coincident, so it " +
        "encloses nothing. A degenerate footprint must not become a collider.",
    );
  }
  if (!isSimplePolygon(polygon)) {
    throw new Error(
      "triangulate: the polygon is SELF-INTERSECTING. Ear clipping cannot detect this on its own — it " +
        "would return folded triangles and report success — and a folded collider is worse than none: " +
        "it has an inside-out region a body can fall into and never leave.",
    );
  }

  // Work counter-clockwise, so an "ear" is always a convex turn and the sign tests below are uniform.
  const ccw = area2 > 0 ? [...polygon] : [...polygon].reverse();
  const flip = area2 <= 0;
  const n = ccw.length;
  const remaining = Array.from({ length: n }, (_, i) => i);
  const out: [number, number, number][] = [];

  let guard = 0;
  while (remaining.length > 3) {
    if (guard++ > n * n + 16) {
      throw new Error(
        `triangulate: no ear found with ${remaining.length} vertices left of ${n}. The polygon is ` +
          `almost certainly self-intersecting. Emitting the partial fan would give a mesh with folded ` +
          `faces — a collider with an inside-out region a body can fall into and not leave.`,
      );
    }
    let clipped = false;
    for (let k = 0; k < remaining.length; k++) {
      const iPrev = remaining[(k - 1 + remaining.length) % remaining.length]!;
      const iCur = remaining[k]!;
      const iNext = remaining[(k + 1) % remaining.length]!;
      const a = ccw[iPrev]!;
      const b = ccw[iCur]!;
      const c = ccw[iNext]!;
      // Convex turn? (In CCW order a reflex vertex has a non-positive cross product.)
      if (cross(a, b, c) <= 0) continue;
      // And no other remaining vertex inside the candidate ear.
      let contains = false;
      for (const j of remaining) {
        if (j === iPrev || j === iCur || j === iNext) continue;
        if (inTriangle(a, b, c, ccw[j]!)) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      out.push([iPrev, iCur, iNext]);
      remaining.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) guard = n * n + 17; // force the diagnostic above on the next pass
  }
  out.push([remaining[0]!, remaining[1]!, remaining[2]!]);

  // Map indices back to the caller's winding if we reversed it.
  return flip ? out.map(([i, j, k]) => [n - 1 - i, n - 1 - j, n - 1 - k] as [number, number, number]) : out;
}

/** A closed triangle mesh, in the same units as its input. */
export interface ExtrudedMesh {
  /** Interleaved xyz, in the caller's frame and units. */
  vertices: Float32Array;
  indices: Uint32Array;
  /** The solid's footprint area (its courtyards cut out) and its height, in the input's units: what a consumer checks. */
  area: number;
  height: number;
}

/**
 * Extrude a footprint from `baseZ` to `baseZ + height` into a CLOSED mesh: floor, roof and walls, in the footprint's
 * own units. `holes` are courtyards: cut out of the floor and the roof, each with its own walls, so a body can stand in
 * one. Each ring must be simple and each hole inside the footprint; a ring that is not is refused, never filled.
 *
 * Closed matters. Rapier's trimesh does not require a closed surface, but an open one has no consistent
 * inside, so contact normals on the open boundary are arbitrary and a body resting near it jitters or
 * sinks. A building with no floor is exactly that case, and "the robot slowly sank into the lobby" is a
 * bug nobody would attribute to a missing triangle.
 */
export function extrudePolygon(
  footprint: readonly Point2[],
  opts: { baseZ: number; height: number; holes?: readonly (readonly Point2[])[] },
): ExtrudedMesh {
  if (!(opts.height > 0)) {
    throw new Error(`extrudePolygon: height must be positive, got ${opts.height}`);
  }
  const holes = opts.holes ?? [];
  // Every face looks out of the solid: the footprint counter-clockwise from above, each courtyard clockwise, so a wall
  // (edge a → b, then up) has the open air on its right. A trimesh pushes a body out along a face's normal: a wall that
  // faced in pushed a walker leaning on it into the building, and down through its floor.
  const outer = signedArea2(footprint) > 0 ? [...footprint] : [...footprint].reverse();
  const inner = holes.map((h) => (signedArea2(h) < 0 ? [...h] : [...h].reverse()));
  // The cap's triangles over one ring: the footprint alone by this file's ear clipping (which refuses a folded ring),
  // or, with courtyards, the footprint bridged to each (buildings.ts `bridgeHoles`), the ring the drawn roofs use.
  let ring: Point2[];
  let tris: [number, number, number][];
  if (!holes.length) {
    ring = outer;
    tris = triangulate(ring);
  } else {
    if (Math.abs(signedArea2(footprint)) < 1e-9 || !isSimplePolygon(footprint)) {
      throw new Error("extrudePolygon: the footprint is degenerate or self-intersecting");
    }
    for (const h of holes) {
      if (h.length < 3 || Math.abs(signedArea2(h)) < 1e-9 || !isSimplePolygon(h)) {
        throw new Error("extrudePolygon: a courtyard is degenerate or self-intersecting");
      }
      if (!h.every((p) => pointInRing(p, footprint as Point2[]))) {
        throw new Error("extrudePolygon: a courtyard is not inside its footprint");
      }
    }
    ring = bridgeHoles(outer, inner);
    tris = triangulateRing(ring);
  }
  const n = ring.length;
  const top = opts.baseZ + opts.height;

  // Vertices: the cap's ring at the base, then the same ring at the top.
  const vertices = new Float32Array(n * 2 * 3);
  for (let i = 0; i < n; i++) {
    const p = ring[i]!;
    vertices[i * 3] = p[0];
    vertices[i * 3 + 1] = p[1];
    vertices[i * 3 + 2] = opts.baseZ;
    const t = (n + i) * 3;
    vertices[t] = p[0];
    vertices[t + 1] = p[1];
    vertices[t + 2] = top;
  }

  const idx: number[] = [];
  for (const [a, b, c] of tris) {
    // Floor, wound so its normal points DOWN, and roof wound up: out of the solid, as a trimesh's contacts and a
    // renderer both read it.
    idx.push(a, c, b);
    idx.push(n + a, n + b, n + c);
  }
  // Walls: two triangles per edge of the footprint and of each courtyard (not along a bridge, which is no edge).
  const walls: Array<[Point2, Point2]> = [outer, ...inner].flatMap((r) => r.map((p, i) => [p, r[(i + 1) % r.length]!] as [Point2, Point2]));
  const at = (p: Point2) => ring.findIndex((q) => q[0] === p[0] && q[1] === p[1]);
  for (const [p, q] of walls) {
    const i = at(p), j = at(q);
    idx.push(i, j, n + j);
    idx.push(i, n + j, n + i);
  }

  return {
    vertices,
    indices: Uint32Array.from(idx),
    area: polygonArea(footprint) - holes.reduce((s, h) => s + polygonArea(h), 0),
    height: opts.height,
  };
}
