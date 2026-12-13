// ONE CHART of the atlas: a patch of a surface, and the closed-form map that lays it flat.
//
// ── The map is stored ON THE B-REP'S OWN PARAMETERS, and that is the whole design ────────────────────
//
// `docs/records/decisions/2026-09-02-the-unwrap-is-brep-defined-and-the-reverse-map-replaces-plane-selection.md`
// settles the mesh-versus-BREP question and the deciding argument is NOT accuracy:
//
//   > a mesh solution makes the FEATURE DEPEND ON A DISPLAY SETTING. Re-tessellate at a different
//   > tolerance and the seam moves, the trace moves, and the manufactured part changes because someone
//   > turned up render quality.
//
// So a chart carries a surface, a parameter rectangle and a rigid placement in the flat domain. There is
// no vertex array here, no index array, and no tolerance — `assertParametricOnly` (domain.ts) refuses a
// chart that grows one. Tessellation is a SCAFFOLD for computing and a mesh for drawing; it is never
// the stored answer.
//
// ── Chart-local coordinates are MILLIMETRES, always ──────────────────────────────────────────────────
//
// The trap named in the spec is that OCC's `u` is an ANGLE on a cylinder and an arbitrary knot
// parameter on a NURBS. `chartLocal` is the map that turns parameters into a metric domain, and each
// kind's version is chosen so the map is an ISOMETRY wherever an isometry exists at all:
//
//   plane     (x,y) = (u, v)                       — parameters are already lengths
//   cylinder  (x,y) = (R·u, v)                     — arc length across, axial length along
//   cone      (x,y) = ρ·(cos φ, sin φ)             — the classic developed sector, ρ = r/sinα,
//                                                     φ = u·sinα; exact, in closed form
//   sphere    (x,y) = (R·u, R·v)                   — equirectangular. NOT an isometry, and cannot be
//   torus     (x,y) = (Rmaj·u, Rmin·v)             — NOT an isometry, and cannot be
//
// The last two are here so a doubly-curved face still has a domain to draw in. They ship with a
// distortion field and they REFUSE to declare themselves isometric.

import type { Vec2 } from "../kernel/geom";
import type { Id } from "../ids";
import type { TopoRef } from "../types";
import type { ParamRect, UnwrapSurface } from "./surface";
import { surfacePoint } from "./surface";

/** A rigid placement of a chart's local frame in the flat domain. Rotation + translation only. */
export interface ChartPlacement {
  /** Where the chart's local origin lands, in domain millimetres. */
  origin: Vec2;
  /** Rotation of the chart's local axes, in radians. */
  angle: number;
  /**
   * MIRROR the chart before placing it.
   *
   * A rigid motion cannot bring two charts into agreement when their parameterizations run with
   * opposite handedness across a shared edge — which happens whenever the two faces' normals were
   * captured from opposite sides. A reflection is still an isometry (it preserves every length and
   * every unsigned angle), so it costs the contract nothing; leaving it out would cost a legal atlas.
   */
  mirror?: boolean;
}

/**
 * A FITTED flattening, stored as a tensor-product Bernstein map over the chart's own (u,v) rectangle.
 *
 * Present only where no closed form exists — a doubly-curved patch, where a theorem says an isometry
 * is impossible and the best available answer is a CONFORMAL map computed numerically (`fit.ts`). The
 * numerical solve runs on a triangle SCAFFOLD; what lands here are polynomial coefficients over the
 * b-rep's parameters, so nothing downstream is indexed by a vertex and re-tessellating for display
 * cannot move the seam or the trace.
 *
 * `scaffold` is the density the fit was SOLVED at. It is recorded because a reader has to be able to
 * tell which fit they are looking at — and because that makes changing it an EDIT to the document
 * rather than a render setting, which is the distinction this whole design turns on.
 */
export interface FittedChartMap {
  kind: "fitted";
  degreeU: number;
  degreeV: number;
  /** `(degreeU+1) × (degreeV+1)` coefficients for the x output. */
  x: number[][];
  /** …and for y. */
  y: number[][];
  /** Cells per side of the scaffold the fit was solved on. AUTHORED. */
  scaffold: number;
  /** Worst deviation of the fit from the solved flattening, in millimetres. Reported, never hidden. */
  residual: number;
}

