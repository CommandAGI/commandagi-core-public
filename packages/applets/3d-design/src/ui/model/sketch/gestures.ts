/**
 * THE CLICK-BY-CLICK TOOLS: the slot's other four kinds, the elliptical arc and the conic. Each is a gesture of a fixed
 * number of clicks; the viewport collects the clicks, draws `preview` while the next one is pending, and calls `make`
 * with all of them. Each shape carries the constraints that make it that shape, as ./shapes.ts does for the
 * centre-to-centre slot and the polygon.
 *
 *   slot  overall           the two tips, then the width: the centres inset by the radius
 *   slot  centre point      the slot's middle, one end's centre, then the width (the middle held at the centreline's middle)
 *   slot  3-point arc       three points of the centre arc, then the width
 *   slot  centre-point arc  the centre arc's centre, its start, its end, then the width
 *   ellipse arc             centre, a major-axis end, the minor size, then the arc's start and end on the ellipse
 *   conic                   start, end, then the apex where the end tangents meet; its shape is the tool's rho
 *
 * Pure over the sketch: no store, no viewport.
 */
import { ellipseFrame as ellipseFrame2D, ellipsePoint as ellipsePoint2D } from "@commandagi/2d-core/geometry/curves";
import { insertConic, newSketchId } from "@commandagi/2d-core/sketch";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import type { Vec2 } from "../../kernel/geom";
import { insertArc, insertConstraint, insertLine, insertPoint } from "./edit";
import { focusFor } from "./ellipse";
import { insertSlotShape } from "./shapes";
import { circumcentre } from "./variants";

export interface Gesture {
  /** How many clicks make the shape. */
  clicks: number;
  /** The shape from all its clicks; false when the clicks make none (a zero width, three points in a line). */
  make(s: Sketch, pts: readonly Vec2[], values: GestureValues): boolean;
  /** The shape as it would be with `hover` as the next click: polylines in sketch coordinates. */
  preview(pts: readonly Vec2[], hover: Vec2, values: GestureValues): Vec2[][];
}

export interface GestureValues {
  /** The conic's shape, in (0, 1). */
  rho?: number;
}

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: Vec2): number => Math.hypot(a[0], a[1]);
const at = (o: Vec2, r: number, ang: number): Vec2 => [o[0] + Math.cos(ang) * r, o[1] + Math.sin(ang) * r];
const angle = (o: Vec2, p: Vec2): number => Math.atan2(p[1] - o[1], p[0] - o[0]);
/** The counter-clockwise sweep from angle a0 to a1, in (0, 2π]. */
const ccw = (a0: number, a1: number): number => {
  let d = a1 - a0;
  while (d <= 0) d += 2 * Math.PI;
  while (d > 2 * Math.PI) d -= 2 * Math.PI;
  return d;
};
/** How far `p` lies off the line through a and b. */
function offLine(a: Vec2, b: Vec2, p: Vec2): number {
  const d = sub(b, a);
  const l = len(d) || 1;
  return Math.abs((-d[1] / l) * (p[0] - a[0]) + (d[0] / l) * (p[1] - a[1]));
}

function arcPolyline(o: Vec2, r: number, a0: number, sweep: number, n = 40): Vec2[] {
  return Array.from({ length: n + 1 }, (_, i) => at(o, r, a0 + (sweep * i) / n));
}

function straightSlot(a: Vec2, b: Vec2, r: number): Vec2[][] {
  const d = sub(b, a);
  const l = len(d);
  if (l < 1e-9 || r < 1e-9) return [[a, b]];
  const th = Math.atan2(d[1], d[0]);
  return [[...arcPolyline(b, r, th - Math.PI / 2, Math.PI, 16), ...arcPolyline(a, r, th + Math.PI / 2, Math.PI, 16), at(b, r, th - Math.PI / 2)]];
}

/** The overall slot's two centres: each tip moved in along the slot by the radius. */
function overallCentres(p: Vec2, q: Vec2, r: number): [Vec2, Vec2] | null {
  const d = sub(q, p);
  const l = len(d);
  if (l <= 2 * r + 1e-9) return null;
  const u: Vec2 = [d[0] / l, d[1] / l];
  return [
    [p[0] + u[0] * r, p[1] + u[1] * r],
    [q[0] - u[0] * r, q[1] - u[1] * r],
  ];
}

