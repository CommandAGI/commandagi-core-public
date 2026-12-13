/**
 * CURVES IN SPACE: what a sweep follows when its path is not drawn on one plane (`SpaceCurve`, a `curve` feature).
 *
 * This module says exactly what the curve is with no kernel (a polyline's lines and bends, a helix, a spline's poles
 * and knots), so its start plane, its length and its samples are known headless and the same on every engine. The
 * kernel only makes the wire. It holds the two checks a sweep along a curve needs before the kernel is asked:
 *
 *   - the tube rule: a profile that reaches `ρ` from the path sweeps a solid that crosses itself where the path bends
 *     tighter than `ρ` (curvature × ρ ≥ 1), or where two parts of the path that are not neighbours come nearer than
 *     2ρ. OCCT builds such a pipe and answers with a body; the check refuses it as `self_intersection` instead.
 *   - a twist: the profile turned evenly about the path, made as a guide curve that winds about the path in a
 *     rotation-minimizing frame (OCCT's pipe shell has no rotation law, and a guide is what orients a section).
 *
 * The spline is our own interpolation (`splineSpec`), handed to the kernel as an exact NURBS. occt-wasm's
 * `interpolatePointsWithTangents` scales the end tangents its own way: through 49 points of a helix it made a hook at
 * the last point (a bend of radius 0.18 mm on a 20 mm helix, and 274 mm of curve for 258), 2026-10-22.
 */
import type { CurveFeature } from "@commandagi/3d-core/types";
import { ShapeUtils, Vector2 } from "three";
import { V, type Vec2, type Vec3 } from "../kernel/geom";
import type { NurbsCurveSpec, OccApi, ShapeHandle } from "../kernel/occ/api";
import { refuse, type Profile, type Refusal, type SpaceCurve } from "./geometry";

/**
 * The convex pieces a tube check carries separately, so recesses and holes stay empty. Straight-sided loops are
 * exact. An arc that rounds a convex corner (its circle on the material's side) stands for the corner its end
 * tangents meet, which encloses the rounding from outside — so a rounded outline keeps its recesses too. A fillet
 * (its circle on the void's side: it adds material no chord or tangent corner encloses), a circle, an ellipse or a
 * spline has no such enclosure: the whole region keeps its convex hull (the return is undefined).
 */
export function profileCells(profile: Profile): Vec3[][] | undefined {
  const cells: Vec3[][] = [];
  for (const region of profile.regions) {
    const loops: Vector2[][] = [];
    for (const [outer, loop] of [[true, region.outer], ...region.holes.map((h) => [false, h] as const)] as [boolean, typeof region.outer][]) {
      if (!loop.length) return undefined;
      // The edges as directed ends, each with its arc where it is one.
      type End = { from: Vector2; to: Vector2; arc?: { center: Vector2; radius: number; ccw: boolean } };
      const raw: { a: Vector2; b: Vector2; arc?: { center: Vector2; radius: number } }[] = [];
      for (const e of loop) {
        if (e.type === "line") raw.push({ a: new Vector2(...e.a), b: new Vector2(...e.b) });
        else if (e.type === "arc") {
          const center = new Vector2(...e.center), start = new Vector2(...e.start), end = new Vector2(...e.end);
          const radius = center.distanceTo(start);
          // A full circle drawn as an arc, or an end off its circle, is not a corner to stand for.
          if (!(radius > 1e-12) || start.distanceToSquared(end) < 1e-18 || Math.abs(center.distanceTo(end) - radius) > 1e-9 * Math.max(1, radius)) return undefined;
          raw.push({ a: start, b: end, arc: { center, radius } });
        } else return undefined;
      }
      // Chain the edges end to end into one traversal (each edge turned to join).
      const first = raw.shift()!;
      const path: End[] = [{ from: first.a, to: first.b, arc: first.arc ? { ...first.arc, ccw: true } : undefined }];
      let end = first.b;
      while (raw.length) {
        const at = raw.findIndex((e) => e.a.distanceToSquared(end) < 1e-18 || e.b.distanceToSquared(end) < 1e-18);
        if (at < 0) return undefined;
        const e = raw.splice(at, 1)[0]!;
        const ahead = e.a.distanceToSquared(end) < 1e-18;
        path.push({
          from: ahead ? e.a : e.b,
          to: ahead ? e.b : e.a,
          arc: e.arc ? { ...e.arc, ccw: ahead } : undefined,
        });
        end = path.at(-1)!.to;
      }
      if (path[0]!.from.distanceToSquared(end) >= 1e-18) return undefined;
      // The material's side of the traversal: inside an outer loop, outside a hole, whichever way it is drawn.
      let twice = 0;
      for (const e of path) twice += e.from.x * e.to.y - e.to.x * e.from.y;
      if (!(Math.abs(twice) > 1e-18)) return undefined;
      const materialLeft = outer === twice > 0;
      const points: Vector2[] = [path[0]!.from];
      for (const e of path) {
        if (e.arc) {
          const { center, radius, ccw } = e.arc;
          const a0 = Math.atan2(e.from.y - center.y, e.from.x - center.x);
          const sweep = ((Math.atan2(e.to.y - center.y, e.to.x - center.x) - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          const turn = ccw ? sweep : 2 * Math.PI - sweep;
          // The tangents of a turn of π or more meet on the wrong side (or not at all): no corner to stand for.
          if (turn >= Math.PI - 1e-9) return undefined;
          const mid = ccw ? a0 + sweep / 2 : a0 + sweep + turn / 2;
          const radial: Vec2 = [Math.cos(mid), Math.sin(mid)];
          const at: Vec2 = ccw ? [-radial[1], radial[0]] : [radial[1], -radial[0]];
          const material: Vec2 = materialLeft ? [-at[1], at[0]] : [at[1], -at[0]];
          const centreward: Vec2 = [-radial[0], -radial[1]];
          // The circle on the void's side is a fillet: it adds material no straight enclosure holds.
          if (centreward[0] * material[0] + centreward[1] * material[1] <= 1e-12) return undefined;
          const corner = 1 / Math.cos(turn / 2);
          points.push(new Vector2(center.x + radius * corner * radial[0], center.y + radius * corner * radial[1]));
        }
        points.push(e.to);
      }
      points.pop();
      loops.push(points);
    }
    const triangles = ShapeUtils.triangulateShape(loops[0]!, loops.slice(1));
    const points = loops.flat();
    const area = Math.abs(ShapeUtils.area(loops[0]!)) - loops.slice(1).reduce((sum, loop) => sum + Math.abs(ShapeUtils.area(loop)), 0);
    const covered = triangles.reduce((sum, tri) => sum + Math.abs(ShapeUtils.area(tri.map((i) => points[i]!))), 0);
    // A failed triangulation must not weaken admission.
    if (!(area > 0) || Math.abs(covered - area) > 1e-10 * area) return undefined;
    const { origin, u, v } = profile.frame;
    for (const tri of triangles) cells.push(tri.map((i) => V.add(origin, V.add(V.scale(u, points[i]!.x), V.scale(v, points[i]!.y)))));
  }
  return cells.length ? cells : undefined;
}

/** One point of a sampled curve: where, which way (unit), and how far along it. */
export interface CurveSample {
  point: Vec3;
  tangent: Vec3;
  s: number;
}

/** A curve as samples, in smooth pieces: the tangent turns continuously inside a piece and may jump between two. */
export interface SampledCurve {
  pieces: CurveSample[][];
  length: number;
  closed: boolean;
}

/** A polyline's segment: a line, or the arc of a rounded corner (counter-clockwise about `normal`). */
export type PolylineSegment =
  | { type: "line"; a: Vec3; b: Vec3 }
  | { type: "arc"; center: Vec3; start: Vec3; end: Vec3; normal: Vec3; radius: number; angle: number };

const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : Math.abs(v) >= 1 ? v.toFixed(3) : v.toPrecision(3));
const at = (p: Vec3) => `(${p.map(fmt).join(", ")})`;

/** The points with neighbours closer than 1e-9 merged, and the closing point dropped for a closed curve. */
function distinct(points: Vec3[], closed: boolean): Vec3[] {
  const out = points.filter((p, i) => i === 0 || V.dist(p, points[i - 1]!) > 1e-9);
  if (closed && out.length > 1 && V.dist(out[0]!, out[out.length - 1]!) <= 1e-9) out.pop();
  return out;
}

/**
 * A polyline through `points`, each corner an arc of `bendRadius` tangent to both lines (sharp without one).
 * Refused when a bend does not fit between its neighbours, or when the polyline turns straight back on itself.
 */
export function polylineSegments(points: Vec3[], bendRadius: number | undefined, closed: boolean): PolylineSegment[] {
  const pts = distinct(points, closed);
  if (pts.length < 2 || (closed && pts.length < 3)) throw refuse("no_solution", `a ${closed ? "closed " : ""}polyline needs ${closed ? 3 : 2} distinct points`);
  const n = pts.length;
  const corner = (i: number) => {
    const p = pts[i]!;
    const d1 = V.normalize(V.sub(p, pts[(i - 1 + n) % n]!));
    const d2 = V.normalize(V.sub(pts[(i + 1) % n]!, p));
    const theta = Math.acos(Math.max(-1, Math.min(1, V.dot(d1, d2))));
    if (theta > Math.PI - 1e-9) throw refuse("self_intersection", `the polyline turns straight back on itself at point ${i} ${at(p)}`);
    return { p, d1, d2, theta, trim: bendRadius && theta > 1e-9 ? bendRadius * Math.tan(theta / 2) : 0 };
  };
  const corners = pts.map((_, i) => (closed || (i > 0 && i < n - 1) ? corner(i) : null));
  const segs: PolylineSegment[] = [];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const j = (i + 1) % n;
    const a = pts[i]!, b = pts[j]!;
    const l = V.dist(a, b);
    const t0 = corners[i]?.trim ?? 0, t1 = corners[j]?.trim ?? 0;
    if (t0 + t1 > l + 1e-9)
      throw refuse(
        "radius_too_large",
        `the bend radius ${fmt(bendRadius!)} does not fit between points ${i} ${at(a)} and ${j} ${at(b)}: its bends take ` +
          `${fmt(t0 + t1)} of the ${fmt(l)} between them`,
      );
    const d = V.normalize(V.sub(b, a));
    const from = V.add(a, V.scale(d, t0)), to = V.sub(b, V.scale(d, t1));
    if (V.dist(from, to) > 1e-9) segs.push({ type: "line", a: from, b: to });
    const c = corners[j];
    if (c && c.trim > 0 && (closed || j < n - 1)) {
      const r = bendRadius!;
      const start = V.sub(c.p, V.scale(c.d1, c.trim));
      const end = V.add(c.p, V.scale(c.d2, c.trim));
      const center = V.add(c.p, V.scale(V.normalize(V.sub(c.d2, c.d1)), r / Math.cos(c.theta / 2)));
      segs.push({ type: "arc", center, start, end, normal: V.normalize(V.cross(c.d1, c.d2)), radius: r, angle: c.theta });
    }
  }
  return segs;
}