export interface UnwrapChart {
  id: Id;
  /** The b-rep face this patch was taken from — a real dependency edge, exactly like every other ref. */
  source?: TopoRef;
  surface: UnwrapSurface;
  rect: ParamRect;
  /** Filled in by `buildUnwrapDomain` from the declared identifications; never authored by hand. */
  placement?: ChartPlacement;
  /**
   * A fitted flattening, replacing the closed form for this chart. Absent ⇒ the analytic map below,
   * which is an ISOMETRY wherever the surface is developable.
   */
  map?: FittedChartMap;
}

export const IDENTITY_PLACEMENT: ChartPlacement = { origin: [0, 0], angle: 0 };

/** Bernstein basis values of degree `n` at `t ∈ [0,1]`. */
export function bernstein(n: number, t: number): number[] {
  const out = new Array<number>(n + 1).fill(0);
  out[0] = 1;
  for (let k = 1; k <= n; k++) {
    let saved = 0;
    for (let i = 0; i < k; i++) {
      const term = out[i]!;
      out[i] = saved + (1 - t) * term;
      saved = t * term;
    }
    out[k] = saved;
  }
  return out;
}

/** Derivative of the Bernstein basis of degree `n` at `t`. */
export function bernsteinDerivative(n: number, t: number): number[] {
  const lower = bernstein(n - 1, t);
  const out = new Array<number>(n + 1).fill(0);
  for (let i = 0; i <= n; i++) {
    const a = i > 0 ? lower[i - 1]! : 0;
    const b = i < n ? lower[i]! : 0;
    out[i] = n * (a - b);
  }
  return out;
}

/** Normalize a parameter pair onto the chart's rectangle, which is the fitted map's domain. */
function normalized(chart: UnwrapChart, u: number, v: number): Vec2 {
  const r = chart.rect;
  return [(u - r.uMin) / (r.uMax - r.uMin), (v - r.vMin) / (r.vMax - r.vMin)];
}

/** Evaluate a fitted map, and optionally its derivatives with respect to the CHART parameters. */
function evaluateFitted(
  chart: UnwrapChart,
  map: FittedChartMap,
  u: number,
  v: number,
): { xy: Vec2; jacobian: [[number, number], [number, number]] } {
  const [s, t] = normalized(chart, u, v);
  const bu = bernstein(map.degreeU, s);
  const bv = bernstein(map.degreeV, t);
  const du = bernsteinDerivative(map.degreeU, s);
  const dv = bernsteinDerivative(map.degreeV, t);
  const r = chart.rect;
  const ds = 1 / (r.uMax - r.uMin);
  const dt = 1 / (r.vMax - r.vMin);
  let x = 0;
  let y = 0;
  let xs = 0;
  let xt = 0;
  let ys = 0;
  let yt = 0;
  for (let i = 0; i <= map.degreeU; i++)
    for (let j = 0; j <= map.degreeV; j++) {
      const cx = map.x[i]![j]!;
      const cy = map.y[i]![j]!;
      x += cx * bu[i]! * bv[j]!;
      y += cy * bu[i]! * bv[j]!;
      xs += cx * du[i]! * bv[j]!;
      xt += cx * bu[i]! * dv[j]!;
      ys += cy * du[i]! * bv[j]!;
      yt += cy * bu[i]! * dv[j]!;
    }
  return {
    xy: [x, y],
    jacobian: [
      [xs * ds, xt * dt],
      [ys * ds, yt * dt],
    ],
  };
}

/** A chart's local flat coordinates at parameter `(u,v)`, in millimetres. */
export function chartLocal(chart: UnwrapChart, u: number, v: number): Vec2 {
  if (chart.map) return evaluateFitted(chart, chart.map, u, v).xy;
  const s = chart.surface;
  switch (s.kind) {
    case "plane":
      return [u, v];
    case "cylinder":
      return [s.radius * u, v];
    case "cone": {
      const sa = Math.sin(s.halfAngle);
      const rho = (s.radius + v * sa) / sa;
      const phi = u * sa;
      return [rho * Math.cos(phi), rho * Math.sin(phi)];
    }
    case "sphere":
      return [s.radius * u, s.radius * v];
    case "torus":
      return [s.majorRadius * u, s.minorRadius * v];
  }
}

