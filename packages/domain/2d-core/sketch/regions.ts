/**
 * CLOSED REGIONS — a solved sketch's profile regions: an outer loop plus the hole loops nested in it.
 *
 * Family 3's `closedRegions` (`docs/platform/GEOMETRY_2D_OPS.md`, work item S6), moved down from
 * `app-3d-design/src/ui/model/sketch/loops.ts` (2026-09-11) where it was `@ts-nocheck` cad-x code.
 * The algorithm, the sample counts and the loop order are unchanged, so a profile that extruded before
 * extrudes identically; the points are `{x, y}` instead of `[x, y]` tuples.
 *
 * ── WHY THIS TAKES A SKETCH AND IS NOT A GEOMETRY-REGISTRY OP ────────────────────────────────────────
 *
 * The registry's 1D value is a `Chain` of lines and arcs with its vertices by POSITION. Loop detection
 * needs two things a chain cannot carry: TOPOLOGY by identity (two segments are joined because they
 * name the same point id — a coincidence the solver made exact — not because two floats are close),
 * and EXACT CURVES (a NURBS arrives at the kernel with its poles, knots and weights; an ellipse with its
 * frame). Flattening a sketch into chains first would throw both away and then re-derive the first by
 * tolerance, which is how "these two ends almost touch" becomes a profile. So this reads the document.
 *
 * Strategy: each connected component of line/arc/ellipse-arc/open-spline segments that forms a single
 * cycle (every vertex degree 2, as many edges as vertices) and that nothing crosses is one loop; a circle, an
 * ellipse or a spline that closes on itself is a loop alone. Segments that cross, branch or touch are a planar
 * arrangement (`./arrangement.ts`): lines, arcs and circles are cut at their crossings, and each bounded face of
 * the pieces is a loop, each piece naming the segment it was cut from (`src`). Loops then nest by containment of
 * a representative point, and a loop at odd depth is a hole of its parent. The single-cycle path is kept for
 * the loops that need no arrangement, so a profile that extruded before extrudes identically.
 */

import type { Vec2 } from "../2d/geometry.js";
import type { EllipseFrame } from "../geometry/curves/ellipse.js";
import { ellipseFrame, ellipsePoint, sampleEllipse, sampleEllipseArc } from "../geometry/curves/ellipse.js";
import type { NurbsSpec } from "../geometry/curves/nurbs.js";
import { sampleNurbs } from "../geometry/curves/nurbs.js";
import { sampleSpline } from "../geometry/curves/spline.js";
import { ringArea } from "../geometry/measure.js";
import type { Sketch, SketchId, SketchSegment } from "./model.js";
import { arrange, type Curve, type Face, type Piece } from "./arrangement.js";

/** One boundary edge of a profile loop, with its exact geometry. */
export type ProfileEdge = ProfileEdgeShape & {
  /** The id of the sketch segment this edge was made from; a piece of a split segment names the segment it was cut from. */
  src?: SketchId;
};

type ProfileEdgeShape =
  | { type: "line"; a: Vec2; b: Vec2 }
  /** CCW from `start` to `end` about `center`; the radius is |start - center|. */
  | { type: "arc"; center: Vec2; start: Vec2; end: Vec2 }
  | { type: "circle"; center: Vec2; radius: number }
  /**
   * A freeform curve. `pts` is always the tessellation — containment, area and nesting are decided on
   * it. `nurbs`, when present, is the EXACT definition `pts` was sampled from, and is what a kernel is
   * handed: a curve that arrives with its poles, knots and weights is built as itself rather than
   * re-fitted through its own samples.
   */
  | { type: "spline"; pts: Vec2[]; nurbs?: { poles: Vec2[]; spec: NurbsSpec } }
  | { type: "ellipse"; frame: EllipseFrame }
  | { type: "ellipseArc"; frame: EllipseFrame; start: Vec2; end: Vec2 };

export type ProfileLoop = ProfileEdge[];

