// THE PATH OPERATIONS a person expects of a vector editor (Illustrator's Pathfinder, Offset Path, Simplify), on the
// geometry the document already evaluates. Each takes evaluated shapes and returns subpaths for one new `path` node,
// so the code file holds the result as a `<path d>` and nothing has to be recomputed to read it.
//
// The polygon work is `@commandagi/2d-core`'s `boolean` and `outset`/`inset` operators, solved by the kernel the
// caller passes (the editor's clipper registry): one boolean path in the tree. Curves are flattened to within
// `FLATTEN` px, combined exactly on that polygon, and fitted back to cubic Béziers (Schneider's algorithm) within
// `FIT` px, so a crescent comes out as a few smooth curves rather than two hundred corners.
//
// PURE: no DOM.

import { evaluateGeometry, type GeometryOperatorRegistry, type GeometryPolicy } from "@commandagi/2d-core/geometry";
import { chainIsSimple, chainValue, polylineChain, regionValue, type Ring } from "@commandagi/2d-core/geometry/values";
import type { PathSeg, SubPath, Vec2 } from "../types.js";
import type { Transform } from "../types.js";

/** One shape as the evaluator gives it: subpaths and an optional placement. */
export interface PathShape {
  subpaths: readonly SubPath[];
  transform?: Transform;
}

export type PathfinderOp = "unite" | "minusFront" | "intersect" | "exclude";
/** Each Pathfinder button's operation as a live compound writes it (`<compound op>`). */
export const COMPOUND_OP = { unite: "unite", minusFront: "minus", intersect: "intersect", exclude: "exclude" } as const satisfies Record<PathfinderOp, string>;

/** Max distance of a flattened curve from the true one, in px. */
export const FLATTEN = 0.05;
/** Max distance of a fitted curve from the polygon it replaces, in px. */
export const FIT = 0.25;

const POLICY: GeometryPolicy = { allowNonPortable: true, allowRemote: false, determinism: "required" };

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const len = (a: Vec2) => Math.hypot(a.x, a.y);
const unit = (a: Vec2): Vec2 => {
  const l = len(a);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};

/** A point placed by a shape's transform (rotate ∘ scale ∘ translate, as the renderer does). */
export function place(t: Transform | undefined, p: Vec2): Vec2 {
  if (!t) return p;
  const r = t.rotation ?? 0, sx = t.scaleX ?? 1, sy = t.scaleY ?? 1;
  const c = Math.cos(r), s = Math.sin(r);
  return { x: c * sx * p.x - s * sy * p.y + t.x, y: s * sx * p.x + c * sy * p.y + t.y };
}

/** A shape's subpaths in page coordinates: the transform applied to every anchor and handle (exact for an affine). */
export function placedSubpaths(shape: PathShape): SubPath[] {
  const f = (p: Vec2) => place(shape.transform, p);
  return shape.subpaths.map((sp) => ({
    start: f(sp.start),
    segs: sp.segs.map((g) => ({ to: f(g.to), ...(g.c1 ? { c1: f(g.c1) } : {}), ...(g.c2 ? { c2: f(g.c2) } : {}) })),
    closed: !!sp.closed,
  }));
}

/** A subpath as a polyline within `tol` of its curves (its first point not repeated at the end). */
export function flatten(sp: SubPath, tol = FLATTEN): Vec2[] {
  const out: Vec2[] = [sp.start];
  let p0 = sp.start;
  for (const g of sp.segs) {
    if (g.c1 || g.c2) {
      // A quadratic is the cubic with its handles at 2/3 of the way to its one control point.
      const c1 = g.c1 && g.c2 ? g.c1 : add(p0, mul(sub(g.c1 ?? g.c2!, p0), 2 / 3));
      const c2 = g.c1 && g.c2 ? g.c2 : add(g.to, mul(sub(g.c1 ?? g.c2!, g.to), 2 / 3));
      // The flatness bound of a cubic: n segments are within 3/4·d/n² of it, d its largest second difference.
      const d = Math.max(len(add(sub(p0, mul(c1, 2)), c2)), len(add(sub(c1, mul(c2, 2)), g.to)));
      const n = Math.max(1, Math.ceil(Math.sqrt((0.75 * d) / tol)));
      for (let i = 1; i <= n; i++) out.push(bezier(p0, c1, c2, g.to, i / n));
    } else out.push(g.to);
    p0 = g.to;
  }
  if (out.length > 1 && len(sub(out[0]!, out[out.length - 1]!)) < 1e-9) out.pop();
  return out;
}

function bezier(p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y,
  };
}

/** The filled region of shapes: each subpath closed (Illustrator reads an open path's fill the same way). */
export function regionOf(shapes: readonly PathShape[], tol = FLATTEN): Ring[] {
  const rings: Ring[] = [];
  for (const s of shapes)
    for (const sp of placedSubpaths(s)) {
      const r = flatten(sp, tol);
      if (r.length >= 3) rings.push(r);
    }
  return rings;
}

function region(
  registry: GeometryOperatorRegistry,
  op: "boolean" | "outset" | "inset",
  params: Record<string, unknown>,
  rings: readonly Ring[],
): Ring[] {
  const out = evaluateGeometry(
    registry,
    op,
    params,
    regionValue({ rings }),
    { dim: "2D", vertexCount: rings.reduce((t, r) => t + r.length, 0) },
    POLICY,
  );
  if (out.kind === "refuse") throw new Error(out.detail);
  if (out.value.dim !== "2D") throw new Error(`${op} returned ${out.value.dim}, not a region`);
  return out.value.region.rings.map((r) => [...r]);
}

/**
 * Pathfinder on shapes listed back to front, as Illustrator's: Unite (everything), Minus Front (the front shapes cut
 * out of the back one), Intersect (what all of them cover), Exclude (what an odd number of them cover).
 */