/** The Jacobian `∂(x,y)/∂(u,v)` of the local map, as `[[xu, xv], [yu, yv]]`. */
export function chartLocalJacobian(
  chart: UnwrapChart,
  u: number,
  v: number,
): [[number, number], [number, number]] {
  if (chart.map) return evaluateFitted(chart, chart.map, u, v).jacobian;
  const s = chart.surface;
  switch (s.kind) {
    case "plane":
      return [
        [1, 0],
        [0, 1],
      ];
    case "cylinder":
      return [
        [s.radius, 0],
        [0, 1],
      ];
    case "cone": {
      const sa = Math.sin(s.halfAngle);
      const rho = (s.radius + v * sa) / sa;
      const phi = u * sa;
      const c = Math.cos(phi);
      const sn = Math.sin(phi);
      // dρ/dv = 1 exactly, which is what makes the developed sector an isometry rather than a fit.
      return [
        [-rho * sn * sa, c],
        [rho * c * sa, sn],
      ];
    }
    case "sphere":
      return [
        [s.radius, 0],
        [0, s.radius],
      ];
    case "torus":
      return [
        [s.majorRadius, 0],
        [0, s.minorRadius],
      ];
  }
}

/**
 * INVERT a fitted map by Newton iteration, seeded from a coarse sweep of the rectangle.
 *
 * The closed forms below invert in one step; a polynomial does not. The iteration is REFUSED rather
 * than truncated when it does not converge, because a nearest-fit answer here means a trace lifted to
 * somewhere nobody drew it.
 */
function invertFitted(chart: UnwrapChart, map: FittedChartMap, p: Vec2): Vec2 | null {
  const r = chart.rect;
  let best: Vec2 = [(r.uMin + r.uMax) / 2, (r.vMin + r.vMax) / 2];
  let bestErr = Infinity;
  const seeds = 6;
  for (let i = 0; i <= seeds; i++)
    for (let j = 0; j <= seeds; j++) {
      const u = r.uMin + ((r.uMax - r.uMin) * i) / seeds;
      const v = r.vMin + ((r.vMax - r.vMin) * j) / seeds;
      const xy = evaluateFitted(chart, map, u, v).xy;
      const err = Math.hypot(xy[0] - p[0], xy[1] - p[1]);
      if (err < bestErr) {
        bestErr = err;
        best = [u, v];
      }
    }
  let [u, v] = best;
  for (let step = 0; step < 40; step++) {
    const { xy, jacobian } = evaluateFitted(chart, map, u, v);
    const rx = p[0] - xy[0];
    const ry = p[1] - xy[1];
    if (Math.hypot(rx, ry) < 1e-12) return [u, v];
    const det = jacobian[0][0] * jacobian[1][1] - jacobian[0][1] * jacobian[1][0];
    if (!(Math.abs(det) > 1e-18)) return null; // the map folds here; there is no single answer
    u += (jacobian[1][1] * rx - jacobian[0][1] * ry) / det;
    v += (-jacobian[1][0] * rx + jacobian[0][0] * ry) / det;
  }
  const final = evaluateFitted(chart, map, u, v).xy;
  return Math.hypot(final[0] - p[0], final[1] - p[1]) > 1e-9 ? null : [u, v];
}

/**
 * Invert the local map where it can be inverted, and answer `null` where it cannot.
 *
 * The `null` is not a soft failure — it is what lets "is this point on this chart" be asked without a
 * throw, which is exactly the question an atlas has to ask of every chart to find the right one. The
 * throwing form below is for callers that have already decided the point IS on the chart.
 */
