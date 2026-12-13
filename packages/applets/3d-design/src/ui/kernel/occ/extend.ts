/**
 * THE NATURAL EXTENSION OF A SURFACE past one side of its parameter rectangle: the same surface, continued.
 *
 * An analytic surface (a plane, a cylinder, a cone, a sphere, a torus) and a sweep of an unbounded curve (an extrusion
 * of a line or a conic, a revolution of one) are already defined past the face: the extension is the same surface over
 * the next strip of its (u, v). A B-spline or Bezier surface ends at its last knot: past it, the surface is the
 * polynomial of its last span, continued (what OCCT evaluates there too). That strip is written here as a surface of
 * its own, exactly: the last span's Bezier net (knots inserted to full multiplicity), extrapolated by its blossom, in
 * homogeneous coordinates so a rational surface stays itself. An extrusion or a revolution of a B-spline curve is
 * continued the same way along its curve.
 *
 * Pure: geometry in, geometry out.
 */
import type { Vec3 } from "../geom";
import type { Curve3, Surface } from "./brep";

export type Side = "uMin" | "uMax" | "vMin" | "vMax";
/** The strip of parameters the extension covers, in the parameters of the surface it is written on. */
export interface Strip {
  surface: Surface;
  /** u0 u1 v0 v1 on `surface`. */
  rect: [number, number, number, number];
  /**
   * Where a point of the strip is on the ORIGINAL surface's parameters: (u, v) of `surface` → (u, v) of the original
   * (the same for an analytic surface; a linear map for a B-spline strip).
   */
  toOriginal(u: number, v: number): [number, number];
}

type H = [number, number, number, number];
const hom = (p: Vec3, w: number): H => [p[0] * w, p[1] * w, p[2] * w, w];
const cart = (h: H): { p: Vec3; w: number } => ({ p: [h[0] / h[3], h[1] / h[3], h[2] / h[3]], w: h[3] });
const lerp = (a: H, b: H, t: number): H => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];

const flat = (knots: number[], mults: number[]) => knots.flatMap((k, i) => Array(mults[i]).fill(k) as number[]);

/** Insert knot `t` once into a curve of degree p (Boehm), homogeneous poles. */
function insertKnot(poles: H[], U: number[], p: number, t: number): { poles: H[]; U: number[] } {
  let k = U.length - 2;
  while (k > 0 && !(U[k]! <= t && t < U[k + 1]!)) k--;
  if (t >= U[U.length - 1]!) k = poles.length - 1;
  const out: H[] = [];
  for (let i = 0; i <= poles.length; i++) {
    if (i <= k - p) out.push(poles[i]!);
    else if (i > k) out.push(poles[i - 1]!);
    else {
      const a = (t - U[i]!) / (U[i + p]! - U[i]!);
      out.push(lerp(poles[i - 1]!, poles[i]!, a));
    }
  }
  return { poles: out, U: [...U.slice(0, k + 1), t, ...U.slice(k + 1)] };
}

/**
 * The Bezier net of a clamped B-spline curve's last span [a, b], and a and b. A periodic curve has no last span.
 */
function lastSpan(poles: H[], U: number[], p: number): { net: H[]; a: number; b: number } {
  const b = U[U.length - 1]!;
  const a = [...U].reverse().find((k) => k < b - 1e-15);
  if (a === undefined) throw new Error("extend: the surface has no span to continue");
  let cur = { poles, U };
  const have = U.filter((k) => Math.abs(k - a) < 1e-15).length;
  for (let m = have; m < p; m++) cur = insertKnot(cur.poles, cur.U, p, a);
  return { net: cur.poles.slice(cur.poles.length - (p + 1)), a, b };
}

/** The blossom of a Bezier net on [0, 1] at (t1 … tp): de Casteljau with one parameter a level. */
function blossom(net: H[], ts: number[]): H {
  let row = net;
  for (const t of ts) row = row.slice(1).map((q, i) => lerp(row[i]!, q, t));
  return row[0]!;
}

/** The net of a Bezier on [0, 1] continued over [1, T]: its blossom at (1 … 1, T … T). */
function continued(net: H[], T: number): H[] {
  const p = net.length - 1;
  return Array.from({ length: p + 1 }, (_, k) => blossom(net, [...Array(p - k).fill(1), ...Array(k).fill(T)] as number[]));
}