export function pathfinder(
  registry: GeometryOperatorRegistry,
  op: PathfinderOp,
  shapesBackToFront: readonly (readonly PathShape[])[],
): SubPath[] {
  if (shapesBackToFront.length < 2) throw new Error("Pathfinder needs two or more shapes");
  const regions = shapesBackToFront.map((s) => regionOf(s));
  let acc = region(registry, "boolean", { op: "union", clip: { rings: [] } }, regions[0]!);
  const kernelOp = { unite: "union", minusFront: "difference", intersect: "intersect", exclude: "xor" }[op];
  for (const r of regions.slice(1)) acc = region(registry, "boolean", { op: kernelOp, clip: { rings: r } }, acc);
  return ringsToSubpaths(acc);
}

/** Offset Path: the shapes' region grown (`distance` > 0) or shrunk (< 0), with round or miter joins. */
export function offsetPath(
  registry: GeometryOperatorRegistry,
  shapes: readonly PathShape[],
  distance: number,
  join: "round" | "miter" = "miter",
): SubPath[] {
  const rings = regionOf(shapes);
  if (!distance) return ringsToSubpaths(region(registry, "boolean", { op: "union", clip: { rings: [] } }, rings));
  const out = region(
    registry,
    distance > 0 ? "outset" : "inset",
    { distance: Math.abs(distance), join, miterLimit: 4, tolerance: FLATTEN },
    rings,
  );
  return ringsToSubpaths(out);
}

/** Simplify: fewer anchors on the same outline, within `tolerance` px; corners sharper than `corner` stay corners. */
export function simplifyPath(subpaths: readonly SubPath[], tolerance: number, corner = (50 * Math.PI) / 180): SubPath[] {
  return subpaths
    .map((sp) => {
      const pts = flatten(sp, Math.min(FLATTEN, tolerance / 4));
      return fitPolyline(pts, !!sp.closed, tolerance, corner);
    })
    .filter((s): s is SubPath => !!s);
}

/**
 * The kernel's rings as closed subpaths, fitted. The kernel drops collinear points, and the curve fit is checked
 * only at the points it is given, so a long straight edge between two gentle turns is given points along it again
 * (else it can come back as a wild curve).
 */
export function ringsToSubpaths(rings: readonly Ring[], tolerance = FIT): SubPath[] {
  const step = Math.max(0.5, tolerance * 8);
  return rings
    .map((r) =>
      r.flatMap((p, i) => {
        const q = r[(i + 1) % r.length]!;
        const k = Math.max(1, Math.ceil(len(sub(q, p)) / step));
        return Array.from({ length: k }, (_, j) => add(p, mul(sub(q, p), j / k)));
      }),
    )
    .map((r) => fitPolyline(r, true, tolerance, (35 * Math.PI) / 180))
    .filter((s): s is SubPath => !!s);
}

/** The points of a regular star: `points` tips at `outer`, the valleys at `outer · ratio`, the first tip up. */
export function starPoints(c: Vec2, outer: number, points: number, ratio: number): Vec2[] {
  const n = Math.max(3, Math.round(points));
  const out: Vec2[] = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? outer * ratio : outer;
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    out.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
  }
  return out;
}

/** A closed polyline as a subpath of straight segments. */
export function polylineSubpath(pts: readonly Vec2[], closed = true): SubPath {
  return { start: pts[0]!, segs: pts.slice(1).map((p) => ({ to: p })), closed };
}

// ── curve fitting (Philip J. Schneider, "An Algorithm for Automatically Fitting Digitized Curves", Graphics Gems) ──

/** A polyline as a subpath: split at corners, each run fitted with cubics within `tolerance`, straight runs as lines. */
export function fitPolyline(input: readonly Vec2[], closed: boolean, tolerance: number, corner: number): SubPath | null {
  const pts = dedupe(input, closed);
  if (pts.length < 2) return null;
  if (pts.length === 2) return { start: pts[0]!, segs: [{ to: pts[1]! }], closed };
  const n = pts.length;
  const turn = (i: number) => {
    const a = pts[(i - 1 + n) % n]!, b = pts[i]!, c = pts[(i + 1) % n]!;
    const u = unit(sub(b, a)), v = unit(sub(c, b));
    return Math.acos(Math.max(-1, Math.min(1, dot(u, v))));
  };
  const corners: number[] = [];
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) if (turn(i) > corner) corners.push(i);
  const segs: PathSeg[] = [];
  let start: Vec2;
  if (closed) {
    // A smooth loop starts anywhere; one with corners starts at its first corner, so every run ends on one.
    const first = corners[0] ?? 0;
    const loop = [...pts.slice(first), ...pts.slice(0, first), pts[first]!];
    const cut = corners.length ? [...corners.map((c) => (c - first + n) % n), n].sort((a, b) => a - b) : [0, n];
    start = loop[0]!;
    for (let k = 0; k + 1 < cut.length; k++) {
      const run = loop.slice(cut[k]!, cut[k + 1]! + 1);
      const smoothSeam = !corners.length;
      const t1 = smoothSeam ? unit(sub(loop[1]!, loop[n - 1]!)) : unit(sub(run[1]!, run[0]!));
      const t2 = smoothSeam ? unit(sub(loop[n - 1]!, loop[1]!)) : unit(sub(run[run.length - 2]!, run[run.length - 1]!));
      fitRun(run, t1, t2, tolerance, segs);
    }
  } else {
    const cut = [0, ...corners, n - 1];
    start = pts[0]!;
    for (let k = 0; k + 1 < cut.length; k++) {
      const run = pts.slice(cut[k]!, cut[k + 1]! + 1);
      fitRun(run, unit(sub(run[1]!, run[0]!)), unit(sub(run[run.length - 2]!, run[run.length - 1]!)), tolerance, segs);
    }
  }
  return { start, segs, closed };
}

function dedupe(pts: readonly Vec2[], closed: boolean): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) if (!out.length || len(sub(p, out[out.length - 1]!)) > 1e-6) out.push(p);
  if (closed && out.length > 1 && len(sub(out[0]!, out[out.length - 1]!)) < 1e-6) out.pop();
  return out;
}