export function tryLocalToParam(chart: UnwrapChart, p: Vec2): Vec2 | null {
  if (chart.map) return invertFitted(chart, chart.map, p);
  const s = chart.surface;
  switch (s.kind) {
    case "plane":
      return [p[0], p[1]];
    case "cylinder":
      return [p[0] / s.radius, p[1]];
    case "cone": {
      const sa = Math.sin(s.halfAngle);
      const rho = Math.hypot(p[0], p[1]);
      const phi = Math.atan2(p[1], p[0]);
      // ρ = R/sinα + v, so v = ρ − R/sinα. (Not `ρ·sinα − R`: that is the same rearrangement done
      // wrong, it agrees at v = 0, and it is off by a factor of sinα everywhere else.)
      return [phi / sa, rho - s.radius / sa];
    }
    case "sphere":
      return [p[0] / s.radius, p[1] / s.radius];
    case "torus":
      return [p[0] / s.majorRadius, p[1] / s.minorRadius];
  }
}

/** Invert the local map, refusing rather than guessing when it cannot be inverted. */
export function localToParam(chart: UnwrapChart, p: Vec2): Vec2 {
  const out = tryLocalToParam(chart, p);
  if (!out)
    throw new Error(
      `inverting chart "${chart.id}"'s map at (${p[0]}, ${p[1]}) did not converge — the fitted map ` +
        `either folds there or does not cover that point. A nearest fit is not an answer to where a ` +
        `point is`,
    );
  return out;
}

function placementOf(chart: UnwrapChart): ChartPlacement {
  const p = chart.placement ?? IDENTITY_PLACEMENT;
  return p;
}

/** Chart-local millimetres → domain millimetres, through the chart's rigid placement. */
export function localToDomain(chart: UnwrapChart, p: Vec2): Vec2 {
  const pl = placementOf(chart);
  const x = pl.mirror ? -p[0] : p[0];
  const y = p[1];
  const c = Math.cos(pl.angle);
  const s = Math.sin(pl.angle);
  return [pl.origin[0] + c * x - s * y, pl.origin[1] + s * x + c * y];
}

/** Domain millimetres → chart-local millimetres. The exact inverse of {@link localToDomain}. */
export function domainToLocal(chart: UnwrapChart, p: Vec2): Vec2 {
  const pl = placementOf(chart);
  const dx = p[0] - pl.origin[0];
  const dy = p[1] - pl.origin[1];
  const c = Math.cos(pl.angle);
  const s = Math.sin(pl.angle);
  const x = c * dx + s * dy;
  const y = -s * dx + c * dy;
  return [pl.mirror ? -x : x, y];
}

/** Surface parameters → domain millimetres. */
export function paramToDomain(chart: UnwrapChart, u: number, v: number): Vec2 {
  return localToDomain(chart, chartLocal(chart, u, v));
}

/** Domain millimetres → surface parameters. */
export function domainToParam(chart: UnwrapChart, p: Vec2): Vec2 {
  return localToParam(chart, domainToLocal(chart, p));
}

/** The same, answering `null` where the map cannot be inverted at `p`. */
export function tryDomainToParam(chart: UnwrapChart, p: Vec2): Vec2 | null {
  return tryLocalToParam(chart, domainToLocal(chart, p));
}

/** Whether `(u,v)` lies inside the chart's parameter rectangle, with a tolerance in parameters. */
export function rectContains(rect: ParamRect, u: number, v: number, eps = 1e-9): boolean {
  return (
    u >= rect.uMin - eps && u <= rect.uMax + eps && v >= rect.vMin - eps && v <= rect.vMax + eps
  );
}

/** WHICH EDGE of a chart — an isoparametric curve, named the way a b-rep names one. */
export interface ChartEdge {
  /** The parameter held CONSTANT along the edge. */
  param: "u" | "v";
  /** Its value. */
  at: number;
  /** The range of the OTHER parameter the edge spans, in its own direction of travel. */
  from: number;
  to: number;
}

/** The `(u,v)` of a point a fraction `t ∈ [0,1]` along an edge, travelling `from` → `to`. */
export function edgeParamAt(edge: ChartEdge, t: number): Vec2 {
  const s = edge.from + (edge.to - edge.from) * t;
  return edge.param === "u" ? [edge.at, s] : [s, edge.at];
}

