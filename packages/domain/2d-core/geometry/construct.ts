/**
 * FAMILY 1 — CONSTRUCTION, 0D → 1D: `polyline`, `spline` and `nurbs`. (`route` and `arcThroughThreePoints`
 * are their own files because each carries a rule; these three carry only a curve.)
 *
 *   polyline   the UNCONSTRAINED chain — straight segments through the points, in order. What Draw's
 *              `path` is when it has no curve handles. Exact: the chain IS the value.
 *   spline     the sketch's historical spline: Catmull-Rom THROUGH the points (`curves/spline.ts`).
 *   nurbs      poles + degree + knots + weights, evaluated as OCCT and STEP define it (`curves/nurbs.ts`).
 *
 * ── HOW A CURVE BECOMES A CHAIN, AND WHAT THAT COSTS ──────────────────────────────────────────────
 *
 * A 1D value is a chain of lines and arcs (`values.ts`), so a free-form curve enters the ladder
 * FLATTENED. The question is only whether the flattening answers to a stated tolerance, and the sketch's
 * own samplers do not: `sampleSpline` takes 16 points per span and `sampleNurbs` 16 per knot span,
 * whatever the curve's size or bend, which is right for drawing and says nothing about deviation.
 *
 * So these ops flatten through the curves' EXACT Bézier forms (`catmullRomSpans`, `nurbsBezierSpans`)
 * and subdivide each span until every control point is within `tolerance` of the chord. With positive
 * weights a (rational) Bézier lies in the convex hull of its control points, and every point of a hull
 * whose vertices are within `tolerance` of a segment is itself within `tolerance` of it — so the bound
 * is a PROOF, not a sample. It is the same curve the sketch draws (the tests hold the span forms to
 * `sampleSpline`/`evalNurbs` at 1e-12), carried at a deviation someone chose.
 *
 * The chain's vertices all lie ON the curve (they are span endpoints and subdivision points), so a
 * consumer that constrains or snaps to a vertex is touching the real curve, not an approximation of it.
 */

import { type Vec2, distanceToSegment } from "../2d/geometry.js";
import { type GeometryValue, chainValue, polylineChain } from "./values.js";
import {
  type GeometryImplementation,
  type GeometryOperatorDef,
  type GeometryRefusal,
  refuse,
} from "./index.js";
import { catmullRomSpans } from "./curves/spline.js";
import { type NurbsSpec, nurbsBezierSpans, nurbsProblem } from "./curves/nurbs.js";

/** Subdivision depth past which a tolerance is declared unreachable rather than silently loosened. */
const MAX_DEPTH = 30;

/* ── shared ──────────────────────────────────────────────────────────────────────────────────────── */

function readPoints(op: string, input: GeometryValue, min: number): readonly Vec2[] | GeometryRefusal {
  if (input.dim !== "0D") return refuse("wrong-rung", `${op} consumes 0D points, got ${input.dim}`);
  const pts = input.points;
  if (pts.length < min) {
    return refuse("too-few-points", `${op} needs at least ${min} points, got ${pts.length}`);
  }
  const bad = pts.findIndex((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y));
  if (bad >= 0) return refuse("points-not-finite", `${op}: point ${bad} is not finite`);
  return pts;
}

function readClosed(op: string, params: Record<string, unknown>): boolean | GeometryRefusal {
  const closed = params.closed ?? false;
  if (typeof closed !== "boolean") {
    return refuse("invalid-parameter", `${op}.closed must be a boolean, got ${String(closed)}`);
  }
  return closed;
}

function readTolerance(op: string, params: Record<string, unknown>): number | GeometryRefusal {
  const tolerance = params.tolerance ?? 0.01;
  if (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance <= 0) {
    return refuse("invalid-parameter", `${op}.tolerance must be a positive finite number, got ${String(tolerance)}`);
  }
  return tolerance;
}

/**
 * Flatten one rational Bézier (homogeneous control points) onto `out` — start excluded, end included —
 * until every projected control point is within `tolerance` of the chord. `false` if the depth limit
 * is reached first, which the caller turns into a refusal.
 */