/** An outer boundary and the loops that are holes in it. */
export interface ProfileRegion {
  outer: ProfileLoop;
  holes: ProfileLoop[];
  /**
   * A stable name for the region, built from the ids of the segments of its outer loop ({@link regionRef}).
   * It does not change when an unrelated segment is added, a hole is added to the region, or the loop is
   * walked from another corner, so a feature in code can name the region by it. When two regions are made of
   * the same segments (a line across a circle cuts it into two halves of "disc+line"), each names the pieces
   * of the segments the arrangement cut, counted from the segment's start (a circle's from angle 0):
   * "disc[0]+line[1]" and "disc[1]+line[1]".
   */
  ref: string;
  /** The outer loop as a polygon, and each hole's: what a point is tested against ({@link regionAt}). */
  outline: Vec2[];
  holeOutlines: Vec2[][];
}

/** The reference of a loop: the ids of the segments it was made from, each once, sorted, joined by "+". */
export function regionRef(loop: ProfileLoop): string {
  return [...new Set(loop.flatMap((e) => (e.src === undefined ? [] : [e.src])))].sort().join("+");
}

/**
 * The index of the smallest region that holds the point, or -1. A hole is not in its region: with `islands`
 * (`closedRegions(sketch, { islands: true })`) the hole is a region of its own, and a point in it picks that one.
 */
export function regionAt(regions: readonly ProfileRegion[], point: Vec2): number {
  let best = -1;
  let bestArea = Infinity;
  for (const [i, r] of regions.entries()) {
    if (!pointInPoly(point, r.outline) || r.holeOutlines.some((h) => pointInPoly(point, h))) continue;
    const area = ringArea(r.outline);
    if (area < bestArea) {
      best = i;
      bestArea = area;
    }
  }
  return best;
}

/**
 * The polyline for any profile edge, both endpoints included.
 *
 * One implementation, because there were two: region nesting tessellated a loop and path sweeping
 * tessellated the same shapes again, and adding a curve type to one of them is how the two drift.
 */
export function profileEdgePolyline(e: ProfileEdge): Vec2[] {
  switch (e.type) {
    case "line":
      return [e.a, e.b];
    case "spline":
      return e.pts.slice();
    case "circle": {
      const out: Vec2[] = [];
      const n = 48;
      for (let i = 0; i <= n; i++) {
        const t = (Math.PI * 2 * i) / n;
        out.push({ x: e.center.x + Math.cos(t) * e.radius, y: e.center.y + Math.sin(t) * e.radius });
      }
      return out;
    }
    case "ellipse": {
      const out = sampleEllipse(e.frame, 64);
      out.push(ellipsePoint(e.frame, 0));
      return out;
    }
    case "ellipseArc":
      return sampleEllipseArc(e.frame, e.start, e.end, 32);
    case "arc":
      return sampleArc(e.center, e.start, e.end, 24, true);
  }
}

/**
 * Every closed profile region in a (solved) sketch. Construction geometry is ignored; an open chain encloses
 * nothing, and a spur or a dangling segment is no edge of the region it stands in. Segments that cross cut
 * each other: two lines across a rectangle make four regions.
 *
 * With `islands`, a loop at odd depth (a hole) is also a region of its own, after all the others: the
 * area inside it less the loops nested in it. A circle inside a rectangle is then two regions, the
 * rectangle with its hole (index 0, as without `islands`) and the circle (index 1), so either can be
 * extruded alone. The indices of the regions without `islands` do not change.
 */
