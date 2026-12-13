/**
 * The exact volume a face contributes, for faces OCCT's own integration gets wrong.
 *
 * OCCT's `BRepGProp::VolumeProperties` integrates each face with a fixed-order Gauss rule chosen from the surface's
 * degree: exact for a polynomial integrand and wrong for a rational one (measured: a rational-quadratic circle of
 * radius 20 extruded 3 mm, 3781.278 against π r² h = 3769.911, +0.302%). occt-wasm offers only that rule. So a face on
 * a B-spline, Bezier, extrusion or revolution surface is integrated here, adaptively (Gauss–Kronrod 7/15 to a relative
 * 1e-10), from its BRep text: the divergence theorem gives V = Σ ∬ (S · (Sᵤ × Sᵥ)) / 3 du dv over each face, and Green's
 * theorem turns each face's integral over its trimmed (u, v) domain into one along its boundary's pcurves:
 * ∬ g du dv = ∮ G dv, with G(u, v) = ∫ g(s, v) ds from a fixed u₀. A periodic B-spline is evaluated as the open
 * B-spline of its poles wrapped round, at its parameter brought into one period (a circle swept along a curve in space
 * is periodic round the circle: measured 3.6e-4 high by OCCT's rule, 2026-10-23, F48). A face this module cannot
 * evaluate (an offset surface) returns null, and the kernel's own value stands for it.
 */
import type { Vec3 } from "../geom";
import { basisSurface, moveCurve, moveSurface, multiply, parseBrep, type BrepDocument, type Curve2, type Curve3, type Surface } from "./brep";

type Vec2 = [number, number];

// ── adaptive Gauss–Kronrod (7/15) ─────────────────────────────────────────────────────────────────────────────

const XGK = [
  0.991455371120812639206854697526329, 0.949107912342758524526189684047851, 0.864864423359769072789712788640926,
  0.741531185599394439863864773280788, 0.586087235467691130294144845693013, 0.405845151377397166906606412076961,
  0.207784955007898467600689403773245, 0.0,
];
const WGK = [
  0.022935322010529224963732008058970, 0.063092092629978553290700663189204, 0.104790010322250183839876322541518,
  0.140653259715525918745189590510238, 0.169004726639267902826583426598550, 0.190350578064785409913256402421014,
  0.204432940075298892414161999234649, 0.209482141084727828012999174891714,
];
const WG = [0.129484966168869693270611432679082, 0.279705391489276667901467771423780, 0.381830050505118944950369775488975, 0.417959183673469387755102040816327];

function kronrod(f: (x: number) => number, a: number, b: number): [number, number] {
  const c = (a + b) / 2;
  const h = (b - a) / 2;
  const fc = f(c);
  let k = fc * WGK[7]!;
  let g = fc * WG[3]!;
  for (let j = 0; j < 7; j++) {
    const dx = h * XGK[j]!;
    const s = f(c - dx) + f(c + dx);
    k += WGK[j]! * s;
    if (j % 2 === 1) g += WG[(j - 1) / 2]! * s;
  }
  return [k * h, Math.abs((k - g) * h)];
}

/** Thrown when an integral needs more evaluations than its budget: the face is left to the kernel. */
class OverBudget extends Error {}

/** ∫ f over [a, b], split until each piece's Kronrod–Gauss difference is under its share of `tol`. */
function integrate(f: (x: number) => number, a: number, b: number, tol: number, budget: { left: number }, depth = 0): number {
  if (a === b) return 0;
  if (--budget.left < 0) throw new OverBudget();
  const [value, error] = kronrod(f, a, b);
  if (!Number.isFinite(value)) throw new OverBudget();
  if (error <= tol || depth >= 30) return value;
  const m = (a + b) / 2;
  return integrate(f, a, m, tol / 2, budget, depth + 1) + integrate(f, m, b, tol / 2, budget, depth + 1);
}

/**
 * ∫ f over [a, b] split first at `breaks` (a spline's knots, where its derivatives jump: a rule that straddles one
 * converges slowly), each piece then adaptively.
 */
function integrateSplit(f: (x: number) => number, a: number, b: number, breaks: readonly number[], tol: number, budget: { left: number }): number {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const cuts = [lo, ...breaks.filter((k) => k > lo && k < hi), hi];
  let sum = 0;
  for (let i = 0; i + 1 < cuts.length; i++) sum += integrate(f, cuts[i]!, cuts[i + 1]!, (tol * (cuts[i + 1]! - cuts[i]!)) / (hi - lo || 1), budget);
  return a <= b ? sum : -sum;
}

