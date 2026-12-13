/**
 * NURBS evaluation — exact rational B-spline curves in the plane.
 *
 * Moved down from `app-3d-design/src/ui/model/sketch/nurbs.ts` (2026-09-11, work item S2 in
 * `docs/platform/GEOMETRY_2D_OPS.md` § "The sketch"), unchanged in algorithm, with `{x, y}` points
 * instead of `[x, y]` tuples. app-3d-design keeps a tuple adapter so its kernel code is unchanged.
 *
 * The sketch's historical "spline" is a Catmull-Rom interpolant (`./spline.ts`): it passes through its
 * points and has no degree, no knot vector and no weights. That is a perfectly good drawing tool and a
 * bad curve format — it cannot express an exact conic, it cannot carry an imported STEP curve, and it
 * cannot say what it is to a kernel except by handing over a dense polyline.
 *
 * This module is the other half. Given poles, a knot vector, weights and a degree it evaluates the
 * curve the way OCCT and every CAD file format define it, so the same numbers a sketch holds can be
 * handed to a b-rep kernel and produce the identical curve there.
 *
 * The evaluation is de Boor's algorithm on homogeneous coordinates, which is the standard and the only
 * one that gets rational curves right: weighting the poles and dividing at the end is what makes
 * w = cos(45 deg) on a quadratic's middle pole produce a circular arc rather than something that looks
 * like one.
 */
import type { Vec2 } from "../../2d/geometry.js";

/**
 * The NURBS half of a curve — degree, knots, weights. Stored verbatim as a sketch spline's `nurbs`.
 *
 * `knots`/`mults` are the DISTINCT knot values with their multiplicities, matching OCCT and STEP. Both
 * omitted means the clamped uniform vector for this pole count and degree, which is what an authoring
 * tool produces and what makes the common case short.
 *
 * Weights are what make this a NURBS rather than a B-spline, and they are what make an exact conic
 * expressible: a circular quadrant is three poles with weights [1, cos(45 deg), 1]. No amount of
 * non-rational fitting reproduces that curve.
 */
export interface NurbsSpec {
  /** Curve degree. 3 is the usual authoring default; 2 with weights gives exact conics. */
  degree: number;
  /** One weight per control point. Omitted, or all equal, means non-rational. */
  weights?: number[];
  /** Distinct knot values, strictly ascending. Omitted with `mults` means clamped uniform. */
  knots?: number[];
  /** Multiplicity per knot. */
  mults?: number[];
  /** Periodic rather than clamped. A periodic curve closes with full continuity. */
  periodic?: boolean;
}

/** A knot vector in OCCT/STEP form: distinct values plus multiplicities. */
export interface KnotVector {
  knots: number[];
  mults: number[];
}

/**
 * The clamped uniform knot vector for `nPoles` control points at `degree`.
 *
 * Clamped means multiplicity degree+1 at each end, which is what makes the curve start at the first
 * pole and finish at the last — the behaviour anyone drawing a curve expects. The interior knots are
 * evenly spaced over [0, 1].
 */
export function clampedUniformKnots(nPoles: number, degree: number): KnotVector {
  if (nPoles < degree + 1) {
    throw new Error(`a degree-${degree} curve needs at least ${degree + 1} poles, got ${nPoles}`);
  }
  const interior = nPoles - degree - 1;
  const knots = [0];
  const mults = [degree + 1];
  for (let i = 1; i <= interior; i++) {
    knots.push(i / (interior + 1));
    mults.push(1);
  }
  knots.push(1);
  mults.push(degree + 1);
  return { knots, mults };
}

/**
 * The PERIODIC uniform knot vector for `nPoles` control points at `degree`.
 *
 * OCCT's periodic form wants `nPoles` interior multiplicities summing to the pole count, plus a
 * closing knot. The curve then wraps with full C^(degree-1) continuity — a closed curve with no seam,
 * which a clamped curve whose ends merely coincide does not have.
 */
export function periodicUniformKnots(nPoles: number, degree: number): KnotVector {
  if (nPoles < degree + 1) {
    throw new Error(
      `a periodic degree-${degree} curve needs at least ${degree + 1} poles, got ${nPoles}`,
    );
  }
  const knots: number[] = [];
  const mults: number[] = [];
  for (let i = 0; i <= nPoles; i++) {
    knots.push(i / nPoles);
    mults.push(1);
  }
  return { knots, mults };
}