/** A helix's frame: its start point direction `x`, `y = axis × x` (negated for a left hand), its rise per radian. */
function helixFrame(c: Extract<SpaceCurve, { kind: "helix" }>) {
  const a = V.normalize(c.axis);
  const ref = c.start ?? [1, 0, 0];
  const planar = V.sub(ref, V.scale(a, V.dot(ref, a)));
  if (V.len(planar) < 1e-9) throw refuse("no_solution", `the helix's start direction ${at(ref)} is along its axis ${at(c.axis)}`);
  const x = V.normalize(planar);
  const y = V.scale(V.cross(a, x), c.rightHanded === false ? -1 : 1);
  return { a, x, y, rise: c.pitch / (2 * Math.PI) };
}

/**
 * THE SPLINE THROUGH THE POINTS: the C2 cubic B-spline that interpolates them at chord-length parameters (so the
 * parameter is about the length along it), leaving the first point along `startTangent` and arriving at the last
 * along `endTangent` (only their directions count) at speed `scale` (1: unit speed). An end with no tangent takes
 * Bessel's: the direction of the parabola through its three nearest points. An inner point with a tangent (`inner`)
 * cuts the spline into pieces, each C2 and interpolated with that tangent at its ends, joined with the knot there
 * three times (C1: one direction, one speed). `scale` is one speed for every given tangent, or one per given tangent
 * in order along the curve: the start's, the inner ones', the end's (build123d's tangent scalars).
 * A closed spline is the periodic one: C2 at every point, its first among them (`periodicSlopes`).
 * (Piegl & Tiller, The NURBS Book, § 9.2.4: cubic interpolation with end derivatives.)
 */
export function splineSpec(
  points: Vec3[],
  startTangent?: Vec3,
  endTangent?: Vec3,
  closed = false,
  inner: { at: number; direction: Vec3 }[] = [],
  scale: number | number[] = 1,
): NurbsCurveSpec {
  if (closed) {
    const open = distinct(points, true);
    const Q = [...open, open[0]!];
    // The periodic spline's slope at its first point: given as both end derivatives, the clamped C2 interpolant is
    // the periodic one (it is unique, and the periodic spline meets every condition it is built from).
    const D = periodicSlopes(open)[0]!;
    return piece(Q, D, D);
  }
  // Inner tangents name points by their index as given: then the points are distinct (checkCurve).
  const Q = inner.length ? points : distinct(points, false);
  const cuts = [...inner].sort((a, b) => a.at - b.at);
  // The given tangents in order along the curve, each with its speed.
  const order = [...(startTangent ? [0] : []), ...cuts.map((c) => c.at), ...(endTangent ? [Q.length - 1] : [])];
  const speed = (at: number) => (Array.isArray(scale) ? scale[order.indexOf(at)]! : scale);
  const given = (d: Vec3 | undefined, at: number) => (d ? V.scale(V.normalize(d), speed(at)) : undefined);
  const ends = [0, ...cuts.map((c) => c.at), Q.length - 1];
  const tangentAt = new Map<number, Vec3 | undefined>([
    [0, given(startTangent, 0)],
    [Q.length - 1, given(endTangent, Q.length - 1)],
    ...cuts.map((c) => [c.at, given(c.direction, c.at)] as [number, Vec3]),
  ]);
  let out: NurbsCurveSpec | null = null;
  for (let k = 0; k + 1 < ends.length; k++) {
    const a = ends[k]!, b = ends[k + 1]!;
    const next = piece(Q.slice(a, b + 1), tangentAt.get(a), tangentAt.get(b));
    if (!out) {
      out = next;
      continue;
    }
    // Joined at the shared point: the later piece's knots moved on by the length so far, the join knot three times.
    const shift: number = out.knots[out.knots.length - 1]!;
    out = {
      poles: [...out.poles, ...next.poles.slice(1)],
      knots: [...out.knots, ...next.knots.slice(1).map((u) => u + shift)],
      multiplicities: [...out.multiplicities.slice(0, -1), 3, ...next.multiplicities.slice(1)],
      degree: 3,
    };
  }
  return out!;
}

/**
 * One C2 piece through `Q` at chord-length parameters, with end derivatives `D0in` and `Dnin` (absent: Bessel's at
 * unit speed; on a piece of two points, the parabola's that the other end's derivative gives, or the chord's).
 */