/** Where a surface's u derivatives may jump: its u knots. */
function uBreaks(s: Surface): number[] {
  switch (s.kind) {
    case "bspline":
      return s.uKnots;
    case "extrusion":
      return s.basis.kind === "bspline" ? s.basis.knots : s.basis.kind === "trimmed" ? curveBreaks3(s.basis) : [];
    case "trimmed":
    case "offset":
      return uBreaks(s.basis);
    default:
      return [];
  }
}
const curveBreaks3 = (c: Curve3): number[] => (c.kind === "bspline" ? c.knots : c.kind === "trimmed" ? curveBreaks3(c.basis) : []);
const curveBreaks2 = (c: Curve2): number[] => (c.kind === "bspline" ? c.knots : c.kind === "trimmed" ? curveBreaks2(c.basis) : []);

let SCRATCH = new Float64Array(0);

// ── B-splines ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The flat knot vector of a clamped (non-periodic) B-spline. */
function flatKnots(knots: number[], multiplicities: number[]): number[] {
  const out: number[] = [];
  knots.forEach((k, i) => {
    for (let m = 0; m < multiplicities[i]!; m++) out.push(k);
  });
  return out;
}

/** The basis functions of degree p at t and their first derivatives (Piegl & Tiller, A2.3 with n = 1). */
function basis(U: number[], p: number, nPoles: number, t: number): { span: number; N: number[]; dN: number[] } {
  // The span: the last i with U[i] <= t < U[i+1], clamped to the curve's domain.
  // At the domain's first knot the span is the last one starting there: a periodic spline's U[p] may repeat.
  let span = p;
  if (t >= U[nPoles]!) span = nPoles - 1;
  else {
    if (t < U[p]!) t = U[p]!;
    let lo = p, hi = nPoles;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (t < U[mid]!) hi = mid;
      else lo = mid;
    }
    span = lo;
  }
  // ndu as one flat (p+1)² table, reused: this runs for every point of every integral.
  const w = p + 1;
  if (SCRATCH.length < w * w + 2 * w) SCRATCH = new Float64Array(w * w + 2 * w);
  const ndu = SCRATCH, left = w * w, right = w * w + w;
  ndu[0] = 1;
  for (let j = 1; j <= p; j++) {
    ndu[left + j] = t - U[span + 1 - j]!;
    ndu[right + j] = U[span + j]! - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j * w + r] = ndu[right + r + 1]! + ndu[left + j - r]!;
      const temp = ndu[r * w + j - 1]! / ndu[j * w + r]!;
      ndu[r * w + j] = saved + ndu[right + r + 1]! * temp;
      saved = ndu[left + j - r]! * temp;
    }
    ndu[j * w + j] = saved;
  }
  const N = new Array<number>(w);
  const dN = new Array<number>(w).fill(0);
  for (let r = 0; r <= p; r++) N[r] = ndu[r * w + p]!;
  if (p > 0)
    for (let r = 0; r <= p; r++) {
      let d = 0;
      if (r >= 1) d += ndu[(r - 1) * w + p - 1]! / ndu[p * w + r - 1]!;
      if (r <= p - 1) d -= ndu[r * w + p - 1]! / ndu[p * w + r]!;
      dN[r] = p * d;
    }
  return { span, N, dN };
}

interface Spline<P extends number[]> {
  degree: number;
  U: number[];
  poles: P[];
  weights?: number[];
  /** A periodic spline's first parameter and period: a parameter is brought into [from, from + T) first. */
  wrap?: { from: number; T: number };
}

/**
 * A periodic B-spline's knots as an open spline's: the flat knots of one period (the last knot's multiplicity left out)
 * extended by `degree` knots before and `degree + 1` after, each a period away. Its domain [U[degree], U[n + degree]]
 * is the period. Pole j of the open spline is pole (j + shift) mod n: OCCT's first span uses poles 0 … degree, and
 * that span ends the run of the first knot (its multiplicity m₀), so shift = 1 − m₀ (measured on a tube whose
 * section is periodic with m₀ = 6: every other shift is 30 to 60% off, 2026-10-23).
 */