/**
 * An ARC SLOT about `o`: centres of its two end caps `R` from `o` at angle `a0` and `sweep` counter-clockwise from it,
 * and around the arc between them the slot of half-width `r`: an outer and an inner arc about `o` and a half-circle cap
 * at each end. The ends of each cap lie on the construction line from `o` through its centre; that is all it takes.
 * Every end is shared, so it is one closed profile, and it leaves exactly the slot's own six freedoms (a centre, the
 * radius, the two end angles, the width): each cap centre is held at the middle of its two ends by the caps' equal
 * reach, so its distance from `o` follows the arcs. A construction arc through the cap centres, or an equal on the
 * caps, would say again what these say, and a solver reads a constraint said twice as redundant. The construction
 * lines are what a person dimensions: their length is the centre radius, the angle between them the sweep.
 */
export function insertArcSlotShape(s: Sketch, o: Vec2, R: number, a0: number, sweep: number, r: number): { boundary: string[]; centre: string } | null {
  if (!(r > 0) || r >= R || !(sweep > 0) || sweep >= 2 * Math.PI) return null;
  const a1 = a0 + sweep;
  const c = insertPoint(s, o[0], o[1]);
  const S = insertPoint(s, ...at(o, R, a0));
  const E = insertPoint(s, ...at(o, R, a1));
  const So = insertPoint(s, ...at(o, R + r, a0));
  const Si = insertPoint(s, ...at(o, R - r, a0));
  const Eo = insertPoint(s, ...at(o, R + r, a1));
  const Ei = insertPoint(s, ...at(o, R - r, a1));
  for (const p of [S, E]) s.points[p]!.construction = true;
  const outer = insertArc(s, c, So, Eo, R + r);
  const capEnd = insertArc(s, E, Eo, Ei, r);
  const inner = insertArc(s, c, Si, Ei, R - r);
  const capStart = insertArc(s, S, Si, So, r);
  const rs = insertLine(s, c, S);
  const re = insertLine(s, c, E);
  for (const id of [rs, re]) (s.segments[id] as { construction?: boolean }).construction = true;
  for (const p of [So, Si]) insertConstraint(s, "pointOnLine", [p, rs]);
  for (const p of [Eo, Ei]) insertConstraint(s, "pointOnLine", [p, re]);
  return { boundary: [outer, capEnd, inner, capStart], centre: c };
}

/** The arc through three points, from the first to the last by way of the second: its centre, radius, start, sweep. */
function threePointArc(p1: Vec2, p2: Vec2, p3: Vec2): { o: Vec2; R: number; a0: number; sweep: number } | null {
  const o = circumcentre(p1, p2, p3);
  if (!o) return null;
  const R = len(sub(p1, o));
  const a1 = angle(o, p1);
  const s2 = ccw(a1, angle(o, p2));
  const s3 = ccw(a1, angle(o, p3));
  // Counter-clockwise from p1 when p2 comes before p3 that way, else counter-clockwise from p3.
  return s2 < s3 ? { o, R, a0: a1, sweep: s3 } : { o, R, a0: angle(o, p3), sweep: 2 * Math.PI - s3 };
}

function arcSlotWidth(o: Vec2, R: number, edge: Vec2): number {
  return Math.abs(len(sub(edge, o)) - R);
}

function arcSlotPreview(o: Vec2, R: number, a0: number, sweep: number, r: number): Vec2[][] {
  const lines: Vec2[][] = [arcPolyline(o, R, a0, sweep)];
  if (r > 1e-9 && r < R) {
    lines.push(arcPolyline(o, R + r, a0, sweep), arcPolyline(o, R - r, a0, sweep));
    lines.push(arcPolyline(at(o, R, a0 + sweep), r, a0 + sweep, Math.PI, 16), arcPolyline(at(o, R, a0), r, a0 + Math.PI, Math.PI, 16));
  }
  return lines;
}