/** A run between two corners: a line when every point is on its chord, else cubics. */
function fitRun(run: Vec2[], t1: Vec2, t2: Vec2, tol: number, out: PathSeg[]): void {
  const a = run[0]!, b = run[run.length - 1]!;
  if (run.length === 2 || run.every((p) => distToSegment(p, a, b) <= tol)) {
    out.push({ to: b });
    return;
  }
  fitCubic(run, 0, run.length - 1, t1, t2, tol, out, 0);
}

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a), l2 = dot(ab, ab);
  if (l2 < 1e-12) return len(sub(p, a));
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return len(sub(p, add(a, mul(ab, t))));
}

function fitCubic(d: Vec2[], first: number, last: number, t1: Vec2, t2: Vec2, tol: number, out: PathSeg[], depth: number): void {
  if (last - first === 1) {
    const dist = len(sub(d[last]!, d[first]!)) / 3;
    out.push({ c1: add(d[first]!, mul(t1, dist)), c2: add(d[last]!, mul(t2, dist)), to: d[last]! });
    return;
  }
  let u = chordParams(d, first, last);
  let bez = generate(d, first, last, u, t1, t2);
  let { max, split } = maxError(d, first, last, bez, u);
  if (max < tol) return void out.push({ c1: bez[1], c2: bez[2], to: bez[3] });
  if (max < tol * 4) {
    for (let i = 0; i < 4; i++) {
      u = reparameterize(d, first, last, u, bez);
      bez = generate(d, first, last, u, t1, t2);
      ({ max, split } = maxError(d, first, last, bez, u));
      if (max < tol) return void out.push({ c1: bez[1], c2: bez[2], to: bez[3] });
    }
  }
  if (depth > 24) return void out.push({ c1: bez[1], c2: bez[2], to: bez[3] });
  const center = unit(sub(d[split - 1]!, d[split + 1]!));
  fitCubic(d, first, split, t1, center, tol, out, depth + 1);
  fitCubic(d, split, last, mul(center, -1), t2, tol, out, depth + 1);
}

type Bez = [Vec2, Vec2, Vec2, Vec2];

function chordParams(d: Vec2[], first: number, last: number): number[] {
  const u = [0];
  for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1]! + len(sub(d[i]!, d[i - 1]!)));
  const total = u[u.length - 1]! || 1;
  return u.map((x) => x / total);
}

function generate(d: Vec2[], first: number, last: number, u: number[], t1: Vec2, t2: Vec2): Bez {
  const p0 = d[first]!, p3 = d[last]!;
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < u.length; i++) {
    const t = u[i]!, s = 1 - t;
    const b0 = s * s * s, b1 = 3 * t * s * s, b2 = 3 * t * t * s, b3 = t * t * t;
    const a1 = mul(t1, b1), a2 = mul(t2, b2);
    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);
    const tmp = sub(d[first + i]!, add(mul(p0, b0 + b1), mul(p3, b2 + b3)));
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let alpha1 = det ? (x0 * c11 - x1 * c01) / det : 0;
  let alpha2 = det ? (c00 * x1 - c01 * x0) / det : 0;
  const seg = len(sub(p3, p0)), eps = 1e-6 * seg;
  if (alpha1 < eps || alpha2 < eps) alpha1 = alpha2 = seg / 3;
  return [p0, add(p0, mul(t1, alpha1)), add(p3, mul(t2, alpha2)), p3];
}

function maxError(d: Vec2[], first: number, last: number, bez: Bez, u: number[]): { max: number; split: number } {
  let max = 0, split = Math.floor((first + last) / 2);
  for (let i = first + 1; i < last; i++) {
    const e = len(sub(bezier(...bez, u[i - first]!), d[i]!));
    if (e > max) (max = e), (split = i);
  }
  return { max, split };
}

function reparameterize(d: Vec2[], first: number, last: number, u: number[], bez: Bez): number[] {
  return u.map((t, i) => newton(bez, d[first + i]!, t));
}

function newton([p0, p1, p2, p3]: Bez, p: Vec2, t: number): number {
  const q = bezier(p0, p1, p2, p3, t);
  const d1 = [mul(sub(p1, p0), 3), mul(sub(p2, p1), 3), mul(sub(p3, p2), 3)];
  const d2 = [mul(sub(d1[1]!, d1[0]!), 2), mul(sub(d1[2]!, d1[1]!), 2)];
  const s = 1 - t;
  const q1 = add(add(mul(d1[0]!, s * s), mul(d1[1]!, 2 * s * t)), mul(d1[2]!, t * t));
  const q2 = add(mul(d2[0]!, s), mul(d2[1]!, t));
  const diff = sub(q, p);
  const den = dot(q1, q1) + dot(diff, q2);
  if (Math.abs(den) < 1e-12) return t;
  return Math.max(0, Math.min(1, t - dot(diff, q1) / den));
}

/** The anchors and handles of subpaths, for direct selection: `[subpath, index]` names an anchor (0 = start). */
export interface Anchor {
  sub: number;
  index: number;
  at: Vec2;
  /** The handle into this anchor (the previous segment's c2) and out of it (the next segment's c1). */
  in?: Vec2;
  out?: Vec2;
}

export function anchorsOf(subpaths: readonly SubPath[]): Anchor[] {
  const out: Anchor[] = [];
  subpaths.forEach((sp, s) => {
    const n = sp.segs.length;
    // A closed subpath whose last segment returns to its start draws that anchor once.
    const lastIsStart = !!sp.closed && n > 0 && len(sub(sp.segs[n - 1]!.to, sp.start)) < 1e-6;
    const count = lastIsStart ? n : n + 1;
    for (let i = 0; i < count; i++) {
      const at = i === 0 ? sp.start : sp.segs[i - 1]!.to;
      const incoming = i > 0 ? sp.segs[i - 1] : sp.closed && n ? sp.segs[n - 1] : undefined;
      const outgoing = sp.segs[i];
      out.push({
        sub: s,
        index: i,
        at,
        ...(incoming?.c2 ? { in: incoming.c2 } : {}),
        ...(outgoing?.c1 ? { out: outgoing.c1 } : {}),
      });
    }
  });
  return out;
}

