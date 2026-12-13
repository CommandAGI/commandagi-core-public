/**
 * SKETCH EDITING — the in-place mutations and 2D queries every sketch surface shares.
 *
 * Work item S9 of `docs/platform/GEOMETRY_2D_OPS.md` § "The sketch", moved down from
 * `app-3d-design/src/ui/model/sketch/{edit,builders,auto}.ts` (2026-09-11), where edit.ts was
 * `@ts-nocheck` cad-x code. Behaviour is unchanged; the points a caller passes in are `{x, y}`.
 *
 * Every function mutates the `Sketch` it is given (the caller clones, exactly as an editor store's
 * `updateActiveSketch` does), and ids may be pre-allocated by the caller so it can keep references
 * across a commit.
 *
 * WHAT IS NOT HERE: writing a CONSTRAINT. In app-3d-design a constraint write must first pass the solve
 * chain's check (a constraint between two points the MODEL places is a 2D→3D reverse edge), and that
 * check needs the 3D document. `insertConstraint` therefore stays there as the one writer; what moves
 * here is the pure half of auto-constraining — {@link inferAxisConstraint} says WHICH constraint a line
 * suggests, and the caller decides whether it may be written.
 */

import type { Vec2 } from "../2d/geometry.js";
import { closestOnEllipse, ellipseFrame, ellipseParam, focusFor } from "../geometry/curves/ellipse.js";
import { nurbsProblem, sampleNurbs } from "../geometry/curves/nurbs.js";
import { sampleSpline } from "../geometry/curves/spline.js";
import type { Sketch, SketchId, SketchNurbs, SketchSegment } from "./model.js";
import { emptySketch, segmentPointIds } from "./model.js";

/* ── ids ───────────────────────────────────────────────────────────────────────────────────────── */

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * A fresh entity id: `<prefix>_<10 base-36 characters>`, the shape app-3d-design's document ids have
 * always had (`pt_…`, `seg_…`, `c_…`). Ids are opaque — nothing parses them — so graphics mints its own
 * rather than taking app-3d-design's `nanoid` dependency; the one-dependency property is worth more
 * than one generator. Rejection sampling keeps the 36 characters uniform.
 */
export function newSketchId(prefix: string): SketchId {
  const out: string[] = [];
  const bytes = new Uint8Array(16);
  while (out.length < 10) {
    globalThis.crypto.getRandomValues(bytes);
    for (const b of bytes) {
      const i = b & 63;
      if (i < 36 && out.length < 10) out.push(ALPHABET[i]!);
    }
  }
  return `${prefix}_${out.join("")}`;
}

/* ── inserting entities ────────────────────────────────────────────────────────────────────────── */

export function insertPoint(s: Sketch, x: number, y: number, id: SketchId = newSketchId("pt"), fixed = false): SketchId {
  s.points[id] = { id, x, y, fixed };
  s.pointOrder.push(id);
  return id;
}

export function insertLine(s: Sketch, a: SketchId, b: SketchId, id: SketchId = newSketchId("seg")): SketchId {
  s.segments[id] = { id, type: "line", a, b };
  s.segmentOrder.push(id);
  return id;
}

export function insertCircle(s: Sketch, center: SketchId, radius: number, id: SketchId = newSketchId("seg")): SketchId {
  s.segments[id] = { id, type: "circle", center, radius };
  s.segmentOrder.push(id);
  return id;
}

export function insertArc(
  s: Sketch,
  center: SketchId,
  start: SketchId,
  end: SketchId,
  radius: number,
  id: SketchId = newSketchId("seg"),
): SketchId {
  s.segments[id] = { id, type: "arc", center, start, end, radius };
  s.segmentOrder.push(id);
  return id;
}

export function insertSpline(s: Sketch, points: SketchId[], closed = false, id: SketchId = newSketchId("seg")): SketchId {
  s.segments[id] = { id, type: "spline", points, closed };
  s.segmentOrder.push(id);
  return id;
}

/**
 * Insert a TRUE NURBS curve: `points` are the control polygon, not points on the curve.
 *
 * Validated before insertion rather than at rebuild time: a knot vector that does not match the pole
 * count produces an opaque construction error from inside a kernel's WASM naming nothing, so the sketch
 * refuses to hold one and says which rule it broke.
 */
export function insertNurbs(
  s: Sketch,
  points: SketchId[],
  nurbs: SketchNurbs,
  closed = false,
  id: SketchId = newSketchId("seg"),
): SketchId {
  const problem = nurbsProblem(nurbs, points.length);
  if (problem) throw new Error(`invalid NURBS: ${problem}`);
  s.segments[id] = { id, type: "spline", points, closed, nurbs };
  s.segmentOrder.push(id);
  return id;
}

