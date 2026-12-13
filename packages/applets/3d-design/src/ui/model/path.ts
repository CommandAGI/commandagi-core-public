// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { Vec2 } from "../kernel/geom";
import { edgePolyline2D, type Edge2D, type Loop2D } from "./sketch/loops";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import { sampleNurbs } from "./sketch/nurbs";
import { ellipseFrame } from "./sketch/ellipse";

/**
 * Convert a (solved) sketch's segments into an ordered Loop2D path. Unlike
 * region detection this keeps open chains, so it works for sweep/pattern paths.
 */
export function sketchToLoop(sketch: Sketch): Loop2D {
  const P = (id: string): Vec2 => {
    const p = sketch.points[id];
    return [p.x, p.y];
  };
  const out: Loop2D = [];
  for (const id of sketch.segmentOrder) {
    const s = sketch.segments[id];
    if (!s) continue;
    if (s.type === "line") out.push({ type: "line", a: P(s.a), b: P(s.b) });
    else if (s.type === "circle")
      out.push({ type: "circle", center: P(s.center), radius: s.radius });
    else if (s.type === "arc")
      out.push({ type: "arc", center: P(s.center), start: P(s.start), end: P(s.end) });
    else if (s.type === "spline") {
      const ctrl = s.points.map(P);
      out.push(
        s.nurbs
          ? {
              type: "spline",
              pts: sampleNurbs(ctrl, s.nurbs),
              nurbs: { poles: ctrl, spec: s.nurbs },
            }
          : { type: "spline", pts: ctrl },
      );
    } else if (s.type === "ellipse")
      out.push({ type: "ellipse", frame: ellipseFrame(P(s.center), P(s.focus), s.minorRadius) });
    else if (s.type === "ellipseArc")
      out.push({
        type: "ellipseArc",
        frame: ellipseFrame(P(s.center), P(s.focus), s.minorRadius),
        start: P(s.start),
        end: P(s.end),
      });
  }
  return out;
}

/** A sampled station along a path: its 2D position and unit tangent. */
export interface PathSample {
  point: Vec2;
  tangent: Vec2;
}

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/**
 * Dense polyline for a single path edge, including both endpoints.
 *
 * Delegates to `sketch/loops` rather than re-deriving it: this file used to carry its own copy of
 * circle/arc/spline tessellation, so a new curve type had to be added in two places to work in both
 * region detection and sweeping, and would silently work in only one.
 */
function edgePolyline(e: Edge2D): Vec2[] {
  return edgePolyline2D(e);
}

/** Build a deduplicated polyline walking the ordered loop edges. */
export function pathPolyline(loop: Loop2D): Vec2[] {
  const pts: Vec2[] = [];
  for (const e of loop) {
    for (const p of edgePolyline(e)) {
      const last = pts[pts.length - 1];
      if (!last || dist(last, p) > 1e-9) pts.push(p);
    }
  }
  return pts;
}

/**
 * Distribute `count` stations equally by arc length along a path loop. Each
 * station carries the local unit tangent (for orient-to-path patterning). The
 * first and last stations sit on the path endpoints.
 */
export function samplePath(loop: Loop2D, count: number): PathSample[] {
  const poly = pathPolyline(loop);
  const n = Math.max(1, Math.round(count));
  if (poly.length === 0) return [];
  const tangentAt = (i: number): Vec2 => {
    const a = poly[Math.max(0, i - 1)];
    const b = poly[Math.min(poly.length - 1, i + 1)];
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]];
    const m = Math.hypot(d[0], d[1]) || 1;
    return [d[0] / m, d[1] / m];
  };
  if (poly.length === 1 || n === 1) return [{ point: poly[0], tangent: tangentAt(0) }];

  // Cumulative arc length.
  const cum = [0];
  for (let i = 1; i < poly.length; i++) cum.push(cum[i - 1] + dist(poly[i - 1], poly[i]));
  const total = cum[cum.length - 1];
  if (total < 1e-9) return [{ point: poly[0], tangent: tangentAt(0) }];

  const out: PathSample[] = [];
  let seg = 0;
  for (let k = 0; k < n; k++) {
    const target = (total * k) / (n - 1);
    while (seg < poly.length - 2 && cum[seg + 1] < target) seg++;
    const segLen = cum[seg + 1] - cum[seg] || 1;
    const f = Math.min(1, Math.max(0, (target - cum[seg]) / segLen));
    const a = poly[seg];
    const b = poly[seg + 1];
    const point: Vec2 = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]];
    const m = Math.hypot(d[0], d[1]) || 1;
    out.push({ point, tangent: [d[0] / m, d[1] / m] });
  }
  return out;
}