/** The ellipse of the first three clicks: centre, a major-axis end, a point at the minor size. */
function ellipseOf(pts: readonly Vec2[], third?: Vec2): { c: Vec2; a: number; b: number; rotation: number } | null {
  const c = pts[0];
  const major = pts[1];
  const edge = pts[2] ?? third;
  if (!c || !major || !edge) return null;
  const a = len(sub(major, c));
  const b = offLine(c, major, edge);
  if (a < 1e-6 || b < 1e-6) return null;
  // The larger is the major axis; a minor click past the major end turns the ellipse.
  return b > a ? { c, a: b, b: a, rotation: angle(c, major) + Math.PI / 2 } : { c, a, b, rotation: angle(c, major) };
}

/** An ellipse point's parameter: the angle in the ellipse's own frame, scaled to a circle. */
function ellipseParamOf(e: { c: Vec2; a: number; b: number; rotation: number }, p: Vec2): number {
  const d = sub(p, e.c);
  const x = d[0] * Math.cos(e.rotation) + d[1] * Math.sin(e.rotation);
  const y = -d[0] * Math.sin(e.rotation) + d[1] * Math.cos(e.rotation);
  return Math.atan2(y / e.b, x / e.a);
}

function ellipseAt(e: { c: Vec2; a: number; b: number; rotation: number }, t: number): Vec2 {
  const x = e.a * Math.cos(t);
  const y = e.b * Math.sin(t);
  return [e.c[0] + x * Math.cos(e.rotation) - y * Math.sin(e.rotation), e.c[1] + x * Math.sin(e.rotation) + y * Math.cos(e.rotation)];
}

function ellipsePolyline(e: { c: Vec2; a: number; b: number; rotation: number }, t0: number, sweep: number, n = 48): Vec2[] {
  return Array.from({ length: n + 1 }, (_, i) => ellipseAt(e, t0 + (sweep * i) / n));
}

/** The elliptical arc counter-clockwise from the parameter of `start` to that of `end`, held on its ellipse. */
export function insertEllipseArcShape(s: Sketch, e: { c: Vec2; a: number; b: number; rotation: number }, start: Vec2, end: Vec2): string | null {
  const t0 = ellipseParamOf(e, start);
  const t1 = ellipseParamOf(e, end);
  if (Math.abs(ccw(t0, t1) - 2 * Math.PI) < 1e-9 || ccw(t0, t1) < 1e-6) return null;
  const c = insertPoint(s, e.c[0], e.c[1]);
  const f = focusFor(e.c, e.a, e.b, e.rotation);
  const focus = insertPoint(s, f[0], f[1]);
  // The ends exactly on the ellipse, as the solver's arc of an ellipse holds them.
  const frame = ellipseFrame2D({ x: e.c[0], y: e.c[1] }, { x: f[0], y: f[1] }, e.b);
  const p0 = ellipsePoint2D(frame, t0);
  const p1 = ellipsePoint2D(frame, t1);
  const st = insertPoint(s, p0.x, p0.y);
  const en = insertPoint(s, p1.x, p1.y);
  const id = newSketchId("seg");
  s.segments[id] = { id, type: "ellipseArc", center: c, focus, minorRadius: e.b, start: st, end: en };
  s.segmentOrder.push(id);
  return id;
}

/** The conic's curve for a preview: the rational quadratic sampled. */
function conicPolyline(a: Vec2, b: Vec2, apex: Vec2, rho: number, n = 40): Vec2[] {
  const w = rho / (1 - rho);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const k0 = (1 - t) ** 2;
    const k1 = 2 * t * (1 - t) * w;
    const k2 = t ** 2;
    const d = k0 + k1 + k2;
    return [(k0 * a[0] + k1 * apex[0] + k2 * b[0]) / d, (k0 * a[1] + k1 * apex[1] + k2 * b[1]) / d] as Vec2;
  });
}

const rhoOf = (v: GestureValues) => (v.rho !== undefined && v.rho > 0 && v.rho < 1 ? v.rho : 0.5);