function periodicKnots(knots: number[], multiplicities: number[], degree: number): { U: number[]; n: number; shift: number; wrap: { from: number; T: number } } {
  const base = flatKnots(knots.slice(0, -1), multiplicities.slice(0, -1));
  const n = base.length;
  const T = knots[knots.length - 1]! - knots[0]!;
  const at = (j: number) => base[((j % n) + n) % n]! + Math.floor(j / n) * T;
  const U: number[] = [];
  for (let j = -degree; j <= n + degree; j++) U.push(at(j));
  return { U, n, shift: (((1 - multiplicities[0]!) % n) + n) % n, wrap: { from: knots[0]!, T } };
}

/** `t` brought into the spline's period. */
const wrapped = (w: Spline<number[]>["wrap"], t: number) => (w ? w.from + ((((t - w.from) % w.T) + w.T) % w.T) : t);

/** A rational or polynomial B-spline curve's point and first derivative. */
function splinePoint<P extends number[]>(s: Spline<P>, t: number): { p: number[]; d: number[] } {
  const { span, N, dN } = basis(s.U, s.degree, s.poles.length, wrapped(s.wrap, t));
  const dim = s.poles[0]!.length;
  const A = new Array<number>(dim).fill(0), dA = new Array<number>(dim).fill(0);
  let w = 0, dw = 0;
  for (let r = 0; r <= s.degree; r++) {
    const i = span - s.degree + r;
    const wi = s.weights ? s.weights[i]! : 1;
    const P = s.poles[i]!;
    for (let k = 0; k < dim; k++) {
      A[k]! += N[r]! * wi * P[k]!;
      dA[k]! += dN[r]! * wi * P[k]!;
    }
    w += N[r]! * wi;
    dw += dN[r]! * wi;
  }
  const p = A.map((a) => a / w);
  return { p, d: dA.map((da, k) => (da - dw * p[k]!) / w) };
}

function clampedSpline<P extends number[]>(c: { degree: number; periodic?: boolean; poles: P[]; weights?: number[]; knots: number[]; multiplicities: number[] }): Spline<P> {
  if (!c.periodic) return { degree: c.degree, U: flatKnots(c.knots, c.multiplicities), poles: c.poles, weights: c.weights };
  const { U, n, shift, wrap } = periodicKnots(c.knots, c.multiplicities, c.degree);
  const ext = <T>(xs: T[]) => Array.from({ length: n + c.degree }, (_, j) => xs[(j + shift) % n]!);
  return { degree: c.degree, U, poles: ext(c.poles), weights: c.weights && ext(c.weights), wrap };
}

const bezierSpline = <P extends number[]>(c: { degree: number; poles: P[]; weights?: number[] }): Spline<P> => ({
  degree: c.degree,
  U: [...new Array<number>(c.degree + 1).fill(0), ...new Array<number>(c.degree + 1).fill(1)],
  poles: c.poles,
  weights: c.weights,
});

// ── curves and surfaces ───────────────────────────────────────────────────────────────────────────────────────

type CurveEval<P> = (t: number) => { p: P; d: P };

const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function curve3(c: Curve3): CurveEval<Vec3> | null {
  switch (c.kind) {
    case "line":
      return (t) => ({ p: add3(c.p, scl3(c.d, t)), d: c.d });
    case "circle":
      return (t) => ({
        p: add3(c.p, add3(scl3(c.x, c.r * Math.cos(t)), scl3(c.y, c.r * Math.sin(t)))),
        d: add3(scl3(c.x, -c.r * Math.sin(t)), scl3(c.y, c.r * Math.cos(t))),
      });
    case "ellipse":
      return (t) => ({
        p: add3(c.p, add3(scl3(c.x, c.r1 * Math.cos(t)), scl3(c.y, c.r2 * Math.sin(t)))),
        d: add3(scl3(c.x, -c.r1 * Math.sin(t)), scl3(c.y, c.r2 * Math.cos(t))),
      });
    case "bspline": {
      const s = clampedSpline(c);
      return (t) => splinePoint(s, t) as { p: Vec3; d: Vec3 };
    }
    case "bezier": {
      const s = bezierSpline(c);
      return (t) => splinePoint(s, t) as { p: Vec3; d: Vec3 };
    }
    case "trimmed":
      return curve3(c.basis);
    default:
      return null;
  }
}