/** Resolve a {@link NurbsSpec}'s knot vector, filling in the uniform default when it has none. */
export function knotVectorFor(nurbs: NurbsSpec, nPoles: number): KnotVector {
  if (nurbs.knots && nurbs.mults) return { knots: nurbs.knots, mults: nurbs.mults };
  return nurbs.periodic
    ? periodicUniformKnots(nPoles, nurbs.degree)
    : clampedUniformKnots(nPoles, nurbs.degree);
}

/** Expand distinct knots + multiplicities into the flat repeated vector de Boor indexes into. */
export function expandKnots({ knots, mults }: KnotVector): number[] {
  const out: number[] = [];
  for (let i = 0; i < knots.length; i++) {
    for (let m = 0; m < mults[i]!; m++) out.push(knots[i]!);
  }
  return out;
}

/**
 * The poles a PERIODIC curve is evaluated over.
 *
 * OCCT stores a periodic curve's `nPoles` poles once and wraps; de Boor needs the first `degree` of
 * them repeated at the end, and the flat knot vector extended to match. Doing that here keeps
 * {@link evalNurbs} a single un-special-cased algorithm.
 */
function periodicClosure(
  poles: readonly Vec2[],
  weights: readonly number[],
  flat: readonly number[],
  degree: number,
): { poles: Vec2[]; weights: number[]; flat: number[] } {
  const n = poles.length;
  const period = flat[flat.length - 1]! - flat[0]!;
  const outPoles = [...poles];
  const outWeights = [...weights];
  const outFlat = [...flat];
  for (let i = 0; i < degree; i++) {
    outPoles.push(poles[i % n]!);
    outWeights.push(weights[i % n]!);
    outFlat.push(flat[i + 1]! + period);
  }
  // A clamped evaluation also needs `degree` knots BELOW the start, which the periodic vector supplies
  // by wrapping from the top end.
  const head: number[] = [];
  for (let i = 0; i < degree; i++) head.unshift(flat[flat.length - 2 - i]! - period);
  return { poles: outPoles, weights: outWeights, flat: [...head, ...outFlat] };
}

/**
 * Evaluate a rational B-spline at parameter `t` by de Boor's algorithm.
 *
 * `flat` is the expanded knot vector; `weights` is per-pole. Non-rational curves pass all-ones, which
 * costs one divide and keeps a single code path — a separate polynomial branch is the kind of
 * duplication that drifts.
 */
function deBoor(
  poles: readonly Vec2[],
  weights: readonly number[],
  flat: readonly number[],
  degree: number,
  t: number,
): Vec2 {
  const n = poles.length;
  const lo = flat[degree]!;
  const hi = flat[n]!;
  const u = Math.min(hi, Math.max(lo, t));
  // The knot span: the largest k with flat[k] <= u < flat[k+1], clamped so u == hi lands in the last
  // non-empty span rather than off the end.
  let k = degree;
  for (let i = degree; i < n; i++) {
    if (u >= flat[i]! && u < flat[i + 1]!) {
      k = i;
      break;
    }
    k = i;
  }
  // Homogeneous control points: (w*x, w*y, w).
  const d: [number, number, number][] = [];
  for (let j = 0; j <= degree; j++) {
    const idx = k - degree + j;
    const w = weights[idx]!;
    const p = poles[idx]!;
    d.push([p.x * w, p.y * w, w]);
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const idx = k - degree + j;
      const den = flat[idx + degree - r + 1]! - flat[idx]!;
      const alpha = den === 0 ? 0 : (u - flat[idx]!) / den;
      const a = d[j - 1]!;
      const b = d[j]!;
      d[j] = [
        (1 - alpha) * a[0] + alpha * b[0],
        (1 - alpha) * a[1] + alpha * b[1],
        (1 - alpha) * a[2] + alpha * b[2],
      ];
    }
  }
  const [x, y, w] = d[degree]!;
  if (w === 0) throw new Error("NURBS evaluation produced a zero weight — the weights are invalid");
  return { x: x / w, y: y / w };
}