/**
 * A curve (homogeneous poles, flat knots, degree) continued past its high end by `delta` of its parameter: the Bezier
 * net of the continuation over [b, b + delta], parameterized 0 → 1.
 */
function continueHigh(poles: H[], U: number[], p: number, delta: number): { net: H[]; b: number } {
  const { net, a, b } = lastSpan(poles, U, p);
  return { net: continued(net, 1 + delta / (b - a)), b };
}

/** The same at the low end: the net over [a − delta, a], parameterized 0 → 1. */
function continueLow(poles: H[], U: number[], p: number, delta: number): { net: H[]; a: number } {
  const { net, b } = continueHigh([...poles].reverse(), U.map((k) => -k).reverse(), p, delta);
  return { net: [...net].reverse(), a: -b };
}

/** A B-spline or Bezier surface, as one B-spline surface. */
function asBSpline(f: Extract<Surface, { kind: "bspline" | "bezier" }>): Extract<Surface, { kind: "bspline" }> {
  if (f.kind === "bspline") return f;
  return {
    kind: "bspline", uDegree: f.uDegree, vDegree: f.vDegree, uPeriodic: false, vPeriodic: false, poles: f.poles, weights: f.weights,
    uKnots: [0, 1], uMultiplicities: [f.uDegree + 1, f.uDegree + 1], vKnots: [0, 1], vMultiplicities: [f.vDegree + 1, f.vDegree + 1],
  };
}

function transpose<T>(m: T[][]): T[][] {
  return m[0]!.map((_, j) => m.map((row) => row[j]!));
}

/** A B-spline surface continued past one side by `delta` of its parameter there: the strip as a B-spline surface. */
function bsplineStrip(f0: Extract<Surface, { kind: "bspline" | "bezier" }>, side: Side, delta: number, other: [number, number]): Strip {
  const f = asBSpline(f0);
  const alongU = side === "uMin" || side === "uMax";
  if (alongU ? f.uPeriodic : f.vPeriodic) throw new Error("extend: the surface closes on itself that way");
  const w = f.weights;
  const H2: H[][] = f.poles.map((row, i) => row.map((p, j) => hom(p, w ? w[i]![j]! : 1)));
  // Each curve along the direction extended: a column (u fixed v) is a curve in u for each v pole.
  const curves = alongU ? transpose(H2) : H2;
  const U = alongU ? flat(f.uKnots, f.uMultiplicities) : flat(f.vKnots, f.vMultiplicities);
  const p = alongU ? f.uDegree : f.vDegree;
  const high = side === "uMax" || side === "vMax";
  let start = 0;
  const nets = curves.map((c) => {
    if (high) {
      const r = continueHigh(c, U, p, delta);
      start = r.b;
      return r.net;
    }
    const r = continueLow(c, U, p, delta);
    start = r.a - delta;
    return r.net;
  });
  // nets[k][i]: the k-th cross curve's i-th pole along the extended direction.
  const along = transpose(nets); // along[i][k]
  const grid = alongU ? along : transpose(along);
  const rational = !!w;
  const poles = grid.map((row) => row.map((h) => cart(h).p));
  const weights = rational ? grid.map((row) => row.map((h) => cart(h).w)) : undefined;
  const strip: Extract<Surface, { kind: "bspline" }> = alongU
    ? { ...f, uDegree: p, uPeriodic: false, poles, weights, uKnots: [0, 1], uMultiplicities: [p + 1, p + 1] }
    : { ...f, vDegree: p, vPeriodic: false, poles, weights, vKnots: [0, 1], vMultiplicities: [p + 1, p + 1] };
  return {
    surface: strip,
    rect: alongU ? [0, 1, other[0], other[1]] : [other[0], other[1], 0, 1],
    toOriginal: (u, v) => (alongU ? [start + u * delta, v] : [u, start + v * delta]),
  };
}

