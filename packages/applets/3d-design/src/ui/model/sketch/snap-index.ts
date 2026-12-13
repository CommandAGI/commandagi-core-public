/**
 * THE MODEL, FLATTENED INTO SNAP TARGETS.
 *
 * A sketch plane cuts through a document that already has solids in it, and the points a user wants
 * are mostly ON those solids: that boss's corner, the centre of that hole, the midpoint of that rib's
 * top edge. Until this existed the snapper could only see the sketch's OWN points, so every one of
 * those had to be reached by typing a dimension or by eye — and "by eye" in a 2D projection of a 3D
 * scene is not a position, it is a near miss that a constraint later has to fight.
 *
 * ## Snapping is not pinning, and the difference is the whole design
 *
 * A PIN (model/sketch/external.ts) creates a dependency: the point is re-derived from the b-rep on
 * every rebuild and moves when the solid moves. A SNAP copies a number once, at the moment of the
 * click, and the sketch never hears from the model again. That is why this index may show EVERY body
 * — including ones built after this sketch — while a pin may only name bodies upstream of it. Reading
 * a coordinate off the screen cannot make a cycle; depending on one can.
 *
 * ## What gets projected
 *
 * Three kinds of exact point, and the edges themselves:
 *
 *   - `modelVertex`   — every b-rep vertex, projected. The corner snap.
 *   - `modelCenter`   — the centre of every circular edge, projected. This is the hole snap, and it is
 *                       the one that makes a concentric boss a two-click operation instead of two
 *                       dimensions. A hole's centre is not a vertex and would otherwise be unreachable.
 *   - `modelMidpoint` — the projection of each edge's 3D midpoint. Note this is the projection OF the
 *                       midpoint, not the midpoint OF the projection; for a curve viewed obliquely
 *                       those differ, and the first is the one that names a thing on the model.
 *   - `modelPierce`   — where an edge CROSSES this plane. The one entry here that is not a projection
 *                       at all: a projected point is a shadow, and a pierce point is a place the model
 *                       and the plane genuinely share. On a mid-plane sketch cut through a boss, the
 *                       boss's edges have no useful shadow and four exact pierce points, and it is
 *                       the pierce points the section is drawn around.
 *   - edge polylines  — for the on-edge snap, where the cursor slides along a projected edge.
 *
 * ## Why an index rather than a scan
 *
 * The snapper runs on hover, at frame rate. A moderately complex part is thousands of vertices and
 * edges, and the old snapper's per-candidate `project to screen, measure pixels` loop is fine at the
 * few dozen points a sketch has and is not fine three orders of magnitude up. So candidates are
 * projected ONCE (when the plane or the bodies change) into sketch space, and bucketed into a uniform
 * grid. A query touches only the cells within its radius, which makes the hover cost independent of
 * model size.
 *
 * Everything here is 2D and kernel-free once built, so it is checkable against closed-form geometry
 * rather than against a screenshot.
 */
import { pointToPlane, V, type Frame, type Vec2, type Vec3 } from "../../kernel/geom";
import { closestOnSegment as closestOnSegment2D } from "@commandagi/2d-core/sketch";
import { fromXY, toXY } from "./curve-adapter";

export type ProjectedSnapKind =
  | "modelVertex"
  | "modelCenter"
  | "modelMidpoint"
  | "modelEdge"
  | "modelPierce";

export interface ProjectedSnapHit {
  uv: Vec2;
  kind: ProjectedSnapKind;
  /** Distance from the query point, in sketch units. */
  distance: number;
}

interface Bucketed {
  cell: number;
  minU: number;
  minV: number;
  cols: number;
  rows: number;
}

/** Target number of grid cells across the content's longer axis. */
const GRID_RESOLUTION = 64;

/**
 * Projected model geometry, bucketed for radius queries in sketch space.
 *
 * Built by {@link buildProjectedSnapIndex}; constructed directly only by tests, which is deliberate —
 * the class knows nothing about OCC and can be handed hand-written 2D geometry.
 */
export class ProjectedSnapIndex {
  private grid: Bucketed;
  /** Cell → indices into `points`. */
  private pointCells: Map<number, number[]> = new Map();
  /** Cell → indices into `segments`. */
  private segmentCells: Map<number, number[]> = new Map();
  private segments: [Vec2, Vec2][] = [];