export function closedRegions(sketch: Sketch, options: { islands?: boolean } = {}): ProfileRegion[] {
  const arranged = arrangedLoops(sketch);
  const loops: RawLoop[] = [...arranged.loops];

  // Circles, ellipses and self-closing splines → standalone loops.
  for (const id of sketch.segmentOrder) {
    const s = sketch.segments[id];
    if (!s || s.construction || arranged.taken.has(id)) continue;
    if (s.type === "circle") {
      const c = sketch.points[s.center];
      if (!c) continue;
      const center: Vec2 = { x: c.x, y: c.y };
      const poly = sampleCircle(center, s.radius);
      loops.push({ edges: [{ type: "circle", center, radius: s.radius, src: sourceOf(s) }], poly, area: ringArea(poly) });
    } else if (s.type === "spline" && splineFormsALoop(sketch, s)) {
      const ctrl: Vec2[] = [];
      for (const pid of s.points) {
        const p = sketch.points[pid];
        if (p) ctrl.push({ x: p.x, y: p.y });
      }
      if (ctrl.length < 3) continue;
      const edge = { ...splineEdge(ctrl, s.nurbs, true), src: sourceOf(s) };
      loops.push({ edges: [edge], poly: edge.pts, area: ringArea(edge.pts) });
    } else if (s.type === "ellipse") {
      // A closed conic is its own loop, exactly as a circle is.
      const frame = frameOf(sketch, s);
      if (!frame) continue;
      const poly = sampleEllipse(frame, 64);
      loops.push({ edges: [{ type: "ellipse", frame, src: sourceOf(s) }], poly, area: ringArea(poly) });
    }
  }

  // Line/arc/ellipse-arc/open-spline chains → cycles via connected components.
  const adj = new Map<SketchId, { seg: SketchId; other: SketchId }[]>();
  const segEndpoints = new Map<SketchId, [SketchId, SketchId]>();
  const join = (segId: SketchId, a: SketchId, b: SketchId) => {
    for (const [p, other] of [
      [a, b],
      [b, a],
    ] as const) {
      let list = adj.get(p);
      if (!list) adj.set(p, (list = []));
      list.push({ seg: segId, other });
    }
    segEndpoints.set(segId, [a, b]);
  };
  for (const id of sketch.segmentOrder) {
    const s = sketch.segments[id];
    if (!s || s.construction || arranged.taken.has(id)) continue;
    if (s.type === "line") join(id, s.a, s.b);
    else if (s.type === "arc" || s.type === "ellipseArc") join(id, s.start, s.end);
    else if (s.type === "spline" && !splineFormsALoop(sketch, s) && s.points.length >= 2) {
      join(id, s.points[0]!, s.points[s.points.length - 1]!);
    }
  }

  const visitedSeg = new Set<SketchId>();
  for (const startSeg of segEndpoints.keys()) {
    if (visitedSeg.has(startSeg)) continue;
    // Collect the connected component of segments.
    const compSegs = new Set<SketchId>();
    const compPts = new Set<SketchId>();
    const stack = [startSeg];
    while (stack.length) {
      const sg = stack.pop()!;
      if (compSegs.has(sg)) continue;
      compSegs.add(sg);
      for (const p of segEndpoints.get(sg)!) {
        compPts.add(p);
        for (const nb of adj.get(p) ?? []) if (!compSegs.has(nb.seg)) stack.push(nb.seg);
      }
    }
    for (const sg of compSegs) visitedSeg.add(sg);

    // A single closed cycle requires every vertex degree 2 and |edges| == |vertices|.
    const isCycle =
      compSegs.size === compPts.size &&
      [...compPts].every((p) => (adj.get(p)?.filter((e) => compSegs.has(e.seg)).length ?? 0) === 2);
    if (!isCycle) continue;

    const walked = orderCycle(sketch, compSegs, adj, segEndpoints);
    if (!walked) continue;
    const ordered = walked.edges;
    const poly = tessellateLoop(ordered, walked.reversed);
    if (poly.length < 3) continue;
    loops.push({ edges: ordered, poly, area: ringArea(poly) });
  }

  return nestLoops(loops, options.islands === true, arranged.boundaries);
}

/* ── internals ─────────────────────────────────────────────────────────────────────────────────── */

