/**
 * CONSTRUCTION GEOMETRY: the planes, axes and points a `datumPlane`, `datumAxis` or `datumPoint` feature places, from
 * what it goes through. Pure arithmetic on lines, planes and points: the rebuild hands it the live edges and faces it
 * read off the bodies, a headless reader the ones the feature's references captured (`./datum-planes.ts`). Nothing
 * here guesses: two lines that do not lie in one plane, three points on one line, two parallel planes asked to meet
 * are refused by name.
 */
import type { Id } from "./ids";
import type { DatumPlane, Vec3 } from "./types";

/** A line: a point on it and its direction (unit length). */
export interface Line {
  origin: Vec3;
  dir: Vec3;
}

/** A plane: a point on it, its normal and the direction its sketches' x runs (both unit length). */
export interface Plane {
  origin: Vec3;
  normal: Vec3;
  xAxis: Vec3;
}

const EPS = 1e-9;
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export function unit(a: Vec3, what = "a direction"): Vec3 {
  const l = length(a);
  if (l < EPS) throw new Error(`${what} has no length`);
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** `v` turned about the unit axis `k` by `angle` (Rodrigues). */
export function turnAbout(v: Vec3, k: Vec3, angle: number): Vec3 {
  if (!angle) return v;
  const c = Math.cos(angle), s = Math.sin(angle);
  return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
}

/** A direction at right angles to `n`: `hint` made perpendicular to it where it can be, else a world axis. */
export function perpendicularTo(n: Vec3, hint?: Vec3): Vec3 {
  for (const h of [hint, [1, 0, 0] as Vec3, [0, 1, 0] as Vec3]) {
    if (!h) continue;
    const p = sub(h, scale(n, dot(h, n)));
    if (length(p) > 1e-6) return unit(p);
  }
  return unit(cross(n, [0, 0, 1]));
}

/** A plane through `origin` with normal `normal`, its x axis `xHint` made to lie in it. */
export function planeOf(origin: Vec3, normal: Vec3, xHint?: Vec3): Plane {
  const n = unit(normal, "the plane's normal");
  return { origin, normal: n, xAxis: perpendicularTo(n, xHint) };
}

/** The plane moved `offset` along its own normal. */
export const offsetPlane = (p: Plane, offset: number): Plane => (offset ? { ...p, origin: add(p.origin, scale(p.normal, offset)) } : p);

/**
 * Halfway between two planes. Parallel planes: the plane between them, facing as the first. Planes that meet: the
 * plane through the line where they meet that halves the angle between their normals.
 */
export function midplane(a: Plane, b: Plane): Plane {
  const along = cross(a.normal, b.normal);
  if (length(along) < 1e-9) {
    const d = dot(sub(b.origin, a.origin), a.normal);
    return { ...a, origin: add(a.origin, scale(a.normal, d / 2)) };
  }
  const line = planesMeet(a, b);
  const nb = dot(a.normal, b.normal) < 0 ? scale(b.normal, -1) : b.normal;
  return planeOf(line.origin, add(a.normal, nb), a.xAxis);
}

/** The line where two planes meet. Refused when they are parallel. */
export function planesMeet(a: Plane, b: Plane): Line {
  const dir = cross(a.normal, b.normal);
  const l = length(dir);
  if (l < 1e-9) throw new Error("the two planes are parallel: they do not meet in a line");
  // The point of the line nearest the first plane's origin: solve n1·p = d1, n2·p = d2, p on the plane through it.
  const d1 = dot(a.normal, a.origin), d2 = dot(b.normal, b.origin);
  const n1 = a.normal, n2 = b.normal, n12 = dot(n1, n2);
  const det = 1 - n12 * n12;
  const c1 = (d1 - d2 * n12) / det, c2 = (d2 - d1 * n12) / det;
  return { origin: add(scale(n1, c1), scale(n2, c2)), dir: scale(dir, 1 / l) };
}

/** The point where three planes meet. Refused when two are parallel or the three share a line. */
export function threePlanesMeet(a: Plane, b: Plane, c: Plane): Vec3 {
  const det = dot(a.normal, cross(b.normal, c.normal));
  if (Math.abs(det) < 1e-9) throw new Error("the three planes do not meet in one point (two are parallel, or all three share a line)");
  const d1 = dot(a.normal, a.origin), d2 = dot(b.normal, b.origin), d3 = dot(c.normal, c.origin);
  return scale(add(add(scale(cross(b.normal, c.normal), d1), scale(cross(c.normal, a.normal), d2)), scale(cross(a.normal, b.normal), d3)), 1 / det);
}

/** Where a line meets a plane. Refused when the line runs along the plane. */
export function linePlaneMeet(line: Line, plane: Plane): Vec3 {
  const den = dot(line.dir, plane.normal);
  if (Math.abs(den) < 1e-9) throw new Error("the edge runs along the plane: they do not meet in one point");
  return add(line.origin, scale(line.dir, dot(sub(plane.origin, line.origin), plane.normal) / den));
}

/** The plane through three points, its x axis from the first toward the second. Refused when they lie on one line. */
export function planeThroughPoints(p1: Vec3, p2: Vec3, p3: Vec3): Plane {
  const n = cross(sub(p2, p1), sub(p3, p1));
  if (length(n) < 1e-9 * Math.max(1, length(sub(p2, p1)) * length(sub(p3, p1)))) throw new Error("the three points lie on one line: no single plane goes through them");
  return planeOf(p1, n, sub(p2, p1));
}

/** The plane through a line and a point off it, its x axis along the line. Refused when the point is on the line. */
export function planeThroughLineAndPoint(line: Line, p: Vec3): Plane {
  const n = cross(line.dir, sub(p, line.origin));
  if (length(n) < 1e-9) throw new Error("the point lies on the axis: no single plane goes through both");
  return planeOf(line.origin, n, line.dir);
}

/**
 * The plane through two straight edges that lie in one plane (crossing or parallel), its x axis along the first.
 * Refused when the edges are skew (no plane holds both) or lie on one line (many planes do).
 */
export function planeThroughLines(a: Line, b: Line): Plane {
  const between = sub(b.origin, a.origin);
  let n = cross(a.dir, b.dir);
  if (length(n) < 1e-9) {
    n = cross(a.dir, between);
    if (length(n) < 1e-9) throw new Error("the two edges lie on one line: many planes go through them");
  } else if (Math.abs(dot(unit(n), between)) > 1e-6 * Math.max(1, length(between))) {
    throw new Error("the two edges do not lie in one plane (they are skew)");
  }
  return planeOf(a.origin, n, a.dir);
}

/** The plane at right angles to a path at a point of it, its normal the path's direction there. */
export function planeAlongPath(at: Vec3, tangent: Vec3, xHint?: Vec3): Plane {
  return planeOf(at, tangent, xHint);
}

/** The plane through a straight edge at right angles to a plane. Refused when the edge is at right angles to that plane. */
export function planePerpendicularThroughLine(line: Line, base: Plane): Plane {
  const n = cross(line.dir, base.normal);
  if (length(n) < 1e-9) throw new Error("the edge is at right angles to the plane: many planes through it are");
  return planeOf(line.origin, n, line.dir);
}

/** What a tangent plane touches: a surface of revolution about an axis at a radius, or a sphere. */
export type RoundSurface = { kind: "revolved"; axis: Line; radius: number } | { kind: "sphere"; center: Vec3; radius: number };

/**
 * The plane that touches a round surface. Revolved: at `angle` about its axis from the direction of `base`'s normal
 * (that normal made to cross the axis; the base's x axis when the normal runs along it). Sphere: where `base`'s normal,
 * turned about its x axis by `angle`, leaves the centre.
 */
export function tangentPlane(surface: RoundSurface, base: Plane, angle = 0): Plane {
  if (surface.kind === "sphere") {
    const n = turnAbout(base.normal, base.xAxis, angle);
    return planeOf(add(surface.center, scale(n, surface.radius)), n, base.xAxis);
  }
  const k = surface.axis.dir;
  const n = turnAbout(perpendicularTo(k, base.normal), k, angle);
  return planeOf(add(surface.axis.origin, scale(n, surface.radius)), n, k);
}

/** The axis through two points. Refused when they are one point. */
export function lineThroughPoints(a: Vec3, b: Vec3): Line {
  return { origin: a, dir: unit(sub(b, a), "the line through two points that are one point") };
}

/** The line at right angles to a plane through a point (the point moved onto the plane along its normal). */
export function linePerpendicularTo(plane: Plane, p: Vec3): Line {
  return { origin: sub(p, scale(plane.normal, dot(sub(p, plane.origin), plane.normal))), dir: plane.normal };
}

/** A resolved construction plane as the document's datum plane: its id and name, and where it is. */
export const asDatumPlane = (id: Id, name: string, p: Plane): DatumPlane => ({ id, name, origin: p.origin, normal: p.normal, xAxis: p.xAxis });