function flattenBezier(
  h: readonly (readonly [number, number, number])[],
  tolerance: number,
  out: Vec2[],
  depth = 0,
): boolean {
  const proj = h.map(([x, y, w]) => ({ x: x / w, y: y / w }));
  const a = proj[0]!;
  const b = proj[proj.length - 1]!;
  let dev = 0;
  for (let k = 1; k + 1 < proj.length; k++) dev = Math.max(dev, distanceToSegment(proj[k]!, a, b));
  if (dev <= tolerance) {
    out.push(b);
    return true;
  }
  if (depth >= MAX_DEPTH) return false;
  // de Casteljau at t = ½ in homogeneous coordinates — exact for the rational curve.
  const left: [number, number, number][] = [];
  const right: [number, number, number][] = [];
  let row = h.map((p) => [p[0], p[1], p[2]] as [number, number, number]);
  while (row.length) {
    left.push(row[0]!);
    right.unshift(row[row.length - 1]!);
    const next: [number, number, number][] = [];
    for (let i = 0; i + 1 < row.length; i++) {
      const p = row[i]!;
      const q = row[i + 1]!;
      next.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
    }
    row = next;
  }
  return flattenBezier(left, tolerance, out, depth + 1) && flattenBezier(right, tolerance, out, depth + 1);
}

/** Flatten a sequence of spans into one chain value, or refuse if the tolerance cannot be met. */
function flattenSpans(
  op: string,
  spans: readonly { poles: readonly Vec2[]; weights?: readonly number[] }[],
  closed: boolean,
  tolerance: number,
): GeometryValue | GeometryRefusal {
  const first = spans[0];
  if (!first) return refuse("degenerate-curve", `${op} produced no spans to flatten`);
  const out: Vec2[] = [first.poles[0]!];
  for (const span of spans) {
    const h = span.poles.map((p, i) => {
      const w = span.weights?.[i] ?? 1;
      return [p.x * w, p.y * w, w] as const;
    });
    if (!flattenBezier(h, tolerance, out)) {
      return refuse(
        "tolerance-unreachable",
        `${op}: ${MAX_DEPTH} halvings did not bring a span within ${tolerance} of its chord — the tolerance is below what floating point resolves at this curve's scale`,
      );
    }
  }
  // Collapse coincident neighbours (a span of zero length), then drop the closing repeat: a closed
  // chain carries its closing segment itself.
  const pts = out.filter((p, i) => i === 0 || p.x !== out[i - 1]!.x || p.y !== out[i - 1]!.y);
  if (closed && pts.length > 1) {
    const a = pts[0]!;
    const z = pts[pts.length - 1]!;
    // Within a thousandth of the tolerance, not bit-equal: a periodic NURBS closes to rounding, and
    // leaving that last ulp-long segment in would hand `offset` a join with no direction.
    if (Math.hypot(a.x - z.x, a.y - z.y) <= tolerance * 1e-3) pts.pop();
  }
  if (pts.length < 2 || (closed && pts.length < 3)) {
    return refuse("degenerate-curve", `${op}: the curve has no extent to make a chain from`);
  }
  return chainValue(polylineChain(pts, closed));
}

/* ── polyline ────────────────────────────────────────────────────────────────────────────────────── */

export const polylineOperator: GeometryOperatorDef = {
  id: "polyline",
  summary: "Straight segments through the points, in order — the unconstrained chain.",
  consumes: "0D",
  produces: "1D",
  params: { closed: "boolean" },
  intrinsicallyDeterministic: true,
};