/**
 * Subpaths with anchor `[sub, index]` (or one of its handles) moved by `delta`. Moving an anchor moves its handles
 * with it, as in Illustrator; moving a handle moves only that handle. A closed subpath whose last segment ends on
 * its start moves both ends together.
 */
export function moveAnchor(
  subpaths: readonly SubPath[],
  sub_: number,
  index: number,
  part: "anchor" | "in" | "out",
  delta: Vec2,
): SubPath[] {
  return subpaths.map((sp, s) => {
    if (s !== sub_) return sp;
    const n = sp.segs.length;
    const segs = sp.segs.map((g) => ({ ...g }));
    let start = sp.start;
    const lastIsStart = !!sp.closed && n > 0 && len(sub(sp.segs[n - 1]!.to, sp.start)) < 1e-6;
    const shift = (p: Vec2 | undefined) => (p ? add(p, delta) : p);
    const incoming = index > 0 ? index - 1 : sp.closed && n ? n - 1 : -1;
    if (part === "anchor") {
      if (index === 0) {
        start = add(start, delta);
        if (lastIsStart) segs[n - 1]!.to = add(segs[n - 1]!.to, delta);
      } else segs[index - 1]!.to = add(segs[index - 1]!.to, delta);
      if (incoming >= 0 && segs[incoming]!.c2) segs[incoming]!.c2 = shift(segs[incoming]!.c2);
      if (segs[index]?.c1) segs[index]!.c1 = shift(segs[index]!.c1);
    } else if (part === "in" && incoming >= 0 && segs[incoming]!.c2) segs[incoming]!.c2 = shift(segs[incoming]!.c2);
    else if (part === "out" && segs[index]?.c1) segs[index]!.c1 = shift(segs[index]!.c1);
    return { start, segs, closed: sp.closed };
  });
}

/** A shape as hit-testing needs it: its outline and whether it is filled or stroked. */
export interface HitShape extends PathShape {
  fill?: { kind: string };
  stroke?: { width: number; paint: { kind: string } };
  text?: unknown;
  /** Clipping-mask regions in page coordinates (`VShape.clip`): the shape is drawn, and hit, only inside all of them. */
  clip?: readonly (readonly SubPath[])[];
}

/** Whether `pt` is inside a region of closed subpaths (nonzero), as a clip path is filled. */
function insideRegion(region: readonly SubPath[], pt: Vec2): boolean {
  let winding = 0;
  for (const sp of region) {
    const p = flatten(sp, 0.5);
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!;
      if ((a.y <= pt.y) !== (b.y <= pt.y) && a.x + ((pt.y - a.y) / (b.y - a.y)) * (b.x - a.x) > pt.x) winding += b.y > a.y ? 1 : -1;
    }
  }
  return winding !== 0;
}

/**
 * Whether `pt` hits a shape as drawn: inside its fill (nonzero), or within `tol` of its stroke or of an unfilled
 * outline. A click in a crescent's hollow misses the crescent.
 */
export function hitsShape(s: HitShape, pt: Vec2, tol: number): boolean {
  if (s.clip?.some((region) => !insideRegion(region, pt))) return false;
  const subs = placedSubpaths(s);
  const filled = !!s.fill && s.fill.kind !== "none";
  const reach = tol + (s.stroke && s.stroke.paint.kind !== "none" ? s.stroke.width / 2 : 0);
  let winding = 0;
  for (const sp of subs) {
    const p = flatten(sp, 0.5);
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!;
      if (i === p.length - 1 && !sp.closed && !filled) break;
      if (distToSegment(pt, a, b) <= reach) return true;
      if (filled && (a.y <= pt.y) !== (b.y <= pt.y)) {
        const x = a.x + ((pt.y - a.y) / (b.y - a.y)) * (b.x - a.x);
        if (x > pt.x) winding += b.y > a.y ? 1 : -1;
      }
    }
  }
  return filled && winding !== 0;
}

/** Whether a point is inside a closed polygon (even-odd): the lasso's test. */
export function insidePolygon(pt: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The region an eraser stroke sweeps: its centreline grown by half its width, with round ends. */
export function strokeRegion(registry: GeometryOperatorRegistry, pts: readonly Vec2[], width: number): Ring[] {
  if (pts.length < 2) return [];
  const chain = polylineChain(pts, false);
  const out = evaluateGeometry(
    registry,
    "offset",
    { width, join: "round", cap: "round", tolerance: FLATTEN },
    chainValue(chain),
    { dim: "1D", vertexCount: pts.length, closed: false, simple: chainIsSimple(chain) },
    POLICY,
  );
  if (out.kind === "refuse") throw new Error(out.detail);
  if (out.value.dim !== "2D") throw new Error(`offset returned ${out.value.dim}, not a region`);
  return out.value.region.rings.map((r) => [...r]);
}

/** Shapes with a region cut out of them (the eraser), or null when the cut misses them. */
export function cutShapes(registry: GeometryOperatorRegistry, shapes: readonly PathShape[], cut: readonly Ring[]): SubPath[] | null {
  const rings = regionOf(shapes);
  const before = region(registry, "boolean", { op: "union", clip: { rings: [] } }, rings);
  const after = region(registry, "boolean", { op: "difference", clip: { rings: cut } }, before);
  const area = (rs: Ring[]) => rs.reduce((t, r) => t + ringArea(r), 0);
  if (Math.abs(area(after) - area(before)) < 0.5) return null;
  return ringsToSubpaths(after);
}

/** Whether `pt` is inside polygon rings (nonzero): the eraser's region as the kernel gives it. */
function insideRings(rings: readonly Ring[], pt: Vec2): boolean {
  let winding = 0;
  for (const p of rings)
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!;
      if ((a.y <= pt.y) !== (b.y <= pt.y) && a.x + ((pt.y - a.y) / (b.y - a.y)) * (b.x - a.x) > pt.x) winding += b.y > a.y ? 1 : -1;
    }
  return winding !== 0;
}