function curve2(c: Curve2): CurveEval<Vec2> | null {
  switch (c.kind) {
    case "line":
      return (t) => ({ p: [c.p[0] + c.d[0] * t, c.p[1] + c.d[1] * t], d: c.d });
    case "circle":
      return (t) => ({
        p: [c.p[0] + c.r * (c.x[0] * Math.cos(t) + c.y[0] * Math.sin(t)), c.p[1] + c.r * (c.x[1] * Math.cos(t) + c.y[1] * Math.sin(t))],
        d: [c.r * (-c.x[0] * Math.sin(t) + c.y[0] * Math.cos(t)), c.r * (-c.x[1] * Math.sin(t) + c.y[1] * Math.cos(t))],
      });
    case "ellipse":
      return (t) => ({
        p: [c.p[0] + c.r1 * c.x[0] * Math.cos(t) + c.r2 * c.y[0] * Math.sin(t), c.p[1] + c.r1 * c.x[1] * Math.cos(t) + c.r2 * c.y[1] * Math.sin(t)],
        d: [-c.r1 * c.x[0] * Math.sin(t) + c.r2 * c.y[0] * Math.cos(t), -c.r1 * c.x[1] * Math.sin(t) + c.r2 * c.y[1] * Math.cos(t)],
      });
    case "bspline": {
      const s = clampedSpline(c);
      return (t) => splinePoint(s, t) as { p: Vec2; d: Vec2 };
    }
    case "bezier": {
      const s = bezierSpline(c);
      return (t) => splinePoint(s, t) as { p: Vec2; d: Vec2 };
    }
    case "trimmed":
      return curve2(c.basis);
    default:
      return null;
  }
}

/** A surface's point and first partial derivatives at (u, v). */
type SurfaceEval = (u: number, v: number) => { p: Vec3; du: Vec3; dv: Vec3 };