/**
 * Insert an ELLIPSE from the form a drawing tool has — centre, semi-axes, rotation — creating the focus
 * point the model and the solver actually store. Returns the segment id; the focus id is on the segment.
 */
export function insertEllipse(
  s: Sketch,
  center: SketchId,
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  id: SketchId = newSketchId("seg"),
): SketchId {
  const c = s.points[center];
  if (!c) throw new Error(`ellipse centre point ${center} does not exist`);
  const f = focusFor({ x: c.x, y: c.y }, majorRadius, minorRadius, rotation);
  const focus = insertPoint(s, f.x, f.y);
  s.segments[id] = { id, type: "ellipse", center, focus, minorRadius: Math.min(majorRadius, minorRadius) };
  s.segmentOrder.push(id);
  return id;
}

/**
 * A rounded slot: a centreline from `a` to `b` with radius `r`, built as two straight sides and two
 * semicircular end arcs forming one CCW closed loop. Returns the four segment ids.
 */
export function insertSlot(s: Sketch, a: Vec2, b: Vec2, r: number): SketchId[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  // Left-hand (CCW) perpendicular.
  const px = -dy / len;
  const py = dx / len;
  const a1 = insertPoint(s, a.x + px * r, a.y + py * r);
  const a2 = insertPoint(s, a.x - px * r, a.y - py * r);
  const b1 = insertPoint(s, b.x + px * r, b.y + py * r);
  const b2 = insertPoint(s, b.x - px * r, b.y - py * r);
  const ca = insertPoint(s, a.x, a.y);
  const cb = insertPoint(s, b.x, b.y);
  // CCW boundary: bottom side, end arc at B, top side, end arc at A.
  return [
    insertLine(s, a2, b2),
    insertArc(s, cb, b2, b1, r),
    insertLine(s, b1, a1),
    insertArc(s, ca, a1, a2, r),
  ];
}

/* ── moving and deleting ───────────────────────────────────────────────────────────────────────── */

/**
 * Delete a point, segment or constraint. Deleting a point deletes every segment that references it;
 * any deletion then drops every constraint that names something no longer there.
 */
export function deleteEntity(s: Sketch, id: SketchId): void {
  if (s.points[id]) {
    delete s.points[id];
    s.pointOrder = s.pointOrder.filter((p) => p !== id);
    for (const segId of [...s.segmentOrder]) {
      const seg = s.segments[segId];
      if (seg && segmentPointIds(seg).includes(id)) deleteEntity(s, segId);
    }
  } else if (s.segments[id]) {
    delete s.segments[id];
    s.segmentOrder = s.segmentOrder.filter((x) => x !== id);
  } else if (s.constraints[id]) {
    delete s.constraints[id];
    s.constraintOrder = s.constraintOrder.filter((x) => x !== id);
  }
  s.constraintOrder = s.constraintOrder.filter((cid) => {
    const c = s.constraints[cid];
    if (!c) return false;
    const ok = c.entities.every((e) => s.points[e] || s.segments[e]);
    if (!ok) delete s.constraints[cid];
    return ok;
  });
}

/* ── hit-testing, in the sketch's own coordinates ──────────────────────────────────────────────── */

/** The point nearest (x, y) strictly within `tol`, or null. */
export function nearestPoint(s: Sketch, x: number, y: number, tol: number): SketchId | null {
  let best: SketchId | null = null;
  let bestD = tol;
  for (const id of s.pointOrder) {
    const p = s.points[id];
    if (!p) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestD) {
      bestD = d;
      best = id;
    }
  }
  return best;
}

/**
 * The segment nearest (x, y) strictly within `tol`, or null. Circles and arcs measure radially (an arc
 * is pickable along its whole circle, as it always was); ellipses measure to the TRUE closest point,
 * clamped to an elliptical arc's own span.
 */
export function nearestSegment(s: Sketch, x: number, y: number, tol: number): SketchId | null {
  let best: SketchId | null = null;
  let bestD = tol;
  for (const id of s.segmentOrder) {
    const seg = s.segments[id];
    if (!seg) continue;
    const d = segmentDistance(s, seg, x, y);
    if (d < bestD) {
      bestD = d;
      best = id;
    }
  }
  return best;
}