/** A segment as a cubic from `p0` (a line has its handles on its ends; a quadratic is the cubic it equals). */
interface Cubic {
  p0: Vec2;
  c1: Vec2;
  c2: Vec2;
  p3: Vec2;
  line: boolean;
}
function cubicOf(p0: Vec2, g: PathSeg): Cubic {
  if (!g.c1 && !g.c2) return { p0, c1: p0, c2: g.to, p3: g.to, line: true };
  const c1 = g.c1 && g.c2 ? g.c1 : add(p0, mul(sub(g.c1 ?? g.c2!, p0), 2 / 3));
  const c2 = g.c1 && g.c2 ? g.c2 : add(g.to, mul(sub(g.c1 ?? g.c2!, g.to), 2 / 3));
  return { p0, c1, c2, p3: g.to, line: false };
}
const cubicAt = (c: Cubic, t: number): Vec2 => (c.line ? lerp(c.p0, c.p3, t) : bezier(c.p0, c.c1, c.c2, c.p3, t));
/** The part of a cubic between t0 and t1 (de Casteljau twice), exact: the cut curve is the same curve. */
function cubicPart(c: Cubic, t0: number, t1: number): Cubic {
  if (c.line) return { p0: lerp(c.p0, c.p3, t0), c1: lerp(c.p0, c.p3, t0), c2: lerp(c.p0, c.p3, t1), p3: lerp(c.p0, c.p3, t1), line: true };
  const split = (q: Cubic, t: number): [Cubic, Cubic] => {
    const a = lerp(q.p0, q.c1, t), b = lerp(q.c1, q.c2, t), d = lerp(q.c2, q.p3, t);
    const e = lerp(a, b, t), f = lerp(b, d, t), m = lerp(e, f, t);
    return [{ p0: q.p0, c1: a, c2: e, p3: m, line: false }, { p0: m, c1: f, c2: d, p3: q.p3, line: false }];
  };
  const right = t0 > 0 ? split(c, t0)[1] : c;
  return t1 < 1 ? split(right, (t1 - t0) / (1 - t0))[0] : right;
}
const cubicSeg = (c: Cubic): PathSeg => (c.line ? { to: c.p3 } : { c1: c.c1, c2: c.c2, to: c.p3 });

/**
 * A stroke with a region cut out of it (the eraser on a line): the pieces of each subpath's centreline outside the
 * region, each one open subpath. A curve is split where it crosses the region's edge and keeps its exact shape on
 * either side; a path that crosses itself is cut by where it runs, not by where it crosses. A closed outline that is
 * cut opens, its piece through the start joined into one. A subpath the cut misses is kept as it is. Null when the cut
 * misses every subpath.
 */
export function cutStroke(shapes: readonly PathShape[], cut: readonly Ring[]): SubPath[] | null {
  const inside = (p: Vec2) => insideRings(cut, p);
  const out: SubPath[] = [];
  let touched = false;
  for (const sp of shapes.flatMap((s) => placedSubpaths(s))) {
    const segs: Cubic[] = [];
    let p0 = sp.start;
    for (const g of sp.segs) {
      segs.push(cubicOf(p0, g));
      p0 = g.to;
    }
    if (sp.closed && len(sub(p0, sp.start)) > SAME) segs.push(cubicOf(p0, { to: sp.start }));
    // Each segment in parts between the parameters where it crosses the region's edge: sampled every half pixel of
    // its control polygon, each change of side found by bisection.
    const parts: { c: Cubic; in: boolean }[] = [];
    for (const c of segs) {
      const reach = len(sub(c.c1, c.p0)) + len(sub(c.c2, c.c1)) + len(sub(c.p3, c.c2));
      const n = Math.min(4000, Math.max(8, Math.ceil(reach / 0.5)));
      const ts: number[] = [0];
      let was = inside(cubicAt(c, 0));
      for (let i = 1; i <= n; i++) {
        const t = i / n, now = inside(cubicAt(c, t));
        if (now === was) continue;
        let lo = (i - 1) / n, hi = t;
        for (let k = 0; k < 40; k++) {
          const m = (lo + hi) / 2;
          if (inside(cubicAt(c, m)) === was) lo = m;
          else hi = m;
        }
        ts.push((lo + hi) / 2);
        was = now;
      }
      ts.push(1);
      for (let i = 0; i + 1 < ts.length; i++) {
        const a = ts[i]!, b = ts[i + 1]!;
        if (b - a < 1e-9) continue;
        parts.push({ c: cubicPart(c, a, b), in: inside(cubicAt(c, (a + b) / 2)) });
      }
    }
    if (!parts.some((p) => p.in)) {
      out.push(sp);
      continue;
    }
    touched = true;
    const pieces: Cubic[][] = [[]];
    for (const p of parts) {
      if (p.in) {
        if (pieces[pieces.length - 1]!.length) pieces.push([]);
      } else pieces[pieces.length - 1]!.push(p.c);
    }
    if (!pieces[pieces.length - 1]!.length) pieces.pop();
    // A closed outline's last piece runs on into its first through the start.
    if (sp.closed && pieces.length > 1 && !parts[0]!.in && !parts[parts.length - 1]!.in) pieces[0] = [...pieces.pop()!, ...pieces[0]!];
    for (const cs of pieces) {
      const length = cs.reduce((t, c) => t + len(sub(c.p3, c.p0)) + len(sub(c.c1, c.p0)), 0);
      if (length > SAME) out.push({ start: cs[0]!.p0, segs: cs.map(cubicSeg), closed: false });
    }
  }
  return touched ? out : null;
}