function piece(Q: Vec3[], D0in?: Vec3, Dnin?: Vec3): NurbsCurveSpec {
  const n = Q.length - 1;
  const u = [0];
  for (let k = 1; k <= n; k++) u.push(u[k - 1]! + V.dist(Q[k]!, Q[k - 1]!));
  const chord = V.normalize(V.sub(Q[1]!, Q[0]!));
  // The parabola through both ends with one end's derivative d has 2·(Q1 − Q0)/h − d at the other.
  const other = (d: Vec3) => V.sub(V.scale(V.sub(Q[1]!, Q[0]!), 2 / u[1]!), d);
  const D0 = D0in ?? (n === 1 ? (Dnin ? other(Dnin) : chord) : parabolaSlope(Q[0]!, u[0]!, Q[1]!, u[1]!, Q[2]!, u[2]!, u[0]!));
  const Dn = Dnin ?? (n === 1 ? (D0in ? other(D0in) : chord) : parabolaSlope(Q[n - 2]!, u[n - 2]!, Q[n - 1]!, u[n - 1]!, Q[n]!, u[n]!, u[n]!));
  // Knots 0,0,0,0,u1,…,u(n−1),un,un,un,un; poles P0 … P(n+2).
  const U = [0, 0, 0, ...u, u[n]!, u[n]!, u[n]!];
  const P: Vec3[] = new Array(n + 3);
  P[0] = Q[0]!;
  P[1] = V.add(Q[0]!, V.scale(D0, (u[1]! - u[0]!) / 3));
  P[n + 1] = V.sub(Q[n]!, V.scale(Dn, (u[n]! - u[n - 1]!) / 3));
  P[n + 2] = Q[n]!;
  if (n >= 2) {
    // Q[k] = a·P[k] + b·P[k+1] + c·P[k+2] for k = 1 … n−1: tridiagonal in P[2] … P[n] (Thomas's algorithm).
    const rows = Array.from({ length: n - 1 }, (_, i) => cubicBasisAtKnot(U, i + 1));
    const m = n - 1;
    const cp: number[] = new Array(m), dp: Vec3[] = new Array(m);
    for (let i = 0; i < m; i++) {
      const [a, b, c] = rows[i]!;
      let rhs = Q[i + 1]!;
      if (i === 0) rhs = V.sub(rhs, V.scale(P[1]!, a));
      if (i === m - 1) rhs = V.sub(rhs, V.scale(P[n + 1]!, c));
      const lower = i === 0 ? 0 : a;
      const denom = b - lower * (i === 0 ? 0 : cp[i - 1]!);
      cp[i] = i === m - 1 ? 0 : c / denom;
      dp[i] = V.scale(V.sub(rhs, V.scale(i === 0 ? [0, 0, 0] : dp[i - 1]!, lower)), 1 / denom);
    }
    for (let i = m - 1; i >= 0; i--) P[i + 2] = i === m - 1 ? dp[i]! : V.sub(dp[i]!, V.scale(P[i + 3]!, cp[i]!));
  }
  return { poles: P, knots: u, multiplicities: u.map((_, i) => (i === 0 || i === n ? 4 : 1)), degree: 3 };
}

/**
 * The first derivatives of the periodic C2 cubic through the closed loop `P` (its last point joins its first) at
 * chord-length parameters: with h_k the chord after point k, each point k holds
 * h_k·m(k−1) + 2(h(k−1) + h_k)·m(k) + h(k−1)·m(k+1) = 3·(h_k·(P_k − P(k−1))/h(k−1) + h(k−1)·(P(k+1) − P_k)/h_k),
 * a cyclic tridiagonal system, solved by Thomas's algorithm with the Sherman–Morrison correction for its corners.
 */
export function periodicSlopes(P: Vec3[]): Vec3[] {
  const n = P.length;
  const h = P.map((p, k) => V.dist(p, P[(k + 1) % n]!));
  const prev = (k: number) => (k - 1 + n) % n;
  // Row k: a·m(k−1) + b·m(k) + c·m(k+1) = r.
  const a = P.map((_, k) => h[k]!);
  const b = P.map((_, k) => 2 * (h[prev(k)]! + h[k]!));
  const c = P.map((_, k) => h[prev(k)]!);
  const r = P.map((p, k) =>
    V.scale(V.add(V.scale(V.sub(p, P[prev(k)]!), h[k]! / h[prev(k)]!), V.scale(V.sub(P[(k + 1) % n]!, p), h[prev(k)]! / h[k]!)), 3),
  );
  // The corners: row 0's a reaches m(n−1), row n−1's c reaches m(0).
  const gamma = -b[0]!;
  const bb = [...b];
  bb[0] = b[0]! - gamma;
  bb[n - 1] = b[n - 1]! - (c[n - 1]! * a[0]!) / gamma;
  const thomas = <T,>(rhs: T[], add: (x: T, y: T) => T, scale: (x: T, f: number) => T): T[] => {
    const cp: number[] = new Array(n), dp: T[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const lower = i === 0 ? 0 : a[i]!;
      const denom = bb[i]! - lower * (i === 0 ? 0 : cp[i - 1]!);
      cp[i] = c[i]! / denom;
      dp[i] = scale(i === 0 ? rhs[i]! : add(rhs[i]!, scale(dp[i - 1]!, -lower)), 1 / denom);
    }
    const x: T[] = new Array(n);
    x[n - 1] = dp[n - 1]!;
    for (let i = n - 2; i >= 0; i--) x[i] = add(dp[i]!, scale(x[i + 1]!, -cp[i]!));
    return x;
  };
  const x = thomas(r, V.add, V.scale);
  const u = P.map((_, k) => (k === 0 ? gamma : k === n - 1 ? c[n - 1]! : 0));
  const z = thomas(u, (p, q) => p + q, (p, f) => p * f);
  const denom = 1 + z[0]! + (a[0]! * z[n - 1]!) / gamma;
  const fact = V.scale(V.add(x[0]!, V.scale(x[n - 1]!, a[0]! / gamma)), 1 / denom);
  return x.map((xi, k) => V.sub(xi, V.scale(fact, z[k]!)));
}

/** The unit direction at `x` of the parabola through (ua, pa), (um, pm), (ub, pb) (Lagrange's, differentiated). */
function parabolaSlope(pa: Vec3, ua: number, pm: Vec3, um: number, pb: Vec3, ub: number, x: number): Vec3 {
  const la = (2 * x - um - ub) / ((ua - um) * (ua - ub));
  const lm = (2 * x - ua - ub) / ((um - ua) * (um - ub));
  const lb = (2 * x - ua - um) / ((ub - ua) * (ub - um));
  return V.normalize(V.add(V.add(V.scale(pa, la), V.scale(pm, lm)), V.scale(pb, lb)));
}

/** The three cubic basis functions that do not vanish at the interior knot U[3 + k], for poles k, k+1, k+2. */
function cubicBasisAtKnot(U: number[], k: number): [number, number, number] {
  const N = basisFuns(U, 3 + k, U[3 + k]!, 3);
  return [N[0]!, N[1]!, N[2]!];
}

/** The p+1 basis functions of degree p that may not vanish in knot span `span` at `t` (Piegl & Tiller A2.2). */
function basisFuns(U: number[], span: number, t: number, p: number): number[] {
  const N = [1];
  const left: number[] = [], right: number[] = [];
  for (let j = 1; j <= p; j++) {
    left[j] = t - U[span + 1 - j]!;
    right[j] = U[span + j]! - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const temp = N[r]! / (right[r + 1]! + left[j - r]!);
      N[r] = saved + right[r + 1]! * temp;
      saved = left[j - r]! * temp;
    }
    N[j] = saved;
  }
  return N;
}