/**
 * The blossom (polar form) of the curve on knot span `k`: de Boor's algorithm with a DIFFERENT
 * parameter at each level. With every argument equal it is ordinary evaluation; with `p − j` copies of
 * the span's start and `j` of its end it is the span's j-th Bézier control point. Homogeneous in, out.
 */
function blossom(
  hpoles: readonly (readonly [number, number, number])[],
  flat: readonly number[],
  degree: number,
  k: number,
  args: readonly number[],
): [number, number, number] {
  const d: [number, number, number][] = [];
  for (let j = 0; j <= degree; j++) {
    const h = hpoles[k - degree + j]!;
    d.push([h[0], h[1], h[2]]);
  }
  for (let r = 1; r <= degree; r++) {
    const u = args[r - 1]!;
    for (let j = degree; j >= r; j--) {
      const idx = k - degree + j;
      const den = flat[idx + degree - r + 1]! - flat[idx]!;
      const alpha = den === 0 ? 0 : (u - flat[idx]!) / den;
      const a = d[j - 1]!;
      const b = d[j]!;
      d[j] = [
        (1 - alpha) * a[0] + alpha * b[0],
        (1 - alpha) * a[1] + alpha * b[1],
        (1 - alpha) * a[2] + alpha * b[2],
      ];
    }
  }
  return d[degree]!;
}

/** One rational Bézier span: `degree + 1` poles with their (positive) weights. */
export interface RationalBezierSpan {
  poles: Vec2[];
  weights: number[];
}

/**
 * The SAME curve {@link evalNurbs} evaluates, as exact rational Bézier spans — one per non-empty knot
 * span of its domain, in order, periodic closure included.
 *
 * Each span's poles are blossoms of the curve (see `blossom` above), which is Bézier extraction without
 * repeated knot insertion. It exists so a consumer can flatten to a STATED tolerance: with positive
 * weights a rational Bézier lies in the convex hull of its poles, so "every pole within `tol` of the
 * chord" is a proof, not a sample. Throws on an invalid spec — call {@link nurbsProblem} first.
 */
export function nurbsBezierSpans(poles: readonly Vec2[], nurbs: NurbsSpec): RationalBezierSpan[] {
  const problem = nurbsProblem(nurbs, poles.length);
  if (problem) throw new Error(`invalid NURBS: ${problem}`);
  const degree = nurbs.degree;
  let flat = expandKnots(knotVectorFor(nurbs, poles.length));
  let pts: readonly Vec2[] = poles;
  let weights: readonly number[] = nurbs.weights ?? poles.map(() => 1);
  if (nurbs.periodic) {
    const closed = periodicClosure(pts, weights, flat, degree);
    pts = closed.poles;
    weights = closed.weights;
    flat = closed.flat;
  }
  const h = pts.map((p, i) => [p.x * weights[i]!, p.y * weights[i]!, weights[i]!] as const);
  const out: RationalBezierSpan[] = [];
  for (let k = degree; k < pts.length; k++) {
    const a = flat[k]!;
    const b = flat[k + 1]!;
    if (!(b > a)) continue;
    const span: RationalBezierSpan = { poles: [], weights: [] };
    for (let j = 0; j <= degree; j++) {
      const args = [...Array<number>(degree - j).fill(a), ...Array<number>(j).fill(b)];
      const [x, y, w] = blossom(h, flat, degree, k, args);
      span.poles.push({ x: x / w, y: y / w });
      span.weights.push(w);
    }
    out.push(span);
  }
  return out;
}

/** Evaluate a NURBS at normalized parameter `s` in [0, 1]. */
export function evalNurbs(poles: readonly Vec2[], nurbs: NurbsSpec, s: number): Vec2 {
  const kv = knotVectorFor(nurbs, poles.length);
  const degree = nurbs.degree;
  let flat = expandKnots(kv);
  let pts: readonly Vec2[] = poles;
  let weights: readonly number[] = nurbs.weights ?? poles.map(() => 1);
  if (weights.length !== poles.length) {
    throw new Error(`NURBS weights (${weights.length}) must match poles (${poles.length})`);
  }
  if (nurbs.periodic) {
    const closed = periodicClosure(pts, weights, flat, degree);
    pts = closed.poles;
    weights = closed.weights;
    flat = closed.flat;
  }
  const lo = flat[degree]!;
  const hi = flat[pts.length]!;
  return deBoor(pts, weights, flat, degree, lo + (hi - lo) * s);
}