function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i]!, q = r[(i + 1) % r.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * Subpaths as separate pieces: each outer outline with the holes inside it. The kernel winds holes against their
 * outline, so a ring whose signed area has the other sign than the largest ring's is a hole.
 */
export function splitPieces(subpaths: readonly SubPath[]): SubPath[][] {
  const rings = subpaths.map((sp) => ({ sp, poly: flatten(sp, 0.5) }));
  const signed = rings.map((r) => ringArea(r.poly));
  const main = Math.sign(signed.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0)) || 1;
  const outer = rings.map((r, i) => ({ ...r, i })).filter((r) => Math.sign(signed[r.i]!) === main);
  const pieces = outer.map((o) => [o.sp]);
  rings.forEach((r, i) => {
    if (Math.sign(signed[i]!) === main || !r.poly.length) return;
    // A hole goes with the smallest outline around it.
    const home = outer
      .map((o, k) => ({ k, area: Math.abs(signed[o.i]!), inside: insidePolygon(r.poly[0]!, o.poly) }))
      .filter((x) => x.inside)
      .sort((a, b) => a.area - b.area)[0];
    if (home) pieces[home.k]!.push(r.sp);
  });
  return pieces;
}

// ── anchor edits (Illustrator's Pen flyout, Scissors, Join, Average) ──────────────────────────────────────────────
// A subpath is read as a chain of knots (an anchor and its two handles); segment i runs from knot i to knot i+1, and a
// closed chain's last segment returns to knot 0. A quadratic segment becomes the cubic it equals. Each edit maps
// chains to chains and writes them back as subpaths, so the numbering is `anchorsOf`'s.

/** An anchor of a subpath list, as `anchorsOf` numbers it. */
export interface AnchorPick {
  sub: number;
  index: number;
}

interface Knot {
  at: Vec2;
  in?: Vec2;
  out?: Vec2;
}
interface Chain {
  knots: Knot[];
  closed: boolean;
}

const SAME = 1e-6;
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** A handle that sits on its anchor is no handle. */
const handle = (h: Vec2, at: Vec2): Vec2 | undefined => (len(sub(h, at)) > SAME ? h : undefined);

function toChain(sp: SubPath): Chain {
  const knots: Knot[] = [{ at: sp.start }];
  let p0 = sp.start;
  for (const g of sp.segs) {
    const prev = knots[knots.length - 1]!;
    let c1: Vec2 | undefined, c2: Vec2 | undefined;
    if (g.c1 && g.c2) (c1 = g.c1), (c2 = g.c2);
    else if (g.c1 || g.c2) {
      const q = (g.c1 ?? g.c2)!;
      c1 = add(p0, mul(sub(q, p0), 2 / 3));
      c2 = add(g.to, mul(sub(q, g.to), 2 / 3));
    }
    const out = c1 && handle(c1, p0), inn = c2 && handle(c2, g.to);
    if (out) prev.out = out;
    knots.push({ at: g.to, ...(inn ? { in: inn } : {}) });
    p0 = g.to;
  }
  const closed = !!sp.closed;
  if (closed && knots.length > 1 && len(sub(knots[knots.length - 1]!.at, sp.start)) < SAME) {
    const last = knots.pop()!;
    if (last.in) knots[0]!.in = last.in;
  }
  if (!closed) {
    delete knots[0]!.in;
    delete knots[knots.length - 1]!.out;
  }
  return { knots, closed };
}

function segOf(a: Knot, b: Knot): PathSeg {
  return a.out || b.in ? { c1: a.out ?? a.at, c2: b.in ?? b.at, to: b.at } : { to: b.at };
}

function fromChain(c: Chain): SubPath {
  const k = c.knots;
  const segs = k.slice(1).map((b, i) => segOf(k[i]!, b));
  if (c.closed && k.length > 1) {
    const last = segOf(k[k.length - 1]!, k[0]!);
    // A straight closing segment is the Z itself.
    if (last.c1) segs.push(last);
  }
  return { start: k[0]!.at, segs, closed: c.closed };
}

const segCount = (c: Chain) => (c.closed ? c.knots.length : c.knots.length - 1);

/** The cubic (or line) of segment `i`: its four control points, `curved` false for a line. */
function segPoints(c: Chain, i: number): { p: Bez; curved: boolean } {
  const a = c.knots[i]!, b = c.knots[(i + 1) % c.knots.length]!;
  return { p: [a.at, a.out ?? a.at, b.in ?? b.at, b.at], curved: !!(a.out || b.in) };
}

function edit(subpaths: readonly SubPath[], s: number, fn: (c: Chain) => Chain[] | Chain | null): SubPath[] {
  const out: SubPath[] = [];
  subpaths.forEach((sp, i) => {
    if (i !== s) return void out.push(sp);
    const r = fn(toChain(sp));
    for (const c of r === null ? [] : Array.isArray(r) ? r : [r]) if (c.knots.length > 1) out.push(fromChain(c));
  });
  return out;
}

/** The point of the subpaths nearest `pt`: which segment, its parameter, the point and its distance. */
export function nearestOnPath(
  subpaths: readonly SubPath[],
  pt: Vec2,
): { sub: number; seg: number; t: number; at: Vec2; dist: number } | null {
  let best: { sub: number; seg: number; t: number; at: Vec2; dist: number } | null = null;
  subpaths.forEach((sp, s) => {
    const c = toChain(sp);
    for (let i = 0; i < segCount(c); i++) {
      const { p, curved } = segPoints(c, i);
      let t: number;
      if (!curved) {
        const ab = sub(p[3], p[0]), l2 = dot(ab, ab);
        t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, dot(sub(pt, p[0]), ab) / l2));
      } else {
        const N = 64;
        t = 0;
        let d = Infinity;
        for (let k = 0; k <= N; k++) {
          const e = len(sub(bezier(...p, k / N), pt));
          if (e < d) (d = e), (t = k / N);
        }
        // Narrow the bracket around the best sample (the distance is unimodal there).
        let lo = Math.max(0, t - 1 / N), hi = Math.min(1, t + 1 / N);
        for (let k = 0; k < 40; k++) {
          const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
          if (len(sub(bezier(...p, m1), pt)) < len(sub(bezier(...p, m2), pt))) hi = m2;
          else lo = m1;
        }
        t = (lo + hi) / 2;
      }
      const at = curved ? bezier(...p, t) : lerp(p[0], p[3], t);
      const dist = len(sub(at, pt));
      if (!best || dist < best.dist) best = { sub: s, seg: i, t, at, dist };
    }
  });
  return best;
}