interface RawLoop {
  edges: ProfileLoop;
  /** Tessellated boundary polygon, for area and containment. */
  poly: Vec2[];
  /** Absolute area. */
  area: number;
  /** An arrangement face's connected piece of the drawing: faces of one group never hold each other. */
  group?: number;
  /** Each edge's piece, `src[index]` where the arrangement cut its segment: what tells two regions of the same segments apart. */
  names?: string[];
  /** A point inside the loop, when its centroid may not be (an arrangement face is often concave). */
  probe?: Vec2;
}

/**
 * The loops of the segments that cross, branch or touch, from their planar arrangement, and the segments they take:
 * the rest are found as single cycles, as before. `boundaries` is each arranged group's outer boundary, the hole a
 * group of several faces makes in the loop around it.
 */
function arrangedLoops(sketch: Sketch): { loops: RawLoop[]; boundaries: Map<number, RawLoop>; taken: Set<SketchId> } {
  const ids: SketchId[] = [];
  const curves: Curve[] = [];
  const fixed = new Map<number, ProfileEdgeShape>();
  let extent = 1;
  const at = (id: SketchId): Vec2 | null => {
    const p = sketch.points[id];
    if (!p) return null;
    extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y));
    return { x: p.x, y: p.y };
  };
  for (const id of sketch.segmentOrder) {
    const s = sketch.segments[id];
    if (!s || s.construction) continue;
    let curve: Curve | null = null;
    if (s.type === "line") {
      const a = at(s.a), b = at(s.b);
      if (a && b) curve = { kind: "line", a, b, ends: [s.a, s.b] };
    } else if (s.type === "arc") {
      const center = at(s.center), start = at(s.start), end = at(s.end);
      if (center && start && end) curve = { kind: "arc", center, start, end, ends: [s.start, s.end] };
    } else if (s.type === "circle") {
      const center = at(s.center);
      if (center) {
        extent = Math.max(extent, Math.abs(center.x) + s.radius, Math.abs(center.y) + s.radius);
        curve = { kind: "circle", center, radius: s.radius };
      }
    } else if (s.type === "ellipseArc" || (s.type === "spline" && !splineFormsALoop(sketch, s) && s.points.length >= 2)) {
      const shape = edgeGeometry(sketch, id);
      const ends: [SketchId, SketchId] = s.type === "ellipseArc" ? [s.start, s.end] : [s.points[0]!, s.points[s.points.length - 1]!];
      if (shape) {
        fixed.set(curves.length, shape);
        curve = { kind: "fixed", pts: profileEdgePolyline(shape), ends };
      }
    }
    if (!curve) continue;
    ids.push(id);
    curves.push(curve);
  }
  const none = { loops: [], boundaries: new Map<number, RawLoop>(), taken: new Set<SketchId>() };
  if (curves.length < 2) return none;
  const arr = arrange(curves, 1e-8 * extent);
  const taken = new Set(ids.filter((_, i) => !arr.plain[i]));
  if (!taken.size) return none;

  const edgeOf = (p: Piece): ProfileEdge => {
    const src = sourceOf(sketch.segments[ids[p.curve]!]!);
    const s = p.shape;
    if (s.kind === "line") return { type: "line", a: s.a, b: s.b, src };
    if (s.kind === "arc") return { type: "arc", center: s.center, start: s.start, end: s.end, src };
    if (s.kind === "circle") return { type: "circle", center: s.center, radius: s.radius, src };
    return { ...fixed.get(p.curve)!, src };
  };
  const loopOf = (f: Face): RawLoop => {
    const pieces = f.edges.map((e) => arr.pieces[e.piece]!);
    return {
      edges: pieces.map(edgeOf),
      poly: f.poly,
      area: f.area,
      group: f.group,
      names: pieces.map((p) => {
        const src = sourceOf(sketch.segments[ids[p.curve]!]!);
        return arr.cut[p.curve] ? `${src}[${p.index}]` : src;
      }),
      probe: interiorPoint(f.poly),
    };
  };
  const ours = (f: Face) => f.edges.every((e) => !arr.plain[arr.pieces[e.piece]!.curve]);
  const boundaries = new Map<number, RawLoop>();
  for (const [g, f] of arr.outer) if (ours(f)) boundaries.set(g, loopOf(f));
  return { loops: arr.faces.filter(ours).map(loopOf), boundaries, taken };
}

