/**
 * Ellipse geometry — the centre / focus / minor-radius form, and everything derived from it.
 *
 * Moved down from `app-3d-design/src/ui/model/sketch/ellipse.ts` (2026-09-11, S2), unchanged in
 * algorithm, with `{x, y}` points instead of `[x, y]` tuples.
 *
 * A sketch stores an ellipse as CENTRE + FIRST FOCUS + MINOR RADIUS, because that is what PlaneGCS
 * solves and what FreeCAD's sketcher authors: a solver's degrees of freedom are points, so a major
 * radius and a rotation angle stored outside the point set would be variables nothing can constrain.
 * Everything a drawing or a kernel call wants — the major radius, the rotation, a point at an angle —
 * is derived here, once, so no consumer re-derives it and no two consumers derive it differently.
 *
 * The derivation: with c = |focus - centre| the linear eccentricity and b the minor radius, the major
 * radius is a = sqrt(c^2 + b^2) and the major axis points along centre -> focus. A focus AT the centre
 * gives a = b, which is a circle — not a degenerate case to guard against, just what the geometry
 * says, and it is why an ellipse constraint set that collapses to a circle stays solvable.
 */
import type { Vec2 } from "../../2d/geometry.js";

/** An ellipse in the form every consumer actually wants. */
export interface EllipseFrame {
  center: Vec2;
  /** Unit vector along the major axis. */
  majorDir: Vec2;
  /** Unit vector along the minor axis (majorDir rotated +90 deg). */
  minorDir: Vec2;
  /** Semi-major axis length. */
  a: number;
  /** Semi-minor axis length. */
  b: number;
  /** Rotation of the major axis from +x, in radians. */
  rotation: number;
}

/** Derive the drawing/kernel form from the stored centre + focus + minor radius. */
export function ellipseFrame(center: Vec2, focus: Vec2, minorRadius: number): EllipseFrame {
  const dx = focus.x - center.x;
  const dy = focus.y - center.y;
  const c = Math.hypot(dx, dy);
  const b = Math.abs(minorRadius);
  const a = Math.sqrt(c * c + b * b);
  // A focus at the centre leaves the major direction undetermined; +x is the conventional choice and
  // matches what a circle drawn as an ellipse looks like.
  const majorDir: Vec2 = c > 1e-12 ? { x: dx / c, y: dy / c } : { x: 1, y: 0 };
  return {
    center,
    majorDir,
    minorDir: { x: -majorDir.y, y: majorDir.x },
    a,
    b,
    rotation: Math.atan2(majorDir.y, majorDir.x),
  };
}

/**
 * The focus position for an ellipse given as major radius + rotation — the inverse of
 * {@link ellipseFrame}, for drawing tools, which author a and b and an angle.
 */
export function focusFor(center: Vec2, a: number, b: number, rotation: number): Vec2 {
  // c^2 = a^2 - b^2, and a >= b by definition; a caller that passes them the other way round means an
  // ellipse rotated a quarter turn, so swap rather than take a square root of a negative.
  const major = Math.max(a, b);
  const minor = Math.min(a, b);
  const rot = a >= b ? rotation : rotation + Math.PI / 2;
  const c = Math.sqrt(Math.max(0, major * major - minor * minor));
  return { x: center.x + Math.cos(rot) * c, y: center.y + Math.sin(rot) * c };
}

/** The point at ellipse parameter `theta` (measured from the major axis, NOT a polar angle). */
export function ellipsePoint(f: EllipseFrame, theta: number): Vec2 {
  const ca = Math.cos(theta) * f.a;
  const sb = Math.sin(theta) * f.b;
  return {
    x: f.center.x + f.majorDir.x * ca + f.minorDir.x * sb,
    y: f.center.y + f.majorDir.y * ca + f.minorDir.y * sb,
  };
}

/**
 * The ellipse PARAMETER of a point — the theta that {@link ellipsePoint} would take to reach it.
 *
 * Not the polar angle: on an ellipse the two differ everywhere except the axes, and using the polar
 * angle is the classic way to get an arc that starts in the wrong place.
 */
export function ellipseParam(f: EllipseFrame, p: Vec2): number {
  const dx = p.x - f.center.x;
  const dy = p.y - f.center.y;
  const u = (dx * f.majorDir.x + dy * f.majorDir.y) / (f.a || 1);
  const v = (dx * f.minorDir.x + dy * f.minorDir.y) / (f.b || 1);
  return Math.atan2(v, u);
}

/** Sample the closed ellipse into a polyline (first point repeated at the end is NOT included). */
export function sampleEllipse(f: EllipseFrame, n = 64): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) out.push(ellipsePoint(f, (i / n) * Math.PI * 2));
  return out;
}

/** Sample an elliptical arc CCW from `start` to `end`, inclusive of both. */
export function sampleEllipseArc(f: EllipseFrame, start: Vec2, end: Vec2, n = 32): Vec2[] {
  const t0 = ellipseParam(f, start);
  let t1 = ellipseParam(f, end);
  if (t1 <= t0) t1 += Math.PI * 2;
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) out.push(ellipsePoint(f, t0 + ((t1 - t0) * i) / n));
  return out;
}

/**
 * The closest point on the ellipse to `p`, by Newton iteration on the parameter.
 *
 * Picking and snapping both need this and neither can use the polar-angle shortcut: the nearest point
 * to a cursor beside a flat ellipse can be most of a quadrant away from the radial projection. The
 * iteration is seeded from the parametric angle, which is already close, and converges in a handful of
 * steps; the cap exists so a pathological seed cannot spin.
 */
export function closestOnEllipse(f: EllipseFrame, p: Vec2): Vec2 {
  const dx = p.x - f.center.x;
  const dy = p.y - f.center.y;
  // Work in the ellipse's own frame: P = (px, py), Q(t) = (a cos t, b sin t).
  const px = dx * f.majorDir.x + dy * f.majorDir.y;
  const py = dx * f.minorDir.x + dy * f.minorDir.y;
  const { a, b } = f;
  // Half the derivative of the squared distance, and its derivative:
  //   g(t)  = (b^2 - a^2) sin t cos t + px a sin t - py b cos t
  //   g'(t) = (b^2 - a^2) (cos^2 t - sin^2 t) + px a cos t + py b sin t
  const k = b * b - a * a;
  // Seeded from the PARAMETRIC angle, not the polar one. The two coincide only on the axes, and on a
  // flat ellipse the polar seed can sit past the inflection and let Newton walk to the far side.
  let t = Math.atan2(py / (b || 1), px / (a || 1));
  for (let i = 0; i < 32; i++) {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    const g = k * st * ct + px * a * st - py * b * ct;
    const gp = k * (ct * ct - st * st) + px * a * ct + py * b * st;
    if (Math.abs(gp) < 1e-12) break;
    const step = g / gp;
    t -= step;
    if (Math.abs(step) < 1e-13) break;
  }
  return ellipsePoint(f, t);
}
