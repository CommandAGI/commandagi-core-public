// A skin through sections of lines and arcs: one B-spline face per edge of the sections, interpolated across them by
// a cubic in the loft's direction (Piegl and Tiller, The NURBS Book, § 10.3).
//
// Why not OpenCascade's loft (BRepOffsetAPI_ThruSections): it approximates the sections by one polynomial of degree
// up to 8 in the loft's direction, so a skin through seven sections rings between them. A pass-1 neck of
// CommandAGI-Assistant-001 (seven rounded rectangles, the last one wider) gave faces whose straight sides crossed
// themselves between two sections (the side 10 mm wide at one section, -2.2 mm at the next eighth): the mesh of the
// fold read as 1,296 open edges (docs/next § 32, 2026-11-23). A cubic spline through the same sections is C2 and rings
// far less.
//
// The sections must be compatible: each a closed loop of the same number of edges, every edge a line or a circular
// arc. Each edge is a rational quadratic B-spline (a line with its middle pole, an arc in spans of at most 90 deg); the
// edges that meet across the sections get one knot vector (knots inserted); each column of poles is interpolated across
// the sections in homogeneous coordinates. Pure: no kernel, no DOM.
import type { Vec3 } from "../geom";

/** An edge of a section, walked in the loop's direction: a line, or an arc about `normal` from `start` to `end`. */
export type SkinEdge =
  | { kind: "line"; a: Vec3; b: Vec3 }
  | { kind: "arc"; center: Vec3; start: Vec3; end: Vec3; normal: Vec3; ccw: boolean; full?: boolean };

/** One face of the skin: a B-spline surface on [0, 1] x [0, 1] (u along the section's edge, v across the sections). */
export interface SkinPatch {
  uDegree: number;
  vDegree: number;
  /** poles[i][j]: u index i, v index j. */
  poles: Vec3[][];
  weights: number[][];
  uKnots: number[];
  uMultiplicities: number[];
  vKnots: number[];
  vMultiplicities: number[];
  /** The surface's points at (0, 0), (1, 0), (1, 1) and (0, 1). */
  corners: [Vec3, Vec3, Vec3, Vec3];
}

type H = [number, number, number, number];
interface Nurbs {
  knots: number[];
  poles: H[];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => scl(a, 1 / len(a));
const h = (p: Vec3, w: number): H => [p[0] * w, p[1] * w, p[2] * w, w];
const cart = (q: H): Vec3 => [q[0] / q[3], q[1] / q[3], q[2] / q[3]];
const start = (e: SkinEdge): Vec3 => (e.kind === "line" ? e.a : e.start);

/** An edge as a rational quadratic B-spline on [0, 1], clamped. */
function nurbsOf(e: SkinEdge): Nurbs {
  if (e.kind === "line") return { knots: [0, 0, 0, 1, 1, 1], poles: [h(e.a, 1), h(scl(add(e.a, e.b), 0.5), 1), h(e.b, 1)] };
  const n = unit(e.ccw ? e.normal : scl(e.normal, -1));
  const x = sub(e.start, e.center), r = len(x), X = unit(x), Y = cross(n, X);
  const to = sub(e.end, e.center);
  let theta = Math.atan2(dot(to, Y), dot(to, X));
  if (e.full || theta <= 1e-12) theta += 2 * Math.PI;
  const m = Math.max(1, Math.ceil(theta / (Math.PI / 2) - 1e-9)), phi = theta / m;
  const at = (a: number) => add(e.center, add(scl(X, r * Math.cos(a)), scl(Y, r * Math.sin(a))));
  const poles: H[] = [h(e.start, 1)];
  const knots = [0, 0, 0];
  for (let k = 0; k < m; k++) {
    const mid = (k + 0.5) * phi, w = Math.cos(phi / 2);
    poles.push(h(add(e.center, scl(add(scl(X, Math.cos(mid)), scl(Y, Math.sin(mid))), r / w)), w));
    poles.push(h(k === m - 1 ? e.end : at((k + 1) * phi), 1));
    if (k < m - 1) knots.push((k + 1) / m, (k + 1) / m);
  }
  knots.push(1, 1, 1);
  return { knots, poles };
}

/** Boehm's knot insertion of `u` once into a degree-2 curve, in homogeneous coordinates. */
function insert(c: Nurbs, u: number, p = 2): Nurbs {
  const U = c.knots, P = c.poles;
  let k = p;
  while (k + 1 < U.length - p - 1 && U[k + 1]! <= u) k++;
  const Q: H[] = [];
  for (let i = 0; i <= P.length; i++) {
    if (i <= k - p) Q.push(P[i]!);
    else if (i >= k + 1) Q.push(P[i - 1]!);
    else {
      const a = (u - U[i]!) / (U[i + p]! - U[i]!);
      Q.push([0, 1, 2, 3].map((d) => a * P[i]![d]! + (1 - a) * P[i - 1]![d]!) as H);
    }
  }
  return { knots: [...U.slice(0, k + 1), u, ...U.slice(k + 1)], poles: Q };
}

const SAME = 1e-10;
/** The interior knots of a clamped degree-2 knot vector, with their multiplicities. */
function interior(knots: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const u of knots.slice(3, -3)) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - u) < SAME) last[1]++;
    else out.push([u, 1]);
  }
  return out;
}