/** A curve that ends at its parameter range (a B-spline, a Bezier), continued; an unbounded one as it is. */
function curveStrip(c: Curve3, high: boolean, delta: number): { curve: Curve3; map: (t: number) => number } | null {
  if (c.kind === "line" || c.kind === "circle" || c.kind === "ellipse" || c.kind === "parabola" || c.kind === "hyperbola") return null;
  const b = c.kind === "bezier"
    ? { poles: c.poles, weights: c.weights, knots: [0, 1], multiplicities: [c.degree + 1, c.degree + 1], degree: c.degree, periodic: false }
    : c.kind === "bspline" ? c : null;
  if (!b) throw new Error(`extend: a surface swept along a ${c.kind} curve cannot be continued`);
  if (b.periodic) throw new Error("extend: the curve closes on itself");
  const H1 = b.poles.map((p, i) => hom(p, b.weights ? b.weights[i]! : 1));
  const U = flat(b.knots, b.multiplicities);
  const r = high ? continueHigh(H1, U, b.degree, delta) : continueLow(H1, U, b.degree, delta);
  const start = high ? (r as { b: number }).b : (r as { a: number }).a - delta;
  const pts = r.net.map(cart);
  return {
    curve: { kind: "bspline", degree: b.degree, periodic: false, poles: pts.map((x) => x.p), weights: b.weights ? pts.map((x) => x.w) : undefined, knots: [0, 1], multiplicities: [b.degree + 1, b.degree + 1] },
    map: (t) => start + t * delta,
  };
}

/**
 * The strip that continues `surface` (its trimming taken off) past `side` of the face's parameter `bounds`, by
 * `delta` of the parameter there, over `other` (the range of the other parameter the edge spans).
 */
export function extensionStrip(surface: Surface, side: Side, bounds: { uMin: number; uMax: number; vMin: number; vMax: number }, delta: number, other: [number, number]): Strip {
  const alongU = side === "uMin" || side === "uMax";
  const high = side === "uMax" || side === "vMax";
  const at = alongU ? (high ? bounds.uMax : bounds.uMin) : high ? bounds.vMax : bounds.vMin;
  const range: [number, number] = high ? [at, at + delta] : [at - delta, at];
  const same = (): Strip => ({ surface, rect: alongU ? [range[0], range[1], other[0], other[1]] : [other[0], other[1], range[0], range[1]], toOriginal: (u, v) => [u, v] });
  switch (surface.kind) {
    case "plane":
      return same();
    case "cylinder":
    case "cone":
    case "torus":
    case "revolution":
      // u turns about the axis: a strip past a whole turn would cover the surface twice.
      if (alongU && bounds.uMax - bounds.uMin + delta > 2 * Math.PI + 1e-9) throw new Error("extend: the surface would go round past itself");
      if (surface.kind === "torus" && !alongU && bounds.vMax - bounds.vMin + delta > 2 * Math.PI + 1e-9) throw new Error("extend: the surface would go round past itself");
      if (surface.kind === "revolution" && !alongU) {
        const c = curveStrip(surface.basis, high, delta);
        if (c) return { surface: { ...surface, basis: c.curve }, rect: [other[0], other[1], 0, 1], toOriginal: (u, v) => [u, c.map(v)] };
      }
      return same();
    case "sphere":
      if (alongU && bounds.uMax - bounds.uMin + delta > 2 * Math.PI + 1e-9) throw new Error("extend: the surface would go round past itself");
      if (!alongU && (range[0] < -Math.PI / 2 - 1e-9 || range[1] > Math.PI / 2 + 1e-9)) throw new Error("extend: a sphere ends at its poles");
      return same();
    case "extrusion": {
      if (!alongU) return same();
      const c = curveStrip(surface.basis, high, delta);
      if (!c) return same();
      return { surface: { ...surface, basis: c.curve }, rect: [0, 1, other[0], other[1]], toOriginal: (u, v) => [c.map(u), v] };
    }
    case "bspline":
    case "bezier":
      return bsplineStrip(surface, side, delta, other);
    case "offset": {
      const inner = extensionStrip(surface.basis, side, bounds, delta, other);
      return { ...inner, surface: { kind: "offset", offset: surface.offset, basis: inner.surface } };
    }
    case "trimmed":
      return extensionStrip(surface.basis, side, bounds, delta, other);
  }
}