function splitChain(c: Chain, seg: number, t: number): Chain {
  const n = c.knots.length;
  const knots = c.knots.map((k) => ({ ...k }));
  const a = knots[seg]!, b = knots[(seg + 1) % n]!;
  const { p, curved } = segPoints(c, seg);
  let mid: Knot;
  if (!curved) mid = { at: lerp(p[0], p[3], t) };
  else {
    const p01 = lerp(p[0], p[1], t), p12 = lerp(p[1], p[2], t), p23 = lerp(p[2], p[3], t);
    const p012 = lerp(p01, p12, t), p123 = lerp(p12, p23, t);
    a.out = p01;
    b.in = p23;
    mid = { in: p012, at: lerp(p012, p123, t), out: p123 };
  }
  knots.splice(seg + 1, 0, mid);
  return { knots, closed: c.closed };
}

/** Add Anchor Point: a new anchor at `t` of segment `seg`, the outline unchanged (de Casteljau). */
export function insertAnchor(subpaths: readonly SubPath[], s: number, seg: number, t: number): SubPath[] {
  return edit(subpaths, s, (c) => (seg >= 0 && seg < segCount(c) ? splitChain(c, seg, Math.max(0, Math.min(1, t))) : c));
}

/** Delete Anchor Point: its neighbours joined by one segment that keeps their outer handles. */
export function deleteAnchor(subpaths: readonly SubPath[], s: number, index: number): SubPath[] {
  return edit(subpaths, s, (c) => {
    if (index < 0 || index >= c.knots.length) return c;
    const knots = c.knots.filter((_, i) => i !== index).map((k) => ({ ...k }));
    if (!c.closed && knots.length) {
      delete knots[0]!.in;
      delete knots[knots.length - 1]!.out;
    }
    return { knots, closed: c.closed && knots.length > 2 };
  });
}

/** Whether an anchor has a handle (a smooth anchor, for the Anchor Point tool). */
export function isSmooth(subpaths: readonly SubPath[], s: number, index: number): boolean {
  const sp = subpaths[s];
  if (!sp) return false;
  const k = toChain(sp).knots[index];
  return !!k && ((!!k.in && len(sub(k.in, k.at)) > SAME) || (!!k.out && len(sub(k.out, k.at)) > SAME));
}

/** The knots before and after `i`, or undefined at an open end. */
function neighbours(c: Chain, i: number): { prev?: Knot; next?: Knot } {
  const n = c.knots.length;
  return {
    prev: i > 0 ? c.knots[i - 1] : c.closed ? c.knots[n - 1] : undefined,
    next: i < n - 1 ? c.knots[i + 1] : c.closed ? c.knots[0] : undefined,
  };
}

/**
 * Anchor Point tool, click: a smooth anchor becomes a corner (both handles go); a corner becomes smooth, its handles
 * along the line through its neighbours, each a third of its segment long.
 */
export function convertAnchor(subpaths: readonly SubPath[], s: number, index: number): SubPath[] {
  const smooth = isSmooth(subpaths, s, index);
  return edit(subpaths, s, (c) => {
    const knots = c.knots.map((k) => ({ ...k }));
    const k = knots[index];
    if (!k) return c;
    if (smooth) {
      delete k.in;
      delete k.out;
    } else {
      const { prev, next } = neighbours(c, index);
      const dir = unit(sub(next?.at ?? k.at, prev?.at ?? k.at));
      if (prev) k.in = sub(k.at, mul(dir, len(sub(k.at, prev.at)) / 3));
      if (next) k.out = add(k.at, mul(dir, len(sub(next.at, k.at)) / 3));
    }
    return { knots, closed: c.closed };
  });
}

/** Anchor Point tool, drag: symmetric handles pulled out of the anchor, the out handle at `out`. */
export function dragAnchorHandles(subpaths: readonly SubPath[], s: number, index: number, out: Vec2): SubPath[] {
  return edit(subpaths, s, (c) => {
    const knots = c.knots.map((k) => ({ ...k }));
    const k = knots[index];
    if (!k) return c;
    const { prev, next } = neighbours(c, index);
    if (next) k.out = out;
    if (prev) k.in = sub(mul(k.at, 2), out);
    // An open path's last anchor has no out segment: the drag sets its in handle opposite the pointer.
    return { knots, closed: c.closed };
  });
}

/**
 * Scissors: the subpath cut at an anchor, or at `t` of a segment. A closed subpath opens there (it starts and ends at
 * the cut); an open one splits in two. A cut at an open path's end changes nothing.
 */
export function cutAt(subpaths: readonly SubPath[], s: number, at: { index: number } | { seg: number; t: number }): SubPath[] {
  return edit(subpaths, s, (c0) => {
    let c = c0;
    let index: number;
    if ("index" in at) index = at.index;
    else if (at.t <= 1e-6) index = at.seg;
    else if (at.t >= 1 - 1e-6) index = (at.seg + 1) % c.knots.length;
    else {
      c = splitChain(c, at.seg, at.t);
      index = at.seg + 1;
    }
    const n = c.knots.length;
    if (index < 0 || index >= n) return c0;
    const knots = c.knots.map((k) => ({ ...k }));
    if (c.closed) {
      const ring = [...knots.slice(index), ...knots.slice(0, index)];
      const head = { ...ring[0]! }, tail = { ...ring[0]! };
      delete head.in;
      delete tail.out;
      return { knots: [head, ...ring.slice(1), tail], closed: false };
    }
    if (index === 0 || index === n - 1) return c0;
    const left = knots.slice(0, index + 1), right = knots.slice(index).map((k) => ({ ...k }));
    left[left.length - 1] = { ...left[left.length - 1]! };
    delete left[left.length - 1]!.out;
    delete right[0]!.in;
    return [
      { knots: left, closed: false },
      { knots: right, closed: false },
    ];
  });
}