function surface(s: Surface): SurfaceEval | null {
  switch (s.kind) {
    case "plane":
      return (u, v) => ({ p: add3(s.p, add3(scl3(s.x, u), scl3(s.y, v))), du: s.x, dv: s.y });
    case "cylinder":
      return (u, v) => ({
        p: add3(s.p, add3(add3(scl3(s.x, s.r * Math.cos(u)), scl3(s.y, s.r * Math.sin(u))), scl3(s.n, v))),
        du: add3(scl3(s.x, -s.r * Math.sin(u)), scl3(s.y, s.r * Math.cos(u))),
        dv: s.n,
      });
    case "cone":
      return (u, v) => {
        const r = s.r + v * Math.sin(s.angle);
        const ring = add3(scl3(s.x, Math.cos(u)), scl3(s.y, Math.sin(u)));
        return {
          p: add3(s.p, add3(scl3(ring, r), scl3(s.n, v * Math.cos(s.angle)))),
          du: scl3(add3(scl3(s.x, -Math.sin(u)), scl3(s.y, Math.cos(u))), r),
          dv: add3(scl3(ring, Math.sin(s.angle)), scl3(s.n, Math.cos(s.angle))),
        };
      };
    case "sphere":
      return (u, v) => {
        const ring = add3(scl3(s.x, Math.cos(u)), scl3(s.y, Math.sin(u)));
        return {
          p: add3(s.p, add3(scl3(ring, s.r * Math.cos(v)), scl3(s.n, s.r * Math.sin(v)))),
          du: scl3(add3(scl3(s.x, -Math.sin(u)), scl3(s.y, Math.cos(u))), s.r * Math.cos(v)),
          dv: add3(scl3(ring, -s.r * Math.sin(v)), scl3(s.n, s.r * Math.cos(v))),
        };
      };
    case "torus":
      return (u, v) => {
        const ring = add3(scl3(s.x, Math.cos(u)), scl3(s.y, Math.sin(u)));
        const r = s.r1 + s.r2 * Math.cos(v);
        return {
          p: add3(s.p, add3(scl3(ring, r), scl3(s.n, s.r2 * Math.sin(v)))),
          du: scl3(add3(scl3(s.x, -Math.sin(u)), scl3(s.y, Math.cos(u))), r),
          dv: add3(scl3(ring, -s.r2 * Math.sin(v)), scl3(s.n, s.r2 * Math.cos(v))),
        };
      };
    case "extrusion": {
      const c = curve3(s.basis);
      return c && ((u, v) => {
        const { p, d } = c(u);
        return { p: add3(p, scl3(s.d, v)), du: d, dv: s.d };
      });
    }
    case "revolution": {
      // U turns the basis curve about the axis (P, D); V runs along the curve.
      const c = curve3(s.basis);
      return c && ((u, v) => {
        const { p: q, d } = c(v);
        const turn = (w: Vec3): Vec3 => {
          // Rodrigues: w cos u + (D × w) sin u + D (D · w)(1 − cos u)
          const cu = Math.cos(u), su = Math.sin(u);
          return add3(add3(scl3(w, cu), scl3(cross3(s.d, w), su)), scl3(s.d, dot3(s.d, w) * (1 - cu)));
        };
        const r = turn(sub3(q, s.p));
        return { p: add3(s.p, r), du: cross3(s.d, r), dv: turn(d) };
      });
    }
    case "bspline":
    case "bezier": {
      const uDegree = s.uDegree, vDegree = s.vDegree;
      const bezier = (degree: number) => ({ U: bezierSpline({ degree, poles: [] }).U, n: degree + 1, shift: 0, wrap: undefined });
      const direction = (periodic: boolean, knots: number[], mults: number[], degree: number) =>
        periodic ? periodicKnots(knots, mults, degree) : { U: flatKnots(knots, mults), n: 0, shift: 0, wrap: undefined };
      const du_ = s.kind === "bspline" ? direction(s.uPeriodic, s.uKnots, s.uMultiplicities, uDegree) : bezier(uDegree);
      const dv_ = s.kind === "bspline" ? direction(s.vPeriodic, s.vKnots, s.vMultiplicities, vDegree) : bezier(vDegree);
      const U = du_.U, V = dv_.U;
      // A periodic direction's poles wrapped round: index j is pole j mod n.
      const iu = (i: number) => (du_.wrap ? (i + du_.shift) % du_.n : i), iv = (j: number) => (dv_.wrap ? (j + dv_.shift) % dv_.n : j);
      const nu = du_.wrap ? du_.n + uDegree : s.poles.length, nv = dv_.wrap ? dv_.n + vDegree : s.poles[0]!.length;
      // An inner integral runs along u at one v: the v basis is kept for the v it was made for.
      let lastV = NaN;
      let bvKept = basis(V, vDegree, nv, V[vDegree]!);
      return (u0, v) => {
        const u = wrapped(du_.wrap, u0);
        const bu = basis(U, uDegree, nu, u);
        if (v !== lastV) {
          bvKept = basis(V, vDegree, nv, wrapped(dv_.wrap, v));
          lastV = v;
        }
        const bv = bvKept;
        const A: Vec3 = [0, 0, 0], Au: Vec3 = [0, 0, 0], Av: Vec3 = [0, 0, 0];
        let w = 0, wu = 0, wv = 0;
        for (let a = 0; a <= uDegree; a++) {
          const i = iu(bu.span - uDegree + a);
          for (let b = 0; b <= vDegree; b++) {
            const j = iv(bv.span - vDegree + b);
            const wij = s.weights ? s.weights[i]![j]! : 1;
            const P = s.poles[i]![j]!;
            const n = bu.N[a]! * bv.N[b]! * wij, nU = bu.dN[a]! * bv.N[b]! * wij, nV = bu.N[a]! * bv.dN[b]! * wij;
            for (let k = 0 as 0 | 1 | 2; k < 3; k++) {
              A[k] += n * P[k];
              Au[k] += nU * P[k];
              Av[k] += nV * P[k];
            }
            w += n;
            wu += nU;
            wv += nV;
          }
        }
        const p = scl3(A, 1 / w);
        return { p, du: scl3(sub3(Au, scl3(p, wu)), 1 / w), dv: scl3(sub3(Av, scl3(p, wv)), 1 / w) };
      };
    }
    case "trimmed":
      return surface(s.basis);
    default:
      return null;
  }
}

const reversed = (o: string) => o === "-";

/**
 * The signed volume the BRep text's root face bounds against the origin, ∬ S · (Sᵤ × Sᵥ) / 3, with the face's
 * orientation; null when its surface or a pcurve of its boundary is one this module does not evaluate. `uMin` is the
 * face's lowest u (the inner integrals start there, inside the surface's domain).
 */