export const polylineImplementation: GeometryImplementation = {
  id: "graphics/polyline-exact",
  operator: "polyline",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  expectedError: { metric: "exact-closed-form", value: 0 },
  cost: { fixedMs: 0.001, perVertexMs: 0.0001 },
  run(input, params) {
    const closed = readClosed("polyline", params);
    if (typeof closed !== "boolean") return closed;
    const pts = readPoints("polyline", input, closed ? 3 : 2);
    if ("kind" in pts) return pts;
    // A zero-length segment has no direction, so every consumer that asks for one — `offset`'s joins,
    // `cornerTreatment`, a tangent sample — would get NaN or a guess. Refused where it is made.
    for (let i = 0; i < pts.length; i++) {
      const j = i + 1 === pts.length ? (closed ? 0 : -1) : i + 1;
      if (j < 0) break;
      if (pts[i]!.x === pts[j]!.x && pts[i]!.y === pts[j]!.y) {
        return refuse(
          "coincident-points",
          j === 0
            ? "polyline: the last point repeats the first — a closed polyline closes itself, so do not repeat it"
            : `polyline: points ${i} and ${j} coincide, which makes a segment with no direction`,
        );
      }
    }
    return { kind: "value", value: chainValue(polylineChain(pts, closed)) };
  },
};

/* ── spline (Catmull-Rom) ────────────────────────────────────────────────────────────────────────── */

export const splineOperator: GeometryOperatorDef = {
  id: "spline",
  summary: "A smooth curve through the points (Catmull-Rom), flattened within a tolerance.",
  consumes: "0D",
  produces: "1D",
  params: { closed: "boolean", tolerance: "number" },
  intrinsicallyDeterministic: true,
};

/** The deviation bound is a PROOF (Bézier convex hull), so it is declared, not calibrated. */
const FLATTEN_BOUND = { metric: "max-deviation-from-true-curve-at-tolerance-0.01", value: 0.01 };

export const splineImplementation: GeometryImplementation = {
  id: "graphics/spline-catmull-rom",
  operator: "spline",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  expectedError: FLATTEN_BOUND,
  cost: { fixedMs: 0.005, perVertexMs: 0.01 },
  run(input, params) {
    const closed = readClosed("spline", params);
    if (typeof closed !== "boolean") return closed;
    const tolerance = readTolerance("spline", params);
    if (typeof tolerance !== "number") return tolerance;
    const pts = readPoints("spline", input, closed ? 3 : 2);
    if ("kind" in pts) return pts;
    const spans = catmullRomSpans(pts, closed).map((s) => ({ poles: [...s] }));
    const out = flattenSpans("spline", spans, closed, tolerance);
    return "kind" in out ? out : { kind: "value", value: out };
  },
};

/* ── nurbs ───────────────────────────────────────────────────────────────────────────────────────── */

export const nurbsOperator: GeometryOperatorDef = {
  id: "nurbs",
  summary: "A rational B-spline over the points as poles, flattened within a tolerance.",
  consumes: "0D",
  produces: "1D",
  // `spec` is a `NurbsSpec` — degree, weights?, knots?, mults?, periodic? — verbatim as a sketch
  // spline stores it, so a sketch curve and this op cannot mean two different curves.
  params: { spec: "object", tolerance: "number" },
  intrinsicallyDeterministic: true,
};

export const nurbsImplementation: GeometryImplementation = {
  id: "graphics/nurbs-de-boor",
  operator: "nurbs",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  expectedError: FLATTEN_BOUND,
  cost: { fixedMs: 0.005, perVertexMs: 0.02 },
  run(input, params) {
    const tolerance = readTolerance("nurbs", params);
    if (typeof tolerance !== "number") return tolerance;
    const spec = params.spec as NurbsSpec | undefined;
    if (!spec || typeof spec !== "object" || typeof spec.degree !== "number") {
      return refuse("invalid-parameter", "nurbs.spec must be a NurbsSpec ({ degree, weights?, knots?, mults?, periodic? })");
    }
    const pts = readPoints("nurbs", input, 2);
    if ("kind" in pts) return pts;
    const problem = nurbsProblem(spec, pts.length);
    if (problem) return refuse("invalid-nurbs", `nurbs: ${problem}`);
    const out = flattenSpans("nurbs", nurbsBezierSpans(pts, spec), spec.periodic === true, tolerance);
    return "kind" in out ? out : { kind: "value", value: out };
  },
};