/** A clamped polynomial B-spline's point and first derivative at `t`. */
export function splineAt(spec: NurbsCurveSpec, t: number): { point: Vec3; d: Vec3 } {
  const p = spec.degree;
  const U: number[] = [];
  spec.knots.forEach((k, i) => {
    for (let m = 0; m < spec.multiplicities[i]!; m++) U.push(k);
  });
  const n = spec.poles.length - 1;
  let span = p;
  while (span < n && t >= U[span + 1]!) span++;
  const N = basisFuns(U, span, t, p);
  let point: Vec3 = [0, 0, 0];
  for (let r = 0; r <= p; r++) point = V.add(point, V.scale(spec.poles[span - p + r]!, N[r]!));
  // The derivative: the degree p−1 spline of the poles' differences.
  const Nd = basisFuns(U, span, t, p - 1);
  let d: Vec3 = [0, 0, 0];
  for (let r = 0; r < p; r++) {
    const i = span - p + r + 1;
    const q = V.scale(V.sub(spec.poles[i]!, spec.poles[i - 1]!), p / (U[i + p]! - U[i]!));
    d = V.add(d, V.scale(q, Nd[r]!));
  }
  return { point, d };
}

/** The spline of a `spline` curve: the exact NURBS every engine is given. */
export const splineOf = (c: Extract<SpaceCurve, { kind: "spline" }>) =>
  splineSpec(c.points, c.startTangent, c.endTangent, !!c.closed, c.tangents ?? [], c.tangentScale ?? 1);

/** The length of a curve that needs no kernel to know it (a helix, a polyline), or null (a spline). */
export function knownLength(c: SpaceCurve): number | null {
  if (c.kind === "helix") return c.turns * Math.hypot(2 * Math.PI * c.radius, c.pitch);
  if (c.kind === "polyline")
    return polylineSegments(c.points, c.bendRadius, !!c.closed).reduce(
      (sum, s) => sum + (s.type === "line" ? V.dist(s.a, s.b) : s.radius * s.angle),
      0,
    );
  return null;
}