/**
 * Tessellate a NURBS into a polyline.
 *
 * `perSpan` samples per knot span rather than a flat total, so a long curve with many spans does not
 * get coarser as it gets longer — the failure mode of a fixed sample count.
 */
export function sampleNurbs(poles: readonly Vec2[], nurbs: NurbsSpec, perSpan = 16): Vec2[] {
  const kv = knotVectorFor(nurbs, poles.length);
  const spans = Math.max(1, kv.knots.length - 1);
  const n = Math.max(2, spans * perSpan);
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) out.push(evalNurbs(poles, nurbs, i / n));
  return out;
}

/**
 * Validate a {@link NurbsSpec} against its pole count, returning the reason it is invalid.
 *
 * Returned rather than thrown so an editor panel can show it: an authored curve with a hand-edited
 * knot vector is a thing a user can produce, and the useful response is to say which rule it breaks.
 */
export function nurbsProblem(nurbs: NurbsSpec, nPoles: number): string | null {
  const { degree } = nurbs;
  if (!Number.isInteger(degree) || degree < 1)
    return `degree must be a positive integer (got ${degree})`;
  if (nPoles < degree + 1)
    return `a degree-${degree} curve needs at least ${degree + 1} control points`;
  if (nurbs.weights && nurbs.weights.length !== nPoles) {
    return `${nurbs.weights.length} weights for ${nPoles} control points`;
  }
  if (nurbs.weights?.some((w) => !(w > 0) || !Number.isFinite(w))) {
    return "weights must be finite and greater than zero";
  }
  const hasKnots = !!nurbs.knots || !!nurbs.mults;
  if (hasKnots && !(nurbs.knots && nurbs.mults))
    return "knots and multiplicities must be given together";
  if (nurbs.knots && nurbs.mults) {
    const { knots, mults } = nurbs;
    if (knots.length !== mults.length)
      return `${knots.length} knots but ${mults.length} multiplicities`;
    if (knots.length < 2) return "at least 2 distinct knots are required";
    for (let i = 1; i < knots.length; i++) {
      if (!(knots[i]! > knots[i - 1]!)) return `knots must be strictly ascending (knot ${i})`;
    }
    if (mults.some((m) => !Number.isInteger(m) || m < 1))
      return "multiplicities must be positive integers";
    const sum = mults.reduce((a, b) => a + b, 0);
    if (nurbs.periodic) {
      const inner = sum - mults[mults.length - 1]!;
      if (inner !== nPoles)
        return `periodic: interior multiplicities sum to ${inner}, need ${nPoles}`;
    } else {
      if (sum !== nPoles + degree + 1) {
        return `clamped: multiplicities sum to ${sum}, need poles + degree + 1 = ${nPoles + degree + 1}`;
      }
    }
  }
  return null;
}

/**
 * The exact NURBS for a full circle: a rational quadratic, 9 poles, weights alternating 1 and
 * cos(45 deg).
 *
 * Here because it is the proof that the format carries conics — and because "convert this circle to a
 * spline so I can edit it" is a real sketcher operation that must not silently turn an exact circle
 * into an approximation of one.
 */
export function circleAsNurbs(center: Vec2, radius: number): { poles: Vec2[]; nurbs: NurbsSpec } {
  const w = Math.SQRT1_2;
  const { x: cx, y: cy } = center;
  const r = radius;
  const poles: Vec2[] = [
    { x: cx + r, y: cy },
    { x: cx + r, y: cy + r },
    { x: cx, y: cy + r },
    { x: cx - r, y: cy + r },
    { x: cx - r, y: cy },
    { x: cx - r, y: cy - r },
    { x: cx, y: cy - r },
    { x: cx + r, y: cy - r },
    { x: cx + r, y: cy },
  ];
  return {
    poles,
    nurbs: {
      degree: 2,
      weights: [1, w, 1, w, 1, w, 1, w, 1],
      knots: [0, 0.25, 0.5, 0.75, 1],
      mults: [3, 2, 2, 2, 3],
    },
  };
}