function segmentDistance(s: Sketch, seg: SketchSegment, x: number, y: number): number {
  switch (seg.type) {
    case "line": {
      const a = s.points[seg.a];
      const b = s.points[seg.b];
      return a && b ? pointSegDist(x, y, a.x, a.y, b.x, b.y) : Infinity;
    }
    case "circle":
    case "arc": {
      const c = s.points[seg.center];
      return c ? Math.abs(Math.hypot(x - c.x, y - c.y) - seg.radius) : Infinity;
    }
    case "spline": {
      const ctrl: Vec2[] = [];
      for (const pid of seg.points) {
        const p = s.points[pid];
        if (p) ctrl.push({ x: p.x, y: p.y });
      }
      if (ctrl.length < 2) return Infinity;
      const poly = seg.nurbs ? sampleNurbs(ctrl, seg.nurbs) : sampleSpline(ctrl, seg.closed);
      let d = Infinity;
      for (let i = 0; i + 1 < poly.length; i++) {
        d = Math.min(d, pointSegDist(x, y, poly[i]!.x, poly[i]!.y, poly[i + 1]!.x, poly[i + 1]!.y));
      }
      return d;
    }
    case "ellipse":
    case "ellipseArc": {
      // The true closest point, not the radial projection: beside a flat ellipse the nearest point can
      // be most of a quadrant away from where the radius through the cursor crosses it.
      const c = s.points[seg.center];
      const f = s.points[seg.focus];
      if (!c || !f) return Infinity;
      const frame = ellipseFrame({ x: c.x, y: c.y }, { x: f.x, y: f.y }, seg.minorRadius);
      let q = closestOnEllipse(frame, { x, y });
      if (seg.type === "ellipseArc") {
        // Clamp to the arc's own span, or the missing part of the conic is still pickable.
        const st = s.points[seg.start];
        const en = s.points[seg.end];
        if (st && en) {
          const t0 = ellipseParam(frame, st);
          let t1 = ellipseParam(frame, en);
          if (t1 <= t0) t1 += Math.PI * 2;
          let t = ellipseParam(frame, q);
          while (t < t0) t += Math.PI * 2;
          if (t > t1) {
            const dStart = Math.hypot(st.x - x, st.y - y);
            const dEnd = Math.hypot(en.x - x, en.y - y);
            q = dStart <= dEnd ? { x: st.x, y: st.y } : { x: en.x, y: en.y };
          }
        }
      }
      return Math.hypot(q.x - x, q.y - y);
    }
  }
}

function pointSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/* ── ready-made sketches ───────────────────────────────────────────────────────────────────────── */

/** A closed rectangle, centred on (or with a corner at) the origin. Its corners are fixed. */
export function rectangleSketch(width: number, height: number, centered = true): Sketch {
  const s = emptySketch();
  const x0 = centered ? -width / 2 : 0;
  const y0 = centered ? -height / 2 : 0;
  const ids = [
    insertPoint(s, x0, y0, undefined, true),
    insertPoint(s, x0 + width, y0, undefined, true),
    insertPoint(s, x0 + width, y0 + height, undefined, true),
    insertPoint(s, x0, y0 + height, undefined, true),
  ];
  ids.forEach((a, i) => insertLine(s, a, ids[(i + 1) % 4]!));
  return s;
}

/** A single circle at (cx, cy) with a fixed centre. */
export function circleSketch(cx: number, cy: number, radius: number): Sketch {
  const s = emptySketch();
  addCircleTo(s, cx, cy, radius);
  return s;
}

/** Circles of one radius at each centre — bolt patterns and hole arrays. */
export function circleGridSketch(centers: readonly (readonly [number, number])[], radius: number): Sketch {
  const s = emptySketch();
  for (const [cx, cy] of centers) addCircleTo(s, cx, cy, radius);
  return s;
}

/** Append a circle with a fixed centre to an existing sketch. */
export function addCircleTo(s: Sketch, cx: number, cy: number, radius: number): void {
  insertCircle(s, insertPoint(s, cx, cy, undefined, true), radius);
}

/* ── the pure half of auto-constraining ────────────────────────────────────────────────────────── */

/**
 * Which axis constraint a just-drawn line SUGGESTS: `horizontal` or `vertical` when it lies within
 * `tolRad` of that axis and carries neither already, else null. "Infer as you draw", the pure half —
 * whether the suggestion may be WRITTEN is the caller's check (in app-3d-design, the solve chain's).
 */
export function inferAxisConstraint(
  s: Sketch,
  segId: SketchId,
  tolRad = (4 * Math.PI) / 180,
): "horizontal" | "vertical" | null {
  const seg = s.segments[segId];
  if (!seg || seg.type !== "line") return null;
  const already = Object.values(s.constraints).some(
    (c) => (c.kind === "horizontal" || c.kind === "vertical") && c.entities.includes(segId),
  );
  if (already) return null;
  const a = s.points[seg.a];
  const b = s.points[seg.b];
  if (!a || !b) return null;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.hypot(dx, dy) < 1e-6) return null;
  const ang = Math.atan2(dy, dx); // (-π, π]
  const horiz = Math.min(Math.abs(ang), Math.abs(Math.abs(ang) - Math.PI));
  const vert = Math.abs(Math.abs(ang) - Math.PI / 2);
  return horiz < tolRad ? "horizontal" : vert < tolRad ? "vertical" : null;
}
