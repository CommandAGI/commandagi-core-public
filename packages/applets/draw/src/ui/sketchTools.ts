// Draw — the SKETCH tools: pointer gestures that build `@commandagi/2d-core` sketch entities.
//
// Pure (no React, no DOM): a gesture is a value, a click advances it, and a step either commits an
// edited sketch or carries the gesture on. Every edit is graphics' own (`insertPoint`, `insertLine`,
// `insertArc`, …), and every preview is drawn by graphics' one sampling (`sketchSegmentSamples` over a
// scratch copy), so what the rubber band shows is what the commit makes. Coordinates are the SKETCH's
// (Y up, sketch units); the editor maps them to the page with `sketchToPage`.
//
// Two things a sketcher expects and this does:
//   • picking an EXISTING point reuses it — so a line drawn from a corner shares that corner, which is a
//     coincidence by construction rather than a constraint to solve;
//   • a line drawn within a few degrees of an axis gets `horizontal`/`vertical` (graphics'
//     `inferAxisConstraint`, the pure half of "infer as you draw").

import {
  inferAxisConstraint,
  insertArc,
  insertCircle,
  insertLine,
  insertPoint,
  insertSpline,
  nearestPoint,
  nearestSegment,
  newSketchId,
  sketchSegmentSamples,
  sketchSnapCandidates,
  emptySketch,
  type Sketch,
  type SketchId,
} from "@commandagi/2d-core/sketch";
import type { Vec2 } from "../types.js";
import { cloneSketch } from "../graph/sketch.js";

/** The sub-tools of the one `sketch` rail entry (`./modes.ts` declares their labels and icons). */
export type SketchToolId = "line" | "rect" | "circle" | "arc" | "spline" | "point";

/** Where a click landed: an existing point it snapped onto (`id`), or a fresh position. */
export interface SketchPick {
  id: SketchId | null;
  at: Vec2;
}

/** A gesture in progress. */
export interface SketchGesture {
  tool: SketchToolId;
  picks: SketchPick[];
  /** A line chain's first point, so clicking it again closes the chain. */
  chainStart?: SketchId;
}

export interface SketchStep {
  /** The edited sketch when this step committed geometry; `null` when it only advanced the gesture. */
  sketch: Sketch | null;
  /** The gesture after this step; `null` when it ended. */
  gesture: SketchGesture | null;
  /** Ids this step created, so the editor can select what was just drawn. */
  created: SketchId[];
}

const NOTHING = (gesture: SketchGesture | null): SketchStep => ({ sketch: null, gesture, created: [] });
const EPS = 1e-9;

/**
 * Resolve a cursor to a pick: the nearest existing point within `tol` (sketch units), else a line's
 * midpoint within `tol` (as a position — a midpoint is not a point the sketch has), else the cursor.
 */
export function pickAt(sketch: Sketch, at: Vec2, tol: number): SketchPick {
  const id = nearestPoint(sketch, at.x, at.y, tol);
  if (id) {
    const p = sketch.points[id]!;
    return { id, at: { x: p.x, y: p.y } };
  }
  for (const c of sketchSnapCandidates(sketch, { points: false, midpoints: true })) {
    if (Math.hypot(c.at.x - at.x, c.at.y - at.y) < tol) return { id: null, at: c.at };
  }
  return { id: null, at };
}

/** The entity under the cursor for SELECTION: a point first (they sit on segments), else a segment. */
export function entityAt(sketch: Sketch, at: Vec2, tol: number): SketchId | null {
  return nearestPoint(sketch, at.x, at.y, tol) ?? nearestSegment(sketch, at.x, at.y, tol);
}

function pointOf(s: Sketch, pick: SketchPick, created: SketchId[], construction = false): SketchId {
  if (pick.id && s.points[pick.id]) return pick.id;
  const id = insertPoint(s, pick.at.x, pick.at.y);
  if (construction) s.points[id]!.construction = true;
  created.push(id);
  return id;
}

function constrain(s: Sketch, kind: "horizontal" | "vertical", seg: SketchId): void {
  const id = newSketchId("c");
  s.constraints[id] = { id, kind, entities: [seg] };
  s.constraintOrder.push(id);
}

const samePlace = (a: SketchPick, b: SketchPick): boolean =>
  (a.id !== null && a.id === b.id) || Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y) < EPS;