/** A point inside a counter-clockwise polygon: just left of the middle of one of its longest edges. */
function interiorPoint(poly: readonly Vec2[]): Vec2 {
  const order = poly.map((_, i) => i).sort((i, j) => edgeLength(poly, j) - edgeLength(poly, i));
  for (const i of order.slice(0, 8)) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    const len = edgeLength(poly, i);
    if (!(len > 0)) continue;
    for (const f of [1e-2, 1e-4, 1e-6]) {
      const d = len * f;
      const probe = { x: (p.x + q.x) / 2 - ((q.y - p.y) / len) * d, y: (p.y + q.y) / 2 + ((q.x - p.x) / len) * d };
      if (pointInPoly(probe, poly)) return probe;
    }
  }
  return representativePoint({ edges: [], poly: [...poly], area: 0 });
}

const edgeLength = (poly: readonly Vec2[], i: number) => {
  const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
  return Math.hypot(q.x - p.x, q.y - p.y);
};

type SplineSegment = Extract<SketchSegment, { type: "spline" }>;

const sourceOf = (s: SketchSegment): SketchId => s.of ?? s.id;

/**
 * The tessellation of a sketch spline and the exact NURBS beside it when it has one. The pairing is
 * the invariant: `pts` must be a sample OF `nurbs`, never of something else.
 */
function splineEdge(
  ctrl: Vec2[],
  nurbs: NurbsSpec | undefined,
  closed: boolean,
): Extract<ProfileEdgeShape, { type: "spline" }> {
  if (nurbs) return { type: "spline", pts: sampleNurbs(ctrl, nurbs), nurbs: { poles: ctrl, spec: nurbs } };
  return { type: "spline", pts: sampleSpline(ctrl, closed) };
}

/**
 * Does this spline close on itself? `closed` is the AUTHORED intent and answers for a Catmull-Rom
 * spline. For a NURBS it is not the whole answer: a periodic curve, or a clamped one whose last pole
 * repeats its first — exactly how an exact circle is written as a rational quadratic — is a closed loop
 * whatever the flag says. Asking only the flag drew such a curve and then extruded it to nothing.
 */
function splineFormsALoop(sketch: Sketch, s: SplineSegment): boolean {
  if (s.closed) return true;
  if (!s.nurbs) return false;
  if (s.nurbs.periodic) return true;
  const first = sketch.points[s.points[0]!];
  const last = sketch.points[s.points[s.points.length - 1]!];
  if (!first || !last) return false;
  return Math.hypot(first.x - last.x, first.y - last.y) <= 1e-9;
}

/** The ellipse frame for an `ellipse`/`ellipseArc` segment, or null if its points are missing. */
function frameOf(sketch: Sketch, s: { center: SketchId; focus: SketchId; minorRadius: number }): EllipseFrame | null {
  const c = sketch.points[s.center];
  const f = sketch.points[s.focus];
  if (!c || !f) return null;
  return ellipseFrame({ x: c.x, y: c.y }, { x: f.x, y: f.y }, s.minorRadius);
}