/** Checks the numbers of a curve before the kernel sees them; a refusal names the field. */
export function checkCurve(c: SpaceCurve): void {
  const finite = (v: Vec3 | undefined, what: string) => {
    if (v !== undefined && !(Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) throw refuse("no_solution", `the curve's ${what} is not three numbers`);
  };
  if (c.kind === "helix") {
    for (const [k, v] of [["radius", c.radius], ["pitch", c.pitch], ["turns", c.turns]] as const)
      if (!(Number.isFinite(v) && v > 0)) throw refuse("no_solution", `the helix's ${k} must be greater than 0 (got ${v})`);
    finite(c.origin, "origin");
    finite(c.axis, "axis");
    finite(c.start, "start");
    if (V.len(c.axis) < 1e-12) throw refuse("no_solution", "the helix's axis has no direction");
    return;
  }
  c.points.forEach((p, i) => finite(p, `point ${i}`));
  if (c.kind === "spline") {
    finite(c.startTangent, "start tangent");
    finite(c.endTangent, "end tangent");
    if (!c.startTangent !== !c.endTangent) throw refuse("no_solution", "a spline takes both end tangents or neither");
    if (c.closed && (c.startTangent || c.endTangent || c.tangents?.length)) throw refuse("no_solution", "a closed spline takes no tangents");
    for (const [k, t] of [["start tangent", c.startTangent], ["end tangent", c.endTangent]] as const)
      if (t && V.len(t) < 1e-12) throw refuse("no_solution", `the spline's ${k} has no direction`);
    const scales = c.tangentScale === undefined ? [] : Array.isArray(c.tangentScale) ? c.tangentScale : [c.tangentScale];
    for (const k of scales) if (!(Number.isFinite(k) && k > 0)) throw refuse("no_solution", `a spline's tangent scale must be greater than 0 (got ${k})`);
    if (Array.isArray(c.tangentScale)) {
      const count = (c.startTangent ? 2 : 0) + (c.tangents?.length ?? 0);
      if (c.tangentScale.length !== count)
        throw refuse("no_solution", `a list of tangent scales holds one per given tangent, in order along the spline: this spline gives ${count}, and the list holds ${c.tangentScale.length}`);
    }
    const seen = new Set<number>();
    for (const t of c.tangents ?? []) {
      if (!(Number.isInteger(t.at) && t.at >= 1 && t.at <= c.points.length - 2))
        throw refuse("no_solution", `a tangent at point ${t.at}: inner points are 1 to ${c.points.length - 2} (the ends take startTangent and endTangent)`);
      if (seen.has(t.at)) throw refuse("no_solution", `two tangents at point ${t.at}`);
      seen.add(t.at);
      finite(t.direction, `tangent at point ${t.at}`);
      if (V.len(t.direction) < 1e-12) throw refuse("no_solution", `the spline's tangent at point ${t.at} has no direction`);
    }
    if (seen.size && c.points.some((p, i) => i > 0 && V.dist(p, c.points[i - 1]!) <= 1e-9))
      throw refuse("no_solution", "a spline with inner tangents needs its points distinct, one after another");
    if (distinct(c.points, !!c.closed).length < (c.closed ? 3 : 2))
      throw refuse("no_solution", `a ${c.closed ? "closed " : ""}spline needs ${c.closed ? 3 : 2} distinct points`);
  } else if (c.bendRadius !== undefined && !(Number.isFinite(c.bendRadius) && c.bendRadius > 0)) {
    throw refuse("no_solution", `a polyline's bend radius must be greater than 0 (got ${c.bendRadius})`);
  }
}

/** The curve as one wire, made by the kernel. */
export function curveWire(occ: OccApi, c: SpaceCurve): ShapeHandle {
  checkCurve(c);
  switch (c.kind) {
    case "spline":
      return occ.makeWire([occ.makeNurbsEdge(splineOf(c))]);
    case "polyline":
      return occ.makeWire(
        polylineSegments(c.points, c.bendRadius, !!c.closed).map((s) =>
          s.type === "line" ? occ.makeLineEdge(s.a, s.b) : occ.makeArcEdge(s.center, s.start, s.end, s.normal),
        ),
      );
    case "helix":
      return occ.makeHelixWire(c.origin, V.normalize(c.axis), c.start ?? [1, 0, 0], c.radius, c.pitch, c.turns * c.pitch, c.rightHanded !== false, 0);
  }
}

/** Samples along `from → to` with arc length counted on from `s0`. */
function line(a: Vec3, b: Vec3, n: number, s0: number): CurveSample[] {
  const t = V.normalize(V.sub(b, a));
  const l = V.dist(a, b);
  return Array.from({ length: n + 1 }, (_, i) => ({ point: V.lerp(a, b, i / n), tangent: t, s: s0 + (l * i) / n }));
}

/** The curve sampled about every `spacing` along it (at least `min` samples in all, at most `max`), from its definition. */
export function sampleCurve(c: SpaceCurve, spacing: number, min = 64, max = 20000): SampledCurve {
  checkCurve(c);
  const count = (l: number) => Math.max(1, Math.ceil(l / Math.max(spacing, 1e-9)));
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  if (c.kind === "helix") {
    const { a, x, y, rise } = helixFrame(c);
    const length = knownLength(c)!;
    const n = clamp(count(length));
    const span = 2 * Math.PI * c.turns;
    const norm = Math.hypot(c.radius, rise);
    const piece = Array.from({ length: n + 1 }, (_, i) => {
      const phi = (span * i) / n;
      const radial = V.add(V.scale(x, Math.cos(phi)), V.scale(y, Math.sin(phi)));
      const along = V.add(V.scale(x, -Math.sin(phi)), V.scale(y, Math.cos(phi)));
      return {
        point: V.add(V.add(c.origin, V.scale(radial, c.radius)), V.scale(a, rise * phi)),
        tangent: V.scale(V.add(V.scale(along, c.radius), V.scale(a, rise)), 1 / norm),
        s: (length * i) / n,
      };
    });
    return { pieces: [piece], length, closed: false };
  }
  if (c.kind === "polyline") {
    const segs = polylineSegments(c.points, c.bendRadius, !!c.closed);
    const length = knownLength(c)!;
    const each = clamp(count(length)) / Math.max(length, 1e-12);
    const pieces: CurveSample[][] = [];
    let s = 0;
    let current: CurveSample[] = [];
    for (const seg of segs) {
      if (seg.type === "line") {
        const l = V.dist(seg.a, seg.b);
        const pts = line(seg.a, seg.b, Math.max(1, Math.ceil(l * each)), s);
        // A line that does not follow an arc starts a new smooth piece: the corner before it is sharp.
        if (current.length && V.dist(current[current.length - 1]!.tangent, pts[0]!.tangent) > 1e-9) {
          pieces.push(current);
          current = [];
        }
        current.push(...(current.length ? pts.slice(1) : pts));
        s += l;
      } else {
        const ex = V.normalize(V.sub(seg.start, seg.center));
        const ey = V.cross(seg.normal, ex);
        const n = Math.max(2, Math.ceil(seg.radius * seg.angle * each));
        const pts = Array.from({ length: n + 1 }, (_, i) => {
          const phi = (seg.angle * i) / n;
          return {
            point: V.add(seg.center, V.add(V.scale(ex, seg.radius * Math.cos(phi)), V.scale(ey, seg.radius * Math.sin(phi)))),
            tangent: V.add(V.scale(ex, -Math.sin(phi)), V.scale(ey, Math.cos(phi))),
            s: s + seg.radius * phi,
          };
        });
        current.push(...(current.length ? pts.slice(1) : pts));
        s += seg.radius * seg.angle;
      }
    }
    if (current.length) pieces.push(current);
    return { pieces, length, closed: !!c.closed };
  }
  // The parameter is about the length along the spline (chord-length knots), so even steps of it are about even.
  const spec = splineOf(c);
  const span = spec.knots[spec.knots.length - 1]!;
  const n = clamp(count(span));
  let s = 0;
  const piece: CurveSample[] = [];
  for (let i = 0; i <= n; i++) {
    const { point, d } = splineAt(spec, (span * i) / n);
    if (i > 0) s += V.dist(point, piece[i - 1]!.point);
    piece.push({ point, tangent: V.normalize(d), s });
  }
  return { pieces: [piece], length: s, closed: !!c.closed };
}

/** The curve's start: its first point and its direction there. */
export function curveStart(c: SpaceCurve): { point: Vec3; tangent: Vec3 } {
  const first = sampleCurve(c, Infinity, 1, 1).pieces[0]![0]!;
  return { point: first.point, tangent: first.tangent };
}

/**
 * The plane normal to the curve at its start, as a datum plane: origin the start, normal its direction there, x-axis
 * `xAxis` projected onto the plane (absent: world z, or world x where the curve starts along z).
 */
export function curveStartPlane(c: SpaceCurve, xAxis?: Vec3): { origin: Vec3; normal: Vec3; xAxis: Vec3 } {
  const { point, tangent } = curveStart(c);
  const n = V.normalize(tangent);
  const project = (d: Vec3) => V.sub(d, V.scale(n, V.dot(d, n)));
  let x = xAxis ? project(xAxis) : project([0, 0, 1]);
  if (xAxis && V.len(x) < 1e-9) throw refuse("no_solution", `the curve's xAxis ${at(xAxis)} is along its direction at the start`);
  if (V.len(x) < 1e-9) x = project([1, 0, 0]);
  return { origin: point, normal: n, xAxis: V.normalize(x) };
}

/** The frame a tube rule follows: the sweep's own, or "guide" (not known before the kernel builds it). */
export type TubeFrame = "minimal" | "frenet" | { up: Vec3 } | "guide";

/**
 * THE TUBE RULE. `profile` is points of the swept profile (its edges, sampled) where it is drawn, at the path's start;
 * each is held in the sweep's frame there as (a, b, c) along the tangent, the frame's normal and its binormal, and
 * carried along the path in that frame, turned by its share of `twist`. The solid crosses itself, and the sweep is
 * refused, when:
 *
 *   (a) inside a smooth piece, a point of the profile reaches the centre of a bend: with k the path's curvature vector
 *       and o the point's offset from the path, k · o ≥ 1 (the swept point would run backwards). A point on the
 *       outside of a bend never does. In a guide frame, which the kernel only finds, any point as far as the profile
 *       reaches (|o| ≥ the bend's radius) counts.
 *   (b) two parts of the swept solid farther apart along the path than π·reach (reach the profile's farthest offset
 *       across the path plus its farthest along it: past half a turn of the tightest bend (a) allows) touch. Each part
 *       is a slab, the convex hull of two neighbouring sections carried in the sweep's frame, or their mitres. With
 *       `cells`, each convex piece is carried separately: straight-sided recesses and holes stay empty, and an arc
 *       that rounds a convex corner stands for the corner its tangents meet. A fillet, a circle, an ellipse or a
 *       spline keeps the whole profile's hull, including the empty parts of its concavity. In a guide frame
 *       each section is the ball of the whole reach about the path: two points of the path that far apart along it
 *       and nearer than 2·reach.
 *   (c) a sharp corner between two straight pieces is mitred (each piece's end cut on the plane that halves the
 *       corner): a point at o is cut back (o · w)·tan(θ/2) at a corner of turn θ, w the direction across the piece
 *       toward the corner's inside, and a straight piece shorter than what its two corners cut back from one of its
 *       points turns that point inside out.
 *
 * Null when the swept solid stays clear of itself.
 */
export function tubeRefusal(curve: SampledCurve, profile: Vec3[], frame: TubeFrame = "minimal", twist = 0, cells?: Vec3[][]): Refusal | null {
  if (!profile.length) return null;
  // The samples with the piece each is in (a piece's first sample is the last one's corner: it is left out).
  const flat: { x: CurveSample; piece: number }[] = [];
  curve.pieces.forEach((p, k) => {
    const joined = k > 0 && V.dist(p[0]!.point, curve.pieces[k - 1]!.at(-1)!.point) <= 1e-9;
    p.forEach((x, i) => {
      if (!(joined && i === 0)) flat.push({ x, piece: k });
    });
  });
  // The frame normals; where the frame has none known here (a guide, a Frenet frame on a straight part), the profile's
  // reach stands for every offset.
  let normals: Vec3[];
  let exact = frame !== "guide";
  try {
    normals = frameNormals(curve, frame === "guide" ? "minimal" : frame).normals;
  } catch {
    normals = minimalFrames(curve).normals;
    exact = false;
  }
  const t0 = flat[0]!.x.tangent, n0 = normals[0]!, b0 = V.cross(t0, n0), p0 = flat[0]!.x.point;
  const coordinates = (q: Vec3): Vec3 => {
    const o = V.sub(q, p0);
    return [V.dot(o, t0), V.dot(o, n0), V.dot(o, b0)];
  };
  const coords = profile.map(coordinates);
  const across = Math.max(...coords.map(([, b, c]) => Math.hypot(b, c)));
  const along = Math.max(...coords.map(([a]) => Math.abs(a)));
  if (!(across > 0)) return null;
  /** The frame at sample i, turned by its share of the twist: (normal, binormal). */
  const frameAt = (i: number): [Vec3, Vec3] => {
    const { tangent, s } = flat[i]!.x;
    const n = normals[i]!, b = V.cross(tangent, n);
    const phi = curve.length > 0 ? (twist * s) / curve.length : 0;
    const nt = V.add(V.scale(n, Math.cos(phi)), V.scale(b, Math.sin(phi)));
    return [nt, V.cross(tangent, nt)];
  };
  /** The farthest any profile point reaches along `dir` (across the path) at sample i. */
  const reachToward = (i: number, dir: Vec3): number => {
    if (!exact) return across * V.len(dir);
    const [n, b] = frameAt(i);
    const kn = V.dot(dir, n), kb = V.dot(dir, b);
    return Math.max(...coords.map(([, bq, cq]) => bq * kn + cq * kb));
  };
  // (a) the bends inside each smooth piece.
  for (let i = 0; i < flat.length; i++) {
    const prev = i > 0 && flat[i - 1]!.piece === flat[i]!.piece ? i - 1 : i;
    const next = i + 1 < flat.length && flat[i + 1]!.piece === flat[i]!.piece ? i + 1 : i;
    const ds = flat[next]!.x.s - flat[prev]!.x.s;
    if (!(ds > 1e-12)) continue;
    const k = V.scale(V.sub(flat[next]!.x.tangent, flat[prev]!.x.tangent), 1 / ds);
    const kappa = V.len(k);
    if (kappa < 1e-12) continue;
    const inward = reachToward(i, k);
    if (inward >= 1)
      return refuse(
        "self_intersection",
        `the swept profile reaches ${fmt(inward / kappa)} toward the inside of a bend of radius ${fmt(1 / kappa)} near ` +
          `${at(flat[i]!.x.point)}: the solid would cross itself. Ease the bend, or keep the profile inside its radius.`,
        [flat[i]!.x.point],
      );
  }
  // (c) the mitred corners: each straight piece against what its corners cut back from it.
  const firstOf = (k: number) => flat.findIndex((f) => f.piece === k);
  const lastOf = (k: number) => flat.length - 1 - [...flat].reverse().findIndex((f) => f.piece === k);
  /**
   * What the corner after piece k cuts back from each point, measured on sample `i` of the piece before the corner
   * (`side` "before") or after it: a point's offset toward the inside of the corner, across that piece, times tan(θ/2).
   */
  const cutBack = (k: number, i: number, side: "before" | "after"): number[] | null => {
    const next = k + 1 < curve.pieces.length ? k + 1 : curve.closed ? 0 : -1;
    if (next < 0) return null;
    const d1 = curve.pieces[k]!.at(-1)!.tangent, d2 = curve.pieces[next]![0]!.tangent;
    const cos = Math.max(-1, Math.min(1, V.dot(d1, d2)));
    const theta = Math.acos(cos);
    if (theta < 1e-9) return null;
    const w = side === "before" ? V.normalize(V.sub(d2, V.scale(d1, cos))) : V.normalize(V.sub(V.scale(d2, cos), d1));
    const tan = Math.tan(theta / 2);
    if (!exact) return coords.map(() => across * tan);
    const [n, b] = frameAt(i);
    return coords.map(([, bq, cq]) => (bq * V.dot(n, w) + cq * V.dot(b, w)) * tan);
  };
  if (curve.pieces.length > 1)
    for (let k = 0; k < curve.pieces.length; k++) {
      const i0 = firstOf(k), i1 = lastOf(k);
      if (i0 < 0) continue;
      const length = curve.pieces[k]!.at(-1)!.s - curve.pieces[k]![0]!.s;
      const before = k > 0 || curve.closed ? cutBack((k - 1 + curve.pieces.length) % curve.pieces.length, i0, "after") : null;
      const after = cutBack(k, i1, "before");
      const cut = Math.max(...coords.map((_, q) => (before?.[q] ?? 0) + (after?.[q] ?? 0)));
      if (cut >= length)
        return refuse(
          "self_intersection",
          `the straight part from ${at(curve.pieces[k]![0]!.point)} to ${at(curve.pieces[k]!.at(-1)!.point)} is ` +
            `${fmt(length)} long, and its mitred corners cut ${fmt(cut)} from the swept profile: the solid would ` +
            `cross itself. Make the part longer, round its corners (bendRadius), or make the profile smaller.`,
          [curve.pieces[k]![0]!.point, curve.pieces[k]!.at(-1)!.point],
        );
    }
  // (b) two parts of the path that are not neighbours. The solid between two samples is held as the convex hull of
  // their sections (each convex piece carried separately in the sweep's frame; at a sharp corner the mitre
  // between), and two such slabs farther apart along the path than π·reach must not touch. Where the frame is not
  // known here (a guide), each section is the ball of the profile's whole reach about the path.
  const reach = across + along;
  const apart = Math.PI * reach;
  const hulls = exact ? cells?.map((cell) => hullOf(cell.map(coordinates))) ?? [hullOf(coords)] : null;
  /** A section: where along the path, its centre on the path, and its corners (null: the ball of the whole reach). */
  type Section = { s: number; point: Vec3; corners: Vec3[][] | null };
  const place = (i: number, shift: (q: Vec3) => number = () => 0): Vec3[][] | null => {
    if (!hulls) return null;
    const { point, tangent } = flat[i]!.x;
    const [n, b] = frameAt(i);
    return hulls.map((hull) => hull.map((q) => V.add(point, V.add(V.scale(tangent, q[0] + shift(q)), V.add(V.scale(n, q[1]), V.scale(b, q[2]))))));
  };
  /** The mitre after piece k, from its last sample i1: each corner moved along the piece by what (c) cuts back. */
  const mitre = (k: number, i1: number): Section | null => {
    const next = k + 1 < curve.pieces.length ? k + 1 : curve.closed ? 0 : -1;
    if (next < 0 || !hulls) return null;
    const d1 = curve.pieces[k]!.at(-1)!.tangent, d2 = curve.pieces[next]![0]!.tangent;
    const cos = Math.max(-1, Math.min(1, V.dot(d1, d2)));
    const theta = Math.acos(cos);
    if (theta < 1e-9) return null;
    const w = V.normalize(V.sub(d2, V.scale(d1, cos)));
    const [n, b] = frameAt(i1);
    const tan = Math.tan(theta / 2);
    return { s: flat[i1]!.x.s, point: flat[i1]!.x.point, corners: place(i1, (q) => -(q[1] * V.dot(n, w) + q[2] * V.dot(b, w)) * tan) };
  };
  const sections: Section[] = [];
  flat.forEach((f, i) => {
    if (i > 0 && flat[i - 1]!.piece !== f.piece) {
      const m = mitre(flat[i - 1]!.piece, i - 1);
      if (m) sections.push(m);
    }
    sections.push({ s: f.x.s, point: f.x.point, corners: place(i) });
  });
  if (curve.closed && curve.pieces.length > 1) {
    const m = mitre(flat[flat.length - 1]!.piece, flat.length - 1);
    if (m) sections.push(m);
  }
  /** A slab: the solid between two neighbouring sections, with the ball that holds it. */
  type Slab = { s0: number; s1: number; centre: Vec3; ball: number; corners: Vec3[] | null; at: Vec3 };
  const radius = hulls ? Math.max(...hulls.flat().map((q) => V.len(q))) : reach;
  const slabs: Slab[] = [];
  const last = curve.closed ? sections.length : sections.length - 1;
  for (let i = 0; i < Math.max(1, last); i++) {
    const a = sections[i]!, b = sections[(i + 1) % sections.length] ?? a;
    const s1 = b.s < a.s ? curve.length : b.s;
    for (let part = 0; part < (hulls?.length ?? 1); part++) slabs.push({
      s0: a.s,
      s1,
      centre: V.lerp(a.point, b.point, 0.5),
      ball: radius + V.dist(a.point, b.point) / 2,
      corners: a.corners && b.corners ? [...a.corners[part]!, ...b.corners[part]!] : null,
      at: a.point,
    });
  }
  const widest = Math.max(...slabs.map((x) => x.ball));
  // A grid of cells 2·widest wide: two slabs that may touch have centres in neighbouring cells.
  const cell = 2 * widest;
  const key = (p: Vec3) => p.map((v) => Math.floor(v / cell)).join(",");
  const grid = new Map<string, number[]>();
  slabs.forEach((x, i) => {
    const k = key(x.centre);
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  });
  const touch = 1e-9 * Math.max(1, radius);
  for (let i = 0; i < slabs.length; i++) {
    const p = slabs[i]!;
    const c = p.centre.map((v) => Math.floor(v / cell));
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const j of grid.get(`${c[0]! + dx},${c[1]! + dy},${c[2]! + dz}`) ?? []) {
            if (j <= i) continue;
            const q = slabs[j]!;
            const [first, second] = p.s0 <= q.s0 ? [p, q] : [q, p];
            const forward = Math.max(0, second.s0 - first.s1);
            const gap = curve.closed ? Math.min(forward, Math.max(0, first.s0 + curve.length - second.s1)) : forward;
            if (gap < apart) continue;
            const d = V.dist(p.centre, q.centre);
            if (d >= p.ball + q.ball) continue;
            if (p.corners && q.corners ? hullDistance(p.corners, q.corners) > touch : d >= 2 * reach) continue;
            return refuse(
              "self_intersection",
              `the path comes within ${fmt(d)} of itself, between ${at(p.at)} and ${at(q.at)} ` +
                `(${fmt(gap)} apart along it), and the swept profile ${p.corners ? "meets itself there" : `reaches ${fmt(reach)} from it`}: ` +
                `the solid would cross itself.`,
              [p.at, q.at],
            );
          }
  }
  return null;
}