function reversed(c: Chain): Chain {
  return { knots: [...c.knots].reverse().map((k) => ({ at: k.at, ...(k.out ? { in: k.out } : {}), ...(k.in ? { out: k.in } : {}) })), closed: c.closed };
}

function joinChains(a: Chain, b: Chain): Chain {
  const end = (c: Chain, last: boolean) => c.knots[last ? c.knots.length - 1 : 0]!.at;
  // The four ways two open paths meet end to end; the nearest pair is joined.
  const ways: [Chain, Chain][] = [
    [a, b],
    [a, reversed(b)],
    [reversed(a), b],
    [reversed(a), reversed(b)],
  ];
  const [x, y] = ways.reduce((best, w) => (len(sub(end(w[0], true), end(w[1], false))) < len(sub(end(best[0], true), end(best[1], false))) ? w : best));
  const xs = x.knots.map((k) => ({ ...k })), ys = y.knots.map((k) => ({ ...k }));
  if (len(sub(xs[xs.length - 1]!.at, ys[0]!.at)) < 0.01) {
    const merged = { ...xs[xs.length - 1]!, ...(ys[0]!.out ? { out: ys[0]!.out } : {}) };
    return { knots: [...xs.slice(0, -1), merged, ...ys.slice(1)], closed: false };
  }
  delete xs[xs.length - 1]!.out;
  delete ys[0]!.in;
  return { knots: [...xs, ...ys], closed: false };
}

/** Two open subpaths (of two path nodes) as one: their nearest ends joined by a straight segment, or merged. */
export function joinTwo(a: SubPath, b: SubPath): SubPath {
  return fromChain(joinChains(toChain(a), toChain(b)));
}

function closeChain(c: Chain): Chain {
  const knots = c.knots.map((k) => ({ ...k }));
  if (knots.length > 2 && len(sub(knots[0]!.at, knots[knots.length - 1]!.at)) < 0.01) {
    const last = knots.pop()!;
    if (last.in) knots[0]!.in = last.in;
  }
  return { knots, closed: knots.length > 1 };
}

/**
 * Join (Ctrl+J): with two open subpaths (the picked ones, else the first two), their nearest ends joined; with one,
 * it is closed (its ends merged when they meet).
 */
export function joinPaths(subpaths: readonly SubPath[], picks?: readonly AnchorPick[]): SubPath[] {
  const chosen = picks?.length ? [...new Set(picks.map((p) => p.sub))] : subpaths.map((_, i) => i);
  const open = chosen.filter((i) => subpaths[i] && !subpaths[i]!.closed);
  if (open.length >= 2) {
    const [i, j] = open as [number, number];
    const joined = fromChain(joinChains(toChain(subpaths[i]!), toChain(subpaths[j]!)));
    return subpaths.flatMap((sp, k) => (k === i ? [joined] : k === j ? [] : [sp]));
  }
  if (open.length === 1) return edit(subpaths, open[0]!, closeChain);
  return [...subpaths];
}

/** The picked anchors moved by `delta`, each with its handles. */
export function moveAnchors(subpaths: readonly SubPath[], picks: readonly AnchorPick[], delta: Vec2): SubPath[] {
  return moveEach(subpaths, picks, () => delta);
}

function moveEach(subpaths: readonly SubPath[], picks: readonly AnchorPick[], by: (at: Vec2) => Vec2): SubPath[] {
  return subpaths.map((sp, s) => {
    const mine = new Set(picks.filter((p) => p.sub === s).map((p) => p.index));
    if (!mine.size) return sp;
    const c = toChain(sp);
    const knots = c.knots.map((k, i) => {
      if (!mine.has(i)) return k;
      const d = by(k.at);
      return { at: add(k.at, d), ...(k.in ? { in: add(k.in, d) } : {}), ...(k.out ? { out: add(k.out, d) } : {}) };
    });
    return fromChain({ knots, closed: c.closed });
  });
}

/** Average (Alt+Ctrl+J): the picked anchors moved to their mean, on both axes or one. */
export function averageAnchors(subpaths: readonly SubPath[], picks: readonly AnchorPick[], axis: "both" | "horizontal" | "vertical" = "both"): SubPath[] {
  const all = anchorsOf(subpaths);
  const at = picks.map((p) => all.find((a) => a.sub === p.sub && a.index === p.index)?.at).filter((p): p is Vec2 => !!p);
  if (!at.length) return [...subpaths];
  const mean = { x: at.reduce((t, p) => t + p.x, 0) / at.length, y: at.reduce((t, p) => t + p.y, 0) / at.length };
  // Horizontal average lines the anchors up on one horizontal line (a common y), as Illustrator's.
  return moveEach(subpaths, picks, (p) => ({ x: axis === "horizontal" ? 0 : mean.x - p.x, y: axis === "vertical" ? 0 : mean.y - p.y }));
}

/** The anchors inside a rectangle (the direct selection's marquee). */
export function anchorsInRect(subpaths: readonly SubPath[], r: { x: number; y: number; w: number; h: number }): AnchorPick[] {
  const x0 = Math.min(r.x, r.x + r.w), x1 = Math.max(r.x, r.x + r.w), y0 = Math.min(r.y, r.y + r.h), y1 = Math.max(r.y, r.y + r.h);
  return anchorsOf(subpaths)
    .filter((a) => a.at.x >= x0 && a.at.x <= x1 && a.at.y >= y0 && a.at.y <= y1)
    .map(({ sub: s, index }) => ({ sub: s, index }));
}

/** The anchors inside a lasso loop. */
export function anchorsInPolygon(subpaths: readonly SubPath[], poly: readonly Vec2[]): AnchorPick[] {
  return anchorsOf(subpaths)
    .filter((a) => insidePolygon(a.at, poly))
    .map(({ sub: s, index }) => ({ sub: s, index }));
}