/** Walk a degree-2 component into an ordered loop of edges. */
function orderCycle(
  sketch: Sketch,
  compSegs: Set<SketchId>,
  adj: Map<SketchId, { seg: SketchId; other: SketchId }[]>,
  segEndpoints: Map<SketchId, [SketchId, SketchId]>,
): { edges: ProfileLoop; reversed: boolean[] } | null {
  const startSeg = [...compSegs][0]!;
  let prevPt = segEndpoints.get(startSeg)![0];
  let curSeg = startSeg;
  const out: ProfileLoop = [];
  // Whether the walk runs an edge from its end to its start: the edge keeps its own direction (an arc is CCW from
  // start to end), the polygon of the loop follows the walk.
  const reversed: boolean[] = [];
  const used = new Set<SketchId>();
  for (let guard = 0; guard < compSegs.size + 1; guard++) {
    used.add(curSeg);
    const [a, b] = segEndpoints.get(curSeg)!;
    const nextPt = prevPt === a ? b : a;
    const shape = edgeGeometry(sketch, curSeg);
    if (!shape) return null;
    out.push({ ...shape, src: sourceOf(sketch.segments[curSeg]!) });
    reversed.push(prevPt !== a);
    const next = (adj.get(nextPt) ?? []).find((e) => compSegs.has(e.seg) && !used.has(e.seg));
    if (!next) break;
    curSeg = next.seg;
    prevPt = nextPt;
  }
  return used.size === compSegs.size ? { edges: out, reversed } : null;
}

/**
 * A chain member's exact geometry, or null when a point it names is missing (the loop is then not a
 * region — the untyped original dereferenced the missing point and threw).
 */
function edgeGeometry(sketch: Sketch, segId: SketchId): ProfileEdgeShape | null {
  const s = sketch.segments[segId]!;
  const at = (id: SketchId): Vec2 | null => {
    const p = sketch.points[id];
    return p ? { x: p.x, y: p.y } : null;
  };
  switch (s.type) {
    case "line": {
      const a = at(s.a);
      const b = at(s.b);
      return a && b ? { type: "line", a, b } : null;
    }
    case "spline": {
      const ctrl: Vec2[] = [];
      for (const pid of s.points) {
        const p = at(pid);
        if (!p) return null;
        ctrl.push(p);
      }
      return splineEdge(ctrl, s.nurbs, false);
    }
    case "ellipseArc": {
      const frame = frameOf(sketch, s);
      const start = at(s.start);
      const end = at(s.end);
      return frame && start && end ? { type: "ellipseArc", frame, start, end } : null;
    }
    case "arc": {
      const center = at(s.center);
      const start = at(s.start);
      const end = at(s.end);
      return center && start && end ? { type: "arc", center, start, end } : null;
    }
    case "ellipse":
    case "circle":
      // Closed curves are standalone loops and never chain members.
      return null;
  }
}

function nestLoops(loops: RawLoop[], islands: boolean, boundaries: ReadonlyMap<number, RawLoop>): ProfileRegion[] {
  // Sort by area ascending so the smallest enclosing parent is found.
  const sorted = [...loops].sort((a, b) => a.area - b.area);
  const parent = new Array<number>(sorted.length).fill(-1);
  for (let i = 0; i < sorted.length; i++) {
    const me = sorted[i]!;
    const probe = me.probe ?? representativePoint(me);
    let best = -1;
    let bestArea = Infinity;
    for (let j = 0; j < sorted.length; j++) {
      const other = sorted[j]!;
      if (i === j || other.area <= me.area) continue;
      // Faces of one arrangement lie side by side, never one in another.
      if (me.group !== undefined && other.group === me.group) continue;
      if (pointInPoly(probe, other.poly) && other.area < bestArea) {
        best = j;
        bestArea = other.area;
      }
    }
    parent[i] = best;
  }
  const depth = (i: number): number => (parent[i] === -1 ? 0 : 1 + depth(parent[i]!));
  const taken: number[] = [];
  for (let i = 0; i < sorted.length; i++) if (depth(i) % 2 === 0) taken.push(i); // odd depth = hole
  if (islands) for (let i = 0; i < sorted.length; i++) if (depth(i) % 2 !== 0) taken.push(i);
  const regions = taken.map((i) => regionOf(sorted, parent, i, boundaries));
  // Two regions of the same segments are told apart by the pieces their edges are.
  const seen = new Map<string, number>();
  for (const r of regions) seen.set(r.ref, (seen.get(r.ref) ?? 0) + 1);
  taken.forEach((i, k) => {
    if (seen.get(regions[k]!.ref)! > 1) regions[k]!.ref = [...new Set(sorted[i]!.names ?? sorted[i]!.edges.map((e) => e.src ?? ""))].sort().join("+");
  });
  return regions;
}