/**
 * The convex hull of coplanar points, as its corners in order; the two ends when they lie on one line (the polygon
 * test then reads them as a segment).
 */
function hullOf(points: Vec3[]): Vec3[] {
  const p0 = points[0]!;
  const p1 = points.reduce((m, p) => (V.dist(p, p0) > V.dist(m, p0) ? p : m), p0);
  const e1 = V.dist(p1, p0) > 0 ? V.normalize(V.sub(p1, p0)) : ([1, 0, 0] as Vec3);
  const off = (p: Vec3) => V.sub(V.sub(p, p0), V.scale(e1, V.dot(V.sub(p, p0), e1)));
  const p2 = points.reduce((m, p) => (V.len(off(p)) > V.len(off(m)) ? p : m), p0);
  if (V.len(off(p2)) <= 1e-12 * Math.max(1, V.dist(p1, p0))) return [p0, p1];
  const e2 = V.normalize(off(p2));
  // Andrew's monotone chain in (e1, e2).
  type Flat = { p: Vec3; x: number; y: number };
  const flat: Flat[] = points.map((p) => ({ p, x: V.dot(V.sub(p, p0), e1), y: V.dot(V.sub(p, p0), e2) })).sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (o: Flat, a: Flat, b: Flat) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Flat[]) => {
    const out: Flat[] = [];
    for (const q of list) {
      while (out.length >= 2 && turn(out[out.length - 2]!, out[out.length - 1]!, q) <= 0) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(flat), ...half([...flat].reverse())].map((q) => q.p);
}