/** The curves on one knot vector: each knot of any of them inserted into the others up to its largest multiplicity. */
function compatible(curves: Nurbs[]): Nurbs[] {
  const need: [number, number][] = [];
  for (const c of curves)
    for (const [u, m] of interior(c.knots)) {
      const at = need.find((x) => Math.abs(x[0] - u) < SAME);
      if (at) at[1] = Math.max(at[1], m);
      else need.push([u, m]);
    }
  need.sort((a, b) => a[0] - b[0]);
  return curves.map((c0) => {
    let c = c0;
    for (const [u, m] of need) {
      const has = interior(c.knots).find((x) => Math.abs(x[0] - u) < SAME)?.[1] ?? 0;
      for (let i = has; i < m; i++) c = insert(c, u);
    }
    // One knot vector to the bit: the merged values, not each curve's nearby copy.
    return { knots: [0, 0, 0, ...need.flatMap(([u, m]) => Array<number>(m).fill(u)), 1, 1, 1], poles: c.poles };
  });
}

/** The B-spline basis functions N_{i,q} at t, for knot vector V (Cox and de Boor). */
function basis(V: number[], q: number, n: number, t: number): number[] {
  const N = new Array<number>(n).fill(0);
  let span = q;
  while (span < n - 1 && V[span + 1]! <= t) span++;
  const left: number[] = [], right: number[] = [], local = [1];
  for (let j = 1; j <= q; j++) {
    left[j] = t - V[span + 1 - j]!;
    right[j] = V[span + j]! - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const tmp = local[r]! / (right[r + 1]! + left[j - r]!);
      local[r] = saved + right[r + 1]! * tmp;
      saved = left[j - r]! * tmp;
    }
    local[j] = saved;
  }
  for (let j = 0; j <= q; j++) N[span - q + j] = local[j]!;
  return N;
}

/** Solve A x = b for each right-hand side (Gaussian elimination with partial pivoting; A is small). */
function solve(A: number[][], rhs: number[][]): number[][] {
  const n = A.length, M = A.map((row, i) => [...row, ...rhs[i]!]);
  const w = rhs[0]!.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    [M[c], M[p]] = [M[p]!, M[c]!];
    const d = M[c]![c]!;
    if (Math.abs(d) < 1e-14) throw new Error("the skin's sections give a singular interpolation");
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / d;
      if (f) for (let k = c; k < n + w; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row.slice(n).map((x) => x / M[i]![i]!));
}

const runs = (knots: number[]) => {
  const k: number[] = [], m: number[] = [];
  for (const u of knots) {
    if (k.length && Math.abs(k[k.length - 1]! - u) < SAME) m[m.length - 1]!++;
    else k.push(u), m.push(1);
  }
  return { k, m };
};

/**
 * The faces of a skin through `sections` (each a closed loop of edges, in its walk order, all with the same number of
 * edges, at least three sections), edge `e` of every section on face `e`. The loops are taken as given: their first
 * edges, and their directions, correspond.
 */