function regionOf(sorted: RawLoop[], parent: number[], i: number, boundaries: ReadonlyMap<number, RawLoop>): ProfileRegion {
  const inside = sorted.filter((_, j) => parent[j] === i);
  // The faces of one arrangement inside this loop are one hole: the group's outer boundary.
  const holes: RawLoop[] = [];
  const groups = new Set<number>();
  for (const h of inside) {
    const many = h.group !== undefined && inside.filter((o) => o.group === h.group).length > 1 && boundaries.has(h.group);
    if (!many) holes.push(h);
    else if (!groups.has(h.group!)) {
      groups.add(h.group!);
      holes.push(boundaries.get(h.group!)!);
    }
  }
  return {
    outer: sorted[i]!.edges,
    holes: holes.map((h) => h.edges),
    ref: regionRef(sorted[i]!.edges),
    outline: sorted[i]!.poly,
    holeOutlines: holes.map((h) => h.poly),
  };
}

function sampleCircle(center: Vec2, r: number, n = 48): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    out.push({ x: center.x + Math.cos(t) * r, y: center.y + Math.sin(t) * r });
  }
  return out;
}

function tessellateLoop(loop: ProfileLoop, reversed: boolean[] = []): Vec2[] {
  const pts: Vec2[] = [];
  for (const [i, e] of loop.entries()) {
    if (reversed[i]) {
      // Walked from its end: its points run backwards and stop short of its start, which the next edge supplies.
      pts.push(...profileEdgePolyline(e).reverse().slice(0, -1));
      continue;
    }
    switch (e.type) {
      case "line":
        pts.push(e.a);
        break;
      case "circle":
        pts.push(...sampleCircle(e.center, e.radius));
        break;
      case "spline":
        pts.push(...e.pts);
        break;
      case "ellipse":
        pts.push(...sampleEllipse(e.frame, 64));
        break;
      case "ellipseArc":
        pts.push(...sampleEllipseArc(e.frame, e.start, e.end, 32));
        break;
      case "arc":
        pts.push(...sampleArc(e.center, e.start, e.end));
        break;
    }
  }
  return pts;
}

/**
 * CCW sweep from start to end, on the START radius: `n` samples with the end EXCLUDED (a loop's next
 * edge supplies it), or `n + 1` with it included (a standalone polyline).
 */
function sampleArc(center: Vec2, start: Vec2, end: Vec2, n = 16, includeEnd = false): Vec2[] {
  const r = Math.hypot(start.x - center.x, start.y - center.y);
  const a0 = Math.atan2(start.y - center.y, start.x - center.x);
  let a1 = Math.atan2(end.y - center.y, end.x - center.x);
  if (a1 <= a0) a1 += Math.PI * 2;
  const out: Vec2[] = [];
  for (let i = 0; includeEnd ? i <= n : i < n; i++) {
    const t = a0 + ((a1 - a0) * i) / n;
    out.push({ x: center.x + Math.cos(t) * r, y: center.y + Math.sin(t) * r });
  }
  return out;
}

/** Centroid of the tessellated polygon; inside for convex and most practical concave profiles. */
function representativePoint(loop: RawLoop): Vec2 {
  let x = 0;
  let y = 0;
  for (const p of loop.poly) {
    x += p.x;
    y += p.y;
  }
  return { x: x / loop.poly.length, y: y / loop.poly.length };
}

function pointInPoly(pt: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const { x: xi, y: yi } = poly[i]!;
    const { x: xj, y: yj } = poly[j]!;
    if (yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