/**
 * The distance between the convex hulls of two point sets; 0 when they meet (Gilbert, Johnson and Keerthi, 1988: the
 * point of the hull of A − B nearest the origin, found on a simplex of at most four of its support points).
 */
function hullDistance(A: Vec3[], B: Vec3[]): number {
  const support = (d: Vec3): Vec3 => {
    let a = A[0]!, b = B[0]!, ha = -Infinity, hb = Infinity;
    for (const p of A) {
      const h = V.dot(p, d);
      if (h > ha) (ha = h), (a = p);
    }
    for (const q of B) {
      const h = V.dot(q, d);
      if (h < hb) (hb = h), (b = q);
    }
    return V.sub(a, b);
  };
  let simplex: Vec3[] = [V.sub(A[0]!, B[0]!)];
  let v = simplex[0]!;
  for (let iter = 0; iter < 128; iter++) {
    const vv = V.dot(v, v);
    if (vv < 1e-24) return 0;
    const w = support(V.scale(v, -1));
    // No support point is nearer the origin along v than v itself: v is the nearest point.
    if (vv - V.dot(v, w) <= 1e-12 * vv) return Math.sqrt(vv);
    const nearest = nearestOnSimplex([...simplex, w]);
    if (!nearest || V.dot(nearest.point, nearest.point) >= vv) return Math.sqrt(vv);
    ({ point: v, simplex } = nearest);
    if (simplex.length === 4) return 0;
  }
  return Math.sqrt(V.dot(v, v));
}

/**
 * The point of the hull of up to four points nearest the origin, and the fewest of them whose hull holds it: of every
 * subset, the origin projected onto its affine hull where that lands inside it (all barycentric weights above 0).
 */
function nearestOnSimplex(P: Vec3[]): { point: Vec3; simplex: Vec3[] } | null {
  let best: { point: Vec3; simplex: Vec3[] } | null = null;
  let bestD = Infinity;
  for (let mask = 1; mask < 1 << P.length; mask++) {
    const S = P.filter((_, i) => mask & (1 << i));
    const p0 = S[0]!;
    const E = S.slice(1).map((p) => V.sub(p, p0));
    // Minimize |p0 + Σ μ_i E_i|: the Gram system G μ = −E·p0.
    const k = E.length;
    const G = E.map((a) => E.map((b) => V.dot(a, b)));
    const r = E.map((a) => -V.dot(a, p0));
    const mu = solveSmall(G, r);
    if (!mu) continue;
    const weights = [1 - mu.reduce((x, y) => x + y, 0), ...mu];
    if (weights.some((x) => x <= 0) && k > 0) continue;
    const point = E.reduce((acc, e, i) => V.add(acc, V.scale(e, mu[i]!)), p0);
    const d = V.dot(point, point);
    if (d < bestD - 1e-18 || (Math.abs(d - bestD) <= 1e-18 && best && S.length < best.simplex.length)) {
      bestD = d;
      best = { point, simplex: S };
    }
  }
  return best;
}