  constructor(
    readonly points: readonly { uv: Vec2; kind: ProjectedSnapKind }[],
    readonly polylines: readonly Vec2[][],
  ) {
    for (const line of polylines) {
      for (let i = 0; i + 1 < line.length; i++) this.segments.push([line[i]!, line[i + 1]!]);
    }
    this.grid = this.measure();
    for (let i = 0; i < points.length; i++) {
      this.push(this.pointCells, this.cellOf(points[i]!.uv), i);
    }
    for (let i = 0; i < this.segments.length; i++) {
      const [a, b] = this.segments[i]!;
      // A segment lands in every cell its bounding box touches. Bounded by construction: the grid is
      // GRID_RESOLUTION cells across the content, so the longest possible segment touches ~64² only
      // if it is diagonal across the whole model — and that is one segment, not a per-query cost.
      const c0 = this.coordOf([Math.min(a[0], b[0]), Math.min(a[1], b[1])]);
      const c1 = this.coordOf([Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
      for (let cx = c0.cx; cx <= c1.cx; cx++) {
        for (let cy = c0.cy; cy <= c1.cy; cy++) this.push(this.segmentCells, this.key(cx, cy), i);
      }
    }
  }

  private measure(): Bucketed {
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    const note = (p: Vec2) => {
      if (p[0] < minU) minU = p[0];
      if (p[0] > maxU) maxU = p[0];
      if (p[1] < minV) minV = p[1];
      if (p[1] > maxV) maxV = p[1];
    };
    for (const p of this.points) note(p.uv);
    for (const s of this.segments) {
      note(s[0]);
      note(s[1]);
    }
    if (!Number.isFinite(minU)) return { cell: 1, minU: 0, minV: 0, cols: 1, rows: 1 };
    const span = Math.max(maxU - minU, maxV - minV, 1e-6);
    const cell = span / GRID_RESOLUTION;
    return {
      cell,
      minU,
      minV,
      cols: Math.floor((maxU - minU) / cell) + 1,
      rows: Math.floor((maxV - minV) / cell) + 1,
    };
  }

  private coordOf(uv: Vec2): { cx: number; cy: number } {
    const g = this.grid;
    return {
      cx: Math.max(0, Math.min(g.cols - 1, Math.floor((uv[0] - g.minU) / g.cell))),
      cy: Math.max(0, Math.min(g.rows - 1, Math.floor((uv[1] - g.minV) / g.cell))),
    };
  }

  private key(cx: number, cy: number): number {
    return cy * this.grid.cols + cx;
  }

  private cellOf(uv: Vec2): number {
    const { cx, cy } = this.coordOf(uv);
    return this.key(cx, cy);
  }

  private push(map: Map<number, number[]>, cell: number, index: number): void {
    const list = map.get(cell);
    if (list) list.push(index);
    else map.set(cell, [index]);
  }

  /** Every index stored in the cells covering the disc (`uv`, `radius`). */
  private near(map: Map<number, number[]>, uv: Vec2, radius: number): number[] {
    const lo = this.coordOf([uv[0] - radius, uv[1] - radius]);
    const hi = this.coordOf([uv[0] + radius, uv[1] + radius]);
    const out: number[] = [];
    for (let cx = lo.cx; cx <= hi.cx; cx++) {
      for (let cy = lo.cy; cy <= hi.cy; cy++) {
        const list = map.get(this.key(cx, cy));
        if (list) out.push(...list);
      }
    }
    return out;
  }

  /**
   * Every projected EXACT point (vertex / centre / midpoint) within `radius` of `uv`.
   *
   * Returns the whole set rather than the winner because the CALLER's metric is pixels, not
   * millimetres, and a sketch plane viewed obliquely is anisotropic on screen: the nearest candidate
   * in sketch space is not always the nearest one under the cursor. So the radius is a conservative
   * sketch-space prefilter and the ranking belongs to whoever knows the camera.
   */
  pointsWithin(
    uv: Vec2,
    radius: number,
    allow?: (kind: ProjectedSnapKind) => boolean,
  ): ProjectedSnapHit[] {
    const out: ProjectedSnapHit[] = [];
    const seen = new Set<number>();
    for (const i of this.near(this.pointCells, uv, radius)) {
      if (seen.has(i)) continue;
      seen.add(i);
      const p = this.points[i]!;
      if (allow && !allow(p.kind)) continue;
      const d = Math.hypot(p.uv[0] - uv[0], p.uv[1] - uv[1]);
      if (d <= radius) out.push({ uv: p.uv, kind: p.kind, distance: d });
    }
    return out;
  }

  /**
   * One candidate per nearby projected edge: the point ON that edge closest to `uv`. Exact — the foot
   * of the perpendicular on a polyline segment, not the nearest stored sample, so an on-edge snap
   * lands where the cursor points rather than at the nearest tessellation vertex.
   */
  edgeFeetWithin(uv: Vec2, radius: number): ProjectedSnapHit[] {
    const out: ProjectedSnapHit[] = [];
    const seen = new Set<number>();
    for (const i of this.near(this.segmentCells, uv, radius)) {
      if (seen.has(i)) continue;
      seen.add(i);
      const [a, b] = this.segments[i]!;
      const foot = closestOnSegment(uv, a, b);
      const d = Math.hypot(foot[0] - uv[0], foot[1] - uv[1]);
      if (d <= radius) out.push({ uv: foot, kind: "modelEdge", distance: d });
    }
    return out;
  }

  /** The nearest exact point by sketch-space distance. The isotropic case, and what tests assert. */
  nearestPoint(
    uv: Vec2,
    radius: number,
    allow?: (kind: ProjectedSnapKind) => boolean,
  ): ProjectedSnapHit | null {
    return closest(this.pointsWithin(uv, radius, allow));
  }

  /** The nearest point on a projected edge by sketch-space distance. */
  nearestOnEdge(uv: Vec2, radius: number): ProjectedSnapHit | null {
    return closest(this.edgeFeetWithin(uv, radius));
  }

  get size(): { points: number; segments: number } {
    return { points: this.points.length, segments: this.segments.length };
  }
}

function closest(hits: ProjectedSnapHit[]): ProjectedSnapHit | null {
  let best: ProjectedSnapHit | null = null;
  for (const h of hits) if (!best || h.distance < best.distance) best = h;
  return best;
}

/**
 * The point on segment a→b closest to p (clamped to the segment, not the infinite line) — graphics'
 * `closestOnSegment` (S9), over this file's tuples.
 */
export function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  return fromXY(closestOnSegment2D(toXY(p), toXY(a), toXY(b)));
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Building one from a document's bodies. Split from the class so the class stays kernel-free.

/** What the builder needs of a kernel — the query half only, all of it payload-answerable. */
export interface SnapKernel {
  getVertices(shape: number): number[];
  vertexPosition(vertex: number): Vec3;
  getEdges(shape: number): number[];
  edgeMidpoint(edge: number): Vec3;
  getEdgeType(edge: number): string;
  getEdgeGeometryData(edge: number): { center?: Vec3; radius?: number };
  discretizeEdge(edge: number, segments: number): Vec3[];
}

/** How finely a projected edge is sampled. A straight edge is exact with two points. */
const CURVE_SAMPLES = 32;

/**
 * How close to the plane counts as "in it". An edge LYING in the sketch plane crosses it everywhere
 * and nowhere; treating its samples as sign changes would scatter spurious pierce points along it,
 * which is the exact case a sketch on a model face hits on every single edge of that face.
 */
const PIERCE_EPS = 1e-7;

export function buildProjectedSnapIndex(
  occ: SnapKernel,
  shapes: readonly number[],
  frame: Frame,
): ProjectedSnapIndex {
  const project = (world: Vec3): Vec2 => pointToPlane(frame, world);
  /** Signed distance from the sketch plane, positive on the normal side. */
  const height = (world: Vec3): number => V.dot(V.sub(world, frame.origin), frame.n);
  const points: { uv: Vec2; kind: ProjectedSnapKind }[] = [];
  const polylines: Vec2[][] = [];
  const seenVertex = new Set<string>();
  for (const shape of shapes) {
    for (const v of occ.getVertices(shape)) {
      const uv = project(occ.vertexPosition(v));
      // OCC reports a corner once per incident edge — a box gives 24 handles for 8 corners.
      const key = `${Math.round(uv[0] * 1e4)},${Math.round(uv[1] * 1e4)}`;
      if (seenVertex.has(key)) continue;
      seenVertex.add(key);
      points.push({ uv, kind: "modelVertex" });
    }
    for (const e of occ.getEdges(shape)) {
      const type = occ.getEdgeType(e);
      const straight = type === "line";
      points.push({ uv: project(occ.edgeMidpoint(e)), kind: "modelMidpoint" });
      // The CENTRE of a conic is a snap target you cannot reach any other way — it is not on the
      // curve, so no amount of edge sampling produces it. An ellipse has one exactly as a circle does,
      // and it was previously omitted for no reason beyond the branch only naming two types.
      if (type === "circle" || type === "arc" || type === "ellipse") {
        const geom = occ.getEdgeGeometryData(e);
        if ("center" in geom && geom.center) {
          points.push({ uv: project(geom.center), kind: "modelCenter" });
        }
      }
      const samples = occ.discretizeEdge(e, straight ? 1 : CURVE_SAMPLES);
      if (samples.length >= 2) {
        polylines.push(samples.map(project));
        for (const uv of piercePoints(samples, height, project)) {
          points.push({ uv, kind: "modelPierce" });
        }
      }
    }
  }
  return new ProjectedSnapIndex(points, polylines);
}

/** Where a sampled edge crosses the plane, by linear interpolation between straddling samples. */
function piercePoints(
  samples: readonly Vec3[],
  height: (world: Vec3) => number,
  project: (world: Vec3) => Vec2,
): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i + 1 < samples.length; i++) {
    const a = samples[i]!;
    const b = samples[i + 1]!;
    const ha = height(a);
    const hb = height(b);
    // Both ends in the plane: this segment lies IN it and has no crossing to report.
    if (Math.abs(ha) <= PIERCE_EPS && Math.abs(hb) <= PIERCE_EPS) continue;
    // An endpoint exactly on the plane is that endpoint — and it is already a vertex candidate, so
    // reporting it again here would only duplicate it. Only a genuine sign change is new information.
    if (ha === 0 || hb === 0 || ha * hb > 0) continue;
    const t = ha / (ha - hb);
    out.push(
      project([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]),
    );
  }
  return out;
}