/** The 3D point a fraction `t` along an edge of `chart`. */
export function edgePoint3D(chart: UnwrapChart, edge: ChartEdge, t: number) {
  const [u, v] = edgeParamAt(edge, t);
  return surfacePoint(chart.surface, u, v);
}

/** The domain point a fraction `t` along an edge of `chart`. */
export function edgeDomainAt(chart: UnwrapChart, edge: ChartEdge, t: number): Vec2 {
  const [u, v] = edgeParamAt(edge, t);
  return paramToDomain(chart, u, v);
}

/**
 * A GRID OF SAMPLES over the chart — the numerical SCAFFOLD, and never the stored answer.
 *
 * Used to draw the flattened domain, to integrate a distortion field, and (phase 2) to seed a
 * conformal solve. Every one of those is a consumer of the chart; none of them is written back into
 * it, which is the invariant `assertParametricOnly` exists to keep.
 */
export interface ChartSample {
  uv: Vec2;
  xy: Vec2;
  position: [number, number, number];
}

export function sampleChart(chart: UnwrapChart, nu: number, nv: number): ChartSample[] {
  const out: ChartSample[] = [];
  const n = Math.max(1, Math.floor(nu));
  const m = Math.max(1, Math.floor(nv));
  for (let i = 0; i <= n; i++) {
    const u = chart.rect.uMin + ((chart.rect.uMax - chart.rect.uMin) * i) / n;
    for (let j = 0; j <= m; j++) {
      const v = chart.rect.vMin + ((chart.rect.vMax - chart.rect.vMin) * j) / m;
      out.push({ uv: [u, v], xy: paramToDomain(chart, u, v), position: surfacePoint(chart.surface, u, v) });
    }
  }
  return out;
}

/** How far `paramToDomain` may wander from an affine map over a chart's rectangle, relative to its size. */
const AFFINE_TOLERANCE = 1e-9;

/** Samples per side used to test a chart's map for affineness. */
const AFFINE_SAMPLES = 4;

/**
 * Whether the chart's flat map is affine over its own rectangle — MEASURED, not looked up.
 *
 * The candidate is built from three corners, which is the only affine map that can agree with the
 * chart at those corners, and then checked everywhere else. A plane, a cylinder, a sphere and a torus
 * pass in closed form (their `chartLocal` is linear); a CONE's developed sector and any FITTED
 * flattening do not, and answering `false` for them is the point.
 */
export function chartMapIsAffine(chart: UnwrapChart, tolerance = AFFINE_TOLERANCE): boolean {
  const r = chart.rect;
  const du = r.uMax - r.uMin;
  const dv = r.vMax - r.vMin;
  if (!(du > 0) || !(dv > 0)) return false;
  const p00 = paramToDomain(chart, r.uMin, r.vMin);
  const p10 = paramToDomain(chart, r.uMax, r.vMin);
  const p01 = paramToDomain(chart, r.uMin, r.vMax);
  const eu: Vec2 = [(p10[0] - p00[0]) / du, (p10[1] - p00[1]) / du];
  const ev: Vec2 = [(p01[0] - p00[0]) / dv, (p01[1] - p00[1]) / dv];
  const extent = Math.max(
    Math.hypot(eu[0] * du, eu[1] * du),
    Math.hypot(ev[0] * dv, ev[1] * dv),
    1,
  );
  const eps = tolerance * extent;
  for (let i = 0; i <= AFFINE_SAMPLES; i++)
    for (let j = 0; j <= AFFINE_SAMPLES; j++) {
      const u = r.uMin + (du * i) / AFFINE_SAMPLES;
      const v = r.vMin + (dv * j) / AFFINE_SAMPLES;
      const actual = paramToDomain(chart, u, v);
      const x = p00[0] + (u - r.uMin) * eu[0] + (v - r.vMin) * ev[0];
      const y = p00[1] + (u - r.uMin) * eu[1] + (v - r.vMin) * ev[1];
      if (Math.hypot(actual[0] - x, actual[1] - y) > eps) return false;
    }
  return true;
}