/** Advance a gesture by one click with `tool`. A gesture of another tool is abandoned. */
export function sketchClick(
  sketch: Sketch,
  gesture: SketchGesture | null,
  tool: SketchToolId,
  pick: SketchPick,
): SketchStep {
  const g: SketchGesture = gesture && gesture.tool === tool ? gesture : { tool, picks: [] };
  switch (tool) {
    case "point": {
      if (pick.id) return NOTHING(null); // a point on a point is the point that is already there
      const s = cloneSketch(sketch);
      const created: SketchId[] = [];
      pointOf(s, pick, created);
      return { sketch: s, gesture: null, created };
    }
    case "line": {
      const prev = g.picks.at(-1);
      if (!prev) return NOTHING({ tool, picks: [pick] });
      if (samePlace(prev, pick)) return NOTHING(g);
      const s = cloneSketch(sketch);
      const created: SketchId[] = [];
      const a = pointOf(s, prev, created);
      const b = pointOf(s, pick, created);
      const line = insertLine(s, a, b);
      created.push(line);
      const axis = inferAxisConstraint(s, line);
      if (axis) constrain(s, axis, line);
      const start = g.chainStart ?? a;
      // Clicking the chain's first point closes the loop and ends the gesture.
      const closed = b === start && g.picks.length > 0 && g.chainStart !== undefined;
      return {
        sketch: s,
        gesture: closed ? null : { tool, picks: [{ id: b, at: { ...s.points[b]! } }], chainStart: start },
        created,
      };
    }
    case "rect": {
      const first = g.picks[0];
      if (!first) return NOTHING({ tool, picks: [pick] });
      const [x0, y0, x1, y1] = [first.at.x, first.at.y, pick.at.x, pick.at.y];
      if (Math.abs(x1 - x0) < EPS || Math.abs(y1 - y0) < EPS) return NOTHING(null);
      const s = cloneSketch(sketch);
      const created: SketchId[] = [];
      const corners = [
        pointOf(s, first, created),
        pointOf(s, { id: null, at: { x: x1, y: y0 } }, created),
        pointOf(s, pick, created),
        pointOf(s, { id: null, at: { x: x0, y: y1 } }, created),
      ];
      corners.forEach((c, i) => {
        const line = insertLine(s, c, corners[(i + 1) % 4]!);
        created.push(line);
        constrain(s, i % 2 === 0 ? "horizontal" : "vertical", line);
      });
      return { sketch: s, gesture: null, created };
    }
    case "circle": {
      const center = g.picks[0];
      if (!center) return NOTHING({ tool, picks: [pick] });
      const r = Math.hypot(pick.at.x - center.at.x, pick.at.y - center.at.y);
      if (r < EPS) return NOTHING(g);
      const s = cloneSketch(sketch);
      const created: SketchId[] = [];
      const c = pointOf(s, center, created, true);
      created.push(insertCircle(s, c, r));
      return { sketch: s, gesture: null, created };
    }
    case "arc": {
      // centre, start, end — counter-clockwise from start to end, the radius set by the start.
      if (g.picks.length < 2) {
        if (g.picks.length === 1 && samePlace(g.picks[0]!, pick)) return NOTHING(g);
        return NOTHING({ tool, picks: [...g.picks, pick] });
      }
      const [center, start] = g.picks as [SketchPick, SketchPick];
      const r = Math.hypot(start.at.x - center.at.x, start.at.y - center.at.y);
      const ang = Math.atan2(pick.at.y - center.at.y, pick.at.x - center.at.x);
      const end: SketchPick = pick.id
        ? pick
        : { id: null, at: { x: center.at.x + r * Math.cos(ang), y: center.at.y + r * Math.sin(ang) } };
      if (r < EPS || samePlace(start, end)) return NOTHING(null);
      const s = cloneSketch(sketch);
      const created: SketchId[] = [];
      const c = pointOf(s, center, created, true);
      const a = pointOf(s, start, created);
      const b = pointOf(s, end, created);
      created.push(insertArc(s, c, a, b, r));
      return { sketch: s, gesture: null, created };
    }
    case "spline": {
      const prev = g.picks.at(-1);
      if (prev && samePlace(prev, pick)) return NOTHING(g);
      return NOTHING({ tool, picks: [...g.picks, pick] });
    }
  }
}

/**
 * End a gesture (double-click, Enter). A spline with two or more points is committed; a line chain
 * simply stops (its lines are already committed); anything else is abandoned.
 */
export function sketchFinish(sketch: Sketch, gesture: SketchGesture | null): SketchStep {
  if (gesture?.tool !== "spline" || gesture.picks.length < 2) return NOTHING(null);
  const s = cloneSketch(sketch);
  const created: SketchId[] = [];
  const pts = gesture.picks.map((p) => pointOf(s, p, created));
  created.push(insertSpline(s, pts));
  return { sketch: s, gesture: null, created };
}

/**
 * The rubber band for a gesture with the cursor at `cursor`: polylines in sketch coordinates. Curves go
 * through graphics' own sampling on a scratch sketch, so the preview is the curve the click will make.
 */
export function sketchPreview(gesture: SketchGesture | null, cursor: Vec2): Vec2[][] {
  if (!gesture || gesture.picks.length === 0) return [];
  const p = gesture.picks.map((k) => k.at);
  const scratch = (build: (s: Sketch) => SketchId): Vec2[] => {
    const s = emptySketch();
    return sketchSegmentSamples(s, build(s));
  };
  switch (gesture.tool) {
    case "line":
      return [[p.at(-1)!, cursor]];
    case "rect": {
      const a = p[0]!;
      return [[a, { x: cursor.x, y: a.y }, cursor, { x: a.x, y: cursor.y }, a]];
    }
    case "circle": {
      const r = Math.hypot(cursor.x - p[0]!.x, cursor.y - p[0]!.y);
      if (r < EPS) return [];
      return [scratch((s) => insertCircle(s, insertPoint(s, p[0]!.x, p[0]!.y), r))];
    }
    case "arc": {
      if (p.length === 1) return [[p[0]!, cursor]];
      const [c, a] = p as [Vec2, Vec2];
      const r = Math.hypot(a.x - c.x, a.y - c.y);
      const ang = Math.atan2(cursor.y - c.y, cursor.x - c.x);
      const b = { x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) };
      return [
        [c, a],
        scratch((s) => insertArc(s, insertPoint(s, c.x, c.y), insertPoint(s, a.x, a.y), insertPoint(s, b.x, b.y), r)),
      ];
    }
    case "spline": {
      const pts = [...p, cursor];
      return [scratch((s) => insertSpline(s, pts.map((q) => insertPoint(s, q.x, q.y))))];
    }
    case "point":
      return [];
  }
}

/** A copy of `sketch` with point `id` at `to` — the seed of a drag frame, which the editor then solves
 *  with that point held (`solveSketchNode(…, fixed)`), so everything attached follows it. */
export function movePoint(sketch: Sketch, id: SketchId, to: Vec2): Sketch {
  const s = cloneSketch(sketch);
  const p = s.points[id];
  if (p) {
    p.x = to.x;
    p.y = to.y;
  }
  return s;
}