export function faceVolume(text: string, uMin: number): number | null {
  const doc: BrepDocument = parseBrep(text);
  const face = doc.record(doc.root);
  if (face.type !== "Fa" || !face.surface) return null;
  const [si, li] = face.surface;
  // The surface placed in the world: the root's location, then the face's own.
  const S = surface(moveSurface(doc.surfaces[si - 1]!, multiply(doc.location(doc.root.location), doc.location(li))));
  if (!S) return null;
  const g = (u: number, v: number) => {
    const { p, du, dv } = S(u, v);
    return dot3(p, cross3(du, dv)) / 3;
  };
  // The integrand's size, which no orientation cancels: |S| |Sᵤ × Sᵥ| / 3 (a plane through the origin has g = 0).
  const magnitude = (u: number, v: number) => {
    const { p, du, dv } = S(u, v);
    const n = cross3(du, dv);
    return (Math.hypot(p[0], p[1], p[2]) * Math.hypot(n[0], n[1], n[2])) / 3;
  };
  let total = 0;
  const placedSurface = basisSurface(moveSurface(doc.surfaces[si - 1]!, multiply(doc.location(doc.root.location), doc.location(li))));
  const segments: { c: CurveEval<Vec2>; first: number; last: number; back: boolean; breaks: number[] }[] = [];
  const inner = uBreaks(placedSurface);
  for (const wireRef of face.subs ?? []) {
    const wire = doc.record(wireRef);
    for (const edgeRef of wire.subs ?? []) {
      const edge = doc.record(edgeRef);
      const back = reversed(wireRef.orientation) !== reversed(edgeRef.orientation);
      const reps = (edge.pcurves ?? []).filter((r) => r.surface === si);
      const rep = reps.find((r) => r.location === li) ?? reps[0];
      if (rep) {
        const c2 = doc.curves2d[(rep.c2d2 !== undefined && back ? rep.c2d2 : rep.c2d) - 1]!;
        const c = curve2(c2);
        if (!c) return null;
        segments.push({ c, first: rep.first, last: rep.last, back, breaks: curveBreaks2(c2) });
        continue;
      }
      // An edge on a plane need not store its pcurve (OCCT projects it when asked): its 3D curve, in the plane's
      // (u, v), is the pcurve.
      if (placedSurface.kind !== "plane" || !edge.curve || edge.degenerated) return null;
      const [ci, cl, first, last] = edge.curve;
      const placement = multiply(
        multiply(multiply(doc.location(doc.root.location), doc.location(wireRef.location)), doc.location(edgeRef.location)),
        doc.location(cl),
      );
      const c3 = curve3(moveCurve(doc.curves[ci - 1]!, placement));
      const breaks = curveBreaks3(doc.curves[ci - 1]!);
      if (!c3) return null;
      const { p: O, x: X, y: Y } = placedSurface;
      segments.push({
        c: (t) => {
          const { p, d } = c3(t);
          const q = sub3(p, O);
          return { p: [dot3(q, X), dot3(q, Y)], d: [dot3(d, X), dot3(d, Y)] };
        },
        first,
        last,
        back,
        breaks,
      });
    }
  }
  // The tolerance, from the sizes the integrals sum (a face's flux can cancel to far less than they are): one fixed
  // 15-point rule per segment of the integrand's size and of |v'|.
  let size = 0;
  let vLength = 0;
  for (const s of segments) {
    size += kronrod((t) => {
      const { p, d } = s.c(t);
      return Math.abs(kronrod((x) => magnitude(x, p[1]), uMin, p[0])[0] * d[1]);
    }, s.first, s.last)[0];
    vLength += kronrod((t) => Math.abs(s.c(t).d[1]), s.first, s.last)[0];
  }
  if (!(size > 0)) return 0;
  const tol = (size * 1e-10) / segments.length;
  const innerTol = (size * 1e-10) / Math.max(vLength, 1e-300);
  const budget = { left: 50_000 };
  try {
    for (const s of segments) {
      const G = (t: number) => {
        const { p, d } = s.c(t);
        return integrateSplit((x) => g(x, p[1]), uMin, p[0], inner, innerTol, budget) * d[1];
      };
      const part = integrateSplit(G, s.first, s.last, s.breaks, tol, budget);
      total += s.back ? -part : part;
    }
  } catch (error) {
    if (error instanceof OverBudget) return null;
    throw error;
  }
  return reversed(doc.root.orientation) ? -total : total;
}