export function skinPatches(sections: SkinEdge[][]): SkinPatch[] {
  const n = sections.length, edges = sections[0]!.length;
  if (n < 3) throw new Error("a skin needs at least three sections");
  if (sections.some((s) => s.length !== edges)) throw new Error("a skin's sections need the same number of edges");
  const columns = Array.from({ length: edges }, (_, e) => compatible(sections.map((s) => nurbsOf(s[e]!))));
  // The sections' parameters: chord lengths between them, averaged over every pole (The NURBS Book, eq. 9.5 and 10.8).
  const d: number[] = [0];
  for (let k = 1; k < n; k++) {
    let sum = 0, count = 0;
    for (const col of columns)
      for (let i = 0; i < col[k]!.poles.length; i++) sum += len(sub(cart(col[k]!.poles[i]!), cart(col[k - 1]!.poles[i]!))), count++;
    d.push(sum / count);
  }
  const total = d.reduce((a, b) => a + b, 0);
  const t: number[] = [];
  d.reduce((acc, x, k) => ((t[k] = k === n - 1 ? 1 : acc + x / total), acc + x / total), 0);
  const q = Math.min(3, n - 1);
  // The knots by averaging (eq. 9.8), so each span holds a section and the system is well conditioned.
  const V = [...Array<number>(q + 1).fill(0)];
  for (let j = 1; j < n - q; j++) V.push(t.slice(j, j + q).reduce((a, b) => a + b, 0) / q);
  V.push(...Array<number>(q + 1).fill(1));
  const A = t.map((x) => basis(V, q, n, x));
  const vr = runs(V);
  return columns.map((col) => {
    const count = col[0]!.poles.length;
    const rhs = Array.from({ length: n }, (_, k) => col[k]!.poles.flatMap((p) => p));
    const sol = solve(A, rhs);
    const poles: Vec3[][] = [], weights: number[][] = [];
    for (let i = 0; i < count; i++) {
      poles.push([]), weights.push([]);
      for (let j = 0; j < n; j++) {
        const q4 = sol[j]!.slice(i * 4, i * 4 + 4) as H;
        if (!(q4[3] > 1e-6)) throw new Error("the skin's weights fall to zero between its sections");
        poles[i]!.push(cart(q4));
        weights[i]!.push(q4[3]);
      }
    }
    const ur = runs(col[0]!.knots);
    const first = col[0]!.poles, last = col[n - 1]!.poles;
    return {
      uDegree: 2, vDegree: q, poles, weights,
      uKnots: ur.k, uMultiplicities: ur.m, vKnots: vr.k, vMultiplicities: vr.m,
      corners: [cart(first[0]!), cart(first[first.length - 1]!), cart(last[last.length - 1]!), cart(last[0]!)],
    };
  });
}

/**
 * The sections turned to correspond: each loop walked the way the first is (by its winding about the loft's
 * direction), and started at the edge that leaves the vertex nearest the previous section's first vertex, both about
 * their centres. A loop of edges in another order of kinds is turned all the same; the faces follow the edges.
 */
export function alignSections(sections: SkinEdge[][]): SkinEdge[][] {
  const reverse = (loop: SkinEdge[]): SkinEdge[] =>
    loop.slice().reverse().map((e) => (e.kind === "line" ? { kind: "line", a: e.b, b: e.a } : { ...e, start: e.end, end: e.start, ccw: !e.ccw }));
  const centre = (loop: SkinEdge[]) => scl(loop.map(start).reduce(add, [0, 0, 0] as Vec3), 1 / loop.length);
  const winding = (loop: SkinEdge[]) => {
    // Newell's normal of the loop's vertices and arc middles.
    const pts: Vec3[] = loop.flatMap((e) => {
      if (e.kind === "line") return [e.a];
      const c = nurbsOf(e);
      return c.poles.filter((_, i) => i % 2 === 0 && i < c.poles.length - 1).map(cart);
    });
    let nrm: Vec3 = [0, 0, 0];
    pts.forEach((p, i) => (nrm = add(nrm, cross(p, pts[(i + 1) % pts.length]!))));
    return nrm;
  };
  const out: SkinEdge[][] = [];
  const w0 = winding(sections[0]!);
  sections.forEach((loop0, k) => {
    let loop = dot(winding(loop0), w0) < 0 ? reverse(loop0) : loop0;
    if (k > 0) {
      const prev = out[k - 1]!, pc = centre(prev), lc = centre(loop);
      let best = 0, bestCost = Infinity;
      for (let s = 0; s < loop.length; s++) {
        let cost = 0;
        for (let i = 0; i < loop.length; i++) cost += len(sub(sub(start(loop[(i + s) % loop.length]!), lc), sub(start(prev[i]!), pc))) ** 2;
        if (cost < bestCost - 1e-9) bestCost = cost, best = s;
      }
      loop = [...loop.slice(best), ...loop.slice(0, best)];
    }
    out.push(loop);
  });
  return out;
}
