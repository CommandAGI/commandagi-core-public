/**
 * Catmull-Rom interpolation through control points → a smooth polyline.
 *
 * Moved down from `app-3d-design/src/ui/model/sketch/spline.ts` (2026-09-11, S2), unchanged in
 * algorithm, with `{x, y}` points instead of `[x, y]` tuples.
 *
 * This is the HISTORICAL sketch spline: a curve that passes THROUGH its points, with no degree, no
 * knot vector and no weights. It is what a sketch spline means when it carries no `nurbs`; with one,
 * the points are a control polygon instead and `./nurbs.ts` evaluates them. Consumers tessellate it for
 * region detection, wire building and drawing.
 */
import type { Vec2 } from "../../2d/geometry.js";

export function sampleSpline(control: readonly Vec2[], closed = false, perSeg = 16): Vec2[] {
  if (control.length < 2) return control.slice();
  if (control.length === 2) return [control[0]!, control[1]!];

  const pts = closed ? [...control, control[0]!] : control;
  const out: Vec2[] = [];
  const n = pts.length;
  const get = (i: number): Vec2 => {
    if (closed) return pts[(i + n) % n]!;
    return pts[Math.max(0, Math.min(n - 1, i))]!;
  };

  const segs = n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    for (let j = 0; j < perSeg; j++) {
      const t = j / perSeg;
      out.push(catmullRom(p0, p1, p2, p3, t));
    }
  }
  if (!closed) out.push(get(segs));
  else out.push(out[0]!);
  return out;
}

function catmullRom(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const t2 = t * t;
  const t3 = t2 * t;
  const f = (a: number, b: number, c: number, d: number) =>
    0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  return { x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) };
}

/** One cubic Bézier span: start, two control points, end. */
export type CubicSpan = readonly [Vec2, Vec2, Vec2, Vec2];

/**
 * The SAME curve {@link sampleSpline} draws, as exact cubic Bézier spans — one per consecutive pair of
 * control points, with the identical neighbour rule (clamped at open ends, and the closed form's
 * repeated first point, seam and all).
 *
 * A uniform Catmull-Rom span IS a cubic Hermite with tangents (p2 − p0)/2 and (p3 − p1)/2, which is a
 * cubic Bézier with inner controls p1 + (p2 − p0)/6 and p2 − (p3 − p1)/6: an algebraic identity, not
 * an approximation. It exists so a consumer can flatten the curve to a STATED tolerance — the Bézier
 * convex-hull property bounds the deviation — instead of at `perSeg` samples chosen by nobody.
 */
export function catmullRomSpans(control: readonly Vec2[], closed = false): CubicSpan[] {
  if (control.length < 2) return [];
  const pts = closed ? [...control, control[0]!] : control;
  const n = pts.length;
  const get = (i: number): Vec2 => {
    if (closed) return pts[(i + n) % n]!;
    return pts[Math.max(0, Math.min(n - 1, i))]!;
  };
  const out: CubicSpan[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    out.push([
      p1,
      { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p2,
    ]);
  }
  return out;
}