/** Solves a system of at most 3 equations by Gaussian elimination; null when it is singular. */
function solveSmall(G: number[][], r: number[]): number[] | null {
  const n = r.length;
  const M = G.map((row, i) => [...row, r[i]!]);
  const scale = Math.max(1e-300, ...G.flat().map(Math.abs));
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(M[i]![c]!) > Math.abs(M[piv]![c]!)) piv = i;
    if (Math.abs(M[piv]![c]!) <= 1e-12 * scale) return null;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    for (let i = 0; i < n; i++) {
      if (i === c) continue;
      const f = M[i]![c]! / M[c]![c]!;
      for (let j = c; j <= n; j++) M[i]![j]! -= f * M[c]![j]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

/**
 * A rotation-minimizing frame along the curve's samples (double reflection, Wang et al. 2008): each sample's normal,
 * which turns only as much as the curve does, with no roll about it. It starts perpendicular to world z (world x where
 * the curve starts along z).
 */
export function minimalFrames(curve: SampledCurve): { samples: CurveSample[]; normals: Vec3[] } {
  const samples = curve.pieces.flatMap((p, k) => (k === 0 ? p : p.slice(V.dist(p[0]!.point, curve.pieces[k - 1]!.at(-1)!.point) <= 1e-9 ? 1 : 0)));
  const t0 = samples[0]!.tangent;
  const ref: Vec3 = Math.abs(t0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let r = V.normalize(V.cross(ref, t0));
  const normals: Vec3[] = [r];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!, b = samples[i]!;
    const v1 = V.sub(b.point, a.point);
    const c1 = V.dot(v1, v1);
    if (c1 < 1e-24) {
      normals.push(r);
      continue;
    }
    const rL = V.sub(r, V.scale(v1, (2 / c1) * V.dot(v1, r)));
    const tL = V.sub(a.tangent, V.scale(v1, (2 / c1) * V.dot(v1, a.tangent)));
    const v2 = V.sub(b.tangent, tL);
    const c2 = V.dot(v2, v2);
    r = V.normalize(c2 < 1e-24 ? rL : V.sub(rL, V.scale(v2, (2 / c2) * V.dot(v2, rL))));
    normals.push(r);
  }
  return { samples, normals };
}

/**
 * Each sample's frame normal for a twist on top of the sweep's frame: the minimal frame's; the Frenet frame's
 * principal normal (refused where the curve is straight: it has none there); or, for `up`, the direction in the normal
 * plane that is perpendicular to `up` (refused where the curve runs along `up`).
 */
export function frameNormals(curve: SampledCurve, frame: "minimal" | "frenet" | { up: Vec3 }): { samples: CurveSample[]; normals: Vec3[] } {
  const minimal = minimalFrames(curve);
  if (frame === "minimal") return minimal;
  const { samples } = minimal;
  if (frame === "frenet") {
    const last = samples.length - 1;
    const normals = samples.map((x, i) => {
      // The tangent's turn, to second order: central inside, the three-point one-sided rule at the ends (a first-order
      // end normal is half a step's turn off: 0.65° at the end of a helix of R 10, 2026-10-23).
      const T = (k: number) => samples[k]!.tangent;
      const turn =
        last < 2
          ? V.sub(T(last), T(0))
          : i === 0
            ? V.add(V.scale(T(0), -3), V.sub(V.scale(T(1), 4), T(2)))
            : i === last
              ? V.add(V.scale(T(last), 3), V.sub(T(last - 2), V.scale(T(last - 1), 4)))
              : V.sub(T(i + 1), T(i - 1));
      // The principal normal: the tangent's turn, less its part along the tangent.
      const n = V.sub(turn, V.scale(x.tangent, V.dot(turn, x.tangent)));
      const ds = 2 * (samples[Math.min(last, i + 1)]!.s - samples[Math.max(0, i - 1)]!.s) / (i === 0 || i === last ? 1 : 2);
      if (!(ds > 0) || V.len(n) / ds < 1e-6)
        throw refuse("no_solution", `the Frenet frame has no normal where the path is straight, near ${at(x.point)}: twist it in the minimal frame`);
      return V.normalize(n);
    });
    return { samples, normals };
  }
  const up = V.normalize(frame.up);
  const normals = samples.map((x) => {
    // The binormal stays `up`: the normal is up × tangent, in the plane normal to the path.
    const n = V.cross(up, x.tangent);
    if (V.len(n) < 1e-6) throw refuse("no_solution", `the path runs along the up direction ${at(frame.up)} near ${at(x.point)}`);
    return V.normalize(n);
  });
  return { samples, normals };
}

/**
 * The points of a guide curve that turns a profile by `twist` radians, evenly along the path, at `distance` from it:
 * each sample's offset along its frame normal (`frameNormals`), turned about the path by its share of the twist. At
 * most `count` points, evenly along the path.
 */
export function twistGuidePoints(
  curve: SampledCurve,
  twist: number,
  distance: number,
  count = 240,
  frame: "minimal" | "frenet" | { up: Vec3 } = "minimal",
): Vec3[] {
  const { samples: all, normals: frames } = frameNormals(curve, frame);
  const step = Math.max(1, Math.floor((all.length - 1) / Math.max(1, count - 1)));
  const out: Vec3[] = [];
  for (let i = 0; i < all.length; i += step) out.push(guidePoint(all[i]!, frames[i]!));
  if ((all.length - 1) % step !== 0) out.push(guidePoint(all[all.length - 1]!, frames[all.length - 1]!));
  return out;

  function guidePoint(x: CurveSample, n: Vec3): Vec3 {
    const angle = (twist * x.s) / curve.length;
    const b = V.cross(x.tangent, n);
    return V.add(x.point, V.scale(V.add(V.scale(n, Math.cos(angle)), V.scale(b, Math.sin(angle))), distance));
  }
}

/** A place along a curve: where, which way, and the minimal frame's normal there. */
export interface CurveStation {
  point: Vec3;
  tangent: Vec3;
  normal: Vec3;
}

/**
 * `count` places evenly by length along the curve: from its start to its end on an open curve; on a closed one, the
 * last place is a step before the start (the start is not counted twice).
 */
export function curveStations(c: SpaceCurve, count: number): CurveStation[] {
  const n = Math.max(1, Math.round(count));
  const sampled = sampleCurve(c, 0, 2000, 20000);
  const { samples, normals } = minimalFrames(sampled);
  const total = samples[samples.length - 1]!.s;
  const out: CurveStation[] = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const target = n === 1 ? 0 : sampled.closed ? (total * k) / n : (total * k) / (n - 1);
    while (j < samples.length - 2 && samples[j + 1]!.s < target) j++;
    const a = samples[j]!, b = samples[j + 1] ?? a;
    const f = b.s > a.s ? Math.min(1, Math.max(0, (target - a.s) / (b.s - a.s))) : 0;
    const tangent = V.normalize(V.lerp(a.tangent, b.tangent, f));
    const nm = V.lerp(normals[j]!, normals[j + 1] ?? normals[j]!, f);
    out.push({ point: V.lerp(a.point, b.point, f), tangent, normal: V.normalize(V.sub(nm, V.scale(tangent, V.dot(nm, tangent)))) });
  }
  return out;
}

/**
 * The turn that takes the frame (t0, n0) to (t1, n1), as an axis and an angle (radians, counter-clockwise about the
 * axis); null when there is no turn.
 */
export function frameTurn(from: { tangent: Vec3; normal: Vec3 }, to: { tangent: Vec3; normal: Vec3 }): { axis: Vec3; angle: number } | null {
  const F = (x: { tangent: Vec3; normal: Vec3 }) => [x.tangent, x.normal, V.cross(x.tangent, x.normal)] as const;
  const [a0, a1, a2] = F(from), [b0, b1, b2] = F(to);
  // R = Σ bᵢ aᵢᵀ.
  const R = [0, 1, 2].map((r) => [0, 1, 2].map((col) => b0[r]! * a0[col]! + b1[r]! * a1[col]! + b2[r]! * a2[col]!));
  const trace = R[0]![0]! + R[1]![1]! + R[2]![2]!;
  const angle = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
  if (angle < 1e-12) return null;
  let axis: Vec3 = [R[2]![1]! - R[1]![2]!, R[0]![2]! - R[2]![0]!, R[1]![0]! - R[0]![1]!];
  if (V.len(axis) < 1e-9) {
    // A half turn: the axis is the column of R + I with the most length.
    const cols: Vec3[] = [0, 1, 2].map((col) => [R[0]![col]! + (col === 0 ? 1 : 0), R[1]![col]! + (col === 1 ? 1 : 0), R[2]![col]! + (col === 2 ? 1 : 0)]);
    axis = cols.reduce((m, x) => (V.len(x) > V.len(m) ? x : m));
  }
  return { axis: V.normalize(axis), angle };
}

/** A `curve` feature as the Geometry boundary's curve: its fields, with the helix's defaults filled in. */
export function spaceCurveOf(f: CurveFeature): SpaceCurve {
  const kind = f.kind ?? "spline";
  if (kind === "helix")
    return {
      kind,
      origin: f.origin ?? [0, 0, 0],
      axis: f.axis ?? [0, 0, 1],
      radius: f.radius ?? 10,
      pitch: f.pitch ?? 5,
      turns: f.turns ?? 3,
      rightHanded: f.rightHanded !== false,
      start: f.start ?? [1, 0, 0],
    };
  if (!Array.isArray(f.points)) throw refuse("no_solution", `a ${kind} curve needs its points`);
  if (kind === "polyline") return { kind, points: f.points, bendRadius: f.bendRadius, closed: !!f.closed };
  return {
    kind,
    points: f.points,
    startTangent: f.startTangent,
    endTangent: f.endTangent,
    closed: !!f.closed,
    ...(f.tangents?.length ? { tangents: f.tangents } : {}),
    ...(f.tangentScale !== undefined ? { tangentScale: f.tangentScale } : {}),
  };
}