/** The gestures by tool and way to draw (`SKETCH_TOOLS`' `mode` option); undefined: the tool draws its own way. */
export function sketchGesture(tool: string, mode: string | undefined): Gesture | undefined {
  if (tool === "slot" && mode === "overall") {
    return {
      clicks: 3,
      make: (s, [p, q, edge]) => {
        const r = offLine(p!, q!, edge!);
        const c = overallCentres(p!, q!, r);
        if (!c || r < 1e-6) return false;
        insertSlotShape(s, c[0], c[1], r);
        return true;
      },
      preview: (pts, hover) => {
        if (pts.length < 2) return [[pts[0]!, hover]];
        const r = offLine(pts[0]!, pts[1]!, hover);
        const c = overallCentres(pts[0]!, pts[1]!, r);
        return c ? straightSlot(c[0], c[1], r) : [[pts[0]!, pts[1]!]];
      },
    };
  }
  if (tool === "slot" && mode === "centerPoint") {
    return {
      clicks: 3,
      make: (s, [m, end, edge]) => {
        const a: Vec2 = [2 * m![0] - end![0], 2 * m![1] - end![1]];
        const r = offLine(a, end!, edge!);
        if (r < 1e-6 || len(sub(end!, m!)) < 1e-6) return false;
        const shape = insertSlotShape(s, a, end!, r);
        const mid = insertPoint(s, m![0], m![1]);
        insertConstraint(s, "midpoint", [mid, shape.centreline]);
        return true;
      },
      preview: (pts, hover) => {
        const m = pts[0]!;
        const end = pts[1] ?? hover;
        const a: Vec2 = [2 * m[0] - end[0], 2 * m[1] - end[1]];
        return pts.length < 2 ? [[a, end]] : straightSlot(a, end, offLine(a, end, hover));
      },
    };
  }
  if (tool === "slot" && mode === "threePointArc") {
    return {
      clicks: 4,
      make: (s, [p1, p2, p3, edge]) => {
        const arc = threePointArc(p1!, p2!, p3!);
        return !!arc && !!insertArcSlotShape(s, arc.o, arc.R, arc.a0, arc.sweep, arcSlotWidth(arc.o, arc.R, edge!));
      },
      preview: (pts, hover) => {
        if (pts.length < 2) return [[pts[0]!, hover]];
        const arc = threePointArc(pts[0]!, pts[1]!, pts[2] ?? hover);
        if (!arc) return [[...pts]];
        return arcSlotPreview(arc.o, arc.R, arc.a0, arc.sweep, pts.length < 3 ? 0 : arcSlotWidth(arc.o, arc.R, hover));
      },
    };
  }
  if (tool === "slot" && mode === "centerPointArc") {
    return {
      clicks: 4,
      make: (s, [o, p1, p3, edge]) => {
        const R = len(sub(p1!, o!));
        if (R < 1e-6) return false;
        const a0 = angle(o!, p1!);
        return !!insertArcSlotShape(s, o!, R, a0, ccw(a0, angle(o!, p3!)), arcSlotWidth(o!, R, edge!));
      },
      preview: (pts, hover) => {
        const o = pts[0]!;
        if (pts.length < 2) return [[o, hover]];
        const R = len(sub(pts[1]!, o));
        const a0 = angle(o, pts[1]!);
        const sweep = ccw(a0, angle(o, pts[2] ?? hover));
        return arcSlotPreview(o, R, a0, sweep, pts.length < 3 ? 0 : arcSlotWidth(o, R, hover));
      },
    };
  }
  if (tool === "ellipse" && mode === "arc") {
    return {
      clicks: 5,
      make: (s, pts) => {
        const e = ellipseOf(pts);
        return !!e && !!insertEllipseArcShape(s, e, pts[3]!, pts[4]!);
      },
      preview: (pts, hover) => {
        if (pts.length < 2) return [[pts[0]!, hover]];
        const e = ellipseOf(pts, hover);
        if (!e) return [[pts[0]!, pts[1]!]];
        if (pts.length < 4) return [ellipsePolyline(e, 0, 2 * Math.PI)];
        const t0 = ellipseParamOf(e, pts[3]!);
        return [ellipsePolyline(e, t0, ccw(t0, ellipseParamOf(e, hover)))];
      },
    };
  }
  if (tool === "conic") {
    return {
      clicks: 3,
      make: (s, [a, b, apex], v) => insertConic(s, { x: a![0], y: a![1] }, { x: b![0], y: b![1] }, { x: apex![0], y: apex![1] }, rhoOf(v)) !== null,
      preview: (pts, hover, v) => (pts.length < 2 ? [[pts[0]!, hover]] : [conicPolyline(pts[0]!, pts[1]!, hover, rhoOf(v)), [pts[0]!, hover, pts[1]!]]),
    };
  }
  return undefined;
}
